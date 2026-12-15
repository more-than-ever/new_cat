'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { simulate, rule, HIDE, CHASE, STANDARD, FIXED, NO_ITEMS, ORDERS, grid, makePlayers, guardIndex,
  buy, creditLimit, teamSignals, emptyEffects, startLocks, resolveLocks, personalView } = require('./model.cjs');
const { paired, aggregate, metrics, variants } = require('./study.cjs');

function team() {
  const map = grid(7, 50, false);
  const p = makePlayers(55, STANDARD, FIXED, map);
  return [p.slice(0, 2), p.slice(2, 4)];
}
function put(p, x, t = 0, y = 100) {
  Object.assign(p, { x, y, fix: { id: p.id, x, y, t } }); return p;
}
test('experiment pins the live shared-vision baseline', () => {
  assert.equal(rule.version, 'pilot-0.5'); assert.equal(rule.vision.teamShare, true);
  assert.deepEqual([HIDE,CHASE,rule.vision.catM,rule.vision.mouseM,rule.vision.clueRadiusM],[60,360,300,200,80]);
});
test('direct tier purchase, exclusivity, cooldown, cap and chase clock', () => {
  const p = team()[0][0]; p.item = 'eagle';
  assert.equal(buy(p,-2,3),false); assert.equal(buy(p,0,3),true);
  assert.equal(p.spent,4); assert.equal(p.until,24); p.earned = 6;
  assert.equal(buy(p,24,1),false); assert.equal(buy(p,68,1),false); assert.equal(buy(p,69,1),true);
  assert.equal(buy(p,360,1),false); assert.equal(p.spent,6);
  const q = team()[1][0]; q.item = 'eagle'; assert.equal(buy(q,0,1),false);
  q.item = 'cloak'; q.used = 3; assert.equal(buy(q,0,1),false);
  q.used = 0; q.caughtAt = 2; assert.equal(buy(q,4,1),false);
});
test('equal fixed allowance; mileage comparator shares initial credit and ceiling', () => {
  assert.deepEqual([0,119,120,239,240,359].map(t=>creditLimit('fixed',t,0)),[4,4,5,5,6,6]);
  assert.deepEqual([0,249,250,499,500,2000].map(d=>creditLimit('distance',100,d)),[4,4,5,5,6,6]);
  assert.equal(creditLimit('upfront',0,0),6); assert.equal(creditLimit('off',359,2000),0);
  for (const order of ORDERS) assert.equal(order.reduce((s,k)=>s+[0,2,3,4][k],0),6);
});
test('both roles share exact sightings only, cats are blind during hiding and out-of-range targets stay hidden', () => {
  const [c,m] = team(); put(c[0],0); put(c[1],900); put(m[0],195); put(m[1],500);
  const view = t => teamSignals(c,m,33,t,emptyEffects());
  c.concat(m).forEach(p => { p.fix.t = -2; });
  assert.equal(view(-2).cat.length,0); assert.deepEqual(view(-2).mouse.map(x=>x.id),[c[0].id]);
  c.concat(m).forEach(p => { p.fix.t = 0; });
  const v = view(0).cat; assert.deepEqual(v,[m[0].fix]);
  assert.deepEqual(view(0).cat,v);
  c[1].fix.t = -8; assert.deepEqual(view(0).cat,[m[0].fix]);
  c[0].fix.t = -6; assert.deepEqual(view(0).cat,[]);
});
test('extension is centered on the user, mask takes priority, local eyesight and QR survive', () => {
  const [c,m] = team(); put(c[0],0); put(c[1],900); put(m[0],380); put(m[1],500);
  c[0].item = 'eagle'; assert.equal(buy(c[0],0,2),true);
  const e = emptyEffects(); assert.ok(teamSignals(c,m,12,0,e).cat.some(v=>v.id===m[0].id)); assert.equal(e.eagle,2);
  m[0].item = 'cloak'; buy(m[0],0,3);
  const masked = teamSignals(c,m,12,0,e).cat;
  assert.deepEqual(masked,[]);
  put(c[0],379); assert.ok(personalView(c[0],m,masked,0).some(v=>v.id===m[0].id));
  startLocks(c,m,0,4); assert.equal(resolveLocks(c,4,4),1);
  const [cats,mice] = team(); put(cats[0],270); put(cats[1],900); put(mice[0],0); put(mice[1],700);
  mice[0].item='listen'; buy(mice[0],0,2);
  assert.ok(teamSignals(cats,mice,42,0,e).mouse.some(v=>v.id===cats[0].id));
  cats[0].item='quiet'; buy(cats[0],0,1);
  assert.equal(teamSignals(cats,mice,42,0,e).mouse.some(v=>v.id===cats[0].id),false);
});
test('gold winds up before protection; locked QR and the last 30 seconds have priority', () => {
  const [c,m] = team(); put(c[0],0); put(m[0],1); m[0].item='gold';
  buy(m[0],0,1); startLocks([c[0]],[m[0]],2,4);
  put(c[0],0,6); put(m[0],1,6); assert.equal(resolveLocks([c[0]],6,1),1);
  const [c2,m2] = team(); put(c2[0],0); put(m2[0],1); m2[0].item='gold';
  assert.ok(buy(m2[0],0,1)); startLocks([c2[0]],[m2[0]],4,4);
  assert.equal(m2[0].lock,null); assert.equal(m2[0].protectedContact,true);
  startLocks([c2[0]],[m2[0]],12,4); assert.ok(m2[0].lock);
  const late=team()[1][0]; late.item='gold'; assert.equal(buy(late,308,3),false);
});
test('only one cat gets the QR; the cutoff and stale fixes reject unfinished scans', () => {
  for (const end of [4,360]) {
    const [c,m] = team(); c.forEach((p,i)=>put(p,i,end)); put(m[0],1,end);
    startLocks(c,[m[0]],end-4,4); assert.equal(c.filter(p=>p.lock).length,1);
    assert.equal(resolveLocks(c,end,4),end===360?0:1);
  }
  for(const [scan,age,metres,expected] of [[8,8,2,1],[20,20,50,1],[22,21,2,0],[44,1,51,0],[45,1,2,0]]){
    const [c,m]=team();put(c[0],0,0);put(m[0],2,0);
    startLocks([c[0]],[m[0]],0,scan);
    put(c[0],0,scan-age);put(m[0],metres,scan-age);
    assert.equal(resolveLocks([c[0]],scan,1),expected);
  }
});
test('the route graph is connected even with the two bridge crossings', () => {
  const map=grid(7,50,true); assert.ok(map.steps.every(row=>row.every(v=>v>=0)));
  assert.ok(map.steps[24][25]>1); assert.equal(map.steps[10][11],1);
});
test('identical seeds replay, disabled purchases reproduce the control and all ledgers reconcile', () => {
  for (let seed=20; seed<45; seed++) {
    const off=simulate(seed,{},NO_ITEMS);
    assert.deepEqual(simulate(seed,{},NO_ITEMS),off);
    const unused=simulate(seed,{useChance:0},FIXED);
    assert.deepEqual(metrics(off),metrics(unused));
    for (const arm of [FIXED,variants.distance,variants.tier3,variants['quiet+gold']]) {
      const r=simulate(seed,{},arm);
      assert.equal(r.captures,r.players.reduce((n,p)=>n+p.catches,0));
      assert.equal(r.captures,r.players.reduce((n,p)=>n+p.caught,0));
      assert.equal(r.win,Number(r.captures>=4));
      assert.ok(r.players.every(p=>p.spent<=p.earned && p.earned<=6 && p.uses<=3 && p.seconds<=r.end));
    }
  }
});
test('uncertainty uses paired games and missing speed groups stay missing', () => {
  const del=paired([[{w:1},{w:0}],[{w:0},{w:0}]],'w'); assert.equal(del.delta,0.5);
  const games=[10,11,12].map(seed=>simulate(seed,{pace:'equal'},NO_ITEMS));
  const res=aggregate(games,games.map(metrics),'off');
  assert.equal(res.delta.slowTime,null); assert.equal(res.delta.catWin.delta,0);
  assert.deepEqual(res.delta.catWin.ci95,[0,0]);
});
test('exact sightings and absence of long-range hints match the service with both share modes', () => {
  const {rangeSight} = require('../../v2/visibility');
  const degrees = 180 / (Math.PI * 6371000), lat0 = 32;
  const gps = p => ({ lat:lat0+p.y*degrees,lng:118+p.x*degrees/Math.cos(lat0*Math.PI/180) });
  for (let seed=1; seed<=75; seed++) {
    const [cats,mice]=team(), all=cats.concat(mice);
    for (const p of all) {
      put(p,(101*seed+173*p.id)%1073,0,(57*seed+113*p.id)%527);
      if ((p.id+seed)%9===0) p.fix.t=-10;
    }
    const positions=new Map(all.filter(p=>p.fix.t>=-5).map(p=>[p.id,gps(p.fix)]));
    const participants=all.map(p=>({id:p.id,role:p.role,status:'active'}));
    for(const catTeamShare of [true,false])for(const mouseTeamShare of [true,false]){
      const vision={...rule.vision,catTeamShare,mouseTeamShare};
      const sim=teamSignals(cats,mice,seed,0,emptyEffects(),vision);
      for (const viewer of participants) {
        const service=rangeSight({phase:'CHASING',participants},viewer,positions,0,vision);
        const seen=sim.individual?.[viewer.id]??sim[viewer.role];
        assert.deepEqual(service.exact.map(x=>x.id),seen.map(x=>x.id));
        assert.ok(seen.every(x=>!x.coarse&&x.id!=null));
        assert.deepEqual(service.intel, []);
      }
    }
  }
});
test('late arrivals match service roles and targets, and need a valid fix before active play',async()=>{
  const {Service}=require('../../v2/service');
  const {reinforcement}=require('./model.cjs');
  const service=new Service({});service.event=async()=>{};
  for(const target of [4,3]){
    const scene={...STANDARD,target},participants=Array.from({length:8},(_,i)=>({id:i,role:i<2?'cat':'mouse',status:'active'}));
    const match={id:'match',phase:'CHASING',target,participants,initialTeams:{cats:2,mice:6},targetRatio:target===4?.6:.5};
    const state={match,rules:scene,members:participants.slice(),version:1};
    for(let i=8;i<14;i++){
      const cats=participants.filter(p=>p.role==='cat').length;
      const expected=reinforcement(scene,cats,i-cats,match.target);
      await service.admitMember({state},{},{id:i});
      assert.equal(participants.at(-1).role,expected.role);assert.equal(match.target,expected.target);
      assert.equal(participants.at(-1).status,'joining');
    }
  }
  const offline=simulate(900,{lateJoins:[0,2],drop:1});
  assert.equal(offline.target,5);assert.equal(offline.players.length,8);
  assert.deepEqual(offline.arrivals.map(p=>[p.role,p.enteredAt]),[['mouse',null],['cat',null]]);
  const live=simulate(137,{lateJoins:[20,30]});
  assert.deepEqual(live.arrivals.map(p=>p.enteredAt),[20,30]);
  assert.ok(live.players.some(p=>p.id>=8&&p.uses>0));
});
test('same people cross over, current awards cost points separately from scoring, missing first captures remain null',()=>{
  const {seatsFor,summary}=require('./crossover.cjs');
  const lineups=Array.from({length:4},(_,i)=>simulate(987,{seats:seatsFor(i),pace:'draw',capturePoints:3}));
  for(let id=0;id<8;id++){
    const person=lineups.map(g=>g.players.find(p=>p.seat===id));
    assert.equal(new Set(person.map(p=>p.band)).size,1);
    assert.equal(person.filter(p=>p.role==='cat').length,1);
  }
  for(const g of lineups){
    assert.ok(g.players.every(p=>['quiet','cloak'].includes(p.item)&&p.awards>=p.uses));
    assert.equal(g.score.cat,3*g.captures);assert.equal(g.score.cat,g.players.reduce((n,p)=>n+p.score,0));
    assert.equal(g.players.reduce((n,p)=>n+p.contacts,0)%2,0);
  }
  const noScans=summary([simulate(200,{drop:1})]);
  assert.equal(noScans.meanFirstCaptureSeconds,null);assert.equal(noScans.firstCaptureSamples,0);
  assert.equal(noScans.mouse.feedback,null);
});
test('one voluntary guard seat replaces only the selected mouse loadout; wallets keep the same players', () => {
  for(let seed=70;seed<90;seed++) {
    const control=simulate(seed,{},variants['quiet+cloak']);
    for(const seat of ['random','slow','fast']) {
      const one=simulate(seed,{}, {...variants['quiet+cloak'],guard:seat});
      const id=guardIndex(control.players,seed,seat);
      assert.deepEqual(one.players.filter(p=>p.item==='gold').map(p=>p.id),[id]);
      for(const p of one.players) {
        assert.equal(p.band,control.players[p.id].band);
        if(p.id!==id) assert.equal(p.item,control.players[p.id].item);
      }
    }
    const upfront=simulate(seed,{},variants.twoUpfront);
    assert.ok(upfront.players.every(p=>p.earned===6));
    assert.deepEqual(upfront.players.map(p=>[p.band,p.item]),control.players.map(p=>[p.band,p.item]));
  }
});
test('archived aggregates reconcile counts, cohort exposure, winners, purchases and gold limits', () => {
  const data=require('./results.json'), guard=require('./guard-results.json');
  let mainMatches=0, guardMatches=0;
  const check=r=>{
    assert.equal(r.catWin,Math.round(r.wins/r.n*100000)/100000);
    assert.ok(r.ci95[0]<=r.catWin && r.catWin<=r.ci95[1]);
    for(const g of Object.values(r.cohorts)) assert.ok(g.spend<=g.income && g.income<=6 && g.time<=360);
    for(const [k,item] of Object.entries(r.kits)) {
      assert.equal(item.tiers.reduce((a,b)=>a+b,0),item.uses);
      assert.ok(item.uses<=item.equipped*(k==='gold'?1:3));
    }
  };
  for(const suite of [data.study,data.confirmation,data.wallet,data.walletConfirmation]) {
    for(const scene of Object.values(suite)) for(const r of Object.values(scene.results)) { check(r); mainMatches+=r.n; }
  }
  for(const phase of [guard.main,guard.confirmation]) for(const arms of Object.values(phase)) {
    for(const r of Object.values(arms)) { check(r); guardMatches+=r.n; }
    for(const k of ['random','slow','fast']) assert.equal(arms[k].kits.gold.equipped,arms[k].n);
  }
  assert.equal(mainMatches,data.simulatedMatches); assert.equal(guardMatches,guard.simulatedMatches);
});
