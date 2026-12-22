import { api } from './api';
import { dateLabel } from './calendar.js';
const $=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let library=[],callbacks={};
let selectedCategory='';
let selectedNameState='';
const markedGroups=new Set();
const nameLabels = {
  unchecked: 'Chưa kiểm tra',
  match: 'Tên khớp',
  different: 'Tên khác',
  unknown: 'Chưa xác minh',
};
function nameState(group) {
  if (!group.nameCheck) return 'unchecked';
  if (!group.nameCheck.name) return 'unknown';
  const normalize = name => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi');
  return normalize(group.name) === normalize(group.nameCheck.name) ? 'match' : 'different';
}

function nameResult(group) {
  const check = group.nameCheck;
  if (!check) return '';
  const state = nameState(group);
  const detail = check.name ? `Tên Facebook · ${esc(check.name)}` : esc(check.reason);
  return `<div class="group-check-result ${state}">
    <b>${nameLabels[state]}</b> · ${dateLabel(check.checkedAt)}
    <div>${detail}</div>
    ${state==='different'?`<button class="text-btn" data-apply-name="${esc(group.id)}">Dùng tên Facebook</button>`:''}
  </div>`;
}

function checkNames(groups, bulk = false) {
  if (!groups.length) return;
  void callbacks.run(async () => {
    const dialog = document.createElement('dialog');
    dialog.className = 'name-check-dialog';
    dialog.innerHTML = `<h2>Kiểm tra tên nhóm</h2>
      <p class="check-current"></p><progress max="${groups.length}" value="0"></progress>
      <p role="status"></p><div class="modal-footer">
        <button class="btn outline" type="button">Dừng sau nhóm này</button>
      </div>`;
    document.body.append(dialog);
    const progress = dialog.querySelector('progress');
    const current = dialog.querySelector('.check-current');
    const status = dialog.querySelector('[role="status"]');
    const stop = dialog.querySelector('button');
    stop.hidden = groups.length === 1;
    let stopping = false;
    stop.onclick = () => {
      stopping = true;
      stop.disabled = true;
      stop.textContent = 'Đang dừng…';
    };
    dialog.oncancel = event => {
      event.preventDefault();
      stop.click();
    };
    const counts = {match: 0, different: 0, unknown: 0};
    const summary = () => `${progress.value}/${groups.length} nhóm · ${counts.match} khớp · ${counts.different} khác · ${counts.unknown} chưa xác minh`;
    dialog.showModal();
    let message;
    try {
      for (const group of groups) {
        current.textContent = group.name;
        status.textContent = summary();
        const result = await api(`/groups/${group.id}/check-name`, {});
        const checked = result.group;
        counts[nameState(checked)]++;
        progress.value++;
        if (checked.nameCheck.problem === 'login') {
          message = checked.nameCheck.reason;
          break;
        }
        if (bulk) markedGroups.delete(group.id);
        if (stopping) break;
      }
    } finally {
      dialog.close();
      dialog.remove();
      await callbacks.refresh();
    }
    callbacks.notify(message || summary(), Boolean(message));
  });
}

