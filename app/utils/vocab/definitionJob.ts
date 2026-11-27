// 078「一键补全英英释义」后台任务：放在页面外面的单例，切页面不中断（做法同 073 noteJob）。
// 依赖（查词典、存库、判断这个词有没有英英释义）都能注入，单元测试用假的。
// 限速不在这里：在线查词的限速在 definitionEnDict.ts 的 throttleOnline（每秒不超过 2 个），本地词典不限。
import { findDictDefinitions } from './definitionEn';
import type { DefinitionEnItem } from './types';
import type { DictAttempt, DictFinder, DictFound } from './definitionEn';

/** 每个查不到的词只计一个最终原因：AI 请求出错时计 aiError，否则计词典原因（AI 没配置时以词典原因为准）。 */
export interface DefinitionFailureCounts { network: number; noDefinition: number; unavailable: number; aiError: number }

export interface DefinitionJobState {
  running: boolean;
  /** 要处理几个词（已跳过有英英释义的）。 */
  total: number;
  /** 已处理几个（查到的 + 查不到的）。 */
  done: number;
  /** 补上了几个词。 */
  found: number;
  /** 查不到几个词。 */
  missing: number;
  /** 补上的词按来源计数，结束后展示给用户。 */
  bySource: Record<string, number>;
  cancelled: boolean;
  /** 跑完或取消后为 true；开新一轮时清掉。 */
  finished: boolean;
  /** 最近一个处理的词，进度条下面显示。 */
  current: string;
  error: string;
  /** 查不到词的词典原因，以及 AI 兜底状态。 */
  failures: DefinitionFailureCounts;
}

export const emptyJobState = (): DefinitionJobState => ({
  running: false, total: 0, done: 0, found: 0, missing: 0, bySource: {}, cancelled: false, finished: false, current: '', error: '',
  failures: { network: 0, noDefinition: 0, unavailable: 0, aiError: 0 },
});

export interface DefinitionJobDeps {
  find: DictFinder;
  /** 这个词现在有没有英英释义（导入的、存下的、自己写的都算）：有就跳过。 */
  hasEnglish: (word: string) => Promise<boolean> | boolean;
  /** 把查到的存进词库。 */
  save: (word: string, found: DictFound) => Promise<void>;
  /** 可选 AI 兜底；批量任务不带这个依赖时仍只查词典。 */
  ai?: { ready: () => boolean; find: (word: string) => Promise<DefinitionEnItem | null> };
}

/** 结束后的一句话报告。 */
export function jobReport(state: DefinitionJobState): string {
  if (!state.finished) return '';
  const head = state.cancelled ? '已取消，' : '';
  const names: Record<string, string> = {
    'dict:youdao': '有道', 'dict:cambridge': '剑桥', 'dict:wiktionary': 'Wiktionary',
    'dict:local': '本地词典', 'dict:local-wiktionary': '本地 Wiktionary', 'dict:ai': 'AI',
  };
  const detail = Object.entries(state.bySource).map(([source, count]) => `${names[source] ?? source.replace(/^dict:/, '')} ${count}`).join('、');
  const causes = [
    state.failures.network ? `网络连不上 ${state.failures.network} 个` : '',
    state.failures.noDefinition ? `词典没有释义 ${state.failures.noDefinition} 个` : '',
    state.failures.unavailable ? `词典没开或没安装 ${state.failures.unavailable} 个` : '',
    state.failures.aiError ? `AI 出错 ${state.failures.aiError} 个` : '',
  ].filter(Boolean).join('；');
  return `${head}补了 ${state.found} 个${detail ? `（${detail}）` : ''}，查不到 ${state.missing} 个${causes ? `（${causes}）` : ''}${state.cancelled ? `（还有 ${Math.max(0, state.total - state.done)} 个没处理，已补的保留）` : ''}`;
}

const failureOf = (attempts: readonly DictAttempt[]): keyof DefinitionFailureCounts => {
  if (attempts.some(attempt => attempt.status === 'error')) return 'network';
  if (attempts.some(attempt => attempt.status === 'empty' || attempt.status === 'parsed-empty')) return 'noDefinition';
  return attempts.length > 0 && attempts.every(attempt => attempt.status === 'skipped') ? 'unavailable' : 'noDefinition';
};

export function createDefinitionJob(deps: DefinitionJobDeps) {
  let state = emptyJobState();
  let token = { cancelled: false };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<DefinitionJobState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  async function run(words: string[], mine: { cancelled: boolean }) {
    // 先过滤掉已经有英英释义的词（同一个词只算一次）。
    const todo: string[] = [];
    const seen = new Set<string>();
    for (const word of words) {
      const key = word.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (!(await deps.hasEnglish(word))) todo.push(word);
    }
    set({ total: todo.length });
    for (const word of todo) {
      if (mine.cancelled) break;
      set({ current: word });
      // 查词前再看一眼：用户可能已经在别处给它写了释义。
      if (await deps.hasEnglish(word)) { set({ total: state.total - 1 }); continue; }
      const attempts: DictAttempt[] = [];
      let found = await findDictDefinitions(word, deps.find, attempt => attempts.push(attempt));
      if (mine.cancelled) break;
      // AI 没配置不算一个原因：这个词的最终原因仍以前面的词典原因为准。
      let aiError = false;
      if (!found && deps.ai && deps.ai.ready()) {
        try {
          const item = await deps.ai.find(word);
          if (item?.text.trim()) found = { source: 'dict:ai', items: [item], online: false };
          else aiError = true;
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          console.warn(`[英英释义] ${word} / AI 兜底失败：${reason}`);
          aiError = true;
        }
      }
      if (mine.cancelled) break;
      if (found) {
        try {
          await deps.save(word, found);
          set({
            done: state.done + 1,
            found: state.found + 1,
            bySource: { ...state.bySource, [found.source]: (state.bySource[found.source] ?? 0) + 1 },
          });
        } catch (error) {
          set({ done: state.done + 1, missing: state.missing + 1, error: error instanceof Error ? error.message : String(error) });
        }
      } else {
        const cause: keyof DefinitionFailureCounts = aiError ? 'aiError' : failureOf(attempts);
        set({
          done: state.done + 1,
          missing: state.missing + 1,
          failures: { ...state.failures, [cause]: state.failures[cause] + 1 },
        });
      }
    }
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /** 开始一轮；已经在跑就忽略。返回这一轮结束时的 Promise（测试用）。 */
    start(words: string[]): Promise<void> {
      if (state.running) return Promise.resolve();
      const mine = { cancelled: false };
      token = mine;
      state = { ...emptyJobState(), running: true };
      set({});
      return run(words, mine)
        .catch(error => set({ error: error instanceof Error ? error.message : String(error) }))
        .then(() => set({ running: false, finished: true, cancelled: mine.cancelled, current: '' }));
    },
    cancel() {
      if (state.running) { token.cancelled = true; set({ cancelled: true }); }
    },
    /** 看完报告后清掉，回到空闲。 */
    dismiss() { if (!state.running) set(emptyJobState()); },
  };
}

export type DefinitionJob = ReturnType<typeof createDefinitionJob>;

/** 限速器：两次在线查词至少隔 minMs（每秒不超过 2 个）。时钟和等待都能注入，测试用假的。 */
export function createThrottle(minMs: number, now: () => number = Date.now, sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms))) {
  let next = 0;
  return async () => {
    const at = Math.max(now(), next);
    next = at + minMs;
    const wait = at - now();
    if (wait > 0) await sleep(wait);
  };
}
