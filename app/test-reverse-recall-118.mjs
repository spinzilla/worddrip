// 118 按标签复习与反向回想题：纯函数判题、笔记资格和首考批次上限。
// 用法（在 app 目录）：node test-reverse-recall-118.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundled = path.resolve('src-tauri/target/vocab-recall-tests', `reverse-recall-${process.pid}.mjs`);
fs.mkdirSync(path.dirname(bundled), { recursive: true });
await build({
  stdin: {
    contents: [
      "export * from './utils/vocab/recall.ts';",
      "export * from './utils/vocab/evaluate.ts';",
      "export * from './utils/vocab/reverseRecall.ts';",
      "export * from './utils/vocab/noteStruct.ts';",
      "export * from './utils/vocab/firstTest.ts';",
      "export * from './utils/vocab/recheck.ts';",
    ].join('\n'),
    resolveDir: process.cwd(), loader: 'ts',
  },
  bundle: true, format: 'esm', outfile: bundled, logLevel: 'silent',
});
const f = await import(pathToFileURL(bundled).href);
fs.rmSync(bundled, { force: true });

const item = (word, register, wordId, { headwordOnly = false, glossZh = '增加', usageTip = '' } = {}) => ({
  id: `note:${word}`, kind: 'word', wordKey: word, word, pos: 'v.', glossZh, glossEn: '', senses: '[]', register,
  usageTip, example: '', tags: '["好东西"]', headwordOnly, sourceLabel: '笔记 12.3', sourcePage: '', bbox: '', batchId: 'b1', wordId, extraSynonyms: '[]',
});
const group = (words, registers, roles) => ({
  id: `group:${words[0]}`, kind: '近义', members: JSON.stringify(words.map((word, index) => ({ word, word_key: word, register: registers[index], ...(roles ? { role: roles[index] } : {}) }))),
  diffNote: '', sourceLabel: '笔记 12.3', batchId: 'b1',
});
const notes = {
  items: [
    item('cease', '正式', 'id:cease', { glossZh: '停止', usageTip: 'cease 后可接 to do 或名词' }),
    item('augment', '正式', 'id:augment', { glossZh: '增加' }),
    item('enhance', '正式', 'id:enhance', { glossZh: '增强' }),
    item('improve', '中性', 'id:improve'), item('increase', '中性', 'id:increase'),
    item('headword', '正式', 'id:headword', { headwordOnly: true }),
    item('languish', '正式', 'id:languish'),
    // 123：只有 role、语体全空；residence 这组是箭头反画的识别结果
    item('exacerbate', '', 'id:exacerbate', { glossZh: '加剧' }),
    item('worsen', '', 'id:worsen', { glossZh: '恶化' }),
  ],
  groups: [
    group(['cease', 'stop', 'end'], ['正式', '中性', '中性']),
    group(['augment', 'enhance', 'improve', 'increase'], ['正式', '正式', '中性', '中性']),
    group(['headword', 'headword-plain'], ['正式', '中性']),
    // 整组有 role 时只认 role：目标词标了升级词，但同组没有原说法
    group(['languish', 'languish-peer'], ['正式', '中性'], ['升级词', '']),
    group(['exacerbate', 'worsen'], ['', ''], ['升级词', '原说法']),
  ],
};
const def = (word, english = 'to stop something') => ({ sourceFile: 'test.md', sourceLine: 1, pos: 'v.', english, chinese: '停止', examples: [] });
const words = [
  { id: 'id:cease', word: 'cease', definitions: [def('cease')] },
  { id: 'id:augment', word: 'augment', definitions: [def('augment', 'to make something larger or better')] },
  { id: 'id:headword', word: 'headword', definitions: [def('headword')] },
  { id: 'id:languish', word: 'languish', definitions: [def('languish')] },
  { id: 'id:ordinary', word: 'ordinary', definitions: [def('ordinary')] },
  { id: 'id:exacerbate', word: 'exacerbate', definitions: [def('exacerbate')] },
  { id: 'id:worsen', word: 'worsen', definitions: [def('worsen')] },
];
const attached = f.attachReverseRecallData(words, notes);
const round = await f.prepareRecallRound(attached, { generate: null, limit: 10 });
const byTarget = new Map(round.questions.map(question => [question.target, question]));

