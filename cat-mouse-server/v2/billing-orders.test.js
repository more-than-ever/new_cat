'use strict';
const {test,before,after} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {createServer} = require('./server');
const {configure} = require('./billing-routes');
const {paymentArgs,createProvider} = require('./wechat-xpay');
const {Orders} = require('./billing-orders');

const config = {
  appId:'wxTestBilling',appKey:'example-test-only',offerId:'999',env:1,
  pushToken:'example-test-token',aesKey:crypto.randomBytes(32)
};
const env = {
  NODE_ENV:'test', ENABLE_LOCAL_TEST_IDENTITIES:'true', DATA_DIR:'memory://',
  WECHAT_APP_ID:config.appId, WECHAT_APP_SECRET:'fake',
  ROOM_BILLING_MODE:'enforce', WX_XPAY_ENV:'sandbox', WX_XPAY_SANDBOX_KEY:config.appKey,
  WX_XPAY_OFFER_ID:config.offerId, WX_XPAY_PUSH_TOKEN:config.pushToken,
  WX_XPAY_PUSH_AES_KEY:config.aesKey.toString('base64').slice(0,43),
  WX_XPAY_POINTS_PER_YUAN:'1'
};
const {provider} = configure(env);
let server,base,fake;
const balances=new Map(),debits=[];
const states=new Map(),sent=[];
const seq = () => crypto.randomUUID();

