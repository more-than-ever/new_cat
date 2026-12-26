'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Store } = require('./store');
const { Service } = require('./service');
const { preset } = require('./rules');
const grant = require('./test-support/grant');
const { describe, quote, apply } = require('./room-billing');

const HOUR = 3600000, clock = 1800000000000;
const state = room => describe(room, clock, 'enforce', true);
function fixture(n = 2) {
  const members = Array.from({length:n}, () => ({id:randomUUID()}));
  return { id:randomUUID(), owner_id:members[0].id, state:{members, rules:preset(8)} };
}
function purchase(room, capacity, addHours = 0, now = clock) {
  const q = quote(room, {capacity, addHours}, now);
  apply(room, q, now);
  return q;
}

test('8 / 15 / 30 / 60 are inclusive, 15 minutes includes the next hiding phase', () => {
  for (const [n, tier] of [[8,0],[9,15],[15,15],[16,30],[30,30],[31,60],[60,60]]) {
    const room = fixture(n);
    room.state.rules.chasingMs = 14 * 60000;
    assert.equal(state(room).roundSeconds, 900);
    assert.equal(state(room).requiredCapacity, tier);
    assert.equal(state(room).blockCode, tier ? 'BILLING_CAPACITY_REQUIRED' : null);
    if (tier) purchase(room,tier);
    assert.equal(state(room).blockCode,null);
    room.state.rules.customHidingMs = 61000;
    assert.equal(state(room).roundSeconds,901);
    assert.equal(state(room).blockCode,tier ? null : 'BILLING_TIME_REQUIRED');
  }
  assert.equal(state(fixture(61)).blockCode,'BILLING_LIMIT_REACHED');
});

test('fixed-price SKUs, capacity differences and every split of ten extension hours', () => {
  for (const [capacity, amount] of [[15,1000],[30,2000],[60,4000]]) {
    const room = fixture();
    const q = purchase(room,capacity);
    assert.equal(q.amountFen,amount);
    assert.equal(q.totalHours,2);
    assert.equal(q.productId,'cm_room_'+capacity);
  }
  for (let prior = 0; prior <= 9; prior++) {
    for (let next = 1; next <= 10 - prior; next++) {
      const room = fixture();
      purchase(room,15);
      const first = prior ? purchase(room,15,prior).amountFen : 0;
      room.state.billing.usedMs = room.state.billing.roomUsedMs = 543000;
      const upgrade = purchase(room,30);
      assert.equal(upgrade.amountFen,1000);
      assert.equal(upgrade.productId,'cm_upgrade_15_30');
      assert.equal(state(room).usedSeconds,543);
      assert.equal(state(room).totalHours,2+prior);
      const q = purchase(room,30,next);
      assert.equal(q.productId,'cm_extend_'+next+'_'+q.amountFen);
      const single = fixture();
      purchase(single,60);
      assert.equal(first+q.amountFen, purchase(single,60,prior+next).amountFen);
      assert.equal(state(room).remainingSeconds,(prior+next+2)*3600-543);
      assert.equal(purchase(room,60).amountFen,2000);
    }
  }
  const room = fixture();
  purchase(room,15);
  assert.equal(purchase(room,15,1).amountFen,600);
  assert.equal(purchase(room,60).amountFen,3000);
  assert.equal(purchase(room,60,1).amountFen,400);
  assert.equal(purchase(room,60,8).amountFen,4000);
  assert.equal(state(room).maxAddHours,0);
  assert.throws(()=>purchase(room,60,1), /BILLING_LIMIT_REACHED/);
});

test('invalid plans, stale orders and modified amounts never grant entitlements', () => {
  const room = fixture();
  for (const plan of [{}, {capacity:'15'}, {capacity:8}, {capacity:15,addHours:1}, {capacity:30,addHours:-1}]) {
    assert.throws(()=>quote(room,plan,clock),/BILLING_INVALID_PLAN/);
  }
  const q = quote(room,{capacity:15},clock);
  room.state.version = 100;
  for (const changed of [{productId:'other'},{amountFen:1},{totalHours:12},{capacity:30},{revision:'stale'}]) {
    assert.throws(()=>apply(room,{...q,...changed},clock+1000),/BILLING_CHANGED/);
    assert.equal(room.state.billing,undefined);
  }
  apply(room,q,clock+1000);
  assert.throws(()=>apply(room,q,clock+1000),/BILLING_CHANGED/);
  assert.throws(()=>purchase(room,30,1),/BILLING_INVALID_PLAN/);
  for (const n of [0, -1, 0.5, '2', NaN, Infinity, null, true]) {
    assert.throws(()=>purchase(room,15,n),/BILLING_INVALID_PLAN/);
  }
  purchase(room,30);
  assert.throws(()=>purchase(room,15),/BILLING_INVALID_PLAN/);
});

