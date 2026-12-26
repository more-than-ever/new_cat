'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const billing = require('../room-tools/utils/billing');
const root=path.join(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const room='/api/v2/rooms/abc/billing', orders='/api/v2/billing/orders';
const base={
  mode:'enforce',paymentReady:true,paymentEnv:'sandbox',capacity:0,totalHours:0,
  usedSeconds:0,remainingSeconds:0,players:8,roundSeconds:900,requiredCapacity:0,
  revision:'v1-0',blockCode:null,roomUsedSeconds:0,roomRemainingSeconds:43200,maxAddHours:2
};
const quote={points:10,capacity:15,addHours:0,revision:'v1-0',amountFen:1000,totalHours:2,productId:'cm_room_15',available:true};
const wallet='/api/v2/billing/wallet',balancePath='/api/v2/billing/balance',topupPath='/api/v2/billing/topups';
const spend={orderId:'trade-1',kind:'spend',roomId:'abc',...quote,status:'pending',createdAt:1800000000000};
const topup={orderId:'trade-1',kind:'topup',roomId:null,points:10,amountFen:1000,status:'pending',createdAt:1800000000000};
const signData=JSON.stringify({outTradeNo:topup.orderId,env:1,buyQuantity:10,currencyType:'CNY'});
const payData={mode:'short_series_coin',paySig:'dummy',signature:'mock',signData};
const add10={currentTarget:{dataset:{points:10}}};
const tap=(capacity=15,hours=0)=>({currentTarget:{dataset:{capacity,hours}}});

test('history recovers receipts on another phone and ignores a previous viewer’s delayed response',async()=>{
  let page, resolve;
  const storage={v2UserId:'alice',v2Token:'test-token'};
  const api={request:(method,url)=>{
    assert.equal(method,'GET');
    assert.equal(url,orders+'?summary=1');
    return new Promise(done=>{resolve=done;});
  }};
  const wx={getStorageSync:key=>storage[key],setStorageSync:(key,value)=>{storage[key]=value;}};
  vm.runInNewContext(read('room-tools/pages/history/history.js'),{
    wx, Page:p=>{page=p;}, require:key=>key.endsWith('/v2')?api:{}
  });
  page.setData=changes=>Object.assign(page.data,changes);
  page.active=true; page.revision=1;
  const stale=page.findOrders('alice',1);
  storage.v2UserId='bob';
  resolve({hasOrders:true}); await stale;
  assert.equal(storage.billingSeenBy,undefined);
  const current=page.findOrders('bob',1);
  resolve({hasOrders:true}); await current;
  assert.equal(page.data.hasOrders,true);
  assert.equal(storage.billingSeenBy,'bob');
});

async function load(options={}) {
  const state={bill:{...base,...options.bill},quote:{...quote,...options.quote},ledger:[],balance:12,
    response:{order:topup,payData},status:'pending',...options.state};
  const store={v2UserId:'alice',v2Token:'session',sdvSafetyPrivacyV1:'1',...options.store};
  const calls=[],timers=new Map(),payments=[];
  let page,n=0,code=0;
  const api={request:async(method,url,body)=>{
    calls.push({method,url,body});
    if (url===room) return state.bill;
    if (url===orders) return {orders:state.ledger};
    if (url===wallet) {
      if (state.ledgerError) throw Error('timeout');
      return {mode:state.bill.mode,paymentEnv:state.bill.paymentEnv,paymentReady:state.bill.paymentReady,
        packages:[10,20,30,50,100].map(points=>({points,amountFen:points*100})),orders:state.ledger,roomCards:state.roomCards};
    }
    if (url===balancePath) {
      if (state.balanceError) throw Error('unavailable');
      return {balance:state.balance};
    }
    if (url===room+'/quote') return {...state.quote};
    if (url===room+'/cards') {
      state.roomCards.remaining-=body.cost;
      state.bill={...state.bill,capacity:body.capacity,totalHours:2,remainingSeconds:7200,maxAddHours:10,revision:'v1-15-2'};
      return {roomId:'abc',capacity:body.capacity,cost:body.cost,remaining:state.roomCards.remaining};
    }
    if (url===room+'/spend') {
      if (state.spendError) throw Object.assign(Error('点数不足'),{code:'BILLING_INSUFFICIENT',status:400});
      state.response={order:spend};
      return state.response;
    }
    if (url===topupPath) return state.response;
    if (url===orders+'/trade-1' || url===orders+'/trade-1/cancel') {
      if (state.queryError) throw Error('timeout');
      const changed={...state.response.order,status:state.status};
      if (state.status==='fulfilled') {
        if (changed.kind==='topup') state.balance+=changed.points;
        if (changed.kind==='spend') {
          state.balance-=changed.points;
          state.bill={...base,capacity:15,totalHours:2,remainingSeconds:7200,maxAddHours:10,revision:'v1-1'};
        }
      }
      state.ledger=[changed];
      return {order:changed};
    }
    throw Error(url);
  }};
  const wx={
    getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v;},
    getDeviceInfo:()=>({platform:options.platform||'android'}),
    login:({success})=>success({code:'fresh-'+(++code)}),
    requestVirtualPayment:o=>{
      payments.push(o);
      if (options.pay) options.pay(o,page);
      else o.success();
    }
  };
  vm.runInNewContext(read('room-tools/pages/billing/billing.js'), {
    wx,Page:spec=>{page={...spec,setData:(patch,done)=>{Object.assign(page.data,patch);done?.();}};},
    setTimeout:f=>{timers.set(++n,f);return n;},clearTimeout:k=>timers.delete(k),
    require:id=>{
      if (id.endsWith('/v2')) return api;
      if (id.endsWith('/billing')) return billing;
      if (id.endsWith('/presentation')) return {metrics:()=>({})};
      if (id.endsWith('/friend-share')) return require('../utils/friend-share');
      throw Error(id);
    }
  });
  page.onLoad(options.route || {roomId:'abc'});
  await page.onShow();
  const tick=async()=>{
    const [id,fn]=timers.entries().next().value;
    timers.delete(id);fn();
    await new Promise(setImmediate);
  };
  return {page,state,calls,payments,store,timers,tick};
}

