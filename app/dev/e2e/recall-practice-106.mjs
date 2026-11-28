// 106 真实窗口：考察结束后的「趁热造个句」。
//   在 app 目录：node dev/e2e/recall-practice-106.mjs
// 隔离词库、WebView 数据和截图写在 D:\tmp\es-e2e\106-practice-*；
// 出题请求由页面内假接口替代；例句 / 判句请求走本机假模型（本脚本里起的小服务，会记请求日志）。
// 三轮：A 正常（1 个批量请求、存改后、存这句、跳过、先不练了）→ B 没配 AI → C 批量请求报错再重试。
// 每轮结束比较词的状态 / 到期日：三轮必须一样（造句练习不能影响复习结果）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect } from './cdp.mjs';
import { start, stop } from './launch.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `106-practice-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9506;
const WORDS = ['resilient', 'coherent', 'durable']; // 1 对、1 错、1 忘记
const ID = index => `rv:106-${index + 1}`;
const localDate = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};
const issue = `${new Date().getMonth() + 1}.${new Date().getDate()}`;

// ---------------------------------------------------------------- 本机假模型
const fakeLog = [];
let batchMode = 'ok'; // ok | fail-once
let batchFailed = false;
const batchLog = () => fakeLog.filter(entry => entry.kind === 'batch'); // 114：= 场景批量请求
const refLog = () => fakeLog.filter(entry => entry.kind === 'ref'); // 单个词的参考句请求
const fakeServer = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw || '{}');
  const prompt = (body.messages ?? []).map(m => String(m.content ?? '')).join('\n');
  const reply = content => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content } }] })); };
  if (prompt.includes('Words:\n')) {
    const from = prompt.indexOf('Words:\n') + 'Words:\n'.length;
    const items = JSON.parse(prompt.slice(from, prompt.indexOf('\n\nReturn only', from)));
    fakeLog.push({ kind: 'batch', ids: items.map(item => item.id) });
    if (batchMode === 'fail-once' && !batchFailed) {
      batchFailed = true;
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'fake batch failure' } }));
      return;
    }
    reply(JSON.stringify({ items: items.map(({ id, target }) => ({ id, scenario: `用 ${target} 说说你这周写论文时遇到的一个小难题` })) }));
    return;
  }
  if (prompt.includes('Expression:')) {
    const word = /"target":\s*"([^"]+)"/.exec(prompt)?.[1] ?? 'resilient';
    fakeLog.push({ kind: 'ref', target: word });
    reply(JSON.stringify({ examples: [{ sentence: `Students were asked to stay ${word} during the group project.`, collocation: `stay ${word}`, chinese: `小组项目期间，同学们被要求保持${word}。` }] }));
    return;
  }
  const target = /Target expression: "([^"]+)"/.exec(prompt)?.[1] ?? 'resilient';
  fakeLog.push({ kind: 'grade', target });
  reply(JSON.stringify({
    usedTarget: true, grammarOk: false, verdict: 'wrong', reason: '搭配不太地道，改成 stayed 更贴切。', targetForm: target,
    grammarFix: `The team stayed ${target} after the setback.`, academicUpgrade: `The team remained remarkably ${target} throughout the crisis.`, taskOk: true,
  }));
});
await new Promise(resolve => fakeServer.listen(0, '127.0.0.1', resolve));
const fakePort = fakeServer.address().port;

