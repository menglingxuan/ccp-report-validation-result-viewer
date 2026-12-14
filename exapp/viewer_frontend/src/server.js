#!/usr/bin/env node
// 统一 HTTP 服务：静态站点（查看器）+ 批次扫描 API。
//
//   node server.js              # 启动（默认非租户模式，使用共享数据）
//   node server.js --port 9000  # 覆盖监听端口（优先级最高）
//   node server.js --port 0     # 使用操作系统分配的随机空闲端口
//   node server.js --host 0.0.0.0
//   node server.js --config dev # 使用 config-dev.json
//   node server.js --tenant alice            # 开启租户模式，指定租户 id
//   node server.js --tenant                  # 开启租户模式，租户 id 取当前系统用户名
//   node server.js --no-tenant               # 强制非租户模式（覆盖环境变量）
//   node server.js --data-root C:/data/alice # 指定数据根目录
//   node server.js --audit                   # 启用租户 active 追踪与审查日志
//   node server.js --no-audit                # 关闭（默认关闭，见 config audit）
//
// 接口：
//   GET  /                 查看器首页（public/index.html）
//   GET  /config.json      统一配置（供浏览器读取；urls.batches 会指向租户索引）
//   GET  /tenant[/...]     租户数据（batches-index.json 与批次数据）
//   POST /scan             触发一次完整批次扫描（GET 亦可用，便于浏览器直连）
//   GET  /scan/progress    扫描进度（SSE）
//   GET  /status | /health 服务状态与当前配置
//   GET|POST /api/favorites 收藏夹读写
//   POST /api/ignore        忽略配置回写（按租户隔离，支持 If-Match）
//   GET  /api/batch         批次元数据 + 当前 ETag（写回前取 If-Match 用）
//   POST /api/batch         批次软删除 / 收藏 / 名称与描述 / 标签（支持 If-Match 乐观并发）
//   POST /api/reveal        在系统文件管理器中打开批次目录
//   POST /api/export        数据导出：把前端算好的行写成 CSV / XLSX 并落盘（返回绝对目录，可直接用 /api/reveal 打开）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadConfig, resolveConfigFile, readConfigJson, SRC_ROOT, resolveTaskConfigFile, profileOfConfigFile } from './lib/config.js';
import { scan, sanitizeTags, MAX_BATCH_NAME_LEN, MAX_BATCH_DESC_LEN } from './lib/scanner.js';
import { stringifyJSON } from './lib/json-write.js';
import { reconcileFavoriteTree, FAV_ARCHIVE_PKG } from './lib/favorites.js';
import { validateFile } from './lib/validate.js';
// 数据导出写盘器（CSV 转义 / 最小 XLSX 打包），与前端「算行」分离，口径仍然只在前端一份。
import { writeExportFiles } from './lib/export-writer.js';
// 验证任务（New Validation 向导）：完全独立的模块 + 独立配置文件 task-config.json
import { normalizeTaskConfig, sanitizeTaskConfig, TaskRunner, buildTaskArgv, quoteArgv, parseProjectIds } from './lib/task-runner.js';
// 「在系统文件管理器中打开目录」：Launcher 用绝对路径解析（不依赖 PATH），失败会如实上抛。
import { openInFileManager, isNonInteractiveSession } from './lib/reveal.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
// 读取 CLI 参数（支持 `--flag value` 与 `--flag=value` 两种写法）。
//   --config/--profile 切换配置文件；--port/--host 覆盖监听地址；
//   --tenant[=xxx] 开启租户模式；--data-root 指定数据根目录；
//   --task-config=xxx 指定验证任务配置（xxx = 配置名 → task-config-xxx.json，或直接给路径）。
function cliValue(...names) {
  for (const n of names) {
    const eq = n + '=';
    for (let i = 0; i < process.argv.length; i += 1) {
      const a = process.argv[i];
      if (a.indexOf(eq) === 0) return a.slice(eq.length);
    }
    const i = process.argv.indexOf(n);
    const next = i === -1 ? undefined : process.argv[i + 1];
    if (next && next.indexOf('--') !== 0) return next;
  }
  return undefined;
}
// --tenant 后的可选值：不带参数（下一 token 缺失或以 -- 开头）时返回空串（表示取默认用户名）。
function tenantArgValue() {
  const i = process.argv.indexOf('--tenant');
  const next = process.argv[i + 1];
  if (next === undefined || next.startsWith('--')) return '';
  return next;
}
const cfgName = cliValue('--config', '--profile');
if (cfgName) process.env.REPORT_VIEWER_CONFIG = cfgName;
const dataRootArg = cliValue('--data-root');
if (dataRootArg) process.env.REPORT_VIEWER_DATA_ROOT = dataRootArg;
// audit 开关：--audit 开启 / --no-audit 关闭（布尔旗标，覆盖 config 与环境变量）。
const auditFlag = process.argv.includes('--no-audit') ? false : (process.argv.includes('--audit') ? true : undefined);
// 租户模式开关：--no-tenant 强制关闭；--tenant[=xxx] 开启（缺省值为当前系统用户名）。
const tenantFlag = process.argv.includes('--no-tenant') ? false : (process.argv.includes('--tenant') ? tenantArgValue() : undefined);
const CFG = loadConfig({ host: cliValue('--host'), port: cliValue('--port'), tenant: tenantFlag, audit: auditFlag });
const ACTIVE_CONFIG_FILE = resolveConfigFile();

// 下发给浏览器的配置（/config.json 的底稿）：启动时读**一次**，并兼容 UTF-8 BOM / UTF-16。
// 历史问题：请求时二次读原始文件、失败就静默回退 `{}` —— 前端拿不到 runType / features，
// 于是「生产环境所有 features 缺省关闭」，批次 dock 整条消失（改配置时被写成 UTF-16/BOM 即可触发）。
const PUBLIC_CONFIG = (function () {
  try {
    return readConfigJson(ACTIVE_CONFIG_FILE);
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    console.error('[report-viewer] Failed to read config file; /config.json will serve the effective server config: '
      + ACTIVE_CONFIG_FILE + ' -> ' + msg);
    return null;
  }
})();
if (CFG.configFileError) {
  console.error('[report-viewer] Failed to parse config file, server fell back to defaults: ' + ACTIVE_CONFIG_FILE + ' -> ' + CFG.configFileError);
}

// 回退用的「安全配置」：只取浏览器真正需要的字段，不泄露 srcRoot / 数据根等服务器路径。
function publicConfigFromCFG() {
  const clone = function (v) { return v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v; };
  return {
    runType: CFG.runType,
    compatibleApiVersions: CFG.compatibleApiVersions,
    urls: clone(CFG.urls) || {},
    ui: clone(CFG.ui) || {},
    features: clone(CFG.features) || {},
    limits: clone(CFG.limits) || {},
    batches: clone(CFG.batches) || {},
    columns: clone(CFG.columns),
  };
}

// 收藏夹服务端持久化：每个租户在自身数据根下拥有独立 favorites.json（多用户互不干扰）。
function resolveFavoritesFile() {
  return path.join(CFG.tenant.dataRoot, 'favorites.json');
}
const FAVORITES_FILE = resolveFavoritesFile();

// 「在系统文件管理器中打开批次目录」开关：features.revealPath 显式设置优先，
// 否则仅在 dev/test 环境默认开启（未显式配置的 prod 不向客户端暴露打开本地目录的能力）。
// 本仓库四份配置文件均显式 true（全部本地部署 / 本地运行），与服务默认口径无关。
const REVEAL_ENABLED = (function () {
  const f = CFG.features || {};
  if (typeof f.revealPath === 'boolean') return f.revealPath;
  const rt = String(CFG.runType || '').toLowerCase();
  return rt === 'dev' || rt === 'test';
})();

/* ---------- 验证任务（Validation Task）：独立模块 + 独立配置文件 ----------
 * 与 config.json 完全解耦：CLI 命令 / 工作目录 / 环境变量都只活在这个文件里，
 * 下发给浏览器的只有「选项、标签、限制」这些不敏感信息（见 sanitizeTaskConfig）。
 * 路径优先级（完整规则见 lib/config.js 的 resolveTaskConfigFile）：
 *   ① --task-config=xxx / REPORT_VIEWER_TASK_CONFIG：
 *        xxx 是路径（含 / \ 或以 .json 结尾）→ 直接用；否则当配置名 → task-config-xxx.json
 *   ② task-config-<config>.json：<config> 取自**当前生效的配置文件**
 *        （config-uat.json → task-config-uat.json；--config/--profile 与 REPORT_VIEWER_CONFIG 都算）
 *   ③ task-config-<runType>.json（runType 来自当前生效的 config-*.json）
 *   ④ 都没有 → task-config.json（dev / test 等没有同名配置时共用的默认）
 *
 * 显式指定但文件不存在（或解析失败）：**报错并阻止启动**（退出码 1）——
 *   指定了配置却跑出一份别的配置最容易让人误判，宁可不启动。
 * 未显式指定、默认 task-config.json 也不存在：告警并把向导置为禁用（服务照常启动）。
 */
