// 「按需统计」回归测试：统计前先看哪些统计项开着，未开启的不计算。
//
// 动机：健康总览原本一次性算全部内容（字段总数 / 逐 item 失败数 / 消息条数 / 类型×渠道聚合）。
// 关了「结果布局」里的图表或分布页签后，这些计算仍然是白跑的；数据量大时白跑的代价很明显。
// 现在 computeHealthPure 接受 plan（fields / perItem / counts / agg），只算界面会用到的部分，
// 但**已在用的部分数字必须与全量计算完全一致**（有断言）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeHealthPure, computeHealthChunked, mergeHealthResults, normalizeHealthPlan,
} from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(path.join(PUBLIC_DIR, p), 'utf8');
const APP = read('app.js');
const WORKER = read('worker.js');

// 两个 item：一个全通过，一个有 1 个失败字段 + 1 条错误 + 1 条警告。
function sample() {
  const ok = {
    tradeId: 'T-OK', reportDate: '2024-08-10', platform: 'P1', product: 'IRS', productCategory: 'IR',
    channels: [{ id: 1, name: 'HKTR', sources: [{ id: 1, name: 'S1', fields: [{ id: '1', name: 'f1', result: 'PASSED' }] }] }],
    errors: [], warnings: [],
  };
  const bad = {
    tradeId: 'T-BAD', reportDate: '2024-08-10', platform: 'P2', product: 'FXO', productCategory: 'FX',
    channels: [{ id: 1, name: 'HKTR', sources: [{ id: 1, name: 'S1', fields: [
      { id: '1', name: 'f1', result: 'PASSED' },
      { id: '2', name: 'f2', result: 'FAILED' },
    ] }] }],
    errors: [{ type: 'E1', channel: 'HKTR', text: 'boom' }],
    warnings: [{ type: 'W1', channel: 'HKTR', text: 'hmm' }],
  };
  // 多文件模式下没加载到 channels 的 item（用于 unloaded 计数）
  const stub = { tradeId: 'T-STUB', reportDate: '2024-08-10', platform: 'P3' };
  return [ok, bad, stub];
}

test('缺省 plan = 全算，结果与旧行为一致', () => {
  const all = computeHealthPure(sample(), 'ALL', 'ALL', {});
  assert.equal(all.total, 3);
  assert.equal(all.passed, 2);
  assert.equal(all.failed, 1);
  assert.equal(all.errors, 1);
  assert.equal(all.warnings, 1);
  assert.equal(all.perItem.length, 3);
  assert.deepEqual(Object.keys(all.errAgg), ['E1|HKTR']);
  assert.deepEqual(Object.keys(all.warnAgg), ['W1|HKTR']);
  assert.equal(all.unloaded, 1);
  // 显式传全 true 与不传等价
  const explicit = computeHealthPure(sample(), 'ALL', 'ALL', {}, { fields: true, perItem: true, counts: true, agg: true });
  assert.deepEqual(explicit.perItem, all.perItem);
  assert.equal(explicit.total, all.total);
});

test('只算需要的部分：关掉的统计项不产生数据（但 unloaded 始终统计）', () => {
  const noAgg = computeHealthPure(sample(), 'ALL', 'ALL', {}, { fields: true, perItem: true, counts: true, agg: false });
  assert.deepEqual(noAgg.errAgg, {}, '分布聚合被跳过');
  assert.deepEqual(noAgg.warnAgg, {}, '分布聚合被跳过');
  assert.equal(noAgg.errors, 1, '条数仍然算（摘要卡要用）');
  assert.equal(noAgg.total, 3, '字段汇总不受影响');

  const statsOnly = computeHealthPure(sample(), 'ALL', 'ALL', {}, { fields: false, perItem: false, counts: false, agg: false });
  assert.equal(statsOnly.total, 0, '不做字段汇总');
  assert.equal(statsOnly.perItem.length, 0, '不生成 perItem');
  assert.equal(statsOnly.errors, 0);
  assert.equal(statsOnly.warnings, 0);
  assert.deepEqual(statsOnly.errAgg, {});
  assert.equal(statsOnly.unloaded, 1, '未加载计数始终给出（提示条要用）');

  // 只算明细（Item 列表）：perItem 与全量算的一致
  const itemsOnly = computeHealthPure(sample(), 'ALL', 'ALL', {}, { fields: false, perItem: true, counts: false, agg: false });
  assert.deepEqual(itemsOnly.perItem, computeHealthPure(sample(), 'ALL', 'ALL', {}).perItem, 'perItem 与全量一致');
  assert.equal(itemsOnly.total, 0, '不做全局汇总');
});

