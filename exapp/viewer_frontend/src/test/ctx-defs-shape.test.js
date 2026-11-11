// ctxKey 声明表 / 命中摘要的形态归一化回归测试（新契约第 1 步）。
//
// 背景：同一 dataset 内可能出现 **ctxKey 名相同、id 不同** 的情况，对象键会把后者覆盖掉，
// 因此 `usedCtxKeyDefs` 与 `item.ctxDtls` 改为数组形态，并保留对旧对象形态的读取兼容。
//
//   旧（对象）：usedCtxKeyDefs = { <ctxKey>: { id, type, rules, def } }、item.ctxDtls = { <ctxKey>: { hits } }
//   新（数组）：usedCtxKeyDefs = [ { name, id, type, rules, def } ]、item.ctxDtls = [ { id, hits } ]
//
// 本文件只测「归一化」这一层：结构问题进 errors、业务策略留给 validate.js、
// id 一律 number（读端容忍数字字符串）、绝不解祈 ctxRaw。
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCtxKeyDefs, normalizeCtxDtls } from '../public/core.js';

const OBJECT_DECL = {
  'hktr.ctx.default': { id: 1, type: 'builtin', rules: ['fmd'], def: 'HKTR 默认上下文' },
  'hktr.ctx.val.v2': { id: 8, type: 'user', rules: ['vdt', 'fmd'], def: '终值校验 v2' },
};

const ARRAY_DECL = [
  { name: 'hktr.ctx.default', id: 1, type: 'builtin', rules: ['fmd'], def: 'HKTR 默认上下文' },
  { name: 'hktr.ctx.val.v2', id: 8, type: 'user', rules: ['vdt', 'fmd'], def: '终值校验 v2' },
];

/* ---------------- 声明表：两形态归一化到同一结果 ---------------- */

test('标准声明表：对象形态与数组形态归一化结果一致', () => {
  const a = normalizeCtxKeyDefs(OBJECT_DECL);
  const b = normalizeCtxKeyDefs(ARRAY_DECL);
  assert.equal(a.form, 'object');
  assert.equal(b.form, 'array');
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);

  const slim = (x) => x.list.map((e) => ({ name: e.name, id: e.id, type: e.type, rules: e.rules, def: e.def }));
  assert.deepEqual(slim(b), slim(a));
  assert.deepEqual(slim(a), [
    { name: 'hktr.ctx.default', id: 1, type: 'builtin', rules: ['fmd'], def: 'HKTR 默认上下文' },
    // rules 按 fmd / cvt / vdt 规范顺序输出
    { name: 'hktr.ctx.val.v2', id: 8, type: 'user', rules: ['fmd', 'vdt'], def: '终值校验 v2' },
  ]);
  // byId / byName 双向索引
  assert.equal(a.byId[1].name, 'hktr.ctx.default');
  assert.equal(a.byId[8].type, 'user');
  assert.equal(a.byName['hktr.ctx.val.v2'].length, 1);
  assert.deepEqual(a.duplicateNames, []);
});

test('label：对象形态用 usedCtxKeyDefs.<name>，数组形态用 usedCtxKeyDefs[i]（校验文案不变）', () => {
  assert.deepEqual(normalizeCtxKeyDefs(OBJECT_DECL).list.map((e) => e.label), [
    'usedCtxKeyDefs.hktr.ctx.default',
    'usedCtxKeyDefs.hktr.ctx.val.v2',
  ]);
  assert.deepEqual(normalizeCtxKeyDefs(ARRAY_DECL).list.map((e) => e.label), [
    'usedCtxKeyDefs[0]',
    'usedCtxKeyDefs[1]',
  ]);
});

test('同名不同 id：数组形态允许，对象形态物理上无法表达（这是本次改造的根因）', () => {
  const dup = [
    { name: 'dup.ctx', id: 11, type: 'builtin', rules: ['fmd'], def: 'A 渠道的同名上下文' },
    { name: 'dup.ctx', id: 12, type: 'user', rules: ['cvt'], def: 'B 渠道的同名上下文' },
  ];
  const r = normalizeCtxKeyDefs(dup);
  assert.deepEqual(r.errors, [], '同 name 不同 id 是合法组合');
  assert.equal(r.list.length, 2, '两条都要保留（对象形态会丢一条）');
  assert.deepEqual(r.duplicateNames, ['dup.ctx']);
  assert.equal(r.byName['dup.ctx'].length, 2);
  assert.equal(r.byId[11].def, 'A 渠道的同名上下文');
  assert.equal(r.byId[12].def, 'B 渠道的同名上下文');
});