const TASK_CONFIG_EXPLICIT = String(cliValue('--task-config') || process.env.REPORT_VIEWER_TASK_CONFIG || '').trim();
const TASK_CONFIG_FILE = resolveTaskConfigFile({
  srcRoot: SRC_ROOT,
  explicit: TASK_CONFIG_EXPLICIT,
  // 优先用「生效配置文件」反推的同名 profile（config-uat.json → uat），其次环境变量里写的 profile
  profile: profileOfConfigFile(ACTIVE_CONFIG_FILE) || process.env.REPORT_VIEWER_CONFIG,
  runType: CFG.runType,
});
// 显式指定的配置出问题：打错误并终止进程（在监听端口之前）
function failTaskConfig(reason) {
  console.error('[report-viewer] ' + reason);
  console.error('[report-viewer] The task config was given explicitly via --task-config / REPORT_VIEWER_TASK_CONFIG, '
    + 'so the server refuses to start. Check the value or the file (a plain name maps to task-config-<name>.json).');
  process.exit(1);
}
const TASK_CFG = (function () {
  try {
    if (!fs.existsSync(TASK_CONFIG_FILE)) {
      if (TASK_CONFIG_EXPLICIT) {
        failTaskConfig('Task config not found: ' + TASK_CONFIG_FILE
          + ' (from --task-config / REPORT_VIEWER_TASK_CONFIG)');
        return normalizeTaskConfig({ enabled: false });   // 仅为可达性（failTaskConfig 已退出）
      }
      // 未显式指定：默认配置缺失 → 向导禁用，服务其它功能照常
      console.warn('[report-viewer] Task config not found, validation wizard stays disabled: ' + TASK_CONFIG_FILE);
      return normalizeTaskConfig({ enabled: false });
    }
    return normalizeTaskConfig(JSON.parse(fs.readFileSync(TASK_CONFIG_FILE, 'utf8')));
  } catch (e) {
    const msg = 'Failed to read task config: ' + TASK_CONFIG_FILE + ' -> ' + (e && e.message ? e.message : e);
    // 显式指定的配置解析不了也是配置错误：同样阻止启动
    if (TASK_CONFIG_EXPLICIT) {
      failTaskConfig(msg);
      return normalizeTaskConfig({ enabled: false });
    }
    console.error('[report-viewer] ' + msg + ' (validation wizard stays disabled)');
    return normalizeTaskConfig({ enabled: false });
  }
})();
const TASK_RUNNER = new TaskRunner(TASK_CFG, { tasksRoot: path.join(CFG.tenant.dataRoot, 'tasks') });

// 原子写入：先写临时文件再 rename，避免多实例/并发写同一文件时读到半截内容。
// 内容统一由 lib/json-write.js 的 stringifyJSON() 产出（缩进 + 结尾换行）：
// 手写 JSON.stringify(x, null, 2) 会漏掉尾换行，让受版本管理的用户态文件每次写入都
// 多出 git 的 "\ No newline at end of file" 噪声。
function writeJsonAtomic(filePath, obj) {
  writeFileAtomic(filePath, stringifyJSON(obj, { pretty: true }));
}
function writeFileAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = path.join(path.dirname(filePath), '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8));
  fs.writeFileSync(tmp, data, 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) {}
    // 个别文件系统 rename 覆盖失败时退回直接写入。
    fs.writeFileSync(filePath, data, 'utf8');
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const COMPRESSIBLE = { '.html': 1, '.css': 1, '.js': 1, '.mjs': 1, '.json': 1, '.svg': 1, '.txt': 1 };

// 静态资源压缩：优先 brotli，其次 gzip（都按 ETag 缓存结果，避免每个请求重算）。
// brotli 质量取 9：实测样例数据（4.57 MB 缩进版 / 2.69 MB 紧凑版）
//   q4=141 KB(7ms) · q5=108 KB(11ms) · q6=95 KB(11ms) · q9=75 KB(21ms) · q11=65 KB(2125ms)
//   gzip=208 KB(12ms) —— q9 是拐点：比 q11 快 100 倍、只大 13%；比 gzip 再小 64%。
const BROTLI_QUALITY = 9;
const COMPRESS_MIN_BYTES = 1024;
const COMPRESS_CACHE_MAX = 32;                       // 条目数上限（每项 = ETag+编码 -> 压缩后的 Buffer）
const compressCache = new Map();
function compressedBody(etag, kind, buf) {
  const key = kind + ':' + etag;
  const hit = compressCache.get(key);
  if (hit) return hit;
  const out = kind === 'br'
    ? zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY } })
    : zlib.gzipSync(buf);
  if (compressCache.size >= COMPRESS_CACHE_MAX) compressCache.delete(compressCache.keys().next().value);
  compressCache.set(key, out);
  return out;
}
// 依 Accept-Encoding 选编码：br > gzip > 无（q=0 表示显式拒绝该编码）。
function pickEncoding(acceptEncoding) {
  const ae = String(acceptEncoding || '').toLowerCase();
  const rejected = function (name) { return new RegExp(name + '\\s*;\\s*q=0\\b').test(ae); };
  if (ae.indexOf('br') !== -1 && !rejected('br')) return 'br';
  if (ae.indexOf('gzip') !== -1 && !rejected('gzip')) return 'gzip';
  return null;
}

// 强 ETag（内容哈希，与静态文件服务同格式）——写回接口用它做乐观并发（If-Match）。
function etagOf(buf) {
  return '"' + crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) + '"';
}
function etagOfFile(file) {
  try { return etagOf(fs.readFileSync(file)); } catch (e) { return null; }
}

// 写操作通用防护：
//   ① 仅允许同源：浏览器带 Origin 时其 host 必须与请求 Host 一致（无 Origin 的 curl/脚本不受限）；
//   ② 限制请求体大小：按 Content-Length 预判，避免超大写回体拖垮服务。
// 默认 256 KB 足够配置回写 / 收藏夹；导出是把「全部行」当 JSON 传过来，量级完全不同，
// 所以 /api/export 单独用 dataExport.limits.maxRequestBytes（默认 64 MB）。
const MAX_API_BODY = 256 * 1024;
function exportBodyLimit() {
  const limits = (CFG.dataExport && CFG.dataExport.limits) || {};
  return Number(limits.maxRequestBytes) > 0 ? Number(limits.maxRequestBytes) : 64 * 1024 * 1024;
}
function guardMutation(req, res, maxBody) {
  const origin = req.headers && req.headers.origin;
  if (origin) {
    let host = '';
    try { host = new URL(origin).host.toLowerCase(); } catch (e) { host = ''; }
    const self = String((req.headers && req.headers.host) || '').toLowerCase();
    if (!host || host !== self) { json(res, 403, { ok: false, error: '跨源请求被拒绝' }); return false; }
  }
  const limit = Number(maxBody) > 0 ? Number(maxBody) : MAX_API_BODY;
  const len = parseInt((req.headers && req.headers['content-length']) || '0', 10) || 0;
  if (len > limit) { json(res, 413, { ok: false, error: '请求体过大（上限 ' + limit + ' 字节）' }); return false; }
  return true;
}

