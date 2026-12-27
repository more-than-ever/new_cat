const api = require('../../../utils/v2');
const ui = require('../../../utils/presentation');
const markers = require('../../../utils/map-markers');
const {nicknameRisk} = require('../../../utils/nickname');
const {card} = require('../../../utils/friend-share');

const errors = {
  SHARE_EXPIRED:'分享已失效，请让好友重新分享', RESULT_UNAVAILABLE:'这份战报暂时无法查看',
  APPROVAL_REQUIRED:'活动已开始，需房主同意后参赛', LOBBY_OPEN:'尚未开局，可以直接进入房间',
  INVALID_NAME:'请填写 1–20 个字的昵称', LATE_JOIN_DISABLED:'本场未开放中途加入，仍可观战',
  ROOM_FULL:'房间已满，仍可观战', JOIN_BUSY:'目前申请较多，请稍后重试',
  BILLING_CAPACITY_REQUIRED:'本房参赛名额已满，可继续观战或联系房主',
  BILLING_TIME_REQUIRED:'本场时长超出额度，请联系房主',
  BILLING_LIMIT_REACHED:'活动已达房间上限，请联系房主',
  NOT_FOUND:'当前服务还未开放好友分享'
};

const emptyView = {frame:null,markers:[],lat:null,lng:null,team:'',phase:'',watch:'',age:null};
function validMarker(player) {
  return player && (player.role==='mouse' || player.role==='cat') &&
    Number.isFinite(player.lat) && Math.abs(player.lat)<=90 &&
    Number.isFinite(player.lng) && Math.abs(player.lng)<=180;
}

const neutralArt = '/assets/sdv-v1/spring-plan.jpg';
function reportImage(outcome) {
  if (outcome==='cat_win') return '/assets/sdv-v1/result-cat-sdv.png';
  if (outcome==='mouse_win') return '/assets/sdv-v1/result-mouse-sdv.png';
  const base=api.config?.settlementAssetBase?.replace(/\/+$/,'');
  return base ? base+'/summary-banner.png' : neutralArt;
}

function project(data) {
  if (data.kind === 'result') {
    const r = data.report;
    const result = {cat_win:'猫队获胜',mouse_win:'鼠队获胜'}[r.outcome] || '场次已取消';
    const {outcome,nickname,captured,target,points} = r;
    return {...emptyView,kind:'result',status:'',report:{outcome,nickname,captured,target,points:points??null},
      result,team:r.role==='mouse'?'鼠队':r.role==='cat'?'猫队':'裁判',
      winner:outcome==='cat_win'||outcome==='mouse_win',reportArt:reportImage(outcome),
      longMatch:r.seconds>=3600,duration:r.seconds>=3600
        ? [Math.floor(r.seconds/3600),Math.floor(r.seconds/60)%60,r.seconds%60].map(n=>String(n).padStart(2,'0')).join(':')
        : Math.floor(r.seconds/60)+'分'+r.seconds%60+'秒'};
  }
  const {status,watch,frame,ageSeconds} = data;
  const state = {...emptyView,kind:'room',status,watch,report:null,
    invitational:status==='member'||status==='lobby',
    hint:watch==='noSource'?'想观战？请从场上好友分享的卡片进入。':
      watch==='locked'?'已锁定本场观战队伍，请打开原来的邀请。':
      watch==='buffering'?(Number.isFinite(data.waitSeconds)&&data.waitSeconds>0?'约 '+Math.ceil(data.waitSeconds)+' 秒后可看':'正在等待观战画面…'):
      '等待好友更新位置。暂停或出局时，画面会暂时关闭。'};
  if (state.invitational || watch!=='watching' || !Array.isArray(frame?.players) || !Number.isFinite(ageSeconds) || ageSeconds < 30) return state;
  const players = frame.players.filter(validMarker);
  const origin = players.find(x => x.self === true);
  if (!origin || origin.role!==frame.role || !['HIDING','CHASING'].includes(frame.phase)) return state;
  return {...state,frame:{captured:frame.captured,target:frame.target},
    age:Math.floor(ageSeconds),lat:origin.lat,lng:origin.lng,
    team:frame.role==='cat'?'猫队':'鼠队',phase:frame.phase==='HIDING'?'躲藏中':'追逐中',
    markers:players.map((x,i) => ({
      ...markers.sprite(x.role==='cat'?'trackCat':'trackMouse'),id:i+1,latitude:x.lat,longitude:x.lng,
      ...(x.self?{zIndex:10,callout:{content:'好友',display:'ALWAYS',fontSize:12,
        color:'#412713',bgColor:'#fff2c8',padding:4,borderRadius:2}}:{})
    }))};
}