assert.equal(byTarget.get('cease')?.format, 'reverse');
assert.match(byTarget.get('cease').meaning, /stop · end/);
assert.equal(byTarget.get('headword')?.format, 'fill', '只有词头不出反向回想题');
assert.notEqual(byTarget.get('languish')?.format, 'reverse', '组里没有原说法不出反向回想题');
// 123：近义组只有 role、语体全空 → 题面是原说法，答案是升级词
assert.equal(byTarget.get('exacerbate')?.format, 'reverse', '只有 role、语体全空的组能出反向回想题');
assert.equal(byTarget.get('exacerbate').meaning, 'worsen');
assert.deepEqual(byTarget.get('exacerbate').answers, ['exacerbate']);
assert.notEqual(byTarget.get('worsen')?.format, 'reverse', '原说法不当反向回想题的答案');
// 123：旧数据（整组没 role）退回语体，「正式」是升级词，空语体算原说法
const oldData = f.attachReverseRecallData([{ id: 'id:languish', word: 'languish', definitions: [] }], { items: notes.items, groups: [group(['languish', 'languish-plain'], ['正式', ''])] });
assert.deepEqual(oldData[0].reverseRecall?.plainWords, ['languish-plain']);
// 123：箭头反画。模型把原说法写在条目位置、升级词写在 synonyms 里且 role 标对 → 仍以升级词为答案
{
  const parsed = f.parseNoteStructResponse(JSON.stringify({ pageType: 'notes', items: [
    { word: 'stop', role: '原说法', synonyms: [{ word: 'terminate', role: '升级词' }] },
    { word: 'terminate', glossZh: '终止' },
  ] }));
  let n = 0;
  const request = f.toIngestRequest('b', '2026-12-04', f.buildNotePlan([{ page: 1, label: 'x', file: '', result: parsed }], () => `p${++n}`).entries);
  const reversed = {
    items: request.items.map(i => item(i.word, i.register, `id:${i.word}`, { glossZh: i.glossZh })),
    groups: request.groups.map((g, k) => ({ id: `g${k}`, kind: g.kind, members: JSON.stringify(g.members), diffNote: '', sourceLabel: '', batchId: 'b1' })),
  };
  const prepared = await f.prepareRecallRound(f.attachReverseRecallData([
    { id: 'id:stop', word: 'stop', definitions: [def('stop')] },
    { id: 'id:terminate', word: 'terminate', definitions: [def('terminate', 'to bring to an end')] },
  ], reversed), { generate: null, limit: 10 });
  const reverseQuestions = prepared.questions.filter(question => question.format === 'reverse');
  assert.deepEqual(reverseQuestions.map(question => [question.meaning, question.target]), [['stop', 'terminate']], '箭头反画时仍以升级词为答案');
}
assert.equal(byTarget.get('ordinary')?.format, 'fill', '没有笔记条目不出反向回想题');
const bareCount = round.questions.filter(question => question.source === 'definition' && question.format !== 'reverse').length;
assert.ok(round.notices.some(text => text.includes(`没配置模型：${bareCount} 题`)), '整体释义提示不把反向回想题算进去');

const judge = async (question, answer, modelOn, reverseJudge) => f.evaluateAnswer(question, answer, { modelOn, reverseJudge });
assert.equal((await judge(byTarget.get('cease'), 'cease', false)).correct, true);
assert.equal((await judge(byTarget.get('cease'), 'Ceased', false)).correct, true);
assert.equal((await judge(byTarget.get('augment'), 'enhance', false)).correct, true);
assert.match((await judge(byTarget.get('augment'), 'enhance', false)).grade.reason, /augment · enhance · improve · increase/);

const noAi = await judge(byTarget.get('cease'), 'halt', false);
assert.equal(noAi.correct, null, '没配 AI 的笔记外同义词进入自评分支');
const positive = await judge(byTarget.get('cease'), 'halt', true, async () => ({ canReplace: true, reason: '可以表示停止。' }));
assert.equal(positive.correct, true);
assert.match(positive.grade.reason, /cease/);
const negative = await judge(byTarget.get('cease'), 'banana', true, async () => ({ canReplace: false, reason: '意思不符合。' }));
assert.equal(negative.correct, false);
const failed = await judge(byTarget.get('cease'), 'halt', true, async () => { throw new Error('模拟网络失败'); });
assert.equal(failed.correct, null, '模型失败不直接计错');

