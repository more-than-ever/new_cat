'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const board=require('../../utils/board-pieces');
const items=require('../../utils/item-effects');
const root=path.resolve(__dirname,'../..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');

function match(myRole='mouse'){
  const opponent=myRole==='cat'?'mouse':'cat';
  const ids=[['me',myRole],['ally',myRole],['near',opponent],['relay',opponent],['hidden',opponent]];
  const roster=ids.map(([id,role])=>({id,role,status:'active',nickname:id}));
  const visiblePositions=roster.slice(0,4).map(({id,role},i)=>({
    id,role,lat:32+[0,.0035,.001,.0034][i],lng:118,
    ...((i>=2)?{relation:'enemy',visibility:'team'}:{})
  }));
  return {viewerId:'me',roomId:'r',venue:{lat:32.002,lng:118,radiusM:300},
    serverTime:1000,version:1,roster,visiblePositions,events:[],intel:[],
    match:{id:'game',phase:'CHASING',myStatus:'active',myRole,captured:0,target:3,
      remainingMs:60000,vision:{catM:300,mouseM:200,teamShare:true}}};
}

test('team permission and personal range use different signals on both teams, including custom ranges',()=>{
  for(const role of ['cat','mouse']){
    const s=match(role),scene=board.scene(s,'me');
    const [self,ally,near,relay]=scene.points;
    assert.equal(self.piece.kind,'self');
    assert.match(ally.piece.description,/队友/);
    assert.equal(near.piece.shared,true);
    assert.equal(near.piece.relay,false);
    assert.equal(board.sprite(near.piece),'/assets/map-markers-v3/track-'+near.piece.kind+'.png');
    assert.equal(board.native([near],17,0).groups[0].badge,'!');
    assert.match(near.piece.description,/对手.*视野内/);
    assert.equal(relay.piece.shared,true);
    assert.equal(relay.piece.relay,true);
    assert.equal(board.sprite(relay.piece),board.sprite(near.piece));
    assert.equal(board.native([relay],17,0).groups[0].badge,'↗');
    assert.equal(relay.piece.far,true);
    assert.match(relay.piece.description,/对手.*同队共享/);
    assert.match(scene.sight,/可见 2 .*共享 1/);
    s.match.vision[role+'M']=90;
    assert.match(board.scene(s,'me').sight,/同队共享 2/);
    for(const key of board.legend(s.match,false))assert.ok(fs.existsSync(path.join(root,key.icon)));
    s.match.vision[role+'TeamShare']=false;
    assert.equal(board.legend(s.match,false).some(x=>x.name==='共享'),false);
    assert.equal(board.legend(s.match,true).some(x=>x.name==='对手'),false);
  }
});

test('hidden, lost, distant clue and spectator data cannot add new live sightings',()=>{
  const s=match('cat');
  s.intel=[{cellLat:32,cellLng:118,radiusM:80}];
  s.visiblePositions[2].masked=true;
  s.visiblePositions[3].stale=true;
  s.allPositions=[{id:'hidden',lat:32.01,lng:118}];
  s.godView=true;
  const limited=board.scene(s,'me');
  assert.equal(limited.sight,'');
  assert.deepEqual(limited.points.map(p=>p.piece.key),['p/me','p/ally','venue']);
  s.match.myStatus='captured';s.match.capturedSpectate=true;
  const observer=board.scene(s,'me');
  assert.equal(observer.sight,'');
  assert.equal(observer.points[0].piece.key,'p/hidden');
  s.match.phase='FINISHED';
  assert.equal(board.scene(s,'me').points.length,1);
});

test('dense contacts mark a live opponent even under self, never a historical contact',()=>{
  for(const role of ['cat','mouse']){
    const s=match(role);
    s.visiblePositions[2].lat=32;
    const [self,,enemy]=board.scene(s,'me').points;
    const live=board.native([self,enemy],18,1000);
    assert.equal(live.groups[0].piece.kind,'self');
    assert.equal(live.groups[0].hasEnemy,true);
    assert.equal(live.markers[0].label.content,'!×2');
    assert.equal(live.markers[0].label.bgColor,'#a4291b');
    assert.equal(items.native(live,{kind:'cloak',trail:[],seconds:5})[0].label.bgColor,'#a4291b');
    const old=board.native([self,board.stalePin(enemy)],18,1000);
    assert.equal(old.groups[0].hasEnemy,false);
    assert.equal(old.markers[0].label.content,'×2');
  }
});

