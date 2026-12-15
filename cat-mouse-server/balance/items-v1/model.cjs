'use strict';

// Offline grid model. LIVE is the public supply mode. Explicit legacy arms
// compare hypothetical equipment or budgets, never remote intelligence.
const { nextRoundRules, preset, targetFor } = require('../../v2/rules');
const { awardCapture } = require('../../v2/organizer/activity');
const rule = nextRoundRules(preset(8));
const STEP = 2;
const HIDE = rule.hidingMs / 1000;
const CHASE = rule.chasingMs / 1000;
const PRICES = [0, 2, 3, 4];
const ITEMS = {
  eagle:  { role: 'cat',   range: [0, 350, 395, 435], duration: [0, 24, 24, 24] },
  quiet:  { role: 'cat',   duration: [0, 12, 20, 26] },
  cloak:  { role: 'mouse', duration: [0, 16, 26, 34] },
  listen: { role: 'mouse', range: [0, 245, 285, 320], duration: [0, 24, 24, 24] },
  gold:   { role: 'mouse', duration: [0, 8, 14, 20] },
};
const STANDARD = { cats: 2, mice: 6, nodes: 7, spacing: 50, bridges: false, pace: 'mixed',
  attention: 0.78, useChance: 0.9, scan: 4, error: 6, drop: 0 };
const FIXED = { economy: 'fixed', kit: 'mixed', order: 'mixed' };
const NO_ITEMS = { ...FIXED, economy: 'off' };
const LIVE = { economy:'upfront', kit:'quiet+cloak', order:'mixed', zones:'rotating' };
const PACES = [1.4, 2, 2.7];
const ORDERS = [[1, 1, 1], [2, 2], [3, 1]];

