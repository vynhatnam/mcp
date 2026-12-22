import readline from 'node:readline';
import { createMcpClient } from './mcp-bridge.mjs';
import { groupNameCode, prepareCode, publishCode } from './facebook.mjs';
import { resultData } from './moderation.mjs';
import { checkApproval } from './check-approval.mjs';
import { engagePost } from './engagement.mjs';
import { resolvePostLink } from './post-link.mjs';
import { randomUUID } from 'node:crypto';
let openedPostContext=null;
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const worker = Number(process.argv.find(arg => arg.startsWith('--worker='))?.split('=')[1] ?? 1);
const { browserTool, closeBrowser } = createMcpClient({
  worker, headless: process.argv.includes('--headless'), isolated: process.argv.includes('--isolated'),
});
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
      data = resultData(await browserTool('browser_run_code', { code: groupNameCode(request.url) }));
    }
    else if (request.action === 'prepare') {
      await browserTool('browser_navigate', { url: request.url });
      await browserTool('browser_run_code', { code: prepareCode(request.post, request.url, request.imagePath || null) });
    } else if (request.action === 'publish') {
      await browserTool('browser_run_code', { code: publishCode(request.post, request.url, Boolean(request.post.image)) });
    }
    else if (request.action === 'checkApproval') {
      data=await checkApproval(browserTool,{automatic:request.automatic,caption:request.caption,groupUrl:request.url,attemptedAt:request.attemptedAt,submittedAt:request.submittedAt,postUrl:request.postUrl});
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
