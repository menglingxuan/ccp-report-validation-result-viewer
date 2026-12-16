/* ============================================================
 * core.js — 纯函数核心（无 DOM / 无应用状态，可被主线程与 Worker 共用）
 * 所有函数均为纯计算：相同输入 -> 相同输出，不读写全局状态。
 * ============================================================ */

/* ---------- API（数据契约）版本 ----------
 * 唯一的配置项是顶层 `compatibleApiVersions`（查看器允许加载的 formatVersion 白名单）：
 *   "compatibleApiVersions": [4]
 * 这里只放**默认值**（配置缺失 / 非法时的兜底）。
 *
 * 写入方（扫描器缺省值、JS / Java 生成器）用代码里的 `DEFAULT_API_VERSION`
 * （Java 侧为 `ValidationJsonGenerator.API_VERSION` / `BasicBatchMetaGenerator.API_VERSION`），
 * 不读配置：配置只负责「查看器允许加载哪些版本」。
 *
 * v4：`item.ctxDefs` -> `item.ctxDtls`（去掉冗余的 id，值是 `{ hits }`）；
 *     规则对象 `ctx` -> `ctxRaw`、`ctxs` -> `metaCtxs`。不做向后兼容。
 * ------------------------------------------------------------------ */
export const DEFAULT_API_VERSION = 4;
export const DEFAULT_COMPATIBLE_API_VERSIONS = [4];

/**
 * 归一配置项 `compatibleApiVersions`：返回去重升序的正整数数组。
 * 非法 / 缺失 -> 回退 {@link DEFAULT_COMPATIBLE_API_VERSIONS}；
 * 若 `DEFAULT_API_VERSION`（生成器写出的当前版本）不在列表内则自动补上，
 * 否则本查看器自己生成的批次会被自己判为「版本不兼容」。
 */
export function normalizeCompatibleApiVersions(raw) {
  let list = Array.isArray(raw)
    ? raw.map(Number).filter(function (n) { return Number.isInteger(n) && n > 0; })
    : [];
  if (!list.length) list = DEFAULT_COMPATIBLE_API_VERSIONS.slice();
  if (list.indexOf(DEFAULT_API_VERSION) === -1) list.push(DEFAULT_API_VERSION);
  return Array.from(new Set(list)).sort(function (a, b) { return a - b; });
}

// 批次 / 数据文件的 formatVersion 是否在支持范围内（缺省按 DEFAULT_API_VERSION 处理）。
export function apiVersionSupported(v, compatibleApiVersions) {
  const list = Array.isArray(compatibleApiVersions) && compatibleApiVersions.length
    ? compatibleApiVersions
    : DEFAULT_COMPATIBLE_API_VERSIONS;
  const n = v === undefined || v === null || v === '' ? DEFAULT_API_VERSION : Number(v);
  return list.indexOf(n) !== -1;
}

/**
 * 收藏项对应批次的状态（决定收藏夹里的徽章）：
 *   - `missing`  ：批次不存在 / 已软删除 → 「缺失」
 *   - `incompat` ：批次存在但 `formatVersion` 不在 `compatibleApiVersions` 内 → 「不兼容」
 *                 （升级数据文件版本号后，旧批次就变成这一类）
 *   - `ok`       ：可正常加载
 * 「缺失」优先于「不兼容」：批次先要存在（且未删除）才谈得上版本兼容性。
 */
export function favoriteStateOf(batch, compatible) {
  if (!batch || batch.deleted === true) return 'missing';
  return compatible ? 'ok' : 'incompat';
}

/**
 * dock 方块（小卡片）的角标：同一时刻最多只显示一个，优先级从高到低为
 *   `new`（新增批次）> `pin`（置顶）> `fav`（收藏）> `incompat`（版本不兼容）
 * 优先级低的状态不再换角位显示，而是直接不显示 —— N 个角位各自挂标记会让方块四周
 * 看起来很杂乱。完整状态仍会拼进方块的 aria-label，读屏信息不受影响。
 * 入参：{ fresh, pinned, fav, compatible }（缺省一律按 false / 兼容处理）
 * 返回：`'new' | 'pin' | 'fav' | 'incompat'`，无角标时返回空字符串。
 */
export function dockBadgeOf(state) {
  const s = state || {};
  if (s.fresh) return 'new';
  if (s.pinned) return 'pin';
  if (s.fav) return 'fav';
  if (s.compatible === false) return 'incompat';
  return '';
}

/* ---------- 批次列表「按标签筛选」（多选，可切换 任一 / 全部） ---------- */
// 多选标签之间的组合方式：'any'（默认，命中任意一个 = 并集）/ 'all'（必须同时命中 = 交集）。
export const BATCH_TAG_MODES = ['any', 'all'];

/**
 * 批次是否命中「按标签筛选」。
 *   - `selected` 为空 / 非数组 → 不过滤（恒命中）；
 *   - `mode === 'all'` → 批次必须包含**全部**已选标签；
 *   - 其余（默认 `'any'`）→ 批次包含**任意一个**已选标签即命中。
 * 标签按字符串**精确**比较（大小写敏感）：索引里的 tags 就是原样存储，筛选必须同口径，
 * 否则「勾上看到 0 条」会变成难查的隐性 bug。
 */
export function batchTagMatch(batchTags, selected, mode) {
  const want = (Array.isArray(selected) ? selected : [])
    .filter(function (x) { return typeof x === 'string' && x !== ''; });
  if (!want.length) return true;
  const have = Array.isArray(batchTags) ? batchTags : [];
  if (mode === 'all') return want.every(function (t) { return have.indexOf(t) !== -1; });
  return want.some(function (t) { return have.indexOf(t) !== -1; });
}

/**
 * 标签候选 + 命中条数（供「标签面板」渲染）。
 * 计数口径由调用方决定：`app.js` 传的是「当前范围 + 其它已应用筛选（**不含标签本身**）」的批次，
 * 因此每行的 N = 勾上该标签后能看到的批次数（且不会因为勾选动作本身而跳动）。
 * 输出按标签名 `localeCompare` 排序（与旧的下拉选项同一顺序）。
 * @param {Array} batches 批次数组（缺字段 / 非数组一律按空处理）
 * @returns {Array<{tag: string, count: number}>}
 */
export function batchTagFacets(batches) {
  const counts = new Map();   // 用 Map：标签名可能叫 "constructor" 之类，普通对象会串原型
  (Array.isArray(batches) ? batches : []).forEach(function (b) {
    const tags = b && Array.isArray(b.tags) ? b.tags : [];
    // 同一批次里重复的标签只计一次（`sanitizeTags()` 本会去重，这里防御手工编辑的索引）；
    // 空串 / 纯空白 / 非字符串一律不进候选（否则面板里会出现一行看不见的标签）。
    new Set(tags.filter(function (tag) { return typeof tag === 'string' && tag.trim() !== ''; }))
      .forEach(function (tag) { counts.set(tag, (counts.get(tag) || 0) + 1); });
  });
  return Array.from(counts.entries())
    .map(function (e) { return { tag: e[0], count: e[1] }; })
    .sort(function (a, b) { return a.tag.localeCompare(b.tag); });
}

// 限定名（大小写不敏感）：tag:/userTag: 都会匹配「用户标签」列（含原始值与显示标签）。
// 每个限定名可带 `fmt`：`aoEl`（右侧定位表达式）列的内容格式**按行**不同（xml/xpath 还是 csv 列），
// 因此 `xpath:` / `csv:` 必须靠 `fmt` 区分，否则两个前缀只是同一列的别名（搜 csv 会混进 XPath 行）。
const SEARCH_KEYS = {
  field: { key: 'field' },
  xpath: { key: 'aoEl', fmt: 'xpath' },
  csv: { key: 'aoEl', fmt: 'csv' },
  tag: { key: 'userTagHay' },
  usertag: { key: 'userTagHay' },
  eo: { key: 'eo' },
  ao: { key: 'ao' },
  ctx: { key: 'ctxs' },
  desc: { key: 'remarks' },
};

// 该行的右侧定位表达式是否为 CSV 列（否则视为 XPath/XML 路径）。
// 与界面一致：只有 valueSrcFmt === 'csv' 才显示 CSV 徒章（flatFields 缺省写 'xml'，旧数据无此字段也按 XPath 处理）。
export function isCsvValueRow(r) {
  return String((r && r.valueSrcFmt) || '').toLowerCase() === 'csv';
}

// 多文件清单里每个 item 的预计算 summary（total/passed/failed/rate/warnings/…）。
// 清单由外部工具生成，字段可能缺失或非数字：一律归一为数字（缺失 -> 0），
// 避免把 undefined 渲染到侧栏卡片，也避免筛选（存在失败 / 全部通过）出现不确定判定。
const ITEM_SUMMARY_KEYS = ['total', 'passed', 'failed', 'rate', 'warnings', 'warningsIgnored', 'errors', 'uncompared', 'logs'];
export function normalizeItemSummary(raw) {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  ITEM_SUMMARY_KEYS.forEach(function (k) {
    const v = s[k];
    out[k] = (typeof v === 'number' && isFinite(v)) ? v : 0;
  });
  return out;
}

/* ---------- 渠道 / 来源渠道的稳定标识（id）与「启用渠道」口径 ----------
 * 契约见 docs/DATA_SCHEMA.md §3/§4：
 *   - 定义侧：渠道 / 来源渠道 / 字段 / ctxKey 的**定义只在顶层声明表里写一次**
 *     （`$root.reportChannelDefs[] = {id,name,desc,format,fieldDefs}`、
 *      `$root.sourceChannelDefs[] = {id,name,format}`、`$root.usedCtxKeyDefs{} = {id,type,rules,def}`），
 *     item 里只保留 `id` 引用；id 的取值由数据文件的声明表决定（样例生成器默认 HKTR=1 / JSFA=2 /
 *     CFTC=3、来源渠道 A=1 / 来源渠道 B=2；预设表只用于「老数据无 id」时的解析回退）；
 *   - 启用侧：是否参与本次比较由 `item.channels[].enabled` 决定（缺省视为 true）——**唯一口径**，
 *     flatFields / 计数 / 图表 / 对比 / 全局搜索 / 统计 全部走它（历史上的 item.enabledChannels 名单已彻底移除）；
 *   - 引用侧：logs 与 skippedItems 写 id（logs 只写 id；skippedItems 名称 + id 双写）；
 *     warnings / errors / uncompared **只写名称**（不带 id，保持原始可读性）。
 * 查看器在加载时用 `hydrateDataset()` 把声明表整套补回 item（只有名称的老形态数据原样通过），
 * 因此渲染 / 搜索 / 忽略配置 / 深链接仍全部按**名称**工作。
 * id 只用于**稳定标识**：日志锚点、内部 locator（data-* 属性）、跨 item 关联。
 * ------------------------------------------------------------------ */
export const CHANNEL_ID_PRESET = { HKTR: 1, JSFA: 2, CFTC: 3 };
export const SOURCE_ID_PRESET = { '来源渠道 A': 1, '来源渠道 B': 2 };

export function channelIdOf(ch, index) {
  if (ch && typeof ch.id === 'number' && Number.isInteger(ch.id) && ch.id > 0) return ch.id;
  const preset = ch && CHANNEL_ID_PRESET[ch.name];
  return preset || (Number(index) + 1);
}
export function sourceIdOf(src, index) {
  if (src && typeof src.id === 'number' && Number.isInteger(src.id) && src.id > 0) return src.id;
  const preset = src && SOURCE_ID_PRESET[src.name];
  return preset || (Number(index) + 1);
}
// 渠道是否启用（缺省启用）。兼容 `enabledChannels` 时代的数据：那时渠道上没有 enabled，一律视为启用。
export function isChannelEnabled(ch) { return !ch || ch.enabled !== false; }
// 参与比较的渠道（含 id 归一）：所有计数 / 统计 / 渲染必须经此得到渠道集合。
export function enabledChannelsOf(item) {
  const out = [];
  ((item && item.channels) || []).forEach(function (ch, i) {
    if (isChannelEnabled(ch)) out.push({ ch: ch, index: i, id: channelIdOf(ch, i) });
  });
  return out;
}
export function enabledChannelIds(item) {
  return enabledChannelsOf(item).map(function (e) { return e.id; });
}
// 「锁定过滤」的可应用性判定（锁定 = 切换 item 时保留当前过滤，逐 item 查看同一批字段）。
// 过滤条件里**只有渠道 / 来源渠道会随 item 变化**：其余（type / userTag / result / 搜索词 /
// 文本列过滤 / EO·AO 特殊值）是枚举或自由文本，在任何 item 上都能应用，最坏结果是 0 条。
// 因此这里只回答「哪些维度在这个 item 上无法应用」：返回 'channel' / 'source' 组成的数组
// （channel 在前；channel 被丢弃后，source 按「全部启用渠道」的范围再判一次 —— 它可能存在于别的渠道下）。
export function scopeFilterDrops(item, channel, source) {
  const enabled = enabledChannelsOf(item).map(function (e) { return e.ch; }).filter(Boolean);
  const drops = [];
  const wantCh = !!channel && channel !== 'ALL';
  const chOk = !wantCh || enabled.some(function (ch) { return ch.name === channel; });
  if (!chOk) drops.push('channel');
  const wantSrc = !!source && source !== 'ALL';
  if (wantSrc) {
    const scope = (!wantCh || !chOk) ? enabled : enabled.filter(function (ch) { return ch.name === channel; });
    const srcOk = scope.some(function (ch) {
      return (ch.sources || []).some(function (s) { return s && s.name === source; });
    });
    if (!srcOk) drops.push('source');
  }
  return drops;
}
// 名称 -> id / id -> 名称（边界转换用；未登记时回退预设表，再不行返回 null / ''）。
export function channelIdByName(item, name) {
  const chs = (item && item.channels) || [];
  for (let i = 0; i < chs.length; i++) if (chs[i].name === name) return channelIdOf(chs[i], i);
  return CHANNEL_ID_PRESET[name] || null;
}
export function channelNameById(item, id) {
  const chs = (item && item.channels) || [];
  for (let i = 0; i < chs.length; i++) if (channelIdOf(chs[i], i) === id) return chs[i].name;
  const keys = Object.keys(CHANNEL_ID_PRESET);
  for (let i = 0; i < keys.length; i++) if (CHANNEL_ID_PRESET[keys[i]] === id) return keys[i];
  return '';
}
// 数据集级 id -> 名称映射（健康总览等跨 item 聚合的展示用）。
export function channelNameMap(items) {
  const map = {};
  Object.keys(CHANNEL_ID_PRESET).forEach(function (n) { map[CHANNEL_ID_PRESET[n]] = n; });
  (items || []).forEach(function (it) {
    ((it && it.channels) || []).forEach(function (ch, i) { map[channelIdOf(ch, i)] = ch.name; });
  });
  return map;
}
// 引用解析（消息 / 日志行 / 跳过条目）：优先 id，缺失时按名称回退。
export function refChannelId(item, m) {
  if (!m) return null;
  if (typeof m.channelId === 'number') return m.channelId;
  return m.channel ? channelIdByName(item, m.channel) : null;
}
export function refSourceId(item, m) {
  if (!m) return null;
  if (typeof m.sourceId === 'number') return m.sourceId;
  const chId = refChannelId(item, m);
  if (chId == null || !m.source) return null;
  const chs = (item && item.channels) || [];
  for (let i = 0; i < chs.length; i++) {
    if (channelIdOf(chs[i], i) !== chId) continue;
    const srcs = chs[i].sources || [];
    for (let j = 0; j < srcs.length; j++) if (srcs[j].name === m.source) return sourceIdOf(srcs[j], j);
  }
  return null;
}

/* ---------- 顶层声明表（$root.reportChannelDefs / sourceChannelDefs / usedCtxKeyDefs）----------
 * 归一化形态：所有**定义**只在顶层写一次，item 里只留 id 引用。
 *
 *   $root.reportChannelDefs = [ { id, name, desc, format, fieldDefs: [ {id,name,userTag,type} ] } ]
 *   $root.sourceChannelDefs = [ { id, name, format } ]                       // format: csv / xml
 *   $root.usedCtxKeyDefs    = [ { name, id, type, rules, def } ]             // rules: fmd / cvt / vdt
 *   item.ctxDtls            = [ { id, hits } ]                              // 只留 id 引用 + 命中摘要
 *   rule.ctxRaw / metaCtxs  = "<ctxKey> and <ctxKey>" / [ id, … ]           // 规则命中的 ctxKey 表达式与 id 引用
 *   item.channels           = [ { id, enabled?, files, sources: [ { id, fields: [ …比较结果… ] } ] } ]
 *
 * ctxKey 声明表 / item.ctxDtls 是**数组**形态（v4 起，格式版本号不变）：
 * 同一个 dataset 内可能出现 **ctxKey 名相同、id 不同** 的情况（不同注册表 / 租户带来的同名 ctx），
 * 对象键（`<ctxKey>: …`）会把后一条整条覆盖掉，因此改用数组 + id 引用。
 * **旧的对象形态仍然可读**（不写版本号也能加载老数据），见 normalizeCtxKeyDefs / normalizeCtxDtls。
 *
 * 三个纯函数构成一组可逆变换（都返回新对象，不改动入参）：
 *   - `registriesOf()`：读出 id -> 定义 的映射（没声明表时返回空表）；
 *   - `hydrateDataset()` / `hydrateItem()`：把定义**整套**补回 item，使查看器其余代码继续按
 *     「item 里什么都有」的旧口径工作：渠道 name/desc/format、渠道 fieldDefs -> ch.fields、
 *     usedCtxKeyDefs 的 name/type/rules/def -> item.ctxDtls（内存里统一为**数组**）、
 *     消息与日志行缺失的名称按 id 补回。
 *     **绝不解析日志文本**（text 只是展示内容）；只有名称的老形态数据原样通过。
 *   - `hoistRegistries()`：反向，把定义提到顶层、item 只留 `{ id, hits }`（生成器 / 迁移工具用）。
 * 定义冲突（同一 id 指向不同名称、同一字段 id 定义不一致、同一 ctxKey id 定义不一致）
 * 在 `hoistRegistries()` 里直接抛错：静默取第一个会把「数据自相矛盾」变成看不见的数据丢失。
 * ------------------------------------------------------------------ */

