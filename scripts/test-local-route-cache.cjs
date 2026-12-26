'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const cache=require('../utils/track-cache'),api=require('../utils/v2');
const WEEK=7*86400000;

function fixture(t){
 const old=global.wx,files=new Map(),state={v2Token:'test-token',v2UserId:'walker'};
 const fs={
  writeFile(o){files.set(o.filePath,o.data);o.success({});},
  readFile(o){files.has(o.filePath)?o.success({data:files.get(o.filePath)}):o.fail({});},
  unlink(o){files.delete(o.filePath);}
 };
 global.wx={
  env:{USER_DATA_PATH:'/device'},getFileSystemManager:()=>fs,
  getStorageSync:key=>state[key],setStorageSync:(key,v)=>{state[key]=v;},removeStorageSync:key=>{delete state[key];}
 };
 t.after(()=>{cache.clear();global.wx=old;});
 const raw=(id='m',user='walker')=>{
  const now=Date.now();
  return {schema:'tracks-v1',scope:'self',matchId:id,canExportAll:true,startedAt:now-90000,endedAt:now-3000,expiresAt:now-3000+WEEK,coordinateSystem:'gcj02',players:[{id:user,role:'cat',nickname:'小橘',points:[{lat:32.07,lng:118.79,accuracy:5,sampledAt:now-4000,recordedAt:now-3900,phase:'CHASING',segment:0}]}]};
 };
 return {files,state,fs,raw};
}
const offline=()=>Promise.reject(new Error('offline'));

test('own track survives a new client instance; files have no login token and share one original expiry',async t=>{
 const {files,raw}=fixture(t),source=raw();
 wx.request=o=>o.success({data:source,statusCode:200});
 assert.equal((await api.tracks('m')).localRoute,true);
 assert.equal(files.size,1);
 assert.doesNotMatch([...files.values()][0],/test-token/);
 const entry=require.resolve('../utils/track-cache'),original=require.cache[entry];
 delete require.cache[entry];
 const reload=require(entry);
 require.cache[entry]=original;
 const hit=await reload.load('m','self',offline);
 assert.deepEqual(hit.players,source.players);
 assert.equal(hit.expiresAt,source.expiresAt);
 assert.equal(hit.localRoute,true);
 await assert.rejects(reload.load('other','self',offline),/offline/);
});

test('an ALL request is always checked online, does not read or save any other player',async t=>{
 const {files,raw}=fixture(t);
 await cache.load('m','self',async()=>raw());
 await assert.rejects(cache.load('m','all',offline),/offline/);
 const roster={...raw(),scope:'all',players:[...raw().players,...raw('m','someone-else').players]};
 assert.equal(await cache.load('m','all',async()=>roster),roster);
 assert.equal(files.size,1);
 assert.doesNotMatch([...files.values()][0],/someone-else/);
});

test('owner change, logout and 401 remove the previous identity’s tracks',async t=>{
 const {files,state,raw}=fixture(t);
 await cache.load('m','self',async()=>raw());
 state.v2UserId='other';
 await assert.rejects(cache.load('m','self',offline),/offline/);
 assert.equal(files.size,0);
 await cache.load('m','self',async()=>raw('m','other'));
 delete state.v2Token;cache.prune();assert.equal(files.size,0);
 state.v2Token='new-token';
 await cache.load('m','self',async()=>raw('m','other'));
 wx.request=o=>o.success({statusCode:401,data:{error:'UNAUTHENTICATED'}});
 await assert.rejects(api.request('GET','/any'),/登录/);
 assert.equal(files.size,0);assert.equal(state.v2UserId,undefined);
});

test('expiry is measured from settlement, never from the last read; old orphan cleanup is narrowly scoped',async t=>{
 const {files,state,raw}=fixture(t);
 const clock=Date.now;
 let now=clock();Date.now=()=>now;t.after(()=>{Date.now=clock;});
 const source=raw();
 await cache.load('m','self',async()=>source);
 now=source.expiresAt-1;await cache.load('m','self',offline);
 now++;
 await assert.rejects(cache.load('m','self',offline),/offline/);
 assert.equal(files.size,0);
 for(const name of ['walk-v1-2-1.json','other-route.json','family.jpg'])files.set('/device/'+name,'file');
 cache.prune(['walk-v1-2-1.json','other-route.json','family.jpg','../other.json']);
 assert.equal(files.size,2);
 assert.equal(state.myRouteFilesV1,undefined);
});

