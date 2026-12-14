// 健康总览「数据兜底 → 数据错误」回归测试（2026-12 兜底审计）。
//
// 审计结论：有两类「以前靠兜底给出看起来正常数字」的情况，全部改为**报错并中止统计**：
//   ① item 没有稳定标识（tradeId）：明细表只能渲染 undefined；pid/id 都缺的 item 会被
//      healthGroupsPure 静默并成同一组（键 undefined）——数字被悄悄合并。
//   ② 启用渠道 / 来源渠道名称为空（id 未在顶层声明表声明）：字段仍然计入「字段总数」
//      （enabledChannelsOf 不看名称），但图表维度键为空会被 healthGroupStats 跳过 ——
//      「卡片总数 ≠ 各渠道图之和」，而且没有任何提示。
//
// 另外三处「静默」也一并修掉：
//   ③ 预校验自己抛异常时不再吞掉（否则真正的数据错误会被放过）；
//   ④ 聚合 key 里类型 / 渠道名自带的 `|` 先转义，展示时复原（否则类型里带 `|` 会切错位）；
//   ⑤ 空维度图表回落「无记录」空态，而不是一片空白。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  healthDataConflicts, messageChannelConflicts, computeHealthPure, healthGroupsPure,
} from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(path.join(PUBLIC_DIR, p), 'utf8');
const APP = read('app.js');
const I18N = JSON.parse(read('i18n.json'));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

function item(over) {
  return Object.assign({
    tradeId: 'T-1',
    channels: [
      { id: 1, name: 'HKTR', sources: [{ id: 1, name: '来源渠道 A', fields: [{ id: '1', name: 'f1', result: 'PASSED' }] }] },
    ],
    errors: [], warnings: [],
  }, over || {});
}

test('healthDataConflicts：正常数据（含禁用渠道）不报错', () => {
  const ok = item({
    channels: [
      { id: 1, name: 'HKTR', sources: [{ id: 1, name: 'A', fields: [] }] },
      // 禁用渠道即使没名字也不参与统计，不该阻断
      { id: 2, enabled: false, sources: [{ id: 1, fields: [] }] },
    ],
  });
  const c = healthDataConflicts([ok]);
  assert.deepEqual(c.badIds, []);
  assert.deepEqual(c.badNames, []);
  // 未加载的 item（多文件清单条目）由「数据没加载全」负责
  const stub = healthDataConflicts([{ tradeId: 'T-2' }]);
  assert.deepEqual(stub.badIds, []);
  assert.deepEqual(stub.badNames, []);
  assert.deepEqual(healthDataConflicts(null), { badIds: [], badNames: [], dupIds: [] });
});

test('healthDataConflicts：缺 tradeId（缺失 / 空串 / 非字符串）→ 命中 badIds', () => {
  const c = healthDataConflicts([
    item({ tradeId: undefined }),
    item({ tradeId: '   ' }),
    item({ tradeId: 123 }),
    item({ tradeId: 'T-OK' }),
  ]);
  assert.deepEqual(c.badIds.map((x) => x.index), [0, 1, 2], '按下标标出，缺 id 时用于定位');
  assert.equal(c.badNames.length, 0);
  // 有平台 Item Id 时一并带出，便于提示里说清是哪个 item
  const withPid = healthDataConflicts([{ tradeId: '', platformOriTradeId: 'PT-9' }]);
  assert.deepEqual(withPid.badIds, [{ index: 0, pid: 'PT-9' }]);
});

test('healthDataConflicts：启用渠道 / 来源渠道名称为空 → 命中 badNames', () => {
  const c = healthDataConflicts([
    item({ tradeId: 'T-A', channels: [{ id: 1, name: '', sources: [] }] }),
    item({ tradeId: 'T-B', channels: [{ id: 2, name: 'JSFA', sources: [{ id: 3, name: ' ' }] }] }),
    item({ tradeId: 'T-C', channels: [{ name: 'HKTR', sources: [] }] }), // 没有 id：用 #下标 展示
  ]);
  assert.deepEqual(c.badNames, [
    { id: 'T-A', channels: ['1'], sources: [] },
    { id: 'T-B', channels: [], sources: ['2/3'] },
  ], '只有启用渠道才校验');
});

