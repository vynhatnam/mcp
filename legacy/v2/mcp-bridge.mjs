import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(fileURLToPath(import.meta.url));
let processRef, ready, counter = 0;
const pending = new Map();
function send(message) { processRef.stdin.write(JSON.stringify(message) + '\n'); }
function rpc(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++counter;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Playwright phản hồi quá lâu. Kiểm tra cửa sổ trình duyệt.')); }, 120000);
    pending.set(id, { resolve, reject, timer });
    send({ jsonrpc: '2.0', id, method, params });
  });
}
async function start() {
  if (ready) return ready;
  ready = (async () => {
    processRef = spawn(process.execPath, [path.join(root, 'node_modules/@playwright/mcp/cli.js'), '--browser', 'msedge', '--user-data-dir', path.join(root, 'data/browser'), '--output-dir', path.join(root, 'data'), '--timeout-action', '10000'], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '';
    processRef.stdout.on('data', chunk => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        try {
          const msg = JSON.parse(line);
          if (msg.method && msg.id) send({ jsonrpc: '2.0', id: msg.id, result: msg.method === 'roots/list' ? { roots: [{ uri: new URL('./', import.meta.url).href, name: 'Recruit Studio' }] } : {} });
          const p = pending.get(msg.id);
          if (p && !msg.method) { clearTimeout(p.timer); pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); }
        } catch { /* Ignore non-protocol diagnostics. */ }
      }
    });
    processRef.stderr.on('data', () => {});
    const close = () => {
      ready = undefined;
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('Playwright MCP đã dừng. Kiểm tra cài đặt hoặc mở lại kết nối.')); }
      pending.clear();
    };
    processRef.on('error', close); processRef.on('exit', close);
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: { roots: { listChanged: false } }, clientInfo: { name: 'recruit-studio', version: '1.0.0' } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  })();
  try { await ready; } catch (e) { ready = undefined; throw e; }
}
export async function browserTool(name, args) {
  await start();
  const result = await rpc('tools/call', { name, arguments: args });
  if (result.isError) throw new Error(result.content?.filter(x => x.type === 'text').map(x => x.text).join('\n') || 'Không thao tác được trên Facebook.');
  return result;
}
export function closeBrowser() { processRef?.kill(); }
