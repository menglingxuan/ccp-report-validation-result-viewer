// 统一配置加载器：config.json + 环境变量覆盖 + 默认值合并。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeCompatibleApiVersions } from '../public/core.js';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const SRC_ROOT = path.dirname(LIB_DIR);
const CONFIG_FILE = path.join(SRC_ROOT, 'config.json');

// 解析当前生效的配置文件：
//   环境变量 REPORT_VIEWER_CONFIG=dev|test|prod  -> config-<name>.json
//   未指定或文件不存在时回退到 config.json
export function resolveConfigFile() {
  const name = String(process.env.REPORT_VIEWER_CONFIG || '').trim();
  if (name) {
    const candidate = path.join(SRC_ROOT, 'config-' + name + '.json');
    if (fs.existsSync(candidate)) return candidate;
  }
  return CONFIG_FILE;
}

/**
 * 从当前生效的配置文件反推 profile 名：`config-uat.json` → `uat`，`config.json` → ''（无 profile）。
 * 用它来找「同名的 task 配置」（`config-uat.json` ↔ `task-config-uat.json`）。
 */
export function profileOfConfigFile(file) {
  const base = path.basename(String(file || ''));
  const m = /^config-(.+)\.json$/i.exec(base);
  return m ? m[1].trim().toLowerCase() : '';
}

/**
 * 解析验证任务的配置文件（task-config*.json）。优先级从高到低：
 *   ① `explicit`（启动参数 `--task-config=xxx` 或环境变量 `REPORT_VIEWER_TASK_CONFIG`）：
 *        - 值像**路径**（含 `/` `\` 或以 `.json` 结尾）→ 直接用它；
 *        - 否则当**配置名** → `task-config-<名字>.json`（`--task-config=prod`、`=uat` 都行）；
 *        显式指定但文件不存在时**不做回退**（照这个路径返回，交给加载器提示并禁用向导），
 *        避免以为切到了 uat 却在跑 dev 的演示命令。
 *   ② `task-config-<profile>.json`：profile 默认取**当前生效的 config-<名字>.json**
 *      （`config-uat.json` → `task-config-uat.json`），也可由调用方直接传入；
 *   ③ `task-config-<runType>.json`（runType 来自当前生效的 `config-*.json`）
 *   ④ `task-config.json`（dev / test 等没有同名 task 配置时共用的默认）
 *
 * @param {{srcRoot?:string, explicit?:string, profile?:string, runType?:string, exists?:Function}} opts
 *   `exists` 可注入（单测用），默认走 fs.existsSync。
 */
export function resolveTaskConfigFile(opts) {
  const o = opts || {};
  const root = o.srcRoot || SRC_ROOT;
  const exists = o.exists || function (p) { try { return fs.existsSync(p); } catch (e) { return false; } };
  const explicit = String(o.explicit == null ? '' : o.explicit).trim();
  if (explicit) {
    if (/[\\/]/.test(explicit) || /\.json$/i.test(explicit)) return path.resolve(root, explicit);
    return path.join(root, 'task-config-' + explicit + '.json');
  }
  const profile = String(o.profile || '').trim().toLowerCase();
  const runType = String(o.runType || '').trim().toLowerCase();
  const names = [];
  if (profile) names.push('task-config-' + profile + '.json');
  if (runType && runType !== profile) names.push('task-config-' + runType + '.json');
  for (let i = 0; i < names.length; i += 1) {
    const candidate = path.join(root, names[i]);
    if (exists(candidate)) return candidate;
  }
  return path.join(root, 'task-config.json');
}

const DEFAULTS = {
  server: { host: '127.0.0.1', port: 8123, webRoot: 'public' },
  // 可加载的 API（数据契约）版本白名单：配置项优先，缺省值见 public/core.js。
  compatibleApiVersions: [4],
  // scan.basedir / scan.out 相对「租户数据根」解析（见 loadConfig），不再是相对 src/。
  scan: { basedir: 'batches', out: 'batches-index.json', ignore: [], env: null },
  runType: 'dev',
  // audit：是否启用租户 active 追踪与审查日志（默认关闭）。
  audit: false,
  // tenants[<id>] = { port?: number, dataRoot?: string }：每个租户可配置独立固定端口与数据根。
  tenants: {},
  urls: {
    data: 'report-validation-data.json',
    ignore: 'ignore-config-by-platform.json',
    batches: 'batches-index.json',
    scan: '/scan',
  },
};

function isPlain(o) {
  return o && typeof o === 'object' && !Array.isArray(o);
}

function mergeDeep(base, over) {
  const out = {};
  for (const k of Object.keys(base)) {
    out[k] = isPlain(base[k]) && isPlain(over && over[k]) ? mergeDeep(base[k], over[k]) : (over && over[k] !== undefined ? over[k] : base[k]);
  }
  if (over) for (const k of Object.keys(over)) if (!(k in base)) out[k] = over[k];
  return out;
}

