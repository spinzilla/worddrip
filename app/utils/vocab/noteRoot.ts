// 123 同根词判断（纯函数）：residence / resident 这类只是词形不同，应记成「词族」而不是「近义」。
// 只用来兜底模型认错的情况，所以宁可漏判（留在近义组，用户能自己改），不要误判（会拆掉真正的近义关系）。

/** 常见后缀。长的写前面只是为了好读，下面会把每一个都试一遍。 */
const SUFFIXES = ['ations', 'ation', 'tion', 'sion', 'ion', 'ences', 'ence', 'ency', 'ents', 'ent', 'ances', 'ance', 'ancy', 'ant',
  'ments', 'ment', 'ness', 'ities', 'ity', 'ive', 'ably', 'able', 'ibly', 'ible', 'ally', 'ly', 'ers', 'er', 'al', 'ing', 'ed', 'es', 's', 'e'];

/** 去掉后缀后的词干至少这么长，免得 moment → mo、station → st 这种碎片撞在一起。 */
const MIN_STEM = 4;
/** 共同前缀这条路：至少这么多个字母，且占较短词的这个比例以上。 */
const MIN_PREFIX = 5;
const MIN_PREFIX_RATIO = 0.8;

function stems(word: string): Set<string> {
  const out = new Set([word]);
  for (const suffix of SUFFIXES) {
    if (!word.endsWith(suffix) || word.length - suffix.length < MIN_STEM) continue;
    const stem = word.slice(0, -suffix.length);
    out.add(stem);
    // agile / agility：词干末尾的 e 也去掉再比一次
    if (stem.endsWith('e') && stem.length > MIN_STEM) out.add(stem.slice(0, -1));
  }
  return out;
}

/** 两个单词是不是同一个词根的不同词形。短语（带空格）和非英文不判。 */
export function sameRoot(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (x === y || !/^[a-z]+$/.test(x) || !/^[a-z]+$/.test(y)) return false;
  const other = stems(y);
  if ([...stems(x)].some(stem => stem.length >= MIN_STEM && other.has(stem))) return true;
  let same = 0;
  while (same < x.length && same < y.length && x[same] === y[same]) same++;
  return same >= MIN_PREFIX && same / Math.min(x.length, y.length) >= MIN_PREFIX_RATIO;
}

/** 把一组词里彼此同根的挑出来：families 是每一簇（至少 2 个），rest 是剩下的。顺序保持原样。 */
export function splitFamilies<T extends { word: string }>(members: readonly T[]): { families: T[][]; rest: T[] } {
  const cluster = members.map((_, index) => index);
  const find = (index: number): number => cluster[index] === index ? index : (cluster[index] = find(cluster[index]));
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      if (sameRoot(members[i].word, members[j].word)) cluster[find(j)] = find(i);
    }
  }
  const groups = new Map<number, T[]>();
  members.forEach((member, index) => { groups.set(find(index), [...(groups.get(find(index)) ?? []), member]); });
  const families = [...groups.values()].filter(list => list.length > 1);
  const rest = members.filter((_, index) => groups.get(find(index))!.length === 1);
  return { families, rest };
}
