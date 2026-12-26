'use strict';
const crypto = require('node:crypto');
const { isUuid } = require('./store');
const billing = require('./room-billing');

function publicOrder(row) {
  const { capacity, addHours, totalHours, amountFen, productId } = row.quote;
  return {
    orderId: row.id, roomId: row.room_id, createdAt: Number(row.created_at), status: row.status,
    kind:row.kind, points:row.quote.points, capacity, addHours, totalHours, amountFen, productId
  };
}

const PACKAGES = [10,20,30,50,100].map(points=>({points,amountFen:points*100}));
// Top-ups and room spends share a command namespace per WeChat user.
const lockWallet = (store,db,actor) =>
  store.commandLock(db,'points',actor,'00000000-0000-4000-8000-000000000001');

// No foreign key to rooms. Receipts and refund reviews remain accessible to
// the original purchaser after a room is deleted or transferred.
class Orders {
  constructor(store, service, provider, broadcastRoom) {
    Object.assign(this,{store,service,provider,broadcastRoom});
  }
  now() { return this.service.now(); }
  async myOrders(actor) {
    const { rows } = await this.store.query(
      "SELECT * FROM room_orders WHERE payer=$1 AND env=$2 ORDER BY status IN ('pending','review') DESC,created_at DESC LIMIT 100",
      [actor,this.provider?.environment ?? 0]);
    return { orders: rows.map(publicOrder) };
  }
  async topup(actor, input) {
    const {provider,store} = this;
    if (!this.service.paymentReady || !provider?.ready) throw Error('BILLING_UNAVAILABLE');
    const pkg = PACKAGES.find(p=>p.points === input.points);
    if (!isUuid(input.commandId) || !pkg || pkg.amountFen !== input.amountFen || input.roomId !== undefined) {
      throw Error('BILLING_INVALID');
    }
    const prior = async db => {
      const {rows:[row]} = await db.query('SELECT * FROM room_orders WHERE payer=$1 AND command_id=$2',[actor,input.commandId]);
      if (!row) return;
      if (row.kind !== 'topup' || row.env !== provider.environment || row.quote.points !== pkg.points) throw Error('BILLING_CHANGED');
      return {order: publicOrder(row)};
    };
    const duplicate = await prior(store);
    if (duplicate) return duplicate;
    let payer;
    try { payer = await provider.login(actor,input.code); }
    catch { throw Error('BILLING_UNAVAILABLE'); }
    return store.tx(async db => {
      await lockWallet(store,db,actor);
      const existing = await prior(db);
      if (existing) return existing;
      const active = await db.query("SELECT 1 FROM room_orders WHERE payer=$1 AND env=$2 AND status IN ('pending','review') LIMIT 1",
        [actor,provider.environment]);
      if (active.rows.length) throw Error('BILLING_PENDING');
      const id = crypto.randomBytes(16).toString('hex');
      const {rows:[row]} = await db.query(
        "INSERT INTO room_orders(id,kind,payer,command_id,openid,env,quote,status,created_at) VALUES ($1,'topup',$2,$3,$4,$5,$6,'pending',$7) RETURNING *",
        [id,actor,input.commandId,payer.openid,provider.environment,JSON.stringify(pkg),this.now()]);
      const order = publicOrder(row);
      return {order,payData:payer.sign(order)};
    });
  }
  async read(id, actor, cancel = false) {
    const {rows:[row]} = await this.store.query('SELECT * FROM room_orders WHERE payer=$1 AND id=$2',[actor,id]);
    if (!row || row.env !== (this.provider?.environment ?? 0)) throw Error('FORBIDDEN');
    if (row.kind !== 'spend' && row.status === 'pending' && (cancel || this.now() - Number(row.checked_at) >= 1200)) {
      return {order:publicOrder(await this.refresh(row,cancel))};
    }
    return {order:publicOrder(row)};
  }