function serveFile(req, res, absPath) {
  fs.readFile(absPath, function (err, data) {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(absPath).toLowerCase();
    // 强 ETag（内容哈希）：不同内容绝不会共享缓存；所有文件一律 no-cache 强制重校验，保证数据绝不陈旧。
    const etag = etagOf(data);
    const inm = req.headers['if-none-match'];
    if (inm && inm === etag) {
      res.writeHead(304, { 'ETag': etag, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'ETag': etag,
      'Cache-Control': 'no-cache',
    };
    // 可压缩类型：按 Accept-Encoding 选 br / gzip；不可压缩时同样要下发 Vary，
    // 否则中间缓存可能把「压缩过的响应」喂给不支持该编码的客户端。
    const kind = COMPRESSIBLE[ext] ? pickEncoding(req.headers['accept-encoding']) : null;
    if (kind && data.length > COMPRESS_MIN_BYTES) {
      const body = compressedBody(etag, kind, data);
      headers['Content-Encoding'] = kind;
      headers['Content-Length'] = body.length;
      headers['Vary'] = 'Accept-Encoding';
      res.writeHead(200, headers);
      res.end(body);
    } else {
      if (COMPRESSIBLE[ext]) headers['Vary'] = 'Accept-Encoding';
      headers['Content-Length'] = data.length;
      res.writeHead(200, headers);
      res.end(data);
    }
  });
}

function serveStatic(reqUrl) {
  const urlPath = decodeURIComponent((reqUrl || '/').split('?')[0]);
  let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const abs = path.resolve(CFG.server.webRootAbs, rel);
  // 路径穿越防护：限定在 webRoot 内
  if (abs !== CFG.server.webRootAbs && !abs.startsWith(CFG.server.webRootAbs + path.sep)) {
    return null;
  }
  return fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : null;
}

let STATE = { running: false, last: null, progress: { phase: 'idle', dirCount: 0, batchCount: 0, skipped: 0 } };
const SSE_CLIENTS = new Set();

function readIndexCount() {
  try {
    const idx = JSON.parse(fs.readFileSync(CFG.scan.outAbs, 'utf8'));
    if (typeof idx.count === 'number') return idx.count;
    if (Array.isArray(idx.batches)) return idx.batches.length;
  } catch (e) {}
  return null;
}

function broadcastProgress() {
  const payload = 'data: ' + JSON.stringify(STATE.progress) + '\n\n';
  SSE_CLIENTS.forEach(function (r) {
    try { r.write(payload); } catch (e) { SSE_CLIENTS.delete(r); }
  });
}

async function handleScan(res) {
  if (STATE.running) {
    json(res, 409, { ok: false, error: '已有扫描任务进行中', running: true });
    return;
  }
  STATE.running = true;
  STATE.progress = { phase: 'scanning', dirCount: 0, batchCount: 0, skipped: 0 };
  broadcastProgress();
  const t0 = Date.now();
  let result;
  try {
    const r = await scan({
      basedir: CFG.scan.basedirAbs,
      out: CFG.scan.outAbs,
      ignore: CFG.scan.ignore,
      env: CFG.scan.env,
      // 可兼容版本白名单来自 config.json（与前端 /status 回显同一份）。
      compatibleApiVersions: CFG.compatibleApiVersions,
      onProgress: function (p) {
        STATE.progress = { phase: 'scanning', dirCount: p.dirCount, batchCount: p.batchCount, skipped: p.skipped };
        broadcastProgress();
      },
    });
    result = { ok: r.ok, error: r.ok ? null : r.error, count: r.count, batches: r.batches, skipped: r.skipped };
  } catch (e) {
    result = { ok: false, error: '扫描异常：' + (e && e.message ? e.message : e), count: 0, batches: [], skipped: 0 };
  }
  const durationMs = Date.now() - t0;
  STATE.running = false;
  STATE.progress = { phase: 'done', dirCount: STATE.progress.dirCount, batchCount: result.count, skipped: result.skipped };
  broadcastProgress();
  STATE.last = { at: new Date().toISOString(), ok: result.ok, error: result.error || null, durationMs: durationMs };
  // 扫描会重写索引（→ 星标可能"凭空出现"）：随即对账一次收藏夹，把只有 meta 标记的批次补进 archived。
  if (result.ok) reconcileFavoritesFile('scan');
  json(res, result.ok ? 200 : 500, {
    ok: result.ok,
    count: result.ok ? readIndexCount() : 0,
    durationMs: durationMs,
    skipped: result.skipped,
    error: result.error || null,
  });
}

// 收藏夹 API（服务端持久化，多用户共享）。
function readFavorites() {
  try {
    const raw = fs.readFileSync(FAVORITES_FILE, 'utf8');
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch (e) {
    return {};
  }
}
function writeFavorites(tree) {
  writeJsonAtomic(FAVORITES_FILE, tree);
}

// 收藏自愈（"类 2 方案"）：`batch-meta.favorite === true` 但不在 favorites.json 里时，
// 自动补进保留包 `archived`。
// 触发时机就是两份数据可能分叉的三处：启动、完整扫描后、元数据写回后的索引重建完成时。
// 只写 favorites.json（不回写 batch-meta），因此不会与 rescanIndex 形成循环。
function reconcileFavoritesFile(reason) {
  try {
    const tree = readFavorites();
    let idx = { batches: [] };
    try { idx = JSON.parse(fs.readFileSync(CFG.scan.outAbs, 'utf8')) || idx; } catch (e) {}
    const res = reconcileFavoriteTree(tree, idx.batches || [], { pkg: FAV_ARCHIVE_PKG });
    if (!res.added.length) return res;
    writeJsonAtomic(FAVORITES_FILE, res.tree);
    const head = res.added.slice(0, 5).join(', ') + (res.added.length > 5 ? ' …' : '');
    console.log('[report-viewer] Favorites self-heal (' + reason + '): ' + res.added.length
      + ' batch(es) had a favorite flag in meta but were missing from favorites, added to "' + FAV_ARCHIVE_PKG + '": ' + head);
    return res;
  } catch (e) {
    console.warn('[report-viewer] Favorites self-heal failed: ' + (e && e.message ? e.message : e));
    return { tree: null, added: [] };
  }
}
function handleFavoritesGet(res) {
  // 带上当前 ETag，供客户端写入时做 If-Match 乐观并发。
  json(res, 200, { ok: true, favorites: readFavorites(), etag: etagOfFile(FAVORITES_FILE) });
}

// 忽略配置默认相对路径（config.json 的 urls.ignore）。
function defaultIgnoreUrl() {
  try {
    const cfg = readConfigJson(ACTIVE_CONFIG_FILE) || {};
    const v = cfg.urls && cfg.urls.ignore;
    if (typeof v === 'string' && v) return v;
  } catch (e) {}
  return 'ignore-config-by-platform.json';
}

// 把「web 相对路径」解析为可写的忽略配置文件路径：
//   租户模式 -> 限定在租户数据根（CFG.tenant.dataRoot）内；否则 -> 限定在 web 根内。
// 仅允许写 ①config.urls.ignore 指向的配置文件，②批次目录（scan.basedirAbs）内的 .json（批次级忽略配置）；
// 拒绝跨域地址、其它协议（file: 等）与路径穿越。/tenant/ 前缀归一化到对应根目录。
// host 为当前请求的 Host，用于校验同源绝对 URL（批次级 ignoreUrl 在浏览器侧可能已是绝对地址）。
function resolveWritableConfigPath(rel, host) {
  let clean = String(rel || '').trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(clean)) {
    try {
      const u = new URL(clean);
      if (!host || u.host.toLowerCase() !== String(host).toLowerCase()) return null;
      clean = u.pathname;
    } catch (e) { return null; }
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)) {
    return null;
  }
  clean = clean.split('?')[0].split('#')[0].replace(/\\/g, '/').replace(/^\/+/, '');
  if (clean === 'tenant' || clean.startsWith('tenant/')) clean = clean.slice('tenant'.length).replace(/^\/+/, '');
  else if (clean === 'data-root' || clean.startsWith('data-root/')) clean = clean.slice('data-root'.length).replace(/^\/+/, '');
  if (!clean || !/\.json$/i.test(clean)) return null;
  const root = path.resolve(CFG.tenant.enabled || CFG.dataRootIsolated ? CFG.tenant.dataRoot : CFG.server.webRootAbs);
  const abs = path.resolve(root, clean);
  if (abs === root || !abs.startsWith(root + path.sep)) return null;
  const configured = path.resolve(root, String(defaultIgnoreUrl()).replace(/^\/+/, '').replace(/^(tenant|data-root)\//, ''));
  if (abs === configured) return abs;
  const batches = path.resolve(CFG.scan.basedirAbs);
  return abs.startsWith(batches + path.sep) ? abs : null;
}

// 忽略配置回写：写入「当前生效的配置文件」（客户端传入自己实际加载的那个 url）。
// 与收藏夹同一套持久化风格：原子写入 + 按租户隔离路径。
function handleIgnorePost(req, res) {
  let body = '';
  req.on('data', function (c) { body += String(c); });
  req.on('end', function () {
    try {
      const data = JSON.parse(body || '{}');
      const cfg = data.config;
      if (cfg === undefined || cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) {
        json(res, 400, { ok: false, error: 'config 必须是对象' });
        return;
      }
      const rel = (typeof data.url === 'string' && data.url) ? data.url : defaultIgnoreUrl();
      const abs = resolveWritableConfigPath(rel, req.headers && req.headers.host);
      if (!abs) { json(res, 403, { ok: false, error: '不允许写入该路径：' + rel }); return; }
      // 乐观并发：客户端带上它实际加载时的 ETag，与服务端当前文件不一致则拒绝（避免多会话互相覆盖）。
      const want = (typeof data.ifMatch === 'string' && data.ifMatch) || String((req.headers && req.headers['if-match']) || '');
      if (want && want !== '*') {
        const cur = etagOfFile(abs);
        if (!cur || want !== cur) { json(res, 409, { ok: false, error: '配置已被其他会话修改', etag: cur }); return; }
      }
      writeJsonAtomic(abs, cfg);
      json(res, 200, { ok: true, url: abs, etag: etagOfFile(abs) });
    } catch (e) {
      json(res, 500, { ok: false, error: '保存失败：' + (e && e.message ? e.message : e) });
    }
  });
}
function handleFavoritesPost(req, res) {
  let body = '';
  req.on('data', function (c) { body += String(c); });
  req.on('end', function () {
    try {
      const data = JSON.parse(body || '{}');
      const tree = data.favorites;
      if (tree === undefined || tree === null || typeof tree !== 'object' || Array.isArray(tree)) {
        json(res, 400, { ok: false, error: 'favorites 必须是对象' });
        return;
      }
      // 乐观并发：与服务端当前文件不一致则拒绝（客户端先用 GET /api/favorites 拿 etag）。
      const want = (typeof data.ifMatch === 'string' && data.ifMatch) || String((req.headers && req.headers['if-match']) || '');
      if (want && want !== '*') {
        const cur = etagOfFile(FAVORITES_FILE);
        if (!cur || want !== cur) { json(res, 409, { ok: false, error: '收藏夹已被其他会话修改', etag: cur }); return; }
      }
      writeFavorites(tree);
      json(res, 200, { ok: true, etag: etagOfFile(FAVORITES_FILE) });
    } catch (e) {
      json(res, 500, { ok: false, error: '保存失败：' + (e && e.message ? e.message : e) });
    }
  });
}

// 重新扫描并重建批次索引。
// 元数据写回（收藏 / 软删除 / 名称与描述 / 标签）后必须调用：客户端刷新页面时
// 直接读取 batches-index.json，索引不重建就会回退到写回前的旧值。
async function rescanIndex() {
  try {
    await scan({
      basedir: CFG.scan.basedirAbs,
      out: CFG.scan.outAbs,
      ignore: CFG.scan.ignore,
      env: CFG.scan.env,
      compatibleApiVersions: CFG.compatibleApiVersions,
    });
    // 元数据写回后索引是最新的：立刻对账收藏夹（favorite=true 但树里没有 → 补进 archived）。
    reconcileFavoritesFile('meta write-back');
    return true;
  } catch (e) {
    console.warn('[report-viewer] Index rebuild failed after metadata write-back: ' + (e && e.message ? e.message : e));
    return false;
  }
}

// 批次元数据写回：软删除 / 恢复 / 收藏 / 名称与描述 / 标签。
// 乐观并发：客户端带 If-Match（body 的 ifMatch 或 If-Match 头，值为 GET /api/batch 拿到的 etag），
// 与服务端当前 batch-meta.json 不一致（或文件已被删除）则 409 且不写入；成功后回传新 etag，
// 客户端无需重新 GET 即可继续写入。* 视为不校验（与 /api/ignore、/api/favorites 同一语义）。
function batchMetaPath(batchId) {
  let idx = { batches: [] };
  try { idx = JSON.parse(fs.readFileSync(CFG.scan.outAbs, 'utf8')); } catch (e) {}
  const b = (idx.batches || []).find(function (x) { return x.batchId === batchId; });
  return (b && b.path) ? path.join(b.path.split('/').join(path.sep), 'batch-meta.json') : null;
}
function readIfMatch(data, req) {
  return (typeof data.ifMatch === 'string' && data.ifMatch) || String((req.headers && req.headers['if-match']) || '');
}
function handleBatchGet(res, query) {
  // id / batchId 两种写法都接受（与 POST body 的 batchId 对齐）。
  const batchId = String((query && (query.get('id') || query.get('batchId'))) || '').trim();
  if (!batchId) { json(res, 400, { ok: false, error: 'id 必填' }); return; }
  const metaPath = batchMetaPath(batchId);
  if (!metaPath) { json(res, 404, { ok: false, error: '批次不存在：' + batchId }); return; }
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) || {}; } catch (e) {}
  // etag 为 null 表示该批次还没有 batch-meta.json（首次写入无需 If-Match）。
  json(res, 200, { ok: true, batchId: batchId, meta: meta, etag: etagOfFile(metaPath) });
}
function handleBatchAction(req, res) {
  let body = '';
  req.on('data', function (c) { body += String(c); });
  req.on('end', async function () {
    try {
      const data = JSON.parse(body || '{}');
      const batchId = data.batchId;
      const hasDeleted = typeof data.deleted === 'boolean';
      const hasFavorite = typeof data.favorite === 'boolean';
      const hasTags = Array.isArray(data.tags);
      const hasName = typeof data.batchName === 'string';
      const hasDesc = typeof data.description === 'string';
      if (!batchId) { json(res, 400, { ok: false, error: 'batchId 必填' }); return; }
      // 批次名不允许为空（批次名允许重复：重名只在前端告警，不影响回写）。
      const nextName = hasName ? String(data.batchName).trim().slice(0, MAX_BATCH_NAME_LEN) : null;
      if (hasName && !nextName) { json(res, 400, { ok: false, error: 'batchName 不能为空' }); return; }

      const metaPath = batchMetaPath(batchId);
      if (!metaPath) { json(res, 404, { ok: false, error: '批次不存在：' + batchId }); return; }

      // 乐观并发：客户端带它读取时的 ETag，与服务端当前文件不一致（或文件已不存在）则拒绝，
      // 避免多会话并发写同一字段时默默互相覆盖。
      const cur = etagOfFile(metaPath);
      const want = readIfMatch(data, req);
      if (want && want !== '*') {
        if (!cur || want !== cur) { json(res, 409, { ok: false, error: '批次元数据已被其他会话修改', etag: cur }); return; }
      }

      let meta = {};
      try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) || {}; } catch (e) {}
      meta.batchId = meta.batchId || batchId;
      if (hasDeleted) meta.deleted = data.deleted;
      if (hasFavorite) meta.favorite = data.favorite;
      if (hasName) meta.batchName = nextName;
      // 描述：允许多行；空值表示清除该字段。
      if (hasDesc) {
        const desc = String(data.description).replace(/\r\n/g, '\n').trim().slice(0, MAX_BATCH_DESC_LEN);
        if (desc) meta.description = desc;
        else delete meta.description;
      }
      // 标签回写：仅覆盖 tags 字段（空数组表示清除）；其余字段与顺序保持不变。
      if (hasTags) {
        const tags = sanitizeTags(data.tags);
        if (tags.length) meta.tags = tags;
        else delete meta.tags;
      }
      writeJsonAtomic(metaPath, meta);
      // 写回与索引刷新必须成对，否则刷新页面会读到写回前的旧索引。
      // 重建失败时仍返回 200（meta 已落盘），但把 indexRebuilt=false 告诉客户端（星标等索引字段会滞后）。
      const indexRebuilt = await rescanIndex();
      json(res, 200, {
        ok: true,
        batchId: batchId,
        etag: etagOfFile(metaPath),
        indexRebuilt: indexRebuilt,
        deleted: hasDeleted ? data.deleted : undefined,
        favorite: hasFavorite ? data.favorite : undefined,
        batchName: hasName ? meta.batchName : undefined,
        description: hasDesc ? (meta.description || '') : undefined,
        tags: hasTags ? (meta.tags || []) : undefined,
      });
    } catch (e) {
      json(res, 500, { ok: false, error: '操作失败：' + (e && e.message ? e.message : e) });
    }
  });
}

