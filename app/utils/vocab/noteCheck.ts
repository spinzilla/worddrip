// 124 和 AI 核对笔记识别结果（纯逻辑，不碰界面、网络、Tauri，方便单元测试）：
//  - 把库里的笔记整理成紧凑的文字上下文，每条带短编号（i1 条目、g1 关系组、r1「需要你看一下」）；
//  - 解析模型回复里的改动清单：缺字段、乱填类型、编号不存在的那几项丢掉，不报错；
//  - 执行 / 撤销一条用户确认过的改动（写库的函数由外面传进来）。
import { normalizeKey, toIngestRequest } from './noteStruct';
import type { GroupMember, NoteGroupKind, NoteIngestRequest, NoteIngestResult, NoteListResult, NoteRole, PlanEntry } from './noteStruct';
import type { NoteHabit } from './noteHabits';

export const NOTE_CHECK_KIND = 'note-check';

const KINDS: NoteGroupKind[] = ['近义', '易混', '同形', '词族'];
const MAX_CHANGES = 50;

export interface CheckPage { no: number; file: string; label: string }
export type CheckScope = { type: 'batch'; batchId: string } | { type: 'word'; itemId: string };
export type AliasType = 'item' | 'group' | 'entry';
export type Aliases = Record<string, { type: AliasType; id: string }>;

export interface KnownItem { id: string; kind: string; word: string; pos: string; glossZh: string; glossEn: string; senses: string; example: string; tags: string[] }
export interface KnownGroup { id: string; kind: string; members: { word: string; role: string }[] }
export interface KnownEntry { id: string; kind: string; word: string; glossZh: string; glossEn: string; groups: { kind: string; words: string[] }[] }
/** 模型这一轮能引用的东西（按编号）。随任务存盘，解析回复时用。 */
export interface CheckKnown { items: Record<string, KnownItem>; groups: Record<string, KnownGroup>; entries: Record<string, KnownEntry> }

export type NoteChangeSpec =
  | { type: 'group_kind'; groupId: string; kind: NoteGroupKind }
  | { type: 'group_role'; groupId: string; word: string; role: NoteRole }
  | { type: 'group_add'; groupId: string; members: { word: string; role: NoteRole }[] }
  | { type: 'group_remove'; groupId: string; words: string[] }
  | { type: 'group_split'; groupId: string; words: string[]; kind: NoteGroupKind }
  | { type: 'group_merge'; groupIds: string[]; kind: NoteGroupKind | '' }
  | { type: 'item_edit'; itemId: string; word?: string; pos?: string; glossZh?: string; glossEn?: string; senses?: string; example?: string; tags?: string[] }
  | { type: 'rule_merge'; itemIds: string[]; text: string }
  | { type: 'item_delete'; itemId: string }
  | { type: 'review_accept'; entryId: string; word?: string; glossZh?: string; glossEn?: string; groupKind?: NoteGroupKind; roles: { word: string; role: NoteRole }[] }
  | { type: 'review_discard'; entryId: string }
  /** 125：用户确认后存进「我的记笔记习惯」。 */
  | { type: 'habit'; text: string };

/** 给用户看的一张改动卡片。 */
export interface NoteChange { spec: NoteChangeSpec; title: string; lines: string[] }

export interface NoteCheckReply {
  /** 去掉改动清单之后的正文 */
  text: string;
  changes: NoteChange[];
  /** 看不懂而丢掉的项数 */
  dropped: number;
  /** 模型说需要看原图的页码 */
  needPages: number[];
  /** 有改动清单但整段读不出来 */
  broken: boolean;
}

// ---------- 上下文 ----------

const parseArray = (text: string): unknown[] => {
  try { const value: unknown = JSON.parse(text || '[]'); return Array.isArray(value) ? value : []; } catch { return []; }
};
const field = (value: unknown, name: string): string => {
  const hit = (value as Record<string, unknown> | null)?.[name];
  return typeof hit === 'string' ? hit : '';
};
const membersOf = (text: string): KnownGroup['members'] =>
  parseArray(text).map(m => ({ word: field(m, 'word'), role: field(m, 'role') })).filter(m => m.word);

export const pageNoOfLabel = (label: string): number => Number(label.match(/第\s*(\d+)\s*页/)?.[1] ?? 0);