/** 顶层报告渠道声明表：id -> { id, name, desc, format, fieldDefs, fieldById }。无声明表时返回空对象。 */
export function channelRegistryMap(root) {
  const map = {};
  const list = root && Array.isArray(root.reportChannelDefs) ? root.reportChannelDefs : [];
  list.forEach(function (c) {
    if (!c || typeof c.id !== 'number') return;
    const fieldDefs = Array.isArray(c.fieldDefs) ? c.fieldDefs : [];
    const fieldById = {};
    fieldDefs.forEach(function (d) {
      if (d && d.id != null) fieldById[String(d.id)] = d;
    });
    map[c.id] = {
      id: c.id,
      name: c.name || '',
      desc: c.desc == null ? '' : c.desc,
      format: c.format || '',
      fieldDefs: fieldDefs,
      fieldById: fieldById,
    };
  });
  return map;
}

/** 顶层来源渠道声明表：id -> { id, name, format }。无声明表时返回空对象。 */
export function sourceRegistryMap(root) {
  const map = {};
  const list = root && Array.isArray(root.sourceChannelDefs) ? root.sourceChannelDefs : [];
  list.forEach(function (s) {
    if (s && typeof s.id === 'number') map[s.id] = { id: s.id, name: s.name || '', format: s.format || '' };
  });
  return map;
}

/**
 * 顶层 ctxKey 声明表（两种形态统一归一见 normalizeCtxKeyDefs 的说明）：
 *   `{ form, list, byId, byKey, byName, duplicateNames, errors }`
 *   - `byId[id]`：条目（**id 是唯一标识**，`rule.metaCtxs` 与 `item.ctxDtls[].id` 都引用它）；
 *   - `byName[name]`：该名称的条目**数组**（同一个 ctxKey 名允许不同 id，因此不是 1:1）；
 *   - `byKey[name]`：仅为兼容老调用方保留的「取第一条」视图（重名时请用 byId / byName）。
 * 无声明表时返回空表。
 */
export function ctxKeyRegistry(root) {
  const norm = normalizeCtxKeyDefs(root && root.usedCtxKeyDefs);
  const byKey = {};
  norm.list.forEach(function (e) { if (byKey[e.name] === undefined) byKey[e.name] = e; });
  return {
    form: norm.form, list: norm.list, byId: norm.byId, byKey: byKey,
    byName: norm.byName, duplicateNames: norm.duplicateNames, errors: norm.errors,
  };
}

/** 三张声明表一起读（hydrate 用）。 */
export function registriesOf(root) {
  return {
    channels: channelRegistryMap(root),
    sources: sourceRegistryMap(root),
    ctxKeys: ctxKeyRegistry(root),
  };
}

// 带渠道 / 来源渠道引用的消息段：item 级的 warnings / errors / uncompared / logs，
// 以及数据集级的 skippedItems（同构）。
// 这些段里的 `channel` / `source` 是**展示用名称**，`channelId` / `sourceId` 是稳定标识：
// 新生成的数据里 logs / skippedItems 只写 id，名称由查看器加载时按 id 解析回来；
// warnings / errors / uncompared 反过来只写名称（不带 id，保持原始可读性）。
const REF_SECTIONS = ['warnings', 'errors', 'uncompared', 'logs'];

// 按 id 把名称补回消息 / 日志行：**只补缺失的名称**，不覆盖已有的，也**绝不解析 text**
// （日志文本是给人看的展示内容，真实数据里可能完全不含渠道相关信息）。
// 名称 -> id 的反向解析是 hoistRegistries / refChannelId 的职责，不在这里做。
function fillRefNames(entry, chReg, srcReg) {
  if (!entry || typeof entry !== 'object') return entry;
  const chDef = entry.channelId != null ? chReg[entry.channelId] : null;
  const srcDef = entry.sourceId != null ? srcReg[entry.sourceId] : null;
  const needCh = !!chDef && (entry.channel == null || entry.channel === '');
  const needSrc = !!srcDef && (entry.source == null || entry.source === '');
  if (!needCh && !needSrc) return entry;
  const out = Object.assign({}, entry);
  if (needCh) out.channel = chDef.name;
  if (needSrc) out.source = srcDef.name;
  return out;
}

/** 把顶层声明表的定义补回单个 item（缺定义时保持原样；老形态数据不受影响）。 */
export function hydrateItem(item, registries) {
  const chReg = (registries && registries.channels) || {};
  const srcReg = (registries && registries.sources) || {};
  const ctxReg = (registries && registries.ctxKeys) || { byId: {}, byName: {} };
  const out = Object.assign({}, item);
  out.channels = ((item && item.channels) || []).map(function (ch) {
    const def = chReg[ch.id] || {};
    const merged = Object.assign({}, ch, {
      name: ch.name != null && ch.name !== '' ? ch.name : (def.name || ''),
    });
    if (merged.desc == null) merged.desc = def.desc || '';
    if (merged.format == null) merged.format = def.format || '';
    // 字段定义注册表在顶层（reportChannelDefs[].fieldDefs）：补回 item，后续所有字段查找照旧。
    if (!Array.isArray(merged.fields)) merged.fields = def.fieldDefs || [];
    merged.sources = ((ch.sources) || []).map(function (s) {
      const sdef = srcReg[s.id] || {};
      const smerged = Object.assign({}, s, {
        name: s.name != null && s.name !== '' ? s.name : (sdef.name || ''),
      });
      if (smerged.format == null || smerged.format === '') smerged.format = sdef.format || '';
      return smerged;
    });
    return merged;
  });
  // item.ctxDtls：文件里只有 id + hits（新形态 `[{ id, hits }]`）或 ctxKey 名 + hits（旧形态
  // `{ <ctxKey>: { hits } }`），名称 / type / rules / def 从顶层 usedCtxKeyDefs 按 **id** 补回。
  // 内存里统一成**数组**（`[{ id, name, display, hits, type, rules, def }]`）：
  // 同名不同 id 的 ctxKey 只有这样才不会被对象键覆盖。
  // 注意：Worker 只拿到 `DATA.items`（拿不到根声明表），所以名称必须在这里补进 item。
  const ctxNorm = normalizeCtxDtls(item.ctxDtls, ctxReg);
  if (ctxNorm.form !== 'none') {
    out.ctxDtls = ctxNorm.list.map(function (e) {
      return {
        id: e.id, name: e.name, display: e.display, hits: e.hits,
        type: e.type, rules: e.rules.slice(), def: e.def,
      };
    });
  }
  // 消息 / 日志行的渠道与来源渠道名称：同样按 id 从声明表解析（只在名称缺失时补）。
  REF_SECTIONS.forEach(function (k) {
    if (!Array.isArray(item[k])) return;
    out[k] = item[k].map(function (e) { return fillRefNames(e, chReg, srcReg); });
  });
  return out;
}

/** 把顶层声明表的定义补回整个数据集（查看器加载时的唯一入口；幂等）。 */
export function hydrateDataset(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.items)) return json;
  const reg = registriesOf(json);
  if (!Object.keys(reg.channels).length && !Object.keys(reg.sources).length && !Object.keys(reg.ctxKeys.byId).length) {
    return json; // 只有名称、无 id / 声明的老形态
  }
  const out = Object.assign({}, json, { items: json.items.map(function (it) { return hydrateItem(it, reg); }) });
  // skippedItems 是数据集级条目（引用别的 item 的渠道 / 来源渠道）：名称同样按 id 补回。
  if (Array.isArray(json.skippedItems)) {
    out.skippedItems = json.skippedItems.map(function (s) { return fillRefNames(s, reg.channels, reg.sources); });
  }
  return out;
}

/** 收集 item 里的报告渠道 / 来源渠道 / 字段定义（hoist 的第一步；同时报出冲突）。 */
export function collectDefinitions(items) {
  const channels = [];
  const sources = [];
  const chById = {};
  const chByName = {};
  const srcById = {};
  const conflicts = [];
  (items || []).forEach(function (it, ii) {
    const label = (it && it.tradeId) || ('items[' + ii + ']');
    ((it && it.channels) || []).forEach(function (ch) {
      if (!ch || typeof ch.id !== 'number') return;
      const name = ch.name || '';
      let chDef = chById[ch.id];
      if (chDef != null && chDef.name !== name) {
        conflicts.push(label + ' 报告渠道 id=' + ch.id + ' 在不同 item 里指向不同名称：「' + chDef.name + '」/「' + name + '」');
      } else if (chByName[name] != null && chByName[name].id !== ch.id) {
        conflicts.push(label + ' 报告渠道「' + name + '」在不同 item 里使用不同 id：' + chByName[name].id + ' / ' + ch.id);
      } else if (chDef == null) {
        chDef = { id: ch.id, name: name, fieldDefs: [], __fieldById: {} };
        if (ch.desc != null && ch.desc !== '') chDef.desc = ch.desc;
        if (ch.format != null && ch.format !== '') chDef.format = ch.format;
        chById[ch.id] = chDef;
        chByName[name] = chDef;
        channels.push(chDef);
      }
      // 报告渠道的字段定义注册表（item.channels[].fields）：
      // 定义是数据集级的，因此取所有 item 的并集（同一字段 id 的定义必须一致）。
      const fieldDefs = Array.isArray(ch.fields) ? ch.fields : [];
      fieldDefs.forEach(function (d) {
        if (!d || d.id == null) return;
        const key = String(d.id);
        const prev = chDef.__fieldById[key];
        if (prev == null) {
          const copy = Object.assign({}, d, { id: key });
          chDef.__fieldById[key] = copy;
          chDef.fieldDefs.push(copy);
        } else if (prev.name !== d.name || prev.userTag !== d.userTag || prev.type !== d.type) {
          conflicts.push(label + ' 报告渠道「' + name + '」的字段 id=' + key + ' 定义在不同 item 里不一致');
        }
      });
      ((ch.sources) || []).forEach(function (s) {
        if (!s || typeof s.id !== 'number') return;
        const sname = s.name || '';
        if (srcById[s.id] != null && srcById[s.id].name !== sname) {
          conflicts.push(label + ' 来源渠道 id=' + s.id + ' 指向不同名称：「' + srcById[s.id].name + '」/「' + sname + '」');
        } else if (srcById[s.id] == null) {
          // 来源渠道的数据格式 = 该来源比对值侧的格式（cmpLeft.valueSrcFmt；缺省 csv）。
          let fmt = '';
          (s.fields || []).forEach(function (f) {
            const side = (f && f.cmpLeft) || {};
            const v = side.valueSrcFmt;
            if (!fmt && v) fmt = v;
          });
          srcById[s.id] = { id: s.id, name: sname, format: fmt || 'csv' };
          sources.push(srcById[s.id]);
        }
      });
    });
  });
  const byId = function (a, b) { return a.id - b.id; };
  channels.forEach(function (c) {
    c.fieldDefs.sort(function (a, b) { return Number(a.id) - Number(b.id); });
    delete c.__fieldById;
  });
  return { channels: channels.sort(byId), sources: sources.sort(byId), conflicts: conflicts };
}

// ctxKey 规则的规范顺序（展示 / 输出都用它，保证数据稳定可控）。
export const CTX_RULES = ['fmd', 'cvt', 'vdt'];

// 规则只认名称（fmd / cvt / vdt）；未声明 / 非法值一律丢弃。
function normalizeCtxRules(def) {
  const raw = Array.isArray(def.rules) ? def.rules : (def.rules == null ? [] : [def.rules]);
  const out = [];
  raw.forEach(function (r) {
    if (CTX_RULES.indexOf(r) >= 0 && out.indexOf(r) === -1) out.push(r);
  });
  return CTX_RULES.filter(function (n) { return out.indexOf(n) !== -1; });
}

function ctxEntryOf(d) {
  const src = d || {};
  return {
    id: typeof src.id === 'number' ? src.id : null,
    type: src.type === 'user' ? 'user' : 'builtin',
    rules: normalizeCtxRules(src),
    def: src.def == null ? '' : src.def,
  };
}

/* ---------- ctxKey 声明表 / 命中摘要的形状归一化 ----------
 * 背景：`usedCtxKeyDefs` 与 `item.ctxDtls` 正从「对象键 = ctxKey 名」改为数组形态 ——
 * 同一 dataset 内可能出现 **ctxKey 名相同、id 不同** 的情况，而对象键会把后者整条覆盖掉。
 *
 *   旧（对象）：usedCtxKeyDefs = { <ctxKey>: { id, type, rules, def } }
 *              item.ctxDtls    = { <ctxKey>: { hits } }
 *   新（数组）：usedCtxKeyDefs = [ { name, id, type, rules, def } ]
 *              item.ctxDtls    = [ { id, hits } ]          // 名称只存在于声明表，item 只留 id 引用
 *
 * 约定：
 *   - `id` 一律是 **number**；读端容忍 `"1"` 这类数字字符串（手工编辑的 JSON 常见），写端只写 number。
 *   - `name` 允许重复（id 必须唯一）；`byName` 因此是 `name -> [entry, ...]`，不要假设 1:1。
 *   - 下面两个函数只做**结构归一化**（不抛异常）：结构问题进 `errors`；
 *     业务策略（`rules` / `type` 取值、声明表是否带 `hits` 等）仍由 lib/validate.js 判断。
 *   - 解析 ctxKey **只按 name / id 查表**，绝不解析 `ctxRaw`（那是展示用的原始表达式）。
 */

// id 归一化：正整数直接用；纯数字字符串容忍；其余视为非法（返回 null）。
function ctxIdOf(v) {
  if (typeof v === 'number' && Number.isInteger(v) && v > 0) return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return null;
}

/**
 * 归一化顶层 ctxKey 声明表（兼容对象形态）。
 * @param {object|Array|undefined|null} raw `$root.usedCtxKeyDefs`
 * @returns {{form:'none'|'object'|'array'|'invalid', list:Array, byId:object,
 *            byName:object, duplicateNames:string[], errors:string[]}}
 *   list 条目：`{ name, id, type, rules, def, label, raw }`
 *   - `label` 用于校验文案：对象形态 `usedCtxKeyDefs.<name>`、数组形态 `usedCtxKeyDefs[<i>]`
 *   - `raw` 为原始条目（供 validator 检查 `hits` 等策略项）
 */
export function normalizeCtxKeyDefs(raw) {
  const out = { form: 'none', list: [], byId: {}, byName: {}, duplicateNames: [], errors: [] };
  if (raw === undefined || raw === null) return out;
  const isArray = Array.isArray(raw);
  if (!isArray && typeof raw !== 'object') {
    out.form = 'invalid';
    out.errors.push('usedCtxKeyDefs 必须是对象（旧版：<ctxKey> -> 定义）或数组（新版：[{ name, id, type, rules, def }]）');
    return out;
  }
  out.form = isArray ? 'array' : 'object';
  const idLabel = {};   // id -> 首次出现的 label（重复 id 检测）
  const pairLabel = {}; // name\u0001id -> 首次出现的 label（重复 (name,id) 检测）

  const push = function (name, src, label) {
    const entry = ctxEntryOf(src);
    entry.id = ctxIdOf(src && src.id);
    entry.name = name;
    entry.label = label;
    entry.raw = src;
    if (entry.id == null) {
      out.errors.push(label + ' 缺少正整数 id');
    } else if (idLabel[entry.id] != null) {
      out.errors.push(label + ' 的 id 与 ' + idLabel[entry.id] + ' 重复：' + entry.id);
    } else {
      idLabel[entry.id] = label;
      out.byId[entry.id] = entry;
    }
    const pairKey = name + '\u0001' + entry.id;
    if (pairLabel[pairKey] != null) {
      out.errors.push(label + ' 与 ' + pairLabel[pairKey] + ' 的 (name, id) 重复：' + name + '/' + entry.id);
    } else {
      pairLabel[pairKey] = label;
    }
    if (!out.byName[name]) out.byName[name] = [];
    out.byName[name].push(entry);
    out.list.push(entry);
  };

  if (isArray) {
    raw.forEach(function (e, i) {
      const label = 'usedCtxKeyDefs[' + i + ']';
      if (!e || typeof e !== 'object' || Array.isArray(e)) { out.errors.push(label + ' 必须是对象'); return; }
      const name = typeof e.name === 'string' ? e.name : '';
      if (!name) { out.errors.push(label + ' 缺少 name'); }
      push(name, e, label);
    });
  } else {
    Object.keys(raw).forEach(function (k) {
      const e = raw[k];
      const label = 'usedCtxKeyDefs.' + k;
      if (!e || typeof e !== 'object' || Array.isArray(e)) { out.errors.push(label + ' 必须是对象'); return; }
      push(k, e, label);
    });
  }
  // 重名（id 不同）在新形态里是**合法**的；这里只把它标出来，供调用方决定策略
  // （例如：存在重名时，item.ctxDtls 必须用数组形态，否则无法按名字解析）。
  Object.keys(out.byName).forEach(function (k) {
    if (out.byName[k].length > 1) out.duplicateNames.push(k);
  });
  // 展示名：重名时补 `#id` 以便区分（否则界面上两个标签长得一模一样）。
  out.list.forEach(function (e) {
    e.display = out.duplicateNames.indexOf(e.name) >= 0 && e.id != null ? e.name + '#' + e.id : e.name;
  });
  return out;
}

/**
 * 归一化 item 的 ctxKey 命中摘要（兼容对象形态）。
 * @param {object|Array|undefined|null} raw `item.ctxDtls`
 * @param {{byId:object, byName:object}|null} registry `normalizeCtxKeyDefs()` 的结果（可省 → 不校验声明）
 * @returns {{form:'none'|'object'|'array'|'invalid', list:Array, errors:string[]}}
 *   list 条目：`{ id, name, hits, type, rules, def, label, raw }`
 *   - 数组形态（`[{ id, hits }]`）按 **id** 从声明表补 name/type/rules/def；
 *   - 对象形态（`{ <ctxKey>: { hits } }`）按 **name** 解析（同名多条时取第一条并报错提示改用数组）；
 *   - 条目自带的 `id` / `type` / `rules` / `def` 优先（hoist 之前的旧形态），缺失才从声明表补。
 */
