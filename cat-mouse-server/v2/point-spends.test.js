'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Store } = require('./store');
const { Service } = require('./service');
const { PointSpends } = require('./point-spends');
const { Orders } = require('./billing-orders');
const billing = require('./room-billing');

const store = new Store({dataDir:'memory://'});
before(() => store.init());
after(() => store.close());

const ip = '127.0.0.1';
async function fixture(actor = randomUUID()) {
  const service = new Service(store,{localTest:true});
  service.billingMode = 'enforce';
  service.paymentReady = true;
  const create = async (owner=actor) => (await service.create(owner,{
    nickname:'测试',total:8,chaseMinutes:15,venue:{lat:32,lng:118,radiusM:200,confirmed:true}
  })).roomId;
  const id = await create();
  const calls = {login:0,balance:0,debited:[],changed:[],broadcast:[]};
  let wallet = 100;
  const provider = {
    ready:true, environment:1,
    identity:openid => openid.slice(5),
    async login(payer,code) {
      calls.login++;
      assert.equal(code,'mock-code');
      return {openid:'user-'+payer};
    },
    async balance(session,source) {
      assert.equal(source,ip);
      calls.balance++;
      return wallet;
    },
    async debit(session,source,order) {
      assert.equal(source,ip);
      assert.equal(session.openid,'user-'+actor);
      calls.debited.push(order);
      wallet -= order.points;
      return {orderId:order.orderId,balance:wallet};
    }
  };
  const broadcast = async roomId => {
    const room = await store.room(roomId);
    calls.broadcast.push({id:roomId,version:room.state.version});
  };
  const spends = new PointSpends(store,service,provider,broadcast);
  service.updates.on('room',change=>calls.changed.push(change));
  const plan = async (capacity=15,addHours=0,roomId=id) => {
    const q = billing.quote(await store.room(roomId),{capacity,addHours},service.now());
    return {capacity,addHours,revision:q.revision,points:q.amountFen/100,expectedBalance:wallet,
      commandId:randomUUID(),code:'mock-code'};
  };
  const spend = (input,roomId=id,payer=actor) => spends.spend(roomId,payer,input,ip);
  const row = async input => (await store.query(
    'SELECT * FROM room_orders WHERE command_id=$1 AND payer=$2',[input.commandId,actor])).rows[0];
  return {actor,id,service,calls,provider,plan,spend,row,create};
}

test('room, upgrade and split renewal debit 10 + 10 + 6 + 4 points once and deliver before broadcasting',async () => {
  const f = await fixture();
  let version = (await store.room(f.id)).state.version;
  for (const [capacity,add,points,left,hours] of [[15,0,10,90,2],[30,0,10,80,2],[30,1,6,74,3],[30,1,4,70,4]]) {
    const input = await f.plan(capacity,add);
    const {order,balance} = await f.spend(input);
    assert.equal(balance,left);
    assert.equal(order.status,'fulfilled');
    assert.equal(order.kind,'spend');
    assert.equal(order.points,points);
    assert.equal(order.totalHours,hours);
    assert.equal(order.capacity,capacity);
    const db = await f.row(input);
    assert.equal(db.quote.amountFen,points*100);
    assert.equal(db.quote.points,points);
    assert.equal(db.acknowledged,true);
    assert.equal(db.openid,'');
    assert.ok(db.granted_at);
    assert.doesNotMatch(JSON.stringify(db),/mock-code|expectedBalance|127\.0\.0\.1/);
    assert.deepEqual(f.calls.debited.at(-1),{orderId:order.orderId,productId:db.quote.productId,points});
    assert.deepEqual(f.calls.broadcast.at(-1),{id:f.id,version:++version});
    assert.deepEqual(await f.spend(input),{order});
  }
  assert.equal(f.calls.login,4);
  assert.equal(f.calls.debited.length,4);
  assert.equal(f.calls.changed.length,4);
  assert.equal(f.calls.broadcast.length,4);
});

