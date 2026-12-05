// 116 的两种 AI 请求（纯函数：挑哪些词、提示词、解析回复）：
// 1) 批量替换提醒（顺带 2–3 个常见近义词）；2) 易混组「让 AI 说说区别」。
// 建任务和写库在 noteAiTask.ts / noteAiSave.ts。

import { normalizeText } from './text';
import { chineseOf, isUpgradeWithPlain, plainWords } from './noteView';
import type { GroupInfo, NoteInfo, NoteStruct } from './noteView';

export const USAGE_TIP_KIND = 'note-usage-tip';
export const DIFF_NOTE_KIND = 'note-diff';
export const TIP_BATCH_MAX = 30;
/** 提示词要求不超过 40 字；模型略超一点也收，超过这个数当没给。 */
const TIP_KEEP_MAX = 60;

export interface TipTarget { id: string; word: string; pos: string; chinese: string; plain: string[] }
export interface UsageTipArgs { items: TipTarget[] }
export interface TipResult { itemId: string; usageTip: string; extraSynonyms: string[] }
export interface UsageTipRecord { tips: TipResult[]; error?: string; saved?: boolean; saveError?: string }

export const toTipTarget = (struct: NoteStruct, item: NoteInfo): TipTarget => ({
  id: item.id, word: item.word, pos: item.pos, chinese: chineseOf(item), plain: plainWords(struct, item.word),
});

/** 还缺替换提醒的词：在某个近义组里是升级词、同组有原说法。batchId 给了就只看那一批录入的。 */
export function tipTargets(struct: NoteStruct, batchId?: string): TipTarget[] {
  return struct.items
    .filter(item => !item.usageTip.trim() && (!batchId || item.batchId === batchId) && isUpgradeWithPlain(struct, item.word))
    .map(item => toTipTarget(struct, item));
}

export function buildTipPrompt(items: readonly TipTarget[]): string {
  return `你在帮中国大学生用学术英语写作。下面每一项是学生笔记里记下的一个想换上去的英文词（word），以及它要替换掉的原说法（plain）。
对每个词给出：
- usage_tip：不超过 40 个汉字的中文，只写「拿它替换原说法时最容易错的那一点」，例如及物还是不及物、介词搭配、语体、褒贬色彩。不要重复中文意思，不要罗列多条。
- synonyms：2 到 3 个意思相近的常见英文词，不能和 word、plain 里的词重复。

只返回一个 JSON 对象，不要用 Markdown 代码块，格式严格为：
{"items":[{"id":"...","usage_tip":"...","synonyms":["...","..."]}]}

Items:
${JSON.stringify(items.map(({ id, word, pos, chinese, plain }) => ({ id, word, pos, chinese, plain })))}`;
}

const parseObject = (content: string, shape: string): Record<string, unknown> => {
  const fenced = content.match(/^\s*```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?\s*```\s*$/i);
  let value: unknown;
  try { value = JSON.parse(fenced ? fenced[1] : content); } catch { value = null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`模型返回格式不正确：需要 ${shape}。`);
  return value as Record<string, unknown>;
};

export function parseTips(items: readonly TipTarget[], content: string): TipResult[] {
  const shape = '{"items":[{"id":"…","usage_tip":"…","synonyms":[]}]}';
  const list = parseObject(content, shape).items;
  if (!Array.isArray(list)) throw new Error(`模型返回格式不正确：需要 ${shape}。`);
  const byId = new Map(items.map(item => [item.id, item]));
  const out: TipResult[] = [];
  const done = new Set<string>();
  for (const entry of list) {
    const raw = (entry ?? {}) as Record<string, unknown>;
    const target = typeof raw.id === 'string' ? byId.get(raw.id) : undefined;
    if (!target || done.has(target.id)) continue;
    const text = typeof raw.usage_tip === 'string' ? raw.usage_tip.replace(/\s+/g, ' ').trim() : '';
    const usageTip = [...text].length <= TIP_KEEP_MAX ? text : '';
    const known = new Set([target.word, ...target.plain].map(normalizeText));
    const extraSynonyms: string[] = [];
    for (const word of Array.isArray(raw.synonyms) ? raw.synonyms : []) {
      if (typeof word !== 'string') continue;
      const clean = word.trim();
      if (!clean || clean.length > 40 || !/^[a-z][a-z '-]*$/i.test(clean) || known.has(normalizeText(clean))) continue;
      known.add(normalizeText(clean));
      extraSynonyms.push(clean);
    }
    if (!usageTip && extraSynonyms.length === 0) continue;
    done.add(target.id);
    out.push({ itemId: target.id, usageTip, extraSynonyms: extraSynonyms.slice(0, 3) });
  }
  if (!out.some(tip => tip.usageTip)) throw new Error('模型没给出可用的替换提醒，请重试。');
  return out;
}

export function parseTipRecord(args: UsageTipArgs, content: string): UsageTipRecord {
  try { return { tips: parseTips(args.items, content) }; }
  catch (error) { return { tips: [], error: error instanceof Error ? error.message : String(error) }; }
}

// ---------- 易混词的区别 ----------

export interface DiffArgs { groupId: string; words: { word: string; chinese: string }[] }
export interface DiffRecord { diffNote: string; error?: string; saved?: boolean; saveError?: string }

export const diffArgs = (struct: NoteStruct, group: GroupInfo, chineseFallback: (word: string) => string = () => ''): DiffArgs => ({
  groupId: group.id,
  words: group.members.map(m => ({ word: m.word, chinese: chineseOf(struct.itemByKey.get(m.key)) || chineseFallback(m.word) })),
});

export function buildDiffPrompt(args: DiffArgs): string {
  return `下面是学生容易混淆的几个英文词。用中文大白话说清它们的区别：各自什么时候用、最容易搞错的一点。总共不超过 120 个汉字。
只返回一个 JSON 对象，不要用 Markdown 代码块，格式严格为：{"diff":"..."}

Words:
${JSON.stringify(args.words)}`;
}

export function parseDiffRecord(_args: DiffArgs, content: string): DiffRecord {
  try {
    const diff = parseObject(content, '{"diff":"…"}').diff;
    const text = typeof diff === 'string' ? diff.trim() : '';
    if (!text || [...text].length > 600) throw new Error('模型没给出可用的区别说明，请重试。');
    return { diffNote: text };
  } catch (error) {
    return { diffNote: '', error: error instanceof Error ? error.message : String(error) };
  }
}
