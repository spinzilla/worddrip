// 安卓真机测试工具。只操作指定手机上的本应用；root 仅用于读取应用数据。
// 默认 adb 来自任务机固定路径，也可用 ES_ADB_PATH 改写；多手机时用 ES_PHONE_SERIAL 指定序列号。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { connect } from './cdp.mjs';
import { sleep } from './proc.mjs';

export const PACKAGE = 'com.englishstudio.app';
export const MAIN_ACTIVITY = `${PACKAGE}/.MainActivity`;
export const APP_DATA = `/data/user/0/${PACKAGE}`;
const ADB = process.env.ES_ADB_PATH || 'D:/android/sdk/platform-tools/adb.exe';

function runProcess(command, args, { timeout = 30000, allowFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    const stdout = [];
    const stderr = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout);
    child.stdout.on('data', chunk => stdout.push(chunk));
    child.stderr.on('data', chunk => stderr.push(chunk));
    child.on('error', error => {
      clearTimeout(timer);
      reject(new Error(`无法运行 ${command}：${error.message}`));
    });
    child.on('close', code => {
      clearTimeout(timer);
      const result = {
        code: code ?? 1,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        get output() {
          return `${this.stdout.toString('utf8')}\n${this.stderr.toString('utf8')}`.trim();
        },
      };
      if (timedOut) {
        reject(new Error(`命令超过 ${Math.round(timeout / 1000)} 秒未结束：${path.basename(command)} ${args.join(' ')}`));
      } else if (result.code !== 0 && !allowFailure) {
        reject(new Error(`命令失败（退出码 ${result.code}）：${path.basename(command)} ${args.join(' ')}\n${result.output}`));
      } else {
        resolve(result);
      }
    });
  });
}

function connectionHelp(detail = '') {
  return `没有找到可用的测试手机。请打开 USB 调试，并在 VMware 选择「虚拟机 → 可移动设备」，把手机连接到虚拟机；再用 adb devices 确认状态是 device。${detail ? `\n${detail}` : ''}`;
}

// 返回唯一可用手机的序列号。指定了 ES_PHONE_SERIAL 时绝不退而选别的手机。
export async function findDevice() {
  let result;
  try {
    result = await runProcess(ADB, ['devices'], { timeout: 10000 });
  } catch (error) {
    throw new Error(connectionHelp(error.message));
  }
  const devices = result.stdout.toString('utf8').split(/\r?\n/).slice(1).flatMap(line => {
    const match = line.trim().match(/^(\S+)\s+(\S+)(?:\s+.*)?$/);
    return match ? [{ serial: match[1], state: match[2] }] : [];
  });
  const wanted = process.env.ES_PHONE_SERIAL?.trim();
  if (wanted) {
    const found = devices.find(device => device.serial === wanted);
    if (found?.state === 'device') return wanted;
    const detail = found
      ? `序列号 ${wanted} 当前状态是 ${found.state}，请先处理手机上的授权提示。`
      : `环境变量 ES_PHONE_SERIAL=${wanted}，但 adb devices 里没有这台可用手机。`;
    throw new Error(connectionHelp(detail));
  }
  const usable = devices.filter(device => device.state === 'device');
  if (usable.length === 1) return usable[0].serial;
  if (usable.length > 1) {
    throw new Error(`连接了多台手机：${usable.map(device => device.serial).join('、')}。请设置 ES_PHONE_SERIAL 指定一台，不替你猜。`);
  }
  const states = devices.length ? `当前设备：${devices.map(device => `${device.serial}(${device.state})`).join('、')}。` : '';
  throw new Error(connectionHelp(states));
}

function xmlDecode(value) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity) => {
    const lower = entity.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    return String.fromCodePoint(Number.parseInt(entity.slice(lower.startsWith('#x') ? 2 : 1), lower.startsWith('#x') ? 16 : 10));
  });
}

