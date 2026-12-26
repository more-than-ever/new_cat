'use strict';
const { configuration } = require('./wechat-xpay');
const { Orders, PACKAGES } = require('./billing-orders');
const { PointSpends } = require('./point-spends');
const billing = require('./room-billing');
const cards = require('./room-cards');

function configure(env, testProvider) {
  const {mode,provider} = configuration(env);
  const pay = testProvider || provider;
  if (mode === 'enforce' && !pay?.ready) throw Error('BILLING_CONFIG_REQUIRED');
  return { mode, provider:pay, ready:mode === 'enforce' && Boolean(pay?.ready) };
}

function register({app,store,service,auth,route,rateLimit,broadcastRoom,config}) {
  const {mode,provider,ready} = config;
  const orders = new Orders(store,service,provider,broadcastRoom);
  const spends = new PointSpends(store,service,provider,broadcastRoom);
  const paymentEnv = provider ? (provider.environment === 1 ? 'sandbox' : 'production') : null;
  const clientIp = req => (req.ip || '').replace(/^::ffff:/,'');
  function requirePay() {
    if (mode === 'off') throw Error('BILLING_DISABLED');
    if (!ready) throw Error('BILLING_UNAVAILABLE');
  }
  const root = '/api/v2/rooms/:id/billing';
  const ledger = '/api/v2/billing/orders';
  async function owner(req) {
    const actor = await auth(req);
    if (mode === 'off') throw Error('BILLING_DISABLED');
    rateLimit('plan:'+actor,90,60000);
    const room = await store.room(req.params.id);
    if (!room) throw Error('ROOM_NOT_FOUND');
    if (room.owner_id !== actor) throw Error('FORBIDDEN');
    return room;
  }
  app.get(root,route(async req => {
    const room = await owner(req);
    return {
      ...billing.describe(room,service.now(),mode,ready),
      paymentEnv
    };
  }));
  app.post(root+'/quote',route(async req => {
    const room=await owner(req);
    const q = billing.quote(room,req.body,service.now());
    const cardCost=q.addHours ? null : cards.cardCost(room.state.billing?.capacity||0,q.capacity);
    return {...q,points:q.amountFen/100,cardCost,available:ready};
  }));
  app.post(root+'/cards',route(async req=>{
    const actor=await auth(req);
    rateLimit('cards:'+actor,12,60000);
    return cards.redeem({store,service,broadcastRoom},req.params.id,actor,req.body);
  }));
  // Stale clients must never initiate a direct cash purchase of a room.
  app.post(root+'/orders',route(async req => {
    await auth(req);
    throw Error('BILLING_DISABLED');
  }));
  app.post(root+'/spend',route(async req => {
    const actor = await auth(req);
    requirePay();
    rateLimit('spend:'+actor,12,60000);
    return spends.spend(req.params.id,actor,req.body || {},clientIp(req));
  }));
  app.get('/api/v2/billing/wallet',route(async req => {
    const actor = await auth(req);
    rateLimit('wallet:'+actor,60,60000);
    const roomCards=mode==='off'?null:await cards.wallet(store,actor,service.now());
    return {mode,paymentReady:ready,paymentEnv,packages:PACKAGES,roomCards,...await orders.myOrders(actor)};
  }));
  app.post('/api/v2/billing/balance',route(async req => {
    const actor = await auth(req);
    rateLimit('balance:'+actor,30,60000);
    if (mode === 'off' || !provider) throw Error('BILLING_UNAVAILABLE');
    try {
      const session = await provider.login(actor,req.body?.code);
      return {balance:await provider.balance(session,clientIp(req))};
    } catch { throw Error('BILLING_UNAVAILABLE'); }
  }));
  app.post('/api/v2/billing/topups',route(async req => {
    const actor = await auth(req);
    requirePay();
    rateLimit('topup:'+actor,10,60000);
    return orders.topup(actor,req.body || {});
  }));
  app.get(ledger,route(async req => {
    const actor = await auth(req);
    rateLimit('orders:'+actor,60,60000);
    if (req.query.summary === '1') {
      const found = await store.query('SELECT 1 FROM room_orders WHERE payer=$1 AND env=$2 LIMIT 1',[actor,provider?.environment ?? 0]);
      const gift=mode==='off'?null:await cards.welcome(store,actor,service.now());
      return {hasOrders:found.rows.length > 0,pointsEnabled:mode!=='off',roomCards:gift?.remaining??null,
        ...(gift?.awarded?{welcomeCards:gift.awarded}:{})};
    }
    return orders.myOrders(actor);
  }));
  const check = cancel => route(async req => {
    const actor = await auth(req);
    rateLimit('order:'+actor,45,60000);
    return orders.read(req.params.orderId,actor,cancel);
  });
  app.get(ledger+'/:orderId',check(false));
  app.post(ledger+'/:orderId/cancel',check(true));

  // Dedicated JSON, safe-mode message push. No plain-text grant endpoint.
  const path = '/api/v2/billing/wechat/notify';
  app.get(path,(req,res) => {
    try { res.type('text/plain').send(provider.challenge(req.query)); }
    catch { res.sendStatus(403); }
  });
  app.post(path,async (req,res) => {
    let event;
    try { event = provider.readPush(req.query,req.body); }
    catch { return res.sendStatus(403); }
    try {
      await orders.push(event);
      res.type('text/plain').send('success');
    } catch {
      res.status(503).json({ErrCode:1,ErrMsg:'retry'});
    }
  });

  let task;
  const timer = provider && setInterval(() => {
    if (!task) task = orders.sweep().catch(() => console.error('BILLING_RECONCILE_FAILED')).finally(() => {task = null;});
  },60000);
  timer?.unref();
  return async () => { orders.stopped = true; clearInterval(timer); await task; };
}
module.exports = { configure, register };
