import { resultData } from './moderation.mjs';

export const FOLLOWUP_COMMENT = 'Quan tâm đến vị trí thì ib mình nhé';

export async function engagePost(browserTool, input) {
  if(input.verifiedPosted!==true)throw new Error('Cần kết quả quét Đã đăng trước khi tương tác.');
  const groupUrl=new URL(input.groupUrl);
  const group=groupUrl.pathname.match(/^\/groups\/([A-Za-z0-9._-]+)\/$/)?.[1];
  if(groupUrl.origin!=='https://www.facebook.com'||!group)throw new Error('Link nhóm không hợp lệ.');
  if(!input.postUrl&&!input.useOpenedPost)return {status:'blocked',reason:'Chưa có link hoặc hộp bài viết được mở qua Xem trong nhóm.'};
  if(input.postUrl){
    const url=new URL(input.postUrl);
    if(url.origin!=='https://www.facebook.com'||!new RegExp(`^/groups/${group}/posts/\\d+/$`).test(url.pathname))throw new Error('Link bài không thuộc đúng nhóm.');
  }
  const destination=input.postUrl;
  if(!input.useOpenedPost)await browserTool('browser_navigate',{url:destination});
  if(input.useOpenedPost&&input.useFirstPostedDialog){
    return resultData(await browserTool('browser_run_code',{code:interactionCode(input)}));
  }
  await browserTool('browser_run_code',{code:`async(page) => {
    const scope=${input.useOpenedPost?"page.locator('[data-recruit-opened-post=\"true\"]')":"page.getByRole('main')"};
    const buttons=scope.getByRole('button',{name:/^(See more|Xem thêm)$/i});
    for(let i=0;i<12 && await buttons.count();i++){
      if(!await buttons.first().isVisible())break;
      try{await buttons.first().click({timeout:2000});}catch{break;}
    }
    return 'Expanded post content';
  }`});
  return resultData(await browserTool('browser_run_code',{code:interactionCode(input)}));
}

