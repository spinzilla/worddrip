// 107 复检改成造句：出题（造句 → 回退填空）、草稿解析（漏字段/格式错）、判分失败不算错、存例句选择。
// 真实出题/判分代码，不调用真实模型。用法（在 app 目录）：node test-recheck-107.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundled = path.resolve('src-tauri/target/vocab-recall-tests', `recheck-${process.pid}.mjs`);
fs.mkdirSync(path.dirname(bundled), { recursive: true });
await build({
  stdin: {
    contents: [
      "export * from './utils/vocab/recall.ts';",
      "export * from './utils/vocab/recheck.ts';",
      "export * from './utils/vocab/recallModel.ts';",
      "export * from './utils/vocab/evaluate.ts';",
      "export * from './utils/vocab/grading.ts';",
    ].join('\n'),
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  outfile: bundled,
  logLevel: 'silent',
  define: { 'import.meta.env.DEV': 'false' },
  plugins: [{
    name: 'node-tauri-http',
    setup(builder) {
      builder.onResolve({ filter: /^@tauri-apps\/plugin-http$/ }, args => ({ path: args.path, namespace: 'stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const fetch = (...args) => globalThis.fetch(...args);' }));
    },
  }],
});
const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) };
const m = await import(pathToFileURL(bundled).href);
fs.rmSync(bundled, { force: true });

const def = (english, examples = []) => [{ sourceFile: 'a.md', sourceLine: 1, pos: 'v.', english, chinese: '使恶化', examples }];
const EX1 = 'Without more investment, the policy could exacerbate the housing shortage in big cities.';
const EX2 = 'Heavy traffic tends to exacerbate air pollution in the centre of old towns every winter.';
const w = { id: 'exacerbate@1', word: 'exacerbate', definitions: def('to make a problem or situation worse', [{ seq: 1, sentence: EX1, ai: false }, { seq: 2, sentence: EX2, ai: false }]) };
const good = request => ({
  id: request.id, format: 'compose',
  instruction: `Write one sentence using ${request.word} to describe a group project in a university course. Use "the team" as the subject.`,
  original: '', reference: `The team's delay could [[${request.word}]] the stress before the deadline.`,
});
const none = new Set();

// ---------------------------------------------------------------- 1. 正常：出造句题
{
  const calls = [];
  const out = await m.prepareRecheck(w, { generate: null, generateUsage: async reqs => { calls.push(reqs); return reqs.map(good); }, exclude: none });
  assert.equal(typeof out, 'object');
  assert.equal(out.note, '', '造句题没有回退说明');
  assert.equal(out.question.format, 'compose');
  assert.equal(out.question.kind, 'sentence', '造句题写日志仍按句子类');
  assert.equal(out.question.selfCheck, true, '交给 AI 判');
  assert.equal(out.question.hint, '', '没有首字母提示');
  assert.equal(out.question.context, null, '没有填空框');
  assert.match(out.question.task.instruction, /exacerbate/, '题面给出目标词');
  assert.equal(out.question.chinese, '使恶化', '带中文意思');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].map(r => [r.word, r.format]), [['exacerbate', 'compose']], '只请求一道造句');
  assert.equal(calls[0].length, 1);
}

