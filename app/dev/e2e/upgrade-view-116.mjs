// 116 真实窗口：词条页「我的笔记」、按意思反查、易混对比、批量替换提醒。预置一份带笔记结构的隔离库，假模型。
// 在 app 目录：node dev/e2e/upgrade-view-116.mjs
// 仅使用 D:\tmp\es-e2e 下的隔离数据、WebView 和截图；假模型在页面里替换 fetch，不联网。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect } from './cdp.mjs';
import { start, stop } from './launch.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `116-upgrade-view-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9516;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function seed(session, pageJpeg) {
  fs.mkdirSync(path.join(session.appData, 'note-pages'), { recursive: true });
  fs.writeFileSync(path.join(session.appData, 'note-pages', 'e2e-116.jpg'), Buffer.from(pageJpeg, 'base64'));
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'));
  const at = '2026-12-03T00:00:00Z';
  try {
    db.exec('BEGIN IMMEDIATE');
    const word = db.prepare(`INSERT INTO review_word (id, ord, line, raw, word, word_norm, issue, added_at, status, level, due, note, imported_at, updated_at, deleted, source, verification_status)
      VALUES (?, ?, 1, ?, ?, ?, '笔记', '2026-12-03', '🧊冷库', NULL, '', ?, ?, ?, 0, '笔记 12.3 第 2 页', '未查证')`);
    const item = db.prepare(`INSERT INTO note_item (id, kind, word_key, word, pos, gloss_zh, gloss_en, senses, register, usage_tip, example, tags, headword_only, source_label, source_page, bbox, batch_id, word_id, created_at, updated_at, deleted)
      VALUES (?, 'word', ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, 0, '12.3.pdf 第 2 页', 'e2e-116.jpg', ?, 'b1', ?, ?, ?, 0)`);
    const words = [
      ['cease', 'v.', '停止', 'to bring to an end', '正式', '', 'The factory ceased production.', ['好东西'], '[0.08,0.2,0.7,0.1]'],
      ['augment', 'v.', '增加，扩大', 'to make larger', '正式', '', 'He augments his income by tutoring.', ['同义替换'], ''],
      ['enhance', 'v.', '提升', 'to improve the quality of', '正式', '', '', [], ''],
      ['bulky', 'adj.', '体积大的、笨重的', 'large and awkward to carry', '中性', '', 'a bulky parcel', [], ''],
      ['chunky', 'adj.', '厚实的、矮胖的', 'thick and solid', '', '', 'a chunky sweater', [], ''],
      ['hinder', 'v.', '阻碍', 'to make it difficult to do something', '正式', '后面接名词或 sb from doing', '', [], ''],
    ];
    words.forEach(([name, pos, zh, en, register, tip, example, tags, bbox], i) => {
      word.run(`rv:116-${name}`, i + 1, `| ${name} | 笔记 | 2026-12-03 | 🧊冷库 | — | ${zh} |`, name, name, zh, at, at);
      item.run(`note:116-${name}`, name, name, pos, zh, en, register, tip, example, JSON.stringify(tags), bbox, `rv:116-${name}`, at, at);
    });
    const group = db.prepare(`INSERT INTO word_group (id, kind, members, diff_note, source_label, batch_id, created_at, updated_at, deleted) VALUES (?, ?, ?, '', '12.3.pdf 第 2 页', 'b1', ?, ?, 0)`);
    const members = list => JSON.stringify(list.map(([w, r = '', role]) => ({ word: w, word_key: w, register: r, ...(role ? { role } : {}) })));
    // cease 组带 role（新数据）；augment 组没有 role（旧数据，退回语体）
    group.run('grp:near-cease', '近义', members([['cease', '正式', '升级词'], ['stop', '口语', '原说法'], ['end', '中性', '原说法']]), at, at);
    group.run('grp:near-augment', '近义', members([['augment', '正式'], ['enhance', '正式'], ['improve', '中性'], ['increase', '中性']]), at, at);
    group.run('grp:mix-bulky', '易混', members([['bulky'], ['chunky']]), at, at);
    group.run('grp:mix-cease', '易混', members([['cease'], ['hinder']]), at, at);
    db.prepare(`INSERT INTO upgrade_entry (id, ord, line, raw, plain, upgrade, source, note, imported_at, updated_at, deleted)
      VALUES ('up:116', 1, 1, '| stop |', 'stop 停下来', '**cease** / **terminate** 终止合同', '116 夹具', '', ?, ?, 0)`).run(at, at);
    db.exec('COMMIT');
  } finally { db.close(); }
}

