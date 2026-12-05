// 117 全局呼出快捷键（只有 Windows 桌面）：注册交给 Rust（summon.rs），这里记设置和注册结果。

import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { SUMMON_KEY, summonFromStored, summonToStored } from './summonKeys';

export type SummonError = '' | 'occupied' | 'unsupported';
const EVENT = 'worddrip-summon';

const read = (): string => {
  try { return summonFromStored(localStorage.getItem(SUMMON_KEY)); } catch { return summonFromStored(null); }
};

interface State { combo: string; error: SummonError }
let state: State | null = null;
const listeners = new Set<() => void>();
const current = (): State => state ??= { combo: read(), error: '' };
const publish = (next: State) => { state = next; listeners.forEach(fn => fn()); };
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const useSummon = (): State => useSyncExternalStore(subscribe, current);

const register = (combo: string): Promise<SummonError> =>
  invoke('summon_set', { accelerator: combo || null }).then(() => '' as const, reason => String(reason).startsWith('unsupported') ? 'unsupported' as const : 'occupied' as const);

/** 换组合 / 关掉（空串）。注册失败时不保存，原来的组合继续有效。 */
export async function applySummon(combo: string): Promise<boolean> {
  const error = await register(combo);
  if (error) {
    await register(current().combo);
    publish({ ...current(), error });
    return false;
  }
  try { localStorage.setItem(SUMMON_KEY, summonToStored(combo)); } catch { /* 存不了就只在本次生效 */ }
  publish({ combo, error: '' });
  return true;
}

/** 设置页录新组合时先摘掉旧的，否则按到旧组合会直接跳走；录完或取消再装回来。 */
export const pauseSummon = (): Promise<unknown> => register('');
export async function resumeSummon(): Promise<void> {
  const error = await register(current().combo);
  if (error) publish({ ...current(), error });
}

/** 应用启动时调一次：注册保存的组合，并监听按键。wasFront：按下时窗口本来就在最前面。 */
export function startSummon(onPressed: (wasFront: boolean) => void): () => void {
  let off: (() => void) | undefined;
  let stopped = false;
  listen<boolean>(EVENT, event => onPressed(event.payload)).then(fn => { if (stopped) fn(); else off = fn; }).catch(console.error);
  register(current().combo).then(error => publish({ ...current(), error })).catch(console.error);
  return () => { stopped = true; off?.(); };
}

/** 把窗口送回后台（最小化）。 */
export const hideWindow = (): void => { invoke('summon_hide').catch(console.error); };
