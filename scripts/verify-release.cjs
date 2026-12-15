'use strict';
// Verify the maintained checkout, without staging, publishing or changing tracked build output.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),api=path.join(root,'cat-mouse-server');
const ui=path.join(api,'organizer-ui');
const out=path.resolve(process.argv[2]||path.join(root,'../reports','release-'+Date.now()));
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
function checkDb(key,name){
  const u=new URL(process.env[key]||'http://invalid');
  assert.ok(u.hostname==='127.0.0.1'&&/^postgres(ql)?:$/.test(u.protocol)&&!u.search&&!u.hash&&name.test(u.pathname),
    key+' must be a local isolated PostgreSQL test database');
}
checkDb('DATABASE_URL',/^\/catmouse_verify_[0-9_]+$/);
checkDb('ROOM_IDLE_TEST_DATABASE_URL',/^\/[a-z0-9_]+_organizertest$/);
assert.ok(!out.toLowerCase().startsWith(root.toLowerCase()+path.sep)&&out!==root,'Use an output folder outside the checkout');
fs.mkdirSync(out,{recursive:true});
const commit=git('rev-parse','HEAD'),dirty=Boolean(git('status','--porcelain'));
const startedAt=new Date().toISOString();
const env={...process.env,NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',HOST:'127.0.0.1',
  RELEASE_COMMIT:dirty?'':commit,RELEASE_BUILT_AT:startedAt};
function run(name,args,cwd=root,cmd=process.execPath,environment=env){
  const result=spawnSync(cmd,args,{cwd,env:environment,encoding:'utf8',maxBuffer:16*1024*1024,windowsHide:true});
  const log=(result.stdout||'')+(result.stderr||'');
  fs.writeFileSync(path.join(out,name),log);
  if(result.error) throw result.error;
  if(result.status!==0) throw Error('Failed, see '+path.join(out,name));
  console.log('PASS',name);
  return log;
}
function fingerprint(base,files){
  const hash=crypto.createHash('sha256');
  for(const f of files.sort()){
    const bytes=fs.readFileSync(path.join(base,f));
    hash.update(f.split(path.sep).join('/')+'\0'+bytes.length+'\0').update(bytes);
  }
  return hash.digest('hex');
}
function tree(dir){
  return fs.readdirSync(dir,{recursive:true}).filter(f=>fs.statSync(path.join(dir,f)).isFile());
}
const budget=require('./check-package-budget.cjs');
function identify(){
  const sizes=budget.check(budget.scan(root));
  const inputs=['package.json','package-lock.json',...['shared','v2'].flatMap(d=>tree(path.join(api,d)).map(f=>path.join(d,f)))];
  return {commit,dirty,startedAt,
    frontend:{version:fs.readFileSync(path.join(root,'pages/index/index.wxml'),'utf8').match(/>v(\d+\.\d+\.\d+)</)[1],
      sha256:fingerprint(root,sizes.files.map(f=>f.file))},
    backend:{version:require('../cat-mouse-server/package.json').version,sha256:fingerprint(api,inputs)},
    packageBytes:sizes.rawLocalBytes};
}
const manifest=identify();
if(process.env.WECHAT_COMPILER_DIR){
  run('templates.log',['scripts/check-wx-templates.cjs',path.join(out,'templates.json')]);
}
const tests=run('suite.tap',['--test','--test-concurrency=4','cat-mouse-server/v2/*.test.js','cat-mouse-server/v2/*.test.cjs','scripts/test-*.cjs']);
assert.match(tests,/# fail 0\b/);
assert.match(tests,/# skipped 0\b/);
run('acceptance.log',['cat-mouse-server/v2/acceptance.cjs',path.join(out,'acceptance.json')]);
run('restore.log',['cat-mouse-server/v2/restore-drill.cjs',path.join(out,'restore.json')]);
run('pack.log',['scripts/check-package-budget.cjs','--check','--output='+path.join(out,'package.json')]);
run('alerts.log',['-B','-m','unittest','discover','-s','cat-mouse-server/ops/mail-alerts','-p','test_*.py','-v'],root,process.env.PYTHON||'python');
const dist=fs.mkdtempSync(path.join(out,'organizer-'));
const production={...process.env,NODE_ENV:'production'};
run('vue.log',['node_modules/vue-tsc/bin/vue-tsc.js','--noEmit'],ui,process.execPath,production);
run('build.log',['node_modules/vite/bin/vite.js','build','--outDir',dist],ui,process.execPath,production);
const shipped=path.join(api,'v2/organizer/web/map-app');
const webHash=fingerprint(dist,tree(dist));
assert.equal(webHash,fingerprint(shipped,tree(shipped)),'Working tree organizer bundle differs from source. Rebuild before release.');
assert.deepEqual(identify(),manifest,'Source changed during checks. Run again.');
assert.equal(git('rev-parse','HEAD'),commit);
const acceptance=JSON.parse(fs.readFileSync(path.join(out,'acceptance.json'),'utf8'));
const report={...manifest,serverRelease:acceptance.release,templatesVerified:!!process.env.WECHAT_COMPILER_DIR,
  organizerSHA256:webHash,passed:Number(tests.match(/# pass (\d+)/)[1]),
  verifiedAt:new Date().toISOString(),uploaded:false,deployed:false};
fs.writeFileSync(path.join(out,'verified.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify(report));
