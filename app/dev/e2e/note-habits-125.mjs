import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect } from './cdp.mjs';
import { start, stop } from './launch.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `125-note-habits-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9525;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const EDITED = '箭头两边是同根词时，你记成词族，不算近义。';
const REWRITTEN = '树状图根上的词，你记成升级词。';
const MANUAL = '圈在一起的拼写相近词，你记成同形。';

function makePdf(text) {
  const stream = `BT /F1 28 Tf 50 700 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R] /Count 1 >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => { const at = body.length; body += `${i + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const xref = body.length;
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

const word = value => ({ kind: 'word', word: value, pos: '', glossZh: '测试释义', glossEn: '', senses: [], register: '', role: '', synonyms: [], example: '', tags: [], headwordOnly: false, bbox: null, uncertain: false, reason: '' });
const installFake = page => page.evaluate(edited => {
  localStorage.setItem('linguaclip_ai_config', JSON.stringify({ apiKey: '125-local-test-key', model: '125-fake', baseUrl: 'https://fake.invalid/v1' }));
  localStorage.setItem('es.inbox.mode', 'struct');
  window.__125_RECOGNIZE_PROMPTS__ = [];
  let recognition = 0;
  const word = value => ({ kind: 'word', word: value, pos: '', glossZh: '测试释义', glossEn: '', senses: [], register: '', role: '', synonyms: [], example: '', tags: [], headwordOnly: false, bbox: null, uncertain: false, reason: '' });
  const reply = content => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.__ES_E2E_HTTP_FETCH__ = async (_url, init) => {
    const { messages } = JSON.parse(init.body);
    const first = messages[0].content;
    if (typeof first === 'string' && first.startsWith('你在帮一个学生核对')) {
      return reply(`这是以后都适用的理解。\n\`\`\`json\n${JSON.stringify({ changes: [{ type: 'habit', text: '箭头两边同根的一律记成词族' }], needPages: [] })}\n\`\`\``);
    }
    if (typeof first === 'string') return reply(JSON.stringify({ items: [] }));
    const prompt = first.find(part => part.type === 'text')?.text ?? '';
    window.__125_RECOGNIZE_PROMPTS__.push(prompt);
    recognition += 1;
    return reply(JSON.stringify(recognition === 1
      ? { pageType: 'notes', items: [word('alpha')], groups: [], fixes: [], rules: [] }
      : { pageType: 'notes', items: [word('beta')], groups: [], fixes: [], rules: [] }));
  };
}, EDITED);

const pickPdf = (page, name) => page.evaluate(async b64 => {
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const input = document.querySelector('[data-testid=struct-file]');
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes], name, { type: 'application/pdf' }));
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}, makePdf(name.endsWith('125a.pdf') ? 'alpha' : 'beta').toString('base64'));
const setInput = (page, selector, value) => page.evaluate((sel, next) => {
  const input = document.querySelector(sel);
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, next);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}, selector, value);
const habits = session => {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'), { readOnly: true });
  try { return db.prepare("SELECT word, deleted FROM note_item WHERE kind = 'habit' ORDER BY created_at, rowid").all(); } finally { db.close(); }
};
const notCovered = async (page, selector) => {
  const ok = await page.evaluate(s => {
    const element = document.querySelector(s);
    element.scrollIntoView({ block: 'center' });
    const r = element.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return r.right <= innerWidth + 1 && r.left >= -1 && (element === hit || element.contains(hit));
  }, selector);
  assert.ok(ok, `${selector} 被挡住或超出屏幕`);
};
const noAnim = page => page.evaluate(() => {
  if (document.getElementById('e2e-no-anim')) return;
  const style = document.createElement('style'); style.id = 'e2e-no-anim'; style.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}'; document.head.appendChild(style);
});

