'use strict';
const crypto = require('node:crypto');
const {hash, isUuid} = require('./store');
const {checkInvite} = require('./room-numbers');
const {visionFor} = require('./rules');
const {rangeSight} = require('./visibility');

const DELAY = 30000, HOUR = 3600000;
const fail = code => { throw new Error(code); };
const live = m => m && !['FINISHED','CANCELLED'].includes(m.phase);
const round = s => (s.friendRound || 0) + (live(s.match) ? 0 : 1);
const member = (room, id) => room.state.members.some(p => p.id === id);

function validRoom(room, link, now) {
  if (!room || link.kind !== 'room' || room.id !== link.target_id ||
      now >= link.expires_at || link.round_no !== round(room.state)) fail('SHARE_EXPIRED');
}
function requests(room, now) {
  return (room.state.friendRequests || []).filter(r =>
    r.until > now && r.round === round(room.state) && !member(room,r.actor));
}
function pending(room, now) {
  return requests(room, now).filter(r => r.status === 'pending').map(({id,nickname}) => ({id,nickname}));
}
// Check the actual phase under the same row lock as admission. A card opened in
// the lobby isn't a pass for a later live match. Existing members skip this gate.
function admission(room, actor, link, nickname, now) {
  if (link) validRoom(room,link,now);
  if (!live(room.state.match)) return nickname;
  if (room.state.rules.allowLateJoin === false) fail('LATE_JOIN_DISABLED');
  const list = requests(room,now);
  const request = list.find(r => r.actor === actor);
  if (request?.status !== 'approved') fail('APPROVAL_REQUIRED');
  room.state.friendRequests = list.filter(r => r !== request);
  return request.nickname;
}

async function report(store, matchId, actor) {
  if (!isUuid(matchId)) fail('RESULT_UNAVAILABLE');
  const result = (await store.query('SELECT result FROM match_results WHERE match_id=$1',[matchId])).rows[0]?.result;
  const player = result?.participants.find(p => p.id === actor);
  if (!player) fail('RESULT_UNAVAILABLE');
  return {
    nickname:player.nickname, role:player.role, status:player.status, points:player.personalPoints ?? null,
    outcome:result.outcome, captured:result.captured, target:result.target, endedAt:result.endedAt,
    seconds:Math.max(0, Math.floor((result.endedAt - result.startedAt) / 1000))
  };
}

// Whitelist a fresh player perspective. Never queue roster, controller view, QR codes or raw room state.
function frameFor(service, room, me, now) {
  const m = room.state.match;
  const positions = new Map();
  for (const p of m.participants) {
    if (p.status !== 'active') continue;
    const fix = service.fresh(p.id, room.id, room.state.venueRevision || 0);
    if (fix) positions.set(p.id,fix);
  }
  if (!positions.has(me.id)) return null;
  const vision = m.vision || visionFor(m.rulesVersion);
  const enemies = new Set(vision ? rangeSight(m,me,positions,now,vision).exact.map(p => p.id) : []);
  const players = [];
  for (const p of m.participants) {
    const fix = positions.get(p.id);
    if (fix && (p.role === me.role || enemies.has(p.id))) {
      players.push({lat:fix.lat,lng:fix.lng,role:p.role,self:p.id === me.id});
    }
  }
  return {role:me.role, phase:m.phase, captured:m.captured, target:m.target, players};
}

