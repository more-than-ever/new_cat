// Cache a private copy per connection. A gap invalidates this connection;
// the normal HTTP recovery and a new socket supply fresh authorized snapshots.
const copy=x=>JSON.parse(JSON.stringify(x));
function apply(target,set,unset){
  for(const k of unset) delete target[k];
  for(const k of Object.keys(set)){
    if(k==='__proto__'||k==='constructor'||k==='prototype') throw Error('INVALID_FIELD');
    target[k]=set[k];
  }
}
function decoder(){
  let state=null,seq=0;
  return frame=>{
    if(frame.type==='SNAPSHOT'){
      if(frame.seq===undefined && !state) return frame.payload; // pre-delta server
      if(!Number.isSafeInteger(frame.seq)||frame.seq<=seq||!frame.payload) throw Error('BAD_BASELINE');
      seq=frame.seq;
      state=copy(frame.payload);
      return frame.payload;
    }
    if(frame.type!=='ROOM_DELTA') return null;
    if(!state||frame.base!==seq||frame.seq!==seq+1) throw Error('BASELINE_MISSING');
    const next={...state};
    apply(next,frame.set,frame.unset);
    for(const [name,updates] of Object.entries(frame.rows)){
      if(!['roster','visiblePositions','allPositions'].includes(name)||!Array.isArray(next[name])) throw Error('BAD_LIST');
      next[name]=next[name].slice();
      for(const [index,set,unset] of updates){
        const old=next[name][index];
        if(!Number.isInteger(index)||!old) throw Error('BAD_ROW');
        const row={...old};
        apply(row,set,unset);
        if(!old.id||old.id!==row.id) throw Error('BAD_ID');
        next[name][index]=row;
      }
    }
    if(next.roomId!==state.roomId||next.viewerId!==state.viewerId||next.version<state.version||next.serverTime<state.serverTime) throw Error('BAD_SCOPE');
    seq=frame.seq;
    state=next;
    return copy(next);
  };
}
module.exports={decoder};
