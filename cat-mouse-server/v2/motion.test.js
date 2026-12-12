const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=file=>fs.readFileSync(path.join(__dirname,'../..',file),'utf8');
const proof=require('../../utils/capture-proof').create({},{});

test('the two perspectives share a confirmed event, never a stale tap or a final result',()=>{
  for(const role of ['cat','mouse']){
    const previous={id:'one',phase:'CHASING',eventSeq:5,myRole:role,myStatus:'active'};
    const match={...previous,eventSeq:6,captured:1,target:3,myStatus:role==='cat'?'active':'captured'};
    const event={seq:6,at:70,kind:'CAPTURE',payload:{catId:'cat',mouseId:'mouse'}};
    const next={viewerId:role,serverTime:80,events:[event],match};
    const cue=proof.confirmedScene(previous,next);
    assert.equal(cue.cat,role==='cat');
    assert.equal(cue.key,'one-6');
    for(const patch of [{serverTime:9000},{events:[]},{viewerId:'teammate'},
        {match:{...match,phase:'FINISHED'}},{match:{...match,phase:'PAUSED'}}]){
      assert.equal(proof.confirmedScene(previous,{...next,...patch}),null);
    }
    assert.equal(proof.confirmedScene(match,next),null);
  }
});

test('the standalone code never keeps showing the last QR while refresh is late',()=>{
  const template=read('pages/qrcode/qrcode.wxml');
  const branches=[...template.slice(template.indexOf('class="qrCard')).matchAll(/<(view|image) wx:(?:if|elif)="\{\{([^"]+)\}\}"/g)];
  function rendered(image,seconds){
    return branches.find(([,tag,expr])=>vm.runInNewContext(expr,{devPreview:false,image,seconds,confirmed:false,error:''}))?.[1];
  }
  assert.equal(rendered('token.png',1),'image');
  assert.equal(rendered('token.png',0),'view');
  assert.notEqual(rendered('',0),'image');
});

test('motion respects reduced settings and leaves static code and camera layers alone',()=>{
  for(const path of ['app','components/sdv-modal/sdv-modal','components/capture-moment/capture-moment','utils/capture-cue','pages/qrcode/qrcode']){
    assert.match(read(path+'.wxss'),/prefers-reduced-motion:reduce[\s\S]*animation:none/);
  }
  assert.doesNotMatch(read('app.wxss'),/\.mapCanvas|\.mapPage|\.playField|\.codeSheet/);
  const cue=read('utils/capture-cue.wxss');
  assert.match(cue,/\.mapPage \.codeSheet\{animation:none/);
  assert.match(cue,/\.inlineQr>image,[^{]+\{filter:none/);
  assert.doesNotMatch(read('components/sdv-modal/sdv-modal.js'),/setTimeout|setInterval/);
});
