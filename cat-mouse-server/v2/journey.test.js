'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const vm=require('node:vm');
const home='pages/index/index',room='pages/room/room',settings='room-tools/pages/settings/settings';
function fixture(route){
 const file=path.resolve(__dirname,'../..',route+'.js');
 const store={v2UserId:'me',nickname:'云朵',sdvSafetyPrivacyV1:'1'};
 const wx={getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v;},removeStorageSync:k=>{delete store[k];},nextTick:f=>f()};
 const api={config:{},session:async()=>{}},location={};
 let page;
 const requirePage=n=>n.endsWith('/v2')?api:n.endsWith('/location-v2')?location:require(path.resolve(path.dirname(file),n));
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{wx,Page:p=>page=p,require:requirePage,clearInterval,clearTimeout,getCurrentPages:()=>[{},{}]},{filename:file});
 page.setData=(x,done)=>{Object.assign(page.data,x);done?.();};
 page.active=true;
 if(route!==home){page.data.roomId='r';page.lifecycle=1;page.serial=1;}
 return {page,api,wx,store,location};
}
const seat=(id,ready=true,startReady=ready)=>({id,ready,startReady,nickname:id});
const lobby=(roster,patch={})=>({roomId:'r',viewerId:'me',code:'ABCDEF1234',owner:true,version:3,serverTime:1,match:null,rules:{total:8,cats:2,mice:6,allowLateJoin:false},roster,...patch});

