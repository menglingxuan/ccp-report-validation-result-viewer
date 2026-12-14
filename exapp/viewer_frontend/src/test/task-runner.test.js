// 验证任务核心模块单测：配置规范化 / 项目 id 解析 / 命令行拼接 / 执行器状态机。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeTaskConfig, sanitizeTaskConfig, parseProjectIds, isValidProjectId,
  buildTaskArgv, quoteArgv, TaskRunner, TASK_STEPS, formatTaskPath, TASK_OPTION_TYPES, optionsForType,
  launcherKindFor, resolveExecutable, TASK_LAUNCHERS,
} from '../lib/task-runner.js';

const RAW = {
  cli: { command: ['node', 'cli.mjs'], cwd: '', shell: false, timeoutMs: 0 },
  taskTypes: [
    { id: 'download', label: '下载报告', subcommand: ['download'], steps: ['type', 'date', 'env'] },
    { id: 'validate', label: '新的验证', subcommand: ['validate'], steps: ['type', 'date', 'env', 'projects', 'options', 'meta', 'warnings'] },
  ],
  steps: {
    date: { flag: '--date', defaultOffsetDays: -1 },
    env: { flag: '--env', default: 'A', values: [{ id: 'A' }, { id: 'B' }, { id: 'C' }] },
    projects: { flag: '--projects', separator: ',', required: true, maxItems: 3 },
    meta: { name: { flag: '--task-name', maxLength: 20 }, desc: { flag: '--task-desc', maxLength: 50 }, tags: { flag: '--tags', separator: ',' } },
  },
  extraOptions: [
    { id: 'force', label: '跳过校验', args: ['--force'] },
    { id: 'trace', label: '调试日志', args: ['--log-level', 'trace'] },
  ],
  warnings: [{ id: 'w', level: 'warn', text: '生产环境请确认' }],
  limits: { maxOutputBytes: 1024 },
};

const CFG = normalizeTaskConfig(RAW);
const SEL = { typeId: 'validate', date: '2026-12-09', env: 'B', projects: 'P-1,P-2', options: ['trace'], meta: { name: '回归', desc: '', tags: 'a,b' } };

test('normalizeTaskConfig：补默认值 / 丢弃不认识的步骤 / command 支持字符串', () => {
  const c = normalizeTaskConfig({});
  assert.equal(c.enabled, true);
  assert.deepEqual(c.cli.command, []);
  assert.deepEqual(c.taskTypes, []);
  assert.equal(c.steps.date.flag, '--date');
  assert.equal(c.steps.date.joining, '=', '默认用 "=" 拼接（--date=xxx）');
  assert.equal(c.steps.env.joining, '=');
  assert.equal(c.steps.env.required, true, '环境缺省是必填');
  assert.equal(c.steps.env.default, '', '环境缺省没有默认值（不自动预选）');
  assert.equal(c.steps.projects.joining, '=');
  assert.equal(c.steps.meta.name.joining, '=');
  assert.equal(c.steps.meta.desc.joining, '=');
  assert.equal(c.steps.meta.tags.joining, '=');
  assert.equal(c.steps.date.defaultOffsetDays, -1);
  assert.equal(c.steps.projects.required, true);
  assert.equal(c.limits.maxOutputBytes, 5 * 1024 * 1024);

  const single = normalizeTaskConfig({ cli: { command: 'java' } });
  assert.deepEqual(single.cli.command, ['java']);

  const bad = normalizeTaskConfig({ taskTypes: [{ id: 'x', steps: ['type', 'nope', 'warnings'] }] });
  assert.deepEqual(bad.taskTypes[0].steps, ['type', 'warnings'], '不认识的步骤要丢掉');
  assert.deepEqual(bad.taskTypes[0].subcommand, []);
  assert.equal(normalizeTaskConfig({ enabled: false }).enabled, false);
  // 步骤全集稳定（新增步骤要同步改 TASK_STEPS 与文档）
  assert.deepEqual(TASK_STEPS, ['type', 'date', 'env', 'projects', 'options', 'meta', 'warnings']);
});

test('sanitizeTaskConfig：不下发 cli（命令 / 工作目录 / 环境变量）', () => {
  const pub = sanitizeTaskConfig(CFG);
  assert.equal(pub.configured, true);
  assert.equal(pub.cli, undefined, 'cli 不能出现在浏览器侧配置里');
  const json = JSON.stringify(pub);
  assert.equal(/cli\.mjs/.test(json), false, '不应泄露命令入口');
  assert.deepEqual(pub.taskTypes.map((t) => t.id), ['download', 'validate']);
  assert.equal(pub.steps.env.values.length, 3);
  assert.equal(pub.steps.env.required, true, '必填标记要下发（向导靠它判断能不能留空）');
  assert.equal(pub.steps.date.joining, '=', '拼接符要下发（向导的选项胶囊要显示 --env=A）');
  assert.equal(sanitizeTaskConfig(normalizeTaskConfig({})).configured, false);
});

test('steps.date.timeZone：默认固定香港时区，可覆盖，并下发给浏览器', () => {
  // 不写 → 固定 Asia/Hong_Kong（不看本机时区）
  const dflt = sanitizeTaskConfig(normalizeTaskConfig({ cli: { command: ['node', 'cli.mjs'] } }));
  assert.equal(dflt.steps.date.timeZone, 'Asia/Hong_Kong', '默认香港时区');
  // 显式覆盖
  const sh = sanitizeTaskConfig(normalizeTaskConfig({
    cli: { command: ['node', 'cli.mjs'] },
    steps: { date: { timeZone: ' Asia/Shanghai ' } },
  }));
  assert.equal(sh.steps.date.timeZone, 'Asia/Shanghai', '可覆盖（前后空格会去掉）');
  // 空白 → 回到默认
  const blank = normalizeTaskConfig({ cli: { command: ['node', 'cli.mjs'] }, steps: { date: { timeZone: '   ' } } });
  assert.equal(blank.steps.date.timeZone, 'Asia/Hong_Kong', '空白等同不写');
});

test('taskTypes[].rescanAfterRun：只认 === true，并下发给浏览器（结果页据此给「重新扫描批次」）', () => {
  const cfg = normalizeTaskConfig({
    cli: { command: ['node', 'cli.mjs'] },
    taskTypes: [
      { id: 'validate', steps: ['type', 'date'], rescanAfterRun: true },
      { id: 'download', steps: ['type', 'date'], rescanAfterRun: 'yes' },
      { id: 'archive', steps: ['type'] },
    ],
  });
  assert.equal(cfg.taskTypes[0].rescanAfterRun, true, '显式 true 保留');
  assert.equal(cfg.taskTypes[1].rescanAfterRun, false, '非布尔 true（字符串）不算');
  assert.equal(cfg.taskTypes[2].rescanAfterRun, false, '不写 = false');
  const pub = sanitizeTaskConfig(cfg);
  assert.deepEqual(pub.taskTypes.map((t) => t.rescanAfterRun), [true, false, false], '要下发到浏览器侧');
});

test('ui.copyOutput / ui.downloadOutput：不写默认显示，显式 false 才隐藏，并下发到浏览器', () => {
  // 不写：默认开（老配置升级后行为不变）
  const dflt = sanitizeTaskConfig(normalizeTaskConfig({ cli: { command: ['node', 'cli.mjs'] } }));
  assert.deepEqual(dflt.ui, { copyOutput: true, downloadOutput: true }, '不写 = 显示');

  // 显式 false（prod 就是这样配的）
  const off = sanitizeTaskConfig(normalizeTaskConfig({
    cli: { command: ['node', 'cli.mjs'] },
    ui: { copyOutput: false, downloadOutput: false },
  }));
  assert.deepEqual(off.ui, { copyOutput: false, downloadOutput: false }, '显式 false = 隐藏');

  // 只关一颗时另一颗不受影响；非布尔值不被当成开
  const half = sanitizeTaskConfig(normalizeTaskConfig({
    cli: { command: ['node', 'cli.mjs'] },
    ui: { copyOutput: false, downloadOutput: 'yes' },
  }));
  assert.deepEqual(half.ui, { copyOutput: false, downloadOutput: true }, '只认 === false');
});

test('parseProjectIds：换行 / 逗号 / 分号 / 空白分隔，去重且保序', () => {
  assert.deepEqual(parseProjectIds('A\nB\r\nC').ids, ['A', 'B', 'C']);
  assert.deepEqual(parseProjectIds('A, B,C;D，E；F').ids, ['A', 'B', 'C', 'D', 'E', 'F']);
  const dup = parseProjectIds('A B A\nA');
  assert.deepEqual(dup.ids, ['A', 'B']);
  assert.equal(dup.duplicates, 2);
  assert.deepEqual(parseProjectIds('   ').ids, []);
  assert.deepEqual(parseProjectIds(null).ids, []);
  assert.equal(isValidProjectId('P-1_a.b:c/d'), true);
  assert.equal(isValidProjectId('P 1'), false);
  assert.equal(isValidProjectId('$(rm)'), false);
});

