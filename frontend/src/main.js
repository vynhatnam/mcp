import './style.css';
import { api } from './api';
import { monthCells, dayKey, timeLabel, dateLabel } from './calendar';
import { configureGroups, renderGroups, openGroupDialog, attachGroupPicker, selectedGroups, groupName } from './groups';
import { policyDescription, selectedGroupCount, attachPostingSettings, formPolicy } from './posting-policy';
import { facebookState, facebookStates, renderFacebookStats, reviewProgress } from './facebook-stats';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icons={posts:'▤',calendar:'▦',stats:'▥',arrow:'↗',plus:'＋'};
const statuses={all:'Tất cả',idea:'Ý tưởng',draft:'Bản nháp',pending_review:'Chờ duyệt',approved:'Đã duyệt',scheduled:'Đã lên lịch',published:'Đã đăng'};
let posts=[],queue={},view='posts',filter='all',search='',busy=false,detailId=null,editorId=null,toastTimer;
const today = dayKey(new Date()); let [year, month] = today.split('-').map(Number); month--;
let selectedCalendarDay = null;
let savedGroups = [];
let groupLocks = [];
let rejectedGroups = [];
let workerCount = 1;
let reviewMinutes = 10;
const defaultComment = 'Quan tâm đến vị trí thì ib mình nhé';
let editingIntervals = false;
const counts=()=>Object.fromEntries(Object.keys(statuses).map(s=>[s,s==='all'?posts.length:posts.filter(p=>p.status===s).length]));
function badge(status){return `<span class="badge ${esc(status)}"><i></i>${esc(statuses[status]||status)}</span>`;}
function active(id){return queue.postId===id&&(queue.running||queue.inFlight);}
function attempted(p){return p.targets.some(t=>['submitted','submitting','uncertain'].includes(t.status));}
function toast(message,error=false){clearTimeout(toastTimer);$('toast').textContent=message;$('toast').classList.toggle('error',error);$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,error?16000:7000);}
document.querySelector('#app').innerHTML=`<aside class="sidebar"><a href="#posts" class="brand"><span class="brand-mark">r<span>✳</span></span><div>recruit<span>studio</span><small>KHÔNG GIAN TUYỂN DỤNG</small></div></a><div class="workspace"><span class="workspace-avatar">R</span><div>Không gian cá nhân<small>Local workspace</small></div><span>⌄</span></div><div class="nav-label">QUẢN LÝ NỘI DUNG</div><nav><button data-nav="posts" class="nav-item active">▤ <span>Bài viết</span><small id="navCount">0</small></button><button data-nav="calendar" class="nav-item">▦ <span>Lịch đăng</span></button><button data-nav="stats" class="nav-item">▥ <span>Thống kê</span></button></nav><div class="sidebar-note"><span>✧</span><h3>Nội dung của bạn.<br>Quyền duyệt của bạn.</h3><p>Chỉ đăng bản đã được bạn kiểm tra và cho phép.</p></div><div class="sidebar-bottom"><div class="local-status"><i></i> Đang kết nối backend…</div><button id="facebookLogin" class="nav-item">↗ <span>Đăng nhập Facebook</span></button><div class="account"><span class="account-avatar">B</span><div>Không gian của bạn<small>FastAPI + Vite · Local</small></div></div></div></aside>
<div class="layout"><header><div id="breadcrumb">Không gian làm việc <span>/</span> Bài viết</div><div class="header-right"><span class="local-pill">⌂ LOCAL WORKSPACE</span><span class="header-avatar">B</span></div></header><main><section class="page-heading"><div><div class="eyebrow">RECRUIT STUDIO / CONTENT WORKSPACE</div><h1 id="pageTitle">Bài viết của bạn<span>.</span></h1><p id="pageDescription">Từ bản nháp đầu tiên đến bài đăng tiếp theo. Mọi thứ ở một nơi.</p></div><button class="btn gold" id="newPost">＋ Tạo bài mới</button></section><div id="connectionError" class="notice error" hidden></div><div id="queueBanner" class="queue-banner" hidden></div><div id="content"></div><footer>RECRUIT STUDIO <span>Ít thao tác hơn. Thêm thời gian tìm đúng người.</span><span>LOCAL · V3.0</span></footer></main></div>
<dialog id="editorDialog" class="editor-dialog"></dialog><dialog id="detailDialog" class="detail-dialog"></dialog><div id="toast" role="status" hidden></div>`;
const workerPanel = document.createElement('details');
workerPanel.className = 'worker-panel';
workerPanel.hidden = true;
workerPanel.open = true;
$('queueBanner').before(workerPanel);
workerPanel.innerHTML = `<summary>Điều phối MCP <span id="workerSummary"></span></summary>
  <div class="worker-settings">
    <label>Số MCP <select id="workerCount"></select></label>
    <span>Mỗi MCP mở một cửa sổ Edge riêng. Dùng cùng tài khoản Facebook trên các cửa sổ.</span>
  </div>
  <form class="worker-settings" id="scanIntervals" hidden>
    <label>Quét lịch đăng <input id="scheduleMinutes" type="number" min="1" max="1440" required> phút</label>
    <label>Kiểm tra lần đầu sau <input id="reviewMinutes" type="number" min="1" max="1440" required> phút</label>
    <button class="btn outline small" type="submit">Lưu chu kỳ</button>
    <small>Mỗi nhóm được kiểm tra lại tối đa 2 lần, cách nhau 20 phút. Sau lần thứ ba, nếu bài vẫn chờ hoặc bị từ chối, nhóm được mở cho bài mới.</small>
  </form>
  <div id="workerCards"></div><p id="workerError" hidden></p>`;

