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
