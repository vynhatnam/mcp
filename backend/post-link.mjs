import { resultData } from './moderation.mjs';
import { LIKE_LABEL, UNLIKE_LABEL } from './engagement.mjs';

export function canonicalPostUrl(value, groupUrl) {
  try {
    const url=new URL(value), group=new URL(groupUrl).pathname.split('/')[2];
    if(url.protocol!=='https:'||!['www.facebook.com','facebook.com','m.facebook.com'].includes(url.hostname))return null;
    const parts=url.pathname.split('/').filter(Boolean);
    let id;
    if(parts[0]==='groups'&&parts[1]===group){
      if(['posts','permalink'].includes(parts[2])&&parts.length===4)id=parts[3];
      else if(parts.length===2)id=url.searchParams.get('multi_permalinks')||url.searchParams.get('post_id');
    }else if(['/permalink.php','/story.php'].includes(url.pathname)&&url.searchParams.get('id')===group)id=url.searchParams.get('story_fbid');
    return /^\d+$/.test(id||'')?`https://www.facebook.com/groups/${group}/posts/${id}/`:null;
  }catch{return null;}
}

export async function resolvePostLink(browserTool,input){
  if(input.verifiedPosted!==true)throw new Error('Cần xác nhận Đã đăng trước khi lấy link bài.');
  const group=new URL(input.groupUrl);
  if(group.origin!=='https://www.facebook.com'||!/^\/groups\/[A-Za-z0-9._-]+\/$/.test(group.pathname))throw new Error('Link nhóm không hợp lệ.');
  const first=input.selectionMode==='first_posted';
  const binding=first?'first_posted':'send_time';
  if(first)await browserTool('browser_navigate',{url:group.href});
  await browserTool('browser_navigate',{url:new URL('my_posted_content/',group).href});
  if(first){
    const order=resultData(await browserTool('browser_run_code',{code:`async(page)=>{
      const newest=/^(Mới nhất trước|Newest first)$/i;
      const combo=page.getByRole('combobox',{name:/sắp xếp|sort/i});
      const button=page.getByRole('button',{name:/^(Mới nhất trước|Cũ nhất trước|Newest first|Oldest first)$/i});
      const sort=await combo.count()===1?combo:button;
      if(await sort.count()!==1)return {ok:false};
      if(newest.test((await sort.innerText()).trim()))return {ok:true};
      if(await sort.evaluate(el=>el.tagName==='SELECT')){
        const labels=await sort.locator('option').allTextContents();
        const label=labels.find(s=>newest.test(s.trim()));if(!label)return {ok:false};
        await sort.selectOption({label});return {ok:true};
      }
      await sort.click({timeout:5000});
      const options=page.getByRole('option',{name:newest}).or(page.getByRole('menuitem',{name:newest})).or(page.getByRole('menuitemradio',{name:newest}));
      if(await options.count()!==1)return {ok:false};
      await options.click({timeout:5000});return {ok:true};
    }`}));
    if(!order.ok)return {status:'blocked',reason:'Chưa xác nhận được thứ tự Mới nhất trước trong mục Đã đăng.'};
  }
  const expandCode=`async(page)=>{
    const more=page.getByRole('main').last().getByRole('button',{name:/^(See more|Xem thêm)$/i});
    for(let i=0;i<12 && await more.count();i++){
      if(!await more.first().isVisible())break;
      try{await more.first().click({timeout:2000});}catch{break;}
    }
    return 'Expanded posted content';
  }`;
  if(!first)await browserTool('browser_run_code',{code:expandCode});
  const candidate=resultData(await browserTool('browser_run_code',{code:first?firstPostedCode(input):resolveLinkCode(input)}));
  if(!(first?candidate.firstPostedValid:candidate.matchesSendTime))return {status:'blocked',reason:candidate.reason||'Chưa xác định được đúng bài để mở.'};
  if(candidate.viewInGroup){
    const opened=resultData(await browserTool('browser_run_code',{code:`async(page)=>{
      const button=page.locator('[data-recruit-view-group="true"]');
      if(await button.count()!==1)return {opened:false};
      if(${first}&&await page.locator('[role="dialog"]:visible,[aria-modal="true"]:visible').count())return {opened:false,reason:'Đang có cửa sổ khác trước khi mở bài.'};
      await button.scrollIntoViewIfNeeded({timeout:5000});
      await button.click({timeout:5000});
      if(${first}){
        const input=${JSON.stringify({groupUrl:input.groupUrl,selectionMode:input.selectionMode,like:LIKE_LABEL.source,unlike:UNLIKE_LABEL.source})};
        const mark=${markOpenedDialog.toString()};
        await page.waitForFunction(mark,input,{timeout:12000}).catch(()=>{});
        return await page.evaluate(mark,input)||{opened:false,reason:'Chưa thấy một cửa sổ bài viết duy nhất có nút Thích trong nhóm vừa mở.'};
      }
      await page.getByRole('dialog').last().waitFor({state:'visible',timeout:5000}).catch(()=>{});
      const more=page.getByRole('dialog').last().getByRole('button',{name:/^(See more|Xem thêm)$/i});
      for(let i=0;!${first}&&i<6 && await more.count();i++){
        if(!await more.first().isVisible())break;
        try{await more.first().click({timeout:2000});}catch{break;}
      }
      return await page.evaluate(${markOpenedDialog.toString()},${JSON.stringify(input)});
    }`}));
    const links=[...new Set([opened.url,...(opened.links||[])].map(url=>canonicalPostUrl(url,input.groupUrl)).filter(Boolean))];
    if(links.length>1)return {status:'blocked',reason:'Hộp bài viết có nhiều mã bài; chưa bình luận.'};
    if(opened.opened)return {status:'opened',binding,openedUrl:opened.url,...(links.length?{postUrl:links[0]}:{})};
    if(!first&&links.length===1)return {status:'resolved',binding,postUrl:links[0]};
    return {status:'blocked',reason:opened.reason||'Đã bấm Xem trong nhóm nhưng chưa xác định được đúng hộp bài viết để bình luận.'};
  }
  if(candidate.postUrl)return {...candidate,binding};
  if(!candidate.timestamp)return {status:'blocked',reason:candidate.reason||'Chưa tìm thấy permalink của đúng bài. Sẽ thử lấy link ở lượt quét sau.'};
  // Only the timestamp link of the unique matching post is allowed here.
  const opened=resultData(await browserTool('browser_run_code',{code:`async(page)=>{
    const time=page.locator('[data-recruit-post-time="true"]');
    if(await time.count()!==1)return {url:null};
    await time.click({timeout:5000});
    await page.waitForURL(url=>/\\/(posts|permalink)\\/\\d+/.test(url.pathname)||url.searchParams.has('story_fbid')||url.searchParams.has('multi_permalinks'),{timeout:5000}).catch(()=>{});
    return {url:page.url()};
  }`}));
  const postUrl=canonicalPostUrl(opened.url,input.groupUrl);
  return postUrl?{status:'resolved',binding,postUrl}:{status:'blocked',reason:'Đã mở thời điểm đăng nhưng Facebook chưa cung cấp link bài chính xác. Chưa gửi bình luận.'};
}

