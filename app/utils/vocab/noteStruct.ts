// 115 笔记录入保留结构：模型返回的解析、识别结果 → 入库计划（纯函数，不碰界面和网络，方便单元测试）。
// 入库本身（建表、去重、复习状态、撤回）在 Rust：app/src-tauri/src/vocab/notestruct.rs。

import { splitFamilies } from './noteRoot';

export type NotePageType = 'notes' | 'essay' | 'cover' | 'blank';
export type NoteRegister = '正式' | '中性' | '口语' | '';
/** 123 近义组里的分工：升级词 = 想换上去的词；原说法 = 本来会写的普通说法；'' = 没标。 */
export type NoteRole = '升级词' | '原说法' | '';
export type NoteGroupKind = '近义' | '易混' | '同形' | '词族';
export type NoteItemKind = 'word' | 'table' | 'fix' | 'rule' | 'sentence';

/** 进复习（🌱待考察）的标签；其它标签的词进冷库。和 Rust 的 REVIEW_TAGS 保持一致。 */
export const REVIEW_TAGS = ['好东西', '同义替换', '期末语料收集'] as const;

export interface NoteSense { gloss_zh: string; gloss_en: string; example: string }

/** 发给 Rust 的一条笔记条目（字段名对应 note_item 表）。 */
export interface NoteItemIn {
  kind: NoteItemKind;
  word: string;
  pos: string;
  glossZh: string;
  glossEn: string;
  /** JSON 数组文本 */
  senses: string;
  register: NoteRegister;
  example: string;
  tags: string[];
  headwordOnly: boolean;
  sourceLabel: string;
  sourcePage: string;
  /** JSON `[x,y,w,h]`（0–1 相对坐标）或空串 */
  bbox: string;
  /** 119：说明书段落；只有练习存句时带上，其它等归类 */
  section?: string;
}

export interface GroupMember { word: string; word_key: string; register: NoteRegister; role?: NoteRole }

export interface NoteGroupIn { kind: NoteGroupKind; members: GroupMember[]; diffNote: string; sourceLabel: string }

export interface NoteIngestRequest { batchId: string; date: string; items: NoteItemIn[]; groups: NoteGroupIn[] }

export interface NoteIngestResult {
  batchId: string;
  wordsAdded: number;
  reviewAdded: number;
  coldAdded: number;
  wordsExisting: number;
  tablesAdded: number;
  /** 119：作文复盘页录出的改错 / 规矩，和练习里存的句子 */
  fixesAdded?: number;
  rulesAdded?: number;
  sentencesAdded?: number;
  groupsAdded: number;
  groupsMerged: number;
  skipped: number;
}

export interface NoteUndoResult { items: number; words: number; groups: number }

/** 模型对一页的识别结果（已校验、已规整）。 */
export interface RawNoteItem {
  kind: NoteItemKind;
  word: string;
  pos: string;
  glossZh: string;
  glossEn: string;
  senses: NoteSense[];
  register: NoteRegister;
  /** 条目词在它的近义组里的分工 */
  role: NoteRole;
  synonyms: RawNoteMember[];
  example: string;
  tags: string[];
  headwordOnly: boolean;
  bbox: [number, number, number, number] | null;
  uncertain: boolean;
  reason: string;
}

export interface RawNoteMember { word: string; register: NoteRegister; role: NoteRole }

export interface RawNoteGroup {
  kind: NoteGroupKind;
  members: RawNoteMember[];
  diffNote: string;
  uncertain: boolean;
  reason: string;
}

/** 119：作文复盘页上用户自己的红笔改动。 */
export interface RawNoteFix {
  original: string;
  revised: string;
  /** 页面上写了的原因，没有就空串 */
  reason: string;
  uncertain: boolean;
  uncertainReason: string;
  bbox: RawNoteItem['bbox'];
}

/** 119：页面上的总评 / 给自己的提醒（原话）。 */
export interface RawNoteRule {
  text: string;
  uncertain: boolean;
  uncertainReason: string;
  bbox: RawNoteItem['bbox'];
}

export interface NoteStructPage { pageType: NotePageType; items: RawNoteItem[]; groups: RawNoteGroup[]; fixes: RawNoteFix[]; rules: RawNoteRule[] }

