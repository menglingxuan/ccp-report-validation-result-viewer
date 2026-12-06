// 「完整日志」页签不再被工具栏搜索过滤（回归测试）。
//
// 背景：`#search`（工具栏搜索，占位符 toolbarSearch）写入的 `state.search` 原本会被所有页签套用，
// 其中 `renderLogs()` 用「日志正文子串」过滤行 —— 与字段表 / 消息表的查询语法（field: / regex:）不一致，
// 且会让日志行数莫名变少，容易被误判为故障。
//
// 现行行为（刻意最小）：搜索框保持正常可用（不置灰、不改提示、不隐藏 chip），
// 只是**「完整日志」页签不再用搜索词过滤**：
//   ① renderLogs() 只按渠道 / 来源作用域取数（scopeLogs()），日志正文不参与搜索；
//   ② 从字段详情跳转日志时不再清空用户的搜索词（已无必要）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public');
const APP = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
const HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');

// 取出某个函数 / 方法的源码体（从签名开始向后扫描花括号配对，避免依赖固定长度截断）。
function bodyOf(sig) {
  const start = APP.indexOf(sig);
  assert.notEqual(start, -1, '未找到：' + sig);
  let i = APP.indexOf('{', start);
  assert.notEqual(i, -1, '未找到函数体：' + sig);
  let depth = 0;
  for (; i < APP.length; i++) {
    const ch = APP[i];
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return APP.slice(start, i + 1); }
  }
  throw new Error('花括号未闭合：' + sig);
}

test('renderLogs 不再套用工具栏搜索（只保留渠道 / 来源作用域）', () => {
  const body = bodyOf('function renderLogs()');
  assert.equal(/state\.search/.test(body), false, '完整日志不应再读取 state.search');
  assert.equal(/includes\(q\)/.test(body), false, '不应再按搜索词过滤日志行');
  assert.match(body, /const lines = scopeLogs\(\);/, '数据来源仅为 scopeLogs()（渠道 / 来源作用域）');
  // 说明「为什么排除」的注释必须留着，避免将来又被加回去。
  assert.match(body, /工具栏搜索\*\*不作用于\*\*「完整日志」页签/, '应保留排除原因的注释');
});

test('搜索框保持可用：不引入页签级禁用 / 占位符切换', () => {
  assert.equal(/syncSearchInputScope/.test(APP), false, '不应再引入页签级搜索框禁用逻辑');
  assert.equal(/getElementById\('search'\)\.disabled/.test(APP), false, '不应禁用 #search');
  assert.equal(/searchDisabledLogs/.test(APP), false, '不应为禁用态引入提示文案');
  assert.equal(/\.toolbar input\[type="search"\]:disabled/.test(HTML), false, '不应保留禁用态样式');
  // 原有的 i18n 占位符 / 无障碍标签接线保持不变。
  assert.match(APP, /document\.getElementById\('search'\)\.placeholder = t\('toolbarSearch'\);/, '占位符仍按语言设置');
  assert.match(APP, /document\.getElementById\('search'\)\.setAttribute\('aria-label', t\('toolbarSearch'\)\);/, 'aria-label 仍按语言设置');
});

test('搜索 chip：仅字段比较页签显示（搜索已��泛化到其它页签）', () => {
  const filters = bodyOf('function activeFilters()');
  assert.match(filters, /if \(state\.search\.trim\(\) && state\.tab === 'fields'\) list\.push\(\{ label: '搜索: '/,
    '搜索 chip 只在字段比较页签显示');
});

test('从字段详情跳转日志时不再清空搜索词', () => {
  const body = bodyOf('function jumpToFieldLog(');
  assert.equal(/state\.search = '';/.test(body), false, '日志已不受搜索词影响，不应清空用户输入');
  assert.match(body, /state\.tab = 'logs';/, '仍应切到完整日志页签');
  assert.match(body, /findLogAnchorEl\(target\.channel, target\.source, target\.fieldId\)/, '仍应定位锚点元素');
});
