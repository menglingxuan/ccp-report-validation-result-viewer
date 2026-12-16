/*
 * 「按平台 TradeId 统计」（platforms 模式）+ 提示条关闭 + 统计中止/出错的空态呈现
 *
 * 关注点：
 *   1) core：同平台 Trade ID 的属性一致性校验（platformGroupConflicts）与组级通过/失败数；
 *   2) app：platforms 口径的卡片 / 图表去重键 / 列表 2 的组级两列；
 *   3) 提示条：未比较与文件未加载可临时关闭（✕），冲突与错误条不可关闭；
 *   4) 阻断语义：platforms 模式下冲突时**不进行统计**，直接呈现提示条 + 空态。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { healthGroupsPure, platformGroupConflicts } from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(p, 'utf8');
const APP = read(path.join(PUBLIC_DIR, 'app.js'));
const HTML = read(path.join(PUBLIC_DIR, 'index.html'));
const I18N = JSON.parse(read(path.join(PUBLIC_DIR, 'i18n.json')));
const SCHEMA = JSON.parse(read(path.join(PUBLIC_DIR, 'config.schema.json')));
const LANGS = ['zh-CN', 'zh-HK', 'en'];
const CONFIG_FILES = ['config.json', 'config-dev.json', 'config-test.json', 'config-prod.json'];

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

const item = (tradeId, pid, extra) => Object.assign({ tradeId, platformOriTradeId: pid }, extra || {});

/* ---------------- 1. core：属性一致性校验 ---------------- */

test('platformGroupConflicts：三项属性一致时不算冲突', () => {
  const items = [
    item('T1', 'PT-1', { platform: 'OTA', productCategory: 'IR', product: 'IRS' }),
    item('T2', 'PT-1', { platform: 'OTA', productCategory: 'IR', product: 'IRS' }),
  ];
  assert.deepEqual(platformGroupConflicts(items), []);
});

test('platformGroupConflicts：任一属性不一致即报冲突，并给出取值（去重排序）', () => {
  const items = [
    item('T1', 'PT-1', { platform: 'OTA', productCategory: 'IR', product: 'IRS' }),
    item('T2', 'PT-1', { platform: 'OTC', productCategory: 'CD', product: 'IRS' }),
    item('T3', 'PT-1', { platform: 'OTA', productCategory: 'IR', product: 'IRS' }),
  ];
  const out = platformGroupConflicts(items);
  assert.equal(out.length, 1);
  assert.equal(out[0].pid, 'PT-1');
  assert.equal(out[0].items, 3, '组内 item 数');
  assert.deepEqual(out[0].conflicts, [
    { key: 'platform', values: ['OTA', 'OTC'] },
    { key: 'category', values: ['CD', 'IR'] },
  ], '只列真正冲突的维度，取值去重并排序');
});

test('platformGroupConflicts：单条 item / 没有平台 Trade ID 的 item 不算冲突', () => {
  assert.deepEqual(platformGroupConflicts([item('T1', 'PT-1', { platform: 'A' })]), [], '单条不成组');
  assert.deepEqual(platformGroupConflicts([
    item('T1', '', { platform: 'A' }), item('T2', '', { platform: 'B' }),
  ]), [], '无平台 Trade ID 的 item 各自成组，互不比较');
  assert.deepEqual(platformGroupConflicts(null), [], '空输入安全');
  // 缺失属性按空串参与比较（'' vs 'IR' 也算不一致）
  const missing = platformGroupConflicts([
    item('T1', 'PT-9', { platform: 'A', product: 'IRS' }),
    item('T2', 'PT-9', { platform: 'A' }),
  ]);
  assert.deepEqual(missing[0].conflicts, [{ key: 'product', values: ['', 'IRS'] }]);
});

test('platformGroupConflicts：结果按 pid 升序，便于提示里稳定展示', () => {
  const out = platformGroupConflicts([
    item('T1', 'PT-B', { platform: 'A' }), item('T2', 'PT-B', { platform: 'B' }),
    item('T3', 'PT-A', { platform: 'A' }), item('T4', 'PT-A', { platform: 'B' }),
  ]);
  assert.deepEqual(out.map((c) => c.pid), ['PT-A', 'PT-B']);
});

/* ---------------- 2. core：组级通过 / 失败 ---------------- */