const query = (session, sql, ...params) => {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'), { readOnly: true });
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
};

const installFake = page => page.evaluate(() => {
  window.__116_REQUESTS__ = [];
  window.__ES_E2E_HTTP_FETCH__ = async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[0].content;
    window.__116_REQUESTS__.push(prompt);
    const reply = value => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (prompt.includes('usage_tip')) {
      const items = JSON.parse(prompt.slice(prompt.lastIndexOf('Items:\n') + 7));
      const tips = { cease: ['后接 to do 或名词，口语里少用', ['halt', 'discontinue']], augment: ['一般要带宾语（augment income），不能写 sales augmented', ['boost', 'expand']], enhance: ['多指质量、价值的提升，不用来说数量', ['strengthen', 'elevate']] };
      return reply({ items: items.map(({ id, word }) => ({ id, usage_tip: tips[word]?.[0] ?? '注意及物不及物', synonyms: tips[word]?.[1] ?? [] })) });
    }
    return reply({ diff: 'bulky 强调体积大、搬起来费劲；chunky 强调厚实、粗壮，常说衣物和身材。' });
  };
});
const requests = page => page.evaluate(() => window.__116_REQUESTS__.length);
const exists = (page, selector) => page.evaluate(s => !!document.querySelector(s), selector);

const openVocab = async page => {
  await page.clickText(['词库', 'Vocabulary'], { selector: 'header nav button', exact: false });
  await page.waitFor('[data-testid=vocab-search]', { timeout: 60_000 });
};
const search = async (page, text) => {
  // 手机宽度下详情开着时列表是隐藏的，先返回列表。
  await page.evaluate(() => { const back = document.querySelector('[data-testid=vocab-back]'); if (back && back.getBoundingClientRect().width > 0) back.click(); });
  await page.type('[data-testid=vocab-search]', text);
};
const openWord = async (page, name) => {
  await search(page, name);
  const selector = `[data-testid=vocab-list] [data-word-key="w:${name}"]`;
  await page.waitFor(selector);
  await page.click(selector);
  await page.waitUntil(`${name} 详情`, `document.querySelector('[data-testid=detail-headword]')?.innerText.trim() === ${JSON.stringify(name)} && !!document.querySelector('[data-testid=note-block]')`);
};
const setValue = (page, selector, value) => page.evaluate((s, v) => {
  const element = document.querySelector(s);
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, v);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}, selector, value);
const noSideScroll = async (page, what) => {
  const size = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  assert.ok(size.scroll <= size.width + 1, `${what} 出现横向滚动：${JSON.stringify(size)}`);
};
/** 元素滚到中间后，它自己的中心点没有被别的东西（悬浮按钮、底栏）盖住。 */
const notCovered = async (page, selector) => {
  const ok = await page.evaluate(s => {
    const element = document.querySelector(s);
    element.scrollIntoView({ block: 'center' });
    const r = element.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return element === hit || element.contains(hit);
  }, selector);
  assert.ok(ok, `${selector} 被别的东西盖住了`);
};

fs.mkdirSync(out, { recursive: true });
let session;
let page;
let failure;
const checks = {};
const screenshots = [];
const shot = async (name, full = false) => { await sleep(300); await page.screenshot(path.join(out, name), { full }); screenshots.push(name); };

