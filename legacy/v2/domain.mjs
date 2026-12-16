import { createHash } from 'node:crypto';

export function groupUrl(value) {
  const url = new URL(value);
  if (!['https:'].includes(url.protocol) || !['facebook.com', 'www.facebook.com', 'm.facebook.com'].includes(url.hostname)) throw new Error('Hãy nhập link nhóm Facebook hợp lệ.');
  const match = url.pathname.match(/^\/groups\/([a-zA-Z0-9._-]+)\/?$/);
  if (!match || ['feed', 'discover', 'joins'].includes(match[1])) throw new Error('Link phải có dạng https://www.facebook.com/groups/ten-nhom');
  return `https://www.facebook.com/groups/${match[1]}/`;
}
export function revision(draft) {
  return createHash('sha256').update(JSON.stringify([draft.caption, draft.image || null, draft.groupUrls || (draft.groupUrl ? [draft.groupUrl] : [])])).digest('hex');
}
export function requireApproved(draft) {
  if (draft.status !== 'approved' || draft.approvedRevision !== revision(draft)) throw new Error('Bài hiện tại chưa được duyệt. Hãy lưu và duyệt lại trước khi đăng.');
}
export function groupUrls(value) {
  const entries = Array.isArray(value) ? value : String(value || '').split(/[\s,;]+/);
  const urls = [...new Set(entries.map(x => String(x).trim()).filter(Boolean).map(groupUrl))];
  if (urls.length > 100) throw new Error('Mỗi danh sách hỗ trợ tối đa 100 nhóm.');
  return urls;
}
export function contentKey(caption, image = null) {
  return createHash('sha256').update(JSON.stringify([caption.normalize('NFC').replace(/\s+/g, ' ').trim(), image || null])).digest('hex');
}
export function duplicateTarget(drafts, draft, url, now = Date.now()) {
  const key = contentKey(draft.caption, draft.image);
  return drafts.some(d => contentKey(d.caption, d.image) === key && (d.targets || []).some(t => t.url === url && (
    t.status === 'uncertain' || t.status === 'submitting' || (t.status === 'submitted' && now - Date.parse(t.attemptedAt || t.submittedAt || d.createdAt) < 86400000)
  )));
}
export function intervalMinutes(value = 15) {
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440) throw new Error('Khoảng nghỉ phải từ 5 đến 1440 phút. Khoảng nghỉ không bảo đảm tránh bộ lọc spam.');
  return minutes;
}
export function normalizeInput(body) {
  const fields = ['position', 'company', 'location', 'salary', 'contact', 'details', 'style'];
  const input = Object.fromEntries(fields.map(key => [key, String(body[key] || '').trim().slice(0, 6000)]));
  if (!input.position || !input.details) throw new Error('Vui lòng nhập vị trí và thông tin tuyển dụng.');
  return input;
}
export function demoCaption(i) {
  return [`📣 TUYỂN DỤNG ${i.position.toLocaleUpperCase('vi-VN')}`, i.company && `🏢 ${i.company}`, i.location && `📍 Địa điểm: ${i.location}`, i.salary && `💰 Thu nhập: ${i.salary}`, '', i.details, '', i.contact && `📩 Ứng tuyển: ${i.contact}`, '#TuyenDung #ViecLam'].filter(x => x !== false && x !== undefined).join('\n');
}