// ---------------------------------------------------------------- 夹具
function seedWords(session) {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'));
  try {
    const insertWord = db.prepare(`
      INSERT INTO review_word
        (id, ord, line, raw, word, word_norm, issue, added_at, status, level, due, note,
         imported_at, updated_at, deleted, source, verification_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, '🌱待考察', NULL, '', '', ?, ?, 0, '106 隔离回归', '未查证')
    `);
    const insertDefinition = db.prepare(`
      INSERT INTO review_definition (word_id, source_file, source_line, pos, english, chinese)
      VALUES (?, '106-isolated-test.md', ?, 'adj.', 'able to recover after difficulty', '经受打击后能够恢复的')
    `);
    const today = localDate();
    db.exec('BEGIN IMMEDIATE');
    try {
      WORDS.forEach((word, index) => {
        const raw = `| ${word} | adj. | able to recover after difficulty | 🌱待考察 | | |`;
        insertWord.run(ID(index), index + 1, index + 1, raw, word, word, issue, today, today, today);
        insertDefinition.run(ID(index), index + 1);
      });
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  } finally { db.close(); }
}

function resetWords(session) {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'));
  try {
    db.exec("UPDATE review_word SET status = '🌱待考察', level = NULL, due = '' WHERE id LIKE 'rv:106-%'; DELETE FROM vocab_example; DELETE FROM review_log;");
  } finally { db.close(); }
}

const dbRead = (session, sql) => {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'), { readOnly: true });
  try { return db.prepare(sql).all(); } finally { db.close(); }
};
const wordStates = session => dbRead(session, "SELECT id, status, level, due FROM review_word WHERE id LIKE 'rv:106-%' ORDER BY ord")
  .map(row => ({ ...row }));
const examplesOf = (session, word) => dbRead(session, `SELECT sentence, source, original FROM vocab_example WHERE word_key = '${word}' ORDER BY id`).map(row => ({ ...row }));

async function setupPage(page, modelOn) {
  await page.evaluate((portNumber, on) => {
    if (on) {
      localStorage.setItem('linguaclip_ai_config', JSON.stringify({ apiKey: '106-local-test-key', model: '106-fake-model', baseUrl: `http://127.0.0.1:${portNumber}/v1` }));
    } else {
      localStorage.removeItem('linguaclip_ai_config');
    }
    window.__ES_E2E_FILL_ONLY__ = true;
    window.__ES_E2E_HTTP_FETCH__ = async (url, init) => {
      const prompt = init?.body ? JSON.parse(init.body).messages?.[0]?.content ?? '' : '';
      const marker = 'Items:\n';
      const at = typeof prompt === 'string' ? prompt.lastIndexOf(marker) : -1;
      if (at >= 0) {
        const items = JSON.parse(prompt.slice(at + marker.length));
        const content = JSON.stringify({ questions: items.map(({ id, target }) => ({
          id, meaning: 'able to recover after difficulty',
          sentence: `After repeated setbacks, the team proved [[${target}]] enough to continue.`,
        })) });
        return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return fetch(url, init);
    };
  }, fakePort, modelOn);
}

const exists = (page, selector) => page.evaluate(sel => !!document.querySelector(sel), selector);
const count = (page, selector) => page.evaluate(sel => document.querySelectorAll(sel).length, selector);
const textOf = (page, selector) => page.evaluate(sel => document.querySelector(sel)?.innerText ?? '', selector);
const clickControl = (page, selector) => page.evaluate(target => {
  const element = document.querySelector(target);
  if (!(element instanceof HTMLElement) || (element instanceof HTMLButtonElement && element.disabled)) {
    throw new Error(`按钮不可点：${target}；元素=${element?.outerHTML ?? '不存在'}`);
  }
  element.click();
}, selector);
const cardWords = page => page.evaluate(() => [...document.querySelectorAll('[data-testid=practice-card]')].map(card => card.getAttribute('data-word')));
const card = word => `[data-testid=practice-card][data-word="${word}"]`;
const noAnim = page => page.evaluate(() => {
  if (document.getElementById('e2e-no-anim')) return;
  const style = document.createElement('style');
  style.id = 'e2e-no-anim';
  style.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}';
  document.head.appendChild(style);
});
const screenshots = [];
const shot = async (page, name) => { await noAnim(page); await page.screenshot(path.join(out, name)); screenshots.push(name); };
const pass = text => console.log(`PASS ${text}`);

async function launch(session0, modelOn) {
  const session = await start({ runDir, port });
  const page = await connect({ port: session.port });
  await page.waitReady();
  await setupPage(page, modelOn);
  await page.clickText(['词库', 'Vocabulary'], { selector: 'header nav button', exact: false });
  await page.waitFor('[data-testid=first-test-panel]');
  await page.waitUntil('首考开始按钮可用', "(() => { const b = document.querySelector('[data-testid=first-test-start]'); return !!b && !b.disabled; })()", { timeout: 30_000 });
  return { session, page };
}

/** 打开首考、答完（第 1 个答对、第 2 个答错、第 3 个忘记了）、进结果页。 */
async function runExam(page) {
  await clickControl(page, '[data-testid=first-test-start]');
  await page.waitFor('[data-testid=first-test-preview]');
  await clickControl(page, '[data-testid=first-preview-skip]');
  await page.waitFor('[data-testid=recall]', { timeout: 15_000 });
  await page.waitFor('[data-testid=recall-question]', { timeout: 90_000 });
  await page.waitUntil('题目准备完成', "!document.querySelector('[data-testid=recall-preparing]') && document.querySelectorAll('[data-testid=recall-question]').length === 3", { timeout: 90_000 });
  const input = index => `[data-testid=recall-question][data-word="${ID(index)}"] [data-testid=recall-input]`;
  await page.type(input(0), WORDS[0]);
  await page.type(input(1), 'banana');
  await clickControl(page, `[data-testid=recall-question][data-word="${ID(2)}"] [data-testid=recall-forgot]`);
  await clickControl(page, '[data-testid=recall-submit]');
  await page.waitFor('[data-testid=recall-next]', { timeout: 30_000 });
  await page.waitUntil('保存键可点', "(() => { const b = document.querySelector('[data-testid=recall-next]'); return !!b && !b.disabled; })()", { timeout: 30_000 });
  await clickControl(page, '[data-testid=recall-next]');
  await page.waitFor('[data-testid=recall-summary]', { timeout: 30_000 });
}

async function finishRound(page) {
  await clickControl(page, '[data-testid=recall-finish]');
  await page.waitUntil('首考弹层退出', "!document.querySelector('[data-testid=recall]')", { timeout: 15_000 });
  await new Promise(resolve => setTimeout(resolve, 1500)); // 让库里的写入落盘再读
}

fs.mkdirSync(out, { recursive: true });
let session;
let page;
let failed;
try {
  // 先起一次建库，关掉后塞 3 个待首考新词。
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  page.close(); page = null;
  await stop(session.runDir);
  seedWords(session);

  // ================= A：正常 =================
  ({ session, page } = await launch(session, true));
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await runExam(page);
  assert.equal(await exists(page, '[data-testid=practice]'), true, 'A：结果页直接有「趁热造个句」');
  assert.equal(await page.evaluate(() => document.querySelector('[data-testid=practice]').closest('details') === null), true, 'A：不在任何折叠里');
  assert.match(await textOf(page, '[data-testid=practice] h3'), /趁热造个句/);
  const order = await cardWords(page);
  assert.equal(order.length, 3, `A：3 张小卡，实际 ${order}`);
  assert.equal(order[2], 'resilient', `A：答对的排最后：${order}`);
  assert.deepEqual([...order.slice(0, 2)].sort(), ['coherent', 'durable'], `A：答错 / 忘记的排前面：${order}`);
  pass(`A：结果页直接出现趁热造个句，3 张小卡，顺序 ${order.join(' → ')}`);

  await page.waitUntil('3 张卡都有场景提示', "document.querySelectorAll('[data-testid=practice-scenario][data-state=ready]').length === 3", { timeout: 30_000 });
  assert.equal(batchLog().length, 1, `A：场景批量请求只发 1 个，实际 ${batchLog().length}`);
  assert.deepEqual([...batchLog()[0].ids].sort(), [ID(0), ID(1), ID(2)]);
  assert.equal(fakeLog.filter(entry => entry.kind !== 'batch').length, 0, 'A：结果页出现时没有「写例句」等别的请求');
  assert.equal(await count(page, '[data-testid=practice-scenario-text]'), 3, 'A：每张卡 1 句场景');
  assert.equal(await count(page, '[data-testid=practice-input]'), 3, 'A：每张卡有输入框');
  assert.match(await textOf(page, `${card('coherent')} [data-testid=practice-scenario-text]`), /用 coherent .*小难题/);
  assert.equal(await count(page, '[data-testid=practice-ref-sentence]'), 0, 'A：没点之前没有参考句');
  assert.equal(await count(page, '[data-testid=practice-ref-ask]'), 3, 'A：每张卡有「看个参考句」');
  pass('A：结果页只发了 1 个场景批量请求，每张卡有中文场景和输入框，没有自动例句');
  await shot(page, 'A-1280-practice.png');

  // 第一张卡（coherent 或 durable）：自己写一句 → 让 AI 看看 → 存改后。选 coherent。
  const own = 'The coherent team is stayed after setback.';
  await page.type(`${card('coherent')} [data-testid=practice-input]`, own);
  await clickControl(page, `${card('coherent')} [data-testid=practice-check]`);
  await page.waitFor(`${card('coherent')} [data-testid=own-result]`, { timeout: 30_000 });
  await page.waitFor(`${card('coherent')} [data-testid=own-save-fixed]`);
  await shot(page, 'A-1280-check-result.png');
  await clickControl(page, `${card('coherent')} [data-testid=own-save-fixed]`);
  await page.waitFor(`${card('coherent')} [data-testid=own-saved]`);
  // durable：点「看个参考句」才请求这一个词 → 存这句
  assert.equal(refLog().length, 0, 'A：点之前没有参考句请求');
  await clickControl(page, `${card('durable')} [data-testid=practice-ref-ask]`);
  await page.waitFor(`${card('durable')} [data-testid=practice-ref-sentence]`, { timeout: 30_000 });
  assert.equal(refLog().length, 1, 'A：点一次只发 1 个参考句请求');
  assert.deepEqual(refLog()[0].target, 'durable');
  await shot(page, 'A-1280-reference.png');
  await clickControl(page, `${card('durable')} [data-testid=practice-save-ref]`);
  await page.waitFor(`${card('durable')} [data-testid=practice-ref-saved]`);
  // resilient：跳过
  await clickControl(page, `${card('resilient')} [data-testid=practice-skip]`);
  await page.waitUntil('跳过后少一张卡', "document.querySelectorAll('[data-testid=practice-card]').length === 2");
  pass('A：写一句 → 让 AI 看看 → 存改后；AI 例句存这句；跳过一张');

  // 390 宽截图
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.waitUntil('窗口宽度 390', 'window.innerWidth === 390', { timeout: 10_000 });
  await page.evaluate(() => document.querySelector('[data-testid=practice]').scrollIntoView({ block: 'start' }));
  await shot(page, 'A-390-practice.png');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true, 'A：390 宽无横向溢出');
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.waitUntil('窗口宽度 1280', 'window.innerWidth === 1280', { timeout: 10_000 });

  // 先不练了 → 收起；完成照常可点
  await clickControl(page, '[data-testid=practice-toggle]');
  await page.waitUntil('块收起', "document.querySelector('[data-testid=practice]')?.getAttribute('data-collapsed') === '1' && !document.querySelector('[data-testid=practice-list]')");
  assert.equal(await page.evaluate(() => !document.querySelector('[data-testid=recall-finish]').disabled), true, 'A：收起后「完成」可点');
  await shot(page, 'A-1280-collapsed.png');
  await finishRound(page);

  const aExamples = { coherent: examplesOf(session, 'coherent'), durable: examplesOf(session, 'durable') };
  assert.equal(aExamples.coherent.length, 1);
  assert.equal(aExamples.coherent[0].source, 'AI改过', 'A：存改后的来源是「AI改过」');
  assert.equal(aExamples.coherent[0].sentence, 'The team stayed coherent after the setback.');
  assert.equal(aExamples.coherent[0].original, own);
  assert.equal(aExamples.durable.length, 1);
  assert.equal(aExamples.durable[0].source, 'AI生成', 'A：存参考句的来源是「AI生成」');
  assert.equal(examplesOf(session, 'resilient').length, 0, 'A：跳过的词什么都没存');
  const stateA = wordStates(session);
  assert.equal(stateA.length, 3);
  assert.equal(stateA[0].status, 'L3', `A：答对的首考进 L3，实际 ${JSON.stringify(stateA)}`);
  assert.equal(stateA[1].status, 'L1');
  assert.equal(stateA[2].status, 'L1');
  pass(`A：库里「我的例句」正确（AI改过 / AI生成），状态 ${stateA.map(s => s.status).join('/')}`);
  page.close(); page = null;
  await stop(session.runDir);

  // ================= B：没配 AI =================
  resetWords(session);
  const batchBefore = batchLog().length;
  const requestsBefore = fakeLog.length;
  ({ session, page } = await launch(session, false));
  await runExam(page);
  await page.waitFor('[data-testid=practice]');
  assert.equal(await count(page, '[data-testid=practice-card]'), 3, 'B：仍有 3 张小卡');
  assert.equal(await count(page, '[data-testid=practice-no-model]'), 3, 'B：每张卡有「去设置配 AI」的提示');
  assert.match(await textOf(page, `${card('resilient')} [data-testid=practice-scenario-text]`), /用 resilient 写一句和你自己有关的话/, 'B：显示固定模板场景');
  assert.equal(await count(page, '[data-testid=practice-ref-ask]'), 0, 'B：没配 AI 没有「看个参考句」');
  assert.equal(await page.evaluate(sel => document.querySelector(sel).disabled, '[data-testid=practice-check]'), true, 'B：让 AI 看看不可点');
  const sentenceB = 'Resilient students keep going after failure.';
  await page.type(`${card('resilient')} [data-testid=practice-input]`, sentenceB);
  await shot(page, 'B-1280-no-model.png');
  await clickControl(page, `${card('resilient')} [data-testid=practice-save-direct]`);
  await page.waitFor(`${card('resilient')} [data-testid=practice-saved-tip]`);
  assert.equal(fakeLog.length, requestsBefore, 'B：没配 AI 时一个请求也没发');
  assert.equal(batchLog().length, batchBefore);
  await finishRound(page);
  const bEx = examplesOf(session, 'resilient');
  assert.equal(bEx.length, 1);
  assert.equal(bEx[0].source, '自己写');
  assert.equal(bEx[0].sentence, sentenceB);
  assert.deepEqual(wordStates(session), stateA, 'B：状态和到期日和 A 一样');
  pass('B：没配 AI：不发请求、有提示、输入框能直接存原句；状态和 A 一致');
  page.close(); page = null;
  await stop(session.runDir);

  // ================= C：批量请求报错 → 重试 =================
  resetWords(session);
  batchMode = 'fail-once';
  const batchBeforeC = batchLog().length;
  ({ session, page } = await launch(session, true));
  await runExam(page);
  await page.waitUntil('3 张卡都显示失败', "document.querySelectorAll('[data-testid=practice-scenario][data-state=failed]').length === 3", { timeout: 30_000 });
  assert.equal(await count(page, '[data-testid=practice-retry]'), 3, 'C：每张卡都有重试');
  assert.match(await textOf(page, '[data-testid=practice-failed-text]'), /没拿到/);
  assert.equal(await exists(page, '[data-testid=practice-input]'), true, 'C：失败时输入框仍可用');
  await shot(page, 'C-1280-failed.png');
  await clickControl(page, '[data-testid=practice-retry]');
  await page.waitUntil('重试后 3 张卡恢复', "document.querySelectorAll('[data-testid=practice-scenario][data-state=ready]').length === 3", { timeout: 30_000 });
  assert.equal(batchLog().length - batchBeforeC, 2, 'C：共 2 个批量请求（失败 1 + 重试 1）');
  await shot(page, 'C-1280-recovered.png');
  await finishRound(page);
  assert.deepEqual(wordStates(session), stateA, 'C：状态和到期日和 A 一样');
  pass('C：批量请求报错 → 每张卡显示失败和重试 → 重试后恢复；状态和 A 一致');
} catch (error) {
  failed = error;
  console.error('FAIL', error);
  if (page) await page.screenshot(path.join(out, '99-failure.png')).catch(() => {});
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => {
    console.error('停止隔离窗口失败：', error.message);
    failed ||= error;
    process.exitCode = 1;
  });
  await new Promise(resolve => { fakeServer.closeAllConnections?.(); fakeServer.close(() => resolve()); });
  fs.writeFileSync(path.join(out, 'recall-practice-106-result.json'), JSON.stringify({
    passed: !failed, failure: failed?.message ?? null, screenshots, fakeRequests: fakeLog,
  }, null, 2));
  console.log(failed ? '106 真实窗口回归失败' : `106 真实窗口回归通过，截图在 ${out}`);
}
