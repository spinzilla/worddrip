// 120 真实窗口：手机 390 宽下，右下角圆形浮钮不压住底部那一栏的字和按钮；手机上底栏不出现键盘提示。
// 查：每日新词卡片、首考前预习、新词首考（含底栏换成两行、判分后的状态）、到期复习、C 部分练习区、识别完成提示条、
// 设置里「导入整个词库」的确认弹层（要盖在浮钮之上）；
// 再查一次「390 宽但不是安卓 UA」的首考底栏，最后在 1280 宽确认电脑版键盘提示还在。
// 在 app 目录：node dev/e2e/fab-clear-120.mjs
// 隔离词库、WebView 数据和截图写在 D:\tmp\es-e2e\120-fab-*\out；模型请求由页面内假接口替代，不联网。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect } from './cdp.mjs';
import { chooseFile } from './dialog.mjs';
import { start, stop, E2E_ROOT } from './launch.mjs';
import { sleep } from './proc.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join(E2E_ROOT, `120-fab-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9520;
const library = path.join(out, 'import-120.wdlib'); // 导入确认弹层用的词库文件：预置库的完整副本
const UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const TAG = '期末语料收集';

const localDate = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

function seed(session) {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'));
  try {
    const today = localDate();
    const issue = `${new Date().getMonth() + 1}.${new Date().getDate()}`;
    const insert = db.prepare(`INSERT INTO review_word
      (id, ord, line, raw, word, word_norm, issue, added_at, status, level, due, note,
       imported_at, updated_at, deleted, source, verification_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 0, '120 隔离回归', '未查证')`);
    const def = db.prepare(`INSERT INTO review_definition (word_id, source_file, source_line, pos, english, chinese)
      VALUES (?, '120-isolated-test.md', 1, 'adj.', 'able to recover after difficulty', '经受打击后能够恢复的')`);
    const item = db.prepare(`INSERT INTO note_item (id, kind, word_key, word, gloss_zh, gloss_en, example, tags, source_label, batch_id, created_at, updated_at, deleted)
      VALUES (?, 'word', ?, ?, ?, '', '', ?, '12.3.pdf 第 2 页', 'seed-120', ?, ?, 0)`);
    db.exec('BEGIN IMMEDIATE');
    for (let i = 1; i <= 6; i++) {
      const fresh = i <= 3;
      const word = `${fresh ? 'newword' : 'dueword'}${i}`;
      const id = `rv:120-${i}`;
      insert.run(id, i, i, `| ${word} | adj. |`, word, word, issue, today, fresh ? '🌱待考察' : 'L1', fresh ? null : 1, fresh ? '' : today, today, today);
      def.run(id);
    }
    [['compact', '小巧的'], ['versatile', '多功能的']].forEach(([word, zh], i) =>
      item.run(`note:120-${i}`, word, word, zh, JSON.stringify([TAG]), today, today));
    db.exec('COMMIT');
    db.exec(`VACUUM INTO '${library.replaceAll("'", "''")}'`);
  } finally { db.close(); }
}

