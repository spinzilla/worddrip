/**
 * 「今天」卡片跳到别的页面（101）：卡片发事件，App 收到后切页。写法参考 SyncStatus 的 GOTO。
 * - video：回到视频页；resume：接着练某个视频（按 id 找记录）；writing：去写作练习。
 */
export type TodayGoto = { kind: 'video' } | { kind: 'resume'; videoId: string } | { kind: 'writing' };

const EVENT = 'es-today-goto';
export const requestTodayGoto = (goto: TodayGoto): void => { window.dispatchEvent(new CustomEvent<TodayGoto>(EVENT, { detail: goto })); };
export const onTodayGoto = (fn: (goto: TodayGoto) => void): (() => void) => {
  const handler = (event: Event) => fn((event as CustomEvent<TodayGoto>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
};

/**
 * 今日新词卡把「还剩几个」告诉「今天」卡片；「今天」卡片点按钮时让今日新词卡展开并滚到可见处。
 * remaining：null = 还没读出来；total 为 0（词表里没新词可送）也算处理完，由调用方判断。
 */
export interface DailyStatus { remaining: number | null; total: number }
const STATUS = 'es-daily-status';
const OPEN = 'es-daily-open';
let lastStatus: DailyStatus = { remaining: null, total: 0 };
export const getDailyStatus = (): DailyStatus => lastStatus;
export const publishDailyStatus = (status: DailyStatus): void => {
  if (status.remaining === lastStatus.remaining && status.total === lastStatus.total) return;
  lastStatus = status;
  window.dispatchEvent(new Event(STATUS));
};
export const onDailyStatus = (fn: () => void): (() => void) => { window.addEventListener(STATUS, fn); return () => window.removeEventListener(STATUS, fn); };
export const requestDailyOpen = (): void => { window.dispatchEvent(new Event(OPEN)); };
export const onDailyOpen = (fn: () => void): (() => void) => { window.addEventListener(OPEN, fn); return () => window.removeEventListener(OPEN, fn); };
