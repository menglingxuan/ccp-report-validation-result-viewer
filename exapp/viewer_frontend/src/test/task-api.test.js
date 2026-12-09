// 验证任务接口集成测试：/api/task/config | preview | run | stream(SSE) | cancel | log
// 用一个临时的「假 CLI」（node 脚本）跑通完整链路，不依赖真实验证器。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 31000 + Math.floor(Math.random() * 8000);
const BASE = 'http://127.0.0.1:' + PORT;

function startServer(dataRoot, taskConfigFile) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: SRC,
    env: Object.assign({}, process.env, {
      REPORT_VIEWER_PORT: String(PORT),
      REPORT_VIEWER_AUDIT: '0',
      REPORT_VIEWER_WEBROOT: dataRoot,
      REPORT_VIEWER_TASK_CONFIG: taskConfigFile,
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout: ' + out)), 15000);
    child.stdout.on('data', (d) => {
      out += String(d);
      if (out.includes('Started:')) { clearTimeout(timer); resolve(child); }
    });
    child.stderr.on('data', (d) => { out += String(d); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

// 读 SSE 直到收到指定类型的事件（或超时）
async function readSse(url, untilType, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 10000);
  const events = [];
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const raw = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const line = raw.split('\n').find((l) => l.startsWith('data: '));
        if (!line) continue;
        const ev = JSON.parse(line.slice(6));
        events.push(ev);
        if (ev.type === untilType) { ctrl.abort(); return events; }
      }
    }
  } catch (e) {
    if (e && e.name !== 'AbortError') throw e;
  } finally {
    clearTimeout(timer);
  }
  return events;
}

