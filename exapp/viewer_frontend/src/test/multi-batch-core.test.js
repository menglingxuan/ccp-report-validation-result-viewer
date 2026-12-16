// 多批次合并统计：core.js 纯函数单测（P1）
//   - sortBatchesForMultiBatch：canonical 批次顺序（executedAt → date → batchId）
//   - multiBatchDupKey：重复判定键随统计维度（items→tradeId / platforms→platformOriTradeId）
//   - mergeBatchDatasets：合并 + 打 __batchId + 早/晚优先去重
//   - multiBatchPrecheck：逐项预检（block / warn / info），已确认的阻断规则
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sortBatchesForMultiBatch, multiBatchDupKey, mergeBatchDatasets, multiBatchPrecheck,
  MULTI_BATCH_LIMIT_DEFAULTS,
} from '../public/core.js';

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
function batch(id, over) {
  return Object.assign({
    batchId: id, batchName: id, executedAt: '2026-08-10T10:00:00+08:00',
    date: '2026-08-10', reportEnv: 'ENV-A', formatVersion: 4,
  }, over || {});
}
const ds = (batchId, items, skipped) => ({ batchId, items, skippedItems: skipped || [] });

// 两个干净批次（不同 tradeId、同环境、同版本）的预检入参基线
function baseInput(over) {
  const b1 = batch('B1', { executedAt: '2026-08-10T10:00:00+08:00' });
  const b2 = batch('B2', { executedAt: '2026-08-11T10:00:00+08:00' });
  return Object.assign({
    selectedIds: ['B1', 'B2'],
    indexById: { B1: b1, B2: b2 },
    compatibleApiVersions: [4],
    options: { allowCrossEnv: false, dupStrategy: 'none', dimension: 'items' },
    datasets: { B1: ds('B1', [item({ tradeId: 'T-1' })]), B2: ds('B2', [item({ tradeId: 'T-9' })]) },
    loadErrors: {},
    ignoreMissing: {},
    limits: { maxBatches: 10, maxItems: 100 },
  }, over || {});
}
const codesOf = (r, level) => r.findings.filter((f) => !level || f.level === level).map((f) => f.code);
const find = (r, code) => r.findings.find((f) => f.code === code);

/* ---------------- sortBatchesForMultiBatch ---------------- */

test('sortBatchesForMultiBatch：executedAt 升序 → date → batchId，不改入参', () => {
  const input = [
    batch('B3', { executedAt: '2026-08-12T00:00:00+08:00' }),
    batch('B2', { executedAt: '2026-08-10T00:00:00+08:00', date: '2026-08-10' }),
    batch('B1', { executedAt: '2026-08-10T00:00:00+08:00', date: '2026-08-10' }),
    batch('B4', { executedAt: '', date: '2026-08-09' }),
  ];
  const sorted = sortBatchesForMultiBatch(input);
  assert.deepEqual(sorted.map((b) => b.batchId), ['B4', 'B1', 'B2', 'B3']);
  assert.deepEqual(input.map((b) => b.batchId), ['B3', 'B2', 'B1', 'B4'], '入参顺序不变');
  assert.deepEqual(sortBatchesForMultiBatch(null), []);
});

/* ---------------- multiBatchDupKey ---------------- */

test('multiBatchDupKey：items → tradeId；platforms → platformOriTradeId（缺失回退 tradeId）', () => {
  const it = item({ tradeId: 'T-1', platformOriTradeId: 'PT-1' });
  assert.equal(multiBatchDupKey(it, 'items'), 'T-1');
  assert.equal(multiBatchDupKey(it, 'platforms'), 'PT-1');
  assert.equal(multiBatchDupKey(item({ tradeId: 'T-2', platformOriTradeId: '' }), 'platforms'), 'T-2', '没有平台 Trade Id 时回退 tradeId');
  assert.equal(multiBatchDupKey(item({ tradeId: '' }), 'items'), '', '缺 tradeId 无键（由 dataErrors 报）');
});

/* ---------------- mergeBatchDatasets ---------------- */

