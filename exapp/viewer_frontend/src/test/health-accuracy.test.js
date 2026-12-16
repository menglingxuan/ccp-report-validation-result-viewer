// 健康总览统计准确性回归测试（2026-12 调查：错误分布 / 通过率看起来不对）。
//
// 调查结论（三个可复现的成因）：
//   ① 消息作用域「按 id 判定」与界面「按名称判定」不一致 —— 数据的 channel / channelId 一旦对不上，
//      错误选项卡看得到那条错误，健康总览的类型分布里却少一条；
//   ② 聚合 key 直接拼 `e.channel`，渠道缺失时 key 变成 `type|undefined`，表格里出现渠道名为 undefined 的行；
//   ③ 通过率四舍五入：字段数上千时 99.6% 被 round 成 100%，出现「写着 100%、却明明有 failed」。
// 另外多文件模式下若 item 文件没加载上，它会被静默算成 0 字段（侧栏按清单 summary 仍显示失败），
// 现在 perItem 带 loaded 标记，界面据此给出明确提示。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeHealthPure, computeHealthChunked, itemStatsPure, rateLabel, ratePct, rateText2, enabledChannelsOf,
} from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(path.join(PUBLIC_DIR, p), 'utf8');
const APP = read('app.js');
const HTML = read('index.html');
const I18N = JSON.parse(read('i18n.json'));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

// 一条 item：HKTR 启用 1 个字段（FAILED），JSFA 启用、CFTC 禁用。
function itemWith(over) {
  return Object.assign({
    tradeId: 'T-1', reportDate: '2024-08-10', platform: 'P',
    channels: [
      { id: 1, name: 'HKTR', sources: [{ id: 1, name: 'S1', fields: [{ id: '1', name: 'f1', result: 'FAILED' }] }] },
      { id: 2, name: 'JSFA', sources: [{ id: 1, name: 'S1', fields: [{ id: '2', name: 'f2', result: 'PASSED' }] }] },
      { id: 3, name: 'CFTC', enabled: false, sources: [{ id: 1, name: 'S1', fields: [{ id: '3', name: 'f3', result: 'FAILED' }] }] },
    ],
    errors: [], warnings: [],
  }, over || {});
}

test('作用域：名称优先（与错误选项卡一致），id 与名称冲突时以名称为准', () => {
  // 名称 = 启用的 HKTR，但 channelId 指向被禁用的 CFTC(3)：界面按名称会展示它 → 健康总览也必须算。
  const it = itemWith({
    errors: [{ type: 'xpathError', channel: 'HKTR', channelId: 3 }],
  });
  const h = computeHealthPure([it], 'ALL', 'ALL', {});
  assert.equal(h.errors, 1, '名称指向启用渠道时应计入（即便 channelId 指向禁用渠道）');
  assert.equal(itemStatsPure(it, {}).errors, 1, '侧栏卡片口径必须与健康总览一致');
  assert.deepEqual(Object.keys(h.errAgg), ['xpathError|HKTR'], '分布 key 应用名称');
});

test('作用域：名称指向被禁用渠道时不计数（与界面一致）', () => {
  const it = itemWith({
    errors: [
      { type: 'xpathError', channel: 'CFTC', channelId: 3 },   // 禁用渠道
      { type: 'runtimeError', channel: 'JSFA', channelId: 2 }, // 启用渠道
    ],
  });
  const h = computeHealthPure([it], 'ALL', 'ALL', {});
  assert.equal(h.errors, 1);
  assert.deepEqual(Object.keys(h.errAgg), ['runtimeError|JSFA']);
  assert.equal(itemStatsPure(it, {}).errors, 1);
});

test('作用域：只有 id 没有名称时按 id 反查；两者都没有的 item 级消息恒计入', () => {
  const it = itemWith({
    errors: [
      { type: 'xpathError', channelId: 1 },      // 只有 id → HKTR（启用）→ 计入
      { type: 'bufferError', channelId: 3 },     // 只有 id → CFTC（禁用）→ 排除
      { type: 'runtimeError' },                  // item 级 → 恒计入
    ],
  });
  const h = computeHealthPure([it], 'ALL', 'ALL', {});
  assert.equal(h.errors, 2, 'HKTR(id 解析) + item 级');
  assert.equal(itemStatsPure(it, {}).errors, 2);
});