test('验证任务接口：配置不下发命令 / 预览等于执行 / SSE 流式输出 / 取消 / 下载', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-taskapi-'));
  const cliFile = path.join(root, 'fake-cli.cjs');
  fs.writeFileSync(cliFile, [
    "const argv = process.argv.slice(2);",
    "process.stdout.write('\\u001b[32mHELLO\\u001b[0m ' + argv.join('|') + '\\n');",
    "if (argv.includes('--slow')) { setTimeout(function () { process.stdout.write('slow-done\\n'); }, 3000); }",
    "else { process.stdout.write('bye\\n'); }",
  ].join('\n'));

  const taskCfg = {
    enabled: true,
    cli: { command: [process.execPath, cliFile] },
    taskTypes: [
      { id: 'download', label: '下载报告', subcommand: ['download'], steps: ['type', 'date', 'env'] },
      { id: 'validate', label: '新的验证', subcommand: ['validate'], steps: ['type', 'date', 'env', 'projects', 'options', 'meta', 'warnings'] },
    ],
    steps: {
      date: { flag: '--date', defaultOffsetDays: -1 },
      env: { flag: '--env', default: 'A', values: [{ id: 'A' }, { id: 'B' }, { id: 'C' }] },
      projects: { flag: '--projects', separator: ',', required: true, maxItems: 10 },
      meta: { name: { flag: '--task-name' }, desc: { flag: '--task-desc' }, tags: { flag: '--tags' } },
    },
    extraOptions: [
      { id: 'slow', label: 'slow', args: ['--slow'] },
      { id: 'force', label: 'force', args: ['--force'] },
    ],
    warnings: [{ id: 'w', level: 'warn', text: '注意：这是提醒' }],
  };
  const cfgFile = path.join(root, 'task-config.json');
  fs.writeFileSync(cfgFile, JSON.stringify(taskCfg, null, 2));

  const child = await startServer(root, cfgFile);
  const post = (p, body) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const selection = (extra) => Object.assign({
    typeId: 'validate', date: '2026-12-09', env: 'B', projects: 'P-1 P-2', options: [], meta: {}, acknowledged: true,
  }, extra || {});

  try {
    // 1) 配置：给浏览器看的视图里没有命令行本身
    const cfgRes = await fetch(BASE + '/api/task/config');
    const cfg = await cfgRes.json();
    assert.equal(cfg.ok, true);
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.configured, true);
    assert.equal(cfg.cli, undefined, 'cli 不能下发给浏览器');
    assert.equal(JSON.stringify(cfg).indexOf('fake-cli.cjs'), -1, '不泄露命令入口');
    assert.deepEqual(cfg.taskTypes.map((t) => t.id), ['download', 'validate']);
    assert.equal(cfg.warnings.length, 1);

    // 2) 预览：与真正执行拼出的命令行一致
    const pv = await (await post('/api/task/preview', selection())).json();
    assert.equal(pv.ok, true);
    assert.match(pv.display, /validate --date 2026-12-09 --env B --projects P-1,P-2/);
    assert.equal(pv.projectCount, 2);

    // 3) 预览：不完整也返回部分命令（complete=false），执行则严格拒绝
    const pvFull = await (await post('/api/task/preview', selection())).json();
    assert.equal(pvFull.complete, true, '参数齐备时 complete=true');
    const pvEmpty = await post('/api/task/preview', selection({ projects: '' }));
    assert.equal(pvEmpty.status, 200, '预览允许不完整');
    const pvEmptyBody = await pvEmpty.json();
    assert.equal(pvEmptyBody.complete, false);
    assert.ok(pvEmptyBody.problems.indexOf('projects') !== -1, 'problems 要指出缺什么');
    assert.equal(pvEmptyBody.display.indexOf('--projects'), -1, '缺项目时就不带这个 flag');
    const noProj = await post('/api/task/run', selection({ projects: '' }));
    assert.equal(noProj.status, 400);
    assert.equal((await noProj.json()).code, 'projects');
    const noAck = await post('/api/task/run', selection({ acknowledged: false }));
    assert.equal(noAck.status, 400);
    assert.equal((await noAck.json()).code, 'ack');

    // 4) 执行 + SSE：快照 → 分块（含 ANSI）→ 退出
    const runRes = await post('/api/task/run', selection());
    assert.equal(runRes.status, 200);
    const run = await runRes.json();
    assert.equal(run.ok, true);
    assert.ok(run.id);
    const events = await readSse(BASE + '/api/task/stream?id=' + encodeURIComponent(run.id), 'exit');
    assert.equal(events[0].type, 'snapshot');
    const exit = events.find((e) => e.type === 'exit');
    assert.ok(exit, '应收到 exit 事件');
    assert.equal(exit.status, 'success');
    assert.equal(exit.code, 0);
    const text = events.filter((e) => e.type === 'chunk').map((e) => e.text).join('');
    assert.match(text, /\u001b\[32mHELLO\u001b\[0m/, 'ANSI 转义要原样传下去（前端负责着色）');
    assert.match(text, /validate\|--date\|2026-12-09\|--env\|B\|--projects\|P-1,P-2/);

    // 5) 日志下载：原始文本
    const logRes = await fetch(BASE + '/api/task/log?id=' + encodeURIComponent(run.id));
    assert.equal(logRes.status, 200);
    assert.match(await logRes.text(), /HELLO/);

    // 6) 并发：慢任务执行期间再起一个 → 409
    const slow = await (await post('/api/task/run', selection({ options: ['slow'], acknowledged: true }))).json();
    assert.equal(slow.ok, true);
    const busy = await post('/api/task/run', selection());
    assert.equal(busy.status, 409);
    assert.equal((await busy.json()).code, 'busy');

    // 7) 取消：整棵进程树被杀，状态 cancelled
    const cancelRes = await post('/api/task/cancel', { id: slow.id });
    assert.equal(cancelRes.status, 200);
    const slowEvents = await readSse(BASE + '/api/task/stream?id=' + encodeURIComponent(slow.id), 'exit', 9000);
    const slowExit = slowEvents.find((e) => e.type === 'exit');
    assert.ok(slowExit, '取消后应收到 exit');
    assert.equal(slowExit.status, 'cancelled');

    // 8) 取消后可以再跑
    const again = await (await post('/api/task/run', selection())).json();
    assert.equal(again.ok, true);
    await readSse(BASE + '/api/task/stream?id=' + encodeURIComponent(again.id), 'exit');

    // 9) 未知任务 id
    assert.equal((await fetch(BASE + '/api/task/stream?id=nope')).status, 404);
    assert.equal((await fetch(BASE + '/api/task/log?id=nope')).status, 404);
  } finally {
    child.kill();
  }
});

test('验证任务接口：未配置 CLI 时向导保持禁用（configured=false）', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-taskapi2-'));
  const cfgFile = path.join(root, 'task-config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ enabled: true, cli: { command: [] }, taskTypes: [{ id: 'x', label: 'x' }] }));
  const port = PORT + 1;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: SRC,
    env: Object.assign({}, process.env, {
      REPORT_VIEWER_PORT: String(port), REPORT_VIEWER_AUDIT: '0',
      REPORT_VIEWER_WEBROOT: root, REPORT_VIEWER_TASK_CONFIG: cfgFile,
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('start timeout: ' + out)), 15000);
      child.stdout.on('data', (d) => { out += String(d); if (out.includes('Started:')) { clearTimeout(timer); resolve(); } });
      child.stderr.on('data', (d) => { out += String(d); });
    });
    const cfg = await (await fetch('http://127.0.0.1:' + port + '/api/task/config')).json();
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.configured, false, '没有 cli.command 时前端应隐藏入口');
    const r = await fetch('http://127.0.0.1:' + port + '/api/task/run', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ typeId: 'x', date: '2026-12-09', env: 'A' }),
    });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).code, 'not_configured');
  } finally {
    child.kill();
  }
});
