// 102 真机全流程体检：在测试手机上把词滴每个功能像真用户一样走一遍，记录问题。
// 只找问题、不修产品；发现的产品问题不让脚本失败（写进 result.json 的 findings 和每项 notes）。退出码 0 = 脚本自己跑完。
// 用法（在 app 目录）：node dev/e2e/phone-full.mjs [--fresh] [--build] [--apk <路径>] [--no-install] [--only 3,4]
// AI 用本机假模型（dev/fixtures/phone-full/fake-model.mjs），用 adb reverse 给手机访问；不连真实服务、不用真实 key。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findDevice, Phone } from './phone.mjs';
import { sleep } from './proc.mjs';
import { startPhoneFakeModel } from '../fixtures/phone-full/fake-model.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_APK = 'D:/tmp/es-android/worddrip-arm64-debug.apk';

function parseArgs(argv) {
  const o = { apk: DEFAULT_APK, fresh: false, build: false, install: true, only: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--fresh') o.fresh = true;
    else if (a === '--build') o.build = true;
    else if (a === '--no-install') o.install = false;
    else if (a === '--apk') o.apk = argv[++i];
    else if (a === '--only') o.only = argv[++i].split(',').map(Number);
    else throw new Error(`不认识参数 ${a}。用法：node dev/e2e/phone-full.mjs [--fresh] [--build] [--apk <路径>] [--no-install] [--only 3,4]`);
  }
  return o;
}
const options = parseArgs(process.argv.slice(2));
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const out = path.join(process.env.ES_PHONE_E2E_ROOT || 'D:/tmp/es-e2e', `phone-full-${stamp}`);
fs.mkdirSync(out, { recursive: true });

const SCOPES = [
  '新装首启：引导、词汇量测试、内置词表、每日新词「滑一下」',
  '词库：手动加词、英英释义自动补全、词条详情、例句、备注、闪卡、搜索、今天卡片',
  '查词：各处点词，看查词卡有没有「加入词库」',
  '考察（首考 + 复习）：答对/答错/忘记了/出错了/记一笔、结果页、复检、中途退出',
  'AI 小窗：让 AI 看、问 AI、AI 给例句、AI 帮看释义、慢回模式、切页',
  '写作练习',
  '随手记',
  '精听 / 看剧',
  '设置：字号、同步、备份/诊断、检查更新',
  '切后台再回来、强行停止再打开',
  '手机窄屏布局',
];
const result = {
  startedAt: new Date().toISOString(), out, options,
  scopes: SCOPES.map((title, i) => ({ n: i + 1, title, status: '未跑', reason: '', notes: [] })),
  findings: [], shots: [], pageErrors: [], fakeModel: null,
};
const save = () => fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));

let phone; let page; let fake; let reversePort = 0; let current = 0;
const scope = n => result.scopes[n - 1];
const note = text => { scope(current).notes.push(text); console.log(`  [${current}] ${text}`); };
// 记一条疑似产品问题（severity：丢数据 / 用不了 / 难用 / 外观）
const finding = (severity, where, text, shotFile = '') => {
  result.findings.push({ scope: current, severity, where, text, shot: shotFile });
  console.log(`  [${current}] 问题(${severity}) ${where}：${text}`);
};
const ev = (fn, ...args) => page.evaluate(fn, ...args);
const exists = sel => ev(s => { const e = document.querySelector(s); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }, sel);
const body = () => ev(() => document.body.innerText);
const tap = (sel, o) => page.click(sel, { timeout: 8000, ...o });
const tapText = (text, o) => page.clickText(text, { timeout: 8000, ...o });
const tryTap = async sel => { try { await tap(sel); return true; } catch { return false; } };
const textOf = sel => ev(s => document.querySelector(s)?.innerText ?? null, sel);
const waitMs = sleep;
const pressEscape = async () => {
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
};

let shotNo = 0;
async function shot(name, { native = true, check = true } = {}) {
  shotNo += 1;
  const base = `${String(shotNo).padStart(3, '0')}-s${current}-${name}`;
  const web = path.join(out, `${base}.png`);
  try { await page.screenshot(web, { full: false }); } catch (e) { console.log(`截图失败 ${name}: ${e.message}`); }
  let nat = '';
  if (native) { try { nat = path.join(out, `${base}-native.png`); await phone.nativeShot(nat); } catch (e) { nat = ''; } }
  result.shots.push({ scope: current, name, web, native: nat });
  if (check) {
    // 自动版式检查：横向溢出、超出屏幕的可见按钮/输入框
    const bad = await ev(() => {
      const w = document.documentElement.clientWidth;
      const over = document.documentElement.scrollWidth > w + 1;
      const cut = [...document.querySelectorAll('button,input,textarea,select,a')].filter(e => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (r.right > w + 2 || r.left < -2);
      }).slice(0, 5).map(e => (e.dataset.testid || e.innerText || e.tagName).toString().slice(0, 24));
      const small = [...document.querySelectorAll('button')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 28 && (e.innerText || '').trim().length > 0; }).length;
      return { over, cut, small, w };
    }).catch(() => null);
    if (bad && (bad.over || bad.cut.length)) finding('外观', name, `横向溢出=${bad.over}，超出屏幕的控件：${bad.cut.join('、')}（视口宽 ${bad.w}）`, web);
  }
  return web;
}

