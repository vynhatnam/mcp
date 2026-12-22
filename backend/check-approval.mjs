import { inspectCode, resultData } from './moderation.mjs';

// Read-only status checks. Never clicks edit, delete, resubmit or publish.
export async function checkApproval(browserTool, input) {
  if (input.automatic) {
    // Leave an interactive sign-in or verification screen untouched.
    const current = resultData(await browserTool('browser_run_code', {code: `async page => ({
      signingIn: /facebook[.]com[/](login|checkpoint|two_step_verification|recover|auth_platform)/i.test(page.url())
        || await page.locator('input[type="password"]:visible').count() > 0
    })`}));
    if (current.signingIn) return {status: 'login_required'};
  }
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
  try {
    const found=[];
    for(const route of ['my_pending_content/','my_posted_content/','my_declined_content/','my_removed_content/']){
      const url=new URL(route,input.groupUrl.endsWith('/')?input.groupUrl:input.groupUrl+'/').href;
      await browserTool('browser_navigate',{url});
      let observation=await inspect(true);
      if(/đăng nhập|xác minh Facebook/i.test(observation.reason||''))return {status:'unknown',reason:observation.reason};
      if(observation.status!=='unknown')found.push(observation);
    }
    if(found.length===1)return found[0];
    if(found.length>1)return {status:'unknown',reason:'Có bài trùng nội dung ở nhiều mục trạng thái Facebook; chưa xác định được đúng bài. Không đổi trạng thái đã xác minh.'};
    return {status:'unknown',reason:'Đã kiểm tra cả 4 mục Đang chờ, Đã đăng, Bị từ chối, Đã gỡ nhưng chưa nhận diện đủ nội dung đúng bài. Không suy đoán trạng thái.'};
  } catch(error) {
    return {status:'unknown',reason:`Chưa đọc được mục trạng thái bài: ${error.message}. Nhóm vẫn giữ khóa.`};
  }
}

