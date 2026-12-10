// 健康总览「筛选下总数一致性」回归测试（2026-12 第二轮口径审计）。
//
// 审计发现的 5 处不一致（现已修复）：
//   B1 5 张图没有应用「来源渠道」筛选 → 卡片「字段总数 473 / 失败 89」，失败分布合计却是 183；
//   B2 来源渠道筛选一开，未加载的 item 被 hasSource() 踢出 list → unloaded=0，「数据没加载全」提示静默消失；
//   B5 重复 item id 未校验 → 「按 Item Id 统计」图按 id 去重（少算）vs 卡片算两次；
//   B3 「缺维度」提示把被渠道 / 来源筛选排除、0 字段的 item 也算进去 → 数字偏大；
//   B4 只开「分布」页签（配置可达）时 counted=0 → 差额提示条误报「全部 item 都没参与统计」。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeHealthPure, healthDataConflicts } from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(path.join(PUBLIC_DIR, p), 'utf8');
const APP = read('app.js');
const I18N = JSON.parse(read('i18n.json'));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

function item(over) {
  return Object.assign({
    tradeId: 'T-1',
    channels: [{
      id: 1, name: 'HKTR', sources: [
        { id: 1, name: 'A', fields: [{ id: '1', name: 'f1', result: 'PASSED' }, { id: '2', name: 'f2', result: 'FAILED' }] },
        { id: 2, name: 'B', fields: [{ id: '3', name: 'f3', result: 'PASSED' }] },
      ],
    }],
    errors: [], warnings: [],
  }, over || {});
}