test('public beta shows the welcome balance without billing or remote balance lookups',async()=>{
  const {page,calls,payments}=await load({bill:{mode:'observe',paymentReady:false},state:{roomCards:{granted:3,remaining:3}}});
  assert.equal(page.data.beta,true);
  assert.equal(page.data.cards.remaining,3);
  assert.equal(page.data.canRedeem,false);
  await page.chooseCard(tap());
  await page.confirm();
  assert.ok(calls.every(c=>c.method==='GET'));
  assert.equal(payments.length,0);
});

test('card confirmation does not depend on the virtual checkout or charge points, even after double tap',async()=>{
  const {page,calls,payments}=await load({platform:'ios',quote:{cardCost:1},state:{roomCards:{granted:3,remaining:3}}});
  assert.equal(page.data.canPay,false);
  await page.chooseCard(tap());
  assert.match(page.data.confirmText,/余 2 张/);
  page.dismiss();
  await page.confirm();
  assert.equal(calls.some(c=>c.url.endsWith('/cards')),false);
  await page.chooseCard(tap());
  await Promise.all([page.confirm(),page.confirm()]);
  assert.equal(page.data.cards.remaining,2);
  assert.equal(calls.filter(c=>c.url.endsWith('/cards')).length,1);
  assert.equal(calls.some(c=>c.url.endsWith('/spend')),false);
  assert.equal(payments.length,0);
});

test('home checks a capability only after login and consent, with stale response suppression',async()=>{
  let page,resolve;
  const store={v2UserId:'alice'};
  const api={request:(method,url)=>{
    assert.equal(method,'GET');
    assert.equal(url,orders+'?summary=1');
    return new Promise(r=>{resolve=r;});
  }};
  vm.runInNewContext(read('pages/index/index.js'),{
    wx:{getStorageSync:k=>store[k]}, Page:p=>{page=p;},require:k=>k.endsWith('/v2')?api:{}
  });
  page.setData=changes=>Object.assign(page.data,changes);
  page.active=true;page.resumeRequestId=1;
  await page.findPoints();
  page.data.consentAccepted=true;
  await page.findPoints();
  assert.equal(resolve,undefined);
  store.v2Token='session';
  const initial=page.findPoints();
  store.v2UserId='bob';resolve({pointsEnabled:true});await initial;
  assert.ok(!page.data.pointsEnabled);
  for (const result of [{pointsEnabled:true},{pointsEnabled:false},{}]) {
    const task=page.findPoints();resolve(result);await task;
    assert.equal(page.data.pointsEnabled,result.pointsEnabled===true);
  }
});

