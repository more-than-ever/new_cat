// Seed approvals before tests that isolate admission races, rollbacks or throttling.
// The complete public apply/approve/join flow is exercised in referee-console.test.js.
const {randomUUID} = require('node:crypto');
module.exports = async function grant(service,roomId,actors) {
  await service.store.tx(async db => {
    const room = await service.store.room(roomId,db,true);
    const s=room.state;
    if (!['HIDING','CHASING','PAUSED'].includes(s.match?.phase)) throw Error('fixture needs a live round');
    s.friendRequests = [...(s.friendRequests || []),...actors.map((actor,i)=>({
      id:randomUUID(),actor,nickname:'late'+i,status:'approved',round:s.friendRound,until:service.now()+300000
    }))];
    await service.store.save(db,room);
  });
};
