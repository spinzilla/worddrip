// 102 真机全流程体检用的本机假模型：OpenAI 兼容 /v1/chat/completions，一个模型名应付所有任务（按提示词内容分派）。
//   单独跑：node dev/fixtures/phone-full/fake-model.mjs [端口，默认 9791]
//   脚本里用：import { startPhoneFakeModel } from '.../fake-model.mjs'
// 慢回模式：fake.setDelay(毫秒) —— 之后每个请求先等这么久才开始回（模拟「AI 正在看」很久）。
// 只监听 127.0.0.1；不读真实密钥。复用 dev/sse-fake-model.mjs 里已有的固定回复。
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  GRADE_FIXED, GRADE_BETTER, GRADE_REASON, DEF_FIX_SUGGESTION, examplesJsonFor, WRITING_TASK_JSON, WRITING_REVIEW_JSON,
} from '../../sse-fake-model.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const GRADE_JSON = (task) => JSON.stringify({
  usedTarget: true, grammarOk: false, ...(task ? { taskOk: true } : {}), verdict: 'wrong', reason: GRADE_REASON,
  targetForm: 'resilient', grammarFix: GRADE_FIXED, academicUpgrade: GRADE_BETTER,
});

// 按提示词判断这是哪一类任务，返回 { kind, content }。
export function answerFor(prompt) {
  if (prompt.includes('【写作批改】')) return { kind: 'writing-review', content: WRITING_REVIEW_JSON };
  if (/写作|Writing|writing task/.test(prompt) && prompt.includes('prompt') && prompt.includes('requirements') && !prompt.includes('You grade')) {
    return { kind: 'writing-task', content: WRITING_TASK_JSON };
  }
  if (prompt.includes('You grade ONE')) {
    // 107：造句题按学生答案里的标记分派——含 FAKEFAIL 回一段不是 JSON 的话（模拟判分失败）；含 GOOD 判对（改后句子 = 原句）；
    // 其他（没有标记的）仍是固定判错，和 102 的行为一致。
    const compose = prompt.includes('Task type: compose');
    const written = /Student's answer: ("(?:[^"\\]|\\.)*")/.exec(prompt)?.[1];
    let answer = '';
    try { answer = written ? JSON.parse(written) : ''; } catch { /* 取不到就当空 */ }
    if (compose && answer.includes('FAKEFAIL')) return { kind: 'grade-fail', content: '这不是 JSON，假模型故意回的。' };
    if (compose && answer.includes('GOOD')) {
      const target = /Target expression: "([^"]+)"/.exec(prompt)?.[1] ?? 'word';
      return {
        kind: 'grade',
        content: JSON.stringify({
          usedTarget: true, grammarOk: true, taskOk: true, verdict: 'correct', reason: '用法正确，搭配自然。',
          targetForm: target, grammarFix: answer, academicUpgrade: `${answer.replace(/\.$/, '')}, which is common in academic writing.`,
        }),
      };
    }
    return { kind: 'grade', content: GRADE_JSON(prompt.includes('Task type:')) };
  }
  // 110：「给这轮词写例句」（趁热造个句 / 批量例句）的提示词，要求回 {"items":[{id,sentence,collocation,chinese}]}，句子里要含目标词。
  if (prompt.includes('You write example sentences') && prompt.includes('{"items":[{"id"')) {
    const marker = 'Words:';
    const tail = prompt.slice(prompt.lastIndexOf(marker) + marker.length);
    const end = tail.indexOf('Return only one JSON object');
    let list = [];
    try { list = JSON.parse(end >= 0 ? tail.slice(0, end) : tail); } catch { /* 取不到就给空 */ }
    return {
      kind: 'examples-batch',
      content: JSON.stringify({
        items: list.map(it => ({
          id: it.id,
          sentence: `In the seminar, the lecturer explained how students can ${it.target} their ideas clearly when writing a short academic essay.`,
          collocation: `${it.target} + noun`,
          chinese: `在研讨课上，讲师解释了学生写学术短文时如何清楚地使用「${it.target}」。`,
        })),
      }),
    };
  }
  if (prompt.includes('You write example sentences')) {
    const target = /"target":\s*"([^"]+)"/.exec(prompt)?.[1] ?? 'agenda';
    return { kind: 'examples', content: examplesJsonFor(target) };
  }
  if (prompt.includes('The learner wrote this English definition')) {
    return { kind: 'def-check', content: JSON.stringify({ good: false, comment: '这条写得不太像英英词典，可以再简练一点。', suggestion: DEF_FIX_SUGGESTION }) };
  }
  const lookup = /Define the word "([^"]+)"/.exec(prompt);
  if (lookup) {
    const word = lookup[1];
    return {
      kind: word === 'zxqvbn' ? 'lookup-not-found' : 'lookup-definition',
      content: JSON.stringify({ word, definition: word === 'zxqvbn' ? '' : `测试释义：${word}`, partOfSpeech: '' }),
    };
  }
  if (prompt.includes('You write fill-in-the-blank') || prompt.includes('You write vocabulary PRODUCTION')) {
    // 真实提示词：填空题的清单在「Items:」后，改写/造句题的清单在「Tasks:」后（107 前这里写错成 Items:，造句分支拿到空清单）。
    const production = prompt.includes('PRODUCTION');
    const marker = production ? 'Tasks:' : 'Items:';
    let items = [];
    try { items = JSON.parse(prompt.slice(prompt.lastIndexOf(marker) + marker.length)); } catch { /* 取不到就给空 */ }
    if (production) {
      // 提示词里每项带 format（paraphrase / compose），按它回。
      // 造句要求必须写出目标词且至少 8 个英文词；改写的原句/要求里不能出现目标词；参考答案里恰好一个 [[目标词]]。
      return {
        kind: 'usage-tasks',
        content: JSON.stringify({
          tasks: items.map(item => {
            const target = item.target ?? item.word ?? 'word';
            if (item.format === 'paraphrase') {
              return {
                id: item.id, format: 'paraphrase',
                instruction: 'Rewrite the sentence using a more formal word or phrase with the same meaning.',
                original: 'The new rules made the whole situation a lot harder for many first-year students.',
                reference: `The new rules [[${target}]] the whole situation for many first-year students.`,
              };
            }
            return {
              id: item.id, format: 'compose',
              instruction: `Write one sentence using ${target} to describe how a group assignment is shared out between team members at university.`,
              original: '', reference: `Our tutor asked us to [[${target}]] the workload fairly across the whole team.`,
            };
          }),
        }),
      };
    }
    return { kind: 'questions', content: JSON.stringify({ questions: items.map(item => ({ id: item.id, meaning: 'to make something happen more easily (假模型给的释义)', sentence: `Good planning can [[${item.target ?? item.word ?? 'word'}]] the whole process.` })) }) };
  }
  if (prompt.includes('You label example sentences')) return { kind: 'scenes', content: '{"labels":[]}' };
  return { kind: 'chat', content: '这是假模型的回答：这个词常见于学术写作，意思是……（本机测试用，不是真实 AI）。' };
}