// 在系统文件管理器中打开批次目录 / 导出目录。
// 安全约束：仅当 features.revealPath 开启（四份配置均显式开启，未配置时 dev/test 默认开启）；
// 路径必须位于①批次根目录（scan.basedirAbs）或②数据导出根目录（dataExport.output）内，
// 且为已存在的目录（realpath 后再校验一次）。
function handleReveal(req, res) {
  if (!REVEAL_ENABLED) { json(res, 403, { ok: false, code: 'disabled', error: '当前环境未开启「打开目录」功能' }); return; }
  // 白名单根目录：批次根 + 导出根（导出根由 resolveExportDir('') 按配置算，可能是相对数据根的子目录或绝对路径）。
  const exportRoot = resolveExportDir('');
  const roots = [path.resolve(CFG.scan.basedirAbs)];
  if (exportRoot && path.isAbsolute(exportRoot)) roots.push(path.resolve(exportRoot));
  // 导出到任意绝对目录时（allowAbsolutePath），只放行「真的刚写过」的那些目录
  RECENT_EXPORT_DIRS.forEach(function (d) { roots.push(path.resolve(d)); });
  // Windows 路径大小写不敏感（realpath 会把路径改写成磁盘上的真实大小写，配置里的大小写往往不同）
  const caseFold = function (p) { return process.platform === 'win32' ? String(p).toLowerCase() : String(p); };
  const insideAny = function (p) {
    const t = caseFold(p);
    return roots.some(function (r) {
      const base = caseFold(r);
      return t === base || t.startsWith(base + path.sep);
    });
  };
  let body = '';
  req.on('data', function (c) { body += String(c); });
  req.on('end', function () {
    try {
      const data = JSON.parse(body || '{}');
      if (!data.path) { json(res, 400, { ok: false, error: 'path 必填' }); return; }
      const abs = path.resolve(String(data.path));
      if (!insideAny(abs)) { json(res, 403, { ok: false, error: '路径不在批次目录 / 导出目录内' }); return; }
      let real;
      try { real = fs.realpathSync(abs); } catch (e) { json(res, 404, { ok: false, error: '目录不存在：' + abs }); return; }
      if (!insideAny(real)) { json(res, 403, { ok: false, error: '路径不在批次目录 / 导出目录内' }); return; }
      if (!fs.statSync(real).isDirectory()) { json(res, 400, { ok: false, error: '不是目录：' + real }); return; }
      // 启动文件管理器：成功/失败都要如实回应（失败时前端会提示，不再是无声无息）。
      // 错误消息不带前缀，由前端拼接本地化提示（避免「打开目录失败： 打开目录失败：…」重复）。
      // 另外把两个「看起来成功但用户看不到」的情况一并告知前端：
      //   session: 'services' → 服务端跑在 Windows 服务 / 非交互会话，窗口会落在会话 0（用户桌面看不到）；
      //   remote: true         → 浏览器不在服务器本机，窗口开在服务器上（远程访问时同样看不到）。
      const session = isNonInteractiveSession(process.platform, process.env) ? 'services' : '';
      const remote = !isLocalRequest(req);
      openInFileManager(real).then(function (launcher) {
        json(res, 200, { ok: true, path: real.split(path.sep).join('/'), launcher: launcher, session: session, remote: remote });
      }).catch(function (e) {
        console.warn('[report-viewer] Failed to reveal path: ' + (e && e.message ? e.message : e));
        json(res, 500, { ok: false, session: session, remote: remote, error: (e && e.message) ? e.message : String(e) });
      });
    } catch (e) {
      json(res, 500, { ok: false, error: (e && e.message) ? e.message : String(e) });
    }
  });
}

