// 119：从笔记页、词库页打开「C 部分动笔前看一眼」（页面切换在 App.tsx）。
const EVENT = 'es-open-partc';
export const openPartC = (): void => { window.dispatchEvent(new Event(EVENT)); };
export const onOpenPartC = (listener: () => void): (() => void) => {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
};
