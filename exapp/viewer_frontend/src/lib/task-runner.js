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
// 启动脚本的启动器（auto = 按脚本扩展名推断）
export const TASK_LAUNCHERS = ['auto', 'bash', 'cmd', 'powershell', 'direct'];
// 额外参数的类型：
//   bool 勾选即加参数 / list 候选值多选 / file 路径参数
//   date 日期（YYYY-MM-DD）/ input 单行文本 / text 多行文本（逐行去空、按 separator 连接）
export const TASK_OPTION_TYPES = ['bool', 'list', 'file', 'date', 'input', 'text'];
// 别名：只允许字母开头的字母/数字/下划线/连字符，避免与路径、真实可执行文件混淆
const ALIAS_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

const MAX_KEEP_TASKS = 20;

function obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
function arr(v) { return Array.isArray(v) ? v : []; }
function str(v, dflt) { return typeof v === 'string' ? v : (dflt == null ? '' : dflt); }
function posInt(v, dflt) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : dflt;
}

// 任务类型级的 cli 覆盖：与顶层 `cli` **同一套键**，只收显式给出的字段（其余继承全局 cli）。
// 默认就是一个空对象 `"cli": {}`（等价于不覆盖任何东西）。
// 注意：`script` / `command` / `env` 用 hasOwnProperty 区分「没给」与「给了空值」，
// 具体合并规则见 buildTaskArgv()。
function cliOverrideOf(raw) {
  const r = obj(raw);
  const out = {};
  if (typeof r.alias === 'string' && ALIAS_RE.test(r.alias.trim())) out.alias = r.alias.trim();
  // script：给了空串 = 显式清掉继承来的启动脚本
  if (typeof r.script === 'string') out.script = r.script.trim();
  if (typeof r.command === 'string' && r.command.trim()) out.command = [r.command.trim()];
  else if (Array.isArray(r.command) && r.command.map(String).filter(Boolean).length) {
    out.command = r.command.map(String).filter(Boolean);
  }
  if (typeof r.cwd === 'string') out.cwd = r.cwd.trim();
  if (typeof r.launcher === 'string' && TASK_LAUNCHERS.indexOf(r.launcher.trim().toLowerCase()) !== -1) {
    out.launcher = r.launcher.trim().toLowerCase();
  }
  if (typeof r.bashPath === 'string') out.bashPath = r.bashPath.trim();
  // shell 是布尔：显式 false 也要能盖掉全局的 true
  if (typeof r.shell === 'boolean') out.shell = r.shell;
  // timeoutMs：0 表示不限时，可以覆盖全局的超时
  if (r.timeoutMs !== undefined && Number.isFinite(Number(r.timeoutMs))) {
    out.timeoutMs = Math.max(0, Math.trunc(Number(r.timeoutMs)));
  }
  // env：按键合并（类型级同名键覆盖全局，其余保留）
  if (r.env && typeof r.env === 'object' && !Array.isArray(r.env)) out.env = Object.assign({}, r.env);
  return out;
}

// 参数的「拼接符」：插在 flag 与取值之间的分隔符（默认 "=" → `--date=2026-12-09`）。
// 显式写成空串（或纯空白）表示经典的「两个参数」写法（`--date 2026-12-09`）；非法值退回默认。
const JOINING_DEFAULT = '=';
const JOINING_MAX = 8;
function joinOf(raw) {
  const r = obj(raw);
  if (!Object.prototype.hasOwnProperty.call(r, 'joining')) return JOINING_DEFAULT;
  if (typeof r.joining !== 'string') return JOINING_DEFAULT;
  // 控制字符会把参数拆坏，直接剔除；限制长度避免拼出莫名其妙的长参数
  const j = r.joining.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, JOINING_MAX);
  return /^\s*$/.test(j) ? '' : j;
}

/** 额外参数的候选值归一：字符串或 { value|id, label } 都认，空值丢掉、保持原顺序。 */
function optionValuesOf(rawArgs) {
  return arr(rawArgs).map(function (v) {
    if (typeof v === 'string') return { value: v.trim(), label: v.trim() };
    const o = obj(v);
    const value = str(o.value).trim() || str(o.id).trim();
    return { value: value, label: str(o.label).trim() || value };
  }).filter(function (v) { return !!v.value; });
}

/**
 * 额外参数列表归一（全局 `extraOptions` 与 `taskTypes[].extraOptions` 共用一套规则）：
 *   - `flag` 必填（空 = 这项拼不出参数，直接丢掉）；
 *   - 旧写法（只在 `args` 里写字面量）→ flag = args[0]，剩下的当附加参数，`joining` 为空；
 *   - `when`（默认空 = 所有类型）：只对全局项有意义，用来把某一项圈给特定任务类型。
 * @param {*} raw 配置里的数组
 * @param {string} idPrefix 缺 id 时的前缀（全局 opt / 类型级用类型 id）
 */
function normalizeOptionList(raw, idPrefix) {
  return arr(raw).map(function (o, i) {
    const x = obj(o);
    const id = str(x.id).trim() || ((idPrefix || 'opt') + (i + 1));
    const rawArgs = arr(x.args);
    const legacy = !str(x.flag).trim() && rawArgs.length > 0;
    const flag = str(x.flag).trim() || (legacy ? String(rawArgs[0]).trim() : '');
    const typeRaw = str(x.type, 'bool').trim().toLowerCase();
    const type = TASK_OPTION_TYPES.indexOf(typeRaw) !== -1 ? typeRaw : 'bool';
    const hasJoining = Object.prototype.hasOwnProperty.call(x, 'joining');
    return {
      id: id,
      label: str(x.label).trim() || id,
      // 一行副标题（可选）；留空则界面保持原来的单行样式
      desc: str(x.desc).trim(),
      type: type,
      flag: flag,
      joining: legacy && !hasJoining ? '' : joinOf(x),
      // bool：跟 flag 后头的字面量（第一个按 joining 拼上，其余原样追加）；list/file 不用它
      args: type === 'list' ? [] : rawArgs.slice(legacy ? 1 : 0).map(String),
      // list：候选值（字符串或 { value, label }）
      values: type === 'list' ? optionValuesOf(rawArgs) : [],
      separator: str(x.separator, ',').trim() || ',',
      pathStyle: str(x.pathStyle, 'win').trim().toLowerCase() === 'linux' ? 'linux' : 'win',
      pathMode: str(x.pathMode, 'relative').trim().toLowerCase() === 'absolute' ? 'absolute' : 'relative',
      // date / input / text：预填值、长度上限、占位文案（都是字面量）
      default: str(x.default).trim(),
      maxLength: posInt(x.maxLength, type === 'text' ? 4000 : 200),
      placeholder: str(x.placeholder).trim(),
      // 只对特定任务类型生效（空 = 全部）；类型自带的项不用它
      when: arr(x.when).map(String),
    };
  }).filter(function (o) { return !!o.flag; });
}

