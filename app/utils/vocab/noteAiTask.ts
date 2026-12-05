// 116：建替换提醒 / 区别说明的 AI 任务（走任务中心：小窗里看得到、失败能重试）。
import { aiTasks, type AiTask, type CreateTaskOutcome } from '../aiTasks';
import { getAIConfig, getEndpoint } from '../aiConfig';
import { noteStructApi } from './api';
import { buildDiffPrompt, buildTipPrompt, DIFF_NOTE_KIND, TIP_BATCH_MAX, tipTargets, USAGE_TIP_KIND } from './noteAi';
import type { DiffArgs, TipTarget, UsageTipArgs } from './noteAi';
import { buildNoteStruct } from './noteView';

const NOT_CONFIGURED = '尚未配置模型：请先在「设置」填写接口地址、API Key 和模型名称。';

export const noteAiReady = (): boolean => {
  try { return !!getEndpoint() && !!getAIConfig().model.trim(); } catch { return false; }
};

const isLive = (task: AiTask) => task.status === 'running' || task.status === 'queued';

/** 正在生成中的词条 id */
export const pendingTipIds = (tasks: readonly AiTask[]): Set<string> => new Set(
  tasks.filter(task => task.resultKind === USAGE_TIP_KIND && isLive(task))
    .flatMap(task => (task.resultArgs as UsageTipArgs).items.map(item => item.id)),
);

/** 发一次批量请求（最多 30 个词；正在生成的词跳过）。没配模型时不建任务。 */
export function startUsageTips(targets: readonly TipTarget[]): CreateTaskOutcome {
  if (!noteAiReady()) return { ok: false, reason: NOT_CONFIGURED };
  const pending = pendingTipIds(aiTasks.getTasks());
  const items = targets.filter(target => !pending.has(target.id)).slice(0, TIP_BATCH_MAX);
  if (items.length === 0) return { ok: false, reason: '没有需要生成替换提醒的词。' };
  const args: UsageTipArgs = { items };
  return aiTasks.create({
    title: items.length === 1 ? `替换提醒：${items[0].word}` : `补替换提醒：${items.length} 个笔记词`,
    source: { kind: USAGE_TIP_KIND, ...(items.length === 1 ? { word: items[0].word } : {}) },
    prompt: buildTipPrompt(items),
    mode: 'task',
    resultKind: USAGE_TIP_KIND,
    resultArgs: args,
  });
}

/** 115 录入完成后自动补这一批的替换提醒（发一次请求；超出 30 个的留给词库页按钮）。失败不打扰录入。 */
export async function autoUsageTips(batchId: string): Promise<void> {
  if (!batchId || !noteAiReady()) return;
  try {
    const targets = tipTargets(buildNoteStruct(await noteStructApi.list()), batchId);
    if (targets.length) startUsageTips(targets);
  } catch { /* 词库页的按钮可以手动补 */ }
}

export function startDiffNote(args: DiffArgs): CreateTaskOutcome {
  if (!noteAiReady()) return { ok: false, reason: NOT_CONFIGURED };
  const running = aiTasks.findBySource({ kind: DIFF_NOTE_KIND, ref: args.groupId }).find(isLive);
  if (running) return { ok: true, task: running };
  return aiTasks.create({
    title: `易混辨析：${args.words.map(w => w.word).join(' / ')}`,
    source: { kind: DIFF_NOTE_KIND, ref: args.groupId },
    prompt: buildDiffPrompt(args),
    mode: 'task',
    resultKind: DIFF_NOTE_KIND,
    resultArgs: args,
  });
}
