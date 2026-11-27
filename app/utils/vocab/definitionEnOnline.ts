import type { DictEntry, DictSource } from '../dictionary';
import { pickDictItems, type DictAttempt, type DictFinder } from './definitionEn';

export type EnglishOnlineSource = 'youdao' | 'cambridgeEn' | 'wiktionary';
export type EnglishOnlineLookup = (source: EnglishOnlineSource, word: string) => Promise<DictEntry[] | null>;

const STORE_SOURCE: Record<EnglishOnlineSource, string> = {
  youdao: 'dict:youdao', cambridgeEn: 'dict:cambridge', wiktionary: 'dict:wiktionary',
};

/** 先试用户选的英英来源，再试另一个英英来源，最后才试有道 WordNet。 */
export const onlineSourceOrder = (choice: DictSource): EnglishOnlineSource[] => {
  const selected = choice === 'wiktionary' ? 'wiktionary' : 'cambridgeEn';
  const other = selected === 'cambridgeEn' ? 'wiktionary' : 'cambridgeEn';
  return [selected, other, 'youdao'];
};

/** 来源报错、无词或解析不出英英释义就换下一个；只有全部失败才返回 null。 */
export async function findOnlineDefinition(
  word: string,
  choice: DictSource,
  lookup: EnglishOnlineLookup,
  wait: () => Promise<void>,
  report?: (attempt: DictAttempt) => void,
): Promise<Awaited<ReturnType<DictFinder>>> {
  for (const source of onlineSourceOrder(choice)) {
    try {
      await wait();
      const entries = await lookup(source, word);
      if (!entries?.length) {
        report?.({ source, status: 'empty', reason: '来源没有返回词条' });
        console.info(`[英英释义] ${word} / ${source}：没有词条`);
        continue;
      }
      if (!pickDictItems(entries).length) {
        report?.({ source, status: 'parsed-empty', reason: '来源返回了词条，但没有解析出可用的英文释义' });
        console.info(`[英英释义] ${word} / ${source}：有响应，但没有可用的英文释义`);
        continue;
      }
      report?.({ source, status: 'found' });
      console.info(`[英英释义] ${word} / ${source}：找到英文释义`);
      return { entries, source: STORE_SOURCE[source], online: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      report?.({ source, status: 'error', reason });
      console.warn(`[英英释义] ${word} / ${source} 查询失败：${reason}`);
    }
  }
  return null;
}
