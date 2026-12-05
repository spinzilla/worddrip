// 124 真实窗口：和 AI 核对笔记识别结果。假模型，不联网。
// 录一批（自己拼的 2 页 PDF）→ 把 residence / resident 改回「近义」模拟认错 →「和 AI 核对这一批」→ 改词族 + 合并规矩
// → 确认、撤销其中一条 → 词条页「问 AI」→「把第 N 页图片发给 AI」。电脑宽和 390 宽各截 AI 小窗。
// 在 app 目录：node dev/e2e/note-check-124.mjs
// 仅使用 D:\tmp\es-e2e 下的隔离数据、WebView 和截图。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect } from './cdp.mjs';
import { start, stop } from './launch.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `124-note-check-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9524;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** 两页的最小 PDF（页上只有一行英文，内容不同即可）。 */
function makePdf(texts) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${texts.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${texts.length} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  texts.forEach((text, i) => {
    const stream = `BT /F1 28 Tf 50 ${700 - i * 120} Td (${text}) Tj ET ${60 + i * 90} 400 120 40 re f`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => { const at = body.length; body += `${i + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

const w = (word, extra = {}) => ({ kind: 'word', word, pos: '', glossZh: '', glossEn: '', senses: [], register: '', role: '', synonyms: [], example: '', tags: [], headwordOnly: false, bbox: null, uncertain: false, reason: '', ...extra });
const rule = text => ({ text, uncertain: false, uncertainReason: '', bbox: null });
const PAGES = [
  { pageType: 'notes', items: [w('residence', { glossZh: '住所', role: '升级词', synonyms: [{ word: 'resident', role: '原说法' }], tags: ['好东西'] }), w('stagnate', { glossZh: '停滞' })], groups: [], fixes: [], rules: [] },
  { pageType: 'essay', items: [], groups: [], fixes: [], rules: [rule('Put clarity first'), rule('Clarity matters more than fancy words')] },
];
const MERGED = 'Put clarity before fancy words';

const dbRows = (session, sql, ...params) => {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'), { readOnly: true });
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
};

const installFake = page => page.evaluate((pages, merged) => {
  localStorage.setItem('linguaclip_ai_config', JSON.stringify({ apiKey: '124-local-test-key', model: '124-fake', baseUrl: 'https://fake.invalid/v1' }));
  localStorage.setItem('es.inbox.mode', 'struct');
  const seen = new Map();
  window.__124_CHATS__ = [];
  const reply = content => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.__ES_E2E_HTTP_FETCH__ = async (_url, init) => {
    const { messages } = JSON.parse(init.body);
    const first = messages[0].content;
    if (typeof first === 'string' && first.startsWith('你在帮一个学生核对')) {
      window.__124_CHATS__.push(messages);
      const last = messages.at(-1).content;
      if (Array.isArray(last)) return reply('图上这一行写的是 residence。');
      if (last.includes('原文是怎么写的')) return reply('只看认出来的文字判断不了，需要看原图。\n```json\n{"changes":[],"needPages":[1]}\n```');
      const group = first.match(/^(g\d+) 近义组：residence/m)?.[1];
      const rules = [...first.matchAll(/^(i\d+) 规矩：/gm)].map(m => m[1]);
      return reply(`我理解成：residence 和 resident 是同一个词根的两种词形，应该算词族；两条规矩说的是同一件事。\n\`\`\`json\n${JSON.stringify({ changes: [
        { type: 'group_kind', group, kind: '词族' },
        { type: 'rule_merge', items: rules, text: merged },
        { type: 'habit', text: '箭头两边同根的一律记成词族' },
        { type: 'item_delete', item: 'i999' },
      ], needPages: [] })}\n\`\`\``);
    }
    if (typeof first === 'string') return reply(JSON.stringify({ items: [] }));
    const url = first.find(part => part.type === 'image_url').image_url.url;
    const key = `${url.length}:${url.slice(-80)}`;
    if (!seen.has(key)) seen.set(key, seen.size);
    return reply(JSON.stringify(pages[Math.min(seen.get(key), pages.length - 1)]));
  };
}, PAGES, MERGED);

const pickPdf = (page, buffer) => page.evaluate(async b64 => {
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const input = document.querySelector('[data-testid=struct-file]');
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes], '124.pdf', { type: 'application/pdf' }));
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}, buffer.toString('base64'));