test('聚合 key：渠道缺失时用空串，绝不出现 undefined', () => {
  const it = itemWith({
    errors: [{ type: 'runtimeError' }, { type: 'runtimeError', channel: '' }],
    warnings: [{ type: 'platformAssertion', level: 'WARN' }],
  });
  const h = computeHealthPure([it], 'ALL', 'ALL', {});
  assert.deepEqual(Object.keys(h.errAgg), ['runtimeError|'], 'item 级错误应聚合到空渠道');
  assert.equal(h.errAgg['runtimeError|'], 2);
  assert.deepEqual(Object.keys(h.warnAgg), ['platformAssertion|']);
  Object.keys(h.errAgg).concat(Object.keys(h.warnAgg)).forEach((k) => {
    assert.equal(/undefined/.test(k), false, '聚合 key 不应含 undefined：' + k);
  });
});

test('通过率文案：有失败时不显示 100%，整数场景保持整数', () => {  assert.equal(rateLabel(0, 0, 0), '0%', '空数据集');
  assert.equal(rateLabel(100, 0, 100), '100%', '真的全通过');
  assert.equal(rateLabel(999, 1, 1000), '99.9%', '有失败时不能四舍五入成 100%');
  assert.equal(rateLabel(1999, 1, 2000), '99.9%');
  assert.equal(rateLabel(97, 3, 100), '97%');
  assert.equal(rateLabel(1, 1, 2), '50%');
});

test('perItem 带 loaded 标记：未懒加载的 item 不再被静默当成 0 字段', () => {
  const loaded = itemWith();
  const stub = { tradeId: 'T-2', reportDate: '2024-08-10', summary: { total: 5, failed: 2 } }; // 多文件清单条目
  const h = computeHealthPure([loaded, stub], 'ALL', 'ALL', {});
  assert.equal(h.perItem.length, 2);
  assert.equal(h.perItem[0].loaded, true);
  assert.equal(h.perItem[1].loaded, false, '缺 channels 数组 = 未加载');
  assert.equal(h.perItem[1].total, 0);
  // 界面：未加载时给出提示（否则「侧栏说失败、健康总览 100%」无法解释）
  // 不变量：core 的结果一定带 unloaded；缺失只告警并归 0（不再退回按 perItem 推导的“看着正常”口径）
  assert.match(APP, /const unloadedN = typeof h\.unloaded === 'number'/, '未加载计数直接取 core 的 unloaded');
  assert.match(APP, /console\.warn\('\[health\] result\.unloaded 缺失，按 0 处理'\)/, '缺失时告警而不是静默兜底');
  assert.match(APP, /class="health-miss"/);
  LANGS.forEach((lang) => {
    assert.match(I18N[lang].healthUnloadedWarn, /\{n\}/, lang + '.healthUnloadedWarn 需要 {n}');
  });
  assert.match(HTML, /\.health-miss, \.health-skip \{[^}]*background: color-mix\(in srgb, var\(--warn-bg\) 72%, var\(--ho-card\)\)/, '提示条应有柔和的告警底色');
});