test('为什么必须报错：空名渠道的字段会计入总数，却被图表静默跳过', () => {
  const it = item({ channels: [{ id: 1, name: '', sources: [{ id: 1, name: 'A', fields: [
    { id: '1', name: 'f1', result: 'PASSED' }, { id: '2', name: 'f2', result: 'FAILED' },
  ] }] }] });
  const h = computeHealthPure([it], 'ALL', 'ALL', {});
  assert.equal(h.total, 2, '字段总数照算（这就是“看起来正常”的来源）');
  // 图表按 ch.name 分组，空名在 healthGroupStats 里被 `if (!key) return` 跳过 → 卡片 2、图 0
  assert.equal(it.channels[0].name, '');
  assert.equal(healthDataConflicts([it]).badNames.length, 1, '所以判定为数据错误');
});

test('为什么必须报错：pid 与 id 都缺的 item 会被静默并成同一组', () => {
  const perItem = [
    { id: undefined, pid: '', total: 2, failed: 1 },
    { id: undefined, pid: '', total: 3, failed: 0 },
  ];
  const groups = healthGroupsPure(perItem);
  assert.equal(groups.length, 1, '旧行为：两条无关 item 合成一组（键 undefined）');
  assert.equal(groups[0].items, 2);
  assert.equal(healthDataConflicts([
    { tradeId: undefined }, { tradeId: null },
  ]).badIds.length, 2, '新行为：判定为数据错误');
});

test('渠道 id 校验只认数据里真实声明的正整数 id（不再按预设 / 下标猜）', () => {
  // 渠道没写 id（老数据）：以前 channelIdOf 会按名称预设 / 下标补一个，可能“碰巧对上”而漏报
  const legacy = item({ channels: [{ name: 'HKTR', sources: [] }] });
  const bad = messageChannelConflicts([item(Object.assign({}, legacy, { errors: [{ type: 'e', channelId: 1 }] }))]);
  assert.equal(bad.length, 1, 'channelId=1 不再因为“第 1 个渠道”被当成合法引用');
  assert.deepEqual(bad[0].refs.map((r) => r.channel), ['#1']);
  // 写了 id 且命中 → 合法
  assert.deepEqual(messageChannelConflicts([item({ errors: [{ type: 'e', channelId: 1 }] })]), []);
});