function applyCheckedName(group) {
  const name = group.nameCheck.name;
  if (!confirm(`Đổi tên đã lưu từ “${group.name}” thành “${name}”?`)) return;
  void callbacks.run(async () => {
    await api(`/groups/${group.id}`, {name}, 'PUT');
    await callbacks.refresh();
    callbacks.notify('Đã cập nhật tên nhóm.');
  });
}
const tags=group=>group.categories||[];
const categoryMatch=(group,value)=>!value||(value==='__none__'?!tags(group).length:tags(group).includes(value));
function categoryOptions(groups){
  const names=[...new Set(groups.flatMap(tags))].sort((a,b)=>a.localeCompare(b,'vi'));
  return '<option value="">Tất cả danh mục</option>'+names.map(name=>`<option value="${esc(name)}">${esc(name)} (${groups.filter(g=>tags(g).includes(name)).length})</option>`).join('')+`<option value="__none__">Chưa phân loại (${groups.filter(g=>!tags(g).length).length})</option>`;
}
export function configureGroups(groups,options){library=groups||[];callbacks=options;}
export function groupName(url){return library.find(g=>g.url===url)?.name||new URL(url).pathname.split('/')[2];}
export function renderGroups(){
  const previousQuery=$('groupSearch')?.value||'',hadFocus=document.activeElement?.id==='groupSearch';
  const active=library.filter(g=>g.active);
  const availableIds=new Set(active.map(g=>g.id));
  for(const id of markedGroups)if(!availableIds.has(id))markedGroups.delete(id);
  $('content').innerHTML=`<section class="content-card"><div class="card-title"><div><h2>Nhóm Facebook đã lưu <span class="mini-tag">${active.length} nhóm</span></h2><p>Lưu link một lần, đặt tên và tích chọn lại khi tạo bài.</p></div><div class="group-toolbar"><button class="btn outline" id="importGroups">＋ Nhập nhiều link</button><button class="btn gold" id="addSavedGroup">＋ Lưu nhóm mới</button></div></div><div class="group-library-search"><label class="search-box">⌕ <input id="groupSearch" placeholder="Tìm tên nhóm hoặc link…" aria-label="Tìm nhóm đã lưu"></label></div><div id="groupRows"></div></section><div class="notice">Tên nhóm có thể nhập thủ công hoặc bấm “Lấy tên từ Facebook” sau khi đăng nhập. Nhóm chỉ được chọn cho bài khi bạn tích ô tương ứng; lưu nhóm không tự đăng bài.</div>`;
  const rows=()=>{
    const query=$('groupSearch').value.toLocaleLowerCase('vi');
    const filtered=active.filter(g=>categoryMatch(g,selectedCategory)
      && (!selectedNameState || nameState(g)===selectedNameState)
      && `${g.name} ${g.nameCheck?.name||''} ${g.url} ${tags(g).join(' ')}`.toLocaleLowerCase('vi').includes(query));
    $('groupRows').innerHTML=filtered.length?filtered.map(g=>`<article class="saved-group-row"><div class="saved-group-title"><span class="saved-group-icon">◉</span><div><strong>${esc(g.name)}</strong><a href="${esc(g.url)}" target="_blank" rel="noopener noreferrer">${esc(g.url)} ↗</a>${g.nameSource==='link'?'<small>Chưa có tên Facebook · Bạn có thể đặt tên hoặc lấy tên bên dưới.</small>':''}</div></div><div class="saved-group-actions"><button class="btn outline small" data-group-edit="${esc(g.id)}">✎ Đổi tên</button><button class="btn outline small" data-group-lookup="${esc(g.id)}">Lấy tên từ Facebook</button><button class="text-btn" data-group-archive="${esc(g.id)}">Bỏ lưu</button></div></article>`).join(''):'<div class="empty"><div class="empty-art">◉</div><h3>Chưa có nhóm phù hợp</h3><p>Thêm link và tên nhóm để dùng cho các bài tiếp theo.</p></div>';
    $('groupRows').querySelectorAll('.saved-group-row').forEach((row,index)=>{
      const group=filtered[index];
      row.querySelector('.saved-group-title').insertAdjacentHTML('afterbegin',`<input type="checkbox" class="library-group-checkbox" data-mark-group="${esc(group.id)}" aria-label="Chọn ${esc(group.name)}" ${markedGroups.has(group.id)?'checked':''}>`);
      row.querySelector('.saved-group-icon').textContent=String(index+1);
      const title=row.querySelector('.saved-group-title>div');
      const actions=row.querySelector('.saved-group-actions');
      actions.insertAdjacentHTML('afterbegin','<button class="btn outline small" data-check-name>Kiểm tra tên</button>');
      actions.querySelector('[data-check-name]').onclick=()=>checkNames([group]);
      title.insertAdjacentHTML('beforeend',nameResult(group));
      const apply=title.querySelector('[data-apply-name]');
      if(apply)apply.onclick=()=>applyCheckedName(group);
      row.querySelector('.saved-group-title>div').insertAdjacentHTML('beforeend',`<small class="group-categories">${tags(group).map(tag=>`<span class="mini-tag">${esc(tag)}</span>`).join(' ')||'Chưa phân loại'}</small>`);
    });
    const updateMarked=()=>{
      $('markedGroupCount').textContent=`Đã chọn ${markedGroups.size} nhóm`;
      $('assignGroupCategory').disabled=!markedGroups.size;
      $('checkMarkedNames').disabled=!markedGroups.size;
    };
    $('groupRows').querySelectorAll('[data-mark-group]').forEach(box=>box.onchange=()=>{if(box.checked)markedGroups.add(box.dataset.markGroup);else markedGroups.delete(box.dataset.markGroup);updateMarked();});
    $('markVisibleGroups').onclick=()=>{filtered.forEach(g=>markedGroups.add(g.id));rows();};
    $('clearMarkedGroups').onclick=()=>{markedGroups.clear();rows();};
    $('assignGroupCategory').onclick=openAssignCategory;updateMarked();
    $('groupRows').querySelectorAll('[data-group-edit]').forEach(b=>{b.textContent='✎ Tên & danh mục';b.onclick=()=>openGroupDialog(library.find(g=>g.id===b.dataset.groupEdit));});
    $('groupRows').querySelectorAll('[data-group-lookup]').forEach(b=>b.onclick=()=>void callbacks.run(async()=>{callbacks.notify('Đang mở nhóm để đọc tên. Hãy giữ cửa sổ Facebook sẵn sàng.');await api(`/groups/${b.dataset.groupLookup}/lookup`,{});await callbacks.refresh();callbacks.notify('Đã lưu tên nhóm từ Facebook.');}));
    $('groupRows').querySelectorAll('[data-group-archive]').forEach(b=>b.onclick=()=>{if(!confirm('Bỏ nhóm khỏi danh sách chọn cho bài mới? Những bài đã lưu vẫn giữ nguyên nhóm nhận bài.'))return;void callbacks.run(async()=>{await api(`/groups/${b.dataset.groupArchive}/archive`,{});await callbacks.refresh();callbacks.notify('Đã bỏ lưu nhóm. Các bài cũ không thay đổi.');});});
  };
  $('content').querySelector('.group-library-search').insertAdjacentHTML('beforeend',`<label>Danh mục<select id="groupCategory" aria-label="Lọc danh mục nhóm">${categoryOptions(active)}</select></label>`);
  $('groupRows').insertAdjacentHTML('beforebegin','<div class="category-selection-toolbar"><span id="markedGroupCount">Đã chọn 0 nhóm</span><button class="text-btn" id="markVisibleGroups">Chọn tất cả đang hiển thị</button><button class="text-btn" id="clearMarkedGroups">Bỏ chọn hết</button><button class="btn gold small" id="assignGroupCategory" disabled>Thêm vào danh mục</button></div>');
  $('groupCategory').value=selectedCategory;if($('groupCategory').value!==selectedCategory)selectedCategory='';
  $('groupCategory').onchange=e=>{selectedCategory=e.target.value;rows();};
  $('content').querySelector('.group-library-search').insertAdjacentHTML('beforeend',`
    <label>Đối chiếu tên<select id="groupNameState">
      <option value="">Tất cả kết quả</option>
      ${Object.entries(nameLabels).map(([key,label])=>`<option value="${key}">${label} (${active.filter(g=>nameState(g)===key).length})</option>`).join('')}
    </select></label>`);
  $('groupNameState').value=selectedNameState;
  $('groupNameState').onchange=e=>{selectedNameState=e.target.value;rows();};
  $('assignGroupCategory').insertAdjacentHTML('beforebegin','<button class="btn outline small" id="checkMarkedNames" disabled>Kiểm tra tên nhóm đã chọn</button>');
  $('checkMarkedNames').onclick=()=>checkNames(active.filter(group=>markedGroups.has(group.id)),true);
  $('content').querySelector('.group-toolbar').insertAdjacentHTML('afterbegin','<button class="btn outline" id="importExcel">Nhập Excel</button>');
  $('importExcel').onclick=openExcelImport;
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
  $('savedGroupForm').querySelector('.notice').insertAdjacentHTML('beforebegin',`<label>Danh mục<input name="categories" maxlength="1000" value="${esc(tags(group||{}).join(', '))}" placeholder="VD: Quận 9, Cơ khí"><small>Ngăn cách bằng dấu phẩy. Một nhóm có thể thuộc nhiều danh mục.</small></label>`);
  $('savedGroupForm').onsubmit=event=>{event.preventDefault();const data=Object.fromEntries(new FormData(event.currentTarget));void callbacks.run(async()=>{if(group)await api(`/groups/${group.id}`,{name:data.name,categories:data.categories},'PUT');else await api(bulk?'/groups/import':'/groups',data);dialog.close();await callbacks.refresh();const form=$('postForm');if(form&&$('editorDialog').open){const chosen=[...form.querySelectorAll('[data-group-url]:checked')].map(b=>b.dataset.groupUrl);attachGroupPicker(form,chosen);}callbacks.notify('Đã lưu nhóm để dùng cho những bài tiếp theo.');});};
  if(!dialog.open)dialog.showModal();
}
export function attachGroupPicker(form,initialUrls=[]){
  const manual=form.elements.groupUrls;
  let picker=form.querySelector('.saved-group-picker');if(picker)picker.remove();
  const active=library.filter(g=>g.active||initialUrls.includes(g.url));
  picker=document.createElement('section');picker.className='saved-group-picker';
  picker.innerHTML=`<div class="picker-heading"><strong>Chọn nhóm đã lưu</strong><button type="button" class="text-btn" id="pickerAddGroup">＋ Lưu nhóm mới</button></div><input id="pickerSearch" placeholder="Tìm nhóm đã lưu…" aria-label="Tìm nhóm để chọn"><div class="picker-tools"><span id="pickerCount"></span><button type="button" class="text-btn" id="pickerSelectAll">Chọn tất cả đang hiển thị</button><button type="button" class="text-btn" id="pickerClear">Bỏ chọn hết</button></div><div class="picker-options">${active.map(g=>`<label class="group-option"><input type="checkbox" data-group-url="${esc(g.url)}" ${initialUrls.includes(g.url)?'checked':''}><span><strong>${esc(g.name)}${g.active?'':' (đã bỏ lưu)'}</strong><small>${esc(g.url)}</small></span></label>`).join('')||'<p class="picker-empty">Chưa có nhóm đã lưu. Bấm “Lưu nhóm mới” hoặc nhập link bên dưới.</p>'}</div>`;
  manual.closest('label').before(picker);
  $('pickerSearch').insertAdjacentHTML('afterend',`<select id="pickerCategory" aria-label="Chọn danh mục nhóm">${categoryOptions(active)}</select>`);
  picker.querySelectorAll('.group-option').forEach((row,index)=>{row.querySelector('strong').prepend(`${index+1}. `);row.querySelector('span').insertAdjacentHTML('beforeend',`<small>${esc(tags(active[index]).join(' · ')||'Chưa phân loại')}</small>`);});
  picker.querySelectorAll('[data-group-url]').forEach(input=>{
    const locked=(callbacks.locks||[]).some(lock=>lock.url===input.dataset.groupUrl);
    if(locked){input.disabled=true;input.closest('label').insertAdjacentHTML('beforeend','<small class="locked-group-note">🔒 Đang có bài chờ duyệt / chưa rõ kết quả</small>');}
  });
  const known=new Set(active.map(g=>g.url));manual.value=manual.value.split(/[\s,;]+/).filter(url=>url&&!known.has(url)).join('\n');
  const label=manual.closest('label');label.childNodes[0].textContent='Thêm link nhóm khác (không bắt buộc)';label.querySelector('small').textContent='Link mới sẽ tự lưu vào danh sách nhóm khi lưu bài. Bạn có thể đặt tên sau.';
  const update=()=>{$('pickerCount').textContent=`Đã chọn ${picker.querySelectorAll('[data-group-url]:checked').length} nhóm`;form.dispatchEvent(new Event('groupschange'));} ;
  picker.querySelectorAll('[data-group-url]').forEach(b=>b.onchange=update);update();
  const filter=()=>{const query=$('pickerSearch').value.toLocaleLowerCase('vi');picker.querySelectorAll('.group-option').forEach((row,index)=>row.hidden=!categoryMatch(active[index],$('pickerCategory').value)||!row.textContent.toLocaleLowerCase('vi').includes(query));};
  $('pickerSearch').oninput=filter;$('pickerCategory').onchange=filter;
  $('pickerSelectAll').onclick=()=>{const visible=[...picker.querySelectorAll('.group-option:not([hidden]) [data-group-url]:not(:disabled)')];const total=new Set([...selectedGroups(form),...visible.map(b=>b.dataset.groupUrl)]).size;if(total>100){callbacks.notify('Mỗi bài tối đa 100 nhóm. Hãy lọc danh mục hoặc chọn ít nhóm hơn.',true);return;}visible.forEach(b=>b.checked=true);update();};
  $('pickerClear').onclick=()=>{picker.querySelectorAll('[data-group-url]').forEach(b=>b.checked=false);update();};
  $('pickerAddGroup').onclick=()=>openGroupDialog();
}
export function selectedGroups(form){return [...form.querySelectorAll('[data-group-url]:checked')].map(b=>b.dataset.groupUrl);}

