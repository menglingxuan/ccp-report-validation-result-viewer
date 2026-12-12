// 轻量数据校验器（零依赖）：校验数据文件顶层结构与关键字段，返回错误列表。
// 用于服务启动时 / 扫描时提前发现坏数据，避免前端渲染崩溃。
//
//   import { validateDataset } from './lib/validate.js';
//   const { ok, errors } = validateDataset(json);
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfigFile } from './config.js';
import { CTX_RULES, DEFAULT_COMPATIBLE_API_VERSIONS, normalizeCompatibleApiVersions, apiVersionSupported,
  normalizeCtxKeyDefs, normalizeCtxDtls } from '../public/core.js';

// 可加载的 API（数据契约）版本白名单：**默认读配置文件**（`config.json`，或 `REPORT_VIEWER_CONFIG=dev|test|prod`
// 对应的 `config-<env>.json` 里的顶层 `compatibleApiVersions`），与查看器 / 扫描器 / 启动校验共用同一口径；
// 配置文件缺失或非法时才回退 core.js 的 `DEFAULT_COMPATIBLE_API_VERSIONS`。
// 归一规则与前端完全一致（去重升序 + 自动补上 ``DEFAULT_API_VERSION``，见 core.js normalizeCompatibleApiVersions），
// 所以「配置里写 [3, 4]」在查看器与校验器两侧得到同一个集合。
let CONFIG_VERSIONS;   // undefined = 尚未解析；null = 解析失败（回退默认值）

export function configCompatibleApiVersions() {
  if (CONFIG_VERSIONS === undefined) {
    CONFIG_VERSIONS = null;
    try {
      let raw = fs.readFileSync(resolveConfigFile(), 'utf8');
      if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);   // 容忍 UTF-8 BOM
      const cfg = JSON.parse(raw) || {};
      if (cfg.compatibleApiVersions !== undefined && !Array.isArray(cfg.compatibleApiVersions)) {
        console.warn('[validate] config.compatibleApiVersions should be an array of integers; falling back to defaults');
      } else {
        CONFIG_VERSIONS = normalizeCompatibleApiVersions(cfg.compatibleApiVersions);
      }
    } catch (e) {
      CONFIG_VERSIONS = null;   // 配置缺失 / 非法：回退默认值
    }
  }
  return CONFIG_VERSIONS || DEFAULT_COMPATIBLE_API_VERSIONS;
}

// 覆盖 / 重置缓存（测试与「改了配置不重启」场景用）：
//   传数组 = 直接用这份白名单；传 null = 强制回退默认值；传 undefined = 下次重新读配置文件。
export function setConfigCompatibleApiVersions(raw) {
  if (raw === undefined) { CONFIG_VERSIONS = undefined; return; }
  CONFIG_VERSIONS = raw === null ? null : normalizeCompatibleApiVersions(raw);
}

// 消息段（warnings / errors / uncompared）的渠道 / 来源渠道引用：**只写名称**。
// 原始可读性是这些段的首要目标（条目少、人工排查时直接看名字），因此不带 id；
// 名称必须能在顶层声明表里解析（引用 ⊆ 声明），悬空名称照样会在扫描时被指出。
function checkMessageRef(m, label, errors, opts) {
  const o = opts || {};
  ['channel', 'source'].forEach(function (k) {
    if (m[k] !== undefined && m[k] !== null && typeof m[k] !== 'string') {
      errors.push(label + ' ' + k + ' 必须是字符串或 null');
    }
    if (m[k + 'Id'] !== undefined) {
      errors.push(label + ' ' + k + 'Id 已移除（消息段只写名称；需要 id 定位的只有 logs / skippedItems）');
    }
  });
  // 来源渠道属于某个报告渠道：写了 source 就必须有 channel。
  if (m.source != null && m.source !== '' && (m.channel == null || m.channel === '')) {
    errors.push(label + ' source 存在时必须提供 channel（来源渠道属于某个报告渠道）');
  }
  if (typeof m.channel === 'string' && m.channel !== '' && o.hasChannel && !o.hasChannel(m.channel)) {
    errors.push(label + ' channel「' + m.channel + '」未在顶层 reportChannelDefs 声明表里声明');
  }
  if (typeof m.source === 'string' && m.source !== '' && o.hasSource && !o.hasSource(m.source)) {
    errors.push(label + ' source「' + m.source + '」未在顶层 sourceChannelDefs 声明表里声明');
  }
}