export function firstPostedCode(input){return `async(page)=>{
  await page.waitForFunction(input=>(${selectFirstPosted.toString()})(input).firstPostedValid===true,${JSON.stringify(input)},{timeout:3500}).catch(()=>{});
  return await page.evaluate(${selectFirstPosted.toString()},${JSON.stringify(input)});
}`;}

export function selectFirstPosted(input){
  const norm=s=>String(s||'').normalize('NFC').replace(/\s+/g,' ').trim();
  const group=new URL(input.groupUrl);
  if(location.origin!==group.origin||location.pathname.replace(/\/$/,'')!==group.pathname+'my_posted_content')return {status:'blocked',reason:'Chưa ở mục Đã đăng của đúng nhóm.'};
  document.querySelectorAll('[data-recruit-view-group]').forEach(e=>e.removeAttribute('data-recruit-view-group'));
  const view=[...document.querySelectorAll('[role="main"] button,[role="main"] [role="button"],[role="main"] a[href]')].filter(e=>e.getClientRects().length&&/^(Xem trong nhóm|View in group)$/i.test(norm(e.innerText||e.getAttribute('aria-label'))))[0];
  if(!view)return {status:'blocked',reason:'Chưa thấy Xem trong nhóm ở bài đầu danh sách Đã đăng.'};
  let card=view.closest('[role="article"]');
  if(!card)for(let parent=view.parentElement;parent&&parent.getAttribute('role')!=='main';parent=parent.parentElement){if(parent.querySelector('h2,h3,[role="heading"]')&&parent.querySelector('[dir="auto"],[data-ad-preview="message"],[data-ad-comet-preview="message"]')){card=parent;break;}}
  if(!card)return {status:'blocked',reason:'Chưa xác định được thẻ bài đầu tiên.'};
  const earlierArticle=[...document.querySelectorAll('[role="main"] [role="article"]')].some(article=>
    article.getClientRects().length && !article.contains(view) &&
    (article.compareDocumentPosition(card)&Node.DOCUMENT_POSITION_FOLLOWING) &&
    article.querySelector('[data-ad-preview="message"],[data-ad-comet-preview="message"],[dir="auto"]'));
  if(earlierArticle)return {status:'blocked',reason:'Bài đầu tiên chưa có nút Xem trong nhóm.'};
  view.setAttribute('data-recruit-view-group','true');
  return {firstPostedValid:true,viewInGroup:true};
}