test('接线：预校验三项都在统计前跑，命中即报错中止；校验自身抛异常不吞', () => {
  const render = APP.slice(APP.indexOf('async function renderHealthBody(date, channel)'), APP.indexOf('async function openHealthOverview()'));
  assert.match(render, /HEALTH_DECL_ERRORS = healthDataConflicts\(scopeItems\);/, '统计前先跑 item 标识 / 渠道名校验');
  assert.match(render, /if \(HEALTH_DECL_ERRORS\.badIds\.length \|\| HEALTH_DECL_ERRORS\.badNames\.length \|\| HEALTH_DECL_ERRORS\.dupIds\.length\) \{[\s\S]{0,200}healthProgressFail\(\);[\s\S]{0,160}paintHealthEmpty\(healthNoticeHTML\('err', healthDeclErrorText\(HEALTH_DECL_ERRORS\)\)\);[\s\S]{0,40}return;/, '命中后报错并 return');
  const declAt = render.indexOf('if (HEALTH_DECL_ERRORS.badIds.length');
  const computeAt = render.indexOf('computeHealthWorker(');
  assert.ok(declAt > 0 && computeAt > 0 && declAt < computeAt, '校验必须在计算之前');
  // 预校验的 catch 不再静默清空：先记 preErr，再报「统计出错」并 return
  assert.match(render, /catch \(e\) \{[\s\S]{0,320}preErr = String\(\(e && e\.message\) \|\| e\);/, '预校验异常要记下来');
  assert.match(render, /if \(preErr\) \{[\s\S]{0,160}healthStatsError[\s\S]{0,120}return;/, '异常也要报错中止，而不是继续统计');
  // 文案拼装：两类都列前 3 个，其余折叠
  const fn = APP.slice(APP.indexOf('function healthDeclErrorText(c)'), APP.indexOf('// 「统计中止 / 统计出错」的统一呈现'));
  assert.match(fn, /c\.badIds\.slice\(0, 3\)/, '最多列 3 个 item');
  assert.match(fn, /c\.badNames\.slice\(0, 3\)/, '最多列 3 个 item');
  assert.match(fn, /t\('healthBadMsgRefMore'\)/, '其余折叠成「等 N 个」');
});

test('文案：三语带 {n} / {detail}；提示条文案齐备', () => {
  ['healthBadItemId', 'healthBadDeclName'].forEach((k) => {
    LANGS.forEach((lang) => {
      assert.equal(typeof I18N[lang][k], 'string', lang + ' 缺 ' + k);
      assert.match(I18N[lang][k], /\{n\}/, lang + '.' + k + ' 需要 {n}');
      assert.match(I18N[lang][k], /\{detail\}/, lang + '.' + k + ' 需要 {detail}');
    });
  });
  ['healthDimMissingPlatform', 'healthDimMissingCategory', 'healthDimMissingProduct',
    'healthNoReportDate'].forEach((k) => {
    LANGS.forEach((lang) => {
      assert.equal(typeof I18N[lang][k], 'string', lang + ' 缺 ' + k);
      assert.match(I18N[lang][k], /\{n\}/, lang + '.' + k + ' 需要 {n}');
    });
  });
});

test('提示条：缺报告日期 / 维度缺失都有说明，且不影响卡片口径；多文件批次不再误报 summary', () => {
  // 日期下拉不再出现 undefined 选项
  const rd = APP.slice(APP.indexOf('function reportDates()'), APP.indexOf('function updateReportDateHint()'));
  assert.match(rd, /if \(!it\.reportDate\) return;/, '缺日期的 item 不进日期下拉');
  assert.match(APP, /function healthNoDateCount\(\)/, '缺日期有专门的批次级计数');
  assert.match(APP, /healthNoticeHTML\('skip', t\('healthNoReportDate'\)/, '缺日期渲染提示条');
  // 维度缺失：只在对应图表开着时才提示
  assert.match(APP, /if \(dimMiss && dimMiss\.platform && healthChartOn\('platform'\)\) dimParts\.push\(t\('healthDimMissingPlatform'\)/, '平台维度缺失提示');
  assert.match(APP, /if \(dimMiss && dimMiss\.category && healthChartOn\('productCat'\)\) dimParts\.push\(t\('healthDimMissingCategory'\)/, '产品类维度缺失提示');
  assert.match(APP, /if \(dimMiss && dimMiss\.product && healthChartOn\('product'\)\) dimParts\.push\(t\('healthDimMissingProduct'\)/, '产品维度缺失提示');
  assert.match(APP, /\(dimMissText \? healthNoticeHTML\('skip', dimMissText, 'dim'\) : ''\)/, '渲染维度缺失提示条');
  // 多文件清单 summary：**不再**报警——summary 只是侧栏的预计算缓存，没有它的多文件批次一样合法；
  // 健康总览统计前已把所有 item 文件拉全（加载后的 item 本就没有 summary），按旧口径会把整批误报。
  assert.ok(!/healthBadSummary/.test(APP), '不再引用已移除的 healthBadSummary 文案键');
  assert.ok(!/healthBadSummaryCount/.test(APP), '不再按清单 summary 计数');
  assert.ok(!/badSummaryN/.test(APP), '不再渲染清单 summary 提示条');
  LANGS.forEach((lang) => {
    assert.equal(I18N[lang].healthBadSummary, undefined, lang + ' 不应保留 healthBadSummary 死键');
  });
});

test('聚合 key：类型 / 渠道名里的 `|` 不打断切分（core 转义 + 展示复原）', () => {
  const it = item({ errors: [{ type: 'a|b', channel: 'HKTR' }] });
  const h = computeHealthPure([it], 'ALL', 'ALL', {});
  assert.deepEqual(Object.keys(h.errAgg), ['a\u0001b|HKTR'], '写入时转义 `|`');
  const fn = APP.slice(APP.indexOf('function healthAggEntries(agg)'), APP.indexOf('function healthSortArrow('));
  assert.match(fn, /replace\(\/\\u0001\/g, '\|'\)/, '展示前复原');
  assert.match(fn, /const i = k\.indexOf\('\|'\);/, '按第一个未转义的 `|` 切分');
});

test('图表空态：空维度回落「无记录」，不是一片空白', () => {
  const fn = APP.slice(APP.indexOf('function healthGroupBars('), APP.indexOf('function healthChartsHTML('));
  assert.match(fn, /if \(!list \|\| !list\.length\) return '';/, '空列表返回空串');
});
