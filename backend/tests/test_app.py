import asyncio
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from fastapi.testclient import TestClient
from backend.main import create_app
from backend.domain import groups, revision, now_iso
from backend.store import Store
from backend.service import Service


class FakeBrowser:
    def __init__(self, error=None):
        self.calls = []
        self.error = error

    async def call(self, action, **kwargs):
        self.calls.append((action, kwargs))
        if action == self.error:
            raise ValueError("Mô phỏng trình duyệt gián đoạn")

    def close(self):
        pass


class AppTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.browser = FakeBrowser()
        self.app = create_app(self.tmp.name, self.browser, run_scheduler=False)
        self.client = TestClient(self.app)
        self.client.__enter__()
        self.caption = "  Tuyển nhân viên\nLương theo thỏa thuận.\nLiên hệ: test@example.com  "
        self.data = {"position": "Nhân viên kinh doanh", "caption": self.caption,
                     "groupUrls": "https://facebook.com/groups/1/\nhttps://m.facebook.com/groups/2/\nhttps://facebook.com/groups/1/?ref=share",
                     "intervalMinutes": 5, "status": "draft"}

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.tmp.cleanup()

    def create(self, **changes):
        result = self.client.post('/api/posts', json={**self.data, **changes})
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()['post']

    def approve(self, post):
        base = f"/api/posts/{post['id']}"
        self.assertEqual(self.client.post(base+'/review', json={}).status_code, 200)
        result = self.client.post(base+'/approve', json={"confirmed": True})
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()['post']

    def test_rotate_comments_by_saved_group_order(self):
        from backend.domain import comment_for
        urls = [f'https://www.facebook.com/groups/{i}/' for i in range(1, 6)]
        post = self.approve(self.create(groupUrls=urls, commentLines='  A 🙂 \r\n\n B \n'))
        self.assertEqual(post['commentLines'], 'A 🙂\nB')
        self.assertEqual([comment_for(post, urls[i]) for i in [2, 1, 3, 0, 4]], ['A 🙂','B','B','A 🙂','A 🙂'])
        self.assertNotEqual(revision({**post,'commentLines':'B'}),post['approvedRevision'])
        clone = self.client.post(f"/api/posts/{post['id']}/clone", json={}).json()['post']
        self.assertEqual(clone['commentLines'], post['commentLines'])
        empty = self.create(commentLines=' \n ')
        self.assertEqual(comment_for(empty, urls[0]), '')

    def test_original_content_multiple_links_and_statuses(self):
        post = self.create()
        self.assertEqual(post['caption'], self.caption)
        self.assertEqual(len(post['groupUrls']), 2)
        self.assertEqual(post['image'], None)
        idea = self.create(caption="", status="idea", groupUrls="")
        self.assertEqual(idea['status'], 'idea')
        self.assertEqual(self.client.post(f"/api/posts/{idea['id']}/review",json={}).status_code, 400)
        self.assertEqual(self.browser.calls, [])

    def test_content_only_post_does_not_require_title_or_roles(self):
        caption='\n🚀 SONION VIETNAM IS HIRING - ỨNG TUYỂN NGAY\n\nProduction Engineer\nProcess Development Engineer\nEmail: LNV@sonion.com\n#TuyenDung'
        response=self.client.post('/api/posts',json={'caption':caption,'groupUrls':[]})
        self.assertEqual(response.status_code,200,response.text)
        post=response.json()['post']
        self.assertEqual(post['caption'],caption)
        self.assertEqual(post['input']['position'],'🚀 SONION VIETNAM IS HIRING - ỨNG TUYỂN NGAY')
        self.assertEqual(post['input']['positions'],[])

    def test_pending_facebook_approval_blocks_different_content_until_confirmed(self):
        first=self.approve(self.create(groupUrls='https://facebook.com/groups/one/'))
        record=self.app.state.service.store.find(first['id'])
        record['targets'][0].update(status='submitted',submittedAt=now_iso(),facebookApproval='pending')
        second=self.approve(self.create(caption='Bài hoàn toàn khác',groupUrls=first['groupUrls']))
        base=f"/api/posts/{second['id']}"
        self.assertEqual(self.client.post(base+'/start',json={'confirmed':True}).status_code,400)
        future=(datetime.now(timezone.utc)+timedelta(days=1)).isoformat()
        self.assertEqual(self.client.post(base+'/schedule',json={'confirmed':True,'scheduledAt':future}).status_code,400)
        consent={'postId':first['id'],'url':first['groupUrls'][0],'confirmed':False}
        self.assertEqual(self.client.post('/api/facebook/confirm-group-approval',json=consent).status_code,400)
        self.assertEqual(len(self.client.get('/api/state').json()['groupLocks']),1)
        self.assertEqual(self.client.post('/api/facebook/confirm-group-approval',json={**consent,'confirmed':True}).status_code,200)
        self.assertEqual(self.client.get('/api/state').json()['groupLocks'],[])
        self.assertEqual(self.client.post(base+'/start',json={'confirmed':True}).status_code,200)
        self.assertEqual(self.browser.calls,[])

    def test_deleted_post_keeps_group_lock_and_can_be_confirmed_from_group_library(self):
        first=self.create(groupUrls='https://facebook.com/groups/deletedlock/')
        record=self.app.state.service.store.find(first['id'])
        record['targets'][0].update(status='submitted',submittedAt=now_iso())
        self.assertEqual(self.client.post(f"/api/posts/{first['id']}/delete",json={'confirmed':True}).status_code,200)
        self.assertEqual(len(self.client.get('/api/state').json()['groupLocks']),1)
        second=self.approve(self.create(caption='New different caption',groupUrls=first['groupUrls']))
        self.assertEqual(self.client.post(f"/api/posts/{second['id']}/start",json={'confirmed':True}).status_code,400)
        self.assertEqual(self.client.post('/api/facebook/confirm-group-approval',json={'postId':first['id'],'url':first['groupUrls'][0],'confirmed':True}).status_code,200)
        self.assertEqual(self.client.post(f"/api/posts/{second['id']}/start",json={'confirmed':True}).status_code,200)

    def test_unknown_result_cannot_be_relabelled_as_approved(self):
        first=self.create()
        record=self.app.state.service.store.find(first['id'])
        record['targets'][0].update(status='uncertain',attemptedAt=now_iso())
        self.assertEqual(self.client.post('/api/facebook/confirm-group-approval',json={'postId':first['id'],'url':first['groupUrls'][0],'confirmed':True}).status_code,400)

    def test_delete_requires_confirmation_and_cancels_schedule(self):
        post=self.approve(self.create())
        base=f"/api/posts/{post['id']}"
        future=(datetime.now(timezone.utc)+timedelta(days=1)).isoformat()
        self.client.post(base+'/schedule',json={'confirmed':True,'scheduledAt':future})
        self.assertEqual(self.client.post(base+'/delete',json={}).status_code,400)
        self.assertEqual(len(self.client.get('/api/state').json()['posts']),1)
        self.assertEqual(self.client.post(base+'/delete',json={'confirmed':True}).status_code,200)
        self.assertEqual(self.client.get('/api/state').json()['posts'],[])
        self.assertEqual(self.client.post(base+'/start',json={'confirmed':True}).status_code,404)
        self.assertEqual(self.client.post(base+'/clone',json={}).status_code,404)
        record=next(p for p in self.app.state.service.store.posts if p['id']==post['id'])
        self.assertIsNotNone(record['deletedAt']);self.assertIsNone(record['scheduledAt']);self.assertIsNone(record['approvedRevision'])
        self.assertEqual(self.browser.calls,[])

    def test_delete_blocks_active_or_uncertain_sends_and_keeps_duplicate_history(self):
        post=self.approve(self.create())
        base=f"/api/posts/{post['id']}"
        self.client.post(base+'/start',json={'confirmed':True})
        self.assertEqual(self.client.post(base+'/delete',json={'confirmed':True}).status_code,400)
        self.client.post(base+'/pause',json={})
        target=self.app.state.service.store.find(post['id'])['targets'][0]
        target.update(status='uncertain',attemptedAt=now_iso())
        self.assertEqual(self.client.post(base+'/delete',json={'confirmed':True}).status_code,400)
        self.client.post(base+'/resolve',json={'url':target['url'],'result':'submitted'})
        self.assertEqual(self.client.post(base+'/delete',json={'confirmed':True}).status_code,200)
        duplicate=self.approve(self.create())
        self.assertEqual(self.client.post(f"/api/posts/{duplicate['id']}/start",json={'confirmed':True}).status_code,400)

    def test_one_post_can_recruit_multiple_roles_without_rewriting_caption(self):
        caption = ('🚀 SONION VIETNAM IS HIRING - ỨNG TUYỂN NGAY\n'
                   '📍 Địa điểm làm việc: Khu Công Nghệ Cao, TP. Thủ Đức (Quận 9), TP.HCM\n\n'
                   '1️⃣ Production Engineer) (NPI: 1 năm kinh nghiệm, tốt nghiệp cá ngành kỹ thuật, tiếng anh tốt\n'
                   '2️⃣  Process Development Engineer: yêu cầu kinh nghiệm phát triển Process mới/thử nghiệm/phát triển thiết kế sản phẩm/đặc tính và concept sản phẩm, đánh giá yêu cầu kỹ thuật, tiếng anh tốt\n\n\n'
                   '📩 Ứng tuyển ngay bằng cách gửi CV về:\n'
                   'Email: LNV@sonion.com  - [Tên vị trí ứng tuyển - Họ và Tên]\n\n'
                   'Mô tả công việc bạn có tìm Sonion tuyển dụng + tên vị trí trên gg hoặc inbox\n\n'
                   '#ProcessDevelopmentEngineer #ProcessEngineer #productionEngineer')
        roles=['Production Engineer (NPI)', 'Process Development Engineer']
        post=self.create(position='Sonion Vietnam – Tuyển dụng kỹ sư',caption=caption,positions=roles)
        self.assertEqual(post['caption'],caption)
        self.assertEqual(post['input']['positions'],roles)
        self.assertEqual(len(self.client.get('/api/state').json()['posts']),1)
        clone=self.client.post(f"/api/posts/{post['id']}/clone",json={}).json()['post']
        self.assertEqual(clone['input']['positions'],roles)
        self.assertEqual(clone['caption'],caption)
        result=self.client.put(f"/api/posts/{post['id']}",json={**self.data,'position':post['input']['position'],'caption':caption,'positions':roles+[' ',roles[0]]})
        self.assertEqual(result.status_code,200)
        self.assertEqual(result.json()['post']['input']['positions'],roles)
        self.assertEqual(result.json()['post']['caption'],caption)

    def test_approval_required_and_changes_invalidate(self):
        post = self.create()
        base = f"/api/posts/{post['id']}"
        self.assertEqual(self.client.post(base+'/start',json={"confirmed":True}).status_code,400)
        self.approve(post)
        result = self.client.put(base,json={**self.data,'groupUrls':'https://facebook.com/groups/changed/','status':'draft'})
        self.assertEqual(result.status_code,200)
        self.assertEqual(result.json()['post']['status'],'draft')
        self.assertIsNone(result.json()['post']['approvedRevision'])
        self.assertEqual(self.client.post(base+'/start',json={"confirmed":True}).status_code,400)

    def test_schedule_requires_approval_consent_and_future(self):
        post = self.create()
        base = f"/api/posts/{post['id']}"
        future = (datetime.now(timezone.utc)+timedelta(days=1)).isoformat()
        self.assertEqual(self.client.post(base+'/schedule',json={"confirmed":True,"scheduledAt":future}).status_code,400)
        self.approve(post)
        self.assertEqual(self.client.post(base+'/schedule',json={"confirmed":False,"scheduledAt":future}).status_code,400)
        self.assertEqual(self.client.post(base+'/schedule',json={"confirmed":True,"scheduledAt":"2020-01-01T01:00:00+07:00"}).status_code,400)
        self.assertEqual(self.client.post(base+'/schedule',json={"confirmed":True,"scheduledAt":"2030-01-01T01:00:00"}).status_code,400)
        result = self.client.post(base+'/schedule',json={"confirmed":True,"scheduledAt":future})
        self.assertEqual(result.json()['post']['status'],'scheduled')
        self.assertEqual(self.client.post(base+'/cancel-schedule',json={}).json()['post']['status'],'approved')
        self.assertEqual(self.browser.calls,[])

    def test_start_now_replaces_future_schedule_for_five_groups(self):
        post = self.create(groupUrls=[f'https://www.facebook.com/groups/now{i}/' for i in range(5)])
        self.approve(post)
        base = f"/api/posts/{post['id']}"
        future = datetime.now(timezone.utc) + timedelta(days=1)
        scheduled = self.client.post(base+'/schedule', json={'confirmed': True, 'scheduledAt': future.isoformat()})
        self.assertEqual(datetime.fromisoformat(scheduled.json()['post']['scheduleRequestedAt']), future)
        result = self.client.post(base+'/start', json={'confirmed': True, 'immediate': True}).json()
        self.assertTrue(result['queue']['running'])
        self.assertIsNone(result['post']['scheduledAt'])
        self.assertIsNone(result['queue']['dispatchSlot'])
        self.assertLessEqual(datetime.fromisoformat(result['queue']['nextAt']), datetime.now(timezone.utc))

    def test_four_group_mode_and_schedule_are_enforced_by_api(self):
        from backend.posting_policy import VIETNAM
        urls=[f'https://www.facebook.com/groups/policy{i}/' for i in range(4)]
        post=self.create(groupUrls=urls,intervalMinutes=5)
        self.assertEqual(post['intervalMinutes'],5)
        self.assertEqual(post['postingMode'],'automatic')
        self.approve(post)
        requested=(datetime.now(VIETNAM)+timedelta(days=1)).replace(hour=12,minute=0,second=0,microsecond=0)
        result=self.client.post(f"/api/posts/{post['id']}/schedule",json={'confirmed':True,'scheduledAt':requested.isoformat()})
        self.assertEqual(result.status_code,200,result.text)
        self.assertEqual(datetime.fromisoformat(result.json()['post']['scheduledAt']).astimezone(VIETNAM),requested.replace(hour=17,minute=30))
        self.assertEqual(result.json()['post']['dispatchSlot'],result.json()['post']['scheduledAt'])
        changed=self.client.put(f"/api/posts/{post['id']}",json={**self.data,'groupUrls':urls[:3]}).json()['post']
        self.assertEqual(changed['postingMode'],'once')
        self.assertIsNone(changed['scheduledAt'])
        self.assertEqual(self.client.get('/api/state').json()['postingPolicy']['dailyLimit'],12)

    def test_custom_posting_settings_save_clone_and_require_approval_again_after_edit(self):
        settings={'scheduleMode':'batch','batchSize':4,'intervalMinutes':1,'batchPauseMinutes':45,'dailyLimit':50}
        post=self.create(**settings)
        for key,value in settings.items():self.assertEqual(post[key],value)
        self.assertEqual(post['postingMode'],'batch')
        self.approve(post)
        clone=self.client.post(f"/api/posts/{post['id']}/clone",json={}).json()['post']
        for key,value in settings.items():self.assertEqual(clone[key],value)
        changed=self.client.put(f"/api/posts/{post['id']}",json={**self.data,**settings,'batchSize':5}).json()['post']
        self.assertIsNone(changed['approvedRevision'])
        self.assertEqual(self.client.post(f"/api/posts/{post['id']}/start",json={'confirmed':True}).status_code,400)
        for bad in [{'batchSize':0},{'intervalMinutes':0},{'dailyLimit':101},{'scheduleMode':'parallel'}]:
            self.assertEqual(self.client.post('/api/posts',json={**self.data,**settings,**bad}).status_code,422)

    def test_schedule_edit_cancels_schedule_and_approval(self):
        post = self.approve(self.create())
        base=f"/api/posts/{post['id']}"
        self.client.post(base+'/schedule',json={"confirmed":True,"scheduledAt":(datetime.now(timezone.utc)+timedelta(days=1)).isoformat()})
        result=self.client.put(base,json={**self.data,'caption':'Đã sửa'})
        self.assertEqual(result.status_code,200)
        self.assertIsNone(result.json()['post']['scheduledAt'])
        self.assertIsNone(result.json()['post']['approvedRevision'])

    def test_queue_consent_pause_duplicate_and_immutable_sent_post(self):
        post=self.approve(self.create())
        base=f"/api/posts/{post['id']}"
        self.assertEqual(self.client.post(base+'/start',json={}).status_code,400)
        self.assertTrue(self.client.post(base+'/start',json={"confirmed":True}).json()['queue']['running'])
        self.assertEqual(self.client.put(base,json=self.data).status_code,400)
        self.assertFalse(self.client.post(base+'/pause',json={}).json()['queue']['running'])
        service=self.app.state.service
        target=service.store.find(post['id'])['targets'][0]
        target.update(status='submitted',submittedAt=now_iso(),attemptedAt=now_iso())
        self.client.portal.call(service.store.save)
        self.assertEqual(self.client.put(base,json=self.data).status_code,400)
        duplicate=self.approve(self.create())
        self.assertEqual(self.client.post(f"/api/posts/{duplicate['id']}/start",json={"confirmed":True}).status_code,400)
        clone=self.client.post(base+'/clone',json={}).json()['post']
        self.assertEqual(clone['status'],'draft')
        self.assertTrue(all(t['status']=='pending' for t in clone['targets']))

    def test_invalid_links_interval_origin_and_validation(self):
        for value in ['https://facebook.com.evil.test/groups/1/', 'https://example.com/', 'http://facebook.com/groups/1/', 'https://facebook.com/groups/1/posts/2']:
            self.assertEqual(self.client.post('/api/posts',json={**self.data,'groupUrls':value}).status_code,400)
        for value in [0,-1,1441]:
            self.assertEqual(self.client.post('/api/posts',json={**self.data,'intervalMinutes':value}).status_code,422)
        self.assertEqual(self.client.get('/api/state',headers={'origin':'https://evil.example'}).status_code,403)
        self.assertEqual(self.client.post('/api/posts',content='{}',headers={'content-type':'text/plain'}).status_code,415)

    def test_saved_group_deduplication_rename_archive_and_post_approval(self):
        result=self.client.post('/api/groups',json={'url':'https://m.facebook.com/groups/1/?ref=share','name':'Việc làm TP.HCM'})
        self.assertEqual(result.status_code,200)
        group=result.json()['group']
        duplicate=self.client.post('/api/groups',json={'url':'https://facebook.com/groups/1/','name':''}).json()['group']
        self.assertEqual(group['id'],duplicate['id'])
        self.assertEqual(duplicate['name'],'Việc làm TP.HCM')
        post=self.approve(self.create())
        before=post['approvedRevision']
        self.assertEqual(self.client.put(f"/api/groups/{group['id']}",json={'name':'Tuyển dụng Sài Gòn'}).status_code,200)
        self.assertEqual(self.client.post(f"/api/groups/{group['id']}/archive",json={}).status_code,200)
        state=self.client.get('/api/state').json()
        self.assertEqual(next(g for g in state['groups'] if g['id']==group['id'])['active'],False)
        current=next(p for p in state['posts'] if p['id']==post['id'])
        self.assertEqual(current['approvedRevision'],before)
        self.assertEqual(current['status'],'approved')
        self.assertEqual(len(current['groupUrls']),2)
        revived=self.client.post('/api/groups',json={'url':group['url']}).json()['group']
        self.assertTrue(revived['active']);self.assertEqual(revived['name'],'Tuyển dụng Sài Gòn')

    def test_bulk_group_import_validation_and_automatic_post_destinations(self):
        result=self.client.post('/api/groups/import',json={'links':'https://facebook.com/groups/a/\nhttps://m.facebook.com/groups/b/\nhttps://facebook.com/groups/a/'})
        self.assertEqual(result.status_code,200);self.assertEqual(len(result.json()['groups']),2)
        self.assertEqual(self.client.post('/api/groups/import',json={'links':'https://facebook.com/groups/c/\nhttps://evil.example/groups/1/'}).status_code,400)
        self.assertEqual(len(self.client.get('/api/state').json()['groups']),2)
        self.create(groupUrls='https://facebook.com/groups/new/')
        self.assertTrue(any(g['url']=='https://www.facebook.com/groups/new/' for g in self.client.get('/api/state').json()['groups']))

    def test_group_name_check_persists_separately_and_preserves_local_name(self):
        class NameBrowser(FakeBrowser):
            async def call(self, action, **kwargs):
                self.calls.append((action, kwargs))
                return {'data': self.response}

        browser = NameBrowser()
        self.app.state.service.browser = browser
        group = self.client.post('/api/groups', json={
            'url': 'https://facebook.com/groups/123/', 'name': 'Tên riêng', 'categories': ['Quận 9']
        }).json()['group']
        base = f"/api/groups/{group['id']}"
        browser.response = {'name': 'Hội kỹ sư cơ khí'}
        checked = self.client.post(base + '/check-name', json={}).json()['group']
        self.assertEqual(browser.calls, [('lookupGroup', {'url': group['url']})])
        self.assertEqual(checked['nameCheck']['name'], browser.response['name'])
        self.assertTrue(checked['nameCheck']['checkedAt'])
        self.assertEqual(checked['name'], group['name'])
        self.assertEqual(checked['nameSource'], 'manual')
        with closing(sqlite3.connect(Path(self.tmp.name) / 'recruit.sqlite3')) as db:
            row = db.execute('SELECT payload FROM saved_groups WHERE id=?', (group['id'],)).fetchone()
        self.assertEqual(json.loads(row[0]), checked)
        updated = self.client.put(base, json={'name': checked['nameCheck']['name']}).json()['group']
        self.assertEqual(updated['categories'], group['categories'])
        self.assertEqual(updated['name'], checked['nameCheck']['name'])
        for problem in ('redirect', 'login', 'unavailable'):
            browser.response = {'problem': problem}
            result = self.client.post(base + '/check-name', json={}).json()['group']
            self.assertEqual(result['nameCheck']['problem'], problem)
            self.assertNotIn('name', result['nameCheck'])
            self.assertEqual(result['name'], updated['name'])
        self.assertFalse(self.app.state.service.browser_busy)
        self.client.post(base + '/archive', json={})
        self.assertEqual(self.client.post(base + '/check-name', json={}).status_code, 400)
        self.assertEqual(len(browser.calls), 4)

    def test_lookup_name_uses_browser_and_requires_idle_queue(self):
        class NameBrowser(FakeBrowser):
            async def call(self, action, **kwargs):
                self.calls.append((action,kwargs))
                return {'data':{'name':'Hội việc làm Việt Nam'}}
        self.app.state.service.browser=NameBrowser()
        group=self.client.post('/api/groups',json={'url':'https://facebook.com/groups/lookup/'}).json()['group']
        result=self.client.post(f"/api/groups/{group['id']}/lookup",json={})
        self.assertEqual(result.status_code,200);self.assertEqual(result.json()['group']['name'],'Hội việc làm Việt Nam')
        self.assertEqual(result.json()['group']['nameSource'],'facebook')
        post=self.approve(self.create())
        self.client.post(f"/api/posts/{post['id']}/start",json={'confirmed':True})
        self.assertEqual(self.client.post(f"/api/groups/{group['id']}/lookup",json={}).status_code,400)
        self.assertEqual(self.client.post(f"/api/groups/{group['id']}/check-name",json={}).status_code,400)
        self.assertEqual(len(self.app.state.service.browser.calls),1)


class SchedulerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.store=Store(self.tmp.name)

    async def asyncTearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def post(self):
        p={'id':'one','input':{'position':'Test'},'caption':'Nội dung tuyển dụng','groupUrls':groups('https://facebook.com/groups/1/;https://facebook.com/groups/2/'),
           'image':None,'mode':'manual','intervalMinutes':15,'status':'approved','createdAt':now_iso(), 'scheduledAt':None}
        p['targets']=[{'url':u,'status':'pending'} for u in p['groupUrls']]
        p['approvedRevision']=revision(p)
        self.store.posts.insert(0,p)
        return p

    async def test_sequential_send_interval_and_pause(self):
        browser=FakeBrowser();service=Service(self.store,browser);p=self.post()
        service.start_post(p)
        await service.tick()
        self.assertEqual([c[0] for c in browser.calls],['prepare','publish'])
        self.assertEqual(p['targets'][0]['status'],'submitted')
        self.assertEqual(p['targets'][1]['status'],'pending')
        self.assertTrue(service.queue['running'])
        self.assertGreater(parse_stamp(service.queue['nextAt']),datetime.now(timezone.utc)+timedelta(minutes=2,seconds=59))
        await service.tick()
        self.assertEqual(len(browser.calls),2)
        service.stop('Paused');await service.tick();self.assertEqual(len(browser.calls),2)

    async def test_publish_failure_becomes_uncertain_and_never_auto_retries(self):
        browser=FakeBrowser('publish');service=Service(self.store,browser);p=self.post()
        service.start_post(p);await service.tick();await service.tick()
        self.assertEqual(p['targets'][0]['status'],'uncertain')
        self.assertFalse(service.queue['running']);self.assertEqual(len(browser.calls),2)
        with self.assertRaises(ValueError):service.start_post(p)

    async def test_group_timeout_skips_then_continues_without_retry(self):
        class TimeoutBrowser(FakeBrowser):
            async def call(self, action, **kwargs):
                await super().call(action, **kwargs)
                if kwargs['url'].endswith('/1/'):
                    raise ValueError('### Error\nTimeoutError: locator.click: Timeout 30000ms exceeded. Viết gì đó')
        browser=TimeoutBrowser()
        service=Service(self.store,browser)
        p=self.post()
        service.start_post(p, immediate=True)
        await service.tick()
        first, second=p['targets']
        self.assertTrue(first['skipped'])
        self.assertNotIn('attemptedAt',first)
        self.assertTrue(service.queue['running'])
        self.assertEqual(parse_stamp(service.queue['nextAt']),parse_stamp(first['skippedAt'])+timedelta(minutes=15))
        await service.tick()
        self.assertEqual(len(browser.calls),1)
        service.queue['nextAt']=first['skippedAt']=(datetime.now(timezone.utc)-timedelta(minutes=16)).isoformat()
        await service.tick()
        self.assertEqual([args['url'] for _,args in browser.calls],[first['url'],second['url'],second['url']])
        self.assertEqual(p['status'],'published')
        self.assertIn('1/2',p['note'])
        self.assertFalse(service.queue['running'])

    async def test_existing_timeout_is_skipped_on_resume_and_last_error_finishes(self):
        p=self.post()
        p['targets'][0].update(status='failed',error='TimeoutError: locator.click: Timeout 30000ms exceeded.')
        class Denied(FakeBrowser):
            async def call(self, action, **kwargs):
                await super().call(action, **kwargs)
                raise ValueError('GROUP_UNAVAILABLE')
        browser=Denied()
        service=Service(self.store,browser)
        service.start_post(p, immediate=True)
        await service.tick()
        self.assertEqual([args['url'] for _,args in browser.calls],[p['targets'][1]['url']])
        self.assertFalse(service.queue['running'])
        self.assertEqual(p['status'],'draft')
        self.assertIn('0/2',p['note'])

    async def test_browser_failure_stops_entire_queue(self):
        browser=FakeBrowser('prepare');service=Service(self.store,browser);p=self.post()
        service.start_post(p);await service.tick()
        self.assertEqual(p['targets'][0]['status'],'failed');self.assertFalse(service.queue['running'])
        self.assertEqual([c[0] for c in browser.calls],['prepare'])

    async def test_scheduled_post_executes_only_with_matching_authorized_revision(self):
        browser=FakeBrowser();service=Service(self.store,browser);p=self.post()
        p.update(status='scheduled',scheduledAt=(datetime.now(timezone.utc)-timedelta(seconds=1)).isoformat(),scheduleRevision=revision(p))
        await service.tick();await service.tick();self.assertEqual(p['targets'][0]['status'],'submitted')
        service.stop('pause');other=self.post();other['id']='two';other.update(status='scheduled',scheduledAt=(datetime.now(timezone.utc)-timedelta(seconds=1)).isoformat(),scheduleRevision='wrong')
        await service.tick();self.assertEqual(other['status'],'approved');self.assertEqual(len(browser.calls),2)

    async def test_restart_marks_interrupted_uncertain_and_overdue_schedule_paused(self):
        p=self.post();p['targets'][0].update(status='submitting',attemptedAt=now_iso())
        p.update(status='scheduled',scheduledAt=(datetime.now(timezone.utc)-timedelta(days=1)).isoformat(),scheduleRevision=revision(p))
        service=Service(self.store,FakeBrowser())
        self.assertEqual(p['targets'][0]['status'],'uncertain');self.assertEqual(p['status'],'approved');self.assertIsNone(p['scheduledAt']);self.assertFalse(service.queue['running'])


