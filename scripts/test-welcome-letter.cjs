'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
function fixture(){
  const storage={v2UserId:'host',v2Token:'session',sdvSafetyPrivacyV1:'1'};
  const wx={getStorageSync:k=>storage[k],setStorageSync:(k,v)=>storage[k]=v,removeStorageSync:k=>delete storage[k]};
  const module={exports:{}};
  vm.runInNewContext(read('utils/welcome.js'),{module,wx});
  const welcome=module.exports;
  let component,seq=0;
  const timers=new Map();
  vm.runInNewContext(read('components/welcome-letter/welcome-letter.js'),{
    require:()=>welcome,Component:c=>component=c,
    setTimeout:(fn,ms)=>{timers.set(++seq,{fn,ms});return seq;},
    clearTimeout:id=>timers.delete(id)
  });
  const c={...component.methods,data:{...component.data,enabled:false},setData:d=>Object.assign(c.data,d)};
  const enable=value=>{c.data.enabled=value;component.properties.enabled.observer.call(c,value);};
  const tick=ms=>{
    for(const [id,t] of [...timers]) if(t.ms===ms){timers.delete(id);t.fn();}
  };
  component.lifetimes.ready.call(c);
  return {c,component,welcome,enable,tick,storage,timers};
}
test('gift defers while blocked, survives navigation and opens once on the correct account',()=>{
  const {c,component,welcome,enable,tick,storage,timers}=fixture();
  welcome.notify('host',0);enable(true);tick(360);
  assert.equal(c.data.shown,false);
  enable(false);welcome.notify('host',3);tick(360);
  assert.equal(c.data.shown,false);
  enable(true);component.pageLifetimes.hide.call(c);tick(360);
  assert.equal(c.data.shown,false);
  storage.v2UserId='other';component.pageLifetimes.show.call(c);tick(360);
  assert.equal(c.data.shown,false);
  storage.v2UserId='host';enable(true);tick(360);
  assert.equal(c.data.shown,true);
  assert.equal(c.data.replay,false);
  tick(4800);assert.equal(c.data.packing,true);
  tick(500);assert.equal(c.data.shown,false);
  welcome.notify('host',3);enable(true);tick(360);
  assert.equal(c.data.shown,false);
  c.play();assert.equal(c.data.shown,true);assert.equal(c.data.replay,false);
  c.collect();tick(500);
  c.play(true);assert.equal(c.data.shown,true);
  assert.equal(c.data.replay,true);assert.equal(welcome.take(),false);
  c.collect();c.collect();tick(500);
  assert.equal(c.data.replay,false);
  assert.equal(c.data.shown,false);
  assert.equal(welcome.take(),false);
  component.lifetimes.detached.call(c);
  assert.equal(timers.size,0);
});
test('receipt is visual only, never shown over a live match and never starts a payment',()=>{
  assert.doesNotMatch(read('pages/map/map.wxml'),/<welcome-letter/);
  assert.match(read('pages/room/room.wxml'),/<welcome-letter.*!match/);
  assert.match(read('pages/index/index.wxml'),/<welcome-letter.*!locPermModalOpen/);
  assert.doesNotMatch(read('components/welcome-letter/welcome-letter.js'),/requestVirtualPayment|\.request\(|\/cards/);
  const {c,welcome,enable,tick,component,timers}=fixture();
  enable(true);welcome.notify('host',3);tick(360);
  assert.equal(c.data.shown,true);
  enable(false);
  assert.equal(c.data.shown,false);
  component.lifetimes.detached.call(c);
  assert.equal(timers.size,0);
});
