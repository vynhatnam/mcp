// Fixed application code; user content is serialized only as data.
export function groupNameCode(url) {
  return `async (page) => {
    const expected = new URL(${JSON.stringify(url)});
    const sameGroup = actual => actual.origin === expected.origin &&
      actual.pathname.replace(/\\/$/, '') === expected.pathname.replace(/\\/$/, '');
    const current = new URL(page.url());
    if (/^\\/(login|checkpoint|two_step_verification)(\\b|_)/i.test(current.pathname)) return { problem: 'login' };
    if (!sameGroup(current)) return { problem: 'redirect' };
    const headings = page.getByRole('heading', {level: 1}).filter({visible: true});
    await headings.first().waitFor({timeout: 5000}).catch(() => {});
    const names = new Set();
    for (const heading of await headings.all()) {
      const link = await heading.evaluate(el => (el.closest('a[href]') || el.querySelector('a[href]'))?.href);
      if (link && !sameGroup(new URL(link))) continue;
      const name = (await heading.innerText()).trim();
      if (!name || /^(Facebook|Nội dung của bạn|Quản lý trang cá nhân|Your content|Manage profile)$/i.test(name)) continue;
      if (/^(Đăng nhập|Log in)( (vào |to )?Facebook)?$/i.test(name)) return {problem: 'login'};
      if (/^(Trang này hiện không|Bạn hiện không|Nội dung này hiện không|This (page|content) isn't available)/i.test(name)) continue;
      names.add(name);
    }
    if (!sameGroup(new URL(page.url()))) return {problem: 'redirect'};
    if (names.size !== 1) return {problem: 'unavailable'};
    return {name: [...names][0]};
  }`;
}

function preflight(url) {
  return `{
    if (/^\\/(login|checkpoint|two_step_verification)/i.test(new URL(page.url()).pathname) || await page.locator('input[type="password"]:visible').count()) throw new Error('Cần đăng nhập hoặc xác minh Facebook.');
    const unavailable = page.getByText(/bạn không thể đăng (?:bài )?(?:trong|vào|lên) nhóm này|you can.t post in this group|this group isn.t available|nhóm này hiện không khả dụng/i);
    for (const item of await unavailable.all()) if (await item.isVisible()) throw new Error('GROUP_UNAVAILABLE: Không thể đăng trong nhóm này.');
    if (new URL(page.url()).pathname.replace(/\\/$/, '') !== new URL(${JSON.stringify(url)}).pathname.replace(/\\/$/, '')) throw new Error('Chưa vào đúng nhóm. Hãy đăng nhập và kiểm tra quyền đăng.');
    const warning = page.getByText(/temporarily blocked|you can.t post|we limit how often|tạm thời bị chặn|bạn đã bị chặn|bạn không thể đăng|chúng tôi hạn chế tần suất|tài khoản của bạn bị hạn chế/i);
    for (const item of await warning.all()) if (await item.isVisible()) throw new Error('Facebook hiển thị hạn chế. Hàng chờ dừng để bạn kiểm tra.');
  }`;
}
export function prepareCode(draft, url, imagePath) {
  return `async (page) => {
    ${preflight(url)}
    await page.getByRole('button', { name: /Viết gì đó|Write something|Bạn viết gì đi/ }).first().click();
    const dialog = page.getByRole('dialog').filter({ has: page.locator('[contenteditable="true"][role="textbox"]') }).last();
    await dialog.waitFor();
    await dialog.locator('[contenteditable="true"][role="textbox"]').first().fill(${JSON.stringify(draft.caption)});
    ${imagePath ? `if (!await dialog.locator('input[type="file"]').count()) await dialog.getByRole('button', { name: /Ảnh\\/video|Photo\\/video/i }).first().click();
    await dialog.locator('input[type="file"]').first().setInputFiles(${JSON.stringify(imagePath)});` : ''}
    return 'Đã chuẩn bị nội dung trong đúng nhóm.';
  }`;
}
export function publishCode(draft, url, hasImage) {
  return `async (page) => {
    ${preflight(url)}
    const dialog = page.getByRole('dialog').filter({ has: page.locator('[contenteditable="true"][role="textbox"]') }).last();
    const text = await dialog.locator('[contenteditable="true"][role="textbox"]').first().innerText();
    if (text.trim() !== ${JSON.stringify(draft.caption.trim())}) throw new Error('Nội dung Facebook khác bản được duyệt.');
    ${hasImage ? `if (!await dialog.locator('img[src^="blob:"]').count()) throw new Error('Chưa xác nhận được ảnh đính kèm.');` : ''}
    await dialog.getByRole('button', { name: /^(Đăng|Post)$/ }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 15000 });
    ${preflight(url)}
    return 'Đã gửi; bài có thể đang chờ quản trị viên duyệt.';
  }`;
}
