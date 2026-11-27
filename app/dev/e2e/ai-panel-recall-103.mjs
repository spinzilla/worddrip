// 103 真实窗口：复习遮罩下 AI 小窗点得开。
// 在 app 目录：node dev/e2e/ai-panel-recall-103.mjs
// 流程：1280 宽（侧栏，先收起）→ 首考作答中 AI 按钮仍灰（091 作答锁）→ 作答到结果页 →
//   「我的例句」→「自己写一句」→ 写一句 →「让 AI 看看」→ 真实鼠标点 AI 按钮：小窗打开、按钮中心命中按钮本身；
//   小窗收起后遮罩还在、Tab 不跑到背景 → 退出复习后页面没有残留 inert → 390 宽同样能点开（截图）。
// 隔离词库、WebView 数据和截图写在 D:\tmp\es-e2e\103-ai-panel-recall-*\out；出题和聊天走页面内假接口 / 本机假模型。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect } from './cdp.mjs';
import { restart, start, stop } from './launch.mjs';
import { sleep } from './proc.mjs';
import { startFakeModel } from '../sse-fake-model.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `103-ai-panel-recall-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9513;
// 两个待首考新词（状态「🌱待考察」）。id 和答案对应，作答时按题目里的 data-word 填。
const SEEDS = [
  { id: 'rv:103-a', word: 'resilient', ord: 1 },
  { id: 'rv:103-b', word: 'candid', ord: 2 },
];
const MEANING = 'able to recover after difficulty';
fs.mkdirSync(out, { recursive: true });

const localDate = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

