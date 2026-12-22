import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function createMcpClient({ worker = 1, headless = false, isolated = false, timeoutMs = 60000, cliPath = path.join(root, 'node_modules/@playwright/mcp/cli.js') } = {}) {
  if (![1, 2, 3].includes(worker)) throw new Error('Invalid MCP worker');
  const profile = worker === 1 ? 'browser' : `browser-${worker}`;
  let connection, ready, information;

  function shutdown(conn, error) {
    if (!conn || conn.closed) return;
    conn.closed = true;
    for (const p of conn.pending.values()) { clearTimeout(p.timer); p.reject(error); }
    conn.pending.clear();
    conn.child.kill();
    if (connection === conn) { connection = undefined; ready = undefined; information = undefined; }
  }

  function send(conn, message) {
    if (conn.closed || !conn.child.stdin.writable) throw new Error('Kết nối Playwright MCP đã đóng. Hãy kết nối lại.');
    conn.child.stdin.write(JSON.stringify(message) + '\n');
  }

  function rpc(conn, method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++conn.counter;
      const timer = setTimeout(() => shutdown(conn, new Error(`Playwright MCP hết thời gian chờ (${method}). Kết nối đã đóng để tránh lệnh cũ tiếp tục chạy.${conn.diagnostic ? ` Chi tiết: ${conn.diagnostic}` : ''}`)), timeoutMs);
      conn.pending.set(id, { resolve, reject, timer });
      try { send(conn, { jsonrpc: '2.0', id, method, params }); }
      catch (error) { clearTimeout(timer); conn.pending.delete(id); reject(error); shutdown(conn, error); }
    });
  }

  async function start() {
    if (ready) return ready;
    ready = (async () => {
      const args = [cliPath, '--browser', 'msedge', '--timeout-action', '10000', '--timeout-navigation', '30000'];
      if (headless) args.push('--headless');
      if (isolated) args.push('--isolated');
      else args.push('--user-data-dir', path.join(root, 'data', profile), '--output-dir', path.join(root, 'data'));
      const child = spawn(process.execPath, args, { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const conn = { child, pending: new Map(), counter: 0, buffer: '', diagnostic: '', closed: false, tools: new Set() };
      connection = conn;
      child.stdout.on('data', chunk => {
        conn.buffer += chunk;
        let index;
        while ((index = conn.buffer.indexOf('\n')) >= 0) {
          const line = conn.buffer.slice(0, index); conn.buffer = conn.buffer.slice(index + 1);
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.method && msg.id !== undefined) {
            try {
              if (msg.method === 'roots/list') send(conn, { jsonrpc: '2.0', id: msg.id, result: { roots: [{ uri: pathToFileURL(root + path.sep).href, name: 'Recruit Studio' }] } });
              else if (msg.method === 'ping') send(conn, { jsonrpc: '2.0', id: msg.id, result: {} });
              else send(conn, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Unsupported client request' } });
            } catch (error) { shutdown(conn, error); }
            continue;
          }
          const p = conn.pending.get(msg.id);
          if (p && !msg.method) {
            clearTimeout(p.timer); conn.pending.delete(msg.id);
            msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
          }
        }
      });
      child.stderr.on('data', chunk => { conn.diagnostic = (conn.diagnostic + chunk.toString()).slice(-1800).trim(); });
      child.stdin.on('error', error => shutdown(conn, new Error(`Không gửi được lệnh đến Playwright MCP: ${error.message}`)));
      child.on('error', error => shutdown(conn, new Error(`Không khởi động được Playwright MCP: ${error.message}`)));
      child.on('exit', () => shutdown(conn, new Error(`Playwright MCP đã dừng.${conn.diagnostic ? ` ${conn.diagnostic}` : ''}`)));
      const initialized = await rpc(conn, 'initialize', { protocolVersion: '2024-11-05', capabilities: { roots: { listChanged: false } }, clientInfo: { name: 'recruit-studio', version: '3.0.0' } });
      send(conn, { jsonrpc: '2.0', method: 'notifications/initialized' });
      const list = await rpc(conn, 'tools/list');
      conn.tools = new Set((list.tools || []).map(tool => tool.name));
      if (!conn.tools.has('browser_navigate') || (!conn.tools.has('browser_run_code') && !conn.tools.has('browser_run_code_unsafe'))) {
        const error = new Error('Bản Playwright MCP này thiếu công cụ ứng dụng cần. Hãy kiểm tra phiên bản đã cài.');
        shutdown(conn, error); throw error;
      }
      information = { server: initialized.serverInfo, tools: [...conn.tools], codeTool: conn.tools.has('browser_run_code') ? 'browser_run_code' : 'browser_run_code_unsafe' };
      return conn;
    })();
    try { return await ready; } catch (error) { ready = undefined; throw error; }
  }

  async function browserTool(name, args) {
    const conn = await start();
    // App-owned code is fixed in browser_worker/facebook.mjs. No code is accepted from the web UI.
    const actual = name === 'browser_run_code' ? information.codeTool : name;
    if (!conn.tools.has(actual)) throw new Error(`Playwright MCP không cung cấp công cụ ${actual}.`);
    const result = await rpc(conn, 'tools/call', { name: actual, arguments: args });
    if (result?.isError) throw new Error(result.content?.filter(x => x.type === 'text').map(x => x.text).join('\n') || 'Không thao tác được trên trình duyệt.');
    if (!result) throw new Error('Playwright MCP trả về phản hồi không hợp lệ.');
    return result;
  }

  return {
    browserTool,
    async info() { await start(); return { ...information, tools: [...information.tools] }; },
    closeBrowser() { shutdown(connection, new Error('Đã đóng kết nối trình duyệt.')); },
  };
}

const client = createMcpClient();
export const browserTool = client.browserTool;
export const closeBrowser = client.closeBrowser;
