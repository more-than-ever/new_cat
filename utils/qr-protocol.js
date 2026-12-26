// Invitation and capture codes have separate purposes. Never navigate to scanned URLs.
const INVITE='catmouse.room.v1',BOUND_INVITE='catmouse.room.v2',CAPTURE='catmouse.capture.v1';
const short=x=>typeof x==='string'&&/^\d{4}$/.test(x);
const legacy=x=>typeof x==='string'&&/^[0-9A-F]{10}$/.test(x);
const code=x=>short(x)||legacy(x);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
// Short codes are reusable. A shared link or QR must also identify the original room.
function invite(roomCode,roomRef){
  if(legacy(roomCode))return {kind:INVITE,code:roomCode};
  if(short(roomCode)&&uuid(roomRef))return {kind:BOUND_INVITE,code:roomCode,roomRef};
  throw Error('INVALID_INVITE');
}
function path(roomCode,roomRef){
  const link=invite(roomCode,roomRef);
  return '/pages/index/index?roomCode='+link.code+(link.roomRef?'&roomRef='+link.roomRef:'');
}
function launch(options){
  const c=options?.roomCode;
  return legacy(c)||short(c)&&uuid(options.roomRef)?c:'';
}
// A WeChat unlimited code carries at most 32 visible characters. Keep the
// whole UUID: the four spoken digits can be assigned again after a room closes.
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function scene(roomCode,roomRef){
  const link=invite(roomCode,roomRef);
  let out='r1'+link.code,bitCount=0,bits=0;
  if(!link.roomRef)return out;
  for(const hex of link.roomRef.replace(/-/g,'')){
    bits=(bits<<4)|parseInt(hex,16);bitCount+=4;
    if(bitCount>=6){bitCount-=6;out+=alphabet[(bits>>bitCount)&63];}
  }
  return out+alphabet[(bits<<(6-bitCount))&63];
}
function fromScene(value){
  if(typeof value!=='string'||value.length>96)return null;
  let raw;
  try{raw=decodeURIComponent(value);}catch{return null;}
  if(!raw.startsWith('r1'))return null;
  if(legacy(raw.slice(2)))return {code:raw.slice(2)};
  const code=raw.slice(2,6);
  if(raw.length!==28||!short(code))return null;
  let hex='',bits=0,bitCount=0;
  for(const c of raw.slice(6)){
    const digit=alphabet.indexOf(c);
    if(digit<0)return null;
    bits=(bits<<6)|digit;bitCount+=6;
    while(bitCount>=4&&hex.length<32){bitCount-=4;hex+=((bits>>bitCount)&15).toString(16);}
  }
  const roomRef=hex.replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5');
  return uuid(roomRef)&&scene(code,roomRef)===raw?{code,roomRef}:null;
}
function readEntry(result){
  if(typeof result?.path==='string'&&result.path.length<=512){
    const match=/^\/?pages\/index\/index\?scene=([^&#]+)$/.exec(result.path);
    const link=match&&fromScene(match[1]);
    if(link)return link;
    throw Error('请扫描本小程序的房间邀请二维码');
  }
  let p;
  try{const raw=result?.result;if(typeof raw!=='string'||raw.length>1024)throw Error();p=JSON.parse(raw);}
  catch{throw Error('请扫描房间邀请二维码');}
  if(p?.kind===INVITE&&legacy(p.code))return {code:p.code};
  if(p?.kind===BOUND_INVITE&&short(p.code)&&uuid(p.roomRef))return {code:p.code,roomRef:p.roomRef};
  throw Error('这不是房间邀请二维码');
}
function readInvite(result){return readEntry(result).code;}
function clipboardCode(text){
  if(typeof text!=='string'||text.length>1024)return '';
  const clean=text.trim().toUpperCase();
  if(code(clean))return clean;
  // A generic 4-digit substring may be a year, phone suffix or part of a pairing ticket.
  const fields=clean.match(/(?:房间[号码]?|房号)\s*[:：]?\s*(?:[0-9A-F]{10}|\d{4})\b/g);
  if(fields?.length===1)return fields[0].match(/[0-9A-F]+$/)[0];
  return '';
}
function capture(proof){return {kind:CAPTURE,roomId:proof.roomId,matchId:proof.matchId,token:proof.token,expiresAt:proof.expiresAt};}
function readCapture(result,roomId,matchId){let p;try{const raw=result?.result;if(typeof raw!=='string'||raw.length>2048)throw Error();p=JSON.parse(raw);}catch{throw Error('请扫描鼠队动态抓捕码');}if(!p||p.kind!==undefined&&p.kind!==CAPTURE)throw Error('这不是动态抓捕码');if(!uuid(p.matchId)||typeof p.token!=='string'||!/^[A-Za-z0-9_-]{32}$/.test(p.token))throw Error('抓捕码无效');if(p.matchId!==matchId||p.roomId!==undefined&&p.roomId!==roomId)throw Error('抓捕码不属于当前对局');return {matchId:p.matchId,token:p.token};}
module.exports={INVITE,BOUND_INVITE,CAPTURE,invite,path,launch,scene,fromScene,readEntry,readInvite,clipboardCode,capture,readCapture,uuid,short,code};
