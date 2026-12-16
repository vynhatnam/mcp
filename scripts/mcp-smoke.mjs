import assert from 'node:assert/strict';
import { createMcpClient } from '../backend/mcp-bridge.mjs';

// Uses a fresh in-memory profile; never opens Facebook or the user's saved session.
const client = createMcpClient({ headless: true, isolated: true, timeoutMs: 45000 });
try {
  const info = await client.info();
  assert.ok(info.tools.includes(info.codeTool));
  console.log(`MCP connected: ${info.tools.length} tools; code tool: ${info.codeTool}`);
  await client.browserTool('browser_navigate', { url: 'about:blank' });
  const result = await client.browserTool('browser_run_code', { code: `async(page) => {
    await page.setContent('<title>Recruit Studio MCP check</title><input aria-label="Test">');
    await page.getByRole('textbox', { name: 'Test' }).fill('MCP OK');
    const value = await page.getByRole('textbox', { name: 'Test' }).inputValue();
    if (value !== 'MCP OK') throw new Error('Local input did not update');
    return { title: await page.title(), value };
  }` });
  assert.ok(result.content.some(item => item.type === 'text' && item.text.includes('MCP OK')));
  await client.browserTool('browser_close', {});
  console.log('PASS: real MCP opened isolated Edge and filled a local test input. No Facebook requests or posts.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally { client.closeBrowser(); }