function seedWords(session) {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'));
  try {
    const today = localDate();
    const issue = `${new Date().getMonth() + 1}.${new Date().getDate()}`;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const { id, word, ord } of SEEDS) {
        const raw = `| ${word} | ${issue} | ${today} | 🌱待考察 | — | |`;
        db.prepare(`
          INSERT INTO review_word
            (id, ord, line, raw, word, word_norm, issue, added_at, status, level, due, note,
             imported_at, updated_at, deleted, source, verification_status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, '🌱待考察', NULL, ?, '', ?, ?, 0, '103 隔离回归', '未查证')
        `).run(id, ord, ord, raw, word, word, issue, today, today, today, today);
        db.prepare(`
          INSERT INTO review_definition (word_id, source_file, source_line, pos, english, chinese)
          VALUES (?, '103-isolated-test.md', ?, 'adj.', ?, '测试释义')
        `).run(id, ord, MEANING);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally { db.close(); }
}

const exists = (page, selector) => page.evaluate(sel => !!document.querySelector(sel), selector);
const textOf = (page, selector) => page.evaluate(sel => document.querySelector(sel)?.innerText ?? '', selector);
const waitGone = (page, selector, what) => page.waitUntil(what, `!document.querySelector(${JSON.stringify(selector)})`, { timeout: 15_000 });
const pass = text => console.log(`PASS ${text}`);
const noAnim = () => page.evaluate(() => { if (document.getElementById('e2e-no-anim')) return; const s = document.createElement('style'); s.id = 'e2e-no-anim'; s.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}'; document.head.appendChild(s); });
const shot = async name => { await noAnim(); await page.screenshot(path.join(out, name)); report.screenshots.push(name); };
const setSize = async (width, height, mobile = false) => {
  await page.setViewport(width, height, { mobile, dpr: mobile ? 2 : 1 });
  await page.waitUntil(`窗口宽度 ${width}`, `window.innerWidth === ${width}`, { timeout: 10_000 });
};

/** 按钮中心点：最上层的元素是不是它自己（或它的子元素）。 */
const hitTest = (page, selector) => page.evaluate(sel => {
  const el = document.querySelector(sel);
  if (!el) return { ok: false, reason: '找不到元素' };
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const top = document.elementsFromPoint(x, y)[0] ?? null;
  return { ok: !!top && !!top.closest(sel), top: top ? `${top.tagName}${top.dataset?.testid ? `[${top.dataset.testid}]` : ''}` : null, x, y };
}, selector);

/** 用真实鼠标点（CDP），先确认中心点命中的是按钮本身。 */
async function realClick(selector, what) {
  const hit = await hitTest(page, selector);
  assert.ok(hit.ok, `${what}：中心点 (${hit.x}, ${hit.y}) 被 ${hit.top} 挡住，点不到`);
  await page.click(selector);
  pass(`${what}：中心点命中按钮本身，真实鼠标点击`);
}

/** Tab 键（CDP 键盘事件）。 */
const tab = async () => {
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
};

const activeInfo = page => page.evaluate(() => {
  const a = document.activeElement;
  return {
    inRecall: !!a?.closest('[data-testid=recall]'),
    inAi: !!a?.closest('[data-keep-live]') || !!a?.closest('[data-testid=ai-panel]'),
    inert: !!a?.closest('[inert]'),
    tag: a ? `${a.tagName}${a.dataset?.testid ? `[${a.dataset.testid}]` : ''}` : null,
  };
});

/** 回车键（CDP 键盘事件），按在当前焦点上。 */
const enter = async () => {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
};

/** 页面内假出题接口，聊天请求走本机假模型（与 091 相同）。 */
async function prep(page, fakePort) {
  await page.evaluate((portNumber) => {
    localStorage.setItem('linguaclip_ai_config', JSON.stringify({ apiKey: '103-local-test-key', model: 'fake-stream', baseUrl: `http://127.0.0.1:${portNumber}/v1` }));
    window.__ES_E2E_FILL_ONLY__ = true;
    window.__ES_E2E_HTTP_FETCH__ = async (url, init) => {
      const prompt = init?.body ? JSON.parse(init.body).messages?.[0]?.content ?? '' : '';
      const marker = 'Items:\n';
      const at = typeof prompt === 'string' ? prompt.lastIndexOf(marker) : -1;
      if (at >= 0) {
        const items = JSON.parse(prompt.slice(at + marker.length));
        const content = JSON.stringify({ questions: items.map(({ id, target }) => ({
          id, meaning: 'able to recover after difficulty', sentence: `The team found the approach [[${target}]] enough to continue the study.`,
        })) });
        return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return fetch(url, init);
    };
  }, fakePort);
}

const report = { screenshots: [] };
const overflowingTest = () => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
let fake;
let session;
let page;
let failed;

try {
  fake = await startFakeModel({ thinkDelayMs: 150, textDelayMs: 300 });
  // 先起一次建库，关掉后塞两个待首考新词，再起。
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  page.close(); page = null;
  await stop(session.runDir);
  seedWords(session);
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  await prep(page, fake.port);
  await page.evaluate(() => { localStorage.removeItem('english-studio.ai-tasks.v1'); localStorage.removeItem('english-studio.ai-panel.collapsed'); });
  await setSize(1280, 800);

  await page.clickText(['词库', 'Vocabulary'], { selector: 'header nav button', exact: false });
  await page.waitFor('[data-testid=first-test-panel]');
  await page.waitUntil('待首考数是 2', "document.querySelector('[data-testid=seed-count]')?.innerText.includes('2')", { timeout: 30_000 });
  // 先收起侧栏：点按钮要点的是右边的窄条按钮（dock 形态）
  await page.waitFor('[data-testid=ai-panel][data-mode=dock]');
  await page.click('[data-testid=ai-collapse]');
  await page.waitFor('[data-testid=ai-toggle][data-mode=dock]');

  // ---------- 1) 作答中：091 的作答锁 ----------
  await page.click('[data-testid=first-test-start]');
  await page.waitFor('[data-testid=first-test-preview]', { timeout: 30_000 });
  await page.click('[data-testid=first-preview-skip]');
  await page.waitFor('[data-testid=recall-question]', { timeout: 90_000 });
  await page.waitUntil('出题准备结束', "!document.querySelector('[data-testid=recall-preparing]')", { timeout: 90_000 });
  await page.waitFor('[data-testid=ai-toggle][data-locked="1"]');
  assert.equal(await page.evaluate(() => document.querySelector('[data-testid=ai-toggle]').getAttribute('aria-disabled')), 'true', '作答中 AI 按钮仍灰');
  const tasksBefore = await page.evaluate(() => document.querySelectorAll('[data-testid=ai-task]').length);
  await page.click('[data-testid=ai-toggle]');
  await page.waitFor('[data-testid=ai-lock-tip]');
  assert.match(await textOf(page, '[data-testid=ai-lock-tip]'), /作答中不能用 AI|No AI while you are answering/, '点灰按钮有提示');
  assert.equal(await exists(page, '[data-testid=ai-panel]'), false, '作答中点了不开小窗');
  const refused = await page.evaluate(async () => {
    const { aiTasks } = await import('/utils/aiTasks/index.ts');
    return aiTasks.create({ title: 'x', source: { kind: 'e2e' }, prompt: 'x', mode: 'direct' });
  });
  assert.equal(refused.ok, false, '作答中直接问被作答锁拒绝');
  assert.equal(await page.evaluate(() => document.querySelectorAll('[data-testid=ai-task]').length), tasksBefore, '作答中没有新建任务');
  pass('作答中：AI 按钮灰、点了只出提示、不能新建任务');

  // ---------- 2) 作答到结果页 ----------
  const answers = Object.fromEntries(SEEDS.map(({ id, word }) => [id, word]));
  for (let i = 0; i < 30; i += 1) {
    const state = await page.evaluate(() => {
      const submit = document.querySelector('[data-testid=recall-submit]');
      const next = document.querySelector('[data-testid=recall-next]');
      return {
        summary: !!document.querySelector('[data-testid=recall-summary]'),
        submit: !!submit && !submit.disabled,
        next: !!next && !next.disabled,
        questions: [...document.querySelectorAll('[data-testid=recall-question]')].map(q => ({
          word: q.dataset.word,
          editable: !!q.querySelector('[data-testid=recall-input]:not([readonly])'),
        })),
      };
    });
    if (state.summary) break;
    if (state.submit) {
      for (const q of state.questions) {
        if (q.editable) await page.type(`[data-testid=recall-question][data-word="${q.word}"] [data-testid=recall-input]`, answers[q.word]);
      }
      await page.click('[data-testid=recall-submit]');
      await sleep(300);
    } else if (state.next) {
      await page.click('[data-testid=recall-next]');
      await sleep(300);
    } else {
      await sleep(300);
    }
  }
  await page.waitFor('[data-testid=recall-summary]', { timeout: 60_000 });
  await page.waitFor('[data-testid=ai-toggle][data-locked="0"]', { timeout: 15_000 });
  pass('作答到结果页，AI 按钮恢复可用');

  // ---------- 3) 结果页：「我的例句」→「自己写一句」→「让 AI 看看」 ----------
  await page.click(`[data-testid=recall-example-entry][data-word="${SEEDS[0].id}"] summary`);
  await page.click(`[data-testid=recall-example-entry][data-word="${SEEDS[0].id}"] [data-testid=example-own-open]`);
  await page.type(`[data-testid=recall-example-entry][data-word="${SEEDS[0].id}"] [data-testid=own-input]`, `The ${SEEDS[0].word} team kept working after the setback.`);
  await page.click(`[data-testid=recall-example-entry][data-word="${SEEDS[0].id}"] [data-testid=own-check]`);
  pass('结果页：自己写一句，点了「让 AI 看看」');

  // 此时小窗收着；按钮要能真实点开
  await page.waitFor('[data-testid=ai-toggle][data-mode=dock]');
  await realClick('[data-testid=ai-toggle]', '结果页点右侧 AI 按钮');
  await page.waitFor('[data-testid=ai-panel][data-mode=dock]', { timeout: 10_000 });
  await page.waitFor('[data-testid=ai-task]', { timeout: 30_000 });
  const taskText = await textOf(page, '[data-testid=ai-task]');
  assert.ok(taskText.includes(SEEDS[0].word), `小窗里能看到这次检查的任务（含词 ${SEEDS[0].word}）：${taskText.slice(0, 120)}`);
  const panelHit = await hitTest(page, '[data-testid=ai-panel]');
  assert.ok(panelHit.ok, `小窗打开后，小窗中心点不被遮罩盖住（最上层：${panelHit.top}）`);
  pass('小窗打开，能看到这次检查的任务');
  await shot('01-1280-result-ai-open.png');

  // 收起小窗：复习遮罩还在，Tab 不跑到背景
  await page.click('[data-testid=ai-collapse]');
  await page.waitFor('[data-testid=ai-toggle][data-mode=dock]');
  assert.ok(await exists(page, '[data-testid=recall]'), '关小窗后复习遮罩还在');
  assert.ok(await exists(page, '[data-testid=recall-summary]'), '关小窗后仍在结果页');
  // 焦点应当马上回到遮罩（不等 Tab）：小窗收起后 activeElement 就是遮罩本身。
  await page.waitUntil('关小窗后焦点回到遮罩', "document.activeElement?.dataset?.testid === 'recall'", { timeout: 5_000 });
  pass('小窗收起后焦点马上回到复习遮罩');
  for (let i = 0; i < 8; i += 1) {
    await tab();
    const info = await activeInfo(page);
    assert.equal(info.inert, false, `Tab 第 ${i + 1} 次：焦点落在 inert 节点上 (${info.tag})`);
    assert.ok(info.inRecall || info.inAi, `Tab 第 ${i + 1} 次：焦点跑到了遮罩和小窗之外 (${info.tag})`);
  }
  pass('小窗关掉后遮罩还在，Tab 焦点留在遮罩 / 小窗里');

  // 键盘打开：AI 按钮拿到焦点后按 Enter，小窗打开时焦点要在小窗里，不能被拉回遮罩；收起后焦点回到遮罩。
  await page.evaluate(() => document.querySelector('[data-testid=ai-toggle]').focus());
  await page.waitUntil('AI 按钮拿到键盘焦点', "document.activeElement?.dataset?.testid === 'ai-toggle'", { timeout: 5_000 });
  await enter();
  await page.waitFor('[data-testid=ai-panel][data-mode=dock]', { timeout: 10_000 });
  await page.waitUntil('键盘打开后焦点在小窗里', "!!document.activeElement?.closest('[data-testid=ai-panel]')", { timeout: 5_000 });
  assert.equal((await activeInfo(page)).inRecall, false, '键盘打开小窗后焦点不能在复习遮罩上');
  pass('键盘（AI 按钮按 Enter）打开小窗后，焦点在小窗里，不在遮罩上');
  await page.click('[data-testid=ai-collapse]');
  await page.waitFor('[data-testid=ai-toggle][data-mode=dock]');
  await page.waitUntil('关掉小窗后焦点回到遮罩', "document.activeElement?.dataset?.testid === 'recall'", { timeout: 5_000 });
  pass('键盘打开的小窗关掉后，焦点回到遮罩');
  await shot('02-1280-result-after-close.png');

  // ---------- 4) 390 宽：同一个结果页，手机抽屉也能点开 ----------
  await setSize(390, 844, true);
  await page.waitFor('[data-testid=ai-toggle][data-mode=mobile]');
  assert.equal(await overflowingTest(), false, '390 宽结果页：页面不横向溢出');
  await realClick('[data-testid=ai-toggle]', '390 宽点 AI 悬浮按钮');
  await page.waitFor('[data-testid=ai-panel][data-mode=mobile]', { timeout: 10_000 });
  await page.waitFor('[data-testid=ai-task]', { timeout: 30_000 });
  assert.ok((await textOf(page, '[data-testid=ai-task]')).includes(SEEDS[0].word), '390 宽小窗里能看到这次检查的任务');
  assert.equal(await hitTest(page, '[data-testid=ai-close]').then(h => h.ok), true, '390 宽抽屉的关闭按钮可点');
  await shot('03-390-result-ai-open.png');
  await page.click('[data-testid=ai-close]');
  await waitGone(page, '[data-testid=ai-panel]', '390 宽关掉抽屉');
  assert.ok(await exists(page, '[data-testid=recall-summary]'), '390 宽关抽屉后仍在结果页');
  pass('390 宽：结果页 AI 按钮能点开抽屉，能看到任务，关掉后回到结果页');

  // ---------- 5) 退出复习：inert 全部恢复 ----------
  await page.click('[data-testid=recall-finish]');
  await waitGone(page, '[data-testid=recall]', '退出复习');
  const leftover = await page.evaluate(() => [...document.querySelectorAll('[inert]')].map(e => `${e.tagName}${e.id ? '#' + e.id : ''}`));
  assert.deepEqual(leftover, [], `退出复习后页面还有残留 inert 节点：${leftover.join(', ')}`);
  pass('退出复习后没有残留 inert 节点');

  assert.deepEqual(page.errors.filter(e => /ai\/|aiTasks|AiPanel|recall/i.test(e)), [], '页面没有和小窗、复习相关的未捕获错误');
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ passed: true, ...report }, null, 2));
  console.log(`103 真实窗口测试通过，截图在 ${out}`);
} catch (error) {
  failed = error;
  console.error('FAIL', error);
  if (page) await page.screenshot(path.join(out, '99-failure.png')).catch(() => {});
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => { console.error('停止隔离窗口失败：', error.message); process.exitCode = 1; });
  await fake?.close();
  if (failed) fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ passed: false, failure: failed.message, ...report }, null, 2));
}


