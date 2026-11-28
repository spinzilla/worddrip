import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Loader2, PenLine, RotateCcw, Sparkles } from 'lucide-react';
import { aiTasks } from '../../utils/aiTasks';
import { vocabApi } from '../../utils/vocab/api';
import { generatedItem, MAX_OWN_SENTENCE, notifyExamplesChanged, sensesFrom } from '../../utils/vocab/examples';
import type { ExampleGenRecord, OwnCheckRecord } from '../../utils/vocab/examples';
import { exampleKey } from '../../utils/vocab/examples';
import { fallbackScenario, sameSentence, SCENARIO_BATCH_KIND } from '../../utils/vocab/exampleBatch';
import type { ScenarioBatchArgs, ScenarioBatchRecord } from '../../utils/vocab/exampleBatch';
import { startScenarioBatch } from '../../utils/vocab/exampleBatchTask';
import { EXAMPLE_GEN_KIND, startExampleGen } from '../../utils/vocab/exampleGenTask';
import { EXAMPLE_CHECK_KIND, startOwnSentenceCheck, visibleOwnCheck, dismissOwnCheck } from '../../utils/vocab/ownCheckTask';
import { isLiveTask, useAiTasksBy } from '../ai/useAiTasksBy';
import OwnCheckResult from '../ai/OwnCheckResult';
import VoiceButton from './VoiceButton';
import type { ExampleHandlers } from './ExamplesSection';
import type { VocabExample } from '../../utils/vocab/types';
import { IS_MOBILE } from '../../utils/platform';

// 114 趁热造个句：考察 / 复习结果页的醒目块。每个这一轮考过的词一张小卡：
//   上面一句中文场景提示（整轮一次批量请求；没配 AI 就用固定模板）；下面自己造句 →「让 AI 看看」→ 存原句 / 存改后。
//   不自动出 AI 例句；想看参考句，点小卡底部的「看个参考句」才请求这一个词的例句，参考句旁可「存这句」。
// 取舍：参考句用「点了才出」而不是「写完 AI 看过才出」——想先看一眼再写的人也能看，且不会在没写之前就给答案。
// 不强制：可以一张张跳过，整块能「先不练了」收起；不碰判分、状态、到期日，也不挡「完成」。
// 只在整轮结束的结果页渲染（防泄题）；正在复检的词由调用方通过 hiddenIds 藏掉。

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const btnPrimary = 'press inline-flex items-center gap-1 rounded-lg bg-ink px-3 py-1.5 text-sm text-white disabled:cursor-not-allowed disabled:opacity-45';
const btnPlain = 'press inline-flex items-center gap-1 rounded-lg border border-line bg-page px-3 py-1.5 text-sm text-ink hover:border-ink/30 disabled:cursor-not-allowed disabled:opacity-45';
const btnSmall = 'press inline-flex items-center gap-1 rounded-lg border border-line bg-page px-2.5 py-1 text-xs text-ink hover:border-ink/30 disabled:cursor-not-allowed disabled:opacity-45';

export interface PracticeWord {
  wordId: string;
  word: string;
  pos: string;
  meaning: string;
  chinese: string;
}

/** 一张卡的场景提示状态（整轮共用同一个批量任务）。 */
type ScenarioState =
  | { kind: 'nomodel' }
  | { kind: 'loading' }
  | { kind: 'failed'; message: string; retry: () => void }
  | { kind: 'ready'; text: string };

