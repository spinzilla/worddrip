// 108 真实窗口：手机 390 宽下，右下角两个悬浮按钮（「＋」和 AI）不能压住任何可点的东西。
// 四处各查一次：今日新词滑卡、词库长列表滚到底、考察结果页滚到底、闪卡；再在 1280 宽截一张确认电脑布局没变。
// 检查方法：在页面里取两个悬浮按钮的矩形，和屏幕内所有可点元素（按钮、链接、输入框、列表行）的矩形算相交，相交就算压住。
// 在 app 目录：node dev/e2e/mobile-fab-108.mjs
// 隔离词库、WebView 数据和截图写在 D:\tmp\es-e2e\108-fab-*\out；出题请求由页面内假接口替代。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect } from './cdp.mjs';
import { start, stop } from './launch.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `108-fab-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9408;
const UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const localDate = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

function seedWords(session, count) {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'));
  try {
    const today = localDate();
    const issue = `${new Date().getMonth() + 1}.${new Date().getDate()}`;
    const insert = db.prepare(`
      INSERT INTO review_word
        (id, ord, line, raw, word, word_norm, issue, added_at, status, level, due, note,
         imported_at, updated_at, deleted, source, verification_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'L1', 1, ?, '', ?, ?, 0, '108 隔离回归', '未查证')
    `);
    const def = db.prepare(`
      INSERT INTO review_definition (word_id, source_file, source_line, pos, english, chinese)
      VALUES (?, '108-isolated-test.md', 1, 'adj.', 'able to recover after difficulty', '经受打击后能够恢复的')
    `);
    db.exec('BEGIN IMMEDIATE');
    for (let i = 1; i <= count; i++) {
      const word = `fabword${String(i).padStart(2, '0')}`;
      const id = `rv:108-${i}`;
      insert.run(id, i, i, `| ${word} | adj. | able to recover | L1 | ${today} | |`, word, word, issue, today, today, today, today);
      def.run(id);
    }
    db.exec('COMMIT');
  } finally { db.close(); }
}

// 在页面里算：悬浮按钮矩形 vs 屏幕内可点元素矩形。返回 { fabs, hits }。
const OVERLAP = () => {
  const vw = innerWidth; const vh = innerHeight;
  const visible = el => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) return false;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none') return false;
    return !el.closest('[hidden]');
  };
  const fabEls = [...document.querySelectorAll('[data-fab]')].filter(visible);
  const fabs = fabEls.map(el => {
    // 「＋」那一列里展开项不算（菜单关着时只有一个按钮）；取列里每个按钮的矩形
    const btns = [...el.querySelectorAll('button')];
    const list = btns.length ? btns : [el];
    return list.map(b => { const r = b.getBoundingClientRect(); return { id: b.getAttribute('data-testid') || b.getAttribute('aria-label') || b.tagName, l: r.left, t: r.top, r: r.right, b: r.bottom }; });
  }).flat();
  const targets = [...document.querySelectorAll('button, a[href], input, textarea, select, [role=button], [role=tab], summary, .vocab-row, [data-testid=recall-result-row]')]
    .filter(el => visible(el) && !el.closest('[data-fab]') && !el.closest('[data-testid=ai-panel]'));
  const hits = [];
  for (const el of targets) {
    const r = el.getBoundingClientRect();
    for (const f of fabs) {
      const w = Math.min(r.right, f.r) - Math.max(r.left, f.l);
      const h = Math.min(r.bottom, f.b) - Math.max(r.top, f.t);
      if (!(w > 0.5 && h > 0.5)) continue;
      // 目标真的能被用户看到才算：在目标矩形里取 3×3 个点，避开悬浮按钮，至少一个点最上层是目标本身
      // （被不透明弹层盖在下面的元素不算）；悬浮按钮自己也要在交叠处的最上层。
      const fabTop = document.elementFromPoint(Math.max(r.left, f.l) + w / 2, Math.max(r.top, f.t) + h / 2);
      if (!fabTop || !fabTop.closest('[data-fab]')) continue;
      let seen = false;
      for (const fx of [0.1, 0.5, 0.9]) for (const fy of [0.1, 0.5, 0.9]) {
        const x = r.left + r.width * fx; const y = r.top + r.height * fy;
        if (x >= f.l && x <= f.r && y >= f.t && y <= f.b) continue;
        if (x < 0 || y < 0 || x >= vw || y >= vh) continue;
        const top = document.elementFromPoint(x, y);
        if (top && el.contains(top)) seen = true;
      }
      if (!seen) continue;
      hits.push({ fab: f.id, el: `${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : ''} ${(el.innerText || '').trim().slice(0, 16)}`, w: Math.round(w), h: Math.round(h) });
    }
  }
  return { fabs: fabs.length, fabIds: fabs.map(f => f.id), hits };
};