test('mergeBatchDatasets：打 __batchId、不改入参、按 datasets 顺序拼接', () => {
  const a = item({ tradeId: 'T-1' });
  const b = item({ tradeId: 'T-9' });
  const m = mergeBatchDatasets([ds('B1', [a]), ds('B2', [b])], { dimension: 'items', dupStrategy: 'none' });
  assert.deepEqual(m.items.map((it) => it.__batchId + ':' + it.tradeId), ['B1:T-1', 'B2:T-9']);
  assert.equal(a.__batchId, undefined, '不修改原 item');
  assert.deepEqual(m.duplicates, []);
  assert.equal(m.duplicateCount, 0);
  assert.deepEqual(m.byBatch, [
    { batchId: 'B1', total: 1, kept: 1, dropped: 0 },
    { batchId: 'B2', total: 1, kept: 1, dropped: 0 },
  ]);
});

test('mergeBatchDatasets：早 / 晚优先（canonical 顺序里最前 / 最后批次胜出）', () => {
  const mk = () => [ds('B1', [item({ tradeId: 'T-1' })]), ds('B2', [item({ tradeId: 'T-1' })]), ds('B3', [item({ tradeId: 'T-3' })])];

  const none = mergeBatchDatasets(mk(), { dimension: 'items', dupStrategy: 'none' });
  assert.equal(none.items.length, 3, '未选策略：不去重');
  assert.equal(none.duplicateCount, 0);
  assert.deepEqual(none.duplicates.map((d) => [d.key, d.items, d.batchIds, d.dropped]), [['T-1', 2, ['B1', 'B2'], 0]]);

  const oldest = mergeBatchDatasets(mk(), { dimension: 'items', dupStrategy: 'oldest' });
  assert.deepEqual(oldest.items.map((it) => it.__batchId + ':' + it.tradeId).sort(), ['B1:T-1', 'B3:T-3'], '早优先保留 B1');
  assert.equal(oldest.duplicateCount, 1);
  assert.equal(oldest.duplicates[0].keptBatchId, 'B1');
  assert.deepEqual(oldest.byBatch, [
    { batchId: 'B1', total: 1, kept: 1, dropped: 0 },
    { batchId: 'B2', total: 1, kept: 0, dropped: 1 },
    { batchId: 'B3', total: 1, kept: 1, dropped: 0 },
  ]);

  const newest = mergeBatchDatasets(mk(), { dimension: 'items', dupStrategy: 'newest' });
  assert.deepEqual(newest.items.map((it) => it.__batchId + ':' + it.tradeId).sort(), ['B2:T-1', 'B3:T-3'], '晚优先保留 B2');
  assert.equal(newest.duplicates[0].keptBatchId, 'B2');
});

test('mergeBatchDatasets：同批次内同键重复**不**算「重复 Item」（那是批次内数据错误）', () => {
  const m = mergeBatchDatasets([ds('B1', [item({ tradeId: 'T-1' }), item({ tradeId: 'T-1' })])], { dimension: 'items', dupStrategy: 'newest' });
  assert.equal(m.items.length, 2, '同批次两条都保留');
  assert.deepEqual(m.duplicates, []);
  assert.equal(m.duplicateCount, 0);
});

test('mergeBatchDatasets：platforms 维度按平台 Trade Id 去重（items 维度同数据不去重）', () => {
  // 两个批次 tradeId 不同、但 platformOriTradeId 相同
  const datasets = () => [
    ds('B1', [item({ tradeId: 'T-1', platformOriTradeId: 'PT-1' })]),
    ds('B2', [item({ tradeId: 'T-2', platformOriTradeId: 'PT-1' })]),
  ];
  const byItems = mergeBatchDatasets(datasets(), { dimension: 'items', dupStrategy: 'newest' });
  assert.equal(byItems.items.length, 2, 'items 维度：tradeId 不同不算重复');
  assert.equal(byItems.duplicateCount, 0);

  const byPid = mergeBatchDatasets(datasets(), { dimension: 'platforms', dupStrategy: 'newest' });
  assert.equal(byPid.items.length, 1, 'platforms 维度：同平台 Trade Id 视为重复');
  assert.equal(byPid.items[0].__batchId, 'B2', '晚优先保留 B2');
  assert.deepEqual(byPid.duplicates.map((d) => [d.key, d.keptBatchId]), [['PT-1', 'B2']]);
});

