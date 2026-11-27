/**
 * 词库页「今天」卡片的纯逻辑（101）：连续天数、12 周格子、各行打勾判断、合并三处历史。
 * 不碰 localStorage / 后端，方便单测（test-today-card.mjs）。日期一律是本机自然日 `YYYY-MM-DD`。
 */

export type StudyKind = 'words' | 'review' | 'listen' | 'write';
export const STUDY_KINDS: readonly StudyKind[] = ['words', 'review', 'listen', 'write'];
export type DayCounts = Record<StudyKind, number>;
export type StudyLog = Record<string, DayCounts>;

export const KEEP_DAYS = 400;
export const GRID_WEEKS = 12;

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** 本机日期 YYYY-MM-DD（不经过 UTC）。 */
export const dayKey = (date: Date): string => `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

const parse = (text: string): Date | null => {
  const m = ISO.exec(text);
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return dayKey(date) === text ? date : null; // 2026-02-30 这类不算
};

/** 日期加减天数（跨月跨年都按日历走；中午 12 点计算，避开夏令时边界）。 */
export function addDays(text: string, n: number): string {
  const date = parse(text);
  if (!date) return text;
  date.setDate(date.getDate() + n);
  return dayKey(date);
}

export const emptyCounts = (): DayCounts => ({ words: 0, review: 0, listen: 0, write: 0 });
export const totalOf = (c: DayCounts | undefined): number => (c ? c.words + c.review + c.listen + c.write : 0);

/** 读出来的学习日记可能被改坏：只留合法日期和非负整数。 */
export function cleanLog(raw: unknown): StudyLog {
  const out: StudyLog = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [date, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!parse(date) || !value || typeof value !== 'object') continue;
    const counts = emptyCounts();
    for (const kind of STUDY_KINDS) {
      const n = Number((value as Record<string, unknown>)[kind]);
      counts[kind] = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    }
    if (totalOf(counts) > 0) out[date] = counts;
  }
  return out;
}

/** 只留日期最新的 keep 天（按日期排序，不是「今天往前 400 天」：时钟调回去不会清空历史）。 */
export function trimLog(log: StudyLog, keep = KEEP_DAYS): StudyLog {
  const dates = Object.keys(log).sort().slice(-keep);
  return Object.fromEntries(dates.map(date => [date, log[date]]));
}

/** 记一笔（返回新对象，不改入参）。 */
export function bumpLog(log: StudyLog, date: string, kind: StudyKind, n = 1, keep = KEEP_DAYS): StudyLog {
  const counts = { ...emptyCounts(), ...(log[date] ?? {}) };
  counts[kind] += n;
  return trimLog({ ...log, [date]: counts }, keep);
}

export interface WritingDaySource { updatedAt: number; review: unknown | null; versions?: { at: number }[] }

/** 写作记录里「批改完成」的日子 → 每天几道（有批改结果的记录按最后更新那天算，改写前的旧版本按各自的时间算）。 */
export function writingDays(items: readonly WritingDaySource[]): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (at: number) => {
    if (!Number.isFinite(at)) return;
    const key = dayKey(new Date(at));
    out[key] = (out[key] ?? 0) + 1;
  };
  for (const item of items) {
    if (item.review) add(item.updatedAt);
    for (const version of item.versions ?? []) add(version.at);
  }
  return out;
}

export interface ReviewDayRow { date: string; count: number }

/**
 * 合并三处历史：本机学习日记、review_log（会同步，另一台设备上的复习也在里面）、写作记录。
 * 复习数取「日记里的复习数」和「review_log 条数」较大的那个（同一次复习两边都会记，不相加）；写作同理。
 */
export function mergeDays(log: StudyLog, reviewLog: readonly ReviewDayRow[], writing: Record<string, number>): StudyLog {
  const out: StudyLog = {};
  for (const [date, c] of Object.entries(log)) out[date] = { ...emptyCounts(), ...c };
  for (const row of reviewLog) {
    if (!parse(row.date) || !(row.count > 0)) continue;
    const c = out[row.date] ?? emptyCounts();
    c.review = Math.max(c.review, Math.floor(row.count));
    out[row.date] = c;
  }
  for (const [date, n] of Object.entries(writing)) {
    if (!parse(date) || !(n > 0)) continue;
    const c = out[date] ?? emptyCounts();
    c.write = Math.max(c.write, n);
    out[date] = c;
  }
  return out;
}

export interface Streak {
  /** 连续学习天数。 */
  days: number;
  /** 今天是否已学过。 */
  todayDone: boolean;
  /** 今天没学但昨天学过：天数算到昨天，提示「今天学一点就能接上」。 */
  atRisk: boolean;
}

/** 从今天往前数连续学过的天数；今天没学、昨天学过也照样算到昨天。 */
export function streakOf(days: StudyLog, today: string): Streak {
  const done = (date: string) => totalOf(days[date]) > 0;
  const todayDone = done(today);
  let cursor = todayDone ? today : addDays(today, -1);
  let count = 0;
  // 上限 KEEP_DAYS + 一点余量：永远数不死循环（日记最多留 400 天，review_log 另算也只取 400 天）
  while (count < 2000 && done(cursor)) { count += 1; cursor = addDays(cursor, -1); }
  return { days: count, todayDone, atRisk: !todayDone && count > 0 };
}

export type Level = 0 | 1 | 2 | 3;
/** 当天学习次数分四档：0 无；1–4 少；5–14 中；15 以上多。 */
export const levelOf = (total: number): Level => (total <= 0 ? 0 : total < 5 ? 1 : total < 15 ? 2 : 3);

export interface GridCell {
  date: string;
  total: number;
  level: Level;
  counts: DayCounts;
  /** 今天之后的格子（本周还没到的日子）。 */
  future: boolean;
  today: boolean;
}

/** 周一为一周的开头。 */
export function mondayOf(text: string): string {
  const date = parse(text);
  if (!date) return text;
  const dow = (date.getDay() + 6) % 7; // 周一 = 0
  return addDays(text, -dow);
}

/**
 * 最近 12 周的格子：返回 12 列（每列一周，最老的在左）× 7 行（周一到周日）。最后一列是今天所在的这一周。
 */
export function gridOf(days: StudyLog, today: string, weeks = GRID_WEEKS): GridCell[][] {
  const start = addDays(mondayOf(today), -7 * (weeks - 1));
  const columns: GridCell[][] = [];
  for (let w = 0; w < weeks; w++) {
    const column: GridCell[] = [];
    for (let d = 0; d < 7; d++) {
      const date = addDays(start, w * 7 + d);
      const counts = days[date] ?? emptyCounts();
      const total = totalOf(counts);
      column.push({ date, total, level: levelOf(total), counts, future: date > today, today: date === today });
    }
    columns.push(column);
  }
  return columns;
}

export interface TaskInput {
  /** 手机：只有今日新词和复习两行。 */
  mobile: boolean;
  /** 选了词表并开着今日新词卡。 */
  dailyOn: boolean;
  /** 今日新词还剩几个；null = 还没读出来。 */
  dailyRemaining: number | null;
  vocabDue: number | null;
  listeningDue: number;
  today: DayCounts;
}
export type TaskId = 'words' | 'review' | 'listen' | 'write';
export interface TaskRow { id: TaskId; done: boolean }

/** 今天卡片上有哪几行、各自是否打勾；数据没读出来的行先不打勾。 */
export function tasksOf(input: TaskInput): TaskRow[] {
  const rows: TaskRow[] = [];
  if (input.dailyOn) rows.push({ id: 'words', done: input.dailyRemaining === 0 });
  const due = input.vocabDue === null ? null : input.vocabDue + input.listeningDue;
  rows.push({ id: 'review', done: due === 0 });
  if (!input.mobile) {
    rows.push({ id: 'listen', done: input.today.listen > 0 });
    rows.push({ id: 'write', done: input.today.write > 0 });
  }
  return rows;
}

export const allDone = (rows: readonly TaskRow[]): boolean => rows.length > 0 && rows.every(row => row.done);
