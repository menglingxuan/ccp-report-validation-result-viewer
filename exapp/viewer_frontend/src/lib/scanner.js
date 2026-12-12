// 批次扫描器：扫描 basedir 下的批次目录，生成 batches-index.json。
// 支持单文件数据（report-validation-data.json）与多文件数据（mode: "multi" 清单）。
//
// 可编程调用（供 server.js 集成）：
//   import { scan } from './lib/scanner.js';
//   const result = scan({ basedir, out, ignore, env });
//
// 也可作为 CLI 使用：
//   node lib/scanner.js [basedir] [--out <path>] [--ignore <regex> ...] [--env <env>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDataset } from './validate.js';
import { DEFAULT_API_VERSION } from '../public/core.js';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.dirname(LIB_DIR);

function toWeb(p) {
  return p.split(path.sep).join('/');
}

async function walkDirs(dir, acc, onDir) {
  acc = acc || [];
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (e) {
    return acc;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const p = path.join(dir, ent.name);
    acc.push(p);
    if (onDir) onDir(p);
    await walkDirs(p, acc, onDir);
  }
  return acc;
}

function readJSON(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    return null;
  }
}

// 批次元数据限制（数量 / 长度）：扫描器与写接口共用。
export const MAX_BATCH_TAGS = 12;
export const MAX_BATCH_TAG_LEN = 24;
export const MAX_BATCH_NAME_LEN = 200;
export const MAX_BATCH_DESC_LEN = 4000;

// 批次标签清洗：接受字符串数组（或 { label } 对象数组），去空白、去重、限长、限量。
// 扫描器（读元数据 -> 索引）与写接口（回写元数据）共用，作为唯一的标签规范化入口。
export function sanitizeTags(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const raw of v) {
    const s = String(raw == null ? '' : (typeof raw === 'object' ? (raw.label == null ? '' : raw.label) : raw)).trim();
    if (!s) continue;
    const tag = s.slice(0, MAX_BATCH_TAG_LEN);
    if (out.indexOf(tag) === -1) out.push(tag);
    if (out.length >= MAX_BATCH_TAGS) break;
  }
  return out;
}

// 从数据文件（单文件或多文件清单）中解析 reportEnv / item 数量 / creationType。
function readDataInfo(dataPath) {
  const info = { reportEnv: null, itemCount: 0, creationType: null };
  const data = readJSON(dataPath);
  if (!data || typeof data !== 'object') return info;
  if (typeof data.reportEnv === 'string' && data.reportEnv) info.reportEnv = data.reportEnv;
  if (Array.isArray(data.items)) info.itemCount = data.items.length;
  if (data.creationType === 'sample' || data.creationType === 'user') info.creationType = data.creationType;
  return info;
}

/**
 * 扫描批次目录（异步，支持 onProgress 回调）。
 * @param {{basedir: string, out: string, ignore?: string[], env?: string|null,
 *   compatibleApiVersions?: number[], onProgress?: function}} opts
 *   批次元数据未声明 {@code formatVersion} 时，索引里写入 {@code DEFAULT_API_VERSION}（代码常量，
 *   不从 config.json 读——配置只决定「允许加载 / 校验哪些版本」）。
 *   ``opts.compatibleApiVersions`` 是可兼容版本的**校验口径**（通常由 server.js 传 CFG.compatibleApiVersions，
 *   即 config.json 的顶层 ``compatibleApiVersions``）；未传时由 validate.js 自行从配置文件解析。
 * @returns {Promise<{ok: boolean, error?: string, count: number, batches: object[], out: string, skipped: number}>}
 */
