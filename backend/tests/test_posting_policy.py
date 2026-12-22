import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from backend.domain import revision
from backend.posting_policy import plan_next, daily_used, posting_mode, VIETNAM
from backend.store import Store
from backend.service import Service


def instant(value):
    return datetime.fromisoformat(value).astimezone(timezone.utc)


def post(count):
    urls=[f'https://www.facebook.com/groups/g{i}/' for i in range(count)]
    result={'id':'policy-post','caption':'Test recruitment','input':{'position':'Test'},'groupUrls':urls,
            'targets':[{'url':url,'status':'pending'} for url in urls], 'mode':'manual','image':None,
            'status':'approved','intervalMinutes':3,'createdAt':'2027-01-01T00:00:00+00:00','scheduledAt':None}
    result['approvedRevision']=revision(result)
    return result


class PolicyTests(unittest.TestCase):
    def test_custom_batch_interval_pause_and_daily_limit(self):
        p=post(5);p.update(scheduleMode='batch',batchSize=2,batchPauseMinutes=20,intervalMinutes=1,dailyLimit=50)
        t=instant('2027-01-01T08:00:00+07:00')
        self.assertEqual(plan_next([p],p,t).when,t)
        p['targets'][0].update(attemptedAt=t.isoformat(),submittedAt=t.isoformat())
        self.assertEqual(plan_next([p],p,t).when,t+timedelta(minutes=1))
        p['targets'][1].update(attemptedAt=(t+timedelta(minutes=1)).isoformat(),submittedAt=(t+timedelta(minutes=1)).isoformat())
        self.assertEqual(plan_next([p],p,t).when,t+timedelta(minutes=21))
        p.update(scheduleMode='once')
        self.assertEqual(plan_next([p],p,t).when,t+timedelta(minutes=2))
        self.assertEqual(posting_mode(p),'once')

    def test_custom_settings_are_included_in_approval_revision(self):
        p=post(4);p.update(scheduleMode='batch',batchSize=2,intervalMinutes=5,dailyLimit=50)
        before=revision(p);p['batchSize']=3
        self.assertNotEqual(before,revision(p))

    def test_mode_threshold_and_next_slot_in_vietnam(self):
        self.assertEqual(posting_mode(post(3)),'once')
        self.assertEqual(posting_mode(post(4)),'automatic')
        now=instant('2027-01-01T12:00:00+07:00')
        self.assertEqual(plan_next([],post(3),now).when,now)
        self.assertEqual(plan_next([],post(4),now).when,instant('2027-01-01T17:30:00+07:00'))
        self.assertEqual(plan_next([],post(4),instant('2027-01-01T21:00:00+07:00')).when,instant('2027-01-02T11:45:00+07:00'))

    def test_three_minute_gap_starts_after_send_finishes(self):
        sent=post(1)
        sent['targets'][0].update(status='submitted',attemptedAt='2027-01-01T11:45:00+07:00',submittedAt='2027-01-01T11:45:40+07:00')
        plan=plan_next([sent],post(2),instant('2027-01-01T11:46:00+07:00'))
        self.assertEqual(plan.when,instant('2027-01-01T11:48:40+07:00'))

    def test_four_per_slot_and_no_catchup_outside_session(self):
        slot=instant('2027-01-01T11:45:00+07:00').isoformat()
        sent=post(4)
        for i,t in enumerate(sent['targets']):
            t.update(status='submitted',attemptedAt=(instant('2027-01-01T11:45:00+07:00')+timedelta(minutes=i*3)).isoformat(),dispatchSlot=slot)
        self.assertEqual(plan_next([sent],post(4),instant('2027-01-01T11:55:00+07:00'),slot).when,instant('2027-01-01T17:30:00+07:00'))
        self.assertEqual(plan_next([],post(4),instant('2027-01-01T14:00:00+07:00'),slot).when,instant('2027-01-01T17:30:00+07:00'))

    def test_daily_limit_shared_across_posts_including_deleted_and_uncertain(self):
        sent=post(12);sent['deletedAt']='2027-01-01T12:00:00+07:00'
        for t in sent['targets']:t.update(status='uncertain',attemptedAt='2027-01-01T11:45:00+07:00')
        now=instant('2027-01-01T12:00:00+07:00')
        self.assertEqual(daily_used([sent],now.astimezone(VIETNAM).date()),12)
        self.assertEqual(plan_next([sent],post(2),now).when,instant('2027-01-02T00:00:00+07:00'))
        self.assertEqual(plan_next([sent],post(4),now).when,instant('2027-01-02T11:45:00+07:00'))


