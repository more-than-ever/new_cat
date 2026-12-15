'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {scan} = require('./check-package-budget.cjs');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Shared templates such as board-piece/pin.wxml need not match a component folder.
function templateFiles(files, app) {
  const entries = new Set(files.map(f => f.file).filter(f => /\.(wxml|wxss)$/.test(f)));
  const pages = [...app.pages];
  for (const group of app.subPackages || app.subpackages || []) {
    for (const page of group.pages) pages.push(path.posix.join(group.root, page));
  }
  for (const page of pages) {
    if (!entries.has(page + '.wxml')) throw Error('Missing packaged page: ' + page);
  }
  return entries;
}

function dependencies(entry, files, readFile) {
  const graph = new Set();
  function visit(file) {
    if (graph.has(file)) return;
    if (!files.has(file)) throw Error(entry + ' imports missing or excluded file: ' + file);
    graph.add(file);
    const text = readFile(file);
    const imports = file.endsWith('.wxss')
      ? text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/@import\s+["']([^"']+)["']/g)
      : text.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(?:import|include)\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/g);
    for (const [, src] of imports) {
      const relative = src.startsWith('/') ? src.slice(1) : path.posix.join(path.posix.dirname(file), src);
      visit(path.posix.normalize(relative));
    }
  }
  visit(entry);
  return [...graph];
}

function main(base, output) {
  if (!base || !output) throw Error('Set WECHAT_COMPILER_DIR and pass the path for the output log');
  const entries = templateFiles(scan(root).files, JSON.parse(read('app.json')));
  const results = [];
  for (const entry of entries) {
    const binary = entry.endsWith('.wxml') ? 'wcc.exe' : 'wcsc.exe';
    const inputs = dependencies(entry, entries, read);
    const result = spawnSync(path.join(base, binary), inputs, {
      cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true
    });
    const error = result.stderr || result.error?.message || '';
    results.push({entry, inputs, status: result.status, error});
  }
  fs.writeFileSync(output, JSON.stringify(results, null, 2));
  const failed = results.filter(r => r.status !== 0);
  console.log(JSON.stringify({entries: results.length, failed}, null, 2));
  if (failed.length) process.exitCode = 1;
}

if (require.main === module) main(process.env.WECHAT_COMPILER_DIR, process.argv[2]);
module.exports = {templateFiles, dependencies};
