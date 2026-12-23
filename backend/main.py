import asyncio
import copy
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Literal
from uuid import uuid4
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, FileResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from .browser import BrowserClient
from .domain import DEFAULT_COMMENT, approved, groups, locks_group, now_iso, parse_time, revision, require_group_available
from .service import Service, finish_dispatch, needs_send
from .store import Store
from .group_import import read_group_xlsx, categories, folded
from .posting_policy import DAILY_LIMIT, INTERVAL_MINUTES, SLOT_TIMES, VIETNAM, daily_used, plan_next, posting_mode

ROOT = Path(__file__).resolve().parent.parent


class PostInput(BaseModel):
    position: str = Field(default='', max_length=180)
    positions: list[str] = Field(default_factory=list, max_length=50)
    caption: str = Field(default="", max_length=20000)
    commentLines: str = Field(default=DEFAULT_COMMENT, max_length=20000)
    groupUrls: str | list[str] = ""
    intervalMinutes: int = Field(default=3, ge=1, le=1440)
    scheduleMode: Literal['default', 'once', 'batch'] = 'default'
    batchSize: int = Field(default=3, ge=1, le=100)
    batchPauseMinutes: int = Field(default=30, ge=1, le=10080)
    dailyLimit: int = Field(default=12, ge=1, le=100)
    status: Literal["idea", "draft", "pending_review"] = "draft"


class Consent(BaseModel):
    confirmed: bool = False


class StartInput(Consent):
    immediate: bool = False


class WorkerSettings(BaseModel):
    count: int = Field(ge=1, le=3, strict=True)


class ScanIntervals(BaseModel):
    scheduleMinutes: int = Field(ge=1, le=1440, strict=True)
    reviewMinutes: int = Field(ge=1, le=1440, strict=True)


class ScheduleInput(Consent):
    scheduledAt: str


class ResolveInput(BaseModel):
    url: str
    result: Literal["submitted", "pending"]


class GroupInput(BaseModel):
    url: str = Field(max_length=2000)
    name: str = Field(default='', max_length=200)
    categories: list[str] | str = Field(default_factory=list)


class GroupUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    categories: list[str] | str | None = None


class GroupImport(BaseModel):
    links: str | list[str]
    categories: list[str] | str = Field(default_factory=list)


class GroupCategoryInput(BaseModel):
    groupIds: list[str] = Field(min_length=1, max_length=5000)
    name: str = Field(min_length=1, max_length=80)


class FacebookApprovalInput(Consent):
    postId: str
    url: str


class ApprovalCheckInput(BaseModel):
    postId: str
    url: str


