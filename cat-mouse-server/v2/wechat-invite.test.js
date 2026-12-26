'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {createInvitationCodes}=require('./wechat-invite');
const {createServer}=require('./server');
const qr=require('../shared/qr-protocol');
const catalog=require('../../utils/venue-catalog');
const upload=require('../../utils/invite-image');
const demo={WECHAT_APP_ID:'wx-test',WECHAT_APP_SECRET:'test-only'};
const jwt=()=>Response.json({access_token:'token-test',expires_in:7200});
const image=()=>new Response(Buffer.concat([Buffer.from([255,216]),Buffer.alloc(110),Buffer.from([255,217])]));
function usePage(page,api,wx={}){
  let definition;
  const file=path.resolve(__dirname,'../../pages/'+page+'/'+page+'.js');
  const resolve=require('node:module').createRequire(file);
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{Page:p=>definition=p,wx,
    require:n=>n.endsWith('/v2')?api:n.endsWith('/location-v2')?{}:n.endsWith('/dev-preview')?{enabled:()=>false,accepts:()=>false}:
      n.endsWith('/presentation')?{metrics:()=>({})}:resolve(n),setTimeout,clearTimeout,setInterval,clearInterval});
  return {...definition,active:true,setData(data,cb){Object.assign(this.data,data);cb?.();}};
}
test('WeChat scene preserves leading zeros and the original room reference within 32 symbols',()=>{
  for(const c of ['0000','0073','9999']){
    for(let i=0;i<50;i++){
      const id=randomUUID();
      const scene=qr.scene(c,id);
      assert.equal(scene,'r1'+c+Buffer.from(id.replace(/-/g,''),'hex').toString('base64url'));
      assert.ok(scene.length<=32);
      assert.deepEqual(qr.fromScene(scene),{code:c,roomRef:id});
      assert.deepEqual(qr.readEntry({path:'pages/index/index?scene='+scene}),{code:c,roomRef:id});
      assert.equal(qr.fromScene(scene.slice(0,-1)+'_'),null);
    }
  }
  assert.deepEqual(qr.fromScene(qr.scene('00123ABCD4')),{code:'00123ABCD4'});
  for(const s of [null,{},'%', 'r10427','r1ABCD'+('A'.repeat(22)),'A'.repeat(100),'r10001bad'])assert.equal(qr.fromScene(s),null);
  const s=qr.scene('0044',randomUUID());
  for(const path of ['https://example.com/?scene='+s,'pages/map/map?scene='+s,'pages/index/index?scene='+s+'&roomCode=9999'])
    assert.throws(()=>qr.readEntry({path}));
  assert.throws(()=>qr.readCapture({path:'pages/index/index?scene='+s},'',''));
});

test('unlimited code is generated per version/room, cached, with single flight and one token refresh',async()=>{
  let tokens=0;
  const calls=[];
  const provider=createInvitationCodes(demo,async(url,req)=>{
    const body=JSON.parse(req.body);
    assert.equal(new URL(url).origin,'https://api.weixin.qq.com');
    if(url.endsWith('/stable_token')){
      assert.equal(body.force_refresh,false);
      return Response.json({access_token:'code'+(++tokens),expires_in:7200});
    }
    calls.push(body);
    assert.equal(body.page,'pages/index/index');
    assert.equal(body.check_path,body.env_version==='release');
    if(url.endsWith('code1'))return Response.json({errcode:40001});
    return image();
  });
  const id=randomUUID();
  const batch=await Promise.all(Array.from({length:6},()=>provider.get('0083',id,'trial')));
  assert.equal(tokens,2);assert.equal(calls.length,2);
  for(const result of batch)assert.equal(result.imageFormat,'jpg');
  assert.deepEqual(qr.fromScene(calls[0].scene),{code:'0083',roomRef:id});
  await provider.get('0083',id,'trial');assert.equal(calls.length,2);
  await provider.get('0083',id,'release');await provider.get('0083',randomUUID(),'trial');
  assert.equal(calls.length,4);
  assert.equal(await provider.get('0083',id,'any'),null);
  assert.equal(calls.length,4);
});

test('service outage, bad auth, oversized or unexpected images never become a code',async()=>{
  const id=randomUUID();
  assert.equal(await createInvitationCodes({}).get('0001',id,'release'),null);
  for(const get of [()=>Response.json({errcode:45009}),()=>new Response('not an image'),
    ()=>new Response(Buffer.alloc(300000)),()=>new Response('oops',{status:403}),()=>{throw Error('offline');}]){
    const provider=createInvitationCodes(demo,async url=>url.endsWith('stable_token')?jwt():get());
    assert.equal(await provider.get('0001',id,'release'),null);
  }
});