// 租户模式解析（纯函数，便于测试）：返回 { enabled, id }。
//   - 默认（enabled=false）：非租户模式，共享 web 根下的批次数据。
//   - CLI --no-tenant（cliTenant === false）：强制非租户模式（最高优先级）。
//   - CLI --tenant[=xxx]（cliTenant 为字符串）：开启租户模式；空串表示未带参数，id 取当前系统用户名。
//   - 未给 CLI 旗标时由环境变量 REPORT_VIEWER_TENANT（非空）开启。
export function resolveTenant(cliTenant, envTenant, osUsername) {
  if (cliTenant === false) return { enabled: false, id: null };
  if (cliTenant !== undefined && cliTenant !== null) {
    const id = String(cliTenant).trim();
    const fallback = String(osUsername || '').trim() || 'default';
    return { enabled: true, id: id || fallback };
  }
  const env = envTenant === undefined || envTenant === null ? '' : String(envTenant).trim();
  if (env) return { enabled: true, id: env };
  return { enabled: false, id: null };
}

// 端口解析（纯函数，便于测试）：CLI --port > 环境变量 > 租户固定端口 > config 端口 > 默认值。
// 允许 0（随机端口）。
export function resolveServerPort(cliPort, envPort, tenantPort, filePort, fallbackPort) {
  const candidates = [cliPort, envPort, tenantPort, filePort];
  for (const v of candidates) {
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (Number.isInteger(n) && n >= 0 && n <= 65535) return n;
  }
  const fb = Number(fallbackPort);
  return Number.isInteger(fb) && fb >= 0 && fb <= 65535 ? fb : 8123;
}

// 租户 id 用作目录/文件名时需清洗非法字符。
export function sanitizeTenant(id) {
  return String(id).replace(/[\\/:*?"<>|]/g, '_');
}

// audit 开关解析（纯函数，便于测试）：CLI --audit/--no-audit > 环境变量 > config audit > 默认值。
export function resolveAudit(cliAudit, envAudit, cfgAudit, fallback) {
  if (cliAudit !== undefined && cliAudit !== null) return !!cliAudit;
  if (envAudit !== undefined && envAudit !== null) return !!envAudit;
  if (cfgAudit !== undefined && cfgAudit !== null) return !!cfgAudit;
  return !!fallback;
}

/**
 * 容错读取 JSON 配置文件（返回解析后的对象；读不到或解析失败时抛错，由调用方决定降级策略）。
 *
 * 为什么要自己解码而不是 `fs.readFileSync(file, 'utf8')`：
 *   - Windows 下改配置很容易被写成 **UTF-8 带 BOM**（部分编辑器）或 **UTF-16LE/BE**（PowerShell 5.1 的
 *     `Out-File` / `Set-Content` 默认编码）；直接按 utf8 读会得到 BOM 字符或夹着 NUL 的乱码，
 *     `JSON.parse` 必然失败。
 *   - 这一点曾经导致过一个真实故障：`/config.json` 二次读原始文件失败后静默回退 `{}`，
 *     前端拿不到 runType / features，于是「生产环境所有 features 默认关闭」，批次 dock 整条消失。
 */
export function readConfigJson(file) {
  const buf = fs.readFileSync(file);
  let text;
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
    text = buf.toString('utf16le');                       // UTF-16LE（含 BOM）
  } else if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const swapped = Buffer.from(buf);
    swapped.swap16();
    text = swapped.toString('utf16le');                   // UTF-16BE（含 BOM）
  } else {
    text = buf.toString('utf8');
  }
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1); // 去掉 BOM
  const o = JSON.parse(text);
  return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
}

