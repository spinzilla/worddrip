// 100 真实窗口：精听收词时同时保存字幕原句和原视频位置。
// 隔离 Tauri、隔离词库、本机假模型、仓库自带 3 秒视频；不访问真实学习数据或真实模型。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, stop } from '../../e2e/launch.mjs';
import { connect } from '../../e2e/cdp.mjs';
import { chooseFile } from '../../e2e/dialog.mjs';
import { portInUse } from '../../e2e/proc.mjs';

assert.equal(await portInUse(3000), false, '开跑前 3000 端口必须空闲');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.resolve('src-tauri/target/e2e', `100-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
fs.mkdirSync(out, { recursive: true });
const VIDEO = fileURLToPath(new URL('../../../src-tauri/tests/fixtures/tone.mp4', import.meta.url));
const SRT = path.join(runDir, 'listening.srt');
const LINE = 'We stayed resilient and candid with curious minds today.';
fs.writeFileSync(SRT, `1\n00:00:00,000 --> 00:00:02,800\n${LINE}\n`, 'utf8');
const today = new Date().toLocaleDateString('en-CA');
const importRequest = {
  upgrade: { fileName: 'empty-upgrade.md', content: '# 学术升级库\n' },
  review: { fileName: 'listening-100.md', content: '# 词汇总词库\n' },
  entries: [{ id: 'dummy@1.1', line: 2, raw: '| dummy |', plain: 'dummy', upgrade: 'dummy', source: '测试', note: '' }],
  examples: [], selfChecks: [],
  reviewWords: [{ id: 'resilient@11.25', word: 'resilient', status: 'L1', level: 1, note: '', line: 2, raw: '| resilient | 11.25 |', issue: '11.25', addedAt: today, due: today }],
  warnings: { upgrade: [], review: [] },
};
const issueFile = {
  fileName: '20261125.md',
  content: '## 词单分析\n1. **resilient** adj. — able to recover quickly（有韧性的）；*We stayed resilient after the setback.*\n',
};
const KEY = 'dummy-e2e-key-100';
const modelCalls = [];
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  assert.equal(req.headers.authorization, `Bearer ${KEY}`);
  const prompt = payload.messages[0].content;
  res.setHeader('Content-Type', 'application/json');
  if (prompt.includes('Items:')) {
    modelCalls.push({ kind: 'questions' });
    return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ questions: [{ id: 'resilient@11.25', meaning: 'able to recover quickly', sentence: 'We stayed [[resilient]] after the setback.' }] }) } }] }));
  }
  const word = prompt.match(/Define the word "([^"]*)"/)?.[1] ?? 'word';
  modelCalls.push({ kind: 'lookup', word });
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ word, partOfSpeech: 'adj.', definition: `测试释义：${word}` }) } }] }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const modelPort = server.address().port;

const invoke = async (page, command, args = {}) => {
  const result = await page.evaluate(async (cmd, payload) => {
    try { return { value: await window.__TAURI_INTERNALS__.invoke(cmd, payload) }; }
    catch (error) { return { error: typeof error === 'string' ? error : String(error) }; }
  }, command, args);
  if (result.error) throw new Error(`${command} 失败：${result.error}`);
  return result.value;
};
const shot = (page, name) => page.screenshot(path.join(out, name), { full: true });
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const closePopup = async page => {
  await page.click('[data-definition-popup] button[title="关闭"]');
  await page.waitUntil('查词卡关闭', `!document.querySelector('[data-definition-popup]')`);
};
const clickWord = async (page, word) => {
  const point = await page.evaluate(wanted => {
    const root = document.querySelector('[data-lookup-line]');
    if (!root) throw new Error(`字幕里找不到 ${wanted}`);
    root.scrollIntoView({ block: 'center' });
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const at = node.data.toLowerCase().indexOf(wanted.toLowerCase());
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at); range.setEnd(node, at + wanted.length);
      const r = range.getBoundingClientRect();
      const covered = !!range.startContainer.parentElement?.closest('button')?.getAttribute('aria-label');
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, covered };
    }
    throw new Error(`字幕文字节点里找不到 ${wanted}`);
  }, word);
  if (point.covered) {
    await page.mouseClick(point.x, point.y);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  await page.mouseClick(point.x, point.y);
  await page.waitFor('[data-definition-popup] [role=dialog]');
  await page.waitUntil('查词结果返回', `document.querySelector('[data-definition-popup]')?.innerText.includes('测试释义')`);
};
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
const setTextarea = (page, selector, value) => page.evaluate((sel, text) => {
  const el = document.querySelector(sel);
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}, selector, value);
const openWord = async (page, word) => {
  await page.evaluate(wanted => {
    const row = [...document.querySelectorAll('[data-testid=vocab-list] > button')].find(el => el.innerText.trim().startsWith(wanted));
    if (!row) throw new Error(`词库列表没有 ${wanted}`);
    row.click();
  }, word);
  await page.waitFor('[data-testid=examples-section]');
};
const breakVideo = (page, id) => page.evaluate(async videoId => {
  const db = await new Promise((resolve, reject) => { const req = indexedDB.open('linguaclip_db', 1); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
  await new Promise((resolve, reject) => {
    const tx = db.transaction('videos', 'readwrite');
    const req = tx.objectStore('videos').get(videoId);
    req.onsuccess = () => tx.objectStore('videos').put({ ...req.result, videoPath: 'Z:/100-this-video-does-not-exist.mp4' });
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
  db.close();
}, id);

let session;
let page;
let passed = false;
const evidence = { runDir, checks: {}, modelCalls };
try {
  session = await start({ runDir, port: 9486 });
  page = await connect({ port: session.port });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__ES_E2E_FILL_ONLY__=true;window.__ES_E2E_HTTP_FETCH__=window.fetch.bind(window);' });
  await page.waitReady();
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.clickText('词库', { timeout: 60000 });
  assert.equal((await invoke(page, 'vocab_import', { request: importRequest })).reviewWords.added, 1);
  await invoke(page, 'vocab_definition_import', { request: { issues: [issueFile], eagp: null } });
  await page.evaluate(baseUrl => {
    localStorage.setItem('linguaclip_ai_config', JSON.stringify({ baseUrl, apiKey: 'dummy-e2e-key-100', model: 'fake-listening-100', temperature: 0.7 }));
    localStorage.setItem('linguaclip_dict_sources', JSON.stringify({ online: false, local: false }));
    window.__ES_E2E_FILL_ONLY__ = true;
    window.__ES_E2E_HTTP_FETCH__ = window.fetch.bind(window);
  }, `http://127.0.0.1:${modelPort}/v1`);

  await page.clickText('视频');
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
  await page.evaluate(() => { window.__ES_E2E_FILL_ONLY__ = true;
    window.__ES_E2E_HTTP_FETCH__ = window.fetch.bind(window); });
  await page.click('button[aria-label="继续模糊"]');
  await page.waitText('这次怎么练');
  await clickInDialog(page, '这次怎么练', '按段从头练');
  await clickInDialog(page, '这次怎么练', '开始练习');
  await page.waitFor('[data-lookup-line]', { timeout: 30000 });

  // 已在词库：一键存，再点同一句返回已有行，数量不变。
  await clickWord(page, 'resilient');
  await page.waitFor('[data-testid=lookup-save-listening]');
  await shot(page, '01-lookup-existing-1280.png');
  await page.setViewport(390, 844, { mobile: true, dpr: 1 });
  assert.equal(await noOverflow(page), true, '390 查词卡不横向溢出');
  await shot(page, '02-lookup-existing-390.png');
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.click('[data-testid=lookup-save-listening]');
  await page.waitText('已存');
  assert.equal((await invoke(page, 'vocab_examples')).length, 1);
  await closePopup(page);
  await clickWord(page, 'resilient');
  await page.click('[data-testid=lookup-save-listening]');
  await page.waitText('这句已存过');
  assert.equal((await invoke(page, 'vocab_examples')).length, 1);
  evidence.checks.existingWordAndDuplicate = true;
  await closePopup(page);

  // 新词：例句未改才带原声；保存后词条详情可播真实视频。
  await clickWord(page, 'candid');
  await page.click('[data-testid=lookup-add-vocab]');
  await page.waitFor('[data-testid=manual-add-form]');
  assert.equal(await page.evaluate(() => document.querySelector('[data-testid=manual-example]').value), LINE);
  await page.waitFor('[data-testid=manual-listening-hint]');
  await page.click('[data-testid=manual-save]');
  await page.waitFor('[data-testid=manual-toast]');
  await page.click('[data-testid=manual-toast-open]');
  await page.waitFor('[data-testid=vocab-entry-dialog] [data-testid=listening-example-play]');
  assert.equal(await page.text('[data-testid=vocab-entry-dialog] [data-testid=example-source]'), '听力原句');
  assert.match(await page.text('[data-testid=vocab-entry-dialog] [data-testid=listening-example-meta]'), /tone\.mp4 · 00:00/);
  await shot(page, '03-entry-listening-1280.png');
  await page.setViewport(390, 844, { mobile: true, dpr: 1 });
  assert.equal(await noOverflow(page), true, '390 词条详情不横向溢出');
  await shot(page, '04-entry-listening-390.png');
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.click('[data-testid=vocab-entry-dialog] [data-testid=listening-example-play]');
  await page.waitUntil('原声 video 落在字幕时间里', `(() => {
    const root = document.querySelector('[data-testid=vocab-entry-dialog]');
    const video = root?.querySelector('video');
    return video && !video.paused && video.currentTime >= 0 && video.currentTime <= 2.8;
  })()`, { timeout: 5000, interval: 30 });
  evidence.checks.newWordAndPlayback = true;
  await page.click('[data-testid=vocab-entry-dialog] button[aria-label="关闭"]');
  await page.waitUntil('词条详情关闭', `!document.querySelector('[data-testid=vocab-entry-dialog]')`);

  // 改过预填文字：不写「我的例句」，仍写 review_definition_example。
  await clickWord(page, 'curious');
  await page.click('[data-testid=lookup-add-vocab]');
  await page.waitFor('[data-testid=manual-listening-hint]');
  const changed = 'A deliberately changed text-only example.';
  await setTextarea(page, '[data-testid=manual-example]', changed);
  await page.waitUntil('原声提示消失', `!document.querySelector('[data-testid=manual-listening-hint]')`);
  await page.click('[data-testid=manual-save]');
  await page.waitFor('[data-testid=manual-toast]');
  const allExamples = await invoke(page, 'vocab_examples');
  assert.equal(allExamples.length, 2, 'curious 不新增我的例句');
  assert.equal(allExamples.some(item => item.wordKey === 'curious'), false);
  const browse = await invoke(page, 'vocab_browse');
  const curious = browse.reviewWords.find(item => item.word === 'curious');
  assert.ok(curious.definitions.some(def => def.examples.some(item => item.sentence === changed)), '改后的文字进入词库例句');
  evidence.checks.changedExampleStaysText = true;

  // 闪卡反面有标签与播放按钮；复习作答中完全没有这些泄题信息。
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 30 });
  await page.click('button[aria-label="回到你的视频列表"]');
  await page.clickText('词库');
  await page.waitFor('[data-testid=due-panel]');
  await page.waitUntil('闪卡按钮可点', `(() => { const b = document.querySelector('[data-testid=due-start]'); return b && !b.disabled; })()`);
  await page.evaluate(() => document.querySelector('[data-testid=due-start]').click());
  await page.waitFor('[data-testid=flash]');
  assert.equal(await page.evaluate(() => !!document.querySelector('[data-testid=flash-examples]')), false);
  await page.click('[data-testid=flash-card]');
  await page.waitFor('[data-testid=flash] [data-testid=listening-example-play]');
  assert.match(await page.text('[data-testid=flash]'), /听力原句/);
  evidence.checks.flashBack = true;
  await page.click('[aria-label="退出闪卡（Esc）"]');
  await page.evaluate(() => document.querySelector('[data-testid=due-recall-start]').click());
  await page.waitFor('[data-testid=recall-screen]');
  const answering = await page.evaluate(() => ({
    text: document.querySelector('[data-testid=recall]').innerText,
    controls: document.querySelectorAll('[data-testid=recall] [data-testid=listening-example-play], [data-testid=recall] [data-testid=listening-example-meta]').length,
  }));
  assert.equal(answering.controls, 0);
  assert.ok(!answering.text.includes('听力原句') && !answering.text.includes('tone.mp4'));
  evidence.checks.recallAnswerHasNoClip = true;
  await page.click('[aria-label="退出复习（Esc）"]');

  // 视频记录改成不存在的路径：句子仍在，按钮置灰并给出本机缺视频提示。
  await page.clickText('查词', { selector: 'button[role=tab]', exact: true });
  await page.waitFor('[data-testid=vocab-list]');
  const clipId = allExamples[0].clip.videoId;
  await breakVideo(page, clipId);
  await openWord(page, 'resilient');
  await page.waitFor('[data-testid=listening-example-play][disabled]');
  assert.equal(await page.evaluate(() => document.querySelector('[data-testid=listening-example-play]').title), '这台设备上没有这段视频');
  assert.equal(await page.evaluate(() => !!document.querySelector('[data-testid=example-sentence]')), true);
  evidence.checks.missingVideoDisabled = true;

  const unexpectedErrors = page.errors.filter(error => error !== 'plugin http not found');
  assert.deepEqual(unexpectedErrors, [], `页面不应有未捕获错误：${unexpectedErrors.join('\n')}`);
  fs.writeFileSync(path.join(out, 'evidence.json'), JSON.stringify(evidence, null, 2), 'utf8');
  passed = true;
  console.log(`listening-example e2e: 通过；证据 ${out}`);
} catch (error) {
  evidence.error = String(error?.stack ?? error);
  if (page) evidence.pageErrors = page.errors;
  fs.writeFileSync(path.join(out, 'evidence.json'), JSON.stringify(evidence, null, 2), 'utf8');
  if (page) await shot(page, '99-failure.png').catch(() => {});
  throw error;
} finally {
  if (session) await stop(runDir).catch(() => {});
  await new Promise(resolve => server.close(resolve));
  if (!passed) process.exitCode = 1;
}