test('home pre-fills the same number from a card, a WeChat scan and an in-app scan without joining',()=>{
  const id=randomUUID(),scene=qr.scene('0427',id);
  let joins=0;
  for(const source of ['card','camera','in-app']){
    const page=usePage('index',{join:()=>joins++},{scanCode:o=>{o.success({path:'pages/index/index?scene='+scene});o.complete();}});
    page.onLoad(source==='card'?{roomCode:'0427',roomRef:id}:source==='camera'?{scene}:{});
    if(source==='in-app'){page.openPanel({currentTarget:{dataset:{panel:'join'}}});page.ensureConsent=()=>true;page.scanInvite();}
    assert.equal(page.inviteRoomId,id);
    assert.equal(page.data.joinLabel,'加入 · 0427');assert.equal(page.data.code,'0427');
    assert.equal(page.data.codeValid,true);
    assert.equal(page.data.homePanel,'join');
    assert.equal(joins,0);
  }
  const bad=usePage('index',{});
  bad.onLoad({scene:'r10427',roomCode:'0001',roomRef:id});
  assert.equal(bad.data.codeValid,false);
  assert.match(bad.data.error,/无效/);
});

test('room tap opens the native share panel once, uses an invitation entry, and keeps its file during sharing',async()=>{
  const roomId=randomUUID(),code='0042',files=new Set(),menu=[];
  const wx={env:{USER_DATA_PATH:'/virtual'},getFileSystemManager:()=>({writeFileSync:p=>files.add(p),unlinkSync:p=>files.delete(p)}),
    showShareImageMenu:o=>menu.push(o)};
  const page=usePage('room',{session:async()=>{},invite:async()=>({roomId,code,scanInsideApp:false,miniCodeBase64:'test',imageFormat:'jpg',canNewPlayerJoin:true})},wx);
  page.setData({roomId,code});
  await Promise.all([page.invite(),page.invite()]);
  page.sendInviteCode();
  assert.equal(menu.length,1);assert.equal(menu[0].needShowEntrance,true);
  assert.equal(menu[0].entrancePath,qr.path(code,roomId));
  assert.ok(files.has(menu[0].path));assert.match(menu[0].path,/\.jpg$/);
  menu[0].fail({errMsg:'cancel'});menu[0].complete();
  assert.doesNotMatch(page.data.inviteJoinHint,/长按/);
  page.sendInviteCode();assert.equal(menu.length,2);
  page.closeInviteModal();assert.equal(files.size,1);
  menu[1].complete();assert.equal(files.size,0);
  assert.equal(page.data.inviteModalOpen,false);
});

test('old service QR cannot be forwarded as a WeChat code; stale modal replies never start sharing',async()=>{
  const roomId=randomUUID(),code='0001',old={roomId,code,qrPngBase64:'abc',canNewPlayerJoin:true};
  const legacy=upload.prepare(old,roomId,code,{});
  assert.equal(legacy.mini,false);assert.match(legacy.hint,/仅限/);
  assert.throws(()=>upload.prepare(old,randomUUID(),code,{}));
  let complete;
  const page=usePage('room',{session:async()=>{},invite:()=>new Promise(resolve=>{complete=resolve;})});
  page.setData({roomId,code});
  const pending=page.invite();
  await new Promise(resolve=>setImmediate(resolve));
  page.closeInviteModal();
  complete({...old,miniCodeBase64:'test',scanInsideApp:false});
  await pending;
  assert.equal(page.data.inviteQrImage,'');assert.ok(!page.invitation);
});

