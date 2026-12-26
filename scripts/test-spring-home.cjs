'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const zlib=require('node:zlib');

const root=path.resolve(__dirname,'..');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
const ref='3f6cf27b-44ad-4453-847b-abcd12345678';
const tap=panel=>({currentTarget:{dataset:{panel}}});
const type=value=>({detail:{value}});

function screen(options={},patch={}) {
  let p;
  const store={v2UserId:'me',sdvSafetyPrivacyV1:'1',nickname:'小麦',...patch};
  const logs={calls:[],navigation:[],requests:[]};
  const wx={
    getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v;},removeStorageSync:k=>{delete store[k];},
    nextTick:f=>f(),navigateTo:o=>{logs.navigation.push(o.url);o.complete?.();},
    authorize:o=>o.success(),hideKeyboard:()=>{}
  };
  const api={
    session:async()=>{},
    join:async(...args)=>{logs.calls.push(args);return {roomId:ref};},
    request:async(...args)=>{logs.requests.push(args);return {token:'a'.repeat(48)};}
  };
  const requirePage=n=>n.endsWith('/v2')?api:
    n.endsWith('/dev-preview')?{enabled:()=>false,accepts:()=>false}:
    n.endsWith('/presentation')?{metrics:()=>({viewportWidth:390,viewportHeight:844,navHeight:90})}:
    require(path.resolve(root,'pages/index',n));
  vm.runInNewContext(read('pages/index/index.js'),{wx,Page:v=>p=v,require:requirePage,
    clearInterval,clearTimeout,getCurrentPages:()=>[],console});
  p.setData=(x,done)=>{Object.assign(p.data,x);done?.();};
  p.onLoad(options);
  return {p,wx,api,store,logs};
}

test('B front door keeps the player invite when navigating through referee entry',async()=>{
  const {p,logs,store}=screen({roomCode:'0042',roomRef:ref});await p.onShow();
  assert.equal(p.data.joinLabel,'加入 · 0042');assert.equal(p.data.joinFromInvite,true);
  assert.equal(logs.calls.length,0);
  p.openPanel(tap('me'));p.openPanel(tap('official'));
  assert.equal(p.data.code,'');assert.equal(p.inviteRoomId,'');
  p.codeInput(type('9988'));assert.equal(p.data.codeValid,true);
  const card=await p.onShareAppMessage().promise;
  assert.match(card.path,/friend\/friend\?token=/);
  assert.equal(logs.requests.at(-1)[2].room,'0042');
  assert.equal(logs.requests.at(-1)[2].roomRef,ref);
  p.backPanel();assert.equal(p.data.homePanel,'me');p.closePanel();
  assert.equal(p.data.code,'0042');assert.equal(p.inviteRoomId,ref);
  await Promise.all([p.joinOrScan(),p.joinOrScan()]);
  assert.deepEqual(logs.calls,[['0042','小麦',ref]]);
  assert.equal(store.v2RoomId,ref);assert.equal(logs.navigation.length,1);
  assert.equal(logs.navigation[0],'/pages/room/room?roomId='+ref);
});

test('B swipe, cancel, paste, scan and secondary confirmation never dispatch a hidden join',async()=>{
  const {p,wx,logs}=screen();await p.onShow();p.openPanel(tap('join'));
  wx.getClipboardData=o=>o.success({data:'房间号 0000'});
  p.readClipboardCode();assert.equal(p.data.code,'0000');assert.equal(p.data.codeValid,true);
  p.startSheetDrag({touches:[{clientY:10}]});p.endSheetDrag({changedTouches:[{clientY:37}]});
  assert.equal(p.data.homePanel,'join');
  p.startSheetDrag({touches:[{clientY:18}]});p.endSheetDrag({changedTouches:[{clientY:99}]});
  assert.equal(p.data.homePanel,'');assert.equal(p.data.joinFromInvite,true);
  p.openPanel(tap('join'));p.clearCode();
  wx.scanCode=o=>{o.success({result:JSON.stringify({kind:'catmouse.room.v2',roomRef:ref,code:'0100'})});o.complete();};
  p.joinOrScan();assert.equal(p.inviteRoomId,ref);
  assert.equal(p.data.code,'0100');assert.equal(logs.calls.length,0);
  p.codeInput(type('0101'));assert.equal(p.inviteRoomId,'');
  await p.joinOrScan();assert.deepEqual(logs.calls,[['0101','小麦']]);
});

