// Read-only DOM inspection. Approval requires a matching author, full caption,
// group permalink and a machine-readable time belonging to this send attempt.
export function inspectCode({ caption, groupUrl, attemptedAt, authorUrl, postUrl = null, ownContent = false }) {
  return `async(page) => await page.evaluate(${inspectPage.toString()}, ${JSON.stringify({ caption, groupUrl, attemptedAt, authorUrl, postUrl, ownContent })})`;
}

export function inspectPage(input) {
  const normalize = value => String(value || '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const identity = value => {
    try {
      const url = new URL(value, location.href);
      if (!['www.facebook.com','facebook.com','m.facebook.com'].includes(url.hostname)) return null;
      if (url.pathname === '/profile.php') return url.searchParams.get('id') ? `id:${url.searchParams.get('id')}` : null;
      const groupUser=url.pathname.match(/^\/groups\/[^/]+\/user\/(\d+)\/?$/);
      if(groupUser)return `id:${groupUser[1]}`;
      const match = url.pathname.match(/^\/([A-Za-z0-9.]+)\/?$/);
      return match && !['me','login','checkpoint','groups'].includes(match[1]) ? `user:${match[1]}` : null;
    } catch { return null; }
  };
  const visible = element => element.getClientRects().length > 0;
  const captionText = element => {
    // Facebook renders emoji as images, so innerText alone drops them.
    const read = node => {
      if (node.nodeType === 3) return node.textContent;
      if (node.getAttribute?.('role') === 'button' || node.tagName === 'BUTTON') return '';
      if (node.tagName === 'IMG') return node.getAttribute('alt') || '';
      if (!node.childNodes) return node.innerText || '';
      const text = [...node.childNodes].map(read).join('');
      return /^(DIV|P|BR|LI)$/.test(node.tagName) ? ` ${text} ` : text;
    };
    return normalize(read(element));
  };
  const password=document.querySelector('input[name="pass"]');
  if ((password && visible(password)) || /\/login|\/checkpoint/.test(location.pathname)) return { status:'unknown', reason:'Cần đăng nhập hoặc xác minh Facebook.' };
  const groupId = new URL(input.groupUrl).pathname.split('/')[2];
  if (!['www.facebook.com','facebook.com','m.facebook.com'].includes(new URL(location.href).hostname)) return {status:'unknown',reason:'Trang hiện tại không phải Facebook. Không cập nhật trạng thái.'};
  const own = identity(input.authorUrl);
  const category = location.pathname.replace(/\/$/,'').match(new RegExp(`^/groups/${groupId}/my_(pending|posted|declined|removed)_content$`))?.[1];
  if (input.ownContent && category) {
    // These are the user's category-specific views, not the public group feed.
    // Match the entire expanded caption; navigation badges alone prove nothing.
    const matches = [...document.querySelectorAll('[role="main"] [data-ad-preview="message"], [role="main"] [data-ad-comet-preview="message"], [role="main"] [dir="auto"]')]
      .filter(visible).filter(el => captionText(el) === normalize(input.caption));
    const unique = matches.filter(el => !matches.some(other => other !== el && el.contains(other)));
    if (unique.length === 1) {
      const status = {pending:'pending',posted:'approved',declined:'rejected',removed:'removed'}[category];
      const labels = {pending:'Đang chờ',approved:'Đã đăng',rejected:'Bị từ chối',removed:'Đã gỡ'};
      let postUrl;
      if(status==='approved'){
        // Stop at the first post container; never collect a neighboring post's link.
        for(let card=unique[0].parentElement;card && card.getAttribute('role')!=='main';card=card.parentElement){
          if(!card.querySelector('h2,h3,[role="heading"]'))continue;
          const links=[...card.querySelectorAll('a[href]')].map(a=>{
            try{const u=new URL(a.href);const m=u.pathname.match(/^\/groups\/([^/]+)\/(?:posts|permalink)\/(\d+)\/?$/);return ['www.facebook.com','facebook.com','m.facebook.com'].includes(u.hostname)&&m?.[1]===groupId?`https://www.facebook.com/groups/${groupId}/posts/${m[2]}/`:null;}catch{return null;}
          }).filter(Boolean);
          if(new Set(links).size===1)postUrl=links[0];
          break;
        }
        if(input.postUrl && postUrl && new URL(input.postUrl).pathname.replace('/permalink/','/posts/').replace(/\/$/,'')!==new URL(postUrl).pathname.replace(/\/$/,''))return {status:'unknown',reason:'Mã bài tìm thấy không khớp mã bài đã lưu.'};
      }
      return {status, evidence:`own_content_${status}`, groupUrl:input.groupUrl, ...(postUrl?{postUrl}:{}),
        reason:`Tìm thấy duy nhất toàn bộ nội dung bài trong mục ${labels[status]} của đúng nhóm.${status==='approved'?'':' Nhóm tiếp tục khóa, không tự gửi lại.'}`};
    }
    return {status:'unknown',reason:unique.length>1?'Có nhiều bài trùng nội dung, chưa xác định được đúng bài.':'Chưa tìm thấy toàn bộ nội dung bài trong mục trạng thái đang xem. Nhóm vẫn giữ khóa.'};
  }
  const ownContent = input.ownContent && location.pathname.replace(/\/$/,'') === `/groups/${groupId}/your_content`;
  const pendingLabel = /pending approval|awaiting approval|waiting for admin|chờ phê duyệt|đang chờ duyệt|chờ quản trị viên|pending post|pending admin approval/i;
  if(ownContent){
    const cards=[...document.querySelectorAll('[role="article"]')].filter(visible);
    const matching=cards.filter(card=>[...card.querySelectorAll('[data-ad-preview="message"], [data-ad-comet-preview="message"], [dir="auto"]')].filter(visible).some(el=>normalize(el.innerText)===normalize(input.caption)));
    if(matching.length===1){
      const card=matching[0];
      const labels=[...card.querySelectorAll('[role="status"], [role="heading"], h2, h3, [data-ad-preview="message"] ~ *, [data-ad-comet-preview="message"] ~ *')].filter(visible);
      // Never derive the moderation label from the user-supplied caption itself.
      const explicitPending=labels.some(el=>normalize(el.innerText)!==normalize(input.caption)&&pendingLabel.test(normalize(el.innerText))&&!normalize(input.caption).includes(normalize(el.innerText)));
      const tabPending=[...document.querySelectorAll('[role="tab"][aria-selected="true"]')].filter(visible).some(el=>/^(pending|pending posts|đang chờ|đang chờ duyệt|chờ phê duyệt)(\s*\(?\d+\)?)?$/i.test(normalize(el.innerText)));
      if(explicitPending||tabPending)return {status:'pending',evidence:'own_content_pending',groupUrl:input.groupUrl,reason:'Tìm thấy toàn bộ nội dung bài trong mục Nội dung của bạn của đúng nhóm, có nhãn chờ duyệt. Nhóm tiếp tục khóa.'};
    }
    // Personal activity views can display interaction controls for pending posts.
    // Therefore never infer approval from this page, even if Like/Comment exist.
    return {status:'unknown',reason:matching.length>1?'Có nhiều bài cùng nội dung trong Nội dung của bạn, chưa xác định được đúng bài.':'Đã kiểm tra Nội dung của bạn nhưng chưa nhận diện được đầy đủ đúng bài kèm nhãn chờ duyệt. Tiếp tục giữ khóa.'};
  }
  if (!own) return { status:'unknown', reason:'Chưa xác định được danh tính tài khoản đăng bài.' };
  for (const article of document.querySelectorAll('[role="article"]')) {
    if (!visible(article)) continue;
    const messages = [...article.querySelectorAll('[data-ad-preview="message"], [data-ad-comet-preview="message"]')].filter(visible);
    if (!messages.some(message => captionText(message) === normalize(input.caption))) continue;
    const author = [...article.querySelectorAll('h2 a[href], h3 a[href], strong a[href]')].filter(visible).some(link => identity(link.href) === own);
    if (!author) continue;
    let permalink;
    for (const link of article.querySelectorAll('a[href]')) {
      try {
        const url = new URL(link.href);
        if (!['www.facebook.com','facebook.com','m.facebook.com'].includes(url.hostname)) continue;
        const match = url.pathname.match(/^\/groups\/([^/]+)\/(posts|permalink)\/(\d+)\/?$/);
        if (match && match[1] === groupId) { permalink = `https://www.facebook.com/groups/${groupId}/posts/${match[3]}/`; break; }
      } catch {}
    }
    if (!permalink) continue;
    if (input.postUrl) {
      const expected = new URL(input.postUrl).pathname.match(/\/(?:posts|permalink)\/(\d+)/)?.[1];
      if (!expected || !permalink.includes(`/posts/${expected}/`)) continue;
    }
    const dates = [...article.querySelectorAll('time[datetime], abbr[data-utime], [data-utime]')].map(el => el.hasAttribute('data-utime') ? Number(el.getAttribute('data-utime')) * 1000 : Date.parse(el.getAttribute('datetime')));
    const attempt = Date.parse(input.attemptedAt);
    if (!Number.isFinite(attempt) || !dates.some(stamp => stamp >= attempt - 5000 && stamp <= attempt + 600000)) continue;
    const text = normalize(article.innerText);
    if (/pending approval|awaiting approval|waiting for admin|chờ phê duyệt|đang chờ duyệt|chờ quản trị viên|pending post/i.test(text)) return {status:'pending', postUrl:permalink, reason:'Đúng bài đang hiển thị chờ quản trị viên duyệt.'};
    // Live discussion actions alone aren't sufficient without the identity/time checks above.
    const discussion = [...article.querySelectorAll('[role="button"],button')].filter(visible).map(el => normalize(el.getAttribute('aria-label') || el.innerText));
    const comment = discussion.some(label => /^(Comment|Bình luận)$/i.test(label));
    const like = discussion.some(label => /^(Like|Thích)$/i.test(label));
    if (comment && like) return {status:'approved',postUrl:permalink,reason:'Đúng tác giả, toàn bộ nội dung, thời điểm gửi và link bài đang xuất hiện với chức năng thảo luận.'};
  }
  return {status:'unknown',reason:'Chưa đủ bằng chứng xác nhận đúng bài đã được nhóm duyệt. Tiếp tục giữ khóa.'};
}

export function resultData(result) {
  for (const part of result.content || []) {
    if (part.type !== 'text') continue;
    const match = part.text.match(/### Result\s+([\s\S]*?)(?:\n###|$)/);
    if (match) { try { return JSON.parse(match[1]); } catch {} }
  }
  throw new Error('Không đọc được kết quả kiểm tra MCP. Nhóm vẫn giữ khóa.');
}
