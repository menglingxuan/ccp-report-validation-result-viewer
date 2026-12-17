// 弹窗关闭规则：
//   - 统计结果面板（健康总览，单一 / 多批次共用）：只允许右上角 ✕ 或 ESC 关闭，点遮罩外的背景不关；
//   - 导出面板（导出向导 / 多批次导出）：只允许 ✕ / 取消按钮 / ESC 关闭，点遮罩外的背景不关；
//   - 统计进行中 / 导出进行中，这两条路都不生效（关了就看不到结果与失败原因）；
//   - ESC 关**最上面那层**弹窗（叠了统计选项 / 导出时不能误关下面那层），并走各自的收尾（清多批次作用域等）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(SRC_DIR, 'public/app.js'), 'utf8');

function bodyOf(sig) {
  const start = APP.indexOf(sig);
  assert.notEqual(start, -1, '未找到：' + sig);
  let i = APP.indexOf('{', start);
  let depth = 0;
  for (; i < APP.length; i++) {
    if (APP[i] === '{') depth++;
    else if (APP[i] === '}') { depth--; if (depth === 0) return APP.slice(start, i + 1); }
  }
  throw new Error('花括号未闭合：' + sig);
}

test('统计结果面板：只允许 ✕ / ESC 关闭，点遮罩背景不关', () => {
  const open = bodyOf('async function openHealthOverview()');
  assert.match(open, /if \(e\.target\.closest\('\.modal-close'\)\) \{\s*if \(backdrop\.hasAttribute\('data-ho-busy'\)\) return;\s*closeHo\(\); return;\s*\}/,
    '✕ 走 closeHo（且统计进行中点了也不关）');
  const click = open.slice(open.indexOf("backdrop.addEventListener('click', function (e) {"), open.indexOf("backdrop.addEventListener('change'"));
  assert.equal(/e\.target === backdrop/.test(click), false, '点遮罩背景不再关窗');
  // 关窗收尾集中在 closeHo：关浮层 + 退出多批次作用域
  const closeHo = bodyOf('const closeHo = function ()');
  assert.match(closeHo, /if \(backdrop\.hasAttribute\('data-ho-busy'\)\) return;/, '统计进行中两道关窗入口都不生效');
  assert.match(closeHo, /closePopover\(\);/, '关窗顺手关掉挂在 body 上的多选浮层');
  assert.match(closeHo, /multiExitHealthScope\(\);/, '关窗退出多批次作用域');
  assert.match(closeHo, /backdrop\.remove\(\);/, '移除弹窗');
  // ESC 与 ✕ 共用同一条收尾（挂在 backdrop.__escClose 上，由全局 keydown 调）
  assert.match(open, /backdrop\.__escClose = closeHo;/, 'ESC 走同一套收尾');
});

test('导出面板：只允许 ✕ / 取消 / ESC 关闭，点遮罩背景不关', () => {
  const open = bodyOf('function openExportWizard()');
  const closeExp = bodyOf('const closeExp = function ()');
  assert.match(closeExp, /if \(st\.busy\) return;/, '导出进行中不关窗');
  assert.match(closeExp, /backdrop\.remove\(\);/, '移除弹窗');
  assert.match(closeExp, /EXPORT_SCOPE = null;/, '清掉多批次导出作用域');
  assert.match(open, /backdrop\.__escClose = closeExp;/, 'ESC 走同一套收尾');
  assert.match(open, /if \(e\.target\.closest\('\.modal-close'\)\) \{ closeExp\(\); return; \}/, '✕ 关闭');
  assert.match(open, /if \(tgt\.hasAttribute\('data-exp-cancel'\)\) \{ closeExp\(\); return; \}/, '取消按钮关闭');
  assert.equal(/e\.target === backdrop/.test(open), false, '点遮罩背景不再关窗');
});

test('统计选项窗口：ESC 也能关（仅这一层）', () => {
  assert.match(APP, /const close = function \(\) \{ backdrop\.remove\(\); MULTI_OPTS_FORM = false; \};\s*\n\s*(\/\/[^\n]*\n\s*)*backdrop\.__escClose = close;/,
    '统计选项挂上 __escClose（关它自己并复位 MULTI_OPTS_FORM）');
});

test('ESC 关最上面那层弹窗，且 busy 拦截仍排在前面', () => {
  const esc = bodyOf("document.addEventListener('keydown', function (e)");
  assert.match(esc, /const escModals = document\.querySelectorAll\('\.modal-backdrop'\);\s*\n\s*if \(escModals\.length\) \{\s*\n\s*const escTop = escModals\[escModals\.length - 1\];\s*\n\s*if \(typeof escTop\.__escClose === 'function'\) \{ escTop\.__escClose\(\); return; \}/,
    'ESC 优先交给最上层弹窗自己的收尾');
  assert.match(esc, /if \(document\.querySelector\('\.modal-backdrop'\)\) \{ closeModal\(\); return; \}/, '没挂 __escClose 的弹窗仍走通用 closeModal');
  // 顺序：导出 busy → 统计 busy → 任务向导 → __escClose → closeModal
  const iExpBusy = APP.indexOf('.exp-backdrop[data-exp-busy="1"]');
  const iHoBusy = APP.indexOf('.modal-backdrop[data-ho-busy="1"]');
  const iTop = APP.indexOf('const escTop = escModals[escModals.length - 1];');
  const iClose = APP.indexOf("if (document.querySelector('.modal-backdrop')) { closeModal(); return; }");
  assert.ok(iExpBusy > 0 && iHoBusy > iExpBusy && iTop > iHoBusy && iClose > iTop, '顺序：busy 拦截 → 顶层收尾 → closeModal');
});
