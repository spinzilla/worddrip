/**
 * 099 同步提醒与相对时间纯函数测试。运行：node test-sync-nudge.mjs
 */
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const out = join(tmpdir(), `sync-nudge-${process.pid}.mjs`);
await build({ entryPoints: ['utils/syncNudge.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const { chooseSyncNudge, formatSyncTime, SYNC_NUDGE_DISMISS_MS } = await import(pathToFileURL(out).href);
const NOW = new Date(2026, 10, 25, 21, 3).getTime();
const DAY = 86_400_000;
const state = (patch = {}) => ({ phase: 'off', notice: '', lastAt: null, failStreak: 0, ...patch });
const kind = (s, available = true, count = 20, now = NOW, until = 0) => chooseSyncNudge(s, available, count, now, until).kind;
let n = 0;
const ok = name => console.log(`PASS ${++n} ${name}`);

assert.equal(kind(state(), true, 19), 'none');
assert.deepEqual(chooseSyncNudge(state(), true, 20, NOW), { kind: 'not-enabled', count: 20 });
assert.equal(kind(state(), true, 21), 'not-enabled');
ok('没开同步：19 个词不提醒，20 个词起提醒并带正确词数');
assert.equal(kind(state(), false, 100), 'none');
ok('syncAvailable 为假时不提醒');
assert.equal(kind(state(), true, 20, NOW, NOW + 1), 'none');
assert.equal(kind(state(), true, 20, NOW, NOW), 'not-enabled');
assert.equal(kind(state(), true, 20, NOW, NOW - 1), 'not-enabled');
assert.equal(SYNC_NUDGE_DISMISS_MS, 14 * DAY);
ok('「先不」到期前隐藏，到期当刻及之后恢复，隐藏期为 14 天');

const lastAt = NOW - 5 * DAY;
assert.deepEqual(chooseSyncNudge(state({ phase: 'idle', lastAt }), true, 0, NOW), { kind: 'stale', days: 5 });
assert.equal(kind(state({ phase: 'idle', lastAt: NOW - 3 * DAY }), true, 0), 'none');
assert.deepEqual(chooseSyncNudge(state({ phase: 'idle', lastAt: NOW - 3 * DAY - 1 }), true, 0, NOW), { kind: 'stale', days: 3 });
assert.equal(kind(state({ phase: 'running', lastAt }), true, 0), 'none');
assert.equal(kind(state({ phase: 'idle', lastAt: null }), true, 0), 'none');
ok('stale：刚好 3 天不提醒，超过才提醒；同步中、从未成功同步不误报');

assert.equal(kind(state({ phase: 'idle', failStreak: 3 }), true, 0), 'failed');
assert.equal(kind(state({ phase: 'off', notice: '空间被删' }), true, 100), 'dropped');
assert.equal(kind(state({ phase: 'off', notice: '空间被删', failStreak: 9, lastAt }), true, 100), 'dropped');
assert.equal(kind(state({ phase: 'idle', failStreak: 3, lastAt }), true, 100), 'failed');
ok('failed / dropped 原行为与 dropped > failed > stale 优先级');

const words = {
  'sync.lastNever': '还没有同步过', 'sync.lastJustNow': '刚刚', 'sync.lastMinutes': '{n} 分钟前',
  'sync.lastHours': '{n} 小时前', 'sync.lastDays': '{n} 天前',
};
const t = (key, vars = {}) => words[key].replace('{n}', String(vars.n));
const at = elapsed => formatSyncTime(NOW - elapsed, NOW, t, 'zh-CN');
assert.equal(formatSyncTime(null, NOW, t, 'zh-CN'), '还没有同步过');
assert.equal(at(0), '刚刚（2026/11/25 21:03）');
assert.equal(at(59_999), '刚刚（2026/11/25 21:02）');
assert.equal(at(60_000), '1 分钟前（2026/11/25 21:02）');
assert.equal(at(59 * 60_000), '59 分钟前（2026/11/25 20:04）');
assert.equal(at(60 * 60_000), '1 小时前（2026/11/25 20:03）');
assert.equal(at(23 * 60 * 60_000), '23 小时前（2026/11/24 22:03）');
assert.equal(at(DAY), '1 天前（2026/11/24 21:03）');
assert.equal(at(3 * DAY), '3 天前（2026/11/22 21:03）');
const en = { ...words, 'sync.lastMinutes': '{n} minutes ago' };
const tEn = (key, vars = {}) => en[key].replace('{n}', String(vars.n));
const enText = formatSyncTime(NOW - 3 * 60_000, NOW, tEn, 'en-US');
assert.ok(enText.startsWith('3 minutes ago (') && enText.endsWith(')') && !/[（）]/.test(enText), `英文界面不该出现全角括号：${enText}`);
ok('相对时间：刚刚 / 分钟 / 小时 / 天的边界和括号内绝对时间；英文用半角括号');

fs.rmSync(out, { force: true });
console.log(`${n} 组同步提醒测试全部通过`);


