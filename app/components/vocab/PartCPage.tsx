import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Loader2, Printer } from 'lucide-react';
import { SourcePage } from './NoteBlock';
import PartCPractice from './PartCPractice';
import { noteStructApi } from '../../utils/vocab/api';
import { noteAiReady } from '../../utils/vocab/noteAiTask';
import { onVocabChanged } from '../../utils/vocab/manualAdd';
import { buildPartC, groupBySection, SECTION_CHOICES, shownSection, UNSORTED, type CorpusEntry, type PartCData } from '../../utils/vocab/partc';
import { classifyCorpus, setSection } from '../../utils/vocab/partcTask';
import { IS_MOBILE } from '../../utils/platform';
import './partc.css';

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

const BLOCKS: [string, string][] = [['partc-rules', '规矩'], ['partc-fixes', '改错'], ['partc-corpus', '语料'], ['partc-practice', '练习']];

function SectionSelect({ entry, onMove }: { entry: CorpusEntry; onMove: (id: string, section: string) => void }) {
  return (
    <label className="flex flex-wrap items-center gap-2 text-xs text-mute" data-no-print="">
      放到
      <select data-testid="partc-move" data-id={entry.id} value={shownSection(entry)} onChange={event => onMove(entry.id, event.target.value)}
        className="min-h-[36px] rounded-lg border border-line bg-page px-2 text-sm text-ink">
        {SECTION_CHOICES.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
    </label>
  );
}

function CorpusRow({ entry, onMove }: { entry: CorpusEntry; onMove: (id: string, section: string) => void }) {
  const { info } = entry;
  const chinese = info.glossZh || info.senses.map(s => s.gloss_zh).filter(Boolean).join('；');
  const unsorted = shownSection(entry) === UNSORTED;
  return (
    <li className="partc-keep py-2" data-testid="partc-entry" data-id={entry.id}>
      <details>
        <summary className="vocab-wrap cursor-pointer list-none [&::-webkit-details-marker]:hidden" data-testid="partc-entry-open">
          <span className={`font-serif text-[1.0625rem] leading-snug text-ink ${entry.kind === 'table' ? 'font-semibold' : ''}`}>{info.word}</span>
          {chinese && <span className="ml-2 text-sm text-mute">{chinese}</span>}
          {info.example && <span className="mt-0.5 block whitespace-pre-line font-serif text-sm leading-snug text-mute">{info.example}</span>}
        </summary>
        <div className="mt-2 rounded-lg bg-shade p-3 text-sm" data-testid="partc-entry-detail">
          {info.glossEn && <p className="vocab-wrap mb-2 text-mute">{entry.kind === 'sentence' ? '当时的笔记行：' : ''}{info.glossEn}</p>}
          {info.usageTip && <p className="vocab-wrap mb-2 text-mute">替换提醒：{info.usageTip}</p>}
          {!unsorted && <SectionSelect entry={entry} onMove={onMove} />}
          {entry.kind === 'sentence'
            ? <p className="mt-2 text-xs text-mute">这句是在扩写练习里存下的。</p>
            : <SourcePage item={info} />}
        </div>
      </details>
      {unsorted && <div className="mt-1"><SectionSelect entry={entry} onMove={onMove} /></div>}
    </li>
  );
}

export default function PartCPage({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<PartCData | null>(null);
  const [error, setError] = useState('');
  const [classifying, setClassifying] = useState(false);
  const [classifyNote, setClassifyNote] = useState('');
  const autoTried = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const ready = noteAiReady();

  const load = useCallback(async () => {
    try { setData(buildPartC(await noteStructApi.list())); }
    catch (reason) { setError(`读取笔记失败：${errorText(reason)}`); }
  }, []);

  useEffect(() => {
    root.current?.closest('main')?.scrollTo(0, 0);
    document.documentElement.classList.add('es-print-partc');
    void load();
    const off = onVocabChanged(() => { void load(); });
    return () => { off(); document.documentElement.classList.remove('es-print-partc'); };
  }, [load]);

  const classify = useCallback(async (entries: CorpusEntry[], retry: boolean) => {
    setClassifying(true);
    setClassifyNote('');
    setError('');
    try {
      const result = await classifyCorpus(entries, retry);
      if (result.warnings.length) setClassifyNote(`有 ${result.warnings.length} 条 AI 给的段落名不对，留在「未归类」。`);
      await load();
    } catch (reason) {
      setError(`AI 归类没成功：${errorText(reason)}`);
    } finally {
      setClassifying(false);
    }
  }, [load]);

  // 新录入的语料：打开这一页时自动补归类（一次请求）。失败不自动重试，给按钮。
  useEffect(() => {
    if (!data || !ready || autoTried.current) return;
    const pending = data.corpus.filter(entry => entry.section === '');
    if (!pending.length) return;
    autoTried.current = true;
    void classify(pending, false);
  }, [data, ready, classify]);

  const move = (id: string, section: string) => {
    setError('');
    setSection(id, section).then(load).catch(reason => setError(`改归类失败：${errorText(reason)}`));
  };

  const unsorted = data?.corpus.filter(entry => shownSection(entry) === UNSORTED) ?? [];
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ block: 'start', behavior: 'smooth' });

  return (
    <div ref={root} className="partc mx-auto max-w-5xl" data-testid="partc-page">
      <div className="flex items-center justify-between gap-2" data-no-print="">
        <button type="button" onClick={onBack} data-testid="partc-back" className="press inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-line bg-page px-4 text-sm text-ink">
          <ArrowLeft size={15} />返回
        </button>
        {!IS_MOBILE && <button type="button" onClick={() => window.print()} data-testid="partc-print" className="press inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-line bg-page px-4 text-sm text-ink">
          <Printer size={15} />打印
        </button>}
      </div>
      <h1 className="mt-3 text-2xl font-semibold text-ink">C 部分动笔前看一眼</h1>
      <p className="mt-1 text-sm text-mute">20 分 · 30 分钟 · 根据缩写笔记表写 150–250 词的技术描述</p>
      <div className="mt-3 flex gap-1.5 lg:hidden" data-no-print="">
        {BLOCKS.map(([id, label]) => <button key={id} type="button" onClick={() => jump(id)} className="press min-h-[36px] flex-1 rounded-full border border-line bg-page text-sm text-ink">{label}</button>)}
      </div>

      {error && <div role="alert" data-testid="partc-error" data-no-print="" className="mt-3 rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger">{error}</div>}
      {!data && !error && <p className="mt-6 text-sm text-mute">正在读取…</p>}

      {data && <>
        <div className="partc-columns mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="min-w-0 space-y-4">
            <section id="partc-rules" data-testid="partc-rules" className="partc-block scroll-mt-3 rounded-2xl border border-clay/50 bg-clay-soft p-4">
              <h2 className="text-base font-semibold text-ink">我的规矩</h2>
              {data.rules.length === 0
                ? <p className="mt-2 text-sm text-mute">还没有。到「录笔记」导入带总评的作文复盘页，就会出现在这里。</p>
                : <ul className="mt-2 space-y-2">
                  {data.rules.map(rule => <li key={rule.id} data-testid="partc-rule" className="partc-keep vocab-wrap border-l-4 border-clay pl-3 text-[1.0625rem] font-medium leading-snug text-ink">{rule.text}</li>)}
                </ul>}
            </section>

            <section id="partc-fixes" data-testid="partc-fixes" className="partc-block scroll-mt-3 rounded-2xl border border-line bg-page p-4">
              <h2 className="text-base font-semibold text-ink">我的改错 <span className="text-sm font-normal text-mute">{data.fixes.length} 条</span></h2>
              {data.fixes.length === 0
                ? <p className="mt-2 text-sm text-mute">还没有。到「录笔记」导入作文复盘页，红笔改动会录到这里。</p>
                : <ul className="mt-1 divide-y divide-line">
                  {data.fixes.map(fix => <li key={fix.id} data-testid="partc-fix" className="partc-keep vocab-wrap py-2 leading-snug">
                    <span className="mr-1 text-danger" aria-hidden="true">✗</span>
                    <del className="font-serif text-mute decoration-danger">{fix.original}</del>
                    <span className="mx-1.5 text-faint">→</span>
                    <span className="mr-1 text-success" aria-hidden="true">✓</span>
                    <strong className="font-serif text-[1.0625rem] font-semibold text-ink">{fix.revised}</strong>
                    {fix.reason && <span className="mt-0.5 block text-xs text-mute">{fix.reason}</span>}
                  </li>)}
                </ul>}
            </section>
          </div>

          <section id="partc-corpus" data-testid="partc-corpus" className="partc-block min-w-0 scroll-mt-3 rounded-2xl border border-line bg-page p-4">
            <h2 className="text-base font-semibold text-ink">说明书语料 <span className="text-sm font-normal text-mute">{data.corpus.length} 条 · 按写作顺序</span></h2>
            {data.corpus.length === 0 && <p className="mt-2 text-sm text-mute">还没有。笔记里带 #期末语料收集 标签的词和句子会出现在这里。</p>}
            {classifying && <p data-testid="partc-classifying" data-no-print="" className="mt-2 flex items-center gap-1.5 text-sm text-mute"><Loader2 size={14} className="animate-spin" />正在让 AI 把语料分到段落…</p>}
            {classifyNote && <p data-testid="partc-classify-note" data-no-print="" className="mt-2 text-xs text-clay">{classifyNote}</p>}
            {!ready && unsorted.length > 0 && <p data-testid="partc-classify-no-ai" data-no-print="" className="mt-2 text-xs text-mute">还没配 AI，不能自动归类；可以用每条下面的下拉框自己分。</p>}
            {ready && !classifying && unsorted.length > 0 && <button type="button" data-testid="partc-classify" data-no-print="" onClick={() => void classify(unsorted, true)}
              className="press mt-2 min-h-[36px] rounded-full border border-line px-4 text-sm text-ink">让 AI 归类未归类的（{unsorted.length}）</button>}
            {data.corpus.length > 0 && groupBySection(data.corpus).filter(group => group.name !== UNSORTED || group.entries.length > 0).map(group => (
              <div key={group.name} data-testid="partc-section" data-section={group.name} className={`mt-4 ${group.entries.length ? '' : 'partc-empty'}`}>
                <h3 className="partc-heading flex flex-wrap items-baseline gap-x-2 border-b border-ink/20 pb-1">
                  <span className="text-sm font-semibold text-accent">{group.name}</span>
                  <span className="text-xs text-mute">{group.hint}</span>
                </h3>
                {group.entries.length === 0
                  ? <p className="py-2 text-xs text-faint">这一段还没有语料</p>
                  : <ul className="divide-y divide-line">{group.entries.map(entry => <CorpusRow key={entry.id} entry={entry} onMove={move} />)}</ul>}
              </div>
            ))}
          </section>
        </div>

        <PartCPractice data={data} ready={ready} />
      </>}
    </div>
  );
}
