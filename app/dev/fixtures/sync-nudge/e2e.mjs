// 099 真实窗口验收。只用仓库内隔离目录；同步状态通过 localStorage 模拟，不连接服务器。
// 运行：node dev/fixtures/sync-nudge/e2e.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start, restart, stop } from '../../e2e/launch.mjs';
import { connect } from '../../e2e/cdp.mjs';
import { portInUse } from '../../e2e/proc.mjs';

assert.equal(await portInUse(3000), false, '开跑前 3000 端口必须空闲');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.resolve('src-tauri/target/e2e', `099-${stamp}-${process.pid}`);
let s = await start({ runDir });
let page;
const result = { runDir, checks: [], screenshots: [] };
const ok = name => { result.checks.push(name); console.log('PASS', name); };
const shot = async name => { const file = path.join(s.out, name); await page.screenshot(file); result.screenshots.push(file); };
const navVocab = async (english = false) => {
  const label = english ? 'Vocabulary' : '词库';
  await page.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(e => (e.textContent || '').trim().startsWith(${JSON.stringify(label)})); if (!b) throw new Error('找不到词库导航'); b.click(); })()`);
  await page.waitFor('[data-testid=vocab-segments]');
};
const importWords = async words => {
  const request = {
    upgrade: { fileName: 'empty-upgrade.md', content: '# 学术升级库\n' },
    review: { fileName: 'sync-nudge.md', content: '# 词汇总词库\n' },
    entries: [{ id: 'dummy@11.25', line: 2, raw: '| dummy |', plain: 'dummy', upgrade: 'dummy', source: '测试', note: '' }], examples: [], selfChecks: [],
    reviewWords: words.map((word, i) => ({
      id: `${word}@11.25`, word, status: 'L1', level: 1, note: '', line: i + 2,
      raw: `| ${word} | 099 |`, issue: '11.25', addedAt: '2026-11-25', due: '2026-11-25',
    })),
    warnings: { upgrade: [], review: [] },
  };
  const imported = await page.evaluate(`(async () => { try { return { value: await window.__TAURI_INTERNALS__.invoke('vocab_import', { request: ${JSON.stringify(request)} }) }; } catch (e) { return { error: String(e), detail: JSON.stringify(e) }; } })()`);
  assert.equal(imported.error, undefined, JSON.stringify(imported));
  await page.reload();
  await page.waitReady('button');
  await navVocab();
};
const nudgeBox = () => page.evaluate(`(() => {
  const e = document.querySelector('[data-testid=sync-nudge]');
  if (!e) return null;
  const r = e.getBoundingClientRect();
  const buttons = [...e.querySelectorAll('button')].map(b => { const x = b.getBoundingClientRect(); return { left: x.left, right: x.right, top: x.top, bottom: x.bottom }; });
  return { text: e.innerText, left: r.left, right: r.right, viewport: innerWidth, scrollWidth: e.scrollWidth, clientWidth: e.clientWidth, buttons };
})()`);

try {
  page = await connect({ port: s.port });
  await page.waitReady('button');
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.evaluate(`(() => { localStorage.setItem('linguaclip_lang', 'zh'); localStorage.setItem('es_sync_dev_app_key', 'sync-nudge-e2e-key'); localStorage.setItem('worddrip_onboarding', 'done'); })()`);
  await page.reload();
  await page.waitReady('button');
  await navVocab();
  const words = Array.from({ length: 20 }, (_, i) => `sync099word${i}`);
  await importWords(words.slice(0, 19));
  await page.waitText('sync099word18');
  assert.equal(await nudgeBox(), null);
  ok('19 个词时不显示提醒');
  await importWords(words.slice(19));
  await page.waitFor('[data-testid=sync-nudge][data-kind=not-enabled]');
  let box = await nudgeBox();
  assert.match(box.text, /你的 20 个词只存在这台设备上/);
  assert.ok(box.left >= 0 && box.right <= box.viewport && box.scrollWidth <= box.clientWidth);
  await shot('01-desktop-not-enabled.png');
  ok('桌面宽提醒词数正确且不溢出');

  await page.setViewport(390, 844);
  box = await nudgeBox();
  assert.ok(box.left >= 0 && box.right <= 390 && box.scrollWidth <= box.clientWidth);
  assert.equal(box.buttons.length, 2);
  assert.ok(box.buttons.every(b => b.left >= 0 && b.right <= 390));
  await shot('02-mobile-390-not-enabled.png');
  ok('390×844 两个按钮均在屏内，提醒无横向溢出');
  await page.setViewport();

  await page.click('[data-testid=sync-nudge-enable]');
  await page.waitFor('[data-testid=sync-settings]');
  await page.waitFor('[data-testid=sync-off]');
  ok('「去开同步」进入设置·同步');
  await navVocab();
  await page.waitFor('[data-testid=sync-nudge-dismiss]');
  await page.click('[data-testid=sync-nudge-dismiss]');
  await page.waitUntil('提醒隐藏', `!document.querySelector('[data-testid=sync-nudge]')`);
  assert.ok(Number(await page.evaluate(`localStorage.getItem('es_sync_nudge_dismiss_until')`)) > Date.now());
  ok('「先不」立即隐藏并写入 14 天到期时间');

  page.close();
  s = await restart(s.runDir);
  page = await connect({ port: s.port });
  await page.waitReady('button');
  await page.dismissOnboarding();
  await navVocab();
  await page.waitText('sync099word19');
  assert.equal(await nudgeBox(), null);
  ok('同一数据目录重启后仍不显示');

  await page.clickText('设置');
  await page.clickText('English');
  await page.evaluate(`localStorage.removeItem('es_sync_nudge_dismiss_until')`);
  await page.reload();
  await page.waitReady('button');
  await navVocab(true);
  await page.waitFor('[data-testid=sync-nudge][data-kind=not-enabled]');
  box = await nudgeBox();
  assert.match(box.text, /Your 20 words are stored only on this device/);
  assert.doesNotMatch(box.text, /[\u4e00-\u9fff]/);
  ok('英文界面提醒和两个按钮均为英文');

  // 模拟已开同步、自动同步关闭、上次成功在 5 天前；reload 让 manager 重新读取状态。
  await page.evaluate(`(() => {
    localStorage.setItem('linguaclip_lang', 'zh');
    localStorage.setItem('es_sync_config', JSON.stringify({ spaceId: 'aaaaaaaaaaaaaaaa', spaceSecret: '${'A'.repeat(43)}', baseUrl: 'http://127.0.0.1:1', auto: false }));
    localStorage.setItem('es_sync_state', JSON.stringify({ lastAt: Date.now() - 5 * 86400000, lastPushed: 20, lastPulled: 0, error: '', failStreak: 0 }));
  })()`);
  await page.reload();
  await page.waitReady('button');
  await navVocab();
  await page.waitFor('[data-testid=sync-nudge][data-kind=stale]');
  assert.match(await page.text('[data-testid=sync-nudge]'), /已经 5 天没同步成功了/);
  await shot('03-stale.png');
  await page.click('[data-testid=sync-nudge]');
  await page.waitFor('[data-testid=sync-last-at]');
  const lastText = await page.text('[data-testid=sync-last-at]');
  assert.match(lastText, /5 天前（\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}）/);
  await shot('04-last-sync-relative.png');
  ok('模拟 5 天未同步：stale 和设置页相对时间 + 绝对时间正确');

  assert.deepEqual(page.errors.filter(x => x !== 'plugin http not found'), [], '隔离环境关闭 http 插件以外的页面错误');
  fs.writeFileSync(path.join(s.out, 'result.json'), JSON.stringify(result, null, 2));
  console.log('099 真实窗口验收通过', s.out);
} catch (e) {
  if (page && !page.closed) await page.screenshot(path.join(s.out, '99-failure.png')).catch(() => {});
  console.error(e);
  process.exitCode = 1;
} finally {
  if (page) page.close();
  await stop(s.runDir).catch(() => {});
}


