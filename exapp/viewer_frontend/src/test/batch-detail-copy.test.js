// 批次详情「命令行参数 / 批次描述」的复制按钮回归测试。
//   这两段内容同时出现在**批次详情弹窗**（openBatchInfo）与**悬停小卡片**（buildBatchQuickDetail）里，
//   复制按钮沿用批次目录 ⧉ 的同一套 `data-copy` 全局代理（写入剪贴板 + 图标临时变 ✓），
//   因此这里做源码级结构断言（app.js 是 DOM 闭包，Node 无法直接执行）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public');
const APP = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
const HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
const I18N = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'i18n.json'), 'utf8'));
const LANGS = Object.keys(I18N);

const bySig = (sig, len) => {
  const i = APP.indexOf(sig);
  assert.notEqual(i, -1, '未找到源码片段：' + sig);
  return APP.slice(i, i + (len || 900));
};

/* ---------------- 1. 复制按钮 ---------------- */

test('批次复制按钮：data-copy + title / aria-label，沿用 ⧉ 图标', () => {
  const body = bySig('function batchCopyBtnHTML(text, label) {', 400);
  assert.match(body, /class="bi-copy"/, '与批次目录共用 .bi-copy 样式');
  assert.match(body, /data-copy="' \+ esc\(text\) \+ '"/, 'data-copy 由全局代理接管');
  assert.match(body, /title="' \+ esc\(label\) \+ '"/, 'title 提示');
  assert.match(body, /aria-label="' \+ esc\(label\) \+ '"/, 'aria-label 供读屏');
  assert.match(body, /⧉/, '保持 ⧉ 图标与既有复制按钮一致');
});

test('命令行参数：标题行右侧复制按钮，复制的是 join(" ") 的完整命令', () => {
  const body = bySig('function batchDetailCmdHTML(b) {', 700);
  assert.match(body, /const text = cl\.join\(' '\);/, '与正文一致的拼接方式');
  assert.match(body, /esc\(t\('batchCommandLine'\)\) \+ '<\/span>' \+ batchCopyBtnHTML\(text, t\('batchCmdCopy'\)\)/,
    '复制按钮挂在标题行（label 用 span 包住）');
  assert.match(body, /'<div class="bi-cmd">' \+ esc\(text\) \+ '<\/div>'/, '正文仍展示完整命令，与复制内容保持一致');
  assert.match(body, /if \(Array\.isArray\(cl\) && cl\.length\)/, '无命令时不渲染');
});

test('批次描述：标题行右侧复制按钮，复制原始描述（不 trim，保留换行）', () => {
  const body = bySig('function batchDetailDescHTML(b) {', 700);
  assert.match(body, /batchCopyBtnHTML\(d, t\('batchDescCopy'\)\)/, '复制按钮挂在标题行');
  assert.match(body, /'<div class="bi-cmd">' \+ esc\(d\) \+ '<\/div>'/, '复制内容 = 展示内容（未裁剪的 d）');
  assert.match(body, /typeof d === 'string' && d\.trim\(\)/, '空描述不渲染');
});

test('两个入口都复用了这两个片段（弹窗 + 悬停小卡片）', () => {
  const modal = bySig('function openBatchInfo(b) {', 900);
  assert.match(modal, /batchDetailCmdHTML\(b\) \+ batchDetailDescHTML\(b\)/, '批次详情弹窗');
  const qd = bySig('function buildBatchQuickDetail(b) {', 900);
  assert.match(qd, /batchDetailCmdHTML\(b\) \+\s*\n?\s*batchDetailDescHTML\(b\)/, '悬停小卡片');
});

test('点击走全局 data-copy 代理：复制 + 图标变 ✓ 后复原', () => {
  const handler = APP.slice(APP.indexOf("const cp = e.target.closest('[data-copy]')"), APP.indexOf("const cp = e.target.closest('[data-copy]')") + 500);
  assert.match(handler, /copyText\(cp\.getAttribute\('data-copy'\)\)/, '写入剪贴板');
  assert.match(handler, /cp\.textContent = '✓'/, '点击反馈');
  assert.match(handler, /cp\.classList\.add\('copied'\)/, 'copied 高亮');
  assert.match(handler, /setTimeout\(function \(\) \{ cp\.textContent = old;/, '1.2s 后复原');
});

/* ---------------- 2. 样式 ---------------- */

test('样式：标题行 flex，复制图标靠行末且不加粗', () => {
  assert.match(HTML, /\.bi-cmd-label \{ display: flex; align-items: center; gap: 6px;/, '标题行改为 flex');
  assert.match(HTML, /\.bi-cmd-label \.bi-copy \{ margin-left: auto; font-weight: 400; \}/, '图标右对齐且不吃标题的加粗');
});

test('样式：三个复制图标默认透明，鼠标移到该行 / 图标上才浮现', () => {
  assert.match(HTML, /\.bi-copy \{[\s\S]{0,220}opacity: 0; transition: opacity \.12s ease/, '默认 opacity: 0 + 过渡');
  assert.match(HTML, /\.bi-dir:hover \.bi-copy,[\s\S]{0,160}\.bi-cmd-label:hover \.bi-copy,[\s\S]{0,120}\.bi-copy:hover,[\s\S]{0,80}\.bi-copy:focus-visible \{ opacity: 1; \}/,
    '行悬浮 / 图标悬浮 / 键盘聚焦才浮现');
  assert.match(HTML, /\.bi-copy\.copied \{[^}]*opacity: 1;/, '复制中（✓）保持可见，否则反馈看不见');
  // 透明只是视觉层：按钮仍占位（flex: 0 0 auto + 不 display:none），悬浮判定区域才存在。
  assert.equal(/\.bi-copy[^{]*\{[^}]*display: none/.test(HTML), false, '不能用 display:none 隐藏（会丢失悬浮区域）');
});

/* ---------------- 3. i18n ---------------- */

test('三语提示文案齐备', () => {
  const need = ['batchCmdCopy', 'batchDescCopy'];
  LANGS.forEach(function (lang) {
    need.forEach(function (k) {
      assert.equal(typeof I18N[lang][k], 'string', lang + ' 缺少 ' + k);
      assert.ok(I18N[lang][k].length > 0, lang + '.' + k + ' 不应为空');
    });
  });
  assert.match(I18N['zh-CN'].batchCmdCopy, /命令行参数/);
  assert.match(I18N['zh-CN'].batchDescCopy, /批次描述/);
});
