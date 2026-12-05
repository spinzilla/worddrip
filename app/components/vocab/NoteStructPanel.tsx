import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Camera, CheckCircle2, FilePlus2, Loader2, ScanText, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import { openBatchCheck } from '../../utils/vocab/noteCheckTask';
import { INBOX_IMAGE_LIMIT } from '../../utils/vocab/inbox';
import { checkPageLimit, noteFileKind, NOTE_MAX_PAGES, validateNoteFile, VISION_UNSUPPORTED_TEXT, isVisionUnsupportedError } from '../../utils/vocab/noteImport';
import { formatDuration, isSettled, type PageState } from '../../utils/vocab/noteJob';
import { imageFileToPage, openPdf, type NotePage } from '../../utils/vocab/noteMedia';
import { noteStructJob, headwordEntries, pendingReviewCount, reviewEntries } from '../../utils/vocab/noteStructJob';
import { summaryText, type NoteRegister, type NoteRole, type PlanEntry } from '../../utils/vocab/noteStruct';
import { noteStructApi } from '../../utils/vocab/api';
import { autoUsageTips } from '../../utils/vocab/noteAiTask';
import { getAIConfig, getEndpoint } from '../../utils/aiConfig';
import { IS_MOBILE } from '../../utils/platform';
import { notifyVocabChanged, onVocabChanged } from '../../utils/vocab/manualAdd';
import NoteHabitsDialog from './NoteHabitsDialog';

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const modelReady = () => !!getEndpoint() && !!getAIConfig().model.trim();
const REGISTER_OPTIONS: NoteRegister[] = ['', '正式', '中性', '口语'];
const ROLE_OPTIONS: NoteRole[] = ['升级词', '原说法', ''];

export const useNoteStructJob = () => useSyncExternalStore(noteStructJob.subscribe, noteStructJob.getState);

const stageText = (status: PageState, started: boolean): string => {
  switch (status.stage) {
    case 'pending': return started ? '排队中' : '待识别';
    case 'preparing': return '准备图片…';
    case 'uploading': return '上传中…';
    case 'waiting': return '等待模型回复…';
    case 'streaming': return `模型正在写…已收到 ${status.chars ?? 0} 字`;
    case 'done': return `完成 · 认出 ${status.words ?? 0} 条`;
    case 'cancelled': return '已取消';
    case 'failed': return `失败：${status.error ?? ''}`;
  }
};