// 在容器里找到某个英文词在屏幕上的位置并真实点一下（模拟手指点词）
async function clickWord(containerSel, word, { nth = 0 } = {}) {
  const pos = await ev((sel, w, n) => {
    const root = sel ? document.querySelector(sel) : document.body;
    if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let count = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const m = new RegExp(`\\b${w}\\b`, 'i').exec(node.data);
      if (!m) continue;
      const el = node.parentElement;
      if (el.closest('button,input,textarea,a')) continue;
      if (count++ < n) continue;
      el.scrollIntoView({ block: 'center' });
      const range = document.createRange();
      range.setStart(node, m.index); range.setEnd(node, m.index + w.length);
      const r = range.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return null;
  }, containerSel, word, nth);
  if (!pos) return false;
  await waitMs(250);
  const again = await ev((sel, w) => {
    const root = sel ? document.querySelector(sel) : document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const m = new RegExp(`\\b${w}\\b`, 'i').exec(node.data);
      if (!m || node.parentElement.closest('button,input,textarea,a')) continue;
      const range = document.createRange();
      range.setStart(node, m.index); range.setEnd(node, m.index + w.length);
      const r = range.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return null;
  }, containerSel, word);
  const p = again || pos;
  await page.mouseClick(p.x, p.y);
  return true;
}

// 点词后看查词卡：返回 { card, add, inVocab }
async function lookupState(label) {
  // 110：在线查词要几秒，原来只等 1.8 秒会在「正在查词…」时就判没有查词卡。改成轮询：出现「加入词库 / 已在词库」就停，最多 25 秒。
  await waitMs(1800);
  for (let i = 0; i < 23; i++) {
    const done = await ev(() => !!document.querySelector('[data-testid=lookup-add-vocab],[data-testid=lookup-in-vocab]'));
    if (done) break;
    await waitMs(1000);
  }
  const s = await ev(() => ({
    // 查词卡 = 浮在最上层（z-index ≥ 70）、不是 AI 小窗/复习遮罩的定位元素，且里面有「加入词库/已在词库」或喇叭按钮之类
    card: [...document.querySelectorAll('div,aside,section')].some(e => {
      const st = getComputedStyle(e);
      if (!['fixed', 'absolute'].includes(st.position) || Number(st.zIndex) < 70) return false;
      const r = e.getBoundingClientRect();
      if (r.width < 120 || r.height < 60 || r.width > innerWidth - 4 && r.height > innerHeight - 4) return false;
      if (e.matches('[data-testid=ai-panel],[data-testid=recall],[role=dialog],[data-testid=ai-backdrop]')) return false;
      return /加入词库|已在词库|释义|音标|\/[^/\s]+\//.test(e.innerText) || !!e.querySelector('[data-testid^=lookup-]');
    }) || !!document.querySelector('[data-testid^=lookup-]'),
    add: !!document.querySelector('[data-testid=lookup-add-vocab]'),
    inVocab: !!document.querySelector('[data-testid=lookup-in-vocab]'),
    tail: document.body.innerText.slice(-260).replace(/\s+/g, ' '),
  }));
  return { label, ...s };
}
async function closeLookup() {
  await pressEscape(); await waitMs(300);
  // 手机没有 Esc：点卡外的空白处（顶部标题）
  await page.mouseClick(200, 6); await waitMs(300);
}

const invoke = async (command, args = {}) => {
  const r = await ev(async (cmd, payload) => {
    try { return { value: await window.__TAURI_INTERNALS__.invoke(cmd, payload) }; } catch (e) { return { error: typeof e === 'string' ? e : String(e) }; }
  }, command, args);
  if (r.error) throw new Error(`${command} 失败：${r.error}`);
  return r.value;
};

const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = localDate();

// 种子数据：5 个待首考新词（两期）+ 3 个今天到期的 L1 词，都带英英释义和例句
const NEW_WORDS = [
  ['exacerbate', '8.25', 'Without more investment, the policy could exacerbate the housing shortage.'],
  ['mitigate', '8.25', 'Governments introduced new measures to mitigate the effects of rising prices.'],
  ['comprise', '8.25', 'The course will comprise six core modules and two electives.'],
  ['sustain', '8.25', 'Few small farms can sustain such high costs for long.'],
  ['allocate', '9.24', 'The council will allocate funds to the new library project.'],
];
const DUE_WORDS = [
  ['evaluate', '7.10', 'Researchers must evaluate the evidence before publishing conclusions.'],
  ['resilient', '7.10', 'Island economies must become more resilient to cope with storms.'],
  ['derive', '7.10', 'Many English words derive from Latin roots.'],
];
async function seedLibrary() {
  const mk = ([word, issue], status, level) => ({
    id: `${word}@${issue}`, word, status, level, note: '', line: 2, raw: `| ${word} | ${issue} | ${today} | ${status} | — |`,
    issue, addedAt: today, due: level ? today : '',
  });
  const reviewWords = [...NEW_WORDS.map(w => mk(w, '🌱待考察', null)), ...DUE_WORDS.map(w => mk(w, 'L1', 1))];
  const byIssue = new Map();
  for (const [word, issue, sentence] of [...NEW_WORDS, ...DUE_WORDS]) {
    const list = byIssue.get(issue) ?? []; list.push([word, sentence]); byIssue.set(issue, list);
  }
  const issues = [...byIssue.entries()].map(([issue, list]) => ({
    fileName: `2026${issue.split('.').map(x => x.padStart(2, '0')).join('')}.md`,
    content: `## 词单分析\n${list.map(([word, sentence], i) => `${i + 1}. **${word}** v. — to ${word} something in a formal way（${word} 的中文意思 ${i + 1}）；*${sentence}*`).join('\n')}\n`,
  }));
  await invoke('vocab_import', { request: {
    upgrade: { fileName: 'empty.md', content: '# 学术升级库\n' }, review: { fileName: 'phone-full.md', content: '# 词汇总词库\n' },
    entries: [{ id: 'dummy@1.1', line: 2, raw: '| dummy |', plain: 'dummy', upgrade: 'dummy', source: '测试', note: '' }],
    examples: [], selfChecks: [], reviewWords, warnings: { upgrade: [], review: [] },
  } });
  await invoke('vocab_definition_import', { request: { issues, eagp: null } });
}