export function startPhoneFakeModel({ port = 0, textDelayMs = 120 } = {}) {
  const requests = [];
  let delayMs = 0;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
    if (req.method !== 'POST' || !String(req.url).includes('/chat/completions')) { res.writeHead(404).end('not found'); return; }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = {};
    try { body = JSON.parse(raw); } catch { /* 忽略 */ }
    const prompt = (Array.isArray(body.messages) ? body.messages : []).map(m => String(m.content ?? '')).join('\n');
    const answer = answerFor(prompt);
    requests.push({ at: Date.now(), kind: answer.kind, stream: !!body.stream, hasAuth: !!req.headers.authorization, delayMs });
    if (delayMs > 0) await sleep(delayMs);
    if (res.destroyed) return;
    if (!body.stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: answer.content } }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
    const send = delta => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
    send({ reasoning_content: '先看一下……' });
    await sleep(textDelayMs);
    for (const piece of answer.content.match(/.{1,24}/gs)) {
      if (res.destroyed) return;
      send({ content: piece });
      await sleep(textDelayMs);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({
      port: server.address().port,
      requests,
      setDelay: ms => { delayMs = ms; },
      close: () => new Promise(done => { server.closeAllConnections?.(); server.close(() => done()); }),
    }));
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const fake = await startPhoneFakeModel({ port: Number(process.argv[2]) || 9791 });
  console.log(`手机用假模型已启动：http://127.0.0.1:${fake.port}/v1（Ctrl+C 结束）`);
}