// 按 id 引用的渠道 / 来源渠道（logs 只写 id；skippedItems 名称 + id 双写）：id 是硬性的，名称可省。
// 只写 channelId / sourceId 时由查看器在加载时按 id 从声明表解析出名称（见 core.js hydrateItem）；
// 名称与 id 都写时必须指向同一渠道 / 来源渠道。id 可为 null（表示未关联到具体渠道 / 来源）。
function checkIdRefFields(m, label, errors, opts) {
  const o = opts || {};
  ['channel', 'source'].forEach(function (k) {
    if (m[k] !== undefined && m[k] !== null && typeof m[k] !== 'string') {
      errors.push(label + ' ' + k + ' 必须是字符串或 null');
    }
  });
  ['channelId', 'sourceId'].forEach(function (k) {
    if (m[k] === undefined || m[k] === null) return;
    if (typeof m[k] !== 'number' || !Number.isInteger(m[k]) || m[k] <= 0) {
      errors.push(label + ' ' + k + ' 必须是正整数或 null');
    }
  });
  // sourceId 必须与 channelId 成对（来源 id 只在渠道内唯一）。
  if (m.sourceId != null && m.channelId == null) {
    errors.push(label + ' sourceId 存在时必须提供 channelId（来源 id 只在渠道内唯一）');
  }
  // 名称若给出（logs 的旧写法 / skippedItems）也必须已声明；非字符串的名称只报类型错误（上面）。
  if (typeof m.channel === 'string' && m.channel !== '' && o.hasChannel && !o.hasChannel(m.channel)) {
    errors.push(label + ' channel「' + m.channel + '」未在顶层 reportChannelDefs 声明表里声明');
  }
  if (typeof m.source === 'string' && m.source !== '' && o.hasSource && !o.hasSource(m.source)) {
    errors.push(label + ' source「' + m.source + '」未在顶层 sourceChannelDefs 声明表里声明');
  }
  // 与名称的一致性：双写时两边必须指向同一渠道 / 来源渠道。
  // opts.expectKnown=false 时（skippedItems 这类引用了「不在 items 中的 item」的条目），
  // 解析不到的 id 不再报错——无从验证，只验证能验证的那部分。
  const expectKnown = o.expectKnown !== false;
  if (o.resolveChannelName && m.channelId != null) {
    const name = o.resolveChannelName(m.channelId);
    if (name == null) {
      if (expectKnown) errors.push(label + ' channelId=' + m.channelId + ' 未在顶层 reportChannelDefs 声明表里声明');
    } else if (m.channel && m.channel !== name) {
      errors.push(label + ' channel(' + m.channel + ') 与 channelId(' + m.channelId + ' → ' + name + ') 不一致');
    }
  }
  if (o.resolveSourceName && m.sourceId != null && m.channelId != null) {
    const sname = o.resolveSourceName(m.sourceId);
    if (sname == null) {
      if (expectKnown) errors.push(label + ' sourceId=' + m.sourceId + ' 未在顶层 sourceChannelDefs 声明表里声明');
    } else if (m.source && m.source !== sname) {
      errors.push(label + ' source(' + m.source + ') 与 sourceId(' + m.sourceId + ' → ' + sname + ') 不一致');
    }
  }
}

// 日志行契约（`item.logs[]`，见 docs/DATA_SCHEMA.md §3）：
//   { scope, channelId, sourceId, field, text }
//   - scope 只能是 item / channel / source / field；
//   - scope="source"：来源渠道级日志，channelId / sourceId 均非空，field 为空；
//   - scope="field"：字段级日志，channelId / sourceId / field 均非空（锚点与关联用 id）；
//   - 渠道 / 来源渠道**只写 id**（名称由查看器按 id 从声明表解析回来）；
//   - text 是给人看的展示内容：**不是数据通道**，不得用它携带渠道 / 来源信息。
const LOG_SCOPES = ['item', 'channel', 'source', 'field'];
function validateLogEntries(list, label, errors, opts) {
  list.forEach(function (l, li) {
    const llabel = label + '[' + li + ']';
    if (!l || typeof l !== 'object' || Array.isArray(l)) { errors.push(llabel + ' 必须是对象'); return; }
    if (typeof l.text !== 'string') errors.push(llabel + ' 缺少 text 字符串');
    if (l.scope !== undefined && l.scope !== null && LOG_SCOPES.indexOf(l.scope) === -1) {
      errors.push(llabel + ' scope 只能是 ' + LOG_SCOPES.map(function (s) { return '"' + s + '"'; }).join(' / '));
    }
    if (l.field !== undefined && l.field !== null && typeof l.field !== 'string') {
      errors.push(llabel + ' field 必须是字符串或 null');
    }
    checkIdRefFields(l, llabel, errors, opts);
    // 来源渠道级 / 字段级日志都要定位到具体来源渠道 → sourceId 必填。
    if ((l.scope === 'source' || l.scope === 'field') && l.sourceId == null) {
      errors.push(llabel + ' scope="' + l.scope + '" 时 sourceId 不能为空');
    }
    const field = typeof l.field === 'string' ? l.field : '';
    if (!field) return;
    if (l.scope !== 'field') errors.push(llabel + ' 只有 scope="field" 的日志行才允许有 field');
    if (l.channelId == null || l.sourceId == null) {
      errors.push(llabel + ' field 非空时 channelId 与 sourceId 都不能为空（锚点与关联用 id，不解析 text）');
    }
  });
}