test('buildTaskArgv：按配置拼出完整命令行（子命令 → 各步 flag → 额外参数）', () => {
  const plan = buildTaskArgv(CFG, SEL);
  assert.deepEqual(plan.argv, [
    'node', 'cli.mjs', 'validate',
    '--date=2026-12-09',
    '--env=B',
    '--projects=P-1,P-2',
    '--task-name=回归',
    '--tags=a,b',
    '--log-level', 'trace',
  ]);
  assert.equal(plan.projectCount, 2);
  assert.equal(plan.warnings.length, 1);
  assert.equal(quoteArgv(plan.argv).indexOf('"回归"') === -1, true, '无空格的中文不需要引号');
  assert.equal(quoteArgv(['a b']), '"a b"');
});

test('taskTypes[].recommended：三态（true / false / 未写），false 不能退化成「未写」', () => {
  const cfg = normalizeTaskConfig({
    cli: { command: ['node', 'cli.mjs'] },
    taskTypes: [
      { id: 'a', steps: ['type'], recommended: true },
      { id: 'b', steps: ['type', 'date'], recommended: false },
      { id: 'c', steps: ['type', 'date', 'env'] },
    ],
  });
  assert.deepEqual(cfg.taskTypes.map((t) => t.recommended), [true, false, null], '未写 = null（前端才兜底）');
  const pub = sanitizeTaskConfig(cfg);
  assert.deepEqual(pub.taskTypes.map((t) => t.recommended), [true, false, null], '三态要原样下发');
});

test('errors：顶层 / 任务类型级都能配，归一化与下发改形状与 warnings 一致', () => {
  const cfg = normalizeTaskConfig({
    cli: { command: ['node', 'cli.mjs'] },
    taskTypes: [
      {
        id: 'validate', subcommand: ['validate'], steps: ['type', 'date', 'warnings'],
        warnings: [{ id: 'tw', level: 'warn', text: '类型提醒' }],
        errors: [{ id: 'te', text: '  类型错误  ' }, { text: '' }, { text: '第二条错误' }],
      },
      { id: 'download', subcommand: ['download'], steps: ['type', 'date', 'warnings'] },
    ],
    warnings: [{ id: 'gw', level: 'info', text: '全局提醒', when: ['validate'] }],
    errors: [
      { id: 'ge', text: '全局错误', when: ['validate'] },
      { text: '只给下载用的错误', when: ['download'] },
      { text: '   ' },                       // 空文本丢掉
    ],
  });
  assert.deepEqual(cfg.errors.map((e) => e.text), ['全局错误', '只给下载用的错误'], '顶层 errors（空文本丢掉）');
  assert.deepEqual(cfg.errors[0].when, ['validate']);
  assert.equal(cfg.errors[0].level, undefined, 'errors 没有 level 字段');
  assert.deepEqual(cfg.taskTypes[0].errors.map((e) => e.text), ['类型错误', '第二条错误'], '类型级 errors（trim）');
  assert.deepEqual(cfg.taskTypes[1].errors, [], '没配就是空数组');
  assert.equal(cfg.taskTypes[0].errors[0].id, 'te', '显式 id 保留');
  assert.equal(cfg.taskTypes[0].errors[1].id, 'validate-err3', '缺省 id 按原序号自动生成（与 warnings 一致）');

  // 下发：全局 + 每类型都带
  const pub = sanitizeTaskConfig(cfg);
  assert.deepEqual(pub.errors.map((e) => e.text), ['全局错误', '只给下载用的错误']);
  assert.deepEqual(pub.errors[0], { id: 'ge', text: '全局错误', when: ['validate'] });
  assert.deepEqual(pub.taskTypes[0].errors, [{ id: 'te', text: '类型错误' }, { id: 'validate-err3', text: '第二条错误' }]);
  assert.deepEqual(pub.taskTypes[1].errors, []);

  // 拼命令行时按类型筛出来（预览 / 执行前可据此展示）
  const plan = buildTaskArgv(cfg, {
    typeId: 'validate', date: '2026-12-09', env: 'A', projects: 'P-1', options: {}, meta: {}, acknowledged: true,
  });
  assert.deepEqual(plan.errors.map((e) => e.text), ['全局错误', '类型错误', '第二条错误'], '全局(when 命中) + 类型自带，顺序在前');
  assert.deepEqual(plan.warnings.map((w) => w.text), ['全局提醒', '类型提醒'], 'warnings 还是原来的合并结果');
});

test('quoteArgv：带空格的 --key=value 只给值加引号（--key="a b"），不是 "--key=a b"', () => {
  assert.equal(
    quoteArgv(['--subprojects-file=新建 Text Document.txt']),
    '--subprojects-file="新建 Text Document.txt"',
    '分隔符留在引号外',
  );
  assert.equal(
    quoteArgv(['--projects-file=C:\\Program Files\\ids.txt']),
    '--projects-file="C:\\Program Files\\ids.txt"',
    'Windows 路径同理',
  );
  assert.equal(quoteArgv(['--task-name=a b']), '--task-name="a b"');
  // 值里本身有双引号：转义放在引号内
  assert.equal(quoteArgv(['--note=a "b"']), '--note="a \\"b\\""');
  // 没有等号 / 等号在开头或结尾 / key 本身带空格：仍然整串加引号
  assert.equal(quoteArgv(['a b']), '"a b"');
  assert.equal(quoteArgv(['=a b']), '"=a b"', '等号在第一位不算 key');
  assert.equal(quoteArgv(['a b=c']), '"a b=c"', 'key 含空格 → 整串加引号');
  assert.equal(quoteArgv(['--date=2026-12-09']), '--date=2026-12-09', '不需要引号的保持原样');
});

test('buildTaskArgv：下载报告只有 3 步 —— 不带项目 / 元信息 / 额外参数', () => {
  const plan = buildTaskArgv(CFG, { typeId: 'download', date: '2026-12-09', env: 'A', projects: 'IGNORED', options: ['force'] });
  assert.deepEqual(plan.argv, ['node', 'cli.mjs', 'download', '--date=2026-12-09', '--env=A']);
});

test('buildTaskArgv：额外参数按配置顺序追加，与勾选顺序无关', () => {
  const a = buildTaskArgv(CFG, Object.assign({}, SEL, { options: ['trace', 'force'] }));
  const b = buildTaskArgv(CFG, Object.assign({}, SEL, { options: ['force', 'trace'] }));
  assert.deepEqual(a.argv, b.argv);
  assert.ok(a.argv.indexOf('--force') < a.argv.indexOf('--log-level'), 'force 在配置里更靠前');
});

test('buildTaskArgv：校验类错误都带 code（前端按 code 定位到具体步骤）', () => {
  const bad = (sel, code) => {
    assert.throws(() => buildTaskArgv(CFG, sel), (e) => e.code === code, '期望 code=' + code);
  };
  bad({ typeId: 'nope' }, 'type');
  bad(Object.assign({}, SEL, { date: '2026/12/09' }), 'date');
  bad(Object.assign({}, SEL, { env: 'Z' }), 'env');
  bad(Object.assign({}, SEL, { projects: '' }), 'projects');
  bad(Object.assign({}, SEL, { projects: 'P1,P2,P3,P4' }), 'projects');
  bad(Object.assign({}, SEL, { projects: 'P1,' + '$bad' }), 'projects');
  bad(Object.assign({}, SEL, { meta: { name: 'x'.repeat(21) } }), 'too_long');
  assert.ok(buildTaskArgv(CFG, { typeId: 'validate', date: '2026-12-09', env: 'A', projects: 'P1' }).argv.length > 0, '合法选择不应抛错');
  // 未配置 / 未启用
  assert.throws(() => buildTaskArgv(normalizeTaskConfig({}), SEL), (e) => e.code === 'not_configured');
  assert.throws(() => buildTaskArgv(normalizeTaskConfig({ enabled: false, cli: RAW.cli }), SEL), (e) => e.code === 'disabled');
});

test('buildTaskArgv：描述里的换行 / 控制字符被清理成空格，空值不产生参数', () => {
  const plan = buildTaskArgv(CFG, Object.assign({}, SEL, { meta: { name: '  ', desc: '第一行\n第二行\tX', tags: '' } }));
  assert.equal(plan.argv.find((a) => a.indexOf('--task-desc=') === 0), '--task-desc=第一行 第二行 X');
  assert.equal(plan.argv.some((a) => a.indexOf('--task-name') === 0), false, '空名称不传');
  assert.equal(plan.argv.some((a) => a.indexOf('--tags') === 0), false, '空标签不传');
});

