// 124 消息里附的原图：任务里只存本机文件名（不往 localStorage 塞图片数据），发请求时才读出来。
// 只有最后一问带图；之前问过的图不重发（省额度），只留一句说明。
import type { AiMessage } from './center';

export type RequestContent = string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[];

export const IMAGE_MISSING_TEXT = '读取原图失败：这台设备上没有这张原图。';

export async function toRequestMessages(messages: AiMessage[], loadImage: (file: string) => Promise<string | null>): Promise<{ role: string; content: RequestContent }[]> {
  return Promise.all(messages.map(async (message, index) => {
    const { role, content, images } = message;
    if (!images?.length) return { role, content };
    if (index !== messages.length - 1) return { role, content: `${content}\n（这一问当时附了原图，这次没有重发。）` };
    const urls = await Promise.all(images.map(file => loadImage(file).catch(() => null)));
    if (urls.some(url => !url)) throw new Error(IMAGE_MISSING_TEXT);
    return { role, content: [{ type: 'text' as const, text: content }, ...urls.map(url => ({ type: 'image_url' as const, image_url: { url: url! } }))] };
  }));
}