test('healthGroupsPure：组级通过/失败按「任一字段失败即失败」统计', () => {
  const groups = healthGroupsPure([
    { id: 'T1', pid: 'PT-1', failed: 0, total: 10 },
    { id: 'T2', pid: 'PT-1', failed: 3, total: 20 },
    { id: 'T3', pid: 'PT-2', failed: 0, total: 5 },
  ]);
  const g1 = groups.find((g) => g.id === 'PT-1');
  assert.deepEqual([g1.items, g1.passItems, g1.failItems], [2, 1, 1], '一条失败即整组失败');
  assert.deepEqual([g1.total, g1.failed, g1.passed], [30, 3, 27], '字段级口径保持不变');
  const g2 = groups.find((g) => g.id === 'PT-2');
  assert.deepEqual([g2.items, g2.passItems, g2.failItems], [1, 1, 0]);
  // 不变量：组内 item 数 = 通过 item + 失败 item
  groups.forEach((g) => assert.equal(g.passItems + g.failItems, g.items, '组级计数必须自洽'));
});

/* ---------------- 3. app：platforms 口径的总计 / 图表 / 卡片 ---------------- */

test('healthTotals：platforms 模式下按平台 Trade ID 组计数', () => {
  const src = bodyOf('function healthTotals(h)');
  const fn = new Function('healthPerItemMode', 'healthPlatformMode', 'ratePct',
    src + '\nreturn healthTotals;')(() => true, () => true, (p, t) => (t ? (p / t) * 100 : 0));
  const h = {
    total: 0, passed: 0, failed: 0,
    perItem: [
      { id: 'T1', pid: 'PT-1', failed: 0, total: 10 },
      { id: 'T2', pid: 'PT-1', failed: 2, total: 20 }, // 同组：整组失败
      { id: 'T3', pid: 'PT-2', failed: 0, total: 5 },
      { id: 'T4', pid: '', failed: 1, total: 1 },     // 无平台 Trade ID：自成一组
      { id: 'T5', pid: 'PT-3', failed: 0, total: 0 }, // 作用域内没有字段：不计
    ],
  };
  const t = fn(h);
  assert.equal(t.unit, 'platforms');
  assert.equal(t.total, 3, 'PT-1 / PT-2 / T4 三组');
  assert.equal(t.failed, 2, 'PT-1 与 T4 失败');
  assert.equal(t.passed, 1);
  assert.equal(Math.round(t.pct), 33);
});

test('healthTotals：fields / items 分支保持不变（未被 platforms 改坏）', () => {
  const src = bodyOf('function healthTotals(h)');
  const mk = (itemMode, platMode) => new Function('healthPerItemMode', 'healthPlatformMode', 'ratePct',
    src + '\nreturn healthTotals;')(() => itemMode, () => platMode, (p, t) => (t ? (p / t) * 100 : 0));
  const h = { total: 100, passed: 90, failed: 10, perItem: [{ id: 'T1', pid: 'PT-1', failed: 10, total: 100 }] };
  assert.deepEqual(mk(false, false)(h), { total: 100, passed: 90, failed: 10, pct: 90, unit: 'fields' });
  assert.deepEqual(mk(true, false)(h), { total: 1, passed: 0, failed: 1, pct: 0, unit: 'items' });
});

test('healthGroupStats：platforms 模式下同一平台 Trade ID 在同一维度只算一次', () => {
  const group = bodyOf('function healthGroupStats(h, channel, keyOf, mode, sources)');
  assert.match(group, /const itemMode = mode === 'items' \|\| mode === 'platforms';/, '两种组级口径共用去重逻辑');
  assert.match(group, /const id = byPid\s*\r?\n\s*\? \(it\.platformOriTradeId \|\| it\.tradeId \|\| \('#' \+ idx\)\)/, 'platforms 用平台 Trade ID 作去重键');
  // 行为：同一 pid 的两条 item（其中一条失败）在渠道维度里只算 1 项，且记为失败
  const fn = new Function('itemEnabled', group + '\nreturn healthGroupStats;');
  // 依赖的辅助函数太多，这里只做源码级校验；行为由 healthTotals / healthGroupsPure 覆盖
  assert.equal(typeof fn, 'function', '函数体可被解析');
});