// 请求是否来自本机（回环地址或本机任一网卡地址）。
// 不是本机时，资源管理器窗口会开在**服务器**上，用户在自己电脑上看不到 —— 前端据此给出提示。
function isLocalRequest(req) {
  const addr = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
  if (!addr) return true;
  if (addr === '::1' || addr === '127.0.0.1' || addr.startsWith('127.')) return true;
  try {
    const nets = os.networkInterfaces();
    return Object.keys(nets).some(function (name) {
      return (nets[name] || []).some(function (n) { return n && n.address === addr; });
    });
  } catch (e) {
    return false;
  }
}

// 导出目录的额外限制（默认目录除外）：
//   1) 不能是系统目录（Windows / macOS / Linux 常见系统路径）
//   2) 不能是驱动器根目录（C:\ 、/ 等）
//   3) 必须是空目录（避免把文件推进已有内容的目录），默认导出根除外
function exportSystemDirs() {
  const out = [];
  const push = function (p) { if (p && typeof p === 'string') out.push(path.resolve(p)); };
  if (process.platform === 'win32') {
    push(process.env.SystemRoot || process.env.windir);
    push(process.env.ProgramFiles);
    push(process.env['ProgramFiles(x86)']);
    push(process.env.ProgramData);
    push(process.env.ProgramW6432);
  } else {
    ['/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/boot', '/dev', '/proc', '/sys', '/var', '/opt',
      '/System', '/Library', '/Applications', '/bin'].forEach(function (p) { out.push(p); });
  }
  // 去重 + 规范化（Windows 比较时忽略大小写）
  const seen = {};
  return out.filter(function (p) {
    const k = process.platform === 'win32' ? p.toLowerCase() : p;
    if (seen[k]) return false;
    seen[k] = true;
    return p !== path.parse(p).root; // 根本身已由「驱动器根」那条拦掉
  });
}
// 返回 { ok:true } 或 { ok:false, code, error, root? }
function checkExportDirPolicy(abs, isDefault) {
  if (!abs) return { ok: false, code: 'invalid', error: '目录无效' };
  const norm = path.resolve(abs);
  const samePath = function (a, b) {
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  };
  const root = path.parse(norm).root;
  // 0) 路径片段里的非法字符（盘符自己的 ':' 不算，所以从 root 之后开始看）
  if (/[<>:"|?*\u0000-\u001F]/.test(norm.slice(root.length))) {
    return { ok: false, code: 'invalid', error: '路径包含非法字符：' + norm };
  }
  // 1) 盘符 / 卷必须存在（Windows 上手输一个不存在的盘，最后 mkdir 会报 ENOENT）
  if (root && !fs.existsSync(root)) {
    return { ok: false, code: 'noDrive', error: '盘符不存在：' + root, root: root };
  }
  // 2) 驱动器根目录
  if (samePath(norm, root)) {
    return { ok: false, code: 'root', error: '不能导出到驱动器根目录：' + norm };
  }
  // 3) 系统目录
  const sys = exportSystemDirs();
  for (let i = 0; i < sys.length; i++) {
    const r = sys[i];
    const inside = process.platform === 'win32'
      ? norm.toLowerCase() === r.toLowerCase() || norm.toLowerCase().indexOf(r.toLowerCase() + path.sep) === 0
      : norm === r || norm.indexOf(r + path.sep) === 0;
    if (inside) return { ok: false, code: 'system', error: '不能导出到系统目录：' + r };
  }
  // 4) 最近的已存在祖先必须是「可写的目录」（否则等到点导出才 500）
  let probe = norm;
  for (let guard = 0; guard < 64; guard++) {
    if (fs.existsSync(probe)) break;
    const up = path.dirname(probe);
    if (up === probe) break;
    probe = up;
  }
  if (fs.existsSync(probe)) {
    let st0 = null;
    try { st0 = fs.statSync(probe); } catch (e) { return { ok: false, code: 'forbidden', error: '无法访问该目录：' + probe }; }
    if (!st0.isDirectory()) return { ok: false, code: 'invalid', error: '路径里的这一段不是目录：' + probe };
    try { fs.accessSync(probe, fs.constants.W_OK); } catch (e) { return { ok: false, code: 'forbidden', error: '没有写入权限：' + probe }; }
  }
  // 5) 必须是空目录（默认导出根除外）
  if (!isDefault) {
    let entries = null;
    try { entries = fs.readdirSync(norm); } catch (e) {
      if (e && e.code !== 'ENOENT') return { ok: false, code: 'forbidden', error: '无法访问该目录：' + norm };
    }
    if (entries && entries.length) return { ok: false, code: 'notEmpty', error: '目标目录必须是空目录：' + norm };
  }
  return { ok: true };
}

// 数据导出的落盘目录：默认 <数据根>/exports，可用 config.dataExport.output.dir 覆盖。
// 安全：默认只允许相对子目录（禁止 .. 越界与绝对路径）；绝对路径必须显式开启
// dataExport.output.allowAbsolutePath（本地工具，但也不能让一个 POST 随便写任意位置）。
// 近期真正写过的目录记在 RECENT_EXPORT_DIRS，供 /api/reveal 白名单使用。
const RECENT_EXPORT_DIRS = new Set();
function resolveExportDir(sub) {
  const conf = (CFG.dataExport && CFG.dataExport.output) || {};
  const allowAbs = conf.allowAbsolutePath === true;
  const configured = String(conf.dir || '').trim();
  const base = configured
    ? (path.isAbsolute(configured)
      ? (allowAbs ? path.resolve(configured) : path.resolve(CFG.tenant.dataRoot, configured.replace(/^[A-Za-z]:[\\/]+/, '').replace(/^[\\/]+/, '')))
      : path.resolve(CFG.tenant.dataRoot, configured))
    : path.resolve(CFG.tenant.dataRoot, 'exports');
  const want = String(sub == null ? '' : sub).trim();
  if (!want) return base;
  if (path.isAbsolute(want)) {
    if (!allowAbs) return null;
    return path.resolve(want);
  }
  const abs = path.resolve(base, want);
  if (abs !== base && !abs.startsWith(base + path.sep)) return null;
  return abs;
}

// 导出文件名校验：拒绝路径片段（/ \ ..）与 Windows 非法字符，其余（含中文）原样保留。
// 文件名会拼进路径，所以这里必须"拒绝"而不是"替换"——替换会把 ../../x 变成一个看似合法的名字。
function safeBaseName(name) {
  const s = String(name == null ? '' : name).trim();
  if (!s) return null;
  if (/[\\/]/.test(s) || s.indexOf('..') !== -1) return null;
  if (/[<>:"|?*\u0000-\u001F]/.test(s)) return null;
  if (s.length > 120) return null;
  if (s === '.' || s === '..') return null;
  return s;
}

function isStringMatrix(rows, width) {
  if (!Array.isArray(rows)) return false;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!Array.isArray(r)) return false;
    if (width > 0 && r.length > width) return false;
  }
  return true;
}

// 数据导出：接收前端已经算好的行（列标签 + 行数据），只负责写盘。
function handleExportPost(req, res) {
  const maxRequest = exportBodyLimit();
  let body = '';
  let len = 0;
  let tooBig = false;
  // 只累加本块字节数（别对整串反复 Buffer.byteLength，那是 O(n²)，大导出会慢到秒级）
  req.on('data', function (c) {
    if (tooBig) return;
    len += Buffer.isBuffer(c) ? c.length : Buffer.byteLength(String(c), 'utf8');
    if (len > maxRequest) { tooBig = true; body = ''; return; }
    body += String(c);
  });
  req.on('end', function () {
    if (tooBig) { json(res, 413, { ok: false, error: '导出数据过大（上限 ' + maxRequest + ' 字节）' }); return; }
    let data;
    try { data = JSON.parse(body || '{}'); } catch (e) { json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return; }
    const format = data.format === 'csv' ? 'csv' : (data.format === 'xlsx' ? 'xlsx' : null);
    if (!format) { json(res, 400, { ok: false, error: 'format 必须是 csv 或 xlsx' }); return; }
    const baseName = safeBaseName(data.baseName);
    if (!baseName) { json(res, 400, { ok: false, error: 'baseName 非法' }); return; }
    const items = data.items || {};
    if (!Array.isArray(items.header) || !isStringMatrix(items.rows, items.header.length)) {
      json(res, 400, { ok: false, error: 'items.header / items.rows 格式不正确' }); return;
    }
    const fields = Array.isArray(data.fields) ? data.fields : [];
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (!f || typeof f.sheet !== 'string' || !Array.isArray(f.header) || !isStringMatrix(f.rows, f.header.length)) {
        json(res, 400, { ok: false, error: 'fields[' + i + '] 格式不正确' }); return;
      }
    }
    const dir = resolveExportDir(data.dir);
    if (!dir) { json(res, 403, { ok: false, error: '不允许写入该目录' }); return; }
    // 额外限制：驱动器根 / 系统目录 / 非空目录（默认导出根除外）
    const defaultDir = resolveExportDir('');
    const isDefaultDir = !!defaultDir && (process.platform === 'win32'
      ? defaultDir.toLowerCase() === dir.toLowerCase() : defaultDir === dir);
    const policy = checkExportDirPolicy(dir, isDefaultDir);
    if (!policy.ok) { json(res, 400, { ok: false, error: policy.error, code: policy.code }); return; }
    try {
      fs.mkdirSync(dir, { recursive: true });
      // 记住真正写过的目录（供 /api/reveal 白名单使用）
      RECENT_EXPORT_DIRS.add(dir);
      if (RECENT_EXPORT_DIRS.size > 20) RECENT_EXPORT_DIRS.delete(RECENT_EXPORT_DIRS.values().next().value);
      const out = writeExportFiles({
        format: format, dir: dir, baseName: baseName,
        itemsSheetName: typeof data.itemsSheetName === 'string' ? data.itemsSheetName : 'Items',
        header: items.header.map(String),
        rows: items.rows,
        fields: fields.map(function (f) { return { sheet: f.sheet, header: f.header.map(String), rows: f.rows }; }),
      });
      json(res, 200, { ok: true, dir: out.dir.split(path.sep).join('/'), baseDir: dir.split(path.sep).join('/'), files: out.files });
    } catch (e) {
      console.warn('[report-viewer] Export failed: ' + (e && e.message ? e.message : e));
      json(res, 500, { ok: false, error: (e && e.message) ? e.message : String(e) });
    }
  });
}