// ---------------------------------------------------------------- 2. 各种失败都回退填空，并写明原因
const fellBack = async (label, options, pattern) => {
  const out = await m.prepareRecheck(w, { generate: null, exclude: none, ...options });
  assert.equal(typeof out, 'object', `${label}：回退后仍有题`);
  assert.equal(out.question.format, 'fill', `${label}：回退成填空`);
  assert.ok(out.question.hint.length > 0 && out.question.context, `${label}：填空有首字母提示和语境句`);
  assert.match(out.note, pattern, `${label}：写明原因：${out.note}`);
  assert.ok(out.note.includes('填空'), `${label}：说明里讲了改用填空`);
  return out;
};
await fellBack('没配 AI', { generateUsage: null }, /没配置/);
await fellBack('出题请求抛错', { generateUsage: async () => { throw new Error('断网'); } }, /出造句题失败.*断网/);
await fellBack('格式错的报错只留前半句', {
  generateUsage: async () => { throw new Error('模型返回格式不正确：需要 {"tasks":[{"id":"…"}]}。'); },
}, /格式不正确/).then(out => assert.ok(!out.note.includes('"tasks"'), '报错里的 JSON 结构说明不给用户看'));
await fellBack('返回空清单', { generateUsage: async () => [] }, /没有给出造句题/);
await fellBack('草稿题型不对', { generateUsage: async reqs => reqs.map(r => ({ ...good(r), format: 'paraphrase' })) }, /不合格/);
await fellBack('造句要求里没写目标词', { generateUsage: async reqs => reqs.map(r => ({ ...good(r), instruction: 'Write one sentence about a group project in a university course today.' })) }, /没写出目标词/);
await fellBack('要求太笼统', { generateUsage: async reqs => reqs.map(r => ({ ...good(r), instruction: `Use ${r.word} in a sentence.` })) }, /笼统/);
await fellBack('参考答案没标目标词', { generateUsage: async reqs => reqs.map(r => ({ ...good(r), reference: 'The team has a problem.' })) }, /参考答案/);
await fellBack('参考答案为空（模型漏字段）', { generateUsage: async reqs => reqs.map(r => ({ ...good(r), reference: '' })) }, /参考答案为空/);
await fellBack('要求为空（模型漏字段）', { generateUsage: async reqs => reqs.map(r => ({ ...good(r), instruction: '' })) }, /为空/);
const dup = await m.prepareRecheck(w, { generate: null, generateUsage: async reqs => reqs.map(good), exclude: new Set() });
{
  const used = new Set([m.surfaceKey(w.id, m.surfaceOf(dup.question))]);
  await fellBack('造句和用过的重复', { generateUsage: async reqs => reqs.map(good), exclude: used }, /重复/);
}
// 填空也出不了（没例句、没配模型）：返回中文原因字符串，不抛错。
{
  const bare = { id: 'x', word: 'exacerbate', definitions: [] };
  const out = await m.prepareRecheck(bare, { generate: null, generateUsage: null, exclude: none });
  assert.equal(typeof out, 'string');
  assert.match(out, /没配置.*填空复检也出不了/, '填空也出不了时，把造句没出成的原因一起带上');
}
// 排除：首轮用过的填空题面不重复
{
  const out = await m.prepareRecheck(w, { generate: null, generateUsage: null, exclude: new Set([m.surfaceKey(w.id, m.surfaceOf(m.exampleQuestion(w)))]) });
  assert.equal(typeof out, 'object');
  assert.notEqual(m.surfaceOf(out.question), m.surfaceOf(m.exampleQuestion(w)), '填空回退也不重复首轮题面');
}

// ---------------------------------------------------------------- 3. 草稿解析：漏字段、格式错（真实解析函数）
assert.throws(() => m.parseUsageTasks('不是 JSON'), /格式不正确/);
assert.throws(() => m.parseUsageTasks('{"tasks":[{"id":"a","format":"compose","instruction":"x"}]}'), /格式不正确/, '漏 reference');
assert.throws(() => m.parseUsageTasks('{"tasks":[{"format":"compose","instruction":"x","reference":"y"}]}'), /格式不正确/, '漏 id');
assert.deepEqual(m.parseUsageTasks('{"tasks":[]}'), []);
assert.equal(m.parseUsageTasks('```json\n{"tasks":[{"id":"a","format":"compose","instruction":"i","reference":"r [[x]]"}]}\n```')[0].original, '', '没给 original 当空串');

