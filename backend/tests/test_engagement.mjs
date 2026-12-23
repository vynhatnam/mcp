import test from 'node:test';
import assert from 'node:assert/strict';
import { engagePost, interactionCode, FOLLOWUP_COMMENT } from '../engagement.mjs';
import { resolvePostLink, canonicalPostUrl, findPostLink, selectFirstPosted } from '../post-link.mjs';
import { inspectPage } from '../moderation.mjs';

test('Fragmented inline text and block paragraphs match consistently in stats and first-post selection',async()=>{
  const {chromium}=await import('playwright');const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage();
    const input={groupUrl:'https://www.facebook.com/groups/123/',caption:'🚀 SONION VIETNAM IS HIRING\n📍 TP.HCM\nỨng tuyển: hr@example.com',ownContent:true};
    await page.route('https://www.facebook.com/**',r=>r.fulfill({contentType:'text/html',body:`<meta charset="utf-8"><main role="main"><section><h2>Long</h2><div data-ad-preview="message"><span><img alt="🚀"></span><span> </span><span>SON</span><span>ION</span><span> VIETNAM IS HIRING</span><p><img alt="📍"> <span>TP.</span><span>HCM</span></p><p>Ứng tuyển: <a href="mailto:hr@example.com">hr@example.com</a></p><button>Ẩn bớt</button></div><button>Xem trong nhóm</button></section></main>`}));
    await page.goto(input.groupUrl+'my_posted_content/');
    assert.equal((await page.evaluate(inspectPage,input)).status,'approved');
    assert.equal((await page.evaluate(selectFirstPosted,input)).firstPostedValid,true);
  }finally{await browser.close();}
});

test('First posted card opens and comments without expanding its caption',async()=>{
  const {chromium}=await import('playwright');const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
    const caption='🚀 SONION VIETNAM IS HIRING\n📍 TP.HCM\nỨng tuyển: hr@example.com';
    const message='<div data-ad-preview="message"><span><img alt="🚀"></span><span> </span><span>SON</span><span>ION</span><span> VIETNAM IS HIRING</span><p><img alt="📍"> <span>TP.</span><span>HCM</span></p><p>Ứng tuyển: <a href="mailto:hr@example.com">hr@example.com</a></p><button>Ẩn bớt</button></div>';
    await page.route('https://www.facebook.com/**',r=>r.fulfill({contentType:'text/html',body:`<meta charset="utf-8"><main role="main"><button>Mới nhất trước</button><section id="first"><h2>Long</h2><div data-ad-preview="message">🚀 SONION…<button onclick="expandFirst()">Xem thêm</button></div><button onclick="openPost()">Xem trong nhóm</button></section></main><script>
      const message=${JSON.stringify(message)};
      function expandFirst(){setTimeout(()=>{document.getElementById('first').outerHTML='<section id="first"><h2>Long</h2>'+message+'<button onclick="openPost()">Xem trong nhóm</button></section>';window.expanded=true;},150);}
      function openPost(){window.openedCount=(window.openedCount||0)+1;const d=document.createElement('div');d.setAttribute('role','dialog');d.innerHTML='<h2>Bài viết của Long</h2>'+message+'<button id="mockLike">Thích</button><input aria-label="Viết bình luận">';d.querySelector('#mockLike').onclick=function(){this.setAttribute('aria-pressed','true');window.likes=(window.likes||0)+1};const b=d.querySelector('input');b.onkeydown=e=>{if(e.key==='Enter'){const p=document.createElement('p');p.textContent=b.value;b.value='';d.append(p);window.comments=(window.comments||0)+1}};document.body.append(d);}
    </script>`}));
    const tool=async(name,args)=>{
      if(name==='browser_navigate'){await page.goto(args.url);return {content:[]};}
      const data=await (0,eval)('('+args.code+')')(page);
      return {content:[{type:'text',text:'### Result\n'+JSON.stringify(data)}]};
    };
    const input={groupUrl:'https://www.facebook.com/groups/123/',caption,verifiedPosted:true,selectionMode:'first_posted'};
    const opened=await resolvePostLink(tool,input);
    assert.equal(opened.status,'opened',JSON.stringify({opened,errors,expanded:await page.evaluate(()=>window.expanded)}));assert.equal(await page.evaluate(()=>window.expanded),undefined);
    assert.equal((await engagePost(tool,{...input,useOpenedPost:true,useFirstPostedDialog:true,openedUrl:opened.openedUrl})).status,'done');
    assert.deepEqual(await page.evaluate(()=>({opened:window.openedCount,likes:window.likes,comments:window.comments})),{opened:1,likes:1,comments:1});
  }finally{await browser.close();}
});