/* ---------- 验证任务接口（/api/task/*） ----------
 * 浏览器只提交「向导里选了哪些项 + 文本」，命令行一律由服务端按 task-config.json 拼，
 * 前端无法构造任意参数（这是这个模块的安全前提）。 */
function taskSelectionFrom(data) {
  const d = data && typeof data === 'object' ? data : {};
  const meta = d.meta && typeof d.meta === 'object' ? d.meta : {};
  const reached = Number(d.reached);
  return {
    typeId: d.typeId,
    date: d.date,
    env: d.env,
    projects: Array.isArray(d.projects) ? d.projects.join(',') : d.projects,
    // 验证项目的选项卡（命中额外选项卡就用它的参数名）与「选择文件」单独绑定的路径
    projectsFlag: typeof d.projectsFlag === 'string' ? d.projectsFlag : '',
    projectsFile: typeof d.projectsFile === 'string' ? d.projectsFile : '',
    // 额外参数的取值：对象（id → true / 值数组 / 路径）或旧的 id 数组都原样透传，
    // 具体怎么拼由 task-runner 按 task-config.json 里每项的 type 决定。
    options: Array.isArray(d.options) || (d.options && typeof d.options === 'object') ? d.options : {},
    meta: { name: meta.name, desc: meta.desc, tags: meta.tags },
    acknowledged: d.acknowledged === true,
    // 向导「最大已到达步序」：只给预览用（没走到的步骤不拼进预览命令）；
    // 执行时忽略它（严格校验不会因为前端少报而放松）。缺失 = 视为都已走到。
    reached: Number.isFinite(reached) ? Math.max(0, Math.trunc(reached)) : undefined,
  };
}

function taskNeedsAck(sel) {
  const type = TASK_CFG.taskTypes.find(function (t) { return t.id === String((sel && sel.typeId) || '').trim(); });
  if (!type || type.steps.indexOf('warnings') === -1) return false;
  // 类型专属提醒 / 错误 + 全局里命中该类型的，任一存在就需要勾选确认
  if ((type.errors || []).length || (type.warnings || []).length) return true;
  if (TASK_CFG.errors.some(function (w) { return !w.when.length || w.when.indexOf(type.id) !== -1; })) return true;
  return TASK_CFG.warnings.some(function (w) { return !w.when.length || w.when.indexOf(type.id) !== -1; });
}

// preview 与 run 共用一套读取 / 校验：保证「看到的命令」就是「真正执行的命令」。
function handleTaskPost(req, res, isRun) {
  let body = '';
  let len = 0;
  let tooBig = false;
  req.on('data', function (c) {
    if (tooBig) return;
    len += Buffer.isBuffer(c) ? c.length : Buffer.byteLength(String(c), 'utf8');
    if (len > MAX_API_BODY) { tooBig = true; body = ''; return; }
    body += String(c);
  });
  req.on('end', function () {
    if (tooBig) { json(res, 413, { ok: false, error: '请求体过大（上限 ' + MAX_API_BODY + ' 字节）' }); return; }
    let data;
    try { data = JSON.parse(body || '{}'); } catch (e) { json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return; }
    const sel = taskSelectionFrom(data);
    if (!isRun) {
      // 预览：**不完整也返回**已填部分的命令行（前端从第 2 步起常驻展示），
      // 另外再跑一次严格校验，用 complete 告诉前端「现在能不能执行」。
      let plan;
      try {
        plan = buildTaskArgv(TASK_CFG, sel, { partial: true });
      } catch (e) {
        json(res, 400, { ok: false, error: (e && e.message) || String(e), code: (e && e.code) || 'invalid' });
        return;
      }
      let complete = true;
      try { buildTaskArgv(TASK_CFG, sel); } catch (e) { complete = false; }
      // 还没走到的步骤不在预览里 —— 命令仍是「待补全」状态（否则第 2 步会显示成“完整命令”，
      // 下载报告就是典型：环境有默认值，严格校验直接通过）。
      if (plan.problems.length) complete = false;
      json(res, 200, {
        ok: true,
        argv: plan.argv,
        // 展示串：配了 cli.alias 时以别名开头（执行仍用上面的 argv）
        display: quoteArgv(plan.displayArgv),
        alias: plan.alias || '',
        complete: complete,
        problems: plan.problems,
        projectCount: plan.projectCount,
        duplicateProjects: plan.duplicateProjects,
        warnings: plan.warnings,
        errors: plan.errors,
      });
      return;
    }
    // 执行：严格校验（缺参数 / 非法值 / 未确认提醒一律拒绝）
    let plan;
    try {
      plan = buildTaskArgv(TASK_CFG, sel);
    } catch (e) {
      json(res, 400, { ok: false, error: (e && e.message) || String(e), code: (e && e.code) || 'invalid' });
      return;
    }
    if (taskNeedsAck(sel) && sel.acknowledged !== true) {
      json(res, 400, { ok: false, error: '请先确认执行前的提醒事项', code: 'ack' });
      return;
    }
    let task;
    try {
      task = TASK_RUNNER.start(sel);
    } catch (e) {
      json(res, (e && e.code) === 'busy' ? 409 : 400, { ok: false, error: (e && e.message) || String(e), code: (e && e.code) || 'invalid' });
      return;
    }
    console.log('[report-viewer] Validation task started: ' + task.id + ' -> ' + task.display);
    json(res, 200, { ok: true, id: task.id, display: task.display, argv: task.argv, alias: plan.alias || '', warnings: plan.warnings });
  });
}

// SSE：首帧发完整快照（含已产出的输出），随后按 chunk 推送原始文本（ANSI 原样保留）。
function handleTaskStream(req, res, id) {
  const task = TASK_RUNNER.get(id);
  if (!task) { json(res, 404, { ok: false, error: '任务不存在或已过期' }); return; }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Access-Control-Allow-Origin': '*',
  });
  res.write('retry: 1000\n\n');
  const send = function (ev) {
    try { res.write('data: ' + JSON.stringify(ev) + '\n\n'); } catch (e) {}
  };
  send({ type: 'snapshot', task: TASK_RUNNER.publicTask(task) });
  if (task.status !== 'running') { try { res.end(); } catch (e) {} return; }
  let off = null;
  off = TASK_RUNNER.onEvent(function (ev) {
    if (!ev || ev.id !== task.id) return;
    send(ev);
    if (ev.type === 'exit') {
      if (off) off();
      try { res.end(); } catch (e) {}
    }
  });
  req.on('close', function () { if (off) off(); try { res.end(); } catch (e) {} });
}

