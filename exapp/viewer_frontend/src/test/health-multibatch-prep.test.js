// 多批次累计统计的**筹备**回归测试（2026-12）。
//
// 需求前提：**不改变任何现有统计功能**——单批次时所有数字 / 顺序 / 结果对象必须与以前逐字段相同。
// 这一轮只做「接入点」：把「批次身份」和「批次级忽略配置」在 core 里打通，并在 app 里留出
// 「统计作用域」三个函数（现在恒等于当前批次），后续接入多批次时不必再动统计 / 筛选 / 缓存 / Worker。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeHealthPure, healthGroupsPure, platformGroupConflicts, healthDataConflicts,
  mergeHealthResults, healthItemKey, healthGroupKey, ignoreConfigFor, msgIgnoreKey,
} from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(path.join(PUBLIC_DIR, p), 'utf8');
const APP = read('app.js');

function item(over) {
  return Object.assign({
    tradeId: 'T-1',
    channels: [{
      id: 1, name: 'HKTR', sources: [
        { id: 1, name: 'A', fields: [{ id: '1', name: 'f1', result: 'PASSED' }, { id: '2', name: 'f2', result: 'FAILED' }] },
      ],
    }],
    errors: [], warnings: [],
  }, over || {});
}
const withBatch = (bid, over) => item(Object.assign({ __batchId: bid }, over || {}));

test('单批次：身份 / 分组 / perItem 结果与以前逐字段相同（没有 bid 键）', () => {
  const one = item({ tradeId: 'T-1', platformOriTradeId: 'PT-1' });
  assert.equal(healthItemKey(one), 'T-1', '无批次时 key 就是 tradeId');
  assert.equal(healthGroupKey({ pid: 'PT-1' }), 'PT-1', '无批次时分组键就是 pid');

  const h = computeHealthPure([one], 'ALL', 'ALL', {});
  assert.equal(h.perItem.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(h.perItem[0], 'bid'), false, '单批次不加 bid 键');
  assert.deepEqual(Object.keys(h.perItem[0]).sort(), [
    'category', 'errors', 'failed', 'id', 'loaded', 'pid', 'platform', 'product', 'rate', 'total', 'warnings',
  ].sort(), 'perItem 行结构不变');

  const groups = healthGroupsPure(h.perItem);
  assert.equal(groups.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(groups[0], 'bid'), false, '分组结果也不带 bid');
  assert.equal(groups[0].id, 'PT-1');
});

test('多批次：批次参与身份，同 tradeId / 同平台 Item Id 不再误判', () => {
  const a = withBatch('B1', { tradeId: 'T-1', platformOriTradeId: 'PT-1' });
  const b = withBatch('B2', { tradeId: 'T-1', platformOriTradeId: 'PT-1' });
  assert.notEqual(healthItemKey(a), healthItemKey(b), '跨批次同 id 视为不同 item');
  assert.notEqual(healthGroupKey({ pid: 'PT-1', bid: 'B1' }), healthGroupKey({ pid: 'PT-1', bid: 'B2' }));

  // 重复 id 校验：跨批次不算重复；同批次内仍算
  assert.deepEqual(healthDataConflicts([a, b]).dupIds, [], '两个批次各有 T-1 是正常的');
  const dupSameBatch = healthDataConflicts([withBatch('B1'), withBatch('B1')]).dupIds;
  assert.deepEqual(dupSameBatch, [{ id: 'T-1', bid: 'B1', count: 2 }], '同批次内重复仍然报错');

  // 平台分组：跨批次不并组
  const h = computeHealthPure([a, b], 'ALL', 'ALL', {});
  const groups = healthGroupsPure(h.perItem);
  assert.equal(groups.length, 2, '两个批次的 PT-1 各成一组');
  assert.deepEqual(groups.map((g) => g.bid), ['B1', 'B2']);

  // 平台属性一致性校验：跨批次不误判冲突（同批次内仍然判）
  const conflictAcross = platformGroupConflicts([
    withBatch('B1', { tradeId: 'T-9', platformOriTradeId: 'PT-9', platform: 'P-A' }),
    withBatch('B2', { tradeId: 'T-9', platformOriTradeId: 'PT-9', platform: 'P-B' }),
  ]);
  assert.deepEqual(conflictAcross, [], '不同批次是两次独立的比对，不算冲突');
  const conflictInside = platformGroupConflicts([
    withBatch('B1', { tradeId: 'T-8', platformOriTradeId: 'PT-8', platform: 'P-A' }),
    withBatch('B1', { tradeId: 'T-9', platformOriTradeId: 'PT-8', platform: 'P-B' }),
  ]);
  assert.equal(conflictInside.length, 1, '同批次内同 pid 属性不一致仍然阻断');
});

