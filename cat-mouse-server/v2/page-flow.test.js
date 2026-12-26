'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const tap=(dataset={})=>({currentTarget:{dataset}});
const code='A1B2C3D4E5';
function load(file,opts={}){
 const loc=path.join(root,file+'.js');
 const jobs=[],store={v2UserId:'me',nickname:'原昵称',...opts.store},urls=[];
 const wx={getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v;},nextTick:f=>f(),
   navigateTo(o){urls.push(o.url);o.complete?.();},showToast(){},getAccountInfoSync:()=>({miniProgram:{envVersion:'release'}}),...opts.wx};
 const api={session:async()=>{},join:async(c,n)=>{jobs.push([c,n]);return {roomId:'r'};},...opts.api};
 let p;
 const read=n=>n.endsWith('/v2')?api:n.endsWith('/location-v2')?{stop(){},syncMatch(){}}:require(path.resolve(path.dirname(loc),n));
 vm.runInNewContext(fs.readFileSync(loc,'utf8'),{Page:x=>p=x,wx,require:read,console,Date,Math,Error,Promise,setTimeout,clearTimeout,setInterval,clearInterval,getCurrentPages:()=>opts.stack||[]},{filename:loc});
 p.setData=(patch,callback)=>{
  for(const [key,value] of Object.entries(patch)){
   const [group,sub]=key.split('.');
   if(sub)p.data[group][sub]=value;else p.data[group]=value;
  }
  assert.ok(!(p.data.consentOpen&&p.data.locPermModalOpen),'two permission screens');
  callback?.call(p);
 };
 p.selectComponent=()=>null;
 return {p,jobs,store,wx,urls,api};
}
const map='pages/map/map';
test('pending verification uses the primary button without launching another camera or creating another command',async()=>{
 const {p}=load(map,{wx:{scanCode:()=>assert.fail('camera reopened')}});
 const request={roomId:'r',matchId:'m',commandId:'original'};
 let retries=0;
 p.pendingCapture=request;p.setData({canScan:true,captureRetry:true,loading:false,offline:false});
 p.submitCapture=()=>{assert.equal(p.pendingCapture,request);retries++;};
 p.scan();assert.equal(retries,1);
 const xml=fs.readFileSync(path.join(root,map+'.wxml'),'utf8');
 assert.match(xml,/captureRetry\?'重试核验'/);
 assert.doesNotMatch(xml,/captureRetryBar/);
});
test('a pause while collecting a scan fix prevents a delayed capture command',async()=>{
 let unlock;
 const capture=require('../../utils/capture-flow').create({capture:()=>assert.fail('late capture')},
   {once:()=>new Promise(resolve=>{unlock=resolve;})},{getStorageSync:()=> 'me'});
 const p={...capture,active:true,pendingCapture:{roomId:'r',matchId:'m',viewerId:'me'},
   data:{canScan:true,roomId:'r',match:{id:'m'}},setData(v){Object.assign(this.data,v);}};
 const job=p.submitCapture();
 p.emergencyRequest='m';unlock();await job;
 assert.equal(p.data.captureRetry,true);assert.equal(p.data.checkingCode,false);
});
test('the legacy standalone code closes to an existing same-room map, otherwise replaces itself with the correct map',async()=>{
 for(const same of [true,false]){
  const calls=[];
  const {p}=load('pages/qrcode/qrcode',{stack:[{route:'pages/map/map',data:{roomId:same?'r':'other'}},{}],
    wx:{redirectTo:o=>calls.push(o.url),navigateBack:o=>calls.push(o.delta)},
    api:{room:async()=>({roomId:'r',viewerId:'me',match:{id:'m',phase:'FINISHED',myStatus:'captured'}})}});
  p.active=true;p.data.roomId='r';p.lifecycle=1;p.data.image='old-token';
  await p.checkStatus();await p.checkStatus();
  assert.deepEqual(calls,[same?1:'/pages/map/map?roomId=r']);assert.equal(p.data.image,'');
  assert.equal(p.data.captureMoments.length,0);
 }
});
test('share card hides the room code and old independent routes remain reachable',async()=>{
 const token='a'.repeat(48);
 const {p}=load('pages/room/room',{api:{request:async(method,url,b)=>{assert.equal(b.room,code);return {token};}}});p.data.code=code;
 const card=p.onShareAppMessage();
 assert.equal(card.path,'/pages/index/index');
 assert.equal((await card.promise).path,'/room-tools/pages/friend/friend?token='+token);
 const app=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'));
 const all=[...app.pages,...app.subPackages.flatMap(pkg=>pkg.pages.map(page=>pkg.root+'/'+page))];
 for(const key of ['pages/calibrate/calibrate','pages/qrcode/qrcode','room-tools/pages/invite/invite']){
  assert.equal(all.filter(n=>n===key).length,1);
  for(const suffix of ['.js','.json','.wxss','.wxml'])assert.ok(fs.existsSync(path.join(root,key+suffix)));
 }
});
test('emergency pause goes to server immediately during a busy scan, no premature win or duplicate requests',async()=>{
 const calls=[];let finish;
 const {p,api}=load(map,{api:{pause:(id,why)=>{calls.push([id,why]);return new Promise(ok=>finish=ok);}}});
 p.active=true;p.poll=async()=>{};
 p.setData({match:{id:'m',phase:'CHASING',myStatus:'active'},roomId:'test',drawer:true,offline:false,
   loading:true,checkingCode:true,captureMoments:[{key:'prev'}]});
 p.promptEmergency();
 assert.equal(p.data.captureMoments.length,0);
 const first=p.onConfirmModal();
 assert.deepEqual(calls,[['test','emergency']]);
 assert.equal(p.data.drawer,false);
 assert.equal(p.data.match.phase,'CHASING');
 await p.emergency();assert.equal(calls.length,1);
 finish();await first;
 p.setData({loading:false,owner:false,canManage:false});
 p.promptFinishNow();assert.equal(p.data.confirmModal.visible,false);
 await p.leave();assert.equal(p.data.confirmModal.action,'leave');assert.match(p.data.confirmModal.content,/不可撤销/);
 p.closeConfirmModal();
 p.setData({owner:true,canManage:true});p.promptFinishNow();assert.match(p.data.confirmModal.content,/计胜负/);
 let submits=0;
 api.finishNow=api.cancel=async()=>{submits++;};
 p.data.match.id='new';
 await p.onConfirmModal();assert.equal(p.data.error||'','');
 p.data.match.phase='PAUSED';await p.cancel();
 assert.match(p.data.confirmModal.content,/不可恢复.*不计胜负/);
 p.data.owner=false;await p.onConfirmModal();
 assert.equal(p.data.error||'','');assert.equal(submits,0);
});
test('successful rule writes notify parent once, retain draft on failure and retry navigation without a second write',async()=>{
 let fail=true,backs=0;const events=[],writes=[];
 const {p}=load('room-tools/pages/settings/settings',{stack:[{},{}],wx:{navigateBack:o=>{if(++backs===1)o.fail();}},
  api:{room:async()=>({owner:true,version:4,rules:{},settings:{mouseTeamVision:false}}),settings:async(_,input)=>{
   writes.push({...input});if(fail)throw Error('断网');return {version:5,rules:{chasingMs:600000}};
  }}});
 p.getOpenerEventChannel=()=>({emit:(name,d)=>events.push([name,d.version])});
 p.onLoad({roomId:'r'});p.active=true;await p.load();
 p.setData({dirty:true,chaseMinutes:10});
 await p.save();assert.equal(backs,0);assert.equal(p.data.dirty,true);assert.equal(p.data.chaseMinutes,10);
 fail=false;await Promise.all([p.save(),p.save()]);assert.deepEqual(writes[0],writes[1]);
 assert.equal(p.data.dirty,false);assert.match(p.data.error,/返回/);
 await p.save();assert.equal(backs,2);assert.equal(writes.length,2);assert.deepEqual(events,[['settingsSaved',5]]);
});
test('room return restores both scroll positions, highlights only confirmed cards and rejects another room',()=>{
 let nav;
 const {p}=load('pages/room/room',{wx:{navigateTo:o=>{nav=o;}}});
 p.active=true;p.applyRoom=patch=>p.setData(patch);p.refresh=()=>{};
 p.setData({roomId:'r',mapId:'native-gcj02-v1',owner:true,matchVersion:2,roster:[{ready:true}]});
 p.rememberRoomScroll({detail:{scrollTop:112}});p.rememberRosterScroll({detail:{scrollTop:52}});
 p.openSettings();nav.events.settingsSaved({version:1});assert.ok(!p.editorReturn);
 nav.events.settingsSaved({version:3,rules:{total:8}});p.restoreEditorPosition();
 assert.equal(p.data.roomScrollTop,112);assert.equal(p.data.rosterScrollTop,52);
 assert.equal(p.data.updatedCard,'settings');p.clearEditorHighlight({detail:{animationName:'ruleUpdated'}});
 assert.equal(p.data.updatedCard,'');
 p.openVenueEditor();nav.events.venueSaved({venue:{mapId:p.data.mapId}});p.restoreEditorPosition();
 assert.equal(p.data.updatedCard,'venue');assert.equal(p.data.roster[0].ready,false);
 p.openSettings();p.data.roomId='other';nav.events.settingsSaved({version:9});assert.ok(!p.editorReturn);
});
test('replay navigates to the lobby and allows retry on navigation error without submitting start',()=>{
 let times=0;
 const {p}=load(map,{wx:{redirectTo:o=>{assert.equal(o.url,'/pages/room/room?roomId=a%26b');if(++times===1)o.fail();}}});
 p.setData({canReplay:true,roomId:'a&b'});p.replay();assert.match(p.data.replayError,/重试/);p.replay();p.replay();
 assert.equal(times,2);
});
test('closing map code restores a manually chosen viewport on native, art and model; never crosses match',()=>{
 for(const mode of ['native','art','model']){
  const {p}=load(map);p.devPreview=true;p.active=true;
  const old={latitude:31.8,longitude:118.83,mapScale:17.2};
  p.setData({canShowCode:true,match:{id:'m'},offline:false,artMode:mode==='art',modelMode:mode==='model',mapScale:16});
  p.nativeViewport={...old};
  let restored=0;
  p.selectComponent=()=>({getView:()=>old,restoreView:v=>{assert.deepEqual(v,old);restored++;}});
  p.showCode();assert.equal(p.data.codeOpen,true);
  p.nativeViewport={latitude:99,longitude:70,mapScale:12};p.closeCode();
  assert.equal(p.data.codeOpen,false);
  if(mode==='native')for(const k of Object.keys(old))assert.equal(p.data[k],old[k]);else assert.equal(restored,1);
  p.showCode();p.data.match.id='another';p.nativeViewport={mapScale:11};p.closeCode();
  assert.equal(p.nativeViewport.mapScale,11);assert.equal(restored,mode==='native'?0:1);
 }
});
const home='pages/index/index';
test('four-digit entries preserve leading zeroes, binding, manual edits and explicit single-flight admission',async()=>{
 const roomRef=require('node:crypto').randomUUID(),qr=require('../../utils/qr-protocol');
 const code='0042';
 for(const source of ['scan','paste','share','manual']){
  const {p,wx,jobs,urls,api,store}=load(home,{store:{sdvSafetyPrivacyV1:'1'}});
  const bound=source==='scan'||source==='share';
  p.onLoad(source==='share'?{roomCode:code,roomRef}:{});await p.onShow();
  if(source==='paste'){
   wx.getClipboardData=o=>o.success({data:'房间号：'+code});p.readClipboardCode();
  }else if(source==='scan'){
   wx.scanCode=o=>{o.success({result:JSON.stringify(qr.invite(code,roomRef))});o.complete();};p.scanInvite();
  }else if(source==='manual'){
   for(const value of ['0','00','004','0042'])p.codeInput({detail:{value}});
  }
  assert.equal(p.data.code,code);assert.equal(p.data.codeValid,true);assert.equal(p.data.joinLabel,'加入 · 0042');
  assert.equal(p.inviteRoomId||'',bound?roomRef:'');
  assert.equal(jobs.length,0);assert.equal(urls.length,0);
  api.join=async(...args)=>{jobs.push(args);return {roomId:roomRef};};
  const pending=p.joinOrScan();
  assert.equal(p.codeInput({detail:{value:'8765'}}),code);
  await Promise.all([pending,p.joinOrScan(),p.join()]);
  assert.deepEqual(jobs,[bound?[code,'原昵称',roomRef]:[code,'原昵称']]);
  assert.equal(store.v2RoomId,roomRef);
  assert.deepEqual(urls,['/pages/room/room?roomId='+roomRef]);
 }
});
test('old or incorrect short links never autojoin; admission retry and re-sharing retain the original UUID',async()=>{
 const roomRef=require('node:crypto').randomUUID(),code='0000';
 const {p,api,jobs,urls}=load(home,{store:{sdvSafetyPrivacyV1:'1'}});
 p.onLoad({roomCode:code});await p.onShow();
 assert.equal(p.data.code,'');assert.ok(p.data.error);assert.equal(jobs.length,0);
 p.fillCode(code,roomRef);
 const requests=[];
 api.request=async(method,path,body)=>{requests.push(body);return {token:'a'.repeat(48)};};
 api.join=async()=>{throw Object.assign(new Error('需审批'),{code:'APPROVAL_REQUIRED'});};
 await p.join();
 assert.equal(requests[0].roomRef,roomRef);
 assert.match(urls[0],/friend\?token=/);
 await p.onShareAppMessage().promise;
 assert.equal(requests[1].roomRef,roomRef);
 p.codeInput({detail:{value:'0001'}});
 assert.equal(p.inviteRoomId,'');
 await p.onShareAppMessage().promise;
 assert.deepEqual(requests[2],{kind:'room',room:'0001'});
 p.fillCode(code,roomRef);p.clearCode();
 assert.equal(p.inviteRoomId,'');assert.equal(p.data.codeValid,false);
});
test('share, clipboard and scanner only prefill; explicit confirmation joins once, failure restores edit focus',async()=>{
 for(const source of ['scan','paste','share']){
  const {p,wx,jobs,urls,api}=load(home,{store:{sdvSafetyPrivacyV1:'1'}});
  p.onLoad(source==='share'?{roomCode:code}:{});await p.onShow();
  if(source==='paste'){
   wx.getClipboardData=o=>o.success({data:'房间 '+code.toLowerCase()});p.readClipboardCode();
  }
  if(source==='scan'){
   wx.scanCode=o=>{o.success({result:JSON.stringify(require('../../utils/qr-protocol').invite(code))});o.complete();};p.scanInvite();
  }
  assert.equal(p.data.code,code);assert.equal(p.data.codePulse,true);assert.equal(p.data.joinLabel,'加入 · D4E5');
  assert.equal(jobs.length,0);assert.equal(urls.length,0);
  const join=api.join;
  api.join=async()=>{throw Error('房间不存在');};await p.join();
  assert.equal(p.data.codeFocus,true);assert.equal(p.data.code,code);assert.equal(p.data.loading,false);
  p.codeInput({detail:{value:'ABCDEF1234'}});assert.equal(p.data.error,'');assert.equal(p.data.joinLabel,'加入 · 1234');
  api.join=join;await Promise.all([p.join(),p.join(),p.join()]);
  assert.deepEqual(jobs,[['ABCDEF1234','原昵称']]);assert.deepEqual(urls,['/pages/room/room?roomId=r']);
 }
});
test('consent > denied > defer or cancel, with no premature ready or stacked permissions',async()=>{
 for(const action of ['create','join']){
  for(const skip of [true,false]){
   const {p,wx,jobs,urls,api}=load(home);
   api.ready=()=>assert.fail('entry must never mark anyone ready');
   let requests=0;
   wx.authorize=o=>{requests++;assert.equal(p.data.consentOpen,false);o.fail();};
   p.onLoad({roomCode:code});await p.onShow();
   await p[action]();assert.equal(requests,0);assert.equal(p.data.consentOpen,true);
   p.confirmConsent();p.confirmConsent();await tick();
   assert.equal(requests,1);assert.equal(p.data.locPermModalOpen,true);
   assert.equal(p.data.locSkipText,action==='create'?'先设置活动':'先看房间，稍后定位');
   assert.match(p.data.locHelp,/准备/);
   if(skip)p.skipLocPermModal();else p.closeLocPermModal();
   await tick();
   assert.equal(p.data.loading,false);
   assert.equal(jobs.length,skip&&action==='join'?1:0);
   assert.equal(urls.length,skip?1:0);
   if(skip)assert.match(urls[0],/&locDenied=1$/);
  }
 }
});
test('returning from settings in either callback order preserves form and resumes once only on grant',async()=>{
 for(const beforeShow of [true,false])for(const grant of [true,false]){
  const {p,wx,jobs,urls}=load(home,{store:{sdvSafetyPrivacyV1:'1'}});
  let setting;
  wx.authorize=o=>o.fail();
  wx.openSetting=o=>{assert.equal(p.data.locPermModalOpen,false);setting=o;p.onHide();};
  const reply={authSetting:{'scope.userLocation':grant}};
  wx.getSetting=o=>o.success(reply);
  p.onLoad({roomCode:code});await p.onShow();p.nameInput({detail:{value:'未保存昵称'}});
  const joining=p.join();await tick();p.confirmLocPermModal();await tick();
  if(beforeShow)setting.success(reply);
  await p.onShow();setting.success(reply);await joining;
  assert.equal(p.data.nickname,'未保存昵称');assert.equal(p.data.code,code);
  assert.equal(jobs.length,grant?1:0);assert.equal(urls.length,grant?1:0);
  if(!grant)assert.match(p.data.error,/未开启/);
 }
});
test('only explicit track metadata grants access; no invented reason for an unknown track',()=>{
 const {trackAccess}=require('../../utils/presentation');
 const now=Date.now(),a={endedAt:now,myRole:'cat',owner:true,trackVersion:'tracks-v1'};
 for(const [record,self,all] of [[a,true,true],[{...a,owner:false},true,false],[{...a,myRole:'referee'},false,true],
   [{...a,canExportSelf:false,canExportAll:false},false,false],[{...a,endedAt:now-7*86400000},true,true]]){
  const r=trackAccess(record,now);assert.equal(r.canTrackSelf,self);assert.equal(r.canTrackAll,all);
 }
 for(const [change,reason] of [[{endedAt:now-7*86400000-1},/过期/],[{trackVersion:null},/未记录/],[{trackVersion:undefined},/暂不可用/],[{trackVersion:'new-format'},/暂不可用/]]){
  const r=trackAccess({...a,...change},now);assert.equal(r.trackValid,false);assert.match(r.trackNotice,reason);
 }
});
test('history ignores forged scope and stale identities; participant-host may explicitly choose either',()=>{
 const row={viewerId:'me',myRole:'mouse',owner:true,endedAt:Date.now()-2000,trackVersion:'tracks-v1'};
 const records=[{...row,matchId:'host'},{...row,matchId:'new-owner',canExportAll:false},{...row,myRole:'referee',matchId:'ref',canExportSelf:false}];
 const {p,urls,store}=load('room-tools/pages/history/history',{store:{v2MatchHistory:records}});
 p.onLoad();p.onShow();
 for(const id of ['host','new-owner','ref'])for(const scope of ['all','self'])p.openTracks(tap({id,scope}));
 assert.deepEqual(urls.map(u=>u.split('?')[1]),['matchId=host&scope=all','matchId=host&scope=self','matchId=new-owner&scope=self','matchId=ref&scope=all']);
 store.v2UserId='other';p.openTracks(tap({id:'host',scope:'all'}));assert.equal(urls.length,4);
});
test('one history row opens a scope picker only for authorised participants and preserves the previous track on network failure',async()=>{
 const point={lat:32,lng:118,accuracy:9,sampledAt:1010,recordedAt:1050,phase:'CHASING',segment:0};
 const me={id:'me',role:'mouse',nickname:'小鼠',points:[point]},cat={...me,id:'c',role:'cat'};
 const data={schema:'tracks-v1',matchId:'m',coordinateSystem:'gcj02',canExportAll:true};
 const calls=[];
 let error;
 const {p}=load('room-tools/pages/tracks/tracks',{api:{tracks:async(id,scope)=>{
  calls.push(scope);
  if(error)throw error;
  return {...data,scope,players:scope==='self'?[me]:[me,cat]};
 }}});
 p.onLoad({matchId:'m',scope:'self'});p.onShow();await tick();
 assert.ok(p.data.canSwitch);assert.equal(p.data.scope,'self');
 p.openExportSheet();await p.switchScope();assert.deepEqual(calls,['self']);p.closeExportSheet();
 error=Error('离线');const before=p.data.markers;await p.switchScope();
 assert.equal(p.data.scope,'self');assert.equal(p.data.markers,before);assert.equal(p.raw.scope,'self');
 error=null;p.exportPath='self-file';p.data.fileName='self-file';
 await Promise.all([p.switchScope(),p.switchScope()]);
 assert.equal(p.data.scope,'all');assert.equal(p.data.players.length,2);
 assert.equal(p.exportPath,null);assert.equal(p.data.fileName,'');
 await p.switchScope();assert.equal(p.data.scope,'self');assert.equal(p.data.players.length,1);
 error=Object.assign(Error('无全员权限'),{code:'FORBIDDEN'});
 await p.switchScope();assert.equal(p.data.canSwitch,false);assert.equal(p.raw.scope,'self');
 await p.switchScope();
 assert.deepEqual(calls,['self','all','all','self','all']);
});
test('a regular player and a nonparticipating referee cannot switch to an unauthorised track scope',async()=>{
 for(const scope of ['self','all']){
  const one={id:scope==='self'?'me':'other',role:'cat',nickname:'猫',points:[]};
  let calls=0;
  const {p}=load('room-tools/pages/tracks/tracks',{api:{tracks:async()=>{
   calls++;return {schema:'tracks-v1',matchId:'m',scope,coordinateSystem:'gcj02',canExportAll:scope==='all',players:[one]};
  }}});
  p.onLoad({matchId:'m',scope});p.onShow();await tick();
  assert.equal(p.data.canSwitch,false);await p.switchScope();assert.equal(calls,1);
 }
});

