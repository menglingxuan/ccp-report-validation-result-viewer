// 验证任务（Validation Task）核心模块 —— 与 HTTP / 前端完全解耦，便于单测。
//
// 职责：
//   ① normalizeTaskConfig()：把 task-config.json 规范化（补默认值、丢掉不认识的步骤）；
//   ② sanitizeTaskConfig()：给浏览器看的视图（**去掉 cli.command / cwd / env 等服务器侧信息**）；
//   ③ parseProjectIds()：把多行文本 / 逗号 / 空格分隔的项目 id 归一成去重数组；
//   ④ buildTaskArgv()：按配置把「向导里的选择」拼成完整命令行（前端永远不能自造参数）；
//   ⑤ TaskRunner：spawn 子进程、按块广播输出（保留原始 ANSI 转义）、支持取消、落盘日志。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import crypto from 'node:crypto';

// 向导支持的全部步骤（顺序即默认顺序）
export const TASK_STEPS = ['type', 'date', 'env', 'projects', 'options', 'meta', 'warnings'];
// 任何任务类型都至少有的三步（任务类型 / 日期 / 环境）
export const BASE_TASK_STEPS = ['type', 'date', 'env'];

const MAX_KEEP_TASKS = 20;

function obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
function arr(v) { return Array.isArray(v) ? v : []; }
function str(v, dflt) { return typeof v === 'string' ? v : (dflt == null ? '' : dflt); }
function posInt(v, dflt) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : dflt;
}

/** 配置规范化：永远返回一个可直接使用的对象，坏输入只会退化成默认值。 */
export function normalizeTaskConfig(raw) {
  const r = obj(raw);
  const cliRaw = obj(r.cli);
  // command 支持 ["node","x.mjs"] 与 "node" 两种写法；空数组 = 未配置
  const command = arr(cliRaw.command).map(String).filter(Boolean);
  const single = str(cliRaw.command).trim();
  const cli = {
    command: command.length ? command : (single ? [single] : []),
    cwd: str(cliRaw.cwd).trim(),
    shell: cliRaw.shell === true,
    timeoutMs: posInt(cliRaw.timeoutMs, 0),
    env: Object.assign({}, obj(cliRaw.env)),
  };

  const types = arr(r.taskTypes)
    .map(function (t, i) {
      const o = obj(t);
      const id = str(o.id).trim() || ('type' + (i + 1));
      const steps = arr(o.steps).map(String).filter(function (s) { return TASK_STEPS.indexOf(s) !== -1; });
      // 类型专属提醒：与全局 warnings 分开配置（全局用 when 圈定类型）
      const ownWarnings = arr(o.warnings).map(function (w, wi) {
        const x = obj(w);
        return {
          id: str(x.id).trim() || (id + '-warn' + (wi + 1)),
          level: str(x.level, 'info').trim() === 'warn' ? 'warn' : 'info',
          text: str(x.text).trim(),
          when: [],
        };
      }).filter(function (w) { return !!w.text; });
      return {
        id: id,
        label: str(o.label).trim() || id,
        subcommand: arr(o.subcommand).map(String).filter(Boolean),
        steps: steps.length ? steps : BASE_TASK_STEPS,
        warnings: ownWarnings,
      };
    })
    .filter(function (t) { return !!t.id; });

  const stepsRaw = obj(r.steps);
  const dateRaw = obj(stepsRaw.date);
  const envRaw = obj(stepsRaw.env);
  const projRaw = obj(stepsRaw.projects);
  const metaRaw = obj(stepsRaw.meta);
  const steps = {
    date: {
      flag: str(dateRaw.flag, '--date').trim() || '--date',
      defaultOffsetDays: Number.isFinite(Number(dateRaw.defaultOffsetDays)) ? Math.trunc(Number(dateRaw.defaultOffsetDays)) : -1,
    },
    env: {
      flag: str(envRaw.flag, '--env').trim() || '--env',
      default: str(envRaw.default).trim(),
      values: arr(envRaw.values).map(function (v) {
        if (typeof v === 'string') return { id: v, label: v, desc: '' };
        const o = obj(v);
        return { id: str(o.id).trim(), label: str(o.label).trim() || str(o.id).trim(), desc: str(o.desc).trim() };
      }).filter(function (v) { return !!v.id; }),
    },
    projects: {
      flag: str(projRaw.flag, '--projects').trim() || '--projects',
      separator: str(projRaw.separator, ',').trim() || ',',
      required: projRaw.required !== false,
      maxItems: posInt(projRaw.maxItems, 2000),
    },
    meta: {
      name: { flag: str(obj(metaRaw.name).flag, '--task-name').trim() || '--task-name', maxLength: posInt(obj(metaRaw.name).maxLength, 120) },
      desc: { flag: str(obj(metaRaw.desc).flag, '--task-desc').trim() || '--task-desc', maxLength: posInt(obj(metaRaw.desc).maxLength, 4000) },
      tags: { flag: str(obj(metaRaw.tags).flag, '--tags').trim() || '--tags', maxLength: posInt(obj(metaRaw.tags).maxLength, 200), separator: str(obj(metaRaw.tags).separator, ',').trim() || ',' },
    },
  };

  const extraOptions = arr(r.extraOptions).map(function (o, i) {
    const x = obj(o);
    const id = str(x.id).trim() || ('opt' + (i + 1));
    return { id: id, label: str(x.label).trim() || id, args: arr(x.args).map(String) };
  }).filter(function (o) { return o.args.length > 0; });

  const warnings = arr(r.warnings).map(function (w, i) {
    const x = obj(w);
    return {
      id: str(x.id).trim() || ('warn' + (i + 1)),
      level: (str(x.level, 'info').trim() === 'warn' ? 'warn' : 'info'),
      text: str(x.text).trim(),
      when: arr(x.when).map(String),
    };
  }).filter(function (w) { return !!w.text; });

  const limitsRaw = obj(r.limits);
  return {
    enabled: r.enabled !== false,
    cli: cli,
    taskTypes: types,
    steps: steps,
    extraOptions: extraOptions,
    warnings: warnings,
    limits: {
      maxOutputBytes: posInt(limitsRaw.maxOutputBytes, 5 * 1024 * 1024),
      allowConcurrent: limitsRaw.allowConcurrent === true,
    },
  };
}

