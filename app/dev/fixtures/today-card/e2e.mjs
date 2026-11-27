// 101 词库页「今天」卡片 真实窗口验收。只用 D:\tmp\es-e2e 下的隔离目录，不碰用户数据。
// 运行（在 app 目录）：node dev/fixtures/today-card/e2e.mjs
// 夹具：选了词表（四级）、2 个今天到期的词、学习日记里有前 3 天的记录、review_log 里有 5 天前的一条（和前 3 天之间隔了一天，不连着）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { start, stop } from '../../e2e/launch.mjs';
import { connect } from '../../e2e/cdp.mjs';
import { portInUse } from '../../e2e/proc.mjs';

assert.equal(await portInUse(3000), false, '开跑前 3000 端口必须空闲');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `101-today-${stamp}-${process.pid}`);
const port = 9501;
const key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ago = n => { const d = new Date(); d.setDate(d.getDate() - n); return key(d); };
const TODAY = ago(0);
const WORDS = [['rv:101-a', 'resilient'], ['rv:101-b', 'meticulous']];
let session;
let page;
const checks = [];
const shots = [];
const ok = name => { checks.push(name); console.log('PASS', name); };
const shot = async name => { const file = path.join(session.out, name); await page.screenshot(file, { full: false }); shots.push(file); };

function seed() {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'));
  const issue = `${new Date().getMonth() + 1}.${new Date().getDate()}`;
  try {
    const insert = db.prepare(`INSERT INTO review_word
      (id, ord, line, raw, word, word_norm, issue, added_at, status, level, due, note, imported_at, updated_at, deleted, source, verification_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'L2', 2, ?, '', ?, ?, 0, '101 隔离测试', '未查证')`);
    WORDS.forEach(([id, word], i) => {
      insert.run(id, i + 1, i + 5, `| ${word} | ${issue} |`, word, word, issue, TODAY, TODAY, TODAY, TODAY);
      db.prepare(`INSERT INTO review_definition (word_id, source_file, source_line, pos, english, chinese) VALUES (?, '101.md', 1, 'adj.', 'a test definition', '测试释义')`).run(id);
    });
    db.prepare(`INSERT INTO review_log (word_id, review_date, kind, correct, before_status, after_status, before_due, after_due, created_at)
      VALUES ('rv:101-a', ?, 'recall', 1, 'L1', 'L2', '', '', 'x')`).run(ago(5));
  } finally { db.close(); }
}

const setFakeModel = () => page.evaluate(() => {
  localStorage.setItem('linguaclip_ai_config', JSON.stringify({ apiKey: '101-local-test-key', model: '101-fake-model', baseUrl: 'https://fake.invalid/v1' }));
  window.__ES_E2E_FILL_ONLY__ = true;
  window.__ES_E2E_HTTP_FETCH__ = async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[0].content;
    const marker = 'Items:\n';
    const items = JSON.parse(prompt.slice(prompt.lastIndexOf(marker) + marker.length));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      questions: items.map(({ id, target }) => ({ id, meaning: 'a test definition', sentence: `After repeated setbacks, the team proved [[${target}]] enough to continue.` })),
    }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
});
const openVocab = async (english = false) => {
  const label = english ? 'Vocabulary' : '词库';
  await page.evaluate(`(() => { const b = [...document.querySelectorAll('header nav button')].find(e => (e.textContent || '').trim().startsWith(${JSON.stringify(label)})); if (!b) throw new Error('找不到词库导航'); b.click(); })()`);
  await page.waitFor('[data-testid=today-card]');
};
const snapshot = () => page.evaluate(() => {
  const card = document.querySelector('[data-testid=today-card]');
  const r = card.getBoundingClientRect();
  const grid = document.querySelector('[data-testid=today-grid]').getBoundingClientRect();
  const main = document.querySelector('main');
  const first = (document.querySelector('main section') || {}).getAttribute?.('data-testid');
  return {
    text: card.innerText, top: r.top, left: r.left, right: r.right, view: innerWidth, firstSection: first,
    cardScroll: card.scrollWidth - card.clientWidth, mainScroll: main ? main.scrollWidth - main.clientWidth : 0, docScroll: document.documentElement.scrollWidth - innerWidth,
    gridLeft: grid.left, gridRight: grid.right,
    streak: Number(document.querySelector('[data-testid=today-streak]').dataset.days),
    tasks: [...document.querySelectorAll('[data-testid^=today-task-]')].map(e => [e.dataset.testid.replace('today-task-', ''), e.dataset.done]),
    cells: document.querySelectorAll('[data-testid=today-grid] button').length,
    todayCells: document.querySelectorAll('[data-testid=today-grid] button[data-today="1"]').length,
  };
});
const cell = date => page.evaluate(d => { const e = document.querySelector(`[data-testid=today-grid] button[data-date="${d}"]`); return e ? { level: Number(e.dataset.level), title: e.title, today: e.dataset.today } : null; }, date);