before(async () => {
  if (process.env.BILLING_TEST_URL) {
    const local = new URL(process.env.BILLING_TEST_URL);
    assert.equal(local.hostname,'127.0.0.1');
    assert.equal(local.pathname,'/billing_orders_test');
    assert.ok(!local.search && !local.hash);
    env.DATABASE_URL=local.href;
  }
  fake = {
    ...provider,
    identity: openid => openid.slice('openid-'.length),
    async login(actor,code) {
      if (code !== 'test-login') throw Error('login failed');
      return {openid:'openid-'+actor,sign:o=>paymentArgs(config,o,'test-session-only')};
    },
    async balance(session) { return balances.get(session.openid) ?? 0; },
    async debit(session,ip,item) {
      const balance=balances.get(session.openid)-item.points;
      assert.ok(balance>=0);
      balances.set(session.openid,balance);
      debits.push(item);
      return {orderId:item.orderId,balance};
    },
    async query(row) {
      const mock=states.get(row.id);
      if (!mock) throw Error('timeout');
      return {order_id:row.id,order_type:0,env_type:2,order_fee:row.quote.amountFen,
        paid_fee:row.quote.amountFen,wx_order_id:'wx'+row.id,...mock};
    },
    async notify(id) { sent.push(id); }
  };
  server=await createServer({env,billingProvider:fake});
  await new Promise(resolve=>server.server.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.server.address().port+'/api/v2/';
});
after(async()=>{ if (server) await server.close(); });

async function request(path,actor,data,expected=200) {
  const r=await fetch(base+path,{
    method:data?'POST':'GET',headers:{'content-type':'application/json',authorization:'Bearer '+actor?.token},
    body:data&&JSON.stringify(data)
  });
  const text=await r.text();
  assert.equal(r.status,expected,text.slice(0,120));
  return text.startsWith('{')?JSON.parse(text):text;
}
async function setup(userId) {
  const host=await server.store.createSession(userId), other=await server.store.createSession();
  const {roomId:id}=await server.service.create(host.id,{
    nickname:'测试',total:8,cats:2,mice:6,chaseMinutes:16,
    venue:{lat:32,lng:118,radiusM:200,confirmed:true}
  });
  const path='rooms/'+id+'/billing';
  const plan=async(capacity=15,addHours=0)=> {
    const q=await request(path+'/quote',host,{capacity,addHours});
    return {...q,expectedBalance:balances.get('openid-'+host.id)??0,commandId:seq(),code:'test-login'};
  };
  return {host,other,id,path,plan};
}
function delivery(order,host,extra={}) {
  return {
    OpenId:'openid-'+host.id,Event:'xpay_coin_pay_notify',OutTradeNo:order.orderId,Env:1,
    CoinInfo:{Quantity:order.points,ActualPrice:order.amountFen,OrigPrice:order.amountFen,Attach:order.orderId},
    WeChatPayInfo:{MchOrderNo:'wx'+order.orderId},...extra
  };
}
const signature=items=>crypto.createHash('sha1').update(items.sort().join('')).digest('hex');
const notify='billing/wechat/notify';
function push(event,status=200,appId=config.appId) {
  const timestamp=String(Math.floor(Date.now()/1000)),nonce=seq(),body=Buffer.from(JSON.stringify(event));
  const len=Buffer.alloc(4);len.writeUInt32BE(body.length);
  const raw=Buffer.concat([crypto.randomBytes(16),len,body,Buffer.from(appId)]);
  const cipher=crypto.createCipheriv('aes-256-cbc',config.aesKey,config.aesKey.subarray(0,16));
  cipher.setAutoPadding(false);
  const pad=32-raw.length%32;
  const Encrypt=Buffer.concat([cipher.update(raw),cipher.update(Buffer.alloc(pad,pad)),cipher.final()]).toString('base64');
  const sig=signature([config.pushToken,timestamp,nonce,Encrypt]);
  return request(notify+'?'+new URLSearchParams({timestamp,nonce,msg_signature:sig}),null,{Encrypt},status);
}

test('free beta by default, explicit off disables the gift, enforce needs a complete provider, sandbox cannot run in production',()=>{
  assert.equal(configure({}).mode,'observe');
  assert.equal(configure({ROOM_BILLING_MODE:'off'}).mode,'off');
  assert.equal(configure({...env,ROOM_BILLING_MODE:'observe'}).ready,false);
  assert.throws(()=>configure({ROOM_BILLING_MODE:'enforce'}),/CONFIG_REQUIRED/);
  assert.throws(()=>configure({...env,NODE_ENV:'production'}),/UNAVAILABLE/);
  assert.throws(()=>configure({...env,WX_XPAY_ENV:'production'}),/UNAVAILABLE/);
  assert.throws(()=>configure({...env,WX_XPAY_SANDBOX_KEY:undefined}),/UNAVAILABLE/);
  assert.throws(()=>configure({...env,WX_XPAY_POINTS_PER_YUAN:'10'}),/UNAVAILABLE/);
});
test('WeChat request signs exactly the outgoing bytes and reuses the stable access token',async()=>{
  const calls=[];
  const sdk=createProvider(env,config,async(url,params)=>{
    calls.push([new URL(url),params.body]);
    return {ok:true,json:async()=>calls.length===1?{access_token:'test',expires_in:7200}:{errcode:0,order:{status:2}}};
  });
  await sdk.query({id:'id',openid:'op'});
  await sdk.notify('id');
  assert.equal(calls.length,3);
  assert.equal(calls[1][1],'{"openid":"op","env":1,"order_id":"id"}');
  for (const [url,bytes] of calls.slice(1)) {
    assert.equal(url.searchParams.get('pay_sig'),crypto.createHmac('sha256',config.appKey).update(url.pathname+'&'+bytes).digest('hex'));
  }
});
const topup = (points=10)=>({points,amountFen:points*100,commandId:seq(),code:'test-login'});
const recharge=(host,input=topup(),status=200)=>request('billing/topups',host,input,status);
const orderPath=order=>'billing/orders/'+order.orderId;

test('balance and debit use the logged-in wallet, exact request bytes and integer points',async()=>{
  const calls=[];
  const session={openid:'test',signature:bytes=>crypto.createHmac('sha256','temporary').update(bytes).digest('hex')};
  const replies=[{access_token:'fake',expires_in:7200},{errcode:0,balance:30},
    {errcode:0,order_id:'test-id',balance:20},{errcode:268490006},{errcode:0,balance:-10}];
  const sdk=createProvider(env,config,async(url,options)=>{
    calls.push([new URL(url),options.body]);
    return {ok:true,json:async()=>replies.shift()};
  });
  const ip='127.0.0.1';
  assert.equal(await sdk.balance(session,ip),30);
  const input={points:10,orderId:'test-id',productId:'cm_room_15'};
  assert.deepEqual(await sdk.debit(session,ip,input),{orderId:'test-id',balance:20});
  await assert.rejects(sdk.debit(session,ip,input),/BILLING_INSUFFICIENT/);
  await assert.rejects(sdk.balance(session,ip),/BILLING_UNAVAILABLE/);
  assert.equal(calls[1][0].pathname,'/xpay/query_user_balance');
  assert.equal(calls[2][0].pathname,'/xpay/currency_pay');
  assert.equal(JSON.parse(calls[2][1]).amount,10);
  assert.equal(JSON.parse(calls[2][1]).order_id,input.orderId);
  for (const [url,bytes] of calls.slice(1)) {
    assert.equal(url.searchParams.get('signature'),session.signature(bytes));
    assert.equal(url.searchParams.get('pay_sig'),crypto.createHmac('sha256',config.appKey).update(url.pathname+'&'+bytes).digest('hex'));
    assert.equal(JSON.parse(bytes).openid,session.openid);
    assert.equal(JSON.parse(bytes).user_ip,ip);
  }
});

test('personal top-up before room creation signs once, protects wallet history and rejects tampering',async()=>{
  const host=await server.store.createSession(), other=await server.store.createSession();
  const input=topup(30);
  const wallet=await request('billing/wallet',host);
  assert.equal(wallet.paymentEnv,'sandbox');
  assert.equal(wallet.paymentReady,true);
  assert.deepEqual(wallet.packages,[10,20,30,50,100].map(points=>({points,amountFen:points*100})));
  assert.equal((await recharge(host,{...input,amountFen:1},400)).error,'BILLING_INVALID');
  assert.equal((await recharge(host,topup(1),400)).error,'BILLING_INVALID');
  assert.equal((await recharge(host,{...input,roomId:seq()},400)).error,'BILLING_INVALID');
  assert.equal((await recharge(host,{...input,code:'other'},400)).error,'BILLING_UNAVAILABLE');
  const results=await Promise.all([recharge(host,input),recharge(host,input)]);
  const {order,payData}=results.find(r=>r.payData);
  assert.equal(results.filter(r=>r.payData).length,1);
  assert.equal(results[0].order.orderId,results[1].order.orderId);
  assert.equal(order.kind,'topup');
  assert.equal(order.roomId,null);
  assert.equal(order.points,30);
  assert.equal(payData.mode,'short_series_coin');
  assert.deepEqual(JSON.parse(payData.signData),{offerId:config.offerId,buyQuantity:30,env:1,currencyType:'CNY',
    outTradeNo:order.orderId,attach:order.orderId});
  assert.equal(payData.signature,crypto.createHmac('sha256','test-session-only').update(payData.signData).digest('hex'));
  assert.equal(payData.paySig,crypto.createHmac('sha256',config.appKey).update('requestVirtualPayment&'+payData.signData).digest('hex'));
  assert.equal((await recharge(host,{...topup(),commandId:input.commandId},400)).error,'BILLING_CHANGED');
  assert.equal((await recharge(host,topup(),400)).error,'BILLING_PENDING');
  assert.deepEqual((await request('billing/wallet',host)).orders,[order]);
  assert.deepEqual(await request('billing/orders?summary=1',host),{hasOrders:true,pointsEnabled:true,roomCards:3});
  assert.deepEqual(await request('billing/orders?summary=1',other),{hasOrders:false,pointsEnabled:true,roomCards:3,welcomeCards:3});
  assert.doesNotMatch(JSON.stringify(results),/openid-|test-session-only|example-test-only/);
  assert.deepEqual((await request('billing/wallet',other)).orders,[]);
  await request(orderPath(order),other,null,403);
  await request('billing/balance',host,{code:'other'},400);
});

test('a pending checkout blocks a debit, even for a different room and session on the same account',async()=>{
  const {host}=await setup(), other=await setup(host.id);
  balances.set('openid-'+host.id,20);
  const {order}=await recharge(host);
  const q=await other.plan();
  assert.equal((await request(other.path+'/spend',other.host,q,400)).error,'BILLING_PENDING');
  assert.equal(balances.get('openid-'+host.id),20);
  states.set(order.orderId,{status:6});
  await request(orderPath(order),host);
  const first=await other.plan(),second=await other.plan();
  const retry=await Promise.all([first,second].map(data=>fetch(base+other.path+'/spend',{
    method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+other.host.token},
    body:JSON.stringify(data)
  }).then(r=>r.json())));
  assert.equal(retry.filter(r=>r.order?.status==='fulfilled').length,1);
  assert.ok(retry.some(r=>['BILLING_INVALID_PLAN','BILLING_CHANGED','BILLING_PENDING'].includes(r.error)));
  assert.equal(balances.get('openid-'+host.id),10);
});

