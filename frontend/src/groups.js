import { api } from './api';
const $=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let library=[],callbacks={};
export function configureGroups(groups,options){library=groups||[];callbacks=options;}
export function groupName(url){return library.find(g=>g.url===url)?.name||new URL(url).pathname.split('/')[2];}
export function renderGroups(){
  const previousQuery=$('groupSearch')?.value||'',hadFocus=document.activeElement?.id==='groupSearch';
  const active=library.filter(g=>g.active);
  $('content').innerHTML=`<section class="content-card"><div class="card-title"><div><h2>Nhóm Facebook đã lưu <span class="mini-tag">${active.length} nhóm</span></h2><p>Lưu link một lần, đặt tên và tích chọn lại khi tạo bài.</p></div><div class="group-toolbar"><button class="btn outline" id="importGroups">＋ Nhập nhiều link</button><button class="btn gold" id="addSavedGroup">＋ Lưu nhóm mới</button></div></div><div class="group-library-search"><label class="search-box">⌕ <input id="groupSearch" placeholder="Tìm tên nhóm hoặc link…" aria-label="Tìm nhóm đã lưu"></label></div><div id="groupRows"></div></section><div class="notice">Tên nhóm có thể nhập thủ công hoặc bấm “Lấy tên từ Facebook” sau khi đăng nhập. Nhóm chỉ được chọn cho bài khi bạn tích ô tương ứng; lưu nhóm không tự đăng bài.</div>`;
  const rows=()=>{
    const query=$('groupSearch').value.toLocaleLowerCase('vi');
    const filtered=active.filter(g=>`${g.name} ${g.url}`.toLocaleLowerCase('vi').includes(query));
    $('groupRows').innerHTML=filtered.length?filtered.map(g=>`<article class="saved-group-row"><div class="saved-group-title"><span class="saved-group-icon">◉</span><div><strong>${esc(g.name)}</strong><a href="${esc(g.url)}" target="_blank" rel="noopener noreferrer">${esc(g.url)} ↗</a>${g.nameSource==='link'?'<small>Chưa có tên Facebook · Bạn có thể đặt tên hoặc lấy tên bên dưới.</small>':''}</div></div><div class="saved-group-actions"><button class="btn outline small" data-group-edit="${esc(g.id)}">✎ Đổi tên</button><button class="btn outline small" data-group-lookup="${esc(g.id)}">Lấy tên từ Facebook</button><button class="text-btn" data-group-archive="${esc(g.id)}">Bỏ lưu</button></div></article>`).join(''):'<div class="empty"><div class="empty-art">◉</div><h3>Chưa có nhóm phù hợp</h3><p>Thêm link và tên nhóm để dùng cho các bài tiếp theo.</p></div>';
    $('groupRows').querySelectorAll('[data-group-edit]').forEach(b=>b.onclick=()=>openGroupDialog(library.find(g=>g.id===b.dataset.groupEdit)));
    $('groupRows').querySelectorAll('[data-group-lookup]').forEach(b=>b.onclick=()=>void callbacks.run(async()=>{callbacks.notify('Đang mở nhóm để đọc tên. Hãy giữ cửa sổ Facebook sẵn sàng.');await api(`/groups/${b.dataset.groupLookup}/lookup`,{});await callbacks.refresh();callbacks.notify('Đã lưu tên nhóm từ Facebook.');}));
    $('groupRows').querySelectorAll('[data-group-archive]').forEach(b=>b.onclick=()=>{if(!confirm('Bỏ nhóm khỏi danh sách chọn cho bài mới? Những bài đã lưu vẫn giữ nguyên nhóm nhận bài.'))return;void callbacks.run(async()=>{await api(`/groups/${b.dataset.groupArchive}/archive`,{});await callbacks.refresh();callbacks.notify('Đã bỏ lưu nhóm. Các bài cũ không thay đổi.');});});
  };
  $('groupSearch').value=previousQuery;$('groupSearch').oninput=rows;rows();if(hadFocus)$('groupSearch').focus({preventScroll:true});$('addSavedGroup').onclick=()=>openGroupDialog();$('importGroups').onclick=()=>openGroupDialog(null,true);
  const locks=callbacks.locks||[];
  if(locks.length){
    const panel=document.createElement('section');panel.className='content-card group-locks';
    panel.innerHTML=`<div class="card-title"><div><h2>Nhóm đang chờ bài được duyệt</h2><p>Không gửi thêm bài vào các nhóm này. Khóa vẫn giữ khi xóa bài hoặc khởi động lại.</p></div></div>${locks.map((lock,index)=>`<div class="saved-group-row"><div class="saved-group-title"><div><strong>${esc(groupName(lock.url))}</strong><a href="${esc(lock.url)}" target="_blank" rel="noopener noreferrer">Mở nhóm kiểm tra ↗</a><small>${esc(lock.title)} · ${lock.status==='submitted'?'Chờ xác nhận quản trị viên duyệt':'Đang gửi hoặc chưa rõ kết quả'}</small></div></div>${lock.status==='submitted'?`<button class="btn small outline" data-unlock-group="${index}">Xác nhận bài đã được duyệt</button>`:''}</div>`).join('')}`;
    $('content').append(panel);
    panel.querySelectorAll('.saved-group-row').forEach((row,index)=>{
      const lock=locks[index];
      if(lock.status==='submitting')return;
      const button=document.createElement('button');button.className='btn small outline';button.textContent='Kiểm tra bằng MCP';
      button.onclick=()=>void callbacks.run(async()=>{callbacks.notify('MCP đang kiểm tra trạng thái bài…');const result=await api('/facebook/check-group-approval',{postId:lock.postId,url:lock.url});await callbacks.refresh();callbacks.notify(result.message);});row.append(button);
      if(lock.checkNote){const note=document.createElement('p');note.className='calendar-day-note';note.textContent=lock.checkNote;row.append(note);}
    });
    panel.querySelectorAll('[data-unlock-group]').forEach(b=>b.onclick=()=>{const lock=locks[Number(b.dataset.unlockGroup)];if(!confirm('Bạn đã kiểm tra trực tiếp Facebook và thấy bài được duyệt trong nhóm, không còn chờ duyệt?'))return;void callbacks.run(async()=>{await api('/facebook/confirm-group-approval',{postId:lock.postId,url:lock.url,confirmed:true});await callbacks.refresh();callbacks.notify('Đã xác nhận bài được duyệt trong nhóm.');});});
  }
}
export function openGroupDialog(group=null,bulk=false){
  let dialog=$('groupDialog');if(!dialog){dialog=document.createElement('dialog');dialog.id='groupDialog';document.body.append(dialog);}
  dialog.innerHTML=`<div class="modal-head"><div><div class="eyebrow">DANH SÁCH NHÓM DÙNG LẠI</div><h2>${group?'Đổi tên nhóm':bulk?'Lưu nhiều nhóm':'Lưu nhóm Facebook'}</h2></div><button class="icon-btn" data-close="groupDialog" aria-label="Đóng">×</button></div><form id="savedGroupForm">${bulk?'<label>Các link nhóm<textarea name="links" rows="7" required placeholder="Mỗi dòng một link nhóm Facebook…"></textarea></label>':`<label>Link nhóm Facebook<input name="url" type="url" required value="${esc(group?.url||'')}" ${group?'readonly':''} placeholder="https://www.facebook.com/groups/ten-nhom/"></label><label>Tên nhóm<input name="name" maxlength="200" ${group?'required':''} value="${esc(group?.nameSource==='link'?'':group?.name||'')}" placeholder="VD: Việc làm TP. Hồ Chí Minh"><small>Nhập tên dễ nhớ. Nếu để trống, có thể lấy tên từ Facebook sau khi đăng nhập.</small></label>`}<div class="notice">Lưu link trùng sẽ cập nhật cùng một nhóm. Nhóm đã lưu sẽ xuất hiện trong phần tích chọn khi tạo bài.</div><div class="modal-footer"><button type="button" class="btn outline" data-close="groupDialog">Hủy</button><button type="submit" class="btn gold" id="saveGroupButton">Lưu ${bulk?'các nhóm':'nhóm'}</button></div></form>`;
  $('savedGroupForm').onsubmit=event=>{event.preventDefault();const data=Object.fromEntries(new FormData(event.currentTarget));void callbacks.run(async()=>{if(group)await api(`/groups/${group.id}`,{name:data.name},'PUT');else await api(bulk?'/groups/import':'/groups',data);dialog.close();await callbacks.refresh();const form=$('postForm');if(form&&$('editorDialog').open){const chosen=[...form.querySelectorAll('[data-group-url]:checked')].map(b=>b.dataset.groupUrl);attachGroupPicker(form,chosen);}callbacks.notify('Đã lưu nhóm để dùng cho những bài tiếp theo.');});};
  if(!dialog.open)dialog.showModal();
}
export function attachGroupPicker(form,initialUrls=[]){
  const manual=form.elements.groupUrls;
  let picker=form.querySelector('.saved-group-picker');if(picker)picker.remove();
  const active=library.filter(g=>g.active||initialUrls.includes(g.url));
  picker=document.createElement('section');picker.className='saved-group-picker';
  picker.innerHTML=`<div class="picker-heading"><strong>Chọn nhóm đã lưu</strong><button type="button" class="text-btn" id="pickerAddGroup">＋ Lưu nhóm mới</button></div><input id="pickerSearch" placeholder="Tìm nhóm đã lưu…" aria-label="Tìm nhóm để chọn"><div class="picker-tools"><span id="pickerCount"></span><button type="button" class="text-btn" id="pickerSelectAll">Chọn tất cả đang hiển thị</button><button type="button" class="text-btn" id="pickerClear">Bỏ chọn hết</button></div><div class="picker-options">${active.map(g=>`<label class="group-option"><input type="checkbox" data-group-url="${esc(g.url)}" ${initialUrls.includes(g.url)?'checked':''}><span><strong>${esc(g.name)}${g.active?'':' (đã bỏ lưu)'}</strong><small>${esc(g.url)}</small></span></label>`).join('')||'<p class="picker-empty">Chưa có nhóm đã lưu. Bấm “Lưu nhóm mới” hoặc nhập link bên dưới.</p>'}</div>`;
  manual.closest('label').before(picker);
  picker.querySelectorAll('[data-group-url]').forEach(input=>{
    const locked=(callbacks.locks||[]).some(lock=>lock.url===input.dataset.groupUrl);
    if(locked){input.disabled=true;input.closest('label').insertAdjacentHTML('beforeend','<small class="locked-group-note">🔒 Đang có bài chờ duyệt / chưa rõ kết quả</small>');}
  });
  const known=new Set(active.map(g=>g.url));manual.value=manual.value.split(/[\s,;]+/).filter(url=>url&&!known.has(url)).join('\n');
  const label=manual.closest('label');label.childNodes[0].textContent='Thêm link nhóm khác (không bắt buộc)';label.querySelector('small').textContent='Link mới sẽ tự lưu vào danh sách nhóm khi lưu bài. Bạn có thể đặt tên sau.';
  const update=()=>{$('pickerCount').textContent=`Đã chọn ${picker.querySelectorAll('[data-group-url]:checked').length} nhóm`;form.dispatchEvent(new Event('groupschange'));} ;
  picker.querySelectorAll('[data-group-url]').forEach(b=>b.onchange=update);update();
  $('pickerSearch').oninput=event=>{const query=event.target.value.toLocaleLowerCase('vi');picker.querySelectorAll('.group-option').forEach(row=>row.hidden=!row.textContent.toLocaleLowerCase('vi').includes(query));};
  $('pickerSelectAll').onclick=()=>{picker.querySelectorAll('.group-option:not([hidden]) [data-group-url]:not(:disabled)').forEach(b=>b.checked=true);update();};
  $('pickerClear').onclick=()=>{picker.querySelectorAll('[data-group-url]').forEach(b=>b.checked=false);update();};
  $('pickerAddGroup').onclick=()=>openGroupDialog();
}
export function selectedGroups(form){return [...form.querySelectorAll('[data-group-url]:checked')].map(b=>b.dataset.groupUrl);}
