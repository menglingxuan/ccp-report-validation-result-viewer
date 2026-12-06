// 工具栏搜索的作用域 & 相关文案/列名（回归测试）。
//
// 需求（三处联动）：
//   ① 全局搜索框提示以「note」结尾，且去掉省略号（en: …/ note；zh: …/ 说明）；
//   ② 工具栏搜索框提示以「note」结尾、去掉省略号，并且**只作用于「字段比较」页签**
//      （警告 / 错误 / 未比较 / 未比较 Item / 完整日志都不再被它过滤）；
//   ③ 为避免歧义，未比较页签的「说明」列改名为「信息 / Message」（复用 colText，
//      而不是与字段比较表的「说明(remarks)」共用 colNote）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public');
const APP = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
const HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
const I18N = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'i18n.json'), 'utf8'));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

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

test('提示文案：两个搜索框都以 note/说明/說明 结尾，且无省略号', () => {
  LANGS.forEach((lang) => {
    ['toolbarSearch', 'globalSearchPlaceholder'].forEach((k) => {
      const s = I18N[lang][k];
      assert.match(s, /note$|说明$|說明$/, lang + '.' + k + ' 应以 note 结尾，实际：' + s);
      assert.doesNotMatch(s, /…$|\.\.\.$/, lang + '.' + k + ' 不应带省略号');
      assert.doesNotMatch(s, /message|消息|訊息/, lang + '.' + k + ' 不应再写 message（未比较列已改名信息）');
      assert.doesNotMatch(s, /reason|原因/, lang + '.' + k + ' 不应再写 reason');
    });
  });
  // 静态兜底占位符同步（JS 加载后仍由 i18n 覆盖）
  assert.match(HTML, /id="search" placeholder="搜索 字段 \/ 用户标签 \/ XPath \/ CSV \/ 期望值 \/ 实际值 \/ Ctx \/ 说明"/);
});

test('工具栏搜索只过滤「字段比较」页签：消息类列表不再读 state.search', () => {
  const msg = bodyOf('function getMsgRows(');
  assert.equal(/state\.search/.test(msg), false, '警告 / 错误 / 未比较 / 未比较 Item 不应再按工具栏搜索过滤');
  assert.match(msg, /MSG_COLUMNS\[tab\]\.forEach/, '各自的列头筛选（msgFilter）仍保留');
  // 字段比较页仍按搜索过滤
  const fields = bodyOf('function filteredFields(');
  assert.match(fields, /parseSearchQuery\(state\.search\)/, '字段比较页仍使用工具栏搜索');
});

test('搜索 chip / 锁定可见数：搜索只属于字段比较页，其它页签不显示也不计数', () => {
  const filters = bodyOf('function activeFilters()');
  assert.match(filters, /if \(state\.search\.trim\(\) && state\.tab === 'fields'\) list\.push/,
    '其它页签不显示搜索 chip（避免「有标签但数据没变」）');
  const cnt = bodyOf('function lockedVisibleCount()');
  assert.doesNotMatch(cnt, /state\.search/, '非字段页签的可见锁定标签数不再包含搜索词');
});