const noAiRecheck = await f.prepareRecheck(attached[0], { generate: null, generateUsage: null, exclude: new Set() });
assert.equal(typeof noAiRecheck, 'object');
assert.equal(noAiRecheck.question.format, 'fill', '反向回想题没配 AI 时退回释义填空');
assert.match(noAiRecheck.question.meaning, /to stop something/);
assert.match(noAiRecheck.note, /改用英文释义填空/);
const usedFill = new Set([f.surfaceKey(attached[0].id, f.surfaceOf(noAiRecheck.question))]);
const repeatedRecheck = await f.prepareRecheck(attached[0], { generate: null, generateUsage: null, exclude: new Set(), used: usedFill });
assert.equal(typeof repeatedRecheck, 'string');
assert.match(repeatedRecheck, /刚练过/);
assert.doesNotMatch(repeatedRecheck, /这题出错了/);
assert.match(repeatedRecheck, /配好 AI 后可以出造句题/);
const modelWithoutUsage = await f.prepareRecheck(attached[0], { generate: async () => [], generateUsage: null, exclude: new Set(), used: usedFill });
assert.equal(typeof modelWithoutUsage, 'string');
assert.doesNotMatch(modelWithoutUsage, /配好 AI/, '配了模型但关掉造句混入时，不该再提示配好 AI');
const flaggedRecheck = await f.prepareRecheck(attached[0], { generate: null, generateUsage: null, exclude: usedFill });
assert.equal(typeof flaggedRecheck, 'string');
assert.match(flaggedRecheck, /这题出错了/);
assert.doesNotMatch(flaggedRecheck, /刚练过/);
const noDefinitionRecheck = await f.prepareRecheck({ ...attached[0], definitions: [] }, { generate: null, generateUsage: null, exclude: new Set() });
assert.equal(typeof noDefinitionRecheck, 'string');
assert.match(noDefinitionRecheck, /没有能换的题面，配好 AI 后可以出造句题/);
const noDefinitionWithModel = await f.prepareRecheck({ ...attached[0], definitions: [] }, { generate: async () => [], generateUsage: null, exclude: new Set() });
assert.equal(typeof noDefinitionWithModel, 'string');
assert.doesNotMatch(noDefinitionWithModel, /配好 AI/, '没有可换题面时也按真实模型配置提示');
const contextless = {
  ...attached[0], id: 'model-no-context@1', reverseRecall: undefined,
  definitions: attached[0].definitions.map(definition => ({ ...definition, examples: [] })),
};
const modelNoContext = await f.prepareRecallRound([contextless], { generate: async () => [], requireContext: true });
assert.equal(modelNoContext.questions.length, 0);
assert.match(modelNoContext.skipped[0].reason, /模型这次没给出能用的新语境，可以再试一次/);
assert.doesNotMatch(modelNoContext.skipped[0].reason, /没配置模型/, '配了模型但没可用语境时，不能误说没配置模型');

const mkBatchWord = (id, source) => ({ id, word: id, issue: '笔记 12.3', status: '🌱待考察', ord: Number(id.match(/\d+/)?.[0] ?? 0), source });
const noteBatch = f.firstTestBatch(Array.from({ length: 20 }, (_, i) => mkBatchWord(`note${i + 1}`, '笔记 12.3')), '笔记 12.3');
assert.equal(noteBatch.queue.length, 15, '笔记词首考上限为 15');
assert.equal(noteBatch.remaining, 5);
const ordinaryBatch = f.firstTestBatch(Array.from({ length: 10 }, (_, i) => mkBatchWord(`word${i + 1}`, '普通导入')), '笔记 12.3');
assert.equal(ordinaryBatch.queue.length, 7, '非笔记词仍按 7 个');

let mixedWords = [
  ...Array.from({ length: 20 }, (_, i) => ({ ...mkBatchWord(`note${i + 1}`, '笔记 12.3'), ord: i + 1 })),
  ...Array.from({ length: 10 }, (_, i) => ({ ...mkBatchWord(`word${i + 1}`, '普通导入'), ord: i + 21 })),
];
let mixedBatch = f.firstTestBatch(mixedWords, f.ALL_ISSUES);
assert.equal(mixedBatch.queue.length, 15);
assert.ok(mixedBatch.queue.every(word => word.source.startsWith('笔记')));
assert.equal(mixedBatch.remaining, 15);
mixedWords = mixedWords.map((word, index) => index < 15 ? { ...word, status: 'L1' } : word);
mixedBatch = f.firstTestBatch(mixedWords, f.ALL_ISSUES);
assert.equal(mixedBatch.queue.length, 5);
assert.ok(mixedBatch.queue.every(word => word.source.startsWith('笔记')));
mixedWords = mixedWords.map(word => word.source.startsWith('笔记') ? { ...word, status: 'L1' } : word);
mixedBatch = f.firstTestBatch(mixedWords, f.ALL_ISSUES);
assert.equal(mixedBatch.queue.length, 7);
assert.ok(mixedBatch.queue.every(word => !word.source.startsWith('笔记')));

console.log('118 反向回想单测通过：题型资格、本地/AI 判分分支和首考批次上限。');
