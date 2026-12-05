// 116 笔记词的呈现与反查（纯函数）：把 note_struct_list 的结果整理成按词查得到的结构，
// 以及「想说 X 时，你记过」的判定、近义组里谁是升级词。不碰数据库、不碰界面。

import type { NoteGroupKind, NoteItemOut, NoteListResult, NoteRegister, NoteRole, NoteSense, WordGroupOut } from './noteStruct';
import { hasCjk, normalizeText, sameWordForm } from './text';

export interface NoteInfo {
  id: string;
  key: string;
  word: string;
  pos: string;
  glossZh: string;
  glossEn: string;
  senses: NoteSense[];
  register: NoteRegister;
  usageTip: string;
  example: string;
  tags: string[];
  headwordOnly: boolean;
  sourceLabel: string;
  sourcePage: string;
  bbox: [number, number, number, number] | null;
  extraSynonyms: string[];
  batchId: string;
  /** 117：在读出结果里的序号（按录入先后），首页「最近录入在前」用 */
  seq: number;
}

export interface Member { word: string; key: string; register: NoteRegister; role: NoteRole }

export interface GroupInfo { id: string; kind: NoteGroupKind; members: Member[]; diffNote: string; sourceLabel: string }

export interface NoteStruct {
  items: NoteInfo[];
  groups: GroupInfo[];
  itemByKey: Map<string, NoteInfo>;
  /** 117：课件表格（不参与词的呈现和反查，只在首页列表里看） */
  tables: NoteInfo[];
}

const parseArray = (text: string): unknown[] => {
  try { const value: unknown = JSON.parse(text || '[]'); return Array.isArray(value) ? value : []; } catch { return []; }
};
const strings = (text: string): string[] => parseArray(text).filter((x): x is string => typeof x === 'string' && x.trim() !== '');
const field = (value: unknown, name: string): string => {
  const hit = (value as Record<string, unknown> | null)?.[name];
  return typeof hit === 'string' ? hit : '';
};
const asRegister = (value: string): NoteRegister => (value === '正式' || value === '中性' || value === '口语' ? value : '');

const asRole = (value: string): NoteRole => (value === '升级词' || value === '原说法' ? value : '');

const parseBox = (text: string): NoteInfo['bbox'] => {
  const list = parseArray(text).map(Number);
  return list.length === 4 && list.every(Number.isFinite) && list[2] > 0 && list[3] > 0 ? list as [number, number, number, number] : null;
};

export const toInfo = (item: NoteItemOut, seq: number): NoteInfo => ({
  seq,
  id: item.id,
  key: normalizeText(item.word),
  word: item.word,
  pos: item.pos,
  glossZh: item.glossZh,
  glossEn: item.glossEn,
  senses: parseArray(item.senses).map(s => ({ gloss_zh: field(s, 'gloss_zh'), gloss_en: field(s, 'gloss_en'), example: field(s, 'example') })),
  register: asRegister(item.register),
  usageTip: item.usageTip,
  example: item.example,
  tags: strings(item.tags),
  headwordOnly: item.headwordOnly,
  sourceLabel: item.sourceLabel,
  sourcePage: item.sourcePage,
  bbox: parseBox(item.bbox),
  extraSynonyms: strings(item.extraSynonyms ?? '[]'),
  batchId: item.batchId,
});

const toGroup = (group: WordGroupOut): GroupInfo => ({
  id: group.id,
  kind: group.kind as NoteGroupKind,
  members: parseArray(group.members)
    .map(m => ({ word: field(m, 'word').trim(), key: normalizeText(field(m, 'word')), register: asRegister(field(m, 'register')), role: asRole(field(m, 'role')) }))
    .filter(m => m.word),
  diffNote: group.diffNote,
  sourceLabel: group.sourceLabel,
});

/** items 只收词条（表格单独放 tables，不参与词的呈现和反查）；同一个词有多条（两台设备各录过）时取第一条。 */
export function buildNoteStruct(list: NoteListResult): NoteStruct {
  const items: NoteInfo[] = [];
  const itemByKey = new Map<string, NoteInfo>();
  const tables: NoteInfo[] = [];
  for (const [seq, raw] of list.items.entries()) {
    if (raw.kind === 'table') { tables.push(toInfo(raw, seq)); continue; }
    if (raw.kind !== 'word') continue;
    const info = toInfo(raw, seq);
    if (itemByKey.has(info.key)) continue;
    itemByKey.set(info.key, info);
    items.push(info);
  }
  return { items, groups: list.groups.map(toGroup), itemByKey, tables };
}

export const emptyNoteStruct = (): NoteStruct => ({ items: [], groups: [], itemByKey: new Map(), tables: [] });

/** 一个词的语体：它自己的笔记条目标了就以条目为准，否则看组里标的。 */
export function registerOf(struct: NoteStruct, member: Member): NoteRegister {
  return struct.itemByKey.get(member.key)?.register || member.register;
}

export function groupsOf(struct: NoteStruct, word: string, kind: NoteGroupKind): GroupInfo[] {
  const key = normalizeText(word);
  return struct.groups.filter(group => group.kind === kind && group.members.some(m => m.key === key));
}

/**
 * 123 近义组里一个成员的分工。116、118、替换提醒都只认这一个判断。
 * 组里有人标了分工就照标的（没标的成员两边都不算）；整组都没标（旧数据）时退回语体：「正式」算升级词，其余算原说法。
 */
export function roleOf(struct: NoteStruct, group: GroupInfo, member: Member): NoteRole {
  if (group.members.some(m => m.role)) return member.role;
  return registerOf(struct, member) === '正式' ? '升级词' : '原说法';
}