test('joining：默认 "=" → --date=xxx；显式空串 → --date xxx；可改成其他分隔符', () => {
  assert.equal(buildTaskArgv(CFG, SEL).argv.indexOf('--date=2026-12-09'), 3, '默认拼成一个参数');
  const patchSteps = (patch) => normalizeTaskConfig(Object.assign({}, RAW, { steps: Object.assign({}, RAW.steps, patch) }));
  const spaced = buildTaskArgv(patchSteps({
    date: { flag: '--date', joining: '', defaultOffsetDays: -1 },
    env: { flag: '--env', joining: '', default: 'A', values: [{ id: 'A' }, { id: 'B' }, { id: 'C' }] },
  }), SEL);
  const di = spaced.argv.indexOf('--date');
  assert.ok(di !== -1, '空串时仍是两个参数');
  assert.equal(spaced.argv[di + 1], '2026-12-09');
  assert.equal(spaced.argv.indexOf('--env=B'), -1);

  const colon = patchSteps({ date: { flag: '--date', joining: ':', defaultOffsetDays: -1 } });
  assert.equal(colon.steps.date.joining, ':');
  assert.ok(buildTaskArgv(colon, SEL).argv.indexOf('--date:2026-12-09') !== -1, '可自定义分隔符');

  // 非法 / 缺省 / 纯空白 / 控制字符：一律归一到可预期的值
  assert.equal(patchSteps({ date: { flag: '--date', joining: 123 } }).steps.date.joining, '=', '非字符串退回默认');
  assert.equal(patchSteps({ date: { flag: '--date', joining: '   ' } }).steps.date.joining, '', '纯空白 = 两个参数');
  assert.equal(patchSteps({ date: { flag: '--date', joining: '=\u0000\u0007' } }).steps.date.joining, '=', '控制字符被剔除');
  assert.equal(patchSteps({ date: { flag: '--date', joining: '='.repeat(10) } }).steps.date.joining, '='.repeat(8), '长度封顶 8');

  // 展示串与执行串参数部分完全相同（别名只换命令前缀）
  const shown = buildTaskArgv(cfgWith({ alias: 'run-report' }), SEL);
  assert.deepEqual(shown.displayArgv.slice(1), shown.argv.slice(2));
  assert.match(quoteArgv(shown.displayArgv), /^run-report validate --date=2026-12-09/);
});

test('reached：预览只拼「已经走到过」的步骤（第 2 步不带 --env），执行时忽略它', () => {
  const at = (n) => buildTaskArgv(CFG, Object.assign({}, SEL, { reached: n }), { partial: true });

  const step2 = at(1);
  assert.deepEqual(step2.argv.slice(2), ['validate', '--date=2026-12-09'], '还没到环境步 → 不拼 --env');
  assert.ok(step2.problems.indexOf('env') !== -1, '没走到的步骤算「待补全」');
  assert.ok(step2.problems.indexOf('projects') !== -1);

  const step3 = at(2);
  assert.deepEqual(step3.argv.slice(2), ['validate', '--date=2026-12-09', '--env=B'], '走到环境步后就带上 --env');

  const step4 = at(3);
  assert.deepEqual(step4.argv.slice(2), ['validate', '--date=2026-12-09', '--env=B', '--projects=P-1,P-2'], '额外参数 / 元信息还没走到，先不拼');

  // 从后面的步骤退回前面的步骤：前端传的是最大已到达步序 → 命令仍是完整的
  const back = at(6);
  assert.deepEqual(back.argv, buildTaskArgv(CFG, SEL).argv);
  assert.deepEqual(back.problems, []);

  // 真正执行（非 partial）不接受 reached 缩水，参数仍然齐全
  assert.deepEqual(buildTaskArgv(CFG, Object.assign({}, SEL, { reached: 1 })).argv, buildTaskArgv(CFG, SEL).argv);

  // 非法值归一：负数 / 越界 / 非数字
  assert.deepEqual(at(-5).argv.slice(2), ['validate']);
  assert.deepEqual(at(99).argv, buildTaskArgv(CFG, SEL).argv);
  assert.deepEqual(buildTaskArgv(CFG, SEL, { partial: true }).argv, buildTaskArgv(CFG, SEL).argv, '不传 reached = 视为都走过了');
});

test('env：默认不选 + 必填 → 不会自动补默认值；required:false 才允许留空', () => {
  const patched = (envPatch) => normalizeTaskConfig(Object.assign({}, RAW, {
    steps: Object.assign({}, RAW.steps, { env: Object.assign({ flag: '--env', values: [{ id: 'A' }, { id: 'B' }] }, envPatch) }),
  }));
  const sel = Object.assign({}, SEL, { env: '' });

  const required = patched({});
  assert.throws(() => buildTaskArgv(required, sel), (e) => e.code === 'env', '必填时不能执行');
  const partial = buildTaskArgv(required, sel, { partial: true });
  assert.equal(partial.argv.some((a) => a.indexOf('--env') === 0), false, '不会凭空补一个默认环境');
  assert.ok(partial.problems.indexOf('env') !== -1, '预览里算待补全');

  const optional = patched({ required: false });
  const p2 = buildTaskArgv(optional, sel, { partial: true });
  assert.equal(p2.problems.indexOf('env'), -1, '非必填不算待补全');
  assert.equal(p2.argv.some((a) => a.indexOf('--env') === 0), false, '非必填且留空 → 不带该参数');
  assert.equal(buildTaskArgv(optional, sel).argv.some((a) => a.indexOf('--env') === 0), false, '执行时也不带');

  // 配了 default 时仍然预选（required 与 default 是两个独立旋钮）
  const withDefault = patched({ default: 'B' });
  assert.ok(buildTaskArgv(withDefault, { typeId: 'validate', date: '2026-12-09', projects: 'P-1' }).argv.indexOf('--env=B') !== -1);
});

/* ---------------- 验证项目：选项卡（subprojects）+ 单独绑定的文件参数 ---------------- */

function projCfg(projPatch, cliPatch) {
  const raw = {
    cli: Object.assign({ command: ['node', 'cli.mjs'] }, cliPatch || {}),
    taskTypes: [{ id: 'validate', label: '新的验证', subcommand: ['validate'], steps: ['type', 'date', 'env', 'projects'] }],
    steps: Object.assign({}, RAW.steps, { projects: Object.assign({}, RAW.steps.projects, projPatch || {}) }),
    extraOptions: [],
    limits: { maxOutputBytes: 4096 },
  };
  return normalizeTaskConfig(raw);
}

const PSEL = { typeId: 'validate', date: '2026-12-09', env: 'A', projects: 'P-1,P-2' };

function projArgv(cfg, patch) {
  return buildTaskArgv(cfg, Object.assign({}, PSEL, patch)).argv;
}

test('subprojects：选项卡换的是参数名（父项 flag = 默认值）', () => {
  const cfg = projCfg({ flag: '--projects', label: '项目 Id', subprojects: [{ flag: '--subprojects', label: '子项目 Id', desc: '按子项目传' }] });
  assert.equal(cfg.steps.projects.flag, '--projects', '父项 flag 就是默认选项卡');
  assert.equal(cfg.steps.projects.label, '项目 Id');
  assert.deepEqual(cfg.steps.projects.subprojects, [{ flag: '--subprojects', label: '子项目 Id', desc: '按子项目传', file: null }]);

  assert.ok(projArgv(cfg, {}).includes('--projects=P-1,P-2'), '默认用父项的参数名');
  const sub = projArgv(cfg, { projectsFlag: '--subprojects' });
  assert.ok(sub.includes('--subprojects=P-1,P-2'), '切到子项目选项卡 → 换参数名');
  assert.equal(sub.some((a) => a.indexOf('--projects=') === 0), false, '不同时带父项参数');
  assert.ok(projArgv(cfg, { projectsFlag: '--nope' }).includes('--projects=P-1,P-2'), '不认识的选项卡名 → 回落父项');
  assert.ok(projArgv(cfg, { projectsFlag: '' }).includes('--projects=P-1,P-2'));

  // 归一：与父项同名 / 没 flag 的丢掉，label 缺省 = flag
  const dup = projCfg({
    flag: '--projects',
    subprojects: [{ flag: '--projects' }, { flag: '--x' }, { flag: '--x', label: '再来一个' }, { label: '没有 flag' }],
  });
  assert.deepEqual(dup.steps.projects.subprojects, [{ flag: '--x', label: '--x', desc: '', file: null }]);
  assert.deepEqual(projCfg({}).steps.projects.subprojects, [], '没配就是普通单参数');
});

test('file：选中的文件单独绑参数，路径风格 / 相对绝对按配置转换', () => {
  const rel = projCfg({ file: { flag: '--projects-file', pathStyle: 'win', pathMode: 'relative', expandContent: false } }, { cwd: 'E:/repo/app' });
  const relArgv = projArgv(rel, { projectsFile: 'batches/2026-08-16/ids.txt' });
  assert.ok(relArgv.includes('--projects-file=batches\\2026-08-16\\ids.txt'), 'win 风格分隔符 + 相对路径（expandContent: false）');

  const abs = projCfg({ file: { flag: '--ids-file', pathStyle: 'linux', pathMode: 'absolute', expandContent: false } }, { cwd: 'E:/repo/app' });
  const want = path.resolve('E:/repo/app', 'data/ids.txt').split(path.sep).join('/');
  const absArgv = projArgv(abs, { projectsFile: 'data/ids.txt' });
  assert.equal(absArgv.find((a) => a.indexOf('--ids-file=') === 0), '--ids-file=' + want, 'linux 风格 + 相对 cli.cwd 转绝对');

  // 默认值：pathStyle=win、pathMode=relative、expandContent=true
  const bare = projCfg({ file: { flag: '--f' } });
  assert.deepEqual(bare.steps.projects.file, { flag: '--f', pathStyle: 'win', pathMode: 'relative', expandContent: true });
  // 不写 expandContent → 默认传内容（而不是路径）
  assert.ok(projArgv(bare, { projectsFile: 'data/ids.txt' }).includes('--f=P-1,P-2'), 'expandContent 默认 true → 传内容');
  // 没配 flag：命令行不加参数（只把文件内容读进输入框），此时 id 参数照常带
  assert.equal(projArgv(projCfg({}), { projectsFile: 'x.txt' }).some((a) => a.indexOf('x.txt') !== -1), false);
  assert.ok(projArgv(projCfg({}), { projectsFile: 'x.txt' }).includes('--projects=P-1,P-2'), 'file.flag 为空 → 回落到 id 列表参数');
  assert.equal(projCfg({}).steps.projects.file.flag, '', '没配 file 时 flag 为空');
  // 空白路径不产生参数
  assert.equal(projArgv(rel, { projectsFile: '   ' }).some((a) => a.indexOf('--projects-file') === 0), false);
  // 还没走到项目步（预览）→ 文件参数也不出现
  const early = buildTaskArgv(rel, Object.assign({}, PSEL, { reached: 2 }), { partial: true });
  assert.equal(early.argv.some((a) => a.indexOf('--projects-file') === 0), false);

  // formatTaskPath：给绝对路径 + relative 模式 → 相对化；控制字符剔除
  const base = path.resolve('E:/repo/app');
  assert.equal(formatTaskPath(path.join(base, 'a', 'b.txt'), { pathStyle: 'win', pathMode: 'relative' }, { baseDir: 'E:/repo/app' }), 'a\\b.txt');
  assert.equal(formatTaskPath('a\u0000b.txt', { pathStyle: 'linux', pathMode: 'relative' }), 'ab.txt');
  assert.equal(formatTaskPath('  ', { pathStyle: 'win' }), '');
});