test('Delayed Vietnamese post dialog with icon buttons likes and comments once',async()=>{
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage();
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:`
      <meta charset="utf-8"><main role="main"><button>Mới nhất trước</button>
      <section><h2>Long</h2><div dir="auto">Bài mới</div><button onclick="openPost()">Xem trong nhóm</button></section></main>
      <script>
        function openPost(){
          const shell=document.createElement('div');
          shell.setAttribute('role','dialog');
          shell.textContent='Đang tải';
          document.body.append(shell);
          setTimeout(()=>{
            shell.innerHTML='<div role="dialog"><h2>Bài viết của Nhật Long</h2><button aria-label="Bày tỏ cảm xúc Thích về bài viết của Nhật Long">♡</button><div role="textbox" contenteditable="true" aria-label="Bình luận dưới tên Long"></div></div>';
            const like=shell.querySelector('button');
            like.onclick=()=>{
              window.likes=(window.likes||0)+1;
              like.setAttribute('aria-label','Gỡ Thích khỏi bài viết của Nhật Long');
            };
            const box=shell.querySelector('[role=textbox]');
            box.onkeydown=e=>{
              if(e.key!=='Enter')return;
              e.preventDefault();
              const comment=document.createElement('p');
              comment.textContent=box.textContent;
              box.textContent='';
              setTimeout(()=>box.after(comment),100);
            };
          },200);
        }
      </script>`}));
    const tool=async(name,args)=>{
      if(name==='browser_navigate')return page.goto(args.url);
      const data=await (0,eval)('('+args.code+')')(page);
      return {content:[{type:'text',text:'### Result\n'+JSON.stringify(data)}]};
    };
    const input={groupUrl:'https://www.facebook.com/groups/123/',verifiedPosted:true,selectionMode:'first_posted'};
    const opened=await resolvePostLink(tool,input);
    assert.equal(opened.status,'opened');
    const request={...input,useOpenedPost:true,useFirstPostedDialog:true,openedUrl:opened.openedUrl};
    assert.equal((await engagePost(tool,request)).comment,'sent');
    await page.locator('p').evaluate(el=>el.remove());
    assert.equal((await engagePost(tool,{...request,commentOnly:true})).comment,'sent');
    assert.equal((await engagePost(tool,request)).comment,'already_present');
    assert.equal(await page.evaluate(()=>window.likes),1);
    assert.deepEqual(await page.locator('p').allTextContents(),[FOLLOWUP_COMMENT]);
    // Reopen a compact post panel without a dialog role, with a separate feed button.
    await page.evaluate(()=>{
      document.querySelector('[role=dialog]').remove();
      document.querySelector('main').insertAdjacentHTML('beforeend','<button id="outside" aria-label="Thích">♡</button>');
      document.body.insertAdjacentHTML('beforeend','<section><h2>Bài viết của Nhật Long</h2><button id="inside" aria-label="Bày tỏ cảm xúc Thích về bài viết của Nhật Long">♡</button><input placeholder="Bình luận dưới tên Long"></section>');
      document.querySelector('#outside').onclick=()=>window.wrongPost=true;
      document.querySelector('#inside').onclick=function(){this.setAttribute('aria-pressed','true')};
      document.querySelector('input').onkeydown=function(e){
        if(e.key==='Enter'){
          const p=document.createElement('p');
          p.textContent=this.value;
          this.value='';
          this.after(p);
        }
      };
    });
    const {markOpenedDialog}=await import('../post-link.mjs');
    const {LIKE_LABEL,UNLIKE_LABEL}=await import('../engagement.mjs');
    const panel=await page.evaluate(markOpenedDialog,{...input,like:LIKE_LABEL.source,unlike:UNLIKE_LABEL.source});
    assert.equal(panel.opened,true);
    const custom={...request,commentText:'Bạn cần thêm thông tin về vị trí "Kỹ sư" không? 🙂'};
    assert.equal((await engagePost(tool,{...request,commentText:''})).comment,'skipped');
    assert.equal((await engagePost(tool,custom)).comment,'sent');
    assert.equal((await engagePost(tool,custom)).comment,'already_present');
    assert.equal(await page.locator('#inside').getAttribute('aria-pressed'),'true');
    assert.equal(await page.evaluate(()=>window.wrongPost),undefined);
    assert.deepEqual(await page.locator('p').allTextContents(),[custom.commentText]);
  }finally{await browser.close();}
});

