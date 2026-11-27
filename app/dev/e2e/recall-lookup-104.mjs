// 104 真实窗口：首考作答中点非答案词，查词卡有「加入词库」，存进去的释义是没打码的原文；
// 已在词库显示「已在词库」；点答案词不弹卡；查词失败时给人话。
// 在 app 目录：node dev/e2e/recall-lookup-104.mjs
// 仅使用 D:\tmp\es-e2e 下的隔离数据、WebView 和截图；假模型在页面里替换 fetch，不联网。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect } from './cdp.mjs';
import { start, stop } from './launch.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `104-recall-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9504;

// 夹具：两个待首考新词 + 一个已在词库的词（setbacks）。
const NEW_WORDS = ['resilient', 'steadfast'];
const TARGET = 'resilient';
// 题面英文释义：含一个不在词库的词（recover）、一个已在词库的词（setbacks），也含答案词本身（会被打码）。
const MEANING = { resilient: 'able to recover quickly after setbacks; a resilient person bounces back', steadfast: 'firmly loyal and not changing' };
const CHINESE = { resilient: '有韧性的；能很快恢复的', steadfast: '坚定的；忠贞的' };
// 假模型给「查词」返回的释义（原文，含答案词 resilient，用来检查存进词库的是没打码的原文）。
const DEFS = {
  recover: { definition: '恢复；回到原来的状态，比如 resilient 的人能很快恢复', partOfSpeech: 'v.' },
  setbacks: { definition: '挫折；倒退', partOfSpeech: 'n.' },
  bounces: { definition: '弹回；迅速恢复', partOfSpeech: 'v.' },
};
const RECOVER_RAW = DEFS.recover.definition;
const MASK = '___';

