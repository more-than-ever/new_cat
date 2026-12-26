'use strict';

// A seamless 48px tile, shown at 2x in the margin of the spring journal.
// Inline once for the main package and all subpackages, without network requests.
const fs = require('node:fs');
const path = require('node:path');
const {squareTile} = require('./pixel-tile.cjs');
function meadow() {
  const palette = ['000000', '2a7726', '378326', '4d9924', '5eac20', '76bd22',
    '92cf2b', 'abd833', 'c7e73b', 'f49412', 'ffc019', 'ffe23e', 'ffffe9', 'e7fba3'];
  const n = 48;
  const pixels = Buffer.alloc(n*n,4);
  function put(x,y,i) {
    pixels[((y+n)%n)*n+((x+n)%n)] = i;
  }
  let state = 116;
  function roll(max) {
    state = (Math.imul(state,1664525)+1013904223)>>>0;
    return Math.floor(max*state/4294967296);
  }
  // Alternate shade and sun in patches rather than per-pixel noise.
  for(let i=0;i<60;i++){
    const x=roll(n), y=roll(n), shade=3+roll(4), r=2+roll(5);
    for (let dy=-2;dy<=2;dy++){
      const w=r-2*Math.abs(dy);
      for(let dx=-w;dx<=w;dx++) put(x+dx-dy,y+dy,shade);
    }
  }
  function stamp(x,y,sprite,colours){
    sprite.forEach((row,j)=>[...row].forEach((key,i)=>{
      if(key!=='.')put(x+i,y+j,colours[+key]);
    }));
  }
  const blades=['0.....1','10.2.1.','.10.21.','..110..'];
  const tips=['2...','.10.','..1.'];
  for(let i=0;i<118;i++){
    const shade=2+roll(4);
    stamp(roll(n),roll(n),i%3?tips:blades,[shade,shade+1,shade+2]);
  }
  const leaf=['000....00','.110..01.','..21421..','...232...','...232...'];
  const bloom=['..22..','.2222.','220022','110011','.1111.','..33..'];
  for(const [x,y,white] of [[10,10,true],[29,32,false],[40,4,false],[4,39,true]]){
    stamp(x-1,y+4,leaf,[6,5,2,1,3]);
    stamp(x,y,bloom,white?[10,13,12,7]:[9,10,11,9]);
  }
  return squareTile(n,palette,pixels);
}

// Nine-slice rim. Only the corners contain a pin. The centre stays
// transparent so long pages, scrolling lists and maps can share one edge.
function rim() {
  const n=48, pixels=Buffer.alloc(n*n);
  const palette=['000000','54230d','843a0a','b8550c','f49217','ffc631','ffe379','fffbce'];
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const a=Math.min(x,n-1-x), b=Math.min(y,n-1-y);
    const inside=(i)=>a>=i && b>=i && (a>=4+i || b>=7+i) && (a>=8+i || b>=3+i);
    const lit=(a<b?x:y)<n/2;
    let c=inside(9)?0:inside(7)?2:inside(5)?(lit?5:4):inside(3)?(lit?7:3):inside(2)?3:inside(0)?1:0;
    // Solid brass caps sit between the two stepped borders.
    if(a<19 && b<19 && inside(5) && (a<16 || b<16)){
      const edge=Math.max(a,b);
      c= Math.min(a,b)>=7 && (edge>=17 || a>=14&&b>=14)?2:edge>=16?4:5;
      if((a>=7&&a<=14&&b>=9&&b<=12)||(a>=9&&a<=12&&b>=7&&b<=14)) c=2;
      if(a>=9&&a<=12&&b>=9&&b<=12)c=a<=10&&b<=10?7:6;
    }
    pixels[n*y+x]=c;
  }
  return squareTile(n,palette,pixels);
}

function build(check) {
  const target=path.resolve(__dirname,'../utils/journal.wxss');
  const current=fs.readFileSync(target,'utf8');
  let expected=current;
  for(const [name,generate] of [['sdv-grass',meadow],['brass-rim',rim]]){
    const rule=new RegExp('--'+name+':url\\("[^"]*"\\)');
    if(!rule.test(expected))throw new Error('Missing '+name);
    const value='--'+name+':url("data:image/png;base64,'+generate().toString('base64')+'")';
    expected=expected.replace(rule,value);
    console.log(name,value.length,'bytes of WXSS');
  }
  if(check && expected!==current)throw new Error('Regenerate the journal textures');
  if(!check && expected!==current)fs.writeFileSync(target,expected);
}
if(require.main===module)build(process.argv.includes('--check'));
module.exports={meadow,rim};