test('room and map require an available owner snapshot, direct links cannot trigger a login or leak order details',async()=>{
  for(const name of ['room','map']){
    const prefix='pages/'+name+'/'+name;
    assert.match(read(prefix+'.js'),/billing:s\.owner\?s\.billing\|\|null:null/);
    assert.match(read(prefix+'.wxml'),/wx:if="\{\{owner && billing[^"]*!devPreview[^"]*".*pages\/billing\/billing/);
  }
  for (const store of [{v2Token:''},{v2UserId:''},{sdvSafetyPrivacyV1:''}]) {
    const {page,calls}=await load({store});
    assert.equal(calls.length,0);
    assert.equal(page.data.canPay,false);
  }
  const {page,store}=await load({route:{},state:{ledger:[topup]}});
  assert.equal(page.data.historyOnly,true);
  assert.equal(page.data.canPay,false);
  assert.equal(store.billingSeenBy,'alice');
  assert.equal(page.onShareAppMessage().path,'/pages/index/index');
  assert.ok(!JSON.stringify(page.onShareAppMessage()).includes(topup.orderId));
});

test('free boundary, upgrades and 12h cap plus cumulative hourly discounts in points',()=>{
  const free=billing.describe(base);
  assert.equal(free.free,true);
  assert.deepEqual(free.plans.map(p=>p.cost),[10,20,40]);
  for(const input of [{players:9},{roundSeconds:901}]) assert.equal(billing.describe({...base,...input}).free,false);
  const b=billing.describe({...base,capacity:15,players:31,totalHours:3,requiredCapacity:60,maxAddHours:8});
  assert.equal(billing.eligible(b,30,0),false);
  assert.equal(billing.eligible(b,60,0),true);
  assert.equal(b.plans.at(-1).cost,30);
  assert.equal(billing.eligible(b,60,1),false);
  assert.equal(billing.eligible(b,15,9),false);
  assert.equal(billing.extension(b,200).hours,8);
  assert.equal(billing.extension(b,1).cost,4);
  assert.equal(billing.extension(b,3).cost,14);
  assert.equal(billing.eligible(billing.describe({...base,maxAddHours:0}),15,0),false);
  assert.equal(billing.extension(billing.describe({...base,capacity:30,totalHours:12,maxAddHours:0}),1),null);
});

test('iOS, desktop, unconfigured, observation, no sync, review and duplicate pending cannot submit',async()=>{
  for (const options of [{platform:'ios'},{platform:'devtools'},{bill:{mode:'observe'}},
    {bill:{paymentReady:false}},{bill:{paymentEnv:null}},{state:{ledgerError:true}},
    {state:{ledger:[topup]}},{state:{ledger:[{...spend,status:'review'}]}},{state:{balanceError:true}}]) {
    const {page,calls}=await load(options);
    assert.equal(page.data.canPay,false);
    await page.choose(tap());page.chooseTopup(add10);await page.confirm();
    assert.equal(calls.some(c=>c.method==='POST'&&c.url!==balancePath),false);
    if(options.platform==='ios') assert.equal(page.data.balance,12);
    if(options.state?.balanceError) assert.equal(page.data.balance,null);
    if(options.bill) assert.ok(!calls.some(c=>c.url===balancePath));
  }
});

test('dismiss, changed quote, environment, balance or switched account stop before a debit',async()=>{
  for(const change of ['unavailable','dismiss','quote','environment','user','balance']){
    const {page,calls,state,store}=await load();
    if(change==='unavailable') state.quote.available=false;
    await page.choose(tap());
    if(change==='dismiss') page.dismiss();
    if(change==='quote') state.quote.amountFen=1100;
    if(change==='environment') state.bill.paymentEnv='production';
    if(change==='user') store.v2UserId='bob';
    if(change==='balance') state.balance=50;
    await page.confirm();
    assert.equal(calls.some(c=>c.url===room+'/spend'),false);
    assert.equal(page.data.confirmOpen,false);
  }
});

