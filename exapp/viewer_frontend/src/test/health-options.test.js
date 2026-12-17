// 「统计选项」回归测试：统计方式（fields / item）+ 页面布局（逐项显隐）+ localStorage 持久化。
//
// 背景：健康总览的内容（摘要卡片、6 张图表、错误/警告分布、Item 详细列表）对不同读者价值不同，
// 大屏演示 / 排障 / 只看明细等场景需要的组合不一样。要求：
//   ① 【统计选项】按钮展开面板；面板分「统计方式」「页面布局」两部分；
//   ② 统计方式可选按 fields / 按 item；
//   ③ 布局可逐项开关（摘要卡、每张图表、分布、Item 明细）；
//   ④ 默认按 fields + 完整布局；选择写进 localStorage。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(p, 'utf8');
const APP = read(path.join(PUBLIC_DIR, 'app.js'));
const HTML = read(path.join(PUBLIC_DIR, 'index.html'));
const I18N = JSON.parse(read(path.join(PUBLIC_DIR, 'i18n.json')));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

function bodyOf(sig) {
  const start = APP.indexOf(sig);
  assert.notEqual(start, -1, '未找到：' + sig);
  let i = APP.indexOf('{', start);
  let depth = 0;
  for (; i < APP.length; i++) {
    if (APP[i] === '{') depth++;
    else if (APP[i] === '}') { depth--; if (depth === 0) return APP.slice(start, i + 1); }
  }
  throw new Error('花括号未闭合：' + sig);
}