test('No write tool call without exact verified post identity',async()=>{
  const input={groupUrl:'https://www.facebook.com/groups/123/',postUrl:'https://www.facebook.com/groups/123/posts/45/',caption:'Content'};
  let writes=0;
  const tool=async(name,args)=>{
    if(args?.code?.includes('data-recruit-followup'))writes++;
    const data=args?.code?.includes('page.url()')?{url:'https://www.facebook.com/profile.php?id=1'}:{status:'unknown'};
    return {content:[{type:'text',text:'### Result\n'+JSON.stringify(data)}]};
  };
  await assert.rejects(()=>engagePost(tool,{...input,verifiedPosted:true,postUrl:'https://www.facebook.com/groups/999/posts/45/'}));
  await assert.rejects(()=>engagePost(tool,input));
  assert.equal(writes,0);
});

test('Canonical permalink parsing accepts post links only in the intended group',()=>{
  const group='https://www.facebook.com/groups/123/';
  for(const value of ['https://facebook.com/groups/123/permalink/45/?ref=x','https://www.facebook.com/groups/123/?multi_permalinks=45','https://www.facebook.com/permalink.php?story_fbid=45&id=123'])assert.equal(canonicalPostUrl(value,group),'https://www.facebook.com/groups/123/posts/45/');
  for(const value of ['https://evil.test/groups/123/posts/45/','https://www.facebook.com/groups/999/posts/45/','https://www.facebook.com/groups/123/','javascript:alert(1)'])assert.equal(canonicalPostUrl(value,group),null);
});

