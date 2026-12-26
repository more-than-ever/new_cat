'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {Client} = require('pg');
const {createServer} = require('./server');
const {Store} = require('./store');
const {Service} = require('./service');
const qr = require('../shared/qr-protocol');
const numbers = require('./room-numbers');

const form = {total:6,cats:2,mice:4,nickname:'主持',venue:{lat:32,lng:118,radiusM:200,confirmed:true}};
const native = process.env.ROOM_NUMBER_TEST_DATABASE_URL;

async function fixture(t,roomCodeMode) {
  // Always isolate these data-changing pool tests from other suites and from production.
  const schema = 'numbers_' + randomUUID().replaceAll('-','');
  let admin,dbUrl,ctx,now = Date.now();
  t.after(async () => {
    if(ctx) await ctx.close();
    if(admin) {
      try { await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE'); }
      finally { await admin.end(); }
    }
  });
  if(native) {
    const url = new URL(native);
    assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname));
    assert.match(url.pathname,/^\/[a-z0-9_]+_roomnumbertest$/);
    assert.equal(url.search,'');
    admin = new Client({connectionString:url.toString()});
    await admin.connect();
    await admin.query('CREATE SCHEMA '+schema);
    url.searchParams.set('options','-c search_path='+schema);
    dbUrl = url.toString();
  }
  ctx = await createServer({env:{NODE_ENV:'test',HOST:'127.0.0.1',ENABLE_LOCAL_TEST_IDENTITIES:'true',
    DATABASE_URL:dbUrl,DATA_DIR:'memory://',ROOM_CODE_MODE:roomCodeMode},now:()=>now});
  await new Promise((resolve,reject)=>ctx.server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const root = 'http://127.0.0.1:'+ctx.server.address().port+'/api/v2/';
  async function call(path, identity, body, status=200, method=body?'POST':'GET') {
    const res = await fetch(root+path,{method,headers:{
      'X-Organizer-Request':'1','Content-Type':'application/json',
      ...(identity?.token?{Authorization:'Bearer '+identity.token}:{}),
      ...(identity?.cookie?{Cookie:identity.cookie}:{})
    },body:body?JSON.stringify(body):undefined});
    const data = await res.json();
    assert.equal(res.status,status,method+' '+path+' received '+JSON.stringify(data).slice(0,120));
    const cookie = res.headers.get('set-cookie');
    if(cookie) data.cookie = cookie.split(';')[0];
    return data;
  }
  return {ctx,dbUrl,call,now:()=>now,step:ms=>{now+=ms;}};
}

test('manual numbers, strict bound links, old invites, pairing codes and capture QR stay distinct', () => {
  const id=randomUUID(),match=randomUUID();
  for(const code of ['0000','0001','0427','9999']) {
    const inv=qr.invite(code,id);
    assert.equal(qr.clipboardCode(' 房间号：'+code+' '),code);
    assert.deepEqual(qr.readEntry({result:JSON.stringify(inv)}),{code,roomRef:id});
    assert.equal(qr.launch({roomCode:code,roomRef:id}),code);
    assert.equal(qr.launch({roomCode:code}),'');
    assert.throws(()=>qr.invite(code));
    assert.throws(()=>qr.readInvite({result:JSON.stringify({kind:qr.INVITE,code})}));
    assert.throws(()=>qr.readCapture({result:JSON.stringify(inv)},id,match));
  }
  for(const bad of ['123','ABC1','12345','1234ABCD5678','1234 ABCD 5678','验证码 0427','2026 年 12 月','房间码 1234 另一个房号 0011','https://example.org/?roomCode=0427']) {
    assert.equal(qr.clipboardCode(bad),'');
    assert.equal(qr.launch({roomCode:bad,roomRef:id}),'');
  }
  assert.equal(qr.code(1234),false);
  assert.equal(qr.clipboardCode('房号 abcde12345'),'ABCDE12345');
  const old=qr.invite('00ACCA0001');
  assert.deepEqual(old,{kind:'catmouse.room.v1',code:'00ACCA0001'});
  assert.equal(qr.readInvite({result:JSON.stringify(old)}),old.code);
  assert.equal(qr.path(old.code),'/pages/index/index?roomCode='+old.code);
});

