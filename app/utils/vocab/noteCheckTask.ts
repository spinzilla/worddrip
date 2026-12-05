// 124 和 AI 核对笔记：接 AI 任务中心、词库和录笔记面板。纯逻辑在 noteCheck.ts。
import { aiTasks, type AiTask } from '../aiTasks';
import { aiPanelState } from '../../components/ai/panelState';
import { noteStructApi } from './api';
import { notifyVocabChanged } from './manualAdd';
import {
  addAliases, applyChange, batchAliases, buildView, composeMessage, NOTE_CHECK_KIND, pageNoOfLabel, revertChange, wordAliases,
  type Aliases, type ChangeDeps, type ChangeUndo, type CheckPage, type CheckScope, type NoteChange,
} from './noteCheck';
import { noteStructJob } from './noteStructJob';
import type { PlanEntry } from './noteStruct';

export interface ChangeState {
  status: 'applied' | 'dismissed' | 'undone';
  undo?: ChangeUndo;
  /** 125：习惯卡片确认时用户改过的最终文字（重开小窗后照这句显示） */
  text?: string;
}

export interface CheckData {
  scope: CheckScope;
  aliases: Aliases;
  pages: CheckPage[];
  /** 第一问时发出去的各行（之后只发和它不一样的） */
  initial: Record<string, string> | null;
  /** 键是 `回复序号:改动序号` */
  states: Record<string, ChangeState>;
  intro: string;
}

export const checkData = (task: AiTask): CheckData | null => (task.source.kind === NOTE_CHECK_KIND && task.data ? task.data as CheckData : null);

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const planFor = (scope: CheckScope): PlanEntry[] => {
  const job = noteStructJob.getState();
  return scope.type === 'batch' && job.batchId === scope.batchId && !job.undone ? job.plan : [];
};

function openChat(title: string, ref: string, data: CheckData): string {
  // 同一处点了几次但一句话都没说的空对话，只留新的这个。
  for (const old of aiTasks.findBySource({ kind: NOTE_CHECK_KIND, ref })) if (old.messages.length === 0) aiTasks.remove(old.id);
  const outcome = aiTasks.createChat({ title, source: { kind: NOTE_CHECK_KIND, ref }, resultKind: NOTE_CHECK_KIND, data });
  if (outcome.ok === false) return outcome.reason;
  aiPanelState.reveal(outcome.task.id);
  return '';
}

/** 入口一：录完的这一批。返回出错原因，没错返回空串。 */
export async function openBatchCheck(): Promise<string> {
  try {
    const job = noteStructJob.getState();
    if (!job.batchId || job.undone) return '这一批已经不在了。';
    const pages: CheckPage[] = job.pages.map((page, index) => ({ no: index + 1, file: job.pageFiles[page.id] ?? '', label: page.label }));
    const scope: CheckScope = { type: 'batch', batchId: job.batchId };
    const aliases = batchAliases(await noteStructApi.list(), job.batchId, job.plan, pages);
    const refs = Object.values(aliases);
    if (!refs.length) return '这一批没有可以核对的内容。';
    const count = (type: string) => refs.filter(r => r.type === type).length;
    const first = job.pages[0]?.label.replace(/\s*第\s*\d+\s*页$/, '') ?? '这一批';
    return openChat(`核对笔记：${first}`, job.batchId, {
      scope, aliases, pages: pages.filter(page => page.file), initial: null, states: {},
      intro: `这一批的 ${count('item')} 条笔记、${count('group')} 个关系组${count('entry') ? `、${count('entry')} 条待确认` : ''}已经备好（第一次发送时只带文字，不带图片）。`,
    });
  } catch (reason) { return `打不开：${errorText(reason)}`; }
}

/** 入口二：词库里的一条笔记。 */
export async function openWordCheck(itemId: string): Promise<string> {
  try {
    const list = await noteStructApi.list();
    const item = list.items.find(entry => entry.id === itemId);
    if (!item) return '找不到这条笔记（可能刚被删掉）。';
    const aliases = wordAliases(list, itemId);
    // 本机有原图才记这一页（别的设备录入的没有，就不给看图按钮）。
    const local = item.sourcePage ? await noteStructApi.pageLoad(item.sourcePage).catch(() => null) : null;
    const pages = local ? [{ no: pageNoOfLabel(item.sourceLabel), file: item.sourcePage, label: item.sourceLabel }] : [];
    const groups = Object.values(aliases).filter(r => r.type === 'group').length;
    return openChat(`问 AI：${item.word}`, itemId, {
      scope: { type: 'word', itemId }, aliases, pages, initial: null, states: {},
      intro: `「${item.word}」这条笔记${groups ? `和它所在的 ${groups} 个关系组` : ''}已经备好（只带文字，不带图片）。`,
    });
  } catch (reason) { return `打不开：${errorText(reason)}`; }
}

