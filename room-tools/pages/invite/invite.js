const api=require('../../../utils/v2'),presentation=require('../../../utils/presentation');
const tapHaptic=(type='light')=>{try{if(typeof wx!=='undefined'&&'vibrateShort' in wx)wx.vibrateShort({type});}catch{}};
function boostBrightness(ctx){return presentation.boostBrightness?.(ctx);}
function restoreBrightness(ctx){return presentation.restoreBrightness?.(ctx);}
Page({
  onShareAppMessage(){return require('../../../utils/friend-share').card(this,'room',require('../../../utils/v2'));},
 data:{fontScale:1,navHeight:64,themeMode:'day',nightMode:false,roomId:'',code:'',image:'',path:'/pages/index/index',error:'',loading:false,joinHint:'',copied:false},
 onLoad(o){this.serial=0;this.setData({...presentation.metrics(),roomId:o.roomId||''});},
 onShow(){this.active=true;this.serial++;try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day';if(mode!==this.data.themeMode||n!==!!this.data.nightMode)this.setData({themeMode:mode,nightMode:n});}}catch{}boostBrightness(this);this.load();},onHide(){this.stop();},onUnload(){this.stop();},
 onResize(e){this.setData(presentation.resize(e));},
 removeImage(){if(this.invitation)require('../../../utils/invite-image').clear(this.invitation);this.invitation=null;},
 sendInviteCode(){
   const item=this.invitation;
   if(!item||!this.active)return;
   require('../../../utils/invite-image').share(item,()=>{
     if(this.active&&this.invitation===item)this.setData({joinHint:'长按小程序码发送，或点下方转发邀请'});
   });
 },
 stop(){restoreBrightness(this);this.active=false;this.serial++;try{clearTimeout(this.copyTimer);}catch{}this.copyTimer=null;this.removeImage();this.setData({image:'',loading:false,copied:false});},
 async load(){if(this.data.loading||!this.active)return;if(!this.data.roomId){this.setData({error:'缺少房间参数，请返回重进'});return;}this.setData({loading:true,error:''});const run=this.serial;try{await api.session();const r=await api.invite(this.data.roomId);if(!this.active||run!==this.serial)return;
   const item=require('../../../utils/invite-image').prepare(r,this.data.roomId,null,wx);
   this.removeImage();this.invitation=item;
   this.setData({image:item.image,code:item.code,path:item.path,mini:item.mini,joinHint:item.hint});
 }catch(e){if(this.active&&run===this.serial){this.removeImage();this.setData({image:'',code:'',error:'邀请暂不可用：'+e.message});}}finally{if(this.active&&run===this.serial)this.setData({loading:false});}},
 copy(){if(!this.data.code)return;tapHaptic();wx.setClipboardData({data:this.data.code});this.setData({copied:true});try{clearTimeout(this.copyTimer);}catch{}this.copyTimer=typeof setTimeout==='function'?setTimeout(()=>{if(this.active)this.setData({copied:false});},2000):null;},

});