export async function scan(opts) {
  const basedir = opts.basedir;
  const out = opts.out;
  const apiVersion = DEFAULT_API_VERSION;
  // 版本闸门的可兼容版本：配置驱动（未给则交给 validate.js 读配置，不回退到写死的版本号）。
  const compatibleApiVersions = opts.compatibleApiVersions;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const ignoreRes = (opts.ignore || []).map(function (s) {
    try {
      return new RegExp(s, 'i');
    } catch (e) {
      console.warn('[scanner] Ignoring invalid --ignore regex: ' + s);
      return null;
    }
  }).filter(Boolean);
  const envFilter = opts.env || null;

  if (!fs.existsSync(basedir)) {
    return { ok: false, error: 'basedir not found: ' + basedir, count: 0, batches: [], skipped: 0, out };
  }

  const relToIndex = function (abs) { return toWeb(path.relative(path.dirname(out), abs)); };
  // batch-meta.json 的 dataUrl 相对批次目录解析，再统一转换为相对索引文件（web 根目录）的路径；
  // 绝对 URL（http/https 等）保持原样，绝对文件系统路径直接转换为相对索引路径。
  const resolveMetaDataUrl = function (dir, dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl) return null;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(dataUrl)) return dataUrl;
    const abs = path.isAbsolute(dataUrl) ? dataUrl : path.resolve(dir, dataUrl);
    return relToIndex(abs);
  };
  const ignored = function (dir) {
    const rel = toWeb(path.relative(basedir, dir));
    return ignoreRes.some(function (re) { return re.test(rel); });
  };

  const batches = [];
  let dirCount = 0;
  let skipped = 0;
  let lastEmit = 0;
  const emitProgress = function () {
    if (onProgress) {
      const now = Date.now();
      if (now - lastEmit >= 50 || dirCount === 1) {
        lastEmit = now;
        onProgress({ dirCount: dirCount, batchCount: batches.length, skipped: skipped });
      }
    }
  };
  const dirs = await walkDirs(basedir, null, function () {
    dirCount++;
    emitProgress();
  });
  for (const dir of dirs) {
    if (ignored(dir)) { skipped++; continue; }
    const metaPath = path.join(dir, 'batch-meta.json');
    const dataPath = path.join(dir, 'report-validation-data.json');
    const hasData = fs.existsSync(dataPath);
    const hasMeta = fs.existsSync(metaPath);
    const meta = readJSON(metaPath) || {};
    // 软删除批次（batch-meta.json 的 deleted 标记）不再跳过，而是带上 deleted 标记写入索引：
    // 前端「全部批次(含已删除)」范围需要展示它们（仅供查看，不可加载/收藏/删除/钉住），
    // 同时保留服务端恢复（POST /api/batch { deleted: false }）的可能。
    const deleted = !!meta.deleted;
    if (!hasData && !meta.dataUrl) continue;

    // 运行环境：batch-meta.json 的 reportEnv 优先，回退到数据文件（单/多文件清单）顶层 reportEnv。
    // 同时校验数据文件结构，提前暴露坏批次（不跳过，仅标记并告警）。
    let dataInfo = { reportEnv: null, itemCount: 0 };
    let validationErrors = null;
    if (hasData) {
        dataInfo = readDataInfo(dataPath);
      // 版本闸门：不兼容版本只报一条错误，不再逐字段校验（版本取自本批次的 batch-meta.json，
      // 可兼容版本取自配置项 compatibleApiVersions）。
      const v = validateDataset(readJSON(dataPath), { formatVersion: meta.formatVersion, compatibleApiVersions: compatibleApiVersions });
      if (!v.ok) validationErrors = v.errors;
    } else if (typeof meta.dataUrl === 'string' && meta.dataUrl && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(meta.dataUrl)) {
      const refPath = path.isAbsolute(meta.dataUrl) ? meta.dataUrl : path.resolve(dir, meta.dataUrl);
      if (fs.existsSync(refPath)) {
        dataInfo = readDataInfo(refPath);
        const v = validateDataset(readJSON(refPath), { formatVersion: meta.formatVersion, compatibleApiVersions: compatibleApiVersions });
        if (!v.ok) validationErrors = v.errors;
      }
    }
    const reportEnv = (typeof meta.reportEnv === 'string' && meta.reportEnv)
      ? meta.reportEnv
      : dataInfo.reportEnv;
    if (envFilter && reportEnv !== envFilter) { skipped++; continue; }

    // creationType：batch-meta.json 优先，回退到数据文件（单/多文件清单）顶层 creationType。
    const creationType = (meta.creationType === 'sample' || meta.creationType === 'user')
      ? meta.creationType
      : dataInfo.creationType;

    const statSrc = hasData ? dataPath : metaPath;
    const st = fs.statSync(statSrc);
    const executedAt = meta.executedAt || st.mtime.toISOString();
    const date = meta.date || String(executedAt).slice(0, 10);
    const batchId = String(meta.batchId || meta.batchName || path.basename(dir));
    const batchName = String(meta.batchName || batchId);

    const entry = {
      batchId: batchId,
      batchName: batchName,
      date: String(date),
      executedAt: String(executedAt),
      formatVersion: typeof meta.formatVersion === 'number' ? meta.formatVersion : apiVersion,
      dataUrl: resolveMetaDataUrl(dir, meta.dataUrl) || relToIndex(dataPath),
      ignoreUrl: meta.ignoreUrl || null,
      path: toWeb(dir),
    };
    if (deleted) entry.deleted = true;
    // 批次标签（batch-meta.json 的 tags）：用于列表展示与按标签筛选。
    const tags = sanitizeTags(meta.tags);
    if (tags.length) entry.tags = tags;
    if (typeof meta.favorite === 'boolean') entry.favorite = meta.favorite;
    if (typeof meta.commandLine !== 'undefined') entry.commandLine = meta.commandLine;
    if (typeof meta.argv !== 'undefined') entry.argv = meta.argv;
    if (typeof meta.description === 'string') entry.description = meta.description;
    // 任务说明扩展内容（descriptionEx）：只登记 batch-meta.json 的可取路径（metaUrl），
    // 内容本身不进索引（索引启动即加载，避免被大表格撑大）；查看器在打开「任务说明」时懒加载。
    if (hasMeta) entry.metaUrl = relToIndex(metaPath);
    if (meta.summary && typeof meta.summary === 'object') {
      // 以数据文件实际 item 数量为准，覆盖 batch-meta 中可能过期的 summary.items。
      entry.summary = Object.assign({}, meta.summary, { items: dataInfo.itemCount || (meta.summary.items || 0) });
    } else if (dataInfo.itemCount) {
      entry.summary = { items: dataInfo.itemCount };
    }
    if (reportEnv) entry.reportEnv = reportEnv;
    if (creationType) entry.creationType = creationType;
    if (meta.extra && typeof meta.extra === 'object') Object.assign(entry, meta.extra);

    if (validationErrors) {
      entry.validationErrors = validationErrors;
      console.warn('[scanner] Batch data validation failed: ' + batchId + ' (' + path.basename(dir) + ')');
      validationErrors.forEach(function (e) { console.warn('   - ' + e); });
    }

    batches.push(entry);
  }
  batches.sort(function (a, b) { return String(b.executedAt).localeCompare(String(a.executedAt)); });

  const index = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    basedir: toWeb(basedir),
    count: batches.length,
    batches: batches,
  };
  // 原子写入：先写临时文件再 rename，避免与其它实例/并发读方看到半截索引。
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = path.join(path.dirname(out), '.tmp-index-' + process.pid + '-' + Date.now());
  fs.writeFileSync(tmp, JSON.stringify(index, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, out);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) {}
    fs.writeFileSync(out, JSON.stringify(index, null, 2), 'utf8');
  }

  return { ok: true, count: batches.length, batches: batches, out, skipped: skipped, dirCount: dirCount };
}

export async function main() {
  const argv = process.argv.slice(2);
  const opts = {
    basedir: path.join(SRC_ROOT, 'public', 'batches'),
    out: path.join(SRC_ROOT, 'public', 'batches-index.json'),
    ignore: [],
    env: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') opts.out = path.resolve(argv[++i]);
    else if (a === '--ignore') opts.ignore.push(String(argv[++i]));
    else if (a === '--env') opts.env = String(argv[++i]);
    else if (a === '--basedir') opts.basedir = path.resolve(argv[++i]);
    else if (!a.startsWith('--')) opts.basedir = path.resolve(a);
  }

  const result = await scan(opts);
  if (!result.ok) {
    console.error('Scan failed: ' + result.error);
    process.exit(1);
  }
  console.log('OK: scanned ' + (result.dirCount || 0) + ' dirs (skipped ' + result.skipped + '), found ' + result.count + ' batches -> ' + result.out);
  result.batches.forEach(function (b) {
    console.log(' - ' + b.batchId + ' | ' + b.executedAt + ' | v' + b.formatVersion + ' | env=' + (b.reportEnv || '-') + ' | ' + b.dataUrl);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