test('no-point and malformed all-player results never enable export; share cancellation preserves the same map and file',async()=>{
 const point={lat:32,lng:118,accuracy:5,sampledAt:1000,recordedAt:1000,phase:'CHASING',segment:0};
 const data={schema:'tracks-v1',matchId:'m',scope:'all',coordinateSystem:'gcj02',canExportAll:true,players:[{id:'me',role:'mouse',nickname:'小鼠',points:[]}]};
 let share,reads=0;
 const {p,store}=load('room-tools/pages/tracks/tracks',{api:{tracks:async()=>{reads++;return structuredClone(data);}},
  wx:{shareFileMessage:o=>{share=o;},getFileSystemManager:()=>({writeFileSync(){},unlinkSync(){}}),env:{USER_DATA_PATH:'/tmp'}}});
 p.onLoad({matchId:'m',scope:'all'});p.onShow();await tick();
 assert.match(p.data.notice,/无可用轨迹点/);p.openExportSheet();assert.equal(p.data.exportSheetOpen,false);
 data.canExportAll=false;await p.load();assert.equal(p.raw,null);assert.equal(p.data.loaded,false);
 data.canExportAll=true;data.players[0].points=[point,{...point,sampledAt:3000,recordedAt:3000,lat:32.00002}];
 await p.load();assert.equal(p.data.loaded,true);
 await p.exportFile(tap({format:'csv'}));const oldPath=p.exportPath,lines=p.data.polylines,oldReads=reads;
 const job=p.sendFile();p.onHide();share.fail({errMsg:'cancel'});await job;p.onShow();
 assert.equal(reads,oldReads);assert.equal(p.exportPath,oldPath);assert.equal(p.data.polylines,lines);assert.match(p.data.error,/取消/);
 store.v2UserId='other';p.onHide();assert.equal(p.raw,null);assert.equal(p.data.players.length,0);p.onUnload();
});

