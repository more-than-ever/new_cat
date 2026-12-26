'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const source = file => fs.readFileSync(path.join(root, file), 'utf8');
const tap = dataset => ({currentTarget: {dataset}});

function mount(file, globals = {}) {
  let view;
  const register = config => { view = config; };
  vm.runInNewContext(source(file + '.js'), {
    Page: register, Component: register, wx: {},
    require: () => ({create: () => ({}), options: [], get: () => ({})}),
    ...globals
  }, {filename: file + '.js'});
  return Object.assign(view, view.methods, {
    setData(patch) { Object.assign(this.data, patch); }
  });
}

test('rules start on the first tab, allow navigating back to it, and close in place', () => {
  const guide = mount('components/rules-guide/rules-guide');
  const events = [];
  guide.triggerEvent = name => events.push(name);
  assert.equal(guide.data.section, '');
  const tags = source('components/rules-guide/rules-guide.wxml').match(/<button [^>]*bindtap="toggleSection"[^>]*>/g);
  assert.equal(tags.length, 4);
  const tabs = tags.map(tag => tag.match(/data-section="([^"]+)"/)[1]);
  assert.deepEqual(tabs, ['start', 'vision', 'supply', 'safety']);
  for (const section of ['vision', 'supply', 'safety', 'safety', 'unknown', 'start']) {
    guide.toggleSection(tap({section}));
    assert.equal(guide.data.section, section === 'unknown' ? 'safety' : section === 'start' ? '' : section);
  }
  assert.equal(events.length, 0);
  guide.closeGuide();
  assert.deepEqual(events, ['close']);
});

test('privacy reader uses the native contract only on request and reports an unavailable contract', () => {
  const notices = [];
  const wx = {showToast: o => notices.push(o.title)};
  const reader = mount('components/safety-copy/safety-copy', {wx});
  assert.equal(notices.length, 0);
  reader.openContract();
  assert.equal(notices.length, 1);
  let invoked = 0;
  wx.openPrivacyContract = ({fail}) => { invoked++; fail(); };
  reader.openContract();
  assert.equal(invoked, 1);
  assert.equal(notices.length, 2);
  wx.openPrivacyContract = () => { invoked++; };
  reader.openContract();
  assert.equal(invoked, 2);
  assert.equal(notices.length, 2);
});

function rehearse() {
  const actual = require('../../room-tools/utils/item-rehearsal');
  let now = 0;
  const timers = new Set();
  const view = mount('room-tools/pages/item-rehearsal/item-rehearsal', {
    require(id) {
      if (id.endsWith('item-rehearsal')) return actual;
      if (id.endsWith('presentation')) return {metrics: () => ({})};
      assert.fail('No network or room dependency should be needed for the rehearsal');
    },
    Date: {now: () => now},
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  });
  view.ctx = new Proxy({measureText: () => ({width: 12})}, {
    get: (obj, name) => obj[name] ?? (() => {})
  });
  view.size = 320;
  view.imgs = {};
  return {view, timers, advance(ms) { now += ms; view.draw(); }};
}

test('item previews keep the level across items, reset the viewpoint and isolate demo-only effects', () => {
  const {view, timers} = rehearse();
  view.onLoad({kind: 'not-a-real-item'});
  view.onShow();
  assert.equal(view.data.kind, 'quiet');
  assert.equal(view.data.locked, false);
  view.setLevel(tap({level: '3'}));
  assert.equal(view.data.seconds, 26);
  view.choose(tap({kind:'cloak'}));
  assert.equal(view.data.seconds, 34);
  view.changeView();
  assert.equal(view.data.opponent, true);
  view.choose(tap({kind:'eagle'}));
  assert.equal(view.data.opponent, false);
  assert.equal(view.data.range, 435);
  assert.equal(view.data.locked, true);
  view.choose(tap({kind:'unknown'}));
  view.setLevel(tap({level: '0'}));
  assert.equal(view.data.kind, 'eagle');
  assert.equal(view.data.level, 3);
  assert.equal(timers.size, 1);
  view.onHide();
  assert.equal(timers.size, 0);
  view.onShow();
  assert.equal(timers.size, 1);
  view.onUnload();
  assert.equal(timers.size, 0);
});

test('gold rehearsal shows distinct warmup and active countdowns and stops at zero', () => {
  const {view, timers, advance} = rehearse();
  view.onLoad({kind:'gold'});
  view.onShow();
  const expect = (label, percent) => {
    assert.equal(view.data.status, label);
    assert.equal(view.data.remainingPct, percent);
  };
  expect('准备 4 秒', 100);
  advance(3000);
  expect('准备 1 秒', 25);
  advance(1000);
  expect('剩余 8 秒', 100);
  advance(4000);
  expect('剩余 4 秒', 50);
  advance(4000);
  expect('演示结束', 0);
  assert.equal(timers.size, 0);
  view.restart();
  expect('准备 4 秒', 100);
  view.onUnload();
});