function handleTaskCancel(req, res) {
  let body = '';
  req.on('data', function (c) { if (body.length < MAX_API_BODY) body += String(c); });
  req.on('end', function () {
    let data = {};
    try { data = JSON.parse(body || '{}'); } catch (e) {}
    const ok = TASK_RUNNER.cancel(data && data.id);
    if (!ok) { json(res, 409, { ok: false, error: '没有可取消的任务（可能已结束）' }); return; }
    json(res, 200, { ok: true });
  });
}

// 下载终端输出（原始文本，含 ANSI；前端下载前会自行去色）
function handleTaskLog(res, id) {
  const task = TASK_RUNNER.get(id);
  if (!task) { json(res, 404, { ok: false, error: '任务不存在或已过期' }); return; }
  const text = task.output || '';
  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Disposition': 'attachment; filename="' + task.id + '.log"',
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function handleStatus(res) {
  json(res, 200, {
    ok: true,
    running: STATE.running,
    version: requireVersion(),
    config: {
      host: CFG.server.host,
      port: CFG.server.port,
      webRoot: CFG.server.webRoot,
      basedir: CFG.scan.basedir,
      out: CFG.scan.out,
      ignore: CFG.scan.ignore,
      env: CFG.scan.env || null,
      compatibleApiVersions: CFG.compatibleApiVersions,
    },
    tenant: {
      enabled: CFG.tenant.enabled,
      id: CFG.tenant.id,
      dataRoot: CFG.tenant.dataRoot,
      activeFile: CFG.tenant.activeFile,
      activityLog: CFG.tenant.activityLog,
    },
    last: STATE.last,
  });
}

function requireVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(DIR, 'package.json'), 'utf8'));
    return pkg.version || null;
  } catch (e) {
    return null;
  }
}

// 数据根数据服务（/tenant/... 或 /data-root/...）：
//   /tenant、/data-root            -> 数据根的 batches-index.json
//   /tenant/<rel>、/data-root/<rel> -> 数据根下的文件
// 注意：不能用 /data/ —— 多文件模式的 item 文件就在 web 根的 data/items/ 下，会与静态目录冲突。
// 只有「全局忽略配置」允许回退到共享 web 根（数据根下没有时沿用共享默认配置）；
// 批次索引与批次数据**绝不回退** —— 否则 --data-root 的实例会静默读到 web 根（public/batches）的批次数据。
function serveDataRootData(req, res, url) {
  let rel = decodeURIComponent(url.replace(/^\/(tenant|data-root)\/?/, '')).replace(/^\/+/, '');
  if (!rel) {
    serveFile(req, res, CFG.scan.outAbs);
    return;
  }
  const dataRoot = CFG.tenant.dataRoot;
  const candidate = path.resolve(dataRoot, rel);
  if (candidate === dataRoot || candidate.startsWith(dataRoot + path.sep)) {
    try {
      if (fs.statSync(candidate).isFile()) { serveFile(req, res, candidate); return; }
    } catch (e) {}
  }
  const ignoreRel = String(defaultIgnoreUrl()).replace(/^\/+/, '').replace(/^(tenant|data-root)\//, '');
  if (rel === ignoreRel) {
    const shared = path.resolve(CFG.server.webRootAbs, rel);
    if (shared === CFG.server.webRootAbs || shared.startsWith(CFG.server.webRootAbs + path.sep)) {
      try {
        if (fs.statSync(shared).isFile()) { serveFile(req, res, shared); return; }
      } catch (e) {}
    }
  }
  json(res, 404, { ok: false, error: 'Not Found' });
}

const server = http.createServer(function (req, res) {
  const url = (req.url || '/').split('?')[0];

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  // 写操作防护（同源 + 体积上限）：/scan 与全部 /api/* POST 统一拦截。
  // 导出单独用配置里的 maxRequestBytes（行数据量级大）。
  if (req.method === 'POST' && (url === '/scan' || url.startsWith('/api/'))) {
    if (!guardMutation(req, res, url === '/api/export' ? exportBodyLimit() : 0)) return;
  }

  if (url === '/scan') {
    handleScan(res).catch(function (e) {
      STATE.running = false;
      json(res, 500, { ok: false, error: '扫描异常：' + (e && e.message ? e.message : e) });
    });
    return;
  }

  if (url === '/api/batch') {
    if (req.method === 'POST') handleBatchAction(req, res);
    else handleBatchGet(res, new URL(req.url || '/', 'http://localhost').searchParams);
    return;
  }

  if (url === '/api/reveal') {
    handleReveal(req, res);
    return;
  }

  // ---------- 验证任务（独立模块）：配置 / 命令预览 / 执行 / 流式输出 / 取消 / 下载 ----------
  if (url === '/api/task/config') {
    json(res, 200, Object.assign({ ok: true }, sanitizeTaskConfig(TASK_CFG)));
    return;
  }
  if (url === '/api/task/preview' || url === '/api/task/run') {
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: '仅支持 POST' }); return; }
    handleTaskPost(req, res, url === '/api/task/run');
    return;
  }
  if (url === '/api/task/stream') {
    const id = new URL(req.url || '/', 'http://localhost').searchParams.get('id') || '';
    handleTaskStream(req, res, id);
    return;
  }
  if (url === '/api/task/cancel') {
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: '仅支持 POST' }); return; }
    handleTaskCancel(req, res);
    return;
  }
  if (url === '/api/task/log') {
    const id = new URL(req.url || '/', 'http://localhost').searchParams.get('id') || '';
    handleTaskLog(res, id);
    return;
  }

  if (url === '/api/export') {
    if (req.method === 'POST') handleExportPost(req, res);
    else json(res, 405, { ok: false, error: '仅支持 POST' });
    return;
  }

  // 只读：告诉前端导出根的**绝对路径**（预览里的「输出目录」要显示绝对路径）。
  // 传 dir=<子目录> 时顺便返回该子目录解析后的绝对路径（不合规返回 null）。
  if (url === '/api/export/dir') {
    const params = new URL(req.url || '/', 'http://localhost').searchParams;
    const root = resolveExportDir('');
    const sub = params.get('dir') || '';
    const abs = sub ? resolveExportDir(sub) : root;
    // 顺便给出策略校验结果，前端可以在预览里实时提示
    const policy = abs ? checkExportDirPolicy(abs, !!root && (process.platform === 'win32' ? root.toLowerCase() === abs.toLowerCase() : root === abs)) : { ok: false, code: 'forbidden', error: '不允许写入该目录' };
    json(res, 200, {
      ok: true,
      root: root ? root.split(path.sep).join('/') : '',
      dir: abs ? abs.split(path.sep).join('/') : null,
      valid: policy.ok,
      reason: policy.ok ? '' : policy.code,
      reasonText: policy.ok ? '' : policy.error,
      reasonRoot: policy.ok ? '' : (policy.root || ''),
      allowAbsolutePath: !!((CFG.dataExport && CFG.dataExport.output || {}).allowAbsolutePath === true),
    });
    return;
  }

  if (url === '/api/favorites') {
    if (req.method === 'POST') handleFavoritesPost(req, res);
    else handleFavoritesGet(res);
    return;
  }

  if (url === '/api/ignore') {
    if (req.method === 'POST') handleIgnorePost(req, res);
    else json(res, 405, { ok: false, error: '仅支持 POST（忽略配置由静态文件读取）' });
    return;
  }

  if (url === '/scan/progress') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });
    res.write('retry: 1000\n\n');
    SSE_CLIENTS.add(res);
    res.write('data: ' + JSON.stringify(STATE.progress) + '\n\n');
    req.on('close', function () { SSE_CLIENTS.delete(res); });
    return;
  }

  if (url === '/status' || url === '/health') {
    handleStatus(res);
    return;
  }

  if (url === '/config.json') {
    // 数据根独立时（--data-root / 租户模式）：把批次索引与忽略配置指向数据根路由，
    // 否则浏览器会去 web 根读 batches-index.json（共享样例），从而显示「别的实例」的批次。
    // 底稿优先用启动时读好的配置；读失败时回退到服务端当前生效配置（而不是空对象）。
    let servedCfg;
    try {
      servedCfg = PUBLIC_CONFIG ? JSON.parse(JSON.stringify(PUBLIC_CONFIG)) : publicConfigFromCFG();
    } catch (e) {
      servedCfg = publicConfigFromCFG();
    }
    servedCfg.urls = servedCfg.urls || {};
    // 把服务端解析后的「打开目录」开关下发给浏览器（未显式配置时也会带上有效值）。
    servedCfg.features = servedCfg.features || {};
    if (typeof servedCfg.features.revealPath !== 'boolean') servedCfg.features.revealPath = REVEAL_ENABLED;
    if (CFG.tenant.enabled || CFG.dataRootIsolated) {
      const dataBase = CFG.tenant.enabled ? '/tenant/' : '/data-root/';
      servedCfg.urls.batches = dataBase;
      // 忽略配置同样按数据根隔离（数据根无该文件时回退到共享默认文件）。
      servedCfg.urls.ignore = dataBase + String(defaultIgnoreUrl()).replace(/^\/+/, '');
    }
    // 本地缓存作用域：下发租户标识（仅 enabled / id，**不含** dataRoot 等服务器路径）。
    // 前端据此把 localStorage 与 IndexedDB 缓存按租户分区，各租户互不影响（清除缓存也只清当前租户）。
    servedCfg.tenant = { enabled: !!CFG.tenant.enabled, id: CFG.tenant.enabled ? CFG.tenant.id : null };
    json(res, 200, servedCfg);
    return;
  }

  if (url === '/tenant' || url.startsWith('/tenant/') || url === '/data-root' || url.startsWith('/data-root/')) {
    serveDataRootData(req, res, url);
    return;
  }

  const abs = serveStatic(url);
  if (abs) {
    serveFile(req, res, abs);
    return;
  }

  json(res, 404, { ok: false, error: 'Not Found' });
});