test('the 12-hour room cap includes previous free rounds and cannot oversell whole hours', () => {
  const room = fixture();
  room.state.billing = {roomUsedMs: 10*HOUR+1};
  assert.equal(state(room).maxAddHours,0);
  assert.throws(()=>purchase(room,15), /BILLING_LIMIT_REACHED/);
  room.state.billing.roomUsedMs = 12*HOUR-420000;
  assert.equal(state(room).blockCode,null);
  room.state.billing.roomUsedMs++;
  assert.equal(state(room).blockCode,'BILLING_LIMIT_REACHED');
  room.state.billing.roomUsedMs = 1000;
  purchase(room,15);
  assert.equal(state(room).maxAddHours,9);
  assert.throws(()=>purchase(room,15,10), /BILLING_LIMIT_REACHED/);
  purchase(room,15,9);
  assert.equal(state(room).remainingSeconds,11*3600);
  assert.equal(state(room).maxAddHours,0);
});

const store = new Store({dataDir:'memory://'});
before(()=>store.init());
after(()=>store.close());

async function setup(n, chaseMinutes, mode='enforce', hostMode='player') {
  let now = clock, seq = 0;
  const service = new Service(store,{now:()=>now,localTest:true});
  const host = randomUUID();
  const total = Math.max(2, n);
  const {roomId:id} = await service.create(host,{
    total, cats:1, mice:total-1, nickname:'房主', hostMode, chaseMinutes,
    venue:{lat:32, lng:118, radiusM:200, confirmed:true}
  });
  const players = hostMode === 'player' ? [host] : [];
  while (players.length < n) {
    const id2 = randomUUID();
    await service.join(id,id2,'成员'+players.length);
    players.push(id2);
  }
  service.billingMode = mode;
  service.paymentReady = true;
  const ready = async (ids=players) => {
    for (const actor of ids) {
      await service.location(id,actor,{lat:32,lng:118,accuracy:6,sampledAt:now,sampleSeq:++seq,coordinateSystem:'gcj02'});
      await service.ready(id,actor,true);
    }
  };
  const buy = (cap,h=0) => service.mutate(id,host,room=>purchase(room,cap,h,now));
  return {service,id,host,players,ready,buy,
    advance:ms=>{now+=ms;}, read:()=>service.read(id,host), start:()=>service.start(id,host)};
}

test('off preserves old behavior, observe only warns, owner-only projection and next-round enforcement',async () => {
  const {service:s,id,host,players,ready,start,read} = await setup(9,15,'off');
  assert.equal('billing' in await read(),false);
  await ready(players.slice(0,2));
  s.billingMode='observe';
  const lobby = await read();
  assert.equal(lobby.billing.players,9);
  assert.equal(lobby.billing.blockCode,'BILLING_CAPACITY_REQUIRED');
  assert.equal('billing' in await s.read(id,players[1]),false);
  const live = await start();
  assert.equal(live.match.phase,'HIDING');
  assert.equal(live.billing.players,9);
  s.billingMode='enforce';
  await s.cancel(id,host);
  await ready(players.slice(0,2));
  await assert.rejects(start(),/BILLING_CAPACITY_REQUIRED/);
  assert.equal((await read()).match.phase,'CANCELLED');
  await s.kick(id,host,players[8]);
  await assert.rejects(start(),/BILLING_TIME_REQUIRED/);
  const version = (await read()).version;
  await s.setSettings(id,host,{commandId:randomUUID(),expectedVersion:version,chaseMinutes:14});
  await ready(players.slice(0,2));
  assert.equal((await start()).billing.blockCode,null);
});

test('one last free slot is serialized, admission retries survive, and revival rechecks seats', async () => {
  const {service:s,id,host,players,ready,start,read,buy} = await setup(7,6);
  await ready();
  const round = await start();
  const candidates = [randomUUID(),randomUUID()];
  await grant(s,id,candidates);
  const joins = await Promise.allSettled(candidates.map(actor=>s.join(id,actor,'申请')));
  assert.equal(joins.filter(x=>x.status==='fulfilled').length,1);
  const rejected = joins.findIndex(x=>x.status==='rejected');
  assert.equal(joins[rejected].reason.code,'BILLING_CAPACITY_REQUIRED');
  assert.equal((await read()).billing.players,8);
  assert.equal((await s.join(id,candidates[1-rejected],'重试')).status,'joining');
  const mouse = round.roster.find(p=>p.role==='mouse' && p.id!==host).id;
  await s.leave(id,mouse);
  assert.equal((await read()).billing.players,7);
  await s.join(id,candidates[rejected],'重试');
  const decision = {commandId:randomUUID(),action:'revive',playerId:mouse};
  await assert.rejects(s.ruling(id,host,decision),/BILLING_CAPACITY_REQUIRED/);
  assert.equal((await s.join(id,mouse,'重连')).status,'left');
  assert.equal((await s.join(id,players[0],'房主')).status,'active');
  await buy(15);
  assert.equal((await s.ruling(id,host,decision)).billing.players,9);
  assert.equal((await read()).billing.players,9);
});

