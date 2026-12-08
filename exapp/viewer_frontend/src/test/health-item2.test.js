// 「Item 详细列表（平台）」：按平台 Trade ID 合并统计。
//
// 需求：同一个平台 Trade ID（item.platformOriTradeId）下的多个 item 合成一行，
// 字段数 / 通过 / 失败直接相加，通过率按合计算；没有平台 Trade ID 的 item 自成一组。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeHealthPure, healthGroupsPure } from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(p, 'utf8');
const APP = read(path.join(PUBLIC_DIR, 'app.js'));
const I18N = JSON.parse(read(path.join(PUBLIC_DIR, 'i18n.json')));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

// 取 app.js 里某个函数的完整源码（按花括号配对，避免被后面的代码截断）。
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

const field = (id, ok) => ({ id: id, name: 'f' + id, result: ok ? 'PASSED' : 'FAILED' });
const item = (id, pid, fields) => ({
  tradeId: id,
  platformOriTradeId: pid,
  reportDate: '2024-08-10',
  channels: [{ id: 1, name: 'HKTR', sources: [{ id: 1, name: 'S1', fields: fields }] }],
  errors: [], warnings: [],
});

function sample() {
  return [
    // 同一个平台 Trade ID 下两个 item：3 个字段（2 通过 1 失败）+ 1 个字段（1 通过）
    item('T1', 'PT-1', [field('1', true), field('2', true), field('3', false)]),
    item('T2', 'PT-1', [field('1', true)]),
    // 另一个平台 Trade ID
    item('T3', 'PT-2', [field('1', false), field('2', false)]),
    // 没有平台 Trade ID：自成一组（用自身 id 当键）
    item('T4', '', [field('1', true), field('2', true)]),
  ];
}

test('computeHealthPure：perItem 带上平台 Trade ID（pid），供合并统计用', () => {
  const h = computeHealthPure(sample(), 'ALL', 'ALL', {});
  assert.deepEqual(h.perItem.map((p) => p.id), ['T1', 'T2', 'T3', 'T4']);
  assert.deepEqual(h.perItem.map((p) => p.pid), ['PT-1', 'PT-1', 'PT-2', '']);
});

test('healthGroupsPure：同一平台 Trade ID 合并成一行，数字直接相加', () => {
  const h = computeHealthPure(sample(), 'ALL', 'ALL', {});
  const groups = healthGroupsPure(h.perItem);
  // 按失败数降序：PT-2（2 失败）> PT-1（1 失败）> T4（0 失败）
  assert.deepEqual(groups.map((g) => g.id), ['PT-2', 'PT-1', 'T4']);
  const g1 = groups.find((g) => g.id === 'PT-1');
  assert.equal(g1.items, 2, '组内 item 数');
  assert.equal(g1.total, 4, '字段数 = 3 + 1');
  assert.equal(g1.failed, 1);
  assert.equal(g1.passed, 3);
  assert.deepEqual(g1.ids, ['T1', 'T2'], '保留组内 item id（悬停可看）');
  const g2 = groups.find((g) => g.id === 'PT-2');
  assert.deepEqual([g2.items, g2.total, g2.passed, g2.failed], [1, 2, 0, 2]);
  const g3 = groups.find((g) => g.id === 'T4');
  assert.deepEqual([g3.items, g3.total, g3.passed, g3.failed], [1, 2, 2, 0], '没有平台 Trade ID 的 item 自成一组');
  // 合并总数与逐 item 总数一致（不会多算 / 少算）
  const sum = groups.reduce((a, g) => a + g.total, 0);
  assert.equal(sum, h.total);
  assert.equal(groups.reduce((a, g) => a + g.failed, 0), h.failed);
});

test('healthGroupsPure：作用域内 0 字段的 item 不列（与 Item 详细列表同口径）', () => {
  const h = computeHealthPure([item('T1', 'PT-1', []), item('T2', 'PT-1', [field('1', true)])], 'ALL', 'ALL', {});
  const groups = healthGroupsPure(h.perItem);
  assert.equal(groups.length, 1);
  assert.deepEqual([groups[0].items, groups[0].total], [1, 1], '空 item 不进任何组');
  assert.deepEqual(healthGroupsPure([]), [], '空输入安全');
  assert.deepEqual(healthGroupsPure(null), [], 'null 安全');
});