test('未比较 Item：批次里存在 skippedItems 时，在概览上方给出 alert', () => {
  // 只抽 helper 求值（它读的是「统计作用域」接入点 healthScopeSkipped，单批次就是 DATA），避免再拄一份实现
  const scopeAt = APP.indexOf('function healthScopeItems()');
  const sigAt = APP.indexOf('function healthScopeSig()');
  const scopeSrc = APP.slice(scopeAt, sigAt) + APP.slice(sigAt, APP.indexOf('\n', sigAt) + 1);
  const helperSrc = scopeSrc + '\n' + APP.slice(APP.indexOf('function healthSkippedCount()'), APP.indexOf('function paintHealthBody(h)'));
  const count = (DATA) => new Function('DATA', helperSrc + '\nreturn healthSkippedCount;')(DATA)();
  // 计数是批次级的（skippedItems 没有日期 / 平台 / 产品分类信息），与侧栏卡片数字一致
  assert.equal(count({ skippedItems: [{ channel: 'JSFA' }, { channel: 'CFTC' }, { channel: 'HKTR' }] }), 3);
  assert.equal(count({}), 0, '没有 skippedItems 时为 0');
  assert.equal(count(null), 0, 'DATA 为空也安全');

  const paint = APP.slice(APP.indexOf('function paintHealthBody(h)'), APP.indexOf('function repaintHealthFromCache()'));
  const at = paint.indexOf('healthSkippedAlert');
  assert.ok(at !== -1, '应渲染未比较提示');
  assert.ok(at < paint.indexOf('ho-tier1'), '提示条在层级容器（即「总体概览」页签）之前');
  // 提示条由 healthNoticeHTML 统一渲染：kind='skip' + 可临时关闭（dismissKey）
  assert.match(paint, /skippedN \? healthNoticeHTML\('skip', t\(MULTI_SCOPE \? 'mbSkippedItems' : 'healthSkippedAlert'\)\.replace\('\{n\}', String\(skippedN\)\), 'skip'\) : ''/, '计数为 0 时整条不渲染');
  assert.match(paint, /const skippedN = healthSkippedCount\(\);/, '计数在重绘时取');

  LANGS.forEach((lang) => {
    assert.match(I18N[lang].healthSkippedAlert, /\{n\}/, lang + '.healthSkippedAlert 需要 {n}');
  });
  assert.equal(I18N['zh-CN'].healthSkippedAlert, '当前批次包含 {n} 个未比较 Item，它们不会参与数据筛选，同时也将不被纳入统计。');
  // 提示条要矮而柔（它是说明，不是错误）：小内边距 + 由 --warn 稀释出来的底色
  assert.match(HTML, /\.health-miss, \.health-skip \{[^}]*padding: 4px 10px/, '提示条内边距要矮');
  assert.match(HTML, /\.health-miss, \.health-skip \{[^}]*background: color-mix\(in srgb, var\(--warn-bg\) 72%, var\(--ho-card\)\)/, '底色由主题色稀释（深色主题一样柔和）');
  // 四条边一视同仁：不要侧边强调条（用户明确否掉的方案）
  const ruleStart = HTML.indexOf('.health-miss, .health-skip {');
  const noticeRule = HTML.slice(ruleStart, HTML.indexOf('}', ruleStart));
  assert.ok(ruleStart !== -1, '应存在提示条样式');
  assert.equal(/border-left/.test(noticeRule), false, '不应再加左侧强调边框');
});

