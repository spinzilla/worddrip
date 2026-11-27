// 107 真实窗口：结果页「换个语境再练」改成造句复检。隔离数据目录 + 本机假模型（node http），不调用真实模型。
// 在 app 目录：node dev/e2e/recheck-107.mjs
// 5 个到期词，首轮（只出填空）：exacerbate 答对，其余 4 个答错，然后对 4 个答错的词各做一次复检：
//   mitigate  → 造句题（题面有目标词、中文意思、场景，没有首字母填空框）→ 写对 → 判对 + 改后句子 + 说明 → 存进我的例句
//   comprise  → 造句题 → 第一次判分失败（不算错、可重试）→ 重试写错的句子 → 判错 → 存改后的句子
//   sustain   → 关掉 AI 配置 → 回退填空，题面写明原因
//   facilitate→ AI 出造句题失败（500）→ 回退填空，写明原因
// 数据库核对：复检只写 review_event(kind=recheck)，状态（status/due）和 review_log 与首轮结束时完全一样（和原来填空复检一致）。
// 只用 D:\tmp\es-e2e 下的隔离数据、WebView 和截图。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { start, stop } from './launch.mjs';
import { connect } from './cdp.mjs';
import { openDb, queryRows } from './db.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const runDir = path.join('D:\\tmp\\es-e2e', `107-recheck-${stamp}-${process.pid}`);
const out = path.join(runDir, 'out');
fs.mkdirSync(out, { recursive: true });
const localDate = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const today = localDate();
const KEY = 'dummy-e2e-key-107';

const WORDS = [
  ['exacerbate', 'to make a problem or situation worse', '使恶化', 'Without more investment, the policy could exacerbate the housing shortage in big cities.'],
  ['mitigate', 'to make something bad less severe', '减轻', 'Governments introduced new measures to mitigate the effects of rising food prices.'],
  ['comprise', 'to consist of particular parts', '由……组成', 'Next year the degree course will comprise six core modules and two optional ones.'],
  ['sustain', 'to keep something going over time', '维持', ['Few small farms can sustain such high costs for more than a year.', 'Many companies cannot sustain fast growth without finding new customers every single year.']],
  ['facilitate', 'to make an action or process easier', '促进', 'Online tools can facilitate communication between students and their supervisors.'],
];
const reviewWords = WORDS.map(([word], index) => ({ id: `${word}@10.20`, word, status: 'L3', level: 3, note: `${word} 备注`, line: index + 2, raw: `| ${word} | 10.20 |`, issue: '10.20', addedAt: today, due: today }));
const importRequest = {
  upgrade: { fileName: 'empty-upgrade.md', content: '# 学术升级库\n' },
  review: { fileName: 'recheck-107.md', content: '# 词汇总词库\n' },
  entries: [{ id: 'dummy@1.1', line: 2, raw: '| dummy |', plain: 'dummy', upgrade: 'dummy', source: '测试', note: '' }],
  examples: [], selfChecks: [], reviewWords, warnings: { upgrade: [], review: [] },
};
const issueFile = {
  fileName: '20261020.md',
  content: `## 词单分析\n${WORDS.map(([w, e, c, s], i) => `${i + 1}. **${w}** v. — ${e}（${c}）；${[].concat(s).map(x => `*${x}*`).join('；')}`).join('\n')}\n`,
};

