import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMcpClient } from '../mcp-bridge.mjs';

async function fixture(mode, run) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'recruit-mcp-test-'));
  const file = path.join(folder, 'server.mjs');
  await writeFile(file, `
    import readline from 'node:readline';
    const mode = ${JSON.stringify(mode)};
    const codeTool = mode === 'legacy' ? 'browser_run_code' : 'browser_run_code_unsafe';
    const send = message => process.stdout.write(JSON.stringify(message) + '\\n');
    let waiting;
    for await (const line of readline.createInterface({input:process.stdin})) {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') send({jsonrpc:'2.0',id:msg.id,result:{serverInfo:{name:'fixture',version:'1'}}});
      if (msg.method === 'tools/list') send({jsonrpc:'2.0',id:msg.id,result:{tools:[{name:'browser_navigate'},{name:codeTool}]}});
      if (msg.method === 'tools/call') {
        if (mode === 'hang') continue;
        if (mode === 'exit') { console.error('fixture startup failure'); process.exit(2); }
        waiting = msg;
        send({jsonrpc:'2.0',id:0,method:'roots/list'});
      }
      if (!msg.method && msg.id === 0 && waiting) {
        const valid = waiting.params.name === codeTool && msg.result.roots[0].uri.startsWith('file:');
        send({jsonrpc:'2.0',id:waiting.id,result:{isError:!valid,content:[{type:'text',text:valid?codeTool:'Incorrect tool or roots response'}]}});
        waiting = undefined;
      }
    }
  `);
  const client = createMcpClient({ cliPath: file, headless: true, isolated: true, timeoutMs: mode === 'hang' ? 1000 : 5000 });
  try { await run(client); }
  finally {
    client.closeBrowser();
    if (path.dirname(path.resolve(folder)) !== path.resolve(os.tmpdir()) || !path.basename(folder).startsWith('recruit-mcp-test-')) throw new Error('Invalid cleanup path');
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

for (const mode of ['legacy', 'current']) test(`Resolves ${mode} code tool and answers server roots request with id zero`, async () => {
  await fixture(mode, async client => {
    const expected = mode === 'legacy' ? 'browser_run_code' : 'browser_run_code_unsafe';
    const result = await client.browserTool('browser_run_code', { code: 'fixed app code' });
    assert.equal(result.content[0].text, expected);
    assert.equal((await client.info()).codeTool, expected);
    await assert.rejects(client.browserTool('not_installed', {}), /không cung cấp/);
  });
});

test('Timeout closes connection and never replays an operation', async () => {
  await fixture('hang', async client => {
    await client.info();
    await assert.rejects(client.browserTool('browser_run_code', { code:'fixed' }), /hết thời gian chờ/);
    // Reconnect is explicit on the next request; the timed-out operation is not retried.
    assert.equal((await client.info()).server.name, 'fixture');
  });
});

test('Subprocess exit returns a useful error instead of hanging', async () => {
  await fixture('exit', async client => {
    await assert.rejects(client.browserTool('browser_run_code', { code:'fixed' }), /Playwright MCP đã dừng.*fixture startup failure/s);
  });
});