// ---------- 提示词 ----------

export const NOTE_STRUCT_PROMPT = `这是一页学生的英语学习笔记（手写或打印）。请按下面的规则整理成 JSON。只返回一个 JSON 对象，不要用 Markdown 代码块。

笔记的写法：
- 一行一个词：英文词 + 箭头或等号 + 近义词 / 英文解释 + 中文 + 搭配或例句。例：cease ← stop, end；augment ← enhance, improve, increase。
- 笔记里的近义关系，大多是「把一个普通说法换成一个更好的词」。写法可能是箭头（方向可能画反）、等号、树状图、列表、括号，或者别的形式。一行里的主词写进 word，和它能互换的说法记进 synonyms。
- 按意思判断每个词的分工，写进 role：学生想换上去、想学会用的词（更书面、更精确、更高级）标 "升级词"；本来会写的普通说法标 "原说法"。不看箭头朝哪边，也不看谁写在前面。条目词本身写在 item 的 role，近义词写在 synonyms 里各自的 role；groups 里 kind 为 "近义" 的组，同样给每个成员标 role。例：cease ← stop, end 和 stop → cease 都是 cease 标升级词，stop、end 标原说法。
- 分工判断不了时 role 留空串，并把这一条标 uncertain。没有近义关系的词、以及其它类型的组，role 一律留空串。
- register 是语体（正式 / 中性 / 口语），和 role 分开填：笔记里写了 formal 之类就填，判断不了就留空串。
- 一个词有几个意思（画了分叉）时，每个意思写进 senses：{"glossZh":"","glossEn":"","example":""}；只有一个意思时 senses 为空数组，中文写在 glossZh。
- 易混对比写 vs（如 bulky vs chunky）：放进 groups，kind 用 "易混"，diffNote 照抄笔记里的区别说明（没有就空串）。
- 几个拼写相近的词圈在一起（如 dedicate / dictate / detect）：groups，kind 用 "同形"。
- 词族（recruit→recruitment，agile→agility）：groups，kind 用 "词族"。箭头或等号两边如果是同一个词根的不同词形（如 residence / resident、remainder / remain、recruitment / recruit），一律记成 "词族" 组，不要记进 synonyms，也不要记成 "近义"。
- 笔记软件里的贴纸标签（如 #好东西、#同义替换、#同形、#期末语料收集）要原样读出，放进该词的 tags（可以去掉开头的 #）。
- 只写了词头、后面没有任何内容：headwordOnly 用 true，不要自己编释义。
- 粘贴进来的课件表格（如「常见形状表达」「变迁词汇」「连接词填空」）：作为一条 kind 为 "table" 的条目，word 写表格标题，example 写表里全部文字（用换行分隔），供搜索。
- 看不清或拿不准（字认不清、语体或关系拿不准）：uncertain 用 true，reason 写一句拿不准的原因，不要猜成确定结果。

pageType 取值：
- "notes"：普通笔记页。
- "essay"：作文复盘页（打印的作文加红笔批注，红笔是学生自己复盘时写的）。这种页不要抽词，items 和 groups 给空数组，改抽下面的 fixes 和 rules。
- "cover"：封面。"blank"：空白页。这两种所有数组都给空数组。

作文复盘页（只有 "essay" 页填，其它页给空数组）：
- fixes：每一处红笔改动一条。original 照抄原来印刷 / 写的那几个词（被打 × 或划掉的部分，只取改动处的短语，不要整句抄）；revised 照抄红笔改成的写法（给了两种就用 " / " 连起来）；reason 只在页面上写了原因时填一句中文，没有就空串，不要自己编。红笔只打了 × 没写怎么改、或字认不清：uncertain 用 true，uncertainReason 写一句为什么拿不准，认不出的改法留空串。
- rules：页面上的总评、给自己的提醒、通用写法规定（如尺寸怎么写、某个词前要加 the），每条一个，text 照抄原话（原来是英文就保留英文），不要翻译或改写。页面上连着写的同一句评语或提醒（中间只是换行，或用 and、but 接下去）记成一条，不要拆开。已经能写成一条 fixes 的改动不要重复记进 rules。

bbox 是这一条在页面上的位置 [左, 上, 宽, 高]，都是 0 到 1 的比例；估不出来就用 null。

格式严格为：
{"pageType":"notes","items":[{"kind":"word","word":"","pos":"","glossZh":"","glossEn":"","senses":[],"register":"","role":"","synonyms":[{"word":"","register":"","role":""}],"example":"","tags":[],"headwordOnly":false,"bbox":null,"uncertain":false,"reason":""}],"groups":[{"kind":"易混","members":[{"word":"","register":"","role":""}],"diffNote":"","uncertain":false,"reason":""}],"fixes":[{"original":"","revised":"","reason":"","uncertain":false,"uncertainReason":"","bbox":null}],"rules":[{"text":"","uncertain":false,"uncertainReason":"","bbox":null}]}
每个字段都要有；没有内容用空串或空数组。`;

