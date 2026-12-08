/*
 * 健康总览 —— 两张 Item 明细表的表头排序（Item 详细列表 / Item 详细列表 2）
 *
 * 关注点：
 *   1) 排序值口径（尤其 perItem 行没有 passed 字段，必须由 total - failed 现算，
 *      否则点「通过」表头会整列当 undefined，看起来像没反应）；
 *   2) 升降序切换 / 字符串列用 localeCompare；
 *   3) 排序是**纯前端重排**：只重绘缓存，不重新统计；并且会把页码复位到第 1 页；
 *   4) 两张明细表"始终有一个排序列"，分布表仍是三态（降 → 升 → 取消）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(p, 'utf8');
const APP = read(path.join(PUBLIC_DIR, 'app.js'));

// 直接执行 app.js 里那段真实源码（排序状态 + 取值 + 比较），避免测试里再抄一份实现。
const SORT_SRC = APP.slice(APP.indexOf('const HEALTH_SORT = {'), APP.indexOf('function healthPagerHTML('));
const S = new Function(SORT_SRC + '\nreturn { HEALTH_SORT, HEALTH_SORT_NUM_KEYS, HEALTH_SORT_STICKY, healthSortArrow, healthItemSortVal, sortHealthItemRows };')();

// perItem 行（无 passed 字段，与 core.js 的 perItem 形状一致）
const row = (id, failed, total) => ({ id, pid: 'PT-' + id, failed, total });
const rows = [row('A', 5, 100), row('B', 20, 40), row('C', 0, 7), row('D', 1, 1)];

test('排序值：perItem 行没有 passed 字段 → 用 total - failed 现算', () => {
  const r = row('A', 3, 10);
  assert.equal(r.passed, undefined, '前提：perItem 行确实没有 passed 字段');
  assert.equal(S.healthItemSortVal(r, 'passed'), 7);
  // 合并组的行自带 passed，结果必须与现算一致
  assert.equal(S.healthItemSortVal({ passed: 7, failed: 3, total: 10 }, 'passed'), 7);
  assert.equal(S.healthItemSortVal(r, 'failed'), 3);
  assert.equal(S.healthItemSortVal(r, 'total'), 10);
  assert.equal(S.healthItemSortVal(r, 'id'), 'A');
  // 合并表的「通过字段数 / 失败字段数」就是行上的 passed / failed（组级两列直接用 row.passItems / failItems）
  const g = { id: 'PT-1', items: 2, passItems: 1, failItems: 1, passed: 30, failed: 4, total: 34 };
  assert.equal(S.healthItemSortVal(g, 'passedFields'), 30);
  assert.equal(S.healthItemSortVal(g, 'failedFields'), 4);
  assert.equal(S.healthItemSortVal(g, 'passItems'), 1);
  assert.equal(S.healthItemSortVal(g, 'failItems'), 1);
});

test('排序值：通过率按数值比（不按 "13.64%" 这类字符串）', () => {
  assert.equal(S.healthItemSortVal(row('A', 3, 4), 'rate'), 0.25);
  assert.equal(S.healthItemSortVal(row('B', 0, 4), 'rate'), 1);
  assert.equal(S.healthItemSortVal(row('C', 0, 0), 'rate'), 0, '字段总数 0 时不除零');
});

test('排序：数值列降序 / 升序', () => {
  const desc = S.sortHealthItemRows(rows.slice(), { key: 'failed', dir: -1 }).map((r) => r.id);
  assert.deepEqual(desc, ['B', 'A', 'D', 'C'], '失败降序');
  const asc = S.sortHealthItemRows(rows.slice(), { key: 'failed', dir: 1 }).map((r) => r.id);
  assert.deepEqual(asc, ['C', 'D', 'A', 'B'], '失败升序');
  const byPassed = S.sortHealthItemRows(rows.slice(), { key: 'passed', dir: -1 }).map((r) => r.id);
  assert.deepEqual(byPassed, ['A', 'B', 'C', 'D'], '通过数降序（95 / 20 / 7 / 0）');
  const byTotal = S.sortHealthItemRows(rows.slice(), { key: 'total', dir: -1 }).map((r) => r.id);
  assert.deepEqual(byTotal, ['A', 'B', 'C', 'D'], '字段总数降序');
});

test('排序：字符串列（Item ID / 平台 Trade ID）用 localeCompare，升降序互为镜像', () => {
  const list = [{ id: 'T-2', failed: 0, total: 1 }, { id: 'T-10', failed: 0, total: 1 }, { id: 'T-1', failed: 0, total: 1 }];
  const asc = S.sortHealthItemRows(list.slice(), { key: 'id', dir: 1 }).map((r) => r.id);
  const desc = S.sortHealthItemRows(list.slice(), { key: 'id', dir: -1 }).map((r) => r.id);
  // 不写死具体顺序：ICU 排序对数字段天然友好（T-1 < T-10 < T-2），与 localeCompare 一致即可
  assert.deepEqual(asc, list.map((r) => r.id).sort((a, b) => a.localeCompare(b)), '升序 = localeCompare');
  assert.deepEqual(desc, asc.slice().reverse(), '降序是升序的反向');
  assert.equal(new Set(asc).size, 3, '没有丢行');
});

test('排序：没有排序列时原样返回（不改变顺序、不抛错）', () => {
  assert.deepEqual(S.sortHealthItemRows(rows.slice(), null).map((r) => r.id), ['A', 'B', 'C', 'D']);
  assert.deepEqual(S.sortHealthItemRows(rows.slice(), { key: '', dir: -1 }).map((r) => r.id), ['A', 'B', 'C', 'D']);
});

test('默认状态：两张明细表默认失败降序，且被列为"常驻排序列"', () => {
  assert.deepEqual(S.HEALTH_SORT.peritem, { key: 'failed', dir: -1 });
  // 合并表同时有「组级」与「字段级」两套列，默认按字段失败数降序（与改版前完全一致）
  assert.deepEqual(S.HEALTH_SORT.items2, { key: 'failedFields', dir: -1 });
  assert.ok(S.HEALTH_SORT_STICKY.peritem && S.HEALTH_SORT_STICKY.items2, '明细表常驻排序列');
  assert.ok(!S.HEALTH_SORT_STICKY.err && !S.HEALTH_SORT_STICKY.warn, '分布表仍是三态');
  // 数值列默认降序，其余默认升序
  ['items', 'passed', 'failed', 'total', 'rate', 'count', 'passItems', 'failItems', 'passedFields', 'failedFields']
    .forEach((k) => assert.ok(S.HEALTH_SORT_NUM_KEYS[k], k + ' 应算数值列'));
  ['id'].forEach((k) => assert.ok(!S.HEALTH_SORT_NUM_KEYS[k], k + ' 是字符串列'));
});

test('箭头：未排序列 ⇅，当前列升 ▲ / 降 ▼', () => {
  const sort = { key: 'failed', dir: -1 };
  assert.equal(S.healthSortArrow(sort, 'failed'), '▼');
  assert.equal(S.healthSortArrow({ key: 'failed', dir: 1 }, 'failed'), '▲');
  assert.equal(S.healthSortArrow(sort, 'passed'), '⇅');
});

test('两张表都走排序：entries 构建时应用 HEALTH_SORT', () => {
  const per = APP.slice(APP.indexOf('function healthPerItemEntries('), APP.indexOf('function renderHealthPerItem('));
  assert.match(per, /sortHealthItemRows\(list, HEALTH_SORT\.peritem\)/, '逐 item 表排序');
  const it2 = APP.slice(APP.indexOf('function healthItem2Entries('), APP.indexOf('function renderHealthPerItem2('));
  assert.match(it2, /sortHealthItemRows\(list, HEALTH_SORT\.items2\)/, '合并表排序');
});

test('表头：两张表的可排序列都带 data-kind / data-sort，分布列不可排序', () => {
  // 只看 <thead> 那段：row 单元格里也写着 'passed' / 'total'，容易误判
  const head = (src) => {
    const i = src.indexOf('<table class="hp-table"><thead><tr>');
    return src.slice(i, src.indexOf('</tr></thead>', i));
  };

  const perTable = APP.slice(APP.indexOf('function renderHealthPerItem('), APP.indexOf('function healthItem2Entries('));
  assert.match(perTable, /data-kind="peritem"/, '逐 item 表 kind');
  ['id', 'passed', 'failed', 'total', 'rate'].forEach((k) => {
    assert.ok(head(perTable).includes("'" + k + "')"), '逐 item 表该 / 列可排序：' + k);
  });
  // 分布 / 详情列不传 key → 渲染成普通 th（不带 data-sort）
  assert.match(perTable, /if \(!key\) return '<th'/, '无 key 的列不排序');

  const it2Table = APP.slice(APP.indexOf('function renderHealthPerItem2('), APP.indexOf("/* ---------- 健康总览进度条"));
  assert.match(it2Table, /data-kind="items2"/, '合并表 kind');
  assert.match(it2Table, /if \(!key\) return '<th'/, '分布列不排序');
  ['id', 'items', 'passItems', 'failItems', 'passedFields', 'failedFields', 'total', 'rate'].forEach((k) => {
    assert.ok(head(it2Table).includes("'" + k + "'"), '合并表该列可排序：' + k);
  });
});

test('点击表头：数值列默认降序、字符串列默认升序，并复位到第 1 页', () => {
  const handler = APP.slice(APP.indexOf("const hs = e.target.closest('.health-sortable');"), APP.indexOf('const hp = e.target.closest(\'[data-hpage]\');'));
  assert.match(handler, /s\.dir = HEALTH_SORT_NUM_KEYS\[key\] \? -1 : 1/, '数值列先降序，字符串列先升序');
  assert.match(handler, /HEALTH_PAGE\[kind\] = 1/, '换排序列回到第 1 页');
  assert.match(handler, /repaintHealthFromCache\(\); \/\/ 只是重新排序/, '只重绘，不重算');
  assert.ok(!/startHealth\(|computeHealth/.test(handler), '点击表头不触发重新统计');
});

test('点击表头：明细表在升/降之间循环，分布表仍是三态', () => {
  const handler = APP.slice(APP.indexOf("const hs = e.target.closest('.health-sortable');"), APP.indexOf('const hp = e.target.closest(\'[data-hpage]\');'));
  assert.match(handler, /if \(HEALTH_SORT_STICKY\[kind\]\) s\.dir = 1; else \{ s\.key = ''; s\.dir = 1; \}/, '只有分布表能取消排序');
});

test('样式：可排序表头有指针 / 箭头样式，当前列加重显示', () => {
  const CSS = read(path.join(PUBLIC_DIR, 'index.html'));
  assert.match(CSS, /\.health-sortable \{ cursor: pointer/, '鼠标指针');
  assert.match(CSS, /\.health-sortable \.sort-arrow/, '箭头样式');
  assert.match(CSS, /th\.hp-sortable\.sorted/, '当前排序列加重');
});
