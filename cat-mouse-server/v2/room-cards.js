'use strict';

const { isUuid } = require('./store');
const { lockWallet } = require('./billing-orders');
const billing = require('./room-billing');

const GIFT = 3;
const COST = {0:0,15:1,30:2,60:4};

// No room or session FK. Deleting a room, signing out and expiry of command
// receipts must never make a second welcome grant possible.
async function init(store) {
  await store.query('CREATE TABLE IF NOT EXISTS welcome_cards (actor UUID PRIMARY KEY, granted_at BIGINT NOT NULL, remaining SMALLINT NOT NULL CHECK(remaining BETWEEN 0 AND 3))');
  await store.query('CREATE TABLE IF NOT EXISTS room_card_uses (actor UUID NOT NULL REFERENCES welcome_cards(actor), command_id UUID NOT NULL, room_id UUID NOT NULL, capacity SMALLINT NOT NULL, revision TEXT NOT NULL, cost SMALLINT NOT NULL CHECK(cost BETWEEN 1 AND 3), used_at BIGINT NOT NULL, remaining SMALLINT NOT NULL CHECK(remaining BETWEEN 0 AND 2), PRIMARY KEY(actor,command_id))');
}

// The same insert also covers an authenticated session issued before rollout.
async function welcome(db, actor, now) {
  const {rows:[created]} = await db.query(
    'INSERT INTO welcome_cards(actor,granted_at,remaining) VALUES ($1,$2,$3) ON CONFLICT(actor) DO NOTHING RETURNING remaining',
    [actor,now,GIFT]);
  if (created) return {remaining:GIFT, awarded:GIFT};
  const {rows:[row]} = await db.query('SELECT remaining FROM welcome_cards WHERE actor=$1',[actor]);
  return {remaining:row.remaining, awarded:0};
}

function receipt(row) {
  return {roomId:row.room_id,capacity:row.capacity,cost:row.cost,remaining:row.remaining,usedAt:Number(row.used_at)};
}

async function wallet(store,actor,now) {
  return store.tx(async db=>{
    const {awarded}=await welcome(db,actor,now);
    const {rows:[row]}=await db.query('SELECT remaining FROM welcome_cards WHERE actor=$1 FOR SHARE',[actor]);
    const {rows}=await db.query('SELECT * FROM room_card_uses WHERE actor=$1 ORDER BY remaining',[actor]);
    return {remaining:row.remaining,granted:GIFT,uses:rows.map(receipt),...(awarded?{awarded}:{})};
  });
}

function cardCost(before, after) {
  return COST[after]-COST[before];
}

async function redeem({store,service,broadcastRoom},id,actor,input) {
  if (service.billingMode!=='enforce') throw Error('BILLING_DISABLED');
  const {capacity,commandId,revision,expectedCards,cost} = input || {};
  if (!isUuid(id) || !isUuid(commandId) || ![15,30,60].includes(capacity) ||
      !Number.isInteger(expectedCards) || expectedCards<0 || expectedCards>GIFT ||
      !Number.isInteger(cost) || cost<1 || typeof revision!=='string' ||
      (input.addHours!==undefined && input.addHours!==0)) throw Error('BILLING_INVALID');
  const {used,changed} = await store.tx(async db=>{
    await lockWallet(store,db,actor);
    const {rows:[prior]} = await db.query('SELECT * FROM room_card_uses WHERE actor=$1 AND command_id=$2',[actor,commandId]);
    if (prior) {
      if (prior.room_id!==id || prior.revision!==revision || prior.capacity!==capacity ||
          prior.cost!==cost || prior.remaining+cost!==expectedCards) throw Error('BILLING_CHANGED');
      return {used:prior};
    }
    const room = await store.room(id,db,true);
    if (!room) throw Error('ROOM_NOT_FOUND');
    if (room.owner_id!==actor) throw Error('FORBIDDEN');
    const now=service.now(), info=billing.describe(room,now);
    const q=billing.quote(room,{capacity,addHours:0},now);
    if (q.revision!==revision || cardCost(info.capacity,capacity)!==cost ||
        capacity<info.requiredCapacity) throw Error('BILLING_CHANGED');
    const pending = await db.query(
      "SELECT 1 FROM room_orders WHERE (room_id=$1 OR payer=$2) AND status IN ('pending','review') LIMIT 1",[id,actor]);
    if (pending.rows.length) throw Error('BILLING_PENDING');
    const {rows:[card]} = await db.query(
      'UPDATE welcome_cards SET remaining=remaining-$2 WHERE actor=$1 AND remaining=$3 AND remaining>=$2 RETURNING remaining',
      [actor,cost,expectedCards]);
    if (!card) throw Error('ROOM_CARDS_CHANGED');
    billing.apply(room,q,now);
    room.state.version++;
    await store.save(db,room);
    const {rows:[used]}=await db.query(
      'INSERT INTO room_card_uses(actor,command_id,room_id,capacity,revision,cost,used_at,remaining) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
      [actor,commandId,id,capacity,revision,cost,now,card.remaining]);
    return {used,changed:true};
  });
  if (changed) {
    service.updates.emit('room',{roomId:id,ownerId:actor});
    await broadcastRoom(id);
  }
  return receipt(used);
}

module.exports={init,welcome,wallet,redeem,cardCost};
