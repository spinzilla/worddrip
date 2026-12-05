// 119 真实窗口：期末 C 部分专项。隔离库预置 6 条说明书语料（还没归类）+ 4 条改错 + 1 条规矩，假模型在页面里替换 fetch，不联网。
// 断言：没配 AI 时 0 次请求并提示；规矩在最上面、改错带删除线和改法、语料按段落顺序；归类只发 1 次批量请求；手动改归类刷新后还在；
// 打印成 A4 不截断不乱码；扩写练习出题 1 次、批改 1 次、含「过度发挥」和可用语料、存句进对应段落；词库页入口和返回；
// 导入作文复盘图片录出改错 / 规矩、和已有的不重复、拿不准的补完确认。1280 / 390 各截整页。
// 在 app 目录：node dev/e2e/partc-119.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { connect } from './cdp.mjs';
import { start, stop, APP_DIR, E2E_ROOT } from './launch.mjs';
import { sleep } from './proc.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join(E2E_ROOT, `119-partc-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9519;
const TAG = '期末语料收集';
const RULE = 'Good vocabulary range but need to put priority on clarity, and watch out for over-interpretations';
const FIXES = [
  ['speaking of', 'regarding / in terms of', ''],
  ['for the sake of', 'for', ''],
  ['at the size of', 'with the dimensions of', '说尺寸要用 dimensions'],
  ['easily', 'with ease / straightforwardly', ''],
];
// [词 / 句, 中文, 例句, 假模型分到的段落]
const CORPUS = [
  ['Thanks to its special design, geographic factors pose no obstacle to it', '得益于特别的设计，地理因素不成问题', '', '衔接'],
  ['strike a balance between', '在两者间取得平衡', 'its unique layout strikes a balance between portability and screen size', '材料设计'],
  ['be synchronized with', '与……同步', 'A is synchronized with B to do something', '功能技术'],
  ['versatile', '多功能的', 'a versatile robot that can handle a wide range of activities', '总体介绍'],
  ['compact', '小巧的', 'its compact body fits into a pocket', '尺寸外观'],
  ['enable', '使能够', "the app's layout puts the search bar at the top, so users can find what they need in one tap", '衔接'],
];
const ORDER = ['总体介绍', '尺寸外观', '材料设计', '功能技术', '优势结论', '衔接'];
const SENTENCE = 'Weighing only 240 g, the foldable drone is compact and waterproof, so it is easy to transport.';

function seed(session) {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'));
  try {
    db.exec('BEGIN IMMEDIATE');
    const item = db.prepare(`INSERT INTO note_item (id, kind, word_key, word, gloss_zh, gloss_en, example, tags, source_label, batch_id, created_at, updated_at, deleted)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed-119', ?, ?, 0)`);
    let n = 0;
    const add = (kind, word, zh, en, example, tags, label) => {
      const at = `2026-12-03T00:00:${String(++n).padStart(2, '0')}Z`;
      item.run(`note:119-${n}`, kind, word.toLowerCase(), word, zh, en, example, JSON.stringify(tags), label, at, at);
    };
    for (const [word, zh, example] of CORPUS) add('word', word, zh, '', example, [TAG], '12.3.pdf 第 2 页');
    for (const [original, revised, reason] of FIXES) add('fix', original, reason, revised, '', [], '11.24.pdf 第 12 页');
    add('rule', RULE, '', '', '', [], '11.24.pdf 第 12 页');
    db.exec('COMMIT');
  } finally { db.close(); }
}

const query = (session, sql, ...params) => {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'), { readOnly: true });
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
};

