import tempfile
import unittest
from backend.domain import group_blocker, now_iso
from backend.moderation import apply_observation
from backend.store import Store
from backend.service import Service


class ModerationTests(unittest.TestCase):
    def test_four_categories_and_transition_from_posted_to_removed(self):
        target=self.target()
        for status in ['pending','rejected','approved','removed']:
            apply_observation(target,{'status':status,'evidence':'own_content_'+status,'groupUrl':target['url']})
            self.assertEqual(target['facebookApproval'],status)
            self.assertEqual(target['approvalCheckStatus'],status)
            self.assertEqual(group_blocker([{'targets':[target]}],target['url']) is None,status=='approved')
        self.assertNotIn('facebookApprovedAt',target)

    def target(self):
        return {'url':'https://www.facebook.com/groups/123/','status':'submitted','attemptedAt':now_iso(),'facebookApproval':'pending'}

    def test_only_matching_group_post_link_can_unlock(self):
        for url in ['https://evil.test/groups/123/posts/45/','https://www.facebook.com/groups/999/posts/45/','https://www.facebook.com/groups/123/']:
            target=self.target();apply_observation(target,{'status':'approved','postUrl':url})
            self.assertEqual(target['facebookApproval'],'pending')
        target=self.target();apply_observation(target,{'status':'approved','postUrl':'https://www.facebook.com/groups/123/posts/45/','reason':'matched'})
        self.assertEqual(target['facebookApproval'],'approved');self.assertEqual(target['facebookApprovalSource'],'mcp_observation')

    def test_unknown_and_pending_keep_lock_and_different_post_id_is_rejected(self):
        target=self.target();target['facebookPostUrl']='https://www.facebook.com/groups/123/posts/45/'
        for result in [{'status':'unknown'},{'status':'pending','postUrl':target['facebookPostUrl']},{'status':'approved','postUrl':'https://www.facebook.com/groups/123/posts/46/'}]:
            apply_observation(target,result);self.assertNotEqual(target.get('facebookApproval'),'approved')
        self.assertEqual(target['facebookPostUrl'],'https://www.facebook.com/groups/123/posts/45/')

    def test_pending_own_content_needs_no_public_permalink_but_never_releases_lock(self):
        target=self.target()
        apply_observation(target,{'status':'pending','evidence':'own_content_pending','groupUrl':target['url'],'reason':'Found pending'})
        self.assertEqual(target['approvalCheckStatus'],'pending')
        post={'input':{'position':'Test'},'targets':[target]}
        self.assertIsNotNone(group_blocker([post],target['url']))
        self.assertNotIn('facebookPostUrl',target)
        target['status']='uncertain'
        apply_observation(target,{'status':'pending','evidence':'own_content_pending','groupUrl':target['url']})
        self.assertEqual(target['status'],'uncertain')
        apply_observation(target,{'status':'approved','evidence':'own_content_pending','groupUrl':target['url']})
        self.assertNotEqual(target['facebookApproval'],'approved')


class ReadOnlyCheckTests(unittest.IsolatedAsyncioTestCase):
    async def test_rejected_observation_is_saved_but_keeps_group_locked(self):
        target={'url':'https://www.facebook.com/groups/123/','status':'submitted'}
        apply_observation(target,{'status':'rejected','evidence':'own_content_rejected','groupUrl':target['url']})
        self.assertEqual(target['facebookApproval'],'rejected')
        self.assertEqual(target['approvalCheckStatus'],'rejected')
        self.assertIsNotNone(group_blocker([{'targets':[target]}],target['url']))
        other={'url':target['url'],'status':'submitted'}
        apply_observation(other,{'status':'rejected','evidence':'own_content_rejected','groupUrl':'https://www.facebook.com/groups/999/'})
        self.assertNotIn('facebookApproval',other)

    async def test_worker_result_unlocks_and_failure_never_unlocks(self):
        class Browser:
            calls=[]
            fail=False
            async def call(self,action,**kwargs):
                self.calls.append(action)
                if self.fail:raise ValueError('Login required')
                if action == 'resolvePostLink':
                    assert kwargs['selectionMode'] == 'first_posted'
                    return {'data': {'status': 'opened', 'binding': 'first_posted', 'openedPostToken': 'first-dialog'}}
                if action == 'engagePost':
                    self.engaged_url = kwargs['postUrl']
                    return {'data': {'status': 'done'}}
                return {'data':{'status':'approved','postUrl':'https://www.facebook.com/groups/123/posts/45/','reason':'matched'}}
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder)
            try:
                target={'url':'https://www.facebook.com/groups/123/','status':'submitted','attemptedAt':now_iso()}
                post={'id':'check','input':{'position':'Check'},'caption':'content','status':'published','groupUrls':[target['url']],'targets':[target]}
                store.posts.append(post);browser=Browser();service=Service(store,browser)
                browser.fail=True;await service.check_approval('check',target['url'])
                self.assertIsNotNone(group_blocker(store.posts,target['url']));self.assertFalse(service.browser_busy)
                browser.fail=False;await service.check_approval('check',target['url'])
                self.assertIsNone(group_blocker(store.posts, target['url']))
                self.assertEqual(browser.calls, ['checkApproval', 'checkApproval', 'resolvePostLink', 'engagePost'])
                self.assertIsNone(browser.engaged_url)
                self.assertEqual(target['engagementStatus'], 'done')
                service.queue.update(running=True)
                with self.assertRaises(ValueError):await service.check_approval('check',target['url'])
            finally:store.close()

    async def test_background_does_not_start_a_closed_browser(self):
        class Browser:
            async def call(self,*args,**kwargs):raise AssertionError('must not start browser')
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder)
            try:await Service(store,Browser()).poll_approvals()
            finally:store.close()