test('id 冲突：重复 id 与重复 (name,id) 都进 errors', () => {
  const dupId = normalizeCtxKeyDefs([
    { name: 'a', id: 1, type: 'builtin', rules: ['fmd'] },
    { name: 'b', id: 1, type: 'builtin', rules: ['fmd'] },
  ]);
  assert.ok(dupId.errors.some((e) => e.includes('的 id 与 usedCtxKeyDefs[0] 重复：1')), JSON.stringify(dupId.errors));

  const dupPair = normalizeCtxKeyDefs([
    { name: 'a', id: 1, type: 'builtin', rules: ['fmd'] },
    { name: 'a', id: 2, type: 'builtin', rules: ['fmd'] },
    { name: 'a', id: 1, type: 'builtin', rules: ['fmd'] },
  ]);
  assert.ok(dupPair.errors.some((e) => e.includes('(name, id) 重复：a/1')), JSON.stringify(dupPair.errors));
});

test('结构错误：缺 name / 缺 id / 条目非对象 / 整体类型非法', () => {
  const noName = normalizeCtxKeyDefs([{ id: 1, type: 'builtin', rules: ['fmd'] }]);
  assert.ok(noName.errors.some((e) => e.includes('usedCtxKeyDefs[0] 缺少 name')), JSON.stringify(noName.errors));

  [0, -1, 1.5, 'abc', null].forEach((bad) => {
    const r = normalizeCtxKeyDefs([{ name: 'x', id: bad, type: 'builtin', rules: ['fmd'] }]);
    assert.ok(r.errors.some((e) => e.includes('缺少正整数 id')), 'id=' + String(bad) + ' → ' + JSON.stringify(r.errors));
  });

  const notObj = normalizeCtxKeyDefs([[], null]);
  assert.equal(notObj.errors.filter((e) => e.includes('必须是对象')).length, 2);

  const bad = normalizeCtxKeyDefs('nope');
  assert.equal(bad.form, 'invalid');
  assert.equal(bad.list.length, 0);
  assert.ok(bad.errors[0].includes('必须是对象（旧版：<ctxKey> -> 定义）或数组'));

  assert.deepEqual(normalizeCtxKeyDefs(undefined), { form: 'none', list: [], byId: {}, byName: {}, duplicateNames: [], errors: [] });
  assert.deepEqual(normalizeCtxKeyDefs(null).errors, []);
});

test('id 读端容忍数字字符串（写端仍只写 number）', () => {
  const r = normalizeCtxKeyDefs([{ name: 'x', id: '7', type: 'builtin', rules: ['fmd'] }]);
  assert.deepEqual(r.errors, []);
  assert.equal(r.byId[7].name, 'x', '"7" 应归一为数字 7');
  assert.equal(typeof r.list[0].id, 'number');
});

/* ---------------- 命中摘要：两形态归一化 ---------------- */

const REG = normalizeCtxKeyDefs(ARRAY_DECL);

test('ctxDtls 数组形态：按 id 从声明表补齐 name / type / rules / def', () => {
  const r = normalizeCtxDtls([{ id: 1, hits: '命中 3 个映射条目' }], REG);
  assert.equal(r.form, 'array');
  assert.deepEqual(r.errors, []);
  const e = r.list[0];
  assert.equal(e.id, 1);
  assert.equal(e.name, 'hktr.ctx.default', '文件里不写 name，靠声明表补');
  assert.equal(e.hits, '命中 3 个映射条目');
  assert.equal(e.type, 'builtin');
  assert.deepEqual(e.rules, ['fmd']);
  assert.equal(e.def, 'HKTR 默认上下文');
  assert.equal(e.label, 'ctxDtls[0]');
});