// 每项开始前回到干净的词库首页（刷新页面丢掉残留的弹层 / 闪卡 / 小窗状态；localStorage 里的设置还在）
async function home() {
  await page.reload(); await page.waitReady('button'); await page.dismissOnboarding();
  await tapText(['词库']).catch(() => {}); await waitMs(900);
}
async function openVocabTab(label) {
  await tapText(['词库']); await waitMs(500);
  if (label) { await tap(`[data-testid=vocab-segments] [role=tab]:nth-child(${label})`).catch(() => {}); await waitMs(400); }
}
async function clickSegment(name) {
  await page.clickText(name, { selector: '[data-testid=vocab-segments] button, [data-testid=vocab-segments] [role=tab]', exact: false, timeout: 6000 });
  await waitMs(500);
}
async function openEntry(word) {
  await clickSegment('浏览');
  await page.type('[data-testid=vocab-search]', word).catch(() => {});
  await waitMs(600);
  const ok = await ev(w => { const row = [...document.querySelectorAll('[data-testid=vocab-list] button')].find(x => x.innerText.trim().toLowerCase().startsWith(w)); if (!row) return false; row.click(); return true; }, word);
  await waitMs(800);
  return ok;
}

// ---------------------------------------------------------------------------
const steps = {};

steps[1] = async () => {
  await shot('onboarding-goal');
  if (!(await exists('[data-testid=onboarding]'))) { note('没有出现首次引导（应用不是新装状态？）'); }
  else {
    await tap('[data-testid=goal-cet]'); await waitMs(500); await tap('[data-testid=goal-next]'); await waitMs(900);
    await shot('onboarding-test-intro');
    await tap('[data-testid=test-start]'); await waitMs(600);
    await shot('level-test-q1');
    let answered = 0;
    for (let i = 0; i < 80; i++) {
      if (await exists('[data-testid=level-result]')) break;
      const clicked = await ev(i => { const b = document.querySelector(i % 7 === 0 ? '[data-testid=level-yes]' : '[data-testid=level-no]'); if (!b) return false; b.click(); return true; }, i);
      if (clicked) answered += 1;
      await waitMs(180);
    }
    note(`词汇量测试答了 ${answered} 个词`);
    await shot('level-result');
    const res = await textOf('[data-testid=level-result]');
    note(`测试结果文字：${(res || '无').replace(/\s+/g, ' ').slice(0, 160)}`);
    await tryTap('[data-testid=test-next]'); await waitMs(600);
    await shot('onboarding-perday');
    await tryTap('[data-testid=perday-finish]'); await waitMs(1000);
  }
  await shot('library-after-onboarding');
  // 内置词表 + 每日新词
  const text = await body();
  note(`首页「今日新词」：${/今日新词[^\n]*/.exec(text)?.[0] ?? '未找到'}`);
  if (await tryTap('[data-testid=daily-open]')) {
    await waitMs(800); await shot('daily-deck');
    const t0 = await textOf('[data-testid=daily-word]');
    await tryTap('[data-testid=daily-flashcard]'); await waitMs(400); await shot('daily-flip');
    note(`每日新词第一张：${t0}`);
    await tryTap('[data-testid=daily-take]'); await waitMs(500);
    await tryTap('[data-testid=daily-known]'); await waitMs(500);
    await shot('daily-after-2');
    await tryTap('[data-testid=daily-close]'); await waitMs(500);
  } else note('没找到「开始滑」入口（daily-open）');
};

