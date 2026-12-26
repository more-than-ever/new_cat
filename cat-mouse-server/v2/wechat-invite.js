'use strict';

const qr = require('../shared/qr-protocol');
const BASE = 'https://api.weixin.qq.com';
const MAX_BYTES = 256 * 1024;
const STALE_TOKEN = new Set([40001,40014,42001]);

// Restrict the route to invitations. No arbitrary URLs, paths, tokens or user data
// from the caller are passed to WeChat.
function createInvitationCodes(env, send=fetch, now=Date.now) {
  let credential, renewing;
  const cache = new Map(), inFlight = new Map();
  const configured = Boolean(env.WECHAT_APP_ID && env.WECHAT_APP_SECRET);
  async function post(endpoint, body, limit) {
    const response=await send(BASE+endpoint, {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body),
      signal:AbortSignal.timeout(4000),redirect:'error'
    });
    if(!response.ok || Number(response.headers.get('content-length'))>limit) {
      await response.body?.cancel();
      throw Error('WX_INVITE_RESPONSE');
    }
    const parts=[];
    let size=0;
    for await(const part of response.body) {
      size+=part.length;
      if(size>limit)throw Error('WX_INVITE_SIZE');
      parts.push(part);
    }
    return Buffer.concat(parts);
  }
  async function token() {
    if(credential && now()<credential.until)return credential;
    if(!renewing)renewing=(async()=>{
      const data=JSON.parse(await post('/cgi-bin/stable_token',{
        grant_type:'client_credential',appid:env.WECHAT_APP_ID,secret:env.WECHAT_APP_SECRET,force_refresh:false
      },8192));
      if(typeof data.access_token!=='string'||!data.access_token||!(data.expires_in>0))throw Error('WX_INVITE_AUTH');
      credential={value:data.access_token,until:now()+Math.max(0,Math.min(data.expires_in,7200)-120)*1000};
      return credential;
    })().finally(()=>{renewing=null;});
    return renewing;
  }
  async function generate(scene,version) {
    for(let attempt=0;attempt<2;attempt++){
      const auth=await token();
      const bytes=await post('/wxa/getwxacodeunlimit?access_token='+encodeURIComponent(auth.value),{
        scene,page:'pages/index/index',check_path:version==='release',
        env_version:version,width:480,auto_color:false,is_hyaline:false
      },MAX_BYTES);
      let format;
      if(bytes.length>100 && bytes.readUInt32BE(0)===0x89504e47 && bytes.readUInt32BE(4)===0x0d0a1a0a)format='png';
      else if(bytes.length>100 && bytes.readUInt16BE(0)===0xffd8 && bytes.readUInt16BE(bytes.length-2)===0xffd9)format='jpg';
      if(format)return {miniCodeBase64:bytes.toString('base64'),imageFormat:format,envVersion:version};
      let errcode;
      try{errcode=JSON.parse(bytes).errcode;}catch{}
      if(!STALE_TOKEN.has(errcode))throw Error('WX_INVITE_REJECTED');
      if(auth===credential)credential=null;
    }
    throw Error('WX_INVITE_AUTH');
  }
  async function get(code,id,version) {
    if(!configured || !['release','trial','develop'].includes(version))return null;
    const scene=qr.scene(code,id);
    const key=version+':'+scene;
    if(cache.has(key))return cache.get(key);
    if(inFlight.has(key))return inFlight.get(key);
    if(inFlight.size>=12)return null;
    // WeChat failures must not expose a secret, disable room invitations or mix
    // development, trial and released codes. Only cache successful images.
    const task=generate(scene,version).then(image=>{
      if(cache.size>=96)cache.delete(cache.keys().next().value);
      cache.set(key,image);
      return image;
    }).catch(()=>null).finally(()=>inFlight.delete(key));
    inFlight.set(key,task);
    return task;
  }
  return {configured,get};
}

module.exports={createInvitationCodes};
