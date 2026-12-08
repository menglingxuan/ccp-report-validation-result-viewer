// 健康总览「统计进度条」回归测试。
//
// 背景：数据量可能很大（多文件模式要拉几百个 item 文件、统计几十万字段），
// 原实现从点开健康总览到出数字之间**没有任何反馈**（多文件模式甚至在开窗前就 await 全部加载），
// 看起来像卡死。现在：
//   ① core.js 提供 computeHealthChunked()：分块计算并逐块回报进度，
//      结果与 computeHealthPure() 整批计算**完全相同**（本文件断言 deep equal）；
//   ② worker.js 每块 postMessage 一条 { id, progress }，app.js 按 id 分发并驱动进度条；
//   ③ app.js 把「加载 item 文件」「分块统计」两段映射到同一条进度条，无进度数字时用不确定态动画；
//   ④ Worker 超时改为「无进度超时」（每收到一条 progress 就重置），否则大数据会被 4s 误杀；
//   ⑤ 主线程回退路径分块 + 每块让步，否则进度条会和界面一起卡在 0%。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDataset } from '../lib/sample-data.js';
import {
  hydrateDataset, computeHealthPure, computeHealthChunked, mergeHealthResults, HEALTH_CHUNK_SIZE,
} from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(p, 'utf8');
const APP = read(path.join(PUBLIC_DIR, 'app.js'));
const WORKER = read(path.join(PUBLIC_DIR, 'worker.js'));
const HTML = read(path.join(PUBLIC_DIR, 'index.html'));
const I18N = JSON.parse(read(path.join(PUBLIC_DIR, 'i18n.json')));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

const DS = hydrateDataset(buildDataset());

test('分块计算与整批计算完全一致（全部 / 按日期 / 按渠道），且进度递增到总数', () => {
  const cases = [
    ['ALL', 'ALL'],
    ['2024-08-13', 'ALL'],
    ['ALL', 'HKTR'],
    ['2024-08-12', 'CFTC'],
  ];
  cases.forEach(([date, channel]) => {
    const full = computeHealthPure(DS.items, date, channel, {});
    const calls = [];
    const chunked = computeHealthChunked(DS.items, date, channel, {}, (done, total) => calls.push([done, total]), 4);
    assert.deepEqual(chunked, full, '分块合并结果必须与整批计算一致：' + date + ' / ' + channel);
    assert.ok(calls.length >= Math.ceil(DS.items.length / 4), '块数应与 chunkSize 匹配');
    assert.equal(calls[calls.length - 1][0], DS.items.length, '最后一块的 done 应等于总数');
    assert.equal(calls[calls.length - 1][1], DS.items.length, 'total 应为 item 总数');
    for (let i = 1; i < calls.length; i++) {
      assert.ok(calls[i][0] > calls[i - 1][0], '进度必须单调递增，实际：' + JSON.stringify(calls));
    }
  });
});

test('默认块大小 / 空数据集 / 合并的边界行为', () => {
  assert.equal(typeof HEALTH_CHUNK_SIZE, 'number');
  assert.ok(HEALTH_CHUNK_SIZE > 0);
  // 空数据：不抛错，返回与整批一致的空结构，且不回报进度（没有活可干）。
  const calls = [];
  const empty = computeHealthChunked([], 'ALL', 'ALL', {}, (d, t) => calls.push([d, t]), 4);
  assert.deepEqual(empty, computeHealthPure([], 'ALL', 'ALL', {}));
  assert.equal(calls.length, 0);
  // 合并不得修改入参（同一份结果可能被多处复用）。
  const a = computeHealthPure(DS.items.slice(0, 3), 'ALL', 'ALL', {});
  const b = computeHealthPure(DS.items.slice(3, 6), 'ALL', 'ALL', {});
  const snapshotA = JSON.stringify(a);
  const merged = mergeHealthResults(a, b);
  assert.equal(JSON.stringify(a), snapshotA, 'mergeHealthResults 不应修改第一个入参');
  assert.equal(merged.total, a.total + b.total);
  assert.equal(merged.items.length, a.items.length + b.items.length);
  assert.equal(merged.perItem.length, a.perItem.length + b.perItem.length);
  // 率必须按合并后的总量重算（而不是两次比率的平均）。
  assert.equal(merged.rate, merged.total ? Math.round(merged.passed / merged.total * 100) : 0);
});

test('Worker：分块计算并逐块回报 progress（与结果共用 id）', () => {
  assert.match(WORKER, /import \{ computeHealthChunked, globalSearchPure \} from '\.\/core\.js';/,
    'Worker 应使用分块计算');
  assert.match(WORKER, /self\.postMessage\(\{ id: id, progress: \{ phase: 'calc', done: done, total: total \} \}\);/,
    '每块应回报一条 progress 消息');
  assert.match(WORKER, /p\.chunkSize/, '应允许调用方覆盖块大小（测试 / 调试）');
});

