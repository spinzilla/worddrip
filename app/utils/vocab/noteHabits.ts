import { NOTE_STRUCT_PROMPT } from './noteStruct';

export interface NoteHabit { id: string; text: string; createdAt: string }
export interface HabitPrompt { prompt: string; used: number; total: number }

export const HABIT_PROMPT_LIMIT = 3000;
const HEADING = '学生自己说明过的记笔记习惯（和上面的默认规则冲突时，以这里为准）：';
const section = (habits: readonly NoteHabit[]): string => `\n\n${HEADING}\n${habits.map((habit, index) => `${index + 1}. ${habit.text.trim()}`).join('\n')}`;

/** 习惯按创建时间排；太多时从最新的一批往前收，最终仍按时间顺序编号。 */
export function buildHabitPrompt(habits: readonly NoteHabit[], base: string = NOTE_STRUCT_PROMPT): HabitPrompt {
  const ordered = habits.map((habit, index) => ({ habit, index }))
    .filter(({ habit }) => habit.text.trim())
    .sort((a, b) => a.habit.createdAt.localeCompare(b.habit.createdAt) || a.index - b.index)
    .map(({ habit }) => habit);
  if (!ordered.length) return { prompt: base, used: 0, total: 0 };
  const selected: NoteHabit[] = [];
  for (const habit of [...ordered].reverse()) {
    const next = [habit, ...selected];
    if (section(next).length <= HABIT_PROMPT_LIMIT) selected.unshift(habit);
  }
  return { prompt: `${base}${section(selected)}`, used: selected.length, total: ordered.length };
}

export const habitLimitNotice = (result: HabitPrompt): string => result.used < result.total ? `习惯太多，只用了最近 ${result.used} 条` : '';