// 启动时校验主数据文件（坏数据提前告警，不阻塞启动）。
['report-validation-data.json'].forEach(function (f) {
  const abs = path.join(CFG.server.webRootAbs, f);
  if (fs.existsSync(abs)) {
    const r = validateFile(abs, { compatibleApiVersions: CFG.compatibleApiVersions });
    if (!r.ok) {
      console.warn('[report-viewer] Data validation failed: ' + f);
      r.errors.forEach(function (e) { console.warn('   - ' + e); });
    }
  }
});

// 首次启动初始化：数据根独立时（租户模式 / --data-root）创建「空的批次目录 + 空索引 + 空忽略配置」，
// 不复制共享样例数据（仅在未显式覆盖扫描目录时执行）。
function initDataRoot() {
  if (!CFG.tenant.enabled && !CFG.dataRootIsolated) return; // 共享 web 根：直接使用其下的批次数据。
  if (process.env.REPORT_VIEWER_BASEDIR || process.env.REPORT_VIEWER_OUT) return;
  try {
    fs.mkdirSync(CFG.scan.basedirAbs, { recursive: true });
    if (!fs.existsSync(CFG.scan.outAbs)) {
      const emptyIndex = {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        basedir: CFG.scan.basedirAbs.split(path.sep).join('/'),
        count: 0,
        batches: [],
      };
      writeJsonAtomic(CFG.scan.outAbs, emptyIndex);
    }
    const ignorePath = path.join(CFG.tenant.dataRoot, 'ignore-config-by-platform.json');
    if (!fs.existsSync(ignorePath)) {
      writeJsonAtomic(ignorePath, {});
    }
    console.log('[report-viewer] Initialized empty data root: ' + CFG.tenant.dataRoot);
  } catch (e) {
    console.warn('[report-viewer] Init data root failed: ' + (e && e.message ? e.message : e));
  }
}

// 租户 active 追踪：心跳文件实时记录当前活跃租户（供审查），活动日志追加启动/停止记录。
// 默认关闭，可通过 config `audit: true`、环境变量 REPORT_VIEWER_AUDIT=1 或 --audit 开启。
const TRACKING_ENABLED = !!CFG.audit;
function writeActiveTenant(actualPort) {
  if (!TRACKING_ENABLED) return;
  try {
    fs.mkdirSync(path.dirname(CFG.tenant.activeFile), { recursive: true });
    writeJsonAtomic(CFG.tenant.activeFile, {
      tenantId: CFG.tenant.id,
      pid: process.pid,
      host: CFG.server.host,
      port: actualPort,
      startedAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    });
  } catch (e) {}
}
function refreshActiveTenant(actualPort) {
  if (!TRACKING_ENABLED) return;
  try {
    const cur = JSON.parse(fs.readFileSync(CFG.tenant.activeFile, 'utf8') || '{}');
    cur.lastSeenAt = new Date().toISOString();
    cur.port = actualPort;
    writeJsonAtomic(CFG.tenant.activeFile, cur);
  } catch (e) {}
}
function clearActiveTenant() {
  if (!TRACKING_ENABLED) return;
  try { fs.unlinkSync(CFG.tenant.activeFile); } catch (e) {}
}
function appendActivity(event) {
  if (!TRACKING_ENABLED) return;
  try {
    fs.mkdirSync(path.dirname(CFG.tenant.activityLog), { recursive: true });
    fs.appendFileSync(CFG.tenant.activityLog, '[' + new Date().toISOString() + '] tenant=' + CFG.tenant.id + ' ' + event + '\n', 'utf8');
  } catch (e) {}
}

let SHUTDOWN_DONE = false;
function shutdown() {
  if (SHUTDOWN_DONE) return;
  SHUTDOWN_DONE = true;
  clearActiveTenant();
  appendActivity('stopped pid=' + process.pid);
  process.exit(0);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
process.on('exit', function (code) {
  // 进程退出（含异常退出）时同步清理 active 文件；若尚未走 shutdown 则补记一条退出日志。
  try { fs.unlinkSync(CFG.tenant.activeFile); } catch (e) {}
  if (!SHUTDOWN_DONE) {
    try { appendActivity('exited pid=' + process.pid + ' code=' + code); } catch (e) {}
  }
});

// 启动前先通过 /status API 探测目标地址是否已存在服务；若已启动则不重复监听。
function checkAlreadyRunning(host, port, timeoutMs) {
  return new Promise(function (resolve) {
    const req = http.request({
      host: host,
      port: port,
      path: '/status',
      method: 'GET',
      timeout: timeoutMs,
    }, function (res) {
      let data = '';
      res.on('data', function (c) { data += c; });
      res.on('end', function () {
        try {
          const obj = JSON.parse(data);
          resolve(res.statusCode === 200 && obj && obj.ok === true);
        } catch (e) {
          resolve(false);
        }
      });
    });
    req.on('timeout', function () { req.destroy(); resolve(false); });
    req.on('error', function () { resolve(false); });
    req.end();
  });
}

function startServer() {
  server.on('error', function (err) {
    if (err && err.code === 'EADDRINUSE') {
      console.log('[report-viewer] Port already in use: http://' + CFG.server.host + ':' + CFG.server.port);
      process.exit(0);
    }
    console.error('[report-viewer] Failed to start: ' + (err && err.message ? err.message : err));
    process.exit(1);
  });
  // port=0 表示随机端口：由操作系统分配空闲端口，启动后从 server.address() 读取实际端口。
  server.listen(CFG.server.port, CFG.server.host, function () {
    const actualPort = server.address().port;
    writeActiveTenant(actualPort);
    appendActivity('started pid=' + process.pid + ' url=http://' + CFG.server.host + ':' + actualPort);
    // 心跳：每 10 秒刷新 lastSeenAt，实时反映该租户仍处于活跃状态。
    setInterval(function () { refreshActiveTenant(server.address().port); }, 10000).unref();
    console.log('[report-viewer] Started: http://' + CFG.server.host + ':' + actualPort);
    console.log('[report-viewer] Tenant: ' + (CFG.tenant.enabled ? CFG.tenant.id : '(none)'));
    console.log('[report-viewer] Data root: ' + CFG.tenant.dataRoot + (CFG.dataRootIsolated ? ' (isolated -> /' + (CFG.tenant.enabled ? 'tenant' : 'data-root') + '/)' : ' (shared with web root)'));
    console.log('[report-viewer] Config: ' + ACTIVE_CONFIG_FILE);
    // 验证任务的配置文件与 config.json 同源（prod → task-config-prod.json，其余共享 task-config.json）
    console.log('[report-viewer] Task config: ' + TASK_CONFIG_FILE);
    console.log('[report-viewer] Web root: ' + CFG.server.webRootAbs);
    console.log('[report-viewer] Batches dir: ' + CFG.scan.basedirAbs);
    console.log('[report-viewer] Index output: ' + CFG.scan.outAbs);
    console.log('[report-viewer] Endpoints: POST /scan · GET /status · GET /config.json');
  });
}

const HOST = CFG.server.host;
const PORT = CFG.server.port;
initDataRoot();
// 启动即对账：修掉上次会话/迁移/换数据根留下的「星标在、收藏夹里没有」脏数据。
reconcileFavoritesFile('startup');
if (PORT === 0) {
  // 随机端口：无法预知端口，直接启动（端口冲突概率极低，由 EADDRINUSE 兜底）。
  startServer();
} else {
  checkAlreadyRunning(HOST, PORT, 1000).then(function (already) {
    if (already) {
      console.log('[report-viewer] Already running: http://' + HOST + ':' + PORT);
      return;
    }
    startServer();
  });
}