test('home recovers a successful join after navigation failure, without retrying membership or clearing the new ID',async()=>{
 const {page:p,api,wx,store}=fixture(home);
 let rejectOld,writes=0;
 store.v2RoomId='old';
 api.room=()=>new Promise((_,reject)=>{rejectOld=reject;});
 api.join=async()=>{writes++;return {roomId:'r'};};
 wx.navigateTo=o=>o.fail();
 const old=p.onShow();await Promise.resolve();
 p.codeInput({detail:{value:'a2f4'}});
 assert.match(p.data.inviteHint,/6 位/);
 await p.joinOrScan();assert.equal(writes,0);
 p.fillCode('ABCDEF1234');await p.joinOrScan();
 rejectOld({code:'ROOM_NOT_FOUND'});await old;
 assert.equal(store.v2RoomId,'r');assert.equal(p.data.resumeKind,'room');assert.equal(p.data.resumeSuffix,' · 1234');
 assert.match(p.data.error,/继续/);assert.equal(p.data.loading,false);
 let url;wx.navigateTo=o=>{url=o.url;};p.restore();
 assert.equal(url,'/pages/room/room?roomId=r');assert.equal(writes,1);
});
test('expired lobby fixes keep readiness intent and refresh without issuing another ready command',async()=>{
 const {page:p,api,location}=fixture(room);
 let reads=0;
 p.acceptRoom(lobby([seat('me',true,false),seat('cat'),seat('mouse')]));
 assert.equal(p.data.ready,true);assert.equal(p.data.staleReady,true);
 assert.equal(p.data.readyCount,2);assert.equal(p.data.canStart,false);
 assert.match(p.data.waitHint,/刷新/);
 api.start=api.ready=()=>assert.fail('a refresh is not a start or readiness toggle');
 location.once=async()=>{reads++;};
 api.room=async()=>lobby([seat('me'),seat('cat'),seat('mouse')],{serverTime:2});
 await p.start();await Promise.all([p.refreshFix(),p.refreshFix()]);
 assert.equal(reads,1);assert.equal(p.data.readyCount,3);assert.equal(p.data.canStart,true);assert.equal(p.data.staleReady,false);
 p.acceptRoom(lobby([seat('me',true,false)],{serverTime:1}));
 assert.equal(p.data.canStart,true);
});
test('early-start warns when late joins are disabled and requires renewed confirmation after ready seats change',async()=>{
 const {page:p,api}=fixture(room);
 let starts=0;api.start=async()=>{starts++;};p.refresh=async()=>{};
 p.acceptRoom(lobby([seat('me'),seat('a'),seat('b',false)]));
 await p.start();assert.equal(starts,0);assert.match(p.data.earlyStartContent,/本局不能加入/);
 p.acceptRoom(lobby([seat('me'),seat('a',true,false),seat('b')],{serverTime:2}));
 await p.confirmEarlyStart();assert.equal(starts,0);assert.match(p.data.actionHint,/重新确认/);
 await p.start();await Promise.all([p.confirmEarlyStart(),p.confirmEarlyStart()]);
 assert.equal(starts,1);
});
test('members wait for host, referees never request their own readiness and legacy lobbies still count ready players',async()=>{
 const {page:p,api}=fixture(room);
 const members=[{id:'me',ready:true},{id:'other',ready:true}];
 api.ready=api.start=()=>assert.fail('not allowed');
 p.acceptRoom(lobby(members,{owner:false}));
 assert.equal(p.data.readyCount,2);assert.equal(p.data.canStart,false);assert.match(p.data.waitHint,/等待房主/);
 await p.start();
 p.acceptRoom(lobby([{id:'me',isReferee:true},seat('a'),seat('b')],{version:4,isReferee:true,hostMode:'referee'}));
 assert.equal(p.data.canStart,true);assert.equal(p.data.readyCount,2);
 await p.toggleReady();assert.equal(p.data.readyBusy,false);
});
test('navigation failure at start is recoverable with no second start request',()=>{
 const {page:p,wx}=fixture(room);
 let attempts=0;wx.redirectTo=o=>{assert.equal(o.url,'/pages/map/map?roomId=r');if(++attempts===1)o.fail();};
 p.acceptRoom(lobby([seat('me'),seat('a')],{match:{id:'match',phase:'HIDING'}}));
 assert.equal(p.data.mapRetry,true);assert.equal(p.active,false);
 p.enterMap();p.enterMap();assert.equal(attempts,2);
});
test('returning after a pending fix cannot submit readiness from an earlier page lifecycle',async()=>{
 const {page:p,api}=fixture(room);
 let finish,submits=0;
 api.ready=async()=>{submits++;};p.requestLocation=()=>new Promise(resolve=>{finish=resolve;});
 const job=p.toggleReady();p.stop();p.active=true;p.data.readyBusy=true;
 finish();await job;assert.equal(submits,0);assert.equal(p.data.readyBusy,true);
});
test('room setup waits for a player snapshot and respects deferred location consent and referee mode',async()=>{
 for(const referee of [true,false]){
  const {page:p,api,location}=fixture(room);
  let fixes=0;p.pollTimer=1;p.data.foregroundDenied=!referee;
  location.once=async()=>{fixes++;};
  api.ready=()=>assert.fail('may not become ready without a permitted fix');
  p.acceptRoom(lobby([{id:'me',isReferee:referee,ready:false}],{isReferee:referee}));
  await p.toggleReady();
  assert.equal(fixes,0);assert.equal(p.data.ready,false);assert.ok(!p.locTimer);
 }
});
test('membership loss closes open actions and clears the old room only, never a newer room',async()=>{
 const {page:p,api,store}=fixture(room);
 store.v2RoomId='new-room';p.acceptRoom(lobby([seat('me'),seat('cat')]));
 p.setData({inviteModalOpen:true,inviteQrImage:'temp',earlyStartModalOpen:true});
 api.room=async()=>{throw {code:'NOT_MEMBER',message:'你已不在房内'};};
 await p.refresh();
 assert.equal(p.data.roomClosedModalOpen,true);assert.equal(p.data.inviteModalOpen,false);
 assert.equal(p.data.inviteQrImage,'');assert.equal(p.data.earlyStartModalOpen,false);
 assert.equal(p.data.roster.length,0);assert.equal(p.data.owner,false);assert.equal(p.active,false);
 assert.equal(store.v2RoomId,'new-room');
});
test('ready and start use the authorized command response once instead of waiting for an additional request',async()=>{
 const {page:p,api,location,wx}=fixture(room);
 const full=(version,ready,match=null)=>lobby([seat('me',ready),seat('cat')],{version,match,rules:{total:2,cats:1,mice:1}});
 let redirects=0,reads=0;
 api.room=()=>{reads++;};location.once=async()=>({accepted:true});
 api.ready=async()=>full(2,true);
 api.start=async()=>full(3,true,{id:'m',phase:'HIDING'});
 wx.redirectTo=()=>{redirects++;};
 p.acceptRoom(full(1,false));
 await p.toggleReady();assert.equal(p.data.canStart,true);
 await p.start();assert.equal(redirects,1);assert.equal(reads,0);
});
test('settings retry keeps only the edited fields and follows newer values from another device',async()=>{
 const {page:p,api,wx}=fixture(settings);
 let remote=lobby([]),submitted=[];
 api.room=async()=>remote;
 api.settings=async(id,body)=>{
  submitted.push({...body});
  if(submitted.length===1){
   remote={...remote,version:4,rules:{...remote.rules,customHidingMs:90000}};
   throw {code:'VERSION_CONFLICT'};
  }
  return {version:5};
 };
 wx.navigateBack=()=>{};
 await p.load();
 const pick=minutes=>p.commitRule({currentTarget:{dataset:{field:'chaseMinutes'}},detail:{value:minutes}});
 pick(12);pick(6);assert.equal(p.data.dirty,false);
 pick(12);await p.save();
 assert.equal(p.data.dirty,true);assert.equal(p.data.chaseMinutes,12);assert.equal(p.data.hidingSeconds,90);
 await p.save();
 assert.deepEqual(Object.keys(submitted[1]).sort(),['chaseMinutes','commandId','expectedVersion']);
 assert.equal(submitted[1].expectedVersion,4);assert.equal(p.data.dirty,false);
});
test('loss of edit privileges shows live settings and never resubmits the old draft',async()=>{
 const {page:p,api,wx}=fixture(settings);
 let owner=true,writes=0;api.room=async()=>lobby([],{owner});api.settings=async()=>{writes++;};
 wx.navigateBack=()=>{};
 await p.load();p.toggleCapturedSpectate();assert.equal(p.data.dirty,true);
 owner=false;await p.load();
 assert.equal(p.data.canEditRules,false);assert.equal(p.data.dirty,false);assert.equal(p.data.capturedSpectate,false);
 p.toggleCapturedSpectate();await p.save();assert.equal(writes,0);
});

