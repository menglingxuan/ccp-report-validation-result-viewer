// 健康总览的 item 级筛选：平台 / 产品分类 / 产品（默认全部）。
//
// 三者都是 **item 自身的属性**，所以在进入统计前先过滤 item：
// 字段汇总、逐 item 明细、类型×渠道聚合、各维度图表都会自动跟随，
// 不需要在每个统计函数里再补一遍判断（补一遍就是四份口径，迟早对不上）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeHealthPure, computeHealthChunked, normalizeHealthFilters,
} from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => fs.readFileSync(path.join(SRC_DIR, 'public', p), 'utf8');
const APP = read('app.js');
const WORKER = read('worker.js');

const item = (id, extra) => Object.assign({
  tradeId: id,
  reportDate: '2024-08-10',
  channels: [{ id: 1, name: 'HKTR', sources: [{ id: 1, name: 'S1', fields: [
    { id: '1', name: 'f1', result: 'PASSED' },
    { id: '2', name: 'f2', result: 'PASSED' },
  ] }] }],
  errors: [], warnings: [],
}, extra || {});

// 4 个 item，覆盖 2 个平台 × 2 个分类 × 3 个产品（含一个失败字段）。
function sample() {
  return [
    item('A1', { platform: 'P-A', productCategory: 'IR', product: 'IRS' }),
    item('A2', { platform: 'P-A', productCategory: 'FX', product: 'FXO', channels: [{ id: 1, name: 'HKTR', sources: [{ id: 1, name: 'S1', fields: [
      { id: '1', name: 'f1', result: 'PASSED' },
      { id: '2', name: 'f2', result: 'FAILED' },
    ] }] }], errors: [{ type: 'E1', channel: 'HKTR', text: 'x' }] }),
    item('B1', { platform: 'P-B', productCategory: 'IR', product: 'OIS' }),
    item('B2', { platform: 'P-B', productCategory: 'FX', product: 'FXS' }),
  ];
}

test('筛选默认全部：不传 / 空 / ALL / 空数组都等于不过滤', () => {
  const all = computeHealthPure(sample(), 'ALL', 'ALL', {});
  assert.equal(all.total, 8);
  assert.equal(all.perItem.length, 4);
  const EMPTY = { platform: [], category: [], product: [], source: [] };
  assert.deepEqual(normalizeHealthFilters(), EMPTY);
  assert.deepEqual(normalizeHealthFilters({ platform: '', category: null, product: 'ALL', source: [] }), EMPTY);
  const same = computeHealthPure(sample(), 'ALL', 'ALL', {}, null, { platform: [], category: [], product: [], source: [] });
  assert.equal(same.total, all.total);
  assert.deepEqual(same.perItem, all.perItem, '筛选为空时与不传逐字段相同');
});

test('按平台 / 产品分类 / 产品筛选：所有统计结果一起跟着缩小', () => {
  const plat = computeHealthPure(sample(), 'ALL', 'ALL', {}, null, { platform: 'P-B' });
  assert.deepEqual(plat.items.map((i) => i.tradeId), ['B1', 'B2'], '只保留该平台的 item');
  assert.equal(plat.total, 4, '字段总数随之缩小');
  assert.equal(plat.perItem.length, 2);
  assert.deepEqual(plat.perItem.map((p) => p.id), ['B1', 'B2'], '逐 item 明细随之缩小');
  assert.deepEqual(plat.errAgg, {}, '该平台没有错误 → 聚合里也没有');
  assert.equal(plat.warnings, 0);

  const cat = computeHealthPure(sample(), 'ALL', 'ALL', {}, null, { category: 'FX' });
  assert.equal(cat.total, 4);
  assert.equal(cat.errors, 1, '错误条数只算 FX 分类里的');
  assert.deepEqual(Object.keys(cat.errAgg), ['E1|HKTR']);

  const prod = computeHealthPure(sample(), 'ALL', 'ALL', {}, null, { product: 'IRS' });
  assert.deepEqual(prod.items.map((i) => i.tradeId), ['A1']);
  assert.equal(prod.total, 2);
  assert.equal(prod.failed, 0);
});

test('多选：数组值取并集（平台 / 产品 / 报告渠道）', () => {
  const all = computeHealthPure(sample(), 'ALL', 'ALL', {});
  // 平台多选：两个都勾 = 全部（与不传逐字段相同）
  const twoPlat = computeHealthPure(sample(), 'ALL', 'ALL', {}, null, { platform: ['P-A', 'P-B'] });
  assert.equal(twoPlat.total, all.total);
  assert.deepEqual(twoPlat.perItem, all.perItem);
  // 只勾一个 = 单选口径
  const onePlat = computeHealthPure(sample(), 'ALL', 'ALL', {}, null, { platform: ['P-B'] });
  const singlePlat = computeHealthPure(sample(), 'ALL', 'ALL', {}, null, { platform: 'P-B' });
  assert.deepEqual(onePlat.perItem, singlePlat.perItem, '数组与字符串入参同口径');
  // 产品多选：A1(IRS) + A2(FXO)
  const prods = computeHealthPure(sample(), 'ALL', 'ALL', {}, null, { product: ['IRS', 'FXO'] });
  assert.deepEqual(prods.items.map((i) => i.tradeId), ['A1', 'A2']);
  // 报告渠道也是多选：只勾 HKTR 时 total 与单选一致；多选与筛选数组叠加
  const chMulti = computeHealthPure(sample(), 'ALL', ['HKTR'], {});
  const chSingle = computeHealthPure(sample(), 'ALL', 'HKTR', {});
  assert.deepEqual(chMulti.perItem, chSingle.perItem, '渠道数组与字符串同口径');
  const both = computeHealthPure(sample(), 'ALL', ['HKTR', 'JSFA'], {});
  assert.equal(both.total, chSingle.total, '样例数据只有 HKTR 有字段，多加一个渠道不改变结果');
});

