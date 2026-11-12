// 侧栏「复制结果集」回归测试。
//  1) 纯函数 itemFieldValues：顺序 / 去重 / 跳过空值 / 字段白名单；
//  2) 源码级结构断言（按钮位置、取数口径、复制与提示）—— 相关逻辑在 app.js 的 DOM 闭包内，Node 无法直接执行。
//
// 需求要点（用户确认过）：
//   - 范围 = **全部筛选结果**（state._sidebarAll），与侧栏滚动位置 / 分页 / 懒加载无关；
//   - 字段 = itemId（item.tradeId）或 platformOriTradeId；
//   - 格式 = 每行一个值，**自动去重**；空值跳过（不产出空行）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { itemFieldValues, COPYABLE_ITEM_FIELDS } from '../public/core.js';

const PUBLIC_DIR = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public');
const APP = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
const HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
const I18N = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'i18n.json'), 'utf8'));

const bySig = (sig, len) => {
  const i = APP.indexOf(sig);
  assert.notEqual(i, -1, '未找到源码片段：' + sig);
  return APP.slice(i, i + (len || 900));
};

/* ---------------- 1. 纯函数 ---------------- */

test('itemFieldValues：顺序沿用入参顺序（= 侧栏列表顺序）', () => {
  const items = [
    { tradeId: 'T-3', platformOriTradeId: 'PT-3' },
    { tradeId: 'T-1', platformOriTradeId: 'PT-1' },
    { tradeId: 'T-2', platformOriTradeId: 'PT-2' },
  ];
  assert.deepEqual(itemFieldValues(items, 'tradeId').values, ['T-3', 'T-1', 'T-2']);
  assert.deepEqual(itemFieldValues(items, 'platformOriTradeId').values, ['PT-3', 'PT-1', 'PT-2']);
});

test('itemFieldValues：默认自动去重（保留首次出现顺序）并统计去重条数', () => {
  const items = [
    { tradeId: 'T-1', platformOriTradeId: 'PT-1' },
    { tradeId: 'T-2', platformOriTradeId: 'PT-1' }, // 同一原始交易拆成两条 item
    { tradeId: 'T-1', platformOriTradeId: 'PT-2' },
  ];
  const a = itemFieldValues(items, 'tradeId');
  assert.deepEqual(a.values, ['T-1', 'T-2']);
  assert.equal(a.duplicates, 1, '重复的 tradeId 计 1 条');
  assert.equal(a.total, 3);
  const b = itemFieldValues(items, 'platformOriTradeId');
  assert.deepEqual(b.values, ['PT-1', 'PT-2']);
  assert.equal(b.duplicates, 1);
});

test('itemFieldValues：dedupe=false 时原样保留（含重复）', () => {
  const items = [{ tradeId: 'T-1' }, { tradeId: 'T-1' }];
  const r = itemFieldValues(items, 'tradeId', { dedupe: false });
  assert.deepEqual(r.values, ['T-1', 'T-1']);
  assert.equal(r.duplicates, 0);
});

test('itemFieldValues：空值 / 空白 / 缺失 / 非字符串 -> 跳过并计数（不产出空行）', () => {
  const items = [
    { tradeId: 'T-1', platformOriTradeId: 'PT-1' },
    { tradeId: '   ', platformOriTradeId: '' },
    { tradeId: 'T-2' },
    { tradeId: 123, platformOriTradeId: null },
    null,
    'not-an-item',
  ];
  const r = itemFieldValues(items, 'platformOriTradeId');
  assert.deepEqual(r.values, ['PT-1'], '只有真实存在的值被复制');
  assert.equal(r.skipped, 5, '其余 5 条全部计入 skipped');
  assert.equal(r.total, 6);
});

test('itemFieldValues：值两端空白被裁剪（粘贴出去不带隐形空格）', () => {
  const r = itemFieldValues([{ tradeId: '  T-1  ' }], 'tradeId');
  assert.deepEqual(r.values, ['T-1']);
});

test('itemFieldValues：字段白名单外的键不复制任何东西（不产出 undefined）', () => {
  assert.deepEqual(COPYABLE_ITEM_FIELDS, ['tradeId', 'platformOriTradeId']);
  const items = [{ tradeId: 'T-1', platform: 'OTC-PLATFORM-A' }];
  ['platform', 'platForm', '', null, undefined, 'tradeId '].forEach(function (field) {
    const r = itemFieldValues(items, field);
    assert.deepEqual(r.values, [], '非法字段应返回空结果：' + String(field));
    assert.equal(r.total, 0);
  });
});

test('itemFieldValues：空输入 / 非数组输入安全返回', () => {
  [undefined, null, 'x', {}, []].forEach(function (v) {
    const r = itemFieldValues(v, 'tradeId');
    assert.deepEqual(r.values, []);
    assert.equal(r.total, 0);
    assert.equal(r.skipped, 0);
  });
});

/* ---------------- 2. 界面与源码结构 ---------------- */

