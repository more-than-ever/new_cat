const {nicknameRisk}=require('../../utils/nickname');
const alias='昵称违规';
const presentation=require('../../utils/presentation');
const api = require('../../utils/v2');
const invitation=require('../../utils/qr-protocol');
const preview = require('../../utils/dev-preview');
const tapHaptic=(type='light')=>{try{if(typeof wx!=='undefined'&&'vibrateShort' in wx)wx.vibrateShort({type});}catch{}};
const afterRender=fn=>typeof wx.nextTick==='function'?wx.nextTick(fn):fn();
const validCode=code=>typeof code==='string'&&/^(?:\d{4}|[0-9A-F]{10})$/.test(code);
const codeHelp='请输入 4 位数字房间号，旧版 10 位码也可使用';
const FUN_NAMES=['小橘','田鼠','松果','青苔','风铃','溪石','橡果','星露','草帽','露珠','树莓','薄荷','山雀','麦穗','云朵','向日葵'];
Page({
  onShareAppMessage(){return require('../../utils/friend-share').card(this.playerInvite?{data:{...this.data,...this.playerInvite},inviteRoomId:this.playerInvite.ref}:this,'home',require('../../utils/v2'));},
  onResize(e) { this.setData(presentation.resize(e)); },
  data: { navHeight:64, statusHeight:20, viewportWidth:390, viewportHeight:844, safeBottom:0, fontScale:1, nickname:'', editingName:false, nameWarning:'', avatarPath:'', code:'', codeValid:false, homePanel:'', keyboardHeight:0, joinFromInvite:false, joinLabel:'扫码加入', codeFocus:false, codePulse:false, inviteHint:'', loading:false, error:'', resumeKind:'', devAvailable:false, devPreview:false, locPermModalOpen:false, themeMode:'day', nightMode:false, consentAccepted:false, consentOpen:false, needWxPrivacy:false, privacyContractName:'《猫鼠行迹小程序隐私保护指引》' },
  onLoad(options={}) {
    this.active=true;this.unloaded=false;this.devPreview=preview.accepts(options.devPreview);
    this.setData({...presentation.metrics(),devPreview:this.devPreview,devAvailable:preview.enabled()});
    const scene=options.scene && invitation.fromScene(options.scene);
    if(scene)this.fillCode(scene.code,scene.roomRef,true);
    else if(!options.scene&&invitation.launch(options))this.fillCode(options.roomCode,options.roomRef,true);
    else if(options.roomCode||options.scene)this.codeError('分享的房间码无效，请重新输入');
  },
  onHide(){
    this.active=false;
    if(this.data.keyboardHeight)this.setData({keyboardHeight:0});
    this.resumeRequestId=(this.resumeRequestId||0)+1;
    if(this.settingsRequest)return;
    this.checkInEpoch=(this.checkInEpoch||0)+1;
    this._locPermResolve?.(null);this._locPermResolve=null;
    if(this.data.loading||this.data.locPermModalOpen)this.setData({loading:false,locPermModalOpen:false});
  },
  async onShow() {
    this.active=true;
    // openSetting and onShow can arrive in either order. Both complete the
    // original operation, without dispatching a second join or reloading inputs.
    const pending=this.settingsRequest;
    if(pending){
      if(pending.result!==undefined)pending.finish(pending.result);
      else if(typeof wx.getSetting==='function')wx.getSetting({success:pending.read,fail:()=>pending.finish(null)});
      return;
    }
    this.checkInEpoch=(this.checkInEpoch||0)+1;
    this._navigating=false;
    if(this.data.loading)this.setData({loading:false});
    if(this.devPreview){this.setData({resumeKind:''});return;}
    try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day',agreed=wx.getStorageSync('sdvSafetyPrivacyV1')==='1';if(mode!==this.data.themeMode||n!==!!this.data.nightMode||agreed!==!!this.data.consentAccepted)this.setData({themeMode:mode,nightMode:n,consentAccepted:agreed});}}catch{}
    const privacyRun=this.privacyRun=(this.privacyRun||0)+1;
    if(typeof wx!=='undefined'&&'getPrivacySetting' in wx){try{wx.getPrivacySetting({success:r=>{if(!this.unloaded&&this.privacyRun===privacyRun&&r)this.setData({needWxPrivacy:!!r.needAuthorization,privacyContractName:r.privacyContractName||'《猫鼠行迹小程序隐私保护指引》'});},fail:()=>{}});}catch{}}
    if(!this.loadedNickname){
      this.loadedNickname=true;
      const saved=this.data.nickname||wx.getStorageSync('nickname')||'';
      const risk=saved===alias?'':nicknameRisk(saved);
      this.setData({nickname:risk?'':saved,nameWarning:risk,avatarPath:wx.getStorageSync('localPortrait')||'',editingName:false});
      if(risk)wx.removeStorageSync?.('nickname');
    }
    const requestId=this.resumeRequestId=(this.resumeRequestId||0)+1;
    this.setData({pointsEnabled:false,roomCards:null});
    const roomId=wx.getStorageSync('v2RoomId');
    if (!roomId) { this.setData({resumeKind:''});this.findPoints();return; }
    const current=()=>requestId===this.resumeRequestId&&wx.getStorageSync('v2RoomId')===roomId;
    this.setData({resumeKind:'checking',resumeSuffix:''});
    try {
      await api.session();
      if(current())this.findPoints();
      const s=await api.room(roomId);
      if(!current())return;
      this.setData({resumeSuffix:validCode(s.code)?' · '+s.code.slice(-4):'',resumeKind:!s.match?'room':['FINISHED','CANCELLED'].includes(s.match.phase)?'result':'match'});
    } catch(e) {
      if(!current())return;
      if(['ROOM_NOT_FOUND','NOT_MEMBER','HTTP_404','HTTP_410'].includes(e?.code)){
        if(typeof wx!=='undefined'&&'removeStorageSync' in wx){try{wx.removeStorageSync('v2RoomId');}catch{}}
        this.setData({resumeKind:''});
      }else{
        this.setData({resumeKind:'unavailable'});
      }
    }
  },
  async findPoints() {
    // Never prompt for privacy or initiate a login just to show a wallet shortcut.
    if (!this.active || this.devPreview || !this.data.consentAccepted) return;
    try {
      const run=this.resumeRequestId, viewer=wx.getStorageSync('v2UserId');
      if (!viewer || !wx.getStorageSync('v2Token')) return;
      const result=await api.request('GET','/api/v2/billing/orders?summary=1');
      if (result?.welcomeCards===3) require('../../utils/welcome').notify(viewer,result.welcomeCards);
      if (this.active && this.resumeRequestId===run && wx.getStorageSync('v2UserId')===viewer)
        this.setData({pointsEnabled:result?.pointsEnabled===true,roomCards:Number.isInteger(result?.roomCards)?result.roomCards:null});
    } catch {} // Older installations and offline starts should keep working.
  },
  onUnload(){this.active=false;this.unloaded=true;this.settingsRequest?.finish(null);this._locPermResolve?.(null);this.resumeRequestId=(this.resumeRequestId||0)+1;},
  dismissResume(){tapHaptic();if(typeof wx!=='undefined'&&'removeStorageSync' in wx){try{wx.removeStorageSync('v2RoomId');}catch{}}this.setData({resumeKind:''});},
  openPanel(e) {
    if(this.data.loading || this.scanning || this.pasting || this._navigating)return;
    const panel=e.currentTarget.dataset.panel;
    if(!['me','join','profile','official'].includes(panel))return;
    tapHaptic();
    this.profileOrigin='';
    if(panel==='official') {
      // Referee codes must never replace a pending player invitation.
      this.playerInvite={code:this.data.code,codeValid:this.data.codeValid,ref:this.inviteRoomId,
        joinLabel:this.data.joinLabel,joinFromInvite:this.data.joinFromInvite};
      this.inviteRoomId='';
    }
    this.setData({homePanel:panel,keyboardHeight:0,codeFocus:false,codePulse:false,inviteHint:'',error:'',
      ...(panel==='official'?{code:'',codeValid:false,joinFromInvite:false}:{}),
      ...(panel==='join'&&this.data.code&&!this.data.codeValid?{inviteHint:codeHelp}:{})});
  },
  closePanel() {
    if(this.data.loading || this.scanning || this.pasting)return;
    const panel=this.data.homePanel;
    if(!panel)return;
    if(panel==='profile' && this.data.editingName)this.finishEditName();
    const patch={homePanel:'',keyboardHeight:0,codeFocus:false,codePulse:false,editingName:false,error:'',inviteHint:''};
    if(panel==='join')patch.joinFromInvite=this.data.codeValid;
    if(this.playerInvite){
      const {ref,...invite}=this.playerInvite;
      this.inviteRoomId=ref;this.playerInvite=null;
      Object.assign(patch,invite);
    }
    wx.hideKeyboard?.();
    this.setData(patch);
  },
  backPanel() {
    if(this.data.loading || this.scanning || this.pasting)return;
    if(this.data.homePanel==='profile' && this.profileOrigin){
      const homePanel=this.profileOrigin;
      this.profileOrigin='';
      this.setData({homePanel,keyboardHeight:0,editingName:false});
    }else{
      this.closePanel();
      this.setData({homePanel:'me'});
    }
  },
  saveProfile() {
    this.finishEditName();
    if(!this.checkNickname())return;
    this.backPanel();
  },
  panelKeyboard(e){
    if(!this.data.homePanel)return;
    const raw=Number(e.detail?.height)||0;
    this.setData({keyboardHeight:Math.max(0,Math.min(raw,this.data.viewportHeight-this.data.navHeight-150))});
  },
  startSheetDrag(e){this.sheetStartY=e.touches?.[0]?.clientY;},
  endSheetDrag(e){
    if(e.changedTouches?.[0]?.clientY-this.sheetStartY>52)this.closePanel();
    this.sheetStartY=undefined;
  },
  holdMask(){},
  openGuide() {
    tapHaptic();
    this.setData({guideOpen:true});
  },
  closeGuide(){this.setData({guideOpen:false});},
  openConsent(fromPrivacy){
    tapHaptic();
    if(fromPrivacy!==true)this.pendingConsentAction=null;
    if(this._locPermResolve)this.resolveLocation('cancel');
    this.setData({consentOpen:true,...(fromPrivacy===true?{needWxPrivacy:true}:{})});
  },
  closeConsent(){
    this.pendingConsentAction=null;
    const resolve=this._privacyResolve;
    this._privacyResolve=null;
    if(resolve)this.checkInEpoch=(this.checkInEpoch||0)+1;
    this.setData({consentOpen:false,loading:false});
    if(resolve)afterRender(()=>resolve({event:'disagree'}));
  },
  ensureConsent(action){
    if(this._resumingConsent||this.data.loading||this._navigating||this.scanning||this.pasting||this.settingsRequest)return false;
    if(this.devPreview||(this.data.consentAccepted&&!this.data.needWxPrivacy))return true;
    if(this.data.consentOpen)return false;
    this.pendingConsentAction=action;
    this.setData({consentOpen:true,error:''});
    return false;
  },
  confirmConsent(){
    tapHaptic();
    if(!this.data.consentOpen||this._resumingConsent)return;
    const next=this.pendingConsentAction,resolve=this._privacyResolve;
    this.pendingConsentAction=null;this._privacyResolve=null;
    this.privacyRun=(this.privacyRun||0)+1;this._resumingConsent=true;
    if(typeof wx!=='undefined'&&'setStorageSync' in wx){try{wx.setStorageSync('sdvSafetyPrivacyV1','1');}catch{}}
    this.setData({consentAccepted:true,needWxPrivacy:false,consentOpen:false,error:''});
    afterRender(()=>{
      this._resumingConsent=false;
      if(this.unloaded||!this.active){resolve?.({event:'disagree'});return;}
      resolve?.({buttonId:'agree-btn',event:'agree'});
      if(next==='create')this.create();
      else if(next==='join')this.join();
      else if(next==='officialCheckIn')this.officialCheckIn();
      else if(next==='scan')this.scanInvite();
      else if(next==='paste')this.readClipboardCode();
    });
  },
  fillCode(code,roomRef,openSheet=false){
    if(!validCode(code))return this.codeError(codeHelp);
    this.inviteRoomId=code.length===4&&invitation.uuid(roomRef)?roomRef:'';
    if(this.data.keyboardHeight)wx.hideKeyboard?.();
    this.setData({...(openSheet?{homePanel:'join'}:{}),code,codeValid:true,joinFromInvite:this.data.homePanel!=='official',joinLabel:'加入 · '+code.slice(-4),codeFocus:false,codePulse:false,inviteHint:'核对房间号后，再点加入',error:''});
    afterRender(()=>{if(!this.unloaded&&this.data.code===code)this.setData({codePulse:true});});
  },
  codeError(message){
    this.setData({homePanel:this.data.homePanel==='official'?'official':'join',error:message,inviteHint:'',codePulse:false,codeFocus:false,editingName:false});
    afterRender(()=>{if(!this.unloaded)this.setData({codeFocus:true});});
  },
  codeBlur(){this.setData({codeFocus:false});},
  readClipboardCode(){
    if(!this.ensureConsent('paste'))return;
    tapHaptic();
    if(this.devPreview){this.fillCode('0427');return;}
    if(typeof wx==='undefined'||!('getClipboardData' in wx)){this.setData({error:'当前环境不支持读取剪贴板'});return;}
    this.pasting=true;
    wx.getClipboardData({
      success:r=>{
        this.pasting=false;
        if(this.unloaded)return;
        const code=invitation.clipboardCode(r?.data);
        if(code)this.fillCode(code);
        else this.codeError('未找到房间号，请粘贴 4 位数字或旧版 10 位码');
      },
      fail:()=>{this.pasting=false;if(!this.unloaded)this.codeError('无法读取剪贴板，请直接输入或扫码');}
    });
  },
  toggleNightMode(){tapHaptic();const cur=this.data.themeMode||(this.data.nightMode?'night':'day');const next=cur==='day'?'dusk':cur==='dusk'?'night':'day';this.setData({themeMode:next,nightMode:next!=='day'});try{if(typeof wx!=='undefined'&&'setStorageSync' in wx)wx.setStorageSync('sdvTheme',next);}catch{}},
  randomNickname(){tapHaptic();const cur=(this.data.nickname||'').trim();const pool=FUN_NAMES.filter(n=>n!==cur);const next=pool[Math.floor(Math.random()*pool.length)]||FUN_NAMES[0];this.reviewName='';this.setData({nickname:next,nameWarning:'',editingName:false,error:''});if(!this.devPreview){try{if(typeof wx!=='undefined'&&'setStorageSync' in wx)wx.setStorageSync('nickname',next);}catch{}}},
  joinOrScan(){
    if(this.data.loading||this._navigating)return;
    if(!this.devPreview&&this.data.code&&!validCode(this.data.code))return this.codeError(codeHelp);
    if(this.data.code||this.devPreview)return this.join();
    this.scanInvite();
  },
  async officialCheckIn(){
    if(this.devPreview||this.data.loading)return;
    if(!this.checkNickname()||!this.ensureConsent('officialCheckIn'))return;
    const code=this.data.code.trim().toUpperCase(),epoch=this.checkInEpoch,roomRef=this.inviteRoomId;
    if(!validCode(code)){this.setData({error:codeHelp});return;}
    this.setData({loading:true,busyAction:'referee',error:''});
    try{
      const nickname=await this.prepare(),viewer=wx.getStorageSync('v2UserId');
      const current=()=>!this.unloaded&&this.checkInEpoch===epoch&&this.data.code.trim().toUpperCase()===code&&wx.getStorageSync('v2UserId')===viewer;
      if(!current())return;
      const result=await api.officialCheckIn(code,nickname,roomRef);
      if(!current())return;
      if(!result.approved){this.setData({inviteHint:'已申请场外裁判，主持人同意后再次点击「裁判报到」取得配对码'});return;}
      if(code.length===4&&!invitation.uuid(result.roomId))throw Error('房间已更新，请重新报到');
      const ticket=await api.organizerPair(result.roomId||code);
      if(!current())return;
      if(ticket?.role!=='referee'||!/^[0-9A-F]{12}$/.test(ticket.code))throw new Error('未取得本场裁判配对码，请重新报到');
      wx.showModal({
        title:'场外裁判配对码',
        content:ticket.code.match(/.{4}/g).join(' ')+'\n仅限本场，2 分钟内可用一次。',
        confirmText:'复制码',
        cancelText:'关闭',
        success:r=>{if(r.confirm&&current())wx.setClipboardData({data:ticket.code});}
      });
    }catch(e){if(!this.unloaded&&this.checkInEpoch===epoch)this.setData({error:e.message});}
    finally{if(!this.unloaded&&this.checkInEpoch===epoch)this.setData({loading:false});}
  },
  scanInvite(){if(this.data.loading||this.scanning)return;if(!this.ensureConsent('scan'))return;tapHaptic();if(this.devPreview){this.setData({error:'演示模式不使用相机，请在真实首页扫码'});return;}this.scanning=true;wx.scanCode({scanType:['qrCode'],success:r=>{if(this.unloaded)return;try{const link=invitation.readEntry(r);this.fillCode(link.code,link.roomRef);}catch(e){this.codeError(e.message);}},fail:e=>{if(!this.unloaded&&!/cancel/.test(e.errMsg||''))this.codeError('扫码未完成，请检查相机权限');},complete:()=>{this.scanning=false;}});},
  choosePortrait(e){
    const src=e.detail?.avatarUrl;
    if(!src||this.unloaded)return;
    if(this.devPreview){this.setData({avatarPath:src});return;}
    const dir=wx.env.USER_DATA_PATH+'/catmouse-portrait-';
    const dest=dir+Date.now()+'.jpg';
    const previous=this.data.avatarPath;
    const fs=wx.getFileSystemManager();
    fs.copyFile({srcPath:src,destPath:dest,success:()=>{
      try{wx.setStorageSync('localPortrait',dest);}
      catch{fs.unlink({filePath:dest});return;}
      if(!this.unloaded)this.setData({avatarPath:dest});
      if(previous&&previous.startsWith(dir)&&previous!==dest)fs.unlink({filePath:previous});
    },fail:()=>wx.showToast({icon:'none',title:'头像未保存，请重试'})});
  },
  clearPortrait(){
    if(!this.devPreview)wx.removeStorageSync?.('localPortrait');
    this.setData({avatarPath:''});
  },
  startEditName(){
    tapHaptic();
    this.setData({editingName:true,nickname:this.data.nickname===alias?'':this.data.nickname,nameWarning:''});
  },
  finishEditName(e){
    const clean=(e?.detail?.value??this.data.nickname??'').trim();
    if(this.data.nameWarning&&(!clean||this.reviewRejected===clean))return;
    if(clean===alias&&!this.data.editingName)return;
    this.reviewName=clean;
    const risk=nicknameRisk(clean);
    this.setData({nickname:clean,nameWarning:risk,editingName:false});
    if(!this.devPreview){
      try{
        if(clean&&!risk)wx.setStorageSync('nickname',clean);
        else wx.removeStorageSync?.('nickname');
      }catch{}
    }
  },
  nicknameReview(e){
    if(e.detail?.pass!==false||this.unloaded||!this.reviewName||this.reviewName!==this.data.nickname.trim())return;
    this.reviewRejected=this.reviewName;
    this.setData({nameWarning:'微信昵称检查未通过',editingName:false});
    if(!this.devPreview)wx.removeStorageSync?.('nickname');
  },
  useAlias(){
    this.reviewName='';
    this.setData({nameWarning:'',nickname:alias,editingName:false,error:''});
    if(!this.devPreview)wx.setStorageSync('nickname',alias);
    if(this.data.homePanel==='profile')this.backPanel();
  },
  checkNickname(){
    if(this.data.nickname===alias&&!this.data.editingName&&!this.data.nameWarning)return true;
    const risk=this.data.nameWarning||nicknameRisk(this.data.nickname);
    if(!risk)return true;
    if(this.data.homePanel!=='profile')this.profileOrigin=this.data.homePanel||'';
    this.setData({homePanel:'profile',nameWarning:risk,editingName:false});
    return false;
  },
  clearCode(){if(this.data.loading)return;tapHaptic();this.inviteRoomId='';this.setData({code:'',codeValid:false,joinFromInvite:false,joinLabel:'扫码加入',codePulse:false,codeFocus:true,inviteHint:'',error:''});},
  nameInput(e) {
    this.reviewName=e.detail.value.trim();this.reviewRejected='';
    this.setData({nickname:e.detail.value,nameWarning:'',editingName:true});
  },
  codeInput(e) {
    if(this.data.loading)return this.data.code;
    const code=e.detail.value.toUpperCase(),codeValid=validCode(code);
    if(code!==this.data.code)this.inviteRoomId='';
    const length=/^\d{1,4}$/.test(code)?4:10;
    const inviteHint=!code||codeValid?'':/[^0-9A-F]/.test(code)||code.length>10?codeHelp:'还差 '+(length-code.length)+' 位';
    this.setData({code,codeValid,joinFromInvite:false,joinLabel:codeValid?'加入 · '+code.slice(-4):code?'加入房间':'扫码加入',inviteHint,error:'',codePulse:false});
    return code;
  },
  resolveLocation(choice){
    const resolve=this._locPermResolve;
    if(!resolve)return;
    this._locPermResolve=null;
    this.setData({locPermModalOpen:false});
    afterRender(()=>resolve(choice));
  },
  confirmLocPermModal(){this.resolveLocation('settings');},
  skipLocPermModal(){this.resolveLocation('skip');},
  closeLocPermModal(){this.resolveLocation('cancel');},
  // Ask only after the user's room action and privacy consent. No GPS read or background scope here.
  async locationPermission(epoch, resumeAction='') {
    if(typeof wx.authorize!=='function')return '';
    const ok=await new Promise(resolve=>wx.authorize({
      scope:'scope.userLocation',success:()=>resolve(true),fail:()=>resolve(false)
    }));
    if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return null;
    if(ok)return '';
    if(this.data.consentOpen||this.data.needWxPrivacy)return null;
    wx.hideKeyboard?.();
    const creating=resumeAction==='create';
    const locSkipText=creating?'先设置活动':'先看房间，稍后定位';
    const locHelp=creating?'可先设置活动和场地。参赛前仍需开启定位并完成定位准备。':'可先查看房间。参赛前仍需开启定位并完成定位准备。';
    const choice=(typeof this.selectComponent!=='function'&&typeof wx.showModal==='function')
      ? await new Promise(resolve=>wx.showModal({
          title:'尚未开启定位',
          content:locHelp+' 可选择「'+locSkipText+'」。',
          confirmText:'去设置',cancelText:creating?'先设置':'先查看',
          success:r=>resolve(r.confirm?'settings':'skip'),
          fail:()=>resolve('cancel')
        }))
      : await new Promise(resolve=>{this._locPermResolve=resolve;this.setData({locPermModalOpen:true,locSkipText,locHelp});});
    if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return null;
    if(choice==='skip')return '&locDenied=1';
    if(choice!=='settings')return null;
    if(typeof wx.openSetting!=='function'){
      this.setData({error:'请在微信的小程序设置中允许使用位置信息。'});
      return null;
    }
    const granted=await new Promise(resolve=>{
      const pending=this.settingsRequest={};
      pending.finish=value=>{
        if(this.settingsRequest!==pending)return;
        if(!this.active&&!this.unloaded){pending.result=value;return;}
        this.settingsRequest=null;resolve(value);
      };
      pending.read=r=>pending.finish(!!r?.authSetting?.['scope.userLocation']);
      try{wx.openSetting({success:pending.read,fail:()=>pending.finish(null)});}
      catch{pending.finish(null);}
    });
    if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return null;
    if(granted)return '';
    this.setData({error:granted===null?'无法打开定位设置，请稍后重试':'定位仍未开启。再次点击后可选择「'+locSkipText+'」。'});
    return null;
  },
  saveEntryName(){
    const name=this.data.nickname.trim()||FUN_NAMES[Math.floor(Math.random()*FUN_NAMES.length)]||FUN_NAMES[0];
    if(name!==this.data.nickname)this.setData({nickname:name,editingName:false});
    wx.setStorageSync('nickname',name);
    return name;
  },
  async prepare() {
    if(this.devPreview)return this.data.nickname.trim() || '演示成员';
    await api.session();
    this.findPoints();
    if(!this.checkNickname())throw Error('请修改昵称或选择使用代号');
    return this.saveEntryName();
  },
  enter(url,message){
    this._navigating=true;
    const fail=()=>{this._navigating=false;if(this.active)this.setData({error:message});};
    try{wx.navigateTo({url,fail,complete:()=>{this._navigating=false;}});}catch{fail();}
  },
  async create() {
    if(!this.checkNickname()||!this.ensureConsent('create'))return;
    if(this.devPreview){wx.navigateTo({url:'/pages/room/room?devPreview=create'});return;}
    if (this.data.loading || this._navigating) return;
    const epoch=this.checkInEpoch;
    this.setData({loading:true,busyAction:'create',error:''});
    try {
      const permission=await this.locationPermission(epoch,'create');
      if(permission===null||this.unloaded||!this.active||this.checkInEpoch!==epoch)return;
      if(!this.checkNickname())return;
      this.saveEntryName();
      if(typeof api.session==='function'){try{const p=api.session();if(p&&typeof p.then==='function')p.then(()=>this.findPoints()).catch(()=>{});}catch{}}
      this.enter('/pages/room/room?mode=create'+permission,'未打开创建页，请重试');
    } catch(e) {
      if(this.active&&this.checkInEpoch===epoch)this.setData({error:'无法打开权限设置，请检查微信定位权限后重试'});
    } finally {
      if(this.active&&this.checkInEpoch===epoch)this.setData({loading:false});
    }
  },
  async join() {
    if(!this.checkNickname()||!this.ensureConsent('join'))return;
    if(this.devPreview){wx.navigateTo({url:'/pages/room/room?devPreview=ready'});return;}
    if (this.data.loading || this._navigating) return;
    const epoch=this.checkInEpoch;
    this.setData({loading:true,busyAction:'join',error:''});
    try {
      const code=this.data.code.trim(),roomRef=this.inviteRoomId;
      if(!validCode(code))throw Error(codeHelp);
      const permission=await this.locationPermission(epoch,'join');
      if(permission===null||this.unloaded||!this.active||this.checkInEpoch!==epoch)return;
      const nickname=await this.prepare();
      if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return;
      let joined;
      try{joined=roomRef?await api.join(code,nickname,roomRef):await api.join(code,nickname);}
      catch(e){
        if(e.code!=='APPROVAL_REQUIRED'||this.checkInEpoch!==epoch)throw e;
        await require('../../utils/friend-share').gate(this,api,code,wx,false,roomRef);
        return;
      }
      if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return;
      if(code.length===4&&!invitation.uuid(joined?.roomId))throw Error('加入结果未确认，请重新加入');
      const id=joined?.roomId||code;wx.setStorageSync('v2RoomId',id);
      this.resumeRequestId=(this.resumeRequestId||0)+1;
      this.setData({homePanel:'',keyboardHeight:0,joinFromInvite:false,resumeKind:joined?.status?'match':'room',resumeSuffix:' · '+code.slice(-4),inviteHint:''});
      const target=joined?.status?'/pages/map/map?roomId=':'/pages/room/room?roomId=';
      this.enter(target+encodeURIComponent(id)+permission,'已加入，请点返回按钮继续活动');
    }
    catch(e) { if(!this.unloaded&&this.checkInEpoch===epoch){const message=e.message||'加入失败';
      this.codeError(message);
      api.reportFailure?.('加入房间',e,()=>{if(this.active&&this.checkInEpoch===epoch&&this.data.error===message)this.codeError(message);});} }
    finally { if(!this.unloaded&&this.checkInEpoch===epoch)this.setData({loading:false}); }
  },
  restore() {
    if(this.devPreview||this._navigating||this.data.loading||this.scanning||this.pasting)return;
    const id=wx.getStorageSync('v2RoomId'); if(!id || this.data.resumeKind==='checking')return;
    tapHaptic();
    if(this.data.resumeKind==='unavailable'){this.onShow();return;}
    this.setData({error:''});
    this.enter((this.data.resumeKind==='room'?'/pages/room/room?roomId=':'/pages/map/map?roomId=')+encodeURIComponent(id),'暂时无法打开，请重试');
  },
  openDev(){if(preview.enabled())wx.navigateTo({url:'/pages/dev/dev'});},
  openHistory(){tapHaptic();wx.navigateTo({url:'/room-tools/pages/history/history'});},
  openVenue(){tapHaptic();wx.navigateTo({url:'/pages/venue/venue'});},
  backToDev(){if(this.devPreview)wx.reLaunch({url:'/pages/dev/dev'});}
});
