const api = require('../../../utils/v2');
const presentation = require('../../../utils/presentation');
const bill = require('../../utils/billing');

const orderPath = '/api/v2/billing/orders';
const orderUrl = id=>orderPath+'/'+encodeURIComponent(id);
const pollDelays = [1200, 2500, 5000, 8000];
const uuid = ()=>'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{
  const n=Math.floor(Math.random()*16);
  return (c==='x'?n:(n&3|8)).toString(16);
});
const walletPath='/api/v2/billing/wallet';
const configured=w=>w?.mode==='enforce' && w.paymentReady===true && ['sandbox','production'].includes(w.paymentEnv);
function deviceNotice(w) {
  if (!configured(w)) return '当前仅展示行迹点与房间方案，暂未开放充值和扣点。';
  let platform;
  try { platform=(wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform; } catch {}
  if (platform!=='android') return '此设备可查余额和订单。充值与使用行迹点仅限安卓手机微信。';
  if (typeof wx.requestVirtualPayment!=='function' || (wx.canIUse && !wx.canIUse('requestVirtualPayment'))) {
    return '当前微信版本暂不支持，请升级微信后重试。';
  }
  return '';
}
function loginCode() {
  return new Promise((resolve,reject)=>wx.login({timeout:10000,
    success:r=>r.code ? resolve(r.code) : reject(Error('Missing code')),fail:reject}));
}
function pay({mode, signData, paySig, signature}) {
  // Never reserialize the signed payload or store it in page or device state.
  return new Promise(resolve=>{
    try {
      wx.requestVirtualPayment({mode, signData, paySig, signature,
        success:()=>resolve('submitted'),
        fail:e=>resolve(/cancel/i.test(e?.errMsg || '') ? 'cancelled' : 'failed')});
    } catch { resolve('failed'); }
  });
}
function explain(error, fallback) {
  const code = error?.code || '';
  if (/^(BILLING_|ROOM_CARDS_)/.test(code) && error.status<500) return error.message;
  if (code==='FORBIDDEN'||code==='NOT_MEMBER') return '仅当前房主可管理额度，请返回房间确认身份。';
  if (code==='ROOM_NOT_FOUND') return '房间已关闭，可在历史战绩查看个人订单。';
  if (code==='UNAUTHENTICATED'||code==='STALE_SESSION') return '登录状态已变化，请返回首页重新进入。';
  return fallback;
}
Page({
  data:{
    navHeight:64, fontScale:1, themeMode:'day', safeBottom:0, viewportWidth:390, viewportHeight:844,
    historyOnly:false, legacy:false, balance:null,ledgerTab:'entries',entries:[],packages:[],shortfall:0,topupsOpen:false, live:false, loading:true, busy:false, bill:null, extend:null,
    notice:'', problem:'', deviceHint:'', orders:[], orderError:false, pending:null, confirmOpen:false,
    supportOpen:false, canPay:false, cards:null, cardConfirm:false, beta:false, canRedeem:false
  },
  onShareAppMessage(){ return require('../../../utils/friend-share').card(this); },
  onLoad(options={}) {
    this.room = String(options.roomId || options.liveRoom || '');
    this.base = '/api/v2/rooms/'+encodeURIComponent(this.room)+'/billing';
    this.legacy=!this.room && options.legacy==='1';
    this.epoch = 0;
    this.setData({...presentation.metrics(), historyOnly:!this.room, legacy:this.legacy, live:!!options.liveRoom});
  },
  onShow() {
    this.active=true;
    if (this.reconcile) {
      const {id,result}=this.reconcile;
      this.reconcile=null;
      if (this.sameViewer()) return this.checkOrder(id,0,result);
    }
    if (!this.paying) return this.reload();
  },
  onHide() {
    this.active=false;
    this.epoch++;
    clearTimeout(this.timer);
    this.quote=null;
    if (this.data.confirmOpen) this.setData({confirmOpen:false});
  },
  onUnload() { this.unloaded=true;this.onHide(); },
  current(serial) {
    return this.active && serial===this.epoch;
  },
  sameViewer() {
    return this.viewer && this.viewer===wx.getStorageSync('v2UserId');
  },
  async balanceOf(wallet,serial) {
    if (!configured(wallet) || !this.current(serial) || !this.sameViewer()) return null;
    try {
      const code=await loginCode();
      if (!this.current(serial) || !this.sameViewer()) return null;
      const {balance}=await api.request('POST','/api/v2/billing/balance',{code});
      return Number.isSafeInteger(balance) && balance>=0 ? balance : null;
    } catch { return null; }
  },
  async reload(note='') {
    if (!this.active || this.paying) return;
    clearTimeout(this.timer);
    const serial=++this.epoch;
    this.quote=null;
    this.setData({busy:false,loading:true,canPay:false,problem:'',notice:note,confirmOpen:false,
      balance:null,topupsOpen:false,shortfall:0,canRedeem:false,cards:null,cardConfirm:false});
    try {
      // A direct visit must not initiate login or prompt for consent.
      this.viewer=wx.getStorageSync('v2UserId');
      if (!this.viewer || !wx.getStorageSync('v2Token') || wx.getStorageSync('sdvSafetyPrivacyV1')!=='1') {
        return this.setData({loading:false,problem:'请先在首页同意隐私须知并登录。'});
      }
      const [view,wallet]=await Promise.all([
        this.room ? api.request('GET',this.base).then(bill.describe) : null,
        api.request('GET',this.legacy?orderPath:walletPath)
      ]);
      if (!this.current(serial) || !this.sameViewer()) return;
      if (!Array.isArray(wallet?.orders)) throw Error('Missing orders');
      const orders=wallet.orders.map(bill.orderInfo);
      const gift=wallet.roomCards;
      if (gift?.awarded===3) require('../../../utils/welcome').notify(this.viewer,gift.awarded);
      const cards=gift?.granted===3 && Number.isInteger(gift.remaining) && gift.remaining>=0 && gift.remaining<=3
        ? {remaining:gift.remaining,slots:bill.cardSlots(gift.remaining),plans:bill.cardPlans(),uses:Array.isArray(gift.uses)?gift.uses:[]} : null;
      const entries=orders.filter(o=>o.entry);
      const pending=orders.find(o=>['pending','review'].includes(o.status)) || null;
      const balance=await this.balanceOf(wallet,serial);
      if (!this.current(serial) || !this.sameViewer()) return;
      const deviceHint=this.legacy?'':deviceNotice(wallet);
      const canPay=!this.legacy && !deviceHint && balance!==null && !pending;
      if (orders.length) {
        try { wx.setStorageSync('billingSeenBy',this.viewer); } catch {}
      }
      this.setData({bill:view,orders,entries,pending,balance,orderError:false,deviceHint,
        cards,beta:wallet.mode==='observe',canRedeem:!!(cards?.remaining && view?.opened && configured(wallet) && !pending),
        loading:false,canPay,packages:bill.packages(wallet),sandbox:wallet.paymentEnv==='sandbox',
        balanceExpected:configured(wallet),paymentEnv:wallet.paymentEnv||null,
        extend:view ? bill.extension(view,this.data.extend?.hours || 1) : null,
        ledgerTab:this.legacy||pending?'orders':this.data.ledgerTab
      });
      if (pending?.status==='pending') this.scheduleCheck(pending.orderId,0,serial);
    } catch (e) {
      if (this.current(serial)) this.setData({loading:false,bill:null,orders:[],entries:[],pending:null,
        problem:explain(e,'暂时无法读取额度和订单，请检查网络后刷新。')});
    }
  },
  refresh() {
    if (this.data.busy || this.data.loading) return;
    return this.data.pending ? this.checkOrder(this.data.pending.orderId) : this.reload();
  },
  replayGift() {
    if (this.data.cards && !this.data.busy && !this.data.live && this.sameViewer()) this.selectComponent('#giftLetter')?.play(true);
  },
  adjust(e) {
    if (this.data.busy || this.data.loading || this.data.confirmOpen || !this.data.extend) return;
    const d=e.currentTarget.dataset;
    const hours=d.hours!=null ? Number(d.hours) : this.data.extend.hours+Number(d.delta);
    this.setData({extend:bill.extension(this.data.bill,hours)});
  },
  toggleTopups() {
    if (!this.data.canPay || this.data.busy) return;
    this.setData({topupsOpen:!this.data.topupsOpen,shortfall:0});
  },
  selectLedger(e) {
    const tab=e.currentTarget.dataset.tab;
    if (['orders','entries'].includes(tab)) this.setData({ledgerTab:tab});
  },
  getQuote(choice) {
    return api.request('POST',this.base+'/quote',choice);
  },
  canAct() {
    const {busy,loading,canPay,confirmOpen,balance}=this.data;
    return this.active && this.sameViewer() && canPay && !busy && !loading && !confirmOpen && Number.isSafeInteger(balance);
  },
  showConfirm(q,detail) {
    const topup=q.kind==='topup',before=this.data.balance;
    this.quote={...q,expectedBalance:before};
    const after=before+(topup?q.points:-q.points);
    const content=detail+'\n个人余额：'+before+' → '+after+' 点\n'+
      (topup?'充值后不会自动开通或扣点。':'仅本房有效，删房后剩余时长失效。')+
      (this.data.sandbox?'\n当前为沙箱测试。':'');
    this.setData({confirmOpen:true,confirmText:content,topupConfirm:topup,cardConfirm:false});
  },
  async chooseCard(e) {
    const {canRedeem,bill:b,cards,busy,loading,confirmOpen}=this.data;
    if (!this.active || !this.sameViewer() || !canRedeem || busy || loading || confirmOpen || this.paying) return;
    const capacity=Number(e.currentTarget.dataset.capacity);
    const plan=b.plans.find(t=>t.capacity===capacity && t.enabled);
    if (!plan || plan.cards>cards.remaining || plan.cards<1) return;
    const serial=this.epoch, choice={capacity,addHours:0};
    this.setData({busy:true,notice:''});
    try {
      const q=await this.getQuote(choice);
      if (!this.current(serial) || !this.sameViewer()) return;
      if (!bill.validQuote(q,b,choice) || q.cardCost!==plan.cards) return this.reload('房间额度已变化，请重新选择。');
      this.quote={kind:'card',capacity,revision:q.revision,cost:q.cardCost,expectedCards:cards.remaining};
      const label=b.paid?'升至 '+capacity+' 人，剩余时长不变。':'开通 '+capacity+' 人房，含 2 小时。';
      this.setData({cardConfirm:true,topupConfirm:false,confirmOpen:true,
        confirmText:label+'\n使用 '+plan.cards+' 张房间卡，余 '+(cards.remaining-plan.cards)+' 张。\n不扣行迹点。仅限本房，删房后不退卡。'});
    } catch (err) {
      if (this.current(serial)) return this.reload(explain(err,'暂未取得房间卡方案，请刷新。'));
    } finally { if (this.current(serial)) this.setData({busy:false}); }
  },
  async redeemCard(q) {
    if (!this.active || !this.sameViewer() || !this.data.canRedeem || this.paying ||
        this.data.busy || !this.data.confirmOpen || this.data.cards?.remaining!==q.expectedCards) return;
    const serial=this.epoch;
    this.dismiss();
    this.paying=true;
    this.setData({busy:true,notice:'正在核对房间卡…'});
    let note;
    try {
      const {kind,...selection}=q;
      const used=await api.request('POST',this.base+'/cards',{...selection,commandId:uuid()});
      note=used?.roomId===this.room && used.capacity===q.capacity && used.cost===q.cost &&
        used.remaining===q.expectedCards-q.cost ? '已使用 '+q.cost+' 张房间卡，剩余 '+used.remaining+' 张。':'请核对房间卡使用记录。';
    } catch (err) {
      note=explain(err,'结果未确认，请先核对房间与用卡记录，勿重复操作。');
    } finally { this.paying=false; }
    if (this.active) return this.reload(this.current(serial) && this.sameViewer()?note:'');
  },
  chooseTopup(e) {
    if (!this.canAct()) return;
    const item=this.data.packages.find(t=>t.points===Number(e.currentTarget.dataset.points));
    if (!item) return;
    this.showConfirm({...item,kind:'topup'},'微信支付 '+item.price+' · 充值 '+item.points+' 点');
  },
  async choose(e) {
    if (!this.canAct()) return;
    const {bill:b,balance}=this.data,d=e.currentTarget.dataset;
    const selection={capacity:Number(d.capacity),addHours:Number(d.hours||0)};
    if (!bill.eligible(b,selection.capacity,selection.addHours)) return;
    const offer=selection.addHours ? this.data.extend : b.plans.find(t=>t.capacity===selection.capacity);
    if (!offer || (selection.addHours && selection.addHours!==offer.hours)) return;
    const serial=this.epoch;
    this.setData({busy:true,notice:''});
    try {
      const q=await this.getQuote(selection);
      if (!this.current(serial) || !this.sameViewer()) return;
      if (q?.available===false) return this.reload('当前方案暂未开放。');
      if (!bill.validQuote(q,b,selection) || q.points!==offer.cost)
        return this.reload('报价或房间额度已变化，请重新选择。');
      if (balance<q.points) {
        const shortfall=q.points-balance;
        const suggested=this.data.packages.find(t=>t.points>=shortfall);
        this.setData({shortfall,topupsOpen:true,suggested:suggested?.points||0},
          ()=>wx.pageScrollTo?.({selector:'#wallet',duration:180,offsetTop:-this.data.navHeight-(this.data.live?55:10)}));
        return;
      }
      const product=q.addHours?'续 '+q.addHours+' 小时':(b.paid?'升至 ':'开通 ')+q.capacity+' 人';
      const detail=q.addHours?'本轮倒计时不变。':b.paid?'仅补差价，时长不变。':'含 2 小时有效时间。';
      this.showConfirm({...q,kind:'spend'},product+' · 扣 '+q.points+' 点\n'+detail);
    } catch(e) {
      if (this.current(serial)) return this.reload(explain(e,'暂未取得报价，请稍后重试。'));
    } finally {
      if (this.current(serial)) this.setData({busy:false});
    }
  },
  dismiss() {
    this.quote=null;
    this.setData({confirmOpen:false});
  },
  async confirm() {
    const {busy,canPay,confirmOpen,paymentEnv}=this.data, q=this.quote;
    if (q?.kind==='card') return this.redeemCard(q);
    if (!this.active || busy || this.paying || !canPay || !confirmOpen || !q) return;
    this.dismiss();
    if (!this.sameViewer()) {
      this.setData({bill:null,orders:[],entries:[],pending:null,canPay:false,balance:null,problem:'登录状态已变化，请重新进入。'});
      return;
    }
    const serial=this.epoch,topup=q.kind==='topup';
    const current=()=>this.current(serial) && this.sameViewer();
    this.paying=true;
    this.setData({busy:true,notice:'正在核对个人余额与价格…'});
    let order,result='',failure='';
    try {
      const wallet=await api.request('GET',walletPath);
      if (!current()) return;
      if (deviceNotice(wallet) || wallet.paymentEnv!==paymentEnv || !Array.isArray(wallet.orders) ||
          wallet.orders.some(o=>['pending','review'].includes(o.status))) {
        failure='当前支付不可用或有订单待处理，请重新核对。';
      } else if (topup) {
        if (!bill.packages(wallet).some(p=>p.points===q.points && p.amountFen===q.amountFen))
          failure='充值档位已变化，请重新确认。';
      } else {
        const selection={capacity:q.capacity,addHours:q.addHours};
        const [latest,price]=await Promise.all([
          api.request('GET',this.base).then(bill.describe),this.getQuote(selection)
        ]);
        if (!bill.eligible(latest,q.capacity,q.addHours) || !bill.validQuote(price,latest,selection) ||
            !bill.sameQuote(q,price)) failure='报价或房间额度已变化，请重新选择并确认。';
      }
      if (!failure && await this.balanceOf(wallet,serial)!==q.expectedBalance)
        failure='余额有变化或暂未同步，请核对后重新确认。';
      if (!current()) return;
      if (!failure) {
        const code=await loginCode();
        if (!current()) return;
        const common={code,commandId:uuid(),points:q.points};
        const response=topup ?
          await api.request('POST','/api/v2/billing/topups',{...common,amountFen:q.amountFen}) :
          await api.request('POST',this.base+'/spend',{...common,capacity:q.capacity,addHours:q.addHours,
            revision:q.revision,expectedBalance:q.expectedBalance});
        order=response?.order;
        if (!current()) return;
        if (!bill.matchesOrder(order,q,this.room)) failure='订单与报价不一致，请核对订单。';
        else if (topup && response.payData && order.status==='pending') {
          if (bill.validPayment(response.payData,order,paymentEnv)) result=await pay(response.payData);
          else failure='充值信息未通过校验，已停止支付。请核对订单。';
        }
      }
    } catch(e) {
      failure=explain(e,'未确认下单结果，请核对订单后再试。');
    } finally {
      this.paying=false;
      if (this.active && !this.current(serial) && !result) this.reload();
    }
    if (!this.active && result && !this.unloaded) this.reconcile={id:order.orderId,result};
    if (!this.active || !this.sameViewer()) return;
    if (failure || !order) return this.reload(failure);
    return this.checkOrder(order.orderId,0,result);
  },
  scheduleCheck(id,attempt,serial) {
    if (attempt>=pollDelays.length) return;
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>{
      if (this.current(serial) && !this.data.busy) this.checkOrder(id,attempt+1);
    },pollDelays[attempt]);
  },
  async checkOne(e) {
    const id=e.currentTarget.dataset.id;
    if (this.data.busy || this.data.loading || !this.data.orders.some(o=>o.orderId===id)) return;
    return this.checkOrder(id);
  },
  async checkOrder(id,attempt=0,result='') {
    if (!this.active || !this.sameViewer()) return;
    clearTimeout(this.timer);
    const serial=++this.epoch;
    const cancel=result==='cancelled' || result==='failed';
    const hint=result==='cancelled'?'已取消支付。':result==='failed'?'微信支付未完成。':'';
    this.setData({loading:false,busy:true,canPay:false,notice:hint+'正在向服务器核对订单…'});
    try {
      // Server reconciles with WeChat even after a client cancellation or failure.
      const {order}=await api.request(cancel?'POST':'GET',orderUrl(id)+(cancel?'/cancel':''));
      if (!this.current(serial) || !this.sameViewer()) return;
      if (order?.orderId!==id) throw Error('Mismatched order');
      const row=bill.orderInfo(order);
      if (order.status==='pending') {
        const orders=[row,...this.data.orders.filter(o=>o.orderId!==id)];
        const text=attempt<pollDelays.length?'订单确认中，请勿重复付款。':'仍在确认，请稍后刷新订单，勿重复付款。';
        this.setData({orders,pending:row,ledgerTab:'orders',busy:false,notice:hint+text});
        this.scheduleCheck(id,attempt,serial);
        return;
      }
      if (order.kind==='topup' && order.status==='fulfilled') {
        return this.reload('已充值 '+order.points+' 点。未自动扣点，请自行选择房间方案。');
      }
      return this.reload((order.status==='closed'?hint:'')+'订单'+row.label+'。'+
        (order.status==='fulfilled' && order.kind==='spend' && this.data.live?'需要加时请回控场调整。':''));
    } catch {
      if (!this.current(serial)) return;
      const notice=hint+'网络未确认，请刷新订单，勿重复付款。';
      this.setData({busy:false,notice,orderError:true,pending:{orderId:id,status:'pending'}});
      this.scheduleCheck(id,attempt,serial);
    }
  },
  toggleSupport() { this.setData({supportOpen:!this.data.supportOpen}); },
  copyRequest() {
    wx.setClipboardData({data:'你好，想申请猫鼠行迹房间扩容。活动日期：____，预计人数：____ 人，所需时长：____ 小时。请帮忙确认能否支持及费用。'});
  },
  copyOrder(e) {
    const id=e.currentTarget.dataset.id;
    if (this.data.orders.some(o=>o.orderId===id)) wx.setClipboardData({data:id});
  },
  back() { wx.navigateBack({delta:1}); }
});