test('卡片：platforms 模式换成「Item 数(平台) / 通过 Item(平台)」，不显示字段总数', () => {
  const paint = bodyOf('function paintHealthBody(h)');
  assert.match(paint, /totals\.unit === 'platforms'/, '按口径分支');
  assert.match(paint, /card\(t\('healthPlatformItems'\), unitCount\)/, '第一张卡 = Item 数(平台)，取参与统计的组数');
  assert.match(paint, /card\(t\('healthPlatformItemsPassed'\), totals\.passed, 'ok'\)/, '第二张卡 = 通过 Item(平台)');
  // 文案本身就是这两个词（与截图里用户要求的写法一致）
  LANGS.forEach((lang) => {
    assert.ok(/平台\)$|platform\)$/.test(I18N[lang].healthPlatformItems), lang + '.healthPlatformItems 应带 (平台) 后缀');
    assert.ok(/平台\)$|platform\)$/.test(I18N[lang].healthPlatformItemsPassed), lang + '.healthPlatformItemsPassed 应带 (平台) 后缀');
  });
  assert.equal(I18N['zh-CN'].healthPlatformItems, 'Item 数(平台)');
  assert.equal(I18N['zh-CN'].healthPlatformItemsPassed, '通过 Item(平台)');
  // 警告 / 错误卡不随口径变（简单求和口径，与主界面数字一致）；标签不改编，单位差异放在 hover 说明里
  assert.match(paint, /warningsEnabled\(\) \? card\(t\('warnings'\), h\.warnings, 'warn', t\('healthMsgCountTip'\)\)/, '警告卡照旧 + hover 说明');
  assert.match(paint, /card\(t\('errors'\), h\.errors, 'bad', t\('healthMsgCountTip'\)\)/, '错误卡照旧 + hover 说明');
});

/* ---------------- 4. 列表 2：组级两列 ---------------- */

test('列表 2：表头为 Item 数 | 通过 Item 数 | 失败 Item 数 | 字段总数 | 通过字段数 | 失败字段数 | 通过率 | 分布', () => {
  const table = APP.slice(APP.indexOf('function renderHealthPerItem2('), APP.indexOf("/* ---------- 健康总览进度条"));
  const head = table.slice(table.indexOf('<table class="hp-table"><thead><tr>'), table.indexOf('</tr></thead>'));
  const order = ['healthColItems', 'healthColPassItems', 'healthColFailItems', 'fieldsTotal', 'healthColPassFields', 'healthColFailFields', 'passRate', 'healthColDist'];
  let last = -1;
  order.forEach((k) => {
    const at = head.indexOf(k);
    assert.ok(at > last, '表头顺序不对：' + k);
    last = at;
  });
  assert.match(table, /g\.passItems/, '组级通过数');
  assert.match(table, /g\.failItems/, '组级失败数');
  assert.match(table, /colspan="9"/, '空结果时的跨列数');
});

test('列表 2：组级两列可排序，默认仍按失败字段数降序', () => {
  assert.match(APP, /items2: \{ key: 'failedFields', dir: -1 \}/, '默认排序列（行为与改版前一致）');
  ['passItems', 'failItems', 'passedFields', 'failedFields'].forEach((k) => {
    assert.match(APP, new RegExp('HEALTH_SORT_NUM_KEYS = \\{[^}]*' + k + ': 1'), k + ' 应为数值列');
  });
  assert.match(APP, /if \(key === 'passedFields'\) return row\.passed;/, '通过字段数取行上的 passed');
  assert.match(APP, /if \(key === 'failedFields'\) return row\.failed;/, '失败字段数取行上的 failed');
});

/* ---------------- 5. 提示条：可关闭 / 不可关闭 ---------------- */