export function resolveLinkCode(input){
  return `async(page)=>await page.evaluate(${findPostLink.toString()},${JSON.stringify(input)})`;
}

export function findPostLink(input){
  const norm=v=>String(v||'').normalize('NFC').replace(/\s+/g,' ').trim();
  const read=n=>{if(n.nodeType===3)return n.textContent;if(n.tagName==='BUTTON'||n.getAttribute?.('role')==='button')return '';if(n.tagName==='IMG')return n.getAttribute('alt')||'';if(!n.childNodes)return n.innerText||'';const text=[...n.childNodes].map(read).join('');return /^(DIV|P|BR|LI)$/.test(n.tagName)?' '+text+' ':text;};
  const group=new URL(input.groupUrl).pathname.split('/')[2];
  const own=new URL(input.groupUrl+'my_posted_content/');
  if(location.origin!=='https://www.facebook.com'||location.pathname.replace(/\/$/,'')!==own.pathname.replace(/\/$/,''))return {status:'blocked',reason:'Chưa ở mục Đã đăng của đúng nhóm.'};
  const visible=e=>e.getClientRects().length>0;
  document.querySelectorAll('[data-recruit-post-time]').forEach(e=>e.removeAttribute('data-recruit-post-time'));
  document.querySelectorAll('[data-recruit-view-group]').forEach(e=>e.removeAttribute('data-recruit-view-group'));
  const matches=[...document.querySelectorAll('[role="main"] [data-ad-preview="message"], [role="main"] [data-ad-comet-preview="message"], [role="main"] [dir="auto"]')].filter(visible).filter(e=>norm(read(e))===norm(input.caption));
  const messages=matches.filter(e=>!matches.some(other=>other!==e&&e.contains(other)));
  const attempt=Date.parse(input.attemptedAt);
  if(!Number.isFinite(attempt))return {status:'blocked',reason:'Thiếu thời điểm gửi của bài. Không tự chọn bài cũ hoặc bài mới nhất bất kỳ.'};
  const submitted=Date.parse(input.submittedAt);
  const lower=attempt-120000, upper=(Number.isFinite(submitted)?Math.min(submitted,attempt+600000):attempt+600000)+120000;
  const eligible=[];
  for(const message of messages){
    let card=message.closest('[role="article"]');
    if(!card)for(let e=message.parentElement;e&&e.getAttribute('role')!=='main';e=e.parentElement){
      if(e.querySelector('h2,h3,[role="heading"]')){card=e;break;}
    }
    if(!card)continue;
    const outsideBody=e=>!message.contains(e)&&(!e.closest('[role="article"]')||e.closest('[role="article"]')===card);
    const machine=[...card.querySelectorAll('time[datetime],abbr[data-utime],[data-utime]')].filter(outsideBody).map(e=>e.hasAttribute('data-utime')?Number(e.getAttribute('data-utime'))*1000:Date.parse(e.getAttribute('datetime'))).filter(Number.isFinite);
    let matchesTime=machine.some(stamp=>stamp>=lower&&stamp<=upper);
    if(!machine.length){
      const times=[...card.querySelectorAll('a[href]')].filter(visible).filter(outsideBody);
      matchesTime=times.some(e=>{
        const text=norm(e.innerText||e.getAttribute('aria-label')).toLowerCase();
        let unit, amount;
        if(/^(vừa xong|just now)$/.test(text)){unit=60000;amount=0;}
        else{
          const match=text.match(/^(\d+)\s*(giây|phút|giờ|ngày|tuần|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|[smhdw])(?:\b|\s|,|$)/u);
          if(!match)return false;
          amount=Number(match[1]);const label=match[2];
          unit=/^(giây|sec|s$)/.test(label)?1000:/^(phút|min|m$)/.test(label)?60000:/^(giờ|hour|hr|h$)/.test(label)?3600000:/^(ngày|day|d$)/.test(label)?86400000:604800000;
        }
        // Hour/day buckets are too broad to distinguish an older duplicate.
        if(unit>60000)return false;
        const latest=Date.now()-amount*unit, earliest=latest-unit;
        return latest>=lower&&earliest<=upper;
      });
    }
    if(matchesTime&&!eligible.some(item=>item.card===card))eligible.push({card,message});
  }
  if(eligible.length!==1)return {status:'blocked',reason:eligible.length>1?'Có nhiều bài cùng nội dung và thời điểm gần nhau; không đoán bài để bình luận.':'Chưa tìm thấy bài khớp cả nội dung và thời điểm của lượt gửi mới. Không mở bài cũ.'};
  const {card,message}=eligible[0];
  const links=[...card.querySelectorAll('a[href]')].filter(visible).filter(a=>!message.contains(a));
  const urls=links.map(a=>{
    try{
      const u=new URL(a.href);if(u.protocol!=='https:'||!['www.facebook.com','facebook.com','m.facebook.com'].includes(u.hostname))return null;
      const p=u.pathname.split('/').filter(Boolean);let id;
      if(p[0]==='groups'&&p[1]===group){if(['posts','permalink'].includes(p[2])&&p.length===4)id=p[3];else if(p.length===2)id=u.searchParams.get('multi_permalinks')||u.searchParams.get('post_id');}
      else if(['/permalink.php','/story.php'].includes(u.pathname)&&u.searchParams.get('id')===group)id=u.searchParams.get('story_fbid');
      return /^\d+$/.test(id||'')?`https://www.facebook.com/groups/${group}/posts/${id}/`:null;
    }catch{return null;}
  }).filter(Boolean);
  const unique=[...new Set(urls)];
  if(unique.length>1)return {status:'blocked',reason:'Thẻ bài có nhiều mã bài khác nhau; không đoán link để bình luận.'};
  const view=[...card.querySelectorAll('button,[role="button"],a[href]')].filter(visible).filter(e=>/^(Xem trong nhóm|View in group)$/i.test(norm(e.innerText||e.getAttribute('aria-label'))));
  if(view.length===1){view[0].setAttribute('data-recruit-view-group','true');return {viewInGroup:true,matchesSendTime:true};}
  if(unique.length===1)return {status:'resolved',postUrl:unique[0],matchesSendTime:true};
  const timestamps=links.filter(a=>{
    const u=new URL(a.href);const p=u.pathname.split('/').filter(Boolean);
    return u.origin==='https://www.facebook.com'&&p[0]==='groups'&&p[1]===group&&
      (a.querySelector('time,abbr,[data-utime]')||/^\d+\s*(phút|giờ|ngày|tuần|tháng|năm|min|hr|hour|day|week|month|year|m\b|h\b|d\b)/i.test(norm(a.innerText||a.getAttribute('aria-label'))));
  });
  if(timestamps.length===1){timestamps[0].setAttribute('data-recruit-post-time','true');return {timestamp:true,matchesSendTime:true};}
  return {status:'blocked',reason:'Chưa đọc được link hoặc thời điểm đăng duy nhất của đúng bài.'};
}