/** 下发给浏览器的视图：不含命令行本身（避免把服务器路径 / 环境变量暴露给客户端）。 */
export function sanitizeTaskConfig(cfg) {
  const c = cfg || normalizeTaskConfig({});
  return {
    enabled: c.enabled === true,
    configured: arr(c.cli.command).length > 0,
    taskTypes: c.taskTypes.map(function (t) {
      return { id: t.id, label: t.label, steps: t.steps.slice(), subcommand: t.subcommand.slice(), warnings: t.warnings.map(function (w) { return { id: w.id, level: w.level, text: w.text }; }) };
    }),
    steps: {
      date: { flag: c.steps.date.flag, defaultOffsetDays: c.steps.date.defaultOffsetDays },
      env: { flag: c.steps.env.flag, default: c.steps.env.default, values: c.steps.env.values.map(function (v) { return { id: v.id, label: v.label, desc: v.desc || '' }; }) },
      projects: { flag: c.steps.projects.flag, required: c.steps.projects.required, maxItems: c.steps.projects.maxItems },
      meta: {
        name: { flag: c.steps.meta.name.flag, maxLength: c.steps.meta.name.maxLength },
        desc: { flag: c.steps.meta.desc.flag, maxLength: c.steps.meta.desc.maxLength },
        tags: { flag: c.steps.meta.tags.flag, maxLength: c.steps.meta.tags.maxLength },
      },
    },
    extraOptions: c.extraOptions.map(function (o) { return { id: o.id, label: o.label, args: o.args.slice() }; }),
    warnings: c.warnings.map(function (w) { return { id: w.id, level: w.level, text: w.text, when: w.when.slice() }; }),
    limits: { maxOutputBytes: c.limits.maxOutputBytes, allowConcurrent: c.limits.allowConcurrent },
  };
}

/**
 * 项目 id 输入归一：换行 / 逗号 / 分号 / 空白都可作分隔符；去重（保持首次出现顺序）并丢掉空项。
 * 返回值里带 duplicates，前端可以提示「已自动去重 N 个」。
 */
