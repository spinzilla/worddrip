import React, { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Columns2 } from 'lucide-react';
import { wordKey } from '../../utils/vocab/library';
import type { Library } from '../../utils/vocab/library';
import type { NoteLookup } from '../../utils/vocab/noteView';
import NoteCompare from './NoteCompare';

// 116「想说 X 时，你记过」：搜索结果最上面的一块。笔记里的升级词正常显示；易混但不同义的标「≠ X」；
// AI 补充的常见近义词放最底下一行、灰色。手机上整块不超过半屏，超出可展开。

export default function NoteLookupCard({ lookup, library, selectedId, onOpen }: {
  lookup: NoteLookup;
  library: Library;
  selectedId: string;
  onOpen: (wordKeyId: string) => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const [compare, setCompare] = useState('');
  useLayoutEffect(() => { setExpanded(false); }, [lookup.query]);
  useLayoutEffect(() => {
    const element = body.current;
    if (!element || expanded) return undefined;
    const measure = () => setOverflow(element.scrollHeight > element.clientHeight + 2);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  });
  const target = (word: string) => library.wordByKey.get(wordKey(word));
  return (
    <section className="note-lookup" data-testid="note-lookup" aria-label={`想说 ${lookup.query} 时，你记过`}>
      <h3 className="vocab-wrap text-sm font-bold text-accent">想说「{lookup.query}」时，你记过</h3>
      <div ref={body} className="note-lookup-body mt-2" data-expanded={expanded}>
        {lookup.upgrades.map(word => {
          const entry = target(word.word);
          return (
            <button key={word.key} type="button" disabled={!entry} aria-current={!!entry && entry.key === selectedId} onClick={() => entry && onOpen(entry.key)}
              className="vocab-row press" data-testid="lookup-formal" data-word={word.word}>
              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="vocab-wrap font-serif text-lg font-semibold text-ink">{word.word}</span>
                <span className="vocab-chip border-ink/20 bg-shade text-ink">升级词</span>
                <span className="vocab-wrap min-w-0 text-sm text-ink/80">{word.chinese}</span>
              </span>
            </button>
          );
        })}
        {lookup.confusable.map(word => {
          const entry = target(word.word);
          return (
            <div key={word.key} className="note-lookup-confused" data-testid="lookup-confusable" data-word={word.word}>
              <button type="button" disabled={!entry} onClick={() => entry && onOpen(entry.key)} className="press min-h-9 min-w-0 flex-1 text-left">
                <span className="vocab-wrap font-serif text-base font-semibold text-ink">{word.word}</span>
                <span className="vocab-wrap ml-2 inline-block max-w-full text-sm text-clay">≠ {lookup.query}{word.chinese ? `，是${word.chinese}` : ''}</span>
              </button>
              <button type="button" onClick={() => setCompare(word.groupId)} className="note-btn shrink-0" data-testid="lookup-compare"><Columns2 size={13} />对比</button>
            </div>
          );
        })}
      </div>
      {(overflow || expanded) && (
        <button type="button" onClick={() => setExpanded(value => !value)} className="note-btn mt-1.5" data-testid="lookup-expand">
          {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}{expanded ? '收起' : '展开全部'}
        </button>
      )}
      {lookup.extras.length > 0 && (
        <p className="vocab-wrap mt-2 border-t border-line pt-1.5 text-xs text-faint" data-testid="lookup-extras">补充（不是你的笔记）：{lookup.extras.join(', ')}</p>
      )}
      {compare && <NoteCompare groupId={compare} struct={library.struct} library={library} onClose={() => setCompare('')} onOpen={onOpen} />}
    </section>
  );
}
