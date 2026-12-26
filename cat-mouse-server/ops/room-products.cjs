'use strict';
// Internal point prices, not a goods catalog for upload to WeChat.
const {PACKAGES}=require('../v2/billing-orders');
const {quote,apply}=require('../v2/room-billing');
const {preset}=require('../v2/rules');

function catalog() {
  const seen=new Map();
  const room=()=>({state:{members:[],rules:preset(8)}});
  function add(q,title) {
    if (seen.has(q.productId) && seen.get(q.productId).fen!==q.amountFen) throw Error('SKU_AMOUNT_CHANGED');
    seen.set(q.productId,{id:q.productId,title,fen:q.amountFen});
  }
  for (const capacity of [15,30,60]) {
    const r=room();
    const price=quote(r,{capacity},0);
    add(price,capacity+'人房间2小时');
    apply(r,price,0);
    for (const next of [30,60].filter(n=>n>capacity)) {
      add(quote(r,{capacity:next},0),capacity+'人房升至'+next+'人');
    }
  }
  const r=room();
  apply(r,quote(r,{capacity:15},0),0);
  for (const prior of [0,1]) {
    if (prior) apply(r,quote(r,{capacity:15,addHours:1},0),0);
    for (let addHours=1;addHours<=10-prior;addHours++) {
      const price=quote(r,{capacity:15,addHours},0);
      const discounted=prior && addHours%2;
      add(price,'同房续时'+addHours+'小时'+(discounted?'（连续优惠）':''));
    }
  }
  return Array.from(seen.values()).sort((a,b)=>a.id.localeCompare(b.id,'en',{numeric:true}));
}

if (require.main===module) {
  const items=catalog();
  if (process.argv.includes('--csv')) {
    process.stdout.write('\uFEFF类型,服务编号,名称,行迹点,充值金额（元）\r\n');
    for (const p of PACKAGES) process.stdout.write(['充值','','个人充值',p.points,p.amountFen/100].join(',')+'\r\n');
    for (const i of items) process.stdout.write(['消费',i.id,i.title,i.fen/100,''].join(',')+'\r\n');
  } else console.log(JSON.stringify({topups:PACKAGES,services:items.map(({id,title,fen})=>({id,title,points:fen/100}))}));
}
module.exports={catalog};
