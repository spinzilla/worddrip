import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, Plus, Save, Trash2, X } from 'lucide-react';
import { noteStructApi } from '../../utils/vocab/api';
import { notifyVocabChanged } from '../../utils/vocab/manualAdd';
import type { NoteHabit } from '../../utils/vocab/noteHabits';

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const button = 'press inline-flex min-h-[40px] items-center justify-center gap-1 rounded-lg px-3 text-sm disabled:opacity-40';

function HabitRow({ habit, refresh }: { habit: NoteHabit; refresh: () => Promise<void> }) {
  const [text, setText] = useState(habit.text);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => setText(habit.text), [habit.text]);
  const run = async (job: () => Promise<unknown>) => {
    setBusy(true); setProblem('');
    try { await job(); await refresh(); notifyVocabChanged(); }
    catch (reason) { setProblem(errorText(reason)); }
    finally { setBusy(false); }
  };
  const clean = text.trim();
  return <li data-testid="habit-row" data-id={habit.id} className="rounded-xl border border-line bg-page p-3">
    <textarea data-testid="habit-text" aria-label="习惯内容" value={text} maxLength={300} rows={3} disabled={busy}
      onChange={event => setText(event.target.value)}
      className="w-full resize-y rounded-lg border border-line bg-paper px-3 py-2 text-sm leading-relaxed text-ink outline-none focus:border-ink/40" />
    <div className="mt-1 flex items-center justify-between gap-2">
      <span className="text-xs text-mute">{Array.from(text).length}/300 字</span>
      <div className="flex gap-2">
        <button type="button" data-testid="habit-delete" disabled={busy} onClick={() => void run(() => noteStructApi.habitDelete(habit.id))}
          className={`${button} border border-line bg-page text-danger`}><Trash2 size={14} />删除</button>
        <button type="button" data-testid="habit-save" disabled={busy || !clean || clean === habit.text} onClick={() => void run(() => noteStructApi.habitSave({ id: habit.id, text: clean }))}
          className={`${button} bg-ink text-white`}><Save size={14} />保存修改</button>
      </div>
    </div>
    {problem && <p role="alert" className="mt-2 text-xs text-danger">{problem}</p>}
  </li>;
}

/** 笔记首页和录笔记面板共用；每个入口自己挂载，避免跨页面藏状态。 */
export default function NoteHabitsDialog({ onClose }: { onClose: () => void }) {
  const [habits, setHabits] = useState<NoteHabit[]>([]);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState('');
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const refresh = async () => {
    try { setHabits(await noteStructApi.habitList()); setProblem(''); }
    catch (reason) { setProblem(errorText(reason)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void refresh(); }, []);
  const add = async () => {
    const clean = text.trim();
    if (!clean || adding) return;
    setAdding(true); setProblem('');
    try { await noteStructApi.habitSave({ text: clean }); setText(''); await refresh(); notifyVocabChanged(); }
    catch (reason) { setProblem(errorText(reason)); }
    finally { setAdding(false); }
  };
  return createPortal(<div role="dialog" aria-modal="true" aria-label="我的记笔记习惯" data-testid="habit-dialog"
    className="fixed inset-0 z-[1100] flex items-center justify-center bg-black/40 p-3 sm:p-6" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="flex max-h-[90vh] w-full max-w-2xl min-w-0 flex-col rounded-2xl bg-paper shadow-xl">
      <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
        <div><h2 className="text-lg font-semibold text-ink">我的记笔记习惯</h2>
          <p className="mt-1 text-xs leading-relaxed text-mute">以后每次识别笔记都会按这些来；和默认规则冲突时，以你的习惯为准。</p></div>
        <button type="button" aria-label="关闭记笔记习惯" data-testid="habit-close" onClick={onClose}
          className="press inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg text-mute"><X size={19} /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
        {loading ? <p className="inline-flex items-center gap-2 text-sm text-mute"><Loader2 size={15} className="animate-spin" />正在读取…</p> : <>
          {!habits.length && <p data-testid="habit-empty" className="mb-3 rounded-xl bg-shade p-3 text-sm leading-relaxed text-mute">在 AI 核对时纠正过、以后会反复用到的理解，可以存到这里。以后识别笔记都会按这些来；你也可以在下面手动加一条。</p>}
          <ul data-testid="habit-list" className="space-y-3">{habits.map(habit => <HabitRow key={habit.id} habit={habit} refresh={refresh} />)}</ul>
        </>}
        {problem && <p role="alert" data-testid="habit-error" className="mt-3 text-sm text-danger">{problem}</p>}
      </div>
      <div className="border-t border-line p-4 sm:p-5">
        <label htmlFor="new-note-habit" className="text-sm font-medium text-ink">手动新增一条</label>
        <textarea id="new-note-habit" data-testid="habit-new-text" value={text} maxLength={300} rows={2} disabled={adding}
          onChange={event => setText(event.target.value)} placeholder="例如：树状图根上的词，记成升级词。"
          className="mt-2 w-full resize-none rounded-lg border border-line bg-page px-3 py-2 text-sm text-ink outline-none focus:border-ink/40" />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-xs text-mute">一条最多 300 字</span>
          <button type="button" data-testid="habit-add" disabled={adding || !text.trim()} onClick={() => void add()} className={`${button} bg-ink text-white`}>
            {adding ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}添加习惯</button>
        </div>
      </div>
    </div>
  </div>, document.body);
}
