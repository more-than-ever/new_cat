'use strict';
// Build the three offline rehearsal backgrounds from the same GCJ-02 OSM
// geometry as the organizer. No tiles, API keys or player positions are baked in.
// Coordinates are metres from each sample's centre. The UI scales the entire
// square (including rings and marker anchors) as one movable view.
const fs = require('node:fs');
const path = require('node:path');
const {crc32, deflateSync} = require('node:zlib');
const samples = require('../room-tools/pages/supply-preview/samples');
const files = ['xuanwu-v4', 'seu-sipailou-v1', 'seu-jiulonghu-v1'];
const width = 600;
const palette = [
  '000000', // transparent overlay
  '91c74a','9dd557','addc62','bde571','81bf3c','6da634','d8e88c',
  '13afe3','13c4ec','5addf3','c1fafd','fff1b1','fcd481','d6a065','ad6c45',
  '286131','3d832d','53a536','78c32f','a9dc34','ddea5b','164c37','ecfdb0',
  '964132','cd5734','ee8045','fcab53','ffc36a','823c35','fce5a7','fff6ce',
  'cbcb83','71cb81','ddede0','a67550','e89b34','ffcc53','fdfbe4','8c6137',
  '0768a5','109adc','55d6ff','95d75e','bd7734','fda844','fff595','edfff9',
];
function chunk(type, data) {
  const head = Buffer.alloc(8), footer = Buffer.alloc(4);
  head.writeUInt32BE(data.length); head.write(type, 4);
  footer.writeUInt32BE(crc32(data, crc32(head.subarray(4))));
  return Buffer.concat([head,data,footer]);
}
function png(pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(width,4);
  header[8] = 8; header[9] = 3;
  const scanlines = Buffer.alloc(width * (width+1));
  for (let y=0;y<width;y++) pixels.copy(scanlines, y*(width+1)+1, y*width, (y+1)*width);
  return Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR',header), chunk('PLTE',Buffer.from(palette.join(''),'hex')),
    chunk('tRNS',Buffer.from([0])), chunk('IDAT',deflateSync(scanlines,{level:9})),chunk('IEND',Buffer.alloc(0))
  ]);
}
function render(venue, index) {
  const map = require('../cat-mouse-server/v2/organizer/web/venues/'+files[index]+'.json');
  if (map.crs !== 'gcj02' || venue.venueRadius !== 270) throw new Error('Unexpected rehearsal coordinates');
  const scale = 111195 * Math.cos(venue.lat * Math.PI/180);
  const project = ([lng,lat]) => [width/2+(lng-venue.lng)*scale,width/2-(lat-venue.lat)*111195];
  const features = map.features.filter(f=>f.rings?.length).map(f => {
    const rings=f.rings.map(r=>r.map(project)), points=rings.flat();
    const x=points.map(p=>p[0]), y=points.map(p=>p[1]);
    return {kind:f.k, rings, left:Math.min(...x), right:Math.max(...x), top:Math.min(...y), bottom:Math.max(...y)};
  }).filter(f=>f.right>=-12 && f.left<=width+12 && f.bottom>=-12 && f.top<=width+12);
  const ofKind = (...keys) => features.filter(f=>keys.includes(f.kind));
  let seed=3921+index, pixels=Buffer.alloc(width*width,3);
  const random = () => ((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
  function dot(x,y,ink) {if(x>=0 && x<width && y>=0 && y<width) pixels[y*width+x]=ink;}
  function box(x,y,w,h,ink) {
    for(let i=y;i<y+h;i++) for(let j=x;j<x+w;j++)dot(j,i,ink);
  }
  function disc(x,y,r,ink) {
    const x0=Math.round(x),y0=Math.round(y);
    for(let j=-r;j<=r;j++) for(let i=-r;i<=r;i++) if(i*i+j*j<=r*r)dot(x0+i,y0+j,ink);
  }
  function stroke(lines, r, ink) {
    for(const line of lines) for(let i=1;i<line.length;i++) {
      const [x,y]=line[i-1], [u,v]=line[i];
      if(Math.min(x,u)>width+r||Math.max(x,u)<-r||Math.min(y,v)>width+r||Math.max(y,v)<-r)continue;
      const n=Math.max(1,Math.ceil(Math.hypot(u-x,v-y)));
      for(let s=0;s<=n;s++) disc(x+(u-x)*s/n,y+(v-y)*s/n,r,ink);
    }
  }
  // Even/odd scan conversion keeps islands and courtyards unpainted.
  function paint({rings,top,bottom}, ink) {
    for(let y=Math.max(0,Math.ceil(top)); y<=Math.min(width-1,Math.floor(bottom)); y++) {
      const xs=[];
      for(const ring of rings) for(let i=0,j=ring.length-1;i<ring.length;j=i++) {
        const [ax,ay]=ring[i],[bx,by]=ring[j];
        if((ay>y)!==(by>y))xs.push(ax+(bx-ax)*(y-ay)/(by-ay));
      }
      xs.sort((a,b)=>a-b);
      for(let i=0;i+1<xs.length;i+=2) {
        const l=Math.max(0,Math.ceil(xs[i])),r=Math.min(width,Math.ceil(xs[i+1]));
        if (l<r)pixels.fill(ink,y*width+l,y*width+r);
      }
    }
  }
  for(const f of ofKind('land'))paint(f,4);
  for(const f of ofKind('green'))paint(f,2);
  for(const f of ofKind('water','stream')){
    stroke(f.rings,6,12);stroke(f.rings,4,10);stroke(f.rings,3,9);
    if(f.kind==='water')paint(f,8);
  }
  for(const f of ofKind('island')){stroke(f.rings,4,11);stroke(f.rings,3,12);paint(f,2);}
  const ground=Buffer.from(pixels);
  for(let i=0;i<9500;i++) {
    const x=Math.floor(random()*width),y=Math.floor(random()*width),c=ground[y*width+x];
    if(c===8){
      const len=2+Math.floor(7*random());
      box(x,y,len,1,9);if(random()<.19)box(x+2,y-1,len-1,1,10);
      if(random()<.10){box(x,y,3,1,11);box(x+3,y-1,2,1,11);}
    }else if(c<=4){
      const shade=random()<.55?c-1:c+1;
      box(x,y,2+Math.floor(random()*6),1+Math.floor(random()*3),shade);
      if(random()<.1) {box(x,y,1,2,5);box(x+2,y-1,1,2,5);dot(x+1,y,23);}
    }
  }
  function tree(x,y,s){
    box(x-3*s,y,8*s,s,6);box(x-2*s,y+s,6*s,s,6);
    box(x-s,y-2*s,2*s,3*s,15);box(x-s,y-2*s,s,2*s,14);
    disc(x,y-4*s,s*4,22);
    disc(x+s,y-4*s,s*3,16);disc(x-s,y-6*s,s*3,17);disc(x+s,y-7*s,s*2,18);
    disc(x-s,y-8*s,s*2,19);box(x-2*s,y-9*s,2*s,s,20);box(x-3*s,y-6*s,s*2,s,20);
    box(x-2*s,y-5*s,s*2,s,18);box(x+s,y-5*s,s,s,19);box(x-2*s,y-9*s,s,s,21);
  }
  const trees=[];
  for(let i=0;i<1550;i++){
    const x=Math.floor(random()*width),y=Math.floor(random()*width);
    const c=ground[y*width+x];
    if(c>4||random()>(c===2 ? .85 : .38))continue;
    trees.push([x,y,random()<.37?1:2]);
  }
  trees.sort((a,b)=>a[1]-b[1]).forEach(t=>tree(...t));
  for(const f of ofKind('sport')) {paint(f,33);stroke(f.rings,1,34);}
  for(const f of ofKind('building')){
    stroke(f.rings,3,15);stroke(f.rings,2,30);stroke(f.rings,1,24);paint(f,26);
    const mid=Math.round((f.left+f.right)/2);
    for(let y=Math.max(0,Math.ceil(f.top));y<f.bottom&&y<width;y++)
      for(let x=Math.max(0,Math.ceil(f.left));x<f.right&&x<width;x++){
        if(pixels[y*width+x]!==26)continue;
        const d=x-mid+Math.round((y-(f.top+f.bottom)/2)*.2);
        dot(x,y,Math.abs(d)<=1?28:d>0?(y%6===1?24:25):(y%6===1?26:27));
      }
  }
  for(const f of ofKind('wall')){stroke(f.rings,4,39);stroke(f.rings,2,14);}
  for(const [kind,r] of [['path',2],['road',4],['artery',7]]){
    const lines=ofKind(kind).flatMap(f=>f.rings);
    stroke(lines,r+1,14);stroke(lines,r,30);stroke(lines,r-1,31);
  }
  const base=png(pixels);
  pixels=Buffer.alloc(width*width);
  const main=venue.mainRoads.map(l=>l.map(project)), walk=venue.roads.map(l=>l.map(project));
  stroke(main,7,38);stroke(main,5,39);stroke(main,4,44);stroke(main,2,45);
  stroke(walk,5,38);stroke(walk,4,40);stroke(walk,2,41);stroke(walk,1,42);
  return [base,png(pixels)];
}
function build(check) {
  if (files.length!==samples.length) throw new Error('Missing supply geometry');
  for(const [i,v] of samples.entries()){
    const layers=render(v,i);
    layers.forEach((buffer,j)=>{
      const output=path.resolve(__dirname,'../room-tools/assets/supply-'+i+(j?'-roads':'')+'.png');
      if (check) {
        if (!fs.readFileSync(output).equals(buffer))throw new Error('Regenerate '+output);
      } else fs.writeFileSync(output,buffer);
    });
    console.log(v.name, layers.map(layer=>layer.length).join(' + '),'bytes');
  }
}
if (require.main===module) build(process.argv.includes('--check'));
module.exports = {render};