// ---------- 解析 ----------

const malformed = (why: string): Error => new Error(`模型返回格式不正确：${why}`);
const REGISTERS: NoteRegister[] = ['正式', '中性', '口语', ''];
const GROUP_KINDS: NoteGroupKind[] = ['近义', '易混', '同形', '词族'];
const PAGE_TYPES: NotePageType[] = ['notes', 'essay', 'cover', 'blank'];
const MAX_ITEMS = 300;

const str = (value: unknown, max: number, field: string): string => {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max) throw malformed(`${field} 应是不超过 ${max} 字的文字`);
  return value.trim();
};
const pick = (obj: Record<string, unknown>, ...names: string[]): unknown => {
  for (const name of names) if (name in obj) return obj[name];
  return undefined;
};
const register = (value: unknown): NoteRegister => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (REGISTERS.includes(text as NoteRegister)) return text as NoteRegister;
  if (/^formal$/i.test(text)) return '正式';
  if (/^(neutral)$/i.test(text)) return '中性';
  if (/^(informal|casual|colloquial)$/i.test(text)) return '口语';
  return '';
};
/** role 缺失或乱填一律当没标。 */
const role = (value: unknown): NoteRole => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '升级词' || text === '原说法' ? text : '';
};
const record = (value: unknown, what: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw malformed(`${what} 应是对象`);
  return value as Record<string, unknown>;
};
const list = (value: unknown, what: string, max: number): unknown[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > max) throw malformed(`${what} 应是数组（最多 ${max} 个）`);
  return value;
};
const bbox = (value: unknown): RawNoteItem['bbox'] => {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const nums = value.map(Number);
  if (nums.some(n => !Number.isFinite(n) || n < 0 || n > 1.0001)) return null;
  return nums as [number, number, number, number];
};

const rawMember = (entry: unknown, field: 'synonyms' | 'members'): RawNoteMember => {
  if (typeof entry === 'string') return { word: entry.trim(), register: '', role: '' };
  const member = record(entry, `${field} 项`);
  return { word: str(member.word, 200, `${field}.word`), register: register(member.register), role: role(member.role) };
};

