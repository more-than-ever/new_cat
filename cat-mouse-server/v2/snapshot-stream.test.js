'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {encoder}=require('./snapshot-stream');
const {decoder}=require('../../utils/room-patch');
const {createMetrics}=require('./field-metrics');
const snapshot=()=>({
  roomId:'r',viewerId:'mouse',owner:false,godView:false,serverTime:1000,version:7,
  match:{id:'m',myRole:'mouse',myStatus:'active',phase:'CHASING'},
  roster:Array.from({length:8},(_,i)=>({id:i?'user'+i:'mouse',nickname:'成员'+i,role:i?'cat':'mouse',status:'active'})),
  visiblePositions:[{id:'user1',lat:32,lng:118,accuracy:4,source:'shared'},{id:'mouse',lat:31,lng:118,accuracy:5}],
  retainedEnemyIds:['user2'], events:[]
});
test('one private baseline, authorized list replacement, removals and periodic refresh',()=>{
  const s=snapshot(), encode=encoder(), decode=decoder();
  const roundTrip=type=>{
    const frame=JSON.parse(encode(s));
    assert.equal(frame.type,type);
    const view=decode(frame);
    assert.deepEqual(view,s);
    view.visiblePositions.length=0;view.roster[0].nickname='local edit';
    return frame;
  };
  roundTrip('SNAPSHOT');
  s.serverTime++;delete s.retainedEnemyIds;
  s.roster[5].presence='reconnecting';s.visiblePositions[0].lat+=.001;
  delete s.visiblePositions[0].source;
  const patch=roundTrip('ROOM_DELTA');
  assert.ok(patch.rows.visiblePositions&&patch.rows.roster);
  assert.deepEqual(patch.unset,['retainedEnemyIds']);
  s.visiblePositions.shift();s.events.push({seq:1});
  assert.deepEqual(roundTrip('ROOM_DELTA').set.visiblePositions,s.visiblePositions);
  s.visiblePositions=[];s.roster.reverse();
  roundTrip('ROOM_DELTA');
  s.serverTime+=30000;roundTrip('SNAPSHOT');
  assert.equal(encode({...s,version:6}),null);
  assert.equal(encode({...s,serverTime:1}),null);
  s.match.myStatus='captured';roundTrip('SNAPSHOT');
  s.godView=true;s.allPositions=[{id:'user1',lat:32,lng:118}];roundTrip('SNAPSHOT');
  s.godView=false;delete s.allPositions;roundTrip('SNAPSHOT');
  s.match.id='next';roundTrip('SNAPSHOT');
  s.viewerId='new';roundTrip('SNAPSHOT');
});
test('missing, duplicate and out of order patches fail closed; old clients can still receive snapshots',()=>{
  const s=snapshot(), encode=encoder(),decode=decoder();
  const first=JSON.parse(encode(s));
  assert.deepEqual(decoder()({type:'SNAPSHOT',payload:s}),s);
  decode(first);
  const second=JSON.parse(encode({...s,serverTime:1100}));
  const third=JSON.parse(encode({...s,serverTime:1200}));
  assert.throws(()=>decoder()(second),/BASELINE/);
  assert.throws(()=>decode(third),/BASELINE/);
  assert.throws(()=>decode({...second,set:{viewerId:'different'}}),/SCOPE/);
  assert.throws(()=>decode({...second,rows:{roster:[[0,{id:'other'},[]]]}}),/BAD_ID/);
  decode(second);assert.throws(()=>decode(second),/BASELINE/);
  assert.throws(()=>decode(first),/BASELINE/);
});
test('a malformed patch cannot erase freshness, overwrite row identity or mutate the baseline', () => {
  const s = snapshot(), encode = encoder(), decode = decoder();
  decode(JSON.parse(encode(s)));
  const next = {...s, serverTime: s.serverTime + 1};
  const patch = JSON.parse(encode(next));
  assert.equal(patch.type, 'ROOM_DELTA');
  assert.throws(() => decode({...patch, unset:['version']}), /BAD_SCOPE/);
  assert.throws(() => decode({...patch, set:{serverTime:'1234'}}), /BAD_SCOPE/);
  assert.throws(() => decode({...patch, rows:{roster:[[1,{status:'left'},[]],[1,{},[]]]}}), /BAD_ROW/);
  assert.throws(() => decode({...patch, rows:{roster:[[0,{id:'user2'},[]]]}}), /BAD_ID/);
  assert.throws(() => decode({...patch, set:{roster:[]}, rows:{roster:[]}}), /BAD_LIST/);
  assert.deepEqual(decode(patch), next);
});

test('socket gap closes the previous stream and triggers HTTP recovery once',()=>{
  const s=snapshot(), encode=encoder();
  let task,recovered=0,count=0,closed=0;
  const wx={getStorageSync:()=>s.viewerId,connectSocket:({url})=>{
    assert.match(url,/delta=1/);return task={onMessage(fn){this.message=fn;},onOpen(){},onClose(){},onError(){},close(){closed++;}};
  }};
  const page={...require('../../utils/room-live').create({config:{wsUrl:'ws://localhost'}},wx),
    data:{roomId:s.roomId},active:true,setData(){},startPolling(){},poll(){recovered++;},receiveSnapshot(){count++;},scheduleReconnect(){}};
  page.startSocket();
  task.message({data:encode(s)});encode(s);task.message({data:encode(s)});task.message({data:encode(s)});
  assert.deepEqual([count,closed,recovered],[1,1,1]);
  page.startSocket();task.message({data:encoder()(s)});assert.equal(count,2);
  page.active=false;page.socketDropped(task);
});
test('field counters emit abnormal windows without raw identities, proofs or location data',async()=>{
  let time=0;const logs=[],metrics=createMetrics({now:()=>time,emit:s=>logs.push(s)});
  const room='private-room';
  metrics.connected(undefined,'actor');metrics.connected(room,'private-actor');metrics.flush();assert.equal(logs.length,0);
  metrics.connected(room,'private-actor');metrics.outgoing(room,250);
  await metrics.measure(room,'location',async()=>({accepted:false,warning:'OUTSIDE_VENUE'}));
  await assert.rejects(metrics.measure(room,'capture',async()=>{time+=22;throw Error('DO_NOT_LOG_TOKEN');}));
  metrics.flush();assert.equal(logs.length,1);
  assert.doesNotMatch(logs[0],/private|TOKEN|lat|lng/);
  for(let i=0;i<3;i++)await assert.rejects(metrics.measure(room,'ready',async()=>{throw Error('LOCATION_REQUIRED');}));
  metrics.flush();
  const trend=JSON.parse(logs[1]);assert.equal(trend.elevated,true);
  assert.deepEqual([trend.attempts,trend.failed,trend.ready],[3,3,3]);
  const r=JSON.parse(logs[0]);
  assert.deepEqual(r.rejected,{OUTSIDE_VENUE:1,OTHER:1});
  assert.deepEqual([r.scanMs,r.bytes,r.reconnects,r.locations],[22,250,1,1]);
});