test('insufficient balance opens quick topup, correctly priced packages only, recharge never auto spends',async()=>{
  const {page,state,calls,payments}=await load({state:{balance:4,status:'fulfilled'}});
  await page.choose(tap());
  assert.equal(page.data.topupsOpen,true);
  assert.equal(page.data.confirmOpen,false);
  assert.equal(page.data.shortfall,6);
  assert.equal(page.data.suggested,10);
  assert.deepEqual(Array.from(page.data.packages,p=>p.points),[10,20,30,50,100]);
  assert.equal(billing.packages({packages:[{points:10,amountFen:100}]}).length,0);
  page.chooseTopup(add10);
  assert.match(page.data.confirmText,/4 → 14 点/);
  await Promise.all([page.confirm(),page.confirm()]);
  assert.equal(payments.length,1);
  assert.equal(payments[0].signData,signData);
  assert.equal(page.data.balance,14);
  assert.equal(page.data.bill.capacity,0);
  assert.equal(page.data.entries[0].pointsText,'+10 点');
  assert.ok(!calls.some(c=>c.url===room+'/spend'));
  assert.ok(!JSON.stringify(page.data).includes('fresh-'));
  assert.equal(calls.filter(c=>c.url===topupPath).length,1);
  assert.equal(calls.find(c=>c.url===topupPath).body.roomId,undefined);
});

test('explicit debit uses expected balance and fresh code, never invokes WeChat checkout',async()=>{
  const {page,calls,payments}=await load({state:{status:'fulfilled'},route:{liveRoom:'abc'}});
  await Promise.all([page.choose(tap()),page.choose(tap())]);
  assert.match(page.data.confirmText,/12 → 2 点/);
  await Promise.all([page.confirm(),page.confirm()]);
  assert.equal(payments.length,0);
  const spends=calls.filter(c=>c.url===room+'/spend');
  assert.equal(spends.length,1);
  assert.equal(spends[0].body.points,10);
  assert.equal(spends[0].body.expectedBalance,12);
  assert.equal(spends[0].body.code,'fresh-3');
  assert.match(spends[0].body.commandId,/^[\da-f-]{36}$/);
  assert.equal(page.data.entries[0].pointsText,'−10 点');
  assert.equal(page.data.bill.capacity,15);
  assert.equal(page.data.balance,2);
});

test('native callback never credits points, bounded polling, manual refresh fulfills',async()=>{
  const {page,state,timers,tick}=await load();
  page.chooseTopup(add10);await page.confirm();
  assert.equal(page.data.balance,12);
  assert.equal(page.data.canPay,false);
  for(let i=0;i<4;i++) await tick();
  assert.equal(timers.size,0);
  assert.equal(page.data.pending.orderId,topup.orderId);
  state.status='fulfilled';
  await page.refresh();
  assert.equal(page.data.pending,null);
  assert.equal(page.data.balance,22);
  assert.match(page.data.notice,/未自动扣点/);
});

test('cancellation and failure reconcile on server; client cancellation can still be fulfilled',async()=>{
  for(const status of ['closed','fulfilled','pending']){
    const {page,calls}=await load({state:{status},pay:o=>o.fail({errMsg:status==='pending'?'fail':'fail cancel'})});
    page.chooseTopup(add10);await page.confirm();
    assert.ok(calls.some(c=>c.method==='POST' && c.url.endsWith('/cancel')));
    assert.equal(page.data.balance,status==='fulfilled'?22:12);
    assert.equal(page.data.canPay,status!=='pending');
  }
});

test('duplicate order without payment data and mismatched coin payload cannot launch checkout',async()=>{
  for (const response of [{order:topup}, {order:topup,payData:{...payData,signData:'not-json'}},
    ...[{currencyType:'USD'},{buyQuantity:20},{outTradeNo:'wrong'},{env:0},{goodsPrice:1000}].map(patch=>({
      order:topup,payData:{...payData,signData:JSON.stringify({...JSON.parse(signData),...patch})}
    })),
    {order:{...topup,amountFen:2000},payData}]) {
    const {page,payments}=await load({state:{response}});
    page.chooseTopup(add10);await page.confirm();
    assert.equal(payments.length,0);
  }
});

test('pending order recovery after returning to page and failed query',async()=>{
  const {page,state,timers}=await load({state:{queryError:true}});
  page.chooseTopup(add10);await page.confirm();
  assert.equal(page.data.orderError,true);
  assert.equal(page.data.canPay,false);
  page.onHide();
  assert.equal(timers.size,0);
  state.ledger=[topup];state.queryError=false;
  await page.onShow();
  assert.equal(page.data.pending.orderId,topup.orderId);
  state.status='closed';await page.refresh();
  assert.equal(page.data.canPay,true);
});

