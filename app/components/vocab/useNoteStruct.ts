import { useEffect, useMemo, useState } from 'react';
import { noteStructApi } from '../../utils/vocab/api';
import { onVocabChanged } from '../../utils/vocab/manualAdd';
import { onNoteStructChanged } from '../../utils/vocab/noteChanged';
import { buildNoteStruct } from '../../utils/vocab/noteView';
import type { NoteStruct } from '../../utils/vocab/noteView';
import type { NoteListResult } from '../../utils/vocab/noteStruct';

/** 116：读一次笔记条目和关系组；改了（广播）、录入 / 撤回、重新显示页面时重读。读失败时当没有，不影响查词。 */
export function useNoteStruct(active = true): NoteStruct {
  const [list, setList] = useState<NoteListResult>({ items: [], groups: [] });
  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    let latest = 0;
    const load = () => {
      const token = ++latest;
      noteStructApi.list()
        .then(value => { if (alive && token === latest && value?.items) setList(value); })
        .catch(() => {});
    };
    load();
    const offNote = onNoteStructChanged(load);
    const offVocab = onVocabChanged(load);
    return () => { alive = false; offNote(); offVocab(); };
  }, [active]);
  return useMemo(() => buildNoteStruct(list), [list]);
}
