import { spawnSync } from 'node:child_process';
import path from 'node:path';
const python = process.platform === 'win32' ? path.resolve('backend/.venv/Scripts/python.exe') : path.resolve('backend/.venv/bin/python');
const result = spawnSync(python, ['-m', 'unittest', 'discover', '-s', 'backend/tests', '-v'], { stdio:'inherit' });
if (result.error) console.error('Hãy tạo backend/.venv và cài backend/requirements.txt trước khi chạy kiểm tra.');
process.exit(result.status ?? 1);
