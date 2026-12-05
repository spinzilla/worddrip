import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Loader2, Pencil, Sparkles, X } from 'lucide-react';
import { aiTasks } from '../../utils/aiTasks';
import { noteStructApi } from '../../utils/vocab/api';
import { wordKey } from '../../utils/vocab/library';
import type { Library } from '../../utils/vocab/library';
import { DIFF_NOTE_KIND, diffArgs } from '../../utils/vocab/noteAi';
import type { DiffRecord } from '../../utils/vocab/noteAi';
import { noteAiReady, startDiffNote } from '../../utils/vocab/noteAiTask';
import { notifyNoteStructChanged } from '../../utils/vocab/noteChanged';
import type { GroupInfo, Member, NoteStruct } from '../../utils/vocab/noteView';

// 116 易混对比：一个词一列（手机上下排），下面是这组的区别说明。

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function columnOf(struct: NoteStruct, library: Library, member: Member) {
  const item = struct.itemByKey.get(member.key);
  const entry = library.wordByKey.get(wordKey(member.word));
  const definitions = entry?.definitions ?? [];
  const chinese = item?.glossZh || item?.senses.map(s => s.gloss_zh).filter(Boolean).join('；') || definitions.map(d => d.chinese).filter(Boolean).join('；') || entry?.gloss || '';
  const english = item?.glossEn || item?.senses.map(s => s.gloss_en).filter(Boolean).join('; ') || definitions.map(d => d.english).filter(Boolean)[0] || '';
  const example = item?.example || item?.senses.map(s => s.example).find(Boolean) || definitions.flatMap(d => d.examples).map(e => e.sentence)[0] || '';
  return { entry, chinese, english, example };
}

function DiffNote({ group, struct, library }: { group: GroupInfo; struct: NoteStruct; library: Library }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const tasks = useSyncExternalStore(aiTasks.subscribe, aiTasks.getTasks);
  const task = tasks.find(t => t.source.kind === DIFF_NOTE_KIND && t.source.ref === group.id);
  const record = task?.result as DiffRecord | undefined;
  const live = task?.status === 'running' || task?.status === 'queued';
  const problem = task && !group.diffNote ? (task.status === 'failed' ? task.error : record?.error || record?.saveError) : '';

  const ask = () => {
    setError('');
    const outcome = startDiffNote(diffArgs(struct, group, word => library.wordByKey.get(wordKey(word))?.gloss ?? ''));
    if (outcome.ok === false) setError(outcome.reason);
  };
  const save = async () => {
    setBusy(true); setError('');
    try {
      await noteStructApi.saveDiff({ id: group.id, diffNote: text });
      notifyNoteStructChanged();
      setEditing(false);
    } catch (reason) { setError(`保存失败：${errorText(reason)}`); } finally { setBusy(false); }
  };

  return (
    <div className="note-tip mt-3" data-testid="compare-diff">
      <div className="text-xs font-semibold text-clay">怎么区分</div>
      {editing ? (
        <div className="mt-1.5">
          <textarea value={text} onChange={e => setText(e.target.value)} rows={3} maxLength={1000} className="vocab-note-input" data-testid="compare-diff-input" />
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => void save()} disabled={busy} className="note-btn note-btn-primary" data-testid="compare-diff-save">保存</button>
            <button type="button" onClick={() => setEditing(false)} disabled={busy} className="note-btn">取消</button>
          </div>
        </div>
      ) : (
        <>
          {group.diffNote
            ? <p className="vocab-wrap mt-1 whitespace-pre-line text-sm text-ink" data-testid="compare-diff-text">{group.diffNote}</p>
            : <p className="mt-1 text-sm text-mute">笔记里没写区别。</p>}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {!group.diffNote && noteAiReady() && (
              <button type="button" onClick={ask} disabled={live} className="note-btn note-btn-primary" data-testid="compare-diff-ai">
                {live ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}{live ? 'AI 正在说…' : '让 AI 说说区别'}
              </button>
            )}
            <button type="button" onClick={() => { setText(group.diffNote); setEditing(true); }} className="note-btn" data-testid="compare-diff-edit"><Pencil size={13} />{group.diffNote ? '修改' : '自己写'}</button>
          </div>
        </>
      )}
      {(error || problem) && <p role="alert" className="vocab-wrap mt-2 text-xs text-danger">{error || problem}</p>}
    </div>
  );
}

export default function NoteCompare({ groupId, struct, library, onClose, onOpen }: {
  groupId: string;
  struct: NoteStruct;
  library: Library;
  onClose: () => void;
  onOpen: (wordKeyId: string) => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const group = struct.groups.find(g => g.id === groupId);
  if (!group) return null;
  return createPortal(
    <div role="dialog" aria-label="易混对比" data-testid="note-compare" className="note-compare-overlay fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 p-3" onClick={onClose}>
      <div className="max-h-full w-full max-w-3xl overflow-y-auto rounded-2xl bg-page p-4" onClick={event => event.stopPropagation()}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="vocab-wrap min-w-0 text-base font-semibold text-ink">易混对比：{group.members.map(m => m.word).join(' vs ')}</h3>
          <button type="button" onClick={onClose} aria-label="关闭对比" data-testid="compare-close" className="press inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg text-mute"><X size={18} /></button>
        </div>
        <div className="note-compare-grid mt-2" style={{ '--cols': Math.min(group.members.length, 3) } as React.CSSProperties}>
          {group.members.map(member => {
            const column = columnOf(struct, library, member);
            return (
              <section key={member.key} className="min-w-0 rounded-xl border border-line p-3" data-testid="compare-column">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="vocab-wrap min-w-0 font-serif text-xl font-semibold text-ink">{member.word}</span>
                </div>
                <p className="vocab-wrap mt-2 text-base font-semibold text-ink">{column.chinese || <span className="text-sm font-normal text-faint">（没有中文）</span>}</p>
                <p className="vocab-wrap mt-1 font-serif text-sm leading-relaxed text-mute">{column.english || <span className="text-faint">（没有英文解释）</span>}</p>
                <p className="vocab-wrap vocab-example mt-2 font-serif text-sm leading-relaxed text-ink">{column.example || <span className="text-faint">（没有例句）</span>}</p>
                {column.entry && (
                  <button type="button" onClick={() => { onClose(); onOpen(column.entry!.key); }} className="press mt-2 inline-flex min-h-8 items-center gap-1 rounded-lg px-1 text-sm font-medium text-accent hover:underline">打开词条<ArrowRight size={13} /></button>
                )}
              </section>
            );
          })}
        </div>
        <DiffNote key={group.id} group={group} struct={struct} library={library} />
      </div>
    </div>,
    document.body,
  );
}