test('one pending spend serializes a wallet across rooms, even on a second service instance',{timeout:8000}, async () => {
  const f = await fixture(), other = await f.create();
  const input = await f.plan(), cross = await f.plan(15,0,other);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const debit = f.provider.debit;
  f.provider.debit = async (...args) => {
    entered.resolve();
    await release.promise;
    return debit(...args);
  };
  const first = f.spend(input);
  await entered.promise;
  const peer = new PointSpends(store,f.service,f.provider,async()=>{});
  try {
    const duplicate = await peer.spend(f.id,f.actor,input,ip);
    assert.equal(duplicate.order.status,'pending');
    await assert.rejects(peer.spend(other,f.actor,cross,ip),/BILLING_PENDING/);
    await assert.rejects(f.spend({...input,commandId:randomUUID()}),/BILLING_PENDING/);
    assert.equal(f.calls.login,1);
    assert.equal((await store.room(f.id)).state.billing,undefined);
  } finally { release.resolve(); }
  assert.equal((await first).order.status,'fulfilled');
  assert.equal(f.calls.debited.length,1);
  await assert.rejects(f.spend(cross,other),/BILLING_CHANGED/);
  assert.equal((await f.row(cross)).status,'closed');
  assert.equal(f.calls.debited.length,1);
});

test('server-sourced points, consent revision, owner, environment and command scope all have to match',async () => {
  const f = await fixture(), other = await f.create(), input = await f.plan();
  await assert.rejects(f.spend(input,f.id,randomUUID()),/FORBIDDEN/);
  for (const patch of [{points:1},{points:'10'},{expectedBalance:1.1},{revision:'old'},{commandId:'x'},{addHours:2}]) {
    await assert.rejects(f.spend({...input,...patch}),/BILLING_(INVALID|CHANGED)/);
  }
  f.service.paymentReady = false;
  await assert.rejects(f.spend(input),/BILLING_UNAVAILABLE/);
  f.service.paymentReady = true;
  assert.equal(f.calls.login,0);
  await f.spend(input);
  await assert.rejects(f.spend(input,other),/BILLING_CHANGED/);
  await assert.rejects(f.spend({...input,points:9}),/BILLING_CHANGED/);
  f.provider.environment = 0;
  await assert.rejects(f.spend(input),/BILLING_CHANGED/);
  f.provider.environment = 1;
  await f.spend(await f.plan(30));
  const extend = await f.plan(30,10);
  await assert.rejects(f.spend({...extend,capacity:15,addHours:0}),/BILLING_INVALID_PLAN/);
  await assert.rejects(f.spend({...extend,addHours:11}),/BILLING_LIMIT_REACHED/);
  assert.equal(f.calls.debited.length,2);
});

test('a legacy room payment or an unrelated top-up cannot be mistaken for this command',async () => {
  const f = await fixture(), input = await f.plan();
  await store.query(`INSERT INTO room_orders(id,room_id,payer,command_id,openid,env,quote,status,created_at,kind)
    VALUES ($1,NULL,$2,$3,'',1,'{}','fulfilled',1,'topup'),
           ($4,$5,$2,$6,'',1,'{}','review',1,'room')`,
    [randomUUID(),f.actor,input.commandId,randomUUID(),f.id,randomUUID()]);
  await assert.rejects(f.spend(input),/BILLING_CHANGED/);
  await assert.rejects(f.spend(await f.plan()),/BILLING_PENDING/);
  assert.equal(f.calls.login,0);
});

test('insufficient funds close the attempt without granting; stale balance requires new consent',async () => {
  const f = await fixture();
  const q = await f.plan();
  f.provider.balance = async () => 9;
  await assert.rejects(f.spend(q),/BILLING_INSUFFICIENT/);
  assert.equal((await f.row(q)).status,'closed');
  assert.equal((await f.spend(q)).order.status,'closed');
  f.provider.balance = async () => 200;
  await assert.rejects(f.spend(await f.plan()),/BILLING_CHANGED/);
  assert.equal(f.calls.debited.length,0);
  f.provider.balance = async () => 100;
  f.provider.debit = async () => { throw Object.assign(Error('no funds'),{code:'BILLING_INSUFFICIENT'}); };
  const declined = await f.plan();
  await assert.rejects(f.spend(declined),/BILLING_INSUFFICIENT/);
  assert.equal((await f.row(declined)).status,'closed');
  assert.equal((await store.room(f.id)).state.billing,undefined);
});

