// 115 笔记结构识别任务：放在页面外面的单例（切页面不中断）。
// 流程：逐页识别（模型返回结构）→ 整理成入库计划 → 有把握的 / 只有词头的直接写库 → 拿不准的留在列表里等用户看 → 可整批撤回。
// 依赖（识别、存原图、写库、撤回、时钟）都能注入，单元测试用假的。
import { recognizeImageWith, type InboxImage, type RecognizeHooks } from './inbox';
import { NOTE_CONCURRENCY, runPool } from './noteImport';
import type { NotePage } from './noteMedia';
import type { PageState } from './noteJob';
import {
  addIngestResults,
  buildNotePlan,
  normalizeKey,
  parseNoteStructResponse,
  subtractIngestResults,
  toIngestRequest,
  type NoteIngestRequest,
  type NoteIngestResult,
  type NotePlan,
  type NoteRegister,
  type NoteRole,
  type NoteStructPage,
  type NoteUndoResult,
  type PlanEntry,
  type PlanPageInput,
} from './noteStruct';
import { getAIConfig, getEndpoint } from '../aiConfig';
import { buildHabitPrompt, habitLimitNotice, type NoteHabit } from './noteHabits';

export interface NoteStructState {
  pages: NotePage[];
  states: Record<string, PageState>;
  started: boolean;
  running: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  model: string;
  batchId: string;
  /** 页 id → 本机保存的原图文件名 */
  pageFiles: Record<string, string>;
  plan: PlanEntry[];
  notes: string[];
  /** 已写进库的累计结果（自动入库 + 用户确认的） */
  ingested: NoteIngestResult | null;
  undone: NoteUndoResult | null;
  busy: boolean;
  error: string;
  notice: string;
  viewing: boolean;
}

export const emptyStructState = (): NoteStructState => ({
  pages: [], states: {}, started: false, running: false, startedAt: null, finishedAt: null, model: '',
  batchId: '', pageFiles: {}, plan: [], notes: [], ingested: null, undone: null, busy: false, error: '', notice: '', viewing: false,
});

export type StructRecognizer = (image: InboxImage, hooks: RecognizeHooks, signal: { aborted: boolean }, prompt: string) => Promise<NoteStructPage>;