test('rollout mode changes issuance only and keeps both code families readable',async t=>{
  await assert.rejects(createServer({env:{NODE_ENV:'test',ROOM_CODE_MODE:'bad',DATA_DIR:'memory://'}}),/INVALID_ROOM_CODE_MODE/);
  const {ctx:{store,service},call}=await fixture(t,'legacy');
  const host=await store.createSession(),guest=await store.createSession();
  const old=await call('rooms',host,form);
  assert.match(old.code,/^[0-9A-F]{10}$/);
  service.roomCodeMode='short';
  const fresh=await call('rooms',host,form);
  assert.match(fresh.code,/^\d{4}$/);
  assert.equal((await call('rooms/'+old.code+'/join',guest,{nickname:'游客'})).roomId,old.roomId);
  service.roomCodeMode='legacy';
  assert.equal((await call('rooms/'+fresh.code+'/join',guest,{nickname:'游客',roomRef:fresh.roomId})).roomId,fresh.roomId);
  assert.equal((await call('rooms/'+old.roomId+'/invite',guest)).path,qr.path(old.code));
  assert.equal((await call('rooms/'+fresh.roomId+'/invite',guest)).path,qr.path(fresh.code,fresh.roomId));
});

test('kicked player loses membership and must request live admission through every old entry path',async t=>{
  const {ctx:{store},call,now,step}=await fixture(t);
  const host=await store.createSession(),guest=await store.createSession(),other=await store.createSession();
  const {roomId}=await call('rooms',host,{...form,total:2,cats:1,mice:1});
  await store.query("UPDATE rooms SET code='0000' WHERE id=$1",[roomId]);
  const root='rooms/'+roomId,short='rooms/0000',bound={nickname:'访客',roomRef:roomId};
  const link=await call('shares',host,{kind:'room',room:'0000',roomRef:roomId});
  await call(short+'/join',guest,bound);
  await call(root+'/kick',host,{playerId:guest.id});
  assert.equal((await call(root,guest,undefined,403)).error,'NOT_MEMBER');
  // Existing lobby policy permits joining again while the host can still remove members.
  await call(short+'/join',guest,bound);
  await call(root+'/kick',host,{playerId:guest.id});
  await call(short+'/join',other,{nickname:'队员'});
  for(const user of [host,other]){
    await call(root+'/location',user,{lat:32,lng:118,accuracy:4,sampledAt:now(),sampleSeq:1,coordinateSystem:'gcj02'});
    await call(root+'/ready',user,{ready:true});
  }
  await call(root+'/start',host,{});
  const refreshed=await store.createSession(guest.id);
  assert.equal((await call(short+'/join',guest,bound,400)).error,'APPROVAL_REQUIRED');
  assert.equal((await call(short+'/join',refreshed,{nickname:'手输'},400)).error,'APPROVAL_REQUIRED');
  assert.equal((await call(root+'/join',guest,{nickname:'重连'},400)).error,'APPROVAL_REQUIRED');
  assert.equal((await call('shares/join',refreshed,{...link,nickname:'重连'},400)).error,'APPROVAL_REQUIRED');
  const view=await call('shares/view',guest,link);
  assert.equal(view.status,'open');
  assert.equal(view.delaySeconds,30);
  assert.equal(view.frame,undefined);
  assert.equal(view.watch,'buffering');
  step(29999);
  assert.equal((await call('shares/view',guest,link)).frame,undefined);
  step(1);
  assert.equal((await call('shares/view',guest,link)).ageSeconds,30);
  await call('shares/apply',guest,{...link,nickname:'访客'});
  const request=(await call(root,host)).friendRequests[0];
  await call(root+'/friend-requests',host,{id:request.id,approve:true});
  assert.equal((await call(short+'/join',guest,bound)).status,'joining');
  assert.equal((await call('shares/view',guest,link)).status,'member');
});