/** 假模型：每次刷新都重新装上；每个请求按种类记进 localStorage。 */
function fakeModel(config) {
  window.__ES_E2E_HTTP_FETCH__ = async (_url, init) => {
    const body = JSON.parse(init.body);
    const content = body.messages[0].content;
    const log = JSON.parse(localStorage.getItem('es119.log') || '[]');
    let kind = 'other';
    let reply = {};
    if (typeof content !== 'string') {
      kind = 'vision';
      reply = config.essay;
    } else if (content.includes('最适合用在说明书的哪个段落')) {
      kind = 'classify';
      const items = JSON.parse(content.slice(content.lastIndexOf('Items:\n') + 7));
      reply = { items: items.map(i => ({ id: i.id, section: config.sections[i.text] || '未归类' })) };
    } else if (content.includes('出一道英语考试练习题')) {
      kind = 'task';
      reply = { device: 'a foldable camera drone', note: 'wt. 240g; foldable → easy transpt.', section: '尺寸外观' };
    } else if (content.includes('请严格、简短地批改')) {
      kind = 'judge';
      localStorage.setItem('es119.judge', content);
      reply = { grammar: { ok: true, comment: '' }, coverage: { ok: true, missing: '' }, overreach: { found: true, added: 'waterproof（笔记里没说防水）' }, used: ['c1'], suggest: ['c2'], model: 'Weighing 240 g, the drone is foldable, which makes it easy to transport.' };
    }
    log.push(kind);
    localStorage.setItem('es119.log', JSON.stringify(log));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}

const fix = (original, revised, extra = {}) => ({ original, revised, reason: '', uncertain: false, uncertainReason: '', bbox: null, ...extra });
const ESSAY = {
  pageType: 'essay', items: [], groups: [],
  fixes: [...FIXES.map(([o, r]) => fix(o, r)), fix('on Internet', 'on the Internet'), fix('XX of length', '', { bbox: [0.1, 0.5, 0.4, 0.05] })],
  rules: [{ text: RULE }, { text: 'Dimensions: XX by XX by XX' }],
};

fs.mkdirSync(out, { recursive: true });
let session;
let page;
let failure;
const checks = {};
const screenshots = [];
const requests = () => page.evaluate(() => JSON.parse(localStorage.getItem('es119.log') || '[]'));
const count = async kind => (await requests()).filter(k => k === kind).length;
const shot = async (name, options) => { await page.screenshot(path.join(out, name), options); screenshots.push(name); };
/** 应用是中间区域滚动：整页截图要先把窗口拉到内容那么高。 */
const fullShot = async (name, width, mobile) => {
  await page.setViewport(width, 900, { mobile, dpr: mobile ? 2 : 1 });
  const height = await page.evaluate(() => { const m = document.querySelector('main'); m.scrollTo(0, 0); return Math.ceil(m.getBoundingClientRect().top + m.scrollHeight); });
  await page.setViewport(width, Math.max(900, height), { mobile, dpr: mobile ? 2 : 1 });
  await shot(name, { full: false });
  return height;
};
const sectionTexts = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-testid=partc-section]')].map(s => [s.dataset.section, s.innerText])));
const sectionOrder = () => page.evaluate(() => [...document.querySelectorAll('[data-testid=partc-section]')].map(s => s.dataset.section));
const openFromHome = async () => {
  await page.click('[data-testid=home-partc]');
  await page.waitFor('[data-testid=partc-corpus]');
};
const setValue = (selector, value) => page.evaluate((sel, val) => {
  const element = document.querySelector(sel);
  const proto = element.tagName === 'SELECT' ? HTMLSelectElement.prototype : element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, val);
  element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}, selector, value);
const boot = async () => {
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
};

