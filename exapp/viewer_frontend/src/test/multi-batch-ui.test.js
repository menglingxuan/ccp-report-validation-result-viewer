// 多批次（合并统计 / 合并导出）UI 与接线回归测试：
//   - 入口：批次面板工具行（与重新扫描同一行）+ dock 栏收藏夹按钮下方；统计/导出分半图标 + 主题色强调
//   - 选择器：只列版本兼容且未删除的批次；搜索 / 日期范围 / 环境 / 标签（或 · 与，可一键清除）
//   - 设置：允许跨环境（默认关）/ 重复策略（两个互斥、默认都不勾）；统计维度改读「统计选项」
//   - 选项卡：一个面板两个选项卡（统计 / 导出），每个选项卡 = 预检按钮 + 开始按钮
//   - 预检：逐项提示，blocked 时不打开统计 / 导出
//   - 统计：直接复用健康总览（多批次作用域），不含 Item 明细列表
//   - 导出：多批次作用域 + 批次列 + 批次前缀 sheet / baseName + 无「侧栏筛选结果」范围
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => fs.readFileSync(p, 'utf8');
const APP = read(path.join(SRC, 'public', 'app.js'));
const HTML = read(path.join(SRC, 'public', 'index.html'));
const I18N = JSON.parse(read(path.join(SRC, 'public', 'i18n.json')));
const SCHEMA = JSON.parse(read(path.join(SRC, 'public', 'config.schema.json')));
const CONFIGS = {
  'config.json': JSON.parse(read(path.join(SRC, 'config.json'))),
  'config-dev.json': JSON.parse(read(path.join(SRC, 'config-dev.json'))),
  'config-test.json': JSON.parse(read(path.join(SRC, 'config-test.json'))),
  'config-prod.json': JSON.parse(read(path.join(SRC, 'config-prod.json'))),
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

test('入口：批次面板「重新扇描」同一行 + dock 栏收藏夹按钮下方；统计/导出分半图标 + 主题色强调', () => {
  const panel = bodyOf('function renderBatchPanel()');
  assert.match(panel, /id="batchRefresh"/, '批次面板工具栏应有重新扫描按钮');
  assert.match(panel, /id="batchMultiBtn"/, '多批次入口应在批次面板工具栏同一行');
  assert.match(panel, /multiFeatureOn\('all'\) \? '<button class="bp-cal is-multi" id="batchMultiBtn"/, '入口受开关控制（带 is-multi 主题色强调）');
  const dock = bodyOf('function renderBatchDock()');
  assert.match(dock, /id="favToggle"[\s\S]{0,400}id="multiDockBtn"/, 'dock 里多批次入口在收藏夹 ★ 按钮之后（下方）');
  assert.match(dock, /multiFeatureOn\('all'\) \? '<button class="bd-btn is-multi" id="multiDockBtn"/, 'dock 入口受开关控制（带 is-multi 主题色强调）');
  // 图标：内联 SVG，**左右分半**：左半三根柱 = 统计，右半向下箭头 + 落地线 = 导出
  assert.match(APP, /const MULTI_ICON_SVG = '<svg class="mb-ico" viewBox="0 0 24 24"/, '入口图标是内联 SVG');
  assert.match(APP, /MULTI_ICON_SVG = '<svg[\s\S]{0,400}M4 19v-4\.4M6\.6 19v-7\.6M9\.2 19v-10\.8/, '左半三根柱 = 统计');
  assert.match(APP, /MULTI_ICON_SVG = '<svg[\s\S]{0,900}M18 4\.4v8\.8/, '右半箭头 = 导出');
  assert.match(APP, /MULTI_ICON_SVG = '<svg[\s\S]{0,900}M14\.2 19h7\.6/, '箭头下的落地线（导出至文件）');
  assert.match(APP, /MULTI_ICON_SVG = '<svg[\s\S]{0,400}M12 4\.2v15\.4/, '中间分隔线（左右分半）');
  assert.match(dock, /id="multiDockBtn"[\s\S]{0,300}\+ MULTI_ICON_SVG \+/, 'dock 入口用新图标');
  assert.match(panel, /id="batchMultiBtn"[\s\S]{0,300}\+ MULTI_ICON_SVG \+/, '批次面板入口用新图标');
  assert.equal(/id="(?:multiDockBtn|batchMultiBtn)"[^>]*>⧉/.test(APP), false, '入口不再是 ⧉（看起来像复制按钮）');
  // 主题色强调
  assert.match(HTML, /\.bd-btn\.is-multi, \.bp-cal\.is-multi \{[^}]*color: var\(--accent\)/, '入口用主题色强调');
  assert.match(HTML, /\.bd-btn\.is-multi, \.bp-cal\.is-multi \{[^}]*background: var\(--accent-bg\)/, '入口带主题色底');
  assert.match(APP, /closest\('#batchMultiBtn'\)\) \{ openMultiBatchModal\(\); return; \}/, '批次面板入口点击');
  assert.match(APP, /closest\('#multiDockBtn'\)\) \{ openMultiBatchModal\(\); return; \}/, 'dock 入口点击');
});

test('开关：features.multiBatchStats / multiBatchExport 四份配置显式 true，schema 已声明', () => {
  Object.keys(CONFIGS).forEach(function (name) {
    assert.equal(CONFIGS[name].features.multiBatchStats, true, name + ' 应显式开启 multiBatchStats');
    assert.equal(CONFIGS[name].features.multiBatchExport, true, name + ' 应显式开启 multiBatchExport');
    assert.ok(CONFIGS[name].multiBatch && typeof CONFIGS[name].multiBatch === 'object', name + ' 应有 multiBatch 块');
    assert.equal(CONFIGS[name].multiBatch.allowCrossEnvDefault, false, name + ' 默认不允许跨环境');
    assert.equal(CONFIGS[name].multiBatch.duplicateStrategyDefault, 'none', name + ' 重复策略默认都不勾');
    assert.ok(CONFIGS[name].multiBatch.limits.maxBatches > 0 && CONFIGS[name].multiBatch.limits.maxItems > 0, name + ' 有预检上限');
  });
  assert.equal(SCHEMA.properties.features.properties.multiBatchStats.type, 'boolean');
  assert.equal(SCHEMA.properties.features.properties.multiBatchExport.type, 'boolean');
  const mb = SCHEMA.properties.multiBatch.properties;
  assert.deepEqual(Object.keys(mb).sort(), ['allowCrossEnvDefault', 'cacheBatches', 'duplicateStrategyDefault', 'limits']);
  assert.equal(mb.allowCrossEnvDefault.type, 'boolean');
  assert.deepEqual(mb.duplicateStrategyDefault.enum, ['none', 'newest', 'oldest']);
  assert.match(APP, /multiBatchStats: true,/, 'APP_FEATURES 默认含 multiBatchStats');
  assert.match(APP, /multiBatchExport: true,/, 'APP_FEATURES 默认含 multiBatchExport');
  assert.match(APP, /multiBatchStats: flag\('multiBatchStats'\)/, '加载配置时读 features.multiBatchStats');
  assert.match(APP, /multiBatchExport: flag\('multiBatchExport'\)/, '加载配置时读 features.multiBatchExport');
  assert.match(APP, /if \(cfg\.multiBatch !== undefined\)/, '读取 config.multiBatch');
  // 两个能力独立：统计关掉只隐藏统计按钮，导出仍可用
  const on = bodyOf('function multiFeatureOn(kind)');
  assert.match(on, /if \(kind === 'stats'\) return APP_FEATURES\.multiBatchStats !== false;/);
  assert.match(on, /if \(kind === 'export'\) return APP_FEATURES\.multiBatchExport !== false;/);
});

test('选择器：只列版本兼容且未删除的批次；支持搜索 / 日期范围 / 环境 / 标签（或·与）', () => {
  const pick = bodyOf('function multiPickCandidates()');
  assert.match(pick, /if \(!b \|\| b\.deleted === true\) return false;/, '已删除批次不可选');
  assert.match(pick, /if \(!batchCompatible\(b\)\) return false;/, '版本不兼容批次不可选');
  assert.match(pick, /MULTI_PICKER\.search/, '按关键字筛选（批次名 / id / 描述）');
  assert.match(pick, /MULTI_PICKER\.dateFrom/, '日期范围：起始');
  assert.match(pick, /MULTI_PICKER\.dateTo/, '日期范围：结束');
  assert.match(pick, /if \(from && to && from > to\) \{ const tmp = from; from = to; to = tmp; \}/, '起止填反自动归一');
  assert.match(pick, /if \(from && bd < from\) return false;/, '下界包含起始日');
  assert.match(pick, /if \(to && bd > to\) return false;/, '上界包含结束日（起止相同 = 只要那一天）');
  assert.match(pick, /MULTI_PICKER\.env/, '按环境筛选');
  assert.match(pick, /batchTagMatch\(b\.tags, MULTI_PICKER\.tags, MULTI_PICKER\.tagMode\)/, '按标签筛选（复用批次列表同一套匹配）');
  assert.match(APP, /function multiPickTags\(\)[\s\S]{0,200}batchTagFacets\(/, '标签候选复用 batchTagFacets');
  assert.match(APP, /data-mb-tagmode="any"/, '标签支持「或」模式');
  assert.match(APP, /data-mb-tagmode="all"/, '标签支持「与」模式');
  assert.match(APP, /id="mbDateFrom"/, '起始日期输入框');
  assert.match(APP, /id="mbDateTo"/, '结束日期输入框');
  assert.match(APP, /formatBatchTime\(b\.executedAt\)/, '列表显示批次时间');
  assert.match(APP, /batchBadgesHTML\(b, \{ withItems: true \}\)/, '列表复用批次徽标');
  assert.match(bodyOf('function multiPickEnvs()'), /if \(!b \|\| b\.deleted === true \|\| !batchCompatible\(b\)\) return;/, '环境下拉同样排除已删除 / 不兼容');
});

test('标签：模式文案是「或 / 与」，并可一键清除所有已选标签', () => {
  assert.equal(I18N['zh-CN'].multiBatchTagAny, '或');
  assert.equal(I18N['zh-CN'].multiBatchTagAll, '与');
  assert.equal(I18N['zh-HK'].multiBatchTagAny, '或');
  assert.equal(I18N['zh-HK'].multiBatchTagAll, '與');
  assert.equal(I18N.en.multiBatchTagAny, 'OR');
  assert.equal(I18N.en.multiBatchTagAll, 'AND');
  const panel = bodyOf('function multiTagPanelHTML()');
  assert.match(panel, /data-mb-tagclear/, '面板里有一键清除按钮');
  assert.match(panel, /data-mb-tagclear' \+ \(MULTI_PICKER\.tags\.length \? '' : ' disabled'\)/, '没有已选标签时置灰');
  assert.match(panel, /esc\(t\('multiBatchTagsClear'\)\)/, '按钮文案');
  const modalSrc = APP.slice(APP.indexOf('function openMultiBatchModal()'), APP.indexOf('function multiMergedScope(r)'));
  assert.match(modalSrc, /if \(tgt\.closest\('\[data-mb-tagclear\]'\)\) \{[\s\S]{0,160}MULTI_PICKER\.tags = \[\];[\s\S]{0,80}MULTI_PICKER\.tagMode = 'any';/, '一键清除：标签清空且模式回「或」');
});

test('卡片式列表：左右两侧用主界面批次卡片的布局与样式（.batch-item / .bi-*）', () => {
  const card = bodyOf('function multiCardHTML(b, opts)');
  assert.match(card, /class="batch-item mb-card-item/, '复用主界面卡片类名');
  assert.match(card, /class="bi-top"/, '标题行');
  assert.match(card, /class="bi-name"/, '批次名');
  assert.match(card, /class="bi-time"/, '时间行');
  assert.match(card, /class="bi-desc"/, '描述行');
  assert.match(card, /class="bi-badges">' \+ batchBadgesHTML\(b, \{ withItems: true \}\)/, '徽标');
  const list = bodyOf('function multiListHTML()');
  assert.match(list, /multiCardHTML\(b, \{ on: MULTI_SELECTED\.indexOf\(id\) !== -1, check: true \}\)/, '左侧候选 = 带勾选框的卡片');
  const sel = bodyOf('function multiSelHTML()');
  assert.match(sel, /multiCardHTML\(b, \{ on: true, actions: rm\(id\) \}\)/, '右侧已选 = 带移除按钮的卡片');
  assert.equal(/\.mb-item|mb-sel-item/.test(HTML), false, '不再用旧的紧凑行样式');
});

test('选择器：统计与导出共用同一套已选集合与设置；已选批次与选项**不缓存**（每次打开重置）', () => {
  assert.match(APP, /let MULTI_SELECTED = \[\];/, '已选集合是模块级状态（两个能力共用）');
  assert.match(bodyOf('function multiCanonicalIds()'), /sortBatchesForMultiBatch\(present\)/, '已选批次按 canonical 顺序');
  // 不再读写 localStorage：每次打开都是空选择 + config 默认值
  const reset = bodyOf('function resetMultiState()');
  assert.match(reset, /MULTI_SELECTED = \[\];/, '已选批次清空');
  assert.match(reset, /MULTI_OPTIONS = \{ allowCrossEnv: cfg\.allowCrossEnvDefault, dupStrategy: cfg\.duplicateStrategyDefault \};/, '选项回配置默认值');
  assert.match(reset, /localStorage\.removeItem\(storageKey\(MULTI_PREF_KEY_LEGACY\)\)/, '顺手抹掉旧版遗留的偏好键');
  assert.match(bodyOf('function openMultiBatchModal()'), /resetMultiState\(\);/, '每次打开都重置');
  assert.equal(/localStorage\.getItem\(storageKey\([^)]*MultiBatchPrefs/.test(APP), false, '不再读取多批次偏好');
  assert.equal(/localStorage\.setItem\(storageKey\([^)]*MultiBatchPrefs/.test(APP), false, '不再写入多批次偏好');
  assert.equal(/loadMultiPrefs|saveMultiPrefs/.test(APP), false, '旧的持久化函数已删除');
  assert.match(APP, /const MULTI_PREF_KEY_LEGACY = 'reportValidationMultiBatchPrefs\.v1';/, '只保留旧键名用于清理');
  assert.match(bodyOf('function openMultiBatchExport(r)'), /EXPORT_SCOPE = multiMergedScope\(r\);[\s\S]{0,80}openExportWizard\(\);/, '导出复用现有导出向导');
});

test('选项：标题改「选项」；跨环境开关在筛选行右侧；重复 Item 处理只在检测到重复时出现', () => {
  assert.equal(I18N['zh-CN'].multiBatchSettings, '选项', '文案：选项');
  assert.equal(I18N['zh-HK'].multiBatchSettings, '選項');
  assert.equal(I18N.en.multiBatchSettings, 'Options');
  const modalSrc = APP.slice(APP.indexOf('function openMultiBatchModal()'), APP.indexOf('function multiMergedScope(r)'));
  // 跨环境：在筛选行（搜索 / 日期范围 / 环境 / 标签 那一行）右侧
  assert.match(modalSrc, /<label class="mb-check mb-crossenv"[\s\S]{0,200}data-mb-opt="allowCrossEnv"/, '跨环境勾选框在筛选行内');
  assert.match(modalSrc, /class="side-multi mb-tagbtn'[\s\S]{0,400}mb-crossenv/, '它在标签按钮之后（筛选行右侧）');
  assert.match(HTML, /\.mb-crossenv \{ flex: 0 0 auto; margin-left: auto; white-space: nowrap; font-size: 12px; \}/, '靠右样式');
  // 选项卡：只放重复 Item 处理，没有跨环境
  const html = bodyOf('function multiSettingsHTML()');
  assert.equal(/name="mbDim"/.test(APP), false, '统计维度单选已移除（改读统计选项）');
  assert.match(html, /if \(!multiDupVisible\(\)\) return '';/, '无重复时不渲染整张卡（默认隐藏）');
  assert.match(html, /class="mb-set-title">' \+ esc\(t\('multiBatchDupTitle'\)\)/, '重复 Item 处理标题');
  assert.equal((html.match(/class="mb-set-field"/g) || []).length, 1, '只剩一张设置卡');
  assert.equal(/data-mb-opt="allowCrossEnv"/.test(html), false, '跨环境不在选项卡里');
  assert.match(html, /data-mb-dup="newest"/, '晚优先');
  assert.match(html, /data-mb-dup="oldest"/, '早优先');
  assert.match(html, /o\.dupStrategy === 'newest' \? ' checked' : ''/, '默认不勾（只有等于当前策略才勾）');
  assert.match(html, /o\.dupStrategy === 'oldest' \? ' checked' : ''/, '默认不勾');
  // 显隐规则：已选策略 或 预检报告 dupItems / dupResolved 才显示
  const dupVis = bodyOf('function multiDupVisible()');
  assert.match(dupVis, /if \(MULTI_OPTIONS\.dupStrategy !== 'none'\) return true;/, '已选策略就显示（否则用户没法取消）');
  assert.match(dupVis, /return f\.code === 'dupItems' \|\| f\.code === 'dupResolved';/, '预检报告重复才显示');
  // 互斥：同一个 dupStrategy 字段，勾一个即替换另一个
  const handler = modalSrc.slice(modalSrc.indexOf("backdrop.addEventListener('change'"), modalSrc.indexOf("backdrop.addEventListener('click'"));
  assert.match(handler, /if \(el\.checked\) MULTI_OPTIONS\.dupStrategy = dup === 'oldest' \? 'oldest' : 'newest';/, '勾选即设为该策略（互斥）');
  assert.match(handler, /else if \(MULTI_OPTIONS\.dupStrategy === dup\) MULTI_OPTIONS\.dupStrategy = 'none';/, '取消勾选回到 none');
  // 默认值来自 config（allowCrossEnvDefault / duplicateStrategyDefault）
  const cfg = bodyOf('function multiBatchCfg()');
  assert.match(cfg, /allowCrossEnvDefault: d\.allowCrossEnvDefault === true/);
  assert.match(cfg, /duplicateStrategyDefault: MULTI_BATCH_DUP_STRATEGIES\.indexOf\(d\.duplicateStrategyDefault\) !== -1 \? d\.duplicateStrategyDefault : 'none'/);
  // 切换设置后两个选项卡的预检结果都作废（必须重新预检）
  assert.match(handler, /MULTI_OPTIONS\.allowCrossEnv = !!el\.checked; invalidate\(\);/, '改设置后清空预检结果');
  assert.match(modalSrc, /const invalidate = function \(\) \{ MULTI_PRECHECK\.stats = null; MULTI_PRECHECK\.export = null; \};/, '两个选项卡的预检一起作废');
  // 选项卡随预检结果显隐：刷新与预检完成时都会重算
  const refreshOpts = bodyOf('function multiRefreshOptions(backdrop)');
  assert.match(refreshOpts, /const html = multiSettingsHTML\(\);[\s\S]{0,120}setEl\.hidden = !html;/, '空卡整块隐藏');
  assert.match(bodyOf('function multiRefresh(backdrop)'), /multiRefreshOptions\(backdrop\);/, '刷新时重算选项卡');
  assert.match(bodyOf('async function multiEnsurePrecheck(backdrop, kind)'), /multiRefreshOptions\(backdrop\); \/\/ 预检后才发现重复/, '预检完成后重算选项卡');
});

test('选择批次卡：不再显示「只列版本兼容且未删除的批次」提示', () => {
  const modalSrc = APP.slice(APP.indexOf('function openMultiBatchModal()'), APP.indexOf('function multiMergedScope(r)'));
  assert.match(modalSrc, /<b>' \+ esc\(t\('multiBatchPickTitle'\)\) \+ '<\/b><span class="mb-count" id="mbPickCount"><\/span>/, '标题后直接是数量徽标');
  assert.equal(/multiBatchPickHint/.test(APP), false, '不再渲染提示文案');
  LANGS.forEach(function (lang) { assert.equal(I18N[lang].multiBatchPickHint, undefined, lang + ' 的提示文案应删除'); });
});

test('选项卡：一个面板两个选项卡（统计 / 导出），每个选项卡 = 预检按钮 + 开始按钮', () => {
  const tabs = bodyOf('function multiTabsHTML()');
  assert.match(tabs, /t\('multiBatchTabStats'\)/, '统计选项卡');
  assert.match(tabs, /t\('multiBatchTabExport'\)/, '导出选项卡');
  assert.match(tabs, /data-mb-tab="' \+ x\.key \+ '"/, '选项卡可切换');
  const panes = bodyOf('function multiPanesHTML()');
  assert.match(panes, /data-mb-pane="stats"/, '统计选项卡面板');
  assert.match(panes, /data-mb-pane="export"/, '导出选项卡面板');
  assert.match(panes, /data-mb-precheck="stats"/, '统计选项卡自带预检按钮');
  assert.match(panes, /data-mb-stats>/, '统计选项卡自带「开始统计」');
  assert.match(panes, /data-mb-precheck="export"/, '导出选项卡自带预检按钮');
  assert.match(panes, /data-mb-export>/, '导出选项卡自带「开始导出」');
  assert.match(panes, /id="mbPreStats"/, '统计有自己的预检结果区');
  assert.match(panes, /id="mbPreExport"/, '导出有自己的预检结果区');
  // 选项按钮位置：都摆在「开始」的左边（第 1、2 条需求）
  const statsPane = panes.slice(panes.indexOf('data-mb-pane="stats"'), panes.indexOf('data-mb-pane="export"'));
  const expPane = panes.slice(panes.indexOf('data-mb-pane="export"'));
  assert.match(statsPane, /data-mb-precheck="stats"[\s\S]*?data-mb-hosts[\s\S]*?data-mb-stats>/, '统计：预检 → 统计选项 → 开始统计');
  assert.match(expPane, /data-mb-precheck="export"[\s\S]*?data-mb-expopts[\s\S]*?data-mb-export>/, '导出：预检 → 导出选项 → 开始导出');
  assert.match(panes, /data-mb-expopts>' \+ esc\(t\('multiBatchExpOptions'\)\) \+ ' <span aria-hidden="true">⚙<\/span><\/button>'/, '导出选项按钮文案');
  assert.match(panes, /t\('multiBatchDimFromOpts'\)/, '维度旁注明在统计选项里修改');
  // 配色：选项与「开始」同一套主题色（primary）；预检用另一套配色（mb-pre-btn）
  assert.match(panes, /class="tool-btn primary mb-opts-btn" data-mb-hosts>/, '统计选项用与开始统计相同的主题色');
  assert.match(panes, /class="tool-btn primary mb-opts-btn" data-mb-expopts>/, '导出选项用与开始导出相同的主题色');
  assert.match(panes, /class="tool-btn primary" data-mb-stats>/, '开始统计仍为主题色');
  assert.match(panes, /class="tool-btn primary" data-mb-export>/, '开始导出仍为主题色');
  assert.match(panes, /class="tool-btn mb-pre-btn" data-mb-precheck="stats">/, '统计预检用另一套配色');
  assert.match(panes, /class="tool-btn mb-pre-btn" data-mb-precheck="export">/, '导出预检用另一套配色');
  assert.equal(/class="tool-btn mb-opts-btn"/.test(APP), false, '选项按钮不再是无配色的普通按钮');
  assert.equal(/class="tool-btn" data-mb-precheck/.test(APP), false, '预检按钮不再是无配色的普通按钮');
  assert.match(HTML, /\.mb-pane-foot \.tool-btn\.mb-pre-btn \{ background: var\(--indigo-bg\); border-color: var\(--indigo-fg\); color: var\(--indigo-fg\); \}/, '预检配色（与主题色区分）');
  assert.match(HTML, /\.mb-pane-foot \.tool-btn\.mb-pre-btn:disabled \{ opacity: \.45; cursor: not-allowed; \}/, '预检置灰样式');
  const modalSrc = APP.slice(APP.indexOf('function openMultiBatchModal()'), APP.indexOf('function multiMergedScope(r)'));
  assert.match(modalSrc, /id="mbTabs"/, '面板里有选项卡容器');
  assert.match(modalSrc, /id="mbPanes"/, '面板里有选项卡内容容器');
  assert.match(modalSrc, /if \(tab\) \{ MULTI_TAB = tab\.getAttribute\('data-mb-tab'\) === 'export' \? 'export' : 'stats';/, '点选项卡切换当前页');
  assert.match(modalSrc, /multiEnsurePrecheck\(backdrop, pre\.getAttribute\('data-mb-precheck'\)\)/, '预检按当前选项卡');
  assert.match(modalSrc, /const r = await multiEnsurePrecheck\(backdrop, kind\);/, '开始前先预检同一选项卡');
  assert.match(modalSrc, /if \(!r \|\| !r\.ok\) \{ setMultiNote\(t\('multiBatchNoteBlocked'\)\); return; \}/, '预检未通过则中止');
});

test('导出选项提前：【导出选项】进向导第 1 步，【开始导出】直接进预览（不再走导出选项步骤）', () => {
  assert.match(APP, /let EXPORT_START_STEP = 1;/, '起始步骤开关（openExportWizard 须保持无参）');
  const open = bodyOf('function openExportWizard()');
  assert.match(open, /if \(EXPORT_START_STEP === 2\) st\.step = 2;/, '可按起始步骤直接打开预览');
  assert.match(open, /EXPORT_START_STEP = 1; \/\/ 只对本次打开生效/, '读完即复位（不影响单批次导出）');
  assert.match(open, /if \(st\.step === 2\) st\.payload = buildExportPayload\(st, null\);/, '从预览开始也要先算预览载荷');
  assert.match(open, /if \(st\.step === 2\) \{\s*\n\s*renderAll\(\);\s*\n\s*ensureExportRoot\(\)\.then\(function \(\) \{ if \(st\.step === 2\) renderAll\(\); \}\);/, '从预览开始：首次渲染延后到 helper 就绪之后，再补一次导出根路径');
  const modalSrc = APP.slice(APP.indexOf('function openMultiBatchModal()'), APP.indexOf('function multiMergedScope(r)'));
  assert.match(modalSrc, /EXPORT_START_STEP = 2;\s*\n\s*openMultiBatchExport\(r\);/, '「开始导出」→ 直接进预览');
  assert.match(modalSrc, /if \(tgt\.closest\('\[data-mb-expopts\]'\)\) \{[\s\S]{0,260}EXPORT_START_STEP = 1;\s*\n\s*openMultiBatchExport\(r\);/, '「导出选项」→ 从导出选项步骤开始');
  // 单批次导出入口不变（仍从导出选项开始）
  assert.match(APP, /document\.getElementById\('exportBtn'\)\.addEventListener\('click', function \(\) \{ openExportWizard\(\); \}\);/);
});

test('预检门禁：预检未完成 / 未通过前，统计选项、开始统计、导出选项、开始导出全部置灰', () => {
  const sync = bodyOf('function multiSyncButtons(backdrop)');
  assert.match(sync, /const ready = function \(k\) \{ const r = MULTI_PRECHECK\[k\]; return !!\(r && r\.ok\); \};/, '判定：该选项卡预检已通过（未预检也算未完成）');
  assert.match(sync, /lock\('\[data-mb-stats\]', !ready\('stats'\)\);/, '开始统计置灰');
  assert.match(sync, /lock\('\[data-mb-hosts\]', !ready\('stats'\)\);/, '统计选项置灰');
  assert.match(sync, /lock\('\[data-mb-export\]', !ready\('export'\)\);/, '开始导出置灰');
  assert.match(sync, /lock\('\[data-mb-expopts\]', !ready\('export'\)\);/, '导出选项置灰');
  assert.match(sync, /backdrop\.querySelectorAll\('\[data-mb-precheck\]'\)\.forEach/, '预检按钮不受门禁影响');
  // 两个选项卡各自独立：统计预检通过不解锁导出的按钮
  assert.equal(/ready\('stats'\)\);[\s\S]*lock\('\[data-mb-export\]', !ready\('export'\)\)/.test(sync), true, '统计与导出的门禁各自看自己的预检结果');
});

test('统计选项共享：多批次里看到的是 items，退出后单批次 fields 不被改掉', () => {
  const fn = new Function(bodyOf('function multiSoloMode(soloMode, curMode)') + '\nreturn multiSoloMode;')();
  assert.equal(fn('fields', 'items'), 'fields', '多批次里的 items 可能是单批次 fields 映射来的 → 保留 fields');
  assert.equal(fn('fields', 'platforms'), 'platforms', '用户真的选了按平台统计');
  assert.equal(fn('items', 'platforms'), 'platforms');
  assert.equal(fn('items', 'items'), 'items');
  assert.equal(fn('platforms', 'items'), 'items', '改回按 Item Id 就是真的改了');
});

test('预检：逐项渲染 block/warn/info，未通过时不打开统计 / 导出；action 先预检', () => {
  const pre = bodyOf('function multiPrecheckHTML(kind)');
  assert.match(pre, /f\.level === 'block' \? '✕' : \(f\.level === 'warn' \? '!' : 'i'\)/, '三种级别图标');
  assert.match(pre, /multiBatchFindingText\(f\)/, '逐项文本');
  assert.match(pre, /const r = MULTI_PRECHECK\[kind === 'export' \? 'export' : 'stats'\];/, '预检结果按选项卡分开');
  const runner = bodyOf('async function multiRunPrecheck(dimension, onProgress)');
  assert.match(runner, /await multiLoadSelected\(onProgress\)/, '先加载（含多文件 item 文件）');
  assert.match(runner, /multiBatchPrecheck\(\{/, '调用 core 的纯函数预检');
  assert.match(runner, /compatibleApiVersions: COMPATIBLE_API_VERSIONS/g, '带版本兼容白名单');
  assert.match(runner, /options: \{ allowCrossEnv: MULTI_OPTIONS\.allowCrossEnv, dupStrategy: MULTI_OPTIONS\.dupStrategy, dimension: dimension === 'platforms' \? 'platforms' : 'items' \}/, '带当前设置（维度 / 跨环境 / 重复策略）');
  assert.match(runner, /limits: \{ maxBatches: cfg\.maxBatches, maxItems: cfg\.maxItems \}/, '带 config 上限');
  const ensure = bodyOf('async function multiEnsurePrecheck(backdrop, kind)');
  assert.match(ensure, /MULTI_PRECHECK\[k\] = await multiRunPrecheck\(k === 'stats' \? multiStatsDimension\(\) : 'items'/, '统计维度读自统计选项；导出按 Item Id 去重');
  const run = bodyOf('const runPrecheckAndThen = async function (kind)');
  assert.match(run, /if \(kind === 'stats'\) openMultiBatchStats\(r\);/, '通过才进统计');
  assert.match(run, /EXPORT_START_STEP = 2;\s*\n\s*openMultiBatchExport\(r\);/, '通过才进导出（直接进预览步骤）');
  // core 的每条 code 都有对应文案（改 code 时忘加文案会在这里被发现）
  const fn = bodyOf('function multiBatchFindingText(f)');
  ['noSelection', 'tooManyBatches', 'batchMissing', 'batchDeleted', 'batchIncompat', 'batchNoEnv', 'mixedVersions',
    'crossEnv', 'crossEnvAllowed', 'batchLoadFailed', 'batchNotLoaded', 'itemFilesUnloaded', 'ignoreConfigMissing',
    'dupItems', 'dupResolved', 'dupStrategyIdle', 'dataErrors', 'msgRefErrors', 'platformConflicts',
    'platformPidAcrossBatches', 'skippedItems', 'noItems', 'tooManyItems'].forEach(function (code) {
    assert.match(fn, new RegExp("case '" + code + "':"), '缺少预检项文案：' + code);
  });
});

test('多文件批次：item stub 保持原样（未加载可被 itemFilesUnloaded 识别），item 文件全量加载 + hydrate', () => {
  const load = bodyOf('async function multiEnsureBatchLoaded(batch, onStep)');
  assert.match(load, /if \(!Array\.isArray\(it\.channels\) && it\.file\) return it;/, 'stub 不做 hydrate（否则 channels 会变 []）');
  assert.match(load, /return hydrateItem\(it, ds\.registries\)/, '其余 item 用本批次声明表 hydrate');
  assert.match(load, /ds\.items\[i\] = hydrateItem\(full, ds\.registries\)/, 'item 文件加载后 hydrate');
  assert.match(load, /if \(it && !Array\.isArray\(it\.channels\) && it\.file\) pending\.push\(i\)/, '识别待加载的 stub');
  assert.match(load, /resolveUrl\(dataUrl, ds\.items\[i\]\.file\)/, 'item 文件相对本批次清单 URL 解析（多批次不串 URL）');
  assert.match(load, /if \(batch\.ignoreUrl\)/, '按批次加载忽略配置');
  assert.match(load, /ds\.ignoreMissing = true;/, '忽略配置失败标记（预检 warn）');
});

test('统计：直接复用健康总览（多批次作用域），不含 Item 明细列表；维度读统计选项', () => {
  const open = bodyOf('function openMultiBatchStats(r)');
  assert.match(open, /multiEnterHealthScope\(multiMergedScope\(r\)\);/, '进入多批次统计作用域');
  assert.match(open, /openHealthOverview\(\);/, '复用健康总览窗口（卡片 / 图表 / 分布全拿）');
  assert.equal(/modal-multi-stats/.test(APP), false, '不再自画一套统计面板');
  assert.equal(/paintMultiStats|rowTable\(/.test(APP), false, '旧的自绘统计表已删除');
  // 统计维度读自统计选项（fields 回退 items）
  assert.match(bodyOf('function multiStatsDimension()'), /return HEALTH_OPTS\.mode === 'platforms' \? 'platforms' : 'items';/, '维度读 HEALTH_OPTS.mode');
  // 多批次表单：没有「按字段统计」单选，也没有两个 Item 明细列表勾选
  const form = bodyOf('function healthOptsFormHTML(opts)');
  assert.match(form, /const multiForm = healthFormMulti\(\);/, '多批次口径开关');
  assert.match(form, /\(multiForm \? '' : '<label class="ho-opt"><input type="radio" name="healthStatMode" value="fields"/, '多批次不提供按字段统计');
  assert.match(form, /\(multiForm \? '' : boxOpt\('items', t\('healthPerItem'\)\) \+ boxOpt\('itemsPlatform', t\('healthPerItem2'\)\)\)/, '多批次不提供 Item 明细列表');
  assert.match(bodyOf('function healthLayoutMinFor(o)'), /if \(!healthFormMulti\(\)\) \{/, '多批次下限不计入明细列表');
  assert.match(bodyOf('function healthLayoutCount(opts)'), /if \(!multiForm\) \{ if \(o\.items\) n\+\+; if \(o\.itemsPlatform\) n\+\+; \}/, '多批次布局计数不计入明细列表');
  // 统计选项卡里的「统计选项」入口
  const panes = bodyOf('function multiPanesHTML()');
  assert.match(panes, /data-mb-hosts/, '统计选项卡有「统计选项」按钮');
  assert.match(panes, /id="mbStatDim"/, '显示当前统计维度');
  assert.match(panes, /t\('healthOptionsTitle'\)/, '文案与健康总览的统计选项一致');
  const modalSrc = APP.slice(APP.indexOf('function openMultiBatchModal()'), APP.indexOf('function multiMergedScope(r)'));
  assert.match(modalSrc, /openHealthOptions\('multi'\)/, '点开的是健康总览同一个设置窗口（多批次口径）');
  assert.match(bodyOf('function openHealthOptions()'), /MULTI_OPTS_FORM = HEALTH_OPTS_MULTI \|\| arguments\[0\] === 'multi';/, '统计选项窗口要知道自己是不是多批次口径');
  // 多批次作用域：健康总览的统计只算「无明细列表」的那几项，且退出时恢复单批次选项
  const scope = bodyOf('function multiEnterHealthScope(scope)');
  assert.match(scope, /mode: HEALTH_OPTS_SOLO\.mode === 'platforms' \? 'platforms' : 'items',/, '多批次只有 items / platforms 两个口径');
  assert.match(scope, /items: false,[\s\S]{0,40}itemsPlatform: false,/, '多批次强制关闭两个 Item 明细列表');
  const exit = bodyOf('function multiExitHealthScope()');
  assert.match(exit, /MULTI_SCOPE = null;/, '退出作用域');
  assert.match(exit, /mode: multiSoloMode\(solo\.mode, HEALTH_OPTS\.mode\),/, '单批次 fields 口径不被多批次改掉');
  // 健康总览关窗 / 跳详情 / Esc 都退出多批次作用域
  assert.match(APP, /multiExitHealthScope\(\); \/\/ 多批次统计：关窗就退出多批次作用域/, '关窗退出');
  assert.match(APP, /const id = openItem\.getAttribute\('data-health-open'\);\s*\n\s*multiExitHealthScope\(\);/, '跳详情也退出');
  assert.match(APP, /if \(b\) b\.remove\(\);\s*\n\s*multiExitHealthScope\(\);/, 'Esc 关窗也退出');
  // 作用域钩子：多批次读合并后的集合；忽略配置按批次
  assert.match(APP, /function healthScopeIgnore\(\) \{ return \(typeof MULTI_SCOPE !== 'undefined' && MULTI_SCOPE\) \? MULTI_SCOPE\.ignoreConfig : IGNORE_CONFIG; \}/, '忽略配置走作用域');
  assert.match(APP, /sig: 'multi\|' \+ multiCanonicalIds\(\)\.join\(','\)/, '缓存签名包含批次集合');
  // 渠道下拉的值域跟作用域数据走（跨批次渠道表不同也不会漏渠道）
  const facets = bodyOf('function healthChannelFacets()');
  assert.match(facets, /CHANNELS\.forEach\(function \(c\) \{/, '先按声明表顺序');
  assert.match(facets, /counts\.forEach\(function \(n, name\) \{/, '数据里多出来的渠道追加在后');
  assert.match(bodyOf('function multiMergedScope(r)'), /ignoreConfig: \{ byBatch: dsIgnore, fallback: \{\} \}/, '忽略配置按批次下发');
});

test('导出：多批次作用域（批次列 / sheet 前缀 / baseName / 无筛选结果范围 / 偏好不变）', () => {
  assert.match(APP, /let EXPORT_SCOPE = null;/, '新增多批次导出作用域（null = 单批次）');
  assert.match(APP, /const EXPORT_BATCH_ITEM_FIELD = \['batch', 'exportColBatch'\];/);
  assert.match(APP, /const EXPORT_BATCH_FIELD_COL = \['batch', 'exportColBatch', true\];/);
  const itemFields = bodyOf('function exportItemFields()');
  assert.match(itemFields, /EXPORT_SCOPE \? \[EXPORT_BATCH_ITEM_FIELD\]\.concat\(EXPORT_ITEM_FIELDS\) : EXPORT_ITEM_FIELDS/, '单批次列清单不变');
  const req = bodyOf('function exportRequiredItemCols()');
  assert.match(req, /if \(EXPORT_SCOPE && out\.indexOf\('batch'\) === -1\) out\.unshift\('batch'\);/, '多批次「批次」列固定必选');
  const targets = bodyOf('function exportTargets(st)');
  assert.match(targets, /const all = exportScopeItems\(\)/, '目标清单来自作用域');
  const vals = bodyOf('function exportItemValues(it, st)');
  assert.match(vals, /itemStatsPure\(it, exportScopeIgnore\(\)\)/, '忽略配置按批次');
  assert.match(vals, /batch: EXPORT_SCOPE \? \(EXPORT_SCOPE\.batchLabelOf\(it\.__batchId\) \|\| ''\) : ''/, '批次列取值');
  const payload = bodyOf('function buildExportPayload(st, onProgress)');
  assert.match(payload, /validation_export_multi/, '多批次 baseName 带 multi<N>');
  assert.match(payload, /exportFieldSheetName\(it, i\)/, '字段明细 sheet 用「批次_tradeId」');
  assert.match(bodyOf('function exportFieldSheetName(it, i)'), /return bl \+ '_' \+ base;/, 'sheet 名加批次前缀');
  assert.match(payload, /exportFieldValues\(r, tagLabels, it\.tradeId, batchLabelOfItem\(it\)\)/, '字段明细行带批次');
  const step1 = bodyOf('function expStep1HTML(st)');
  assert.match(step1, /\(EXPORT_SCOPE \? '' : rngOpt\('filtered', t\('exportRangeFiltered'\)\)\)/, '多批次没有「侧栏筛选结果」');
  assert.match(step1, /rngOpt\('batch', EXPORT_SCOPE \? t\('exportRangeAllBatches'\) : t\('exportRangeBatch'\)\)/, '批次范围改文案');
  assert.match(bodyOf('function exportFieldNameList()'), /if \(EXPORT_SCOPE && Array\.isArray\(EXPORT_SCOPE\.fieldNames\)\) return EXPORT_SCOPE\.fieldNames\.slice\(\);/, '字段名取各批次并集');
  // 字段明细：多批次不做自定义字段选择（去掉待选 / 已选双栏）→ 固定导出全部字段，按各批次实际字段读
  const chosenNames = bodyOf('function exportChosenFieldNames(st)');
  assert.match(chosenNames, /if \(EXPORT_SCOPE\) return \[\];/, '多批次不做字段名筛选（空集 = 全部字段）');
  assert.match(chosenNames, /st\.fieldNames\[n\] !== false/, '单批次仍按勾选筛选');
  const picker = bodyOf('function expFieldPickerHTML(st)');
  assert.match(picker, /if \(EXPORT_SCOPE\) return expColChecksHTML\(st\) \+ expFieldsAllNoteHTML\(\);/, '多批次：只留明细列复选框 + 说明，不再有双栏选择器');
  assert.match(picker, /return expColChecksHTML\(st\) \+ expFieldsPickHTML\(st\);/, '单批次保持原样');
  assert.match(bodyOf('function expFieldsAllNoteHTML()'), /t\('exportFieldsAllMulti'\)/, '说明文案');
  assert.match(bodyOf('function expStep2HTML(st)'), /t\(EXPORT_SCOPE \? 'exportFieldsAllMulti' : 'exportPreviewFieldScope'\)/, '预览在多批次下改显示说明');
  // 字段明细行仍逐 item 取实际字段（flatFields → built.rows），导出时按批次实际情况读
  assert.match(bodyOf('function exportItemValues(it, st)'), /const rows = flatFields\(it, tagLabels\);/, '每条 item 的字段行取自它自己的实际字段');
  assert.match(payload, /filter\(function \(r\) \{ return !nameSet\.length \|\| nameSet\.indexOf\(r\.field\) !== -1; \}\)/, '空集合 = 不筛字段');
  LANGS.forEach(function (lang) { assert.ok(I18N[lang].exportFieldsAllMulti, lang + '.exportFieldsAllMulti 缺失'); });
  assert.match(HTML, /\.exp-fields-all \{[^}]*border: 1px dashed var\(--border\)/, '说明条样式');
  // 关闭向导时清理作用域（避免单批次导出被上一次多批次污染）
  assert.match(APP, /backdrop\.remove\(\);\s*\n\s*EXPORT_SCOPE = null;/, '完成 / 关闭时清空 EXPORT_SCOPE');
  assert.match(APP, /const closeExp = function \(\) \{\s*\n\s*if \(st\.busy\) return;\s*\n\s*backdrop\.remove\(\);\s*\n\s*EXPORT_SCOPE = null;/, '关窗入口（✕ / 取消 / ESC 共用）统一清空');
  assert.match(APP, /if \(e\.target\.closest\('\.modal-close'\)\) \{ closeExp\(\); return; \}/, '✕ 关闭也清空');
  assert.equal(/e\.target === backdrop/.test(bodyOf('function openExportWizard()')), false, '导出面板不允许点遮罩背景关闭');
  assert.match(APP, /if \(tgt\.hasAttribute\('data-exp-cancel'\)\) \{ closeExp\(\); return; \}/, '取消按钮也清空');
  // 单批次列清单原样：14 / 10 列（不因为多批次把「批次」塞进去）
  const itemBlock = bodyOf('const EXPORT_ITEM_FIELDS = [');
  assert.equal((itemBlock.match(/\['[A-Za-z]+', 'exportCol[A-Za-z]+'\]/g) || []).length, 14, '单批次 item 列仍 14 列');
  const fieldBlock = bodyOf('const EXPORT_FIELD_COLUMNS = [');
  assert.equal((fieldBlock.match(/\['[A-Za-z]+', 'exportCol[A-Za-z]+', (?:true|false)\]/g) || []).length, 10, '单批次明细列仍 10 列');
});

test('文案：新增 key 三语齐备且非空', () => {
  const keys = Object.keys(I18N['zh-CN']).filter(function (k) { return /^(multiBatch|mb[A-Z])/.test(k) || k === 'exportColBatch' || k === 'exportRangeAllBatches'; });
  assert.ok(keys.length > 60, '应有一批多批次专用文案（实际 ' + keys.length + '）');
  keys.forEach(function (k) {
    LANGS.forEach(function (lang) {
      assert.equal(typeof I18N[lang][k], 'string', lang + ' 缺少 ' + k);
      assert.ok(I18N[lang][k].length > 0, lang + '.' + k + ' 不应为空');
    });
  });
  ['multiBatchEntry', 'multiBatchPrecheck', 'multiBatchStartStats', 'multiBatchStartExport',
    'multiBatchAllowCrossEnv', 'multiBatchDupNewest', 'multiBatchDupOldest', 'exportColBatch',
    'multiBatchTabStats', 'multiBatchTabExport', 'multiBatchDateFrom', 'multiBatchDateTo', 'multiBatchTagsClear'].forEach(function (k) {
    assert.ok(keys.indexOf(k) !== -1, '缺少关键文案 ' + k);
  });
});