// ---------------------------------------------------------------- 4. 判分结果：失败不算错
const composeQ = (await m.prepareRecheck(w, { generate: null, generateUsage: async reqs => reqs.map(good), exclude: none })).question;
const modelGrade = (verdict, extra = {}) => async () => ({
  usedTarget: true, grammarOk: true, taskOk: true, verdict, reason: '用法正确。', targetForm: 'exacerbate',
  grammarFix: 'The delay will exacerbate the stress.', academicUpgrade: 'The delay is likely to exacerbate the stress.', ...extra,
});
{
  const right = await m.evaluateAnswer(composeQ, 'The delay will exacerbate the stress.', { modelOn: true, grader: modelGrade('correct') });
  assert.equal(right.correct, true);
  assert.equal(right.grade.origin, 'model');
  assert.equal(m.recheckGradeFailed(composeQ, true, right.grade), false);
  const wrong = await m.evaluateAnswer(composeQ, 'The delay will exacerbate to stress.', { modelOn: true, grader: modelGrade('wrong') });
  assert.equal(wrong.correct, false);
  assert.equal(m.recheckGradeFailed(composeQ, true, wrong.grade), false, '判错不是失败');
  assert.equal(wrong.grade.model.grammarFix, 'The delay will exacerbate the stress.', '有改后的句子');
  // 模型抛错
  const broke = await m.evaluateAnswer(composeQ, 'The delay will exacerbate the stress.', { modelOn: true, grader: async () => { throw new Error('断网'); } });
  assert.equal(broke.correct, null, '失败时不判对错');
  assert.equal(m.recheckGradeFailed(composeQ, true, broke.grade), true, '识别为判分失败（不能算错）');
  // 模型漏字段（造句缺改后句子）：同样是失败
  const missing = await m.evaluateAnswer(composeQ, 'The delay will exacerbate the stress.', {
    modelOn: true, grader: async question => m.requireTaskFields(question, { usedTarget: true, grammarOk: true, verdict: 'correct', reason: 'ok', targetForm: 'x', grammarFix: '', academicUpgrade: '' }),
  });
  assert.equal(missing.correct, null);
  assert.equal(m.recheckGradeFailed(composeQ, true, missing.grade), true);
  // 没配 AI 的自评不算「失败」；空答案直接判错（原行为）
  const offline = await m.evaluateAnswer(composeQ, 'x exacerbate y', { modelOn: false });
  assert.equal(m.recheckGradeFailed(composeQ, false, offline.grade), false);
  const empty = await m.evaluateAnswer(composeQ, '  ', { modelOn: true, grader: modelGrade('correct') });
  assert.equal(empty.correct, false);
  // 填空题永远不走这个判断
  const fill = (await fellBack('回退用的填空', { generateUsage: null }, /没配置/)).question;
  assert.equal(m.recheckGradeFailed(fill, true, { origin: 'self', kind: 'manual' }), false);
}

// ---------------------------------------------------------------- 5. 存进我的例句
{
  const a = m.recheckSaveChoices('The delay will exacerbate the stress.', true, 'The delay will exacerbate the stress.');
  assert.deepEqual(a, { original: 'The delay will exacerbate the stress.', fixed: null }, '改后和原句一样只存一份');
  const b = m.recheckSaveChoices('The delay will exacerbate to stress.', false, 'The delay will exacerbate the stress.');
  assert.deepEqual(b, { original: null, fixed: 'The delay will exacerbate the stress.' }, '写错的只让存改后的');
  const c = m.recheckSaveChoices('  A  b\n c ', true, 'A b c, fine.');
  assert.deepEqual(c, { original: 'A b c', fixed: 'A b c, fine.' }, '空白压成单个空格');
  assert.deepEqual(m.recheckSaveChoices('x', false, undefined), { original: null, fixed: null });
}

// ---------------------------------------------------------------- 6. 手机假模型（phone-full）能对上真实提示词
{
  const { answerFor } = await import(pathToFileURL(path.resolve('dev/fixtures/phone-full/fake-model.mjs')).href);
  const reqs = [m.usageRequest(w, 'compose'), m.usageRequest({ ...w, id: 'p@1', word: 'mitigate' }, 'paraphrase')];
  const reply = answerFor(m.buildUsagePrompt(reqs));
  assert.equal(reply.kind, 'usage-tasks');
  const drafts = m.parseUsageTasks(reply.content);
  assert.equal(drafts.length, 2, '假模型按真实提示词里的清单回题（107 前 Items:/Tasks: 对不上，回空清单）');
  const comp = m.usageFromDraft(w, 'compose', drafts[0]);
  assert.equal(typeof comp, 'object', `假模型的造句题通过校验：${comp}`);
  const para = m.usageFromDraft({ ...w, id: 'p@1', word: 'mitigate' }, 'paraphrase', drafts[1]);
  assert.equal(typeof para, 'object', `假模型的改写题通过校验：${para}`);
  // 判分：GOOD 判对、FAKEFAIL 不是 JSON、其他判错
  const gradeOf = text => answerFor(m.buildGradingPrompt(comp, text));
  assert.equal(JSON.parse(gradeOf('GOOD We must exacerbate nothing.').content).verdict, 'correct');
  assert.equal(JSON.parse(gradeOf('We exacerbate it.').content).verdict, 'wrong');
  assert.throws(() => JSON.parse(gradeOf('FAKEFAIL exacerbate').content), '判分失败时回的不是 JSON');
  // 复检链路：假模型出的造句题能被 prepareRecheck 接住
  const viaFake = await m.prepareRecheck(w, {
    generate: null, exclude: none,
    generateUsage: async requests => m.parseUsageTasks(answerFor(m.buildUsagePrompt(requests)).content),
  });
  assert.equal(viaFake.question.format, 'compose');
}

console.log('107 复检造句单测全部通过');
