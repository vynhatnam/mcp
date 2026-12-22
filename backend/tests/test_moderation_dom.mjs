import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { inspectCode, resultData } from '../moderation.mjs';
import { checkApproval } from '../check-approval.mjs';
test('Automatic review leaves active login and verification pages untouched', async () => {
  for (const [path, form] of [['/', true], ['/checkpoint/', false], ['/login/', false]]) {
    const tool = async (action, { code }) => {
      assert.equal(action, 'browser_run_code');
      const page = { url: () => 'https://www.facebook.com' + path, locator: () => ({count: async () => Number(form)}) };
      const result = await vm.runInNewContext('(' + code + ')')(page);
      return {content:[{type:'text',text:'### Result\n' + JSON.stringify(result)}]};
    };
    assert.equal((await checkApproval(tool, {automatic:true})).status, 'login_required');
  }
});
const input={caption:'Tuyển kỹ sư\nEmail: hr@example.com',groupUrl:'https://www.facebook.com/groups/123/',attemptedAt:'2027-01-01T10:00:00Z',authorUrl:'https://www.facebook.com/recruiter'};
function fixture({text=input.caption,author=input.authorUrl,stamp='2027-01-01T10:00:02Z',pending=false,article=true}={}){
  const visible={getClientRects:()=>[{}]};
  const row={...visible,innerText:text+(pending?' Chờ phê duyệt':''),querySelectorAll(selector){
    if(selector.includes('data-ad-preview'))return [{...visible,innerText:text}];
    if(selector.includes('h2 a'))return [{...visible,href:author}];
    if(selector==='a[href]')return [{href:'https://www.facebook.com/groups/123/posts/45/'}];
    if(selector.includes('time[datetime]'))return [{hasAttribute:()=>false,getAttribute:()=>stamp}];
    if(selector.includes('role="button"'))return ['Thích','Bình luận'].map(name=>({...visible,innerText:name,getAttribute:()=>name}));
    return [];
  }};
  return {URL,location:{href:input.groupUrl,pathname:'/groups/123/'},document:{querySelector:()=>null,querySelectorAll:()=>article?[row]:[]}};
}
async function run(options={},overrides={}){
  const code=inspectCode({...input,...overrides});const env=fixture(options);
  return vm.runInNewContext(`(${code})`,env)({evaluate:async(fn,arg)=>fn(arg)});
}
test('Full content/author/time/permalink and live discussion unlock, explicit pending does not',async()=>{
  assert.equal((await run()).status,'approved');assert.equal((await run({pending:true})).status,'pending');
});
test('Old same-text article, other author, truncation, absent article or wrong known permalink never approve',async()=>{
  for(const options of [{stamp:'2026-01-01T10:00:00Z'},{author:'https://www.facebook.com/other'},{text:'Tuyển kỹ sư…'},{article:false}])assert.equal((await run(options)).status,'unknown');
  assert.equal((await run({},{postUrl:'https://www.facebook.com/groups/123/posts/99/'})).status,'unknown');
});
test('MCP structured result parsing',()=>{
  assert.equal(resultData({content:[{type:'text',text:'### Result\n{"status":"pending"}\n### Ran Playwright code\ncode'}]}).status,'pending');
  assert.throws(()=>resultData({content:[]}));
});

async function ownView({pending=true,text=input.caption,count=1,group='123',tab=true}={}){
  const visible={getClientRects:()=>[{}]};
  const message={...visible,innerText:text};
  const row={...visible,innerText:text,querySelectorAll:selector=>selector.includes('[dir="auto"]')?[message]:pending?[{...visible,innerText:'Đang chờ duyệt'}]:[]};
  const context={URL,location:{href:`https://www.facebook.com/groups/${group}/your_content/`,pathname:`/groups/${group}/your_content/`},document:{querySelector:()=>null,querySelectorAll:selector=>selector.includes('[role="tab"]')?(tab?[{...visible,innerText:'Đang chờ duyệt (1)'}]:[]):Array.from({length:count},()=>row)}};
  return vm.runInNewContext(`(${inspectCode({...input,ownContent:true})})`,context)({evaluate:async(fn,arg)=>fn(arg)});
}
test('Own pending view identifies exact caption without public link or machine timestamp',async()=>{
  const result=await ownView();assert.equal(result.status,'pending');assert.equal(result.evidence,'own_content_pending');assert.equal(result.postUrl,undefined);
});
test('Own view never approves and does not infer pending for truncated, duplicate or unlabeled content',async()=>{
  for(const option of [{text:'Tuyển kỹ sư…'},{count:2},{pending:false,tab:false}])assert.equal((await ownView(option)).status,'unknown');
  assert.notEqual((await ownView({group:'999'})).status,'pending');
});
test('Read workflow visits all four categories even after finding pending content',async()=>{
  const visits=[];let reads=0;
  const tool=async(name,args)=>{
    if(name==='browser_navigate'){visits.push(args.url);return {content:[]};}
    let data;
    if(args.code.includes('function findPostLink'))data={};
    else if(args.code.includes('({ url: page.url() })'))data={url:input.authorUrl};
    else if(args.code.includes('await page.evaluate'))data=++reads===1?{status:'pending',evidence:'own_content_pending',groupUrl:input.groupUrl}:{status:'unknown'};
    else data='Read-only expansion';
    return {content:[{type:'text',text:'### Result\n'+JSON.stringify(data)}]};
  };
  const result=await checkApproval(tool,input);assert.equal(result.status,'pending');assert.deepEqual(visits,['https://www.facebook.com/me',...['pending','posted','declined','removed'].map(s=>input.groupUrl+'my_'+s+'_content/')]);
});