const withAliases = (aliases: Aliases, type: AliasType, ids: string[]): Aliases => {
  const prefix = { item: 'i', group: 'g', entry: 'r' }[type];
  const next = { ...aliases };
  const have = new Set(Object.values(next).filter(a => a.type === type).map(a => a.id));
  let n = Object.values(next).filter(a => a.type === type).length;
  for (const id of ids) {
    if (have.has(id)) continue;
    have.add(id);
    next[`${prefix}${++n}`] = { type, id };
  }
  return next;
};
export const addAliases = withAliases;

const pendingReview = (plan: PlanEntry[]) => plan.filter(entry => entry.level === 'review' && !entry.decision);

/** 一批：这批入库的条目和关系组（含合并进以前关系组的），加上还没处理的「需要你看一下」。 */
export function batchAliases(list: NoteListResult, batchId: string, plan: PlanEntry[], pages: CheckPage[]): Aliases {
  const items = list.items.filter(item => item.batchId === batchId);
  const labels = new Set(pages.map(page => page.label));
  const groups = list.groups.filter(group => group.batchId === batchId || group.sourceLabel.split('；').some(label => labels.has(label)));
  let aliases: Aliases = {};
  aliases = withAliases(aliases, 'item', items.map(item => item.id));
  aliases = withAliases(aliases, 'group', groups.map(group => group.id));
  return withAliases(aliases, 'entry', pendingReview(plan).map(entry => entry.id));
}

