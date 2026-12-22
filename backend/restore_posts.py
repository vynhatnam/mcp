"""Run python -m backend.restore_posts with the backend stopped on the destination."""

import json
import os
from pathlib import Path
import re

from .store import Store


BACKEND = Path(__file__).resolve().parent


def restore(folder):
    source = BACKEND / "post-snapshot"
    posts = json.loads((source / "posts.json").read_text(encoding="utf-8"))
    store = Store(folder, group_snapshot=BACKEND / "saved-groups.json")
    try:
        if store.posts:
            if store.posts == posts:
                return
            raise ValueError("Máy đã có dữ liệu bài viết. Hãy dùng thư mục dữ liệu trống.")
        for post in posts:
            name = post.get("image")
            if not name:
                continue
            if not re.fullmatch(r"[a-f0-9-]+\.(png|svg)", name):
                raise ValueError("Tên tệp ảnh không hợp lệ.")
            content = (source / name).read_bytes()
            destination = store.folder / name
            if destination.exists():
                if destination.read_bytes() != content:
                    raise ValueError(f"Ảnh trên máy khác với bản sao: {name}")
                continue
            with destination.open("xb") as image:
                image.write(content)
        # Store loads rows newest first.
        store.posts = list(reversed(posts))
        store.save()
    finally:
        store.close()


if __name__ == "__main__":
    restore(Path(os.environ.get("RECRUIT_DATA_DIR", BACKEND.parent / "data")))
    print("Đã khôi phục dữ liệu bài viết.")