test('筛选可与日期 / 渠道叠加，且与分块计算一致', () => {
  const items = sample().concat([item('C1', { reportDate: '2024-08-11', platform: 'P-B', productCategory: 'IR', product: 'IRS' })]);
  const one = computeHealthPure(items, '2024-08-10', 'HKTR', {}, null, { platform: 'P-B' });
  assert.deepEqual(one.items.map((i) => i.tradeId), ['B1', 'B2']);
  const none = computeHealthPure(items, '2024-08-11', 'HKTR', {}, null, { platform: 'P-A' });
  assert.equal(none.total, 0);
  assert.deepEqual(none.perItem, [], '筛空了就是空结果，不报错');
  // 分块（chunkSize = 1）与整批完全一致
  const chunked = computeHealthChunked(items, 'ALL', 'ALL', {}, null, 1, null, { category: 'IR' });
  const whole = computeHealthPure(items, 'ALL', 'ALL', {}, null, { category: 'IR' });
  assert.equal(chunked.total, whole.total);
  assert.deepEqual(chunked.perItem, whole.perItem);
  assert.deepEqual(chunked.errAgg, whole.errAgg);
});

test('界面侧：筛选默认全部，多选取并集，改值后重新统计且计入缓存键 / Worker 请求', () => {
  // 状态：默认全空（空数组 = 全部）；除日期外全部多选
  assert.match(APP, /let HEALTH_PLATFORM = \[\];/, '平台默认全部');
  assert.match(APP, /let HEALTH_CATEGORY = \[\];/, '产品分类默认全部');
  assert.match(APP, /let HEALTH_PRODUCT = \[\];/, '产品默认全部');
  // 值域由数据得出（不写死枚举）+ 各值 item 数
  assert.match(APP, /function healthFilterFacets\(key\) \{/, '筛选值域由数据得出');
  assert.match(APP, /if \(healthFilterOn\('platform'\)\) html \+= healthFilterMultiHTML\('platform'\);/, '平台多选');
  assert.match(APP, /if \(healthFilterOn\('category'\)\) html \+= healthFilterMultiHTML\('category'\);/, '产品分类多选');
  assert.match(APP, /if \(healthFilterOn\('product'\)\) html \+= healthFilterMultiHTML\('product'\);/, '产品多选');
  assert.match(APP, /<label class="col-option"><input type="checkbox" data-hval="__ALL__"/, '首项是「全部…」（勾上 = 清空选择）');
  // 改值 → 重新统计（缓存键含筛选签名，不会复用旧结果）
  assert.match(APP, /healthMultiSet\(key, vals\);\s*\n\s*updateHealthMultiBtn\(key\);/, '勾选后写回状态并刷新按钮');
  assert.match(APP, /listEl\.innerHTML = build\(\); \/\/ 只重绘浮层内部/, '只重绘浮层内部（不重建筛选行）');
  assert.match(APP, /renderHealthBody\(HEALTH_DATE, HEALTH_CHANNEL\);\s*\n\s*\}\);/, '勾选后重新统计');
  assert.match(APP, /function healthFilterSig\(\) \{/, '筛选签名计入缓存键');
  assert.match(APP, /return \[f\.source\.join\(','\),/, '签名按数组展开');
  // 缓存键与 Worker 请求都带上筛选
  assert.match(APP, /function healthCacheKey\(date, channel\) \{ return String\(date\) \+ '\|' \+ String\(channel\) \+ '\|' \+ healthPlanSig\(\) \+ '\|' \+ healthFilterSig\(\) \+ '\|' \+ healthScopeSig\(\); \}/,
    '缓存键含筛选签名 + 作用域签名');
  assert.match(APP, /const payload = \{ date: date, channel: channel, ignoreConfig: healthScopeIgnore\(\), plan: plan, filters: healthFilters\(\) \};/,
    '筛选随 Worker 请求下发');
  assert.match(APP, /computeHealthPure\(items, date, channel, healthScopeIgnore\(\), plan, filters\)/, '主线程回退路径也带筛选（忽略配置走作用域）');
  // 筛空了要明说，而不是满屏 0 与「无记录」
  assert.match(APP, /\(!h\.items\.length \? '<div class="health-nomatch">' \+ esc\(t\('healthNoMatch'\)\) \+ '<\/div>' : ''\)/, '无匹配 item 时给出提示条');
  // worker 透传给分块计算
  assert.match(WORKER, /p\.chunkSize,[\s\S]{0,240}p\.plan,[\s\S]{0,240}p\.filters[\s\S]{0,40}\);/, 'worker 透传筛选');
});
