import http from 'node:http';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { groupUrls, revision, requireApproved, duplicateTarget, intervalMinutes } from './domain.mjs';
import { browserTool, closeBrowser } from './mcp-bridge.mjs';
import { prepareCode, publishCode } from './facebook.mjs';
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.RECRUIT_DATA_DIR || path.join(ROOT, 'data');
await mkdir(DATA, { recursive: true });
let drafts = [];
try { drafts = JSON.parse(await readFile(path.join(DATA, 'drafts.json'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
for (const d of drafts) {
  const old = !d.groupUrls;
  d.groupUrls ||= d.groupUrl ? [d.groupUrl] : [];
  d.targets ||= d.groupUrls.map(url => ({ url, status: ['submitted','uncertain','submitting'].includes(d.status) ? d.status : 'pending', attemptedAt: d.submittedAt || d.createdAt }));
  for (const t of d.targets) if (t.status === 'submitting') { t.status = 'uncertain'; t.error = 'Ứng dụng dừng khi đang gửi. Kiểm tra nhóm trước khi tiếp tục.'; }
  if (old && d.status === 'approved') { d.status = 'draft'; d.approvedRevision = null; }
  if (d.status === 'submitting') d.status = 'uncertain';
  d.intervalMinutes ||= 15;
}
let saveChain = Promise.resolve();
function persist() {
  const snapshot = JSON.stringify(drafts, null, 2);
  saveChain = saveChain.catch(() => {}).then(async () => { await writeFile(path.join(DATA, 'drafts.tmp'), snapshot); await rename(path.join(DATA, 'drafts.tmp'), path.join(DATA, 'drafts.json')); });
  return saveChain;
}
const queue = { draftId: null, running: false, inFlight: false, currentUrl: null, nextAt: null, message: 'Chưa chạy hàng chờ.' };
let timer, apiBusy = false;
const latestAttempt = () => Math.max(0, ...drafts.flatMap(d => d.targets.map(t => Date.parse(t.attemptedAt) || 0)));
function nextAllowed(d) { return latestAttempt() + d.intervalMinutes * 60000; }
function stopQueue(message) { clearTimeout(timer); queue.running = false; queue.nextAt = null; queue.message = message; }
function schedule() {
  if (!queue.running || queue.inFlight) return;
  const d = drafts.find(d => d.id === queue.draftId);
  if (!d.targets.some(t => ['pending','failed'].includes(t.status))) { stopQueue('Đã xử lý hết danh sách nhóm.'); return; }
  const due = Math.max(Date.now(), nextAllowed(d)); queue.nextAt = new Date(due).toISOString();
  queue.message = due > Date.now() + 1000 ? 'Đang nghỉ trước nhóm tiếp theo.' : 'Đang chuẩn bị nhóm tiếp theo.';
  timer = setTimeout(() => { void runNext().catch(error => stopQueue(`Đã dừng: ${error.message}`)); }, Math.max(0, due - Date.now()));
}
async function runNext() {
  if (!queue.running || queue.inFlight) return;
  queue.inFlight = true; queue.nextAt = null;
  const d = drafts.find(d => d.id === queue.draftId);
  const target = d.targets.find(t => ['pending','failed'].includes(t.status));
  let clickMayHaveHappened = false;
  try {
    requireApproved(d);
    if (d.targets.some(t => t.status === 'uncertain')) throw new Error('Có nhóm chưa rõ kết quả. Kiểm tra và xác nhận trước khi tiếp tục.');
    if (!target) return;
    if (duplicateTarget(drafts, d, target.url)) throw new Error('Nội dung đã được gửi trong 24 giờ hoặc chưa rõ kết quả ở nhóm này. Hệ thống chặn đăng trùng.');
    queue.currentUrl = target.url; queue.message = 'Đang chuyển bài vào nhóm.';
    await browserTool('browser_navigate', { url: target.url });
    await browserTool('browser_run_code', { code: prepareCode(d, target.url, d.image ? path.join(DATA, d.image) : null) });
    if (!queue.running) { queue.message = 'Đã tạm dừng; chưa gửi bài đang soạn.'; return; }
    target.status = 'submitting'; target.attemptedAt = new Date().toISOString(); target.error = null;
    await persist();
    if (!queue.running) { target.status = 'pending'; await persist(); return; }
    clickMayHaveHappened = true; queue.message = 'Đang gửi bài đã duyệt.';
    await browserTool('browser_run_code', { code: publishCode(d, target.url, Boolean(d.image)) });
    target.status = 'submitted'; target.submittedAt = new Date().toISOString();
    if (d.targets.every(t => t.status === 'submitted')) { d.status = 'submitted'; stopQueue('Đã gửi hết danh sách. Bài có thể đang chờ quản trị viên nhóm duyệt.'); }
    await persist();
  } catch (error) {
    if (target) { target.status = clickMayHaveHappened ? 'uncertain' : 'failed'; target.error = error.message; await persist(); }
    stopQueue(clickMayHaveHappened ? 'Chưa rõ kết quả gửi. Kiểm tra nhóm, không tự động thử lại.' : `Đã dừng: ${error.message}`);
  } finally { queue.inFlight = false; queue.currentUrl = null; schedule(); }
}
async function bodyOf(req) {
  let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 100000) throw new Error('Dữ liệu quá lớn.'); }
  return body ? JSON.parse(body) : {};
}
function json(res, code, value) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
const port = Number(process.env.PORT || 3000);
const server = http.createServer(async (req, res) => {
  const host = req.headers.host;
  if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(host)) return json(res, 403, { error: 'Host không hợp lệ.' });
  if (req.headers.origin && ![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(req.headers.origin)) return json(res, 403, { error: 'Nguồn yêu cầu không hợp lệ.' });
  const url = new URL(req.url, `http://${host}`);
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
  let locked = false;
  try {
    if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, { drafts, queue });
    if (req.method === 'GET' && /^\/media\/[a-f0-9-]+\.(png|svg)$/.test(url.pathname)) {
      const file = await readFile(path.join(DATA, path.basename(url.pathname)));
      res.writeHead(200, { 'Content-Type': url.pathname.endsWith('.png') ? 'image/png' : 'image/svg+xml', 'Cache-Control': 'no-cache' }); return res.end(file);
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: 'Cần gửi JSON.' });
      if (apiBusy) return json(res, 409, { error: 'Một thao tác đang chạy. Vui lòng đợi hoàn tất.' });
      apiBusy = true; locked = true;
      const body = await bodyOf(req);
      if (url.pathname === '/api/drafts') {
        const position = String(body.position || '').trim(); const caption = String(body.caption || '');
        if (!position || position.length > 180 || !caption.trim() || caption.length > 20000) throw new Error('Nhập vị trí (tối đa 180 ký tự) và nội dung (tối đa 20.000 ký tự).');
        const urls = groupUrls(body.groupUrls);
        const d = { id: randomUUID(), input: { position }, caption, image: null, mode: 'manual', groupUrls: urls, targets: urls.map(url => ({ url, status: 'pending' })), intervalMinutes: intervalMinutes(body.intervalMinutes), status: 'draft', approvedRevision: null, createdAt: new Date().toISOString() };
        drafts.unshift(d); await persist(); return json(res, 200, d);
      }
      if (url.pathname === '/api/facebook/connect') {
        if (queue.running || queue.inFlight) throw new Error('Tạm dừng hàng chờ và đợi thao tác hiện tại xong trước khi đăng nhập lại.');
        await browserTool('browser_navigate', { url: 'https://www.facebook.com/' });
        return json(res, 200, { message: 'Tự đăng nhập Facebook trong cửa sổ Edge. Sau đó quay lại web và bấm bắt đầu đăng.' });
      }
      const match = url.pathname.match(/^\/api\/drafts\/([a-f0-9-]+)\/(save|approve|start|pause|resolve)$/);
      if (!match) return json(res, 404, { error: 'Không tìm thấy chức năng. Hãy tải lại trang nếu đang mở phiên bản cũ.' });
      const d = drafts.find(d => d.id === match[1]); if (!d) return json(res, 404, { error: 'Không tìm thấy bài.' });
      const action = match[2];
      if (action === 'pause') {
        if (queue.draftId === d.id) stopQueue(queue.inFlight ? 'Đang dừng. Thao tác gửi đã bắt đầu có thể vẫn hoàn tất.' : 'Đã tạm dừng hàng chờ.');
        return json(res, 200, { draft: d, queue });
      }
      if ((queue.running || queue.inFlight) && (queue.draftId === d.id || action === 'start')) throw new Error('Hàng chờ đang hoạt động. Tạm dừng và đợi thao tác hiện tại xong.');
      if (action === 'save') {
        if (d.targets.some(t => ['submitted','submitting','uncertain'].includes(t.status))) throw new Error('Bài đã bắt đầu gửi. Tạo bài mới nếu cần thay đổi nội dung hoặc danh sách nhóm.');
        const caption = String(body.caption || ''); if (!caption.trim() || caption.length > 20000) throw new Error('Nội dung phải từ 1 đến 20.000 ký tự.');
        const urls = groupUrls(body.groupUrls); const minutes = intervalMinutes(body.intervalMinutes);
        d.caption = caption; d.groupUrls = urls; d.intervalMinutes = minutes; d.targets = urls.map(url => ({ url, status: 'pending' })); d.status = 'draft'; d.approvedRevision = null;
      }
      if (action === 'approve') {
        if (!d.groupUrls.length) throw new Error('Hãy thêm ít nhất một link nhóm trước khi duyệt.');
        if (d.status !== 'draft') throw new Error('Bài này không ở trạng thái chờ duyệt.');
        if (d.mode === 'demo') throw new Error('Đây là bản mẫu cũ. Tạo bài mới bằng nội dung bạn muốn đăng.');
        d.status = 'approved'; d.approvedRevision = revision(d); d.approvedAt = new Date().toISOString();
      }
      if (action === 'resolve') {
        const t = d.targets.find(t => t.url === body.url);
        if (!t || t.status !== 'uncertain' || !['submitted','pending'].includes(body.result)) throw new Error('Trạng thái xác nhận không hợp lệ.');
        t.status = body.result; t.error = null; t.resolvedAt = new Date().toISOString();
        if (body.result === 'submitted') t.submittedAt = t.submittedAt || t.resolvedAt;
        d.status = d.targets.every(t => t.status === 'submitted') ? 'submitted' : (d.approvedRevision === revision(d) ? 'approved' : 'draft');
      }
      if (action === 'start') {
        requireApproved(d);
        if (body.confirmed !== true) throw new Error('Cần xác nhận cho phép đăng danh sách đã duyệt.');
        if (d.mode === 'demo') throw new Error('Bản mẫu cũ không dùng để đăng.');
        if (d.targets.some(t => t.status === 'uncertain')) throw new Error('Hãy kiểm tra và xác nhận các nhóm chưa rõ kết quả trước.');
        const remaining = d.targets.filter(t => ['pending','failed'].includes(t.status));
        if (!remaining.length) throw new Error('Không còn nhóm cần gửi.');
        if (remaining.some(t => duplicateTarget(drafts, d, t.url))) throw new Error('Có nội dung trùng đã gửi trong 24 giờ hoặc chưa rõ kết quả tại nhóm nhận bài. Kiểm tra lịch sử.');
        queue.draftId = d.id; queue.running = true; schedule();
      }
      await persist(); return json(res, 200, { draft: d, queue });
    }
    if (req.method !== 'GET') return json(res, 405, { error: 'Phương thức không hỗ trợ.' });
    const staticFiles = { '/': ['posting.html','text/html; charset=utf-8'], '/app.js': ['posting.js','text/javascript; charset=utf-8'], '/style.css': ['style.css','text/css; charset=utf-8'], '/posting.css': ['posting.css','text/css; charset=utf-8'] };
    const file = staticFiles[url.pathname]; if (!file) return json(res, 404, { error: 'Không tìm thấy trang.' });
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache' }); res.end(await readFile(path.join(ROOT, 'public', file[0])));
  } catch (error) { json(res, 400, { error: error.message }); }
  finally { if (locked) apiBusy = false; }
});
server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `Cổng ${port} đang được dùng. Mở http://127.0.0.1:${port} hoặc dừng phiên cũ trước khi chạy lại.` : error.message); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => console.log(`Recruit Studio: http://127.0.0.1:${port}`));
for (const signal of ['SIGTERM','SIGINT']) process.on(signal, () => { stopQueue('Ứng dụng đã dừng.'); closeBrowser(); server.close(); process.exit(0); });
