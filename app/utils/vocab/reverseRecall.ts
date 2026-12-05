import type { BrowseReviewWord } from './types';
import type { NoteListResult } from './noteStruct';
import type { ReverseRecallData } from './recall';
import { buildNoteStruct, roleOf } from './noteView';
import { normalizeText } from './text';

const parseArray = (value: string): unknown[] => {
  try {
    const parsed: unknown = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
};

/** 给首考/到期队列补上可出反向回想题的笔记关系组；不修改原词库数据。 */
export function attachReverseRecallData<T extends BrowseReviewWord>(words: readonly T[], notes: NoteListResult): (T & { reverseRecall?: ReverseRecallData })[] {
  const items = new Map(notes.items.filter(item => item.kind === 'word').map(item => [normalizeText(item.word), item]));
  const struct = buildNoteStruct(notes);
  const noteGroups = struct.groups.filter(group => group.kind === '近义');

  return words.map(word => {
    const item = notes.items.find(candidate => candidate.kind === 'word' && candidate.wordId === word.id)
      ?? items.get(normalizeText(word.word));
    if (!item || item.headwordOnly) return { ...word };

    for (const group of noteGroups) {
      const current = group.members.find(member => member.key === normalizeText(word.word));
      // 目标词要是升级词，题面用同组的原说法。
      if (!current || roleOf(struct, group, current) !== '升级词') continue;
      const others = group.members.filter(member => member.key !== current.key);
      const plainWords = others.filter(member => roleOf(struct, group, member) === '原说法').map(member => member.word);
      if (plainWords.length === 0) continue;
      const groupWords = group.members.map(member => member.word);
      const upgradeAlternatives = others
        .filter(member => roleOf(struct, group, member) === '升级词' && items.has(member.key))
        .map(member => items.get(member.key)!.word);
      const senses = parseArray(item.senses).flatMap(sense =>
        sense && typeof sense === 'object' && typeof (sense as { gloss_zh?: unknown }).gloss_zh === 'string'
          ? [(sense as { gloss_zh: string }).gloss_zh.trim()] : []);
      const reverseRecall: ReverseRecallData = {
        plainWords,
        groupWords,
        upgradeAlternatives,
        chinese: item.glossZh || senses.filter(Boolean).join('；'),
        pos: item.pos,
        usageTip: item.usageTip,
      };
      return { ...word, reverseRecall };
    }
    return { ...word };
  });
}
