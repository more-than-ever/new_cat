'use strict';

const board=require('./board-pieces');
const {initialNative}=require('./play-camera-fit');

// Leave a browsed camera and the view behind an open QR panel untouched.
function initialView(page,venue,outline,points,matchId,terminal) {
  const {viewportWidth:width,viewportHeight:height,codeOpen}=page.data;
  let frame={};
  if(terminal && outline.length>=3 && page.resultCenteredMatch!==matchId) {
    frame=initialNative(outline,Math.max(200,(width||390)-40),180);
    page.resultCenteredMatch=matchId;
  } else if(!codeOpen && !page.cameraTouched) {
    if(!terminal && !page.initialNativeFocus && (outline.length>=3 || points.some(p=>p.tone==='self'))) {
      frame=initialNative(outline.length>=3?outline:points,width||390,height||720);
      page.initialNativeFocus=true;
    } else if(!page.hasCenter)frame={latitude:venue.lat,longitude:venue.lng};
  }
  page.hasCenter=true;
  if(frame.mapScale)page.nativeViewport=null;
  return frame;
}

function meetingGuide(a,b) {
  const d=board.distance(a,b);
  if(d==null)return '';
  const text=board.metres(d);
  return d<10?text:text+' '+['北','东北','东','东南','南','西南','西','西北'][Math.round(board.bearing(a,b)/45)%8];
}
const pauseReasons={host:'组织者暂停',referee:'裁判暂停，请原地等待',emergency:'成员紧急暂停',
  lost_position:'定位或连接失联',outside_venue:'超出活动范围',server_restart:'服务重启，等待重新定位',leave:'有成员退出'};
function roleHints(s,{mine,godView,points},terminal) {
  const {match:m,isReferee,venue}=s;
  const hasSelf=points.some(p=>p.tone==='self'),heldSelf=hasSelf&&!mine;
  const team=m.myRole==='cat'?'猫队':'鼠队';
  let locationText='等待本人定位';
  if(heldSelf)locationText='位置信息无法更新 · 显示上次位置';
  else if(isReferee)locationText='裁判上帝视角 · 全场监控';
  else if(godView)locationText='已核验 · 上帝视角观战中';
  else if(hasSelf)locationText='本人 · '+(Number.isFinite(mine.accuracy)?'精度约'+Math.round(mine.accuracy)+'米':'已定位');
  else if(m.myStatus==='joining')locationText='补入'+team+' · 正在定位';
  else if(m.myStatus==='left')locationText='本场退出 · 仅公开状态';
  else if(m.myStatus==='captured')locationText='已核验 · 请前往集合点';
  else if(m.phase==='PAUSED')locationText='已暂停 · 等待重新定位';
  return {hasSelf,heldSelf,locationText,roleText:isReferee?'裁判控场':team,
    phaseText:{HIDING:'躲藏中',CHASING:'追逐中',PAUSED:'已暂停',FINISHED:'已结束',CANCELLED:'已取消'}[m.phase]||'等待同步',
    clockLabel:m.phase==='HIDING'?'距追逐':m.phase==='PAUSED'?'暂停时剩余':'距结束',
    pauseReasonText:pauseReasons[m.pauseReason]||'等待组织者确认',
    meetingGuideText:!terminal&&!isReferee&&mine&&venue?meetingGuide(mine,venue):''};
}

function controlState(s,{cats=[],mice=[],terminal}) {
  const participants=(s.roster||[]).filter(p=>!p.isReferee);
  const canManage=!!(s.isReferee||s.owner);
  const hostPanel=canManage&&!terminal;
  const help=hostPanel&&(s.helpRequests??s.match.helpRequests);
  const requests=Array.isArray(help)?help:Object.entries(help||{}).map(([playerId,v])=>({...v,playerId}));
  const names=new Map(participants.map(p=>[p.id||p.playerId,p.nickname]));
  const sosList=requests.filter(r=>r?.playerId&&r.id).map(r=>({playerId:r.playerId,id:r.id,at:r.at||0,
    nickname:r.nickname||names.get(r.playerId)||'成员'})).sort((a,b)=>a.at-b.at);
  const sosByPlayer=new Map(sosList.map(r=>[r.playerId,r.id]));
  const outside=new Set(hostPanel&&Array.isArray(s.outsideIds)?s.outsideIds:[]);
  if(hostPanel)for(const p of [...(s.allPositions||[]),...(s.visiblePositions||[])]) {
    if(p?.outside&&p.playerId)outside.add(p.playerId);
  }
  const tagged=p=>{
    const id=p.id||p.playerId;
    return {...p,hasSos:sosByPlayer.has(id),sosId:sosByPlayer.get(id)||'',isOutside:outside.has(id)};
  };
  cats=cats.map(tagged);
  mice=mice.map(tagged);
  const pending=[];
  if(hostPanel)for(const p of [...cats,...mice]) {
    const reason=p.hasSos?'SOS 求助':p.status==='left'?'':p.isOutside?'越界':
      p.status==='joining'?'定位中':p.status==='active'&&p.presence==='reconnecting'?'重连中':'';
    // No coordinates, even when the manager is also a player.
    if(reason)pending.push({id:p.id||p.playerId,nickname:p.nickname,role:p.role,status:p.status,
      sosId:p.sosId,isOutside:p.isOutside,reason});
  }
  const rank=p=>p.sosId?sosList.findIndex(r=>r.id===p.sosId):sosList.length+(p.isOutside?0:1);
  pending.sort((a,b)=>rank(a)-rank(b));
  const playing=p=>p.status==='active'||p.status==='joining';
  const activeMiceCount=mice.filter(playing).length;
  return {canManage,hostPanel,sosList,pending,cats,mice,catTeamSize:cats.length,mouseTeamSize:mice.length,
    activeMiceCount,capturedMiceCount:mice.filter(p=>p.status==='captured').length,
    teamSummary:'鼠 '+activeMiceCount+'/'+mice.length+' · 猫 '+cats.filter(playing).length,
    totalParticipants:Number.isFinite(s.totalParticipants)?s.totalParticipants:participants.length,
    onlineCount:Number.isFinite(s.onlineCount)?s.onlineCount:participants.filter(p=>p.presence==='online').length};
}

function pickupHint(bag) {
  if(!bag)return null;
  const reset={drift:'位置变化',gap:'采样中断',reset:'停留中断'}[bag.pickupState];
  if(bag.held)bag.pickupHint=bag.claimedThisWindow?'背包已占用 · 本轮已领':'背包已占用 · 先使用道具再领取';
  else if(bag.claimedThisWindow)bag.pickupHint='本轮已领 · 换点也不会重复发放';
  else if(bag.points>=2&&bag.zone){
    if(reset)bag.pickupHint=reset+'，停留重计 · 请在圈内停稳';
    else if(bag.pickupState==='outside')bag.status='未入圈 · 进入青色圈后停稳 10 秒';
    else if(bag.pickupState==='fix')bag.status='等待有效定位 · 请在圈内停稳';
  }else if(bag.pickupState==='ended')bag.status='本场没有其他合格点，补给已停止';
  return bag;
}

module.exports={initialView,roleHints,controlState,pickupHint};
