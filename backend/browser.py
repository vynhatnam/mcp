import asyncio
import json
import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class BrowserClient:
    def __init__(self, *, headless=False, isolated=False, worker=1):
        if worker not in (1, 2, 3):
            raise ValueError('Chỉ hỗ trợ MCP 1, 2 và 3.')
        self.process = None
        self.lock = asyncio.Lock()
        self.counter = 0
        self.worker_options = ([] if not headless else ['--headless']) + ([] if not isolated else ['--isolated'])
        self.worker_options.append(f'--worker={worker}')

    def _call(self, action, **kwargs):
        if self.process is None or self.process.poll() is not None:
            self.process = subprocess.Popen(
                ["node", str(ROOT / "backend/browser_worker.mjs"), *self.worker_options], cwd=ROOT,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding="utf-8", creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
        self.counter += 1
        self.process.stdin.write(json.dumps({"id": self.counter, "action": action, **kwargs}, ensure_ascii=False) + "\n")
        self.process.stdin.flush()
        line = self.process.stdout.readline()
        if not line:
            raise ValueError("Kết nối Playwright MCP đã dừng. Hãy đăng nhập lại.")
        result = json.loads(line)
        if result.get("error"):
            raise ValueError(result["error"])
        return result

    async def call(self, action, **kwargs):
        async with self.lock:
            return await asyncio.to_thread(self._call, action, **kwargs)

    def close(self):
        if self.process and self.process.poll() is None:
            self.process.stdin.close()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.terminate()
                self.process.wait()
        self.process = None