  // Only signed push messages and authenticated WeChat order queries reach this
  // transaction. The room revision and payment receipt commit together.
  async update(id, receipt) {
    const {store} = this;
    let changed;
    const saved = await store.tx(async db => {
      const {rows:[row]} = await db.query('SELECT * FROM room_orders WHERE id=$1 FOR UPDATE',[id]);
      if (!row || row.kind === 'spend' || row.env !== receipt.env || this.provider.identity(receipt.openid) !== row.payer ||
          (row.openid && row.openid !== receipt.openid)) throw Error('FORBIDDEN');
      const now = this.now();
      const finish = async (status, reason = null, platformId = null) => {
        const {rows:[updated]} = await db.query(
          `UPDATE room_orders SET status=$2,reason=$3,platform_id=COALESCE(platform_id,$4),
             checked_at=$5,acknowledged=$6,openid=CASE WHEN $6 THEN '' ELSE openid END,
             granted_at=CASE WHEN $2='fulfilled' THEN $5 ELSE granted_at END WHERE id=$1 RETURNING *`,
          [row.id,status,reason,platformId,now,status !== 'fulfilled' || row.kind === 'topup' || receipt.push === true]);
        return updated;
      };
      if (receipt.kind === 'refund') {
        if (row.status === 'refunded') return row;
        // Never silently subtract time or capacity during an active session.
        if (row.granted_at !== null || receipt.amount !== row.quote.amountFen) return finish('review','REFUND_CHECK');
        return finish('refunded');
      }
      if (receipt.kind === 'closed') return row.status === 'pending' ? finish('closed') : row;
      if (receipt.kind === 'review') return row.status === 'pending' ? finish('review','CHECK_PAYMENT') : row;
      if (receipt.kind !== 'paid') throw Error('BILLING_INVALID');
      if (receipt.type !== row.kind || receipt.amount !== row.quote.amountFen ||
          (row.kind === 'topup' ? receipt.points !== row.quote.points : receipt.productId !== row.quote.productId) ||
          !receipt.platformId || typeof receipt.platformId !== 'string') throw Error('BILLING_CHANGED');
      if (row.status === 'fulfilled') {
        if (row.platform_id !== receipt.platformId) throw Error('BILLING_CHANGED');
        return row;
      }
      if (row.status === 'closed') return finish('review','LATE_PAYMENT',receipt.platformId);
      if (row.status !== 'pending') return row;
      // XPay already credited the personal balance. Record the receipt once.
      // Only a separate confirmed debit is allowed to grant room entitlement.
      if (row.kind === 'topup') return finish('fulfilled',null,receipt.platformId);
      const room = await store.room(row.room_id,db,true);
      if (!room || room.owner_id !== row.payer) return finish('review','ROOM_CHANGED',receipt.platformId);
      try { billing.apply(room,row.quote,now); }
      catch (e) {
        if (!e.code?.startsWith('BILLING_')) throw e;
        return finish('review','QUOTE_CHANGED',receipt.platformId);
      }
      room.state.version++;
      await store.save(db,room);
      changed = {roomId:room.id,ownerId:room.owner_id};
      return finish('fulfilled',null,receipt.platformId);
    });
    if (changed) {
      this.service.updates.emit('room',changed);
      await this.broadcastRoom(changed.roomId);
    }
    return saved;
  }

  async push(event) {
    const receipt = {openid:event.OpenId,env:this.provider.environment,push:true};
    if (event.Event === 'xpay_refund_notify') {
      if (event.RetCode !== 0) return;
      await this.update(event.MchOrderId,{...receipt,kind:'refund',amount:event.RefundFee});
      return;
    }
    const coin = event.Event === 'xpay_coin_pay_notify';
    if (!coin && event.Event !== 'xpay_goods_deliver_notify') throw Error('BILLING_INVALID');
    const info = coin ? event.CoinInfo : event.GoodsInfo;
    if (!info || (!coin && info.Quantity !== 1) || info.ActualPrice !== info.OrigPrice || info.Attach !== event.OutTradeNo) {
      throw Error('BILLING_CHANGED');
    }
    const row = await this.update(event.OutTradeNo,{
      ...receipt,kind:'paid',type:coin?'topup':'room',points:info.Quantity,amount:info.ActualPrice,productId:info.ProductId,platformId:event.WeChatPayInfo?.MchOrderNo
    });
    if (!['fulfilled','refunded'].includes(row.status)) throw Error('BILLING_CHANGED');
  }

