// 116：替换提醒 / 区别说明的任务做完后把结果写进库。装在 AI 任务中心上（utils/aiTasks/index.ts），
// 所以关掉详情页、切走页面，结果照样落库。只填空着的字段，不覆盖用户改过的内容。
import type { AiTask, AiTaskCenter } from '../aiTasks/center';
import { DIFF_NOTE_KIND, USAGE_TIP_KIND } from './noteAi';
import type { DiffArgs, DiffRecord, UsageTipRecord } from './noteAi';
import { notifyNoteStructChanged } from './noteChanged';

type Saveable = (UsageTipRecord | DiffRecord) & { error?: string; saved?: boolean; saveError?: string };

async function write(task: AiTask): Promise<void> {
  const { noteStructApi } = await import('./api');
  if (task.resultKind === USAGE_TIP_KIND) await noteStructApi.applyTips((task.result as UsageTipRecord).tips);
  else await noteStructApi.saveDiff({ id: (task.resultArgs as DiffArgs).groupId, diffNote: (task.result as DiffRecord).diffNote, onlyIfEmpty: true });
}

export function installNoteAiSaver(center: AiTaskCenter): void {
  const busy = new Set<string>();
  const check = () => {
    for (const task of center.getTasks()) {
      if (task.resultKind !== USAGE_TIP_KIND && task.resultKind !== DIFF_NOTE_KIND) continue;
      const record = task.result as Saveable | undefined;
      if (task.status !== 'done' || !record || record.error || record.saved || record.saveError || busy.has(task.id)) continue;
      busy.add(task.id);
      void write(task)
        .then(() => { center.updateResult(task.id, { ...record, saved: true }); notifyNoteStructChanged(); })
        .catch(error => { center.updateResult(task.id, { ...record, saveError: `写入词库失败：${error instanceof Error ? error.message : String(error)}` }); })
        .finally(() => { busy.delete(task.id); });
    }
  };
  center.subscribe(check);
  check();
}