function openAssignCategory(){
  const ids=[...markedGroups];
  if(!ids.length)return;
  let dialog=$('groupCategoryDialog');
  if(!dialog){dialog=document.createElement('dialog');dialog.id='groupCategoryDialog';document.body.append(dialog);}
  const existing=[...new Set(library.flatMap(tags))].sort((a,b)=>a.localeCompare(b,'vi'));
  dialog.innerHTML=`<div class="modal-head"><h2>Thêm ${ids.length} nhóm vào danh mục</h2><button class="icon-btn" data-close="groupCategoryDialog" aria-label="Đóng">×</button></div><form id="assignGroupCategoryForm"><label>Tên danh mục<input name="name" maxlength="80" required list="existingGroupCategories" placeholder="VD: Quận 9"><datalist id="existingGroupCategories">${existing.map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist><small>Nhập tên mới hoặc chọn danh mục đã có. Ví dụ: Quận 9 là danh mục chứa các link bạn đang chọn.</small></label><div class="notice">Đang chọn ${ids.length} nhóm, kể cả các nhóm được tích ở bộ lọc khác. Thao tác này chỉ sắp xếp thư viện nhóm; không chọn nhóm nhận bài hoặc tự đăng.</div><div class="modal-footer"><button type="button" class="btn outline" data-close="groupCategoryDialog">Hủy</button><button type="submit" class="btn gold">Lưu vào danh mục</button></div></form>`;
  $('assignGroupCategoryForm').onsubmit=event=>{
    event.preventDefault();const name=event.currentTarget.elements.name.value.trim();
    if(!name)return;
    void callbacks.run(async()=>{
      const result=await api('/groups/categories/assign',{groupIds:ids,name});
      markedGroups.clear();selectedCategory=result.category||name;dialog.close();
      await callbacks.refresh();
      const form=$('postForm');if(form&&$('editorDialog')?.open)attachGroupPicker(form,selectedGroups(form));
      callbacks.notify(`Đã thêm ${result.count??ids.length} nhóm vào danh mục ${selectedCategory}.`);
    });
  };
  dialog.showModal();dialog.querySelector('input').focus();
}