class TimetableTests(unittest.IsolatedAsyncioTestCase):
    async def test_immediate_start_keeps_interval_and_daily_limit(self):
        class Browser:
            async def call(self, action, **kwargs):
                return None

        now = instant('2027-01-01T10:00:00+07:00')
        with tempfile.TemporaryDirectory() as folder, patch('backend.service.datetime') as clock:
            clock.now.return_value = now
            store = Store(folder)
            try:
                p = post(5)
                p['dailyLimit'] = 2
                p['approvedRevision'] = revision(p)
                store.posts.append(p)
                service = Service(store, Browser())
                service.start_post(p, immediate=True)
                await service.tick()
                self.assertEqual(p['targets'][0]['status'], 'submitted')
                self.assertEqual(instant(service.queue['nextAt']), now + timedelta(minutes=3))
                clock.now.return_value = instant(service.queue['nextAt'])
                await service.tick()
                self.assertEqual(instant(p['scheduledAt']), instant('2027-01-02T00:00:00+07:00'))
                clock.now.return_value = instant(p['scheduledAt'])
                await service.tick()
                self.assertEqual(p['targets'][2]['status'], 'submitted')
            finally:
                store.close()

    async def test_batch_queue_uses_configured_interval_pause_and_preserves_settings_on_restart(self):
        class Browser:
            async def call(self,*args,**kwargs):return None
        clock=[instant('2027-01-01T08:00:00+07:00')]
        class Clock(datetime):
            @classmethod
            def now(cls,tz=None):return clock[0].astimezone(tz or timezone.utc)
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder)
            try:
                p=post(5);p.update(scheduleMode='batch',batchSize=2,batchPauseMinutes=45,intervalMinutes=1,dailyLimit=50)
                p['approvedRevision']=revision(p);store.posts.append(p)
                service=Service(store,Browser())
                self.assertEqual(p['intervalMinutes'],1)
                with patch('backend.service.datetime',Clock):
                    service.start_post(p)
                    await service.tick()
                    self.assertEqual(instant(service.queue['nextAt']),clock[0]+timedelta(minutes=1))
                    clock[0]=instant(service.queue['nextAt']);await service.tick()
                    self.assertEqual(p['status'],'scheduled')
                    self.assertEqual(instant(p['scheduledAt']),clock[0]+timedelta(minutes=45))
                    clock[0]=instant(p['scheduledAt']);await service.tick()
                    self.assertEqual(sum(t['status']=='submitted' for t in p['targets']),3)
            finally:store.close()

    async def test_thirteen_groups_span_three_sessions_and_continue_next_day(self):
        class Browser:
            def __init__(self):self.calls=[]
            async def call(self,action,**kwargs):self.calls.append(action)
        clock=[instant('2027-01-01T10:00:00+07:00')]
        class Clock(datetime):
            @classmethod
            def now(cls,tz=None):return clock[0].astimezone(tz or timezone.utc)
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder)
            try:
                browser=Browser();service=Service(store,browser);p=post(13);store.posts.append(p)
                with patch('backend.service.datetime',Clock):
                    service.start_post(p)
                    self.assertFalse(service.queue['running']);self.assertEqual(p['status'],'scheduled')
                    self.assertEqual(instant(p['scheduledAt']),instant('2027-01-01T11:45:00+07:00'))
                    for session in ['11:45','17:30','20:30']:
                        clock[0]=instant(f'2027-01-01T{session}:01+07:00')
                        for i in range(4):
                            await service.tick()
                            if i<3:
                                self.assertTrue(service.queue['running'])
                                clock[0]=instant(service.queue['nextAt'])
                        self.assertFalse(service.queue['running'])
                        self.assertEqual(p['status'],'scheduled')
                    self.assertEqual(sum(t['status']=='submitted' for t in p['targets']),12)
                    self.assertEqual(instant(p['scheduledAt']),instant('2027-01-02T11:45:00+07:00'))
                    await service.tick();self.assertEqual(len(browser.calls),24)
                    clock[0]=instant('2027-01-02T11:45:01+07:00');await service.tick()
                    self.assertEqual(p['status'],'published');self.assertEqual(len(browser.calls),26)
            finally:store.close()