test('sanitizeTaskConfig：选项卡 / 文件参数配置要下发到浏览器', () => {
  const pub = sanitizeTaskConfig(projCfg({
    label: '项目 Id',
    subprojects: [{ flag: '--subprojects', label: '子项目 Id', desc: '按子项目传' }],
    file: { flag: '--projects-file', pathStyle: 'linux', pathMode: 'absolute' },
  }));
  assert.equal(pub.steps.projects.label, '项目 Id');
  assert.deepEqual(pub.steps.projects.subprojects, [{ flag: '--subprojects', label: '子项目 Id', desc: '按子项目传', file: null }]);
  assert.deepEqual(pub.steps.projects.file, { flag: '--projects-file', pathStyle: 'linux', pathMode: 'absolute', expandContent: true });
});

test('subprojects[].file：选项卡自己的文件参数配置，没配才回落父级 projects.file', () => {
  const two = {
    flag: '--projects',
    subprojects: [
      { flag: '--subs', label: '子项目', file: { flag: '--subs-file', pathStyle: 'linux', pathMode: 'absolute', expandContent: false } },
      { flag: '--plain', label: '无文件配置' },
    ],
    file: { flag: '--projects-file', pathStyle: 'win', pathMode: 'relative', expandContent: false },
  };
  const cfg = projCfg(two, { cwd: 'E:/repo/app' });
  assert.deepEqual(cfg.steps.projects.subprojects[0].file, { flag: '--subs-file', pathStyle: 'linux', pathMode: 'absolute', expandContent: false });
  assert.equal(cfg.steps.projects.subprojects[1].file, null, '没写 file → null');

  // 默认选项卡（父项）→ 用父级 --projects-file（win 风格相对路径）
  const main = projArgv(cfg, { projectsFile: 'batches/ids.txt' });
  assert.ok(main.includes('--projects-file=batches\\ids.txt'), '父级选项卡走 projects.file');
  // 有自己 file 的 subproject → 用它的 flag / 风格
  const sub = projArgv(cfg, { projectsFlag: '--subs', projectsFile: 'data/ids.txt' });
  const want = path.resolve('E:/repo/app', 'data/ids.txt').split(path.sep).join('/');
  assert.equal(sub.find((a) => a.indexOf('--subs-file=') === 0), '--subs-file=' + want, 'subproject 的 file 配置生效（flag + 路径风格）');
  assert.equal(sub.some((a) => a.indexOf('--projects-file') === 0), false, '不同时带父级文件参数');
  // 没配 file 的 subproject → 回落父级 projects.file
  const fallback = projArgv(cfg, { projectsFlag: '--plain', projectsFile: 'batches/ids.txt' });
  assert.ok(fallback.includes('--projects-file=batches\\ids.txt'), '没配 file 的 subproject 回落父级');
  assert.equal(fallback.some((a) => a.indexOf('--subs-file') === 0), false);

  // 下发到浏览器：带 file 的 subproject 要有，没配的是 null
  const pub = sanitizeTaskConfig(cfg);
  assert.deepEqual(pub.steps.projects.subprojects[0].file, { flag: '--subs-file', pathStyle: 'linux', pathMode: 'absolute', expandContent: false });
  assert.equal(pub.steps.projects.subprojects[1].file, null);
});

test('选了文件 + 配了 file.flag：file.flag 顶掉 projects.flag / subprojects.flag（两者只出一个）', () => {
  const cfg = projCfg({
    flag: '--projects',
    subprojects: [
      { flag: '--subs', label: '子项目', file: { flag: '--subs-file', expandContent: false } },
      { flag: '--plain', label: '无文件配置' },
    ],
    file: { flag: '--projects-file', pathStyle: 'win', pathMode: 'relative', expandContent: false },
  });
  // 默认选项卡 + 文件 → 只有 --projects-file，没有 --projects
  const main = projArgv(cfg, { projectsFile: 'data/ids.txt' });
  assert.equal(main.some((a) => a.indexOf('--projects-file=') === 0), true, '文件参数在');
  assert.equal(main.some((a) => a.indexOf('--projects=') === 0), false, '有文件就不再传 id 列表');
  // 没选文件 → 照旧传 id 列表
  assert.ok(projArgv(cfg, {}).includes('--projects=P-1,P-2'));
  // 子项目选项卡（自带 file）+ 文件 → 只有 --subs-file，没有 --subs
  const sub = projArgv(cfg, { projectsFlag: '--subs', projectsFile: 'data/ids.txt' });
  assert.equal(sub.some((a) => a.indexOf('--subs-file=') === 0), true);
  assert.equal(sub.some((a) => a.indexOf('--subs=') === 0), false, 'subprojects.flag 被顶掉');
  assert.equal(sub.some((a) => a.indexOf('--projects-file=') === 0), false, '不同时带父级文件参数');
  // 子项目选项卡（没单独配 file）+ 文件 → 回落父级 file.flag，同样不带 --plain=
  const fb = projArgv(cfg, { projectsFlag: '--plain', projectsFile: 'data/ids.txt' });
  assert.equal(fb.some((a) => a.indexOf('--projects-file=') === 0), true, '回落父级 file 配置');
  assert.equal(fb.some((a) => a.indexOf('--plain=') === 0), false, 'id 列表参数仍然被顶掉');
  // 空白文件路径 → 回落成 id 列表
  assert.ok(projArgv(cfg, { projectsFile: '   ' }).includes('--projects=P-1,P-2'));
  // 路径清洗后为空（只有控制字符）→ 也回落成 id 列表
  const junk = projArgv(cfg, { projectsFile: '\u0000\u0001' });
  assert.ok(junk.includes('--projects=P-1,P-2'), '清洗后为空 → 回落 id 列表');
  assert.equal(junk.some((a) => a.indexOf('--projects-file=') === 0), false);
});

test('file.expandContent：默认 true → 传文件内容（按输入框规则拆好去重、用 separator 连接）；false → 传文件名/路径', () => {
  const sel = { projects: ' 12121 , 234235\n12121 234235 ', projectsFile: 'data/ids.txt' };   // 混分隔符 + 重复
  const expand = projCfg({ file: { flag: '--projects-file', pathStyle: 'win', pathMode: 'relative' } }, { cwd: 'E:/repo/app' });
  assert.equal(expand.steps.projects.file.expandContent, true, '不写 = true');
  const expandArgv = projArgv(expand, sel);
  assert.ok(expandArgv.includes('--projects-file=12121,234235'), '内容去重后用 separator 连起来（不是路径）');
  assert.equal(expandArgv.some((a) => a.indexOf('--projects=') === 0), false, 'id 参数被顶掉');

  // 显式 false → 传路径（按 pathStyle / pathMode 整理）
  const pathCfg = projCfg({ file: { flag: '--projects-file', pathStyle: 'win', pathMode: 'relative', expandContent: false } }, { cwd: 'E:/repo/app' });
  const pathArgv = projArgv(pathCfg, sel);
  assert.ok(pathArgv.includes('--projects-file=data\\ids.txt'), 'false → 传文件名 / 路径');
  assert.equal(pathArgv.some((a) => a.indexOf('--projects-file=12121') === 0), false);

  // 没选文件（projectsFile 为空）→ 不管 expandContent，都还是传 id 列表
  assert.ok(projArgv(expand, { projects: '12121,234235', projectsFile: '' }).includes('--projects=12121,234235'), '没选文件 → 照旧 --projects');
  // 选了文件但内容为空 → required 校验直接拦下（不会拼出个空参数）
  assert.throws(() => projArgv(expand, { projects: '', projectsFile: 'empty.txt' }), /验证项目/, '内容为空 → 校验拦下');
  // subproject 自己配 expandContent: false → 该选项卡传路径
  const mixed = projCfg({
    flag: '--projects',
    subprojects: [{ flag: '--subs', label: '子项目', file: { flag: '--subs-file', expandContent: false } }],
    file: { flag: '--projects-file' },
  });
  assert.ok(projArgv(mixed, { projectsFlag: '--subs', projectsFile: 'data/ids.txt' }).includes('--subs-file=data\\ids.txt'), 'sub 的 expandContent: false 生效');
  assert.ok(projArgv(mixed, { projectsFile: 'data/ids.txt' }).includes('--projects-file=P-1,P-2'), '父级仍默认 true（传内容）');
});

