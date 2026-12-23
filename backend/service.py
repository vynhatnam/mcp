import asyncio
import copy
from datetime import datetime, timedelta, timezone
from pathlib import Path
from time import monotonic
from .domain import approved, comment_for, duplicates, now_iso, parse_time, revision, require_group_available
from .posting_policy import INTERVAL_MINUTES, VIETNAM, daily_used, daily_limit, plan_next, posting_mode
from .moderation import apply_observation, canonical_post_url

REVIEW_LIMIT = 3
REVIEW_RETRY = timedelta(minutes=20)


def group_prepare_error(error):
    message = str(error).lower()
    return any(marker in message for marker in (
        'timeouterror: locator.', 'timeouterror: page.waitforselector',
        'viết gì đó', 'write something', 'bạn viết gì đi', 'không thể đăng trong nhóm',
        'không có quyền đăng', 'không tìm thấy ô viết bài', 'group_unavailable',
    ))


def needs_send(target):
    return target['status'] in {'pending', 'failed'} and not target.get('skipped')


def finish_dispatch(post):
    targets = post['targets']
    if not targets or any(t['status'] != 'submitted' and not t.get('skipped') for t in targets):
        return False
    skipped = sum(bool(t.get('skipped')) for t in targets)
    sent = len(targets) - skipped
    if sent:
        post.update(status='published', publishedAt=post.get('publishedAt') or now_iso())
    else:
        post.update(status='draft', approvedRevision=None)
    if skipped:
        post['note'] = f'Đã gửi {sent}/{len(targets)} nhóm. Đã bỏ qua {skipped} nhóm lỗi.'
    return True