/** 「看原笔记」：显示原图并把这一条的位置框出来。原图不在本机（别的设备录入的）时说明一下。 */
function SourceViewer({ entry, memory, file, onClose }: { entry: PlanEntry; memory: NotePage | undefined; file: string; onClose: () => void }) {
  const [src, setSrc] = useState<string | null>(memory ? `data:${memory.mimeType};base64,${memory.base64}` : null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (memory || !file) { if (!memory) setMissing(true); return; }
    let alive = true;
    noteStructApi.pageLoad(file).then(url => { if (!alive) return; if (url) setSrc(url); else setMissing(true); }).catch(() => { if (alive) setMissing(true); });
    return () => { alive = false; };
  }, [memory, file]);
  const box = entry.bbox;
  return createPortal(<div role="dialog" aria-label="原笔记" data-testid="struct-viewer" className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 p-3" onClick={onClose}>
    <div className="max-h-full w-full max-w-3xl overflow-auto rounded-xl bg-page p-3" onClick={event => event.stopPropagation()}>
      <div className="sticky top-0 z-10 mb-2 flex items-center justify-between gap-2 bg-page">
        <span className="text-sm text-ink">{entry.item?.sourceLabel ?? '原笔记'}</span>
        <button type="button" aria-label="关闭原笔记" data-testid="struct-viewer-close" onClick={onClose}
          className="press inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-mute"><X size={18} /></button>
      </div>
      {src
        ? <div className="relative inline-block w-full">
          <img data-testid="struct-viewer-img" src={src} alt="原笔记页面" className="block w-full rounded bg-shade" />
          {box && <div data-testid="struct-viewer-box" className="pointer-events-none absolute rounded border-2 border-clay bg-clay/10"
            style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`, width: `${box[2] * 100}%`, height: `${box[3] * 100}%` }} />}
        </div>
        : <p data-testid="struct-viewer-missing" className="rounded-lg border border-line p-4 text-sm text-mute">
          {missing ? '原笔记在录入它的那台设备上。' : '正在读取原图…'}
        </p>}
    </div>
  </div>, document.body);
}

export default function NoteStructPanel({ active }: { active: boolean }) {
  const mounted = useRef(true);
  const job = useNoteStructJob();
  const { pages, states, started, running, plan, notes, ingested, undone, busy, error, notice } = job;
  const [preparing, setPreparing] = useState(false);
  const [viewing, setViewing] = useState<PlanEntry | null>(null);
  const [habitsOpen, setHabitsOpen] = useState(false);
  const [habitCount, setHabitCount] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const busyAny = preparing || running || busy;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { noteStructJob.setViewing(active); return () => noteStructJob.setViewing(false); }, [active]);
  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    const load = () => { noteStructApi.habitList().then(items => { if (alive) setHabitCount(items.length); }).catch(() => {}); };
    load();
    const off = onVocabChanged(load);
    return () => { alive = false; off(); };
  }, [active]);
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running]);

  const setError = (value: string) => noteStructJob.set({ error: value });

  const addFiles = async (list: File[]) => {
    if (list.length === 0 || busyAny || started) return;
    setPreparing(true);
    setError('');
    const problems: string[] = [];
    const added: NotePage[] = [];
    const count = () => noteStructJob.getState().pages.length + added.length;
    for (const file of list) {
      const bad = validateNoteFile(file, INBOX_IMAGE_LIMIT);
      if (bad) { problems.push(bad); continue; }
      try {
        if (noteFileKind(file) === 'pdf') {
          const pdf = await openPdf(file);
          try {
            const over = checkPageLimit(count(), pdf.numPages);
            if (over) { problems.push(`「${file.name}」有 ${pdf.numPages} 页。${over}`); continue; }
            for (let n = 1; n <= pdf.numPages; n++) added.push(await pdf.render(n));
          } finally { pdf.destroy(); }
        } else {
          const over = checkPageLimit(count(), 1);
          if (over) { problems.push(`「${file.name}」没有加入。${over}`); continue; }
          added.push(await imageFileToPage(file));
        }
      } catch (reason) {
        problems.push(errorText(reason));
      }
    }
    if (added.length) noteStructJob.addPages(added);
    if (problems.length) setError(problems.join('\n'));
    if (mounted.current) setPreparing(false);
  };

  const recognize = () => {
    if (pages.length === 0 || busyAny) return;
    if (!modelReady()) { setError('请先在设置中配置 OpenAI 兼容接口、API Key 和视觉模型。'); return; }
    // 116：录完自动给这一批的升级词补替换提醒（一次请求，在 AI 小窗里可见）。
    void noteStructJob.start().then(() => {
      notifyVocabChanged();
      const done = noteStructJob.getState();
      if (done.ingested && !done.error && !done.undone) void autoUsageTips(done.batchId);
    });
  };
  const confirm = (id: string) => { void noteStructJob.confirmEntry(id).then(() => notifyVocabChanged()); };
  const undo = () => { void noteStructJob.undoBatch().then(() => notifyVocabChanged()); };

  const ready = modelReady();
  const total = pages.length;
  const settled = pages.filter(page => isSettled(states[page.id]?.stage)).length;
  const elapsed = job.startedAt ? Math.max(0, (job.finishedAt ?? now) - job.startedAt) : 0;
  const visionProblem = pages.some(page => isVisionUnsupportedError(states[page.id]?.error ?? ''));
  const review = reviewEntries(plan);
  const headwords = headwordEntries(plan);
  const finished = started && !running && job.finishedAt !== null;
  const pendingCount = pendingReviewCount(plan);
  const pageOf = (entry: PlanEntry): NotePage | undefined => {
    const index = entry.page - 1;
    return pages[index];
  };
  const fileOf = (entry: PlanEntry): string => entry.item?.sourcePage ?? '';

  return (
    <section className="vocab-wrap rounded-2xl border border-line bg-page p-4 sm:p-6" aria-label="录入笔记（整理成知识点）">
      <div className="flex items-start gap-3">
        <ScanText className="mt-1 shrink-0 text-mute" size={22} />
        <div>
          <h2 className="text-lg font-semibold text-ink">录入笔记</h2>
          <p className="mt-1 text-sm text-mute">选笔记照片或 PDF，按你的写法存下近义、易混、一词多义、词族和标签；作文复盘页会录成你的改错和规矩。会按你的<button type="button" data-testid="struct-habits" onClick={() => setHabitsOpen(true)} className="mx-1 inline-flex min-h-[32px] items-center rounded px-1 font-medium text-ink underline decoration-line underline-offset-4">记笔记习惯（{habitCount} 条）</button>来理解。有把握的直接入库，拿不准的列出来给你看；误导入可以一键撤回整批。</p>
        </div>
      </div>

      <div className="mt-5 rounded-xl border border-line bg-page p-4">
        <p data-testid="struct-clarity-tip" className="mb-3 rounded-lg border border-clay/30 bg-clay-soft p-3 text-xs leading-relaxed text-ink">
          请用清晰、光线均匀、正对拍摄的图片或 PDF。每页的原图会存在本机，只在这台设备上能点「看原笔记」。
        </p>
        <div className="text-sm font-medium text-ink">选择笔记图片或 PDF（最多 {NOTE_MAX_PAGES} 页）</div>
        <div className="mt-2 flex flex-wrap gap-2">
          <label className={`press inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg bg-ink px-4 text-sm text-white ${busyAny || started ? 'pointer-events-none opacity-40' : ''}`}>
            <FilePlus2 size={17} />选择图片 / PDF
            <input data-testid="struct-file" type="file" multiple value="" disabled={busyAny || started}
              accept=".png,.jpg,.jpeg,.webp,.heic,.heif,.pdf,image/png,image/jpeg,image/webp,image/heic,application/pdf"
              onChange={event => { const picked = event.target.files; void addFiles(picked ? Array.from(picked) : []); }} className="sr-only" />
          </label>
          {IS_MOBILE && <label className={`press inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-line bg-page px-4 text-sm text-ink ${busyAny || started ? 'pointer-events-none opacity-40' : ''}`}>
            <Camera size={17} />拍照
            <input data-testid="struct-camera" type="file" accept="image/*" capture="environment" value="" disabled={busyAny || started}
              onChange={event => { const picked = event.target.files; void addFiles(picked ? Array.from(picked) : []); }} className="sr-only" />
          </label>}
        </div>
        {preparing && <p data-testid="struct-preparing" className="mt-2 text-xs text-mute">正在处理文件，PDF 页数多时要几秒…</p>}

        {pages.length > 0 && <ul data-testid="struct-pages" className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {pages.map((page, index) => {
            const status: PageState = states[page.id] ?? { stage: 'pending', stageSince: now };
            return <li key={page.id} data-testid={`struct-page-${index}`} data-state={status.stage} className="min-w-0 rounded-lg border border-line p-2">
              <div className="relative">
                <img src={page.thumb} alt={`第 ${index + 1} 页缩略图`} className="h-28 w-full rounded bg-shade object-contain" />
                <span className="absolute left-1 top-1 rounded bg-ink px-1.5 text-xs text-white">{index + 1}</span>
              </div>
              <p className="mt-1 truncate text-xs text-mute" title={page.label}>{page.label}</p>
              <p data-testid={`struct-page-status-${index}`} className={`mt-0.5 flex items-start gap-1 text-xs ${status.stage === 'failed' ? 'text-danger' : 'text-mute'}`}>
                {started && !isSettled(status.stage) && status.stage !== 'pending' && <Loader2 size={12} className="mt-0.5 shrink-0 animate-spin" aria-hidden="true" />}
                <span className="min-w-0 break-words">{stageText(status, started)}</span>
              </p>
              {!started && <button type="button" aria-label={`删除第 ${index + 1} 页`} data-testid={`struct-page-delete-${index}`} onClick={() => noteStructJob.removePage(page.id)} disabled={busyAny}
                className="press mt-1 inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-mute hover:text-danger disabled:opacity-40"><Trash2 size={16} /></button>}
            </li>;
          })}
        </ul>}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" data-testid="struct-recognize" onClick={recognize} disabled={pages.length === 0 || busyAny || started || !ready}
            className="press min-h-[44px] rounded-lg bg-ink px-4 text-sm text-white disabled:cursor-not-allowed disabled:opacity-40">
            {running ? '正在识别…' : `开始识别${pages.length ? `（${pages.length} 页）` : ''}`}
          </button>
          {running && <button type="button" data-testid="struct-cancel" onClick={() => noteStructJob.cancel()}
            className="press min-h-[44px] rounded-lg border border-line px-4 text-sm text-ink">取消</button>}
          {started && !busyAny && <button type="button" data-testid="struct-reset" onClick={() => { setViewing(null); noteStructJob.reset(); }}
            className="press min-h-[44px] rounded-lg border border-line px-4 text-sm text-ink">重新选择</button>}
        </div>
        {!ready && <p data-testid="struct-no-model" className="mt-2 text-xs text-danger">还没配置视觉模型，请先到「设置 → AI」填写接口、密钥和能看图的模型。</p>}
        {started && total > 0 && <p data-testid="struct-progress" className="mt-3 text-sm text-ink">
          {running ? `已完成 ${settled} / ${total} 页 · 已用 ${formatDuration(elapsed)}` : `识别完成：${settled} / ${total} 页 · 用时 ${formatDuration(elapsed)}`}
        </p>}
        {running && <p data-testid="struct-leave-note" className="mt-1 text-xs text-mute">可以切到别的页面，识别会在后台继续；关闭应用会中断。</p>}
      </div>

      {error && <div role="alert" data-testid="struct-error" className="mt-4 whitespace-pre-line rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger">{error}</div>}
      {visionProblem && <div role="alert" data-testid="struct-vision-hint" className="mt-4 rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger">{VISION_UNSUPPORTED_TEXT}</div>}
      {notice && <div data-testid="struct-notice" className="mt-4 rounded-lg border border-line bg-page p-3 text-sm text-ink">{notice}</div>}

      {finished && !error && <div data-testid="struct-summary" className="mt-5 rounded-xl border border-success/30 bg-success-soft p-4 text-sm text-ink">
        <div className="flex items-start gap-2 font-medium"><CheckCircle2 size={19} className="mt-0.5 shrink-0" />
          <span data-testid="struct-summary-text">{undone ? '这一批已撤回，库里没有留下这批内容。' : summaryText(ingested, pendingCount)}</span></div>
        {notes.map(text => <p key={text} data-testid="struct-note-line" className="mt-2 text-xs text-mute">{text}</p>)}
        {!undone && <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" data-testid="struct-undo" onClick={undo} disabled={busyAny}
            className="press inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-line bg-page px-4 text-sm text-ink disabled:opacity-40">
            <Undo2 size={16} />{busy ? '正在撤回…' : '撤回这一批'}</button>
          <button type="button" data-testid="struct-ai-check" onClick={() => { setError(''); void openBatchCheck().then(reason => { if (reason) setError(reason); }); }} disabled={busyAny}
            className="press inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-line bg-page px-4 text-sm text-ink disabled:opacity-40">
            <Sparkles size={16} />和 AI 核对这一批</button>
        </div>}
      </div>}

      {finished && !undone && review.length > 0 && <div className="mt-5" data-testid="struct-review">
        <h3 className="mb-3 font-medium text-ink">需要你看一下（{pendingCount} 条还没处理）</h3>
        <div className="space-y-3">
          {review.map((entry, index) => {
            const item = entry.item;
            const done = entry.decision;
            return <article key={entry.id} data-testid={`struct-review-${index}`} data-decision={done ?? ''}
              className={`rounded-xl border p-3 ${done ? 'border-line bg-shade opacity-70' : 'border-clay/60 bg-clay-soft'}`}>
              <p data-testid={`struct-review-reason-${index}`} className="flex items-start gap-1 text-xs text-clay">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />拿不准：{entry.reason || '模型没说原因，请核对'}
              </p>
              {item?.kind === 'fix' || item?.kind === 'rule' ? <div className="mt-2 grid min-w-0 gap-3 sm:grid-cols-3">
                <label className={`min-w-0 text-xs text-mute ${item.kind === 'rule' ? 'sm:col-span-3' : ''}`}>{item.kind === 'rule' ? '规矩（原话）' : '原来写的'}
                  <input data-testid={`struct-review-word-${index}`} value={item.word} maxLength={600} disabled={!!done || busy}
                    onChange={event => noteStructJob.editEntry(entry.id, { word: event.target.value })}
                    className="mt-1 w-full min-w-0 rounded-lg border border-line bg-page px-3 py-2 text-sm text-ink" />
                </label>
                {item.kind === 'fix' && <label className="min-w-0 text-xs text-mute">改成的
                  <input data-testid={`struct-review-revised-${index}`} value={item.glossEn} maxLength={600} disabled={!!done || busy}
                    onChange={event => noteStructJob.editEntry(entry.id, { glossEn: event.target.value })}
                    className="mt-1 w-full min-w-0 rounded-lg border border-line bg-page px-3 py-2 text-sm text-ink" />
                </label>}
                {item.kind === 'fix' && <label className="min-w-0 text-xs text-mute">原因（可不填）
                  <input data-testid={`struct-review-gloss-${index}`} value={item.glossZh} maxLength={300} disabled={!!done || busy}
                    onChange={event => noteStructJob.editEntry(entry.id, { glossZh: event.target.value })}
                    className="mt-1 w-full min-w-0 rounded-lg border border-line bg-page px-3 py-2 text-sm text-ink" />
                </label>}
              </div> : item ? <div className="mt-2 grid min-w-0 gap-3 sm:grid-cols-2">
                <label className="min-w-0 text-xs text-mute">词
                  <input data-testid={`struct-review-word-${index}`} value={item.word} maxLength={200} disabled={!!done || busy}
                    onChange={event => noteStructJob.editEntry(entry.id, { word: event.target.value })}
                    className="mt-1 w-full min-w-0 rounded-lg border border-line bg-page px-3 py-2 text-sm text-ink" />
                </label>
                <label className="min-w-0 text-xs text-mute">中文
                  <input data-testid={`struct-review-gloss-${index}`} value={item.glossZh} maxLength={300} disabled={!!done || busy}
                    onChange={event => noteStructJob.editEntry(entry.id, { glossZh: event.target.value })}
                    className="mt-1 w-full min-w-0 rounded-lg border border-line bg-page px-3 py-2 text-sm text-ink" />
                </label>
                <details className="min-w-0 text-xs text-faint sm:col-span-2">
                  <summary className="cursor-pointer py-1">语体（一般不用填）</summary>
                  <select data-testid={`struct-review-register-${index}`} aria-label="语体" value={item.register} disabled={!!done || busy}
                    onChange={event => noteStructJob.editEntry(entry.id, { register: event.target.value as NoteRegister })}
                    className="mt-1 min-w-0 rounded-lg border border-line bg-page px-3 py-2 text-sm text-ink">
                    {REGISTER_OPTIONS.map(option => <option key={option} value={option}>{option || '（没标）'}</option>)}
                  </select>
                </details>
              </div> : <p className="mt-2 text-sm text-ink">{entry.groups.map(group => `${group.kind}：${group.members.map(member => member.word).join(' / ')}`).join('；')}</p>}
              {item && entry.groups.length > 0 && <p className="mt-2 text-xs text-mute">带 {entry.groups.map(group => `${group.kind}：${group.members.map(member => member.word).join(' / ')}`).join('；')}</p>}
              {entry.groups.map((group, g) => group.kind !== '近义' ? null : <fieldset key={g} className="mt-2 min-w-0" data-testid={`struct-review-roles-${index}`}>
                <legend className="text-xs text-mute">近义组里谁是升级词（想换上去的词）、谁是原说法</legend>
                <div className="mt-1 flex flex-wrap gap-2">
                  {group.members.map((member, m) => <label key={member.word_key} className="flex min-w-0 max-w-full items-center gap-1.5 text-sm text-ink">
                    <span className="min-w-0 break-words">{member.word}</span>
                    <select data-testid={`struct-review-role-${index}-${g}-${m}`} aria-label={`${member.word} 是升级词还是原说法`} value={member.role ?? ''} disabled={!!done || busy}
                      onChange={event => noteStructJob.editRole(entry.id, g, m, event.target.value as NoteRole)}
                      className="min-h-[44px] rounded-lg border border-line bg-page pl-2 pr-8 text-sm text-ink">
                      {ROLE_OPTIONS.map(option => <option key={option} value={option}>{option || '（没标）'}</option>)}
                    </select>
                  </label>)}
                </div>
              </fieldset>)}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {!done && <button type="button" data-testid={`struct-review-confirm-${index}`} onClick={() => confirm(entry.id)} disabled={busy}
                  className="press min-h-[44px] rounded-lg bg-ink px-4 text-sm text-white disabled:opacity-40">确认入库</button>}
                {!done && <button type="button" data-testid={`struct-review-discard-${index}`} onClick={() => noteStructJob.discardEntry(entry.id)} disabled={busy}
                  className="press min-h-[44px] rounded-lg border border-line px-4 text-sm text-ink disabled:opacity-40">丢弃</button>}
                {done && <span data-testid={`struct-review-done-${index}`} className="text-xs text-ink">{done === 'confirmed' ? '已确认入库' : '已丢弃'}</span>}
                <button type="button" data-testid={`struct-review-source-${index}`} onClick={() => setViewing(entry)}
                  className="press min-h-[44px] rounded-lg border border-line px-4 text-sm text-ink">看原笔记</button>
              </div>
            </article>;
          })}
        </div>
      </div>}

      {finished && !undone && headwords.length > 0 && <div className="mt-5" data-testid="struct-headwords">
        <h3 className="mb-2 font-medium text-ink">笔记里只写了词（{headwords.length} 个，已按冷库入库）</h3>
        <p className="text-xs text-mute">这些词笔记里没写内容，已放进冷库；以后补了内容再录一次会自动补全。</p>
        <p data-testid="struct-headword-list" className="mt-2 text-sm text-ink">{headwords.map(entry => entry.item?.word).filter(Boolean).join('、')}</p>
      </div>}

      {viewing && <SourceViewer entry={viewing} memory={pageOf(viewing)} file={fileOf(viewing)} onClose={() => setViewing(null)} />}
      {habitsOpen && <NoteHabitsDialog onClose={() => setHabitsOpen(false)} />}
    </section>
  );
}
