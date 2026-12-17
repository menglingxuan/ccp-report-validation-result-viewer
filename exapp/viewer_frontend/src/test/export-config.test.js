/*
 * 「数据导出」向导：配置 / Schema / 文案 / 前后端接线
 *
 * 关注点：
 *   1) 四份配置 + schema 的键完全对齐（dataExport 组 + features.dataExport）；
 *   2) 三步向导（选项 → 预览 → 执行）的接线与文案键齐全（三语 1:1）；
 *   3) 列定义：item 级 14 列 / 字段级 10 列（TradeId 与报告渠道恒携带）；
 *   4) 范围解析与匹配口径（itemId / platformItemId）、Excel sheet 上限与 CSV 多文件；
 *   5) 后端：POST /api/export 落盘、baseName 校验、请求体上限、/api/reveal 允许导出目录。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sheetName as writerSheetName } from '../lib/export-writer.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(p, 'utf8');
const APP = read(path.join(PUBLIC_DIR, 'app.js'));
const HTML = read(path.join(PUBLIC_DIR, 'index.html'));
const SERVER = read(path.join(SRC_DIR, 'server.js'));
const WRITER = read(path.join(SRC_DIR, 'lib', 'export-writer.js'));
const I18N = JSON.parse(read(path.join(PUBLIC_DIR, 'i18n.json')));
const SCHEMA = JSON.parse(read(path.join(PUBLIC_DIR, 'config.schema.json')));
const CONFIGS = {
  'config.json': JSON.parse(read(path.join(SRC_DIR, 'config.json'))),
  'config-dev.json': JSON.parse(read(path.join(SRC_DIR, 'config-dev.json'))),
  'config-test.json': JSON.parse(read(path.join(SRC_DIR, 'config-test.json'))),
  'config-prod.json': JSON.parse(read(path.join(SRC_DIR, 'config-prod.json'))),
};
const LANGS = ['zh-CN', 'zh-HK', 'en'];

function bodyIn(src, sig) {
  const start = src.indexOf(sig);
  assert.notEqual(start, -1, '未找到：' + sig);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error('花括号未闭合：' + sig);
}
const bodyOf = (sig) => bodyIn(APP, sig);

// 键路径集合（用于「四份配置 / schema 完全对齐」）
function keyPaths(obj, prefix) {
  const out = [];
  Object.keys(obj || {}).forEach(function (k) {
    const p = prefix ? prefix + '.' + k : k;
    const v = obj[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) out.push.apply(out, keyPaths(v, p));
    else out.push(p);
  });
  return out.sort();
}

test('配置：四份配置都带 dataExport，且每个键都被 schema 声明', () => {
  const root = SCHEMA.properties.dataExport.properties;
  // 支持 additionalProperties 对象形式的通配节点（itemFields / fieldLevel.columns）。
  const allows = function (keyPath) {
    let node = { properties: root, additionalProperties: SCHEMA.properties.dataExport.additionalProperties };
    const segs = keyPath.split('.');
    for (let i = 0; i < segs.length; i++) {
      if (node.properties && node.properties[segs[i]]) { node = node.properties[segs[i]]; continue; }
      if (node.additionalProperties && typeof node.additionalProperties === 'object') { node = node.additionalProperties; continue; }
      return false;
    }
    return true;
  };
  assert.equal(SCHEMA.properties.dataExport.additionalProperties, false, 'dataExport 不应允许未知键');
  Object.keys(CONFIGS).forEach(function (name) {
    const cfg = CONFIGS[name];
    assert.ok(cfg.dataExport && typeof cfg.dataExport === 'object', name + ' 应有 dataExport');
    keyPaths(cfg.dataExport, '').forEach(function (k) {
      assert.equal(allows(k), true, name + ' 的 dataExport.' + k + ' 未在 schema 中声明');
    });
    assert.equal(cfg.dataExport.defaultFormat, 'xlsx', name + ' 默认格式应为 xlsx');
    assert.equal(cfg.dataExport.defaultRange, 'batch', name + ' 默认范围应为当前批次');
    assert.equal(cfg.dataExport.defaultMatchBy, 'itemId', name + ' 默认按 TradeId 匹配');
    assert.equal(cfg.dataExport.fieldLevel.enabled, true, name + ' 字段级导出默认开启');
    assert.equal(cfg.dataExport.limits.warnSheets < cfg.dataExport.limits.maxSheets, true, name + ' 提示阈值应小于硬上限');
  });
  // 四份配置内容一致（当前刻意写同一份默认值）
  const base = JSON.stringify(CONFIGS['config.json'].dataExport);
  Object.keys(CONFIGS).forEach(function (name) {
    assert.equal(JSON.stringify(CONFIGS[name].dataExport), base, name + ' 的 dataExport 应与 config.json 相同');
  });
});

test('字段明细默认导出：四份配置 fieldLevel.defaultOn = true，schema 已声明，向导默认勾选', () => {
  Object.keys(CONFIGS).forEach(function (name) {
    assert.equal(CONFIGS[name].dataExport.fieldLevel.defaultOn, true, name + ' 应默认导出字段明细');
    assert.equal(CONFIGS[name].dataExport.fieldLevel.enabled, true, name + ' 字段级导出应可见');
  });
  const fl = SCHEMA.properties.dataExport.properties.fieldLevel.properties;
  assert.equal(fl.defaultOn.type, 'boolean', 'schema 应声明 fieldLevel.defaultOn');
  assert.equal(fl.defaultOn.default, true, 'schema 默认值应为 true');
  assert.equal(SCHEMA.properties.dataExport.properties.fieldLevel.additionalProperties, false, 'fieldLevel 不应允许未知键');
  const dflt = bodyOf('function exportDefaultState()');
  // 用户上次的开关选择优先；没有记录时用配置默认值（以前是「没记录就关」）
  assert.match(dflt, /typeof prefs\.fieldLevel === 'boolean'/, '用户上次的开关选择优先');
  assert.match(dflt, /: cfg\.fieldLevel\.defaultOn !== false\)/, '没有记录时取配置默认值（默认导出）');
  assert.match(dflt, /cfg\.fieldLevel\.enabled !== false &&/, 'fieldLevel.enabled = false 时强制关闭');
  assert.equal(/fieldLevel: prefs\.fieldLevel === true/.test(dflt), false, '不再固化为「没记录就关」');
});

test('配置：features.dataExport 四份都显式 true，schema 已声明', () => {
  Object.keys(CONFIGS).forEach(function (name) {
    assert.equal(CONFIGS[name].features.dataExport, true, name + ' 应显式开启 dataExport');
  });
  assert.equal(SCHEMA.properties.features.properties.dataExport.type, 'boolean', 'schema 应声明 features.dataExport');
  assert.equal(SCHEMA.properties.dataExport.additionalProperties, false, 'dataExport 不应允许未知键');
  assert.equal(SCHEMA.properties.features.properties.dataExport.description.indexOf('数据导出') !== -1, true);
});

test('开关：顶栏按钮由 features.dataExport 控制显隐，点击打开向导', () => {
  assert.match(HTML, /<button class="tool-btn" id="exportBtn"/, 'index.html 应有 #exportBtn');
  assert.match(APP, /dataExport: true,/, 'APP_FEATURES 默认应含 dataExport: true');
  assert.match(APP, /dataExport: flag\('dataExport'\)/, '加载配置时应读 features.dataExport');
  assert.match(APP, /const expBtn = el\('exportBtn'\);\s*\n\s*if \(expBtn\) expBtn\.style\.display = APP_FEATURES\.dataExport \? '' : 'none';/);
  assert.match(APP, /document\.getElementById\('exportBtn'\)\.addEventListener\('click', function \(\) \{ openExportWizard\(\); \}\);/);
  assert.match(APP, /exportBtnEl\.textContent = t\('exportBtn'\);/, '按钮文案应走 i18n');
  // 【健康总览】【数据导出】两个入口按钮：边框用主题色（不加粗，只改边框）
  assert.match(HTML, /\.toolbar \.tool-btn#healthBtn,\s*\n\s*\.toolbar \.tool-btn#exportBtn \{[\s\S]{0,120}?border-color: var\(--accent\);/, '两个入口按钮：主题色边框');
  const btnCss = (HTML.match(/\.toolbar \.tool-btn#healthBtn,\s*\n\s*\.toolbar \.tool-btn#exportBtn \{[^}]*\}/) || [''])[0];
  assert.ok(btnCss.length > 0, '找到两个入口按钮的样式块');
  assert.equal(/border-width|padding/.test(btnCss), false, '边框不加粗（不改宽度 / 不改 padding）');
  assert.equal(/background|font-weight/.test(btnCss), false, '只改边框，不动底色 / 字重');
  assert.equal(/^\s*color:/m.test(btnCss), false, '只改边框，不动文字色');
});

test('向导：三步结构 + 上一步/下一步/取消/重试都能点到（结果面板不再有按钮行）', () => {
  assert.match(APP, /function expStepsHTML\(st\)/);
  assert.match(APP, /function expStep1HTML\(st\)/);
  assert.match(APP, /function expStep2HTML\(st\)/);
  assert.match(APP, /function expStep3HTML\(st\)/);
  assert.match(APP, /function openExportWizard\(\)/);
  assert.match(APP, /data-exp-prev/);
  assert.match(APP, /data-exp-next/);
  assert.match(APP, /data-exp-cancel/);
  assert.match(APP, /data-exp-retry/);
  assert.equal(/data-exp-again/.test(APP), false, '结果面板不再有「再次导出」');
  assert.match(APP, /data-exp-open/, '结果面板仍有「在资源管理器中打开」');
  // 步骤推进：1 →（构建预览）→ 2 →（执行）→ 3
  const goNext = bodyOf('const goNext = async function ()');
  assert.match(goNext, /st\.step = 2;/, '第一步应进入预览');
  assert.match(goNext, /st\.payload = buildExportPayload\(st, null\)/, '预览页应只统计不写文件');
  assert.match(goNext, /st\.step = 3;/, '第二步应进入执行');
  assert.match(goNext, /runExport\(\);/, '进入第三步应立即执行导出');
});

test('格式：Excel 单文件多 sheet / CSV 多文件，没有「布局」选项', () => {
  const step1 = bodyOf('function expStep1HTML(st)');
  assert.match(step1, /fmtCard\('xlsx', EXPORT_ICON_XLSX/, '应有 xlsx 图标卡片');
  assert.match(step1, /fmtCard\('csv', EXPORT_ICON_CSV/, '应有 csv 图标卡片');
  assert.match(step1, /class="exp-fmts"/, '两个格式卡并排');
  assert.match(step1, /class="exp-info"/, '格式卡下方应有 ⓘ 说明');
  assert.match(APP, /const EXPORT_ICON_XLSX = '<svg/, 'Excel 图标为内联 SVG（离线可用）');
  assert.match(APP, /const EXPORT_ICON_CSV = '<svg/, 'CSV 图标为内联 SVG（离线可用）');
  assert.equal(/exportLayout|expLayout|data-exp-layout/.test(APP), false, '不应出现 layout 选项（布局由格式唯一决定）');
  LANGS.forEach(function (lang) {
    Object.keys(I18N[lang]).forEach(function (k) {
      assert.equal(/^export.*[Ll]ayout/.test(k), false, lang + ' 不应有 layout 相关文案：' + k);
    });
  });
  // 选项文案本身已说明「单文件 / 多文件」，不再另写一段说明文字
  // 两行式标签（标题 + 后缀）+ ⓘ 说明：在导出字段明细时 Excel 单文件 / CSV 多文件，明细多时慎选 Excel
  assert.match(I18N['zh-CN'].exportFormatXlsxSub, /xlsx/);
  assert.match(I18N['zh-CN'].exportFormatCsvSub, /多文件/);
  assert.match(I18N['zh-CN'].exportFormatHint, /Excel.*单(个|一)工作簿.*CSV.*多个文件/s, '说明文字应讲清 Excel 单文件 / CSV 多文件');
  assert.match(I18N['zh-CN'].exportFormatHint, /谨慎选择导出 Excel/, '应提醒明细较多时慎选 Excel');
});

test('范围：四种范围 + 两种匹配口径，id 文本按空白/逗号/分号切分并去重', () => {
  const step1 = bodyOf('function expStep1HTML(st)');
  ['batch', 'include', 'exclude', 'filtered'].forEach(function (r) {
    assert.match(step1, new RegExp("rngOpt\\('" + r + "'"), '应提供范围 ' + r);
  });
  assert.match(step1, /matchOpt\('itemId'/);
  assert.match(step1, /matchOpt\('platformItemId'/);
  const parse = bodyOf('function parseExportIds(text)');
  assert.match(parse, /split\(\/\[\\s,;，；\]\+\/\)/, '应支持空白 / 逗号 / 分号（含全角）');
  assert.match(parse, /out\.indexOf\(v\) === -1/, '应去重保序');
  const targets = bodyOf('function exportTargets(st)');
  assert.match(targets, /it\.platformOriTradeId \|\| ''\) === id/, '按平台 Item Id 匹配应取 PlatformOriTradeId');
  assert.match(targets, /it\.tradeId === id/, '按 item id 匹配应取 TradeId');
  assert.match(targets, /unmatched/, '未命中的 id 应带回预览提示');
});

test('列：item 级 14 列（含新增产品类，无错误/警告消息数）、字段级 10 列（TradeId 第一），键与文案齐全', () => {
  const itemBlock = bodyOf('const EXPORT_ITEM_FIELDS = [');
  const itemKeys = Array.from(itemBlock.matchAll(/\['([A-Za-z]+)', '(exportCol[A-Za-z]+)'\]/g)).map((m) => m[1]);
  assert.deepEqual(itemKeys, ['tradeId', 'counterpartyTradeId', 'platformOriTradeId', 'platform', 'productCategory', 'product',
    'reportChannel', 'sourceChannel', 'result', 'fieldTotal', 'fieldPassed', 'fieldFailed',
    'passRate', 'uncomparedCount'], 'item 列顺序固定，不含 userTags / 错误消息数 / 警告消息数');
  assert.equal(itemKeys.indexOf('userTags'), -1, '用户标签是字段级属性，不应出现在 item 级列里');
  assert.equal(itemKeys.indexOf('errorCount'), -1, '错误消息数已彻底移除');
  assert.equal(itemKeys.indexOf('warnCount'), -1, '警告消息数已彻底移除');
  assert.ok(itemKeys.indexOf('productCategory') === 4, '产品类紧跟在平台名称之后');
  const fieldBlock = bodyOf('const EXPORT_FIELD_COLUMNS = [');
  const fieldRows = Array.from(fieldBlock.matchAll(/\['([A-Za-z]+)', '(exportCol[A-Za-z]+)', (true|false)\]/g));
  assert.equal(fieldRows.length, 10, '字段级应有 10 列');
  assert.equal(fieldRows[0][1], 'tradeId', 'TradeId 应为明细第一列（方便数据关联）');
  assert.equal(fieldRows[0][3], 'true', 'TradeId 应恒携带');
  assert.equal(fieldRows[fieldRows.length - 1][1], 'userTags', '用户标签仍排在最后一列');
  assert.equal(fieldRows[fieldRows.length - 1][3], 'false', '用户标签不再恒携带（默认不勾选）');
  assert.deepEqual(fieldRows.filter((r) => r[3] === 'true').map((r) => r[1]), ['tradeId', 'reportChannel'], '恒携带仅剩 TradeId / 报告渠道');
  assert.equal(fieldRows.filter((r) => r[1] === 'sourceChannel')[0][3], 'false', '来源渠道不再恒携带（可取消、默认不勾选）');
  // 每个列文案键三语都要有
  const used = new Set();
  Array.from(itemBlock.matchAll(/'(exportCol[A-Za-z]+)'/g)).forEach((m) => used.add(m[1]));
  Array.from(fieldBlock.matchAll(/'(exportCol[A-Za-z]+)'/g)).forEach((m) => used.add(m[1]));
  assert.equal(used.size, 22, '去重后的列文案键数（14 + 10 - 共用 2）');
  used.forEach(function (k) {
    LANGS.forEach(function (lang) {
      assert.equal(typeof I18N[lang][k], 'string', lang + ' 缺少 ' + k);
    });
  });
  // 字段级明细不导出「说明」列；但必须有 TradeId（便于数据关联）
  const vals = bodyOf('function exportFieldValues(r, tagLabels, tradeId)');
  assert.equal(/remarks|说明/.test(vals), false, '字段级明细不应导出说明列');
  assert.match(vals, /tradeId: tradeId \|\| ''/, '明细行应带 item 的 TradeId');
  // 配置关闭的列必须真的不出现在产物里（配置门禁 ∩ 用户勾选），否则缺省就静默导出
  const itemOrder = bodyOf('function exportItemOrder(st)');
  assert.match(itemOrder, /exportItemFieldOn\(cfg, f\[0\]\)/, 'item 列必须过配置门禁');
  const itemCols = bodyOf('function exportItemCols(st)');
  assert.match(itemCols, /exportItemOrder\(st\)/, 'item 列按拖拽顺序取');
  assert.match(itemCols, /st\.itemFields\[f\[0\]\] !== false/, 'item 列还要满足用户勾选');
  const colOrder = bodyOf('function exportFieldColOrder(st)');
  assert.match(colOrder, /c\[2\] \|\| exportFieldColOn\(cfg, c\[0\]\)/, '明细列必须过配置门禁');
  const fieldCols2 = bodyOf('function exportFieldCols(st)');
  assert.match(fieldCols2, /exportFieldColOrder\(st\)/, '明细列按拖拽顺序取');
  assert.match(fieldCols2, /required\.indexOf\(c\[0\]\) !== -1\) return true;/, '固定列无论用户怎么点都输出');
  assert.match(fieldCols2, /return !st\.fieldCols \|\| st\.fieldCols\[c\[0\]\] !== false;/, '其余列按用户勾选');
  // 用户拖拽的顺序优先，配置后来新增的列补到末尾
  assert.match(APP, /function exportOrderKeys\(keys, order\)/, '应有顺序合并工具');
  assert.match(bodyOf('function exportOrderKeys(keys, order)'), /keys\.forEach\(function \(k\) \{ if \(out\.indexOf\(k\) === -1\) out\.push\(k\); \}\)/, '缺失的列补到末尾');
  const colChecks = bodyOf('function expColChecksHTML(st)');
  assert.match(colChecks, /const items = exportFieldColOrder\(st\)/, '复选列表按拖拽顺序渲染');
  assert.match(colChecks, /const locked = function \(c\) \{ return c\[2\] \|\| required\.indexOf\(c\[0\]\) !== -1; \};/, '恒携带列与 requiredColumns 都应锁定');
  assert.match(colChecks, /data-exp-drag="col" draggable|draggable="true"/, '明细列 chip 可拖拽');
  const picker = bodyOf('function expFieldPickerHTML(st)');
  assert.match(picker, /expColChecksHTML\(st\) \+ expFieldsPickHTML\(st\)/, '明细列在上、导出字段在下');
});

test('字段级：字段名筛选（双栏 + 序号 + 拖拽）与明细列复选框（四项固定不可取消）', () => {
  // 字段名来自顶层声明表（reportChannelDefs[].fieldDefs[].name，同名只记一次）
  const names = bodyOf('function exportFieldNameList()');
  assert.match(names, /DATA_REGISTRIES && DATA_REGISTRIES\.channels/, '字段名清单应取数据注册表');
  assert.match(names, /fieldDefs/, '应从 fieldDefs 取 name');
  assert.match(names, /out\.indexOf\(name\) === -1/, '同名跨渠道只记一次');
  const chosen = bodyOf('function exportChosenFieldNames(st)');
  assert.match(chosen, /st\.fieldNames\[n\] !== false/, '勾选集合决定导出哪些字段');
  // 默认全选：不读本地偏好（每次打开都全部字段）
  const dflt = bodyOf('function exportDefaultState()');
  assert.match(dflt, /nameList\.forEach\(function \(n\) \{\s*fieldNames\[n\] = true;/, '字段默认全选');
  assert.equal(/prefs\.fieldNames/.test(dflt), false, '字段选择不从上一次的偏好恢复');
  assert.equal(/fieldNames: st\.fieldNames/.test(APP), false, '字段选择不写入本地偏好');
  // 生成时按勾选的字段名过滤明细行
  const payload = bodyOf('function buildExportPayload(st, onProgress)');
  assert.match(payload, /const nameSet = st\.fieldLevel \? exportChosenFieldNames\(st\) : \[\];/);
  assert.match(payload, /filter\(function \(r\) \{ return !nameSet\.length \|\| nameSet\.indexOf\(r\.field\) !== -1; \}\)/, '只保留勾选字段的明细行');
  // 导出字段：左边只列未选字段（点一下加入即从左边消失）+ 中间圆形箭头 + 右边序号/名称/↑↓✕
  const fieldsPick = bodyOf('function expFieldsPickHTML(st)');
  assert.match(fieldsPick, /const avail = all\.filter\(function \(k\) \{ return !isOn\(k\); \}\)/, '左侧只取未选字段');
  assert.match(fieldsPick, /avail\.map\(chip\)/, '左侧仅渲染未选中的字段');
  assert.match(fieldsPick, /exportPickAllChosen/, '全部选入时左侧给提示');
  assert.match(fieldsPick, /data-exp-pickone="names"/, '点 chip 即加入已选');
  assert.equal(/exp-availchip' \+ \(on \? ' on' : ''\)/.test(fieldsPick), false, '已选字段不再留在左侧置灰');
  assert.match(fieldsPick, /class="exp-arrow"/, '中间箭头应用圆形按钮样式');
  assert.match(fieldsPick, /data-exp-add-all="names"/, '应有批量加入');
  assert.match(fieldsPick, /data-exp-remove-all="names"/, '应有批量移除');
  assert.match(fieldsPick, /class="exp-row-acts"/, '行尾按钮应成组');
  assert.match(fieldsPick, /data-exp-move="up"[\s\S]{0,200}disabled/, '首行上移应禁用');
  assert.match(fieldsPick, /(downOff|downOff \? ' disabled')/, '末行下移应禁用');
  assert.match(fieldsPick, /data-exp-row-rm/, '应可单行移除');
  assert.equal(/exp-row-tag/.test(fieldsPick), false, '已选行不再显示标签徽标');
  assert.equal(/data-exp-pick-all|data-exp-pick-none/.test(fieldsPick), false, '不再提供全选 / 清空按钮');
  assert.equal(/<select/.test(fieldsPick), false, '不再使用双栏 select');
  // chip 点击是单向加入（加入后从左侧消失）
  assert.match(APP, /setPick\('names', tgt\.getAttribute\('data-key'\), true\)/, 'chip 点击应加入已选');
  assert.match(APP, /const moveBy = function \(delta, key\)/, '↑↓ 按钮应能上下移动');
  assert.match(APP, /backdrop\.addEventListener\('dragstart'/, '应有 dragstart');
  assert.match(APP, /movePick\(info\.kind, info\.key, toKey, after\)/, 'drop 应重排顺序');
  // 明细列：复选框 + 固定勾选不可取消
  const cols = bodyOf('function expColChecksHTML(st)');
  assert.match(cols, /data-exp-fieldcol=/, '明细列应为复选框');
  assert.match(cols, /disabled/, '固定项应 disabled（不可取消）');
  assert.match(cols, /exportRequiredCols\(\)/, '固定项来自 requiredColumns');
  assert.match(cols, /data-exp-drag="col"/, '明细列可拖拽调整顺序（导出按此顺序）');
  const required = bodyOf('function exportRequiredCols()');
  assert.match(required, /fieldLevel\.requiredColumns/);
  // handler 拦住取消固定项
  assert.match(APP, /if \(exportRequiredCols\(\)\.indexOf\(key\) !== -1\) \{ el\.checked = true; return; \}/, '固定列不可取消');
  // 四份配置：固定 column = 字段名称 / EO / AO / 结果
  Object.keys(CONFIGS).forEach(function (name) {
    assert.deepEqual(CONFIGS[name].dataExport.fieldLevel.requiredColumns, ['fieldName', 'eo', 'ao', 'result'], name + ' 固定列应为 字段名称/EO/AO/结果');
    assert.equal(CONFIGS[name].dataExport.fieldLevel.defaultColumns, undefined, name + ' 不应再保留 defaultColumns');
  });
  assert.deepEqual(SCHEMA.properties.dataExport.properties.fieldLevel.properties.requiredColumns.default, ['fieldName', 'eo', 'ao', 'result'], 'schema 默认值应同步');
});

test('item 级：TradeId / 报告渠道 / 结果固定勾选，其余按 defaultItemColumns 默认', () => {
  const req = bodyOf('function exportRequiredItemCols()');
  assert.match(req, /requiredItemColumns/, '固定列来自 requiredItemColumns');
  const defaults = bodyOf('function exportDefaultItemCols()');
  assert.match(defaults, /defaultItemColumns/, '默认勾选来自 defaultItemColumns');
  assert.match(defaults, /exportRequiredItemCols\(\)/, '固定列一定在默认勾选里');
  // 固定列取消不掉：导出与 UI 都兜一道
  assert.match(bodyOf('function exportItemCols(st)'), /required\.indexOf\(f\[0\]\) !== -1 \|\| st\.itemFields\[f\[0\]\] !== false/, '固定列无论如何都输出');
  assert.match(APP, /if \(exportRequiredItemCols\(\)\.indexOf\(key\) !== -1\) \{ el\.checked = true; return; \}/, '固定 item 列不可取消');
  assert.match(APP, /req \? ' exp-chip-fixed' : ''/, '固定 item 列应有固定样式');
  assert.match(APP, /\(req \? ' disabled' : ''\)/, '固定 item 列复选框应 disabled');
  // 四份配置 + schema：固定三列 / 默认八列
  const REQ = ['tradeId', 'reportChannel', 'result'];
  const DEF = ['tradeId', 'reportChannel', 'result', 'fieldTotal', 'fieldPassed', 'fieldFailed', 'passRate'];
  Object.keys(CONFIGS).forEach(function (name) {
    assert.deepEqual(CONFIGS[name].dataExport.requiredItemColumns, REQ, name + ' 固定 item 列应为 TradeId/报告渠道/结果');
    assert.deepEqual(CONFIGS[name].dataExport.defaultItemColumns, DEF, name + ' 默认勾选应为固定三列 + 统计五列');
    assert.equal(CONFIGS[name].dataExport.itemFields.productCategory, true, name + ' 产品类列应可选');
  });
  assert.deepEqual(SCHEMA.properties.dataExport.properties.requiredItemColumns.default, REQ, 'schema 固定列默认值应同步');
  assert.deepEqual(SCHEMA.properties.dataExport.properties.defaultItemColumns.default, DEF, 'schema 默认勾选应同步');
  assert.match(SCHEMA.properties.dataExport.properties.itemFields.description, /productCategory/, 'schema 列键说明应含产品类');
  // 默认状态：固定列必为 true，非默认列为 false
  const dflt = bodyOf('function exportDefaultState()');
  assert.match(dflt, /itemRequired\.indexOf\(f\[0\]\) !== -1\) \{ itemFields\[f\[0\]\] = true; return; \}/, '固定列默认必然勾选');
  assert.match(dflt, /: itemDefaults\.indexOf\(f\[0\]\) !== -1;/, '其余列取 defaultItemColumns');
});

test('预览与执行：sheet 数超阈值提示改用 CSV，超硬上限禁止导出；结果给目录与文件', () => {
  const step2 = bodyOf('function expStep2HTML(st)');
  assert.match(step2, /exportTooManySheets/, '超硬上限应提示（并禁止）');
  assert.match(step2, /exportManySheets/, '超提示阈值应建议改用 CSV');
  assert.match(step2, /exportUnmatched/, '未命中 id 应在预览里列出');
  assert.match(step2, /exportNoItems/, '空范围应提示');
  const render = bodyOf('const render = function ()');
  assert.match(render, /const tooMany = st\.step === 2 && st\.format === 'xlsx' && st\.payload && st\.payload\.meta\.sheetCount > st\.payload\.meta\.maxSheets;/, '超过硬上限时下一步禁用');
  assert.match(render, /next\.disabled = !!\(noItems \|\| needIds \|\| tooMany \|\| badDir\);/, '空范围 / 缺 id / 超上限 / 目录非法都应禁用');
  assert.match(render, /const foot = backdrop\.querySelector\('\.modal-foot'\);/, '结果面板隐藏底部按钮行');
  assert.match(render, /if \(foot\) foot\.hidden = st\.step === 3;/, '第 3 步隐藏 footer');
  const step3 = bodyOf('function expStep3HTML(st)');
  assert.match(step3, /id="expBar"/, '执行中应有进度条');
  // 进度交互：百分比 + 当前阶段 + 用时 + 四个子阶段
  assert.match(step3, /id="expPct"/, '进度应显示百分比');
  assert.match(step3, /class="exp-spin"/, '应有旋转指示器');
  assert.match(step3, /id="expElapsed"/, '应显示已用时');
  assert.match(step3, /class="exp-substeps"/, '应有子阶段（准备 / 生成 / 写入 / 完成）');
  assert.match(APP, /function expRunStageIndex\(p\)/, '子阶段由进度百分比推导');
  assert.match(APP, /const minBusy = 600;/, '进度至少展示 600ms，避免一闪而过');
  assert.match(APP, /const rest = minBusy - \(Date.now\(\) - t0\);/, '数据量小时进度条走满后再切结果');
  // 失败也要等够 minBusy：服务没起 / 秒回 500 时错误瞬间返回，不能让进度条闪一下就跳失败面板
  const runFn = bodyOf('const runExport = async function ()');
  const errIdx = runFn.indexOf('st.error = exportErrText(e);');
  const restIdx = runFn.indexOf('const rest = minBusy - (Date.now() - t0);');
  assert.ok(errIdx > 0, 'runExport 里要捕获错误并转成可读文案');
  assert.ok(restIdx > errIdx, '成功与失败共用同一段「至少展示 minBusy」的等待');
  assert.match(APP, /const startRunClock = function \(\)/, '运行时长计时器');
  assert.match(step3, /exportDoneTotal/, '完成后应有文件数 + 总大小');
  assert.match(step3, /class="exp-filelist"/, '完成后文件应为清单（而不是逗号拼接）');
  assert.match(step3, /class="exp-file exp-file-head"/, '清单要有表头');
  assert.match(step3, /const head = files\.slice\(0, 8\);/, '最多只列前 8 个文件');
  assert.match(step3, /class="exp-file-more" title=/, '超过 8 个只给一个省略号');
  assert.match(step3, /class="exp-done-banner"/, '顶部成功横幅（标题 + 摘要 + 打开目录）');
  // 输出路径：能点「在资源管理器中打开」时不重复展示；revealPath 关闭时必须给出来（否则点了也没反应）
  assert.match(step3, /\(revealOn \? '' : '<div class="exp-done-path"/, '仅在无法打开目录时展示输出路径');
  assert.equal(/exp-done-stats/.test(step3), false, '不再有统计块（数字已在横幅摘要里）');
  assert.equal(/exp-block-label/.test(step3), false, '不再有「输出目录 / 文件」小标题');
  assert.equal(/exp-done-actions/.test(step3), false, '结果面板底部不再放按钮行');
  assert.equal(/exportAgain/.test(step3), false, '不再有「再次导出」');
  assert.match(step3, /class="exp-file-nm"/, '每个文件一行，名称不截断（省略号）');
  assert.match(step3, /class="exp-file-sz"/, '每个文件显示大小');
  assert.match(step3, /exportSize\(/, '应使用统一的体积格式化');
  assert.equal(/data-copy=/.test(step3), false, '输出路径已不在结果面板里（预览中已展示）');
  assert.match(step3, /data-exp-open/, '应有打开目录按钮');
  // 失败面板：红色横幅（标题 + 说明）+ 原始信息 + 返回上一步 / 重试
  assert.match(step3, /class="exp-fail"/, '失败时有专门的面板');
  assert.match(step3, /exportErrTitle/, '失败标题走 i18n');
  assert.match(step3, /class="exp-fail-msg"><code>/, '原始错误信息要展示出来');
  assert.match(step3, /data-exp-back/, '失败后可返回上一步改设置');
  assert.match(APP, /if \(tgt\.hasAttribute\('data-exp-back'\)\)/, '返回上一步的处理');
  assert.match(APP, /function exportErrText\(e\)/, '网络类错误要换成可读文案');
  assert.match(APP, /exportErrNetwork/, '连不上服务时给出提示');
  // 导出进行中：其它操作都要被挡住（遮罩挡鼠标 / 全局快捷键看 .modal-backdrop / ESC 与 Tab 额外锁窗）
  assert.match(APP, /backdrop\.setAttribute\('data-exp-busy', st\.busy \? '1' : '0'\)/, '进行中给弹窗打锁定标记');
  const escGuard = APP.indexOf("if (document.querySelector('.exp-backdrop[data-exp-busy=\"1\"]')) return;");
  const escCloseModal = APP.indexOf("if (document.querySelector('.modal-backdrop')) { closeModal(); return; }");
  assert.ok(escGuard > 0, 'ESC 要判断「导出进行中」');
  assert.ok(escCloseModal > 0 && escGuard < escCloseModal, 'ESC 的 busy 判断必须排在 closeModal 之前（否则照样关窗）');
  assert.match(APP, /const onExpBusyKey = function \(e\)/, '进行中键盘锁定监听（挂在 document 上，焦点在 body 时也能收到）');
  assert.match(APP, /if \(!st\.busy \|\| e\.key !== 'Tab'\) return;/, '进行中拦截 Tab');
  assert.match(APP, /focusables\[\(i \+ step \+ focusables\.length\) % focusables\.length\]\.focus\(\)/, '进行中 Tab 焦点锁在弹窗内');
  assert.match(HTML, /\.exp-backdrop\[data-exp-busy="1"\] \.modal-close \{ opacity: \.35; cursor: default; \}/, '进行中 ✕ 视觉弱化（点了也不关）');
  assert.match(APP, /if \(document\.querySelector\('\.modal-backdrop'\)\) return;/, '弹窗打开时全局快捷键不生效');
  // 预览页：不再有数字卡，计数下放到各自的卡片里（两列详情：左：列名清单 + 目录；右：产物信息 + 清单）
  const step2b = bodyOf('function expStep2HTML(st)');
  assert.equal(/exp-sum/.test(step2b), false, '不再有独立数字卡');
  assert.equal(/exportPreviewNote/.test(step2b), false, '底部说明文字已移除');
  assert.match(step2b, /exportPreviewItemCount/, 'Item 数下放到「导出范围」行');
  assert.match(step2b, /exportPreviewFieldRowsInline/, '明细行数下放到字段级卡片');
  assert.equal(/exportPreviewItemCols|exportPreviewDetailCols/.test(step2b), false, '卡片头部不再重复列标记');
  assert.match(step2b, /exportPreviewColsInline/, '列数显示在底行');
  assert.match(step2b, /class="exp-prev"/, '预览详情为两列布局');
  assert.match(step2b, /class="exp-prev-tags"/, '列名以标签形式逐列列出');
  assert.match(step2b, /m\.itemColTitles/, '左侧列出 item 级列名');
  assert.match(step2b, /m\.fieldColTitles/, '左侧列出明细列名');
  assert.match(step2b, /exportPreviewFormatXlsx/, '产物信息应含 Excel 格式说明');
  assert.match(step2b, /exportPreviewFormatCsv/, '产物信息应含 CSV 格式说明');
  assert.match(step2b, /exportPreviewIdsLine/, '指定 id 时应给命中数');
  assert.match(step2b, /exportPreviewFieldScope/, '字段级应给导出字段范围');
  assert.match(step2b, /exportPreviewOutput/, '产物信息应含输出目录');
  // meta 要带齐预览需要的信息（列名 / 命中数 / 输出目录 / 字段范围）
  const meta = bodyOf('function buildExportPayload(st, onProgress)');
  ['range: st.range', 'matchBy: st.matchBy', 'matchedIds:', 'itemColTitles:', 'fieldColTitles:',
    'fieldNameTotal:', 'fieldNameCount:', 'outputDir:'].forEach(function (k) {
    assert.ok(meta.includes(k), 'meta 应包含 ' + k);
  });
  // 四个阶段文案
  ['exportStagePrepare', 'exportStageLoad', 'exportStageBuild', 'exportStageWrite', 'exportStageDone'].forEach(function (k) {
    assert.match(APP, new RegExp("t\\('" + k + "'\\)"), '执行阶段应使用 ' + k);
  });
});

test('请求：POST /api/export 发送 format/baseName/items/fields，不发送预览统计', () => {
  const run = bodyOf('const runExport = async function ()');
  assert.match(run, /fetch\('\/api\/export', \{/);
  assert.match(run, /body: JSON\.stringify\(\{ format: payload\.format, baseName: payload\.baseName, itemsSheetName: payload\.itemsSheetName, dir: st\.dir \|\| '', items: payload\.items, fields: payload\.fields \}\)/);
  assert.match(run, /data\.ok !== true/, '应校验服务端 ok');
  assert.match(run, /st\.error = /, '失败时应记录错误并给重试入口');
  const payload = bodyOf('function buildExportPayload(st, onProgress)');
  assert.match(payload, /validation_export_/, 'baseName 应带固定前缀');
  assert.match(payload, /replace\(\/\[\\\\\/:\*\\?"<>;|\\s\]\+\/g, '_'\)|replace\(\/\[\\\\\/:\*\\?"<>|\\s\]\+\/g, '_'\)/, '批次名中的非法字符应替换掉');
});

test('后端：/api/export 落盘、baseName 拒绝越界、请求体上限、/api/reveal 允许导出目录', () => {
  assert.match(SERVER, /import \{ writeExportFiles \} from '\.\/lib\/export-writer\.js';/);
  assert.match(SERVER, /if \(url === '\/api\/export'\) \{/);
  assert.match(SERVER, /function handleExportPost\(req, res\)/);
  assert.match(SERVER, /json\(res, 413, \{ ok: false, error: '导出数据过大/);
  // 导出体上限单独取 maxRequestBytes（通用写入接口仍是 256 KB）；读 body 用增量字节数，不是 O(n²)
  assert.match(SERVER, /function exportBodyLimit\(\)/, '应有导出专用的体积上限');
  assert.match(SERVER, /url === '\/api\/export' \? exportBodyLimit\(\) : 0/, '/api/export 单独放行');
  assert.match(SERVER, /len \+= Buffer\.isBuffer\(c\) \? c\.length/, 'body 只累加本块字节数');
  assert.match(SERVER, /const baseName = safeBaseName\(data\.baseName\);/, 'baseName 必须过白名单校验');
  const safe = bodyIn(SERVER, 'function safeBaseName(name)');
  assert.match(safe, /s\.indexOf\('\.\.'\) !== -1/, '应拒绝 .. 片段');
  assert.match(safe, /\/\[\\\\\/\]\/\.test\(s\)/, '应拒绝路径分隔符');
  assert.match(SERVER, /const exportRoot = resolveExportDir\(''\);/, 'reveal 应把导出根加入白名单');
  // 写盘器
  assert.match(WRITER, /export function writeExportFiles/);
  assert.match(WRITER, /uFEFF/, 'CSV 应带 UTF-8 BOM（Excel 直接可读）');
  assert.match(WRITER, /items\.csv/, 'CSV 模式应写 items.csv');
  assert.match(WRITER, /fields_/, 'CSV 模式应写每个 item 的字段明细');
  assert.match(WRITER, /\.xlsx/, 'Excel 模式应写单个 xlsx');
  // 预览的「文件清单 / 工作表清单」必须与落盘同名：前端也要用同一套清洗 + 重名后缀规则
  assert.match(APP, /function exportSheetName\(raw, used\)/, '前端应有与 writer 一致的 sheetName 实现');
  assert.match(APP, /const itemsSheetName = exportSheetName\(t\('exportItemsSheet'\)\)/, 'items sheet 名也要清洗');
  assert.match(APP, /fields\.map\(function \(f\) \{ return exportSheetName\(f\.sheet, nameUsed\); \}\)/, '预览里的 sheet/file 名按同一规则生成');
  assert.match(APP, /sheetNames: sheetNames,/, '预览清单用清洗后的名字');
  // 体积：本地简单估算（不走服务端），且刻意上浮
  assert.match(APP, /function exportCsvRowBytes\(cells\)/, '应有一行 CSV 字节估算');
  assert.match(APP, /const EXP_XLSX_RATIO = 0\.45;/, 'xlsx 用上浮系数换算');
  assert.match(APP, /EXP_XLSX_SHEET_BYTES/, 'xlsx 还要算每个 sheet 的固定开销');
  assert.match(APP, /dataBytes: Math\.round\(/, '预览的数据量由本地累加得出');
  assert.ok(APP.indexOf('dryRun') === -1, '不应再向服务端要 dryRun');
  assert.ok(APP.indexOf('sizeBytes') === -1, '不应再保留异步体积状态');
  // CSV 侧：同名不覆盖（文件数 = 报告数 = 磁盘数）
  assert.match(WRITER, /const used = new Set\(\);\s*\n\s*\(o\.fields \|\| \[\]\)\.forEach/, 'CSV 字段文件名共享一个 used 集合');
});

test('sheet 名规则：前端 exportSheetName 与 lib/export-writer.js 的 sheetName 逐字一致（预览清单 = 落盘文件名）', () => {
  const src = bodyOf('function exportSheetName(raw, used)');
  const front = new Function('EXPORT_WIN_RESERVED', 'return ' + src)(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i);
  const cases = ['T-20240814-1001', 'a<>b"c|d', 'con', 'lpt9', 'x. ', "'q'", 'a\u0001b', '', '   ',
    'x'.repeat(40), 'a[b]:c*d?e/f\\g', 'T-1', 'T-1', 'trail  '];
  const frontSeen = new Set();
  const writerSeen = new Set();
  cases.forEach((c, i) => {
    assert.equal(front(c, frontSeen), writerSheetName(c, writerSeen), '第 ' + i + ' 个不一致：' + JSON.stringify(c));
  });
  assert.equal(Array.from(frontSeen).join('|'), Array.from(writerSeen).join('|'), '去重后的集合也一致');
});

test('打开目录：revealPath 关闭时不渲染按钮但给出路径；失败 / 会话隔离 / 远程访问都有可见提示', () => {
  const done = bodyOf('function expStep3HTML(st)');
  assert.match(done, /const revealOn = !!APP_FEATURES\.revealPath;/, '按钮显隐跟随 features.revealPath');
  assert.match(done, /\(revealOn \? '<button type="button" class="tool-btn primary exp-done-open" data-exp-open>/, '未开启时不渲染按钮（避免点了只得 403）');
  assert.match(done, /id="expDoneNote"/, '结果面板内要有提示行（第 3 步 footer 是隐藏的，写那里用户看不见）');
  assert.match(done, /exportOpenDirOff/, '未开启时直接说明原因');
  // 提示必须同时写到结果面板，而不是只写隐藏的 footer
  assert.match(APP, /const done = document\.getElementById\('expDoneNote'\);/, 'setExportNote 同步写结果面板');
  assert.match(APP, /if \(j\.session === 'services'\) setExportNote\(tgt, t\('exportOpenSession0'\)\);/, '会话隔离（Windows 服务）提示');
  assert.match(APP, /else if \(j\.remote === true\) setExportNote\(tgt, t\('exportOpenRemote'\)\);/, '远程访问提示');
  assert.match(APP, /j\.code === 'disabled'/, '403 disabled 走专门文案');
  // 服务端：会话类型 / 是否本机访问 / Windows 路径大小写不敏感 / 可判别 code
  assert.match(SERVER, /isNonInteractiveSession\(process\.platform, process\.env\)/, '服务端上报会话类型');
  assert.match(SERVER, /const remote = !isLocalRequest\(req\);/, '服务端判断是否本机访问');
  assert.match(SERVER, /function isLocalRequest\(req\)/, '应有本机访问判断');
  assert.match(SERVER, /process\.platform === 'win32' \? String\(p\)\.toLowerCase\(\)/, 'Windows 白名单比较大小写不敏感');
  assert.match(SERVER, /code: 'disabled'/, '未开启时给出可判别 code');
  // 文案三语齐全
  ['exportOpenDirOff', 'exportOpenRemote', 'exportOpenSession0'].forEach(function (k) {
    LANGS.forEach(function (lang) { assert.equal(typeof I18N[lang][k], 'string', lang + ' 缺 ' + k); });
  });
  // 本地部署 / 本地运行：四份配置都显式开启「打开目录」（含 prod），否则导出后按钮根本不出现
  Object.keys(CONFIGS).forEach(function (name) {
    assert.equal(CONFIGS[name].features.revealPath, true, name + ' 应显式开启 features.revealPath');
  });
  assert.equal(SCHEMA.properties.features.properties.revealPath.description.indexOf('默认 true') !== -1, true, 'schema 说明应写明四份配置默认 true');
});

test('布局：选项分 ① 格式与范围 / ② 导出内容，Item 级与字段级视觉区隔', () => {
  const step1 = bodyOf('function expStep1HTML(st)');
  // 一级分区：两段，各带编号标题
  assert.match(step1, /expGroupHeadHTML\('①', t\('exportGroupBasic'\)\)/, '第一段应为「导出格式与范围」');
  assert.match(step1, /expGroupHeadHTML\('②', t\('exportGroupContent'\)\)/, '第二段应为「导出内容」');
  assert.equal((step1.match(/class="exp-col /g) || []).length, 2, '只应有两欄');
  assert.match(step1, /exp-col exp-col-left/, '左欄放格式与范围');
  assert.match(step1, /exp-col exp-col-right/, '右欄放导出内容');
  // 格式 / 范围均在左欄；范围卡内含指定 id 面板（紧随其后）
  assert.match(step1, /expGroupHeadHTML\('①', t\('exportGroupBasic'\)\) \+\s*'<div class="exp-card">'/, '① 标题后接格式卡');
  assert.match(step1, /class="exp-ids"/, '指定包含/排除的 id 输入应内嵌在范围卡内');
  // 不再提供「测试」按钮：未命中的 id 在下一步预览里已经逐条列出
  assert.equal(/data-exp-test-ids|expIdsMsg|exportIdsTest/.test(step1 + APP), false, '已彻底移除 id 测试功能');
  assert.equal(/\+ \+/.test(APP), false, '不应留下 `+ +` 这类拼接错误（会把字符串变 NaN）');
  assert.match(step1, /t\('exportMatchBy'\)/, 'id 面板应有匹配方式小标题');
  // Item 级：chip 网格 + 计数 + 全选/清空 + 独立徽标
  assert.match(step1, /class="exp-card exp-card-item"/, 'Item 级应有独立卡片');
  assert.match(step1, /class="exp-chip/, 'Item 级列应为 chip');
  // Item 级 chip 可拖拽，导出按拖拽后的顺序
  assert.match(step1, /data-exp-drag="item" data-key=/, 'Item 级 chip 应可拖拽排序');
  assert.match(bodyOf('function exportItemOrder(st)'), /st && st\.itemOrder/, 'Item 级顺序来自拖拽结果');
  assert.match(APP, /const moveChip = function \(kind, fromKey, toKey, after\)/, '应有 chip 拖拽重排');
  assert.match(APP, /moveChip\(info\.kind, info\.key, toKey, chipAfter\(chip, e\)\)/, 'drop 应调重排');
  assert.match(APP, /itemOrder: st\.itemOrder, fieldColOrder: st\.fieldColOrder/, '列顺序应记住');
  assert.equal(/expItemCount|expCountText/.test(step1), false, 'Item 级不再显示「已选 n/m」计数');
  assert.equal(/data-exp-items-all|data-exp-items-none/.test(step1), false, 'Item 级不再提供全选 / 清空');
  assert.match(step1, /t\('exportLevelItem'\)/, 'Item 级应有层级徽标');
  // 字段级：独立卡片（带 on 态）+ 开关，与 Item 级区分
  assert.match(step1, /'<div class="exp-card exp-card-field' \+ \(st\.fieldLevel \? ' on' : ''\)/, '字段级卡片应带开关状态类');
  assert.match(step1, /t\('exportLevelField'\)/, '字段级应有层级徽标');
  assert.match(step1, /class="exp-switch"/, '字段级用开关而不是普通勾选框');
  assert.equal(/exportFieldLevelTitle|exportItemLevelTitle/.test(APP), false, '不再显示卡片副标题（只留层级徽标）');
  // 说明文字一律不渲染（界面靠标签 + 选项名自解释）
  const step1Hints = Array.from(step1.matchAll(/exp-hint|exp-card-note|exp-picked-note|exp-pick2-note/g)).map((m) => m[0]);
  assert.deepEqual(step1Hints, [], '第一步不再有说明文字');
  assert.equal(/exportColsPickNote|exportPickedNote/.test(APP), false, '已删除的提示文案不应残留');
  assert.equal((bodyOf('function expColChecksHTML(st)').match(/exp-pick2-note/g) || []).length, 0, '明细列不再带说明');
});

test('布局：CSS 定义了分区 / 卡片 / chip / 字段级强调 / 开关', () => {
  ['exp-layout', 'exp-col', 'exp-group-head', 'exp-card', 'exp-chip\\.on', 'exp-switch-track', 'exp-badge-field', 'exp-pick-num', 'exp-resize'].forEach(function (sel) {
    assert.match(HTML, new RegExp('\\.' + sel), 'CSS 应包含 .' + sel);
  });
  // 左/右两栅：左侧格式与范围窄、右侧导出内容宽；窄屏单列回退
  assert.match(HTML, /\.exp-layout \{[^}]*grid-template-columns: minmax\(268px, 296px\) minmax\(0, 1fr\)/, '两栏布局（左窄 / 右宽）');
  assert.match(HTML, /@media \(max-width: 880px\) \{\s*\.exp-layout \{ grid-template-columns: 1fr; \}/, '窄屏应回落单列');
  // 字段级卡片不改变描边 / 底色（与 Item 级一致），开启态只靠开关与角标表达
  assert.equal(/\.exp-card-field\.on \{/.test(HTML), false, '字段级卡片不应有单独的边框/底色样式');
});

test('文案：向导用到的 export* 键三语齐全（无缺失、无死键）', () => {
  const used = new Set();
  Array.from(APP.matchAll(/t\('(export[A-Za-z]+)'\)/g)).forEach((m) => used.add(m[1]));
  assert.ok(used.size > 40, '向导至少用到 40 个文案键，实际 ' + used.size);
  LANGS.forEach(function (lang) {
    const keys = Object.keys(I18N[lang]).filter((k) => /^export[A-Za-z]+$/.test(k));
    assert.deepEqual(keys.sort(), Object.keys(I18N['zh-CN']).filter((k) => /^export[A-Za-z]+$/.test(k)).sort(), lang + ' 的 export* 键应与 zh-CN 一一对应');
    used.forEach(function (k) {
      assert.equal(typeof I18N[lang][k], 'string', lang + ' 缺少 ' + k);
    });
  });
  // 占位符必须三语一致（{n} / {list} / {max} / {msg}）
  ['exportUnmatched', 'exportTooManySheets', 'exportManySheets', 'exportPreviewFormatCsv', 'exportPreviewFormatXlsx', 'exportPreviewIdsLine', 'exportPreviewFieldScope'].forEach(function (k) {
    const ph = (s) => Array.from(s.matchAll(/\{(\w+)\}/g)).map((m) => m[1]).sort().join(',');
    LANGS.forEach(function (lang) {
      assert.equal(ph(I18N[lang][k]), ph(I18N['zh-CN'][k]), lang + '.' + k + ' 的占位符应与 zh-CN 一致');
    });
  });
});

test('字段级：卡片下边框可拖动调整字段列表高度（双击复位，高度记在偏好里）', () => {
  assert.match(APP, /const EXP_PICK_H_DEF = 150;/, '默认高度 150px');
  assert.match(APP, /const EXP_PICK_H_MIN = 90;/, '应有下限');
  assert.match(APP, /const EXP_PICK_H_MAX = 380;/, '应有上限');
  const clamp = bodyOf('function exportClampPickH(px)');
  assert.match(clamp, /Math\.max\(EXP_PICK_H_MIN, Math\.min\(EXP_PICK_H_MAX, n\)\)/, '应夹在上下限之间');
  assert.match(clamp, /if \(!isFinite\(n\)\) return EXP_PICK_H_DEF;/, '非法值回落默认高度');
  const picker = bodyOf('function expFieldsPickHTML(st)');
  assert.match(picker, /const pickH = exportPickApplied\(st\);/, '高度取自状态（用户高度 + 对齐补高）');
  assert.match(picker, /'<div class="exp-chiplist" data-exp-chiplist' \+ listStyle/, '待选列表用可调高度');
  assert.match(picker, /data-exp-rows="names"' \+ listStyle/, '已选列表用可调高度');
  assert.match(picker, /class="exp-resize" data-exp-resize="pick"/, '卡片下边框应有拖动手柄');
  assert.match(picker, /exportResizeHint/, '手柄应带操作提示');
  // 拖动：pointerdown 记起点 → pointermove 按垂直位移改高度 → 松手存偏好
  assert.match(APP, /backdrop\.addEventListener\('pointerdown'/, '应有 pointerdown');
  assert.match(APP, /handle\.setPointerCapture\(e\.pointerId\)/, '应捕获指针（拖出卡片也能继续）');
  assert.match(APP, /startH: exportPickHeight\(st\),/, '记下拖前高度');
  assert.match(APP, /exportClampPickH\(resizeInfo\.startH \+ \(e\.clientY - resizeInfo\.startY\)\)/, '按垂直位移调整并夹紧');
  assert.match(APP, /resizeInfo\.lists\.forEach\(function \(n\) \{ n\.style\.height = h; \}\)/, '拖动时就地改高度（不重建 DOM）');
  assert.match(APP, /backdrop\.addEventListener\('pointerup', endResize\)/, '松手结束拖动');
  assert.match(APP, /pickH: exportPickHeight\(st\),/, '高度写进本地偏好');
  assert.match(bodyOf('function exportDefaultState()'), /pickH: exportPickHeight\(\{ pickH: prefs\.pickH \}\)/, '重新打开时恢复上次高度');
  assert.match(APP, /st\.pickH = EXP_PICK_H_DEF;/, '双击手柄复位');
  assert.match(APP, /e\.target\.closest\('\[data-exp-resize\]'\)/, '双击手柄应被识别');
  // CSS：抓手样式 + 拖动中高亮
  assert.match(HTML, /\.exp-resize \{[^}]*cursor: ns-resize/, '手柄用 ns-resize 光标');
  assert.match(HTML, /\.exp-resize::before/, '手柄应有抓条');
  assert.match(HTML, /\.exp-card-field\.resizing \.exp-resize::before/, '拖动中应高亮');
});

test('字段级：切换导出范围时卡片底部自动对齐左栏底部（补高不写进偏好）', () => {
  const applied = bodyOf('function exportPickApplied(st)');
  assert.match(applied, /exportPickHeight\(st\) \+ \(st && st\.pickFit \? st\.pickFit : 0\)/, '渲染高度 = 用户高度 + 补高');
  assert.match(applied, /EXP_PICK_H_FIT_MAX/, '补高后仍受上限保护');
  assert.match(bodyOf('function exportDefaultState()'), /pickFit: 0,/, '补高不持久化（每次打开重新算）');
  const fit = bodyOf('const fitFieldCard = function ()');
  assert.match(fit, /st\.pickFit = 0;/, '先归零补高再测');
  assert.match(fit, /querySelector\('\.exp-col-left'\)/, '测左栏');
  assert.match(fit, /querySelector\('\.exp-col-right'\)/, '测右栏');
  assert.match(fit, /left\.getBoundingClientRect\(\)\.bottom - right\.getBoundingClientRect\(\)\.bottom/, '按两栏底部差值对齐');
  assert.match(fit, /if \(diff <= 0\) break;/, '左栏更高时才继续补高');
  assert.match(fit, /if \(!left \|\| !right \|\| st\.step !== 1 \|\| !st\.fieldLevel\) return;/, '只在第一步且有字段级时对齐');
  // 触发点：打开向导 / 切范围 / 开关字段级 / 回到第一步
  assert.match(APP, /if \(el\.name === 'expRange'\) \{ st\.range = el\.value; renderAll\(\); fitFieldCard\(\); return; \}/, '切换范围后对齐');
  assert.match(APP, /st\.fieldLevel = !!el\.checked; saveExportPrefs\(st\); renderAll\(\); fitFieldCard\(\);/, '开关字段级后对齐');
  assert.match(APP, /st\.step -= 1; renderAll\(\); fitFieldCard\(\);/, '回到第一步时对齐');
  assert.match(APP, /\r?\n {6}fitFieldCard\(\);/, '打开向导时先对齐一次');
  // 拖动不抹掉对齐：改的是用户设定高度，补高保持
  assert.match(APP, /st\.pickH = exportClampPickH\(resizeInfo\.startH \+ \(e\.clientY - resizeInfo\.startY\)\);/, '拖动改用户设定高度');
  assert.match(APP, /const h = exportPickApplied\(st\) \+ 'px';/, '拖动时叠加补高');
});

test('预览：左下角自定义导出目录（输入 + 目录选择 + 恢复默认，默认仍是 exports）', () => {
  // 校验函数：非法字符 / .. / 不允许时的绝对路径
  const check = bodyOf('function exportDirCheck(dir, allowAbs)');
  assert.match(check, /return 'bad';/, '非法片段应返回 bad');
  assert.match(check, /return 'abs';/, '不允许的绝对路径应返回 abs');
  assert.ok(check.indexOf('A-Za-z') !== -1, '应识别盘符绝对路径');
  // 绝对路径也要查非法字符（盘符自己的 ':' 除外），否则手输 C:/a:b 会静默通过
  assert.match(check, /const rest = s\.replace\(\/\^\[A-Za-z\]:\/, ''\)/, '绝对路径从盘符后开始校验');
  assert.match(check, /\[\\u0000-\\u001F<>:"\|\?\*\]/, '绝对路径仍要拦 Windows 非法字符');
  const label = bodyOf('function exportDirLabel(st)');
  assert.match(label, /cfg\.output\.dir \|\| 'exports'/, '默认仍是 exports');
  assert.match(label, /exportPreviewOutputDefault/, '未配置时显示「默认目录」文案');
  // 预览面板里的控件
  const step2 = bodyOf('function expStep2HTML(st)');
  assert.match(step2, /data-exp-dir'/, '应有目录输入框');
  // 不再提供「选择目录」：浏览器拿不到所选文件夹的绝对路径，选了也只能当子目录，反而误导
  assert.equal(/data-exp-dir-pick/.test(step2), false, '不应再有「选择目录」按钮');
  assert.equal(/webkitdirectory/.test(step2), false, '不应再有原生目录选择 input');
  assert.equal(/showDirectoryPicker/.test(APP), false, '不再调用 showDirectoryPicker');
  // 绝对路径：问服务端要导出根（/api/export/dir），预览里显示绝对路径 + 省略号 + hover 全量
  assert.match(SERVER, /url === '\/api\/export\/dir'/, '服务端应提供 GET /api/export/dir');
  assert.match(SERVER, /root: root \? root\.split\(path\.sep\)\.join\('\/'\) : ''/, '返回绝对导出根');
  assert.match(APP, /function ensureExportRoot\(\)/, '前端懒加载导出根');
  assert.match(APP, /fetch\('\/api\/export\/dir'\)/, '调用 /api/export/dir');
  const abs = bodyOf('function exportDirAbs(st)');
  assert.match(abs, /EXPORT_DIR_ROOT/, '绝对路径基于导出根拼接');
  assert.match(bodyOf('function exportDirLabel(st)'), /const abs = exportDirAbs\(st\);/, '目录文案优先用绝对路径');
  assert.match(APP, /ensureExportRoot\(\)\.then\(function \(\) \{ if \(st\.step === 2\) renderAll\(\); \}\)/, '进预览时拿到根后重绘');
  // 根拿不到（接口刚重启 / 请求失败）时要能自愈：不缓存空结果，渲染与目录联动都会补问一次
  assert.match(APP, /let EXPORT_DIR_ROOT_REQ = null;/, '在途请求去重');
  assert.match(APP, /if \(EXPORT_DIR_ROOT_REQ\) return EXPORT_DIR_ROOT_REQ;/, '并发去重');
  assert.match(APP, /if \(st\.step === 2 && !EXPORT_DIR_ROOT\)/, '预览渲染时补问导出根');
  assert.match(APP, /ensureExportRoot\(\)\.then\(function \(root\) \{ if \(root\) syncDirUI\(\); \}\);/, '拿到根后只刷新目录文案');
  assert.match(step2, /class="mono exp-path" id="expOutDir" title=/, '输出目录用省略号 + title 显示完整路径');
  assert.equal(/expDirAbs|exportDirAbsLine|exportDirCustom/.test(step2), false, '目录卡片不再重复显示绝对路径/已自定义标签');
  assert.match(APP, /out\.title = exportDirLabel\(st\);/, '同步更新 hover 提示');
  // CSS：路径单行 + 省略号
  assert.match(HTML, /\.exp-kv b\.exp-path \{[^}]*word-break: break-all/, '输出目录长路径应自动换行显示完整内容');
  assert.match(step2, /data-exp-dir-reset/, '应有「恢复默认」按钮');
  assert.equal(/data-exp-dir-file/.test(step2), false, '不应再有原生目录选择 input');
  assert.match(step2, /id="expOutDir"/, '「输出目录」行可在输入时就地更新');
  assert.match(step2, /exportDirWarnBad|exportDirWarnAbs/, '非法目录应给出提示');
  // 交互：输入 / 选目录 / 恢复默认都不重建面板
  assert.match(APP, /if \(e\.target\.hasAttribute\('data-exp-dir'\)\) \{ st\.dir = e\.target\.value\.trim\(\); syncDirUI\(\); \}/, '输入即写回状态');
  // 选目录那套（showDirectoryPicker / webkitdirectory）已删：拿不到绝对路径，选了等于没选
  assert.match(APP, /if \(tgt\.hasAttribute\('data-exp-dir-reset'\)\) \{ st\.dir = ''; syncDirUI\(\); return; \}/, '恢复默认清空');
  // 非法目录不让开始导出
  assert.match(APP, /const local = exportDirCheck\(st\.dir, exportCfg\(\)\.output\.allowAbsolutePath === true\);/, '开始导出前先校验目录');
  assert.match(APP, /if \(local \|\| st\.dirPolicy\) \{/, '本地或服务端校验失败都不写盘');
  // 服务端新增的两种拒绝：盘符不存在 / 路径片段非法字符
  assert.match(APP, /if \(reason === 'noDrive'\) return t\('exportDirErrNoDrive'\)\.replace\('\{root\}', root \|\| ''\);/, '盘符不存在要有提示');
  assert.match(APP, /dirPolicyText\(j\.reason, j\.reasonText, j\.reasonRoot\)/, '把盘符传给文案');
  assert.match(SERVER, /code: 'noDrive'/, '服务端要识別不存在的盘符');
  assert.match(SERVER, /if \(root && !fs\.existsSync\(root\)\)/, '盘符存在性检查');
  assert.match(SERVER, /code: 'invalid', error: '路径包含非法字符/, '服务端也要拦非法字符');
  // 目录不持久化（每次向导默认 exports）
  assert.match(bodyOf('function exportDefaultState()'), /dir: '',/, '目录默认空 = 默认目录');
  assert.equal(/dir: st\.dir/.test(bodyOf('function saveExportPrefs(st)')), false, '目录不写进偏好');
  // CSS：输入框 / 选择按钮 / 非法态
  assert.match(HTML, /\.exp-dirpick-input/, '输入框样式');
  assert.match(HTML, /\.exp-dirpick-btn/, '按钮样式');
  assert.match(HTML, /\.exp-dirpick-input\.bad/, '非法态样式');
  // 左侧字段名不换行、不参与挤压
  assert.match(HTML, /\.exp-kv > span \{[^}]*white-space: nowrap/, 'kv 左侧字段名固定单行');
  assert.match(HTML, /\.exp-kv > span \{[^}]*flex: 0 0 auto/, 'kv 左侧字段名不被挤压');
});

test('配置优先：配置关掉的格式 / 范围，本地偏好与默认值都选不中（单 / 多批次同源）', () => {
  const exp = bodyOf('function exportDefaultState()');
  assert.match(exp, /format: exportAllowedFormat\(cfg, prefs\.format === 'csv' \? 'csv' : cfg\.defaultFormat\)/,
    '格式：偏好/默认值都要先过配置');
  assert.match(exp, /range: exportAllowedRange\(cfg, \(EXPORT_SCOPE && cfg\.defaultRange === 'filtered'\) \? 'batch' : cfg\.defaultRange\)/,
    '范围：多批次仅把 filtered 换成 batch，其余同源');
  const factory = new Function([
    bodyOf('function exportAllowedFormat(cfg, want)'),
    bodyOf('function exportAllowedRange(cfg, want)'),
    'return { f: exportAllowedFormat, r: exportAllowedRange };',
  ].join('\n'));
  const { f, r } = factory();
  const cfg = {
    formats: { csv: false, xlsx: true }, defaultFormat: 'csv',
    ranges: { batch: false, include: true, exclude: false, filtered: false }, defaultRange: 'filtered',
  };
  assert.equal(f(cfg, 'csv'), 'xlsx', 'csv 被配置关掉 → 回退到可用的 xlsx');
  assert.equal(f({ formats: {}, defaultFormat: 'xlsx' }, 'csv'), 'csv', '配置没关这项 → 用户偏好照旧生效');
  assert.equal(f({ formats: { csv: false, xlsx: false }, defaultFormat: 'xlsx' }, 'csv'), 'xlsx', '全关时仍给默认格式（不崩）');
  assert.equal(r(cfg, 'filtered'), 'include', '被关掉的范围回退到首个可用项');
  assert.equal(r(cfg, 'batch'), 'include', '默认范围被关掉也一样回退');
  assert.equal(r({ ranges: {}, defaultRange: 'batch' }, 'exclude'), 'exclude', '配置没关就按原样');
});
