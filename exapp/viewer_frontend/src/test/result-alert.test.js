// 数据接口字段 resultAlert（与 resultText 同级的告警补充说明）回归测试。
//
// 契约：string | null | 省略（null 与省略等同「无告警」）。
// 覆盖：校验器 / flatFields / 样例生成器 / 多文件拆分合并 / 前端结构 / i18n。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildDataset, splitToFiles } from '../lib/sample-data.js';
import { validateDataset } from '../lib/validate.js';
import { flatFields, hydrateItem } from '../public/core.js';
import { mergeBatchDirToSingle } from '../lib/merge-batch.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const APP = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
const HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
const I18N = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'i18n.json'), 'utf8'));

const withTmpOut = (fn) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-alert-'));
  try { return fn(out); } finally { fs.rmSync(out, { recursive: true, force: true }); }
};

// 数据集里的第一个字段（拿真实样例数据做校验，避免手写 dataset 漏字段）。
function firstField(dataset) {
  const item = dataset.items.find((it) => (it.channels || []).some((c) => (c.sources || []).some((s) => (s.fields || []).length)));
  for (const ch of item.channels || []) {
    for (const s of ch.sources || []) {
      if ((s.fields || []).length) return s.fields[0];
    }
  }
  return null;
}

/* ---------------- 1. 数据校验器 ---------------- */

test('validateDataset：resultAlert 允许字符串 / null / 省略', () => {
  const base = buildDataset({ itemCount: 1 });
  const f = firstField(base);
  assert.ok(f, '样例数据里应至少有一个字段');

  delete f.resultAlert;
  assert.equal(validateDataset(base).ok, true, '省略 resultAlert 合法');

  f.resultAlert = null;
  assert.equal(validateDataset(base).ok, true, 'null 合法（按无告警处理）');

  f.resultAlert = '告警：字段值在报送后发生变更。\n请复核。';
  assert.equal(validateDataset(base).ok, true, '字符串合法（可含换行）');
});

test('validateDataset：resultAlert 非字符串（数字 / 数组 / 对象）报错', () => {
  const base = buildDataset({ itemCount: 1 });
  const f = firstField(base);
  [123, ['a'], { a: 1 }, true].forEach(function (bad) {
    f.resultAlert = bad;
    const r = validateDataset(base);
    assert.equal(r.ok, false, '应拒绝：' + JSON.stringify(bad));
    assert.ok(r.errors.some((e) => e.indexOf('resultAlert') !== -1), '错误信息里应提到 resultAlert');
  });
});

/* ---------------- 2. flatFields（界面数据源） ---------------- */

test('flatFields：字符串原样带出；null / 省略 / 空白串都归为「无告警」', () => {
  const dataset = buildDataset({ itemCount: 1 });
  const item = hydrateItem(dataset.items.find((it) => (it.channels || []).some((c) => (c.sources || []).some((s) => (s.fields || []).length))), dataset);
  const f = firstField(dataset);
  const loc = (function () {
    for (const ch of item.channels || []) {
      for (const s of ch.sources || []) {
        const hit = (s.fields || []).find((x) => x.id === f.id);
        if (hit) return { channel: ch.name, source: s.name };
      }
    }
    return null;
  })();
  assert.ok(loc, '应能定位到该字段所属渠道 / 来源渠道');

  const pick = () => flatFields(item).find((r) => r.channel === loc.channel && r.source === loc.source && r.id === f.id);
  const raw = item.channels.find((c) => c.name === loc.channel).sources.find((s) => s.name === loc.source).fields.find((x) => x.id === f.id);

  raw.resultAlert = '告警内容\n第二行';
  assert.equal(pick().resultAlert, '告警内容\n第二行', '字符串原样带出（保留换行）');

  raw.resultAlert = null;
  assert.equal(pick().resultAlert, '', 'null → 空串');

  delete raw.resultAlert;
  assert.equal(pick().resultAlert, '', '省略 → 空串');

  raw.resultAlert = '   ';
  assert.equal(pick().resultAlert, '', '纯空白 → 空串');
});

/* ---------------- 3. 样例生成器 ---------------- */

test('生成器：只为部分失败字段产出 resultAlert，且值带换行的那条含 CRLF/特殊字符提示', () => {
  const dataset = buildDataset();
  let withAlert = 0, passedWithAlert = 0, multiline = 0;
  const seen = new Set();
  dataset.items.forEach((it) => (it.channels || []).forEach((ch) => (ch.sources || []).forEach((s) => (s.fields || []).forEach((f) => {
    if (typeof f.resultAlert === 'string' && f.resultAlert.trim() !== '') {
      withAlert++;
      seen.add(f.resultAlert);
      if (f.result === 'PASSED') passedWithAlert++;
      if (/\n/.test(f.resultAlert)) multiline++;
    } else if (f.resultAlert !== undefined) {
      assert.fail('生成器不应写出空的 resultAlert 键（有内容才写）');
    }
  }))));
  assert.ok(withAlert > 0, '样例数据里应至少有一个字段带 resultAlert');
  assert.equal(passedWithAlert, 0, 'PASSED 字段不应带告警');
  assert.ok(multiline > 0, '应有多行告警（验证换行保留）');
  assert.ok(seen.size >= 2, '应覆盖多种告警文案');
});

/* ---------------- 4. 单文件 / 多文件模式 ---------------- */

