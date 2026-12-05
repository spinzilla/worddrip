import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundle = async entry => {
  const out = path.resolve('src-tauri/target/vocab-inbox-tests', `note-habits-125-${entry.replace(/\W/g, '')}-${process.pid}.mjs`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await build({ entryPoints: [entry], bundle: true, format: 'esm', outfile: out, define: { 'import.meta.env.DEV': 'false' } });
  return import(pathToFileURL(out).href);
};
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const h = await bundle('utils/vocab/noteHabits.ts');
const s = await bundle('utils/vocab/noteStruct.ts');
const v = await bundle('utils/vocab/noteView.ts');
const home = await bundle('utils/vocab/noteHome.ts');
const partc = await bundle('utils/vocab/partc.ts');
const reverse = await bundle('utils/vocab/reverseRecall.ts');
const jobs = await bundle('utils/vocab/noteStructJob.ts');

const habit = (id, text, createdAt) => ({ id, text, createdAt });
const empty = h.buildHabitPrompt([], '默认规则');
assert.deepEqual(empty, { prompt: '默认规则', used: 0, total: 0 });
console.log('无 habit 提示词：', JSON.stringify(empty.prompt));
const two = h.buildHabitPrompt([
  habit('h2', '树状图根上的词记成升级词。', '2026-12-04T02:00:00Z'),
  habit('h1', '同根词记成词族。', '2026-12-04T01:00:00Z'),
], '默认规则');
assert.equal(two.used, 2);
assert.match(two.prompt, /默认规则\n\n学生自己说明过的记笔记习惯/);
assert.match(two.prompt, /1\. 同根词记成词族。\n2\. 树状图根上的词记成升级词。/);
console.log('有 habit 提示词片段：', two.prompt.slice(two.prompt.indexOf('学生自己说明过')));

const many = Array.from({ length: 30 }, (_, i) => habit(`h${i}`, `${String(i + 1).padStart(2, '0')} ${'习惯内容'.repeat(45)}`, `2026-12-04T01:${String(i).padStart(2, '0')}:00Z`));
const clipped = h.buildHabitPrompt(many, '默认规则');
assert.ok(clipped.used < clipped.total && clipped.used > 0);
assert.ok(clipped.prompt.length < 3000 + '默认规则'.length);
assert.ok(clipped.prompt.includes('30 '));
assert.ok(!clipped.prompt.includes('01 '));
assert.equal(h.habitLimitNotice(clipped), `习惯太多，只用了最近 ${clipped.used} 条`);
console.log('截断结果：', h.habitLimitNotice(clipped));

const item = (id, kind, word, extra = {}) => ({
  id, kind, wordKey: word.toLowerCase(), word, pos: '', glossZh: '释义', glossEn: '', senses: '[]', register: '', usageTip: '', example: '',
  tags: '[]', headwordOnly: false, sourceLabel: '', sourcePage: '', bbox: '', batchId: 'b', wordId: id, extraSynonyms: '[]', section: '', ...extra,
});
const habitItem = item('habit-1', 'habit', '只按我的习惯理解', { tags: JSON.stringify(['期末语料收集', '习惯标签']) });
const wordItem = item('word-1', 'word', 'cease');
const list = { items: [habitItem, wordItem], groups: [] };
const struct = v.buildNoteStruct(list);
assert.deepEqual(struct.items.map(x => x.id), ['word-1'], '笔记列表 / 搜索数据不含 habit');
assert.equal(struct.itemByKey.has('只按我的习惯理解'), false);
assert.equal(home.homeRows(struct, '', null).some(row => row.id === 'habit-1'), false, '笔记首页不含 habit');
assert.equal(home.tagCounts(struct).some(x => x.tag === '习惯标签'), false, '首页标签统计不含 habit');
const c = partc.buildPartC(list);
assert.ok(c.rules.length === 0 && c.fixes.length === 0 && c.corpus.length === 0, 'Part C 规矩和语料不含 habit');
const recalled = reverse.attachReverseRecallData([{ id: 'habit-1', word: '只按我的习惯理解', definitions: [] }], { items: [habitItem], groups: [] });
assert.equal(recalled[0].reverseRecall, undefined, '118 出题数据不含 habit');

const runJob = async habits => {
  const prompts = [];
  let id = 0;
  const job = jobs.createNoteStructJob({
    recognize: async (_image, _hooks, _signal, prompt) => { prompts.push(prompt); return s.parseNoteStructResponse('{"pageType":"cover","items":[],"groups":[]}'); },
    listHabits: async () => habits,
    savePage: async () => {}, ingest: async () => { throw new Error('空白页不应入库'); }, undo: async () => { throw new Error('不用撤回'); },
    now: () => 1000, today: () => '2026-12-04', newId: () => `id${++id}`, getModel: () => 'fake', modelReady: () => true, concurrency: 1,
  });
  job.addPages([{ id: 'p1', label: '空白', base64: 'eA==', mimeType: 'image/jpeg', thumb: '' }]);
  await job.start();
  assert.equal(job.getState().error, '');
  return { prompt: prompts[0], notice: job.getState().notice };
};
const without = await runJob([]);
assert.equal(without.prompt, s.NOTE_STRUCT_PROMPT, '没有习惯时识别提示词原样不变');
const withHabit = await runJob([habit('h1', '同根词记成词族。', '2026-12-04T01:00:00Z')]);
assert.match(withHabit.prompt, /学生自己说明过的记笔记习惯[\s\S]*1\. 同根词记成词族。/);
const over = await runJob(many);
assert.equal(over.notice, h.habitLimitNotice(clipped), '任务把截断提示显示到录笔记面板');
assert.ok(over.prompt.includes('30 '));
console.log('125 记笔记习惯单测通过');
