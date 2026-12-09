// 验证任务核心模块单测：配置规范化 / 项目 id 解析 / 命令行拼接 / 执行器状态机。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeTaskConfig, sanitizeTaskConfig, parseProjectIds, isValidProjectId,
  buildTaskArgv, quoteArgv, TaskRunner, TASK_STEPS,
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
  assert.equal(sanitizeTaskConfig(normalizeTaskConfig({})).configured, false);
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
    '--date', '2026-12-09',
    '--env', 'B',
    '--projects', 'P-1,P-2',
    '--task-name', '回归',
    '--tags', 'a,b',
    '--log-level', 'trace',
  ]);
  assert.equal(plan.projectCount, 2);
  assert.equal(plan.warnings.length, 1);
  assert.equal(quoteArgv(plan.argv).indexOf('"回归"') === -1, true, '无空格的中文不需要引号');
  assert.equal(quoteArgv(['a b']), '"a b"');
});

test('buildTaskArgv：下载报告只有 3 步 —— 不带项目 / 元信息 / 额外参数', () => {
  const plan = buildTaskArgv(CFG, { typeId: 'download', date: '2026-12-09', env: 'A', projects: 'IGNORED', options: ['force'] });
  assert.deepEqual(plan.argv, ['node', 'cli.mjs', 'download', '--date', '2026-12-09', '--env', 'A']);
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
  const i = plan.argv.indexOf('--task-desc');
  assert.notEqual(i, -1);
  assert.equal(plan.argv[i + 1], '第一行 第二行 X');
  assert.equal(plan.argv.indexOf('--task-name'), -1, '空名称不传');
  assert.equal(plan.argv.indexOf('--tags'), -1, '空标签不传');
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
