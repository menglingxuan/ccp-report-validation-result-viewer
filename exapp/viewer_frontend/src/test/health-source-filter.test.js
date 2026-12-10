// 健康总览「统计选项 → 筛选器 → 来源渠道」回归测试。
//
// 需求：筛选器新增「来源渠道」，位置在「平台」之后，默认不勾选（= 不显示该下拉、不参与统计）。
//
// 来源渠道和平台 / 产品分类 / 产品不同：它不是 item 自身的一个字符串属性，而是
// `item.channels[].sources[]` 的子维度。所以筛选必须做两件事，缺一条数字就会错：
//   ① 过滤 item：当前渠道作用域里没有这个来源渠道的 item 不参与；
//   ② 收窄字段循环：命中的 item 里，**其它来源渠道的字段**也不能算进字段总数；
// 另加：带 source 的消息（错误 / 警告）同样只算该来源；item 级消息（无 source）跟着 item 走。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeHealthPure, computeHealthChunked, normalizeHealthFilters,
} from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(path.join(PUBLIC_DIR, p), 'utf8');
const APP = read('app.js');
const I18N = JSON.parse(read('i18n.json'));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

// 一个 item：HKTR 下两个来源渠道（A：1 通过 1 失败；B：2 通过），JSFA 下只有 A。
function itemWithTwoSources(over) {
  return Object.assign({
    tradeId: 'T-1', reportDate: '2024-08-10', platform: 'P',
    channels: [
      {
        id: 1, name: 'HKTR', sources: [
          { id: 1, name: '来源渠道 A', fields: [{ id: '1', name: 'f1', result: 'PASSED' }, { id: '2', name: 'f2', result: 'FAILED' }] },
          { id: 2, name: '来源渠道 B', fields: [{ id: '3', name: 'f3', result: 'PASSED' }, { id: '4', name: 'f4', result: 'PASSED' }] },
        ],
      },
      {
        id: 2, name: 'JSFA', sources: [
          { id: 1, name: '来源渠道 A', fields: [{ id: '5', name: 'f5', result: 'PASSED' }] },
        ],
      },
    ],
    errors: [], warnings: [],
  }, over || {});
}

test('不过滤（source 为空）时行为与之前完全一致', () => {
  const h = computeHealthPure([itemWithTwoSources()], 'ALL', 'ALL', {});
  assert.equal(h.total, 5, '两个渠道下所有来源的字段都算');
  assert.equal(h.passed, 4);
  assert.equal(h.failed, 1);
  assert.equal(h.counted, 1);
  assert.deepEqual(normalizeHealthFilters({}), { platform: [], category: [], product: [], source: [] });
  assert.deepEqual(normalizeHealthFilters({ source: 'ALL' }), { platform: [], category: [], product: [], source: [] }, "'ALL' 等同不传");
});

test('字段循环收窄：只算选中来源渠道下的字段（不是整个 item）', () => {
  const it = itemWithTwoSources();
  const a = computeHealthPure([it], 'ALL', 'ALL', {}, null, { source: '来源渠道 A' });
  assert.equal(a.total, 3, 'HKTR.A(2) + JSFA.A(1)');
  assert.equal(a.passed, 2);
  assert.equal(a.failed, 1);
  const b = computeHealthPure([it], 'ALL', 'ALL', {}, null, { source: '来源渠道 B' });
  assert.equal(b.total, 2, '只有 HKTR.B');
  assert.equal(b.passed, 2);
  assert.equal(b.failed, 0);
  assert.equal(b.counted, 1);
});

test('与「报告渠道」叠加：按渠道 + 来源两个作用域同时收窄', () => {
  const it = itemWithTwoSources();
  const h = computeHealthPure([it], 'ALL', 'JSFA', {}, null, { source: '来源渠道 A' });
  assert.equal(h.total, 1, 'JSFA 下只有来源渠道 A 的 1 个字段');
  assert.equal(h.passed, 1);
  // JSFA 下没有来源渠道 B → 整个 item 不参与（counted = 0、明细表没有它）
  const none = computeHealthPure([it], 'ALL', 'JSFA', {}, null, { source: '来源渠道 B' });
  assert.equal(none.total, 0);
  assert.equal(none.counted, 0);
  assert.equal(none.perItem.filter((r) => r.total > 0).length, 0, '没有字段进统计的 item 不进明细');
});

test('无该来源渠道的 item 直接不参与统计（含 perItem / 消息）', () => {
  const withA = itemWithTwoSources({ tradeId: 'T-A' });
  const onlyB = itemWithTwoSources({
    tradeId: 'T-B',
    channels: [{ id: 1, name: 'HKTR', sources: [{ id: 2, name: '来源渠道 B', fields: [{ id: '9', name: 'f9', result: 'FAILED' }] }] }],
    errors: [{ type: 'runtimeError' }], // item 级消息：item 不参与时也不该计入
  });
  const h = computeHealthPure([withA, onlyB], 'ALL', 'ALL', {}, null, { source: '来源渠道 A' });
  assert.equal(h.total, 3, '只有 T-A 的来源渠道 A');
  assert.equal(h.errors, 0, 'T-B 不参与 → 它的 item 级消息也不计入');
  assert.deepEqual(h.perItem.map((r) => r.id), ['T-A'], '明细只留参与统计的 item');
});

