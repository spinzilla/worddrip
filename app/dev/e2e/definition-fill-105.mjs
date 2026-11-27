// 105 的隔离真实窗口回归：真实 Tauri HTTP 插件走失败地址，AI 只用页面内假模型。
// 用法：ES_E2E_REAL_HTTP=1 ES_E2E_SHOW_WINDOW=1 node dev/e2e/definition-fill-105.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { start, stop } from './launch.mjs';
import { connect } from './cdp.mjs';

const runDir = path.join('D:\\tmp\\es-e2e', `105-fill-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${process.pid}`);
const port = 9516;
let session;
let page;

async function setup(page, { ai = false } = {}) {
  await page.evaluate(withAI => {
    localStorage.setItem('linguaclip_dict_sources', JSON.stringify({ online: true, local: false, localFirst: false }));
    localStorage.setItem('linguaclip_dict_choice', JSON.stringify({ en: 'cambridgeEn' }));
    window.__ES_E2E_DICT_HOST__ = 'https://definition-105-unreachable.invalid';
    if (!withAI) {
      localStorage.removeItem('linguaclip_ai_config');
      delete window.__ES_E2E_HTTP_FETCH__;
      return;
    }
    localStorage.setItem('linguaclip_ai_config', JSON.stringify({
      baseUrl: 'https://fake.invalid/v1', apiKey: '105-fake-key', model: 'definition-105-fake',
    }));
    window.__ES_E2E_HTTP_FETCH__ = async (_url, init) => {
      const prompt = JSON.parse(String(init.body)).messages[0].content;
      const word = prompt.match(/(?:Target word|Define the word)[: ]+"?([^"\n]+?)"?(?:\s*\(|\s+as|\.|$)/i)?.[1]?.trim() || 'test-word';
      const content = JSON.stringify({ word, definition: `a fake English definition for ${word}`, partOfSpeech: 'n.' });
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
  }, ai);
}

async function manualLookup(page, word) {
  await page.evaluate(async value => {
    const manual = await import('/utils/vocab/manualAdd.ts');
    manual.openManualAdd({ word: value });
  }, word);
  await page.waitFor('[data-testid=manual-add-form]');
  await page.click('[data-testid=manual-lookup]');
  await page.waitUntil('手动加词查词完成', `(() => { const note = document.querySelector('[data-testid=manual-lookup-note]'); const button = document.querySelector('[data-testid=manual-lookup]'); return !!note && !!button && !button.disabled; })()`, { timeout: 60_000 });
  const result = await page.evaluate(() => ({
    note: document.querySelector('[data-testid=manual-lookup-note]')?.innerText || '',
    english: document.querySelector('[data-testid=manual-english]')?.value || '',
    chinese: document.querySelector('[data-testid=manual-chinese]')?.value || '',
  }));
  await page.screenshot(path.join(session.out, `manual-${word.replace(/\W+/g, '-')}.png`));
  await page.click('[data-testid=manual-cancel]');
  await page.waitUntil('手动添加窗口关闭', `!document.querySelector('[data-testid=manual-add-form]')`);
  return result;
}

try {
  session = await start({ port, timeoutMs: 600_000 });
  page = await connect({ port: session.port, timeout: 60_000 });
  await page.waitReady();

  // 网络全失败时，有假 AI 就填释义；截图供人工检查界面。
  await setup(page, { ai: true });
  const manualAI = await manualLookup(page, 'ubiquitous');
  assert.match(manualAI.english, /fake English definition for ubiquitous/);
  assert.match(manualAI.note, /AI/);
  console.log('MANUAL_AI', JSON.stringify(manualAI));

  // 网络全失败且 AI 未配置时，提示用户是网络问题，不露出底层英文异常。
  await setup(page, { ai: false });
  await page.setViewport(390, 844, { mobile: true, dpr: 2 });
  const manualOffline = await manualLookup(page, 'resilient');
  assert.match(manualOffline.note, /网络|连不上|无法连接/);
  assert.doesNotMatch(manualOffline.note, /Request canceled|HTTP \d|fetch/i);
  console.log('MANUAL_OFFLINE', JSON.stringify(manualOffline));
  await page.setViewport();

  // 一键补全：AI 是最后兜底，且按来源计入任务报告。
  await setup(page, { ai: true });
  const batchAI = await page.evaluate(async () => {
    const d = await import('/utils/vocab/definitionEnDict.ts');
    await d.definitionJob.start(['mitigate']);
    return d.definitionJob.getState();
  });
  console.log('BATCH_AI', JSON.stringify(batchAI));
  assert.equal(batchAI.found, 1);
  assert.equal(batchAI.bySource['dict:ai'], 1);

  await setup(page, { ai: false });
  const batchOffline = await page.evaluate(async () => {
    const d = await import('/utils/vocab/definitionEnDict.ts');
    d.definitionJob.dismiss();
    await d.definitionJob.start(['unreachable-105']);
    return d.definitionJob.getState();
  });
  assert.equal(batchOffline.failures.network, 1);
  // 每个词只计一个原因：AI 没配置不另外计数，原因数字之和等于查不到的数。
  assert.equal(Object.values(batchOffline.failures).reduce((sum, n) => sum + n, 0), batchOffline.missing);
  assert.match((await page.evaluate(async () => {
    const d = await import('/utils/vocab/definitionJob.ts');
    const api = await import('/utils/vocab/definitionEnDict.ts');
    return d.jobReport(api.definitionJob.getState());
  })), /网络连不上 1 个/);
  console.log('BATCH_OFFLINE', JSON.stringify(batchOffline));
  const unexpectedErrors = page.errors.filter(error => !error.startsWith('Dictionary lookup failed:'));
  if (unexpectedErrors.length) throw new Error(`页面控制台有未预期错误：${unexpectedErrors.join('\n')}`);
  console.log('SCREENSHOTS', session.out);
} finally {
  page?.close();
  if (session) await stop(session.runDir);
}