const ymd = offsetDays => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function seedRows(session) {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'));
  const today = ymd(0);
  const issue = `${new Date().getMonth() + 1}.${new Date().getDate()}`;
  try {
    const insert = db.prepare(`
      INSERT INTO review_word
        (id, ord, line, raw, word, word_norm, issue, added_at, status, level, due, note,
         imported_at, updated_at, deleted, source, verification_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '104 隔离回归', '未查证')
    `);
    const define = db.prepare(`
      INSERT INTO review_definition (word_id, source_file, source_line, pos, english, chinese)
      VALUES (?, '104-isolated-test.md', ?, 'adj.', ?, ?)
    `);
    db.exec('BEGIN IMMEDIATE');
    try {
      NEW_WORDS.forEach((word, i) => {
        const id = `rv:104-${word}`;
        insert.run(id, i + 1, 5 + i, `| ${word} | ${issue} | ${today} | 🌱待考察 | — | |`, word, word, issue, today, '🌱待考察', null, '', '', today, today);
        define.run(id, 5 + i, MEANING[word], CHINESE[word]);
      });
      // 已在词库的词：已掌握（L5），不会再进首考。
      insert.run('rv:104-setbacks', 9, 9, '| setbacks | | | L5 | | |', 'setbacks', 'setbacks', issue, today, 'L5', 5, ymd(60), '', today, today);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally { db.close(); }
}

function readVocab(session, word) {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'), { readOnly: true });
  try {
    return db.prepare(`
      SELECT rw.word, rw.source, rw.status, rd.pos, rd.english, rd.chinese
      FROM review_word rw LEFT JOIN review_definition rd ON rd.word_id = rw.id
      WHERE rw.word_norm = ? AND rw.deleted = 0
      ORDER BY rw.id
    `).get(word.toLowerCase()) ?? null;
  } finally { db.close(); }
}

// 假模型：出题（带 Items: 标记）给固定英文释义之外的题；查词（Define the word）按表返回；坏模式返回非 JSON。
async function setFakeModel(page) {
  await page.evaluate((defs, newWords) => {
    localStorage.setItem('linguaclip_ai_config', JSON.stringify({
      apiKey: '104-local-test-key', model: '104-fake-model', baseUrl: 'https://fake.invalid/v1',
    }));
    window.__ES_E2E_FILL_ONLY__ = true;
    window.__104_MODE__ = 'ok';
    window.__ES_E2E_HTTP_FETCH__ = async (_url, init) => {
      const reply = content => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      const prompt = JSON.parse(init.body).messages[0].content;
      const marker = 'Items:\n';
      const at = prompt.lastIndexOf(marker);
      if (at >= 0) {
        const items = JSON.parse(prompt.slice(at + marker.length));
        return reply(JSON.stringify({
          questions: items.map(({ id, target }) => ({
            id, meaning: 'unused',
            sentence: `After repeated setbacks, the team proved [[${target}]] enough to continue.`,
          })),
        }));
      }
      if (window.__104_MODE__ === 'network') throw new Error('simulated network failure');
      if (window.__104_MODE__ === 'malformed') return reply('抱歉，我这次没法按格式回答。');
      const m = prompt.match(/Define the word "([^"]+)"/);
      if (!m) throw new Error(`假模型读不到查词请求：${prompt.slice(0, 80)}`);
      const word = m[1];
      if (window.__104_MODE__ === 'not-found') return reply(JSON.stringify({ word, definition: '', partOfSpeech: '' }));
      if (window.__104_MODE__ === 'missing-definition') return reply(JSON.stringify({ word, partOfSpeech: '' }));
      const hit = defs[word];
      if (!hit) return reply(JSON.stringify({ word, definition: `${word} 的释义`, partOfSpeech: 'n.' }));
      return reply(JSON.stringify({ word, definition: hit.definition, partOfSpeech: hit.partOfSpeech }));
    };
  }, DEFS, NEW_WORDS);
}

// 题面英文释义里某个词的屏幕中心（真实鼠标点击用）。
const wordCenter = (page, word) => page.evaluate(w => {
  const root = document.querySelector('[data-testid=recall-meaning]');
  if (!root) return null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const i = node.data.indexOf(w);
    if (i < 0) continue;
    const range = document.createRange();
    range.setStart(node, i);
    range.setEnd(node, i + w.length);
    const box = range.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }
  return null;
}, word);

async function clickMeaningWord(page, word) {
  const at = await wordCenter(page, word);
  if (!at) throw new Error(`题面英文释义里找不到「${word}」`);
  await page.mouseClick(at.x, at.y);
}

const closeCard = page => page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
const cardText = page => page.evaluate(() => document.querySelector('[data-definition-popup]')?.innerText ?? '');

fs.mkdirSync(out, { recursive: true });
let session;
let page;
let failure;
const checks = {};
const screenshots = [];
const shot = async name => { await page.screenshot(path.join(out, name)); screenshots.push(name); };

