'use strict';
// Only the signed-in player's final route may be persisted. "all" requests
// always go to the server, even if this player also hosted the match.
const KEY='myRouteFilesV1', WEEK=7*86400000, MAX_BYTES=8*1024*1024, MAX_FILES=6;
const NAME=/^walk-v1-[a-z0-9]+-[a-z0-9]+\.json$/;
const pending=new Map(), writing=new Set();
let generation=0,seq=0;
function owner(){
  try {
    return wx.getStorageSync('v2Token') && wx.getStorageSync('v2UserId') || '';
  } catch {return '';}
}
function path(name){return wx.env.USER_DATA_PATH+'/'+name;}
function drop(name){
  if(typeof name!=='string'||!NAME.test(name))return;
  try{wx.getFileSystemManager().unlink({filePath:path(name),fail(){}});}catch{}
}
function commit(rows){
  if(rows.length)wx.setStorageSync(KEY,rows);
  else wx.removeStorageSync(KEY);
}
function prune(files){
  try{
    const who=owner(),now=Date.now(),list=wx.getStorageSync(KEY);
    const old=Array.isArray(list)?list:[];
    const kept=old.filter(e=>who&&e?.who===who&&typeof e.name==='string'&&NAME.test(e.name)&&Number.isSafeInteger(e.until)&&e.until>now&&e.until<=now+WEEK+60000);
    if(kept.length!==old.length){
      old.forEach(e=>{if(e&&!kept.includes(e))drop(e.name);});
      commit(kept);
    }
    // A crash between a file write and publishing its index can leave an orphan.
    if(Array.isArray(files))for(const name of files){
      if(!writing.has(name)&&!kept.some(e=>e.name===name))drop(name);
    }
    return kept;
  }catch{return [];}
}
function clear(){
  generation++;
  pending.clear();
  try{
    const list=wx.getStorageSync(KEY);
    if(Array.isArray(list))for(const e of list)if(e)drop(e.name);
    wx.removeStorageSync(KEY);
  }catch{}
}
function suitable(r,who,id){
  if(r?.matchId!==id||r.schema!=='tracks-v1'||r.scope!=='self'||r.coordinateSystem!=='gcj02'||
    !Array.isArray(r.players)||r.players.length!==1||r.players[0]?.id!==who)return false;
  const now=Date.now(),p=r.players[0];
  if(!Number.isSafeInteger(r.endedAt)||!Number.isSafeInteger(r.expiresAt)||
    r.expiresAt<=now||r.expiresAt>r.endedAt+WEEK||r.expiresAt>now+WEEK+60000)return false;
  return Array.isArray(p.points)&&p.points.length>0&&p.points.every(q=>q&&
    Number.isFinite(q.lat)&&Math.abs(q.lat)<=90&&Number.isFinite(q.lng)&&Math.abs(q.lng)<=180&&
    Number.isSafeInteger(q.sampledAt)&&Number.isSafeInteger(q.recordedAt));
}
function io(action,name,data){
  return new Promise((resolve,reject)=>{
    const fs=wx.getFileSystemManager();
    fs[action]({filePath:path(name),encoding:'utf8',...(data===undefined?{}:{data}),success:res=>resolve(res?.data),fail:reject});
  });
}
function alive(ctx){
  return ctx.generation===generation&&ctx.who===owner();
}
async function read(ctx){
  const {id,who}=ctx;
  const file=prune().find(e=>e.id===id&&e.who===who);
  if(!file)return;
  try{
    const r=JSON.parse(await io('readFile',file.name));
    if(alive(ctx)&&file.until===r.expiresAt&&suitable(r,who,id)){
      return {...r,localRoute:true};
    }
  }catch{}
  drop(file.name);
  try{commit(prune().filter(x=>x.name!==file.name));}catch{}
}
async function save(r,ctx){
  const {who,id}=ctx;
  if(!alive(ctx)||!suitable(r,who,id))return;
  const name='walk-v1-'+Date.now().toString(36)+'-'+(++seq).toString(36)+'.json';
  writing.add(name);
  try{
    const data=JSON.stringify(r);
    // Points are numeric/ASCII. Reserve three bytes per non-ASCII code unit.
    const size=data.length+2*(data.match(/[^\x00-\x7f]/g)||[]).length;
    if(size>MAX_BYTES)return;
    await io('writeFile',name,data);
    if(!alive(ctx)||r.expiresAt<=Date.now()){drop(name);return;}
    const old=prune(),rows=[{who,id,name,size,until:r.expiresAt}];
    let total=size;
    for(const e of old){
      if(e.id===id||rows.length>=MAX_FILES||!Number.isSafeInteger(e.size)||e.size<1||e.size+total>MAX_BYTES)continue;
      rows.push(e);total+=e.size;
    }
    commit(rows);
    for(const e of old)if(!rows.includes(e))drop(e.name);
    return true;
  }catch{drop(name);}
  finally{writing.delete(name);}
}
async function fetchMine(ctx,fetch){
  const hit=await read(ctx);
  if(!alive(ctx))throw Object.assign(Error('登录状态已变化，请重新进入'),{code:'STALE_SESSION'});
  if(hit)return hit;
  const data=await fetch();
  const cached=await save(data,ctx);
  if(!alive(ctx))throw Object.assign(Error('登录状态已变化，请重新进入'),{code:'STALE_SESSION'});
  return cached?{...data,localRoute:true}:data;
}
function load(id,scope,fetch){
  const who=owner();
  if(scope!=='self'||!who||!id||typeof wx.getFileSystemManager!=='function'||!wx.env?.USER_DATA_PATH)return fetch();
  const key=JSON.stringify([who,id]);
  if(pending.has(key))return pending.get(key);
  const job=fetchMine({id,who,generation},fetch).finally(()=>{if(pending.get(key)===job)pending.delete(key);});
  pending.set(key,job);
  return job;
}
module.exports={load,clear,prune};