test('Approved event opens group then posted, sorts newest, opens first card and comments without time gating',async()=>{
  const {chromium}=await import('playwright');const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage();const visits=[];let wrongFirst=false;
    await page.route('https://www.facebook.com/**',r=>r.fulfill({contentType:'text/html',body:`<meta charset="utf-8"><main role="main"><select aria-label="Sắp xếp bài viết đã đăng" onchange="if(this.value==='new')document.getElementById('list').prepend(document.getElementById('new'))"><option value="old">Cũ nhất trước</option><option value="new">Mới nhất trước</option></select><div id="list"><section id="old"><h2>Long</h2><a href="#">7 ngày</a><div dir="auto">Content</div><button onclick="openPost('old')">Xem trong nhóm</button></section><section id="new"><h2>Long</h2><a href="#">1 giờ</a><div dir="auto">${wrongFirst?'Different content':'Content'}</div><button onclick="openPost('new')">Xem trong nhóm</button></section></div></main><script>function openPost(id){window.clicked=id;const d=document.createElement('div');d.setAttribute('role','dialog');d.innerHTML='<h2>Bài viết của Long</h2><div dir="auto">Content</div><button aria-pressed="true">Thích</button><input aria-label="Viết bình luận">';const box=d.querySelector('input');box.onkeydown=e=>{if(e.key==='Enter'){const p=document.createElement('p');p.textContent=box.value;box.value='';d.append(p);window.comments=(window.comments||0)+1}};document.body.append(d)}</script>`}));
    const tool=async(name,args)=>{
      if(name==='browser_navigate'){visits.push(args.url);await page.goto(args.url);return {content:[]};}
      const data=await (0,eval)('('+args.code+')')(page);
      return {content:[{type:'text',text:'### Result\n'+JSON.stringify(data)}]};
    };
    const input={groupUrl:'https://www.facebook.com/groups/123/',caption:'Content',verifiedPosted:true,selectionMode:'first_posted'};
    const opened=await resolvePostLink(tool,input);
    assert.equal(opened.status,'opened');assert.equal(opened.binding,'first_posted');
    assert.equal(await page.evaluate(()=>window.clicked),'new');
    assert.deepEqual(visits,[input.groupUrl,input.groupUrl+'my_posted_content/']);
    assert.equal((await engagePost(tool,{...input,useOpenedPost:true,useFirstPostedDialog:true,openedUrl:opened.openedUrl})).status,'done');
    assert.equal(await page.evaluate(()=>window.comments),1);
    wrongFirst=true;
    const reopened=await resolvePostLink(tool,input);
    assert.equal(reopened.status,'opened');
    assert.equal(await page.evaluate(()=>window.clicked),'new');
    assert.equal((await engagePost(tool,{...input,caption:'Different saved caption',useOpenedPost:true,useFirstPostedDialog:true,openedUrl:reopened.openedUrl})).status,'done');
  }finally{await browser.close();}
});

test('View in group opens the exact post dialog and comments there even when URL does not change',async()=>{
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage();const visits=[];
    await page.route('https://www.facebook.com/**',r=>r.fulfill({contentType:'text/html',body:`<meta charset="utf-8"><main role="main"><section><h2>Long</h2><a href="#time" onclick="event.preventDefault();window.timestampClicked=true">21 phút</a><div dir="auto">Content</div><button onclick="openPost()">Xem trong nhóm</button></section><section><h2>Other</h2><div dir="auto">Different content</div><button onclick="throw Error('wrong card')">Xem trong nhóm</button></section></main><script>
      function openPost(){
        window.openedCount=(window.openedCount||0)+1;
        const dialog=document.createElement('div');dialog.setAttribute('role','dialog');
        dialog.innerHTML='<h2>Bài viết của Nhật Long</h2><article role="article"><h3>Long</h3><div dir="auto">Content<button>Ẩn bớt</button></div><button aria-pressed="true">Thích</button></article><div role="textbox" aria-label="Bình luận dưới tên Nhật Long" contenteditable="true"></div>';
        const box=dialog.querySelector('[role=textbox]');
        box.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();const p=document.createElement('p');p.textContent=box.textContent;box.textContent='';dialog.append(p);window.sentCount=(window.sentCount||0)+1;}};
        document.body.append(dialog);
      }
    </script>`}));
    const tool=async(name,args)=>{
      if(name==='browser_navigate'){visits.push(args.url);await page.goto(args.url);return {content:[]};}
      const data=await (0,eval)('('+args.code+')')(page);
      return {content:[{type:'text',text:'### Result\n'+JSON.stringify(data)}]};
    };
    const input={groupUrl:'https://www.facebook.com/groups/123/',caption:'Content',verifiedPosted:true,attemptedAt:new Date(Date.now()-21*60000).toISOString()};
    const result=await resolvePostLink(tool,input);
    assert.equal(result.status,'opened');
    assert.equal(result.postUrl,undefined);
    assert.equal(await page.evaluate(()=>window.timestampClicked),undefined);
    assert.equal(await page.getByRole('dialog').count(),1);
    const openedInput={...input,useOpenedPost:true,openedUrl:result.openedUrl};
    assert.equal((await engagePost(tool,openedInput)).status,'done');
    assert.equal((await engagePost(tool,openedInput)).comment,'already_present');
    assert.deepEqual(visits,['https://www.facebook.com/groups/123/my_posted_content/']);
    assert.deepEqual(await page.evaluate(()=>({opened:window.openedCount,sent:window.sentCount})),{opened:1,sent:1});
    await page.getByRole('dialog').evaluate(el=>el.remove());
    assert.equal((await engagePost(tool,openedInput)).status,'blocked');
    assert.equal(await page.evaluate(()=>window.sentCount),1);
  }finally{await browser.close();}
});

