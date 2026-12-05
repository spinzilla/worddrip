// 124 和 AI 核对笔记的对话：回复正文 + 改动卡片（确认 / 不要 / 撤销这一条）+「把第 N 页图片发给 AI」。
// 打字用小窗底部的输入框（AiPanel 里，展开的是这种对话时发到这里）。
import React, { useEffect, useRef, useState } from 'react';
import { Check, ImageUp, Loader2, Undo2 } from 'lucide-react';
import type { AiMessage, AiTask } from '../../utils/aiTasks';
import { streamingText, suggestPages, type CheckPage, type NoteChange, type NoteCheckReply } from '../../utils/vocab/noteCheck';
import { checkData, confirmChange, dismissChange, restoreChange, sendNoteCheck, undoChange, type ChangeState } from '../../utils/vocab/noteCheckTask';

const button = 'press inline-flex min-h-[40px] items-center justify-center gap-1 rounded-lg px-3 text-sm disabled:opacity-40';
const primary = `${button} bg-ink text-white`;
const plain = `${button} border border-line bg-page text-ink`;

function ChangeCard({ taskId, id, change, state, busy, run }: {
  taskId: string; id: string; change: NoteChange; state: ChangeState | undefined; busy: boolean; run: (job: () => Promise<string>) => Promise<string>;
}) {
  const [problem, setProblem] = useState('');
  const [habitText, setHabitText] = useState(change.spec.type === 'habit' ? (state?.text ?? change.spec.text) : '');
  const habit = change.spec.type === 'habit';
  const status = state?.status ?? '';
  const act = (job: () => Promise<string>) => { setProblem(''); void run(job).then(setProblem); };
  const confirm = () => {
    const next = habit ? { ...change, spec: { type: 'habit' as const, text: habitText.trim() } } : change;
    act(() => confirmChange(taskId, id, next));
  };
  return (
    <li data-testid="check-change" data-type={change.spec.type} data-status={status || 'pending'}
      className={`min-w-0 rounded-xl border p-2.5 ${status === 'applied' ? 'border-success/40 bg-success-soft' : status === 'dismissed' ? 'border-line bg-shade' : 'border-line bg-paper'}`}>
      <p className="vocab-wrap text-sm font-semibold text-ink">{change.title}</p>
      {habit
        ? status !== 'applied' && status !== 'dismissed'
          ? <textarea data-testid="check-habit-input" aria-label="要记住的记笔记习惯" value={habitText} maxLength={300} rows={2} disabled={busy}
            onChange={event => setHabitText(event.target.value)}
            className="mt-1.5 w-full resize-none rounded-lg border border-line bg-page px-2.5 py-2 text-sm leading-relaxed text-ink outline-none focus:border-ink/40" />
          : <p className="vocab-wrap mt-0.5 text-xs leading-relaxed text-mute">{habitText}</p>
        : change.lines.map((line, i) => <p key={i} className="vocab-wrap mt-0.5 text-xs leading-relaxed text-mute">{line}</p>)}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {status === 'applied' ? <>
          <span className="inline-flex items-center gap-1 text-xs text-success" data-testid="check-change-done"><Check size={13} />{habit ? '已记成习惯' : '已改好'}</span>
          <button type="button" className={`${plain} ml-auto`} disabled={busy} onClick={() => act(() => undoChange(taskId, id))} data-testid="check-undo"><Undo2 size={13} />撤销这一条</button>
        </> : status === 'dismissed' ? <>
          <span className="text-xs text-mute">没有改</span>
          <button type="button" className={`${plain} ml-auto`} onClick={() => restoreChange(taskId, id)} data-testid="check-restore">重新考虑</button>
        </> : <>
          <button type="button" className={primary} disabled={busy || (habit && !habitText.trim())} data-testid="check-confirm" onClick={confirm}>{habit ? '确认记住' : '确认'}</button>
          <button type="button" className={plain} disabled={busy} onClick={() => dismissChange(taskId, id)} data-testid="check-dismiss">不要</button>
          {status === 'undone' && <span className="text-xs text-mute" data-testid="check-undone">已撤销，改回原样了</span>}
        </>}
      </div>
      {problem && <p role="alert" className="vocab-wrap mt-1.5 text-xs text-danger" data-testid="check-problem">{problem}</p>}
    </li>
  );
}

function Reply({ task, index, message, busy, run }: { task: AiTask; index: number; message: AiMessage; busy: boolean; run: (job: () => Promise<string>) => Promise<string> }) {
  const data = checkData(task)!;
  const reply = message.parsed as NoteCheckReply | undefined;
  const text = reply ? reply.text : message.content;
  const changes = reply?.changes ?? [];
  const waiting = changes.map((change, i) => ({ change, id: `${index}:${i}` }))
    .filter(({ change, id }) => change.spec.type !== 'habit' && (!data.states[id] || data.states[id].status === 'undone'));
  const confirmAll = async () => {
    const problems: string[] = [];
    // 按列出的顺序一条条改；某一条失败不挡后面的，原因在那张卡片上点确认可以再看到。
    for (const { change, id } of waiting) { const problem = await confirmChange(task.id, id, change); if (problem) problems.push(`${change.title}：${problem}`); }
    return problems.join('\n');
  };
  const [problem, setProblem] = useState('');
  return (
    <div className="mb-3" data-testid="check-reply">
      {text && <p className="vocab-wrap whitespace-pre-wrap text-sm leading-relaxed text-ink" data-testid="check-reply-text">{text}</p>}
      {changes.length > 0 && <ul className="mt-2 space-y-2">
        {changes.map((change, i) => <ChangeCard key={i} taskId={task.id} id={`${index}:${i}`} change={change} state={data.states[`${index}:${i}`]} busy={busy} run={run} />)}
      </ul>}
      {waiting.length > 1 && <button type="button" className={`${primary} mt-2 w-full`} disabled={busy} data-testid="check-confirm-all"
        onClick={() => { setProblem(''); void run(confirmAll).then(setProblem); }}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}全部确认（{waiting.length} 条）</button>}
      {problem && <p role="alert" className="vocab-wrap mt-1.5 whitespace-pre-line text-xs text-danger">{problem}</p>}
      {!!reply?.dropped && <p className="mt-1.5 text-xs text-clay" data-testid="check-dropped">有 {reply.dropped} 项改动看不懂（缺内容或指的条目不存在），已忽略。</p>}
      {reply?.broken && <p className="mt-1.5 text-xs text-clay" data-testid="check-broken">改动清单的格式不对，没能读出来。可以让 AI「重新列一下改动」。</p>}
    </div>
  );
}

