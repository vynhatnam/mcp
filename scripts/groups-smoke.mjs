import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
const root=path.resolve('.'),dir=await mkdtemp(path.join(os.tmpdir(),'recruit-groups-ui-'));
let browser,backend,frontend;
async function ready(url){for(let i=0;i<100;i++){try{if((await fetch(url)).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw new Error('Startup timeout');}
async function stop(child){if(child?.exitCode===null){const end=once(child,'exit');child.kill();await end;}}
try{
  backend=spawn(path.join(root,'backend/.venv/Scripts/python.exe'),['-m','uvicorn','backend.main:app','--host','127.0.0.1','--port','8141'],{cwd:root,env:{...process.env,RECRUIT_DATA_DIR:dir},stdio:'pipe'});
  frontend=spawn(process.execPath,[path.join(root,'frontend/node_modules/vite/bin/vite.js'),'--port','5181'],{cwd:path.join(root,'frontend'),stdio:'pipe'});
  await Promise.all([ready('http://127.0.0.1:8141/api/health'),ready('http://127.0.0.1:5181')]);
  browser=await chromium.launch({channel:'msedge',headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  // Route the isolated test UI to its isolated API. No requests reach the user's running app.
  await page.route('**/api/**',async route=>{const req=route.request(),url=new URL(req.url());const response=await fetch('http://127.0.0.1:8141'+url.pathname,{method:req.method(),...(req.method()==='GET'?{}:{headers:{'Content-Type':'application/json'},body:req.postData()})});await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});});
  await page.goto('http://127.0.0.1:5181/#groups');await page.locator('#addSavedGroup').click();
  await page.locator('#savedGroupForm [name=url]').fill('https://m.facebook.com/groups/vieclam/?ref=share');await page.locator('#savedGroupForm [name=name]').fill('Việc làm TP.HCM');await page.locator('#saveGroupButton').click();
  await page.locator('.saved-group-row').waitFor();assert.equal(await page.locator('.saved-group-row strong').innerText(),'Việc làm TP.HCM');
  await page.locator('#importGroups').click();await page.locator('[name=links]').fill('https://facebook.com/groups/vieclam/\nhttps://facebook.com/groups/second/');await page.locator('#saveGroupButton').click();await page.locator('#groupDialog').waitFor({state:'hidden'});assert.equal(await page.locator('.saved-group-row').count(),2);
  await page.locator('[data-nav=posts]').click();await page.locator('#newPost').click();
  assert.equal(await page.locator('[data-group-url]:checked').count(),0);
  const selected=page.locator('.group-option').filter({hasText:'Việc làm TP.HCM'}).locator('input');await selected.check();
  await page.locator('[name=caption]').fill('Bài viết dùng nhóm đã lưu.');
  await page.locator('#pickerAddGroup').click();await page.locator('#savedGroupForm [name=url]').fill('https://facebook.com/groups/third/');await page.locator('#savedGroupForm [name=name]').fill('Nhóm mới thêm');await page.locator('#saveGroupButton').click();await page.locator('#groupDialog').waitFor({state:'hidden'});
  assert.equal(await page.locator('[data-group-url]:checked').count(),1);assert.equal(await page.locator('.group-option').count(),3);assert.equal(await page.locator('[name=caption]').inputValue(),'Bài viết dùng nhóm đã lưu.');
  await page.locator('[name=status]').selectOption('pending_review');await page.locator('#savePostBtn').click();await page.locator('#detailDialog').waitFor({state:'visible'});assert.equal(await page.locator('.target-list .target').count(),1);assert.ok((await page.locator('.target-list .target a').innerText()).includes('Việc làm TP.HCM'));
  await page.locator('#detailDialog [data-close]').click();await page.reload();await page.locator('#newPost').click();assert.equal(await page.locator('.group-option').count(),3);assert.equal(await page.locator('[data-group-url]:checked').count(),0);
  await page.locator('#pickerSearch').fill('TP.HCM');await page.locator('#pickerSelectAll').click();assert.equal(await page.locator('[data-group-url]:checked').count(),1);await page.locator('#pickerClear').click();assert.equal(await page.locator('[data-group-url]:checked').count(),0);
  await page.locator('#editorDialog [data-close]').first().click();await page.locator('[data-nav=groups]').click();await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(errors,[]);
  console.log('Passed: save named group, bulk dedup, persistent library, choose only checked groups, names in review, inline add preserves content/selection, search/select/clear, mobile. No Facebook requests or posts.');
}finally{await browser?.close();await stop(frontend);await stop(backend);if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir())||!path.basename(dir).startsWith('recruit-groups-ui-'))throw new Error('Invalid cleanup target');await rm(dir,{recursive:true,force:true,maxRetries:15,retryDelay:200});}