test('host hold requests confirmation for this match and never broadcasts from a disabled view', () => {
  const map = mount('pages/map/map');
  const request = tap({preset: 'pause_hold'});
  map.data = {match:{id:'m'}, drawer:true, drawerTab:'control'};
  let closed = 0;
  map.closeDrawer = () => { closed++; };
  for (const flags of [{canManage:false}, {canManage:true,offline:true}, {canManage:true,loading:true}]) {
    Object.assign(map.data, {loading:false,offline:false}, flags);
    map.promptBroadcast(request);
    assert.equal(closed, 0);
    assert.equal(map.data.confirmModal, undefined);
  }
  Object.assign(map.data, {loading:false,offline:false,canManage:true});
  map.promptBroadcast(request);
  assert.equal(closed, 1);
  assert.equal(map.data.confirmModal.matchId, 'm');
  assert.equal(map.data.confirmModal.action, 'broadcast');
  assert.equal(map._pendingBroadcast.preset, 'pause_hold');
  assert.match(map.data.confirmModal.content, /可恢复，不结算胜负/);
});

test('moving from real road samples to an empty one leaves player markers but no supply or stale distance', () => {
  const samples = require('../../room-tools/pages/supply-preview/samples');
  const view = mount('room-tools/pages/supply-preview/supply-preview', {
    require: id => id === './samples' ? samples : {enabled: () => true}
  });
  view.onLoad();
  for (const [mapIndex, venue] of samples.entries()) {
    view.changeMap({detail:{value: String(mapIndex)}});
    for (const [layoutIndex, layout] of venue.scenarios.entries()) {
      view.changeLayout({detail:{value: String(layoutIndex)}});
      assert.equal(view.data.waveCount, layout.waves.length);
      for (const wave of layout.waves) {
        assert.equal(view.data.hasSite, true);
        assert.equal(view.data.siteId, wave.siteId);
        assert.equal(view.data.edge, wave.edge);
        assert.equal(view.data.nearest, wave.nearest);
        assert.equal(view.data.markers.length, layout.players.length + 1);
        view.next();
      }
      if (!layout.waves.length) {
        assert.equal(view.data.hasSite, false);
        assert.equal(view.data.markers.length, layout.players.length);
        for (const key of ['siteId','nearest','edge']) assert.equal(view.data[key], null);
        view.next();
      }
      assert.equal(view.data.wave, 0);
    }
  }
});

test('privacy has a short reading order and keeps the full consent topics accessible', () => {
  const page=mount('components/safety-copy/safety-copy');
  const {topics,inlineTopics}=page.data;
  assert.equal(inlineTopics[0].id,'outdoor');
  assert.deepEqual([...topics].map(t=>t.id).sort(),[...inlineTopics].map(t=>t.id).sort());
  assert.ok(inlineTopics.every(t=>t.paragraphs.length));
  assert.ok(page.data.expanded.location);
  page.toggleTopic(tap({id:'profile'}));
  assert.ok(page.data.expanded.profile && page.data.expanded.location);
  page.toggleTopic(tap({id:'missing'}));
  assert.equal('missing' in page.data.expanded,false);
  page.toggleAll();
  assert.equal(page.data.extended,true);
  assert.ok(topics.every(t=>page.data.expanded[t.id]));
  page.toggleAll();
  assert.equal(page.data.extended,false);
  assert.deepEqual(Object.keys(page.data.expanded),[]);
});

test('rehearsal markers and 50 m rings use the native map coordinates on every local sheet', () => {
  const samples=require('../../room-tools/pages/supply-preview/samples');
  const view=mount('room-tools/pages/supply-preview/supply-preview',{
    require: id=>id==='./samples'?samples:{enabled:()=>true}
  });
  const at=(css,venue,p)=>{
    const match=css.match(/^left:([\d.]+)%;top:([\d.]+)%/);
    assert.ok(match);
    const x=(Number(match[1])-50)*6, y=(50-Number(match[2]))*6;
    const expectedX=(p.longitude-venue.lng)*111195*Math.cos(venue.lat*Math.PI/180);
    assert.ok(Math.abs(x-expectedX)<.001);
    assert.ok(Math.abs(y-(p.latitude-venue.lat)*111195)<.001);
  };
  view.onLoad();
  assert.equal(view.data.nativeMap,false);
  view.toggleNotes();
  view.toggleRoads();
  view.toggleBase();
  for(const [i,venue] of samples.entries()){
    view.changeMap({detail:{value:String(i)}});
    const current=view.data.sheetKey;
    for(const [j,layout] of venue.scenarios.entries()){
      view.changeLayout({detail:{value:String(j)}});
      for(let w=0;w<Math.max(1,layout.waves.length);w++){
        const {sheet,markers,hasSite,showRoads,showNotes,nativeMap,sheetKey}=view.data;
        assert.equal(sheetKey,current);
        assert.equal(sheetKey[0],i);
        assert.equal(nativeMap,true);
        assert.equal(showRoads,false);
        assert.equal(showNotes,true);
        assert.equal(sheet.diameter*3,50);
        assert.equal(sheet.boundary*3,venue.venueRadius);
        assert.equal(sheet.players.length,6);
        assert.equal(sheet.options.length,venue.sites.length-Number(hasSite));
        if(hasSite)at(sheet.target,venue,markers[0]);
        else assert.equal(sheet.target,'');
        for(const m of sheet.players)at(m.point,venue,markers.find(p=>p.id===m.id));
        for(const c of sheet.options){
          const p=venue.sites.find(p=>p.id===c.id);
          at(c.style,venue,{latitude:p.lat,longitude:p.lng});
        }
        view.next();
      }
    }
  }
  view.toggleBase();
  assert.equal(view.data.nativeMap,false);
  view.showNative();
  assert.equal(view.data.nativeMap,true);
  assert.equal(view.data.hasSite,false);
  assert.equal(view.data.sheet.target,'');
});
