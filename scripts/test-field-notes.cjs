'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function mount(route, api = {}) {
  const file = path.resolve(__dirname, '..', route + '.js');
  const updates = [];
  let page;
  const wx = {getStorageSync() { return ''; }, nextTick(fn) { fn(); }};
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    wx, Page(view) { page = view; },
    require: id => id.endsWith('/v2') ? api : require(path.resolve(path.dirname(file), id)),
    clearTimeout, clearInterval
  }, {filename: file});
  page.setData = (patch, after) => {
    updates.push(patch);
    Object.assign(page.data, patch);
    after?.();
  };
  page.active = true;
  page.serial = 1;
  return {page, updates};
}
const valueEvent = (field, value) => ({currentTarget: {dataset: {field}}, detail: {value}});
const setup = async (owner = true, minutes = 6) => {
  const room = {version: 1, owner, rules: {customHidingMs: 60000, chasingMs: minutes * 60000}};
  const api = {session: async () => {}, room: async () => room};
  const {page, updates} = mount('room-tools/pages/settings/settings', api);
  page.data.roomId = 'room';
  await page.load();
  return {page, updates, room};
};
test('planned time reflects the preview, cancel, exact input and a refreshed room', async () => {
  const {page, room} = await setup();
  assert.equal(page.data.roundTime, '7 分钟');
  page.previewRule(valueEvent('hidingSeconds', 75));
  assert.equal(page.data.previewTime, '7 分钟 15 秒');
  assert.equal(page.data.roundTime, '7 分钟');
  page.cancelDrag();
  assert.equal(page.data.drag, null);
  assert.equal(page.data.dirty, false);
  page.inputRule(valueEvent('hidingSeconds', '71'));
  room.rules.chasingMs = 17 * 60000;
  await page.load();
  assert.equal(page.data.roundTime, '18 分钟 11 秒');
  assert.deepEqual(Object.keys(page.changes()), ['hidingSeconds']);
});
test('invalid draft does not claim a duration and points at its input on every save', async () => {
  const {page, updates} = await setup();
  page.inputRule(valueEvent('hidingSeconds', '301'));
  assert.equal(page.data.roundTime, '');
  await page.save();
  await page.save();
  assert.equal(updates.filter(x => x.invalidAnchor === 'rule-hidingSeconds').length, 2);
  assert.equal(page.data.invalidField, '躲藏时间');
  page.restoreNumber(valueEvent('hidingSeconds'));
  assert.equal(page.data.invalidField, '');
  assert.equal(page.data.roundTime, '7 分钟');
  assert.equal(page.data.dirty, false);
});
test('read-only summary preserves legacy duration and ignores input events', async () => {
  const {page} = await setup(false, 120);
  page.inputRule(valueEvent('hidingSeconds', '90'));
  page.previewRule(valueEvent('chaseMinutes', 33));
  assert.equal(page.data.roundTime, '121 分钟');
  assert.equal(page.data.drag, null);
});
test('the guide only reveals coordinates on request and forgets that choice when GPS stops', () => {
  const {page} = mount('pages/venue/venue');
  page.toggleCoordinates();
  assert.equal(page.data.showCoords, false);
  page.setData({locationOn: true, coordinateText: 'GCJ-02 …'});
  page.toggleCoordinates();
  assert.equal(page.data.showCoords, true);
  page.stopGps();
  assert.equal(page.data.showCoords, false);
  assert.equal(page.data.coordinateText, '');
});
test('guide uses the same pins and sharing badges as the live mouse perspective', () => {
  const board = require('../utils/board-pieces');
  const sample = board.legend({myRole:'mouse', vision:{mouseTeamShare:true}}, false);
  assert.deepEqual(board.guideKey, sample);
  for (const mark of sample) assert.ok(fs.existsSync(path.join(__dirname, '..', mark.icon)), mark.icon);
  const privateView = board.legend({myRole:'cat', vision:{catTeamShare:false}}, false);
  assert.ok(privateView.every(mark => mark.badge !== '↗'));
  assert.ok(sample.some(mark => mark.badge === '↗'));
  assert.match(fs.readFileSync(path.join(__dirname, '../pages/map/map.wxml'), 'utf8'), /map-key="{{mapKey}}"/);
});
test('the fixed bag owns the timer without overwriting player labels or stealth on the map', () => {
  const items = require('../utils/item-effects');
  const pin = () => ({groups: [{piece: {kind: 'self'}}], markers: [{id: 1, label: {content: '我'}, rotate: 60}]});
  const session = {until: 12200, kind: 'cloak', pips: [1], trail: []};
  const effect = items.frame(session, 200, {timerInDock: true});
  const [cloaked] = items.native(pin(), effect);
  assert.equal(effect.seconds, 12);
  assert.equal(cloaked.label.content, '我');
  assert.match(cloaked.iconPath, /fix-cloak\.png$/);
  const [quiet] = items.native(pin(), items.frame({...session, kind: 'quiet'}, 1200, {timerInDock: true}));
  assert.equal(quiet.label.content, '我');
  assert.ok(quiet.alpha > 0 && quiet.alpha < 1);
  assert.equal(quiet.rotate, 60);
  assert.equal(items.frame(session, 12200, {timerInDock: true}), null);
  assert.equal(items.native(pin(), items.frame(session, 200))[0].label.content, '我 · 12s');
});
