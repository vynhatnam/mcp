export function postingMode(postOrCount){
  const count=typeof postOrCount==='number'?postOrCount:postOrCount.groupUrls.length;
  return count<=3?'once':'automatic';
}
export function policyDescription(postOrCount){
  return postingMode(postOrCount)==='once'
    ? 'Đăng 1 lần · gửi lần lượt, cách 3 phút/nhóm'
    : 'Rải tự động · 11:45, 17:30, 20:30 (GMT+7) · tối đa 4 nhóm/khung · cách 3 phút/nhóm';
}
export function selectedGroupCount(form,selected){
  const unique=new Set();
  for(const entry of [...selected,...String(form.elements.groupUrls.value||'').split(/[\s,;]+/).filter(Boolean)]){
    try{const url=new URL(entry);unique.add(url.pathname.replace(/\/$/,''));}catch{unique.add(entry);}
  }
  return unique.size;
}