def parse_stamp(value):
    return datetime.fromisoformat(value)


class MigrationTests(unittest.TestCase):
    def test_saved_group_names_survive_restart_and_archived_groups_stay_archived(self):
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder);url='https://www.facebook.com/groups/persist/'
            store.remember_groups([url]);store.groups[0].update(name='Tên đã lưu',active=False,nameSource='manual');store.save();store.close()
            store=Store(folder);store.remember_groups([url]);self.assertEqual(len(store.groups),1);self.assertEqual(store.groups[0]['name'],'Tên đã lưu');self.assertFalse(store.groups[0]['active']);store.close()

    def test_import_keeps_legacy_file_and_sent_history_only_once(self):
        with tempfile.TemporaryDirectory() as folder:
            old=[{'id':'legacy','input':{'position':'Cũ'},'caption':'Bài cũ','groupUrl':'https://facebook.com/groups/1/','status':'submitted','createdAt':now_iso(),
                  'targets':[{'url':'https://www.facebook.com/groups/1/','status':'submitted','submittedAt':now_iso()}]}]
            file=Path(folder)/'drafts.json';file.write_text(json.dumps(old),encoding='utf-8')
            store=Store(folder);self.assertEqual(len(store.posts),1);self.assertEqual(store.posts[0]['status'],'published');self.assertEqual(store.posts[0]['targets'][0]['status'],'submitted');store.close()
            store=Store(folder);self.assertEqual(len(store.posts),1);self.assertTrue(file.exists());store.close()


if __name__=='__main__':unittest.main()