// 版本闸门：**先判版本，不兼容就直接判失败，不再逐字段校验**。
// 理由：不兼容变更通常是结构性大改（改名 / 改形状），继续按当前契约逐字段检查
// 只会产出大量误导性错误（几十条“缺字段”掩盖了真正原因），也没法逐条修。
//
// 版本来源优先级：
//   1. `opts.formatVersion`（调用方显式给：扫描器从 batch-meta.json 读，validateFile 自动探测同事目录）
//   2. `json.formatVersion`（数据文件自带；当前生成器不写，为将来预留）
//   3. 都没有 → 视为当前版本（兼容），行为与改动前一致
//
// 版本白名单（可兼容版本）来源优先级：
//   1. `opts.compatibleApiVersions`（server.js 等调用方显式传入，通常是已加载的 CFG.compatibleApiVersions）
//   2. 配置文件顶层的 `compatibleApiVersions`（configCompatibleApiVersions()，与查看器同一口径）
//   3. 配置缺失 / 非法 → `DEFAULT_COMPATIBLE_API_VERSIONS`
function versionGateError(json, opts) {
  const o = opts || {};
  const declared = o.formatVersion !== undefined && o.formatVersion !== null
    ? o.formatVersion
    : json.formatVersion;
  if (declared === undefined || declared === null || declared === '') return null;
  // 可兼容版本一律经 normalizeCompatibleApiVersions 归一（去重升序 + 补上当前版本），
  // 不在代码里写死具体版本号。
  const list = normalizeCompatibleApiVersions(
    o.compatibleApiVersions !== undefined ? o.compatibleApiVersions : configCompatibleApiVersions());
  if (apiVersionSupported(declared, list)) return null;
  const allowed = list.map(function (v) { return 'v' + v; }).join(' / ');
  return '数据文件版本不兼容：formatVersion=' + declared + '，兼容版本为 ' + allowed +
    ' → 已跳过字段级校验';
}