steps[2] = async () => {
  await seedLibrary();
  await page.reload(); await page.waitReady('button'); await page.dismissOnboarding();
  await tapText(['词库']); await waitMs(1200);
  await shot('library-seeded');
  note(`种子数据导入后首页：${(await body()).replace(/\s+/g, ' ').slice(0, 140)}`);
  // 手动加词（没导入词典，英英释义留空，用有道补）
  await tap('[data-testid=vocab-fab-toggle]').catch(() => {});
  await waitMs(400); await shot('fab-open');
  await tap('[data-testid=vocab-add]');
  await page.waitFor('[data-testid=manual-add-form]'); await waitMs(500);
  await page.type('[data-testid=manual-word]', 'ubiquitous');
  await page.type('[data-testid=manual-chinese]', '无处不在的');
  await shot('manual-form-filled');
  if (await tryTap('[data-testid=manual-lookup]')) {
    await waitMs(6000); await shot('manual-after-lookup');
    const eng = await ev(() => document.querySelector('[data-testid=manual-english]')?.value ?? null);
    const lookupNote = await textOf('[data-testid=manual-lookup-note]');
    note(`手动加词点「查词典预填」后，英英释义框=「${eng}」，提示=「${lookupNote}」`);
    if (!eng) finding('难用', '手动加词', '没有导入词典时，点查词典预填后英英释义仍为空（对应 Notion 第 2 条；注意本次 AI 是假模型，AI 兜底那步不算数，在线词典是否真没返回要再核）', result.shots.at(-1).web);
  } else note('手动加词表单里没有 manual-lookup 按钮');
  await tap('[data-testid=manual-save]'); await waitMs(1500);
  await shot('manual-saved');
  note(`保存后提示：${(await textOf('[data-testid=manual-toast]') ?? '无').replace(/\s+/g, ' ')}`);
  // 详情
  await clickSegment('浏览');
  const ok = await openEntry('ubiquitous');
  note(`在浏览里搜到并点开 ubiquitous：${ok}`);
  await shot('entry-ubiquitous');
  const detail = (await body()).replace(/\s+/g, ' ');
  note(`词条页文字片段：${detail.slice(0, 220)}`);
  const hasEn = /ubiquitous[^]*?(present|everywhere|found)/i.test(detail);
  note(`词条页有没有英英释义内容：${hasEn}`);
  // 备注
  if (await tryTap('[data-testid=note-open]')) {
    await page.type('[data-testid=note-input]', '这是测试备注 note one').catch(() => {});
    await tryTap('[data-testid=note-save]'); await waitMs(800); await shot('note-saved');
  } else note('词条页没找到 note-open（备注入口）');
  // 例句：自己写 + AI 检查（存改后的）
  await openEntry('mitigate');
  await shot('entry-mitigate');
  if (await tryTap('[data-testid=example-own-open]')) {
    await page.type('[data-testid=own-input]', 'We must mitigate the very bad effect.').catch(() => {});
    await shot('own-input');
    await tryTap('[data-testid=own-check]'); await waitMs(500); await shot('own-check-started');
    await page.waitFor('[data-testid=own-result], [data-testid=ai-panel] [data-testid=own-result]', { timeout: 30000 }).catch(() => note('等 30 秒没等到 AI 检查结果'));
    await shot('own-result');
    note(`AI 检查结果区：${(await textOf('[data-testid=own-result]') ?? '无').replace(/\s+/g, ' ').slice(0, 200)}`);
    if (await tryTap('[data-testid=own-save-fixed]')) {
      await waitMs(1000); await shot('own-saved-fixed');
      const sentences = await ev(() => [...document.querySelectorAll('[data-testid=example-sentence]')].map(e => e.innerText));
      note(`选「存改后的」后，例句列表：${JSON.stringify(sentences)}`);
      if (!sentences.some(s => s.includes('stayed resilient'))) finding('难用', '例句', '选「存改后的」后，列表里没有 AI 改后的句子（假模型改后句是 The team stayed resilient after the setback.）', result.shots.at(-1).web);
    } else note('没找到「存改后的」按钮 own-save-fixed');
  } else note('没找到「自己写」入口 example-own-open');
  // 闪卡
  await tapText(['词库']); await waitMs(500);
  if (await clickSegmentTry('闪卡') || await tryTap('[data-testid=due-start]')) {
    await waitMs(1000); await shot('flashcards');
  }
  // 搜索
  await clickSegment('浏览');
  await page.type('[data-testid=vocab-search]', 'resil').catch(() => {});
  await waitMs(600); await shot('search-resil');
  note(`搜 resil 的结果数：${await textOf('[data-testid=vocab-count]')}`);
  await page.type('[data-testid=vocab-search]', '').catch(() => {});
  // 今天卡片与连续天数
  await clickSegment('词库').catch(() => {});
  await ev(() => window.scrollTo(0, 0)); await waitMs(300);
  note(`今天卡片文字：${(await body()).match(/今天[^\n]*\n[^\n]*\n[^\n]*/)?.[0]?.replace(/\n/g, ' / ') ?? '未找到'}`);
};
async function clickSegmentTry(name) { try { await clickSegment(name); return true; } catch { return false; } }

steps[3] = async () => {
  await home();
  const results = [];
  const probe = async (label, fn) => {
    try {
      const ok = await fn();
      if (!ok) { results.push({ label, card: false, add: false, note: '没点到词' }); return; }
      const s = await lookupState(label); results.push(s);
      await shot(`lookup-${label}`, { check: false });
      if (s.card && !s.add && !s.inVocab) finding('难用', label, `点词弹出查词卡，但卡上没有「加入词库」`, result.shots.at(-1).web);
      await closeLookup();
    } catch (e) { results.push({ label, error: e.message }); }
  };
  await openEntry('mitigate');
  await probe('词条页例句', () => clickWord('', 'effects'));
  await probe('词条页英英释义', () => clickWord('', 'formal'));
  // 考察作答中 / 结果页 / 复检（在步骤 4 里更完整地测，这里只记入口）
  result.lookupMatrix = results;
  for (const r of results) note(`查词：${r.label} → 查词卡=${r.card}，加入词库=${r.add}，已在词库=${r.inVocab}${r.error ? '，出错 ' + r.error : ''}`);
};

