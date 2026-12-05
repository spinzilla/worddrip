// 117 真实窗口：笔记首页（启动页、搜索框焦点、导航、精听小标签、标签/类型筛选、搜 stop、角标、手机）。
// 在 app 目录：node dev/e2e/notes-home-117.mjs
// 仅使用 D:\tmp\es-e2e 下的隔离数据、WebView 和截图。全局快捷键的真按键测试在 summon-117.mjs。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connect } from './cdp.mjs';
import { start, stop } from './launch.mjs';
import { seed117 } from './seed-117.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `117-notes-home-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9517;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const navLabels = page => page.evaluate(() => [...document.querySelectorAll('header nav button')].map(b => b.innerText.trim().split('\n')[0]));
const currentNav = page => page.evaluate(() => document.querySelector('header nav [aria-current=page]')?.innerText.trim().split('\n')[0]);
const clickNav = (page, label) => page.clickText(label, { selector: 'header nav button', exact: false });
const rows = page => page.evaluate(() => [...document.querySelectorAll('[data-testid=home-row]')].map(e => ({ kind: e.dataset.kind, word: e.dataset.word ?? '', id: e.dataset.id, text: e.innerText.replace(/\s+/g, ' ') })));
const searchFocused = page => page.evaluate(() => document.activeElement?.dataset.testid === 'home-search');
/** 导航一行放得下：不横向滚动，每个按钮都完整在可视区、在同一行。 */
const navFits = async (page, what) => {
  const size = await page.evaluate(() => {
    const nav = document.querySelector('header nav');
    const boxes = [...nav.querySelectorAll('button')].map(b => b.getBoundingClientRect());
    return {
      scroll: nav.scrollWidth, client: nav.clientWidth, page: document.documentElement.scrollWidth, width: window.innerWidth,
      inside: boxes.every(r => r.left >= 0 && r.right <= window.innerWidth), oneRow: new Set(boxes.map(r => Math.round(r.top))).size === 1,
      heights: boxes.map(r => Math.round(r.height)),
    };
  });
  assert.ok(size.scroll <= size.client + 1 && size.inside && size.oneRow, `${what} 导航放不下：${JSON.stringify(size)}`);
  assert.ok(size.page <= size.width + 1, `${what} 页面横向滚动：${JSON.stringify(size)}`);
  return size;
};

fs.mkdirSync(out, { recursive: true });
let session;
let page;
let failure;
const checks = {};
const screenshots = [];
const shot = async (name, full = false) => { await sleep(300); await page.screenshot(path.join(out, name), { full }); screenshots.push(name); };