fs.mkdirSync(out, { recursive: true });
let session; let page; let failure;
const results = [];
const shot = name => page.screenshot(path.join(out, name), { full: false });
const scrollBottom = selector => page.evaluate(sel => { const e = document.querySelector(sel); if (e) e.scrollTop = e.scrollHeight; }, selector);

async function check(name, { expectFabs = true, expectNone = false } = {}) {
  await sleep(500);
  const r = await page.evaluate(OVERLAP);
  await shot(`${name}-390.png`);
  results.push({ name, ...r });
  console.log(`[${name}] 悬浮按钮 ${r.fabs} 个（${r.fabIds.join('、') || '无'}）；压住的可点元素 ${r.hits.length} 个${r.hits.length ? '：' + JSON.stringify(r.hits) : ''}`);
  assert.equal(r.hits.length, 0, `${name}：悬浮按钮压住了可点元素 ${JSON.stringify(r.hits)}`);
  if (expectNone) assert.equal(r.fabs, 0, `${name}：滑卡时悬浮按钮应该暂时隐藏`);
  else if (expectFabs) assert.ok(r.fabs > 0, `${name}：页面上没找到悬浮按钮，检查没有意义`);
}

async function setFakeModel() {
  await page.evaluate(() => {
    localStorage.setItem('linguaclip_ai_config', JSON.stringify({ apiKey: '108-local-test-key', model: '108-fake-model', baseUrl: 'https://fake.invalid/v1' }));
    window.__ES_E2E_FILL_ONLY__ = true;
    window.__ES_E2E_HTTP_FETCH__ = async (_url, init) => {
      const prompt = JSON.parse(init.body).messages[0].content;
      const marker = 'Items:\n';
      const at = prompt.lastIndexOf(marker);
      if (at < 0) throw new Error('假模型读不到题目请求');
      const items = JSON.parse(prompt.slice(at + marker.length));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
        questions: items.map(({ id, target }) => ({ id, meaning: 'able to recover after difficulty', sentence: `The team found the approach [[${target}]] enough to continue.` })),
      }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
  });
}

