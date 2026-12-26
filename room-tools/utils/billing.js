// Local display only. A quote and a fulfilled order both come from the server.
const TIERS = [{capacity:15, points:10}, {capacity:30, points:20}, {capacity:60, points:40}];
// All welcome passes are interchangeable. Keep prices in sync with the
// capacity selector. The backend still authorizes the quote and redemption.
function cardPlans() {
  return TIERS.map(t=>({capacity:t.capacity,cards:t.points/10}));
}
function cardSlots(remaining) {
  return [[],['center'],['pairLeft','pairRight'],['left','right','center']][remaining] || [];
}
const STATUS = {
  pending:'确认中', fulfilled:'已开通', review:'待复核', refunded:'已退款', closed:'已关闭'
};
const BLOCK = {
  BILLING_CAPACITY_REQUIRED:'参赛人数超出名额，可减少参赛人数或调整容量。',
  BILLING_TIME_REQUIRED:'剩余额度不足以覆盖本轮，可缩短本轮时长或增加额度。',
  BILLING_LIMIT_REACHED:'同房时长已达上限或不足本轮，请缩短安排或联系技术支持。'
};
function clock(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60) % 60;
  return [Math.floor(whole / 3600), minutes, whole % 60].map(n=>String(n).padStart(2,'0')).join(':');
}
function money(fen) {
  return '¥' + (fen % 100 === 0 ? String(fen / 100) : (fen / 100).toFixed(2));
}
function duration(seconds) {
  const minutes = Math.floor(seconds / 60);
  return minutes+' 分'+(seconds % 60 ? ' '+(seconds % 60)+' 秒' : '');
}
function describe(b) {
  if (!b || !['observe','enforce'].includes(b.mode) ||
      ![0,15,30,60].includes(b.capacity) || ![0,15,30,60].includes(b.requiredCapacity) ||
      !['players','roundSeconds','roomRemainingSeconds','maxAddHours','totalHours','remainingSeconds','usedSeconds']
        .every(k=>Number.isFinite(b[k]) && b[k]>=0) || !Number.isInteger(b.maxAddHours) ||
      !Number.isInteger(b.totalHours) || b.totalHours>12 || !b.revision) {
    throw Error('Invalid room quota');
  }
  const paid = b.capacity>0;
  const maxAdd = paid ? Math.min(12-b.totalHours, b.maxAddHours) : 0;
  const canBuy = paid ? (maxAdd>0 || b.remainingSeconds>0) : (b.maxAddHours>=2 && b.roomRemainingSeconds>=7200);
  const base = TIERS.find(t=>t.capacity===b.capacity)?.points || 0;
  const plans = TIERS.map(t=>({
    ...t, cost:t.points-base, cards:(t.points-base)/10,
    selected:t.capacity===b.capacity,
    recommended:t.capacity===b.requiredCapacity && t.capacity>b.capacity,
    enabled:canBuy && t.capacity>b.capacity && t.capacity>=b.requiredCapacity
  })).filter(t=>t.capacity>=b.capacity);
  return {
    ...b, paid, maxAdd, canBuy, plans,
    roomLeft:clock(b.roomRemainingSeconds), left:clock(b.remainingSeconds),
    spent:clock(b.usedSeconds), round:duration(b.roundSeconds),
    guidance:BLOCK[b.blockCode] || '',
    observe:b.mode==='observe',
    opened:b.mode==='enforce' && b.paymentReady===true,
    free:!paid && b.players<=8 && b.roundSeconds<=900 && !b.blockCode
  };
}
// The discounted second hour is counted even when purchased in a separate order.
function extensionCost(hours) {
  return Math.floor(hours / 2)*10 + (hours % 2)*6;
}
function extension(b, hours) {
  if (!b.maxAdd) return null;
  const h = Math.min(b.maxAdd, Math.max(1, Math.trunc(hours) || 1));
  const prior = b.totalHours - 2;
  return {hours:h, total:b.totalHours+h, cost:extensionCost(prior+h)-extensionCost(prior),
    steps:[1,2,4].filter(n=>n<=b.maxAdd)};
}
function eligible(b, capacity, hours) {
  if (!b?.opened || !Number.isInteger(hours) || hours<0) return false;
  if (hours>0) return b.paid && b.capacity===capacity && hours<=b.maxAdd;
  return b.plans.some(t=>t.enabled && t.capacity===capacity);
}
function validQuote(q,b,selection) {
  return q?.available===true && q.capacity===selection.capacity && q.addHours===selection.addHours &&
    typeof q.revision==='string' && q.revision===b.revision &&
    Number.isSafeInteger(q.points) && q.points>0 && q.points*100===q.amountFen &&
    q.totalHours===(b.paid ? b.totalHours+q.addHours : 2);
}
function sameQuote(a,b) {
  return ['capacity','addHours','revision','amountFen','points','totalHours'].every(k=>a[k]===b[k]);
}
function packages(wallet) {
  if (!Array.isArray(wallet?.packages)) return [];
  return [10,20,30,50,100].filter(points=>wallet.packages.some(
    t=>t?.points===points && t.amountFen===100*points
  )).map(points=>({points,amountFen:points*100,price:money(points*100)}));
}
function validPayment(payload,order,environment) {
  if (!['sandbox','production'].includes(environment) || payload?.mode!=='short_series_coin' ||
      !payload.paySig || !payload.signature || typeof payload.signData!=='string') return false;
  try {
    const d=JSON.parse(payload.signData);
    return d.outTradeNo===order.orderId && d.currencyType==='CNY' &&
      d.env===(environment==='sandbox'?1:0) && d.buyQuantity===order.points &&
      d.goodsPrice===undefined && d.productId===undefined;
  } catch { return false; }
}
function matchesOrder(o,q,roomId) {
  if (!o?.orderId || o.kind!==q.kind || o.points!==q.points || o.amountFen!==q.amountFen) return false;
  if (q.kind==='topup') return o.roomId==null;
  return o.roomId===roomId && ['capacity','addHours','totalHours'].every(k=>o[k]===q[k]);
}
function orderInfo(o) {
  const date=new Date(o.createdAt);
  const pad=n=>String(n).padStart(2,'0');
  const topup=o.kind==='topup',spend=o.kind==='spend';
  const detail=o.capacity+' 人 · '+(o.addHours?'续 '+o.addHours:'共 '+o.totalHours)+' 小时';
  const family=topup?'充值':spend?'房间扣点':'原房间订单';
  return {
    orderId:o.orderId,roomId:o.roomId,kind:o.kind||'room',status:o.status,
    label:topup&&o.status==='fulfilled'?'已到账':STATUS[o.status]||'待确认',
    entry:(topup||spend) && o.status==='fulfilled',
    pointsText:(topup?'+':'−')+o.points+' 点',
    price:spend?o.points+' 点':money(o.amountFen),
    description:topup?'充值 '+o.points+' 点':detail,
    title:topup?'微信充值':o.addHours?'房间续时':'房间容量',
    family,
    when:date.getFullYear()+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate())+' '+pad(date.getHours())+':'+pad(date.getMinutes())
  };
}
module.exports={cardPlans,cardSlots,describe,extension,eligible,validQuote,sameQuote,matchesOrder,validPayment,money,packages,orderInfo};
