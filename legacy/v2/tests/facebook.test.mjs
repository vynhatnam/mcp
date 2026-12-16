import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { prepareCode, publishCode } from '../facebook.mjs';
const url = 'https://www.facebook.com/groups/123/';
test('Generated browser programs compile, content is data and text-only posts need no image', async () => {
  const caption = 'Tuyển dụng ` ${notCode}\n"; throw new Error("injected")';
  for (const code of [prepareCode({caption},url,null),prepareCode({caption},url,'D:\\image.png'), publishCode({caption},url,false), publishCode({caption},url,true)]) assert.equal(typeof vm.runInNewContext(`(${code})`), 'function');
  let clicks = 0;
  const dialog = { filter(){return this;}, last(){return this;}, locator(){return { first(){return this;}, innerText:async()=>caption };}, getByRole(){return { click:async()=>{clicks++;} };}, waitFor:async()=>{} };
  const page = { url:()=>url, getByText:()=>({ all:async()=>[] }), getByRole:()=>dialog, locator:()=>({}) };
  await vm.runInNewContext(`(${publishCode({caption},url,false)})`, { URL })(page); assert.equal(clicks,1);
  await assert.rejects(vm.runInNewContext(`(${publishCode({caption:'Different'},url,false)})`, { URL })(page)); assert.equal(clicks,1);
  page.url = () => 'https://www.facebook.com/groups/456/';
  await assert.rejects(vm.runInNewContext(`(${publishCode({caption},url,false)})`, { URL })(page)); assert.equal(clicks,1);
});
