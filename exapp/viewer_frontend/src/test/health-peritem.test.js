// 「各 item 失败情况」列表的交互/性能回归测试。
//
// 背景：item 数一多，这个列表点折叠、翻页、排序都会明显卡一下。原因不是 DOM 大（本来就只有 30 行/页），
// 而是**每次交互都重新跑了一遍整批统计**（renderHealthBody → Worker 重算），而且：
//   ① 页码按钮是把 1..pages 全量渲染（一万个 item → 300+ 个按钮）；
//   ② 每次重算都要通过 postMessage 把整份 items **结构化克隆**一遍；
//   ③ 行里只有「失败/总数」，看不出通过率。
// 现在：
//   - 折叠 / 翻页 / 排序改用缓存的统计结果重绘（repaintHealthFromCache），不再重算；
//   - 页码复用 pageItems() 做窗口化（‹ 1 … 5 6 7 … 20 ›）；
//   - 行内显示「失败/总数 + 通过率%」，标题带总数徽章、页脚显示当前区间；
//   - items 只在数据 / 忽略配置 / Worker 实例变化时下发，Worker 侧缓存复用。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageItems, DESC_EX_PAGER_MAX_ITEMS } from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(p, 'utf8');
const APP = read(path.join(PUBLIC_DIR, 'app.js'));
const WORKER = read(path.join(PUBLIC_DIR, 'worker.js'));
const HTML = read(path.join(PUBLIC_DIR, 'index.html'));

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

test('页码：窗口化渲染（不再 1..pages 全量出按钮），且与 pageItems 规则一致', () => {
  const pager = bodyOf('function healthPagerHTML(kind, pages, page)');
  assert.match(pager, /pageItems\(page, pages\)/, '页码应由 pageItems 生成（窗口化 + 省略号）');
  assert.equal(/for \(let i = 1; i <= pages; i\+\+\)/.test(pager), false, '不应再全量渲染页码按钮');
  assert.match(pager, /pg-gap/, '应渲染省略号占位');
  // 窗口化后按钮数有上限：即使 300 页也只到个位数。
  const items = pageItems(150, 300);
  assert.ok(items.length <= DESC_EX_PAGER_MAX_ITEMS, '页码项数应受限，实际：' + items.length);
  assert.ok(items.includes(null), '中间应有省略号');
  assert.equal(items[0], 1, '总是显示首页');
  assert.equal(items[items.length - 1], 300, '总是显示末页');
});

