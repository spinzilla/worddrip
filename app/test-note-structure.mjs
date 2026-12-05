/** 115 笔记结构：手写的假模型返回（按 12.3.pdf 第 2 页内容编写）→ 解析 → 入库计划 → 任务流程。纯逻辑，不联网。
 * 数据库那一半（新建 / 去重 / 复习状态 / 撤回）在 Rust：cargo test vocab::notestruct。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundle = async entry => {
  const out = path.resolve('src-tauri/target/vocab-inbox-tests', `note-struct-${entry.replace(/\W/g, '')}-${process.pid}.mjs`);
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
const j = await bundle('utils/vocab/noteStructJob.ts');
const r = await bundle('utils/vocab/noteRoot.ts');

// 12.3.pdf 第 2 页（手写的假模型返回，用 ``` 包着，顺便测解析代码块）
const notesPage = '```json\n' + JSON.stringify({
  pageType: 'notes',
  items: [
    { kind: 'word', word: 'intriguing', pos: 'adj', glossZh: '有趣的', glossEn: '', senses: [], register: '中性', role: '升级词', synonyms: [{ word: 'curious', register: '中性', role: '原说法' }], example: '', tags: [], headwordOnly: false, bbox: [0.05, 0.1, 0.5, 0.06], uncertain: false, reason: '' },
    { kind: 'word', word: 'stagnate', pos: 'v', glossZh: '停滞', glossEn: '', senses: [], register: '正式', synonyms: [], example: '', tags: [], headwordOnly: false, bbox: null, uncertain: false, reason: '' },
    { kind: 'word', word: 'intuitive', pos: 'adj', glossZh: '直觉的', glossEn: '', senses: [], register: '', synonyms: [], example: '', tags: [], headwordOnly: false, bbox: [0.1, 0.4, 0.4, 0.05], uncertain: true, reason: '语体拿不准' },
    { kind: 'word', word: 'layout', pos: 'n', glossZh: '布局', glossEn: '', senses: [], register: '中性', synonyms: [], example: '', tags: ['#期末语料收集'], headwordOnly: false, bbox: null, uncertain: false, reason: '' },
    { kind: 'word', word: 'fulfil', pos: '', glossZh: '', glossEn: '', senses: [], register: '', synonyms: [], example: '', tags: [], headwordOnly: true, bbox: null, uncertain: false, reason: '' },
  ],
  groups: [
    { kind: '同形', members: [{ word: 'dedicate', register: '' }, { word: 'dictate', register: '' }, { word: 'detect', register: '' }], diffNote: '', uncertain: false, reason: '' },
    { kind: '易混', members: [{ word: 'bulky', register: '' }, { word: 'chunky', register: '' }], diffNote: '', uncertain: false, reason: '' },
  ],
}) + '\n```';

const cover = JSON.stringify({ pageType: 'cover', items: [], groups: [] });
const essay = JSON.stringify({ pageType: 'essay', items: [], groups: [] });

let n = 0;
const newId = () => `id${++n}`;
const pageInput = (page, label, raw) => ({ page, label, file: `f${page}.jpg`, result: s.parseNoteStructResponse(raw) });

// ---- 解析 ----
{
  const parsed = s.parseNoteStructResponse(notesPage);
  assert.equal(parsed.pageType, 'notes');
  assert.equal(parsed.items.length, 5);
  assert.deepEqual(parsed.items[3].tags, ['期末语料收集'], '标签去掉开头的 #');
  assert.equal(s.parseNoteStructResponse(cover).pageType, 'cover');
  assert.throws(() => s.parseNoteStructResponse('不是 JSON'), /模型返回格式不正确/);
  assert.throws(() => s.parseNoteStructResponse('{"items":[{"word":""}]}'), /缺少 word/);
  assert.throws(() => s.parseNoteStructResponse('{"items":[],"groups":[{"kind":"乱写","members":[]}]}'), /kind/);
  // 驼峰 / 下划线两种写法都认
  const snake = s.parseNoteStructResponse('{"pageType":"notes","items":[{"word":"x","gloss_zh":"甲","headword_only":true}]}');
  assert.equal(snake.items[0].glossZh, '甲');
  assert.equal(snake.items[0].headwordOnly, true);
}

// ---- 入库计划 ----
const planOf = pages => s.buildNotePlan(pages, newId);
const pages = [pageInput(1, '12.3.pdf 第 1 页', cover), pageInput(2, '12.3.pdf 第 2 页', notesPage), pageInput(3, '12.3.pdf 第 3 页', essay)];
const plan = planOf(pages);
{
  const groups = plan.entries.flatMap(entry => entry.groups);
  const byKind = kind => groups.filter(group => group.kind === kind);
  assert.equal(byKind('同形').length, 1);
  assert.equal(byKind('同形')[0].members.length, 3);
  assert.equal(byKind('易混').length, 1);
  assert.deepEqual(byKind('易混')[0].members.map(m => m.word).sort(), ['bulky', 'chunky']);
  assert.equal(byKind('近义').length, 1);
  assert.deepEqual(byKind('近义')[0].members.map(m => m.word), ['intriguing', 'curious']);
  assert.equal(byKind('近义')[0].members[0].register, '中性');
  assert.deepEqual(byKind('近义')[0].members.map(m => m.role), ['升级词', '原说法']);

  const itemOf = word => plan.entries.find(entry => entry.item?.word === word);
  assert.equal(s.statusForTags(itemOf('layout').item.tags), '🌱待考察');
  assert.equal(s.statusForTags(itemOf('stagnate').item.tags), '🧊冷库');
  assert.equal(itemOf('fulfil').item.headwordOnly, true);
  assert.equal(itemOf('fulfil').level, 'headword');
  assert.equal(itemOf('intuitive').level, 'review');
  assert.equal(itemOf('intuitive').reason, '语体拿不准');
  assert.equal(itemOf('layout').level, 'sure');
  assert.equal(itemOf('intriguing').item.bbox, '[0.05,0.1,0.5,0.06]');
  assert.equal(itemOf('intriguing').item.sourceLabel, '12.3.pdf 第 2 页');
  assert.equal(itemOf('intriguing').item.sourcePage, 'f2.jpg');

  // 封面静默跳过；什么都没认出的作文页留一行说明（作文页怎么抽改错和规矩见 test-partc-119.mjs）
  assert.deepEqual(plan.notes, ['第 3 页是作文复盘，但没认出红笔改动或总评']);
  assert.equal(plan.entries.every(entry => entry.page === 2), true);
  assert.equal(s.pageRangeLabel([11, 12]), '11–12');
  assert.equal(s.pageRangeLabel([3, 5, 6]), '3、5–6');
}

// ---- 同一份数据导入两次：条目、组数量不变 ----
{
  const twice = planOf([pageInput(1, '12.3.pdf 第 1 页', cover), pageInput(2, '12.3.pdf 第 2 页', notesPage), pageInput(3, '12.3.pdf 第 3 页', notesPage)]);
  assert.equal(twice.entries.length, plan.entries.length);
  assert.equal(twice.entries.flatMap(entry => entry.groups).length, plan.entries.flatMap(entry => entry.groups).length);
  // 来源保留第一次的页
  assert.equal(twice.entries.find(entry => entry.item?.word === 'layout').item.sourceLabel, '12.3.pdf 第 2 页');
  // 先只有词头、后面页有内容 → 用有内容的
  const head = JSON.stringify({ pageType: 'notes', items: [{ word: 'fulfil', headwordOnly: true }] });
  const full = JSON.stringify({ pageType: 'notes', items: [{ word: 'fulfil', glossZh: '履行' }] });
  const merged = planOf([pageInput(1, 'a 第 1 页', head), pageInput(2, 'a 第 2 页', full)]);
  assert.equal(merged.entries.length, 1);
  assert.equal(merged.entries[0].item.glossZh, '履行');
  assert.equal(merged.entries[0].level, 'sure');
}

// ---- 123：role 缺失或乱填规整成 ''；提示词要点 ----
{
  const parsed = s.parseNoteStructResponse(JSON.stringify({ items: [{ word: 'a', role: '正式', synonyms: ['b', { word: 'c', role: 5 }, { word: 'd', role: ' 原说法 ' }] }], groups: [{ kind: '近义', members: ['e', { word: 'f', role: '升级词' }, { word: 'g', role: 'upgrade?' }] }] }));
  assert.equal(parsed.items[0].role, '');
  assert.deepEqual(parsed.items[0].synonyms.map(m => m.role), ['', '', '原说法']);
  assert.deepEqual(parsed.groups[0].members.map(m => m.role), ['', '升级词', '']);
  assert.doesNotMatch(s.NOTE_STRUCT_PROMPT, /箭头方向不统一/);
  for (const part of [/不看箭头朝哪边/, /树状图/, /升级词/, /原说法/, /residence \/ resident/, /记成一条/]) assert.match(s.NOTE_STRUCT_PROMPT, part);
}

// ---- 123：同根词兜底改成词族 ----
{
  assert.equal(r.sameRoot('residence', 'resident'), true);
  assert.equal(r.sameRoot('remainder', 'remain'), true);
  assert.equal(r.sameRoot('recruitment', 'recruit'), true);
  assert.equal(r.sameRoot('cease', 'stop'), false);
  assert.equal(r.sameRoot('augment', 'enhance'), false);
  assert.equal(r.sameRoot('dedicate', 'detect'), false);
  assert.equal(r.sameRoot('intriguing', 'curious'), false);
  assert.equal(r.sameRoot('consider', 'consist'), false);

  const planned = (items, groups = []) => {
    let k = 0;
    return s.buildNotePlan([{ page: 1, label: 'x', file: '', result: s.parseNoteStructResponse(JSON.stringify({ items, groups })) }], () => `r${++k}`)
      .entries.flatMap(entry => entry.groups).map(group => [group.kind, group.members.map(m => m.word).join('/')]);
  };
  const syn = (word, ...others) => ({ word, synonyms: others.map(other => ({ word: other })) });
  assert.deepEqual(planned([syn('residence', 'resident')]), [['词族', 'residence/resident']]);
  assert.deepEqual(planned([syn('remainder', 'remain')]), [['词族', 'remainder/remain']]);
  for (const [a, b] of [['cease', 'stop'], ['augment', 'enhance'], ['dedicate', 'detect'], ['intriguing', 'curious']]) assert.deepEqual(planned([syn(a, b)]), [['近义', `${a}/${b}`]]);
  assert.deepEqual(planned([syn('remainder', 'remain', 'rest', 'leftover')]), [['近义', 'rest/leftover'], ['词族', 'remainder/remain']]);
  assert.deepEqual(planned([syn('residence', 'resident', 'home')]), [['词族', 'residence/resident']], '剩一个词时近义组不要了');
  assert.deepEqual(planned([], [{ kind: '近义', members: ['residence', 'resident'] }]), [['词族', 'residence/resident']]);
  assert.deepEqual(planned([], [{ kind: '易混', members: ['residence', 'resident'] }]), [['易混', 'residence/resident']], '只处理近义组');
  // 同一组出现两次、第一次没标分工：用后一次的
  let k = 0;
  const filled = s.buildNotePlan([{ page: 1, label: 'x', file: '', result: s.parseNoteStructResponse(JSON.stringify({ items: [syn('cease', 'stop')], groups: [{ kind: '近义', members: [{ word: 'stop', role: '原说法' }, { word: 'cease', role: '升级词' }] }] })) }], () => `s${++k}`);
  assert.deepEqual(filled.entries.flatMap(e => e.groups).map(g => g.members.map(m => m.role)), [['升级词', '原说法']]);
}

// ---- 汇总文案 ----
{
  const result = { batchId: 'b', wordsAdded: 38, reviewAdded: 12, coldAdded: 26, wordsExisting: 0, tablesAdded: 2, groupsAdded: 9, groupsMerged: 0, skipped: 0 };
  assert.equal(s.summaryText(result, 5), '入库 38 条（进复习 12 条，冷库 26 条），关系 9 组，表格 2 张；有 5 条需要你看一下');
  assert.match(s.summaryText(result, 0), /没有需要你看/);
  assert.match(s.summaryText({ ...result, wordsExisting: 3, skipped: 2 }, 0), /3 个词词库里已有.*2 条以前录过/);
}

// ---- 任务流程（假识别 / 假库）----
const makeJob = (overrides = {}) => {
  const ingests = [];
  const undone = [];
  const saved = [];
  let clock = 1000;
  const raws = new Map();
  const job = j.createNoteStructJob({
    listHabits: async () => [],
    recognize: async image => {
      const raw = raws.get(image.base64);
      if (raw === 'FAIL') throw new Error('连接视觉模型失败，请检查网络、接口地址和密钥后重试。');
      return s.parseNoteStructResponse(raw);
    },
    savePage: async (file, base64) => { saved.push([file, base64]); },
    ingest: async request => {
      ingests.push(request);
      const words = request.items.filter(item => item.kind === 'word');
      const review = words.filter(item => s.statusForTags(item.tags) === '🌱待考察').length;
      return { batchId: request.batchId, wordsAdded: words.length, reviewAdded: review, coldAdded: words.length - review, wordsExisting: 0, tablesAdded: request.items.length - words.length, groupsAdded: request.groups.length, groupsMerged: 0, skipped: 0 };
    },
    undo: async batchId => { undone.push(batchId); return { items: 5, words: 5, groups: 3 }; },
    now: () => (clock += 10),
    today: () => '2026-12-03',
    newId: (() => { let k = 0; return () => `j${++k}`; })(),
    getModel: () => 'fake-vision',
    modelReady: () => true,
    concurrency: 2,
    ...overrides,
  });
  return { job, ingests, undone, saved, raws };
};
const pg = id => ({ id, label: `12.3.pdf 第 ${id.slice(1)} 页`, thumb: '', base64: id, mimeType: 'image/jpeg' });

{
  const { job, ingests, undone, saved, raws } = makeJob();
  raws.set('p1', cover); raws.set('p2', notesPage);
  job.addPages([pg('p1'), pg('p2')]);
  await job.start();
  const state = job.getState();
  assert.equal(state.running, false);
  assert.equal(state.error, '');
  assert.equal(saved.length, 2, '每页原图都存本机');
  assert.equal(ingests.length, 1, '有把握的 + 只有词头的一次写库');
  const first = ingests[0];
  assert.equal(first.items.map(item => item.word).includes('intuitive'), false, '拿不准的不自动入库');
  assert.equal(first.items.map(item => item.word).includes('fulfil'), true, '只有词头的默认入库');
  assert.equal(first.groups.length, 3);
  assert.equal(state.ingested.reviewAdded, 1, '只有 layout 带进复习的标签');
  assert.equal(state.ingested.coldAdded, 3);
  assert.equal(j.pendingReviewCount(state.plan), 1);

  // 改字后确认：和自动入库同一批
  const review = j.reviewEntries(state.plan)[0];
  job.editEntry(review.id, { word: 'intuitively', register: '口语' });
  await job.confirmEntry(review.id);
  assert.equal(ingests.length, 2);
  assert.equal(ingests[1].batchId, first.batchId);
  assert.equal(ingests[1].items[0].word, 'intuitively');
  assert.equal(ingests[1].items[0].register, '口语');
  assert.equal(job.getState().plan.find(entry => entry.id === review.id).decision, 'confirmed');
  assert.equal(j.pendingReviewCount(job.getState().plan), 0);
  await job.confirmEntry(review.id);
  assert.equal(ingests.length, 2, '确认过的不重复写');

  // 整批撤回
  await job.undoBatch();
  assert.deepEqual(undone, [first.batchId]);
  assert.equal(job.getState().undone.items, 5);
}

{
  // 123：拿不准的条目能改近义组成员的 role，确认后按改过的写库
  const { job, ingests, raws } = makeJob();
  raws.set('p1', JSON.stringify({ pageType: 'notes', items: [{ word: 'terminate', synonyms: [{ word: 'stop' }], uncertain: true, reason: '分工拿不准' }] }));
  job.addPages([pg('p1')]);
  await job.start();
  const review = j.reviewEntries(job.getState().plan)[0];
  // 逐字改词（中间清空过）：近义组里的这个词跟着改
  for (const word of ['terminat', '', 'term', 'terminates']) job.editEntry(review.id, { word });
  job.editEntry(review.id, { word: 'terminate' });
  job.editRole(review.id, 0, 0, '升级词');
  job.editRole(review.id, 0, 1, '原说法');
  await job.confirmEntry(review.id);
  assert.deepEqual(ingests.at(-1).groups[0].members.map(m => [m.word, m.role]), [['terminate', '升级词'], ['stop', '原说法']]);
}

{
  // 丢弃的不写库；空词不能确认
  const { job, ingests, raws } = makeJob();
  raws.set('p2', notesPage);
  job.addPages([pg('p2')]);
  await job.start();
  const review = j.reviewEntries(job.getState().plan)[0];
  job.editEntry(review.id, { word: '  ' });
  await job.confirmEntry(review.id);
  assert.equal(ingests.length, 1);
  assert.match(job.getState().error, /词不能是空的/);
  job.discardEntry(review.id);
  assert.equal(job.getState().plan.find(entry => entry.id === review.id).decision, 'discarded');
  assert.equal(ingests.length, 1);
}

{
  // 失败页：其它页照常入库，并提示重录
  const { job, ingests, raws } = makeJob();
  raws.set('p1', 'FAIL'); raws.set('p2', notesPage);
  job.addPages([pg('p1'), pg('p2')]);
  await job.start();
  assert.equal(job.getState().states.p1.stage, 'failed');
  assert.equal(ingests.length, 1);
  assert.match(job.getState().notice, /1 页识别失败/);
}

{
  // 写库失败：整批没写入，给出明确提示
  const { job, raws } = makeJob({ ingest: async () => { throw new Error('磁盘满了'); } });
  raws.set('p2', notesPage);
  job.addPages([pg('p2')]);
  await job.start();
  assert.match(job.getState().error, /入库失败.*磁盘满了/);
  assert.equal(job.getState().running, false);
}

{
  // 没配模型
  const { job } = makeJob({ modelReady: () => false });
  job.addPages([pg('p1')]);
  await job.start();
  assert.equal(job.getState().started, false);
  assert.match(job.getState().error, /视觉模型/);
}

console.log('note-structure ok');
