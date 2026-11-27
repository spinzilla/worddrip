// 101 补充真实窗口：真的练一句精听 → 回词库页精听行打勾 → 点「接着练」回到视频。
// 视频用仓库自带 tone.mp4，字幕运行时写进本次运行目录；隔离 Tauri，不碰用户数据。
// 运行（在 app 目录）：node dev/fixtures/today-card/e2e-listen.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, stop } from '../../e2e/launch.mjs';
import { connect } from '../../e2e/cdp.mjs';
import { chooseFile } from '../../e2e/dialog.mjs';
import { portInUse } from '../../e2e/proc.mjs';

assert.equal(await portInUse(3000), false, '开跑前 3000 端口必须空闲');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `101-listen-${stamp}-${process.pid}`);
fs.mkdirSync(runDir, { recursive: true });
const VIDEO = fileURLToPath(new URL('../../../src-tauri/tests/fixtures/tone.mp4', import.meta.url));
const SRT = path.join(runDir, 'listening.srt');
fs.writeFileSync(SRT, `1\n00:00:00,000 --> 00:00:01,400\nWe stayed resilient today.\n\n2\n00:00:01,500 --> 00:00:02,800\nThe team was candid and curious.\n`, 'utf8');
const TODAY = new Date().toLocaleDateString('sv');
const logOf = page => page.evaluate(d => (JSON.parse(localStorage.getItem('es_study_log_v1') || '{}')[d]) || {}, TODAY);
const clickInDialog = async (page, dialogText, buttonText) => {
  const point = await page.waitUntil(`对话框 ${buttonText}`, `(() => {
    const dialog = [...document.querySelectorAll('[role=dialog]')].find(el => el.innerText.includes(${JSON.stringify(dialogText)}));
    const button = [...(dialog?.querySelectorAll('button') ?? [])].find(el => el.innerText.trim() === ${JSON.stringify(buttonText)} && !el.disabled);
    if (!button) return false;
    const r = button.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`, { timeout: 30000 });
  await page.mouseClick(point.x, point.y);
};

let session;
let page;
let passed = false;
try {
  session = await start({ runDir, port: 9502 });
  page = await connect({ port: session.port });
  await page.waitReady();
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.evaluate(() => { localStorage.setItem('linguaclip_lang', 'zh'); localStorage.setItem('worddrip_onboarding', 'done'); });
  await page.reload();
  await page.waitReady();
  const shot = name => page.screenshot(path.join(session.out, name), { full: false });

  await page.clickText('视频', { timeout: 60000 });
  await page.clickText('添加视频');
  await page.clickText('选择本机视频');
  await chooseFile(session, VIDEO);
  await page.waitText('tone.mp4');
  await page.clickText('选字幕文件');
  await chooseFile(session, SRT);
  await page.waitText('listening.srt');
  await page.clickText('开始练习');
  await page.waitText('这次怎么练');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await page.waitUntil('模式面板关闭', `!document.body.innerText.includes('这次怎么练')`);
  // 改成模糊模式（和 100 一样），逐句播放，播完会自动前进并记一句
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => { const req = indexedDB.open('linguaclip_db', 1); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('videos', 'readwrite');
      const req = tx.objectStore('videos').getAll();
      req.onsuccess = () => { for (const record of req.result) tx.objectStore('videos').put({ ...record, learningMode: 'BLUR' }); };
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  await page.click('button[aria-label="继续模糊"]');
  await page.waitText('这次怎么练');
  await clickInDialog(page, '这次怎么练', '按段从头练');
  await clickInDialog(page, '这次怎么练', '开始练习');
  await page.waitFor('[data-lookup-line]', { timeout: 30000 });
  assert.ok(!(await logOf(page)).listen, '练之前学习日记里没有精听');
  await shot('10-listen-practising.png');

  // 点「下一句」= 练完一句
  await page.clickText('下一句', { timeout: 30000 });
  await page.waitUntil('学习日记记到精听', `(() => { const l = JSON.parse(localStorage.getItem('es_study_log_v1') || '{}')[${JSON.stringify(TODAY)}]; return !!(l && l.listen >= 1); })()`, { timeout: 45000 });
  console.log('PASS 精听练完一句，学习日记 listen =', (await logOf(page)).listen);

  // 回词库页：精听行打勾
  await page.click('button[aria-label="回到你的视频列表"]');
  await page.evaluate(() => { const b = [...document.querySelectorAll('header nav button')].find(e => (e.textContent || '').trim().startsWith('词库')); b.click(); });
  await page.waitFor('[data-testid=today-card]');
  await page.waitUntil('精听行打勾', "document.querySelector('[data-testid=today-task-listen]')?.dataset.done === '1'", { timeout: 15000 });
  await shot('11-vocab-listen-done.png');
  console.log('PASS 回词库页：精听行打勾');

  // 点「接着练」→ 回到那个视频的练习
  await page.click('[data-testid=today-go-listen]');
  await page.waitFor('[data-lookup-line], [data-testid=practice-root], video', { timeout: 30000 });
  await page.waitUntil('回到练习界面', `!document.querySelector('[data-testid=today-card]') && /resilient|candid|curious|tone\\.mp4|这次怎么练/.test(document.body.innerText)`, { timeout: 30000 });
  await shot('12-resumed.png');
  console.log('PASS 点「接着练」回到视频练习');
  passed = true;
} catch (error) {
  console.error('FAIL', error);
  try { await page.screenshot(path.join(session.out, '99-fail.png'), { full: false }); console.error((await page.text('body')).slice(0, 500)); } catch { /* ignore */ }
  process.exitCode = 1;
} finally {
  try { page?.close(); } catch { /* ignore */ }
  if (session) await stop(session.runDir).catch(() => {});
  console.log(JSON.stringify({ runDir, passed }));
}