/**
 * 某个任务类型实际可用的额外参数 = 全局里 when 命中它的 + 类型自带的。
 * 同 id 时**类型自带的胜出**（方便某类命令覆盖全局那项）。顺序：全局在前、类型专属在后。
 */
export function optionsForType(cfg, typeId) {
  const c = cfg || normalizeTaskConfig({});
  const id = String(typeId == null ? '' : typeId).trim();
  const type = arr(c.taskTypes).find(function (t) { return t.id === id; });
  const own = arr(type && type.extraOptions);
  const ownIds = own.map(function (o) { return o.id; });
  const shared = arr(c.extraOptions).filter(function (o) {
    if (o.when.length && o.when.indexOf(id) === -1) return false;
    return ownIds.indexOf(o.id) === -1;
  });
  return shared.concat(own);
}

/** 配置规范化：永远返回一个可直接使用的对象，坏输入只会退化成默认值。 */
export function normalizeTaskConfig(raw) {
  const r = obj(raw);
  const cliRaw = obj(r.cli);
  // command 支持 ["node","x.mjs"] 与 "node" 两种写法；空数组 = 未配置
  const command = arr(cliRaw.command).map(String).filter(Boolean);
  const single = str(cliRaw.command).trim();
  const aliasRaw = str(cliRaw.alias).trim();
  const launcherRaw = str(cliRaw.launcher).trim().toLowerCase();
  const cli = {
    command: command.length ? command : (single ? [single] : []),
    // 展示用的命令名（UI 预览 / 日志 / 任务列表以它开头）；不参与执行
    alias: ALIAS_RE.test(aliasRaw) ? aliasRaw : '',
    // 启动脚本：自己决定 jar / classpath / JVM 参数；与 command 二选一（同时配置时以 script 为准）
    script: str(cliRaw.script).trim(),
    launcher: TASK_LAUNCHERS.indexOf(launcherRaw) !== -1 ? launcherRaw : 'auto',
    bashPath: str(cliRaw.bashPath).trim(),
    cwd: str(cliRaw.cwd).trim(),
    shell: cliRaw.shell === true,
    timeoutMs: posInt(cliRaw.timeoutMs, 0),
    env: Object.assign({}, obj(cliRaw.env)),
    notes: [],
  };
  // 配置层提醒（不影响执行，只给启动日志 / 诊断用）
  if (aliasRaw && !cli.alias) cli.notes.push('alias 不合法，已忽略：' + aliasRaw + '（只允许字母开头的字母/数字/_/-）');
  if (cli.script && cli.command.length) cli.notes.push('script 与 command 同时配置：执行以 script 为准');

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
      // 类型专属错误（与 warnings 同形状，但没有 level）：界面上永远排在 warnings 前面
      const ownErrors = arr(o.errors).map(function (w, xi) {
        const x = obj(w);
        return {
          id: str(x.id).trim() || (id + '-err' + (xi + 1)),
          text: str(x.text).trim(),
          when: [],
        };
      }).filter(function (w) { return !!w.text; });
      return {
        id: id,
        label: str(o.label).trim() || id,
        // 第一步卡片的一句话说明 / 推荐角标（都只影响展示）
        desc: str(o.desc).trim(),
        // 三态：true = 推荐；false = 明确不推荐（整份配置不再自动推荐）；null = 没写（前端才兜底）
        recommended: o.recommended === true ? true : (o.recommended === false ? false : null),
        // 跑完之后值不值得提示「重新扫描批次」：验证类任务会写回/更新数据，默认打开；
        // 纯下载/归档类一般不需要，配置里就不写（默认 false）
        rescanAfterRun: o.rescanAfterRun === true,
        subcommand: arr(o.subcommand).map(String).filter(Boolean),
        steps: steps.length ? steps : BASE_TASK_STEPS,
        warnings: ownWarnings,
        errors: ownErrors,
        // 类型专属的额外参数：只在这个类型的「额外参数」步骤里出现
        extraOptions: normalizeOptionList(o.extraOptions, id),
        // 任务类型级覆盖（只补显式给出的字段，其余继承全局 cli）
        cli: cliOverrideOf(o.cli),
      };
    })
    .filter(function (t) { return !!t.id; });

  const stepsRaw = obj(r.steps);
  const dateRaw = obj(stepsRaw.date);
  const envRaw = obj(stepsRaw.env);
  const projRaw = obj(stepsRaw.projects);
  const metaRaw = obj(stepsRaw.meta);
  // 验证项目的默认参数名（同时也是第一个选项卡的参数名）
  const projFlag = str(projRaw.flag, '--projects').trim() || '--projects';
  // 「选中的文件单独绑一个参数」的配置（父级与每个 subproject 各一份，形状相同）
  const projFileCfg = function (raw) {
    const o = obj(raw);
    return {
      flag: str(o.flag).trim(),
      // 分隔符风格：win → `a\b`，linux → `a/b`
      pathStyle: str(o.pathStyle, 'win').trim().toLowerCase() === 'linux' ? 'linux' : 'win',
      // 相对（相对 cli.cwd）/ 绝对
      pathMode: str(o.pathMode, 'relative').trim().toLowerCase() === 'absolute' ? 'absolute' : 'relative',
      // true（默认）：传文件**内容**（按输入框规则拆好、去重，再用 separator 连起来）
      // false：传文件名 / 路径（旧行为）
      expandContent: o.expandContent !== false,
    };
  };
  // 额外选项卡：每项一处参数名（flag + 选项卡标题 label + 说明 desc）；与默认参数名重复的丢掉
  const projSubs = [];
  arr(projRaw.subprojects).forEach(function (o) {
    const x = obj(o);
    const flag = str(x.flag).trim();
    if (!flag || flag === projFlag) return;
    if (projSubs.some(function (s) { return s.flag === flag; })) return;
    projSubs.push({
      flag: flag,
      label: str(x.label).trim() || flag,
      desc: str(x.desc).trim(),
      // 可选：这个选项卡自己的 file 配置；不写（null）= 回落到父级 projects.file
      file: x.file && typeof x.file === 'object' ? projFileCfg(x.file) : null,
    });
  });
  const steps = {
    date: {
      flag: str(dateRaw.flag, '--date').trim() || '--date',
      joining: joinOf(dateRaw),
      defaultOffsetDays: Number.isFinite(Number(dateRaw.defaultOffsetDays)) ? Math.trunc(Number(dateRaw.defaultOffsetDays)) : -1,
      // 报告日期的「今天」按哪个时区算：默认固定香港时间（UTC+8），不看本机时区；
      // 填 IANA 名称（如 Asia/Shanghai）可改成别的时区
      timeZone: str(dateRaw.timeZone).trim() || 'Asia/Hong_Kong',
    },
    env: {
      flag: str(envRaw.flag, '--env').trim() || '--env',
      joining: joinOf(envRaw),
      // 必填（默认 true）：没选合法环境就不下去 / 不能执行；显式 false 时允许留空，命令里干脆不带这个参数
      required: envRaw.required !== false,
      default: str(envRaw.default).trim(),
      values: arr(envRaw.values).map(function (v) {
        if (typeof v === 'string') return { id: v, label: v, desc: '' };
        const o = obj(v);
        return { id: str(o.id).trim(), label: str(o.label).trim() || str(o.id).trim(), desc: str(o.desc).trim() };
      }).filter(function (v) { return !!v.id; }),
    },
    projects: {
      flag: projFlag,
      joining: joinOf(projRaw),
      separator: str(projRaw.separator, ',').trim() || ',',
      required: projRaw.required !== false,
      maxItems: posInt(projRaw.maxItems, 2000),
      // 默认选项卡的标题（留空则由前端用步骤名兜底）
      label: str(projRaw.label).trim(),
      // 额外选项卡：UI 上以「多行文本框所属选项卡」展示，切到哪个就用哪个的参数名
      subprojects: projSubs,
      // 选中的文件单独绑定一个参数（空 flag = 不单独传，只把内容读进文本框）
      file: projFileCfg(projRaw.file),
    },
    meta: {
      name: { flag: str(obj(metaRaw.name).flag, '--task-name').trim() || '--task-name', joining: joinOf(metaRaw.name), maxLength: posInt(obj(metaRaw.name).maxLength, 120) },
      desc: { flag: str(obj(metaRaw.desc).flag, '--task-desc').trim() || '--task-desc', joining: joinOf(metaRaw.desc), maxLength: posInt(obj(metaRaw.desc).maxLength, 4000) },
      tags: { flag: str(obj(metaRaw.tags).flag, '--tags').trim() || '--tags', joining: joinOf(metaRaw.tags), maxLength: posInt(obj(metaRaw.tags).maxLength, 200), separator: str(obj(metaRaw.tags).separator, ',').trim() || ',' },
    },
  };

  const extraOptions = normalizeOptionList(r.extraOptions, 'opt');

  const warnings = arr(r.warnings).map(function (w, i) {
    const x = obj(w);
    return {
      id: str(x.id).trim() || ('warn' + (i + 1)),
      level: (str(x.level, 'info').trim() === 'warn' ? 'warn' : 'info'),
      text: str(x.text).trim(),
      when: arr(x.when).map(String),
    };
  }).filter(function (w) { return !!w.text; });

  // 顶层错误：同 warnings，可用 when 圈定任务类型；界面永远排在 warnings 前面
  const errors = arr(r.errors).map(function (w, i) {
    const x = obj(w);
    return {
      id: str(x.id).trim() || ('err' + (i + 1)),
      text: str(x.text).trim(),
      when: arr(x.when).map(String),
    };
  }).filter(function (w) { return !!w.text; });

  const limitsRaw = obj(r.limits);
  // 结果页的几颗按钮做成了配置项：某些环境（如 prod）不希望用户把输出带走，
  // 直接把按钮藏掉（不写 = 显示，只有显式 false 才隐藏）。
  const uiRaw = obj(r.ui);
  return {
    enabled: r.enabled !== false,
    cli: cli,
    taskTypes: types,
    steps: steps,
    extraOptions: extraOptions,
    warnings: warnings,
    errors: errors,
    ui: {
      copyOutput: uiRaw.copyOutput !== false,
      downloadOutput: uiRaw.downloadOutput !== false,
    },
    limits: {
      maxOutputBytes: posInt(limitsRaw.maxOutputBytes, 5 * 1024 * 1024),
      allowConcurrent: limitsRaw.allowConcurrent === true,
    },
  };
}

