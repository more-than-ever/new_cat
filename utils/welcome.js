// A display hint only. Entitlements always come from the authenticated API.
const key='sdvWelcomeLetterV1';
const listeners=new Set();
let pending='', consumed='';
function current(){
  try { return wx.getStorageSync('sdvSafetyPrivacyV1')==='1' && wx.getStorageSync('v2Token') && wx.getStorageSync('v2UserId') || ''; }
  catch { return ''; }
}
function notify(actor,count){
  if(count!==3 || !actor || actor!==current() || actor===consumed) return;
  pending=actor;
  try { wx.setStorageSync(key,actor); } catch {}
  for(const fn of listeners) fn();
}
function take(){
  const id=current();
  if (!id || id===consumed) return false;
  let saved;
  try { saved=wx.getStorageSync(key); } catch {}
  if (id!==(pending || saved)) return false;
  consumed=id;
  pending='';
  try { wx.removeStorageSync(key); } catch {}
  return true;
}
function watch(fn){listeners.add(fn);return ()=>listeners.delete(fn);}
module.exports={notify,take,watch};
