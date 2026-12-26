'use strict';
// Render static number glyphs for native <map>. No web fonts or network at runtime.
// Run with Node >=22.2 after changing the pixel font or the vertex cap.
const fs = require('node:fs'), path = require('node:path');
const {crc32,deflateSync}=require('node:zlib');
const out=path.resolve(__dirname,'../field-editor/assets/vertices');
const digits=[
 ['111','101','101','101','111'],['010','110','010','010','111'],
 ['111','001','111','100','111'],['111','001','111','001','111'],
 ['101','101','111','001','001'],['111','100','111','001','111'],
 ['111','100','111','101','111'],['111','001','010','010','010'],
 ['111','101','111','101','111'],['111','101','111','001','111']
];
function uint(n) {
 const b=Buffer.alloc(4);
 b.writeUInt32BE(n);
 return b;
}
function chunk(name,bytes) {
 const payload=Buffer.concat([Buffer.from(name),bytes]);
 return Buffer.concat([uint(bytes.length),payload,uint(crc32(payload))]);
}
function marker(n){
 const size=36, wide=String(n).length>1;
 const pixels=Buffer.alloc(size*(1+size*4));
 const cream=0xfff9deff,green=0x235a20ff,ink=0x193c1aff;
 const dot=(x,y,c)=>pixels.writeUInt32BE(c,y*(1+size*4)+1+x*4);
 for(let y=0;y<size;y++)for(let x=0;x<size;x++){
  const r=Math.hypot(x-17.5,y-17.5);
  if(r<=15.8)dot(x,y,r<12.1?cream:r<14.6?green:cream);
 }
 for (const [i,c] of [...String(n)].entries()){
  const width=wide?2:3;
  for(let y=0;y<15;y++)for(let x=0;x<width*3;x++){
   if(digits[+c][Math.floor(y/3)][Math.floor(x/width)]==='1')dot((wide?11:14)+8*i+x,y+10,ink);
  }
 }
 const header=Buffer.concat([uint(size),uint(size),Buffer.from([8,6,0,0,0])]);
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
  chunk('IDAT',deflateSync(pixels,{level:9})),chunk('IEND',Buffer.alloc(0))]);
}
fs.mkdirSync(out,{recursive:true});
for(let i=1;i<=16;i++)fs.writeFileSync(path.join(out,i+'.png'),marker(i));
