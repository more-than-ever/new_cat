const samples=require('./samples');
const preview=require('../../../utils/dev-preview');
const presentation=require('../../../utils/presentation');
const coord=p=>({latitude:p.lat,longitude:p.lng});
const icons='/assets/map-markers-v3/';
// The rehearsal sheets span 600 m, in the sample's GCJ-02 frame.
// Dots are exact positions. Nearby head icons spread out on little stems.
function sampleSheet(venue, layout, site) {
  const east=111195*Math.cos(venue.lat*Math.PI/180);
  const project=p=>({x:50+(p.lng-venue.lng)*east/6,y:50-(p.lat-venue.lat)*111195/6});
  const anchor=({x,y})=>'left:'+x.toFixed(4)+'%;top:'+y.toFixed(4)+'%';
  const target=site&&project(site);
  const occupied=target?[target]:[];
  const players=layout.players.map((player,i)=>{
    const point=project(player);
    let icon=point;
    for(const radius of [6.2,10.5,15,20]){
      const options=[-90,90,-45,45,-135,135,180,0].map(a=>a*Math.PI/180);
      const slot=options.map(a=>({x:point.x+Math.cos(a)*radius,y:point.y+Math.sin(a)*radius}))
        .find(p=>p.x>4&&p.x<96&&p.y>4&&p.y<96&&occupied.every(o=>Math.hypot(p.x-o.x,p.y-o.y)>7.6));
      if(slot){icon=slot;break;}
    }
    occupied.push(icon);
    const dx=icon.x-point.x,dy=icon.y-point.y;
    return {id:i+1,role:player.role,head:anchor(icon),point:anchor(point),
      stem:anchor(point)+';width:'+Math.hypot(dx,dy).toFixed(4)+'%;transform:rotate('+Math.atan2(dy,dx).toFixed(4)+'rad)'};
  });
  const options=venue.sites.filter(p=>p!==site).map(p=>({id:p.id,style:anchor(project(p))}));
  return {players,options,target:target?anchor(target):'',diameter:venue.radius/3,boundary:venue.venueRadius/3};
}
Page({
  onShareAppMessage(){return require('../../../utils/friend-share').card(this);},
 onShow(){this.setData(presentation.metrics());},
 onResize(event){this.setData(presentation.resize(event));},
 data:{mapNames:samples.map(v=>v.name),mapIndex:0,layoutIndex:0,wave:0,markers:[],circles:[],roads:[],showRoads:true,ready:false,nativeMap:false,showNotes:false},
 onLoad(){
  if(!preview.enabled()){wx.reLaunch({url:'/pages/index/index'});return;}
  this.render(0,0,0);
 },
 changeMap(e){this.render(Number(e.detail.value),0,0);},
 changeLayout(e){this.render(this.data.mapIndex,Number(e.detail.value),0);},
 next(){
  const {mapIndex,layoutIndex,wave,hasSite}=this.data;
  const count=samples[mapIndex].scenarios[layoutIndex].waves.length;
  if(hasSite&&count)this.render(mapIndex,layoutIndex,(wave+1)%count);
 },
 toggleBase(){this.setData({nativeMap:!this.data.nativeMap});},
 showNative(){this.setData({nativeMap:true});},
 toggleNotes(){this.setData({showNotes:!this.data.showNotes});},
 toggleRoads(){this.setData({showRoads:!this.data.showRoads});},
 render(mapIndex,layoutIndex,wave){
  const venue=samples[mapIndex],layout=venue?.scenarios[layoutIndex];
  if(!layout)return;
  const result=layout.waves[wave];
  const site=result&&venue.sites.find(p=>p.id===result.siteId);
  const markers=site?[{id:100+Number(site.id),...coord(site),iconPath:icons+'venue.png',
   width:34,height:34,anchor:{x:63/192,y:161/192},
   callout:{content:'本轮补给 · 候选 '+site.id,display:'BYCLICK',padding:4}}]:[];
  layout.players.forEach((p,i)=>markers.push({id:i+1,...coord(p),iconPath:icons+(p.role==='cat'?'track-cat.png':'track-mouse.png'),
   width:25,height:25,anchor:{x:.5,y:116/128},callout:{content:'模拟'+(p.role==='cat'?'猫':'鼠')+' '+(i+1),display:'BYCLICK',padding:4}}));
  const circles=[{...coord(venue),radius:venue.venueRadius,color:'#677760BB',fillColor:'#FFFFFF00',strokeWidth:1},
   ...venue.sites.filter(s=>s!==site).map(s=>({...coord(s),radius:5,color:'#27495BFF',fillColor:'#FFF9DEFF',strokeWidth:2})),
   ...(site?[{...coord(site),radius:venue.radius,color:'#A7580CFF',fillColor:'#FFA82840',strokeWidth:2}]:[])];
  const patch={mapIndex,layoutIndex,wave,ready:true,layoutNames:venue.scenarios.map(s=>s.label),label:layout.label,
   sheet:sampleSheet(venue,layout,site),waveCount:layout.waves.length,hasSite:!!site,siteId:site?.id||null,siteCount:venue.sites.length,nearest:result?.nearest??null,edge:result?.edge??null,publicCount:layout.publicCount,
   markers,circles,reason:layout.publicCount===0?'两队互不可见，本轮只按道路和上轮落点选择。':
    '按双方可见位置选点，优先让最近的人走一小段再进圈。'};
  if(!this.data.ready || this.data.mapIndex!==mapIndex){
   patch.sheetKey=[mapIndex];
   patch.latitude=venue.lat;patch.longitude=venue.lng;
   const lines=(paths,color,width)=>paths.map(line=>({points:line.map(([longitude,latitude])=>({longitude,latitude})),color,width}));
   patch.roads=[...lines(venue.mainRoads,'#BC793FFF',4),...lines(venue.roads,'#107AC1FF',3)];
   const delta=venue.venueRadius/111195;
   patch.fitPoints=[{latitude:venue.lat-delta,longitude:venue.lng-delta/Math.cos(venue.lat*Math.PI/180)},
    {latitude:venue.lat+delta,longitude:venue.lng+delta/Math.cos(venue.lat*Math.PI/180)}];
  }
  this.setData(patch);
 }
});
