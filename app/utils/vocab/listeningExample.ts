import type { ExampleItem } from './types';

/** 查词卡带来的字幕原句和视频位置；text 只用于预填与比较，不进 clip 四列。 */
export interface ListeningClip {
  videoId: string;
  videoName: string;
  text: string;
  start: number;
  end: number;
}

export type ExampleClip = Omit<ListeningClip, 'text'>;

/** 四项缺一（或时间无效）就当普通文字例句，绝不能写出半条原声。 */
export function completeClip(clip?: Partial<ListeningClip> | null): ExampleClip | null {
  if (!clip) return null;
  const videoId = typeof clip.videoId === 'string' ? clip.videoId.trim() : '';
  const videoName = typeof clip.videoName === 'string' ? clip.videoName.trim() : '';
  const { start, end } = clip;
  if (!videoId || !videoName || typeof start !== 'number' || typeof end !== 'number'
    || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) return null;
  return { videoId, videoName, start, end };
}

/** 空白（含字幕里的换行）压成一个空格再比较；预填例句时 prefillFromLookup 也是这样压的。 */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** 例句框压掉多余空白后仍等于字幕，才改存带原声的「我的例句」。 */
export function listeningExampleItem(sentence: string, clip?: Partial<ListeningClip> | null): ExampleItem | null {
  const complete = completeClip(clip);
  const text = oneLine(clip?.text ?? '');
  if (!complete || !text || oneLine(sentence) !== text) return null;
  return { sentence: text, source: '自己写', clip: complete };
}

export function formatClipTime(start: number): string {
  const seconds = Math.max(0, Math.round(start));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
