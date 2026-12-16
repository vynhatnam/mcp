const $ = id => document.getElementById(id);
let drafts = [], current = null, settings = {}, busy = false, dirty = false, toastTimer;
const labels = { draft: 'Chờ kiểm duyệt', approved: 'Đã duyệt', submitted: 'Đã gửi Facebook', uncertain: 'Cần kiểm tra Facebook', submitting: 'Đang gửi' };
function toast(message, error = false) {
  clearTimeout(toastTimer); $('toast').textContent = message; $('toast').classList.toggle('error', error); $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, error ? 18000 : 10000);
}
async function api(url, data) {
  const response = await fetch(url, data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Không kết nối được máy chủ.'); return result;
}
function history() {
  $('draftCount').textContent = drafts.length; $('history').replaceChildren();
  for (const d of drafts) {
    const button = document.createElement('button'); button.className = `history-item ${d.id === current?.id ? 'selected' : ''}`;
    const title = document.createElement('strong'); title.textContent = d.input.position;
    const detail = document.createElement('small'); detail.textContent = `${new Date(d.createdAt).toLocaleDateString('vi-VN')} · ${labels[d.status] || d.status}`;
    button.append(title, detail); button.onclick = () => { if (busy) return; if (dirty && !confirm('Bạn có chỉnh sửa chưa lưu. Bỏ thay đổi và mở bài khác?')) return; show(d); }; $('history').append(button);
  }
  if (!drafts.length) { const p = document.createElement('p'); p.className = 'muted empty-history'; p.textContent = 'Những ý tưởng mới bắt đầu từ đây.'; $('history').append(p); }
}
function show(draft) {
  current = draft; dirty = false;
  $('emptyState').hidden = Boolean(draft); $('postPreview').hidden = !draft; $('approvalDetails').hidden = !draft; $('loadingState').hidden = true;
  $('editor').hidden = true; $('captionPreview').hidden = false; $('previewTab').classList.add('active'); $('editTab').classList.remove('active');
  $('editTab').disabled = !draft; $('download').disabled = !draft;
  $('reviewStep').classList.toggle('active', Boolean(draft)); $('publishStep').classList.toggle('active', draft?.status === 'approved' || draft?.status === 'submitted');
  $('draftStatus').textContent = draft ? labels[draft.status] : 'Chưa có bản nháp'; $('draftStatus').classList.toggle('approved', draft?.status === 'approved');
  if (draft) {
    $('captionPreview').textContent = draft.caption; $('captionEditor').value = draft.caption; $('groupEditor').value = draft.groupUrl;
    $('postImage').src = `/media/${draft.image}`; $('postCompany').textContent = draft.input.company || 'Bài tuyển dụng'; $('demoLabel').hidden = draft.mode !== 'demo';
    $('approvalCheck').checked = draft.status === 'approved'; $('approvalCheck').disabled = draft.status !== 'draft';
    $('approveBtn').disabled = true; $('approveBtn').textContent = draft.status === 'approved' ? '✓ Bản này đã được duyệt' : '✓ Duyệt bản này';
    $('facebookActions').hidden = draft.status !== 'approved'; $('publishFb').disabled = draft.preparedRevision !== draft.approvedRevision || !draft.preparedRevision;
    $('editTab').disabled = ['submitted', 'uncertain', 'submitting'].includes(draft.status);
  }
  history();
}
function upsert(d) { const i = drafts.findIndex(x => x.id === d.id); if (i < 0) drafts.unshift(d); else drafts[i] = d; show(d); }
async function action(task) {
  if (busy) return;
  busy = true; document.body.setAttribute('aria-busy','true');
  const buttons = [...document.querySelectorAll('button')].filter(b => !b.disabled && b.id !== 'closeSettings');
  for (const b of buttons) b.disabled = true;
  try { await task(); } catch (e) { toast(e.message, true); }
  finally {
    busy = false; document.body.removeAttribute('aria-busy'); for (const b of buttons) b.disabled = false;
    if (current) { $('approveBtn').disabled = dirty || current.status !== 'draft' || !$('approvalCheck').checked; $('publishFb').disabled = dirty || current.status !== 'approved' || !current.preparedRevision || current.preparedRevision !== current.approvedRevision; }
    else { $('editTab').disabled = true; $('download').disabled = true; }
    if (current && ['submitted','uncertain','submitting'].includes(current.status)) $('editTab').disabled = true;
    $('generateBtn').innerHTML = '<span>✧</span> Tạo nội dung & hình ảnh <span>↗</span>';
  }
}
$('briefForm').onsubmit = event => {
  event.preventDefault(); if (busy) return;
  if (dirty && !confirm('Bỏ chỉnh sửa chưa lưu để tạo bài mới?')) return;
  const values = Object.fromEntries(new FormData(event.currentTarget));
  if (values.mode === 'ai' && !settings.hasApiKey) { $('settingsDialog').showModal(); toast('Nhập OpenAI API key trước khi dùng AI thật.'); return; }
  action(async () => {
    $('emptyState').hidden = true; $('postPreview').hidden = true; $('loadingState').hidden = false; $('generateBtn').textContent = 'Đang tạo bản nháp…';
    $('loadingText').textContent = values.mode === 'ai' ? 'AI đang viết nội dung và thiết kế ảnh tuyển dụng.' : 'Đang dựng bản mẫu để bạn trải nghiệm quy trình.';
    try { const d = await api('/api/generate', values); upsert(d); toast(values.mode === 'ai' ? 'Đã tạo nội dung và ảnh. Bạn hãy kiểm tra trước khi duyệt.' : 'Đã tạo bản mẫu. Chọn AI thật để tạo bài có thể đăng Facebook.'); }
    catch (e) { $('loadingState').hidden = true; $('emptyState').hidden = Boolean(current); $('postPreview').hidden = !current; throw e; }
  });
};
$('newDraft').onclick = () => { if (dirty && !confirm('Bỏ chỉnh sửa chưa lưu?')) return; show(null); $('briefForm').reset(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
$('editTab').onclick = () => { $('editor').hidden = false; $('captionPreview').hidden = true; $('editTab').classList.add('active'); $('previewTab').classList.remove('active'); };
$('previewTab').onclick = () => { $('editor').hidden = true; $('captionPreview').hidden = false; $('captionPreview').textContent = $('captionEditor').value; $('previewTab').classList.add('active'); $('editTab').classList.remove('active'); };
for (const id of ['captionEditor','groupEditor']) $(id).oninput = () => { dirty = true; $('approveBtn').disabled = true; $('publishFb').disabled = true; $('facebookActions').hidden = true; $('draftStatus').textContent = 'Có chỉnh sửa chưa lưu'; $('draftStatus').classList.remove('approved'); };
$('saveDraft').onclick = () => action(async () => { const d = await api(`/api/drafts/${current.id}/save`, { caption: $('captionEditor').value, groupUrl: $('groupEditor').value }); upsert(d); toast('Đã lưu. Hãy kiểm tra và duyệt lại bản vừa chỉnh sửa.'); });
$('approvalCheck').onchange = () => { $('approveBtn').disabled = busy || dirty || current?.status !== 'draft' || !$('approvalCheck').checked; };
$('approveBtn').onclick = () => action(async () => { if (dirty || !$('approvalCheck').checked) throw new Error('Hãy lưu chỉnh sửa và xác nhận đã kiểm tra.'); upsert(await api(`/api/drafts/${current.id}/approve`, {})); toast('Đã duyệt bản này. Bài vẫn chưa được đăng Facebook.'); });
$('connectFb').onclick = () => action(async () => { const r = await api('/api/facebook/connect', {}); toast(r.message); });
$('prepareFb').onclick = () => action(async () => { if (dirty) throw new Error('Hãy lưu và duyệt lại bản chỉnh sửa.'); upsert(await api(`/api/drafts/${current.id}/prepare`, {})); toast('Đã chuyển bài sang nhóm, chưa đăng. Kiểm tra ảnh và nội dung trong cửa sổ Facebook.'); });
$('publishFb').onclick = () => { if (!confirm('Cho phép gửi ngay nội dung và ảnh đã duyệt vào nhóm Facebook đã chọn?')) return; action(async () => {
  try { upsert(await api(`/api/drafts/${current.id}/publish`, {})); toast('Đã gửi bài sang Facebook. Nhóm có thể yêu cầu quản trị viên duyệt.'); }
  finally { const state = await api('/api/state'); drafts = state.drafts; show(drafts.find(d => d.id === current.id)); }
}); };
$('download').onclick = async () => { if (!current) return; const a = document.createElement('a'); a.href = `/media/${current.image}`; a.download = `tuyen-dung-${current.image}`; a.click(); };
function fillSettings() { $('textModel').value = settings.textModel; $('imageModel').value = settings.imageModel; $('keyState').textContent = settings.hasApiKey ? 'Đã có key. Để trống nếu muốn giữ key hiện tại. Key không được gửi ngược về trình duyệt.' : 'Key chỉ giữ trong bộ nhớ máy chủ đến khi tắt ứng dụng.'; }
$('openSettings').onclick = () => { fillSettings(); $('settingsDialog').showModal(); };
$('closeSettings').onclick = () => $('settingsDialog').close();
$('settingsForm').onsubmit = event => { event.preventDefault(); action(async () => { settings = await api('/api/settings', { apiKey: $('apiKey').value, textModel: $('textModel').value, imageModel: $('imageModel').value }); $('apiKey').value = ''; $('settingsDialog').close(); if (settings.hasApiKey) $('mode').value = 'ai'; $('mode').dispatchEvent(new Event('change')); toast('Đã lưu cài đặt cho phiên làm việc này.'); }); };
$('clearKey').onclick = () => action(async () => { settings = await api('/api/settings', { clearKey: true }); $('apiKey').value = ''; fillSettings(); toast('Đã xóa key khỏi bộ nhớ máy chủ.'); });
$('mode').onchange = () => { $('modeNote').textContent = $('mode').value === 'ai' ? 'Nội dung và ảnh được tạo bằng OpenAI API. Có tính phí theo tài khoản của bạn.' : 'Bản mẫu dùng nội dung và thiết kế có sẵn để thử quy trình, chưa dùng AI.'; };
try { const state = await api('/api/state'); drafts = state.drafts; settings = state.settings; fillSettings(); if (settings.hasApiKey) { $('mode').value = 'ai'; $('mode').dispatchEvent(new Event('change')); } show(drafts[0] || null); } catch (e) { toast(e.message,true); }