export function normalizeCtxDtls(raw, registry) {
  const out = { form: 'none', list: [], errors: [] };
  if (raw === undefined || raw === null) return out;
  const reg = registry || null;
  const byId = (reg && reg.byId) || null;
  const byName = (reg && reg.byName) || null;
  const isArray = Array.isArray(raw);
  if (!isArray && typeof raw !== 'object') {
    out.form = 'invalid';
    out.errors.push('ctxDtls 必须是对象（旧版：<ctxKey> -> { hits }）或数组（新版：[{ id, hits }]）');
    return out;
  }
  out.form = isArray ? 'array' : 'object';

  const merge = function (name, id, local, decl) {
    const entry = ctxEntryOf(Object.assign({}, decl || {}, local || {}));
    entry.id = id;
    entry.name = name;
    entry.hits = local && local.hits !== undefined ? local.hits : undefined;
    // 展示名沿用声明表的（重名时带 #id）；声明缺失时退回名称 / id。
    entry.display = (decl && decl.display) || name || (id != null ? '#' + id : '');
    return entry;
  };

  if (isArray) {
    raw.forEach(function (e, i) {
      const label = 'ctxDtls[' + i + ']';
      if (!e || typeof e !== 'object' || Array.isArray(e)) { out.errors.push(label + ' 必须是对象'); return; }
      const id = ctxIdOf(e.id);
      if (id == null) { out.errors.push(label + ' 缺少正整数 id'); return; }
      const decl = byId ? byId[id] : null;
      if (byId && !decl) { out.errors.push(label + ' 的 id 未在 usedCtxKeyDefs 声明表里声明：' + id); }
      // 声明表里查得到就用声明表的名称；查不到时用条目自带的 name
      //（生成器 / hoist 之前的内部形态：`[{ name, id, type, rules, def, hits }]`）。
      const ownName = typeof e.name === 'string' ? e.name : '';
      const entry = merge(decl ? decl.name : ownName, id, e, decl);
      entry.label = label;
      entry.raw = e;
      out.list.push(entry);
    });
    return out;
  }

  Object.keys(raw).forEach(function (name) {
    const local = raw[name];
    const label = 'ctxDtls.' + name;
    if (!local || typeof local !== 'object' || Array.isArray(local)) { out.errors.push(label + ' 必须是对象'); return; }
    let decl = null;
    if (byName) {
      const hits = byName[name] || [];
      if (!hits.length) out.errors.push(label + ' 的 ctxKey 未在顶层 usedCtxKeyDefs 声明表里声明');
      else {
        decl = hits[0];
        // 对象形态用名字做键 → 同名不同 id 根本无法表达：必须改用数组形态。
        if (hits.length > 1) {
          out.errors.push(label + ' 无法确定 ctxKey：声明表里存在同名（' + name + '）但 id 不同的多条，item.ctxDtls 必须改用数组形态');
        }
      }
    }
    const localId = ctxIdOf(local.id);
    const id = localId != null ? localId : (decl ? decl.id : null);
    const entry = merge(name, id, local, decl);
    entry.label = label;
    entry.raw = local;
    out.list.push(entry);
  });
  return out;
}

/**
 * 把 `item.ctxDtls` 读成**数组**（不校验声明，纯形状读取）：界面上「这个 item 命中了哪些 ctx」一律走它。
 *
 *   - 数组（新形态 / hydrate 后的内存形态）：`[{ id, name, display, hits, type, rules, def }]`
 *   - 对象（旧形态 `{ <ctxKey>: { hits } }`，没有声明表可 hydrate 时原样保留）：按名称补成同形条目
 *
 * 条目字段：`{ id, name, display, hits, type, rules, def }`（缺失项为 null / '' / []）。
 * 显示用 `display`（重名时带 `#id`），搜索 / 显示回退用 `name`。
 */
export function ctxEntriesOf(item) {
  const raw = item && item.ctxDtls;
  if (!raw || typeof raw !== 'object') return [];
  const out = [];
  if (Array.isArray(raw)) {
    raw.forEach(function (e) {
      if (!e || typeof e !== 'object' || Array.isArray(e)) return;
      const id = ctxIdOf(e.id);
      const name = typeof e.name === 'string' ? e.name : '';
      out.push({
        id: id, name: name,
        display: e.display || name || (id != null ? '#' + id : ''),
        hits: e.hits, type: e.type, rules: e.rules, def: e.def, raw: e,
      });
    });
    return out;
  }
  Object.keys(raw).forEach(function (k) {
    const e = raw[k];
    if (!e || typeof e !== 'object' || Array.isArray(e)) return;
    out.push({
      id: ctxIdOf(e.id), name: k, display: k,
      hits: e.hits, type: e.type, rules: e.rules, def: e.def, raw: e,
    });
  });
  return out;
}

/**
 * 收集 ctxKey 定义（hoist 用）：**按 id 归并**，返回规范化条目列表（按 id 升序）。
 * 定义冲突时报错。item 内已去掉定义（只剩 `{ id, hits }`）时，`declared`（顶层 usedCtxKeyDefs）
 * 是 name / type / rules / def 的基线与唯一来源。
 *
 * 归并键是 **id**（不是名称）：同一个 ctxKey 名允许不同 id（新旧注册表 / 租户差异），
 * 用名称归并会把后者整条丢掉。
 *
 * 旧形态的 item.ctxDtls（只有 ctxKey 名、没有 id，且顶层没有声明表）会补一个**确定的**自增 id：
 * 同一名称永远得到同一个 id（按首次出现顺序，从已有最大 id + 1 开始），
 * 因此老数据仍可 hoist 成新形态，且输出稳定可复现。
 *
 * @returns {{form:string, list:Array, byId:object, byName:object, conflicts:string[]}}
 */
export function collectCtxDefs(items, declared) {
  const norm = normalizeCtxKeyDefs(declared);
  const byId = {};
  const list = [];
  const conflicts = norm.errors.slice();
  const take = function (e) {
    const copy = { name: e.name, id: e.id, type: e.type, rules: (e.rules || []).slice(), def: e.def };
    byId[copy.id] = copy;
    list.push(copy);
    return copy;
  };
  norm.list.forEach(function (e) {
    // 缺 id / id 重复已在 norm.errors 里报过（作为 conflicts 抛出）；这里只收合法条目。
    if (e.id == null || byId[e.id]) return;
    take(e);
  });
  // 合成 id 的起点：已有最大 id + 1（保证不与已声明的 id 撞车）。
  let nextSynthetic = 1;
  list.forEach(function (e) { if (e.id >= nextSynthetic) nextSynthetic = e.id + 1; });
  const syntheticByName = {};
  (items || []).forEach(function (it, ii) {
    const label = (it && it.tradeId) || ('items[' + ii + ']');
    normalizeCtxDtls(it && it.ctxDtls, norm).list.forEach(function (e) {
      let id = e.id;
      if (id == null) {
        if (!e.name) {
          conflicts.push(label + ' ctxKey 缺少 id，且没有名称可用，无法提到顶层声明表');
          return;
        }
        if (syntheticByName[e.name] == null) syntheticByName[e.name] = nextSynthetic++;
        id = syntheticByName[e.name];
      }
      const prev = byId[id];
      if (!prev) {
        take({ name: e.name, id: id, type: e.type, rules: e.rules, def: e.def });
        return;
      }
      if (e.name && prev.name && e.name !== prev.name) {
        conflicts.push(label + ' ctxKey id=' + id + ' 在不同 item 里指向不同名称：「' + prev.name + '」/「' + e.name + '」');
      } else if (!prev.name && e.name) {
        prev.name = e.name;
      }
      // 只有 item 里仍带定义（hoist 之前）时才做定义一致性校验。
      const prevUnset = prev.def === '' && prev.type === 'builtin';
      const localUnset = e.def === '' && e.type === 'builtin';
      if (prevUnset && !localUnset) {
        prev.type = e.type;
        prev.def = e.def;
      } else if (!prevUnset && !localUnset && (prev.def !== e.def || prev.type !== e.type)) {
        conflicts.push(label + ' ctxKey「' + (e.name || prev.name) + '」的定义在不同 item 里不一致');
      }
      (e.rules || []).forEach(function (r) { if (prev.rules.indexOf(r) === -1) prev.rules.push(r); });
    });
  });
  list.forEach(function (e) {
    e.rules = CTX_RULES.filter(function (r) { return e.rules.indexOf(r) >= 0; });
  });
  list.sort(function (a, b) { return a.id - b.id; });
  const byName = {};
  list.forEach(function (e) {
    if (!byName[e.name]) byName[e.name] = [];
    byName[e.name].push(e);
  });
  return { form: norm.form, list: list, byId: byId, byName: byName, conflicts: conflicts };
}

/**
 * 把定义提到顶层、item 只留 id 引用（生成器 / 迁移工具的最后一步）。
 *
 *   - 渠道 / 来源渠道 / 字段定义 -> `$root.reportChannelDefs`（含 `fieldDefs`）；
 *   - ctxKey 定义（除 `hits`）-> `$root.usedCtxKeyDefs`，item 内只留 `{ id, hits }`；
 *   - `warnings` / `errors` / `uncompared` 去掉 `channelId` / `sourceId`（只保留名称，原始可读）；
 *   - `logs` / `skippedItems` 保持 id（logs 只写 id，skippedItems 名称 + id 双写）。
 *
 * 定义冲突时直接抛错 —— 生成器数据不可能冲突，只有手写 / 迁移数据才会。
 * `skippedItems` 引用的渠道 / 来源渠道也会被补进声明表（被跳过的 item 不在 items 里，
 * 而契约要求「引用 ⊆ 声明」）。
 */
export function hoistRegistries(dataset) {
  if (!dataset || typeof dataset !== 'object' || !Array.isArray(dataset.items)) return dataset;
  const defs = collectDefinitions(dataset.items);
  const ctxDefs = collectCtxDefs(dataset.items, dataset.usedCtxKeyDefs);
  const defineById = function (list, id, def) {
    if (id == null) return;
    if (list.some(function (x) { return x.id === id; })) return;
    list.push(def);
  };
  const byId = function (a, b) { return a.id - b.id; };
  (dataset.skippedItems || []).forEach(function (s) {
    if (!s) return;
    if (s.channelId != null && s.channel != null && s.channel !== '') {
      defineById(defs.channels, s.channelId, { id: s.channelId, name: s.channel, fieldDefs: [] });
    }
    if (s.sourceId != null && s.source != null && s.source !== '') {
      defineById(defs.sources, s.sourceId, { id: s.sourceId, name: s.source, format: 'csv' });
    }
  });
  defs.channels.forEach(function (c) { if (!Array.isArray(c.fieldDefs)) c.fieldDefs = []; });
  defs.channels.sort(byId);
  defs.sources.sort(byId);
  const conflicts = defs.conflicts.concat(ctxDefs.conflicts);
  if (conflicts.length) {
    throw new Error('渠道 / 来源渠道 / ctxKey 定义不一致，无法集中到顶层声明表：\n  - ' + conflicts.join('\n  - '));
  }
  const items = dataset.items.map(function (it) {
    const out = Object.assign({}, it);
    // 消息只保留名称（channelId / sourceId 属于冗余：日志行才需要 id 定位）。
    ['warnings', 'errors', 'uncompared'].forEach(function (k) {
      if (!Array.isArray(it[k])) return;
      out[k] = it[k].map(function (m) {
        if (!m || typeof m !== 'object' || Array.isArray(m)) return m;
        const copy = Object.assign({}, m);
        delete copy.channelId;
        delete copy.sourceId;
        return copy;
      });
    });
    // ctxDtls：定义提到顶层，item 只留 `{ id, hits }`（新形态）。
    // 名称只在声明表里写一次（存储节省）；引用靠 id，因此同名不同 id 也不会混淆。
    const ctxNorm = normalizeCtxDtls(it.ctxDtls, { byId: ctxDefs.byId, byName: ctxDefs.byName });
    if (ctxNorm.form !== 'none') {
      out.ctxDtls = ctxNorm.list.map(function (e) {
        const entry = { id: e.id };
        if (e.hits !== undefined) entry.hits = e.hits;
        return entry;
      }).sort(function (a, b) { return a.id - b.id; });
    }
    delete out.ctxDefs; // 旧键名：已改名（-> ctxDtls），不做兼容
    delete out.fields; // 老形态的 item 级字段注册表：已提到顶层 fieldDefs
    out.channels = ((it && it.channels) || []).map(function (ch) {
      const c = { id: ch.id };
      if (ch.enabled === false) c.enabled = false;
      if (ch.files !== undefined) c.files = ch.files;
      c.sources = ((ch.sources) || []).map(function (s) {
        const o = { id: s.id };
        if (s.fields !== undefined) o.fields = s.fields;
        return o;
      });
      return c;
    });
    return out;
  });
  const out = {};
  Object.keys(dataset).forEach(function (k) {
    // 已经重新写出的顶层成员（含被移动了位置的 skippedItems）与旧形态顶层键都不再复制。
    if (k === 'reportChannelDefs' || k === 'sourceChannelDefs' || k === 'usedCtxKeyDefs'
      || k === 'skippedItems' || k === 'items') return;
    out[k] = dataset[k];
  });
  // 键顺序固定为「其余顶层字段 -> 三张声明表 -> skippedItems -> items」
  // （声明表读在数据前、skippedItems 紧跟声明表之后，便于人读；JSON 键顺序不影响解析）。
  out.reportChannelDefs = defs.channels;
  out.sourceChannelDefs = defs.sources;
  // 声明表写**数组**形态（按 id 升序）：同名不同 id 的 ctxKey 只有数组才表达得了，
  // 且排序固定 → 输出稳定可 diff。
  out.usedCtxKeyDefs = ctxDefs.list.map(function (e) {
    return { name: e.name, id: e.id, type: e.type, rules: e.rules, def: e.def };
  });
  if (dataset.skippedItems !== undefined) out.skippedItems = dataset.skippedItems;
  out.items = items;
  return out;
}

/* ---------- 「完整日志」字段定位（日志锚点） ----------
 * 数据契约见 docs/DATA_SCHEMA.md §3：scope="field" 的日志行带 field（字段 id）且 channelId / sourceId 非空。
 *   - 合成键 = **channelId | sourceId | fieldId**（数字，天然无歧义；不再需要名称 slug / 哈希与碰撞兜底）；
 *   - DOM id = log-<channelId>-<sourceId>-f<字段id>.<同键序号>，例 log-1-1-f2.1；
 *     同键序号 = 该行在同键行中的次序（按 item.logs 顺序编号，与搜索 / 作用域筛选无关 -> id 稳定）。
 * 名称（channel / source）只用于展示，由 hydrateItem() 按 id 从声明表解析回来。
 * ------------------------------------------------------------------ */
export function logFieldKey(channelId, sourceId, fieldId) {
  return String(channelId == null ? '' : channelId) + '|' + String(sourceId == null ? '' : sourceId) + '|' + String(fieldId || '');
}
export function logAnchorId(channelId, sourceId, fieldId, seq) {
  return 'log-' + String(channelId == null ? 'x' : channelId) + '-' + String(sourceId == null ? 'x' : sourceId) +
    '-f' + String(fieldId || '') + '.' + (seq || 1);
}
// 带锚点的日志行：scope="field" 且渠道 / 来源渠道 / field 三值齐备。
// 判定只认 id 或名称两个**结构化字段**（id 优先），**绝不解析 text**：日志文本是展示内容，
// 真实数据可能完全不含渠道信息，前缀格式也不保证。
export function isFieldLogLine(l) {
  if (!l || l.scope !== 'field' || !l.field) return false;
  const hasChannel = l.channelId != null || (typeof l.channel === 'string' && l.channel !== '');
  const hasSource = l.sourceId != null || (typeof l.source === 'string' && l.source !== '');
  return hasChannel && hasSource;
}

export function parseSearchQuery(q) {
  let s = (q || '').trim();
  let key = null, regex = false, fmt = null, unknownKey = null, consumed = false;
  for (;;) {
    // `(?!\/\/)`：`http://…` 这类地址不当作限定名（否则会变成「未知限定名」误报）。
    const m = /^\s*([A-Za-z]+):(?!\/\/)/.exec(s);
    if (!m) break;
    const k = m[1].toLowerCase();
    if (k === 'regex') { regex = true; s = s.slice(m[0].length); consumed = true; }
    else if (SEARCH_KEYS[k]) {
      const def = SEARCH_KEYS[k];
      key = def.key;
      if (def.fmt) fmt = def.fmt;
      s = s.slice(m[0].length);
      consumed = true;
    } else {
      // 未知限定名：不报错，按字面文本搜；只在**首个** token 未知时回传名字（
      // 否则搜索文本自带的冒号，如 `field:a:b`，会被误报成未知限定名）。
      if (!consumed) unknownKey = m[1];
      break;
    }
  }
  return { key: key, regex: regex, fmt: fmt, unknownKey: unknownKey, text: s.trim() };
}

function searchValue(obj, key) {
  const v = obj[key];
  if (key === 'ctxs') return ((obj.ctxKeys || obj.ctxs) || []).join(' ');
  return String(v == null ? '' : v);
}

function fieldHay(r) {
  // 用户标签：优先用「原始值 + 显示标签」合并字段（userTagHay），使界面显示的标签也可直接搜到。
  const tag = r.userTagHay != null ? r.userTagHay : r.userTag;
  return r.field + ' ' + tag + ' ' + r.aoEl + ' ' + r.eoEl + ' ' + r.eoCvtEl + ' ' + r.aoCvtEl + ' ' + r.vdtEl + ' ' + r.eoUnconverted + ' ' + r.aoUnconverted + ' ' + r.eo + ' ' + r.ao + ' ' + (r.remarks || '') + ' ' + ((r.ctxKeys || r.ctxs) || []).join(' ');
}

export function makeMatcher(pq) {
  const text = pq.text;
  if (!text) return null;
  if (pq.regex) {
    try { const re = new RegExp(text, 'i'); return function (hay) { return re.test(hay); }; } catch (e) {}
  }
  const lower = text.toLowerCase();
  return function (hay) { return hay.toLowerCase().includes(lower); };
}

export function matchRow(r, pq, matcher) {
  // `csv:` / `xpath:`：先按**行级格式**过滤，再匹配 aoEl 列（否则两个前缀结果完全一致）。
  if (pq && pq.fmt) {
    const wantCsv = pq.fmt === 'csv';
    if (isCsvValueRow(r) !== wantCsv) return false;
  }
  return matcher(pq.key ? searchValue(r, pq.key) : fieldHay(r));
}

export function specialValueMatch(v, kind) {
  const s = String(v);
  if (kind === 'empty') return s === '';
  if (kind === 'blank') return /^\s+$/.test(s);
  if (kind === 'special') return /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B\u200C\u200D\uFEFF]/.test(s);
  return true;
}

