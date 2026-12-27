const presentation = require('../../../utils/presentation');
// Only the standalone reader loads artwork from this subpackage.
const artwork = {};
for (const key of ['location','profile','tracks','permissions','down']) {
  artwork[key] = '/room-tools/assets/journal/' + key + '.png';
}
Page({
  onShareAppMessage(){return require('../../../utils/friend-share').card(this);},
  data:{artwork,navHeight:64,safeBottom:0,fontScale:1,themeMode:'day',nightMode:false},
  onShow() { this.setData(presentation.metrics()); },
  onResize(event) { this.setData(presentation.resize(event)); }
});