test('Timestamp of the matching post can reveal permalink; absent links never trigger comments',async()=>{
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage();let timestamp=true;
    await page.route('https://www.facebook.com/**',r=>r.fulfill({contentType:'text/html',body:`<meta charset="utf-8"><main role="main"><section><h2>My post</h2>${timestamp?'<a href="https://www.facebook.com/groups/123/my_posted_content/#time" onclick="event.preventDefault();history.pushState({},\'\',\'/groups/123/posts/45/\')">21 phút</a>':''}<div dir="auto">Content</div></section><section><h2>Another post</h2><a href="https://www.facebook.com/groups/123/posts/99/">Time</a><div dir="auto">Different content</div></section></main>`}));
    const tool=async(name,args)=>{
      if(name==='browser_navigate'){await page.goto(args.url);return {content:[]};}
      assert.ok(!args.code.includes('box.press')&&!args.code.includes('like.click'));
      const data=await (0,eval)('('+args.code+')')(page);
      return {content:[{type:'text',text:'### Result\n'+JSON.stringify(data)}]};
    };
    const input={groupUrl:'https://www.facebook.com/groups/123/',caption:'Content',verifiedPosted:true,attemptedAt:new Date(Date.now()-21*60000).toISOString()};
    assert.equal((await resolvePostLink(tool,input)).postUrl,'https://www.facebook.com/groups/123/posts/45/');
    timestamp=false;
    assert.equal((await resolvePostLink(tool,input)).status,'blocked');
    assert.equal((await engagePost(tool,input)).status,'blocked');
  }finally{await browser.close();}
});

test('Resolves and opens exact permalink before commenting, without another moderation scan',async()=>{
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage();const visits=[];
    const input={groupUrl:'https://www.facebook.com/groups/123/',caption:'Content',verifiedPosted:true,attemptedAt:new Date(Date.now()-21*60000).toISOString()};
    await page.route('https://www.facebook.com/**',r=>r.fulfill({contentType:'text/html',body:`<meta charset="utf-8"><main role="main"><section><h2>My post</h2><a href="https://www.facebook.com/groups/123/permalink/45/?ref=share">21 phút</a><div dir="auto">Content</div><button onclick="this.textContent='Bỏ thích'">Thích</button><input aria-label="Viết bình luận" onkeydown="if(event.key==='Enter'){const p=document.createElement('p');p.textContent=this.value;this.after(p);this.value=''}"></section></main>`}));
    const tool=async(name,args)=>{
      if(name==='browser_navigate'){visits.push(args.url);await page.goto(args.url);return {content:[]};}
      assert.ok(!args.code.includes('inspectPage'));
      const data=await (0,eval)('('+args.code+')')(page);
      return {content:[{type:'text',text:'### Result\n'+JSON.stringify(data)}]};
    };
    const resolved=await resolvePostLink(tool,input);
    assert.equal(resolved.postUrl,'https://www.facebook.com/groups/123/posts/45/');
    assert.equal(await page.getByText(FOLLOWUP_COMMENT,{exact:true}).count(),0);
    assert.equal((await engagePost(tool,{...input,postUrl:resolved.postUrl})).status,'done');
    assert.deepEqual(visits,['https://www.facebook.com/groups/123/my_posted_content/','https://www.facebook.com/groups/123/posts/45/']);
    assert.equal(await page.getByText(FOLLOWUP_COMMENT,{exact:true}).count(),1);
  }finally{await browser.close();}
});