export function sortValue(r, key) {
  switch (key) {
    case 'field': return r.field;
    case 'userTag': return r.userTag;
    case 'aoEl': return r.aoEl;
    case 'eoEl': return r.eoEl;
    case 'eoCvtEl': return r.eoCvtEl;
    case 'aoCvtEl': return r.aoCvtEl;
    case 'vdtEl': return r.vdtEl;
    case 'eoUnconverted': return r.eoUnconverted;
    case 'aoUnconverted': return r.aoUnconverted;
    case 'type': return r.type;
    case 'result': return r.result;
    case 'ctxs': return (r.ctxKeys || r.ctxs || []).join(',');
    case 'eo': return r.eo;
    case 'ao': return r.ao;
    case 'channel': return r.channel;
    case 'source': return r.source;
    case 'remarks': return r.remarks;
    // 「未比较 Item」表列（itemId / reason）：不补齐会静默无排序效果。
    case 'itemId': return r.itemId || r.tradeId;
    case 'reason': return r.reason;
    default: return '';
  }
}

export function flatFields(item, tagLabels) {
  const rows = [];
  // ctxDtls id → 名称反查表（用于搜索 / 显示 / 排序时把 id 解析为可读 ctxKey）。
  // 两种形态都认（hydrate 后是数组；只有名称的老数据可能是对象），见 ctxEntriesOf()。
  const keyById = {};
  ctxEntriesOf(item).forEach(function (e) {
    if (e.id != null) keyById[e.id] = e.display || e.name;
  });
  // 「启用渠道」唯一口径：只展开参与本次比较的渠道（channels[].enabled，缺省启用）。
  // 未启用渠道的字段行不属于本次比较结果，任何地方都不应展示 / 统计（历史上统计卡与字段表就因此各算一套）。
  enabledChannelsOf(item).forEach(function (entry) {
    const ch = entry.ch;
    const chId = entry.id;
    // 字段注册表为 report channel 级别：每个渠道的字段定义不同。
    const defs = {};
    (ch.fields || []).forEach(function (d) { defs[d.id] = d; });
    (ch.sources || []).forEach(function (s, si) {
      const srcId = sourceIdOf(s, si);
      (s.fields || []).forEach(f => {
        const def = defs[f.id] || {};
        // 用户标签的搜索用合并串：原始值（如 platformAssertion）+ 显示标签（如「平台断言」），
        // 标签映射由调用方按当前语言解析后传入（纯函数不依赖配置 / i18n）。
        const tagRaw = def.userTag || '';
        const tagLabel = tagLabels && tagRaw && tagLabels[tagRaw] != null ? String(tagLabels[tagRaw]) : '';
        const tagHay = tagLabel && tagLabel !== tagRaw ? tagRaw + ' ' + tagLabel : tagRaw;
        const right = f.cmpRight || {};
        const left = f.cmpLeft || {};
        const cvtL = f.cvtLeft || {};
        const cvtR = f.cvtRight || {};
        const vdt = f.vdt || {};
        // 命中 ctx 合集：field 级 ctxs 已删除，由各规则 metaCtxs 取并集（id 引用）。
        const ctxUnion = [];
        const ctxKeys = [];
        [left, right, cvtL, cvtR, vdt].forEach(function (o) {
          (o.metaCtxs || []).forEach(function (id) {
            if (ctxUnion.indexOf(id) === -1) {
              ctxUnion.push(id);
              ctxKeys.push(keyById[id] != null ? keyById[id] : String(id));
            }
          });
        });
        rows.push({
          channel: ch.name, source: s.name, channelId: chId, sourceId: srcId,
          id: f.id, field: def.name, userTag: tagRaw, userTagHay: tagHay,
          // 表达式 / 预览列：aoEl/eoEl 为左右侧定位（XPath 或 CSV 列），其余为各规则的原始表达式与未转换值。
          aoEl: right.el || '', valueSrcFmt: right.valueSrcFmt || 'xml',
          eoEl: left.el || '',
          eoCvtEl: cvtL.el || '',
          aoCvtEl: cvtR.el || '',
          vdtEl: vdt.el || '',
          eoUnconverted: cvtL.raw != null ? cvtL.raw : '',
          aoUnconverted: cvtR.raw != null ? cvtR.raw : '',
          type: def.type, ctxs: ctxUnion, ctxKeys: ctxKeys,
          eo: left.value, ao: right.value, result: f.result, remarks: f.remarks,
          // resultAlert（告警补充说明，与 resultText 同级）：null / 省略 / 空白串都视为「无告警」。
          resultAlert: typeof f.resultAlert === 'string' && f.resultAlert.trim() !== '' ? f.resultAlert : '',
          // prints 保留待用（字段详情页已改为从「完整日志」读取该字段的关联日志行，见 app.js 的 fieldLogLines）。
          prints: f.prints,
        });
      });
    });
  });
  return rows;
}

/* ---------- 忽略配置：按平台分组 -> 扁平 key（product 已移除，第 4 槽位改为来源渠道 source） ---------- */
// 警告作用域归一化：写文件（groupedToFlat）与算运行期 key（msgIgnoreKey）必须用**同一规则**，
// 否则「导出 → 重新加载」后 key 会变（例如数据里缺 scope 的警告会被猜成 field/channel），
// 导致忽略项静默失效。scope 缺失时按「有 field = field，否则 channel」推断。
export function warnScope(w) {
  return (w && w.scope) || (w && w.field ? 'field' : 'channel');
}

export function groupedToFlat(grouped) {
  const flat = {};
  Object.keys(grouped || {}).forEach(function (platform) {
    const g = grouped[platform];
    if (!g || typeof g !== 'object') return;
    (g.warnings || []).forEach(function (w) {
      const key = JSON.stringify(['warn', platform, w.channel || '', w.source || '', warnScope(w), w.type || '', w.level || '', w.field || '']);
      flat[key] = true;
    });
    (g.uncomparedXpaths || []).forEach(function (u) {
      // 未比较元素不携带 ctx，ctx 槽位恒为空；source 可能为空（渠道级条目）。
      const key = JSON.stringify(['xpath', u.xpath || '', u.channel || '', platform, u.source || '', '']);
      flat[key] = true;
    });
    (g.uncomparedCsvs || []).forEach(function (u) {
      const key = JSON.stringify(['csv', u.value || '', u.channel || '', platform, u.source || '', '']);
      flat[key] = true;
    });
  });
  return flat;
}

// 宽松读取：配置文件可能是（a）当前分组格式，（b）旧版本写下的「扁平 key 对象」（老版本导出/本地镜像）。
// 二者均接受以保证升级后旧数据仍可用；但**导入接口不再接受扁平格式**（parseIgnoreImport 判为 legacy），
// 即「读取宽松、写入/导入严格」，避免静默错配 key。
export function normalizeIgnoreConfig(cfg) {
  if (cfg && typeof cfg === 'object' && !Array.isArray(cfg)) {
    const keys = Object.keys(cfg);
    const isFlat = keys.every(function (k) { try { return Array.isArray(JSON.parse(k)); } catch (e) { return false; } });
    return isFlat ? cfg : groupedToFlat(cfg);
  }
  return null;
}

// 扁平 key -> 按平台分组的配置（与 groupedToFlat 互为逆运算，供导出/回写使用）；
// 平台槽位直接取原值（不再编造 'UNKNOWN'），保证「导出 -> 重新加载」后 key 仍能命中。
// 条目不携带 kind / ctx：容器数组名（warnings / uncomparedXpaths / uncomparedCsvs）即类型，ctx 恒空不落盘。
export function flatToGrouped(flat) {
  const grouped = {};
  Object.keys(flat || {}).forEach(function (k) {
    if (!flat[k]) return;
    let arr;
    try { arr = JSON.parse(k); } catch (e) { return; }
    if (!Array.isArray(arr)) return;
    let platform, entry, bucket;
    if (arr[0] === 'warn') {
      platform = arr[1] || '';
      entry = { channel: arr[2], source: arr[3], scope: arr[4], type: arr[5], level: arr[6], field: arr[7] };
      bucket = 'warnings';
    } else if (arr[0] === 'xpath') {
      platform = arr[3] || '';
      entry = { xpath: arr[1], channel: arr[2], source: arr[4] };
      bucket = 'uncomparedXpaths';
    } else if (arr[0] === 'csv') {
      platform = arr[3] || '';
      entry = { value: arr[1], channel: arr[2], source: arr[4] };
      bucket = 'uncomparedCsvs';
    } else return;
    if (!grouped[platform]) grouped[platform] = { warnings: [], uncomparedXpaths: [], uncomparedCsvs: [] };
    grouped[platform][bucket].push(entry);
  });
  return grouped;
}

// 导入解析（纯函数）：只接受「分组格式」（platform -> { warnings, uncomparedXpaths, uncomparedCsvs }）。
// 支持**分部导入**：文件中「出现的桶」即需要覆盖的部分（warn / xpath / csv），未出现的部分保持不变。
// 空文件 `{}` 视为三部分皆空 = 清空全部忽略（与配置文件默认值 `{}` 的语义一致）。
// 返回 { ok: true, flat, kinds } 或 { ok: false, reason: 'json' | 'shape' | 'legacy' | 'buckets' }。
export function parseIgnoreImport(text) {
  let cfg;
  try { cfg = JSON.parse(text); } catch (e) { return { ok: false, reason: 'json' }; }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return { ok: false, reason: 'shape' };
  const platforms = Object.keys(cfg);
  if (!platforms.length) return { ok: true, flat: {}, kinds: ['warn', 'xpath', 'csv'] };
  // 旧版扁平格式（平台键本身是 JSON 数组）不再支持，避免静默错配 key
  const isFlat = platforms.every(function (p) { try { return Array.isArray(JSON.parse(p)); } catch (e) { return false; } });
  if (isFlat) return { ok: false, reason: 'legacy' };
  const bucketKind = { warnings: 'warn', uncomparedXpaths: 'xpath', uncomparedCsvs: 'csv' };
  const kinds = [];
  Object.keys(bucketKind).forEach(function (b) {
    const present = platforms.some(function (p) {
      const g = cfg[p];
      return !!g && typeof g === 'object' && !Array.isArray(g) && Array.isArray(g[b]);
    });
    if (present) kinds.push(bucketKind[b]);
  });
  if (!kinds.length) return { ok: false, reason: 'buckets' };
  return { ok: true, flat: groupedToFlat(cfg), kinds: kinds };
}

// 分部覆盖（纯函数）：只替换 kinds 指定的部分，未指定的部分保留 currentFlat 中的原值。
// kinds 为空（或未提供）时视为“全部替换”（与逐行忽略/取消忽略共享同一份扁平集合）。
export function applyIgnoreImport(currentFlat, parsed) {
  const kinds = (parsed && parsed.kinds && parsed.kinds.length) ? parsed.kinds : ['warn', 'xpath', 'csv'];
  const out = {};
  Object.keys(currentFlat || {}).forEach(function (k) {
    if (!currentFlat[k]) return;
    let arr;
    try { arr = JSON.parse(k); } catch (e) { return; }
    if (!Array.isArray(arr)) return;
    if (kinds.indexOf(arr[0]) === -1) out[k] = true;
  });
  Object.keys((parsed && parsed.flat) || {}).forEach(function (k) { if (parsed.flat[k]) out[k] = true; });
  return out;
}

export function msgIgnoreKey(tab, m) {
  // 警告作用域用 warnScope 归一化，与 groupedToFlat（配置文件读取）保持同一条规则。
  if (tab === 'warnings') return JSON.stringify(['warn', m.platform || '', m.channel || '', m.source || '', warnScope(m), m.type, m.level, m.field || '']);
  if (tab === 'uncompared') {
    const isCsv = m.type === 2;
    // channel / platform / source 均归一化为字符串：全局未比较条目的 channel / source 为 null，
    // 而配置文件读取路径（groupedToFlat）统一用 `|| ''`，不归一会导致 key 失配。
    return JSON.stringify([isCsv ? 'csv' : 'xpath', m.value || '', m.channel || '', m.platform || '', m.source || '', '']);
  }
  return null;
}

function msgIsIgnoredPure(tab, m, ignoreConfig) {
  const k = msgIgnoreKey(tab, m);
  return k ? !!(ignoreConfig && ignoreConfig[k]) : false;
}

/* ---------- 忽略配置管理（查看 / 删除）：扁平 key ↔ 可展示条目 ---------- */
// 支持的类型（与配置文件的分组桶一一对应）：警告 / 未比较 XPath / 未比较 CSV。
export const IGNORE_KINDS = ['warn', 'xpath', 'csv'];

// 解析扁平忽略 key -> 归一化条目；非法/未知类型返回 null。
// 槽位与 groupedToFlat 严格一致：warn=[kind,platform,channel,source,scope,type,level,field]，
// xpath=[kind,value,channel,platform,source,'']，csv=[kind,value,channel,platform,source,'']。
export function parseIgnoreKey(key) {
  let arr;
  try { arr = JSON.parse(key); } catch (e) { return null; }
  if (!Array.isArray(arr) || IGNORE_KINDS.indexOf(arr[0]) === -1) return null;
  const str = function (v) { return v == null ? '' : String(v); };
  if (arr[0] === 'warn') {
    return {
      key: key, kind: 'warn', platform: str(arr[1]), channel: str(arr[2]), source: str(arr[3]),
      scope: str(arr[4]) || 'channel', type: str(arr[5]), level: str(arr[6]), field: str(arr[7]), value: '',
    };
  }
  return {
    key: key, kind: arr[0], platform: str(arr[3]), channel: str(arr[2]), source: str(arr[4]),
    scope: '', type: '', level: '', field: '', value: str(arr[1]),
  };
}

// 列出某类型的忽略条目（按 平台 -> 渠道 -> 来源 -> 值/字段 排序，便于人工核对）。
export function listIgnoreEntries(flat, kind) {
  const out = [];
  Object.keys(flat || {}).forEach(function (k) {
    if (!flat[k]) return;
    const e = parseIgnoreKey(k);
    if (!e || (kind && e.kind !== kind)) return;
    e.text = [e.platform, e.channel, e.source, e.type, e.level, e.field, e.value].join(' ');
    out.push(e);
  });
  // 排序键用「码位比较」而非 localeCompare：后者会忽略分隔符/控制字符，导致顺序不确定。
  const sortKey = function (e) { return [e.platform, e.channel, e.source, e.value, e.type, e.level, e.field].join('\u0001'); };
  out.sort(function (a, b) {
    const ka = sortKey(a), kb = sortKey(b);
    return ka < kb ? -1 : (ka > kb ? 1 : 0);
  });
  return out;
}

// 条目关键字过滤（匹配任意展示字段，大小写不敏感；空查询返回全部）。
// 备注：“管理忽略配置”窗口当前不做筛选（后续可能改为字段级筛选），此纯函数保留供复用。
export function filterIgnoreEntries(entries, query) {
  const q = String(query == null ? '' : query).trim().toLowerCase();
  if (!q) return entries;
  return (entries || []).filter(function (e) {
    return String(e.text || '').toLowerCase().indexOf(q) !== -1;
  });
}

// 统计「当前消息集合里，每个忽略 key 实际命中了多少条」：
// 仅统计已忽略（flat[key] 为真）的消息，返回 { key: count }。
// 用于「管理忽略配置」里展示每条配置实际忽略的数据条数（作用域与 msgIgnoreKey 完全一致）。
export function countIgnoredByKey(tab, messages, flat) {
  const out = {};
  (messages || []).forEach(function (m) {
    const k = msgIgnoreKey(tab, m);
    if (!k || !(flat && flat[k])) return;
    out[k] = (out[k] || 0) + 1;
  });
  return out;
}

// 删除若干 key（纯函数：返回新的扁平集合，不修改入参）。
export function removeIgnoreKeys(flat, keys) {
  const drop = {};
  (Array.isArray(keys) ? keys : [keys]).forEach(function (k) { if (k) drop[k] = true; });
  const out = {};
  Object.keys(flat || {}).forEach(function (k) {
    if (!flat[k]) return;
    if (!drop[k]) out[k] = true;
  });
  return out;
}

/* ---------- 字段差异高亮（FAILED 字段逐字符 LCS diff） ---------- */
export function diffSegments(a, b) {
  a = String(a == null ? '' : a); b = String(b == null ? '' : b);
  if (a === b) return { a: [{ t: 0, s: a }], b: [{ t: 0, s: b }] };
  const MAX = 600;
  if (a.length > MAX || b.length > MAX || a.length * b.length > 200000) {
    return { a: [{ t: 1, s: a }], b: [{ t: 2, s: b }] };
  }
  const n = a.length, m = b.length;
  const W = m + 1;
  const dp = new Uint32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * W + j] = a[i] === b[j] ? dp[(i + 1) * W + (j + 1)] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + (j + 1)]);
    }
  }
  const as = [], bs = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { as.push({ t: 0, s: a[i] }); bs.push({ t: 0, s: b[j] }); i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + (j + 1)]) { as.push({ t: 1, s: a[i] }); i++; }
    else { bs.push({ t: 2, s: b[j] }); j++; }
  }
  while (i < n) { as.push({ t: 1, s: a[i] }); i++; }
  while (j < m) { bs.push({ t: 2, s: b[j] }); j++; }
  function merge(seg) {
    const out = [];
    seg.forEach(function (x) {
      const last = out[out.length - 1];
      if (last && last.t === x.t) last.s += x.s; else out.push({ t: x.t, s: x.s });
    });
    return out;
  }
  return { a: merge(as), b: merge(bs) };
}

// 通过率文案：整数百分比；但**有失败却四舍五入成 100%** 时保留一位小数（如 99.9%）。
// 字段数上千时 99.6% 会被 round 成 100%，页面上就会出现「写着 100%、却明明有 failed」的矛盾观感。
export function rateLabel(passed, failed, total) {
  if (!total) return '0%';
  const pct = passed / total * 100;
  if (failed > 0 && Math.round(pct) >= 100) return (Math.floor(pct * 10) / 10).toFixed(1) + '%';
  return Math.round(pct) + '%';
}

// 通过率**视觉宽度**（环形图的 conic-gradient / 条形图的 width）：
// 不取整，保留两位小数。用 rateLabel 的数字再去算宽度就会出现
// 「文字 99.6%、图标却是满格 100%」的不一致；这里直接用真实比例，并夹在 0–100。
export function ratePct(passed, total) {
  if (!total) return 0;
  const pct = passed / total * 100;
  if (!isFinite(pct)) return 0;
  return Math.min(100, Math.max(0, Math.round(pct * 100) / 100));
}

