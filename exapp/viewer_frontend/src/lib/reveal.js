// 「在系统文件管理器中打开目录」的平台适配。
//
// 关键点：**不要依赖 PATH 查找可执行文件**。
// 某些环境（例如 PATH 中存在形如 `"E:\jdk\bin\server` 的未闭合引号条目）会让
// Node/libuv 的 PATH 搜索整体失效，`spawn('explorer.exe')` 直接报 ENOENT
// （连 `cmd.exe` 也解析不到），而系统本身完全能正常打开目录。
// 因此这里优先使用绝对路径（Windows: %SystemRoot%\explorer.exe）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 返回「打开目录」的候选命令（按优先级），每项 `{ cmd, args(dir) }`。
 *
 * Windows 除了 `%SystemRoot%\explorer.exe`，还给两个兜底：
 *   1) `explorer.exe <dir>` —— 正常路径（**绝对路径，不依赖 PATH**）；
 *   2) `rundll32 url.dll,FileProtocolHandler <dir>` —— 资源管理器进程起不来（如 Server Core /
 *      没有交互桌面）时仍可调用 Shell 协议处理器；
 *   3) `cmd.exe /c start "" <dir>` —— 最后兜底（`start` 会重新解析文件关联）。
 * 兜底仅解决「主命令不存在 / spawn 失败」，**解决不了会话隔离**（见 `isNonInteractiveSession`）。
 * @param {string} platform process.platform
 * @param {NodeJS.ProcessEnv} env 进程环境变量
 */
export function fileManagerAttempts(platform, env) {
  const e = env || {};
  if (platform === 'win32') {
    const root = e.SystemRoot || e.WINDIR || 'C:\\Windows';
    const sys32 = path.join(root, 'System32');
    return [
      { cmd: path.join(root, 'explorer.exe'), args: function (dir) { return [dir]; } },
      { cmd: path.join(sys32, 'rundll32.exe'), args: function (dir) { return ['url.dll,FileProtocolHandler', dir]; } },
      { cmd: path.join(sys32, 'cmd.exe'), args: function (dir) { return ['/c', 'start', '', dir]; } },
    ];
  }
  if (platform === 'darwin') {
    return [
      { cmd: '/usr/bin/open', args: function (dir) { return [dir]; } },
      { cmd: 'open', args: function (dir) { return [dir]; } },
    ];
  }
  return [
    { cmd: '/usr/bin/xdg-open', args: function (dir) { return [dir]; } },
    { cmd: '/usr/local/bin/xdg-open', args: function (dir) { return [dir]; } },
    { cmd: 'xdg-open', args: function (dir) { return [dir]; } },
  ];
}

/**
 * 返回「打开目录」可执行文件的候选列表（按优先级）——保留旧 API，内部即 `fileManagerAttempts`。
 * @param {string} platform process.platform
 * @param {NodeJS.ProcessEnv} env 进程环境变量
 */
export function fileManagerCandidates(platform, env) {
  return fileManagerAttempts(platform, env).map(function (a) { return a.cmd; });
}

/**
 * 服务端是否跑在**非交互会话**里（Windows 服务 / 计划任务“不管用户是否登录都运行”）。
 *
 * 这种进程启动的 `explorer.exe` 落在会话 0（Session 0 Isolation）：进程确实起来了，
 * 但窗口不会出现在任何用户的桌面上 → 前端只看到 200，用户什么都看不到。
 * 判断依据：Windows 服务下 `SESSIONNAME` 恒为 `Services`。
 */
export function isNonInteractiveSession(platform, env) {
  if (platform !== 'win32') return false;
  const s = String((env || {}).SESSIONNAME || '').trim().toLowerCase();
  return s === 'services';
}

/**
 * 选出第一个真实存在的候选；都不存在时回退到首选（让 spawn 报错并向上传递）。
 * @param {string} platform
 * @param {NodeJS.ProcessEnv} env
 * @param {(p: string) => boolean} [exists] 便于测试注入
 */
export function pickFileManager(platform, env, exists) {
  const has = exists || function (p) { try { return fs.existsSync(p); } catch (err) { return false; } };
  const cands = fileManagerCandidates(platform, env);
  for (let i = 0; i < cands.length; i++) {
    try { if (has(cands[i])) return cands[i]; } catch (err) { /* 忽略，继续尝试 */ }
  }
  return cands[0];
}

/**
 * 在文件管理器中打开目录。
 * - 按 `fileManagerAttempts` 的顺序逐个试，成功即 resolve 实际使用的命令；
 * - 全部失败（ENOENT / EPERM / 同步抛错）时 reject 最后一个错误 —— 不再静默吞掉。
 * @param {string} dir 目录绝对路径
 * @param {{platform?: string, env?: NodeJS.ProcessEnv, exists?: (p: string) => boolean, spawn?: Function}} [opts]
 * @returns {Promise<string>}
 */
export async function openInFileManager(dir, opts) {
  const o = opts || {};
  const platform = o.platform || process.platform;
  const env = o.env || process.env;
  const spawnFn = o.spawn || spawn;
  const has = o.exists || function (p) { try { return fs.existsSync(p); } catch (err) { return false; } };
  const attempts = fileManagerAttempts(platform, env);
  const safeHas = function (p) { try { return !!has(p); } catch (err) { return false; } };
  const present = attempts.filter(function (a) { return safeHas(a.cmd); });
  // 一个都不存在时仍逐个试：让 spawn 如实报 ENOENT，前端才能提示具体原因
  const list = present.length ? present : attempts;
  let lastErr = null;
  for (let i = 0; i < list.length; i++) {
    try {
      await spawnDetached(spawnFn, list[i].cmd, list[i].args(dir));
      return list[i].cmd;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('no file manager available');
}

// 启动一个 detached 子进程，触发 `spawn` 即 resolve，`error` 时 reject。
function spawnDetached(spawnFn, cmd, args) {
  return new Promise(function (resolve, reject) {
    let child;
    try {
      child = spawnFn(cmd, args, { detached: true, stdio: 'ignore' });
    } catch (e) {
      reject(e);
      return;
    }
    child.once('error', function (e) { reject(e); });
    child.once('spawn', function () {
      try { child.unref(); } catch (e) { /* 忽略 */ }
      resolve(cmd);
    });
  });
}
