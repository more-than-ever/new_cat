const qr=require('./qr-protocol');
let serial=0;

// Never treat the legacy, in-app JSON QR as a WeChat mini program code.
function prepare(r,id,expectedCode,platform){
  const mini=!!r?.miniCodeBase64 && r.scanInsideApp===false;
  const bytes=mini?r.miniCodeBase64:r?.qrPngBase64;
  if(!bytes||!qr.code(r.code)||expectedCode&&expectedCode!==r.code||
     (mini||qr.short(r.code))&&r.roomId!==id)throw Error('邀请数据无效，请重试');
  const ext=mini&&r.imageFormat==='jpg'?'jpg':'png';
  const path=qr.path(r.code,r.roomId);
  let file='',fs;
  try{
    const name=platform.env.USER_DATA_PATH+'/room-invite-'+Date.now()+'-'+(++serial)+'.'+ext;
    fs=platform.getFileSystemManager();
    fs.writeFileSync(name,bytes,'base64');
    file=name;
  }catch{}
  const image=file||'data:image/'+(ext==='jpg'?'jpeg':'png')+';base64,'+bytes;
  const scan=mini?'微信扫码，首页自动填号':'仅限在小程序首页扫码';
  const hint=scan+(!r.canNewPlayerJoin?' · 已满，原成员可重连':r.lateJoin?' · 加入需房主同意':'');
  return {mini,path,image,file,hint,code:r.code,fs,platform};
}

// Retain a file while the native share panel owns it, even across onHide.
function clear(item){
  if(!item?.file)return;
  if(item.sharing){item.deferred=true;return;}
  try{item.fs.unlinkSync(item.file);}catch{}
  item.file='';
}
function share(item,fallback){
  if(!item?.mini||item.sharing)return;
  if(!item.file||typeof item.platform.showShareImageMenu!=='function'){fallback();return;}
  item.sharing=true;
  const finish=()=>{
    item.sharing=false;
    if(item.deferred)clear(item);
  };
  try{
    item.platform.showShareImageMenu({path:item.file,needShowEntrance:true,entrancePath:item.path,
      fail:e=>{if(!/cancel/i.test(e?.errMsg||''))fallback();},
      complete:finish});
  }catch{finish();fallback();}
}
module.exports={prepare,share,clear};