test('Read workflow checks declined content when pending view has no matching post',async()=>{
  const visits=[];let reads=0;
  const tool=async(name,args)=>{
    if(name==='browser_navigate'){visits.push(args.url);return {content:[]};}
    const data=args.code.includes('function findPostLink')?{}:args.code.includes('({ url: page.url() })')?{url:input.authorUrl}:args.code.includes('await page.evaluate')?(++reads===3?{status:'rejected',evidence:'own_content_rejected',groupUrl:input.groupUrl}:{status:'unknown'}):'expanded';
    return {content:[{type:'text',text:'### Result\n'+JSON.stringify(data)}]};
  };
  assert.equal((await checkApproval(tool,input)).status,'rejected');
  assert.equal(visits.at(-1),input.groupUrl+'my_removed_content/');
});

test('Matching content across categories is ambiguous rather than approved',async()=>{
  let reads=0;
  const tool=async(name,args)=>{
    if(name==='browser_navigate')return {content:[]};
    const data=args.code.includes('function findPostLink')?{matchesSendTime:true}:args.code.includes('({ url: page.url() })')?{url:input.authorUrl}:args.code.includes('await page.evaluate')?(++reads<=2?{status:reads===1?'pending':'approved'}:{status:'unknown'}):'expanded';
    return {content:[{type:'text',text:'### Result\n'+JSON.stringify(data)}]};
  };
  assert.equal((await checkApproval(tool,input)).status,'unknown');
});

test('Real DOM: category routes match full emoji caption without article roles, but never navigation counts, duplicates or truncation',async()=>{
  const { chromium }=await import('playwright');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try {
    const page=await browser.newPage();
    const caption='🚀 Tuyển kỹ sư\n📍 TP.HCM\nEmail: hr@example.com';
    let body='';
    await page.route('https://www.facebook.com/**',route=>route.fulfill({contentType:'text/html',body}));
    const message='<div dir="auto"><img alt="🚀"> Tuyển kỹ sư<br><img alt="📍"> TP.HCM<br>Email: hr@example.com</div>';
    // Execute the same generated MCP code against a real local DOM fixture.
    const inspect=async(route,html)=>{
      body='<meta charset="utf-8"><nav>Bị từ chối · 1</nav><main role="main">'+html+'</main>';
      await page.goto('https://www.facebook.com/groups/123/'+route);
      return (0,eval)('('+inspectCode({...input,caption,ownContent:true})+')')(page);
    };
    assert.equal((await inspect('my_declined_content?orderby=NEWEST_FIRST',message)).status,'rejected');
    assert.equal((await inspect('my_pending_content/',message)).status,'pending');
    for(const html of ['',message+message,'<div dir="auto">🚀 Tuyển kỹ sư…</div>'])assert.equal((await inspect('my_declined_content/',html)).status,'unknown');
    assert.equal((await inspect('my_posted_content/',message)).status,'approved');
    const linked='<section><h2>Recruiter</h2><a href="https://www.facebook.com/groups/123/posts/45/">Time</a>'+message+'</section>';
    assert.equal((await inspect('my_posted_content/',linked)).postUrl,'https://www.facebook.com/groups/123/posts/45/');
    assert.equal((await inspect('my_removed_content/',message)).status,'removed');
  } finally {await browser.close();}
});
