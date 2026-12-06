// 搜索限定名：C（csv:/xpath: 按行格式区分）+ D（未知限定名 / 结果截断提示）。
//
// C 背景：`aoEl`（右侧定位表达式）列的内容格式是**按行**不同的（`valueSrcFmt` = 'csv' 时是 CSV 列名，
// 否则是 XPath）。此前 `csv:` 与 `xpath:` 都映射到同一列、不做格式过滤，两个前缀结果完全一致，
// 提示里并列「XPath / CSV」形同虚设。现在按 `valueSrcFmt` 过滤：
//   - `xpath:<v>` 只匹配「非 csv」行（缺省 / 旧数据无此字段 → 按 XPath 处理）；
//   - `csv:<v>` 只匹配 `valueSrcFmt === 'csv'` 的行。
//
// D 背景：未知限定名（`foo:bar`）一直静默退化成全文搜索，结果可能让人以为前缀生效；
// 命中数被 `globalSearchLimit` 截断时也没有任何提示。现在两者都在全局搜索弹窗里提示。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSearchQuery, makeMatcher, matchRow, isCsvValueRow, globalSearchPure } from '../public/core.js';

const SRC = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public');
const APP = fs.readFileSync(path.join(SRC, 'app.js'), 'utf8');
const I18N = JSON.parse(fs.readFileSync(path.join(SRC, 'i18n.json'), 'utf8'));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

const ROWS = [
  { field: 'tradeId', aoEl: 'src_tradeId', valueSrcFmt: 'csv', eo: 'A', ao: 'A', userTag: '', remarks: '', ctxKeys: [] },
  { field: 'tradeId', aoEl: '/HKTR/TradeId', valueSrcFmt: 'xml', eo: 'B', ao: 'B', userTag: '', remarks: '', ctxKeys: [] },
  { field: 'amount', aoEl: '/HKTR/Amount', valueSrcFmt: '', eo: 'C', ao: 'C', userTag: '', remarks: '', ctxKeys: [] },
];
const count = (expr) => ROWS.filter((r) => {
  const pq = parseSearchQuery(expr);
  const m = makeMatcher(pq);
  return m ? matchRow(r, pq, m) : false;
}).length;

/* ---------------- C：格式区分 ---------------- */

test('parseSearchQuery：csv: / xpath: 带格式标记，且 key 仍指向 aoEl', () => {
  assert.deepEqual(parseSearchQuery('csv:x'), { key: 'aoEl', regex: false, fmt: 'csv', unknownKey: null, text: 'x' });
  assert.deepEqual(parseSearchQuery('xpath:x'), { key: 'aoEl', regex: false, fmt: 'xpath', unknownKey: null, text: 'x' });
  assert.equal(parseSearchQuery('CSV:x').fmt, 'csv', '限定名大小写不敏感');
  assert.equal(parseSearchQuery('field:x').fmt, null, '其它限定名不带格式标记');
});

test('isCsvValueRow：只有 valueSrcFmt === csv 才算 CSV 行（缺省按 XPath 处理）', () => {
  assert.equal(isCsvValueRow({ valueSrcFmt: 'csv' }), true);
  assert.equal(isCsvValueRow({ valueSrcFmt: 'CSV' }), true, '大小写不敏感');
  assert.equal(isCsvValueRow({ valueSrcFmt: 'xml' }), false);
  assert.equal(isCsvValueRow({ valueSrcFmt: 'xpath' }), false);
  assert.equal(isCsvValueRow({}), false, '旧数据无 valueSrcFmt → 视为 XPath');
  assert.equal(isCsvValueRow(null), false);
});

test('matchRow：csv: 只命中 CSV 行，xpath: 只命中非 CSV 行（不再互为别名）', () => {
  // 同一个值只存在于 CSV 行时：csv: 命中 1，xpath: 命中 0
  assert.equal(count('csv:src_tradeId'), 1);
  assert.equal(count('xpath:src_tradeId'), 0);
  // 同一个值只存在于 XPath 行时：反过来
  assert.equal(count('xpath:/HKTR/TradeId'), 1);
  assert.equal(count('csv:/HKTR/TradeId'), 0);
  // 无格式字段的旧数据按 XPath 处理
  assert.equal(count('xpath:/HKTR/Amount'), 1);
  assert.equal(count('csv:/HKTR/Amount'), 0);
  // 不带限定名时不受格式影响（两行都能搜到）
  assert.equal(count('src_tradeId'), 1);
  assert.equal(count('/HKTR/TradeId'), 1);
});

