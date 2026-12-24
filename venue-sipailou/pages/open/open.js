const resources=require('../../../utils/venue-resources');
Page({
  onShareAppMessage(){return require('../../../utils/friend-share').card(this);},onLoad(options={}){const loaded=()=>resources.markLoaded('venue-sipailou'),url='/pages/venue/venue?mapId='+'seu-sipailou-v1';if(options.resource==='1')wx.navigateBack({delta:1,success:loaded,fail:()=>{loaded();wx.redirectTo({url});}});else{loaded();wx.redirectTo({url});}}});
