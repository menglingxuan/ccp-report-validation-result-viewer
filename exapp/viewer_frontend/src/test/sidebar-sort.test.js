// 侧栏排序下拉（原始顺序 / Item Id 升•降 / Item Id(平台) 升•降）回归测试。
//
// 需求：侧栏【复制】按钮前面新增一个排序下拉框，可按「原始顺序」「Item Id」「Item Id(平台)」排序，
// 且需要区分升序 / 降序（报告日期档位已按用户要求去掉）。
// 设计要点：
//   - 默认「原始顺序」= 数据文件里的顺序（以前恒按报告日期倒序，现在由这个下拉决定）；
//     **原始顺序不等于报告日期降序**：数据文件里的先后由生成方决定（样例数据恰好是日期升序）；
//   - 排序本身是**纯函数**（core.js 的 sortSidebarItems），只换顺序、不重算任何统计；
//   - 取值自名单是 `SIDEBAR_SORTS`（HTML <option> 与 state 校验共用），非法值回落 raw；
//   - 自然排序（T-…-2 在 T-…-10 前），**空值恒排最后（不随升/降序翻转）**；
//   - 稳定：主键相同时保留数据文件里的相对顺序。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sortSidebarItems, SIDEBAR_SORTS } from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(path.join(PUBLIC_DIR, p), 'utf8');
const APP = read('app.js');
const HTML = read('index.html');
const I18N = JSON.parse(read('i18n.json'));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

const items = [
  { tradeId: 'T-10', platformOriTradeId: 'PT-2', reportDate: '2024-08-12' },
  { tradeId: 'T-2', platformOriTradeId: 'PT-10', reportDate: '2024-08-10' },
  { tradeId: 'T-1', platformOriTradeId: '', reportDate: '' },
  { tradeId: 'T-3', platformOriTradeId: 'PT-1', reportDate: '2024-08-11' },
];
const ids = (list) => list.map((it) => it.tradeId);

test('原始顺序：保持数据文件顺序，且不改动入参', () => {
  const before = items.slice();
  assert.deepEqual(ids(sortSidebarItems(items, 'raw')), ['T-10', 'T-2', 'T-1', 'T-3']);
  assert.deepEqual(items, before, '入参不被修改');
  // 未知 / 缺省值一律按原始顺序（下拉值被改坏时不至于把列表打乱）
  assert.deepEqual(ids(sortSidebarItems(items, 'other')), ['T-10', 'T-2', 'T-1', 'T-3']);
  assert.deepEqual(ids(sortSidebarItems(items, undefined)), ['T-10', 'T-2', 'T-1', 'T-3']);
  // 旧取值（无方向后缀）已废弃，同样回落原始顺序，不会误以为「按 id 排」
  assert.deepEqual(ids(sortSidebarItems(items, 'id')), ['T-10', 'T-2', 'T-1', 'T-3'], '旧值 id 回落 raw');
  assert.deepEqual(ids(sortSidebarItems(items, 'pid')), ['T-10', 'T-2', 'T-1', 'T-3'], '旧值 pid 回落 raw');
  assert.deepEqual(sortSidebarItems(null, 'id-asc'), [], '空输入安全');
});

test('Item Id：升序 / 降序，自然排序（不是字典序）', () => {
  assert.deepEqual(ids(sortSidebarItems(items, 'id-asc')), ['T-1', 'T-2', 'T-3', 'T-10'], 'T-2 在 T-10 前');
  assert.deepEqual(ids(sortSidebarItems(items, 'id-desc')), ['T-10', 'T-3', 'T-2', 'T-1'], '降序是升序的反向');
});

test('Item Id(平台)：升 / 降序，空值恒排最后（不随方向翻转）', () => {
  assert.deepEqual(ids(sortSidebarItems(items, 'pid-asc')), ['T-3', 'T-10', 'T-2', 'T-1'],
    'PT-1 → PT-2 → PT-10 → 空');
  assert.deepEqual(ids(sortSidebarItems(items, 'pid-desc')), ['T-2', 'T-10', 'T-3', 'T-1'],
    'PT-10 → PT-2 → PT-1 → 空（空值仍在最后）');
});

test('报告日期不再参与排序：date-asc / date-desc 视为非法值，回落原始顺序', () => {
  // 这两档已按用户要求从下拉中去掉；即使旧深链接 / 旧 state 传来也不打乱列表
  assert.deepEqual(ids(sortSidebarItems(items, 'date-asc')), ['T-10', 'T-2', 'T-1', 'T-3']);
  assert.deepEqual(ids(sortSidebarItems(items, 'date-desc')), ['T-10', 'T-2', 'T-1', 'T-3']);
});

