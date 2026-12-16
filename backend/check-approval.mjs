import { inspectCode, resultData } from './moderation.mjs';

// Read-only status checks. Never clicks edit, delete, resubmit or publish.
export async function checkApproval(browserTool, input) {
  await browserTool('browser_navigate', {url:'https://www.facebook.com/me'});
  const own=resultData(await browserTool('browser_run_code',{code:'async(page) => ({ url: page.url() })'}));
  const inspect=async(ownContent=false)=>{
    await browserTool('browser_run_code',{code:`async(page) => {
      const cards=${ownContent ? "page.getByRole('main').last()" : "page.getByRole('article')"};
      for(let i=0;i<Math.min(await cards.count(),12);i++){
        const expand=cards.nth(i).getByRole('button',{name:/^(See more|Xem thêm)$/i});
        for(let j=0;j<12 && await expand.count();j++){
          if(!await expand.first().isVisible()) break;
          try { await expand.first().click({timeout:2000}); } catch { break; }
        }
      }
      return 'Expanded visible post text only';
    }`});
    return resultData(await browserTool('browser_run_code',{code:inspectCode({...input,authorUrl:own.url,ownContent})}));
  };
  await browserTool('browser_navigate',{url:input.postUrl||input.groupUrl});
  const first=await inspect();
  if(first.status!=='unknown'||/đăng nhập|xác minh Facebook/i.test(first.reason||''))return first;
  try {
    for(const route of ['my_pending_content/','my_declined_content/']){
      const url=new URL(route,input.groupUrl.endsWith('/')?input.groupUrl:input.groupUrl+'/').href;
      await browserTool('browser_navigate',{url});
      const observation=await inspect(true);
      if(observation.status!=='unknown'||/đăng nhập|xác minh Facebook/i.test(observation.reason||''))return observation;
    }
    return {status:'unknown',reason:'Chưa tìm thấy đầy đủ đúng bài trong mục Đang chờ hoặc Bị từ chối. Nhóm vẫn giữ khóa.'};
  } catch(error) {
    return {status:'unknown',reason:`Chưa đọc được mục trạng thái bài: ${error.message}. Nhóm vẫn giữ khóa.`};
  }
}

