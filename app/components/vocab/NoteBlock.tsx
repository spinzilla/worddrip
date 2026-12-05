import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Columns2, Loader2, NotebookText, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import { aiTasks } from '../../utils/aiTasks';
import { noteStructApi } from '../../utils/vocab/api';
import { statusGroup, wordKey } from '../../utils/vocab/library';
import { notifyVocabChanged } from '../../utils/vocab/manualAdd';
import type { Library } from '../../utils/vocab/library';
import { toTipTarget, USAGE_TIP_KIND } from '../../utils/vocab/noteAi';
import type { UsageTipArgs, UsageTipRecord } from '../../utils/vocab/noteAi';
import { noteAiReady, pendingTipIds, startUsageTips } from '../../utils/vocab/noteAiTask';
import { notifyNoteStructChanged } from '../../utils/vocab/noteChanged';
import type { NoteGroupKind, NoteRegister, NoteRole, NoteSense } from '../../utils/vocab/noteStruct';
import { groupsOf, plainWords, registerOf, roleOf } from '../../utils/vocab/noteView';
import type { GroupInfo, NoteInfo, NoteStruct } from '../../utils/vocab/noteView';
import NoteCompare from './NoteCompare';
import { openWordCheck } from '../../utils/vocab/noteCheckTask';

// 116 词条页的「我的笔记」块：原说法、标签、替换提醒、多义、同组词、原笔记。每一项都能就地改。

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const REGISTERS: NoteRegister[] = ['', '正式', '中性', '口语'];
const ROLES: NoteRole[] = ['升级词', '原说法', ''];
const OTHER_KINDS: NoteGroupKind[] = ['易混', '同形', '词族'];
const inputClass = 'min-w-0 rounded-lg border border-line bg-page px-2.5 py-1.5 text-sm text-ink';

type GroupRow = { word: string; register: NoteRegister; role: NoteRole };

/** 保存的通用状态：忙、出错、成功后广播并收起表单。 */
function useSaver(done: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await action();
      notifyNoteStructChanged();
      done();
    } catch (reason) { setError(`保存失败：${errorText(reason)}`); } finally { setBusy(false); }
  };
  return { busy, error, run };
}

function FormButtons({ busy, error, onSave, onCancel, testId }: { busy: boolean; error: string; onSave: () => void; onCancel: () => void; testId: string }) {
  return (
    <>
      <div className="mt-2 flex gap-2">
        <button type="button" onClick={onSave} disabled={busy} className="note-btn note-btn-primary" data-testid={`${testId}-save`}>{busy ? '正在保存…' : '保存'}</button>
        <button type="button" onClick={onCancel} disabled={busy} className="note-btn">取消</button>
      </div>
      {error && <p role="alert" className="vocab-wrap mt-1.5 text-xs text-danger">{error}</p>}
    </>
  );
}

const EditButton = ({ label, onClick, testId }: { label: string; onClick: () => void; testId: string }) => (
  <button type="button" onClick={onClick} aria-label={label} title={label} className="press inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-lg text-faint hover:bg-shade hover:text-ink" data-testid={testId}><Pencil size={13} /></button>
);