test('行内容：「A/B/C = 通过/失败/通过率%」且按语义上色，条长 = 通过率', () => {
  const body = bodyOf('function renderHealthPerItem(h)');
  // A = 通过数（总数 - 失败），B = 失败数，C = 通过率。
  assert.match(body, /const passedN = p\.total - p\.failed;/, 'A 应为通过数');
  assert.match(body, /<span class="hp-num pass">' \+ passedN/, 'A 用通过色');
  assert.match(body, /<span class="hp-num fail">' \+ p\.failed/, 'B 用失败色');
  assert.match(body, /const rateCls = p\.rate >= 100 \? 'pass' : 'fail';/, 'C：100% 绿、否则红');
  assert.match(body, /'<span class="hp-num ' \+ rateCls \+ '">' \+ healthRateText\(passedN, p\.failed, p\.total\)/, 'C 显示通过率并上色');
  assert.match(body, /width:' \+ p\.rate \+ '%"/, '进度条长度应为通过率');
  assert.match(body, /t\('passed'\) \+ ' ' \+ passedN \+ ' \/ ' \+ t\('failed'\)/, '悬停说明应有通过/失败数');
  // 折叠标题带总数徽章；页脚显示当前区间。
  assert.match(body, /hf-count/);
  assert.match(body, /hp-item-meta/);
  assert.match(body, /HEALTH_PERITEM_PAGE_SIZE/, '仍应分页（每页 30 条）');
  // 按渠道筛选后，作用域内 0 个字段的 item 不应列成「0/0 · 0%」空行。
  assert.match(body, /h\.perItem\.filter\(function \(p\) \{ return p\.total > 0; \}\)/, '应过滤掉作用域内无字段的 item');
});

test('交互：折叠 / 翻页 / 排序走缓存重绘，不再重算统计', () => {
  const open = bodyOf('async function openHealthOverview()');
  // 三个交互都必须调用 repaintHealthFromCache()
  assert.equal((open.match(/repaintHealthFromCache\(\);/g) || []).length, 3,
    '排序 / 翻页 / 折叠 三处都应重绘而非重算');
  assert.equal(/renderHealthBody\(HEALTH_DATE, HEALTH_CHANNEL\);/.test(open), false,
    '不应在这三个交互里重新统计');
  // 缓存本身：新一轮计算开始时失效，算完写入。
  const render = bodyOf('async function renderHealthBody(date, channel)');
  assert.match(render, /HEALTH_CACHE = null;/, '开始新一轮计算时应让旧缓存失效');
  assert.match(render, /HEALTH_CACHE = \{ key: healthCacheKey\(date, channel\), result: h \};/, '算完应写入缓存');
  // 缓存命中判定必须同时比对日期与渠道（否则切了筛选却拿旧结果）。
  assert.match(APP, /function healthCacheKey\(date, channel\) \{ return String\(date\) \+ '\|' \+ String\(channel\); \}/);
  assert.match(APP, /if \(!HEALTH_CACHE \|\| HEALTH_CACHE\.key !== healthCacheKey\(HEALTH_DATE, HEALTH_CHANNEL\)\) \{/);
});

test('Worker 数据复用：items 仅在输入变化时重新下发（避免每次切筛选都克隆整份数据）', () => {
  assert.match(WORKER, /let HEALTH_ITEMS = null;/, 'Worker 应缓存上次收到的 items');
  assert.match(WORKER, /if \(Array\.isArray\(p\.items\)\) HEALTH_ITEMS = p\.items;/, '收到 items 时更新缓存');
  assert.match(WORKER, /if \(!HEALTH_ITEMS\) throw new Error\('health: items not provided'\);/, '无缓存且未下发时应报错，而不是静默算空');
  assert.match(WORKER, /computeHealthChunked\(\s*HEALTH_ITEMS,/, '应基于缓存的 items 计算');
  // 主线程侧：变化条件包含数据数组、懒加载数量、忽略配置 etag、Worker 实例。
  assert.match(APP, /const sameInput = HEALTH_SENT\.itemsRef === DATA\.items/);
  assert.match(APP, /&& HEALTH_SENT\.loaded === loaded/);
  assert.match(APP, /&& HEALTH_SENT\.ignoreEtag === etag/);
  assert.match(APP, /&& HEALTH_SENT\.instance === WORKER_INSTANCE/);
  assert.match(APP, /WORKER_INSTANCE\+\+;/, '新建 Worker 时应递增实例号（新实例没有 items 缓存）');
  assert.match(APP, /function loadedItemCount\(\)/, '应统计已懒加载的 item 数作为失效依据');
  // Worker 失败退到主线程后，下次必须重新下发 items。
  assert.match(APP, /HEALTH_SENT\.instance = -1;/);
});

test('样式：A/B/C 等宽不换行、通过绿 / 失败红、页脚区间与计数徽章', () => {
  assert.match(HTML, /\.hp-item-val \{[^}]*font-variant-numeric: tabular-nums/, 'A/B/C 应等宽，避免抖动');
  assert.match(HTML, /\.hp-item-val \{[^}]*white-space: nowrap/, 'A/B/C 不应折行');
  assert.match(HTML, /\.hp-item-val \.hp-num\.pass \{ color: var\(--pass\); \}/, '通过色');
  assert.match(HTML, /\.hp-item-val \.hp-num\.fail \{ color: var\(--fail\); \}/, '失败色');
  assert.match(HTML, /\.hp-item-meta \{[^}]*text-align: right/, '区间页脚右对齐');
  assert.match(HTML, /\.health-fold \.hf-count \{[^}]*border-radius: 999px/, '总数徽章样式');
});
