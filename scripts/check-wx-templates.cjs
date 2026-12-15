const fs=require('fs'),path=require('path'),cp=require('child_process');
const root=path.resolve(__dirname,'..'), app=JSON.parse(fs.readFileSync(path.join(root,'app.json'))),pages=[...app.pages,...app.subPackages.flatMap(g=>g.pages.map(p=>g.root+'/'+p))], components=fs.readdirSync(path.join(root,'components')).filter(n=>fs.existsSync(path.join(root,'components',n,n+'.wxml'))).map(n=>'components/'+n+'/'+n),base=process.env.WECHAT_COMPILER_DIR;
if(!base||!process.argv[2])throw Error('Set WECHAT_COMPILER_DIR and pass the path for the output log');
let results=[];
for(const type of ['wxml','wxss']) {let entries=[...pages,...components].map(p=>p+'.'+type); if(type==='wxss')entries.unshift('app.wxss');
 for(const entry of entries) {const graph=new Set([entry]); if(type==='wxss'){let visit=f=>{let s=fs.readFileSync(path.join(root,f),'utf8'); for(const [,n] of s.matchAll(/@import\s+["']([^"']+)["']/g)){let a=path.posix.normalize(path.posix.join(path.posix.dirname(f),n));if(!graph.has(a)){graph.add(a);visit(a)}}};visit(entry)}
 let r=cp.spawnSync(path.join(base,type==='wxml'?'wcc.exe':'wcsc.exe'),[...graph],{cwd:root,encoding:'utf8',maxBuffer:16*1024*1024});results.push({entry,status:r.status,error:r.stderr||r.error?.message||''}); }
}
fs.writeFileSync(process.argv[2],JSON.stringify(results,null,2));let failed=results.filter(r=>r.status!==0);console.log(JSON.stringify({entries:results.length,failed},null,2));if(failed.length)process.exitCode=1;
