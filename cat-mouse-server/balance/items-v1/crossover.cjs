'use strict';

// Synthetic paired trials only. Every participant takes one cat turn and
// three mouse turns, keeping their speed, GPS noise and decision profile.
const fs=require('node:fs');
const {simulate,rule,HIDE,CHASE,LIVE,NO_ITEMS,STEP,STANDARD}=require('./model.cjs');
const {RADIUS,DWELL,MAX_GAP,WINDOW}=require('../../v2/supply-zones');
const scenes={
  compact:{nodes:5,spacing:42},
  bridges:{nodes:7,spacing:50,bridges:true},
  uncertain:{nodes:5,spacing:42,error:18,drop:.16},
  late:{nodes:5,spacing:42,lateJoins:[40,80]}
};
const seatsFor=round=>Array.from({length:8},(_,i)=>(i+round*2)%8);
const ratio=(sum,count)=>count?Number((sum/count).toFixed(5)):null;
const average=xs=>ratio(xs.reduce((a,b)=>a+b,0),xs.length);
function summary(matches,arrivalsPerGame=0) {
  const first=matches.map(m=>m.first).filter(Number.isFinite);
  const players=matches.flatMap(m=>m.players);
  const arrivals=matches.flatMap(m=>m.arrivals);
  const report={
    rounds:matches.length,catWinRate:average(matches.map(m=>m.win)),
    meanFirstCaptureSeconds:average(first),firstCaptureSamples:first.length,
    roundsWithoutCapture:matches.length-first.length,
    roundsWithoutContactRate:average(matches.map(m=>Number(m.firstContact===null))),
    meanCatScore:average(matches.map(m=>m.score.cat)),
    scheduledJoins:matches.length*arrivalsPerGame,admitted:arrivals.length,
    pendingAtEnd:arrivals.filter(p=>p.enteredAt===null).length
  };
  for(const side of ['cat','mouse']){
    const team=players.filter(p=>p.role===side);
    report[side]={appearances:team.length,zeroContactRate:average(team.map(p=>Number(!p.contacts))),
      awardRate:average(team.map(p=>Number(p.awards>0))),itemUserRate:average(team.map(p=>Number(p.uses>0))),
      feedbackSamples:0,feedback:null};
  }
  return report;
}
function campaign(groups,firstSeed) {
  if(!Number.isSafeInteger(groups)||groups<1||groups>10000||!Number.isSafeInteger(firstSeed))throw Error('Expected 1..10000 groups and an integer seed');
  const out={model:'crossover-grid-v2',source:'offline-simulation',groups,firstSeed,
    fields:{outdoorWalks:0,hostTrials:0,playerFeedback:0},
    assumptions:{simulationStepSeconds:STEP,scanSeconds:STANDARD.scan,physicalEncounter:'same lane within 6 m',
      visionVersion:rule.vision.version,remoteClues:false,catM:rule.vision.catM,mouseM:rule.vision.mouseM,
      hidingSeconds:HIDE,chaseSeconds:CHASE,supplyRadiusM:RADIUS,dwellMs:DWELL,maxGapMs:MAX_GAP,
      windowMs:WINDOW,mode:LIVE,seatOrder:[0,1,2,3].map(seatsFor)},
    totalGames:0,results:{}};
  for(const [name,scene] of Object.entries(scenes)){
    const arms={off:[],supply:[]};
    for(let seed=firstSeed;seed<firstSeed+groups;seed++)for(let round=0;round<4;round++){
      const lineup={...scene,seats:seatsFor(round),pace:'draw'};
      for(const arm of Object.keys(arms)){
        arms[arm].push(simulate(seed,lineup,arm==='off'?NO_ITEMS:LIVE));
        out.totalGames++;
      }
    }
    const pairs=arms.supply.map((m,i)=>[m,arms.off[i]]);
    const first=pairs.filter(([a,b])=>a.first!==null&&b.first!==null);
    const result={scene,off:summary(arms.off,scene.lateJoins?.length),supply:summary(arms.supply,scene.lateJoins?.length),paired:{
      firstCapturePairs:first.length,missingFirstCapturePairs:pairs.length-first.length,
      firstCaptureDeltaSeconds:average(first.map(([a,b])=>a.first-b.first)),
      zeroContactRoundDelta:average(pairs.map(([a,b])=>Number(a.firstContact===null)-Number(b.firstContact===null))),
      catWinDelta:average(pairs.map(([a,b])=>a.win-b.win))}};
    out.results[name]=result;
  }
  return out;
}
if(require.main===module){
  const result=campaign(Number(process.argv[2]||100),Number(process.argv[3]||121600));
  const output=JSON.stringify(result,null,2)+'\n';
  if(process.argv[4])fs.writeFileSync(process.argv[4],output);else process.stdout.write(output);
}
module.exports={campaign,summary,seatsFor};
