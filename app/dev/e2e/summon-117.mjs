// 117 全局呼出快捷键：显示出来的真实隔离窗口 + 系统级按键（summon-117.ps1 里的 keybd_event）。
// 在 app 目录：node dev/e2e/summon-117.mjs   （会短暂弹出测试窗口、向系统发按键，跑的时候别打字）
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.ES_E2E_SHOW_WINDOW = '1'; // launch.mjs 在加载时读它，所以下面用动态 import
const { connect } = await import('./cdp.mjs');
const { start, stop, ownProcesses } = await import('./launch.mjs');
const { seed117 } = await import('./seed-117.mjs');

const PS1 = path.join(path.dirname(fileURLToPath(import.meta.url)), 'summon-117.ps1');
const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PS1];
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `117-summon-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9518;
const DEFAULT = 'Ctrl+Alt+Shift+Space'; // 和 utils/summonKeys.ts 的 SUMMON_DEFAULT 一致
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let appPid = 0;
const win = (action, keys = '') => {
  const text = execFileSync('powershell', [...PS, '-Action', action, '-ProcessId', String(appPid), ...(keys ? ['-Keys', keys] : [])], { encoding: 'utf8', windowsHide: true });
  return JSON.parse(text.trim().split(/\r?\n/).pop());
};

fs.mkdirSync(out, { recursive: true });
let session;
let page;
let holder;
let failure;
const checks = {};
const currentNav = () => page.evaluate(() => document.querySelector('header nav [aria-current=page]')?.innerText.trim().split('\n')[0]);
const search = () => page.evaluate(() => {
  const e = document.querySelector('[data-testid=home-search]');
  return e && { focused: document.activeElement === e, value: e.value, from: e.selectionStart, to: e.selectionEnd };
});
const clickNav = label => page.clickText(label, { selector: 'header nav button', exact: false });
const openSetting = async () => {
  await clickNav('设置');
  await page.clickText('快捷键', { exact: false });
  await page.waitFor('[data-testid=summon-setting]');
};
const comboText = () => page.text('[data-testid=summon-combo]');
const summonError = () => page.evaluate(() => document.querySelector('[data-testid=summon-error]')?.innerText ?? '');
const pretty = combo => combo.split('+').join(' + ');
/** 在设置页用系统级按键录一个新组合。 */
const record = async combo => {
  await openSetting();
  await page.click('[data-testid=summon-combo]');
  await sleep(500);
  win('type', combo);
  await page.waitUntil(`${combo} 已保存`, `document.querySelector('[data-testid=summon-combo]')?.innerText === ${JSON.stringify(pretty(combo))}`, { timeout: 10_000 });
};
const syntheticCombo = async (letter) => {
  const base = { key: letter, code: `Key${letter}`, modifiers: 1 | 2 | 8, windowsVirtualKeyCode: letter.charCodeAt(0) };
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
};

try {
  session = await start({ runDir, port });
  page = await connect({ port });
  await page.waitReady();
  page.close(); page = null;
  await stop(session.runDir);
  seed117(session);

  session = await start({ runDir, port });
  page = await connect({ port });
  await page.waitReady();
  await page.waitFor('[data-testid=home-search]', { timeout: 60_000 });
  appPid = ownProcesses(runDir).find(p => String(p.name).toLowerCase() === 'linguaclip.exe')?.pid;
  assert.ok(appPid, '找不到测试应用进程');

  // 0. 设置页：默认组合。本机别的程序占着默认组合时，设置页要照实提示；
  // 后面改用测试组合跑同一套流程，并且不再向系统发默认组合（否则会弹出占用它的那个软件）。
  await openSetting();
  assert.equal(await comboText(), pretty(DEFAULT));
  await sleep(800);
  const startError = await summonError();
  const occupiedByOthers = startError !== '';
  checks.defaultOccupiedByOtherProgram = occupiedByOthers;
  await page.screenshot(path.join(out, '01-setting.png'));
  let base = DEFAULT;
  if (occupiedByOthers) {
    assert.match(startError, /被占用了/);
    console.log(`注意：默认组合 ${DEFAULT} 在本机已被别的程序占用，改用 Ctrl+Alt+Shift+L 测试。`);
    base = 'Ctrl+Alt+Shift+L';
    await record(base);
    assert.equal(await summonError(), '');
  }
  checks.baseCombo = base;

  // 1. 停在设置页 → 最小化 → 按快捷键：回到前台、笔记页、搜索框聚焦。
  assert.equal(win('minimize').iconic, true);
  let state = win('send', base);
  checks.fromMinimized = state;
  assert.deepEqual(state, { iconic: false, front: true });
  await page.waitUntil('跳到笔记页并聚焦', "document.activeElement?.dataset.testid === 'home-search'", { timeout: 10_000 });
  assert.equal(await currentNav(), '笔记');
  // 真键盘输入能进搜索框（证明焦点在系统层面也到了网页里）。
  win('type', 's,t,o,p,Enter'); // Enter: commit the letters if a Chinese IME is composing
  assert.equal((await search()).value, 'stop');
  await page.screenshot(path.join(out, '02-summoned.png'));
  await sleep(300); // let the final key-up and IME commit finish before the next global combo

  // 2. 再按一次 → 送回后台。
  state = win('send', base);
  checks.pressAgain = state;
  assert.equal(state.iconic, true);

  // 3. 再呼出：旧内容全选；按 Esc → 送回后台，内容还在。
  state = win('send', base);
  assert.deepEqual(state, { iconic: false, front: true });
  await sleep(400);
  const selected = await search();
  checks.selected = selected;
  assert.deepEqual(selected, { focused: true, value: 'stop', from: 0, to: 4 });
  state = win('type', 'Esc');
  checks.escape = state;
  assert.equal(state.iconic, true);
  assert.equal((await search()).value, 'stop', 'Esc 不该清掉搜索内容');

  // 4. 在后台（没最小化，被别的窗口盖着）也能切到前台。
  win('send', base);
  await clickNav('词库');
  const covered = win('cover', base);
  checks.covered = covered;
  assert.deepEqual(covered, { covered: true, front: true });
  await page.waitUntil('后台呼出到笔记页', "document.activeElement?.dataset.testid === 'home-search'", { timeout: 10_000 });

  // 5. 改组合（真按键录入）：旧的失效、新的生效。
  await record('Ctrl+Alt+Shift+K');
  assert.equal(await page.evaluate(() => localStorage.getItem('worddrip_summon_shortcut')), 'Ctrl+Alt+Shift+K');
  win('minimize');
  state = win('send', base);
  checks.oldCombo = state;
  assert.equal(state.iconic, true, '旧组合应失效');
  state = win('send', 'Ctrl+Alt+Shift+K');
  checks.newCombo = state;
  assert.deepEqual(state, { iconic: false, front: true });
  await page.waitUntil('新组合呼出', "document.activeElement?.dataset.testid === 'home-search'", { timeout: 10_000 });

  // 6. 重启后仍是新组合。
  page.close(); page = null;
  await stop(session.runDir);
  session = await start({ runDir, port });
  page = await connect({ port });
  await page.waitReady();
  await page.waitFor('[data-testid=home-search]', { timeout: 60_000 });
  appPid = ownProcesses(runDir).find(p => String(p.name).toLowerCase() === 'linguaclip.exe')?.pid;
  await sleep(1000);
  win('minimize');
  state = win('send', 'Ctrl+Alt+Shift+K');
  checks.afterRestart = state;
  assert.deepEqual(state, { iconic: false, front: true });

  // 7. 别的程序占着的组合：提示换一个，原组合照常。
  holder = spawn('powershell', [...PS, '-Action', 'hold'], { windowsHide: true });
  const held = await new Promise((resolve, reject) => {
    holder.stdout.once('data', d => resolve(String(d).trim()));
    holder.once('exit', code => reject(new Error(`占用进程提前退出 ${code}`)));
  });
  assert.equal(held, 'held True');
  await openSetting();
  await page.click('[data-testid=summon-combo]');
  await sleep(500);
  await syntheticCombo('J'); // 被占的组合系统不会把真按键给网页，这一步只能用页面里的模拟键
  await page.waitUntil('占用提示', "document.querySelector('[data-testid=summon-error]')?.innerText.includes('被占用了')", { timeout: 10_000 });
  checks.occupied = await summonError();
  assert.equal(await comboText(), 'Ctrl + Alt + Shift + K', '占用时保留原组合');
  await page.screenshot(path.join(out, '03-occupied.png'));
  holder.kill(); holder = null;
  win('minimize');
  assert.deepEqual(win('send', 'Ctrl+Alt+Shift+K'), { iconic: false, front: true });

  // 8. 关掉后按键无效；开启回到默认。
  await openSetting();
  await page.click('[data-testid=summon-disable]');
  await page.waitUntil('已关闭', "document.querySelector('[data-testid=summon-combo]')?.innerText === '已关闭'");
  win('minimize');
  assert.equal(win('send', 'Ctrl+Alt+Shift+K').iconic, true);
  if (!occupiedByOthers) assert.equal(win('send', DEFAULT).iconic, true);
  checks.disabled = true;
  await page.evaluate(() => document.querySelector('[data-testid=summon-enable]').click());
  if (occupiedByOthers) {
    await page.waitUntil('开启默认组合时提示占用', "document.querySelector('[data-testid=summon-error]')?.innerText.includes('被占用了')");
    assert.equal(await comboText(), '已关闭');
  } else {
    await page.waitUntil('回到默认', `document.querySelector('[data-testid=summon-combo]')?.innerText === ${JSON.stringify(pretty(DEFAULT))}`);
    assert.deepEqual(win('send', DEFAULT), { iconic: false, front: true });
    checks.enabled = true;
  }

  console.log(`117 全局快捷键检查通过；截图：${out}`);
} catch (error) {
  failure = error;
  console.error('117 全局快捷键检查失败：', error);
  if (page) await page.screenshot(path.join(out, '99-failure.png')).catch(() => {});
  process.exitCode = 1;
} finally {
  holder?.kill();
  page?.close();
  if (session) await stop(session.runDir).catch(error => {
    failure ||= error;
    process.exitCode = 1;
    console.error('停止隔离窗口失败：', error.message);
  });
  fs.writeFileSync(path.join(out, 'summon-117-summary.json'), JSON.stringify({ passed: !failure, failure: failure?.message ?? null, checks }, null, 2));
}
