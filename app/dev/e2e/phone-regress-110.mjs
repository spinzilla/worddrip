// 110 真机回归：用真实手指点按（adb input tap）复测 102 体检的 P1–P9。只测不修；AI 用本机假模型，在线词典走真实网络。
// 用法（app 目录）：node dev/e2e/phone-regress-110.mjs [--no-install] [--apk <路径>]
// 产物：D:\tmp\es-e2e\regress-110-<时间>\（截图 + result.json）。退出码 0 = 脚本跑完（产品问题不让脚本失败，写进 result.json 的 checks）。
import fs from 'node:fs';
import path from 'node:path';
import { findDevice, Phone } from './phone.mjs';
import { sleep } from './proc.mjs';
import { startPhoneFakeModel } from '../fixtures/phone-full/fake-model.mjs';

const args = process.argv.slice(2);
const apk = args.includes('--apk') ? args[args.indexOf('--apk') + 1] : 'D:/tmp/es-android/worddrip-arm64-debug.apk';
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const out = path.join('D:/tmp/es-e2e', `regress-110-${stamp}`);
fs.mkdirSync(out, { recursive: true });
const result = { out, checks: [], shots: [], p9: null, log: [] };
const save = () => fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
const log = t => { result.log.push(t); console.log(t); };
const check = (id, ok, text, shotName = '') => { result.checks.push({ id, ok, text, shot: shotName }); console.log(`${ok ? '通过' : '未通过'} ${id}：${text}`); };

let phone; let page; let fake; let cal; let n = 0;
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const exists = sel => ev(s => { const e = document.querySelector(s); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }, sel);
async function shot(name) {
  n += 1; const base = `${String(n).padStart(2, '0')}-${name}`;
  await page.screenshot(path.join(out, `${base}.png`), { full: false }).catch(() => {});
  await phone.nativeShot(path.join(out, `${base}-native.png`)).catch(() => {});
  result.shots.push(base); return base;
}