test('safe-mode URL check, wrong app, payer, points, fee and replay. Top-ups never unlock rooms automatically',async()=>{
  const {host,other,path}=await setup();
  const {order}=await recharge(host);
  const timestamp=String(Math.floor(Date.now()/1000)),nonce='nonce',echostr='echo';
  const sig=signature([config.pushToken,timestamp,nonce]);
  assert.equal(await request(notify+'?'+new URLSearchParams({timestamp,nonce,echostr,signature:sig})),echostr);
  const event=delivery(order,host);
  await request(notify,null,event,403);
  await push(event,403,'otherApp');
  await push({...event,Env:0},403);
  await push(delivery(order,other),503);
  await push({...event,CoinInfo:{...event.CoinInfo,Quantity:11}},503);
  await push({...event,CoinInfo:{...event.CoinInfo,ActualPrice:1,OrigPrice:1}},503);
  assert.deepEqual(await Promise.all([push(event),push(event)]),['success','success']);
  assert.equal((await server.store.query('SELECT openid FROM room_orders WHERE id=$1',[order.orderId])).rows[0].openid,'');
  assert.equal((await request(orderPath(order),host)).order.status,'fulfilled');
  assert.equal((await request(path,host)).capacity,0);
  const refund={Event:'xpay_refund_notify',MchOrderId:order.orderId,OpenId:event.OpenId,RetCode:0,RefundFee:1000};
  await push(refund);
  await push(refund);
  assert.equal((await request(orderPath(order),host)).order.status,'review');
  assert.equal((await request(path,host)).capacity,0);
});