async function uploadExcel(path,file){
  const response=await fetch(`/api/groups/excel/${path}`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});
  if(!response.headers.get('content-type')?.includes('application/json'))throw new Error('Cần khởi động lại backend để dùng nhập Excel.');
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||'Chưa nhập được file Excel.');
  return result;
}

function openExcelImport(){
  let dialog=$('excelGroupDialog');
  if(!dialog){dialog=document.createElement('dialog');dialog.id='excelGroupDialog';document.body.append(dialog);}
  dialog.innerHTML='<div class="modal-head"><h2>Nhập nhóm từ Excel</h2><button class="icon-btn" data-close="excelGroupDialog" aria-label="Đóng">×</button></div><form id="excelGroupForm"><label>File danh sách nhóm (.xlsx)<input id="groupExcelFile" type="file" accept=".xlsx" required><small>Đọc cột GROUP FACEBOOK hoặc Tên / Link, gồm link ẩn trong ô. Chỉ nhập danh sách nhóm.</small></label><div id="excelGroupPreview" class="notice">Chọn file để xem trước số nhóm và danh mục.</div><div class="notice">Nhập file chỉ lưu thư viện nhóm, không chọn nhóm hoặc tự đăng bài. Link trùng được gộp, giữ tên bạn đã tự đặt.</div><div class="modal-footer"><button class="btn outline" type="button" data-close="excelGroupDialog">Hủy</button><button class="btn gold" id="confirmExcelGroups" type="submit" disabled>Lưu danh sách nhóm</button></div></form>';
  let file=null;
  $('groupExcelFile').onchange=()=>{
    const selected=$('groupExcelFile').files[0];file=null;$('confirmExcelGroups').disabled=true;
    if(!selected)return;
    if(!selected.name.toLowerCase().endsWith('.xlsx')||selected.size>12*1024*1024){$('excelGroupPreview').textContent='Chọn file .xlsx tối đa 12 MB.';return;}
    void callbacks.run(async()=>{
      $('excelGroupPreview').textContent='Đang đọc danh sách nhóm…';
      const result=await uploadExcel('preview',selected);
      if($('groupExcelFile').files[0]!==selected)return;
      file=selected;
      $('excelGroupPreview').innerHTML=`<strong>${result.total} nhóm hợp lệ</strong><p>Gộp ${result.duplicates} dòng trùng · Bỏ qua ${result.skipped} dòng không có link nhóm hợp lệ.</p><div class="group-category-summary">${Object.entries(result.categories).map(([tag,count])=>`<span class="mini-tag">${esc(tag)}: ${count}</span>`).join(' ')}</div><p>${result.entries.map(g=>esc(g.name)).join('<br>')}</p>`;
      $('confirmExcelGroups').disabled=false;
    });
  };
  $('excelGroupForm').onsubmit=event=>{event.preventDefault();if(!file)return;void callbacks.run(async()=>{
    const result=await uploadExcel('import',file);dialog.close();await callbacks.refresh();
    const form=$('postForm');if(form&&$('editorDialog')?.open)attachGroupPicker(form,selectedGroups(form));
    callbacks.notify(`Đã nhập ${result.total} nhóm: ${result.created} mới, ${result.updated} cập nhật.`);
  });};
  dialog.showModal();
}