// 页面 CSS 坐标 → 手机屏幕像素：用两次真实点按标定
async function calibrate() {
  await ev(() => { window.__cal = []; document.addEventListener('pointerdown', e => window.__cal.push([e.clientX, e.clientY]), true); });
  const pts = [[200, 600], [800, 1900]];
  for (const [x, y] of pts) { await phone.adb(['shell', 'input', 'tap', String(x), String(y)]); await sleep(500); }
  const got = await ev(() => window.__cal);
  if (got.length < 2) throw new Error('标定失败：真实点按没有传到页面');
  const sx = (pts[1][0] - pts[0][0]) / (got[1][0] - got[0][0]);
  const sy = (pts[1][1] - pts[0][1]) / (got[1][1] - got[0][1]);
  cal = { sx, sy, ox: pts[0][0] - got[0][0] * sx, oy: pts[0][1] - got[0][1] * sy };
  log(`坐标标定：${JSON.stringify(cal)}`);
}
const tapXY = async (x, y) => { await phone.adb(['shell', 'input', 'tap', String(Math.round(x * cal.sx + cal.ox)), String(Math.round(y * cal.sy + cal.oy))]); };
const centerOf = sel => ev(s => { const e = document.querySelector(s); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; }, sel);
// 真实手指点一个选择器（先滚到中间，等布局稳定再取坐标）
async function fingerTap(sel) {
  const first = await centerOf(sel); if (!first) return false;
  await sleep(350);
  const c = await centerOf(sel); await tapXY(c.x, c.y); await sleep(500); return true;
}
async function fingerTapText(re, within = 'button, summary, [role=button]') {
  const ok = await ev((src, w) => { const rx = new RegExp(src); const e = [...document.querySelectorAll(w)].find(x => rx.test(x.innerText || '') && x.getBoundingClientRect().width > 0); if (!e) return false; e.setAttribute('data-fp', '1'); return true; }, re.source, within);
  if (!ok) return false;
  const r = await fingerTap('[data-fp="1"]'); await ev(() => document.querySelector('[data-fp="1"]')?.removeAttribute('data-fp')); return r;
}
async function wordPos(container, word) {
  return ev((sel, w) => {
    const root = document.querySelector(sel); if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const m = new RegExp(`\\b${w}\\b`, 'i').exec(node.data);
      if (!m || node.parentElement.closest('button,input,textarea,a')) continue;
      node.parentElement.scrollIntoView({ block: 'center' });
      const range = document.createRange(); range.setStart(node, m.index); range.setEnd(node, m.index + w.length);
      const r = range.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return null;
  }, container, word);
}
async function fingerTapWord(container, word) {
  await wordPos(container, word); await sleep(400);
  const p = await wordPos(container, word); if (!p) return false;
  await sleep(300); const p2 = await wordPos(container, word); await tapXY(p2.x, p2.y); return true;
}
const lookupOpen = () => ev(() => ({ add: !!document.querySelector('[data-testid=lookup-add-vocab]'), inVocab: !!document.querySelector('[data-testid=lookup-in-vocab]'), any: !!document.querySelector('[data-testid^=lookup-]') }));
async function closeLookup() { await ev(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))); await tapXY(200, 8 / 1); await sleep(400); }
const invoke = async (command, a = {}) => {
  const r = await ev(async (cmd, payload) => { try { return { value: await window.__TAURI_INTERNALS__.invoke(cmd, payload) }; } catch (e) { return { error: String(e) }; } }, command, a);
  if (r.error) throw new Error(`${command} 失败：${r.error}`); return r.value;
};
const today = (d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)(new Date());
async function seed() {
  const NEW = [['exacerbate', 'Without more investment, the policy could exacerbate the housing shortage.'], ['mitigate', 'Governments introduced new measures to mitigate the effects of rising prices.'], ['comprise', 'The course will comprise six core modules.'], ['sustain', 'Few small farms can sustain such high costs.']];
  const mk = (word, status, level) => ({ id: `${word}@8.25`, word, status, level, note: '', line: 2, raw: `| ${word} | 8.25 | ${today} | ${status} | — |`, issue: '8.25', addedAt: today, due: level ? today : '' });
  await invoke('vocab_import', { request: {
    upgrade: { fileName: 'empty.md', content: '# 学术升级库\n' }, review: { fileName: 'r110.md', content: '# 词汇总词库\n' },
    entries: [{ id: 'dummy@1.1', line: 2, raw: '| dummy |', plain: 'dummy', upgrade: 'dummy', source: '测试', note: '' }],
    examples: [], selfChecks: [], reviewWords: NEW.map(([w]) => mk(w, '🌱待考察', null)), warnings: { upgrade: [], review: [] },
  } });
  await invoke('vocab_definition_import', { request: { issues: [{ fileName: '20260825.md', content: `## 词单分析\n${NEW.map(([w, s], i) => `${i + 1}. **${w}** v. — to ${w} something in a formal way（${w} 的中文意思 ${i + 1}）；*${s}*`).join('\n')}\n` }], eagp: null } });
}
// 悬浮按钮和页面可点控件的重叠：返回被悬浮按钮盖住的控件
const overlapReport = () => ev(() => {
  const fabs = ['[data-testid=ai-toggle]', '[data-testid=vocab-fab-toggle]', '[data-testid=vocab-fab]'].map(s => document.querySelector(s)).filter(Boolean).map(e => ({ n: e.dataset.testid, r: e.getBoundingClientRect() })).filter(f => f.r.width > 0);
  const hit = [];
  for (const b of document.querySelectorAll('button,a,summary,input,textarea')) {
    if (b.closest('[data-testid=ai-toggle],[data-testid=vocab-fab]') || b.dataset.testid === 'ai-toggle' || b.dataset.testid === 'vocab-fab-toggle') continue;
    const r = b.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0 || r.bottom < 0 || r.top > innerHeight) continue;
    for (const f of fabs) {
      const w = Math.min(r.right, f.r.right) - Math.max(r.left, f.r.left); const h = Math.min(r.bottom, f.r.bottom) - Math.max(r.top, f.r.top);
      if (w > 4 && h > 4) hit.push(`${f.n} 盖住 ${(b.dataset.testid || b.innerText || b.tagName).toString().replace(/\s+/g, ' ').slice(0, 20)}（${Math.round(w)}×${Math.round(h)}）`);
    }
  }
  return { fabs: fabs.map(f => f.n), hit };
});

