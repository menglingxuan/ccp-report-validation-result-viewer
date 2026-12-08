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

test('筛选默认全部：不传 / 空 / ALL 都等于不过滤', () => {
  const all = computeHealthPure(sample(), 'ALL', 'ALL', {});
  assert.equal(all.total, 8);
  assert.equal(all.perItem.length, 4);
  assert.deepEqual(normalizeHealthFilters(), { platform: 'ALL', category: 'ALL', product: 'ALL' });
  assert.deepEqual(normalizeHealthFilters({ platform: '', category: null, product: 'ALL' }),
    { platform: 'ALL', category: 'ALL', product: 'ALL' });
  const same = computeHealthPure(sample(), 'ALL', 'ALL', {}, null, { platform: 'ALL', category: 'ALL', product: 'ALL' });
  assert.equal(same.total, all.total);
  assert.deepEqual(same.perItem, all.perItem, '筛选为 ALL 时与不传逐字段相同');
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

test('界面侧：三个下拉默认「全部」，改值后重新统计，且计入缓存键 / Worker 请求', () => {
  // 状态：默认全部
  assert.match(APP, /let HEALTH_PLATFORM = 'ALL';/, '平台默认全部');
  assert.match(APP, /let HEALTH_CATEGORY = 'ALL';/, '产品分类默认全部');
  assert.match(APP, /let HEALTH_PRODUCT = 'ALL';/, '产品默认全部');
  // 值域由数据得出（不写死枚举）+ 各值 item 数
  assert.match(APP, /function healthFilterFacets\(key\) \{/, '筛选值域由数据得出');
  assert.match(APP, /healthFilterSelect\('healthPlatform', 'sidebarPlatform', 'platform', HEALTH_PLATFORM\)/, '平台下拉');
  assert.match(APP, /healthFilterSelect\('healthCategory', 'healthProductCategory', 'productCategory', HEALTH_CATEGORY\)/, '产品分类下拉');
  assert.match(APP, /healthFilterSelect\('healthProduct', 'sidebarProduct', 'product', HEALTH_PRODUCT\)/, '产品下拉');
  assert.match(APP, /'<option value="ALL"'\s*\+\s*\(value === 'ALL' \? ' selected' : ''\)/, '首项是「全部…」且按当前值选中');
  // 改值 → 重新统计（缓存键含筛选签名，不会复用旧结果）
  assert.match(APP, /if \(e\.target\.id === 'healthPlatform'\) \{ HEALTH_PLATFORM = e\.target\.value; renderHealthBody\(HEALTH_DATE, HEALTH_CHANNEL\); return; \}/);
  assert.match(APP, /if \(e\.target\.id === 'healthCategory'\) \{ HEALTH_CATEGORY = e\.target\.value; renderHealthBody\(HEALTH_DATE, HEALTH_CHANNEL\); return; \}/);
  assert.match(APP, /if \(e\.target\.id === 'healthProduct'\) \{ HEALTH_PRODUCT = e\.target\.value; renderHealthBody\(HEALTH_DATE, HEALTH_CHANNEL\); return; \}/);
  assert.match(APP, /function healthFilterSig\(\) \{ const f = healthFilters\(\); return \[f\.platform, f\.category, f\.product\]\.join\('\|'\); \}/);
  // 缓存键与 Worker 请求都带上筛选
  assert.match(APP, /function healthCacheKey\(date, channel\) \{ return String\(date\) \+ '\|' \+ String\(channel\) \+ '\|' \+ healthPlanSig\(\) \+ '\|' \+ healthFilterSig\(\); \}/,
    '缓存键含筛选签名');
  assert.match(APP, /const payload = \{ date: date, channel: channel, ignoreConfig: IGNORE_CONFIG, plan: plan, filters: healthFilters\(\) \};/,
    '筛选随 Worker 请求下发');
  assert.match(APP, /computeHealthPure\(items, date, channel, IGNORE_CONFIG, plan, filters\)/, '主线程回退路径也带筛选');
  // 筛空了要明说，而不是满屏 0 与「无记录」
  assert.match(APP, /\(!h\.items\.length \? '<div class="health-nomatch">' \+ esc\(t\('healthNoMatch'\)\) \+ '<\/div>' : ''\)/, '无匹配 item 时给出提示条');
  // worker 透传给分块计算
  assert.match(WORKER, /p\.chunkSize,[\s\S]{0,240}p\.plan,[\s\S]{0,240}p\.filters[\s\S]{0,40}\);/, 'worker 透传筛选');
});