test('every route has a menu card; home, terminal and private pages choose safe destinations',async()=>{
 const app=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'));
 for(const route of [...app.pages,...app.subPackages.flatMap(p=>p.pages.map(f=>p.root+'/'+f))]){
  const src=fs.readFileSync(path.join(root,route+'.js'),'utf8');
  assert.equal((src.match(/\bonShareAppMessage\s*\(/g)||[]).length,1,route);
  assert.ok(!src.includes('hideShareMenu'),route);
 }
 const token='b'.repeat(48), requests=[];
 const api={request:async(method,url,body)=>{requests.push({method,url,...body});return {token};}};
 const h=load('pages/index/index',{api}).p;
 h.data.consentAccepted=true;
 for(const incomplete of ['',code.slice(0,-1),'ZZZZZZZZZZ']){
  h.data.code=incomplete;
  assert.equal(h.onShareAppMessage().promise,undefined);
 }
 h.data.code=code;
 const card=await h.onShareAppMessage().promise;
 assert.equal(card.path,'/room-tools/pages/friend/friend?token='+token);
 assert.ok(card.imageUrl && !JSON.stringify(card).includes(code));
 const game=load('pages/map/map',{api}).p;
 Object.assign(game.data,{roomId:'r',match:{id:'m'},terminal:false});
 await game.onShareAppMessage().promise;
 game.data.terminal=true;
 await game.onShareAppMessage().promise;
 assert.deepEqual(requests,[
  {method:'POST',url:'/api/v2/shares',kind:'room',room:code},
  {method:'POST',url:'/api/v2/shares',kind:'room',room:'r'},
  {method:'POST',url:'/api/v2/shares',kind:'result',matchId:'m'}
 ]);
 const qr=load('pages/qrcode/qrcode').p;
 qr.data.code=code;
 assert.equal(qr.onShareAppMessage().path,'/pages/index/index');
 const failure=load('pages/room/room',{api:{request:async()=>{throw Error('offline');}}}).p;
 failure.data.code=code;
 assert.deepEqual(await failure.onShareAppMessage().promise,qr.onShareAppMessage());
});

test('friend portal asks for consent, drops early frames, never joins or requests location while watching',async()=>{
 const calls=[],nav=[];
 let data={kind:'room',status:'lobby'};
 const {p,store}=load('room-tools/pages/friend/friend',{api:{request:async (method,url,b)=>{
  calls.push(url);
  if(url.endsWith('/view'))return data;
  if(url.endsWith('/apply')){data={...data,status:'pending'};return {ok:true};}
  if(url.endsWith('/join'))return {roomId:'approved-room'};
 }},wx:{authorize:o=>{calls.push(o.scope);o.fail();},reLaunch:o=>nav.push(o.url)}});
 p.onLoad({token:'f'.repeat(48)});p.onShow();
 try {
  assert.equal(p.data.consentOpen,true);
  assert.equal(calls.length,0);
  p.confirmConsent();await tick();
  assert.equal(p.data.status,'lobby');
  data={kind:'room',status:'open',watch:'watching',ageSeconds:29,
   frame:{role:'mouse',phase:'HIDING',players:[{self:true,role:'mouse',lat:32,lng:118}]}};
  await p.load();
  assert.deepEqual([...p.data.markers],[]);
  data.ageSeconds=30;
  await p.load();
  assert.equal(p.data.markers.length,1);
  p.beginEntry();assert.equal(p.data.applyOpen,true);
  p.cancelEntry();assert.equal(p.data.applyOpen,false);
  await p.submitEntry();assert.ok(!calls.some(x=>x.endsWith('/apply')));
  p.beginEntry();p.input({detail:{value:''}});await p.submitEntry();
  assert.equal(p.data.notice,'请先填写昵称');
  p.input({detail:{value:'小橘'}});await Promise.all([p.submitEntry(),p.submitEntry()]);await tick();
  assert.equal(p.data.applyOpen,false);
  assert.equal(p.data.status,'pending');
  assert.equal(calls.filter(x=>x.endsWith('/apply')).length,1);
  assert.ok(!calls.includes('scope.userLocation')&&!calls.some(x=>x.endsWith('/join')));
  data.status='approved';await p.load();
  assert.equal(store.v2RoomId,undefined);
  await p.act();
  assert.equal(store.v2RoomId,'approved-room');
  assert.equal(nav[0],'/pages/room/room?roomId=approved-room&locDenied=1');
 }finally{p.onHide();}
 assert.equal(p.data.frame,null);
});


test('watch form cannot submit a stale application, transfer coordinates or send a second request after success',async()=>{
 const calls=[];
 let data={kind:'room',status:'open',watch:'noSource'};
 const {p}=load('room-tools/pages/friend/friend',{api:{request:async (_,url)=>{
  calls.push(url);
  if(url.endsWith('/view'))return data;
  throw Error('request should not be sent');
 }},wx:{authorize:()=>assert.fail('location requested')}});
 p.onLoad({token:'f'.repeat(48)});p.active=true;
 try {
  await p.load();p.beginEntry();p.input({detail:{value:'小吉'}});
  await p.load();assert.equal(p.data.applyOpen,true);assert.equal(p.data.nickname,'小吉');
  data={...data,status:'approved'};
  await p.load();assert.equal(p.data.applyOpen,false);
  await p.submitEntry();assert.ok(calls.every(x=>x.endsWith('/view')));
  data={kind:'room',status:'open',watch:'watching',ageSeconds:34,
   frame:{role:'cat',phase:'CHASING',captured:2,target:4,players:[
    {self:true,role:'cat',lat:32,lng:118},{role:'mouse',lat:289,lng:114}]}};
  await p.load();assert.equal(p.data.markers.length,1);assert.equal(p.data.age,34);
  assert.equal(p.data.frame.players,undefined);
  for(const next of [{...data,watch:'locked'},{...data,ageSeconds:29.99},
    {...data,frame:{...data.frame,role:'mouse'}},{...data,frame:{...data.frame,phase:'PAUSED'}},
    {kind:'room',status:'member'},{kind:'room',status:'lobby'}]){
   data=next;await p.load();assert.equal(p.data.frame,null);
   assert.equal(p.data.markers.length,0);assert.equal(p.data.lat,null);assert.equal(p.data.lng,null);
  }
 }finally{p.onHide();}
});

test('shared lobby needs a nickname and one tap, report shares no private route or maps',async()=>{
 let data={kind:'room',status:'lobby'};
 const calls=[],nav=[];
 const {p}=load('room-tools/pages/friend/friend',{api:{request:async (_,url,b)=>{
   if(url.endsWith('/view'))return data;
   calls.push([url,b.nickname]);return {roomId:'r'};
 }},wx:{authorize:o=>o.success(),reLaunch:o=>nav.push(o.url)}});
 p.onLoad({token:'f'.repeat(48)});p.active=true;
 try {
  await p.load();assert.equal(p.data.invitational,true);
  p.input({detail:{value:'   '}});await p.act();assert.equal(calls.length,0);
  p.input({detail:{value:'小橘'}});await Promise.all([p.act(),p.act()]);
  assert.equal(nav.length,1);assert.deepEqual(calls,[['/api/v2/shares/join','小橘']]);
  p.onHide();p.active=true;
  data={kind:'result',report:{role:'mouse',seconds:4000,captured:3,target:5,outcome:'mouse_win',points:null,nickname:'小栗',lat:1,lng:1,route:[1,2]}};
  await p.load();assert.equal(p.data.team,'鼠队');assert.equal(p.data.report.points,null);
  assert.equal(p.data.report.route,undefined);assert.equal(p.data.report.lat,undefined);
  assert.equal(p.data.markers.length,0);assert.equal(p.data.frame,null);
 }finally{p.onHide();}
});

test('direct room code redirects live entrants to the approval page without recording a false membership',async()=>{
 const {p,urls,store}=load('pages/index/index',{api:{
  join:async()=>{throw Object.assign(Error('approval'),{code:'APPROVAL_REQUIRED'});},
  request:async()=>({token:'c'.repeat(48)})
 }});
 p.active=true;
 p.prepare=async()=>'朋友';
 Object.assign(p.data,{code,nickname:'朋友',consentAccepted:true});
 await p.join();
 assert.equal(urls[0],'/room-tools/pages/friend/friend?token='+'c'.repeat(48));
 assert.equal(store.v2RoomId,undefined);
});

test('private report preview requests only self once and drops a late response on viewer, room or permission change',async()=>{
 for(const change of ['viewer','room','permission','hide','logout','none']){
  const calls=[];let resume;
  const {p,store,urls}=load(map,{store:{v2Token:'token'},api:{tracks:(id,scope)=>{
   calls.push([id,scope]);return new Promise(res=>{resume=res;});
  }}});
  p.active=true;
  Object.assign(p.data,{terminal:true,match:{id:'m',phase:'FINISHED',trackVersion:'tracks-v1',myRole:'cat',endedAt:Date.now()},
    owner:true,offline:false,canTrackSelf:true,canTrackAll:true});
  p.readResultRoute('m','me');p.readResultRoute('m','me');await tick();
  assert.deepEqual(calls,[['m','self']]);
  if(change==='viewer')store.v2UserId='stranger';
  if(change==='room')p.data.match.id='m2';
  if(change==='permission')p.data.canTrackSelf=false;
  if(change==='hide')p.active=false;
  if(change==='logout')store.v2Token='';
  resume({schema:'tracks-v1',matchId:'m',coordinateSystem:'gcj02',scope:'self',expiresAt:Date.now()+60000,
    players:[{id:'me',points:[{lat:31,lng:118,accuracy:150,sampledAt:1,recordedAt:2}]}]});
  await tick();
  if(change!=='none'){assert.ok(!p.data.reportRoute);continue;}
  assert.equal(p.data.reportRoute.id,'m');p.openResultMap();
  assert.equal(urls.length,1);assert.match(urls[0],/scope=self.*large=1/);
  p.readResultRoute('m','me');await tick();assert.equal(calls.length,1);
  store.v2Token='';p.checkResultRoute();assert.equal(p.data.reportRoute,null);
 }
});
test('report stays usable when the track API fails, expired previews are removed without changing the winner',async()=>{
 const {p}=load(map,{store:{v2Token:'token'},api:{tracks:async()=>{throw Error('server offline');}}});
 p.active=true;Object.assign(p.data,{terminal:true,canTrackSelf:true,match:{id:'m',phase:'FINISHED',outcome:'mouse_win'}});
 p.readResultRoute('m','me');await tick();
 assert.match(p.data.routeHint,/暂未加载/);
 p.data.reportRoute={id:'m',until:Date.now()-1};
 p.checkResultRoute();
 assert.equal(p.data.reportRoute,null);
 assert.equal(p.data.match.outcome,'mouse_win');
});