test('mergeBatchDatasets：skippedItems 也带 __batchId 合并', () => {
  const m = mergeBatchDatasets([
    ds('B1', [], [{ itemId: 'X-1', channel: 'HKTR' }]),
    ds('B2', [], [{ itemId: 'X-2', channel: 'HKTR' }]),
  ], {});
  assert.deepEqual(m.skippedItems.map((s) => s.__batchId + ':' + s.itemId), ['B1:X-1', 'B2:X-2']);
});

/* ---------------- multiBatchPrecheck ---------------- */

test('precheck：两个干净批次 → ok（无任何 findings）', () => {
  const r = multiBatchPrecheck(baseInput());
  assert.equal(r.ok, true);
  assert.deepEqual(r.findings, []);
  assert.equal(r.merged.items.length, 2);
  assert.equal(r.dimension, 'items');
});

test('precheck：少于 2 个批次 / 超过批次上限 → block', () => {
  const one = multiBatchPrecheck(baseInput({ selectedIds: ['B1'], datasets: { B1: ds('B1', [item()]) } }));
  assert.equal(one.ok, false);
  assert.deepEqual(codesOf(one, 'block'), ['noSelection']);
  assert.equal(find(one, 'noSelection').params.n, 1);

  const many = multiBatchPrecheck(baseInput({ limits: { maxBatches: 1, maxItems: 100 } }));
  assert.ok(codesOf(many, 'block').indexOf('tooManyBatches') !== -1);
  assert.equal(find(many, 'tooManyBatches').params.max, 1);
});

test('precheck：批次缺失 / 已删除 / 版本不兼容 / 缺 reportEnv → 各自 block', () => {
  // 缺失：indexById 里没有 B2
  const missing = multiBatchPrecheck(baseInput({ indexById: { B1: batch('B1') } }));
  assert.deepEqual(codesOf(missing, 'block'), ['batchMissing']);
  assert.deepEqual(find(missing, 'batchMissing').batchIds, ['B2']);

  // 已删除
  const deleted = multiBatchPrecheck(baseInput({ indexById: { B1: batch('B1'), B2: batch('B2', { deleted: true }) }, datasets: { B1: ds('B1', [item({ tradeId: 'T-1' })]) } }));
  assert.ok(codesOf(deleted, 'block').indexOf('batchDeleted') !== -1);
  assert.deepEqual(find(deleted, 'batchDeleted').batchIds, ['B2']);

  // 版本不兼容
  const incompat = multiBatchPrecheck(baseInput({ indexById: { B1: batch('B1'), B2: batch('B2', { formatVersion: 1 }) } }));
  assert.ok(codesOf(incompat, 'block').indexOf('batchIncompat') !== -1);
  assert.deepEqual(find(incompat, 'batchIncompat').params.detail, [{ batchId: 'B2', version: 1 }]);

  // 缺 reportEnv（视为一种错误）
  const noEnv = multiBatchPrecheck(baseInput({ indexById: { B1: batch('B1'), B2: batch('B2', { reportEnv: '  ' }) } }));
  assert.ok(codesOf(noEnv, 'block').indexOf('batchNoEnv') !== -1);
  assert.deepEqual(find(noEnv, 'batchNoEnv').batchIds, ['B2']);
});

test('precheck：多个兼容版本共存 → warn（不阻断）', () => {
  const r = multiBatchPrecheck(baseInput({
    compatibleApiVersions: [3, 4],
    indexById: { B1: batch('B1', { formatVersion: 3 }), B2: batch('B2', { formatVersion: 4 }) },
  }));
  assert.equal(r.ok, true, '混合兼容版本不阻断');
  assert.deepEqual(codesOf(r, 'warn'), ['mixedVersions']);
  assert.deepEqual(find(r, 'mixedVersions').params.versions, [3, 4]);
  assert.deepEqual(find(r, 'mixedVersions').params.detail.map((d) => [d.version, d.count]), [[3, 1], [4, 1]]);
});

