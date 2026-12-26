'use strict';
// A report is private. Only a validated self response may supply the preview.
// The full track and export keep all samples. The small map has a bounded payload.
const {usableSegments}=require('./track-export');
const native=p=>({latitude:p.lat,longitude:p.lng});
function bounds(parts){
 let north=-90,south=90,east=-180,west=180;
 for(const part of parts)for(const p of part){
  north=Math.max(north,p.lat);south=Math.min(south,p.lat);
  east=Math.max(east,p.lng);west=Math.min(west,p.lng);
 }
 return north<south||east===west&&north===south?[]:[
  {latitude:north,longitude:west},{latitude:south,longitude:east}
 ];
}
function compact(parts){
 // Disconnected fragments stay disconnected, even with a very long recording.
 const count=parts.reduce((n,p)=>n+p.length,0);
 const stride=Math.max(1,Math.ceil(count/480));
 const skip=Math.max(1,Math.ceil(parts.length/180));
 return parts.filter((_,i)=>i%skip===0||i===parts.length-1)
  .map(a=>a.filter((_,i)=>i%stride===0||i===a.length-1));
}
function artFrame(parts,map,registration){
 const osm=require('./osm-art-registration'),geo=require('./geo-registration');
 let l=1,t=1,r=0,b=0;
 const paths=[];
 for(const part of parts){
  const line=[];
  for(const p of part){
   const q=registration?geo.project(p,registration,map.id):osm.project(p,'gcj02',map.id);
   if(!q||![q.u,q.v].every(k=>Number.isFinite(k)&&k>=0&&k<=1))return null;
   l=Math.min(l,q.u);r=Math.max(r,q.u);t=Math.min(t,q.v);b=Math.max(b,q.v);
   line.push(Math.round(q.u*map.width)+' '+Math.round(q.v*map.height));
  }
  paths.push(line);
 }
 return {l,r,t,b,paths,width:map.width,height:map.height};
}
function drawArt(frame,viewport,fit,maxScale){
 const {l,r,t,b,paths,width,height}=frame;
 const scale=Math.min(maxScale,viewport.width*.78/(Math.max(.001,r-l)*fit.width),
  viewport.height*.78/(Math.max(.001,b-t)*fit.height));
 const camera={x:(viewport.width-(l+r)*fit.width*scale)/2,y:(viewport.height-(t+b)*fit.height*scale)/2,scale};
 const px=width/(fit.width*scale);
 const d=paths.map(p=>'M'+p.join('L')+(p.length===1?'l.01 0':'')).join('');
 const dot=(xy,c)=>{const [x,y]=xy.split(' ');return '<circle cx="'+x+'" cy="'+y+'" r="'+6*px+'" stroke="#fff9dc" stroke-width="'+2*px+'" fill="'+c+'"/>';};
 const last=paths[paths.length-1];
 const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+width+' '+height+'" fill="none" stroke-linejoin="round" stroke-linecap="round">'+
  '<path stroke="#fff9dd" stroke-width="'+7*px+'" d="'+d+'"/><path stroke="#c44913" stroke-width="'+3.8*px+'" d="'+d+'"/>'+
  dot(paths[0][0],'#2e8a45')+dot(last[last.length-1],'#bc341e')+'</svg>';
 return {camera,src:'data:image/svg+xml,'+encodeURIComponent(svg)};
}
function preview(data,viewer,id,map,registration){
 if(!viewer||!id||data?.schema!=='tracks-v1'||data.matchId!==id||data.scope!=='self'||data.coordinateSystem!=='gcj02'||
    !Array.isArray(data.players)||data.players.length!==1||data.players[0]?.id!==viewer||
    !Array.isArray(data.players[0].points)||!Number.isFinite(data.expiresAt)||data.expiresAt<=Date.now())return null;
 const raw=usableSegments(data.players[0].points);
 if(!raw.length)return null;
 const parts=compact(raw),last=parts[parts.length-1],start=native(parts[0][0]),end=native(last[last.length-1]);
 const art=map&&!map.nativeOnly&&map.width&&map.height?artFrame(parts,map,registration):null;
 const base={id,until:data.expiresAt,art,single:!parts.some(p=>p.length>1)};
 if(art)return base;
 const lines=parts.filter(p=>p.length>1).map(p=>({points:p.map(native),width:4,color:'#c44913',borderColor:'#fff9dd',borderWidth:2}));
 const dot=(p,c)=>({...p,radius:4,strokeWidth:2,color:'#fff9dd',fillColor:c});
 return {...base,lines,center:start,fit:bounds(raw),dots:[dot(start,'#2e8a45'),dot(end,'#bc341e')]};
}
module.exports={preview,drawArt,bounds};
