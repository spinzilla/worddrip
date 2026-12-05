// 119 C 部分专项里调模型、写库的部分（纯函数在 partc.ts）。
import { noteStructApi } from './api';
import { notifyVocabChanged } from './manualAdd';
import { postChat } from './recallModel';
import {
  buildClassifyPrompt, buildJudgePrompt, buildTaskPrompt, CLASSIFY_BATCH_MAX, parseClassify, parseJudge, parseTask, sentenceRequest, UNSORTED,
  type CorpusEntry, type PartCData, type PracticeTask, type PracticeVerdict,
} from './partc';

export interface ClassifyOutcome { count: number; warnings: string[] }

let inflight: Promise<ClassifyOutcome> | null = null;

/**
 * 把一批语料发给模型归段落（一次请求）。正在归类时再叫一次拿到同一个结果，不会重复发。
 * retry = 用户手动点「让 AI 归类未归类的」：只写认出了段落的；
 * 否则是新语料的自动归类：只填还没归类过的，认不出的记成「未归类」（以后不再自动重发）。
 */
export function classifyCorpus(entries: readonly CorpusEntry[], retry = false): Promise<ClassifyOutcome> {
  if (inflight) return inflight;
  const batch = entries.slice(0, CLASSIFY_BATCH_MAX);
  inflight = (async () => {
    const result = parseClassify(batch, await postChat(buildClassifyPrompt(batch), 120_000));
    if (result.warnings.length) console.warn('[C 部分归类]', result.warnings.join('；'));
    const assign = retry ? result.assign.filter(a => a.section !== UNSORTED) : result.assign;
    const count = assign.length ? await noteStructApi.setSections(assign, !retry) : 0;
    notifyVocabChanged();
    return { count, warnings: result.warnings };
  })().finally(() => { inflight = null; });
  return inflight;
}

export const setSection = async (itemId: string, section: string): Promise<void> => {
  await noteStructApi.setSections([{ itemId, section }], false);
  notifyVocabChanged();
};

export const askTask = async (section: string, avoid = ''): Promise<PracticeTask> =>
  parseTask(await postChat(buildTaskPrompt(section, avoid)), section);

export const askJudge = async (task: PracticeTask, sentence: string, data: PartCData): Promise<PracticeVerdict> =>
  parseJudge(await postChat(buildJudgePrompt(task, sentence, data)), data, task.section);

/** 返回 false = 这句以前存过了。 */
export async function saveSentence(sentence: string, task: PracticeTask): Promise<boolean> {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const result = await noteStructApi.ingest(sentenceRequest(sentence, task, `practice-${now.getTime()}`, date));
  notifyVocabChanged();
  return (result.sentencesAdded ?? 0) > 0;
}