export function interactionCode(input) {
  return `async(page) => {
    const expected=${JSON.stringify(input.useOpenedPost?input.openedUrl:input.postUrl||new URL('my_posted_content/',input.groupUrl).href)};
    if(new URL(page.url()).origin!=='https://www.facebook.com'||new URL(page.url()).pathname.replace(/\\/$/,'')!==new URL(expected).pathname.replace(/\\/$/,''))return {status:'blocked',reason:'Trang không khớp bài/mục Đã đăng vừa xác minh.'};
    await page.evaluate(({caption,opened,firstPosted})=>{
      const norm=s=>String(s||'').normalize('NFC').replace(/\\s+/g,' ').trim();
      const read=n=>{if(n.nodeType===3)return n.textContent;if(n.tagName==='BUTTON'||n.getAttribute?.('role')==='button')return '';if(n.tagName==='IMG')return n.getAttribute('alt')||'';if(!n.childNodes)return n.innerText||'';const text=[...n.childNodes].map(read).join('');return /^(DIV|P|BR|LI)$/.test(n.tagName)?' '+text+' ':text;};
      document.querySelectorAll('[data-recruit-followup]').forEach(el=>el.removeAttribute('data-recruit-followup'));
      document.querySelectorAll('[data-recruit-comment-dialog]').forEach(el=>el.removeAttribute('data-recruit-comment-dialog'));
      const scopes=document.querySelectorAll('[data-recruit-opened-post="true"]');
      if(opened&&scopes.length!==1)return;
      if(opened&&firstPosted){
        const dialog=scopes[0];
        if(!dialog.getClientRects().length)return;
        dialog.setAttribute('data-recruit-comment-dialog','true');
        const post=[...dialog.querySelectorAll('[role="article"]')].find(article=>
          article.getClientRects().length &&
          [...article.querySelectorAll('button,[role="button"]')].some(button=>
            /^(Like|Thích|Unlike|Bỏ thích|Remove Like|Gỡ cảm xúc Thích)$/i.test(norm(button.getAttribute('aria-label')||button.innerText))));
        (post||dialog).setAttribute('data-recruit-followup','true');
        return;
      }
      const dialogs=[...document.querySelectorAll('[role="dialog"]')].filter(d=>d.getClientRects().length&&[...d.querySelectorAll('[data-ad-preview="message"],[data-ad-comet-preview="message"],[dir="auto"]')].some(e=>norm(read(e))===norm(caption)));
      if(!opened&&dialogs.length>1)return;
      const scope=opened?scopes[0]:dialogs[0]||document;
      if(scope!==document)scope.setAttribute('data-recruit-comment-dialog','true');
      const matched=new Set();
      for(const el of scope.querySelectorAll('[data-ad-preview="message"], [data-ad-comet-preview="message"], [dir="auto"]')){
        if(el.getClientRects().length && (norm(el.innerText)===norm(caption)||norm(read(el))===norm(caption))){
          let article=el.closest('[role="article"]');
          if(scope!==document&&article&&!scope.contains(article))article=null;
          if(!article){
            for(let parent=el.parentElement;parent && parent.getAttribute('role')!=='main';parent=parent.parentElement){
              if(scope!==document&&!scope.contains(parent))break;
              if(parent.querySelector('h2,h3,[role="heading"]')&&[...parent.querySelectorAll('button,[role="button"]')].some(b=>/^(Like|Thích|Unlike|Bỏ thích)$/i.test(norm(b.getAttribute('aria-label')||b.innerText)))){article=parent;break;}
            }
          }
          if(article)matched.add(article);
        }
      }
      if(matched.size===1)[...matched][0].setAttribute('data-recruit-followup','true');
    },${JSON.stringify({caption:input.caption,opened:Boolean(input.useOpenedPost),firstPosted:Boolean(input.useFirstPostedDialog)})});
    const articles=page.locator('[data-recruit-followup="true"]');
    if(await articles.count()!==1)return {status:'blocked',reason:'Chưa tìm thấy duy nhất đầy đủ nội dung bài trong đúng mục Đã đăng.'};
    const article=articles.first();
    const dialog=page.locator('[data-recruit-comment-dialog="true"]');
    const commentScope=await dialog.count()===1?dialog:article;
    const unlike=article.getByRole('button',{name:/^(Unlike|Bỏ thích|Remove Like|Gỡ cảm xúc Thích)$/i});
    if(!await unlike.count()){
      const like=article.getByRole('button',{name:/^(Like|Thích)$/i});
      if(await like.count()!==1)throw new Error('Không tìm thấy duy nhất nút Thích của bài.');
      if(await like.getAttribute('aria-pressed')!=='true'){
        await like.click();
        await page.waitForFunction(()=>{
          const card=document.querySelector('[data-recruit-followup="true"]');
          return card&&[...card.querySelectorAll('button,[role="button"]')].some(b=>{
            const label=(b.getAttribute('aria-label')||b.innerText||'').trim();
            return /^(Unlike|Bỏ thích|Remove Like|Gỡ cảm xúc Thích)$/i.test(label)||(/^(Like|Thích)$/i.test(label)&&b.getAttribute('aria-pressed')==='true');
          });
        },null,{timeout:5000});
      }
    }
    const text=${JSON.stringify(FOLLOWUP_COMMENT)};
    // Existing text is enough to skip a send; never risk a duplicate comment.
    if(await commentScope.getByText(text,{exact:true}).count())return {status:'done',like:'liked',comment:'already_present'};
    const box=commentScope.getByRole('textbox',{name:/^(Write a comment|Comment as|Viết bình luận|Bình luận dưới tên)/i});
    if(!await box.count()){
      const comment=article.getByRole('button',{name:/^(Comment|Bình luận|Viết bình luận)$/i});
      if(await comment.count()===1){await comment.click();await box.first().waitFor({state:'visible',timeout:5000});}
    }
    if(await box.count()!==1||!await box.isEditable())throw new Error('Chưa có ô bình luận duy nhất trên đúng bài.');
    await box.fill(text);
    await box.press('Enter');
    await commentScope.getByText(text,{exact:true}).first().waitFor({state:'visible',timeout:10000});
    return {status:'done',like:'liked',comment:'sent'};
  }`;
}