export interface NoteStructDeps {
  recognize: StructRecognizer;
  listHabits: () => Promise<NoteHabit[]>;
  savePage: (file: string, base64: string) => Promise<void>;
  ingest: (request: NoteIngestRequest) => Promise<NoteIngestResult>;
  undo: (batchId: string) => Promise<NoteUndoResult>;
  now: () => number;
  today: () => string;
  newId: () => string;
  getModel: () => string;
  modelReady: () => boolean;
  concurrency: number;
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
export const STRUCT_NO_MODEL_TEXT = '请先在设置中配置 OpenAI 兼容接口、API Key 和视觉模型。';

export const reviewEntries = (plan: PlanEntry[]): PlanEntry[] => plan.filter(entry => entry.level === 'review');
export const headwordEntries = (plan: PlanEntry[]): PlanEntry[] => plan.filter(entry => entry.level === 'headword');
/** 还在等用户决定的「拿不准」条目数 */
export const pendingReviewCount = (plan: PlanEntry[]): number => reviewEntries(plan).filter(entry => !entry.decision).length;

export const createNoteStructJob = (deps: NoteStructDeps) => {
  let state: NoteStructState = emptyStructState();
  const listeners = new Set<() => void>();
  let runId = 0;
  let signal = { aborted: false };
  const results = new Map<string, { page: number; label: string; result: NoteStructPage }>();

  const emit = () => listeners.forEach(fn => fn());
  const set = (patch: Partial<NoteStructState> | ((current: NoteStructState) => Partial<NoteStructState>)) => {
    state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
    emit();
  };
  const setPage = (id: string, patch: Partial<PageState>) => {
    const current = state.states[id] ?? { stage: 'pending' as const, stageSince: deps.now() };
    const next: PageState = { ...current, ...patch };
    if (patch.stage && patch.stage !== current.stage) next.stageSince = deps.now();
    set({ states: { ...state.states, [id]: next } });
  };

  const processPage = async (page: NotePage, number: number, myRun: number, prompt: string) => {
    const live = () => myRun === runId && !signal.aborted;
    setPage(page.id, { stage: 'preparing', error: undefined, startedAt: deps.now(), endedAt: undefined });
    try {
      // 原图先存本机（不同步）；存不下来只丢「看原笔记」，不影响识别。
      const file = `${deps.newId()}.jpg`.replace(/[^A-Za-z0-9._-]/g, '');
      // 存原图和识别同时进行（不让存盘拖慢请求）；识别结束后再等它写完。
      const saving = deps.savePage(file, page.base64)
        .then(() => { if (live()) set(current => ({ pageFiles: { ...current.pageFiles, [page.id]: file } })); })
        .catch(() => { /* 看原笔记会提示没有原图 */ });
      const result = await deps.recognize({ base64: page.base64, mimeType: page.mimeType }, {
        onStage: stage => { if (live()) setPage(page.id, { stage }); },
        onChars: chars => { if (live()) setPage(page.id, { stage: 'streaming', chars, streamed: true }); },
      }, signal, prompt);
      await saving;
      if (!live()) { setPage(page.id, { stage: 'cancelled', endedAt: deps.now() }); return; }
      results.set(page.id, { page: number, label: page.label, result });
      setPage(page.id, { stage: 'done', words: result.items.length + (result.fixes?.length ?? 0) + (result.rules?.length ?? 0), endedAt: deps.now() });
    } catch (reason) {
      if (!live()) { setPage(page.id, { stage: 'cancelled', endedAt: deps.now() }); return; }
      setPage(page.id, { stage: 'failed', error: errorText(reason), endedAt: deps.now() });
    }
  };

  const writeEntries = async (entries: PlanEntry[]): Promise<NoteIngestResult | null> => {
    if (entries.length === 0) return null;
    const request = toIngestRequest(state.batchId, deps.today(), entries);
    if (request.items.length === 0 && request.groups.length === 0) return null;
    return deps.ingest(request);
  };

  const finish = async (myRun: number) => {
    if (myRun !== runId) return;
    const inputs: PlanPageInput[] = state.pages.flatMap(page => {
      const hit = results.get(page.id);
      return hit ? [{ page: hit.page, label: hit.label, file: state.pageFiles[page.id] ?? '', result: hit.result }] : [];
    });
    const plan: NotePlan = buildNotePlan(inputs, deps.newId);
    set({ plan: plan.entries, notes: plan.notes });
    const wasCancelled = signal.aborted;
    const failed = state.pages.filter(page => state.states[page.id]?.stage === 'failed').length;
    try {
      const sure = plan.entries.filter(entry => entry.level !== 'review');
      const saved = await writeEntries(sure);
      if (myRun !== runId) return;
      set({
        running: false, finishedAt: deps.now(), ingested: saved,
        notice: [state.notice, wasCancelled ? '已取消。已识别的页已按下面的结果入库。' : failed ? `有 ${failed} 页识别失败；重新选择文件再录一次即可，已录过的不会重复入库。` : ''].filter(Boolean).join(' '),
      });
    } catch (reason) {
      if (myRun === runId) set({ running: false, finishedAt: deps.now(), error: `入库失败，这一步没有写入任何内容：${errorText(reason)}` });
    }
  };

  const updateEntry = (id: string, fn: (entry: PlanEntry) => PlanEntry) =>
    set(current => ({ plan: current.plan.map(entry => entry.id === id ? fn(entry) : entry) }));

  return {
    getState: () => state,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    set,
    concurrency: deps.concurrency,

    addPages(added: NotePage[]) {
      if (state.started || state.running || added.length === 0) return;
      const fresh = Object.fromEntries(added.map(page => [page.id, { stage: 'pending', stageSince: deps.now() } as PageState]));
      set(current => ({ pages: [...current.pages, ...added], states: { ...current.states, ...fresh } }));
    },
    removePage(id: string) {
      if (state.started || state.running) return;
      const { [id]: _gone, ...rest } = state.states;
      set(current => ({ pages: current.pages.filter(page => page.id !== id), states: rest }));
    },

    async start() {
      if (state.running || state.pages.length === 0) return;
      if (!deps.modelReady()) { set({ error: STRUCT_NO_MODEL_TEXT }); return; }
      const myRun = ++runId;
      signal = { aborted: false };
      results.clear();
      const pages = state.pages;
      set({
        started: true, running: true, startedAt: deps.now(), finishedAt: null, model: deps.getModel(),
        batchId: `batch-${deps.newId()}`, pageFiles: {}, plan: [], notes: [], ingested: null, undone: null, error: '', notice: '',
        states: Object.fromEntries(pages.map(page => [page.id, { stage: 'pending', stageSince: deps.now() } as PageState])),
      });
      try {
        const habits = buildHabitPrompt(await deps.listHabits());
        if (myRun !== runId) return;
        const notice = habitLimitNotice(habits);
        if (notice) set({ notice });
        await runPool(pages, deps.concurrency, async (page, index) => { await processPage(page, index + 1, myRun, habits.prompt); }, signal);
        await finish(myRun);
      } catch (reason) {
        if (myRun === runId) set({ error: errorText(reason), running: false, finishedAt: deps.now() });
      }
    },

    cancel() {
      if (!state.running) return;
      signal.aborted = true;
    },

    /** 改拿不准条目的字（词、中文释义、语体）；只改计划里的内容，点「确认」才写库。改词时关系组里的这个词一起改，分工才对得上。 */
    editEntry(id: string, patch: { word?: string; glossZh?: string; glossEn?: string; register?: NoteRegister }) {
      updateEntry(id, entry => {
        if (!entry.item) return entry;
        const item = { ...entry.item, ...patch };
        if (patch.word === undefined) return { ...entry, item };
        const before = normalizeKey(entry.item.word);
        const groups = entry.groups.map(group => {
          const at = group.members.findIndex(member => member.word_key === before);
          return at < 0 ? group : { ...group, members: group.members.map((member, i) => i === at ? { ...member, word: item.word, word_key: normalizeKey(item.word) } : member) };
        });
        return { ...entry, item, groups };
      });
    },

    /** 改拿不准条目的近义组里某个成员是升级词还是原说法；同样点「确认」才写库。 */
    editRole(id: string, groupIndex: number, memberIndex: number, role: NoteRole) {
      updateEntry(id, entry => ({
        ...entry,
        groups: entry.groups.map((group, g) => g !== groupIndex ? group
          : { ...group, members: group.members.map((member, m) => m !== memberIndex ? member : { ...member, role }) }),
      }));
    },

    /** 确认一条拿不准的条目：和有把握的同一批写库（撤回时一起撤）。 */
    async confirmEntry(id: string) {
      const entry = state.plan.find(item => item.id === id);
      if (!entry || entry.decision || state.busy || state.undone) return;
      if (entry.item && !entry.item.word.trim()) { set({ error: '词不能是空的，请先填写或丢弃。' }); return; }
      if (entry.item?.kind === 'fix' && !entry.item.glossEn.trim()) { set({ error: '请先填上「改成的」，或丢弃这条。' }); return; }
      set({ busy: true, error: '' });
      try {
        const saved = await writeEntries([entry]);
        set(current => ({ busy: false, ingested: saved ? addIngestResults(current.ingested, saved) : current.ingested }));
        updateEntry(id, item => ({ ...item, decision: 'confirmed' }));
      } catch (reason) {
        set({ busy: false, error: `确认入库失败，这一条没有写入：${errorText(reason)}` });
      }
    },

    discardEntry(id: string) {
      updateEntry(id, entry => entry.decision ? entry : { ...entry, decision: 'discarded' });
    },

    /** 124：和 AI 核对时对某条计划项做了确认 / 丢弃 / 撤销：换掉这一条，入库数跟着加减。 */
    putEntry(entry: PlanEntry, delta: NoteIngestResult | null, sign: 1 | -1) {
      set(current => ({
        plan: current.plan.map(item => item.id === entry.id ? entry : item),
        ingested: !delta ? current.ingested : sign > 0 ? addIngestResults(current.ingested, delta) : subtractIngestResults(current.ingested, delta),
      }));
    },

    /** 整批撤回：这批写进库的笔记条目、关系组和新建的复习词全部去掉。 */
    async undoBatch() {
      if (!state.batchId || state.undone || state.busy || state.running) return;
      set({ busy: true, error: '' });
      try {
        const undone = await deps.undo(state.batchId);
        set({ busy: false, undone, notice: `已撤回这一批：笔记条目 ${undone.items} 条、关系 ${undone.groups} 组、复习词 ${undone.words} 个。` });
      } catch (reason) {
        set({ busy: false, error: `撤回失败：${errorText(reason)}` });
      }
    },

    reset() {
      if (state.running) signal.aborted = true;
      runId++;
      results.clear();
      set({ ...emptyStructState(), viewing: state.viewing });
    },
    setViewing(viewing: boolean) { if (state.viewing !== viewing) set({ viewing }); },
  };
};

export type NoteStructJob = ReturnType<typeof createNoteStructJob>;

const today = (): string => {
  const date = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/** 真实环境用的单例（api 懒加载，单元测试不碰 Tauri）。 */
export const noteStructJob: NoteStructJob = createNoteStructJob({
  recognize: (image, hooks, signal, prompt) => recognizeImageWith(image, prompt, parseNoteStructResponse, { hooks, signal, timeoutMs: 600_000 }),
  listHabits: async () => { const { noteStructApi } = await import('./api'); return noteStructApi.habitList(); },
  savePage: async (file, base64) => { const { noteStructApi } = await import('./api'); await noteStructApi.pageSave(file, base64); },
  ingest: async request => { const { noteStructApi } = await import('./api'); return noteStructApi.ingest(request); },
  undo: async batchId => { const { noteStructApi } = await import('./api'); return noteStructApi.undo(batchId); },
  now: () => Date.now(),
  today,
  newId: () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  getModel: () => getAIConfig().model.trim(),
  modelReady: () => !!getEndpoint() && !!getAIConfig().model.trim(),
  concurrency: NOTE_CONCURRENCY,
});
