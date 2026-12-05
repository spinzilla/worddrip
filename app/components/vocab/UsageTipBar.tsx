import React, { useState, useSyncExternalStore } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { aiTasks } from '../../utils/aiTasks';
import { TIP_BATCH_MAX, tipTargets, USAGE_TIP_KIND } from '../../utils/vocab/noteAi';
import type { UsageTipRecord } from '../../utils/vocab/noteAi';
import { noteAiReady, pendingTipIds, startUsageTips } from '../../utils/vocab/noteAiTask';
import type { NoteStruct } from '../../utils/vocab/noteView';

// 116 词库页：给还缺替换提醒的笔记词补一批（一次请求，最多 30 个）。没配 AI 时整条不显示。

export default function UsageTipBar({ struct }: { struct: NoteStruct }) {
  const tasks = useSyncExternalStore(aiTasks.subscribe, aiTasks.getTasks);
  const [startError, setStartError] = useState('');
  const targets = tipTargets(struct);
  if (!noteAiReady() || targets.length === 0) return null;
  const pending = pendingTipIds(tasks);
  const running = pending.size > 0;
  const last = tasks.find(task => task.resultKind === USAGE_TIP_KIND);
  const record = last?.result as UsageTipRecord | undefined;
  const problem = !running && last ? (last.status === 'failed' ? last.error : record?.error || record?.saveError) : '';
  const start = () => {
    const outcome = startUsageTips(targets);
    setStartError(outcome.ok === false ? outcome.reason : '');
  };
  return (
    <div className="mt-3 rounded-xl border border-line bg-shade/40 px-3 py-2.5 text-sm" data-testid="usage-tip-bar">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-mute">
          {running ? `正在给 ${pending.size} 个笔记词生成替换提醒（在 AI 小窗里能看到）` : `有 ${targets.length} 个笔记词还没有替换提醒。${targets.length > TIP_BATCH_MAX ? `一次最多 ${TIP_BATCH_MAX} 个。` : ''}`}
        </span>
        <button type="button" onClick={start} disabled={running} className="note-btn note-btn-primary" data-testid="usage-tip-start">
          {running ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}{running ? '生成中…' : problem ? '重试' : '给笔记词补替换提醒'}
        </button>
      </div>
      {(startError || problem) && <p role="alert" className="vocab-wrap mt-1.5 text-xs text-danger" data-testid="usage-tip-error">{startError || problem}</p>}
    </div>
  );
}
