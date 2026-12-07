// 健康总览统计准确性回归测试（2026-12 调查：错误分布 / 通过率看起来不对）。
//
// 调查结论（三个可复现的成因）：
//   ① 消息作用域「按 id 判定」与界面「按名称判定」不一致 —— 数据的 channel / channelId 一旦对不上，
//      错误选项卡看得到那条错误，健康总览的类型分布里却少一条；
//   ② 聚合 key 直接拼 `e.channel`，渠道缺失时 key 变成 `type|undefined`，表格里出现渠道名为 undefined 的行；
//   ③ 通过率四舍五入：字段数上千时 99.6% 被 round 成 100%，出现「写着 100%、却明明有 failed」。
// 另外多文件模式下若 item 文件没加载上，它会被静默算成 0 字段（侧栏按清单 summary 仍显示失败），
// 现在 perItem 带 loaded 标记，界面据此给出明确提示。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeHealthPure, itemStatsPure, rateLabel, enabledChannelsOf,
} from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(path.join(PUBLIC_DIR, p), 'utf8');
const APP = read('app.js');
const HTML = read('index.html');
const I18N = JSON.parse(read('i18n.json'));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

// 一条 item：HKTR 启用 1 个字段（FAILED），JSFA 启用、CFTC 禁用。
function itemWith(over) {
  return Object.assign({
    tradeId: 'T-1', reportDate: '2024-08-10', platform: 'P',
    channels: [
      { id: 1, name: 'HKTR', sources: [{ id: 1, name: 'S1', fields: [{ id: '1', name: 'f1', result: 'FAILED' }] }] },
      { id: 2, name: 'JSFA', sources: [{ id: 1, name: 'S1', fields: [{ id: '2', name: 'f2', result: 'PASSED' }] }] },
      { id: 3, name: 'CFTC', enabled: false, sources: [{ id: 1, name: 'S1', fields: [{ id: '3', name: 'f3', result: 'FAILED' }] }] },
    ],
    errors: [], warnings: [],
  }, over || {});
}

test('作用域：名称优先（与错误选项卡一致），id 与名称冲突时以名称为准', () => {
  // 名称 = 启用的 HKTR，但 channelId 指向被禁用的 CFTC(3)：界面按名称会展示它 → 健康总览也必须算。
  const it = itemWith({
    errors: [{ type: 'xpathError', channel: 'HKTR', channelId: 3 }],
  });
  const h = computeHealthPure([it], 'ALL', 'ALL', {});
  assert.equal(h.errors, 1, '名称指向启用渠道时应计入（即便 channelId 指向禁用渠道）');
  assert.equal(itemStatsPure(it, {}).errors, 1, '侧栏卡片口径必须与健康总览一致');
  assert.deepEqual(Object.keys(h.errAgg), ['xpathError|HKTR'], '分布 key 应用名称');
});

test('作用域：名称指向被禁用渠道时不计数（与界面一致）', () => {
  const it = itemWith({
    errors: [
      { type: 'xpathError', channel: 'CFTC', channelId: 3 },   // 禁用渠道
      { type: 'runtimeError', channel: 'JSFA', channelId: 2 }, // 启用渠道
    ],
  });
  const h = computeHealthPure([it], 'ALL', 'ALL', {});
  assert.equal(h.errors, 1);
  assert.deepEqual(Object.keys(h.errAgg), ['runtimeError|JSFA']);
  assert.equal(itemStatsPure(it, {}).errors, 1);
});

test('作用域：只有 id 没有名称时按 id 反查；两者都没有的 item 级消息恒计入', () => {
  const it = itemWith({
    errors: [
      { type: 'xpathError', channelId: 1 },      // 只有 id → HKTR（启用）→ 计入
      { type: 'bufferError', channelId: 3 },     // 只有 id → CFTC（禁用）→ 排除
      { type: 'runtimeError' },                  // item 级 → 恒计入
    ],
  });
  const h = computeHealthPure([it], 'ALL', 'ALL', {});
  assert.equal(h.errors, 2, 'HKTR(id 解析) + item 级');
  assert.equal(itemStatsPure(it, {}).errors, 2);
});