def create_app(data_dir=None, browser=None, run_scheduler=True, *, extra_browsers=None):
    @asynccontextmanager
    async def lifespan(app):
        folder = data_dir or os.getenv("RECRUIT_DATA_DIR", str(ROOT / "data"))
        snapshot = ROOT / "backend" / "saved-groups.json" if Path(folder).resolve() == ROOT / "data" else None
        store = Store(folder, group_snapshot=snapshot)
        extras = extra_browsers
        if extras is None:
            extras = () if browser is not None else (BrowserClient(worker=2), BrowserClient(worker=3))
        service = Service(store, browser or BrowserClient(), extra_browsers=extras)
        app.state.service = service
        tasks = []
        try:
            if run_scheduler:
                tasks = [asyncio.create_task(service.loop()), asyncio.create_task(service.review_loop())]
            yield
        finally:
            service.stop("Máy chủ đã dừng.")
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            try:
                await asyncio.gather(*(asyncio.to_thread(client.close) for client in (service.browser, *service.extra_browsers)))
            finally:
                store.close()

    app = FastAPI(title="Recruit Studio API", version="3.0.0", lifespan=lifespan)
    origins = ["http://127.0.0.1:5173", "http://localhost:5173", "http://127.0.0.1:8000", "http://localhost:8000"]
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST", "PUT"], allow_headers=["Content-Type"])

    @app.middleware("http")
    async def local_only(request, call_next):
        if request.url.hostname not in {"127.0.0.1", "localhost", "testserver"}:
            return JSONResponse({"error": "Host không hợp lệ."}, status_code=403)
        if request.headers.get("origin") and request.headers["origin"] not in origins:
            return JSONResponse({"error": "Nguồn yêu cầu không hợp lệ."}, status_code=403)
        excel_upload = request.url.path in {'/api/groups/excel/preview', '/api/groups/excel/import'}
        if request.method in {"POST", "PUT"} and not request.headers.get("content-type", "").startswith('application/octet-stream' if excel_upload else 'application/json'):
            return JSONResponse({"error": "Cần gửi dữ liệu JSON."}, status_code=415)
        if int(request.headers.get("content-length", "0")) > (12*1024*1024 if excel_upload else 150000):
            return JSONResponse({"error": "Dữ liệu quá lớn."}, status_code=413)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.exception_handler(ValueError)
    async def invalid(request, error):
        return JSONResponse({"error": str(error)}, status_code=400)

    @app.exception_handler(KeyError)
    async def missing(request, error):
        return JSONResponse({"error": str(error).strip("'")}, status_code=404)

    @app.exception_handler(RequestValidationError)
    async def validation(request, error):
        return JSONResponse({"error": "Dữ liệu chưa hợp lệ. Kiểm tra nội dung, trạng thái và các nhóm nhận bài."}, status_code=422)

    def svc():
        return app.state.service

    def payload(post):
        return {"post": copy.deepcopy(post), "queue": copy.deepcopy(svc().queue)}

    def input_values(data):
        position = data.position.strip() or next((line.strip()[:180] for line in data.caption.splitlines() if line.strip()), 'Bản nháp chưa có nội dung')
        positions = list(dict.fromkeys(value.strip() for value in data.positions if value.strip()))
        if any(len(value) > 200 for value in positions):
            raise ValueError('Mỗi tên vị trí tối đa 200 ký tự.')
        urls = groups(data.groupUrls)
        if data.status == "pending_review" and (not data.caption.strip() or not urls):
            raise ValueError("Bài chờ duyệt cần nội dung và ít nhất một nhóm.")
        values = {"input": {"position": position, "positions": positions}, "caption": data.caption, "groupUrls": urls,
                  "intervalMinutes": data.intervalMinutes, 'scheduleMode': data.scheduleMode, 'batchSize': data.batchSize,
                  'batchPauseMinutes': data.batchPauseMinutes, 'dailyLimit': data.dailyLimit, "status": data.status}
        values['postingMode'] = posting_mode(values)
        values['commentLines'] = '\n'.join(line.strip() for line in data.commentLines.splitlines() if line.strip())
        return values

    @app.get("/api/health")
    async def health():
        return {"status": "ok", "backend": "FastAPI", "version": "3.0.0"}

    @app.get("/api/state")
    async def state():
        async with svc().lock:
            return {"posts": svc().post_snapshot(), "queue": copy.deepcopy(svc().queue), "groups": copy.deepcopy(svc().store.groups),
                    "rejectedGroupUrls": svc().rejected_group_urls(),
                    "workers": svc().worker_state(),
                    'groupLocks': [{'postId': p['id'], 'title': p['input']['position'], 'url': t['url'], 'status': t['status'], 'checkedAt': t.get('approvalCheckedAt'), 'checkNote': t.get('approvalCheckNote')}
                                   for p in svc().store.posts for t in p['targets']
                                   if locks_group(t)],
                    'postingPolicy': {'intervalMinutes': INTERVAL_MINUTES, 'dailyLimit': DAILY_LIMIT,
                                      'dailyUsed': daily_used(svc().store.posts, datetime.now(timezone.utc).astimezone(VIETNAM).date()),
                                      'slots': [f'{hour:02d}:{minute:02d}' for hour, minute in SLOT_TIMES]}}

    @app.post('/api/groups')
    async def save_group(data: GroupInput):
        urls = groups(data.url)
        if len(urls) != 1:
            raise ValueError('Nhập một link nhóm hợp lệ.')
        tags = categories(data.categories)
        async with svc().lock:
            svc().store.remember_groups(urls)
            group = next(g for g in svc().store.groups if g['url'] == urls[0])
            group.update(active=True, updatedAt=now_iso())
            if data.name.strip():
                group.update(name=data.name.strip(), nameSource='manual')
            if 'categories' in data.model_fields_set:
                group['categories'] = tags
            svc().store.save()
            return {'group': copy.deepcopy(group)}

    @app.post('/api/facebook/check-group-approval')
    async def check_group_approval(data: ApprovalCheckInput):
        target = await svc().check_approval(data.postId, data.url)
        return {'target': target, 'message': target.get('approvalCheckNote') or 'Chưa xác định được trạng thái bài.'}

    @app.post('/api/facebook/confirm-group-approval')
    async def confirm_group_approval(data: FacebookApprovalInput):
        async with svc().lock:
            if not data.confirmed:
                raise ValueError('Cần xác nhận bạn đã thấy bài được duyệt trong nhóm Facebook.')
            post = next((p for p in svc().store.posts if p['id'] == data.postId), None)
            if post is None:
                raise KeyError('Không tìm thấy bài viết.')
            target = next((t for t in post['targets'] if t['url'] == data.url), None)
            if target is None or target['status'] != 'submitted':
                raise ValueError('Chỉ xác nhận duyệt cho bài đã gửi. Nếu chưa rõ kết quả, hãy kiểm tra và xác nhận việc gửi trước.')
            if target.get('reviewAbandonedAt'):
                raise ValueError('Đã ngừng theo dõi bài này trong nhóm.')
            target.update(facebookApproval='approved', facebookApprovedAt=now_iso(), facebookApprovalSource='user_confirmation')
            svc().store.save()
            return {'message': 'Đã xác nhận bài được duyệt. Nhóm có thể nhận bài tiếp theo, theo lịch và giới hạn hiện tại.'}

    @app.post('/api/groups/import')
    async def import_groups(data: GroupImport):
        urls = groups(data.links)
        if not urls:
            raise ValueError('Nhập ít nhất một link nhóm.')
        tags = categories(data.categories)
        async with svc().lock:
            svc().store.remember_groups(urls)
            for group in svc().store.groups:
                if group['url'] in urls:
                    group.update(active=True, updatedAt=now_iso())
                    group['categories'] = categories(group.get('categories', []) + tags)
            svc().store.save()
            return {'groups': copy.deepcopy([g for g in svc().store.groups if g['url'] in urls])}

    @app.post('/api/groups/categories/assign')
    async def assign_category(data: GroupCategoryInput):
        name = data.name.strip()
        if not name: raise ValueError('Nhập tên danh mục, ví dụ Quận 9.')
        async with svc().lock:
            selected = [svc().store.find_group(id) for id in dict.fromkeys(data.groupIds)]
            if any(not group.get('active') for group in selected):
                raise ValueError('Có nhóm đã bỏ lưu. Tải lại danh sách rồi chọn lại.')
            name = next((tag for group in svc().store.groups for tag in group.get('categories', []) if folded(tag) == folded(name)), name)
            updated_tags = [categories(group.get('categories', []) + [name]) for group in selected]
            for group, tags in zip(selected, updated_tags):
                group.update(categories=tags, updatedAt=now_iso())
            svc().store.save()
            return {'category': name, 'count': len(selected)}

    async def excel_content(request):
        content = bytearray()
        async for chunk in request.stream():
            content.extend(chunk)
            if len(content) > 12*1024*1024:
                raise ValueError('File Excel tối đa 12 MB.')
        return await asyncio.to_thread(read_group_xlsx, bytes(content))

    @app.post('/api/groups/excel/preview')
    async def preview_excel(request: Request):
        result = await excel_content(request)
        return {**result, 'entries': result['entries'][:8], 'total': len(result['entries'])}

    @app.post('/api/groups/excel/import')
    async def import_excel(request: Request):
        result = await excel_content(request)
        async with svc().lock:
            imported = svc().store.import_groups(result['entries'])
        return {**imported, 'categories': result['categories'], 'skipped': result['skipped'], 'duplicates': result['duplicates']}

    @app.put('/api/groups/{id}')
    async def rename_group(id: str, data: GroupUpdate):
        if not data.name.strip():
            raise ValueError('Tên nhóm không được trống.')
        tags = categories(data.categories) if data.categories is not None else None
        async with svc().lock:
            group = svc().store.find_group(id)
            group.update(name=data.name.strip(), nameSource='manual', updatedAt=now_iso())
            if tags is not None: group['categories'] = tags
            svc().store.save()
            return {'group': copy.deepcopy(group)}

    @app.post('/api/groups/{id}/archive')
    async def archive_group(id: str):
        async with svc().lock:
            group = svc().store.find_group(id)
            group.update(active=False, updatedAt=now_iso())
            svc().store.save()
            return {'group': copy.deepcopy(group)}

    @app.post('/api/groups/{id}/lookup')
    async def lookup_group(id: str):
        return await read_group_name(id, apply_name=True)

    @app.post('/api/groups/{id}/check-name')
    async def check_group_name(id: str):
        return await read_group_name(id, apply_name=False)

    async def read_group_name(id, *, apply_name):
        async with svc().lock:
            group = svc().store.find_group(id)
            if not group['active']:
                raise ValueError('Nhóm này đã được bỏ lưu.')
            url = group['url']
            original_name = group['name']
            number = svc().worker_count
            client = svc().reserve(number, 'Đối chiếu tên nhóm', url=url)
        try:
            result = await client.call('lookupGroup', url=url)
            data = (result or {}).get('data') or {}
            name = str(data.get('name') or '').strip()
            check = {'checkedAt': now_iso()}
            if not data.get('problem') and 0 < len(name) <= 200:
                check['name'] = name
            else:
                problem = data.get('problem')
                check['problem'] = problem if problem in ('login', 'redirect') else 'unavailable'
                check['reason'] = {
                    'login': 'Hãy đăng nhập hoặc xác minh tài khoản Facebook rồi kiểm tra lại.',
                    'redirect': 'Facebook chuyển sang địa chỉ khác. Hãy kiểm tra link nhóm.',
                    'unavailable': 'Chưa đọc được tên nhóm duy nhất. Hãy kiểm tra quyền truy cập nhóm.',
                }[check['problem']]
            async with svc().lock:
                if not group['active'] or group['url'] != url or (apply_name and group['name'] != original_name):
                    raise ValueError('Nhóm đã thay đổi trong lúc kiểm tra. Hãy tải lại danh sách.')
                if apply_name and 'problem' in check:
                    raise ValueError(check['reason'])
                svc().store.save_name_check(group, check, apply_name=apply_name)
                return {'group': copy.deepcopy(group)}
        finally:
            svc().jobs.pop(number)

    @app.post("/api/posts")
    async def create(data: PostInput):
        values = input_values(data)
        post = {"id": str(uuid4()), **values, "targets": [{"url": url, "status": "pending"} for url in values["groupUrls"]],
                "image": None, "mode": "manual", "createdAt": now_iso(), "updatedAt": now_iso(),
                "approvedRevision": None, "scheduledAt": None}
        async with svc().lock:
            svc().store.posts.insert(0, post)
            svc().store.remember_groups(post['groupUrls'])
            svc().store.save()
            return payload(post)

    @app.put("/api/posts/{id}")
    async def update(id: str, data: PostInput):
        values = input_values(data)
        async with svc().lock:
            post = svc().store.find(id)
            svc().editable(post)
            post.update(**values, targets=[{"url": url, "status": "pending"} for url in values["groupUrls"]],
                        approvedRevision=None, scheduledAt=None, scheduleRevision=None, dispatchSlot=None, updatedAt=now_iso(), note=None)
            svc().store.remember_groups(post['groupUrls'])
            svc().store.save()
            return payload(post)

    @app.post('/api/posts/{id}/delete')
    async def delete_post(id: str, data: Consent):
        async with svc().lock:
            post = svc().store.find(id)
            if not data.confirmed:
                raise ValueError('Cần xác nhận trước khi xóa bài.')
            if svc().running_post(id) or svc().reviewing(id):
                raise ValueError('Đợi MCP gửi hoặc kiểm tra xong trước khi xóa bài.')
            if any(t['status'] in {'submitting', 'uncertain'} for t in post['targets']):
                raise ValueError('Hãy kiểm tra và xác nhận kết quả các nhóm chưa rõ trước khi xóa bài.')
            # Keep send history for duplicate prevention, while removing the post from the workspace.
            post.update(deletedAt=now_iso(), status='deleted', scheduledAt=None, scheduleRevision=None, approvedRevision=None, dispatchSlot=None)
            if svc().queue['postId'] == id:
                svc().stop('Đã xóa bài khỏi ứng dụng.')
                svc().queue.update(postId=None, currentUrl=None)
            svc().store.save()
            return {'deletedId': id, 'queue': copy.deepcopy(svc().queue)}

    @app.post("/api/posts/{id}/clone")
    async def clone(id: str):
        async with svc().lock:
            original = svc().store.find(id)
            post = {"id": str(uuid4()), "input": copy.deepcopy(original["input"]), "caption": original["caption"],
                    "commentLines": original.get('commentLines', DEFAULT_COMMENT),
                    "image": original.get("image"), "mode": "manual", "groupUrls": original["groupUrls"][:],
                    "targets": [{"url": url, "status": "pending"} for url in original["groupUrls"]], "status": "draft",
                    "intervalMinutes": original.get('intervalMinutes', 3), 'postingMode': posting_mode(original),
                    'scheduleMode': original.get('scheduleMode', 'default'), 'batchSize': original.get('batchSize', 3),
                    'batchPauseMinutes': original.get('batchPauseMinutes', 30), 'dailyLimit': original.get('dailyLimit', 12), "createdAt": now_iso(), "updatedAt": now_iso(),
                    "approvedRevision": None, "scheduledAt": None}
            svc().store.posts.insert(0, post)
            svc().store.save()
            return payload(post)

    @app.post("/api/posts/{id}/review")
    async def review(id: str):
        async with svc().lock:
            post = svc().store.find(id)
            svc().editable(post)
            if not post["caption"].strip() or not post["groupUrls"]:
                raise ValueError("Bài chờ duyệt cần nội dung và ít nhất một nhóm.")
            post.update(status="pending_review", approvedRevision=None, scheduledAt=None, scheduleRevision=None, dispatchSlot=None, updatedAt=now_iso())
            svc().store.save()
            return payload(post)

    @app.post("/api/posts/{id}/approve")
    async def approve(id: str, data: Consent):
        async with svc().lock:
            post = svc().store.find(id)
            if not data.confirmed or post["status"] != "pending_review":
                raise ValueError("Gửi bài sang chờ duyệt và xác nhận đã kiểm tra nội dung, danh sách nhóm trước.")
            if post.get("mode") == "demo":
                raise ValueError("Bản mẫu cũ không dùng để đăng. Hãy tạo bài mới.")
            post.update(status="approved", approvedRevision=revision(post), approvedAt=now_iso())
            svc().store.save()
            return payload(post)

    @app.post("/api/posts/{id}/schedule")
    async def schedule(id: str, data: ScheduleInput):
        when = parse_time(data.scheduledAt)
        if when <= datetime.now(timezone.utc):
            raise ValueError("Hãy chọn thời gian trong tương lai.")
        async with svc().lock:
            post = svc().store.find(id)
            if not data.confirmed:
                raise ValueError("Cần cho phép tự đăng bản đã duyệt vào thời gian đã chọn.")
            if svc().running_post(id):
                raise ValueError("Tạm dừng hàng chờ trước khi đổi lịch.")
            approved(post)
            for target in post['targets']:
                if needs_send(target):
                    require_group_available(svc().store.posts, target['url'])
            if any(t["status"] in {"uncertain", "submitting"} for t in post["targets"]):
                raise ValueError("Kiểm tra kết quả các nhóm chưa rõ trước khi lên lịch.")
            plan = plan_next(svc().store.posts, post, when)
            post.update(status="scheduled", scheduledAt=plan.when.isoformat(), scheduleRequestedAt=when.isoformat(),
                        scheduleRevision=revision(post), dispatchSlot=plan.slot, dispatchImmediately=False, note=None)
            svc().store.save()
            svc().post_wakeup.set()
            return payload(post)

    @app.post("/api/posts/{id}/cancel-schedule")
    async def cancel_schedule(id: str):
        async with svc().lock:
            post = svc().store.find(id)
            if post["status"] != "scheduled":
                raise ValueError("Bài chưa được lên lịch.")
            post.update(status="approved", scheduledAt=None, scheduleRequestedAt=None, scheduleRevision=None,
                        dispatchSlot=None, dispatchImmediately=False)
            if svc().queue['postId'] == id and not svc().queue['inFlight']:
                svc().stop('Đã hủy lịch đăng.')
                svc().queue.update(postId=None, dispatchSlot=None)
            svc().store.save()
            return payload(post)

    @app.post("/api/posts/{id}/start")
    async def start(id: str, data: StartInput):
        async with svc().lock:
            if not data.confirmed:
                raise ValueError("Cần xác nhận cho phép đăng bài vào các nhóm đã duyệt.")
            post = svc().store.find(id)
            svc().start_post(post, immediate=data.immediate)
            return payload(post)

    @app.post("/api/posts/{id}/pause")
    async def pause(id: str):
        async with svc().lock:
            post = svc().store.find(id)
            if svc().running_post(id):
                svc().stop("Đã yêu cầu tạm dừng. Lần gửi đã bắt đầu có thể vẫn hoàn tất.")
            return payload(post)

    @app.post("/api/posts/{id}/resolve")
    async def resolve(id: str, data: ResolveInput):
        async with svc().lock:
            post = svc().store.find(id)
            if svc().running_post(id) or svc().reviewing(id):
                raise ValueError("Đợi MCP gửi hoặc kiểm tra xong trước khi xác nhận.")
            target = next((t for t in post["targets"] if t["url"] == data.url and t["status"] == "uncertain"), None)
            if target is None:
                raise ValueError("Không tìm thấy nhóm có kết quả chưa rõ.")
            target.update(status=data.result, error=None, resolvedAt=now_iso())
            if data.result == "submitted":
                target["submittedAt"] = now_iso()
                target['facebookApproval'] = 'pending'
                svc().review_wakeup.set()
            finish_dispatch(post)
            svc().store.save()
            return payload(post)

    @app.put('/api/workers')
    async def configure_workers(data: WorkerSettings):
        await svc().set_worker_count(data.count)
        return svc().worker_state()

    @app.put('/api/workers/intervals')
    async def configure_intervals(data: ScanIntervals):
        await svc().set_scan_intervals(data.scheduleMinutes, data.reviewMinutes)
        return svc().worker_state()

    @app.post("/api/facebook/connect")
    async def connect(worker: int = 1):
        async with svc().lock:
            client = svc().reserve(worker, 'Mở Facebook')
        try:
            await client.call("connect")
            return {"message": f"MCP {worker} đã mở Edge. Hãy đăng nhập cùng tài khoản Facebook dùng để đăng bài."}
        finally:
            svc().jobs.pop(worker)
            if worker == svc().review_worker:
                svc().review_wakeup.set()

    @app.get("/media/{filename}")
    async def media(filename: str):
        import re
        if not re.fullmatch(r"[a-f0-9-]+\.(png|svg)", filename):
            raise HTTPException(404)
        path = svc().store.folder / filename
        if not path.is_file():
            raise HTTPException(404)
        return FileResponse(path)

    return app


app = create_app()
