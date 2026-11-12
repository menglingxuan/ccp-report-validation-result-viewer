// 消息表文本列（警告信息 / 未比较说明 / 未比较原因）折叠阈值的回归测试。
//
// 需求：在原有 40 字符阈值基础上「多显示 12 个字符」——
//   ① 整段显示的阈值 40 → 52（MSG_TEXT_FULL_CHARS）；
//   ② 折叠预览不再被 32 字 / 240px 写死：预览长度给到 160 字，可见宽度交给**单元格宽度**
//      （`#mTbody .val-expand { width:0; min-width:100% }` + text-overflow），右侧不再留一大段空白。
// app.js 是 DOM 闭包（依赖 t / esc），这里做源码级结构断言。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public');
const APP = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
const HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');

const bySig = (sig, len) => {
  const i = APP.indexOf(sig);
  assert.notEqual(i, -1, '未找到源码片段：' + sig);
  return APP.slice(i, i + (len || 900));
};

test('阈值常量：整段显示 52 字符（原 40 + 12），折叠预览给到 160 字（长度交给列宽裁）', () => {
  assert.match(bySig('const MSG_TEXT_FULL_CHARS', 200), /MSG_TEXT_FULL_CHARS = 52;/, '40 + 12');
  assert.match(bySig('const MSG_TEXT_FOLD_CHARS', 200), /MSG_TEXT_FOLD_CHARS = 160;/, '预览够长才填得满列宽');
});

test('hoverCellHTML：用常量判断是否折叠，预览也按新长度截断', () => {
  const body = bySig('function hoverCellHTML(v) {', 700);
  assert.match(body, /const long = s\.length > MSG_TEXT_FULL_CHARS \|\| \/\\r\?\\n\/\.test\(s\);/, '阈值走常量');
  assert.match(body, /esc\(preview\(s, MSG_TEXT_FOLD_CHARS\)\)/, '预览长度走常量');
  assert.equal(/s\.length > 40/.test(body), false, '不再写死 40');
  assert.match(body, /'<span class="text-full">' \+ esc\(s\) \+ '<\/span>'/, '未超阈值仍整段显示');
});

test('preview()：新增可选长度参数，默认仍为 32（字段表等旧调用不变）', () => {
  const body = bySig('function preview(v, limit) {', 400);
  assert.match(body, /const max = \(typeof limit === 'number' && limit > 0\) \? limit : 32;/, '默认 32');
  assert.match(body, /s\.length > max \? s\.slice\(0, max\) \+ '…' : s/, '按长度截断');
  // 字段比较表的值单元格保持旧行为
  assert.match(bySig('function valueCellHTML(v) {', 400), /esc\(preview\(s\)\)/, '字段表仍用默认长度');
});

test('样式：折叠预览宽度跟单元格走（消息表），字段详情页固定 480px', () => {
  assert.match(HTML, /#mTbody \.val-expand \{ display: block; width: 0; min-width: 100%; max-width: none; \}/,
    '消息表：宽度 = 单元格宽度（width:0 避免参与列宽计算）');
  assert.match(HTML, /\.kv \.v \.val-expand \{ max-width: 480px; \}/, '字段详情页：上限 480px（只影响弹窗）');
  assert.match(HTML, /\.val-expand \{[^}]*max-width: 240px;[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/, '全局仍是 240px（字段表不变）');
});
