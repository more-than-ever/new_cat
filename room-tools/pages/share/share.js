// Keep previous links working. Only the match id is forwarded. The poster
// page requests self scope again with the current session.
Page({
  onShareAppMessage(){return require('../../../utils/friend-share').card(this,'result',require('../../../utils/v2'));},
  onLoad(options={}){this.id=options.matchId;this.open();},
  open(){
    if(!this.id){this.setData({error:'缺少场次，请从历史战绩重新进入',missing:true});return;}
    this.setData({error:''});
    wx.redirectTo({url:'/poster-tools/pages/share/share?matchId='+encodeURIComponent(this.id),
      fail:()=>this.setData({error:'海报加载失败，请检查网络后重试'})});
  }
});