test('real HTTP checks room access before contacting WeChat, keeps old clients compatible and returns a usable fallback',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'catmouse-invitation-'));
  const calls=[];
  const server=await createServer({env:{...demo,NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:dir},inviteFetch:async(url,req)=>{
    if(url.endsWith('/stable_token'))return jwt();
    const body=JSON.parse(req.body);
    calls.push(body);
    return body.env_version==='trial'?image():Response.json({errcode:45009,errmsg:'not for the client'});
  }});
  t.after(async()=>{await server.close();fs.rmSync(dir,{recursive:true,force:true});});
  server.server.listen(0,'127.0.0.1');await new Promise(r=>server.server.once('listening',r));
  async function call(route,token,body){
    const res=await fetch('http://127.0.0.1:'+server.server.address().port+'/api/v2/'+route,{method:body?'POST':'GET',
      headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
    return {status:res.status,data:await res.json()};
  }
  const a=(await call('session/test',null,{})).data,b=(await call('session/test',null,{})).data;
  const map=catalog.get('seu-jiulonghu-v1');
  const {data:r}=await call('rooms',a.token,{nickname:'小橘',total:2,cats:1,mice:1,commandId:randomUUID(),
    venue:{...map.demoPoints[0],radiusM:200,confirmed:true,mapId:map.id},mapRevision:map.sha256});
  assert.ok(r.roomId);
  const route='rooms/'+r.roomId+'/invite',ask=route+'?format=wxacode&version=trial';
  assert.equal((await call(ask)).status,401);assert.equal((await call(ask,b.token)).status,403);
  assert.ok((await call(route,a.token)).data.qrPngBase64);assert.equal(calls.length,0);
  const invite=(await call(ask,a.token)).data;
  assert.equal(invite.scanInsideApp,false);assert.equal(invite.envVersion,'trial');
  assert.ok(invite.miniCodeBase64);assert.equal(invite.qrPngBase64,undefined);
  assert.equal(invite.path,qr.path(r.code,r.roomId));
  assert.deepEqual(qr.fromScene(calls[0].scene),{code:r.code,roomRef:r.roomId});
  const fallback=await call(route+'?format=wxacode&version=release',a.token);
  assert.ok(fallback.data.qrPngBase64);assert.equal(fallback.data.scanInsideApp,true);
  assert.doesNotMatch(JSON.stringify([invite,fallback]),/token-test|test-only|not for the client/);
});

test('preparation button shares a prefilled invite without changing menu or live-game sharing',async()=>{
  const roomId=randomUUID(),code='0065',token='a'.repeat(48);
  const page=usePage('room',{session:async()=>{},request:async()=>({token})});
  page.setData({roomId,code,match:null,devPreview:false});
  const fromButton=page.onShareAppMessage({from:'button'});
  assert.equal(fromButton.path,qr.path(code,roomId));
  assert.doesNotMatch(fromButton.title,/0065/);
  const target=usePage('index',{});
  target.onLoad(Object.fromEntries(new URL('https://local.invalid'+fromButton.path).searchParams));
  assert.equal(target.data.homePanel,'join');
  assert.equal(target.data.code,code);
  assert.equal(target.inviteRoomId,roomId);
  assert.equal((await page.onShareAppMessage({from:'menu'}).promise).path,'/room-tools/pages/friend/friend?token='+token);
  page.setData({match:{phase:'CHASING'}});
  assert.equal((await page.onShareAppMessage({from:'button'}).promise).path,'/room-tools/pages/friend/friend?token='+token);
  page.devPreview=true;
  assert.equal(page.onShareAppMessage({from:'button'}).path,'/pages/index/index');
});
test('creation controls preserve custom targets, cap 2-60, and retain host mode on return',()=>{
  const page=usePage('room',{});
  page.setData({total:8,catsCount:2,miceCount:6,targetCount:4,hostMode:'player'});
  const step=delta=>page.stepTotal({currentTarget:{dataset:{delta}}});
  step(1);
  assert.deepEqual([page.data.total,page.data.catsCount,page.data.miceCount,page.data.targetCount],[9,2,7,5]);
  page.setData({targetCustom:true,targetCount:7});
  step(-1);assert.equal(page.data.targetCount,7);assert.ok(page.data.teamError);
  assert.equal(page.data.teamExpanded,true);
  page.resetTargetDefault();assert.equal(page.data.targetCount,4);assert.equal(page.data.teamError,'');
  for(let i=0;i<80;i++)step(-1);
  assert.deepEqual([page.data.total,page.data.catsCount,page.data.miceCount,page.data.targetCount],[2,1,1,1]);
  for(let i=0;i<80;i++)step(1);
  assert.equal(page.data.total,60);
  page.setData({loading:true});step(-1);assert.equal(page.data.total,60);
  page.setData({loading:false});
  page.selectHostMode({currentTarget:{dataset:{mode:'referee'}}});assert.equal(page.data.hostMode,'referee');
  page.setData({roomId:randomUUID()});
  page.selectHostMode({currentTarget:{dataset:{mode:'player'}}});step(-1);
  assert.equal(page.data.hostMode,'referee');assert.equal(page.data.total,60);
});
