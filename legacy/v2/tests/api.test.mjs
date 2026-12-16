import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
test('Manual content, multi-group approval, queue pause, deduplication and restart recovery', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'recruit-api-'));
  const seed = [{ id: 'seed', caption: 'Previously sent', mode: 'manual', input: { position: 'Previous' }, groupUrls: ['https://www.facebook.com/groups/previous/'], status: 'submitted', createdAt: new Date().toISOString(), targets: [{ url: 'https://www.facebook.com/groups/previous/', status: 'submitted', attemptedAt: new Date().toISOString() }] }];
  await writeFile(path.join(dir, 'drafts.json'), JSON.stringify(seed));
  let child;
  async function start() {
    child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('../', import.meta.url), env: { ...process.env, PORT: '3138', RECRUIT_DATA_DIR: dir }, stdio: ['ignore','pipe','pipe'] });
    await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('Server startup timeout')), 10000); child.stdout.once('data', () => { clearTimeout(timer); resolve(); }); child.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited ${code}`)); }); });
  }
  async function stop() { const ended = once(child, 'exit'); child.kill(); await ended; }
  const base = 'http://127.0.0.1:3138';
  async function call(route, data) { const response = await fetch(base + route, data === undefined ? {} : { method: 'POST', headers: { 'Content-Type':'application/json' }, body: JSON.stringify(data) }); return { code: response.status, data: await response.json() }; }
  try {
    await start();
    assert.equal((await fetch(base)).status, 200); assert.equal((await fetch(base + '/app.js')).status, 200);
    const caption = '  Tuyển kỹ thuật viên\nLương theo thỏa thuận.\nLiên hệ: test@example.com  ';
    const created = await call('/api/drafts', { position: 'Kỹ thuật viên', caption, groupUrls: 'https://facebook.com/groups/1/\nhttps://m.facebook.com/groups/2/\nhttps://www.facebook.com/groups/1/?ref=share', intervalMinutes: 5 });
    assert.equal(created.code, 200); const d = created.data; assert.equal(d.caption, caption); assert.equal(d.image, null); assert.equal(d.targets.length, 2);
    const route = `/api/drafts/${d.id}`;
    assert.equal((await call(route+'/start', { confirmed: true })).code, 400);
    assert.equal((await call(route+'/approve', {})).data.draft.status, 'approved');
    assert.equal((await call(route+'/start', {})).code, 400);
    const started = await call(route+'/start', { confirmed: true });
    assert.equal(started.data.queue.running, true); assert.ok(Date.parse(started.data.queue.nextAt) > Date.now());
    assert.equal((await call(route+'/save', { caption, groupUrls: d.groupUrls, intervalMinutes: 5 })).code, 400);
    assert.equal((await call(route+'/pause', {})).data.queue.running, false);
    assert.equal((await call(route+'/save', { caption: 'Đã sửa', groupUrls: d.groupUrls, intervalMinutes: 5 })).data.draft.status, 'draft');
    assert.equal((await call(route+'/start', { confirmed: true })).code, 400);
    const duplicate = await call('/api/drafts', { position: 'Trùng', caption: 'Previously sent', groupUrls: seed[0].groupUrls, intervalMinutes: 5 });
    await call(`/api/drafts/${duplicate.data.id}/approve`, {});
    assert.equal((await call(`/api/drafts/${duplicate.data.id}/start`, { confirmed: true })).code, 400);
    assert.equal((await call('/api/drafts', { position: 'Invalid', caption, groupUrls: 'https://evil.example', intervalMinutes: 5 })).code, 400);
    assert.equal((await fetch(base+'/api/state', { headers: { Origin:'https://evil.example' } })).status, 403);
    await stop();
    const interrupted = { ...d, status: 'approved', targets: d.targets.map((t,i) => ({ ...t, status: i ? 'pending' : 'submitting' })) };
    await writeFile(path.join(dir,'drafts.json'), JSON.stringify([interrupted]));
    await start(); const recovered = (await call('/api/state')).data;
    assert.equal(recovered.queue.running, false); assert.equal(recovered.drafts[0].targets[0].status, 'uncertain');
    assert.equal((await call(route+'/start', { confirmed:true })).code, 400);
  } finally { if (child?.exitCode === null) await stop(); await rm(dir, { recursive:true, force:true }); }
});
