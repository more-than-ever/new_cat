// Never let WeChat's default screenshot expose the map, a room code or a capture QR.
const home = {title:'猫鼠行迹 · 一起出发吧',path:'/pages/index/index',imageUrl:'/assets/sdv-v1/home-bridge-chase.png'};
const qr = require('./qr-protocol');
function roomLink(room,roomRef) {
  return {kind:'room',room,...(qr.short(room)&&roomRef?{roomRef}:{})};
}
function card(page, context, api) {
  const d = page.data || {};
  if (page.devPreview || d.devPreview) return {...home};
  if (context === 'map') context = d.terminal ? 'result' : 'room';
  const code = String(d.code || '').trim().toUpperCase();
  const room = (context === 'room' && d.roomId) || (qr.code(code) && code);
  const matchId = d.match?.id || d.matchId || page.id;
  let body;
  if ((context === 'home' || context === 'room') && room) body = roomLink(room,page.inviteRoomId);
  if (context === 'result' && matchId) body = {kind:'result',matchId};
  if (!body || !api || (context === 'home' && !d.consentAccepted)) return {...home};
  const promise = Promise.resolve().then(() => api.session())
    .then(() => api.request('POST','/api/v2/shares',body,2500))
    .then(({token}) => {
      if (!/^[a-f0-9]{48}$/.test(token)) throw Error('INVALID_SHARE');
      return {...home,title:body.kind === 'room' ? '邀请你加入猫鼠行迹 · 一起出发吧' : '猫鼠行迹 · 看看我的本场战报',
        path:'/room-tools/pages/friend/friend?token='+token};
    }).catch(() => ({...home}));
  return {...home,promise};
}

function review(page, api) {
  const {owner,roomId,friendRequests} = page.data;
  const r = friendRequests?.[0];
  if (!owner || !roomId || !r || page.reviewing) return;
  page.reviewing = true;
  wx.showActionSheet({
    alertText:'参赛申请 · '+r.nickname,
    itemList:['允许 '+r.nickname+' 参赛','拒绝此次申请'],
    fail(){page.reviewing=false;},
    async success({tapIndex}) {
      try {
        if (![0,1].includes(tapIndex) || page.data.roomId !== roomId || !page.data.owner) return;
        await api.request('POST','/api/v2/rooms/'+encodeURIComponent(roomId)+'/friend-requests',{id:r.id,approve:tapIndex===0});
        wx.showToast({title:tapIndex===0?'已同意，等好友进入':'已拒绝',icon:'none'});
      } catch(e) {
        wx.showToast({title:e.code==='REQUEST_EXPIRED'?'申请已失效':/^BILLING_/.test(e.code)?'请到控场查看房间额度':'处理失败，请刷新',icon:'none'});
      } finally {
        page.reviewing=false;
        page.poll(true);
      }
    }
  });
}
// A code identifies a room, never an observer's source team.
async function gate(page,api,code,wx,replace=false,roomRef=page.inviteRoomId) {
  const {token} = await api.request('POST','/api/v2/shares',roomLink(code,roomRef));
  if (!/^[a-f0-9]{48}$/.test(token)) throw Error('INVALID_SHARE');
  if (page.active) wx[replace?'redirectTo':'navigateTo']({url:'/room-tools/pages/friend/friend?token='+token,
    fail:()=>page.setData({error:'请重新打开参赛申请'})});
}
module.exports = {card,review,gate};