steps[4] = async () => {
  await home();
  await clickSegmentTry('词库');
  await ev(() => window.scrollTo(0, 0));
  await tryTap('[data-testid=first-test-start]');
  await waitMs(1500); await shot('first-test-start');
  // 预习页（逐词）：全部「下一个」到「开始答题」
  for (let i = 0; i < 10 && await exists('[data-testid=first-test-preview]'); i++) {
    await tryTap('[data-testid=first-preview-next]'); await waitMs(400);
  }
  await page.waitFor('[data-testid=recall-screen], [data-testid=recall]', { timeout: 20000 }).catch(() => note('没进入答题屏'));
  await waitMs(1500);
  await shot('recall-question');
  const kinds = await ev(() => [...document.querySelectorAll('[data-testid=recall-format]')].map(e => e.innerText));
  note(`第一屏题型标签：${JSON.stringify(kinds)}`);
  // 作答中点题面里的词 / 英文释义里的词
  const ctx = await ev(() => document.querySelector('[data-testid=recall-context], [data-testid=recall-question]')?.innerText ?? '');
  const probeWord = (ctx.match(/\b[a-z]{5,}\b/gi) || []).find(w => !/_/.test(w));
  if (probeWord) {
    await clickWord('[data-testid=recall]', probeWord);
    const s = await lookupState('作答中题面');
    await shot('lookup-answering', { check: false });
    note(`作答中点题面「${probeWord}」→ 查词卡=${s.card}，加入词库=${s.add}`);
    if (s.card && !s.add) finding('难用', '考察作答中', `作答中点题面英文词弹出查词卡，没有「加入词库」。原因：RecallReview.tsx:915 作答中 addSource 为 undefined（设计如此，对应 Notion 第 3 条）`, result.shots.at(-1).web);
    await closeLookup();
  }
  // 填写：第 1 题故意答错，第 2 题点「忘记了」，其余写目标词
  const inputs = await ev(() => [...document.querySelectorAll('[id^=recall-input-]')].map(e => e.id));
  note(`第一屏输入框：${inputs.join(',')}`);
  for (let i = 0; i < inputs.length; i++) {
    if (i === 0) await page.type(`#${inputs[i]}`, 'wrongword');
    else if (i === 1) { await tryTap('[data-testid=recall-forgot]'); }
    else await page.type(`#${inputs[i]}`, ['exacerbate', 'mitigate', 'comprise', 'sustain', 'allocate'][i] ?? 'mitigate');
  }
  await shot('recall-filled');
  note(`点最后一题的「这题出错了」入口：${await ev(() => { const bs = [...document.querySelectorAll('[data-testid=recall-flag]')]; const b = bs[bs.length - 1]; if (!b) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true; })}`);
  await waitMs(500); await shot('recall-flag');
  await tryTap('[data-testid=recall-note-toggle]'); await waitMs(400);
  await tryTap('[data-testid=recall-submit]'); await waitMs(3000);
  await shot('recall-judged');
  const results = await ev(() => [...document.querySelectorAll('[data-testid=recall-result]')].map(e => e.dataset.kind + '/' + e.dataset.correct));
  note(`第一屏判分：${JSON.stringify(results)}`);
  // 判分后点词
  if (results.length) {
    const t = await ev(() => document.querySelector('[data-testid=recall-result]')?.innerText ?? '');
    const w = (t.match(/\b[a-z]{6,}\b/gi) || [])[0];
    if (w) {
      await clickWord('[data-testid=recall-result]', w);
      const s = await lookupState('判分后结果');
      await shot('lookup-judged', { check: false });
      note(`判分后点「${w}」→ 查词卡=${s.card}，加入词库=${s.add}，已在词库=${s.inVocab}`);
      await closeLookup();
    }
  }
  // 下一屏 → 结果页
  for (let i = 0; i < 6; i++) {
    if (await exists('[data-testid=recall-summary]')) break;
    if (await exists('[data-testid=recall-next]')) {
      await ev(() => document.querySelector('[data-testid=recall-next]')?.scrollIntoView({ block: 'center' }));
      await tryTap('[data-testid=recall-next]'); await waitMs(1500);
    }
    const ins = await ev(() => [...document.querySelectorAll('[id^=recall-input-]')].filter(e => !e.disabled && !e.readOnly).map(e => e.id));
    for (const id of ins) await page.type(`#${id}`, 'mitigate').catch(() => {});
    if (ins.length) { await tryTap('[data-testid=recall-submit]'); await waitMs(2500); }
  }
  await page.waitFor('[data-testid=recall-summary]', { timeout: 15000 }).catch(() => note('没到结果页'));
  await shot('recall-summary');
  const sum = (await textOf('[data-testid=recall-summary]') ?? '').replace(/\s+/g, ' ');
  note(`结果页文字：${sum.slice(0, 300)}`);
  const hasAiSentence = await ev(() => ({ own: !!document.querySelector('[data-testid=example-own-open],[data-testid=recall-example-entry]'), gen: !!document.querySelector('[data-testid=example-generate]') }));
  note(`结果页里有没有「自己造句 / AI 造句」入口：${JSON.stringify(hasAiSentence)}`);
  // 110：106 之后结果页的入口是「趁热造个句」面板（直接展开、每词有输入框和「让 AI 看看」），不再找旧的 example-generate。
  const hotPanel = /趁热造个句/.test(sum) && /让 AI 看看/.test(sum);
  note(`结果页「趁热造个句」面板（含「让 AI 看看」）：${hotPanel}`);
  if (!hotPanel) finding('难用', '考察结果页', '结果页没有「趁热造个句」面板（或没有「让 AI 看看」）。对应 Notion 第 1 条', result.shots.at(-1).web);
  // 结果页点词
  const w2 = (sum.match(/\b[a-z]{6,}\b/gi) || [])[0];
  if (w2) {
    await clickWord('[data-testid=recall-summary]', w2);
    const s = await lookupState('结果页');
    await shot('lookup-summary', { check: false });
    note(`结果页点「${w2}」→ 查词卡=${s.card}，加入词库=${s.add}，已在词库=${s.inVocab}`);
    if (s.card && !s.add && !s.inVocab) finding('难用', '考察结果页', '结果页点词，查词卡没有「加入词库」', result.shots.at(-1).web);
    await closeLookup();
  }
  // 结果页里「我的例句 → 自己写一句 → 让 AI 看看」：AI 小窗能不能点开（对应 Notion 第 5 条）
  try {
    const opened = await ev(() => { const b = [...document.querySelectorAll('[data-testid=recall-summary] summary')].find(x => /我的例句（/.test(x.innerText)); if (!b) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true; });
    await waitMs(1000);
    note(`结果页点开「我的例句」词行：${opened}`);
    const ownOpen = await page.waitFor('[data-testid=example-own-open]', { timeout: 6000 }).then(() => true, () => false);
    if (ownOpen) {
      await ev(() => document.querySelector('[data-testid=example-own-open]').scrollIntoView({ block: 'center' }));
      await tap('[data-testid=example-own-open]'); await waitMs(800);
      await page.waitFor('[data-testid=own-input]', { timeout: 6000 }).catch(() => note('没等到 own-input'));
      await page.type('[data-testid=own-input]', 'We should exacerbate nothing.').catch(() => {});
      await shot('summary-own-input');
      await ev(() => document.querySelector('[data-testid=own-check]')?.scrollIntoView({ block: 'center' }));
      note(`点「让 AI 看看」：${await tryTap('[data-testid=own-check]')}`);
      await waitMs(7000);
      await shot('summary-own-check');      const st = await ev(() => {
        const panel = document.querySelector('[data-testid=ai-panel]');
        const r = panel?.getBoundingClientRect();
        const top = panel ? document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(40, r.height / 2)) : null;
        const fab = document.querySelector('[data-testid=ai-toggle]');
        const fr = fab?.getBoundingClientRect();
        const fabTop = fab ? document.elementFromPoint(fr.left + fr.width / 2, fr.top + fr.height / 2) : null;
        const fs0 = fab ? getComputedStyle(fab) : null; const fr0 = fab?.getBoundingClientRect();
        const stack = fab ? document.elementsFromPoint(fr0.left + fr0.width / 2, fr0.top + fr0.height / 2).slice(0, 4).map(e => (e.dataset.testid || '') + '.' + String(e.className).slice(0, 40)) : null;
        return { fabStyle: fs0 ? { z: fs0.zIndex, pos: fs0.position, pe: fs0.pointerEvents, rect: [Math.round(fr0.left), Math.round(fr0.top), Math.round(fr0.width), Math.round(fr0.height)], vp: [innerWidth, innerHeight] } : null, stack, panelOpen: !!panel, panelOnTop: panel ? panel.contains(top) : null, fab: !!fab, fabClickable: fab ? fab.contains(fabTop) : null, fabCoveredBy: fab && !fab.contains(fabTop) ? ((fabTop?.dataset?.testid || '') + '.' + String(fabTop?.className).slice(0, 60)) : null, ownResultInline: !!document.querySelector('[data-testid=recall-summary] [data-testid=own-result]') };
      });
      note(`结果页 AI 检查造句后：${JSON.stringify(st)}`);
      if (!st.panelOpen && st.fab) {
        await tryTap('[data-testid=ai-toggle]'); await waitMs(1000); await shot('summary-ai-toggle');
        note(`点 AI 按钮后小窗打开：${await exists('[data-testid=ai-panel]')}`);
        const cdpOpened = await exists('[data-testid=ai-panel]') || await exists('[data-testid=ai-sheet-handle]');
        let nativeOpened = null;
        if (!cdpOpened) {
          const hit = await phone.nativeTapText('打开 AI 小窗').catch(() => false);
          await waitMs(1200); await shot('summary-ai-toggle-native-tap');
          nativeOpened = await exists('[data-testid=ai-sheet-handle]') || await exists('[data-testid=ai-panel]');
          note(`CDP 点 AI 按钮没打开；改用手机原生点击（${JSON.stringify(hit)}）：小窗打开=${nativeOpened}`);
        }
        if (!cdpOpened && !nativeOpened) finding('用不了', '考察结果页', '结果页让 AI 检查造句后，AI 按钮看得见但点不开小窗（CDP 点击无效；手机原生点击没能验证，uiautomator 找不到该按钮）。原因：RecallReview.tsx:279-300 把遮罩的所有兄弟节点设为 inert，AI 小窗宿主也被设成 inert', result.shots.at(-1).web);
        await tryTap('[data-testid=ai-close]');
      } else if (st.panelOpen && !st.panelOnTop) finding('用不了', '考察结果页', 'AI 小窗被考察遮罩盖住，点不到', result.shots.at(-1).web);
    } else note('结果页里没找到「自己写一句」入口');
  } catch (e) { note(`结果页 AI 检查造句这段脚本出错：${e.message.split('\n')[0]}`); }
  // 复检（结果页里每个答错的词有「换个语境再练」）
  if (await exists('[data-testid=recall-recheck]')) {
    await ev(() => document.querySelector('[data-testid=recall-recheck]').scrollIntoView({ block: 'center' }));
    await tap('[data-testid=recall-recheck]'); await waitMs(7000);
    await shot('recheck');
    const mode = await ev(() => ({ textInput: !!document.querySelector('[data-testid=recheck-input]'), selfCheck: !!document.querySelector('[data-testid=recheck-self-correct]'), text: (document.querySelector('[data-testid=recheck-card]')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 220) }));
    note(`复检题：${JSON.stringify(mode)}。走 DuePanel/FirstTestPanel 的 makeRecheck → prepareRecheck（107 起：先出造句题，AI 不可用才回退填空；造句题 selfCheck 的输入框是 textarea，format 标签为「造句」）`);
    if (mode.textInput) {
      const w = (mode.text.match(/\b[a-z]{7,}\b/gi) || [])[0];
      if (w) {
        await clickWord('[data-testid=recheck-card]', w);
        const s = await lookupState('复检作答中'); await shot('lookup-recheck', { check: false });
        note(`复检作答中点「${w}」→ 查词卡=${s.card}，加入词库=${s.add}`);
        await closeLookup();
      }
      await page.type('[data-testid=recheck-input]', 'sample').catch(() => {});
      await tryTap('[data-testid=recheck-submit]'); await waitMs(3000); await shot('recheck-judged');
      note(`复检判分后：${(await textOf('[data-testid=recheck-result]') ?? '无').replace(/\s+/g, ' ').slice(0, 160)}`);
    }
  } else note('结果页没有「换个语境再练」(recall-recheck)');
  await tryTap('[data-testid=recall-finish]'); await waitMs(800);
  // 复习（到期词）+ 中途退出再进来
  await tapText(['词库']); await waitMs(600);
  await ev(() => window.scrollTo(0, 0));
  if (await tryTap('[data-testid=due-recall-start]')) {
    await waitMs(2500); await shot('due-recall');
    const before = await ev(() => document.querySelector('[data-testid=recall-progress]')?.innerText ?? '');
    await tapText(['退出']).catch(() => {}); await waitMs(800);
    await shot('due-after-exit');
    await tryTap('[data-testid=due-recall-start]'); await waitMs(2500);
    const after = await ev(() => document.querySelector('[data-testid=recall-progress]')?.innerText ?? '');
    note(`复习中途退出再进：进度 ${before} → ${after}`);
    await shot('due-reenter');
    await tapText(['退出']).catch(() => {});
  } else note('没找到「开始复习（记进度）」 due-recall-start');
};

