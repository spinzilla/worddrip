import { normalizeText } from './library';
import type { ExampleSense } from './examples';

/**
 * 114 趁热造个句（原 106 的批量例句改成批量场景）：考察结束后，一次请求给这一轮所有词各出 1 句中文场景提示，
 * 让学生自己用这个词写一句。场景是练习题本身，不是例句，不含英文例句。
 * 纯函数放这里（提示词、解析）；建任务在 exampleBatchTask.ts。只发词、词性、释义，不发笔记、备注、答案。
 * （文件名沿用 106 的 exampleBatch，内容已是场景。）
 */

/** 任务来源种类；source.ref 是这一轮的编号（每次进结果页一个）。 */
export const SCENARIO_BATCH_KIND = 'scenario-batch';

export interface BatchItem {
  /** 词的 id（复习库里的 wordId），解析时按它对应回词 */
  id: string;
  word: string;
  sense: ExampleSense;
}

export interface ScenarioBatchArgs { items: BatchItem[] }

export interface ScenarioBatchRecord {
  /** 按词 id 放的场景提示；模型没给出的词不在里面（界面退回固定模板） */
  scenarios: Record<string, string>;
  /** 整个回复没法用时的中文说明 */
  error?: string;
}

const MAX_SCENARIO = 80;

/** 没配 AI、或模型没给这个词场景时用的固定提示。 */
export const fallbackScenario = (word: string) => `用 ${word.trim()} 写一句和你自己有关的话`;

export function buildScenarioPrompt(items: readonly BatchItem[]): string {
  const list = items.map(({ id, word, sense }) => ({
    id,
    target: word.trim(),
    pos: sense.pos || undefined,
    meaning: sense.english || undefined,
    chinese: sense.chinese || undefined,
  }));
  return `You design short writing-practice scenarios for a Chinese university student learning academic English (EAP).

For EACH word in the list below, write exactly ONE short scenario prompt in Chinese that invites the student to write ONE English sentence of their own using the target word.
- The prompt is a task, NOT an example: do NOT write any English sentence, and do NOT give the answer.
- The student must ALWAYS be able to answer: the prompt itself supplies the content (who / what happened), so the only challenge is saying it in English. Describe a concrete situation instead of asking about the student's own past, e.g. "用 mitigate 说：多喝水能减轻感冒带来的不适" rather than "用 mitigate 说说你写论文时的难题".
- NEVER assume the student has done or owns anything specific (written a paper, had a job, travelled abroad, kept a pet, joined a club, has a partner…). Only use situations anyone knows: weather, food, sleep, phones and apps, traffic, shopping, friends and family, school classes and exams, news, health, everyday objects.
- Keep each under 45 Chinese characters. Write the target word itself in English inside the prompt.
- The scenario must fit the sense given by "meaning" / "chinese" (if provided) and only that sense.
- Keep each "id" exactly as given.

Words:
${JSON.stringify(list, null, 2)}

Return only one JSON object, no Markdown, exactly in this shape:
{"items":[{"id":"...","scenario":"..."}]}`;
}

const malformed = () => new Error('模型返回格式不正确：需要 {"items":[{"id":"…","scenario":"…"}]}。');

/** 解析批量回复：格式不对抛中文错误；单个词缺了 / 太长只是不进 scenarios。 */
export function parseBatchScenarios(items: readonly BatchItem[], content: string): Record<string, string> {
  const fenced = content.match(/^\s*```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?\s*```\s*$/i);
  let value: unknown;
  try { value = JSON.parse(fenced ? fenced[1] : content); } catch { throw malformed(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw malformed();
  const list = (value as { items?: unknown }).items;
  if (!Array.isArray(list) || list.length === 0 || list.length > 50) throw malformed();
  const known = new Set(items.map(item => item.id));
  const scenarios: Record<string, string> = {};
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw malformed();
    const raw = entry as Record<string, unknown>;
    const id = typeof raw.id === 'string' && known.has(raw.id) ? raw.id : '';
    if (!id || scenarios[id]) continue;
    const text = typeof raw.scenario === 'string' ? raw.scenario.replace(/\s+/g, ' ').trim() : '';
    if (!text || text.length > MAX_SCENARIO) continue;
    scenarios[id] = text;
  }
  if (Object.keys(scenarios).length === 0) throw new Error('模型没给出可用的场景提示，请再试一次。');
  return scenarios;
}

/** 任务结果解析（按 resultKind 登记在 utils/aiTasks/index.ts，重启后重试也走这里）；解析失败记成一句错误，界面照样显示。 */
export function parseScenarioBatchRecord(args: ScenarioBatchArgs, content: string): ScenarioBatchRecord {
  try {
    return { scenarios: parseBatchScenarios(args.items, content) };
  } catch (error) {
    return { scenarios: {}, error: error instanceof Error ? error.message : String(error) };
  }
}

/** 这个例句是不是已经存过（按规范化的句子比）。 */
export const sameSentence = (a: string, b: string) => normalizeText(a) === normalizeText(b);
