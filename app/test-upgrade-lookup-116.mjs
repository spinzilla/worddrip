/** 116 笔记词反查：内存里构造词库 + 笔记结构，测「想说 X 时，你记过」、朴素说法、替换提醒批量的挑词 / 解析 / 落库。纯逻辑，不联网。
 * 数据库那一半在 Rust：cargo test vocab::notestruct。在 app 目录：node test-upgrade-lookup-116.mjs */
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const result = await build({
  stdin: { contents: "export * from './utils/vocab/library.ts'; export * from './utils/vocab/noteView.ts'; export * from './utils/vocab/noteAi.ts'; export * from './utils/vocab/noteHome.ts'; export * from './utils/vocab/noteAiSave.ts'; export { createAiTaskCenter } from './utils/aiTasks/center.ts';", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, format: 'esm', write: false, define: { 'import.meta.env.DEV': 'false' },
  plugins: [{
    name: 'fake-api',
    setup(builder) {
      builder.onResolve({ filter: /^\.\/api$/ }, args => ({ path: args.path, namespace: 'stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const noteStructApi = { applyTips: async tips => { globalThis.__saved.push(tips); return tips.length; }, saveDiff: async r => { globalThis.__saved.push(r); } };' }));
    },
  }],
});
const m = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);

let ord = 0;
const word = (name, note = '') => ({ id: `rv:${name}`, ord: ++ord, line: ord, raw: '', word: name, issue: '12.3', addedAt: '2026-12-03', status: '🧊冷库', level: null, due: '', note, source: '笔记', verificationStatus: '未查证', definitions: [] });
const item = (name, extra = {}) => ({ id: `note:${name}`, kind: 'word', wordKey: name, word: name, pos: '', glossZh: '', glossEn: '', senses: '[]', register: '', usageTip: '', example: '', tags: '[]', headwordOnly: false, sourceLabel: '12.3.pdf 第 2 页', sourcePage: '', bbox: '', batchId: 'b1', wordId: `rv:${name}`, extraSynonyms: '[]', ...extra });
const group = (id, kind, members, diffNote = '') => ({ id, kind, members: JSON.stringify(members.map(([w, register = '', role]) => ({ word: w, word_key: w, register, ...(role === undefined ? {} : { role }) }))), diffNote, sourceLabel: '', batchId: 'b1' });

const list = {
  items: [
    item('cease', { glossZh: '停止', glossEn: 'to bring to an end', register: '正式', tags: '["好东西"]', extraSynonyms: '["halt","discontinue","stop"]' }),
    item('augment', { glossZh: '增加，扩大', register: '正式' }),
    item('enhance', { glossZh: '提升', register: '正式' }),
    item('bulky', { glossZh: '体积大的，笨重的', glossEn: 'large and difficult to carry; big', register: '中性' }),
    item('chunky', { glossZh: '厚实的' }),
    item('hinder', { glossZh: '阻碍', register: '正式' }),
  ],
  groups: [
    group('g1', '近义', [['cease', '正式'], ['stop', '口语'], ['end', '中性']]),
    group('g2', '近义', [['augment', '正式'], ['enhance'], ['improve', '中性'], ['increase', '中性']]),
    group('g3', '易混', [['bulky'], ['chunky']]),
    group('g4', '易混', [['cease'], ['hinder']]),
  ],
};
const words = [word('cease', '停止'), word('augment', '增加'), word('enhance', '提升'), word('bulky', '体积大的，笨重的'), word('chunky', '厚实的'), word('hinder', '阻碍')];
const upgrades = [
  { id: 'up1', ord: 1, line: 1, raw: '', plain: 'stop 停下', upgrade: '**cease** / **terminate**', source: '', note: '', examples: [] },
  { id: 'up2', ord: 2, line: 2, raw: '', plain: 'stop it', upgrade: '**cease**', source: '', note: '', examples: [] },
];
const struct = m.buildNoteStruct(list);
const library = m.buildLibrary({ upgrades, reviewWords: words, selfChecks: [] }, new Map(), struct);

// 原说法（这份是旧数据：整组没 role，退回语体）
assert.deepEqual(m.plainWords(struct, 'cease'), ['stop', 'end']);
assert.deepEqual(m.plainWords(struct, 'augment'), ['improve', 'increase'], 'enhance 是升级词，不算原说法');