test('paused, shortened and restored time uses the net round plan, not the sum of adjustments',async () => {
  const {service:s,id,host,ready,start,read,advance,buy} = await setup(2,14);
  await ready();
  await start();
  advance(80000);
  await s.pause(id,host,'emergency');
  const extend = minutes => s.extendTime(id,host,{commandId:randomUUID(),minutes});
  await assert.rejects(extend(2),/BILLING_TIME_REQUIRED/);
  assert.equal((await extend(-2)).billing.roundSeconds,780);
  assert.equal((await extend(2)).billing.roundSeconds,900);
  advance(HOUR);
  assert.equal((await read()).billing.roomUsedSeconds,80);
  await buy(15);
  assert.equal((await read()).billing.usedSeconds,0);
  await extend(2);
  await s.resume(id,host);
  advance(20000);
  await s.broadcast(id,host,{commandId:randomUUID(),preset:'last_2min'});
  assert.equal((await read()).billing.usedSeconds,20);
  assert.equal((await read()).billing.roundSeconds,220);
  advance(20*60000);
  const ended=await read();
  assert.equal(ended.match.phase,'FINISHED');
  assert.equal(ended.billing.usedSeconds,140);
  assert.equal(ended.billing.roomUsedSeconds,220);
  assert.equal(ended.billing.maxAddHours,9);
  assert.equal((await read()).billing.usedSeconds,140);
});

test('two complete paid rounds, last-second extension guard, cancellation and a top-up', async () => {
  const {service:s,id,host,ready,start,read,advance,buy} = await setup(2,59);
  await ready();
  await assert.rejects(start(),/BILLING_TIME_REQUIRED/);
  await buy(15);
  await start();
  advance(HOUR);
  assert.equal((await read()).billing.remainingSeconds,3600);
  await ready();
  await start();
  advance(HOUR-1000);
  const extend = {commandId:randomUUID(),minutes:10};
  await assert.rejects(s.extendTime(id,host,extend,{allowTen:true}),/BILLING_TIME_REQUIRED/);
  assert.equal((await read()).match.remainingMs,1000);
  advance(1000);
  assert.equal((await read()).billing.remainingSeconds,0);
  await ready();
  await assert.rejects(start(),/BILLING_TIME_REQUIRED/);
  await buy(15,1);
  await start();
  advance(20000);
  await s.pause(id,host,'emergency');
  advance(HOUR);
  await s.cancel(id,host);
  assert.equal((await read()).billing.usedSeconds,7220);
  assert.equal((await read()).billing.remainingSeconds,3580);
});

test('officials and bots do not consume seats; a second human ends a solo rehearsal', async () => {
  const {service:s,id,host,ready,start,read,advance,buy} = await setup(1,16);
  const bot = await s.addSimulatedPlayer(id,host,{commandId:randomUUID()});
  await ready([host,bot.playerId]);
  const first = await start();
  assert.equal(first.billing.players,1);
  assert.equal(first.billing.rehearsal,true);
  advance(30000);
  const other = randomUUID();
  await grant(s,id,[other]);
  await assert.rejects(s.join(id,other,'真人'),/BILLING_TIME_REQUIRED/);
  await buy(15);
  await s.join(id,other,'真人');
  advance(5000);
  assert.equal((await read()).billing.usedSeconds,5);
  const ref = await setup(8,14,'enforce','referee');
  await ref.ready();
  const live = await ref.start();
  assert.equal(live.billing.players,8);
  assert.equal(live.billing.rehearsal,false);
  assert.equal('billing' in await ref.service.read(ref.id,ref.players[0]),false);
});

test('playing host becoming an official frees one seat; pause, restart and finish consume only played time',async () => {
  const {service:s,id,host,players,ready,start,read,advance,buy} = await setup(3,15);
  await buy(15);
  await ready();
  const roles = (await store.room(id)).state.lobbyRoles;
  if (roles[host] === 'cat') await s.lobbySwap(id,host,{playerA:host,playerB:players[1]});
  const started = await start();
  assert.equal(started.billing.players,3);
  advance(25000);
  assert.equal((await s.becomeReferee(id,host)).billing.players,2);
  await s.pause(id,host,'referee');
  advance(2*HOUR);
  await s.recover();
  const paused = await read();
  assert.equal(paused.match.pauseReason,'server_restart');
  assert.equal(paused.billing.usedSeconds,25);
  await s.resume(id,host);
  advance(5000);
  const command = {commandId:randomUUID(),matchId:started.match.id};
  const ended = await s.finishNow(id,host,command);
  assert.equal(ended.billing.usedSeconds,30);
  advance(2*HOUR);
  assert.equal((await s.finishNow(id,host,command)).billing.usedSeconds,30);
  assert.equal(ended.billing.revision,started.billing.revision);
  await s.leave(id,host);
  const newOwner = (await store.room(id)).owner_id;
  assert.equal(players.includes(newOwner),true);
  assert.equal((await s.read(id,newOwner)).billing.usedSeconds,30);
  await assert.rejects(read(), /NOT_MEMBER/);
});