/** 词库入口：这一条，加上它所在的关系组。 */
export function wordAliases(list: NoteListResult, itemId: string): Aliases {
  const item = list.items.find(entry => entry.id === itemId);
  if (!item) return {};
  const key = normalizeKey(item.word);
  const groups = list.groups.filter(group => membersOf(group.members).some(m => normalizeKey(m.word) === key));
  return withAliases(withAliases({}, 'item', [item.id]), 'group', groups.map(group => group.id));
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const flat = (text: string) => text.replace(/\s*\r?\n\s*/g, ' / ').trim();
const memberText = (m: { word: string; role: string }) => (m.role ? `${m.word}(${m.role})` : m.word);
const senseText = (senses: string) => parseArray(senses)
  .map((s, i) => `${i + 1}) ${[field(s, 'gloss_zh'), field(s, 'gloss_en'), field(s, 'example')].filter(Boolean).join(' · ')}`).join(' ');

const part = (name: string, value: string) => (value ? ` ｜${name}:${value}` : '');

/** 按编号把当前库里的样子写成一行行文字，同时给出解析回复要用的 known。已经删掉的只留一句。 */
export function buildView(list: NoteListResult, plan: PlanEntry[], aliases: Aliases, pages: CheckPage[]): { lines: Record<string, string>; known: CheckKnown } {
  const lines: Record<string, string> = {};
  const known: CheckKnown = { items: {}, groups: {}, entries: {} };
  const pageOfFile = new Map(pages.map(page => [page.file, page.no]));
  const pageText = (file: string, label: string) => {
    const no = pageOfFile.get(file) ?? pageNoOfLabel(label);
    return no ? ` ｜第${no}页` : '';
  };
  for (const [alias, ref] of Object.entries(aliases)) {
    if (ref.type === 'item') {
      const item = list.items.find(entry => entry.id === ref.id);
      if (!item) { lines[alias] = `${alias} （已删除）`; continue; }
      const tags = parseArray(item.tags).filter((t): t is string => typeof t === 'string');
      known.items[alias] = { id: item.id, kind: item.kind, word: item.word, pos: item.pos, glossZh: item.glossZh, glossEn: item.glossEn, senses: item.senses, example: item.example, tags };
      const page = pageText(item.sourcePage, item.sourceLabel);
      if (item.kind === 'rule') lines[alias] = `${alias} 规矩：${flat(item.word)}${page}`;
      else if (item.kind === 'fix') lines[alias] = `${alias} 改错：${item.word} → ${item.glossEn}${part('原因', item.glossZh)}${page}`;
      else if (item.kind === 'table') lines[alias] = `${alias} 表格：${item.word}${part('内容', clip(flat(item.example), 200))}${page}`;
      else lines[alias] = `${alias} ${item.kind === 'sentence' ? '句子' : '词'} ${item.word}${part('词性', item.pos)}${part('中文', item.glossZh)}${part('英文', item.glossEn)}${part('义项', senseText(item.senses))}${part('例句', clip(flat(item.example), 300))}${part('标签', tags.join(','))}${item.headwordOnly ? ' ｜只写了词头' : ''}${page}`;
    } else if (ref.type === 'group') {
      const group = list.groups.find(entry => entry.id === ref.id);
      if (!group) { lines[alias] = `${alias} （已删除）`; continue; }
      const members = membersOf(group.members);
      known.groups[alias] = { id: group.id, kind: group.kind, members };
      lines[alias] = `${alias} ${group.kind}组：${members.map(memberText).join(' / ')}${part('区别', flat(group.diffNote))}`;
    } else {
      const entry = plan.find(e => e.id === ref.id);
      if (!entry || entry.decision) { lines[alias] = `${alias} （已处理）`; continue; }
      const item = entry.item;
      const groups = entry.groups.map(g => ({ kind: g.kind, words: g.members.map(m => m.word) }));
      known.entries[alias] = { id: entry.id, kind: item?.kind ?? 'group', word: item?.word ?? groups.map(g => g.words.join(' / ')).join('；'), glossZh: item?.glossZh ?? '', glossEn: item?.glossEn ?? '', groups };
      const groupText = entry.groups.map(g => `${g.kind}：${g.members.map(m => memberText({ word: m.word, role: m.role ?? '' })).join(' / ')}`).join('；');
      const name = !item ? '关系组' : item.kind === 'fix' ? `改错：${item.word} → ${item.glossEn || '（没认出）'}${part('原因', item.glossZh)}`
        : item.kind === 'rule' ? `规矩：${flat(item.word)}` : `词 ${item.word}${part('中文', item.glossZh)}${part('英文', item.glossEn)}`;
      lines[alias] = `${alias} 待确认（还没入库）${name}${part('关系', groupText)}${part('拿不准', entry.reason)} ｜第${entry.page}页`;
    }
  }
  return { lines, known };
}

export const INSTRUCTIONS = `你在帮一个学生核对软件从他的英语学习笔记里认出来的内容。下面每一行开头是编号：i 开头是已入库的笔记条目，g 开头是词与词的关系组，r 开头是「需要你看一下」里还没入库的条目。学生会用大白话告诉你哪里不对，可能连续追问。

回复要求：
- 先用一两句中文大白话说明你理解成了什么（学生在提问就直接回答）。
- 要改库时，在回复最后附一个 \`\`\`json 代码块：{"changes":[...],"needPages":[]}。你不能直接改库，学生逐条确认后才生效。不用改也不用看图时不要附代码块。
- 你现在只有认出来的文字，没有原图。需要看原图才能判断时不要猜，在 needPages 里写页码，并说一句想看什么。
- 编号只能用列出来的；只列确实需要改的。编号只写在代码块里，给学生看的中文里不要出现 i3、g7 这类编号，直接说词（比如「obstruct / obstacle 这组」）。

changes 能用的类型：
{"type":"group_kind","group":"g1","kind":"近义|易混|同形|词族"}  改关系组类型（residence / resident 这种同根不同词形是词族）
{"type":"group_role","group":"g1","word":"","role":"升级词|原说法|"}  只用于近义组
{"type":"group_add","group":"g1","words":[{"word":"","role":""}]}
{"type":"group_remove","group":"g1","words":[""]}
{"type":"group_split","group":"g1","words":["",""],"kind":""}  把 words 拆出去另成一组（至少两个词）
{"type":"group_merge","groups":["g1","g2"],"kind":""}
{"type":"item_edit","item":"i1","word":"","pos":"","glossZh":"","glossEn":"","senses":[{"glossZh":"","glossEn":"","example":""}],"example":"","tags":[""]}  只写要改的字段；senses、tags 给改完后的完整列表
{"type":"rule_edit","item":"i1","text":""}
{"type":"rule_merge","items":["i1","i2"],"text":"合并后的一条"}
{"type":"fix_edit","item":"i1","original":"","revised":"","reason":""}  只写要改的字段
{"type":"item_delete","item":"i1"}  整条认错了才删
{"type":"review_accept","entry":"r1","word":"","glossZh":"","glossEn":"","groupKind":"","roles":[{"word":"","role":""}]}  按你的理解入库；只写要改的字段
{"type":"review_discard","entry":"r1"}
{"type":"habit","text":"一句以后识别笔记都该这样理解的话"}
- 学生纠正的是一种会反复出现的写法时（不是只错了一个词），顺带给一条 habit；用第二人称、一句话、大白话。例：「箭头两边是同一个词根的不同词形时，你记成词族，不算近义。」`;

/**
 * 发给模型的这一条：第一问带上说明和全部笔记；之后只带「和第一问相比变了的那几行」（确认、撤销过改动时才有）。
 * initial 是第一问时发出去的各行。
 */
export function composeMessage(text: string, lines: Record<string, string>, initial: Record<string, string> | null, scope: CheckScope): string {
  if (!initial) {
    const head = scope.type === 'batch' ? '这一批笔记认出来的内容：' : '学生在词库里看到的这一条笔记，和它所在的关系组：';
    return `${INSTRUCTIONS}\n\n${head}\n${Object.values(lines).join('\n')}\n\n学生说：${text}`;
  }
  const changed = Object.entries(lines).filter(([alias, line]) => initial[alias] !== line).map(([, line]) => line);
  return changed.length ? `库里的最新情况（和开头列的不一样的几行，以这里为准）：\n${changed.join('\n')}\n\n学生说：${text}` : text;
}

// ---------- 解析模型回复 ----------

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw => !!value && typeof value === 'object' && !Array.isArray(value);

/** 把改动清单从正文里分出来。 */
export function splitReply(content: string): { text: string; data: Raw | null; broken: boolean } {
  const looks = (s: string) => /"(changes|needPages)"/.test(s);
  const read = (s: string): Raw | null => {
    try { const value: unknown = JSON.parse(s); return isRecord(value) && ('changes' in value || 'needPages' in value) ? value : null; } catch { return null; }
  };
  const blocks = [...content.matchAll(/```[A-Za-z]*[ \t]*\r?\n?([\s\S]*?)(?:```|$)/g)].reverse();
  for (const block of blocks) {
    if (!looks(block[1])) continue;
    const text = (content.slice(0, block.index) + content.slice(block.index + block[0].length)).trim();
    const data = read(block[1].trim());
    return { text, data, broken: !data };
  }
  const start = content.search(/\{\s*"(changes|needPages)"/);
  if (start >= 0) {
    const end = content.lastIndexOf('}');
    const data = read(content.slice(start, end + 1));
    return { text: (content.slice(0, start) + (end > start ? content.slice(end + 1) : '')).trim(), data, broken: !data };
  }
  return { text: content.trim(), data: null, broken: false };
}

/** 边收边显示时只显示改动清单之前的话。 */
export const streamingText = (content: string): string => {
  const at = content.search(/```|\{\s*"(changes|needPages)"/);
  return (at < 0 ? content : content.slice(0, at)).trim();
};

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim().length <= max ? value.trim() : null;
const filled = (value: unknown, max: number): string | null => text(value, max) || null;
const kindOf = (value: unknown): NoteGroupKind | null => KINDS.find(k => k === value) ?? null;
const roleOf = (value: unknown): NoteRole | null => {
  if (value === undefined || value === null) return '';
  return value === '升级词' || value === '原说法' || value === '' ? value : null;
};
const array = (value: unknown, max = 30): unknown[] | null => (Array.isArray(value) && value.length <= max ? value : null);
const own = <T,>(map: Record<string, T>, key: unknown): T | null =>
  typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;

const arrow = (name: string, from: string, to: string) => `${name}：${from || '（空）'} → ${to || '（空）'}`;
const groupName = (group: KnownGroup) => `${group.kind}组「${group.members.map(m => m.word).join(' / ')}」`;
const memberWords = (group: KnownGroup, value: unknown): string[] | null => {
  const list = array(value);
  if (!list || !list.length) return null;
  const found = list.map(w => typeof w === 'string' ? group.members.find(m => normalizeKey(m.word) === normalizeKey(w))?.word : undefined);
  return found.every((w): w is string => !!w) ? [...new Set(found as string[])] : null;
};
const roleList = (value: unknown): { word: string; role: NoteRole }[] | null => {
  const list = array(value);
  if (!list) return null;
  const out = list.map(entry => {
    if (typeof entry === 'string') return entry.trim() ? { word: entry.trim(), role: '' as NoteRole } : null;
    if (!isRecord(entry)) return null;
    const word = filled(entry.word, 200);
    const role = roleOf(entry.role);
    return word && role !== null ? { word, role } : null;
  });
  return out.every((m): m is { word: string; role: NoteRole } => !!m) ? out as { word: string; role: NoteRole }[] : null;
};

/** 一项改动；缺字段、类型乱填、编号不存在返回 null。 */
function parseChange(raw: unknown, known: CheckKnown, nearGroups: Set<string>): NoteChange | null {
  if (!isRecord(raw)) return null;
  const group = own(known.groups, raw.group);
  const item = own(known.items, raw.item);
  const entry = own(known.entries, raw.entry);
  switch (raw.type) {
    case 'group_kind': {
      const kind = kindOf(raw.kind);
      if (!group || !kind || kind === group.kind) return null;
      if (kind === '近义') nearGroups.add(group.id);
      return { spec: { type: 'group_kind', groupId: group.id, kind }, title: '改关系组类型', lines: [group.members.map(m => m.word).join(' / '), arrow('类型', group.kind, kind)] };
    }
    case 'group_role': {
      const role = typeof raw.role === 'string' ? roleOf(raw.role) : null;
      if (!group || role === null || (group.kind !== '近义' && !nearGroups.has(group.id))) return null;
      const words = memberWords(group, [raw.word]);
      if (!words) return null;
      const before = group.members.find(m => m.word === words[0])?.role ?? '';
      return { spec: { type: 'group_role', groupId: group.id, word: words[0], role }, title: '改升级词 / 原说法', lines: [groupName(group), arrow(words[0], before || '没标', role || '没标')] };
    }
    case 'group_add': {
      const list = roleList(raw.words);
      if (!group || !list) return null;
      const have = new Set(group.members.map(m => normalizeKey(m.word)));
      const members = list.filter(m => !have.has(normalizeKey(m.word)));
      if (!members.length) return null;
      return { spec: { type: 'group_add', groupId: group.id, members }, title: '给组加词', lines: [groupName(group), `加上：${members.map(memberText).join('、')}`] };
    }
    case 'group_remove': {
      if (!group) return null;
      const words = memberWords(group, raw.words);
      if (!words) return null;
      const left = group.members.length - words.length;
      return { spec: { type: 'group_remove', groupId: group.id, words }, title: '从组里去掉词', lines: [groupName(group), `去掉：${words.join('、')}`, ...(left < 2 ? ['剩下不到两个词，这一组会删掉'] : [])] };
    }
    case 'group_split': {
      if (!group) return null;
      const words = memberWords(group, raw.words);
      const kind = raw.kind === undefined || raw.kind === '' ? kindOf(group.kind) : kindOf(raw.kind);
      if (!words || !kind || words.length < 2 || words.length >= group.members.length) return null;
      return { spec: { type: 'group_split', groupId: group.id, words, kind }, title: '拆组', lines: [groupName(group), `拆出「${words.join(' / ')}」另成${kind}组`] };
    }
    case 'group_merge': {
      const list = array(raw.groups);
      if (!list) return null;
      const groups = [...new Set(list)].map(alias => own(known.groups, alias));
      const kind = raw.kind === undefined || raw.kind === '' ? '' : kindOf(raw.kind);
      if (groups.length < 2 || kind === null || !groups.every((g): g is KnownGroup => !!g)) return null;
      const all = groups as KnownGroup[];
      return { spec: { type: 'group_merge', groupIds: all.map(g => g.id), kind }, title: '合并组', lines: [...all.map(groupName), `合并成一个${kind || all[0].kind}组`] };
    }
    case 'item_edit': {
      if (!item) return null;
      const spec: Extract<NoteChangeSpec, { type: 'item_edit' }> = { type: 'item_edit', itemId: item.id };
      const lines: string[] = [];
      const fields = [['word', '词', 200], ['pos', '词性', 40], ['glossZh', '中文', 300], ['glossEn', '英文', 600], ['example', '例句', 4000]] as const;
      for (const [name, label, max] of fields) {
        if (raw[name] === undefined) continue;
        const value = text(raw[name], max);
        if (value === null) return null;
        // 词目不能清空：模型照着格式留了空串就当没改。
        if (value === item[name] || (name === 'word' && !value)) continue;
        spec[name] = value;
        lines.push(arrow(label, item[name], value));
      }
      if (raw.senses !== undefined) {
        const list = array(raw.senses, 12);
        if (!list || !list.every(isRecord)) return null;
        const senses = JSON.stringify((list as Raw[]).map(s => ({
          gloss_zh: field(s, 'glossZh') || field(s, 'gloss_zh'), gloss_en: field(s, 'glossEn') || field(s, 'gloss_en'), example: field(s, 'example'),
        })).filter(s => s.gloss_zh || s.gloss_en || s.example));
        if (senseText(senses) !== senseText(item.senses)) { spec.senses = senses; lines.push(arrow('义项', senseText(item.senses), senseText(senses))); }
      }
      if (raw.tags !== undefined) {
        const list = array(raw.tags, 20);
        if (!list || !list.every(t => typeof t === 'string' && t.length <= 60)) return null;
        const tags = (list as string[]).map(t => t.trim().replace(/^[#＃]+/, '').trim()).filter(Boolean);
        if (tags.join() !== item.tags.join()) { spec.tags = tags; lines.push(arrow('标签', item.tags.join('、'), tags.join('、'))); }
      }
      return lines.length ? { spec, title: `改「${clip(item.word, 40)}」`, lines } : null;
    }
    case 'rule_edit': {
      const value = filled(raw.text, 600);
      if (!item || item.kind !== 'rule' || !value || value === item.word) return null;
      return { spec: { type: 'item_edit', itemId: item.id, word: value }, title: '改规矩', lines: [arrow('规矩', item.word, value)] };
    }
    case 'fix_edit': {
      if (!item || item.kind !== 'fix') return null;
      const spec: Extract<NoteChangeSpec, { type: 'item_edit' }> = { type: 'item_edit', itemId: item.id };
      const lines: string[] = [];
      for (const [from, to, label, max, required] of [['original', 'word', '原来写的', 600, true], ['revised', 'glossEn', '改成的', 600, true], ['reason', 'glossZh', '原因', 300, false]] as const) {
        if (raw[from] === undefined) continue;
        const value = text(raw[from], max);
        if (value === null) return null;
        if (value === item[to] || (required && !value)) continue;
        spec[to] = value;
        lines.push(arrow(label, item[to], value));
      }
      return lines.length ? { spec, title: `改错「${clip(item.word, 40)}」`, lines } : null;
    }
    case 'rule_merge': {
      const list = array(raw.items);
      const value = filled(raw.text, 600);
      if (!list || !value) return null;
      const rules = [...new Set(list)].map(alias => own(known.items, alias));
      if (rules.length < 2 || !rules.every(r => r?.kind === 'rule')) return null;
      const all = rules as KnownItem[];
      return { spec: { type: 'rule_merge', itemIds: all.map(r => r.id), text: value }, title: `合并 ${all.length} 条规矩`, lines: [...all.map(r => `原来：${r.word}`), `合并成：${value}`] };
    }
    case 'item_delete': {
      if (!item) return null;
      return { spec: { type: 'item_delete', itemId: item.id }, title: `删掉「${clip(item.word, 40)}」`, lines: item.kind === 'word' ? ['这条笔记删掉，它带进词库的复习词和关系组里的这个词一起去掉'] : ['这条笔记删掉'] };
    }
    case 'review_accept': {
      if (!entry) return null;
      const spec: Extract<NoteChangeSpec, { type: 'review_accept' }> = { type: 'review_accept', entryId: entry.id, roles: [] };
      const lines: string[] = [];
      for (const [name, label, max] of [['word', '词', 600], ['glossZh', '中文', 300], ['glossEn', '英文', 600]] as const) {
        // 模型照着格式填空串 = 不改
        if (raw[name] === undefined || raw[name] === '') continue;
        const value = filled(raw[name], max);
        if (value === null || entry.kind === 'group') return null;
        if (value === entry[name]) continue;
        spec[name] = value;
        const shown = entry.kind === 'fix' ? { word: '原来写的', glossZh: '原因', glossEn: '改成的' }[name] : label;
        lines.push(arrow(shown, entry[name], value));
      }
      if (raw.groupKind !== undefined && raw.groupKind !== '') {
        const kind = kindOf(raw.groupKind);
        if (!kind || !entry.groups.length) return null;
        spec.groupKind = kind;
        lines.push(`关系类型按：${kind}`);
      }
      if (raw.roles !== undefined) {
        const roles = roleList(raw.roles);
        if (!roles) return null;
        spec.roles = roles.filter(r => r.role);
        if (spec.roles.length) lines.push(`分工：${spec.roles.map(memberText).join('、')}`);
      }
      const relation = entry.groups.map(g => `${g.kind}：${g.words.join(' / ')}`).join('；');
      if (relation && entry.kind !== 'group') lines.push(`带关系 ${relation}`);
      return { spec, title: `把待确认的「${clip(entry.word, 40)}」入库`, lines: lines.length ? lines : ['照识别结果入库'] };
    }
    case 'review_discard': {
      if (!entry) return null;
      return { spec: { type: 'review_discard', entryId: entry.id }, title: `丢掉待确认的「${clip(entry.word, 40)}」`, lines: ['不入库'] };
    }
    case 'habit': {
      const value = filled(raw.text, 300);
      return value ? { spec: { type: 'habit', text: value }, title: '以后识别都这样理解', lines: [value] } : null;
    }
    default:
      return null;
  }
}

export function parseNoteCheckReply(content: string, known: CheckKnown): NoteCheckReply {
  const split = splitReply(content);
  const rawChanges = split.data && Array.isArray(split.data.changes) ? split.data.changes : [];
  const nearGroups = new Set<string>();
  const changes = rawChanges.slice(0, MAX_CHANGES).map(raw => parseChange(raw, known, nearGroups)).filter((c): c is NoteChange => !!c);
  const pages = split.data && Array.isArray(split.data.needPages) ? split.data.needPages : [];
  return {
    text: split.text,
    changes,
    dropped: rawChanges.length - changes.length,
    needPages: [...new Set(pages.map(Number).filter(n => Number.isInteger(n) && n > 0))],
    broken: split.broken || (!!split.data && 'changes' in split.data && !Array.isArray(split.data.changes)),
  };
}

// ---------- 要不要给「把图片发给 AI」按钮 ----------

const DIGITS = '一二三四五六七八九十';
const asNumber = (value: string): number => {
  if (/^\d+$/.test(value)) return Number(value);
  const ten = value.indexOf('十');
  if (ten < 0) return DIGITS.indexOf(value) + 1;
  const high = ten === 0 ? 1 : DIGITS.indexOf(value[0]) + 1;
  const low = ten === value.length - 1 ? 0 : DIGITS.indexOf(value[ten + 1]) + 1;
  return high * 10 + low;
};

/**
 * 用户问到某一页 / 原文怎么写，或模型说要看图时，给哪几页的按钮。
 * words = 编号对应的词，用来在批量对话里按「这个词原文怎么写」找到页。
 */
export function suggestPages(userText: string, needPages: number[], pages: CheckPage[], wordPages: { word: string; page: number }[] = []): CheckPage[] {
  const wanted = new Set<number>(needPages);
  for (const match of userText.matchAll(/第\s*([0-9]+|[一二三四五六七八九十]+)\s*页/g)) wanted.add(asNumber(match[1]));
  const asks = /原文|原图|原笔记|照片|图片|看图|怎么写|写的是|写了(什么|啥)/.test(userText);
  if (asks) {
    const lower = userText.toLowerCase();
    for (const hit of wordPages) if (hit.word && lower.includes(hit.word.toLowerCase())) wanted.add(hit.page);
  }
  let found = pages.filter(page => wanted.has(page.no));
  // 只有一页可看时，页码对不上也给这一页。
  if (!found.length && pages.length === 1 && (asks || needPages.length > 0)) found = pages;
  return found;
}

// ---------- 执行与撤销 ----------

export interface ChangeSnapshot { rows: { table: string; id: string; inserted: boolean; before: Record<string, unknown>; after: Record<string, unknown> }[] }
export interface ChangeResult { snapshot: ChangeSnapshot; ingest: NoteIngestResult | null }
/** 发给 Rust 的改动（note_change_apply）。 */
export type NoteChangeOp = { op: string } & Record<string, unknown>;

export interface ChangeDeps {
  apply: (op: NoteChangeOp) => Promise<ChangeResult>;
  revert: (snapshot: ChangeSnapshot) => Promise<void>;
  saveHabit: (text: string) => Promise<NoteHabit>;
  deleteHabit: (id: string) => Promise<void>;
  /** 「需要你看一下」所在的那一批（录笔记面板里的状态） */
  review: {
    batchId: () => string;
    entry: (id: string) => PlanEntry | undefined;
    /** 换掉计划里的这一条；ingest 是随之增加（1）或减少（-1）的入库数 */
    put: (entry: PlanEntry, ingest: NoteIngestResult | null, sign: 1 | -1) => void;
  };
  today: () => string;
}

export type ChangeUndo =
  | { type: 'db'; snapshot: ChangeSnapshot }
  | { type: 'accept'; batchId: string; snapshot: ChangeSnapshot; before: PlanEntry; ingest: NoteIngestResult | null }
  | { type: 'discard'; batchId: string; before: PlanEntry }
  | { type: 'habit'; id: string };

const GONE = '这条「需要你看一下」已经不在了（录笔记页重新选择过，或应用重启过）。';

/** 按 AI 的理解改一条待确认的计划项（不写库）。 */
export function patchEntry(entry: PlanEntry, spec: Extract<NoteChangeSpec, { type: 'review_accept' }>): PlanEntry {
  const item = entry.item ? {
    ...entry.item,
    ...(spec.word ? { word: spec.word } : {}),
    ...(spec.glossZh ? { glossZh: spec.glossZh } : {}),
    ...(spec.glossEn ? { glossEn: spec.glossEn } : {}),
  } : null;
  const before = entry.item ? normalizeKey(entry.item.word) : '';
  const roles = new Map(spec.roles.map(r => [normalizeKey(r.word), r.role]));
  const groups = entry.groups.map(group => {
    const kind = spec.groupKind ?? group.kind;
    const members = group.members.map((member): GroupMember => {
      const renamed = spec.word && member.word_key === before ? { ...member, word: spec.word, word_key: normalizeKey(spec.word) } : member;
      return { ...renamed, role: kind === '近义' ? roles.get(renamed.word_key) ?? roles.get(member.word_key) ?? renamed.role ?? '' : '' };
    });
    return { ...group, kind, members };
  });
  return { ...entry, item, groups };
}

const toOp = (spec: NoteChangeSpec): NoteChangeOp => {
  const { type, ...rest } = spec;
  return { op: type, ...rest };
};

export async function applyChange(spec: NoteChangeSpec, batchId: string, deps: ChangeDeps): Promise<ChangeUndo> {
  if (spec.type === 'habit') {
    const saved = await deps.saveHabit(spec.text);
    return { type: 'habit', id: saved.id };
  }
  if (spec.type === 'review_accept' || spec.type === 'review_discard') {
    const before = deps.review.batchId() === batchId ? deps.review.entry(spec.entryId) : undefined;
    if (!before) throw new Error(GONE);
    if (before.decision) throw new Error(before.decision === 'confirmed' ? '这条已经确认入库了。' : '这条已经丢弃了。');
    if (spec.type === 'review_discard') {
      deps.review.put({ ...before, decision: 'discarded' }, null, 1);
      return { type: 'discard', batchId, before };
    }
    const next = patchEntry(before, spec);
    if (next.item?.kind === 'fix' && !next.item.glossEn.trim()) throw new Error('这条改错还缺「改成的」，告诉 AI 应该改成什么，或在录笔记页自己填。');
    const request: NoteIngestRequest = toIngestRequest(batchId, deps.today(), [next]);
    const result = await deps.apply({ op: 'ingest', request });
    deps.review.put({ ...next, decision: 'confirmed' }, result.ingest, 1);
    return { type: 'accept', batchId, snapshot: result.snapshot, before, ingest: result.ingest };
  }
  const result = await deps.apply(toOp(spec));
  return { type: 'db', snapshot: result.snapshot };
}

export async function revertChange(undo: ChangeUndo, deps: ChangeDeps): Promise<void> {
  if (undo.type === 'discard') {
    if (deps.review.batchId() !== undo.batchId || !deps.review.entry(undo.before.id)) throw new Error(GONE);
    deps.review.put(undo.before, null, -1);
    return;
  }
  if (undo.type === 'habit') { await deps.deleteHabit(undo.id); return; }
  await deps.revert(undo.snapshot);
  if (undo.type === 'accept' && deps.review.batchId() === undo.batchId && deps.review.entry(undo.before.id)) {
    deps.review.put(undo.before, undo.ingest, -1);
  }
}
