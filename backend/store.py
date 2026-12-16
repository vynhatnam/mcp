import copy
import json
import sqlite3
from uuid import uuid4
from pathlib import Path
from .domain import now_iso, groups


class Store:
    def __init__(self, folder):
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.instance_lock = (self.folder / 'backend.lock').open('a+b')
        self.instance_lock.seek(0)
        self.instance_lock.write(b'0')
        self.instance_lock.flush()
        self.instance_lock.seek(0)
        try:
            import os
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(self.instance_lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.instance_lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.instance_lock.close()
            raise RuntimeError('Backend khác đang dùng thư mục dữ liệu này. Dừng phiên cũ trước khi khởi động thêm.')
        self.db = sqlite3.connect(self.folder / "recruit.sqlite3")
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
        self.db.execute("CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        self.db.execute("CREATE TABLE IF NOT EXISTS saved_groups (id TEXT PRIMARY KEY, url TEXT UNIQUE NOT NULL, payload TEXT NOT NULL)")
        self.groups = [json.loads(row[0]) for row in self.db.execute("SELECT payload FROM saved_groups ORDER BY rowid DESC")]
        self.posts = [json.loads(row[0]) for row in self.db.execute("SELECT payload FROM posts ORDER BY rowid DESC")]
        marker = self.db.execute("SELECT value FROM metadata WHERE key='imported_legacy'").fetchone()
        if not marker:
            legacy = self.folder / "drafts.json"
            if legacy.exists():
                for post in reversed(json.loads(legacy.read_text(encoding="utf-8-sig"))):
                    if not any(p["id"] == post["id"] for p in self.posts):
                        post["groupUrls"] = groups(post.get("groupUrls") or post.get("groupUrl", ""))
                        old_status = post.get("status")
                        target_status = old_status if old_status in {"submitted", "submitting", "uncertain"} else "pending"
                        post.setdefault("targets", [{"url": url, "status": target_status, "attemptedAt": post.get("submittedAt", post.get("createdAt", now_iso()))} for url in post["groupUrls"]])
                        post["status"] = "published" if post.get("status") == "submitted" else "draft"
                        post["approvedRevision"] = None
                        self.posts.insert(0, post)
            self.save()
            with self.db:
                self.db.execute("INSERT INTO metadata VALUES ('imported_legacy','1')")
        if not self.db.execute("SELECT value FROM metadata WHERE key='five_minute_default'").fetchone():
            for post in self.posts:
                if post.get('intervalMinutes') in (None, 15):
                    post['intervalMinutes'] = 5
            self.save()
            with self.db:
                self.db.execute("INSERT INTO metadata VALUES ('five_minute_default','1')")
        # Existing destinations become reusable without changing any post approval.
        for post in self.posts:
            self.remember_groups(post.get('groupUrls', []))
        self.save()

    def save(self):
        with self.db:
            for post in self.posts:
                self.db.execute("INSERT INTO posts VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload", (post["id"], json.dumps(post, ensure_ascii=False)))
            for group in self.groups:
                self.db.execute("INSERT INTO saved_groups VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET url=excluded.url,payload=excluded.payload", (group['id'], group['url'], json.dumps(group, ensure_ascii=False)))

    def remember_groups(self, urls):
        for url in urls:
            if not any(g['url'] == url for g in self.groups):
                slug = url.rstrip('/').split('/')[-1]
                self.groups.insert(0, {'id': str(uuid4()), 'url': url, 'name': f'Nhóm {slug}', 'nameSource': 'link', 'active': True, 'createdAt': now_iso(), 'updatedAt': now_iso()})

    def find_group(self, id):
        for group in self.groups:
            if group['id'] == id:
                return group
        raise KeyError('Không tìm thấy nhóm đã lưu.')

    def find(self, id):
        for post in self.posts:
            if post["id"] == id and not post.get('deletedAt'):
                return post
        raise KeyError("Không tìm thấy bài viết.")

    def snapshot(self):
        return copy.deepcopy([post for post in self.posts if not post.get('deletedAt')])

    def close(self):
        self.db.close()
        self.instance_lock.close()