test('稳定：主键相同的 item 保持数据文件里的相对顺序', () => {
  const samePid = [
    { tradeId: 'A-1', platformOriTradeId: 'PT-9' },
    { tradeId: 'B-1', platformOriTradeId: 'PT-9' },
    { tradeId: 'C-1', platformOriTradeId: 'PT-1' },
  ];
  assert.deepEqual(ids(sortSidebarItems(samePid, 'pid-asc')), ['C-1', 'A-1', 'B-1'], '同 pid 内部不重排');
  assert.deepEqual(ids(sortSidebarItems(samePid, 'pid-desc')), ['A-1', 'B-1', 'C-1'], '降序同样稳定');
});

test('界面：下拉在【复制】前面，五个选项（默认原始顺序）且取值与 SIDEBAR_SORTS 一致', () => {
  const sortAt = HTML.indexOf('id="itemSort"');
  const copyAt = HTML.indexOf('id="itemCopyBtn"');
  assert.ok(sortAt > 0 && copyAt > 0 && sortAt < copyAt, '排序下拉必须在复制按钮之前');
  const block = HTML.slice(sortAt, copyAt);
  const values = Array.from(block.matchAll(/<option value="([^"]+)"/g)).map((m) => m[1]);
  assert.deepEqual(values, SIDEBAR_SORTS, '<option> 取值与顺序必须与 SIDEBAR_SORTS 一致');
  assert.equal(values[0], 'raw', 'raw 是第一个选项（默认值）');
  assert.deepEqual(values, ['raw', 'id-asc', 'id-desc', 'pid-asc', 'pid-desc'], '不再提供报告日期档位');
  // 升 / 降序各自独立成项，而不是靠一个开关
  ['id-asc', 'id-desc', 'pid-asc', 'pid-desc'].forEach((v) => {
    assert.ok(values.includes(v), '缺选项 ' + v);
  });
  // 侧栏状态：默认 raw
  assert.match(APP, /itemSort: 'raw',/, 'state.itemSort 默认 raw');
  assert.match(APP, /return sortSidebarItems\(list, state\.itemSort\);/, '侧栏列表按所选方式排序');
  assert.match(APP, /state\.itemSort = SIDEBAR_SORTS\.indexOf\(v\) === -1 \? 'raw' : v;/, '非法值回落 raw');
  // 排序变化要进 sidebarSig（否则 combined 模式不会回到顶部 / 不重排）
  assert.match(APP, /state\.itemProducts\.join\(','\), state\.itemSort\]\.join\('\|'\)/, 'sidebarSig 含排序');
  // 切批次 / 回退默认数据后控件与 state 同步
  assert.match(APP, /const sortSel = document\.getElementById\('itemSort'\);/, '控件回写');
  assert.match(APP, /if \(sortSel\) sortSel\.value = state\.itemSort \|\| 'raw';/, '回写当前排序');
});

test('文案：三语齐全，且选项文字由 applyStaticText 按 SIDEBAR_SORTS 逐项写入', () => {
  const keys = ['sidebarSortTitle', 'sidebarSortRaw', 'sidebarSortIdAsc', 'sidebarSortIdDesc',
    'sidebarSortPidAsc', 'sidebarSortPidDesc'];
  LANGS.forEach((lang) => {
    keys.forEach((k) => {
      assert.equal(typeof I18N[lang][k], 'string', lang + ' 缺 ' + k);
      assert.ok(I18N[lang][k].length > 0, lang + '.' + k + ' 不能为空');
    });
    // 已删除的日期档文案不能残留（i18n 严格 1:1，死键会被别的测试拦住，这里双保险）
    assert.equal(I18N[lang].sidebarSortDateAsc, undefined, lang + ' 仍残留 sidebarSortDateAsc');
    assert.equal(I18N[lang].sidebarSortDateDesc, undefined, lang + ' 仍残留 sidebarSortDateDesc');
  });
  // 升 / 降序文案必须真的不同（否则下拉里看不出方向）
  LANGS.forEach((lang) => {
    [['sidebarSortIdAsc', 'sidebarSortIdDesc'], ['sidebarSortPidAsc', 'sidebarSortPidDesc']]
      .forEach(([a, b]) => assert.notEqual(I18N[lang][a], I18N[lang][b], lang + ' 的 ' + a + '/' + b + ' 文案重复'));
  });
  assert.match(APP, /SIDEBAR_SORTS\.forEach\(function \(v, i\) \{\s*if \(sortSelEl\.options\[i\]\) sortSelEl\.options\[i\]\.text = t\(sortKeys\[v\]\);/, '选项文字逐项写入');
  assert.match(APP, /sortSelEl\.setAttribute\('aria-label', t\('sidebarSortTitle'\)\);/, '无障碍标签');
});