test('one verified 30-point wallet pays 10 + 6 + 4, then another 10 in a new room after deletion and relogin',async()=>{
  const {host,other,path,plan,id}=await setup();
  const pack=topup(30), {order}=await recharge(host,pack);
  const poll=orderPath(order)+'/cancel';
  states.set(order.orderId,{status:2});
  assert.equal((await request(poll,host,{})).order.status,'pending');
  states.set(order.orderId,{status:4});
  assert.equal((await request(poll,host,{})).order.status,'fulfilled');
  await push(delivery(order,host));
  assert.equal(sent.includes(order.orderId),false);
  // Mock only the balance on WeChat. No application balance is granted by the callback.
  balances.set('openid-'+host.id,30);
  assert.deepEqual(await request('billing/balance',host,{code:'test-login'}),{balance:30});
  assert.deepEqual(await request('billing/balance',other,{code:'test-login'}),{balance:0});
  await request(path,other,null,403);
  const input=await plan();
  await request(path+'/spend',other,input,403);
  assert.equal((await request(path+'/orders',host,input,400)).error,'BILLING_DISABLED');
  assert.equal((await request(path+'/spend',host,{...input,points:1},400)).error,'BILLING_CHANGED');
  assert.equal((await request(path+'/spend',host,{...input,commandId:pack.commandId},400)).error,'BILLING_CHANGED');
  for (const [add,points,hours,left] of [[0,10,2,20],[1,6,3,14],[1,4,4,10]]) {
    const q=await plan(15,add);
    assert.equal(q.points,points);
    const {order:spent,balance}=await request(path+'/spend',host,q);
    assert.equal(spent.status,'fulfilled');
    assert.equal(spent.kind,'spend');
    assert.equal(balance,left);
    assert.equal((await request(path+'/spend',host,q)).order.orderId,spent.orderId);
    assert.equal(debits.filter(v=>v.orderId===spent.orderId).length,1);
    await push(delivery(spent,host),503);
    assert.equal((await request(path,host)).totalHours,hours);
  }
  await server.store.query('DELETE FROM rooms WHERE id=$1',[id]);
  const next=await setup(host.id);
  assert.equal(next.host.id,host.id);
  assert.deepEqual(await request('billing/balance',next.host,{code:'test-login'}),{balance:10});
  const result=await request(next.path+'/spend',next.host,await next.plan());
  assert.equal(result.balance,0);
  assert.equal((await request('billing/wallet',next.host)).orders.length,5);
  assert.equal((await request(next.path,next.host)).capacity,15);
});

