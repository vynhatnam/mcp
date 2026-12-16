import { resultData } from './moderation.mjs';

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
  await browserTool('browser_navigate',{url:new URL('my_posted_content/',group).href});
  await browserTool('browser_run_code',{code:`async(page)=>{
    const more=page.getByRole('main').last().getByRole('button',{name:/^(See more|Xem thêm)$/i});
    for(let i=0;i<12 && await more.count();i++){
      if(!await more.first().isVisible())break;
      try{await more.first().click({timeout:2000});}catch{break;}
    }
    return 'Expanded posted content';
  }`});
  const candidate=resultData(await browserTool('browser_run_code',{code:resolveLinkCode(input)}));
  if(candidate.postUrl)return candidate;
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
  return postUrl?{status:'resolved',postUrl}:{status:'blocked',reason:'Đã mở thời điểm đăng nhưng Facebook chưa cung cấp link bài chính xác. Chưa gửi bình luận.'};
}

export function resolveLinkCode(input){
  return `async(page)=>await page.evaluate(${findPostLink.toString()},${JSON.stringify(input)})`;
}

export function findPostLink(input){
  const norm=v=>String(v||'').normalize('NFC').replace(/\s+/g,' ').trim();
  const read=node=>node.nodeType===3?node.textContent:node.tagName==='IMG'?(node.getAttribute('alt')||''):node.tagName==='BR'?' ':['BUTTON'].includes(node.tagName)||node.getAttribute?.('role')==='button'?'':[...node.childNodes].map(read).join(['DIV','P','LI'].includes(node.tagName)?' ':'');
  const group=new URL(input.groupUrl).pathname.split('/')[2];
  const own=new URL(input.groupUrl+'my_posted_content/');
  if(location.origin!=='https://www.facebook.com'||location.pathname.replace(/\/$/,'')!==own.pathname.replace(/\/$/,''))return {status:'blocked',reason:'Chưa ở mục Đã đăng của đúng nhóm.'};
  const visible=e=>e.getClientRects().length>0;
  document.querySelectorAll('[data-recruit-post-time]').forEach(e=>e.removeAttribute('data-recruit-post-time'));
  const matches=[...document.querySelectorAll('[role="main"] [data-ad-preview="message"], [role="main"] [data-ad-comet-preview="message"], [role="main"] [dir="auto"]')].filter(visible).filter(e=>norm(read(e))===norm(input.caption));
  const messages=matches.filter(e=>!matches.some(other=>other!==e&&e.contains(other)));
  if(messages.length!==1)return {status:'blocked',reason:'Không tìm thấy duy nhất đầy đủ nội dung bài để lấy link.'};
  const message=messages[0];
  let card=message.closest('[role="article"]');
  if(!card)for(let e=message.parentElement;e&&e.getAttribute('role')!=='main';e=e.parentElement){
    if(e.querySelector('h2,h3,[role="heading"]')){card=e;break;}
  }
  if(!card)return {status:'blocked',reason:'Chưa xác định được thẻ bài để lấy link.'};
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
  if(unique.length===1)return {status:'resolved',postUrl:unique[0]};
  if(unique.length>1)return {status:'blocked',reason:'Thẻ bài có nhiều mã bài khác nhau; không đoán link để bình luận.'};
  const timestamps=links.filter(a=>{
    const u=new URL(a.href);const p=u.pathname.split('/').filter(Boolean);
    return u.origin==='https://www.facebook.com'&&p[0]==='groups'&&p[1]===group&&
      (a.querySelector('time,abbr,[data-utime]')||/^\d+\s*(phút|giờ|ngày|tuần|tháng|năm|min|hr|hour|day|week|month|year|m\b|h\b|d\b)/i.test(norm(a.innerText||a.getAttribute('aria-label'))));
  });
  if(timestamps.length===1){timestamps[0].setAttribute('data-recruit-post-time','true');return {timestamp:true};}
  return {status:'blocked',reason:'Chưa đọc được link hoặc thời điểm đăng duy nhất của đúng bài.'};
}
