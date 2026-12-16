import test from 'node:test';
import assert from 'node:assert/strict';
import { engagePost, interactionCode, FOLLOWUP_COMMENT } from '../engagement.mjs';

test('No write tool call without exact verified post identity',async()=>{
  const input={groupUrl:'https://www.facebook.com/groups/123/',postUrl:'https://www.facebook.com/groups/123/posts/45/',caption:'Content'};
  let writes=0;
  const tool=async(name,args)=>{
    if(args?.code?.includes('data-recruit-followup'))writes++;
    const data=args?.code?.includes('page.url()')?{url:'https://www.facebook.com/profile.php?id=1'}:{status:'unknown'};
    return {content:[{type:'text',text:'### Result\n'+JSON.stringify(data)}]};
  };
  await assert.rejects(()=>engagePost(tool,{...input,postUrl:'https://www.facebook.com/groups/999/posts/45/'}));
  await assert.rejects(()=>engagePost(tool,input));
  assert.equal(writes,0);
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