export function validateDataset(json, opts) {
  const errors = [];
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return { ok: false, errors: ['数据文件顶层必须是对象'] };
  }
  // ① 版本闸门：不兼容时只报这一条，后面的字段 / 引用 / 声明表校验全部跳过。
  const versionError = versionGateError(json, opts);
  if (versionError) return { ok: false, errors: [versionError], versionIncompatible: true };
  // ② 以下为版本兼容时的常规结构校验。
  if (!Array.isArray(json.items)) {
    errors.push('缺少 items 数组');
    return { ok: false, errors };
  }
  if (json.mode !== undefined && json.mode !== 'single' && json.mode !== 'multi') {
    errors.push('mode 只能是 "single" 或 "multi"，当前为：' + json.mode);
  }
  if (json.reportEnv !== undefined && json.reportEnv !== null && typeof json.reportEnv !== 'string') {
    errors.push('reportEnv 必须是字符串');
  }
  // 顶层 creationType / skippedItems 为单文件与多文件清单共有字段（见 docs/DATA_SCHEMA.md §1 / §2）。
  // 显式 null 视为「未提供」（Java 生成器的 ObjectMapper 保留 null）。
  if (json.creationType !== undefined && json.creationType !== null
      && json.creationType !== 'sample' && json.creationType !== 'user') {
    errors.push('creationType 只能是 "sample" 或 "user"，当前为：' + json.creationType);
  }
  // 顶层声明表（`$root.reportChannelDefs` / `$root.sourceChannelDefs` / `$root.usedCtxKeyDefs`）：
  // 渠道 / 来源渠道 / 字段 / ctxKey 的**定义**只写一次。
  // 契约：item.channels / item.ctxDtls / 规则里的 ctxRaw / metaCtxs 引用**必须是已声明的**（引用 ⊆ 声明）；
  // item 里可以重复写名称（便于人读），但必须与声明一致。
  // 三张表都允许省略：只有都不被引用时才不需要（空数据集 / 无 channels 的夹具）。
  // 键顺序固定为 `mode` → `reportEnv` → `creationType` → `reportChannelDefs` → `sourceChannelDefs`
  // → `usedCtxKeyDefs` → `skippedItems` → `items`（见 docs/DATA_SCHEMA.md §1）。
  if (json.reportChannelDefs !== undefined && !Array.isArray(json.reportChannelDefs)) {
    errors.push('reportChannelDefs 必须是数组（顶层报告渠道声明表）');
  }
  if (json.sourceChannelDefs !== undefined && !Array.isArray(json.sourceChannelDefs)) {
    errors.push('sourceChannelDefs 必须是数组（顶层来源渠道声明表）');
  }
  // ctxKey 声明表同样是「定义只写一次」，但**允许两种形态**（都属 v4 契约，格式版本号不变）：
  //   旧：{ <ctxKey>: { id, type, rules, def } }     新：[{ name, id, type, rules, def }]
  // 形态判定 / 缺 id / 重复 id 等结构问题由 public/core.js 的 normalizeCtxKeyDefs() 统一报出（见下文）。
  // 旧键名（channels / sources / ctxKeyDefs）与旧 item 元数据名（platformTradeId / platformDealId）
  // 已移除：出现即报错，避免两套口径共存。
  ['channels', 'sources'].forEach(function (k) {
    if (json[k] !== undefined) {
      errors.push(k + ' 已改名（报告渠道 -> reportChannelDefs、来源渠道 -> sourceChannelDefs）');
    }
  });
  if (json.ctxKeyDefs !== undefined) {
    errors.push('ctxKeyDefs 已改名（-> usedCtxKeyDefs）');
  }
  // 声明表（**只由顶层 reportChannelDefs 填充**）：id -> { id, name, def, fieldById }。
  const chDeclared = {};
  const chDeclaredByName = {};
  // 声明表（来源渠道）：id -> name / name -> id。
  const srcDeclared = {};
  const srcDeclaredByName = {};
  // 报告渠道声明：id 数据集内全局唯一（同一 id → 同一 name，反之亦然）。
  // id / 名称的合法集合完全由本文件的 reportChannelDefs 决定（任意正整数 id 均可），
  // 不套用代码内的预设表 —— 数据文件的声明表才是唯一来源。
  const declareChannel = function (id, name, label) {
    if (chDeclared[id] != null && chDeclared[id].name !== name) {
      errors.push(label + ' 渠道 id=' + id + ' 在 reportChannelDefs 声明表内已指向「' + chDeclared[id].name + '」，与「' + name + '」冲突（声明必须唯一）');
      return;
    }
    if (chDeclaredByName[name] != null && chDeclaredByName[name] !== id) {
      errors.push(label + ' 渠道「' + name + '」在 reportChannelDefs 声明表内已使用 id=' + chDeclaredByName[name] + '，与 id=' + id + ' 冲突（声明必须唯一）');
      return;
    }
    chDeclared[id] = { id: id, name: name, fieldById: {}, fieldIdByName: {} };
    chDeclaredByName[name] = id;
  };
  // 来源渠道声明：声明表在顶层，因此 id 与名称都**数据集级唯一**。
  const declareSource = function (id, name, label) {
    if (srcDeclared[id] != null && srcDeclared[id] !== name) {
      errors.push(label + ' 来源渠道 id=' + id + ' 在 sourceChannelDefs 声明表内已指向「' + srcDeclared[id] + '」，与「' + name + '」冲突（声明必须唯一）');
      return;
    }
    if (srcDeclaredByName[name] != null && srcDeclaredByName[name] !== id) {
      errors.push(label + ' 来源渠道「' + name + '」在 sourceChannelDefs 声明表内已使用 id=' + srcDeclaredByName[name] + '，与 id=' + id + ' 冲突（声明必须唯一）');
      return;
    }
    srcDeclared[id] = name;
    srcDeclaredByName[name] = id;
  };
  // 顶层声明表校验：必须先于 item 扫描（item 里只有 id 引用）。
  if (Array.isArray(json.reportChannelDefs)) {
    json.reportChannelDefs.forEach(function (c, i) {
      const label = 'reportChannelDefs[' + i + ']';
      if (!c || typeof c !== 'object' || Array.isArray(c)) { errors.push(label + ' 必须是对象'); return; }
      if (typeof c.id !== 'number' || !Number.isInteger(c.id) || c.id <= 0) { errors.push(label + ' 缺少正整数 id'); return; }
      if (typeof c.name !== 'string' || !c.name) { errors.push(label + ' 缺少 name'); return; }
      if (c.desc !== undefined && c.desc !== null && typeof c.desc !== 'string') errors.push(label + ' desc 必须是字符串或 null');
      if (c.format !== undefined && c.format !== null && c.format !== 'xml' && c.format !== 'csv') {
        errors.push(label + ' format 只能是 "xml" / "csv" 或省略，当前为：' + c.format);
      }
      declareChannel(c.id, c.name, label);
      const declared = chDeclared[c.id];
      if (!declared) return;
      declared.def = c;
      // 字段定义注册表（fieldDefs）：报告渠道级别，渠道内 id 唯一。
      if (c.fieldDefs !== undefined && c.fieldDefs !== null && !Array.isArray(c.fieldDefs)) {
        errors.push(label + ' fieldDefs 必须是数组');
      }
      (Array.isArray(c.fieldDefs) ? c.fieldDefs : []).forEach(function (d, di) {
        const dlabel = label + '.fieldDefs[' + di + ']';
        if (!d || typeof d !== 'object' || Array.isArray(d)) { errors.push(dlabel + ' 必须是对象'); return; }
        if (typeof d.id !== 'string' || !/^\d+$/.test(d.id)) { errors.push(dlabel + ' 缺少数字字符串 id'); return; }
        if (typeof d.name !== 'string' || !d.name) errors.push(dlabel + ' 缺少 name');
        if (typeof d.userTag !== 'string') errors.push(dlabel + ' 缺少 userTag');
        if (typeof d.type !== 'string') errors.push(dlabel + ' 缺少 type');
        if (declared.fieldById[d.id]) {
          errors.push(dlabel + ' 字段 id=' + d.id + ' 在「' + c.name + '」渠道内重复');
          return;
        }
        declared.fieldById[d.id] = d;
        declared.fieldIdByName[String(d.name)] = d.id;
      });
    });
  }
  if (Array.isArray(json.sourceChannelDefs)) {
    json.sourceChannelDefs.forEach(function (s, i) {
      const label = 'sourceChannelDefs[' + i + ']';
      if (!s || typeof s !== 'object' || Array.isArray(s)) { errors.push(label + ' 必须是对象'); return; }
      if (typeof s.id !== 'number' || !Number.isInteger(s.id) || s.id <= 0) { errors.push(label + ' 缺少正整数 id'); return; }
      if (typeof s.name !== 'string' || !s.name) { errors.push(label + ' 缺少 name'); return; }
      if (s.format !== undefined && s.format !== null && s.format !== 'xml' && s.format !== 'csv') {
        errors.push(label + ' format 只能是 "xml" / "csv" 或省略，当前为：' + s.format);
      }
      declareSource(s.id, s.name, label);
    });
  }
  // ctxKey 声明表：旧形态 `<ctxKey> -> { id, type, rules, def }` / 新形态 `[{ name, id, type, rules, def }]`。
  //   - id 数据集内唯一（name 允许重复：**同名不同 id 是不同 ctxKey**，这正是改用数组形态的原因）；
  //   - rules 只能是 fmd / cvt / vdt；条目不得带 hits（命中数是 item 级信息）。
  // 结构类问题（形态非法 / 缺 name / 缺正整数 id / id 或 (name,id) 重复）由 core.js 归一化后直接报出，
  // 文案沿用 `usedCtxKeyDefs.<name>`（旧形态）与 `usedCtxKeyDefs[<i>]`（新形态）两种 label。
  const ctxDecl = normalizeCtxKeyDefs(json.usedCtxKeyDefs);
  ctxDecl.errors.forEach(function (e) { errors.push(e); });
  const ctxDeclared = {}; // id -> name（metaCtxs / ctxDtls 的 id 引用解析）
  ctxDecl.list.forEach(function (entry) {
    const label = entry.label;
    const d = entry.raw || {};
    if (entry.id != null && ctxDeclared[entry.id] == null) ctxDeclared[entry.id] = entry.name;
    if (d.type !== undefined && d.type !== null && d.type !== 'builtin' && d.type !== 'user') {
      errors.push(label + ' 的 type 只能是 "builtin" 或 "user"');
    }
    const rules = d.rules;
    const okRules = (Array.isArray(rules) && rules.length > 0 && rules.every(function (r) { return CTX_RULES.indexOf(r) >= 0; }))
      || CTX_RULES.indexOf(rules) >= 0;
    if (!okRules) errors.push(label + ' 的 rules 必须是 ' + CTX_RULES.join(' / ') + ' 之一或由它们组成的数组');
    if (d.def !== undefined && d.def !== null && typeof d.def !== 'string') errors.push(label + ' 的 def 必须是字符串或 null');
    if (d.hits !== undefined) errors.push(label + ' 不应带 hits（命中数与 item 绑定，写在 item.ctxDtls 里）');
  });
  // 消息段的名称解析：引用 ⊆ 声明（只按名称校验，消息段不带 id）。
  const refOpts = {
    hasChannel: function (name) { return chDeclaredByName[name] != null; },
    hasSource: function (name) { return srcDeclaredByName[name] != null; },
    resolveChannelName: function (id) {
      return chDeclared[id] != null ? chDeclared[id].name : null;
    },
    resolveSourceName: function (srcId) {
      return srcDeclared[srcId] != null ? srcDeclared[srcId] : null;
    },
  };
  const pendingSkipped = Array.isArray(json.skippedItems) ? json.skippedItems : [];
  if (json.skippedItems !== undefined && json.skippedItems !== null && !Array.isArray(json.skippedItems)) {
    errors.push('skippedItems 必须是数组');
  }
  // `enabledChannels` 已彻底移除（改为 `channels[].enabled`）：出现即报错，避免两份口径共存。
  if (json.enabledChannels !== undefined) {
    errors.push('enabledChannels 已移除（渠道启用标记改为 channels[].enabled）');
  }

  const mode = json.mode === 'multi' ? 'multi' : 'single';
  json.items.forEach(function (item, i) {
    const label = 'items[' + i + ']';
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(label + ' 必须是对象');
      return;
    }
    if (typeof item.tradeId !== 'string' || !item.tradeId) {
      errors.push(label + ' 缺少 tradeId');
    }
    if (mode === 'multi') {
      if (typeof item.file !== 'string' || !item.file) {
        errors.push(label + '（多文件模式）缺少 file 字段');
      }
      if (item.summary !== undefined && item.summary !== null
          && (typeof item.summary !== 'object' || Array.isArray(item.summary))) {
        errors.push(label + '（多文件模式）summary 必须是对象');
      }
      return;
    }
    // 单文件模式
    if (!Array.isArray(item.channels)) {
      errors.push(label + ' 缺少 channels 数组');
      return;
    }
    // item.ctxDtls：只写 `{ id, hits }`（新形态数组）或 `<ctxKey>: { hits }`（旧形态对象）。
    //   - 新形态：id 是引用，名称 / 定义全在顶层 usedCtxKeyDefs；
    //   - 旧形态：名称就是引用（对象键表达不了「同名不同 id」，因此重名数据必须用数组）。
    // 两种形态**不得混用**：声明表是数组时 item 必须数组，反之亦然（混用 = 写端只改了一半，语义无法唯一确定）。
    const itemCtx = normalizeCtxDtls(item.ctxDtls, ctxDecl);
    const itemCtxIds = {}; // metaCtxs 的 id 引用必须同时出现在本 item 的 ctxDtls 里
    if (item.ctxDefs !== undefined) {
      errors.push(label + ' ctxDefs 已改名（-> ctxDtls）');
    }
    if (item.ctxDtls !== undefined && itemCtx.form === 'invalid') {
      errors.push(label + ' ctxDtls 必须是对象（旧版：ctxKey -> { hits }）或数组（新版：[{ id, hits }]）');
    } else if (item.ctxDtls) {
      if (ctxDecl.form === 'array' && itemCtx.form === 'object') {
        errors.push(label + ' ctxDtls 与顶层 usedCtxKeyDefs 的形态不一致：声明表是数组（新版），本 item 必须是 [{ id, hits }]');
      }
      if (ctxDecl.form === 'object' && itemCtx.form === 'array') {
        errors.push(label + ' ctxDtls 与顶层 usedCtxKeyDefs 的形态不一致：声明表是对象（旧版），本 item 必须是 { <ctxKey>: { hits } }');
      }
      itemCtx.errors.forEach(function (e) { errors.push(label + ' ' + e); });
      itemCtx.list.forEach(function (entry) {
        const dlabel = label + ' ' + entry.label;
        const raw = entry.raw || {};
        if (entry.id != null) itemCtxIds[entry.id] = true;
        if (raw.hits !== undefined && raw.hits !== null && typeof raw.hits !== 'string') {
          errors.push(dlabel + ' 的 hits 必须是字符串或 null');
        }
        ['id', 'type', 'rules', 'def'].forEach(function (k) {
          if (raw[k] === undefined) return;
          if (k === 'id') {
            // 数组形态的 id 就是引用本身；对象形态不允许重复写 id（名称已经是引用）。
            if (itemCtx.form === 'object') {
              errors.push(dlabel + ' 不应带 id（ctxKey 本身就是引用，id 只在 usedCtxKeyDefs 里写）');
            }
            return;
          }
          errors.push(dlabel + ' 不应带 ' + k + '（定义已移到顶层 usedCtxKeyDefs' + (entry.name ? '.' + entry.name : '') + '）');
        });
        if (itemCtx.form === 'array' && raw.name !== undefined) {
          errors.push(dlabel + ' 不应带 name（名称只写在 usedCtxKeyDefs 声明表里，item 只留 id 引用）');
        }
      });
    }
    // item 元数据改名（无向后兼容）：旧键名出现即报错，避免新旧字段并存导致筛选静默失效。
    if (item.platformTradeId !== undefined) errors.push(label + ' platformTradeId 已改名（-> platformOriTradeId）');
    if (item.platformDealId !== undefined) errors.push(label + ' platformDealId 已改名（-> platformOriTradeDealId）');
    if (item.enabledChannels !== undefined) {
      errors.push(label + ' enabledChannels 已移除（渠道启用标记改为 channels[].enabled）');
    }
    ['warnings', 'errors', 'uncompared', 'logs'].forEach(function (k) {
      if (item[k] !== undefined && !Array.isArray(item[k])) errors.push(label + ' ' + k + ' 必须是数组');
    });
    // item 级引用的作用域：渠道 / 来源渠道 id 必须在顶层声明表里已声明（引用 ⊆ 声明）；
    // 规则里的 metaCtxs 引用必须同时出现在顶层 usedCtxKeyDefs 与本 item 的 ctxDtls 里。
    const itemRefOpts = {
      expectKnown: true,
      hasChannel: refOpts.hasChannel,
      hasSource: refOpts.hasSource,
      resolveChannelName: function (id) {
        return chDeclared[id] != null ? chDeclared[id].name : null;
      },
      resolveSourceName: function (srcId) {
        return srcDeclared[srcId] != null ? srcDeclared[srcId] : null;
      },
    };
    item.channels.forEach(function (ch, ci) {
      const clabel = label + '.channels[' + ci + ']';
      if (!ch || typeof ch !== 'object') {
        errors.push(clabel + ' 必须是对象');
        return;
      }
      // 渠道稳定标识：正整数，且**必须已在顶层 reportChannelDefs 声明表里声明**（item 里不再接受新定义）。
      let chFields = {};
      if (typeof ch.id !== 'number' || !Number.isInteger(ch.id) || ch.id <= 0) {
        errors.push(clabel + ' 缺少正整数 id（report channel id）');
      } else if (chDeclared[ch.id] == null) {
        errors.push(clabel + ' id=' + ch.id + ' 未在顶层 reportChannelDefs 声明表里声明（item 里的报送渠道必须是已声明的渠道）');
      } else {
        const declared = chDeclared[ch.id];
        chFields = declared.fieldById;
        // item 上重复写了 name / desc / format 时必须与声明一致（双写不能各说一套）。
        if (ch.name !== undefined && ch.name !== null && ch.name !== '' && ch.name !== declared.name) {
          errors.push(clabel + ' name「' + ch.name + '」与顶层声明「' + declared.name + '」不一致');
        }
        ['desc', 'format'].forEach(function (k) {
          const def = declared.def;
          if (ch[k] !== undefined && ch[k] !== null && def && def[k] !== undefined && def[k] !== null && ch[k] !== def[k]) {
            errors.push(clabel + ' ' + k + ' 与顶层渠道声明不一致：' + JSON.stringify(ch[k]) + ' vs ' + JSON.stringify(def[k]));
          }
        });
      }
      // 启用标记：唯一口径 channels[].enabled（缺省视为 true）。
      if (ch.enabled !== undefined && ch.enabled !== null && typeof ch.enabled !== 'boolean') {
        errors.push(clabel + ' enabled 必须是布尔值或省略（省略 = 启用）');
      }
      // 字段定义注册表已迁移到顶层（reportChannelDefs[].fieldDefs）：item 里出现即报错。
      if (ch.fields !== undefined) {
        errors.push(clabel + ' fields 已迁移到 reportChannelDefs[].fieldDefs（item 里只引用字段 id）');
      }
      // 输入 / 配置文件（可选）：eo / ao / other 是文件条目数组（{ name, path } 对象或文件名字符串），
      // excel 是映射配置 { file, sheet?, path? }。`other` = 额外输入文件（查看器「输入 / 配置文件」里以 EX 展示）。
      if (ch.files !== undefined && ch.files !== null) {
        if (typeof ch.files !== 'object' || Array.isArray(ch.files)) {
          errors.push(clabel + ' files 必须是对象（{ eo, ao, other, excel }）');
        } else {
          ['eo', 'ao', 'other'].forEach(function (k) {
            const list = ch.files[k];
            if (list === undefined || list === null) return;
            if (!Array.isArray(list)) { errors.push(clabel + '.files.' + k + ' 必须是数组'); return; }
            list.forEach(function (f, fi) {
              const flabel = clabel + '.files.' + k + '[' + fi + ']';
              if (typeof f === 'string') {
                if (!f.trim()) errors.push(flabel + ' 文件名不能为空');
                return;
              }
              if (!f || typeof f !== 'object' || Array.isArray(f)) {
                errors.push(flabel + ' 必须是 { name, path } 对象或文件名字符串');
                return;
              }
              if (typeof f.name !== 'string' || !f.name.trim()) errors.push(flabel + ' 缺少 name（文件名）');
              if (f.path !== undefined && f.path !== null && typeof f.path !== 'string') {
                errors.push(flabel + ' path 必须是字符串');
              }
            });
          });
          if (ch.files.excel !== undefined && ch.files.excel !== null
              && (typeof ch.files.excel !== 'object' || Array.isArray(ch.files.excel))) {
            errors.push(clabel + '.files.excel 必须是对象（{ file, sheet, path }）');
          }
        }
      }
      if (!Array.isArray(ch.sources)) errors.push(clabel + ' 缺少 sources 数组');
      if (Array.isArray(ch.sources)) {
        ch.sources.forEach(function (s, si) {
          const slabel = clabel + '.sources[' + si + ']';
          if (!s || typeof s !== 'object') { errors.push(slabel + ' 必须是对象'); return; }
          // 来源渠道稳定标识：正整数，且**必须已在顶层 sourceChannelDefs 声明表里声明**。
          if (typeof s.id !== 'number' || !Number.isInteger(s.id) || s.id <= 0) {
            errors.push(slabel + ' 缺少正整数 id（source id）');
          } else if (srcDeclared[s.id] == null) {
            errors.push(slabel + ' id=' + s.id + ' 未在顶层 sourceChannelDefs 声明表里声明（item 里的来源渠道必须是已声明的来源渠道）');
          } else if (typeof s.name === 'string' && s.name !== '' && s.name !== srcDeclared[s.id]) {
            errors.push(slabel + ' name「' + s.name + '」与顶层声明「' + srcDeclared[s.id] + '」不一致');
          }
          if (!Array.isArray(s.fields)) { errors.push(slabel + ' 缺少 fields 数组'); return; }
          s.fields.forEach(function (f, fi) {
            const flabel = slabel + '.fields[' + fi + ']';
            if (!f || typeof f !== 'object') { errors.push(flabel + ' 必须是对象'); return; }
            // 字段 id 引用：必须是**父级报告渠道** fieldDefs 里已声明的字段（引用 ⊆ 声明）。
            if (typeof f.id !== 'string' || !/^\d+$/.test(f.id)) {
              errors.push(flabel + ' 缺少数字字符串 id');
            } else if (typeof ch.id === 'number' && chDeclared[ch.id] != null && chFields[f.id] == null) {
              errors.push(flabel + ' id=' + f.id + ' 未在报告渠道「' + chDeclared[ch.id].name + '」的 fieldDefs 里声明');
            }
            // cvtLeft / cvtRight / vdt 为可选配置，允许为 null。
            ['cvtLeft', 'cvtRight', 'vdt'].forEach(function (rk) {
              if (f[rk] !== undefined && f[rk] !== null && (typeof f[rk] !== 'object' || Array.isArray(f[rk]))) {
                errors.push(flabel + ' ' + rk + ' 必须为对象或 null');
              }
            });
            // resultAlert（告警补充说明，与 resultText 同级）：可选，允许为 null 或省略（均按 null 处理）。
            if (f.resultAlert !== undefined && f.resultAlert !== null && typeof f.resultAlert !== 'string') {
              errors.push(flabel + ' resultAlert 必须是字符串或 null（可省略）');
            }
            // 各规则对象：ctx 引用（id）、值来源格式（valueSrcFmt）。
            ['cmpLeft', 'cmpRight', 'cvtLeft', 'cvtRight', 'vdt'].forEach(function (rk) {
              const r = f[rk];
              if (!r || typeof r !== 'object') return;
              if (r.ctx !== undefined) {
                errors.push(flabel + ' ' + rk + '.ctx 已改名（-> ctxRaw）');
              }
              if (r.ctxs !== undefined) {
                errors.push(flabel + ' ' + rk + '.ctxs 已改名（-> metaCtxs）');
              }
              if (r.ctxRaw !== undefined && r.ctxRaw !== null && typeof r.ctxRaw !== 'string') {
                errors.push(flabel + ' ' + rk + '.ctxRaw 必须是字符串（命中 ctxKey 的原始表达式）或 null');
              }
              if (r.metaCtxs !== undefined && r.metaCtxs !== null && !Array.isArray(r.metaCtxs)) {
                errors.push(flabel + ' ' + rk + '.metaCtxs 必须是数组（ctxKey id 引用）');
              }
              if (r.srcType !== undefined) {
                errors.push(flabel + ' ' + rk + '.srcType 已改名（-> valueSrcFmt，值为 "csv" / "xml"）');
              }
              if (r.valueSrcFmt !== undefined && r.valueSrcFmt !== null && r.valueSrcFmt !== 'csv' && r.valueSrcFmt !== 'xml') {
                errors.push(flabel + ' ' + rk + '.valueSrcFmt 只能是 "csv" / "xml"，当前为：' + r.valueSrcFmt);
              }
              (Array.isArray(r.metaCtxs) ? r.metaCtxs : []).forEach(function (cid) {
                if (typeof cid !== 'number' || ctxDeclared[cid] == null) {
                  errors.push(flabel + ' ' + rk + '.metaCtxs 引用了未在 usedCtxKeyDefs 声明的 ctx id：' + cid);
                } else if (!itemCtxIds[cid]) {
                  errors.push(flabel + ' ' + rk + '.metaCtxs 引用的 ctxKey「' + ctxDeclared[cid] + '」未写在本 item 的 ctxDtls 里');
                }
              });
            });
          });
        });
      }
    });
    // 日志行按 id 引用（渠道 / 来源渠道 id 必须已在顶层声明表里声明）。
    if (Array.isArray(item.logs)) validateLogEntries(item.logs, label + '.logs', errors, itemRefOpts);
    // 消息段只写名称：名称必须能在顶层声明表里解析（引用 ⊆ 声明）。
    ['warnings', 'errors', 'uncompared'].forEach(function (k) {
      (Array.isArray(item[k]) ? item[k] : []).forEach(function (m, mi) {
        if (!m || typeof m !== 'object' || Array.isArray(m)) { errors.push(label + '.' + k + '[' + mi + '] 必须是对象'); return; }
        checkMessageRef(m, label + '.' + k + '[' + mi + ']', errors, refOpts);
      });
    });
  });
  // skippedItems 是**数据集级**条目（引用的是别的 item）：名称 + id 双写。
  // 生成器会把它们引用的渠道 / 来源渠道一并补进声明表，因此 id 也必须能解析。
  pendingSkipped.forEach(function (s, i) {
    const label = 'skippedItems[' + i + ']';
    if (!s || typeof s !== 'object' || Array.isArray(s)) { errors.push(label + ' 必须是对象'); return; }
    if (typeof s.itemId !== 'string' || !s.itemId) errors.push(label + ' 缺少 itemId');
    if (typeof s.reason !== 'string' || !s.reason) errors.push(label + ' 缺少 reason');
    checkIdRefFields(s, label, errors, refOpts);
  });

  return { ok: errors.length === 0, errors };
}

