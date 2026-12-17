// 「统计选项」的两条新要求：
//   ① 过滤器（报告日期 / 报告渠道 / 平台 / 产品分类 / 产品）也进统计选项，默认只启用前三个；
//   ② 统计选项的默认值来自配置文件（config.json 的 healthOptions），「恢复默认」回到配置值。
//
// 为什么要用配置：不同部署看的东西不一样（有的只关心平台维度，有的要按产品钻）。
// 把默认值写死在代码里，只能靠每个人自己点一遍再存本地缓存；写在配置里，部署即生效，
// 而用户点过「应用」后仍然以自己的选择为准。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(p, 'utf8');
const APP = read(path.join(PUBLIC_DIR, 'app.js'));
const SCHEMA = JSON.parse(read(path.join(PUBLIC_DIR, 'config.schema.json')));
const DOCS_CONFIG = read(path.join(SRC_DIR, 'docs/CONFIG.md'));
const DOCS_README = read(path.join(SRC_DIR, 'docs/README.md'));

const CONFIG_FILES = ['config.json', 'config-dev.json', 'config-test.json', 'config-prod.json'];
const CONFIGS = CONFIG_FILES.map((f) => [f, JSON.parse(read(path.join(SRC_DIR, f)))]);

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

test('配置文件：四个配置都显式声明 healthOptions（默认按 fields 统计；prod 收起摘要卡 / 过滤器分组与两张分布）', () => {
  CONFIGS.forEach(([name, cfg]) => {
    const prod = name === 'config-prod.json';
    const ho = cfg.healthOptions;
    assert.ok(ho && typeof ho === 'object', name + ' 缺少 healthOptions');
    // 所有环境的默认统计方式统一是逐字段（用户仍可在统计选项里切到 Item / 平台口径）
    assert.equal(ho.mode, 'fields', name + ' 默认统计方式');
    // prod 下摘要卡片默认不勾选（且不可见），其余环境默认开
    assert.equal(ho.cards, prod ? false : true, name + ' 摘要卡默认值');
    assert.equal(ho.items, true, name + ' 默认显示 Item 明细');
    assert.equal(ho.itemsPlatform, true, name + ' 「Item 详细列表（平台）」默认启用（含 prod）');
    // prod：失败分布（图）与错误·警告分布（页签）默认关闭，其余图表照常
    assert.equal(ho.dist, prod ? false : true, name + ' dist 默认值');
    ['overall', 'channel', 'productCat', 'product', 'platform'].forEach((k) => {
      assert.equal(ho.charts[k], true, name + ' 图表默认全开：' + k);
    });
    assert.equal(ho.charts.failDist, prod ? false : true, name + ' failDist 默认值');
    // 四个配置的过滤器启用状态一致（日期 / 渠道 / 平台；来源渠道 / 产品分类 / 产品按需开启）
    assert.deepEqual(ho.filters, { date: true, channel: true, source: false, platform: true, category: false, product: false },
      name + ' 默认启用报告日期 / 报告渠道 / 平台（来源渠道默认不勾选）');
    if (prod) {
      // prod 把「过滤器」整组从统计选项里收起来（筛选行照旧），并让两张分布不可见
      assert.deepEqual(ho.show.filters, { date: false, channel: false, source: false, platform: false, category: false, product: false },
        'prod 统计选项里不显示过滤器分组');
      assert.equal(ho.show.dist, false, 'prod 不显示「错误·警告分布」选项');
      assert.equal(ho.show.itemsPlatform, true, 'prod 的「Item 详细列表（平台）」选项可见（用户可关）');
      assert.equal(ho.show.charts.failDist, false, 'prod 不显示「失败分布」选项');
      assert.equal(ho.show.cards, false, 'prod 不显示「摘要卡片」选项');
      assert.equal(ho.show.mode, true, 'prod 统计方式可见（默认逐字段，仍可切到 Item / 平台口径）');
    } else {
      assert.equal(ho.show, undefined, name + ' 不写 show（全部可见，避免冗余配置）');
    }
  });
});