export function parseProjectIds(text) {
  const raw = String(text == null ? '' : text);
  const parts = raw.split(/[\s,;，；]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  const seen = new Set();
  const ids = [];
  let duplicates = 0;
  parts.forEach(function (p) {
    if (seen.has(p)) { duplicates += 1; return; }
    seen.add(p);
    ids.push(p);
  });
  return { ids: ids, duplicates: duplicates, total: parts.length };
}

/** 单个 id 的字符约束：允许字母数字与 . _ : - / ，其余一律拒绝（防止拼出额外参数）。 */
export function isValidProjectId(id) {
  return /^[A-Za-z0-9._:/-]{1,120}$/.test(String(id));
}

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// 单行文本（任务名 / 描述 / 标签）：去掉控制字符，保留可见内容
function cleanLine(value, maxLength, label) {
  const s = String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!s) return '';
  if (s.length > maxLength) throw fail('too_long', label + ' 超过 ' + maxLength + ' 个字符');
  return s;
}
/**
 * 把向导里的选择拼成完整命令行。
 * @param {object} cfg normalizeTaskConfig() 的结果
 * @param {object} sel { typeId, date, env, projects(string|string[]), options(string[]), meta{name,desc,tags} }
 * @param {object} [opts] { partial:true } —— 预览用：缺什么就跳过什么，不报错（前端常驻显示命令预览）
 * @returns {{argv:string[], cwd:string, type:object, warnings:Array, problems:string[]}}
 */
export function buildTaskArgv(cfg, sel, opts) {
  const c = cfg || normalizeTaskConfig({});
  const s = obj(sel);
  const partial = !!(opts && opts.partial);
  const problems = [];
  if (!c.enabled) throw fail('disabled', '验证任务功能未启用');
  if (!c.cli.command.length) throw fail('not_configured', '未配置 CLI 命令（task-config.json → cli.command）');

  const typeId = str(s.typeId).trim();
  const type = c.taskTypes.find(function (t) { return t.id === typeId; });
  if (!type) throw fail('type', '未知的任务类型：' + (typeId || '(空)'));

  const argv = c.cli.command.concat(type.subcommand);

  // 项目 id 先归一，后面 required / maxItems 都基于它判断
  const projInput = Array.isArray(s.projects) ? s.projects.join(',') : str(s.projects);
  const parsed = parseProjectIds(projInput);
  const ids = parsed.ids;

  type.steps.forEach(function (step) {
    if (step === 'type' || step === 'options' || step === 'warnings') return;
    if (step === 'date') {
      const date = str(s.date).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        if (partial) { problems.push('date'); return; }
        throw fail('date', '请选择报告日期（YYYY-MM-DD）');
      }
      argv.push(c.steps.date.flag, date);
      return;
    }
    if (step === 'env') {
      const env = str(s.env).trim() || c.steps.env.default;
      const known = c.steps.env.values.map(function (v) { return v.id; });
      if (!env || known.indexOf(env) === -1) {
        if (partial) { problems.push('env'); return; }
        throw fail('env', '请选择环境（' + (known.join(' / ') || '未配置') + '）');
      }
      argv.push(c.steps.env.flag, env);
      return;
    }
    if (step === 'projects') {
      if (!ids.length && c.steps.projects.required) {
        if (partial) { problems.push('projects'); return; }
        throw fail('projects', '请至少填写一个验证项目 id');
      }
      if (ids.length > c.steps.projects.maxItems) {
        if (partial) { problems.push('projects'); return; }
        throw fail('projects', '验证项目超过上限 ' + c.steps.projects.maxItems + ' 个');
      }
      const bad = ids.filter(function (id) { return !isValidProjectId(id); });
      if (bad.length) {
        if (partial) { problems.push('projects'); return; }
        throw fail('projects', '存在非法项目 id：' + bad.slice(0, 3).join(', '));
      }
      if (ids.length) argv.push(c.steps.projects.flag, ids.join(c.steps.projects.separator));
      return;
    }
    if (step === 'meta') {
      const name = cleanLine(obj(s.meta).name, c.steps.meta.name.maxLength, '任务名称');
      const desc = cleanLine(obj(s.meta).desc, c.steps.meta.desc.maxLength, '任务描述');
      const tagsRaw = cleanLine(obj(s.meta).tags, c.steps.meta.tags.maxLength, '任务标签');
      if (name) argv.push(c.steps.meta.name.flag, name);
      if (desc) argv.push(c.steps.meta.desc.flag, desc);
      if (tagsRaw) {
        const tags = tagsRaw.split(/[\s,;，；]+/).filter(Boolean).join(c.steps.meta.tags.separator);
        if (tags) argv.push(c.steps.meta.tags.flag, tags);
      }
    }
  });

  // 额外参数：只在任务类型真的包含「额外参数」这一步时追加（如下载报告只有 3 步，不带这些）；
  // 追加顺序按配置里的顺序，勾选顺序不影响命令行。
  const picked = arr(s.options).map(String);
  if (type.steps.indexOf('options') !== -1) {
    c.extraOptions.forEach(function (o) {
      if (picked.indexOf(o.id) !== -1) argv.push.apply(argv, o.args);
    });
  }

  return {
    argv: argv,
    cwd: c.cli.cwd,
    type: type,
    warnings: c.warnings.filter(function (w) { return !w.when.length || w.when.indexOf(type.id) !== -1; })
      .concat(type.warnings || []),
    projectCount: ids.length,
    duplicateProjects: parsed.duplicates,
    problems: problems,
  };
}

