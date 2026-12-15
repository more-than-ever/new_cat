'use strict';
// Volatile, bounded counters. No arbitrary strings or stable identifiers in output.
const crypto=require('node:crypto');
const reasons=new Set(['LOCATION_REQUIRED','INVALID_CONFIG','INVALID_BOUNDARY','INVALID_VENUE','INVALID_LOCATION','STALE_LOCATION','LOCATION_JUMP','OUTSIDE_VENUE',
  'CAPTURE_POSITION_STALE','CAPTURE_DISTANCE','INVALID_TOKEN','ALREADY_CAPTURED','NOT_CHASING']);
function createMetrics({now=Date.now,emit=console.log}={}){
  const key=crypto.randomBytes(32), windows=new Map(), connections=new Map();
  const tag=id=>crypto.createHmac('sha256',key).update(id).digest('hex').slice(0,16);
  function bucket(id){
    if(typeof id!=='string'||!id) return null;
    const name=tag(id);
    if(!windows.has(name)){
      if(windows.size>=1024) return null;
      windows.set(name,{room:name,locations:0,creates:0,ready:0,rejected:{},scans:0,scanMs:0,maxScanMs:0,
        connects:0,reconnects:0,frames:0,bytes:0});
    }
    return windows.get(name);
  }
  function flush(){
    for(const data of windows.values()){
      // Keep quiet windows out of the logs. Alerting can consume the aggregates.
      const failed=Object.values(data.rejected).reduce((a,b)=>a+b,0);
      const attempts=data.locations+data.creates+data.ready+data.scans;
      if(data.reconnects||data.maxScanMs>1000||failed||data.bytes>26250000)
        emit(JSON.stringify({event:'field_window',...data,attempts,failed,
          elevated:failed>=3 && failed>=attempts*.1 || data.reconnects>=5 || data.bytes>26250000}));
    }
    windows.clear();
    for(const [id,at] of connections) if(now()-at>300000) connections.delete(id);
  }
  return {
    connected(room,actor){
      const w=bucket(room);if(!w)return;
      const k=tag(room+'/'+actor);
      w.connects++;
      if(now()-connections.get(k)<=300000) w.reconnects++;
      if(connections.size>=4096) connections.delete(connections.keys().next().value);
      connections.set(k,now());
    },
    outgoing(room,bytes){
      const w=bucket(room);if(w){ w.frames++;w.bytes+=bytes; }
    },
    async measure(room,kind,fn){
      const start=now();let error;
      try{
        const result=await fn();
        if(result?.accepted===false) error=result.warning||'OTHER';
        return result;
      }catch(e){error=e?.code||e?.message||'OTHER';throw e;}
      finally{
        const w=bucket(room);
        if(w){
          if(kind==='capture'){
            const elapsed=Math.max(0,now()-start);
            w.scans++;w.scanMs+=elapsed;w.maxScanMs=Math.max(w.maxScanMs,elapsed);
          }else if(kind==='ready')w.ready++;
          else if(kind==='create')w.creates++;
          else w.locations++;
          if(error){
            const reason=reasons.has(error)?error:'OTHER';
            w.rejected[reason]=(w.rejected[reason]||0)+1;
          }
        }
      }
    },
    flush
  };
}
module.exports={createMetrics};