test('never cache an empty, mismatched, malformed or expired payload',async t=>{
 const {files,raw}=fixture(t);
 for(const edit of [
  r=>{r.players=[];},r=>{r.players[0].id='stranger';},r=>{r.players[0].points=[];},r=>{r.players[0].points[0].lat=NaN;},
  r=>{r.players.push(...raw('m','another').players);},r=>{r.expiresAt=Date.now()-1;},r=>{r.expiresAt+=100;},r=>{delete r.expiresAt;},
  r=>{r.coordinateSystem='WGS-84';},r=>{r.scope='all';},r=>{r.matchId='other';},r=>{r.schema='future';}
 ]){
  const source=raw();edit(source);
  const res=await cache.load('m','self',async()=>source);
  assert.equal(res.localRoute,undefined);assert.equal(files.size,0);
 }
});

test('concurrent report, poster and track entry use one request; clearing blocks an in-flight write',async t=>{
 const {files,state,raw}=fixture(t);
 let calls=0;
 const get=async()=>{calls++;return raw();};
 const out=await Promise.all([cache.load('m','self',get),cache.load('m','self',get),cache.load('m','self',get)]);
 assert.equal(calls,1);assert.ok(out.every(r=>r.localRoute));
 cache.clear();
 let release;
 const response=cache.load('m','self',()=>new Promise(r=>{release=r;}));
 await new Promise(resolve=>setImmediate(resolve));
 api.clearTracks();release(raw());
 await response.catch(()=>{});
 assert.equal(files.size,0);assert.equal(state.myRouteFilesV1,undefined);
});

test('invalid file or unavailable storage falls back to a fresh response; writes fail softly',async t=>{
 const {files,fs,raw}=fixture(t);
 await cache.load('m','self',async()=>raw());
 const name=[...files.keys()][0];
 files.set(name,'{"bad":');
 assert.equal((await cache.load('m','self',async()=>raw())).localRoute,true);
 assert.equal(files.size,1);
 api.clearTracks();
 fs.writeFile=o=>o.fail({errMsg:'disk full'});
 assert.equal((await cache.load('m','self',async()=>raw())).localRoute,undefined);
 wx.getFileSystemManager=undefined;
 assert.equal((await cache.load('m','self',async()=>raw())).localRoute,undefined);
});

test('late file callbacks cannot restore a previous account’s location history',async t=>{
 const {fs,files,state,raw}=fixture(t);
 let finish;
 fs.writeFile=o=>{finish=()=>{files.set(o.filePath,o.data);o.success({});};};
 const response=cache.load('m','self',async()=>raw());
 await new Promise(resolve=>setImmediate(resolve));
 state.v2UserId='other';finish();
 await response.catch(()=>{});
 assert.equal(files.size,0);
 assert.equal(state.myRouteFilesV1,undefined);
});

test('file limit, stale metadata and cleanup affect only the mini program’s own route files',async t=>{
 const {files,state,raw}=fixture(t);
 for(let i=0;i<9;i++)await cache.load('m'+i,'self',async()=>raw('m'+i));
 assert.equal(files.size,6);
 await assert.rejects(cache.load('m0','self',offline),/offline/);
 files.set('/device/portrait.png','avatar');
 state.myRouteFilesV1.push({name:'../portrait.png'},{name:'portrait.png'});
 api.clearTracks();
 assert.deepEqual([...files.keys()],['/device/portrait.png']);
});

test('settlement warmup, history and poster share one request for my route; changing scope never falls back to it',async t=>{
 const {files,raw}=fixture(t);
 const requests=[];
 wx.request=o=>{requests.push(o.url);o.success({statusCode:200,data:raw()});};
 api.warmTrack('m','unrelated');
 api.warmTrack('m','walker');
 const [history,poster]=await Promise.all([api.tracks('m','self'),api.tracks('m')]);
 assert.equal(requests.length,1);
 assert.match(requests[0],/matches\/m\/tracks\?scope=self$/);
 assert.equal(history.localRoute,true);assert.equal(poster.players.length,1);
 wx.request=o=>{requests.push(o.url);o.fail({errMsg:'offline'});};
 assert.equal((await api.tracks('m')).localRoute,true);
 await assert.rejects(api.tracks('m','all'));
 assert.equal(requests.length,2);assert.match(requests[1],/scope=all$/);
 assert.equal(files.size,1);
});
test('untrusted non-string route names do not cancel or remove a valid route',async t=>{
 const {state,files,raw}=fixture(t);
 await cache.load('m','self',async()=>raw());
 const row=state.myRouteFilesV1[0];
 state.myRouteFilesV1.unshift({...row,name:[row.name]});
 cache.prune([[row.name],null,{}]);
 assert.equal(files.size,1);assert.equal(state.myRouteFilesV1.length,1);
 assert.equal((await cache.load('m','self',offline)).localRoute,true);
});