test('默认值：按 fields 统计 + 完整布局 + 三个默认过滤器', () => {
  assert.match(APP, /const HEALTH_OPT_DEFAULT = \{\s*\r?\n\s*mode: 'fields',\s*\r?\n\s*cards: true,/, '默认字段级 + 摘要卡片开');
  const def = bodyOf('function healthOptsDefault()');
  assert.match(def, /mode: d\.mode, cards: d\.cards,/, '默认按 fields 且开启摘要卡');
  assert.match(def, /charts: Object\.assign\(\{\}, d\.charts\)/, '图表默认全开（拷贝默认表）');
  assert.match(def, /dist: d\.dist, items: d\.items,/, '分布与明细默认开');
  assert.match(def, /filters: Object\.assign\(\{\}, d\.filters\)/, '过滤器默认值也从默认表拷一份');
  assert.match(APP, /const HEALTH_CHARTS = \['overall', 'channel', 'failDist', 'productCat', 'product', 'platform'\];/,
    '六张图表各自可开关');
  assert.match(APP, /charts: \{ overall: true, channel: true, failDist: true, productCat: true, product: true, platform: true \}/);
  // 过滤器默认：只显示报告日期 / 报告渠道 / 平台（来源渠道 / 产品分类 / 产品按需开启）
  assert.match(APP, /const HEALTH_FILTER_KEYS = \['date', 'channel', 'source', 'platform', 'category', 'product'\];/, '六个过滤器键（来源渠道在报告渠道后）');
  assert.match(APP, /filters: \{ date: true, channel: true, source: false, platform: true, category: false, product: false \}/,
    '默认启用日期 / 渠道 / 平台');
});

test('持久化：配置默认值 + localStorage 叠加（带租户前缀，坏数据回默认）', () => {
  assert.match(APP, /const HEALTH_OPT_KEY = 'reportValidationHealthOpts\.v1';/, '存储键');
  const load = bodyOf('function loadHealthOpts()');
  assert.match(load, /localStorage\.getItem\(storageKey\(HEALTH_OPT_KEY\)\)/, '读 localStorage');
  assert.match(load, /const base = healthOptsConfigDefault\(\);/, '基础是配置里的默认值');
  assert.match(load, /return normalizeHealthOpts\(raw, base\);/, 'localStorage 叠加在配置默认值上');
  assert.match(load, /catch \(e\) \{ raw = null; \}/, '解析失败不影响使用（按配置默认值）');
  const norm = bodyOf('function normalizeHealthOpts(raw, base)');
  assert.match(norm, /if \(raw\.mode === 'fields' \|\| raw\.mode === 'items' \|\| raw\.mode === 'platforms'\) o\.mode = raw\.mode;/, '只接受合法模式');
  assert.match(norm, /HEALTH_CHARTS\.forEach\(function \(k\) \{ if \(typeof raw\.charts\[k\] === 'boolean'\) o\.charts\[k\] = raw\.charts\[k\]; \}\);/, '逐张图表读回');
  assert.match(norm, /HEALTH_FILTER_KEYS\.forEach\(function \(k\) \{ if \(typeof raw\.filters\[k\] === 'boolean'\) o\.filters\[k\] = raw\.filters\[k\]; \}\);/, '过滤器开关读回');
  assert.equal(/typeof raw\.charts\[k\]/.test(APP), true, '只认布尔值，其它忽略');
  const save = bodyOf('function saveHealthOpts()');
  assert.match(save, /localStorage\.setItem\(storageKey\(HEALTH_OPT_KEY\), JSON\.stringify\(healthOptsPrefValue\(HEALTH_OPTS\)\)\)/, '写 localStorage（只写用户能改的项）');
  // show（哪些项对用户可见 / 管理员锁定）永远以配置为准：不写进偏好、读偏好时也丢掉
  const prefVal = bodyOf('function healthOptsPrefValue(o)');
  assert.match(prefVal, /delete v\.show;/, '落盘前去掉 show');
  assert.match(load, /if \(raw && typeof raw === 'object' && raw\.show !== undefined\) \{ raw = Object\.assign\(\{\}, raw\); delete raw\.show; \}/, '旧偏好里的 show 读取时丢弃（显隐回配置）');
});

test('独立设置窗口：按钮靠右带背景，点应用才生效（✕ / 遮罩 = 放弃）', () => {
  const open = bodyOf('async function openHealthOverview()');
  assert.match(open, /class="tool-btn ho-opts-btn" id="healthOptsBtn"/, '应有统计选项按钮（带专用样式）');
  assert.match(open, /if \(e\.target\.closest\('#healthOptsBtn'\)\) \{ openHealthOptions\(\); return; \}/, '点击打开独立窗口');
  assert.equal(/healthOptsPanel/.test(APP), false, '不再使用内嵌折叠面板');
  const fn = bodyOf('function openHealthOptions()');
  assert.match(fn, /const draft = JSON\.parse\(JSON\.stringify\(HEALTH_OPTS\)\)/, '窗口里改的是草稿');
  assert.match(fn, /className = 'modal-backdrop ho-opts-backdrop'/, '是叠加的模态遮罩');
  assert.match(fn, /class="modal modal-opts" role="dialog" aria-modal="true"/, '独立对话框');
  // 底部按钮：应用（不是关闭）
  assert.match(fn, /data-opts-apply>' \+ esc\(t\('healthOptsApply'\)\)/, '底部是【应用】');
  assert.equal(/data-opts-close/.test(APP), false, '不再有「关闭」按钮');
  assert.match(fn, /if \(e\.target === backdrop \|\| e\.target\.closest\('\.modal-close'\)\) \{ close\(\); return; \}/, '✕ / 遮罩只关闭窗口（放弃改动）');
  assert.match(fn, /data-opts-reset/, '提供恢复默认');
  // 应用时才写回 + 存盘 + 重算（选项决定算哪些统计项，所以一律重新统计）
  // 应用时才写回 + 存盘 + 关窗（中间还有一步：把被关掉的过滤器重置为「全部」）
  assert.match(fn, /HEALTH_OPTS = draft;[\s\S]{0,260}?saveHealthOpts\(\);\s*\r?\n\s*close\(\);/, '应用时写回 + 存盘 + 关窗');
  assert.match(fn, /renderHealthBody\(HEALTH_DATE, HEALTH_CHANNEL\);/, '应用后重新统计（计算计划可能变了）');
  assert.equal(/repaintHealthFromCache\(\);/.test(fn), false, '应用后不能只重绘（旧缓存可能缺数据）');
  assert.equal(/saveHealthOpts\(\);[\s\S]{0,80}change'/.test(fn), false, '改勾选不立即存盘');
  // 表单按类别组织：摘要 / 图表 / 明细（失败分布、分布表、Item 明细合并到明细）
  const panel = bodyOf('function healthOptsFormHTML(opts)');
  assert.match(panel, /t\('healthStatMode'\)/, '统计方式分组');
  assert.match(panel, /t\('healthLayout'\)/, '结果布局分组');
  ['healthOptCatOverview', 'healthOptCatCharts', 'healthOptCatDetail'].forEach((k) => {
    assert.match(panel, new RegExp("t\\('" + k + "'\\)"), '类别分组：' + k);
  });
  assert.equal(/healthOptCatFailure/.test(APP), false, '「失败与消息」已合并进「明细」');
  // 统计方式：两个单选
  assert.match(panel, /name="healthStatMode" value="fields"/, '按 fields 单选');
  assert.match(panel, /name="healthStatMode" value="items"/, '按 item 单选');
  // 摘要：摘要卡；图表：5 张通过率图；明细：失败分布 + 分布表 + Item 明细
  assert.match(panel, /boxOpt\('cards', t\('healthLayoutCards'\)\)/);
  ['overall', 'channel', 'productCat', 'product', 'platform'].forEach((k) => {
    assert.match(panel, new RegExp("chartOpt\\('" + k + "'"), '图表勾选项：' + k);
  });
  assert.match(panel, /chartOpt\('failDist', t\('chartFailDist'\)\)/, '失败分布勾选项（在明细类）');
  assert.match(panel, /boxOpt\('dist', warningsEnabled\(\) \? t\('healthLayoutDist'\) : t\('healthTabErrors'\)\)/, '分布项：警告关闭时叫「错误分布」');
  assert.match(panel, /boxOpt\('items', t\('healthPerItem'\)\)/, 'Item 明细项');
  // 明细类顺序：Item 详细列表在最前，再是失败分布、错误·警告分布
  const detailAt = panel.indexOf("t('healthOptCatDetail')");
  const detailBlock = panel.slice(detailAt, detailAt + 400);
  let last = -1;
  ["t('healthPerItem')", "t('chartFailDist')", "t('healthLayoutDist')"].forEach((k) => {
    const at = detailBlock.indexOf(k);
    assert.ok(at > last, '明细类顺序不对：' + k);
    last = at;
  });
  // 草稿渲染：表单的勾选状态全部读传入的 opts
  assert.match(panel, /const o = opts \|\| HEALTH_OPTS;/, '可渲染草稿');
});

test('结果布局至少 2 项：不足时应用按钮置灰 + 即时提示', () => {
  const count = bodyOf('function healthLayoutCount(opts)');
  assert.match(APP, /const HEALTH_LAYOUT_MIN = 2;/, '下限为 2');
  assert.match(count, /let n = o\.cards \? 1 : 0;/, '统计摘要卡');
  assert.match(count, /HEALTH_CHARTS\.forEach\(function \(k\) \{ if \(o\.charts\[k\]\) n\+\+; \}\);/, '统计图表');
  assert.match(count, /if \(o\.dist\) n\+\+;/, '统计分布');
  assert.match(count, /if \(o\.items\) n\+\+;/, '统计 Item 明细');
  const fn = bodyOf('function openHealthOptions()');
  assert.match(fn, /const ok = healthLayoutCount\(draft\) >= healthLayoutMinFor\(draft\);/, '按草稿 + 可见项下限判定');
  assert.match(fn, /if \(btn\) btn\.disabled = !ok;/, '不足时置灰应用');
  assert.match(fn, /if \(warn\) warn\.hidden = ok;/, '不足时显示提示');
  assert.match(fn, /class="ho-opt-warn" hidden>' \+ esc\(t\('healthOptsMinTwo'\)\)/, '提示文案');
  assert.match(fn, /applyHealthOptsChange\(draft, e\.target\);\s*\r?\n\s*syncApplyState\(\);/, '每次勾选即时刷新状态');
  assert.match(fn, /if \(healthLayoutCount\(draft\) < healthLayoutMinFor\(draft\)\) return;/, '应用前双保险校验');
  // 样式
  assert.match(HTML, /\.tool-btn\.primary:disabled \{ opacity: \.45; cursor: not-allowed;/, '置灰样式');
  assert.match(HTML, /\.ho-opt-warn \{[^}]*color: var\(--fail\);/, '提示红色');
  // 缓存提示：标题下方安静的一行（ⓘ + 弱化色 + 细下划线），不用警示色块
  const panel = bodyOf('function healthOptsFormHTML(opts)');
  assert.match(APP, /class="ho-opts-note"><span class="ho-opts-note-ico" aria-hidden="true">ⓘ<\/span><span>' \+ esc\(t\('healthOptsCacheNote'\)\)/, '缓存提示');
  assert.match(panel, /html = '<div class="ho-opts-form">' \+\s*\r?\n\s*\/\/[^\n]*\n\s*'<div class="ho-opts-note">/, '提示位于表单顶部（标题下方）');
  assert.match(HTML, /\.ho-opts-note \{[^}]*color: var\(--muted\);/, '提示用弱化色');
  assert.match(HTML, /\.ho-opts-note \{[^}]*border-bottom: 1px solid var\(--border\);/, '细下划线分隔');
  assert.equal(/\.ho-opts-note \{[^}]*background: var\(--warn-bg\)/.test(HTML), false, '不再用警示色块');
});

test('生效：改动只写草稿，应用时存盘；换口径才重新统计', () => {
  const apply = bodyOf('function applyHealthOptsChange(opts, el)');
  assert.match(apply, /if \(el\.name === 'healthStatMode'\) \{/, '统计方式 change');
  assert.match(apply, /opts\.mode = el\.value === 'items' \? 'items' : \(el\.value === 'platforms' \? 'platforms' : 'fields'\);/, '非法值回退 fields');
  assert.match(apply, /opts\[el\.getAttribute\('data-hoopt'\)\] = !!el\.checked;/, '布局开关写入草稿');
  assert.match(apply, /opts\.charts\[el\.getAttribute\('data-hochart'\)\] = !!el\.checked;/, '图表开关写入草稿');
  assert.equal(/saveHealthOpts|repaintHealthFromCache|renderHealthBody/.test(apply), false, '写草稿时不存盘不重绘');
  const fn = bodyOf('function openHealthOptions()');
  assert.match(fn, /applyHealthOptsChange\(draft, e\.target\);/, 'change 写进草稿');
  // 恢复默认 = 回到**配置里**的默认值（config.json 的 healthOptions），仍只改草稿
  assert.match(fn, /Object\.assign\(draft, healthOptsConfigDefault\(\)\);/, '恢复默认读配置默认值');
  assert.match(APP, /function healthOptsConfigDefault\(\) \{ return normalizeHealthOpts\(HEALTH_CFG_OPTS, healthOptsDefault\(\)\); \}/,
    '配置默认值 = 内置默认值叠加 healthOptions');
});

test('按 item 统计：总数与各维度都按 item 计一次', () => {
  const totals = bodyOf('function healthTotals(h)');
  assert.match(totals, /if \(!healthPerItemMode\(\)\) return \{ total: h\.total, passed: h\.passed, failed: h\.failed, pct: ratePct\(h\.passed, h\.total\), unit: 'fields' \};/, '字段级直接用汇总');
  assert.match(totals, /const list = h\.perItem\.filter\(function \(p\) \{ return p\.total > 0; \}\);/, '只算作用域内有字段的 item');
  assert.match(totals, /const failed = list\.filter\(function \(p\) \{ return p\.failed > 0; \}\)\.length;/, '含任一失败字段即算失败 item');
  assert.match(totals, /unit: 'items'/, '标记口径');
  const group = bodyOf('function healthGroupStats(h, channel, keyOf, mode, sources)');
  assert.match(group, /const itemMode = mode === 'items' \|\| mode === 'platforms';/, '支持 item / platforms 口径');
  assert.match(group, /const id = byPid\s*\r?\n\s*\? \(it\.platformOriTradeId \|\| it\.tradeId \|\| \('#' \+ idx\)\)\s*\r?\n\s*: \(it\.tradeId \|\| it\.id \|\| \('#' \+ idx\)\);/, 'item 口径按 id 去重（platforms 按平台 Trade ID）');
  assert.match(group, /m\.set\(id, m\.get\(id\) === true \|\| failed > 0\);/, '多渠道不重复计数，任一失败即失败');
  // 概览的卡片 / 环图 / 图表都按当前口径渲染
  const paint = bodyOf('function paintHealthBody(h)');
  assert.match(paint, /const totals = healthTotals\(h\);/, '概览取当前口径总计');
  assert.match(paint, /t\('healthItemsPassed'\)/, 'item 口径下第二张卡改为「通过 Item」');
  assert.match(paint, /t\('healthPlatformItems'\)/, 'platforms 口径下前两张卡改为「Item 数(平台) / 通过 Item(平台)」');
  assert.match(paint, /t\('healthPlatformItemsPassed'\)/, 'platforms 口径的正向卡片');
  const charts = bodyOf('function healthChartsHTML(h, channel)');
  assert.match(charts, /const totals = healthTotals\(h\);/, '环图按当前口径');
  assert.match(charts, /const chList = healthGroupStats\(h, channel, function \(it, ch\) \{ return ch\.name; \}, mode, sources\);/, '图表传入口径 + 来源筛选');
  assert.match(charts, /if \(!healthChartOn\(key\)\) return '';/, '未勾选的图表不渲染');
});

test('布局生效：摘要卡 / 图表 / 分布页签 / Item 明细都受控', () => {
  const paint = bodyOf('function paintHealthBody(h)');
  assert.match(paint, /const cardsHTML = HEALTH_OPTS\.cards/, '摘要卡受控');
  assert.match(paint, /\(cardsHTML \+ \(chartsHTML \? '<div class="health-charts">' \+ chartsHTML \+ '<\/div>' : ''\)\)/, '图表受控');
  assert.match(paint, /\(\(HEALTH_OPTS\.items \|\| HEALTH_OPTS\.itemsPlatform\)/, '两个 Item 列表与分隔条整块受控');
  assert.match(paint, /t\('healthNothingShown'\)/, '全部关掉时有提示');
  const tabs = bodyOf('function healthTabsHTML(h, entries)');
  assert.match(tabs, /const distOn = APP_FEATURES\.healthDist && HEALTH_OPTS\.dist;/, '分布页签受布局选项控制');
  // 样式 + 文案
  assert.match(HTML, /\.health-datebar \.ho-opts-btn \{[^}]*margin-left: auto;/, '按钮靠右');
  assert.match(HTML, /\.health-datebar \.ho-opts-btn \{[^}]*background: var\(--accent\);/, '按钮常驻主题色（不是只在悬停时才变实色）');
  assert.match(HTML, /\.modal-backdrop\.ho-opts-backdrop \{ z-index: 60; \}/, '独立窗口叠在上层');
  assert.match(HTML, /\.ho-opt-sub \{[^}]*border-top: 1px dashed/, '布局按类别分块');
  LANGS.forEach((lang) => {
    ['healthOptionsTitle', 'healthStatMode', 'healthModeFields', 'healthModeItems', 'healthLayout',
      'healthLayoutCards', 'healthLayoutDist', 'healthItemsPassed', 'healthNothingShown',
      'healthOptCatOverview', 'healthOptCatCharts', 'healthOptCatDetail',
      'healthOptsApply', 'healthOptsReset', 'healthOptsMinTwo', 'healthOptsCacheNote'].forEach((k) => {
      assert.ok(I18N[lang][k], lang + '.' + k + ' 缺失');
    });
    assert.equal(I18N[lang].healthOptCatFailure, undefined, lang + '.healthOptCatFailure 应已移除');
  });
});

test('按 Item Id(平台) 统计：选项右侧有 ⚠️ 提醒，hover / 点击 / 键盘聚焦都显示同一段说明', () => {
  const warn = bodyOf('function healthPlatformWarnHTML()');
  assert.match(warn, /data-ho-warn="platforms"/, '提醒图标带标记');
  assert.match(warn, /role="button" tabindex="0"/, '可点击 / 可键盘聚焦');
  assert.match(warn, /class="ho-warn-tip" role="tooltip"/, '提示浮层');
  assert.match(warn, /t\('healthModePlatformsWarn'\)/, '文案 key');
  // 挂在「按 Item Id(平台) 统计」这个单选项的标签里（文字右侧）
  const form = bodyOf('function healthOptsFormHTML(opts)');
  assert.match(form, /name="healthStatMode" value="platforms"' \+ \(o\.mode === 'platforms' \? ' checked' : ''\) \+ '> ' \+ esc\(t\('healthModePlatforms'\)\) \+ healthPlatformWarnHTML\(\) \+ '<\/label>'/, '提醒在平台单选项文字右侧');
  // 点击只开关提示，不连带选中单选项
  const fn = bodyOf('function openHealthOptions()');
  assert.match(fn, /const warnIco = e\.target\.closest\('\[data-ho-warn\]'\);\s*\r?\n\s*if \(warnIco\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); warnIco\.classList\.toggle\('on'\); return; \}/, '点击开关提示');
  // 样式：默认隐藏，hover / 聚焦 / .on 时显示
  assert.match(HTML, /\.ho-warn \{ position: relative;[^}]*color: var\(--warn\);[^}]*cursor: help; \}/, '图标样式');
  assert.match(HTML, /\.ho-warn-tip \{ display: none; position: absolute;/, '浮层默认隐藏');
  assert.match(HTML, /\.ho-warn:hover \.ho-warn-tip, \.ho-warn:focus-visible \.ho-warn-tip, \.ho-warn\.on \.ho-warn-tip \{ display: block; \}/, 'hover / 聚焦 / 点击展开');
  // 文案（三语齐备，中文版与需求逐字一致）
  LANGS.forEach((lang) => { assert.ok(I18N[lang].healthModePlatformsWarn, lang + '.healthModePlatformsWarn 缺失'); });
  assert.equal(I18N['zh-CN'].healthModePlatformsWarn,
    '注意：并非所有产品均包含有效的 Item Id(平台)，而且即便存在但实际含义可能不同，为确保统计结果的合理性，建议仅限同类产品时应用该选项！');
});