// 表格里的通过率（固定两位小数）：同样只允许「真·100%」显示 100.00%。
// 99.996% 直接 toFixed(2) 会变成 100.00%，但它其实还有失败字段 → 向下取到 99.99%。
export function rateText2(passed, total) {
  if (!total) return '0.00%';
  const pct = passed / total * 100;
  if (passed < total && pct.toFixed(2) === '100.00') return (Math.floor(pct * 100) / 100).toFixed(2) + '%';
  return pct.toFixed(2) + '%';
}

/* ---------- 健康总览（跨全部 item，支持按报告日期/渠道过滤） ---------- */
// 消息 / 日志行的渠道名称：**名称优先，id 兜底**。
// 界面（scopeErrors / scopeWarnings）一直按名称判断作用域；若这里改成纯按 id，
// 一旦某条 message 的 `channel` 与 `channelId` 对不上（旧数据 / 手改数据），
// 就会出现「错误选项卡看得到它、健康总览的类型分布里却没有」这种对不上的现象。
// 以「界面上看到什么就算什么」为准：先信名称，名称缺失才按 id 反查（含已禁用渠道）。
function refChannelName(item, m) {
  if (m && typeof m.channel === 'string' && m.channel) return m.channel;
  const id = m ? (m.channelId != null ? m.channelId : null) : null;
  if (id == null) return null;
  const ch = ((item && item.channels) || []).find(function (c) { return c.id === id; });
  return ch ? ch.name : null;
}

// 口径：只统计**启用渠道**（channels[].enabled）的字段与消息；channel 参数为**渠道名**（界面/URL 口径）或 'ALL'。
//
// plan（可选）= 「只算界面需要的部分」，用于按统计选项跳过无用计算：
//   fields  : 汇总字段总数 / 通过 / 失败（摘要卡、环图、各维度图表要用）
//   perItem : 逐个 item 的 { failed, total }（Item 明细表、按 item 统计要用）
//   counts  : 警告 / 错误**条数**（摘要卡要用）
//   agg     : 按「类型 × 渠道」聚合（错误/警告分布页签要用）
// 缺省全为 true（保持旧行为，其它调用方无需改动）。`unloaded`（未加载的 item 数）始终统计，
// 它只是一次 Array.isArray 判断，用来保留「数据没加载全」的提示。
// 注意：perItem 的每一行也带该 item 的 warnings / errors，所以 perItem 打开时消息循环照样跑，
// 保证「跳过没开的统计项」只会少算，绝不会让**已经在显示的数字**变样。
const HEALTH_PLAN_ALL = { fields: true, perItem: true, counts: true, agg: true };
export function normalizeHealthPlan(plan) {
  if (!plan || typeof plan !== 'object') return HEALTH_PLAN_ALL;
  return {
    fields: plan.fields !== false,
    perItem: plan.perItem !== false,
    counts: plan.counts !== false,
    agg: plan.agg !== false,
  };
}

// 健康总览的筛选（报告渠道 / 平台 / 产品分类 / 产品 / 来源渠道）：**全部支持多选**。
// 筛选值归一成字符串数组，**空数组 = 不过滤**（界面上「一个都没勾」就是全部），
// 字符串 / 'ALL' 仍可作为单值入参（兼容旧调用与测试）。
// 平台 / 产品分类 / 产品是 **item 自身的属性**，所以直接在进入统计前过滤 item，字段 / 逐 item 明细 /
// 类型×渠道聚合 / 各维度图表会自动跟随，不需要各处再补一遍判断。
// 来源渠道不同：它是**渠道下的子维度**（item.channels[].sources[]），所以除了过滤 item，
// 字段 / 消息循环里还要把作用域收窄到该来源（否则 item 里其它来源的字段也会被算进去）。
export function normalizeFilterList(v) {
  if (v == null || v === '' || v === 'ALL') return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr
    .filter(function (x) { return x != null && x !== '' && x !== 'ALL'; })
    .map(function (x) { return String(x); });
}
const HEALTH_FILTER_ALL = { platform: [], category: [], product: [], source: [] };
export function normalizeHealthFilters(f) {
  if (!f || typeof f !== 'object') return HEALTH_FILTER_ALL;
  return {
    platform: normalizeFilterList(f.platform),
    category: normalizeFilterList(f.category),
    product: normalizeFilterList(f.product),
    source: normalizeFilterList(f.source),
  };
}

export function computeHealthPure(items, date, channel, ignoreConfig, plan, filters) {
  const P = normalizeHealthPlan(plan);
  const F = normalizeHealthFilters(filters);
  // 报告渠道同样是多选（空数组 = 全部）
  const chans = normalizeFilterList(channel);
  let total = 0, passed = 0, failed = 0, warnings = 0, errors = 0, unloaded = 0, counted = 0;
  const errAgg = {}, warnAgg = {};
  // 来源渠道筛选：只留「在当前渠道作用域里带任一所选来源渠道」的 item；
  // 没有任何字段进统计的 item 也不会被计入（counted / 明细表同口径）。
  const sourceOn = F.source.length > 0;
  const hasSource = function (it) {
    if (!sourceOn) return true;
    // 未加载的 item（多文件模式下文件没拉下来）没有 channels 数组，无从判断它含不含所选来源。
    // 这里必须放行：否则一个来源筛选就能把它们整体从 list 里刷掉 —— unloaded 计数变成 0，
    // 「数据没加载全」提示条静默消失，而卡片/明细仍然少算。留它在作用域里当 0 字段处理，
    // 由「未加载」提示条与 scopeOut 差额（已减去 unloaded）解释。
    if (!Array.isArray(it.channels)) return true;
    return enabledChannelsOf(it).some(function (entry) {
      const ch = entry.ch;
      if (chans.length && chans.indexOf(ch.name) === -1) return false;
      return (ch.sources || []).some(function (s) { return s && F.source.indexOf(s.name) !== -1; });
    });
  };
  // 日期 + item 级属性（平台 / 产品分类 / 产品 / 来源渠道）一次过滤完，下面全都基于这份清单。
  const list = items.filter(function (it) {
    if (date && date !== 'ALL' && it.reportDate !== date) return false;
    if (F.platform.length && F.platform.indexOf(it.platform || '') === -1) return false;
    if (F.category.length && F.category.indexOf(it.productCategory || '') === -1) return false;
    if (F.product.length && F.product.indexOf(it.product || '') === -1) return false;
    if (!hasSource(it)) return false;
    return true;
  });
  const perItem = P.perItem ? [] : null;
  // 字段循环比消息循环重得多（每个渠道 × 每个来源 × 每个字段），只在确实需要时才跑。
  const needFields = P.fields || P.perItem;
  // 消息循环只在「条数 / 聚合 / 逐 item 明细」需要时跑（明细行里也带着该 item 的警告与错误数，
  // 所以 perItem 也要跑一遍——这样跳过与否都不会让 perItem 的形状变样）。
  const needMsgs = P.counts || P.agg || P.perItem;
  list.forEach(function (it) {
    if (!Array.isArray(it.channels)) unloaded++;
    let pTotal = 0, pPassed = 0, pFailed = 0, pWarn = 0, pErr = 0;
    if (needFields) {
      enabledChannelsOf(it).forEach(function (entry) {
        const ch = entry.ch;
        if (chans.length && chans.indexOf(ch.name) === -1) return;
        (ch.sources || []).forEach(function (s) {
          // 来源渠道筛选：字段循环只算所选来源下的字段（与明细页签的 source 作用域同口径）
          if (sourceOn && (!s || F.source.indexOf(s.name) === -1)) return;
          (s.fields || []).forEach(function (fd) { pTotal++; fd.result === 'PASSED' ? pPassed++ : pFailed++; });
        });
      });
    }
    if (needMsgs) {
      const enabledNames = enabledChannelsOf(it).map(function (e) { return e.ch.name; });
      // 忽略配置是**批次级**的：多批次累计时按 item 所属批次取；单批次 / 普通配置入参时原样返回。
      const itemIgnore = ignoreConfigFor(ignoreConfig, it);
      // 消息 / 日志的作用域判定：渠道级必须已启用且命中渠道筛选；item 级（无渠道）跟着
      // 「该 item 在本次筛选里是否参与」走 —— 筛了 JSFA 而这个 item 根本没有 JSFA（或它被禁用）时，
      // 它的 item 级消息也不该计入，否则会出现「字段总数 0、错误却还有 1 条」的自相矛盾。
      const chInScope = function (m) {
        // 来源渠道筛选：带 source 的消息必须命中所选来源；item 级消息（无 source）跟着 item 走。
        if (sourceOn && m && m.source && F.source.indexOf(m.source) === -1) return false;
        const name = refChannelName(it, m);
        if (name == null) return !chans.length || chans.some(function (n) { return enabledNames.indexOf(n) !== -1; });
        if (enabledNames.indexOf(name) === -1) return false;
        if (chans.length && chans.indexOf(name) === -1) return false;
        return true;
      };
      // 聚合 key 里的渠道名统一用 `refChannelName`；缺失时写空串（不能把 undefined 拼进 key，
      // 否则表格里会出现一行渠道名为「undefined」的鬼数据）。
      // 分隔符选 `|`，但**两侧的值里自带的 `|` 先换成 \u0001**：否则类型里带一个 `|` 就会把
      // 「类型 / 渠道」切错位（表格里凭空多一行、渠道列变成半截类型）。展示时由 healthAggEntries 复原。
      const aggKey = function (type, m) {
        const t0 = String(type || '?').replace(/\|/g, '\u0001');
        const c0 = String(refChannelName(it, m) || '').replace(/\|/g, '\u0001');
        return t0 + '|' + c0;
      };
      (it.errors || []).forEach(function (e) {
        if (!chInScope(e)) return;
        pErr++;
        if (P.agg) { const k = aggKey(e.type, e); errAgg[k] = (errAgg[k] || 0) + 1; }
      });
      (it.warnings || []).forEach(function (w) {
        if (!chInScope(w)) return;
        // platform 跟随 item：计算忽略 key 时从 item 注入（source 条目自带，可能为空）。
        const wm = Object.assign({}, w, { platform: it.platform });
        // 忽略配置是**批次级**的：多批次累计时按 item 所属批次取（单批次时就是同一份配置）。
        if (msgIsIgnoredPure('warnings', wm, itemIgnore)) return;
        pWarn++;
        if (P.agg) { const k = aggKey(w.type, w); warnAgg[k] = (warnAgg[k] || 0) + 1; }
      });
    }
    if (P.fields) { total += pTotal; passed += pPassed; failed += pFailed; }
    // 「参与统计的 item 数」：当前筛选（渠道 / 来源）下至少有一个字段进统计的 item。
    // 摘要卡的「Item 数」必须用它（而不是筛选前的 item 总数），否则卡片说 18 个、
    // 通过率的分母却只有 12 个；明细表也会把 0 字段的 item 当作噪声滤掉。
    if (needFields && pTotal > 0) counted += 1;
    // 消息循环没跑时 pWarn / pErr 恒为 0，直接累加即可（不需要再判断一次）。
    warnings += pWarn; errors += pErr;
    if (perItem) {
      const row = {
        id: it.tradeId, pid: it.platformOriTradeId || '',
        failed: pFailed, total: pTotal, rate: pTotal ? Math.round(pPassed / pTotal * 100) : 0,
        warnings: pWarn, errors: pErr, loaded: Array.isArray(it.channels),
        // 平台 Trade ID 分组要用的 item 属性（「按平台 TradeId 统计」）：三个属性相同才允许合成一组，
        // 校验在 `platformGroupConflicts` 里做，这里只是把它们带到明细行上，避免再去查 DATA.items。
        platform: it.platform || '', category: it.productCategory || '', product: it.product || '',
      };
      // 多批次累计：带上批次标识（单批次时**不加这个键**，perItem 行与以前逐字段相同）
      if (it.__batchId != null && it.__batchId !== '') row.bid = String(it.__batchId);
      perItem.push(row);
    }
  });
  const rate = total ? Math.round(passed / total * 100) : 0;
  return { items: list, perItem: perItem || [], total: total, passed: passed, failed: failed, warnings: warnings, errors: errors, rate: rate, errAgg: errAgg, warnAgg: warnAgg, unloaded: unloaded, counted: counted };
}

/* ---------- 多批次累计统计的「身份」接入点（不改变现有单批次口径） ----------
 * 单批次时 item 上没有 `__batchId`：下面三个 helper 的返回值与以前**逐字节相同**，
 * 现有统计（计数 / 排序 / 冲突检测 / 忽略配置）完全不变。
 * 多批次累计统计时，同一个 `tradeId`（甚至同一个 `platformOriTradeId`）会在每个批次各出现一次，
 * 必须带上批次才能区分 —— 因此把「拼 key」这件事故意在集中在三个入口里：
 *   ① 重复 item id 校验（healthDataConflicts）
 *   ② 「Item 详细列表（平台）」分组键（healthGroupsPure）
 *   ③ 同一平台 Item Id 的属性一致性校验（platformGroupConflicts）
 * 以后接入多批次时只改这里 + 数据层给 item 打 `__batchId`。
 * 分隔符用 `\u0001`：不会与 item id / 平台 Item Id 里出现的任何可见字符混淆。
 * ------------------------------------------------------------------ */
export function healthItemKey(item) {
  const bid = item && item.__batchId;
  const id = item && item.tradeId;
  const base = id == null ? '' : String(id);
  return (bid == null || bid === '') ? base : String(bid) + '\u0001' + base;
}
export function healthGroupKey(row) {
  const base = (row && (row.pid || row.id)) || '';
  const bid = row && row.bid;
  return (bid == null || bid === '') ? String(base) : String(bid) + '\u0001' + String(base);
}
/**
 * 取某个 item 应使用的忽略配置。
 *
 * 现状：忽略配置是**单份**（当前批次的 ignore-config），直接返回它。
 * 多批次累计：忽略配置是 **批次级** 的（每个批次自己有 ignoreUrl），因此允许传入
 * `{ byBatch: { <batchId>: cfg }, fallback: cfg }`（`item.__batchId` 决定取哪份）。
 * 两种情况以外的入参一律按“单份配置”处理，行为与以前完全一致。
 */
export function ignoreConfigFor(ignoreConfig, item) {
  if (!ignoreConfig || typeof ignoreConfig !== 'object') return ignoreConfig;
  const byBatch = ignoreConfig.byBatch;
  if (!byBatch || typeof byBatch !== 'object') return ignoreConfig;
  const bid = item && item.__batchId;
  const own = (bid == null || bid === '') ? null : byBatch[String(bid)];
  return own || ignoreConfig.fallback || {};
}

/**
 * 「Item 详细列表 2」的分组统计：按**平台 Trade ID**（platformOriTradeId）合并，
 * 同一个平台 Trade ID 下的多个 item 合成一行（字段数 / 通过 / 失败直接相加，通过率按合计算）。
 *
 * - 只统计「在本作用域内有字段」的 item（total > 0，与 Item 详细列表同口径）；
 * - 没有平台 Trade ID 的 item **自成一组**（用自身 item id 当键），不会互相乱归并；
 * - 结果按失败数降序（最该看的排前面），失败数相同按平台 Trade ID 升序，保证顺序稳定；
 * - `ids` 带上组内 item id（最多 20 个，用于悬停提示），`items` 为组内 item 数；
 * - `passItems` / `failItems` = **组级**通过 / 失败（组内任一字段失败即整组失败），
 *   与「按平台 TradeId 统计」的卡片口径完全一致（字段列的 passed / failed 保持不变）。
 */
export function healthGroupsPure(perItem) {
  const map = new Map();
  (perItem || []).forEach(function (p) {
    if (!p || !(p.total > 0)) return;
    // 分组键带批次（healthGroupKey）：单批次时它就是 p.pid || p.id，与以前完全一致
    const key = healthGroupKey(p);
    let g = map.get(key);
    if (!g) {
      g = { id: p.pid || p.id, items: 0, total: 0, passed: 0, failed: 0, passItems: 0, failItems: 0, ids: [] };
      if (p.bid) g.bid = p.bid;
      map.set(key, g);
    }
    g.items++;
    g.total += p.total;
    g.failed += p.failed;
    g.passed += p.total - p.failed;
    if (p.failed > 0) g.failItems++; else g.passItems++;
    if (g.ids.length < 20) g.ids.push(p.id);
  });
  const list = Array.from(map.values());
  list.sort(function (a, b) {
    if (b.failed !== a.failed) return b.failed - a.failed;
    // 多批次时同名的平台 Item Id 会分属不同批次：用批次做第二排序键，保证顺序稳定
    if (a.bid && b.bid && a.bid !== b.bid) return a.bid < b.bid ? -1 : 1;
    return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
  });
  return list;
}

/**
 * 「按平台 TradeId 统计」的**前置校验**：同一个平台 Trade ID 下的多个 item 必须是同一个标的，
 * 也就是 `platform` / `productCategory` / `product` 三项完全一致。不一致时按平台合并出来的"组"
 * 没有业务含义（一半属 A 产品、一半属 B 产品），必须报错（并在该统计方式下阻断统计）。
 *
 * 注意：没有平台 Trade ID 的 item 自成一组（键是 item id），不参与本校验；单条 item 的组也不算冲突。
 *
 * @param {Array} items 参与统计前的 item 清单（本作用域内的）
 * @returns {Array<{pid:string, items:number, conflicts:Array<{key:string, values:string[]}>}>}
 *   只返回**真的冲突**的组：`items` 为组内 item 数；`conflicts[].key` 是 `platform`/`category`/`product`，
 *   `values` 已去重并排序（提示文案直接拼即可）。
 */
