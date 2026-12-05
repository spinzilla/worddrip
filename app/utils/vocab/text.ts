// 查词用的文本规范化和词形判断（原在 library.ts，116 挪出来给笔记反查共用；library.ts 仍然原样导出）。

/** 查询规范化：去首尾空白、转小写、多个空白合一、弯引号转直引号。 */
export function normalizeText(text: string): string {
  return text.replace(/\*\*/g, '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

const CJK = /[㐀-鿿]/;
export const hasCjk = (text: string) => CJK.test(text);

/** 一个英文词可能的原形（只做常见的规则变化，宁可少认，不乱认）。 */
export function baseForms(token: string): Set<string> {
  const t = token.toLowerCase();
  const forms = new Set<string>([t]);
  const add = (form: string) => { if (form.length >= 2) forms.add(form); };
  const undouble = (stem: string) => {
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && !/[aeiouls]/.test(stem[stem.length - 1])) add(stem.slice(0, -1));
  };
  if (t.length < 4) return forms;
  if (t.endsWith('ies')) add(`${t.slice(0, -3)}y`);
  if (t.endsWith('es')) add(t.slice(0, -2));
  if (t.endsWith('s') && !t.endsWith('ss') && !t.endsWith('us') && !t.endsWith('is')) add(t.slice(0, -1));
  if (t.endsWith('ied')) add(`${t.slice(0, -3)}y`);
  if (t.endsWith('ed')) {
    add(t.slice(0, -2));
    add(t.slice(0, -1));
    undouble(t.slice(0, -2));
  }
  if (t.endsWith('ing') && t.length >= 5) {
    add(t.slice(0, -3));
    add(`${t.slice(0, -3)}e`);
    undouble(t.slice(0, -3));
  }
  if (t.endsWith('ly') && t.length >= 5) add(t.slice(0, -2));
  return forms;
}

/** 词目和查询是不是同一个词的不同形式（逐词比较，词数必须相同）。 */
export function sameWordForm(head: string, query: string): boolean {
  const a = normalizeText(head).split(' ');
  const b = normalizeText(query).split(' ');
  if (a.length !== b.length || a.join('') === '') return false;
  return a.every((word, index) => {
    const other = b[index];
    return word === other || baseForms(other).has(word) || baseForms(word).has(other);
  });
}
