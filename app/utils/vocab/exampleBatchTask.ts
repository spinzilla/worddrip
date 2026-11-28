import { aiTasks, type CreateTaskOutcome } from '../aiTasks';
import { getAIConfig, getEndpoint } from '../aiConfig';
import { buildScenarioPrompt, SCENARIO_BATCH_KIND } from './exampleBatch';
import type { BatchItem, ScenarioBatchArgs } from './exampleBatch';

// 114：考察结束页「趁热造个句」的批量场景提示，走 AI 任务中心（小窗里能看到、失败能重试）。

const NOT_CONFIGURED = '尚未配置模型：请先在「设置」填写接口地址、API Key 和模型名称。';

/** 建一个批量场景任务。没配模型或没有词时给出中文原因（不建任务）。 */
export function startScenarioBatch(roundId: string, items: BatchItem[]): CreateTaskOutcome {
  const endpoint = getEndpoint();
  const config = getAIConfig();
  if (!endpoint || !config.model.trim()) return { ok: false, reason: NOT_CONFIGURED };
  if (items.length === 0) return { ok: false, reason: '没有要出场景的词。' };
  const args: ScenarioBatchArgs = { items };
  return aiTasks.create({
    title: `AI 出造句场景：本轮 ${items.length} 个词`,
    source: { kind: SCENARIO_BATCH_KIND, ref: roundId },
    prompt: buildScenarioPrompt(items),
    mode: 'task',
    resultKind: SCENARIO_BATCH_KIND,
    resultArgs: args,
  });
}
