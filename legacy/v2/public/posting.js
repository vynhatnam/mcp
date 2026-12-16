const $ = id => document.getElementById(id);
let drafts = [], current = null, queue = {}, busy = false, dirty = false, toastTimer;
const labels = { draft: 'Chờ kiểm duyệt', approved: 'Đã duyệt', submitted: 'Đã gửi hết nhóm', uncertain: 'Cần kiểm tra Facebook', submitting: 'Đang gửi' };
const targetLabels = { pending: 'Chưa gửi', failed: 'Đã dừng vì lỗi', submitting: 'Đang gửi', uncertain: 'Chưa rõ kết quả', submitted: 'Đã gửi' };
function toast(message, error = false) { clearTimeout(toastTimer); $('toast').textContent = message; $('toast').classList.toggle('error', error); $('toast').hidden = false; toastTimer = setTimeout(() => $('toast').hidden = true, error ? 18000 : 10000); }
async function api(url, data) {
  const response = await fetch(url, data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Không kết nối được máy chủ.'); return result;
}
function inQueue() { return current && queue.draftId === current.id && (queue.running || queue.inFlight); }
function attempted() { return current?.targets.some(t => ['submitted','submitting','uncertain'].includes(t.status)); }
function controls() {
  $('createBtn').disabled = busy; $('newDraft').disabled = busy;
  $('editTab').disabled = !current || busy || inQueue() || attempted();
  $('previewTab').disabled = busy; $('saveDraft').disabled = busy || inQueue();
  $('approvalCheck').disabled = busy || dirty || current?.status !== 'draft';
  $('approveBtn').disabled = busy || dirty || current?.status !== 'draft' || !$('approvalCheck').checked;
  $('startQueue').disabled = busy || dirty || current?.status !== 'approved' || queue.running || queue.inFlight || current?.targets.some(t => t.status === 'uncertain');
  $('pauseQueue').disabled = busy || !inQueue();
  $('connectFb').disabled = busy || queue.running || queue.inFlight; $('loginFb').disabled = $('connectFb').disabled;
}
function renderHistory() {
  $('draftCount').textContent = drafts.length; $('history').replaceChildren();
  for (const d of drafts) {
    const b = document.createElement('button'); b.className = `history-item ${d.id === current?.id ? 'selected' : ''}`;
    const title = document.createElement('strong'); title.textContent = d.input.position;
    const detail = document.createElement('small'); detail.textContent = `${d.groupUrls.length} nhóm · ${labels[d.status] || d.status}`;
    b.append(title, detail); b.onclick = () => { if (busy || (dirty && !confirm('Bỏ chỉnh sửa chưa lưu?'))) return; show(d); }; $('history').append(b);
  }
}
function renderQueue() {
  $('queuePanel').hidden = !current; if (!current) return;
  const targets = current.targets; $('queueCount').textContent = `${targets.filter(t => t.status === 'submitted').length}/${targets.length} đã gửi`;
  $('queueMessage').textContent = queue.draftId === current.id ? queue.message : 'Chưa chạy hàng chờ cho bài này.';
  $('queueNext').textContent = queue.draftId === current.id && queue.nextAt ? `Nhóm tiếp theo sớm nhất lúc ${new Date(queue.nextAt).toLocaleString('vi-VN')}.` : '';
  $('targets').replaceChildren();
  for (const [i, t] of targets.entries()) {
    const row = document.createElement('div'); row.className = `target-row ${t.status}`;
    const head = document.createElement('div'); head.className = 'target-head';
    const a = document.createElement('a'); a.href = t.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = `${i+1}. ${new URL(t.url).pathname.split('/')[2]}`;
    const s = document.createElement('span'); s.textContent = targetLabels[t.status]; head.append(a,s); row.append(head);
    if (t.error) { const p = document.createElement('p'); p.textContent = t.error; row.append(p); }
    if (t.status === 'uncertain') {
      const hint = document.createElement('p'); hint.textContent = 'Kiểm tra cả bài đang chờ duyệt trong nhóm, rồi xác nhận kết quả:'; row.append(hint);
      for (const [result, title] of [['submitted','Tôi đã thấy bài / bài chờ duyệt'],['pending','Tôi xác nhận chưa gửi bài']]) {
        const b = document.createElement('button'); b.className = 'btn secondary resolve-btn'; b.textContent = title; b.disabled = busy || inQueue();
        b.onclick = () => { if (!confirm(`Bạn đã kiểm tra nhóm và xác nhận: ${title}?`)) return; void action(async () => { accept(await api(`/api/drafts/${current.id}/resolve`, { url: t.url, result })); }); }; row.append(b);
      }
    }
    $('targets').append(row);
  }
}
function show(d) {
  current = d; dirty = false; $('emptyState').hidden = Boolean(d); $('postPreview').hidden = !d; $('approvalDetails').hidden = !d;
  $('editor').hidden = true; $('captionPreview').hidden = false; $('previewTab').classList.add('active'); $('editTab').classList.remove('active');
  $('draftStatus').textContent = d ? labels[d.status] : 'Chưa có bản nháp'; $('draftStatus').classList.toggle('approved', d?.status === 'approved');
  $('reviewStep').classList.toggle('active', Boolean(d)); $('publishStep').classList.toggle('active', d?.status === 'approved' || d?.status === 'submitted');
  if (d) {
    $('captionPreview').textContent = d.caption; $('captionEditor').value = d.caption; $('postPosition').textContent = d.input.position;
    $('groupEditor').value = d.groupUrls.join('\n'); $('intervalEditor').value = d.intervalMinutes;
    $('postImage').hidden = !d.image; if (d.image) $('postImage').src = `/media/${d.image}`;
    $('targetSummary').textContent = `${d.groupUrls.length} nhóm · Nghỉ ${d.intervalMinutes} phút giữa hai lần gửi`;
    $('approvalCheck').checked = d.status === 'approved'; $('approveBtn').textContent = d.status === 'approved' ? '✓ Đã duyệt nội dung & danh sách' : '✓ Duyệt nội dung & danh sách nhóm';
    $('facebookActions').hidden = d.status !== 'approved';
  }
  renderHistory(); renderQueue(); controls();
}
function accept(response) { const d = response.draft || response; if (response.queue) queue = response.queue; const i = drafts.findIndex(x => x.id === d.id); if (i < 0) drafts.unshift(d); else drafts[i] = d; show(d); }
async function action(task) {
  if (busy) return; busy = true; controls();
  try { await task(); } catch(e) { toast(e.message, true); }
  finally { busy = false; controls(); }
}
$('briefForm').onsubmit = event => { event.preventDefault(); if (dirty && !confirm('Bỏ chỉnh sửa chưa lưu để tạo bài mới?')) return; const values = Object.fromEntries(new FormData(event.currentTarget)); void action(async () => { accept(await api('/api/drafts', values)); toast('Đã lưu nguyên văn nội dung. Kiểm tra bài và danh sách nhóm trước khi duyệt.'); }); };
$('newDraft').onclick = () => { if (dirty && !confirm('Bỏ chỉnh sửa chưa lưu?')) return; show(null); $('briefForm').reset(); $('groupUrls').dispatchEvent(new Event('input')); window.scrollTo({ top: 0, behavior: 'smooth' }); };
$('groupUrls').oninput = () => { const items = $('groupUrls').value.split(/[\s,;]+/).filter(Boolean); $('groupCount').textContent = `${items.length} link đã nhập · Sẽ kiểm tra và gộp link trùng khi lưu.`; };
$('editTab').onclick = () => { $('editor').hidden = false; $('captionPreview').hidden = true; $('editTab').classList.add('active'); $('previewTab').classList.remove('active'); };
$('previewTab').onclick = () => { $('editor').hidden = true; $('captionPreview').hidden = false; $('captionPreview').textContent = $('captionEditor').value; $('previewTab').classList.add('active'); $('editTab').classList.remove('active'); };
for (const id of ['captionEditor','groupEditor','intervalEditor']) $(id).oninput = () => { dirty = true; $('draftStatus').textContent = 'Có chỉnh sửa chưa lưu'; $('draftStatus').classList.remove('approved'); $('facebookActions').hidden = true; controls(); };
$('saveDraft').onclick = () => void action(async () => { accept(await api(`/api/drafts/${current.id}/save`, { caption: $('captionEditor').value, groupUrls: $('groupEditor').value, intervalMinutes: $('intervalEditor').value })); toast('Đã lưu. Hãy duyệt lại nội dung và danh sách nhóm.'); });
$('approvalCheck').onchange = controls;
$('approveBtn').onclick = () => void action(async () => { if (dirty || !$('approvalCheck').checked) throw new Error('Lưu chỉnh sửa và xác nhận đã kiểm tra trước.'); accept(await api(`/api/drafts/${current.id}/approve`, {})); toast('Đã duyệt, chưa đăng. Đăng nhập Facebook rồi bấm bắt đầu khi sẵn sàng.'); });
async function login() { await action(async () => toast((await api('/api/facebook/connect', {})).message)); }
$('connectFb').onclick = login; $('loginFb').onclick = login;
$('startQueue').onclick = () => {
  const count = current.targets.filter(t => ['pending','failed'].includes(t.status)).length;
  if (!confirm(`Cho phép đăng nguyên văn bài đã duyệt vào ${count} nhóm còn lại, lần lượt và nghỉ ${current.intervalMinutes} phút giữa hai lần gửi? Chỉ tiếp tục nếu các nhóm cho phép nội dung này.`)) return;
  void action(async () => { accept(await api(`/api/drafts/${current.id}/start`, { confirmed: true })); toast('Đã bắt đầu hàng chờ. Có thể tạm dừng tại đây.'); });
};
$('pauseQueue').onclick = () => void action(async () => { accept(await api(`/api/drafts/${current.id}/pause`, {})); toast('Đã yêu cầu tạm dừng. Một lần gửi đã bắt đầu có thể vẫn hoàn tất.'); });
async function refresh(initial = false) {
  if (busy && !initial) return;
  const state = await api('/api/state'); if (busy && !initial) return;
  drafts = state.drafts; queue = state.queue;
  if (initial) show(drafts[0] || null);
  else { if (current) { const updated = drafts.find(d => d.id === current.id); if (updated) current = updated; } renderHistory(); renderQueue(); controls(); if (current && !dirty) { $('draftStatus').textContent = labels[current.status]; $('facebookActions').hidden = current.status !== 'approved'; } }
}
try { await refresh(true); } catch(e) { toast(e.message,true); }
setInterval(() => void refresh().catch(() => { $('queueMessage').textContent = 'Mất kết nối máy chủ. Kiểm tra ứng dụng local trước khi tiếp tục.'; }), 3000);
