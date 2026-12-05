// 119 期末 C 部分（根据缩写笔记写技术描述）专项的纯函数：整理页面内容、语料归段落、扩写练习的提示词和解析。
// 不碰数据库、界面和网络，方便单元测试；调模型和写库在 partcTask.ts。

import type { NoteIngestRequest, NoteItemOut, NoteListResult } from './noteStruct';
import { toInfo, type NoteInfo } from './noteView';
import { normalizeText } from './text';

/** 带这个标签的笔记条目算「说明书语料」。 */
export const CORPUS_TAG = '期末语料收集';

/** 说明书段落，按写作顺序。和 Rust 的 SECTIONS 保持一致。 */
export const SECTIONS = [
  { name: '总体介绍', hint: '是什么、给谁用' },
  { name: '尺寸外观', hint: '尺寸、重量、形状、便携' },
  { name: '材料设计', hint: '材料、结构、布局' },
  { name: '功能技术', hint: '性能、连接、传感、能力' },
  { name: '优势结论', hint: '带来什么好处、适用场景' },
  { name: '衔接', hint: 'enable / ensure / allow、Thanks to …、namely 这类过渡和句式' },
] as const;

export const UNSORTED = '未归类';
export const SECTION_NAMES: string[] = SECTIONS.map(s => s.name);
export const SECTION_CHOICES: string[] = [...SECTION_NAMES, UNSORTED];
export const CLASSIFY_BATCH_MAX = 200;

export interface CorpusEntry {
  id: string;
  kind: string;
  /** 存库的段落：'' = 还没归类过 */
  section: string;
  info: NoteInfo;
}

export interface FixEntry { id: string; original: string; revised: string; reason: string; info: NoteInfo }
export interface RuleEntry { id: string; text: string; info: NoteInfo }
export interface PartCData { rules: RuleEntry[]; fixes: FixEntry[]; corpus: CorpusEntry[] }

