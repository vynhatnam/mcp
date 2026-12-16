export function postingMode(postOrCount){
  if(typeof postOrCount!=='number'&&['once','batch'].includes(postOrCount.scheduleMode))return postOrCount.scheduleMode;
  const count=typeof postOrCount==='number'?postOrCount:postOrCount.groupUrls.length;
  return count<=3?'once':'automatic';
}
export function policyDescription(postOrCount){
  const p=typeof postOrCount==='number'?{}:postOrCount;
  const interval=p.intervalMinutes??3, daily=p.dailyLimit??12;
  const mode=postingMode(postOrCount);
  return (mode==='batch'?`Theo đợt · ${p.batchSize??3} nhóm/đợt · nghỉ ${p.batchPauseMinutes??30} phút giữa các đợt`:mode==='once'?'Đăng toàn bộ danh sách lần lượt':'Theo số nhóm · 11:45, 17:30, 20:30 (GMT+7) · tối đa 4 nhóm/khung')+` · cách ${interval} phút/nhóm · tối đa ${daily} lượt/ngày (tính cả các bài khác)`;
}

export function formPolicy(form,count){return {groupUrls:Array(count),scheduleMode:form.elements.scheduleMode.value,intervalMinutes:Number(form.elements.intervalMinutes.value),batchSize:Number(form.elements.batchSize.value),batchPauseMinutes:Number(form.elements.batchPauseMinutes.value),dailyLimit:Number(form.elements.dailyLimit.value)};}

export function attachPostingSettings(form,post={}){
  const p=post||{};
  const panel=document.createElement('section');panel.className='posting-settings';
  panel.innerHTML=`<h3>Cấu hình đăng bài</h3><label>Chế độ đăng<select name="scheduleMode"><option value="default">Theo số nhóm (mặc định)</option><option value="once">Đăng toàn bộ danh sách lần lượt</option><option value="batch">Chia thành nhiều đợt</option></select></label><div class="form-row"><label>Cách nhau giữa các nhóm (phút)<input name="intervalMinutes" type="number" min="1" max="1440" required></label><label>Tối đa lượt gửi/ngày<input name="dailyLimit" type="number" min="1" max="100" required></label></div><div class="form-row" id="batchSettings"><label>Số nhóm mỗi đợt<input name="batchSize" type="number" min="1" max="100" required></label><label>Nghỉ giữa các đợt (phút)<input name="batchPauseMinutes" type="number" min="1" max="10080" required></label></div><small>Các nhóm được gửi lần lượt. Hạn mức ngày tính tổng lượt gửi trên tài khoản; giới hạn bạn đặt không bảo đảm Facebook chấp nhận bài.</small>`;
  form.querySelector('.form-row').before(panel);
  for(const [name,value] of Object.entries({scheduleMode:p.scheduleMode??'default',intervalMinutes:p.intervalMinutes??3,dailyLimit:p.dailyLimit??12,batchSize:p.batchSize??3,batchPauseMinutes:p.batchPauseMinutes??30}))form.elements[name].value=value;
  const update=()=>{const batch=form.elements.scheduleMode.value==='batch';panel.querySelector('#batchSettings').hidden=!batch;};
  form.elements.scheduleMode.addEventListener('change',update);update();
  form.querySelector('.posting-policy-label>small').textContent='Lịch chạy theo các tùy chọn ở trên.';
}
export function selectedGroupCount(form,selected){
  const unique=new Set();
  for(const entry of [...selected,...String(form.elements.groupUrls.value||'').split(/[\s,;]+/).filter(Boolean)]){
    try{const url=new URL(entry);unique.add(url.pathname.replace(/\/$/,''));}catch{unique.add(entry);}
  }
  return unique.size;
}