test('提示条：未比较与文件未加载可临时关闭，冲突/错误条不给 ✕', () => {
  const paint = bodyOf('function paintHealthBody(h)');
  assert.match(paint, /healthNoticeHTML\('miss', t\('healthUnloadedWarn'\)\.replace\('\{n\}', String\(unloadedN\)\), 'miss'\)/, '文件未加载可关闭');
  assert.match(paint, /healthNoticeHTML\('skip', t\(MULTI_SCOPE \? 'mbSkippedItems' : 'healthSkippedAlert'\)\.replace\('\{n\}', String\(skippedN\)\), 'skip'\)/, '未比较可关闭');
  assert.match(paint, /HEALTH_CONFLICTS\.length \? healthNoticeHTML\('err', healthConflictText\(HEALTH_CONFLICTS\)\) : ''/, '冲突条不可关闭');

  const notice = bodyOf('function healthNoticeHTML(kind, text, dismissKey)');
  assert.match(notice, /if \(dismissKey && HEALTH_NOTICE_OFF\[dismissKey\]\) return '';/, '关闭后本节不再渲染');
  assert.match(notice, /data-hdismiss="' \+ dismissKey \+ '"/, '带关闭按钮标记');
  assert.match(notice, /aria-label="' \+ esc\(t\('healthNoticeClose'\)\) \+ '"/, '关闭按钮有 aria-label');
  assert.equal(/health-err/.test(notice), true, '错误/阻断用 fail 色系');

  // 点击 ✕：只置标记 + 重绘，不重新统计
  const open = bodyOf('async function openHealthOverview()');
  assert.match(open, /const dn = e\.target\.closest\('\[data-hdismiss\]'\);[\s\S]{0,140}HEALTH_NOTICE_OFF\[dn\.getAttribute\('data-hdismiss'\)\] = true;[\s\S]{0,60}repaintHealthFromCache\(\);/, '只影响本轮显示');
  assert.match(open, /HEALTH_NOTICE_OFF = \{\};/, '重新打开健康总览后重新提示');

  assert.match(HTML, /\.health-miss \.hn-close, \.health-skip \.hn-close \{/, '关闭按钮样式');
  assert.match(HTML, /\.health-miss\.health-err \{/, '错误/阻断配色');
});

/* ---------------- 6. 阻断：冲突时不统计 ---------------- */

test('阻断：platforms 模式遇到属性冲突时先提示、直接返回（不进行统计）', () => {
  const render = bodyOf('async function renderHealthBody(date, channel)');
  const blockAt = render.indexOf('if (HEALTH_CONFLICTS.length && healthPlatformMode())');
  const computeAt = render.indexOf('computeHealthWorker(');
  assert.ok(blockAt !== -1, '应有阻断分支');
  assert.ok(computeAt > blockAt, '阻断必须在统计之前');
  const blockSrc = render.slice(blockAt, computeAt);
  assert.match(blockSrc, /paintHealthEmpty\(healthNoticeHTML\('err', healthConflictText\(HEALTH_CONFLICTS\)\)\)/, '提示条 + 空态');
  assert.match(blockSrc, /return;/, '直接返回，不继续统计');
  // 预校验本身：在阻断分支之前用「空计划」跑一遍拿 item 清单
  const preSrc = render.slice(render.indexOf('computeHealthPure(healthScopeItems()'), blockAt);
  assert.match(preSrc, /platformGroupConflicts\(scopeItems\)/, '先算冲突清单');
  assert.match(preSrc, /\{ fields: false, perItem: false, counts: false, agg: false \}/, '空计划：不过字段、不看消息');
  // 其它口径：只提示，继续统计
  assert.match(render, /HEALTH_CONFLICTS = platformGroupConflicts\(scopeItems\);/, '冲突清单在统计前算好供重绘使用');
});

test('空态：提示条下方各统计区为空，页签计数恒 0', () => {
  const empty = bodyOf('function paintHealthEmpty(noticeHTML)');
  assert.match(empty, /healthTabsHTML\(\{ errAgg: \{\}, warnAgg: \{\}, perItem: \[\] \}, \[\]\)/, '页签照旧但计数为 0');
  assert.match(empty, /t\('healthStatsAborted'\)/, '空态文案');
  assert.match(empty, /HEALTH_CACHE = null;/, '错误/阻断结果不进缓存');
  // 统计出错同样走这套展示（不再只塞一句错误文本）
  const render = bodyOf('async function renderHealthBody(date, channel)');
  assert.match(render, /paintHealthEmpty\(healthNoticeHTML\('err', t\('healthStatsError'\)\.replace\('\{msg\}', String\(\(e && e\.message\) \|\| e\)\)\)\)/, 'catch 走同一套');
  // 统计中途出错的处理顺序：先丢弃过期结果 → 收起进度遮罩（同时解除整窗锁）→ 再画空态。
  // 顺序反了的话遮罩会一直盖住错误提示，整窗也一直处于锁定状态，用户连关都关不掉。
  const showIdx = render.indexOf('const run = healthProgressShow();');
  const errCatch = render.indexOf('catch (e)', showIdx);
  const staleIdx = render.indexOf('if (seq !== HEALTH_RENDER_SEQ) return;', errCatch);
  const failIdx = render.indexOf('healthProgressFail();', errCatch);
  const emptyIdx = render.indexOf('paintHealthEmpty(', errCatch);
  assert.ok(showIdx > 0 && errCatch > showIdx, '统计调用应包在 try/catch 里');
  assert.ok(staleIdx > errCatch && staleIdx < failIdx, '过期统计的错误直接丢弃，不要动当前这轮的面板');
  assert.ok(failIdx > staleIdx && emptyIdx > failIdx, '出错时先收起遮罩再画空态');
});

/* ---------------- 7. 选项 / 配置 / 文案 ---------------- */

test('统计选项：三个模式单选，文案按要求改名', () => {
  const form = bodyOf('function healthOptsFormHTML(opts)');
  ['fields', 'items', 'platforms'].forEach((v) => {
    assert.match(form, new RegExp('name="healthStatMode" value="' + v + '"'), '单选：' + v);
  });
  assert.match(form, /t\('healthModePlatforms'\)/, '平台模式标签');
  assert.equal(I18N['zh-CN'].healthModeItems, '按 Item Id 统计', '原「按 item 统计」改名');
  assert.equal(I18N['zh-CN'].healthModePlatforms, '按 Item Id(平台) 统计');
  // 明细表里的列名统一叫「平台 Item Id」（搜索框 / 空态 / 选项提示同步）
  assert.equal(I18N['zh-CN'].healthColPlatformTrade, '平台 Item Id');
  assert.match(I18N['zh-CN'].healthItem2Search, /平台 Item Id/);
  assert.match(I18N['zh-CN'].healthItem2NoMatch, /平台 Item Id/);
  assert.match(I18N['zh-CN'].healthPerItem2Tip, /平台 Item Id/);
  // 健康总览内不再出现「平台 Trade ID」这种旧叫法（主界面侧栏 / item 信息里的叫法不动）
  const healthStrings = Object.keys(I18N['zh-CN']).filter((k) => k.indexOf('health') === 0).map((k) => I18N['zh-CN'][k]).join('\n');
  assert.equal(/平台 Trade ID/.test(healthStrings), false, '健康总览文案里不再出现「平台 Trade ID」');
  const apply = bodyOf('function applyHealthOptsChange(opts, el)');
  assert.match(apply, /el\.value === 'platforms' \? 'platforms' : 'fields'/, '接受第三个取值，非法值回落 fields');
  assert.match(APP, /if \(raw\.mode === 'fields' \|\| raw\.mode === 'items' \|\| raw\.mode === 'platforms'\)/, 'localStorage / 配置同规则');
});

test('配置契约：schema 允许 platforms，四份配置默认都是 fields（可在统计选项里切到平台口径）', () => {
  assert.deepEqual(SCHEMA.properties.healthOptions.properties.mode.enum, ['fields', 'items', 'platforms']);
  CONFIG_FILES.forEach((f) => {
    const cfg = JSON.parse(read(path.join(SRC_DIR, f)));
    assert.equal(cfg.healthOptions.mode, 'fields', f + ' 默认统计方式应为按 fields 统计');
  });
});

test('文案：新增键三语齐备且占位符一致', () => {
  const need = ['healthNoticeClose', 'healthModePlatforms', 'healthPlatformItems', 'healthPlatformItemsPassed',
    'healthColGroupPassTip', 'healthColGroupFailTip', 'healthColPassFields', 'healthColFailFields',
    'healthStatsAborted', 'healthStatsError', 'healthPidConflictBlocked', 'healthPidConflictWarn',
    'healthPidConflictMore', 'healthDimEmpty'];
  LANGS.forEach((lang) => {
    need.forEach((k) => assert.ok(I18N[lang][k], lang + '.' + k + ' 缺失'));
    ['healthPidConflictBlocked', 'healthPidConflictWarn'].forEach((k) => {
      assert.match(I18N[lang][k], /\{n\}/, lang + '.' + k + ' 需要 {n}');
      assert.match(I18N[lang][k], /\{detail\}/, lang + '.' + k + ' 需要 {detail}');
    });
    assert.match(I18N[lang].healthStatsError, /\{msg\}/, lang + '.healthStatsError 需要 {msg}');
    assert.match(I18N[lang].healthPidConflictMore, /\{n\}/, lang + '.healthPidConflictMore 需要 {n}');
  });
});