test('聚合 key：渠道缺失时用空串，绝不出现 undefined', () => {
  const it = itemWith({
    errors: [{ type: 'runtimeError' }, { type: 'runtimeError', channel: '' }],
    warnings: [{ type: 'platformAssertion', level: 'WARN' }],
  });
  const h = computeHealthPure([it], 'ALL', 'ALL', {});
  assert.deepEqual(Object.keys(h.errAgg), ['runtimeError|'], 'item 级错误应聚合到空渠道');
  assert.equal(h.errAgg['runtimeError|'], 2);
  assert.deepEqual(Object.keys(h.warnAgg), ['platformAssertion|']);
  Object.keys(h.errAgg).concat(Object.keys(h.warnAgg)).forEach((k) => {
    assert.equal(/undefined/.test(k), false, '聚合 key 不应含 undefined：' + k);
  });
});

test('通过率文案：有失败时不显示 100%，整数场景保持整数', () => {
  assert.equal(rateLabel(0, 0, 0), '0%', '空数据集');
  assert.equal(rateLabel(100, 0, 100), '100%', '真的全通过');
  assert.equal(rateLabel(999, 1, 1000), '99.9%', '有失败时不能四舍五入成 100%');
  assert.equal(rateLabel(1999, 1, 2000), '99.9%');
  assert.equal(rateLabel(97, 3, 100), '97%');
  assert.equal(rateLabel(1, 1, 2), '50%');
});

test('perItem 带 loaded 标记：未懒加载的 item 不再被静默当成 0 字段', () => {
  const loaded = itemWith();
  const stub = { tradeId: 'T-2', reportDate: '2024-08-10', summary: { total: 5, failed: 2 } }; // 多文件清单条目
  const h = computeHealthPure([loaded, stub], 'ALL', 'ALL', {});
  assert.equal(h.perItem.length, 2);
  assert.equal(h.perItem[0].loaded, true);
  assert.equal(h.perItem[1].loaded, false, '缺 channels 数组 = 未加载');
  assert.equal(h.perItem[1].total, 0);
  // 界面：未加载时给出提示（否则「侧栏说失败、健康总览 100%」无法解释）
  assert.match(APP, /const unloadedN = h\.perItem\.filter\(function \(p\) \{ return p\.loaded === false; \}\)\.length;/);
  assert.match(APP, /class="health-miss"/);
  LANGS.forEach((lang) => {
    assert.match(I18N[lang].healthUnloadedWarn, /\{n\}/, lang + '.healthUnloadedWarn 需要 {n}');
  });
  assert.match(HTML, /\.health-miss \{[^}]*background: var\(--warn-bg\)/, '提示条应有醒目样式');
});

test('界面通过率统一走 rateLabel（统计卡 / 环图 / 渠道条 / 各 item 行）', () => {
  assert.match(APP, /const healthRateText = rateLabel;/, '应复用 core.js 的 rateLabel');
  const paint = APP.slice(APP.indexOf('function paintHealthBody(h)'), APP.indexOf('function paintHealthBody(h)') + 2200);
  assert.match(paint, /healthRateText\(h\.passed, h\.failed, h\.total\)/, '通过率卡片');
  assert.match(APP, /chart-ring-val">' \+ healthRateText\(h\.passed, h\.failed, h\.total\)/, '环图文字');
  assert.match(APP, /healthRateText\(c\.passed, c\.failed, c\.total\)/, '渠道通过率条');
  assert.match(APP, /healthRateText\(passedN, p\.failed, p\.total\)/, '各 item 行的 A/B/C');
  // 不允许再直接拼「有失败的 100%」的原始 h.rate/p.rate 文本
  assert.equal(/chart-ring-val">' \+ h\.rate \+ '%/.test(APP), false, '环图不应直接用 round 过的 h.rate');
});
