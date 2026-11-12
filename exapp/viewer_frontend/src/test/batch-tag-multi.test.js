// 批次列表「按标签筛选」多选回归测试。
//  1) 纯函数：batchTagMatch（任一 / 全部 / 空选）/ batchTagFacets（计数与排序）；
//  2) 源码级结构断言（单选 select 已移除、多选面板、chips、清空、prune）—— 逻辑在 app.js 的 DOM 闭包里。
//
// 需求（用户确认）：标签筛选从单选下拉改为**多选**，匹配方式**可切换**「任一 / 全部」，
// 候选较多时用**专门的标签面板**（统一一份自适应面板：达到阈值才出现搜索框），
// 每个候选显示命中批次数。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { batchTagMatch, batchTagFacets, BATCH_TAG_MODES } from '../public/core.js';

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

/* ---------------- 1. 纯函数：匹配 ---------------- */

test('batchTagMatch：未选标签 -> 恒命中（不过滤）', () => {
  assert.equal(batchTagMatch(['a'], [], 'any'), true);
  assert.equal(batchTagMatch(['a'], [], 'all'), true);
  assert.equal(batchTagMatch(['a'], null, 'any'), true);
  assert.equal(batchTagMatch(['a'], ['', null, 3], 'any'), true, '非法项被忽略 -> 等价于未选');
  assert.equal(batchTagMatch(undefined, [], 'any'), true);
});

test('batchTagMatch：任一（any）= 交集非空', () => {
  assert.equal(batchTagMatch(['a', 'b'], ['a'], 'any'), true);
  assert.equal(batchTagMatch(['a', 'b'], ['b', 'c'], 'any'), true, '命中任意一个即可');
  assert.equal(batchTagMatch(['a'], ['b', 'c'], 'any'), false);
  assert.equal(batchTagMatch([], ['a'], 'any'), false);
  assert.equal(batchTagMatch(undefined, ['a'], 'any'), false, '无 tags 字段不得命中');
  // 缺省 mode 等价于 any
  assert.equal(batchTagMatch(['a'], ['a']), true);
});

test('batchTagMatch：全部（all）= 必须同时拥有每个已选标签', () => {
  assert.equal(batchTagMatch(['a', 'b', 'c'], ['a', 'b'], 'all'), true);
  assert.equal(batchTagMatch(['a'], ['a', 'b'], 'all'), false, '缺少其中一个即不命中');
  assert.equal(batchTagMatch(['a', 'b'], ['a'], 'all'), true);
  assert.equal(batchTagMatch([], ['a'], 'all'), false);
});

test('batchTagMatch：标签精确比较（大小写 / 空白敏感），未知 mode 退化为 any', () => {
  assert.equal(batchTagMatch(['Regression'], ['regression'], 'any'), false, '大小写不同 = 不同标签');
  assert.equal(batchTagMatch([' 回归 '], ['回归'], 'any'), false, '不做 trim（索引里就是原值）');
  assert.equal(batchTagMatch(['a'], ['a'], 'weird'), true, '未知 mode 按 any 处理');
  assert.deepEqual(BATCH_TAG_MODES, ['any', 'all']);
});

/* ---------------- 2. 纯函数：候选与计数 ---------------- */

test('batchTagFacets：按批次计数并去重（同一批次重复的标签只计一次）', () => {
  const batches = [
    { tags: ['回归', 'v2'] },
    { tags: ['回归'] },
    { tags: ['回归', '回归'] },  // 手工编辑的索引可能出现重复
    { tags: [] },
    { tags: null },
    {},
  ];
  const facets = batchTagFacets(batches);
  assert.deepEqual(facets, [
    { tag: 'v2', count: 1 },
    { tag: '回归', count: 3 },
  ].sort((a, b) => a.tag.localeCompare(b.tag)));
});

test('batchTagFacets：忽略空串 / 非字符串标签，非数组输入安全返回', () => {
  const facets = batchTagFacets([{ tags: ['a', '', '  ', null, 3, { x: 1 }] }, { tags: ['a'] }]);
  assert.deepEqual(facets, [{ tag: 'a', count: 2 }]);
  assert.deepEqual(batchTagFacets(undefined), []);
  assert.deepEqual(batchTagFacets(null), []);
  assert.deepEqual(batchTagFacets('x'), []);
});

test('batchTagFacets：标签名撞上 Object 原型键也不会丢（内部用 Map）', () => {
  const facets = batchTagFacets([{ tags: ['constructor'] }, { tags: ['constructor'] }]);
  assert.deepEqual(facets, [{ tag: 'constructor', count: 2 }]);
});

/* ---------------- 3. 界面与源码结构 ---------------- */

test('状态：单选 tag 已换成 tags 数组 + tagMode（默认 any）', () => {
  const body = bySig('let BATCH_STATE = {', 1200);
  assert.match(body, /tags: \[\],/, 'BATCH_STATE.tags 应为数组');
  assert.match(body, /tagMode: 'any',/, 'BATCH_STATE.tagMode 默认 any');
  assert.equal(/\btag: ''/.test(body), false, '旧的单选字段 BATCH_STATE.tag 应已删除');
});