test('按钮位于侧栏筛选区，紧跟「Trade ID ▾」之后（三项筛选控件之后）', () => {
  const i = HTML.indexOf('id="tradeIdFilterBtn"');
  const j = HTML.indexOf('id="itemCopyBtn"');
  assert.notEqual(i, -1, '未找到 Trade ID 筛选按钮');
  assert.notEqual(j, -1, '未找到复制按钮 #itemCopyBtn');
  assert.ok(j > i, '复制按钮应排在 Trade ID 筛选之后');
  // 必须落在 .sidebar-filters 区块内（而不是标题栏 / 底部）。
  const block = HTML.slice(HTML.indexOf('<div class="sidebar-filters">'), HTML.indexOf('<div class="sidebar-chips"'));
  assert.ok(block.includes('id="itemCopyBtn"'), '复制按钮应位于侧栏筛选区');
  assert.match(block.slice(0, block.indexOf('id="itemCopyBtn"')), /id="tradeIdFilterBtn"/, '排在 Trade ID 之后');
  // 与其它筛选按钮同一视觉族（.side-multi），并声明是弹出菜单。
  assert.match(HTML, /<button class="side-multi side-copy" id="itemCopyBtn"[^>]*aria-haspopup="menu"/);
});

test('复制范围取「全部筛选结果」：state._sidebarAll（与滚动 / 分页 / 懒加载无关）', () => {
  const body = bySig('function copyScopeItems()', 260);
  assert.match(body, /Array\.isArray\(state\._sidebarAll\)/, '优先用 renderSidebar() 写入的完整结果集');
  assert.match(body, /filteredItems\(\)/, '回退路径：结果集尚未写入时现算');
  // 不得改成「当前页 / 可见行」的口径（会漏掉未滚动到的 item）。
  assert.equal(/sidebarPage/.test(body), false, '复制范围不应受侧栏分页影响');
});

test('菜单两项：itemId / platformOriTradeId，点击后复制并关闭浮层', () => {
  const body = bySig('function openItemCopyMenu(', 1200);
  assert.match(body, /data-copy-field="' \+ esc\(field\)/, '菜单项带 data-copy-field');
  assert.match(body, /opt\('tradeId', t\('sidebarCopyItemId'\)\)/, '第一项 = itemId（tradeId）');
  assert.match(body, /opt\('platformOriTradeId', t\('sidebarCopyPlatformId'\)\)/, '第二项 = platformOriTradeId');
  assert.match(body, /openPopover\(btn, html, t\('sidebarCopyTitle'\)/, '复用统一浮层组件');
  assert.match(body, /copyItemFieldValues\(o\.getAttribute\('data-copy-field'\)\)/, '菜单项点击走复制');
  assert.match(body, /closePopover\(\)/, '复制后关闭浮层');
  // 再次点击按钮切换关闭（与其它 side-multi 浮层一致）。
  assert.match(body, /if \(btn\.classList\.contains\('active'\)\) \{ closePopover\(\); return; \}/);
});

test('复制格式：每行一个值 + 剪贴板写入 + 计数提示（去重 / 空值跳过）', () => {
  const body = bySig('function copyItemFieldValues(', 900);
  assert.match(body, /copyScopeItems\(\)/, '取当前结果集');
  assert.match(body, /itemFieldValues\(/, '纯函数负责取值 / 去重 / 跳过');
  assert.match(body, /copyText\(res\.values\.join\('\\n'\)\)/, '换行分隔（Excel / 文本编辑器可直接粘贴）');
  assert.match(body, /showToast\(t\('sidebarCopyDone'\)\.replace\('\{N\}', res\.values\.length\)/, '提示已复制条数');
  assert.match(body, /sidebarCopyDedup/, '提示里去重条数');
  assert.match(body, /sidebarCopySkipped/, '提示里空值跳过条数');
  assert.match(body, /if \(!res\.values\.length\) \{ showToast\(t\('sidebarCopyEmpty'\)\); return; \}/, '无可复制值时不写剪贴板');
});

test('结果集为空时按钮置灰；跟随语言与结果集条数更新', () => {
  const body = bySig('function renderSidebar()', 2200);
  assert.match(body, /copyBtn\.disabled = all\.length === 0/, '空结果集置灰');
  assert.match(body, /copyBtn\.title = t\('sidebarCopyTitle'\) \+ ' · ' \+ all\.length/, '提示带当前条数');
  const statics = bySig('const copyBtnEl = document.getElementById(\'itemCopyBtn\')', 200);
  assert.match(statics, /textContent = t\('sidebarCopy'\) \+ ' ▾'/, '按钮文案随语言切换');
  // 点击入口
  assert.match(APP, /document\.getElementById\('itemCopyBtn'\)\.addEventListener\('click', function \(\) \{\s*openItemCopyMenu\(this\);/, '按钮点击打开菜单');
});

test('三语文案齐备（{N} / {M} 占位符与去重语义）', () => {
  Object.keys(I18N).forEach(function (lang) {
    const d = I18N[lang];
    ['sidebarCopy', 'sidebarCopyTitle', 'sidebarCopyItemId', 'sidebarCopyPlatformId',
      'sidebarCopyHint', 'sidebarCopyDone', 'sidebarCopyDedup', 'sidebarCopySkipped', 'sidebarCopyEmpty']
      .forEach(function (k) { assert.equal(typeof d[k], 'string', lang + ' 缺少 ' + k); });
    assert.match(d.sidebarCopyHint, /\{N\}/, lang + '.sidebarCopyHint 需含 {N}');
    assert.match(d.sidebarCopyDone, /\{N\}/, lang + '.sidebarCopyDone 需含 {N}');
    assert.match(d.sidebarCopyDedup, /\{M\}/, lang + '.sidebarCopyDedup 需含 {M}');
    assert.match(d.sidebarCopySkipped, /\{M\}/, lang + '.sidebarCopySkipped 需含 {M}');
    assert.match(d.sidebarCopyPlatformId, /platformOriTradeId/, lang + ' 应写明 platformOriTradeId 字段名');
  });
});
