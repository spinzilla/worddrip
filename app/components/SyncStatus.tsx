import React, { useState, useSyncExternalStore } from 'react';
import { getSyncState, subscribeSync, syncAvailable } from '../utils/sync';
import { chooseSyncNudge, SYNC_NUDGE_DISMISS_KEY, SYNC_NUDGE_DISMISS_MS } from '../utils/syncNudge';
import { useT } from '../utils/i18n';

const GOTO = 'es-goto-sync-settings';
let pendingTab = false;
/** 设置页打开时问一声：是不是从同步提示点进来的。 */
export const consumeSyncTabRequest = (): boolean => { const v = pendingTab; pendingTab = false; return v; };
let pendingJoin = false;
/** 083：新装引导里点「输入同步加入码」→ 进同步设置并直接展开「加入」输入框。 */
export const requestSyncJoin = () => { pendingTab = true; pendingJoin = true; window.dispatchEvent(new Event(GOTO)); };
export const peekSyncJoinRequest = (): boolean => pendingJoin;
export const clearSyncJoinRequest = () => { pendingJoin = false; };
export const onGotoSyncSettings = (fn: () => void): (() => void) => { window.addEventListener(GOTO, fn); return () => window.removeEventListener(GOTO, fn); };

/** 导航「设置」旁的小圆点：同步中（呼吸）/ 正常（绿）/ 失败（红）；没开同步不显示。 */
export function SyncDot({ onDark }: { onDark?: boolean }) {
  const s = useSyncExternalStore(subscribeSync, getSyncState);
  if (s.phase === 'off') return null;
  const kind = s.phase === 'running' ? 'running' : s.error ? 'failed' : 'ok';
  const color = kind === 'running' ? 'bg-mute animate-pulse' : kind === 'failed' ? 'bg-danger' : 'bg-accent';
  const title = kind === 'running' ? '同步中' : kind === 'failed' ? `同步失败：${s.error}` : '同步正常';
  return <span role="img" aria-label={title} title={title} data-testid="sync-dot" data-state={kind} className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${onDark ? 'ring-1 ring-white/70 ' : ''}${color}`} />;
}

/** 词库页顶部：同步失败优先，其次才是久未同步 / 没开同步。 */
export function SyncNudge({ wordCount }: { wordCount: number }) {
  const s = useSyncExternalStore(subscribeSync, getSyncState);
  const t = useT();
  const [dismissUntil, setDismissUntil] = useState(() => {
    try { return Number(localStorage.getItem(SYNC_NUDGE_DISMISS_KEY)) || 0; } catch { return 0; }
  });
  const nudge = chooseSyncNudge(s, syncAvailable(), wordCount, Date.now(), dismissUntil);
  const goSettings = () => { pendingTab = true; window.dispatchEvent(new Event(GOTO)); };
  const dismiss = () => {
    const until = Date.now() + SYNC_NUDGE_DISMISS_MS;
    try { localStorage.setItem(SYNC_NUDGE_DISMISS_KEY, String(until)); } catch { /* 存储不可用时本次仍然隐藏 */ }
    setDismissUntil(until);
  };
  if (nudge.kind === 'none') return null;
  if (nudge.kind === 'not-enabled') {
    return (
      <div data-testid="sync-nudge" data-kind={nudge.kind} className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-shade px-3 py-2 text-xs text-mute">
        <p className="min-w-48 flex-1">{t('sync.nudgeNotEnabled', { n: nudge.count })}</p>
        <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
          <button type="button" onClick={goSettings} data-testid="sync-nudge-enable" className="press rounded-md bg-page px-2.5 py-1.5 text-ink">{t('sync.nudgeEnable')}</button>
          <button type="button" onClick={dismiss} data-testid="sync-nudge-dismiss" className="press rounded-md px-2.5 py-1.5 hover:text-ink">{t('sync.nudgeDismiss')}</button>
        </div>
      </div>
    );
  }
  return (
    <button type="button" onClick={goSettings} data-testid={nudge.kind === 'stale' ? 'sync-nudge' : 'sync-fail-notice'} data-kind={nudge.kind}
      className="press mb-3 block w-full rounded-lg bg-shade px-3 py-2 text-left text-xs text-mute hover:text-ink">
      {nudge.kind === 'stale' ? t('sync.nudgeStale', { n: nudge.days }) : t(nudge.kind === 'dropped' ? 'sync.nudgeDropped' : 'sync.nudgeFailed')}
    </button>
  );
}
