import tempfile
import unittest
from backend.store import Store
from backend.service import Service


class EngagementTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_verified_link_is_acted_on_and_never_repeated_after_restart(self):
        class Browser:
            calls=0
            async def call(self, action, **kwargs):
                self.calls+=1
                self.request=kwargs
                return {'data':{'status':'done'}}
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder)
            try:
                browser=Browser(); service=Service(store,browser)
                target={'url':'https://www.facebook.com/groups/123/','status':'submitted'}
                post={'id':'test','status':'published','caption':'content','groupUrls':[target['url']],'targets':[target]}
                store.posts.append(post)
                for status in ['pending','rejected','removed','approved']:
                    target['facebookApproval']=status
                    await service.engage_approved(post,target)
                self.assertEqual(browser.calls,0)
                target['facebookPostUrl']='https://www.facebook.com/groups/123/posts/45/'
                await service.engage_approved(post,target)
                self.assertEqual(target['engagementStatus'],'done')
                self.assertEqual(browser.request['postUrl'],target['facebookPostUrl'])
                await Service(store,browser).engage_approved(post,target)
                self.assertEqual(browser.calls,1)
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
                target={'url':'https://www.facebook.com/groups/123/','status':'submitted','facebookApproval':'approved','facebookPostUrl':'https://www.facebook.com/groups/123/posts/45/'}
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
