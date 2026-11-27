import { normalizeText } from './library';
import { usesTarget } from './examples';
import type { ExampleSense, GeneratedExample } from './examples';

/**
 * 106 趁热造个句：考察结束后，一次请求给这一轮所有词各写 1 句例句（不是每个词一个请求）。
 * 纯函数放这里（提示词、解析）；建任务在 exampleBatchTask.ts。只发词、词性、释义，不发笔记、备注、答案。
 */

/** 任务来源种类；source.ref 是这一轮的编号（每次进结果页一个）。 */
export const EXAMPLE_BATCH_KIND = 'example-batch';

export interface BatchItem {
  /** 词的 id（复习库里的 wordId），解析时按它对应回词 */
  id: string;
  word: string;
  sense: ExampleSense;
}

export interface ExampleBatchArgs { items: BatchItem[] }

export interface ExampleBatchRecord {
  /** 按词 id 放的例句；模型没给出（或没用上目标词）的词不在里面 */
  sentences: Record<string, GeneratedExample>;
  /** 整个回复没法用时的中文说明 */
  error?: string;
}

const MAX_FIELD = 600;

export function buildBatchPrompt(items: readonly BatchItem[]): string {
  const list = items.map(({ id, word, sense }) => ({
    id,
    target: word.trim(),
    pos: sense.pos || undefined,
    meaning: sense.english || undefined,
    chinese: sense.chinese || undefined,
  }));
  return `You write example sentences for a Chinese university student learning academic English (EAP).

For EACH word in the list below, write exactly ONE natural English example sentence that uses the target expression.
- Use the target in the sense given by "meaning" / "chinese" (if provided) and only in that sense.
- Each sentence: 10-25 words, set in an academic or campus situation (lectures, essays, research, group projects, student life).
- Use the target at least once, in whatever grammatical form fits. Use only common, well-attested collocations.
- "collocation": the collocation or structure the sentence shows. "chinese": a short, natural Chinese translation of the sentence.
- Keep each "id" exactly as given.

Words:
${JSON.stringify(list, null, 2)}

Return only one JSON object, no Markdown, exactly in this shape:
{"items":[{"id":"...","sentence":"...","collocation":"...","chinese":"..."}]}`;
}

const malformed = () => new Error('模型返回格式不正确：需要 {"items":[{"id":"…","sentence":"…","collocation":"…","chinese":"…"}]}。');

/** 解析批量回复：格式不对抛中文错误；单个词缺了 / 没用上目标词只是不进 sentences。 */
export function parseBatchExamples(items: readonly BatchItem[], content: string): Record<string, GeneratedExample> {
  const fenced = content.match(/^\s*```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?\s*```\s*$/i);
  let value: unknown;
  try { value = JSON.parse(fenced ? fenced[1] : content); } catch { throw malformed(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw malformed();
  const list = (value as { items?: unknown }).items;
  if (!Array.isArray(list) || list.length === 0 || list.length > 50) throw malformed();
  const byId = new Map(items.map(item => [item.id, item]));
  const sentences: Record<string, GeneratedExample> = {};
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw malformed();
    const raw = entry as Record<string, unknown>;
    const item = typeof raw.id === 'string' ? byId.get(raw.id) : undefined;
    if (!item || sentences[item.id]) continue;
    const field = (key: string): string => {
      const text = raw[key] ?? '';
      return typeof text === 'string' && text.length <= MAX_FIELD ? text.replace(/\s+/g, ' ').trim() : '';
    };
    const sentence = field('sentence');
    if (!sentence || !usesTarget(sentence, item.word)) continue;
    sentences[item.id] = { sentence, collocation: field('collocation'), chinese: field('chinese') };
  }
  if (Object.keys(sentences).length === 0) throw new Error('模型给的例句都没用上对应的词，请再试一次。');
  return sentences;
}

/** 任务结果解析（按 resultKind 登记在 utils/aiTasks/index.ts，重启后重试也走这里）；解析失败记成一句错误，界面照样显示。 */
export function parseExampleBatchRecord(args: ExampleBatchArgs, content: string): ExampleBatchRecord {
  try {
    return { sentences: parseBatchExamples(args.items, content) };
  } catch (error) {
    return { sentences: {}, error: error instanceof Error ? error.message : String(error) };
  }
}

/** 这个例句是不是已经存过（按规范化的句子比）。 */
export const sameSentence = (a: string, b: string) => normalizeText(a) === normalizeText(b);