const slider=(field,value)=>({currentTarget:{dataset:{field}},detail:{value}});
test('slider previews are local, cancel restores the readout, and release only saves edited fields',async()=>{
 const {page:p,api,wx}=fixture(settings);
 let submitted;
 wx.navigateBack=()=>{};
 api.room=async()=>lobby([]);
 api.settings=async(_,body)=>{submitted=body;return {version:4};};
 await p.load();
 p.previewRule(slider('chaseMinutes',10));
 assert.equal(p.data.drag.value,10);
 assert.equal(p.data.chaseMinutes,6);
 assert.equal(p.data.dirty,false);
 await p.save();assert.equal(submitted,undefined);
 p.cancelDrag();assert.equal(p.data.drag,null);
 p.commitRule(slider('chaseMinutes',3));
 p.previewRule(slider('hidingSeconds',90));
 p.commitRule(slider('hidingSeconds',90));
 p.commitRule(slider('catVisionM',1000));
 p.commitRule(slider('mouseVisionM',50));
 assert.equal(p.data.drag,null);
 assert.ok(!submitted);
 await p.save();
 const {commandId,...fields}=submitted;
 assert.ok(commandId);
 assert.deepEqual(fields,{expectedVersion:3,chaseMinutes:3,hidingSeconds:90,catVisionM:1000,mouseVisionM:50});
});

test('sliders and fine controls enforce the field, range, step, authority and lifecycle',async()=>{
 const {page:p,api}=fixture(settings);
 api.room=async()=>lobby([]);
 await p.load();
 for(const [field,value] of [['owner',1],['__proto__',0],['catVisionM',1001],['mouseVisionM',74],['hidingSeconds',29],['hidingSeconds',31],['chaseMinutes',61],['chaseMinutes',6.5]]){
  p.previewRule(slider(field,value));p.commitRule(slider(field,value));
  assert.equal(p.data.drag,null);assert.equal(p.data.dirty,false);
 }
 const nudge=(field,direction)=>p.stepRule({currentTarget:{dataset:{field,direction}}});
 nudge('chaseMinutes',50);assert.equal(p.data.chaseMinutes,6);
 nudge('hidingSeconds',-1);assert.equal(p.data.hidingSeconds,45);
 nudge('hidingSeconds',1);assert.equal(p.data.dirty,false);
 for(const [field,min,max] of [['hidingSeconds',30,300],['chaseMinutes',3,60],['catVisionM',50,1000],['mouseVisionM',50,1000]]){
  const initial=p.data[field];
  p.commitRule(slider(field,min));nudge(field,-1);assert.equal(p.data[field],min);
  p.commitRule(slider(field,max));nudge(field,1);assert.equal(p.data[field],max);
  p.commitRule(slider(field,initial));
 }
 assert.equal(p.data.dirty,false);
 for(const flag of ['loading','saving','canEditRules']){
  const orig=p.data[flag];p.data[flag]=!orig;
  p.previewRule(slider('chaseMinutes',20));p.commitRule(slider('chaseMinutes',20));nudge('catVisionM',1);
  assert.equal(p.data.drag,null);assert.equal(p.data.dirty,false);p.data[flag]=orig;
 }
 p.previewRule(slider('chaseMinutes',15));p.onHide();
 p.commitRule(slider('chaseMinutes',15));
 assert.equal(p.data.drag,null);assert.equal(p.data.dirty,false);
});

test('separate vision switches retain all four modes and immediate supply does not submit the draft',async()=>{
 const {page:p,api}=fixture(settings);
 const s=lobby([],{supplySetup:{enabled:false}});
 api.room=async()=>structuredClone(s);
 const toggle=team=>p.toggleShare({currentTarget:{dataset:{team}}});
 api.supplySettings=async(_,body)=>{
  assert.deepEqual(Object.keys(body).sort(),['action','commandId','expectedVersion']);
  s.supplySetup.enabled=true;s.version++;
 };
 await p.load();
 for(const [team,label] of [['mouse','仅猫共享'],['cat','猫鼠都不共享'],['mouse','仅鼠共享'],['cat','猫鼠都共享']]){
  toggle(team);assert.equal(p.data.visionShareLabel,label);
 }
 assert.equal(p.data.dirty,false);
 toggle('cat');p.commitRule(slider('chaseMinutes',15));await p.toggleSupplyBtn();
 assert.equal(p.data.supplyChecked,true);assert.equal(p.data.dirty,true);
 assert.deepEqual({...p.changes()},{catTeamShare:false,chaseMinutes:15});
});
