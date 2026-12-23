import hashlib
import json
import re
import unicodedata
from datetime import datetime, timezone
from urllib.parse import urlparse

DEFAULT_COMMENT = 'Quan tâm đến vị trí thì ib mình nhé'


def comment_for(post, url):
    lines = post.get('commentLines', DEFAULT_COMMENT).splitlines()
    if not lines:
        return ''
    if len(lines) == 1:
        return lines[0]
    return lines[post['groupUrls'].index(url) % len(lines)]


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def parse_time(value):
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            raise ValueError()
        return dt.astimezone(timezone.utc)
    except (ValueError, TypeError, AttributeError):
        raise ValueError("Thời gian phải có ngày, giờ và múi giờ hợp lệ.")


def groups(value):
    entries = value if isinstance(value, list) else re.split(r"[\s,;]+", value or "")
    result = []
    for item in entries:
        item = str(item).strip()
        if not item:
            continue
        url = urlparse(item)
        match = re.fullmatch(r"/groups/([a-zA-Z0-9._-]+)/?", url.path)
        if (url.scheme != "https" or url.netloc not in {"facebook.com", "www.facebook.com", "m.facebook.com"}
                or not match or match[1] in {"feed", "discover", "joins"}):
            raise ValueError(f"Link nhóm Facebook không hợp lệ: {item[:150]}")
        normalized = f"https://www.facebook.com/groups/{match[1]}/"
        if normalized not in result:
            result.append(normalized)
    if len(result) > 100:
        raise ValueError("Tối đa 100 nhóm trong một danh sách.")
    return result


def revision(post):
    payload = [post["caption"], post.get("image"), post["groupUrls"]]
    if 'commentLines' in post:
        payload.append(post['commentLines'])
    if 'scheduleMode' in post:
        payload.append([post['scheduleMode'], post.get('intervalMinutes', 3), post.get('batchSize', 3), post.get('batchPauseMinutes', 30), post.get('dailyLimit', 12)])
    return hashlib.sha256(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def content_key(post):
    return " ".join(unicodedata.normalize("NFC", post["caption"]).split())


def locks_group(target):
    return (target['status'] in {'submitting', 'uncertain'} or
            (target['status'] == 'submitted' and target.get('facebookApproval') != 'approved'
             and not target.get('reviewAbandonedAt')))


def group_blocker(posts, url):
    for post in posts:
        for target in post.get('targets', []):
            if target['url'] == url and locks_group(target):
                return post, target
    return None


def require_group_available(posts, url):
    blocker = group_blocker(posts, url)
    if blocker:
        post, target = blocker
        raise ValueError(f"Nhóm {url} đang có bài chưa xác nhận được Facebook duyệt: {post['input']['position']}. Không gửi thêm bài vào nhóm này.")


def approved(post):
    if post["status"] not in {"approved", "scheduled"} or post.get("approvedRevision") != revision(post):
        raise ValueError("Nội dung và danh sách nhóm hiện tại chưa được duyệt.")


def duplicates(posts, post, url):
    now = datetime.now(timezone.utc)
    for other in posts:
        if content_key(other) != content_key(post):
            continue
        for target in other.get("targets", []):
            if target["url"] != url:
                continue
            if target["status"] in {"submitting", "uncertain"}:
                return True
            if target["status"] == "submitted":
                stamp = target.get("submittedAt") or target.get("attemptedAt") or other["createdAt"]
                if (now - parse_time(stamp)).total_seconds() < 86400:
                    return True
    return False