test('precheck：跨环境（默认不允许）→ block；勾选「允许跨环境批次」→ info 且放行', () => {
  const idx = { B1: batch('B1', { reportEnv: 'ENV-A' }), B2: batch('B2', { reportEnv: 'ENV-B' }) };
  const blocked = multiBatchPrecheck(baseInput({ indexById: idx }));
  assert.equal(blocked.ok, false);
  const f = find(blocked, 'crossEnv');
  assert.equal(f.level, 'block');
  assert.deepEqual(f.params.envs, ['ENV-A', 'ENV-B']);

  const allowed = multiBatchPrecheck(baseInput({
    indexById: idx,
    options: { allowCrossEnv: true, dupStrategy: 'none', dimension: 'items' },
  }));
  assert.equal(allowed.ok, true);
  assert.deepEqual(codesOf(allowed, 'info'), ['crossEnvAllowed']);
  assert.deepEqual(find(allowed, 'crossEnvAllowed').params.envs, ['ENV-A', 'ENV-B']);
});

test('precheck：批次数据加载失败 / 尚未加载 → block', () => {
  const failed = multiBatchPrecheck(baseInput({ loadErrors: { B2: 'HTTP 404' }, datasets: { B1: ds('B1', [item({ tradeId: 'T-1' })]) } }));
  assert.ok(codesOf(failed, 'block').indexOf('batchLoadFailed') !== -1);
  assert.deepEqual(find(failed, 'batchLoadFailed').params.detail, [{ batchId: 'B2', error: 'HTTP 404' }]);

  const notLoaded = multiBatchPrecheck(baseInput({ datasets: { B1: ds('B1', [item({ tradeId: 'T-1' })]) } }));
  assert.ok(codesOf(notLoaded, 'block').indexOf('batchNotLoaded') !== -1);
  assert.deepEqual(find(notLoaded, 'batchNotLoaded').batchIds, ['B2']);
});

test('precheck：多文件批次 item 文件未加载（channels 不是数组）→ block', () => {
  const stub = { tradeId: 'T-2' }; // 没有 channels 数组 = 未加载
  const r = multiBatchPrecheck(baseInput({ datasets: { B1: ds('B1', [item({ tradeId: 'T-1' })]), B2: ds('B2', [stub]) } }));
  assert.equal(r.ok, false);
  const f = find(r, 'itemFilesUnloaded');
  assert.equal(f.level, 'block', '已确认：item 文件未加载阻断');
  assert.equal(f.params.count, 1);
  assert.deepEqual(f.params.detail, [{ batchId: 'B2', n: 1 }]);
});

test('precheck：忽略配置加载失败 → warn（不阻断）', () => {
  const r = multiBatchPrecheck(baseInput({ ignoreMissing: { B1: true } }));
  assert.equal(r.ok, true);
  assert.deepEqual(codesOf(r, 'warn'), ['ignoreConfigMissing']);
  assert.deepEqual(find(r, 'ignoreConfigMissing').batchIds, ['B1']);
});

test('precheck：重复 Item —— 未选策略 → block；选了策略 → 去重 + info', () => {
  const dupData = { B1: ds('B1', [item({ tradeId: 'T-1' })]), B2: ds('B2', [item({ tradeId: 'T-1' })]) };

  const blocked = multiBatchPrecheck(baseInput({ datasets: dupData }));
  assert.equal(blocked.ok, false);
  const f = find(blocked, 'dupItems');
  assert.equal(f.level, 'block');
  assert.equal(f.params.count, 1, '1 个重复组');
  assert.equal(f.params.items, 2);
  assert.deepEqual(f.params.samples, ['T-1']);
  assert.deepEqual(f.batchIds, ['B1', 'B2']);

  const resolved = multiBatchPrecheck(baseInput({
    datasets: dupData,
    options: { allowCrossEnv: false, dupStrategy: 'newest', dimension: 'items' },
  }));
  assert.equal(resolved.ok, true);
  assert.deepEqual(codesOf(resolved, 'info'), ['dupResolved']);
  assert.equal(find(resolved, 'dupResolved').params.count, 1, '移除了 1 条');
  assert.equal(find(resolved, 'dupResolved').params.strategy, 'newest');
  assert.deepEqual(resolved.merged.items.map((it) => it.__batchId + ':' + it.tradeId), ['B2:T-1'], '统计 / 导出用同一份去重结果');

  // 选了策略但没有重复 → info 说明
  const idle = multiBatchPrecheck(baseInput({ options: { allowCrossEnv: false, dupStrategy: 'oldest', dimension: 'items' } }));
  assert.equal(idle.ok, true);
  assert.deepEqual(codesOf(idle, 'info'), ['dupStrategyIdle']);
  assert.equal(find(idle, 'dupStrategyIdle').params.strategy, 'oldest');
});