steps[5] = async () => {
  await home();
  const toggle = '[data-testid=ai-toggle]';
  await shot('ai-fab');
  if (!(await tryTap(toggle))) { note('没找到 AI 按钮 ai-toggle'); return; }
  await waitMs(800); await shot('ai-open');
  await page.type('[data-testid=ai-ask-input]', '请解释 mitigate 的用法').catch(() => note('没有提问输入框'));
  note(`提问发送按钮状态：${JSON.stringify(await ev(() => { const b = document.querySelector('[data-testid=ai-ask-send]'); return b ? { disabled: b.disabled, w: b.getBoundingClientRect().width } : null; }))}`);
  await tryTap('[data-testid=ai-ask-send]');
  await waitMs(2500);
  if (await ev(() => (document.querySelector('[data-testid=ai-ask-input]')?.value ?? '') !== '')) { note('第一次点发送 2.5 秒后输入框还有字、没发出去（可能是软键盘弹出把按钮顶位，脚本再点一次）'); await tryTap('[data-testid=ai-ask-send]'); }
  await page.waitFor('[data-testid=ai-reply], [data-testid=ai-task-text]', { timeout: 30000 }).catch(() => note('没等到 AI 回复'));
  await waitMs(1500); await shot('ai-asked');
  note(`提问后小窗里的提示：${await ev(() => [...document.querySelectorAll('[data-testid=ai-panel] [role=alert], [data-testid=ai-sheet-handle] ~ * [role=alert]')].map(e => e.innerText).join('|') || null)} ；输入框里还有：${await ev(() => document.querySelector('[data-testid=ai-ask-input]')?.value ?? null)}`);
  note(`问 AI 回复：${(await textOf('[data-testid=ai-task-text]') ?? await textOf('[data-testid=ai-reply]') ?? '无').slice(0, 120)}`);
  // 慢回：30 秒才回；中途切页看任务是否还在
  fake.setDelay(30000);
  await page.type('[data-testid=ai-ask-input]', '慢回测试：再解释一次').catch(() => {});
  await tryTap('[data-testid=ai-ask-send]'); await waitMs(5000);
  await shot('ai-slow-5s');
  note(`慢回 5 秒时小窗文字：${(await textOf('[data-testid=ai-panel]') ?? '').replace(/\s+/g, ' ').slice(-200)}`);
  await tryTap('[data-testid=ai-close]'); await waitMs(500);
  await tapText(['设置']); await waitMs(800); await tapText(['词库']); await waitMs(500);
  await tryTap(toggle); await waitMs(600); await shot('ai-after-page-switch');
  const status = await ev(() => [...document.querySelectorAll('[data-testid=ai-task]')].map(e => e.innerText.replace(/\s+/g, ' ').slice(0, 80)));
  note(`切页回来后小窗任务：${JSON.stringify(status)}`);
  fake.setDelay(0);
  await waitMs(30000); await shot('ai-slow-done');
  await tryTap('[data-testid=ai-close]');
  // AI 给例句 / 帮看释义（词条页）
  await openEntry('mitigate');
  if (await tryTap('[data-testid=example-ai-open]') || await page.clickText('AI 给例句', { exact: false, timeout: 4000 }).then(() => true, () => false)) {
    await waitMs(1000); await page.clickText('让 AI 写', { exact: false, timeout: 4000 }).catch(() => note('没找到「让 AI 写 2–3 句」二级按钮'));
    await waitMs(9000); await shot('example-generate');
    note(`AI 给例句：小窗开了=${await exists('[data-testid=ai-panel]')}`);
  } else note('词条页没有「AI 给例句」按钮 example-generate');
  await tryTap('[data-testid=ai-close]');
  if (await tryTap('[data-testid=def-en-ai]')) { await waitMs(8000); await shot('def-ai'); }
  else note('词条页没有「AI 帮我看看」释义按钮 def-en-ai');
};

