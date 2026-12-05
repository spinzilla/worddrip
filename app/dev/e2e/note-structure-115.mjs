// 115 真实窗口：录入笔记保留结构。导入 D:\tmp\es-notes\12.3.pdf（3 页：封面 + 2 页笔记），假视觉模型。
// 断言：封面被跳过、汇总文案出现、拿不准的条目改字后确认、看原笔记能框出位置、整批撤回后这批条目全部消失；1280 和 390 各截一张。
// 在 app 目录：node dev/e2e/note-structure-115.mjs
// 只用 D:\tmp\es-e2e 下的隔离数据、WebView 和截图；只读 D:\tmp\es-notes\12.3.pdf（用户私人笔记，不进仓库）；假模型在页面里替换 fetch，不联网。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect } from './cdp.mjs';
import { start, stop } from './launch.mjs';

const PDF = 'D:\\tmp\\es-notes\\12.3.pdf';
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `115-note-structure-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9515;

// 假模型：按「第几个见到的页面」返回——第 1 个是封面，第 2、3 个是笔记（页是并发识别的，但请求按页序发出）。
const COVER = { pageType: 'cover', items: [], groups: [] };
const w = (word, extra = {}) => ({ kind: 'word', word, pos: '', glossZh: '', glossEn: '', senses: [], register: '', synonyms: [], example: '', tags: [], headwordOnly: false, bbox: null, uncertain: false, reason: '', ...extra });
const PAGE2 = {
  pageType: 'notes',
  items: [
    w('intriguing', { pos: 'adj', glossZh: '有趣的', register: '中性', role: '升级词', synonyms: [{ word: 'curious', register: '中性', role: '原说法' }], bbox: [0.05, 0.1, 0.5, 0.06] }),
    w('stagnate', { pos: 'v', glossZh: '停滞', register: '正式' }),
    w('intuitiv', { pos: 'adj', glossZh: '直觉的', uncertain: true, reason: '最后一个字母看不清', synonyms: [{ word: 'instinctive' }], bbox: [0.1, 0.4, 0.4, 0.05] }),
    w('layout', { pos: 'n', glossZh: '布局', register: '中性', tags: ['#期末语料收集'] }),
    w('fulfil', { headwordOnly: true }),
  ],
  groups: [
    { kind: '同形', members: [{ word: 'dedicate', register: '' }, { word: 'dictate', register: '' }, { word: 'detect', register: '' }], diffNote: '', uncertain: false, reason: '' },
    { kind: '易混', members: [{ word: 'bulky', register: '' }, { word: 'chunky', register: '' }], diffNote: '', uncertain: false, reason: '' },
  ],
};
const PAGE3 = {
  pageType: 'notes',
  items: [
    w('cease', { glossZh: '停止', role: '升级词', synonyms: [{ word: 'stop', role: '原说法' }, { word: 'end', role: '原说法' }], tags: ['好东西'] }),
    w('residence', { role: '升级词', synonyms: [{ word: 'resident', role: '原说法' }] }),
    w('commission', { senses: [{ glossZh: '委员会', glossEn: '', example: '' }, { glossZh: '佣金', glossEn: '', example: '' }, { glossZh: '委托', glossEn: '', example: '' }] }),
    w('变迁词汇', { kind: 'table', example: '拆掉新修\n面积大小\n保持不变' }),
  ],
  groups: [],
};

function dbRows(session, sql, ...params) {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'), { readOnly: true });
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
}

async function setFakeModel(page) {
  await page.evaluate((pages) => {
    localStorage.setItem('linguaclip_ai_config', JSON.stringify({ apiKey: '115-local-test-key', model: '115-fake-vision', baseUrl: 'https://fake.invalid/v1' }));
    localStorage.setItem('es.inbox.mode', 'struct');
    const seen = new Map();
    window.__115_REQUESTS__ = 0;
    window.__ES_E2E_HTTP_FETCH__ = async (_url, init) => {
      const body = JSON.parse(init.body);
      // 116：录完会自动发一次纯文字的批量替换提醒请求，单独记下来回话。
      if (typeof body.messages[0].content === 'string') {
        const prompt = body.messages[0].content;
        (window.__116_TIP_PROMPTS__ ||= []).push(prompt);
        const items = JSON.parse(prompt.slice(prompt.lastIndexOf('Items:\n') + 7));
        const tips = items.map(({ id }) => ({ id, usage_tip: '后接 to do 或名词', synonyms: ['halt'] }));
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items: tips }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      const url = body.messages[0].content.find(part => part.type === 'image_url').image_url.url;
      const key = `${url.length}:${url.slice(-80)}`;
      if (!seen.has(key)) seen.set(key, seen.size);
      window.__115_REQUESTS__++;
      const reply = pages[Math.min(seen.get(key), pages.length - 1)];
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
  }, [COVER, PAGE2, PAGE3]);
}

const pickPdf = (page, buffer) => page.evaluate(async b64 => {
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const input = document.querySelector('[data-testid=struct-file]');
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes], '12.3.pdf', { type: 'application/pdf' }));
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}, buffer.toString('base64'));

const setInput = (page, selector, value) => page.evaluate((sel, val) => {
  const input = document.querySelector(sel);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, val);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}, selector, value);

fs.mkdirSync(out, { recursive: true });
let session;
let page;
let failure;
const checks = {};
const screenshots = [];
const shot = async name => { await page.screenshot(path.join(out, name)); screenshots.push(name); };

try {
  assert.ok(fs.existsSync(PDF), `找不到 ${PDF}（用户私人笔记，放在这里只读用）`);
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  await setFakeModel(page);
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });

  await page.clickText(['词库', 'Vocabulary'], { selector: 'header nav button', exact: false });
  await page.clickText('录笔记', { exact: false });
  await page.waitFor('[data-testid=struct-file]', { visible: false });

  await pickPdf(page, fs.readFileSync(PDF));
  await page.waitUntil('3 页都准备好', "document.querySelectorAll('[data-testid^=struct-page-][data-state]').length === 3", { timeout: 120_000 });
  await page.click('[data-testid=struct-recognize]');
  await page.waitFor('[data-testid=struct-summary]', { timeout: 120_000 });

  // 1. 汇总文案
  const summary = await page.text('[data-testid=struct-summary-text]');
  checks.summary = summary;
  assert.match(summary, /入库 \d+ 条（进复习 \d+ 条，冷库 \d+ 条），关系 \d+ 组，表格 \d+ 张；有 1 条需要你看一下/, summary);

  // 2. 封面被跳过：库里没有来自第 1 页的内容
  const fromCover = dbRows(session, "SELECT word FROM note_item WHERE source_label LIKE '%第 1 页%'");
  assert.equal(fromCover.length, 0, '封面不应录入任何条目');
  const words = dbRows(session, "SELECT word_key, headword_only, source_label, source_page FROM note_item WHERE deleted = 0").map(row => row.word_key);
  for (const word of ['intriguing', 'stagnate', 'layout', 'fulfil', 'cease', 'residence', 'commission', '变迁词汇']) assert.ok(words.includes(word), `库里应有 ${word}：${words}`);
  assert.ok(!words.includes('intuitiv') && !words.includes('intuitive'), '拿不准的条目确认前不应入库');
  checks.autoWords = words;

  // 3. 入库规则：标签决定进复习 / 冷库；近义组；只有词头
  const status = word => dbRows(session, 'SELECT status FROM review_word WHERE word_norm = ? AND deleted = 0', word)[0]?.status;
  assert.equal(status('layout'), '🌱待考察');
  assert.equal(status('cease'), '🌱待考察');
  assert.equal(status('stagnate'), '🧊冷库');
  assert.equal(dbRows(session, "SELECT headword_only FROM note_item WHERE word_key = 'fulfil'")[0].headword_only, 1);
  assert.equal(dbRows(session, "SELECT COUNT(*) AS n FROM review_word WHERE word_norm = '变迁词汇'")[0].n, 0, '表格不进复习');
  const kinds = dbRows(session, 'SELECT kind, members FROM word_group WHERE deleted = 0').map(row => row.kind).sort();
  assert.deepEqual(kinds, ['同形', '易混', '近义', '近义', '词族'].sort(), '同根的 residence / resident 应成词族');
  const rolesOf = word => dbRows(session, "SELECT members FROM word_group WHERE kind = '近义' AND deleted = 0").map(row => JSON.parse(row.members))
    .find(list => list.some(m => m.word === word))?.map(m => m.role);
  assert.deepEqual(rolesOf('cease'), ['升级词', '原说法', '原说法'], 'role 应随组入库');
  assert.equal(JSON.parse(dbRows(session, "SELECT senses FROM note_item WHERE word_key = 'commission'")[0].senses).length, 3);
  const pageFile = dbRows(session, "SELECT source_page FROM note_item WHERE word_key = 'layout'")[0].source_page;
  assert.ok(pageFile.endsWith('.jpg') && fs.existsSync(path.join(session.appData, 'note-pages', pageFile)), `原图应存在本机 note-pages：${pageFile}`);

  // 116：导入完成后对「升级词且有原说法」的词自动发一次批量请求，结果写进库
  await page.waitUntil('自动替换提醒请求', "(window.__116_TIP_PROMPTS__?.length ?? 0) > 0", { timeout: 30_000 });
  for (let i = 0; i < 50 && !dbRows(session, "SELECT usage_tip FROM note_item WHERE word_key = 'cease'")[0]?.usage_tip; i++) await new Promise(r => setTimeout(r, 200));
  assert.equal(dbRows(session, "SELECT usage_tip FROM note_item WHERE word_key = 'cease'")[0].usage_tip, '后接 to do 或名词');
  assert.equal(await page.evaluate(() => window.__116_TIP_PROMPTS__.length), 1, '导入后只发 1 次批量请求');
  checks.autoTip = true;

  // 4. 只有词头单独一节；表格 / 作文提示
  assert.match(await page.text('[data-testid=struct-headword-list]'), /fulfil/);
  await shot('01-struct-result-1280.png');

  // 5. 看原笔记：打开原图并框出位置
  await page.click('[data-testid=struct-review-source-0]');
  await page.waitFor('[data-testid=struct-viewer-img]', { timeout: 30_000 });
  await page.waitFor('[data-testid=struct-viewer-box]');
  const box = await page.evaluate(() => {
    const img = document.querySelector('[data-testid=struct-viewer-img]').getBoundingClientRect();
    const rect = document.querySelector('[data-testid=struct-viewer-box]').getBoundingClientRect();
    return { imgW: img.width, rectW: rect.width, rectInside: rect.left >= img.left - 1 && rect.right <= img.right + 1 && rect.top >= img.top - 1 && rect.bottom <= img.bottom + 1 };
  });
  assert.ok(box.rectInside && box.rectW > 10 && box.rectW < box.imgW, `位置框应落在原图内：${JSON.stringify(box)}`);
  checks.viewerBox = box;
  await shot('02-struct-viewer-1280.png');
  await page.click('[data-testid=struct-viewer-close]');
  await page.waitUntil('看原笔记关闭', "!document.querySelector('[data-testid=struct-viewer]')");

  // 6. 拿不准的条目：改字后确认
  assert.match(await page.text('[data-testid=struct-review-reason-0]'), /最后一个字母看不清/);
  await setInput(page, '[data-testid=struct-review-word-0]', 'intuitive');
  // 123：需要你看一下里能改近义组成员的 role
  const setRole = (m, value) => page.evaluate((sel, val) => {
    const select = document.querySelector(sel);
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, val);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, `[data-testid=struct-review-role-0-0-${m}]`, value);
  await setRole(0, '升级词');
  await setRole(1, '原说法');
  assert.doesNotMatch(await page.text('[data-testid=struct-review]'), /正式/);
  await page.evaluate(() => document.querySelector('[data-testid=struct-review]').scrollIntoView({ block: 'start' }));
  await shot('06-struct-review-roles-1280.png');
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.evaluate(() => document.querySelector('[data-testid=struct-review]').scrollIntoView({ block: 'start' }));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, '390 宽改分工不能横向溢出');
  await shot('07-struct-review-roles-390.png');
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.click('[data-testid=struct-review-confirm-0]');
  await page.waitFor('[data-testid=struct-review-done-0]', { timeout: 30_000 });
  const confirmed = dbRows(session, "SELECT word_key, batch_id FROM note_item WHERE word_key LIKE 'intuitiv%' AND deleted = 0");
  assert.deepEqual(confirmed.map(row => row.word_key), ['intuitive'], '改字后应以改过的拼写入库');
  assert.deepEqual(rolesOf('intuitive'), ['升级词', '原说法'], '改过的词和分工应一起入库');
  const batchIds = new Set(dbRows(session, 'SELECT DISTINCT batch_id FROM note_item WHERE deleted = 0').map(row => row.batch_id));
  assert.equal(batchIds.size, 1, '确认的条目应和自动入库同一批（撤回时一起撤）');
  assert.match(await page.text('[data-testid=struct-summary-text]'), /没有需要你看的条目/);
  await shot('03-struct-confirmed-1280.png');

  // 7. 手机宽度截图
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.evaluate(() => document.querySelector('[data-testid=struct-summary]').scrollIntoView({ block: 'start' }));
  await shot('04-struct-result-390.png');
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });

  // 8. 整批撤回：这批条目、关系组、新建的复习词全部消失
  const before = dbRows(session, "SELECT COUNT(*) AS n FROM review_word WHERE source LIKE '笔记%' AND deleted = 0")[0].n;
  assert.ok(before > 0, '撤回前应有笔记来源的复习词');
  await page.evaluate(() => document.querySelector('[data-testid=struct-undo]').scrollIntoView({ block: 'center' }));
  await page.click('[data-testid=struct-undo]');
  await page.waitUntil('撤回完成', "document.querySelector('[data-testid=struct-summary-text]')?.innerText.includes('已撤回')", { timeout: 30_000 });
  assert.equal(dbRows(session, 'SELECT COUNT(*) AS n FROM note_item WHERE deleted = 0')[0].n, 0);
  assert.equal(dbRows(session, 'SELECT COUNT(*) AS n FROM word_group WHERE deleted = 0')[0].n, 0);
  assert.equal(dbRows(session, "SELECT COUNT(*) AS n FROM review_word WHERE source LIKE '笔记%' AND deleted = 0")[0].n, 0);
  assert.equal(await page.evaluate(() => !!document.querySelector('[data-testid=struct-undo]')), false, '撤回后不再显示撤回按钮');
  await shot('05-struct-undone-1280.png');

  // 9. 重新选择后再录一次（幂等）：撤回过的可以重新入库
  console.log(`115 真实窗口回归通过：汇总文案、封面跳过、标签分流、近义/易混/同形、看原笔记框位置、改字确认、整批撤回；截图：${out}`);
  fs.writeFileSync(path.join(out, 'note-structure-115-result.json'), JSON.stringify({ passed: true, checks }, null, 2));
} catch (error) {
  failure = error;
  console.error('115 真实窗口回归失败：', error);
  if (page) await page.screenshot(path.join(out, '99-failure.png')).catch(() => {});
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => {
    failure ||= error;
    process.exitCode = 1;
    console.error('停止隔离窗口失败：', error.message);
  });
  fs.writeFileSync(path.join(out, 'note-structure-115-summary.json'), JSON.stringify({ passed: !failure, failure: failure?.message ?? null, checks, screenshots }, null, 2));
}