async function main() {
  phone = new Phone(await findDevice());
  log(`手机 ${phone.serial}`);
  if (!args.includes('--no-install')) log(`装包：${JSON.stringify(await phone.installApk(apk, { fresh: true }))}`);
  await phone.forceStop();
  log(`pm clear：${await phone.text(['shell', 'pm', 'clear', 'com.englishstudio.app'])}`);
  fake = await startPhoneFakeModel({ port: 0 });
  await phone.adb(['reverse', `tcp:${fake.port}`, `tcp:${fake.port}`]);
  await phone.launch();
  page = await phone.connectPhone({ timeout: 60000, skipOnboarding: false });
  await page.waitReady('button'); await sleep(2000);
  // 走一遍新手引导（和 phone-full 第 1 项一样），这样首页才有「今日新词」滑卡
  const click = sel => ev(s => { const b = document.querySelector(s); if (!b) return false; b.click(); return true; }, sel);
  if (await exists('[data-testid=onboarding]')) {
    await click('[data-testid=goal-cet]'); await sleep(500); await click('[data-testid=goal-next]'); await sleep(900);
    await click('[data-testid=test-start]'); await sleep(600);
    for (let i = 0; i < 80 && !(await exists('[data-testid=level-result]')); i++) { await click(i % 7 === 0 ? '[data-testid=level-yes]' : '[data-testid=level-no]'); await sleep(180); }
    await click('[data-testid=test-next]'); await sleep(600); await click('[data-testid=perday-finish]'); await sleep(1000);
  }
  await ev(port => localStorage.setItem('linguaclip_ai_config', JSON.stringify({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy-regress-key', model: 'fake-regress', temperature: 0.7 })), fake.port);
  await seed();
  await page.reload(); await page.waitReady('button'); await page.dismissOnboarding(); await sleep(1200);
  await calibrate();

  // ---- P7：今日新词滑卡底部
  await ev(() => window.scrollTo(0, 0));
  if (await fingerTap('[data-testid=daily-open]')) {
    await sleep(900); await ev(() => window.scrollTo(0, document.body.scrollHeight)); await sleep(400);
    const rep = await overlapReport(); const s = await shot('p7-daily-deck');
    check('P7', rep.hit.length === 0, `滑卡页悬浮按钮 ${JSON.stringify(rep.fabs)}；遮挡：${rep.hit.join('；') || '无'}`, s);
    const takeRight = await ev(() => { const b = document.querySelector('[data-testid=daily-take]'); if (!b) return null; const r = b.getBoundingClientRect(); const top = document.elementFromPoint(r.right - 6, r.top + r.height / 2); return { right: Math.round(r.right), coveredBy: b.contains(top) ? null : (top?.dataset?.testid || top?.tagName) }; });
    check('P7b', !!takeRight && !takeRight.coveredBy, `「不认识，收下」右端点位命中：${JSON.stringify(takeRight)}`, s);
    await fingerTap('[data-testid=daily-close]');
  } else check('P7', false, '没找到滑卡入口 daily-open');
  await page.reload(); await page.waitReady('button'); await sleep(1200);

  // ---- 首考：P2 / P3 / P1 / P4 / P8
  await ev(() => window.scrollTo(0, 0));
  await fingerTap('[data-testid=first-test-start]'); await sleep(1500);
  for (let i = 0; i < 10 && await exists('[data-testid=first-test-preview]'); i++) { await ev(() => document.querySelector('[data-testid=first-preview-next]')?.click()); await sleep(400); }
  await page.waitFor('[data-testid=recall]', { timeout: 20000 });
  await sleep(2500); await shot('q-start');
  const kinds = await ev(() => [...document.querySelectorAll('[data-testid=recall-format]')].map(e => e.innerText));
  log(`题型：${JSON.stringify(kinds)}`);
  // P2：作答中真手指点英文释义里的非答案词 something
  const tapped = await fingerTapWord('[data-testid=recall]', 'something');
  let lk = { add: false, inVocab: false, any: false };
  for (let i = 0; i < 25 && !lk.add && !lk.inVocab; i++) { await sleep(1000); lk = await lookupOpen(); } // 在线查词要等一会儿，最多等 25 秒
  const sP2 = await shot('p2-lookup-answering');
  check('P2', tapped && lk.add, `作答中点 something：点到词=${tapped}，查词卡里「加入词库」=${lk.add}，「已在词库」=${lk.inVocab}，有查词卡=${lk.any}`, sP2);
  if (lk.add) {
    await fingerTap('[data-testid=lookup-add-vocab]'); await sleep(2500); await shot('p2-lookup-added');
    const form = await exists('[data-testid=manual-add-form]');
    log(`点「加入词库」后弹出加词表单=${form}（表单里 something 的释义、例句已预填，见截图）`);
    if (form) { await fingerTapText(/^取消$/); await sleep(800); } // 只验证入口，不真的加词，免得改变题目
  } else await closeLookup();
  log(`回到作答界面=${await exists('[data-testid=recall]')}`);
  // P6：作答中点一个在线词典查不到的生造词 zxqvbn，看查词失败提示是不是人话（往题面里塞一个文本节点来点）
  // 注入的新节点不在「可点词」组件里点不动，所以直接把题面释义里的 something 文本改成 zxqvbn（只改显示文本，React 不重渲染就不会还原）
  const zxSwapped = await ev(() => { const w = document.createTreeWalker(document.querySelector('[data-testid=recall]') ?? document.body, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (/\bsomething\b/.test(n.data) && !n.parentElement.closest('button,input,textarea')) { n.data = n.data.replace(/\bsomething\b/, 'zxqvbn'); return true; } return false; });
  log(`P6 替换题面词为 zxqvbn：${zxSwapped}`);
  const zxTapped = await fingerTapWord('[data-testid=recall]', 'zxqvbn');
  let zx = null;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    zx = await ev(() => {
      const el = [...document.querySelectorAll('div,aside,section')].find(e => { const st = getComputedStyle(e); return ['fixed', 'absolute'].includes(st.position) && Number(st.zIndex) >= 70 && !e.matches('[data-testid=recall],[data-testid=ai-panel]') && !e.querySelector('[data-testid=recall]') && /zxqvbn/i.test(e.innerText || ''); });
      const txt = (el?.innerText ?? '').replace(/\s+/g, ' ').trim();
      return { open: !!el, text: txt.slice(0, 400), loading: /正在查|查询中|加载/.test(txt) };
    });
    if (zx.open && !zx.loading) break;
  }
  const sP6 = await shot('p6-lookup-fail');
  const techy = /\b(Error|invoke|undefined|null|Failed to fetch|TypeError|ECONN|HTTP \d{3}|stack)\b|\{|\}|Exception/i.test(zx?.text ?? '');
  const hasCjk = /[一-鿿]/.test(zx?.text ?? '');
  const notFound = /没查到这个词/.test(zx?.text ?? '');
  const fakeReturnedNotFound = fake.requests.some(r => r.kind === 'lookup-not-found');
  check('P6', !!zx?.open && !zx.loading && !techy && hasCjk && notFound && fakeReturnedNotFound, `点生造词 zxqvbn：点到=${zxTapped}，查词卡=${JSON.stringify(zx)}；假模型按未查到返回=${fakeReturnedNotFound}；含技术报错字样=${techy}；有中文说明=${hasCjk}`, sP6);
  if (zx?.open) await closeLookup();
  // 作答：全写目标词（填空）/ 随便写（改写、造句）
  const targets = ['exacerbate', 'mitigate', 'comprise', 'sustain'];
  for (let round = 0; round < 6; round++) {
    if (await exists('[data-testid=recall-summary]')) break;
    const ids = await ev(() => [...document.querySelectorAll('[id^=recall-input-]')].filter(e => !e.disabled && !e.readOnly).map(e => e.id));
    for (let i = 0; i < ids.length; i++) await page.type(`#${ids[i]}`, targets[i % 4]).catch(() => {});
    if (ids.length) { await ev(() => document.querySelector('[data-testid=recall-submit]')?.click()); await sleep(3500); }
    else if (await exists('[data-testid=recall-next]')) { await ev(() => document.querySelector('[data-testid=recall-next]')?.click()); await sleep(1500); }
  }
  await page.waitFor('[data-testid=recall-summary]', { timeout: 20000 }).catch(() => {});
  await sleep(1500); await ev(() => document.querySelector('[data-testid=recall-summary]')?.scrollTo?.(0, 0)); await ev(() => window.scrollTo(0, 0));
  const sum = await ev(() => document.querySelector('[data-testid=recall-summary]')?.innerText ?? '');
  await ev(() => { [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY)).forEach(e => { e.scrollTop = 0; }); document.querySelector('[data-testid=recall-summary]')?.scrollIntoView({ block: 'start' }); });
  await sleep(500);
  const sP3 = await shot('p3-summary-top');
  check('P3', /趁热造个句/.test(sum), `结果页有「趁热造个句」=${/趁热造个句/.test(sum)}；有「让 AI 看看」=${/让 AI 看看/.test(sum)}`, sP3);
  // P3 补（114）：假模型对「给这轮词出场景」回正确格式 → 「趁热造个句」里应显示中文场景，不再自动出英文例句
  for (let i = 0; i < 20; i++) {
    const t = await ev(() => document.querySelector('[data-testid=recall-summary]')?.innerText ?? '');
    if (/公交晚点/.test(t) || /没拿到/.test(t) && i > 10) break;
    await sleep(1000);
  }
  const sumEx = await ev(() => document.querySelector('[data-testid=recall-summary]')?.innerText ?? '');
  await ev(() => { const w = document.createTreeWalker(document.querySelector('[data-testid=recall-summary]') ?? document.body, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (/公交晚点/.test(n.data)) { n.parentElement.scrollIntoView({ block: 'center' }); break; } });
  await sleep(500);
  const sPex = await shot('p3-hot-examples');
  const exReq = fake.requests.filter(r => r.kind === 'scenario-batch').length;
  const autoExamples = fake.requests.filter(r => r.kind === 'examples-batch' || r.kind === 'examples').length;
  check('P3-examples', /公交晚点/.test(sumEx) && !/场景提示没拿到/.test(sumEx) && autoExamples === 0, `趁热造个句里场景正常显示=${/公交晚点/.test(sumEx)}；还有「场景提示没拿到」=${/场景提示没拿到/.test(sumEx)}；假模型收到的场景请求=${exReq}；自动例句请求=${autoExamples}`, sPex);
  // P8：结果页滚到底，悬浮按钮是否压住控件
  await ev(() => { const s = document.querySelector('[data-testid=recall-summary]'); s?.scrollIntoView(false); window.scrollTo(0, document.body.scrollHeight); const sc = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY)); sc.forEach(e => { e.scrollTop = e.scrollHeight; }); });
  await sleep(600);
  const rep8 = await overlapReport(); const sP8 = await shot('p8-summary-bottom');
  check('P8', rep8.hit.length === 0, `结果页滚到底，悬浮按钮 ${JSON.stringify(rep8.fabs)}；遮挡：${rep8.hit.join('；') || '无'}`, sP8);
  await ev(() => { const sc = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY)); sc.forEach(e => { e.scrollTop = 0; }); window.scrollTo(0, 0); });
  // P1：趁热造个句 → 写一句 → 让 AI 看看 → 真手指点 AI 按钮
  const ta = await ev(() => { const t = [...document.querySelectorAll('[data-testid=recall-summary] textarea')].find(x => x.getBoundingClientRect().width > 0); if (!t) return null; t.id = t.id || 'r110-own'; return t.id; });
  if (ta) {
    await page.type(`#${ta}`, 'We should mitigate the very bad effect.').catch(() => {});
    await sleep(500); await fingerTapText(/^\s*让 AI 看看/); await sleep(7000);
    await shot('p1-after-ai-check');
  } else log('结果页没找到造句输入框');
  const before = await ev(() => ({ panel: !!document.querySelector('[data-testid=ai-panel]'), sheet: !!document.querySelector('[data-testid=ai-sheet-handle]') }));
  await fingerTap('[data-testid=ai-toggle]'); await sleep(1200);
  const after = await ev(() => ({ panel: !!document.querySelector('[data-testid=ai-panel]'), sheet: !!document.querySelector('[data-testid=ai-sheet-handle]') }));
  const sP1 = await shot('p1-ai-toggle-tapped');
  check('P1', (after.panel || after.sheet) && !(before.panel || before.sheet), `真手指点 AI 按钮：点前 ${JSON.stringify(before)} → 点后 ${JSON.stringify(after)}`, sP1);
  await fingerTap('[data-testid=ai-close]'); await sleep(500);
  // P4：换个语境再练
  const hasRe = await exists('[data-testid=recall-recheck]');
  if (hasRe) {
    await fingerTap('[data-testid=recall-recheck]');
    // 等复检题卡进入作答阶段（最多 20 秒）
    for (let i = 0; i < 20 && !(await exists('[data-testid=recheck-card][data-phase=answer]')); i++) await sleep(1000);
    await sleep(800);
    const probe = () => ev(() => {
      const c = document.querySelector('[data-testid=recheck-card]'); if (!c) return null;
      const r = c.getBoundingClientRect(); const ta = c.querySelector('textarea'); const tr = ta?.getBoundingClientRect();
      const full = x => !!x && x.width > 0 && x.height > 0 && x.top >= -1 && x.left >= -1 && x.bottom <= innerHeight + 1 && x.right <= innerWidth + 1; // 留 1px：scrollIntoView 后卡顶常是 -0.x 的小数像素
      const fabs = [...document.querySelectorAll('[data-testid=ai-toggle],[data-testid=vocab-fab-toggle],[data-testid=vocab-fab]')]
        .filter(e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; })
        .map(e => e.getBoundingClientRect());
      const fabOverlap = fabs.some(b => r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top);
      return {
        phase: c.dataset.phase, text: (c.innerText ?? '').replace(/\s+/g, ' ').slice(0, 160), ta: !!ta,
        fmt: [...c.querySelectorAll('[data-testid=recall-format]')].map(e => e.innerText),
        rect: { top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom), h: Math.round(r.height) }, viewH: innerHeight,
        cardFullyVisible: full(r), cardTopVisible: r.top >= -1 && r.top < innerHeight - 60, textareaFullyVisible: full(tr), fabOverlap,
      };
    });
    // 点完「换个语境再练」后不动手：题卡在不在屏幕里？（产品是否要用户自己找）
    const rcAuto = await probe(); const sP4a = await shot('p4-recheck-after-tap');
    log(`P4 点完后不滚动：${JSON.stringify(rcAuto)}`);
    // 滚到题卡完整可见再截图并断言（题卡比屏幕高就让卡顶对齐屏幕顶）
    await ev(() => { const c = document.querySelector('[data-testid=recheck-card]'); c?.scrollIntoView({ block: 'start' }); });
    await sleep(600);
    const rc = await probe(); const sP4 = await shot('p4-recheck-card');
    const cardH = rc?.rect?.h ?? 0; const fits = cardH <= (rc?.viewH ?? 0);
    const visible = !!rc && (fits ? rc.cardFullyVisible : rc.cardTopVisible) && rc.textareaFullyVisible !== false && !rc.fabOverlap;
    check('P4', !!rc && /造句/.test(rc.text) && rc.ta && visible, `复检题（题卡已滚进可视区：${visible}；高 ${cardH}px，屏高 ${rc?.viewH}px）：${JSON.stringify(rc)}`, sP4);
    const autoVisible = !!rcAuto && rcAuto.cardFullyVisible && rcAuto.textareaFullyVisible && !rcAuto.fabOverlap;
    check('P4-auto-visible', autoVisible, `点「换个语境再练」后不手动滚动：题卡完整在屏幕里=${rcAuto?.cardFullyVisible}，输入框完整可见=${rcAuto?.textareaFullyVisible}，未被悬浮按钮压住=${!rcAuto?.fabOverlap}`, sP4a);
    await fingerTap('[data-testid=recheck-input]'); await sleep(900);
    const typing = await ev(() => {
      const input = document.querySelector('[data-testid=recheck-input]');
      return { focused: document.activeElement === input, inputMode: input?.inputMode, viewH: innerHeight };
    });
    const sTyping = await shot('p4-input-ready');
    check('P4-input-ready', typing.focused && typing.inputMode === 'text' && typing.viewH < (rcAuto?.viewH ?? Infinity), `首次点输入框后软键盘可用：${JSON.stringify(typing)}`, sTyping);
  } else check('P4', false, '结果页没有「换个语境再练」（可能全答对了）');
  await page.reload(); await page.waitReady('button'); await sleep(1200);

  // ---- P5：真实网络下手动加词「查词典预填」
  await fingerTap('[data-testid=vocab-fab-toggle]'); await sleep(500);
  await fingerTap('[data-testid=vocab-add]'); await page.waitFor('[data-testid=manual-add-form]'); await sleep(500);
  await page.type('[data-testid=manual-word]', 'ubiquitous'); await page.type('[data-testid=manual-chinese]', '无处不在的');
  const reqBefore = fake.requests.length;
  await fingerTap('[data-testid=manual-lookup]'); await sleep(9000);
  const eng = await ev(() => document.querySelector('[data-testid=manual-english]')?.value ?? '');
  const noteTxt = await ev(() => document.querySelector('[data-testid=manual-lookup-note]')?.innerText ?? '');
  const sP5 = await shot('p5-manual-lookup');
  check('P5', eng.length > 10, `英英释义框=「${eng.slice(0, 90)}」，提示=「${noteTxt}」；这一步假模型新增请求=${fake.requests.length - reqBefore}（0 说明释义来自真实在线词典，不是假 AI）`, sP5);
  await ev(() => document.querySelector('[data-testid=manual-cancel],[data-testid=manual-close]')?.click());
  await page.reload(); await page.waitReady('button'); await sleep(1200);

  // ---- P9：AI 小窗输入后真手指点发送 10 次
  await fingerTap('[data-testid=ai-toggle]'); await sleep(1000);
  const tries = [];
  for (let i = 1; i <= 10; i++) {
    const tasksBefore = await ev(() => document.querySelectorAll('[data-testid=ai-task]').length);
    await page.type('[data-testid=ai-ask-input]', `第 ${i} 次测试提问 mitigate`).catch(() => {});
    await sleep(900); // 等软键盘弹出、布局稳定再取按钮位置
    const c = await centerOf('[data-testid=ai-ask-send]');
    if (!c) { tries.push({ i, ok: false, why: '找不到发送按钮' }); continue; }
    await tapXY(c.x, c.y); await sleep(1800);
    const st = await ev(() => ({ left: document.querySelector('[data-testid=ai-ask-input]')?.value ?? null, tasks: document.querySelectorAll('[data-testid=ai-task]').length }));
    const ok = st.left === '' && st.tasks > tasksBefore;
    tries.push({ i, ok, btn: { w: Math.round(c.w), h: Math.round(c.h) }, left: st.left, tasks: `${tasksBefore}→${st.tasks}` });
    if (!ok) {
      await shot(`p9-try${i}-fail`);
      // 清掉没发出去的字，免得影响下一次计数（用原生 setter 触发 React 更新）
      await ev(() => { const t = document.querySelector('[data-testid=ai-ask-input]'); if (!t) return; const proto = t instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); });
    }
    await sleep(1500);
  }
  result.p9 = { oneTapSent: tries.filter(t => t.ok).length, total: 10, tries };
  await shot('p9-end');
  check('P9', result.p9.oneTapSent === 10, `10 次真手指点发送，一次就发出 ${result.p9.oneTapSent} 次`, 'p9-end');
  result.fakeKinds = fake.requests.map(r => r.kind);
}

try { await main(); } catch (e) { console.error(`脚本出错：${e.stack || e.message}`); result.scriptError = e.stack || e.message; await shot('script-error').catch(() => {}); }
finally {
  try { await page?.close(); } catch { /* 忽略 */ }
  try { await fake?.close(); } catch { /* 忽略 */ }
  save(); console.log(`产物：${out}`);
}
process.exitCode = result.scriptError ? 1 : 0;