test('Old identical content is rejected; only the matching send timestamp selects View in group',async()=>{
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage();let html='';
    await page.route('https://www.facebook.com/**',r=>r.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><main role="main">'+html+'</main>'}));
    const sent=new Date(Date.now()-51*60000).toISOString();
    const old=new Date(Date.now()-7*86400000).toISOString();
    const card=(id,time)=>`<section id="${id}"><h2>Long</h2>${time?`<time datetime="${time}"></time>`:''}<div dir="auto">Content</div><button>Xem trong nhóm</button></section>`;
    const input={groupUrl:'https://www.facebook.com/groups/123/',caption:'Content',attemptedAt:sent,submittedAt:sent};
    const read=async content=>{html=content;await page.goto(input.groupUrl+'my_posted_content/');return page.evaluate(findPostLink,input);};
    assert.equal((await read(card('old',old)+card('new',sent))).matchesSendTime,true);
    assert.equal(await page.locator('#new [data-recruit-view-group="true"]').count(),1);
    assert.equal(await page.locator('#old [data-recruit-view-group]').count(),0);
    assert.equal((await read(card('old',old))).status,'blocked');
    assert.equal((await read(card('missing',null))).status,'blocked');
    assert.equal((await read(card('one',sent)+card('two',sent))).status,'blocked');
    assert.equal((await page.evaluate(findPostLink,{...input,attemptedAt:null})).status,'blocked');
    html='<section><h2>Long</h2><a href="#time">1 giờ</a><div dir="auto">Content</div><button>Xem trong nhóm</button></section>';
    await page.goto(input.groupUrl+'my_posted_content/');
    assert.equal((await page.evaluate(findPostLink,{...input,attemptedAt:new Date(Date.now()-61*60000).toISOString(),submittedAt:null})).status,'blocked');
  }finally{await browser.close();}
});

test('Comment button reveals editor and aria-pressed Like is not toggled again',async()=>{
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage();
    const input={groupUrl:'https://www.facebook.com/groups/123/',postUrl:'https://www.facebook.com/groups/123/posts/45/',caption:'Content'};
    await page.route('https://www.facebook.com/**',r=>r.fulfill({contentType:'text/html',body:`<meta charset="utf-8"><article role="article"><div data-ad-preview="message">Content</div><button aria-pressed="true" onclick="throw Error('must not unlike')">Thích</button><button onclick="const b=document.createElement('input');b.setAttribute('aria-label','Bình luận dưới tên Recruiter');b.onkeydown=e=>{if(e.key==='Enter'){const p=document.createElement('p');p.textContent=b.value;b.after(p);b.value=''}};this.after(b)">Bình luận</button></article>`}));
    await page.goto(input.postUrl);
    assert.equal((await (0,eval)('('+interactionCode(input)+')')(page)).status,'done');
    assert.equal(await page.getByText(FOLLOWUP_COMMENT,{exact:true}).count(),1);
    assert.equal(await page.getByRole('button',{name:'Thích',exact:true}).getAttribute('aria-pressed'),'true');
  }finally{await browser.close();}
});

test('Local DOM: like own post once, comment exact text, skip existing comment and never unlike',async()=>{
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage();
    const input={postUrl:'https://www.facebook.com/groups/123/posts/45/',caption:'Content'};
    await page.route('https://www.facebook.com/**',r=>r.fulfill({contentType:'text/html',body:`<meta charset="utf-8"><article role="article"><div data-ad-preview="message">Content</div><button onclick="this.textContent='Bỏ thích';window.likes=(window.likes||0)+1">Thích</button><input aria-label="Viết bình luận" onkeydown="if(event.key==='Enter'){const p=document.createElement('p');p.textContent=this.value;this.after(p);this.value='';window.sends=(window.sends||0)+1}"></article>`}));
    await page.goto(input.postUrl);
    const act=(0,eval)('('+interactionCode(input)+')');
    assert.equal((await act(page)).comment,'sent');
    assert.equal(await page.getByText(FOLLOWUP_COMMENT,{exact:true}).count(),1);
    assert.equal((await act(page)).comment,'already_present');
    assert.deepEqual(await page.evaluate(()=>({likes:window.likes,sends:window.sends})),{likes:1,sends:1});
  }finally{await browser.close();}
});
