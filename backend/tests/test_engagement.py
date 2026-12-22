import tempfile
import unittest
from backend.store import Store
from backend.service import Service


class EngagementTests(unittest.IsolatedAsyncioTestCase):
    async def test_poll_skips_completed_group_after_restart_but_checks_other_groups(self):
        class Browser:
            def __init__(self):
                self.process = self
                self.checked = []

            def poll(self):
                return None

            async def call(self, action, **kwargs):
                self.checked.append((action, kwargs['url']))
                return {'data': {'status': 'unknown'}}

        with tempfile.TemporaryDirectory() as folder:
            done = 'https://www.facebook.com/groups/123/'
            waiting = 'https://www.facebook.com/groups/456/'
            store = Store(folder)
            try:
                store.posts.append({
                    'id': 'test', 'status': 'published', 'caption': 'Test',
                    'groupUrls': [done, waiting],
                    'targets': [
                        {'url': done, 'status': 'submitted', 'facebookApproval': 'approved', 'engagementStatus': 'done'},
                        {'url': waiting, 'status': 'submitted', 'facebookApproval': 'pending'},
                    ],
                })
                store.save()
            finally:
                store.close()
            store = Store(folder)
            try:
                browser = Browser()
                service = Service(store, browser)
                await service.poll_approvals()
                await service.poll_approvals()
                await service.check_approval('test', done, automatic=True)
                self.assertEqual(browser.checked, [('checkApproval', waiting)])
            finally:
                store.close()

    async def test_stats_transition_triggers_first_post_flow_once_then_polling_does_not_repeat_it(self):
        class Browser:
            calls=[]
            async def call(self,action,**kwargs):
                self.calls.append(action)
                if action=='checkApproval':return {'data':{'status':'approved','evidence':'own_content_approved','groupUrl':target['url']}}
                if action=='resolvePostLink':
                    assert target['facebookApproval']=='approved'
                    assert kwargs['selectionMode']=='first_posted'
                    assert 'engagementTriggeredAt' in target
                    self.saved=store.db.execute('SELECT payload FROM posts WHERE id=?', ('test',)).fetchone()[0]
                    return {'data':{'status':'opened','binding':'first_posted','openedPostToken':'event-token'}}
                return {'data':{'status':'done'}}
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder)
            try:
                browser=Browser();service=Service(store,browser)
                target={'url':'https://www.facebook.com/groups/123/','status':'submitted','facebookApproval':'pending'}
                post={'id':'test','status':'published','caption':'content','targets':[target]};store.posts.append(post)
                await service.check_approval('test',target['url'])
                trigger=target['engagementTriggeredAt']
                self.assertIn('approved',browser.saved)
                self.assertEqual(browser.calls,['checkApproval','resolvePostLink','engagePost'])
                await service.check_approval('test',target['url'])
                self.assertEqual(browser.calls,['checkApproval','resolvePostLink','engagePost','checkApproval'])
                self.assertEqual(target['engagementTriggeredAt'],trigger)
                self.assertEqual(target['engagementStatus'],'done')
            finally:store.close()

    async def test_opened_dialog_context_is_used_without_inventing_a_permalink(self):
        class Browser:
            calls=[]
            async def call(self,action,**kwargs):
                self.calls.append(action)
                if action=='resolvePostLink':return {'data':{'status':'opened','binding':'send_time','openedPostToken':'temporary-token'}}
                self.token=kwargs['openedPostToken']
                self.link=kwargs['postUrl']
                return {'data':{'status':'done'}}
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder)
            try:
                browser=Browser();service=Service(store,browser)
                target={'url':'https://www.facebook.com/groups/123/','status':'submitted','facebookApproval':'approved','approvalCheckStatus':'approved','facebookApprovalSource':'mcp_observation'}
                post={'id':'test','caption':'content','targets':[target]};store.posts.append(post)
                await service.engage_approved(post,target)
                self.assertEqual(browser.calls,['resolvePostLink','engagePost'])
                self.assertEqual(browser.token,'temporary-token')
                self.assertIsNone(browser.link)
                self.assertNotIn('facebookPostUrl',target)
                self.assertNotIn('openedPostToken',target)
                self.assertEqual(target['engagementOpenedVia'],'view_in_group')
                self.assertEqual(target['engagementStatus'],'done')
                await service.engage_approved(post,target)
                self.assertEqual(len(browser.calls),2)
            finally:store.close()

    async def test_link_resolution_failure_waits_without_starting_comment_then_recovers(self):
        class Browser:
            ready=False
            calls=[]
            async def call(self,action,**kwargs):
                self.calls.append(action)
                if action=='resolvePostLink':
                    return {'data':{'status':'resolved','binding':'send_time','postUrl':'https://www.facebook.com/groups/123/posts/45/'}} if self.ready else {'data':{'status':'blocked','reason':'No timestamp yet'}}
                return {'data':{'status':'done'}}
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder)
            try:
                browser=Browser();service=Service(store,browser)
                target={'url':'https://www.facebook.com/groups/123/','status':'submitted','facebookApproval':'approved','approvalCheckStatus':'approved','facebookApprovalSource':'mcp_observation'}
                post={'id':'test','caption':'content','targets':[target]};store.posts.append(post)
                await service.engage_approved(post,target)
                self.assertEqual(target['engagementStatus'],'waiting')
                self.assertNotIn('facebookPostUrl',target)
                self.assertEqual(browser.calls,['resolvePostLink'])
                browser.ready=True;await service.engage_approved(post,target)
                self.assertEqual(browser.calls,['resolvePostLink','resolvePostLink','engagePost'])
                self.assertEqual(target['facebookPostId'],'45')
                self.assertEqual(target['engagementStatus'],'done')
            finally:store.close()

    async def test_posted_scan_is_used_directly_and_never_repeated_after_restart(self):
        class Browser:
            calls=0
            async def call(self, action, **kwargs):
                self.calls+=1
                self.request=kwargs
                if action == 'resolvePostLink':
                    return {'data':{'status':'resolved','binding':'send_time','postUrl':'https://www.facebook.com/groups/123/posts/45/'}}
                self.assert_saved = store.db.execute('SELECT payload FROM posts WHERE id=?', ('test',)).fetchone()[0]
                return {'data':{'status':'done'}}
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder)
            try:
                browser=Browser(); service=Service(store,browser)
                target={'url':'https://www.facebook.com/groups/123/','status':'submitted'}
                post={'id':'test','status':'published','caption':'content','groupUrls':[target['url']],'targets':[target]}
                store.posts.append(post)
                for status in ['pending','rejected','removed']:
                    target['facebookApproval']=status
                    await service.engage_approved(post,target)
                self.assertEqual(browser.calls,0)
                target.update(facebookApproval='approved',approvalCheckStatus='approved',facebookApprovalSource='mcp_observation')
                await service.engage_approved(post,target)
                self.assertEqual(browser.request['postUrl'],'https://www.facebook.com/groups/123/posts/45/')
                self.assertIn('facebookPostUrl',browser.assert_saved)
                self.assertTrue(browser.request['verifiedPosted'])
                target['facebookPostUrl']='https://www.facebook.com/groups/123/posts/45/'
                await service.engage_approved(post,target)
                self.assertEqual(target['engagementStatus'],'done')
                await Service(store,browser).engage_approved(post,target)
                self.assertEqual(browser.calls,2)
            finally:store.close()

    async def test_uncertain_attempt_and_deleted_posts_are_not_retried(self):
        class Browser:
            calls=0
            async def call(self,*args,**kwargs):
                self.calls+=1
                raise ValueError('Timeout after sending')
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder)
            try:
                browser=Browser();service=Service(store,browser)
                target={'url':'https://www.facebook.com/groups/123/','status':'submitted','facebookApproval':'approved','approvalCheckStatus':'approved','facebookApprovalSource':'mcp_observation','facebookPostBinding':'send_time','facebookPostUrl':'https://www.facebook.com/groups/123/posts/45/'}
                post={'id':'test','caption':'content','targets':[target]}
                store.posts.append(post)
                await service.engage_approved(post,target)
                await service.engage_approved(post,target)
                self.assertEqual(browser.calls,1)
                self.assertEqual(target['engagementStatus'],'uncertain')
                target.pop('engagementStatus');post['deletedAt']='deleted'
                await service.engage_approved(post,target)
                self.assertEqual(browser.calls,1)
            finally:store.close()
