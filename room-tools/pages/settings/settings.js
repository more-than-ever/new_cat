const api=require('../../../utils/v2'),presentation=require('../../../utils/presentation');
const uuid=()=> 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.floor(Math.random()*16);return(c==='x'?r:r&3|8).toString(16);});
const shareLabel=(cat,mouse)=>cat&&mouse?'猫鼠都共享':cat?'仅猫共享':mouse?'仅鼠共享':'猫鼠都不共享';
const ranges={
 hidingSeconds:{field:'hidingSeconds',title:'躲藏时间',unit:'秒',min:30,max:300,step:15,icon:'/room-tools/assets/settings-icon-grass.svg'},
 chaseMinutes:{field:'chaseMinutes',title:'追逐时间',unit:'分钟',min:3,max:60,step:1,icon:'/room-tools/assets/settings-icon-flag.svg'},
 catVisionM:{field:'catVisionM',title:'猫队视野',unit:'米',min:50,max:1000,step:50,icon:'/assets/sdv-v1/team-cat.png'},
 mouseVisionM:{field:'mouseVisionM',title:'鼠队视野',unit:'米',min:50,max:1000,step:50,icon:'/assets/sdv-v1/team-mouse.png'}
};
// Planned time uses both phases, excluding pauses or later extensions.
function plannedTime(state,patch={}){
 const {hidingSeconds,chaseMinutes,invalidNumbers}={...state,...patch};
 if(invalidNumbers?.hidingSeconds||invalidNumbers?.chaseMinutes)return '';
 const total=hidingSeconds+chaseMinutes*60;
 if(!Number.isInteger(total)||total<=0)return '';
 return Math.floor(total/60)+' 分钟'+(total%60?' '+total%60+' 秒':'');
}
function rangeFor(e){
 const key=e.currentTarget?.dataset?.field;
 return Object.prototype.hasOwnProperty.call(ranges,key)?ranges[key]:null;
}
// Pre-existing rooms can have 1–120 minute rounds. Never feed a legacy value
// into a slider that would clamp it, including when rebasing an unrelated edit.
function legacyChase(minutes){
 const {min,max}=ranges.chaseMinutes;
 return minutes<min||minutes>max?minutes:null;
}
Page({
  onShareAppMessage(){return require('../../../utils/friend-share').card(this,'room',require('../../../utils/v2'));},
 data:{roomId:'',fontScale:1,navHeight:64,themeMode:'day',nightMode:false,mouseTeamVision:false,editable:false,canEditRules:false,hidingSeconds:60,chaseMinutes:6,catVisionM:300,mouseVisionM:200,clueBufferM:200,catTeamShare:true,mouseTeamShare:true,visionShareLabel:'猫鼠都共享',capturedSpectate:false,allowLateJoin:true,dirty:false,loading:false,saving:false,loaded:false,error:'',notice:'',
  ranges,legacyMinutes:null,drag:null,invalidNumbers:{},shareExpanded:false,guideExpanded:false,supplySetup:null,supplyChecked:false,canManageSupply:false,supplyMessage:'',unsavedModalOpen:false},
 onLoad(o){this.channel=this.getOpenerEventChannel?.();this.setData({...presentation.metrics(),roomId:o.roomId||''});this.serial=0;},
 onShow(){this.active=true;this.serial++;this.returning=false;this.syncUnloadAlert(this.data.dirty);try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day';if(mode!==this.data.themeMode||n!==!!this.data.nightMode)this.setData({themeMode:mode,nightMode:n});}}catch{}this.load();},
 onHide(){this.active=false;this.serial++;this.syncUnloadAlert(false);this.setData({drag:null,loading:false,saving:false,unsavedModalOpen:false,supplySetup:null,supplyChecked:false,supplyMessage:'',canManageSupply:false});},onUnload(){this.onHide();},onResize(e){this.setData(presentation.resize(e));},
 syncUnloadAlert(dirty){if(typeof wx==='undefined')return;try{if(dirty&&typeof wx.enableAlertBeforeUnload==='function')wx.enableAlertBeforeUnload({message:'规则修改尚未保存，确认放弃并返回？'});else if(!dirty&&typeof wx.disableAlertBeforeUnload==='function')wx.disableAlertBeforeUnload();}catch{}},
 onTapBack(){if(this.data.saving||this.returning)return;if(this.data.dirty){this.setData({unsavedModalOpen:true});return;}this.navigateBackNow();},
 closeUnsavedModal(){this.setData({unsavedModalOpen:false});},
 confirmDiscardBack(){this.setData({unsavedModalOpen:false,dirty:false});this.syncUnloadAlert(false);this.navigateBackNow();},
 navigateBackNow(){
  if(this.returning)return;
  this.returning=true;
  const fail=()=>{this.returning=false;if(this.active)this.setData({error:'暂时无法返回房间，请重试'});};
  try{
   if(typeof getCurrentPages==='function'&&getCurrentPages().length<=1)wx.redirectTo({url:'/pages/room/room?roomId='+encodeURIComponent(this.data.roomId),fail});
   else wx.navigateBack({delta:1,fail});
  }catch{fail();}
 },
 async load(supplyOnly=false){
  if(!this.active||this.data.loading||this.data.saving&&supplyOnly!==true||this.returning)return;
  if(!this.data.roomId){this.setData({error:'缺少房间参数，请返回重进',editable:false,canEditRules:false});return;}
  const run=this.serial;
  this.setData({loading:true,error:'',notice:'',drag:null});
  try{
   let s;
   const hasToken=typeof wx!=='undefined'&&'getStorageSync' in wx&&!!wx.getStorageSync('v2Token');
   if(hasToken){
    try{s=await api.room(this.data.roomId);}
    catch(err){if(err?.code==='UNAUTHENTICATED'){await api.session();s=await api.room(this.data.roomId);}else throw err;}
   }else{
    await api.session();
    s=await api.room(this.data.roomId);
   }
   if(!this.active||run!==this.serial)return;
   this.version=s.version;
   const live=s.match&&!['FINISHED','CANCELLED'].includes(s.match.phase);
   const canEditRules=!!s.owner&&!live;
   const vision=s.rules?.vision||s.rules?.customVision||null;
   const supported=typeof s.settings?.mouseTeamVision==='boolean';
   const rawHidingMs=Number.isInteger(s.rules?.customHidingMs)?s.rules.customHidingMs:(s.rules?.hidingMs===30000?60000:(s.rules?.hidingMs||60000));
   const hidingSeconds=Math.max(30,Math.min(300,Math.round(rawHidingMs/1000)));
   const chaseMinutes=(s.rules?.chasingMs||360000)/60000;
   const catVisionM=Math.max(50,Math.min(1000,Math.round(vision?.catM||300)));
   const mouseVisionM=Math.max(50,Math.min(1000,Math.round(vision?.mouseM||200)));
   const clueBufferM=vision?.clueBufferM||200;
   const catTeamShare=vision?.catTeamShare ?? (vision ? !!vision.teamShare : true);
   const mouseTeamShare=vision?.mouseTeamShare ?? (vision ? !!vision.teamShare : true);
   const capturedSpectate=!!s.rules?.capturedSpectate;
   const allowLateJoin=s.rules?.allowLateJoin!==false;
   // Rebase only edited fields. An unchanged field must follow its latest value,
   // even when a second host device saved a different rule in the meantime.
   const next={hidingSeconds,chaseMinutes,catVisionM,mouseVisionM,catTeamShare,mouseTeamShare,capturedSpectate,allowLateJoin,mouseTeamVision:!!s.settings?.mouseTeamVision};
   const edited=this.data.dirty&&this.baseline?this.changes():{};
   const keys=Object.keys(edited);
   const changed=keys.some(k=>this.baseline[k]!==next[k]&&next[k]!==edited[k]);
   const values=canEditRules?{...next,...edited}:next;
   const invalidNumbers=canEditRules?this.data.invalidNumbers:{};
   const dirty=canEditRules&&(keys.some(k=>next[k]!==values[k])||Object.keys(invalidNumbers).length>0);
   const lost=keys.length&&!canEditRules;
   this.baseline=next;
   if(!dirty||this.body?.expectedVersion!==s.version)this.body=null;
   this.setData({
    supplySetup:s.supplySetup?{enabled:!!s.supplySetup.enabled}:null,supplyChecked:!!s.supplySetup?.enabled,
    canManageSupply:!!s.supplySetup&&canEditRules,supplyLocked:!!live,
    ...values,roundTime:plannedTime({...values,invalidNumbers}),legacyMinutes:legacyChase(chaseMinutes),vision,clueBufferM,visionShareLabel:shareLabel(values.catTeamShare,values.mouseTeamShare),
    loaded:true,editable:!vision&&supported&&canEditRules,canEditRules,dirty,invalidNumbers,invalidField:'',
    notice:lost?'已切换至只读，当前显示房间生效的规则':'',
    error:dirty&&changed?'其他设备也修改了这些规则，请核对后再次保存':''
   });
   this.syncUnloadAlert(dirty);
   return s;
  }catch(e){if(this.active&&run===this.serial)this.setData({error:e.message||e.errMsg||'无法读取房间配置',editable:false,canEditRules:false,canManageSupply:false,supplySetup:null,supplyChecked:false});}
  finally{if(this.active&&run===this.serial)this.setData({loading:false});}
 },
 changes(patch={}){
  const diff={};
  for(const key of Object.keys(this.baseline||{})){
   const value=patch[key]??this.data[key];
   if(value!==this.baseline[key])diff[key]=value;
  }
  return diff;
 },
 edit(patch){
  if(!this.active||!this.data.canEditRules||this.data.saving||this.data.loading||this.returning)return;
  const dirty=Object.keys(this.changes(patch)).length>0||Object.keys(patch.invalidNumbers||this.data.invalidNumbers).length>0;
  this.body=null;
  this.setData({...patch,roundTime:plannedTime(this.data,patch),dirty,notice:'',error:'',drag:null,invalidAnchor:'',invalidField:''});
  this.syncUnloadAlert(dirty);
 },
 // The thumb moves in convenient steps. A typed number is exact down to 1 m/sec/min.
 // Keep incomplete text out of the persisted draft, even across a supply refresh.
 writeNumber(field,value){
  const invalidNumbers={...this.data.invalidNumbers};
  delete invalidNumbers[field];
  this.edit({[field]:value,invalidNumbers});
 },
 inputRule(e){
  const cfg=rangeFor(e),raw=e.detail?.value;
  if(!cfg||typeof raw!=='string'||this.data.drag)return;
  const {field,min,max}=cfg;
  if(field==='chaseMinutes'&&legacyChase(this.data.chaseMinutes))return;
  const n=Number(raw);
  if(!/^\d{1,8}$/.test(raw)||n<min||n>max){
   this.edit({invalidNumbers:{...this.data.invalidNumbers,[field]:{raw:raw.slice(0,8)}}});
   return;
  }
  this.writeNumber(field,n);
  return String(n);
 },
 restoreNumber(e){
  const cfg=rangeFor(e);
  if(cfg&&this.data.invalidNumbers[cfg.field])this.writeNumber(cfg.field,this.data[cfg.field]);
 },
 // Preview the square thumb and number together. Commit the draft only on release.
 previewRule(e){this.slideRule(e,true);},
 commitRule(e){this.slideRule(e,false);},
 cancelDrag(){if(this.data.drag)this.setData({drag:null});},
 toggleLegacyChase(){
  const {legacyMinutes,chaseMinutes}=this.data;
  if(!legacyMinutes||this.data.drag)return;
  const {min,max}=ranges.chaseMinutes;
  this.writeNumber('chaseMinutes',legacyMinutes===chaseMinutes?(legacyMinutes<min?min:max):legacyMinutes);
 },
 slideRule(e,preview){
  if(!this.active||this.returning||!this.data.canEditRules||this.data.loading||this.data.saving)return;
  const cfg=rangeFor(e),value=e.detail?.value;
  if(!cfg||!Number.isInteger(value)||value<cfg.min||value>cfg.max||(value-cfg.min)%cfg.step){
   if(!preview)this.cancelDrag();
   return;
  }
  const field=cfg.field;
  if(field==='chaseMinutes'&&legacyChase(this.data.chaseMinutes))return;
  if(preview){
   if(this.data.drag?.field!==field||this.data.drag.value!==value)this.setData({drag:{field,value},previewTime:plannedTime(this.data,{[field]:value})});
  }else if(value===this.data[field]&&!this.data.invalidNumbers[field])this.cancelDrag();
  else this.writeNumber(field,value);
 },
 stepRule(e){
  const cfg=rangeFor(e),direction=Number(e.currentTarget?.dataset?.direction);
  if(!cfg||Math.abs(direction)!==1)return;
  const {field,min,max,step}=cfg,cur=this.data[field];
  if(field==='chaseMinutes'&&legacyChase(cur))return;
  const next=Math.max(min,Math.min(max,cur+direction*step));
  if(next!==cur||this.data.invalidNumbers[field])this.writeNumber(field,next);
 },
 toggleBothTeams(){
  const on=!(this.data.catTeamShare&&this.data.mouseTeamShare);
  this.edit({catTeamShare:on,mouseTeamShare:on,visionShareLabel:shareLabel(on,on)});
 },
 toggleShareDetails(){this.setData({shareExpanded:!this.data.shareExpanded});},
 toggleGuide(){this.setData({guideExpanded:!this.data.guideExpanded});},
 toggleShare(e){
  const team=e.currentTarget?.dataset?.team;
  if(team!=='cat'&&team!=='mouse')return;
  const catTeamShare=team==='cat'?!this.data.catTeamShare:this.data.catTeamShare;
  const mouseTeamShare=team==='mouse'?!this.data.mouseTeamShare:this.data.mouseTeamShare;
  this.edit({catTeamShare,mouseTeamShare,visionShareLabel:shareLabel(catTeamShare,mouseTeamShare)});
 },
 toggleCapturedSpectate(){this.edit({capturedSpectate:!this.data.capturedSpectate});},
 toggleAllowLateJoin(){this.edit({allowLateJoin:!this.data.allowLateJoin});},
 toggleSupplyBtn(){return this.toggleSupply({detail:{value:!this.data.supplyChecked}});},
 toggleVisionBtn(){this.toggle({detail:{value:!this.data.mouseTeamVision}});},
 async toggleSupply(e){
  const wanted=!!e.detail.value,setup=this.data.supplySetup;
  if(!this.active||this.returning||this.data.drag||!setup||!this.data.canManageSupply||this.data.saving||this.data.loading||wanted===setup.enabled)return;
  const action=wanted?'enable':'disable';
  const run=this.serial,room=this.data.roomId;
  const current=()=>this.active&&run===this.serial;
  const key=[wx.getStorageSync('v2UserId'),room,action,this.version].join('/');
  this.setData({supplyChecked:wanted,saving:true,error:'',supplyMessage:''});
  try{
   if(this.supplyRetry?.key!==key){
    this.supplyRetry={key,body:{action,expectedVersion:this.version,commandId:uuid()}};
   }
   await api.supplySettings(room,this.supplyRetry.body);
   if(!current())return;
   this.supplyRetry=null;const fresh=await this.load(true);
   if(!current()||!fresh)return;
   if(fresh?.supplySetup?.enabled!==wanted){this.setData({error:'道具状态已变化，请核对后重试'});return;}
   this.supplyApplied(fresh);
  }catch(e){
   if(!current())return;
   if(e.code)this.supplyRetry=null;
   if(!e.code||['VERSION_CONFLICT','IN_PROGRESS','FORBIDDEN'].includes(e.code)){
    const fresh=await this.load(true);
    if(!current())return;
    if(!e.code && fresh?.supplySetup?.enabled===wanted){
     this.supplyRetry=null;this.supplyApplied(fresh);return;
    }
   }
   if(current())this.setData({error:e.message||e.errMsg||'网络中断，请重试同一操作'});
  }finally{if(current())this.setData({saving:false,supplyChecked:!!this.data.supplySetup?.enabled});}
 },
 supplyApplied(fresh){
  this.body=null;
  const supplyEnabled=fresh.supplySetup.enabled;
  this.setData({supplyMessage:'道具已保存并同步，全员需重新准备'});
  this.channel?.emit('settingsSaved',{version:fresh.version,supplyEnabled,roster:fresh.roster,rules:fresh.rules});
 },
 toggle(e){if(this.data.editable)this.edit({mouseTeamVision:!!e.detail.value});},
 async save(){
  if(!this.active||this.data.saving||this.data.loading||this.data.drag||this.returning)return;
  if(!this.data.canEditRules){this.onTapBack();return;}
  const bad=Object.keys(this.data.invalidNumbers)[0];
  if(bad){
   const cfg=ranges[bad];
   this.setData({invalidField:cfg.title,invalidAnchor:'rule-'+bad,error:cfg.title+'请输入 '+cfg.min+'–'+cfg.max+' '+cfg.unit+'的整数'},
    ()=>{if(this.active)this.setData({invalidAnchor:''});});
   return;
  }
  if(!this.data.dirty){this.navigateBackNow();return;}
  const run=this.serial;
  if(!this.body)this.body={commandId:uuid(),expectedVersion:this.version,...this.changes()};
  this.setData({saving:true,error:''});
  try{
   const r=await api.settings(this.data.roomId,this.body);
   if(!this.active||run!==this.serial)return;
   if(!Number.isFinite(r?.version))throw Error('未收到保存结果，请重试');
   this.version=r.version;this.baseline={...this.baseline,...this.changes()};this.body=null;
   this.setData({dirty:false,legacyMinutes:legacyChase(this.data.chaseMinutes),notice:'规则已保存，准备状态保留'});this.syncUnloadAlert(false);
   this.channel?.emit('settingsSaved',{version:r.version,rules:r.rules});
   this.navigateBackNow();
  }catch(e){
   if(!this.active||run!==this.serial)return;
   if(['VERSION_CONFLICT','FORBIDDEN','IN_PROGRESS'].includes(e.code)){
    this.body=null;const fresh=await this.load(true);
    if(!this.active||run!==this.serial||!fresh)return;
    if(!this.data.canEditRules)this.setData({notice:'本局已开始或权限已变化，现显示生效规则'});
    else if(this.data.dirty)this.setData({error:'房间已更新，保留了你的修改，请核对后再次保存'});
    else this.setData({notice:'当前房间已采用这些规则'});
   }else this.setData({error:e.code==='HTTP_404'?'服务端需要更新到最新版本':e.message||'保存未确认，草稿已保留，请重试'});
  }finally{if(this.active&&run===this.serial)this.setData({saving:false});}
 }
});