// ---- 本机假 OpenAI 兼容服务 ----
const calls = [];
const flags = { usageFail: false };
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const prompt = payload.messages[0].content;
  const reply = content => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] })); };
  if (prompt.includes('Tasks:')) {
    const tasks = JSON.parse(prompt.slice(prompt.indexOf('Tasks:') + 'Tasks:'.length));
    calls.push({ kind: 'usage', tasks: tasks.map(t => `${t.target}/${t.format}`) });
    if (flags.usageFail) { res.statusCode = 500; res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ error: { message: 'upstream down' } })); }
    return reply({ tasks: tasks.map(t => ({
      id: t.id, format: 'compose',
      instruction: `Write one sentence using ${t.target} to describe how a group assignment is shared out between team members at university.`,
      original: '', reference: `Our tutor asked us to [[${t.target}]] the workload fairly across the whole team.`,
    })) });
  }
  if (prompt.includes('Task type: compose')) {
    const target = JSON.parse(prompt.match(/^Target expression: (.*)$/m)[1]);
    const answer = JSON.parse(prompt.match(/^Student's answer: (.*)$/m)[1]);
    calls.push({ kind: 'grade', target, answer });
    if (answer.includes('FAKEFAIL')) return reply('Great sentence, well done!');
    if (answer.includes('GOOD')) {
      return reply({ usedTarget: true, grammarOk: true, taskOk: true, verdict: 'correct', reason: `${target} 用法正确，搭配自然。`, targetForm: target, grammarFix: answer, academicUpgrade: `UPGRADE: ${answer}` });
    }
    return reply({ usedTarget: true, grammarOk: false, taskOk: true, verdict: 'wrong', reason: `${target} 后面的搭配不对。`, targetForm: target, grammarFix: `FIXED sentence with ${target} in the right pattern.`, academicUpgrade: `UPGRADE with ${target}.` });
  }
  if (prompt.includes('Items:')) {
    const items = JSON.parse(prompt.slice(prompt.indexOf('Items:') + 'Items:'.length));
    calls.push({ kind: 'fill', ids: items.map(item => item.id) });
    return reply({ questions: items.map(item => ({ id: item.id, meaning: '', sentence: `Most experts agreed that the plan would [[${item.target}]] the situation in rural towns.` })) });
  }
  calls.push({ kind: 'other' });
  return reply({ word: '', partOfSpeech: 'n.', definition: '测试释义' });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const modelPort = server.address().port;

const log = [];
const note = (key, value) => { const line = `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`; log.push(line); console.log(line); };
const invoke = async (page, command, args = {}) => {
  const outcome = await page.evaluate(async (cmd, payload) => {
    try { return { value: await window.__TAURI_INTERNALS__.invoke(cmd, payload) }; }
    catch (error) { return { error: typeof error === 'string' ? error : String(error) }; }
  }, command, args);
  if (outcome.error) throw new Error(`${command} 失败：${outcome.error}`);
  return outcome.value;
};
const screenshots = [];
const shot = async (page, name) => { await page.screenshot(path.join(out, name), { full: false }); screenshots.push(name); };
const scrollTo = (page, selector) => page.evaluate(sel => document.querySelector(sel)?.scrollIntoView({ block: 'start' }), selector);
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth
  && [...document.querySelectorAll('[data-testid=recall] *')].every(e => e.getBoundingClientRect().right <= document.documentElement.clientWidth + 1));
const readState = async session => {
  const db = await openDb(session);
  const state = {
    words: Object.fromEntries(queryRows(db, 'review_word').map(row => [row.word, `${row.status}/${row.due}`])),
    logs: queryRows(db, 'review_log'),
    events: queryRows(db, 'review_event'),
  };
  db.close();
  return state;
};
const configureModel = page => page.evaluate(baseUrl => {
  localStorage.setItem('linguaclip_ai_config', JSON.stringify({ baseUrl, apiKey: 'dummy-e2e-key-107', model: 'fake-107', temperature: 0.7 }));
  window.__ES_E2E_HTTP_FETCH__ = window.fetch.bind(window);
}, `http://127.0.0.1:${modelPort}/v1`);
const rowSel = word => `[data-testid=recall-result-row][data-word="${word}@10.20"] [data-testid=recall-recheck]`;
const cardSel = '[data-testid=recheck-card]';
const cardOf = word => `[data-testid=recheck-card][data-word="${word}"]`;

/** 点某个词的「换个语境再练」，等复检卡进入 answer / unavailable；返回这张卡当时的文字和关键元素。 */
const openRecheck = async (page, word) => {
  await page.click(rowSel(word));
  await page.waitUntil(`${word} 的复检题准备好`, `(() => { const cards = [...document.querySelectorAll('${cardSel}')]; const c = cards.find(x => x.innerText.includes('复检：${word}')); return !!c && c.dataset.phase !== 'preparing'; })()`, { timeout: 60_000 });
  await page.waitUntil(`${word} 复检题自动滚入视口`, `(() => { const c = [...document.querySelectorAll('${cardSel}')].find(x => x.innerText.includes('复检：${word}')); if (!c || c.dataset.phase !== 'answer') return false; const r = c.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`, { timeout: 15_000 });
  return page.evaluate(w => {
    const c = [...document.querySelectorAll('[data-testid=recheck-card]')].find(x => x.innerText.includes(`复检：${w}`));
    c.dataset.es107 = w;
    const input = c.querySelector('[data-testid=recheck-input]');
    return {
      phase: c.dataset.phase,
      text: c.innerText,
      format: c.querySelector('[data-testid=recall-format]')?.innerText ?? '',
      hint: c.querySelector('[data-testid=recall-hint]')?.innerText ?? '',
      blank: !!c.querySelector('.vocab-recall-blank'),
      inputTag: input?.tagName ?? '',
      inputType: input?.getAttribute('type') ?? '',
      chinese: c.querySelector('[data-testid=recall-chinese]')?.innerText ?? '',
      chineseVisible: !!c.querySelector('details.vocab-q-chinese[open]'),
      target: c.querySelector('[data-testid=recall-task-target]')?.innerText ?? '',
      instruction: c.querySelector('[data-testid=recall-task-instruction]')?.innerText ?? '',
      note: c.querySelector('[data-testid=recheck-fallback-note]')?.innerText ?? '',
      focused: document.activeElement === input,
      fullyVisible: (() => { const r = c.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })(),
    };
  }, word);
};
const marked = word => `[data-es107="${word}"]`;
const noteOf = (page, word) => page.evaluate(w => document.querySelector(`[data-es107="${w}"] [data-testid=recheck-fallback-note]`)?.innerText ?? '', word);

let session;
let page;
let failure;
try {
  note('本机今天', today);
  session = await start({ runDir, port: 9507 });
  page = await connect({ port: session.port });
  await page.waitReady();
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  await page.clickText('词库', { timeout: 60000 });
  const report = await invoke(page, 'vocab_import', { request: importRequest });
  assert.equal(report.reviewWords.added, 5);
  const definitions = await invoke(page, 'vocab_definition_import', { request: { issues: [issueFile], eagp: null } });
  assert.equal(definitions.examplesAdded, 6);
  await page.reload();
  await page.clickText('词库');
  await page.waitUntil('到期区读取 5 条', `document.querySelector('[data-testid=due-count]')?.innerText.includes(' 5 个词')`);
  await configureModel(page);

  // ---------------- 首轮：只出填空（开发钩子），exacerbate 对、其余错 ----------------
  await page.evaluate(() => { window.__ES_E2E_FILL_ONLY__ = true; });
  await page.click('[data-testid=due-recall-start]');
  await page.waitFor('[data-testid=recall-screen]');
  const order = await page.evaluate(() => [...document.querySelectorAll('[data-testid=recall-question]')].map(card => card.dataset.word.split('@')[0]));
  assert.equal(order.length, 5);
  for (const [index, word] of order.entries()) await page.type(`#recall-input-${index}`, word === 'exacerbate' ? 'exacerbate' : 'reduce');
  await page.click('[data-testid=recall-submit]');
  await page.waitUntil('判分出来', `document.querySelectorAll('[data-testid=recall-result]').length === 5`);
  await page.waitUntil('「保存」可点', `(() => { const b = document.querySelector('[data-testid=recall-next]'); return !!b && !b.disabled; })()`);
  await page.click('[data-testid=recall-next]');
  await page.waitFor('[data-testid=recall-summary]');
  const afterFirst = await readState(session);
  note('首轮后状态', afterFirst.words);
  assert.equal(afterFirst.words.exacerbate.startsWith('L4/'), true);
  for (const w of ['mitigate', 'comprise', 'sustain', 'facilitate']) assert.equal(afterFirst.words[w].startsWith('L1/'), true, `${w} 答错进 L1`);
  assert.equal(afterFirst.logs.length, 5);
  assert.equal(afterFirst.events.length, 0);
  assert.equal(await page.evaluate(() => document.querySelectorAll('[data-testid=recall-recheck]').length), 4, '4 个答错的词能复检');
  const usageBefore = calls.filter(c => c.kind === 'usage').length;
  assert.equal(usageBefore, 0, '首轮只出填空，没请求造句');

  // ---------------- A. mitigate：造句复检，写对 ----------------
  await page.evaluate(() => { window.__ES_E2E_FILL_ONLY__ = false; });
  const a = await openRecheck(page, 'mitigate');
  note('A 题面', { format: a.format, hint: a.hint, blank: a.blank, input: a.inputTag, chinese: a.chinese, target: a.target, instruction: a.instruction, note: a.note });
  assert.equal(a.phase, 'answer');
  assert.equal(a.format, '造句');
  assert.equal(a.note, '', '造句题没有回退说明');
  assert.equal(a.target, 'mitigate', '题面给出目标词');
  assert.equal(a.chinese, '减轻', '中文意思直接可见');
  assert.equal(a.chineseVisible, true);
  assert.match(a.instruction, /group assignment/, '有场景提示');
  assert.equal(a.hint, '', '没有首字母提示');
  assert.equal(a.blank, false, '没有填空框');
  assert.equal(a.inputTag, 'TEXTAREA', '输入框是写句子的多行框');
  assert.equal(a.focused, true, '复检新题准备好后焦点自动进入输入框');
  assert.equal(a.fullyVisible, true, '复检题卡自动完整滚进视口');
  assert.deepEqual(calls.filter(c => c.kind === 'usage').at(-1).tasks, ['mitigate/compose'], '只请求这个词的一道造句');

  // 造句复检题面公开展示目标词，用户点它也应能打开查词卡。
  const targetPoint = await page.evaluate(() => {
    const r = document.querySelector('[data-testid=recall-task-target]').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouseClick(targetPoint.x, targetPoint.y);
  await page.waitFor('[data-definition-popup]', { timeout: 30_000 });
  assert.equal(await page.evaluate(() => !!document.querySelector('[data-definition-popup]')), true, '点复检造句题面的目标词能打开查词卡');
  await page.click('[data-definition-popup] button');
  await page.waitUntil('复检查词卡关闭', '!document.querySelector("[data-definition-popup]")', { timeout: 5_000 });
  await page.evaluate(() => document.querySelector('[data-testid=recheck-card]').scrollIntoView({ block: 'start' }));
  await shot(page, '01-compose-recheck-1280.png');
  await page.setViewport(390, 844, { mobile: true, dpr: 1 });
  await scrollTo(page, cardSel);
  assert.equal(await noOverflow(page), true, '390 不横向溢出（造句复检作答）');
  await shot(page, '02-compose-recheck-390.png');
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  const goodSentence = 'GOOD The new policy will mitigate the effects of rising rents on students.';
  await page.type(`${marked('mitigate')} [data-testid=recheck-input]`, goodSentence);
  await page.click(`${marked('mitigate')} [data-testid=recheck-submit]`);
  await page.waitFor(`${marked('mitigate')} [data-testid=recheck-logged]`, { timeout: 30_000 });
  const aResult = await page.evaluate(() => {
    const c = document.querySelector('[data-es107="mitigate"]');
    const pick = id => c.querySelector(`[data-testid=${id}]`)?.innerText ?? '';
    return { correct: c.querySelector('[data-testid=recall-result]')?.dataset.correct, verdict: pick('recall-verdict'), reason: pick('recall-reason'), fix: pick('recall-grammar-fix'), upgrade: pick('recall-upgrade'), logged: pick('recheck-logged'), saveButtons: [...c.querySelectorAll('[data-testid=recheck-save-original], [data-testid=recheck-save-fixed]')].map(b => b.dataset.testid) };
  });
  note('A 判分', aResult);
  assert.equal(aResult.correct, 'true');
  assert.equal(aResult.verdict, '答对');
  assert.match(aResult.reason, /用法正确/, '有一句话说明');
  assert.equal(aResult.fix, goodSentence, '显示改后的句子');
  assert.match(aResult.upgrade, /^UPGRADE: GOOD/);
  assert.match(aResult.logged, /答对.*状态没有变化/);
  assert.deepEqual(aResult.saveButtons, ['recheck-save-original'], '写对且改后=原句：只给存原句一个按钮');
  await shot(page, '03-compose-recheck-judged-1280.png');
  await page.click(`${marked('mitigate')} [data-testid=recheck-save-original]`);
  await page.waitUntil('存好了', `document.querySelector('[data-es107="mitigate"] [data-testid=recheck-save-original]')?.innerText.includes('已存进我的例句')`, { timeout: 15_000 });
  let examples = await invoke(page, 'vocab_examples');
  const savedA = examples.filter(e => e.sentence === goodSentence);
  assert.equal(savedA.length, 1, '我的例句里有这句');
  assert.equal(savedA[0].source, '自己写');
  note('A 存例句', { word: savedA[0].word ?? savedA[0].target, source: savedA[0].source });
  let state = await readState(session);
  assert.deepEqual(state.words, afterFirst.words, 'A 之后：状态（等级和到期日）和首轮一致');
  assert.equal(state.logs.length, 5, '复检不进 review_log');
  assert.equal(state.events.filter(e => e.kind === 'recheck' && e.word_id === 'mitigate@10.20' && e.correct === 1).length, 1, '记一条答对的复检');

  // ---------------- B. comprise：判分失败 → 不算错、可重试 → 写错 → 判错 ----------------
  const b = await openRecheck(page, 'comprise');
  assert.equal(b.format, '造句');
  await page.type(`${marked('comprise')} [data-testid=recheck-input]`, 'FAKEFAIL The course will comprise six modules.');
  await page.click(`${marked('comprise')} [data-testid=recheck-submit]`);
  await page.waitUntil('显示判分失败提示', `document.querySelector('[data-es107="comprise"] [role=alert]')?.innerText.includes('判分没成功')`, { timeout: 30_000 });
  const failText = await page.text(`${marked('comprise')} [role=alert]`);
  note('B 判分失败提示', failText);
  assert.match(failText, /这题没有算错/);
  assert.equal(await page.evaluate(() => document.querySelector('[data-es107="comprise"]').dataset.phase), 'answer', '失败后仍在作答，可再提交');
  assert.equal(await page.evaluate(() => !!document.querySelector('[data-es107="comprise"] [data-testid=recheck-self-wrong]')), false, '不退回自评');
  state = await readState(session);
  assert.equal(state.events.filter(e => e.word_id === 'comprise@10.20').length, 0, '判分失败不记任何复检结果（不算错）');
  assert.deepEqual(state.words, afterFirst.words);
  await scrollTo(page, marked('comprise'));
  await shot(page, '04-compose-recheck-grade-failed.png');
  const badSentence = 'The course will comprise of to six modules.';
  await page.type(`${marked('comprise')} [data-testid=recheck-input]`, badSentence);
  await page.click(`${marked('comprise')} [data-testid=recheck-submit]`);
  await page.waitFor(`${marked('comprise')} [data-testid=recheck-logged]`, { timeout: 30_000 });
  const bResult = await page.evaluate(() => {
    const c = document.querySelector('[data-es107="comprise"]');
    const pick = id => c.querySelector(`[data-testid=${id}]`)?.innerText ?? '';
    return { correct: c.querySelector('[data-testid=recall-result]')?.dataset.correct, verdict: pick('recall-verdict'), fix: pick('recall-grammar-fix'), logged: pick('recheck-logged'), saveButtons: [...c.querySelectorAll('[data-testid=recheck-save-original], [data-testid=recheck-save-fixed]')].map(x => x.dataset.testid) };
  });
  note('B 判分', bResult);
  assert.equal(bResult.correct, 'false');
  assert.equal(bResult.verdict, '答错');
  assert.match(bResult.fix, /^FIXED sentence with comprise/);
  assert.match(bResult.logged, /答错.*状态没有变化/);
  assert.deepEqual(bResult.saveButtons, ['recheck-save-fixed'], '写错的只能存改后的句子');
  await shot(page, '05-compose-recheck-wrong-1280.png');
  await page.click(`${marked('comprise')} [data-testid=recheck-save-fixed]`);
  await page.waitUntil('存好了', `document.querySelector('[data-es107="comprise"] [data-testid=recheck-save-fixed]')?.innerText.includes('已存进我的例句')`, { timeout: 15_000 });
  examples = await invoke(page, 'vocab_examples');
  const savedB = examples.filter(e => e.sentence === bResult.fix);
  assert.equal(savedB.length, 1);
  assert.equal(savedB[0].source, 'AI改过');
  state = await readState(session);
  assert.deepEqual(state.words, afterFirst.words, 'B 之后：状态和首轮一致（判错和原来填空答错一样，不再降级）');
  assert.equal(state.events.filter(e => e.kind === 'recheck' && e.word_id === 'comprise@10.20' && e.correct === 0).length, 1, '记一条答错的复检');
  assert.equal(state.events.filter(e => e.word_id === 'comprise@10.20' && e.kind === 'recheck').length, 1, '失败的那次没有记');
  await page.setViewport(390, 844, { mobile: true, dpr: 1 });
  await scrollTo(page, marked('comprise'));
  assert.equal(await noOverflow(page), true, '390 不横向溢出（造句复检判完）');
  await shot(page, '06-compose-recheck-judged-390.png');
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });

  // ---------------- C. sustain：关掉 AI 配置 → 回退填空 ----------------
  await page.evaluate(() => localStorage.removeItem('linguaclip_ai_config'));
  const usageCount = calls.filter(c => c.kind === 'usage').length;
  const c = await openRecheck(page, 'sustain');
  note('C 回退', { format: c.format, hint: c.hint, note: c.note });
  assert.equal(c.phase, 'answer');
  assert.notEqual(c.format, '造句');
  assert.match(c.hint, /^提示：s/, '回退成带首字母提示的填空');
  assert.equal(c.blank, true);
  assert.match(c.note, /没配置 AI 模型.*填空/, '题面上方写明为什么回退');
  assert.equal(calls.filter(x => x.kind === 'usage').length, usageCount, '没配 AI 不发造句请求');
  await scrollTo(page, marked('sustain'));
  await shot(page, '07-fallback-no-ai-1280.png');
  await page.type(`${marked('sustain')} [data-testid=recheck-input]`, 'sustain');
  await page.click(`${marked('sustain')} [data-testid=recheck-submit]`);
  await page.waitFor(`${marked('sustain')} [data-testid=recheck-logged]`, { timeout: 30_000 });
  state = await readState(session);
  assert.equal(state.events.filter(e => e.kind === 'recheck' && e.word_id === 'sustain@10.20' && e.correct === 1).length, 1, '填空回退答对照常记');
  assert.deepEqual(state.words, afterFirst.words);

  // ---------------- D. facilitate：AI 出造句题失败 → 回退填空 ----------------
  await configureModel(page);
  flags.usageFail = true;
  const d = await openRecheck(page, 'facilitate');
  note('D 回退', { format: d.format, hint: d.hint, note: d.note });
  assert.equal(d.phase, 'answer');
  assert.notEqual(d.format, '造句');
  assert.match(d.note, /出造句题失败.*填空/);
  assert.equal(d.blank, true);
  await page.setViewport(390, 844, { mobile: true, dpr: 1 });
  await scrollTo(page, marked('facilitate'));
  assert.equal(await noOverflow(page), true, '390 不横向溢出（回退填空）');
  await shot(page, '08-fallback-gen-failed-390.png');
  await page.setViewport(1280, 900, { mobile: false, dpr: 1 });
  flags.usageFail = false;

  // ---------------- 退出后「我的例句」里还在 ----------------
  await page.click('[data-testid=recall-finish]');
  await page.waitUntil('弹层退出', `!document.querySelector('[data-testid=recall]')`);
  examples = await invoke(page, 'vocab_examples');
  assert.ok(examples.some(e => e.sentence === goodSentence), '退出后例句还在');
  assert.ok(examples.some(e => e.sentence === bResult.fix), '退出后改后例句还在');
  state = await readState(session);
  assert.deepEqual(state.words, afterFirst.words, '全程状态没变');
  assert.equal(state.logs.length, 5);

  const unexpected = page.errors.filter(error => !/^(Dictionary lookup failed: )?plugin http not found$/.test(error) && !/500|upstream down|Failed to load resource/.test(error));
  assert.deepEqual(unexpected, [], `页面不应有意外错误：${JSON.stringify(unexpected)}`);
  const evidenceText = JSON.stringify({ log, calls, screenshots, events: state.events }, null, 2);
  assert.equal(evidenceText.includes(KEY), false, '证据里不含假密钥');
  fs.writeFileSync(path.join(out, 'evidence.json'), evidenceText, 'utf8');
  console.log(`107 复检造句真实窗口回归通过；截图与证据：${out}`);
} catch (error) {
  failure = error;
  console.error('107 复检造句真实窗口回归失败：', error);
  if (page) await page.screenshot(path.join(out, '99-failure.png'), { full: false }).catch(() => {});
  fs.writeFileSync(path.join(out, 'evidence.json'), JSON.stringify({ log, calls, screenshots, failure: String(error?.message ?? error) }, null, 2), 'utf8');
  process.exitCode = 1;
} finally {
  page?.close();
  if (session) await stop(session.runDir).catch(error => { failure ||= error; process.exitCode = 1; console.error('停止隔离窗口失败：', error.message); });
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