try {
  fs.mkdirSync(runDir, { recursive: true });
  // 先让应用建库，再写夹具，再启动。
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady('button');
  page.close(); page = null;
  await stop(session.runDir);
  seed();

  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady('button');
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.evaluate(({ days }) => {
    localStorage.setItem('linguaclip_lang', 'zh');
    localStorage.setItem('worddrip_onboarding', 'done');
    const log = {};
    for (const d of days) log[d] = { words: 2, review: 6, listen: 3, write: 0 };
    localStorage.setItem('es_study_log_v1', JSON.stringify(log));
  }, { days: [ago(1), ago(2), ago(3)] });
  await setFakeModel();
  await page.reload();
  await page.waitReady('button');
  await setFakeModel();
  await openVocab();
  // 学习计划存在数据库里（本机缓存会被它覆盖），所以走设置页选四级：夹具「选了词表」。
  await page.click('[data-testid=daily-choose]');
  await page.click('[data-testid=daily-pack-cet4]');
  await new Promise(r => setTimeout(r, 600));
  await openVocab();
  await page.waitUntil('今日新词读出来', "!!document.querySelector('[data-testid=daily-remaining]')", { timeout: 30_000 });
  await page.waitUntil('到期数读出来', "!/…/.test(document.querySelector('[data-testid=today-task-review]')?.innerText || '…')", { timeout: 30_000 });

  // 1. 电脑 1280：最上面、已连续 3 天、四行任务
  let s = await snapshot();
  assert.equal(s.firstSection, 'today-card', '今天卡片是词库页第一张卡');
  assert.equal(s.streak, 3);
  assert.match(s.text, /已连续 3 天/);
  assert.match(s.text, /今天学一点就能接上/);
  assert.deepEqual(s.tasks.map(t => t[0]), ['words', 'review', 'listen', 'write']);
  assert.equal(s.cells, 84);
  assert.equal(s.todayCells, 1);
  assert.match(s.text, /到期 2 个（词库 2 \+ 听力 0）/);
  assert.equal(s.tasks.find(t => t[0] === 'review')[1], '0');
  assert.ok(s.docScroll <= 0 && s.cardScroll <= 0);
  const five = await cell(ago(5));
  assert.ok(five.level >= 1, 'review_log 里 5 天前的记录点亮了格子');
  assert.match(five.title, /复习 1 题/);
  assert.equal((await cell(ago(1))).level, 2, '前一天 11 次 = 中');
  assert.equal((await cell(ago(4))).level, 0);
  await page.click(`[data-testid=today-grid] button[data-date="${ago(2)}"]`);
  assert.match(await page.text('[data-testid=today-grid-tip]'), /复习 6 题、精听 3 句、新词 2 个/);
  await shot('01-desktop-1280-before.png');
  ok('1280：今天卡片在最上面，已连续 3 天、四行任务、格子数据正确（含 review_log 来源）');

  // 2. 点复习 → 答 2 题 → 回来复习行打勾、连续 4 天、今天的格子变色
  await page.click('[data-testid=today-go-review]');
  await page.waitFor('[data-testid=recall-question]', { timeout: 90_000 });
  await page.waitUntil('待做题准备结束', "!document.querySelector('[data-testid=recall-preparing]')", { timeout: 90_000 });
  for (const [id, word] of WORDS) await page.type(`[data-word="${id}"] [data-testid=recall-input]`, word);
  await page.click('[data-testid=recall-submit]');
  await page.waitFor('[data-testid=recall-result]', { timeout: 30_000 });
  await page.click('[data-testid=recall-next]');
  await page.waitFor('[data-testid=recall-summary]', { timeout: 30_000 });
  await page.click('[data-testid=recall-finish]');
  await page.waitUntil('复习弹层退出', "!document.querySelector('[data-testid=recall]')", { timeout: 15_000 });
  await page.waitUntil('复习行打勾', "document.querySelector('[data-testid=today-task-review]')?.dataset.done === '1'", { timeout: 15_000 });
  s = await snapshot();
  assert.equal(s.streak, 4, '今天学了：3 → 4');
  assert.doesNotMatch(s.text, /今天学一点就能接上/);
  assert.match(s.text, /今天没有到期的词/);
  const todayCell = await cell(TODAY);
  assert.ok(todayCell.level >= 1 && todayCell.today === '1');
  assert.match(todayCell.title, /复习 2 题/);
  const log = await page.evaluate(() => JSON.parse(localStorage.getItem('es_study_log_v1'))[new Date().toLocaleDateString('sv')]);
  assert.equal(log.review, 2, '学习日记记了 2 题');
  await shot('02-desktop-1280-after-review.png');
  ok('答完 2 题：复习行打勾、连续 4 天、今天的格子变色、学习日记 review = 2');

  // 3. 今日新词：按钮展开并滚到卡片；处理完打勾
  await page.click('[data-testid=today-go-words]');
  await page.waitFor('[data-testid=daily-deck]');
  ok('点「去处理」展开今日新词卡');
  const remaining = Number((await page.text('[data-testid=daily-remaining]')).match(/\d+/)[0]);
  for (let i = 0; i < remaining; i++) {
    const before = await page.evaluate(() => document.querySelector('[data-testid=daily-flashcard]')?.getAttribute('data-word'));
    await page.click('[data-testid=daily-known]');
    await page.waitUntil('换到下一个词', `(() => { const e = document.querySelector('[data-testid=daily-flashcard]'); return !e || e.getAttribute('data-word') !== ${JSON.stringify(before)}; })()`, { timeout: 8000 });
    await new Promise(r => setTimeout(r, 450));
  }
  await page.waitUntil('今日新词行打勾', "document.querySelector('[data-testid=today-task-words]')?.dataset.done === '1'", { timeout: 10_000 });
  const w = await page.evaluate(() => JSON.parse(localStorage.getItem('es_study_log_v1'))[new Date().toLocaleDateString('sv')].words);
  assert.equal(w, remaining, '每处理一个词记一笔');
  ok(`处理完 ${remaining} 个新词：新词行打勾，学习日记 words = ${remaining}`);

  // 4. 精听行：本机没有视频可练，用学习日记模拟「今天练过一句」，只验证打勾与全部完成提示（记账点见结束报告）
  await page.evaluate(() => {
    const k = 'es_study_log_v1'; const d = new Date().toLocaleDateString('sv');
    const l = JSON.parse(localStorage.getItem(k)); l[d].listen = 1; l[d].write = 1; localStorage.setItem(k, JSON.stringify(l));
  });
  await page.reload();
  await page.waitReady('button');
  await openVocab();
  await page.waitUntil('精听、写作打勾', "document.querySelector('[data-testid=today-task-listen]')?.dataset.done === '1' && document.querySelector('[data-testid=today-task-write]')?.dataset.done === '1'", { timeout: 20_000 });
  await page.waitFor('[data-testid=today-all-done]');
  await shot('03-desktop-1280-all-done.png');
  ok('精听、写作行打勾；全部完成时出现「今天的都做完了」');

  // 5. 英文界面
  await page.evaluate(() => localStorage.setItem('linguaclip_lang', 'en'));
  await page.reload();
  await page.waitReady('button');
  await openVocab(true);
  s = await snapshot();
  assert.match(s.text, /Today/);
  assert.match(s.text, /Streak: 4 days/);
  await shot('04-english-1280.png');
  await page.setViewport(390, 844);
  s = await snapshot();
  assert.ok(s.docScroll <= 0 && s.cardScroll <= 0 && s.right <= 390 && s.gridRight <= 390);
  await shot('05-english-390.png');
  ok('英文界面：文字不溢出，连续天数单复数正确（4 days）');
  await page.evaluate(() => localStorage.setItem('linguaclip_lang', 'zh'));

  // 6. 手机布局（用 Android 的 UA 重载，IS_MOBILE 才会为真）：只有新词和复习两行，格子不溢出
  await page.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36' });
  await page.reload();
  await page.waitReady('button');
  await page.waitFor('[data-testid=today-card]', { timeout: 30_000 });
  s = await snapshot();
  assert.deepEqual(s.tasks.map(t => t[0]), ['words', 'review'], '手机只有两行');
  assert.equal(s.cells, 84);
  assert.ok(s.docScroll <= 0 && s.mainScroll <= 0 && s.cardScroll <= 0, `不横向滚动 ${JSON.stringify(s)}`);
  assert.ok(s.left >= 0 && s.right <= 390 && s.gridLeft >= 0 && s.gridRight <= 390);
  assert.equal(s.firstSection, 'today-card');
  await shot('06-phone-390.png');
  ok('390 宽手机布局：两行任务，12 周格子不溢出、不横向滚动');
  await page.send('Emulation.setUserAgentOverride', { userAgent: '' });
} catch (error) {
  console.error('FAIL', error);
  try { await shot('fail.png'); console.error('页面文字：', (await page.text('main')).slice(0, 600)); } catch { /* 截不了就算了 */ }
  process.exitCode = 1;
} finally {
  try { page?.close(); } catch { /* 已关 */ }
  if (session) await stop(session.runDir).catch(() => {});
  console.log(JSON.stringify({ runDir, checks, shots }, null, 2));
}