try {
  // 先让应用建好隔离库，再停掉写入 40 个到期词，重新启动。
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  page.close(); page = null;
  await stop(session.runDir);
  seedWords(session, 40);
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();

  // 手机 390：安卓 UA + 窄屏，刷新后应用按手机版渲染。
  await page.send('Network.setUserAgentOverride', { userAgent: UA });
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.evaluate(() => { localStorage.setItem('worddrip_daily_plan', JSON.stringify({ packs: ['cet4'], perDay: 10, cardOn: true })); });
  await page.reload();
  await page.waitReady('nav button');
  await setFakeModel();
  await page.click('header nav button:nth-child(2)'); // 117：第一项是「笔记」，词库是第二项
  await page.waitFor('[data-testid=daily-card]');

  // 1. 今日新词滑卡：打开后两个悬浮按钮应暂时隐藏；收起后回来
  await page.waitUntil('「开始滑」可点', "(() => { const e = document.querySelector('[data-testid=daily-open]'); return e && !e.disabled; })()", { timeout: 30_000 });
  await page.click('[data-testid=daily-open]');
  await page.waitFor('[data-testid=daily-flashcard]');
  await scrollBottom('main');
  await page.evaluate(() => document.querySelector('[data-testid=daily-take]').scrollIntoView({ block: 'end' }));
  await check('1-daily-deck', { expectNone: true });
  await page.click('[data-testid=daily-close]');
  await sleep(300);
  assert.ok(await page.evaluate(() => !!document.querySelector('[data-fab]')), '收起滑卡后悬浮按钮应回来');
  console.log('PASS 收起滑卡后悬浮按钮回来');

  // 2. 词库长列表滚到底
  await page.clickText('浏览', { selector: '[data-testid=vocab-segments] button', exact: true });
  await page.waitFor('[data-testid=vocab-list]');
  await page.waitUntil('长列表有 30 行以上', "document.querySelectorAll('[data-testid=vocab-list] .vocab-row').length >= 30", { timeout: 20_000 });
  await scrollBottom('main');
  await check('2-vocab-list-bottom');

  // 3. 考察结果页滚到底（用假模型出题，逐题乱答直到出结果）
  await scrollBottom('main');
  await page.evaluate(() => document.querySelector('[data-testid=due-panel]')?.scrollIntoView({ block: 'center' }));
  await page.waitUntil('到期复习按钮可用', "(() => { const e = document.querySelector('[data-testid=due-recall-start]'); return e && !e.disabled; })()", { timeout: 30_000 });
  await page.click('[data-testid=due-recall-start]');
  await page.waitFor('[data-testid=recall-question]', { timeout: 90_000 });
  await page.waitUntil('待做题准备结束', "!document.querySelector('[data-testid=recall-preparing]')", { timeout: 90_000 });
  // 每屏有好几题：不写答案直接提交（按答错计），点「下一题 / 下一屏」，直到出现总结。
  for (let i = 0; i < 30; i++) {
    const state = await page.waitUntil('出现提交、下一步或总结', "document.querySelector('[data-testid=recall-summary]') ? 'summary' : document.querySelector('[data-testid=recall-next]') ? 'next' : document.querySelector('[data-testid=recall-submit]') ? 'submit' : false", { timeout: 60_000 });
    if (state === 'summary') break;
    await page.click(state === 'next' ? '[data-testid=recall-next]' : '[data-testid=recall-submit]');
    await sleep(600);
  }
  await page.waitFor('[data-testid=recall-summary]', { timeout: 30_000 });
  await scrollBottom('.vocab-recall-overlay');
  await check('3-recall-summary-bottom');
  // 验收：滚到底时，右下角悬浮按钮的矩形和结果卡片（recall-summary）的矩形不相交。
  const cardCross = await page.evaluate(() => {
    const card = document.querySelector('[data-testid=recall-summary]')?.getBoundingClientRect();
    if (!card) return { error: '找不到结果卡片' };
    const fabs = [...document.querySelectorAll('[data-fab]')].map(el => el.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0);
    const cross = fabs.map(r => ({ w: Math.min(card.right, r.right) - Math.max(card.left, r.left), h: Math.min(card.bottom, r.bottom) - Math.max(card.top, r.top) }));
    return { fabs: fabs.length, crossing: cross.filter(c => c.w > 0 && c.h > 0).length, card: [card.left, card.top, card.right, card.bottom].map(Math.round) };
  });
  console.log('[3-recall-summary-bottom] 结果卡片与悬浮按钮矩形相交：', JSON.stringify(cardCross));
  assert.equal(cardCross.error, undefined, cardCross.error);
  assert.ok(cardCross.fabs > 0, '结果页滚到底时找不到悬浮按钮，检查没有意义');
  assert.equal(cardCross.crossing, 0, '结果页滚到底时，悬浮按钮压在结果卡片上');
  await page.click('[data-testid=recall-finish]');
  await page.waitUntil('复习弹层退出', "!document.querySelector('[data-testid=recall]')", { timeout: 15_000 });

  // 4. 闪卡
  await page.evaluate(() => document.querySelector('[data-testid=due-panel]')?.scrollIntoView({ block: 'center' }));
  await page.waitUntil('闪卡按钮可用', "(() => { const e = document.querySelector('[data-testid=due-start]'); return e && !e.disabled; })()", { timeout: 30_000 });
  await page.click('[data-testid=due-start]');
  await page.waitFor('[data-testid=flash]');
  await check('4-flashcard-front');
  await page.click('[data-testid=flash-card]');
  await page.waitFor('[data-testid=flash-back]');
  await scrollBottom('.vocab-flash-card');
  await check('4-flashcard-back');

  // 5. 电脑 1280：布局没变（没有悬浮按钮、页面底部留白仍是 3rem=48px）
  await page.send('Network.setUserAgentOverride', { userAgent: '' });
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.reload();
  await page.waitReady('header nav button');
  await page.clickText(['词库', 'Vocabulary'], { selector: 'header nav button', exact: false });
  await page.waitFor('[data-testid=vocab-segments], [data-testid=due-panel], main');
  await sleep(800);
  const desktop = await page.evaluate(() => {
    const inner = document.querySelector('main > div');
    return { pb: getComputedStyle(inner).paddingBottom, vocabFab: !!document.querySelector('[data-testid=vocab-fab]'), width: innerWidth };
  });
  console.log('1280 宽：', JSON.stringify(desktop));
  assert.equal(desktop.pb, '48px', '电脑版页面底部留白应仍是 48px');
  assert.equal(desktop.vocabFab, false, '电脑版不应有手机的「＋」按钮');
  await shot('5-desktop-1280.png');
  console.log(`108 真实窗口检查通过；截图：${out}`);
} catch (error) {
  failure = error;
  console.error('108 真实窗口检查失败：', error.stack || error.message);
  if (page) await page.screenshot(path.join(out, '99-failure.png'), { full: false }).catch(() => {});
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => { failure ||= error; process.exitCode = 1; console.error('停止隔离窗口失败：', error.message); });
  fs.writeFileSync(path.join(out, 'mobile-fab-108-result.json'), JSON.stringify({ passed: !failure, failure: failure?.message ?? null, results }, null, 2));
}