test('normalizeHealthPlan：缺字段按 true（向后兼容），显式 false 才跳过', () => {
  assert.deepEqual(normalizeHealthPlan(), { fields: true, perItem: true, counts: true, agg: true });
  assert.deepEqual(normalizeHealthPlan({}), { fields: true, perItem: true, counts: true, agg: true });
  assert.deepEqual(normalizeHealthPlan({ agg: false }), { fields: true, perItem: true, counts: true, agg: false });
});

test('分块计算同样尊重 plan，且合并后 unloaded 正确累加', () => {
  const all = computeHealthChunked(sample(), 'ALL', 'ALL', {}, null, 1);
  assert.equal(all.total, 3);
  assert.equal(all.unloaded, 1);
  const noAgg = computeHealthChunked(sample(), 'ALL', 'ALL', {}, null, 1, { fields: true, perItem: true, counts: true, agg: false });
  assert.deepEqual(noAgg.errAgg, {});
  assert.equal(noAgg.unloaded, 1);
  // merge 也不能把 unloaded 丢了
  const a = computeHealthPure([sample()[0]], 'ALL', 'ALL', {});
  const b = computeHealthPure([sample()[2]], 'ALL', 'ALL', {});
  assert.equal(mergeHealthResults(a, b).unloaded, 1);
});

test('界面侧：计划由「结果布局 + 统计方式 + 特性开关」推导，并贯穿 worker / 缓存', () => {
  const plan = (function () {
    const start = APP.indexOf('function healthComputePlan()');
    assert.notEqual(start, -1, '未找到 healthComputePlan');
    let i = APP.indexOf('{', start), depth = 0;
    for (; i < APP.length; i++) {
      if (APP[i] === '{') depth++;
      else if (APP[i] === '}') { depth--; if (depth === 0) return APP.slice(start, i + 1); }
    }
    throw new Error('花括号未闭合');
  })();
  assert.match(plan, /const itemMode = healthPerItemMode\(\);/, '读统计方式（item 级与平台组级都要 perItem）');
  assert.match(plan, /const chartAny = HEALTH_CHARTS\.some\(healthChartOn\);/, '读图表开关');
  assert.match(plan, /const aggOn = !!\(APP_FEATURES\.healthDist && HEALTH_OPTS\.dist\);/, '分布页签开关');
  assert.match(plan, /fields: !itemMode && \(HEALTH_OPTS\.cards \|\| chartAny\)/, '字段汇总只为卡片/图表而算');
  assert.match(plan, /perItem: !!\(HEALTH_OPTS\.items \|\| HEALTH_OPTS\.itemsPlatform \|\| itemMode\)/, '逐 item 只为明细（含按平台 Trade ID 合并的列表）/ 按 item 统计而算');
  assert.match(plan, /counts: !!HEALTH_OPTS\.cards/, '消息条数只为摘要卡而算');
  assert.match(plan, /agg: aggOn/, '聚合只为分布页签而算');
  // 传参链路：worker payload → worker.js → computeHealthChunked
  assert.match(APP, /const plan = healthComputePlan\(\);\s*\r?\n\s*const planSig = healthPlanSig\(plan\);/, '计算前取计划');
  // 忽略配置走「统计作用域」（单批次 = IGNORE_CONFIG，多批次 = 按批次的 ignoreConfig）
  assert.match(APP, /const payload = \{ date: date, channel: channel, ignoreConfig: healthScopeIgnore\(\), plan: plan, filters: healthFilters\(\) \};/, '计划与筛选随请求下发');
  assert.match(APP, /&& HEALTH_SENT\.plan === planSig/, '计划变化视为输入变化（会重算）');
  assert.match(WORKER, /p\.chunkSize,[\s\S]{0,240}p\.plan,[\s\S]{0,240}p\.filters[\s\S]{0,40}\);/, 'worker 把计划与筛选传给分块计算');
  // 缓存键含计划：关掉再打开图表不能拿旧的半成品结果
  assert.match(APP, /function healthCacheKey\(date, channel\) \{ return String\(date\) \+ '\|' \+ String\(channel\) \+ '\|' \+ healthPlanSig\(\) \+ '\|' \+ healthFilterSig\(\) \+ '\|' \+ healthScopeSig\(\); \}/);
  assert.match(APP, /const plan = healthComputePlan\(\);\s*\r?\n\s*const filters = healthFilters\(\);\s*\r?\n\s*if \(!items\.length\) return computeHealthPure\(items, date, channel, healthScopeIgnore\(\), plan, filters\);/, '主线程回退路径也带计划与筛选（忽略配置同样走作用域）');
});
