// 118 真实窗口：隔离词库验证笔记反向回想、判分后的复习状态和冷库手动加入。
// 在 app 目录运行：node dev/e2e/reverse-recall-118.mjs
// 截图和隔离数据写入 D:\tmp\es-e2e。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect } from './cdp.mjs';
import { start, stop } from './launch.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `118-reverse-recall-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
const port = 9518;
const today = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

function seed(session) {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'));
  const date = today();
  const issue = '笔记 12.3';
  const addWord = db.prepare(`INSERT INTO review_word
    (id, ord, line, raw, word, word_norm, issue, added_at, status, level, due, note,
     imported_at, updated_at, deleted, source, verification_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', '', ?, ?, 0, ?, '未查证')`);
  const addDef = db.prepare(`INSERT INTO review_definition (word_id, source_file, source_line, pos, english, chinese)
    VALUES (?, '118-isolated-test.md', 1, 'v.', ?, ?)`);
  const addItem = db.prepare(`INSERT INTO note_item
    (id, kind, word_key, word, pos, gloss_zh, gloss_en, senses, register, usage_tip, example, tags,
     headword_only, source_label, source_page, bbox, batch_id, word_id, created_at, updated_at, deleted)
    VALUES (?, 'word', ?, ?, 'v.', ?, '', '[]', ?, ?, '', ?, 0, '12.3.pdf 第 1 页', '', '', 'b118', ?, ?, ?, 0)`);
  const addGroup = db.prepare(`INSERT INTO word_group
    (id, kind, members, diff_note, source_label, batch_id, created_at, updated_at, deleted)
    VALUES (?, '近义', ?, '', '12.3.pdf 第 1 页', 'b118', ?, ?, 0)`);
  db.exec('BEGIN IMMEDIATE');
  try {
    const words = [
      ['rv:118-cease', 'cease', '🌱待考察', 1, 'to stop doing something', '停止'],
      ['rv:118-augment', 'augment', '🌱待考察', 2, 'to make something larger or better', '增加'],
      ['rv:118-ordinary', 'ordinary', '🌱待考察', 3, 'usual and not special', '普通的'],
      ['rv:118-stagnate', 'stagnate', '🧊冷库', 4, 'to stop developing or growing', '停滞'],
    ];
    for (const [id, word, status, ord, english, chinese] of words) {
      addWord.run(id, ord, ord + 1, `| ${word} | ${issue} | ${date} | ${status} | — |`, word, word, issue, date, status, date, date, word === 'ordinary' ? '118 非笔记测试' : '笔记 12.3');
      addDef.run(id, english, chinese);
    }
    const items = [
      ['cease', '', '停止', 'cease 后接 to do 或名词', '["好东西"]', 'rv:118-cease'],
      ['augment', '正式', '增加', '', '["同义替换"]', 'rv:118-augment'],
      ['enhance', '正式', '增强', '', '[]', ''],
      ['improve', '中性', '改善', '', '[]', ''],
      ['increase', '中性', '增加', '', '[]', ''],
      ['stagnate', '正式', '停滞', '', '[]', 'rv:118-stagnate'],
    ];
    for (const [word, register, zh, tip, tags, wordId] of items) {
      addItem.run(`note:118:${word}`, word, word, zh, register, tip, tags, wordId, date, date);
    }
    const members = entries => JSON.stringify(entries.map(([word, register, role]) => ({ word, word_key: word, register, ...(role ? { role } : {}) })));
    // cease 组只有 role、语体全空（真实笔记的样子）；augment 组没有 role（旧数据，退回语体）
    addGroup.run('group:118:cease', members([['cease', '', '升级词'], ['stop', '', '原说法'], ['end', '', '原说法']]), date, date);
    addGroup.run('group:118:augment', members([['augment', '正式'], ['enhance', '正式'], ['improve', '中性'], ['increase', '中性']]), date, date);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  finally { db.close(); }
}

async function setFakeModel(page) {
  await page.evaluate(() => {
    localStorage.setItem('linguaclip_ai_config', JSON.stringify({ apiKey: '118-local-dummy-key', model: '118-fake-model', baseUrl: 'https://fake.invalid/v1' }));
    window.__ES_E2E_FILL_ONLY__ = true;
    window.__ES_E2E_HTTP_FETCH__ = async (_url, init) => {
      const prompt = JSON.parse(init.body).messages[0].content;
      let content;
      if (prompt.includes('Items:\n')) {
        const start = prompt.lastIndexOf('Items:\n') + 'Items:\n'.length;
        const items = JSON.parse(prompt.slice(start));
        content = JSON.stringify({ questions: items.map(({ id, target }) => ({ id, meaning: 'usual and not special', sentence: `The plan remained useful to students throughout the semester [[${target}]].` })) });
      } else if (prompt.includes('学生答案：')) {
        const answer = prompt.match(/学生答案：([^\n]+)/)?.[1]?.trim() ?? '';
        content = JSON.stringify({ canReplace: answer === 'halt', reason: answer === 'halt' ? '可以表示停止。' : '这个词在这里意思不合适。' });
      } else throw new Error('118 假模型收到未预期请求');
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
  });
}

const shots = [];
let session;
let page;
let failure;
const shot = async name => {
  await page.screenshot(path.join(out, name), { full: false });
  shots.push(name);
};
const state = session => {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'), { readOnly: true });
  try { return db.prepare("SELECT id, status, due FROM review_word WHERE id LIKE 'rv:118-%' ORDER BY ord").all(); }
  finally { db.close(); }
};

fs.mkdirSync(out, { recursive: true });
try {
  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  page.close(); page = null;
  await stop(session.runDir);
  seed(session);

  session = await start({ runDir, port });
  page = await connect({ port: session.port });
  await page.waitReady();
  await setFakeModel(page);
  await page.clickText(['词库', 'Vocabulary'], { selector: 'header nav button', exact: false });
  await page.waitFor('[data-testid=first-test-start]');
  await page.waitUntil('首考开始按钮可用', "(() => { const button = document.querySelector('[data-testid=first-test-start]'); return !!button && !button.disabled; })()");
  await page.click('[data-testid=first-test-start]');
  await page.waitFor('[data-testid=first-test-preview]');
  await page.click('[data-testid=first-preview-skip]');
  await page.waitFor('[data-testid=recall-question]', { timeout: 90000 });
  await page.waitUntil('首考题目准备完成', "!document.querySelector('[data-testid=recall-preparing]')", { timeout: 90000 });
  assert.equal(await page.evaluate(() => document.querySelectorAll('[data-testid=recall-input]').length), 2);
  assert.equal(await page.evaluate(() => document.querySelector('[data-testid=recall-format]')?.innerText), '反向回想');
  assert.match(await page.text('[data-testid=reverse-recall-face]'), /stop · end/);
  assert.match(await page.text('[data-testid=reverse-recall-face]'), /停止/);
  assert.match(await page.text('[data-testid=recall]'), /写出你笔记里想换上去的词/);
  assert.doesNotMatch(await page.text('[data-testid=recall]'), /正式/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true);
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await shot('01-question-1280.png');
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true, '390 宽题面不能横向溢出');
  await shot('02-question-390.png');

  await page.evaluate(() => {
    const values = ['halt', 'banana'];
    const inputs = [...document.querySelectorAll('[data-testid=recall-input]')];
    inputs.forEach((input, index) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, values[index]);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  });
  await page.click('[data-testid=recall-submit]');
  await page.waitUntil('两个答案均判完', "document.querySelectorAll('[data-testid=recall-result]').length === 2 && !document.querySelector('[data-testid=recall-grading]')", { timeout: 30000 });
  const verdicts = await page.evaluate(() => [...document.querySelectorAll('[data-testid=recall-result]')].map(item => item.getAttribute('data-correct')));
  assert.deepEqual(verdicts, ['true', 'false']);
  assert.match(await page.text('[data-testid=reverse-recall-detail]'), /cease/);
  assert.match(await page.text('[data-testid=reverse-recall-detail]'), /cease · stop · end/);
  assert.match(await page.text('[data-testid=reverse-recall-detail]'), /替换提醒/);
  assert.match(await page.text('[data-testid=recall]'), /笔记里的升级词/);
  assert.doesNotMatch(await page.text('[data-testid=recall]'), /正式/);
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await shot('03-result-1280.png');
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true, '390 宽结果不能横向溢出');
  await shot('04-result-390.png');
  await page.click('[data-testid=recall-next]');
  await page.waitFor('[data-testid=recall-summary]');
  // 返工回归：答错的反向回想题在未配置 AI 时应退回英文释义填空，而非误报「标过题面出错」。
  await page.evaluate(() => {
    window.__ES_E2E_FILL_ONLY__ = false;
    localStorage.removeItem('linguaclip_ai_config');
  });
  await page.click('[data-testid="recall-result-row"][data-word="rv:118-augment"] [data-testid=recall-recheck]');
  await page.waitUntil('反向回想题复检就绪', "(() => { const card = document.querySelector('[data-testid=recheck-card]'); return !!card && card.dataset.phase !== 'preparing'; })()");
  assert.equal(await page.evaluate(() => document.querySelector('[data-testid=recheck-card]')?.dataset.phase), 'answer');
  assert.match(await page.text('[data-testid=recheck-fallback-note]'), /改用英文释义填空/);
  assert.match(await page.text('[data-testid=recheck-card] [data-testid=recall-meaning]'), /to make something larger or better/);
  await shot('05-noai-reverse-recheck.png');
  await page.type('[data-testid=recheck-input]', 'augment');
  await page.click('[data-testid=recheck-submit]');
  await page.waitFor('[data-testid=recheck-logged]');
  await page.click('[data-testid=recall-finish]');
  await page.waitUntil('复习窗口退出', "!document.querySelector('[data-testid=recall]')");
  const afterReview = state(session);
  assert.match(afterReview.find(row => row.id === 'rv:118-cease').status, /^L[1-7]$/);
  assert.match(afterReview.find(row => row.id === 'rv:118-augment').status, /^L[1-7]$/);
  assert.equal(afterReview.find(row => row.id === 'rv:118-ordinary').status, '🌱待考察', '普通词留在后续来源批次');
  assert.equal(afterReview.find(row => row.id === 'rv:118-cease').due.length, 10);
  assert.equal(afterReview.find(row => row.id === 'rv:118-augment').due.length, 10);

  await page.clickText('浏览', { selector: '[data-testid=vocab-segments] button', exact: true });
  await page.waitFor('[data-testid=vocab-search]');
  await page.type('[data-testid=vocab-search]', 'stagnate');
  await page.waitUntil('查到冷库笔记词', "[...document.querySelectorAll('[data-testid=vocab-list] button[data-kind=word]')].some(item => item.innerText.includes('stagnate'))");
  await page.evaluate(() => [...document.querySelectorAll('[data-testid=vocab-list] button[data-kind=word]')].find(item => item.innerText.includes('stagnate'))?.click());
  await page.waitFor('[data-testid=note-add-to-review]');
  await page.click('[data-testid=note-add-to-review]');
  await page.waitFor('[data-testid=note-added-to-review]');
  const afterAdd = state(session).find(row => row.id === 'rv:118-stagnate');
  assert.deepEqual([afterAdd.status, afterAdd.due], ['🌱待考察', '']);
  assert.deepEqual(page.errors, [], `窗口控制台错误：${page.errors.join('\n')}`);
  console.log(`118 真实窗口回归通过：题面、判分、复习状态、冷库加入；截图：${out}`);
} catch (error) {
  failure = error;
  console.error('118 真实窗口回归失败：', error);
  if (page) await page.screenshot(path.join(out, '99-failure.png'), { full: false }).catch(() => {});
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => {
    failure ||= error;
    process.exitCode = 1;
    console.error('停止隔离窗口失败：', error.message);
  });
  fs.writeFileSync(path.join(out, 'reverse-recall-118-result.json'), JSON.stringify({ passed: !failure, failure: failure?.message ?? null, screenshots: shots }, null, 2));
}
