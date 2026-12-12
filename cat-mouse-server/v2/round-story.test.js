const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resultWhy,timeline}=require('../../utils/presentation');

test('round explanations follow adjudication, never recompute a winner or guess a reason',()=>{
  assert.match(resultWhy({outcome:'mouse_win',reason:'host_finish'}),/提前结算/);
  assert.match(resultWhy({outcome:'mouse_win',reason:'deadline'}),/时间到/);
  assert.match(resultWhy({outcome:'cat_win',reason:'capture_target'}),/抓捕目标/);
  assert.match(resultWhy({outcome:'cat_win',reason:'all_mice_eliminated'}),/全员出局/);
  assert.match(resultWhy({phase:'CANCELLED',reason:'pause_budget'}),/暂停.*不计胜负/);
  assert.equal(resultWhy({phase:'CANCELLED',reason:'unknown'}),'不计胜负');
  assert.equal(resultWhy({phase:'FINISHED',outcome:'cat_win',captured:4,target:4}),'');
  assert.equal(resultWhy({outcome:'mouse_win',reason:'capture_target'}),'');
});

test('timeline keeps only server-confirmed recent events, resolves public names, and omits raw payloads',()=>{
  const cap={seq:4,at:12345678,kind:'CAPTURE',payload:{catId:'a',mouseId:'b',points:0}};
  const s={viewerId:'b',roster:[{id:'a',nickname:'果果'}],match:{eventSeq:5},events:[
    cap,{seq:2,kind:'JOIN',payload:{playerId:'former',role:'mouse',previousTarget:3,target:4}},
    {seq:5,kind:'RESULT',payload:{outcome:'cat_win',reason:'capture_target'}},cap,
    {seq:3,kind:'RULING',payload:{playerId:'b',action:'revive',note:'private'}},
    {seq:6,kind:'RULING',payload:{action:'remove'}}]};
  const lines=timeline(s);
  assert.deepEqual(lines.map(e=>e.seq),[5,4,3,2]);
  assert.match(lines[0].label,/猫队获胜.*抓捕目标/);
  assert.match(lines[1].timeText,/^\d\d:\d\d:\d\d$/);
  assert.match(lines[1].label,/果果 核验了 你.*\+0 分/);
  assert.match(lines[2].label,/你 恢复参赛/);
  assert.match(lines[3].label,/补入鼠队.*目标改为 4 人/);
  assert.doesNotMatch(JSON.stringify(lines),/private|former|payload|移出/);
  assert.equal(s.events.length,6);
});