test('digits survive the HTTP, organizer and invitation flow, stale bound entries never transfer to the next room',async t=>{
  const {ctx:{store,service},call,step,now} = await fixture(t);
  const host=await store.createSession(),guest=await store.createSession(),official=await store.createSession();
  const command={...form,commandId:randomUUID()};
  const created=await call('rooms',host,command),id=created.roomId,code='0042';
  assert.match(created.code,/^\d{4}$/);
  await store.query("UPDATE rooms SET code='0042' WHERE id=$1",[id]);
  const short='rooms/'+code,room='rooms/'+id;
  const invite=await call(room+'/invite',host);
  assert.equal(invite.path,qr.path(code,id));
  assert.equal((await call(short+'/join',guest,{nickname:'访客',roomRef:id})).roomId,id);
  assert.equal((await call(room,guest)).code,code);
  const link=await call('shares',guest,{kind:'room',room:code,roomRef:id});
  assert.equal((await call('shares/view',guest,link)).roomId,id);
  assert.deepEqual(await call(short+'/organizer/check-in',official,{nickname:'场外裁判',roomRef:id}),{approved:false});
  await call(room+'/organizer/pair',official,{},403);
  await call('organizer/login',null,{code},400);
  const ticket=await call(room+'/organizer/pair',host,{});
  assert.match(ticket.code,/^[0-9A-F]{12}$/);
  const desk=await call('organizer/login',null,{code:ticket.code});
  const list=await call('organizer/workspace',desk);
  assert.equal(list.rooms.find(r=>r.id===id).code,code);
  const state=await call('organizer/state',desk);
  await call('organizer/referee',desk,{commandId:randomUUID(),expectedVersion:state.version,playerId:official.id,enabled:true},200,'PUT');
  const approved=await call(short+'/organizer/check-in',official,{nickname:'场外裁判'});
  assert.deepEqual(approved,{approved:true,roomId:id});
  assert.equal((await call(room+'/organizer/pair',official,{})).role,'referee');
  await service.deleteRoom(id,host.id);
  assert.equal((await call('rooms',host,command,400)).error,'ROOM_NOT_FOUND');
  assert.equal((await call('shares/view',guest,link,400)).error,'SHARE_EXPIRED');
  assert.equal((await call(short+'/join',guest,{nickname:'访客',roomRef:id},400)).error,'INVITE_EXPIRED');
  assert.equal(Number((await store.query('SELECT reusable_at FROM room_number_cooldown WHERE code=$1',[code])).rows[0].reusable_at),now()+numbers.COOLDOWN_MS);
  step(numbers.COOLDOWN_MS+1);
  const next=await call('rooms',host,form);
  await store.query('UPDATE rooms SET code=$2 WHERE id=$1',[next.roomId,code]);
  const nextQr=await call('rooms/'+next.roomId+'/invite',host);
  assert.notEqual(nextQr.qrPngBase64,invite.qrPngBase64);
  assert.equal(nextQr.path,qr.path(code,next.roomId));
  assert.equal((await call('shares/view',guest,link,400)).error,'SHARE_EXPIRED');
  assert.equal((await call('shares/join',guest,{...link,nickname:'原好友'},400)).error,'SHARE_EXPIRED');
  assert.equal((await call(short+'/join',guest,{nickname:'访客',roomRef:id},400)).error,'INVITE_EXPIRED');
  assert.equal((await call(short+'/organizer/check-in',official,{nickname:'场外裁判',roomRef:id},400)).error,'INVITE_EXPIRED');
  assert.equal((await call('shares',guest,{kind:'room',room:code,roomRef:id},400)).error,'INVITE_EXPIRED');
  assert.equal((await store.room(next.roomId)).state.members.length,1);
  assert.equal((await call(short+'/join',guest,{nickname:'手输'})).roomId,next.roomId);
  await store.query("UPDATE rooms SET code='AABC002345' WHERE id=$1",[next.roomId]);
  const legacy=await call('rooms/'+next.roomId+'/invite',host);
  assert.equal(legacy.path,'/pages/index/index?roomCode=AABC002345');
  assert.equal((await call('rooms/aabc002345/join',official,{nickname:'旧版'})).roomId,next.roomId);
});