try {
  // 先由当前应用建隔离库，停掉后写入夹具，再启动。
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  page.close(); page = null;
  await stop(session.runDir);
  seedRows(session);

  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  await setFakeModel(page);
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });

  // 进首考：词库页 → 新词首考 → 跳过预习 → 开始作答。
  await page.clickText(['词库', 'Vocabulary'], { selector: 'header nav button', exact: false });
  await page.waitFor('[data-testid=first-test-panel]');
  await page.waitUntil('待首考数量显示 2', "document.querySelector('[data-testid=seed-count]')?.innerText.includes('2')", { timeout: 30_000 });
  await page.click('[data-testid=first-test-start]');
  await page.waitFor('[data-testid=first-test-preview]', { timeout: 30_000 }).catch(() => {});
  if (await page.evaluate(() => !!document.querySelector('[data-testid=first-preview-skip]'))) await page.click('[data-testid=first-preview-skip]');
  await page.waitFor('[data-testid=recall-question]', { timeout: 90_000 });
  await page.waitUntil('待做题准备结束', "!document.querySelector('[data-testid=recall-preparing]')", { timeout: 90_000 });
  await page.waitUntil('题面释义是 resilient 那题', `(document.querySelector('[data-testid=recall-meaning]')?.innerText ?? '').includes('recover')`, { timeout: 30_000 });

  // 1. 答案词在题面里被打码，原文不出现。
  const meaningText = await page.evaluate(() => document.querySelector('[data-testid=recall-meaning]').innerText);
  assert.ok(!meaningText.includes(TARGET), `题面释义泄露答案词：${meaningText}`);
  assert.ok(meaningText.includes(MASK), `题面释义里答案词应打码：${meaningText}`);
  checks.maskedMeaning = meaningText;

  // 2. 作答中点答案词（打码后的位置）：不弹查词卡。
  await page.evaluate(() => document.querySelector('[data-testid=recall-meaning]').scrollIntoView({ block: 'center' }));
  await clickMeaningWord(page, MASK);
  await sleep(600);
  assert.equal(await cardText(page), '', '点答案词位置不应弹查词卡');
  checks.blockedWordNoCard = true;

  // 3. 作答中点不在词库的词 recover：有「加入词库」，点了进入预填表单。
  await clickMeaningWord(page, 'recover');
  await page.waitFor('[data-testid=lookup-add-vocab]', { timeout: 30_000 });
  await page.waitUntil('查词释义出来', "document.querySelector('[data-testid=lookup-add-vocab]') && !document.querySelector('[data-testid=lookup-add-vocab]').disabled", { timeout: 30_000 });
  await page.waitUntil('查词卡里是 recover 的释义（打码后）', `document.querySelector('[data-definition-popup]')?.innerText.includes('recover')`, { timeout: 10_000 });
  const shownCard = await cardText(page);
  assert.ok(shownCard.includes(MASK) && !shownCard.includes('resilient'), `查词卡应显示打码后的释义：${shownCard}`);
  await shot('01-recall-add-390.png');
  await page.click('[data-testid=lookup-add-vocab]');
  await page.waitFor('[data-testid=manual-add-form]', { timeout: 15_000 });
  const prefill = await page.evaluate(() => ({
    word: document.querySelector('[data-testid=manual-word] input, [data-testid=manual-word]')?.value ?? null,
    chinese: document.querySelector('[data-testid=manual-chinese] input, [data-testid=manual-chinese] textarea, [data-testid=manual-chinese]')?.value ?? null,
    source: document.querySelector('[data-testid=manual-source] input, [data-testid=manual-source]')?.value ?? null,
    example: document.querySelector('[data-testid=manual-example] input, [data-testid=manual-example] textarea, [data-testid=manual-example]')?.value ?? null,
  }));
  checks.prefill = prefill;
  assert.ok(prefill.chinese !== null && prefill.chinese.includes('resilient'), `预填的释义应是没打码的原文，实际：${JSON.stringify(prefill)}`);
  assert.ok(!String(prefill.example ?? '').includes(MASK), `预填的例句不能带打码符号：${JSON.stringify(prefill)}`);
  await page.click('[data-testid=manual-save]');
  await page.waitFor('[data-testid=manual-toast]', { timeout: 15_000 });
  checks.toast = await page.evaluate(() => document.querySelector('[data-testid=manual-toast]').innerText);
  assert.match(checks.toast, /已加入|加入/, `保存后应提示已加入：${checks.toast}`);
  await page.waitUntil('表单关闭', "!document.querySelector('[data-testid=manual-add-form]')", { timeout: 15_000 }).catch(() => {});

  // 4. 作答中点已在词库的词 setbacks：显示「已在词库」。
  await clickMeaningWord(page, 'setbacks');
  await page.waitFor('[data-testid=lookup-in-vocab]', { timeout: 30_000 });
  checks.inVocabShown = true;
  await closeCard(page);
  await sleep(300);

  // 5. AI 查过但没有释义：不再误说本地词典缺失。
  await page.evaluate(() => { window.__104_MODE__ = 'not-found'; });
  await clickMeaningWord(page, 'bounces');
  await page.waitUntil('未查到提示出现', "(document.querySelector('[data-definition-popup]')?.innerText ?? '').includes('没查到这个词')", { timeout: 30_000 });
  const notFoundText = await cardText(page);
  assert.ok(!notFoundText.includes('本地没有词典'), `查过但没结果不能说本地没词典：${notFoundText}`);
  checks.notFoundText = notFoundText;
  await shot('02-recall-failure-390.png');
  await closeCard(page);

  // 6. 缺少 definition 字段也代表没有释义，不能被误判成网络失败。
  await page.evaluate(() => { window.__104_MODE__ = 'missing-definition'; });
  await clickMeaningWord(page, 'bounces');
  await page.waitUntil('缺少释义字段按未查到处理', "(document.querySelector('[data-definition-popup]')?.innerText ?? '').includes('没查到这个词')", { timeout: 30_000 });
  const missingDefinitionText = await cardText(page);
  assert.ok(!missingDefinitionText.includes('网络或 AI 密钥'), `缺少释义字段不能显示网络失败：${missingDefinitionText}`);
  checks.missingDefinitionText = missingDefinitionText;
  await shot('03-recall-missing-definition-390.png');
  await closeCard(page);

  // 7. 网络失败：保留网络/密钥方向的提示，不显示技术异常。
  await page.evaluate(() => { window.__104_MODE__ = 'network'; });
  await clickMeaningWord(page, 'quickly');
  await page.waitUntil('网络失败提示出现', "(document.querySelector('[data-definition-popup]')?.innerText ?? '').includes('网络或 AI 密钥')", { timeout: 30_000 });
  const networkText = await cardText(page);
  assert.ok(!networkText.includes('simulated network failure'), `卡片不应出现技术异常：${networkText}`);
  checks.networkFailureText = networkText;
  await shot('04-recall-network-failure-390.png');
  await closeCard(page);
  await page.evaluate(() => { window.__104_MODE__ = 'ok'; });

  // 退出复习（不作答，直接退）。
  await page.click('button[aria-label^="退出复习"]');
  await page.waitUntil('复习弹层退出', "!document.querySelector('[data-testid=recall]')", { timeout: 15_000 });

  // 8. 存进词库的是没打码的原文，来源是首考。
  const saved = readVocab(session, 'recover');
  checks.saved = saved;
  assert.ok(saved, '退出复习后词库里应有 recover');
  assert.equal(saved.source, '首考');
  assert.equal(saved.chinese, RECOVER_RAW, '存进词库的释义应和夹具原文一致');
  assert.ok(!String(saved.chinese).includes(MASK), '存进词库的释义不能有打码符号');
  assert.equal(readVocab(session, 'setbacks')?.status, 'L5', '已在词库的词不应被改动');
  assert.equal(readVocab(session, 'resilient')?.status, '🌱待考察', '答案词本身不应被加入或改动');

  console.log(`104 真实窗口回归通过：作答中加入词库（原文、来源首考）、已在词库、答案词不弹卡、失败给人话；截图：${out}`);
  fs.writeFileSync(path.join(out, 'recall-lookup-104-result.json'), JSON.stringify({ passed: true, checks }, null, 2));
} catch (error) {
  failure = error;
  console.error('104 真实窗口回归失败：', error);
  if (page) await page.screenshot(path.join(out, '99-failure.png')).catch(() => {});
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => {
    failure ||= error;
    process.exitCode = 1;
    console.error('停止隔离窗口失败：', error.message);
  });
  fs.writeFileSync(path.join(out, 'recall-lookup-104-summary.json'), JSON.stringify({
    passed: !failure,
    failure: failure?.message ?? null,
    checks,
    screenshots,
  }, null, 2));
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
