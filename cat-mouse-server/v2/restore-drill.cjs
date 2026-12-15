'use strict';
// Local disposable PostgreSQL only. Clone the isolated acceptance DB; never purge the source.
const {Client}=require('pg');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const crypto=require('node:crypto');
const tracks=require('./tracks');
async function run(){
  const url=new URL(process.env.DATABASE_URL);
  assert.equal(process.env.NODE_ENV,'test');
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal(url.search,'');
  assert.match(url.pathname,/^\/catmouse_verify_[0-9_]+$/);
  const source=url.pathname.slice(1),clone='drill_'+crypto.randomBytes(8).toString('hex');
  const connect=async name=>{
    const u=new URL(url);u.pathname='/'+name;
    const db=new Client({connectionString:u.toString()});
    await db.connect();return db;
  };
  const count=async db=> (await db.query(`SELECT
    (SELECT count(*)::int FROM match_results) AS results,
    (SELECT count(*)::int FROM match_track_points) AS points,
    (SELECT count(*)::int FROM match_capture_sites) AS sites,
    (SELECT count(*)::int FROM commands) AS receipts`)).rows[0];
  const read=async db=>(await db.query('SELECT result FROM match_results ORDER BY match_id')).rows;
  const from=await connect(source);
  let baseline,archived;
  try{ baseline=await count(from);archived=await read(from); }finally{await from.end();}
  assert.ok(baseline.results>0&&baseline.points>0&&baseline.sites>0&&baseline.receipts>0);
  const admin=await connect('postgres');
  let copy,created=false;
  try{
    await admin.query('CREATE DATABASE '+clone+' TEMPLATE '+source);
    created=true;
    copy=await connect(clone);
    assert.deepEqual(await read(copy),archived);
    assert.deepEqual(await count(copy),baseline);
    const after=Math.max(...archived.map(r=>Number(r.result.endedAt)))+tracks.RETENTION_MS+1;
    const expired={...baseline,points:0,sites:0};
    await copy.query('BEGIN');
    await tracks.purge(copy,after);
    assert.deepEqual(await count(copy),expired);
    await copy.query('ROLLBACK');
    assert.deepEqual(await count(copy),baseline);
    await tracks.purge(copy,after);
    assert.deepEqual(await count(copy),expired);
    assert.deepEqual(await read(copy),archived);
    const original=await connect(source);
    try{assert.deepEqual(await count(original),baseline);}finally{await original.end();}
    return {status:'PASS',method:'PostgreSQL isolated template clone',counts:baseline,afterExpiry:expired,rollbackVerified:true,allResultsIdentical:true,sourceUnchanged:true};
  }finally{
    if(copy)await copy.end();
    if(created)await admin.query('DROP DATABASE '+clone);
    await admin.end();
  }
}
run().then(r=>{
  if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(r,null,2));
  console.log(JSON.stringify(r));
}).catch(e=>{console.error('Local restore drill failed',e.code||e.name);process.exitCode=1;});