test('a failed login or balance lookup never locks a wallet that was not debited',async () => {
  for (const fault of ['login','wrongActor','balance']) {
    const f = await fixture(), input = await f.plan();
    const original = {...f.provider};
    if (fault==='wrongActor') f.provider.login = async()=>({openid:'user-'+randomUUID()});
    else f.provider[fault] = async()=>{throw Error('offline');};
    await assert.rejects(f.spend(input),/BILLING_UNAVAILABLE/);
    assert.equal((await f.row(input)).status,'closed');
    assert.equal(f.calls.debited.length,0);
    Object.assign(f.provider,original);
    assert.equal((await f.spend(await f.plan())).order.status,'fulfilled');
  }
});

test('ambiguous debit answers go to review and never authorize a second debit',async () => {
  for (const fault of ['debit','wrongId','badBalance']) {
    const f = await fixture(), other = await f.create();
    const input = await f.plan();
    let attempts=0;
    if (fault==='wrongId' || fault==='badBalance') f.provider.debit = async (_,__,order) => {
      attempts++;
      return fault==='wrongId'?{orderId:'other',balance:90}:{orderId:order.orderId,balance:-1};
    };
    else f.provider[fault] = async()=>{attempts++;throw Error('timeout');};
    const result = await f.spend(input);
    assert.equal(result.order.status,'review');
    assert.equal(result.balance,undefined);
    assert.deepEqual(await f.spend(input),result);
    await assert.rejects(f.spend(await f.plan(15,0,other),other),/BILLING_PENDING/);
    assert.ok(attempts<=1);
    assert.equal((await store.room(f.id)).state.billing,undefined);
    assert.equal(f.calls.broadcast.length,0);
  }
});

test('a slow balance or debit reply cannot reopen a spend already quarantined by recovery',async () => {
  for (const method of ['balance','debit']) {
    const f = await fixture(), input = await f.plan();
    const orders = new Orders(store,f.service,f.provider,async()=>{});
    const original = f.provider[method];
    f.provider[method] = async (...args) => {
      const result = await original(...args);
      const now = f.service.now();
      f.service.now = () => now+301000;
      await orders.sweep();
      return result;
    };
    const result = await f.spend(input);
    assert.equal(result.order.status,'review');
    assert.equal((await f.row(input)).reason,'SPEND_INTERRUPTED');
    assert.equal((await store.room(f.id)).state.billing,undefined);
    assert.deepEqual(await f.spend(input),result);
    assert.equal(f.calls.debited.length,method==='balance'?0:1);
  }
});

test('transfer, deletion, changed entitlement or storage failure after debit are reviewed without double delivery',{timeout:8000},async () => {
  for (const fault of ['transfer','delete','stale','save']) {
    const f = await fixture(), input = await f.plan(), debit = f.provider.debit;
    const version = (await store.room(f.id)).state.version;
    const save = store.save;
    f.provider.debit = async (...args) => {
      const receipt = await debit(...args);
      if (fault==='transfer') await store.query('UPDATE rooms SET owner_id=$2 WHERE id=$1',[f.id,randomUUID()]);
      if (fault==='delete') await f.service.deleteRoom(f.id,f.actor);
      if (fault==='stale') await store.query("UPDATE rooms SET state=state || '{\"billing\":{\"revision\":\"changed\"}}'::jsonb WHERE id=$1",[f.id]);
      if (fault==='save') store.save = async (...params) => {
        await save.apply(store,params);
        throw Error('rollback');
      };
      return receipt;
    };
    try {
      const result = await f.spend(input);
      assert.equal(result.order.status,'review');
      assert.deepEqual(await f.spend(input),result);
      assert.equal(f.calls.debited.length,1);
      assert.equal(f.calls.broadcast.length,0);
      const room = await store.room(f.id);
      assert.equal(room?.state.billing?.capacity,undefined);
      if (room) assert.equal(room.state.version,version);
    } finally { store.save = save; }
  }
});