$('scanIntervals').oninput = () => { editingIntervals = true; };
$('scanIntervals').onsubmit = event => {
  event.preventDefault();
  const data = {scheduleMinutes: $('scheduleMinutes').valueAsNumber, reviewMinutes: $('reviewMinutes').valueAsNumber};
  void action(async()=>{
    const workers = await api('/workers/intervals',data,'PUT');
    editingIntervals = false;
    renderWorkers(workers);
    toast('Đã lưu chu kỳ quét. Cấu hình mới có hiệu lực ngay.');
  });
};

function renderWorkers(workers) {
  if (!workers?.items?.length) return;
  workerPanel.hidden = false;
  const items = workers.items;
  workerCount = items.length;
  $('scanIntervals').hidden = workers.scheduleMinutes == null || workers.reviewMinutes == null;
  if (!$('scanIntervals').hidden) {
    reviewMinutes = workers.reviewMinutes;
    if (!editingIntervals) {
      $('scheduleMinutes').value = workers.scheduleMinutes;
      $('reviewMinutes').value = reviewMinutes;
    }
  }
  const roles = ['Đăng bài', 'Kiểm tra duyệt, Thích và bình luận', 'Kiểm tra tên nhóm'];
  const count = $('workerCount');
  if (count.options.length !== workers.capacity) {
    count.replaceChildren(...Array.from({length:workers.capacity}, (_,i)=>new Option(String(i+1),String(i+1))));
  }
  const checkingNames = Boolean(document.querySelector('.name-check-progress'));
  const working = items.filter(item=>item.action).length;
  count.value = String(workerCount);
  count.disabled = working>0 || checkingNames;
  count.title = count.disabled ? 'Đợi các MCP rảnh để đổi số lượng.' : '';
  $('workerSummary').textContent = `${working}/${workerCount} đang làm việc`;
  $('workerError').hidden = !workers.pollError;
  $('workerError').textContent = workers.pollError || '';
  $('workerCards').innerHTML = items.map(item=>{
    const role = item.id===workerCount ? roles.slice(item.id-1).join(' · ') : roles[item.id-1];
    const waiting = item.id===Math.min(workerCount,2)&&!item.opened;
    const status = item.action || (item.waitingForLogin ? 'Chờ đăng nhập Facebook' :
      item.id === 3 ? 'Chỉ kiểm tra khi bạn nhấn trong Nhóm đã lưu' :
      item.opened ? 'Đang rảnh' : waiting ? 'Mở Facebook để bật quét tự động' : 'Chưa mở');
    const group = item.url ? groupName(item.url) : '';
    const disabled = item.action || (checkingNames && item.id===workerCount);
    return `<article class="worker-card ${item.action?'working':''}">
      <div><strong>MCP ${item.id}</strong> · ${role}</div>
      <p>${esc(status)}${group?` · ${esc(group)}`:''}</p>
      <button class="text-btn" data-connect-worker="${item.id}" ${disabled?'disabled':''}>Mở Facebook ↗</button>
    </article>`;
  }).join('');
}
$('workerCount').onchange = event => {
  const count = Number(event.target.value);
  event.target.value = String(workerCount);
  void action(async()=>{
    const workers = await api('/workers',{count},'PUT');
    renderWorkers(workers);
    toast(`Đã lưu cấu hình ${count} MCP.`);
  });
};
function render(){
  const names={posts:'Bài viết',calendar:'Lịch đăng',stats:'Thống kê',groups:'Nhóm đã lưu'};
  if(!document.querySelector('[data-nav="groups"]'))document.querySelector('.sidebar nav').insertAdjacentHTML('beforeend','<button data-nav="groups" class="nav-item">◉ <span>Nhóm đã lưu</span></button>');
  $('breadcrumb').innerHTML=`Không gian làm việc <span>/</span> ${names[view]}`;
  $('pageTitle').innerHTML=({posts:'Bài viết của bạn',calendar:'Lịch đăng bài',stats:'Nhìn lại hiệu quả',groups:'Nhóm Facebook của bạn'}[view])+ '<span>.</span>';
  $('pageDescription').textContent={posts:'Từ ý tưởng đầu tiên đến bài đăng tiếp theo. Mọi thứ ở một nơi.',calendar:'Những bài đã lên lịch và đã gửi. Bấm vào bài để xem chi tiết.',stats:'Dữ liệu gửi bài thực tế từ không gian của bạn, không gồm lượt xem hay tương tác Facebook.'}[view];
  $('navCount').textContent=posts.length;
  if(view==='groups')$('pageDescription').textContent='Lưu link và tên nhóm một lần, tích chọn cho những bài đăng tiếp theo.';
  $('newPost').textContent=view==='groups'?'＋ Lưu nhóm mới':'＋ Tạo bài mới';
  document.querySelectorAll('[data-nav]').forEach(b=>b.classList.toggle('active',b.dataset.nav===view));
  renderBanner();
  if(view==='posts')renderPosts(); else if(view==='calendar')renderCalendar(); else if(view==='groups')renderGroups(); else renderStats();
}
function renderBanner(){
  $('queueBanner').hidden=!queue.postId;
  if(!queue.postId)return;
  const post=posts.find(p=>p.id===queue.postId);
  $('queueBanner').innerHTML=`<span class="queue-indicator ${queue.running?'running':''}"></span><div><strong>${esc(post?.input.position||'Hàng chờ')}</strong><span>${esc(queue.message)} ${queue.nextAt?`Lượt tiếp theo: ${dateLabel(queue.nextAt)}`:''}</span></div><button class="btn small outline" data-detail="${esc(queue.postId)}">Xem tiến độ ↗</button>`;
}
function renderPosts(){
  const c=counts();
  $('content').innerHTML=`<section class="summary-strip"><div><span class="summary-icon">▤</span><div><small>TỔNG BÀI VIẾT</small><strong>${posts.length}</strong></div></div><div><span class="summary-icon yellow">◷</span><div><small>CHỜ BẠN DUYỆT</small><strong>${c.pending_review}</strong></div></div><div><span class="summary-icon green">▦</span><div><small>ĐÃ LÊN LỊCH</small><strong>${c.scheduled}</strong></div></div><div><span class="summary-icon purple">↗</span><div><small>ĐÃ GỬI HẾT NHÓM</small><strong>${c.published}</strong></div></div></section><section class="content-card"><div class="card-title"><div><h2>Tất cả nội dung</h2><p>Quản lý bài viết theo trạng thái</p></div><label class="search-box">⌕ <input id="search" placeholder="Tìm vị trí, nội dung…" value="${esc(search)}" aria-label="Tìm bài viết"></label></div><div class="filter-row">${Object.entries(statuses).map(([s,label])=>`<button data-filter="${s}" class="filter ${filter===s?'selected':''}">${label}<span>${c[s]}</span></button>`).join('')}</div><div id="postList"></div><div class="card-foot"><span id="listCount"></span><span>↻ Tự cập nhật mỗi 5 giây</span></div></section><div class="below-note">⌁ Bạn viết nội dung. Bạn chọn nhóm. Bạn là người duyệt cuối.</div>`;
  $('search').oninput=e=>{search=e.target.value;renderPostList();};renderPostList();
}
function renderPostList(){
  const shown=posts.filter(p=>(filter==='all'||p.status===filter)&&`${p.input.position} ${(p.input.positions||[]).join(' ')} ${p.caption}`.toLocaleLowerCase('vi').includes(search.toLocaleLowerCase('vi')));
  $('listCount').textContent=`Hiển thị ${shown.length} / ${posts.length} bài viết`;
  $('postList').innerHTML=shown.length?`<div class="post-table"><div class="table-head"><span>BÀI VIẾT</span><span>TRẠNG THÁI</span><span>NHÓM NHẬN BÀI</span><span>THỜI GIAN</span><span></span></div>${shown.map(p=>{const sent=p.targets.filter(t=>t.status==='submitted').length;return `<button class="post-row" data-detail="${esc(p.id)}"><div class="post-info"><span class="post-icon ${esc(p.status)}">${p.status==='idea'?'✧':'▤'}</span><div><strong>${esc(p.input.position)}</strong><p>${esc(p.caption||'Ý tưởng chưa có nội dung…')}</p></div></div><div>${badge(p.status)}</div><div class="group-cell"><strong>◉ ${p.groupUrls.length} nhóm</strong><small>${sent?`${sent} nhóm đã gửi`:'Chưa gửi bài'}</small></div><div class="date-cell">${dateLabel(p.scheduledAt||p.publishedAt||p.createdAt)}<small>${p.scheduledAt?'Lịch đăng (GMT+7)':p.publishedAt?'Hoàn tất gửi':'Ngày tạo'}</small></div><span class="row-arrow">↗</span></button>`;}).join('')}</div>`:`<div class="empty"><div class="empty-art">▤<span>✧</span></div><h3>${search?'Chưa tìm thấy bài phù hợp':'Một ý tưởng mới bắt đầu từ đây'}</h3><p>${search?'Thử tìm bằng từ khóa khác.':'Tạo bài đầu tiên, thêm nhóm và kiểm duyệt trước khi đăng.'}</p><button class="btn outline" data-new>＋ Tạo bài mới</button></div>`;
}
function renderCalendar(){
  const cells=monthCells(year,month);
  $('content').innerHTML=`<section class="content-card calendar-card"><div class="calendar-heading"><div><h2>tháng ${month+1} năm ${year}</h2><p>Múi giờ Việt Nam · GMT+7</p></div><div class="calendar-controls"><button class="btn outline small" id="calendarToday">Hôm nay</button><button class="btn outline small" id="calendarPrev" aria-label="Tháng trước">‹</button><button class="btn outline small" id="calendarNext" aria-label="Tháng sau">›</button></div></div><div class="calendar-scroll"><div class="weekdays">${['CN','Thứ 2','Thứ 3','Thứ 4','Thứ 5','Thứ 6','Thứ 7'].map(d=>`<span>${d}</span>`).join('')}</div><div class="calendar-grid">${cells.map(cell=>{const events=posts.filter(p=>(p.status==='scheduled'&&p.scheduledAt&&dayKey(p.scheduledAt)===cell.key)||(p.status==='published'&&p.publishedAt&&dayKey(p.publishedAt)===cell.key));return `<div class="calendar-cell ${cell.outside?'outside':''} ${cell.key===today?'today':''}"><span class="day-number">${cell.day}</span>${events.map(p=>`<button class="calendar-event ${p.status}" data-detail="${esc(p.id)}"><i></i><span>${timeLabel(p.scheduledAt||p.publishedAt)} <strong>${esc(p.input.position)}</strong></span></button>`).join('')}</div>`;}).join('')}</div></div><div class="calendar-legend"><span><i class="legend scheduled"></i> Đã lên lịch</span><span><i class="legend published"></i> Đã gửi hết nhóm</span><span>Máy chủ và Facebook cần sẵn sàng khi đến lịch.</span></div></section>`;
  document.querySelectorAll('.calendar-cell').forEach((cell,index)=>{
    const date=cells[index],past=date.key<dayKey(new Date()),selected=date.key===selectedCalendarDay;
    cell.dataset.date=date.key;cell.classList.toggle('selected-day',selected);cell.classList.toggle('past-day',past);
    const button=document.createElement('button');button.className='calendar-day-select';button.type='button';button.disabled=past;
    button.textContent=selected?`✓ ${date.day}`:String(date.day);button.setAttribute('aria-pressed',String(selected));
    button.setAttribute('aria-label',`Chọn ngày ${date.key.split('-').reverse().join('/')} để đăng bài`);
    if(past)button.title='Không thể lên lịch cho ngày đã qua';
    cell.querySelector('.day-number').replaceWith(button);
    cell.onclick=event=>{if(event.target.closest('.calendar-event')||past||busy)return;selectCalendarDay(date.key);};
  });
  const currentYear=Number(dayKey(new Date()).slice(0,4));
  const firstYear=Math.min(2026,year-1),lastYear=Math.max(2027,currentYear+5,year+1);
  $('calendarToday').insertAdjacentHTML('beforebegin',`<label class="calendar-select"><span>Tháng</span><select id="calendarMonth" aria-label="Chọn tháng">${Array.from({length:12},(_,i)=>`<option value="${i}" ${i===month?'selected':''}>Tháng ${i+1}</option>`).join('')}</select></label><label class="calendar-select"><span>Năm</span><select id="calendarYear" aria-label="Chọn năm">${Array.from({length:lastYear-firstYear+1},(_,i)=>firstYear+i).map(y=>`<option value="${y}" ${y===year?'selected':''}>${y}</option>`).join('')}</select></label>`);
  document.querySelector('.calendar-heading').insertAdjacentHTML('afterend',`<nav class="calendar-months" aria-label="Các tháng trong năm ${year}">${Array.from({length:12},(_,i)=>`<button class="month-shortcut ${i===month?'selected':''}" data-calendar-month="${i}" aria-pressed="${i===month}">Tháng ${i+1}</button>`).join('')}</nav>`);
  $('calendarMonth').onchange=e=>{month=Number(e.target.value);renderCalendar();};
  $('calendarYear').onchange=e=>{year=Number(e.target.value);renderCalendar();};
  document.querySelectorAll('[data-calendar-month]').forEach(button=>button.onclick=()=>{month=Number(button.dataset.calendarMonth);renderCalendar();});
  $('calendarToday').onclick=()=>{[year,month]=dayKey(new Date()).split('-').map(Number);month--;renderCalendar();};
  $('calendarPrev').onclick=()=>{month--;if(month<0){month=11;year--;}renderCalendar();};
  $('calendarNext').onclick=()=>{month++;if(month>11){month=0;year++;}renderCalendar();};
}
function selectCalendarDay(date){
  selectedCalendarDay=date;renderCalendar();
  let dialog=$('calendarDayDialog');
  if(!dialog){dialog=document.createElement('dialog');dialog.id='calendarDayDialog';dialog.className='calendar-day-dialog';document.body.append(dialog);}
  const available=posts.filter(p=>['approved','scheduled'].includes(p.status)&&!active(p.id)&&p.targets.some(t=>!t.skipped&&['pending','failed'].includes(t.status))&&!p.targets.some(t=>['uncertain','submitting'].includes(t.status)));
  const defaultTime=date===dayKey(new Date())?timeLabel(new Date(Date.now()+30*60000)):'09:00';
  dialog.innerHTML=`<div class="modal-head"><div><div class="eyebrow">CHỌN NGÀY ĐĂNG BÀI · GMT+7</div><h2>Ngày ${date.split('-').reverse().join('/')}</h2></div><button class="icon-btn" data-close="calendarDayDialog" aria-label="Đóng">×</button></div>${available.length?`<form id="calendarDayForm"><label>Bài viết đã duyệt<select id="calendarPost" required>${available.map(p=>`<option value="${esc(p.id)}">${esc(p.input.position)} · ${p.groupUrls.length} nhóm${p.status==='scheduled'?' · Đã có lịch':''}</option>`).join('')}</select></label><div id="calendarPostPreview" class="post-content"></div><p id="calendarPostSchedule" class="calendar-day-note"></p><label>Giờ đăng (giờ Việt Nam)<input id="calendarPostTime" type="time" value="${defaultTime}" required></label><label class="approval-check"><input id="calendarDayConsent" type="checkbox">Tôi cho phép tự đăng bản đã duyệt vào ngày và giờ này, tới các nhóm của bài viết.</label><div class="notice">Máy chủ FastAPI và phiên đăng nhập Facebook cần sẵn sàng khi đến lịch. Lịch chạy theo chế độ, số nhóm mỗi đợt và khoảng nghỉ đã lưu của bài.</div><div class="modal-footer"><button type="button" class="btn outline" data-close="calendarDayDialog">Hủy</button><button id="calendarDaySubmit" type="submit" class="btn gold" disabled>✓ Xác nhận ngày & lên lịch</button></div></form>`:'<div class="notice">Chưa có bài đã duyệt đủ điều kiện lên lịch. Bạn hãy tạo bài, thêm nhóm và duyệt trước, sau đó chọn ngày trên lịch.</div><div class="modal-footer"><button class="btn outline" data-close="calendarDayDialog">Đóng</button><button id="calendarCreatePost" class="btn gold">＋ Tạo bài mới</button></div>'}`;
  if(available.length){
    const updatePreview=()=>{const p=available.find(p=>p.id===$('calendarPost').value);$('calendarPostPreview').textContent=p.caption;$('calendarPostSchedule').textContent=p.scheduledAt?`Lịch hiện tại: ${dateLabel(p.scheduledAt)}. Xác nhận sẽ chuyển bài sang ngày được chọn.`:`${p.groupUrls.length} nhóm · Nghỉ ${p.intervalMinutes} phút giữa các lần gửi`;$('calendarDayConsent').checked=false;$('calendarDaySubmit').disabled=true;};
    $('calendarPost').onchange=updatePreview;updatePreview();
    $('calendarDayConsent').onchange=e=>$('calendarDaySubmit').disabled=!e.target.checked;
    $('calendarPostTime').oninput=()=>{$('calendarDayConsent').checked=false;$('calendarDaySubmit').disabled=true;};
    $('calendarDayForm').onsubmit=event=>{event.preventDefault();if(!$('calendarDayConsent').checked)return;const p=available.find(p=>p.id===$('calendarPost').value);const when=new Date(`${date}T${$('calendarPostTime').value}:00+07:00`);if(!Number.isFinite(when.getTime())||when<=new Date())return toast('Chọn giờ đăng trong tương lai.',true);if(!confirm(`Cho phép đăng bài “${p.input.position}” từ ${dateLabel(when)}, tới ${p.groupUrls.length} nhóm đã duyệt?`))return;void action(async()=>{const result=await api(`/posts/${p.id}/schedule`,{confirmed:true,scheduledAt:when.toISOString()});dialog.close();await refresh();toast(`Đã hẹn lịch, dự kiến bắt đầu lúc ${dateLabel(result.post.scheduledAt)}.`);});};
  }else $('calendarCreatePost').onclick=()=>{dialog.close();openEditor();};
  if(!dialog.open)dialog.showModal();
}
function renderStats(){
  const targets=posts.flatMap(p=>p.targets), sent=targets.filter(t=>t.status==='submitted'),failures=targets.filter(t=>['failed','uncertain'].includes(t.status));
  const days=Array.from({length:7},(_,i)=>{const d=new Date();d.setDate(d.getDate()-6+i);const key=dayKey(d);return {key,label:key.slice(8)+'/'+key.slice(5,7),count:sent.filter(t=>t.submittedAt&&dayKey(t.submittedAt)===key).length};});
  const max=Math.max(1,...days.map(d=>d.count));
  $('content').innerHTML=`<section class="stats-grid">${[['▤','Tổng bài viết',posts.length,'Tất cả trạng thái'],['↗','Lượt gửi thành công',sent.length,'Có thể đang chờ duyệt trong nhóm'],['▦','Bài đang lên lịch',posts.filter(p=>p.status==='scheduled').length,'Đã có sự cho phép của bạn'],['◷','Nhóm cần kiểm tra',failures.length,'Lỗi hoặc chưa rõ kết quả']].map(([icon,label,value,note])=>`<article class="stat-card"><span class="stat-icon">${icon}</span><small>${label}</small><strong>${value}</strong><p>${note}</p></article>`).join('')}</section><div class="analytics-grid"><section class="content-card chart-card"><div class="card-title"><div><h2>Lượt gửi trong 7 ngày</h2><p>Mỗi lượt tương ứng một bài được gửi vào một nhóm</p></div><span class="mini-tag">GMT+7</span></div><div class="chart">${days.map(d=>`<div class="chart-column"><span>${d.count}</span><div class="bar-track"><div class="bar" style="height:${d.count/max*100}%"></div></div><small>${d.label}</small></div>`).join('')}</div></section><section class="content-card breakdown-card"><div class="card-title"><div><h2>Phân bố nội dung</h2><p>Theo trạng thái hiện tại</p></div></div>${Object.entries(statuses).filter(([s])=>s!=='all').map(([s,label])=>`<div class="breakdown-row"><span>${badge(s)}</span><strong>${posts.filter(p=>p.status===s).length}</strong></div>`).join('')}</section></div><div class="notice">Thống kê dựa trên kết quả gửi của ứng dụng. Trạng thái duyệt Facebook được trình bày riêng bên dưới. Không thu thập lượt xem, thích hoặc bình luận.</div>`;
  const moderationPanel=document.createElement('div');moderationPanel.id='facebookStatsPanel';$('content').append(moderationPanel);renderFacebookStats(moderationPanel,posts,groupName,rejectedGroups);
}
function openEditor(post=null){
  editorId=post?.id||null;
  $('editorDialog').innerHTML=`<div class="modal-head"><div><div class="eyebrow">NỘI DUNG CỦA BẠN</div><h2>${post?'Chỉnh sửa bài viết':'Tạo bài mới'}</h2></div><button class="icon-btn" data-close="editorDialog" aria-label="Đóng">×</button></div><form id="postForm"><label>Nội dung bài đăng<textarea name="caption" rows="9" maxlength="20000" placeholder="Dán nguyên văn nội dung tuyển dụng…">${esc(post?.caption||'')}</textarea><small>Giữ nguyên nội dung bạn viết. Có thể để trống khi lưu ý tưởng.</small></label><label>Các nhóm Facebook nhận bài<textarea name="groupUrls" rows="4" placeholder="https://www.facebook.com/groups/nhom-1/&#10;https://www.facebook.com/groups/nhom-2/">${esc(post?.groupUrls.join('\n')||'')}</textarea><small>Mỗi dòng một link, hoặc ngăn cách bằng dấu phẩy/chấm phẩy. Link trùng tự gộp.</small></label><div class="form-row"><label>Lưu vào trạng thái<select name="status">${['idea','draft','pending_review'].map(s=>`<option value="${s}" ${post?.status===s?'selected':''}>${statuses[s]}</option>`).join('')}</select></label><div class="posting-policy-label"><span>Chế độ đăng theo số nhóm</span><p id="postingPolicyPreview" class="posting-policy-preview"></p><small>Lịch chạy theo các tùy chọn đã lưu của bài.</small></div></div><div class="notice">Chọn nhóm cho phép tuyển dụng, tuân thủ nội quy từng nhóm. Khoảng nghỉ không bảo đảm bài tránh bị đánh dấu spam. Sửa bài hoặc danh sách nhóm sẽ hủy duyệt và lịch cũ.</div><div class="modal-footer"><button type="button" class="btn outline" data-close="editorDialog">Hủy</button><button type="submit" class="btn gold" id="savePostBtn">Lưu bài viết ↗</button></div></form>`;
  const form=$('postForm'),contentLabel=form.elements.caption.closest('label');
  contentLabel.insertAdjacentHTML('afterend',`<label>Bình luận sau khi bài được đăng
    <textarea name="commentLines" rows="4" maxlength="20000" placeholder="Mỗi dòng một bình luận"></textarea>
    <small>Mỗi nhóm nhận một dòng theo thứ tự danh sách. Hết dòng thì quay lại dòng đầu. Bỏ qua dòng trống. Xóa hết nếu chỉ muốn Thích.</small></label>`);
  form.elements.commentLines.value=post?.commentLines??defaultComment;
  form.elements.caption.rows=13;
  form.elements.caption.placeholder='Dán toàn bộ bài đăng ở đây: tiêu đề, địa điểm, các vị trí, yêu cầu, email và hashtag…';
  contentLabel.querySelector('small').textContent='Đăng nguyên văn cả bài, gồm tất cả vị trí, emoji, xuống dòng, email và hashtag. Không cần tách thành nhiều bài.';
  attachGroupPicker(form,post?.groupUrls||[]);
  attachPostingSettings(form,post);
  const updatePostingPolicy=()=>{$('postingPolicyPreview').textContent=policyDescription(formPolicy(form,selectedGroupCount(form,selectedGroups(form))));};
  form.addEventListener('input',updatePostingPolicy);form.addEventListener('groupschange',updatePostingPolicy);form.addEventListener('change',updatePostingPolicy);form.elements.groupUrls.addEventListener('input',updatePostingPolicy);updatePostingPolicy();
  form.onsubmit=event=>{event.preventDefault();const form=event.currentTarget;const data=Object.fromEntries(new FormData(form));data.position=(String(data.caption||'').split(/\r?\n/).map(line=>line.trim()).find(Boolean)||'Bản nháp chưa có nội dung').slice(0,180);data.groupUrls=[...selectedGroups(form),...String(data.groupUrls||'').split(/[\s,;]+/).filter(Boolean)];for(const key of ['intervalMinutes','batchSize','batchPauseMinutes','dailyLimit'])data[key]=Number(data[key]);void action(async()=>{const result=await api(editorId?`/posts/${editorId}`:'/posts',data,editorId?'PUT':'POST');$('editorDialog').close();await refresh();openDetail(result.post.id);toast('Đã lưu bài viết.');});};
  $('postForm').elements.status.value=['idea','draft','pending_review'].includes(post?.status)?post.status:'draft';
  if(!$('editorDialog').open)$('editorDialog').showModal();
}
function openDetail(id, groupUrl){
  const dialog=$('detailDialog');
  const samePost=dialog.open&&id===detailId;
  const listScroll=samePost?dialog.querySelector('.target-list')?.scrollTop:0;
  if(!samePost||groupUrl!==undefined)dialog.dataset.groupUrl=groupUrl||'';
  detailId=id;const p=posts.find(p=>p.id===id);if(!p)return;
  const running=active(id), editable=!running&&!attempted(p), ready=['approved','scheduled'].includes(p.status);
  const requestedAt=p.status==='scheduled'?(p.scheduleRequestedAt||p.scheduledAt):null;
  const immediatePolicy=policyDescription(p.scheduleMode==='batch'?p:{...p,scheduleMode:'once'});
  $('detailDialog').innerHTML=`<div class="modal-head"><div><div class="eyebrow">CHI TIẾT BÀI VIẾT</div><h2>${esc(p.input.position)}</h2></div><button class="icon-btn" data-close="detailDialog" aria-label="Đóng">×</button></div><div class="detail-meta">${badge(p.status)}<span>Tạo ${dateLabel(p.createdAt)}</span><button class="text-btn" data-action="clone">Nhân bản ↗</button></div><div class="post-content">${esc(p.caption||'Chưa có nội dung.')}</div>${p.image?`<img class="detail-image" src="/media/${esc(p.image)}" alt="Ảnh bài viết">`:''}<div class="detail-section"><h3>Nhóm nhận bài <span>${p.groupUrls.length}</span></h3><p>Đăng ngay · ${esc(immediatePolicy)}. “Đã gửi” có thể vẫn chờ quản trị viên nhóm duyệt.</p><div class="target-list">${p.targets.map((t,i)=>`<div class="target"><div><a href="${esc(t.url)}" target="_blank" rel="noopener noreferrer">${i+1}. ${esc(new URL(t.url).pathname.split('/')[2])} ↗</a><span></span></div>${t.error?`<p>${esc(t.error)}</p>`:''}${t.status==='uncertain'?`<p>Kiểm tra cả bài đang chờ duyệt trong nhóm rồi xác nhận:</p><button class="btn small outline" data-resolve="submitted" data-url="${esc(t.url)}">Tôi đã thấy bài / bài chờ duyệt</button><button class="btn small outline" data-resolve="pending" data-url="${esc(t.url)}">Tôi xác nhận chưa gửi</button>`:''}</div>`).join('')||'<div class="notice">Chưa thêm nhóm nhận bài.</div>'}</div></div>${p.note?`<div class="notice error">${esc(p.note)}</div>`:''}${queue.postId===id?`<div class="notice queue-notice">${esc(queue.message)}${queue.nextAt?`<br>Lượt tiếp theo: ${dateLabel(queue.nextAt)}`:''}</div>`:''}
  <div class="detail-actions">${editable?'<button class="btn outline" data-action="edit">✎ Chỉnh sửa</button>':''}${['idea','draft'].includes(p.status)?'<button class="btn gold" data-action="review">Gửi chờ duyệt ↗</button>':''}${p.status==='pending_review'?'<label class="approval-check"><input id="approveCheck" type="checkbox">Tôi đã kiểm tra nội dung, danh sách và nội quy các nhóm.</label><button class="btn gold" id="approveButton" data-action="approve" disabled>✓ Duyệt bản này</button>':''}${ready?`<button class="btn outline" data-action="login" ${queue.running||queue.inFlight?'disabled':''}>Đăng nhập Facebook ↗</button><button class="btn gold" data-action="start" ${queue.running||queue.inFlight?'disabled':''}>Đăng ngay ↗</button>`:''}${running?'<button class="btn outline" data-action="pause">Tạm dừng hàng chờ</button>':''}</div>
  ${ready&&!running?`<section class="schedule-section"><div><h3>Hẹn lịch (tùy chọn)</h3><p>Giờ Việt Nam (GMT+7). Hệ thống chọn lượt gửi đầu tiên từ thời điểm này theo cấu hình của bài.</p></div><form id="scheduleForm"><label>Thời điểm bắt đầu sớm nhất<input id="scheduleAt" type="datetime-local" required value="${requestedAt?dayKey(requestedAt)+'T'+timeLabel(requestedAt):''}"></label><button class="btn outline" type="submit">${p.status==='scheduled'?'Đổi lịch':'Hẹn lịch'}</button></form>${p.status==='scheduled'?`<div class="scheduled-label">Dự kiến bắt đầu lúc ${dateLabel(p.scheduledAt)} <button class="text-btn" data-action="cancel-schedule">Hủy lịch</button></div>`:''}</section>`:''}`;
  document.querySelector('#detailDialog .detail-actions').insertAdjacentHTML('beforeend',`<button class="btn danger delete-post" data-action="delete" ${running?'disabled title="Tạm dừng và đợi hàng chờ trước khi xóa"':''}>Xóa bài</button>`);
  document.querySelectorAll('#detailDialog .target-list .target a').forEach((link,index)=>{link.textContent=`${index+1}. ${groupName(p.targets[index].url)} ↗`;});
  const comments=(p.commentLines??defaultComment).split('\n').filter(Boolean);
  document.querySelectorAll('#detailDialog .target-list .target').forEach((row,index)=>{
    const target=p.targets[index];
    const state=facebookState(target);
    row.classList.add(state);
    const badge=row.querySelector('span');
    badge.textContent=target.skipped?'Gửi lỗi · Đã bỏ qua':facebookStates[state];
    badge.className=`badge facebook-badge ${state}`;
    if(target.url===dialog.dataset.groupUrl)row.setAttribute('aria-current','true');
    if(!target.skipped&&!target.reviewAbandonedAt&&target.engagementStatus!=='done'){
      const preview=comments.length?'Bình luận dự kiến · '+comments[index%comments.length]:'Chỉ Thích, không bình luận';
      row.insertAdjacentHTML('beforeend',`<p>${esc(preview)}</p>`);
    }
    if(target.engagementNote)row.insertAdjacentHTML('beforeend',`<p>Thích & bình luận: ${esc(target.engagementNote)}</p>`);
    if(['submitted','uncertain'].includes(target.status)){
      if(target.facebookPostUrl)row.insertAdjacentHTML('beforeend',`<p><a href="${esc(target.facebookPostUrl)}" target="_blank" rel="noopener noreferrer">Mở đúng bài Facebook ↗</a></p>`);
      const done=target.engagementStatus==='done';
      const note=[target.approvalCheckNote,reviewProgress(target)].filter(Boolean).join(' ');
      if(target.reviewAbandonedAt){
        row.insertAdjacentHTML('beforeend',`<p>${esc(note)}</p>`);
        return;
      }
      const blocked = workerCount===1 ? running : target.url===queue.currentUrl;
      row.insertAdjacentHTML('beforeend',`<p>${esc(note)}</p><button class="btn small outline" data-check-fb-approval="${esc(target.url)}" ${blocked?'disabled':''}>${done?'Kiểm tra thủ công':'Kiểm tra bằng MCP'}</button>`);
    }
    if(target.status==='submitted'){
      if(['rejected','removed'].includes(target.facebookApproval))row.insertAdjacentHTML('beforeend','<p>Bài bị từ chối hoặc đã gỡ. Nhóm tiếp tục khóa; ứng dụng không tự gửi lại bài.</p>');
      else if(target.facebookApproval!=='approved')row.insertAdjacentHTML('beforeend',`<p>Nhóm đang tạm khóa nhận bài mới.</p><button class="btn small outline" data-confirm-fb-approval="${esc(target.url)}">Tôi xác nhận bài đã được nhóm duyệt</button>`);
    }
  });
  if($('approveCheck'))$('approveCheck').onchange=e=>$('approveButton').disabled=!e.target.checked;
  if($('scheduleForm'))$('scheduleForm').onsubmit=e=>{e.preventDefault();const raw=$('scheduleAt').value;const date=new Date(raw+':00+07:00');if(!Number.isFinite(date.getTime())||date<=new Date())return toast('Chọn ngày và giờ trong tương lai.',true);if(!confirm(`Cho phép tự đăng bản đã duyệt từ ${dateLabel(date)} tới ${p.groupUrls.length} nhóm?`))return;void action(async()=>{const result=await api(`/posts/${id}/schedule`,{confirmed:true,scheduledAt:date.toISOString()});await refresh();openDetail(id);toast(`Đã hẹn lịch, dự kiến bắt đầu lúc ${dateLabel(result.post.scheduledAt)}.`);});};
  if(!dialog.open)dialog.showModal();
  if(groupUrl)dialog.querySelector('.target[aria-current="true"]')?.scrollIntoView({block:'center'});
  else dialog.querySelector('.target-list').scrollTop=listScroll||0;
}
async function action(task){if(busy)return;busy=true;document.body.setAttribute('aria-busy','true');try{await task();}catch(e){toast(e.message,true);}finally{busy=false;document.body.removeAttribute('aria-busy');}}
async function detailAction(name){
  const p=posts.find(p=>p.id===detailId);if(!p)return;
  if(name==='edit'){ $('detailDialog').close();return openEditor(p); }
  if(name==='login')return login();
  if(name==='delete'){
    const message=`Xóa bài “${p.input.position}” khỏi ứng dụng?${p.status==='scheduled'?' Lịch đăng của bài cũng sẽ bị hủy.':''} Thao tác này không xóa bài đã đăng trên Facebook.`;
    if(!confirm(message))return;
    await action(async()=>{await api(`/posts/${p.id}/delete`,{confirmed:true});$('detailDialog').close();detailId=null;await refresh();toast('Đã xóa bài khỏi ứng dụng.');});
    return;
  }
  if(name==='start'&&!confirm(`Cho phép đưa bản đã duyệt vào hàng chờ đăng tới các nhóm còn lại?${p.status==='scheduled'?' Thao tác này thay thế lịch hiện tại.':''} Các lượt gửi vẫn theo khoảng nghỉ và hạn mức đã lưu.`))return;
  await action(async()=>{
    const data=name==='start'?{confirmed:true,immediate:true}:name==='approve'?{confirmed:true}:{};
    const result=await api(`/posts/${p.id}/${name}`,data);
    await refresh();
    openDetail(name==='clone'?result.post.id:p.id);
    if(name==='start'){
      toast(`Đã đưa vào hàng chờ. Lượt gửi dự kiến lúc ${dateLabel(result.queue.nextAt)}.`);
      return;
    }
    toast({review:'Đã chuyển sang chờ duyệt.',approve:'Đã duyệt bản này, chưa đăng.',pause:'Đã yêu cầu tạm dừng.',clone:'Đã tạo bản nháp mới.','cancel-schedule':'Đã hủy lịch đăng.'}[name]||'Đã cập nhật.');
  });
}
async function login(worker=1){
  await action(async()=>{
    const result=await api(worker===1?'/facebook/connect':`/facebook/connect?worker=${worker}`,{});
    await refresh();
    toast(result.message);
  });
}
document.addEventListener('click',event=>{
  const b=event.target.closest('button');if(!b||b.disabled||busy)return;
  if(b.dataset.connectWorker)return void login(Number(b.dataset.connectWorker));
  if(b.dataset.nav){view=b.dataset.nav;location.hash=view;render();}
  if(b.dataset.filter){filter=b.dataset.filter;renderPosts();}
  if(b.dataset.detail)openDetail(b.dataset.detail,b.dataset.groupUrl||'');
  if(b.hasAttribute('data-new')||b.id==='newPost'){if(view==='groups'&&b.id==='newPost')openGroupDialog();else openEditor();}
  if(b.dataset.close)$(b.dataset.close).close();
  if(b.dataset.action)void detailAction(b.dataset.action);
  if(b.dataset.resolve){if(!confirm('Bạn đã kiểm tra trực tiếp nhóm (gồm bài chờ duyệt) và chắc chắn về kết quả này?'))return;void action(async()=>{await api(`/posts/${detailId}/resolve`,{url:b.dataset.url,result:b.dataset.resolve});await refresh();openDetail(detailId);});}
  if(b.dataset.confirmFbApproval){if(!confirm('Chỉ xác nhận khi bạn đã mở nhóm và thấy bài được duyệt, xuất hiện trong nhóm. Bài đang chờ duyệt chưa đủ điều kiện. Bạn xác nhận bài đã được duyệt?'))return;void action(async()=>{await api('/facebook/confirm-group-approval',{postId:detailId,url:b.dataset.confirmFbApproval,confirmed:true});await refresh();openDetail(detailId);toast('Đã xác nhận duyệt trên Facebook.');});}
  if(b.dataset.checkFbApproval){void action(async()=>{toast('MCP đang đọc trạng thái bài trên Facebook…');const result=await api('/facebook/check-group-approval',{postId:detailId,url:b.dataset.checkFbApproval});await refresh();openDetail(detailId);toast(result.message);});}
});
$('facebookLogin').onclick=()=>login();
window.addEventListener('hashchange',()=>{const next=location.hash.slice(1);if(['posts','calendar','stats','groups'].includes(next)){view=next;render();}});
async function refresh(){
  const state=await api('/state');posts=state.posts;queue=state.queue;savedGroups=state.groups||[];groupLocks=state.groupLocks||[];
  rejectedGroups=state.rejectedGroupUrls||[];
  configureGroups(savedGroups,{run:action,notify:toast,refresh,locks:groupLocks});
  renderWorkers(state.workers);
  $('connectionError').hidden=true;document.querySelector('.local-status').innerHTML='<i></i> FastAPI đang kết nối';
  // Preserve search focus and any form input while polling.
  if(view==='posts'&&$('search')){renderBanner();renderPostList();$('navCount').textContent=posts.length;const c=counts();document.querySelectorAll('.filter-row [data-filter]').forEach(b=>b.querySelector('span').textContent=c[b.dataset.filter]);document.querySelectorAll('.summary-strip>div strong').forEach((el,i)=>el.textContent=[posts.length,c.pending_review,c.scheduled,c.published][i]);}
  else render();
  if($('detailDialog').open&&!posts.some(p=>p.id===detailId)){$('detailDialog').close();detailId=null;}
  if($('detailDialog').open&&!$('editorDialog').open){
    if(!busy&&$('scheduleForm')?.contains(document.activeElement))return;
    const scroll=$('detailDialog').scrollTop;
    const check=$('approveCheck')?.checked;
    const input=$('scheduleAt');
    const draft=input&&input.value!==input.defaultValue?input.value:undefined;
    const focused=document.activeElement?.id;
    openDetail(detailId);
    if(check&&$('approveCheck')){$('approveCheck').checked=true;$('approveButton').disabled=false;}
    if(draft!==undefined&&$('scheduleAt'))$('scheduleAt').value=draft;
    $('detailDialog').scrollTop=scroll;
    if(focused&&$(focused))$(focused).focus({preventScroll:true});
  }
}
view=['posts','calendar','stats','groups'].includes(location.hash.slice(1))?location.hash.slice(1):'posts';
configureGroups(savedGroups,{run:action,notify:toast,refresh});
render();
try{await refresh();render();}catch(e){$('connectionError').hidden=false;$('connectionError').textContent=e.message;document.querySelector('.local-status').textContent='○ Chưa kết nối FastAPI';}
setInterval(()=>{if(busy)return;void refresh().catch(()=>{$('connectionError').hidden=false;$('connectionError').textContent='Mất kết nối FastAPI. Kiểm tra cửa sổ backend tại cổng 8000.';document.querySelector('.local-status').textContent='○ Mất kết nối backend';});},5000);