// 搜 stop / stopped / 停止：第一位是「你记过」块且含 cease
for (const query of ['stop', 'stopped', '停止']) {
  for (const sort of ['relevance', 'alpha', 'recent', 'due']) {
    const hits = m.searchLibrary(library, query, { sort });
    assert.equal(hits[0]?.kind, 'lookup', `${query}/${sort} 第一位应是你记过块`);
    assert.deepEqual(hits[0].lookup.upgrades.map(w => w.word), ['cease'], query);
    assert.equal(hits[0].lookup.query, query);
    assert.ok(!hits.slice(1).some(h => h.kind === 'word' && h.word.word === 'cease'), 'cease 只出现一次');
    for (const h of hits.slice(1)) if (h.kind === 'upgrade') assert.ok(!h.upgrade.candidates.some(c => c.name === 'cease'), '升级对照里不重复列 cease');
  }
}
const stop = m.searchLibrary(library, 'stop');
assert.deepEqual(stop[0].lookup.confusable.map(w => [w.word, w.chinese]), [['hinder', '阻碍']], '易混但不同义的 hinder 单独标出');
assert.ok(!stop[0].lookup.upgrades.some(w => w.word === 'hinder'));
// 旧的升级对照照旧命中，只是去掉了重复的 cease；整条只剩 cease 的那条不再显示
assert.deepEqual(stop.filter(h => h.kind === 'upgrade').map(h => [h.id, h.upgrade.candidates.map(c => c.name).join()]), [['up1', 'terminate']]);
// 补充近义词只在灰色行：不在 formal / confusable 里，也不会重复列出 stop 本身
assert.deepEqual(stop[0].lookup.extras, ['halt', 'discontinue']);
for (const extra of ['halt', 'discontinue']) {
  assert.ok(![...stop[0].lookup.upgrades, ...stop[0].lookup.confusable].some(w => w.word === extra));
  assert.ok(!stop.some(h => h.kind === 'word' && h.word.word === extra), '补充词不进库');
}

// 搜 increase：augment + 同组的另一个升级词 enhance
const increase = m.searchLibrary(library, 'increase');
assert.equal(increase[0].kind, 'lookup');
assert.deepEqual(increase[0].lookup.upgrades.map(w => w.word), ['augment', 'enhance']);
assert.deepEqual(m.searchLibrary(library, 'increases')[0].lookup.upgrades.map(w => w.word), ['augment', 'enhance']);

// 搜 big：不会把 bulky 当近义词；中文命中时它是普通结果
const big = m.searchLibrary(library, 'big');
assert.ok(!big.some(h => h.kind === 'lookup'), 'big 不应出现你记过块');
const chinese = m.searchLibrary(library, '体积大');
assert.ok(!chinese.some(h => h.kind === 'lookup'));
assert.ok(chinese.some(h => h.kind === 'word' && h.word.word === 'bulky'));

// 空查询、开着筛选、只看有笔记时都不插块
assert.ok(!m.searchLibrary(library, '').some(h => h.kind === 'lookup'));
assert.ok(!m.searchLibrary(library, 'stop', { status: 'cold' }).some(h => h.kind === 'lookup'));
assert.ok(!m.searchLibrary(library, 'stop', { notes: 'has' }).some(h => h.kind === 'lookup'));
// 不显示顶部块时（按单词来源筛选）：不去重，块里的词改作普通结果，一个都不能丢
for (const sort of ['relevance', 'alpha', 'recent', 'due']) {
  const plain = m.searchLibrary(library, 'stop', { sort, noteBlock: false });
  assert.ok(!plain.some(h => h.kind === 'lookup'), sort);
  assert.deepEqual(plain.filter(h => h.kind === 'word').map(h => h.word.word).sort(), ['cease', 'hinder'], sort);
  assert.deepEqual(plain.filter(h => h.kind === 'upgrade').map(h => [h.id, h.upgrade.candidates.map(c => c.name).join()]).sort(), [['up1', 'cease,terminate'], ['up2', 'cease']], '升级对照不去重');
}
const plainStop = m.searchLibrary(library, 'stop', { noteBlock: false });
assert.match(plainStop.find(h => h.id === 'w:cease').reason, /你记过/);
assert.equal(plainStop.find(h => h.id === 'w:hinder').reason, '≠ stop，是阻碍');
const plainZh = m.searchLibrary(library, '停止', { noteBlock: false }).filter(h => h.id === 'w:cease');
assert.equal(plainZh.length, 1, '普通搜索已命中的词不重复补');
assert.doesNotMatch(plainZh[0].reason, /你记过/);
// 虚词不触发英文释义反查
assert.equal(m.lookupNotes(struct, 'and'), null);