/** 发一句话（可以附原图）。返回出错原因。 */
export async function sendNoteCheck(taskId: string, said: string, image?: CheckPage): Promise<string> {
  const task = aiTasks.getTask(taskId);
  const data = task && checkData(task);
  if (!task || !data) return '找不到这个对话。';
  try {
    const list = await noteStructApi.list();
    const { lines, known } = buildView(list, planFor(data.scope), data.aliases, data.pages);
    // 第一问发失败又改问时，上一条用户消息会被替换掉，所以「有没有发过」看有没有回复。
    const first = !data.initial || !task.messages.some(m => m.role === 'assistant');
    const asked = image
      ? `这是${image.no ? `第 ${image.no} 页` : '这一页'}的原图（${image.label}）。请看图回答我刚才的问题；要改库的话照样列改动清单。`
      : said.trim();
    if (!asked) return '问题不能为空。';
    const content = composeMessage(asked, lines, first ? null : data.initial, data.scope);
    const shown = image ? `（把${image.no ? `第 ${image.no} 页` : '这页'}图片发给了 AI）` : asked;
    const outcome = aiTasks.followUp(taskId, content, { shown, resultArgs: known, ...(image ? { images: [image.file] } : {}) });
    if (outcome.ok === false) return outcome.reason;
    if (first) aiTasks.updateData(taskId, current => ({ ...(current as CheckData), initial: lines }));
    return '';
  } catch (reason) { return `发不出去：${errorText(reason)}`; }
}

const deps: ChangeDeps = {
  apply: op => noteStructApi.applyChange(op),
  revert: snapshot => noteStructApi.revertChange(snapshot),
  saveHabit: text => noteStructApi.habitSave({ text }),
  deleteHabit: id => noteStructApi.habitDelete(id),
  review: {
    batchId: () => { const job = noteStructJob.getState(); return job.undone || job.busy ? '' : job.batchId; },
    entry: id => noteStructJob.getState().plan.find(entry => entry.id === id),
    put: (entry, ingest, sign) => noteStructJob.putEntry(entry, ingest, sign),
  },
  today: () => {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  },
};

const setState = (taskId: string, key: string, state: ChangeState | null) => aiTasks.updateData(taskId, current => {
  const data = current as CheckData;
  const states = { ...data.states };
  if (state) states[key] = state; else delete states[key];
  return { ...data, states };
});

// 改库一次只做一件：连点、全部确认和单条确认不会交叉。
let queue: Promise<unknown> = Promise.resolve();
const serial = <T,>(job: () => Promise<T>): Promise<T> => {
  const next = queue.then(job);
  queue = next.catch(() => {});
  return next;
};

/** 确认一条改动。返回出错原因。 */
export const confirmChange = (taskId: string, key: string, change: NoteChange): Promise<string> => serial(async () => {
  const task = aiTasks.getTask(taskId);
  const data = task && checkData(task);
  if (!data) return '找不到这个对话。';
  if (data.states[key]?.status === 'applied') return '';
  try {
    const batchId = data.scope.type === 'batch' ? data.scope.batchId : '';
    const undo = await applyChange(change.spec, batchId, deps);
    setState(taskId, key, change.spec.type === 'habit' ? { status: 'applied', undo, text: change.spec.text } : { status: 'applied', undo });
    // 改动新建出来的条目 / 组（拆组、确认入库）给个编号，下一问带给模型。
    if (undo.type !== 'discard' && undo.type !== 'habit') {
      const created = (table: string) => undo.snapshot.rows.filter(row => row.table === table && row.inserted).map(row => row.id);
      aiTasks.updateData(taskId, current => {
        const now = current as CheckData;
        return { ...now, aliases: addAliases(addAliases(now.aliases, 'item', created('note_item')), 'group', created('word_group')) };
      });
    }
    notifyVocabChanged();
    return '';
  } catch (reason) { return `没改成：${errorText(reason)}`; }
});

/** 撤销一条已经确认的改动。 */
export const undoChange = (taskId: string, key: string): Promise<string> => serial(async () => {
  const task = aiTasks.getTask(taskId);
  const state = task && checkData(task)?.states[key];
  if (!state?.undo || state.status !== 'applied') return '';
  try {
    await revertChange(state.undo, deps);
    setState(taskId, key, { status: 'undone' });
    notifyVocabChanged();
    return '';
  } catch (reason) { return `撤销不了：${errorText(reason)}`; }
});

export const dismissChange = (taskId: string, key: string) => { setState(taskId, key, { status: 'dismissed' }); };
export const restoreChange = (taskId: string, key: string) => { setState(taskId, key, null); };