/** 下发给浏览器的额外参数视图（不含任何服务器侧信息）。 */
function sanitizeOptionList(list) {
  return arr(list).map(function (o) {
    return {
      id: o.id, label: o.label, desc: o.desc || '', type: o.type, flag: o.flag, joining: o.joining,
      args: o.args.slice(),
      values: o.values.map(function (v) { return { value: v.value, label: v.label }; }),
      separator: o.separator, pathStyle: o.pathStyle, pathMode: o.pathMode,
      default: o.default, maxLength: o.maxLength, placeholder: o.placeholder,
      when: o.when.slice(),
    };
  });
}

/** 下发给浏览器的视图：不含命令行本身（避免把服务器路径 / 环境变量暴露给客户端）。 */
export function sanitizeTaskConfig(cfg) {
  const c = cfg || normalizeTaskConfig({});
  return {
    enabled: c.enabled === true,
    configured: arr(c.cli.command).length > 0 || !!c.cli.script
      || c.taskTypes.some(function (t) { const o = t.cli || {}; return !!o.script || arr(o.command).length > 0; }),
    // 展示用别名（前端可做徽标）；script / launcher / cwd 属服务器细节，不下发
    alias: c.cli.alias || '',
    taskTypes: c.taskTypes.map(function (t) {
      return {
        id: t.id, label: t.label, steps: t.steps.slice(), subcommand: t.subcommand.slice(),
        desc: t.desc || '', recommended: t.recommended === true ? true : (t.recommended === false ? false : null),
        // 跑完是否给「重新扫描批次」（纯展示开关，不下发任何服务器细节）
        rescanAfterRun: t.rescanAfterRun === true,
        warnings: t.warnings.map(function (w) { return { id: w.id, level: w.level, text: w.text }; }),
        errors: t.errors.map(function (w) { return { id: w.id, text: w.text }; }),
        // 类型专属的额外参数（前端自己与全局项合并，与 warnings 同一种用法）
        extraOptions: sanitizeOptionList(t.extraOptions),
      };
    }),
    steps: {
      date: { flag: c.steps.date.flag, joining: c.steps.date.joining, defaultOffsetDays: c.steps.date.defaultOffsetDays, timeZone: c.steps.date.timeZone || 'Asia/Hong_Kong' },
      env: { flag: c.steps.env.flag, joining: c.steps.env.joining, required: c.steps.env.required, default: c.steps.env.default, values: c.steps.env.values.map(function (v) { return { id: v.id, label: v.label, desc: v.desc || '' }; }) },
      projects: {
        flag: c.steps.projects.flag,
        joining: c.steps.projects.joining,
        required: c.steps.projects.required,
        maxItems: c.steps.projects.maxItems,
        // 选项卡：label + 各自的参数名（前端只用来画 UI，参数名仍由服务端按配置拼）
        label: c.steps.projects.label,
        // 选项卡：label + 各自的参数名，以及各自的「文件单独绑参数」配置（null = 用父级）
        subprojects: c.steps.projects.subprojects.map(function (x) {
          return {
            flag: x.flag, label: x.label, desc: x.desc,
            file: x.file ? { flag: x.file.flag, pathStyle: x.file.pathStyle, pathMode: x.file.pathMode, expandContent: x.file.expandContent !== false } : null,
          };
        }),
        // 选中文件单独绑定的参数（flag 为空 = 不单独传路径）
        file: { flag: c.steps.projects.file.flag, pathStyle: c.steps.projects.file.pathStyle, pathMode: c.steps.projects.file.pathMode, expandContent: c.steps.projects.file.expandContent !== false },
      },
      meta: {
        name: { flag: c.steps.meta.name.flag, joining: c.steps.meta.name.joining, maxLength: c.steps.meta.name.maxLength },
        desc: { flag: c.steps.meta.desc.flag, joining: c.steps.meta.desc.joining, maxLength: c.steps.meta.desc.maxLength },
        tags: { flag: c.steps.meta.tags.flag, joining: c.steps.meta.tags.joining, maxLength: c.steps.meta.tags.maxLength },
      },
    },
    extraOptions: sanitizeOptionList(c.extraOptions),
    warnings: c.warnings.map(function (w) { return { id: w.id, level: w.level, text: w.text, when: w.when.slice() }; }),
    errors: c.errors.map(function (w) { return { id: w.id, text: w.text, when: w.when.slice() }; }),
    // 结果页按钮开关（纯展示开关）
    ui: { copyOutput: c.ui.copyOutput !== false, downloadOutput: c.ui.downloadOutput !== false },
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

/**
 * 把 `flag` 与取值按配置的 joining 拼进 argv：
 *   joining = "="（默认）→ 单个参数 `--date=2026-12-09`
 *   joining = ""        → 两个参数 `--date` `2026-12-09`（经典写法）
 *   joining = ":"       → 单个参数 `--date:2026-12-09`（按项目自己的 CLI 约定）
 * 取值一律作为**独立的一项**或**参数值的尾部**，不做字符串拼接，因此不会引入额外空格 / 引号问题。
 */
function pushFlag(tail, flag, value, joining) {
  const v = String(value);
  const j = joining == null ? JOINING_DEFAULT : String(joining);
  if (j === '') { tail.push(flag, v); return; }
  tail.push(flag + j + v);
}

/**
 * 文件参数里的路径整理（纯函数，好单测）：
 *   - `pathMode: 'absolute'` → 以基准目录（`cli.cwd`，缺省为进程 cwd）解析成绝对路径；
 *   - `pathMode: 'relative'` → 已相对的原样保留；给了绝对路径则先对基准目录取相对；
 *   - `pathStyle: 'win'` → 分隔符换 `\`；`'linux'` → 分隔符换 `/`。
 * 控制字符先剔除，长度封顶 500（防止拿超长串拼参数）。
 */
export function formatTaskPath(value, file, opts) {
  const o = opts || {};
  const raw = String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, '').trim().slice(0, 500);
  if (!raw) return '';
  const style = (file && file.pathStyle) === 'linux' ? 'linux' : 'win';
  const mode = (file && file.pathMode) === 'absolute' ? 'absolute' : 'relative';
  const base = path.resolve(o.baseDir || process.cwd());
  const isAbs = path.isAbsolute(raw) || /^[a-zA-Z]:[\\/]/.test(raw);
  let out = raw;
  if (mode === 'absolute') out = isAbs ? path.normalize(raw) : path.resolve(base, raw);
  else if (isAbs) out = path.relative(base, raw) || '.';
  return style === 'linux' ? out.replace(/\\/g, '/') : out.replace(/\//g, '\\');
}

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/** 单行文本取值：控制字符改空格、trim（input 类型用）。 */
function optionLine(value) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
}

/** 多行文本取值：按行拆分、逐行去空（text 类型用）。 */
function optionLines(value) {
  return String(value == null ? '' : value).replace(/\r\n?/g, '\n').split('\n')
    .map(optionLine).filter(Boolean);
}

/** 额外参数的「勾选情况」归一：对象（id → 值）或旧的 id 数组（true）都转成对象。 */
function optionMapOf(raw) {
  if (Array.isArray(raw)) {
    const out = {};
    raw.forEach(function (id) { out[String(id)] = true; });
    return out;
  }
  const o = obj(raw);
  const out = {};
  Object.keys(o).forEach(function (k) { out[k] = o[k]; });
  return out;
}

/**
 * 把一个已勾选的额外参数拼进 argv（按 type 分流）：
 *   bool  → `--force`；带 args 时第一个值按 joining 拼上，其余原样追加（`--log-level trace`）
 *   list  → 候选值中的选中项用 separator 连接（`--platforms=OTC,HKTR`）；没选就不带
 *   file  → 路径按 pathStyle / pathMode 整理后作为取值（`--ignore-file=data\ids.txt`）
 *   date  → 只收 YYYY-MM-DD（非法值不带参数）
 *   input → 单行文本：控制字符改空格、trim、截到 maxLength
 *   text  → 多行文本：逐行去空后用 separator 连接（`--scopes=a,b`）
 */
function pushOptionArgv(tail, o, value, cli) {
  if (!o || !o.flag) return;
  if (o.type === 'list') {
    const known = o.values.map(function (v) { return v.value; });
    const picked = arr(value).map(String).filter(function (v) { return known.indexOf(v) !== -1; });
    if (!picked.length) return;
    pushFlag(tail, o.flag, picked.join(o.separator), o.joining);
    return;
  }
  if (o.type === 'file') {
    const raw = str(value).trim();
    if (!raw) return;
    const formatted = formatTaskPath(raw, { pathStyle: o.pathStyle, pathMode: o.pathMode }, { baseDir: cli && cli.cwd });
    if (formatted) pushFlag(tail, o.flag, formatted, o.joining);
    return;
  }
  if (o.type === 'date') {
    const v = str(value).trim();
    // 只接受 YYYY-MM-DD：别的写法一律当作没填（不把脏值拼进命令行）
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
    pushFlag(tail, o.flag, v, o.joining);
    return;
  }
  if (o.type === 'input') {
    const v = optionLine(value).slice(0, o.maxLength);
    if (v) pushFlag(tail, o.flag, v, o.joining);
    return;
  }
  if (o.type === 'text') {
    const joined = optionLines(value).join(o.separator).slice(0, o.maxLength);
    if (joined) pushFlag(tail, o.flag, joined, o.joining);
    return;
  }
  // bool：勾选即加参数
  if (!value) return;
  if (!o.args.length) { tail.push(o.flag); return; }
  pushFlag(tail, o.flag, o.args[0], o.joining);
  tail.push.apply(tail, o.args.slice(1));
}

// 单行文本（任务名 / 描述 / 标签）：去掉控制字符，保留可见内容
function cleanLine(value, maxLength, label) {
  const s = String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!s) return '';
  if (s.length > maxLength) throw fail('too_long', label + ' 超过 ' + maxLength + ' 个字符');
  return s;
}
/* ---------- 启动脚本（script）与启动器（launcher） ---------- */

