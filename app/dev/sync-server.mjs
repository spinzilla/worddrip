// 本机起同步服务（server/sync）时共用的两个小工具，让自检脚本在 Windows / macOS / Linux / GitHub Actions 上都能跑。
//   syncPython(root)  找 Python：先看环境变量 SYNC_PYTHON，再找 server/sync/.venv 里的 python，
//                     都没有就用 PATH 里的 python（Windows）或 python3（其他系统）。
//   syncScratchDir()  放临时库的目录：Windows 上有 D:\tmp 就用 D:\tmp\es-sync（老习惯），
//                     否则用系统临时目录下的 es-sync。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const isWin = process.platform === 'win32';

export function syncPython(root) {
  if (process.env.SYNC_PYTHON) return process.env.SYNC_PYTHON;
  const venv = isWin
    ? path.join(root, '.venv', 'Scripts', 'python.exe')
    : path.join(root, '.venv', 'bin', 'python');
  if (fs.existsSync(venv)) return venv;
  return isWin ? 'python' : 'python3';
}

export function syncScratchDir() {
  const dir = isWin && fs.existsSync('D:\\tmp')
    ? 'D:\\tmp\\es-sync'
    : path.join(os.tmpdir(), 'es-sync');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
