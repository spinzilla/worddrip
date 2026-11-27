// 105：释义补全查因回归。使用从真实来源记录的代表性结果，不联网。
// 用法（app 目录）：node test-definition-fill-105.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundled = path.resolve('src-tauri/target/vocab-recall-tests', `definition-fill-105-${process.pid}.mjs`);
fs.mkdirSync(path.dirname(bundled), { recursive: true });
await build({
  stdin: {
    contents: [
      "export * from './utils/vocab/definitionEn.ts';",
      "export * from './utils/vocab/definitionJob.ts';",
      "export * from './utils/vocab/definitionEnOnline.ts';",
      "export { prefillFromLookup, mergeLookup, emptyForm, findDictForFill } from './utils/vocab/manualAdd.ts';",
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
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const d = await import(pathToFileURL(bundled).href);

const fixture = (word, source, pos, text) => ({
  word, phonetic: '', source,
  senses: [{ pos, text: [text], examples: [] }],
});
// 这些夹具来自 2026-11-26 桌面真实请求。两个有道结果虽有响应，但词义并不对应变形词。
const recorded = {
  substituted: {
    youdao: [fixture('substituted', 'youdao', 'n.', 'a person or thing that takes or can take the place of another')],
    cambridgeEn: [fixture('substituted', 'cambridgeEn', '', 'past simple and past participle of substitute')],
  },
  went: {
    youdao: [fixture('went', 'youdao', 'n.', 'a time for working (after which you will be relieved by someone else)')],
    cambridgeEn: [fixture('went', 'cambridgeEn', 'verb', 'past simple of go')],
  },
  children: {
    youdao: [fixture('children', 'youdao', 'n.', 'a young person of either sex')],
    cambridgeEn: [fixture('children', 'cambridgeEn', 'noun', 'plural of child')],
  },
  'look forward to': {
    youdao: null,
    cambridgeEn: [fixture('look forward to', 'cambridgeEn', '', 'to feel pleased and excited about something that is going to happen')],
  },
};

// 英英来源应优先，避免有道把 substituted / went 错当成名词词条。
assert.deepEqual(d.onlineSourceOrder('cambridgeEn'), ['cambridgeEn', 'wiktionary', 'youdao']);
assert.deepEqual(d.onlineSourceOrder('wiktionary'), ['wiktionary', 'cambridgeEn', 'youdao']);
for (const word of ['substituted', 'went', 'children', 'look forward to']) {
  const calls = [];
  const hit = await d.findOnlineDefinition(word, 'cambridgeEn', async source => {
    calls.push(source);
    return recorded[word][source] ?? null;
  }, async () => {});
  assert.ok(hit, `${word} 应该有英英来源释义`);
  assert.equal(hit.source, 'dict:cambridge');
  assert.equal(hit.entries[0].senses[0].text[0], recorded[word].cambridgeEn[0].senses[0].text[0]);
  assert.deepEqual(calls, ['cambridgeEn'], `${word} 命中后不再问其他来源`);
}

// 返回了词条但没有英文释义时，不把空结果当命中，要接着问下一个来源。
{
  const calls = [];
  const attempts = [];
  const hit = await d.findOnlineDefinition('mitigate', 'cambridgeEn', async source => {
    calls.push(source);
    if (source === 'cambridgeEn') return [fixture('mitigate', 'cambridgeEn', 'v.', '缓解')];
    if (source === 'wiktionary') return [fixture('mitigate', 'wiktionary', 'Verb', 'To make less severe.')];
    return null;
  }, async () => {}, attempt => attempts.push(attempt));
  assert.deepEqual(calls, ['cambridgeEn', 'wiktionary']);
  assert.equal(hit.source, 'dict:wiktionary');
  assert.ok(attempts.some(attempt => attempt.status === 'parsed-empty' && attempt.source === 'cambridgeEn'));
}

// 所有来源失败时保留来源名和原因；只有部分来源失败但其余没有词也能落到失败分类。
{
  const calls = [];
  const attempts = [];
  const hit = await d.findOnlineDefinition('unknown', 'cambridgeEn', async source => {
    calls.push(source);
    if (source === 'wiktionary') return null;
    throw new Error(source === 'cambridgeEn' ? 'Request timed out' : 'HTTP 503');
  }, async () => {}, attempt => attempts.push(attempt));
  assert.equal(hit, null);
  assert.deepEqual(calls, ['cambridgeEn', 'wiktionary', 'youdao']);
  assert.equal(attempts.filter(attempt => attempt.status === 'error').length, 2);
  assert.ok(attempts.some(attempt => attempt.reason === 'Request timed out'));
}

// 批量任务应把网络错误、词典无结果、词典不可用分开显示。
async function runFailure(find) {
  const job = d.createDefinitionJob({ find, hasEnglish: () => false, save: async () => {} });
  await job.start(['missing']);
  return job.getState();
}
{
  const network = await runFailure(async (_word, report) => {
    report?.({ source: 'cambridgeEn', status: 'error', reason: 'DNS lookup failed' });
    return null;
  });
  assert.deepEqual(network.failures, { network: 1, noDefinition: 0, unavailable: 0, aiError: 0 });
  assert.match(d.jobReport(network), /网络连不上 1 个/);

  const noDefinition = await runFailure(async () => null);
  assert.deepEqual(noDefinition.failures, { network: 0, noDefinition: 1, unavailable: 0, aiError: 0 });
  assert.match(d.jobReport(noDefinition), /词典没有释义 1 个/);

  const unavailable = await runFailure(async (_word, report) => {
    report?.({ source: 'local', status: 'skipped', reason: '没有安装英语本地词典' });
    report?.({ source: 'online', status: 'skipped', reason: '在线词典已关闭' });
    return null;
  });
  assert.deepEqual(unavailable.failures, { network: 0, noDefinition: 0, unavailable: 1, aiError: 0 });
  assert.match(d.jobReport(unavailable), /词典没开或没安装 1 个/);
}

// 批量任务也使用 AI 最后兜底；未配置与请求失败分别显示。
{
  const saved = [];
  const job = d.createDefinitionJob({
    find: async () => null,
    hasEnglish: () => false,
    save: async (word, found) => saved.push({ word, source: found.source, text: found.items[0].text }),
    ai: { ready: () => true, find: async word => ({ pos: 'n.', text: `a recorded definition of ${word}` }) },
  });
  await job.start(['candid']);
  assert.deepEqual(saved, [{ word: 'candid', source: 'dict:ai', text: 'a recorded definition of candid' }]);
  assert.deepEqual(job.getState().bySource, { 'dict:ai': 1 });

  const unconfigured = d.createDefinitionJob({
    find: async () => null, hasEnglish: () => false, save: async () => {},
    ai: { ready: () => false, find: async () => null },
  });
  await unconfigured.start(['candid']);
  // AI 没配置不单独计数：这个词的最终原因以词典原因为准。
  assert.equal(unconfigured.getState().failures.noDefinition, 1);
  assert.doesNotMatch(d.jobReport(unconfigured.getState()), /AI 没配置/);

  const broken = d.createDefinitionJob({
    find: async () => null, hasEnglish: () => false, save: async () => {},
    ai: { ready: () => true, find: async () => { throw new Error('fake model is offline'); } },
  });
  await broken.start(['candid']);
  assert.equal(broken.getState().failures.aiError, 1);
  assert.match(d.jobReport(broken.getState()), /AI 出错 1 个/);
}

// 批量报告：每个查不到的词只计一个最终原因，各原因数字之和等于查不到的数（网络错误 + AI 没配置不能算两次）。
{
  const job = d.createDefinitionJob({
    find: async (word, report) => {
      if (word === 'netfail') report?.({ source: 'cambridgeEn', status: 'error', reason: 'DNS lookup failed' });
      return null;
    },
    hasEnglish: () => false,
    save: async () => {},
    ai: { ready: () => false, find: async () => null },
  });
  await job.start(['netfail', 'plainmiss']);
  const state = job.getState();
  assert.equal(state.missing, 2);
  assert.equal(Object.values(state.failures).reduce((sum, n) => sum + n, 0), state.missing, '原因数字之和要等于查不到的数');
  assert.match(d.jobReport(state), /查不到 2 个（网络连不上 1 个；词典没有释义 1 个）/);
}

// 手动加词查词典预填：第一次查词已经断网时，来源链只查一轮（请求次数 = 来源数），不再重查。
{
  const requests = [];
  const lookup = async source => { requests.push(source); throw new Error('DNS lookup failed'); };
  const online = (word, report) => d.findOnlineDefinition(word, 'cambridgeEn', lookup, async () => {}, report);
  const attempts = [];
  const first = await d.findDictDefinitions('unreachable', online, attempt => attempts.push(attempt));
  assert.equal(first, null);
  assert.ok(attempts.some(attempt => attempt.status === 'error'), '第一次查询应记下网络错误');
  assert.equal(requests.length, 3, '第一次查询：三个来源各请求一次');
  const second = await d.findDictForFill('unreachable', online, true);
  assert.equal(second, null);
  assert.equal(requests.length, 3, '第一次断网时预填不再重查来源链（仍是 3 次，不是 6 次）');
  await d.findDictForFill('unreachable', online, false);
  assert.equal(requests.length, 6, '没断网但没查到时，预填照常查一轮');
}

// 手动加词的预填：有道一行里英文释义 + 中文翻译时，两格都要填，不可把英文丢掉。
{
  const fill = d.prefillFromLookup({
    word: 'mitigate',
    dict: [{ word: 'mitigate', senses: [{ pos: 'V-T', text: ['To mitigate something means to make it less unpleasant, serious, or painful. 缓解'], examples: [] }] }],
    data: null,
  });
  assert.equal(fill.english, 'To mitigate something means to make it less unpleasant, serious, or painful.');
  assert.equal(fill.chinese, '缓解');
  assert.equal(d.mergeLookup({ ...d.emptyForm(), english: '已有内容' }, fill).english, '已有内容', '不覆盖用户已有英文释义');
}

// 批量/单词查词前去掉首尾空格并合并中间空格。
assert.equal(d.normalizeDefinitionQuery('  look   forward to  '), 'look forward to');

console.log('test-definition-fill-105: 全部通过');
