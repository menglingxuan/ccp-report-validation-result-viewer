// 「警告」整体开关（features.warnings）回归测试。
//
// 需求：
//   - 顶栏「警告」统计卡 / 滚动迷你摘要的警告项 / 「警告」页签 / 侧栏状态筛选「存在警告」
//     / item 卡片的「N 未确认警告」与警告色进度条 / 字段行的警告圆点 / 健康总览的警告卡与分布表
//     / 「管理忽略配置」的警告页签，全部由同一个开关控制；
//   - prod 默认关、dev / test / config.json 默认开；
//   - 关闭时只影响展示（不动 item.warnings），深链接与残留状态自动回退。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as app from '../public/app.js';
import { buildDataset } from '../lib/sample-data.js';

const T = app.__test;
const LANGS = ['zh-CN', 'zh-HK', 'en'];

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const APP = read('public/app.js');
const I18N = JSON.parse(read('public/i18n.json'));
const SCHEMA = JSON.parse(read('public/config.schema.json'));
const HELP = JSON.parse(read('public/batch-help.json'));
const CONFIG = JSON.parse(read('config.json'));
const CONFIG_DEV = JSON.parse(read('config-dev.json'));
const CONFIG_TEST = JSON.parse(read('config-test.json'));
const CONFIG_PROD = JSON.parse(read('config-prod.json'));
const DOCS_CONFIG = read('docs/CONFIG.md');

