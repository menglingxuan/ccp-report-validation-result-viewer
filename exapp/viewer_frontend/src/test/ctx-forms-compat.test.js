// ctxKey 声明表 / item.ctxDtls 的「新旧双形态」兼容回归（**格式版本号不变**，仍为 v4）。
//
//   新形态（写端默认）：usedCtxKeyDefs = [ { name, id, type, rules, def } ]、item.ctxDtls = [ { id, hits } ]
//   旧形态（仍可读）  ：usedCtxKeyDefs = { <ctxKey>: { id, type, rules, def } }、item.ctxDtls = { <ctxKey>: { hits } }
//
// 为什么改成数组：同一个 dataset 内可能出现 **ctxKey 名相同、id 不同** 的情况
// （不同注册表 / 租户带来的同名 ctx），对象键会把后一条整条覆盖掉。
//
// 本文件覆盖「用户要求必须验证」的场景：
//   1. 单文件 / 多文件两种模式，且各自的**旧版本**（落盘样例）仍然可加载 / 可校验；
//   2. 合并（merge-batch）与解耦（splitToFiles）对两种形态都逐字节保留，可往返；
//   3. 同名不同 id 的样例数据（batch-20260818-0900）能正确 hydrate / 展示 / 反向 hoist；
//   4. 形态混用（声明表数组 + item 对象，或反之）在校验器里报错。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDataset } from '../lib/validate.js';
import { mergeBatchDirToSingle, DEFAULT_MANIFEST_NAME } from '../lib/merge-batch.js';
import { splitToFiles, toLegacyCtxForms, buildDataset } from '../lib/sample-data.js';
import { scan } from '../lib/scanner.js';
import {
  hydrateDataset, hydrateItem, hoistRegistries, registriesOf,
  ctxEntriesOf, flatFields, normalizeCtxKeyDefs, normalizeCtxDtls,
} from '../public/core.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(TEST_DIR, '..', 'public');
const BATCHES_DIR = path.join(PUBLIC_DIR, 'batches');

const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const tmpDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-forms-' + tag + '-'));

const LEGACY_SINGLE = path.join(BATCHES_DIR, '2026-08-10', 'batch-20260810-0800');
const LEGACY_MULTI = path.join(BATCHES_DIR, '2026-08-16', 'batch-20260816-1700');
const DUP_BATCH = path.join(BATCHES_DIR, '2026-08-18', 'batch-20260818-0900');
const NEW_SINGLE = path.join(PUBLIC_DIR, 'report-validation-data.json');

/* ---------------- 1. 旧形态落盘样例（单文件 / 多文件） ---------------- */

test('旧形态样例（单文件）：对象形态仍可校验，hydrate 后统一成数组', () => {
  const json = readJSON(path.join(LEGACY_SINGLE, 'report-validation-data.json'));
  assert.equal(Array.isArray(json.usedCtxKeyDefs), false, '旧样例的声明表应是对象形态');
  assert.equal(Array.isArray(json.items[0].ctxDtls), false, '旧样例的 item.ctxDtls 应是对象形态');
  const v = validateDataset(json);
  assert.equal(v.ok, true, JSON.stringify(v.errors));

  const hydrated = hydrateDataset(json);
  const it = hydrated.items[0];
  assert.ok(Array.isArray(it.ctxDtls), 'hydrate 后 item.ctxDtls 统一为数组');
  const e = it.ctxDtls[0];
  assert.equal(typeof e.name, 'string');
  assert.ok(Number.isInteger(e.id) && e.id > 0, '名称 / id 由声明表按名补回');
  assert.equal(e.display, e.name, '名称不重复时 display 就是名称');
  assert.ok(it.ctxDtls.every((d) => typeof d.hits === 'string' || d.hits === undefined));
  // flatFields 的「命中Ctx」列仍能按 id 还原成可读名称（Worker 只拿 items，名称必须已在 item 内）。
  const rows = flatFields(it);
  assert.ok(rows.length > 0);
  assert.ok(rows.some((r) => r.ctxKeys.length > 0), '字段行的 ctxKeys 应能解析出名称');
});