/**
 * 按名字在 PATH 里找可执行文件（Windows 会补 PATHEXT 后缀）。
 * 返回绝对路径，找不到返回 ''。用于「启动前预检」，避免等到 spawn 才报 ENOENT。
 */
export function resolveExecutable(name, env) {
  const p = String(name || '').trim();
  if (!p) return '';
  const isPath = p.indexOf('/') !== -1 || p.indexOf('\\') !== -1 || /^[a-zA-Z]:/.test(p);
  if (isPath) {
    try { return fs.existsSync(p) ? p : ''; } catch (e) { return ''; }
  }
  const e = env || process.env;
  const dirs = String(e.PATH || e.Path || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? String(e.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : [''];
  for (let i = 0; i < dirs.length; i++) {
    for (let k = 0; k < exts.length; k++) {
      const cand = path.join(dirs[i], p + exts[k]);
      try {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
      } catch (err) { /* 忽略无权限的目录 */ }
    }
  }
  return '';
}

/**
 * 启动器类型：显式配置优先，否则按脚本扩展名推断。
 *   .sh/.bash → bash；.ps1 → powershell；.bat/.cmd → cmd；无扩展名 → Windows 下优先同名 .bat，否则 bash；其余 → direct。
 */
export function launcherKindFor(script, opts) {
  const o = opts || {};
  const platform = o.platform || process.platform;
  const want = String(o.launcher || 'auto').toLowerCase();
  if (want !== 'auto' && TASK_LAUNCHERS.indexOf(want) !== -1) return want;
  const s = String(script || '');
  const ext = path.extname(s).toLowerCase();
  if (ext === '.sh' || ext === '.bash') return 'bash';
  if (ext === '.ps1') return 'powershell';
  if (ext === '.bat' || ext === '.cmd') return 'cmd';
  if (!ext) {
    if (platform === 'win32') {
      const exists = o.exists || function (p) { try { return fs.existsSync(p); } catch (e) { return false; } };
      if (exists(s + '.bat')) return 'cmd';
    }
    return 'bash';
  }
  return 'direct';
}

// cmd 风格加引号：内部 " 变成 ""，空串写成 ""
function cmdQuote(s) {
  return '"' + String(s).replace(/"/g, '""') + '"';
}

/**
 * 把「启动脚本 + 运行参数」变成真正要 spawn 的 argv。
 *
 * 关键点：**不做字符串拼接** —— 只有 cmd 必须把参数放进一条命令行里（/s /c 的语义要求），
 * 其余启动器（bash / powershell / direct）都是「启动器 + 脚本 + 参数」逐项传递。
 * - bash：`bash <script> <args...>`（实测带空格参数、退出码都能正确传递）
 * - powershell：`powershell -File <script> <args...>`，参数走 $env:RV_TASK_ARGS（JSON）+ `@args` 展开，
 *   顺便把控制台输出编码切成 UTF-8（PS 5.1 默认 gb2312，否则中文日志乱码）
 * - cmd：`cmd /d /s /c ""<script>" "<arg>" ..."` + windowsVerbatimArguments（否则路径/参数带空格会被拆开）
 * - direct：`<script> <args...>`（脚本本身就是可执行文件）
 *
 * @returns {{kind:string, argv:string[], verbatim:boolean, env?:object}}
 */
export function buildLauncher(script, args, opts) {
  const o = opts || {};
  const platform = o.platform || process.platform;
  const cli = o.cli || {};
  const scriptPath = String(script || '');
  const kind = launcherKindFor(scriptPath, { platform: platform, launcher: cli.launcher, exists: o.exists });
  const tail = arr(args).map(String);
  if (kind === 'cmd') {
    const comspec = o.comspec || process.env.ComSpec || 'cmd.exe';
    const line = '"' + [cmdQuote(scriptPath)].concat(tail.map(cmdQuote)).join(' ') + '"';
    return { kind: 'cmd', argv: [comspec, '/d', '/s', '/c', line], verbatim: true };
  }
  if (kind === 'powershell') {
    const ps = o.powershell || 'powershell';
    // 脚本路径与参数走环境变量（JSON），-Command 里只有固定文本，不会有引号/注入问题
    const prelude = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; '
      + '$ErrorActionPreference="Continue"; '
      + '& $env:RV_TASK_SCRIPT @(ConvertFrom-Json -InputObject $env:RV_TASK_ARGS)';
    return {
      kind: 'powershell',
      argv: [ps, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', prelude],
      verbatim: false,
      env: { RV_TASK_SCRIPT: scriptPath, RV_TASK_ARGS: JSON.stringify(tail) },
    };
  }
  if (kind === 'direct') {
    return { kind: 'direct', argv: [scriptPath].concat(tail), verbatim: false };
  }
  return { kind: 'bash', argv: [cli.bashPath || o.bash || 'bash', scriptPath].concat(tail), verbatim: false };
}

// 启动器对应的可执行文件（用于预检）
function launcherExecutable(kind, cli, opts) {
  const o = opts || {};
  if (kind === 'bash') return cli.bashPath || o.bash || 'bash';
  if (kind === 'cmd') return o.comspec || process.env.ComSpec || 'cmd.exe';
  if (kind === 'powershell') return o.powershell || 'powershell';
  return '';
}

/**
 * 把向导里的选择拼成完整命令行。
 *
 * 返回两个数组：
 *   - `argv`：**执行用**（可能是 `[bash, script, ...]` / `[cmd, /d, /s, /c, "..."]` / `[java, -jar, ...]`）
 *   - `displayArgv`：**展示用**（配了 alias 时以别名开头，如 `run-report validate --date ...`）
 * 未配 alias / script 时两者相同，行为与旧版完全一致。
 *
 * @param {object} cfg normalizeTaskConfig() 的结果
 * @param {object} sel { typeId, date, env, projects(string|string[]), projectsFlag, projectsFile, options(object|string[]), meta{name,desc,tags}, reached? }
 * @param {object} [opts] { partial:true } —— 预览用：缺什么就跳过什么，不报错（前端常驻显示命令预览）
 *   partial 时还会读 `sel.reached`（前端「最大已到达步序」）：还没走到的步骤不拼进预览，
 *   否则第 2 步就会带出 `--env=A`（既然没选，就不该出现在命令里）。真正执行（非 partial）忽略它。
 * @returns {{argv:string[], displayArgv:string[], alias:string, script:string, launcher:string, verbatim:boolean, cwd:string, type:object, warnings:Array, problems:string[]}}
 */
export function buildTaskArgv(cfg, sel, opts) {
  const c = cfg || normalizeTaskConfig({});
  const s = obj(sel);
  const partial = !!(opts && opts.partial);
  const problems = [];
  if (!c.enabled) throw fail('disabled', '验证任务功能未启用');
  // 执行前缀：启动脚本优先，其次 cli.command（同时配置时以 script 为准）
  const globalCli = Object.assign({}, c.cli);
  // 顶层没配也行：只要某个任务类型自己配了 cli（类型级可完全覆盖）
  const anyTypeCli = c.taskTypes.some(function (t) {
    const o = t.cli || {};
    return !!o.script || arr(o.command).length > 0;
  });
  if (!globalCli.script && !globalCli.command.length && !anyTypeCli) {
    throw fail('not_configured', '未配置 CLI 命令（task-config.json → cli.command 或 cli.script）');
  }

  const typeId = str(s.typeId).trim();
  const type = c.taskTypes.find(function (t) { return t.id === typeId; });
  if (!type) throw fail('type', '未知的任务类型：' + (typeId || '(空)'));

  // 任务类型级 cli 覆盖：与顶层同一套键，显式给出的盖掉全局（env 按键合并）
  const over = type.cli || {};
  const cli = Object.assign({}, globalCli, over);
  cli.env = Object.assign({}, globalCli.env, over.env || {});
  // 类型级换成 command、又没给 script → 不再沿用全局的启动脚本（否则 script 会一直压着 command）
  if (Object.prototype.hasOwnProperty.call(over, 'command') && !Object.prototype.hasOwnProperty.call(over, 'script')) {
    cli.script = '';
  }
  if (!cli.script && !cli.command.length) {
    throw fail('not_configured', '任务类型 ' + type.id + ' 未配置 CLI 命令（taskTypes[].cli.command 或 cli.script）');
  }
  const alias = cli.alias || '';
  // tail = 子命令 + 各步骤参数（与执行前缀无关，两种输出共用）
  const tail = type.subcommand.slice();

  // 项目 id 先归一，后面 required / maxItems 都基于它判断
  const projInput = Array.isArray(s.projects) ? s.projects.join(',') : str(s.projects);
  const parsed = parseProjectIds(projInput);
  const ids = parsed.ids;

  // 「已经走到第几步」：预览时没走到的步骤一律不拼（并从后面的步骤退回时也不丢，
  // 因为前端传的是**最大**已到达步序）；非 partial（真正执行）恒等于最后一步。
  const lastIdx = type.steps.length - 1;
  const reachedRaw = Number(s.reached);
  const reached = partial && Number.isFinite(reachedRaw)
    ? Math.max(0, Math.min(lastIdx, Math.trunc(reachedRaw)))
    : lastIdx;

  type.steps.forEach(function (step, i) {
    if (step === 'type' || step === 'options' || step === 'warnings') return;
    // 还没走到的步骤：预览里先不出现（当作待补全，但它不算错误）
    if (i > reached) { problems.push(step); return; }
    if (step === 'date') {
      const date = str(s.date).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        if (partial) { problems.push('date'); return; }
        throw fail('date', '请选择报告日期（YYYY-MM-DD）');
      }
      pushFlag(tail, c.steps.date.flag, date, c.steps.date.joining);
      return;
    }
    if (step === 'env') {
      const env = str(s.env).trim() || c.steps.env.default;
      const known = c.steps.env.values.map(function (v) { return v.id; });
      if (!env) {
        // 未选择：必填时算「没填完」，非必填时干脆不带这个参数
        if (c.steps.env.required === false) return;
        if (partial) { problems.push('env'); return; }
        throw fail('env', '请选择环境（' + (known.join(' / ') || '未配置') + '）');
      }
      if (known.indexOf(env) === -1) {
        if (partial) { problems.push('env'); return; }
        throw fail('env', '请选择环境（' + (known.join(' / ') || '未配置') + '）');
      }
      pushFlag(tail, c.steps.env.flag, env, c.steps.env.joining);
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
      // 选项卡：命中额外选项卡就用它的参数名，否则用父项 flag（默认值）
      const wantFlag = str(s.projectsFlag).trim();
      const tab = c.steps.projects.subprojects.find(function (x) { return x.flag === wantFlag; });
      const idsFlag = tab ? tab.flag : c.steps.projects.flag;
      // 选中的文件：单独绑定的参数（没配 file.flag 就只把内容读进文本框，不影响命令行）
      // 当前选项卡（subproject）自己有 file 配置就用它的，没配才回落到父级 projects.file
      const fileCfg = (tab && tab.file) || c.steps.projects.file;
      const fileRaw = str(s.projectsFile).trim();
      // 选了文件、且这一层配了 file.flag → 用 file.flag **顶掉** projects.flag / subprojects.flag：
      // 两个参数只出一个（CLI 从文件里读 id，再来一份 id 列表反而会打架）。
      // 值默认是「文件内容」（= 输入框里的 ids：同样拆好、去重后用 separator 连接）；
      // expandContent: false 时才传文件名 / 路径（按 pathStyle / pathMode 整理）。
      // file.flag 没配（或两者都拿不到值）→ 回落成原来的 id 列表参数。
      const joined = ids.join(c.steps.projects.separator);
      const fileArg = (function () {
        if (!fileCfg.flag || !fileRaw) return '';
        if (fileCfg.expandContent !== false) return joined;   // 默认：传内容
        return formatTaskPath(fileRaw, fileCfg, { baseDir: cli.cwd || (opts && opts.cwd) });
      })();
      if (fileArg) pushFlag(tail, fileCfg.flag, fileArg, c.steps.projects.joining);
      else if (joined) pushFlag(tail, idsFlag, joined, c.steps.projects.joining);
      return;
    }
    if (step === 'meta') {
      const name = cleanLine(obj(s.meta).name, c.steps.meta.name.maxLength, '任务名称');
      const desc = cleanLine(obj(s.meta).desc, c.steps.meta.desc.maxLength, '任务描述');
      const tagsRaw = cleanLine(obj(s.meta).tags, c.steps.meta.tags.maxLength, '任务标签');
      if (name) pushFlag(tail, c.steps.meta.name.flag, name, c.steps.meta.name.joining);
      if (desc) pushFlag(tail, c.steps.meta.desc.flag, desc, c.steps.meta.desc.joining);
      if (tagsRaw) {
        const tags = tagsRaw.split(/[\s,;，；]+/).filter(Boolean).join(c.steps.meta.tags.separator);
        if (tags) pushFlag(tail, c.steps.meta.tags.flag, tags, c.steps.meta.tags.joining);
      }
    }
  });

  // 额外参数：只在任务类型真的包含「额外参数」这一步、且已经走到它时追加
  // （如下载报告只有 3 步，不带这些）；追加顺序按配置里的顺序，勾选顺序不影响命令行。
  // 每一项的取值：bool → true；list → 选中的候选值数组；file → 路径字符串。
  // （旧写法直接传 id 数组也认，统一当成 bool = true）
  const picked = optionMapOf(s.options);
  const optIdx = type.steps.indexOf('options');
  if (optIdx !== -1 && optIdx <= reached) {
    optionsForType(c, type.id).forEach(function (o) {
      if (!Object.prototype.hasOwnProperty.call(picked, o.id)) return;
      pushOptionArgv(tail, o, picked[o.id], cli);
    });
  }

  // 执行 argv：脚本模式把启动器当前缀（cmd 会把参数包进一条命令行，见 buildLauncher）
  const launch = cli.script
    ? buildLauncher(cli.script, tail, { cli: cli, platform: opts && opts.platform })
    : null;
  const argv = launch ? launch.argv : cli.command.concat(tail);
  // 展示 argv：配了别名就以 <alias> 开头（子命令与参数不变），否则与执行 argv 相同
  const displayArgv = alias ? [alias].concat(tail) : argv;

  return {
    argv: argv,
    displayArgv: displayArgv,
    alias: alias,
    // 启动脚本信息（预检 / 诊断用；不下发给浏览器）
    script: cli.script,
    launcher: launch ? launch.kind : '',
    verbatim: !!(launch && launch.verbatim),
    extraEnv: (launch && launch.env) || null,
    cwd: cli.cwd,
    // 合并后的 cli（顶层 + 任务类型级覆盖）：TaskRunner 执行时用它的 cwd / env / shell / timeoutMs
    cli: cli,
    type: type,
    warnings: c.warnings.filter(function (w) { return !w.when.length || w.when.indexOf(type.id) !== -1; })
      .concat(type.warnings || []),
    // 错误：与 warnings 同一套合并规则（全局按 when 圈定 + 类型自带的）
    errors: c.errors.filter(function (w) { return !w.when.length || w.when.indexOf(type.id) !== -1; })
      .concat(type.errors || []),
    projectCount: ids.length,
    duplicateProjects: parsed.duplicates,
    problems: problems,
  };
}

/** 展示用命令行（按需加引号，便于复制到真实终端）。 */
export function quoteArgv(argv) {
  return arr(argv).map(function (a) {
    const s = String(a);
    if (!/[\s"'`$\\]/.test(s)) return s;   // 没空格 / 引号 / 反斜杠，不用加引号
    // `--key=value with space` → `--key="value with space"`：只给值加引号。
    // 整个参数包成 `"--key=value"` 虽然也能跑，但和真实手敲的命令行长得不一样，复制出来容易看错。
    const eq = s.indexOf('=');
    if (eq > 0 && eq < s.length - 1) {
      const key = s.slice(0, eq + 1);
      // key 本身干净（不含空白 / 引号等）才这么拆，否则整串加引号
      if (!/[\s"'`$\\]/.test(key)) {
        return key + '"' + s.slice(eq + 1).replace(/"/g, '\\"') + '"';
      }
    }
    return '"' + s.replace(/"/g, '\\"') + '"';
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
    // 生效的 cli：顶层 + 任务类型级覆盖（cwd / env / shell / timeoutMs / bashPath 都用它）
    const cli = plan.cli || this.cfg.cli;
    // 启动前预检：脚本存在 / 启动器可用 —— 给出可读错误，而不是等到 spawn 报 ENOENT
    const baseDir = plan.cwd ? path.resolve(plan.cwd) : process.cwd();
    let scriptAbs = '';
    if (plan.script) {
      scriptAbs = path.isAbsolute(plan.script) ? plan.script : path.resolve(baseDir, plan.script);
      if (!fs.existsSync(scriptAbs)) {
        throw fail('script_not_found', '启动脚本不存在：' + scriptAbs);
      }
    }
    if (plan.launcher && plan.launcher !== 'direct') {
      const exe = launcherExecutable(plan.launcher, {
        bashPath: cli.bashPath,
        launcher: plan.launcher,
      }, this.launcherEnv || {});
      if (!resolveExecutable(exe, this.launcherEnv || process.env)) {
        throw fail('launcher_unavailable',
          '找不到启动器 ' + exe + '（脚本 ' + plan.script + ' 需要它；可在 cli.bashPath 或 PATH 里指定）');
      }
    }
    const id = taskId(this.now());
    const dir = path.join(this.tasksRoot, id);
    const task = {
      id: id,
      typeId: plan.type.id,
      argv: plan.argv,
      // 展示用：配了 alias 时以 <alias> 开头（日志 / 列表 / 预览一致）
      display: quoteArgv(plan.displayArgv),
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
      // 超时与手动取消必须分开记账：超时是「任务卡死」，取消是「用户主动停」，
      // 前端据 timedOut 显示不同状态与提示（不再伪装成「已取消」）。
      timedOut: false,
      timeoutMs: cli.timeoutMs > 0 ? cli.timeoutMs : 0,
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

    // 脚本模式：没配 cwd 时默认在脚本所在目录执行（与“双击脚本”一致，脚本里的相对路径才可用）
    const spawnCwd = plan.cwd ? path.resolve(plan.cwd)
      : (scriptAbs ? path.dirname(scriptAbs) : undefined);
    const spawnOpts = {
      cwd: spawnCwd,
      env: Object.assign({}, process.env, cli.env, plan.extraEnv || {}, {
        // 强制彩色：绝大多数 CLI（含 Java / Node / Python）都认这三个变量之一
        FORCE_COLOR: '1',
        CLICOLOR_FORCE: '1',
        TERM: process.env.TERM && process.env.TERM !== 'dumb' ? process.env.TERM : 'xterm-256color',
      }),
      shell: cli.shell === true,
      // cmd 启动器需要原样传命令行（自己已经按 cmd 规则加好引号）
      windowsVerbatimArguments: plan.verbatim === true,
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
      const status = task.timedOut ? 'timeout'
        : (task.cancelRequested ? 'cancelled' : (code === 0 ? 'success' : 'failed'));
      self.finish(task, { status: status, code: code, signal: signal });
    });

    if (cli.timeoutMs > 0) {
      task.timeoutTimer = setTimeout(function () {
        if (task.status !== 'running') return;
        task.timedOut = true;
        // 输出里留一行明确说明，用户回看日志时不用靠退出码猜原因
        self.append(task, 'stderr', '\n[超时] 超过 ' + cli.timeoutMs + ' ms 仍未结束，已终止进程。\n');
        self.kill(task);
      }, cli.timeoutMs);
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
          timedOut: task.timedOut === true, timeoutMs: task.timeoutMs || 0,
        }, null, 2) + '\n');
      } catch (e) {}
    }
    this.emit({
      type: 'exit', id: task.id, status: task.status, code: task.code, signal: task.signal,
      durationMs: task.durationMs, truncated: task.truncated, error: task.error || '',
      timedOut: task.timedOut === true, timeoutMs: task.timeoutMs || 0,
    });
  }

  /** 供 SSE 首帧使用：完整快照（含已产出的输出） */
  publicTask(task) {
    return {
      id: task.id, typeId: task.typeId, status: task.status, display: task.display,
      startedAt: task.startedAt, endedAt: task.endedAt, code: task.code, signal: task.signal,
      output: task.output, truncated: task.truncated, projectCount: task.projectCount,
      durationMs: task.durationMs || 0, error: task.error || '',
      timedOut: task.timedOut === true, timeoutMs: task.timeoutMs || 0,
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