try {
  // 先由当前应用建隔离库，停掉后写入夹具再启动。
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  page.close(); page = null;
  await stop(session.runDir);
  seed117(session);

  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.reload();

  // 1. 启动页和焦点。
  await page.waitFor('[data-testid=home-list]', { timeout: 60_000 });
  assert.equal(await currentNav(page), '笔记', '启动后应在笔记页');
  assert.ok(await searchFocused(page), '搜索框应有焦点');
  checks.startup = true;

  // 2. 导航顺序、角标位置。
  checks.nav = await navLabels(page);
  assert.deepEqual(checks.nav, ['笔记', '词库', '精听', '教练', '设置']);
  await page.waitFor('header nav [data-testid=nav-quicknote-count]');
  const badges = await page.evaluate(() => [...document.querySelectorAll('header nav button')].map(b => ({
    label: b.innerText.trim().split('\n')[0], due: b.querySelector('[data-testid=nav-due]')?.dataset.badge ?? '', quick: b.querySelector('[data-testid=nav-quicknote-count]')?.dataset.badge ?? '',
  })));
  checks.badges = badges;
  assert.equal(badges[0].quick, '2', '随手记数应在「笔记」上');
  assert.equal(badges[1].quick, '');
  assert.ok(Number(badges[1].due) > 0, `到期数应在「词库」上：${JSON.stringify(badges)}`);
  assert.equal(badges[0].due, '');

  // 3. 列表：最近录入在前；标签条按条数排序。
  const all = await rows(page);
  checks.all = all.map(r => r.word || r.id);
  assert.equal(all.length, 7, JSON.stringify(all));
  assert.deepEqual(all.slice(0, 2).map(r => r.word || r.id), ['fulfil', 'note:117-table'], '后录的批次应在前');
  const cease = all.find(r => r.word === 'cease');
  assert.match(cease.text, /cease 停止 原说法：stop · end/);
  checks.tags = await page.evaluate(() => [...document.querySelectorAll('[data-testid=home-tag]')].map(e => e.innerText.replace(/\s+/g, '')));
  assert.deepEqual(checks.tags, ['#好东西3', '#期末语料收集2', '#同义替换2', '#同形1']);
  await shot('01-home-empty-1280.png');

  // 4. 标签和类型筛选。
  await page.click('[data-testid=home-tag][data-tag=好东西]');
  const good = await rows(page);
  checks.good = good.map(r => r.word || r.id);
  assert.deepEqual(checks.good.sort(), ['bulky', 'cease', 'note:117-table']);
  await shot('02-tag-good-1280.png');
  await page.click('[data-testid=home-tag-all]');
  await page.click('[data-testid=home-type-confusable]');
  const mix = await rows(page);
  checks.confusable = mix.map(r => `${r.kind}:${r.word}`);
  assert.equal(mix.length, 2);
  assert.ok(mix.every(r => r.kind === '易混'), JSON.stringify(mix));
  await page.click('[data-testid=home-type-synonym]');
  assert.deepEqual((await rows(page)).map(r => r.kind), ['近义', '近义']);
  await page.click('[data-testid=home-type-headword]');
  assert.deepEqual((await rows(page)).map(r => r.word), ['fulfil']);
  await page.click('[data-testid=home-type-table]');
  assert.deepEqual((await rows(page)).map(r => r.kind), ['table']);
  await page.click('[data-testid=home-row]');
  await page.waitFor('[data-testid=home-table-detail]');
  assert.match(await page.text('[data-testid=home-table-detail]'), /affect \| 动词/);
  await shot('03-table-detail-1280.png');
  await page.click('[data-testid=home-type-table]'); // 再点一次取消
  assert.equal((await rows(page)).length, 7);

  // 5. 点列表行进 116 详情页。
  await page.click('[data-testid=home-row][data-word=cease]');
  await page.waitUntil('cease 详情', "document.querySelector('[data-testid=detail-headword]')?.innerText.trim() === 'cease' && !!document.querySelector('[data-testid=note-block]')");

  // 6. 搜 stop。
  await page.type('[data-testid=home-search]', 'stop');
  await page.waitFor('[data-testid=note-lookup]');
  assert.match(await page.text('[data-testid=note-lookup]'), /想说「stop」时，你记过[\s\S]*cease/);
  assert.equal(await page.evaluate(() => !!document.querySelector('[data-testid=home-tags]')), false, '输入后筛选条收起');
  await page.evaluate(() => { document.querySelector('main').scrollTop = 0; });
  await shot('04-search-stop-1280.png');

  // 切到别的页再回来：搜索词还在。
  await clickNav(page, '设置');
  await clickNav(page, '笔记');
  await page.waitFor('[data-testid=note-lookup]');
  assert.equal(await page.evaluate(() => document.querySelector('[data-testid=home-search]').value), 'stop');
  await page.type('[data-testid=home-search]', '');
  await page.waitFor('[data-testid=home-list]');

  // 7. 精听里的小标签。
  await clickNav(page, '精听');
  await page.waitFor('[data-testid=listen-tabs]');
  checks.listenTabs = await page.evaluate(() => [...document.querySelectorAll('[data-testid=listen-tabs] button')].map(b => ({ id: b.dataset.testid, label: b.innerText.trim() })));
  assert.ok(checks.listenTabs.some(t => t.id === 'listen-tab-UPLOAD') && checks.listenTabs.some(t => t.id === 'listen-tab-LIBRARY'), JSON.stringify(checks.listenTabs));
  for (const tab of checks.listenTabs) {
    await page.click(`[data-testid=${tab.id}]`);
    await page.waitUntil(`${tab.label} 选中`, `document.querySelector('[data-testid=${tab.id}]')?.getAttribute('aria-selected') === 'true'`);
    assert.equal(await currentNav(page), '精听');
    await shot(`05-listen-${tab.id}-1280.png`);
  }
  // 停在收藏页，切走再回来还是收藏页。
  await clickNav(page, '教练');
  await clickNav(page, '精听');
  await page.waitUntil('回到上次的小标签', "document.querySelector('[data-testid=listen-tab-LIBRARY]')?.getAttribute('aria-selected') === 'true'");

  // 8. 「录入笔记」按钮 → 词库页的录笔记。
  await clickNav(page, '笔记');
  await page.click('[data-testid=home-record]');
  await page.waitFor('[data-testid=inbox-mode-struct]');
  assert.equal(await currentNav(page), '词库');
  checks.record = true;

  // 9. 390 宽（电脑窗口缩窄）。
  await clickNav(page, '笔记');
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.waitFor('[data-testid=home-list]');
  await page.evaluate(() => { document.querySelector('main').scrollTop = 0; });
  checks.nav390 = await navFits(page, '390 笔记页');
  const strip = await page.evaluate(() => {
    const el = document.querySelector('[data-testid=home-tags]');
    el.scrollLeft = 9999;
    const moved = el.scrollLeft;
    el.scrollLeft = 0;
    return { scroll: el.scrollWidth, client: el.clientWidth, moved };
  });
  checks.strip390 = strip;
  assert.ok(strip.scroll > strip.client && strip.moved > 0, `标签条应能横向滑动：${JSON.stringify(strip)}`);
  const clipped = await page.evaluate(() => [...document.querySelectorAll('[data-testid=home-row] span, [data-testid=home-row] div')].filter(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible').length);
  assert.equal(clipped, 0, '列表行不应截断');
  await shot('06-home-empty-390.png');
  await shot('07-home-empty-390-full.png', true);
  await page.type('[data-testid=home-search]', 'stop');
  await page.waitFor('[data-testid=note-lookup]');
  await page.evaluate(() => { document.querySelector('main').scrollTop = 0; });
  await navFits(page, '390 搜 stop');
  await shot('08-search-stop-390.png');
  await page.type('[data-testid=home-search]', '');

  // 10. 手机（安卓 UA）：打开就是笔记页，不自动弹键盘；导航三项。
  await page.send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36' });
  await page.reload();
  await page.waitFor('[data-testid=home-list]', { timeout: 60_000 });
  await sleep(800);
  assert.equal(await currentNav(page), '笔记');
  assert.equal(await searchFocused(page), false, '手机上不自动聚焦');
  assert.deepEqual(await navLabels(page), ['笔记', '词库', '设置']);
  await navFits(page, '手机 390');
  await shot('09-phone-home-390.png');
  await page.click('[data-testid=home-search]');
  assert.ok(await searchFocused(page), '点一下才聚焦');
  await page.click('[data-testid=home-row][data-word=cease]');
  await page.waitFor('[data-testid=note-block]');
  await shot('10-phone-detail-390.png');
  await page.click('[data-testid=vocab-back]');
  await page.waitFor('[data-testid=home-list]');
  checks.phone = true;

  checks.errors = page.errors.slice(0, 5);
  console.log(`117 笔记首页回归通过；截图：${out}`);
} catch (error) {
  failure = error;
  console.error('117 笔记首页回归失败：', error);
  if (page) await page.screenshot(path.join(out, '99-failure.png')).catch(() => {});
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => {
    failure ||= error;
    process.exitCode = 1;
    console.error('停止隔离窗口失败：', error.message);
  });
  fs.writeFileSync(path.join(out, 'notes-home-117-summary.json'), JSON.stringify({ passed: !failure, failure: failure?.message ?? null, checks, screenshots }, null, 2));
}