test('app：进度条接线（加载 → 计算 → 完成），且大开窗不再阻塞', () => {
  // ① Worker 调用支持进度回调；超时改为「无进度超时」。
  assert.match(APP, /function workerCall\(type, payload, timeoutMs, onProgress\) \{/);
  assert.match(APP, /if \(d\.progress\) \{[\s\S]{0,200}cb\.touch\(\);[\s\S]{0,200}cb\.onProgress\(d\.progress\)/,
    '收到进度时应重置超时并把进度交给调用方');
  assert.match(APP, /让出|每收到一条 progress 就重置|无进度.*超时/);
  // ② 多文件加载上报 load 阶段；统计上报 calc 阶段。
  assert.match(APP, /ensureAllLoaded\(function \(pg\) \{ notify\(\{ phase: 'load', done: pg\.done, total: pg\.total \}\)[^)]*\)/,
    '多文件加载应上报 load 阶段的 { done, total }');
  // items 只在必要时下发（切日期/渠道时复用 Worker 里那份，避免每次结构化克隆整份数据）。
  assert.match(APP, /const payload = \{ date: date, channel: channel, ignoreConfig: IGNORE_CONFIG, plan: plan, filters: healthFilters\(\) \};/, '健康统计请求应带上计算计划与筛选');
  assert.match(APP, /if \(!sameInput\) payload\.items = DATA\.items;/);
  assert.match(APP, /await workerCall\('health', payload, 8000, notify\)/);
  // ③ 同步回退分块 + 每块让步（否则进度条与界面一起卡死）。
  assert.match(APP, /await new Promise\(function \(r\) \{ setTimeout\(r, 0\); \}\);/);
  // ④ renderHealthBody 显示 / 更新 / 收起进度条，且失败时不留残影。
  assert.match(APP, /const run = healthProgressShow\(\);/);
  assert.match(APP, /if \(seq === HEALTH_RENDER_SEQ\) healthProgressUpdate\(p\);/);
  assert.match(APP, /healthProgressFinish\(run\);/);
  assert.match(APP, /healthProgressFail\(\);/);
  // ⑤ 打开健康总览时不再先 await 全部 item 文件（那段时间原本毫无反馈）。
  const openAt = APP.indexOf('async function openHealthOverview()');
  assert.notEqual(openAt, -1);
  const openBody = APP.slice(openAt, openAt + 900);
  // 去掉注释再断言：注释里写着「不在这里先 await ensureAllLoaded()」，会误命中。
  const openCode = openBody.replace(/\/\/[^\n]*/g, '');
  assert.equal(/await ensureAllLoaded\(/.test(openCode), false, 'openHealthOverview 不应阻塞等待全部加载');
});

test('UI：进度遮罩 DOM / 样式 / 文案（三语齐全、无死键）', () => {
  // DOM：整块遮罩（阻断式）+ role=progressbar + 旋转环 + 大号百分比 + 阶段文案 + 进度条。
  assert.match(APP, /id="healthProgress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" hidden/);
  assert.match(APP, /class="health-overlay" id="healthProgress"/, '应是一块覆盖弹窗内容的遮罩');
  assert.match(APP, /class="ho-ring" aria-hidden="true"/, '居中大动画（旋转环）');
  assert.match(APP, /id="healthProgressLabel"/);
  assert.match(APP, /id="healthProgressBar"/);
  assert.match(APP, /id="healthProgressPct"/);
  // 样式：背景虚化 + 居中卡片 + 遮罩期间锁滚动 + 不确定态流动动画 + 减弱动效适配 + hidden 显式隐藏。
  assert.match(HTML, /\.health-overlay \{[^}]*backdrop-filter: blur\(4px\)/, '遮罩应把背景虚化');
  assert.match(HTML, /\.health-overlay \{[^}]*inset: 0/, '遮罩应铺满弹窗内容区');
  assert.match(HTML, /\.health-overlay\[hidden\] \{ display: none; \}/);
  assert.match(HTML, /\.modal-body\.health-loading \{ overflow: hidden; min-height: 260px; \}/, '遮罩期间应锁住滚动并给足最小高度');
  assert.match(APP, /body\.classList\.add\('health-loading'\)/, '显示遮罩时应打上锁滚动的类');
  assert.match(APP, /body\.classList\.remove\('health-loading'\)/, '结束时（含失败）应移除该类');
  assert.match(HTML, /\.ho-card \{[^}]*box-shadow/, '居中卡片应浮起（阴影）');
  assert.match(HTML, /\.ho-ring \{[^}]*animation: ho-spin/, '旋转环动画');
  assert.match(HTML, /\.ho-pct \{[^}]*font-size: 26px/, '百分比应用大字号突出');
  assert.match(HTML, /\.hp-track \{[^}]*height: 8px/);
  assert.match(HTML, /\.hp-bar\.indeterminate \{[^}]*animation: hp-slide/);
  assert.match(HTML, /@keyframes hp-slide/);
  assert.match(HTML, /@media \(prefers-reduced-motion: reduce\)/);
  // 显示遮罩时先回顶（绝对定位遮罩会随内容滚动移出视口）。
  assert.match(APP, /if \(body\.scrollTop\) body\.scrollTop = 0;/, '显示遮罩时应先回顶');
  // 文案：三个阶段键必须三语齐全，且都带占位符（加载 / 统计两段）。
  LANGS.forEach((lang) => {
    assert.ok(I18N[lang].healthProgressStarting, lang + '.healthProgressStarting 缺失');
    assert.match(I18N[lang].healthProgressLoading, /\{done\}[\s\S]*\{total\}/, lang + '.healthProgressLoading 需要 {done} / {total}');
    assert.match(I18N[lang].healthProgressCalculating, /\{done\}[\s\S]*\{total\}/, lang + '.healthProgressCalculating 需要 {done} / {total}');
  });
  // 代码里必须真的用这三个键（否则会被 i18n 死键检查抓到）。
  ['healthProgressStarting', 'healthProgressLoading', 'healthProgressCalculating'].forEach((k) => {
    assert.match(APP, new RegExp("t\\('" + k + "'\\)"), '文案键未被使用：' + k);
  });
});