function parseNodes(xml) {
  return [...xml.matchAll(/<node\b[^>]*>/g)].map(match => {
    const attributes = {};
    for (const item of match[0].matchAll(/([\w-]+)="([^"]*)"/g)) attributes[item[1]] = xmlDecode(item[2]);
    const bounds = attributes.bounds?.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    return {
      text: attributes.text || '',
      description: attributes['content-desc'] || '',
      bounds: bounds ? bounds.slice(1).map(Number) : null,
    };
  });
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

function unsupportedRoot(output) {
  return { supported: false, reason: `不支持：手机没有可用 root（su），只读应用数据需要 root。${output ? ` su 返回：${output}` : ''}` };
}

export class Phone {
  constructor(serial) {
    if (!serial) throw new Error('创建手机工具前必须先 findDevice() 或传入序列号');
    this.serial = serial;
  }

  async adb(args, options = {}) {
    return runProcess(ADB, ['-s', this.serial, ...args], options);
  }

  async text(args, options = {}) {
    const result = await this.adb(args, options);
    return result.stdout.toString('utf8').trim();
  }

  async packageInfo() {
    const dump = await this.text(['shell', 'dumpsys', 'package', PACKAGE]);
    const versionName = dump.match(/^\s*versionName=([^\s]+)/m)?.[1];
    const debuggable = /^\s*(?:pkgFlags|flags)=\[[^\]]*\bDEBUGGABLE\b/m.test(dump);
    if (!versionName) throw new Error(`安装后 dumpsys package 里没有 ${PACKAGE} 的 versionName，无法确认安装结果。`);
    return { serial: this.serial, packageName: PACKAGE, versionName, debuggable };
  }

  async installOnce(apk) {
    let finished = false;
    let clicked = false;
    const installing = this.adb(['install', '-r', apk], { timeout: 120000, allowFailure: true }).finally(() => {
      finished = true;
    });
    // MIUI 的 USB 安装确认只等约十秒；必须点「继续安装」，不能点广告里的「安装」。
    const confirming = (async () => {
      while (!finished) {
        const point = await this.nativeTapText('继续安装').catch(() => null);
        if (point) {
          clicked = true;
          console.log(`[phone] 已点击 MIUI「继续安装」(${point.x}, ${point.y})`);
        }
        if (!finished) await sleep(400);
      }
    })();
    const result = await installing;
    await confirming;
    return { ...result, clicked };
  }

  async installApk(apk, { fresh = false } = {}) {
    const resolved = path.resolve(apk);
    if (!fs.existsSync(resolved)) throw new Error(`找不到 APK：${resolved}。可先加 --build 重新构建。`);
    let result = await this.installOnce(resolved);
    let output = result.output;
    const signatureConflict = /INSTALL_FAILED_UPDATE_INCOMPATIBLE|INSTALL_FAILED_SHARED_USER_INCOMPATIBLE|signatures do not match/i.test(output);
    if (result.code !== 0 && signatureConflict) {
      if (!fresh) throw new Error(`APK 签名和手机上已有版本冲突。确认这是可清空的测试机后加 --fresh，脚本才会先卸载本应用（应用数据会被清除）。\n${output}`);
      console.log('[phone] 检测到签名冲突，--fresh 允许卸载本应用后重装');
      await this.adb(['uninstall', PACKAGE], { timeout: 60000 });
      result = await this.installOnce(resolved);
      output = result.output;
    }
    if (result.code !== 0 || !/\bSuccess\b/i.test(output)) {
      const hint = /INSTALL_FAILED_USER_RESTRICTED/i.test(output) ? '\nMIUI 未确认「继续安装」，请检查 USB 安装设置后重试。' : '';
      throw new Error(`安装 APK 失败：${output}${hint}`);
    }
    const info = await this.packageInfo();
    if (!info.debuggable) throw new Error(`已安装 ${info.versionName}，但 DEBUGGABLE 标志不存在。请使用 npm run build:android 生成调试版，正式版不能用 CDP。`);
    console.log(`[phone] 安装成功：${info.packageName} ${info.versionName}，DEBUGGABLE 已确认`);
    return info;
  }

  async forceStop() {
    await this.adb(['shell', 'am', 'force-stop', PACKAGE]);
  }

  async launch() {
    const output = await this.text(['shell', 'am', 'start', '-W', '-n', MAIN_ACTIVITY], { timeout: 30000 });
    if (/^Error:|Exception|unable to resolve/i.test(output)) throw new Error(`启动本应用失败：${output}`);
    return output;
  }

  async toBackground() {
    await this.adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME']);
  }

  async toForeground() {
    const output = await this.text(['shell', 'am', 'start', '-n', MAIN_ACTIVITY], { timeout: 30000 });
    if (/^Error:|Exception|unable to resolve/i.test(output)) throw new Error(`回到本应用失败：${output}`);
    return output;
  }

  async connectPhone({ timeout = 60000, skipOnboarding = false } = {}) {
    const info = await this.packageInfo();
    if (!info.debuggable) throw new Error('这个安装包不是调试版，WebView 没开调试，无法 connectPhone；请安装 npm run build:android 产出的 APK。');
    const deadline = Date.now() + timeout;
    let pid = '';
    let socket = '';
    while (Date.now() < deadline && !socket) {
      const pids = (await this.text(['shell', 'pidof', PACKAGE], { allowFailure: true }).catch(() => ''))
        .split(/\s+/).filter(value => /^\d+$/.test(value));
      const unix = await this.text(['shell', 'cat', '/proc/net/unix']).catch(() => '');
      for (const candidate of pids) {
        if (unix.includes(`webview_devtools_remote_${candidate}`)) {
          pid = candidate;
          socket = `webview_devtools_remote_${candidate}`;
          break;
        }
      }
      if (!socket) await sleep(500);
    }
    if (!socket) throw new Error(`等了 ${Math.round(timeout / 1000)} 秒仍找不到本应用进程的 webview_devtools_remote_<pid>。请确认应用已启动且是调试版；正式版只能使用原生截图和界面树。`);

    // tcp:0 由 adb 自己挑空闲端口，避免本机“先查端口再占用”的竞争。
    const forwarded = await this.text(['forward', 'tcp:0', `localabstract:${socket}`]);
    const port = Number.parseInt(forwarded, 10);
    if (!Number.isInteger(port) || port <= 0) {
      throw new Error(`adb forward 没返回可用端口：${forwarded}`);
    }
    const removeForward = async () => {
      await this.adb(['forward', '--remove', `tcp:${port}`], { allowFailure: true });
    };
    try {
      const page = await connect({ port, urlIncludes: 'tauri.localhost', timeout: Math.max(1000, deadline - Date.now()), skipOnboarding });
      const closePage = page.close.bind(page);
      let closed = false;
      page.close = async () => {
        if (closed) return;
        closed = true;
        closePage();
        await removeForward();
      };
      page.phone = { serial: this.serial, pid: Number(pid), port, socket };
      console.log(`[phone] CDP 已连接：pid=${pid}，本机端口=${port}`);
      return page;
    } catch (error) {
      await removeForward();
      throw new Error(`连接手机 WebView 失败：${error.message}`);
    }
  }

  async nativeShot(file) {
    const result = await this.adb(['exec-out', 'screencap', '-p'], { timeout: 30000 });
    if (!result.stdout.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      throw new Error('手机 screencap 返回的不是 PNG，未保存截图');
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, result.stdout);
    console.log(`[phone] 原生截图 ${file}`);
    return file;
  }

  async nativeNodes() {
    const result = await this.adb(['exec-out', 'uiautomator', 'dump', '/dev/tty'], { timeout: 15000, allowFailure: true });
    const all = `${result.stdout.toString('utf8')}\n${result.stderr.toString('utf8')}`;
    const start = all.indexOf('<?xml');
    const end = all.lastIndexOf('</hierarchy>');
    if (start < 0 || end < 0) throw new Error(`读取手机界面树失败：${all.slice(0, 1000)}`);
    return parseNodes(all.slice(start, end + '</hierarchy>'.length));
  }

  async nativeTexts() {
    const nodes = await this.nativeNodes();
    return [...new Set(nodes.flatMap(node => [node.text, node.description]).filter(Boolean))];
  }

  async nativeTapText(text) {
    const wanted = [].concat(text);
    const nodes = await this.nativeNodes();
    const hit = nodes.find(node => {
      if (!node.bounds || !wanted.includes(node.text) && !wanted.includes(node.description)) return false;
      const [left, top, right, bottom] = node.bounds;
      return right > left && bottom > top; // 屏幕外节点常被标成 [0,0][0,0]，绝不能点左上角。
    });
    if (!hit) return false;
    const [left, top, right, bottom] = hit.bounds;
    const x = Math.round((left + right) / 2);
    const y = Math.round((top + bottom) / 2);
    await this.adb(['shell', 'input', 'tap', String(x), String(y)]);
    return { x, y, text: hit.text || hit.description };
  }

  async rootRead(command) {
    const result = await this.adb(['shell', `su -c ${shellQuote(command)}`], { timeout: 30000, allowFailure: true });
    const output = result.output;
    if (result.code !== 0) {
      if (/permission denied|not allowed|must be root|su:.*(?:denied|not found)|unknown user|cannot execute/i.test(output)) return unsupportedRoot(output);
      throw new Error(`root 只读命令失败：${output || `退出码 ${result.code}`}`);
    }
    return { supported: true, stdout: result.stdout };
  }

  async readAppFile(rel) {
    const normalized = String(rel).replaceAll('\\', '/').replace(/^\/+/, '');
    if (!normalized || normalized.split('/').includes('..') || normalized.includes('\0')) throw new Error('readAppFile 只接受应用数据目录内的相对路径，不能包含 ..');
    const result = await this.rootRead(`cat ${shellQuote(`${APP_DATA}/${normalized}`)}`);
    if (!result.supported) return result;
    return { supported: true, path: normalized, content: result.stdout };
  }

  async listAppData() {
    const result = await this.rootRead(`cd ${shellQuote(APP_DATA)} && find . -type f -print`);
    if (!result.supported) return result;
    const files = result.stdout.toString('utf8').split(/\r?\n/).map(line => line.trim().replace(/^\.\//, '')).filter(Boolean).sort();
    return { supported: true, root: APP_DATA, files };
  }
}

// 给只要 CDP page 的脚本用；page.close() 会同时移除 adb forward。
export async function connectPhone(options = {}) {
  const phone = new Phone(options.serial || await findDevice());
  return phone.connectPhone(options);
}