test('B rejects malformed bound codes and long pairing tickets without truncating, and accepts old 10-char invites',async()=>{
  const {p,logs}=screen({roomCode:'1234',roomRef:'invalid'});await p.onShow();
  assert.equal(p.data.homePanel,'join');assert.equal(p.data.codeValid,false);
  p.codeInput(type('1234ABCD5678'));await p.joinOrScan();
  assert.equal(p.data.codeValid,false);assert.equal(logs.calls.length,0);
  assert.equal(p.data.codeFocus,true);assert.match(p.data.error,/4 位/);
  p.codeInput(type('a1b2c3d4e5'));assert.equal(p.data.codeValid,true);
  await p.joinOrScan();assert.deepEqual(logs.calls,[['A1B2C3D4E5','小麦']]);
  const wxml=read('pages/index/index.wxml');
  const entry=wxml.match(/<input[^>]+class="entryInput codeInput"[^>]*>/)[0];
  assert.ok(+entry.match(/maxlength="(\d+)"/)[1]>12);
});

test('B does not silently change the target while recovering from stale invitations',async()=>{
  const {p,api,logs}=screen({roomCode:'3102',roomRef:ref});await p.onShow();
  api.join=async(code,name,id)=>{assert.equal(id,ref);throw Object.assign(Error('邀请已失效'),{code:'INVITE_EXPIRED'});};
  await p.joinOrScan();assert.equal(logs.navigation.length,0);assert.equal(p.data.homePanel,'join');
  assert.equal(p.inviteRoomId,ref);assert.equal(p.data.code,'3102');
  p.clearCode();p.codeInput(type('3102'));
  assert.equal(p.inviteRoomId,'');assert.equal(p.data.error,'');
});

test('B after-start approval uses a share bound to the original room, not a second join',async()=>{
  const {p,api,logs,store}=screen({roomCode:'0080',roomRef:ref});await p.onShow();
  let attempts=0;
  api.join=async()=>{attempts++;throw Object.assign(Error('申请参赛'),{code:'APPROVAL_REQUIRED'});};
  await p.joinOrScan();
  assert.equal(attempts,1);assert.equal(store.v2RoomId,undefined);
  assert.equal(logs.requests[0][2].roomRef,ref);assert.equal(logs.requests[0][2].room,'0080');
  assert.equal(logs.navigation[0],'/room-tools/pages/friend/friend?token='+'a'.repeat(48));
});

test('B first-entry privacy, name correction, and keyboard bounds keep the room draft',async()=>{
  const {p,logs,store}=screen({},{sdvSafetyPrivacyV1:''});await p.onShow();
  p.openPanel(tap('join'));p.codeInput(type('9982'));
  p.data.nickname='test@example.com';
  await p.joinOrScan();assert.equal(p.data.homePanel,'profile');assert.ok(p.data.nameWarning);
  p.nameInput(type('云朵'));p.saveProfile();assert.equal(store.nickname,'云朵');
  assert.equal(p.data.code,'9982');assert.equal(p.data.homePanel,'join');
  p.panelKeyboard({detail:{height:2000}});assert.ok(p.data.keyboardHeight<=844-90-150);
  await p.joinOrScan();assert.equal(p.data.consentOpen,true);assert.equal(logs.calls.length,0);
  p.closeConsent();assert.equal(p.data.homePanel,'join');assert.equal(p.data.code,'9982');
  p.closePanel();assert.equal(p.data.keyboardHeight,0);
  p.openPanel(tap('me'));p.openPanel(tap('profile'));p.randomNickname();
  assert.equal(p.data.nickname,store.nickname);
  for(const theme of ['dusk','night','day']){p.toggleNightMode();assert.equal(store.sdvTheme,theme);}
});

test('B coalesces a subsequent home refresh, keeps a valid resume and hides the wallet for unsigned viewers',async()=>{
  const {p,api,logs,store}=screen({},{v2RoomId:'r'});
  let finish;api.room=()=>new Promise(resolve=>{finish=resolve;});
  const first=p.onShow();await new Promise(resolve=>setImmediate(resolve));
  store.v2RoomId='later';api.room=async()=>({code:'0009',match:{phase:'CHASING'}});
  await p.onShow();finish({code:'1001',match:null});await first;
  assert.equal(p.data.resumeKind,'match');assert.equal(p.data.resumeSuffix,' · 0009');
  assert.equal(p.data.pointsEnabled,false);assert.equal(logs.requests.length,0);
  p.restore();assert.equal(logs.navigation[0],'/pages/map/map?roomId=later');
});

test('launch cleanup preserves the selected local portrait and drops abandoned copies',()=>{
  const files=['catmouse-portrait-1.jpg','catmouse-portrait-2.jpg','room-invite-99.png','capture-old.png','safe.txt'];
  let app;const removed=[];
  const wx={env:{USER_DATA_PATH:'wxfile://usr'},getStorageSync:()=> 'wxfile://usr/'+files[0],
    getFileSystemManager:()=>({readdir:r=>r.success({files}),unlink:o=>removed.push(o.filePath)})};
  vm.runInNewContext(read('app.js'),{wx,App:x=>app=x,require:()=>({})});
  app.onLaunch();
  assert.deepEqual(removed,files.slice(1,4).map(x=>'wxfile://usr/'+x));
});

