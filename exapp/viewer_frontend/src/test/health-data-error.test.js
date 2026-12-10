// 健康总览的「数据错误」校验回归：错误 / 警告消息必须能归属到该 item 自己的渠道。
//
// 背景（2026-12 调查 C 点）：core.js 的 refChannelName() 优先信任 message.channel 这个**名称**，
// 名称在该 item 上查不到时，这条消息会被 chInScope 静默排除 —— 卡片与分布表都少算，
// 界面上没有任何提示（实测未 hydrate 时 179 条错误全丢，卡片显示 0）。
// 现在改成：查不到就是**数据错误**，直接报错并中止统计（不再悄悄少算）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { messageChannelConflicts, computeHealthPure } from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(path.join(PUBLIC_DIR, p), 'utf8');
const APP = read('app.js');
const I18N = JSON.parse(read('i18n.json'));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

// 一条 item：HKTR 启用、JSFA 启用、CFTC 禁用。
function item(over) {
  return Object.assign({
    tradeId: 'T-1',
    channels: [
      { id: 1, name: 'HKTR', sources: [{ id: 1, name: 'S1', fields: [{ id: '1', name: 'f1', result: 'PASSED' }] }] },
      { id: 2, name: 'JSFA', sources: [{ id: 1, name: 'S1', fields: [{ id: '1', name: 'f1', result: 'PASSED' }] }] },
      { id: 3, name: 'CFTC', enabled: false, sources: [] },
    ],
    errors: [], warnings: [],
  }, over || {});
}

test('数据错误：渠道名在该 item 上不存在 → 命中（不再静默丢弃）', () => {
  const bad = messageChannelConflicts([item({
    errors: [{ type: 'e', channel: 'HKTR-OLD' }, { type: 'e', channel: 'HKTR-OLD' }],
    warnings: [{ type: 'w', channel: 'JSFA-OLD' }],
  })]);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].id, 'T-1');
  assert.deepEqual(bad[0].refs.map((r) => [r.channel, r.count, r.errors, r.warnings]), [
    ['HKTR-OLD', 2, 2, 0],
    ['JSFA-OLD', 1, 0, 1],
  ]);
});

test('数据错误：只有 channelId 且该 id 不在 item 的渠道表里 → 命中', () => {
  const bad = messageChannelConflicts([item({ errors: [{ type: 'e', channelId: 9 }] })]);
  assert.equal(bad.length, 1);
  assert.deepEqual(bad[0].refs.map((r) => r.channel), ['#9']);
});

test('不算数据错误：item 级消息 / 名称与 id 命中 / 命中禁用渠道 / 未加载的 item', () => {
  const ok = item({
    errors: [
      { type: 'e' },                          // item 级：没有 channel / channelId
      { type: 'e', channel: '' },             // 空串名称 = item 级
      { type: 'e', channel: 'HKTR' },         // 名称命中
      { type: 'e', channelId: 2 },            // 只有 id，命中 JSFA
      { type: 'e', channel: 'CFTC', channelId: 3 }, // 命中（禁用的渠道数据本身没问题）
    ],
    warnings: [{ type: 'w', channel: 'JSFA' }],
  });
  assert.deepEqual(messageChannelConflicts([ok]), [], '这些都是合法引用');
  // 未加载的 item（多文件模式）没有 channels 数组：由「数据没加载全」提示负责，不算数据错误
  assert.deepEqual(messageChannelConflicts([{ tradeId: 'T-STUB', errors: [{ type: 'e', channel: 'X' }] }]), []);
});

test('命中后的口径差异：这些消息原本会被 computeHealthPure 静默排除', () => {
  const it = item({ errors: [{ type: 'e', channel: 'HKTR-OLD' }] });
  const h = computeHealthPure([it], 'ALL', 'ALL', {});
  assert.equal(h.errors, 0, '旧行为：名称对不上 → 静默不计（这正是要报错的理由）');
  assert.equal(messageChannelConflicts([it]).length, 1, '新行为：判定为数据错误');
});

test('接线：统计前先校验，命中即报错并中止（不区分统计方式）', () => {
  const render = APP.slice(APP.indexOf('async function renderHealthBody(date, channel)'), APP.indexOf('async function openHealthOverview()'));
  assert.match(render, /HEALTH_BAD_REFS = messageChannelConflicts\(scopeItems\);/, '统计前先跑校验');
  assert.match(render, /if \(HEALTH_BAD_REFS\.length\) \{[\s\S]{0,160}healthProgressFail\(\);[\s\S]{0,160}paintHealthEmpty\(healthNoticeHTML\('err', healthBadMsgRefText\(HEALTH_BAD_REFS\)\)\);[\s\S]{0,40}return;/,
    '命中后先收进度，再报错并 return（不进入统计）');
  const blockAt = render.indexOf('if (HEALTH_BAD_REFS.length)');
  const computeAt = render.indexOf('computeHealthWorker(');
  assert.ok(blockAt > 0 && computeAt > 0 && blockAt < computeAt, '校验必须在计算之前');
  assert.match(APP, /\/\/ 数据错误提示文案|function healthBadMsgRefText\(list\)/, '有专用的文案拼装函数');
});

test('文案：三语都带 {n} 与 {detail}，且详情列出前 3 个 item', () => {
  const fn = APP.slice(APP.indexOf('function healthBadMsgRefText(list)'), APP.indexOf('// 「统计中止 / 统计出错」的统一呈现'));
  assert.match(fn, /list\.slice\(0, 3\)/, '最多列 3 个 item');
  assert.match(fn, /c\.refs\.slice\(0, 3\)/, '每个 item 最多列 3 个渠道引用');
  assert.match(fn, /t\('healthBadMsgRefMore'\)/, '其余折叠成「等 N 个」');
  LANGS.forEach((lang) => {
    const text = I18N[lang].healthBadMsgRef;
    assert.equal(typeof text, 'string', lang + ' 缺 healthBadMsgRef');
    assert.match(text, /\{n\}/, lang + '.healthBadMsgRef 需要 {n}');
    assert.match(text, /\{detail\}/, lang + '.healthBadMsgRef 需要 {detail}');
    assert.match(I18N[lang].healthBadMsgRefMore, /\{n\}/, lang + '.healthBadMsgRefMore 需要 {n}');
  });
});
