import readline from 'node:readline';
import { createMcpClient } from './mcp-bridge.mjs';
import { prepareCode, publishCode } from './facebook.mjs';
import { resultData } from './moderation.mjs';
import { checkApproval } from './check-approval.mjs';
import { engagePost } from './engagement.mjs';
import { resolvePostLink } from './post-link.mjs';
import { randomUUID } from 'node:crypto';
let openedPostContext=null;
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const { browserTool, closeBrowser } = createMcpClient({ headless: process.argv.includes('--headless'), isolated: process.argv.includes('--isolated') });
for (const signal of ['SIGTERM','SIGINT']) process.on(signal, () => { closeBrowser(); process.exit(0); });
for await (const line of input) {
  let request;
  try {
    request = JSON.parse(line);
    if(request.action!=='engagePost')openedPostContext=null;
    let data;
    if (request.action === 'diagnostic') {
      await browserTool('browser_navigate', { url: 'about:blank' });
      const result = await browserTool('browser_run_code', { code: `async(page) => {
        await page.setContent('<title>Recruit Studio local check</title><input aria-label="Test">');
        await page.getByRole('textbox', { name: 'Test' }).fill('MCP OK');
        return { value: await page.getByRole('textbox', { name: 'Test' }).inputValue() };
      }` });
      if (!result.content?.some(part => part.type === 'text' && part.text.includes('MCP OK'))) throw new Error('Kiểm tra ô nhập local chưa thành công.');
      await browserTool('browser_close', {});
      data = { connected: true, inputValue: 'MCP OK' };
    }
    else if (request.action === 'connect') await browserTool('browser_navigate', { url: 'https://www.facebook.com/' });
    else if (request.action === 'lookupGroup') {
      await browserTool('browser_navigate', { url: request.url });
      const result = await browserTool('browser_run_code', { code: `async(page) => {
        if (new URL(page.url()).pathname.replace(/\\/$/, '') !== new URL(${JSON.stringify(request.url)}).pathname.replace(/\\/$/, '')) throw new Error('Hãy đăng nhập Facebook rồi thử lấy tên lại.');
        for (const heading of await page.getByRole('heading', { level: 1 }).all()) {
          if (await heading.isVisible()) { const name = (await heading.innerText()).trim(); if (name && name !== 'Facebook') return { name }; }
        }
        throw new Error('Chưa đọc được tên nhóm. Hãy nhập tên thủ công.');
      }` });
      for (const part of result.content || []) if (part.type === 'text') {
        const match = part.text.match(/### Result\s+([\s\S]*?)(?:\n###|$)/);
        if (match) { try { data = JSON.parse(match[1]); } catch {} }
      }
      if (!data?.name) throw new Error('Chưa đọc được tên nhóm. Hãy nhập tên thủ công.');
    }
    else if (request.action === 'prepare') {
      await browserTool('browser_navigate', { url: request.url });
      await browserTool('browser_run_code', { code: prepareCode(request.post, request.url, request.imagePath || null) });
    } else if (request.action === 'publish') {
      await browserTool('browser_run_code', { code: publishCode(request.post, request.url, Boolean(request.post.image)) });
      // Capture a link only if a unique, fully matching article is identifiable.
      // Failure to inspect after a successful send must never cause a second send.
      try {
        data = await checkApproval(browserTool,{caption:request.post.caption,groupUrl:request.url,attemptedAt:request.post.targets.find(t=>t.url===request.url)?.attemptedAt});
      } catch { data={status:'unknown',reason:'Đã gửi nhưng chưa đọc được link/trạng thái bài. Nhóm vẫn khóa.'}; }
    }
    else if (request.action === 'checkApproval') {
      data=await checkApproval(browserTool,{caption:request.caption,groupUrl:request.url,attemptedAt:request.attemptedAt,submittedAt:request.submittedAt,postUrl:request.postUrl});
    }
    else if (request.action === 'resolvePostLink') {
      data=await resolvePostLink(browserTool,request);
      if(data.status==='opened'){
        openedPostContext={token:randomUUID(),groupUrl:request.groupUrl,caption:request.caption,url:data.openedUrl,binding:data.binding};
        data.openedPostToken=openedPostContext.token;
      }
    }
    else if (request.action === 'engagePost') {
      const context=openedPostContext;openedPostContext=null;
      const useOpenedPost=Boolean(request.openedPostToken&&context?.token===request.openedPostToken&&context.groupUrl===request.groupUrl&&(context.binding==='first_posted'||context.caption===request.caption));
      if(request.openedPostToken&&!useOpenedPost)data={status:'blocked',reason:'Hộp bài đã thay đổi. Chờ mở lại đúng bài ở lượt quét tiếp theo.'};
      else data=await engagePost(browserTool,{...request,useOpenedPost,openedUrl:useOpenedPost?context.url:null,useFirstPostedDialog:useOpenedPost&&context.binding==='first_posted'});
    }
    else throw new Error('Unknown browser action');
    process.stdout.write(JSON.stringify({ id: request.id, ok: true, data }) + '\n');
  } catch(error) { process.stdout.write(JSON.stringify({ id: request?.id, error: error.message }) + '\n'); }
}
closeBrowser();
