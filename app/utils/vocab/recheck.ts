import { definitionQuestion, prepareRecallRound, surfaceKey, surfaceOf, usageFromDraft, usageRequest } from './recall';
import type { ModelQuestionGenerator, QuestionWord, RecallQuestion, UsageGenerator } from './recall';

/**
 * 107 同日复检改成造句：出题（造句 → 回退填空）和判分失败的判断都放这里，两个面板共用，也方便单测。
 * 复检只写日志，不改到期计算（那部分在 RecallReview 里，和填空复检完全一样）。
 */

/** 复检出题结果：题目 + 一句说明（为什么回退成填空；正常造句题为空串），或者出不了题的中文原因。 */
export type RecheckOutcome = { question: RecallQuestion; note: string } | string;

export interface RecheckOptions {
  /** 填空出题（没配模型传 null）。 */
  generate: ModelQuestionGenerator | null;
  /** 造句出题（没配模型传 null）。 */
  generateUsage: UsageGenerator | null;
  /** 用户标过「这题出错了」的题面。 */
  exclude: ReadonlySet<string>;
  /** 本轮已经练过的题面；排重逻辑相同，但没题可换时要和「用户标错」分开提示。 */
  used?: ReadonlySet<string>;
  /** 提示语里的名词，新词首考传「新词」。 */
  noun?: string;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** 模型报错里带的 JSON 结构说明对用户没用，只留前半句。 */
const shortWhy = (error: unknown) => errorText(error).replace(/：需要 \{[\s\S]*\}。$/u, '').replace(/。$/u, '');

export const RECHECK_NO_MODEL = '没配置 AI 模型，造句题要 AI 出题和判分。';

/** 只出造句题；出不了返回中文原因（给界面当回退说明）。 */
export async function composeRecheck(
  word: QuestionWord,
  generateUsage: UsageGenerator | null,
  exclude: ReadonlySet<string>,
): Promise<{ question: RecallQuestion } | { reason: string }> {
  if (!generateUsage) return { reason: RECHECK_NO_MODEL };
  let drafts;
  try {
    drafts = await generateUsage([usageRequest(word, 'compose')]);
  } catch (error) {
    return { reason: `AI 出造句题失败（${shortWhy(error)}）。` };
  }
  const request = usageRequest(word, 'compose');
  const draft = drafts.find(item => item.id === request.id) ?? (drafts.length === 1 ? drafts[0] : undefined);
  if (!draft) return { reason: 'AI 没有给出造句题。' };
  const question = usageFromDraft(word, 'compose', draft);
  if (typeof question === 'string') return { reason: `AI 给的造句题不合格（${question}）。` };
  if (exclude.has(surfaceKey(word.id, surfaceOf(question)))) return { reason: 'AI 给的造句题和做过的重复了。' };
  return { question };
}

/** 复检出题：先试造句；不行回退到原来的填空，并在 note 里写明原因。 */
export async function prepareRecheck(word: QuestionWord, options: RecheckOptions): Promise<RecheckOutcome> {
  const exclude = new Set([...options.exclude, ...(options.used ?? [])]);
  const modelOn = options.generate !== null;
  const composed = await composeRecheck(word, options.generateUsage, exclude);
  if ('question' in composed) return { question: composed.question, note: '' };
  if (word.reverseRecall && !options.generateUsage) {
    const fill = definitionQuestion(word, '没配置 AI 模型，反向回想题改用英文释义填空。');
    if (!fill) {
      return modelOn
        ? `${composed.reason}这个词没有能换的题面。`
        : `${composed.reason}这个词没有能换的题面，配好 AI 后可以出造句题。`;
    }
    const key = surfaceKey(word.id, surfaceOf(fill));
    if (options.exclude.has(key)) {
      return `${composed.reason}这道英文释义题面你标过「这题出错了」，不再使用。`;
    }
    if (options.used?.has(key)) {
      return `${composed.reason}这个题面刚练过，没有别的题面可换了。${modelOn ? '' : '配好 AI 后可以出造句题。'}`;
    }
    return { question: fill, note: '没配置 AI 模型，造句题要 AI 出题和判分。这次复检改用英文释义填空。' };
  }
  // 反向回想题自身不是可复检的语境题；造句失败后按普通词条重新找例句 / 释义，
  // 避免把原反向题重新生成后误报成「没有别的语境」或「用户标过题面出错」。
  const recheckWord = word.reverseRecall ? { ...word, reverseRecall: undefined } : word;
  const round = await prepareRecallRound([recheckWord], {
    generate: options.generate, limit: 1, exclude: options.exclude, used: options.used, requireContext: true, ...(options.noun ? { noun: options.noun } : {}),
  });
  const question = round.questions[0];
  // 填空也出不了时，把造句没出成的原因一起带上，用户才知道为什么什么题都没有。
  if (!question) return `${composed.reason}填空复检也出不了：${round.skipped[0]?.reason ?? '没有别的语境可换。'}`;
  return { question, note: `${composed.reason}这次复检改用填空。` };
}

/**
 * 复检判分失败的判断：配了模型却拿到「待自评」，说明模型判分没成功（断网、格式错）。
 * 这种情况不能记成答错，也不让自评蒙混，界面提示重试。
 */
export function recheckGradeFailed(question: Pick<RecallQuestion, 'selfCheck' | 'format'>, modelOn: boolean, grade: { origin: string; kind: string }): boolean {
  return question.format === 'compose' && question.selfCheck && modelOn && grade.origin === 'self' && grade.kind === 'manual';
}

/** 复检里「存进我的例句」能存哪些句子：写对了可存原句；改后的句子（和原句不同时）总能存。 */
export function recheckSaveChoices(
  written: string,
  correct: boolean | null,
  grammarFix: string | undefined,
): { original: string | null; fixed: string | null } {
  const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
  const original = clean(written);
  const fix = clean(grammarFix ?? '');
  return {
    original: correct === true && original ? original : null,
    fixed: fix && fix !== original ? fix : null,
  };
}
