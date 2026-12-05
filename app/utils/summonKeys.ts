// 117 全局呼出快捷键的纯逻辑：存的值怎么读、按下的键怎么变成组合字符串。
// 组合写法就是 Tauri global-shortcut 认的那种，例如 "Ctrl+Alt+Shift+Space"。

export const SUMMON_KEY = 'worddrip_summon_shortcut';
export const SUMMON_DEFAULT = 'Ctrl+Alt+Shift+Space';
const OFF = 'off';

/** 本机存的设置 → 要注册的组合；空串 = 关掉了。没存过 = 默认组合。 */
export const summonFromStored = (raw: string | null): string => raw === OFF ? '' : raw?.trim() || SUMMON_DEFAULT;
export const summonToStored = (combo: string): string => combo || OFF;

export interface KeyLike { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }

const NAMED: Record<string, string> = {
  Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
};

const keyName = (code: string): string => {
  const letter = /^Key([A-Z])$/.exec(code) ?? /^Digit([0-9])$/.exec(code);
  if (letter) return letter[1];
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return NAMED[code] ?? '';
};

/** null = 只按着修饰键，继续等。 */
export function comboFromEvent(e: KeyLike): { combo: string } | { error: 'needMod' | 'unsupported' } | null {
  if (/^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/.test(e.code)) return null;
  const key = keyName(e.code);
  if (!key) return { error: 'unsupported' };
  if (!e.ctrlKey && !e.altKey && !e.metaKey) return { error: 'needMod' };
  return { combo: [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', key].filter(Boolean).join('+') };
}

/** 界面上显示：Super 就是 Win 键。 */
export const formatSummon = (combo: string): string => combo.split('+').map(part => part === 'Super' ? 'Win' : part).join(' + ');
