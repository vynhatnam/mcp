import asyncio
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

from httpx import ASGITransport, AsyncClient

from backend.main import create_app


class Worker:
    def __init__(self):
        self.process = self
        self.calls = []
        self.signing_in = False
        self.result = 'approved'
        self.entered = asyncio.Event()
        self.release = asyncio.Event()

    def poll(self):
        return None

    def close(self):
        self.process = None

    async def call(self, action, **args):
        self.calls.append((action, args))
        if action in ('prepare', 'resolvePostLink', 'lookupGroup'):
            self.entered.set()
            await self.release.wait()
        if action == 'checkApproval':
            if self.signing_in:
                return {'data': {'status': 'login_required'}}
            return {'data': {'groupUrl': args['url'], 'status': self.result, 'evidence': 'own_content_' + self.result}}
        if action == 'resolvePostLink':
            return {'data': {'binding': 'first_posted', 'status': 'opened', 'openedPostToken': 'own-tab'}}
        if action == 'engagePost':
            return {'data': {'status': 'done'}}
        if action == 'lookupGroup':
            return {'data': {'name': 'Quận 9'}}
        return {}


class WorkerTests(unittest.IsolatedAsyncioTestCase):
    async def test_last_check_releases_only_verified_waiting_or_declined_targets(self):
        for status in ('pending', 'rejected', 'approved', 'unknown'):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as folder:
                workers = [Worker() for _ in range(3)]
                for worker in workers:
                    worker.release.set()
                app = create_app(folder, workers[0], run_scheduler=False, extra_browsers=workers[1:])
                url = 'https://www.facebook.com/groups/history/'
                async with app.router.lifespan_context(app), AsyncClient(
                    transport=ASGITransport(app=app), base_url='http://testserver/api/'
                ) as client:
                    service = app.state.service
                    now = datetime.now(timezone.utc)
                    target = {'url': url, 'status': 'submitted', 'submittedAt': now.isoformat()}
                    service.store.posts.append({'id':'old', 'input':{'position':'Old'}, 'caption':'Old',
                                                'status':'published', 'groupUrls':[url], 'targets':[target]})
                    self.assertFalse(service.review_due(target, now + timedelta(minutes=9, seconds=59)))
                    self.assertTrue(service.review_due(target, now + timedelta(minutes=10)))
                    target['submittedAt'] = (now - timedelta(minutes=50)).isoformat()
                    for i, result in enumerate(('rejected', 'pending', status), 1):
                        workers[1].result = result
                        await service.poll_approvals()
                        self.assertEqual(target['automaticChecks'], i)
                        if i < 3:
                            self.assertEqual(len((await client.get('state')).json()['groupLocks']), 1)
                            checked = datetime.fromisoformat(target['approvalCheckedAt'])
                            self.assertFalse(service.review_due(target, checked + timedelta(minutes=19, seconds=59)))
                            self.assertTrue(service.review_due(target, checked + timedelta(minutes=20)))
                            target['approvalCheckedAt'] = (checked - timedelta(minutes=20)).isoformat()
                    state = (await client.get('state')).json()
                    self.assertEqual(state['rejectedGroupUrls'], [url])
                    self.assertEqual(bool(state['groupLocks']), status == 'unknown')
                    self.assertEqual(bool(target.get('reviewAbandonedAt')), status in ('pending','rejected'))
                    self.assertEqual(target.get('engagementStatus') == 'done', status == 'approved')
                    self.assertIsNone(service.next_review_at(target))
                    if status in ('pending', 'rejected'):
                        post = (await client.post('posts', json={
                            'caption': 'Different', 'groupUrls':[url], 'status':'pending_review'
                        })).json()['post']
                        base = f"posts/{post['id']}"
                        await client.post(base + '/approve', json={'confirmed':True})
                        response = await client.post(base + '/start', json={'confirmed':True,'immediate':True})
                        self.assertEqual(response.status_code, 200)
                        await service.tick()
                        self.assertEqual([a for a,_ in workers[0].calls], ['prepare','publish'])
                workers[1].process = workers[1]
                async with app.router.lifespan_context(app):
                    service = app.state.service
                    self.assertEqual(service.rejected_group_urls(), [url])
                    self.assertIsNone(service.next_review_at(service.store.find('old')['targets'][0]))
                    await service.poll_approvals()
                    self.assertEqual(sum(a=='checkApproval' for a,_ in workers[1].calls), 3)

    async def test_independent_intervals_persist_and_do_not_delay_scheduled_work(self):
        workers = [Worker() for _ in range(3)]
        with tempfile.TemporaryDirectory() as folder:
            app = create_app(folder, workers[0], run_scheduler=False, extra_browsers=workers[1:])
            async with app.router.lifespan_context(app), AsyncClient(
                transport=ASGITransport(app=app), base_url='http://testserver/api/'
            ) as client:
                service = app.state.service
                self.assertEqual(await service.tick(), 60)
                self.assertEqual(service.worker_state()['reviewMinutes'], 10)
                payload = {'scheduleMinutes': 6, 'reviewMinutes': 17}
                for field in payload:
                    for bad in [0, 1.5, 1441, True]:
                        response = await client.put('workers/intervals', json={**payload, field: bad})
                        self.assertEqual(response.status_code, 422)
                result = await client.put('workers/intervals', json=payload)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(await service.tick(), 360)
                now = datetime.now(timezone.utc)
                target = {'status': 'submitted', 'submittedAt': now.isoformat()}
                self.assertFalse(service.review_due(target, now + timedelta(minutes=16, seconds=59)))
                self.assertTrue(service.review_due(target, now + timedelta(minutes=17)))
                service.post_wakeup.clear()
                post = (await client.post('posts', json={
                    'caption': 'Test', 'groupUrls': ['https://facebook.com/groups/abc/'], 'status': 'pending_review'
                })).json()['post']
                base = f"posts/{post['id']}"
                await client.post(base + '/approve', json={'confirmed': True})
                scheduled = await client.post(base + '/schedule', json={
                    'confirmed': True, 'scheduledAt': (now + timedelta(seconds=50)).isoformat()
                })
                self.assertEqual(scheduled.status_code, 200)
                self.assertTrue(service.post_wakeup.is_set())
                self.assertTrue(0 < await service.tick() <= 50)
                self.assertTrue(all(not w.calls for w in workers))
            async with app.router.lifespan_context(app):
                state = app.state.service.worker_state()
                for key in payload:
                    self.assertEqual(state[key], payload[key])

    async def test_immediate_send_wakes_idle_loop_and_review_can_run_in_parallel(self):
        workers = [Worker() for _ in range(3)]
        with tempfile.TemporaryDirectory() as folder:
            app = create_app(folder, workers[0], extra_browsers=workers[1:])
            async with app.router.lifespan_context(app), AsyncClient(
                transport=ASGITransport(app=app), base_url='http://testserver/api/'
            ) as client:
                service = app.state.service
                await service.set_scan_intervals(60, 5)
                post = (await client.post('posts', json={
                    'caption': 'Test', 'groupUrls': ['https://facebook.com/groups/new/'], 'status': 'pending_review'
                })).json()['post']
                base = f"posts/{post['id']}"
                await client.post(base + '/approve', json={'confirmed': True})
                url = 'https://www.facebook.com/groups/previous/'
                service.store.posts.append({'id': 'previous', 'status': 'published', 'caption': 'Previous',
                                            'groupUrls': [url], 'targets': [{'url': url, 'status': 'submitted'}]})
                service.review_wakeup.set()
                start = await client.post(base + '/start', json={'confirmed': True, 'immediate': True})
                self.assertEqual(start.status_code, 200)
                try:
                    await asyncio.wait_for(asyncio.gather(workers[0].entered.wait(), workers[1].entered.wait()), 4)
                    self.assertTrue(service.queue['inFlight'])
                    self.assertTrue(service.reviewing('previous'))
                    self.assertFalse(workers[2].calls)
                finally:
                    for worker in workers:
                        worker.release.set()

    async def test_no_review_while_same_group_is_sending_or_user_is_signing_in(self):
        workers = [Worker() for _ in range(3)]
        with tempfile.TemporaryDirectory() as folder:
            app = create_app(folder, workers[0], run_scheduler=False, extra_browsers=workers[1:])
            async with app.router.lifespan_context(app):
                service = app.state.service
                url = 'https://www.facebook.com/groups/example/'
                target = {'url': url, 'status': 'submitted'}
                service.store.posts.append({'id': 'previous', 'status': 'published', 'caption': 'Previous',
                                            'groupUrls': [url], 'targets': [target]})
                service.queue.update(inFlight=True, currentUrl=url)
                await service.poll_approvals()
                with self.assertRaises(ValueError):
                    await service.check_approval('previous', url)
                self.assertFalse(workers[1].calls)
                service.queue.update(inFlight=False, currentUrl=None)
                workers[1].signing_in = True
                await service.poll_approvals()
                await service.poll_approvals()
                self.assertEqual(len(workers[1].calls), 1)
                self.assertTrue(workers[1].calls[0][1]['automatic'])
                self.assertTrue(service.worker_state()['items'][1]['waitingForLogin'])
                self.assertNotIn('approvalCheckedAt', target)
                self.assertFalse(service.jobs)
                workers[1].signing_in = False
                workers[1].release.set()
                service.login_retry_at = 0
                await service.poll_approvals()
                self.assertEqual(target['engagementStatus'], 'done')

    async def test_three_roles_overlap_without_reusing_a_busy_worker(self):
        workers = [Worker() for _ in range(3)]
        with tempfile.TemporaryDirectory() as folder:
            app = create_app(folder, workers[0], run_scheduler=False, extra_browsers=workers[1:])
            async with app.router.lifespan_context(app), AsyncClient(
                transport=ASGITransport(app=app), base_url='http://testserver/api/'
            ) as client:
                service = app.state.service
                review_url = 'https://www.facebook.com/groups/review/'
                service.store.posts.append({
                    'id': 'previous', 'status': 'published', 'caption': 'Previous', 'groupUrls': [review_url],
                    'targets': [{'url': review_url, 'status': 'submitted', 'facebookApproval': 'pending'}],
                })
                post = (await client.post('posts', json={
                    'caption': 'New', 'groupUrls': ['https://www.facebook.com/groups/new/'], 'status': 'pending_review'
                })).json()['post']
                base = f"posts/{post['id']}"
                await client.post(base + '/approve', json={'confirmed': True})
                start = await client.post(base + '/start', json={'confirmed': True, 'immediate': True})
                self.assertEqual(start.status_code, 200)
                group = (await client.post('groups', json={'url': 'https://facebook.com/groups/name/'})).json()['group']
                lookup = f"groups/{group['id']}/check-name"
                tasks = [asyncio.create_task(fn) for fn in (
                    service.tick(), service.poll_approvals(), client.post(lookup, json={})
                )]
                try:
                    await asyncio.wait_for(asyncio.gather(*(w.entered.wait() for w in workers)), timeout=3)
                    state = (await client.get('state')).json()
                    self.assertEqual([w['url'] for w in state['workers']['items']],
                                     [post['groupUrls'][0], review_url, group['url']])
                    self.assertEqual((await client.post(lookup, json={})).status_code, 400)
                    self.assertEqual((await client.put('workers', json={'count': 1})).status_code, 400)
                    self.assertEqual((await client.post('facebook/connect?worker=2', json={})).status_code, 400)
                    await service.tick()
                    await service.poll_approvals()
                finally:
                    for worker in workers:
                        worker.release.set()
                    results = await asyncio.gather(*tasks)
                self.assertEqual(results[2].status_code, 200)
                self.assertEqual([[a for a, _ in w.calls] for w in workers], [
                    ['prepare', 'publish'], ['checkApproval', 'resolvePostLink', 'engagePost'], ['lookupGroup']
                ])
                self.assertEqual(workers[1].calls[-1][1]['openedPostToken'], 'own-tab')
                self.assertFalse(service.jobs)
                await service.poll_approvals()
                self.assertEqual(len(workers[1].calls), 3)
                target = service.store.find(post['id'])['targets'][0]
                target['submittedAt'] = (datetime.now(timezone.utc) - timedelta(minutes=10)).isoformat()
                await service.poll_approvals()
                self.assertEqual(workers[1].calls[3][1]['url'], post['groupUrls'][0])
                self.assertEqual(service.store.find(post['id'])['targets'][0]['engagementStatus'], 'done')
                await service.poll_approvals()
                self.assertEqual(len(workers[1].calls), 6)
            self.assertTrue(all(w.process is None for w in workers))

    async def test_count_limit_routing_and_restart(self):
        with tempfile.TemporaryDirectory() as folder:
            workers = [Worker() for _ in range(3)]
            app = create_app(folder, workers[0], run_scheduler=False, extra_browsers=workers[1:])
            async with app.router.lifespan_context(app), AsyncClient(
                transport=ASGITransport(app=app), base_url='http://testserver/api/'
            ) as client:
                for count in [0, 4]:
                    self.assertEqual((await client.put('workers', json={'count': count})).status_code, 422)
                group = (await client.post('groups', json={'url':'https://facebook.com/groups/abc/'})).json()['group']
                for count in [2, 1, 3, 2]:
                    response = await client.put('workers', json={'count': count})
                    self.assertEqual(len(response.json()['items']), count)
                    self.assertEqual((await client.post(f'facebook/connect?worker={count+1}', json={})).status_code, 400)
                    worker = workers[count-1]
                    worker.release.set()
                    await client.post(f'facebook/connect?worker={count}', json={})
                    await client.post(f"groups/{group['id']}/check-name", json={})
                    self.assertEqual([a for a, _ in worker.calls[-2:]], ['connect', 'lookupGroup'])
            async with app.router.lifespan_context(app):
                self.assertEqual(app.state.service.worker_count, 2)