// Per-process, bounded by active perspectives, no persistent GPS. Restart or eviction re-buffers.
function delayedView(service, store) {
  const streams = new Map();
  return async (room, source, viewer) => {
    const m = room.state.match, now = service.now();
    const me = m?.participants.find(p => p.id === source);
    const idle = {watch:'waiting'};
    if (source === viewer) return {watch:'noSource'};
    if (!live(m) || !member(room,source) || service.isReferee(room.state,source) ||
        !['cat','mouse'].includes(me?.role) || m.participants.some(p => p.id === viewer)) return idle;
    if (me.status !== 'active' || !['HIDING','CHASING'].includes(m.phase)) return idle;
    // Opening another friend's link must not grant both teams' perspectives.
    const findSide = async () => (await store.query(
      'SELECT side FROM friend_views WHERE match_id=$1 AND viewer_id=$2',[m.id,viewer])).rows[0]?.side;
    let side = await findSide();
    if (!side) {
      await store.query('INSERT INTO friend_views VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [m.id,viewer,me.role,now + 24*HOUR]);
      side = await findSide();
    }
    if (side !== me.role) return {watch:'locked'};
    const key = [m.id,source,me.role].join(':');
    const t = service.now();
    for (const [id, entries] of streams) {
      if (entries[entries.length-1].at < t - DELAY - 10000) streams.delete(id);
    }
    const frames = (streams.get(key) || []).filter(f => t - f.at <= DELAY + 10000 && f.at <= t);
    if (!frames.length || t - frames[frames.length-1].at >= 1800) {
      frames.push({at:t,frame:frameFor(service,room,me,t)});
    }
    streams.set(key, frames);
    if (streams.size > 256) streams.delete(streams.keys().next().value);
    const latest = frames.filter(f => t - f.at >= DELAY).pop();
    if (!latest) return {watch:'buffering',waitSeconds:Math.ceil((DELAY - t + frames[0].at)/1000)};
    if (!latest.frame) return idle;
    return {watch:'watching',ageSeconds:Math.floor((t-latest.at)/1000),frame:latest.frame};
  };
}

function register({app,route,auth,rateLimit,service,store}) {
  const watch = delayedView(service,store);
  function post(path, cap, fn) {
    app.post('/api/v2/'+path,route(async req => {
      const actor = await auth(req);
      rateLimit(path+':'+actor,cap,60000);
      return fn(actor,req.body || {},req.params);
    }));
  }
  async function lookup(token) {
    if (typeof token !== 'string' || !/^[0-9a-f]{48}$/.test(token)) fail('SHARE_EXPIRED');
    const link = (await store.query('SELECT * FROM friend_shares WHERE token_hash=$1',[hash(token)])).rows[0];
    if (!link || link.expires_at <= service.now()) fail('SHARE_EXPIRED');
    return link;
  }
  post('shares',20,async (actor,body) => {
    let target, epoch = 0, ttl = 6*HOUR;
    if (body.kind === 'result') {
      await report(store,body.matchId,actor);
      target = body.matchId;
      ttl = 7*24*HOUR;
    } else if (body.kind === 'room') {
      const room = await store.room(body.room);
      checkInvite(room,body.roomRef);
      if (!room?.code || (isUuid(body.room) && !member(room,actor))) fail('ROOM_NOT_FOUND');
      target = room.id;
      epoch = round(room.state);
    } else fail('INVALID_SHARE');
    const token = crypto.randomBytes(24).toString('hex');
    await store.query('INSERT INTO friend_shares VALUES ($1,$2,$3,$4,$5,$6)',
      [hash(token),body.kind,target,actor,epoch,service.now()+ttl]);
    return {token};
  });

  post('shares/view',80,async (actor,{token}) => {
    const link = await lookup(token);
    if (link.kind === 'result') return {kind:'result',report:await report(store,link.target_id,link.actor_id)};
    const room = await store.room(link.target_id);
    validRoom(room, link, service.now());
    if (member(room,actor)) return {kind:'room',status:'member',roomId:room.id};
    if (!live(room.state.match)) return {kind:'room',status:'lobby'};
    const r = requests(room,service.now()).find(r => r.actor === actor);
    const status = room.state.rules.allowLateJoin === false ? 'closed' : r?.status || 'open';
    return {kind:'room',status,delaySeconds:30,...await watch(room,link.actor_id,actor)};
  });

  post('shares/apply',8,async (actor,{token,nickname}) => {
    const link = await lookup(token);
    if (link.kind !== 'room') fail('INVALID_SHARE');
    const name = require('./service').playerName(nickname,actor);
    const changed = await store.tx(async db => {
      const room = await store.room(link.target_id,db,true);
      const now = service.now();
      validRoom(room,link,now);
      if (member(room,actor)) return;
      if (!live(room.state.match)) fail('LOBBY_OPEN');
      if (room.state.rules.allowLateJoin === false) fail('LATE_JOIN_DISABLED');
      const list = requests(room,now);
      const old = list.find(r => r.actor === actor);
      if (old) return;
      if (list.length >= 100) fail('JOIN_BUSY');
      list.push({id:crypto.randomUUID(),actor,nickname:name,round:link.round_no,
        until:Math.min(Number(link.expires_at),now+300000),status:'pending'});
      room.state.friendRequests = list;
      room.state.version++;
      await store.save(db,room);
      return {roomId:room.id,ownerId:room.owner_id};
    });
    if (changed) service.updates.emit('room',changed);
    return {ok:true};
  });

  post('rooms/:id/friend-requests',100,async (actor,body,{id}) => service.mutate(id,actor,room => {
    if (actor !== room.owner_id) fail('OWNER_ONLY');
    if (typeof body.approve !== 'boolean') fail('INVALID_DECISION');
    const list = requests(room,service.now());
    const r = list.find(r => r.id === body.id && r.status === 'pending');
    if (!r) fail('REQUEST_EXPIRED');
    r.status = body.approve ? 'approved' : 'rejected';
    room.state.friendRequests = list;
    room.state.version++;
    return {ok:true};
  }));

  post('shares/join',12,async (actor,{token,nickname}) => {
    const link = await lookup(token);
    if (link.kind !== 'room') fail('INVALID_SHARE');
    return service.join(link.target_id,actor,nickname,link);
  });
}

module.exports = {register, pending, admission};
