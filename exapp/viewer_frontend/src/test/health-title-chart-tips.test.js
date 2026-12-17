// 健康总览（统计结果面板）的三处展示细节：
//   1. 窗口标题带后缀：单批次 = 「· 当前批次」、多批次 = 「· 多批次统计」，两者都再拼「· 当前统计维度」；
//   2. 整体通过率环图右侧的三行说明：第一行统一叫「总数」（不再按口径换成「Item 数(平台)」等）；
//   3. 总体概览里每张图表卡片的**标题**带 hover 说明：一句话讲清这张图怎么数 + 当前统计方式。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(p, 'utf8');
const APP = read(path.join(PUBLIC_DIR, 'app.js'));
const HTML = read(path.join(PUBLIC_DIR, 'index.html'));
const I18N = JSON.parse(read(path.join(PUBLIC_DIR, 'i18n.json')));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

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

test('窗口标题：健康总览 ·（当前批次 / 多批次统计）· 当前统计维度', () => {
  const title = bodyOf('function healthWinTitle()');
  assert.match(title, /const dim = healthStatModeLabel\(HEALTH_OPTS\.mode\);/, '维度取当前统计方式');
  assert.match(title, /t\('healthTitle'\) \+ ' · ' \+ t\('multiBatchStatsTitle'\) \+ ' · ' \+ dim/, '多批次：· 多批次统计 · 维度');
  assert.match(title, /t\('healthTitle'\) \+ ' · ' \+ t\('healthTitleCurrentBatch'\) \+ ' · ' \+ dim/, '单批次：· 当前批次 · 维度');
  const lbl = bodyOf('function healthStatModeLabel(mode)');
  assert.match(lbl, /if \(mode === 'platforms'\) return t\('healthModePlatforms'\);/, '平台口径');
  assert.match(lbl, /if \(mode === 'items'\) return t\('healthModeItems'\);/, 'item 口径');
  assert.match(lbl, /return t\('healthModeFields'\);/, '默认 fields 口径');
  // 标题渲染 + 选项里换了维度后要就地刷新（不重开窗口）
  const open = bodyOf('async function openHealthOverview()');
  assert.match(open, /<h3 id="healthWinTitle">' \+ esc\(healthWinTitle\(\)\) \+ '<\/h3>/, '标题走 healthWinTitle()');
  assert.match(APP, /function refreshHealthWinTitle\(\) \{\s*const h = document\.getElementById\('healthWinTitle'\);\s*if \(h\) h\.textContent = healthWinTitle\(\);/, '按 id 刷标题');
  const opts = bodyOf('function openHealthOptions()');
  assert.match(opts, /refreshHealthFiltersBar\(\);\s*refreshHealthWinTitle\(\);/, '应用选项后刷新标题后缀');
  LANGS.forEach((l) => assert.ok(I18N[l].healthTitleCurrentBatch, l + ' 应有 healthTitleCurrentBatch'));
  assert.equal(I18N['zh-CN'].healthTitleCurrentBatch, '当前批次');
});

test('整体通过率环图：右侧三行说明的第一行统一为「总数」', () => {
  const charts = bodyOf('function healthChartsHTML(h, channel)');
  assert.match(charts, /esc\(t\('healthRingTotal'\)\) \+ ' <b>' \+ totals\.total/, '第一行 = 总数 + 总数');
  assert.equal(/metaLabel/.test(charts), false, '不再按口径换首行标签（fields / items / platforms 统一）');
  LANGS.forEach((l) => assert.ok(I18N[l].healthRingTotal, l + ' 应有 healthRingTotal'));
  assert.equal(I18N['zh-CN'].healthRingTotal, '总数');
});

test('图表标题带 hover 说明：一句话定义怎么数，并补上当前统计方式', () => {
  const charts = bodyOf('function healthChartsHTML(h, channel)');
  assert.match(charts, /const card = function \(key, title, body, tip\) \{\s*\n\s*if \(!healthChartOn\(key\)\) return '';\s*\n\s*return '<div class="chart-card"><div class="chart-title"' \+ \(tip \? ' title="' \+ esc\(tip\) \+ '"' : ''\) \+ '>' \+ esc\(title\)/, '标题元素带 title');
  ['overall', 'channel', 'failDist', 'productCat', 'product', 'platform'].forEach((k) => {
    assert.match(charts, new RegExp("healthChartTip\\('" + k + "'\\)"), '每张图都传了自己的说明：' + k);
  });
  const tip = bodyOf('function healthChartTip(key)');
  ['chartOverallTip', 'chartChannelRateTip', 'chartFailDistTip', 'chartProductCatRateTip', 'chartProductRateTip', 'chartPlatformRateTip'].forEach((key) => {
    assert.match(tip, new RegExp("t\\('" + key + "'\\)"), '有对应说明键：' + key);
    LANGS.forEach((l) => assert.ok(I18N[l][key], l + ' 缺 ' + key));
  });
  assert.match(tip, /t\('healthChartTipMode'\)\.replace\('\{mode\}', healthStatModeLabel\(HEALTH_OPTS\.mode\)\)/, '补当前统计方式');
  LANGS.forEach((l) => assert.ok(I18N[l].healthChartTipMode.indexOf('{mode}') !== -1, l + ' healthChartTipMode 需带 {mode}'));
  // 提示光标（title 只在标题上）
  assert.match(HTML, /\.health-charts \.chart-title\[title\] \{ cursor: help; \}/, '标题悬停显提示光标');
});