/* ---------------- 额外参数：bool / list / file 三种类型 ---------------- */

function optCfg(opts, cliPatch) {
  return normalizeTaskConfig({
    cli: Object.assign({ command: ['node', 'cli.mjs'] }, cliPatch || {}),
    taskTypes: [{ id: 'validate', label: '新的验证', subcommand: ['validate'], steps: ['type', 'date', 'env', 'options'] }],
    steps: RAW.steps,
    extraOptions: opts,
    limits: { maxOutputBytes: 4096 },
  });
}

const OSEL = { typeId: 'validate', date: '2026-12-09', env: 'A' };

// 只取「额外参数」追加的那一段（前面 date / env 等步骤参数与它无关）
function optArgvOf(cfg, options) {
  const base = buildTaskArgv(cfg, OSEL).argv;
  const argv = buildTaskArgv(cfg, Object.assign({}, OSEL, { options })).argv;
  return argv.slice(base.length);
}

test('extraOptions：bool（勾选即加参数）与带字面量的 bool', () => {
  const cfg = optCfg([
    { id: 'force', label: '跳过前置校验', type: 'bool', flag: '--force' },
    { id: 'trace', label: '调试日志', type: 'bool', flag: '--log-level', args: ['trace'], joining: '' },
    { id: 'lvl', label: '日志等级', type: 'bool', flag: '--level', args: ['debug'] },
  ]);
  assert.deepEqual(optArgvOf(cfg, {}), [], '什么都没勾 → 不带参数');
  assert.deepEqual(optArgvOf(cfg, { force: true }), ['--force']);
  assert.deepEqual(optArgvOf(cfg, { force: false }), [], '值为假 = 没勾');
  assert.deepEqual(optArgvOf(cfg, { trace: true }), ['--log-level', 'trace'], 'joining 空 → 两段式');
  assert.deepEqual(optArgvOf(cfg, { lvl: true }), ['--level=debug'], 'joining 默认 "=" → 一个参数');
  assert.deepEqual(optArgvOf(cfg, { trace: true, force: true }), ['--force', '--log-level', 'trace'], '顺序按配置，与勾选顺序无关');
  // 归一：类型不认识退回 bool；没有 flag 的项丢掉
  const bad = optCfg([{ id: 'x', label: 'X', type: 'nope', flag: '--x' }, { id: 'y', label: 'Y' }]);
  assert.equal(bad.extraOptions.length, 1);
  assert.equal(bad.extraOptions[0].type, 'bool');
  assert.deepEqual(TASK_OPTION_TYPES, ['bool', 'list', 'file', 'date', 'input', 'text']);
});

test('extraOptions：list（候选值多选 + separator 连接）', () => {
  const cfg = optCfg([{
    id: 'plats', label: '限定平台', type: 'list', flag: '--platforms',
    args: ['OTC', 'HKTR', { value: 'CFTC', label: 'CFTC 平台' }], separator: '|',
  }]);
  assert.deepEqual(cfg.extraOptions[0].values, [
    { value: 'OTC', label: 'OTC' }, { value: 'HKTR', label: 'HKTR' }, { value: 'CFTC', label: 'CFTC 平台' },
  ], '候选值支持字符串与 { value, label }');
  assert.deepEqual(optArgvOf(cfg, { plats: ['OTC', 'CFTC'] }), ['--platforms=OTC|CFTC'], '按 separator 连接');
  assert.deepEqual(optArgvOf(cfg, { plats: [] }), [], '一个都没选 → 不带这个参数');
  assert.deepEqual(optArgvOf(cfg, { plats: ['OTC', 'NOPE'] }), ['--platforms=OTC'], '候选值之外的丢弃（不允许前端自造参数）');
  const comma = optCfg([{ id: 'p', label: 'P', type: 'list', flag: '--p', args: ['a', 'b'] }]);
  assert.deepEqual(optArgvOf(comma, { p: ['a', 'b'] }), ['--p=a,b'], 'separator 默认 ","');
});

test('extraOptions：file（路径按 pathStyle / pathMode 取值）', () => {
  const win = optCfg([{ id: 'ign', label: '忽略清单', type: 'file', flag: '--ignore-file', pathStyle: 'win', pathMode: 'relative' }]);
  assert.deepEqual(optArgvOf(win, { ign: 'data/ids.txt' }), ['--ignore-file=data\\ids.txt'], 'win 分隔符 + 相对路径');
  assert.deepEqual(optArgvOf(win, { ign: '' }), [], '留空 → 不带参数');
  const lin = optCfg([{ id: 'ign', label: '忽略清单', type: 'file', flag: '--ignore-file', pathStyle: 'linux', pathMode: 'absolute' }], { cwd: 'E:/repo/app' });
  const want = path.resolve('E:/repo/app', 'data/ids.txt').split(path.sep).join('/');
  assert.deepEqual(optArgvOf(lin, { ign: 'data/ids.txt' }), ['--ignore-file=' + want], 'linux 风格 + 相对 cli.cwd 转绝对');
  assert.deepEqual(lin.extraOptions[0].pathMode, 'absolute');
});

test('extraOptions：类型专属项（taskTypes[].extraOptions）+ 全局项的 when 圈定', () => {
  const cfg = normalizeTaskConfig({
    cli: { command: ['node', 'cli.mjs'] },
    taskTypes: [
      { id: 'download', label: '下载报告', subcommand: ['download'], steps: ['type', 'date', 'env', 'options'] },
      {
        id: 'validate', label: '新的验证', subcommand: ['validate'], steps: ['type', 'date', 'env', 'options'],
        extraOptions: [{ id: 'strict', label: '严格模式', flag: '--strict' }],
      },
    ],
    steps: RAW.steps,
    extraOptions: [
      { id: 'force', label: '跳过前置校验', flag: '--force' },
      { id: 'zip', label: '保留压缩包', flag: '--zip', when: ['download'] },
    ],
    limits: { maxOutputBytes: 4096 },
  });
  assert.deepEqual(cfg.taskTypes[1].extraOptions.map((o) => o.id), ['strict'], '类型自带的项存在类型上');
  assert.deepEqual(optionsForType(cfg, 'download').map((o) => o.id), ['force', 'zip'], '全局 when 命中 + 无专属');
  assert.deepEqual(optionsForType(cfg, 'validate').map((o) => o.id), ['force', 'strict'], '专属项排在后，未命中的全局项不出现');

  const selAll = { date: '2026-12-09', env: 'A', options: { force: true, zip: true, strict: true } };
  const dl = buildTaskArgv(cfg, Object.assign({}, selAll, { typeId: 'download' })).argv;
  assert.ok(dl.includes('--force') && dl.includes('--zip'));
  assert.equal(dl.includes('--strict'), false, '别的类型的专属参数不会混进来');
  const va = buildTaskArgv(cfg, Object.assign({}, selAll, { typeId: 'validate' })).argv;
  assert.ok(va.includes('--strict'), '自己类型的专属参数生效');
  assert.equal(va.includes('--zip'), false, 'when 圈给 download 的全局项不出现在 validate');

  // 同 id：类型自带的覆盖全局那项（只出现一次）
  const override = normalizeTaskConfig({
    cli: { command: ['node', 'cli.mjs'] },
    taskTypes: [{
      id: 'validate', subcommand: ['validate'], steps: ['type', 'date', 'env', 'options'],
      extraOptions: [{ id: 'force', label: '仅本类型', flag: '--force-strict' }],
    }],
    steps: RAW.steps,
    extraOptions: [{ id: 'force', label: '全局', flag: '--force' }],
    limits: { maxOutputBytes: 4096 },
  });
  assert.deepEqual(optionsForType(override, 'validate').map((o) => o.flag), ['--force-strict']);
  const ovArgv = buildTaskArgv(override, { typeId: 'validate', date: '2026-12-09', env: 'A', options: { force: true } }).argv;
  assert.ok(ovArgv.includes('--force-strict'));
  assert.equal(ovArgv.includes('--force'), false, '同 id 只拼一次');
  // 类型不存在 / 空 id：只给「不给 when 限制」的全局项
  assert.deepEqual(optionsForType(cfg, 'nope').map((o) => o.id), ['force']);
});