test('ctxDtls 对象形态（旧版）：按 name 解析，label 保持 ctxDtls.<name>', () => {
  const r = normalizeCtxDtls({ 'hktr.ctx.val.v2': { hits: '命中 2 个校验规则' } }, REG);
  assert.equal(r.form, 'object');
  assert.deepEqual(r.errors, []);
  assert.equal(r.list[0].name, 'hktr.ctx.val.v2');
  assert.equal(r.list[0].id, 8);
  assert.equal(r.list[0].hits, '命中 2 个校验规则');
  assert.equal(r.list[0].label, 'ctxDtls.hktr.ctx.val.v2');
});

test('ctxDtls 条目自带定义（hoist 之前的旧形态）优先于声明表', () => {
  const r = normalizeCtxDtls({
    'hktr.ctx.default': { id: 1, type: 'user', rules: ['cvt'], def: 'item 内联定义', hits: 'h' },
  }, REG);
  assert.deepEqual(r.errors, []);
  assert.equal(r.list[0].type, 'user');
  assert.deepEqual(r.list[0].rules, ['cvt']);
  assert.equal(r.list[0].def, 'item 内联定义');
});

test('同名不同 id：数组形态的 item 可以同时命中两条（对象形态做不到）', () => {
  const reg = normalizeCtxKeyDefs([
    { name: 'dup.ctx', id: 11, type: 'builtin', rules: ['fmd'], def: 'A' },
    { name: 'dup.ctx', id: 12, type: 'user', rules: ['cvt'], def: 'B' },
  ]);
  const arr = normalizeCtxDtls([{ id: 11, hits: 'a' }, { id: 12, hits: 'b' }], reg);
  assert.deepEqual(arr.errors, []);
  assert.deepEqual(arr.list.map((e) => [e.name, e.id, e.hits, e.def]), [
    ['dup.ctx', 11, 'a', 'A'],
    ['dup.ctx', 12, 'b', 'B'],
  ]);

  // 旧对象形态无法表达"同名两条"：用名字做键本身就是冲突，必须报错提示改用数组
  const obj = normalizeCtxDtls({ 'dup.ctx': { hits: 'a' } }, reg);
  assert.ok(obj.errors.some((e) => e.includes('必须改用数组形态')), JSON.stringify(obj.errors));
});

test('未声明的引用：数组按 id、对象按 name 分别报错', () => {
  const arr = normalizeCtxDtls([{ id: 99, hits: 'h' }], REG);
  assert.ok(arr.errors.some((e) => e.includes('ctxDtls[0] 的 id 未在 usedCtxKeyDefs 声明表里声明：99')), JSON.stringify(arr.errors));
  assert.equal(arr.list[0].name, '', '解析不到名字时留空，但条目仍保留（不吞数据）');

  const obj = normalizeCtxDtls({ 'nope.ctx': { hits: 'h' } }, REG);
  assert.ok(obj.errors.some((e) => e.includes('ctxDtls.nope.ctx 的 ctxKey 未在顶层 usedCtxKeyDefs 声明表里声明')), JSON.stringify(obj.errors));
});

test('ctxDtls 结构错误与类型非法', () => {
  const badId = normalizeCtxDtls([{ hits: 'h' }, 'x', []], REG);
  assert.ok(badId.errors.some((e) => e.includes('ctxDtls[0] 缺少正整数 id')));
  assert.equal(badId.errors.filter((e) => e.includes('必须是对象')).length, 2);

  const invalid = normalizeCtxDtls(42, REG);
  assert.equal(invalid.form, 'invalid');
  assert.ok(invalid.errors[0].includes('必须是对象（旧版：<ctxKey> -> { hits }）或数组'));

  assert.deepEqual(normalizeCtxDtls(undefined, REG), { form: 'none', list: [], errors: [] });
});

test('ctxDtls 不传声明表时不做声明校验（hydrate 之外的宽松用法）', () => {
  const r = normalizeCtxDtls([{ id: 1, hits: 'h' }], null);
  assert.deepEqual(r.errors, []);
  assert.equal(r.list[0].id, 1);
  assert.equal(r.list[0].name, '');
});

test('ctxDtls id 读端容忍数字字符串', () => {
  const r = normalizeCtxDtls([{ id: '8', hits: 'h' }], REG);
  assert.deepEqual(r.errors, []);
  assert.equal(r.list[0].id, 8);
  assert.equal(r.list[0].name, 'hktr.ctx.val.v2');
});