/** 假模型：出题、C 部分归类 / 出题 / 批改、手写识别（慢一点再回空结果，好让提示条在别的页面弹出）。 */
function fakeModel() {
  window.__ES_E2E_FILL_ONLY__ = true;
  window.__ES_E2E_HTTP_FETCH__ = async (_url, init) => {
    const content = JSON.parse(init.body).messages[0].content;
    let reply = {};
    if (typeof content !== 'string') {
      await new Promise(resolve => setTimeout(resolve, 2500));
      reply = { items: [] };
    } else if (content.includes('最适合用在说明书的哪个段落')) {
      const items = JSON.parse(content.slice(content.lastIndexOf('Items:\n') + 7));
      reply = { items: items.map(i => ({ id: i.id, section: '尺寸外观' })) };
    } else if (content.includes('出一道英语考试练习题')) {
      reply = { device: 'a foldable camera drone', note: 'wt. 240g; foldable → easy transpt.', section: '尺寸外观' };
    } else if (content.includes('请严格、简短地批改')) {
      reply = { grammar: { ok: true, comment: '' }, coverage: { ok: true, missing: '' }, overreach: { found: false, added: '' }, used: ['c1'], suggest: ['c2'], model: 'Weighing 240 g, the drone is foldable, which makes it easy to transport.' };
    } else if (content.includes('Items:\n')) {
      const items = JSON.parse(content.slice(content.lastIndexOf('Items:\n') + 7));
      reply = { questions: items.map(({ id, target }) => ({ id, meaning: 'able to recover after difficulty', sentence: `The team found the approach [[${target}]] enough to continue.` })) };
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}

// 页面里算：可见浮钮的矩形 vs 指定「底栏」里每个文字行和按钮的矩形。
const MEASURE = selector => {
  const shown = el => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
  };
  const fabs = [...document.querySelectorAll('[data-fab]')].flatMap(el => {
    const buttons = [...el.querySelectorAll('button')];
    return buttons.length ? buttons : [el];
  // 全屏答题弹层盖住了词库页的「＋」（层级更低，用户看不见），不算可见浮钮；AI 按钮层级更高，照查。
  }).filter(el => shown(el) && !(document.querySelector('.vocab-flash-overlay') && el.closest('[data-testid=vocab-fab]')));
  const bar = document.querySelector(selector);
  if (!bar) return { error: `找不到 ${selector}` };
  const parts = [];
  const walker = document.createTreeWalker(bar, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim() || !shown(node.parentElement)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) parts.push({ what: node.textContent.trim().slice(0, 20), r });
  }
  for (const b of bar.querySelectorAll('button, input, textarea')) if (shown(b)) parts.push({ what: `<${b.tagName.toLowerCase()}> ${(b.innerText || '').trim().slice(0, 16)}`, r: b.getBoundingClientRect() });
  const onScreen = parts.filter(p => p.r.bottom > 0 && p.r.top < innerHeight);
  const hits = [];
  for (const fab of fabs) {
    const f = fab.getBoundingClientRect();
    for (const { what, r } of onScreen) {
      const w = Math.min(r.right, f.right) - Math.max(r.left, f.left);
      const h = Math.min(r.bottom, f.bottom) - Math.max(r.top, f.top);
      if (w > 0.5 && h > 0.5) hits.push({ what, w: Math.round(w), h: Math.round(h) });
    }
  }
  // 浮钮「还能点」：中心点最上层就是它自己。
  const blocked = fabs.filter(fab => {
    const r = fab.getBoundingClientRect();
    return !fab.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }).length;
  const box = r => [r.left, r.top, r.right, r.bottom].map(Math.round);
  return {
    fabs: fabs.map(f => box(f.getBoundingClientRect())),
    bar: box(bar.getBoundingClientRect()),
    parts: onScreen.length,
    hits,
    blocked,
    outside: onScreen.filter(p => p.r.left < -0.5 || p.r.right > innerWidth + 0.5).map(p => p.what),
    text: bar.innerText,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
};

fs.mkdirSync(out, { recursive: true });
let session;
let page;
let failure;
const results = [];
const failures = [];
const shot = name => page.screenshot(path.join(out, name), { full: false });

/** 在每个浮钮中心真点一下鼠标，确认它有反应，再收起来：AI 圆钮打开抽屉（答题中是锁定态，弹提示）；「＋」展开菜单。 */
async function clickFabs(name, boxes) {
  const done = [];
  for (const [left, top, right, bottom] of boxes) {
    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    const info = await page.evaluate((px, py) => {
      const b = document.elementFromPoint(px, py)?.closest('button');
      return { id: b?.dataset.testid ?? '', locked: b?.dataset.locked === '1' };
    }, x, y);
    const expected = info.id === 'ai-toggle' ? (info.locked ? 'ai-lock-tip' : 'ai-panel') : info.id === 'vocab-fab-toggle' ? 'vocab-add' : '';
    if (!expected) { failures.push(`${name}：浮钮中心点到的不是浮钮 ${JSON.stringify(info)}`); continue; }
    await page.mouseClick(x, y);
    try {
      await page.waitFor(`[data-testid=${expected}]`, { timeout: 5000 });
    } catch {
      failures.push(`${name}：点 ${info.id} 后没有出现 ${expected}`);
      continue;
    }
    done.push(`${info.id} → ${expected}`);
    await sleep(600); // 抽屉 / 菜单有进场动画，停稳了再点收起
    if (expected === 'ai-panel') await page.click('[data-testid=ai-close]');
    if (expected === 'vocab-add') await page.click('[data-testid=vocab-fab-toggle]');
    const gone = expected === 'vocab-add' ? 'vocab-add' : expected;
    await page.waitUntil(`${gone} 收起`, `!document.querySelector('[data-testid=${gone}]')`, { timeout: 8000 });
  }
  console.log(`[${name}] 实际点击浮钮：${done.join('；') || '（本页没有浮钮）'}`);
  return done;
}

/** 先量、截图、记下问题，最后统一判定：一次能看到所有压住的页面。 */
async function check(name, selector, { fabs = true, keyHint = false, scale = 100 } = {}) {
  await page.evaluate(pct => { document.documentElement.style.fontSize = `${pct}%`; }, scale);
  await sleep(600);
  const r = await page.evaluate(MEASURE, selector);
  await shot(`${name}.png`);
  if (!r.error) r.clicked = await clickFabs(name, r.fabs);
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  results.push({ name, ...r });
  if (r.error) { failures.push(`${name}：${r.error}`); return; }
  console.log(`[${name}] 浮钮 ${JSON.stringify(r.fabs)}；底栏 ${JSON.stringify(r.bar)}；文字 / 按钮 ${r.parts} 块；压住 ${r.hits.length}${r.hits.length ? ' ' + JSON.stringify(r.hits) : ''}`);
  if (r.hits.length) failures.push(`${name}：浮钮压住 ${JSON.stringify(r.hits)}`);
  if (!r.parts) failures.push(`${name}：底栏里没量到内容`);
  if (fabs && !r.fabs.length) failures.push(`${name}：没找到浮钮`);
  if (!fabs && r.fabs.length) failures.push(`${name}：浮钮应当隐藏`);
  if (r.blocked) failures.push(`${name}：浮钮被别的东西盖住，点不到`);
  if (r.outside.length || r.overflow > 1) failures.push(`${name}：横向超出屏幕 ${JSON.stringify(r.outside)}`);
  const hasHint = await page.evaluate(sel => /Esc 退出|Tab \/ 回车/.test(document.querySelector(sel).closest('[role=dialog], main')?.innerText ?? ''), selector);
  if (hasHint !== keyHint) failures.push(`${name}：键盘提示${keyHint ? '应当还在' : '不应出现'}`);
}

const openVocab = async mobile => {
  if (mobile) await page.click('header nav button:nth-child(2)'); // 117：第一项是「笔记」，词库是第二项
  else await page.clickText(['词库', 'Vocabulary'], { selector: 'header nav button', exact: false });
  await page.waitFor('[data-testid=vocab-partc]');
};
const enabled = testId => page.waitUntil(`${testId} 可点`, `(() => { const e = document.querySelector('[data-testid=${testId}]'); return !!e && !e.disabled; })()`, { timeout: 30_000 });
const press = async testId => {
  await enabled(testId);
  await page.evaluate(id => document.querySelector(`[data-testid=${id}]`).scrollIntoView({ block: 'center' }), testId);
  await page.click(`[data-testid=${testId}]`);
};
const questionsReady = async () => {
  await page.waitFor('[data-testid=recall-question]', { timeout: 90_000 });
  await page.waitUntil('题目准备完成', "!document.querySelector('[data-testid=recall-preparing]')", { timeout: 90_000 });
};
const exitRecall = async () => {
  await page.click('[data-testid=recall] header button');
  await page.waitUntil('复习窗口退出', "!document.querySelector('[data-testid=recall]')", { timeout: 15_000 });
};
const FOOTER = '[data-testid=recall] .vocab-quiz-footer';

try {
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('note_struct_ingest', { request: { batchId: 'init', date: '2026-12-03', items: [], groups: [] } }));
  page.close(); page = null;
  await stop(session.runDir);
  seed(session);
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${fakeModel})()` });
  await page.send('Network.setUserAgentOverride', { userAgent: UA });
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.evaluate(() => {
    localStorage.setItem('worddrip_daily_plan', JSON.stringify({ packs: ['cet4'], perDay: 10, cardOn: true }));
    localStorage.setItem('linguaclip_ai_config', JSON.stringify({ apiKey: '120-local-test-key', model: '120-fake', baseUrl: 'https://fake.invalid/v1' }));
  });
  await page.reload();
  await page.waitReady('nav button');
  await openVocab(true);

  // 1. 每日新词卡片：滑卡时浮钮暂时藏起来（108），卡片底部那排按钮不被压。
  await press('daily-open');
  await page.waitFor('[data-testid=daily-flashcard]');
  await page.evaluate(() => document.querySelector('[data-testid=daily-card]').scrollIntoView({ block: 'end' }));
  await check('1-daily-card-390', '[data-testid=daily-card]', { fabs: false });
  await page.click('[data-testid=daily-close]');

  // 2. 首考前预习、新词首考
  await press('first-test-start');
  await page.waitFor('[data-testid=first-test-preview]', { timeout: 30_000 });
  await check('2-first-preview-390', '[data-testid=first-test-preview] .vocab-quiz-footer');
  await check('2-first-preview-390-130', '[data-testid=first-test-preview] .vocab-quiz-footer', { scale: 130 });
  await page.click('[data-testid=first-preview-skip]');
  await questionsReady();
  await check('3-first-test-390', FOOTER);
  await page.evaluate(() => document.querySelector('[data-testid=recall-question] [data-testid=recall-forgot]')?.click());
  await page.waitFor('[data-testid=recall-forgot-pending]');
  await check('3-first-test-forgot-390', FOOTER);
  await check('3-first-test-forgot-390-130', FOOTER, { scale: 130 });
  await page.click('[data-testid=recall-submit]');
  await page.waitFor('[data-testid=recall-next]', { timeout: 30_000 });
  await check('3-first-test-graded-390', FOOTER);
  await exitRecall();

  // 3. 到期复习
  await press('due-recall-start');
  await questionsReady();
  await check('4-due-review-390', FOOTER);
  await exitRecall();

  // 4. C 部分：练习区（做完一题、滚到页面最底）
  await press('vocab-partc');
  await press('partc-next');
  await page.waitFor('[data-testid=partc-sentence]');
  await page.type('[data-testid=partc-sentence]', 'The drone is compact, so it is easy to transport.');
  await press('partc-check');
  await page.waitFor('[data-testid=partc-verdict]');
  await page.evaluate(() => { const m = document.querySelector('main'); m.scrollTop = m.scrollHeight; });
  await check('5-partc-practice-390', '[data-testid=partc-practice]');

  // 5. 录笔记识别完成提示条（点「去确认」进录入确认）：开始识别后切到「浏览」等它弹出来。
  await page.click('[data-testid=partc-back]');
  await page.waitFor('[data-testid=vocab-segments]');
  await page.clickText('录笔记', { selector: '[data-testid=vocab-segments] button', exact: false });
  await page.click('[data-testid=inbox-mode-words]');
  await page.waitFor('[data-testid=inbox-file]', { visible: false });
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 600; canvas.height = 800;
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 600, 800); g.fillStyle = '#000'; g.font = '24px serif'; g.fillText('handwritten note', 60, 420);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const input = document.querySelector('[data-testid=inbox-file]');
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], '12.3.png', { type: 'image/png' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await press('inbox-recognize');
  await page.clickText('浏览', { selector: '[data-testid=vocab-segments] button', exact: true });
  await page.waitFor('[data-testid=note-job-toast]', { timeout: 60_000 });
  await check('6-note-job-toast-390', '[data-testid=note-job-toast]');
  await page.click('[data-testid=note-job-toast-close]');

  // 6. 设置 → 同步与搬家 → 导入整个词库：确认弹层盖在浮钮之上（走真实的系统文件框选 .wdlib）。
  await page.clickText(['设置', 'Settings'], { selector: 'header nav button', exact: false });
  await page.clickText('同步与搬家');
  await press('library-pick');
  await chooseFile(session, library);
  await page.waitFor('[data-testid=library-confirm]', { timeout: 30_000 });
  await sleep(600);
  const dialogResult = await page.evaluate(() => {
    const dialog = document.querySelector('[data-testid=library-confirm]');
    const fab = document.querySelector('[data-testid=ai-toggle]');
    if (!fab) return { error: '设置页没有 AI 浮钮' };
    const f = fab.getBoundingClientRect();
    const buttons = ['library-cancel', 'library-confirm-import'].map(id => {
      const button = dialog.querySelector(`[data-testid=${id}]`);
      const r = button.getBoundingClientRect();
      const overlap = Math.min(r.right, f.right) - Math.max(r.left, f.left) > 0.5 && Math.min(r.bottom, f.bottom) - Math.max(r.top, f.top) > 0.5;
      // 按钮中心，以及和浮钮相交那块的中心：最上层都得是按钮自己。
      const points = [[r.left + r.width / 2, r.top + r.height / 2]];
      if (overlap) points.push([(Math.max(r.left, f.left) + Math.min(r.right, f.right)) / 2, (Math.max(r.top, f.top) + Math.min(r.bottom, f.bottom)) / 2]);
      return { id, overlap, onTop: points.every(([x, y]) => button.contains(document.elementFromPoint(x, y))) };
    });
    const top = document.elementFromPoint(f.left + f.width / 2, f.top + f.height / 2);
    return { fab: [f.left, f.top, f.right, f.bottom].map(Math.round), buttons, fabUnder: !fab.contains(top) && dialog.parentElement.contains(top) };
  });
  await shot('7-import-confirm-390.png');
  results.push({ name: '7-import-confirm-390', ...dialogResult });
  console.log(`[7-import-confirm-390] ${JSON.stringify(dialogResult)}`);
  if (dialogResult.error) failures.push(`7-import-confirm-390：${dialogResult.error}`);
  else {
    for (const b of dialogResult.buttons) if (!b.onTop) failures.push(`7-import-confirm-390：${b.id} 被盖住`);
    if (!dialogResult.fabUnder) failures.push('7-import-confirm-390：浮钮不在弹层下面');
  }
  await press('library-cancel');
  await page.waitUntil('导入确认弹层关闭', "!document.querySelector('[data-testid=library-confirm]')");

  // 7. 390 宽但不是安卓 UA（电脑上把窗口拖窄）：底栏留着有用的话，不出键盘提示。
  await page.send('Network.setUserAgentOverride', { userAgent: '' });
  await page.reload();
  await page.waitReady('nav button');
  await openVocab(false);
  await press('first-test-start');
  await page.waitFor('[data-testid=first-test-preview]', { timeout: 30_000 });
  await page.click('[data-testid=first-preview-skip]');
  await questionsReady();
  await check('7-first-test-narrow-390', FOOTER);
  assert.match(results.at(-1).text, /中途退出的这一屏不会保存/);

  // 8. 电脑 1280：键盘提示仍在
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.waitUntil('切到电脑侧栏', "!document.querySelector('[data-fab]')");
  await check('8-first-test-1280', FOOTER, { fabs: false, keyHint: true });
  assert.match(results.at(-1).text, /Esc 退出 · Tab \/ 回车 换到下一题。点「保存」/);

  assert.deepEqual(failures, [], failures.join('\n'));
  assert.deepEqual(page.errors, [], `窗口控制台错误：${page.errors.join('\n')}`);
  console.log(`120 真实窗口检查通过；截图：${out}`);
} catch (error) {
  failure = error;
  console.error('120 真实窗口检查失败：', error.message || error);
  if (failures.length) console.error(failures.join('\n'));
  if (page) await page.screenshot(path.join(out, '99-failure.png'), { full: false }).catch(() => {});
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => { failure ||= error; process.exitCode = 1; console.error('停止隔离窗口失败：', error.message); });
  fs.writeFileSync(path.join(out, 'fab-clear-120-result.json'), JSON.stringify({ passed: !failure, failure: failure?.message ?? null, results }, null, 2));
}
