const resources=require('../../../utils/model-resources');
Page({
  onShareAppMessage(){return require('../../../utils/friend-share').card(this);},onLoad(){wx.navigateBack({delta:1,success:()=>resources.markLoaded(),fail:()=>{resources.markLoaded();wx.redirectTo({url:'/pages/venue/venue?mapId=seu-jiulonghu-v1'});}});}});
