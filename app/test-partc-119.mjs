/** 119 期末 C 部分专项：手写的假模型返回（按 11.24.pdf 第 12 页内容编写）→ 解析 → 入库请求；语料归段落和扩写练习的解析。
 * 纯逻辑，不联网。「写进数据库、重复导入不重复」用同一份请求在 Rust 里验：本脚本核对夹具
 * dev/fixtures/vocab/partc-119-request.json 和这里算出的入库请求一致，cargo test vocab::notestruct 把夹具导入两次。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundle = async entry => {
  const out = path.resolve('src-tauri/target/vocab-inbox-tests', `partc-${entry.replace(/\W/g, '')}-${process.pid}.mjs`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await build({
    entryPoints: [entry], bundle: true, format: 'esm', outfile: out,
    define: { 'import.meta.env.DEV': 'false' },
    plugins: [{
      name: 'node-tauri-http',
      setup(builder) {
        builder.onResolve({ filter: /^@tauri-apps\/plugin-http$/ }, args => ({ path: args.path, namespace: 'stub' }));
        builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const fetch = (...args) => globalThis.fetch(...args);' }));
      },
    }],
  });
  return import(pathToFileURL(out).href);
};
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const s = await bundle('utils/vocab/noteStruct.ts');
const p = await bundle('utils/vocab/partc.ts');

const fix = (original, revised, extra = {}) => ({ original, revised, reason: '', uncertain: false, uncertainReason: '', bbox: null, ...extra });
const RULE = 'Good vocabulary range but need to put priority on clarity, and watch out for over-interpretations';
const essayPage = '```json\n' + JSON.stringify({
  pageType: 'essay', items: [], groups: [],
  fixes: [
    fix('speaking of', 'regarding / in terms of', { bbox: [0.1, 0.2, 0.3, 0.04] }),
    fix('for the sake of', 'for'),
    fix('at the size of', 'with the dimensions of', { reason: '说尺寸要用 dimensions' }),
    fix('easily', 'with ease / straightforwardly'),
  ],
  rules: [{ text: RULE, uncertain: false, uncertainReason: '', bbox: null }],
}) + '\n```';

let n = 0;
const newId = () => `id${++n}`;
const input = (page, raw) => ({ page, label: `11.24.pdf 第 ${page} 页`, file: `p${page}.jpg`, result: s.parseNoteStructResponse(raw) });

// ---- 作文复盘页：解析 + 入库计划 ----
{
  const parsed = s.parseNoteStructResponse(essayPage);
  assert.equal(parsed.fixes.length, 4);
  assert.equal(parsed.rules.length, 1);
  assert.match(s.NOTE_STRUCT_PROMPT, /fixes/);

  const plan = s.buildNotePlan([input(12, essayPage)], newId);
  const request = s.toIngestRequest('batch-119', '2026-12-03', plan.entries);
  const fixes = request.items.filter(item => item.kind === 'fix');
  const rules = request.items.filter(item => item.kind === 'rule');
  assert.equal(fixes.length, 4);
  assert.equal(rules.length, 1);
  assert.equal(request.items.length, 5, '作文页不抽词');
  assert.deepEqual(fixes.map(f => [f.word, f.glossEn]), [
    ['speaking of', 'regarding / in terms of'], ['for the sake of', 'for'],
    ['at the size of', 'with the dimensions of'], ['easily', 'with ease / straightforwardly'],
  ]);
  assert.equal(fixes[2].glossZh, '说尺寸要用 dimensions');
  assert.equal(fixes[0].glossZh, '', '没写原因就留空');
  assert.equal(rules[0].word, RULE);
  assert.equal(fixes[0].sourceLabel, '11.24.pdf 第 12 页');
  assert.equal(fixes[0].bbox, '[0.1,0.2,0.3,0.04]');
  assert.deepEqual(plan.notes, []);
  assert.ok(plan.entries.every(entry => entry.level === 'sure'));

  // 同一页出现两次（重复页）：条数不变
  assert.equal(s.buildNotePlan([input(12, essayPage), input(13, essayPage)], newId).entries.length, 5);

  // Rust 那边用的夹具要和这里算出来的一致（改了解析要用 UPDATE_FIXTURE=1 重新生成）
  const fixture = 'dev/fixtures/vocab/partc-119-request.json';
  if (process.env.UPDATE_FIXTURE) fs.writeFileSync(fixture, `${JSON.stringify(request, null, 2)}\n`);
  assert.deepEqual(JSON.parse(fs.readFileSync(fixture, 'utf8')), request);

  const result = { batchId: 'b', wordsAdded: 0, reviewAdded: 0, coldAdded: 0, wordsExisting: 0, tablesAdded: 0, fixesAdded: 4, rulesAdded: 1, groupsAdded: 0, groupsMerged: 0, skipped: 0 };
  assert.match(s.summaryText(result, 0), /改错 4 条，规矩 1 条/);
  assert.equal(s.addIngestResults(result, result).fixesAdded, 8);
}

// ---- 拿不准的改动进「需要你看一下」 ----
{
  const raw = JSON.stringify({ pageType: 'essay', items: [], groups: [], fixes: [fix('the Internet', ''), fix('XX', 'YY', { uncertain: true, uncertainReason: '字迹不清' })], rules: [] });
  const plan = s.buildNotePlan([input(1, raw)], newId);
  assert.deepEqual(plan.entries.map(e => e.level), ['review', 'review']);
  assert.match(plan.entries[0].reason, /没认出改成什么/);
  assert.equal(plan.entries[1].reason, '字迹不清');
}

// ---- 页面内容整理 ----
const noteItem = (id, kind, word, extra = {}) => ({
  id, kind, wordKey: word.toLowerCase(), word, pos: '', glossZh: '', glossEn: '', senses: '[]', register: '', usageTip: '', example: '',
  tags: '[]', headwordOnly: false, sourceLabel: '12.3.pdf 第 2 页', sourcePage: '', bbox: '', batchId: 'b', wordId: '', extraSynonyms: '[]', section: '', ...extra,
});
const tagged = JSON.stringify(['期末语料收集']);
const list = {
  groups: [],
  items: [
    noteItem('c1', 'word', 'unique layout', { tags: tagged, section: '材料设计', example: 'its unique layout strikes a balance between …' }),
    noteItem('c2', 'word', 'synchronize', { tags: tagged, section: '功能技术' }),
    noteItem('c3', 'word', 'enable', { tags: tagged, section: '衔接' }),
    noteItem('c4', 'word', 'portable', { tags: tagged }),
    noteItem('c5', 'word', 'unrelated', { tags: JSON.stringify(['好东西']) }),
    noteItem('f1', 'fix', 'at the size of', { glossEn: 'with the dimensions of' }),
    noteItem('f2', 'fix', 'At the size of', { glossEn: 'with the dimensions of' }),
    noteItem('r1', 'rule', RULE),
  ],
};
const data = p.buildPartC(list);
{
  assert.deepEqual(data.corpus.map(e => e.id), ['c1', 'c2', 'c3', 'c4'], '只收带语料标签的');
  assert.equal(data.fixes.length, 1, '两台设备各录过的同一条只显示一条');
  assert.equal(data.rules[0].text, RULE);
  const groups = p.groupBySection(data.corpus);
  assert.deepEqual(groups.map(g => g.name), ['总体介绍', '尺寸外观', '材料设计', '功能技术', '优势结论', '衔接', '未归类']);
  assert.deepEqual(groups.at(-1).entries.map(e => e.id), ['c4']);
}

// ---- 归类结果解析：缺的放「未归类」，不存在的段落名丢弃并记警告 ----
{
  const targets = data.corpus;
  const prompt = p.buildClassifyPrompt(targets);
  assert.match(prompt, /its unique layout strikes a balance/, '例句要发给模型');
  const reply = JSON.stringify({ items: [{ id: '1', section: '材料设计' }, { id: '2', section: '性能参数' }, { id: '4', section: '尺寸外观' }, { id: '99', section: '衔接' }] });
  const result = p.parseClassify(targets, reply);
  assert.deepEqual(result.assign, [
    { itemId: 'c1', section: '材料设计' }, { itemId: 'c2', section: '未归类' }, { itemId: 'c3', section: '未归类' }, { itemId: 'c4', section: '尺寸外观' },
  ]);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /synchronize.*性能参数.*丢弃/);
  assert.throws(() => p.parseClassify(targets, '好的，分好了'), /模型返回格式不正确/);
}

// ---- 扩写练习 ----
{
  assert.equal(p.pickSection(data.corpus, () => 0), '材料设计', '优先抽有语料的内容段落');
  assert.notEqual(p.pickSection([], () => 0.99), '衔接');
  const task = p.parseTask('{"device":"a drone","note":"wt. 240g; foldable → easy transpt.","section":"乱写"}', '尺寸外观');
  assert.equal(task.section, '尺寸外观');
  assert.throws(() => p.parseTask('{"device":"x"}', '尺寸外观'), /格式不正确/);

  const materials = { note: 'unique layout → balance', device: 'a watch', section: '材料设计' };
  const prompt = p.buildJudgePrompt(materials, 'It has a layout.', data);
  for (const part of ['过度发挥', RULE, 'with the dimensions of', 'unique layout', 'enable']) assert.ok(prompt.includes(part), `判分提示词应含 ${part}`);
  const reply = JSON.stringify({ grammar: { ok: true, comment: '' }, coverage: { ok: false, missing: '漏了 balance' }, overreach: { found: true, added: 'waterproof' }, used: ['c1'], suggest: ['c1', 'c2', 'c9'], model: 'Its unique layout …' });
  const verdict = p.parseJudge(reply, data, '材料设计');
  assert.equal(verdict.overreach.found, true);
  assert.deepEqual(verdict.used.map(e => e.id), ['c1']);
  assert.deepEqual(verdict.suggest.map(e => e.id), ['c3'], '已用上的和不存在的不再推荐');
  assert.throws(() => p.parseJudge('{"grammar":{"ok":true},"coverage":{"ok":true}}', data, '材料设计'), /格式不正确/, '少了过度发挥这一项要报错');
  // 模型没挑：给同段落没用上的
  const none = p.parseJudge(JSON.stringify({ grammar: { ok: true }, coverage: { ok: true }, overreach: { found: false }, used: [], suggest: [], model: '' }), data, '材料设计');
  assert.deepEqual(none.suggest.map(e => e.id), ['c1']);

  const request = p.sentenceRequest(' Its layout is neat. ', materials, 'practice-1', '2026-12-03');
  assert.equal(request.items[0].kind, 'sentence');
  assert.equal(request.items[0].word, 'Its layout is neat.');
  assert.equal(request.items[0].section, '材料设计');
  assert.equal(request.items[0].sourceLabel, '练习');
  assert.deepEqual(request.items[0].tags, ['期末语料收集']);
}

console.log('partc-119 ok');
