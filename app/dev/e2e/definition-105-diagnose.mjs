// 105 查因用：在隔离的 Tauri 窗口，通过应用的真实字典请求和解析函数跑公开来源。
// 需 ES_E2E_REAL_HTTP=1 才会启用 HTTP 插件；不配置真实 AI。
import fs from 'node:fs';
import path from 'node:path';
import { start, stop } from './launch.mjs';
import { connect } from './cdp.mjs';

const WORDS = [
  'ubiquitous', 'resilient', 'mitigate', 'run', 'set', 'substituted', 'went',
  'children', 'analyses', 'take off', 'look forward to', 'state-of-the-art',
  'e-mail', 'Ubiquitous', ' ubiquitous ',
];
const BATCH_ONLY = process.argv.includes('--batch-only');
const SOURCES_ONLY = process.argv.includes('--sources-only');
const runDir = path.join('D:\\tmp\\es-e2e', `105-network-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${process.pid}`);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const summarize = value => {
  if (!value) return { result: 'no entry' };
  const entries = Array.isArray(value) ? value : value.entries;
  if (!entries) return { result: 'no entry' };
  const senses = entries.flatMap(entry => entry.senses || []).map(sense => ({
    pos: sense.pos || '',
    text: (sense.text || []).map(part => typeof part === 'string' ? part : '').join('').replace(/\s+/g, ' ').trim().slice(0, 220),
  }));
  return { result: senses.length ? 'parsed definitions' : 'parsed empty', source: value.source || entries[0]?.source || '', entries: entries.length, senses: senses.slice(0, 3) };
};
const evaluateLong = async (page, fn, ...args) => {
  const expression = typeof fn === 'function' ? `(${fn})(...${JSON.stringify(args)})` : fn;
  const response = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, 180_000);
  if (response.exceptionDetails) throw new Error(`页面脚本出错：${response.exceptionDetails.exception?.description || response.exceptionDetails.text}`);
  return response.result.value;
};

let session;
let page;
try {
  session = await start({ port: 9515, timeoutMs: 600_000 });
  page = await connect({ port: session.port, timeout: 60_000 });
  await page.waitReady();
  const setup = await page.evaluate(async () => {
    localStorage.setItem('linguaclip_dict_sources', JSON.stringify({ online: true, local: false, localFirst: false }));
    localStorage.setItem('linguaclip_dict_choice', JSON.stringify({ en: 'cambridgeEn' }));
    localStorage.removeItem('linguaclip_ai_config');
    const dictionary = await import('/utils/dictionary.ts');
    const definitions = await import('/utils/vocab/definitionEnDict.ts');
    const ai = await import('/utils/ai.ts');
    return { online: dictionary.getDictSources(), choice: dictionary.getDictChoice().en, aiReady: ai.aiReady(), hasDefaultFinder: typeof definitions.defaultFinder === 'function' };
  });
  console.log('SETUP', JSON.stringify(setup));
  const matrix = [];
  for (const word of BATCH_ONLY ? [] : WORDS) {
    const row = { word };
    row.youdao = await page.evaluate(async w => {
      const d = await import('/utils/dictionary.ts');
      try { return { value: await d.lookupYoudaoEnglish(w) }; }
      catch (error) { return { thrown: String(error) }; }
    }, word).then(out => out.thrown ? { result: 'error', reason: out.thrown } : summarize(out.value));
    await wait(550);
    row.cambridge = await page.evaluate(async w => {
      const d = await import('/utils/dictionary.ts');
      try { return { value: await d.fromSource('cambridgeEn', w, 'en') }; }
      catch (error) { return { thrown: String(error) }; }
    }, word).then(out => out.thrown ? { result: 'error', reason: out.thrown } : summarize(out.value));
    await wait(550);
    row.wiktionary = await page.evaluate(async w => {
      const d = await import('/utils/dictionary.ts');
      try { return { value: await d.fromSource('wiktionary', w, 'en') }; }
      catch (error) { return { thrown: String(error) }; }
    }, word).then(out => out.thrown ? { result: 'error', reason: out.thrown } : summarize(out.value));
    await wait(550);
    row.manualPath = await page.evaluate(async w => {
      const d = await import('/utils/dictionary.ts');
      try { return { value: await d.lookupWord(w, 'en') }; }
      catch (error) { return { thrown: String(error) }; }
    }, word).then(out => out.thrown ? { result: 'error', reason: out.thrown } : summarize(out.value));
    await wait(550);
    row.batchPath = await page.evaluate(async w => {
      const d = await import('/utils/vocab/definitionEnDict.ts');
      try { return { value: await d.defaultFinder(w) }; }
      catch (error) { return { thrown: String(error) }; }
    }, word).then(out => out.thrown ? { result: 'error', reason: out.thrown } : out.value ? { ...summarize(out.value), source: out.value.source } : { result: 'no entry' });
    await page.evaluate(async w => {
      const manual = await import('/utils/vocab/manualAdd.ts');
      manual.openManualAdd({ word: w });
    }, word);
    await page.waitFor('[data-testid=manual-add-form]');
    await page.click('[data-testid=manual-lookup]');
    await page.waitUntil('查词典填写结束', `(() => { const note = document.querySelector('[data-testid=manual-lookup-note]'); const button = document.querySelector('[data-testid=manual-lookup]'); return !!note && !!button && !button.disabled; })()`, { timeout: 60_000 });
    row.manualForm = await page.evaluate(() => ({
      note: document.querySelector('[data-testid=manual-lookup-note]')?.innerText || '',
      pos: document.querySelector('[data-testid=manual-pos]')?.value || '',
      chinese: document.querySelector('[data-testid=manual-chinese]')?.value || '',
      english: document.querySelector('[data-testid=manual-english]')?.value || '',
    }));
    if (word === 'ubiquitous' || word === 'mitigate') {
      await page.screenshot(path.join(session.out, `definition-105-after-${word}.png`));
    }
    await page.click('[data-testid=manual-cancel]');
    await page.waitUntil('添加词条窗口关闭', `!document.querySelector('[data-testid=manual-add-form]')`);
    matrix.push(row);
    console.log('WORD', JSON.stringify(row));
  }
  const batch = SOURCES_ONLY ? null : await evaluateLong(page, async words => {
    const d = await import('/utils/vocab/definitionEnDict.ts');
    const api = await import('/utils/vocab/api.ts');
    await d.definitionJob.start(words);
    const state = d.definitionJob.getState();
    const saved = await api.vocabApi.listDefinitionsEn();
    return { state, rows: saved.filter(item => words.some(word => word.trim().toLowerCase() === item.wordKey)).map(({ wordKey, source, pos, text }) => ({ wordKey, source, pos, text })) };
  }, WORDS);
  if (batch) console.log('BATCH', JSON.stringify(batch));
  const result = { setup, matrix, batch, pageErrors: page.errors };
  const file = path.join(session.out, 'definition-105-network-after.json');
  fs.writeFileSync(file, JSON.stringify(result, null, 2), 'utf8');
  console.log('RESULT', file);
} finally {
  page?.close();
  if (session) await stop(session.runDir);
}