test('unknown checkout cannot be marked paid or aborted by the client. Closed orders permit a fresh checkout',async()=>{
  const {host}=await setup();
  const {order}=await recharge(host);
  const cancel=orderPath(order)+'/cancel';
  assert.equal((await request(cancel,host,{success:true})).order.status,'pending');
  states.set(order.orderId,{status:6});
  assert.equal((await request(cancel,host,{})).order.status,'closed');
  const retry=await recharge(host);
  states.set(retry.order.orderId,{status:4});
  assert.equal((await request(orderPath(retry.order)+'/cancel',host,{})).order.status,'fulfilled');
  await push(delivery(order,host),503);
  assert.equal((await request(orderPath(order),host)).order.status,'review');
});
test('wrong price, environment, payer and expired unknown orders require review',async()=>{
  const orders=new Orders(server.store,server.service,fake,async()=>{});
  for(const mock of [{paid_fee:1},{env_type:1},{openid:'other'},null]){
    const {host}=await setup();
    const {order}=await recharge(host);
    if(mock) states.set(order.orderId,{status:4,...mock});
    else {
      await server.store.query('UPDATE room_orders SET created_at=1 WHERE id=$1',[order.orderId]);
      await orders.sweep();
    }
    assert.equal((await request(orderPath(order),host)).order.status,'review');
    assert.equal((await recharge(host,topup(),400)).error,'BILLING_PENDING');
  }
});
test('recovery quarantines interrupted debits and does not query or debit them again',async()=>{
  const {host,id}=await setup();
  const orderId=seq(),cmd=seq();
  await server.store.query("INSERT INTO room_orders(id,room_id,payer,command_id,openid,env,quote,status,created_at,kind) VALUES ($1,$2,$3,$4,'',1,'{}','pending',1,'spend')",[orderId,id,host.id,cmd]);
  await new Orders(server.store,server.service,fake,async()=>{}).sweep();
  assert.equal((await request('billing/orders/'+orderId,host)).order.status,'review');
  assert.equal(debits.some(v=>v.orderId===orderId),false);
});
test('legacy goods already in flight can still settle, without re-enabling direct room orders',async()=>{
  const {host,id,path,plan}=await setup();
  const quote=await plan(), orderId=seq();
  delete quote.code;
  await server.store.query("INSERT INTO room_orders(id,room_id,payer,command_id,openid,env,quote,status,created_at) VALUES ($1,$2,$3,$4,$5,1,$6,'pending',$7)",[orderId,id,host.id,seq(),'openid-'+host.id,JSON.stringify(quote),Date.now()]);
  states.set(orderId,{status:2});
  assert.equal((await request('billing/orders/'+orderId,host)).order.status,'fulfilled');
  assert.equal((await request(path,host)).capacity,15);
  assert.equal(sent.includes(orderId),true);
});

test('two concurrent WeChat logins grant just three cards to the authenticated user, never client-selected IDs',async t=>{
  const openid='test-'+seq();
  t.mock.method(require('./organizer/steps'),'exchange',async(_,code)=>{
    if (!code) throw Error('LOGIN_FAILED');
    return {openid:code==='third'?'another-'+openid:openid};
  });
  const login=code=>request('session/wechat',null,{code,id:seq(),roomCards:30});
  const logins=await Promise.all(['first','second'].map(login));
  assert.equal(logins[0].id,logins[1].id);
  assert.deepEqual(logins.map(x=>x.welcomeCards).sort(),[0,3]);
  assert.deepEqual(logins.map(x=>x.roomCards),[3,3]);
  assert.notEqual(logins[0].token,logins[1].token);
  const other=await login('third');
  assert.notEqual(logins[0].id,other.id);
  assert.equal(other.welcomeCards,3);
  const {id}=logins[0];
  const f=await setup(id);
  const redeem=async session=>request(f.path+'/cards',session,
    {commandId:seq(),capacity:15,revision:'v1-0',expectedCards:3,cost:1});
  assert.equal((await redeem(logins[0])).remaining,2);
  await server.store.deleteSession(logins[0].token);
  const returning=await login('return');
  assert.equal(returning.welcomeCards,0);
  assert.equal(returning.roomCards,2);
  assert.equal((await request('billing/wallet',logins[1])).roomCards.remaining,2);
  assert.equal((await request('billing/wallet',other)).roomCards.remaining,3);
});