const noAnim = page => page.evaluate(() => { if (document.getElementById('e2e-no-anim')) return; const s = document.createElement('style'); s.id = 'e2e-no-anim'; s.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}'; document.head.appendChild(s); });
const say = async (page, text) => {
  await page.type('[data-testid=ai-ask-input]', text);
  await page.waitUntil('发送按钮可点', "!document.querySelector('[data-testid=ai-ask-send]').disabled");
  await page.click('[data-testid=ai-ask-send]');
};
const chats = page => page.evaluate(() => window.__124_CHATS__);
const hasImage = messages => messages.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url'));
/** 元素滚到中间后，中心点没有被别的东西盖住。 */
const notCovered = async (page, selector) => {
  const ok = await page.evaluate(s => {
    const element = document.querySelector(s);
    element.scrollIntoView({ block: 'center' });
    const r = element.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return r.right <= window.innerWidth + 1 && r.left >= -1 && (element === hit || element.contains(hit));
  }, selector);
  assert.ok(ok, `${selector} 被挡住或超出屏幕`);
};
const clickIn = async (page, type, button) => {
  const selector = `[data-testid=check-change][data-type=${type}] [data-testid=${button}]`;
  await page.waitUntil(`${type} ${button} 可点`, `!!document.querySelector('${selector}') && !document.querySelector('${selector}').disabled`);
  await notCovered(page, selector);
  await page.click(selector);
};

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

  // 1. 造一批笔记
  await page.clickText(['词库', 'Vocabulary'], { selector: 'header nav button', exact: false });
  await page.clickText('录笔记', { exact: false });
  await page.waitFor('[data-testid=struct-file]', { visible: false });
  await pickPdf(page, makePdf(['residence <- resident', 'Put clarity first']));
  await page.waitUntil('2 页都准备好', "document.querySelectorAll('[data-testid^=struct-page-][data-state]').length === 2", { timeout: 120_000 });
  await page.click('[data-testid=struct-recognize]');
  await page.waitFor('[data-testid=struct-ai-check]', { timeout: 120_000 });
  // 现在的识别代码会自动把同根词拆成词族；直接改库，造出「被存成近义」的旧结果。
  {
    const db = new DatabaseSync(path.join(session.appData, 'vocab.db'));
    try {
      const members = JSON.stringify([{ word: 'residence', word_key: 'residence', register: '', role: '升级词' }, { word: 'resident', word_key: 'resident', register: '', role: '原说法' }]);
      assert.equal(db.prepare("UPDATE word_group SET kind = '近义', members = ? WHERE members LIKE '%resident%'").run(members).changes, 1);
    } finally { db.close(); }
  }
  const groupKind = () => dbRows(session, "SELECT kind FROM word_group WHERE members LIKE '%resident%' AND deleted = 0")[0]?.kind;
  const rules = () => dbRows(session, "SELECT word FROM note_item WHERE kind = 'rule' AND deleted = 0 ORDER BY word").map(r => r.word);
  assert.equal(groupKind(), '近义');
  assert.equal(rules().length, 2);

  // 2. 和 AI 核对这一批
  await page.click('[data-testid=struct-ai-check]');
  await page.waitFor('[data-testid=check-intro]');
  assert.equal((await chats(page)).length, 0, '打开对话不发请求');
  await say(page, 'residence 和 resident 是同根词，两条规矩是一个意思');

  // 3. 假模型回复两个改动（外加一个习惯和一个指向不存在条目的）
  await page.waitFor('[data-testid=check-change][data-type=group_kind]', { timeout: 30_000 });
  assert.equal(await page.evaluate(() => document.querySelectorAll('[data-testid=check-change]').length), 3);
  assert.match(await page.text('[data-testid=check-dropped]'), /1 项/);
  assert.doesNotMatch(await page.text('[data-testid=check-chat]'), /```|needPages/);
  const batchChat = (await chats(page))[0];
  assert.equal(batchChat.length, 1);
  assert.match(batchChat[0].content, /i\d+ 词 residence/);
  assert.match(batchChat[0].content, /i\d+ 词 stagnate/);
  assert.ok(!hasImage(batchChat), '第一问不带图');
  assert.equal(groupKind(), '近义', '确认前库里不动');
  await shot('01-cards-desktop.png');

  // 4. 习惯按钮、确认两条
  await page.evaluate(() => {
    const input = document.querySelector('[data-testid=check-habit-input]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '箭头两边同根的一律记成词族（已编辑）');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await clickIn(page, 'habit', 'check-confirm');
  await page.waitFor('[data-testid=check-change][data-type=habit][data-status=applied]');
  assert.match(await page.text('[data-testid=check-change][data-type=habit]'), /已记成习惯/);
  assert.equal(dbRows(session, "SELECT word FROM note_item WHERE kind = 'habit' AND deleted = 0")[0]?.word, '箭头两边同根的一律记成词族（已编辑）');
  await clickIn(page, 'group_kind', 'check-confirm');
  await page.waitFor('[data-testid=check-change][data-type=group_kind][data-status=applied]');
  assert.equal(groupKind(), '词族');
  await clickIn(page, 'rule_merge', 'check-confirm');
  await page.waitFor('[data-testid=check-change][data-type=rule_merge][data-status=applied]');
  assert.deepEqual(rules(), [MERGED]);
  await shot('02-applied-desktop.png');

  // 5. 撤销其中一条
  await clickIn(page, 'rule_merge', 'check-undo');
  await page.waitFor('[data-testid=check-change][data-type=rule_merge][data-status=undone]');
  assert.deepEqual(rules(), ['Clarity matters more than fancy words', 'Put clarity first']);
  assert.equal(groupKind(), '词族', '只撤销那一条');

  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.waitFor('[data-testid=ai-panel][data-mode=mobile]');
  await notCovered(page, '[data-testid=check-change][data-type=rule_merge] [data-testid=check-confirm]');
  await notCovered(page, '[data-testid=check-change][data-type=group_kind] [data-testid=check-undo]');
  await notCovered(page, '[data-testid=ai-ask-input]');
  assert.equal(await page.evaluate(() => { const list = document.querySelector('[data-testid=ai-task-list]'); return list.scrollWidth <= list.clientWidth + 1; }), true, '390 宽小窗不能横向溢出');
  await page.evaluate(() => document.querySelector('[data-testid=check-reply]').scrollIntoView({ block: 'start' }));
  await shot('03-cards-390.png');
  await page.evaluate(() => document.querySelector('[data-testid=check-change][data-type=rule_merge]').scrollIntoView({ block: 'center' }));
  await shot('04-cards-buttons-390.png');
  await page.click('[data-testid=ai-close]');
  await page.setViewport(1440, 900, { mobile: false, dpr: 1 });

  // 6. 词条页「问 AI」
  await page.clickText(['词库', 'Vocabulary'], { selector: 'header nav button', exact: false });
  await page.clickText(['查词库', '词库', '浏览'], { selector: '[role=tab]', exact: false }).catch(() => {});
  await page.waitFor('[data-testid=vocab-search]', { timeout: 60_000 });
  await page.type('[data-testid=vocab-search]', 'residence');
  await page.waitFor('[data-testid=vocab-list] [data-word-key="w:residence"]');
  await page.click('[data-testid=vocab-list] [data-word-key="w:residence"]');
  await page.waitFor('[data-testid=note-ask-ai]');
  await page.click('[data-testid=note-ask-ai]');
  await page.waitFor('[data-testid=check-intro]');
  assert.match(await page.text('[data-testid=check-intro]'), /residence/);
  await say(page, '这个词原文是怎么写的');
  await page.waitFor('[data-testid=check-send-page]', { timeout: 30_000 });
  const wordChat = (await chats(page)).at(-1);
  const context = wordChat[0].content.split('学生在词库里看到的这一条笔记')[1];
  assert.match(context, /i1 词 residence/);
  assert.match(context, /g1 词族组：residence \/ resident/);
  assert.doesNotMatch(context, /stagnate|规矩/, '词库入口只带这一条和它的组');
  assert.ok((await chats(page)).every(messages => !hasImage(messages)), '点按钮之前没有任何请求带图');
  assert.match(await page.text('[data-testid=check-send-page]'), /把第 1 页图片发给 AI/);
  await shot('05-need-page-desktop.png');
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  await page.waitFor('[data-testid=ai-panel][data-mode=mobile]');
  await notCovered(page, '[data-testid=check-send-page]');
  await notCovered(page, '[data-testid=ai-ask-input]');
  await shot('06-need-page-390.png');

  // 7. 把图发给 AI
  const before = (await chats(page)).length;
  await page.click('[data-testid=check-send-page]');
  await page.waitUntil('带图请求', `window.__124_CHATS__.length === ${before + 1}`, { timeout: 30_000 });
  const withImage = (await chats(page)).at(-1);
  assert.ok(hasImage([withImage.at(-1)]), '这一问应带图');
  assert.match(withImage.at(-1).content.find(p => p.type === 'image_url').image_url.url, /^data:image\/jpeg;base64,/);
  assert.ok(!hasImage(withImage.slice(0, -1)));
  await page.waitUntil('看图回复', "document.querySelector('[data-testid=check-chat]').innerText.includes('图上这一行写的是')", { timeout: 30_000 });
  // 接着追问：历史里的图不重发
  await say(page, '知道了');
  await page.waitUntil('追问请求', `window.__124_CHATS__.length === ${before + 2}`, { timeout: 30_000 });
  assert.ok(!hasImage((await chats(page)).at(-1)), '之后的追问不重发图片');
  await page.waitUntil('追问回完', "!document.querySelector('[data-testid=ai-stop]')", { timeout: 30_000 });
  await shot('07-after-image-390.png');

  console.log(`124 真实窗口回归通过；截图：${out}`);
} catch (error) {
  failure = error;
  console.error('124 真实窗口回归失败：', error);
  if (page) await page.screenshot(path.join(out, '99-failure.png')).catch(() => {});
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => {
    failure ||= error;
    process.exitCode = 1;
    console.error('停止隔离窗口失败：', error.message);
  });
  fs.writeFileSync(path.join(out, 'note-check-124-summary.json'), JSON.stringify({ passed: !failure, failure: failure?.message ?? null, screenshots }, null, 2));
}