/** 这个词在某个同时有原说法的近义组里是升级词。 */
export function isUpgradeWithPlain(struct: NoteStruct, word: string): boolean {
  const key = normalizeText(word);
  return groupsOf(struct, word, '近义').some(group =>
    group.members.some(m => m.key === key && roleOf(struct, group, m) === '升级词')
    && group.members.some(m => m.key !== key && roleOf(struct, group, m) === '原说法'));
}

/** 原说法：同一近义组里分工为原说法的其它成员（按出现顺序，去重）。 */
export function plainWords(struct: NoteStruct, word: string): string[] {
  const key = normalizeText(word);
  const seen = new Set<string>([key]);
  const out: string[] = [];
  for (const group of groupsOf(struct, word, '近义')) {
    for (const member of group.members) {
      if (seen.has(member.key) || roleOf(struct, group, member) !== '原说法') continue;
      seen.add(member.key);
      out.push(member.word);
    }
  }
  return out;
}

// ---------- 按意思反查 ----------

export interface LookupWord { word: string; key: string; chinese: string }
export interface LookupConfusable { word: string; key: string; chinese: string; groupId: string }

export interface NoteLookup {
  query: string;
  /** 「想说 X 时，你记过」：升级词（有笔记条目的） */
  upgrades: LookupWord[];
  /** 易混但不同义 */
  confusable: LookupConfusable[];
  /** AI / 词典补充的常见近义词，灰色显示，不是笔记 */
  extras: string[];
}

/** 一个笔记词的中文：条目的中文，没有就拼多义项的中文。 */
export const chineseOf = (item: NoteInfo | undefined): string =>
  item ? item.glossZh || item.senses.map(s => s.gloss_zh).filter(Boolean).join('；') : '';

// 太常见的虚词出现在几乎每条英文释义里，不能拿来反查。
const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'something', 'someone', 'make', 'not', 'are', 'was', 'one', 'sth', 'sb', 'its', 'into', 'than', 'more', 'very']);

/** 英文释义里按整词（含常见词形变化）出现了查询。 */
function englishMentions(text: string, q: string): boolean {
  if (q.length < 3 || STOPWORDS.has(q)) return false;
  const words = normalizeText(text).split(/[^a-z'-]+/).filter(Boolean);
  const size = q.split(' ').length;
  for (let i = 0; i + size <= words.length; i++) {
    if (sameWordForm(words.slice(i, i + size).join(' '), q)) return true;
  }
  return false;
}

function glossMentions(item: NoteInfo, q: string): boolean {
  if (hasCjk(q)) return q.length >= 2 && [item.glossZh, ...item.senses.map(s => s.gloss_zh)].some(text => normalizeText(text).includes(q));
  return [item.glossEn, ...item.senses.map(s => s.gloss_en)].some(text => englishMentions(text, q));
}

/**
 * 查询词命中某个近义组里升级词以外的成员（英文含词形变化），或命中笔记条目的中文 / 英文释义时，
 * 返回该组里的升级词（要有笔记条目）；一个都没有返回 null。
 * chineseFallback：笔记里没有这个词的条目时（比如易混组里顺带提到的词），从词库里取中文。
 */
export function lookupNotes(struct: NoteStruct, query: string, chineseFallback: (word: string) => string = () => ''): NoteLookup | null {
  const q = normalizeText(query);
  if (!q) return null;
  const isQuery = (word: string) => normalizeText(word) === q || (!hasCjk(q) && sameWordForm(word, q));
  const mentioned = new Set(struct.items.filter(item => glossMentions(item, q)).map(item => item.key));
  const isUpgrade = (group: GroupInfo, member: Member) => roleOf(struct, group, member) === '升级词';
  const matched = struct.groups.filter(group => group.kind === '近义' && group.members.some(member =>
    (!isUpgrade(group, member) && isQuery(member.word)) || mentioned.has(member.key)));

  const upgrades: LookupWord[] = [];
  const taken = new Set<string>();
  for (const group of matched) {
    for (const member of group.members) {
      const item = struct.itemByKey.get(member.key);
      if (!item || taken.has(member.key) || isQuery(member.word) || !isUpgrade(group, member)) continue;
      taken.add(member.key);
      upgrades.push({ word: item.word, key: item.key, chinese: chineseOf(item) || chineseFallback(item.word) });
    }
  }
  if (upgrades.length === 0) return null;

  const plain = new Set(matched.flatMap(group => group.members.filter(m => !isUpgrade(group, m)).map(m => m.key)));
  const confusable: LookupConfusable[] = [];
  const confused = new Set<string>();
  for (const group of struct.groups) {
    if (group.kind !== '易混') continue;
    if (!group.members.some(m => taken.has(m.key) || isQuery(m.word))) continue;
    for (const member of group.members) {
      if (taken.has(member.key) || confused.has(member.key) || plain.has(member.key) || isQuery(member.word)) continue;
      confused.add(member.key);
      confusable.push({ word: member.word, key: member.key, chinese: chineseOf(struct.itemByKey.get(member.key)) || chineseFallback(member.word), groupId: group.id });
    }
  }

  const extras: string[] = [];
  const known = new Set<string>([q, ...taken, ...confused, ...plain]);
  for (const word of upgrades) {
    for (const extra of struct.itemByKey.get(word.key)?.extraSynonyms ?? []) {
      const key = normalizeText(extra);
      if (known.has(key) || isQuery(extra)) continue;
      known.add(key);
      extras.push(extra);
    }
  }
  return { query: query.trim(), upgrades, confusable, extras: extras.slice(0, 6) };
}
