// 安卓真机冒烟：安装调试版 → 词库截图 → 真机后台/前台 visibilitychange → 原生截图 → root 只读列数据。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findDevice, Phone } from './phone.mjs';
import { sleep } from './proc.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_APK = 'D:/tmp/es-android/worddrip-arm64-debug.apk';

function parseArgs(argv) {
  const options = { apk: DEFAULT_APK, fresh: false, build: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--fresh') options.fresh = true;
    else if (argv[i] === '--build') options.build = true;
    else if (argv[i] === '--apk') {
      if (!argv[i + 1]) throw new Error('--apk 后面要写 APK 路径');
      options.apk = argv[++i];
    } else throw new Error(`不认识参数 ${argv[i]}。用法：node dev/e2e/phone-smoke.mjs [--apk <路径>] [--fresh] [--build]`);
  }
  return options;
}

function buildAndroid() {
  return new Promise((resolve, reject) => {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(npm, ['run', 'build:android'], { cwd: APP_ROOT, stdio: 'inherit', windowsHide: true });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`npm run build:android 失败，退出码 ${code}`)));
  });
}

const options = parseArgs(process.argv.slice(2));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.join(process.env.ES_PHONE_E2E_ROOT || 'D:/tmp/es-e2e', `phone-${stamp}`);
fs.mkdirSync(out, { recursive: true });
const result = { startedAt: new Date().toISOString(), out, options, steps: [], failure: null };
let page;
let failure;
const pass = (name, detail = '') => {
  result.steps.push({ name, ok: true, detail });
  console.log(`PASS ${name}${detail ? `：${detail}` : ''}`);
};

try {
  // 先找手机，让“没连接”这个错误几秒内返回，而不是先检查或构建 APK。
  const serial = await findDevice();
  const phone = new Phone(serial);
  pass('找到测试手机', serial);
  if (options.build) {
    await buildAndroid();
    pass('构建安卓调试版');
  }
  result.package = await phone.installApk(options.apk, { fresh: options.fresh });
  pass('安装并核对调试版', `versionName=${result.package.versionName}`);

  await phone.forceStop();
  await phone.launch();
  page = await phone.connectPhone({ timeout: 60000, skipOnboarding: false });
  await page.waitReady('button');
  await page.dismissOnboarding();
  await page.clickText(['词库', 'Library']);
  await page.waitText(['词库', 'Library']);
  await page.screenshot(path.join(out, '01-library.png'));
  pass('词库页与 WebView 截图');

  await page.evaluate(`(() => {
    const state = { count: 0, events: [], initial: document.visibilityState };
    window.__esPhoneVisibility = state;
    document.addEventListener('visibilitychange', () => {
      state.count += 1;
      state.events.push({ state: document.visibilityState, at: Date.now() });
    });
    return state.initial;
  })()`);
  await phone.toBackground();
  await sleep(3000);
  await phone.toForeground();
  const visibility = await page.waitUntil(
    '后台再回前台产生至少两次 visibilitychange，最后 visible',
    `(() => {
      const s = window.__esPhoneVisibility;
      return s && s.count >= 2 && document.visibilityState === 'visible'
        ? { count: s.count, events: s.events, finalState: document.visibilityState }
        : false;
    })()`,
    { timeout: 20000, interval: 250 },
  );
  result.visibility = visibility;
  console.log(`[phone] visibilitychange 计数=${visibility.count}，最后=${visibility.finalState}，事件=${JSON.stringify(visibility.events)}`);
  pass('真机后台/前台可见性事件', `count=${visibility.count}，final=${visibility.finalState}`);

  await page.screenshot(path.join(out, '02-after-foreground.png'));
  pass('回前台后的 WebView 截图');
  await phone.nativeShot(path.join(out, '03-native.png'));
  pass('手机原生截图');

  result.appData = await phone.listAppData();
  if (!result.appData.supported) console.log(`[phone] ${result.appData.reason}`);
  else console.log(`[phone] 应用数据文件 ${result.appData.files.length} 个（su 只读）：\n${result.appData.files.map(file => `  ${file}`).join('\n')}`);
  pass('root 只读列应用数据', result.appData.supported ? `${result.appData.files.length} 个文件` : '手机不支持 root，已明确返回');
  if (page.errors.length) result.pageErrors = [...page.errors];
} catch (error) {
  failure = error;
  result.failure = error.stack || error.message;
  console.error(`FAIL ${error.message}`);
  if (page) await page.screenshot(path.join(out, '99-failure.png')).catch(() => {});
} finally {
  try {
    await page?.close();
  } catch (error) {
    console.error(`清理 adb forward 失败：${error.message}`);
    failure ||= error;
    result.failure ||= error.message;
  }
  result.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(out, 'phone-result.json'), JSON.stringify(result, null, 2));
}

console.log(`${failure ? '真机冒烟失败' : '真机冒烟通过'}，产物：${out}`);
process.exitCode = failure ? 1 : 0;