steps[6] = async () => {
  scope(6).status = '跳过';
  scope(6).reason = '手机版导航只有「笔记 / 词库 / 设置」（utils/platform.ts navStates：mobile 只返回 NOTES、VOCAB、SETTINGS），写作练习（教练页）在手机上没有入口。';
};
steps[7] = async () => {
  await home();
  await tryTap('[data-testid=vocab-fab-toggle]'); await waitMs(300);
  if (await tryTap('[data-testid=quicknote-quick]')) {
    await waitMs(600); await shot('quicknote-sheet');
    await page.type('[data-testid=quicknote-sheet-input]', 'ephemeral').catch(() => {});
    note(`保存前 save 按钮可点：${await ev(() => { const b = document.querySelector('[data-testid=quicknote-sheet-save]'); return b ? !b.disabled : null; })}`);
    await tryTap('[data-testid=quicknote-sheet-save]'); await waitMs(3000); await shot('quicknote-saved');
    note(`随手记保存后：弹层还在=${await exists('[data-testid=quicknote-sheet]')}，错误=${await textOf('[data-testid=quicknote-sheet-error]')}，提示=${await textOf('[data-testid=quicknote-toast]')}`);
  } else note('没找到随手记入口 quicknote-quick');
  await clickSegmentTry('随手记'); await waitMs(800); await shot('quicknotes-tab');
  note(`随手记页：${(await body()).replace(/\s+/g, ' ').slice(0, 240)}`);
};
steps[8] = async () => {
  scope(8).status = '跳过';
  scope(8).reason = '手机版没有精听 / 看剧入口（导航只有词库、设置；App.tsx 手机初始页是 VOCAB）。词库里的「录笔记」和精听词条仅在电脑端产生。';
};
steps[9] = async () => {
  await home();
  await tapText(['设置']); await waitMs(1000); await shot('settings');
  const tabs = await ev(() => [...document.querySelectorAll('[role=tab], main button')].map(e => e.innerText.trim()).filter(Boolean).slice(0, 40));
  note(`设置页按钮/标签：${JSON.stringify(tabs)}`);
  for (const name of ['闪卡', '卡片', '字号']) {
    if (await ev(n => [...document.querySelectorAll('button,[role=tab]')].some(e => e.innerText.trim() === n), name)) { await tapText([name]); await waitMs(600); await shot(`settings-${name}`); break; }
  }
  for (const name of ['同步', '备份', '诊断', '关于', '更新']) {
    if (await ev(n => [...document.querySelectorAll('button,[role=tab]')].some(e => e.innerText.trim().includes(n)), name)) {
      await page.clickText(name, { exact: false, timeout: 4000 }).catch(() => {}); await waitMs(700); await shot(`settings-${name}`);
    }
  }
  note(`设置页全文开头：${(await body()).replace(/\s+/g, ' ').slice(0, 300)}`);
};
steps[10] = async () => {
  await home();
  const before = (await body()).replace(/\s+/g, ' ').slice(0, 120);
  await phone.toBackground(); await waitMs(4000); await phone.toForeground(); await waitMs(2500);
  await shot('after-background');
  const after = (await body()).replace(/\s+/g, ' ').slice(0, 120);
  note(`切后台 4 秒再回：首页开头 ${before === after ? '不变' : '变了：' + after}`);
  await page.close();
  await phone.forceStop(); await waitMs(1000); await phone.launch();
  page = await phone.connectPhone({ timeout: 60000 });
  await page.waitReady('button'); await waitMs(2000);
  await shot('after-force-stop');
  const lib = await ev(async () => { try { return await window.__TAURI_INTERNALS__.invoke('vocab_list', {}); } catch (e) { return String(e).slice(0, 80); } });
  note(`强行停止再打开：页面文字开头 ${(await body()).replace(/\s+/g, ' ').slice(0, 100)}；vocab_list 返回类型 ${typeof lib}`);
  fake && await ev((port) => { try { const c = JSON.parse(localStorage.getItem('linguaclip_ai_config') || '{}'); return c.baseUrl; } catch { return null; } }, 0).then(v => note(`AI 配置重启后还在：${v}`));
};
steps[11] = async () => {
  const sizes = [];
  for (const sh of result.shots) sizes.push(sh.name);
  const layout = result.findings.filter(f => f.severity === '外观');
  note(`全程截图 ${result.shots.length} 张，自动版式检查发现 ${layout.length} 处横向溢出/越界；视觉问题以人工看图为准（见问题清单）。`);
};