test('批次级忽略配置：普通配置原样，byBatch 按 item 所属批次取', () => {
  const plain = { warnings: [] };
  assert.equal(ignoreConfigFor(plain, withBatch('B1')), plain, '普通配置原样返回（零行为变化）');
  assert.equal(ignoreConfigFor(null, item()), null);

  // 数值口径：两个批次各自忽略自己的警告（忽略配置是**扁平 key**：`{ '<json key>': true }`）
  const warn = { type: 'platformAssertion', level: 'warn', field: 'f1', channel: 'HKTR', source: 'A', platform: 'P' };
  const flat = {};
  flat[msgIgnoreKey('warnings', warn)] = true;
  const cfgB1 = flat;
  const cfgB2 = {};
  const byBatch = { byBatch: { B1: cfgB1, B2: cfgB2 }, fallback: {} };
  assert.equal(ignoreConfigFor(byBatch, withBatch('B1')), cfgB1);
  assert.equal(ignoreConfigFor(byBatch, withBatch('B2')), cfgB2);
  assert.deepEqual(ignoreConfigFor(byBatch, item()), {}, '没有批次归属的 item 用 fallback');
  assert.deepEqual(ignoreConfigFor({ byBatch: {} }, item()), {}, '没有 fallback 时用空配置');

  const mk = (bid) => withBatch(bid, { platform: 'P', warnings: [Object.assign({}, warn)] });
  const one = computeHealthPure([mk('B1')], 'ALL', 'ALL', {});
  assert.equal(one.warnings, 1, '不忽略时算 1 条');
  const mixed = computeHealthPure([mk('B1'), mk('B2')], 'ALL', 'ALL', byBatch);
  assert.equal(mixed.warnings, 1, 'B1 的那条被忽略，B2 的那条照算');
  // 单批次用同一份扁平配置时，行为与以前完全一致
  assert.equal(computeHealthPure([mk('B1')], 'ALL', 'ALL', flat).warnings, 0, '扁平常规配置仍然生效');
});

test('跨批次累计 = 逐批次算再合并（mergeHealthResults 与前缀结果逐个字段相等）', () => {
  const batches = {
    B1: [withBatch('B1', { tradeId: 'T-1', platformOriTradeId: 'PT-1', reportDate: '2024-08-10' }),
      withBatch('B1', { tradeId: 'T-2', platformOriTradeId: 'PT-2', reportDate: '2024-08-11', product: 'IRS' })],
    B2: [withBatch('B2', { tradeId: 'T-1', platformOriTradeId: 'PT-1', reportDate: '2024-08-12' }),
      withBatch('B2', { tradeId: 'T-3', platformOriTradeId: 'PT-3', reportDate: '2024-08-10', platform: 'P-B' })],
  };
  const plan = { fields: true, perItem: true, counts: true, agg: true };
  const mergedItems = batches.B1.concat(batches.B2);
  const whole = computeHealthPure(mergedItems, 'ALL', 'ALL', {}, plan);
  const partB1 = computeHealthPure(batches.B1, 'ALL', 'ALL', {}, plan);
  const partB2 = computeHealthPure(batches.B2, 'ALL', 'ALL', {}, plan);
  const acc = mergeHealthResults(partB1, partB2);
  ['total', 'passed', 'failed', 'warnings', 'errors', 'unloaded', 'counted'].forEach((k) => {
    assert.equal(acc[k], whole[k], '合并结果 = 整批结果：' + k);
  });
  assert.deepEqual(acc.errAgg, whole.errAgg);
  assert.deepEqual(acc.warnAgg, whole.warnAgg);
  assert.deepEqual(acc.perItem, whole.perItem, '逐 item 明细也逐字段相同');
  // 记录一行口径：4 个 item（跨批次同 id 各算一个）
  assert.equal(whole.counted, 4);
  assert.equal(whole.total, 8);
});

test('app：统计作用域接入点（三个函数）+ 缓存键 / Worker 输入判定含作用域签名', () => {
  // 作用域钩子现在读 MULTI_SCOPE（多批次合并统计时为合并后的 item 集合），单批次仍读 DATA；
  // typeof 守门保证它们能单独求值（health-accuracy 里用 new Function 抽出来算）。
  assert.match(APP, /function healthScopeItems\(\) \{ return \(typeof MULTI_SCOPE !== 'undefined' && MULTI_SCOPE\) \? MULTI_SCOPE\.items : \(\(DATA && DATA\.items\) \|\| \[\]\); \}/, 'items 作用域');
  assert.match(APP, /function healthScopeSkipped\(\) \{ return \(typeof MULTI_SCOPE !== 'undefined' && MULTI_SCOPE\) \? \(MULTI_SCOPE\.skippedItems \|\| \[\]\) : \(\(DATA && DATA\.skippedItems\) \|\| \[\]\); \}/, 'skippedItems 作用域');
  assert.match(APP, /function healthScopeSig\(\) \{ return \(typeof MULTI_SCOPE !== 'undefined' && MULTI_SCOPE\) \? MULTI_SCOPE\.sig : \(\(DATA && DATA\.batchId\) \? String\(DATA\.batchId\) : ''\); \}/, '批次签名');
  // 健康相关读取全部走作用域：区域内只允许出现【作用域三个函数内部】的那几次直读
  const healthRegion = APP.slice(APP.indexOf('健康总览（跨全部 item'), APP.indexOf('async function openHealthOverview()'));
  assert.equal((healthRegion.match(/DATA\.items/g) || []).length, 1, 'DATA.items 只在 healthScopeItems 里出现');
  assert.equal((healthRegion.match(/DATA\.skippedItems/g) || []).length, 1, 'DATA.skippedItems 只在 healthScopeSkipped 里出现');
  // 缓存键与 Worker 的「输入是否变化」都带签名
  assert.match(APP, /function healthCacheKey\(date, channel\) \{[\s\S]{0,160}healthScopeSig\(\); \}/);
  assert.match(APP, /&& HEALTH_SENT\.scope === healthScopeSig\(\)/);
  assert.match(APP, /HEALTH_SENT\.scope = healthScopeSig\(\);/);
  // 批次加载时记录批次 id；默认数据为空
  assert.match(APP, /DATA\.batchId = \(b && b\.batchId\) \? String\(b\.batchId\) : '';/, '批次加载记下批次 id');
  assert.match(APP, /DATA\.batchId = ''; \/\/ 默认数据不属于任何批次/, '默认数据不带批次');
});