test('通过率 99.xx% 不得显示成 100%（文字与图形宽度都算）', () => {
  // 文字：有失败且四舍五入会到 100 时保留一位小数
  assert.equal(rateLabel(996, 4, 1000), '99.6%');
  assert.equal(rateLabel(2999, 1, 3000), '99.9%');
  assert.equal(rateLabel(9999, 1, 10000), '99.9%');
  assert.equal(rateLabel(1, 0, 1), '100%', '真·全部通过才显示 100%');
  assert.equal(rateLabel(0, 0, 0), '0%');
  // 视觉宽度：不取整（否则环形/条形会被画成满格）
  assert.equal(ratePct(996, 1000), 99.6);
  assert.equal(ratePct(9999, 10000), 99.99);
  assert.equal(ratePct(1, 1), 100);
  assert.equal(ratePct(0, 0), 0);
  assert.ok(ratePct(999, 1000) < 100, '绝大多数通过也不给满格');
  // 两位小数的表格通过率同样只允许真·100%
  assert.equal(rateText2(99999, 100000), '99.99%');
  assert.equal(rateText2(999999, 1000000), '99.99%');
  assert.equal(rateText2(78, 78), '100.00%', '零失败才给 100.00%');
  assert.equal(rateText2(0, 0), '0.00%');
  // 代码侧：所有环形 / 条形宽度用 ratePct，文字用 rateLabel
  assert.match(APP, /import|\bcomputeHealthPure, mergeHealthResults, HEALTH_CHUNK_SIZE, globalSearchPure, rateLabel, ratePct,/, 'app 应引入 ratePct');
  assert.match(APP, /const totals = healthTotals\(h\);/);
  assert.match(APP, /background:conic-gradient\(var\(--pass\) ' \+ totals\.pct \+ '%/, '健康总览环图宽度用精确比例');
  assert.match(APP, /class="chart-ring-val">' \+ healthRateText\(totals\.passed, totals\.failed, totals\.total\)/, '健康总览环图文字走 rateLabel');
  assert.match(APP, /conic-gradient\(var\(--pass\) ' \+ pctAll \+ '%/, '侧栏统计图环图宽度用精确比例');
  assert.match(APP, /class="chart-ring-val">' \+ healthRateText\(passed, failed, total\)/, '侧栏统计图环图文字走 rateLabel');
  assert.match(APP, /value: rateLabel\(s\.passed, s\.failed, s\.total\)/, '迷你摘要的通过率也走 rateLabel');
  assert.match(APP, /const rateText = rateLabel\(passedItems, failedItems, all\.length\);/, '侧栏 item 计数通过率走 rateLabel');
  assert.match(APP, /const rateText = rateLabel\(s\.passed, s\.failed, s\.total\);/, '侧栏 item 行通过率走 rateLabel');
  assert.match(APP, /style="width:' \+ s\.pct \+ '%"/, '侧栏进度条宽度用精确比例');
  // 不允许再把 round 后的百分比直接拼成文字 / 宽度
  assert.equal(/Math\.round\([^)]*100\)\.toString\(\) \+ '%'/.test(APP), false);
  assert.equal(/rate \+ '%'\)/.test(APP), false, '不应再用 round 过的 rate 拼百分比文字');
});

test('界面通过率统一走 rateLabel（统计卡 / 环图 / 渠道条 / 各 item 行）', () => {
  assert.match(APP, /const healthRateText = rateLabel;/, '应复用 core.js 的 rateLabel');
  // 整个 paintHealthBody（不按字数截断：函数里加几行注释就会让固定长度切片取不到卡片）
  const paint = APP.slice(APP.indexOf('function paintHealthBody(h)'), APP.indexOf('function repaintHealthFromCache()'));
  assert.match(paint, /healthRateText\(totals\.passed, totals\.failed, totals\.total\)/, '通过率卡片（按当前统计口径）');
  assert.match(APP, /chart-ring-val">' \+ healthRateText\(totals\.passed, totals\.failed, totals\.total\)/, '环图文字（按当前统计口径取总计）');
  assert.match(APP, /healthRateText\(c\.passed, c\.failed, c\.total\)/, '渠道通过率条');
  // 每个 item 行在表里固定两位小数（同样不会把 99.6% 显示成 100%）
  assert.match(APP, /rateText2\(passedN, p\.total\)/, '各 item 行的通过率（两位小数）');
  // 不允许再直接拼「有失败的 100%」的原始 h.rate/p.rate 文本
  assert.equal(/chart-ring-val">' \+ h\.rate \+ '%/.test(APP), false, '环图不应直接用 round 过的 h.rate');
});

/* ---------------- 5. 筛选在前：摘要卡的"参与统计"单元数 ---------------- */
// 调查结论（2026-12）：摘要卡第一列用的是筛选前的 item 总数（h.items.length），
// 而通过率的分母只算"当前筛选下至少有一个字段"的 item（healthTotals 里的 total > 0 过滤）。
// 按渠道筛选后两者会打架：卡片说 18 个 item、通过率却按 12 个算，看起来像"有 6 个没统计"。

test('counted：参与统计的 item 数跟着筛选走（三种口径都能算）', () => {
  const withHktr = itemWith({ tradeId: 'T-HKTR' });
  const onlyJsfa = itemWith({
    tradeId: 'T-JSFA',
    channels: [{ id: 2, name: 'JSFA', sources: [{ id: 1, name: 'S1', fields: [{ id: '1', name: 'f1', result: 'PASSED' }] }] }],
  });
  const both = [withHktr, onlyJsfa];

  const all = computeHealthPure(both, 'ALL', 'ALL', {});
  assert.equal(all.counted, 2, '不筛渠道时两个 item 都参与统计');
  assert.equal(all.total, 3, '字段总数 = HKTR(1+1) + JSFA(1)');

  const hktr = computeHealthPure(both, 'ALL', 'HKTR', {});
  assert.equal(hktr.counted, 1, '只含 JSFA 的 item 在 HKTR 筛选下没有字段，不该进卡片');
  assert.equal(hktr.total, 1, 'HKTR 的字段数（只有第一个 item 带 HKTR）');

  // 按 item 统计（fields=false，靠 perItem）也要能算出 counted
  const itemPlan = { fields: false, perItem: true, counts: true, agg: true };
  assert.equal(computeHealthPure(both, 'ALL', 'HKTR', {}, itemPlan).counted, 1);
  assert.equal(computeHealthPure(both, 'ALL', 'ALL', {}, itemPlan).counted, 2);

  // 分块 + 合并后与整批算一致（worker 路径）
  const chunked = computeHealthChunked(both, 'ALL', 'HKTR', {}, null, 1, { fields: true, perItem: true, counts: true, agg: true });
  assert.equal(chunked.counted, 1);
  assert.equal(chunked.total, 1);
});

test('卡片：Item 数改用参与统计的单元数，不再用筛选前的 h.items.length', () => {
  const paint = APP.slice(APP.indexOf('function paintHealthBody(h)'), APP.indexOf('function repaintHealthFromCache()'));
  // 不变量：core 一定返回 counted；缺失只告警 + 归 0（曾经退回 h.items.length，正是下面那个 bug 的形状）
  assert.match(paint, /const countedN = typeof h\.counted === 'number'/, 'fields 口径取 counted');
  assert.match(paint, /console\.warn\('\[health\] result\.counted 缺失，按 0 处理'\)/, '缺失时告警而不是退回筛选前的总数');
  assert.match(paint, /const unitCount = totals\.unit === 'fields' \? countedN : totals\.total;/, 'Item 数用统一口径的单元数');
  assert.match(paint, /card\(t\('healthItems'\), unitCount\)/, 'Item 数用统一口径的单元数');
  assert.equal(/card\(t\('healthItems'\), h\.items\.length\)/.test(APP), false, '不能再用筛选前的 item 总数');
  assert.match(paint, /: countedN;/, 'item / 平台口径仍取 totals.total（= 参与统计的行数）');
});

test('item 级消息也受渠道筛选约束（与 item 视图同一口径）', () => {
  const one = itemWith({ errors: [{ type: 'runtimeError' }] }); // 有 HKTR，item 级错误
  assert.equal(computeHealthPure([one], 'ALL', 'ALL', {}).errors, 1, '不筛渠道时照旧计入');
  assert.equal(computeHealthPure([one], 'ALL', 'HKTR', {}).errors, 1, '该 item 有 HKTR → 计入');
  assert.equal(computeHealthPure([one], 'ALL', 'CFTC', {}).errors, 0, 'CFTC 被禁用 → 不算');

  const noHktr = itemWith({
    tradeId: 'T-2',
    channels: [{ id: 2, name: 'JSFA', sources: [{ id: 1, name: 'S1', fields: [{ id: '1', name: 'f1', result: 'PASSED' }] }] }],
    errors: [{ type: 'runtimeError' }],
  });
  assert.equal(computeHealthPure([noHktr], 'ALL', 'HKTR', {}).errors, 0, '没有该渠道的 item 的 item 级消息不该计入');
  assert.equal(computeHealthPure([noHktr], 'ALL', 'JSFA', {}).errors, 1);

  // item 视图用同一套判定（否则会出现「字段表 0 行、错误页签 1 条」）
  assert.match(APP, /function msgInScope\(m, names\)/, 'item 视图应有统一的 msgInScope');
  assert.match(APP, /if \(m && m\.channel == null\) return !state\.channel \|\| state\.channel === 'ALL' \|\| names\.indexOf\(state\.channel\) !== -1;/, 'item 级消息按"该渠道是否启用"判定');
  assert.match(APP, /\.filter\(function \(e\) \{ return msgInScope\(e, names\) && sourceMatches\(e\.source\); \}\)/, '错误列表走 msgInScope');
  assert.match(APP, /\.filter\(function \(w\) \{ return msgInScope\(w, names\) && sourceMatches\(w\.source\); \}\)/, '警告列表走 msgInScope');
});

test('提示条：筛选把部分 item 排除在统计外时，在概览上方说明差额', () => {
  const withHktr = itemWith({ tradeId: 'T-HKTR' });
  const onlyJsfa = itemWith({
    tradeId: 'T-JSFA',
    channels: [{ id: 2, name: 'JSFA', sources: [{ id: 1, name: 'S1', fields: [{ id: '1', name: 'f1', result: 'PASSED' }] }] }],
  });
  const h = computeHealthPure([withHktr, onlyJsfa], 'ALL', 'HKTR', {});
  assert.equal(h.items.length, 2, '筛选后的 item 总数照旧是 2');
  assert.equal(h.counted, 1, '参与统计的只有 1 个');
  assert.equal(h.items.length - h.counted, 1, '差额 = 1（提示条要显示的数）');

  const paint = APP.slice(APP.indexOf('function paintHealthBody(h)'), APP.indexOf('function repaintHealthFromCache()'));
  // 参与数必须按 perItem(total>0) 算：平台口径的 unitCount 是"组数"，不能与 item 数相减
  assert.match(paint, /const participatingN = h\.perItem && h\.perItem\.length/, '参与数取 perItem 行数');
  assert.match(paint, /const scopeOutN = unitKnown \? Math\.max\(0, h\.items\.length - participatingN - unloadedN\) : 0;/, '差额 = 总数 - 参与数 - 未加载（未加载有自己的提示条；没算过参与数时不提示）');
  assert.match(paint, /healthNoticeHTML\('skip', t\('healthScopeOut'\)\.replace\('\{n\}', String\(scopeOutN\)\)\.replace\('\{total\}', String\(h\.items\.length\)\), 'scope'\)/, '差额大于 0 时渲染提示条（可 ✕ 临时关闭）');

  LANGS.forEach((lang) => {
    const text = I18N[lang].healthScopeOut;
    assert.equal(typeof text, 'string', lang + ' 缺 healthScopeOut');
    assert.match(text, /\{n\}/, lang + '.healthScopeOut 需要 {n}');
    assert.match(text, /\{total\}/, lang + '.healthScopeOut 需要 {total}');
  });
});

test('摘要卡：警告 / 错误保留原标签，单位差异放在 hover 说明里', () => {
  // B 点：item / 平台口径下前几张卡是"单元数"，而警告 / 错误是"消息条数"（同一个 item 可有多条）。
  // 标签不改（保持简洁），说明挂在卡片的 title 上。
  assert.match(APP, /const card = function \(label, value, cls, tip\) \{/, '卡片支持可选的 hover 说明');
  assert.match(APP, /\(tip \? ' title="' \+ esc\(tip\) \+ '"' : ''\)/, '说明写在 title 上（已转义）');
  const paint = APP.slice(APP.indexOf('function paintHealthBody(h)'), APP.indexOf('function repaintHealthFromCache()'));
  assert.match(paint, /card\(t\('errors'\), h\.errors, 'bad', t\('healthMsgCountTip'\)\)/, '错误卡带说明');
  assert.match(paint, /card\(t\('warnings'\), h\.warnings, 'warn', t\('healthMsgCountTip'\)\)/, '警告卡带说明');
  // 标签本身没有改（仍是「警告」「错误」）
  assert.equal(I18N['zh-CN'].warnings, '警告');
  assert.equal(I18N['zh-CN'].errors, '错误');
  LANGS.forEach((lang) => {
    assert.equal(typeof I18N[lang].healthMsgCountTip, 'string', lang + ' 缺 healthMsgCountTip');
    assert.ok(I18N[lang].healthMsgCountTip.length > 10, lang + ' 的说明不应为空');
  });
});
