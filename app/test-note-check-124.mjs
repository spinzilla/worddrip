/** 124 和 AI 核对笔记：上下文、改动清单解析、执行与撤销、看图按钮、消息附图、任务中心的连续对话。纯逻辑，不联网。
 * 写库和快照恢复那一半在 Rust：cargo test vocab::notestruct。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundle = async entry => {
  const out = path.resolve('src-tauri/target/vocab-inbox-tests', `note-check-${entry.replace(/\W/g, '')}-${process.pid}.mjs`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await build({ entryPoints: [entry], bundle: true, format: 'esm', outfile: out, define: { 'import.meta.env.DEV': 'false' } });
  return import(pathToFileURL(out).href);
};
const c = await bundle('utils/vocab/noteCheck.ts');
const img = await bundle('utils/aiTasks/images.ts');
const center = await bundle('utils/aiTasks/center.ts');

const item = (id, kind, word, extra = {}) => ({ id, kind, wordKey: word.toLowerCase(), word, pos: '', glossZh: '', glossEn: '', senses: '[]', register: '', usageTip: '', example: '', tags: '[]', headwordOnly: false, sourceLabel: 'a.pdf 第 2 页', sourcePage: 'p2.jpg', bbox: '', batchId: 'b1', wordId: '', extraSynonyms: '[]', ...extra });
const group = (id, kind, words, extra = {}) => ({ id, kind, members: JSON.stringify(words.map(([word, role = '']) => ({ word, word_key: word, register: '', role }))), diffNote: '', sourceLabel: 'a.pdf 第 2 页', batchId: 'b1', ...extra });
const list = {
  items: [
    item('note:res', 'word', 'residence', { glossZh: '住所', tags: '["好东西"]' }),
    item('note:rule1', 'rule', 'Put clarity first'),
    item('note:rule2', 'rule', 'Clarity matters most'),
    item('note:fix', 'fix', 'speaking of', { glossEn: 'regarding' }),
    item('note:other', 'word', 'unrelated', { batchId: 'old' }),
  ],
  groups: [
    group('grp:res', '近义', [['residence', '升级词'], ['resident', '原说法']]),
    group('grp:cease', '近义', [['cease', '升级词'], ['stop', '原说法'], ['end', '原说法']]),
    group('grp:old', '易混', [['x'], ['y']], { batchId: 'old', sourceLabel: 'old.pdf' }),
  ],
};
const reviewEntry = {
  id: 'entry-1', level: 'review', page: 2, reason: '最后一个字母看不清', bbox: null,
  item: { kind: 'word', word: 'intuitiv', pos: '', glossZh: '直觉的', glossEn: '', senses: '[]', register: '', example: '', tags: [], headwordOnly: false, sourceLabel: 'a.pdf 第 2 页', sourcePage: 'p2.jpg', bbox: '' },
  groups: [{ kind: '近义', diffNote: '', sourceLabel: 'a.pdf 第 2 页', members: [{ word: 'intuitiv', word_key: 'intuitiv', register: '', role: '' }, { word: 'instinctive', word_key: 'instinctive', register: '', role: '' }] }],
};
const pages = [{ no: 1, file: 'p1.jpg', label: 'a.pdf 第 1 页' }, { no: 2, file: 'p2.jpg', label: 'a.pdf 第 2 页' }];

// ---- 上下文 ----
const aliases = c.batchAliases(list, 'b1', [reviewEntry], pages);
assert.deepEqual(Object.keys(aliases), ['i1', 'i2', 'i3', 'i4', 'g1', 'g2', 'r1'], '只带这一批的条目、关系组和待确认条目');
const view = c.buildView(list, [reviewEntry], aliases, pages);
assert.match(view.lines.i1, /^i1 词 residence ｜中文:住所 ｜标签:好东西 ｜第2页$/);
assert.equal(view.lines.g1, 'g1 近义组：residence(升级词) / resident(原说法)');
assert.match(view.lines.i4, /改错：speaking of → regarding/);
assert.match(view.lines.r1, /待确认.*intuitiv.*instinctive.*看不清/);
const first = c.composeMessage('residence 和 resident 是同根词', view.lines, null, { type: 'batch', batchId: 'b1' });
assert.match(first, /编号只能用列出来的/);
assert.ok(first.endsWith('学生说：residence 和 resident 是同根词') && first.includes(view.lines.g1) && !first.includes('unrelated'));
assert.equal(c.composeMessage('再看看', view.lines, view.lines, { type: 'batch', batchId: 'b1' }), '再看看', '没改过就只发这句话');
const changedList = { ...list, groups: [{ ...list.groups[0], kind: '词族' }, list.groups[1]] };
const later = c.composeMessage('再看看', c.buildView(changedList, [reviewEntry], aliases, pages).lines, view.lines, { type: 'batch', batchId: 'b1' });
assert.match(later, /最新情况[\s\S]*g1 词族组/);
assert.ok(!later.includes('g2 '), '没变的行不重发');
const word = c.wordAliases(list, 'note:res');
assert.deepEqual(word, { i1: { type: 'item', id: 'note:res' }, g1: { type: 'group', id: 'grp:res' } });
assert.deepEqual(Object.keys(c.addAliases(word, 'group', ['grp:res', 'grp:new'])), ['i1', 'g1', 'g2']);

// ---- 解析：格式正确 ----
const wrap = changes => `我理解成这两个是同根词。\n\n\`\`\`json\n${JSON.stringify({ changes })}\n\`\`\``;
const good = [
  { type: 'group_kind', group: 'g1', kind: '词族' },
  { type: 'group_role', group: 'g2', word: 'Stop', role: '' },
  { type: 'group_add', group: 'g2', words: [{ word: 'halt', role: '原说法' }] },
  { type: 'group_remove', group: 'g2', words: ['end'] },
  { type: 'group_split', group: 'g2', words: ['stop', 'end'], kind: '同形' },
  { type: 'group_merge', groups: ['g1', 'g2'], kind: '' },
  { type: 'item_edit', item: 'i1', glossZh: '住宅', senses: [{ glossZh: '住所' }], tags: ['#新'], example: '' },
  { type: 'rule_edit', item: 'i2', text: 'Clarity first' },
  { type: 'rule_merge', items: ['i2', 'i3'], text: 'Clarity first' },
  { type: 'fix_edit', item: 'i4', revised: 'in terms of' },
  { type: 'item_delete', item: 'i1' },
  { type: 'review_accept', entry: 'r1', word: 'intuitive', glossZh: '', roles: [{ word: 'intuitive', role: '升级词' }] },
  { type: 'review_discard', entry: 'r1' },
  { type: 'habit', text: '箭头两边同根的一律是词族' },
];
const parsed = c.parseNoteCheckReply(wrap(good), view.known);
assert.equal(parsed.text, '我理解成这两个是同根词。');
assert.equal(parsed.dropped, 0, JSON.stringify(parsed.changes.map(x => x.spec.type)));
assert.equal(parsed.changes.length, good.length);
assert.deepEqual(parsed.changes[0].spec, { type: 'group_kind', groupId: 'grp:res', kind: '词族' });
assert.deepEqual(parsed.changes[1].spec, { type: 'group_role', groupId: 'grp:cease', word: 'stop', role: '' });
assert.deepEqual(parsed.changes[6].spec, { type: 'item_edit', itemId: 'note:res', glossZh: '住宅', senses: '[{"gloss_zh":"住所","gloss_en":"","example":""}]', tags: ['新'] });
assert.deepEqual(parsed.changes[7].spec, { type: 'item_edit', itemId: 'note:rule1', word: 'Clarity first' });
assert.deepEqual(parsed.changes[9].spec, { type: 'item_edit', itemId: 'note:fix', glossEn: 'in terms of' });
assert.deepEqual(parsed.changes[11].spec, { type: 'review_accept', entryId: 'entry-1', word: 'intuitive', roles: [{ word: 'intuitive', role: '升级词' }] });
assert.equal(c.parseNoteCheckReply('改好后：{"changes":[{"type":"item_delete","item":"i1"}]}', view.known).changes.length, 1, '没包代码块也认');

assert.deepEqual(c.parseNoteCheckReply(wrap([{ type: 'item_edit', item: 'i1', word: '', pos: 'n' }]), view.known).changes[0].spec, { type: 'item_edit', itemId: 'note:res', pos: 'n' }, '空词目当没改');

// ---- 解析：缺字段、乱填类型、编号不存在 → 丢掉，不报错 ----
const bad = [
  { type: 'group_kind', group: 'g1' },
  { type: 'group_kind', group: 'g1', kind: '反义' },
  { type: 'group_kind', group: 'g9', kind: '词族' },
  { type: 'group_kind', group: 'i1', kind: '词族' },
  { type: 'group_role', group: 'g1', word: 'residence', role: '高级' },
  { type: 'group_role', group: 'g1', word: 'nobody', role: '升级词' },
  { type: 'group_add', group: 'g1', words: 'halt' },
  { type: 'group_add', group: 'g1', words: [{ word: 'x', role: 3 }] },
  { type: 'group_remove', group: 'g1', words: [] },
  { type: 'group_split', group: 'g2', words: ['stop'], kind: '同形' },
  { type: 'group_merge', groups: ['g1', 'g1'] },
  { type: 'item_edit', item: 'i1' },
  { type: 'item_edit', item: 'i1', glossZh: 5 },
  { type: 'item_edit', item: 'i1', word: '' },
  { type: 'item_edit', item: '__proto__', word: 'x' },
  { type: 'rule_edit', item: 'i1', text: 'x' },
  { type: 'rule_merge', items: ['i1', 'i2'], text: 'x' },
  { type: 'fix_edit', item: 'i4', revised: '' },
  { type: 'item_delete', item: 'i99' },
  { type: 'review_accept', entry: 'r7' },
  { type: 'habit' },
  { type: 'drop_database' },
  'oops', null,
];
const mixed = c.parseNoteCheckReply(wrap([...bad, good[0]]), view.known);
assert.deepEqual(mixed.changes.map(x => x.spec.type), ['group_kind'], JSON.stringify(mixed.changes));
assert.equal(mixed.dropped, bad.length);
for (const content of ['```json\n{"changes": [oops\n```', '```json\n{"changes": 3}\n```']) {
  const r = c.parseNoteCheckReply(`说明\n${content}`, view.known);
  assert.deepEqual([r.text, r.changes.length, r.broken], ['说明', 0, true]);
}
const plain = c.parseNoteCheckReply('这个词是住所的意思。', view.known);
assert.deepEqual([plain.text, plain.changes.length, plain.broken, plain.needPages.length], ['这个词是住所的意思。', 0, false, 0]);
assert.deepEqual(c.parseNoteCheckReply('要看原图。\n```json\n{"changes":[],"needPages":[2,"x",-1]}\n```', view.known).needPages, [2]);
assert.equal(c.streamingText('我理解成……\n```json\n{"chan'), '我理解成……');

// ---- 看图按钮 ----
const nos = (...args) => c.suggestPages(...args).map(p => p.no);
assert.deepEqual(nos('第 2 页写的是什么', [], pages), [2]);
assert.deepEqual(nos('第二页箭头画反了', [], pages), [2]);
assert.deepEqual(nos('residence 和 resident 是同根词', [], pages), []);
assert.deepEqual(nos('这个说得对吗', [1], pages), [1]);
assert.deepEqual(nos('residence 原文是怎么写的', [], pages, [{ word: 'residence', page: 2 }]), [2]);
assert.deepEqual(nos('这个词原文是怎么写的', [], [{ no: 0, file: 'p.jpg', label: '照片.jpg' }]), [0]);
assert.deepEqual(nos('第 9 页写的什么', [], pages), []);
assert.deepEqual(nos('这个词原文是怎么写的', [], []), [], '没有原图就没有按钮');

// ---- 执行与撤销：每种改动发给写库的内容对得上，撤销把快照原样交回去 ----
let plan = [reviewEntry];
let ingested = null;
const calls = [];
const snapshot = n => ({ rows: [{ table: 'note_item', id: `n${n}`, inserted: false, before: {}, after: {} }] });
const result = { batchId: 'b1', wordsAdded: 1, reviewAdded: 0, coldAdded: 1, wordsExisting: 0, tablesAdded: 0, groupsAdded: 1, groupsMerged: 0, skipped: 0 };
const deps = {
  apply: async op => { calls.push(['apply', op]); return { snapshot: snapshot(calls.length), ingest: op.op === 'ingest' ? result : null }; },
  revert: async snap => { calls.push(['revert', snap]); },
  saveHabit: async text => { calls.push(['habit-save', text]); return { id: 'habit:1', text, createdAt: '2026-12-04' }; },
  deleteHabit: async id => { calls.push(['habit-delete', id]); },
  review: { batchId: () => 'b1', entry: id => plan.find(e => e.id === id), put: (entry, delta, sign) => { plan = plan.map(e => e.id === entry.id ? entry : e); if (delta) ingested = sign; } },
  today: () => '2026-12-04',
};
for (const change of parsed.changes) {
  const { spec } = change;
  if (spec.type === 'habit') {
    calls.length = 0;
    const undo = await c.applyChange(spec, 'b1', deps);
    assert.deepEqual(calls, [['habit-save', spec.text]]);
    await c.revertChange(undo, deps);
    assert.deepEqual(calls[1], ['habit-delete', 'habit:1']);
    continue;
  }
  if (spec.type.startsWith('review_')) continue;
  calls.length = 0;
  const undo = await c.applyChange(spec, 'b1', deps);
  const { type, ...rest } = spec;
  assert.deepEqual(calls, [['apply', { op: type, ...rest }]]);
  await c.revertChange(undo, deps);
  assert.deepEqual(calls[1], ['revert', undo.snapshot]);
}
const accept = parsed.changes.find(x => x.spec.type === 'review_accept').spec;
calls.length = 0;
const accepted = await c.applyChange(accept, 'b1', deps);
const request = calls[0][1].request;
assert.equal(calls[0][1].op, 'ingest');
assert.deepEqual([request.batchId, request.date, request.items[0].word], ['b1', '2026-12-04', 'intuitive']);
assert.deepEqual(request.groups[0].members.map(m => [m.word, m.role]), [['intuitive', '升级词'], ['instinctive', '']]);
assert.deepEqual([plan[0].decision, ingested], ['confirmed', 1]);
await assert.rejects(c.applyChange(accept, 'b1', deps), /已经确认/);
await c.revertChange(accepted, deps);
assert.deepEqual([plan[0], ingested], [reviewEntry, -1], '撤销后待确认条目回到原样');
calls.length = 0;
const discarded = await c.applyChange({ type: 'review_discard', entryId: 'entry-1' }, 'b1', deps);
assert.deepEqual([plan[0].decision, calls.length], ['discarded', 0]);
await c.revertChange(discarded, deps);
assert.deepEqual(plan[0], reviewEntry);
await assert.rejects(c.applyChange(accept, 'another-batch', deps), /已经不在/);
const failing = { ...deps, apply: async () => { throw new Error('库忙'); } };
await assert.rejects(c.applyChange(accept, 'b1', failing), /库忙/);
assert.equal(plan[0].decision, undefined, '写库失败时待确认条目不动');

// ---- 消息附图：只有最后一问带图 ----
const msgs = [{ role: 'user', content: '看图', images: ['p2.jpg'] }];
const sent = await img.toRequestMessages(msgs, async file => `data:${file}`);
assert.deepEqual(sent[0].content[1], { type: 'image_url', image_url: { url: 'data:p2.jpg' } });
const older = await img.toRequestMessages([...msgs, { role: 'assistant', content: '好' }, { role: 'user', content: '再问' }], async () => { throw new Error('不该读图'); });
assert.ok(older.every(m => typeof m.content === 'string') && older[0].content.includes('没有重发'));
await assert.rejects(img.toRequestMessages(msgs, async () => null), /读取原图失败/);

// ---- 任务中心：空对话 → 连续追问，每条回复各自带解析结果；data 一直在，重启后还在 ----
const store = new Map();
const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
let reply = wrap([good[0]]);
let id = 0;
const make = () => center.createAiTaskCenter({
  run: async () => ({ text: reply, thinking: '', streamed: false }), storage, now: () => 1, newId: () => `t${++id}`,
  resultParsers: { 'note-check': (text, known) => c.parseNoteCheckReply(text, known) },
});
const tasks = make();
const chat = tasks.createChat({ title: '核对', source: { kind: 'note-check' }, resultKind: 'note-check', data: { n: 1 } }).task;
assert.deepEqual([chat.status, chat.messages.length], ['done', 0]);
const settle = () => new Promise(r => setTimeout(r, 0));
tasks.followUp(chat.id, '第一句', { shown: '一', resultArgs: view.known }); await settle();
reply = '好的。';
tasks.followUp(chat.id, '第二句', { images: ['p2.jpg'], resultArgs: view.known }); await settle();
const done = make().getTask(chat.id);
assert.deepEqual(done.messages.map(m => m.role), ['user', 'assistant', 'user', 'assistant']);
assert.equal(done.messages[1].parsed.changes.length, 1);
assert.equal(done.messages[3].parsed.changes.length, 0);
assert.deepEqual([done.messages[0].shown, done.messages[2].images, done.data], ['一', ['p2.jpg'], { n: 1 }]);
tasks.lockPanel('作答中');
assert.equal(tasks.createChat({ title: 'x', source: { kind: 'note-check' }, resultKind: 'note-check', data: {} }).ok, false);

console.log('124 笔记核对单测通过');