test('precheck：重复 Item 判定键随统计维度（platforms 维度按平台 Trade Id 判定）', () => {
  const data = {
    B1: ds('B1', [item({ tradeId: 'T-1', platformOriTradeId: 'PT-1' })]),
    B2: ds('B2', [item({ tradeId: 'T-2', platformOriTradeId: 'PT-1' })]),
  };
  const itemsDim = multiBatchPrecheck(baseInput({ datasets: data, options: { allowCrossEnv: false, dupStrategy: 'none', dimension: 'items' } }));
  assert.equal(itemsDim.ok, true, 'items 维度 tradeId 不同 → 不算重复');
  assert.deepEqual(codesOf(itemsDim, 'info'), ['platformPidAcrossBatches'], '只给「跨批次相同平台 Id」说明');

  const pidDim = multiBatchPrecheck(baseInput({ datasets: data, options: { allowCrossEnv: false, dupStrategy: 'none', dimension: 'platforms' } }));
  assert.equal(pidDim.ok, false, 'platforms 维度按平台 Trade Id 判定为重复');
  assert.deepEqual(codesOf(pidDim, 'block'), ['dupItems']);
  assert.deepEqual(find(pidDim, 'dupItems').params.samples, ['PT-1']);
});

test('precheck：数据错误（缺 tradeId / 同批次重复 tradeId / 渠道名解析不出）→ block', () => {
  const noId = multiBatchPrecheck(baseInput({
    datasets: { B1: ds('B1', [item({ tradeId: '' })]), B2: ds('B2', [item({ tradeId: 'T-9' })]) },
  }));
  assert.ok(codesOf(noId, 'block').indexOf('dataErrors') !== -1);
  assert.equal(find(noId, 'dataErrors').params.badIds, 1);

  // 同批次内重复 tradeId（跨批次不算重复）
  const dupSame = multiBatchPrecheck(baseInput({
    datasets: {
      B1: ds('B1', [item({ tradeId: 'T-1' }), item({ tradeId: 'T-1' })]),
      B2: ds('B2', [item({ tradeId: 'T-1' })]),
    },
    options: { allowCrossEnv: false, dupStrategy: 'oldest', dimension: 'items' },
  }));
  assert.deepEqual(codesOf(dupSame, 'block'), ['dataErrors']);
  assert.equal(find(dupSame, 'dataErrors').params.dupIds, 1, '同批次内重复仍然报错');
  assert.deepEqual(find(dupSame, 'dataErrors').params.samples.dupIds, [{ id: 'T-1', bid: 'B1', count: 2 }]);

  // 启用渠道名称为空
  const badName = multiBatchPrecheck(baseInput({
    datasets: {
      B1: ds('B1', [item({ tradeId: 'T-1', channels: [{ id: 1, name: '', sources: [{ id: 1, name: 'A', fields: [] }] }] })]),
      B2: ds('B2', [item({ tradeId: 'T-9' })]),
    },
  }));
  assert.ok(codesOf(badName, 'block').indexOf('dataErrors') !== -1);
  assert.equal(find(badName, 'dataErrors').params.badNames, 1);
});

test('precheck：消息引用不存在的渠道 → block（msgRefErrors）', () => {
  const r = multiBatchPrecheck(baseInput({
    datasets: {
      B1: ds('B1', [item({ tradeId: 'T-1', errors: [{ channel: 'NOPE', type: 'x', msg: 'm' }] })]),
      B2: ds('B2', [item({ tradeId: 'T-9' })]),
    },
  }));
  assert.equal(r.ok, false);
  assert.deepEqual(codesOf(r, 'block'), ['msgRefErrors']);
  assert.equal(find(r, 'msgRefErrors').params.count, 1);
});

