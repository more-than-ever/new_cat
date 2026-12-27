const resources=require('../../../utils/venue-resources');
Page({
  onShareAppMessage(){return require('../../../utils/friend-share').card(this);},
  onLoad(options={}){
    const legacyMap=options.mapId==='seu-sipailou-v1';
    if(legacyMap)this.setData({legacyMap});
    const loaded=()=>resources.markLoaded('venue-maps');
    const url='/pages/venue/venue?mapId='+(legacyMap?'seu-sipailou-v1':'seu-jiulonghu-v1');
    const open=()=>{loaded();wx.redirectTo({url});};
    if(options.resource==='1')wx.navigateBack({delta:1,success:loaded,fail:open});
    else open();
  }
});
