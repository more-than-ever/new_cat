'use strict';
const crypto = require('node:crypto');
const { exchange, wechatIdentity } = require('./organizer/steps');

const invalid = () => { throw Error('BILLING_UNAVAILABLE'); };
const hmac = (key, bytes) => crypto.createHmac('sha256', key).update(bytes).digest('hex');
const string = value => typeof value === 'string' && value.length > 0;

function configuration(env) {
  // Public beta grants welcome cards, but never sells or consumes anything.
  const mode = env.ROOM_BILLING_MODE || 'observe';
  if (!['off','observe','enforce'].includes(mode)) throw Error('INVALID_BILLING_MODE');
  if (!env.WX_XPAY_ENV) return { mode, provider: null };
  const sandbox = env.WX_XPAY_ENV === 'sandbox';
  const appKey = sandbox ? env.WX_XPAY_SANDBOX_KEY : env.WX_XPAY_LIVE_KEY;
  if (!sandbox && (env.WX_XPAY_ENV !== 'production' || env.WX_XPAY_LIVE_ENABLED !== 'true' || env.NODE_ENV !== 'production')) invalid();
  // Test entitlements must never land in the live database.
  if (sandbox && env.NODE_ENV === 'production') invalid();
  if (!env.WECHAT_APP_ID || !env.WECHAT_APP_SECRET || !/^\d+$/.test(env.WX_XPAY_OFFER_ID || '') ||
      !appKey || !env.WX_XPAY_PUSH_TOKEN || !/^[a-zA-Z0-9+/]{43}$/.test(env.WX_XPAY_PUSH_AES_KEY || '')) invalid();
  // The offer must use a 1 CNY = 1 coin exchange rate. The old goods
  // catalog cannot enable either charging or room capacity enforcement.
  if (env.WX_XPAY_POINTS_PER_YUAN !== '1') invalid();
  const config = {
    appKey, env: sandbox ? 1 : 0, offerId: env.WX_XPAY_OFFER_ID, appId: env.WECHAT_APP_ID,
    pushToken: env.WX_XPAY_PUSH_TOKEN, aesKey: Buffer.from(env.WX_XPAY_PUSH_AES_KEY + '=', 'base64')
  };
  return { mode, provider: createProvider(env, config) };
}

function paymentArgs(config, order, sessionKey) {
  // The exact serialized bytes are used by both signatures and the mini program.
  const signData = JSON.stringify({
    offerId: config.offerId, buyQuantity: order.points, env: config.env, currencyType: 'CNY',
    outTradeNo: order.orderId, attach: order.orderId
  });
  return {
    mode: 'short_series_coin', signData,
    paySig: hmac(config.appKey, 'requestVirtualPayment&' + signData),
    signature: hmac(sessionKey, signData)
  };
}

function verifyPush(config, query, encrypted, now = Date.now()) {
  const { timestamp, nonce } = query;
  const signature = encrypted === undefined ? query.signature : query.msg_signature;
  if (!string(timestamp) || !/^\d{10}$/.test(timestamp) || Math.abs(now - Number(timestamp) * 1000) > 300000 ||
      !string(nonce) || nonce.length > 128 || !string(signature) || !/^[0-9a-f]{40}$/.test(signature)) invalid();
  const fields = [config.pushToken, timestamp, nonce];
  if (encrypted !== undefined) fields.push(encrypted);
  const digest = crypto.createHash('sha1').update(fields.sort().join('')).digest();
  if (!crypto.timingSafeEqual(digest, Buffer.from(signature, 'hex'))) invalid();
}