test('cached login is credited once, only the owner can redeem, card upgrades keep time and do not debit WeChat',async()=>{
  const {host,other,id,path}=await setup();
  const wallet=async()=>(await request('billing/wallet',host)).roomCards;
  assert.deepEqual(await wallet(),{granted:3,remaining:3,uses:[],awarded:3});
  assert.deepEqual(await wallet(),{granted:3,remaining:3,uses:[]});
  const before=debits.length;
  const issue={commandId:seq(),capacity:15,revision:'v1-0',expectedCards:3,cost:1};
  const redeem=(body,status)=>request(path+'/cards',host,body,status);
  await request(path+'/cards',other,issue,403);
  await request(path+'/cards',null,issue,401);
  for (const patch of [{cost:0},{cost:2},{capacity:60},{revision:'old'},{expectedCards:2},{addHours:1},{commandId:'bad'}]) {
    await redeem({...issue,...patch},400);
  }
  const [a,b]=await Promise.all([redeem(issue),redeem(issue)]);
  assert.deepEqual(a,b);
  assert.equal(a.remaining,2);
  assert.equal((await request(path,host)).totalHours,2);
  const q=await request(path+'/quote',host,{capacity:30,addHours:0});
  assert.equal(q.cardCost,1);
  const upgrade={...issue,commandId:seq(),revision:q.revision,capacity:30,expectedCards:2};
  assert.equal((await redeem(upgrade)).remaining,1);
  assert.equal((await request(path,host)).totalHours,2);
  assert.equal((await request(path,host)).capacity,30);
  assert.equal((await request('billing/orders',host)).orders.length,0);
  assert.equal(debits.length,before);
  assert.equal('roomCards' in await server.service.read(id,host.id),false);
  await server.store.query('DELETE FROM rooms WHERE id=$1',[id]);
  const last=await setup(host.id);
  await request(last.path+'/cards',last.host,{...issue,commandId:seq(),expectedCards:1});
  assert.deepEqual((await wallet()).uses.map(u=>u.remaining),[0,1,2]);
  const session=await server.store.createSession(host.id);
  assert.equal((await request('billing/orders?summary=1',session)).roomCards,0);
  const empty=await setup(host.id);
  assert.equal((await request(empty.path+'/cards',empty.host,{...issue,commandId:seq(),expectedCards:0},400)).error,'ROOM_CARDS_CHANGED');
  assert.equal((await wallet()).remaining,0);
});

test('card redemption rolls back on storage failure and serializes independent requests across rooms',async t=>{
  const f=await setup(), g=await setup(f.host.id);
  const wallet=async()=>(await request('billing/wallet',f.host)).roomCards;
  await wallet();
  const body=()=>({cost:2,capacity:30,expectedCards:3,revision:'v1-0',commandId:seq()});
  const fail=t.mock.method(server.store,'save',async()=>{throw Error('test db failure');});
  await request(f.path+'/cards',f.host,body(),500);
  fail.mock.restore();
  assert.equal((await wallet()).remaining,3);
  assert.equal((await request(f.path,f.host)).capacity,0);
  const both=await Promise.all([f,g].map(r=>fetch(base+r.path+'/cards',{
    method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+r.host.token},
    body:JSON.stringify(body())
  }).then(r=>r.json())));
  assert.equal(both.filter(r=>r.remaining===1).length,1);
  assert.equal(both.filter(r=>r.error==='ROOM_CARDS_CHANGED').length,1);
  assert.equal((await wallet()).uses.length,1);
  assert.equal((await wallet()).remaining,1);
});

test('public beta awards cards but refuses redemption and charging, even if called directly',async()=>{
  const beta=await createServer({env:{NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:'memory://'}});
  try {
    await new Promise(resolve=>beta.server.listen(0,'127.0.0.1',resolve));
    const url='http://127.0.0.1:'+beta.server.address().port+'/api/v2/';
    const session=await fetch(url+'session/test',{method:'POST'}).then(r=>r.json());
    assert.equal(session.welcomeCards,3);
    const headers={authorization:'Bearer '+session.token,'content-type':'application/json'};
    for(const path of ['rooms/'+seq()+'/billing/cards','billing/topups','rooms/'+seq()+'/billing/spend']) {
      const r=await fetch(url+path,{headers,method:'POST',body:'{}'});
      assert.equal(r.status,400);
    }
    const summary=await fetch(url+'billing/wallet',{headers}).then(r=>r.json());
    assert.equal(summary.mode,'observe');
    assert.equal(summary.paymentReady,false);
    assert.equal(summary.roomCards.remaining,3);
  } finally { await beta.close(); }
});
