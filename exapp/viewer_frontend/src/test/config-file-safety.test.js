// 配置文件读取安全性回归测试。
//
// 背景（真实故障）：部署时改了 prod 配置（只改了两个布尔值），结果整条批次 dock 消失。
// 根因是 /config.json 在**请求时二次读原始配置文件**，读/解析失败就静默回退 `{}`：
//   - 前端拿不到 runType → `verbose=false` → features 中未显式配置的项全部按关闭处理；
//   - `features.recentBatches` 因此变成 false → `applyFeatureVisibility()` 把
//     #batchDock / #batchPanel / #favoritesPanel / #batchBadge 全部 hidden，批次入口整条消失。
// Windows 下改配置很容易被写成 UTF-8 BOM 或 UTF-16（PowerShell 5.1 的 Out-File / Set-Content 默认编码），
// 按 utf8 直读必然解析失败 —— 这就是触发点。
//
// 本测试覆盖：
//   ① readConfigJson：UTF-8 / UTF-8 BOM / UTF-16LE / UTF-16BE 都能读，非法内容抛错，非对象回退 {}；
//   ② loadConfig：暴露 configFile / configFileError（缺失不算错误）；
//   ③ server.js：启动时只读一次并缓存，失败时回退「服务端生效配置」而非空对象，且启动日志有告警；
//   ④ app.js：prod 下关键开关缺省时有明确控制台告警。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readConfigJson, loadConfig } from '../lib/config.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SERVER = fs.readFileSync(path.join(SRC_DIR, 'server.js'), 'utf8');
const APP = fs.readFileSync(path.join(SRC_DIR, 'public', 'app.js'), 'utf8');

function withTmpFile(content, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-cfg-'));
  const file = path.join(dir, 'config-test.json');
  try {
    fs.writeFileSync(file, content);
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const SAMPLE = { runType: 'prod', features: { recentBatches: true } };

/* ---------------- 1. readConfigJson ---------------- */

test('readConfigJson：UTF-8（无 BOM）', () => {
  withTmpFile(JSON.stringify(SAMPLE), (f) => {
    assert.deepEqual(readConfigJson(f), SAMPLE);
  });
});

test('readConfigJson：UTF-8 带 BOM 也能读（部分 Windows 编辑器会写 BOM）', () => {
  withTmpFile(Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(JSON.stringify(SAMPLE), 'utf8')]), (f) => {
    assert.deepEqual(readConfigJson(f), SAMPLE);
  });
});

test('readConfigJson：UTF-16LE 带 BOM 也能读（PowerShell 5.1 默认编码）', () => {
  const body = Buffer.from(JSON.stringify(SAMPLE), 'utf16le');
  withTmpFile(Buffer.concat([Buffer.from([0xFF, 0xFE]), body]), (f) => {
    assert.deepEqual(readConfigJson(f), SAMPLE);
  });
});

test('readConfigJson：UTF-16BE 带 BOM 也能读', () => {
  const le = Buffer.from(JSON.stringify(SAMPLE), 'utf16le');
  const be = Buffer.alloc(le.length);
  for (let i = 0; i < le.length; i += 2) { be[i] = le[i + 1]; be[i + 1] = le[i]; }
  withTmpFile(Buffer.concat([Buffer.from([0xFE, 0xFF]), be]), (f) => {
    assert.deepEqual(readConfigJson(f), SAMPLE);
  });
});

test('readConfigJson：非法 JSON 抛错（不再静默吞掉）；非对象 JSON 回退 {}', () => {
  withTmpFile('{ "runType": "prod", }', (f) => {
    assert.throws(() => readConfigJson(f), /JSON|Unexpected|Expected/i);
  });
  withTmpFile('[]', (f) => assert.deepEqual(readConfigJson(f), {}, '数组不是合法配置 → {}'));
  withTmpFile('"x"', (f) => assert.deepEqual(readConfigJson(f), {}, '字符串不是合法配置 → {}'));
});

/* ---------------- 2. loadConfig 暴露读取状态 ---------------- */

test('loadConfig：暴露 configFile 与 configFileError（正常文件为 null）', () => {
  const cfg = loadConfig({});
  assert.equal(typeof cfg.configFile, 'string');
  assert.ok(cfg.configFile.endsWith('.json'), 'configFile 应是 json 路径');
  assert.equal(cfg.configFileError, null, '正常配置不应记录解析错误');
});

/* ---------------- 3. server.js：不再静默下发空配置 ---------------- */

test('server.js：启动时读一次并缓存下发配置，失败回退服务端生效配置（而非 {}）', () => {
  assert.match(SERVER, /import \{[^}]*\breadConfigJson\b[^}]*\} from '\.\/lib\/config\.js';/,
    '引入容错读取函数');
  assert.match(SERVER, /const PUBLIC_CONFIG = \(function \(\) \{[\s\S]{0,400}readConfigJson\(ACTIVE_CONFIG_FILE\);/, '启动时读一次并缓存');
  assert.match(SERVER, /console\.error\('\[report-viewer\] Failed to read config file; \/config\.json will serve the effective server config: '/,
    '读取失败有明确告警（服务端终端一律英文）');
  assert.match(SERVER, /if \(CFG\.configFileError\) \{[\s\S]{0,200}console\.error\('\[report-viewer\] Failed to parse config file, server fell back to defaults: '/,
    '启动时就解析失败给出告警');

  // /config.json 里不得再出现「二次读文件 + 静默 {}」的老写法
  const handler = SERVER.slice(SERVER.indexOf("if (url === '/config.json')"), SERVER.indexOf("if (url === '/tenant'"));
  assert.equal(/JSON\.parse\(fs\.readFileSync\(ACTIVE_CONFIG_FILE/.test(handler), false, '不再请求时二次读原始文件');
  assert.equal(/servedCfg = \{\};/.test(handler), false, '不再静默回退空对象');
  assert.match(handler, /servedCfg = PUBLIC_CONFIG \? JSON\.parse\(JSON\.stringify\(PUBLIC_CONFIG\)\) : publicConfigFromCFG\(\);/, '优先用启动时缓存的配置');

  // 回退用的安全配置不得泄露服务器路径
  const start = SERVER.indexOf('function publicConfigFromCFG()');
  const fallback = SERVER.slice(start, SERVER.indexOf('\n}', start));
  ['srcRoot', 'webRootAbs', 'dataRoot', 'basedirAbs', 'outAbs', 'activeFile', 'activityLog'].forEach(function (k) {
    assert.equal(new RegExp(k).test(fallback), false, '回退配置不应包含服务器路径字段：' + k);
  });
});

/* ---------------- 4. app.js：缺省关闭要能被发现 ---------------- */

test('app.js：prod 下 runType / features / recentBatches 缺失时告警（dock 消失可定位）', () => {
  assert.match(APP, /if \(!cfg\.runType\) \{\s*\n\s*warn\('config\.runType 缺失 → 视为生产环境：features 中未显式配置的项默认全部关闭'\);/);
  assert.match(APP, /if \(!cfg\.features \|\| typeof cfg\.features !== 'object'\) \{[\s\S]{0,200}warn\('config\.features 缺失/);
  assert.match(APP, /if \(!verbose && f\.recentBatches === undefined\) \{[\s\S]{0,200}warn\('config\.features\.recentBatches 未配置 → 生产环境按 false 处理，批次 dock \/ 批次面板 \/ 收藏夹入口将被隐藏'\);/);
  // 确认这条因果关系仍然成立（特征开关 → dock hidden）
  assert.match(APP, /dock\.hidden = !APP_FEATURES\.recentBatches;/, 'dock 仍由 recentBatches 控制');
});