export function markOpenedDialog(input){
  const norm=v=>String(v||'').normalize('NFC').replace(/\s+/g,' ').trim();
  const read=n=>{if(n.nodeType===3)return n.textContent;if(n.tagName==='BUTTON'||n.getAttribute?.('role')==='button')return '';if(n.tagName==='IMG')return n.getAttribute('alt')||'';if(!n.childNodes)return n.innerText||'';const text=[...n.childNodes].map(read).join('');return /^(DIV|P|BR|LI)$/.test(n.tagName)?' '+text+' ':text;};
  document.querySelectorAll('[data-recruit-opened-post]').forEach(e=>e.removeAttribute('data-recruit-opened-post'));
  const group=new URL(input.groupUrl).pathname.split('/')[2];
  if(location.origin!=='https://www.facebook.com'||location.pathname.split('/')[2]!==group)return input.selectionMode==='first_posted'?false:{opened:false,url:location.href};
  if(input.selectionMode==='first_posted'){
    const reaction=new RegExp(input.like+'|'+input.unlike,'i');
    const visible=el=>el.getClientRects().length && !el.closest('[aria-hidden="true"]');
    const hasReaction=scope=>[...scope.querySelectorAll('button,[role="button"]')].some(button=>
      visible(button) && reaction.test(norm(button.getAttribute('aria-label')||button.innerText)));
    const candidates=[...document.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog[open]')]
      .filter(dialog=>visible(dialog)&&hasReaction(dialog));
    // Some layouts expose only a post heading and the comment editor.
    if(!candidates.length){
      const headings=[...document.querySelectorAll('h1,h2,h3,[role="heading"]')].filter(el=>
        visible(el)&&/^(Bài viết của .+|.+['’]s post)$/i.test(norm(el.innerText)));
      if(headings.length!==1)return false;
      for(let scope=headings[0].parentElement;scope&&scope!==document.body;scope=scope.parentElement){
        if(scope.matches('main,[role="main"],[role="feed"]')||scope.querySelector('[data-recruit-view-group]'))break;
        const editors=[...scope.querySelectorAll('[role="textbox"],input,textarea')].filter(el=>
          visible(el)&&/^(Bình luận dưới tên|Viết bình luận|Comment as|Write a comment)/i.test(norm(el.getAttribute('aria-label')||el.getAttribute('placeholder'))));
        if(visible(scope)&&editors.length===1&&hasReaction(scope)){
          candidates.push(scope);
          break;
        }
      }
    }
    const dialogs=candidates.filter(parent=>!candidates.some(child=>child!==parent&&parent.contains(child)));
    if(dialogs.length!==1)return false;
    dialogs[0].setAttribute('data-recruit-opened-post','true');
    return {opened:true,url:location.href};
  }
  const dialogs=[...document.querySelectorAll('[role="dialog"]')].filter(d=>d.getClientRects().length&&[...d.querySelectorAll('[data-ad-preview="message"],[data-ad-comet-preview="message"],[dir="auto"]')].some(e=>e.getClientRects().length&&norm(read(e))===norm(input.caption)));
  if(dialogs.length!==1)return {opened:false,url:location.href};
  const dialog=dialogs[0];
  dialog.setAttribute('data-recruit-opened-post','true');
  const messages=[...dialog.querySelectorAll('[data-ad-preview="message"],[data-ad-comet-preview="message"],[dir="auto"]')].filter(e=>norm(read(e))===norm(input.caption));
  return {opened:true,url:location.href,links:[...dialog.querySelectorAll('a[href]')].filter(a=>!messages.some(m=>m.contains(a))).map(a=>a.href)};
}
