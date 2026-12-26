'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {preview,drawArt,bounds}=require('../../utils/result-route');
const camera=require('../../utils/venue-camera');
const lake=require('../../utils/venue-catalog').get('xuanwu-v4');

const point=(n,extra={})=>({lat:32.07323-n*.0001,lng:118.79250+n*.0001,accuracy:6,phase:'CHASING',
  segment:1,sampledAt:1000*(n+1),recordedAt:1000*(n+1)+200,...extra});
const self=(points=[point(0),point(1)])=>({schema:'tracks-v1',coordinateSystem:'gcj02',matchId:'one',scope:'self',
  expiresAt:Date.now()+60000,players:[{id:'me',points}]});
const show=(data,map)=>preview(data,'me','one',map);

test('the report cannot draw someone else, another round, all-member data, or expired records',()=>{
 const a=self();
 for(const delta of [{schema:'unknown'},{scope:'all'},{matchId:'two'},{coordinateSystem:'wgs84'},
   {expiresAt:Date.now()-1},{expiresAt:null},{players:null},{players:[...a.players,...a.players]},
   {players:[{id:'guest',points:[point(0)]}]},{players:[{id:'me',points:{}}]}]){
    assert.equal(show({...a,...delta},lake),null);
 }
 for(const points of [[],[null],[point(1,{accuracy:151})],[point(1,{lat:Infinity})]])assert.equal(show(self(points)),null);
 assert.equal(show(self([point(1,{accuracy:150})])).single,true);
});

test('native report lines split on rejected GPS, stale samples, a phase transition or a pause',()=>{
 const a=self([point(0),point(1),point(2,{accuracy:151}),point(3),point(4),point(5,{phase:'HIDING'}),
   point(6,{phase:'HIDING'}),point(7,{segment:3}),point(8,{segment:3}),point(21,{segment:3}),point(22,{segment:3})]);
 const view=show(a);
 assert.deepEqual(view.lines.map(l=>l.points.length),[2,2,2,2,2]);
 assert.deepEqual(view.fit,bounds([a.players[0].points]));
 assert.equal(view.dots[0].latitude,point(0).lat);
 assert.equal(view.dots[1].longitude,point(22).lng);
 assert.equal(view.art,null);
 assert.equal(view.single,false);
 assert.deepEqual(bounds([]),[]);
 assert.deepEqual(bounds([[point(0)]]),[]);
});

test('a misaligned image can only fall back to native, never pin an unrelated place onto a school',()=>{
 const points=[point(0),point(1,{lat:30,lng:120})];
 for(const map of [lake,{nativeOnly:true},null]){
   const r=show(self(points),map);
   assert.equal(r.art,null);
   assert.equal(r.lines[0].points[1].longitude,120);
   assert.equal(r.lines[0].points[1].latitude,30);
 }
});

test('the journal shows the complete calibrated route at several sizes without connecting separate segments',()=>{
 const a=self([[32.073,118.7925],[32.0711,118.7948],[32.0704,118.7939],[32.0711,118.7914]]
  .map(([lat,lng],i)=>point(i,{lat,lng,segment:i<2?1:2})));
 const {art}=show(a,lake);
 assert.equal(art.paths.length,2);
 for(const [width,height] of [[266,240],[332,258],[372,315],[555,240],[280,377]]){
  const fit=camera.fitCover(width,height,lake.width,lake.height);
  const drawing=drawArt(art,{width,height},fit,camera.MAX_SCALE);
  const pan=camera.boundCamera(width,height,fit.width,fit.height,drawing.camera,
   Math.min(1,width/fit.width,height/fit.height),camera.panPadding(width,height));
  for(const path of art.paths)for(const pair of path){
   const [x,y]=pair.split(' ').map(Number);
   const dx=pan.x+x/ art.width*fit.width*pan.scale,dy=pan.y+y/art.height*fit.height*pan.scale;
   assert.ok(dx>7&&dx<width-7,'x = '+dx);
   assert.ok(dy>7&&dy<height-7,'y = '+dy);
  }
  const svg=decodeURIComponent(drawing.src.split(',')[1]);
  assert.equal(svg.match(/<circle /g).length,2);
  assert.equal(svg.match(/M\d/g).length,4);
  assert.doesNotMatch(svg,/NaN|Infinity/);
 }
});

test('a full day of samples has a bounded preview, the export and native fit keep the full extent',()=>{
 const points=Array.from({length:43200},(_,i)=>point(i,{lat:31+(i%100)*.0001,lng:i===221?119:118}));
 const view=show(self(points));
 assert.ok(view.lines[0].points.length<=481);
 assert.equal(points.length,43200);
 assert.equal(view.fit[1].longitude,119);
 assert.equal(view.lines[0].points.at(-1).latitude,points.at(-1).lat);
});
