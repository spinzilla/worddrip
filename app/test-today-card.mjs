/**
 * 101 词库页「今天」卡片的纯逻辑：连续天数、合并三处历史、12 周格子、各行打勾、400 天裁剪、学习日记读写。
 * 运行：node test-today-card.mjs
 * 打包真实模块（和其他 test-*.mjs 一样），所以实现改了这里会失败。
 */
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let store = {};
globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };

const outA = join(tmpdir(), `today-card-${process.pid}.mjs`);
const outB = join(tmpdir(), `study-log-${process.pid}.mjs`);
await build({ entryPoints: ['utils/todayCard.ts'], bundle: true, format: 'esm', outfile: outA, logLevel: 'error' });
await build({ entryPoints: ['utils/studyLog.ts'], bundle: true, format: 'esm', outfile: outB, logLevel: 'error' });
const C = await import(pathToFileURL(outA).href);
const L = await import(pathToFileURL(outB).href);

const c = (o = {}) => ({ words: 0, review: 0, listen: 0, write: 0, ...o });
const log = (...dates) => Object.fromEntries(dates.map(d => [d, c({ review: 1 })]));

// --- 日期加减：跨月跨年 ---
assert.equal(C.addDays('2026-03-01', -1), '2026-02-28');
assert.equal(C.addDays('2024-03-01', -1), '2024-02-29');
assert.equal(C.addDays('2026-01-01', -1), '2025-12-31');
assert.equal(C.addDays('2025-12-31', 1), '2026-01-01');

// --- 连续天数 ---
assert.deepEqual(C.streakOf(log('2026-11-26', '2026-11-25', '2026-11-24'), '2026-11-26'), { days: 3, todayDone: true, atRisk: false }, '今天学过');
assert.deepEqual(C.streakOf(log('2026-11-25', '2026-11-24'), '2026-11-26'), { days: 2, todayDone: false, atRisk: true }, '今天没学昨天学过：算到昨天');
assert.deepEqual(C.streakOf(log('2026-11-26', '2026-11-24'), '2026-11-26'), { days: 1, todayDone: true, atRisk: false }, '断了一天');
assert.deepEqual(C.streakOf(log('2026-11-23'), '2026-11-26'), { days: 0, todayDone: false, atRisk: false }, '昨天也没学：归零');
assert.deepEqual(C.streakOf({}, '2026-11-26'), { days: 0, todayDone: false, atRisk: false }, '从没学过');
assert.equal(C.streakOf(log('2027-01-02', '2027-01-01', '2026-12-31', '2026-12-30'), '2027-01-02').days, 4, '跨年');
assert.equal(C.streakOf(log('2026-03-01', '2026-02-28', '2026-02-27'), '2026-03-01').days, 3, '跨月');
assert.equal(C.streakOf({ '2026-11-26': c() }, '2026-11-26').days, 0, '全 0 不算学过');

// --- 合并：只有 review_log 的日子也算学过；写作批改算学过；取较大值不相加 ---
const merged = C.mergeDays({ '2026-11-25': c({ review: 3, words: 2 }) }, [{ date: '2026-11-24', count: 5 }, { date: '2026-11-25', count: 2 }], { '2026-11-23': 1 });
assert.equal(merged['2026-11-24'].review, 5);
assert.equal(merged['2026-11-25'].review, 3, '日记 3 vs review_log 2：取大，不相加');
assert.equal(merged['2026-11-25'].words, 2);
assert.equal(merged['2026-11-23'].write, 1);
assert.equal(C.streakOf(merged, '2026-11-26').days, 3, '23–25 号靠三处不同来源接上');
assert.deepEqual(C.mergeDays({}, [{ date: 'bad', count: 3 }, { date: '2026-11-01', count: 0 }], { nope: 2 }), {}, '坏数据忽略');

// --- 写作记录 → 日子 ---
const noon = (y, m, d) => new Date(y, m - 1, d, 12).getTime();
assert.deepEqual(C.writingDays([
  { updatedAt: noon(2026, 11, 20), review: { x: 1 }, versions: [{ at: noon(2026, 11, 18) }] },
  { updatedAt: noon(2026, 11, 21), review: null },
]), { '2026-11-20': 1, '2026-11-18': 1 });

