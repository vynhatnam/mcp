// Local mocked UI only; no app server, Facebook session or real data writes.
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const page=await browser.newPage();
  const writes=[];
  await page.route('http://127.0.0.1:5199/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path.startsWith('/api/')){
      writes.push({path,body:route.request().postData()});
      if(path==='/api/groups/categories/assign'){
        const payload=JSON.parse(route.request().postData());
        await page.evaluate(payload=>window.items.filter(g=>payload.groupIds.includes(g.id)).forEach(g=>g.categories=[...new Set([...(g.categories||[]),payload.name])]),payload);
        return route.fulfill({contentType:'application/json',body:JSON.stringify({category:payload.name,count:payload.groupIds.length})});
      }
      const data=path.endsWith('/preview')?{total:3,duplicates:1,skipped:1,categories:{'Quận 9':2,'Cơ khí':1},entries:[{name:'Test'}]}:path.endsWith('/import')?{total:3,created:3,updated:0}:{};
      return route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
    }
    if(['/groups.js','/api.js','/posting-policy.js'].includes(path))return route.fulfill({contentType:'text/javascript',body:(await readFile('frontend/src'+path,'utf8')).replace("'./api'","'./api.js'")});
    return route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><main id="content"></main><dialog id="editorDialog"><form id="postForm"><label>Groups<textarea name="groupUrls"></textarea><small>Links</small></label><div class="form-row"><div class="posting-policy-label"><small>Policy</small></div></div></form></dialog>'});
  });
  await page.goto('http://127.0.0.1:5199/');
  await page.evaluate(async()=>{
    window.mod=await import('/groups.js');
    window.items=[
      {id:'1',name:'Q9 locked',url:'https://www.facebook.com/groups/1/',active:true,categories:['Quận 9']},
      {id:'2',name:'Q9 mechanical',url:'https://www.facebook.com/groups/2/',active:true,categories:['Quận 9','Cơ khí']},
      {id:'3',name:'Mechanical',url:'https://www.facebook.com/groups/3/',active:true,categories:['Cơ khí']},
      {id:'4',name:'Other',url:'https://www.facebook.com/groups/4/',active:true},
    ];
    window.mod.configureGroups(window.items,{run:async f=>f(),refresh:async()=>window.mod.renderGroups(),notify:()=>{},locks:[{url:window.items[0].url,status:'submitting'}]});
    window.mod.renderGroups();
  });
  assert.equal(await page.locator('#groupRows .saved-group-row').count(),4);
  assert.deepEqual(await page.locator('#groupRows .saved-group-icon').allTextContents(),['1','2','3','4']);
  await page.locator('#groupCategory').selectOption('Quận 9');
  assert.equal(await page.locator('#groupRows .saved-group-row').count(),2);
  assert.deepEqual(await page.locator('#groupRows .saved-group-icon').allTextContents(),['1','2']);
  await page.evaluate(()=>window.mod.renderGroups());
  assert.equal(await page.locator('#groupCategory').inputValue(),'Quận 9');
  assert.equal(await page.locator('#groupRows .saved-group-row').count(),2);
  await page.locator('[data-group-edit="2"]').click();
  assert.equal(await page.locator('#savedGroupForm [name="categories"]').inputValue(),'Quận 9, Cơ khí');
  await page.locator('#savedGroupForm [name="categories"]').fill('Cơ khí');
  await page.locator('#saveGroupButton').click();
  await page.waitForFunction(()=>!document.getElementById('groupDialog').open);
  assert.equal(JSON.parse(writes.find(w=>w.path==='/api/groups/2').body).categories,'Cơ khí');
  await page.locator('[data-mark-group="1"]').check();
  await page.locator('#groupCategory').selectOption('Cơ khí');
  await page.locator('[data-mark-group="3"]').check();
  assert.match(await page.locator('#markedGroupCount').textContent(),/2 nhóm/);
  await page.evaluate(()=>window.mod.renderGroups());
  assert.equal(await page.locator('[data-mark-group="3"]').isChecked(),true);
  await page.locator('#assignGroupCategory').click();
  await page.locator('#assignGroupCategoryForm [name="name"]').fill('Kỹ thuật');
  await page.locator('#assignGroupCategoryForm button[type="submit"]').click();
  await page.waitForFunction(()=>!document.getElementById('groupCategoryDialog').open);
  assert.equal(await page.locator('#groupCategory').inputValue(),'Kỹ thuật');
  assert.equal(await page.locator('#groupRows .saved-group-row').count(),2);
  const assigned=JSON.parse(writes.find(w=>w.path==='/api/groups/categories/assign').body);
  assert.deepEqual(assigned.groupIds.sort(),['1','3']);
  assert.equal(assigned.name,'Kỹ thuật');
  assert.match(await page.locator('#markedGroupCount').textContent(),/0 nhóm/);
  await page.locator('#groupCategory').selectOption('Quận 9');
  await page.evaluate(()=>{window.mod.attachGroupPicker(document.getElementById('postForm'));document.getElementById('editorDialog').showModal();});
  await page.evaluate(async()=>{window.policy=await import('/posting-policy.js');window.policy.attachPostingSettings(document.getElementById('postForm'),{scheduleMode:'batch',batchSize:4,batchPauseMinutes:45,intervalMinutes:5,dailyLimit:40});});
  assert.equal(await page.locator('[name="scheduleMode"]').inputValue(),'batch');
  assert.equal(await page.locator('[name="intervalMinutes"]').inputValue(),'5');
  assert.equal(await page.locator('#batchSettings').getAttribute('hidden'),null);
  const description=await page.evaluate(()=>window.policy.policyDescription(window.policy.formPolicy(document.getElementById('postForm'),12)));
  assert.match(description,/4 nhóm\/đợt/);assert.match(description,/45 phút/);assert.match(description,/40 lượt/);
  await page.locator('[name="scheduleMode"]').selectOption('once');
  assert.notEqual(await page.locator('#batchSettings').getAttribute('hidden'),null);
  await page.locator('#pickerCategory').selectOption('Quận 9');
  assert.equal(await page.locator('.group-option:not([hidden])').count(),2);
  await page.locator('#pickerSelectAll').click();
  assert.deepEqual(await page.evaluate(()=>window.mod.selectedGroups(document.getElementById('postForm'))),['https://www.facebook.com/groups/2/']);
  await page.locator('#pickerCategory').selectOption('Cơ khí');
  assert.equal(await page.locator('.group-option:not([hidden])').count(),2);
  await page.locator('#pickerSelectAll').click();
  assert.equal((await page.evaluate(()=>window.mod.selectedGroups(document.getElementById('postForm')))).length,2);
  await page.evaluate(()=>document.getElementById('editorDialog').close());
  await page.locator('#importExcel').click();
  await page.locator('#groupExcelFile').setInputFiles({name:'groups.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from('mock upload')});
  await page.locator('#confirmExcelGroups').waitFor({state:'visible'});
  await page.waitForFunction(()=>!document.getElementById('confirmExcelGroups').disabled);
  assert.match(await page.locator('#excelGroupPreview').innerText(),/3 nhóm hợp lệ/);
  assert.equal(writes.some(w=>w.path.endsWith('/import')),false);
  await page.locator('#confirmExcelGroups').click();
  await page.waitForFunction(()=>!document.getElementById('excelGroupDialog').open);
  assert.equal(writes.filter(w=>w.path.endsWith('/import')).length,1);
  assert.equal(writes.some(w=>w.path.includes('/posts')),false);
  console.log('PASS: category filters persist; locked groups excluded; picker selects visible category only; Excel preview before save; no posting.');
}finally{await browser.close();}
