// 117「笔记」首页的列表和筛选（纯函数）：标签从笔记条目里统计，类型分近义组 / 易混组 / 课件表格 / 只有词头。

import type { NoteGroupKind } from './noteStruct';
import { chineseOf, plainWords, roleOf } from './noteView';
import type { GroupInfo, NoteInfo, NoteStruct } from './noteView';

export type HomeType = 'synonym' | 'confusable' | 'table' | 'headword';

export const HOME_TYPES: { key: HomeType; label: string }[] = [
  { key: 'synonym', label: '近义组' },
  { key: 'confusable', label: '易混组' },
  { key: 'table', label: '课件表格' },
  { key: 'headword', label: '只有词头' },
];

export type HomeRow =
  | { kind: 'item'; id: string; item: NoteInfo; chinese: string; plain: string[] }
  | { kind: 'table'; id: string; item: NoteInfo }
  | { kind: 'group'; id: string; group: GroupInfo; chinese: string; open: string };

/** 最近录入的在前：批次新的在前，同一批里保持笔记页上的先后。 */
export function newestFirst(items: NoteInfo[]): NoteInfo[] {
  const batchStart = new Map<string, number>();
  for (const item of items) batchStart.set(item.batchId, Math.min(item.seq, batchStart.get(item.batchId) ?? item.seq));
  return [...items].sort((a, b) => (batchStart.get(b.batchId)! - batchStart.get(a.batchId)!) || a.seq - b.seq);
}

/** 标签和它的条数（词条和表格都算），条数多的在前，同数按先出现的。 */
export function tagCounts(struct: NoteStruct): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of newestFirst([...struct.items, ...struct.tables])) {
    for (const tag of new Set(item.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count);
}

const GROUP_TYPE: Partial<Record<HomeType, NoteGroupKind>> = { synonym: '近义', confusable: '易混' };

/**
 * 首页列表。tag 为空串 = 全部；type 为 null = 全部条目。标签和类型同时选时取交集
 * （关系组：任一成员的笔记条目带这个标签就算）。
 * chinese：笔记条目没写中文时，从词库里取。
 */
export function homeRows(struct: NoteStruct, tag: string, type: HomeType | null, chinese: (word: string) => string = () => ''): HomeRow[] {
  const tagged = (item: NoteInfo | undefined) => !tag || !!item?.tags.includes(tag);
  const chineseFor = (word: string, item: NoteInfo | undefined) => chineseOf(item) || chinese(word);
  const groupKind = type ? GROUP_TYPE[type] : undefined;
  if (groupKind) {
    // 组按里面最新的笔记条目排，一个条目都没有的组排最后。
    const order = new Map(newestFirst([...struct.items, ...struct.tables]).map((item, index) => [item.id, index]));
    const rank = (group: GroupInfo) => Math.min(Number.MAX_SAFE_INTEGER, ...group.members.map(m => order.get(struct.itemByKey.get(m.key)?.id ?? '') ?? Number.MAX_SAFE_INTEGER));
    return struct.groups
      .filter(group => group.kind === groupKind && (!tag || group.members.some(m => tagged(struct.itemByKey.get(m.key)))))
      .sort((a, b) => rank(a) - rank(b))
      .map(group => {
        // 点开进哪个词：近义组优先有笔记条目的升级词；没有就第一个有笔记条目的词，再没有就第一个词。
        const noted = group.members.filter(m => struct.itemByKey.has(m.key));
        const target = (groupKind === '近义' ? noted.find(m => roleOf(struct, group, m) === '升级词') : undefined) ?? noted[0] ?? group.members[0];
        const parts = group.members.map(m => chineseFor(m.word, struct.itemByKey.get(m.key))).filter(Boolean);
        const text = groupKind === '近义'
          ? chineseFor(target?.word ?? '', struct.itemByKey.get(target?.key ?? ''))
          : group.diffNote || parts.join(' / ');
        return { kind: 'group' as const, id: group.id, group, chinese: text, open: target?.word ?? '' };
      });
  }
  const source = type === 'table' ? struct.tables : type === 'headword' ? struct.items.filter(item => item.headwordOnly) : [...struct.items, ...struct.tables];
  return newestFirst(source.filter(tagged)).map(item => struct.tables.includes(item)
    ? { kind: 'table' as const, id: item.id, item }
    : { kind: 'item' as const, id: item.id, item, chinese: chineseFor(item.word, item), plain: plainWords(struct, item.word) });
}