function readPush(config, query, body, now) {
  const encrypted = body?.Encrypt;
  if (!string(encrypted) || encrypted.length > 16000) invalid();
  verifyPush(config, query, encrypted, now);
  const decipher = crypto.createDecipheriv('aes-256-cbc', config.aesKey, config.aesKey.subarray(0,16));
  decipher.setAutoPadding(false);
  const plain = Buffer.concat([decipher.update(encrypted, 'base64'), decipher.final()]);
  const pad = plain.at(-1);
  if (plain.length < 32 || plain.length % 32 || !pad || pad > 32 || !plain.subarray(-pad).equals(Buffer.alloc(pad,pad))) invalid();
  const end = 20 + plain.readUInt32BE(16);
  if (end > plain.length - pad || plain.toString('utf8', end, plain.length - pad) !== config.appId) invalid();
  const event = JSON.parse(plain.toString('utf8', 20, end));
  const refund = event.Event === 'xpay_refund_notify';
  if ((!refund || event.Env !== undefined) && event.Env !== config.env) invalid();
  if (!string(event.OpenId)) invalid();
  return event;
}

function createProvider(env, config, request = fetch) {
  let token, expires = 0, fetching;
  async function post(path, body) {
    const response = await request('https://api.weixin.qq.com' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
      signal: AbortSignal.timeout(4500), redirect: 'error'
    });
    if (!response.ok) invalid();
    return response.json();
  }
  async function refreshToken() {
    const data = await post('/cgi-bin/stable_token', JSON.stringify({
      grant_type: 'client_credential', appid: config.appId, secret: env.WECHAT_APP_SECRET, force_refresh: false
    }));
    if (!string(data.access_token)) invalid();
    token = data.access_token;
    expires = Date.now() + Math.max(0, (Number(data.expires_in) - 300) * 1000);
    return token;
  }
  async function call(path, fields, session) {
    if (!token || Date.now() >= expires) {
      fetching ||= refreshToken().finally(() => { fetching = undefined; });
      await fetching;
    }
    const bytes = JSON.stringify(fields);
    const params = new URLSearchParams({access_token: token, pay_sig: hmac(config.appKey, path + '&' + bytes)});
    if (session) params.set('signature',session.signature(bytes));
    const data = await post(path + '?' + params, bytes);
    if ([40001,40014,42001].includes(data.errcode)) expires = 0;
    if (path === '/xpay/currency_pay' && data.errcode === 268490006) {
      throw Object.assign(Error('BILLING_INSUFFICIENT'),{code:'BILLING_INSUFFICIENT'});
    }
    if (data.errcode !== 0) invalid();
    return data;
  }
  return {
    environment: config.env, ready: true,
    identity: openid => wechatIdentity(env,openid),
    async login(actor, code) {
      const { openid, session_key } = await exchange(env, code);
      if (!string(openid) || !string(session_key) || wechatIdentity(env,openid) !== actor) invalid();
      return {
        openid, sign: order => paymentArgs(config,order,session_key),
        signature: bytes => hmac(session_key,bytes)
      };
    },
    async balance(session,ip) {
      const data = await call('/xpay/query_user_balance',{
        openid:session.openid, env:config.env, user_ip:ip
      },session);
      if (!Number.isSafeInteger(data.balance) || data.balance < 0) invalid();
      return data.balance;
    },
    async debit(session,ip,{orderId,points,productId}) {
      if (!Number.isSafeInteger(points) || points < 1 || !string(orderId) || !string(productId)) invalid();
      const data = await call('/xpay/currency_pay',{
        openid:session.openid, env:config.env, user_ip:ip, amount:points, order_id:orderId,
        payitem:JSON.stringify([{productid:productId,unit_price:points,quantity:1}]),
        remark:'猫鼠行迹房间服务'
      },session);
      return {orderId:data.order_id,balance:data.balance};
    },
    async query(row) {
      const data = await call('/xpay/query_order', {openid: row.openid, env: config.env, order_id: row.id});
      if (!data.order || !Number.isInteger(data.order.status)) invalid();
      return data.order;
    },
    notify: id => call('/xpay/notify_provide_goods', {order_id: id, env: config.env}),
    challenge(query) {
      verifyPush(config, query);
      if (!string(query.echostr) || query.echostr.length > 512) invalid();
      return query.echostr;
    },
    readPush: (query, body) => readPush(config,query,body)
  };
}

module.exports = { configuration, paymentArgs, readPush, createProvider };
