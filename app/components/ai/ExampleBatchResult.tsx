import React from 'react';
import type { AiTask } from '../../utils/aiTasks';
import type { ExampleBatchArgs, ExampleBatchRecord } from '../../utils/vocab/exampleBatch';

// 106「趁热造个句」的批量例句任务在 AI 小窗里的样子：只读列表（存、重试都在结果页的小卡上做），不显示模型的原始 JSON。
export default function ExampleBatchResult({ task }: { task: AiTask }) {
  const record = task.result as ExampleBatchRecord | undefined;
  const items = (task.resultArgs as ExampleBatchArgs | undefined)?.items ?? [];
  if (task.status === 'failed' && task.error) return <p role="alert" className="vocab-wrap mt-2 text-xs text-danger">{task.error}</p>;
  if (!record) return null;
  if (record.error) return <p role="alert" className="vocab-wrap mt-2 text-xs text-danger">{record.error}</p>;
  return (
    <ul className="mt-2 space-y-2" data-testid="batch-list">
      {items.map(item => {
        const example = record.sentences[item.id];
        return (
          <li key={item.id} className="vocab-note min-w-0">
            <div className="text-xs font-semibold text-ink">{item.word}</div>
            <p className="vocab-wrap font-serif text-sm text-ink">{example ? example.sentence : '（这个词模型没给出例句）'}</p>
          </li>
        );
      })}
    </ul>
  );
}