test('B1：图表与卡片同口径——来源筛选必须一路传到 healthGroupStats', () => {
  const group = APP.slice(APP.indexOf('function healthGroupStats('), APP.indexOf('function healthChartRow('));
  assert.match(group, /function healthGroupStats\(h, channel, keyOf, mode, sources\)/, '签名带来源筛选');
  assert.match(group, /const srcs = healthSelList\(sources\);/, '来源筛选归一成数组');
  assert.match(group, /\(ch\.sources \|\| \[\]\)\.forEach\(function \(s\) \{\s*\n\s*if \(srcs\.length && \(!s \|\| srcs\.indexOf\(s\.name\) === -1\)\) return;/, '字段循环按来源收窄');
  assert.match(group, /if \(!itemMode\) \{\s*\n\s*\/\/[^\n]*\n\s*if \(!total\) return;/, '收窄后 0 字段的维度不建行');
  const charts = APP.slice(APP.indexOf('function healthChartsHTML('), APP.indexOf('// 「Item 详细列表」的搜索词'));
  assert.match(charts, /const sources = healthFilters\(\)\.source;/, '图表取当前来源筛选');
  assert.equal((charts.match(/mode, sources\)/g) || []).length, 4, '四个维度全部传入来源筛选');
  // 核心口径（core 侧）作为对照：来源 B 只该算它自己的字段
  const h = computeHealthPure([item()], 'ALL', 'ALL', {}, null, { source: ['B'] });
  assert.equal(h.total, 1, '来源 B 只有 1 个字段');
  assert.equal(h.failed, 0);
});

test('B2：来源筛选不能把未加载的 item 吞掉（unloaded 提示条不允许消失）', () => {
  const loaded = item({ tradeId: 'T-1' });
  const stub = { tradeId: 'T-2', summary: { total: 5, failed: 2 } }; // 多文件清单条目（未加载）
  const all = computeHealthPure([loaded, stub], 'ALL', 'ALL', {});
  assert.equal(all.unloaded, 1);
  assert.equal(all.items.length, 2);
  const src = computeHealthPure([loaded, stub], 'ALL', 'ALL', {}, null, { source: ['B'] });
  assert.equal(src.unloaded, 1, '来源筛选下仍然算“未加载”，提示条不能消失');
  assert.equal(src.items.length, 2, '未加载的 item 留在作用域里（0 字段处理）');
  assert.equal(src.counted, 1, '只有真正有字段的 item 参与');
  // 已加载且不含该来源的 item 仍应被排除
  const onlyA = item({ tradeId: 'T-3', channels: [{ id: 1, name: 'HKTR', sources: [{ id: 1, name: 'A', fields: [{ id: '1', name: 'f', result: 'PASSED' }] }] }] });
  assert.equal(computeHealthPure([onlyA], 'ALL', 'ALL', {}, null, { source: ['B'] }).items.length, 0);
});

test('B5：重复 item id 判为数据错误（否则按 Item Id 统计会少算）', () => {
  const c = healthDataConflicts([item({ tradeId: 'T-DUP' }), item({ tradeId: 'T-DUP' }), item({ tradeId: 'T-ONE' })]);
  assert.deepEqual(c.dupIds, [{ id: 'T-DUP', count: 2 }]);
  assert.deepEqual(healthDataConflicts([item({ tradeId: 'T-A' })]).dupIds, []);
  const render = APP.slice(APP.indexOf('async function renderHealthBody(date, channel)'), APP.indexOf('async function openHealthOverview()'));
  assert.match(render, /HEALTH_DECL_ERRORS\.dupIds\.length/, '命中重复 id 也要中止统计');
  const fn = APP.slice(APP.indexOf('function healthDeclErrorText(c)'), APP.indexOf('// 「统计中止 / 统计出错」的统一呈现'));
  assert.match(fn, /t\('healthBadItemIdDup'\)/, '有专门的文案键');
  LANGS.forEach((lang) => {
    const t = I18N[lang].healthBadItemIdDup;
    assert.equal(typeof t, 'string', lang + ' 缺 healthBadItemIdDup');
    assert.match(t, /\{n\}/, lang + ' 需要 {n}');
    assert.match(t, /\{detail\}/, lang + ' 需要 {detail}');
  });
});

test('B3：缺维度提示只统计参与统计的 item（被渠道 / 来源排除的不算）', () => {
  const fn = APP.slice(APP.indexOf('function healthDimMissingCounts(h)'), APP.indexOf('function healthBadSummaryCount()'));
  assert.match(fn, /if \(!h \|\| !h\.items \|\| !h\.perItem \|\| !h\.perItem\.length\) return null;/, '没算 perItem 就不提示（宁可不提示也不给错数）');
  assert.match(fn, /h\.perItem\.forEach\(function \(p\) \{ if \(p\.total > 0\) live\.add\(p\.id\); \}\);/, '只收参与统计的 id');
  assert.match(fn, /if \(!live\.has\(it\.tradeId\)\) return;/, '0 字段的 item 不计入缺维度');
  // 行为：item 缺 platform 但被渠道筛选排除 → 不该算进“缺平台”
  const noPlat = item({ tradeId: 'T-1' });
  delete noPlat.platform;
  const h = computeHealthPure([noPlat], 'ALL', ['JSFA'], {}); // 该 item 没有 JSFA → 0 字段
  assert.equal(h.perItem.filter((p) => p.total > 0).length, 0, '没有参与统计的 item');
});

test('B4：没算过 fields / perItem 时不渲染差额提示（配置可达：只开分布页签）', () => {
  const paint = APP.slice(APP.indexOf('function paintHealthBody(h)'), APP.indexOf('function repaintHealthFromCache()'));
  assert.match(paint, /const planNow = healthComputePlan\(\);/, '按当前计算计划判断');
  assert.match(paint, /const unitKnown = !!\(planNow\.fields \|\| planNow\.perItem\);/, '两者都没开时无法判断参与数');
  assert.match(paint, /const scopeOutN = unitKnown \? Math\.max\(0, h\.items\.length - participatingN - unloadedN\) : 0;/, '不知道就不提示');
});

test('组合矩阵：渠道 × 来源 × item 级筛选后，卡片口径与明细一致', () => {
  const items = [
    item({ tradeId: 'T-1', platform: 'P-A', productCategory: 'IR', product: 'IRS' }),
    item({ tradeId: 'T-2', platform: 'P-B', productCategory: 'FX', product: 'FXO' }),
    // 只有来源 A 的 item：来源 B 筛选下应整体不参与
    item({ tradeId: 'T-3', platform: 'P-A', productCategory: 'IR', product: 'IRS', channels: [{ id: 1, name: 'HKTR', sources: [{ id: 1, name: 'A', fields: [{ id: '9', name: 'f', result: 'FAILED' }] }] }] }),
  ];
  const h = computeHealthPure(items, 'ALL', ['HKTR'], {}, { fields: true, perItem: true, counts: true, agg: true }, { source: ['B'] });
  assert.equal(h.items.length, 2, 'T-3 不含来源 B → 不进作用域');
  assert.equal(h.counted, 2);
  assert.equal(h.total, 2, '每个 item 只有来源 B 的 1 个字段');
  const rows = h.perItem.filter((p) => p.total > 0);
  assert.equal(rows.length, h.counted, '明细行数 = counted（卡片分母）');
  assert.equal(rows.reduce((s, r) => s + r.total, 0), h.total, '明细字段之和 = 字段总数');
  // 叠加平台筛选后仍自洽
  const p = computeHealthPure(items, 'ALL', ['HKTR'], {}, { fields: true, perItem: true, counts: true, agg: true }, { source: ['B'], platform: ['P-A'] });
  assert.equal(p.counted, 1);
  assert.equal(p.total, 1);
  assert.equal(p.perItem.filter((r) => r.total > 0).length, 1);
});
