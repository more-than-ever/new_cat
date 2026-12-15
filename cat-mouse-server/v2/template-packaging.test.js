'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {templateFiles, dependencies} = require('../../scripts/check-wx-templates.cjs');

test('template check includes shared pins and rejects missing main or subpackage pages', () => {
  const app = {pages:['main'], subPackages:[{root:'tools/', pages:['settings']}]};
  const files = ['app.wxss','main.wxml','tools/settings.wxml','board-piece/pin.wxml','main.js'].map(file => ({file}));
  const entries = templateFiles(files, app);
  assert.equal(entries.size, 4);
  assert.ok(entries.has('board-piece/pin.wxml'));
  for (const page of ['main.wxml','tools/settings.wxml']) {
    assert.throws(() => templateFiles(files.filter(f => f.file !== page), app), /Missing packaged page/);
  }
});

test('template imports resolve from the package root or relative folder and must ship', () => {
  const sources = {
    'widgets/card.wxml': '<!-- <include src="unused.wxml"/> --><import src="../pin.wxml"/><include src="/pin.wxml"/>',
    'pin.wxml': '<template name="pin"/>',
    'card.wxss': '/* @import "unused.wxss"; */ @import "./theme.wxss";',
    'theme.wxss': '@import "card.wxss";'
  };
  const files = new Set(Object.keys(sources));
  const graph = entry => dependencies(entry, files, f => sources[f]);
  assert.deepEqual(graph('widgets/card.wxml'), ['widgets/card.wxml','pin.wxml']);
  assert.deepEqual(graph('card.wxss'), ['card.wxss','theme.wxss']);
  files.delete('pin.wxml');
  assert.throws(() => graph('widgets/card.wxml'), /missing or excluded file: pin.wxml/);
});