export function loadConfig(cli) {
  const configFile = resolveConfigFile();
  let fileCfg = {};
  let configFileError = null;
  try {
    // 兼容 UTF-8 BOM / UTF-16（见 readConfigJson 注释）。
    fileCfg = readConfigJson(configFile);
  } catch (e) {
    // 配置文件缺失或非法时使用默认值，但**把原因记下来**（server 启动时告警，不再静默）。
    if (e && e.code !== 'ENOENT') configFileError = String(e && e.message ? e.message : e);
  }

  const cfg = mergeDeep(DEFAULTS, fileCfg);
  // 可加载的 API 版本白名单：与前端 / 校验器共用同一个归一函数（去重升序 + 自动补上当前版本），
  // 保证「配置里写什么」与「扫描 / 启动校验 / 查看器实际放行什么」完全一致。
  cfg.compatibleApiVersions = normalizeCompatibleApiVersions(cfg.compatibleApiVersions);
  const env = process.env;

  // 租户模式：默认非租户（共享 web 根数据）；--tenant[=xxx] / REPORT_VIEWER_TENANT 开启，--no-tenant 强制关闭。
  const tenantRes = resolveTenant(cli && cli.tenant, env.REPORT_VIEWER_TENANT, safeOsUsername());
  const tenantEnabled = tenantRes.enabled;
  const tenantId = tenantRes.id;
  const tenantCfg = tenantEnabled ? ((cfg.tenants && cfg.tenants[tenantId]) || {}) : {};

  // 端口优先级：CLI --port > 环境变量 > 租户固定端口 > config.json server.port > 默认值。
  cfg.server.port = resolveServerPort(cli && cli.port, env.REPORT_VIEWER_PORT, tenantCfg.port, cfg.server.port, DEFAULTS.server.port);
  if (env.REPORT_VIEWER_HOST) cfg.server.host = env.REPORT_VIEWER_HOST;
  if (cli && cli.host) cfg.server.host = String(cli.host);

  // audit 开关优先级：CLI --audit/--no-audit > 环境变量 REPORT_VIEWER_AUDIT > config audit > 默认 false。
  cfg.audit = resolveAudit(cli && cli.audit, parseAuditEnv(env.REPORT_VIEWER_AUDIT), cfg.audit, DEFAULTS.audit);

  if (env.REPORT_VIEWER_WEBROOT) cfg.server.webRoot = env.REPORT_VIEWER_WEBROOT;
  if (env.REPORT_VIEWER_IGNORE) cfg.scan.ignore = env.REPORT_VIEWER_IGNORE.split(',').map((s) => s.trim()).filter(Boolean);
  if (env.REPORT_VIEWER_ENV !== undefined) cfg.scan.env = env.REPORT_VIEWER_ENV;
  if (!Array.isArray(cfg.scan.ignore)) cfg.scan.ignore = [];

  // 数据根：租户模式 = 租户配置 dataRoot > 环境变量 > ~/.report-viewer/<tenant>；
  // 非租户模式 = 环境变量 > 程序 web 根（public，共享批次数据）。
  const dataRoot = path.resolve(String(
    tenantEnabled
      ? (tenantCfg.dataRoot || env.REPORT_VIEWER_DATA_ROOT || path.join(os.homedir(), '.report-viewer', sanitizeTenant(tenantId)))
      : (env.REPORT_VIEWER_DATA_ROOT || path.resolve(SRC_ROOT, cfg.server.webRoot))
  ));
  // active 追踪与活动日志写入「程序自身目录」，便于审查者统一访问（写在租户主目录会因权限无法审查）。
  // 仅当程序目录只读（如安装到 Program Files）时才回退到当前用户主目录。
  const reportHome = reportBaseDir();

  // 扫描目录：环境变量覆盖时保留原始值（绝对路径按原样；相对路径相对租户数据根解析，与 config 一致，
  // 避免把旧式的相对值如 public/batches-index.json 解析到程序目录而绕过租户隔离）。
  if (env.REPORT_VIEWER_BASEDIR) cfg.scan.basedir = env.REPORT_VIEWER_BASEDIR;
  if (env.REPORT_VIEWER_OUT) cfg.scan.out = env.REPORT_VIEWER_OUT;

  cfg.srcRoot = SRC_ROOT;
  cfg.server.webRootAbs = path.resolve(SRC_ROOT, cfg.server.webRoot);
  // 数据根是否独立于 web 根（--data-root / REPORT_VIEWER_DATA_ROOT / 租户模式）。
  // 独立时浏览器必须经由数据根路由（/data/ 或 /tenant/）读取批次索引与批次数据，
  // 否则会静默读到 web 根（public/batches）下的共享样例。
  // Windows 下路径大小写不敏感：仅大小写不同视为同一个根（避免无意义的隔离）。
  const samePath = function (a, b) {
    const pa = path.resolve(a);
    const pb = path.resolve(b);
    return process.platform === 'win32' ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
  };
  cfg.dataRootIsolated = !samePath(dataRoot, cfg.server.webRootAbs);
  cfg.scan.basedirAbs = path.isAbsolute(cfg.scan.basedir) ? cfg.scan.basedir : path.resolve(dataRoot, cfg.scan.basedir);
  cfg.scan.outAbs = path.isAbsolute(cfg.scan.out) ? cfg.scan.out : path.resolve(dataRoot, cfg.scan.out);

  // 租户运行时信息：数据根 + active 追踪文件（心跳）+ 审查用活动日志。
  cfg.tenant = {
    enabled: tenantEnabled,
    id: tenantEnabled ? tenantId : null,
    dataRoot: dataRoot,
    activeFile: path.join(reportHome, 'active', sanitizeTenant(tenantEnabled ? tenantId : 'shared') + '.json'),
    activityLog: path.join(reportHome, 'activity.log'),
  };
  // 配置文件本身解析失败的原因（缺失不算，缺失是合法的“用默认值”场景）；由 server 启动时告警。
  cfg.configFile = configFile;
  cfg.configFileError = configFileError;
  return cfg;
}

function safeOsUsername() {
  try {
    const n = os.userInfo().username;
    if (n && typeof n === 'string' && n.trim()) return n.trim();
  } catch (e) {}
  return 'default';
}

// active 追踪根目录：优先程序自身目录（src/.report-viewer），只读时回退用户主目录。
function reportBaseDir() {
  try {
    fs.accessSync(SRC_ROOT, fs.constants.W_OK);
    return path.join(SRC_ROOT, '.report-viewer');
  } catch (e) {
    return path.join(os.homedir(), '.report-viewer');
  }
}

// 解析 REPORT_VIEWER_AUDIT 环境变量为布尔（未设置返回 undefined）。
function parseAuditEnv(v) {
  if (v === undefined || v === null || v === '') return undefined;
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

export default loadConfig;