test('concurrent workers: final numbers, collision fallback, duplicate commands, exhaustion and cooldown',async t=>{
  const {ctx:{store,service},step,now,dbUrl} = await fixture(t);
  let peer=service;
  if(native){
    const db=new Store({url:dbUrl});
    await db.init();
    t.after(()=>db.close());
    peer=new Service(db,{now});
  }
  const actor=randomUUID(),request={...form,commandId:randomUUID()};
  const repeats=await Promise.all(Array.from({length:6},(_,i)=>(i%2?peer:service).create(actor,request)));
  for(const earlier of repeats)assert.deepEqual(earlier,repeats[0]);
  await store.query("UPDATE rooms SET code='1000' WHERE id=$1",[repeats[0].roomId]);
  // Fill every number except 0000 and 0037, leaving one active record in the pool.
  await store.query("INSERT INTO room_number_cooldown SELECT lpad(n::text,4,'0'),$1 FROM generate_series(0,9999) n WHERE n NOT IN (0,37,1000)",[now()+24*3600000]);
  const remaining=await store.tx(db=>numbers.allocate(db,store.embedded,now(),n=>n===10000?1000:0));
  assert.equal(remaining,'0000');
  const people=Array.from({length:6},()=>randomUUID());
  const attempts=await Promise.allSettled(people.map((p,i)=>(i%2?peer:service).create(p,form)));
  const won=attempts.filter(a=>a.status==='fulfilled');
  assert.deepEqual(won.map(a=>a.value.code).sort(),['0000','0037']);
  const failed=attempts.filter(a=>a.status==='rejected');
  assert.equal(failed.length,4);
  for(const result of failed)assert.equal(result.reason.code,'ROOM_CODE_EXHAUSTED');
  const winner=won[0].value,owner=people[attempts.indexOf(won[0])];
  await service.deleteRoom(winner.roomId,owner);
  const fresh=randomUUID();
  await assert.rejects(peer.create(fresh,form),/ROOM_CODE_EXHAUSTED/);
  step(numbers.COOLDOWN_MS-1);
  await assert.rejects(service.create(fresh,form),/ROOM_CODE_EXHAUSTED/);
  step(1);
  const restarted=await peer.create(fresh,form);
  assert.equal(restarted.code,winner.code);
  assert.notEqual(restarted.roomId,winner.roomId);
  await assert.rejects(store.query("UPDATE rooms SET code='1000' WHERE id=$1",[restarted.roomId]),{code:'23505'});
  const rows=await store.query('SELECT code FROM rooms');
  assert.equal(new Set(rows.rows.map(row=>row.code)).size,3);
});

test('short-number lookup limits are shared across routes, accounts still reach their own UUID',async t=>{
  const {ctx:{store},call,step} = await fixture(t);
  const host=await store.createSession(),room=await call('rooms',host,form);
  const member='rooms/'+room.roomId;
  const short='rooms/'+room.code;
  for(let i=0;i<8;i++)await call(short,host);
  assert.equal((await call(short+'/join',host,{nickname:'主持'},429)).error,'RATE_LIMITED');
  assert.equal((await call(short+'/organizer/check-in',host,{nickname:'主持'},429)).error,'RATE_LIMITED');
  assert.equal((await call('shares',host,{kind:'room',room:room.code},429)).error,'RATE_LIMITED');
  assert.equal((await call(member,host)).code,room.code);
  const guest=await store.createSession();
  assert.equal((await call(short+'/join',guest,{nickname:'新人'})).roomId,room.roomId);
  for(const count of [8,8,6]) {
    step(60001);
    for(let i=0;i<count;i++)await call(short,host);
  }
  assert.equal((await call(short,host,undefined,429)).error,'RATE_LIMITED');
  step(3600001);
  await call(short,host);
  // Same single number, no credentials, all requests limited to this local process.
  for(let i=0;i<179;i++)await call(short,null,undefined,401);
  assert.equal((await call(short,null,undefined,429)).error,'RATE_LIMITED');
  assert.equal((await call(member,host)).code,room.code);
  step(60001);
  await call(short,guest);
});