test('过滤：visibleBatches 用 batchTagMatch，并支持 skipTags（给面板算计数）', () => {
  const body = bySig('function visibleBatches(opts)', 1400);
  assert.match(body, /const skipTags = !!\(opts && opts\.skipTags\)/, '支持忽略标签本身');
  assert.match(body, /if \(!skipTags && !batchTagMatch\(b\.tags, BATCH_STATE\.tags, BATCH_STATE\.tagMode\)\) return false;/, '标签判定走共享纯函数');
  assert.equal(/BATCH_STATE\.tag\b/.test(APP), false, '不得再残留单选的 BATCH_STATE.tag');
});

test('控件：标签下拉已移除，改为多选面板按钮（在原 filter 行）', () => {
  assert.equal(APP.indexOf('<select id="batchTag"'), -1, '不应再渲染单选下拉');
  const panel = bySig('function renderBatchPanel()', 6000);
  assert.match(panel, /'<div class="bp-row">' \+ batchTagButtonHTML\(\) \+ '<\/div>'/, '标签行改为按钮');
  const btn = bySig('function batchTagButtonHTML()', 500);
  assert.match(btn, /id="batchTagBtn"/, '按钮 id');
  assert.match(btn, /aria-haspopup="menu"/, '声明弹出面板');
  assert.match(bySig('function batchTagButtonLabel()', 300), /\(n \? ' · ' \+ n : ''\)/, '按钮上显示已选数量');
  assert.match(bySig('function updateBatchTagButton()', 400), /classList\.toggle\('has-filter'/, '有选中时高亮（与其它筛选按钮一致）');
});

test('面板：模式切换 + 计数 + 阈值才出现搜索框 + 全选/清空/已选', () => {
  const body = bySig('function openBatchTagPanel(btn)', 6000);
  assert.match(body, /data-tag-mode="' \+ mode \+ '"/, '任一 / 全部 切换按钮');
  assert.match(body, /data-tag="' \+ esc\(c\.tag\) \+ '"/, '每行一个复选');
  assert.match(body, /bp-tag-count">' \+ c\.count/, '每行显示命中批次数');
  assert.match(body, /if \(cands\.length >= TAG_PANEL_SEARCH_MIN\) searchWrap\.hidden = false;/, '候选多时才显示搜索框');
  assert.match(bySig('const TAG_PANEL_SEARCH_MIN', 120), /TAG_PANEL_SEARCH_MIN = 11/, '阈值：11 个及以上出现搜索框');
  assert.match(body, /data-tag-act="all"/, '全选');
  assert.match(body, /data-tag-act="none"/, '清空');
  assert.match(body, /t\('batchTagSelected'\)\.replace\('\{N\}', BATCH_STATE\.tags\.length\)/, '已选 N');
  assert.match(body, /e\.key === 'Escape'/, 'Esc 关闭面板');
});

test('布局：“或 / 与”挂在标题行右侧，操作行只留全选 / 清空 / 已选 N', () => {
  const body = bySig('function openBatchTagPanel(btn)', 6000);
  // 标题行：openPopover 后取 .popover-title 并把模式组插到末尾（靠右）。
  assert.match(body, /const titleEl = pop\.querySelector\('\.popover-title'\);/, '取标题行');
  assert.match(body, /titleEl\.classList\.add\('bp-tag-title'\)/, '标题行加布局类');
  assert.match(body, /titleEl\.insertAdjacentHTML\('beforeend',/, '模式组插到标题行末尾');
  const titleAt = body.indexOf('titleEl.insertAdjacentHTML');
  const modeAt = body.indexOf("'<span class=\"bp-tag-mode\" title=");
  assert.ok(modeAt > titleAt && modeAt > 0, '模式组确实在标题行注入块内');
  // 操作行里不再有模式按钮（只剩全选 / 清空 / 已选 N）。
  const actAt = body.indexOf("'<div class=\"bp-tag-act\">'");
  const actEnd = body.indexOf('</div>', body.indexOf('id="bpTagSel"'));
  const actHTML = body.slice(actAt, actEnd);
  assert.ok(actAt !== -1, '操作行存在');
  assert.equal(/data-tag-mode/.test(actHTML), false, '操作行不再包含模式按钮');
  assert.match(actHTML, /data-tag-act="all"/, '操作行仍有全选');
  assert.match(actHTML, /data-tag-act="none"/, '操作行仍有清空');
  assert.match(actHTML, /id="bpTagSel"/, '操作行仍有已选 N');
});

test('勾选只重绘浮层内部 + 列表：不重建 .bp-controls（否则锚点/高亮丢失）', () => {
  const body = bySig('function openBatchTagPanel(btn)', 6000);
  const apply = body.slice(body.indexOf('const applyChange'), body.indexOf("pop.addEventListener('change'"));
  assert.match(apply, /BATCH_STATE\.page = 1;/, '改筛选回到第 1 页');
  assert.match(apply, /renderBatchList\(\);/, '重绘列表（内部会同步 chips）');
  assert.match(apply, /updateBatchTagButton\(\);/, '同步按钮文案 / 高亮');
  assert.equal(/renderBatchPanel\(\)/.test(apply), false, '不得重建整个批次面板（会替换按钮）');
  // 选空后模式回到 any（否则「全部」模式挂着一个空集合）
  assert.match(apply, /if \(!BATCH_STATE\.tags\.length\) BATCH_STATE\.tagMode = 'any';/);
});

test('chips：每个标签一条 + 「全部」模式额外一条，清除全部同时复位模式', () => {
  const chips = bySig('function batchActiveFilters()', 1600);
  assert.match(chips, /BATCH_STATE\.tags\.forEach\(function \(tg\)/, '每个已选标签一条 chip');
  assert.match(chips, /label: t\('batchTagLabel'\) \+ ': ' \+ tg/, 'chip 文案带标签名');
  assert.match(chips, /if \(!BATCH_STATE\.tags\.length\) BATCH_STATE\.tagMode = 'any';/, '删掉最后一个标签时复位模式');
  assert.match(chips, /BATCH_STATE\.tagMode === 'all' && BATCH_STATE\.tags\.length/, '「全部」模式有独立 chip');
  assert.match(chips, /clear: function \(\) \{ BATCH_STATE\.tagMode = 'any'; \}/, '点掉模式 chip 回到任一');

  const clearAll = bySig('function clearAllBatchFilters()', 600);
  assert.match(clearAll, /BATCH_STATE\.tags = \[\];/, '清除全部筛选时清空标签');
  assert.match(clearAll, /BATCH_STATE\.tagMode = 'any';/, '并复位模式');
});

test('计数口径：候选 = 「其它筛选（不含标签）」之后的批次，勾选不会让数字跳动', () => {
  const cands = bySig('function batchTagCandidates()', 200);
  assert.match(cands, /batchTagFacets\(visibleBatches\(\{ skipTags: true \}\)\)/, '计数忽略标签本身');
});

test('失效标签自动剔除：批次被编辑/重扫/删除后不留「0 条却看不出原因」的筛选', () => {
  const prune = bySig('function pruneBatchTags()', 700);
  assert.match(prune, /batchTagFacets\(scopeBatches\(\)\)/, '按当前范围内的存活标签判断');
  assert.match(prune, /if \(!BATCH_STATE\.tags\.length\) BATCH_STATE\.tagMode = 'any';/, '剔除干净后复位模式');
  const panel = bySig('function renderBatchPanel()', 400);
  assert.match(panel, /pruneBatchTags\(\);/, '每次重建面板前先剔除');
});

test('入口：批次面板点击代理里接上 #batchTagBtn', () => {
  assert.match(APP, /const tagFilterBtn = e\.target\.closest\('#batchTagBtn'\);\s*\n\s*if \(tagFilterBtn\) \{ openBatchTagPanel\(tagFilterBtn\); return; \}/,
    '按钮点击打开标签面板');
});

test('样式与控件：按钮占满筛选行，列表限高内滚', () => {
  assert.match(HTML, /\.bp-row \.bp-tag-btn \{ flex: 1 1 auto; text-align: left; \}/);
  assert.match(HTML, /\.bp-tag-list \{ max-height: 240px; overflow: auto; \}/);
  assert.match(HTML, /\.bp-tag-mode-btn\.active \{ background: var\(--accent\); color: var\(--surface\); font-weight: 600; \}/,
    '模式按钮选中态：实心 accent 填充（用 --surface 做前景，各主题下都能读）');
  assert.match(HTML, /\.popover-title\.bp-tag-title \{ display: flex; align-items: center; gap: 6px; \}/,
    '标题行改为 flex（模式组靠右）');
  assert.match(HTML, /\.bp-tag-mode \{[^}]*margin-left: auto;[^}]*border-radius: 999px;/, '分段胶囊轨道靠右');
  assert.match(HTML, /\.bp-tag-mode-btn \{[^}]*font-size: 11px;[^}]*line-height: 15px;/, '模式按钮缩到与标题文字一致的小尺寸');
  assert.match(HTML, /\.bp-tag-act \{ display: flex; align-items: center; gap: 6px; margin-top: 6px; \}/, '操作行只有全选 / 清空 / 已选 N');
});

/* ---------------- 4. i18n ---------------- */

test('三语文案齐备；旧的「全部标签」单选键已删除', () => {
  const need = ['batchTagFilter', 'batchTagModeAny', 'batchTagModeAll', 'batchTagModeTip',
    'batchTagModeAllChip', 'batchTagSearch', 'batchTagSelectAll', 'batchTagClear', 'batchTagSelected'];
  LANGS.forEach(function (lang) {
    need.forEach(function (k) {
      assert.equal(typeof I18N[lang][k], 'string', lang + ' 缺少 ' + k);
      assert.ok(I18N[lang][k].length > 0, lang + '.' + k + ' 不应为空');
    });
    assert.match(I18N[lang].batchTagSelected, /\{N\}/, lang + '.batchTagSelected 需含 {N}');
    assert.equal('batchTagAll' in I18N[lang], false, lang + ' 仍残留单选时代的 batchTagAll');
  });
});
