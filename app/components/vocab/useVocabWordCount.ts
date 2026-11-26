import { useCallback, useEffect, useState } from 'react';
import { vocabApi } from '../../utils/vocab/api';
import { onVocabChanged } from '../../utils/vocab/manualAdd';

/** 词库总词数与浏览页同源；读取失败时按 0，避免误报数据风险。 */
export default function useVocabWordCount() {
  const [count, setCount] = useState(0);
  const load = useCallback(() => {
    vocabApi.browse().then(data => setCount(data.reviewWords.length)).catch(() => setCount(0));
  }, []);
  useEffect(() => {
    load();
    const off = onVocabChanged(load);
    window.addEventListener('focus', load);
    return () => { off(); window.removeEventListener('focus', load); };
  }, [load]);
  return count;
}
