import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundled = path.resolve('src-tauri/target/vocab-recall-tests', `listening-example-${process.pid}.mjs`);
fs.mkdirSync(path.dirname(bundled), { recursive: true });
await build({
  stdin: { contents: "export * from './utils/vocab/listeningExample.ts';", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, format: 'esm', outfile: bundled, logLevel: 'silent',
});
const m = await import(pathToFileURL(bundled).href);
fs.rmSync(bundled, { force: true });
const clip = { videoId: 'video-1', videoName: 'Friends S01E02', text: '  We stayed resilient.  ', start: 195, end: 198.5 };
const item = m.listeningExampleItem('We stayed resilient.', clip);
assert.deepEqual(item, { sentence: 'We stayed resilient.', source: '自己写', clip: { videoId: 'video-1', videoName: 'Friends S01E02', start: 195, end: 198.5 } });
assert.equal(m.listeningExampleItem('We changed the subtitle.', clip), null, '改过例句只走普通文字');
// 两行字幕：预填时换行被压成空格，仍要认成同一句（统筹复核补）
const twoLines = { ...clip, text: "I can't believe\nyou  did that." };
assert.equal(m.listeningExampleItem("I can't believe you did that.", twoLines)?.sentence, "I can't believe you did that.");
for (const key of ['videoId', 'videoName', 'start', 'end']) {
  const incomplete = { ...clip, [key]: undefined };
  assert.equal(m.completeClip(incomplete), null, `${key} 缺一项就没有原声`);
  assert.equal(m.listeningExampleItem('We stayed resilient.', incomplete), null);
}
assert.equal(m.completeClip({ ...clip, start: Number.NaN }), null);
assert.equal(m.completeClip({ ...clip, start: 200, end: 198 }), null);
assert.equal(m.formatClipTime(195), '03:15');

// 导出走 Rust 生产函数；这里复跑它的精确单测，避免 Node 另写一份格式造成假通过。
const env = { ...process.env };
delete env.CFLAGS;
delete env.CXXFLAGS;
const rust = spawnSync('cargo', ['test', '--offline', '--locked', 'vocab::examples::tests::markdown_includes_listening_clip', '--', '--exact'], {
  cwd: path.resolve('src-tauri'), env, stdio: 'inherit',
});
if (rust.error) throw rust.error;
assert.equal(rust.status, 0, '听力原句导出格式 Rust 单测失败');
console.log('test-listening-example: 通过');