export function platformGroupConflicts(items) {
  const DIMS = [['platform', 'platform'], ['category', 'productCategory'], ['product', 'product']];
  const map = new Map();
  (items || []).forEach(function (it) {
    const pid = it && it.platformOriTradeId;
    if (!pid) return;
    // 分组键带批次：同一平台 Item Id 在不同批次里是两次独立的比对，不应被当成“一组”判冲突
    const key = healthGroupKey({ pid: pid, bid: it.__batchId });
    let g = map.get(key);
    if (!g) {
      g = { pid: pid, items: 0, vals: { platform: [], category: [], product: [] } };
      if (it.__batchId != null && it.__batchId !== '') g.bid = String(it.__batchId);
      map.set(key, g);
    }
    g.items++;
    DIMS.forEach(function (d) {
      const v = it[d[1]] == null ? '' : String(it[d[1]]);
      if (g.vals[d[0]].indexOf(v) === -1) g.vals[d[0]].push(v);
    });
  });
  const out = [];
  map.forEach(function (g) {
    if (g.items < 2) return;
    const conflicts = DIMS.map(function (d) { return [d[0], g.vals[d[0]]]; })
      .filter(function (x) { return x[1].length > 1; })
      .map(function (x) { return { key: x[0], values: x[1].slice().sort() }; });
    if (conflicts.length) out.push({ pid: g.pid, items: g.items, conflicts: conflicts });
  });
  out.sort(function (a, b) {
    if (a.pid === b.pid && a.bid && b.bid && a.bid !== b.bid) return a.bid < b.bid ? -1 : 1;
    return a.pid < b.pid ? -1 : (a.pid > b.pid ? 1 : 0);
  });
  return out;
}

/**
 * 健康总览的**数据错误校验**（消息的渠道引用）：一条错误 / 警告要么是 item 级（没有渠道），
 * 要么必须能归属到**该 item 自己声明过的渠道**上（`channel` 名称命中，或只有 `channelId` 时按 id 命中）。
 * 否则 —— 渠道改名了、旧数据残留、`channel` 写成了 id 字符串、或 id 不在 item 的渠道表里 ——
 * 这条消息既进不了任何渠道的统计，也不该被当成"item 级"混进总数，只能判定为**数据错误**：
 * 由界面报错并**中止统计**（不再悄悄少算）。
 *
 * 允许的情况（不算数据错误）：
 *   - item 级消息：既没有 `channel` 也没有 `channelId`（或 `channel` 是空串）；
 *   - 渠道命中但该渠道被禁用：数据本身没问题，只是按「只算启用渠道」的口径不进统计；
 *   - item 还没加载（`channels` 不是数组）：那是「未加载」，有单独的提示条。
 *
 * @param {Array} items 本作用域的 item 清单
 * @returns {Array<{id:string, refs:Array<{channel:string, count:number}>}>}
 *   `channel` 是原始取值（名称原样，id 形态写 `#3`），`count` 是该引用的消息条数。
 */
export function messageChannelConflicts(items) {
  const out = [];
  (items || []).forEach(function (it) {
    if (!it || !Array.isArray(it.channels)) return; // 未加载的 item 由「数据没加载全」提示负责
    const names = [];
    const ids = [];
    it.channels.forEach(function (ch, i) {
      if (ch && ch.name) names.push(String(ch.name));
      // 只认**数据里真实声明**的正整数 id：`channelIdOf()` 里「按名称预设 / 按下标猜测」的兜底
      // 在这里不许用：否则一个真·错配的 channelId 只要刚巧等于猜出来的 id，就会被当成合法引用，
      // 白漏报一条数据错误。没写 id 的渠道（只可能是老数据）不参与 id 匹配。
      if (ch && typeof ch.id === 'number' && Number.isInteger(ch.id) && ch.id > 0) ids.push(ch.id);
    });
    const bad = new Map();
    const scan = function (list, label) {
      (list || []).forEach(function (m) {
        if (!m) return;
        const hasName = typeof m.channel === 'string' && m.channel !== '';
        const hasId = m.channelId != null;
        if (!hasName && !hasId) return;                                   // item 级：无需归属
        if (hasName && names.indexOf(String(m.channel)) !== -1) return;    // 名称命中（启用与否都算没问题）
        if (!hasName && ids.indexOf(Number(m.channelId)) !== -1) return;   // 只有 id 且命中
        const key = hasName ? String(m.channel) : ('#' + m.channelId);
        const cur = bad.get(key) || { channel: key, count: 0, errors: 0, warnings: 0 };
        cur.count++;
        if (label === 'errors') cur.errors++; else cur.warnings++;
        bad.set(key, cur);
      });
    };
    scan(it.errors, 'errors');
    scan(it.warnings, 'warnings');
    if (bad.size) {
      out.push({
        id: it.tradeId || it.id || '(no id)',
        refs: Array.from(bad.values()).sort(function (a, b) { return b.count - a.count || (a.channel < b.channel ? -1 : 1); }),
      });
    }
  });
  out.sort(function (a, b) { return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0); });
  return out;
}

/**
 * 健康总览的**数据错误预校验（与统计方式无关，命中即中止）**——两类「以前靠兜底」的情况：
 *
 *   ① item 没有稳定标识：`tradeId` 缺失 / 空串 / 非字符串。
 *      明细表的分页 / 搜索 / 排序、按平台 Item Id 合并、复制结果集都靠它定位；缺了只能渲染出
 *      `undefined` 行，或者更糟——`pid` 与 `id` 都缺的多条 item 会被并成**同一组**，数字静默合并。
 *   ② 启用渠道 / 其下来源渠道的**名称为空**（`id` 在顶层声明表里查不到、或声明里没有 name 时
 *      `hydrateItem` 只能补成 `''`）。
 *      这类渠道的字段**仍然会被计入「字段总数」**（`enabledChannelsOf` 不看名称），但图表的维度键
 *      为空会被 `healthGroupStats` 静默跳过 —— 结果就是「卡片总数 ≠ 各渠道图之和」且没有任何提示。
 *
 * 两类都判定为**数据错误**：由界面报错并中止统计，不再靠兜底给出看起来正常的数字。
 *
 * 不算数据错误：渠道被禁用（本就不参与统计）、item 未加载（`channels` 不是数组，另有提示条）。
 *
 * @param {Array} items 本作用域的 item 清单
 * @returns {{badIds: Array<{index:number, pid:string}>, badNames: Array<{id:string, channels:string[], sources:string[]}>, dupIds: Array<{id:string, count:number}>}}
 *   `badIds[].index` 是入参下标（没有 id 可用于展示）、`pid` 是平台 Item Id（可能为空串）；
 *   `badNames[].channels` / `.sources` 是解析不出名称的渠道 id（来源渠道写成 `渠道id/来源id`，
 *   没有 id 时写成 `#下标`）；`dupIds` 是重复出现的 item id 及其次数。
 */
export function healthDataConflicts(items) {
  const badIds = [];
  const badNames = [];
  const idCount = new Map();
  const label = function (v, i) {
    return (typeof v === 'number' && Number.isInteger(v) && v > 0) ? String(v) : ('#' + (i + 1));
  };
  (items || []).forEach(function (it, i) {
    if (!it) return;
    const id = it.tradeId;
    const idOk = typeof id === 'string' && id.trim() !== '';
    if (!idOk) badIds.push({ index: i, pid: it.platformOriTradeId == null ? '' : String(it.platformOriTradeId) });
    if (idOk) {
      // 按**批次身份**计重：多批次累计时每个批次各有自己的 T-1 是正常的；
      // 单批次（无 __batchId）时 key 就是 tradeId，与以前完全一致。
      const k = healthItemKey(it);
      const bid = (it.__batchId == null || it.__batchId === '') ? '' : String(it.__batchId);
      const cur = idCount.get(k) || { id: id, bid: bid, count: 0 };
      cur.count++;
      idCount.set(k, cur);
    }
    if (!Array.isArray(it.channels)) return; // 未加载的 item：由「数据没加载全」提示负责
    const chans = [];
    const srcs = [];
    it.channels.forEach(function (ch, ci) {
      if (!ch || !isChannelEnabled(ch)) return; // 禁用渠道不参与统计，名字空也无所谓
      const cid = label(ch.id, ci);
      if (!ch.name || String(ch.name).trim() === '') chans.push(cid);
      (ch.sources || []).forEach(function (s, si) {
        if (!s) { srcs.push(cid + '/#' + (si + 1)); return; }
        if (!s.name || String(s.name).trim() === '') srcs.push(cid + '/' + label(s.id, si));
      });
    });
    if (chans.length || srcs.length) {
      badNames.push({ id: idOk ? id : ('#' + (i + 1)), channels: chans, sources: srcs });
    }
  });
  // 重复 id：item 的唯一标识不能重复。
  // 以前只当“数据有点乱”放过，但「按 Item Id 统计」的图表用 `Map` 按 id 去重（两个同名 item 只算 1 个），
  // 卡片 / 明细却是 2 —— 于是「通过 Item 数」卡片与各维度图之和又不一致。
  const dupIds = Array.from(idCount.values())
    .filter(function (e) { return e.count > 1; })
    .map(function (e) { return e.bid ? { id: e.id, bid: e.bid, count: e.count } : { id: e.id, count: e.count }; })
    .sort(function (a, b) {
      if (a.id !== b.id) return a.id < b.id ? -1 : 1;
      const ab = a.bid || ''; const bb = b.bid || '';
      return ab < bb ? -1 : (ab > bb ? 1 : 0);
    });
  return { badIds: badIds, badNames: badNames, dupIds: dupIds };
}

/* ---------- 健康总览分块计算（为大数据提供进度回报） ----------
 * computeHealthPure 对每个 item 的累计互不依赖（只是求和 + 拼接），所以可以按块算完再合并，
 * 结果与「整批一次算」**逐字段完全相同**（有测试断言），从而能在大数据量下按块回报进度，
 * 既让界面能显示真实百分比，也能让主线程分块让步（同步回退路径）。 */

// 单块 item 数：Worker 回报频率 / 主线程让步频率的折中（越小进度越细，但通信/让步次数越多）。
export const HEALTH_CHUNK_SIZE = 250;

/** 合并两块 computeHealthPure 的结果（不修改入参）。 */
export function mergeHealthResults(a, b) {
  if (!a) return b;
  if (!b) return a;
  const errAgg = Object.assign({}, a.errAgg || {});
  Object.keys(b.errAgg || {}).forEach(function (k) { errAgg[k] = (errAgg[k] || 0) + b.errAgg[k]; });
  const warnAgg = Object.assign({}, a.warnAgg || {});
  Object.keys(b.warnAgg || {}).forEach(function (k) { warnAgg[k] = (warnAgg[k] || 0) + b.warnAgg[k]; });
  const total = a.total + b.total;
  const passed = a.passed + b.passed;
  const failed = a.failed + b.failed;
  return {
    items: (a.items || []).concat(b.items || []),
    perItem: (a.perItem || []).concat(b.perItem || []),
    total: total, passed: passed, failed: failed,
    warnings: a.warnings + b.warnings,
    errors: a.errors + b.errors,
    rate: total ? Math.round(passed / total * 100) : 0,
    errAgg: errAgg, warnAgg: warnAgg,
    unloaded: (a.unloaded || 0) + (b.unloaded || 0),
    counted: (a.counted || 0) + (b.counted || 0),
  };
}

/**
 * 分块计算健康总览，逐块回报进度。
 * @param {number} [chunkSize] 覆盖默认块大小（测试用小块验证合并等价性）
 * @param {(done:number,total:number)=>void} [onProgress] 每块结束后调用
 * @param {object} [plan] 只算界面需要的部分（见上），缺省全算
 * @param {object} [filters] item 级筛选 { platform, category, product, source }，每个值可以是数组（多选）或字符串，缺省 / 空数组 = 不过滤
 */
export function computeHealthChunked(items, date, channel, ignoreConfig, onProgress, chunkSize, plan, filters) {
  const list = items || [];
  const size = (typeof chunkSize === 'number' && chunkSize > 0) ? Math.floor(chunkSize) : HEALTH_CHUNK_SIZE;
  if (!list.length) return computeHealthPure(list, date, channel, ignoreConfig, plan, filters);
  let acc = null;
  for (let i = 0; i < list.length; i += size) {
    const part = computeHealthPure(list.slice(i, i + size), date, channel, ignoreConfig, plan, filters);
    acc = acc ? mergeHealthResults(acc, part) : part;
    if (onProgress) onProgress(Math.min(list.length, i + size), list.length);
  }
  return acc;
}

/* ---------- item 级统计摘要（侧栏卡片 / 多文件清单 summary，唯一口径） ---------- */
// 唯一口径：字段只统计**启用渠道**（channels[].enabled）；消息 / 日志按作用域过滤
// （item 级恒在作用域内，渠道级必须已启用）。
// 侧栏卡片（app.js itemStatsAll）与写进多文件清单的 summary（sample-data.js）
// 都走这里，保证「卡片字段数」与「字段表条数」永远一致。
export function itemStatsPure(item, ignoreConfig) {
  const enabledNames = enabledChannelsOf(item).map(function (e) { return e.ch.name; });
  // 忽略配置同样支持批次级（多批次累计）；单批次时与以前完全一致。
  const itemIgnore = ignoreConfigFor(ignoreConfig, item);
  // 与界面（scopeErrors / scopeWarnings）同口径：按**名称**判断作用域，名称缺失才按 id 反查。
  const inScope = function (m) {
    const name = refChannelName(item, m);
    return name == null || enabledNames.indexOf(name) !== -1;
  };
  let total = 0, passed = 0, failed = 0;
  let warnings = 0, warningsIgnored = 0, errors = 0, uncompared = 0, logs = 0;
  enabledChannelsOf(item).forEach(function (entry) {
    ((entry.ch && entry.ch.sources) || []).forEach(function (s) {
      (s.fields || []).forEach(function (fd) { total++; fd.result === 'PASSED' ? passed++ : failed++; });
    });
  });
  ((item && item.errors) || []).forEach(function (e) { if (inScope(e)) errors++; });
  ((item && item.warnings) || []).forEach(function (w) {
    if (!inScope(w)) return;
    // platform 跟随 item：计算忽略 key 时从 item 注入（source 条目自带，可能为空）。
    const wm = Object.assign({}, w, { platform: item.platform });
    if (msgIsIgnoredPure('warnings', wm, itemIgnore)) warningsIgnored++;
    else warnings++;
  });
  ((item && item.uncompared) || []).forEach(function (u) { if (inScope(u)) uncompared++; });
  ((item && item.logs) || []).forEach(function (l) { if (inScope(l)) logs++; });
  return {
    total: total, passed: passed, failed: failed,
    rate: total ? Math.round(passed / total * 100) : 0,
    warnings: warnings, warningsIgnored: warningsIgnored, errors: errors, uncompared: uncompared, logs: logs,
  };
}

/* ---------- 侧栏列表排序（纯函数，便于单测） ---------- */
// 侧栏「排序」下拉的全部取值（也是 HTML <option> 与 state 白名单的唯一来源）。
//   raw        = 原始顺序（数据文件 / 批次清单里的顺序，不做任何比较）
//   id-asc/desc    = 按 tradeId
//   pid-asc/desc   = 按 platformOriTradeId
// 注意：`raw` **不等于**「报告日期降序」—— 数据文件里的先后由生成方决定，两者可能完全不同。
export const SIDEBAR_SORTS = ['raw', 'id-asc', 'id-desc', 'pid-asc', 'pid-desc'];

/**
 * 侧栏 item 列表的排序。
 *
 * `mode` 取 `SIDEBAR_SORTS` 之一；非法值（含 `undefined`）按 `raw` 处理，永远不抛错。
 *
 * 三点约定：
 *   - **空值恒排最后**（不随升 / 降序翻转）：缺 `platformOriTradeId` 的 item
 *     不该因为选了降序就顶到最前面；
 *   - **稳定排序**：主键相同时保留入参里的相对顺序（ES2019 起 `Array#sort` 保证稳定），
 *     因此同一平台 Item Id 下多条 item 的顺序仍与数据一致；
 *   - **自然排序**（`numeric: true`）：`T-1-2` 排在 `T-1-10` 前面，不会按字典序错位。
 * 永远返回新数组，不改入参。
 */
export function sortSidebarItems(items, mode) {
  const list = Array.isArray(items) ? items.slice() : [];
  const m = String(mode == null ? 'raw' : mode);
  if (SIDEBAR_SORTS.indexOf(m) === -1 || m === 'raw') return list; // raw：保持原顺序
  const desc = /-desc$/.test(m);
  const base = m.replace(/-(asc|desc)$/, '');
  const keyOf = base === 'pid'
    ? function (it) { return it && it.platformOriTradeId ? String(it.platformOriTradeId) : ''; }
    : function (it) { return it && it.tradeId ? String(it.tradeId) : ''; };
  list.sort(function (a, b) {
    const ka = keyOf(a), kb = keyOf(b);
    // 空值排最后（缺失键的 item 不该顶到最前面，两个方向一致）
    if (!ka || !kb) return ka ? -1 : (kb ? 1 : 0);
    const c = ka.localeCompare(kb, undefined, { numeric: true });
    return desc ? -c : c;
  });
  return list;
}

/* ---------- 侧栏「复制结果集」：取某个标识字段的可粘贴值 ---------- */
// 只允许 item 上真实存在的稳定标识列（白名单，避免误复制派生的统计字段）。
export const COPYABLE_ITEM_FIELDS = ['tradeId', 'platformOriTradeId'];

/**
 * 从一批 item 里取出某个标识字段的值，供「复制当前结果集的 itemId / platformOriTradeId」使用。
 *
 *   - 顺序 = 入参顺序（即侧栏列表顺序：受侧栏「排序」下拉控制，默认数据文件原始顺序）；
 *   - 空值 / 非字符串 / 纯空白 → **跳过**并计入 `skipped`（不产出空行，避免粘贴出脏数据）；
 *   - `dedupe`（默认 **true**）按**首次出现顺序**去重：同一个 `platformOriTradeId` 可能对应多条 item；
 *   - 非白名单字段直接返回空结果（`field` 非法时不复制任何东西，而不是复制 `undefined`）。
 *
 * @param {Array} items 结果集（可为空数组 / null）
 * @param {string} field `tradeId` / `platformOriTradeId`
 * @param {{dedupe?: boolean}} [opts]
 * @returns {{values: string[], field: string, total: number, skipped: number, duplicates: number}}
 *   `total` = 入参条数；`duplicates` = 被去重掉的条数（不含被跳过的空值）。
 */