Page({
  data:{navHeight:64,fontScale:1,themeMode:'day',nickname:'',status:'',kind:'',applyOpen:false,busy:false,error:'',notice:'',markers:[]},
  onShareAppMessage(){return card(this);},
  onLoad(options={}) {
    this.token = /^[0-9a-f]{48}$/.test(options.token) ? options.token : '';
    const name = wx.getStorageSync('nickname') || '';
    this.setData({...ui.metrics(),nickname:nicknameRisk(name)?'':name});
    this.epoch = 0;
  },
  onShow(){
    this.active = true;
    if (!this.token) return this.setData({error:errors.SHARE_EXPIRED,expired:true});
    const run = this.epoch;
    const start = privacy => {
      if (!this.active || run!==this.epoch) return;
      if (privacy?.needAuthorization || wx.getStorageSync('sdvSafetyPrivacyV1')!=='1') {
        this.setData({consentOpen:true,needWxPrivacy:!!privacy?.needAuthorization,privacyContractName:privacy?.privacyContractName||''});
      } else this.load();
    };
    if (typeof wx.getPrivacySetting === 'function') wx.getPrivacySetting({success:start,fail:()=>start({needAuthorization:true})});
    else start();
  },
  openConsent(){this.setData({consentOpen:true,needWxPrivacy:true});},
  confirmConsent(){
    wx.setStorageSync('sdvSafetyPrivacyV1','1');
    this.setData({consentOpen:false,needWxPrivacy:false});
    const resolve=this._privacyResolve;
    this._privacyResolve=null;
    if (resolve) resolve({buttonId:'agree-btn',event:'agree'});
    else this.load();
  },
  closeConsent(){
    this._privacyResolve?.({event:'disagree'});
    this._privacyResolve=null;
    this.home();
  },
  onHide(){
    this.active=false;
    this.epoch++;
    clearTimeout(this.timer);
    this.setData({...emptyView,busy:false,kind:'',applyOpen:false});
  },
  onUnload(){
    this.onHide();
    this._privacyResolve?.({event:'disagree'});
  },
  reportFallback(){
    if (this.data.kind==='result' && this.data.reportArt!==neutralArt) this.setData({reportArt:neutralArt});
  },
  home(){wx.reLaunch({url:'/pages/index/index'});},
  input(e){this.setData({nickname:e.detail.value,notice:''});},
  reviewName(e){
    if (e.detail?.pass===false) this.setData({nickname:'',notice:'微信昵称检查未通过，请更换昵称'});
  },
  async load(){
    if (!this.active || this.data.busy || this.data.consentOpen) return;
    clearTimeout(this.timer);
    const run=++this.epoch;
    try {
      await api.session();
      if (!this.active || run!==this.epoch) return;
      const data=await api.request('POST','/api/v2/shares/view',{token:this.token},6000);
      if (!this.active || run!==this.epoch) return;
      this.memberRoom=data.status==='member'?data.roomId:'';
      const applying = data.kind==='room' && data.status==='open';
      const moved = !!this.data.status && this.data.status!==data.status;
      this.setData({...project(data),applyOpen:applying && this.data.applyOpen,
        notice:moved?'':this.data.notice,error:'',expired:false});
      if (data.kind==='room' && data.status!=='member') this.timer=setTimeout(()=>this.load(),2000);
    } catch(e) {
      if (this.active && run===this.epoch) this.setData({...emptyView,applyOpen:false,expired:e.code==='SHARE_EXPIRED',error:errors[e.code]||'暂时无法更新，请重试'});
    }
  },
  beginEntry(){
    if (this.active && !this.data.busy && this.data.status==='open') this.setData({applyOpen:true,notice:''});
  },
  cancelEntry(){
    if (!this.data.busy) this.setData({applyOpen:false,notice:''});
  },
  submitEntry(){
    if (this.data.status==='open' && this.data.applyOpen) return this.act();
  },
  async act(){
    const {status,busy,error} = this.data;
    if (busy || error || !this.active || !['lobby','open','member','approved'].includes(status)) return;
    if (status==='open' && !this.data.applyOpen) return this.beginEntry();
    const nickname=this.data.nickname.trim();
    if ((status==='open'||status==='lobby') && (!nickname || nicknameRisk(nickname))) {
      return this.setData({notice:nickname?'请换一个不含敏感信息的昵称':'请先填写昵称'});
    }
    clearTimeout(this.timer);
    const run=++this.epoch;
    this.setData({busy:true,notice:''});
    let navigating=false;
    try {
      if (status==='open') {
        await api.request('POST','/api/v2/shares/apply',{token:this.token,nickname});
        if (this.active && run===this.epoch) {
          wx.setStorageSync('nickname',nickname);
          this.setData({status:'pending',applyOpen:false});
        }
        return;
      }
      let denied=false;
      if (status==='approved'||status==='lobby') {
        denied=await new Promise(resolve=>wx.authorize({scope:'scope.userLocation',success:()=>resolve(false),fail:()=>resolve(true)}));
      }
      if (!this.active || run!==this.epoch) return;
      const roomId=this.memberRoom || (await api.request('POST','/api/v2/shares/join',{token:this.token,nickname:status==='lobby'?nickname:undefined})).roomId;
      if (!this.active || run!==this.epoch || !roomId) return;
      if (status==='lobby' && nickname) wx.setStorageSync('nickname',nickname);
      wx.setStorageSync('v2RoomId',roomId);
      wx.reLaunch({url:'/pages/room/room?roomId='+encodeURIComponent(roomId)+(denied?'&locDenied=1':''),
        fail:()=>{if(this.active){this.setData({busy:false,notice:'已入房，请再次进入'});this.load();}}});
      navigating=true;
    } catch(e) {
      if (this.active && run===this.epoch) this.setData({notice:errors[e.code]||'操作未确认，请查看最新状态'});
    } finally {
      if (this.active && run===this.epoch && !navigating) {
        this.setData({busy:false});
        this.load();
      }
    }
  }
});