class Service:
    def __init__(self, store, browser, *, extra_browsers=()):
        self.store = store
        self.browser = browser
        self.extra_browsers = tuple(extra_browsers)
        if len(self.extra_browsers) > 2:
            raise ValueError('Chỉ hỗ trợ tối đa 3 MCP.')
        self.capacity = 1 + len(self.extra_browsers)
        settings = dict(store.db.execute(
            "SELECT key, value FROM metadata WHERE key IN ('worker_count','schedule_scan_minutes','review_scan_minutes')"
        ))
        self.worker_count = min(int(settings.get('worker_count', self.capacity)), self.capacity)
        self.schedule_scan_minutes = int(settings.get('schedule_scan_minutes', 1))
        self.review_scan_minutes = int(settings.get('review_scan_minutes', 10))
        self.post_wakeup = asyncio.Event()
        self.review_wakeup = asyncio.Event()
        self.jobs = {}
        self.poll_error = None
        self.login_retry_at = 0
        self.lock = asyncio.Lock()
        self.queue = {"postId": None, "running": False, "inFlight": False, "currentUrl": None,
                      "nextAt": None, "message": "Chưa chạy hàng chờ."}
        for post in store.posts:
            post.setdefault('intervalMinutes', INTERVAL_MINUTES)
            post['postingMode'] = posting_mode(post)
            post.setdefault("scheduledAt", None)
            migrated = False
            for target in post["targets"]:
                if target['status'] == 'failed' and not target.get('skipped') and group_prepare_error(target.get('error')):
                    target['skipped'] = True
                    migrated = True
                if target.get('facebookApproval') == 'rejected' or target.get('approvalCheckStatus') == 'rejected':
                    target['everRejected'] = True
                if target.get('approvalCheckedAt'):
                    # Older records only retained their last check.
                    target.setdefault('automaticChecks', 1)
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
            if migrated and not post.get('deletedAt'):
                post['note'] = 'Đã bỏ qua nhóm lỗi. Bạn có thể tiếp tục với các nhóm chưa gửi.'
                finish_dispatch(post)
            if post["status"] == "scheduled" and parse_time(post["scheduledAt"]) <= datetime.now(timezone.utc):
                post.update(status="approved", scheduledAt=None, scheduleRevision=None, dispatchSlot=None,
                            note="Lịch đã qua khi máy chủ tắt. Bạn cần cho phép chạy lại.")
        store.save()

    @property
    def browser_busy(self):
        return 1 in self.jobs

    @property
    def review_worker(self):
        return min(2, self.worker_count)

    def client(self, number):
        if not 1 <= number <= self.worker_count:
            raise ValueError('MCP này chưa được bật.')
        return self.browser if number == 1 else self.extra_browsers[number - 2]

    def worker_busy(self, number):
        return number in self.jobs or (number == 1 and (self.queue['running'] or self.queue['inFlight']))

    def reserve(self, number, action, *, url=None, post_id=None):
        # Reserve the entire operation, including navigation between browser calls.
        client = self.client(number)
        if self.worker_busy(number):
            raise ValueError(f'MCP {number} đang bận. Hãy đợi thao tác hiện tại hoàn tất.')
        self.jobs[number] = {'action': action, 'url': url, 'postId': post_id}
        return client

    def worker_open(self, number):
        process = getattr(self.client(number), 'process', None)
        return process is not None and process.poll() is None

    def worker_state(self):
        items = []
        for number in range(1, self.worker_count + 1):
            job = self.jobs.get(number, {})
            if number == 1 and self.worker_busy(1) and not job:
                job = {'action': self.queue['message'], 'url': self.queue['currentUrl']}
            items.append({'id': number, 'opened': self.worker_open(number),
                          'waitingForLogin': number == self.review_worker and monotonic() < self.login_retry_at, **job})
        return {'items': items, 'capacity': self.capacity, 'pollError': self.poll_error,
                'scheduleMinutes': self.schedule_scan_minutes, 'reviewMinutes': self.review_scan_minutes}

    async def set_scan_intervals(self, schedule_minutes, review_minutes):
        async with self.lock:
            with self.store.db:
                self.store.db.executemany("INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)", [
                    ('schedule_scan_minutes', str(schedule_minutes)), ('review_scan_minutes', str(review_minutes))
                ])
            self.schedule_scan_minutes = schedule_minutes
            self.review_scan_minutes = review_minutes
            self.post_wakeup.set()
            self.review_wakeup.set()

    async def set_worker_count(self, count):
        async with self.lock:
            if not 1 <= count <= self.capacity:
                raise ValueError('Số MCP không hợp lệ.')
            if self.jobs or self.worker_busy(1):
                raise ValueError('Đợi MCP hoàn tất và tạm dừng hàng đăng trước khi đổi số MCP.')
            for number in range(self.worker_count, count, -1):
                await asyncio.to_thread(self.client(number).close)
            with self.store.db:
                self.store.db.execute("INSERT OR REPLACE INTO metadata VALUES ('worker_count', ?)", (str(count),))
            if self.review_worker != min(2, count):
                self.login_retry_at = 0
            self.worker_count = count
            self.poll_error = None
            self.review_wakeup.set()

    def reviewing(self, post_id):
        return self.jobs.get(self.review_worker, {}).get('postId') == post_id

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
        remaining = [t for t in post["targets"] if needs_send(t)]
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
        self.post_wakeup.set()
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
                scheduled = (p for p in self.store.posts if not p.get('deletedAt') and p["status"] == "scheduled")
                post = min(scheduled, key=lambda p: parse_time(p["scheduledAt"]), default=None)
                # A known appointment always takes priority over the idle scan interval.
                if post is None:
                    return self.schedule_scan_minutes * 60
                until_due = (parse_time(post['scheduledAt']) - now).total_seconds()
                if until_due > 0:
                    return min(until_due, self.schedule_scan_minutes * 60)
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
            target = next((t for t in post["targets"] if needs_send(t)), None)
            if not target:
                self.stop("Đã xử lý hết danh sách nhóm.")
                return
            if self.jobs.get(self.review_worker, {}).get('url') == target['url']:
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
        preparing = True
        try:
            image = str(self.store.folder / post["image"]) if post.get("image") else None
            await self.browser.call("prepare", post=copy.deepcopy(post), url=target["url"], imagePath=image)
            preparing = False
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
                # A confirmed new attempt gets its own schedule. Keep the group's rejection history.
                for key in ('approvalCheckedAt', 'approvalCheckStatus', 'approvalCheckNote', 'facebookApproval'):
                    target.pop(key, None)
                target.update(status="submitting", attemptedAt=datetime.now(timezone.utc).isoformat(),
                              automaticChecks=0, error=None, dispatchSlot=self.queue.get('dispatchSlot'))
                self.store.save()
                click_possible = True
                self.queue["message"] = "Đang gửi bản đã duyệt."
            await self.browser.call("publish", post=copy.deepcopy(post), url=target["url"])
            async with self.lock:
                target.update(status="submitted", submittedAt=datetime.now(timezone.utc).isoformat(), facebookApproval='pending')
                if finish_dispatch(post):
                    self.stop(post.get('note') or "Đã gửi hết danh sách. Bài có thể đang chờ quản trị viên duyệt.")
                self.store.save()
        except Exception as error:
            async with self.lock:
                target.update(status="uncertain" if click_possible else "failed", error=str(error))
                if preparing and group_prepare_error(error):
                    target.update(skipped=True, skippedAt=now_iso())
                    if finish_dispatch(post):
                        self.stop(post['note'])
                else:
                    self.stop("Chưa rõ kết quả. Kiểm tra nhóm trước khi tiếp tục." if click_possible else f"Đã dừng: {error}")
                    post["note"] = self.queue["message"]
                self.store.save()
        finally:
            async with self.lock:
                self.queue.update(inFlight=False, currentUrl=None)
                self.review_wakeup.set()
                if self.queue["running"]:
                    plan = self.next_plan(post)
                    if plan.slot != self.queue.get('dispatchSlot') or (plan.when - datetime.now(timezone.utc)).total_seconds() > 1800:
                        self.park(post, plan)
                        self.store.save()
                    else:
                        self.queue.update(nextAt=plan.when.isoformat(), message='Đang chờ nhóm/đợt tiếp theo theo thời gian bạn đặt.')

    async def check_approval(self, post_id, url, automatic=False):
        async with self.lock:
            number = self.review_worker
            if self.worker_busy(number) or self.queue['currentUrl'] == url:
                if automatic:
                    return
                raise ValueError(f'MCP {number} đang bận hoặc nhóm đang gửi bài. Hãy đợi thao tác hiện tại xong.')
            post = next((p for p in self.store.posts if p['id'] == post_id), None)
            target = next((t for t in post['targets'] if t['url'] == url), None) if post else None
            if target is None or target['status'] not in {'submitted', 'uncertain'}:
                raise ValueError('Chỉ kiểm tra bài đã gửi hoặc chưa rõ kết quả gửi.')
            if target.get('reviewAbandonedAt'):
                if automatic:
                    return
                raise ValueError('Đã ngừng theo dõi bài này trong nhóm.')
            # A manual check can finish between polling and acquiring this lock.
            if automatic and (not self.worker_open(number) or not self.review_due(target, datetime.now(timezone.utc))):
                return
            previous_approval = target.get('facebookApproval')
            request = dict(url=url, caption=post['caption'], attemptedAt=target.get('attemptedAt'), submittedAt=target.get('submittedAt'), postUrl=target.get('facebookPostUrl'))
            observation_started = now_iso()
            client = self.reserve(number, 'Kiểm tra trạng thái bài', url=url, post_id=post_id)
        try:
            try:
                result = await client.call('checkApproval', automatic=automatic, **request)
                observation = (result or {}).get('data') or {'status':'unknown', 'reason':'MCP chưa trả về bằng chứng trạng thái.'}
            except Exception as error:
                observation = {'status':'unknown', 'reason':str(error)}
            async with self.lock:
                if automatic and observation.get('status') == 'login_required':
                    self.login_retry_at = monotonic() + 10
                    return
                self.login_retry_at = 0
                # A concurrent user confirmation must not be reverted by a stale read.
                if not (target.get('facebookApprovalSource') == 'user_confirmation' and target.get('facebookApprovedAt', '') > observation_started):
                    apply_observation(target, observation)
                    if automatic:
                        target['automaticChecks'] = target.get('automaticChecks', 0) + 1
                    else:
                        target.setdefault('automaticChecks', 0)
                    # Only a verified observation can retire this submission. The
                    # provisional "pending" assigned at send time is not evidence.
                    if (target['automaticChecks'] >= REVIEW_LIMIT
                            and target.get('approvalCheckStatus') in {'pending', 'rejected'}):
                        target.update(reviewAbandonedAt=target['approvalCheckedAt'],
                                      status='submitted', error=None,
                                      submittedAt=target.get('submittedAt') or target.get('attemptedAt') or now_iso(),
                                      approvalCheckNote='Đã ngừng theo dõi sau 3 lần kiểm tra. Bài này không còn khóa nhóm.')
                if not post.get('deletedAt'):
                    finish_dispatch(post)
                self.trigger_engagement(post, target, previous_approval)
                self.store.save()
            if observation.get('status') == 'approved':
                self.jobs[number]['action'] = 'Kiểm tra Thích và bình luận'
                await self.engage_approved(post, target)
            return copy.deepcopy(target)
        finally:
            self.jobs.pop(number)

    def trigger_engagement(self, post, target, previous_approval):
        if post.get('deletedAt') or target.get('facebookApproval') != 'approved' or target.get('facebookApprovalSource') != 'mcp_observation':
            return
        if target.get('engagementTriggeredAt') or target.get('engagementStatus') in {'started', 'done', 'uncertain'}:
            return
        # Also resume one verified legacy post that never reached the action step.
        target.update(engagementTriggeredAt=now_iso(), engagementTriggeredFrom=previous_approval or 'unverified', engagementSelection='first_posted', engagementStatus='queued',
                      engagementNote='Đã đăng thành công. Đang mở bài đầu tiên trong mục Đã đăng theo thứ tự Mới nhất trước.')

    async def engage_approved(self, post, target):
        # Keep the same worker reserved from opening the post through the comment.
        client = self.client(self.review_worker)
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
                result = await client.call('resolvePostLink', groupUrl=target['url'], caption=post['caption'], attemptedAt=target.get('attemptedAt'), submittedAt=target.get('submittedAt'), verifiedPosted=True, selectionMode=selection)
                if post.get('deletedAt') or target.get('facebookApprovalSource') != 'mcp_observation':
                    return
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
        comment = comment_for(post, target['url'])
        target.update(engagementStatus='started', engagementAttemptedAt=now_iso(), engagementNote='Đang xác minh đúng bài để tương tác.')
        self.store.save()
        try:
            result = await client.call('engagePost', groupUrl=target['url'], postUrl=link, caption=post['caption'],
                                             commentText=comment,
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
            note = f'Đã thích và đã có bình luận: {comment}' if comment else 'Đã thích. Không đặt bình luận cho bài này.'
            target.update(engagementStatus='done', engagementCompletedAt=now_iso(), engagementNote=note)
        except Exception as error:
            target.update(engagementStatus='uncertain', engagementNote=f'Chưa xác nhận tương tác: {error}. Không tự thử lại để tránh bình luận trùng.')
        self.store.save()

    def next_review_at(self, target):
        if (target['status'] not in {'submitted', 'uncertain'}
                or target.get('reviewAbandonedAt')
                or target.get('engagementStatus') in {'done', 'started', 'uncertain'}
                or target.get('facebookApproval') == 'removed'
                or target.get('automaticChecks', 0) >= REVIEW_LIMIT):
            return None
        checked = target.get('approvalCheckedAt')
        if checked:
            return parse_time(checked) + REVIEW_RETRY
        sent = target.get('submittedAt') or target.get('attemptedAt')
        if sent:
            return parse_time(sent) + timedelta(minutes=self.review_scan_minutes)
        # Legacy submissions with no timestamp are eligible on the next pass.
        return datetime.min.replace(tzinfo=timezone.utc)

    def review_due(self, target, now):
        when = self.next_review_at(target)
        return when is not None and when <= now

    def post_snapshot(self):
        posts = self.store.snapshot()
        for post in posts:
            for target in post['targets']:
                when = self.next_review_at(target)
                target['nextReviewAt'] = when.isoformat() if when and when.year > 1 else None
        return posts

    def rejected_group_urls(self):
        return sorted({t['url'] for p in self.store.posts for t in p['targets']
                       if t.get('everRejected') or t.get('facebookApproval') == 'rejected'})

    async def poll_approvals(self):
        # Reuse an already open browser only; never open a fresh Facebook session in the background.
        async with self.lock:
            if (monotonic() < self.login_retry_at or self.worker_busy(self.review_worker)
                    or not self.worker_open(self.review_worker)):
                return
            now = datetime.now(timezone.utc)
            candidates = ((when, p['id'], t['url']) for p in self.store.posts for t in p['targets']
                          if t['url'] != self.queue['currentUrl'] and (when := self.next_review_at(t)) is not None)
            first = min(candidates, default=None, key=lambda item: item[0])
            if first is None:
                return 60
            when, post_id, url = first
            if when > now:
                return min(60, (when - now).total_seconds())
        await self.check_approval(post_id, url, automatic=True)

    async def review_loop(self):
        while True:
            self.review_wakeup.clear()
            try:
                delay = await self.poll_approvals()
                self.poll_error = None
            except Exception as error:
                self.poll_error = str(error)
                delay = None
            try:
                await asyncio.wait_for(self.review_wakeup.wait(), timeout=delay or 1)
            except asyncio.TimeoutError:
                pass

    async def loop(self):
        while True:
            self.post_wakeup.clear()
            try:
                delay = await self.tick()
            except Exception as error:
                self.stop(f"Hàng chờ dừng do lỗi: {error}")
                delay = None
            try:
                await asyncio.wait_for(self.post_wakeup.wait(), timeout=delay or 1)
            except asyncio.TimeoutError:
                pass