test('schema：声明 healthOptions 及其默认值', () => {
  const ho = SCHEMA.properties.healthOptions;
  assert.ok(ho && ho.type === 'object', 'schema 应声明 healthOptions');
  assert.deepEqual(ho.properties.mode.enum, ['fields', 'items', 'platforms']);
  assert.equal(ho.properties.mode.default, 'fields');
  assert.equal(ho.properties.cards.default, true);
  assert.equal(ho.properties.dist.default, true);
  assert.equal(ho.properties.items.default, true);
  ['overall', 'channel', 'failDist', 'productCat', 'product', 'platform'].forEach((k) => {
    assert.equal(ho.properties.charts.properties[k].default, true, '图表默认：' + k);
  });
  const f = ho.properties.filters.properties;
  assert.equal(f.date.default, true);
  assert.equal(f.channel.default, true);
  assert.equal(f.platform.default, true);
  assert.equal(f.source.default, false, '来源渠道筛选器默认不勾选');
  assert.equal(f.category.default, false);
  assert.equal(f.product.default, false);
});

test('界面：配置里的 healthOptions 决定初始默认值，localStorage 仍优先', () => {
  // 读配置 → 重算 HEALTH_OPTS
  assert.match(APP, /let HEALTH_CFG_OPTS = null;/, '配置默认值的载体');
  assert.match(APP, /if \(cfg\.healthOptions && typeof cfg\.healthOptions === 'object'\) HEALTH_CFG_OPTS = cfg\.healthOptions;/,
    '从 config.json 的 healthOptions 读取默认值');
  assert.match(APP, /else warn\('config\.healthOptions 应为对象，已忽略（使用内置默认值）'\);/, '非法值给出告警并回退');
  assert.match(APP, /HEALTH_OPTS = loadHealthOpts\(\);/, '配置到达后重新推导当前选项');
  // 解析规则配置与 localStorage 共用一份
  const norm = bodyOf('function normalizeHealthOpts(raw, base)');
  assert.match(norm, /const o = base \|\| healthOptsDefault\(\);/, '缺省以 base 为准');
  assert.match(norm, /if \(raw\.filters && typeof raw\.filters === 'object'\) \{/, '读 filters');
  assert.match(norm, /HEALTH_FILTER_KEYS\.forEach\(function \(k\) \{ if \(typeof raw\.filters\[k\] === 'boolean'\) o\.filters\[k\] = raw\.filters\[k\]; \}\);/, '逐项读过滤器开关');
  // 「恢复默认」= 配置默认值（不是写死的常量）
  assert.match(APP, /function healthOptsConfigDefault\(\) \{ return normalizeHealthOpts\(HEALTH_CFG_OPTS, healthOptsDefault\(\)\); \}/,
    '配置默认值函数');
  assert.match(bodyOf('function openHealthOptions()'), /Object\.assign\(draft, healthOptsConfigDefault\(\)\);/, '恢复默认读配置');
});

test('界面：统计选项里有「过滤器」一节，五个开关都能改草稿', () => {
  const panel = bodyOf('function healthOptsFormHTML(opts)');
  assert.match(panel, /const filterOpt = function \(key, label\) \{/, '过滤器复选框渲染器');
  assert.match(panel, /t\('healthOptsFilters'\)/, '过滤器分组标题');
  // 说明行已去掉（用户要求只留分组与开关）
  assert.equal(/healthOptsFiltersHint/.test(APP), false, '不再有过滤器说明行');
  assert.equal(/healthOptsFiltersHint/.test(JSON.stringify(SCHEMA) + DOCS_CONFIG + DOCS_README), false, '文档/ schema 也不应残留该键');
  [['date', 'sidebarReportDate'], ['channel', 'colChannel'], ['platform', 'sidebarPlatform'],
    ['category', 'healthProductCategory'], ['product', 'sidebarProduct']].forEach(([k, label]) => {
    assert.match(panel, new RegExp("filterOpt\\('" + k + "', t\\('" + label + "'\\)\\)"), '过滤器开关：' + k);
  });
  // 顺序：统计方式 → 过滤器 → 结果布局
  const modeAt = panel.indexOf("t('healthStatMode')");
  const filterAt = panel.indexOf("t('healthOptsFilters')");
  const layoutAt = panel.indexOf("t('healthLayout')");
  assert.ok(modeAt < filterAt && filterAt < layoutAt, '分区顺序应为 统计方式 → 过滤器 → 结果布局');
  // 只改草稿
  const apply = bodyOf('function applyHealthOptsChange(opts, el)');
  assert.match(apply, /else if \(el\.hasAttribute\('data-hofilter'\)\) \{/, 'change 识别 data-hofilter');
  assert.match(apply, /if \(HEALTH_FILTER_KEYS\.indexOf\(k\) !== -1\) opts\.filters\[k\] = !!el\.checked;/, '只接受已知键');
});

test('行为：未启用的过滤器既不显示、也不参与统计', () => {
  const bar = bodyOf('function healthFilterBarHTML()');
  ['date', 'channel', 'platform', 'category', 'product'].forEach((k) => {
    assert.match(bar, new RegExp("if \\(healthFilterOn\\('" + k + "'\\)\\)"), '只在启用时渲染：' + k);
  });
  // 计算侧：未启用一律按「全部」（多选即空数组）
  const eff = bodyOf('function healthFilters()');
  assert.match(eff, /source: healthFilterOn\('source'\) \? HEALTH_SOURCE\.slice\(\) : \[\],/, '来源渠道未启用按空（全部）');
  assert.match(eff, /platform: healthFilterOn\('platform'\) \? HEALTH_PLATFORM\.slice\(\) : \[\],/, '平台未启用按空（全部）');
  assert.match(eff, /category: healthFilterOn\('category'\) \? HEALTH_CATEGORY\.slice\(\) : \[\],/, '产品分类未启用按空（全部）');
  assert.match(eff, /product: healthFilterOn\('product'\) \? HEALTH_PRODUCT\.slice\(\) : \[\],/, '产品未启用按空（全部）');
  const render = bodyOf('async function renderHealthBody(date, channel)');
  assert.match(render, /HEALTH_DATE = healthFilterOn\('date'\) \? date : 'ALL';/, '日期未启用按 ALL');
  assert.match(render, /HEALTH_CHANNEL = healthFilterOn\('channel'\) \? healthSelList\(channel\) : \[\];/, '渠道未启用按空（全部）');
  // 关掉的过滤器把已选值归「全部」：不留「看不见却还在过滤」的鬼状态
  assert.match(APP, /HEALTH_FILTER_KEYS\.forEach\(function \(k\) \{ if \(!draft\.filters\[k\]\) resetHealthFilterState\(k\); \}\);/,
    '应用时重置被关掉的过滤器');
  const reset = bodyOf('function resetHealthFilterState(k)');
  assert.match(reset, /if \(k === 'date'\) HEALTH_DATE = 'ALL';/, '可重置：日期');
  assert.match(reset, /else healthMultiSet\(k, \[\]\);/, '其余五个多选筛选器清空即全部');
  // 启用项变了要重建筛选行（健康总览的 DOM 只建一次，不能只重绘 #healthBody）
  assert.match(APP, /'<div class="health-filters" id="healthFilters">' \+ healthFilterBarHTML\(\) \+ '<\/div>' \+/,
    '筛选行包在可刷新容器里');
  assert.match(bodyOf('function refreshHealthFiltersBar()'),
    /const box = document\.getElementById\('healthFilters'\);\s*\r?\n\s*if \(box\) box\.innerHTML = healthFilterBarHTML\(\);/, '重建筛选行');
  assert.match(bodyOf('function openHealthOptions()'), /refreshHealthFiltersBar\(\);/, '应用选项后刷新筛选行');
  assert.match(read(path.join(PUBLIC_DIR, 'index.html')), /\.health-filters \{ display: contents; \}/, '容器不介入 flex 排版');
});

test('文档：CONFIG.md 与 README 说明了 healthOptions 与过滤器开关', () => {
  assert.match(DOCS_CONFIG, /\| `healthOptions` \| 对象 \|/, '顶层表应列出 healthOptions');
  assert.match(DOCS_CONFIG, /## 10\. `healthOptions`/, '应有 §10 章节');
  assert.match(DOCS_CONFIG, /`filters\.date`/, '应说明 filters.date');
  assert.match(DOCS_CONFIG, /未启用的过滤器 = 不存在/, '应说明未启用的过滤器不参与统计');
  assert.match(DOCS_README, /统计选项的默认值来自 `config\.json` 的 `healthOptions`/, 'README 应说明默认值来自配置');
  assert.match(DOCS_README, /「过滤器」/, 'README 应说明过滤器分组');
});

test('可见性：healthOptions.show 决定窗口里哪些项可见，整组无可见项则整组不渲染', () => {
  // show 与选项结构一一对应，省略即全部可见
  assert.match(APP, /show: \{\s*\r?\n\s*mode: true,\s*\r?\n\s*cards: true,/, '默认 show 全开');
  const norm = bodyOf('function normalizeHealthOpts(raw, base)');
  assert.match(norm, /const sh = \(raw\.show && typeof raw\.show === 'object'\) \? raw\.show : null;/, '读 show');
  assert.match(norm, /\['mode', 'cards', 'dist', 'items', 'itemsPlatform'\]\.forEach\(function \(k\) \{ if \(typeof sh\[k\] === 'boolean'\) o\.show\[k\] = sh\[k\]; \}\);/, '读组级开关');
  assert.match(norm, /HEALTH_CHARTS\.forEach\(function \(k\) \{ if \(typeof sh\.charts\[k\] === 'boolean'\) o\.show\.charts\[k\] = sh\.charts\[k\]; \}\);/, '逐张图表可见性');
  assert.match(norm, /HEALTH_FILTER_KEYS\.forEach\(function \(k\) \{ if \(typeof sh\.filters\[k\] === 'boolean'\) o\.show\.filters\[k\] = sh\.filters\[k\]; \}\);/, '逐个过滤器可见性');
  // 可见性判定（缺省可见）
  assert.match(bodyOf('function healthOptShown(o, k)'), /return s\[k\] !== false;/, '组/项：非 false 即可见');
  assert.match(bodyOf('function healthChartShown(o, k)'), /return !s\.charts \|\| s\.charts\[k\] !== false;/, '图表：缺省可见');
  assert.match(bodyOf('function healthFilterShown(o, k)'), /return !s\.filters \|\| s\.filters\[k\] !== false;/, '过滤器：缺省可见');
  // 整组：一个可见项都没有就不渲染
  const form = bodyOf('function healthOptsFormHTML(opts)');
  assert.match(form, /if \(!healthChartShown\(o, key\)\) return '';/, '单项不可见不渲染');
  assert.match(form, /if \(!healthOptShown\(o, key\)\) return '';/, '单项不可见不渲染（复选框）');
  assert.match(form, /if \(!healthFilterShown\(o, key\)\) return '';/, '单项不可见不渲染（过滤器）');
  assert.match(form, /const sub = function \(title, body\) \{\s*\r?\n\s*if \(!body\) return '';/, '子组为空则整块不渲染');
  assert.match(form, /if \(healthOptsShowStatMode\(o\)\) \{/, '统计方式整组受控');
  assert.match(form, /if \(healthOptsShowFilters\(o\)\) \{/, '过滤器整组受控');
  assert.match(form, /if \(healthOptsShowLayout\(o\)\) \{/, '结果布局整组受控');
  ['healthOptsShowSummary', 'healthOptsShowCharts', 'healthOptsShowDetail'].forEach((f) => {
    assert.match(APP, new RegExp('function ' + f + '\\(o\\)'), '子组判定：' + f);
  });
  // 全不可见时连「统计选项」按钮都不显示
  assert.match(APP, /\(healthOptsAnyVisible\(HEALTH_OPTS\)/, '按钮也按可见性渲染');
  assert.match(APP, /function healthOptsAnyVisible\(o\) \{\s*\r?\n\s*return healthOptsShowStatMode\(o\) \|\| healthOptsShowFilters\(o\) \|\| healthOptsShowLayout\(o\);/, '任一分区可见才显示按钮');
  // 下限随可见项收缩，避免管理员缩小选项集后用户点不了应用
  assert.match(bodyOf('function healthLayoutMinFor(o)'), /return Math\.min\(HEALTH_LAYOUT_MIN, visible\);/, '下限取 min(2, 可见数)');
});

test('schema：healthOptions.show 与选项结构一一对应', () => {
  const show = SCHEMA.properties.healthOptions.properties.show;
  assert.ok(show && show.type === 'object', 'schema 应声明 show');
  ['mode', 'cards', 'dist', 'items', 'itemsPlatform'].forEach((k) => {
    assert.equal(show.properties[k].type, 'boolean', 'show.' + k + ' 为布尔');
    assert.equal(show.properties[k].default, true, 'show.' + k + ' 默认 true');
  });
  ['overall', 'channel', 'failDist', 'productCat', 'product', 'platform'].forEach((k) => {
    assert.equal(show.properties.charts.properties[k].default, true, 'show.charts.' + k + ' 默认 true');
  });
  ['date', 'channel', 'platform', 'category', 'product'].forEach((k) => {
    assert.equal(show.properties.filters.properties[k].default, true, 'show.filters.' + k + ' 默认 true');
  });
});

test('配置优先：被配置隐藏（show=false）的项，本地偏好改不动（多批次统计走同一份 HEALTH_OPTS）', () => {
  const chartsSrc = APP.match(/const HEALTH_CHARTS = \[[^\]]*\];/)[0];
  const keysSrc = APP.match(/const HEALTH_FILTER_KEYS = \[[^\]]*\];/)[0];
  const defSrc = APP.match(/const HEALTH_OPT_DEFAULT = \{[\s\S]*?\n    \};/)[0];
  const keySrc = APP.match(/const HEALTH_OPT_KEY = '[^']*';/)[0];
  const factory = new Function('localStorage', 'HEALTH_CFG_OPTS', 'storageKey', [
    keySrc, chartsSrc, keysSrc, defSrc,
    bodyOf('function healthOptsDefault()'),
    bodyOf('function normalizeHealthOpts(raw, base)'),
    'function healthOptsConfigDefault() { return normalizeHealthOpts(HEALTH_CFG_OPTS, healthOptsDefault()); }',
    bodyOf('function loadHealthOpts()'),
    'return { loadHealthOpts: loadHealthOpts };',
  ].join('\n'));
  // 用户在 dev 点过「应用」留下的偏好（还带着旧版本存进去的 show）
  const prefs = {
    mode: 'fields', cards: true, dist: true, items: true, itemsPlatform: true,
    charts: { overall: true, channel: true, failDist: true, productCat: true, product: true, platform: true },
    filters: { date: true, channel: true, source: true, platform: true, category: true, product: true },
    show: { cards: true, dist: true, charts: { failDist: true }, filters: { category: true, source: true } },
  };
  const prodCfg = JSON.parse(read(path.join(SRC_DIR, 'config-prod.json'))).healthOptions;
  const o = factory({ getItem: () => JSON.stringify(prefs) }, prodCfg, (k) => k).loadHealthOpts();
  assert.equal(o.cards, false, '配置隐藏的摘要卡：偏好改不动 → 仍是配置值 false');
  assert.equal(o.dist, false, '配置隐藏的分布：偏好改不动');
  assert.equal(o.charts.failDist, false, '配置隐藏的图表：偏好改不动');
  assert.equal(o.filters.date, true, '配置隐藏的过滤器 = 管理员锁定，值仍取配置（照常生效）');
  assert.equal(o.filters.category, false, '配置隐藏且默认关的过滤器：偏好也打不开');
  assert.equal(o.show.cards, false, '显隐来自配置（旧偏好里的 show 被丢弃）');
  assert.equal(o.show.charts.failDist, false);
  assert.equal(o.show.filters.category, false);
  assert.equal(o.show.filters.source, false);
  // dev 口径（show 全开）：偏好照旧完全优先
  const devCfg = JSON.parse(read(path.join(SRC_DIR, 'config-dev.json'))).healthOptions;
  const o2 = factory({ getItem: () => JSON.stringify(prefs) }, devCfg, (k) => k).loadHealthOpts();
  assert.equal(o2.cards, true, 'dev 下用户偏好仍优先');
  assert.equal(o2.filters.category, true);
  assert.equal(o2.show.cards, true, 'dev 配置没关这项 → 可见');
});