test('旧形态样例（多文件）：清单 + item 文件都是对象形态，合并为单文件后仍然合法', () => {
  const manifest = readJSON(path.join(LEGACY_MULTI, 'report-validation-data.json'));
  assert.equal(manifest.mode, 'multi');
  assert.equal(Array.isArray(manifest.usedCtxKeyDefs), false, '旧清单的声明表应是对象形态');
  const decl = normalizeCtxKeyDefs(manifest.usedCtxKeyDefs);
  assert.equal(decl.form, 'object');
  assert.ok(decl.list.length > 0);
  const firstItem = readJSON(path.join(LEGACY_MULTI, manifest.items[0].file));
  assert.equal(Array.isArray(firstItem.ctxDtls), false, '旧 item 文件的 ctxDtls 应是对象形态');

  const dir = tmpDir('legacy-merge');
  try {
    const copy = path.join(dir, 'batch');
    fs.cpSync(LEGACY_MULTI, copy, { recursive: true });
    const res = mergeBatchDirToSingle(copy, { backup: false });
    assert.equal(res.ok, true, res.error);
    const merged = readJSON(path.join(copy, DEFAULT_MANIFEST_NAME));
    assert.equal(merged.mode, 'single');
    // 合并是「原样搬运」：旧形态不应被悄悄升级成新形态。
    assert.equal(Array.isArray(merged.usedCtxKeyDefs), false, '合并结果保持对象形态');
    assert.equal(Array.isArray(merged.items[0].ctxDtls), false, '合并结果 item 保持对象形态');
    assert.equal(validateDataset(merged).ok, true, JSON.stringify(validateDataset(merged).errors));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- 2. 新形态落盘样例 ---------------- */

test('新形态样例（单文件）：声明表 / item.ctxDtls 都是数组，且引用都能按 id 解析', () => {
  const json = readJSON(NEW_SINGLE);
  assert.ok(Array.isArray(json.usedCtxKeyDefs) && json.usedCtxKeyDefs.length > 0, '声明表应为数组');
  json.usedCtxKeyDefs.forEach((d) => {
    assert.ok(d.name, '声明表条目必须有 name');
    assert.ok(Number.isInteger(d.id) && d.id > 0, '声明表条目必须有正整数 id');
    assert.equal('hits' in d, false, 'hits 属于 item');
  });
  const ids = new Set(json.usedCtxKeyDefs.map((d) => d.id));
  json.items.forEach((it) => {
    assert.ok(Array.isArray(it.ctxDtls), it.tradeId + ' ctxDtls 应为数组');
    it.ctxDtls.forEach((d) => {
      assert.ok(ids.has(d.id), it.tradeId + ' 的 ctx id 必须已声明：' + d.id);
      assert.equal(Object.keys(d).sort().join('/'), 'hits/id', '只写 id + hits');
    });
  });
  const v = validateDataset(json);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
});

test('解耦 / 合并往返：新形态单文件 -> 多文件 -> 单文件，逐字节一致', () => {
  const orig = readJSON(NEW_SINGLE);
  const dir = tmpDir('roundtrip-new');
  try {
    splitToFiles(orig, dir);
    const manifest = readJSON(path.join(dir, DEFAULT_MANIFEST_NAME));
    assert.equal(manifest.mode, 'multi');
    assert.ok(Array.isArray(manifest.usedCtxKeyDefs), '清单保留数组形态声明表');
    const firstFile = readJSON(path.join(dir, manifest.items[0].file));
    assert.ok(Array.isArray(firstFile.ctxDtls), 'item 文件保留数组形态 ctxDtls');

    const res = mergeBatchDirToSingle(dir, { backup: false });
    assert.equal(res.ok, true, res.error);
    const merged = readJSON(path.join(dir, DEFAULT_MANIFEST_NAME));
    assert.equal(merged.mode, 'single');
    assert.deepEqual(merged.usedCtxKeyDefs, orig.usedCtxKeyDefs, '声明表原样往返');
    assert.deepEqual(merged.items, orig.items, 'items 原样往返（含 ctxDtls / metaCtxs）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('解耦 / 合并往返：旧形态单文件 -> 多文件 -> 单文件，仍是旧形态且逐字节一致', () => {
  const orig = readJSON(path.join(LEGACY_SINGLE, 'report-validation-data.json'));
  const dir = tmpDir('roundtrip-legacy');
  try {
    splitToFiles(orig, dir);
    const manifest = readJSON(path.join(dir, DEFAULT_MANIFEST_NAME));
    assert.equal(Array.isArray(manifest.usedCtxKeyDefs), false, '旧形态声明表原样进入清单');
    const firstFile = readJSON(path.join(dir, manifest.items[0].file));
    assert.equal(Array.isArray(firstFile.ctxDtls), false, '旧形态 ctxDtls 原样进入 item 文件');

    const res = mergeBatchDirToSingle(dir, { backup: false });
    assert.equal(res.ok, true, res.error);
    const merged = readJSON(path.join(dir, DEFAULT_MANIFEST_NAME));
    assert.deepEqual(merged.usedCtxKeyDefs, orig.usedCtxKeyDefs);
    assert.deepEqual(merged.items, orig.items);
    assert.equal(validateDataset(merged).ok, true, JSON.stringify(validateDataset(merged).errors));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- 3. 同名不同 id 的样例数据 ---------------- */

test('同名不同 id 样例：声明表有重名条目，item 能同时引用两条，hydrate 后用 display 区分', () => {
  const json = readJSON(path.join(DUP_BATCH, 'report-validation-data.json'));
  const v = validateDataset(json);
  assert.equal(v.ok, true, JSON.stringify(v.errors));

  const reg = normalizeCtxKeyDefs(json.usedCtxKeyDefs);
  assert.ok(reg.duplicateNames.length > 0, '样例应包含重名 ctxKey：' + JSON.stringify(reg.duplicateNames));
  const name = reg.duplicateNames[0];
  const entries = reg.byName[name];
  assert.equal(entries.length, 2, '重名应保留两条（对象形态会只剩一条）');
  assert.notEqual(entries[0].id, entries[1].id, '重名条目的 id 必须不同');
  assert.notEqual(entries[0].display, entries[1].display, 'display 带 #id，界面可区分');

  // 有 item 同时命中这两条（同一个 ctxKey 名、不同 id）。
  const both = json.items.find((it) => {
    const ids = it.ctxDtls.map((d) => d.id);
    return ids.indexOf(entries[0].id) !== -1 && ids.indexOf(entries[1].id) !== -1;
  });
  assert.ok(both, '应存在同时引用两条同名 ctxKey 的 item');

  // hydrate：两条都在，display 都带 #id（否则界面上两个标签长得一模一样），hits 各自独立。
  const hydrated = hydrateDataset(json);
  const hit = hydrated.items.find((it) => it.tradeId === both.tradeId);
  const same = hit.ctxDtls.filter((d) => d.name === name);
  assert.equal(same.length, 2, 'hydrate 后同名两条都要保留');
  assert.deepEqual(same.map((d) => d.display).sort(), [name + '#' + same[0].id, name + '#' + same[1].id].sort(),
    '重名时 display 一律带 #id，界面可区分');
  assert.notEqual(same[0].display, same[1].display);

  // flatFields / 搜索列：display 进 ctxKeys（搜索仍能按名称命中）。
  const rows = flatFields(hit);
  const keys = rows.flatMap((r) => r.ctxKeys);
  assert.ok(keys.indexOf(name + '#' + same[1].id) !== -1, '命中Ctx 列应显示带 #id 的重名条目：' + keys.join(','));

  // 反向 hoist：两条同名条目都要保留（不能塌成一条），且输出仍是数组形态。
  const hoisted = hoistRegistries(hydrated);
  assert.ok(Array.isArray(hoisted.usedCtxKeyDefs));
  assert.equal(hoisted.usedCtxKeyDefs.filter((d) => d.name === name).length, 2, 'hoist 后重名条目仍为两条');
  assert.equal(validateDataset(hoisted).ok, true, JSON.stringify(validateDataset(hoisted).errors));
});

test('旧形态限制：对象形态的 item.ctxDtls 无法表达同名不同 id（校验器要求改用数组）', () => {
  const reg = normalizeCtxKeyDefs([
    { name: 'dup.ctx', id: 1, type: 'builtin', rules: ['fmd'], def: 'A' },
    { name: 'dup.ctx', id: 2, type: 'builtin', rules: ['fmd'], def: 'B' },
  ]);
  const r = normalizeCtxDtls({ 'dup.ctx': { hits: 'h' } }, reg);
  assert.equal(r.form, 'object');
  assert.ok(r.errors.some((e) => e.includes('必须改用数组形态')), JSON.stringify(r.errors));
});

/* ---------------- 4. 形态混用 ---------------- */

test('形态混用：声明表数组 + item 对象（或反之）在校验器里报错', () => {
  const base = () => ({
    mode: 'single',
    reportChannelDefs: [{ id: 1, name: 'HKTR', format: 'xml', fieldDefs: [{ id: '1', name: 'tradeId', userTag: 'contextAssertion', type: 'id' }] }],
    sourceChannelDefs: [{ id: 1, name: '来源渠道 A', format: 'csv' }],
    items: [{
      tradeId: 'T-1',
      channels: [{ id: 1, sources: [{ id: 1, fields: [{ id: '1', result: 'PASSED' }] }] }],
    }],
  });
  const arrDecl = [{ name: 'hktr.ctx.default', id: 1, type: 'builtin', rules: ['fmd'], def: 'D' }];
  const objDecl = { 'hktr.ctx.default': { id: 1, type: 'builtin', rules: ['fmd'], def: 'D' } };

  const a = base();
  a.usedCtxKeyDefs = arrDecl;
  a.items[0].ctxDtls = { 'hktr.ctx.default': { hits: 'h' } };
  const ra = validateDataset(a);
  assert.equal(ra.ok, false);
  assert.ok(ra.errors.some((e) => e.includes('形态不一致')), JSON.stringify(ra.errors));

  const b = base();
  b.usedCtxKeyDefs = objDecl;
  b.items[0].ctxDtls = [{ id: 1, hits: 'h' }];
  const rb = validateDataset(b);
  assert.equal(rb.ok, false);
  assert.ok(rb.errors.some((e) => e.includes('形态不一致')), JSON.stringify(rb.errors));

  // 一致的两种形态都合法（版本号不变，两种都能加载）。
  const okNew = base();
  okNew.usedCtxKeyDefs = arrDecl;
  okNew.items[0].ctxDtls = [{ id: 1, hits: 'h' }];
  assert.equal(validateDataset(okNew).ok, true, JSON.stringify(validateDataset(okNew).errors));

  const okOld = base();
  okOld.usedCtxKeyDefs = objDecl;
  okOld.items[0].ctxDtls = { 'hktr.ctx.default': { hits: 'h' } };
  assert.equal(validateDataset(okOld).ok, true, JSON.stringify(validateDataset(okOld).errors));
});

/* ---------------- 5. 旧数据（只有名称、没有 id）仍可 hoist 成新形态 ---------------- */

test('旧数据 hoist：只有名称的 ctxDtls 会补确定的合成 id，输出数组形态且合法', () => {
  const legacy = {
    mode: 'single',
    items: [{
      tradeId: 'T-1',
      ctxDtls: {
        'a.ctx': { hits: 'h1', type: 'builtin', rules: ['fmd'], def: 'A' },
        'b.ctx': { hits: 'h2', type: 'builtin', rules: ['vdt'], def: 'B' },
      },
      channels: [{
        id: 1, name: 'HKTR', format: 'xml',
        fields: [{ id: '1', name: 'tradeId', userTag: 'contextAssertion', type: 'id' }],
        sources: [{ id: 1, name: '来源渠道 A', fields: [{ id: '1', cmpRight: { metaCtxs: [1, 2] } }] }],
      }],
    }, {
      tradeId: 'T-2',
      ctxDtls: {
        'b.ctx': { hits: 'h2', type: 'builtin', rules: ['vdt'], def: 'B' },
        'a.ctx': { hits: 'h1', type: 'builtin', rules: ['fmd'], def: 'A' },
      },
      channels: [{
        id: 1, name: 'HKTR', format: 'xml',
        fields: [{ id: '1', name: 'tradeId', userTag: 'contextAssertion', type: 'id' }],
        sources: [{ id: 1, name: '来源渠道 A', fields: [{ id: '1', cmpRight: { metaCtxs: [2] } }] }],
      }],
    }],
  };
  const hoisted = hoistRegistries(JSON.parse(JSON.stringify(legacy)));
  assert.ok(Array.isArray(hoisted.usedCtxKeyDefs), 'hoist 输出数组形态');
  assert.deepEqual(hoisted.usedCtxKeyDefs.map((d) => d.name), ['a.ctx', 'b.ctx'], '按首次出现顺序补合成 id');
  assert.deepEqual(hoisted.usedCtxKeyDefs.map((d) => d.id), [1, 2], '同一名称在不同 item 里得到同一个 id');
  assert.deepEqual(hoisted.items[0].ctxDtls, [{ id: 1, hits: 'h1' }, { id: 2, hits: 'h2' }]);
  assert.deepEqual(hoisted.items[1].ctxDtls, [{ id: 1, hits: 'h1' }, { id: 2, hits: 'h2' }], '条目按 id 排序');
  assert.equal(validateDataset(hoisted).ok, true, JSON.stringify(validateDataset(hoisted).errors));
});

/* ---------------- 6. hydrate / hoist 在两种形态上的可逆性 ---------------- */

test('hoist(hydrate(x)) 对两种形态都回到等价结构（ctx 部分）', () => {
  [NEW_SINGLE, path.join(LEGACY_SINGLE, 'report-validation-data.json')].forEach((file) => {
    const orig = readJSON(file);
    const hydrated = hydrateDataset(orig);
    const cached = registriesOf(orig);
    // 逐 item hydrate 与整体 hydrate 结果一致（多文件模式的懒加载路径）。
    const item0 = hydrateItem(orig.items[0], cached);
    assert.deepEqual(item0.ctxDtls, hydrated.items[0].ctxDtls);

    const hoisted = hoistRegistries(JSON.parse(JSON.stringify(hydrated)));
    assert.ok(Array.isArray(hoisted.usedCtxKeyDefs));
    const declNames = hoisted.usedCtxKeyDefs.map((d) => d.name).sort();
    const origNames = (Array.isArray(orig.usedCtxKeyDefs)
      ? orig.usedCtxKeyDefs.map((d) => d.name)
      : Object.keys(orig.usedCtxKeyDefs)).sort();
    assert.deepEqual(declNames, origNames, path.relative(PUBLIC_DIR, file) + ' 的 ctxKey 名称集合应保持不变');
    // item 侧只留 { id, hits }，且与被 hydrate 前一一对应。
    hoisted.items.forEach((it, i) => {
      assert.deepEqual(
        it.ctxDtls.map((d) => d.id).sort((a, b) => a - b),
        ctxEntriesOf(hydrated.items[i]).map((e) => e.id).sort((a, b) => a - b),
      );
    });
  });
});

test('toLegacyCtxForms：新形态 -> 旧形态（同名只保留第一条）', () => {
  const modern = buildDataset({ itemCount: 2, dupCtxNames: true });
  const legacy = toLegacyCtxForms(modern);
  assert.equal(Array.isArray(legacy.usedCtxKeyDefs), false, '降级后是对象形态');
  const modernNames = new Set(modern.usedCtxKeyDefs.map((d) => d.name));
  assert.equal(Object.keys(legacy.usedCtxKeyDefs).length, modernNames.size, '同名只保留一条（对象键的限制）');
  assert.equal(Array.isArray(legacy.items[0].ctxDtls), false);
  assert.equal(validateDataset({ mode: 'single', reportChannelDefs: modern.reportChannelDefs, sourceChannelDefs: modern.sourceChannelDefs, usedCtxKeyDefs: legacy.usedCtxKeyDefs, items: legacy.items }).ok, true);
});

/* ---------------- 7. 扫描 / 索引（任意数据根：共享、`--data-root` 或租户数据根） ---------------- */

test('扫描：一个数据根里同时存在新旧两种形态的批次，都能建索引且无校验错误', async () => {
  const dir = tmpDir('scan-root');
  const basedir = path.join(dir, 'batches');
  const out = path.join(dir, 'batches-index.json');
  try {
    // 故意把两个旧形态批次（单文件 / 多文件）与新形态（含同名不同 id）批次放在同一数据根里：
    // 扫描器只认目录结构，不关心 ctx 形态；租户 / --data-root 模式只是换一个 basedir。
    fs.cpSync(LEGACY_SINGLE, path.join(basedir, '2026-08-10', 'legacy-single'), { recursive: true });
    fs.cpSync(LEGACY_MULTI, path.join(basedir, '2026-08-16', 'legacy-multi'), { recursive: true });
    fs.cpSync(DUP_BATCH, path.join(basedir, '2026-08-18', 'dup-ctx'), { recursive: true });

    const r = await scan({ basedir, out, ignore: [], env: null });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.count, 3, '三个批次都应被发现');
    const bad = r.batches.filter((b) => Array.isArray(b.validationErrors) && b.validationErrors.length);
    assert.deepEqual(bad.map((b) => b.batchId), [], '两种形态都不应产生校验错误：' + JSON.stringify(bad));
    assert.deepEqual(r.batches.map((b) => b.batchId).sort(),
      ['batch-20260810-0800', 'batch-20260816-1700', 'batch-20260818-0900'], 'batchId 取自各自 batch-meta.json');

    // 环境筛选（租户 / 非租户都走同一条路径）不影响 ctx 形态识别。
    const r2 = await scan({ basedir, out, ignore: [], env: 'OTCXXX' });
    assert.equal(r2.count, 3, 'reportEnv 匹配时三个批次都保留');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
