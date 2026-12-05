import React from 'react';
import { homeRows, HOME_TYPES, tagCounts } from '../../utils/vocab/noteHome';
import type { HomeRow, HomeType } from '../../utils/vocab/noteHome';
import { wordKey } from '../../utils/vocab/library';
import type { Library } from '../../utils/vocab/library';
import type { NoteInfo } from '../../utils/vocab/noteView';
import { SourcePage } from './NoteBlock';

// 117「笔记」首页：搜索框没输入时显示的两条筛选条和笔记列表；课件表格点开看全文。

export interface HomeFilter { tag: string; type: HomeType | null }

const chip = (on: boolean) => `press inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-3.5 text-sm ${on ? 'border-ink bg-ink text-white' : 'border-line bg-page text-ink hover:border-ink/30'}`;
/** 窄屏一行横向滑动，宽屏自动换行。 */
const strip = 'note-strip flex gap-2 overflow-x-auto md:flex-wrap md:overflow-visible';

export function NotesFilters({ library, filter, onChange }: { library: Library; filter: HomeFilter; onChange: (next: HomeFilter) => void }) {
  const tags = tagCounts(library.struct);
  // 选中的标签已经不存在（改过标签、撤回过）时仍留着这个按钮，好让用户看得见并取消。
  if (filter.tag && !tags.some(item => item.tag === filter.tag)) tags.push({ tag: filter.tag, count: 0 });
  return (
    <div className="mt-3 space-y-2">
      <div className={strip} role="group" aria-label="按标签筛选" data-testid="home-tags">
        <button type="button" aria-pressed={!filter.tag} onClick={() => onChange({ ...filter, tag: '' })} className={chip(!filter.tag)} data-testid="home-tag-all">全部</button>
        {tags.map(({ tag, count }) => (
          <button key={tag} type="button" aria-pressed={filter.tag === tag} onClick={() => onChange({ ...filter, tag: filter.tag === tag ? '' : tag })} className={chip(filter.tag === tag)} data-testid="home-tag" data-tag={tag}>
            #{tag}<span className="text-xs opacity-60">{count}</span>
          </button>
        ))}
      </div>
      <div className={strip} role="group" aria-label="按类型筛选" data-testid="home-types">
        {HOME_TYPES.map(({ key, label }) => (
          <button key={key} type="button" aria-pressed={filter.type === key} onClick={() => onChange({ ...filter, type: filter.type === key ? null : key })} className={chip(filter.type === key)} data-testid={`home-type-${key}`}>{label}</button>
        ))}
      </div>
    </div>
  );
}

export function NotesList({ library, filter, loading, selected, onOpenWord, onOpenTable }: {
  library: Library;
  filter: HomeFilter;
  loading: boolean;
  /** 详情栏正开着的：词的 `w:…` 键或表格条目 ID */
  selected: string;
  onOpenWord: (wordKeyId: string) => void;
  onOpenTable: (id: string) => void;
}) {
  const rows = homeRows(library.struct, filter.tag, filter.type, word => library.wordByKey.get(wordKey(word))?.gloss ?? '');
  if (rows.length === 0) {
    const nothing = library.struct.items.length + library.struct.tables.length + library.struct.groups.length === 0;
    return (
      <p className="rounded-xl bg-shade p-4 text-sm text-mute" data-testid="home-empty">
        {loading ? '正在读取笔记…' : nothing ? '还没有笔记。点右上角「录入笔记」，整理好的知识点会出现在这里。' : '这个筛选下没有条目。'}
      </p>
    );
  }
  return (
    <div className="vocab-list" data-testid="home-list">
      {rows.map(row => <Row key={row.id} row={row} library={library} selected={selected} onOpenWord={onOpenWord} onOpenTable={onOpenTable} />)}
    </div>
  );
}

function Row({ row, library, selected, onOpenWord, onOpenTable }: { row: HomeRow; library: Library; selected: string; onOpenWord: (id: string) => void; onOpenTable: (id: string) => void }) {
  if (row.kind === 'table') {
    return (
      <button type="button" aria-current={selected === row.id} onClick={() => onOpenTable(row.id)} className="vocab-row press" data-testid="home-row" data-kind="table" data-id={row.id}>
        <div className="flex items-start gap-2">
          <span className="vocab-wrap min-w-0 flex-1 text-base font-semibold text-ink">{row.item.word}</span>
          <span className="vocab-chip border-line bg-shade text-mute">课件表格</span>
        </div>
        <div className="vocab-wrap mt-0.5 text-xs text-mute">{row.item.sourceLabel}</div>
      </button>
    );
  }
  const name = row.kind === 'item' ? row.item.word : row.group.members.map(m => m.word).join(' / ');
  const target = library.wordByKey.get(wordKey(row.kind === 'item' ? row.item.word : row.open));
  return (
    <button type="button" aria-current={!!target && selected === target.key} disabled={!target} onClick={() => target && onOpenWord(target.key)} className="vocab-row press" data-testid="home-row" data-kind={row.kind === 'item' ? 'item' : row.group.kind} data-id={row.id} data-word={name}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="vocab-wrap text-base font-semibold text-ink">{name}</span>
        {row.chinese && <span className="vocab-wrap min-w-0 text-sm text-ink/80">{row.chinese}</span>}
      </div>
      {row.kind === 'item' && row.plain.length > 0 && <div className="vocab-wrap mt-0.5 text-sm text-mute">原说法：<span className="font-serif text-ink">{row.plain.join(' · ')}</span></div>}
      {!target && <div className="mt-0.5 text-xs text-faint">没有单独的词条</div>}
    </button>
  );
}

/** 课件表格没有词条页：这里按录入时的行显示全部文字，可看原笔记。 */
export function TableDetail({ item }: { item: NoteInfo }) {
  return (
    <article data-testid="home-table-detail">
      <h3 className="vocab-wrap text-lg font-semibold text-ink">{item.word}</h3>
      {item.tags.length > 0 && <p className="mt-1 flex flex-wrap gap-1.5">{item.tags.map(tag => <span key={tag} className="vocab-pill">#{tag}</span>)}</p>}
      <p className="vocab-wrap mt-3 whitespace-pre-wrap text-sm leading-relaxed text-ink">{item.example || item.glossZh || '这张表格没有识别出文字。'}</p>
      <SourcePage key={item.id} item={item} />
    </article>
  );
}