// 批量替换提醒：只挑升级词、同组有原说法、还没提醒的词
const targets = m.tipTargets(struct);
assert.deepEqual(targets.map(t => t.word), ['cease', 'augment', 'enhance']);
assert.deepEqual(m.tipTargets(struct, 'other-batch'), []);
assert.match(m.buildTipPrompt(targets), /usage_tip[\s\S]*Items:\n\[/);
const reply = JSON.stringify({ items: [
  { id: 'note:cease', usage_tip: '后接 to do 或名词，口语里少用', synonyms: ['halt', 'stop', 'discontinue', 'quit', 'desist'] },
  { id: 'note:augment', usage_tip: '长'.repeat(61), synonyms: ['boost'] },
  { id: 'unknown', usage_tip: 'x', synonyms: [] },
] });
const tips = m.parseTips(targets, `\`\`\`json\n${reply}\n\`\`\``);
assert.deepEqual(tips, [
  { itemId: 'note:cease', usageTip: '后接 to do 或名词，口语里少用', extraSynonyms: ['halt', 'discontinue', 'quit'] },
  { itemId: 'note:augment', usageTip: '', extraSynonyms: ['boost'] },
]);
assert.ok(m.parseTipRecord({ items: targets }, '不是 JSON').error);
assert.equal(m.parseDiffRecord({ groupId: 'g3', words: [] }, '{"diff":"bulky 指占地方，chunky 指厚实"}').diffNote, 'bulky 指占地方，chunky 指厚实');
assert.ok(m.parseDiffRecord({ groupId: 'g3', words: [] }, '{}').error);

// 123：只有 role、语体全空的近义组；role 压过语体
{
  const roles = m.buildNoteStruct({
    items: [item('exacerbate', { glossZh: '加剧' }), item('worsen', { glossZh: '恶化', register: '正式' })],
    groups: [group('r1', '近义', [['worsen', '', '原说法'], ['exacerbate', '', '升级词'], ['aggravate', '', '']])],
  });
  assert.deepEqual(m.plainWords(roles, 'exacerbate'), ['worsen'], '没标分工的成员不算原说法');
  assert.deepEqual(m.lookupNotes(roles, 'worsen').upgrades.map(w => w.word), ['exacerbate']);
  assert.equal(m.lookupNotes(roles, 'exacerbate'), null, '搜升级词本身不出「你记过」');
  assert.deepEqual(m.tipTargets(roles).map(t => [t.word, t.plain]), [['exacerbate', ['worsen']]]);
  assert.equal(m.homeRows(roles, '', 'synonym')[0].open, 'exacerbate', '首页点近义组打开升级词');
}

// 任务做完自动写库，只写一次
globalThis.__saved = [];
let calls = 0;
const center = m.createAiTaskCenter({
  run: async () => { calls++; return { text: reply, thinking: '', streamed: false }; },
  storage: null, now: () => 1, newId: () => `t${calls}`,
  resultParsers: { [m.USAGE_TIP_KIND]: (text, args) => m.parseTipRecord(args, text) },
});
m.installNoteAiSaver(center);
center.create({ title: 'x', source: { kind: m.USAGE_TIP_KIND }, prompt: 'p', resultKind: m.USAGE_TIP_KIND, resultArgs: { items: targets } });
await new Promise(resolve => setTimeout(resolve, 100));
assert.equal(calls, 1);
assert.equal(globalThis.__saved.length, 1);
assert.equal(center.getTasks()[0].result.saved, true);

console.log('116 笔记词反查单元测试通过');