test('payment sheet hiding the page and returning after cancellation preserves reconciliation',async()=>{
  const {page,calls}=await load({state:{status:'closed'},pay:(o,p)=>{
    p.onHide();o.fail({errMsg:'requestVirtualPayment:fail cancel'});
  }});
  page.chooseTopup(add10);await page.confirm();
  assert.equal(calls.filter(c=>c.url.endsWith('/cancel')).length,0);
  await page.onShow();
  assert.equal(calls.filter(c=>c.url.endsWith('/cancel')).length,1);
  assert.equal(page.data.canPay,true);
  assert.equal(page.data.pending,null);
  assert.match(page.data.notice,/取消/);
});

test('legacy receipts never create points ledger entries or expose purchases when feature is off',async()=>{
  const {page}=await load({route:{legacy:'1'},state:{ledger:[{...spend,kind:'room',status:'fulfilled'}]}});
  assert.equal(page.data.canPay,false);
  assert.equal(page.data.entries.length,0);
  assert.equal(page.data.orders[0].family,'原房间订单');
});

test('only the same active foreground room can preserve an existing location session on the way to billing',()=>{
  const methods=read('pages/map/map.js').match(/  enterAllowance\(\) \{[\s\S]*?(?=  closeEmergencyControl\()/)[0];
  const loc={canBackground:()=>false,status:()=>({running:true,roomId:'abc',matchId:'match'})};
  const map=vm.runInNewContext('({'+methods+'})',{loc});
  map.data={owner:true,billing:base,roomId:'abc',match:{id:'match'}};
  assert.equal(map.keepRoomTracking(),false);
  map.enterAllowance();
  assert.equal(map.keepRoomTracking(),true);
  map.data.match.id='next';
  assert.equal(map.keepRoomTracking(),false);
  map.data.match.id='match';
  map.cancelAllowance();
  assert.equal(map.keepRoomTracking(),false);
  map.data.owner=false;
  map.enterAllowance();
  assert.equal(map.keepRoomTracking(),false);
  loc.canBackground=()=>true;
  assert.equal(map.keepRoomTracking(),true);
});

test('a single type of welcome pass, no phantom cards at zero, every fresh tier includes two hours',async()=>{
  const service=require('../cat-mouse-server/v2/room-billing');
  const {cardCost}=require('../cat-mouse-server/v2/room-cards');
  const room={owner_id:'alice',state:{members:[{id:'alice'}],rules:{hidingMs:60000,chasingMs:840000}}};
  const now=Date.now();
  assert.deepEqual(billing.cardPlans(),[15,30,60].map(capacity=>({capacity,cards:cardCost(0,capacity)})));
  for (const {capacity,cards} of billing.cardPlans()) {
    const order=service.quote(room,{capacity},now);
    assert.equal(order.totalHours,2);
    assert.equal(order.amountFen,cards*1000);
  }
  for (let remaining=0;remaining<=3;++remaining) {
    const {page}=await load({bill:{mode:'observe',paymentReady:false},state:{roomCards:{granted:3,remaining}}});
    assert.equal(page.data.cards.slots.length,remaining);
    assert.equal(new Set(page.data.cards.slots).size,remaining);
    assert.deepEqual(page.data.cards.plans,billing.cardPlans());
    assert.equal(page.data.canRedeem,false);
  }
  for(const file of ['components/welcome-letter/welcome-letter.wxml','room-tools/pages/billing/billing.wxml']){
    assert.match(read(file),/golden-pass\.svg/);
    assert.doesNotMatch(read(file),/letter\/pass\.svg|team-(cat|mouse)\.png/);
  }
});
test('more players change card cost only, adding time is a separate action',()=>{
  const b=require('../cat-mouse-server/v2/room-billing');
  const {cardCost}=require('../cat-mouse-server/v2/room-cards');
  const room={owner_id:'alice',state:{members:[{id:'alice'}],rules:{hidingMs:60000,chasingMs:840000}}};
  const now=Date.now();
  b.apply(room,b.quote(room,{capacity:15},now),now);
  room.state.billing.usedMs=room.state.billing.roomUsedMs=30*60000;
  for(const [from,capacity,price] of [[15,30,1],[30,60,2]]){
    const upgrade=b.quote(room,{capacity},now);
    assert.equal(cardCost(from,capacity),price);
    assert.equal(upgrade.totalHours,2);
    b.apply(room,upgrade,now);
    assert.equal(b.describe(room,now).remainingSeconds,90*60);
  }
  const next=b.quote(room,{capacity:60,addHours:1},now);
  b.apply(room,next,now);
  assert.equal(b.describe(room,now).remainingSeconds,150*60);
});