test('extraOptions：date / input / text（日期 / 单行 / 多行文本）', () => {
  const cfg = optCfg([
    { id: 'since', label: '起始日期', type: 'date', flag: '--since' },
    { id: 'note', label: '备注', type: 'input', flag: '--note', default: '回归' },
    { id: 'scopes', label: '限定范围', type: 'text', flag: '--scopes', separator: '|' },
  ]);
  assert.equal(cfg.extraOptions[0].type, 'date');
  assert.equal(cfg.extraOptions[1].default, '回归', 'default 作为预填值下发');
  assert.equal(cfg.extraOptions[2].maxLength, 4000, 'text 默认长度上限更大');

  // date：只接受 YYYY-MM-DD
  assert.deepEqual(optArgvOf(cfg, { since: '2026-12-01' }), ['--since=2026-12-01']);
  assert.deepEqual(optArgvOf(cfg, { since: '' }), [], '留空 → 不带参数');
  assert.deepEqual(optArgvOf(cfg, { since: '2026/12/01' }), [], '格式不对 → 不带参数');
  assert.deepEqual(optArgvOf(cfg, { since: '2026-12-01 --force' }), [], '不允许夹带别的参数');

  // input：单行文本，控制字符变空格、trim
  assert.deepEqual(optArgvOf(cfg, { note: '  月度 回归 ' }), ['--note=月度 回归']);
  assert.deepEqual(optArgvOf(cfg, { note: '第一行\n第二行' }), ['--note=第一行 第二行'], '换行被压成空格');
  assert.deepEqual(optArgvOf(cfg, { note: '   ' }), []);

  // text：逐行去空 → 用 separator 连接
  assert.deepEqual(optArgvOf(cfg, { scopes: 'CN\nHK\n\n  US  \n' }), ['--scopes=CN|HK|US']);
  assert.deepEqual(optArgvOf(cfg, { scopes: '\n \n' }), [], '全是空行 → 不带参数');
  const comma = optCfg([{ id: 's', type: 'text', flag: '--s', args: [] }]);
  assert.deepEqual(optArgvOf(comma, { s: 'a\nb' }), ['--s=a,b'], 'separator 默认 ","');
  // 长度上限（input 默认 200）
  const long = optCfg([{ id: 'n', type: 'input', flag: '--n', maxLength: 5 }]);
  assert.deepEqual(optArgvOf(long, { n: 'abcdefgh' }), ['--n=abcde']);
});

test('extraOptions：旧写法（args 就是字面量参数）仍然照旧拼', () => {
  const cfg = optCfg([
    { id: 'force', label: '跳过前置校验', args: ['--force'] },
    { id: 'trace', label: '调试日志', args: ['--log-level', 'trace'] },
  ]);
  assert.equal(cfg.extraOptions[0].flag, '--force', 'flag 取 args[0]');
  assert.equal(cfg.extraOptions[0].joining, '', '旧写法没有 joining → 两段式');
  assert.deepEqual(cfg.extraOptions[0].args, [], '剩下的才是附加参数');
  // 旧写法也支持直接传 id 数组（老前端 / 老测试）
  assert.deepEqual(optArgvOf(cfg, ['force', 'trace']), ['--force', '--log-level', 'trace']);
  // 新写法传对象，结果一致
  assert.deepEqual(optArgvOf(cfg, { force: true, trace: true }), ['--force', '--log-level', 'trace']);
});

test('sanitizeTaskConfig：额外参数的类型配置要下发到浏览器', () => {
  const pub = sanitizeTaskConfig(optCfg([
    { id: 'l', label: '限定平台', type: 'list', flag: '--platforms', args: ['A', 'B'], separator: '|' },
    { id: 'f', label: '忽略清单', type: 'file', flag: '--ignore-file', pathStyle: 'linux', pathMode: 'absolute' },
  ]));
  assert.deepEqual(pub.extraOptions[0], {
    id: 'l', label: '限定平台', desc: '', type: 'list', flag: '--platforms', joining: '=',
    args: [], values: [{ value: 'A', label: 'A' }, { value: 'B', label: 'B' }],
    separator: '|', pathStyle: 'win', pathMode: 'relative',
    default: '', maxLength: 200, placeholder: '',
    when: [],
  });
  assert.equal(pub.extraOptions[1].type, 'file');
  assert.equal(pub.extraOptions[1].pathStyle, 'linux');
  assert.equal(pub.extraOptions[1].pathMode, 'absolute');
});

test('extraOptions[].desc：可选副标题，不写 = 空串，写了就下发（trim）', () => {
  const cfg = optCfg([
    { id: 'a', label: '跳过前置校验', type: 'bool', flag: '--force', desc: '  不跑校验，直接执行  ' },
    { id: 'b', label: '无说明', type: 'bool', flag: '--trace' },
  ]);
  assert.equal(cfg.extraOptions[0].desc, '不跑校验，直接执行', '归一化时 trim');
  assert.equal(cfg.extraOptions[1].desc, '', '不写 = 空串');
  const pub = sanitizeTaskConfig(cfg);
  assert.equal(pub.extraOptions[0].desc, '不跑校验，直接执行', '要下发到浏览器');
  assert.equal(pub.extraOptions[1].desc, '');
  // 不影响命令行
  const argv = buildTaskArgv(cfg, {
    typeId: 'validate', date: '2026-12-09', env: 'A', projects: 'P-1',
    options: { a: true }, meta: {}, acknowledged: true,
  }).argv;
  assert.ok(argv.includes('--force'));
  assert.equal(argv.some((x) => String(x).indexOf('不跑校验') !== -1), false, 'desc 只是展示，不进命令行');
});

/* ---------------- 执行器 ---------------- */

function tempRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-task-')); }

function runnerWith(script, limits) {
  const dir = tempRoot();
  const cli = path.join(dir, 'cli.cjs');
  fs.writeFileSync(cli, script);
  const cfg = normalizeTaskConfig(Object.assign({}, RAW, {
    cli: { command: [process.execPath, cli] },
    limits: Object.assign({ maxOutputBytes: 4096 }, limits || {}),
  }));
  return { runner: new TaskRunner(cfg, { tasksRoot: path.join(dir, 'tasks') }), dir };
}

function waitExit(runner, id) {
  return new Promise((resolve) => {
    const off = runner.onEvent((ev) => {
      if (ev.type === 'exit' && ev.id === id) { off(); resolve(ev); }
    });
  });
}

