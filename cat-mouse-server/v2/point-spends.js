'use strict';

const { randomBytes } = require('node:crypto');
const { isUuid } = require('./store');
const { publicOrder, lockWallet } = require('./billing-orders');
const billing = require('./room-billing');

// Serialize *reservations* for the payer across rooms. The committed pending
// row, not an open SQL transaction, protects the later request to WeChat.
const fail = code => { throw Object.assign(new Error(code), {code}); };
const validBalance = value => Number.isSafeInteger(value) && value >= 0;
const matches = (q, input) => ['capacity','addHours','revision','points'].every(k => q[k] === input[k]);

function price(room, actor, input, now) {
  if (!room) fail('ROOM_NOT_FOUND');
  if (room.owner_id !== actor) fail('FORBIDDEN');
  const q = billing.quote(room,input,now);
  q.points = q.amountFen / 100;
  if (!Number.isSafeInteger(q.points) || q.points <= 0 || !matches(q,input) ||
      (!q.addHours && q.capacity < billing.describe(room,now).requiredCapacity)) fail('BILLING_CHANGED');
  return q;
}

class PointSpends {
  constructor(store, service, provider, broadcastRoom) {
    Object.assign(this,{store,service,provider,broadcastRoom});
  }

  async reserve(id, actor, input) {
    const {store, service, provider} = this;
    return store.tx(async db => {
      await lockWallet(store,db,actor);
      const {rows:[prior]} = await db.query(
        'SELECT * FROM room_orders WHERE payer=$1 AND command_id=$2',[actor,input.commandId]);
      if (prior) {
        if (prior.kind !== 'spend' || prior.env !== provider.environment ||
            prior.room_id !== id || !matches(prior.quote,input)) fail('BILLING_CHANGED');
        return {prior};
      }
      const room = await store.room(id,db,true);
      const q = price(room,actor,input,service.now());
      const active = await db.query(
        `SELECT 1 FROM room_orders WHERE status IN ('pending','review')
         AND (room_id=$1 OR (payer=$2 AND env=$3)) LIMIT 1`,
        [id,actor,provider.environment]);
      if (active.rows.length) fail('BILLING_PENDING');
      if (input.expectedBalance < q.points) fail('BILLING_INSUFFICIENT');
      const orderId = randomBytes(16).toString('hex');
      const {rows:[row]} = await db.query(
        `INSERT INTO room_orders(id,room_id,payer,command_id,openid,env,quote,status,created_at,kind,acknowledged)
         VALUES ($1,$2,$3,$4,'',$5,$6,'pending',$7,'spend',TRUE) RETURNING *`,
        [orderId,id,actor,input.commandId,provider.environment,JSON.stringify(q),service.now()]);
      return {row};
    });
  }

  // Only a pending reservation can be finalized. A timeout or a failed local
  // commit must not trigger a second debit, even on a different API worker.
  async finish(order, status, reason) {
    const {store, service} = this;
    return store.tx(async db => {
      const {rows:[row]} = await db.query(
        "SELECT * FROM room_orders WHERE id=$1 AND payer=$2 AND env=$3 AND kind='spend' FOR UPDATE",
        [order.id,order.payer,order.env]);
      if (!row || row.room_id !== order.room_id || row.command_id !== order.command_id) fail('BILLING_CHANGED');
      if (row.status !== 'pending') return {row};
      let changed;
      const now = service.now();
      if (status === 'fulfilled') {
        const room = await store.room(row.room_id,db,true);
        if (!room || room.owner_id !== row.payer) {
          status='review';
          reason='ROOM_CHANGED';
        } else {
          try {
            if (!matches(row.quote,order.quote)) fail('BILLING_CHANGED');
            price(room,row.payer,row.quote,now);
            billing.apply(room,row.quote,now);
          } catch (error) {
            if (!error.code?.startsWith('BILLING_')) throw error;
            status='review';
            reason='QUOTE_CHANGED';
          }
          if (status === 'fulfilled') {
            room.state.version++;
            await store.save(db,room);
            changed = {roomId:room.id,ownerId:room.owner_id};
          }
        }
      }
      const {rows:[updated]} = await db.query(
        `UPDATE room_orders SET status=$2,reason=$3,checked_at=$4::bigint,
         granted_at=CASE WHEN $2='fulfilled' THEN $4::bigint ELSE NULL END WHERE id=$1 RETURNING *`,
        [row.id,status,reason || null,now]);
      return {row:updated,changed};
    });
  }

  async spend(id, actor, input, ip) {
    const {provider,service} = this;
    if (!service.paymentReady || !provider?.ready || typeof provider.debit !== 'function') fail('BILLING_UNAVAILABLE');
    if (!isUuid(id) || !isUuid(actor) || !isUuid(input?.commandId) ||
        typeof input.code !== 'string' || !input.code.trim() || input.code.length > 512 ||
        !validBalance(input.expectedBalance) || !Number.isSafeInteger(input.points) || input.points < 1) {
      fail('BILLING_INVALID');
    }
    const {row,prior} = await this.reserve(id,actor,input);
    if (prior) return {order:publicOrder(prior)};
    let receipt, rejected, saved, debitAttempted = false;
    try {
      const session = await provider.login(actor,input.code);
      if (!session?.openid || (provider.identity && provider.identity(session.openid) !== actor)) fail('FORBIDDEN');
      const balance = await provider.balance(session,ip);
      if (!validBalance(balance)) fail('BILLING_INVALID');
      if (balance < row.quote.points) rejected = 'BILLING_INSUFFICIENT';
      else if (balance !== input.expectedBalance) rejected = 'BILLING_CHANGED';
      if (!rejected) {
        // The owner or the round could have changed during login/balance I/O,
        // or the recovery worker may already have sent this order to review.
        const room = await this.store.room(id);
        try { price(room,actor,row.quote,service.now()); }
        catch (error) {
          if (!error.code) throw error;
          rejected = 'BILLING_CHANGED';
        }
      }
      if (!rejected) {
        const {rows:[current]} = await this.store.query(
          "SELECT * FROM room_orders WHERE id=$1 AND payer=$2 AND env=$3 AND kind='spend'",
          [row.id,actor,provider.environment]);
        if (!current || current.room_id !== id || current.command_id !== row.command_id) fail('BILLING_CHANGED');
        if (current.status !== 'pending') return {order:publicOrder(current)};
        debitAttempted = true;
        receipt = await provider.debit(session,ip,{
          orderId:row.id,points:row.quote.points,productId:row.quote.productId
        });
        if (receipt?.orderId !== row.id || !validBalance(receipt.balance)) fail('BILLING_CHANGED');
      }
    } catch (error) {
      if (!debitAttempted) rejected = 'BILLING_UNAVAILABLE';
      else if (error.code === 'BILLING_INSUFFICIENT') rejected = error.code;
      else saved = await this.finish(row,'review','CHECK_DEBIT');
    }
    if (rejected) {
      await this.finish(row,'closed',rejected);
      fail(rejected);
    }
    if (!saved) {
      try { saved = await this.finish(row,'fulfilled'); }
      catch { saved = await this.finish(row,'review','DELIVERY_FAILED'); }
    }
    if (saved.changed) {
      service.updates.emit('room',saved.changed);
      await this.broadcastRoom(id);
    }
    const result = {order:publicOrder(saved.row)};
    if (saved.row.status === 'fulfilled') result.balance = receipt.balance;
    return result;
  }
}

module.exports = { PointSpends };