// ---------------------------------------------------------------------------
async function main() {
  const serial = await findDevice();
  phone = new Phone(serial);
  console.log(`手机 ${serial}`);
  if (options.build) {
    await new Promise((resolve, reject) => {
      const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build:android'], { cwd: APP_ROOT, stdio: 'inherit', windowsHide: true, shell: process.platform === 'win32' });
      child.on('close', code => code === 0 ? resolve() : reject(new Error(`构建失败 ${code}`)));
    });
  }
  if (options.install) result.package = await phone.installApk(options.apk, { fresh: options.fresh });
  if (options.fresh) {
    // --fresh = 新装状态：清掉本应用数据（用户已许可清测试机上的本应用数据），首次引导才会出现
    await phone.forceStop();
    const cleared = await phone.text(['shell', 'pm', 'clear', 'com.englishstudio.app']);
    console.log(`pm clear：${cleared}`);
  }
  fake = await startPhoneFakeModel({ port: 0 });
  reversePort = fake.port;
  await phone.adb(['reverse', `tcp:${reversePort}`, `tcp:${reversePort}`]);
  console.log(`假模型 127.0.0.1:${reversePort}（已 adb reverse）`);
  await phone.forceStop(); await phone.launch();
  page = await phone.connectPhone({ timeout: 60000, skipOnboarding: false });
  await page.waitReady('button');
  await waitMs(2000);
  // 配置假模型（本机假 key），不走真实服务
  await ev(port => localStorage.setItem('linguaclip_ai_config', JSON.stringify({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy-phone-full-key', model: 'fake-phone-full', temperature: 0.7 })), reversePort);

  for (let n = 1; n <= SCOPES.length; n++) {
    if (options.only && !options.only.includes(n)) { scope(n).status = '跳过'; scope(n).reason = '命令行 --only 没选'; continue; }
    current = n;
    console.log(`\n=== ${n}. ${SCOPES[n - 1]}`);
    try {
      await steps[n]();
      if (scope(n).status === '未跑') scope(n).status = '跑了';
    } catch (error) {
      scope(n).status = scope(n).status === '未跑' ? '跑了' : scope(n).status;
      note(`脚本中途没走通：${error.message.split('\n')[0]}`);
      await shot('script-stop', { check: false }).catch(() => {});
    }
    save();
  }
  result.pageErrors = [...(page.errors ?? [])];
  result.fakeModel = fake.requests.map(r => r.kind);
}

try { await main(); } catch (error) {
  console.error(`脚本自身出错：${error.stack || error.message}`);
  result.scriptError = error.stack || error.message;
} finally {
  try { await page?.close(); } catch { /* 忽略 */ }
  try { if (reversePort) await phone.adb(['reverse', '--remove', `tcp:${reversePort}`], { allowFailure: true }); } catch { /* 忽略 */ }
  try { await fake?.close(); } catch { /* 忽略 */ }
  result.finishedAt = new Date().toISOString();
  for (const s of result.scopes) if (s.status === '未跑') { s.status = '跳过'; s.reason ||= '脚本在这之前就停了'; }
  save();
  console.log(`\n全流程体检结束，产物：${out}`);
}
process.exitCode = result.scriptError ? 1 : 0;