export function itemFieldValues(items, field, opts) {
  const key = String(field || '');
  const out = { values: [], field: key, total: 0, skipped: 0, duplicates: 0 };
  if (COPYABLE_ITEM_FIELDS.indexOf(key) === -1) return out;
  const list = Array.isArray(items) ? items : [];
  out.total = list.length;
  const dedupe = !(opts && opts.dedupe === false);
  const seen = new Set();
  list.forEach(function (it) {
    const raw = it && typeof it === 'object' ? it[key] : null;
    if (typeof raw !== 'string') { out.skipped++; return; }
    const v = raw.trim();
    if (!v) { out.skipped++; return; }
    if (dedupe) {
      if (seen.has(v)) { out.duplicates++; return; }
      seen.add(v);
    }
    out.values.push(v);
  });
  return out;
}

/* ---------- 全局搜索（跨 item） ---------- */
// opts.tagLabels：用户标签「原始值 → 当前语言显示标签」映射（可选）；传入后可用显示标签搜索。
// 口径：flatFields 已经只展开**启用渠道**（channels[].enabled），因此这里无需再做渠道过滤。
export function globalSearchPure(items, q, limit, opts) {
  const pq = parseSearchQuery(q);
  const matcher = makeMatcher(pq);
  const tagLabels = opts && opts.tagLabels;
  const results = [];
  if (!matcher) return results;
  items.forEach(function (it) {
    flatFields(it, tagLabels).forEach(function (r) {
      if (matchRow(r, pq, matcher)) {
        results.push({ itemId: it.tradeId, channel: r.channel, source: r.source, channelId: r.channelId, sourceId: r.sourceId, fieldId: r.id, field: r.field, userTag: r.userTag, snippet: r.eo + ' → ' + r.ao });
      }
    });
  });
  return results.slice(0, limit || 200);
}

/* ============================================================
 * 任务说明扩展内容（batch-meta.json 的 descriptionEx）
 * 契约见 docs/DATA_SCHEMA.md 6.3：
 *   { "contentType": "markDownTable", "plainContent": "| a | b |\n| --- | --- |\n| 1 | 2 |" }
 * 本段只提供「纯函数」：类型归一化 / Markdown 表格解析 / 最小内联格式 / 筛选 / 排序 / 分页。
 * 渲染器注册表在 public/app.js（DESC_EX_RENDERERS）：新增 contentType 时
 * 只需在此加解析纯函数（+单测）并在注册表登记渲染器，其它逻辑无需改动。
 * ============================================================ */

// 单条 descriptionEx 允许渲染的最大字符数（超出截断并提示，避免超长内容拖慢渲染）。
export const DESC_EX_MAX_CHARS = 65536;

// 默认（未声明）内容类型：按纯文本渲染。
export const DESC_EX_DEFAULT_TYPE = 'text';

// 最小内联格式支持：`code` / **bold** / *italic*（链接、图片、HTML 一律不解析）。
export function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// 归一化 descriptionEx：非对象 / plainContent 为空 -> null（视为「无扩展内容」）。
// contentType 大小写不敏感；缺省视为 text（纯文本回退，永不报错、永不空白）。
export function normalizeDescriptionEx(ex) {
  if (!ex || typeof ex !== 'object' || Array.isArray(ex)) return null;
  const raw = typeof ex.plainContent === 'string' ? ex.plainContent : '';
  if (!raw.trim()) return null;
  const type = typeof ex.contentType === 'string' ? ex.contentType.trim().toLowerCase() : '';
  let content = raw;
  let truncated = false;
  if (content.length > DESC_EX_MAX_CHARS) {
    content = content.slice(0, DESC_EX_MAX_CHARS);
    truncated = true;
  }
  return { contentType: type || DESC_EX_DEFAULT_TYPE, plainContent: content, truncated: truncated };
}

// 最小内联格式 -> HTML（先整体转义，再做白名单替换，不允许任何 HTML 直通）。
export function inlineMarkdown(text) {
  let s = escapeHtml(text);
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  return s;
}