export const parseNoteStructResponse = (content: string): NoteStructPage => {
  const fenced = content.match(/^\s*```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?\s*```\s*$/i);
  let value: unknown;
  try { value = JSON.parse(fenced ? fenced[1] : content); } catch { throw malformed('不是有效的 JSON'); }
  const root = record(value, '返回内容');
  const itemsRaw = list(pick(root, 'items', 'words'), 'items', MAX_ITEMS);
  const groupsRaw = list(root.groups, 'groups', MAX_ITEMS);
  let pageType = typeof root.pageType === 'string' ? root.pageType.trim().toLowerCase() : '';
  if (!PAGE_TYPES.includes(pageType as NotePageType)) pageType = 'notes';

  const items = itemsRaw.map((raw, index): RawNoteItem => {
    const item = record(raw, `items[${index}]`);
    const word = str(item.word, 200, 'word');
    if (!word) throw malformed(`items[${index}] 缺少 word`);
    const kind: NoteItemKind = item.kind === 'table' ? 'table' : 'word';
    const senses = list(item.senses, 'senses', 12).map((sense, k): NoteSense => {
      const s = record(sense, `senses[${k}]`);
      return {
        gloss_zh: str(pick(s, 'glossZh', 'gloss_zh'), 200, 'senses.glossZh'),
        gloss_en: str(pick(s, 'glossEn', 'gloss_en'), 300, 'senses.glossEn'),
        example: str(s.example, 500, 'senses.example'),
      };
    });
    const synonyms = list(item.synonyms, 'synonyms', 20).map(entry => rawMember(entry, 'synonyms'))
      .filter(entry => entry.word);
    const tags = list(item.tags, 'tags', 20).map(tag => str(tag, 60, 'tags').replace(/^[#＃]+/, '').trim()).filter(Boolean);
    return {
      kind, word,
      pos: str(item.pos, 40, 'pos'),
      glossZh: str(pick(item, 'glossZh', 'gloss_zh'), 300, 'glossZh'),
      glossEn: str(pick(item, 'glossEn', 'gloss_en'), 400, 'glossEn'),
      senses,
      register: register(item.register),
      role: role(item.role),
      synonyms,
      example: str(item.example, 4000, 'example'),
      tags,
      headwordOnly: pick(item, 'headwordOnly', 'headword_only') === true,
      bbox: bbox(item.bbox),
      uncertain: item.uncertain === true,
      reason: str(item.reason, 200, 'reason'),
    };
  });

  const groups = groupsRaw.map((raw, index): RawNoteGroup => {
    const group = record(raw, `groups[${index}]`);
    const kind = GROUP_KINDS.find(k => k === group.kind);
    if (!kind) throw malformed(`groups[${index}].kind 只能是 ${GROUP_KINDS.join(' / ')}`);
    const members = list(group.members, 'members', 20).map(entry => rawMember(entry, 'members'))
      .filter(entry => entry.word);
    return {
      kind, members,
      diffNote: str(pick(group, 'diffNote', 'diff_note'), 1000, 'diffNote'),
      uncertain: group.uncertain === true,
      reason: str(group.reason, 200, 'reason'),
    };
  });

  const fixes = list(root.fixes, 'fixes', MAX_ITEMS).map((raw, index): RawNoteFix => {
    const fix = record(raw, `fixes[${index}]`);
    const original = str(fix.original, 600, 'fixes.original');
    if (!original) throw malformed(`fixes[${index}] 缺少 original`);
    const revised = str(fix.revised, 600, 'fixes.revised');
    const uncertainReason = str(pick(fix, 'uncertainReason', 'uncertain_reason'), 200, 'fixes.uncertainReason');
    return {
      original, revised,
      reason: str(fix.reason, 300, 'fixes.reason'),
      // 没认出改成什么：不能直接入库，让用户补
      uncertain: fix.uncertain === true || !revised,
      uncertainReason: uncertainReason || (revised ? '' : '没认出改成什么，请补上或丢弃'),
      bbox: bbox(fix.bbox),
    };
  });
  const rules = list(root.rules, 'rules', MAX_ITEMS).map((raw, index): RawNoteRule => {
    const rule = record(raw, `rules[${index}]`);
    const text = str(rule.text, 600, 'rules.text');
    if (!text) throw malformed(`rules[${index}] 缺少 text`);
    return {
      text, uncertain: rule.uncertain === true,
      uncertainReason: str(pick(rule, 'uncertainReason', 'uncertain_reason'), 200, 'rules.uncertainReason'),
      bbox: bbox(rule.bbox),
    };
  });
  return { pageType: pageType as NotePageType, items, groups, fixes, rules };
};

// ---------- 入库计划 ----------

export const normalizeKey = (word: string): string => word.trim().split(/\s+/).join(' ').toLowerCase();

export const cleanTag = (tag: string): string => tag.trim().replace(/^[#＃]+/, '').trim();

/** 含任一「进复习」标签 → 🌱待考察，否则 🧊冷库（和 Rust 一致）。 */
export const statusForTags = (tags: string[]): '🌱待考察' | '🧊冷库' =>
  tags.some(tag => (REVIEW_TAGS as readonly string[]).includes(cleanTag(tag))) ? '🌱待考察' : '🧊冷库';

export type EntryLevel = 'sure' | 'headword' | 'review';

/** 计划里的一项：一个条目（可带它的近义组），或一个单独的关系组。 */
export interface PlanEntry {
  id: string;
  level: EntryLevel;
  /** 来自第几页（1 起，整份文件内的页序号） */
  page: number;
  item: NoteItemIn | null;
  groups: NoteGroupIn[];
  /** 拿不准的原因（level = review 才有） */
  reason: string;
  bbox: [number, number, number, number] | null;
  /** 用户在列表里确认 / 丢弃过 */
  decision?: 'confirmed' | 'discarded';
}

export interface PlanPageInput {
  /** 整份文件内的页序号（1 起） */
  page: number;
  /** 给人看的来源，如「12.3.pdf 第 2 页」 */
  label: string;
  /** 本机保存的原图文件名 */
  file: string;
  result: NoteStructPage;
}

const reviewItem = (kind: 'fix' | 'rule', word: string, glossEn: string, glossZh: string, box: RawNoteItem['bbox'], label: string, file: string): NoteItemIn => ({
  kind, word, pos: '', glossZh, glossEn, senses: '[]', register: '', example: '', tags: [], headwordOnly: false,
  sourceLabel: label, sourcePage: file, bbox: box ? JSON.stringify(box.map(n => Math.round(n * 1000) / 1000)) : '',
});

export interface NotePlan {
  entries: PlanEntry[];
  /** 没认出内容的作文复盘页等要给用户的一行说明 */
  notes: string[];
}

export const pageRangeLabel = (pages: number[]): string => {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j > i ? `${sorted[i]}–${sorted[j]}` : String(sorted[i]));
    i = j;
  }
  return parts.join('、');
};

const toItemIn = (raw: RawNoteItem, label: string, file: string): NoteItemIn => ({
  kind: raw.kind,
  word: raw.word,
  pos: raw.pos,
  glossZh: raw.glossZh,
  glossEn: raw.glossEn,
  senses: JSON.stringify(raw.senses),
  register: raw.register,
  example: raw.example,
  tags: raw.tags.map(cleanTag).filter(Boolean),
  headwordOnly: raw.headwordOnly,
  sourceLabel: label,
  sourcePage: file,
  bbox: raw.bbox ? JSON.stringify(raw.bbox.map(n => Math.round(n * 1000) / 1000)) : '',
});

const toMembers = (list: RawNoteMember[]): GroupMember[] =>
  list.map(member => ({ word: member.word, word_key: normalizeKey(member.word), register: member.register, role: member.role }));

/**
 * 123 代码兜底：近义组里同根的词（residence / resident）拿出来另成「词族」组；
 * 近义组剩下不足 2 个就不要了。其它类型的组原样返回。
 */
const splitCognates = (group: NoteGroupIn): NoteGroupIn[] => {
  if (group.kind !== '近义') return [group];
  const { families, rest } = splitFamilies(group.members);
  if (families.length === 0) return [group];
  return [
    ...(rest.length > 1 ? [{ ...group, members: rest }] : []),
    ...families.map(members => ({ ...group, kind: '词族' as const, members: members.map(m => ({ ...m, role: '' as const })), diffNote: '' })),
  ];
};

/** 条目和它的近义词合成的近义组。 */
const synonymGroupOf = (raw: RawNoteItem, label: string): NoteGroupIn => ({
  kind: '近义', members: toMembers([{ word: raw.word, register: raw.register, role: raw.role }, ...raw.synonyms]), diffNote: '', sourceLabel: label,
});

const groupKey = (group: NoteGroupIn): string =>
  `${group.kind}|${[...new Set(group.members.map(member => member.word_key))].sort().join('|')}`;

/**
 * 把各页识别结果整理成入库计划：
 * - essay 页不抽词，只抽改错（fix）和规矩（rule），什么都没认出才留一行说明；cover / blank 静默跳过；
 * - 有把握的（sure）和只有词头的（headword）直接入库，拿不准的（review）等用户看；
 * - 近义词写在条目的 synonyms 里，这里生成「近义」组：条目本身 + 它的近义词（条目词的语体、分工用条目的 register / role）；
 * - 近义组里同根的词拆去「词族」组（splitCognates）；
 * - 同词（同类型）出现在多页只留一条；成员相同（不分顺序）的同类组只留一个。
 */
export const buildNotePlan = (pages: PlanPageInput[], newId: () => string): NotePlan => {
  const entries: PlanEntry[] = [];
  const notes: string[] = [];
  const essayPages: number[] = [];
  const seenItems = new Map<string, PlanEntry>();
  const seenGroups = new Map<string, NoteGroupIn>();

  const addOne = (entry: PlanEntry, group: NoteGroupIn): boolean => {
    if (group.members.length < 2) return false;
    const key = groupKey(group);
    const earlier = seenGroups.get(key);
    if (earlier) {
      // 同一组出现两次、第一次没标分工：用后面这次标的
      if (!earlier.members.some(m => m.role)) {
        for (const member of earlier.members) member.role = group.members.find(m => m.word_key === member.word_key)?.role ?? '';
      }
      return false;
    }
    seenGroups.set(key, group);
    entry.groups.push(group);
    return true;
  };
  const addGroup = (entry: PlanEntry, group: NoteGroupIn): boolean =>
    splitCognates(group).map(part => addOne(entry, part)).includes(true);

  const seenReview = new Set<string>();
  const addReviewItem = (page: number, item: NoteItemIn, uncertain: boolean, reason: string, box: RawNoteItem['bbox']) => {
    const key = `${item.kind}|${normalizeKey(item.word)}|${normalizeKey(item.glossEn)}`;
    if (seenReview.has(key)) return;
    seenReview.add(key);
    entries.push({ id: newId(), level: uncertain ? 'review' : 'sure', page, item, groups: [], reason, bbox: box });
  };

  for (const { page, label, file, result } of [...pages].sort((a, b) => a.page - b.page)) {
    if (result.pageType === 'essay') {
      for (const fix of result.fixes) {
        addReviewItem(page, reviewItem('fix', fix.original, fix.revised, fix.reason, fix.bbox, label, file), fix.uncertain, fix.uncertainReason, fix.bbox);
      }
      for (const rule of result.rules) {
        addReviewItem(page, reviewItem('rule', rule.text, '', '', rule.bbox, label, file), rule.uncertain, rule.uncertainReason, rule.bbox);
      }
      if (!result.fixes.length && !result.rules.length) essayPages.push(page);
      continue;
    }
    if (result.pageType !== 'notes') continue;
    for (const raw of result.items) {
      const item = toItemIn(raw, label, file);
      const key = `${item.kind}|${normalizeKey(item.word)}`;
      const level: EntryLevel = raw.uncertain ? 'review' : raw.headwordOnly ? 'headword' : 'sure';
      const earlier = seenItems.get(key);
      if (earlier) {
        // 同词再次出现：之前只有词头而这次有内容 → 用这次的内容；其余忽略（来源保留第一次的）
        if (earlier.level === 'headword' && level === 'sure' && earlier.item) {
          Object.assign(earlier.item, { ...item, sourceLabel: earlier.item.sourceLabel, sourcePage: earlier.item.sourcePage, bbox: earlier.item.bbox });
          earlier.level = 'sure';
        }
        if (raw.kind === 'word' && raw.synonyms.length > 0) addGroup(earlier, synonymGroupOf(raw, label));
        continue;
      }
      const entry: PlanEntry = { id: newId(), level, page, item, groups: [], reason: raw.reason, bbox: raw.bbox };
      seenItems.set(key, entry);
      if (raw.kind === 'word' && raw.synonyms.length > 0) addGroup(entry, synonymGroupOf(raw, label));
      entries.push(entry);
    }
    for (const raw of result.groups) {
      const group: NoteGroupIn = { kind: raw.kind, members: toMembers(raw.members), diffNote: raw.diffNote, sourceLabel: label };
      const entry: PlanEntry = { id: newId(), level: raw.uncertain ? 'review' : 'sure', page, item: null, groups: [], reason: raw.reason, bbox: null };
      if (addGroup(entry, group)) entries.push(entry);
    }
  }
  if (essayPages.length) notes.push(`第 ${pageRangeLabel(essayPages)} 页是作文复盘，但没认出红笔改动或总评`);
  return { entries, notes };
};

/** 把一组计划项合成一次写库请求。 */
export const toIngestRequest = (batchId: string, date: string, entries: PlanEntry[]): NoteIngestRequest => ({
  batchId,
  date,
  items: entries.flatMap(entry => entry.item ? [entry.item] : []),
  groups: entries.flatMap(entry => entry.groups),
});

/** 累加多次写库结果（先写有把握的，再写用户确认的）。 */
export const addIngestResults = (a: NoteIngestResult | null, b: NoteIngestResult): NoteIngestResult => !a ? b : ({
  batchId: a.batchId,
  wordsAdded: a.wordsAdded + b.wordsAdded,
  reviewAdded: a.reviewAdded + b.reviewAdded,
  coldAdded: a.coldAdded + b.coldAdded,
  wordsExisting: a.wordsExisting + b.wordsExisting,
  tablesAdded: a.tablesAdded + b.tablesAdded,
  fixesAdded: (a.fixesAdded ?? 0) + (b.fixesAdded ?? 0),
  rulesAdded: (a.rulesAdded ?? 0) + (b.rulesAdded ?? 0),
  sentencesAdded: (a.sentencesAdded ?? 0) + (b.sentencesAdded ?? 0),
  groupsAdded: a.groupsAdded + b.groupsAdded,
  groupsMerged: a.groupsMerged + b.groupsMerged,
  skipped: a.skipped + b.skipped,
});

/** 124：撤销一次写库后，把它那一份从累计结果里减掉。 */
export const subtractIngestResults = (a: NoteIngestResult | null, b: NoteIngestResult): NoteIngestResult | null => {
  if (!a) return null;
  const out = { ...a };
  for (const key of Object.keys(b) as (keyof NoteIngestResult)[]) {
    const value = b[key];
    if (typeof value === 'number') (out[key] as number) = Math.max(0, ((a[key] as number | undefined) ?? 0) - value);
  }
  return out;
};

/** 汇总一句话：「入库 38 条（进复习 12 条，冷库 26 条），关系 9 组，表格 2 张；有 5 条需要你看一下」。 */
export const summaryText = (result: NoteIngestResult | null, reviewCount: number): string => {
  const r = result;
  const added = r ? r.reviewAdded + r.coldAdded : 0;
  const parts = [`入库 ${added} 条（进复习 ${r?.reviewAdded ?? 0} 条，冷库 ${r?.coldAdded ?? 0} 条）`];
  parts.push(`关系 ${(r?.groupsAdded ?? 0) + (r?.groupsMerged ?? 0)} 组`);
  parts.push(`表格 ${r?.tablesAdded ?? 0} 张`);
  if ((r?.fixesAdded ?? 0) + (r?.rulesAdded ?? 0) > 0) parts.push(`改错 ${r?.fixesAdded ?? 0} 条，规矩 ${r?.rulesAdded ?? 0} 条`);
  let text = parts.join('，');
  const extra: string[] = [];
  if (r && r.wordsExisting > 0) extra.push(`${r.wordsExisting} 个词词库里已有，只补了笔记`);
  if (r && r.skipped > 0) extra.push(`${r.skipped} 条以前录过，已跳过`);
  if (extra.length) text += `（${extra.join('，')}）`;
  text += reviewCount > 0 ? `；有 ${reviewCount} 条需要你看一下` : '；没有需要你看的条目';
  return text;
};

/** Rust 返回的已入库条目 / 关系组（note_struct_list）。 */
export interface NoteItemOut {
  id: string; kind: string; wordKey: string; word: string; pos: string; glossZh: string; glossEn: string;
  senses: string; register: string; usageTip: string; example: string; tags: string; headwordOnly: boolean;
  sourceLabel: string; sourcePage: string; bbox: string; batchId: string; wordId: string;
  /** 116：AI 补充的常见近义词（JSON 数组文本） */
  extraSynonyms: string;
  /** 119：说明书段落，'' = 还没归类 */
  section?: string;
}
export interface WordGroupOut { id: string; kind: string; members: string; diffNote: string; sourceLabel: string; batchId: string }
export interface NoteListResult { items: NoteItemOut[]; groups: WordGroupOut[] }