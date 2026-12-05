// 117「笔记」首页的两件小事：搜索词和筛选离开页面后记住；全局快捷键呼出时让搜索框聚焦并全选。

import type { HomeType } from './noteHome';

/** 只存在内存里：关掉应用就清空。 */
export const homeMemory: { query: string; filter: { tag: string; type: HomeType | null } } = { query: '', filter: { tag: '', type: null } };

const EVENT = 'es-home-search-focus';
let pending = false;

/** 页面已经开着时靠事件；还没挂载时靠标记，挂载时读掉。 */
export function requestSearchFocus(): void {
  pending = true;
  window.dispatchEvent(new Event(EVENT));
}
export const consumeSearchFocus = (): boolean => { const value = pending; pending = false; return value; };
export function onSearchFocus(fn: () => void): () => void {
  window.addEventListener(EVENT, fn);
  return () => window.removeEventListener(EVENT, fn);
}