fs.mkdirSync(out, { recursive: true });
let session;
let page;
let failure;
const screenshots = [];
const shot = async name => { await noAnim(page); await sleep(400); await page.screenshot(path.join(out, name), { full: false }); screenshots.push(name); };
try {
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  await installFake(page);
  await page.setViewport(1440, 900, { mobile: false, dpr: 1 });
  await page.clickText(['词库', 'Vocabulary'], { selector: 'header nav button', exact: false });
  await page.clickText('录笔记', { exact: false });
  await page.waitFor('[data-testid=struct-file]', { visible: false });
  await pickPdf(page, '125a.pdf');
  await page.waitFor('[data-testid=struct-page-0][data-state=pending]', { timeout: 120_000 });
  await page.click('[data-testid=struct-recognize]');
  await page.waitFor('[data-testid=struct-ai-check]', { timeout: 120_000 });
  assert.equal(await page.evaluate(() => window.__125_RECOGNIZE_PROMPTS__[0].includes('学生自己说明过的记笔记习惯')), false, '没有习惯时不加段落');

  await page.click('[data-testid=struct-ai-check]');
  await page.waitFor('[data-testid=check-intro]');
  await page.type('[data-testid=ai-ask-input]', '以后同根词都按词族理解');
  await page.click('[data-testid=ai-ask-send]');
  await page.waitFor('[data-testid=check-change][data-type=habit]');
  await setInput(page, '[data-testid=check-habit-input]', EDITED);
  await page.click('[data-testid=check-change][data-type=habit] [data-testid=check-confirm]');
  await page.waitFor('[data-testid=check-change][data-type=habit][data-status=applied]');
  assert.match(await page.text('[data-testid=check-change][data-type=habit]'), /已记成习惯/);
  assert.deepEqual(habits(session).map(row => row.word), [EDITED]);
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.click('[data-testid=ai-close]');
  await page.setViewport(1440, 900, { mobile: false, dpr: 1 });

  await page.clickText(['笔记', 'Notes'], { selector: 'header nav button', exact: false });
  await page.click('[data-testid=home-habits]');
  await page.waitFor('[data-testid=habit-row]');
  assert.equal(await page.evaluate(() => document.querySelector('[data-testid=habit-text]').value), EDITED);
  await setInput(page, '[data-testid=habit-text]', REWRITTEN);
  await page.click('[data-testid=habit-save]');
  for (let i = 0; i < 50 && habits(session).find(row => !row.deleted)?.word !== REWRITTEN; i++) await sleep(100);
  assert.deepEqual(habits(session).filter(row => !row.deleted).map(row => row.word), [REWRITTEN]);
  await shot('01-habits-desktop.png');

  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await notCovered(page, '[data-testid=habit-text]');
  await notCovered(page, '[data-testid=habit-delete]');
  assert.equal(await page.evaluate(() => { const dialog = document.querySelector('[data-testid=habit-dialog]'); return dialog.scrollWidth <= innerWidth + 1; }), true, '390 宽清单不能横向溢出');
  await shot('02-habits-390.png');
  await page.click('[data-testid=habit-delete]');
  await page.waitFor('[data-testid=habit-empty]');
  assert.equal(habits(session)[0].deleted, 1, '界面删除是软删除');
  await setInput(page, '[data-testid=habit-new-text]', MANUAL);
  await page.click('[data-testid=habit-add]');
  await page.waitFor('[data-testid=habit-row]');
  assert.equal(await page.evaluate(() => document.querySelector('[data-testid=habit-text]').value), MANUAL);
  await shot('03-habits-added-390.png');
  await page.click('[data-testid=habit-close]');
  await page.setViewport(1440, 900, { mobile: false, dpr: 1 });

  await page.click('[data-testid=home-record]');
  await page.waitFor('[data-testid=struct-file]', { visible: false });
  if (await page.evaluate(() => !!document.querySelector('[data-testid=struct-reset]'))) await page.click('[data-testid=struct-reset]');
  await page.waitUntil('习惯条数刷新', "document.querySelector('[data-testid=struct-habits]')?.textContent.includes('1 条')");
  assert.match(await page.text('[data-testid=struct-habits]'), /1 条/);
  await pickPdf(page, '125b.pdf');
  await page.waitFor('[data-testid=struct-page-0][data-state=pending]', { timeout: 120_000 });
  await page.click('[data-testid=struct-recognize]');
  await page.waitFor('[data-testid=struct-summary]', { timeout: 120_000 });
  const prompts = await page.evaluate(() => window.__125_RECOGNIZE_PROMPTS__);
  assert.match(prompts.at(-1), /学生自己说明过的记笔记习惯/);
  assert.match(prompts.at(-1), new RegExp(`1\\. ${MANUAL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.ok(!prompts.at(-1).includes(REWRITTEN), '已删除的习惯不再发给模型');
  assert.equal(page.errors.length, 0, `页面无未捕获错误：${page.errors.join('\n')}`);
  console.log(`125 记笔记习惯真实窗口通过；截图：${out}`);
} catch (error) {
  failure = error;
  console.error('125 记笔记习惯真实窗口失败：', error);
  if (page?.errors.length) console.error('页面错误：', page.errors);
  if (page) await page.screenshot(path.join(out, '99-failure.png')).catch(() => {});
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => { failure ||= error; process.exitCode = 1; console.error('停止隔离窗口失败：', error.message); });
  fs.writeFileSync(path.join(out, 'note-habits-125-summary.json'), JSON.stringify({ passed: !failure, failure: failure?.message ?? null, screenshots }, null, 2));
}