/** 从整个笔记列表里挑出 C 部分要看的东西。两台设备各录过的同一条只留第一条。 */
export function buildPartC(list: NoteListResult): PartCData {
  const out: PartCData = { rules: [], fixes: [], corpus: [] };
  const seen = new Set<string>();
  list.items.forEach((raw: NoteItemOut, seq) => {
    if (raw.kind === 'habit') return;
    const info = toInfo(raw, seq);
    const isCorpus = raw.kind !== 'fix' && raw.kind !== 'rule' && info.tags.includes(CORPUS_TAG);
    if (raw.kind !== 'fix' && raw.kind !== 'rule' && !isCorpus) return;
    const key = `${raw.kind}|${info.key}|${raw.kind === 'fix' ? normalizeText(raw.glossEn) : ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (raw.kind === 'rule') out.rules.push({ id: raw.id, text: raw.word, info });
    else if (raw.kind === 'fix') out.fixes.push({ id: raw.id, original: raw.word, revised: raw.glossEn, reason: raw.glossZh, info });
    else out.corpus.push({ id: raw.id, kind: raw.kind, section: raw.section ?? '', info });
  });
  return out;
}

/** 页面上显示在哪一段：没归类过的和认不出的段落名都算「未归类」。 */
export const shownSection = (entry: CorpusEntry): string => SECTION_NAMES.includes(entry.section) ? entry.section : UNSORTED;

/** 按段落顺序分组，「未归类」排最后。 */
export function groupBySection(corpus: readonly CorpusEntry[]): { name: string; hint: string; entries: CorpusEntry[] }[] {
  return [...SECTIONS.map(s => ({ name: s.name as string, hint: s.hint as string })), { name: UNSORTED, hint: '还没分到段落，用每条右边的下拉框改' }]
    .map(section => ({ ...section, entries: corpus.filter(entry => shownSection(entry) === section.name) }));
}

/** 一条语料的全部文字（词 / 搭配 + 中文 + 例句），给模型看。 */
const corpusLine = (entry: CorpusEntry) => ({
  text: entry.info.word,
  ...(entry.info.glossZh ? { chinese: entry.info.glossZh } : {}),
  ...(entry.info.example ? { example: entry.info.example.slice(0, 600) } : {}),
});

// ---------- 通用解析 ----------

const parseObject = (content: string, shape: string): Record<string, unknown> => {
  const fenced = content.match(/^\s*```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?\s*```\s*$/i);
  let value: unknown;
  try { value = JSON.parse(fenced ? fenced[1] : content); } catch { value = null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`模型返回格式不正确：需要 ${shape}。`);
  return value as Record<string, unknown>;
};
const text = (value: unknown, max = 600): string => typeof value === 'string' ? value.trim().slice(0, max) : '';
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

// ---------- 语料归段落 ----------

export function buildClassifyPrompt(entries: readonly CorpusEntry[]): string {
  const items = entries.map((entry, i) => ({ id: String(i + 1), ...corpusLine(entry) }));
  return `一位中国大学生要写 150–250 词的产品技术描述（项目说明书）。下面是学生自己收集的词、搭配和句子。请判断每一条最适合用在说明书的哪个段落。

段落只能是这六个名字之一（原样照抄中文名）：
${SECTIONS.map(s => `- ${s.name}：${s.hint}`).join('\n')}

规则：
- 按这条表达「拿来写什么」判断，有 example 时以例句的内容为主。
- enable / ensure / allow、Thanks to …、namely 这类本身是过渡或句式骨架的归「衔接」；如果是一整句有明确话题的话（比如在讲布局），按话题归段落。
- 实在判断不了的，section 写 "未归类"，不要硬猜。
- 每个 id 都要回一条。

只返回一个 JSON 对象，不要用 Markdown 代码块，格式严格为：{"items":[{"id":"1","section":"总体介绍"}]}

Items:
${JSON.stringify(items)}`;
}

export interface ClassifyResult { assign: { itemId: string; section: string }[]; warnings: string[] }

/** 每个送去归类的条目都有结果：模型漏掉的、给了不存在段落名的，都放「未归类」（后者另记一条警告）。 */
export function parseClassify(entries: readonly CorpusEntry[], content: string): ClassifyResult {
  const shape = '{"items":[{"id":"1","section":"总体介绍"}]}';
  const list = parseObject(content, shape).items;
  if (!Array.isArray(list)) throw new Error(`模型返回格式不正确：需要 ${shape}。`);
  const given = new Map<number, string>();
  const warnings: string[] = [];
  for (const raw of list) {
    const row = object(raw);
    if (!row) continue;
    const index = Number(row.id) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= entries.length || given.has(index)) continue;
    const section = text(row.section, 40);
    if (!SECTION_CHOICES.includes(section)) {
      warnings.push(`「${entries[index].info.word}」：模型给了不存在的段落「${section || '空'}」，已丢弃`);
      continue;
    }
    given.set(index, section);
  }
  return { assign: entries.map((entry, i) => ({ itemId: entry.id, section: given.get(i) ?? UNSORTED })), warnings };
}

// ---------- 扩写练习 ----------

export interface PracticeTask { device: string; note: string; section: string }

/** 抽题的段落：优先抽用户有语料的内容段落（「衔接」是句式，不单独出题）。 */
export function pickSection(corpus: readonly CorpusEntry[], random: () => number = Math.random): string {
  const content = SECTION_NAMES.filter(name => name !== '衔接');
  const stocked = content.filter(name => corpus.some(entry => entry.section === name));
  const pool = stocked.length ? stocked : content;
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
}

export function buildTaskPrompt(section: string, avoid = ''): string {
  const hint = SECTIONS.find(s => s.name === section)?.hint ?? '';
  return `你在给中国大学生出一道英语考试练习题。考试给一张缩写笔记表，要求据此写产品技术描述。请虚构一个电子或机械设备，只出笔记表里的一行，这一行属于说明书的「${section}」段落（${hint}）。

笔记行的写法要像考卷：全是缩写和符号，不是完整句子。可用 ↑ ↓ ∴ → & w/ w/o batt. pwr mgt. transpt. approx. 等。例如：
- wt. 240g; foldable → easy transpt.
- ↑batt. duration ∴ ↓worry when film/fly
一行里 2–3 个信息点，不超过 60 个字符。${avoid ? `\n不要和上一题重复：${avoid}` : ''}

只返回一个 JSON 对象，不要用 Markdown 代码块，格式严格为：{"device":"a foldable camera drone","note":"…","section":"${section}"}
device 用简短英文说明是什么设备。`;
}

export function parseTask(content: string, section: string): PracticeTask {
  const shape = '{"device":"…","note":"…","section":"…"}';
  const root = parseObject(content, shape);
  const note = text(root.note, 200);
  if (!note) throw new Error(`模型返回格式不正确：需要 ${shape}。`);
  const given = text(root.section, 40);
  return { note, device: text(root.device, 120), section: SECTION_NAMES.includes(given) ? given : section };
}

export const JUDGE_CORPUS_MAX = 40;

/** 判分时给模型看的语料：同段落的在前，「衔接」的句式在后。 */
export function judgeCorpus(corpus: readonly CorpusEntry[], section: string): CorpusEntry[] {
  return [...corpus.filter(e => e.section === section), ...(section === '衔接' ? [] : corpus.filter(e => e.section === '衔接'))].slice(0, JUDGE_CORPUS_MAX);
}

export function buildJudgePrompt(task: PracticeTask, sentence: string, data: PartCData): string {
  const corpus = judgeCorpus(data.corpus, task.section).map((entry, i) => ({ id: `c${i + 1}`, section: entry.section, ...corpusLine(entry) }));
  return `一位中国大学生在练英语考试题：把考卷上的一行缩写笔记扩写成产品技术描述里的完整句子。请严格、简短地批改。评语全部用中文大白话。

设备：${task.device || '（未说明）'}
段落：${task.section}
缩写笔记：${task.note}
学生的句子：${JSON.stringify(sentence)}

逐项检查：
1. grammar：语法、拼写、用词是否正确。有错就在 comment 里指出错在哪、怎么改。
2. coverage：笔记里的每个信息点是否都写到了、意思有没有写错。漏掉或写错的写进 missing。
3. overreach（过度发挥）：句子有没有加入笔记里没有的信息（新的功能、数字、材料、场景、夸张评价等）。这是学生给自己定的规矩，要查严：只要加了笔记推不出的信息就 found 为 true，并在 added 里指出是哪几个词。单纯的连接词、把缩写和符号展开成正常说法不算。
4. used：学生句子里用上了哪些「学生语料」（填 id；词形变化也算）。
5. suggest：这一句还可以用上哪 1–2 条学生语料（填 id，优先同段落的；不能是已经用上的；没有合适的就空数组）。
6. model：一句改写示范。只能用笔记里的信息，尽量用上学生语料里的表达，并遵守学生的规矩和改错。
如果学生的句子违反了下面的「规矩」或又犯了「改错」里的写法，在 grammar.comment 里点名。

学生的规矩：
${JSON.stringify(data.rules.map(r => r.text))}
学生以前的改错（original 是不该这么写的，revised 是应该写的）：
${JSON.stringify(data.fixes.slice(0, 60).map(f => ({ original: f.original, revised: f.revised })))}
学生语料：
${JSON.stringify(corpus)}

只返回一个 JSON 对象，不要用 Markdown 代码块，格式严格为：
{"grammar":{"ok":true,"comment":""},"coverage":{"ok":true,"missing":""},"overreach":{"found":false,"added":""},"used":[],"suggest":["c1"],"model":"…"}`;
}

export interface PracticeVerdict {
  grammar: { ok: boolean; comment: string };
  coverage: { ok: boolean; missing: string };
  overreach: { found: boolean; added: string };
  used: CorpusEntry[];
  suggest: CorpusEntry[];
  model: string;
}

export function parseJudge(content: string, data: PartCData, section: string): PracticeVerdict {
  const shape = '{"grammar":{},"coverage":{},"overreach":{},"used":[],"suggest":[],"model":"…"}';
  const root = parseObject(content, shape);
  const grammar = object(root.grammar);
  const coverage = object(root.coverage);
  const overreach = object(root.overreach);
  if (!grammar || typeof grammar.ok !== 'boolean' || !coverage || typeof coverage.ok !== 'boolean' || !overreach || typeof overreach.found !== 'boolean') {
    throw new Error(`模型返回格式不正确：需要 ${shape}。`);
  }
  const corpus = judgeCorpus(data.corpus, section);
  const pick = (value: unknown): CorpusEntry[] => [...new Set(Array.isArray(value) ? value : [])]
    .flatMap(id => { const hit = typeof id === 'string' ? corpus[Number(id.replace(/^c/, '')) - 1] : undefined; return hit ? [hit] : []; });
  const used = pick(root.used);
  const fresh = (entry: CorpusEntry) => !used.includes(entry);
  let suggest = pick(root.suggest).filter(fresh).slice(0, 2);
  // 模型没挑：把同段落还没用上的前两条列出来，保证这里总有可参考的
  if (!suggest.length) suggest = corpus.filter(e => e.section === section).filter(fresh).slice(0, 2);
  return {
    grammar: { ok: grammar.ok, comment: text(grammar.comment) },
    coverage: { ok: coverage.ok, missing: text(coverage.missing) },
    overreach: { found: overreach.found, added: text(overreach.added) },
    used, suggest,
    model: text(root.model),
  };
}

/** 练习里的好句子存成该段落的新语料（只记笔记条目，不进复习）。 */
export function sentenceRequest(sentence: string, task: PracticeTask, batchId: string, date: string): NoteIngestRequest {
  return {
    batchId, date, groups: [],
    items: [{
      kind: 'sentence', word: sentence.trim(), pos: '', glossZh: '', glossEn: task.note, senses: '[]', register: '', example: '',
      tags: [CORPUS_TAG], headwordOnly: false, sourceLabel: '练习', sourcePage: '', bbox: '', section: task.section,
    }],
  };
}