test('matchRow：csv:/xpath: 仍可叠加 regex:，其它限定名行为不变', () => {
  assert.equal(count('csv:regex:^src_trade'), 1);
  assert.equal(count('xpath:regex:^src_trade'), 0);
  assert.equal(count('field:tradeId'), 2, 'field: 不受格式影响');
});

test('globalSearchPure：同一路径下 csv:/xpath: 返回不同结果集（真实形态数据）', () => {
  const items = [{
    tradeId: 'T-1', channels: [{
      name: 'CH', id: 1, enabled: true,
      sources: [{
        name: 'S', id: 1,
        fields: [
          { id: 1, cmpRight: { el: 'col_x', value: '1', valueSrcFmt: 'csv' } },
          { id: 2, cmpRight: { el: '/x', value: '2', valueSrcFmt: 'xml' } },
        ],
      }],
    }],
    fieldDefs: [{ id: 1, name: 'f1' }, { id: 2, name: 'f2' }],
  }];
  const base = { channelDefs: [{ id: 1, name: 'CH', sources: [{ id: 1, name: 'S' }] }] };
  // hydrate 依赖顶层声明表；这里直接用 flatFields 所需的最小形态（名称已在 item 内）。
  const it = items[0];
  const csvHits = globalSearchPure([it], 'csv:col_x', 50).length;
  const xpathHits = globalSearchPure([it], 'xpath:/x', 50).length;
  const crossCsv = globalSearchPure([it], 'csv:/x', 50).length;
  const crossXpath = globalSearchPure([it], 'xpath:col_x', 50).length;
  assert.equal(csvHits, 1, 'csv: 命中 CSV 行');
  assert.equal(xpathHits, 1, 'xpath: 命中 XPath 行');
  assert.equal(crossCsv, 0, 'csv: 不应命中 XPath 行');
  assert.equal(crossXpath, 0, 'xpath: 不应命中 CSV 行');
  assert.equal(globalSearchPure([it], 'col_x', 50).length, 1, '无前缀仍能搜到');
  assert.equal(typeof base, 'object');
});

/* ---------------- D：未知限定名 / 截断提示 ---------------- */

test('parseSearchQuery：未知限定名回传 unknownKey，且仍按字面文本搜索', () => {
  const pq = parseSearchQuery('foo:bar');
  assert.equal(pq.key, null);
  assert.equal(pq.unknownKey, 'foo');
  assert.equal(pq.text, 'foo:bar', '未知前缀不剥离，按字面搜索（行为不变）');
  // `http://…` 不是限定名（避免误报）
  assert.equal(parseSearchQuery('http://example.com').unknownKey, null);
  assert.equal(parseSearchQuery('http://example.com').text, 'http://example.com');
  // 合法限定名之后即使跟冒号也不报未知
  assert.equal(parseSearchQuery('field:a:b').unknownKey, null);
});

test('全局搜索弹窗：未知限定名 / 结果截断都有提示（三语文案齐备）', () => {
  const body = APP.slice(APP.indexOf('const results = await globalSearchResults(q);'), APP.indexOf('const results = await globalSearchResults(q);') + 1600);
  assert.match(body, /const pq = parseSearchQuery\(q\);/, '应解析查询判断限定名');
  assert.match(body, /if \(pq\.unknownKey\) \{[\s\S]{0,200}t\('gsUnknownQualifier'\)\.replace\('\{key\}', pq\.unknownKey\)/, '未知限定名要提示');
  assert.match(body, /if \(results\.length >= APP_LIMITS\.globalSearchLimit\) \{[\s\S]{0,200}t\('gsTruncated'\)\.replace\('\{n\}', String\(APP_LIMITS\.globalSearchLimit\)\)/, '被上限截断要提示');
  assert.match(body, /class="gs-note"/, '提示使用 gs-note 样式');

  LANGS.forEach((lang) => {
    ['gsUnknownQualifier', 'gsTruncated'].forEach((k) => {
      assert.equal(typeof I18N[lang][k], 'string', lang + '.' + k + ' 应为字符串');
      assert.match(I18N[lang][k], /\{key\}|\{n\}/, lang + '.' + k + ' 应保留占位符');
    });
  });
});