// Independent counter-based noise avoids RNG drift when a purchase changes the route.
function noise(seed, t, id, channel) {
  let x = (seed ^ Math.imul(t + 301, 0x9e3779b1) ^ Math.imul(id + 17, 0x85ebca77)
    ^ Math.imul(channel + 13, 0xc2b2ae3d)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}
const square = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const fresh = (p, t) => p.fix && t - p.fix.t <= 5;
const active = (p, name, t) => p.item === name && p.from <= t && p.until > t;
const grids = new Map();
function grid(n, spacing, bridges) {
  const key = [n, spacing, bridges].join('-');
  if (grids.has(key)) return grids.get(key);
  const nodes = Array.from({ length: n * n }, (_, i) =>
    ({ x: (i % n) * spacing, y: Math.floor(i / n) * spacing, links: [] }));
  function link(a, b) { nodes[a].links.push(b); nodes[b].links.push(a); }
  for (let i = 0; i < nodes.length; i++) {
    const col = i % n, row = Math.floor(i / n);
    const crossing = col === Math.floor(n / 2);
    if (col < n - 1 && (!bridges || !crossing || row === 1 || row === n - 2)) link(i, i + 1);
    if (row < n - 1) link(i, i + n);
  }
  const steps = nodes.map((_, start) => {
    const depth = new Int16Array(nodes.length).fill(-1);
    const queue = [start]; depth[start] = 0;
    for (let i = 0; i < queue.length; i++) {
      for (const next of nodes[queue[i]].links) {
        if (depth[next] !== -1) continue;
        depth[next] = depth[queue[i]] + 1; queue.push(next);
      }
    }
    return depth;
  });
  const nearestAxis = value => Math.max(0, Math.min(n - 1, Math.round(value / spacing)));
  const map = { nodes, steps, spacing, center: Math.floor(nodes.length / 2),
    nearest: p => nearestAxis(p.y) * n + nearestAxis(p.x) };
  grids.set(key, map);
  return map;
}

function shuffled(values, seed, channel) {
  return values.map((v, i) => [noise(seed, 0, i, channel), v])
    .sort((a, b) => a[0] - b[0]).map(pair => pair[1]);
}
function guardIndex(players, seed, assignment) {
  const eligible = players.filter(p => p.role === 'mouse' && (assignment === 'random' ||
    p.band === (assignment === 'slow' ? 0 : 2)));
  if (!eligible.length) throw Error('No eligible guard seat');
  return eligible[Math.floor(noise(seed,0,0,72) * eligible.length)].id;
}
function makePlayers(seed, scene, config, map) {
  const players = [];
  const draw = scene.pace === 'draw' ? shuffled([0,0,0,1,1,2,2,2],seed,71) : null;
  if (draw && scene.cats + scene.mice !== draw.length) throw Error('Draw cohort is an eight-person scenario');
  for (const role of ['cat', 'mouse']) {
    const size = role === 'cat' ? scene.cats : scene.mice;
    let bands = Array.from({ length: size }, (_, i) => i % 3);
    if (size === 2) bands = [0, 2];
    if (scene.pace === 'equal') bands.fill(1);
    if (role === 'cat' && scene.pace === 'fastCats') bands.fill(2);
    if (role === 'cat' && scene.pace === 'slowCats') bands.fill(0);
    bands = shuffled(bands, seed, role === 'cat' ? 1 : 2);
    const options = role === 'cat' ? ['quiet', 'eagle'] : ['cloak', 'listen'];
    const kit = shuffled(bands.map((_, i) => options[i % 2]), seed, role === 'cat' ? 3 : 4);
    for (let i = 0; i < size; i++) {
      const id = players.length, band = draw ? draw[id] : bands[i];
      let item = kit[i];
      if (config.kit !== 'mixed') {
        const allowed = config.kit.split('+').filter(k => ITEMS[k]?.role === role);
        item = allowed.length ? allowed[i % allowed.length] : null;
      }
      const order = config.order === 'mixed' ? Math.floor(noise(seed, 0, id, 5) * 3) : config.order;
      const start = map.nodes[map.center];
      players.push({ id, role, band, speed: PACES[band] * (0.90 + 0.20 * noise(seed, 0, id, 6)),
        item, plan: ORDERS[order], used: 0, earned: config.economy === 'off' ? 0 : config.economy === 'upfront' ? 6 : 4,
        spent: 0, level: 0, from: Infinity, until: -Infinity, readyAt: 0, meters: 0, catches: 0, caughtAt: null,
        protectedContact: false,
        lock: null, contacts:0, score:0, fix: null, memory: new Map(), x: start.x, y: start.y, node: map.center,
        next: map.center, previous: -1, roam: -1, roamBucket: -1 });
    }
  }
  if (config.guard) players[guardIndex(players,seed,config.guard)].item = 'gold';
  return players;
}

function creditLimit(economy, t, meters) {
  if (economy === 'off') return 0;
  if (economy === 'upfront') return 6;
  const units = economy === 'distance' ? meters / 250 : Math.max(0, t) / 120;
  return 4 + Math.min(2, Math.floor(units));
}
function buy(p, t, level) {
  if (ITEMS[p.item]?.role !== p.role || !Number.isInteger(level) || level < 1 || level > 3 || p.lock ||
      p.caughtAt !== null || t < 0 || t >= CHASE || t < p.readyAt ||
      p.used >= 3 || p.earned - p.spent < PRICES[level]) return false;
  if (p.item === 'gold' && (p.used || t + 4 + ITEMS.gold.duration[level] > CHASE - 30)) return false;
  if(p.supplyRound&&!p.supplyRound.spend(p,level,t))return false;
  p.spent += PRICES[level]; p.used++; p.level = level;
  p.from = t + (p.item === 'gold' ? 4 : 0);
  p.until = p.from + ITEMS[p.item].duration[level];
  p.readyAt = p.until + 45;
  return true;
}
function updateFix(p, seed, t, scene) {
  if ((t + 2 * ((p.seat??p.id) % 2)) % 4 !== 0 && p.fix) return;
  if (noise(seed, t, p.seat??p.id, 10) < scene.drop) return;
  const angle = 2 * Math.PI * noise(seed, t, p.seat??p.id, 11);
  const r = scene.error * Math.sqrt(noise(seed, t, p.seat??p.id, 12));
  p.fix = { id: p.id, x: p.x + r * Math.cos(angle), y: p.y + r * Math.sin(angle), t };
}
function emptyEffects() { return { eagle: 0, quiet: 0, cloak: 0, listen: 0 }; }
// The current game never sends out-of-range circles. Only a fresh observer
// within the viewer's allowed team can supply an exact position.
function teamSignals(cats, mice, seed, t, effects, vision=rule.vision) {
  const views = { cat: [], mouse: [] };
  for (const [watch, targets, viewer] of [[cats, mice, 'cat'], [mice, cats, 'mouse']]) {
    if (viewer === 'cat' && t < 0) continue;
    const catView = viewer === 'cat', base = catView ? vision.catM : vision.mouseM;
    const share=(catView?vision.catTeamShare:vision.mouseTeamShare)??vision.teamShare;
    if(!share)for(const p of watch)(views.individual??={})[p.id]=[];
    const extend = catView ? 'eagle' : 'listen', mask = catView ? 'cloak' : 'quiet';
    for (const target of targets) {
      if (!fresh(target, t)) continue;
      let exact = false, baseExact = false;
      const hidden=active(target,mask,t);
      for (const p of watch) {
        if (!fresh(p, t)) continue;
        const d2 = square(p.fix, target.fix);
        const range = active(p, extend, t) ? ITEMS[extend].range[p.level] : base;
        if (d2 <= base * base) baseExact = true;
        if (d2 <= range * range) {
          exact = true;
          if(!share&&!hidden)views.individual[p.id].push(target.fix);
        }
      }
      if (hidden) {
        if (exact) effects[mask] += STEP;
      } else if (exact) {
        if (!baseExact) effects[extend] += STEP;
        if(share)views[viewer].push(target.fix);
      }
    }
  }
  return views;
}
function sameLane(a, b) { return Math.abs(a.x - b.x) < 0.01 || Math.abs(a.y - b.y) < 0.01; }
function personalView(p, enemies, shared, t) {
  // Nearby people are visible to the eye in the same lane even when digitally masked.
  if (p.role === 'cat' && t < 0) return shared;
  const current = shared.slice();
  for (const e of enemies) {
    if (sameLane(p, e) && square(p, e) <= 18 ** 2) current.push({ id: e.id, x: e.x, y: e.y });
  }
  for (const v of current) p.memory.set(v.id, { x: v.x, y: v.y, seen: t, remembered: true });
  for (const [id, v] of p.memory) {
    if (t - v.seen > 12) p.memory.delete(id);
    else if (v.seen < t) current.push(v);
  }
  return current;
}
function chooseUse(p, view, t, seed, scene) {
  if (!p.item || p.lock || t < p.readyAt || p.used >= p.plan.length ||
      p.earned - p.spent < PRICES[p.plan[p.used]]) return;
  // Each player checks at a 10 s cadence with an independent phase.
  const useChance = p.band === 0 ? (scene.slowUse ?? scene.useChance) : scene.useChance;
  if ((t / STEP + (p.seat??p.id)) % 5 !== 0 || noise(seed, t, p.seat??p.id, 17) >= useChance) return;
  const near = radius => view.some(v => !v.remembered && square(p, v) <= radius * radius);
  const trigger = p.item === 'gold' ? near(32) : p.item === 'quiet' ? near(150) : p.item === 'cloak' ? near(120)
    : p.item === 'eagle' ? !near(160) : !near(140);
  if (trigger) buy(p, t, p.plan[p.used]);
}

function chooseRoad(p, view, allies, map, seed, t, attention) {
  const links = map.nodes[p.node].links;
  const roamBucket = Math.floor((t + HIDE) / 54);
  if (roamBucket !== p.roamBucket || p.roam === p.node) {
    p.roam = Math.floor(noise(seed, t, p.seat??p.id, 20) * map.nodes.length);
    p.roamBucket = roamBucket;
  }
  let goal = p.roam, target = null;
  const reading = noise(seed, t, p.seat??p.id, 21) < attention;
  if (p.role === 'cat' && reading) {
    let lowest = Infinity;
    for (const v of view) {
      const ownDist = Math.sqrt(square(p, v));
      const covered = allies.some(a => a !== p && fresh(a, t) && square(a.fix, v) < (Math.max(0, ownDist - 10)) ** 2);
      const score = ownDist + (v.remembered ? 12 : 0) + (covered ? 55 : 0);
      if (score < lowest) { lowest = score; target = v; }
    }
    if (target) goal = map.nearest(target);
  }
  const threats = p.role === 'mouse' && reading ? view : [];
  const close = threats.some(v => square(p, v) <= 125 ** 2);
  let best = links[0], top = -Infinity;
  for (const node of links) {
    const pt = map.nodes[node];
    const progress = (map.steps[p.node][goal] - map.steps[node][goal]) * map.spacing;
    let score = progress;
    if (target) score += 0.65 * (Math.sqrt(square(p, target)) - Math.sqrt(square(pt, target)));
    if (threats.length) {
      let nearest = Infinity;
      for (const v of threats) nearest = Math.min(nearest, square(v, pt));
      score = close ? 0.28 * progress + Math.sqrt(nearest) : 0.65 * progress + 0.65 * Math.sqrt(nearest);
    }
    if (node === p.previous) score -= 0.30 * map.spacing;
    score += noise(seed, t, p.seat??p.id, 30 + node) * map.spacing * 0.48;
    if (score > top) { top = score; best = node; }
  }
  return best;
}
function advance(p, view, allies, map, scene, seed, t) {
  if (p.lock || (p.role === 'cat' && t < 0)) return;
  const goal=p.supplyRound?.destination(p,view,t);
  if(goal==='stay')return;
  if(goal!==undefined && (goal===p.node&&p.node===p.next || Math.hypot(p.x-map.nodes[goal].x,p.y-map.nodes[goal].y)<=p.supplyRound.stopDistance))return;
  let distance = p.speed * STEP;
  while (distance > 1e-8) {
    if (p.node === p.next) {
      if(goal===p.node)return;
      p.next=goal===undefined ? chooseRoad(p,view,allies,map,seed,t,scene.attention)
        : map.nodes[p.node].links.find(n=>map.steps[n][goal]<map.steps[p.node][goal]);
    }
    const dest = map.nodes[p.next], dx = dest.x - p.x, dy = dest.y - p.y;
    const left = Math.abs(dx) + Math.abs(dy), move = Math.min(distance, left);
    p.x += Math.sign(dx) * move; p.y += Math.sign(dy) * move;
    if (t >= 0) p.meters += move;
    distance -= move;
    if (move >= left) { p.x = dest.x; p.y = dest.y; p.previous = p.node; p.node = p.next; }
  }
}
function resolveLocks(cats, t, targetRemaining, match={}) {
  let captured = 0;
  for (const cat of cats) {
    const lock = cat.lock;
    if (!lock || t < lock.end || t >= CHASE) continue;
    const mouse = lock.mouse;
    // Scanning uses the 20 s capture window, independently of 5 s visibility.
    if (t<lock.expiresAt && cat.fix && mouse.fix && t-cat.fix.t<=20 && t-mouse.fix.t<=20
        && square(cat.fix, mouse.fix) <= (50+1e-7) ** 2) {
      cat.score+=awardCapture(match);
      cat.catches++; mouse.caughtAt = t; captured++;
    }
    cat.lock = null; mouse.lock = null;
    if (captured >= targetRemaining) break;
  }
  return captured;
}
function startLocks(cats, mice, t, scan) {
  if (t < 0 || t >= CHASE) return;
  const pairs = [];
  for (const cat of cats) for (const mouse of mice) {
    if (cat.lock || mouse.lock || mouse.caughtAt !== null) continue;
    const d = square(cat, mouse);
    if (d > 6 ** 2 || !sameLane(cat, mouse)) continue;
    if (active(mouse, 'gold', t)) { mouse.protectedContact = true; continue; }
    pairs.push({ cat, mouse, d });
  }
  pairs.sort((a, b) => a.d - b.d);
  for (const { cat, mouse } of pairs) {
    if (cat.lock || mouse.lock) continue;
    cat.contacts++; mouse.contacts++;
    const lock = { mouse, end:t+scan, expiresAt:t+rule.tokenMs/1000 }; cat.lock = lock; mouse.lock = lock;
  }
}
// reinforce-v2 counts a new arrival immediately for the target, but that
// player cannot see, earn, move or be scanned until their first valid fix.
function reinforcement(scene,cats,mice,target) {
  const role=cats<Math.round((cats+mice+1)*scene.cats/(scene.cats+scene.mice))?'cat':'mouse';
  const ratio=scene.target&&scene.target!==targetFor(scene.mice)?scene.target/scene.mice:.6;
  const next=mice+Number(role==='mouse');
  return {role,target:Math.min(next,Math.max(target,Math.ceil(next*ratio-1e-9)))};
}
function simulate(seed, scenario = {}, variant = LIVE) {
  const scene = { ...STANDARD, seeking:.55, ...scenario }, config = { ...FIXED, ...variant };
  const map = grid(scene.nodes, scene.spacing, scene.bridges);
  const players = makePlayers(seed, scene, config, map);
  if(scene.seats){
    if(scene.seats.length!==players.length || new Set(scene.seats).size!==players.length ||
       scene.seats.some(i=>!Number.isInteger(i)||!players[i]))throw Error('Invalid crossover seats');
    const profiles=players.map(({band,speed,plan})=>({band,speed,plan}));
    for(const p of players)Object.assign(p,profiles[scene.seats[p.id]],{seat:scene.seats[p.id]});
  }
  const effects=emptyEffects(),match={capturePoints:scene.capturePoints??1,score:{cat:0,mouse:0}};
  let target=scene.target??targetFor(scene.mice);
  const arrivals=[];
  let nc=scene.cats,nm=scene.mice,plannedTarget=target;
  for(const at of scene.lateJoins||[]){
    if(!Number.isInteger(at)||at<0||at>=CHASE||at%STEP||at<(arrivals.at(-1)?.at??0)||players.length>=60)
      throw Error('Invalid arrival schedule');
    const assigned=reinforcement(scene,nc,nm,plannedTarget),role=assigned.role;
    if(role==='cat')nc++;else nm++;
    plannedTarget=assigned.target;
    const id=players.length;
    const template=players.find(p=>p.role===role);
    const entrant={...template,id,seat:id,joinAt:at,enteredAt:null,band:1,
      speed:PACES[1]*(.90+.20*noise(seed,0,id,6)),memory:new Map()};
    players.push(entrant);arrivals.push({at,id,...assigned});
  }
  const vision={...rule.vision,...scene.vision};
  const supplyRound=config.zones?require('./supply-trial.cjs').create(players,map,{...scene,vision},config,seed,noise,CHASE):null;
  let captures=0,end=CHASE,first=null,firstContact=null;
  for(let t=-HIDE;t<CHASE;t+=STEP){
    for(const arrival of arrivals)if(arrival.at===t)target=arrival.target;
    for(const p of players){
      if(p.caughtAt!==null||t<(p.joinAt??-HIDE))continue;
      updateFix(p,seed,t,scene);
      if(p.enteredAt===null&&p.fix)p.enteredAt=t;
    }
    const playing=players.filter(p=>p.enteredAt!==null && p.caughtAt===null);
    const cats=playing.filter(p=>p.role==='cat'),mice=playing.filter(p=>p.role==='mouse');
    const n=resolveLocks(cats,t,target-captures,match);
    captures+=n;
    if(n&&first===null)first=t;
    if(captures>=target){end=t;break;}
    const live=mice.filter(p=>p.caughtAt===null);
    if(n)for(const cat of cats)for(const mouse of mice)if(mouse.caughtAt===t)cat.memory.delete(mouse.id);
    if(t>=0&&supplyRound)supplyRound.sample(t);
    startLocks(cats,live,t,scene.scan);
    if(firstContact===null && cats.some(p=>p.lock))firstContact=t;
    const team=teamSignals(cats,live,seed,t,effects,vision);
    const views=[];
    for(const p of playing)if(p.caughtAt===null)views[p.id]=personalView(p,
      p.role==='cat'?live:cats,team.individual?.[p.id]??team[p.role],t);
    for(const p of playing){
      if(p.caughtAt!==null)continue;
      if(t>=0&&config.economy!=='off'){
        p.earned=creditLimit(config.economy,t,p.meters);
        chooseUse(p,views[p.id],t,seed,scene);
      }
    }
    for(const p of playing)if(p.caughtAt===null)advance(p,views[p.id],
      p.role==='cat'?cats:live,map,scene,seed,t);
  }
  return {win:Number(captures>=target),end,captures,target,first,firstContact,effects,score:match.score,
    arrivals:arrivals.filter(r=>r.at<=end).map(r=>({...r,enteredAt:players[r.id].enteredAt})),
    goldContacts:players.filter(p=>p.protectedContact).length,
    players:players.filter(p=>p.enteredAt!==null).map(p=>({id:p.id,seat:p.seat??p.id,role:p.role,band:p.band,item:p.item,earned:p.earned,
      ...(supplyRound?{awards:p.awards}:{}),spent:p.spent,uses:p.used,tiers:p.plan.slice(0,p.used),caught:Number(p.caughtAt!==null),
      contacts:p.contacts,score:p.score,catches:p.catches,seconds:(p.caughtAt??end)-(p.enteredAt??0)}))};
}
module.exports = { rule, HIDE, CHASE, STEP, ITEMS, PRICES, STANDARD, NO_ITEMS, FIXED, LIVE, reinforcement, ORDERS,
  simulate, grid, guardIndex, makePlayers, creditLimit, buy, teamSignals, emptyEffects, startLocks, resolveLocks, personalView };