test('界面：统计选项里有「Item 详细列表 2」，下层多一个页签，按平台 Trade ID 合并', () => {
  assert.match(APP, /itemsPlatform: true,/, '默认开启');
  assert.match(APP, /show: \{[\s\S]{0,400}itemsPlatform: true,/, '默认在统计选项里可见');
  const form = APP.slice(APP.indexOf('function healthOptsFormHTML(opts)'), APP.indexOf('function openHealthOptions()'));
  assert.match(form, /boxOpt\('itemsPlatform', t\('healthPerItem2'\)\)/, '明细分组里有这个开关');
  // 计划：开这个统计项时才需要逐 item 数据
  assert.match(APP, /perItem: !!\(HEALTH_OPTS\.items \|\| HEALTH_OPTS\.itemsPlatform \|\| itemMode\)/, '需要 perItem');
  // 下层页签：两个可切换项，切页签只重绘不重算
  const sub = APP.slice(APP.indexOf('function healthItemTierHTML('), APP.indexOf('// 上下两层之间的拖动分隔'));
  assert.match(sub, /key: 'items2'/, '新增页签');
  assert.match(sub, /healthPerItem2Total/, '带「共 N 组」');
  assert.match(sub, /healthPerItem2Tip/, '带合并口径提示');
  assert.match(APP, /HEALTH_ITEM_TAB = tab2\.getAttribute\('data-htab2'\);[\s\S]{0,60}repaintHealthFromCache\(\);/, '切页签只重绘');
  // 表格：平台 Trade ID / Item 数 / 通过 / 失败 / 字段总数 / 通过率 / 分布
  const table = APP.slice(APP.indexOf('function renderHealthPerItem2('), APP.indexOf("/* ---------- 健康总览进度条"));
  assert.match(table, /healthColPlatformTrade/, '平台 Trade ID 列');
  assert.match(table, /healthColItems/, 'Item 数列');
  assert.match(table, /rateText2\(g\.passed, g\.total\)/, '通过率两位小数、与其它表一致');
  assert.match(table, /id="healthItem2Search"/, '独立搜索框');
  assert.match(table, /healthPagerHTML\('items2'/, '独立分页');
  assert.match(APP, /const groupEntries = HEALTH_OPTS\.itemsPlatform \? healthItem2Entries\(h\) : \[\];/, '关掉时不算');
});

test('文案：三语言齐备（Item 详细列表（平台）/ 列名 / 搜索框）', () => {
  LANGS.forEach((lang) => {
    ['healthPerItem2', 'healthPerItem2Total', 'healthPerItem2Tip',
      'healthColPlatformTrade', 'healthColItems', 'healthItem2Search', 'healthItem2NoMatch'].forEach((k) => {
      assert.ok(I18N[lang][k], lang + '.' + k + ' 缺失');
    });
  });
  assert.match(I18N['zh-CN'].healthPerItem2, /Item 详细列表（平台）/);
  assert.match(I18N['zh-HK'].healthPerItem2, /Item 詳細列表（平台）/);
  assert.match(I18N['en'].healthPerItem2, /\(platform\)/);
});

test('配置键名：items2 → itemsPlatform（四份配置 + schema 同步，旧键名仍兼容）', () => {
  ['config.json', 'config-dev.json', 'config-test.json', 'config-prod.json'].forEach((f) => {
    const cfg = JSON.parse(read(path.join(SRC_DIR, f)));
    const ho = cfg.healthOptions;
    assert.equal(typeof ho.itemsPlatform, 'boolean', f + ' 应带 itemsPlatform');
    assert.equal(ho.items2, undefined, f + ' 不应再有旧键名 items2');
    if (ho.show) {
      assert.equal(typeof ho.show.itemsPlatform, 'boolean', f + ' show.itemsPlatform');
      assert.equal(ho.show.items2, undefined, f + ' show 里不应再有旧键名');
    }
  });
  const schema = JSON.parse(read(path.join(PUBLIC_DIR, 'config.schema.json')));
  assert.ok(schema.properties.healthOptions.properties.itemsPlatform, 'schema 应声明 itemsPlatform');
  assert.equal(schema.properties.healthOptions.properties.items2, undefined, 'schema 不再声明旧键名');
  assert.ok(schema.properties.healthOptions.properties.show.properties.itemsPlatform, 'schema.show 同步');
});

test('兼容：旧 localStorage / 旧配置里的 items2 仍能读回（新键优先）', () => {
  const src = bodyOf('function normalizeHealthOpts(raw, base)');
  const norm = new Function('HEALTH_CHARTS', 'HEALTH_FILTER_KEYS', src + '\nreturn normalizeHealthOpts;')(['overall'], ['date']);
  const base = () => ({
    mode: 'fields', cards: true, charts: { overall: true }, dist: true, items: true, itemsPlatform: true,
    filters: { date: true },
    show: { mode: true, cards: true, charts: { overall: true }, dist: true, items: true, itemsPlatform: true, filters: { date: true } },
  });
  assert.equal(norm({ items2: false }, base()).itemsPlatform, false, '旧键名 items2 仍生效');
  assert.equal(norm({ itemsPlatform: false, items2: true }, base()).itemsPlatform, false, '同时存在时以新键为准');
  assert.equal(norm({ show: { items2: false } }, base()).show.itemsPlatform, false, 'show 也兼容旧键名');
  assert.equal(norm({ show: { itemsPlatform: false, items2: true } }, base()).show.itemsPlatform, false, 'show 新键优先');
});
