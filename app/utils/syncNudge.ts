import type { SyncState } from './sync';

export const SYNC_NUDGE_DISMISS_KEY = 'es_sync_nudge_dismiss_until';
export const SYNC_NUDGE_DISMISS_MS = 14 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type SyncNudge =
  | { kind: 'none' }
  | { kind: 'failed' | 'dropped' }
  | { kind: 'not-enabled'; count: number }
  | { kind: 'stale'; days: number };

/** 词库页同一时刻只显示一条提醒；没有同步开启时间，所以从未成功同步时不猜开启多久。 */
export function chooseSyncNudge(
  state: Pick<SyncState, 'phase' | 'notice' | 'lastAt' | 'failStreak'>,
  available: boolean,
  wordCount: number,
  now: number,
  dismissUntil = 0,
): SyncNudge {
  if (state.phase === 'off' && state.notice) return { kind: 'dropped' };
  if (state.phase !== 'off' && state.failStreak >= 3) return { kind: 'failed' };
  if (state.phase === 'idle' && state.lastAt !== null && state.lastAt < now - 3 * DAY_MS) {
    return { kind: 'stale', days: Math.floor((now - state.lastAt) / DAY_MS) };
  }
  if (state.phase === 'off' && !state.notice && available && wordCount >= 20 && now >= dismissUntil) {
    return { kind: 'not-enabled', count: wordCount };
  }
  return { kind: 'none' };
}

export type SyncTimeKey = 'sync.lastNever' | 'sync.lastJustNow' | 'sync.lastMinutes' | 'sync.lastHours' | 'sync.lastDays';
type Translate = (key: SyncTimeKey, vars?: Record<string, string | number>) => string;

/** 相对时间和绝对时间都在这里组合，单测可以固定时钟和时区。 */
export function formatSyncTime(lastAt: number | null, now: number, t: Translate, locale: string): string {
  if (lastAt === null) return t('sync.lastNever');
  const elapsed = Math.max(0, now - lastAt);
  let key: SyncTimeKey = 'sync.lastJustNow';
  let n = 0;
  if (elapsed >= DAY_MS) { key = 'sync.lastDays'; n = Math.floor(elapsed / DAY_MS); }
  else if (elapsed >= 60 * 60 * 1000) { key = 'sync.lastHours'; n = Math.floor(elapsed / (60 * 60 * 1000)); }
  else if (elapsed >= 60 * 1000) { key = 'sync.lastMinutes'; n = Math.floor(elapsed / (60 * 1000)); }
  const absolute = new Date(lastAt).toLocaleString(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
  return locale.startsWith('zh') ? `${t(key, { n })}（${absolute}）` : `${t(key, { n })} (${absolute})`;
}
