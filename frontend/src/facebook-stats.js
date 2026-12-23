import { dateLabel } from './calendar.js';

export const facebookStates = {
  all: 'Tất cả',
  approved: 'Đã đăng thành công',
  awaiting: 'Đang chờ nhóm duyệt',
  rejected: 'Bị nhóm từ chối',
  removed: 'Đã gỡ',
  unverified: 'Đã gửi · Chưa xác minh duyệt',
  uncertain: 'Chưa rõ kết quả gửi',
  failed: 'Gửi lỗi',
  submitting: 'Đang gửi',
  pending: 'Chưa gửi',
};

export function facebookState(target) {
  if (['submitted','uncertain'].includes(target.status) && ['rejected','removed'].includes(target.facebookApproval)) return target.facebookApproval;
  if (target.status !== 'submitted') return ['uncertain','failed','submitting'].includes(target.status) ? target.status : 'pending';
  if (target.facebookApproval === 'approved') return 'approved';
  // 'pending' is also used provisionally after sending. Only an observation proves it is pending moderation.
  if (target.facebookApproval === 'pending' && target.approvalCheckStatus === 'pending') return 'awaiting';
  return 'unverified';
}

export function facebookRows(posts) {
  return posts.flatMap(post => post.targets.map(target => ({ post, target, state: facebookState(target) })));
}

let selected = 'all';
const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export function reviewProgress(target) {
  if (target.reviewAbandonedAt) return '';
  if (target.engagementStatus==='done') return 'Đã hoàn tất · Dừng quét';
  const count=target.automaticChecks||0;
  if (target.nextReviewAt) return `Đã quét ${count}/3 · Lần tiếp theo từ ${dateLabel(target.nextReviewAt)}`;
  return count>=3 ? 'Đã dừng quét tự động sau 3 lần.' : '';
}

export function renderFacebookStats(container, posts, groupName, rejectedGroups=[]) {
  const rows = facebookRows(posts);
  const history = new Set(rejectedGroups);
  for (const {target,state} of rows) if (state==='rejected'||target.everRejected) history.add(target.url);
  const count = state => state === 'all' ? rows.length : rows.filter(row => row.state === state).length;
  container.innerHTML = `<section class="content-card facebook-stats"><div class="card-title"><div><h2>Trạng thái bài trong nhóm Facebook</h2><p>Mỗi lượt bài–nhóm được tính riêng. Một bài đăng vào 3 nhóm tương ứng 3 trạng thái.</p></div><span class="mini-tag">${rows.length} lượt bài–nhóm</span></div><div class="facebook-state-cards">${Object.entries(facebookStates).filter(([key])=>key!=='all').map(([key,label])=>`<button class="facebook-state-card ${key} ${selected===key?'selected':''}" data-facebook-state="${key}" aria-pressed="${selected===key}"><span>${label}</span><strong>${count(key)}</strong></button>`).join('')}</div><div class="facebook-state-toolbar"><button class="filter ${selected==='all'?'selected':''}" data-facebook-state="all">Tất cả <span>${rows.length}</span></button><span id="facebookStateSummary"></span></div><div id="facebookStateRows"></div><div class="notice facebook-state-note">“Đã được nhóm duyệt” dựa trên bằng chứng MCP hoặc xác nhận của bạn. “Đang chờ nhóm duyệt” chỉ tính khi MCP đọc được trạng thái chờ; gửi thành công nhưng chưa kiểm chứng sẽ nằm ở “Chưa xác minh duyệt”. Sau 3 lần quét, bài vẫn chờ hoặc bị từ chối sẽ ngừng được theo dõi và không còn khóa nhóm.</div></section>`;
  if(history.size){
    container.querySelector('.facebook-state-toolbar').insertAdjacentHTML('afterend',
      `<div class="rejection-key"><b class="rejection-star">*</b> ${history.size} nhóm từng từ chối bài · Dấu này được giữ khi trạng thái thay đổi.</div>`);
  }
  const shown = rows.filter(row => selected==='all'||row.state===selected);
  container.querySelector('#facebookStateSummary').textContent = `${facebookStates[selected]} · ${shown.length} lượt`;
  container.querySelector('#facebookStateRows').innerHTML = shown.length ? `<div class="facebook-state-scroll"><table class="facebook-state-table"><thead><tr><th>Bài viết</th><th>Nhóm nhận bài</th><th>Trạng thái Facebook</th><th>Kiểm tra gần nhất</th><th></th></tr></thead><tbody>${shown.map(({post,target,state})=>`<tr><td><strong>${esc(post.input.position)}</strong><small>Gửi: ${dateLabel(target.submittedAt||target.attemptedAt)}</small></td><td><a href="${esc(target.url)}" target="_blank" rel="noopener noreferrer">${esc(groupName(target.url))} ↗</a></td><td><span class="badge facebook-badge ${state}">${esc(facebookStates[state])}</span>${state==='approved'?`<small>${target.facebookApprovalSource==='mcp_observation'?'MCP xác minh':'Bạn xác nhận'} · ${dateLabel(target.facebookApprovedAt)}</small>`:''}${target.approvalCheckNote?`<small>${esc(target.approvalCheckNote)}</small>`:target.error?`<small>${esc(target.error)}</small>`:''}</td><td>${dateLabel(target.approvalCheckedAt)}</td><td><button class="btn small outline" data-detail="${esc(post.id)}">Xem bài ↗</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="facebook-state-empty">Không có lượt bài–nhóm ở trạng thái này.</div>';
  container.querySelectorAll('[data-facebook-state]').forEach(button=>button.onclick=()=>{selected=button.dataset.facebookState;renderFacebookStats(container,posts,groupName,history);});
  container.querySelectorAll('.facebook-state-table tbody tr').forEach((row,index)=>{
    const {target}=shown[index];
    if(target.skipped)row.querySelector('.facebook-badge').textContent='Gửi lỗi · Đã bỏ qua';
    if(history.has(target.url))row.cells[1].insertAdjacentHTML('afterbegin','<b class="rejection-star" title="Nhóm từng từ chối bài" aria-label="Nhóm từng từ chối bài">*</b> ');
    const progress=reviewProgress(target);
    if(progress)row.cells[3].insertAdjacentHTML('beforeend',`<small>${esc(progress)}</small>`);
    row.querySelector('[data-detail]').dataset.groupUrl=target.url;
    const note=target.engagementNote;
    if(note)row.cells[2].insertAdjacentHTML('beforeend',`<small>Thích & bình luận: ${esc(note)}</small>`);
  });
}