test('TaskRunner：流式输出（原始 ANSI 保留）+ 退出码 + 日志落盘', async () => {
  const { runner, dir } = runnerWith("process.stdout.write('\\u001b[32mOK\\u001b[0m\\n');process.stdout.write('tail\\n');");
  const task = runner.start(SEL);
  assert.equal(task.status, 'running');
  const ev = await waitExit(runner, task.id);
  assert.equal(ev.status, 'success');
  assert.equal(ev.code, 0);
  assert.match(task.output, /\u001b\[32mOK\u001b\[0m/, 'ANSI 转义要原样保留给前端着色');
  assert.match(task.output, /tail/);
  const log = fs.readFileSync(path.join(dir, 'tasks', task.id, 'output.log'), 'utf8');
  assert.match(log, /OK/);
  const summary = JSON.parse(fs.readFileSync(path.join(dir, 'tasks', task.id, 'summary.json'), 'utf8'));
  assert.equal(summary.status, 'success');
  assert.equal(summary.display, quoteArgv(task.argv));
  assert.ok(summary.durationMs >= 0);
});

test('TaskRunner：非 0 退出码 → failed，并带上 code', async () => {
  const { runner } = runnerWith("process.stderr.write('boom\\n');process.exitCode=3;");
  const task = runner.start(SEL);
  const ev = await waitExit(runner, task.id);
  assert.equal(ev.status, 'failed');
  assert.equal(ev.code, 3);
  assert.match(task.output, /boom/);
});

test('TaskRunner：取消 → cancelled（进程树被杀）', async () => {
  const { runner } = runnerWith("process.stdout.write('start\\n');setInterval(()=>{},1000);");
  const task = runner.start(SEL);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(runner.cancel(task.id), true);
  const ev = await waitExit(runner, task.id);
  assert.equal(ev.status, 'cancelled');
  assert.equal(runner.cancel(task.id), false, '已结束的任务不能再取消');
});

test('TaskRunner：超时 → timeout（不能伪装成 cancelled），输出留提示', async () => {
  const dir = tempRoot();
  const cli = path.join(dir, 'cli.cjs');
  fs.writeFileSync(cli, "process.stdout.write('start\\n');setInterval(()=>{},1000);");
  const cfg = normalizeTaskConfig(Object.assign({}, RAW, {
    cli: { command: [process.execPath, cli], timeoutMs: 600 },
    limits: { maxOutputBytes: 4096 },
  }));
  const runner = new TaskRunner(cfg, { tasksRoot: path.join(dir, 'tasks') });
  const task = runner.start(SEL);
  const ev = await waitExit(runner, task.id);
  assert.equal(ev.status, 'timeout', '超时是独立状态，不是「已取消」');
  assert.equal(ev.timedOut, true);
  assert.equal(ev.timeoutMs, 600);
  assert.equal(task.timedOut, true);
  assert.match(task.output, /\[超时\] 超过 600 ms 仍未结束/, '输出里要说明是超时');
  assert.equal(runner.publicTask(task).timedOut, true, 'SSE 首帧快照也要带 timedOut');
  const summary = JSON.parse(fs.readFileSync(path.join(dir, 'tasks', task.id, 'summary.json'), 'utf8'));
  assert.equal(summary.status, 'timeout');
  assert.equal(summary.timedOut, true);
  assert.equal(summary.timeoutMs, 600);
});

test('TaskRunner：并发只允许一个（limits.allowConcurrent 默认 false）', async () => {
  const { runner } = runnerWith("setInterval(()=>{},1000);");
  const first = runner.start(SEL);
  assert.throws(() => runner.start(SEL), (e) => e.code === 'busy');
  runner.cancel(first.id);
  await waitExit(runner, first.id);
  // 结束后可以再起一个
  const second = runner.start(SEL);
  assert.equal(second.status, 'running');
  runner.cancel(second.id);
  await waitExit(runner, second.id);
});

test('TaskRunner：输出超过上限时截断并留提示，但仍把进程跑完', async () => {
  const { runner } = runnerWith("for(let i=0;i<200;i++)process.stdout.write('0123456789');process.exitCode=0;", { maxOutputBytes: 300 });
  const task = runner.start(SEL);
  const ev = await waitExit(runner, task.id);
  assert.equal(ev.status, 'success', '截断不应影响任务完成');
  assert.equal(task.truncated, true);
  assert.ok(task.output.length < 1000, '实际保留量应接近上限');
  assert.match(task.output, /输出超过/);
});

/* ---------------- 命令别名（alias）+ 启动脚本（script / launcher） ---------------- */

function cfgWith(cliPatch, typePatch) {
  const raw = {
    cli: Object.assign({ command: ['node', 'cli.mjs'] }, cliPatch || {}),
    taskTypes: [
      { id: 'download', label: '下载报告', subcommand: ['download'], steps: ['type', 'date', 'env'] },
      Object.assign(
        { id: 'validate', label: '新的验证', subcommand: ['validate'], steps: ['type', 'date', 'env', 'projects', 'meta'] },
        typePatch || {},
      ),
    ],
    steps: RAW.steps,
    extraOptions: [],
    limits: { maxOutputBytes: 4096 },
  };
  return normalizeTaskConfig(raw);
}

test('alias：合法名保留、非法名丢弃并留 note；未配置时展示串与执行串一致', () => {
  const ok = cfgWith({ alias: ' run-report ' });
  assert.equal(ok.cli.alias, 'run-report');
  assert.equal(sanitizeTaskConfig(ok).alias, 'run-report', '别名可以下发给浏览器（只是展示名）');

  ['a b', '1abc', '../x', 'run report', 'a.b'].forEach((bad) => {
    const c = cfgWith({ alias: bad });
    assert.equal(c.cli.alias, '', '非法别名应被丢弃：' + bad);
    assert.match(c.cli.notes.join('|'), /alias 不合法/, '应留下配置提醒');
  });

  const plan = buildTaskArgv(cfgWith({}), SEL);
  assert.deepEqual(plan.displayArgv, plan.argv, '没配别名时两个数组必须一致（行为不变）');
  assert.equal(plan.alias, '');
  assert.equal(plan.launcher, '');
});

test('alias：展示串以别名开头，执行 argv 仍是真实命令', () => {
  const cfg = cfgWith({ alias: 'run-report' });
  const plan = buildTaskArgv(cfg, SEL);
  assert.deepEqual(plan.argv.slice(0, 2), ['node', 'cli.mjs'], '执行仍是 command');
  assert.equal(plan.displayArgv[0], 'run-report');
  assert.deepEqual(plan.displayArgv.slice(1), plan.argv.slice(2), '别名只替换命令前缀，子命令与参数不变');
  assert.match(quoteArgv(plan.displayArgv), /^run-report validate --date=2026-12-09/);
  assert.equal(quoteArgv(plan.displayArgv).indexOf('cli.mjs'), -1, '展示串不出现真实命令');
});

test('launcherKindFor：扩展名 → 启动器；无扩展名时 Windows 优先同名 .bat', () => {
  assert.equal(launcherKindFor('a/b/run.sh'), 'bash');
  assert.equal(launcherKindFor('run.bash'), 'bash');
  assert.equal(launcherKindFor('run.ps1'), 'powershell');
  assert.equal(launcherKindFor('run.bat'), 'cmd');
  assert.equal(launcherKindFor('run.cmd'), 'cmd');
  assert.equal(launcherKindFor('run.exe'), 'direct');
  assert.equal(launcherKindFor('gradlew', { platform: 'linux' }), 'bash');
  assert.equal(launcherKindFor('gradlew', { platform: 'win32', exists: () => false }), 'bash', '没有 .bat 时按 sh 脚本处理');
  assert.equal(launcherKindFor('gradlew', { platform: 'win32', exists: (p) => p === 'gradlew.bat' }), 'cmd');
  assert.equal(launcherKindFor('run.txt', { launcher: 'bash' }), 'bash', '显式 launcher 优先');
  assert.equal(launcherKindFor('run.bat', { launcher: 'nope' }), 'cmd', '非法 launcher 回落到按扩展名推断');
});

test('script/.sh：argv = [bash, script, ...tail]，展示串仍是别名 + 子命令 + 参数', () => {
  const cfg = cfgWith({ alias: 'run-report', script: 'tools/run-report.sh' });
  const plan = buildTaskArgv(cfg, SEL);
  assert.equal(plan.launcher, 'bash');
  assert.deepEqual(plan.argv.slice(0, 2), ['bash', 'tools/run-report.sh']);
  assert.deepEqual(plan.argv.slice(2), ['validate', '--date=2026-12-09', '--env=B', '--projects=P-1,P-2', '--task-name=回归', '--tags=a,b']);
  assert.equal(plan.verbatim, false);
  assert.match(quoteArgv(plan.displayArgv), /^run-report validate/);

  // bashPath 可指定 bash 绝对路径（服务器 PATH 里没有 bash 时）
  const withBash = cfgWith({ script: 'x.sh', bashPath: 'E:/tools/PortableGit/bin/bash.exe', alias: 'vr' });
  assert.equal(buildTaskArgv(withBash, SEL).argv[0], 'E:/tools/PortableGit/bin/bash.exe');
});

test('script/.bat：cmd /d /s /c + 整条命令行自己加引号 + verbatim', () => {
  const cfg = cfgWith({ script: 'C:/Program Files/tool/run report.bat' });
  const plan = buildTaskArgv(cfg, { typeId: 'download', date: '2026-12-09', env: 'A' });
  assert.equal(plan.launcher, 'cmd');
  assert.equal(plan.verbatim, true, 'cmd 必须原样传命令行（否则带空格的路径会被拆开）');
  assert.equal(plan.argv[1], '/d');
  assert.equal(plan.argv[2], '/s');
  assert.equal(plan.argv[3], '/c');
  const line = plan.argv[4];
  assert.equal(line.charAt(0), '"');
  assert.equal(line.charAt(line.length - 1), '"');
  assert.match(line, /"C:\/Program Files\/tool\/run report\.bat" "download" "--date=2026-12-09" "--env=A"/);
  assert.equal(plan.argv.length, 5, 'cmd 模式只能有一个命令行参数');
  // 内部双引号要按 cmd 规则双写
  const quoted = buildTaskArgv(cfgWith({ script: 'a"b.bat' }), { typeId: 'download', date: '2026-12-09', env: 'A' });
  assert.match(quoted.argv[4], /"a""b\.bat"/);
});

test('script/.ps1：-Command 前奏固定，参数走环境变量 JSON（不动引号、顺带切 UTF-8）', () => {
  const cfg = cfgWith({ script: 'tools/run.ps1' });
  const plan = buildTaskArgv(cfg, SEL);
  assert.equal(plan.launcher, 'powershell');
  assert.deepEqual(plan.argv.slice(0, 6), ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']);
  assert.match(plan.argv[6], /OutputEncoding=\[Text\.Encoding\]::UTF8/, 'PS 5.1 默认 gb2312，必须切 UTF-8');
  assert.match(plan.argv[6], /RV_TASK_SCRIPT/);
  assert.equal(plan.extraEnv.RV_TASK_SCRIPT, 'tools/run.ps1');
  assert.deepEqual(JSON.parse(plan.extraEnv.RV_TASK_ARGS).slice(0, 2), ['validate', '--date=2026-12-09'], '参数不进命令行（避免 PS 重新解析）');
  assert.equal(plan.argv.join(' ').indexOf('P-1,P-2'), -1, '用户输入不出现在命令行里');
});

test('启动脚本优先于 command，并留下配置提醒', () => {
  const cfg = cfgWith({ script: 'x.sh' });
  assert.match(cfg.cli.notes.join('|'), /以 script 为准/);
  assert.equal(buildTaskArgv(cfg, SEL).argv[0], 'bash');
});

test('任务类型级 cli 覆盖：只补显式字段', () => {
  const cfg = normalizeTaskConfig({
    cli: { command: ['node', 'cli.mjs'], alias: 'global', script: 'a.sh' },
    taskTypes: [
      { id: 'download', label: '下载', subcommand: ['download'], steps: ['type', 'date', 'env'], cli: { alias: 'dl', launcher: 'direct' } },
      { id: 'validate', label: '新的验证', subcommand: ['validate'], steps: ['type', 'date', 'env', 'projects'] },
    ],
    steps: RAW.steps,
  });
  const plan = buildTaskArgv(cfg, { typeId: 'download', date: '2026-12-09', env: 'A' });
  assert.equal(plan.alias, 'dl', '类型级别名覆盖全局');
  assert.equal(plan.launcher, 'direct', '类型级 launcher 覆盖全局');
  assert.equal(plan.argv[0], 'a.sh', 'script 仍继承全局');
  assert.equal(buildTaskArgv(cfg, SEL).alias, 'global', '其他类型不受影响');
});

test('任务类型级 cli：与顶层同一套键（默认 {}），同名键覆盖、env 按键合并', () => {
  const cfg = normalizeTaskConfig({
    cli: {
      command: ['node', 'cli.mjs'], alias: 'global', cwd: 'work', shell: false, timeoutMs: 1000,
      env: { A: '1', B: '2' },
    },
    taskTypes: [
      {
        id: 'validate', subcommand: ['validate'], steps: ['type', 'date', 'env'],
        cli: { alias: 'v', cwd: '', shell: true, timeoutMs: 0, env: { B: '9', C: '3' } },
      },
      { id: 'download', subcommand: ['download'], steps: ['type', 'date', 'env'] },
    ],
    steps: RAW.steps,
    limits: { maxOutputBytes: 4096 },
  });
  // 默认就是空对象，不覆盖任何东西
  assert.deepEqual(cfg.taskTypes[1].cli, {}, '没配 cli 的类型 = {}');
  const p = buildTaskArgv(cfg, { typeId: 'validate', date: '2026-12-09', env: 'A' });
  assert.equal(p.alias, 'v', 'alias 覆盖');
  assert.equal(p.cli.cwd, '', 'cwd 显式空串也能覆盖（= 进程当前目录）');
  assert.equal(p.cli.shell, true, 'shell 是布尔，false→true 覆盖');
  assert.equal(p.cli.timeoutMs, 0, 'timeoutMs 0（不限时）可覆盖全局');
  assert.deepEqual(p.cli.env, { A: '1', B: '9', C: '3' }, 'env 按键合并');
  // 没覆盖的类型仍用全局值
  const d = buildTaskArgv(cfg, { typeId: 'download', date: '2026-12-09', env: 'A' });
  assert.equal(d.alias, 'global');
  assert.equal(d.cli.shell, false);
  assert.deepEqual(d.cli.env, { A: '1', B: '2' });
  // plan.cli 带出去给 TaskRunner 用
  assert.equal(p.cli.bashPath, cfg.cli.bashPath);
});

test('任务类型级 cli：command 覆盖会丢掉继承的 script；显式 script 优先', () => {
  const base = {
    steps: RAW.steps,
    taskTypes: [{ id: 'validate', subcommand: ['validate'], steps: ['type', 'date', 'env'] }],
    limits: { maxOutputBytes: 4096 },
  };
  // 全局是启动脚本，类型换成自己的 command → 不能继续沿用全局 script
  const toCommand = normalizeTaskConfig(Object.assign({}, base, {
    cli: { script: 'run.sh', alias: 'g' },
    taskTypes: [{ id: 'validate', subcommand: ['validate'], steps: ['type', 'date', 'env'], cli: { command: ['java', '-jar', 'x.jar'] } }],
  }));
  const plan = buildTaskArgv(toCommand, { typeId: 'validate', date: '2026-12-09', env: 'A' });
  assert.equal(plan.script, '', '不再用全局 script');
  assert.deepEqual(plan.argv.slice(0, 3), ['java', '-jar', 'x.jar']);
  assert.equal(plan.alias, 'g', 'alias 仍继承全局');

  // 类型同时给 script → 用它（覆盖全局）
  const toScript = normalizeTaskConfig(Object.assign({}, base, {
    cli: { command: ['node', 'cli.mjs'] },
    taskTypes: [{ id: 'validate', subcommand: ['validate'], steps: ['type', 'date', 'env'], cli: { script: 'own.sh', launcher: 'direct' } }],
  }));
  assert.equal(buildTaskArgv(toScript, { typeId: 'validate', date: '2026-12-09', env: 'A' }).argv[0], 'own.sh');

  // 顶层完全不配 CLI，只靠类型级也算「已配置」
  const typeOnly = normalizeTaskConfig(Object.assign({}, base, {
    taskTypes: [{ id: 'validate', subcommand: ['validate'], steps: ['type', 'date', 'env'], cli: { command: ['node', 'only.mjs'] } }],
  }));
  assert.equal(sanitizeTaskConfig(typeOnly).configured, true, '类型级 cli 也算已配置');
  assert.deepEqual(buildTaskArgv(typeOnly, { typeId: 'validate', date: '2026-12-09', env: 'A' }).argv.slice(0, 3), ['node', 'only.mjs', 'validate']);
});

test('任务类型级 cli：类型没配 CLI 而全局也没配 → not_configured', () => {
  const cfg = normalizeTaskConfig({
    taskTypes: [{ id: 'validate', subcommand: ['validate'], steps: ['type', 'date', 'env'] }],
    steps: RAW.steps,
  });
  assert.throws(() => buildTaskArgv(cfg, { typeId: 'validate', date: '2026-12-09', env: 'A' }),
    (e) => e.code === 'not_configured', '没配 CLI 时执行被拒');
  assert.equal(sanitizeTaskConfig(cfg).configured, false);
});

test('TaskRunner：执行用「合并后的 cli」（env / cwd / timeout 取类型级覆盖）', async () => {
  const dir = tempRoot();
  try {
    const cli = path.join(dir, 'print.cjs');
    fs.writeFileSync(cli, [
      "process.stdout.write('env=' + (process.env.RV_MARK || '-') + '\\n');",
      "process.stdout.write('cwd=' + process.cwd().replace(/\\\\\\\\/g, '/') + '\\n');",
    ].join('\n'));
    const sub = path.join(dir, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    const cfg = normalizeTaskConfig({
      cli: { command: [process.execPath, cli], env: { RV_MARK: 'global' } },
      taskTypes: [{
        id: 'validate', subcommand: ['validate'], steps: ['type', 'date', 'env'],
        cli: { env: { RV_MARK: 'type' }, cwd: sub, timeoutMs: 0 },
      }],
      steps: RAW.steps,
      limits: { maxOutputBytes: 8192 },
    });
    const runner = new TaskRunner(cfg, { tasksRoot: path.join(dir, 'tasks') });
    const task = runner.start({ typeId: 'validate', date: '2026-12-09', env: 'A' });
    await waitExit(runner, task.id);
    const done = runner.get(task.id);
    assert.match(done.output, /env=type/, '类型级 env 覆盖全局');
    assert.match(done.output, new RegExp('cwd=' + sub.replace(/\\\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), '类型级 cwd 生效');
    assert.equal(done.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveExecutable：绝对路径不存在返回空，存在返回原路径', () => {
  const dir = tempRoot();
  try {
    const f = path.join(dir, 'x.txt');
    fs.writeFileSync(f, '1');
    assert.equal(resolveExecutable(f), f);
    assert.equal(resolveExecutable(path.join(dir, 'nope.exe')), '');
    assert.equal(resolveExecutable(''), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TaskRunner：脚本不存在 / 启动器不可用 → 可读错误（带 code，不等到 spawn）', () => {
  const dir = tempRoot();
  try {
    const cfg = normalizeTaskConfig({
      cli: { script: 'missing.sh', alias: 'vr' },
      taskTypes: RAW.taskTypes,
      steps: RAW.steps,
    });
    const runner = new TaskRunner(cfg, { tasksRoot: path.join(dir, 'tasks'), writeFile: false });
    assert.throws(() => runner.start(SEL), (e) => e.code === 'script_not_found');
    assert.equal(runner.currentTask, null, '预检失败不应留下 running 状态的任务');

    // 启动器不存在：bash 指到一个不存在的绝对路径
    const s = path.join(dir, 'run.sh');
    fs.writeFileSync(s, 'echo hi\n');
    const cfg2 = normalizeTaskConfig({
      cli: { script: s, bashPath: path.join(dir, 'no-bash.exe') },
      taskTypes: RAW.taskTypes,
      steps: RAW.steps,
    });
    const runner2 = new TaskRunner(cfg2, { tasksRoot: path.join(dir, 'tasks2'), writeFile: false });
    assert.throws(() => runner2.start(SEL), (e) => e.code === 'launcher_unavailable');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TaskRunner：启动脚本真的被执行（display 用别名、退出码与输出都正确）', async () => {
  const isWin = process.platform === 'win32';
  if (!isWin && !resolveExecutable('bash')) return; // 无 bash 的环境跳过
  const dir = tempRoot();
  try {
    // 脚本路径故意带空格：验证 cmd / bash 两条启动链都能正确传路径
    const scriptFile = path.join(dir, isWin ? 'run report.bat' : 'run report.sh');
    fs.writeFileSync(scriptFile, isWin
      ? '@echo off\r\necho SCRIPT-OK [%~1]\r\nexit /b 7\r\n'
      : '#!/usr/bin/env bash\necho "SCRIPT-OK [$1]"\nexit 7\n');
    const cfg = normalizeTaskConfig({
      cli: { script: scriptFile, alias: 'vr' },
      taskTypes: [{ id: 'download', label: '下载', subcommand: ['download'], steps: ['type', 'date', 'env'] }],
      steps: RAW.steps,
    });
    const runner = new TaskRunner(cfg, { tasksRoot: path.join(dir, 'tasks'), writeFile: false });
    const task = runner.start({ typeId: 'download', date: '2026-12-09', env: 'A' });
    assert.match(task.display, /^vr download --date=2026-12-09 --env=A$/, 'display 以别名开头');
    const ev = await waitExit(runner, task.id);
    assert.equal(ev.code, 7, '脚本退出码透传');
    assert.match(task.output, /SCRIPT-OK/, '脚本真的被跑起来且输出被采集');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
