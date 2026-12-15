'use strict';
// One encoder per authenticated socket. Only service.view output enters this module.
const lists = new Set(['roster', 'visiblePositions', 'allPositions']);
function scope(s) {
  const m=s.match;
  return JSON.stringify([s.roomId,s.viewerId,s.owner,s.isReferee,s.godView,s.hostMode,
    s.organizerRole,m?.id,m?.myRole,m?.myStatus,m?.phase,m?.capturedSpectate]);
}

function changes(before, after, rows) {
  const set={}, unset=[];
  for (const key of Object.keys(before)) if (!Object.hasOwn(after,key)) unset.push(key);
  for (const [key,value] of Object.entries(after)) {
    const old=before[key];
    if (old===value || JSON.stringify(old)===JSON.stringify(value)) continue;
    // Never reuse a row across an identity change, removal or reorder.
    if (rows && lists.has(key) && Array.isArray(value) && Array.isArray(old) &&
        value.length===old.length && value.every((p,i)=>p.id && p.id===old[i].id)) {
      const updates=[];
      value.forEach((p,i)=>{
        const [fields,removed]=changes(old[i],p);
        if (removed.length || Object.keys(fields).length) updates.push([i,fields,removed]);
      });
      if (JSON.stringify(updates).length < JSON.stringify(value).length) {
        rows[key]=updates;
        continue;
      }
    }
    set[key]=value;
  }
  return [set,unset];
}

function encoder(refreshMs=30000) {
  let previous, seq=0, fullAt=0;
  return view=>{
    if (previous && (view.version<previous.version || view.serverTime<previous.serverTime)) return null;
    // Detach mutable match arrays and use the exact JSON semantics of a full snapshot.
    const full=JSON.stringify({type:'SNAPSHOT',seq:seq+1,payload:view});
    const next=JSON.parse(full).payload;
    let wire=full;
    if (previous && scope(previous)===scope(next) && next.serverTime-fullAt<refreshMs) {
      const rows={};
      const [set,unset]=changes(previous,next,rows);
      const patch=JSON.stringify({type:'ROOM_DELTA',base:seq,seq:seq+1,set,unset,rows});
      if (patch.length<full.length) wire=patch;
    }
    if (wire===full) fullAt=next.serverTime;
    previous=next;
    seq++;
    return wire;
  };
}
module.exports={encoder};