/** 展示用命令行（按需加引号，便于复制到真实终端）。 */
export function quoteArgv(argv) {
  return arr(argv).map(function (a) {
    const s = String(a);
    return (/[\s"'`$\\]/.test(s)) ? '"' + s.replace(/"/g, '\\"') + '"' : s;
  }).join(' ');
}

function taskId(now) {
  const d = new Date(now);
  const p = function (n, w) { return String(n).padStart(w || 2, '0'); };
  const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  return 'TSK-' + stamp + '-' + crypto.randomBytes(2).toString('hex');
}

/**
 * 任务执行器：一次只跑一个任务（并发开关见 limits.allowConcurrent），
 * 输出以**原始文本**（保留 ANSI 转义）广播出去，由浏览器自行着色。
 */
export class TaskRunner {
  constructor(cfg, options) {
    const o = options || {};
    this.cfg = cfg || normalizeTaskConfig({});
    this.tasksRoot = o.tasksRoot || path.join(process.cwd(), 'tasks');
    this.spawnImpl = o.spawnImpl || spawn;
    this.now = o.now || Date.now;
    this.tasks = new Map();
    this.order = [];
    this.current = null;
    this.listeners = new Set();
    this.writeFile = o.writeFile !== false;
  }

  onEvent(fn) { this.listeners.add(fn); return function () { this.listeners.delete(fn); }.bind(this); }

  emit(ev) {
    this.listeners.forEach(function (fn) { try { fn(ev); } catch (e) {} });
  }

  get(id) { return this.tasks.get(id) || null; }

  get currentTask() { return this.current ? this.get(this.current) : null; }

  /** 最近任务列表（新的在前）。 */
  list() {
    const self = this;
    return this.order.slice().reverse().map(function (id) {
      const t = self.tasks.get(id);
      return { id: t.id, typeId: t.typeId, status: t.status, startedAt: t.startedAt, endedAt: t.endedAt, code: t.code, display: t.display };
    });
  }

  /** 启动一个任务。校验失败会同步抛出（带 code），并发冲突抛 code='busy'。 */
  start(sel) {
    if (this.current && !this.cfg.limits.allowConcurrent) {
      throw fail('busy', '已有任务正在执行');
    }
    const plan = buildTaskArgv(this.cfg, sel);
    const id = taskId(this.now());
    const dir = path.join(this.tasksRoot, id);
    const task = {
      id: id,
      typeId: plan.type.id,
      argv: plan.argv,
      display: quoteArgv(plan.argv),
      cwd: plan.cwd,
      projectCount: plan.projectCount,
      warnings: plan.warnings,
      status: 'running',
      startedAt: new Date(this.now()).toISOString(),
      endedAt: '',
      code: null,
      signal: null,
      output: '',
      truncated: false,
      cancelRequested: false,
      dir: dir,
      logFile: path.join(dir, 'output.log'),
      stream: null,
      child: null,
      timeoutTimer: null,
    };
    this.tasks.set(id, task);
    this.order.push(id);
    this.current = id;
    this.trimOld();

    if (this.writeFile) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        task.stream = fs.createWriteStream(task.logFile, { flags: 'a' });
      } catch (e) { task.stream = null; }
    }

    const spawnOpts = {
      cwd: plan.cwd || undefined,
      env: Object.assign({}, process.env, this.cfg.cli.env, {
        // 强制彩色：绝大多数 CLI（含 Java / Node / Python）都认这三个变量之一
        FORCE_COLOR: '1',
        CLICOLOR_FORCE: '1',
        TERM: process.env.TERM && process.env.TERM !== 'dumb' ? process.env.TERM : 'xterm-256color',
      }),
      shell: this.cfg.cli.shell === true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    };

    this.emit({ type: 'start', id: id, display: task.display, argv: task.argv.slice(), task: this.publicTask(task) });
    let child;
    try {
      child = this.spawnImpl(task.argv[0], task.argv.slice(1), spawnOpts);
    } catch (e) {
      this.finish(task, { status: 'failed', code: -1, signal: null, error: String((e && e.message) || e) });
      return task;
    }
    task.child = child;

    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const self = this;
    child.stdout.on('data', function (buf) { self.append(task, 'stdout', decoders.stdout.write(buf)); });
    child.stderr.on('data', function (buf) { self.append(task, 'stderr', decoders.stderr.write(buf)); });
    child.on('error', function (e) {
      self.append(task, 'stderr', '\n[启动失败] ' + ((e && e.message) || e) + '\n');
      self.finish(task, { status: 'failed', code: -1, signal: null });
    });
    child.on('close', function (code, signal) {
      const restOut = decoders.stdout.end();
      if (restOut) self.append(task, 'stdout', restOut);
      const restErr = decoders.stderr.end();
      if (restErr) self.append(task, 'stderr', restErr);
      const status = task.cancelRequested ? 'cancelled' : (code === 0 ? 'success' : 'failed');
      self.finish(task, { status: status, code: code, signal: signal });
    });

    if (this.cfg.cli.timeoutMs > 0) {
      task.timeoutTimer = setTimeout(function () {
        task.cancelRequested = true;
        self.kill(task);
      }, this.cfg.cli.timeoutMs);
      if (task.timeoutTimer.unref) task.timeoutTimer.unref();
    }
    return task;
  }

  append(task, streamName, text) {
    if (!text) return;
    const start = task.output.length;
    const max = this.cfg.limits.maxOutputBytes;
    if (!task.truncated && task.output.length + text.length > max) {
      const remain = Math.max(0, max - task.output.length);
      const cut = text.slice(0, remain) + '\n[输出超过 ' + max + ' 字节，后续内容已丢弃]\n';
      task.output += cut;
      task.truncated = true;
      if (task.stream) task.stream.write(cut);
      this.emit({ type: 'chunk', id: task.id, stream: streamName, text: cut, start: start });
      return;
    }
    if (task.truncated) return; // 仍要读管道（否则子进程会被写满阻塞），但不再保留
    task.output += text;
    if (task.stream) task.stream.write(text);
    this.emit({ type: 'chunk', id: task.id, stream: streamName, text: text, start: start });
  }

  /** 取消：整棵进程树一起杀（Windows 下 taskkill /T）。 */
  cancel(id) {
    const task = id ? this.get(id) : this.currentTask;
    if (!task || task.status !== 'running') return false;
    task.cancelRequested = true;
    this.kill(task);
    return true;
  }

  kill(task) {
    const child = task.child;
    if (!child || !child.pid) return;
    try {
      if (process.platform === 'win32') {
        this.spawnImpl('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } else {
        child.kill('SIGTERM');
        setTimeout(function () { try { child.kill('SIGKILL'); } catch (e) {} }, 1500).unref();
      }
    } catch (e) {}
  }

  finish(task, res) {
    if (task.status !== 'running') return;
    if (task.timeoutTimer) { clearTimeout(task.timeoutTimer); task.timeoutTimer = null; }
    task.status = res.status;
    task.code = res.code == null ? null : res.code;
    task.signal = res.signal || null;
    task.endedAt = new Date(this.now()).toISOString();
    task.durationMs = Math.max(0, this.now() - Date.parse(task.startedAt));
    if (res.error) task.error = res.error;
    if (this.current === task.id) this.current = null;
    if (task.stream) {
      try { task.stream.end(); } catch (e) {}
      task.stream = null;
    }
    if (this.writeFile) {
      try {
        fs.writeFileSync(path.join(task.dir, 'summary.json'), JSON.stringify({
          id: task.id, typeId: task.typeId, argv: task.argv, display: task.display,
          status: task.status, code: task.code, signal: task.signal,
          startedAt: task.startedAt, endedAt: task.endedAt, durationMs: task.durationMs,
          truncated: task.truncated, outputBytes: Buffer.byteLength(task.output, 'utf8'),
        }, null, 2) + '\n');
      } catch (e) {}
    }
    this.emit({
      type: 'exit', id: task.id, status: task.status, code: task.code, signal: task.signal,
      durationMs: task.durationMs, truncated: task.truncated, error: task.error || '',
    });
  }

  /** 供 SSE 首帧使用：完整快照（含已产出的输出） */
  publicTask(task) {
    return {
      id: task.id, typeId: task.typeId, status: task.status, display: task.display,
      startedAt: task.startedAt, endedAt: task.endedAt, code: task.code, signal: task.signal,
      output: task.output, truncated: task.truncated, projectCount: task.projectCount,
      durationMs: task.durationMs || 0, error: task.error || '',
    };
  }

  trimOld() {
    while (this.order.length > MAX_KEEP_TASKS) {
      const id = this.order.shift();
      if (id === this.current) { this.order.push(id); break; }
      this.tasks.delete(id);
    }
  }
}