test('默认值与配置读取：warnings 走 features 开关，prod 关、其它开', () => {
  assert.match(APP, /warnings: true,\s*\r?\n\s*\/\/[^\n]*\r?\n\s*healthDist: true,/, 'APP_FEATURES 默认应含 warnings: true 与 healthDist: true');
  assert.match(APP, /warnings: flag\('warnings'\)/, '加载配置时应读 features.warnings');
  assert.equal(CONFIG.features.warnings, true, 'config.json 默认开');
  assert.equal(CONFIG_DEV.features.warnings, true, 'dev 默认开');
  assert.equal(CONFIG_TEST.features.warnings, true, 'test 默认开');
  assert.equal(CONFIG_PROD.features.warnings, false, 'prod 默认关');
  assert.equal(SCHEMA.properties.features.properties.warnings.type, 'boolean', 'schema 应声明 warnings');
  const helpText = JSON.stringify(HELP);
  assert.equal((helpText.match(/25 个功能开关|25 個功能開關|25 feature flags/g) || []).length, 3, '三语文案应为 25 个开关');
  assert.equal((helpText.match(/warnings（警告統計|warnings（警告统计|warnings \(warning stats/g) || []).length, 3, '三语文案应列出 warnings');
  assert.equal((helpText.match(/24 个功能开关|24 個功能開關|24 feature flags/g) || []).length, 0, '不应残留 24 个开关');
  assert.match(DOCS_CONFIG, /## 6\. `features`（25 项，布尔）/, 'CONFIG.md 应更新为 25 项');
  assert.match(DOCS_CONFIG, /`warnings`（\*\*警告相关整体开关\*\*/, 'CONFIG.md 应说明 warnings 开关');
  assert.match(DOCS_CONFIG, /\| `features` \| 对象 \| 25 个功能开关 \|/, 'CONFIG.md 功能开关计数应为 25');
});

test('门禁：页签 / 统计 / 筛选 / 圆点 / 健康总览 / 忽略配置都读 warningsEnabled()', () => {
  assert.match(APP, /function warningsEnabled\(\) \{ return APP_FEATURES\.warnings !== false; \}/);
  assert.match(APP, /if \(tab === 'warnings'\) return warningsEnabled\(\);/, 'isTabEnabled 应拦警告页签');
  assert.match(APP, /warnings: warningsEnabled\(\) \? scopeWarnings\(\)/, 'scopeStats 的两处警告计数应受控');
  assert.match(APP, /document\.getElementById\('summary'\)\.innerHTML = cards\.filter\(function \(c\) \{\s*\n\s*return !c\.feature \|\| warningsEnabled\(\);/, '警告统计卡应可整体移除');
  assert.match(APP, /\(warningsEnabled\(\)\s*\n\s*\? '<span class="ms-item">' \+ t\('warnings'\)/, '迷你摘要里的警告项应受控');
  assert.match(APP, /if \(warningsEnabled\(\)\) tabs\.splice\(1, 0, \['warnings'/, '警告页签应受控');
  assert.match(APP, /warnOpt\.hidden = !warnOn;/, '「存在警告」选项应隐藏（hidden）');
  assert.match(APP, /warnOpt\.style\.display = warnOn \? '' : 'none';/, '「存在警告」选项应隐藏（display:none，兼容 Firefox）');
  assert.match(APP, /!warningsEnabled\(\) && state\.itemFilter === 'WARN'/, 'render() 应回退幽灵筛选');
  assert.match(APP, /\(p\.st === 'WARN' && warningsEnabled\(\)\)/, '深链接 st=WARN 应受控');
  assert.match(APP, /if \(kind === 'warnings' && !warningsEnabled\(\)\) return 0;/, '字段警告圆点应受控');
  assert.match(APP, /warningsEnabled\(\) \? card\(t\('warnings'\), h\.warnings, 'warn', t\('healthMsgCountTip'\)\)/, '健康总览警告卡应受控');
  assert.match(APP, /\(\(warningsEnabled\(\) && APP_FEATURES\.healthDist(?: && HEALTH_OPTS\.dist)?\) \? renderHealthAggTable\('warn'/, '健康总览警告分布表应受控');
  assert.match(APP, /return warningsEnabled\(\) \? defs : defs\.filter\(function \(kv\) \{ return kv\[0\] !== 'warn'; \}\);/, '忽略配置窗口的警告页签应受控');
});

test('分布表开关：一个 features.healthDist 同时控制「错误分布」与「警告分布」两张表', () => {
  // 默认值 + 配置读取
  assert.match(APP, /healthDist: true,/, 'APP_FEATURES 默认应含 healthDist: true');
  assert.match(APP, /healthDist: flag\('healthDist'\)/, '加载配置时应读 features.healthDist');
  ['config.json', 'config-dev.json', 'config-test.json', 'config-prod.json'].forEach((f) => {
    const cfg = JSON.parse(read(f));
    assert.equal(cfg.features.healthDist, true, f + ' 应显式声明 healthDist: true（默认行为不变）');
  });
  assert.equal(SCHEMA.properties.features.properties.healthDist.type, 'boolean', 'schema 应声明 healthDist');
  // 渲染门禁：两张表都读同一个开关（统计选项里的「分布」再叠一层）
  assert.match(APP, /\(\(APP_FEATURES\.healthDist(?: && HEALTH_OPTS\.dist)?\) \? renderHealthAggTable\('err'/, '错误分布表应受 healthDist 控制');
  assert.match(APP, /\(\(warningsEnabled\(\) && APP_FEATURES\.healthDist(?: && HEALTH_OPTS\.dist)?\) \? renderHealthAggTable\('warn'/, '警告分布表应受 healthDist 与 warnings 双重控制');
  // 不要留下两个旧的双开关键
  const all = APP + JSON.stringify(HELP) + read('docs/CONFIG.md') + JSON.stringify(SCHEMA);
  assert.equal(/healthErrDist|healthWarnDist/.test(all), false, '不应残留 healthErrDist / healthWarnDist');
  assert.match(JSON.stringify(HELP), /healthDist/, '帮助文案应列出 healthDist');
  assert.match(read('docs/CONFIG.md'), /`healthDist`（健康总览末尾\*\*两张\*\*折叠表/, 'CONFIG.md 应说明一个开关管两张表');
});

test('行为：关闭后字段警告计数为 0，错误计数不受影响（数据未被修改）', () => {
  const ds = T.setData(buildDataset());
  T.setFeatures({ warnings: true });
  // 找一个确实带「字段级警告」的 item（4 个筛选条件都要命中才会计数）。
  const it = ds.items.find((x) => (x.warnings || []).some((w) => w.scope === 'field' && w.channel && w.source && w.field));
  assert.ok(it, '样例数据应有字段级警告');
  const w = (it.warnings || []).find((x) => x.scope === 'field' && x.channel && x.source && x.field);
  T.setState({ itemId: it.tradeId, tab: 'fields' });
  const row = { channel: w.channel, source: w.source, field: w.field };

  const before = app.fieldMsgCount('warnings', row);
  assert.ok(before > 0, '开启时应统计到字段警告，实际：' + before);
  T.setFeatures({ warnings: false });
  assert.equal(app.fieldMsgCount('warnings', row), 0, '关闭后字段警告圆点计数应为 0');
  assert.deepEqual(T.getFeatures().warnings, false);
  // 数据本身不变（重新打开即可恢复）。
  const it2 = T.getData().items.find((x) => x.tradeId === it.tradeId);
  assert.ok((it2.warnings || []).length > 0, '关闭开关不应删改 item.warnings');
  T.setFeatures({ warnings: true });
  assert.equal(app.fieldMsgCount('warnings', row), before, '重新开启后应恢复原计数');
});

test('文案：警告关闭时按钮改为「显示/隐藏错误标记」（三语齐全）', () => {
  LANGS.forEach((lang) => {
    assert.match(I18N[lang].fieldErrMsgToggle, /错误标记|錯誤標記|error markers/, lang + '.fieldErrMsgToggle');
    assert.match(I18N[lang].fieldErrMsgToggleOn, /错误标记|錯誤標記|error markers/, lang + '.fieldErrMsgToggleOn');
    assert.doesNotMatch(I18N[lang].fieldErrMsgToggle, /警告|warning/i, lang + '.fieldErrMsgToggle 不应再提警告');
    assert.doesNotMatch(I18N[lang].fieldErrMsgToggleOn, /警告|warning/i, lang + '.fieldErrMsgToggleOn 不应再提警告');
  });
  assert.match(APP, /function fieldMsgToggleKey\(\) \{\s*\r?\n\s*if \(warningsEnabled\(\)\) return state\.showFieldMsg \? 'fieldMsgToggleOn' : 'fieldMsgToggle';/,
    '文案键应随开关切换');
});