try {
  // 先让应用建好隔离库，停掉后写夹具。
  await boot();
  await page.waitFor('[data-testid=home-partc]');
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('note_struct_ingest', { request: { batchId: 'init', date: '2026-12-03', items: [], groups: [] } }));
  page.close(); page = null;
  await stop(session.runDir);
  seed(session);
  await boot();
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${fakeModel})(${JSON.stringify({ sections: Object.fromEntries(CORPUS.map(c => [c[0], c[3]])), essay: ESSAY })})` });
  await page.evaluate(() => { localStorage.removeItem('linguaclip_ai_config'); localStorage.removeItem('es119.log'); });
  await page.reload();
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });

  // 1. 没配 AI：全在「未归类」、可手动改，练习区显示提示，0 次请求
  await openFromHome();
  await page.waitFor('[data-testid=partc-practice-no-ai]');
  await sleep(1500);
  assert.match(await page.text('[data-testid=partc-practice]'), /需要在设置里配 AI 才能练/);
  assert.match((await sectionTexts())['未归类'], /compact/);
  assert.equal(await page.evaluate(() => document.querySelectorAll('[data-section=未归类] [data-testid=partc-entry]').length), 6);
  assert.equal(await page.evaluate(() => !!document.querySelector('[data-testid=partc-next], [data-testid=partc-classify], [data-testid=partc-error]')), false);
  assert.deepEqual(await requests(), []);
  checks.noAi = '0 次请求，显示提示';
  await shot('01-partc-no-ai-1280.png');

  // 2. 配上 AI：打开页面自动归类，只发 1 次批量请求
  await page.evaluate(() => localStorage.setItem('linguaclip_ai_config', JSON.stringify({ apiKey: '119-local-test-key', model: '119-fake', baseUrl: 'https://fake.invalid/v1' })));
  await page.reload();
  await openFromHome();
  await page.waitUntil('归类完成', "!document.querySelector('[data-section=未归类]') && document.querySelector('[data-section=功能技术]')?.innerText.includes('be synchronized with')", { timeout: 30_000 });
  await sleep(1500);
  assert.equal(await count('classify'), 1, '归类只发 1 次批量请求');
  assert.deepEqual(await sectionOrder(), ORDER);
  const texts = await sectionTexts();
  for (const [word, , , section] of CORPUS) assert.ok(texts[section].includes(word), `${word} 应在 ${section}`);
  // 规矩最上面，改错带删除线 + 改法
  const layout = await page.evaluate(() => {
    const top = id => document.querySelector(`[data-testid=${id}]`).getBoundingClientRect().toJSON();
    const rows = [...document.querySelectorAll('[data-testid=partc-fix]')].map(row => ({
      del: row.querySelector('del').innerText, bold: row.querySelector('strong').innerText,
      line: getComputedStyle(row.querySelector('del')).textDecorationLine, weight: Number(getComputedStyle(row.querySelector('strong')).fontWeight),
    }));
    return { rules: top('partc-rules'), fixes: top('partc-fixes'), corpus: top('partc-corpus'), rows, ruleText: document.querySelector('[data-testid=partc-rule]').innerText };
  });
  assert.equal(layout.ruleText, RULE);
  assert.ok(layout.rules.top < layout.fixes.top, '规矩在改错上面');
  assert.ok(layout.rules.right <= layout.corpus.left && Math.abs(layout.rules.top - layout.corpus.top) < 2, '桌面两栏：左规矩改错、右语料');
  assert.deepEqual(layout.rows.map(r => [r.del, r.bold]), FIXES.map(f => [f[0], f[1]]));
  assert.ok(layout.rows.every(r => r.line.includes('line-through') && r.weight >= 600));
  checks.classifyRequests = 1;

  // 点开一条能看原笔记
  await page.click('[data-section=材料设计] [data-testid=partc-entry-open]');
  await page.waitFor('[data-section=材料设计] [data-testid=note-source]');
  await page.click('[data-section=材料设计] [data-testid=partc-entry-open]');

  // 3. 截整页
  checks.height1280 = await fullShot('02-partc-full-1280.png', 1280, false);
  checks.height390 = await fullShot('03-partc-full-390.png', 390, true);
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.evaluate(() => document.querySelector('main').scrollTo(0, 0));
  await shot('04-partc-390-screen1.png', { full: false });
  await page.evaluate(() => { const m = document.querySelector('main'); m.scrollTo(0, m.clientHeight - 40); });
  await sleep(300);
  await shot('05-partc-390-screen2.png', { full: false });
  const overflow = await page.evaluate(() => {
    const m = document.querySelector('main');
    const wide = [...document.querySelectorAll('[data-testid=partc-page] *')].filter(e => e.getBoundingClientRect().right > window.innerWidth + 1).map(e => e.tagName + ' ' + e.className);
    return { main: m.scrollWidth - m.clientWidth, doc: document.documentElement.scrollWidth - window.innerWidth, wide };
  });
  assert.deepEqual(overflow, { main: 0, doc: 0, wide: [] }, '手机上不横向滚动');
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });

  // 4. 手动改归类，刷新后还在，也不再发归类请求
  const moved = CORPUS[0][0];
  await page.click('[data-section=衔接] [data-testid=partc-entry-open]');
  await setValue('[data-testid=partc-move][data-id="note:119-1"]', '优势结论');
  await page.waitUntil('改归类生效', `document.querySelector('[data-section=优势结论]').innerText.includes(${JSON.stringify(moved)})`);
  assert.equal(query(session, "SELECT section FROM note_item WHERE id = 'note:119-1'")[0].section, '优势结论');
  await page.reload();
  await openFromHome();
  await page.waitUntil('刷新后归类仍在', `document.querySelector('[data-section=优势结论]')?.innerText.includes(${JSON.stringify(moved)})`);
  await sleep(1000);
  assert.equal(await count('classify'), 1, '已归类的不再发请求');
  checks.manualMoveKept = true;

  // 5. 打印成 A4：全部内容都在 PDF 里
  const pdf = await page.send('Page.printToPDF', { paperWidth: 8.27, paperHeight: 11.69, marginTop: 0.47, marginBottom: 0.47, marginLeft: 0.47, marginRight: 0.47, printBackground: true }, 60_000);
  const bytes = Buffer.from(pdf.data, 'base64');
  fs.writeFileSync(path.join(out, 'partc-print-a4.pdf'), bytes);
  const pdfjs = await import(pathToFileURL(path.join(APP_DIR, 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.mjs')).href);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  let printed = '';
  let rightEdge = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    const sheet = await doc.getPage(i);
    const { items } = await sheet.getTextContent();
    printed += items.map(item => item.str).join('');
    for (const item of items) if (item.str.trim()) rightEdge = Math.max(rightEdge, (item.transform[4] + item.width) / sheet.view[2]);
  }
  checks.pdfTextRightEdge = Math.round(rightEdge * 100) / 100;
  assert.ok(rightEdge > 0.7 && rightEdge <= 1, `打印应用满纸宽且不超出纸面：文字最右到 ${rightEdge}`);
  const flat = value => value.normalize('NFKC').replace(/\s+/g, '');
  const pdfText = flat(printed);
  const wanted = ['C部分动笔前看一眼', '我的规矩', RULE, ...FIXES.flatMap(f => [f[0], f[1]]), ...CORPUS.flatMap(c => [c[0], c[2]]).filter(Boolean), '总体介绍', '优势结论', '衔接'];
  const missing = wanted.filter(value => !pdfText.includes(flat(value)));
  fs.writeFileSync(path.join(out, 'partc-print-text.txt'), printed);
  assert.deepEqual(missing, [], 'PDF 里缺内容（截断或乱码）');
  assert.ok(!pdfText.includes('扩写练习') && !pdfText.includes('打印'), '练习区和按钮不打印');
  checks.pdfPages = doc.numPages;

  // 6. 扩写练习
  await page.click('[data-testid=partc-next]');
  await page.waitFor('[data-testid=partc-task-note]');
  assert.equal(await page.text('[data-testid=partc-task-section]'), '尺寸外观');
  assert.equal(await count('task'), 1);
  await setValue('[data-testid=partc-sentence]', SENTENCE);
  await page.click('[data-testid=partc-check]');
  await page.waitFor('[data-testid=partc-verdict]');
  assert.equal(await count('judge'), 1);
  assert.match(await page.text('[data-testid=partc-check-overreach]'), /过度发挥[\s\S]*waterproof/);
  assert.match(await page.text('[data-testid=partc-used]'), /compact/);
  assert.match(await page.text('[data-testid=partc-suggest]'), /enable|Thanks|strike|versatile|synchronized/);
  const judgePrompt = await page.evaluate(() => localStorage.getItem('es119.judge'));
  assert.ok(judgePrompt.includes(RULE) && judgePrompt.includes('with the dimensions of') && judgePrompt.includes('compact'));
  await page.setViewport(1280, 1100, { mobile: false, dpr: 1 });
  await page.evaluate(() => document.querySelector('[data-testid=partc-practice]').scrollIntoView({ block: 'start' }));
  await shot('06-partc-practice-1280.png', { full: false });
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.evaluate(() => document.querySelector('[data-testid=partc-verdict]').scrollIntoView({ block: 'start' }));
  await sleep(300);
  await shot('07-partc-practice-390.png', { full: false });
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  const reviewBefore = query(session, 'SELECT COUNT(*) AS n FROM review_word')[0].n;
  await page.click('[data-testid=partc-save-mine]');
  await page.waitFor('[data-testid=partc-save-mine-done]');
  await page.waitUntil('存的句子出现在段落里', `document.querySelector('[data-section=尺寸外观]').innerText.includes(${JSON.stringify(SENTENCE)})`);
  const saved = query(session, "SELECT kind, section, source_label, tags FROM note_item WHERE word = ? AND deleted = 0", SENTENCE);
  assert.deepEqual(saved.map(r => [r.kind, r.section, r.source_label, r.tags]), [['sentence', '尺寸外观', '练习', JSON.stringify([TAG])]]);
  assert.equal(query(session, 'SELECT COUNT(*) AS n FROM review_word')[0].n, reviewBefore, '练习句不进复习');
  assert.deepEqual((await requests()).sort(), ['classify', 'judge', 'task']);
  checks.practice = true;

  // 7. 返回；从词库页也能进
  await page.click('[data-testid=partc-back]');
  await page.waitFor('[data-testid=home-partc]');
  await page.clickText(['词库', 'Vocabulary'], { selector: 'header nav button', exact: false });
  await page.click('[data-testid=vocab-partc]');
  await page.waitFor('[data-testid=partc-corpus]');
  await page.click('[data-testid=partc-back]');
  await page.waitFor('[data-testid=vocab-partc]');
  checks.vocabEntry = true;

  // 8. 导入作文复盘页：已有的 4 改错 + 1 规矩不重复，新的入库，没认出改法的等用户补
  await page.clickText('录笔记', { exact: false });
  await page.waitFor('[data-testid=struct-file]', { visible: false });
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 600; canvas.height = 800;
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 600, 800); g.fillStyle = '#000'; g.font = '24px serif'; g.fillText('essay review page', 60, 420);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const input = document.querySelector('[data-testid=struct-file]');
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], '11.24.png', { type: 'image/png' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitFor('[data-testid=struct-page-0]', { timeout: 60_000 });
  await page.click('[data-testid=struct-recognize]');
  await page.waitFor('[data-testid=struct-summary]', { timeout: 60_000 });
  const summary = await page.text('[data-testid=struct-summary-text]');
  assert.match(summary, /改错 1 条，规矩 1 条（5 条以前录过，已跳过）；有 1 条需要你看一下/, summary);
  await setValue('[data-testid=struct-review-revised-0]', 'XX in length');
  await page.click('[data-testid=struct-review-confirm-0]');
  await page.waitFor('[data-testid=struct-review-done-0]');
  assert.match(await page.text('[data-testid=struct-summary-text]'), /改错 2 条，规矩 1 条/);
  await page.evaluate(() => document.querySelector('[data-testid=struct-summary]').scrollIntoView({ block: 'start' }));
  await shot('08-essay-import-1280.png', { full: false });
  assert.equal(query(session, "SELECT COUNT(*) AS n FROM note_item WHERE kind = 'fix' AND deleted = 0")[0].n, 6);
  assert.equal(query(session, "SELECT COUNT(*) AS n FROM note_item WHERE kind = 'rule' AND deleted = 0")[0].n, 2);
  assert.equal(query(session, 'SELECT COUNT(*) AS n FROM review_word')[0].n, reviewBefore, '作文页不抽词');
  checks.essayImport = summary;

  checks.pageErrors = page.errors;
  console.log(`119 真实窗口回归通过；截图和 PDF：${out}`);
} catch (error) {
  failure = error;
  console.error('119 真实窗口回归失败：', error);
  if (page) await page.screenshot(path.join(out, '99-failure.png')).catch(() => {});
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => {
    failure ||= error;
    process.exitCode = 1;
    console.error('停止隔离窗口失败：', error.message);
  });
  fs.writeFileSync(path.join(out, 'partc-119-summary.json'), JSON.stringify({ passed: !failure, failure: failure?.message ?? null, checks, screenshots }, null, 2));
}