function PracticeCard({ item, scenario, existing, handlers, modelOn, onSkip }: {
  item: PracticeWord;
  scenario: ScenarioState;
  existing: readonly VocabExample[];
  handlers: ExampleHandlers;
  modelOn: boolean;
  onSkip: () => void;
}) {
  const { word } = item;
  const sense = useMemo(() => sensesFrom([{ pos: item.pos, english: item.meaning, chinese: item.chinese }])[0], [item.pos, item.meaning, item.chinese]);
  // 只认这张卡出现之后建的任务：上一轮（或词条页）留在任务中心里的旧结果不要冒出来。
  const mountedAt = useRef(Date.now()).current;
  const ownTasks = useAiTasksBy({ kind: EXAMPLE_CHECK_KIND, word }).filter(task => task.createdAt >= mountedAt);
  const ownTask = visibleOwnCheck(ownTasks);
  const ownLive = isLiveTask(ownTasks[0]);
  const ownShown = !!(ownTask?.result as OwnCheckRecord | undefined)?.check;
  const refTask = useAiTasksBy({ kind: EXAMPLE_GEN_KIND, word }).filter(task => task.createdAt >= mountedAt)[0];
  const refLive = isLiveTask(refTask);
  const refRecord = refTask?.result as ExampleGenRecord | undefined;
  const refExample = refRecord?.candidates?.[0];
  const refError = refTask && !refLive
    ? (refTask.status === 'failed' ? (refTask.error || '请求失败')
      : refTask.status === 'cancelled' ? '这次请求被取消了'
        : refRecord?.error ?? (refExample ? '' : '模型这次没给出参考句'))
    : '';
  const [draft, setDraft] = useState('');
  const [ownError, setOwnError] = useState('');
  const [refStartError, setRefStartError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [tip, setTip] = useState('');

  // 判句存了或都不存：草稿清掉，免得同一句再点又建一个任务（和词条页的例句区一致）。
  const ownRecord = ownTasks[0]?.result as OwnCheckRecord | undefined;
  useEffect(() => {
    if (!ownRecord || ownRecord.edited || !(ownRecord.saved || ownRecord.dismissed)) return;
    setDraft(current => (current.replace(/\s+/g, ' ').trim() === ownRecord.original ? '' : current));
  }, [ownRecord]);

  const save = async (items: Parameters<typeof vocabApi.addExamples>[0]['items'], after?: () => void) => {
    if (saving) return;
    setSaving(true);
    setSaveError('');
    try {
      const saved = await vocabApi.addExamples({ word, items });
      handlers.onSaved(saved);
      notifyExamplesChanged();
      after?.();
      setTip(`已存 ${saved.length} 句。`);
    } catch (reason) {
      setSaveError(`保存失败：${errorText(reason)}`);
    } finally {
      setSaving(false);
    }
  };

  const check = () => {
    if (ownLive || !modelOn || !draft.trim()) return;
    setOwnError('');
    setSaveError('');
    setTip('');
    const outcome = startOwnSentenceCheck(word, sense, draft);
    if ('reason' in outcome) setOwnError(outcome.reason);
  };
  const onDraftChange = (value: string) => {
    setDraft(value);
    setOwnError('');
    if (ownTask && !ownLive) dismissOwnCheck(ownTask, true);
  };
  const askReference = () => {
    if (refLive || !modelOn) return;
    setRefStartError('');
    const outcome = startExampleGen(word, sense);
    if ('reason' in outcome) setRefStartError(outcome.reason);
  };

  const refSaved = !!refExample && existing.some(example => sameSentence(example.sentence, refExample.sentence));

  return (
    <li className="rounded-xl border border-line bg-page p-3" data-testid="practice-card" data-word={word} data-word-id={item.wordId}>
      <div className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1">
          <span className="font-serif text-lg font-semibold text-ink" data-testid="practice-word">{word}</span>
          {(item.pos || item.chinese) && <span className="vocab-wrap block text-xs text-mute">{[item.pos, item.chinese].filter(Boolean).join(' ')}</span>}
        </div>
        <button type="button" onClick={onSkip} className={btnSmall} data-testid="practice-skip">跳过</button>
      </div>

      <div className="mt-2 rounded-lg bg-shade p-2.5" data-testid="practice-scenario" data-state={scenario.kind}>
        {scenario.kind === 'loading' && (
          <p className="inline-flex items-center gap-2 text-xs text-mute" data-testid="practice-loading"><Loader2 size={13} className="animate-spin" />AI 正在给这一轮的词出场景…（AI 小窗里能看到进度）</p>
        )}
        {scenario.kind === 'failed' && (
          <div data-testid="practice-failed">
            <p role="alert" className="vocab-wrap text-xs text-danger" data-testid="practice-failed-text">AI 场景提示没拿到：{scenario.message}</p>
            <button type="button" onClick={scenario.retry} className={`${btnSmall} mt-1.5`} data-testid="practice-retry"><RotateCcw size={12} />重试</button>
          </div>
        )}
        {scenario.kind === 'nomodel' && (
          <>
            <p className="vocab-wrap text-sm font-medium leading-relaxed text-ink" data-testid="practice-scenario-text">{fallbackScenario(word)}</p>
            <p className="mt-1 text-xs text-mute" data-testid="practice-no-model">还没配 AI，没法出场景、也没法看对错：去「设置」填好接口地址、API Key 和模型名称就有了。写好可以直接存。</p>
          </>
        )}
        {scenario.kind === 'ready' && (
          <p className="vocab-wrap text-sm font-medium leading-relaxed text-ink" data-testid="practice-scenario-text">{scenario.text}</p>
        )}
      </div>

      <div className="mt-2.5">
        <textarea
          value={draft}
          onChange={event => onDraftChange(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); check(); } }}
          rows={3}
          maxLength={MAX_OWN_SENTENCE}
          placeholder={IS_MOBILE ? `用 ${word} 写一句` : `用 ${word} 写一句（Ctrl+Enter 让 AI 看）`}
          aria-label={`用 ${word} 写一句`}
          className="vocab-note-input"
          data-testid="practice-input"
        />
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" onClick={check} disabled={!modelOn || ownLive || !draft.trim()} className={btnPrimary} data-testid="practice-check">
            {ownLive ? <Loader2 size={14} className="animate-spin" /> : <PenLine size={14} />}
            {ownLive ? 'AI 正在看…' : '让 AI 看看'}
          </button>
          {!ownShown && (
            <button type="button" onClick={() => void save([{ sentence: draft, source: '自己写' }], () => { setDraft(''); setOwnError(''); })} disabled={saving || !draft.trim()} className={btnPlain} data-testid="practice-save-direct">
              {modelOn ? '不用看，直接存' : '存原句'}
            </button>
          )}
          {tip && <span className="self-center text-xs text-success" role="status" data-testid="practice-saved-tip">{tip}</span>}
        </div>
        {ownError && <p role="alert" className="vocab-wrap mt-2 text-xs text-danger" data-testid="practice-own-error">{ownError}</p>}
        {ownTask && <OwnCheckResult task={ownTask} onSaved={handlers.onSaved} />}
        {saveError && <p role="alert" className="vocab-wrap mt-2 text-xs text-danger" data-testid="practice-save-error">{saveError}</p>}
      </div>

      {modelOn && (
        <div className="mt-2.5 border-t border-line/60 pt-2" data-testid="practice-ref" data-state={refLive ? 'loading' : refExample ? 'ready' : refError || refStartError ? 'failed' : 'idle'}>
          {!refTask && (
            <button type="button" onClick={askReference} className="press text-xs text-mute underline decoration-dotted underline-offset-2 hover:text-ink" data-testid="practice-ref-ask">看个参考句</button>
          )}
          {refLive && (
            <p className="inline-flex items-center gap-2 text-xs text-mute" data-testid="practice-ref-loading"><Loader2 size={13} className="animate-spin" />AI 正在写参考句…</p>
          )}
          {refStartError && <p role="alert" className="vocab-wrap text-xs text-danger" data-testid="practice-ref-error">{refStartError}</p>}
          {refTask && !refLive && refError && (
            <div data-testid="practice-ref-failed">
              <p role="alert" className="vocab-wrap text-xs text-danger" data-testid="practice-ref-error">参考句没拿到：{refError}</p>
              <button type="button" onClick={() => aiTasks.retry(refTask.id)} className={`${btnSmall} mt-1.5`} data-testid="practice-ref-retry"><RotateCcw size={12} />重试</button>
            </div>
          )}
          {refExample && !refLive && !refError && (
            <div>
              <div className="flex min-w-0 items-start gap-1">
                <p className="vocab-wrap min-w-0 flex-1 font-serif text-sm leading-relaxed text-mute" data-testid="practice-ref-sentence">{refExample.sentence}</p>
                <VoiceButton text={refExample.sentence} kind="sentence" />
              </div>
              {refExample.chinese && <p className="vocab-wrap mt-0.5 text-xs text-mute">{refExample.chinese}</p>}
              <div className="mt-1.5">
                {refSaved ? (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-success" data-testid="practice-ref-saved"><Check size={12} />已存</span>
                ) : (
                  <button type="button" disabled={saving} onClick={() => void save([generatedItem(refExample, sense)])} className={btnSmall} data-testid="practice-save-ref">
                    <Sparkles size={12} />存这句
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export default function HotPractice({ words, hiddenIds, modelOn, examplesByKey, handlers }: {
  /** 按展示顺序（答错 / 忘记的在前）排好的这一轮考过的词。 */
  words: readonly PracticeWord[];
  /** 暂时不显示的词（正在复检作答，防止先看到例句）。 */
  hiddenIds: ReadonlySet<string>;
  modelOn: boolean;
  examplesByKey: ReadonlyMap<string, readonly VocabExample[]>;
  /** 保留给调用方（场景提示不依赖已有例句，不再等它加载完） */
  examplesLoaded?: boolean;
  handlers: ExampleHandlers;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  // 一次进结果页一个编号：同一次结果页里只发一次批量请求；退出再进是新的一轮，不会复用旧任务（旧任务可能是失败的）。
  const roundId = useRef(`${Date.now()}-${Math.random().toString(36).slice(2, 8)}`).current;
  const tasks = useAiTasksBy({ kind: SCENARIO_BATCH_KIND, ref: roundId });
  const task = tasks[0];
  const startedRef = useRef(false);
  // 建任务本身失败（例如刚好把模型配置清了）：卡片显示原因和重试，重试 = 再走一遍自动请求。
  const [startError, setStartError] = useState('');
  const [retryTick, setRetryTick] = useState(0);

  // 自动请求场景：没配模型不请求；整轮只发 1 次。
  useEffect(() => {
    if (startedRef.current || task || !modelOn || words.length === 0) return;
    const items = words.map(word => ({ id: word.wordId, word: word.word, sense: sensesFrom([{ pos: word.pos, english: word.meaning, chinese: word.chinese }])[0] }));
    startedRef.current = true;
    const outcome = startScenarioBatch(roundId, items);
    if ('reason' in outcome) setStartError(outcome.reason);
  }, [task, modelOn, words, roundId, retryTick]);

  const record = task?.result as ScenarioBatchRecord | undefined;

  const scenarioFor = (item: PracticeWord): ScenarioState => {
    if (!modelOn) return { kind: 'nomodel' };
    if (!task) {
      if (startError) return { kind: 'failed', message: startError, retry: () => { startedRef.current = false; setStartError(''); setRetryTick(tick => tick + 1); } };
      return { kind: 'loading' };
    }
    if (isLiveTask(task)) return { kind: 'loading' };
    const retry = () => { aiTasks.retry(task.id); };
    if (task.status === 'failed') return { kind: 'failed', message: task.error || '请求失败', retry };
    if (task.status === 'cancelled') return { kind: 'failed', message: '这次请求被取消了', retry };
    if (record?.error) return { kind: 'failed', message: record.error, retry };
    // 模型只漏了这一个词：退回固定模板，不当失败。
    return { kind: 'ready', text: record?.scenarios[item.wordId] ?? fallbackScenario(item.word) };
  };

  const visible = words.filter(word => !hiddenIds.has(word.wordId));
  if (visible.length === 0) return null;
  const shown = visible.filter(word => !skipped.has(word.wordId));

  return (
    <div className="mt-6 rounded-2xl border border-accent/30 bg-accent-soft/40 p-3 sm:p-4" data-testid="practice" data-collapsed={collapsed ? '1' : '0'}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="vocab-quiz-h3 m-0 flex-1">趁热造个句</h3>
        <button type="button" onClick={() => setCollapsed(value => !value)} className={btnSmall} aria-expanded={!collapsed} data-testid="practice-toggle">
          {collapsed ? <><ChevronDown size={12} />展开</> : <><ChevronUp size={12} />先不练了</>}
        </button>
      </div>
      {!collapsed && (
        <>
          <p className="mt-1 text-xs text-mute">刚考过的词，照着场景用它自己写一句：写完点「让 AI 看看」，满意就存进「我的例句」；想看别人怎么写，点「看个参考句」。不想练可以跳过，不影响复习结果。</p>
          {shown.length === 0 ? (
            <p className="mt-3 text-sm text-mute" data-testid="practice-all-skipped">这几个词都跳过了。</p>
          ) : (
            <ul className="mt-3 space-y-3" data-testid="practice-list">
              {shown.map(word => (
                <PracticeCard
                  key={word.wordId}
                  item={word}
                  scenario={scenarioFor(word)}
                  existing={examplesByKey.get(exampleKey(word.word)) ?? []}
                  handlers={handlers}
                  modelOn={modelOn}
                  onSkip={() => setSkipped(current => new Set(current).add(word.wordId))}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