test('未比较页签的 note 列改名为「信息 / Message」（复用 colText，不动 colNote）', () => {
  const start = APP.indexOf('uncompared: [');
  assert.notEqual(start, -1, '未找到 uncompared 列定义');
  const uncompared = APP.slice(start, APP.indexOf('],', start));
  assert.match(uncompared, /key: 'note',\s+label: 'colText'/, 'note 列应使用 colText');
  assert.doesNotMatch(uncompared, /label: 'colNote'/, '未比较页不再使用 colNote（那是字段比较表的「说明」）');
  // 字段比较表的 remarks 仍叫「说明 / Note」
  assert.match(APP, /\{ key: 'remarks', label: 'colNote'/, '字段比较表的说明列保持不变');
  assert.equal(I18N['zh-CN'].colText, '信息');
  assert.equal(I18N['zh-HK'].colText, '信息');
  assert.equal(I18N.en.colText, 'Message');
  assert.equal(I18N['zh-CN'].colNote, '说明');
  assert.equal(I18N.en.colNote, 'Note');
});

test('非「字段比较」页签：搜索框只读（禁止输入）+ hover 用 title、点击才 toast', () => {
  // 只读开关：readOnly（不用 disabled —— 否则部分浏览器不派发鼠标事件，提示会失效）
  const sync = bodyOf('function syncSearchBoxLock()');
  assert.match(sync, /const off = searchIsLocked\(\);/, '判定依据统一走 searchIsLocked()');
  assert.match(sync, /el\.readOnly = off;/, '非字段页签置为只读');
  assert.match(sync, /el\.classList\.toggle\('is-locked', off\);/, '同步 is-locked 样式类');
  assert.equal(/disabled/.test(sync), false, '不使用 disabled');
  assert.match(bodyOf('function searchIsLocked()'), /state\.tab !== 'fields'/, '只在字段比较页可输入');
  // 渲染路径接线：页签切换 → renderContent → 同步只读状态
  assert.match(bodyOf('function renderContent()'), /syncSearchBoxLock\(\);/, 'renderContent 应同步只读状态');
  // 输入事件兜底（即便有程序化 input 也不生效）
  assert.match(bodyOf("document.getElementById('search').addEventListener('input'", 400),
    /if \(searchIsLocked\(\)\) return;/, 'input 处理器应兜底拒绝只读态输入');

  // hover 用原生 title（锁定期间替换、解锁后恢复）；toast 只在点击（和 / 快捷键）时出现
  assert.match(sync, /el\.title = t\('searchLockedHint'\);/, '锁定时把 title 换成提示文案（常规 hover 提示）');
  assert.match(sync, /el\.title = SEARCH_TITLE_UNLOCKED;/, '解锁时恢复原 title');
  const searchWiringStart = APP.indexOf("document.getElementById('search').addEventListener('input'");
  assert.notEqual(searchWiringStart, -1, '未找到搜索框事件接线');
  const searchWiring = APP.slice(searchWiringStart, searchWiringStart + 600);
  assert.equal(/mouseenter|mouseleave/.test(searchWiring), false, '搜索框不再用 hover 事件弹 toast');
  assert.equal(/SEARCH_LOCK_TIP_SHOWN/.test(APP), false, '不再保留 hover 去重标记');
  const wireStart = APP.indexOf("document.getElementById('search').addEventListener('click', notifySearchLocked);");
  assert.notEqual(wireStart, -1, '点击应触发 toast');
  const notify = bodyOf('function notifySearchLocked()');
  assert.match(notify, /if \(!searchIsLocked\(\)\) return;/, '只在只读态提示');
  assert.match(notify, /showToast\(t\('searchLockedHint'\)\)/, '使用 toast 展示文案');

  // 「/」快捷键在只读态也给出提示
  assert.match(APP, /if \(e\.key === '\/'\) \{ e\.preventDefault\(\); const s = document\.getElementById\('search'\); if \(s\) s\.focus\(\); notifySearchLocked\(\); return; \}/,
    '/ 快捷键也应提示');

  // 样式：禁用手型 + 弱化底色/文字
  const css = HTML.slice(HTML.indexOf('.toolbar input[type="search"].is-locked'), HTML.indexOf('.toolbar select {'));
  assert.match(css, /cursor: not-allowed;/, '禁用手型');
  assert.match(css, /background: var\(--surface-2\);/, '弱化底色');
  assert.match(css, /color: var\(--muted\);/, '弱化文字');

  ['zh-CN', 'zh-HK', 'en'].forEach(function (lang) {
    assert.equal(typeof I18N[lang].searchLockedHint, 'string', lang + '.searchLockedHint 缺失');
    assert.ok(I18N[lang].searchLockedHint.length > 0, lang + '.searchLockedHint 不应为空');
  });
  // 文案要引导到「表头级别搜索/筛选」
  assert.match(I18N['zh-CN'].searchLockedHint, /表头级别搜索或筛选/, '中文文案应提示可用表头级搜索/筛选');
  assert.match(I18N['zh-HK'].searchLockedHint, /表頭級別搜尋或篩選/, '繁中文案应提示可用表头级搜索/筛选');
  assert.match(I18N.en.searchLockedHint, /header search \/ filter/, '英文文案应提示可用表头级搜索/筛选');
});
