import asyncio
import copy
from datetime import datetime, timedelta, timezone
from pathlib import Path
from .domain import approved, duplicates, now_iso, parse_time, revision, require_group_available
from .posting_policy import INTERVAL_MINUTES, VIETNAM, daily_used, daily_limit, plan_next, posting_mode
from .moderation import apply_observation, canonical_post_url


class Service:
    def __init__(self, store, browser):
        self.store = store
        self.browser = browser
        self.lock = asyncio.Lock()
        self.browser_busy = False
        self.task = None
        self.queue = {"postId": None, "running": False, "inFlight": False, "currentUrl": None,
                      "nextAt": None, "message": "Chưa chạy hàng chờ."}
        for post in store.posts:
            post.setdefault('intervalMinutes', INTERVAL_MINUTES)
            post['postingMode'] = posting_mode(post)
            post.setdefault("scheduledAt", None)
            for target in post["targets"]:
                # The old 5s wait ran after Like and strictly before the comment editor.
                if (target.get('engagementStatus') == 'uncertain'
                        and target.get('engagementSelection') == 'first_posted'
                        and target.get('engagementOpenedVia') == 'view_in_group'
                        and 'TimeoutError: page.waitForFunction: Timeout 5000ms exceeded.' in target.get('engagementNote', '')):
                    target.update(engagementStatus='waiting', commentOnly=True,
                                  engagementNote='Đã bấm Thích. Chờ kiểm tra lại bài để tiếp tục bình luận.')
                if target.get('engagementStatus') == 'uncertain' and 'Chưa xác minh được đúng tác giả, nội dung, thời điểm và mã bài để tương tác.' in target.get('engagementNote', ''):
                    # Old worker failed at its preflight before any click or comment.
                    target.update(engagementStatus='waiting', engagementNote='Chờ quét Đã đăng để mở đúng bài và tương tác.')
                if target.get('engagementStatus') == 'started':
                    target.update(engagementStatus='uncertain', engagementNote='Ứng dụng dừng giữa lượt tương tác. Không tự thích/bình luận lại; hãy kiểm tra bài trên Facebook.')
                if target["status"] == "submitting":
                    target["status"] = "uncertain"
                    target["error"] = "Ứng dụng dừng giữa lần gửi. Kiểm tra cả bài chờ duyệt trước khi xác nhận."
            if post["status"] == "scheduled" and parse_time(post["scheduledAt"]) <= datetime.now(timezone.utc):
                post.update(status="approved", scheduledAt=None, scheduleRevision=None, dispatchSlot=None,
                            note="Lịch đã qua khi máy chủ tắt. Bạn cần cho phép chạy lại.")
        store.save()

    def running_post(self, id):
        return self.queue["postId"] == id and (self.queue["running"] or self.queue["inFlight"])

    def editable(self, post):
        if self.running_post(post["id"]) or any(t["status"] in {"submitting", "submitted", "uncertain"} for t in post["targets"]):
            raise ValueError("Bài đã bắt đầu gửi hoặc đang chạy. Hãy nhân bản để tạo phiên bản mới.")

    def stop(self, message):
        self.queue.update(running=False, nextAt=None, message=message)

    def next_allowed(self, post):
        return self.next_plan(post).when

    def next_plan(self, post, earliest=None):
        return plan_next(self.store.posts, post, earliest or datetime.now(timezone.utc),
                         self.queue.get('dispatchSlot'), immediate=post.get('dispatchImmediately', False))

    def park(self, post, plan):
        post.update(status='scheduled', scheduledAt=plan.when.isoformat(), scheduleRevision=revision(post), dispatchSlot=plan.slot)
        self.stop('Đang chờ thời điểm đăng tiếp theo theo cấu hình của bài.')
        self.queue.update(postId=post['id'], nextAt=plan.when.isoformat(), dispatchSlot=None)

    def check_start(self, post):
        approved(post)
        if post.get("mode") == "demo":
            raise ValueError("Bản mẫu cũ không dùng để đăng. Hãy tạo bài mới.")
        if self.queue["running"] or self.queue["inFlight"] or self.browser_busy:
            raise ValueError("Một hàng chờ hoặc thao tác trình duyệt khác đang chạy.")
        if any(t["status"] == "uncertain" for t in post["targets"]):
            raise ValueError("Có nhóm chưa rõ kết quả. Hãy kiểm tra và xác nhận trước.")
        remaining = [t for t in post["targets"] if t["status"] in {"pending", "failed"}]
        if not remaining:
            raise ValueError("Không còn nhóm cần gửi.")
        for target in remaining:
            require_group_available(self.store.posts, target['url'])
        if any(duplicates(self.store.posts, post, t["url"]) for t in remaining):
            raise ValueError("Nội dung này đã gửi trong cùng nhóm trong 24 giờ hoặc chưa rõ kết quả. Đã chặn đăng trùng.")

    def start_post(self, post, *, immediate=False):
        self.check_start(post)
        now = datetime.now(timezone.utc)
        plan = plan_next(self.store.posts, post, now, post.get('dispatchSlot'), immediate=immediate)
        post['dispatchImmediately'] = immediate
        post['scheduleRequestedAt'] = None
        waits_for_slot = not immediate and posting_mode(post) == 'automatic'
        if (plan.when - now).total_seconds() > 60 and (waits_for_slot or plan.when.astimezone(VIETNAM).date() != now.astimezone(VIETNAM).date()):
            self.park(post, plan)
            self.store.save()
            return
        post.update(status="approved", scheduledAt=None, scheduleRevision=None, note=None)
        self.queue.update(postId=post["id"], running=True, inFlight=False, currentUrl=None,
                          nextAt=plan.when.isoformat(), dispatchSlot=plan.slot, message="Đang chờ đến lượt gửi.")
        self.store.save()

    async def tick(self):
        async with self.lock:
            if self.browser_busy or self.queue["inFlight"]:
                return
            now = datetime.now(timezone.utc)
            if not self.queue["running"]:
                scheduled = sorted((p for p in self.store.posts if not p.get('deletedAt') and p["status"] == "scheduled" and parse_time(p["scheduledAt"]) <= now), key=lambda p: p["scheduledAt"])
                if not scheduled:
                    return
                post = scheduled[0]
                try:
                    if post.get("scheduleRevision") != revision(post):
                        raise ValueError("Bản đã lên lịch khác bản được duyệt.")
                    self.start_post(post, immediate=post.get('dispatchImmediately', False))
                except ValueError as error:
                    post.update(status="approved", scheduledAt=None, scheduleRevision=None, note=str(error))
                    self.store.save()
                    return
                if not self.queue['running']:
                    return
            post = self.store.find(self.queue["postId"])
            if now < parse_time(self.queue["nextAt"]):
                return
            target = next((t for t in post["targets"] if t["status"] in {"pending", "failed"}), None)
            if not target:
                self.stop("Đã xử lý hết danh sách nhóm.")
                return
            try:
                approved(post)
                require_group_available(self.store.posts, target['url'])
                if duplicates(self.store.posts, post, target["url"]):
                    raise ValueError("Đã chặn nội dung trùng tại nhóm nhận bài.")
            except ValueError as error:
                self.stop(str(error))
                return
            self.queue.update(inFlight=True, currentUrl=target["url"], nextAt=None, message="Đang chuẩn bị bài trong nhóm.")
        await self.process(post, target)

    async def process(self, post, target):
        click_possible = False
        try:
            image = str(self.store.folder / post["image"]) if post.get("image") else None
            await self.browser.call("prepare", post=copy.deepcopy(post), url=target["url"], imagePath=image)
            async with self.lock:
                if not self.queue["running"]:
                    return
                approved(post)
                require_group_available(self.store.posts, target['url'])
                plan = self.next_plan(post)
                if plan.slot != self.queue.get('dispatchSlot') or daily_used(self.store.posts, datetime.now(timezone.utc).astimezone(VIETNAM).date()) >= daily_limit(post):
                    self.park(post, plan)
                    self.store.save()
                    return
                target.update(status="submitting", attemptedAt=datetime.now(timezone.utc).isoformat(), error=None, dispatchSlot=self.queue.get('dispatchSlot'))
                self.store.save()
                click_possible = True
                self.queue["message"] = "Đang gửi bản đã duyệt."
            result = await self.browser.call("publish", post=copy.deepcopy(post), url=target["url"])
            observation = result.get('data') if isinstance(result, dict) else None
            async with self.lock:
                previous_approval = target.get('facebookApproval')
                target.update(status="submitted", submittedAt=datetime.now(timezone.utc).isoformat(), facebookApproval='pending')
                if isinstance(observation, dict):
                    apply_observation(target, observation)
                if all(t["status"] == "submitted" for t in post["targets"]):
                    post.update(status="published", publishedAt=datetime.now(timezone.utc).isoformat())
                    self.stop("Đã gửi hết danh sách. Bài có thể đang chờ quản trị viên duyệt.")
                self.trigger_engagement(post, target, previous_approval)
                self.store.save()
                if target.get('engagementTriggeredAt'):
                    await self.engage_approved(post, target)
        except Exception as error:
            async with self.lock:
                target.update(status="uncertain" if click_possible else "failed", error=str(error))
                self.stop("Chưa rõ kết quả. Kiểm tra nhóm trước khi tiếp tục." if click_possible else f"Đã dừng: {error}")
                post["note"] = self.queue["message"]
                self.store.save()
        finally:
            async with self.lock:
                self.queue.update(inFlight=False, currentUrl=None)
                if self.queue["running"]:
                    plan = self.next_plan(post)
                    if plan.slot != self.queue.get('dispatchSlot') or (plan.when - datetime.now(timezone.utc)).total_seconds() > 1800:
                        self.park(post, plan)
                        self.store.save()
                    else:
                        self.queue.update(nextAt=plan.when.isoformat(), message='Đang chờ nhóm/đợt tiếp theo theo thời gian bạn đặt.')

    async def check_approval(self, post_id, url, automatic=False):
        async with self.lock:
            if self.queue['running'] or self.queue['inFlight'] or self.browser_busy:
                if automatic:
                    return
                raise ValueError('Tạm dừng hàng chờ và đợi thao tác hiện tại xong trước khi kiểm tra trạng thái.')
            post = next((p for p in self.store.posts if p['id'] == post_id), None)
            target = next((t for t in post['targets'] if t['url'] == url), None) if post else None
            if target is None or target['status'] not in {'submitted', 'uncertain'}:
                raise ValueError('Chỉ kiểm tra bài đã gửi hoặc chưa rõ kết quả gửi.')
            # A manual check can finish between polling and acquiring this lock.
            if automatic and target.get('engagementStatus') == 'done':
                return
            previous_approval = target.get('facebookApproval')
            self.browser_busy = True
            request = dict(url=url, caption=post['caption'], attemptedAt=target.get('attemptedAt'), submittedAt=target.get('submittedAt'), postUrl=target.get('facebookPostUrl'))
            observation_started = now_iso()
        try:
            result = await self.browser.call('checkApproval', **request)
            observation = (result or {}).get('data') or {'status':'unknown', 'reason':'MCP chưa trả về bằng chứng trạng thái.'}
        except Exception as error:
            observation = {'status':'unknown', 'reason':str(error)}
        async with self.lock:
            # A concurrent user confirmation must not be reverted by a stale read.
            if not (target.get('facebookApprovalSource') == 'user_confirmation' and target.get('facebookApprovedAt', '') > observation_started):
                apply_observation(target, observation)
            if not post.get('deletedAt') and all(t['status']=='submitted' for t in post['targets']):
                post.update(status='published', publishedAt=post.get('publishedAt') or now_iso())
            self.trigger_engagement(post, target, previous_approval)
            self.store.save()
            try:
                if observation.get('status') == 'approved':
                    await self.engage_approved(post, target)
            finally:
                self.browser_busy = False
            return copy.deepcopy(target)

    def trigger_engagement(self, post, target, previous_approval):
        if post.get('deletedAt') or target.get('facebookApproval') != 'approved' or target.get('facebookApprovalSource') != 'mcp_observation':
            return
        if target.get('engagementTriggeredAt') or target.get('engagementStatus') in {'started', 'done', 'uncertain'}:
            return
        # Also resume one verified legacy post that never reached the action step.
        target.update(engagementTriggeredAt=now_iso(), engagementTriggeredFrom=previous_approval or 'unverified', engagementSelection='first_posted', engagementStatus='queued',
                      engagementNote='Đã đăng thành công. Đang mở bài đầu tiên trong mục Đã đăng theo thứ tự Mới nhất trước.')

    async def engage_approved(self, post, target):
        # Caller holds the service lock. Persist intent before any browser write.
        # An interrupted/uncertain attempt is never retried automatically.
        if post.get('deletedAt') or target.get('facebookApproval') != 'approved':
            return
        if target.get('approvalCheckStatus') != 'approved' or target.get('facebookApprovalSource') != 'mcp_observation':
            return
        link = target.get('facebookPostUrl')
        selection = target.get('engagementSelection', 'send_time')
        opened_token = None
        if target.get('engagementStatus') in {'started', 'done', 'uncertain'}:
            return
        if selection == 'first_posted' or not link or target.get('facebookPostBinding') != 'send_time' or target.get('facebookPostAttemptedAt') != target.get('attemptedAt'):
            target.update(engagementStatus='resolving', engagementNote='Đang tự lấy link của đúng bài trong mục Đã đăng.')
            self.store.save()
            try:
                result = await self.browser.call('resolvePostLink', groupUrl=target['url'], caption=post['caption'], attemptedAt=target.get('attemptedAt'), submittedAt=target.get('submittedAt'), verifiedPosted=True, selectionMode=selection)
                data = (result or {}).get('data') or {}
                if data.get('binding') != selection:
                    raise ValueError(data.get('reason') or 'Chưa xác minh được bài thuộc đúng lượt gửi mới; không tương tác bài cũ.')
                link = canonical_post_url(data.get('postUrl'), target['url'])
                if data.get('status') == 'opened' and data.get('openedPostToken'):
                    opened_token = data['openedPostToken']
                    target['engagementOpenedVia'] = 'view_in_group'
                elif data.get('status') != 'resolved' or not link:
                    raise ValueError(data.get('reason') or 'Chưa lấy được link bài hợp lệ. Chờ lượt quét tiếp theo.')
                if link:
                    target.update(facebookPostUrl=link, facebookPostId=link.rstrip('/').split('/')[-1])
                target['engagementStatus'] = 'waiting'
                target.update(facebookPostBinding=selection, facebookPostAttemptedAt=target.get('attemptedAt'))
                # Persist the exact destination before any like/comment command.
                self.store.save()
            except Exception as error:
                target.update(engagementStatus='waiting', engagementNote=f'Đang chờ tự lấy link bài: {error}')
                self.store.save()
                return
        link = canonical_post_url(link, target['url'])
        if not link and not opened_token:
            target.update(engagementStatus='waiting', engagementNote='Link đã lưu không thuộc đúng bài trong nhóm; chưa bình luận.')
            self.store.save()
            return
        if link:
            target.update(facebookPostUrl=link, facebookPostId=link.rstrip('/').split('/')[-1])
        if any(t is not target and ((link and t.get('facebookPostUrl') == link) or (target.get('attemptedAt') and t['url']==target['url'] and t.get('attemptedAt')==target['attemptedAt'] and p.get('caption')==post['caption'])) and t.get('engagementStatus') in {'started', 'done', 'uncertain'}
               for p in self.store.posts for t in p['targets']):
            target.update(engagementStatus='done', engagementNote='Link bài này đã có lượt tương tác; không lặp lại.')
            self.store.save()
            return
        target.update(engagementStatus='started', engagementAttemptedAt=now_iso(), engagementNote='Đang xác minh đúng bài để thích và bình luận.')
        self.store.save()
        try:
            result = await self.browser.call('engagePost', groupUrl=target['url'], postUrl=link, caption=post['caption'],
                                             attemptedAt=target.get('attemptedAt'), verifiedPosted=True,
                                             openedPostToken=opened_token, commentOnly=target.get('commentOnly', False))
            data = (result or {}).get('data') or {}
            if data.get('status') == 'like_unverified':
                target.update(engagementStatus='waiting', commentOnly=True,
                              engagementNote='Đã bấm Thích. Chờ kiểm tra lại bài để tiếp tục bình luận.')
                self.store.save()
                return
            if data.get('status') == 'blocked':
                target.update(engagementStatus='waiting', engagementNote=data.get('reason') or 'Chưa mở được đúng bài để tương tác. Chờ lượt quét tiếp theo.')
                self.store.save()
                return
            if data.get('status') != 'done':
                raise ValueError('Chưa xác nhận xong thao tác thích/bình luận.')
            target.update(engagementStatus='done', engagementCompletedAt=now_iso(), engagementNote='Đã thích và đã có bình luận: Quan tâm đến vị trí thì ib mình nhé')
        except Exception as error:
            target.update(engagementStatus='uncertain', engagementNote=f'Chưa xác nhận tương tác: {error}. Không tự thử lại để tránh bình luận trùng.')
        self.store.save()

    async def poll_approvals(self):
        # Reuse an already open browser only; never open a fresh Facebook session in the background.
        process = getattr(self.browser, 'process', None)
        if process is None or process.poll() is not None:
            return
        async with self.lock:
            if self.queue['running'] or self.queue['inFlight'] or self.browser_busy:
                return
            now = datetime.now(timezone.utc)
            candidates = [(p, t) for p in self.store.posts for t in p['targets']
                          if t['status'] in {'submitted', 'uncertain'}
                          and t.get('engagementStatus') != 'done'
                          and (not t.get('approvalCheckedAt') or (now-parse_time(t['approvalCheckedAt'])).total_seconds() >= 600)]
            candidates.sort(key=lambda pair:pair[1].get('approvalCheckedAt') or '')
        if candidates:
            post, target = candidates[0]
            await self.check_approval(post['id'], target['url'], automatic=True)

    async def loop(self):
        while True:
            try:
                await self.tick()
                await self.poll_approvals()
            except asyncio.CancelledError:
                raise
            except Exception as error:
                self.stop(f"Hàng chờ dừng do lỗi: {error}")
            await asyncio.sleep(1)