test('消息按来源渠道过滤：带 source 的消息只算该来源，item 级消息跟着 item 走', () => {
  const it = itemWithTwoSources({
    errors: [
      { type: 'xpathError', channel: 'HKTR', source: '来源渠道 A' },
      { type: 'xpathError', channel: 'HKTR', source: '来源渠道 B' },
      { type: 'runtimeError' }, // 无 source → 跟着 item
    ],
  });
  const a = computeHealthPure([it], 'ALL', 'ALL', {}, null, { source: '来源渠道 A' });
  assert.equal(a.errors, 2, '来源 A 的 1 条 + 无 source 的 1 条');
  assert.deepEqual(Object.keys(a.errAgg).sort(), ['runtimeError|', 'xpathError|HKTR']);
  const b = computeHealthPure([it], 'ALL', 'ALL', {}, null, { source: '来源渠道 B' });
  assert.equal(b.errors, 2, '来源 B 的 1 条 + 无 source 的 1 条');
});

test('分块计算与整批计算在来源筛下完全一致', () => {
  const items = [];
  for (let i = 0; i < 9; i++) items.push(itemWithTwoSources({ tradeId: 'T-' + i }));
  const filters = { source: '来源渠道 B' };
  const whole = computeHealthPure(items, 'ALL', 'ALL', {}, null, filters);
  const chunked = computeHealthChunked(items, 'ALL', 'ALL', {}, null, 2, null, filters);
  assert.deepEqual(
    { total: chunked.total, passed: chunked.passed, failed: chunked.failed, counted: chunked.counted },
    { total: whole.total, passed: whole.passed, failed: whole.failed, counted: whole.counted },
  );
});

test('界面：下拉在平台之后、默认不勾选，且配置 / 文案齐备', () => {
  // 筛选行顺序：报告渠道 → 来源渠道 → 平台 → 产品分类 → 产品（都是多选按钮）
  const bar = APP.slice(APP.indexOf('function healthFilterBarHTML()'), APP.indexOf('function refreshHealthFiltersBar()'));
  const iChannel = bar.indexOf("healthFilterMultiHTML('channel')");
  const iSource = bar.indexOf("healthFilterMultiHTML('source')");
  const iPlatform = bar.indexOf("healthFilterMultiHTML('platform')");
  const iCategory = bar.indexOf("healthFilterMultiHTML('category')");
  assert.ok(iChannel !== -1 && iSource !== -1 && iPlatform !== -1 && iCategory !== -1, '筛选行应为多选按钮');
  assert.ok(iChannel < iSource && iSource < iPlatform && iPlatform < iCategory, '来源渠道紧跟在「报告渠道」之后');
  // 统计选项窗口里的开关顺序同样紧跟在渠道后
  const form = APP.slice(APP.indexOf('function healthOptsFormHTML(opts)'), APP.indexOf('function openHealthOptions()'));
  assert.ok(form.indexOf("filterOpt('channel'") < form.indexOf("filterOpt('source'"), '统计选项里来源渠道紧跟报告渠道');
  assert.ok(form.indexOf("filterOpt('source'") < form.indexOf("filterOpt('platform'"), '统计选项里来源渠道在平台之前');
  assert.match(form, /filterOpt\('source', t\('colSource'\)\)/, '开关文案复用「来源渠道」');
  // 默认不勾选
  assert.match(APP, /filters: \{ date: true, channel: true, source: false, platform: true, category: false, product: false \}/);
  // 改动勾选要重新统计（不能复用缓存）
  assert.match(APP, /const hm = e\.target\.closest\('\[data-hmulti\]'\);\s*\n\s*if \(hm\) \{ openHealthMulti\(hm, hm\.getAttribute\('data-hmulti'\)\); return; \}/, '筛选行是复选浮层');
  assert.match(APP, /healthMultiSet\(key, vals\);\s*\n\s*updateHealthMultiBtn\(key\);\s*\n[\s\S]{0,120}renderHealthBody\(HEALTH_DATE, HEALTH_CHANNEL\);/, '勾选后重新统计');
  // 缓存键要带上来源渠道，否则切换后仍拿旧结果
  assert.match(APP, /return \[f\.source\.join\(','\), f\.platform\.join\(','\), f\.category\.join\(','\), f\.product\.join\(','\)\]\.join\('\|'\);/, '筛选签名含来源渠道');
  LANGS.forEach((lang) => {
    assert.ok(I18N[lang].healthAllSources, lang + ' 缺少 healthAllSources');
  });
});