try {
  // 先由当前应用建隔离库、画一张假「原笔记」，停掉后写入夹具再启动。
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  const pageJpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 900; canvas.height = 1200;
    const g = canvas.getContext('2d');
    g.fillStyle = '#fdfcf7'; g.fillRect(0, 0, 900, 1200);
    g.fillStyle = '#222'; g.font = '34px serif';
    g.fillText('12.3 笔记（测试用假页面）', 80, 120);
    g.fillText('cease ← stop, end   停止  #好东西', 90, 300);
    g.fillText('augment ← enhance, improve, increase', 90, 520);
    return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
  });
  page.close(); page = null;
  await stop(session.runDir);
  seed(session, pageJpeg);

  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });

  // 1. 没配 AI：看不到任何生成按钮，一次请求都没有。
  await installFake(page);
  await openVocab(page);
  await openWord(page, 'cease');
  assert.equal(await exists(page, '[data-testid=usage-tip-bar]'), false, '没配 AI 不该有批量按钮');
  assert.equal(await exists(page, '[data-testid=note-tip-generate]'), false, '没配 AI 不该有生成按钮');
  await openWord(page, 'bulky');
  await page.click('[data-testid=note-compare-open]');
  await page.waitFor('[data-testid=note-compare]');
  assert.equal(await exists(page, '[data-testid=compare-diff-ai]'), false, '没配 AI 不该有「让 AI 说说区别」');
  await page.click('[data-testid=compare-close]');
  assert.equal(await requests(page), 0, '没配 AI 应 0 次请求');
  checks.noAi = true;

  // 2. 配好假模型 → 批量补替换提醒：只发 1 次请求。
  await page.evaluate(() => localStorage.setItem('linguaclip_ai_config', JSON.stringify({ apiKey: '116-local-test-key', model: '116-fake-model', baseUrl: 'https://fake.invalid/v1' })));
  await page.reload();
  await installFake(page);
  await openVocab(page);
  await page.waitFor('[data-testid=usage-tip-start]');
  await page.click('[data-testid=usage-tip-start]');
  await page.waitUntil('提醒写进库', "!document.querySelector('[data-testid=usage-tip-bar]')", { timeout: 30_000 });
  assert.equal(await requests(page), 1, '批量补提醒应只发 1 次请求');
  const tips = query(session, "SELECT word_key, usage_tip, extra_synonyms FROM note_item WHERE register = '正式' ORDER BY word_key");
  checks.tips = tips;
  assert.ok(tips.every(row => row.usage_tip), `升级词都应有提醒：${JSON.stringify(tips)}`);
  assert.equal(tips.find(row => row.word_key === 'hinder').usage_tip, '后面接名词或 sb from doing', '原有提醒不能被覆盖');
  assert.deepEqual(JSON.parse(tips.find(row => row.word_key === 'cease').extra_synonyms), ['halt', 'discontinue']);
  assert.equal(query(session, "SELECT COUNT(*) AS n FROM review_word WHERE word_norm IN ('halt', 'discontinue')")[0].n, 0, '补充近义词不进库');

  // 3. cease 详情页。
  await openWord(page, 'cease');
  assert.equal(await page.text('[data-testid=note-plain]'), 'stop · end');
  assert.match(await page.text('[data-testid=note-tag]'), /#好东西/);
  assert.equal(await exists(page, '[data-testid=note-register]'), false, '词条页不再摆语体标签');
  assert.doesNotMatch(await page.text('[data-testid=note-block]'), /正式词|语体不是/);
  assert.equal(await page.text('[data-testid=note-usage-tip-text]'), '后接 to do 或名词，口语里少用');
  await page.evaluate(() => document.querySelector('[data-testid=note-block]').scrollIntoView({ block: 'center' }));
  await shot('01-cease-detail-1280.png');

  // 改替换提醒 → 刷新仍在。
  await page.click('[data-testid=note-tip-edit]');
  const edited = '后接 to do 或名词；口语里说 stop 更自然';
  await setValue(page, '[data-testid=note-tip-input]', edited);
  await page.click('[data-testid=note-tip-save]');
  await page.waitUntil('提醒已更新', `document.querySelector('[data-testid=note-usage-tip-text]')?.innerText === ${JSON.stringify(edited)}`);
  await page.reload();
  await installFake(page);
  await openVocab(page);
  await openWord(page, 'cease');
  assert.equal(await page.text('[data-testid=note-usage-tip-text]'), edited, '刷新后修改应还在');

  // 改标签、改原说法也能保存。
  await page.click('[data-testid=note-chips-edit]');
  await setValue(page, '[data-testid=note-tags-input]', '好东西，期末');
  await page.click('[data-testid=note-chips-save]');
  await page.waitUntil('标签已更新', "[...document.querySelectorAll('[data-testid=note-tag]')].map(e => e.innerText).join() === '#好东西,#期末'");
  await page.click('[data-testid=note-plain-edit]');
  await page.click('[data-testid=note-member-add]');
  await setValue(page, '[data-testid=note-member-word-3]', 'quit');
  const roles = () => page.evaluate(() => [...document.querySelectorAll('[data-testid^=note-member-role-]')].map(e => e.value));
  assert.deepEqual(await roles(), ['升级词', '原说法', '原说法', '原说法'], '近义组能直接设升级词 / 原说法');
  assert.equal(await exists(page, '[data-testid=note-member-register-0]'), false, '语体下拉框默认收起');
  await page.evaluate(() => document.querySelector('[data-testid=note-group-form]').scrollIntoView({ block: 'center' }));
  await shot('13-group-form-1280.png');
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.evaluate(() => document.querySelector('[data-testid=note-group-form]').scrollIntoView({ block: 'center' }));
  await noSideScroll(page, '近义组编辑 390');
  await shot('14-group-form-390.png');
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.click('[data-testid=note-group-save]');
  await page.waitUntil('原说法已更新', "document.querySelector('[data-testid=note-plain]')?.innerText === 'stop · end · quit'");
  assert.deepEqual(JSON.parse(query(session, "SELECT members FROM word_group WHERE id = 'grp:near-cease'")[0].members).map(m => m.role), ['升级词', '原说法', '原说法', '原说法'], '保存后 role 进库');
  await page.click('[data-testid=note-plain-edit]');
  await page.evaluate(() => document.querySelector('[data-testid=note-group-form] [aria-label="去掉第 4 个词"]').click());
  await page.click('[data-testid=note-group-save]');
  await page.waitUntil('原说法改回', "document.querySelector('[data-testid=note-plain]')?.innerText === 'stop · end'");

  // 看原笔记：默认收起，点开出现图片。
  assert.equal(await page.evaluate(() => document.querySelector('[data-testid=note-source]').open), false);
  assert.equal(await exists(page, '[data-testid=note-source-img]'), false, '默认不显示原图');
  await page.click('[data-testid=note-source] summary');
  await page.waitUntil('原图出现', "(document.querySelector('[data-testid=note-source-img]')?.naturalWidth ?? 0) > 0");
  await page.evaluate(() => document.querySelector('[data-testid=note-source]').scrollIntoView({ block: 'center' }));
  await shot('02-cease-source-1280.png');

  // 390 的 cease 详情。
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.evaluate(() => { document.querySelector('[data-testid=note-source] summary').click(); window.scrollTo(0, 0); document.querySelector('[data-testid=vocab-detail]').scrollIntoView({ block: 'start' }); });
  await noSideScroll(page, 'cease 详情 390');
  const order = await page.evaluate(() => {
    const top = s => document.querySelector(s).getBoundingClientRect().top;
    return [top('[data-testid=review-definitions]'), top('[data-testid=note-block]'), top('[data-testid=examples-section]')];
  });
  assert.ok(order[0] < order[1] && order[1] < order[2], `顺序应是释义、我的笔记、例句：${order}`);
  await shot('03-cease-detail-390.png');
  await shot('04-cease-detail-390-full.png', true);
  await notCovered(page, '[data-testid=note-tip-edit]');
  await page.evaluate(() => document.querySelector('[data-testid=note-block]').scrollIntoView({ block: 'start' }));
  await shot('05-cease-noteblock-390.png');

  // 4. 搜 stop：顶部块在最前，灰色补充行在最底下。
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await search(page, 'stop');
  await page.waitFor('[data-testid=note-lookup]');
  const lookup = await page.evaluate(() => {
    const list = document.querySelector('[data-testid=vocab-list]');
    const block = document.querySelector('[data-testid=note-lookup]');
    const extras = document.querySelector('[data-testid=lookup-extras]');
    return {
      first: list.firstElementChild === block,
      upgrades: [...block.querySelectorAll('[data-testid=lookup-formal]')].map(e => e.dataset.word),
      text: block.innerText,
      confusable: [...block.querySelectorAll('[data-testid=lookup-confusable]')].map(e => e.innerText.replace(/\s+/g, ' ')),
      extras: extras.innerText,
      extrasLast: block.lastElementChild === extras,
      others: [...list.querySelectorAll('[data-kind=word]')].map(e => e.dataset.wordKey),
      upgrade: [...list.querySelectorAll('[data-kind=upgrade]')].map(e => e.innerText),
    };
  });
  checks.lookup = lookup;
  assert.ok(lookup.first, '顶部块应排第一');
  assert.deepEqual(lookup.upgrades, ['cease']);
  assert.match(lookup.text, /升级词/);
  assert.doesNotMatch(lookup.text, /正式/);
  assert.match(lookup.confusable.join(), /hinder.*≠ stop，是阻碍/);
  assert.match(lookup.extras, /补充（不是你的笔记）：halt, discontinue/);
  assert.ok(lookup.extrasLast, '灰色补充行应在最底下');
  assert.ok(!lookup.others.includes('w:cease') && !lookup.others.includes('w:hinder'), '同一个词不重复列出');
  assert.ok(lookup.upgrade.some(text => text.includes('terminate') && !text.includes('cease')), `升级对照照旧命中且不重复 cease：${lookup.upgrade}`);
  await page.evaluate(() => document.querySelector('[data-testid=vocab-search]').scrollIntoView({ block: 'start' }));
  await sleep(300);
  await page.evaluate(() => window.scrollBy(0, -90));
  await shot('06-search-stop-1280.png');

  // 按单词来源筛选时顶部块隐藏，cease / hinder 仍要作为普通结果列出。
  const setSource = value => page.evaluate(v => {
    const select = document.querySelector('[data-testid=listening-filter]');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, v);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
  await setSource('vocab');
  await page.waitUntil('非听力下 cease、hinder 仍在', "!document.querySelector('[data-testid=note-lookup]') && ['w:cease', 'w:hinder'].every(k => document.querySelector(`[data-testid=vocab-list] [data-word-key=\"${k}\"]`))");
  checks.sourceFiltered = await page.evaluate(() => [...document.querySelectorAll('[data-testid=vocab-list] [data-kind=word]')].map(e => e.innerText.replace(/\s+/g, ' ')));
  await shot('11-source-filter-1280.png');
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.evaluate(() => document.querySelector('[data-testid=vocab-search]').scrollIntoView({ block: 'start' }));
  await noSideScroll(page, '来源筛选 390');
  await shot('12-source-filter-390.png');
  await setSource('all');
  await page.waitFor('[data-testid=note-lookup]');
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.evaluate(() => { const back = document.querySelector('[data-testid=vocab-back]'); if (back && back.getBoundingClientRect().width > 0) back.click(); });
  await page.waitFor('[data-testid=note-lookup]');
  await page.evaluate(() => document.querySelector('[data-testid=vocab-search]').scrollIntoView({ block: 'start' }));
  await noSideScroll(page, '搜 stop 390');
  const height = await page.evaluate(() => document.querySelector('[data-testid=note-lookup]').getBoundingClientRect().height / window.innerHeight);
  checks.lookupHeightRatio = height;
  assert.ok(height <= 0.55, `顶部块不应超过半屏：${height}`);
  await shot('07-search-stop-390.png');
  await page.evaluate(() => document.querySelector('[data-testid=note-lookup]').scrollIntoView({ block: 'start' }));
  await shot('08-search-stop-block-390.png');
  await notCovered(page, '[data-testid=lookup-compare]');

  // 超过半屏时可以展开：用很矮的窗口压一下。
  await page.setViewport(390, 300, { mobile: true, dpr: 2 });
  await page.waitFor('[data-testid=lookup-expand]');
  await page.click('[data-testid=lookup-expand]');
  await page.waitUntil('展开后', "document.querySelector('.note-lookup-body').dataset.expanded === 'true'");
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });

  // 点顶部块里的词进详情。
  await page.click('[data-testid=lookup-formal]');
  await page.waitUntil('进入 cease 详情', "document.querySelector('[data-testid=detail-headword]')?.innerText.trim() === 'cease'");

  // 5. bulky 对比 chunky；让 AI 说区别。
  await openWord(page, 'bulky');
  await page.click('[data-testid=note-compare-open]');
  await page.waitFor('[data-testid=note-compare]');
  const columns = await page.evaluate(() => [...document.querySelectorAll('[data-testid=compare-column]')].map(e => e.innerText));
  assert.equal(columns.length, 2);
  assert.match(columns[0], /bulky[\s\S]*体积大的[\s\S]*large and awkward[\s\S]*a bulky parcel/);
  assert.match(columns[1], /chunky[\s\S]*厚实的[\s\S]*thick and solid[\s\S]*a chunky sweater/);
  const before = await requests(page);
  await page.click('[data-testid=compare-diff-ai]');
  await page.waitFor('[data-testid=compare-diff-text]', { timeout: 30_000 });
  assert.equal(await requests(page), before + 1);
  assert.match(query(session, "SELECT diff_note FROM word_group WHERE id = 'grp:mix-bulky'")[0].diff_note, /bulky 强调体积大/);
  await shot('09-compare-1280.png');
  await page.click('[data-testid=compare-diff-edit]');
  await setValue(page, '[data-testid=compare-diff-input]', 'bulky 占地方、难搬；chunky 厚实粗壮。');
  await page.click('[data-testid=compare-diff-save]');
  await page.waitUntil('区别已改', "document.querySelector('[data-testid=compare-diff-text]')?.innerText.includes('占地方')");

  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await sleep(400);
  const tops = await page.evaluate(() => [...document.querySelectorAll('[data-testid=compare-column]')].map(e => Math.round(e.getBoundingClientRect().top)));
  assert.ok(tops[1] > tops[0] + 50, `390 宽对比卡应上下排：${tops}`);
  await noSideScroll(page, '对比卡 390');
  await notCovered(page, '[data-testid=compare-diff-edit]');
  await shot('10-compare-390.png');
  // 弹层整块要在右下角悬浮按钮上方。
  const clearance = await page.evaluate(() => {
    const panel = document.querySelector('[data-testid=note-compare]').firstElementChild.getBoundingClientRect();
    return { panelBottom: panel.bottom, height: window.innerHeight };
  });
  assert.ok(clearance.height - clearance.panelBottom >= 130, `对比弹层应让出底部悬浮按钮：${JSON.stringify(clearance)}`);

  console.log(`116 真实窗口回归通过：我的笔记块、就地修改、原笔记、按意思反查、易混对比、批量替换提醒；截图：${out}`);
} catch (error) {
  failure = error;
  console.error('116 真实窗口回归失败：', error);
  if (page) await page.screenshot(path.join(out, '99-failure.png')).catch(() => {});
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => {
    failure ||= error;
    process.exitCode = 1;
    console.error('停止隔离窗口失败：', error.message);
  });
  fs.writeFileSync(path.join(out, 'upgrade-view-116-summary.json'), JSON.stringify({ passed: !failure, failure: failure?.message ?? null, checks, screenshots }, null, 2));
}
