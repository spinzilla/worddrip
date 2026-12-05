import React from 'react';
import type { AiTask } from '../../utils/aiTasks';
import { DIFF_NOTE_KIND } from '../../utils/vocab/noteAi';
import type { DiffRecord, UsageTipArgs, UsageTipRecord } from '../../utils/vocab/noteAi';

// 116：AI 小窗里替换提醒 / 易混辨析任务的结果块。结果自动写进词库（只填空着的），要改到词条页改。
export default function NoteAiResult({ task }: { task: AiTask }) {
  if (task.status === 'failed' && task.error) return <p role="alert" className="vocab-wrap mt-2 text-xs text-danger">{task.error}</p>;
  const record = task.result as (UsageTipRecord & DiffRecord) | undefined;
  if (!record) return null;
  const problem = record.error || record.saveError;
  if (problem) return <p role="alert" className="vocab-wrap mt-2 text-xs text-danger" data-testid="note-ai-error">{problem}</p>;
  const words = new Map(task.resultKind === DIFF_NOTE_KIND ? [] : (task.resultArgs as UsageTipArgs).items.map(item => [item.id, item.word]));
  return (
    <div className="mt-2 rounded-xl border border-line bg-page p-3 text-sm" data-testid="note-ai-result">
      {task.resultKind === DIFF_NOTE_KIND
        ? <p className="vocab-wrap text-ink">{record.diffNote}</p>
        : <ul className="space-y-1">{record.tips.filter(tip => tip.usageTip).map(tip => <li key={tip.itemId} className="vocab-wrap text-ink"><span className="font-medium">{words.get(tip.itemId)}</span>：{tip.usageTip}</li>)}</ul>}
      <p className="mt-2 text-xs text-mute">{record.saved ? '已写进词库（原来有内容的没有覆盖），可在词条页修改。' : '正在写进词库…'}</p>
    </div>
  );
}
