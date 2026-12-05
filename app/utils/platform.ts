// 桌面窗口和安卓共用界面；电脑专用入口统一在这里分流。
import { AppState } from '../types';

export function isMobilePlatform(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return /Android|iPhone|iPad|iPod/i.test(userAgent);
}

export const IS_MOBILE = isMobilePlatform();
export const IS_WINDOWS = !IS_MOBILE && typeof navigator !== 'undefined' && /Windows/.test(navigator.userAgent);

// 117：笔记是首页。电脑五项：笔记 / 词库 / 精听 / 教练 / 设置（导航里的 UPLOAD 代表「精听」）。
// 手机只做「复习和记词」，不放精听和教练（用户 2026-11-12 定）。
export function navStates(mobile: boolean): AppState[] {
  return mobile
    ? [AppState.NOTES, AppState.VOCAB, AppState.SETTINGS]
    : [AppState.NOTES, AppState.VOCAB, AppState.UPLOAD, AppState.COACH, AppState.SETTINGS];
}

/** 「精听」里的小标签：视频、播客（官方版开了播客时）、收藏的听力句子。 */
export function listeningStates(podcasts: boolean): AppState[] {
  return [AppState.UPLOAD, ...(podcasts ? [AppState.PODCASTS] : []), AppState.LIBRARY];
}

// 设置分页：手机不显示「练习」（视频分段、精听、日语分词）、导入、快捷键。
export type SettingsTab = 'practice' | 'lookup' | 'cards' | 'import' | 'transfer' | 'ai' | 'shortcuts';
export function settingsTabs(mobile: boolean): SettingsTab[] {
  return mobile
    ? ['lookup', 'cards', 'transfer', 'ai']
    : ['practice', 'lookup', 'cards', 'import', 'transfer', 'ai', 'shortcuts'];
}
