// 116：笔记条目 / 关系组改了之后广播一下，开着的词库页和详情页重新读。
const listeners = new Set<() => void>();

export const onNoteStructChanged = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};

export const notifyNoteStructChanged = (): void => { listeners.forEach(fn => fn()); };
