import { STUDY_KINDS, bumpLog, cleanLog, dayKey, type StudyKind, type StudyLog } from './todayCard';

/**
 * 学习日记（101）：本机 localStorage，按本地日期记每天各类学习的次数。
 * 键名 `es_study_log_v1`，值 `{ "2026-11-26": { words, review, listen, write } }`，只留最近 400 天；不同步。
 * 记账失败（存储不可用、存满）一律吞掉，不影响原功能。
 */
export const STUDY_LOG_KEY = 'es_study_log_v1';

const listeners = new Set<() => void>();
export const onStudyLogChanged = (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

export function readStudyLog(): StudyLog {
  try {
    const raw = localStorage.getItem(STUDY_LOG_KEY);
    return raw ? cleanLog(JSON.parse(raw)) : {};
  } catch { return {}; }
}

/** 记一笔：words 今日新词处理一个 / review 复习答一题 / listen 精听听写练完一句 / write 写作批改完成一道。 */
export function logStudy(kind: StudyKind, n = 1, now: number = Date.now()): void {
  try {
    if (!STUDY_KINDS.includes(kind) || !(n > 0)) return;
    const next = bumpLog(readStudyLog(), dayKey(new Date(now)), kind, n);
    localStorage.setItem(STUDY_LOG_KEY, JSON.stringify(next));
    listeners.forEach(fn => { try { fn(); } catch { /* 界面刷新失败不影响记账 */ } });
  } catch { /* localStorage 不能用：这天就不记 */ }
}
