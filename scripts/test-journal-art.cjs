'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {scan} = require('./check-package-budget.cjs');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file));
const files = new Map(scan(root).files.map(f => [f.file, f.package]));

function png(file, group) {
  assert.equal(files.get(file), group, 'Missing packaged artwork: ' + file);
  const bytes = read(file);
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
  assert.ok([4, 6].includes(bytes[25]) || bytes.includes('tRNS'), 'Missing alpha: ' + file);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

test('Guide B and control B have a transparent atlas with a crop for each displayed icon', () => {
  const [width, height] = png('assets/sdv-v1/trail-icons.png', 'main');
  assert.equal(width, height);
  assert.equal(width % 8, 0, 'four full cells or eight half cells per row');
  const templates = ['components/rules-guide/rules-guide', 'components/sdv-modal/sdv-modal', 'pages/map/map'];
  const source = templates.map(name => read(name + '.wxml').toString()).join('\n');
  const icons = new Set([...source.matchAll(/<trail-icon\b[^>]*kind="([^"]+)"/g)].map(m => m[1]));
  const styles = read('components/trail-icon/trail-icon.wxss').toString();
  for (const name of ['pals', 'start', 'vision', 'supply', 'safety', 'hide', 'chase', 'scan', 'win', 'pause', 'sand']) {
    assert.ok(icons.has(name), 'Missing illustration ' + name);
  }
  for (const icon of icons) {
    if (icon !== 'flag') assert.ok(styles.includes('.sprite-' + icon + '{'), 'Unknown atlas cell ' + icon);
  }
});

test('Safety B and item book A keep their full artwork in room-tools, with live sign text', () => {
  const {ITEMS} = require('../room-tools/utils/item-rehearsal');
  const safety = read('room-tools/pages/safety/safety.wxml').toString();
  const names = [
    'rings', 'whistle', 'underline', 'boundary', 'road', 'stop', 'help', 'garden',
    'location', 'profile', 'tracks', 'permissions', 'down',
    ...Object.keys(ITEMS), 'cat', 'mouse', 'timer', 'replay'
  ];
  for (const name of names) png('room-tools/assets/journal/' + name + '.png', 'room-tools');
  for (const caption of ['留在边界内', '避开车道和水边', '遇险先到安全处']) {
    assert.ok(safety.includes('<text>' + caption + '</text>'));
  }
  assert.doesNotMatch(read('components/safety-copy/safety-copy.wxml').toString(), /room-tools\//);
});