export function validateFile(filePath, opts) {
  try {
    const json = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const o = Object.assign({}, opts || {});
    // 批次数据文件旁边一般有 batch-meta.json：自动取它的 formatVersion 做版本闸门（
    // 数据根下的主数据集、合并后的临时清单没有这个文件 → 不做版本判定）。
    if (o.formatVersion === undefined) {
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(path.dirname(filePath), 'batch-meta.json'), 'utf8'));
        if (meta && meta.formatVersion !== undefined && meta.formatVersion !== null) o.formatVersion = meta.formatVersion;
      } catch (e) { /* 没有 batch-meta.json：不闸门 */ }
    }
    return { file: filePath, ...validateDataset(json, o) };
  } catch (e) {
    return { file: filePath, ok: false, errors: ['解析失败：' + e.message] };
  }
}

export function main() {
  const argv = process.argv.slice(2);
  const files = argv.length ? argv : ['public/report-validation-data.json'];
  let fail = 0;
  files.forEach(function (f) {
    const r = validateFile(f);
    if (r.ok) console.log('OK  ' + f);
    else {
      fail++;
      console.log('FAIL ' + f);
      r.errors.forEach(function (e) { console.log('   - ' + e); });
    }
  });
  process.exit(fail ? 1 : 0);
}

if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