/** 改一个关系组的成员（近义组还能改谁是升级词）；group 为空时新建（本词 + 填的词）。语体默认收起。 */
function GroupForm({ group, kind, word, struct, onClose }: { group: GroupInfo | null; kind: NoteGroupKind; word: string; struct: NoteStruct; onClose: () => void }) {
  const synonym = kind === '近义';
  const [rows, setRows] = useState<GroupRow[]>(() => group
    ? group.members.map(m => ({ word: m.word, register: registerOf(struct, m), role: synonym ? roleOf(struct, group, m) : m.role }))
    : [{ word, register: struct.itemByKey.get(word.trim().toLowerCase())?.register ?? '', role: synonym ? '升级词' : '' }, { word: '', register: '', role: synonym ? '原说法' : '' }]);
  const [showRegister, setShowRegister] = useState(false);
  const saver = useSaver(onClose);
  const change = (index: number, patch: Partial<GroupRow>) => setRows(list => list.map((row, i) => i === index ? { ...row, ...patch } : row));
  const save = () => void saver.run(() => noteStructApi.saveGroup({ id: group?.id ?? '', kind, members: rows.filter(r => r.word.trim()).map(r => ({ word: r.word.trim(), word_key: '', register: r.register, role: r.role })) }));
  return (
    <div className="mt-2 rounded-xl border border-line bg-shade/50 p-2.5" data-testid="note-group-form">
      <p className="mb-2 text-xs text-mute">{kind}组成员{synonym ? '（升级词 = 你想换上去的词，原说法 = 本来会写的词）' : ''}</p>
      <div className="space-y-1.5">
        {rows.map((row, index) => (
          <div key={index} className="flex flex-wrap items-center gap-1.5">
            <input value={row.word} maxLength={200} onChange={e => change(index, { word: e.target.value })} aria-label={`第 ${index + 1} 个词`} className={`${inputClass} flex-1`} data-testid={`note-member-word-${index}`} />
            {synonym && <select value={row.role} onChange={e => change(index, { role: e.target.value as NoteRole })} aria-label={`第 ${index + 1} 个词是升级词还是原说法`} className={`${inputClass} pr-8`} data-testid={`note-member-role-${index}`}>
              {ROLES.map(r => <option key={r} value={r}>{r || '没标'}</option>)}
            </select>}
            {showRegister && <select value={row.register} onChange={e => change(index, { register: e.target.value as NoteRegister })} aria-label={`第 ${index + 1} 个词的语体`} className={`${inputClass} pr-8`} data-testid={`note-member-register-${index}`}>
              {REGISTERS.map(r => <option key={r} value={r}>{r || '语体没标'}</option>)}
            </select>}
            <button type="button" onClick={() => setRows(list => list.filter((_, i) => i !== index))} aria-label={`去掉第 ${index + 1} 个词`} className="press inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-lg text-faint hover:text-danger"><Trash2 size={14} /></button>
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={() => setRows(list => [...list, { word: '', register: '', role: synonym ? '原说法' : '' }])} className="note-btn" data-testid="note-member-add"><Plus size={13} />加一个词</button>
        <button type="button" onClick={() => setShowRegister(value => !value)} aria-expanded={showRegister} className="press min-h-8 rounded-lg px-1 text-xs text-faint hover:text-ink" data-testid="note-member-register-toggle">{showRegister ? '收起语体' : '语体（一般不用填）'}</button>
      </div>
      {rows.filter(r => r.word.trim()).length < 2 && group && <p className="mt-1.5 text-xs text-clay">只剩不到两个词，保存后这一组会删掉。</p>}
      <FormButtons busy={saver.busy} error={saver.error} onSave={save} onCancel={onClose} testId="note-group" />
    </div>
  );
}

function ChipsRow({ item }: { item: NoteInfo }) {
  const [editing, setEditing] = useState(false);
  const [register, setRegister] = useState<NoteRegister>(item.register);
  const [tags, setTags] = useState('');
  const saver = useSaver(() => setEditing(false));
  const open = () => { setRegister(item.register); setTags(item.tags.join('，')); setEditing(true); };
  if (editing) {
    return (
      <div className="mt-2 rounded-xl border border-line bg-shade/50 p-2.5">
        <label className="block text-xs text-mute">标签（用逗号或空格隔开）
          <input value={tags} onChange={e => setTags(e.target.value)} className={`${inputClass} mt-1 w-full`} data-testid="note-tags-input" />
        </label>
        <details className="mt-2 text-xs text-faint">
          <summary className="cursor-pointer py-1">语体（一般不用填）</summary>
          <select value={register} onChange={e => setRegister(e.target.value as NoteRegister)} aria-label="语体" className={`${inputClass} mt-1`} data-testid="note-register-input">
            {REGISTERS.map(r => <option key={r} value={r}>{r || '没标'}</option>)}
          </select>
        </details>
        <FormButtons busy={saver.busy} error={saver.error} testId="note-chips" onCancel={() => setEditing(false)}
          onSave={() => void saver.run(() => noteStructApi.updateItem({ id: item.id, register, tags: tags.split(/[,，、\s]+/).filter(Boolean) }))} />
      </div>
    );
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {item.tags.map(tag => <span key={tag} className="vocab-chip border-accent/30 bg-accent-soft text-accent" data-testid="note-tag">#{tag}</span>)}
      {item.tags.length === 0 && <span className="text-xs text-faint">没有标签</span>}
      <EditButton label="改标签" onClick={open} testId="note-chips-edit" />
    </div>
  );
}

function UsageTip({ item, struct }: { item: NoteInfo; struct: NoteStruct }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [startError, setStartError] = useState('');
  const saver = useSaver(() => setEditing(false));
  const tasks = useSyncExternalStore(aiTasks.subscribe, aiTasks.getTasks);
  const live = pendingTipIds(tasks).has(item.id);
  const last = tasks.find(t => t.resultKind === USAGE_TIP_KIND && (t.resultArgs as UsageTipArgs).items.some(i => i.id === item.id));
  const record = last?.result as UsageTipRecord | undefined;
  const problem = last && !item.usageTip ? (last.status === 'failed' ? last.error : record?.error || record?.saveError) : '';
  const open = () => { setText(item.usageTip); setEditing(true); };
  const generate = () => {
    const outcome = startUsageTips([toTipTarget(struct, item)]);
    setStartError(outcome.ok === false ? outcome.reason : '');
  };
  if (editing) {
    return (
      <div className="note-tip mt-2.5">
        <label className="block text-xs font-semibold text-clay">替换提醒
          <textarea value={text} onChange={e => setText(e.target.value)} rows={2} maxLength={500} className="vocab-note-input mt-1 font-normal" data-testid="note-tip-input" />
        </label>
        <FormButtons busy={saver.busy} error={saver.error} testId="note-tip" onCancel={() => setEditing(false)}
          onSave={() => void saver.run(() => noteStructApi.updateItem({ id: item.id, usageTip: text }))} />
      </div>
    );
  }
  if (item.usageTip) {
    return (
      <div className="note-tip mt-2.5 flex items-start gap-1" data-testid="note-usage-tip">
        <p className="vocab-wrap min-w-0 flex-1 text-sm leading-relaxed text-ink"><span className="font-semibold text-clay">替换提醒：</span><span data-testid="note-usage-tip-text">{item.usageTip}</span></p>
        <EditButton label="改替换提醒" onClick={open} testId="note-tip-edit" />
      </div>
    );
  }
  return (
    <div className="mt-2.5">
      <div className="flex flex-wrap items-center gap-2">
        {noteAiReady() && (
          <button type="button" onClick={generate} disabled={live} className="note-btn" data-testid="note-tip-generate">
            {live ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}{live ? '正在生成…' : '生成替换提醒'}
          </button>
        )}
        <button type="button" onClick={open} className="note-btn" data-testid="note-tip-edit"><Pencil size={13} />自己写替换提醒</button>
      </div>
      {(startError || problem) && <p role="alert" className="vocab-wrap mt-1.5 text-xs text-danger">{startError || problem}</p>}
    </div>
  );
}

function Senses({ item }: { item: NoteInfo }) {
  const [editing, setEditing] = useState(false);
  const [gloss, setGloss] = useState('');
  const [rows, setRows] = useState<NoteSense[]>([]);
  const saver = useSaver(() => setEditing(false));
  const open = () => { setGloss(item.glossZh); setRows(item.senses.map(s => ({ ...s }))); setEditing(true); };
  const change = (index: number, patch: Partial<NoteSense>) => setRows(list => list.map((row, i) => i === index ? { ...row, ...patch } : row));
  if (editing) {
    return (
      <div className="mt-2.5 rounded-xl border border-line bg-shade/50 p-2.5">
        <label className="block text-xs text-mute">笔记里的中文
          <input value={gloss} maxLength={300} onChange={e => setGloss(e.target.value)} className={`${inputClass} mt-1 w-full`} data-testid="note-gloss-input" />
        </label>
        {rows.map((row, index) => (
          <div key={index} className="mt-2 space-y-1.5 border-t border-line pt-2">
            <div className="flex items-center justify-between text-xs text-mute">意思 {index + 1}
              <button type="button" onClick={() => setRows(list => list.filter((_, i) => i !== index))} aria-label={`去掉意思 ${index + 1}`} className="press inline-flex min-h-8 min-w-8 items-center justify-center rounded-lg text-faint hover:text-danger"><Trash2 size={14} /></button>
            </div>
            <input value={row.gloss_zh} placeholder="中文" onChange={e => change(index, { gloss_zh: e.target.value })} className={`${inputClass} w-full`} />
            <input value={row.gloss_en} placeholder="英文解释" onChange={e => change(index, { gloss_en: e.target.value })} className={`${inputClass} w-full`} />
            <input value={row.example} placeholder="例句" onChange={e => change(index, { example: e.target.value })} className={`${inputClass} w-full`} />
          </div>
        ))}
        <button type="button" onClick={() => setRows(list => [...list, { gloss_zh: '', gloss_en: '', example: '' }])} className="note-btn mt-2"><Plus size={13} />加一个意思</button>
        <FormButtons busy={saver.busy} error={saver.error} testId="note-senses" onCancel={() => setEditing(false)}
          onSave={() => void saver.run(() => noteStructApi.updateItem({ id: item.id, glossZh: gloss, senses: JSON.stringify(rows.filter(r => r.gloss_zh.trim() || r.gloss_en.trim() || r.example.trim())) }))} />
      </div>
    );
  }
  if (item.senses.length === 0) {
    return (
      <div className="mt-1.5 flex items-start gap-1 text-sm">
        <p className="vocab-wrap min-w-0 flex-1 py-1 text-ink">{item.glossZh ? <><span className="text-mute">笔记里的中文：</span>{item.glossZh}</> : <span className="text-faint">笔记里没写中文</span>}</p>
        <EditButton label="改中文和多义" onClick={open} testId="note-senses-edit" />
      </div>
    );
  }
  return (
    <div className="mt-2 flex items-start gap-1">
      <ol className="min-w-0 flex-1 space-y-1" data-testid="note-senses">
        {item.senses.map((sense, index) => (
          <li key={index} className="vocab-wrap text-sm text-ink">
            <span className="mr-1.5 font-semibold text-accent">{index + 1}.</span>{[sense.gloss_zh, sense.gloss_en].filter(Boolean).join(' · ')}
            {sense.example && <p className="vocab-wrap ml-5 font-serif text-mute">{sense.example}</p>}
          </li>
        ))}
      </ol>
      <EditButton label="改中文和多义" onClick={open} testId="note-senses-edit" />
    </div>
  );
}

/** 原笔记：默认收起；点开读本机原图，只显示 bbox 框出的那一块，也可以看整页。 */
export function SourcePage({ item }: { item: NoteInfo }) {
  const [open, setOpen] = useState(false);
  const [src, setSrc] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [whole, setWhole] = useState(false);
  useEffect(() => {
    if (!open || src || missing) return undefined;
    if (!item.sourcePage) { setMissing(true); return undefined; }
    let alive = true;
    noteStructApi.pageLoad(item.sourcePage)
      .then(url => { if (!alive) return; if (url) setSrc(url); else setMissing(true); })
      .catch(() => { if (alive) setMissing(true); });
    return () => { alive = false; };
  }, [open, item.sourcePage]);
  const box = item.bbox;
  // 四周多留一点，免得框得太紧切掉字。
  const pad = 0.015;
  const x = box ? Math.max(0, box[0] - pad) : 0;
  const y = box ? Math.max(0, box[1] - pad) : 0;
  const w = box ? Math.min(1 - x, box[2] + pad * 2) : 1;
  const h = box ? Math.min(1 - y, box[3] + pad * 2) : 1;
  const cropped = !!box && !whole;
  return (
    <details className="mt-3 border-t border-line pt-2 text-sm" onToggle={event => setOpen(event.currentTarget.open)} data-testid="note-source">
      <summary className="vocab-wrap cursor-pointer py-1 text-mute hover:text-ink">看原笔记 {item.sourceLabel}</summary>
      {open && (missing
        ? <p className="mt-2 rounded-lg border border-line p-3 text-mute" data-testid="note-source-missing">原笔记在录入它的那台设备上。</p>
        : !src
          ? <p className="mt-2 text-xs text-mute">正在读取原图…</p>
          : <>
            <div className="relative mt-2 w-full overflow-hidden rounded-lg border border-line bg-shade"
              style={cropped && size ? { aspectRatio: `${w * size.w} / ${h * size.h}` } : undefined}>
              <img src={src} alt="原笔记" data-testid="note-source-img" className="block max-w-none"
                onLoad={e => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                style={cropped ? { width: `${100 / w}%`, transform: `translate(${-x * 100}%, ${-y * 100}%)` } : { width: '100%' }} />
              {!cropped && box && <div className="pointer-events-none absolute rounded border-2 border-clay bg-clay/10" style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`, width: `${box[2] * 100}%`, height: `${box[3] * 100}%` }} />}
            </div>
            {box && <button type="button" onClick={() => setWhole(value => !value)} className="note-btn mt-2" data-testid="note-source-whole">{whole ? '只看这一条' : '看整页'}</button>}
          </>)}
    </details>
  );
}

export default function NoteBlock({ word, item, struct, library, onOpen }: {
  word: string;
  item: NoteInfo;
  struct: NoteStruct;
  library: Library;
  onOpen: (wordKeyId: string) => void;
}) {
  const [editing, setEditing] = useState('');
  const [compare, setCompare] = useState('');
  const [addingToReview, setAddingToReview] = useState(false);
  const [addReviewError, setAddReviewError] = useState('');
  const [addedToReview, setAddedToReview] = useState(false);
  const [askError, setAskError] = useState('');
  const plain = plainWords(struct, word);
  const synonymGroups = groupsOf(struct, word, '近义');
  const others = OTHER_KINDS.flatMap(kind => groupsOf(struct, word, kind));
  const close = () => setEditing('');
  const status = library.wordByKey.get(wordKey(word))?.latest.status;
  const addToReview = async () => {
    if (addingToReview) return;
    setAddingToReview(true);
    setAddReviewError('');
    try {
      await noteStructApi.addToReview(item.id);
      setAddedToReview(true);
      notifyVocabChanged();
    } catch (reason) {
      setAddReviewError(`加入复习失败：${reason instanceof Error ? reason.message : String(reason)}`);
    } finally { setAddingToReview(false); }
  };
  return (
    <section className="vocab-section note-block" data-testid="note-block">
      <div className="flex items-center justify-between gap-2">
        <h4 className="vocab-section-title"><NotebookText size={15} className="shrink-0" aria-hidden /><span>我的笔记</span></h4>
        <button type="button" onClick={() => { setAskError(''); void openWordCheck(item.id).then(setAskError); }} className="note-btn shrink-0" data-testid="note-ask-ai"><Sparkles size={13} />问 AI</button>
      </div>
      {askError && <p role="alert" className="vocab-wrap mb-1.5 text-xs text-danger">{askError}</p>}
      {item.headwordOnly && <p className="mb-1.5 text-sm text-mute" data-testid="note-headword-only">笔记里只写了词，释义用词典的。</p>}

      {plain.length > 0 && (
        <div className="flex items-start gap-1">
          <p className="vocab-wrap min-w-0 flex-1 py-1 text-sm text-mute">原说法：<span className="font-serif text-lg font-semibold text-ink" data-testid="note-plain">{plain.join(' · ')}</span></p>
          {synonymGroups.length === 1 && <EditButton label="改原说法" onClick={() => setEditing(synonymGroups[0].id)} testId="note-plain-edit" />}
        </div>
      )}
      {synonymGroups.length > 1 && synonymGroups.map(group => (
        <div key={group.id} className="flex items-center gap-1 text-xs text-mute">
          <span className="vocab-wrap min-w-0 flex-1">近义组：{group.members.map(m => m.word).join(' / ')}</span>
          <EditButton label="改这个近义组" onClick={() => setEditing(group.id)} testId="note-plain-edit" />
        </div>
      ))}
      {plain.length === 0 && synonymGroups.length === 1 && (
        <div className="flex items-center gap-1 text-xs text-mute">
          <span className="vocab-wrap min-w-0 flex-1">近义组：{synonymGroups[0].members.map(m => m.word).join(' / ')}</span>
          <EditButton label="改这个近义组" onClick={() => setEditing(synonymGroups[0].id)} testId="note-plain-edit" />
        </div>
      )}
      {synonymGroups.length === 0 && editing !== 'new' && <button type="button" onClick={() => setEditing('new')} className="note-btn" data-testid="note-plain-add"><Plus size={13} />添加原说法</button>}
      {editing === 'new' && <GroupForm group={null} kind="近义" word={word} struct={struct} onClose={close} />}
      {synonymGroups.filter(g => g.id === editing).map(group => <GroupForm key={group.id} group={group} kind="近义" word={word} struct={struct} onClose={close} />)}

      <ChipsRow item={item} />
      {statusGroup(status ?? '') === 'cold' && !addedToReview && (
        <div className="mt-2">
          <button type="button" onClick={() => void addToReview()} disabled={addingToReview} className="note-btn" data-testid="note-add-to-review">
            {addingToReview ? '正在加入…' : '加入复习'}
          </button>
          {addReviewError && <p role="alert" className="vocab-wrap mt-1 text-xs text-danger">{addReviewError}</p>}
        </div>
      )}
      {addedToReview && <p className="mt-2 text-xs text-success" data-testid="note-added-to-review">已加入待考察，可在「新词首考」里复习。</p>}
      <UsageTip item={item} struct={struct} />
      <Senses item={item} />

      {others.map(group => {
        const key = wordKey(word);
        return (
          <div key={group.id} className="mt-2" data-testid="note-related" data-kind={group.kind}>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-mute">{group.kind}</span>
              {group.members.filter(m => wordKey(m.word) !== key).map(member => {
                const target = library.wordByKey.get(wordKey(member.word));
                return target
                  ? <button key={member.key} type="button" onClick={() => onOpen(target.key)} className="press vocab-pill vocab-wrap hover:border-ink/40" data-testid="note-related-word">{member.word}</button>
                  : <span key={member.key} className="vocab-pill vocab-wrap text-mute" title="这个词没有单独的词条">{member.word}</span>;
              })}
              {group.kind === '易混' && <button type="button" onClick={() => setCompare(group.id)} className="note-btn" data-testid="note-compare-open"><Columns2 size={13} />并排对比</button>}
              <EditButton label={`改${group.kind}组`} onClick={() => setEditing(group.id)} testId="note-related-edit" />
            </div>
            {editing === group.id && <GroupForm group={group} kind={group.kind} word={word} struct={struct} onClose={close} />}
          </div>
        );
      })}

      <SourcePage item={item} />
      {compare && <NoteCompare groupId={compare} struct={struct} library={library} onClose={() => setCompare('')} onOpen={onOpen} />}
    </section>
  );
}