test('precheck：同批次同平台 Trade Id 属性冲突 —— platforms 维度 block，items 维度 warn', () => {
  const data = {
    B1: ds('B1', [
      item({ tradeId: 'T-1', platformOriTradeId: 'PT-1', platform: 'P-A' }),
      item({ tradeId: 'T-2', platformOriTradeId: 'PT-1', platform: 'P-B' }),
    ]),
    B2: ds('B2', [item({ tradeId: 'T-9' })]),
  };
  const pid = multiBatchPrecheck(baseInput({ datasets: data, options: { allowCrossEnv: false, dupStrategy: 'none', dimension: 'platforms' } }));
  assert.equal(find(pid, 'platformConflicts').level, 'block');
  assert.equal(pid.ok, false);

  const items = multiBatchPrecheck(baseInput({ datasets: data, options: { allowCrossEnv: false, dupStrategy: 'none', dimension: 'items' } }));
  assert.equal(find(items, 'platformConflicts').level, 'warn');
  assert.equal(items.ok, true, 'items 维度不阻断（与单批次一致）');
});

test('precheck：未比较 Item → info；合并后 0 个 item → block（noItems）', () => {
  const withSkipped = multiBatchPrecheck(baseInput({
    datasets: { B1: ds('B1', [item({ tradeId: 'T-1' })], [{ itemId: 'X-1' }]), B2: ds('B2', [item({ tradeId: 'T-9' })]) },
  }));
  assert.equal(withSkipped.ok, true);
  assert.deepEqual(codesOf(withSkipped, 'info'), ['skippedItems']);
  assert.equal(find(withSkipped, 'skippedItems').params.count, 1);

  const empty = multiBatchPrecheck(baseInput({ datasets: { B1: ds('B1', []), B2: ds('B2', []) } }));
  assert.equal(empty.ok, false);
  assert.deepEqual(codesOf(empty, 'block'), ['noItems']);
});

test('precheck：合并后 item 数超过上限 → block（tooManyItems）', () => {
  const r = multiBatchPrecheck(baseInput({
    datasets: {
      B1: ds('B1', [item({ tradeId: 'T-1' }), item({ tradeId: 'T-2' })]),
      B2: ds('B2', [item({ tradeId: 'T-9' })]),
    },
    limits: { maxBatches: 10, maxItems: 2 },
  }));
  assert.ok(codesOf(r, 'block').indexOf('tooManyItems') !== -1);
  assert.deepEqual(find(r, 'tooManyItems').params, { n: 3, max: 2 });
});

test('precheck：输出按 block → warn → info 稳定排序，未知配置回退默认值', () => {
  const r = multiBatchPrecheck(baseInput({
    indexById: {
      B1: batch('B1', { reportEnv: 'ENV-A' }),
      B2: batch('B2', { reportEnv: 'ENV-B', formatVersion: 3 }),
    },
    compatibleApiVersions: [3, 4],
    ignoreMissing: { B2: true },
    datasets: { B1: ds('B1', [item({ tradeId: 'T-1' })]), B2: ds('B2', [item({ tradeId: 'T-1' })]) },
  }));
  const levels = r.findings.map((f) => f.level);
  const order = { block: 0, warn: 1, info: 2 };
  assert.deepEqual(levels, levels.slice().sort((a, b) => order[a] - order[b]), '级别有序');
  assert.equal(r.ok, false);
  assert.equal(r.findings[0].level, 'block', '第一条一定是阻断项');
  // 未知 / 非法配置回退默认
  const fallback = multiBatchPrecheck(baseInput({ options: { allowCrossEnv: 'yes', dupStrategy: 'wat', dimension: 'fields' }, limits: { maxBatches: 'x' } }));
  assert.equal(fallback.dimension, 'items');
  assert.equal(fallback.dupStrategy, 'none');
  assert.deepEqual(fallback.limits, MULTI_BATCH_LIMIT_DEFAULTS);
});