  async refresh(row, cancel = false) {
    const {provider, store} = this;
    if (row.kind === 'spend' || !provider || provider.environment !== row.env) return row;
    const receipt = {openid:row.openid,env:row.env};
    const mark = kind => this.update(row.id,{...receipt,kind});
    await store.query('UPDATE room_orders SET checked_at=$2 WHERE id=$1',[row.id,this.now()]);
    let result;
    try { result = await provider.query(row); }
    catch {
      // A network failure/cancel event does not prove that no money moved.
      if (row.status === 'pending' && this.now() - Number(row.created_at) > 86400000) return mark('review');
      return row;
    }
    if (result.order_id !== row.id || result.env_type !== row.env + 1 ||
        (result.openid !== undefined && result.openid !== row.openid) || result.order_type !== 0) return mark('review');
    if (result.status === 6 || (result.status === 0 && (cancel || this.now() - Number(row.created_at) > 900000))) return mark('closed');
    if (result.status === 5) return mark('review');
    if (result.status === 8) return this.update(row.id,{...receipt,kind:'refund',amount:result.refund_fee});
    if (![2,4].includes(result.status)) return row;
    if (result.order_fee !== row.quote.amountFen || result.paid_fee !== row.quote.amountFen ||
        (row.kind === 'room' && result.product_id !== undefined && result.product_id !== row.quote.productId) ||
        !result.wx_order_id || (row.platform_id && row.platform_id !== result.wx_order_id)) return mark('review');
    if (row.kind === 'topup') {
      // Status 2 means paid, still awaiting delivery. Do not send a goods ACK
      // or try to credit coins ourselves. The next push/query confirms delivery.
      if (result.status !== 4) return row;
      return this.update(row.id,{...receipt,kind:'paid',type:'topup',points:row.quote.points,
        amount:result.paid_fee,platformId:result.wx_order_id});
    }
    if (result.status === 4) {
      if (row.status !== 'fulfilled') return mark('review');
    } else {
      // The query protocol need not return a product ID. The unique merchant
      // order ID is bound to exactly one server-signed SKU and payer.
      row = await this.update(row.id,{...receipt,kind:'paid',type:'room',amount:result.paid_fee,
        productId:row.quote.productId,platformId:result.wx_order_id});
      if (row.status !== 'fulfilled' || row.acknowledged) return row;
      try { await provider.notify(row.id); } catch { return row; }
    }
    await store.query("UPDATE room_orders SET acknowledged=TRUE,openid='' WHERE id=$1 AND status='fulfilled'",[row.id]);
    return row;
  }

  async sweep() {
    if (!this.provider) return;
    // Never retry a coin debit after a crash. It may already have succeeded.
    await this.store.query(
      "UPDATE room_orders SET status='review',reason='SPEND_INTERRUPTED',acknowledged=TRUE,openid='' WHERE env=$1 AND kind='spend' AND status='pending' AND created_at<$2",
      [this.provider.environment,this.now()-300000]);
    const {rows} = await this.store.query(
      "SELECT * FROM room_orders WHERE env=$1 AND kind<>'spend' AND NOT acknowledged AND checked_at<$2 AND status IN ('pending','fulfilled') ORDER BY checked_at LIMIT 20",
      [this.provider.environment,this.now()-300000]);
    for (const row of rows) {
      if (this.stopped) break;
      await this.refresh(row);
    }
  }
}
module.exports = { Orders, publicOrder, PACKAGES, lockWallet };