function fixture(api={config:{}}){
  let p,now=Date.now();
  const wx={getStorageSync:()=> 'me'},loc={start(){},stop(){}};
  vm.runInNewContext(read('pages/map/map.js'),{
    Page:def=>{p=def;},wx,Date:class extends Date{static now(){return now;}},
    setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},
    require:n=>n.endsWith('/v2')?api:n.endsWith('/location-v2')?loc:require(path.resolve(root,'pages/map',n))
  });
  p.active=true;p.data.roomId='r';p.selectComponent=()=>null;
  p.setData=(patch,next)=>{
    for(const [key,val] of Object.entries(patch)){
      const [section,field]=key.split('.');
      if(field)p.data[section][field]=val;else p.data[key]=val;
    }
    next?.();
  };
  return {p,tick:ms=>{now+=ms;p.updateClock();}};
}

test('both teams expire held opponent positions after 30s, drop revoked ones immediately',()=>{
  for(const role of ['cat','mouse']){
    const {p,tick}=fixture(),s=match(role);
    p.apply(s);
    const fresh=p.data.geoData.points.find(x=>x.piece.key==='p/relay');
    p.apply({...s,version:2,serverTime:2000,visiblePositions:[],retainedEnemyIds:['relay']});
    const held=p.data.geoData.points.filter(board.isEnemy);
    assert.equal(held.length,1);
    assert.equal(held[0].lat,fresh.lat);
    assert.equal(held[0].piece.range,'');
    assert.equal(held[0].piece.relay,false);
    assert.match(held[0].piece.description,/上次位置/);
    assert.equal(p.data.sight,'');
    p.setOffline('offline');
    tick(31000);
    assert.equal(p.data.geoData.points.some(board.isEnemy),false);
    p.apply({...s,version:3,serverTime:3000});
    p.apply({...s,version:4,serverTime:4000,visiblePositions:[]});
    assert.equal(p.data.geoData.points.some(board.isEnemy),false);
  }
});

test('item expiry uses the existing clock, never grants immunity or unlocks an unconfirmed level',()=>{
  for(const role of ['cat','mouse']){
    const {p,tick}=fixture(),s=match(role);
    s.supply={kind:role==='mouse'?'cloak':'quiet',points:3,held:false,confirmedMs:0,
      seconds:role==='mouse'?[16,26,34]:[12,20,26],effectMs:2000,effectLevel:2,cooldownMs:47000};
    p.apply(s);
    assert.equal(p.data.geoData.itemEffect.seconds,2);
    assert.equal(p.data[role==='mouse'?'canShowCode':'canScan'],true);
    tick(1000);assert.equal(p.data.geoData.itemEffect.seconds,1);
    tick(1000);assert.equal(p.data.geoData.itemEffect,null);
    assert.equal(p.data.effectEnded,true);
    assert.equal(p.data.supply.cooldownSeconds,45);
    tick(3000);assert.equal(p.data.effectEnded,false);
    s.supply={...s.supply,held:true,effectMs:0,cooldownMs:1000};
    p.apply({...s,version:2,serverTime:6000});tick(1000);
    assert.ok(p.data.supply.levels.every(x=>!x.enabled));
    s.supply.cooldownMs=0;
    p.apply({...s,version:3,serverTime:7000});
    assert.deepEqual(p.data.supply.levels.map(x=>x.enabled),[true,true,false]);
    s.match.phase='PAUSED';
    p.apply({...s,version:4,serverTime:8000});
    assert.equal(p.data.supply,null);assert.equal(p.data.effectEnded,false);
    assert.equal(p.data.sight,'');
  }
});

test('a live item confirmation wins a late HTTP error and only dismisses the original inventory',async()=>{
  for(const tab of ['supply','team']){
    let reject,requests=0;
    const api={config:{},useSupply:()=>new Promise((_,fail)=>{requests++;reject=fail;})};
    const {p}=fixture(api),s=match();
    s.supply={kind:'cloak',points:6,held:true,chargeWindow:0,confirmedMs:0,
      seconds:[16,26,34],effectMs:0,effectLevel:null,cooldownMs:0};
    p.apply(s);
    const select=t=>({currentTarget:{dataset:{tab:t}}});
    p.openDrawer(select('supply'));
    const button={currentTarget:{dataset:{level:2}}};
    const pending=p.useItem(button);
    await p.useItem(button);
    assert.equal(requests,1);
    assert.equal(p.data.geoData.itemEffect,null);
    p.selectDrawerTab(select(tab));
    p.apply({...s,version:2,serverTime:1100,supply:{...s.supply,held:false,points:3,effectMs:26000,effectLevel:2,cooldownMs:71000}});
    assert.equal(p.data.drawerClosing,tab==='supply');
    assert.equal(p.data.supplyBusy,false);
    reject(new Error('timeout'));await pending;
    assert.equal(p.data.supplyError,'');
    assert.equal(p.data.supply.points,3);
    assert.equal(p.data.geoData.itemEffect.seconds,26);
  }
});