test('多文件模式：拆分到 data/items/*.json 后 resultAlert 不丢失，合并回单文件同样保留', () => {
  withTmpOut((out) => {
    const dataset = buildDataset({ itemCount: 3 });
    splitToFiles(dataset, out);
    const itemsDir = path.join(out, 'data', 'items');
    const files = fs.readdirSync(itemsDir).filter((n) => n.endsWith('.json'));
    assert.ok(files.length > 0, '应写出 item 文件');

    let total = 0;
    let expected = 0;
    dataset.items.forEach((it) => (it.channels || []).forEach((ch) => (ch.sources || []).forEach((s) => (s.fields || []).forEach((f) => {
      if (f.resultAlert) expected++;
    }))));
    files.forEach((n) => {
      const j = JSON.parse(fs.readFileSync(path.join(itemsDir, n), 'utf8'));
      (j.channels || []).forEach((ch) => (ch.sources || []).forEach((s) => (s.fields || []).forEach((f) => {
        if (f.resultAlert) total++;
      })));
    });
    assert.equal(total, expected, '多文件模式下的 resultAlert 数量应与源数据集一致');

    // 合并回单文件（多文件 -> 单文件）：逐字段保留。
    const merged = mergeBatchDirToSingle(out, { dryRun: true });
    const mergedTotal = (function () {
      let n = 0;
      (merged.dataset.items || []).forEach((it) => (it.channels || []).forEach((ch) => (ch.sources || []).forEach((s) => (s.fields || []).forEach((f) => {
        if (f.resultAlert) n++;
      }))));
      return n;
    })();
    assert.equal(mergedTotal, expected, '合并回单文件后 resultAlert 仍完整');
  });
});

/* ---------------- 5. 前端结构 ---------------- */

test('报告字段列：alert 图标在字段名前，data-detail 与字段名链接一致（点图标 = 点字段）', () => {
  const i = APP.indexOf("case 'field': {");
  assert.notEqual(i, -1, '未找到 field 列渲染分支');
  const body = APP.slice(i, i + 1400);
  assert.match(body, /const alertIco = fieldAlertText\(r\.resultAlert\)/, '只有 resultAlert 有内容才渲染图标');
  assert.match(body, /class="field-alert-ico"[^']*data-detail="' \+ esc\(fieldLocKey\(r\.channel, r\.source, r\.id\)\)/, '图标带 data-detail');
  assert.match(body, /return '<td class="mono">' \+ alertIco \+ '<a class="val-link" data-detail="/, '图标位于字段名之前');
  assert.match(body, /title="' \+ esc\(t\('fieldAlertTip'\)\) \+ '"/, '有悬停提示');
});

test('字段详情：结果行下方渲染 alert 框（完整 / 保留换行 / 不截断）', () => {
  const i = APP.indexOf('const alertText = fieldAlertText(f.resultAlert);');
  assert.notEqual(i, -1, '详情页应读取 resultAlert');
  const body = APP.slice(i, i + 700);
  assert.match(body, /'<div class="result-alert">'/, '告警框容器');
  assert.match(body, /'<span class="field-alert-ico is-static" aria-hidden="true"><\/span>' \+\s*\n?\s*'<div class="result-alert-body">' \+ esc\(alertText\)/,
    '图标紧贴在正文前面（没有标题行）');
  assert.equal(/resultAlertTitle/.test(APP), false, '不再引用「告警信息」标题键');
  assert.match(body, /'<div class="result-alert-body">' \+ esc\(alertText\) \+ '<\/div>'/, '正文原样输出');
  assert.match(body, /esc\(alertText\)/, '走 esc 转义（保留换行由 CSS pre-wrap 负责）');
  // 插在 .kv（结果行）之后
  assert.match(APP, /'\<\/div>' \+\s*\n\s*resultAlertHtml \+/, 'alert 框紧跟结果区');

  assert.match(HTML, /\.result-alert-body \{[^}]*white-space: pre-wrap;[^}]*word-break: break-word;/, '保留换行且自动折行');
  assert.match(HTML, /\.result-alert \{[^}]*display: flex; align-items: flex-start;[^}]*background: var\(--warn-bg\);/, '告警底色取主题 warn-bg');
  assert.match(HTML, /\.result-alert \{[^}]*border: 1px solid var\(--border\); border-radius: 8px;/, '四周普通描边（不做左侧色条）');
  assert.equal(/border-left: (?!0)/.test(HTML.slice(HTML.indexOf('.result-alert {'), HTML.indexOf('.result-alert {') + 400)), false, '不得再用左侧加粗边框（会被看成阴影）');
  assert.match(HTML, /\.result-alert \.field-alert-ico \{ align-self: flex-start; margin: 2px 0 0; \}/, '图标与首行首字对齐');
  const css = HTML.slice(HTML.indexOf('.result-alert {'), HTML.indexOf('.result-alert {') + 700);
  assert.equal(/text-overflow: ellipsis|max-height|overflow: hidden/.test(css), false, '告警框不应截断内容');
  assert.match(HTML, /\.field-alert-ico \{[^}]*background: #f59e0b;/, '黄色（alert）图标');
});

test('i18n：三语文案齐备（只保留悬停提示键）', () => {
  Object.keys(I18N).forEach(function (lang) {
    assert.equal(typeof I18N[lang].fieldAlertTip, 'string', lang + ' 缺少 fieldAlertTip');
    assert.ok(I18N[lang].fieldAlertTip.length > 0, lang + '.fieldAlertTip 不应为空');
    assert.equal('resultAlertTitle' in I18N[lang], false, lang + ' 不应保留不再使用的 resultAlertTitle');
  });
});