// The three OFL faces ship as WOFF with Unicode BMP cmap format 4. Inspect
// real mapped glyphs rather than comparing a screenshot or just a font name.
function characters(buffer) {
  assert.equal(buffer.toString('ascii',0,4),'wOFF');
  const u16=n=>buffer.readUInt16BE(n),u32=n=>buffer.readUInt32BE(n);
  const entries=Array.from({length:u16(12)},(_,i)=>44+20*i);
  const dir=entries.find(n=>buffer.toString('ascii',n,n+4)==='cmap');
  assert.ok(dir);
  const raw=buffer.subarray(u32(dir+4),u32(dir+4)+u32(dir+8));
  const c=u32(dir+8)<u32(dir+12)?zlib.inflateSync(raw):raw;
  const table=Array.from({length:c.readUInt16BE(2)},(_,i)=>c.readUInt32BE(8+8*i))
    .find(n=>c.readUInt16BE(n)===4);
  assert.ok(table);
  const count=c.readUInt16BE(table+6)/2;
  const last=table+14,first=last+count*2+2,delta=first+count*2,ranges=delta+count*2;
  const all=new Set();
  for(let i=0;i<2*count;i+=2){
    const start=c.readUInt16BE(first+i),end=c.readUInt16BE(last+i);
    const add=c.readInt16BE(delta+i),range=c.readUInt16BE(ranges+i);
    for(let n=start;n<=end && n<0xffff;n++){
      const glyph=range?c.readUInt16BE(ranges+i+range+2*(n-start)):n;
      if(glyph && ((glyph+add)&0xffff))all.add(String.fromCharCode(n));
    }
  }
  return all;
}

test('Spring font stack retains every original fallback character and covers the visible Chinese WXML labels',()=>{
  const embedded=name=>characters(Buffer.from(read('utils/'+name+'-font.wxss').match(/base64,([A-Za-z0-9+/=]+)/)[1],'base64'));
  const primary=embedded('fusion'),second=embedded('pixel'),last=embedded('spring');
  const master=characters(fs.readFileSync(path.join(root,'assets/pixel-v1/ui-variable.woff')));
  assert.equal(master.size,389);
  assert.deepEqual(second,new Set([...master].filter(x=>!primary.has(x))));
  const all=new Set([...primary,...second,...last]);
  assert.equal(all.size,primary.size+second.size+last.size);
  const absent=new Set();
  for(const dir of ['components','pages','room-tools','field-editor','poster-tools']){
    const files=fs.readdirSync(path.join(root,dir),{recursive:true}).filter(n=>n.endsWith('.wxml'));
    for(const file of files)for(const ch of read(path.join(dir,file)).match(/[\u3400-\u9fff]/gu)||[]){
      if(!all.has(ch))absent.add(ch);
    }
  }
  assert.deepEqual([...absent],[],'Run scripts/build-ui-fallback.py to include new labels');
});

// Check what ships, independent of the platform's zlib compression level.
test('journal: grass covers the page and the nine-slice rim only paints the edges',()=>{
  const css=read('utils/journal.wxss');
  function pixels(name){
    const chunk=css.split('--'+name+':url("data:image/png;base64,')[1];
    assert.ok(chunk,'Missing inline '+name);
    const png=Buffer.from(chunk.split('"')[0],'base64');
    assert.equal(png.readUInt32BE(16),48);
    assert.equal(png.readUInt32BE(20),48);
    assert.equal(png[25],3);
    const idat=png.indexOf('IDAT');
    assert.ok(idat>0);
    const alpha=png.indexOf('tRNS');
    assert.ok(alpha>0 && png[alpha+4]===0);
    const stream=zlib.inflateSync(png.subarray(idat+4,idat+4+png.readUInt32BE(idat-4)));
    assert.equal(stream.length,48*49);
    return (x,y)=>stream[1+x+y*49];
  }
  const grass=pixels('sdv-grass'),rim=pixels('brass-rim');
  for(let y=0;y<48;y++)for(let x=0;x<48;x++){
    assert.ok(grass(x,y)>0);
    if(Math.min(x,y,47-x,47-y)>=19)assert.equal(rim(x,y),0);
    if(x>=21 && x<27 && (y<9||y>=39))assert.ok(rim(x,y)>0);
    if(y>=21 && y<27 && (x<9||x>=39))assert.ok(rim(x,y)>0);
  }
});