export default function NoteCheckChat({ task, ready, thinking }: { task: AiTask; ready: boolean; thinking: (text: string, live?: boolean) => React.ReactNode }) {
  const data = checkData(task);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const replyRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const live = task.status === 'running' || task.status === 'queued';
  const last = task.messages.at(-1);
  // 回复到了从这条回复的开头看起；还在等就跟到最下面。
  useEffect(() => {
    if (!task.messages.length) return;
    if (!live && last?.role === 'assistant') replyRef.current?.scrollIntoView({ block: 'start' });
    else endRef.current?.scrollIntoView({ block: 'end' });
  }, [task.id, task.messages.length, task.status]);
  if (!data) return null;

  const run = async (job: () => Promise<string>) => {
    setBusy(true);
    try { return await job(); } finally { setBusy(false); }
  };
  const asked = [...task.messages].reverse().find(m => m.role === 'user');
  const reply = last?.role === 'assistant' ? last.parsed as NoteCheckReply | undefined : undefined;
  const wordPages = data.pages.length > 1 ? wordsByPage(task) : [];
  const offer: CheckPage[] = !live && last?.role === 'assistant' && asked
    ? suggestPages(asked.shown ?? asked.content, reply?.needPages ?? [], data.pages, wordPages).filter(page => !asked.images?.includes(page.file))
    : [];

  return (
    <div data-testid="check-chat" className="mb-1">
      {task.messages.length === 0 && <div className="rounded-xl bg-shade px-3 py-2.5 text-sm leading-relaxed text-ink" data-testid="check-intro">
        <p>{data.intro}</p>
        <p className="mt-1 text-xs text-mute">在下面用大白话说哪里不对，比如「residence 和 resident 是同根词」「第 2 页箭头画反了」。AI 只列出要改的地方，你点确认才改。</p>
      </div>}
      {task.messages.map((message, index) => message.role === 'user'
        ? <div key={index} className="mb-2 flex justify-end">
          <p className="vocab-wrap max-w-[90%] whitespace-pre-wrap rounded-xl bg-shade px-3 py-1.5 text-sm text-ink" data-testid="check-said">{message.shown ?? message.content}</p>
        </div>
        : <div key={index} ref={index === task.messages.length - 1 ? replyRef : undefined} className="scroll-mt-2">
          {thinking(message.thinking ?? '')}
          <Reply task={task} index={index} message={message} busy={busy} run={run} />
        </div>)}
      {last?.role === 'user' && <div className="mb-2">
        {thinking(task.thinking, task.status === 'running' && !task.text)}
        {streamingText(task.text) && <p className="vocab-wrap whitespace-pre-wrap text-sm leading-relaxed text-ink">{streamingText(task.text)}</p>}
        {live && <p className="inline-flex items-center gap-1 text-xs text-faint"><Loader2 size={12} className="animate-spin" />{task.status === 'queued' ? '排队中…' : task.text ? '正在整理改动…' : '等模型回复…'}</p>}
      </div>}
      {task.status === 'failed' && task.error && <p role="alert" data-testid="ai-task-error" className="mb-2 break-words rounded-lg bg-danger-soft px-2.5 py-1.5 text-xs text-danger">{task.error}</p>}
      {offer.length > 0 && <div className="mb-2 flex flex-wrap gap-2">
        {offer.map(page => <button key={page.file} type="button" className={plain} disabled={busy || !ready} data-testid="check-send-page" data-page={page.no}
          onClick={() => { setProblem(''); void run(() => sendNoteCheck(task.id, '', page)).then(setProblem); }}>
          <ImageUp size={14} />{page.no ? `把第 ${page.no} 页图片发给 AI` : '把这页图片发给 AI'}
        </button>)}
      </div>}
      {problem && <p role="alert" className="vocab-wrap mb-2 text-xs text-danger">{problem}</p>}
      <div ref={endRef} />
    </div>
  );
}

/** 批量对话里「这个词原文怎么写」时按词找页：从这一轮的 known 里拿词，页码从第一问的行里读。 */
function wordsByPage(task: AiTask): { word: string; page: number }[] {
  const data = checkData(task)!;
  const known = task.resultArgs as { items?: Record<string, { word: string }>; entries?: Record<string, { word: string }> } | undefined;
  return Object.entries({ ...known?.items, ...known?.entries }).map(([alias, item]) => ({ word: item.word, page: Number(data.initial?.[alias]?.match(/｜第(\d+)页$/)?.[1] ?? 0) }));
}