// 去掉最小内联标记，得到可见文本（用于表格搜索/排序，避免匹配到 ` 与 * 本身）。
export function inlinePlainText(text) {
  return String(text == null ? '' : text).replace(/`/g, '').replace(/\*\*/g, '').replace(/\*/g, '');
}

// 拆一行表格：支持 `\|` 转义的竖线；首尾无转义的 `|` 视为边框被去掉。
function stripTrailingPipe(s) {
  if (!s.endsWith('|')) return s;
  let bs = 0;
  for (let k = s.length - 2; k >= 0 && s[k] === '\\'; k--) bs++;
  return bs % 2 === 1 ? s : s.slice(0, -1);
}

export function splitTableRow(line) {
  let s = String(line == null ? '' : line).trim();
  if (s.startsWith('|')) s = s.slice(1);
  s = stripTrailingPipe(s);
  const cells = [];
  let cur = '';
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (ch === '\\' && s[k + 1] === '|') { cur += '|'; k++; continue; }
    if (ch === '|') { cells.push(cur); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur);
  return cells.map(function (c) { return c.trim(); });
}

// 分隔行（| --- | :--- | ---: | ...）判定：仅用于识别「这是表格」。
// 表格渲染**统一左对齐**（含表头），因此不解析对齐标记（避免声明与实际渲染不一致）。
function isAlignRow(line) {
  const cells = splitTableRow(line);
  if (!cells.length) return false;
  return cells.every(function (c) { return /^:?-{1,}:?$/.test(c); });
}

function cell(raw) {
  return { raw: raw, text: inlinePlainText(raw) };
}

/**
 * 解析 Markdown 表格（GFM 子集：表头 + 分隔行 + 数据行；单元格统一左对齐）。
 * 返回 { header: [cell], rows: [[cell]], issues: [{kind, count}] }
 * issues.kind: noheader（无法识别为表格）/ ragged（行列数与表头不一致，已对齐）/ skipped（含 `|` 之外的行被忽略）
 */
export function parseMarkdownTable(md) {
  const issues = [];
  const lines = String(md == null ? '' : md).replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i >= lines.length || lines[i].indexOf('|') === -1) {
    return { header: [], rows: [], issues: [{ kind: 'noheader', count: 0 }] };
  }
  const headerLine = lines[i];
  let alignLine = '';
  let j = i + 1;
  while (j < lines.length && !lines[j].trim()) j++;
  if (j < lines.length) alignLine = lines[j];
  if (!alignLine || !isAlignRow(alignLine)) {
    return { header: [], rows: [], issues: [{ kind: 'noheader', count: 0 }] };
  }

  const header = splitTableRow(headerLine).map(cell);
  const rows = [];
  let ragged = 0;
  let skipped = 0;
  for (let k = j + 1; k < lines.length; k++) {
    const line = lines[k];
    if (!line.trim()) break;                       // 空行视为表格结束
    if (line.indexOf('|') === -1) { skipped++; continue; }
    const cells = splitTableRow(line);
    if (cells.length !== header.length) ragged++;
    const row = [];
    for (let c = 0; c < header.length; c++) row.push(cell(cells[c] == null ? '' : cells[c]));
    rows.push(row);
  }
  if (ragged) issues.push({ kind: 'ragged', count: ragged });
  if (skipped) issues.push({ kind: 'skipped', count: skipped });
  return { header: header, rows: rows, issues: issues };
}

// 表格筛选（表头字段搜索）：`filters[k]` 为该列的自由输入，列之间为 AND 关系；
// 大小写不敏感，空串/未提供表示不限制该列。全部为空时返回原数组。
export function filterTableRows(rows, filters) {
  const list = Array.isArray(filters) ? filters.map(function (f) { return String(f == null ? '' : f).trim().toLowerCase(); }) : [];
  const active = list.some(function (q) { return q !== ''; });
  if (!active) return rows;
  return rows.filter(function (r) {
    for (let k = 0; k < list.length; k++) {
      const q = list[k];
      if (!q) continue;
      const cell = r[k];
      if (!cell || String(cell.text || '').toLowerCase().indexOf(q) === -1) return false;
    }
    return true;
  });
}

// 表格排序：数字列按数值，其它按本地化字符串；空值恒排在后。
// col < 0 表示「原序」（不排序）。
export function sortTableRows(rows, col, dir) {
  if (!(col >= 0)) return rows;
  const d = dir === -1 ? -1 : 1;
  const num = function (c) {
    const s = String(c.text || '').replace(/,/g, '');
    return s !== '' && !isNaN(Number(s)) ? Number(s) : null;
  };
  const idx = col;
  const out = rows.slice();
  out.sort(function (ra, rb) {
    const a = ra[idx] || { text: '' };
    const b = rb[idx] || { text: '' };
    const ea = String(a.text || '') === '';
    const eb = String(b.text || '') === '';
    if (ea && eb) return 0;
    if (ea) return 1;                              // 空值恒排在后（不随方向翻转）
    if (eb) return -1;
    const na = num(a), nb = num(b);
    if (na != null && nb != null) return (na - nb) * d;
    return String(a.text).localeCompare(String(b.text)) * d;
  });
  return out;
}

// 三态排序循环（与主列表 / descriptionEx 同样的交互）：
// 同一列：升序(1) → 降序(-1) → 原序(col=-1)；点击另一列：从升序开始。
export function cycleSort(sort, col) {
  const s = sort || { col: -1, dir: 1 };
  if (s.col === col) return s.dir === 1 ? { col: col, dir: -1 } : { col: -1, dir: 1 };
  return { col: col, dir: 1 };
}

// 「空值」筛选哨兵：exact 模式下用它匹配文本为空单元格（界面下拉框里的「空值」选项）。
export const FILTER_EMPTY = '__empty__';

// 按列规则过滤（列间 AND）：rules = [{ col, mode, value }]
//   mode 'exact'    — 单元格文本与 value 完全相等（大小写不敏感；value 为 FILTER_EMPTY 时匹配空单元格）
//   mode 'contains' — 单元格文本包含 value（大小写不敏感）
// value 为空串 / null 表示该列不限制；无有效规则时返回原数组。
export function filterRowsByRules(rows, rules) {
  const active = (rules || []).filter(function (r) { return r && r.value != null && r.value !== ''; });
  if (!active.length) return rows || [];
  return (rows || []).filter(function (row) {
    for (let i = 0; i < active.length; i++) {
      const rule = active[i];
      const cell = row[rule.col];
      const text = String((cell && cell.text) || '');
      if (rule.mode === 'exact') {
        if (rule.value === FILTER_EMPTY) { if (text !== '') return false; continue; }
        if (text.toLowerCase() !== String(rule.value).toLowerCase()) return false;
      } else if (text.toLowerCase().indexOf(String(rule.value).toLowerCase()) === -1) {
        return false;
      }
    }
    return true;
  });
}

// 分页：页码从 1 开始，越界自动收敛到合法范围。
export function paginateRows(rows, page, size) {
  const per = Math.max(1, Math.floor(size) || 1);
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / per));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const start = (p - 1) * per;
  return { page: p, pages: pages, slice: rows.slice(start, start + per), total: total };
}

// 表格工具（列排序 + 表头字段筛选）的最大页数阈值：总页数 ≤ 该值时不展示（保持纯描述 / 列表简洁）。
// 目前被 descriptionEx 表格与「管理忽略配置」列表共用。
export const DESC_EX_TOOLS_MAX_PAGES = 3;

// 列宽（px）拟合：按各列「最大内容宽度 + 左右内边距」定宽，并限制在 [min, max] 区间。
// 配合 table-layout: fixed 使用，保证分页切换时表格宽度固定（不因当前页内容而变化）。
export function fitColWidths(textWidths, opts) {
  const o = opts || {};
  const padFirst = typeof o.padFirst === 'number' ? o.padFirst : 20;
  const padMid = typeof o.padMid === 'number' ? o.padMid : 20;
  const padLast = typeof o.padLast === 'number' ? o.padLast : 20;
  const min = typeof o.min === 'number' ? o.min : 56;
  const max = (typeof o.max === 'number' && o.max > 0) ? o.max : 360;
  const list = Array.isArray(textWidths) ? textWidths : [];
  const last = list.length - 1;
  return list.map(function (w, i) {
    const pad = i === 0 ? padFirst : (i === last ? padLast : padMid);
    const raw = Math.ceil((typeof w === 'number' && isFinite(w) ? w : 0) + pad);
    return Math.min(max, Math.max(min, raw));
  });
}

// 竖向页码控件最多展示的页码项数（含首/末页与省略号），超出则用 null 表示省略号。
export const DESC_EX_PAGER_MAX_ITEMS = 7;

// 页码序列（用于竖向页码控件）：页码少时全列，多时窗口化 —— [1, …, p-1, p, p+1, …, n]，null 为省略号。
// 预留「首页 + 末页 + 2 个省略号」共 4 个位置，中间的连续页码窗口宽度为 limit - 4。
export function pageItems(page, pages, max) {
  const n = Math.max(1, Math.floor(pages) || 1);
  const cur = Math.min(Math.max(1, Math.floor(page) || 1), n);
  const limit = (typeof max === 'number' && max > 0) ? Math.floor(max) : DESC_EX_PAGER_MAX_ITEMS;
  if (n <= limit) {
    const all = [];
    for (let i = 1; i <= n; i++) all.push(i);
    return all;
  }
  const span = Math.max(1, limit - 4);
  const start = Math.min(Math.max(2, cur - Math.floor(span / 2)), n - 1 - span + 1);
  const end = start + span - 1;
  const out = [1];
  if (start > 2) out.push(null);
  for (let i = start; i <= end; i++) out.push(i);
  if (end < n - 1) out.push(null);
  out.push(n);
  return out;
}

// 是否展示表格工具（列排序 + 表头字段筛选）：仅当「总页数」超过阈值时展示。
export function descExToolsVisible(rowCount, pageSize, maxPages) {
  const per = Math.max(1, Math.floor(pageSize) || 1);
  const rows = Math.max(0, Math.floor(rowCount) || 0);
  const limit = (typeof maxPages === 'number' && maxPages > 0) ? Math.floor(maxPages) : DESC_EX_TOOLS_MAX_PAGES;
  return Math.ceil(rows / per) > limit;
}

/* ---------- 「新报告验证」配置里的多语言文案 ----------
 * task-config.json / task-config-prod.json 里的文字字段（label / desc / text / placeholder……）
 * 可以写成 `"i18n:<key>"`，键定义在 public/task-i18n.json；字面量照旧直接显示。
 * 解析放在浏览器侧：服务端下发的仍是原始值，切语言不用重新请求配置。
 * 缺键时退回**键名本身**（而不是把 `i18n:` 前缀漏给用户），方便一眼看出漏配。
 * ------------------------------------------------------------------ */
export const TASK_I18N_PREFIX = 'i18n:';

export function localizeTaskConfig(cfg, lookup) {
  const fn = typeof lookup === 'function' ? lookup : function (k) { return (lookup || {})[k]; };
  const walk = function (v) {
    if (typeof v === 'string') {
      if (v.indexOf(TASK_I18N_PREFIX) !== 0) return v;
      const key = v.slice(TASK_I18N_PREFIX.length).trim();
      if (!key) return '';
      const hit = fn(key);
      return typeof hit === 'string' && hit ? hit : key;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out = {};
      Object.keys(v).forEach(function (k) { out[k] = walk(v[k]); });
      return out;
    }
    return v;
  };
  return walk(cfg);
}

/* ---------- 多批次合并统计（纯函数：批次排序 / 合并去重 / 预检） ----------
 * 目标：把多个批次的数据合并成一份可统计的数据集，并在统计 / 导出前做逐项预检。
 * 本段全部是纯函数（不碰 DOM / fetch / localStorage），由 app.js 调用，由 node --test 覆盖。
 *
 * 维度（dimension）——重复判定键随之变化：
 *   'items'     → 按 Item Id 统计：判定键 = `tradeId`；
 *   'platforms' → 按 Item Id(平台) 统计：判定键 = `platformOriTradeId`
 *                 （缺失时回退自己的 `tradeId`，与现有「没有平台 Trade Id 的 item 自成一组」口径一致）。
 * 批次顺序（canonical）：`executedAt` 升序（缺失回退 `date`）→ 同值按 `batchId` 升序。
 *   合并 items 的顺序与「早 / 晚优先」去重都以它为准，保证结果确定。
 * ------------------------------------------------------------------ */

export const MULTI_BATCH_DIMENSIONS = ['items', 'platforms'];
export const MULTI_BATCH_DUP_STRATEGIES = ['none', 'newest', 'oldest'];
export const MULTI_BATCH_LIMIT_DEFAULTS = { maxBatches: 20, maxItems: 5000 };
// 预检里「摘要」展示的样本条数（完整数组不往下发，避免把上千条塞进 findings）
export const MULTI_BATCH_PREVIEW = 3;

function mbTrim(v) { return v == null ? '' : String(v).trim(); }
function mbLimit(v, fallback) {
  const n = Number(v);
  return (Number.isFinite(n) && n > 0) ? Math.floor(n) : fallback;
}

/** 批次排序（不改入参）：`executedAt` → `date` → `batchId`，升序。 */
export function sortBatchesForMultiBatch(batches) {
  const keyOf = function (b) {
    const x = b || {};
    return [mbTrim(x.executedAt) || mbTrim(x.date), mbTrim(x.batchId)];
  };
  return (Array.isArray(batches) ? batches.slice() : []).sort(function (a, b) {
    const ka = keyOf(a), kb = keyOf(b);
    if (ka[0] !== kb[0]) return ka[0] < kb[0] ? -1 : 1;
    return ka[1] < kb[1] ? -1 : (ka[1] > kb[1] ? 1 : 0);
  });
}

/**
 * 重复 Item 判定键（按统计维度）。
 * 没有可用键（缺 `tradeId`）时返回 `''`：这类 item 属于数据错误（由预检的 `dataErrors` 报），不参与去重。
 */
export function multiBatchDupKey(item, dimension) {
  const it = item || {};
  const tid = mbTrim(it.tradeId);
  if (dimension === 'platforms') {
    const pid = mbTrim(it.platformOriTradeId);
    return pid || tid;
  }
  return tid;
}

/**
 * 合并多个批次的数据集（不修改入参；给每个 item / skippedItem 浅拷贝后打 `__batchId`）。
 *
 * - `datasets` 必须已按 canonical 顺序传入（见 {@link sortBatchesForMultiBatch}）；
 * - 只有「同一判定键出现在 **≥2 个批次**」才算重复 Item；**同批次内**的同键重复不在这里处理
 *   （那是批次内数据错误，由预检的 `dataErrors` 阻断）；
 * - `dupStrategy: 'newest'` 保留 canonical 顺序里**最后**一个批次的条目，`'oldest'` 保留**最前**一个的；
 *   `'none'` 不去重（但重复组仍会统计出来，供预检提示「必须勾选其一」）；
 * - 去重是整条 item 丢弃（不是字段级合并）。
 *
 * @param {Array<{batchId:string, items:Array, skippedItems?:Array}>} datasets
 * @param {{dimension?:string, dupStrategy?:string}} [opts]
 * @returns {{dimension:string, strategy:string, items:Array, skippedItems:Array,
 *   duplicates:Array<{key:string, items:number, batchIds:string[], keptBatchId:string, dropped:number}>,
 *   duplicateCount:number, byBatch:Array<{batchId:string, total:number, kept:number, dropped:number}>}}
 */
export function mergeBatchDatasets(datasets, opts) {
  const o = opts || {};
  const dimension = MULTI_BATCH_DIMENSIONS.indexOf(o.dimension) !== -1 ? o.dimension : 'items';
  const strategy = MULTI_BATCH_DUP_STRATEGIES.indexOf(o.dupStrategy) !== -1 ? o.dupStrategy : 'none';
  const list = (Array.isArray(datasets) ? datasets : []).filter(Boolean);

  const tagged = [];   // 全部 item（已打 __batchId，按 datasets 顺序）
  const skipped = [];
  const byBatch = [];
  list.forEach(function (ds) {
    const bid = mbTrim(ds.batchId);
    const items = Array.isArray(ds.items) ? ds.items : [];
    items.forEach(function (it) {
      if (!it || typeof it !== 'object') return;
      const copy = Object.assign({}, it);
      copy.__batchId = bid;
      tagged.push(copy);
    });
    (Array.isArray(ds.skippedItems) ? ds.skippedItems : []).forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      const copy = Object.assign({}, s);
      copy.__batchId = bid;
      skipped.push(copy);
    });
    byBatch.push({ batchId: bid, total: items.length, kept: 0, dropped: 0 });
  });

  // 按判定键分组：只要组内出现 ≥2 个批次就是「重复 Item」
  const groups = new Map();
  tagged.forEach(function (it, idx) {
    const key = multiBatchDupKey(it, dimension);
    if (!key) return;
    const bid = it.__batchId || '';
    let g = groups.get(key);
    if (!g) { g = { key: key, idxs: [], batchIds: [], total: 0 }; groups.set(key, g); }
    g.idxs.push(idx);
    g.total++;
    if (g.batchIds.indexOf(bid) === -1) g.batchIds.push(bid);
  });

  const dropSet = new Set();
  const duplicates = [];
  groups.forEach(function (g) {
    if (g.batchIds.length < 2) return;
    // batchIds 按 datasets（canonical）顺序收集：oldest = 第一个批次，newest = 最后一个
    const keepBatch = strategy === 'oldest' ? g.batchIds[0]
      : (strategy === 'newest' ? g.batchIds[g.batchIds.length - 1] : '');
    let dropped = 0;
    if (strategy !== 'none') {
      g.idxs.forEach(function (idx) {
        if ((tagged[idx].__batchId || '') !== keepBatch) { dropSet.add(idx); dropped++; }
      });
    }
    duplicates.push({ key: g.key, items: g.total, batchIds: g.batchIds.slice(), keptBatchId: keepBatch, dropped: dropped });
  });
  duplicates.sort(function (a, b) { return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0); });

  const kept = [];
  tagged.forEach(function (it, idx) { if (!dropSet.has(idx)) kept.push(it); });
  const stat = new Map();
  byBatch.forEach(function (b) { stat.set(b.batchId, b); });
  tagged.forEach(function (it, idx) {
    const b = stat.get(it.__batchId || '');
    if (!b) return;
    if (dropSet.has(idx)) b.dropped++; else b.kept++;
  });

  let duplicateCount = 0;
  duplicates.forEach(function (d) { duplicateCount += d.dropped; });

  return {
    dimension: dimension,
    strategy: strategy,
    items: kept,
    skippedItems: skipped,
    duplicates: duplicates,
    duplicateCount: duplicateCount,
    byBatch: byBatch,
  };
}

/**
 * 多批次**预检**（统计 / 导出的唯一门槛）：返回逐项结论，`ok` 为 `true` 才允许开始统计 / 导出。
 *
 * 级别：`block`（红，阻断）、`warn`（黄，提示但可继续）、`info`（蓝，说明）。
 * 输出按级别（block → warn → info）稳定排序，同级保持规则顺序。
 *
 * 已确认规则（2026-12）：
 *   - 多兼容版本共存（`mixedVersions`）→ warn，不阻断；
 *   - 多文件批次 item 文件未加载（`itemFilesUnloaded`）→ **block**；
 *   - 忽略配置加载失败（`ignoreConfigMissing`）→ warn，不阻断；
 *   - 批次缺少 `reportEnv`（`batchNoEnv`）→ 视为一种错误，**block**；
 *   - 重复 Item 判定键随统计维度变化（见 {@link multiBatchDupKey}）。
 *
 * @param {object} input
 *   selectedIds: string[]            已选批次 id（**必须按 canonical 顺序**，见 sortBatchesForMultiBatch）
 *   indexById: object                batchId → 批次索引条目（缺失 = 批次已不存在）
 *   compatibleApiVersions: number[]  兼容的 formatVersion 列表
 *   options: { allowCrossEnv, dupStrategy, dimension }
 *   datasets: { [batchId]: { items, skippedItems } }   已加载的数据集
 *   loadErrors: { [batchId]: string }                  批次数据加载失败的原因
 *   ignoreMissing: { [batchId]: true }                 该批次的忽略配置加载失败
 *   limits: { maxBatches, maxItems }
 * @returns {{ok:boolean, findings:Array, blockers:Array, warnings:Array, infos:Array,
 *   merged:object|null, dimension:string, dupStrategy:string, limits:object}}
 */
export function multiBatchPrecheck(input) {
  const I = input || {};
  const selectedIds = [];
  (Array.isArray(I.selectedIds) ? I.selectedIds : []).forEach(function (id) {
    const s = mbTrim(id);
    if (s && selectedIds.indexOf(s) === -1) selectedIds.push(s);
  });
  const indexById = (I.indexById && typeof I.indexById === 'object') ? I.indexById : {};
  const opts = (I.options && typeof I.options === 'object') ? I.options : {};
  const allowCrossEnv = opts.allowCrossEnv === true;
  const dupStrategy = MULTI_BATCH_DUP_STRATEGIES.indexOf(opts.dupStrategy) !== -1 ? opts.dupStrategy : 'none';
  const dimension = MULTI_BATCH_DIMENSIONS.indexOf(opts.dimension) !== -1 ? opts.dimension : 'items';
  const compat = (Array.isArray(I.compatibleApiVersions) && I.compatibleApiVersions.length)
    ? I.compatibleApiVersions
    : DEFAULT_COMPATIBLE_API_VERSIONS;
  const limitsRaw = (I.limits && typeof I.limits === 'object') ? I.limits : {};
  const limits = {
    maxBatches: mbLimit(limitsRaw.maxBatches, MULTI_BATCH_LIMIT_DEFAULTS.maxBatches),
    maxItems: mbLimit(limitsRaw.maxItems, MULTI_BATCH_LIMIT_DEFAULTS.maxItems),
  };
  const datasets = (I.datasets && typeof I.datasets === 'object') ? I.datasets : {};
  const loadErrors = (I.loadErrors && typeof I.loadErrors === 'object') ? I.loadErrors : {};
  const ignoreMissing = (I.ignoreMissing && typeof I.ignoreMissing === 'object') ? I.ignoreMissing : {};

  const findings = [];
  const add = function (code, level, params, batchIds) {
    findings.push({ code: code, level: level, params: params || {}, batchIds: Array.isArray(batchIds) ? batchIds.slice() : [] });
  };
  const uniqPush = function (arr, v) { if (v !== '' && arr.indexOf(v) === -1) arr.push(v); };

  // ① 选择数量
  if (selectedIds.length < 2) add('noSelection', 'block', { n: selectedIds.length });
  if (selectedIds.length > limits.maxBatches) add('tooManyBatches', 'block', { n: selectedIds.length, max: limits.maxBatches });

  // ② 批次存在 / 未删除 / 版本兼容 / 环境已标注
  const missing = [];
  const deleted = [];
  const incompat = [];
  const noEnv = [];
  const present = [];   // [{ id, batch }]（存在索引里的）
  selectedIds.forEach(function (id) {
    const b = indexById[id];
    if (!b || typeof b !== 'object') { missing.push(id); return; }
    present.push({ id: id, batch: b });
    if (b.deleted === true) { deleted.push(id); return; }
    if (!apiVersionSupported(b.formatVersion, compat)) {
      const v = (b.formatVersion === undefined || b.formatVersion === null || b.formatVersion === '')
        ? DEFAULT_API_VERSION : Number(b.formatVersion);
      incompat.push({ batchId: id, version: v });
    }
    if (mbTrim(b.reportEnv) === '') noEnv.push(id);
  });
  if (missing.length) add('batchMissing', 'block', { count: missing.length }, missing);
  if (deleted.length) add('batchDeleted', 'block', { count: deleted.length }, deleted);
  if (incompat.length) add('batchIncompat', 'block', { count: incompat.length, detail: incompat }, incompat.map(function (x) { return x.batchId; }));
  if (noEnv.length) add('batchNoEnv', 'block', { count: noEnv.length }, noEnv);

  // ③ 多个兼容版本共存 → 警告（不阻断）
  const versionGroups = [];
  present.forEach(function (e) {
    if (e.batch.deleted === true) return;
    const raw = e.batch.formatVersion;
    const v = (raw === undefined || raw === null || raw === '') ? DEFAULT_API_VERSION : Number(raw);
    let g = versionGroups.find(function (x) { return x.version === v; });
    if (!g) { g = { version: v, count: 0, batchIds: [] }; versionGroups.push(g); }
    g.count++;
    g.batchIds.push(e.id);
  });
  if (versionGroups.length > 1) {
    add('mixedVersions', 'warn', {
      count: versionGroups.length,
      versions: versionGroups.map(function (g) { return g.version; }).sort(function (a, b) { return a - b; }),
      detail: versionGroups.map(function (g) { return { version: g.version, count: g.count, batchIds: g.batchIds.slice() }; }),
    }, versionGroups.reduce(function (acc, g) { g.batchIds.forEach(function (id) { uniqPush(acc, id); }); return acc; }, []));
  }

  // ④ 跨环境（未允许 → 阻断；已允许 → 说明）
  const envGroups = [];
  present.forEach(function (e) {
    if (e.batch.deleted === true) return;
    const env = mbTrim(e.batch.reportEnv);
    if (!env) return;
    let g = envGroups.find(function (x) { return x.env === env; });
    if (!g) { g = { env: env, count: 0, batchIds: [] }; envGroups.push(g); }
    g.count++;
    g.batchIds.push(e.id);
  });
  if (envGroups.length > 1) {
    const allIds = envGroups.reduce(function (acc, g) { g.batchIds.forEach(function (id) { uniqPush(acc, id); }); return acc; }, []);
    if (!allowCrossEnv) {
      add('crossEnv', 'block', {
        count: envGroups.length,
        envs: envGroups.map(function (g) { return g.env; }),
        detail: envGroups.map(function (g) { return { env: g.env, count: g.count, batchIds: g.batchIds.slice() }; }),
      }, allIds);
    } else {
      add('crossEnvAllowed', 'info', { count: envGroups.length, envs: envGroups.map(function (g) { return g.env; }) }, allIds);
    }
  }

  // ⑤ 加载情况：加载失败 / 尚未加载
  // 已删除 / 版本不兼容的批次已经单独阻断（且不会被加载），这里不再重复报「未加载」。
  const failed = [];
  const notLoaded = [];
  const loadedList = [];
  present.forEach(function (e) {
    if (e.batch.deleted === true) return;
    if (!apiVersionSupported(e.batch.formatVersion, compat)) return;
    if (loadErrors[e.id]) { failed.push({ batchId: e.id, error: String(loadErrors[e.id]) }); return; }
    const ds = datasets[e.id];
    if (!ds || typeof ds !== 'object') { notLoaded.push(e.id); return; }
    loadedList.push({
      batchId: e.id,
      items: Array.isArray(ds.items) ? ds.items : [],
      skippedItems: Array.isArray(ds.skippedItems) ? ds.skippedItems : [],
    });
  });
  if (failed.length) add('batchLoadFailed', 'block', { count: failed.length, detail: failed }, failed.map(function (x) { return x.batchId; }));
  if (notLoaded.length) add('batchNotLoaded', 'block', { count: notLoaded.length }, notLoaded);

  // ⑥ 多文件批次 item 文件未加载（channels 不是数组）→ 阻断（统计会少算）
  const unloadedByBatch = [];
  let unloadedTotal = 0;
  loadedList.forEach(function (ds) {
    let n = 0;
    ds.items.forEach(function (it) { if (it && !Array.isArray(it.channels)) n++; });
    if (n) { unloadedByBatch.push({ batchId: ds.batchId, n: n }); unloadedTotal += n; }
  });
  if (unloadedTotal) {
    add('itemFilesUnloaded', 'block', { count: unloadedTotal, detail: unloadedByBatch }, unloadedByBatch.map(function (x) { return x.batchId; }));
  }

  // ⑦ 忽略配置加载失败 → 警告（不阻断）
  const ignoreBad = present.filter(function (e) { return e.batch.deleted !== true && !!ignoreMissing[e.id]; }).map(function (e) { return e.id; });
  if (ignoreBad.length) add('ignoreConfigMissing', 'warn', { count: ignoreBad.length }, ignoreBad);

  // ⑧ 合并 + 去重
  const merged = mergeBatchDatasets(loadedList, { dimension: dimension, dupStrategy: dupStrategy });

  if (merged.items.length > limits.maxItems) {
    add('tooManyItems', 'block', { n: merged.items.length, max: limits.maxItems });
  }

  // ⑨ 重复 Item：未选策略 → 阻断；已选策略且去重了 → 说明；没重复但选了策略 → 说明
  const dupGroups = merged.duplicates;
  const dupItems = dupGroups.reduce(function (s, g) { return s + g.items; }, 0);
  const dupBatchIds = dupGroups.reduce(function (acc, g) { g.batchIds.forEach(function (id) { uniqPush(acc, id); }); return acc; }, []);
  const dupSamples = dupGroups.slice(0, MULTI_BATCH_PREVIEW).map(function (g) { return g.key; });
  if (dupGroups.length) {
    if (dupStrategy === 'none') {
      add('dupItems', 'block', { count: dupGroups.length, items: dupItems, samples: dupSamples }, dupBatchIds);
    } else {
      add('dupResolved', 'info', {
        count: merged.duplicateCount, groups: dupGroups.length, items: dupItems,
        strategy: dupStrategy, samples: dupSamples,
      }, dupBatchIds);
    }
  } else if (dupStrategy !== 'none') {
    add('dupStrategyIdle', 'info', { strategy: dupStrategy });
  }

  // ⑩ 数据错误（沿用现有预校验；已按批次身份，跨批次同 id 不算重复）
  const decl = healthDataConflicts(merged.items);
  if (decl.badIds.length || decl.badNames.length || decl.dupIds.length) {
    const ids = [];
    decl.dupIds.forEach(function (d) { uniqPush(ids, mbTrim(d.bid)); });
    const samples = {
      badIds: decl.badIds.slice(0, MULTI_BATCH_PREVIEW),
      badNames: decl.badNames.slice(0, MULTI_BATCH_PREVIEW),
      dupIds: decl.dupIds.slice(0, MULTI_BATCH_PREVIEW),
    };
    add('dataErrors', 'block', {
      badIds: decl.badIds.length, badNames: decl.badNames.length, dupIds: decl.dupIds.length, samples: samples,
    }, ids);
  }
  const msgRefs = messageChannelConflicts(merged.items);
  if (msgRefs.length) {
    add('msgRefErrors', 'block', { count: msgRefs.length, samples: msgRefs.slice(0, MULTI_BATCH_PREVIEW) });
  }
  const pidConf = platformGroupConflicts(merged.items);
  if (pidConf.length) {
    // 与单批次一致：平台属性冲突只在「按 Item Id(平台) 统计」时阻断，其它维度仅警告
    add('platformConflicts', dimension === 'platforms' ? 'block' : 'warn', {
      count: pidConf.length, samples: pidConf.slice(0, MULTI_BATCH_PREVIEW),
    });
  }

  // ⑪ 跨批次相同平台 Trade Id（`items` 维度下说明「不合并分组」）
  if (dimension === 'items') {
    const pidMap = new Map();
    merged.items.forEach(function (it) {
      const pid = mbTrim(it.platformOriTradeId);
      if (!pid) return;
      const bid = mbTrim(it.__batchId);
      let g = pidMap.get(pid);
      if (!g) { g = { pid: pid, batchIds: [] }; pidMap.set(pid, g); }
      if (g.batchIds.indexOf(bid) === -1) g.batchIds.push(bid);
    });
    const cross = Array.from(pidMap.values()).filter(function (g) { return g.batchIds.length > 1; });
    if (cross.length) {
      add('platformPidAcrossBatches', 'info', {
        count: cross.length,
        samples: cross.slice(0, MULTI_BATCH_PREVIEW).map(function (g) { return g.pid; }),
      });
    }
  }

  // ⑫ 未比较 Item（说明）
  if (merged.skippedItems.length) add('skippedItems', 'info', { count: merged.skippedItems.length });

  // ⑬ 合并后没有任何 item
  if (loadedList.length && merged.items.length === 0) add('noItems', 'block', {});

  const rank = { block: 0, warn: 1, info: 2 };
  const ordered = findings
    .map(function (f, i) { return { f: f, i: i }; })
    .sort(function (a, b) { return (rank[a.f.level] - rank[b.f.level]) || (a.i - b.i); })
    .map(function (x) { return x.f; });
  const blockers = ordered.filter(function (f) { return f.level === 'block'; });
  const warnings = ordered.filter(function (f) { return f.level === 'warn'; });
  const infos = ordered.filter(function (f) { return f.level === 'info'; });

  return {
    ok: blockers.length === 0,
    findings: ordered,
    blockers: blockers,
    warnings: warnings,
    infos: infos,
    merged: merged,
    dimension: dimension,
    dupStrategy: dupStrategy,
    limits: limits,
  };
}
