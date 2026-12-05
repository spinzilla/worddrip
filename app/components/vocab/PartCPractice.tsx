import React, { useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { pickSection, type CorpusEntry, type PartCData, type PracticeTask, type PracticeVerdict } from '../../utils/vocab/partc';
import { askJudge, askTask, saveSentence } from '../../utils/vocab/partcTask';

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const primary = 'press inline-flex min-h-[44px] items-center gap-2 rounded-full bg-ink px-5 text-sm text-white disabled:opacity-40';
const secondary = 'press inline-flex min-h-[44px] items-center gap-2 rounded-full border border-line bg-page px-4 text-sm text-ink disabled:opacity-40';

function Check({ testId, label, ok, good, bad }: { testId: string; label: string; ok: boolean; good: string; bad: string }) {
  return (
    <li data-testid={testId} data-ok={ok} className="vocab-wrap py-2">
      <span className={`mr-2 font-semibold ${ok ? 'text-success' : 'text-danger'}`}>{ok ? '✓' : '✗'} {label}</span>
      <span className="text-ink">{ok ? good : bad}</span>
    </li>
  );
}

const Expressions = ({ list }: { list: CorpusEntry[] }) => (
  <ul className="mt-1 space-y-1">
    {list.map(entry => <li key={entry.id} className="vocab-wrap font-serif text-ink">{entry.info.word}{entry.info.glossZh && <span className="ml-2 font-sans text-xs text-mute">{entry.info.glossZh}</span>}</li>)}
  </ul>
);

/** 扩写练习：AI 出一行缩写笔记 → 写一句 → AI 对照语料和规矩判。 */
export default function PartCPractice({ data, ready }: { data: PartCData; ready: boolean }) {
  const [task, setTask] = useState<PracticeTask | null>(null);
  const [sentence, setSentence] = useState('');
  const [verdict, setVerdict] = useState<PracticeVerdict | null>(null);
  const [judged, setJudged] = useState('');
  const [busy, setBusy] = useState<'' | 'task' | 'judge' | 'save'>('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<Record<string, string>>({});
  const running = useRef(false);

  const run = async (kind: 'task' | 'judge' | 'save', action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(kind);
    setError('');
    try { await action(); } catch (reason) { setError(errorText(reason)); }
    finally { running.current = false; setBusy(''); }
  };

  const next = () => run('task', async () => {
    const made = await askTask(pickSection(data.corpus), task?.note);
    setTask(made); setSentence(''); setVerdict(null); setSaved({});
  });
  const check = () => run('judge', async () => {
    if (!task) return;
    const answer = sentence.trim();
    const result = await askJudge(task, answer, data);
    setVerdict(result); setJudged(answer);
  });
  const keep = (text: string) => run('save', async () => {
    if (!task) return;
    const added = await saveSentence(text, task);
    setSaved(current => ({ ...current, [text]: added ? `已存到「${task.section}」` : '这句以前存过了' }));
  });

  const keepButton = (testId: string, label: string, text: string) => saved[text]
    ? <span data-testid={`${testId}-done`} className="text-sm text-success">{saved[text]}</span>
    : <button type="button" data-testid={testId} disabled={!!busy} onClick={() => void keep(text)} className={secondary}>{label}</button>;

  return (
    <section id="partc-practice" data-testid="partc-practice" data-no-print="" className="mt-4 scroll-mt-3 rounded-2xl border border-line bg-page p-4">
      <h2 className="text-base font-semibold text-ink">扩写练习</h2>
      <p className="mt-1 text-sm text-mute">给你一行考卷风格的缩写笔记，用自己的语料写成一句完整的话。</p>
      {!ready
        ? <p data-testid="partc-practice-no-ai" className="mt-3 rounded-lg border border-line p-3 text-sm text-mute">需要在设置里配 AI 才能练。</p>
        : <>
          <button type="button" data-testid="partc-next" onClick={() => void next()} disabled={!!busy} className={`mt-3 ${task ? secondary : primary}`}>
            {busy === 'task' && <Loader2 size={15} className="animate-spin" />}{task ? '换一题' : '来一题'}
          </button>
          {task && <div className="mt-3">
            <p className="text-xs text-mute">段落：<span data-testid="partc-task-section" className="font-semibold text-accent">{task.section}</span>{task.device && <> · {task.device}</>}</p>
            <p data-testid="partc-task-note" className="vocab-wrap mt-1 rounded-lg bg-shade p-3 font-serif text-lg text-ink">{task.note}</p>
            <textarea data-testid="partc-sentence" value={sentence} onChange={event => setSentence(event.target.value)} rows={3} maxLength={600}
              placeholder="写一句完整的英文句子" aria-label="你的句子"
              className="mt-2 block w-full rounded-lg border border-line bg-page p-3 font-serif text-base text-ink" />
            <button type="button" data-testid="partc-check" onClick={() => void check()} disabled={!!busy || !sentence.trim()} className={`mt-2 ${primary}`}>
              {busy === 'judge' && <Loader2 size={15} className="animate-spin" />}让 AI 看看
            </button>
          </div>}
          {error && <p role="alert" data-testid="partc-practice-error" className="mt-3 rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger">{error}</p>}
          {verdict && task && <div data-testid="partc-verdict" className="mt-4 border-t border-line pt-3 text-sm">
            {judged !== sentence.trim() && <p className="text-xs text-clay">下面是上一版句子的批改。</p>}
            <ul className="divide-y divide-line">
              <Check testId="partc-check-grammar" label="语法" ok={verdict.grammar.ok} good={verdict.grammar.comment || '没发现问题'} bad={verdict.grammar.comment || '有语法问题'} />
              <Check testId="partc-check-coverage" label="笔记意思" ok={verdict.coverage.ok} good="笔记里的信息都写到了" bad={verdict.coverage.missing || '有信息漏了或写错了'} />
              <Check testId="partc-check-overreach" label="过度发挥" ok={!verdict.overreach.found} good="没有加笔记里没有的信息" bad={`加了笔记里没有的信息：${verdict.overreach.added || '请对照笔记删掉多出来的部分'}`} />
            </ul>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              <div data-testid="partc-used" className="min-w-0 rounded-lg bg-success-soft p-3">
                <p className="text-xs font-semibold text-ink">你用上的语料</p>
                {verdict.used.length ? <Expressions list={verdict.used} /> : <p className="mt-1 text-mute">这句还没用上自己的语料</p>}
              </div>
              <div data-testid="partc-suggest" className="min-w-0 rounded-lg bg-shade p-3">
                <p className="text-xs font-semibold text-ink">还可以用</p>
                {verdict.suggest.length ? <Expressions list={verdict.suggest} /> : <p className="mt-1 text-mute">这一段暂时没有别的语料</p>}
              </div>
            </div>
            {verdict.model && <div className="mt-3">
              <p className="text-xs text-mute">改写示范</p>
              <p data-testid="partc-model" className="vocab-wrap mt-0.5 font-serif text-base text-ink">{verdict.model}</p>
            </div>}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {keepButton('partc-save-mine', '把我的句子存进语料', judged)}
              {verdict.model && verdict.model !== judged && keepButton('partc-save-model', '把示范句存进语料', verdict.model)}
            </div>
          </div>}
        </>}
    </section>
  );
}
