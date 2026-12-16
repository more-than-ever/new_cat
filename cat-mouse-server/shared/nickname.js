'use strict';

// Keep in sync with the other runtime. Match common contact details, spam and abuse
// even when the display name uses full-width digits, spaces or invisible separators.
function nicknameRisk(value) {
  let s=String(value||'');
  if(s.normalize)s=s.normalize('NFKC');
  const text=s.toLowerCase().replace(/[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,'');
  const compact=text.replace(/[-_.·、，,:：()（）/\\|*+~!。]/g,'');
  if(/1[3-9]\d{9}|\d{17}[\dx]/.test(compact)||/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/.test(text))return '请勿填写电话、邮箱或证件号';
  if(/https?:|www\.|(?:微信|加微|加v|加q|qq|vx|wechat|微信号)[:：号]?[a-z0-9_-]{4,}/.test(text)||
     /加微信|加群领|博彩|赌博|代开票|招嫖|色情|裸聊|刷单|办假证|约炮|傻[逼比×b]|操你|草泥马|去死|妈的|他妈|fuck|bitch|昵称违规/.test(compact))return '昵称可能违规';
  return '';
}
module.exports={nicknameRisk};