// --- 12 周格子 ---
const days = { '2026-11-26': c({ review: 18, listen: 6 }), '2026-11-20': c({ words: 2 }), '2026-11-02': c({ review: 5 }), '2026-11-03': c({ review: 14 }), '2026-09-07': c({ listen: 15 }) };
const grid = C.gridOf(days, '2026-11-26'); // 2026-11-26 是周四
assert.equal(grid.length, 12);
assert.ok(grid.every(col => col.length === 7));
assert.equal(grid[0][0].date, '2026-09-07', '起点 = 11 周前的周一'); // 11-23 周一 − 77 天
assert.equal(grid[11][0].date, '2026-11-23');
assert.equal(grid[11][3].date, '2026-11-26');
assert.equal(grid[11][3].today, true);
assert.equal(grid[11][4].future, true, '周五之后还没到');
assert.equal(grid[11][6].date, '2026-11-29');
assert.equal(grid.flat().filter(x => x.today).length, 1);
const cellOf = d => grid.flat().find(x => x.date === d);
assert.equal(cellOf('2026-11-26').level, 3, '24 次 = 多');
assert.equal(cellOf('2026-11-20').level, 1, '2 次 = 少');
assert.equal(cellOf('2026-11-02').level, 2, '5 次 = 中');
assert.equal(cellOf('2026-11-03').level, 2, '14 次 = 中');
assert.equal(cellOf('2026-09-07').level, 3, '15 次 = 多');
assert.equal(cellOf('2026-11-10').level, 0);
assert.equal(C.levelOf(4), 1);
assert.equal(C.levelOf(0), 0);
assert.equal(C.mondayOf('2026-11-22'), '2026-11-16', '周日归上一个周一');
assert.equal(C.gridOf({}, '2026-11-23')[11][0].today, true, '周一当天在最后一列第一行');

// --- 各行打勾 ---
const base = { mobile: false, dailyOn: true, dailyRemaining: 3, vocabDue: 2, listeningDue: 0, today: c() };
const state = (o = {}) => Object.fromEntries(C.tasksOf({ ...base, ...o }).map(r => [r.id, r.done]));
assert.deepEqual(state(), { words: false, review: false, listen: false, write: false });
assert.equal(state({ vocabDue: 0 }).review, true, '没有到期词：打勾');
assert.equal(state({ vocabDue: 0, listeningDue: 1 }).review, false, '听力还有到期：不打勾');
assert.equal(state({ vocabDue: null }).review, false, '还没读出来：不打勾');
assert.equal(state({ dailyRemaining: 0 }).words, true, '新词处理完');
assert.equal(state({ dailyRemaining: null }).words, false);
assert.equal('words' in state({ dailyOn: false }), false, '没选词表不出现');
assert.equal(state({ today: c({ listen: 1 }) }).listen, true);
assert.equal(state({ today: c({ write: 1 }) }).write, true, '写作批改完成');
assert.deepEqual(Object.keys(state({ mobile: true })), ['words', 'review'], '手机只有两行');
assert.equal(C.allDone(C.tasksOf({ ...base, dailyRemaining: 0, vocabDue: 0, today: c({ listen: 2, write: 1 }) })), true);
assert.equal(C.allDone(C.tasksOf({ ...base, mobile: true, dailyRemaining: 0, vocabDue: 0 })), true);
assert.equal(C.allDone([]), false);

// --- 400 天裁剪（按日期，不是「今天往前」）---
let big = {};
for (let i = 0; i < 450; i++) big = C.bumpLog(big, C.addDays('2025-01-01', i), 'review');
assert.equal(Object.keys(big).length, 400);
assert.equal(Object.keys(big).sort()[0], C.addDays('2025-01-01', 50), '留最新的 400 天');
assert.deepEqual(C.bumpLog({ '2026-11-26': c({ review: 1 }) }, '2026-11-26', 'review', 2)['2026-11-26'], c({ review: 3 }));

// --- cleanLog ---
assert.deepEqual(C.cleanLog({ '2026-11-26': { review: 2, words: -1, listen: 'x' }, '2026-13-01': { review: 1 }, '2026-11-25': {}, '2026-11-24': 5 }), { '2026-11-26': c({ review: 2 }) });
assert.deepEqual(C.cleanLog([1, 2]), {});

// --- 学习日记读写（localStorage）---
const at = (y, m, d, h = 9) => new Date(y, m - 1, d, h).getTime();
L.logStudy('review', 1, at(2026, 11, 26));
L.logStudy('review', 1, at(2026, 11, 26, 23));
L.logStudy('listen', 1, at(2026, 11, 26));
assert.deepEqual(L.readStudyLog(), { '2026-11-26': c({ review: 2, listen: 1 }) }, '按本地日期，同一天累加');
assert.equal(L.STUDY_LOG_KEY, 'es_study_log_v1');
assert.ok(JSON.parse(store[L.STUDY_LOG_KEY]));
store[L.STUDY_LOG_KEY] = '{坏的';
assert.deepEqual(L.readStudyLog(), {}, '坏数据当空');
L.logStudy('words', 1, at(2026, 11, 27));
assert.equal(L.readStudyLog()['2026-11-27'].words, 1, '坏数据后能重新记');
// 存储不可用：不抛错
const keep = globalThis.localStorage;
globalThis.localStorage = { getItem() { throw new Error('off'); }, setItem() { throw new Error('off'); } };
L.logStudy('review');
assert.deepEqual(L.readStudyLog(), {});
globalThis.localStorage = keep;
let fired = 0;
const off = L.onStudyLogChanged(() => { fired += 1; });
L.logStudy('write');
off();
L.logStudy('write');
assert.equal(fired, 1);

console.log('test-today-card: all passed');
