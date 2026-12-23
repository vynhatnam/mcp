"""Deterministic timetable, not a guarantee against Facebook spam filters."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from .domain import parse_time

VIETNAM = timezone(timedelta(hours=7))
INTERVAL_MINUTES = 3
DAILY_LIMIT = 12
SLOT_LIMIT = 4
SLOT_TIMES = ((11, 45), (17, 30), (20, 30))
SLOT_DURATION = timedelta(minutes=30)


def posting_mode(post):
    if post.get('scheduleMode') in {'once', 'batch'}:
        return post['scheduleMode']
    return 'once' if len(post['groupUrls']) <= 3 else 'automatic'


def daily_limit(post):
    return int(post.get('dailyLimit', DAILY_LIMIT))


@dataclass(frozen=True)
class Plan:
    when: datetime
    slot: str | None = None


def attempts(posts):
    return [{**t, 'attemptedAt': t.get('attemptedAt') or t['submittedAt']}
            for p in posts for t in p.get('targets', []) if t.get('attemptedAt') or t.get('submittedAt')]


def daily_used(posts, day):
    return sum(parse_time(t['attemptedAt']).astimezone(VIETNAM).date() == day for t in attempts(posts))


def plan_next(posts, post, earliest, active_slot=None, *, immediate=False):
    due = earliest.astimezone(VIETNAM)
    history = attempts(posts)
    mode = posting_mode(post)
    # Space out group visits without counting a skipped group as a send.
    for target in post.get('targets', []):
        if target.get('skippedAt'):
            due = max(due, parse_time(target['skippedAt']).astimezone(VIETNAM)
                      + timedelta(minutes=post.get('intervalMinutes', INTERVAL_MINUTES)))
    for target in history:
        stamp = target.get('submittedAt') or target['attemptedAt']
        due = max(due, parse_time(stamp).astimezone(VIETNAM) + timedelta(minutes=post.get('intervalMinutes', INTERVAL_MINUTES)))
    if mode == 'batch':
        own = attempts([post])
        if own and len(own) % post.get('batchSize', 3) == 0:
            last = max(parse_time(t.get('submittedAt') or t['attemptedAt']) for t in own)
            due = max(due, last.astimezone(VIETNAM) + timedelta(minutes=post.get('batchPauseMinutes', 30)))
    while daily_used(posts, due.date()) >= daily_limit(post):
        due = datetime.combine(due.date() + timedelta(days=1), datetime.min.time(), VIETNAM)
    if immediate or mode in {'once', 'batch'}:
        return Plan(due.astimezone(timezone.utc))
    if active_slot:
        start = parse_time(active_slot).astimezone(VIETNAM)
        used = sum(t.get('dispatchSlot') == active_slot for t in history)
        if start <= due < start + SLOT_DURATION and used < SLOT_LIMIT:
            return Plan(due.astimezone(timezone.utc), active_slot)
    day = due.date()
    for _ in range(370):
        if daily_used(posts, day) < daily_limit(post):
            for hour, minute in SLOT_TIMES:
                start = datetime.combine(day, datetime.min.time(), VIETNAM).replace(hour=hour, minute=minute)
                key = start.astimezone(timezone.utc).isoformat()
                used = sum(t.get('dispatchSlot') == key for t in history)
                if start >= due and used < SLOT_LIMIT:
                    return Plan(start.astimezone(timezone.utc), key)
        day += timedelta(days=1)
    raise ValueError('Không tìm được khung đăng phù hợp.')
