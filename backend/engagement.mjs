import { inspectCode, resultData } from './moderation.mjs';

export const FOLLOWUP_COMMENT = 'Quan tâm đến vị trí thì ib mình nhé';

export async function engagePost(browserTool, input) {
  const url=new URL(input.postUrl);
  const group=new URL(input.groupUrl).pathname.split('/')[2];
  if(url.origin!=='https://www.facebook.com'||!new RegExp(`^/groups/${group}/posts/\\d+/$`).test(url.pathname))throw new Error('Chưa có link chính xác của bài trong nhóm.');
  await browserTool('browser_navigate',{url:'https://www.facebook.com/me'});
  const own=resultData(await browserTool('browser_run_code',{code:'async(page) => ({ url: page.url() })'}));
  await browserTool('browser_navigate',{url:input.postUrl});
  const verified=resultData(await browserTool('browser_run_code',{code:inspectCode({...input,authorUrl:own.url})}));
  if(verified.status!=='approved'||verified.postUrl!==input.postUrl)throw new Error('Chưa xác minh được đúng tác giả, nội dung, thời điểm và mã bài để tương tác.');
  return resultData(await browserTool('browser_run_code',{code:interactionCode(input)}));
}

export function interactionCode(input) {
  return `async(page) => {
    if(new URL(page.url()).pathname.replace(/\\/$/,'')!==new URL(${JSON.stringify(input.postUrl)}).pathname.replace(/\\/$/,''))throw new Error('Trang không khớp bài đã xác minh.');
    await page.evaluate(caption=>{
      const norm=s=>String(s||'').normalize('NFC').replace(/\\s+/g,' ').trim();
      const read=n=>n.nodeType===3?n.textContent:n.tagName==='BR'?' ':n.tagName==='IMG'?(n.getAttribute('alt')||''):[...n.childNodes].map(read).join(n.tagName==='DIV'||n.tagName==='P'?' ':'');
      document.querySelectorAll('[data-recruit-followup]').forEach(el=>el.removeAttribute('data-recruit-followup'));
      const matched=new Set();
      for(const el of document.querySelectorAll('[data-ad-preview="message"], [data-ad-comet-preview="message"]')){
        if(el.getClientRects().length && (norm(el.innerText)===norm(caption)||norm(read(el))===norm(caption))){const article=el.closest('[role="article"]');if(article)matched.add(article);}
      }
      if(matched.size===1)[...matched][0].setAttribute('data-recruit-followup','true');
    },${JSON.stringify(input.caption)});
    const articles=page.locator('[data-recruit-followup="true"]');
    if(await articles.count()!==1)throw new Error('Không xác định duy nhất bài để tương tác.');
    const article=articles.first();
    const unlike=article.getByRole('button',{name:/^(Unlike|Bỏ thích)$/i});
    if(!await unlike.count()){
      const like=article.getByRole('button',{name:/^(Like|Thích)$/i});
      if(await like.count()!==1)throw new Error('Không tìm thấy duy nhất nút Thích của bài.');
      if(await like.getAttribute('aria-pressed')!=='true'){
        await like.click();
        await unlike.waitFor({state:'visible',timeout:5000});
      }
    }
    const text=${JSON.stringify(FOLLOWUP_COMMENT)};
    // Existing text is enough to skip a send; never risk a duplicate comment.
    if(await article.getByText(text,{exact:true}).count())return {status:'done',like:'liked',comment:'already_present'};
    const box=article.getByRole('textbox',{name:/^(Write a comment|Viết bình luận)/i});
    if(await box.count()!==1||!await box.isEditable())throw new Error('Chưa có ô bình luận duy nhất trên đúng bài.');
    await box.fill(text);
    await box.press('Enter');
    await article.getByText(text,{exact:true}).first().waitFor({state:'visible',timeout:10000});
    return {status:'done',like:'liked',comment:'sent'};
  }`;
}
