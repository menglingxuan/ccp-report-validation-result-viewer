
    /* ============================================================
     * 数据模型说明
     * item (tradeId) -> 报告渠道 (HKTR/JSFA/CFTC)
     *   -> 来源渠道 (A/B, 各有一套字段映射)
     *     -> 字段比较结果 { id, ctxs, cmpLeft, cmpRight, cvtLeft, cvtRight, vdt, result, remarks, resultText, resultAlert, resultDetails, prints, logs }
     *        （prints 保留待用；logs 为该字段关联的日志行，与 item.logs 中 scope="field" 的行同构）
     * item 级别: ctxDtls / warnings[] / errors[] / uncompared[] / logs[]
     *        （ctxDtls 盘上为 [{ id, hits }]（v4 新形态）或 { <ctxKey>: { hits } }（旧形态，仍可读），
     *         名称 / 定义在顶层 $root.usedCtxKeyDefs，加载时 hydrate 补回并统一为**数组**；
     *         同一个 dataset 里 ctxKey 名允许重复（id 不同），因此一律按 **id** 引用 / 解析；
     *         规则对象用 ctxRaw（命中 ctxKey 原始表达式）+ metaCtxs（ctxKey id 引用））；
     *        （logs 行 { scope, channelId, sourceId, field, text }：渠道 / 来源渠道只存 id，
     *         名称由加载时的 hydrateItem() 按 id 从顶层声明表补回（展示与筛选仍按名称）；
     *         field 仅 scope="field" 时有值，且此时 channelId / sourceId 均非空 —— 字段定位锚点据此建立；
     *         日志文本只是展示内容，**代码逻辑不得解析它**）
     * 字段注册表在顶层 reportChannelDefs[].fieldDefs（report channel 级别，加载时补回 item.channels[].fields）
     * ============================================================ */

    import {
      parseSearchQuery, makeMatcher, matchRow,
      specialValueMatch, sortValue, flatFields, diffSegments,
      groupedToFlat, normalizeIgnoreConfig, msgIgnoreKey, flatToGrouped, parseIgnoreImport, applyIgnoreImport,
      listIgnoreEntries, countIgnoredByKey, removeIgnoreKeys,
      // 健康总览：整批计算 + 分块合并（大数据时按块回报进度 / 主线程分块让步）。
      computeHealthPure, mergeHealthResults, HEALTH_CHUNK_SIZE, globalSearchPure, rateLabel, ratePct, rateText2,
      // 多批次（合并统计 / 合并导出）：批次排序、合并去重、预检（纯函数）。
      sortBatchesForMultiBatch, mergeBatchDatasets, multiBatchPrecheck,
      MULTI_BATCH_LIMIT_DEFAULTS, MULTI_BATCH_DUP_STRATEGIES,
      // 「Item 详细列表 2」：按平台 Trade ID 合并同一组 items 的统计
      healthGroupsPure,
      // 「按平台 TradeId 统计」的前置校验：同一平台 Trade ID 下 platform / 产品分类 / 产品必须一致
      platformGroupConflicts,
      // 数据错误校验：错误 / 警告消息引用了 item 里不存在的渠道（改名 / 旧数据 / id 写成字符串）
      messageChannelConflicts,
      // 数据错误预校验：item 没有稳定标识 / 渠道、来源渠道名称为空（以前靠兜底，数字会对不上）
      healthDataConflicts,
      normalizeDescriptionEx, parseMarkdownTable, inlineMarkdown, filterTableRows, sortTableRows, paginateRows, cycleSort,
      filterRowsByRules, FILTER_EMPTY,
      descExToolsVisible, pageItems, fitColWidths,
      normalizeItemSummary,
      // 侧栏「复制结果集」：取 itemId（tradeId）/ platformOriTradeId 的可粘贴值（去重 + 跳过空值）。
      itemFieldValues,
      // 侧栏列表排序（原始顺序 / Item Id / Item Id(平台)）的纯函数。
      sortSidebarItems, SIDEBAR_SORTS,
      logFieldKey, logAnchorId, isFieldLogLine,
      // 启用口径（channels[].enabled）与 id 引用解析统一由 core.js 提供，app.js 内不再自行判定。
      enabledChannelsOf, itemStatsPure, refChannelId, refSourceId,
      // 锁定过滤的可应用性判定（渠道 / 来源渠道是否存在于给定 item）。
      scopeFilterDrops,
      // API（数据契约）版本：默认值集中在 core.js，可加载白名单来自 config.json 的 compatibleApiVersions。
      DEFAULT_API_VERSION, DEFAULT_COMPATIBLE_API_VERSIONS,
      normalizeCompatibleApiVersions, apiVersionSupported, favoriteStateOf,
      // dock 方块的单一角标判定（新增 > 置顶 > 收藏 > 版本不兼容）。
      dockBadgeOf,
      // 批次「按标签筛选」：多选（任一 / 全部）判定 + 标签候选与计数。
      batchTagMatch, batchTagFacets,
      // 顶层登记表（channels / sources）：加载时把定义补回 item，渲染 / 搜索 / 忽略配置仍按名称工作。
      registriesOf, hydrateDataset, hydrateItem,
      // item.ctxDtls 的形状归一（数组 / 旧对象两种形态）——ctxKey 一律按 id 解析。
      ctxEntriesOf,
    } from './core.js';
    // 验证任务向导（New Validation）：独立模块，自己的样式与配置（task-config.json）
    import { openTaskWizard } from './task-wizard.js';

    const TYPE_META = {
      platformAssertion: { label: '平台断言', cls: 'tp-platform' },
      productAssertion:  { label: '产品断言', cls: 'tp-product' },
      contextAssertion:  { label: '上下文断言', cls: 'tp-context' },
    };

    // dock 方块角标的 HTML（分支键与 core.js 的 dockBadgeOf() 返回值一致）。
    // 角标是纯装饰：aria-hidden + pointer-events: none，状态由方块 aria-label 承载。
    //   新增 = 红色实心圆点；置顶 = 实心菱形；收藏 = 金色 ★；不兼容 = 橙色实心圆点。
    function dockBadgeHTML(badge) {
      if (badge === 'new') return '<span class="bd-new-dot" aria-hidden="true"></span>';
      if (badge === 'pin') return '<span class="bd-pin-dot" aria-hidden="true"></span>';
      if (badge === 'fav') return '<span class="bd-fav-star" aria-hidden="true">★</span>';
      if (badge === 'incompat') return '<span class="bd-incompat-dot" aria-hidden="true"></span>';
      return '';
    }

    const ERROR_TYPE_META = {
      xpathError:      { label: 'errXpath',      cls: 'er-xpath' },
      conversionError: { label: 'errConversion', cls: 'er-conversion' },
      mappingError:    { label: 'errMapping',    cls: 'er-mapping' },
      runtimeError:    { label: 'errRuntime',    cls: 'er-runtime' },
      bufferError:     { label: 'errBuffer',     cls: 'er-buffer' },
    };

    const CHANNELS = [
      { name: 'HKTR', desc: '香港交易资料储存库', format: 'xml' },
      { name: 'JSFA', desc: '日本金融厅', format: 'xml' },
      { name: 'CFTC', desc: '美国商品期货交易委员会', format: 'csv' },
    ];

    // 产品类别 -> 子产品（示例：利率类 IR 包含 IRS/OIS/BSW 等）
    const PRODUCT_CATEGORIES = {
      IR: { label: 'catIR', sub: ['IRS', 'OIS', 'BSW'] },
      CD: { label: 'catCD', sub: ['CDS', 'CDX'] },
      FX: { label: 'catFX', sub: ['FXS', 'FXF', 'FXO'] },
    };
    const DEFAULT_ENV = 'UNKNOWN';
    // 本次比较任务的说明文本（多行）
    const TASK_NOTE = '本次比较任务说明：\n1. 校验多渠道来源数据与监管报送数据的一致性。\n2. 验证配置驱动映射（Excel）与命中上下文逻辑。\n3. 回归测试多行字段与特殊字符的展示效果。';

    // 每个报告渠道的字段定义以数据文件为准（见 docs/DATA_SCHEMA.md 4/5 节）。
    /* ---------- 数据源与配置（外部 JSON 输入） ---------- */
    let DATA_URL = 'report-validation-data.json';
    // 默认模板数据文件：配置未指定时直接用主数据文件（不再要求额外的 -default 副本）。
    let DEFAULT_DATA_URL = '';
    let DEFAULT_DATA_MODE = 'default';
    let IGNORE_CONFIG_URL = 'ignore-config-by-platform.json';
    // 回写目标：实际加载成功的配置文件 URL（批次级忽略配置与其批次文件同目录，保持读写同一文件）。
    let IGNORE_ACTIVE_URL = '';
    // 加载时的 ETag：回写时作为 If-Match 发回，服务端检测到其它会话已修改则返回 409（乐观并发）。
    let IGNORE_ETAG = '';
    const CONFIG_URL = 'config.json';
    let DATA_MODE = 'single';
    // 当前已加载数据清单文件的绝对 URL（多文件模式据此解析 item 文件的相对路径）。
    let DATA_FILE_URL = null;
    let APP_LIMITS = { pageSize: 20, pageSizeOptions: [10, 20, 50], sidebarPageSize: 8, msgPageSize: 20, globalSearchLimit: 200, descExPageSize: 5, ignoreMgrPageSize: 10 };
    let APP_REPORT_CAT_DEFAULT = null;
    let APP_PROGRESS_STYLE = 'status';
    let DATA = { items: [] };
    let APP_FEATURES = {
      // 「警告」相关整体开关（顶栏统计 / 警告页签 / 状态筛选 / 卡片提示 / 字段圆点）。
      // 未配置时按 runType 取默认：dev/test 开、prod 关。
      warnings: true,
      // 健康总览末尾两张「分布（类型 × 渠道）」表（错误 / 警告）的显隐：一个开关控住两张。
      healthDist: true,
      uncomparedXpath: true, uncomparedItems: true, uncomparedCsv: true, logs: true,
      conversionRule: true, validationRule: true,
      excelMapping: true,
      sourceFilter: true,
      modalRules: true,
      columnHover: true,
      sidebarSearch: true,
      compare: true, healthOverview: true, globalSearch: true,
      // 「数据导出」向导（导出选项 → 预览 → 导出到服务端目录）。
      dataExport: true,
      keyboardShortcuts: true, modalPrints: true,
      recentBatches: true, batchHelp: true,
      // 任务说明扩展内容（batch-meta.json 的 descriptionEx，只读）：默认启用。
      descriptionEx: true,
      // 顶栏「清除偏好记忆」与「主页」按钮（均仅清/作用于浏览器本地；默认 dev/test 开、prod 关）。
      clearLocalCache: true,
      homeButton: true,
      // 顶栏「New Validation」主操作入口（验证任务向导；默认 dev/test 开、prod 关）。
      // 仅这个开关还不够：还需 task-config.json 的 enabled + cli.command 均已配置，按钮才会出现。
      taskWizard: true,
      // 多批次（合并统计 / 合并导出）两个独立入口（入口在批次面板与 dock 栏）。
      multiBatchStats: true,
      multiBatchExport: true,
    };
    let SIDEBAR_MODE = 'combined';
    const SIDEBAR_ROW_H = 112;
    // 实测行高：SIDEBAR_ROW_H 只是首帧 / 空列表时的估算值，真实 .item 高 120px。
    // 虚拟滚动必须用实测值作步长，否则每换可见窗口行位置就会偏移 (120-112)×窗口起点，
    // 表现为：切 item 后选中行被推出视口、最后一行永远滚不到。
    let SIDEBAR_ROW_MEASURED = 0;
    const sidebarRowH = () => SIDEBAR_ROW_MEASURED || SIDEBAR_ROW_H;
    let SIDEBAR_SCROLL_PENDING = false;

    /* ---------- 最近批次（多批次扫描） ---------- */
    let BATCHES_INDEX_URL = 'batches-index.json';
    let SCAN_API_URL = '';
    // 可加载的 API（数据契约）版本白名单：默认值来自 core.js，启动时由 config.json 的 compatibleApiVersions 覆盖。
    let COMPATIBLE_API_VERSIONS = DEFAULT_COMPATIBLE_API_VERSIONS.slice();
    const BATCH_STORAGE_KEY = 'reportValidationBatch.v1';   // 基名（实际键见 storageKey）
    const PIN_STORAGE_KEY = 'reportValidationPin.v1';       // 基名（实际键见 storageKey）
    // 被「置顶为默认加载」的批次 id（持久化，冷/热启动时优先加载）。
    let PINNED_BATCH_ID = null;
    let BATCHES_INDEX = { batches: [] };
    let BATCH_STATE = {
      loaded: false,
      loading: false,
      expanded: false,
      search: '',
      date: '',
      sortDir: -1,
      page: 1,
      pageSize: 8,
      recentCount: 5,
      active: null,
      forced: false,
      notice: '',
      side: 'left',
      scanning: false,
      dockY: null,
      // 批次范围：'all' 全部批次 / 'compat' 仅看兼容 / 'allDeleted' 全部批次(含已删除)
      batchScope: 'all',
      cmd: '',
      desc: '',
      env: '',
      // 多选标签筛选：tags = 已选标签（空数组 = 不过滤）；tagMode = 'any'（任一，默认）/ 'all'（全部）。
      // 仅内存态（不进 localStorage / hash，与其它批次筛选一致）：刷新页面即重置。
      tags: [],
      tagMode: 'any',
      searchCollapsed: true,
      filtersCollapsed: true,
      listMode: 'lazy',
      listH: null,
      detailMode: 'quick',
      pendingDeletes: {},
      favoritesOpen: false,
    };
    const BATCH_ROW_H = 100;
    let BATCH_SCROLL_PENDING = false;
    let NEW_BATCH_IDS = {};

    /* ---------- 本地缓存作用域（按租户分区） ----------
     * 租户模式（config.json 的 tenant.enabled）下，所有本地缓存键带 `@<tenantId>` 后缀：
     * 偏好 / 上次批次 / 置顶 / 忽略配置镜像 / 收藏夹镜像（localStorage）与数据缓存（IndexedDB）
     * 均按租户隔离。非租户模式沿用历史键名——**不做迁移**，避免把某个租户的旧状态错误地交给其它租户。
     * 「清除本地缓存」也只清除当前作用域内的项。
     */
    let TENANT_ID = null;
    function storageKey(base) { return TENANT_ID ? base + '@' + TENANT_ID : base; }
    function idbCacheKey(url) { return TENANT_ID ? 'tenant:' + TENANT_ID + ':' + url : url; }
    async function loadAppConfig() {
      try {
        const res = await fetch(CONFIG_URL, { cache: 'no-store' });
        if (!res.ok) return;
        const cfg = await res.json();
        if (!cfg || typeof cfg !== 'object') return;
        const warn = function (msg) { try { console.warn('[config] ' + msg); } catch (e) {} };

        // 缓存作用域：尽早确定当前租户（后续所有 localStorage / IndexedDB 读写均依赖它）。
        const tn = cfg.tenant && typeof cfg.tenant === 'object' ? cfg.tenant : null;
        TENANT_ID = (tn && tn.enabled && typeof tn.id === 'string' && tn.id) ? tn.id : null;

        const runType = String(cfg.runType || '').toLowerCase();
        const verbose = runType === 'dev' || runType === 'test';
        const f = cfg.features || {};
        const flag = function (k) { return f[k] !== undefined ? !!f[k] : verbose; };
        APP_FEATURES = {
          warnings: flag('warnings'),
          healthDist: flag('healthDist'),
          uncomparedXpath: flag('uncomparedXpath'),
          uncomparedItems: flag('uncomparedItems'),
          uncomparedCsv: flag('uncomparedCsv'),
          logs: flag('logs'),
          conversionRule: flag('conversionRule'),
          validationRule: flag('validationRule'),
          excelMapping: flag('excelMapping'),
          sourceFilter: flag('sourceFilter'),
          modalRules: flag('modalRules'),
          columnHover: flag('columnHover'),
          sidebarSearch: flag('sidebarSearch'),
          compare: flag('compare'),
          healthOverview: flag('healthOverview'),
          dataExport: flag('dataExport'),
          globalSearch: flag('globalSearch'),
          keyboardShortcuts: flag('keyboardShortcuts'),
          modalPrints: flag('modalPrints'),
          recentBatches: flag('recentBatches'),
          batchHelp: flag('batchHelp'),
          revealPath: flag('revealPath'),
          descriptionEx: flag('descriptionEx'),
          clearLocalCache: flag('clearLocalCache'),
          homeButton: flag('homeButton'),
          taskWizard: flag('taskWizard'),
          multiBatchStats: flag('multiBatchStats'),
          multiBatchExport: flag('multiBatchExport'),
        };

        // 配置自检：非 dev/test（含 runType 缺失）时，features 里**未显式配置**的项一律按关闭处理。
        // 静默关闭入口会让界面「莫名少一块」，因此对最容易踩坑的几处给出明确控制台告警：
        //   features.recentBatches 缺失 → 整条批次 dock / 批次面板 / 收藏夹入口消失（曾经的真实故障）。
        if (!cfg.runType) {
          warn('config.runType 缺失 → 视为生产环境：features 中未显式配置的项默认全部关闭');
        }
        if (!cfg.features || typeof cfg.features !== 'object') {
          warn('config.features 缺失 → 所有功能开关按缺省规则处理（生产环境默认关闭）');
        }
        if (!verbose && f.recentBatches === undefined) {
          warn('config.features.recentBatches 未配置 → 生产环境按 false 处理，批次 dock / 批次面板 / 收藏夹入口将被隐藏');
        }

        // API（数据契约）版本：可加载白名单由配置项 compatibleApiVersions 提供；
        // 缺省 / 非法值回退 core.js 默认值（并自动补上生成器写出的当前版本）。
        COMPATIBLE_API_VERSIONS = normalizeCompatibleApiVersions(cfg.compatibleApiVersions);
        if (cfg.compatibleApiVersions !== undefined && !Array.isArray(cfg.compatibleApiVersions)) {
          warn('config.compatibleApiVersions 应为整数数组，已回退默认值');
        }

        // 健康总览「统计选项」的默认值（healthOptions）：决定统计方式 / 结果布局 / 显示哪些过滤器。
        // 用户以前在「统计选项」里点过「应用」的话，localStorage 里的选择仍然优先。
        if (cfg.healthOptions !== undefined) {
          if (cfg.healthOptions && typeof cfg.healthOptions === 'object') HEALTH_CFG_OPTS = cfg.healthOptions;
          else warn('config.healthOptions 应为对象，已忽略（使用内置默认值）');
        }
        HEALTH_OPTS = loadHealthOpts();

        // 数据导出的默认值与显隐（config.dataExport）：格式 / 范围 / item 级列开关 / 字段级开关与列 / 上限。
        if (cfg.dataExport !== undefined) {
          if (cfg.dataExport && typeof cfg.dataExport === 'object') EXPORT_CFG = cfg.dataExport;
          else warn('config.dataExport 应为对象，已忽略（使用内置默认值）');
        }

        // 多批次（合并统计 / 合并导出）的默认值与上限（config.multiBatch）：可选块。
        if (cfg.multiBatch !== undefined) {
          if (cfg.multiBatch && typeof cfg.multiBatch === 'object') MULTI_CFG = cfg.multiBatch;
          else warn('config.multiBatch 应为对象，已忽略（使用内置默认值）');
        }

        if (cfg.urls && typeof cfg.urls === 'object') {
          if (typeof cfg.urls.data === 'string' && cfg.urls.data) DATA_URL = cfg.urls.data;
          if (typeof cfg.urls.defaultData === 'string' && cfg.urls.defaultData) DEFAULT_DATA_URL = cfg.urls.defaultData;
          if (typeof cfg.urls.defaultDataMode === 'string') DEFAULT_DATA_MODE = cfg.urls.defaultDataMode;
          if (typeof cfg.urls.ignore === 'string' && cfg.urls.ignore) { IGNORE_CONFIG_URL = cfg.urls.ignore; IGNORE_ACTIVE_URL = IGNORE_CONFIG_URL; }
          if (typeof cfg.urls.batches === 'string' && cfg.urls.batches) BATCHES_INDEX_URL = cfg.urls.batches;
          if (typeof cfg.urls.help === 'string' && cfg.urls.help) BATCH_HELP_URL = cfg.urls.help;
          if (typeof cfg.urls.scan === 'string' && cfg.urls.scan) SCAN_API_URL = cfg.urls.scan;
        }

        const ui = cfg.ui && typeof cfg.ui === 'object' ? cfg.ui : {};
        if (ui.sidebarMode === 'lazy' || ui.sidebarMode === 'pagination' || ui.sidebarMode === 'combined') SIDEBAR_MODE = ui.sidebarMode;
        else if (ui.sidebarMode !== undefined) warn('未知 ui.sidebarMode=' + ui.sidebarMode + '（可选 combined / lazy / pagination）');
        if (ui.lang && LANGS.some(function (l) { return l[0] === ui.lang; })) LANG = ui.lang;
        else if (ui.lang !== undefined) warn('未知 ui.lang=' + ui.lang + '（可选 zh-CN / zh-HK / en）');
        if (ui.theme && THEMES.some(function (t) { return t[0] === ui.theme; })) THEME = ui.theme;
        else if (ui.theme !== undefined) warn('未知 ui.theme=' + ui.theme);
        if (typeof ui.sidebarWidth === 'number' && ui.sidebarWidth >= 160) SIDEBAR_WIDTH = ui.sidebarWidth;
        if (ui.reportCatDefault === null || ui.reportCatDefault === 'charts' || ui.reportCatDefault === 'files' || ui.reportCatDefault === 'note') APP_REPORT_CAT_DEFAULT = ui.reportCatDefault;
        else if (ui.reportCatDefault !== undefined) warn('未知 ui.reportCatDefault=' + ui.reportCatDefault + '（可选 null / charts / files / note）');
        if (ui.batchDockSide === 'left' || ui.batchDockSide === 'right') BATCH_STATE.side = ui.batchDockSide;
        else if (ui.batchDockSide !== undefined) warn('未知 ui.batchDockSide=' + ui.batchDockSide + '（可选 left / right）');
        if (ui.progressBarStyle === 'status' || ui.progressBarStyle === 'uniform') APP_PROGRESS_STYLE = ui.progressBarStyle;
        else if (ui.progressBarStyle !== undefined) warn('未知 ui.progressBarStyle=' + ui.progressBarStyle + '（可选 status / uniform）');

        const lm = cfg.limits && typeof cfg.limits === 'object' ? cfg.limits : {};
        if (typeof lm.pageSize === 'number' && lm.pageSize > 0) APP_LIMITS.pageSize = Math.floor(lm.pageSize);
        if (Array.isArray(lm.pageSizeOptions)) {
          const opts = lm.pageSizeOptions.filter(function (n) { return typeof n === 'number' && n > 0; });
          if (opts.length) APP_LIMITS.pageSizeOptions = opts;
        }
        if (typeof lm.sidebarPageSize === 'number' && lm.sidebarPageSize > 0) APP_LIMITS.sidebarPageSize = Math.floor(lm.sidebarPageSize);
        if (typeof lm.msgPageSize === 'number' && lm.msgPageSize > 0) APP_LIMITS.msgPageSize = Math.floor(lm.msgPageSize);
        if (typeof lm.globalSearchLimit === 'number' && lm.globalSearchLimit > 0) APP_LIMITS.globalSearchLimit = Math.floor(lm.globalSearchLimit);
        if (typeof lm.descExPageSize === 'number' && lm.descExPageSize > 0) APP_LIMITS.descExPageSize = Math.floor(lm.descExPageSize);
        if (typeof lm.ignoreMgrPageSize === 'number' && lm.ignoreMgrPageSize > 0) APP_LIMITS.ignoreMgrPageSize = Math.floor(lm.ignoreMgrPageSize);

        if (cfg.columns && typeof cfg.columns === 'object') {
          if (cfg.columns.default && typeof cfg.columns.default === 'object') {
            Object.keys(cfg.columns.default).forEach(function (k) {
              if (Object.prototype.hasOwnProperty.call(DEFAULT_COLUMNS, k)) DEFAULT_COLUMNS[k] = !!cfg.columns.default[k];
            });
          }
          if (cfg.columns.labels && typeof cfg.columns.labels === 'object') {
            Object.keys(cfg.columns.labels).forEach(function (k) { COL_LABELS[k] = cfg.columns.labels[k]; });
          }
          if (cfg.columns.selector && typeof cfg.columns.selector === 'object') {
            Object.keys(cfg.columns.selector).forEach(function (k) { COL_SELECTOR[k] = !!cfg.columns.selector[k]; });
          }
          if (cfg.columns.tag !== undefined) COL_TAG = !!cfg.columns.tag;
          if (cfg.columns.widths && typeof cfg.columns.widths === 'object') {
            Object.keys(cfg.columns.widths).forEach(function (k) {
              const cw = COL_WIDTHS[k];
              const w = cfg.columns.widths[k];
              if (!cw || !w || typeof w !== 'object') return;
              if (typeof w.def === 'number' && w.def > 0) cw.def = Math.floor(w.def);
              if (typeof w.min === 'number' && w.min > 0) cw.min = Math.floor(w.min);
              if (typeof w.max === 'number' && w.max > 0) cw.max = Math.floor(w.max);
              if (typeof w.resizable === 'boolean') cw.resizable = w.resizable;
            });
          }
          if (cfg.columns.userTag && typeof cfg.columns.userTag === 'object') {
            if (cfg.columns.userTag.raw !== undefined) USER_TAG_RAW = !!cfg.columns.userTag.raw;
            if (cfg.columns.userTag.labels && typeof cfg.columns.userTag.labels === 'object') {
              Object.keys(cfg.columns.userTag.labels).forEach(function (k) { USER_TAG_LABELS[k] = cfg.columns.userTag.labels[k]; });
            }
          }
        }

        const bt = cfg.batches && typeof cfg.batches === 'object' ? cfg.batches : {};
        if (typeof bt.recentCount === 'number' && bt.recentCount > 0) BATCH_STATE.recentCount = Math.floor(bt.recentCount);
        if (typeof bt.pageSize === 'number' && bt.pageSize > 0) BATCH_STATE.pageSize = Math.floor(bt.pageSize);
        if (bt.listMode === 'lazy' || bt.listMode === 'pagination') BATCH_STATE.listMode = bt.listMode;
        if (bt.detailMode === 'quick' || bt.detailMode === 'modal') BATCH_STATE.detailMode = bt.detailMode;
        if (typeof bt.panelWidth === 'number' && bt.panelWidth >= 240) document.documentElement.style.setProperty('--batch-w', bt.panelWidth + 'px');
      } catch (e) { try { console.warn('[config] 配置解析失败：', e); } catch (_) {} }
    }

    function isTabEnabled(tab) {
      if (tab === 'warnings') return warningsEnabled();
      if (tab === 'uncompared') return (APP_FEATURES.uncomparedXpath || APP_FEATURES.uncomparedCsv);
      if (tab === 'uncomparedItems') return APP_FEATURES.uncomparedItems;
      if (tab === 'logs') return APP_FEATURES.logs;
      if (tab === 'compare') return APP_FEATURES.compare;
      return true;
    }

    // 「警告」整体开关（`features.warnings`；prod 默认关、dev/test 默认开）。
    // 关闭时**不改数据**：warnings 数组照旧保留，只是所有展示 / 统计 / 筛选项当作 0 条处理，
    // 因此重新打开无需任何迁移。所有门禁都走这一个函数，避免出现「卡片 0 条、页签还有 12 条」这类自相矛盾。
    function warningsEnabled() { return APP_FEATURES.warnings !== false; }

    /* ---------- 数据加载：单文件 / 多文件模式 ---------- */
    function validDataset(json) {
      return !!(json && typeof json === 'object' && Array.isArray(json.items));
    }
    // 顶层登记表（`channels` / `sources`）的 id -> 定义 映射：多文件模式下清单提供，
    // item 文件只有 id 引用，因此加载 item 时需要用它补回名称。
    let DATA_REGISTRIES = { channels: {}, sources: {} };
    function normalizeLoaded(json) {
      DATA_MODE = json.mode === 'multi' ? 'multi' : 'single';
      // 归一化形态：定义在顶层写一次，item 里只有 id 引用 -> 加载时补回（幂等；老形态数据原样通过）。
      DATA_REGISTRIES = registriesOf(json);
      return hydrateDataset(json);
    }
    async function fetchJSON(url) {
      return fetchJSONCached(url);
    }
    /* ---------- IndexedDB + ETag 缓存（no-cache 重校验，保证数据绝不陈旧） ----------
     * 服务端对静态/数据文件返回强 ETag 与 Cache-Control: no-cache；
     * 此处用 If-None-Match 条件请求：304 时用本地缓存体，200 时更新缓存体。
     * 缓存仅按 URL 存储，跨用户由服务端数据源保证一致；任何缓存写入都伴随新 ETag。 */
    let IDB = null;
    function openIdb() {
      return new Promise(function (resolve) {
        if (IDB) return resolve(IDB);
        if (typeof indexedDB === 'undefined') return resolve(null);
        try {
          const req = indexedDB.open('reportViewerCache', 1);
          req.onupgradeneeded = function () {
            const db = req.result;
            if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
          };
          req.onsuccess = function () { IDB = req.result; resolve(IDB); };
          req.onerror = function () { IDB = null; resolve(null); };
        } catch (e) { resolve(null); }
      });
    }
    function idbGet(db, key) {
      return new Promise(function (resolve) {
        try {
          const tx = db.transaction('files', 'readonly');
          const req = tx.objectStore('files').get(key);
          req.onsuccess = function () { resolve(req.result || null); };
          req.onerror = function () { resolve(null); };
        } catch (e) { resolve(null); }
      });
    }
    function idbPut(db, key, val) {
      return new Promise(function (resolve) {
        try {
          const tx = db.transaction('files', 'readwrite');
          tx.objectStore('files').put(val, key);
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { resolve(false); };
        } catch (e) { resolve(false); }
      });
    }
    async function fetchJSONCached(url) {
      // 缓存键按租户作用域分区（idbCacheKey）：同一 origin 下多租户互不覆盖。
      const key = idbCacheKey(url);
      const db = await openIdb();
      const cached = db ? await idbGet(db, key) : null;
      const headers = {};
      if (cached && cached.etag) headers['If-None-Match'] = cached.etag;
      const res = await fetch(url, { cache: 'no-store', headers: headers });
      if (res.status === 304 && cached) return JSON.parse(cached.body);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const body = await res.text();
      const etag = res.headers.get('etag');
      if (db && etag) await idbPut(db, key, { etag: etag, body: body });
      return JSON.parse(body);
    }
    // 默认数据源可配置（urls.defaultDataMode）：
    //   "init"          -> 不加载任何文件，直接用空数据集（想看到空状态的部署用它）
    //   "default" 或其他 -> 读取 urls.defaultData（未配置时即 urls.data）
    //   某个批次名        -> 读取该批次的数据文件
    // 上述均不可用时回退到主数据文件 DATA_URL，再失败则回退为空数据集。
    async function loadData() {
      const mode = String(DEFAULT_DATA_MODE || '').trim();

      if (mode === 'init') {
        DATA_FILE_URL = null;
        return normalizeLoaded({ mode: 'single', reportEnv: 'INIT', items: [] });
      }
      if (mode && mode !== 'default') {
        const b = BATCHES_INDEX.batches.find(function (x) { return (x.batchId === mode || x.batchName === mode) && !x.deleted; });
        if (b && b.dataUrl) {
          const url = resolveUrl(indexBaseUrl(), b.dataUrl);
          try {
            const json = await fetchJSON(url);
            if (validDataset(json)) { BATCH_STATE.active = b; saveBatchActive(); DATA_FILE_URL = url; return normalizeLoaded(json); }
          } catch (e) { console.warn('[data] 批次数据加载失败：' + mode, e); }
        }
      }

      const defaultUrl = DEFAULT_DATA_URL || DATA_URL;
      if (defaultUrl) {
        try {
          const json = await fetchJSON(defaultUrl);
          if (validDataset(json)) { DATA_FILE_URL = resolveUrl(location.href, defaultUrl); return normalizeLoaded(json); }
        } catch (e) { console.warn('[data] 默认数据文件加载失败：', e); }
      }
      try {
        const json = await fetchJSON(DATA_URL);
        if (validDataset(json)) { DATA_FILE_URL = resolveUrl(location.href, DATA_URL); return normalizeLoaded(json); }
        throw new Error('数据格式无效');
      } catch (e) {
        console.warn('[data] 外部 JSON 加载失败：', e);
        DATA_FILE_URL = null;
        return { mode: 'single', items: [], reportEnv: DEFAULT_ENV };
      }
    }
    function isMultiMode() { return DATA_MODE === 'multi'; }
    // 多文件模式：按需加载单个 item 的完整数据文件。
    async function loadItemFile(tradeId) {
      const meta = DATA.items.find(function (i) { return i.tradeId === tradeId; });
      if (!meta || !meta.file) return null;
      // item 文件相对「当前清单文件」所在目录解析：根目录数据与批次目录数据均能正确加载。
      const base = DATA_FILE_URL || location.href;
      try {
        const full = await fetchJSON(resolveUrl(base, meta.file));
        // item 文件里的渠道 / 来源渠道只有 id 引用：用清单的登记表补回 name/desc/format。
        if (full && typeof full === 'object') return hydrateItem(full, DATA_REGISTRIES);
      } catch (e) { console.warn('[data] item 文件加载失败：' + tradeId, e); }
      return null;
    }
    async function ensureItemLoaded(tradeId) {
      if (!isMultiMode()) return;
      const idx = DATA.items.findIndex(function (i) { return i.tradeId === tradeId; });
      if (idx < 0) return;
      if (DATA.items[idx] && DATA.items[idx].__loaded) return;
      const full = await loadItemFile(tradeId);
      if (full) { full.__loaded = true; DATA.items[idx] = full; }
    }
    // 「加载全部 item 文件」的**单飞**状态：启动期 preloadAllItems() 与健康总览会同时需要它，
    // 若不合并会产生重复请求（同一文件拉两遍），进度数字也会来回跳。
    // onProgress 收到 { done, total }（本次需要加载的 item 数），供进度条显示。
    let ENSURE_ALL = null; // { promise, done, total, listeners: [] }
    async function ensureAllLoaded(onProgress) {
      if (!isMultiMode()) return;
      const stubs = DATA.items.filter(function (i) { return !i.__loaded; });
      if (ENSURE_ALL) {
        if (onProgress) {
          ENSURE_ALL.listeners.push(onProgress);
          try { onProgress({ done: ENSURE_ALL.done, total: ENSURE_ALL.total }); } catch (e) {}
        }
        return ENSURE_ALL.promise;
      }
      if (!stubs.length) return;
      const st = { done: 0, total: stubs.length, listeners: onProgress ? [onProgress] : [], promise: null };
      const emit = function () {
        st.listeners.forEach(function (fn) { try { fn({ done: st.done, total: st.total }); } catch (e) {} });
      };
      ENSURE_ALL = st;
      if (onProgress) { try { onProgress({ done: 0, total: st.total }); } catch (e) {} }
      st.promise = (async function () {
        const BATCH = 8;
        try {
          for (let i = 0; i < stubs.length; i += BATCH) {
            await Promise.all(stubs.slice(i, i + BATCH).map(function (stub) { return ensureItemLoaded(stub.tradeId); }));
            st.done = Math.min(stubs.length, i + BATCH);
            emit();
          }
        } finally {
          ENSURE_ALL = null;
          // 批量加载结束后重画一次侧栏：加载成功的 item 已换成完整数据，卡片应按真实内容统计。
          // 清单里的 `summary` 只是加载前的占位缓存（没有它的多文件批次一样合法），
          // 不重画的话卡片会一直停在「0 字段 / 0% 通过」（健康总览加载完所有 item 后也会看到这一现象）。
          try { renderSidebar(); } catch (e) {}
        }
      })();
      return st.promise;
    }
    // 后台渐进加载所有 item 文件（不阻塞首屏渲染）。
    function preloadAllItems() { ensureAllLoaded(); }
    // 多文件模式下：确保 URL（或当前选中的）item 已加载，否则 applyHash→rowPageFor→filteredFields 得到空列表，
    // fr 行选中定位与主列表渲染会静默失败。useHash=false 时忽略 URL，固定加载 initState() 选中的那一项。
    async function ensureHashItemLoaded(useHash) {
      if (!isMultiMode()) return;
      const want = useHash === false ? null : hashParams().item;
      const fallback = (state && state.itemId) || (DATA.items[0] && DATA.items[0].tradeId);
      const id = (want && DATA.items.some(function (it) { return it.tradeId === want; })) ? want : fallback;
      if (id) await ensureItemLoaded(id);
    }
    // 字段比较表列注册表。label 为 i18n 键，可被 config.columns.labels 覆盖为字面量。
    // 数组顺序即「主列表显示顺序」与「列选择」弹层顺序：
    //   报告渠道 → 来源渠道 → 报告字段 → 用户标签 → 类型 → 命中Ctx
    //   → 表达式系列（CMP-L / CMP-R / CVT-L / CVT-R / VDT）
    //   → 期望值系列（EO-U / EO / AO-U / AO）→ 结果 → 说明
    // 「表达式 / 未转换值」预览列默认隐藏，用于数据快速预览。
    const COLUMNS = [
      { key: 'channel', label: 'colChannel', sortable: true,  filterable: 'select' },
      { key: 'source',  label: 'colSource',  sortable: true,  filterable: 'select' },
      { key: 'field',   label: 'colField',   sortable: true,  filterable: 'text' },
      { key: 'userTag', label: 'colUserTag', sortable: true,  filterable: 'select' },
      { key: 'type',    label: 'colType',    sortable: true,  filterable: 'select' },
      { key: 'ctxs',    label: 'colCtx',     sortable: true,  filterable: 'text' },
      { key: 'eoEl',    label: 'colEoEl',    sortable: false, filterable: 'text' },
      { key: 'aoEl',    label: 'colAoEl',    sortable: true,  filterable: 'text' },
      { key: 'eoCvtEl', label: 'colEoCvtEl', sortable: false, filterable: 'text' },
      { key: 'aoCvtEl', label: 'colAoCvtEl', sortable: false, filterable: 'text' },
      { key: 'vdtEl',   label: 'colVdtEl',   sortable: false, filterable: 'text' },
      { key: 'eoUnconverted', label: 'colEoUnconverted', sortable: false, filterable: 'text' },
      { key: 'eo',      label: 'colEO',      sortable: false, filterable: 'text' },
      { key: 'aoUnconverted', label: 'colAoUnconverted', sortable: false, filterable: 'text' },
      { key: 'ao',      label: 'colAO',      sortable: false, filterable: 'text' },
      { key: 'result',  label: 'colResult',  sortable: true,  filterable: 'select' },
      { key: 'remarks', label: 'colNote',    sortable: true,  filterable: 'text' },
    ];
    // 可见性默认值：键顺序与 COLUMNS 保持一致（state.columns / 「列选择」均按此顺序遍历）。
    const DEFAULT_COLUMNS = { channel: true, source: true, field: true, userTag: true, type: false, ctxs: false, eoEl: false, aoEl: false, eoCvtEl: false, aoCvtEl: false, vdtEl: false, eoUnconverted: false, eo: true, aoUnconverted: false, ao: true, result: true, remarks: false };
    // 列显示名 / 是否出现在「列选择」/ XPath-CSV 标签开关，均可由 config.columns 覆盖。
    let COL_LABELS = {};
    let COL_SELECTOR = {};
    let COL_TAG = false;
    // 用户标签「值 → 显示」：raw 时显示原值（普通文本），否则按 labels 映射显示标签样式。
    let USER_TAG_RAW = false;
    let USER_TAG_LABELS = {};
    // 解析多语配置值：字符串直接返回；对象按当前语言取值（回退 zh-CN，再回退首个值）。
    function locText(v) {
      if (typeof v === 'string') return v;
      if (v && typeof v === 'object') {
        if (v[LANG] != null) return String(v[LANG]);
        if (v['zh-CN'] != null) return String(v['zh-CN']);
        const k = Object.keys(v)[0];
        if (k) return String(v[k]);
      }
      return null;
    }
    function colLabel(c) {
      const s = locText(COL_LABELS[c.key]);
      return s != null ? s : t(c.label);
    }
    function isColSelectable(c) { return COL_SELECTOR[c.key] !== false; }

    // 特殊值过滤（EO / AO）的可用取值：与 core.js 的 specialValueMatch 一一对应。
    // 深链接解析（applyHash 的 `sf=`）与列表浮层共用这一份清单，避免两处各自硬编码。
    const SPECIAL_VALUES = ['empty', 'blank', 'special'];
    // 取值 → i18n 键（写成字面量：test/i18n.test.js 靠字面量判断是否有死键）。
    const SPECIAL_LABELS = { empty: 'specialEmpty', blank: 'specialBlank', special: 'specialSpecial' };

    let state = null;
    function initState() {
      state = {
        itemId: '',
        rowId: -1,
        tab: 'fields',
        channel: 'ALL',
        source: 'ALL',
        search: '',
        colFilter: { channel: 'ALL', source: 'ALL', field: '', userTag: 'ALL', eoEl: '', aoEl: '', eoCvtEl: '', aoCvtEl: '', vdtEl: '', type: 'ALL', ctxs: '', eoUnconverted: '', eo: '', aoUnconverted: '', ao: '', result: 'ALL', remarks: '' },
        sort: { key: '', dir: 1 },
        page: 1,
        pageSize: APP_LIMITS.pageSize,
        columns: Object.assign({}, DEFAULT_COLUMNS, PREF_COLUMNS),
        colWidths: {},
        itemSearch: '',
        itemFilter: 'ALL',
        itemPlatforms: [],
        itemProducts: [],
        reportCat: APP_REPORT_CAT_DEFAULT,
        sidebarPage: 1,
        sidebarPageSize: APP_LIMITS.sidebarPageSize,
        specialFilter: { eo: 'ALL', ao: 'ALL' },
        // 锁定过滤：切换 item 时保留当前「字段比较」过滤（逐 item 查看同一批字段）。
        // 放在 state 内 → initState() 重建 state 时自动归零（切批次 / 回退默认数据即清除）；
        // 不写 localStorage、不进 URL hash → 刷新页面即清除。
        filtersLocked: false,
        showFieldMsg: false,
        msgSort: { key: '', dir: 1 },
        msgFilter: {},
        msgPage: 1,
        msgPageSize: APP_LIMITS.msgPageSize,
        reportDateFilter: '',
        compare: { mode: 'channel', channelA: 'HKTR', channelB: 'JSFA', itemB: '', sort: { key: '', dir: 1 }, filter: { f: '', source: 'ALL', aResult: 'ALL', bResult: 'ALL', diff: 'ALL' }, page: 1, pageSize: 20 },
        // 侧栏排序：raw（数据文件顺序，默认）/ id-asc / id-desc（tradeId）/
        // pid-asc / pid-desc（platformOriTradeId）。
        // 与其它侧栏筛选一样只存在于内存态：切批次 / 回退默认数据时重置。
        itemSort: 'raw',
      };
      // 从 localStorage 恢复的列可见性可能是「全列隐藏」（历史版本允许），这里兜底为至少 1 列。
      ensureOneFieldCol();
      // 默认选中「侧栏列表的第一项」，而不是数据文件里的第一项：
      // 侧栏顺序来自 filteredItems()（受侧栏「排序」下拉控制，默认原始顺序），与文件里的顺序可能不同。
      // 若固定用 DATA.items[0]，加载批次后常驻导航会显示「26 / 28」这类非 1 的位置，
      // 而且该 item 落在侧栏可视区之外（看起来像选错了 item）。
      const first = filteredItems()[0];
      if (first) state.itemId = first.tradeId;
      // 搜索框的值不在每次渲染时回写（否则输入过程会被打断），所以重建 state 时显式清空它：
      // 否则切批次 / 回退默认数据后输入框仍留着上一批的搜索词，而过滤其实已经清空（观感是「过滤没生效」）。
      const searchEl = document.getElementById('search');
      if (searchEl) searchEl.value = '';
      // 侧栏那组筛选控件（item 搜索 / 状态下拉 / 报告日期）同理：它们不随 render 回写，
      // 必须显式同步，否则切批次后下拉仍显示「全部通过」但标签与列表已重置（新批次列表与控件不一致）。
      syncSidebarFilterControls();
    }

    // 侧栏筛选控件回写（state → 控件）。深链接生效时把值填回去；state 被重建（切批次 /
    // 回退默认数据）时把控件清空。**两个方向共用这一处**，避免「标签/列表是一种状态、
    // 控件是另一种状态」的错位（刷新页面反而是对的，因为控件由 HTML 默认值重建）。
    function syncSidebarFilterControls() {
      const itemSearchEl = document.getElementById('itemSearch');
      if (itemSearchEl) {
        itemSearchEl.value = state.itemSearch || '';
        if (itemSearchEl.parentElement) itemSearchEl.parentElement.classList.toggle('has-value', !!state.itemSearch);
      }
      // 状态下拉只有 change 事件（没有输入事件驱动），只能显式回写。
      const statusSel = document.getElementById('itemFilter');
      if (statusSel) statusSel.value = state.itemFilter || 'ALL';
      // 排序下拉同理：切批次 / 回退默认数据后 state.itemSort 重置为 raw，控件要跟着走。
      const sortSel = document.getElementById('itemSort');
      if (sortSel) sortSel.value = state.itemSort || 'raw';
      const dateInput = document.getElementById('reportDateFilter');
      if (dateInput) {
        dateInput.value = state.reportDateFilter || '';
        if (dateInput.parentElement) dateInput.parentElement.classList.toggle('has-value', !!state.reportDateFilter);
      }
    }
    let ACTIVE_FILTERS = [];
    let SIDEBAR_FILTERS = [];
    let POPOVER = { el: null, cleanup: null };
    let VAL_PANEL = null;
    let HASH_SYNC = { applying: false };
    let RESTORE_ROW = false;
    let SEARCH_TIMER = null;
    let ITEM_SEARCH_TIMER = null;

    /* ---------- 国际化与主题 ---------- */
    // 站点文案在 i18n.json；「新报告验证」模块（向导 + 顶栏入口 + 任务列表）的文案独立放
    // task-i18n.json（与 task-config.json / task-config-prod.json 配套），启动时合并进同一份字典，
    // 这样 t() 一处可达、语言切换逻辑不用分叉。
    const I18N_URL = 'i18n.json';
    const TASK_I18N_URL = 'task-i18n.json';
    let I18N = { 'zh-CN': {} };
    async function loadI18n() {
      try {
        const res = await fetch(I18N_URL, { cache: 'no-store' });
        if (res.ok) {
          const d = await res.json();
          if (d && typeof d === 'object') I18N = d;
        }
      } catch (e) {}
      try {
        const res = await fetch(TASK_I18N_URL, { cache: 'no-store' });
        if (res.ok) {
          const d = await res.json();
          if (d && typeof d === 'object') {
            Object.keys(d).forEach(function (lang) {
              I18N[lang] = Object.assign({}, I18N[lang] || {}, d[lang] || {});
            });
          }
        }
      } catch (e) {}
    }
    const LANGS = [['zh-CN', '简体中文'], ['zh-HK', '繁體中文（香港）'], ['en', 'English']];
    const THEMES = [
      ['light', 'themeLight'], ['dark', 'themeDark'], ['warm', 'themeWarm'], ['forest', 'themeForest'],
      ['midnight', 'themeMidnight'], ['ocean', 'themeOcean'], ['graphite', 'themeGraphite'], ['violet', 'themeViolet'],
      ['sunset', 'themeSunset'], ['neon', 'themeNeon'], ['aurora', 'themeAurora'],
    ];
    let LANG = 'zh-CN';
    let THEME = 'light';
    let SIDEBAR_WIDTH = 280;
    const PREF_STORAGE_KEY = 'reportValidationPrefs.v1';    // 基名（实际键见 storageKey）
    let PREF_COLUMNS = null;
    function loadPrefs() {
      try {
        const p = JSON.parse(localStorage.getItem(storageKey(PREF_STORAGE_KEY)) || '{}');
        if (p.lang && LANGS.some(function (l) { return l[0] === p.lang; })) LANG = p.lang;
        if (p.theme && THEMES.some(function (t) { return t[0] === p.theme; })) THEME = p.theme;
        if (typeof p.sidebarWidth === 'number') SIDEBAR_WIDTH = p.sidebarWidth;
        // 统计结果面板的窗口宽 / 高**不落盘、不读回**（每次打开都是默认尺寸）
        if (p.batchDockSide === 'left' || p.batchDockSide === 'right') BATCH_STATE.side = p.batchDockSide;
        if (typeof p.dockY === 'number') BATCH_STATE.dockY = p.dockY;
        if (typeof p.listH === 'number') BATCH_STATE.listH = p.listH;
        if (p.columns && typeof p.columns === 'object') {
          PREF_COLUMNS = {};
          Object.keys(p.columns).forEach(function (k) {
            if (Object.prototype.hasOwnProperty.call(DEFAULT_COLUMNS, k)) PREF_COLUMNS[k] = !!p.columns[k];
          });
        }
      } catch (e) {}
    }
    function savePrefs() {
      const cols = {};
      if (state && state.columns) {
        Object.keys(state.columns).forEach(function (k) {
          if (state.columns[k] !== DEFAULT_COLUMNS[k]) cols[k] = !!state.columns[k];
        });
      }
      try { localStorage.setItem(storageKey(PREF_STORAGE_KEY), JSON.stringify({ theme: THEME, lang: LANG, sidebarWidth: SIDEBAR_WIDTH, batchDockSide: BATCH_STATE.side, dockY: BATCH_STATE.dockY, listH: BATCH_STATE.listH, columns: cols })); } catch (e) {}
    }
    function applySidebarWidth() {
      document.documentElement.style.setProperty('--side-w', SIDEBAR_WIDTH + 'px');
    }
    function t(key) {
      if (I18N[LANG] && I18N[LANG][key] != null) return I18N[LANG][key];
      if (I18N['zh-CN'][key] != null) return I18N['zh-CN'][key];
      return key;
    }
    function channelDesc(name) {
      const map = { HKTR: 'channelDescHKTR', JSFA: 'channelDescJSFA', CFTC: 'channelDescCFTC' };
      return t(map[name] || name);
    }
    // 渠道下拉候选：以数据文件里实际出现的渠道为准（与 sourceNames 一致），避免写死导致新渠道无法筛选。
    function channelNames() {
      const names = [];
      (DATA.items || []).forEach(function (it) {
        (it.channels || []).forEach(function (ch) {
          if (ch && ch.name && names.indexOf(ch.name) === -1) names.push(ch.name);
        });
      });
      return names.length ? names : CHANNELS.map(function (c) { return c.name; });
    }
    function sourceNames() {
      const names = [];      DATA.items.forEach(function (it) {
        (it.channels || []).forEach(function (ch) {
          (ch.sources || []).forEach(function (s) {
            if (s.name && names.indexOf(s.name) === -1) names.push(s.name);
          });
        });
      });
      return names;
    }
    function currentSources() {
      const it = currentItem();
      if (!it) return [];
      const names = [];
      (it.channels || []).forEach(function (ch) {
        (ch.sources || []).forEach(function (s) {
          if (s.name && names.indexOf(s.name) === -1) names.push(s.name);
        });
      });
      return names;
    }
    function applyTheme(id) {
      THEME = id || 'light';
      THEMES.forEach(function (th) { document.body.classList.remove('theme-' + th[0]); });
      if (THEME !== 'light') document.body.classList.add('theme-' + THEME);
    }
    function currentEnv() {
      if (BATCH_STATE.active && typeof BATCH_STATE.active.reportEnv === 'string' && BATCH_STATE.active.reportEnv) return BATCH_STATE.active.reportEnv;
      // 空占位数据（0 个 item，如 init 数据集）时运行环境显示为空。
      if (DATA && Array.isArray(DATA.items) && !DATA.items.length) return '';
      if (DATA && typeof DATA.reportEnv === 'string' && DATA.reportEnv) return DATA.reportEnv;
      return DEFAULT_ENV;
    }
    function updateEnvBadge() {
      const el = document.getElementById('envBadge');
      if (!el) return;
      const env = currentEnv();
      // 未识别的环境不直接显示 DEFAULT_ENV（'UNKNOWN'），按语言显示「未知」。
      el.textContent = t('env') + (env === DEFAULT_ENV ? t('batchEnvUnknown') : env);
    }
    function applyStaticText() {
      // 顶栏标题 / 副标题可能因宽度不足被省略号截断（见 index.html 的 .topbar-title / .topbar-sub），
      // 同时写入 title 属性，悬停即可看到完整文案。
      const titleEl = document.getElementById('appTitle');
      const subEl = document.getElementById('appSub');
      titleEl.textContent = t('appTitle');
      titleEl.title = t('appTitle');
      subEl.textContent = t('appSub');
      subEl.title = t('appSub');
      updateEnvBadge();
      document.getElementById('search').placeholder = t('toolbarSearch');
      document.getElementById('itemSearch').placeholder = t('sidebarSearch');
      document.getElementById('reportDateFilter').placeholder = t('sidebarDate');
      const itemFilter = document.getElementById('itemFilter');
      itemFilter.options[0].text = t('sidebarStatusAll');
      itemFilter.options[1].text = t('sidebarStatusPassed');
      itemFilter.options[2].text = t('sidebarStatusFailed');
      // 「存在警告」选项由 features.warnings 控制：关闭时直接隐藏（不能用 disabled，
      // 否则用户会以为是暂时不可用；同时下拉框仍需选到有效值）。
      // hidden / disabled / display:none 三管齐下：`<option hidden>` 在 Chrome / Edge 生效，
      // Firefox 依赖 display:none，Safari 老版本对两者都不可靠但至少 option 不可选。
      const warnOpt = itemFilter.options[3];
      if (warnOpt) {
        const warnOn = warningsEnabled();
        warnOpt.text = t('sidebarStatusWarn');
        warnOpt.hidden = !warnOn;
        warnOpt.disabled = !warnOn;
        warnOpt.style.display = warnOn ? '' : 'none';
        if (!warnOn && itemFilter.value === 'WARN') itemFilter.value = 'ALL';
      }
      document.getElementById('platformFilterBtn').textContent = t('sidebarPlatform') + ' ▾';
      document.getElementById('productFilterBtn').textContent = t('sidebarProduct') + ' ▾';
      // 侧栏排序下拉（原始顺序 / Item Id / Item Id(平台)，分升 / 降序）的选项与提示。
      // 选项顺序与取值以 core.js 的 SIDEBAR_SORTS 为准，这里只负责按当前语言写文案。
      const sortSelEl = document.getElementById('itemSort');
      if (sortSelEl) {
        const sortKeys = {
          'raw': 'sidebarSortRaw',
          'id-asc': 'sidebarSortIdAsc', 'id-desc': 'sidebarSortIdDesc',
          'pid-asc': 'sidebarSortPidAsc', 'pid-desc': 'sidebarSortPidDesc',
        };
        SIDEBAR_SORTS.forEach(function (v, i) {
          if (sortSelEl.options[i]) sortSelEl.options[i].text = t(sortKeys[v]);
        });
        sortSelEl.title = t('sidebarSortTitle');
        sortSelEl.setAttribute('aria-label', t('sidebarSortTitle'));
      }
      const copyBtnEl = document.getElementById('itemCopyBtn');
      if (copyBtnEl) copyBtnEl.textContent = t('sidebarCopy') + ' ▾';
      document.querySelectorAll('.report-cat').forEach(function (b) {
        const k = b.getAttribute('data-cat');
        const key = k === 'charts' ? 'reportCatCharts' : (k === 'files' ? 'reportCatFiles' : 'reportCatNote');
        b.title = t(key);
        b.setAttribute('aria-label', t(key));
      });
      // 批次 dock 无障碍标签 / 顶部折叠按钮提示 / 页脚示例数据说明（原先写死在 HTML 里，不随语言切换）。
      const dockEl = document.getElementById('batchDock');
      if (dockEl) dockEl.setAttribute('aria-label', t('batchDockLabel'));
      const topCollapseEl = document.getElementById('topCollapse');
      if (topCollapseEl) topCollapseEl.title = document.body.classList.contains('top-collapsed') ? t('topExpandTitle') : t('topCollapseTitle');
      const sideCollapseEl = document.getElementById('sideCollapse');
      if (sideCollapseEl) { sideCollapseEl.title = t('sideCollapseTitle'); sideCollapseEl.setAttribute('aria-label', t('sideCollapseTitle')); }
      const sideExpandEl = document.getElementById('sideExpand');
      if (sideExpandEl) { sideExpandEl.title = t('sideExpandTitle'); sideExpandEl.setAttribute('aria-label', t('sideExpandTitle')); }
      const noteEl = document.getElementById('sampleDataNote');
      if (noteEl) noteEl.textContent = t('sampleDataNote');
      document.getElementById('sidebarTitle').textContent = t('sidebarTitle');
      document.getElementById('healthBtn').textContent = t('healthBtn');
      const taskBtnEl = document.getElementById('taskNewBtn');
      if (taskBtnEl) {
        // 按钮文案走 i18n：中文「新报告验证」/ 繁體「新報告驗證」/ English "New Validation"
        taskBtnEl.textContent = t('taskNewBtn');
        taskBtnEl.title = t('taskNewTitle');
        taskBtnEl.setAttribute('aria-label', t('taskNewTitle'));
      }
      const exportBtnEl = document.getElementById('exportBtn');
      if (exportBtnEl) { exportBtnEl.textContent = t('exportBtn'); exportBtnEl.title = t('exportBtn'); exportBtnEl.setAttribute('aria-label', t('exportBtn')); }
      document.getElementById('globalSearchBtn').textContent = t('globalSearch');
      document.getElementById('helpBtn').title = t('helpTitle');
      document.getElementById('helpBtn').setAttribute('aria-label', t('helpTitle'));
      const clearPrefsBtn = document.getElementById('clearPrefsBtn');
      if (clearPrefsBtn) {
        clearPrefsBtn.title = t('clearPrefsBtn');
        clearPrefsBtn.setAttribute('aria-label', t('clearPrefsBtn'));
      }
      const homeBtn = document.getElementById('homeBtn');
      if (homeBtn) {
        homeBtn.title = t('homeBtn');
        homeBtn.setAttribute('aria-label', t('homeBtn'));
      }
      document.getElementById('themeSelect').title = t('themeLabel');
      document.getElementById('langSelect').title = t('langLabel');
      document.getElementById('search').setAttribute('aria-label', t('toolbarSearch'));
      document.getElementById('itemSearch').setAttribute('aria-label', t('sidebarSearch'));
      document.getElementById('reportDateFilter').setAttribute('aria-label', t('sidebarDate'));
      document.getElementById('healthBtn').setAttribute('aria-label', t('healthBtn'));
      document.getElementById('themeSelect').setAttribute('aria-label', t('themeLabel'));
      document.getElementById('langSelect').setAttribute('aria-label', t('langLabel'));
      document.getElementById('platformFilterBtn').setAttribute('aria-label', t('sidebarPlatform'));
      document.getElementById('productFilterBtn').setAttribute('aria-label', t('sidebarProduct'));
      document.getElementById('sidebar').setAttribute('aria-label', t('sidebarTitle'));
      const ts = document.getElementById('themeSelect');
      ts.options.length = 0;
      THEMES.forEach(function (th) { const o = document.createElement('option'); o.value = th[0]; o.textContent = t(th[1]); ts.appendChild(o); });
      ts.value = THEME;
      document.getElementById('langSelect').value = LANG;
      // 页面语言跟着走：屏幕阅读器发音、:lang() 选择器与中英混排换行都依赖它
      document.documentElement.lang = LANG;
    }
    function setLang(lang) { LANG = lang; applyStaticText(); render(); renderBatchDock(); renderBatchPanel(); renderBatchBadge(); renderForceBanner(); savePrefs(); }

    /* ---------- 忽略配置（服务端持久化，按租户隔离；localStorage 仅作镜像） ---------- */
    const IGNORE_STORAGE_KEY = 'reportValidationIgnoreConfig.v1';   // 基名（实际键见 storageKey）
    let IGNORE_CONFIG = {};
    async function loadIgnoreConfig() {
      try {
        const res = await fetch(IGNORE_CONFIG_URL, { cache: 'no-store' });
        if (res.ok) {
          const norm = normalizeIgnoreConfig(await res.json());
          if (norm) { IGNORE_CONFIG = norm; IGNORE_ACTIVE_URL = IGNORE_CONFIG_URL; IGNORE_ETAG = res.headers.get('etag') || ''; saveIgnoreConfigLocal(); return; }
        }
      } catch (e) {}
      IGNORE_ACTIVE_URL = IGNORE_CONFIG_URL;
      try { IGNORE_CONFIG = JSON.parse(localStorage.getItem(storageKey(IGNORE_STORAGE_KEY)) || '{}'); }
      catch (e) { IGNORE_CONFIG = {}; }
    }

    /* ---------- 最近批次：索引加载 / 渲染 / 切换 ---------- */
    function resolveUrl(base, rel) {
      if (!rel) return '';
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rel)) return rel;
      try { return new URL(rel, base).href; } catch (e) { return rel; }
    }
    function indexBaseUrl() {
      try { return new URL(BATCHES_INDEX_URL, location.href).href; } catch (e) { return location.href; }
    }
    let BATCH_HELP_URL = 'batch-help.json';
    let BATCH_HELP = null;
    async function loadBatchHelp() {
      try {
        const res = await fetch(BATCH_HELP_URL, { cache: 'no-store' });
        if (!res.ok) return;
        const d = await res.json();
        if (d && typeof d === 'object') BATCH_HELP = d;
      } catch (e) {}
    }
    function openBatchHelp() {
      const lang = BATCH_HELP && BATCH_HELP[LANG] ? BATCH_HELP[LANG] : (BATCH_HELP ? BATCH_HELP['zh-CN'] : null);
      let body = '';
      if (lang && Array.isArray(lang.sections)) {
        body = lang.sections.map(function (s) {
          let html = '<div class="hd-block"><h4>' + esc(s.h || '') + '</h4>';
          if (Array.isArray(s.p)) html += s.p.map(function (x) { return '<p>' + esc(x) + '</p>'; }).join('');
          if (Array.isArray(s.items)) html += '<ul>' + s.items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
          if (s.code) html += '<pre>' + esc(s.code) + '</pre>';
          return html + '</div>';
        }).join('');
      } else {
        body = '<p>' + esc(t('batchHelp')) + '</p>';
      }
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML =
        '<div class="modal batch-help"><div class="modal-head"><h3>' + esc(lang && lang.title ? lang.title : t('batchHelp')) + '</h3><button class="modal-close" aria-label="' + t('closeLabel') + '">✕</button></div>' +
        '<div class="modal-body">' + body + '</div></div>';
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop || e.target.closest('.modal-close')) backdrop.remove();
      });
      document.body.appendChild(backdrop);
    }
    async function loadBatchesIndex() {
      BATCHES_INDEX = { batches: [] };
      BATCH_STATE.loaded = false;
      try {
        const idx = await fetchJSONCached(BATCHES_INDEX_URL);
        if (idx && Array.isArray(idx.batches)) BATCHES_INDEX = idx;
      } catch (e) {}
      prunePinnedBatch();
      BATCH_STATE.loaded = true;
    }
    // 批次能否加载：只看批次元数据里的 formatVersion 是否在 config.compatibleApiVersions 内。
    // 未声明 formatVersion 的批次按生成器写出的当前版本（DEFAULT_API_VERSION）处理。
    function batchCompatible(b) {
      const v = b && b.formatVersion !== undefined && b.formatVersion !== null ? b.formatVersion : DEFAULT_API_VERSION;
      return apiVersionSupported(v, COMPATIBLE_API_VERSIONS);
    }
    function batchSortVal(b) { return String(b.executedAt || b.date || ''); }
    function isBatchPending(b) { return !!(b && BATCH_STATE.pendingDeletes[b.batchId]); }
    function isNewBatch(b) { return !!(b && NEW_BATCH_IDS[b.batchId]); }
    // 可用批次：未进入「待删除」状态、且未被软删除 -> 可加载 / 收藏 / 删除 / 钉住。
    function usableBatches() { return BATCHES_INDEX.batches.filter(function (b) { return !isBatchPending(b) && !b.deleted; }); }
    // 当前「批次范围」下的批次集合（不含客户端待删除批次）：
    //   'all'        全部批次（不含已软删除的批次）
    //   'compat'     仅看兼容
    //   'allDeleted' 全部批次(含已删除)：额外纳入 deleted 批次，仅可查看详情 / 排序 / 搜索
    function scopeBatches() {
      const list = BATCHES_INDEX.batches.filter(function (b) { return !isBatchPending(b); });
      return BATCH_STATE.batchScope === 'allDeleted' ? list : list.filter(function (b) { return !b.deleted; });
    }
    function scopeCompatOnly() { return BATCH_STATE.batchScope === 'compat'; }
    // 当前范围下的批次数量：「仅看兼容」只统计兼容批次（不含搜索 / 日期 / 环境 / 标签筛选）。
    function scopeCount() {
      const list = scopeBatches();
      return scopeCompatOnly() ? list.filter(batchCompatible).length : list.length;
    }
    function pendingBatches() { return BATCHES_INDEX.batches.filter(function (b) { return isBatchPending(b); }); }
    function batchQueryMatcher(q) {
      const s = String(q == null ? '' : q).trim();
      if (!s) return null;
      let regex = false, text = s;
      if (/^regex:/i.test(s)) { regex = true; text = s.slice(6).trim(); }
      if (!text) return null;
      if (regex) {
        try { const re = new RegExp(text, 'i'); return function (hay) { return re.test(String(hay == null ? '' : hay)); }; } catch (e) {}
      }
      const lower = text.toLowerCase();
      return function (hay) { return String(hay == null ? '' : hay).toLowerCase().indexOf(lower) !== -1; };
    }
    function visibleBatches(opts) {
      // opts.skipTags：忽略标签筛选（标签面板用它算「其它筛选之后」的候选与计数）。
      const skipTags = !!(opts && opts.skipTags);
      const dRaw = BATCH_STATE.date.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(dRaw) ? dRaw : '';
      const nameM = batchQueryMatcher(BATCH_STATE.search);
      const cmdM = batchQueryMatcher(BATCH_STATE.cmd);
      const descM = batchQueryMatcher(BATCH_STATE.desc);
      const list = scopeBatches().filter(function (b) {
        if (scopeCompatOnly() && !batchCompatible(b)) return false;
        if (nameM && !nameM((b.batchName || '') + ' ' + (b.batchId || ''))) return false;
        if (cmdM && !cmdM(((b.commandLine || []).concat(b.argv || [])).join(' '))) return false;
        if (descM && !descM(b.description || '')) return false;
        if (d) {
          const bd = String(b.date || String(b.executedAt || '').slice(0, 10));
          if (bd !== d) return false;
        }
        if (BATCH_STATE.env && String(b.reportEnv || '') !== BATCH_STATE.env) return false;
        if (!skipTags && !batchTagMatch(b.tags, BATCH_STATE.tags, BATCH_STATE.tagMode)) return false;
        return true;
      });
      list.sort(function (a, b) { return BATCH_STATE.sortDir * batchSortVal(a).localeCompare(batchSortVal(b)); });
      return list;
    }
    function recentBatches() {
      return usableBatches().slice().filter(function (b) {
        return scopeCompatOnly() ? batchCompatible(b) : true;
      }).sort(function (a, b) {
        return batchSortVal(b).localeCompare(batchSortVal(a));
      }).slice(0, BATCH_STATE.recentCount);
    }
    function formatBatchTime(s) {
      const d = new Date(s);
      if (isNaN(d.getTime())) return s;
      const p = function (n) { return (n < 10 ? '0' : '') + n; };
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }
    function batchSummaryText(b) {
      const s = b.summary || {};
      const parts = [];
      if (typeof s.items === 'number') parts.push(s.items + ' ' + t('batchItems'));
      return parts.join(' · ');
    }
    function batchScanTimeText() {
      const g = BATCHES_INDEX.generatedAt;
      if (!g) return '';
      const d = new Date(g);
      if (isNaN(d.getTime())) return '';
      const p = function (n) { return (n < 10 ? '0' : '') + n; };
      return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }
    function batchBadgesHTML(b, opts) {
      const o = opts || {};
      const compat = batchCompatible(b);
      const deleted = !!b.deleted;
      const pinned = isPinned(b);
      const tags = Array.isArray(b.tags) ? b.tags : [];
      // 兼容性样式与数据合并到第一个「版本号」标签（不再单独展示版本兼容/不兼容标签）。
      let out = '<span class="b-badge bv ' + (compat ? 'ok' : 'bad') + '" title="' + esc(compat ? t('batchCompat') : t('batchIncompat')) + '">v' + esc(String(b.formatVersion)) + '</span>';
      if (b.creationType === 'sample') out += '<span class="b-badge sample">Sample</span>';
      if (deleted) out += '<span class="b-badge del">🗑 ' + t('batchDeletedBadge') + '</span>';
      if (isNewBatch(b)) out += '<span class="b-badge new">' + t('batchNew') + '</span>';
      if (pinned) out += '<span class="b-badge pin" title="' + t('pinTitle') + '">📌 ' + t('pinLabel') + '</span>';
      if (b.reportEnv) out += '<span class="b-badge benv">' + esc(b.reportEnv) + '</span>';
      tags.forEach(function (tag) { out += '<span class="b-badge tag" title="' + esc(tag) + '">' + esc(tag) + '</span>'; });
      // item 数量标签仅在列表卡片中展示（详情视图与之保持一致，但不含该标签）。
      if (o.withItems) {
        const sum = batchSummaryText(b);
        if (sum) out += '<span class="b-badge bsum">' + esc(sum) + '</span>';
      }
      return out;
    }
    function batchItemHTML(b) {
      const compat = batchCompatible(b);
      const deleted = !!b.deleted;
      const active = BATCH_STATE.active && BATCH_STATE.active.batchId === b.batchId;
      const pending = isBatchPending(b);
      const title = deleted ? t('batchDeletedHint') : (BATCH_STATE.detailMode === 'quick' ? t('batchQuickHint') : '');
      const desc = (typeof b.description === 'string' && b.description.trim()) ? b.description.trim() : '';
      const descLine = desc.split('\n')[0].trim();
      const descHTML = descLine ? '<div class="bi-desc" title="' + esc(desc) + '">' + esc(descLine) + '</div>' : '';
      let infoBtn = '';
      if (BATCH_STATE.detailMode === 'modal' && !pending) {
        infoBtn = '<button class="bi-info" data-binfor="' + esc(b.batchId) + '" title="' + t('batchInfo') + '" aria-label="' + t('batchInfo') + '">ℹ</button>';
      }
      const pinned = isPinned(b);
      // 已删除批次：不渲染任何修改操作（收藏 / 删除 / 钉住），也不参与待删除流程。
      const actions = deleted
        ? ''
        : pending
        ? '<div class="bi-actions"><button class="bi-act undo" data-batch-undo="' + esc(b.batchId) + '">' + t('batchDeleteUndo') + '</button>' +
          '<button class="bi-act confirm" data-batch-confirm="' + esc(b.batchId) + '">' + t('batchDeleteConfirm') + '</button></div>'
        : '<span class="bi-actions2">' +
          (active ? '<button class="bi-pin' + (pinned ? ' on' : '') + '" data-batch-pin="' + esc(b.batchId) + '" title="' + (pinned ? t('pinUnpinTitle') : t('pinTitle')) + '" aria-label="' + (pinned ? t('pinUnpinTitle') : t('pinTitle')) + '">' + (pinned ? '📌' : '📍') + '</button>' : '') +
          (compat ? '<button class="bi-edit" data-batch-edit="' + esc(b.batchId) + '" title="' + t('batchEdit') + '" aria-label="' + t('batchEdit') + '">✎</button>' : '') +
          '<button class="bi-fav' + (isBatchFavorited(b) ? ' on' : '') + '" data-batch-fav="' + esc(b.batchId) + '" title="' + t('favAdd') + '" aria-label="' + t('favAdd') + '">' + (isBatchFavorited(b) ? '★' : '☆') + '</button>' +
          ((isBatchFavorited(b) || pinned) ? '' : '<button class="bi-del" data-batch-del="' + esc(b.batchId) + '" title="' + t('batchDelete') + '" aria-label="' + t('batchDelete') + '">✕</button>') +
          '</span>';
      const dataAttr = pending ? 'data-batch-pending="' + esc(b.batchId) + '"' : 'data-batch="' + esc(b.batchId) + '"';
      return '<div class="batch-item' + (deleted ? ' deleted' : '') + (active ? ' active' : '') + (compat ? '' : ' incompat') + (pending ? ' deleting' : '') + '" ' + dataAttr + (pending ? '' : ' role="button" tabindex="0"') + (title && !pending ? ' title="' + title + '"' : '') + '>' +
        '<div class="bi-top"><span class="bi-name">' + esc(b.batchName || b.batchId) + '</span>' + infoBtn + actions + '</div>' +
        '<div class="bi-time">' + esc(formatBatchTime(b.executedAt)) + '</div>' +
        descHTML +
        '<div class="bi-badges">' + batchBadgesHTML(b, { withItems: true }) + '</div></div>';
    }
    function batchPagerHTML(p, pages) {
      const from = Math.max(1, p - 1), to = Math.min(pages, p + 1);
      let parts = [];
      if (pages > 3) parts.push('<button class="pg" data-bpage="1"' + (p === 1 ? ' disabled' : '') + '>«</button>');
      parts.push('<button class="pg" data-bpage="' + (p - 1) + '"' + (p === 1 ? ' disabled' : '') + '>‹</button>');
      for (let i = from; i <= to; i++) parts.push('<button class="pg' + (i === p ? ' cur' : '') + '" data-bpage="' + i + '">' + i + '</button>');
      parts.push('<button class="pg" data-bpage="' + (p + 1) + '"' + (p === pages ? ' disabled' : '') + '>›</button>');
      if (pages > 3) parts.push('<button class="pg" data-bpage="' + pages + '"' + (p === pages ? ' disabled' : '') + '>»</button>');
      return parts.join('') + '<span class="pg-info">' + p + '/' + pages + '</span>';
    }
    /* ---------- 清除本地缓存（按租户作用域） ----------
     * 作用域键清单与判定均为纯函数（便于 Node 单测）：
     *   - localStorage：5 个基名（偏好 / 上次批次 / 置顶 / 忽略镜像 / 收藏镜像）+ 作用域后缀；
     *   - IndexedDB：租户模式只清 `tenant:<id>:` 前缀，非租户模式只清非租户项（不会误删其它租户缓存）。
     * 只删当前作用域内的项，不使用 storage.clear()，不动同源下其它租户或其它应用的数据。
     */
    function localCacheKeys(tenantId) {
      const bases = [PREF_STORAGE_KEY, BATCH_STORAGE_KEY, PIN_STORAGE_KEY, IGNORE_STORAGE_KEY, FAV_STORAGE_KEY];
      return bases.map(function (b) { return tenantId ? b + '@' + tenantId : b; });
    }
    function clearLocalCacheStorage(storage, tenantId) {
      const removed = [];
      localCacheKeys(tenantId).forEach(function (k) {
        try {
          if (storage.getItem(k) !== null) { storage.removeItem(k); removed.push(k); }
        } catch (e) { /* 隐私模式下 storage 可能抛错：忽略单键失败 */ }
      });
      return removed;
    }
    // IDB 缓存 key：租户模式为 `tenant:<id>:<url>`，非租户为原 URL。
    function idbKeyInScope(key, tenantId) {
      const k = String(key == null ? '' : key);
      if (!tenantId) return k.indexOf('tenant:') !== 0;
      return k.indexOf('tenant:' + tenantId + ':') === 0;
    }
    // 按作用域逐条删除 IndexedDB 缓存（游标判定，不删库 → 不影响其它租户）。
    function clearLocalCacheIdb(tenantId) {
      return openIdb().then(function (db) {
        if (!db) return 0;
        return new Promise(function (resolve) {
          let n = 0;
          const done = function () { resolve(n); };
          try {
            const tx = db.transaction('files', 'readwrite');
            const req = tx.objectStore('files').openCursor();
            req.onsuccess = function () {
              const cur = req.result;
              if (!cur) return;
              if (idbKeyInScope(cur.key, tenantId)) { cur.delete(); n++; }
              cur.continue();
            };
            req.onerror = done;
            tx.oncomplete = done;
            tx.onerror = done;
            tx.onabort = done;
          } catch (e) { done(); }
        });
      });
    }
    // 站点根地址（不含查询参数与深链接）：顶栏「主页」与启动失败提示共用。
    function webRootUrl() {
      try {
        if (location.origin && location.origin !== 'null') return location.origin + location.pathname;
      } catch (e) {}
      return location.pathname || '/';
    }
    // 轻量操作反馈：显示在视口顶部，自动消失（重载后随之消失，不做持久化）。
    let TOAST_TIMER = null;
    function showToast(msg) {
      let el = document.getElementById('appToast');
      if (!el) {
        el = document.createElement('div');
        el.id = 'appToast';
        el.className = 'app-toast';
        el.setAttribute('role', 'status');
        (document.body || document.documentElement).appendChild(el);
      }
      el.textContent = msg;
      if (TOAST_TIMER) clearTimeout(TOAST_TIMER);
      TOAST_TIMER = setTimeout(function () { if (el.parentNode) el.remove(); }, 2600);
    }
    // 清除当前作用域的本地「偏好记忆」（localStorage 5 项 + IndexedDB 数据缓存）：
    // 无需二次确认，直接执行；给出完成反馈后重载（内存态无法就地复原）。
    function clearLocalCacheNow() {
      const removed = clearLocalCacheStorage(window.localStorage, TENANT_ID);
      showToast((TENANT_ID ? t('clearPrefsDone') : t('clearPrefsDoneDefault')).replace('{id}', TENANT_ID || ''));
      try {
        console.info('[cache] 已清除本地偏好记忆（作用域：' + (TENANT_ID ? 'tenant:' + TENANT_ID : 'default') + '）：localStorage ' + removed.length + ' 项');
      } catch (e) {}
      clearLocalCacheIdb(TENANT_ID).then(function (n) {
        try { console.info('[cache] IndexedDB 数据缓存已清除 ' + n + ' 项'); } catch (e) {}
        setTimeout(function () { location.reload(); }, 900);
      });
    }

    // 多批次（统计 / 导出）入口图标：**左右分半**——左半三根柱 = 统计，右半向下箭头 + 落地线 = 导出，
    // 中间一条淡分隔线；一眼看出这个入口同时管「统计」和「导出」（原来的三层叠放像复制按钮，含义太泛）。
    // 内联 SVG 用 currentColor 跟随按钮配色（入口按钮带主题色强调）。
    const MULTI_ICON_SVG = '<svg class="mb-ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
      '<path d="M12 4.2v15.4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" opacity=".4"/>' +
      '<path d="M4 19v-4.4M6.6 19v-7.6M9.2 19v-10.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
      '<path d="M18 4.4v8.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
      '<path d="M15.4 10.7l2.6 2.8 2.6-2.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M14.2 19h7.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
      '</svg>';
    function renderBatchDock() {
      const dock = document.getElementById('batchDock');
      if (!dock) return;
      const rec = recentBatches();
      let chips = '';
      rec.forEach(function (b) {
        const active = BATCH_STATE.active && BATCH_STATE.active.batchId === b.batchId;
        const day = String(b.date || '').slice(-2);
        const compat = batchCompatible(b);
        const fav = isBatchFavorited(b);
        const pinned = isPinned(b);
        const fresh = isNewBatch(b);
        // 角标不能放在 <button> 内部：Chromium 会把 button 自身的背景绘制在其内部内容
        // （含定位子元素）之上，星标 / 圆点的内嵌部分会被方块底色盖掉。
        // 因此外面套一层 .bd-slot（position: relative），把方块和角标作为兄弟节点，
        // 角标（在 DOM 中靠后）自然绘制在方块上层；角标设 pointer-events: none，
        // 点击 / 悬停仍然穿透到方块上。
        // 角标纯粹是视觉装饰（pointer-events: none 时 title 也不会弹），状态改由方块的
        // aria-label 表达，角标本身加 aria-hidden，避免读屏单独念出「★」。
        // 顺序与视觉优先级一致（新增 > 置顶 > 收藏 > 不兼容），读屏念出的第一项就是角标上的那一项。
        const states = [];
        if (fresh) states.push(t('batchNew'));
        if (pinned) states.push(t('pinTitle'));
        if (fav) states.push(t('bdFavAria'));
        if (!compat) states.push(t('batchIncompat'));
        const label = b.batchName + ' · ' + formatBatchTime(b.executedAt) + (states.length ? ' · ' + states.join(' · ') : '');
        // 角标统一挂左上角，且同一时刻最多只显示一个：优先级 新增 > 置顶 > 收藏 ★ > 版本不兼容，
        // 优先级低的状态不再换角位显示（判定见 core.js 的 dockBadgeOf()）。
        const badge = dockBadgeOf({ fresh: fresh, pinned: pinned, fav: fav, compatible: compat });
        chips += '<span class="bd-slot">' +
          '<button class="bd-chip' + (active ? ' active' : '') + '" data-batch="' + esc(b.batchId) + '" aria-label="' + esc(label) + '">' + esc(day || '?') + '</button>' +
          dockBadgeHTML(badge) +
          '</span>';
      });
      if (!chips && usableBatches().length) chips = '<span class="bd-empty" title="' + t('batchNoCompat') + '">' + t('batchNoCompat') + '</span>';
      dock.innerHTML =
        '<div class="bd-grip" id="batchGrip" title="' + t('batchDragHint') + '" aria-label="' + t('batchDragHint') + '">⋮⋮</div>' +
        '<button class="bd-btn' + (BATCH_STATE.expanded ? ' on' : '') + '" id="batchToggle" title="' + t('batchToggle') + '" aria-label="' + t('batchToggle') + '">☰</button>' +
        '<div class="bd-sep"></div>' +
        '<div class="bd-recent">' + chips + '</div>' +
        '<div class="bd-sep"></div>' +
        '<button class="bd-btn" id="batchRefreshDock" title="' + t('batchRefresh') + '" aria-label="' + t('batchRefresh') + '">' + (BATCH_STATE.scanning ? '<span class="spin">⟳</span>' : '⟳') + '</button>' +
        '<button class="bd-btn' + (BATCH_STATE.favoritesOpen ? ' on' : '') + '" id="favToggle" title="' + t('favoritesTitle') + '" aria-label="' + t('favoritesTitle') + '">★</button>' +
        // 多批次（合并统计 / 合并导出）入口：放在收藏夹按钮下方（与单批次功能互不影响）
        (multiFeatureOn('all') ? '<button class="bd-btn is-multi" id="multiDockBtn" title="' + t('multiBatchEntry') + '" aria-label="' + t('multiBatchEntry') + '">' + MULTI_ICON_SVG + '</button>' : '') +
        (APP_FEATURES.batchHelp ? '<button class="bd-btn" id="batchHelpBtn" title="' + t('batchHelp') + '" aria-label="' + t('batchHelp') + '">?</button>' : '');
    }
    function renderBatchPanel() {
      const panel = document.getElementById('batchPanel');
      if (!panel) return;
      // 先剔除已不存在的已选标签（批次被编辑 / 重扫 / 删除），避免「筛出 0 条却看不出原因」。
      pruneBatchTags();
      const envs = [];
      scopeBatches().forEach(function (b) {
        const e = String(b.reportEnv || '').trim();
        if (e && envs.indexOf(e) === -1) envs.push(e);
      });
      const envOpts = '<option value="">' + t('batchEnvAll') + '</option>' +
        envs.map(function (e) { return '<option value="' + esc(e) + '"' + (BATCH_STATE.env === e ? ' selected' : '') + '>' + esc(e) + '</option>'; }).join('');
      panel.innerHTML =
        '<div class="bp-head"><span class="bp-title">' + t('batchTitle') + '</span>' +
        '<span class="bp-count"' + (BATCHES_INDEX.generatedAt ? ' title="' + esc(t('batchScannedAt') + ' ' + batchScanTimeText()) + '"' : '') + '>' + scopeCount() + '</span>' +
        (function () {
          const scope = BATCH_STATE.batchScope;
          const label = scope === 'compat' ? t('batchCompatOnly') : (scope === 'allDeleted' ? t('batchAllDeleted') : t('batchAll'));
          const icon = scope === 'compat' ? '✓' : (scope === 'allDeleted' ? '🗑' : '≡');
          return '<button class="bp-compat' + (scope === 'all' ? '' : ' on') + (scope === 'allDeleted' ? ' del' : '') + '" id="batchCompatFilter" title="' + esc(label) + '" aria-label="' + esc(label) + '"><span class="bp-ico' + (scope === 'all' ? '' : ' sm') + '">' + icon + '</span></button>';
        })() +
        '<button class="bp-collapse" id="batchSideFlip" title="' + t('batchSideFlip') + '" aria-label="' + t('batchSideFlip') + '">⇄</button>' +
        '<button class="bp-collapse" id="batchClose" title="' + t('batchClose') + '" aria-label="' + t('batchClose') + '">' + (BATCH_STATE.side === 'right' ? '⟩' : '⟨') + '</button></div>' +
        '<div class="bp-controls">' +
        '<div class="bp-toggle-row">' +
        '<button class="bp-search-toggle" id="batchSearchToggle" title="' + t('batchSearchLabel') + '">' + t('batchSearchLabel') + ' ' + (BATCH_STATE.searchCollapsed ? '▸' : '▾') + '</button>' +
        '<button class="bp-search-toggle" id="batchFiltersToggle" title="' + t('batchFiltersLabel') + '">' + t('batchFiltersLabel') + ' ' + (BATCH_STATE.filtersCollapsed ? '▸' : '▾') + '</button>' +
        '<span class="bp-toggle-spacer"></span>' +
        '<button class="bp-cal" id="batchSort" title="' + t('batchSortLabel') + '：' + (BATCH_STATE.sortDir === 1 ? t('batchSortAsc') : t('batchSortDesc')) + '" aria-label="' + t('batchSortLabel') + '">' + (BATCH_STATE.sortDir === 1 ? '↑' : '↓') + '</button>' +
        '<button class="bp-cal" id="batchRefresh" title="' + t('batchRefresh') + '" aria-label="' + t('batchRefresh') + '">' + (BATCH_STATE.scanning ? '<span class="spin">⟳</span>' : '⟳') + '</button>' +
        // 多批次入口：与「重新扫描」同一行（与单批次健康总览/导出一模一样，是一个独立入口）
        (multiFeatureOn('all') ? '<button class="bp-cal is-multi" id="batchMultiBtn" title="' + t('multiBatchEntry') + '" aria-label="' + t('multiBatchEntry') + '">' + MULTI_ICON_SVG + '</button>' : '') +
        '</div>' +
        (BATCH_STATE.searchCollapsed ? '' :
          '<div class="bp-search"><input type="search" id="batchSearch" placeholder="' + t('batchSearch') + '" value="' + esc(BATCH_STATE.search) + '"><button class="bp-clear" id="batchSearchClear" title="' + t('batchNone') + '">✕</button></div>' +
          '<div class="bp-search"><input type="search" id="batchCmd" placeholder="' + t('batchCmdSearch') + '" value="' + esc(BATCH_STATE.cmd) + '"><button class="bp-clear" id="batchCmdClear" title="' + t('batchNone') + '">✕</button></div>' +
          '<div class="bp-search"><input type="search" id="batchDesc" placeholder="' + t('batchDescSearch') + '" value="' + esc(BATCH_STATE.desc) + '"><button class="bp-clear" id="batchDescClear" title="' + t('batchNone') + '">✕</button></div>') +
        (BATCH_STATE.filtersCollapsed ? '' :
          '<div class="bp-row">' +
          '<input type="text" id="batchDate" placeholder="' + t('batchDate') + '" value="' + esc(BATCH_STATE.date) + '" maxlength="10" inputmode="numeric">' +
          '<button class="bp-cal" id="batchDateCal" title="' + t('batchDate') + '" aria-label="' + t('batchDate') + '">📅</button>' +
          '<button class="bp-clear" id="batchDateClear" title="' + t('batchDateClearLabel') + '">✕</button>' +
          '</div>' +
          '<div class="bp-date-hint"></div>' +
          '<div class="bp-row"><select id="batchEnv" title="' + t('batchEnv') + '">' + envOpts + '</select></div>' +
          '<div class="bp-row">' + batchTagButtonHTML() + '</div>') +
        '</div>' +
        '<div class="bp-notice" id="batchNotice"' + (BATCH_STATE.notice ? '' : ' hidden') + '>' +
        '<span class="bp-notice-text">' + esc(BATCH_STATE.notice || '') + '</span>' +
        '<button class="bp-notice-close" id="batchNoticeClose" title="' + t('closeLabel') + '" aria-label="' + t('closeLabel') + '">✕</button>' +
        '</div>' +
        // 激活筛选标签：位于批次列表上方的独立区域（在拖动标记之上，不随列表高度拖拽变化）。
        '<div class="bp-chips" id="batchChips"></div>' +
        '<div class="chip-count" id="batchMatchCount"></div>' +
        '<div class="bp-resize top" id="batchResizeTop" title="' + t('batchResizeHint') + '" aria-label="' + t('batchResizeHint') + '">⠿</div>' +
        '<div class="bp-pending-bar" id="batchPendingBar" hidden></div>' +
        '<div class="bp-list" id="batchList"></div>' +
        '<div class="bp-pager" id="batchPager"></div>' +
        '<div class="bp-resize" id="batchResize" title="' + t('batchResizeHint') + '" aria-label="' + t('batchResizeHint') + '">⠿</div>';
      renderBatchList();
      renderBatchPendingBar();
      positionBatchPanel();
      updateBatchDateHint();
    }
    /* ---------- 按标签筛选（多选 + 可切换「任一 / 全部」） ----------
     * 候选来自**当前范围 + 其它已应用筛选（不含标签本身）**的批次 → 每行的 N 就是「勾上它能看到几条」。
     * 交互与侧栏「平台 / 产品 / Trade ID ▾」同一范式（openPopover + 复选列表）：
     *   勾选 / 切换模式只重绘**浮层内部**并调 renderBatchList()，**不**重建 .bp-controls
     *   （否则按钮被替换、浮层锚点与 .active 态丢失，表现为浮层闪一下重开）。
     * 候选少于 TAG_PANEL_SEARCH_MIN 时直接平铺；达到阈值才出现搜索框（始终同一套交互，不切形态）。
     * ------------------------------------------------------------------ */
    const TAG_PANEL_SEARCH_MIN = 11;
    function batchTagCandidates() {
      return batchTagFacets(visibleBatches({ skipTags: true }));
    }
    // 已选标签里若已没有任何批次再用它（批次被编辑 / 重扫 / 删除）→ 移除；选空后回到「任一」。
    function pruneBatchTags() {
      if (!BATCH_STATE.tags.length) return;
      const live = {};
      batchTagFacets(scopeBatches()).forEach(function (f) { live[f.tag] = true; });
      const kept = BATCH_STATE.tags.filter(function (tg) { return live[tg] === true; });
      if (kept.length !== BATCH_STATE.tags.length) BATCH_STATE.tags = kept;
      if (!BATCH_STATE.tags.length) BATCH_STATE.tagMode = 'any';
    }
    function batchTagButtonLabel() {
      const n = BATCH_STATE.tags.length;
      return t('batchTagLabel') + (n ? ' · ' + n : '') + ' ▾';
    }
    function batchTagButtonHTML() {
      const n = BATCH_STATE.tags.length;
      return '<button class="side-multi bp-tag-btn' + (n ? ' has-filter' : '') + '" id="batchTagBtn" type="button"' +
        ' aria-haspopup="menu" title="' + esc(t('batchTagFilter')) + '">' + esc(batchTagButtonLabel()) + '</button>';
    }
    function updateBatchTagButton() {
      const btn = document.getElementById('batchTagBtn');
      if (!btn) return;
      btn.textContent = batchTagButtonLabel();
      btn.classList.toggle('has-filter', BATCH_STATE.tags.length > 0);
    }
    function openBatchTagPanel(btn) {
      if (btn.classList.contains('active')) { closePopover(); return; }
      const modeBtn = function (mode, label) {
        const on = BATCH_STATE.tagMode === mode;
        return '<button type="button" class="bp-tag-mode-btn' + (on ? ' active' : '') + '" data-tag-mode="' + mode + '"' +
          ' aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(label) + '</button>';
      };
      const html =
        '<div class="bp-tag-search" id="bpTagSearchWrap" hidden><input type="search" id="bpTagSearch" placeholder="' +
        esc(t('batchTagSearch')) + '"></div>' +
        '<div class="bp-tag-list" id="bpTagList"></div>' +
        // 操作行只留全选 / 清空 / 已选 N；模式切换挂到标题行右侧（见下方 titleEl）。
        '<div class="bp-tag-act">' +
        '<button type="button" data-tag-act="all">' + t('batchTagSelectAll') + '</button>' +
        '<button type="button" data-tag-act="none">' + t('batchTagClear') + '</button>' +
        '<span class="bp-tag-sel" id="bpTagSel"></span></div>';
      const pop = openPopover(btn, html, t('batchTagFilter'), 260);
      // 「或 / 与」挂在标题行右侧（与「按标签筛选」同一行），尺寸向标题文字看齐。
      const titleEl = pop.querySelector('.popover-title');
      if (titleEl) {
        titleEl.classList.add('bp-tag-title');
        titleEl.insertAdjacentHTML('beforeend',
          '<span class="bp-tag-mode" title="' + esc(t('batchTagModeTip')) + '">' +
          modeBtn('any', t('batchTagModeAny')) + modeBtn('all', t('batchTagModeAll')) + '</span>');
      }
      const listEl = pop.querySelector('#bpTagList');
      const selEl = pop.querySelector('#bpTagSel');
      const searchWrap = pop.querySelector('#bpTagSearchWrap');
      const searchEl = pop.querySelector('#bpTagSearch');
      // 候选与计数在打开时算一次（计数口径不含标签本身，因此勾选动作不会让数字跳动）。
      const cands = batchTagCandidates();
      if (cands.length >= TAG_PANEL_SEARCH_MIN) searchWrap.hidden = false;
      const renderRows = function () {
        const q = (searchEl.value || '').trim().toLowerCase();
        const shown = q ? cands.filter(function (c) { return c.tag.toLowerCase().indexOf(q) !== -1; }) : cands;
        listEl.innerHTML = shown.length
          ? shown.map(function (c) {
            return '<label class="col-option bp-tag-opt">' +
              '<input type="checkbox" data-tag="' + esc(c.tag) + '"' + (BATCH_STATE.tags.indexOf(c.tag) !== -1 ? ' checked' : '') + '> ' +
              '<span class="bp-tag-name">' + esc(c.tag) + '</span>' +
              '<span class="bp-tag-count">' + c.count + '</span></label>';
          }).join('')
          : '<div class="pop-empty">' + t('batchTagEmpty') + '</div>';
        selEl.textContent = t('batchTagSelected').replace('{N}', BATCH_STATE.tags.length);
      };
      renderRows();
      // 勾选后：更新状态 → 重绘列表与 chips（renderBatchList 内部会调 renderBatchChips）→ 更新按钮徽标。
      const applyChange = function () {
        if (!BATCH_STATE.tags.length) BATCH_STATE.tagMode = 'any';
        BATCH_STATE.page = 1;
        renderBatchList();
        updateBatchTagButton();
        pop.querySelectorAll('[data-tag-mode]').forEach(function (b) {
          const on = b.getAttribute('data-tag-mode') === BATCH_STATE.tagMode;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        selEl.textContent = t('batchTagSelected').replace('{N}', BATCH_STATE.tags.length);
      };
      pop.addEventListener('change', function (e) {
        const cb = e.target.closest('input[data-tag]');
        if (!cb) return;
        const tag = cb.getAttribute('data-tag');
        const idx = BATCH_STATE.tags.indexOf(tag);
        if (cb.checked && idx === -1) BATCH_STATE.tags.push(tag);
        else if (!cb.checked && idx !== -1) BATCH_STATE.tags.splice(idx, 1);
        applyChange();
      });
      pop.addEventListener('input', function (e) {
        if (e.target && e.target.id === 'bpTagSearch') renderRows();
      });
      pop.addEventListener('click', function (e) {
        const modeEl = e.target.closest('[data-tag-mode]');
        if (modeEl) { BATCH_STATE.tagMode = modeEl.getAttribute('data-tag-mode'); applyChange(); return; }
        const act = e.target.closest('[data-tag-act]');
        if (!act) return;
        BATCH_STATE.tags = act.getAttribute('data-tag-act') === 'all' ? cands.map(function (c) { return c.tag; }) : [];
        renderRows();
        applyChange();
      });
      pop.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.stopPropagation(); closePopover(); } });
    }

    // 批次日期提示：仅在未指定具体日期时展示「N 个批次日期（有数据）」（与侧栏报告日期提示一致）。
    function updateBatchDateHint() {
      const el = document.querySelector('#batchPanel .bp-date-hint');
      if (!el) return;
      if (BATCH_STATE.date.trim()) { el.textContent = ''; return; }
      const dates = {};
      scopeBatches().forEach(function (b) { dates[String(b.date || '')] = true; });
      el.textContent = Object.keys(dates).length + ' ' + t('batchDateHint');
    }
    function renderBatchPendingBar() {
      const el = document.getElementById('batchPendingBar');
      if (!el) return;
      const pending = pendingBatches();
      if (!pending.length) { el.hidden = true; el.innerHTML = ''; return; }
      el.hidden = false;
      el.innerHTML = '<div class="bp-pending-head">' + t('batchPendingDelete') + ' · ' + pending.length + '</div>' +
        pending.map(function (b) { return batchItemHTML(b); }).join('');
    }
    function markBatchPending(id) {
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === id; });
      if (b && b.deleted) return;
      if (b && isBatchFavorited(b)) { setBatchNotice(t('favDeleteBlocked')); return; }
      if (b && isPinned(b)) { setBatchNotice(t('pinDeleteBlocked')); return; }
      BATCH_STATE.pendingDeletes[id] = true;
      renderBatchPanel(); renderBatchDock();
    }
    function unmarkBatchPending(id) {
      delete BATCH_STATE.pendingDeletes[id];
      renderBatchPanel(); renderBatchDock();
    }
    async function confirmBatchDelete(id) {
      try {
        // 经统一入口回写（带 If-Match 乐观并发；冲突时提示并重放一次）。
        const out = await postBatchMeta({ batchId: id, deleted: true });
        if (!out.res.ok || !out.json || out.json.ok !== true) {
          throw new Error(out.json && out.json.error ? out.json.error : ('HTTP ' + out.res.status));
        }
      } catch (e) {
        setBatchNotice(t('batchDeleteError') + ' ' + (e && e.message ? e.message : e));
        return;
      }
      delete BATCH_STATE.pendingDeletes[id];
      // 软删除：批次仍保留在索引中（带 deleted 标记），默认范围不再展示，
      // 「全部批次(含已删除)」范围仍可见（仅查看，不可加载/修改）。
      BATCHES_INDEX.batches.forEach(function (b) { if (b.batchId === id) b.deleted = true; });
      if (PINNED_BATCH_ID === id) { PINNED_BATCH_ID = null; savePinnedId(); }
      if (BATCH_STATE.active && BATCH_STATE.active.batchId === id) { BATCH_STATE.active = null; saveBatchActive(); }
      setBatchNotice('');
      renderBatchPanel(); renderBatchDock(); renderBatchBadge(); renderForceBanner();
    }

    /* ---------- 批次元数据写回的乐观并发（If-Match） ----------
     * POST /api/batch 是**字段级补丁**（只覆盖请求里出现的字段），但多会话并发写同一字段仍会互相覆盖，
     * 因此写回前先取该批次 batch-meta.json 的当前 ETag（GET /api/batch），写回时作为 If-Match 发回；
     * 服务端发现与服务端当前文件不一致则返回 409（不写入）并回传最新 etag。
     * 409 处理与忽略配置同一套思路：提示 + 用服务端返回的最新 ETag **重放一次**
     * （补丁语义下重放是安全的：其它会话改动的字段不会被本请求覆盖）。 */
    const BATCH_META_ETAG = {};        // batchId -> etag（'' 表示该批次还没有 batch-meta.json）
    async function batchMetaEtag(batchId) {
      if (BATCH_META_ETAG[batchId] !== undefined) return BATCH_META_ETAG[batchId];
      try {
        const res = await fetch('/api/batch?id=' + encodeURIComponent(batchId), { cache: 'no-store' });
        const j = await res.json().catch(function () { return null; });
        if (res.ok && j && j.ok === true && typeof j.etag === 'string') {
          BATCH_META_ETAG[batchId] = j.etag;
          return j.etag;
        }
      } catch (e) {}
      return undefined;               // 取不到就不带 If-Match（服务端按无校验处理，行为与旧版一致）
    }
    // 回写批次元数据（统一入口）：自动带 If-Match；409 时提示并重放一次。
    async function postBatchMeta(payload) {
      const batchId = payload && payload.batchId;
      const send = function (ifMatch) {
        const body = Object.assign({}, payload);
        if (ifMatch !== undefined) body.ifMatch = ifMatch;
        return fetch('/api/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
          .then(function (r) {
            return r.json().catch(function () { return null; }).then(function (j) { return { res: r, json: j }; });
          });
      };
      let out = await send(batchId ? await batchMetaEtag(batchId) : undefined);
      if (out.res.status === 409 && batchId) {
        if (out.json && typeof out.json.etag === 'string') BATCH_META_ETAG[batchId] = out.json.etag;
        setBatchNotice(t('batchMetaConflict'));
        out = await send(BATCH_META_ETAG[batchId]);
      }
      if (out.res.ok && out.json && batchId && typeof out.json.etag === 'string') {
        BATCH_META_ETAG[batchId] = out.json.etag;   // 写回成功后同步最新 etag，后续写回无需再取
      }
      return out;
    }

    /* ---------- 收藏夹（按包名 aa.bb.cc 分层折叠） ---------- */
    const FAV_STORAGE_KEY = 'reportValidationFavorites.v1';   // 基名（实际键见 storageKey）
    let FAVORITES = {};
    let FAV_COLLAPSED = {};
    let FAV_SEARCH = '';
    // 加载时的 ETag：回写时作为 If-Match 发回（乐观并发，避免多会话互相覆盖）。
    let FAV_ETAG = '';
    async function loadFavorites() {
      // 优先读取服务端共享收藏（多用户一致）；失败则回退 localStorage。
      try {
        const res = await fetch('/api/favorites', { cache: 'no-store' });
        if (res.ok) {
          const j = await res.json();
          if (j && j.ok === true && j.favorites && typeof j.favorites === 'object' && !Array.isArray(j.favorites)) {
            FAVORITES = j.favorites;
            FAV_ETAG = j.etag || '';
            try { localStorage.setItem(storageKey(FAV_STORAGE_KEY), JSON.stringify(FAVORITES)); } catch (e) {}
            return;
          }
        }
      } catch (e) {}
      try { FAVORITES = JSON.parse(localStorage.getItem(storageKey(FAV_STORAGE_KEY)) || '{}'); } catch (e) { FAVORITES = {}; }
      if (!FAVORITES || typeof FAVORITES !== 'object' || Array.isArray(FAVORITES)) FAVORITES = {};
    }
    // 保存收藏树：返回 Promise<boolean>（true = 服务端已落库）。
    // 调用方必须等 true 之后再回写 batch-meta 的 favorite 标记，避免「收藏夹没存上、星标却写了」的半成功状态。
    function saveFavorites() {
      try { localStorage.setItem(storageKey(FAV_STORAGE_KEY), JSON.stringify(FAVORITES)); } catch (e) {}
      const body = { favorites: FAVORITES };
      if (FAV_ETAG) body.ifMatch = FAV_ETAG;
      return fetch('/api/favorites', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(function (r) {
          if (r.status === 409) {
            console.warn('[favorites] 保存冲突（409）：已重新加载服务端收藏夹');
            setBatchNotice(t('saveConflict'));
            return loadFavorites().then(function () { refreshFavoriteViews(); return false; });
          }
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json().catch(function () { return null; }).then(function (j) {
            if (j && j.etag) FAV_ETAG = j.etag;
            return true;
          });
        })
        .catch(function (e) {
          console.warn('[favorites] 保存失败：', e);
          setBatchNotice(t('favSaveFailed'));
          return false;
        });
    }
    function favPkgList() { return Object.keys(FAVORITES).sort(); }
    function isValidPkg(pkg) { return /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/.test(String(pkg || '').trim()); }
    // 收藏标记回写批次元数据（服务端持久化，扫描后仍在索引中体现）。返回 Promise<boolean>。
    // 失败时回滚内存里的 favorite，避免「界面显示已收藏、索引里其实没有」。
    function setBatchFavoriteFlag(batchId, flag) {
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === batchId; });
      const prev = b ? !!b.favorite : false;
      if (b) b.favorite = flag;
      return postBatchMeta({ batchId: batchId, favorite: flag })
        .then(function (out) {
          if (!out || !out.res || !out.res.ok) throw new Error('HTTP ' + (out && out.res ? out.res.status : '?'));
          // 元数据已落盘但索引重建失败：星标会滞后到下次扫描（服务端已打 warn）。
          if (out.json && out.json.indexRebuilt === false) {
            console.warn('[favorites] 收藏标记已写入，但批次索引重建失败：星标可能滞后到下次扫描');
          }
          return true;
        })
        .catch(function (e) {
          console.warn('[favorites] 批次元数据写回失败：', e);
          if (b) b.favorite = prev;
          setBatchNotice(t('favFlagFailed'));
          refreshFavoriteViews();
          return false;
        });
    }
    // 收藏状态：元数据 favorite 为冗余缓存（索引可能滞后），收藏夹树为权威来源，任一命中即为已收藏。
    function isBatchFavorited(b) { return !!(b && (b.favorite || favoriteCountFor(b.batchId) > 0)); }
    // 该批次存在哪些收藏包（一个批次可被收藏到多个包）。
    function favPkgsFor(batchId) {
      return Object.keys(FAVORITES).filter(function (pkg) {
        return (FAVORITES[pkg] || []).some(function (f) { return f.batchId === batchId; });
      });
    }
    function favoriteCountFor(batchId) { return favPkgsFor(batchId).length; }
    // 收藏项自带 batchName 快照：批次改名后同步更新（否则收藏夹仍显示旧名）。
    function syncFavoriteBatchName(batchId, name) {
      let changed = false;
      Object.keys(FAVORITES).forEach(function (pkg) {
        (FAVORITES[pkg] || []).forEach(function (f) {
          if (f.batchId === batchId && f.batchName !== name) { f.batchName = name; changed = true; }
        });
      });
      return changed;
    }
    // 收藏状态变化后统一刷新受影响视图：收藏夹面板 + 批次列表 + dock 小图标 +「当前批次」徽章。
    // 尤其是当前批次被收藏/取消收藏时，徽章上的 ★ 标记必须同步（否则会遗留旧标记）。
    function refreshFavoriteViews() {
      renderFavoritesPanel();
      renderBatchPanel();
      renderBatchDock();
      renderBatchBadge();
    }
    // 从所有收藏包中移除该批次（收藏按钮取消收藏 / 收藏项 ✕ 共用）。
    // 先落库收藏树，成功后才清 meta 标记；保存失败则回滚内存（避免「星标没了、收藏还在」或反之）。
    function removeBatchFromFavorites(batchId) {
      const snapshot = JSON.parse(JSON.stringify(FAVORITES));
      let changed = false;
      Object.keys(FAVORITES).forEach(function (pkg) {
        const before = FAVORITES[pkg] || [];
        const after = before.filter(function (f) { return f.batchId !== batchId; });
        if (after.length !== before.length) {
          changed = true;
          if (after.length) FAVORITES[pkg] = after;
          else delete FAVORITES[pkg];
        }
      });
      hideBatchQuickDetail();
      if (changed) {
        saveFavorites().then(function (ok) {
          if (!ok) { FAVORITES = snapshot; refreshFavoriteViews(); return; }
          if (favoriteCountFor(batchId) === 0) setBatchFavoriteFlag(batchId, false);
        });
      } else {
        setBatchFavoriteFlag(batchId, false);
      }
      refreshFavoriteViews();
      return changed;
    }
    // 取消收藏二次确认（已收藏批次再次点击收藏按钮）。
    function openRemoveFavoriteDialog(batchId) {
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === batchId; });
      const pkgs = favPkgsFor(batchId);
      if (!b) return;
      if (!pkgs.length) { removeBatchFromFavorites(batchId); return; }
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML =
        '<div class="modal" style="max-width:420px"><div class="modal-head"><h3>' + t('favRemoveTitle') + '</h3><button class="modal-close" aria-label="' + t('closeLabel') + '">✕</button></div>' +
        '<div class="modal-body">' +
        '<div class="fav-add-batch">' + esc(b.batchName || b.batchId) + '</div>' +
        '<div class="fav-add-hint">' + t('favRemoveBody') + '</div>' +
        '<div class="fav-remove-pkgs">' + esc(pkgs.join('、')) + '</div>' +
        '<div class="fav-add-actions"><button class="tool-btn danger" data-fav-unfav="1">' + t('favRemoveConfirm') + '</button><button class="tool-btn" data-fav-uncancel="1">' + t('cancel') + '</button></div>' +
        '</div></div>';
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop || e.target.closest('.modal-close') || e.target.closest('[data-fav-uncancel]')) { backdrop.remove(); return; }
        if (e.target.closest('[data-fav-unfav]')) {
          backdrop.remove();
          removeBatchFromFavorites(batchId);
        }
      });
      document.body.appendChild(backdrop);
    }
    // 收藏按钮：未收藏 -> 选择包名加入收藏；已收藏 -> 二次确认后取消收藏。
    function toggleBatchFavorite(batchId) {
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === batchId; });
      if (!b) return;
      if (isBatchFavorited(b)) openRemoveFavoriteDialog(batchId);
      else openAddFavoriteDialog(batchId);
    }
    function addFavorite(batchId, pkg) {
      pkg = String(pkg || '').trim();
      if (!isValidPkg(pkg)) return { ok: false, error: t('favInvalidPkg') };
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === batchId; });
      if (!b) return { ok: false, error: t('favBatchMissing') };
      if (b.deleted) return { ok: false, error: t('batchDeletedBlocked') };
      if (isBatchPending(b)) return { ok: false, error: t('favPendingBlocked') };
      const snapshot = JSON.parse(JSON.stringify(FAVORITES));
      if (!FAVORITES[pkg]) FAVORITES[pkg] = [];
      if (!FAVORITES[pkg].some(function (f) { return f.batchId === batchId; })) {
        FAVORITES[pkg].push({ batchId: batchId, batchName: b.batchName || b.batchId, date: b.date || '', executedAt: b.executedAt || '', savedAt: new Date().toISOString() });
        // 先落库收藏树，成功后才回写 meta 标记；失败则回滚内存并提示（避免半成功）。
        saveFavorites().then(function (ok) {
          if (!ok) { FAVORITES = snapshot; refreshFavoriteViews(); return; }
          setBatchFavoriteFlag(batchId, true);
        });
      } else {
        setBatchFavoriteFlag(batchId, true);
      }
      refreshFavoriteViews();
      return { ok: true };
    }
    function removeFavorite(pkg, batchId) {
      if (!FAVORITES[pkg]) return;
      const snapshot = JSON.parse(JSON.stringify(FAVORITES));
      FAVORITES[pkg] = FAVORITES[pkg].filter(function (f) { return f.batchId !== batchId; });
      if (!FAVORITES[pkg].length) delete FAVORITES[pkg];
      saveFavorites().then(function (ok) {
        if (!ok) { FAVORITES = snapshot; refreshFavoriteViews(); return; }
        if (favoriteCountFor(batchId) === 0) setBatchFavoriteFlag(batchId, false);
      });
      refreshFavoriteViews();
    }
    function favoriteBatchExists(batchId) {
      return BATCHES_INDEX.batches.some(function (b) { return b.batchId === batchId && !b.deleted; });
    }
    // 收藏项的批次状态（决定徽章）：missing（不存在/已软删除）优先于 incompat（版本不兼容）。
    // 具体判定见 core.js 的 favoriteStateOf()（纯函数，带单测）。
    function favBatchState(batchId) {
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === batchId; });
      return favoriteStateOf(b, !!b && batchCompatible(b));
    }
    function favStateBadgeHTML(state) {
      if (state === 'missing') return '<span class="fav-missing-badge" title="' + t('favMissing') + '">' + t('favMissing') + '</span>';
      if (state === 'incompat') return '<span class="fav-incompat-badge" title="' + t('batchIncompat') + '">' + t('favIncompat') + '</span>';
      return '';
    }
    function favItemsHTML(items, pkg) {
      return (items || []).map(function (f) {
        const state = favBatchState(f.batchId);
        const savedHint = t('favSavedAt') + ' ' + formatBatchTime(f.savedAt);
        return '<div class="fav-item' + (state === 'missing' ? ' missing' : state === 'incompat' ? ' incompat' : '') + '">' +
          '<button class="fav-load" data-fav-load="' + esc(f.batchId) + '" title="' + esc(savedHint + ' · ' + t('favClickHint')) + '">' + esc(f.batchName) + '</button>' +
          favStateBadgeHTML(state) +
          '<button class="fav-remove" data-fav-remove="' + esc(f.batchId) + '" data-fav-pkg="' + esc(pkg) + '" title="' + t('favRemove') + '">✕</button>' +
          '</div>';
      }).join('');
    }
    function favTreeHTML() {
      const root = { children: {} };
      favPkgList().forEach(function (pkg) {
        const segs = pkg.split('.');
        let node = root;
        segs.forEach(function (seg) {
          if (!node.children[seg]) node.children[seg] = { name: seg, children: {} };
          node = node.children[seg];
        });
        node.pkg = pkg;
      });
      function walk(node, depth, path) {
        let out = '';
        Object.keys(node.children || {}).sort().forEach(function (seg) {
          const child = node.children[seg];
          const full = path ? path + '.' + seg : seg;
          const collapsed = !!FAV_COLLAPSED[full];
          const hasKids = Object.keys(child.children || {}).length > 0;
          const items = child.pkg ? (FAVORITES[child.pkg] || []) : [];
          const chev = (hasKids || items.length) ? (collapsed ? '▸' : '▾') : '·';
          out += '<div class="fav-node">' +
            '<button class="fav-toggle" data-fav-pkg="' + esc(full) + '" style="padding-left:' + (10 + depth * 14) + 'px">' + chev + ' ' + esc(seg) + (items.length ? ' <span class="fav-count">' + items.length + '</span>' : '') + '</button>';
          if (!collapsed && child.pkg && items.length) out += '<div class="fav-items">' + favItemsHTML(items, child.pkg) + '</div>';
          if (!collapsed) out += walk(child, depth + 1, full);
          out += '</div>';
        });
        return out;
      }
      return walk(root, 0, '');
    }
    // 收藏搜索：按「包名 + 批次名」简易匹配，返回扁平结果列表。
    function favSearchResultsHTML(q) {
      const lower = String(q || '').trim().toLowerCase();
      const out = [];
      favPkgList().forEach(function (pkg) {
        const pkgMatch = pkg.toLowerCase().indexOf(lower) !== -1;
        (FAVORITES[pkg] || []).forEach(function (f) {
          const nameMatch = String(f.batchName || '').toLowerCase().indexOf(lower) !== -1;
          if (pkgMatch || nameMatch) {
            const state = favBatchState(f.batchId);
            out.push('<div class="fav-item' + (state === 'missing' ? ' missing' : state === 'incompat' ? ' incompat' : '') + '">' +
              '<span class="fav-pkg-tag" title="' + esc(pkg) + '">' + esc(pkg) + '</span>' +
              '<button class="fav-load" data-fav-load="' + esc(f.batchId) + '" title="' + esc(t('favSavedAt') + ' ' + formatBatchTime(f.savedAt) + ' · ' + t('favClickHint')) + '">' + esc(f.batchName) + '</button>' +
              favStateBadgeHTML(state) +
              '<button class="fav-remove" data-fav-remove="' + esc(f.batchId) + '" data-fav-pkg="' + esc(pkg) + '" title="' + t('favRemove') + '">✕</button>' +
              '</div>');
          }
        });
      });
      return out.length ? out.join('') : '<div class="empty">' + t('favEmpty') + '</div>';
    }
    function renderFavoritesPanel() {
      const panel = document.getElementById('favoritesPanel');
      if (!panel) return;
      if (!BATCH_STATE.favoritesOpen) { panel.hidden = true; return; }
      panel.hidden = false;
      const count = favPkgList().reduce(function (n, pkg) { return n + (FAVORITES[pkg] || []).length; }, 0);
      const searching = !!(FAV_SEARCH && FAV_SEARCH.trim());
      const searchBar = count > 8
        ? '<div class="fav-searchbar"><input class="pop-control" id="favSearch" placeholder="' + t('favSearchPlaceholder') + '" value="' + esc(FAV_SEARCH) + '"><button class="fav-search-clear" id="favSearchClear" title="' + t('filterClear') + '" aria-label="' + t('filterClear') + '">✕</button></div>'
        : '';
      const body = count
        ? (searching ? favSearchResultsHTML(FAV_SEARCH) : favTreeHTML())
        : '<div class="empty">' + t('favEmpty') + '</div>';
      panel.innerHTML =
        '<div class="bp-head"><span class="bp-title">' + t('favoritesTitle') + '</span>' +
        '<span class="bp-count">' + count + '</span>' +
        '<button class="bp-collapse" id="favClose" title="' + t('batchClose') + '" aria-label="' + t('batchClose') + '">⟨</button></div>' +
        searchBar +
        '<div class="fav-tree">' + body + '</div>';
    }
    function toggleFavoritesPanel(force) {
      BATCH_STATE.favoritesOpen = force !== undefined ? force : !BATCH_STATE.favoritesOpen;
      if (BATCH_STATE.favoritesOpen) {
        BATCH_STATE.expanded = false;
        const bp = document.getElementById('batchPanel');
        if (bp) bp.hidden = true;
      }
      renderFavoritesPanel();
      renderBatchDock();
    }
    // 收藏版本不兼容批次前的警告提示。
    function confirmFavoriteIncompatible(b) {
      const body = t('favIncompatBody').replace('{v}', 'v' + b.formatVersion).replace('{list}', 'v' + COMPATIBLE_API_VERSIONS.join(', v'));
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML =
        '<div class="modal" style="max-width:460px"><div class="modal-head"><h3>' + t('favIncompatTitle') + '</h3><button class="modal-close" aria-label="' + t('closeLabel') + '">✕</button></div>' +
        '<div class="modal-body"><p>' + esc(body) + '</p>' +
        '<div class="bulk-actions"><button class="bulk-btn danger" data-fav-force="1">' + t('favIncompatConfirm') + '</button>' +
        '<button class="bulk-btn cancel" data-fav-force="0">' + t('batchForceCancel') + '</button></div></div></div>';
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop || e.target.closest('.modal-close')) { backdrop.remove(); return; }
        const btn = e.target.closest('[data-fav-force]');
        if (!btn) return;
        backdrop.remove();
        if (btn.getAttribute('data-fav-force') === '1') openAddFavoriteDialogInner(b.batchId);
      });
      document.body.appendChild(backdrop);
    }
    function openAddFavoriteDialog(batchId) {
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === batchId; });
      if (!b) return;
      if (!batchCompatible(b)) { confirmFavoriteIncompatible(b); return; }
      openAddFavoriteDialogInner(batchId);
    }
    function openAddFavoriteDialogInner(batchId) {
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === batchId; });
      if (!b) return;
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML =
        '<div class="modal" style="max-width:420px"><div class="modal-head"><h3>' + t('favAddTitle') + '</h3><button class="modal-close" aria-label="' + t('closeLabel') + '">✕</button></div>' +
        '<div class="modal-body">' +
        '<div class="fav-add-batch">' + esc(b.batchName || b.batchId) + '</div>' +
        '<input class="pop-control" id="favPkgInput" placeholder="' + t('favPkgPlaceholder') + '" value="">' +
        '<div class="fav-add-hint">' + t('favPkgHint') + '</div>' +
        '<div class="fav-add-actions"><button class="tool-btn" id="favSave">' + t('favSave') + '</button><button class="tool-btn" data-fav-cancel="1">' + t('cancel') + '</button></div>' +
        '</div></div>';
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop || e.target.closest('.modal-close') || e.target.closest('[data-fav-cancel]')) { backdrop.remove(); return; }
        if (e.target.closest('#favSave')) {
          const pkg = backdrop.querySelector('#favPkgInput').value;
          const r = addFavorite(batchId, pkg);
          if (r.ok) { backdrop.remove(); renderFavoritesPanel(); renderBatchPanel(); }
          else alert(r.error);
        }
      });
      document.body.appendChild(backdrop);
      const input = backdrop.querySelector('#favPkgInput');
      input.focus(); input.select();
    }
    // 批次列表上方的激活筛选标签（与主列表 #filterChips 同一套样式与「清除全部」规则）。
    let BATCH_FILTERS = [];
    function batchActiveFilters() {
      const list = [];
      if (BATCH_STATE.search.trim()) list.push({ label: t('batchSearchLabel') + ': ' + BATCH_STATE.search.trim(), clear: function () { BATCH_STATE.search = ''; } });
      if (BATCH_STATE.cmd.trim()) list.push({ label: t('batchCmdSearch') + ': ' + BATCH_STATE.cmd.trim(), clear: function () { BATCH_STATE.cmd = ''; } });
      if (BATCH_STATE.desc.trim()) list.push({ label: t('batchDescSearch') + ': ' + BATCH_STATE.desc.trim(), clear: function () { BATCH_STATE.desc = ''; } });
      if (BATCH_STATE.date.trim()) list.push({ label: t('batchDate') + ': ' + BATCH_STATE.date.trim(), clear: function () { BATCH_STATE.date = ''; } });
      if (BATCH_STATE.env) list.push({ label: t('batchEnv') + ': ' + BATCH_STATE.env, clear: function () { BATCH_STATE.env = ''; } });
      // 标签：每个已选标签一条 chip（与侧栏多选筛选一致，✕ 只移除该标签）；
      // 「全部」模式额外一条可点掉的 chip（点掉就回到「任一」）。
      if (BATCH_STATE.tagMode === 'all' && BATCH_STATE.tags.length) {
        list.push({ label: t('batchTagModeAllChip'), clear: function () { BATCH_STATE.tagMode = 'any'; } });
      }
      BATCH_STATE.tags.forEach(function (tg) {
        list.push({
          label: t('batchTagLabel') + ': ' + tg,
          clear: function () {
            const i = BATCH_STATE.tags.indexOf(tg);
            if (i !== -1) BATCH_STATE.tags.splice(i, 1);
            if (!BATCH_STATE.tags.length) BATCH_STATE.tagMode = 'any';
          },
        });
      });
      return list;
    }
    function renderBatchChips(total) {
      const el = document.getElementById('batchChips');
      if (!el) return;
      BATCH_FILTERS = batchActiveFilters();
      const html = BATCH_FILTERS.map(function (f, i) {
        return '<span class="filter-chip">' + esc(f.label) + '<button data-bchip="' + i + '" title="' + t('filterClearThis') + '">✕</button></span>';
      }).join('');
      const clearAll = BATCH_FILTERS.length > 1
        ? '<button class="filter-clear-all" data-bchip-all="1" title="' + t('clearAllFilters') + '">' + t('clearAllFilters') + '</button>'
        : '';
      el.innerHTML = html + clearAll;
      renderChipMatchCount('batchMatchCount', BATCH_FILTERS.length, total);
    }
    // 筛选标签下方的「匹配 N 项」小字：仅在确实有标签时显示（无标签 -> 文本置空，元素自动收起）。
    function renderChipMatchCount(elId, filterCount, matches) {
      const el = document.getElementById(elId);
      if (!el) return;
      const n = typeof matches === 'number' ? matches : 0;
      el.textContent = filterCount > 0 ? t('chipMatchCount').replace('{N}', n) : '';
    }
    // 清除全部批次筛选标签，并重置搜索 / 日期 / 环境 / 标签筛选状态与分页。
    function clearAllBatchFilters() {
      BATCH_STATE.search = '';
      BATCH_STATE.cmd = '';
      BATCH_STATE.desc = '';
      BATCH_STATE.date = '';
      BATCH_STATE.env = '';
      BATCH_STATE.tags = [];
      BATCH_STATE.tagMode = 'any';
      BATCH_STATE.page = 1;
      renderBatchPanel();
    }
    function renderBatchList() {
      const listEl = document.getElementById('batchList');
      const pagerEl = document.getElementById('batchPager');
      if (!listEl) return;
      const list = visibleBatches();
      renderBatchChips(list.length);
      const total = list.length;
      const pages = Math.max(1, Math.ceil(total / BATCH_STATE.pageSize));
      if (BATCH_STATE.page > pages) BATCH_STATE.page = pages;
      let slice, footer = '';
      if (BATCH_STATE.listMode === 'lazy') {
        const limit = BATCH_STATE.page * BATCH_STATE.pageSize;
        slice = list.slice(0, limit);
        if (total > limit) footer = '<button class="load-more" data-bloadmore="1">' + t('loadMore') + '（' + (total - limit) + '）</button>';
        else if (total > BATCH_STATE.pageSize) footer = '<span class="pg-info">' + t('allLoaded') + ' · ' + total + '</span>';
      } else {
        const start = (BATCH_STATE.page - 1) * BATCH_STATE.pageSize;
        slice = list.slice(start, start + BATCH_STATE.pageSize);
        if (total > BATCH_STATE.pageSize) footer = batchPagerHTML(BATCH_STATE.page, pages);
      }
      BATCH_STATE._slice = slice;
      if (BATCH_STATE.scanning) {
        listEl.innerHTML = batchListSkeletonHTML();
      } else if (!slice.length) {
        listEl.innerHTML = '<div class="empty">' + (scopeCount() ? t('batchEmptyFiltered') : t('batchEmpty')) + '</div>';
      } else {
        renderBatchListVirtual(listEl, slice);
      }
      if (pagerEl) pagerEl.innerHTML = footer;
    }
    function renderBatchListVirtual(listEl, slice) {
      const rowH = BATCH_ROW_H;
      const totalH = slice.length * rowH;
      const viewH = listEl.clientHeight || 400;
      const scrollTop = listEl.scrollTop;
      const overscan = 4;
      const visible = Math.ceil(viewH / rowH) + overscan * 2;
      let first = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
      let last = Math.min(slice.length, first + visible);
      if (last - first < visible) first = Math.max(0, last - visible);
      const topPad = first * rowH;
      const rows = slice.slice(first, last).map(function (b) { return batchItemHTML(b); }).join('');
      listEl.innerHTML = '<div style="height:' + topPad + 'px"></div>' + rows + '<div style="height:' + Math.max(0, totalH - topPad - (last - first) * rowH) + 'px"></div>';
    }
    function batchListSkeletonHTML() {
      let out = '';
      for (let i = 0; i < 6; i++) out += '<div class="bp-sk"><span class="bp-sk-line w55"></span><span class="bp-sk-line w35"></span><span class="bp-sk-line w75"></span></div>';
      return out;
    }
    function scrollBatchListToActive() {
      const listEl = document.getElementById('batchList');
      if (!listEl || !BATCH_STATE.active) return;
      const list = visibleBatches();
      const idx = list.findIndex(function (x) { return x.batchId === BATCH_STATE.active.batchId; });
      if (idx >= 0) {
        const page = Math.floor(idx / BATCH_STATE.pageSize) + 1;
        if (page !== BATCH_STATE.page) { BATCH_STATE.page = page; renderBatchList(); }
        listEl.scrollTop = Math.max(0, idx * BATCH_ROW_H - listEl.clientHeight / 2);
        renderBatchListVirtual(listEl, BATCH_STATE._slice || []);
      }
    }
    let BATCH_LIST_TIMER = null;
    let BD_CARD = null;
    function showBdCard(chip, id) {
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === id; });
      if (!b) return;
      hideBdCard();
      BD_CARD = document.createElement('div');
      BD_CARD.className = 'bd-card';
      BD_CARD.innerHTML =
        '<div class="bdc-name">' + esc(b.batchName || b.batchId) + '</div>' +
        '<div class="bdc-time">' + esc(formatBatchTime(b.executedAt)) + '</div>' +
        '<div class="bdc-badges">' + batchBadgesHTML(b) + '</div>';
      document.body.appendChild(BD_CARD);
      const cr = chip.getBoundingClientRect();
      const cw = BD_CARD.offsetWidth, ch = BD_CARD.offsetHeight;
      let left = BATCH_STATE.side === 'right' ? (cr.left - cw - 10) : (cr.right + 10);
      let top = cr.top + cr.height / 2 - ch / 2;
      left = Math.max(8, Math.min(window.innerWidth - cw - 8, left));
      top = Math.max(8, Math.min(window.innerHeight - ch - 8, top));
      BD_CARD.style.left = left + 'px';
      BD_CARD.style.top = top + 'px';
    }
    function hideBdCard() {
      if (BD_CARD) { BD_CARD.remove(); BD_CARD = null; }
    }
    function setBatchNotice(msg) {
      BATCH_STATE.notice = msg || '';
      const el = document.getElementById('batchNotice');
      if (el) {
        el.hidden = !msg;
        const txt = el.querySelector('.bp-notice-text');
        if (txt) txt.textContent = msg || '';
      }
    }
    function saveBatchActive() {
      try {
        if (BATCH_STATE.active) localStorage.setItem(storageKey(BATCH_STORAGE_KEY), JSON.stringify({ id: BATCH_STATE.active.batchId, forced: BATCH_STATE.forced }));
        else localStorage.removeItem(storageKey(BATCH_STORAGE_KEY));
      } catch (e) {}
    }
    function restoreActiveBatch() {
      try {
        const s = JSON.parse(localStorage.getItem(storageKey(BATCH_STORAGE_KEY)) || 'null');
        if (s && s.id) {
          const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === s.id; });
          if (b) return { batch: b, forced: batchCompatible(b) ? false : !!s.forced };
        }
      } catch (e) {}
      return null;
    }
    function batchById(id) {
      if (!id) return null;
      return BATCHES_INDEX.batches.find(function (x) { return x.batchId === id; }) || null;
    }
    function isPinned(b) { return !!(b && PINNED_BATCH_ID === b.batchId); }
    function loadPinnedId() {
      try {
        const v = JSON.parse(localStorage.getItem(storageKey(PIN_STORAGE_KEY)) || 'null');
        PINNED_BATCH_ID = typeof v === 'string' && v ? v : null;
      } catch (e) { PINNED_BATCH_ID = null; }
    }
    function savePinnedId() {
      try { if (PINNED_BATCH_ID) localStorage.setItem(storageKey(PIN_STORAGE_KEY), JSON.stringify(PINNED_BATCH_ID)); else localStorage.removeItem(storageKey(PIN_STORAGE_KEY)); } catch (e) {}
    }
    function toggleBatchPin(batchId) {
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === batchId; });
      if (!b) return;
      PINNED_BATCH_ID = isPinned(b) ? null : b.batchId;
      savePinnedId();
      renderBatchPanel(); renderBatchDock(); renderBatchBadge();
    }
    // 冷/热启动时优先加载被置顶的批次（存在、未删除且版本兼容时才生效）。
    function restorePinnedBatch() {
      if (!PINNED_BATCH_ID) return null;
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === PINNED_BATCH_ID && !isBatchPending(x) && !x.deleted; });
      if (b && b.dataUrl && batchCompatible(b)) return { batch: b, forced: false };
      return null;
    }
    // 批次被物理删除（重新扫描后索引中不再存在）、被软删除，或**升级数据文件版本后变为不兼容**时，
    // 及时清除置顶状态（不兼容批次不能被默认加载，留着置顶只会让启动回退到一个加载不了的批次）。
    // 存储键走 storageKey()，因此租户模式 / 非租户模式各自作用域都生效。
    function prunePinnedBatch() {
      if (!PINNED_BATCH_ID) return;
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === PINNED_BATCH_ID && !x.deleted; });
      if (!b) { PINNED_BATCH_ID = null; savePinnedId(); return; }
      if (!batchCompatible(b)) {
        PINNED_BATCH_ID = null;
        savePinnedId();
        setBatchNotice(t('pinClearedIncompat'));
      }
    }
    function toggleBatchPanel(force) {
      BATCH_STATE.expanded = force === undefined ? !BATCH_STATE.expanded : !!force;
      // 批次面板与收藏夹互斥：打开批次面板时隐藏收藏夹。
      if (BATCH_STATE.expanded) { BATCH_STATE.favoritesOpen = false; renderFavoritesPanel(); }
      const panel = document.getElementById('batchPanel');
      if (panel) panel.hidden = !BATCH_STATE.expanded;
      renderBatchDock();
      if (BATCH_STATE.expanded) { renderBatchPanel(); scrollBatchListToActive(); }
    }
    function applyBatchSide() {
      document.body.classList.toggle('batch-side-right', BATCH_STATE.side === 'right');
    }
    function toggleBatchSide() {
      BATCH_STATE.side = BATCH_STATE.side === 'right' ? 'left' : 'right';
      applyBatchSide();
      savePrefs();
      renderBatchDock();
      if (BATCH_STATE.expanded) renderBatchPanel();
    }
    function setBatchScanning(v) {
      BATCH_STATE.scanning = !!v;
      document.querySelectorAll('#batchRefreshDock, #batchRefresh').forEach(function (btn) {
        if (!btn) return;
        btn.disabled = v;
        btn.innerHTML = v ? '<span class="spin">⟳</span>' : '⟳';
      });
    }
    let BATCH_PROGRESS = { phase: 'idle', dirCount: 0, batchCount: 0, skipped: 0 };
    function setScanProgress(p) {
      BATCH_PROGRESS = p || { phase: 'idle', dirCount: 0, batchCount: 0, skipped: 0 };
      document.querySelectorAll('#batchRefreshDock, #batchRefresh').forEach(function (btn) {
        if (!btn || !BATCH_STATE.scanning) return;
        const n = BATCH_PROGRESS.batchCount || 0;
        btn.innerHTML = '<span class="spin">⟳</span> <span class="scan-prog">' + n + '</span>';
      });
    }
    let BATCH_RING_TIMER = null;
    function flashBatchRing(fail) {
      const target = BATCH_STATE.expanded ? document.getElementById('batchPanel') : document.getElementById('batchDock');
      if (!target) return;
      target.classList.remove('batch-ring', 'batch-ring-fail');
      void target.offsetWidth;
      target.classList.add('batch-ring');
      if (fail) target.classList.add('batch-ring-fail');
      clearTimeout(BATCH_RING_TIMER);
      BATCH_RING_TIMER = setTimeout(function () { target.classList.remove('batch-ring', 'batch-ring-fail'); }, 1650);
    }
    function positionBatchPanel() {
      const dock = document.getElementById('batchDock');
      const panel = document.getElementById('batchPanel');
      if (!dock || !panel) return;
      if (BATCH_STATE.dockY != null) {
        const dockRect = dock.getBoundingClientRect();
        const panelH = panel.offsetHeight || 0;
        const dockCenter = dockRect.top + dockRect.height / 2;
        let top = (dockCenter < window.innerHeight / 2) ? dockRect.top : (dockRect.bottom - panelH);
        top = Math.max(8, Math.min(window.innerHeight - panelH - 8, top));
        panel.style.top = top + 'px';
        panel.style.translate = '0 0';
      } else {
        panel.style.top = '';
        panel.style.translate = '';
      }
    }
    function openBatchDatePicker(anchor) {
      if (anchor.classList.contains('active')) { closePopover(); return; }
      const counts = {};
      BATCHES_INDEX.batches.forEach(function (b) { const d = String(b.date || ''); if (d) counts[d] = (counts[d] || 0) + 1; });
      const dates = Object.keys(counts).sort().reverse();
      let html = '<div class="date-option' + (!BATCH_STATE.date ? ' active' : '') + '" data-bdate="">' + t('healthAllDates') + '（' + BATCHES_INDEX.batches.length + '）</div>';
      dates.forEach(function (d) {
        html += '<div class="date-option' + (BATCH_STATE.date === d ? ' active' : '') + '" data-bdate="' + esc(d) + '"><span>' + esc(d) + (BATCH_STATE.date === d ? ' ✓' : '') + '</span><span class="date-opt-count">' + counts[d] + '</span></div>';
      });
      const pop = openPopover(anchor, '<div class="date-list">' + html + '</div>', t('batchDate') + '（' + dates.length + '）');
      pop.querySelectorAll('.date-option').forEach(function (el) {
        el.addEventListener('click', function () {
          BATCH_STATE.date = el.getAttribute('data-bdate');
          BATCH_STATE.page = 1;
          closePopover();
          renderBatchPanel();
        });
      });
    }
    function applyBatchDockY() {
      const dock = document.getElementById('batchDock');
      if (!dock) return;
      if (BATCH_STATE.dockY != null) {
        dock.style.top = BATCH_STATE.dockY + 'px';
        dock.style.bottom = 'auto';
        dock.style.transform = 'none';
      } else {
        dock.style.top = '';
        dock.style.bottom = '';
        dock.style.transform = '';
      }
    }
    function applyBatchListH() {
      const panel = document.getElementById('batchPanel');
      if (!panel) return;
      if (BATCH_STATE.listH != null) panel.style.setProperty('--bp-list-h', BATCH_STATE.listH + 'px');
      else panel.style.removeProperty('--bp-list-h');
    }
    function renderBatchBadge() {
      const el = document.getElementById('batchBadge');
      if (!el) return;
      if (APP_FEATURES.recentBatches && BATCH_STATE.active) {
        const b = BATCH_STATE.active;
        el.hidden = false;
        el.innerHTML =
          '<span class="batch-badge-label">' + t('batchCurrentLabel') + '</span>' +
          (BATCH_STATE.forced ? '<span class="batch-badge-warn" title="' + t('batchForcedBanner') + '">⚠</span>' : '') +
          '<span class="batch-badge-text">' + esc(b.batchName || b.batchId) + '</span>' +
          (isPinned(b) ? '<span class="batch-badge-pin" title="' + t('pinTitle') + '">📌</span>' : '') +
          (isBatchFavorited(b) ? '<span class="batch-badge-star" title="' + t('favoritesTitle') + '">★</span>' : '');
        el.title = (b.batchName || b.batchId) + ' · ' + formatBatchTime(b.executedAt);
      } else el.hidden = true;
    }
    function renderForceBanner() {
      const banner = document.getElementById('batchForceBanner');
      if (!banner) return;
      if (BATCH_STATE.active && BATCH_STATE.forced) {
        document.getElementById('batchForceText').textContent = t('batchForcedBanner');
        document.getElementById('batchBackDefault').textContent = t('batchBackDefault');
        banner.hidden = false;
      } else banner.hidden = true;
    }
    // 打开批次（查看详情或加载）：已删除批次只走详情展示，不支持加载。
    function openBatchDetail(anchor, b) {
      if (!b.deleted) { selectBatch(b); return; }
      if (BATCH_STATE.detailMode === 'modal') openBatchInfo(b);
      else showBatchQuickDetail(anchor, b);
    }
    function selectBatch(b) {
      // 已删除（软删除）批次：仅可查看，不可加载。
      if (b && b.deleted) { setBatchNotice(t('batchDeletedBlocked')); return; }
      if (!batchCompatible(b)) { confirmIncompatible(b); return; }
      loadBatch(b, false);
    }
    function confirmIncompatible(b) {
      const body = t('batchForceBody').replace('{v}', 'v' + b.formatVersion).replace('{list}', 'v' + COMPATIBLE_API_VERSIONS.join(', v'));
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML =
        '<div class="modal" style="max-width:460px"><div class="modal-head"><h3>' + t('batchForceTitle') + '</h3><button class="modal-close" aria-label="' + t('closeLabel') + '">✕</button></div>' +
        '<div class="modal-body"><p>' + esc(body) + '</p>' +
        '<div class="bulk-actions"><button class="bulk-btn danger" data-force="1">' + t('batchForceConfirm') + '</button>' +
        '<button class="bulk-btn cancel" data-force="0">' + t('batchForceCancel') + '</button></div></div></div>';
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop || e.target.closest('.modal-close')) { backdrop.remove(); return; }
        const btn = e.target.closest('[data-force]');
        if (!btn) return;
        backdrop.remove();
        if (btn.getAttribute('data-force') === '1') loadBatch(b, true);
      });
      document.body.appendChild(backdrop);
    }
    async function loadBatchData(b, forced, dataUrl) {
      try {
        const res = await fetch(dataUrl, { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const json = await res.json();
        if (!json || !Array.isArray(json.items) || !json.items.length) throw new Error('数据格式无效');
        DATA = normalizeLoaded(json);
        DATA_FILE_URL = dataUrl;
        // 批次标识：健康总览的「统计作用域签名」用它（多批次累计统计的接入点）。
        // 单批次时它只参与内部缓存键，不影响任何统计数字。
        DATA.batchId = (b && b.batchId) ? String(b.batchId) : '';
      } catch (e) {
        console.warn('[batch] 加载失败：', e);
        setBatchNotice(t('batchLoadError') + ' ' + (b.batchName || b.batchId));
        return false;
      }
      const ignoreUrl = b.ignoreUrl ? resolveUrl(indexBaseUrl(), b.ignoreUrl) : '';
      if (ignoreUrl) {
        let ok = false;
        try {
          const r = await fetch(ignoreUrl, { cache: 'no-store' });
          if (r.ok) { const norm = normalizeIgnoreConfig(await r.json()); if (norm) { IGNORE_CONFIG = norm; ok = true; IGNORE_ETAG = r.headers.get('etag') || ''; } }
        } catch (e) {}
        // 回写目标跟随实际加载成功的配置文件：批次级忽略配置回写到该批次目录，否则回退全局配置。
        IGNORE_ACTIVE_URL = ok ? ignoreUrl : IGNORE_CONFIG_URL;
        saveIgnoreConfigLocal();
      } else {
        await loadIgnoreConfig();
      }
      BATCH_STATE.active = b; BATCH_STATE.forced = forced;
      setBatchNotice('');
      saveBatchActive();
      return true;
    }
    async function loadBatch(b, forced, applyUrlAfter) {
      if (BATCH_STATE.loading) return;
      BATCH_STATE.loading = true;
      renderBatchPanel(); renderBatchDock();
      const dataUrl = resolveUrl(indexBaseUrl(), b.dataUrl || '');
      const ok = await loadBatchData(b, forced, dataUrl);
      BATCH_STATE.loading = false;
      if (!ok) { renderBatchPanel(); renderBatchDock(); return; }
      // 加载至主列表后移除「新增」徽章。
      if (NEW_BATCH_IDS[b.batchId]) delete NEW_BATCH_IDS[b.batchId];
      initState();
      await ensureHashItemLoaded(applyUrlAfter);
      if (applyUrlAfter) applyHash(); else clearHash();
      applyDateFilterVisibility();
      render();
      preloadAllItems();
      renderBatchPanel(); renderBatchDock(); renderBatchBadge(); renderForceBanner();
      scrollBatchListToActive();
    }
    async function loadDefaultReport() {
      BATCH_STATE.active = null; BATCH_STATE.forced = false;
      setBatchNotice('');
      saveBatchActive();
      await loadIgnoreConfig();
      DATA = await loadData();
      DATA.batchId = ''; // 默认数据不属于任何批次
      initState();
      // 多文件模式允许空清单（items 为空）：没有 item 可加载时直接渲染空状态，
      // 避免解引用抛 TypeError（曾导致回退提示丢失、hash 与内容不一致）。
      // 加载的是 initState() 选中的那一项（侧栏首项），不是数据文件的第一项。
      if (isMultiMode() && state.itemId) await ensureItemLoaded(state.itemId);
      applyDateFilterVisibility();
      render();
      preloadAllItems();
      renderBatchPanel(); renderBatchDock(); renderBatchBadge(); renderForceBanner();
    }
    // 回退默认数据的统一入口（会话内深链接失效 / 「返回默认数据」按钮）：
    // 任何失败都不再产生未捕获的 Promise 拒绝，并保证提示语可见。
    async function fallbackToDefaultReport(notice) {
      let ok = true;
      try {
        await loadDefaultReport();
      } catch (e) {
        ok = false;
        console.warn('[batch] 回退默认数据失败：', e);
      }
      setBatchNotice(notice || (ok ? '' : t('batchLoadError')));
      return ok;
    }
    async function reloadBatchesIndex() {
      setBatchScanning(true);
      const listEl = document.getElementById('batchList');
      if (listEl) listEl.innerHTML = batchListSkeletonHTML();
      const t0 = Date.now();
      // 先调用扫描接口（自动执行 scan-batches.js），完成后再重新读取批次索引。
      // 同时订阅 /scan/progress SSE，实时展示扫描进度。
      let scanFailed = false;
      let es = null;
      if (SCAN_API_URL) {
        const progressUrl = SCAN_API_URL.replace(/\/scan\/?$/, '/scan/progress');
        try {
          es = new EventSource(progressUrl);
          es.onmessage = function (ev) {
            try { setScanProgress(JSON.parse(ev.data)); } catch (e) {}
          };
        } catch (e) { es = null; }
        try {
          const res = await fetch(SCAN_API_URL, { method: 'POST', cache: 'no-store' });
          const j = await res.json().catch(function () { return null; });
          if (!res.ok || !j || j.ok !== true) {
            scanFailed = true;
            setBatchNotice(t('batchScanError') + ' ' + (j && j.error ? j.error : ('HTTP ' + res.status)));
          } else {
            setBatchNotice('');
          }
        } catch (e) {
          scanFailed = true;
          setBatchNotice(t('batchScanError') + ' ' + (e && e.message ? e.message : e));
        }
        if (es) { try { es.close(); } catch (e) {} es = null; }
      }
      setScanProgress({ phase: 'done', dirCount: 0, batchCount: 0, skipped: 0 });
      const prevIds = {};
      BATCHES_INDEX.batches.forEach(function (b) { prevIds[b.batchId] = true; });
      await loadBatchesIndex();
      // 本次扫描新增的批次：仅对当前扫描结果中的新批次应用「新增」徽章。
      const newIds = {};
      BATCHES_INDEX.batches.forEach(function (b) { if (!prevIds[b.batchId]) newIds[b.batchId] = true; });
      NEW_BATCH_IDS = newIds;
      const wait = Math.max(0, 280 - (Date.now() - t0));
      if (wait) await new Promise(function (r) { setTimeout(r, wait); });
      setBatchScanning(false);
      renderBatchDock();
      renderBatchPanel();
      flashBatchRing(scanFailed);
      if (BATCH_STATE.active && !BATCHES_INDEX.batches.some(function (x) { return x.batchId === BATCH_STATE.active.batchId; })) {
        BATCH_STATE.active = null; BATCH_STATE.forced = false; saveBatchActive();
        renderBatchBadge(); renderForceBanner();
      }
    }
    function clearHash() {
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
      HASH_SYNC.applying = false;
    }
    // 在系统文件管理器中打开批次目录（服务端 /api/reveal，路径限定在批次根目录内）。
    async function revealBatchDir(dir) {
      if (!dir) return;
      try {
        const res = await fetch('/api/reveal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: dir }) });
        const j = await res.json().catch(function () { return null; });
        if (!res.ok || !j || j.ok !== true) throw new Error(j && j.error ? j.error : ('HTTP ' + res.status));
      } catch (e) {
        setBatchNotice(t('batchRevealError') + ' ' + (e && e.message ? e.message : e));
      }
    }

    // 批次编辑器（仅兼容批次）：编辑批次名 / 批次描述 / 标签，保存后直接回写 batch-meta.json。
    // 批次名允许重复：重名仅给出告警（不影响保存），与「defaultDataMode 按名解析取首个匹配」的现状一致。
    function openBatchEditor(batchId) {
      const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === batchId; });
      if (!b) return;
      if (b.deleted) { setBatchNotice(t('batchDeletedBlocked')); return; }
      if (!batchCompatible(b)) { setBatchNotice(t('batchEditIncompat')); return; }
      const draft = Array.isArray(b.tags) ? b.tags.slice() : [];
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML =
        '<div class="modal" style="max-width:520px"><div class="modal-head"><h3>' + t('batchEditTitle') + '</h3><button class="modal-close" aria-label="' + t('closeLabel') + '">✕</button></div>' +
        '<div class="modal-body">' +
        '<div class="fav-add-batch">' + esc(b.batchId) + '</div>' +
        '<div class="be-label">' + t('batchNameLabel') + '</div>' +
        '<input class="pop-control" id="beName" maxlength="200" value="' + esc(b.batchName || b.batchId) + '">' +
        '<div class="be-warn" id="beNameWarn" hidden></div>' +
        '<div class="be-label">' + t('batchDesc') + '</div>' +
        '<textarea class="pop-control" id="beDesc" rows="3" maxlength="4000" placeholder="' + t('batchDescPlaceholder') + '">' + esc(b.description || '') + '</textarea>' +
        '<div class="be-label">' + t('batchTagLabel') + '</div>' +
        '<div class="tag-list" id="tagList"></div>' +
        '<div class="tag-add-row"><input class="pop-control" id="tagInput" placeholder="' + t('batchTagPlaceholder') + '" maxlength="24"><button class="tool-btn" id="tagAddBtn">' + t('batchTagAdd') + '</button></div>' +
        '<div class="fav-add-hint">' + t('batchTagHint') + '</div>' +
        '<div class="fav-add-actions"><button class="tool-btn" id="beSaveBtn">' + t('favSave') + '</button><button class="tool-btn" data-be-cancel="1">' + t('cancel') + '</button></div>' +
        '</div></div>';
      const listEl = backdrop.querySelector('#tagList');
      const inputEl = backdrop.querySelector('#tagInput');
      const nameEl = backdrop.querySelector('#beName');
      const descEl = backdrop.querySelector('#beDesc');
      const warnEl = backdrop.querySelector('#beNameWarn');
      const renderTags = function () {
        listEl.innerHTML = draft.length
          ? draft.map(function (tag, i) { return '<span class="tag-chip">' + esc(tag) + '<button class="tag-chip-del" data-tag-remove="' + i + '" title="' + t('favRemove') + '" aria-label="' + t('favRemove') + '">✕</button></span>'; }).join('')
          : '<span class="tag-empty">' + t('batchTagEmpty') + '</span>';
      };
      // 重名检查：批次名允许重复，仅提示（不影响保存）。
      const checkName = function () {
        const name = nameEl.value.trim();
        if (!name) { warnEl.hidden = false; warnEl.textContent = t('batchNameEmpty'); return; }
        const ids = BATCHES_INDEX.batches.filter(function (x) {
          return x.batchId !== batchId && String(x.batchName || x.batchId) === name;
        }).map(function (x) { return x.batchId; });
        warnEl.hidden = ids.length === 0;
        warnEl.textContent = ids.length
          ? t('batchNameDupWarn').replace('{n}', String(ids.length)).replace('{ids}', ids.join('、'))
          : '';
      };
      const addTag = function () {
        const v = String(inputEl.value || '').trim().slice(0, 24);
        if (!v) return;
        if (draft.indexOf(v) === -1) draft.push(v);
        inputEl.value = '';
        renderTags();
      };
      const save = async function () {
        const name = nameEl.value.trim();
        if (!name) { checkName(); nameEl.focus(); return; }
        try {
          // 统一入口：带 If-Match 乐观并发，冲突时提示并重放一次（避免多会话并发修改被默默覆盖）。
          const out = await postBatchMeta({ batchId: batchId, batchName: name, description: descEl.value, tags: draft });
          const j = out.json;
          if (!out.res.ok || !j || j.ok !== true) throw new Error(j && j.error ? j.error : ('HTTP ' + out.res.status));
          b.batchName = j.batchName || name;
          if (j.description) b.description = j.description; else delete b.description;
          const tags = Array.isArray(j.tags) ? j.tags : [];
          if (tags.length) b.tags = tags; else delete b.tags;
          // 收藏夹中缓存的批次名同步更新（收藏项自带 batchName 快照）。
          if (syncFavoriteBatchName(batchId, b.batchName)) { saveFavorites(); renderFavoritesPanel(); }
          backdrop.remove();
          hideBatchQuickDetail();
          renderBatchBadge();
          renderBatchPanel(); renderBatchDock();
        } catch (e) {
          alert(t('batchEditError') + ' ' + (e && e.message ? e.message : e));
        }
      };
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop || e.target.closest('.modal-close') || e.target.closest('[data-be-cancel]')) { backdrop.remove(); return; }
        const rm = e.target.closest('[data-tag-remove]');
        if (rm) { draft.splice(parseInt(rm.getAttribute('data-tag-remove'), 10), 1); renderTags(); return; }
        if (e.target.closest('#tagAddBtn')) { addTag(); return; }
        if (e.target.closest('#beSaveBtn')) { save(); return; }
      });
      backdrop.addEventListener('keydown', function (e) {
        if (e.target === inputEl && e.key === 'Enter') { e.preventDefault(); addTag(); }
      });
      nameEl.addEventListener('input', checkName);
      document.body.appendChild(backdrop);
      checkName();
      renderTags();
      nameEl.focus();
      nameEl.setSelectionRange(nameEl.value.length, nameEl.value.length);
    }
    function batchDetailKVHTML(b) {
      const dir = b.path || BATCHES_INDEX.basedir || '';
      const revealable = !!APP_FEATURES.revealPath;
      const rows = [
        [t('batchEnv'), b.reportEnv || t('batchEnvUnknown'), false],
        [t('batchDateLabel'), b.date || '', false],
        [t('batchExecutedAt'), formatBatchTime(b.executedAt), false],
        [t('batchBasedir'), dir, true],
      ];
      if (b.summary && typeof b.summary.items === 'number') rows.push([t('batchItemCount'), b.summary.items, false]);
      return rows.map(function (r) {
        const v = r[1] == null ? '' : String(r[1]);
        if (r[2]) {
          // 批次目录：双击在系统文件管理器中打开（需 features.revealPath 开启；关闭时给出提示）。
          const title = (revealable ? t('batchRevealHint') : t('batchRevealDisabled')) + '\n' + v;
          return '<div class="k">' + esc(r[0]) + '</div><div class="v bi-dir"><span class="bi-link' + (revealable ? ' revealable' : '') + '" title="' + esc(title) + '"' + (revealable ? ' data-reveal-dir="' + esc(v) + '"' : '') + '>' + esc(v) + '</span><button class="bi-copy" data-copy="' + esc(v) + '" title="' + t('batchCopy') + '" aria-label="' + t('batchCopy') + '">⧉</button></div>';
        }
        return '<div class="k">' + esc(r[0]) + '</div><div class="v">' + esc(v) + '</div>';
      }).join('');
    }
    // 「命令行参数」/「批次描述」的标题行右侧复制按钮（与批次目录的 ⧉ 同一套 data-copy 交互：
    // 全局 click 代理负责写入剪贴板并把图标临时改成 ✓）。两段内容同时用于批次详情弹窗与悬停小卡片。
    function batchCopyBtnHTML(text, label) {
      return '<button class="bi-copy" data-copy="' + esc(text) + '" title="' + esc(label) + '" aria-label="' + esc(label) + '">⧉</button>';
    }
    function batchDetailCmdHTML(b) {
      const cl = b.commandLine || b.argv;
      if (Array.isArray(cl) && cl.length) {
        const text = cl.join(' ');
        return '<div class="bi-cmd-label"><span>' + esc(t('batchCommandLine')) + '</span>' + batchCopyBtnHTML(text, t('batchCmdCopy')) + '</div>' +
          '<div class="bi-cmd">' + esc(text) + '</div>';
      }
      return '';
    }
    function batchDetailDescHTML(b) {
      const d = b.description;
      if (typeof d === 'string' && d.trim()) {
        return '<div class="bi-cmd-label"><span>' + esc(t('batchDesc')) + '</span>' + batchCopyBtnHTML(d, t('batchDescCopy')) + '</div>' +
          '<div class="bi-cmd">' + esc(d) + '</div>';
      }
      return '';
    }
    function openBatchInfo(b) {
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML =
        '<div class="modal"><div class="modal-head"><h3 title="' + esc(b.batchName || b.batchId) + '">' + t('batchInfoTitle') + '：' + esc(b.batchName || b.batchId) + '</h3><button class="modal-close" aria-label="' + t('closeLabel') + '">✕</button></div>' +
        '<div class="modal-body"><div class="bi-badges">' + batchBadgesHTML(b) + '</div><div class="bi-kv">' + batchDetailKVHTML(b) + '</div>' + batchDetailCmdHTML(b) + batchDetailDescHTML(b) + '</div></div>';
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop || e.target.closest('.modal-close')) backdrop.remove();
      });
      document.body.appendChild(backdrop);
    }
    let BATCH_QD = null;
    let BATCH_QD_HIDE_TIMER = null;
    function scheduleBatchQdHide() {
      clearTimeout(BATCH_QD_HIDE_TIMER);
      BATCH_QD_HIDE_TIMER = setTimeout(function () {
        if (BATCH_QD && !BATCH_QD.__hover) hideBatchQuickDetail();
      }, 180);
    }
    function cancelBatchQdHide() {
      clearTimeout(BATCH_QD_HIDE_TIMER);
      BATCH_QD_HIDE_TIMER = null;
    }
    function buildBatchQuickDetail(b) {
      const card = document.createElement('div');
      card.className = 'batch-qd';
      card.id = 'batchQuickDetail';
      card.innerHTML =
        '<div class="bq-name">' + esc(b.batchName || b.batchId) + '</div>' +
        '<div class="bq-time">' + esc(formatBatchTime(b.executedAt)) + '</div>' +
        '<div class="bq-badges">' + batchBadgesHTML(b) + '</div>' +
        '<div class="bi-kv">' + batchDetailKVHTML(b) + '</div>' +
        batchDetailCmdHTML(b) +
        batchDetailDescHTML(b);
      // 悬停进详情框时保持显示，移出后自动消失。
      card.addEventListener('mouseenter', function () { card.__hover = true; cancelBatchQdHide(); });
      card.addEventListener('mouseleave', function () { card.__hover = false; scheduleBatchQdHide(); });
      return card;
    }
    function placeBatchQuickDetail(card, left, top) {
      const cw = card.offsetWidth, ch = card.offsetHeight;
      left = Math.max(8, Math.min(window.innerWidth - cw - 8, left));
      top = Math.max(8, Math.min(window.innerHeight - ch - 8, top));
      card.style.left = left + 'px';
      card.style.top = top + 'px';
    }
    function showBatchQuickDetail(anchor, b) {
      hideBatchQuickDetail();
      const card = buildBatchQuickDetail(b);
      document.body.appendChild(card);
      const r = anchor.getBoundingClientRect();
      const left = BATCH_STATE.side === 'right' ? (r.left - card.offsetWidth - 12) : (r.right + 12);
      placeBatchQuickDetail(card, left, r.top);
      BATCH_QD = card;
    }
    function showBatchQuickDetailBelow(anchor, b) {
      hideBatchQuickDetail();
      const card = buildBatchQuickDetail(b);
      document.body.appendChild(card);
      const r = anchor.getBoundingClientRect();
      const left = r.left + r.width / 2 - card.offsetWidth / 2;
      placeBatchQuickDetail(card, left, r.bottom + 8);
      BATCH_QD = card;
    }
    function hideBatchQuickDetail() {
      cancelBatchQdHide();
      if (BATCH_QD) { BATCH_QD.remove(); BATCH_QD = null; }
    }

    function msgIsIgnored(tab, m) {
      const k = msgIgnoreKey(tab, m);
      return k ? !!IGNORE_CONFIG[k] : false;
    }
    // 本地镜像：仅写 localStorage（加载/切换批次时用，避免无意义的回写）。
    function saveIgnoreConfigLocal() {
      try { localStorage.setItem(storageKey(IGNORE_STORAGE_KEY), JSON.stringify(IGNORE_CONFIG)); } catch (e) {}
    }
    // 回写目标归一化：服务端只接受「站点根相对路径」（并拒绝跨域地址），
    // 而批次级 ignoreUrl 经 resolveUrl 解析后是绝对 URL，因此这里统一转回路径。
    function ignoreWriteTarget() {
      const raw = IGNORE_ACTIVE_URL || IGNORE_CONFIG_URL;
      try {
        const u = new URL(raw, location.href);
        if (u.origin === location.origin) return u.pathname.replace(/^\/+/, '');
      } catch (e) {}
      return raw;
    }

    // 忽略配置变更后的统一重绘（粒度与各写入调用方一致：不关浮层、不重置当前页）。
    function renderAfterIgnoreChange() {
      renderSummary(); renderTabs(); renderChannelTabs();
      renderSidebar(); renderSidebarChips(); renderContent();
      repaintIgnoreManagerIfOpen();
    }
    // 忽略配置在别处（其它标签页 / 会话）变更后的统一收敛：更新内存 + 重绘（含打开着的忽略管理窗口）。
    function applyIgnoreConfigChange(flat, etag) {
      IGNORE_CONFIG = flat || {};
      IGNORE_ETAG = etag || '';
      saveIgnoreConfigLocal();
      renderAfterIgnoreChange();
    }
    // 若「管理忽略配置」窗口开着，同步刷新其列表（不重开窗口）。
    function repaintIgnoreManagerIfOpen() {
      const bd = document.querySelector('.modal-backdrop');
      if (bd && bd.querySelector('#ignoreMgrBody')) paintIgnoreMgr(bd);
    }
    // 跨标签同步：广播本次写入结果（分组格式 + etag），其它标签就地更新。
    function broadcastIgnoreConfig() {
      if (!IGNORE_BC) return;
      try {
        IGNORE_BC.postMessage({ type: 'ignore-updated', url: ignoreWriteTarget(), etag: IGNORE_ETAG || '', config: flatToGrouped(IGNORE_CONFIG) });
      } catch (e) {}
    }
    /* 跨标签：同名 BroadcastChannel 广播写入结果；不支持时自动降级（仅靠回前台重校验）。
     * 注意：仅在浏览器环境创建 —— 本模块会被 test/pure-logic.test.js 直接 import，
     * Node 下开着的 BroadcastChannel 会阻止测试进程退出（保持事件循环存活）。 */
    const IGNORE_BC_NAME = 'report-viewer-ignore';
    let IGNORE_BC = null;
    try {
      if (typeof window !== 'undefined' && typeof BroadcastChannel === 'function') IGNORE_BC = new BroadcastChannel(IGNORE_BC_NAME);
    } catch (e) { IGNORE_BC = null; }
    if (IGNORE_BC) {
      IGNORE_BC.addEventListener('message', function (ev) {
        const d = ev && ev.data;
        // 只接受「同一回写目标」的广播；发送方自己收不到（BroadcastChannel 语义）。
        if (!d || d.type !== 'ignore-updated' || d.url !== ignoreWriteTarget()) return;
        const norm = normalizeIgnoreConfig(d.config);
        if (!norm) return;
        applyIgnoreConfigChange(norm, d.etag);
      });
    }
    // 回到前台时与服务端核对一次 etag（其它标签 / 会话可能已改过配置），仅在确有变化时重绘。
    async function revalidateIgnoreConfig() {
      const url = IGNORE_ACTIVE_URL || IGNORE_CONFIG_URL;
      if (!url) return;
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) return;
        const etag = res.headers.get('etag') || '';
        if (etag && etag === IGNORE_ETAG) return;
        const norm = normalizeIgnoreConfig(await res.json());
        if (!norm) return;
        applyIgnoreConfigChange(norm, etag);
      } catch (e) {}
    }
    // 回到前台时与服务端核对一次 etag；Node 环境（pure-logic.test.js 直接 import 本模块）无 document，需保护。
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') revalidateIgnoreConfig();
      });
    }

    // 忽略/取消忽略与批量操作：localStorage 镜像 + 回写服务端配置文件。
    // 服务端按租户隔离（租户模式下写入租户数据根内的同名文件），读取路径与 IGNORE_ACTIVE_URL 一致。
    // `replay`：可选的「本次变更」重放函数 —— 遇到 409（其它会话先写）时，先按服务端收敛界面，
    // 再用新 etag 重放一次本次变更（只重试一次），避免用户的点击因冲突而静默丢失。
    function saveIgnoreConfig(replay, isRetry) {
      saveIgnoreConfigLocal();
      const body = { url: ignoreWriteTarget(), config: flatToGrouped(IGNORE_CONFIG) };
      // 乐观并发：带上加载时的 ETag，服务端内容已变则拒写（409）。
      if (IGNORE_ETAG) body.ifMatch = IGNORE_ETAG;
      try {
        fetch('/api/ignore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        }).then(function (r) {
          if (r.status === 409) {
            // 其它会话已修改配置文件：以服务端为准重新加载并重绘，然后（首次冲突时）重放本次变更。
            console.warn('[ignore] 配置回写冲突（409）：已重新加载服务端配置' + (isRetry ? '（重试仍冲突）' : ''));
            return loadIgnoreConfig().then(function () {
              renderAfterIgnoreChange();
              if (typeof replay === 'function' && !isRetry) {
                replay();                       // 重放本次变更（重放后会再重绘一次，保证界面与“已生效的意图”一致）
                renderAfterIgnoreChange();
                saveIgnoreConfig(null, true);
              } else {
                setBatchNotice(t('saveConflict'));
              }
              return null;
            });
          }
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json().catch(function () { return null; });
        }).then(function (j) {
          if (!j) return;
          if (j.etag) IGNORE_ETAG = j.etag;
          setBatchNotice('');
          broadcastIgnoreConfig();
        }).catch(function (e) {
          console.warn('[ignore] 配置回写失败：', e);
          setBatchNotice(t('ignoreSaveError') + ' ' + (e && e.message ? e.message : e));
        });
      } catch (e) {
        console.warn('[ignore] 配置回写失败：', e);
        setBatchNotice(t('ignoreSaveError') + ' ' + (e && e.message ? e.message : e));
      }
    }
    function toggleIgnoreByKey(key) {
      const want = !IGNORE_CONFIG[key];
      if (want) IGNORE_CONFIG[key] = true;
      else delete IGNORE_CONFIG[key];
      saveIgnoreConfig(function () { if (want) IGNORE_CONFIG[key] = true; else delete IGNORE_CONFIG[key]; });
      renderAfterIgnoreChange();
    }
    function exportIgnoreConfig() {
      const grouped = flatToGrouped(IGNORE_CONFIG);
      const blob = new Blob([JSON.stringify(grouped, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'ignore-config-by-platform.json';
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
    }

    function esc(s) {
      return String(s).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      }[c]));
    }
    function fallbackCopyText(text) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta);
    }
    function copyText(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(function () { fallbackCopyText(text); });
      } else {
        fallbackCopyText(text);
      }
    }

    function currentItem() {
      return DATA.items.find(it => it.tradeId === state.itemId) || DATA.items[0] || null;
    }

    // ---------- 锁定过滤（切换 item 时保留当前过滤，逐 item 查看同一批记录） ----------
    // 锁定范围按**当前选项卡**计算：
    //   字段比较 → 渠道 / 来源渠道 / 搜索词 / 列头过滤（含汇总卡片的 result）/ EO·AO 特殊值；
    //   消息类（警告 / 错误 / 未比较 / 未比较 Item）→ 渠道 / 来源渠道 / 该表自己的列头过滤（msgFilter）。
    // **不锁定**：侧栏 item 过滤器（itemSearch / itemFilter / itemPlatforms…—— 它们是「选哪些 item」，
    // 锁定后切换 item 会把自己锁在外面对应的列表里）。
    // 生命周期：state.filtersLocked 存在 state 内 → 切批次（initState 重建）自动清除；不写 localStorage
    // 与 URL hash → 刷新页面自动清除；「清除全部过滤」= 清过滤 + 解锁。
    // 切选项卡时各表自己的 msgFilter 会被清空（每张表一套、跟表走），所以消息类页签的锁定效果
    // 只在「留在本选项卡、切 item」时体现 —— 也就是「不切选项卡也能跨 item 比对」。
    // 当前消息类页签里非空的列头过滤键（channel / source 由共享作用域 chip 表示，不重复计）。
    function msgFilterKeys() {
      const cols = MSG_COLUMNS[state.tab] || [];
      return cols.filter(function (c) {
        if (c.key === 'channel' || c.key === 'source') return false;
        const v = state.msgFilter[c.key];
        return v && v !== 'ALL';
      }).map(function (c) { return c.key; });
    }
    function lockedFilterKeys() {
      const keys = [];
      if (state.channel !== 'ALL') keys.push('channel');
      if (state.source && state.source !== 'ALL') keys.push('source');
      if (state.tab === 'fields') {
        if (state.search.trim()) keys.push('search');
        COLUMNS.forEach(function (c) {
          if (c.key === 'channel' || c.key === 'source') return; // 已由上面的作用域统计
          const v = state.colFilter[c.key];
          if (v && v !== 'ALL') keys.push(c.key);
        });
        ['eo', 'ao'].forEach(function (col) {
          if (state.specialFilter[col] && state.specialFilter[col] !== 'ALL') keys.push('special-' + col);
        });
      } else {
        msgFilterKeys().forEach(function (k) { keys.push('msg:' + k); });
      }
      return keys;
    }
    // 丢弃在本 item 上无法应用的锁定过滤（只有渠道 / 来源渠道会不适用，见 core.js 的 scopeFilterDrops）。
    // 返回被丢弃项的标签文案（供 toast 提示）；其余过滤继续生效。
    function dropInapplicableLockedFilters() {
      if (!state.filtersLocked) return [];
      return scopeFilterDrops(currentItem(), state.channel, state.source).map(function (k) {
        const name = k === 'channel' ? state.channel : state.source;
        state[k] = 'ALL';
        state.colFilter[k] = 'ALL';
        return t(k === 'channel' ? 'colChannel' : 'colSource') + ': ' + name;
      });
    }
    function notifyLockDrop(dropped) {
      if (!dropped.length) return;
      showToast(t('lockDropped').replace('{label}', dropped.join(', ')));
    }
    // 当前 tab 里「因锁定而保留」的过滤标签数 —— 锁定按钮上的数字必须与它一致，
    // 否则会出现「显示已锁定 1、下面却一个过滤标签都没有」的矛盾：
    // 字段比较页 = 该页全部过滤标签；消息类页 = 共享作用域的渠道 / 来源渠道 + 该表自己的列头过滤
    // （msgFilter 里的 channel / source 已由共享 chip 表示，不重复计）。
    function lockedVisibleCount() {
      if (!state.filtersLocked) return 0;
      if (state.tab === 'fields') return ACTIVE_FILTERS.length; // 锁定的就是当前这组过滤
      let n = 0;
      if (state.channel !== 'ALL') n++;
      if (state.source && state.source !== 'ALL') n++;
      // 搜索只作用于字段比较页（该页走上面的分支），其它页签没有搜索 chip → 不计入。
      if (MSG_COLUMNS[state.tab]) n += msgFilterKeys().length;
      return n;
    }
    // 切换 item 时的过滤处理：锁定 → 保留（只丢不可应用的）；未锁定 → 整套复位。
    function applyItemFilterMode() {
      if (state.filtersLocked) return dropInapplicableLockedFilters();
      state.channel = 'ALL';
      state.source = 'ALL';
      state.colFilter = { channel: 'ALL', source: 'ALL', field: '', userTag: 'ALL', eoEl: '', aoEl: '', eoCvtEl: '', aoCvtEl: '', vdtEl: '', type: 'ALL', ctxs: '', eoUnconverted: '', eo: '', aoUnconverted: '', ao: '', result: 'ALL', remarks: '' };
      state.specialFilter = { eo: 'ALL', ao: 'ALL' };
      // 消息类页签的列头过滤也在未锁定时一并复位（锁定则在上面提前返回、原样保留）。
      state.msgFilter = {};
      state.search = '';
      const searchEl = document.getElementById('search');
      if (searchEl) searchEl.value = '';
      return [];
    }
    // 锁定 / 解锁开关（入口：过滤标签栏行首的按钮，快捷键 L）。
    function toggleFilterLock() {
      if (state.filtersLocked) {
        state.filtersLocked = false;
      } else {
        if (!lockedFilterKeys().length) return; // 没有可锁定的过滤（按钮此时也不显示，兜底）
        state.filtersLocked = true;
      }
      renderFilterChips();
      refreshFieldsFooter();
    }

    async function selectItem(id) {
      state.itemId = id;
      state.rowId = -1;
      state.page = 1;
      state.sort = { key: '', dir: 1 };
      state.msgSort = { key: '', dir: 1 };
      // msgFilter 不在这里无条件清空：未锁定时由 applyItemFilterMode() 一并复位，
      // 锁定时保留（非字段页签也能带着列头过滤切 item）。
      // 多文件模式：先取回 item 数据 —— 锁定过滤的可应用性判定需要该 item 的渠道 / 来源渠道。
      if (isMultiMode()) await ensureItemLoaded(id);
      notifyLockDrop(applyItemFilterMode());
      render();
      if (SIDEBAR_MODE === 'combined') {
        const all = state._sidebarAll || [];
        const idx = all.findIndex(function (it) { return it.tradeId === id; });
        if (idx >= 0) {
          const listEl = document.getElementById('sidebarList');
          // 用实测行高居中：视口恰好只能放 1 个 item 时（主列表被过滤到极少行），
          // 用 112 估算会把选中行顶出视口 20px 左右 → item 看不全。
          const rowH = sidebarRowH();
          listEl.scrollTop = Math.max(0, idx * rowH - listEl.clientHeight / 2 + rowH / 2);
          renderSidebarVirtual(all);
          // 居中会改变「当前侧栏页」，这里补一次 hash 同步，避免 URL 里的 sp 落后于实际页码。
          syncHash();
        }
      } else {
        const el = document.querySelector('#sidebarList .item[data-id="' + id + '"]');
        if (el) el.scrollIntoView({ block: 'nearest' });
      }
    }

    function moveItem(dir) {
      const all = (state._sidebarAll && state._sidebarAll.length) ? state._sidebarAll : filteredItems();
      if (!all.length) return;
      const idx = all.findIndex(function (it) { return it.tradeId === state.itemId; });
      // 当前 item 被侧栏筛选排除（idx === -1，导航显示「– / M」）时，方向必须仍然生效：
      // 「下一个」落到列表首个，「上一个」落到列表末尾；一律取 0 会让两个方向都跳到第一个。
      const next = idx === -1 ? (dir < 0 ? all.length - 1 : 0) : Math.min(all.length - 1, Math.max(0, idx + dir));
      if (all[next] && all[next].tradeId !== state.itemId) selectItem(all[next].tradeId);
    }

    function highlight(text, q) {
      const s = esc(text);
      const query = (q || '').trim();
      if (!query) return s;
      const lower = text.toLowerCase();
      const ql = query.toLowerCase();
      let out = '';
      let i = 0;
      while (i < text.length) {
        const idx = lower.indexOf(ql, i);
        if (idx === -1) { out += esc(text.slice(i)); break; }
        out += esc(text.slice(i, idx)) + '<mark>' + esc(text.slice(idx, idx + ql.length)) + '</mark>';
        i = idx + ql.length;
      }
      return out;
    }

    // 启用渠道集合（**唯一口径**：channels[].enabled，缺省启用）。
    // 所有计数 / 列表 / 图表 / 对比 / 侧栏卡片都经此取渠道，避免出现「卡片 48 字段 / 表里 72 条」这类口径不一致。
    function comparedChannels(item) {
      return enabledChannelsOf(item).map(function (e) { return e.ch; });
    }
    function comparedChannelNames(item) {
      return enabledChannelsOf(item).map(function (e) { return e.ch.name; });
    }

    function scopeChannels() {
      const it = currentItem();
      if (!it) return [];
      const enabled = comparedChannels(it);
      if (state.channel === 'ALL') return enabled;
      return enabled.filter(function (c) { return c.name === state.channel; });
    }

    function isFieldColVisible(c) {
      // 被配置禁用（columns.selector[key] === false）的列一律不渲染：
      // 它不会出现在「列选择」菜单里，若仍按历史预置 / 深链接渲染就会变成无法关闭的列。
      return !!state.columns[c.key] && isColSelectable(c);
    }

    // 「列选择」允许逐列关闭，但不能全关：0 列表格只会得到 0 个表头 + 每行 0 个单元格的空壳，
    // 而页脚依旧报「N 条字段比较记录」，用户只能重新打开「列选择」才能恢复（看起来像数据丢了）。
    // 兜底：返回 true 表示刚刚自动恢复了第一列（调用方可据本次操作给出提示）。
    function ensureOneFieldCol() {
      if (COLUMNS.some(isFieldColVisible)) return false;
      const first = COLUMNS.find(isColSelectable);
      if (!first) return false;
      state.columns[first.key] = true;
      return true;
    }

    function itemStatsAll(item) {
      // 多文件模式下未按需加载的 item 只有清单里的预计算 summary（字段可能缺失 -> 归一为 0）。
      if (isMultiMode() && item && !Array.isArray(item.channels)) return zeroWarningsIfOff(normalizeItemSummary(item.summary));
      // 口径与字段表 / 图表 / 多文件清单完全一致（core.js itemStatsPure：只算启用渠道）。
      return zeroWarningsIfOff(itemStatsPure(item, IGNORE_CONFIG));
    }
    // 警告关闭时，侧栏卡片 / 状态筛选 / 进度条都按「0 条未忽略警告」处理（不动原数据）。
    function zeroWarningsIfOff(stats) {
      if (warningsEnabled()) return stats;
      return Object.assign({}, stats, { warnings: 0, warningsIgnored: 0 });
    }

    // platform 跟随 item：计算忽略 key 时从当前 item 注入（source 条目自带，可能为空）。
    function sourceMatches(name) { return !state.source || state.source === 'ALL' || name === state.source; }
    // 消息的作用域判定（与健康总览完全同口径，对应 core.js computeHealthPure 里的 chInScope）：
    //   - 渠道级消息：必须命中当前作用域内的渠道名；
    //   - item 级消息（没有 channel）：没有渠道筛选时恒计入；有筛选时要求该渠道在这个 item 上启用，
    //     否则会出现「字段表 0 行、错误页签却有 1 条」这种自相矛盾。
    function msgInScope(m, names) {
      if (m && m.channel == null) return !state.channel || state.channel === 'ALL' || names.indexOf(state.channel) !== -1;
      return names.indexOf(m && m.channel) !== -1;
    }
    function enrichMsg(m) {
      const it = currentItem();
      return Object.assign({}, m, { platform: it ? it.platform : '' });
    }
    function scopeWarnings() {
      const it = currentItem();
      if (!it) return [];
      const names = scopeChannels().map(function (c) { return c.name; });
      return (it.warnings || []).map(function (w, i) { return Object.assign({}, w, { _idx: i }); })
        .filter(function (w) { return msgInScope(w, names) && sourceMatches(w.source); }).map(enrichMsg);
    }
    function scopeErrors() {
      const it = currentItem();
      if (!it) return [];
      const names = scopeChannels().map(function (c) { return c.name; });
      return (it.errors || []).map(function (e, i) { return Object.assign({}, e, { _idx: i }); })
        .filter(function (e) { return msgInScope(e, names) && sourceMatches(e.source); });
    }
    function scopeUncompared() {
      const it = currentItem();
      if (!it) return [];
      const names = scopeChannels().map(function (c) { return c.name; });
      return (it.uncompared || []).map(function (u, i) { return Object.assign({}, u, { _idx: i }); })
        .filter(function (u) {
          return msgInScope(u, names) && sourceMatches(u.source);
        }).map(enrichMsg);
    }
    function scopeSkippedItems() {
      const list = DATA.skippedItems || [];
      return list.map(function (s, i) { return Object.assign({}, s, { _idx: i }); }).filter(function (s) {
        const chOk = state.channel === 'ALL' || s.channel == null || s.channel === state.channel;
        return chOk && sourceMatches(s.source);
      });
    }
    function scopeLogs() {
      const it = currentItem();
      if (!it) return [];
      const logs = it.logs || [];
      return logs.filter(function (l) {
        const chOk = state.channel === 'ALL' || l.channel === state.channel;
        return chOk && sourceMatches(l.source);
      });
    }

    function scopeStats() {
      let total = 0, passed = 0, failed = 0;
      scopeChannels().forEach(ch => ch.sources.forEach(s => {
        if (!sourceMatches(s.name)) return;
        s.fields.forEach(f => {
          total++;
          f.result === 'PASSED' ? passed++ : failed++;
        });
      }));
      return {
        total: total, passed: passed, failed: failed,
        rate: total ? Math.round(passed / total * 100) : 0,
        // pct 用于进度条宽度：不取整，99.6% 不会被画成满格
        pct: ratePct(passed, total),
        warnings: warningsEnabled() ? scopeWarnings().filter(m => !msgIsIgnored('warnings', m)).length : 0,
        warningsIgnored: warningsEnabled() ? scopeWarnings().filter(m => msgIsIgnored('warnings', m)).length : 0,
        errors: scopeErrors().length,
        uncompared: scopeUncompared().filter(u => !msgIsIgnored('uncompared', u)).length,
        uncomparedIgnored: scopeUncompared().filter(u => msgIsIgnored('uncompared', u)).length,
        logs: scopeLogs().length,
        skipped: scopeSkippedItems().length,
      };
    }

    function filteredFields(item) {
      let rows = flatFields(item, searchTagLabels()).map(function (r, i) { r._idx = i; return r; });
      if (state.channel !== 'ALL') rows = rows.filter(r => r.channel === state.channel);
      if (state.source && state.source !== 'ALL') rows = rows.filter(r => r.source === state.source);
      COLUMNS.forEach(c => {
        const v = state.colFilter[c.key];
        if (!v || v === 'ALL') return;
        if (c.filterable === 'select') {
          rows = rows.filter(r => sortValue(r, c.key) === v);
        } else if (c.filterable === 'text') {
          rows = rows.filter(r => String(sortValue(r, c.key)).toLowerCase().includes(v.toLowerCase()));
        }
      });
      ['eo', 'ao'].forEach(function (col) {
        const sv = state.specialFilter[col];
        if (sv && sv !== 'ALL') rows = rows.filter(function (r) { return specialValueMatch(sortValue(r, col), sv); });
      });
      if (state.search.trim()) {
        const pq = parseSearchQuery(state.search);
        const matcher = makeMatcher(pq);
        if (matcher) rows = rows.filter(function (r) { return matchRow(r, pq, matcher); });
      }
      if (state.sort.key) {
        const k = state.sort.key, d = state.sort.dir;
        rows.sort((a, b) => { const va = sortValue(a, k), vb = sortValue(b, k); if (va < vb) return -1 * d; if (va > vb) return 1 * d; return 0; });
      }
      return rows;
    }

    function preview(v, limit) {
      const s = String(v).replace(/\r?\n/g, ' ⏎ ');
      const max = (typeof limit === 'number' && limit > 0) ? limit : 32;
      return s.length > max ? s.slice(0, max) + '…' : s;
    }

    function typeLabel(type) {
      const map = { platformAssertion: 'typePlatform', productAssertion: 'typeProduct', contextAssertion: 'typeContext' };
      return t(map[type] || type);
    }
    function typeChip(type) {
      const m = TYPE_META[type] || { cls: '' };
      return '<span class="chip ' + m.cls + '">' + esc(typeLabel(type)) + '</span>';
    }
    function userTagLabel(v) {
      if (!v) return '';
      if (USER_TAG_RAW) return String(v);
      const s = locText(USER_TAG_LABELS[v]);
      return s != null ? s : typeLabel(v);
    }
    function userTagHTML(v) {
      if (!v) return '—';
      if (USER_TAG_RAW) return esc(String(v));
      const m = TYPE_META[v] || { cls: '' };
      return '<span class="chip ' + m.cls + '">' + esc(userTagLabel(v)) + '</span>';
    }

    function errorTypeLabel(type) {
      const m = ERROR_TYPE_META[type];
      return t(m ? m.label : type);
    }
    function errorTypeChip(type) {
      const m = ERROR_TYPE_META[type] || { cls: 'er-buffer' };
      return '<span class="chip ' + m.cls + '">' + esc(errorTypeLabel(type)) + '</span>';
    }

    const VALUE_TYPE_KEYS = { id: 'vtId', num: 'vtNum', date: 'vtDate', code: 'vtCode', product: 'vtProduct', text: 'vtText', multi: 'vtMulti' };
    function valueTypeLabel(k) { return t(VALUE_TYPE_KEYS[k] || k); }

    function sortArrow(key) {
      if (state.sort.key !== key) return '⇅';
      return state.sort.dir === 1 ? '▲' : '▼';
    }

    // 字段定位：channel.fields 为 report channel 级字段注册表；比较字段用 (channel, source, id) 三元组唯一定位。
    function fieldLocKey(channel, source, id) { return channel + '\u0001' + source + '\u0001' + id; }
    function parseFieldLoc(key) {
      const p = String(key || '').split('\u0001');
      return { channel: p[0] || '', source: p[1] || '', id: p[2] || '' };
    }

    // 日志行定位（「完整日志」中 scope="field" 的行）：合成键与锚点 id 的纯函数在 core.js
    // （logFieldKey / logAnchorId / isFieldLogLine，便于 Node 直接单测）。
    // 锚点用 **channelId / sourceId**（稳定标识，数字无歧义）：老数据没有 id 时
    // core.js 的 refChannelId / refSourceId 会按名称 + 预设回退，保证老数据也能定位。
    function logIdsOf(item, m) {
      return { channelId: refChannelId(item, m), sourceId: refSourceId(item, m) };
    }

    // 取某字段关联的日志行：**只在「完整日志」的数据源（item.logs）里找**
    // （scope="field" 且 channel + source + field 三者匹配），按原始顺序返回；
    // 字段对象自身不存日志（只有 prints 保留待用），因此没有命中就是「无关联日志行」。
    // 命中判定**按 id 三元组**（channelId + sourceId + field）：日志行只写 id 时不依赖名称；
    // 名称侧（字段行、跳转链接）由 refChannelId / refSourceId 解析成 id。**绝不解析 text**。
    function fieldLogLines(item, channel, source, fieldId) {
      const want = logIdsOf(item, { channel: channel, source: source });
      if (want.channelId == null || want.sourceId == null) return [];
      return ((item && item.logs) || []).filter(function (l) {
        if (!isFieldLogLine(l) || l.field !== fieldId) return false;
        const ids = logIdsOf(item, l);
        return ids.channelId === want.channelId && ids.sourceId === want.sourceId;
      });
    }
    // 在「完整日志」已渲染的内容里找锚点元素：先用可推导的 id 直取，再用 data-log-key 复核，
    // 不一致时退回按 data-log-key 扫描（也覆盖「首行被筛选掉」的情况）。
    function findLogAnchorEl(channel, source, fieldId) {
      const it = currentItem();
      const ids = logIdsOf(it, { channel: channel, source: source });
      const key = logFieldKey(ids.channelId, ids.sourceId, fieldId);
      const el = document.getElementById(logAnchorId(ids.channelId, ids.sourceId, fieldId, 1));
      if (el && el.getAttribute('data-log-key') === key) return el;
      const nodes = document.querySelectorAll('#content [data-log-key]');
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i].getAttribute('data-log-key') === key) return nodes[i];
      }
      return null;
    }
    function findField(item, channel, source, id) {
      const ch = (item.channels || []).find(function (c) { return c.name === channel; });
      if (!ch) return null;
      const s = (ch.sources || []).find(function (x) { return x.name === source; });
      if (!s) return null;
      const f = (s.fields || []).find(function (x) { return x.id === id; });
      return f ? { channel: ch.name, source: s.name, field: f, ch: ch } : null;
    }
    function fieldDef(channel, id) {
      const arr = (channel && channel.fields) || [];
      for (let i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i];
      return null;
    }

    /* ---- 渲染 ---- */
    function filteredItems() {
      const q = state.itemSearch.trim().toLowerCase();
      const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
      const list = DATA.items.filter(it => {
        const s = itemStatsAll(it);
        // 只按 item id + 平台 Trade ID 搜索（原「平台 Trade ID」下拉框已移除，改由搜索框覆盖）。
        // 报告日期 / 平台 / 产品**不**参与搜索：它们有下方独立筛选控件，混在一起会让搜索结果难以预期。
        const hay = (it.tradeId + ' ' + (it.platformOriTradeId || '')).toLowerCase();
        if (tokens.length && !tokens.every(t => hay.includes(t))) return false;
        if (state.reportDateFilter && it.reportDate !== state.reportDateFilter) return false;
        if (state.itemFilter === 'PASSED' && s.failed !== 0) return false;
        if (state.itemFilter === 'FAILED' && s.failed === 0) return false;
        if (state.itemFilter === 'WARN' && s.warnings === 0) return false;
        if (state.itemPlatforms.length && state.itemPlatforms.indexOf(it.platform) === -1) return false;
        if (state.itemProducts.length && state.itemProducts.indexOf(it.product) === -1) return false;
        return true;
      });
      // 排序：原始顺序（数据文件顺序，默认）/ Item Id / Item Id(平台)。
      // 以前这里恒按报告日期倒序；现在由侧栏的排序下拉决定（默认保持数据文件顺序）。
      return sortSidebarItems(list, state.itemSort);
    }

    function sidebarSig() {
      return [state.itemSearch, state.reportDateFilter, state.itemFilter, state.itemPlatforms.join(','), state.itemProducts.join(','), state.itemSort].join('|');
    }

    function sidebarItemHTML(it, q) {
      const s = itemStatsAll(it);
      const cls = it.tradeId === state.itemId ? 'item active' : 'item';
      const isSample = currentCreationType() === 'sample';
      const barCls = 'bar-fill' + (APP_PROGRESS_STYLE === 'status' && s.failed === 0 && s.warnings > 0 ? ' bar-warn' : '');
      const warnNote = s.warnings > 0 ? ' · ' + s.warnings + ' ' + t('sidebarUnconfirmedWarnings') : '';
      // 文字一律走 rateLabel：只有真·零失败才显示 100%
      const rateText = rateLabel(s.passed, s.failed, s.total);
      const barTitle = t('passRate') + ' ' + rateText + ' · ' + t('passed') + ' ' + s.passed + ' / ' + t('failed') + ' ' + s.failed + (s.warnings ? ' · ' + t('warnings') + ' ' + s.warnings : '');
      return '<div class="' + cls + '" data-id="' + it.tradeId + '" tabindex="0">' +
        '<div class="item-id">' + highlight(it.tradeId, q) + (isSample ? '<span class="item-sample-badge">Sample</span>' : '') + '</div>' +
        '<div class="item-sub">' + s.total + ' ' + t('sidebarFields') + ' · <span class="num-fail">' + s.failed + '</span> ' + t('sidebarFailures') + ' · <span class="num-pass">' + rateText + '</span> ' + t('sidebarPassRate') + warnNote + '</div>' +
        '<div class="item-sub">' + t('sidebarReportDate') + ' ' + esc(it.reportDate) + '</div>' +
        '<div class="item-sub">' + esc(it.platform) + ' · ' + esc(it.productCategory) + ' · ' + esc(it.product) + '</div>' +
        '<div class="bar" title="' + esc(barTitle) + '"><div class="' + barCls + '" style="width:' + s.pct + '%"></div></div>' +
        '</div>';
    }

    // 侧栏 item 导航：两处共用同一口径 —— ① 标题栏的 hover 浮出箭头（不占空间）② 「统计图表」图标左侧的常驻导航。
    // 落在（筛选后）列表的首/末项时对应方向置灰；当前 item 被筛掉（idx = -1）时两个方向都可用
    // （moveItem 把 -1 当作「没找到」，会跳到首项 / 末项）。
    function itemNavState() {
      const all = (state._sidebarAll && state._sidebarAll.length) ? state._sidebarAll : filteredItems();
      const idx = all.findIndex(function (it) { return it.tradeId === state.itemId; });
      return {
        all: all,
        idx: idx,
        atFirst: all.length <= 1 || idx === 0,
        atLast: all.length <= 1 || (idx >= 0 && idx >= all.length - 1),
      };
    }
    function itemNavButtonHTML(dir, label, disabled) {
      return '<button class="item-nav" data-item-nav="' + dir + '" title="' + esc(label) + '" aria-label="' + esc(label) + '"' +
        (disabled ? ' disabled' : '') + '>' + (dir < 0 ? '‹' : '›') + '</button>';
    }
    function itemNavHTML() {
      const s = itemNavState();
      return itemNavButtonHTML(-1, t('prevItem'), s.atFirst) + itemNavButtonHTML(1, t('nextItem'), s.atLast);
    }

    // 常驻 item 导航（位于详情标题栏「统计图表」图标左侧）：显式摆出「上一个 / 下一个」+ 位置。
    // 显隐规则：**常驻**，仅当（筛选后的）item 总数 <= 1 时隐藏（没有可切换的目标）。
    // 与侧栏标题处 hover 浮出的箭头共用 itemNavState() / itemNavButtonHTML()，口径与置灰规则一致。
    function updateItemNav() {
      const nav = document.getElementById('itemNavBar');
      if (!nav) return;
      const s = itemNavState();
      // 位置：当前 item 在筛选后列表里的序号（被筛掉时显示 –）。
      const pos = (s.idx >= 0 ? String(s.idx + 1) : '–') + ' / ' + s.all.length;
      nav.innerHTML = itemNavButtonHTML(-1, t('prevItem'), s.atFirst) +
        '<span class="nav-pos" title="' + esc(t('itemNavPosTitle')) + '">' + esc(pos) + '</span>' +
        itemNavButtonHTML(1, t('nextItem'), s.atLast);
      nav.hidden = !(s.all.length > 1);
    }

    function pagerHTML(p, pages) {
      // 只有 1 页时分页控件没有意义：它会把侧栏底部的高度白吃掉一块。
      if (pages <= 1) return '';
      const from = Math.max(1, p - 1), to = Math.min(pages, p + 1);
      let parts = [];
      if (pages > 3) parts.push('<button class="pg" data-sidepage="1"' + (p === 1 ? ' disabled' : '') + ' title="' + t('pageFirst') + '">«</button>');
      parts.push('<button class="pg" data-sidepage="' + (p - 1) + '"' + (p === 1 ? ' disabled' : '') + ' title="' + t('pagePrev') + '">‹</button>');
      for (let i = from; i <= to; i++) parts.push('<button class="pg' + (i === p ? ' cur' : '') + '" data-sidepage="' + i + '">' + i + '</button>');
      parts.push('<button class="pg" data-sidepage="' + (p + 1) + '"' + (p === pages ? ' disabled' : '') + ' title="' + t('pageNext') + '">›</button>');
      if (pages > 3) parts.push('<button class="pg" data-sidepage="' + pages + '"' + (p === pages ? ' disabled' : '') + ' title="' + t('pageLast') + '">»</button>');
      return parts.join('') + '<span class="pg-info">' + p + '/' + pages + '</span>';
    }

    function layoutSidebarList() {
      const list = document.getElementById('sidebarList');
      if (!list) return;
      // 侧栏折叠时（body.sidebar-collapsed → .sidebar display:none）所有元素量度都是 0：
      // 此时写 top/bottom 会把列表拉到卡片顶部（盖住头部与筛选区），展开后不会自动恢复。
      // 直接跳过 ——— 保留上一次的正确值，展开时再由 #sideExpand 的 rAF 重排。
      if (list.offsetParent === null) return;
      const side = list.parentElement; // .sidebar
      if (window.innerWidth <= 920) {
        list.style.top = ''; list.style.bottom = '';
        // 窄屏是上下堆叠布局（.sidebar-list 改成 static + max-height），不需要兜底高度。
        if (side) side.style.minHeight = '';
        return;
      }
      const chips = document.getElementById('sidebarChips');
      const chipCount = document.getElementById('sidebarMatchCount');
      const foot = document.getElementById('sidebarFoot');
      const topEl = (chips && chips.offsetHeight) ? chips : document.querySelector('.sidebar-filters');
      let top = topEl ? topEl.offsetTop + topEl.offsetHeight : 0;
      // 标签下方的「匹配 N 项」小字也占高度，需一并计入，否则首个 item 会被它遮挡。
      if (chipCount && chipCount.offsetHeight) top = Math.max(top, chipCount.offsetTop + chipCount.offsetHeight);
      // 底部固定区（分页器）——显示时会占高度，必须扣掉，否则最后一行被盖住。
      const bottom = foot ? foot.offsetHeight : 0;
      list.style.top = top + 'px';
      list.style.bottom = bottom + 'px';
      // 至少完整显示 1 个 item：.layout 是 align-items:stretch，侧栏高度由 .detail 决定。
      // 主列表被过滤到 0/1 行时 .detail 很矮（实测 356px），侧栏卡片跟着变矮，
      // #sidebarList 只剩 76~115px（< 1 个 item 的 120px）→ item 几乎不可见。
      // 这里给 .sidebar 一个下限：头部 + 筛选区 + 1 个 item + 分页器（+2 是上下边框）。
      if (side) {
        const firstItem = list.querySelector('.item');
        const rowH = Math.max(SIDEBAR_ROW_H, firstItem ? firstItem.offsetHeight : 0);
        side.style.minHeight = (top + rowH + bottom + 2) + 'px';
      }
    }

    function renderSidebarVirtual(all) {
      const listEl = document.getElementById('sidebarList');
      if (!all.length) {
        listEl.innerHTML = '<div class="empty">' + t('sidebarEmpty') + '</div>';
        document.getElementById('sidebarPager').innerHTML = '';
        layoutSidebarList();
        return;
      }
      const rowH = sidebarRowH();
      const pageSize = state.sidebarPageSize;
      const pages = Math.max(1, Math.ceil(all.length / pageSize));
      const stride = pageSize * rowH;
      const pagerEl = document.getElementById('sidebarPager');
      // 由滚动位置推导当前页（视口顶部所在的分页块）。
      const pageFromScroll = Math.min(pages, Math.max(1, Math.floor(listEl.scrollTop / stride) + 1));
      pagerEl.innerHTML = pagerHTML(pageFromScroll, pages);
      layoutSidebarList();
      const viewH = listEl.clientHeight || 400;
      const overscan = 3;
      const scrollTop = listEl.scrollTop;
      const totalH = all.length * rowH;
      // 视口高度通常大于 pageSize*rowH，最后一页的起始偏移被滚动上限裁剪（永远到不了），
      // 仅用 scrollTop/stride 推导会卡在倒数第二页；因此单独判定「已滚动到底部」直接指示最后一页。
      const maxScroll = Math.max(0, totalH - viewH);
      const atBottom = maxScroll > 0 && scrollTop >= maxScroll - 1;
      const page = atBottom ? pages : pageFromScroll;
      if (page !== pageFromScroll) pagerEl.innerHTML = pagerHTML(page, pages);
      // 同步分页状态（深链接 sp= 与「上一个/下一个」推算均以它为准）。
      state.sidebarPage = page;
      const visible = Math.ceil(viewH / rowH) + overscan * 2;
      let first = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
      let last = Math.min(all.length, first + visible);
      if (last - first < visible) first = Math.max(0, last - visible);
      const q = state.itemSearch.trim();
      const topPad = first * rowH;
      const slice = all.slice(first, last);
      const rows = slice.map(function (it) { return sidebarItemHTML(it, q); }).join('');
      listEl.innerHTML =
        '<div style="height:' + topPad + 'px"></div>' + rows +
        '<div style="height:' + Math.max(0, totalH - topPad - slice.length * rowH) + 'px"></div>';
      // 行高校准：首次渲染后才能量到真实行高（估算值 112 ≠ 实测 120）。
      // 量到不同值时按真实步长重排一次（递归调用时测得相同值，不会死循环）。
      const measured = (listEl.querySelector('.item') || {}).offsetHeight || 0;
      if (measured > 0 && measured !== SIDEBAR_ROW_MEASURED) {
        SIDEBAR_ROW_MEASURED = measured;
        renderSidebarVirtual(all);
      }
    }

    function renderSidebar() {
      const all = filteredItems();
      const sig = sidebarSig();
      if (SIDEBAR_MODE === 'combined' && state._sidebarSig !== sig) {
        state._sidebarSig = sig;
        document.getElementById('sidebarList').scrollTop = 0;
      }
      state._sidebarAll = all;
      let passedItems = 0, failedItems = 0;
      all.forEach(function (it) { if (itemStatsAll(it).failed === 0) passedItems++; else failedItems++; });
      const rateText = rateLabel(passedItems, failedItems, all.length);
      const itemCountEl = document.getElementById('itemCount');
      itemCountEl.innerHTML = '<span class="num-pass">' + passedItems + '</span>/<span class="num-fail">' + failedItems + '</span>/<span class="num-pass">' + rateText + '</span>';
      itemCountEl.title = t('passed') + ' ' + passedItems + ' / ' + t('failed') + ' ' + failedItems + ' / ' + t('passRate') + ' ' + rateText;
      const itemNavEl = document.getElementById('itemNav');
      if (itemNavEl) itemNavEl.innerHTML = itemNavHTML();
      // 「复制结果集」按钮：结果集为空时置灰（没有可复制的值）；提示里带上当前条数。
      const copyBtn = document.getElementById('itemCopyBtn');
      if (copyBtn) {
        copyBtn.disabled = all.length === 0;
        copyBtn.title = t('sidebarCopyTitle') + ' · ' + all.length;
      }
      updateReportDateHint();
      syncHash();
      if (SIDEBAR_MODE === 'combined') {
        renderSidebarVirtual(all);
        updateItemNav();
        return;
      }
      const q = state.itemSearch.trim();
      let pages = 1, list;
      if (SIDEBAR_MODE === 'lazy') {
        const limit = state.sidebarPage * state.sidebarPageSize;
        list = all.slice(0, limit);
      } else {
        pages = Math.max(1, Math.ceil(all.length / state.sidebarPageSize));
        if (state.sidebarPage > pages) state.sidebarPage = pages;
        const start = (state.sidebarPage - 1) * state.sidebarPageSize;
        list = all.slice(start, start + state.sidebarPageSize);
      }
      document.getElementById('sidebarList').innerHTML = all.length
        ? list.map(function (it) { return sidebarItemHTML(it, q); }).join('')
        : '<div class="empty">' + t('sidebarEmpty') + '</div>';
      let footerHtml = '';
      if (SIDEBAR_MODE === 'lazy') {
        const limit = state.sidebarPage * state.sidebarPageSize;
        if (all.length > limit) {
          footerHtml = '<button class="load-more" data-loadmore="1">' + t('loadMore') + '（' + (all.length - limit) + '）</button>';
        } else if (all.length > state.sidebarPageSize) {
          footerHtml = '<span class="pg-info">' + t('allLoaded') + ' · ' + all.length + '</span>';
        }
      } else if (all.length > 0) {
        footerHtml = pagerHTML(state.sidebarPage, pages);
      }
      document.getElementById('sidebarPager').innerHTML = footerHtml;
      layoutSidebarList();
      updateItemNav();
    }

    function renderSidebarChips() {
      const chips = [];
      // 报告日期：与其它侧栏筛选一样以标签形式展示（此前只写在输入框里，选中后无标签、无法一键移除）。
      if (state.reportDateFilter) {
        chips.push({
          label: t('sidebarReportDate') + ': ' + state.reportDateFilter,
          clear: function () {
            state.reportDateFilter = '';
            const input = document.getElementById('reportDateFilter');
            if (input) { input.value = ''; input.parentElement.classList.remove('has-value'); }
          },
        });
      }
      if (state.itemFilter !== 'ALL') {
        chips.push({
          label: t('statusChipLabel') + (state.itemFilter === 'PASSED' ? t('sidebarStatusPassed') : (state.itemFilter === 'WARN' ? t('sidebarStatusWarn') : t('sidebarStatusFailed'))),
          clear: function () { state.itemFilter = 'ALL'; document.getElementById('itemFilter').value = 'ALL'; },
        });
      }
      state.itemPlatforms.forEach(function (v) {
        chips.push({
          label: t('platformChip') + v,
          clear: function () { const i = state.itemPlatforms.indexOf(v); if (i !== -1) state.itemPlatforms.splice(i, 1); },
        });
      });
      state.itemProducts.forEach(function (v) {
        const it = DATA.items.find(function (x) { return x.product === v; });
        const catLabel = it && it.productCategory ? productCategoryLabel(it.productCategory) : '';
        chips.push({
          label: t('productChip') + (catLabel ? catLabel + ' / ' : '') + v,
          clear: function () { const i = state.itemProducts.indexOf(v); if (i !== -1) state.itemProducts.splice(i, 1); },
        });
      });
      SIDEBAR_FILTERS = chips;
      // 标签数 > 1 时提供「清除全部」，统一清除 Item 列表的筛选状态。
      const clearAll = chips.length > 1
        ? '<button class="filter-clear-all" data-side-clear-all="1" title="' + t('clearAllFilters') + '">' + t('clearAllFilters') + '</button>'
        : '';
      document.getElementById('sidebarChips').innerHTML = chips.map((c, i) =>
        '<span class="filter-chip">' + esc(c.label) + '<button data-sideclear="' + i + '" title="' + t('filterClearThis') + '">✕</button></span>'
      ).join('') + clearAll;
      document.getElementById('platformFilterBtn').classList.toggle('has-filter', state.itemPlatforms.length > 0);
      document.getElementById('productFilterBtn').classList.toggle('has-filter', state.itemProducts.length > 0);
      renderChipMatchCount('sidebarMatchCount', chips.length, filteredItems().length);
      // 标签区高度变化会影响列表起始位置：必须在写入标签后重新布局，
      // 否则新增/移除标签时 #sidebarList 的 top 会沿用过时高度，首个 item 被标签遮挡。
      layoutSidebarList();
      // 标签（“匹配 N 项”）也反映筛选后的 item 总数 → 常驻导航的显隐/位置需跟着刷新。
      updateItemNav();
    }

    // 清除全部 Item 列表筛选标签（报告日期 / 状态 / 平台 / 产品）并重置分页。
    function clearAllSidebarFilters() {
      state.reportDateFilter = '';
      state.itemFilter = 'ALL';
      state.itemPlatforms = [];
      state.itemProducts = [];
      state.sidebarPage = 1;
      const f = document.getElementById('itemFilter');
      if (f) f.value = 'ALL';
      const d = document.getElementById('reportDateFilter');
      if (d) { d.value = ''; d.parentElement.classList.remove('has-value'); }
      renderSidebar();
      renderSidebarChips();
    }

    function syncMiniSummary() {
      const backTop = document.getElementById('backTop');
      if (backTop) backTop.classList.toggle('show', window.scrollY > 420);
      const s = document.getElementById('summary');
      const mini = document.getElementById('miniSummary');
      if (!s || !mini) return;
      const tb = document.querySelector('.topbar');
      const tbH = tb ? tb.offsetHeight : 0;
      let shouldShow;
      if (document.body.classList.contains('top-collapsed')) {
        shouldShow = window.scrollY >= tbH + 4;
      } else {
        shouldShow = s.getBoundingClientRect().bottom < 0;
      }
      mini.classList.toggle('show', shouldShow);
    }

    function updateMiniSummary(s) {
      const el = document.getElementById('miniSummary');
      if (!el) return;
      el.innerHTML =
        '<span class="ms-item">' + t('passRate') + ' <b class="ok">' + rateLabel(s.passed, s.failed, s.total) + '</b></span>' +
        '<span class="ms-item">' + t('failed') + ' <b class="bad">' + s.failed + '</b></span>' +
        (warningsEnabled()
          ? '<span class="ms-item">' + t('warnings') + ' <b class="warn">' + s.warnings + '/<span class="num-muted">' + s.warningsIgnored + '</span></b></span>'
          : '');
    }

    function renderSummary() {
      if (!DATA.items.length) {
        document.getElementById('summary').innerHTML = '<div class="empty-hint">' + t('emptyDataTitle') + '</div>';
        updateMiniSummary({ rate: 0, failed: 0, warnings: 0, warningsIgnored: 0 });
        return;
      }
      const s = scopeStats();
      const cards = [
        { label: t('fieldsTotal'), value: s.total, cls: '', action: 'fields', active: state.tab === 'fields' && state.colFilter.result === 'ALL', tip: t('tipFields') },
        { label: t('passed'), value: s.passed, cls: 'ok', action: 'passed', active: state.tab === 'fields' && state.colFilter.result === 'PASSED', tip: t('tipPassed') },
        { label: t('failed'), value: s.failed, cls: 'bad', action: 'failed', active: state.tab === 'fields' && state.colFilter.result === 'FAILED', tip: t('tipFailed') },
        { label: t('passRate'), value: rateLabel(s.passed, s.failed, s.total), cls: '', action: 'rate', active: false, tip: t('tipRate') },
        { label: t('warnings'), value: s.warnings + '/<span class="num-muted">' + s.warningsIgnored + '</span>', cls: 'warn', action: 'warnings', active: state.tab === 'warnings', tip: t('tipWarnings'), feature: 'warnings' },
        { label: t('errors'), value: s.errors, cls: 'bad', action: 'errors', active: state.tab === 'errors', tip: t('tipErrors') },
      ];
      // `features.warnings` 关闭时整张「警告」统计卡不渲染（而不是显示 0：0 会被误读为「确实没有警告」）。
      document.getElementById('summary').innerHTML = cards.filter(function (c) {
        return !c.feature || warningsEnabled();
      }).map(c => {
        const cls = 'card' + (c.action ? ' clickable' : '') + (c.active ? ' active-filter' : '');
        const attr = (c.action ? ' data-action="' + c.action + '"' : '') + (c.tip ? ' title="' + esc(c.tip) + '"' : '');
        return '<div class="' + cls + '"' + attr + '>' +
          '<div class="card-label">' + c.label + '</div>' +
          '<div class="card-value ' + c.cls + '">' + c.value + '</div></div>';
      }).join('');
      updateMiniSummary(s);
    }

    function renderMeta() {
      const it = currentItem();
      // 悬停即弹出关联属性浮层，故用 aria-label 代替原生 title（避免系统提示盖住浮层）。
      document.getElementById('itemMeta').innerHTML = '<a class="item-meta-link" data-item-info="1" aria-label="' + esc(t('viewItemAttrs')) + '">' + esc(it.tradeId) + '</a>';
      document.getElementById('reportMeta').textContent = t('reportDateLabel') + it.reportDate + '　　' + t('generatedAtLabel') + it.generatedAt;
      document.getElementById('channelMeta').textContent = t('channelMetaLabel') +
        it.channels.map(c => c.name + '（' + channelDesc(c.name) + '）').join('　');
    }

    // item 关联属性浮层：鼠标悬停（而非点击）展示，首行为带标签与复制按钮的 Item ID。
    let ITEM_INFO_HIDE_TIMER = null;
    function scheduleItemInfoHide() {
      clearTimeout(ITEM_INFO_HIDE_TIMER);
      ITEM_INFO_HIDE_TIMER = setTimeout(function () {
        const el = POPOVER.el;
        // 鼠标已移到浮层内（便于点击复制按钮）时保持展开。
        if (el && el.__itemInfoHover) return;
        closePopover();
      }, 200);
    }
    function openItemInfoPopover(anchor, item) {
      if (anchor.classList.contains('active')) { closePopover(); return; }
      const cpId = item.counterpartyItemId;
      const cpInData = !!cpId && DATA.items.some(function (x) { return x.tradeId === cpId; });
      const cp = cpInData
        ? '<a class="cp-link" data-cp-item="' + esc(cpId) + '" title="' + t('jumpToItem') + '">' + esc(cpId) + '</a>'
        : (cpId
          ? '<span class="cp-link cp-static" data-cp-missing="1" title="' + t('counterpartyNotInDataTip') + '">' + esc(cpId) + '</span>'
          : '<span class="num-muted">' + t('counterpartyNone') + '</span>');
      const cpNote = (!cpInData && cpId)
        ? '<div class="cp-static-note" data-cp-missing="1"></div>'
        : '';
      const copyBtn = function (v) {
        return v ? '<button class="copy-btn" data-copy="' + esc(v) + '" title="' + t('copyValue') + '" aria-label="' + t('copyValue') + '">⧉</button>' : '';
      };
      const html =
        '<div class="item-info-row"><span class="iir-label">' + t('itemIdLabel') + '</span><span class="mono">' + esc(item.tradeId) + '</span>' + copyBtn(item.tradeId) + '</div>' +
        '<div class="item-info-row"><span class="iir-label">' + t('counterpartyLabel') + '</span>' + cp + copyBtn(item.counterpartyItemId) + '</div>' +
        cpNote +
        '<div class="item-info-row"><span class="iir-label">' + t('platformOriTradeIdLabel') + '</span><span class="mono">' + esc(item.platformOriTradeId || t('counterpartyNone')) + '</span>' + copyBtn(item.platformOriTradeId) + '</div>' +
        '<div class="item-info-row"><span class="iir-label">' + t('platformOriTradeDealIdLabel') + '</span><span class="mono">' + esc(item.platformOriTradeDealId || t('counterpartyNone')) + '</span>' + copyBtn(item.platformOriTradeDealId) + '</div>';
      const pop = openPopover(anchor, html, '', 340);
      // 鼠标进入浮层时保持展开，移出后延迟收起。
      pop.addEventListener('mouseover', function () { pop.__itemInfoHover = true; clearTimeout(ITEM_INFO_HIDE_TIMER); });
      pop.addEventListener('mouseout', function (e) {
        if (e.relatedTarget && pop.contains(e.relatedTarget)) return;
        pop.__itemInfoHover = false;
        scheduleItemInfoHide();
      });
      pop.addEventListener('click', function (e) {
        const cb = e.target.closest('.copy-btn');
        if (cb) {
          copyText(cb.getAttribute('data-copy'));
          cb.classList.add('copied');
          setTimeout(function () { cb.classList.remove('copied'); }, 1200);
          return;
        }
        const miss = e.target.closest('[data-cp-missing]');
        if (miss) {
          const note = pop.querySelector('.cp-static-note');
          if (note) {
            const old = note.textContent;
            note.textContent = t('counterpartyNotInDataTip');
            note.classList.add('cp-note-flash');
            clearTimeout(note._cpT);
            note._cpT = setTimeout(function () {
              note.textContent = old;
              note.classList.remove('cp-note-flash');
            }, 2200);
          }
          return;
        }
        const a = e.target.closest('[data-cp-item]');
        if (!a) return;
        const id = a.getAttribute('data-cp-item');
        closePopover();
        if (DATA.items.some(function (x) { return x.tradeId === id; })) selectItem(id);
      });
    }

    function fileEntryName(v) {
      if (v && typeof v === 'object') return v.name != null ? String(v.name) : '';
      return String(v == null ? '' : v);
    }
    function fileEntryPath(v) {
      if (v && typeof v === 'object') return v.path != null ? String(v.path) : '';
      return '';
    }
    function fileLinkHTML(v) {
      const name = fileEntryName(v);
      const path = fileEntryPath(v);
      if (path) return '<a class="file-link" href="' + esc(path) + '" target="_blank" rel="noopener" title="' + esc(path) + '">' + esc(name) + '</a>';
      return '<span class="file-name" title="' + esc(name) + '">' + esc(name) + '</span>';
    }

    function renderReportCats() {
      const cat = state.reportCat;
      document.getElementById('reportInfo').style.display = cat ? 'block' : 'none';
      document.getElementById('paneCharts').hidden = cat !== 'charts';
      document.getElementById('paneFiles').hidden = cat !== 'files';
      document.getElementById('paneNote').hidden = cat !== 'note';
      document.querySelectorAll('.report-cat').forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-cat') === cat);
      });
    }

    function renderFiles() {
      const it = currentItem();
      const chs = state.channel === 'ALL' ? it.channels : it.channels.filter(c => c.name === state.channel);
      const stripColon = function (s) { return String(s || '').replace(/\s*[:：]\s*$/, ''); };
      const fileRowHTML = function (tag, cls, tip, v, meta) {
        return '<div class="file-row">' +
          '<span class="ftag ' + cls + '" title="' + esc(tip) + '">' + tag + '</span>' +
          fileLinkHTML(v) +
          (meta ? '<span class="file-meta">' + esc(meta) + '</span>' : '') +
          '</div>';
      };
      const html = chs.map(function (ch) {
        const eoRows = ((ch.files && ch.files.eo) || []).map(function (v) { return fileRowHTML('EO', 'ftag-eo', stripColon(t('filesEO')), v); }).join('');
        const aoTip = stripColon(ch.format === 'csv' ? t('filesAOCsv') : t('filesAO'));
        const aoRows = ((ch.files && ch.files.ao) || []).map(function (v) { return fileRowHTML('AO', 'ftag-ao', aoTip, v); }).join('');
        // 额外输入文件（files.other）：与 EO / AO 同一套展示与交互（可点击打开、同名标签配色区分）。
        const exRows = ((ch.files && ch.files.other) || []).map(function (v) { return fileRowHTML('EX', 'ftag-ex', stripColon(t('filesOther')), v); }).join('');
        const xl = (ch.files && ch.files.excel) || {};
        const xlRow = fileRowHTML('XL', 'ftag-xl', stripColon(t('filesExcel')), { name: xl.file, path: xl.path }, 'sheet: ' + (xl.sheet || ''));
        return '<div class="file-card">' +
          '<div class="fc-head">' + esc(ch.name) + '</div>' +
          '<div class="fc-body">' + eoRows + aoRows + exRows + xlRow + '</div>' +
          '</div>';
      }).join('');
      document.getElementById('filesPanel').innerHTML =
        '<div class="files-title">' + t('filesTitle') + '</div>' +
        '<div class="files-grid">' + html + '</div>';
    }

    function renderTaskNote() {
      const desc = (BATCH_STATE.active && typeof BATCH_STATE.active.description === 'string' && BATCH_STATE.active.description.trim())
        ? BATCH_STATE.active.description
        : TASK_NOTE;
      document.getElementById('taskNote').innerHTML =
        '<div class="task-note-title">' + t('taskNoteTitle') + '</div>' +
        '<div class="task-note-text">' + esc(desc).replace(/\n/g, '<br>') + '</div>' +
        (APP_FEATURES.descriptionEx ? '<div class="task-note-descex" id="taskNoteDescEx"></div>' : '');
      ensureDescriptionEx();
    }

    /* ---------- 任务说明扩展内容（batch-meta.json 的 descriptionEx，只读） ----------
     * 数据通路：索引只带 batch-meta.json 的路径（metaUrl），内容在打开「任务说明」时懒加载
     * （fetchJSONCached：ETag + IndexedDB，重复打开不再下载）；内容不进 batches-index.json。
     * 只读：POST /api/batch 的白名单不含 descriptionEx；批次详情/描述编辑均不涉及它。
     * 扩展点：新增 contentType 时在 core.js 加解析纯函数，再在下面的注册表登记一个渲染器。 */
    let DESC_EX_STATE = {
      seq: 0,            // 加载代次：批次切换后丢弃过期响应
      batchId: '',
      status: 'idle',    // idle / loading / ready / empty / error
      ex: null,          // 归一化后的 { contentType, plainContent, truncated }
      parsed: null,      // 渲染器解析结果（表格结构或 null）
      renderer: null,
      note: '',          // 回退/告警说明（i18n 键或已拼接文本）
      page: 1,
      filters: [],       // 表头字段搜索：按列自由输入（AND 组合）
      sort: { col: -1, dir: 1 },
      pagerOpen: false,  // 竖向页码默认收起（由右侧 ▸ 三角展开）
      colWidths: null,   // 列宽（按整表最大内容宽度计算，分页切换时宽度固定）
    };

    function descExPageSize() {
      const n = APP_LIMITS.descExPageSize;
      return (typeof n === 'number' && n > 0) ? Math.floor(n) : 5;
    }

    // 渲染器注册表。parse(raw) -> 渲染所需数据（失败返回 null 走纯文本回退）；
    // render(ctx) -> HTML 字符串（ctx 提供 esc/t/pageSize 等）。
    const DESC_EX_RENDERERS = {
      markdowntable: {
        label: 'markDownTable',
        parse: function (raw) {
          const tb = parseMarkdownTable(raw);
          return (tb && tb.header && tb.header.length) ? tb : null;
        },
        render: renderDescExTableBlock,
      },
      text: {
        label: 'text',
        parse: function () { return null; },
        render: renderDescExTextBlock,
      },
    };

    function descExRenderer(contentType) {
      const key = String(contentType || '').toLowerCase();
      return DESC_EX_RENDERERS[key] || null;
    }

    function descExMetaUrl(b) {
      return (b && typeof b.metaUrl === 'string' && b.metaUrl) ? resolveUrl(indexBaseUrl(), b.metaUrl) : '';
    }

    // 懒加载 + 首帧渲染（renderTaskNote 每次都会调用，靠 batchId/status 去重）。
    function ensureDescriptionEx() {
      const box = document.getElementById('taskNoteDescEx');
      if (!box) return;
      if (!APP_FEATURES.descriptionEx) { box.innerHTML = ''; return; }
      const b = BATCH_STATE.active;
      const url = descExMetaUrl(b);
      if (!b || !url) { box.innerHTML = ''; return; }

      if (DESC_EX_STATE.batchId === b.batchId && DESC_EX_STATE.status !== 'idle') {
        paintDescriptionEx(box);
        return;
      }
      const seq = ++DESC_EX_STATE.seq;
      DESC_EX_STATE = {
        seq: seq, batchId: b.batchId, status: 'loading', ex: null, parsed: null,
        renderer: null, note: '', page: 1, filters: [], sort: { col: -1, dir: 1 },
        pagerOpen: false, colWidths: null,
      };
      box.innerHTML = '<div class="descex-note">' + esc(t('descExLoading')) + '</div>';
      fetchJSONCached(url).then(function (meta) {
        if (DESC_EX_STATE.seq !== seq) return;                 // 批次已切换：丢弃过期响应
        const ex = normalizeDescriptionEx(meta && meta.descriptionEx);
        if (!ex) {
          DESC_EX_STATE.status = 'empty';
        } else {
          const r = descExRenderer(ex.contentType);
          const parsed = r ? r.parse(ex.plainContent) : null;
          if (r && parsed) {
            DESC_EX_STATE.status = 'ready';
            DESC_EX_STATE.ex = ex;
            DESC_EX_STATE.renderer = r;
            DESC_EX_STATE.parsed = parsed;
          } else {
            // 未知 contentType 或解析失败 -> 纯文本回退（永不空白、永不报错）。
            DESC_EX_STATE.status = 'ready';
            DESC_EX_STATE.ex = ex;
            DESC_EX_STATE.renderer = DESC_EX_RENDERERS.text;
            DESC_EX_STATE.parsed = null;
            DESC_EX_STATE.note = r ? t('descExBadTable') : (t('descExUnsupported') + ex.contentType);
          }
        }
        const now = document.getElementById('taskNoteDescEx');
        if (now) paintDescriptionEx(now);
      }).catch(function () {
        if (DESC_EX_STATE.seq !== seq) return;
        DESC_EX_STATE.status = 'error';
        const now = document.getElementById('taskNoteDescEx');
        if (now) paintDescriptionEx(now);
      });
    }

    function paintDescriptionEx(box) {
      const st = DESC_EX_STATE;
      if (!box) return;
      if (st.status === 'loading') { box.innerHTML = '<div class="descex-note">' + esc(t('descExLoading')) + '</div>'; return; }
      if (st.status === 'error') { box.innerHTML = '<div class="descex-note">' + esc(t('descExLoadFail')) + '</div>'; return; }
      if (st.status !== 'ready' || !st.ex) { box.innerHTML = ''; return; }
      const r = st.renderer || DESC_EX_RENDERERS.text;
      const notes = [];
      if (st.note) notes.push(esc(st.note));
      if (st.ex.truncated) notes.push(esc(t('descExTruncated')));
      if (st.parsed && Array.isArray(st.parsed.issues)) {
        st.parsed.issues.forEach(function (is) {
          if (is.kind === 'ragged') notes.push(esc(t('descExRagged')) + '（' + is.count + '）');
          if (is.kind === 'skipped') notes.push(esc(t('descExSkipped')) + '（' + is.count + '）');
        });
      }
      box.innerHTML = r.render({ esc: esc, t: t }) +
        (notes.length ? '<div class="descex-note">' + notes.join(' · ') + '</div>' : '');
      bindDescriptionEx(box);
    }

    // 事件只重绘该块（不触发 render()），避免丢失页码/筛选/排序状态与输入焦点。
    function bindDescriptionEx(box) {
      if (box.__descexBound) return;
      box.__descexBound = true;
      box.addEventListener('click', function (e) {
        const th = e.target.closest('[data-descex-sort]');
        if (th) {
          const col = parseInt(th.getAttribute('data-descex-sort'), 10);
          const s = DESC_EX_STATE.sort;
          if (s.col === col) {
            if (s.dir === 1) s.dir = -1;
            else { s.col = -1; s.dir = 1; }                    // 升序 -> 降序 -> 原序
          } else { s.col = col; s.dir = 1; }
          DESC_EX_STATE.page = 1;
          paintDescriptionEx(box);
          return;
        }
        const pg = e.target.closest('[data-descex-page]');
        if (pg && !pg.disabled) {
          DESC_EX_STATE.page = parseInt(pg.getAttribute('data-descex-page'), 10) || 1;
          paintDescriptionEx(box);
          return;
        }
        const tgl = e.target.closest('[data-descex-pager-toggle]');
        if (tgl) {
          DESC_EX_STATE.pagerOpen = !DESC_EX_STATE.pagerOpen;
          paintDescriptionEx(box);
        }
      });
      // 表头字段筛选：与主列表一致 —— 列头右侧一个 ⚲ 图标，点击弹出自由输入框（列之间 AND）。
      // 注意：不能复用主列表的 .hf-toggle（其点击由全局处理器接管），故用 .descex-fbtn（同一视觉样式）。
      box.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-descex-filter-btn]');
        if (!btn) return;
        const k = parseInt(btn.getAttribute('data-descex-filter-btn'), 10);
        if (btn.classList.contains('active')) { closePopover(); return; }
        const wrap = document.createElement('div');
        wrap.innerHTML = '<input type="search" class="pop-control" placeholder="' + esc(t('descExFilter')) + '" value="' + esc(DESC_EX_STATE.filters[k] || '') + '">';
        const input = wrap.firstChild;
        const pop = openPopover(btn, input.outerHTML, '', 220);
        const ctrl = pop.querySelector('.pop-control');
        if (ctrl) {
          ctrl.focus();
          ctrl.addEventListener('input', function () {
            DESC_EX_STATE.filters[k] = ctrl.value;
            DESC_EX_STATE.page = 1;
            paintDescriptionEx(box);
          });
        }
      }, true);
    }

    // 竖向页码控件（默认收起，由右侧 ▸ 三角展开）：上一页（上） / 窗口化页码 / 下一页（下） / 页码指示器。
    // 箭头**沿用主列表分页的同一字符（‹ ›）**，仅用 CSS 旋转 90° 得到上下方向 —— 风格与尺寸完全不变。
    function descexPagerHTML(page, pages) {
      let html = '<div class="descex-pager-col">';
      html += '<button class="descex-pager-toggle" data-descex-pager-toggle title="' + t('descExPagerToggle') + '"' +
        ' aria-label="' + t('descExPagerToggle') + '" aria-expanded="' + (DESC_EX_STATE.pagerOpen ? 'true' : 'false') + '">' +
        (DESC_EX_STATE.pagerOpen ? '▾' : '▸') + '</button>';
      if (DESC_EX_STATE.pagerOpen) {
        html += '<div class="descex-pager">';
        html += '<button class="pg" data-descex-page="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + ' title="' + t('pagePrev') + '"><span class="pg-ico">‹</span></button>';
        pageItems(page, pages).forEach(function (it) {
          html += it === null
            ? '<span class="pg-gap">…</span>'
            : '<button class="pg' + (it === page ? ' cur' : '') + '" data-descex-page="' + it + '">' + it + '</button>';
        });
        html += '<button class="pg" data-descex-page="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + ' title="' + t('pageNext') + '"><span class="pg-ico">›</span></button>';
        html += '<span class="pg-info">' + page + '/' + pages + '</span>';
        html += '</div>';
      }
      return html + '</div>';
    }

    // 列宽：按整表（含所有行）的最大内容宽度估算，保证分页切换时表格宽度固定。
    // 估算会额外计入：行内 `code` 的内边距、以及表头右侧的排序箭头 + 筛选图标占位。
    function descExColWidths(tb, withTools) {
      if (Array.isArray(DESC_EX_STATE.colWidths) && DESC_EX_STATE.colWidths.length === tb.header.length) return DESC_EX_STATE.colWidths;
      let ctx2d = null;
      try {
        ctx2d = document.createElement('canvas').getContext('2d');
        const fam = getComputedStyle(document.body).fontFamily || 'sans-serif';
        ctx2d.font = '12px ' + fam;
      } catch (e) { ctx2d = null; }
      const textW = function (s) { return ctx2d ? ctx2d.measureText(s).width : String(s).length * 7; };
      const codeW = function (s) { return Math.floor(((String(s).match(/`/g) || []).length) / 2) * 8; };
      const headExtra = withTools ? 34 : 0;   // 排序箭头 + 筛选图标
      const measured = tb.header.map(function (h, k) {
        let w = textW(h.text) + codeW(h.text);
        tb.rows.forEach(function (row) {
          const raw = row[k] ? String(row[k].text || '') : '';
          const cw = textW(raw) + codeW(raw);
          if (cw > w) w = cw;
        });
        return w + headExtra;
      });
      const widths = fitColWidths(measured, {
        padFirst: 14 + 10, padMid: 10 + 10, padLast: 10 + 14, min: 56, max: 360,
      });
      DESC_EX_STATE.colWidths = widths;
      return widths;
    }

    // markDownTable 渲染器：表头字段筛选（⚲ 弹框）+ 列排序 + 折叠式竖向分页（只读）；单元格统一左对齐。
    // 总页数 ≤ DESC_EX_TOOLS_MAX_PAGES（默认 3）时不展示排序/筛选图标，保持纯描述性（数据量小无需工具）。
    function renderDescExTableBlock(ctx) {
      const tb = DESC_EX_STATE.parsed;
      const all = tb.rows;
      const tools = descExToolsVisible(all.length, descExPageSize());
      const matched = tools ? filterTableRows(all, DESC_EX_STATE.filters) : all;
      const sorted = tools ? sortTableRows(matched, DESC_EX_STATE.sort.col, DESC_EX_STATE.sort.dir) : matched;
      const pg = paginateRows(sorted, DESC_EX_STATE.page, descExPageSize());
      DESC_EX_STATE.page = pg.page;
      const widths = descExColWidths(tb, tools);

      const head = tb.header.map(function (h, k) {
        if (!tools) return '<th>' + inlineMarkdown(h.raw) + '</th>';
        const arrow = DESC_EX_STATE.sort.col === k ? (DESC_EX_STATE.sort.dir === 1 ? '▲' : '▼') : '⇅';
        const on = String(DESC_EX_STATE.filters[k] || '').trim() !== '';
        return '<th>' +
          '<span class="descex-head" data-descex-sort="' + k + '" title="' + ctx.esc(ctx.t('descExSortTitle')) + '">' + inlineMarkdown(h.raw) +
          ' <span class="sort-arrow">' + arrow + '</span></span>' +
          '<button class="descex-fbtn' + (on ? ' active' : '') + '" data-descex-filter-btn="' + k + '" title="' + ctx.esc(ctx.t('descExFilter')) + '"' +
          ' aria-label="' + ctx.esc(ctx.t('descExFilter') + ' ' + h.text) + '">⚲</button></th>';
      }).join('');

      const body = pg.slice.map(function (row) {
        return '<tr>' + row.map(function (c) {
          return '<td>' + inlineMarkdown(c.raw) + '</td>';
        }).join('') + '</tr>';
      }).join('') || '<tr><td colspan="' + tb.header.length + '" class="empty">' + ctx.esc(ctx.t('descExNoMatch')) + '</td></tr>';

      const cols = '<colgroup>' + widths.map(function (w) { return '<col style="width:' + w + 'px">'; }).join('') + '</colgroup>';
      // table-layout: fixed 需显式给出表格宽度（= 各列之和），否则浏览器会按「撑满可用宽度」计算而忽略 col 宽度。
      const totalW = widths.reduce(function (a, b) { return a + b; }, 0);
      // 页码控件：竖向、位于表格右侧，默认收起（▸ 展开 / ▾ 收起）；仅有 1 页时不占位。
      const pager = pg.pages > 1 ? descexPagerHTML(pg.page, pg.pages) : '';

      return '<div class="descex-frame"><div class="descex-flex">' +
          '<div class="descex-scroll"><table class="descex-table descex-fixed" style="width:' + totalW + 'px">' + cols + '<thead>' +
            '<tr>' + head + '</tr>' +
          '</thead><tbody>' + body + '</tbody></table></div>' +
          pager +
        '</div></div>';
    }

    // 纯文本渲染器（未知 contentType / 解析失败的回退）。
    function renderDescExTextBlock(ctx) {
      return '<div class="descex-text">' + ctx.esc(DESC_EX_STATE.ex.plainContent) + '</div>';
    }

    // creationType：batch-meta.json 优先（经扫描器写入索引），回退到数据文件顶层；缺省视为 sample。
    function currentCreationType() {
      if (BATCH_STATE.active && BATCH_STATE.active.creationType) return BATCH_STATE.active.creationType;
      if (DATA && DATA.creationType) return DATA.creationType;
      return 'sample';
    }
    // 示例数据提示：creationType === 'user' 时不展示；'sample'（或缺省）时展示。
    function applyCreationType() {
      const el = document.getElementById('sampleDataNote');
      if (!el) return;
      el.style.display = currentCreationType() === 'user' ? 'none' : '';
    }

    function renderTabs() {
      const s = scopeStats();
      const tabs = [
        ['fields', t('tabFields'), s.total, null],
        ['errors', t('tabErrors'), s.errors, null],
      ];
      // 警告关时连页签一起移除（计数为 0 的页签会让用户以为数据被弄丢了）。
      if (warningsEnabled()) tabs.splice(1, 0, ['warnings', t('tabWarnings'), s.warnings + '/' + s.warningsIgnored, null]);
      if (APP_FEATURES.uncomparedXpath || APP_FEATURES.uncomparedCsv) tabs.push(['uncompared', t('tabUncompared'), s.uncompared + '/' + s.uncomparedIgnored, t('tipUncompared')]);
      if (APP_FEATURES.uncomparedItems) tabs.push(['uncomparedItems', t('tabUncomparedItems'), s.skipped, t('tipUncomparedItems')]);
      if (APP_FEATURES.logs) tabs.push(['logs', t('tabLogs'), s.logs, null]);
      if (APP_FEATURES.compare) tabs.push(['compare', t('tabCompare'), null, null]);
      document.getElementById('tabs').innerHTML = tabs.map(function (t) {
        const cls = state.tab === t[0] ? 'tab active' : 'tab';
        return '<button class="' + cls + '" data-tab="' + t[0] + '"' + (t[3] ? ' title="' + esc(t[3]) + '"' : '') + '>' + t[1] +
          (t[2] === null ? '' : '<span class="tab-count">' + t[2] + '</span>') + '</button>';
      }).join('');
    }

    function channelCount(chName, tab) {
      const it = currentItem();
      if (!it) return 0;
      const enabled = comparedChannelNames(it);
      const activeNames = chName === 'ALL' ? enabled : (enabled.indexOf(chName) === -1 ? [] : [chName]);
      if (tab === 'fields') return flatFields(it).filter(r => activeNames.indexOf(r.channel) !== -1 && sourceMatches(r.source)).length;
      if (tab === 'warnings') return (it.warnings || []).filter(w => activeNames.indexOf(w.channel) !== -1 && sourceMatches(w.source) && !msgIsIgnored('warnings', enrichMsg(w))).length;
      if (tab === 'errors') return (it.errors || []).filter(e => activeNames.indexOf(e.channel) !== -1 && sourceMatches(e.source)).length;
      if (tab === 'uncompared') return (it.uncompared || []).filter(u => (u.channel == null || activeNames.indexOf(u.channel) !== -1) && sourceMatches(u.source) && !msgIsIgnored('uncompared', enrichMsg(u))).length;
      if (tab === 'uncomparedItems') {
        const list = DATA.skippedItems || [];
        return list.filter(s => (chName === 'ALL' || s.channel == null || s.channel === chName) && sourceMatches(s.source)).length;
      }
      if (tab === 'logs') return (it.logs || []).filter(l => (chName === 'ALL' || l.channel === chName) && sourceMatches(l.source)).length;
      return 0;
    }

    function sourceCount(srcName, tab) {
      const it = currentItem();
      if (!it) return 0;
      const enabled = comparedChannelNames(it);
      const chNames = state.channel === 'ALL' ? enabled : (enabled.indexOf(state.channel) === -1 ? [] : [state.channel]);
      const srcMatch = function (s) { return srcName === 'ALL' || s === srcName; };
      if (tab === 'fields') return flatFields(it).filter(r => chNames.indexOf(r.channel) !== -1 && srcMatch(r.source)).length;
      if (tab === 'warnings') return (it.warnings || []).filter(w => chNames.indexOf(w.channel) !== -1 && srcMatch(w.source) && !msgIsIgnored('warnings', enrichMsg(w))).length;
      if (tab === 'errors') return (it.errors || []).filter(e => chNames.indexOf(e.channel) !== -1 && srcMatch(e.source)).length;
      if (tab === 'uncompared') {
        const list = it.uncompared || [];
        return list.filter(u => (u.channel == null || chNames.indexOf(u.channel) !== -1) && srcMatch(u.source) && !msgIsIgnored('uncompared', enrichMsg(u))).length;
      }
      if (tab === 'uncomparedItems') {
        const list = DATA.skippedItems || [];
        return list.filter(s => (s.channel == null || chNames.indexOf(s.channel) !== -1) && srcMatch(s.source)).length;
      }
      if (tab === 'logs') return (it.logs || []).filter(l => chNames.indexOf(l.channel) !== -1 && srcMatch(l.source)).length;
      return 0;
    }

    function renderChannelTabs() {
      const it = currentItem();
      const enabledSet = comparedChannelNames(it);
      const chs = [['ALL', t('all')]].concat(it.channels.map(ch => [ch.name, ch.name]));
      const html = chs.map(([k, label]) => {
        const disabled = k !== 'ALL' && enabledSet.indexOf(k) === -1;
        const cls = 'ctab' + (state.channel === k ? ' active' : '') + (disabled ? ' disabled' : '');
        const count = disabled ? '—' : channelCount(k, state.tab);
        return '<button class="' + cls + '" data-channel="' + k + '" title="' + (disabled ? t('channelDisabled') : '') + '">' + esc(label) +
          '<span class="ctab-count">' + count + '</span></button>';
      }).join('');

      // 来源渠道筛选（可配置；来源数量 > 1 时显示）：与报告渠道联合筛选，统计联动。
      let sourceHtml = '';
      const srcNames = currentSources();
      if (APP_FEATURES.sourceFilter && srcNames.length > 1) {
        const srcs = [['ALL', t('all')]].concat(srcNames.map(function (n) { return [n, n]; }));
        sourceHtml = '<span class="source-sep"></span>' +
          srcs.map(function ([k, label]) {
            const cls = 'stab' + (state.source === k ? ' active' : '');
            const count = sourceCount(k, state.tab);
            return '<button class="' + cls + '" data-source="' + esc(k) + '" title="' + t('filterSourceTitle') + '">' + esc(label) +
              '<span class="stab-count">' + count + '</span></button>';
          }).join('');
      }

      // 「显示警告错误标记」开关：图标式按钮，仅在字段比较 tab 显示，紧邻「列选择」左侧（hover 显示名称）。
      // `features.warnings` 关闭时只剩错误圆点，文案随之变成「显示错误标记 / 隐藏错误标记」。
      const fieldMsgBtn = state.tab === 'fields'
        ? '<button class="field-msg-toggle' + (state.showFieldMsg ? ' active' : '') + '" id="fieldMsgToggle" type="button" aria-pressed="' + (state.showFieldMsg ? 'true' : 'false') + '"' +
          ' title="' + esc(t(fieldMsgToggleKey())) + '" aria-label="' + esc(t(fieldMsgToggleKey())) + '">' +
          '<span class="fmt-glyph" aria-hidden="true"></span></button>'
        : '';
      const colBtn = state.tab === 'fields' ? '<button class="col-toggle" id="colToggle">' + t('colSelector') + ' ▾</button>' : '';
      document.getElementById('channelTabs').innerHTML = html + sourceHtml + fieldMsgBtn + colBtn;
    }

    function activeFilters() {
      const list = [];
      // 报告渠道/来源渠道统一由作用域 chip 表示（标签取列名），避免与列头过滤器 chip 重复。
      if (state.channel !== 'ALL') {
        list.push({
          label: t('colChannel') + ': ' + state.channel,
          clear: function () { state.channel = 'ALL'; state.colFilter.channel = 'ALL'; state.msgFilter.channel = 'ALL'; },
        });
      }
      if (state.source && state.source !== 'ALL') {
        list.push({
          label: t('colSource') + ': ' + state.source,
          clear: function () { state.source = 'ALL'; state.colFilter.source = 'ALL'; state.msgFilter.source = 'ALL'; },
        });
      }
      // 工具栏搜索只作用于「字段比较」页签（见 filteredFields / getMsgRows）→ 其它页签不显示搜索 chip，
      // 否则会出现「有过滤标签、数据却没变」的错位。
      if (state.search.trim() && state.tab === 'fields') list.push({ label: '搜索: ' + state.search.trim(), clear: function () { state.search = ''; document.getElementById('search').value = ''; } });
      if (state.tab === 'fields') {
        COLUMNS.forEach(function (c) {
          if (c.key === 'channel' || c.key === 'source') return; // 已由上面的作用域 chip 表示
          const v = state.colFilter[c.key];
          if (v && v !== 'ALL') {
            const shown = c.key === 'type' ? valueTypeLabel(v) : v;
            list.push({
              label: colLabel(c) + ': ' + shown,
              clear: (function (key) {
                return function () {
                  const def = COLUMNS.find(function (x) { return x.key === key; });
                  state.colFilter[key] = def.filterable === 'select' ? 'ALL' : '';
                };
              })(c.key),
            });
          }
        });
        ['eo', 'ao'].forEach(function (col) {
          const sv = state.specialFilter[col];
          if (sv && sv !== 'ALL') {
            const label = col === 'eo' ? t('colEO') : t('colAO');
            const map = { empty: t('specialEmpty'), blank: t('specialBlank'), special: t('specialSpecial') };
            list.push({ label: label + '(' + (map[sv] || sv) + ')', clear: function () { state.specialFilter[col] = 'ALL'; } });
          }
        });
      } else if (MSG_COLUMNS[state.tab]) {
        MSG_COLUMNS[state.tab].forEach(function (c) {
          if (c.key === 'channel' || c.key === 'source') return; // 已由上面的作用域 chip 表示
          const v = state.msgFilter[c.key];
          if (v && v !== 'ALL') {
            const shown = c.key === 'type' ? (state.tab === 'errors' ? errorTypeLabel(v) : typeLabel(v)) : v;
            list.push({
              label: t(c.label) + ': ' + shown,
              clear: (function (key) {
                return function () { state.msgFilter[key] = c.filter === 'select' ? 'ALL' : ''; };
              })(c.key),
            });
          }
        });
      }
      return list;
    }

    function renderFilterChips() {
      ACTIVE_FILTERS = activeFilters();
      const lockCount = lockedFilterKeys().length;
      // 锁定一个空集合没有意义（例如用户把最后一项过滤清掉了 / 不可应用的过滤被丢弃）→ 自动解锁。
      if (state.filtersLocked && lockCount === 0) state.filtersLocked = false;
      const locked = state.filtersLocked;
      const shown = lockedVisibleCount();
      // 锁定按钮：行首（标签换行时位置稳定）。数字取「当前 tab 可见的锁定标签数」，
      // 而非锁定总数 —— 否则在消息类 tab 上会出现「已锁定 N 但一个标签都没有」。
      // 未锁定时只要有可锁的过滤就显示（字段比较页 = 该页过滤；消息类页 = 渠道 / 来源渠道 + 该表列头过滤）。
      const lockBtn = (locked ? shown > 0 : lockCount > 0)
        ? '<button class="filter-lock' + (locked ? ' on' : '') + '" data-lock-filters="1" aria-pressed="' + (locked ? 'true' : 'false') + '"' +
          ' title="' + esc(t(locked ? 'lockFiltersOnTip' : 'lockFiltersTip')) + '" aria-label="' + esc(t(locked ? 'lockFiltersOnTip' : 'lockFiltersTip')) + '">' +
          (locked ? esc(t('lockFiltersOn')) + ' ' + shown : esc(t('lockFilters'))) + '</button>'
        : '';
      const html = ACTIVE_FILTERS.map((f, i) =>
        '<span class="filter-chip">' + esc(f.label) +
        '<button data-clear="' + i + '" title="' + t('filterClearThis') + '">✕</button></span>'
      ).join('');
      const clearAll = ACTIVE_FILTERS.length > 1
        ? '<button class="filter-clear-all" data-clear-all="1" title="' + t('clearAllFilters') + '">' + t('clearAllFilters') + '</button>'
        : '';
      document.getElementById('filterChips').innerHTML = lockBtn + html + clearAll;
    }

    // 清除全部过滤标签，并把主列表的报告渠道/来源渠道重置为「全部」。
    function clearAllFilters() {
      state.channel = 'ALL';
      state.source = 'ALL';
      state.colFilter = { channel: 'ALL', source: 'ALL', field: '', userTag: 'ALL', eoEl: '', aoEl: '', eoCvtEl: '', aoCvtEl: '', vdtEl: '', type: 'ALL', ctxs: '', eoUnconverted: '', eo: '', aoUnconverted: '', ao: '', result: 'ALL', remarks: '' };
      state.specialFilter = { eo: 'ALL', ao: 'ALL' };
      state.msgFilter = {};
      state.search = '';
      state.page = 1;
      // 「清除全部」= 清过滤 + 解锁（锁一个空集合没有意义）。
      state.filtersLocked = false;
      const searchEl = document.getElementById('search');
      if (searchEl) searchEl.value = '';
      render();
    }

    function renderPagination(total, pages) {
      if (total === 0) return '';
      const p = state.page;
      const from = Math.max(1, p - 2), to = Math.min(pages, p + 2);
      let parts = [];
      if (pages > 3) parts.push('<button class="pg" data-page="1"' + (p === 1 ? ' disabled' : '') + ' title="' + t('pageFirst') + '">«</button>');
      parts.push('<button class="pg" data-page="' + (p - 1) + '"' + (p === 1 ? ' disabled' : '') + ' title="' + t('pagePrev') + '">‹</button>');
      for (let i = from; i <= to; i++) {
        parts.push('<button class="pg' + (i === p ? ' cur' : '') + '" data-page="' + i + '">' + i + '</button>');
      }
      parts.push('<button class="pg" data-page="' + (p + 1) + '"' + (p === pages ? ' disabled' : '') + ' title="' + t('pageNext') + '">›</button>');
      if (pages > 3) parts.push('<button class="pg" data-page="' + pages + '"' + (p === pages ? ' disabled' : '') + ' title="' + t('pageLast') + '">»</button>');
      return '<div class="pagination">' + parts.join('') +
        '<span class="pg-info">' + p + ' / ' + pages + ' ' + t('pageOf') + '</span>' +
        '<select id="pageSize">' +
        APP_LIMITS.pageSizeOptions.map(n => '<option' + (state.pageSize === n ? ' selected' : '') + '>' + n + '</option>').join('') +
        '</select></div>';
    }

    /* ---- 浮层（popover）管理 ---- */
    function closePopover() {
      if (POPOVER.el) { POPOVER.el.remove(); POPOVER.el = null; }
      if (POPOVER.cleanup) { POPOVER.cleanup(); POPOVER.cleanup = null; }
      closeValPanel();
      document.querySelectorAll('.hf-toggle.active, .col-toggle.active, .side-multi.active, .cal-btn.active, .bp-cal.active, .item-meta-link.active').forEach(b => b.classList.remove('active'));
    }

    function openPopover(anchor, contentHTML, title, width) {
      closePopover();
      const pop = document.createElement('div');
      pop.className = 'popover';
      pop.innerHTML = (title ? '<p class="popover-title">' + esc(title) + '</p>' : '') + contentHTML;
      document.body.appendChild(pop);
      const r = anchor.getBoundingClientRect();
      const w = width ? Math.min(width, window.innerWidth - 16) : Math.min(260, window.innerWidth - 16);
      pop.style.width = w + 'px';
      pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
      // 选项过多时：限高 + 内部滚动，保证能滚动看到全部选项；优先向下，下方空间不足则向上展开。
      const gap = 6;
      const below = window.innerHeight - r.bottom - gap;
      const above = r.top - gap;
      const openUp = below < above && above > 120;
      const space = openUp ? above : below;
      pop.style.maxHeight = Math.max(120, Math.min(space, window.innerHeight - 16)) + 'px';
      pop.style.overflowY = 'auto';
      if (openUp) pop.style.bottom = (window.innerHeight - r.top + gap) + 'px';
      else pop.style.top = (r.bottom + gap) + 'px';
      anchor.classList.add('active');
      POPOVER.el = pop;
      const docClick = function (e) {
        if (!pop.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) closePopover();
      };
      document.addEventListener('click', docClick);
      POPOVER.cleanup = function () { document.removeEventListener('click', docClick); };
      return pop;
    }

    /* 值/说明长文本浮层面板：position:fixed + resize:both，右下角手柄可自由拉伸宽高。 */
    function closeValPanel() {
      if (VAL_PANEL) { VAL_PANEL.remove(); VAL_PANEL = null; }
    }
    function openValPanel(anchor, text) {
      if (VAL_PANEL && VAL_PANEL.__anchor === anchor) { closeValPanel(); return; }
      closeValPanel();
      closePopover();
      closeCtxDefPopup();
      closeRulePopup();
      const panel = document.createElement('div');
      panel.className = 'val-panel';
      panel.innerHTML =
        '<pre class="val-panel-pre">' + esc(text) + '</pre>' +
        '<button class="val-panel-copy" type="button" data-val-copy="1" title="' + t('copyValue') + '" aria-label="' + t('copyValue') + '">⧉</button>';
      document.body.appendChild(panel);
      const r = anchor.getBoundingClientRect();
      const pw = panel.offsetWidth, ph = panel.offsetHeight;
      let left = r.left, top = r.bottom + 6;
      if (left + pw > window.innerWidth - 8) left = Math.max(8, window.innerWidth - pw - 8);
      if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 6);
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
      panel.__anchor = anchor;
      panel.__text = text;
      panel.addEventListener('click', function (e) {
        const cp = e.target.closest('[data-val-copy]');
        if (cp) { copyText(panel.__text); cp.classList.add('copied'); setTimeout(function () { cp.classList.remove('copied'); }, 1200); return; }
      });
      VAL_PANEL = panel;
    }

    function selectOptionsFor(col, table) {
      let arr;
      if (table === 'fields') {
        if (col === 'type') arr = ['ALL', 'id', 'num', 'date', 'code', 'product', 'text', 'multi'];
        else if (col === 'userTag') arr = ['ALL', 'platformAssertion', 'productAssertion', 'contextAssertion'];
        else if (col === 'result') arr = ['ALL', 'PASSED', 'FAILED'];
        else if (col === 'channel') arr = ['ALL'].concat(channelNames());
        else if (col === 'source') arr = ['ALL'].concat(sourceNames());
        else arr = ['ALL'];
      } else {
        if (col === 'type') arr = state.tab === 'errors' ? ['ALL'].concat(Object.keys(ERROR_TYPE_META)) : ['ALL', 'platformAssertion', 'productAssertion', 'contextAssertion'];
        else if (col === 'channel') arr = ['ALL'].concat(channelNames());
        else if (col === 'source') arr = ['ALL'].concat(sourceNames());
        else if (col === 'level') arr = ['ALL', 'WARN', 'INFO', 'NOTICE', 'DEBUG', 'ERROR', 'FATAL', 'SEVERE'];
        else arr = ['ALL'];
      }
      return arr.map(function (v) {
        let l = v;
        if (v === 'ALL') l = t('all');
        else if (col === 'source') l = v;
        else if (table === 'fields' && col === 'type') l = valueTypeLabel(v);
        else if (table === 'fields' && col === 'userTag') l = userTagLabel(v);
        else if (table === 'msg' && col === 'type') l = state.tab === 'errors' ? errorTypeLabel(v) : typeLabel(v);
        return [v, l];
      });
    }

    function openFilterPopover(btn, filterObj, col, kind, placeholder, onApply, table) {
      if (btn.classList.contains('active')) { closePopover(); return; }
      let control;
      if (kind === 'select') {
        const opts = selectOptionsFor(col, table);
        control = '<select class="pop-control">' +
          opts.map(function (o) { return '<option value="' + o[0] + '"' + (filterObj[col] === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>';
      } else {
        control = '<input class="pop-control" placeholder="' + esc(placeholder || t('search')) + '" value="' + esc(filterObj[col] || '') + '">';
      }
      const pop = openPopover(btn, control);
      const ctrl = pop.querySelector('.pop-control');
      if (ctrl.tagName === 'INPUT') ctrl.focus();
      ctrl.addEventListener(kind === 'select' ? 'change' : 'input', function () {
        filterObj[col] = ctrl.value;
        state.page = 1;
        state.msgPage = 1;
        if (onApply) onApply();
        if (kind === 'select') closePopover();
      });
    }

    function openHfPopover(btn) {
      const col = btn.getAttribute('data-hf');
      const kind = btn.getAttribute('data-kind');
      const def = COLUMNS.find(function (c) { return c.key === col; });
      openFilterPopover(btn, state.colFilter, col, kind, def ? colLabel(def) : t('toolbarSearch'), function () {
        if (col === 'channel') { state.channel = state.colFilter.channel; renderChannelTabs(); }
        else if (col === 'source') { state.source = state.colFilter.source; renderChannelTabs(); }
        refreshFieldsBody(); renderFilterChips();
      }, 'fields');
    }

    function openMsgFilterPopover(btn) {
      const col = btn.getAttribute('data-hf');
      const kind = btn.getAttribute('data-kind');
      openFilterPopover(btn, state.msgFilter, col, kind, btn.getAttribute('data-title') || '搜索', function () {
        if (col === 'channel') { state.channel = state.msgFilter.channel; state.colFilter.channel = state.channel; renderChannelTabs(); }
        else if (col === 'source') { state.source = state.msgFilter.source; state.colFilter.source = state.source; renderChannelTabs(); }
        renderContent(); renderFilterChips();
      }, 'msg');
    }

    function openSpecialPopover(btn) {
      const col = btn.getAttribute('data-special');
      const opts = [['ALL', t('all')]].concat(SPECIAL_VALUES.map(function (v) { return [v, t(SPECIAL_LABELS[v])]; }));
      const control = '<select class="pop-control">' +
        opts.map(function (o) { return '<option value="' + o[0] + '"' + (state.specialFilter[col] === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>';
      const pop = openPopover(btn, control);
      pop.querySelector('.pop-control').addEventListener('change', function (e) {
        state.specialFilter[col] = e.target.value;
        state.page = 1;
        refreshFieldsBody(); renderFilterChips();
        closePopover();
      });
    }

    function openColumnMenu(anchor) {
      if (anchor.classList.contains('active')) { closePopover(); return; }
      const buildContent = function () {
        const cols = COLUMNS.filter(isColSelectable);
        const allChecked = cols.every(function (c) { return state.columns[c.key]; });
        let html = '<label class="col-option"><input type="checkbox" data-colkey="__ALL__"' + (allChecked ? ' checked' : '') + '> ' + t('all') + '</label>';
        cols.forEach(function (c) {
          html += '<label class="col-option"><input type="checkbox" data-colkey="' + c.key + '"' + (state.columns[c.key] ? ' checked' : '') + '> ' + colLabel(c) + '</label>';
        });
        return html;
      };
      const pop = openPopover(anchor, buildContent(), t('popColTitle'));
      const bind = function () {
        pop.querySelectorAll('input[data-colkey]').forEach(function (cb) {
          cb.addEventListener('change', function () {
            const key = cb.getAttribute('data-colkey');
            if (key === '__ALL__') COLUMNS.forEach(function (c) { state.columns[c.key] = cb.checked; });
            else state.columns[key] = cb.checked;
            // 「全选」取消 / 逐列关到最后一列：自动恢复首列并提示（不允许出现 0 列表格）。
            if (ensureOneFieldCol()) showToast(t('colKeepOne'));
            renderFields();
            savePrefs();
            syncHash();
            pop.innerHTML = buildContent();
            bind();
          });
        });
      };
      bind();
    }

    function distinctValues(prop) {
      const s = [];
      DATA.items.forEach(it => { if (s.indexOf(it[prop]) === -1) s.push(it[prop]); });
      return s;
    }

    function productCategoryLabel(cat) {
      const m = PRODUCT_CATEGORIES[cat];
      return m ? t(m.label) : (cat || '');
    }

    function allowedProductPairs() {
      // 根据已选平台过滤可用「类别/子产品」组合
      const pairs = [];
      const seen = {};
      DATA.items.forEach(function (it) {
        if (state.itemPlatforms.length && state.itemPlatforms.indexOf(it.platform) === -1) return;
        const cat = it.productCategory || '';
        const sub = it.product || '';
        const k = cat + '|' + sub;
        if (!seen[k]) { seen[k] = 1; pairs.push({ cat: cat, sub: sub }); }
      });
      pairs.sort(function (a, b) { return a.cat === b.cat ? (a.sub < b.sub ? -1 : 1) : (a.cat < b.cat ? -1 : 1); });
      return pairs;
    }

    function pruneItemProducts() {
      const valid = {};
      allowedProductPairs().forEach(function (p) { valid[p.sub] = true; });
      state.itemProducts = state.itemProducts.filter(function (v) { return valid[v]; });
    }

    function openSideMulti(btn) {
      if (btn.classList.contains('active')) { closePopover(); return; }
      const field = btn.getAttribute('data-field');
      const isProduct = field === 'itemProducts';
      const title = isProduct ? t('sidebarProduct') : t('sidebarPlatform');
      const buildContent = function () {
        const allChecked = state[field].length === 0;
        let html = '<label class="col-option"><input type="checkbox" data-val="__ALL__"' + (allChecked ? ' checked' : '') + '> ' + t('all') + '</label>';
        if (isProduct) {
          const pairs = allowedProductPairs();
          let lastCat = null;
          pairs.forEach(function (p) {
            if (p.cat !== lastCat) {
              lastCat = p.cat;
              html += '<div class="pop-cat">' + esc(productCategoryLabel(p.cat)) + '</div>';
            }
            html += '<label class="col-option cat-sub"><input type="checkbox" data-val="' + esc(p.sub) + '"' + (state[field].indexOf(p.sub) !== -1 ? ' checked' : '') + '> ' + esc(p.sub) + '</label>';
          });
          if (!pairs.length) html += '<div class="pop-empty">—</div>';
        } else {
          distinctValues('platform').forEach(v => {
            html += '<label class="col-option"><input type="checkbox" data-val="' + esc(v) + '"' + (state[field].indexOf(v) !== -1 ? ' checked' : '') + '> ' + esc(v) + '</label>';
          });
        }
        return html;
      };
      const pop = openPopover(btn, buildContent(), title);
      const bind = function () {
        pop.querySelectorAll('input[data-val]').forEach(cb => {
          cb.addEventListener('change', function () {
            const v = cb.getAttribute('data-val');
            if (v === '__ALL__') {
              state[field] = [];
            } else {
              const arr = state[field];
              const idx = arr.indexOf(v);
              if (cb.checked && idx === -1) arr.push(v);
              else if (!cb.checked && idx !== -1) arr.splice(idx, 1);
            }
            if (field === 'itemPlatforms') pruneItemProducts();
            state.sidebarPage = 1;
            renderSidebar();
            renderSidebarChips();
            pop.innerHTML = buildContent();
            bind();
          });
        });
      };
      bind();
    }

    /* ---- 侧栏「复制结果集」 ----
     * 把**当前侧栏结果集**（已应用的搜索 / 日期 / 状态 / 平台 / 产品 / Trade ID 过滤之后）
     * 的某个标识列复制到剪贴板：itemId（item.tradeId）或 platformOriTradeId。
     *   - 范围恒为 state._sidebarAll（renderSidebar() 写入的完整筛选结果），与滚动位置、
     *     侧栏分页 / 懒加载都无关 —— 没筛选时就是全部 item，顺序与侧栏列表一致；
     *   - 每行一个值，自动去重（同一个 platformOriTradeId 可能对应多条 item）；
     *   - 空值跳过并在提示里给出条数（不产出空行）；
     *   - 多文件清单条目自带 platformOriTradeId，无需懒加载 item 文件。
     * ------------------------------------------------------------------ */
    function copyScopeItems() {
      return Array.isArray(state._sidebarAll) ? state._sidebarAll : filteredItems();
    }
    function copyItemFieldValues(field) {
      const res = itemFieldValues(copyScopeItems(), field);
      if (!res.values.length) { showToast(t('sidebarCopyEmpty')); return; }
      copyText(res.values.join('\n'));
      const notes = [];
      if (res.duplicates) notes.push(t('sidebarCopyDedup').replace('{M}', res.duplicates));
      if (res.skipped) notes.push(t('sidebarCopySkipped').replace('{M}', res.skipped));
      showToast(t('sidebarCopyDone').replace('{N}', res.values.length)
        + (notes.length ? ' (' + notes.join('; ') + ')' : ''));
    }
    function openItemCopyMenu(btn) {
      if (btn.classList.contains('active')) { closePopover(); return; }
      const items = copyScopeItems();
      const opt = function (field, label) {
        return '<button class="item-copy-opt" type="button" data-copy-field="' + esc(field) + '">' +
          '<span class="ico">⧉</span><span>' + esc(label) + '</span></button>';
      };
      const html = opt('tradeId', t('sidebarCopyItemId')) +
        opt('platformOriTradeId', t('sidebarCopyPlatformId')) +
        '<p class="item-copy-hint">' + esc(t('sidebarCopyHint').replace('{N}', items.length)) + '</p>';
      const pop = openPopover(btn, html, t('sidebarCopyTitle'), 240);
      pop.addEventListener('click', function (e) {
        const o = e.target.closest('[data-copy-field]');
        if (!o) return;
        copyItemFieldValues(o.getAttribute('data-copy-field'));
        closePopover();
      });
    }

    /* ---- 字段比较列表 ---- */
    function valueCellHTML(v) {
      const s = String(v);
      const long = s.length > 32 || /\r?\n/.test(s);
      if (!long) return '<span class="val-full">' + esc(s) + '</span>';
      return '<button class="val-expand" type="button" data-val-expand="1" data-val="' + esc(s) + '" title="' + t('expandValue') + '">' + esc(preview(s)) + '</button>';
    }

    /* 消息表文本列（警告信息 / 未比较说明 / 未比较原因）的折叠阈值：
       ≤ MSG_TEXT_FULL_CHARS（52 = 40 + 12）整段显示；超过则渲染成「▸ 折叠预览」（点击展开浮层）。
       折叠预览不再写死 32 字：给到 160 字（足够填满列宽），实际可见长度由**单元格宽度**决定
       （见 index.html `#mTbody .val-expand { max-width: 100% }` + text-overflow），不再留一大段空白。 */
    const MSG_TEXT_FULL_CHARS = 52;
    const MSG_TEXT_FOLD_CHARS = 160;
    function hoverCellHTML(v) {
      const s = String(v);
      const long = s.length > MSG_TEXT_FULL_CHARS || /\r?\n/.test(s);
      if (!long) return '<span class="text-full">' + esc(s) + '</span>';
      return '<button class="val-expand" type="button" data-val-expand="1" data-val="' + esc(s) + '" title="' + t('expandValue') + '">' + esc(preview(s, MSG_TEXT_FOLD_CHARS)) + '</button>';
    }

    // 统计与某字段（报告渠道-来源渠道-关联字段）关联的警告/错误条数。
    // 警告仅统计未忽略项（错误没有忽略机制，恒计）。
    function fieldMsgCount(kind, r) {
      // 警告关闭时字段行不显示琥珀色警告圆点（错误圆点不受影响）。
      if (kind === 'warnings' && !warningsEnabled()) return 0;
      const it = currentItem();
      if (!it) return 0;
      const arr = it[kind];
      if (!Array.isArray(arr)) return 0;
      const ch = r.channel, src = r.source, f = r.field;
      if (!ch || !src || !f) return 0;
      let n = 0;
      for (let i = 0; i < arr.length; i++) {
        const m = arr[i];
        if (m && m.channel === ch && m.source === src && m.field === f) {
          if (kind === 'warnings' && msgIsIgnored('warnings', enrichMsg(m))) continue;
          n++;
        }
      }
      return n;
    }

    // 字段行工具栏「显示/隐藏 警告错误标记」按钮的文案键：
    // 警告关闭时只剩错误圆点，文案不再提「警告」。
    function fieldMsgToggleKey() {
      if (warningsEnabled()) return state.showFieldMsg ? 'fieldMsgToggleOn' : 'fieldMsgToggle';
      return state.showFieldMsg ? 'fieldErrMsgToggleOn' : 'fieldErrMsgToggle';
    }

    function fieldMsgIconHTML(kind, count, r) {
      const key = kind === 'errors' ? 'fieldErrIconTitle' : 'fieldWarnIconTitle';
      const cls = kind === 'errors' ? 'err' : 'warn';
      const tip = t(key).replace('{n}', String(count));
      // 纯色圆点标记：警告/错误分别以琥珀 #f59e0b / 红 #ef4444 填充（无字形，圆点由 CSS 绘制）。
      return '<button class="field-msg-ico ' + cls + '" type="button" data-field-msg="' + kind + '"' +
        ' data-fch="' + esc(r.channel) + '" data-fsrc="' + esc(r.source) + '" data-ffield="' + esc(r.field) + '"' +
        ' title="' + esc(tip) + '" aria-label="' + esc(tip) + '"></button>';
    }

    // resultAlert（告警补充说明，与 resultText 同级）：null / 省略 / 纯空白都视为「无告警」。
    function fieldAlertText(v) {
      return typeof v === 'string' && v.trim() !== '' ? v : '';
    }

    function fieldCellHTML(r, key) {
      switch (key) {
        case 'channel': return '<td><span class="chip channel-chip">' + esc(r.channel) + '</span></td>';
        case 'source': return '<td>' + esc(r.source) + '</td>';
        case 'field': {
          const warnN = fieldMsgCount('warnings', r);
          const errN = fieldMsgCount('errors', r);
          let icos = '';
          if (warnN > 0) icos += fieldMsgIconHTML('warnings', warnN, r);
          if (errN > 0) icos += fieldMsgIconHTML('errors', errN, r);
          // 告警标记（data-detail 与字段名链接一致 → 点图标 = 点字段，打开同一份字段详情）。
          const alertIco = fieldAlertText(r.resultAlert)
            ? '<button class="field-alert-ico" type="button" data-detail="' + esc(fieldLocKey(r.channel, r.source, r.id)) + '"' +
              ' title="' + esc(t('fieldAlertTip')) + '" aria-label="' + esc(t('fieldAlertTip')) + '"></button>'
            : '';
          return '<td class="mono">' + alertIco + '<a class="val-link" data-detail="' + esc(fieldLocKey(r.channel, r.source, r.id)) + '" title="' + esc(t('viewCompareDetailTip')) + '">' + esc(r.field) + '</a>' + icos + '</td>';
        }
        case 'userTag': return '<td>' + userTagHTML(r.userTag) + '</td>';
        case 'aoEl': {
          const chip = COL_TAG
            ? (r.valueSrcFmt === 'csv'
              ? '<span class="chip vt-code" title="' + t('modalAoCsvField') + '">CSV</span> '
              : '<span class="chip channel-chip" title="' + t('modalXPath') + '">XPath</span> ')
            : '';
          return '<td>' + chip + valueCellHTML(r.aoEl || '—') + '</td>';
        }
        case 'eoEl': return '<td class="mono">' + valueCellHTML(r.eoEl || '—') + '</td>';
        case 'eoCvtEl': return '<td class="mono">' + valueCellHTML(r.eoCvtEl || '—') + '</td>';
        case 'aoCvtEl': return '<td class="mono">' + valueCellHTML(r.aoCvtEl || '—') + '</td>';
        case 'vdtEl': return '<td class="mono">' + valueCellHTML(r.vdtEl || '—') + '</td>';
        case 'eoUnconverted': return '<td>' + valueCellHTML(r.eoUnconverted || '—') + '</td>';
        case 'aoUnconverted': return '<td>' + valueCellHTML(r.aoUnconverted || '—') + '</td>';
        case 'type': return '<td><span class="vt-plain">' + esc(valueTypeLabel(r.type)) + '</span></td>';
        case 'ctxs': return '<td><div class="ctx-tags">' + (ctxTagsHTML(r.ctxs) || '') + '</div></td>';
        case 'eo': return '<td>' + valueCellHTML(r.eo) + '</td>';
        case 'ao': return '<td>' + valueCellHTML(r.ao) + '</td>';
        case 'result': {
          const pass = r.result === 'PASSED';
          return '<td><span class="badge ' + (pass ? 'pass' : 'fail') + '">' + r.result + '</span></td>';
        }
        case 'remarks': return '<td>' + hoverCellHTML(r.remarks || '—') + '</td>';
        default: return '<td></td>';
      }
    }

    function computeFieldPage() {
      const rows = filteredFields(currentItem());
      const total = rows.length;
      const pages = Math.max(1, Math.ceil(total / state.pageSize));
      if (state.page > pages) state.page = pages;
      const start = (state.page - 1) * state.pageSize;
      return { pageRows: rows.slice(start, start + state.pageSize), total: total, pages: pages };
    }

    function buildFieldRows(pageRows) {
      const visible = COLUMNS.filter(isFieldColVisible);
      const trs = pageRows.map(r => {
        const pass = r.result === 'PASSED';
        return '<tr class="' + (pass ? '' : 'row-fail') + '" tabindex="0" data-fid="' + esc(fieldLocKey(r.channel, r.source, r.id)) + '" data-rid="' + r._idx + '">' +
          visible.map(c => cellWithWidth(c.key, fieldCellHTML(r, c.key))).join('') + '</tr>';
      }).join('');
      return trs || '<tr><td colspan="' + visible.length + '" class="empty">' + esc(fieldsEmptyHint()) + '</td></tr>';
    }

    // 空表提示：锁定过滤生效时说明「是过滤的结果，不是数据缺失」（0 条 ≠ 过滤不可应用）。
    function fieldsEmptyHint() {
      const n = state.filtersLocked ? lockedFilterKeys().length : 0;
      return n ? t('lockEmptyHint').replace('{N}', n) : '无匹配记录';
    }

    const COL_WIDTHS = {
      channel: { def: 110, min: 80,  max: 280, resizable: false },
      source:  { def: 110, min: 80,  max: 280, resizable: false },
      field:   { def: 150, min: 80,  max: 420 },
      userTag: { def: 110, min: 80,  max: 280, resizable: false },
      eoEl:    { def: 200, min: 120, max: 600 },
      aoEl:    { def: 200, min: 120, max: 600 },
      eoCvtEl: { def: 200, min: 120, max: 600 },
      aoCvtEl: { def: 200, min: 120, max: 600 },
      vdtEl:   { def: 200, min: 120, max: 600 },
      type:    { def: 110, min: 80,  max: 240, resizable: false },
      ctxs:    { def: 260, min: 140, max: 560 },
      eoUnconverted: { def: 200, min: 120, max: 600 },
      eo:      { def: 240, min: 120, max: 600 },
      aoUnconverted: { def: 200, min: 120, max: 600 },
      ao:      { def: 240, min: 120, max: 600 },
      result:  { def: 100, min: 80,  max: 240 },
      remarks: { def: 200, min: 120, max: 600 },
    };

    function colWidth(key) {
      const w = state.colWidths[key];
      if (w != null) return w;
      const cfg = COL_WIDTHS[key];
      return cfg ? cfg.def : 120;
    }

    function cellWithWidth(key, tdHTML) {
      const w = colWidth(key);
      const gt = tdHTML.indexOf('>');
      return tdHTML.slice(0, gt) + ' data-col="' + key + '" style="width:' + w + 'px; min-width:' + w + 'px;">' + tdHTML.slice(gt + 1);
    }

    function applyColWidth(key) {
      const w = colWidth(key);
      document.querySelectorAll('[data-col="' + key + '"]').forEach(function (el) {
        el.style.width = w + 'px';
        el.style.minWidth = w + 'px';
      });
    }

    function fieldsHeaderHTML() {
      const cells = COLUMNS.filter(isFieldColVisible).map(c => {
        let cls = c.sortable ? 'sortable' : '';
        let extra = '';
        const cw = COL_WIDTHS[c.key];
        if (cw) {
          const w = colWidth(c.key);
          extra = ' data-col="' + c.key + '" style="width:' + w + 'px; min-width:' + w + 'px;"';
        }
        const resizable = cw && cw.resizable !== false;
        if (resizable) cls += (cls ? ' ' : '') + 'col-resizable';
        const sortAttr = cls ? ' class="' + cls + '"' + (c.sortable ? ' data-sort="' + c.key + '"' : '') : '';
        let btn = '';
        if (c.filterable) {
          btn = '<button class="hf-toggle" data-hf="' + c.key + '" data-kind="' + c.filterable + '" title="' + t('filterTitle') + '">⚲</button>';
        }
        let specialBtn = '';
        if (c.key === 'eo' || c.key === 'ao') {
          specialBtn = '<button class="special-toggle" data-special="' + c.key + '" title="' + t('specialFilterTitle') + '">∅</button>';
        }
        const handle = resizable ? '<span class="col-resize" data-resize="' + c.key + '" title="' + t('colResizeTitle') + '"></span>' : '';
        return '<th' + sortAttr + extra + ' scope="col">' + colLabel(c) +
          (c.sortable ? ' <span class="sort-arrow">' + sortArrow(c.key) + '</span>' : '') +
          btn + specialBtn + handle + '</th>';
      }).join('');
      return '<thead><tr>' + cells + '</tr></thead>';
    }

    function fieldsFooterHTML(total, pages) {
      // 锁定过滤时在页脚常驻提示：标签栏换行 / 滚动时「已锁定」状态依然可见。
      const lockCount = state.filtersLocked ? lockedFilterKeys().length : 0;
      return renderPagination(total, pages) +
        '<div class="meta-note">' + total + ' ' + t('metaFields') +
        (lockCount ? ' · ' + t('lockFooter').replace('{N}', lockCount) : '') + '</div>';
    }

    // 只刷新字段表页脚（锁定/解锁开关用：不改表格内容与滚动位置）。
    function refreshFieldsFooter() {
      const footer = document.getElementById('fFooter');
      if (!footer) return;
      const rows = filteredFields(currentItem());
      const pages = Math.max(1, Math.ceil(rows.length / state.pageSize));
      footer.innerHTML = fieldsFooterHTML(rows.length, pages);
    }

    function refreshFieldsBody() {
      const p = computeFieldPage();
      const tbody = document.getElementById('fTbody');
      if (tbody) tbody.innerHTML = buildFieldRows(p.pageRows);
      const footer = document.getElementById('fFooter');
      if (footer) footer.innerHTML = fieldsFooterHTML(p.total, p.pages);
      // 轻量刷新（列过滤浮层 onApply / 特殊值过滤浮层）不经过 render()，这里必须自己同步 URL：
      // 否则 colFilter / specialFilter 明明生效了却进不了 hash，刷新 / 分享链接就丢掉过滤。
      syncHash();
    }

    function renderFields() {
      const p = computeFieldPage();
      document.getElementById('content').innerHTML =
        '<div class="table-wrap' + (state.showFieldMsg ? ' show-field-msg' : '') + '"><table>' + fieldsHeaderHTML() +
        '<tbody id="fTbody">' + buildFieldRows(p.pageRows) + '</tbody></table></div>' +
        '<div id="fFooter">' + fieldsFooterHTML(p.total, p.pages) + '</div>';
      restoreRowSelection();
    }

    // 深链接恢复：渲染后聚焦并滚动到 URL 指定的选中行（字段/警告/错误/未比较/未比较Item），仅应用 hash 时触发一次。
    function restoreRowSelection() {
      if (state.rowId < 0 || !RESTORE_ROW) return;
      const msgTabs = ['warnings', 'errors', 'uncompared', 'uncomparedItems'];
      if (state.tab !== 'fields' && msgTabs.indexOf(state.tab) === -1) return;
      RESTORE_ROW = false;
      const sel = state.tab === 'fields' ? '#fTbody tr[data-rid]' : '#mTbody tr[data-rid]';
      requestAnimationFrame(function () {
        const trs = document.querySelectorAll(sel);
        for (let i = 0; i < trs.length; i++) {
          if (parseInt(trs[i].getAttribute('data-rid'), 10) === state.rowId) {
            trs[i].scrollIntoView({ block: 'nearest' });
            try { trs[i].focus({ preventScroll: true }); } catch (e) { trs[i].focus(); }
            return;
          }
        }
      });
    }

    // 计算深链接行ID（源数组下标）在指定 tab 列表中的页码。
    function rowPageFor(tab, rid) {
      if (rid < 0) return null;
      if (tab === 'fields') {
        const list = filteredFields(currentItem());
        for (let i = 0; i < list.length; i++) {
          if (list[i]._idx === rid) return Math.floor(i / state.pageSize) + 1;
        }
        return null;
      }
      if (['warnings', 'errors', 'uncompared', 'uncomparedItems'].indexOf(tab) !== -1) {
        const list = getMsgRows(tab);
        for (let i = 0; i < list.length; i++) {
          if (list[i]._idx === rid) return Math.floor(i / state.msgPageSize) + 1;
        }
      }
      return null;
    }

    /* ---- 消息类列表通用引擎（警告/错误/未比较/未比较Item） ---- */
    const MSG_COLUMNS = {
      warnings: [
        { key: 'channel', label: 'colChannel', sortable: true, filter: 'select' },
        { key: 'source',  label: 'colSource',  sortable: true, filter: 'select' },
        { key: 'type',    label: 'colType',    sortable: true, filter: 'select' },
        { key: 'level',   label: 'colLevel',   sortable: true, filter: null },
        { key: 'text',    label: 'colText',    sortable: true, filter: 'text', title: '搜索信息' },
        { key: 'field',   label: 'colRelField', sortable: true, filter: 'text', title: '搜索关联字段' },
        { key: 'ignored', label: 'colIgnored', sortable: true, filter: null, bulk: true },
      ],
      errors: [
        { key: 'channel', label: 'colChannel', sortable: true, filter: 'select' },
        { key: 'source',  label: 'colSource',  sortable: true, filter: 'select' },
        { key: 'type',    label: 'colType',    sortable: true, filter: 'select' },
        { key: 'level',   label: 'colLevel',   sortable: true, filter: null },
        { key: 'text',    label: 'colText',    sortable: true, filter: 'text', title: '搜索信息' },
        { key: 'field',   label: 'colRelField', sortable: true, filter: 'text', title: '搜索关联字段' },
      ],
      uncompared: [
        { key: 'channel', label: 'colChannel', sortable: true, filter: 'select' },
        { key: 'source',  label: 'colSource',  sortable: true, filter: 'select' },
        { key: 'type',    label: 'colType',    sortable: true, filter: 'select' },
        { key: 'value',   label: 'colElement', sortable: true, filter: 'text', title: '搜索元素' },
        // 列名用 colText（信息 / Message）而不是 colNote（说明 / Note）：这里的 note 存的是
        // 未比较条目的补充信息，与字段比较表的「说明（remarks）」不是同一个概念，同名会混淆；
        // 而且工具栏搜索只作用于字段比较表，避免与那里的「说明」列产生歧义。
        { key: 'note',    label: 'colText',    sortable: true, filter: 'text', title: '搜索信息' },
        { key: 'ignored', label: 'colIgnored', sortable: true, filter: null, bulk: true },
      ],
      uncomparedItems: [
        { key: 'itemId',  label: 'colItemId',  sortable: true, filter: 'text', title: '搜索 Item ID' },
        { key: 'channel', label: 'colChannel', sortable: true, filter: 'select' },
        { key: 'source',  label: 'colSource',  sortable: true, filter: 'select' },
        { key: 'reason',  label: 'colReason',  sortable: true, filter: 'text', title: '搜索原因' },
      ],
    };

    function msgValue(tab, m, key) {
      switch (key) {
        case 'channel': return m.channel || '';
        case 'source': return m.source || '';
        case 'type': return m.type == null ? '' : String(m.type);
        case 'level': return m.level || '';
        case 'text': return m.text || '';
        case 'field': return m.field || '';
        case 'ignored': return msgIsIgnored(tab, m) ? '1' : '0';
        case 'value': return m.value || '';
        case 'note': return m.note || '';
        case 'itemId': return m.itemId || '';
        case 'reason': return m.reason || '';
        default: return '';
      }
    }

    function getMsgRows(tab) {
      let list;
      if (tab === 'warnings') list = scopeWarnings();
      else if (tab === 'errors') list = scopeErrors();
      else if (tab === 'uncompared') list = scopeUncompared();
      else list = scopeSkippedItems();
      // 工具栏搜索**只作用于「字段比较」页签**（见 filteredFields），消息类页签不再套用：
      // 消息行里的字段是「关联字段 / 元素 / 原因」，用字段名或表达式去搜会把整张表弄空，
      // 而且提示文案也据此不再提「消息 / 原因」。过滤仍可用各表自己的列头筛选（msgFilter）。
      MSG_COLUMNS[tab].forEach(function (c) {
        const v = state.msgFilter[c.key];
        if (!v || v === 'ALL') return;
        if (c.filter === 'select') list = list.filter(function (m) { return msgValue(tab, m, c.key) === v; });
        else if (c.filter === 'text') list = list.filter(function (m) { return String(msgValue(tab, m, c.key)).toLowerCase().indexOf(v.toLowerCase()) !== -1; });
      });
      if (state.msgSort.key) {
        const k = state.msgSort.key, d = state.msgSort.dir;
        list.sort(function (a, b) {
          const va = msgValue(tab, a, k), vb = msgValue(tab, b, k);
          if (va < vb) return -1 * d;
          if (va > vb) return 1 * d;
          return 0;
        });
      }
      return list;
    }

    function msgSortArrow(key) {
      if (state.msgSort.key !== key) return '⇅';
      return state.msgSort.dir === 1 ? '▲' : '▼';
    }

    function scopeLabel() {
      const ch = state.channel === 'ALL' ? t('scopeItem') : state.channel + ' ' + t('scopeChannel');
      const src = state.source === 'ALL' ? '' : ' · ' + t('colSource') + ' ' + state.source;
      return ch + src;
    }

    function msgHeaderHTML(tab) {
      const cells = MSG_COLUMNS[tab].map(function (c) {
        const sortAttr = c.sortable ? ' class="sortable" data-sort="' + c.key + '"' : '';
        let filterBtn = '';
        if (c.filter) filterBtn = '<button class="mhf-toggle" data-hf="' + c.key + '" data-kind="' + c.filter + '" data-title="' + t(c.label) + '" title="' + t('filterTitle') + '">⚲</button>';
        let bulkBtn = '';
        if (c.bulk) bulkBtn = '<button class="bulk-toggle" data-bulk-open="1" title="' + t('bulkToggleTitle') + '">☰</button>';
        return '<th' + sortAttr + ' scope="col">' + t(c.label) +
          (c.sortable ? ' <span class="sort-arrow">' + msgSortArrow(c.key) + '</span>' : '') +
          filterBtn + bulkBtn + '</th>';
      }).join('');
      return '<thead><tr>' + cells + '</tr></thead>';
    }

    function uncomparedTypeChip(tp) {
      return tp === 2 ? '<span class="chip vt-code">CSV</span>' : '<span class="chip channel-chip">XPath</span>';
    }
    function msgCellHTML(tab, m, c) {
      switch (c.key) {
        case 'channel': {
          const ch = (m.channel == null || m.channel === 'ALL') ? 'ALL' : m.channel;
          return '<td><span class="chip channel-chip">' + esc(ch) + '</span></td>';
        }
        case 'source': return '<td>' + esc(m.source || '—') + '</td>';
        case 'type':
          if (tab === 'uncompared') return '<td>' + uncomparedTypeChip(m.type) + '</td>';
          return '<td>' + (tab === 'errors' ? errorTypeChip(m.type) : typeChip(m.type)) + '</td>';
        case 'level': {
          const isWarn = tab === 'warnings';
          return '<td><span class="badge ' + (isWarn ? 'warn' : 'fail') + '">' + esc(m.level || '') + '</span></td>';
        }
        case 'text': return '<td>' + hoverCellHTML(m.text) + '</td>';
        case 'field':
          if (m.field) {
            return '<td class="mono"><a class="val-link" data-jump-field="' + esc(m.field) + '" data-jch="' + esc(m.channel || '') + '" data-jsrc="' + esc(m.source || '') + '" title="' + esc(t('jumpToFieldTip')) + '">' + esc(m.field) + '</a></td>';
          }
          return '<td class="mono">' + esc(m.field || '—') + '</td>';
        case 'ignored': {
          const ignored = msgIsIgnored(tab, m);
          const k = msgIgnoreKey(tab, m);
          return '<td><button class="ignore-btn' + (ignored ? ' ignored' : '') + '" data-ignore="' + esc(k) + '">' + (ignored ? t('unignore') : t('ignore')) + '</button></td>';
        }
        case 'value': return '<td>' + valueCellHTML(m.value) + '</td>';
        case 'note': return '<td>' + hoverCellHTML(m.note) + '</td>';
        case 'itemId': return '<td class="mono">' + esc(m.itemId) + '</td>';
        case 'reason': return '<td>' + hoverCellHTML(m.reason) + '</td>';
        default: return '<td></td>';
      }
    }

    function renderMsgTable(tab, metaText) {
      const list = getMsgRows(tab);
      const cols = MSG_COLUMNS[tab];
      const pages = Math.max(1, Math.ceil(list.length / state.msgPageSize));
      if (state.msgPage > pages) state.msgPage = pages;
      const start = (state.msgPage - 1) * state.msgPageSize;
      const pageRows = list.slice(start, start + state.msgPageSize);
      const rows = pageRows.map(function (m) {
        const ignoredRow = msgIsIgnored(tab, m);
        return '<tr class="' + (ignoredRow ? 'row-ignored' : '') + '" tabindex="0" data-rid="' + m._idx + '">' +
          cols.map(function (c) { return msgCellHTML(tab, m, c); }).join('') + '</tr>';
      }).join('');
      let pagerHtml = '';
      if (list.length > state.msgPageSize) {
        const p = state.msgPage;
        const from = Math.max(1, p - 2), to = Math.min(pages, p + 2);
        let parts = [];
        parts.push('<button class="pg" data-msg-page="' + (p - 1) + '"' + (p === 1 ? ' disabled' : '') + '>‹</button>');
        for (let i = from; i <= to; i++) parts.push('<button class="pg' + (i === p ? ' cur' : '') + '" data-msg-page="' + i + '">' + i + '</button>');
        parts.push('<button class="pg" data-msg-page="' + (p + 1) + '"' + (p === pages ? ' disabled' : '') + '>›</button>');
        pagerHtml = '<div class="pagination">' + parts.join('') + '<span class="pg-info">' + p + ' / ' + pages + ' ' + t('pageOf') + '</span>' +
          '<select id="msgPageSize">' + APP_LIMITS.pageSizeOptions.map(function (n) { return '<option' + (state.msgPageSize === n ? ' selected' : '') + '>' + n + '</option>'; }).join('') + '</select></div>';
      }
      document.getElementById('content').innerHTML =
        ((tab === 'warnings' || tab === 'uncompared') ? '<div class="warn-toolbar"><button class="export-btn" id="manageIgnoreBtn">' + t('ignoreManage') + '</button><button class="export-btn" id="importIgnoreBtn">' + t('importIgnore') + '</button><button class="export-btn" id="exportIgnoreBtn">' + t('export') + '</button></div>' : '') +
        '<div class="table-wrap"><table>' + msgHeaderHTML(tab) +
        '<tbody id="mTbody">' + (rows || '<tr><td colspan="' + cols.length + '" class="empty">无记录</td></tr>') + '</tbody></table></div>' +
        pagerHtml +
        '<div class="meta-note">' + metaText + '</div>';
      restoreRowSelection();
    }

    function openBulkIgnoreDialog() {
      const tab = state.tab;
      const list = getMsgRows(tab);
      const keys = list.map(function (m) { return msgIgnoreKey(tab, m); }).filter(function (k) { return k; });
      const active = keys.filter(function (k) { return !IGNORE_CONFIG[k]; }).length;
      const ignored = keys.length - active;
      const unit = tab === 'uncompared' ? t('bulkUnitUncompared') : t('bulkUnitWarn');
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML =
        '<div class="modal"><div class="modal-head"><h3>' + t('bulkTitle') + '</h3><button class="modal-close" aria-label="' + t('closeLabel') + '">✕</button></div>' +
        '<div class="modal-body">' +
        '<p class="bulk-desc">' + t('bulkDesc1') + keys.length + ' ' + unit + t('bulkDesc2') + active + t('bulkDesc3') + ignored + t('bulkDesc4') + '</p>' +
        '<div class="bulk-actions">' +
        '<button class="bulk-btn ignore-all" data-bulk="ignore">' + t('bulkIgnoreAll') + active + t('bulkCount') + '</button>' +
        '<button class="bulk-btn unignore-all" data-bulk="unignore">' + t('bulkUnignoreAll') + ignored + t('bulkCount') + '</button>' +
        '</div></div></div>';
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop || e.target.closest('.modal-close')) { backdrop.remove(); return; }
        const btn = e.target.closest('[data-bulk]');
        if (!btn) return;
        const op = btn.getAttribute('data-bulk');
        const bulkApply = function () { keys.forEach(function (k) { if (op === 'ignore') IGNORE_CONFIG[k] = true; else delete IGNORE_CONFIG[k]; }); };
        bulkApply();
        saveIgnoreConfig(bulkApply);
        backdrop.remove();
        renderSummary(); renderTabs(); renderChannelTabs();
        renderSidebar(); renderSidebarChips(); renderContent();
      });
      document.body.appendChild(backdrop);
    }

    /* ---------- 忽略配置管理（查看 / 删除）：警告 / 未比较 XPath / 未比较 CSV ----------
     * 入口：警告 / 未比较选项卡工具栏的「管理忽略配置」（默认展示入口对应类型）。
     * 窗口只做查看与删除（不做新增 / 编辑）；列表支持表头排序与字段级下拉筛选（与主列表同一交互）。
     * 删除即：更新运行时扁平配置 -> 回写配置文件（POST /api/ignore，带 If-Match）-> 重绘当前数据集。 */
    let IGNORE_MGR = { kind: 'warn', sort: { col: -1, dir: 1 }, filters: [], page: 1 };
    // 分页行数：`limits.ignoreMgrPageSize`（默认 10，无页大小选择器）。
    // 排序 / 筛选图标的显隐按**条数**（而非页数）：超过该阈值才展示，否则保持列表简洁。
    const IGNORE_MGR_TOOLS_MIN_ROWS = 20;
    function ignoreMgrPageSize() {
      const n = APP_LIMITS.ignoreMgrPageSize;
      return (typeof n === 'number' && n > 0) ? Math.floor(n) : 10;
    }

    function ignoreKindDefs() {
      const defs = [
        ['warn', 'ignoreManageKindWarn'],
        ['xpath', 'ignoreManageKindXpath'],
        ['csv', 'ignoreManageKindCsv'],
      ];
      // 警告关闭时「警告」页签连同其中条目一起隐藏（配置里的警告条目仍原样保留，导出 / 导入不受影响）。
      return warningsEnabled() ? defs : defs.filter(function (kv) { return kv[0] !== 'warn'; });
    }

    // 各类型条目表头（warn 多出作用域/类型/级别/关联字段；xpath/csv 共用平台/渠道/来源/元素）
    function ignoreMgrColumns(kind) {
      if (kind === 'warn') return ['sidebarPlatform', 'colChannel', 'colSource', 'colScope', 'colType', 'colLevel', 'colRelField'];
      return ['sidebarPlatform', 'colChannel', 'colSource', 'colElement'];
    }

    // 消息 / 日志的作用域标签：item / channel / source（来源渠道级，v4 起允许）/ field。
    function msgScopeLabel(scope) {
      if (scope === 'field') return t('scopeField');
      if (scope === 'source') return t('scopeSource');
      if (scope === 'item') return t('scopeItem');
      return t('scopeChannel');
    }

    function ignoreMgrRowCells(e) {
      if (e.kind === 'warn') {
        return [e.platform, e.channel, e.source, msgScopeLabel(e.scope), e.type, e.level, e.field];
      }
      return [e.platform, e.channel, e.source, e.value];
    }

    // 每条配置「实际忽略了多少条数据」：只统计当前 item 内命中该 key 的已忽略消息。
    // 说明：数据文件按 item 懒加载，跨 item 统计需要拉取全部 item 文件，因此不做（列头 tooltip 已声明口径）。
    function ignoredRowCounts(kind) {
      const it = currentItem();
      if (!it) return {};
      const tab = kind === 'warn' ? 'warnings' : 'uncompared';
      const list = (tab === 'warnings' ? (it.warnings || []) : (it.uncompared || [])).map(enrichMsg);
      return countIgnoredByKey(tab, list, IGNORE_CONFIG);
    }

    // 表头定义（列顺序 = 展示顺序）：数据列 + 「忽略条数」+ 「操作」。
    // 筛选交互：默认下拉框（选项取自当前数据的不同取值，精确匹配）；字段列（关联字段 / 元素）保留自由输入（包含匹配）。
    const IGNORE_MGR_TEXT_COLS = ['colRelField', 'colElement'];
    function ignoreMgrCols(kind) {
      const cols = ignoreMgrColumns(kind).map(function (k) {
        return { label: t(k), text: IGNORE_MGR_TEXT_COLS.indexOf(k) !== -1 };
      });
      // 「忽略条数」只参与排序，不做字段级筛选（数值列无需下拉筛选）。
      cols.push({ label: t('ignoreManageAffected'), tip: t('ignoreManageAffectedTip'), noFilter: true });
      cols.push({ label: t('colIgnored'), tools: false });
      return cols;
    }

    // 下拉框选项：该列在当前数据中的不同取值（码位排序保证次序确定），空格子单独提供一个「空值」选项。
    function ignoreMgrColOptions(rows, k) {
      const values = [];
      let hasEmpty = false;
      rows.forEach(function (r) {
        const v = String((r[k] && r[k].text) || '');
        if (v === '') { hasEmpty = true; return; }
        if (values.indexOf(v) === -1) values.push(v);
      });
      values.sort(function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); });
      return { values: values, hasEmpty: hasEmpty };
    }

    // 行模型：每个单元格为 { text, cls }（供 filterTableRows / sortTableRows 复用），
    // 行数组 → 配置 key 的映射放在 Map 里（不污染数组对象）。
    function ignoreMgrRows(kind) {
      const list = listIgnoreEntries(IGNORE_CONFIG, kind);
      const hit = ignoredRowCounts(kind);
      const rowKey = new Map();
      const rows = list.map(function (e) {
        const cells = ignoreMgrRowCells(e).map(function (v) { return { text: v === '' ? '' : v, cls: '' }; });
        // 忽略条数：空串代表 0（渲染为 —），sortTableRows 会按数值排序且空值恒在后。
        const n = hit[e.key] || 0;
        cells.push({ text: n ? String(n) : '', cls: 'ignore-mgr-n', tip: t('ignoreManageAffectedTip') });
        cells.push({ text: '', cls: '' });                          // 操作列（不排序 / 不筛选）
        rowKey.set(cells, e.key);
        return cells;
      });
      return { rows: rows, rowKey: rowKey, total: list.length };
    }

    function renderIgnoreMgrBody() {
      const kindDefs = ignoreKindDefs();
      // kind 可能来自已关闭的类型（权限 / 开关变化后重绘）：回退到第一个可用页签。
      const kind = kindDefs.some(function (kv) { return kv[0] === IGNORE_MGR.kind; }) ? IGNORE_MGR.kind : kindDefs[0][0];
      IGNORE_MGR.kind = kind;
      const counts = {};
      ignoreKindDefs().forEach(function (kv) { counts[kv[0]] = listIgnoreEntries(IGNORE_CONFIG, kv[0]).length; });
      const kinds = ignoreKindDefs().map(function (kv) {
        return '<button class="ignore-kind' + (kv[0] === kind ? ' active' : '') + '" data-ignore-kind="' + kv[0] + '">' +
          esc(t(kv[1])) + ' (' + counts[kv[0]] + ')</button>';
      }).join('');

      const cols = ignoreMgrCols(kind);
      const built = ignoreMgrRows(kind);
      // 工具显隐按「总条数」判定（与 descriptionEx 的按页数不同，避免 11~30 条时既不能排序也不能筛选）。
      // 工具隐藏时同时忽略已存的排序 / 筛选状态，避免筛选态与不可清除的隐藏行共存。
      const tools = built.total > IGNORE_MGR_TOOLS_MIN_ROWS;
      const pageSize = ignoreMgrPageSize();
      // 筛选规则：下拉列精确匹配（含「空值」哨兵），字段列包含匹配；列间 AND。
      const rules = [];
      if (tools) cols.forEach(function (c, k) {
        if (c.tools === false || c.noFilter) return;
        const v = IGNORE_MGR.filters[k];
        if (v == null || v === '') return;
        rules.push({ col: k, mode: c.text ? 'contains' : 'exact', value: v });
      });
      const matched = tools ? filterRowsByRules(built.rows, rules) : built.rows;
      const sorted = tools ? sortTableRows(matched, IGNORE_MGR.sort.col, IGNORE_MGR.sort.dir) : matched;
      const pg = paginateRows(sorted, IGNORE_MGR.page, pageSize);
      IGNORE_MGR.page = pg.page;                          // 越界（删除 / 筛选后）自动收敛

      // 表头：可排序列点击三态切换（升序 → 降序 → 原序）；可筛选列右侧 ⚲ 弹框做字段级筛选（列间 AND）。
      const head = cols.map(function (c, k) {
        const tipAttr = c.tip ? ' title="' + esc(c.tip) + '"' : '';
        if (c.tools === false || !tools) return '<th' + tipAttr + '>' + esc(c.label) + '</th>';
        const arrow = IGNORE_MGR.sort.col === k ? (IGNORE_MGR.sort.dir === 1 ? '▲' : '▼') : '⇅';
        const on = String(IGNORE_MGR.filters[k] || '').trim() !== '';
        const fbtn = c.noFilter ? '' : '<button class="mgr-fbtn' + (on ? ' active' : '') + '" data-mgr-filter="' + k + '" title="' + esc(t('ignoreManageFilterCol')) + '"' +
          ' aria-label="' + esc(t('ignoreManageFilterCol') + ' ' + c.label) + '">⚲</button>';
        return '<th' + tipAttr + '>' +
          '<span class="mgr-head" data-mgr-sort="' + k + '" title="' + esc(t('ignoreManageSortTitle')) + '">' + esc(c.label) +
          ' <span class="sort-arrow">' + arrow + '</span></span>' + fbtn + '</th>';
      }).join('');

      const last = cols.length - 1;
      const rows = pg.slice.map(function (r) {
        const key = built.rowKey.get(r);
        const tds = r.slice(0, last).map(function (c) {
          const cls = (c.cls ? ' class="' + c.cls + (c.text === '' ? ' zero' : '') + '"' : '');
          const tip = c.tip ? ' title="' + esc(c.tip) + '"' : '';
          return '<td' + cls + tip + '>' + (c.text === '' ? '—' : esc(c.text)) + '</td>';
        }).join('');
        return '<tr>' + tds + '<td><button class="del-btn" data-ignore-del="' + esc(key) + '" title="' +
          esc(t('ignoreManageDelete')) + '">' + esc(t('ignoreManageDelete')) + '</button></td></tr>';
      }).join('');

      let body;
      if (!built.total) {
        body = '<p class="ignore-mgr-empty">' + esc(t('ignoreManageEmpty')) + '</p>';
      } else {
        const emptyRow = rows ? '' : '<tr><td colspan="' + cols.length + '" class="empty">' + esc(t('ignoreManageNoMatch')) + '</td></tr>';
        // 仅 1 页时不展示分页控件。
        const pager = pg.pages > 1 ? ignoreMgrPagerHTML(pg.page, pg.pages) : '';
        body = '<div class="table-wrap"><table><thead><tr>' + head + '</tr></thead><tbody>' + rows + emptyRow + '</tbody></table></div>' + pager;
      }

      return '<div class="ignore-kinds">' + kinds + '</div>' + body;
    }

    function paintIgnoreMgr(backdrop) {
      const box = backdrop.querySelector('#ignoreMgrBody');
      if (box) box.innerHTML = renderIgnoreMgrBody();
    }

    // 分页控件（横向，跟进主列表的 .pagination / .pg 样式；每页条数由 limits.ignoreMgrPageSize 决定，无页大小选择器）。
    function ignoreMgrPagerHTML(page, pages) {
      let html = '<div class="pagination">';
      html += '<button class="pg" data-mgr-page="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + ' title="' + esc(t('pagePrev')) + '">‹</button>';
      pageItems(page, pages).forEach(function (it) {
        html += it === null
          ? '<span class="pg-gap">…</span>'
          : '<button class="pg' + (it === page ? ' cur' : '') + '" data-mgr-page="' + it + '">' + it + '</button>';
      });
      html += '<button class="pg" data-mgr-page="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + ' title="' + esc(t('pageNext')) + '">›</button>';
      html += '<span class="pg-info">' + page + ' / ' + pages + ' ' + esc(t('pageOf')) + '</span>';
      return html + '</div>';
    }

    function openIgnoreManager() {
      const c = {};
      ignoreKindDefs().forEach(function (kv) { c[kv[0]] = listIgnoreEntries(IGNORE_CONFIG, kv[0]).length; });
      // 默认显示入口对应的配置：警告 tab -> 警告；未比较 tab -> 有内容的未比较类型（XPath 优先）。
      // 警告关闭时入口只可能来自未比较页，落回 XPath / CSV。
      const defaultKind = (state.tab === 'uncompared' || !warningsEnabled())
        ? (c.xpath ? 'xpath' : (c.csv ? 'csv' : 'xpath'))
        : 'warn';
      IGNORE_MGR = { kind: defaultKind, sort: { col: -1, dir: 1 }, filters: [], page: 1 };

      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML =
        '<div class="modal ignore-mgr" style="max-width:960px"><div class="modal-head"><h3>' + esc(t('ignoreManage')) + '</h3>' +
        '<button class="modal-close" aria-label="' + esc(t('closeLabel')) + '">✕</button></div>' +
        '<div class="modal-body"><div id="ignoreMgrBody"></div></div></div>';

      backdrop.addEventListener('click', function (e) {
        // 注意：这里不能用 openIgnoreManager 时的 kind（用户可能已切过类型），一律以 IGNORE_MGR.kind 为准。
        if (e.target === backdrop || e.target.closest('.modal-close')) { closePopover(); backdrop.remove(); return; }
        const kindBtn = e.target.closest('[data-ignore-kind]');
        if (kindBtn) {
          // 切类型时关闭筛选浮层（列数/列义不同）并重置排序 / 筛选 / 页码。
          closePopover();
          IGNORE_MGR = { kind: kindBtn.getAttribute('data-ignore-kind'), sort: { col: -1, dir: 1 }, filters: [], page: 1 };
          paintIgnoreMgr(backdrop);
          return;
        }
        const mgrPage = e.target.closest('[data-mgr-page]');
        if (mgrPage) {
          if (mgrPage.disabled) return;
          closePopover();
          IGNORE_MGR.page = parseInt(mgrPage.getAttribute('data-mgr-page'), 10) || 1;
          paintIgnoreMgr(backdrop);
          return;
        }
        const sortEl = e.target.closest('[data-mgr-sort]');
        if (sortEl) {
          IGNORE_MGR.sort = cycleSort(IGNORE_MGR.sort, parseInt(sortEl.getAttribute('data-mgr-sort'), 10));
          IGNORE_MGR.page = 1;
          paintIgnoreMgr(backdrop);
          return;
        }
        const fbtn = e.target.closest('[data-mgr-filter]');
        if (fbtn) {
          const k = parseInt(fbtn.getAttribute('data-mgr-filter'), 10);
          const curKind = IGNORE_MGR.kind;                        // 当前实际类型（可能已切过页签）
          // 再次点击同一列的 ⚲ = 关闭浮层（不改变筛选值）；重绘后锚点是新节点，故按「类型 + 列」判断。
          const colId = curKind + ':' + k;
          if (POPOVER.el && POPOVER.el.__mgrFilter === colId) { closePopover(); return; }
          const col = ignoreMgrCols(curKind)[k];
          const cur = IGNORE_MGR.filters[k] || '';
          const width = 220;
          let content;
          if (col && col.text) {
            // 字段列（关联字段 / 元素）：自由输入 + 包含匹配（与之前一致）。
            const wrap = document.createElement('div');
            wrap.innerHTML = '<input type="search" class="pop-control" placeholder="' + esc(t('ignoreManageFilterCol')) +
              '" value="' + esc(cur) + '">';
            content = wrap.firstChild.outerHTML;
          } else {
            // 其它列：下拉框式筛选，选项为该列在当前数据中的不同取值（精确匹配）。
            const opts = ignoreMgrColOptions(ignoreMgrRows(curKind).rows, k);
            content = '<select class="pop-control">' +
              '<option value=""' + (cur === '' ? ' selected' : '') + '>' + esc(t('all')) + '</option>' +
              opts.values.map(function (v) {
                return '<option value="' + esc(v) + '"' + (cur === v ? ' selected' : '') + '>' + esc(v) + '</option>';
              }).join('') +
              (opts.hasEmpty ? '<option value="' + FILTER_EMPTY + '"' + (cur === FILTER_EMPTY ? ' selected' : '') + '>' +
                esc(t('specialEmpty')) + '</option>' : '') +
              '</select>';
          }
          const pop = openPopover(fbtn, content, '', width);
          pop.__mgrFilter = colId;
          pop.classList.add('popover-raised');            // 需高于 .modal-backdrop（z-index 50）
          const ctrl = pop.querySelector('.pop-control');
          if (ctrl && ctrl.tagName === 'SELECT') {
            ctrl.addEventListener('change', function () {
              IGNORE_MGR.filters[k] = ctrl.value;
              IGNORE_MGR.page = 1;
              paintIgnoreMgr(backdrop);
              closePopover();
            });
          } else if (ctrl) {
            ctrl.focus();
            ctrl.addEventListener('input', function () {
              IGNORE_MGR.filters[k] = ctrl.value;
              IGNORE_MGR.page = 1;
              paintIgnoreMgr(backdrop);                   // 只重绘列表，输入框在浮层内不受影响
            });
          }
          return;
        }
        const del = e.target.closest('[data-ignore-del]');
        if (del) {
          const key = del.getAttribute('data-ignore-del');
          IGNORE_CONFIG = removeIgnoreKeys(IGNORE_CONFIG, [key]);
          // 回写配置文件（带 If-Match 乐观并发；冲突时按服务端收敛并重放本次删除）。
          saveIgnoreConfig(function () { IGNORE_CONFIG = removeIgnoreKeys(IGNORE_CONFIG, [key]); });
          renderAfterIgnoreChange();
        }
      });

      document.body.appendChild(backdrop);
      paintIgnoreMgr(backdrop);
    }

    // 主列表字段的 警告/错误 图标跳转：切到对应选项卡并填充 报告渠道+来源渠道+关联字段 筛选项。
    // 无有效值的属性不参与筛选。
    function jumpToFieldMsg(kind, channel, source, field) {
      state.tab = kind === 'errors' ? 'errors' : 'warnings';
      state.rowId = -1;
      state.page = 1;
      state.msgPage = 1;
      state.msgSort = { key: '', dir: 1 };
      state.msgFilter = {};
      // 清空全局搜索，避免遗留搜索词过滤掉目标消息；同步列筛选，保持筛选 chips 一致。
      state.search = '';
      const searchEl = document.getElementById('search');
      if (searchEl) searchEl.value = '';
      if (channel) { state.channel = channel; state.colFilter.channel = channel; }
      if (source) { state.source = source; state.colFilter.source = source; }
      if (field) state.msgFilter.field = field;
      closePopover();
      render();
    }

    // 从警告/错误选项卡点击「关联字段」：跳转到主列表（字段比较）并定位到该字段行。
    function jumpToFieldRow(channel, source, fieldName) {
      const it = currentItem();
      if (!it || !fieldName) return;
      const ch = (it.channels || []).find(function (c) { return c.name === channel; });
      if (!ch) return;
      const fd = (ch.fields || []).find(function (f) { return f.name === fieldName; });
      if (!fd) return;
      // 切到字段比较 tab，并清空可能遮挡目标行的筛选/搜索/排序。
      state.tab = 'fields';
      state.channel = channel || 'ALL';
      state.source = source || 'ALL';
      state.colFilter = { channel: state.channel, source: state.source, field: '', userTag: 'ALL', eoEl: '', aoEl: '', eoCvtEl: '', aoCvtEl: '', vdtEl: '', type: 'ALL', ctxs: '', eoUnconverted: '', eo: '', aoUnconverted: '', ao: '', result: 'ALL', remarks: '' };
      state.specialFilter = { eo: 'ALL', ao: 'ALL' };
      state.sort = { key: '', dir: 1 };
      state.search = '';
      const searchEl = document.getElementById('search');
      if (searchEl) searchEl.value = '';
      // 计算目标行所在页码（分页可能让字段不在第 1 页）。
      const rows = filteredFields(it);
      let targetKey = null;
      let targetIdx = -1;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (r.channel === channel && r.field === fieldName && (!source || r.source === source)) {
          state.page = Math.floor(i / state.pageSize) + 1;
          targetKey = fieldLocKey(r.channel, r.source, r.id);
          targetIdx = r._idx;
          break;
        }
      }
      if (!targetKey) state.page = 1;
      state.rowId = targetIdx;
      closePopover();
      render();
      // 渲染完成后滚动到目标行并高亮。
      const key = targetKey;
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          if (!key) return;
          const trs = document.querySelectorAll('#fTbody tr[data-fid]');
          for (let i = 0; i < trs.length; i++) {
            if (trs[i].getAttribute('data-fid') === key) {
              trs[i].scrollIntoView({ block: 'center', behavior: 'smooth' });
              trs[i].classList.add('flash-row');
              setTimeout(function () { trs[i].classList.remove('flash-row'); }, 1800);
              // 选中该行：聚焦使其进入选中态（蓝框），focusin 会同步 fr 到 URL。
              try { trs[i].focus({ preventScroll: true }); } catch (e) { trs[i].focus(); }
              return;
            }
          }
        });
      });
    }

    function renderMessages(level) {
      const tab = level === 'warning' ? 'warnings' : 'errors';
      const list = getMsgRows(tab);
      const isWarn = tab === 'warnings';
      const unignored = isWarn ? list.filter(function (m) { return !msgIsIgnored('warnings', m); }).length : 0;
      const ignoredN = isWarn ? list.length - unignored : 0;
      const meta = list.length + ' ' + (isWarn ? t('metaWarnings') + '（' + t('metaUnignored') + ' ' + unignored + ' / ' + t('metaIgnored') + ' ' + ignoredN + '）' : t('metaErrors')) + t('metaInfo') + scopeLabel() + t('metaClose');
      renderMsgTable(tab, meta);
    }

    function renderUncompared() {
      renderMsgTable('uncompared', getMsgRows('uncompared').length + ' ' + t('metaUncompared') + scopeLabel() + t('metaClose'));
    }

    function renderUncomparedItems() {
      renderMsgTable('uncomparedItems', getMsgRows('uncomparedItems').length + ' ' + t('metaUncomparedItems') + scopeLabel() + t('metaClose'));
    }

    /* 「完整日志」字段关联行高亮的选择状态：当前高亮的字段合成键（channel|source|field），空串表示无高亮。
     * 重绘（renderLogs）会重建 DOM，因此渲染时清空；失去焦点时清空（见 clearLogFieldHighlight）。 */
    let LOG_FIELD_SELECTION = '';

    function renderLogs() {
      // 工具栏搜索**不作用于**「完整日志」页签：日志正文是展示文本，按搜索词过滤会让行数莫名变少，
      // 而且那里的子串匹配与字段表 / 消息表的查询语法（field: / regex:）不一致，很容易被当成故障。
      // 该页签只受作用域过滤（渠道 / 来源渠道）约束，见 scopeLogs()。
      const lines = scopeLogs();
      // scope="field" 的行带定位锚点（**id 合成键** + data-log-key），供字段比较 / 关联字段 / 字段详情跳转高亮；
      // 其余日志行不带锚点（item / channel / source 级日志无法从字段侧定位）。
      // 同键序号按 item.logs 顺序编号（与当前搜索 / 作用域筛选无关）→ 同一行 id 稳定，跳转取 .1。
      const it = currentItem() || {};
      const seqByLine = new Map();
      const seqCount = Object.create(null);
      const keyOf = function (l) {
        const ids = logIdsOf(it, l);
        return logFieldKey(ids.channelId, ids.sourceId, l.field);
      };
      (it.logs || []).forEach(function (l) {
        if (!isFieldLogLine(l)) return;
        const k = keyOf(l);
        seqCount[k] = (seqCount[k] || 0) + 1;
        seqByLine.set(l, seqCount[k]);
      });
      // 重绘后旧的高亮节点已不存在：清掉选择状态（否则会留下指向已移除节点的悬空记录）。
      LOG_FIELD_SELECTION = '';
      const html = lines.map(function (l) {
        const text = esc(l.text || '');
        if (!isFieldLogLine(l)) return '<div class="log-line">' + text + '</div>';
        const ids = logIdsOf(it, l);
        const key = logFieldKey(ids.channelId, ids.sourceId, l.field);
        let seq = seqByLine.get(l);
        if (!seq) { seqCount[key] = (seqCount[key] || 0) + 1; seq = seqCount[key]; }
        const id = logAnchorId(ids.channelId, ids.sourceId, l.field, seq);
        // tabindex=-1：可被点击聚焦（从而能靠 focusout 取消高亮），但不进 Tab 顺序。
        return '<div class="log-line" tabindex="-1" id="' + esc(id) +
          '" data-log-key="' + esc(key) + '" data-log-field="' + esc(l.field) + '">' + text + '</div>';
      }).join('');
      document.getElementById('content').innerHTML =
        '<div class="log-box">' + (html || '<div>' + t('logsEmpty') + '</div>') + '</div>' +
        '<div class="meta-note">' + lines.length + ' ' + t('metaLogs') + scopeLabel() + t('metaClose') + '</div>';
    }

    // 解析「跳转到完整日志」的目标：field 可传字段 id（字段比较行 / 字段详情）或字段名
    // （警告 / 错误选项卡的「关联字段」存的是字段名）。返回 null 表示不可跳转：
    // 日志功能关闭、渠道 / 来源 / 字段不可解析，或该字段在完整日志中没有关联日志行（无锚点）。
    function resolveFieldLogTarget(channel, source, field) {
      if (!APP_FEATURES.logs || !field || !source) return null;
      const it = currentItem();
      const ch = it && (it.channels || []).find(function (c) { return c.name === channel; });
      if (!ch) return null;
      const fd = (ch.fields || []).find(function (f) { return f.id === field; })
        || (ch.fields || []).find(function (f) { return f.name === field; });
      if (!fd) return null;
      if (!fieldLogLines(it, ch.name, source, fd.id).length) return null;
      return { item: it, channel: ch.name, source: source, fieldId: fd.id };
    }
    // 从字段比较 / 字段详情跳转到「完整日志」中该字段关联的首个日志行并高亮。
    //   - 日志锚点要求 channel / source / field 三者齐备（数据契约）；
    //   - 工具栏搜索**不影响**「完整日志」页签（见 renderLogs），因此跳转时不再清空搜索词；
    //     渠道 / 来源作用域则会过滤日志行——先按当前作用域尝试，找不到锚点时放宽到 ALL 再定位
    //     （保证「能跳过去」，同时尽量不动用户的筛选）。
    function jumpToFieldLog(channel, source, field) {
      const target = resolveFieldLogTarget(channel, source, field);
      if (!target) return false;
      state.tab = 'logs';
      state.rowId = -1;
      state.msgSort = { key: '', dir: 1 };
      state.msgFilter = {};
      closePopover();
      render();
      const locate = function (allowRelax) {
        const el = findLogAnchorEl(target.channel, target.source, target.fieldId);
        if (el) { flashLogLine(el); return; }
        if (allowRelax && (state.channel !== 'ALL' || state.source !== 'ALL')) {
          // 目标行被渠道 / 来源作用域滤掉：放宽作用域后重绘再定位。
          state.channel = 'ALL';
          state.source = 'ALL';
          render();
          requestAnimationFrame(function () { locate(false); });
        }
      };
      requestAnimationFrame(function () { requestAnimationFrame(function () { locate(true); }); });
      return true;
    }

    // 跳转高亮：亮起后淡到 50% 并**保留**（不再完全消失），同一时刻只保留一行。
    // 清除时机：跳到另一行（本函数开头）、或用户单击任意日志行（highlightLogField）、或重新渲染。
    function clearLogFlash() {
      const nodes = document.querySelectorAll('#content .log-line.flash-log');
      for (let i = 0; i < nodes.length; i++) nodes[i].classList.remove('flash-log');
    }

    function flashLogLine(el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      clearLogFlash();
      // 强制回流：同一帧内「先移除类、再加类」不会让 CSS 动画重播（样式失效被合并），
      // 与 flashBatchRing 同一手法。当前入口每次都先 render() 拿新节点，加这行是为将来
      // 可能出现的「重跳到同一行」入口（如日志内上一处 / 下一处定位）兜底。
      void el.offsetWidth;
      el.classList.add('flash-log');
    }

    /* 「完整日志」字段关联行高亮：单击某条 scope="field" 的日志行 → 属于同一字段
     * （channel + source + field 合成键相同）的所有日志行一起淡色高亮；焦点消失（点到别处 / 切走）即取消。
     * 实现要点：字段日志行渲染时带 tabindex="-1"，单击会把它聚焦，因此 focusout 就是「焦点消失」的天然信号。 */
    function clearLogFieldHighlight() {
      if (!LOG_FIELD_SELECTION) return;
      const nodes = document.querySelectorAll('#content .log-line.log-hi');
      for (let i = 0; i < nodes.length; i++) nodes[i].classList.remove('log-hi');
      LOG_FIELD_SELECTION = '';
    }
    function highlightLogField(key) {
      clearLogFieldHighlight();
      clearLogFlash(); // 用户改选别的日志行：撤掉上一行的「跳转残留高亮」，避免两种高亮叠加
      if (!key) return;
      const nodes = document.querySelectorAll('#content .log-line[data-log-key]');
      let hit = false;
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i].getAttribute('data-log-key') === key) { nodes[i].classList.add('log-hi'); hit = true; }
      }
      LOG_FIELD_SELECTION = hit ? key : '';
    }

    /* 字段比较的「报告字段」与警告 / 错误的「关联字段」都是**单击即时响应**（不做双击手势）：
     * 前者的单击动作是打开比较详情页，后者是跳到主列表该字段位置。
     * 要看某字段的关联日志行，统一走字段详情页标题后的 ▸（详情页自带日志入口），
     * 因此两个入口都不需要延迟判定，也不会因双击而抢掉单击。 */

    function renderDisabledChannel(name) {
      const ch = CHANNELS.find(function (c) { return c.name === name; });
      document.getElementById('content').innerHTML =
        '<div class="channel-disabled">' +
        '<div class="cd-title">' + t('disabledTitle1') + esc(name) + t('disabledTitle2') + '</div>' +
        '<div class="cd-desc">' + channelDesc(name) + ' ' + t('disabledDesc') + '</div>' +
        '</div>';
    }

    // 工具栏搜索只作用于「字段比较」页签（见 filteredFields / getMsgRows）：其它页签下把搜索框设为
    // **只读**（readOnly：仍可聚焦 / 显示已有关键词，但不能输入）。
    // 提示分两级：**hover 用原生 title**（常规悬停提示，不打扰），**点击才 toast** 解释原因；
    // 不用 disabled：disabled 元素在部分浏览器不派发鼠标事件，点击提示会失效。
    let SEARCH_TITLE_UNLOCKED = null; // 未锁定时原来的 title（锁定期间替换为提示文案）
    function searchIsLocked() { return !!state && state.tab !== 'fields'; }
    function syncSearchBoxLock() {
      const el = document.getElementById('search');
      if (!el) return;
      const off = searchIsLocked();
      el.readOnly = off;
      el.classList.toggle('is-locked', off);
      if (off) {
        if (SEARCH_TITLE_UNLOCKED === null) SEARCH_TITLE_UNLOCKED = el.title;
        el.title = t('searchLockedHint');
      } else if (SEARCH_TITLE_UNLOCKED !== null) {
        el.title = SEARCH_TITLE_UNLOCKED;
        SEARCH_TITLE_UNLOCKED = null;
      }
    }
    // 非字段页签时给一句解释（仅点击 / 快捷键触发，hover 交给原生 title）。
    function notifySearchLocked() {
      if (!searchIsLocked()) return;
      showToast(t('searchLockedHint'));
    }

    function renderContent() {
      if (!isTabEnabled(state.tab)) state.tab = 'fields';
      syncSearchBoxLock();
      if (!currentItem()) { document.getElementById('content').innerHTML = '<div class="empty">' + t('emptyDataHint') + '</div>'; return; }
      if (state.channel !== 'ALL' && comparedChannelNames(currentItem()).indexOf(state.channel) === -1) {
        renderDisabledChannel(state.channel);
        return;
      }
      if (state.tab === 'fields') renderFields();
      else if (state.tab === 'warnings') renderMessages('warning');
      else if (state.tab === 'errors') renderMessages('error');
      else if (state.tab === 'uncompared') renderUncompared();
      else if (state.tab === 'uncomparedItems') renderUncomparedItems();
      else if (state.tab === 'logs') renderLogs();
      else if (state.tab === 'compare') renderCompare();
      syncHash();
    }

    function render() {
      closePopover();
      updateEnvBadge();
      if (!isTabEnabled(state.tab)) state.tab = 'fields';
      // 警告关闭时遗留的「存在警告」状态筛选（缓存 hash / 老深链接 / 上次会话）一律回退为「全部状态」，
      // 否则会出现「下拉框看不到该选项、列表却被它筛过」的幽灵筛选。
      if (!warningsEnabled() && state.itemFilter === 'WARN') {
        state.itemFilter = 'ALL';
        const sel = document.getElementById('itemFilter');
        if (sel) sel.value = 'ALL';
      }
      if (!DATA.items.length) { renderEmptyState(); return; }
      renderSidebar();
      renderSidebarChips();
      renderSummary();
      renderMeta();
      renderFiles();
      renderTaskNote();
      applyCreationType();
      renderCharts();
      renderReportCats();
      renderTabs();
      renderChannelTabs();
      renderFilterChips();
      renderContent();
      syncHash();
    }

    // 「显示警告错误标记」开关：开启后显式显示字段列中所有关联警告/错误的图标（无需悬停）。
    function setFieldMsgShow(on) {
      state.showFieldMsg = !!on;
      renderChannelTabs();
      if (state.tab === 'fields') {
        const wrap = document.querySelector('#content .table-wrap');
        if (wrap) wrap.classList.toggle('show-field-msg', state.showFieldMsg);
      }
    }
    function toggleFieldMsg() { setFieldMsgShow(!state.showFieldMsg); }

    // 空数据集（0 个 item）时的友好空状态。
    function renderEmptyState() {
      renderSidebar();
      renderSidebarChips();
      document.getElementById('summary').innerHTML = '<div class="empty-hint">' + t('emptyDataTitle') + '</div>';
      document.getElementById('itemMeta').innerHTML = '';
      document.getElementById('reportMeta').textContent = '';
      document.getElementById('channelMeta').textContent = '';
      const ri = document.getElementById('reportInfo');
      if (ri) ri.style.display = 'none';
      document.getElementById('tabs').innerHTML = '';
      document.getElementById('channelTabs').innerHTML = '';
      document.getElementById('filterChips').innerHTML = '';
      document.getElementById('content').innerHTML = '<div class="empty">' + t('emptyDataHint') + '</div>';
      updateMiniSummary({ rate: 0, failed: 0, warnings: 0, warningsIgnored: 0 });
      syncHash();
    }

    /* ---------- 详情弹窗 ---------- */
    let CTX_DEF_POPUP = null;
    let RULE_POPUP = null;
    const RULE_POPUPS = {};
    function closeRulePopup() {
      if (RULE_POPUP) { RULE_POPUP.remove(); RULE_POPUP = null; }
    }
    let LAST_FOCUS = null;
    function closeCtxDefPopup() {
      if (CTX_DEF_POPUP) { CTX_DEF_POPUP.remove(); CTX_DEF_POPUP = null; }
    }
    function closeModal() {
      const b = document.querySelector('.modal-backdrop');
      if (b) b.remove();
      multiExitHealthScope(); // Esc 关掉健康总览时也要退出多批次统计作用域
      closeCtxDefPopup();
      closeRulePopup();
      closeValPanel();
      if (LAST_FOCUS && document.body.contains(LAST_FOCUS)) { try { LAST_FOCUS.focus(); } catch (e) {} }
      LAST_FOCUS = null;
    }

    // ctxKey 参与哪些规则（数据契约，见 docs/DATA_SCHEMA.md §3）：
    //   fmd = 字段映射规则 / cvt = 值转换规则 / vdt = 终值校验规则。
    // 同一个 ctxKey 可被多种规则共享，因此 `rules` 是规则名数组。
    const RULE_META = {
      fmd: { label: 'ctxTypeMapping', cls: 't1' },
      cvt: { label: 'ctxTypeConversion', cls: 't2' },
      vdt: { label: 'ctxTypeValidation', cls: 't3' },
    };
    const RULE_ORDER = ['fmd', 'cvt', 'vdt'];
    function ctxRulesOf(def) {
      // rules 为规则名数组（fmd / cvt / vdt），只认这三个名称。
      const source = def ? def.rules : null;
      const arr = Array.isArray(source) ? source : (source == null ? [] : [source]);
      const picked = [];
      arr.forEach(function (x) {
        const name = String(x);
        if (RULE_META[name] && picked.indexOf(name) === -1) picked.push(name);
      });
      return RULE_ORDER.filter(function (n) { return picked.indexOf(n) !== -1; });
    }
    function ctxDtlsOf() {
      const it = currentItem();
      return ctxEntriesCached(it);
    }
    // ctx id -> ctxKey 条目：字段详情页 / 「命中Ctx」列一轮渲染会调用 ctxDefById 上百次，
    // 每次都线性扫 item.ctxDtls 是纯浪费。按 item 实例记忆（切 item 即失效）。
    // item.ctxDtls 在内存里可能是两种形态（hydrate 后是**数组**；只有名称的老数据仍是对象），
    // 统一经 core.js 的 ctxEntriesOf() 归一（名称 / display 已由 hydrate 按 id 补回）。
    let CTX_ENTRY_CACHE = { item: null, list: null, byId: null };
    function ctxEntriesCached(item) {
      if (!item) return [];
      if (CTX_ENTRY_CACHE.item === item && CTX_ENTRY_CACHE.list) return CTX_ENTRY_CACHE.list;
      const list = ctxEntriesOf(item);
      const byId = {};
      list.forEach(function (e) { if (e.id != null) byId[e.id] = e; });
      CTX_ENTRY_CACHE = { item: item, list: list, byId: byId };
      return list;
    }
    // ctx 条目（按 id）。`key` = ctxKey 名（同名不同 id 时仍相同），
    // `display` = 展示名（声明表里有重名时带 `#id`，否则同 `key`）。
    function ctxDefById(id) {
      ctxEntriesCached(currentItem());
      // hydrate 已把 id 从顶层声明表补回；data-ctx 属性为字符串，统一按数值匹配。
      const e = CTX_ENTRY_CACHE.byId[Number(id)];
      if (e) return { key: e.name || String(id), display: e.display || e.name || String(id), def: e };
      return { key: String(id), display: String(id), def: {} };
    }
    function ctxRules(id) {
      return ctxRulesOf(ctxDefById(id).def);
    }
    function ctxTagsHTML(ctxArr) {
      return (ctxArr || []).map(function (id) {
        const d = ctxDefById(id);
        return '<span class="ctx-tag" data-ctx="' + esc(id) + '">' + esc(d.display) + '</span>';
      }).join('');
    }

    function ruleValueHTML(value) {
      const s = value == null ? '' : String(value);
      return valueCellHTML(s || '—');
    }

    function extraResultsHTML(f) {
      let items = (Array.isArray(f.resultDetails) && f.resultDetails.length) ? f.resultDetails : [];
      if (!items.length && f.cvtLeft && f.cvtLeft.raw != null) items = [{ label: t('modalEOUnconverted'), value: f.cvtLeft.raw }];
      return items.map(function (r) {
        return '<div class="result-extra"><div class="ri-label">' + esc(r.label) + '</div><div class="ri-value">' + esc(r.value == null ? '' : r.value) + '</div></div>';
      }).join('');
    }

    function showCtxDefPopup(anchor, ctxId) {
      // 再次点击同一标签：关闭（切换）；点击其他标签：直接切换展开当前标签。
      if (CTX_DEF_POPUP && CTX_DEF_POPUP.__ctxKey === ctxId) { closeCtxDefPopup(); return; }
      closeCtxDefPopup();
      closeRulePopup();
      const found = ctxDefById(ctxId);
      const def = found.def;
      // 来源类型（builtin / user）放在 rules 标签最前面，以不同样式区分。
      const origin = def.type === 'user' ? 'user' : 'builtin';
      const originBadge = '<span class="ctx-origin-badge ' + origin + '">' + (origin === 'user' ? t('ctxOriginUser') : t('ctxOriginBuiltin')) + '</span>';
      // 命中详情显示该 ctx 参与的全部规则（一个 ctx 可能同时用于多种规则）。
      const typeBadges = ctxRules(ctxId).map(function (r) {
        return '<span class="ctx-type-badge ' + RULE_META[r].cls + '">' + t(RULE_META[r].label) + '</span>';
      }).join(' ');
      const pop = document.createElement('div');
      pop.className = 'ctx-def-popup';
      pop.innerHTML =
        '<div class="ctx-def-key">' + esc(found.display) + '</div>' +
        '<div class="ctx-def-type">' + originBadge + (typeBadges ? ' ' + typeBadges : '') + '</div>' +
        '<div class="ctx-def-row"><span class="ctx-def-label">' + t('ctxDefLabel') + '</span><span class="ctx-def-value">' + esc(def.def || '—') + '</span></div>' +
        '<div class="ctx-def-row"><span class="ctx-def-label">' + t('ctxHitLabel') + '</span><span class="ctx-def-value">' + esc(def.hits || '—') + '</span></div>';
      document.body.appendChild(pop);
      const r = anchor.getBoundingClientRect();
      const pw = pop.offsetWidth, ph = pop.offsetHeight;
      let left = r.left, top = r.bottom + 6;
      if (left + pw > window.innerWidth - 8) left = Math.max(8, window.innerWidth - pw - 8);
      if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 6);
      pop.style.left = left + 'px';
      pop.style.top = top + 'px';
      pop.__ctxKey = ctxId;
      CTX_DEF_POPUP = pop;
    }

    // 规则详情弹窗：点击规则标题，只读取对应对象的 elRaw 数据字段并展示（直接切换，再次点击同一标题才关闭）。
    function showRulePopup(anchor, key) {
      const cfg = RULE_POPUPS[key];
      if (!cfg) return;
      if (RULE_POPUP && RULE_POPUP.__key === key) { closeRulePopup(); return; }
      closeRulePopup();
      closeCtxDefPopup();
      const pop = document.createElement('div');
      pop.className = 'ctx-def-popup rule-popup';
      const raw = (cfg.raw == null || cfg.raw === '') ? t('rcNone') : cfg.raw;
      pop.innerHTML =
        '<div class="ctx-def-key">' + esc(cfg.title) + '</div>' +
        '<div class="rp-field"><div class="rp-field-label">' + t('rcRawConfig') + '</div>' +
        '<pre class="rp-text">' + esc(raw) + '</pre></div>';
      document.body.appendChild(pop);
      const r = anchor.getBoundingClientRect();
      const pw = pop.offsetWidth, ph = pop.offsetHeight;
      let left = r.left, top = r.bottom + 6;
      if (left + pw > window.innerWidth - 8) left = Math.max(8, window.innerWidth - pw - 8);
      if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 6);
      pop.style.left = left + 'px';
      pop.style.top = top + 'px';
      pop.__key = key;
      RULE_POPUP = pop;
    }

    function ruleCtxHTML(ctxText, ctxArr) {
      // ctx 头文本：优先显示规则对象的 ctx（命中 ctxKey 的原始字符串表达式，如 "hktr.ctx.default and hktr.ctx.v2"），
      // 其每个元 ctxKey 的 id 引用在同级别 ctxs 数组中；缺失时回退为标签 key 列表。下方再渲染可点击标签。
      const arr = ctxArr || [];
      const keys = arr.map(function (id) { return ctxDefById(id).display; });
      const data = (ctxText != null && ctxText !== '') ? ctxText : keys.join(' ');
      const tags = ctxTagsHTML(arr);
      return '<div class="rc-row rc-ctx">' +
        '<span class="rc-label">' + t('rcCtxLabel') + '</span>' +
        '<div class="rc-ctx-body">' +
        '<span class="rc-ctx-data">' + (data ? esc(data) : '—') + '</span>' +
        (tags ? '<div class="rc-ctx-tags">' + tags + '</div>' : '') +
        '</div>' +
        '</div>';
    }
    function ruleNoneHTML() { return '<span class="rc-none">' + t('rcNone') + '</span>'; }
    // 规则 section：标题可点击弹出该对象的 elRaw；正文先显示「值」，再显示 ctx。
    function ruleSectionHTML(key, title, valueHTML, ctxHTML) {
      return '<div class="rule-section">' +
        '<button class="rule-section-title" data-rule-popup="' + key + '">' + esc(title) + '</button>' +
        '<div class="rule-body">' +
        '<div class="rc-row"><span class="rc-label">' + t('rcValueLabel') + '</span><div class="rc-value">' + valueHTML + '</div></div>' +
        ctxHTML +
        '</div>' +
        '</div>';
    }
    // 规则对（EO / AO 两栏并排，与期望值/实际值两栏布局一致）。
    function rulePairHTML(leftSection, rightSection) {
      return '<div class="rule-pair">' + leftSection + rightSection + '</div>';
    }

    function openModal(channel, source, id, fromGlobal) {
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      document.body.appendChild(backdrop);
      // 记录创建时刻：刚弹出的一小段时间内忽略「点遮罩关闭」。字段比较里用惯了双击的用户，
      // 第二次点击往往紧跟第一次（几十~几百 ms）落在遮罩上，会把刚打开的详情页瞬间关掉，看起来像“没反应”。
      const openedAt = Date.now();
      const BACKDROP_GUARD_MS = 350;

      const navState = { channel: channel, source: source, id: id, fromGlobal: !!fromGlobal };
      const view = { navInfo: null, rulesExpanded: false };

      // 依据 (channel, source, id) 构建弹窗内容；返回 html 与 navInfo。
      function buildContent(ch, src, fid, isGlobal) {
        const found = findField(currentItem(), ch, src, fid);
        if (!found) return null;
        const f = found.field;
        const def = fieldDef(found.ch, fid) || {};
        let navInfo = null;
        if (!isGlobal) {
          const rows = filteredFields(currentItem());
          const idx = rows.findIndex(function (r) { return r.channel === found.channel && r.source === found.source && r.id === fid; });
          navInfo = {
            prev: idx > 0 ? rows[idx - 1] : null,
            next: idx >= 0 && idx < rows.length - 1 ? rows[idx + 1] : null,
          };
        }
        const pass = f.result === 'PASSED';
        const left = f.cmpLeft || {};
        const right = f.cmpRight || {};
        const cvtLeft = f.cvtLeft || null;
        const cvtRight = f.cvtRight || null;
        const vdt = f.vdt || null;
        const eoBox = '<div class="result-cell"><div class="ri-label">' + t('modalEO') + '</div><div class="ri-value">' + (pass ? esc(left.value) : diffPairHTML(left.value, right.value).eo) + '</div></div>';
        const aoBox = '<div class="result-cell"><div class="ri-label">' + t('modalAO') + '</div><div class="ri-value">' + (pass ? esc(right.value) : diffPairHTML(left.value, right.value).ao) + '</div></div>';
        const extraHtml = extraResultsHTML(f);
        // 「结果」下方的告警框：完整显示（不截断）、保留换行；图标在正文前面，与首行首字对齐。
        const alertText = fieldAlertText(f.resultAlert);
        const resultAlertHtml = alertText
          ? '<div class="result-alert">' +
            '<span class="field-alert-ico is-static" aria-hidden="true"></span>' +
            '<div class="result-alert-body">' + esc(alertText) + '</div>' +
            '</div>'
          : '';

        RULE_POPUPS.mappingEO = { title: t('modalMappingRuleEO'), raw: left.elRaw };
        RULE_POPUPS.mappingAO = { title: t('modalMappingRuleAO'), raw: right.elRaw };
        RULE_POPUPS.convEO = { title: t('modalConversionRuleEO'), raw: cvtLeft ? cvtLeft.elRaw : null };
        RULE_POPUPS.convAO = { title: t('modalConversionRuleAO'), raw: cvtRight ? cvtRight.elRaw : null };
        RULE_POPUPS.validation = { title: t('modalValidationRule'), raw: vdt ? vdt.elRaw : null };

        const noneHtml = ruleNoneHTML();
        const mapRuleHtml = APP_FEATURES.excelMapping
          ? rulePairHTML(
              ruleSectionHTML('mappingEO', t('modalMappingRuleEO'), ruleValueHTML(left.el || '—'), ruleCtxHTML(left.ctxRaw, left.metaCtxs)),
              ruleSectionHTML('mappingAO', t('modalMappingRuleAO'), ruleValueHTML(right.el || '—'), ruleCtxHTML(right.ctxRaw, right.metaCtxs)))
          : '';
        const convRuleHtml = APP_FEATURES.conversionRule
          ? rulePairHTML(
              ruleSectionHTML('convEO', t('modalConversionRuleEO'), cvtLeft ? ruleValueHTML(cvtLeft.el || '—') : noneHtml, ruleCtxHTML(cvtLeft ? cvtLeft.ctxRaw : null, cvtLeft ? cvtLeft.metaCtxs : null)),
              ruleSectionHTML('convAO', t('modalConversionRuleAO'), cvtRight ? ruleValueHTML(cvtRight.el || '—') : noneHtml, ruleCtxHTML(cvtRight ? cvtRight.ctxRaw : null, cvtRight ? cvtRight.metaCtxs : null)))
          : '';
        const valRuleHtml = APP_FEATURES.validationRule
          ? ruleSectionHTML('validation', t('modalValidationRule'), vdt ? ruleValueHTML(vdt.el || '—') : noneHtml, ruleCtxHTML(vdt ? vdt.ctxRaw : null, vdt ? vdt.metaCtxs : null))
          : '';

        const eoElLabel = t('sourceChannelRule');
        const aoElLabel = t('reportChannelRule');
        const eoElValue = left.el || '—';
        const aoElValue = right.el || '—';
        const navBtns = (!isGlobal && navInfo)
          ? '<button class="modal-nav" data-modal-nav="prev" title="' + t('modalPrevField') + '"' + (navInfo.prev ? '' : ' disabled') + '>←</button>' +
            '<button class="modal-nav" data-modal-nav="next" title="' + t('modalNextField') + '"' + (navInfo.next ? '' : ' disabled') + '>→</button>'
          : '';

        // 「相关打印信息」改为读取完整日志中与该字段关联的日志行（channel + source + field）：
        // 原 field.prints 保留待用（不再读取）。标题后的三角图标可跳转到「完整日志」中该字段的首个日志行
        // （有可定位的日志行时才显示）。
        const relatedLogs = fieldLogLines(currentItem(), found.channel, found.source, fid);
        const relatedLogsHtml = relatedLogs.length
          ? relatedLogs.map(function (l) { return '<div class="log-line">' + esc(l.text || '') + '</div>'; }).join('')
          : '<div class="log-empty">' + t('modalPrintsEmpty') + '</div>';
        const printsHtml = APP_FEATURES.modalPrints
          ? '<div class="print-box"><div class="pb-head"><span>' + t('modalPrints') + '</span>' +
            (relatedLogs.length
              ? '<button class="log-jump" data-log-jump="1" title="' + esc(t('modalPrintsJumpTip')) + '" aria-label="' + esc(t('modalPrintsJumpTip')) + '">▸</button>'
              : '') +
            '</div>' +
            '<div class="log-box">' + relatedLogsHtml + '</div>' +
            '</div>'
          : '';

        const html =
          '<div class="modal">' +
          '<div class="modal-head"><div class="modal-head-left"><h3>' + t('modalTitle') + '：' + esc(def.name) + '</h3><span class="modal-item-chip">' + esc(currentItem().tradeId) + '</span></div>' +
          '<div class="modal-head-right">' + (isGlobal ? '<button class="modal-goto" data-modal-jump="1">' + t('backToItem') + '</button>' : '') + navBtns + '<button class="modal-close" title="' + t('closeLabel') + '">✕</button></div></div>' +
          '<div class="modal-body">' +
          '<div class="kv">' +
          '<span class="k">' + t('modalChannel') + '</span><span class="v">' + esc(found.channel) + '</span>' +
          '<span class="k">' + t('modalSource') + '</span><span class="v">' + esc(found.source) + '</span>' +
          '<span class="k">' + t('modalField') + '</span><span class="v">' + esc(def.name) + '</span>' +
          '<span class="k">' + eoElLabel + '</span><span class="v">' + esc(eoElValue) + '</span>' +
          '<span class="k">' + aoElLabel + '</span><span class="v">' + esc(aoElValue) + '</span>' +
          '<span class="k">' + t('modalUserTag') + '</span><span class="v">' + userTagHTML(def.userTag) + '</span>' +
          '<span class="k">' + t('modalResult') + '</span><span class="v"><span class="badge ' + (pass ? 'pass' : 'fail') + '">' + f.result + '</span>' +
          (f.resultText ? '　' + hoverCellHTML(f.resultText) : '') + '</span>' +
          '</div>' +
          resultAlertHtml +
          '<div class="modal-part">' +
          '<div class="result-pair">' + eoBox + aoBox + '</div>' +
          extraHtml +
          '</div>' +
          (APP_FEATURES.modalRules && (mapRuleHtml || convRuleHtml || valRuleHtml)
            ? '<div class="modal-part modal-rules">' +
              '<button class="modal-part-head" data-rules-toggle="1">' +
              '<span>' + t('modalRulesTitle') + '</span>' +
              '<span class="rules-arrow">▸</span>' +
              '</button>' +
              '<div class="modal-part-body" hidden>' + mapRuleHtml + convRuleHtml + valRuleHtml + '</div>' +
              '</div>'
            : '') +
          printsHtml +
          '</div></div>';
        return { html: html, navInfo: navInfo };
      }

      function focusableEls() {
        return backdrop.querySelectorAll('button:not([disabled]), input:not([disabled]), select, textarea, a[href], [tabindex]:not([tabindex="-1"])');
      }

      function render(animate, focusDir) {
        const b = buildContent(navState.channel, navState.source, navState.id, navState.fromGlobal);
        if (!b) { backdrop.remove(); return; }
        view.navInfo = b.navInfo;
        view.rulesExpanded = false;
        backdrop.innerHTML = b.html;
        const modal = backdrop.querySelector('.modal');
        if (modal && animate) {
          modal.classList.remove('content-swap');
          void modal.offsetWidth;
          modal.classList.add('content-swap');
        }
        const mb = backdrop.querySelector('.modal-body');
        if (mb) mb.scrollTop = 0;
        let focused = false;
        if (focusDir) {
          const navBtn = backdrop.querySelector('[data-modal-nav="' + focusDir + '"]:not([disabled])');
          if (navBtn) { navBtn.focus(); focused = true; }
        }
        if (!focused) {
          const list = focusableEls();
          if (list.length) list[0].focus();
        }
      }

      function navigateTo(target, dir) {
        if (!target) return;
        closeCtxDefPopup();
        closeRulePopup();
        closeValPanel();
        navState.channel = target.channel;
        navState.source = target.source;
        navState.id = target.id;
        navState.fromGlobal = false;
        render(true, dir);
      }

      backdrop.addEventListener('click', function (e) {
        const tag = e.target.closest('.ctx-tag');
        if (tag) { showCtxDefPopup(tag, tag.getAttribute('data-ctx')); return; }
        const valExp = e.target.closest('[data-val-expand]');
        if (valExp) { openValPanel(valExp, valExp.getAttribute('data-val')); return; }
        const rp = e.target.closest('[data-rule-popup]');
        if (rp) { showRulePopup(rp, rp.getAttribute('data-rule-popup')); return; }
        const rt = e.target.closest('[data-rules-toggle]');
        if (rt) {
          view.rulesExpanded = !view.rulesExpanded;
          const body = backdrop.querySelector('.modal-part-body');
          if (body) body.hidden = !view.rulesExpanded;
          const arrow = rt.querySelector('.rules-arrow');
          if (arrow) arrow.textContent = view.rulesExpanded ? '▾' : '▸';
          return;
        }
        const nav = e.target.closest('[data-modal-nav]');
        if (nav && !nav.disabled) {
          const dir = nav.getAttribute('data-modal-nav');
          navigateTo(dir === 'prev' ? view.navInfo.prev : view.navInfo.next, dir);
          return;
        }
        // 「相关打印信息」标题后的三角图标：关闭详情页并跳到「完整日志」中该字段的首个关联日志行。
        if (e.target.closest('[data-log-jump]')) {
          const target = { channel: navState.channel, source: navState.source, id: navState.id };
          closeModal();
          jumpToFieldLog(target.channel, target.source, target.id);
          return;
        }
        if (e.target.closest('[data-modal-jump]')) {
          closeModal();
          const detail = document.querySelector('.detail');
          if (detail) {
            detail.scrollIntoView({ block: 'start', behavior: 'smooth' });
            detail.classList.add('flash');
            setTimeout(function () { detail.classList.remove('flash'); }, 1200);
          }
          return;
        }
        if (e.target === backdrop || e.target.closest('.modal-close')) {
          // 误触保护：刚打开时的点击不关（见 openModal 里的 BACKDROP_GUARD_MS）。
          if (e.target === backdrop && Date.now() - openedAt < BACKDROP_GUARD_MS) return;
          closeModal();
        }
      });

      backdrop.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const dir = e.key === 'ArrowLeft' ? 'prev' : 'next';
          const target = view.navInfo && view.navInfo[dir];
          if (target) { e.preventDefault(); navigateTo(target, dir); }
          return;
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          // 上下方向键不触发任何聚焦/滚动行为，保持静止。
          e.preventDefault();
          return;
        }
        if (e.key !== 'Tab') return;
        const list = focusableEls();
        if (!list.length) return;
        const first = list[0], last = list[list.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      });

      LAST_FOCUS = document.activeElement;
      render(false);
    }

    /* ---------- URL 深链接（hash） ---------- */
    // 纯函数：把 hash 字符串解析为参数表（便于单测；hashParams() 只是读 location.hash）。
export function parseHash(raw) {
      const p = {};
      String(raw || '').replace(/^#/, '').split('&').forEach(function (kv) {
        if (!kv) return;
        const i = kv.indexOf('=');
        const k = i === -1 ? kv : kv.slice(0, i);
        const v = i === -1 ? '' : kv.slice(i + 1);
        try { p[k] = decodeURIComponent(v); } catch (e) { p[k] = v; }
      });
      return p;
    }
    function hashParams() {
      return parseHash(location.hash);
    }
    function stateToHash() {
      const parts = [];
      if (BATCH_STATE.active) parts.push('batch=' + encodeURIComponent(BATCH_STATE.active.batchId));
      parts.push('item=' + encodeURIComponent(state.itemId));
      if (state.channel !== 'ALL') parts.push('ch=' + encodeURIComponent(state.channel));
      if (state.tab !== 'fields') parts.push('tab=' + encodeURIComponent(state.tab));
      if (state.search) parts.push('q=' + encodeURIComponent(state.search));
      if (state.tab === 'fields' && state.colFilter.result && state.colFilter.result !== 'ALL') parts.push('result=' + encodeURIComponent(state.colFilter.result));
      if (state.rowId >= 0) parts.push('fr=' + state.rowId);
      if (state.page > 1) parts.push('page=' + state.page);
      if (state.sort.key) parts.push('sort=' + encodeURIComponent(state.sort.key) + (state.sort.dir < 0 ? ':d' : ''));
      // 列可见性：仅编码与默认值不同的键，减小 URL 体积。
      const cols = Object.keys(state.columns).filter(function (k) { return state.columns[k] !== DEFAULT_COLUMNS[k]; });
      if (cols.length) parts.push('cols=' + encodeURIComponent(cols.map(function (k) { return k + '=' + (state.columns[k] ? '1' : '0'); }).join(',')));
      // 列过滤器：仅编码非默认值。
      const filters = {};
      Object.keys(state.colFilter).forEach(function (k) {
        const v = state.colFilter[k];
        if (v && v !== 'ALL') filters[k] = v;
      });
      if (Object.keys(filters).length) parts.push('filters=' + encodeURIComponent(JSON.stringify(filters)));
      // 特殊值过滤（EO / AO）：与 colFilter 一样只编码非默认值。
      // 注意键名用 `sf`：`sp` 已被侧栏页码（sidebarPage）占用，两者互不相干。
      const specials = ['eo', 'ao'].filter(function (k) {
        const v = state.specialFilter && state.specialFilter[k];
        return v && v !== 'ALL';
      }).map(function (k) { return k + '=' + state.specialFilter[k]; });
      if (specials.length) parts.push('sf=' + encodeURIComponent(specials.join(',')));
      // 侧栏 item 筛选器
      if (state.itemSearch) parts.push('is=' + encodeURIComponent(state.itemSearch));
      if (state.itemFilter !== 'ALL') parts.push('st=' + encodeURIComponent(state.itemFilter));
      if (state.itemPlatforms.length) parts.push('pf=' + encodeURIComponent(state.itemPlatforms.join(',')));
      if (state.itemProducts.length) parts.push('pd=' + encodeURIComponent(state.itemProducts.join(',')));
      if (state.reportDateFilter) parts.push('dt=' + encodeURIComponent(state.reportDateFilter));
      if (state.sidebarPage > 1) parts.push('sp=' + state.sidebarPage);
      return '#' + parts.join('&');
    }
    function syncHash() {
      if (HASH_SYNC.applying) return;
      const h = stateToHash();
      if (location.hash !== h) { try { history.replaceState(null, '', h); } catch (e) { location.hash = h; } }
    }
    function applyHash() {
      const p = hashParams();
      if (!p.item) return;
      HASH_SYNC.applying = true;
      try {
        if (DATA.items.some(function (it) { return it.tradeId === p.item; })) state.itemId = p.item;
        if (p.ch === 'ALL') state.channel = 'ALL';
        else if (p.ch && CHANNELS.some(function (c) { return c.name === p.ch; })) state.channel = p.ch;
        if (p.tab) state.tab = p.tab;
        if (p.q !== undefined) state.search = p.q;
        if (p.result === 'PASSED' || p.result === 'FAILED') state.colFilter.result = p.result;
        if (p.page) state.page = parseInt(p.page, 10) || 1;
        if (p.sort) {
          const m = /^([^:]+)(?::([ad]))?$/.exec(p.sort);
          if (m && COLUMNS.some(function (c) { return c.key === m[1]; })) state.sort = { key: m[1], dir: m[2] === 'd' ? -1 : 1 };
        }
        if (p.cols) {
          p.cols.split(',').forEach(function (kv) {
            const i = kv.indexOf('=');
            if (i === -1) return;
            const k = kv.slice(0, i);
            if (COLUMNS.some(function (c) { return c.key === k; })) state.columns[k] = kv.slice(i + 1) === '1';
          });
        }
        // 深链接可能带「全列隐藏」的历史 hash（cols=field=0,eo=0,…）：解析后必须兜底为至少 1 列。
        ensureOneFieldCol();
        if (p.filters) {
          try {
            const f = JSON.parse(p.filters);
            if (f && typeof f === 'object') Object.keys(f).forEach(function (k) {
              if (COLUMNS.some(function (c) { return c.key === k; })) state.colFilter[k] = String(f[k]);
            });
          } catch (e) {}
        }
        // 特殊值过滤（EO / AO）：`sf=eo=blank,ao=empty`，非法值忽略（保留默认 ALL）。
        if (p.sf) {
          p.sf.split(',').forEach(function (kv) {
            const i = kv.indexOf('=');
            if (i === -1) return;
            const k = kv.slice(0, i);
            const v = kv.slice(i + 1);
            if ((k === 'eo' || k === 'ao') && SPECIAL_VALUES.indexOf(v) !== -1) state.specialFilter[k] = v;
          });
        }
        // 来源渠道作用域与列筛选在 UI 中始终同步：由 colFilter.source 回写 state.source（URL 未单列 source 参数）。
        state.source = state.colFilter.source;
        // 行选中（fr 行ID）必须在排序/筛选/列解析之后处理，rowPageFor 才能按最终列表定位页码。
        if (p.fr !== undefined) {
          state.rowId = parseInt(p.fr, 10);
          if (isNaN(state.rowId)) state.rowId = -1;
          else {
            RESTORE_ROW = true;
            const rp = rowPageFor(state.tab, state.rowId);
            if (rp != null) {
              if (state.tab === 'fields') state.page = rp;
              else state.msgPage = rp;
            }
          }
        } else {
          // URL 未指定行选中 → 破坏式清除选中态，避免手动去掉 fr 后旧 rowId 残留到其它 tab。
          state.rowId = -1;
          RESTORE_ROW = false;
        }
        // 侧栏 item 筛选器
        if (p.is !== undefined) state.itemSearch = p.is;
        if (p.st === 'PASSED' || p.st === 'FAILED' || (p.st === 'WARN' && warningsEnabled())) state.itemFilter = p.st;
        else if (p.st === 'ALL') state.itemFilter = 'ALL';
        if (p.pf !== undefined) state.itemPlatforms = String(p.pf).split(',').filter(Boolean);
        if (p.pd !== undefined) state.itemProducts = String(p.pd).split(',').filter(Boolean);
        if (p.dt !== undefined) state.reportDateFilter = p.dt;
        if (p.sp) state.sidebarPage = parseInt(p.sp, 10) || 1;
      } finally { HASH_SYNC.applying = false; }
      const searchEl = document.getElementById('search');
      if (searchEl) searchEl.value = state.search || '';
      // 侧栏筛选控件统一回写（item 搜索 / 状态 / 报告日期）：深链接 st=… 生效时下拉也必须跟着变。
      syncSidebarFilterControls();
    }

    async function onHashChange() {
      const p = hashParams();
      const cur = BATCH_STATE.active && BATCH_STATE.active.batchId;
      if (p.batch && p.batch !== cur) {
        const b = batchById(p.batch);
        if (b && batchCompatible(b)) { loadBatch(b, false, true); return; }
        const msg = b ? t('batchUrlIncompat') : t('batchUrlMissing');
        await fallbackToDefaultReport(msg);
        return;
      }
      await ensureHashItemLoaded();
      applyHash();
      // 深链接 / 前进后退同样会换 item：锁定过滤也要做一次可应用性判定（不适用则丢弃 + 提示）。
      notifyLockDrop(dropInapplicableLockedFilters());
      render();
    }

    /* ---------- 字段差异高亮（FAILED 字段逐字符 diff，核心算法见 core.js） ---------- */
    function diffHTML(segments) {
      return segments.map(function (seg) {
        const s = esc(seg.s);
        if (seg.t === 0) return s;
        return '<span class="' + (seg.t === 1 ? 'diff-del' : 'diff-add') + '">' + s + '</span>';
      }).join('');
    }
    function diffPairHTML(eo, ao) {
      const d = diffSegments(eo, ao);
      return { eo: diffHTML(d.a), ao: diffHTML(d.b) };
    }

    /* ---------- 统计图表（纯 CSS） ---------- */
    function renderCharts() {
      const it = currentItem();
      let chs = comparedChannels(it);
      if (state.channel !== 'ALL') chs = chs.filter(function (c) { return c.name === state.channel; });
      let total = 0, passed = 0, failed = 0;
      const perCh = chs.map(function (ch) {
        let t = 0, p = 0, f = 0;
        ch.sources.forEach(function (s) { s.fields.forEach(function (fd) { t++; fd.result === 'PASSED' ? p++ : f++; }); });
        total += t; passed += p; failed += f;
        // pct 用于宽度（不取整，99.6% 不会被画成满格）；文字统一走 rateLabel(）
        return { name: ch.name, total: t, passed: p, failed: f, pct: ratePct(p, t) };
      });
      const pctAll = ratePct(passed, total);
      const ring = '<div class="chart-ring" style="background:conic-gradient(var(--pass) ' + pctAll + '%, var(--bar-bg) ' + pctAll + '% 100%)"><div class="chart-ring-val">' + healthRateText(passed, failed, total) + '</div></div>';
      const bars = perCh.map(function (c) {
        return '<div class="chart-bar-row"><div class="chart-bar-label"><span>' + esc(c.name) + '</span><b>' + c.passed + '/' + c.total + '</b></div>' +
          '<div class="chart-bar"><div class="chart-bar-fill pass" style="width:' + c.pct + '%"></div></div></div>';
      }).join('');
      const failBars = perCh.map(function (c) {
        const pct = ratePct(c.failed, c.total);
        return '<div class="chart-bar-row"><div class="chart-bar-label"><span>' + esc(c.name) + '</span><b>' + c.failed + '</b></div>' +
          '<div class="chart-bar"><div class="chart-bar-fill fail" style="width:' + pct + '%"></div></div></div>';
      }).join('');
      document.getElementById('charts').innerHTML =
        '<div class="chart-card"><div class="chart-title">' + t('chartOverall') + '</div><div class="chart-ring-row">' + ring +
        '<div style="font-size:12px;color:var(--muted);line-height:1.7">' + t('fieldsTotal') + ' ' + total + '<br>' + t('passed') + ' ' + passed + '<br>' + t('failed') + ' ' + failed + '</div></div></div>' +
        '<div class="chart-card"><div class="chart-title">' + t('chartChannelRate') + '</div>' + bars + '</div>' +
        '<div class="chart-card"><div class="chart-title">' + t('chartFailDist') + '</div>' + (failBars || '<div class="empty">无失败</div>') + '</div>';
    }

    /* ---------- 双渠道 / 双 item 对比 ---------- */
    function compareRows() {
      const it = currentItem();
      const mode = state.compare.mode;
      let chNameA = state.compare.channelA, chNameB = state.compare.channelB, itemB = it;
      if (mode === 'item') { itemB = DATA.items.find(function (x) { return x.tradeId === state.compare.itemB; }) || it; chNameB = chNameA; }
      const chA = it.channels.find(function (c) { return c.name === chNameA; });
      const chB = (itemB.channels || []).find(function (c) { return c.name === chNameB; });
      if (!chA || !chB) return [];
      const rows = [];
      chA.sources.forEach(function (sA) {
        sA.fields.forEach(function (fA) {
          const defA = fieldDef(chA, fA.id) || {};
          const sB = chB.sources.find(function (s) { return s.name === sA.name; });
          const fB = sB ? sB.fields.find(function (f) { const d = fieldDef(chB, f.id) || {}; return d.name === defA.name; }) : null;
          rows.push({ f: defA.name, source: sA.name, a: fA, b: fB });
        });
      });
      return rows;
    }
    function compareCell(f) {
      if (!f) return '<span class="cmp-val">' + t('compareNone') + '</span>';
      const pass = f.result === 'PASSED';
      return '<span class="badge ' + (pass ? 'pass' : 'fail') + '" title="' + f.result + '">' + (pass ? '✓' : '✕') + '</span> ' +
        '<span class="cmp-val">' + esc(preview((f.cmpLeft || {}).value)) + ' → ' + esc(preview((f.cmpRight || {}).value)) + '</span>';
    }
    function compareDiffOf(r) {
      if (!r.b) return 'diff';
      return (r.a.result === r.b.result && (r.a.cmpLeft || {}).value === (r.b.cmpLeft || {}).value && (r.a.cmpRight || {}).value === (r.b.cmpRight || {}).value) ? 'same' : 'diff';
    }
    function compareSortValue(r, key) {
      if (key === 'f') return r.f;
      if (key === 'source') return r.source;
      if (key === 'aResult') return r.a ? r.a.result : '';
      if (key === 'bResult') return r.b ? r.b.result : '';
      if (key === 'diff') return compareDiffOf(r);
      return '';
    }
    function compareSortArrow(key) {
      if (state.compare.sort.key !== key) return '⇅';
      return state.compare.sort.dir === 1 ? '▲' : '▼';
    }
    function compareFilterLabel(key, val) {
      if (val === 'ALL') return t('all');
      if (val === 'NONE') return t('compareNone');
      if (val === 'diff') return t('compareDiff');
      if (val === 'same') return t('compareSame');
      if (key === 'source') return val;
      return val;
    }
    function openCompareFilter(btn) {
      const key = btn.getAttribute('data-cf');
      const kind = btn.getAttribute('data-kind');
      const filter = state.compare.filter;
      let control;
      if (kind === 'select') {
        let opts;
        if (key === 'source') opts = ['ALL'].concat(sourceNames());
        else if (key === 'aResult' || key === 'bResult') opts = ['ALL', 'PASSED', 'FAILED', 'NONE'];
        else if (key === 'diff') opts = ['ALL', 'diff', 'same'];
        else opts = ['ALL'];
        control = '<select class="pop-control">' + opts.map(function (o) { return '<option value="' + o + '"' + (filter[key] === o ? ' selected' : '') + '>' + esc(compareFilterLabel(key, o)) + '</option>'; }).join('') + '</select>';
      } else {
        control = '<input class="pop-control" placeholder="' + t('toolbarSearch') + '" value="' + esc(filter[key] || '') + '">';
      }
      const pop = openPopover(btn, control);
      const ctrl = pop.querySelector('.pop-control');
      if (ctrl.tagName === 'INPUT') ctrl.focus();
      ctrl.addEventListener(kind === 'select' ? 'change' : 'input', function () {
        filter[key] = ctrl.value;
        state.compare.page = 1;
        renderContent();
        if (kind === 'select') closePopover();
      });
    }
    function filteredCompareRows() {
      let rows = compareRows();
      const f = state.compare.filter;
      if (f.f) rows = rows.filter(function (r) { return String(r.f).toLowerCase().indexOf(f.f.toLowerCase()) !== -1; });
      if (f.source !== 'ALL') rows = rows.filter(function (r) { return r.source === f.source; });
      if (f.aResult !== 'ALL') rows = rows.filter(function (r) { return (r.a ? r.a.result : 'NONE') === f.aResult; });
      if (f.bResult !== 'ALL') rows = rows.filter(function (r) { return (r.b ? r.b.result : 'NONE') === f.bResult; });
      if (f.diff !== 'ALL') rows = rows.filter(function (r) { return compareDiffOf(r) === f.diff; });
      const s = state.compare.sort;
      if (s.key) {
        const k = s.key, d = s.dir;
        rows.sort(function (a, b) { const va = compareSortValue(a, k), vb = compareSortValue(b, k); if (va < vb) return -1 * d; if (va > vb) return 1 * d; return 0; });
      }
      return rows;
    }
    function renderCompare() {
      const it = currentItem();
      const enabled = comparedChannels(it);
      if (enabled.length === 0) { document.getElementById('content').innerHTML = '<div class="empty">无可用渠道</div>'; return; }
      if (!enabled.some(function (c) { return c.name === state.compare.channelA; })) state.compare.channelA = enabled[0].name;
      if (state.compare.mode === 'channel' && !enabled.some(function (c) { return c.name === state.compare.channelB; })) state.compare.channelB = enabled.length > 1 ? enabled[1].name : enabled[0].name;
      const otherItems = DATA.items.filter(function (x) { return x.tradeId !== it.tradeId; });
      if (state.compare.mode === 'item') { if (!otherItems.some(function (x) { return x.tradeId === state.compare.itemB; })) state.compare.itemB = otherItems[0] ? otherItems[0].tradeId : it.tradeId; }
      const chOpts = enabled.map(function (c) { return '<option value="' + c.name + '"' + (state.compare.channelA === c.name ? ' selected' : '') + '>' + esc(c.name) + '</option>'; }).join('');
      const chOptsB = enabled.map(function (c) { return '<option value="' + c.name + '"' + (state.compare.channelB === c.name ? ' selected' : '') + '>' + esc(c.name) + '</option>'; }).join('');
      const itemOptsB = otherItems.map(function (x) { return '<option value="' + esc(x.tradeId) + '"' + (state.compare.itemB === x.tradeId ? ' selected' : '') + '>' + esc(x.tradeId) + '</option>'; }).join('');
      const modeSel = '<select id="compareMode">' +
        '<option value="channel"' + (state.compare.mode === 'channel' ? ' selected' : '') + '>' + t('compareModeChannel') + '</option>' +
        '<option value="item"' + (state.compare.mode === 'item' ? ' selected' : '') + '>' + t('compareModeItem') + '</option></select>';
      const selA = '<label>' + t('compareChannelA') + '<select id="compareChannelA">' + chOpts + '</select></label>';
      const selB = state.compare.mode === 'channel'
        ? '<label>' + t('compareChannelB') + '<select id="compareChannelB">' + chOptsB + '</select></label>'
        : '<label>' + t('compareItemB') + '<select id="compareItemB">' + itemOptsB + '</select></label>';
      const rows = filteredCompareRows();
      const pages = Math.max(1, Math.ceil(rows.length / state.compare.pageSize));
      if (state.compare.page > pages) state.compare.page = pages;
      const start = (state.compare.page - 1) * state.compare.pageSize;
      const pageRows = rows.slice(start, start + state.compare.pageSize);
      const headerB = state.compare.mode === 'channel' ? (esc(it.tradeId) + ' · ' + esc(state.compare.channelB)) : (esc(state.compare.itemB) + ' · ' + esc(state.compare.channelA));
      function hdr(key, label, kind) {
        const sortAttr = key ? ' class="sortable" data-sort="' + key + '"' : '';
        const filterBtn = kind ? '<button class="hf-toggle" data-cf="' + key + '" data-kind="' + kind + '" title="' + t('filterTitle') + '">⚲</button>' : '';
        return '<th' + sortAttr + ' scope="col">' + label + (key ? ' <span class="sort-arrow">' + compareSortArrow(key) + '</span>' : '') + filterBtn + '</th>';
      }
      const trs = pageRows.map(function (r) {
        const diff = compareDiffOf(r) === 'diff';
        return '<tr class="' + (diff ? 'row-fail' : '') + '">' +
          '<td class="mono"><a class="val-link" data-detail="' + esc(fieldLocKey(state.compare.channelA, r.source, r.a.id)) + '">' + esc(r.f) + '</a></td>' +
          '<td>' + esc(r.source) + '</td>' +
          '<td>' + compareCell(r.a) + '</td>' +
          '<td>' + compareCell(r.b) + '</td>' +
          '<td>' + (diff ? '<span class="cmp-diff">' + t('compareDiff') + '</span>' : '<span class="cmp-same">' + t('compareSame') + '</span>') + '</td>' +
          '</tr>';
      }).join('');
      let pagerHtml = '';
      if (rows.length > state.compare.pageSize) {
        const p = state.compare.page;
        const from = Math.max(1, p - 2), to = Math.min(pages, p + 2);
        let parts = [];
        parts.push('<button class="pg" data-cp-page="' + (p - 1) + '"' + (p === 1 ? ' disabled' : '') + '>‹</button>');
        for (let i = from; i <= to; i++) parts.push('<button class="pg' + (i === p ? ' cur' : '') + '" data-cp-page="' + i + '">' + i + '</button>');
        parts.push('<button class="pg" data-cp-page="' + (p + 1) + '"' + (p === pages ? ' disabled' : '') + '>›</button>');
        pagerHtml = '<div class="pagination">' + parts.join('') + '<span class="pg-info">' + p + ' / ' + pages + ' ' + t('pageOf') + '</span>' +
          '<select id="comparePageSize">' + APP_LIMITS.pageSizeOptions.map(function (n) { return '<option' + (state.compare.pageSize === n ? ' selected' : '') + '>' + n + '</option>'; }).join('') + '</select></div>';
      }
      document.getElementById('content').innerHTML =
        '<div class="compare-toolbar"><label>' + t('compareModeLabel') + '</label>' + modeSel + selA + selB + '</div>' +
        '<div class="table-wrap"><table><thead><tr>' +
        hdr('f', t('colField'), 'text') +
        hdr('source', t('colSource'), 'select') +
        hdr('aResult', esc(it.tradeId) + ' · ' + esc(state.compare.channelA) + ' ' + t('colResult'), 'select') +
        hdr('bResult', headerB + ' ' + t('colResult'), 'select') +
        hdr('diff', t('compareDiff'), 'select') +
        '</tr></thead><tbody>' +
        (trs || '<tr><td colspan="5" class="empty">无匹配记录</td></tr>') + '</tbody></table></div>' +
        pagerHtml +
        '<div class="meta-note">' + rows.length + ' ' + t('metaFields') + '</div>';
    }

    /* ---------- 报告日期选择（与数据联动） ---------- */
    function reportDates() {
      const m = {};
      healthScopeItems().forEach(function (it) {
        // 没有 reportDate 的 item 不能变成下拉里的「undefined」选项（以前会出现一行 undefined（N），
        // 选了具体日期时还会把它们静默排除）；缺日期由单独的提示条说明。
        if (!it.reportDate) return;
        m[it.reportDate] = (m[it.reportDate] || 0) + 1;
      });
      return m;
    }
    function updateReportDateHint() {
      const el = document.getElementById('reportDateHint');
      if (!el) return;
      if (state.reportDateFilter) { el.textContent = ''; return; }
      const n = Object.keys(reportDates()).length;
      el.textContent = t('reportDateCount').replace('{N}', n);
    }
    function openReportDatePicker(anchor) {
      if (anchor.classList.contains('active')) { closePopover(); return; }
      const counts = reportDates();
      const dates = Object.keys(counts).sort().reverse();
      let html = '<label class="col-option date-all"><input type="checkbox" data-date="ALL"' + (!state.reportDateFilter ? ' checked' : '') + '> ' + t('healthAllDates') + '（' + DATA.items.length + '）</label>';
      dates.forEach(function (d) {
        const active = state.reportDateFilter === d;
        html += '<div class="date-option' + (active ? ' active' : '') + '" data-date="' + d + '">' +
          '<span>' + esc(d) + (active ? ' ✓' : '') + '</span>' +
          '<span class="date-opt-count">' + counts[d] + '</span></div>';
      });
      const pop = openPopover(anchor, '<div class="date-list">' + html + '</div>', t('sidebarDate') + '（' + dates.length + '）');
      pop.querySelectorAll('.date-option').forEach(function (el) {
        el.addEventListener('click', function () {
          state.reportDateFilter = el.getAttribute('data-date');
          state.sidebarPage = 1;
          const input = document.getElementById('reportDateFilter');
          input.value = state.reportDateFilter;
          input.parentElement.classList.toggle('has-value', true);
          renderSidebar();
          renderSidebarChips();
          closePopover();
        });
      });
      const allCb = pop.querySelector('.date-all input');
      if (allCb) allCb.addEventListener('change', function () {
        state.reportDateFilter = '';
        state.sidebarPage = 1;
        const input = document.getElementById('reportDateFilter');
        input.value = '';
        input.parentElement.classList.toggle('has-value', false);
        renderSidebar();
        renderSidebarChips();
        closePopover();
      });
    }

    /* ---------- 健康总览（跨全部 item，支持按报告日期；纯计算在 core.js / Worker） ---------- */
    /* 统计作用域接入点（为「多批次累计统计」预先留的缝）：
     *   现在恒等于当前批次：items / skippedItems / 批次签名都直接来自 DATA；
     *   接入多批次累计时**只改这三个函数**（返回合并后的 items、各批次 skippedItems 之和、
     *   以及由批次集合算出的签名），上层的过滤 / 统计 / 缓存 / Worker 都不用动。
     *   单批次时签名就是当前批次 id（默认数据为空串），不影响任何统计数字。 */
    // 多批次统计作用域（null = 单批次健康总览）：{ items, skippedItems, ignoreConfig, sig, batchCount, batchLabelOf }
    // 仅「多批次 → 开始统计」打开健康总览时非空；弹窗关闭时清空（单批次行为逐字不变）。
    let MULTI_SCOPE = null;
    // 多批次下的「有效统计选项」：多批次只支持 items / platforms 口径，且不渲染 Item 明细列表，
    // 所以进入作用域时把一份「有效选项」临时装进 HEALTH_OPTS（统计项显隐的现有逻辑一条不改），
    // 单批次选项另存一份，退出作用域时恢复。
    let HEALTH_OPTS_MULTI = false;
    let HEALTH_OPTS_SOLO = null;
    // 从多批次面板打开「统计选项」窗口时为 true（尚未进入多批次统计作用域，但表单同样没有
    // 「按字段统计」与两个 Item 明细列表选项）：仅影响表单与布局下限的渲染。
    let MULTI_OPTS_FORM = false;
    function healthFormMulti() { return HEALTH_OPTS_MULTI || MULTI_OPTS_FORM; }
    function healthScopeItems() { return (typeof MULTI_SCOPE !== 'undefined' && MULTI_SCOPE) ? MULTI_SCOPE.items : ((DATA && DATA.items) || []); }
    function healthScopeSkipped() { return (typeof MULTI_SCOPE !== 'undefined' && MULTI_SCOPE) ? (MULTI_SCOPE.skippedItems || []) : ((DATA && DATA.skippedItems) || []); }
    function healthScopeSig() { return (typeof MULTI_SCOPE !== 'undefined' && MULTI_SCOPE) ? MULTI_SCOPE.sig : ((DATA && DATA.batchId) ? String(DATA.batchId) : ''); }
    // 忽略配置：多批次下是按批次的 { byBatch, fallback }（core 按 item.__batchId 取）
    function healthScopeIgnore() { return (typeof MULTI_SCOPE !== 'undefined' && MULTI_SCOPE) ? MULTI_SCOPE.ignoreConfig : IGNORE_CONFIG; }
    function multiEnterHealthScope(scope) {
      MULTI_SCOPE = scope;
      if (HEALTH_OPTS_MULTI) return;
      HEALTH_OPTS_SOLO = HEALTH_OPTS;
      HEALTH_OPTS_MULTI = true;
      HEALTH_OPTS = Object.assign({}, HEALTH_OPTS_SOLO, {
        mode: HEALTH_OPTS_SOLO.mode === 'platforms' ? 'platforms' : 'items',
        items: false,
        itemsPlatform: false,
      });
    }
    // 退出作用域：恢复单批次选项（多批次里改过的摘要卡 / 图表 / 分布 / 筛选开关保留，
    // 明细列表开关与 fields 口径归单批次自己那份）。
    function multiSoloMode(soloMode, curMode) {
      if (curMode === 'platforms') return 'platforms';
      if (soloMode === 'fields' && curMode === 'items') return 'fields';
      return curMode === 'items' ? 'items' : soloMode;
    }
    function multiExitHealthScope() {
      MULTI_SCOPE = null;
      if (!HEALTH_OPTS_MULTI) return;
      const solo = HEALTH_OPTS_SOLO || HEALTH_OPTS;
      HEALTH_OPTS = Object.assign({}, solo, {
        mode: multiSoloMode(solo.mode, HEALTH_OPTS.mode),
        cards: HEALTH_OPTS.cards, charts: HEALTH_OPTS.charts, dist: HEALTH_OPTS.dist, filters: HEALTH_OPTS.filters,
      });
      HEALTH_OPTS_MULTI = false;
      HEALTH_OPTS_SOLO = null;
    }
    // 同步回退（Worker 不可用 / 超时）：主线程分块算，**每块让出一帧**。
    // 否则长任务占满主线程，进度条会和整个界面一起卡在 0%（看起来就像死掉）。
    async function computeHealthSync(date, channel, onProgress) {
      const items = healthScopeItems();
      const plan = healthComputePlan();
      const filters = healthFilters();
      if (!items.length) return computeHealthPure(items, date, channel, healthScopeIgnore(), plan, filters);
      let acc = null;
      for (let i = 0; i < items.length; i += HEALTH_CHUNK_SIZE) {
        const part = computeHealthPure(items.slice(i, i + HEALTH_CHUNK_SIZE), date, channel, healthScopeIgnore(), plan, filters);
        acc = acc ? mergeHealthResults(acc, part) : part;
        if (onProgress) {
          try { onProgress({ phase: 'calc', done: Math.min(items.length, i + HEALTH_CHUNK_SIZE), total: items.length }); } catch (e) {}
        }
        await new Promise(function (r) { setTimeout(r, 0); });
      }
      return acc;
    }

    let WORKER = null;
    let WORKER_CALL_ID = 0;
    const WORKER_PENDING = new Map();
    function getWorker() {
      if (WORKER) return WORKER;
      try {
        WORKER = new Worker('./worker.js', { type: 'module' });
        // 新实例：Worker 侧的 items 缓存是空的，必须让下一次调用重发数据。
        WORKER_INSTANCE++;
        WORKER.onmessage = function (e) {
          const d = e.data || {};
          const cb = WORKER_PENDING.get(d.id);
          if (!cb) return;
          // 进度消息：不结算这次调用，只把进度交给调用方并重置「无进度超时」。
          if (d.progress) {
            if (cb.touch) cb.touch();
            if (cb.onProgress) { try { cb.onProgress(d.progress); } catch (err) {} }
            return;
          }
          WORKER_PENDING.delete(d.id);
          if (d.ok) cb.resolve(d.result); else cb.reject(new Error(d.error || 'worker error'));
        };
        WORKER.onerror = function (err) {
          try { WORKER.terminate(); } catch (e) {}
          WORKER = null;
          WORKER_PENDING.forEach(function (cb) { cb.reject(new Error(err && err.message ? err.message : 'worker error')); });
          WORKER_PENDING.clear();
        };
      } catch (e) { WORKER = null; }
      return WORKER;
    }
    function workerCall(type, payload, timeoutMs, onProgress) {
      const w = getWorker();
      if (!w) return Promise.reject(new Error('worker unavailable'));
      const id = ++WORKER_CALL_ID;
      return new Promise(function (resolve, reject) {
        let timer = null;
        // 超时是「**无进度**超时」而不是总耗时上限：每收到一条 progress 就重置。
        // 否则大数据量下（总耗时可能几十秒）会被固定超时误杀，白跑一次计算、还退到主线程再算一遍。
        const arm = function () {
          clearTimeout(timer);
          timer = setTimeout(function () {
            WORKER_PENDING.delete(id);
            reject(new Error('worker timeout'));
          }, timeoutMs || 4000);
        };
        WORKER_PENDING.set(id, {
          onProgress: onProgress,
          touch: arm,
          resolve: function (v) { clearTimeout(timer); resolve(v); },
          reject: function (e) { clearTimeout(timer); reject(e); },
        });
        arm();
        w.postMessage({ id: id, type: type, payload: payload });
      });
    }
    // 把 items 送进 Worker 需要**结构化克隆整份数据**（大数据下可达数十 MB / 几百 ms）。
    // 只有「数据数组换了 / 懒加载补齐了新 item / 忽略配置变了 / Worker 重建过」时才重发；
    // 单纯切报告日期或渠道时复用 Worker 里那份，切筛选不再卡一大下。
    let WORKER_INSTANCE = 0;
    const HEALTH_SENT = { itemsRef: null, loaded: -1, ignoreEtag: '', plan: '', scope: '', instance: -1 };
    function loadedItemCount() {
      if (!isMultiMode()) return -1;
      let n = 0;
      healthScopeItems().forEach(function (it) { if (it.__loaded) n++; });
      return n;
    }
    async function computeHealthWorker(date, channel, onProgress) {
      const notify = function (p) { if (onProgress) { try { onProgress(p); } catch (e) {} } };
      // 多文件模式：先把 item 文件拉全（分块上报进度），再交给 Worker 分块统计。
      // 多批次统计作用域下不跑：合并的 item 已由多批次加载器全量拉过。
      if (isMultiMode() && !MULTI_SCOPE) await ensureAllLoaded(function (pg) { notify({ phase: 'load', done: pg.done, total: pg.total }); });
      const loaded = loadedItemCount();
      const etag = IGNORE_ETAG || '';
      // 统计计划（按统计选项决定算哪些）：plan 变化也要重算，所以纳入「输入是否相同」的判定。
      const plan = healthComputePlan();
      const planSig = healthPlanSig(plan);
      const sameInput = HEALTH_SENT.itemsRef === healthScopeItems()
        && HEALTH_SENT.loaded === loaded
        && HEALTH_SENT.ignoreEtag === etag
        && HEALTH_SENT.plan === planSig
        && HEALTH_SENT.scope === healthScopeSig()
        && HEALTH_SENT.instance === WORKER_INSTANCE;
      const payload = { date: date, channel: channel, ignoreConfig: healthScopeIgnore(), plan: plan, filters: healthFilters() };
      if (!sameInput) payload.items = healthScopeItems();
      try {
        const result = await workerCall('health', payload, 8000, notify);
        HEALTH_SENT.itemsRef = healthScopeItems();
        HEALTH_SENT.loaded = loaded;
        HEALTH_SENT.ignoreEtag = etag;
        HEALTH_SENT.plan = planSig;
        HEALTH_SENT.scope = healthScopeSig();
        HEALTH_SENT.instance = WORKER_INSTANCE;
        return result;
      } catch (e) {
        // Worker 不可用 / 无进度超时：退到主线程分块算（下次调用会重新把 items 送过去）。
        HEALTH_SENT.instance = -1;
        return computeHealthSync(date, channel, notify);
      }
    }
    let HEALTH_DATE = 'ALL';
    // 除「报告日期」外的筛选全部**多选**：状态是字符串数组，**空数组 = 全部**
    // （与侧栏「平台 / 产品 ▾」同一语义），所以不再用 'ALL' 哨兵值。
    let HEALTH_CHANNEL = [];
    // 筛选（默认全部）：来源渠道 / 平台 / 产品分类 / 产品。平台 / 产品分类 / 产品是 item 自身属性，
    // 所以交给 core.js 在统计前过滤 item，图表 / 明细 / 分布自动跟随；
    // 来源渠道是渠道下的子维度（channels[].sources[]），core.js 会同时把字段循环收窄到该来源。
    let HEALTH_PLATFORM = [];
    let HEALTH_SOURCE = [];
    let HEALTH_CATEGORY = [];
    let HEALTH_PRODUCT = [];
    // 筛选值归一：数组（多选）/ 旧式字符串 / 'ALL' / 空 → 字符串数组（空数组 = 全部）。
    // 统计内部（含 worker）一律收数组，因此字符串入参只作为兼容保留。
    function healthSelList(v) {
      if (v == null || v === '' || v === 'ALL') return [];
      return (Array.isArray(v) ? v : [v])
        .filter(function (x) { return x != null && x !== '' && x !== 'ALL'; })
        .map(String);
    }
    // 传给 core.js 的 item 级筛选：未启用的过滤器一律按「全部」（空数组，与界面上看不到它一致）。
    function healthFilters() {
      return {
        source: healthFilterOn('source') ? HEALTH_SOURCE.slice() : [],
        platform: healthFilterOn('platform') ? HEALTH_PLATFORM.slice() : [],
        category: healthFilterOn('category') ? HEALTH_CATEGORY.slice() : [],
        product: healthFilterOn('product') ? HEALTH_PRODUCT.slice() : [],
      };
    }
    // 筛选行：**只渲染已启用的过滤器**（默认：报告日期 / 报告渠道 / 平台）。
    // 报告日期是单选下拉（一天就是一天）；其余全部多选（复选浮层，勾几个取并集）。
    function healthFilterBarHTML() {
      let html = '';
      if (healthFilterOn('date')) {
        const counts = reportDates();
        const dates = Object.keys(counts).sort().reverse();
        html += '<label>' + esc(t('sidebarReportDate')) + '</label>' +
          '<select id="healthDate">' +
          '<option value="ALL"' + (HEALTH_DATE === 'ALL' ? ' selected' : '') + '>' + esc(t('healthAllDates')) + '（' + healthScopeItems().length + '）</option>' +
          dates.map(function (d) {
            return '<option value="' + esc(d) + '"' + (d === HEALTH_DATE ? ' selected' : '') + '>' + esc(d) + '（' + counts[d] + '）</option>';
          }).join('') +
          '</select>';
      }
      // 顺序：报告渠道 → 来源渠道 → 平台 → 产品分类 → 产品
      if (healthFilterOn('channel')) html += healthFilterMultiHTML('channel');
      if (healthFilterOn('source')) html += healthFilterMultiHTML('source');
      if (healthFilterOn('platform')) html += healthFilterMultiHTML('platform');
      if (healthFilterOn('category')) html += healthFilterMultiHTML('category');
      if (healthFilterOn('product')) html += healthFilterMultiHTML('product');
      return html;
    }
    // 换「显示哪些过滤器」后重建筛选下拉（统计选项窗口里应用时调用）。
    function refreshHealthFiltersBar() {
      const box = document.getElementById('healthFilters');
      if (box) box.innerHTML = healthFilterBarHTML();
    }
    // 一个筛选下拉的值域**由数据得出**（与图表一致，不写死枚举）；顺带给出各值的 item 数。
    function healthFilterFacets(key) {
      const counts = new Map();
      healthScopeItems().forEach(function (it) {
        const v = it[key];
        if (!v) return;
        counts.set(v, (counts.get(v) || 0) + 1);
      });
      return Array.from(counts.entries())
        .sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); })
        .map(function (e) { return { value: e[0], count: e[1] }; });
    }
    // 来源渠道的值域：来源渠道是渠道下的子维度，不能直接用 healthFilterFacets(it['source'])，
    // 所以按**启用渠道下的 sources[].name** 聚合，计数是该来源渠道覆盖的 item 数。
    function healthSourceFacets() {
      const counts = new Map();
      healthScopeItems().forEach(function (it) {
        const seen = [];
        enabledChannelsOf(it).forEach(function (entry) {
          ((entry.ch && entry.ch.sources) || []).forEach(function (s) {
            const name = s && s.name;
            if (!name || seen.indexOf(name) !== -1) return; // 同一 item 内跨渠道同名只算一次
            seen.push(name);
            counts.set(name, (counts.get(name) || 0) + 1);
          });
        });
      });
      return Array.from(counts.entries())
        .sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); })
        .map(function (e) { return { value: e[0], count: e[1] }; });
    }
    // 报告渠道的值域来自数据里的渠道表（CHANNELS），计数 = 启用该渠道的 item 数。
    // 多批次作用域下各批次可能有各自的渠道表：先按顶层声明表顺序（单批次与原来逐字一致），
    // 数据里多出来的渠道追在后面（否则合并统计的渠道下拉会漏渠道）。
    function healthChannelFacets() {
      const counts = new Map();
      healthScopeItems().forEach(function (it) {
        enabledChannelsOf(it).forEach(function (entry) {
          const n = entry.ch && entry.ch.name;
          if (n) counts.set(n, (counts.get(n) || 0) + 1);
        });
      });
      const out = [];
      const seen = {};
      CHANNELS.forEach(function (c) {
        if (!c || !c.name || seen[c.name]) return;
        seen[c.name] = true;
        out.push({ value: c.name, count: counts.get(c.name) || 0 });
      });
      counts.forEach(function (n, name) {
        if (seen[name]) return;
        seen[name] = true;
        out.push({ value: name, count: n });
      });
      return out;
    }
    /* ---------- 多选筛选（报告渠道 / 来源渠道 / 平台 / 产品类 / 产品） ----------
     * 交互与侧栏「平台 / 产品 ▾」同一范式（openPopover + 复选列表）：按钮上显示当前值，
     * 点开是『全部…』+ 逐值复选框（带 item 数）。**空勾选 = 全部**，因此不需要 ALL 选项值。
     * 勾选只重绘浮层内部 + 触发一次重新统计，不重建整个筛选行（否则浮层锚点 / active 态会丢）。 */
    const HEALTH_MULTI_META = {
      channel: { label: 'colChannel', all: 'healthAllChannels', btn: 'healthChannelBtn' },
      source: { label: 'colSource', all: 'healthAllSources', btn: 'healthSourceBtn' },
      platform: { label: 'sidebarPlatform', all: 'healthAllPlatforms', btn: 'healthPlatformBtn' },
      category: { label: 'healthProductCategory', all: 'healthAllProductCats', btn: 'healthCategoryBtn' },
      product: { label: 'sidebarProduct', all: 'healthAllProducts', btn: 'healthProductBtn' },
    };
    function healthMultiFacets(key) {
      if (key === 'channel') return healthChannelFacets();
      if (key === 'source') return healthSourceFacets();
      if (key === 'platform') return healthFilterFacets('platform');
      if (key === 'category') return healthFilterFacets('productCategory');
      return healthFilterFacets('product');
    }
    function healthMultiGet(key) {
      if (key === 'channel') return HEALTH_CHANNEL;
      if (key === 'source') return HEALTH_SOURCE;
      if (key === 'platform') return HEALTH_PLATFORM;
      if (key === 'category') return HEALTH_CATEGORY;
      return HEALTH_PRODUCT;
    }
    function healthMultiSet(key, vals) {
      if (key === 'channel') HEALTH_CHANNEL = vals;
      else if (key === 'source') HEALTH_SOURCE = vals;
      else if (key === 'platform') HEALTH_PLATFORM = vals;
      else if (key === 'category') HEALTH_CATEGORY = vals;
      else HEALTH_PRODUCT = vals;
    }
    // 按钮文案：没勾 = 「全部…」；勾一个 = 该值；勾多个 = 「标签 · N」（完整值在浮层里）。
    function healthMultiLabel(key) {
      const meta = HEALTH_MULTI_META[key];
      const vals = healthMultiGet(key);
      if (!vals.length) return t(meta.all);
      if (vals.length === 1) return vals[0];
      return t(meta.label) + ' · ' + vals.length;
    }
    function healthFilterMultiHTML(key) {
      const meta = HEALTH_MULTI_META[key];
      const on = healthMultiGet(key).length > 0;
      return '<label>' + esc(t(meta.label)) + '</label>' +
        '<button type="button" class="health-multi' + (on ? ' has-filter' : '') + '" id="' + meta.btn + '"' +
        ' data-hmulti="' + key + '" aria-haspopup="menu" title="' + esc(t(meta.label)) + '">' +
        esc(healthMultiLabel(key)) + '<span class="hm-caret" aria-hidden="true">▾</span></button>';
    }
    function updateHealthMultiBtn(key) {
      const btn = document.getElementById(HEALTH_MULTI_META[key].btn);
      if (!btn) return;
      btn.innerHTML = esc(healthMultiLabel(key)) + '<span class="hm-caret" aria-hidden="true">▾</span>';
      btn.classList.toggle('has-filter', healthMultiGet(key).length > 0);
    }
    function openHealthMulti(btn, key) {
      if (btn.classList.contains('active')) { closePopover(); return; }
      const meta = HEALTH_MULTI_META[key];
      const build = function () {
        const vals = healthMultiGet(key);
        const facets = healthMultiFacets(key);
        let html = '<label class="col-option"><input type="checkbox" data-hval="__ALL__"' + (vals.length ? '' : ' checked') + '> ' +
          esc(t(meta.all)) + '</label>';
        html += facets.map(function (f) {
          return '<label class="col-option"><input type="checkbox" data-hval="' + esc(f.value) + '"' +
            (vals.indexOf(f.value) !== -1 ? ' checked' : '') + '> ' + esc(f.value) +
            '<span class="hm-count">' + f.count + '</span></label>';
        }).join('');
        if (!facets.length) html += '<div class="pop-empty">—</div>';
        return html;
      };
      const pop = openPopover(btn, '<div class="hm-list">' + build() + '</div>', t(meta.label), 260);
      pop.classList.add('popover-raised'); // 需高于 .modal-backdrop（z-index 50）
      pop.classList.add('hm-pop');
      const listEl = pop.querySelector('.hm-list');
      const bind = function () {
        listEl.querySelectorAll('input[data-hval]').forEach(function (cb) {
          cb.addEventListener('change', function () {
            // 统计进行中：忽略勾选并回滚（与日期下拉的回滚同一目的：显示与结果不许错位）
            if (document.querySelector('.modal-backdrop[data-ho-busy]')) { cb.checked = !cb.checked; return; }
            const v = cb.getAttribute('data-hval');
            let vals = healthMultiGet(key).slice();
            if (v === '__ALL__') vals = [];
            else if (cb.checked) { if (vals.indexOf(v) === -1) vals.push(v); }
            else { const i = vals.indexOf(v); if (i !== -1) vals.splice(i, 1); }
            healthMultiSet(key, vals);
            updateHealthMultiBtn(key);
            listEl.innerHTML = build(); // 只重绘浮层内部：按钮锚点与 active 态不动
            bind();
            renderHealthBody(HEALTH_DATE, HEALTH_CHANNEL);
          });
        });
      };
      bind();
    }
    const HEALTH_PAGE_SIZE = 20;
    // 「Item 详细列表」默认每页 10 条（表格行高更小、一屏能全看到，翻页也更频繁）。
    const HEALTH_PERITEM_PAGE_SIZE = 10;
    const HEALTH_SORT = {
      err: { key: 'count', dir: -1 }, warn: { key: 'count', dir: -1 },
      // 两张 Item 明细表默认都按「失败」降序（最该看的排最前）；可点表头改排序列 / 方向。
      // items2 的键名带 Fields 后缀：它同时有「组级通过/失败」与「字段级通过/失败」两套列。
      peritem: { key: 'failed', dir: -1 }, items2: { key: 'failedFields', dir: -1 },
    };
    const HEALTH_PAGE = { err: 1, warn: 1, peritem: 1, items2: 1 };
    // **页签式布局**：概览 / Item 详细列表 / 错误分布 / 警告分布（后两个受 features.healthDist 控制）。
    // 原实现把所有区块（统计卡 + 图表 + 明细表 + 两张分布表）纵向堆在一页里，item 一多就要
    // 一路滚到底才能看到分布表，而且滚动位置会丢；改成页签后每屏只呈现一类信息，切换不重算。
    let HEALTH_TAB = 'overview';

    // 聚合 key 是 `type|channel`：两侧的值里自带的 `|` 在 core 里已被换成 \u0001（否则类型里带一个
    // `|` 就会把「类型 / 渠道」切错位），展示前在这里复原。
    function healthAggEntries(agg) {
      const unesc = function (s) { return String(s).replace(/\u0001/g, '|'); };
      return Object.keys(agg || {}).map(function (k) {
        const i = k.indexOf('|');
        return { type: unesc(k.slice(0, i)), channel: unesc(k.slice(i + 1)), count: agg[k] };
      });
    }
    function healthSortArrow(sort, key) {
      if (sort.key !== key) return '⇅';
      return sort.dir === 1 ? '▲' : '▼';
    }
    // 数值列（默认降序）——其余（Item ID / 平台 Trade ID）默认升序。
    const HEALTH_SORT_NUM_KEYS = { count: 1, items: 1, passed: 1, failed: 1, total: 1, rate: 1, passItems: 1, failItems: 1, passedFields: 1, failedFields: 1 };
    // 两张 Item 明细表**始终**保持一个排序列（不会退化成"无排序"）：
    // 它们的默认顺序就是「失败降序」，清掉排序反而让人以为点了没反应。
    const HEALTH_SORT_STICKY = { peritem: 1, items2: 1 };
    // 一行（item 或合并组）在某列上的排序值。
    // 注意：perItem 行里**没有** passed 字段（只有 failed / total），通过数得现算，
    // 否则按「通过」排序会把整列当成 undefined，点上去像没反应。通过率同理按数值比。
    function healthItemSortVal(row, key) {
      // 合并组的「通过字段数 / 失败字段数」就是行上的 passed / failed（避免再加两份冗余字段）
      if (key === 'passedFields') return row.passed;
      if (key === 'failedFields') return row.failed;
      if (key === 'passed') return row.total - row.failed;
      if (key === 'rate') return row.total ? (row.total - row.failed) / row.total : 0;
      return row[key];
    }
    function sortHealthItemRows(list, sort) {
      if (!sort || !sort.key) return list;
      const dir = sort.dir === -1 ? -1 : 1;
      return list.sort(function (a, b) {
        const va = healthItemSortVal(a, sort.key), vb = healthItemSortVal(b, sort.key);
        if (typeof va === 'string' || typeof vb === 'string') {
          const r = String(va).localeCompare(String(vb));
          return r === 0 ? 0 : r * dir;
        }
        if (va === vb) return 0;
        return (va < vb ? -1 : 1) * dir;
      });
    }
    function healthPagerHTML(kind, pages, page) {
      if (pages <= 1) return '';
      // 页码采用**窗口化**（复用 pageItems）：一万个 item 时页数可达三位数，
      // 原实现把所有页码按钮全渲染出来（每个都带 data-hpage），既占 DOM 又拖慢重绘。
      let html = '<div class="health-pager">';
      html += '<button class="pg" data-hpage="' + (page - 1) + '" data-kind="' + kind + '"' + (page <= 1 ? ' disabled' : '') + '>‹</button>';
      pageItems(page, pages).forEach(function (it) {
        html += it === null
          ? '<span class="pg-gap">…</span>'
          : '<button class="pg' + (it === page ? ' cur' : '') + '" data-hpage="' + it + '" data-kind="' + kind + '">' + it + '</button>';
      });
      html += '<button class="pg" data-hpage="' + (page + 1) + '" data-kind="' + kind + '"' + (page >= pages ? ' disabled' : '') + '>›</button>';
      html += '<span class="pg-info">' + page + '/' + pages + '</span></div>';
      return html;
    }
    function renderHealthAggTable(kind, agg, isErr, title) {
      const entries = healthAggEntries(agg);
      const sort = HEALTH_SORT[kind];
      if (sort.key) {
        entries.sort(function (a, b) {
          const key = sort.key;
          const va = a[key], vb = b[key];
          if (va < vb) return -1 * sort.dir;
          if (va > vb) return 1 * sort.dir;
          return 0;
        });
      }
      const pages = Math.max(1, Math.ceil(entries.length / HEALTH_PAGE_SIZE));
      if (HEALTH_PAGE[kind] > pages) HEALTH_PAGE[kind] = pages;
      const start = (HEALTH_PAGE[kind] - 1) * HEALTH_PAGE_SIZE;
      const pageRows = entries.slice(start, start + HEALTH_PAGE_SIZE);
      // 页签里这一块是唯一内容，不再需要折叠按钮（以前的「▸ 标题」在这里只是重复页签名）。
      const th = function (key, label) {
        return '<th class="health-sortable" data-kind="' + kind + '" data-sort="' + key + '">' + label + ' <span class="sort-arrow">' + healthSortArrow(sort, key) + '</span></th>';
      };
      return '<div class="ho-panel-title">' + esc(title) + '</div>' +
        '<table class="health-table"><thead><tr>' +
        th('type', t('colType')) + th('channel', t('healthChannelCol')) + th('count', t('healthCountCol')) +
        '</tr></thead><tbody>' +
        (pageRows.map(function (e) {
          return '<tr><td>' + (isErr ? errorTypeChip(e.type) : typeChip(e.type)) + '</td><td><span class="chip channel-chip">' + esc(e.channel) + '</span></td><td class="health-count">' + e.count + '</td></tr>';
        }).join('') || '<tr><td colspan="3" class="empty">无记录</td></tr>') +
        '</tbody></table>' +
        healthPagerHTML(kind, pages, HEALTH_PAGE[kind]);
    }
    // 按某个维度（渠道 / 产品 / 产品分类）汇总「字段级」通过情况。
    // 口径必须与 computeHealthPure / 字段表 / 侧栏卡片 / 统计卡完全一致：**只算启用渠道**
    // （channels[].enabled，缺省启用）。之前这里直接遍历 it.channels，把被禁用的渠道也算了进来，
    // 「渠道失败数之和」会大于头部的失败总数（样例数据 258 vs 186）；counts 一旦对不上，
    // 读者只会怀疑统计坏了。已启用渠道的展开统一走 core.js 的 enabledChannelsOf（同一份判断）。
    //   keyOf(item, channel) -> 维度值（空串表示跳过）
    //   mode: 'fields'（默认）逐字段累加；'items' 逐 item 计一次（同一 item 在同一维度值下
    //   只算一次，任一渠道有失败即算该 item 失败）——「按 item 统计」的口径；
    //   'platforms' 按平台 Trade ID 计一次（同一 pid 在同一维度值下只算一次，组内任一 item
    //   有失败字段即算该组失败）——「按平台 TradeId 统计」的口径，与列表 2 一致。
    function healthGroupStats(h, channel, keyOf, mode, sources) {
      const itemMode = mode === 'items' || mode === 'platforms';
      const byPid = mode === 'platforms';
      const stats = {};
      const seen = itemMode ? {} : null; // key -> Map(统计单元 -> 是否有失败)
      // 渠道筛选已是多选（数组）：空数组 = 全部（见 healthSelList）
      const chans = healthSelList(channel);
      // 来源渠道同样是多选：**必须在这里也收窄**。否则摘要卡 / 环图按来源筛了，
      // 而 5 张图仍然算全部来源的字段 —— 「字段总数 473、失败分布合计 183」这种自相矛盾。
      const srcs = healthSelList(sources);
      h.items.forEach(function (it, idx) {
        enabledChannelsOf(it).forEach(function (entry) {
          const ch = entry.ch;
          if (chans.length && chans.indexOf(ch.name) === -1) return;
          const key = keyOf(it, ch);
          if (!key) return;
          let total = 0, failed = 0;
          (ch.sources || []).forEach(function (s) {
            if (srcs.length && (!s || srcs.indexOf(s.name) === -1)) return;
            (s.fields || []).forEach(function (fd) { total++; if (fd.result !== 'PASSED') failed++; });
          });
          if (!itemMode) {
            // 收窄后一个字段都不剩的维度不建行（否则图上会多出一排 0/0 的 “空维度”）
            if (!total) return;
            const st = stats[key] || (stats[key] = { total: 0, passed: 0, failed: 0 });
            st.total += total;
            st.passed += total - failed;
            st.failed += failed;
            return;
          }
          // item 口径：作用域内一个字段都没有的渠道不计；同一统计单元只计一次（多渠道不重复计数）
          if (!total) return;
          const m = seen[key] || (seen[key] = new Map());
          const id = byPid
            ? (it.platformOriTradeId || it.tradeId || ('#' + idx))
            : (it.tradeId || it.id || ('#' + idx));
          m.set(id, m.get(id) === true || failed > 0);
        });
      });
      if (itemMode) {
        Object.keys(seen).forEach(function (key) {
          const m = seen[key];
          let failedN = 0;
          m.forEach(function (f) { if (f) failedN++; });
          stats[key] = { total: m.size, passed: m.size - failedN, failed: failedN };
        });
      }
      // 维度清单**由数据得出**（而不是写死的 CHANNELS 三项 / 产品枚举）：数据里出现新值时也会出现在图表里。
      return Object.keys(stats).map(function (name) {
        const s = stats[name];
        return { name: name, total: s.total, passed: s.passed, failed: s.failed, pct: ratePct(s.passed, s.total) };
      });
    }

    // 图表行：label + 右侧数值 + 百分比条
    function healthChartRow(label, valueHTML, pct, cls) {
      return '<div class="chart-bar-row"><div class="chart-bar-label"><span>' + esc(label) + '</span><b>' + valueHTML + '</b></div>' +
        '<div class="chart-bar"><div class="chart-bar-fill ' + cls + '" style="width:' + Math.max(0, Math.min(100, pct)) + '%"></div></div></div>';
    }
    // 分组太多时按「字段总数」取前 N 组，其余并成「其它」：既保留全量数据，又不会把卡片撑成一条长列表。
    const HEALTH_CHART_GROUPS_MAX = 12;
    function healthGroupBars(list) {
      // 空维度（一条都没有）返回空串，让上层的 card() 回落到「无记录」空态；
      // 返回一个只有外壳的 <div class="chart-bars"> 会让卡片看起来是一片空白。
      if (!list || !list.length) return '';
      const sorted = list.slice().sort(function (a, b) { return b.total - a.total; });
      let rest = null;
      if (sorted.length > HEALTH_CHART_GROUPS_MAX) {
        rest = sorted.slice(HEALTH_CHART_GROUPS_MAX).reduce(function (acc, c) {
          acc.total += c.total; acc.passed += c.passed; acc.failed += c.failed; return acc;
        }, { total: 0, passed: 0, failed: 0 });
        sorted.length = HEALTH_CHART_GROUPS_MAX;
      }
      const rows = sorted.map(function (c) {
        return healthChartRow(c.name, healthRateText(c.passed, c.failed, c.total), c.pct, 'pass');
      });
      if (rest) rows.push(healthChartRow(t('chartOtherGroup'), healthRateText(rest.passed, rest.failed, rest.total), ratePct(rest.passed, rest.total), 'pass'));
      // 包一层滚动容器：卡片高度固定，分组多时在卡内滚动，不会把同行其它卡片拉高。
      return '<div class="chart-bars">' + rows.join('') + '</div>';
    }

    // 当前统计口径下的总计：
    //   fields    = 字段级（直接用 h 的汇总）；
    //   items     = item 级（作用域内有字段的 item 计数，含任一失败字段即为失败 item）；
    //   platforms = 平台 Trade ID 组级（同一个 platformOriTradeId 合成一个统计单元，
    //               组内任一 item 任一字段失败即该组失败，与「Item 详细列表 2」完全同口径）。
    function healthTotals(h) {
      if (!healthPerItemMode()) return { total: h.total, passed: h.passed, failed: h.failed, pct: ratePct(h.passed, h.total), unit: 'fields' };
      const list = h.perItem.filter(function (p) { return p.total > 0; });
      if (healthPlatformMode()) {
        // 按组归并：键与 healthGroupsPure 一致（有平台 Trade ID 用 pid，否则 item 自己成组）
        const map = new Map();
        list.forEach(function (p) {
          const key = p.pid || p.id;
          const g = map.get(key) || { total: 0, failed: 0 };
          g.total += p.total; g.failed += p.failed;
          map.set(key, g);
        });
        let total = 0, failed = 0;
        map.forEach(function (g) { total++; if (g.failed > 0) failed++; });
        const passed = total - failed;
        return { total: total, passed: passed, failed: failed, pct: ratePct(passed, total), unit: 'platforms' };
      }
      const failed = list.filter(function (p) { return p.failed > 0; }).length;
      const total = list.length;
      const passed = total - failed;
      // pct 用于环形图宽度（不取整）；文字由 healthRateText(rateLabel) 负责
      return { total: total, passed: passed, failed: failed, pct: ratePct(passed, total), unit: 'items' };
    }

    // 当前统计维度的名称（标题后缀 / 图表提示共用）：与「统计选项」里的三个单选项文案一致
    function healthStatModeLabel(mode) {
      if (mode === 'platforms') return t('healthModePlatforms');
      if (mode === 'items') return t('healthModeItems');
      return t('healthModeFields');
    }
    // 窗口标题：健康总览（跨全部 item）·（单批次 = 当前批次 / 多批次 = 多批次统计）· 当前统计维度
    function healthWinTitle() {
      const dim = healthStatModeLabel(HEALTH_OPTS.mode);
      return MULTI_SCOPE
        ? t('healthTitle') + ' · ' + t('multiBatchStatsTitle') + ' · ' + dim
        : t('healthTitle') + ' · ' + t('healthTitleCurrentBatch') + ' · ' + dim;
    }
    // 在「统计选项」里换了统计维度后：标题后缀要跟着换（不重开窗口）
    function refreshHealthWinTitle() {
      const h = document.getElementById('healthWinTitle');
      if (h) h.textContent = healthWinTitle();
    }
    // 图表标题的 hover 说明：一句话讲清这张图怎么数，并补上当前统计方式
    function healthChartTip(key) {
      const map = {
        overall: t('chartOverallTip'),
        channel: t('chartChannelRateTip'),
        failDist: t('chartFailDistTip'),
        productCat: t('chartProductCatRateTip'),
        product: t('chartProductRateTip'),
        platform: t('chartPlatformRateTip'),
      };
      const txt = map[key];
      return txt ? txt + ' ' + t('healthChartTipMode').replace('{mode}', healthStatModeLabel(HEALTH_OPTS.mode)) : '';
    }
    function healthChartsHTML(h, channel) {
      const mode = HEALTH_OPTS.mode;
      const totals = healthTotals(h);
      // 来源渠道筛选必须一路传下去：图与卡片、环图、明细同一口径
      const sources = healthFilters().source;
      const chList = healthGroupStats(h, channel, function (it, ch) { return ch.name; }, mode, sources);
      // 按产品 / 产品分类 / 平台汇总（与渠道同口径，仅启用渠道、所选来源的字段参与）
      const prodList = healthGroupStats(h, channel, function (it) { return it.product || ''; }, mode, sources);
      const catList = healthGroupStats(h, channel, function (it) { return it.productCategory || ''; }, mode, sources);
      const platList = healthGroupStats(h, channel, function (it) { return it.platform || ''; }, mode, sources);
      // 环图尺寸**跟着同一行条形图的条目数走**：整行高度 = max(环图卡, 条形卡)，
      // 只选了一个渠道时旁边只有 1 条条形，再摆一张 124px 的大环图就会把整行拉高留白。
      // 每条目≈一条条形（约 34px），据此算环图直径，并限制在 72–124px（字号 / 环宽跟着缩，用 CSS 变量）。
      const ringSize = Math.max(72, Math.min(124, chList.length * 34));
      const ring = '<div class="chart-ring" style="--ho-ring:' + ringSize + 'px;background:conic-gradient(var(--pass) ' + totals.pct + '%, var(--bar-bg) ' + totals.pct + '% 100%)"><div class="chart-ring-val">' + healthRateText(totals.passed, totals.failed, totals.total) + '</div></div>';
      // 环图右侧的三行说明：第一行统一叫「总数」（口径不同，但都是「总数 / 通过 / 失败」三行）
      const ringMeta = '<div class="chart-ring-meta">' + esc(t('healthRingTotal')) + ' <b>' + totals.total + '</b><br>' + t('passed') + ' <b>' + totals.passed + '</b><br>' + t('failed') + ' <b>' + totals.failed + '</b></div>';
      const failBars = chList.map(function (c) {
        return healthChartRow(c.name, String(c.failed), ratePct(c.failed, c.total), 'fail');
      }).join('');
      const failBlock = failBars ? '<div class="chart-bars">' + failBars + '</div>' : '<div class="empty">无失败</div>';
      const card = function (key, title, body, tip) {
        if (!healthChartOn(key)) return '';
        return '<div class="chart-card"><div class="chart-title"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' + esc(title) + '</div>' + (body || '<div class="empty">无记录</div>') + '</div>';
      };
      // 顺序：整体 → 渠道通过率 → 失败分布（同维度相邻）→ 产品分类 → 产品 → 平台。
      // 每张都可以在「统计选项」里单独关掉；标题带 hover 说明（这张图怎么数）。
      return card('overall', t('chartOverall'), '<div class="chart-ring-row">' + ring + ringMeta + '</div>', healthChartTip('overall')) +
        card('channel', t('chartChannelRate'), healthGroupBars(chList), healthChartTip('channel')) +
        card('failDist', t('chartFailDist'), failBlock, healthChartTip('failDist')) +
        card('productCat', t('chartProductCatRate'), healthGroupBars(catList), healthChartTip('productCat')) +
        card('product', t('chartProductRate'), healthGroupBars(prodList), healthChartTip('product')) +
        card('platform', t('chartPlatformRate'), healthGroupBars(platList), healthChartTip('platform'));
    }
    // 「Item 详细列表」的搜索词（只匹配 item id / 平台 Trade ID；纯前端过滤，不触发重算）。
    let HEALTH_ITEM_SEARCH = '';
    // 「Item 详细列表 2」的搜索词（匹配平台 Trade ID 或组内 item id）。
    let HEALTH_ITEM2_SEARCH = '';
    // 下层当前页签：'items'（逐个 item）/ 'items2'（按平台 Trade ID 合并）
    let HEALTH_ITEM_TAB = 'items';
    // 表格里的通过率**固定两位小数**（统计结果放在表里，精度要能看出差异，99.5% 不该显示成 100%）。
    // 表格里的通过率固定两位小数（rateText2 在 core.js：有失败时不会显示成 100.00%）
    // 搜索用的平台 Trade ID 查表：perItem 只带 tradeId，这里按需建一次 Map（无搜索词时不建）。
    function platformIdLookup(on) {
      if (!on) return function () { return ''; };
      const m = new Map();
      healthScopeItems().forEach(function (it) { m.set(it.tradeId, it.platformOriTradeId || ''); });
      return function (id) { return m.get(id) || ''; };
    }
    // 过滤 + 排序（页签计数与表格共用，只算一次）：
    //  - 丢掉 total === 0 的 item（按渠道筛选后它在本作用域内一个字段都没有，列出来只是噪声）；
    //  - 按搜索词过滤（只匹配 item id / 平台 Trade ID）；
    //  - 按表头选择排序（默认失败降序；点表头切换升/降，见 HEALTH_SORT.peritem）。
    function healthPerItemEntries(h) {
      const q = HEALTH_ITEM_SEARCH.trim().toLowerCase();
      const pidOf = platformIdLookup(!!q);
      const list = h.perItem.filter(function (p) {
        if (!(p.total > 0)) return false;
        if (!q) return true;
        const id = String(p.id == null ? '' : p.id).toLowerCase();
        return id.indexOf(q) !== -1 || String(pidOf(p.id)).toLowerCase().indexOf(q) !== -1;
      });
      return sortHealthItemRows(list, HEALTH_SORT.peritem);
    }
    // **上下两层页签**：
    //   上层 = 跨 item 的汇总视图（总体概览 / 错误分布 / 警告分布）；
    //   下层 = 逐个 item 的明细（Item 详细列表），常驻在汇总视图下方。
    // 汇总页签带数量徽章（条数），「切不切过去」才有据可依；括号数字用弱化色，不抢标题。
    function healthTabButton(key, label, count, active, tier, tip) {
      return '<button type="button" class="ho-tab' + (active ? ' active' : '') + '"' + (tip ? ' title="' + esc(tip) + '"' : '') + ' role="tab" data-htab' + (tier === 2 ? '2' : '') + '="' + key + '" aria-selected="' + (active ? 'true' : 'false') + '">' +
        '<span class="ho-tab-label">' + esc(label) + '</span>' +
        (count === null ? '' : ' <span class="ho-tab-count">' + esc(count) + '</span>') + '</button>';
    }
    function healthTabsHTML(h, entries) {
      const sum = function (agg) { return healthAggEntries(agg).reduce(function (s, e) { return s + e.count; }, 0); };
      const distOn = APP_FEATURES.healthDist && HEALTH_OPTS.dist;
      const tabs = [{ key: 'overview', label: t('healthTabOverview'), count: null }];
      if (distOn) tabs.push({ key: 'err', label: t('healthTabErrors'), count: t('healthMsgCountTotal').replace('{n}', String(sum(h.errAgg))) });
      if (warningsEnabled() && distOn) tabs.push({ key: 'warn', label: t('healthTabWarnings'), count: t('healthMsgCountTotal').replace('{n}', String(sum(h.warnAgg))) });
      // 开关关闭 / 布局里关掉了分布页签后，当前页签可能已不存在：回退到「总体概览」而不是白屏。
      if (!tabs.some(function (x) { return x.key === HEALTH_TAB; })) HEALTH_TAB = 'overview';
      return '<div class="ho-tabs" role="tablist">' + tabs.map(function (x) {
        return healthTabButton(x.key, x.label, x.count, x.key === HEALTH_TAB, 1);
      }).join('') + '</div>';
    }
    // 下层页签栏：逐个 item 的明细（Item 详细列表）+ 按平台 Trade ID 合并的「Item 详细列表（平台）」。
    // 两者都可在「统计选项 → 结果布局 → 明细」里关掉；只剩一个时页签栏就只一项。
    function healthItemTierHTML(entries, groups) {
      const tabs = [];
      if (HEALTH_OPTS.items) tabs.push({ key: 'items', label: t('healthPerItem'), count: t('healthPerItemTotal').replace('{n}', String(entries.length)), tip: null });
      if (HEALTH_OPTS.itemsPlatform) tabs.push({ key: 'items2', label: t('healthPerItem2'), count: t('healthPerItem2Total').replace('{n}', String((groups || []).length)), tip: t('healthPerItem2Tip') });
      // 选项变了（某个列表被关掉）时，当前页签可能已不存在：回落到第一个可用的
      if (!tabs.some(function (x) { return x.key === HEALTH_ITEM_TAB; })) HEALTH_ITEM_TAB = tabs.length ? tabs[0].key : 'items';
      return '<div class="ho-tabs ho-tabs-sub" role="tablist">' + tabs.map(function (x) {
        return healthTabButton(x.key, x.label, x.count, x.key === HEALTH_ITEM_TAB, 2, x.tip);
      }).join('') + '</div>';
    }
    // 上下两层之间的拖动分隔：0 = 自动高度（上层按内容），>0 = 用户拖定的上层高度（px）。
    let HEALTH_SPLIT_H = 0;
    // 窗口宽度（右边缘可拖动）：0 = 跟着样式表的默认宽度（1260px 上限），>0 = 用户拖定的宽度（px）。
    // 拖宽后图表区改为自适应列数（.ho-wide），让 5 张图表卡能同排完整显示。
    // **不缓存**：不写 localStorage（也不读回），每次打开统计结果面板都回默认尺寸。
    let HEALTH_WIN_W = 0;
    const HEALTH_WIN_MIN = 520;
    // 窗口高度（下边缘可拖动）：0 = 样式表默认（92vh 上限），>0 = 用户拖定的高度（px）。
    // 拖高后图表区不再自己限高（.ho-tall），6 张图表卡与卡内条形列表一次摊开。同样不缓存。
    let HEALTH_WIN_H = 0;
    const HEALTH_WIN_MIN_H = 320;

    /* ---------- 统计选项：统计方式 + 结果布局（持久化到 localStorage） ---------- */
    // 统计方式：
    //   fields（默认）= 逐字段统计，通过率 = 通过字段 / 字段总数（与字段表 / 侧栏卡片同口径）；
    //   items         = 逐 item 统计，一个 item 只算一次，含任一失败字段即算该 item 失败；
    //   platforms     = 按平台 Trade ID 统计，同一 platformOriTradeId 的多个 item 合成一个统计单元，
    //                   组内任一 item 任一字段失败即该组失败（与「Item 详细列表 2」同口径）。
    // 结果布局：摘要卡片 / 6 张图表（可逐张关）/ 错误·警告分布 / Item 详细列表；默认全开。
    // 过滤器：健康总览筛选行的六个下拉是否显示（默认只给「报告日期 / 报告渠道 / 平台」，
    // 来源渠道 / 产品分类 / 产品按需开启）；未启用的筛选项既不显示，也不参与统计（按「全部」处理）。
    // 筛选行顺序：报告日期 → 报告渠道 → 来源渠道 → 平台 → 产品分类 → 产品。
    // 以上默认值可由 config.json 的 healthOptions 覆盖（仓库里的四个配置均显式写明），
    // localStorage 里的用户选择仍然优先。
    const HEALTH_OPT_KEY = 'reportValidationHealthOpts.v1';
    const HEALTH_CHARTS = ['overall', 'channel', 'failDist', 'productCat', 'product', 'platform'];
    const HEALTH_FILTER_KEYS = ['date', 'channel', 'source', 'platform', 'category', 'product'];
    const HEALTH_OPT_DEFAULT = {
      mode: 'fields',
      cards: true,
      charts: { overall: true, channel: true, failDist: true, productCat: true, product: true, platform: true },
      dist: true,
      items: true,
      // 「Item 详细列表（平台）」：按平台 Trade ID 合并统计（同一平台 Trade ID 的多个 item 算一行）。
      // 键名用 itemsPlatform（与界面文案一致）；运行期内部标识（页签 / 分页 / 排序键）仍是 'items2'。
      itemsPlatform: true,
      filters: { date: true, channel: true, source: false, platform: true, category: false, product: false },
      // 统计选项窗口里哪些项**对用户可见（可改）**：结构与上面完全对应，省略 = 全部可见。
      // 隐藏的项仍按配置值生效（相当于管理员锁定），整组都没可见项时整组（含标题）不渲染。
      show: {
        mode: true,
        cards: true,
        charts: { overall: true, channel: true, failDist: true, productCat: true, product: true, platform: true },
        dist: true,
        items: true,
        itemsPlatform: true,
        filters: { date: true, channel: true, source: true, platform: true, category: true, product: true },
      }
    };
    // config.json 里的默认统计选项（未配置时为 null → 用内置默认值）
    let HEALTH_CFG_OPTS = null;
    function healthOptsDefault() {
      const d = HEALTH_OPT_DEFAULT;
      return {
        mode: d.mode, cards: d.cards,
        charts: Object.assign({}, d.charts),
        dist: d.dist, items: d.items, itemsPlatform: d.itemsPlatform,
        filters: Object.assign({}, d.filters),
        show: {
          mode: d.show.mode, cards: d.show.cards,
          charts: Object.assign({}, d.show.charts),
          dist: d.show.dist, items: d.show.items, itemsPlatform: d.show.itemsPlatform,
          filters: Object.assign({}, d.show.filters),
        },
      };
    }
    // 把一份（可能不完整的）选项合并进 base：只认已知键与布尔值，认不出的忽略。
    // 配置与 localStorage 同用这一份解析，避免两处规则各写一遍而慢慢走偏。
    function normalizeHealthOpts(raw, base) {
      const o = base || healthOptsDefault();
      if (!raw || typeof raw !== 'object') return o;
      // base（= 配置口径）的原值快照：show=false 的项合并完要锁回这里
      const lock = {
        mode: o.mode, cards: o.cards, dist: o.dist, items: o.items, itemsPlatform: o.itemsPlatform,
        charts: Object.assign({}, o.charts), filters: Object.assign({}, o.filters),
        show: {
          mode: o.show.mode, cards: o.show.cards, dist: o.show.dist,
          items: o.show.items, itemsPlatform: o.show.itemsPlatform,
          charts: Object.assign({}, o.show.charts), filters: Object.assign({}, o.show.filters),
        },
      };
      if (raw.mode === 'fields' || raw.mode === 'items' || raw.mode === 'platforms') o.mode = raw.mode;
      ['cards', 'dist', 'items', 'itemsPlatform'].forEach(function (k) { if (typeof raw[k] === 'boolean') o[k] = raw[k]; });
      // 兼容旧键名 items2（改名前的 localStorage / 配置）：新键缺省时才回退，不覆盖新值。
      if (typeof raw.itemsPlatform !== 'boolean' && typeof raw.items2 === 'boolean') o.itemsPlatform = raw.items2;
      if (raw.charts && typeof raw.charts === 'object') {
        HEALTH_CHARTS.forEach(function (k) { if (typeof raw.charts[k] === 'boolean') o.charts[k] = raw.charts[k]; });
      }
      if (raw.filters && typeof raw.filters === 'object') {
        HEALTH_FILTER_KEYS.forEach(function (k) { if (typeof raw.filters[k] === 'boolean') o.filters[k] = raw.filters[k]; });
      }
      // show 与上面的结构完全对应：同样只认布尔值
      const sh = (raw.show && typeof raw.show === 'object') ? raw.show : null;
      if (sh) {
        ['mode', 'cards', 'dist', 'items', 'itemsPlatform'].forEach(function (k) { if (typeof sh[k] === 'boolean') o.show[k] = sh[k]; });
        if (typeof sh.itemsPlatform !== 'boolean' && typeof sh.items2 === 'boolean') o.show.itemsPlatform = sh.items2;
        if (sh.charts && typeof sh.charts === 'object') {
          HEALTH_CHARTS.forEach(function (k) { if (typeof sh.charts[k] === 'boolean') o.show.charts[k] = sh.charts[k]; });
        }
        if (sh.filters && typeof sh.filters === 'object') {
          HEALTH_FILTER_KEYS.forEach(function (k) { if (typeof sh.filters[k] === 'boolean') o.show.filters[k] = sh.filters[k]; });
        }
      }
      // 配置里被隐藏（show=false）的项 = 部署时锁死的：用户既看不到，本地偏好也改不动，
      // 值一律锁回配置值。这样「在 dev 点过应用」的浏览器切到 prod 也不会把 prod
      // 收起来的摘要卡 / 分布再翻出来（多批次统计走的是同一份 HEALTH_OPTS）。
      if (lock.show.mode === false) o.mode = lock.mode;
      ['cards', 'dist', 'items', 'itemsPlatform'].forEach(function (k) {
        if (lock.show[k] === false) o[k] = lock[k];
      });
      HEALTH_CHARTS.forEach(function (k) { if (lock.show.charts[k] === false) o.charts[k] = lock.charts[k]; });
      HEALTH_FILTER_KEYS.forEach(function (k) { if (lock.show.filters[k] === false) o.filters[k] = lock.filters[k]; });
      return o;
    }
    function loadHealthOpts() {
      // 基础 = 配置默认值；localStorage 叠加在上面（用户最后一次「应用」的选择优先）。
      const base = healthOptsConfigDefault();
      let raw = null;
      try { raw = JSON.parse(localStorage.getItem(storageKey(HEALTH_OPT_KEY)) || 'null'); } catch (e) { raw = null; }
      // show（哪些项对用户可见 / 管理员锁定）永远是配置决定的：旧版本把 show 也存进了偏好，
      // 读的时候一律丢掉——否则在 dev 点过一次「应用」后切到 prod，会把 prod 的显隐设置覆盖掉。
      if (raw && typeof raw === 'object' && raw.show !== undefined) { raw = Object.assign({}, raw); delete raw.show; }
      return normalizeHealthOpts(raw, base);
    }
    // 「配置里的默认选项」= 内置默认值叠加 config.json 的 healthOptions（恢复默认也用它）。
    function healthOptsConfigDefault() { return normalizeHealthOpts(HEALTH_CFG_OPTS, healthOptsDefault()); }
    let HEALTH_OPTS = loadHealthOpts();
    // 写进 localStorage 的只是「用户自己能改的选项」：show 来自配置，不落盘
    function healthOptsPrefValue(o) {
      const v = Object.assign({}, o || HEALTH_OPTS);
      delete v.show;
      return v;
    }
    function saveHealthOpts() {
      try {
        localStorage.setItem(storageKey(HEALTH_OPT_KEY), JSON.stringify(healthOptsPrefValue(HEALTH_OPTS)));
        // 多批次作用域里落盘的是「有效选项」（明细列表被强制关掉）：改存单批次口径，
        // 否则单批次健康总览下次打开会发现自己的明细列表被莫名关上了。
        if (HEALTH_OPTS_MULTI && HEALTH_OPTS_SOLO) {
          const solo = Object.assign({}, HEALTH_OPTS_SOLO, {
            mode: multiSoloMode(HEALTH_OPTS_SOLO.mode, HEALTH_OPTS.mode),
            cards: HEALTH_OPTS.cards, charts: HEALTH_OPTS.charts, dist: HEALTH_OPTS.dist, filters: HEALTH_OPTS.filters,
          });
          localStorage.setItem(storageKey(HEALTH_OPT_KEY), JSON.stringify(healthOptsPrefValue(solo)));
        }
      } catch (e) {}
    }
    // 当前统计口径：fields = 字段级，items = item 级，platforms = 平台 Trade ID 组级
    // （多批次作用域下 HEALTH_OPTS 已被换成「有效选项」：只有 items / platforms）
    function healthItemMode() { return HEALTH_OPTS.mode === 'items'; }
    function healthPlatformMode() { return HEALTH_OPTS.mode === 'platforms'; }
    // 需要 perItem（逐 item 的 failed/total）的口径：item 级与平台组级都靠它汇总
    function healthPerItemMode() { return healthItemMode() || healthPlatformMode(); }
    function healthChartOn(key) { return !!HEALTH_OPTS.charts[key]; }
    // 筛选行某个下拉是否启用（缺省启用；只有显式 false 才隐藏）
    function healthFilterOn(k) { return !HEALTH_OPTS.filters || HEALTH_OPTS.filters[k] !== false; }
    // 关掉的过滤器把值归「全部」：否则会出现「看不见某个下拉，统计却仍被它筛着」的鬼状态。
    function resetHealthFilterState(k) {
      if (k === 'date') HEALTH_DATE = 'ALL';
      else healthMultiSet(k, []); // channel / source / platform / category / product
    }
    // **按需计算**：统计前先看哪些统计项开着，未开启的不算。
    //   fields : 摘要卡 / 任一图表要看总体与分维度通过率（按 item 统计时改为读 perItem）
    //   perItem: Item 明细表（含按平台 Trade ID 合并的「Item 详细列表 2」）、按 item 统计
    //   counts : 摘要卡里的警告 / 错误条数
    //   agg    : 错误/警告分布页签（按「类型 × 渠道」聚合，消息多时最贵）
    // 都关掉时只保留 unloaded 计数（一句话；用于「数据没加载全」的提示）。
    function healthComputePlan() {
      const itemMode = healthPerItemMode();
      const chartAny = HEALTH_CHARTS.some(healthChartOn);
      const aggOn = !!(APP_FEATURES.healthDist && HEALTH_OPTS.dist);
      return {
        fields: !itemMode && (HEALTH_OPTS.cards || chartAny),
        perItem: !!(HEALTH_OPTS.items || HEALTH_OPTS.itemsPlatform || itemMode),
        counts: !!HEALTH_OPTS.cards,
        agg: aggOn,
      };
    }
    function healthPlanSig(plan) {
      const p = plan || healthComputePlan();
      return [p.fields ? 'f' : '-', p.perItem ? 'i' : '-', p.counts ? 'c' : '-', p.agg ? 'a' : '-'].join('');
    }
    // 结果布局至少选两项：只留一项时页面等于「只看一个图」，既没意义也容易让人以为数据丢了。
    const HEALTH_LAYOUT_MIN = 2;
    function healthLayoutCount(opts) {
      const o = opts || HEALTH_OPTS;
      // 多批次（作用域内或从多批次面板打开）：两个 Item 明细列表选项不渲染 → 不计数
      const multiForm = healthFormMulti();
      let n = o.cards ? 1 : 0;
      HEALTH_CHARTS.forEach(function (k) { if (o.charts[k]) n++; });
      if (o.dist) n++;
      if (!multiForm) { if (o.items) n++; if (o.itemsPlatform) n++; }
      return n;
    }

    /* ---------- 统计选项的「可见性」（config.json 的 healthOptions.show） ----------
     * 结构与选项本身完全对应，省略即全部可见。隐藏的项：
     *   - 不渲染在窗口里（用户改不了，但仍按配置值生效 —— 相当于管理员锁定）；
     *   - 整组都没有可见项时，整组连同标题一起不渲染（不留下一个空标题）。 */
    function healthOptShown(o, k) {
      const s = (o && o.show) || HEALTH_OPT_DEFAULT.show;
      return s[k] !== false;
    }
    function healthChartShown(o, k) {
      const s = (o && o.show) || HEALTH_OPT_DEFAULT.show;
      return !s.charts || s.charts[k] !== false;
    }
    function healthFilterShown(o, k) {
      const s = (o && o.show) || HEALTH_OPT_DEFAULT.show;
      return !s.filters || s.filters[k] !== false;
    }
    // 三块分区各自是否有可见项（决定整段渲染 / 按钮是否存在）
    function healthOptsShowStatMode(o) { return healthOptShown(o, 'mode'); }
    function healthOptsShowFilters(o) { return HEALTH_FILTER_KEYS.some(function (k) { return healthFilterShown(o, k); }); }
    // 结果布局的三个子组：摘要（卡片）/ 图表（除 failDist）/ 明细（Item 列表 + 失败分布 + 分布表）
    function healthOptsShowSummary(o) { return healthOptShown(o, 'cards'); }
    function healthOptsShowCharts(o) {
      return HEALTH_CHARTS.some(function (k) { return k !== 'failDist' && healthChartShown(o, k); });
    }
    function healthOptsShowDetail(o) {
      return healthOptShown(o, 'items') || healthOptShown(o, 'itemsPlatform') || healthOptShown(o, 'dist') || healthChartShown(o, 'failDist');
    }
    function healthOptsShowLayout(o) {
      return healthOptsShowSummary(o) || healthOptsShowCharts(o) || healthOptsShowDetail(o);
    }
    // 整窗一个可见项都没有时，筛选行上的「统计选项」按钮也不显示（点开只会是一张空表单）。
    function healthOptsAnyVisible(o) {
      return healthOptsShowStatMode(o) || healthOptsShowFilters(o) || healthOptsShowLayout(o);
    }
    // 可见项不足 2 个时，下限跟着降（否则管理员缩小了选项集，用户永远点不了「应用」）。
    function healthLayoutMinFor(o) {
      let visible = 0;
      if (healthOptsShowSummary(o)) visible++;
      HEALTH_CHARTS.forEach(function (k) { if (healthChartShown(o, k)) visible++; });
      if (healthOptShown(o, 'dist')) visible++;
      // 多批次（作用域内或从多批次面板打开）不提供两个 Item 明细列表（表单里也不渲染）→ 不计入下限
      if (!healthFormMulti()) {
        if (healthOptShown(o, 'items')) visible++;
        if (healthOptShown(o, 'itemsPlatform')) visible++;
      }
      return Math.min(HEALTH_LAYOUT_MIN, visible);
    }

    // 「按 Item Id(平台) 统计」旁的提醒图标：hover / 点击 / 键盘聚焦都能看到同一段说明
    // （文案在 healthModePlatformsWarn；图标本身不选单选项，点击只开关提示）
    function healthPlatformWarnHTML() {
      const msg = t('healthModePlatformsWarn');
      return '<span class="ho-warn" data-ho-warn="platforms" role="button" tabindex="0" aria-label="' + esc(msg) + '">⚠' +
        '<span class="ho-warn-tip" role="tooltip">' + esc(msg) + '</span></span>';
    }

    // 「统计选项」表单（独立设置窗口的内容）：按类别组织 ——
    //   统计方式（fields / item）+ 结果布局（摘要 / 图表 / 明细）。
    // 勾选状态全部从传入的 opts（草稿）渲染：窗口里改的只是草稿，点「应用」才写回并重算。
    function healthOptsFormHTML(opts) {
      const o = opts || HEALTH_OPTS;
      // 多批次口径：没有「按字段统计」单选，也没有两个 Item 明细列表勾选（多批次不提供明细列表）；
      // 单批次的 fields 口径在多批次看来就是 items（单选因此勾在 items 上，不动 o.mode）。
      const multiForm = healthFormMulti();
      const chartOpt = function (key, label) {
        if (!healthChartShown(o, key)) return '';
        return '<label class="ho-opt"><input type="checkbox" data-hochart="' + key + '"' + (o.charts[key] ? ' checked' : '') + '> ' + esc(label) + '</label>';
      };
      const boxOpt = function (key, label) {
        if (!healthOptShown(o, key)) return '';
        return '<label class="ho-opt"><input type="checkbox" data-hoopt="' + key + '"' + (o[key] ? ' checked' : '') + '> ' + esc(label) + '</label>';
      };
      // 过滤器开关：决定筛选行显示哪几个下拉（不启用 = 不显示，也不参与统计）
      const filterOpt = function (key, label) {
        if (!healthFilterShown(o, key)) return '';
        return '<label class="ho-opt"><input type="checkbox" data-hofilter="' + key + '"' + (o.filters[key] ? ' checked' : '') + '> ' + esc(label) + '</label>';
      };
      // 子组：一项可见的都没有就整块不渲染（不留空标题）
      const sub = function (title, body) {
        if (!body) return '';
        return '<div class="ho-opt-sub"><div class="ho-opt-sh">' + esc(title) + '</div><div class="ho-opt-grid">' + body + '</div></div>';
      };
      let html = '<div class="ho-opts-form">' +
        // 缓存提示：做成标题下方一行安静的信息（ⓘ + 弱化色），不抢表单内容
        '<div class="ho-opts-note"><span class="ho-opts-note-ico" aria-hidden="true">ⓘ</span><span>' + esc(t('healthOptsCacheNote')) + '</span></div>';
      // 统计方式（整组）：没有可见项就不渲染这一节
      if (healthOptsShowStatMode(o)) {
        html += '<section class="ho-opt-sec">' +
            '<h4>' + esc(t('healthStatMode')) + '</h4>' +
            '<div class="ho-opt-grid">' +
              (multiForm ? '' : '<label class="ho-opt"><input type="radio" name="healthStatMode" value="fields"' + (o.mode === 'fields' ? ' checked' : '') + '> ' + esc(t('healthModeFields')) + '</label>') +
              '<label class="ho-opt"><input type="radio" name="healthStatMode" value="items"' + ((o.mode === 'items' || (multiForm && o.mode === 'fields')) ? ' checked' : '') + '> ' + esc(t('healthModeItems')) + '</label>' +
              '<label class="ho-opt"><input type="radio" name="healthStatMode" value="platforms"' + (o.mode === 'platforms' ? ' checked' : '') + '> ' + esc(t('healthModePlatforms')) + healthPlatformWarnHTML() + '</label>' +
            '</div>' +
          '</section>';
      }
      // 过滤器（整组）：健康总览筛选行要显示哪几个下拉（不启用 = 不显示，也不参与统计）
      if (healthOptsShowFilters(o)) {
        html += '<section class="ho-opt-sec">' +
            '<h4>' + esc(t('healthOptsFilters')) + '</h4>' +
            '<div class="ho-opt-grid">' +
              filterOpt('date', t('sidebarReportDate')) +
              filterOpt('channel', t('colChannel')) +
              filterOpt('source', t('colSource')) +
              filterOpt('platform', t('sidebarPlatform')) +
              filterOpt('category', t('healthProductCategory')) +
              filterOpt('product', t('sidebarProduct')) +
            '</div>' +
          '</section>';
      }
      // 结果布局（整组 + 摘要 / 图表 / 明细三个子组），同样逐层判可见
      if (healthOptsShowLayout(o)) {
        html += '<section class="ho-opt-sec">' +
            '<h4>' + esc(t('healthLayout')) + '</h4>' +
            sub(t('healthOptCatOverview'), boxOpt('cards', t('healthLayoutCards'))) +
            sub(t('healthOptCatCharts'),
              chartOpt('overall', t('chartOverall')) +
              chartOpt('channel', t('chartChannelRate')) +
              chartOpt('productCat', t('chartProductCatRate')) +
              chartOpt('product', t('chartProductRate')) +
              chartOpt('platform', t('chartPlatformRate'))) +
            // 明细：Item 列表在最前（最常用），再是失败分布（图）与错误·警告分布（表）
            sub(t('healthOptCatDetail'),
              (multiForm ? '' : boxOpt('items', t('healthPerItem')) + boxOpt('itemsPlatform', t('healthPerItem2'))) +
              chartOpt('failDist', t('chartFailDist')) +
              boxOpt('dist', warningsEnabled() ? t('healthLayoutDist') : t('healthTabErrors'))) +
          '</section>';
      }
      return html + '</div>';
    }

    // 统计选项：独立设置窗口（模态）。窗口里的勾选只改**草稿**，
    // 点「应用」才写回 HEALTH_OPTS + 存盘 + 重算；用 ✕ / 遮罩关闭等于放弃改动。
    function openHealthOptions() {
      // 从多批次面板打开（arguments[0] === 'multi'）：表单按多批次口径渲染（无「按字段统计」、
      // 无 Item 明细列表）；在健康总览里打开时由 HEALTH_OPTS_MULTI 接管。
      MULTI_OPTS_FORM = HEALTH_OPTS_MULTI || arguments[0] === 'multi';
      const draft = JSON.parse(JSON.stringify(HEALTH_OPTS));
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop ho-opts-backdrop';
      backdrop.innerHTML =
        '<div class="modal modal-opts" role="dialog" aria-modal="true" aria-label="' + esc(t('healthOptionsTitle')) + '">' +
          '<div class="modal-head"><h3>' + esc(t('healthOptionsTitle')) + '</h3>' +
            '<button class="modal-close" aria-label="' + esc(t('closeLabel')) + '">✕</button></div>' +
          '<div class="modal-body">' + healthOptsFormHTML(draft) + '</div>' +
          '<div class="modal-foot">' +
            '<span class="ho-opt-warn" hidden>' + esc(t('healthOptsMinTwo')) + '</span>' +
            '<button class="tool-btn" data-opts-reset>' + esc(t('healthOptsReset')) + '</button>' +
            '<button class="tool-btn primary" data-opts-apply>' + esc(t('healthOptsApply')) + '</button>' +
          '</div>' +
        '</div>';
      const close = function () { backdrop.remove(); MULTI_OPTS_FORM = false; };
      // ESC 也关得了统计选项（顶层弹窗自己收尾，见全局 keydown 里的 __escClose）
      backdrop.__escClose = close;
      // 少于两项布局时：应用按钮置灰 + 就地提示（改一次勾选就刷新，不用等提交）。
      // 下限随「可见项」收缩：管理员把可选项缩到 1 个时，用户仍能应用。
      const syncApplyState = function () {
        const ok = healthLayoutCount(draft) >= healthLayoutMinFor(draft);
        const btn = backdrop.querySelector('[data-opts-apply]');
        const warn = backdrop.querySelector('.ho-opt-warn');
        if (btn) btn.disabled = !ok;
        if (warn) warn.hidden = ok;
      };
      const rerenderForm = function () {
        const body = backdrop.querySelector('.modal-body');
        if (body) body.innerHTML = healthOptsFormHTML(draft);
        syncApplyState();
      };
      backdrop.addEventListener('click', function (e) {
        // ✕ / 点遮罩 = 放弃改动（不应用）
        if (e.target === backdrop || e.target.closest('.modal-close')) { close(); return; }
        // ⚠️ 提醒图标：只开关提示（不连带选中那个单选项）
        const warnIco = e.target.closest('[data-ho-warn]');
        if (warnIco) { e.preventDefault(); e.stopPropagation(); warnIco.classList.toggle('on'); return; }
        if (e.target.closest('[data-opts-reset]')) {
          // 恢复默认也只改草稿，仍需点「应用」才生效；默认值来自 config.json 的 healthOptions。
          Object.assign(draft, healthOptsConfigDefault());
          rerenderForm();
          return;
        }
        if (e.target.closest('[data-opts-apply]')) {
          if (healthLayoutCount(draft) < healthLayoutMinFor(draft)) return; // 理论上按钮已置灰，双保险
          HEALTH_OPTS = draft;
          // 被关掉的过滤器立即归「全部」：否则会出现「下拉看不见、统计却被它筛着」的鬼状态。
          HEALTH_FILTER_KEYS.forEach(function (k) { if (!draft.filters[k]) resetHealthFilterState(k); });
          saveHealthOpts();
          close();
          // 启用项变了：筛选行要重建（增/删下拉），再按新筛选重新统计。
          refreshHealthFiltersBar();
          refreshHealthWinTitle(); // 统计维度可能变了：标题后缀跟着换
          // 选项决定「算哪些统计项」（healthComputePlan）与「用哪些筛选」，所以一律重新统计：
          // 关掉又打开图表时，旧缓存里没有那部分数据，不能只重绘。
          // 从多批次面板打开（健康总览并未打开）时不能跑健康统计，只刷新多批次面板。
          if (document.getElementById('healthBody')) renderHealthBody(HEALTH_DATE, HEALTH_CHANNEL);
          else if (typeof MULTI_OPTS_AFTER === 'function') { const fn = MULTI_OPTS_AFTER; MULTI_OPTS_AFTER = null; fn(); }
        }
      });
      backdrop.addEventListener('change', function (e) {
        applyHealthOptsChange(draft, e.target);
        syncApplyState();
      });
      document.body.appendChild(backdrop);
      syncApplyState();
    }

    // 把一次选项改动写进目标对象（草稿）：不存盘、不重绘，等「应用」。
    function applyHealthOptsChange(opts, el) {
      if (!opts || !el) return false;
      if (el.name === 'healthStatMode') {
        opts.mode = el.value === 'items' ? 'items' : (el.value === 'platforms' ? 'platforms' : 'fields');
      } else if (el.hasAttribute('data-hoopt')) {
        opts[el.getAttribute('data-hoopt')] = !!el.checked;
      } else if (el.hasAttribute('data-hochart')) {
        opts.charts[el.getAttribute('data-hochart')] = !!el.checked;
      } else if (el.hasAttribute('data-hofilter')) {
        const k = el.getAttribute('data-hofilter');
        if (HEALTH_FILTER_KEYS.indexOf(k) !== -1) opts.filters[k] = !!el.checked;
      } else {
        return false;
      }
      return true;
    }

    function renderHealthPerItem(h, entries) {
      // 过滤 / 排序逻辑在 healthPerItemEntries()（页签计数与表格共用）。
      const list = entries || healthPerItemEntries(h);
      const pages = Math.max(1, Math.ceil(list.length / HEALTH_PERITEM_PAGE_SIZE));
      if (HEALTH_PAGE.peritem > pages) HEALTH_PAGE.peritem = pages;
      const start = (HEALTH_PAGE.peritem - 1) * HEALTH_PERITEM_PAGE_SIZE;
      const pageRows = list.slice(start, start + HEALTH_PERITEM_PAGE_SIZE);
      // 页签名已经写明「Item 详细列表（共 N 个）」，面板里不再重复一次标题，只留搜索框。
      let html = '<div class="hp-head">' +
        '<input type="search" class="hp-search" id="healthItemSearch" value="' + esc(HEALTH_ITEM_SEARCH) + '"' +
        ' placeholder="' + esc(t('healthItemSearch')) + '" aria-label="' + esc(t('healthItemSearch')) + '">' +
        '</div>';
      // **表格式**统计结果：Item | 字段总数 | 通过字段数 | 失败字段数 | 通过率(两位小数) | 分布 | 详情
      // 表头可排序（点击切换升/降序，只重绘不重算）；「分布」「详情」不参与排序。
      const sort = HEALTH_SORT.peritem;
      const th = function (label, cls, key) {
        const c = 'hp-sortable' + (cls ? ' ' + cls : '') + (sort.key === key ? ' sorted' : '');
        if (!key) return '<th' + (cls ? ' class="' + cls + '"' : '') + '>' + esc(label) + '</th>';
        return '<th class="health-sortable ' + c + '" data-kind="peritem" data-sort="' + key + '">' + esc(label) +
          ' <span class="sort-arrow">' + healthSortArrow(sort, key) + '</span></th>';
      };
      const rows = pageRows.map(function (p) {
        const passedN = p.total - p.failed;
        const passPct = p.total ? (passedN / p.total) * 100 : 0;
        const failPct = p.total ? (p.failed / p.total) * 100 : 0;
        const tip = t('passed') + ' ' + passedN + ' / ' + t('failed') + ' ' + p.failed +
          ' / ' + t('fieldsTotal') + ' ' + p.total + ' · ' + t('passRate') + ' ' + rateText2(passedN, p.total);
        return '<tr class="hp-item-row" title="' + esc(tip) + '">' +
          '<td class="hp-item-id mono">' + esc(p.id) + '</td>' +
          // 字段总数 / 通过字段数 / 失败字段数 / 通过率 四列统一用中性色，红绿只留给「分布」堆叠条
          '<td class="hp-num mono">' + p.total + '</td>' +
          '<td class="hp-num mono">' + passedN + '</td>' +
          '<td class="hp-num mono">' + p.failed + '</td>' +
          '<td class="hp-item-pct">' + rateText2(passedN, p.total) + '</td>' +
          // 堆叠条只有「通过（绿）+ 失败（红）」两段：item 结果只有 PASSED / 非 PASSED，没有「警告」类型。
          '<td class="hp-dist"><span class="hp-stack" aria-hidden="true">' +
            '<i class="hp-seg pass" style="width:' + passPct + '%"></i>' +
            '<i class="hp-seg fail" style="width:' + failPct + '%"></i>' +
          '</span></td>' +
          '<td class="hp-act"><button class="hp-item-open" type="button" data-health-open="' + esc(p.id) + '" title="' + esc(t('healthItemOpenTip')) + '">' +
            esc(t('healthItemDetail')) + ' <span aria-hidden="true">›</span></button></td>' +
          '</tr>';
      }).join('');
      const range = list.length
        ? '<div class="hp-item-meta">' + (start + 1) + '–' + (start + pageRows.length) + ' / ' + list.length + '</div>'
        : '';
      html += '<div class="hp-table-wrap">' +
        '<table class="hp-table"><thead><tr>' +
          th(t('colItemId'), 'hp-col-id', 'id') +
          th(t('fieldsTotal'), 'hp-col-num', 'total') +
          th(t('healthColPassFields'), 'hp-col-num', 'passed') +
          th(t('healthColFailFields'), 'hp-col-num', 'failed') +
          th(t('passRate'), 'hp-col-rate', 'rate') +
          th(t('healthColDist'), 'hp-col-dist') + th('', 'hp-col-act') +
        '</tr></thead><tbody>' +
        (rows || '<tr><td colspan="7" class="empty">' + esc(t('healthItemNoMatch')) + '</td></tr>') +
        '</tbody></table></div>' +
        range +
        healthPagerHTML('peritem', pages, HEALTH_PAGE.peritem);
      return html;
    }
    /* ---------- 「Item 详细列表 2」：按平台 Trade ID 合并统计 ----------
     * 同一平台 Trade ID（item.platformOriTradeId）下的多个 item 合成一行：字段数 / 通过字段数 / 失败字段数
     * 直接相加，通过率按合计算；另有「Item 数」与**组级**的「通过 / 失败」（组内任一字段失败即整组失败）。
     * 没有平台 Trade ID 的 item 自成一组（用自身 item id 当键），不会把不相关的 item 乱归并。
     * 分组逻辑在 core.js 的 healthGroupsPure()（纯函数、可单测）。 */
    function healthItem2Entries(h) {
      const q = HEALTH_ITEM2_SEARCH.trim().toLowerCase();
      let list = healthGroupsPure(h.perItem);
      if (q) {
        list = list.filter(function (g) {
          if (g.id.toLowerCase().indexOf(q) !== -1) return true;
          return g.ids.some(function (id) { return id.toLowerCase().indexOf(q) !== -1; });
        });
      }
      return sortHealthItemRows(list, HEALTH_SORT.items2);
    }
    function renderHealthPerItem2(h, groups) {
      const list = groups || healthItem2Entries(h);
      const pages = Math.max(1, Math.ceil(list.length / HEALTH_PERITEM_PAGE_SIZE));
      if (HEALTH_PAGE.items2 > pages) HEALTH_PAGE.items2 = pages;
      const start = (HEALTH_PAGE.items2 - 1) * HEALTH_PERITEM_PAGE_SIZE;
      const pageRows = list.slice(start, start + HEALTH_PERITEM_PAGE_SIZE);
      let html = '<div class="hp-head">' +
        '<input type="search" class="hp-search" id="healthItem2Search" value="' + esc(HEALTH_ITEM2_SEARCH) + '"' +
        ' placeholder="' + esc(t('healthItem2Search')) + '" aria-label="' + esc(t('healthItem2Search')) + '">' +
        '</div>';
      // 表头可排序（平台 Trade ID 与各数值列；「分布」不参与排序）。tip 用于解释组级与字段级列的区别。
      const sort = HEALTH_SORT.items2;
      const th = function (label, cls, key, tip) {
        const tipAttr = tip ? ' title="' + esc(tip) + '"' : '';
        if (!key) return '<th' + (cls ? ' class="' + cls + '"' : '') + tipAttr + '>' + esc(label) + '</th>';
        const c = 'hp-sortable' + (cls ? ' ' + cls : '') + (sort.key === key ? ' sorted' : '');
        return '<th class="health-sortable ' + c + '" data-kind="items2" data-sort="' + key + '"' + tipAttr + '>' + esc(label) +
          ' <span class="sort-arrow">' + healthSortArrow(sort, key) + '</span></th>';
      };
      const rows = pageRows.map(function (g) {
        const passPct = g.total ? (g.passed / g.total) * 100 : 0;
        const failPct = g.total ? (g.failed / g.total) * 100 : 0;
        // 组内 item 悬停可看（最多 20 个）：合并后仍能看到这一行是哪些 item 加出来的
        const tip = g.ids.join('  ');
        return '<tr class="hp-item-row" title="' + esc(tip) + '">' +
          '<td class="hp-item-id mono">' + esc(g.id) + '</td>' +
          '<td class="hp-num mono">' + g.items + '</td>' +
          // 组级通过 / 失败：组内任一 item 任一字段失败即该组失败（与「按平台 TradeId 统计」同口径）
          '<td class="hp-num mono">' + g.passItems + '</td>' +
          '<td class="hp-num mono">' + g.failItems + '</td>' +
          // 字段级：组内相加，与「字段总数 / 通过字段数 / 失败字段数」自洽
          '<td class="hp-num mono">' + g.total + '</td>' +
          '<td class="hp-num mono">' + g.passed + '</td>' +
          '<td class="hp-num mono">' + g.failed + '</td>' +
          '<td class="hp-item-pct">' + rateText2(g.passed, g.total) + '</td>' +
          '<td class="hp-dist"><span class="hp-stack" aria-hidden="true">' +
            '<i class="hp-seg pass" style="width:' + passPct + '%"></i>' +
            '<i class="hp-seg fail" style="width:' + failPct + '%"></i>' +
          '</span></td>' +
          '</tr>';
      }).join('');
      const range = list.length
        ? '<div class="hp-item-meta">' + (start + 1) + '–' + (start + pageRows.length) + ' / ' + list.length + '</div>'
        : '';
      html += '<div class="hp-table-wrap">' +
        '<table class="hp-table"><thead><tr>' +
          th(t('healthColPlatformTrade'), 'hp-col-id', 'id') + th(t('healthColItems'), 'hp-col-num', 'items') +
          // 组级两列用悬停提示说清“任一项失败即整组失败”；字段级三列名字带「字段数」以免与组级混淆
          th(t('healthColPassItems'), 'hp-col-num', 'passItems', t('healthColGroupPassTip')) +
          th(t('healthColFailItems'), 'hp-col-num', 'failItems', t('healthColGroupFailTip')) +
          th(t('fieldsTotal'), 'hp-col-num', 'total') +
          th(t('healthColPassFields'), 'hp-col-num', 'passedFields') + th(t('healthColFailFields'), 'hp-col-num', 'failedFields') +
          th(t('passRate'), 'hp-col-rate', 'rate') + th(t('healthColDist'), 'hp-col-dist') +
        '</tr></thead><tbody>' +
        (rows || '<tr><td colspan="9" class="empty">' + esc(t('healthItem2NoMatch')) + '</td></tr>') +
        '</tbody></table></div>' +
        range +
        healthPagerHTML('items2', pages, HEALTH_PAGE.items2);
      return html;
    }
    /* ---------- 健康总览进度条（数据量大时显著提示运行状态） ----------     * 进度由两段合成（与真实工作量对应，而不是假动画）：
     *   ① load：多文件模式下按需拉取 item 文件（已知总数 → 真实百分比）；
     *   ② calc：Worker / 主线程分块统计（core.js computeHealthChunked 按块回报）。
     * 两段一起映射到同一条进度：load 占前 HP_LOAD_SHARE%，calc 占其后直到 HP_CALC_END%。
     * 还没拿到任何数字时用「不确定态」流动动画，避免停在 0% 看起来像卡死。 */
    const HEALTH_PROGRESS = { run: 0, phase: '', loadDone: 0, loadTotal: 0, calcDone: 0, calcTotal: 0, pct: 0, running: false };
    const HP_LOAD_SHARE = 45;
    const HP_CALC_END = 95;

    function healthProgressText() {
      const P = HEALTH_PROGRESS;
      if (P.phase === 'load' && P.loadTotal > 0) {
        return t('healthProgressLoading').replace('{done}', String(P.loadDone)).replace('{total}', String(P.loadTotal));
      }
      if (P.phase === 'calc' && P.calcTotal > 0) {
        return t('healthProgressCalculating').replace('{done}', String(P.calcDone)).replace('{total}', String(P.calcTotal));
      }
      return t('healthProgressStarting');
    }
    function healthProgressPaint() {
      const el = document.getElementById('healthProgress');
      if (!el) return;
      const bar = document.getElementById('healthProgressBar');
      const label = document.getElementById('healthProgressLabel');
      const pctEl = document.getElementById('healthProgressPct');
      if (!bar || !label || !pctEl) return;
      const pct = Math.max(0, Math.min(100, Math.round(HEALTH_PROGRESS.pct)));
      const hasNumbers = (HEALTH_PROGRESS.phase === 'load' && HEALTH_PROGRESS.loadTotal > 0)
        || (HEALTH_PROGRESS.phase === 'calc' && HEALTH_PROGRESS.calcTotal > 0);
      const indeterminate = HEALTH_PROGRESS.running && !hasNumbers;
      bar.classList.toggle('indeterminate', indeterminate);
      bar.style.width = indeterminate ? '' : pct + '%';
      pctEl.textContent = indeterminate ? '' : pct + '%';
      label.textContent = healthProgressText();
      el.setAttribute('aria-valuenow', String(pct));
      el.setAttribute('aria-valuetext', healthProgressText());
    }
    // 统计进行中：给整个弹窗打一个 busy 状态位。遮罩只盖住弹窗内容区，头部的 ✕、
    // 弹窗外的背景、ESC、Tab 都还能「绕过」它 —— 用这个状态位把它们一起挡住。
    function healthBusyMark(on) {
      const el = document.getElementById('healthProgress');
      const back = el ? el.closest('.modal-backdrop') : null;
      if (!back) return;
      if (on) back.setAttribute('data-ho-busy', '1');
      else back.removeAttribute('data-ho-busy');
      const x = back.querySelector('.modal-close');
      if (x) x.setAttribute('aria-disabled', on ? 'true' : 'false');
    }
    function healthProgressShow() {
      const el = document.getElementById('healthProgress');
      const run = ++HEALTH_PROGRESS.run;
      Object.assign(HEALTH_PROGRESS, { phase: '', loadDone: 0, loadTotal: 0, calcDone: 0, calcTotal: 0, pct: 0, running: true });
      if (!el) return run;
      el.hidden = false;
      healthBusyMark(true);
      // 遮罩是绝对定位（inset:0）：先回到顶部，否则内容滚下去时遮罩会跑到视口外。
      const body = el.parentElement;
      if (body) {
        body.classList.add('health-loading');
        if (body.scrollTop) body.scrollTop = 0;
      }
      healthProgressPaint();
      return run;
    }
    function healthProgressUpdate(p) {
      const el = document.getElementById('healthProgress');
      if (!el || el.hidden || !p) return;
      const P = HEALTH_PROGRESS;
      if (p.phase === 'load') {
        P.phase = 'load';
        P.loadDone = p.done;
        P.loadTotal = p.total;
        P.pct = p.total ? (p.done / p.total) * HP_LOAD_SHARE : 0;
      } else {
        P.phase = 'calc';
        P.calcDone = p.done;
        P.calcTotal = p.total;
        const base = P.loadTotal > 0 ? HP_LOAD_SHARE : 0;
        P.pct = p.total ? base + (p.done / p.total) * (HP_CALC_END - base) : HP_CALC_END;
      }
      healthProgressPaint();
    }
    function healthProgressFinish(run) {
      const el = document.getElementById('healthProgress');
      if (!el) return;
      HEALTH_PROGRESS.running = false;
      HEALTH_PROGRESS.pct = 100;
      healthProgressPaint();
      // 100% 留一格再收起：直接消失会让人怀疑「是不是没算完」。
      setTimeout(function () {
        if (HEALTH_PROGRESS.run !== run) return; // 已开始新一轮统计：不要把它刚点亮的进度条藏掉
        if (el.isConnected) el.hidden = true;
        const body = el.parentElement;
        if (body) body.classList.remove('health-loading');
        healthBusyMark(false);
      }, 220);
    }
    function healthProgressFail() {
      const el = document.getElementById('healthProgress');
      HEALTH_PROGRESS.running = false;
      if (el) {
        el.hidden = true;
        const body = el.parentElement;
        if (body) body.classList.remove('health-loading');
      }
      healthBusyMark(false);
    }

    // 上一次统计结果：**折叠 / 翻页 / 排序只重绘，不重算**。
    // 原实现每次点折叠或翻页都走一遍 renderHealthBody → 重新跑整批统计（上万 item 时明显卡顿），
    // 而这三类交互根本不改变数据，只是换一种呈现方式。
    let HEALTH_CACHE = null; // { key, result }

    // 通过率文案（整数关键路径 + 「有失败时不给 100%」的修正）统一在 core.js 的 rateLabel()，
    // 便于单测覆盖：字段数上千时 99.6% 会被 round 成 100%，看起来像「有 failed 却 100%」。
    const healthRateText = rateLabel;

    // 「未比较 Item」（数据里的 skippedItems）**根本不在 items 里**，一个字段都不会进入统计。
    // 不说明的话，「侧栏说未比较 3 个、健康总览里一个也看不到」会被当成统计漏算。
    // 计数是**批次级**的：skippedItems 没有报告日期 / 平台 / 产品分类信息，
    // 无法跟着过滤器变，所以不假装它变（与侧栏「未比较 Item」卡片的数字一致）。
    function healthSkippedCount() {
      return healthScopeSkipped().length;
    }

    // 缺报告日期的 item：**批次级**计数（它们只在你「全部日期」下参与统计；一旦选了具体日期就被排除）。
    // 不提示的话，日期下拉里的“全部日期（18）”与选具体日期后的数字差会对不上。
    function healthNoDateCount() {
      return healthScopeItems().filter(function (it) { return !it.reportDate; }).length;
    }

    // 维度缺失：当前作用域内缺 platform / productCategory / product 的 item 数。
    // 图表按维度值分组，空值的 item 会被静默跳过（`healthGroupStats` 里 `if (!key) return`），
    // 所以「字段总数 ≠ 各维度图之和」时必须能解释清楚。
    // **只算真正参与统计的 item**：报告渠道 / 来源渠道筛选不会收缩 h.items（它们只裁字段），
    // 把「0 字段、根本没参与」的 item 也算进「缺维度」会让提示数字偏大。
    // 没算 perItem（计划里没有它）时返回 null：无法判断参与范围，宁可不提示也不要给错数。
    function healthDimMissingCounts(h) {
      const out = { platform: 0, category: 0, product: 0 };
      if (!h || !h.items || !h.perItem || !h.perItem.length) return null;
      const live = new Set();
      h.perItem.forEach(function (p) { if (p.total > 0) live.add(p.id); });
      h.items.forEach(function (it) {
        if (!live.has(it.tradeId)) return;
        if (!it.platform) out.platform++;
        if (!it.productCategory) out.category++;
        if (!it.product) out.product++;
      });
      return out;
    }
    // 注意：这里**不再**检查「清单 summary 缺失 / 非法」。
    //   - 多文件模式的 summary 只是清单里的**预计算缓存**，仅供侧栏在 item 文件未加载前显示数字；
    //     没有 summary 的多文件批次依然是合法有效的批次（查看器会加载 item 文件按真实内容统计）。
    //   - 健康总览在统计前就会 `ensureAllLoaded()` 把 item 文件拉全，加载后的 item 没有 `summary` 字段、
    //     统计走真实数据，按旧口径会把**整批** item 都误报成「summary 缺失」。
    //   - item 文件真没加载上时，另有「未加载」提示条（`healthUnloadedWarn`，来自 core 的 `unloaded`）解释。

    // 提示条的"临时关闭"状态：只在本轮打开期间有效（关掉健康总览再打开会重新提示）。
    // 不落盘是刻意的：这类提示是"这批数据不完整"的事实，永久隐藏等于让用户永远看不见它。
    let HEALTH_NOTICE_OFF = {};
    // 本作用域内的「平台 Trade ID 属性冲突」清单（见 platformGroupConflicts）。
    // 由 renderHealthBody 在统计前算一次，重绘时直接用（换筛选 / 换选项都会重新走 render）。
    let HEALTH_CONFLICTS = [];
    // 本作用域内的「消息渠道引用错误」清单（见 messageChannelConflicts）：
    // 命中即视为数据错误，直接报错并中止统计（与统计方式无关，任何口径都不能算）。
    let HEALTH_BAD_REFS = [];
    // 本作用域内的「数据错误」清单（见 core.js healthDataConflicts）：
    //   badIds = item 没有稳定标识；badNames = 启用渠道 / 来源渠道名称为空（id 未声明）；
    //   dupIds = item id 重复（明细与按 Item Id 统计会互相矛盾）。
    // 三类都以前靠兜底（undefined 行 / 并组 / 图表跳过空维度键 / 按 id 去重少算），现在一律报错并中止统计。
    let HEALTH_DECL_ERRORS = { badIds: [], badNames: [], dupIds: [] };

    // 提示条：数据不全（miss）/ 未比较与被筛选排除（skip）/ 阻断与统计出错（err），共用一套视觉（见 index.html）。
    //   dismissKey 有值时才给 ✕：阻断与错误条关掉之后就只剩空数据，没有意义，所以不给。
    //   图标：所有提示条都带一枚 ⚠（警告类用 warn 色，错误/阻断类换成 fail 色的同一形状）。
    function healthNoticeHTML(kind, text, dismissKey) {
      if (dismissKey && HEALTH_NOTICE_OFF[dismissKey]) return '';
      const isErr = kind === 'err';
      const open = kind === 'skip' ? '<div class="health-skip">'
        : (isErr ? '<div class="health-miss health-err">' : '<div class="health-miss">');
      return open + HEALTH_NOTICE_ICON + '<span class="hn-text">' + esc(text) + '</span>' +
        (dismissKey
          ? '<button type="button" class="hn-close" data-hdismiss="' + dismissKey + '" aria-label="' + esc(t('healthNoticeClose')) + '" title="' + esc(t('healthNoticeClose')) + '">✕</button>'
          : '') +
        '</div>';
    }
    // ⚠ 用内联 SVG 而不是 emoji：形状固定、可用 currentColor 着色（错误条要红色），也不依赖系统字体。
    const HEALTH_NOTICE_ICON = '<svg class="hn-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"' +
      ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M8 2.2 14.7 13.5H1.3L8 2.2Z"/><path d="M8 6.3v3.2"/><path d="M8 11.9h.01"/></svg>';

    // 冲突提示文案：列出前 3 处（平台 Trade ID + 冲突的属性取值），其余折叠成「等 N 处」。
    // 阻断（按平台 TradeId 统计）与提示（其它口径）用两条不同的主文案。
    function healthConflictText(list) {
      const dimName = function (k) {
        // 复用筛选行已有的标签，避免同一概念出现两套译名
        return t(k === 'platform' ? 'sidebarPlatform' : (k === 'category' ? 'healthProductCategory' : 'sidebarProduct'));
      };
      const detail = list.slice(0, 3).map(function (c) {
        const dims = c.conflicts.map(function (x) { return dimName(x.key) + '=' + x.values.map(function (v) { return v === '' ? t('healthDimEmpty') : v; }).join(' / '); }).join('，');
        return c.pid + '（' + dims + '）';
      }).join('；');
      const more = list.length > 3 ? t('healthPidConflictMore').replace('{n}', String(list.length - 3)) : '';
      const key = healthPlatformMode() ? 'healthPidConflictBlocked' : 'healthPidConflictWarn';
      return t(key).replace('{n}', String(list.length)).replace('{detail}', detail + more);
    }

    // 「数据错误：消息引用了不存在的渠道」文案：列出前 3 个 item（附被引用的渠道与条数），
    // 其余折叠成「等 N 个 item」。这类消息无法归属到任何渠道，只能报错并中止统计。
    function healthBadMsgRefText(list) {
      const detail = list.slice(0, 3).map(function (c) {
        const refs = c.refs.slice(0, 3).map(function (r) { return r.channel + ' ×' + r.count; }).join('、');
        return c.id + '（' + refs + '）';
      }).join('；');
      const more = list.length > 3 ? t('healthBadMsgRefMore').replace('{n}', String(list.length - 3)) : '';
      return t('healthBadMsgRef').replace('{n}', String(list.length)).replace('{detail}', detail + more);
    }

    // 「数据错误：item 缺稳定标识 / 渠道名解析不出来」文案（两道校验可能同时命中，拼成一段）。
    // 与消息渠道引用错误一样：**不带 ✕**，且统计直接中止 —— 这些数据没法算出自洽的数字。
    function healthDeclErrorText(c) {
      const parts = [];
      if (c.badIds && c.badIds.length) {
        const detail = c.badIds.slice(0, 3).map(function (x) {
          return '#' + (x.index + 1) + (x.pid ? '（' + t('sidebarPlatform') + ': ' + x.pid + '）' : '');
        }).join('；');
        const more = c.badIds.length > 3 ? t('healthBadMsgRefMore').replace('{n}', String(c.badIds.length - 3)) : '';
        parts.push(t('healthBadItemId').replace('{n}', String(c.badIds.length)).replace('{detail}', detail + more));
      }
      if (c.badNames && c.badNames.length) {
        const detail = c.badNames.slice(0, 3).map(function (x) {
          const refs = [];
          if (x.channels.length) refs.push(t('colChannel') + ' ' + x.channels.join('、'));
          if (x.sources.length) refs.push(t('colSource') + ' ' + x.sources.join('、'));
          return x.id + '（' + refs.join('；') + '）';
        }).join('；');
        const more = c.badNames.length > 3 ? t('healthBadMsgRefMore').replace('{n}', String(c.badNames.length - 3)) : '';
        parts.push(t('healthBadDeclName').replace('{n}', String(c.badNames.length)).replace('{detail}', detail + more));
      }
      if (c.dupIds && c.dupIds.length) {
        const detail = c.dupIds.slice(0, 3).map(function (x) { return x.id + ' ×' + x.count; }).join('；');
        const more = c.dupIds.length > 3 ? t('healthBadMsgRefMore').replace('{n}', String(c.dupIds.length - 3)) : '';
        parts.push(t('healthBadItemIdDup').replace('{n}', String(c.dupIds.length)).replace('{detail}', detail + more));
      }
      return parts.join(' ');
    }

    // 「统计中止 / 统计出错」的统一呈现：顶部提示条 + 下方各统计区呈空态。
    // 页签保留（计数为 0），这样用户仍能看出原来的结构，而不是面对一块空白。
    function paintHealthEmpty(noticeHTML) {
      const box = document.getElementById('healthBody');
      if (!box) return;
      HEALTH_CACHE = null; // 下一次交互必须重新统计（错误/阻断都不该被缓存）
      box.innerHTML = (noticeHTML || '') +
        '<div class="ho-tier1' + (HEALTH_SPLIT_H ? ' sized' : '') + '"' + (HEALTH_SPLIT_H ? ' style="height:' + HEALTH_SPLIT_H + 'px"' : '') + '>' +
          healthTabsHTML({ errAgg: {}, warnAgg: {}, perItem: [] }, []) +
          '<div class="ho-panel" role="tabpanel"><div class="empty">' + esc(t('healthStatsAborted')) + '</div></div>' +
        '</div>';
    }

    function paintHealthBody(h) {
      const box = document.getElementById('healthBody');
      if (!box) return;
      // 重绘会重建搜索框：记住焦点与光标位置（两个明细列表都要）
      const active = document.activeElement;
      const focusId = (active && (active.id === 'healthItemSearch' || active.id === 'healthItem2Search')) ? active.id : '';
      const caret = focusId ? active.selectionStart : 0;
      // 多文件模式下如果还有 item 文件没加载上（404 / 网络错），它会在统计里计 0 字段，
      // 表现为「侧栏卡片说有失败、健康总览却看不到它」——必须明确告知，而不是默默少算。
      // 计数由 core 直接给出（不受「只算需要的部分」影响）。
      // 不变量：core 的结果一定带 unloaded。拿不到说明是别处拼的「半成品结果」——
      // 以前这里会退回按 perItem 推导（看起来一切正常），现在只告警并归 0，宁可数字刺眼也不让它静静跑偏。
      const unloadedN = typeof h.unloaded === 'number'
        ? h.unloaded
        : (console.warn('[health] result.unloaded 缺失，按 0 处理'), 0);
      // 未比较（被跳过）的 item 数：它们完全没进统计，必须在概览上方明说（口径见 healthSkippedCount）。
      const skippedN = healthSkippedCount();
      // 缺报告日期的 item（批次级）：只在「全部日期」下参与统计
      const noDateN = healthNoDateCount();
      // 维度缺失（当前作用域、**只算参与统计的 item**）：图表会跳过空维度值的 item，差额必须能解释
      const dimMiss = healthDimMissingCounts(h);
      const dimParts = [];
      if (dimMiss && dimMiss.platform && healthChartOn('platform')) dimParts.push(t('healthDimMissingPlatform').replace('{n}', String(dimMiss.platform)));
      if (dimMiss && dimMiss.category && healthChartOn('productCat')) dimParts.push(t('healthDimMissingCategory').replace('{n}', String(dimMiss.category)));
      if (dimMiss && dimMiss.product && healthChartOn('product')) dimParts.push(t('healthDimMissingProduct').replace('{n}', String(dimMiss.product)));
      const dimMissText = dimParts.join(' ');
      // Item 列表的过滤结果只算一次：页签上的数字与表格里的「共 N 个」必须完全一致。
      const perItemEntries = healthPerItemEntries(h);
      // 按平台 Trade ID 合并的明细（「Item 详细列表 2」），关掉时不算
      const groupEntries = HEALTH_OPTS.itemsPlatform ? healthItem2Entries(h) : [];
      // 下层当前页签：选项里关掉的页签回落到第一个可用项
      if (!(HEALTH_ITEM_TAB === 'items' && HEALTH_OPTS.items) && !(HEALTH_ITEM_TAB === 'items2' && HEALTH_OPTS.itemsPlatform)) {
        HEALTH_ITEM_TAB = HEALTH_OPTS.items ? 'items' : 'items2';
      }
      // 当前统计口径下的总计（fields = 字段级；items = item 级；platforms = 平台 Trade ID 组级）
      const totals = healthTotals(h);
      // 概览的成分为「摘要卡片 + 若干图表」，都可在「统计选项 → 结果布局」里关掉
      const chartsHTML = healthChartsHTML(h, HEALTH_CHANNEL);
      const card = function (label, value, cls, tip) {
        return '<div class="health-card"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' +
          '<div class="h-label">' + esc(label) + '</div><div class="h-value' + (cls ? ' ' + cls : '') + '">' + value + '</div></div>';
      };
      // 卡片口径跟着统计方式走（分子分母必须自洽，否则「通过率」与旁边的数对不上）：
      //   fields    ：参与统计的 Item 数 / 字段总数 / 通过率
      //   items     ：参与统计的 Item 数 / 通过 Item / 通过率
      //   platforms ：参与统计的平台 Item 数 / 通过平台 Item 数 / 通过率
      // 「参与统计」= 在当前筛选（渠道 / 来源）下至少有一个字段进统计的单元：
      // 筛选在前，卡片就不再拿筛选前的 item 总数（否则卡片说 18 个、通过率按 12 个算）。
      // 不变量：core 一定返回 counted（旧代码在这里退回 h.items.length，那正是上面那个 bug 的形状，已去掉）。
      const countedN = typeof h.counted === 'number'
        ? h.counted
        : (console.warn('[health] result.counted 缺失，按 0 处理'), 0);
      const unitCount = totals.unit === 'fields' ? countedN : totals.total;
      // 「参与统计的 item 数」：平台口径的 unitCount 是「组数」，不能拿去和 item 总数相减，
      // 所以统一用 perItem 的行数（total > 0）；明细列表全关、没有 perItem 时用 countedN。
      const participatingN = h.perItem && h.perItem.length
        ? h.perItem.filter(function (p) { return p.total > 0; }).length
        : countedN;
      // 当前筛选把一部分 item 排除在统计之外（不含所选渠道 / 来源渠道，或该渠道整体禁用）：
      // 卡片与明细只算参与统计的那部分，差额必须在上面说清楚，否则「18 个 item 只统计了 12 个」
      // 看起来像少算。**未加载的 item 不算「被筛选排除」**（它有自己的「数据没加载全」提示条），
      // 否则同一个 item 会被两条提示条重复解释且互相矛盾。
      // 整条可临时关闭（✕），但不落盘 —— 换个筛选值会重新判定。
      // 只有算过 fields / perItem 时「参与数」才有意义：两者都没开的布局（配置可达：只留分布页签）
      // counted=0、perItem=[]，再算差额会把全部 item 误报成「没有参与统计」。
      const planNow = healthComputePlan();
      const unitKnown = !!(planNow.fields || planNow.perItem);
      const scopeOutN = unitKnown ? Math.max(0, h.items.length - participatingN - unloadedN) : 0;
      const cardsHTML = HEALTH_OPTS.cards
        ? '<div class="health-grid">' +
            (totals.unit === 'platforms'
              ? card(t('healthPlatformItems'), unitCount) + card(t('healthPlatformItemsPassed'), totals.passed, 'ok')
              : card(t('healthItems'), unitCount) +
                (totals.unit === 'items'
                  ? card(t('healthItemsPassed'), totals.passed, 'ok')
                  : card(t('fieldsTotal'), totals.total))) +
            card(t('passRate'), healthRateText(totals.passed, totals.failed, totals.total), 'ok') +
            // 警告 / 错误按「消息条数」统计，与左边的 Item 数 / 字段总数不是同一单位：
            // 标签不动（保持简洁），改用 hover 说明，避免「12 个 item 却有 44 个错误」被当成算错。
            (warningsEnabled() ? card(t('warnings'), h.warnings, 'warn', t('healthMsgCountTip')) : '') +
            card(t('errors'), h.errors, 'bad', t('healthMsgCountTip')) +
          '</div>'
        : '';
      // 页签内容：总体概览（摘要卡 + 图表）/ 错误分布 / 警告分布
      const panels = {
        overview: (cardsHTML + (chartsHTML ? '<div class="health-charts">' + chartsHTML + '</div>' : '')) || '<div class="empty">' + esc(t('healthNothingShown')) + '</div>',
        // 下层（及任意层级都会用到的）Item 明细表：逐个 item / 按平台 Trade ID 合并
        items: HEALTH_OPTS.items ? renderHealthPerItem(h, perItemEntries) : '',
        items2: HEALTH_OPTS.itemsPlatform ? renderHealthPerItem2(h, groupEntries) : '',
        // 两张「分布（类型 × 渠道）」表同时受 features.healthDist 与「统计选项 → 结果布局」控制；
        // 警告分布表额外受 warnings 约束（警告整体关掉时这张表本来也不存在）。
        err: ((APP_FEATURES.healthDist && HEALTH_OPTS.dist) ? renderHealthAggTable('err', h.errAgg, true, t('healthErrByType')) : ''),
        warn: ((warningsEnabled() && APP_FEATURES.healthDist && HEALTH_OPTS.dist) ? renderHealthAggTable('warn', h.warnAgg, false, t('healthWarnByType')) : '')
      };
      box.innerHTML =
        // 顶部提示条（顺序：数据没加载全 → 未比较 → 平台 Trade ID 属性冲突）。
        // 前两条只是说明，可以临时关掉；冲突条关掉之后只剩空数据/错口径，所以不给 ✕。
        (unloadedN ? healthNoticeHTML('miss', t('healthUnloadedWarn').replace('{n}', String(unloadedN)), 'miss') : '') +
        // 缺报告日期：选具体日期时它们会被排除，必须在「全部日期」下也能看出这个差
        (noDateN ? healthNoticeHTML('skip', t('healthNoReportDate').replace('{n}', String(noDateN)), 'nodate') : '') +
        // 维度缺失：图表会跳过空维度值的 item（卡片总数 ≠ 图表之和）
        (dimMissText ? healthNoticeHTML('skip', dimMissText, 'dim') : '') +
        // 未比较的 item 一个字段都不进统计：在「总体概览」上方明确说出来（计数为 0 时整条不渲染）
        // 多批次统计作用域下换成「选中批次」措辞（单批次仍用原文案）。
        (skippedN ? healthNoticeHTML('skip', t(MULTI_SCOPE ? 'mbSkippedItems' : 'healthSkippedAlert').replace('{n}', String(skippedN)), 'skip') : '') +
        // 筛选把一部分 item 排除在统计之外（不含所选渠道 / 来源渠道，或渠道禁用）：
        // 摘要卡的 Item 数、通过率分母、明细列表都只含参与统计的部分，差额在这里交代清楚。
        (scopeOutN
          ? healthNoticeHTML('skip', t('healthScopeOut').replace('{n}', String(scopeOutN)).replace('{total}', String(h.items.length)), 'scope')
          : '') +
        (HEALTH_CONFLICTS.length ? healthNoticeHTML('err', healthConflictText(HEALTH_CONFLICTS)) : '') +
        // 筛选组合下一条 item 都没命中：明说，而不是满屏 0 与「无记录」
        (!h.items.length ? '<div class="health-nomatch">' + esc(t('healthNoMatch')) + '</div>' : '') +
        // 上层：汇总视图（可用分隔条拖动改高度，设了高度后内容在层内滚动）
        '<div class="ho-tier1' + (HEALTH_SPLIT_H ? ' sized' : '') + '"' + (HEALTH_SPLIT_H ? ' style="height:' + HEALTH_SPLIT_H + 'px"' : '') + '>' +
          healthTabsHTML(h, perItemEntries) +
          '<div class="ho-panel" role="tabpanel">' + (panels[HEALTH_TAB] || '') + '</div>' +
        '</div>' +
        // 上下层分隔条 + 下层明细：两个 Item 列表都关掉时整块不渲染
        ((HEALTH_OPTS.items || HEALTH_OPTS.itemsPlatform)
          ? '<div class="ho-splitter" id="healthSplitter" role="separator" aria-orientation="horizontal" aria-label="' + esc(t('healthSplitTip')) + '" title="' + esc(t('healthSplitTip')) + '">' +
              '<span class="ho-splitter-grip" aria-hidden="true"></span></div>' +
            '<div class="ho-tier2">' + healthItemTierHTML(perItemEntries, groupEntries) +
              '<div class="ho-panel" role="tabpanel">' + (panels[HEALTH_ITEM_TAB] || '') + '</div></div>'
          : '');
      if (focusId) {
        const input = document.getElementById(focusId);
        if (input) {
          input.focus();
          try { input.setSelectionRange(caret, caret); } catch (e) {}
        }
      }
    }
    // 折叠 / 翻页 / 排序：直接用缓存重绘（没有缓存时才退回重算）。
    function repaintHealthFromCache() {
      if (!HEALTH_CACHE || HEALTH_CACHE.key !== healthCacheKey(HEALTH_DATE, HEALTH_CHANNEL)) {
        renderHealthBody(HEALTH_DATE, HEALTH_CHANNEL);
        return;
      }
      paintHealthBody(HEALTH_CACHE.result);
    }
    // 缓存键带上统计计划、筛选与**统计作用域签名**：选项 / 筛选 / 批次集合变了就不能拿旧结果。
    function healthCacheKey(date, channel) { return String(date) + '|' + String(channel) + '|' + healthPlanSig() + '|' + healthFilterSig() + '|' + healthScopeSig(); }
    function healthFilterSig() {
      const f = healthFilters();
      return [f.source.join(','), f.platform.join(','), f.category.join(','), f.product.join(',')].join('|');
    }

    let HEALTH_RENDER_SEQ = 0;
    async function renderHealthBody(date, channel) {
      // 未启用的过滤器不参与统计（即使内部还残留旧值，也按「全部」算）；多选值统一归一成数组
      HEALTH_DATE = healthFilterOn('date') ? date : 'ALL';
      HEALTH_CHANNEL = healthFilterOn('channel') ? healthSelList(channel) : [];
      const seq = ++HEALTH_RENDER_SEQ;
      const box = document.getElementById('healthBody');
      HEALTH_CACHE = null; // 新一轮筛选：旧结果立即失效
      // 数据错误预校验：先用「空计划」跑一遍拿本作用域的 item 清单（不过字段、不看消息，
      // 代价就是一次过滤），再跑三项与统计方式无关的校验：
      //   ① item 没有稳定标识（tradeId）——否则明细表只能渲染 undefined、按平台合并还会静默并组；
      //   ② 启用渠道 / 来源渠道名称为空（id 未在顶层声明表声明）——字段照常进总数、图表却把它跳过了；
      //   ③ 错误 / 警告消息引用了该 item 上不存在的渠道。
      //   另外算出「平台 Item Id 下属性冲突」清单（只在按平台 Item Id 统计时阻断，其它口径只提示）。
      // ①②③ 命中即报错并**不进行统计**；预校验自己抛异常也**不吞**（否则真正的数据错误会被静默放过）。
      let preErr = null;
      try {
        const scopeItems = computeHealthPure(healthScopeItems(), HEALTH_DATE, HEALTH_CHANNEL, healthScopeIgnore(),
          { fields: false, perItem: false, counts: false, agg: false }, healthFilters()).items || [];
        HEALTH_DECL_ERRORS = healthDataConflicts(scopeItems);
        HEALTH_CONFLICTS = platformGroupConflicts(scopeItems);
        // 消息的渠道引用必须能在该 item 的渠道表里查到；查不到就是数据错误（无法归属、无法统计）。
        HEALTH_BAD_REFS = messageChannelConflicts(scopeItems);
      } catch (e) {
        HEALTH_DECL_ERRORS = { badIds: [], badNames: [], dupIds: [] };
        HEALTH_CONFLICTS = [];
        HEALTH_BAD_REFS = [];
        preErr = String((e && e.message) || e);
      }
      if (preErr) {
        healthProgressFail();
        paintHealthEmpty(healthNoticeHTML('err', t('healthStatsError').replace('{msg}', preErr)));
        return;
      }
      if (HEALTH_DECL_ERRORS.badIds.length || HEALTH_DECL_ERRORS.badNames.length || HEALTH_DECL_ERRORS.dupIds.length) {
        healthProgressFail();
        paintHealthEmpty(healthNoticeHTML('err', healthDeclErrorText(HEALTH_DECL_ERRORS)));
        return;
      }
      // 数据错误：不区分统计方式，一律报错并中止（否则这些消息只能被默默丢掉，数字永远对不上）
      if (HEALTH_BAD_REFS.length) {
        healthProgressFail();
        paintHealthEmpty(healthNoticeHTML('err', healthBadMsgRefText(HEALTH_BAD_REFS)));
        return;
      }
      if (HEALTH_CONFLICTS.length && healthPlatformMode()) {
        // 阻断：连进度遮罩都不必开（上一轮若还留着则直接收起）
        healthProgressFail();
        paintHealthEmpty(healthNoticeHTML('err', healthConflictText(HEALTH_CONFLICTS)));
        return;
      }
      const run = healthProgressShow();
      let h;
      try {
        h = await computeHealthWorker(HEALTH_DATE, HEALTH_CHANNEL, function (p) {
          if (seq === HEALTH_RENDER_SEQ) healthProgressUpdate(p);
        });
      } catch (e) {
        if (seq !== HEALTH_RENDER_SEQ) return;
        healthProgressFail();
        // 统计出错同样走「提示条 + 空态」：比只塞一句错误文本更能说明"下面为什么是空的"
        paintHealthEmpty(healthNoticeHTML('err', t('healthStatsError').replace('{msg}', String((e && e.message) || e))));
        return;
      }
      if (seq !== HEALTH_RENDER_SEQ) return; // 丢弃过期渲染结果，保证显示与选择一致。
      if (!box) { healthProgressFail(); return; }
      healthProgressFinish(run);
      HEALTH_CACHE = { key: healthCacheKey(HEALTH_DATE, HEALTH_CHANNEL), result: h };
      paintHealthBody(h);
    }
    // 窗口尺寸拖动：右边缘改宽（.ho-wide → 图表区改自适应列数）、下边缘改高（.ho-tall → 图表区不再自己限高）。
    // 两个抓手都双击复位（HEALTH_WIN_W / HEALTH_WIN_H = 0 → 样式表默认 1260px × 92vh）。
    // 上限 = 遮罩层的可用尺寸（clientWidth / clientHeight 不含页面滚动条，再去掉 .modal-backdrop 的 20px 内边距）
    function healthWinMax(backdrop) {
      const bd = backdrop || document.querySelector('.modal-backdrop');
      const base = bd && bd.clientWidth ? bd.clientWidth : window.innerWidth;
      return Math.max(HEALTH_WIN_MIN, Math.round(base - 40));
    }
    function healthWinMaxH(backdrop) {
      const bd = backdrop || document.querySelector('.modal-backdrop');
      const base = bd && bd.clientHeight ? bd.clientHeight : window.innerHeight;
      return Math.max(HEALTH_WIN_MIN_H, Math.round(base - 40));
    }
    function applyHealthWinSize(backdrop) {
      const modal = backdrop ? backdrop.querySelector('.modal.modal-health') : null;
      if (!modal) return;
      if (HEALTH_WIN_W) {
        const w = Math.max(HEALTH_WIN_MIN, Math.min(healthWinMax(backdrop), Math.round(HEALTH_WIN_W)));
        HEALTH_WIN_W = w;
        modal.style.width = w + 'px';
        modal.style.maxWidth = 'none';
        modal.classList.toggle('ho-wide', w > 1300);
      } else {
        modal.style.width = '';
        modal.style.maxWidth = '';
        modal.classList.remove('ho-wide');
      }
      if (HEALTH_WIN_H) {
        const h = Math.max(HEALTH_WIN_MIN_H, Math.min(healthWinMaxH(backdrop), Math.round(HEALTH_WIN_H)));
        HEALTH_WIN_H = h;
        modal.style.height = h + 'px';
        modal.style.maxHeight = 'none';
        modal.classList.add('ho-tall');
      } else {
        modal.style.height = '';
        modal.style.maxHeight = '';
        modal.classList.remove('ho-tall');
      }
    }
    async function openHealthOverview() {
      // 不在这里先 await ensureAllLoaded()：多文件模式可能有几百个 item 文件，先把窗口打开、
      // 用进度条告诉用户「正在加载 / 正在统计」，比长时间无任何反馈好得多（renderHealthBody 会加载）。
      // 每次打开都从「全部日期 / 全部渠道」开始（见本次打开末尾的首次渲染）；
      // 平台 / 来源渠道 / 产品分类 / 产品沿用上次的选择，筛选行按当前选项（哪些过滤器启用）重建。
      HEALTH_DATE = 'ALL';
      HEALTH_CHANNEL = [];
      // 每次打开都重新提示：提示条的临时关闭状态与上一轮的冲突清单一并清空
      HEALTH_NOTICE_OFF = {};
      HEALTH_CONFLICTS = [];
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      // 关窗只有两条路：右上角 ✕ 或 ESC（点遮罩背景不关）；统计进行中两条都不生效
      const closeHo = function () {
        if (backdrop.hasAttribute('data-ho-busy')) return;
        closePopover(); // 多选浮层挂在 body 上，不跟着弹窗一起消失
        multiExitHealthScope(); // 多批次统计：关窗就退出多批次作用域（单批次本来就不动）
        backdrop.remove();
      };
      backdrop.__escClose = closeHo;
      backdrop.innerHTML =
        '<div class="modal modal-health"><div class="modal-head"><h3 id="healthWinTitle">' + esc(healthWinTitle()) + '</h3><button class="modal-close" aria-label="' + t('closeLabel') + '">✕</button></div><div class="modal-body">' +
        '<div class="health-datebar">' +
        // 过滤器用一层可刷新的容器包住：在「统计选项」里换了启用项后只需重建这一块
        // （display:contents 让它不介入 flex 排版，按钮的 margin-left:auto 照旧生效）
        '<div class="health-filters" id="healthFilters">' + healthFilterBarHTML() + '</div>' +
        // 统计选项：靠右、带背景色；点开是独立设置窗口（模态，需手动关闭）。
        // 整窗一个可见项都没有时（配置把全部选项隐藏）连按钮也不显示。
        (healthOptsAnyVisible(HEALTH_OPTS)
          ? '<button class="tool-btn ho-opts-btn" id="healthOptsBtn">' + esc(t('healthOptionsTitle')) + ' <span aria-hidden="true">⚙</span></button>'
          : '') +
        '</div>' +
        // 统计进度**遮罩**（仅运行中显示）：把弹窗内容虚化挡在后面，中间浮一张大卡片
        // （旋转环 + 大号百分比 + 阶段文案 + 进度条）——数据量大时这是唯一的「还在跑」信号，
        // 所以做成阻断式遮罩而不是一条细线：既醒目，也避免用户在统计过程中误点下面的筛选。
        '<div class="health-overlay" id="healthProgress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" hidden>' +
          '<div class="ho-card">' +
            '<div class="ho-ring" aria-hidden="true"></div>' +
            '<div class="ho-body">' +
              '<div class="ho-pct" id="healthProgressPct"></div>' +
              '<div class="ho-stage" id="healthProgressLabel"></div>' +
              '<div class="hp-track"><div class="hp-bar" id="healthProgressBar"></div></div>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div id="healthBody"></div>' +
        '</div>' +
        // 右边缘 / 下边缘的尺寸抓手（双击复位）：拖宽把图表铺成一排，拖高把它们完整摊开
        '<div class="ho-winresize" id="healthWinResize" role="separator" aria-orientation="vertical" title="' + esc(t('healthWinResize')) + '"></div>' +
        '<div class="ho-winresize-h" id="healthWinResizeH" role="separator" aria-orientation="horizontal" title="' + esc(t('healthWinResizeH')) + '"></div>' +
        '</div>';
      backdrop.addEventListener('click', function (e) {
        // 统计结果面板只允许显式关闭：右上角 ✕ 或 ESC（点遮罩外的背景不关，避免误点丢结果）
        if (e.target.closest('.modal-close')) {
          if (backdrop.hasAttribute('data-ho-busy')) return;
          closeHo(); return;
        }
        // 多选筛选（报告渠道 / 来源渠道 / 平台 / 产品类 / 产品）→ 复选浮层
        const hm = e.target.closest('[data-hmulti]');
        if (hm) { openHealthMulti(hm, hm.getAttribute('data-hmulti')); return; }
        // 「统计选项」→ 打开独立设置窗口（叠在本弹窗之上，自己处理关闭）
        if (e.target.closest('#healthOptsBtn')) { openHealthOptions(); return; }
        // 提示条的临时关闭（只影响本轮打开期间的显示）
        const dn = e.target.closest('[data-hdismiss]');
        if (dn) {
          HEALTH_NOTICE_OFF[dn.getAttribute('data-hdismiss')] = true;
          repaintHealthFromCache();
          return;
        }
        const hs = e.target.closest('.health-sortable');
        if (hs) {
          const kind = hs.getAttribute('data-kind');
          const key = hs.getAttribute('data-sort');
          const s = HEALTH_SORT[kind];
          if (s.key === key) {
            if (s.dir === 1) s.dir = -1;
            // 两张 Item 明细表始终保留排序列（默认失败降序），只在升/降之间切换；
            // 分布表则是三态：降 → 升 → 取消排序。
            else if (s.dir === -1) { if (HEALTH_SORT_STICKY[kind]) s.dir = 1; else { s.key = ''; s.dir = 1; } }
          } else { s.key = key; s.dir = HEALTH_SORT_NUM_KEYS[key] ? -1 : 1; }
          HEALTH_PAGE[kind] = 1;
          repaintHealthFromCache(); // 只是重新排序，数据没变 → 不重算
          return;
        }
        const hp = e.target.closest('[data-hpage]');
        if (hp && !hp.disabled) {
          HEALTH_PAGE[hp.getAttribute('data-kind')] = parseInt(hp.getAttribute('data-hpage'), 10);
          repaintHealthFromCache(); // 只是翻页，数据没变 → 不重算
          return;
        }
        // 下层页签切换（逐个 item / 按平台 Trade ID 合并）：同样只重绘。
        const tab2 = e.target.closest('[data-htab2]');
        if (tab2) {
          HEALTH_ITEM_TAB = tab2.getAttribute('data-htab2');
          repaintHealthFromCache();
          return;
        }
        // 页签切换：只换呈现方式，数据一模一样 → 走缓存重绘，绝不重新统计。
        const tab = e.target.closest('[data-htab]');
        if (tab) {
          HEALTH_TAB = tab.getAttribute('data-htab');
          repaintHealthFromCache();
          return;
        }
        // 「Item 详细列表」每行的「详情 ›」：关掉总览，直接切到该 item。
        const openItem = e.target.closest('[data-health-open]');
        if (openItem) {
          const id = openItem.getAttribute('data-health-open');
          multiExitHealthScope();
          backdrop.remove();
          closePopover();
          selectItem(id);
          return;
        }
      });
      backdrop.addEventListener('change', function (e) {
        // 除报告日期外都是多选浮层（在 openHealthMulti 里自己处理 change），这里只剩日期下拉。
        // 统计进行中：下拉虽被遮罩挡住，但已经握着焦点的控件仍能被键盘改值 —— 忽略并把显示值回滚，
        // 否则会出现「下拉显示 2024-08-15、统计结果却是全部日期」的错位。
        if (backdrop.hasAttribute('data-ho-busy')) {
          if (e.target.id === 'healthDate') e.target.value = HEALTH_DATE == null ? '' : String(HEALTH_DATE);
          return;
        }
        if (e.target.id === 'healthDate') { renderHealthBody(e.target.value, HEALTH_CHANNEL); return; }
      });
      // 上下两层之间的分隔条：拖动改上层高度（重绘后由 paintHealthBody 用 HEALTH_SPLIT_H 还原）；
      // 右 / 下边缘的抓手：拖动改整个窗口尺寸（记住尺寸，拖宽改列数、拖高解除图表区限高）。
      backdrop.addEventListener('mousedown', function (e) {
        const rz = e.target.closest('#healthWinResize');
        if (rz) {
          const modal = backdrop.querySelector('.modal.modal-health');
          if (!modal) return;
          e.preventDefault();
          const startX = e.clientX;
          const startW = modal.getBoundingClientRect().width;
          // 上限给遮罩层留 40px（同 .modal-backdrop 的 padding 20px×2），避免把手柄拖出屏幕
          const maxW = healthWinMax(backdrop);
          document.body.classList.add('ho-winresizing');
          function onMoveW(ev) {
            const w = Math.max(HEALTH_WIN_MIN, Math.min(maxW, Math.round(startW + ev.clientX - startX)));
            HEALTH_WIN_W = w;
            modal.style.width = w + 'px';
            modal.style.maxWidth = 'none';
            modal.classList.toggle('ho-wide', w > 1300);
          }
          function onUpW() {
            document.removeEventListener('mousemove', onMoveW);
            document.removeEventListener('mouseup', onUpW);
            document.body.classList.remove('ho-winresizing');
          }
          document.addEventListener('mousemove', onMoveW);
          document.addEventListener('mouseup', onUpW);
          return;
        }
        const rzH = e.target.closest('#healthWinResizeH');
        if (rzH) {
          const modal = backdrop.querySelector('.modal.modal-health');
          if (!modal) return;
          e.preventDefault();
          const startY2 = e.clientY;
          const startH = modal.getBoundingClientRect().height;
          const maxH2 = healthWinMaxH(backdrop);
          document.body.classList.add('ho-winresizing-h');
          function onMoveH(ev) {
            const h2 = Math.max(HEALTH_WIN_MIN_H, Math.min(maxH2, Math.round(startH + ev.clientY - startY2)));
            HEALTH_WIN_H = h2;
            modal.style.height = h2 + 'px';
            modal.style.maxHeight = 'none';
            modal.classList.add('ho-tall');
          }
          function onUpH() {
            document.removeEventListener('mousemove', onMoveH);
            document.removeEventListener('mouseup', onUpH);
            document.body.classList.remove('ho-winresizing-h');
          }
          document.addEventListener('mousemove', onMoveH);
          document.addEventListener('mouseup', onUpH);
          return;
        }
        const sp = e.target.closest('#healthSplitter');
        if (!sp) return;
        const tier1 = backdrop.querySelector('.ho-tier1');
        const body = backdrop.querySelector('.modal-body');
        if (!tier1 || !body) return;
        e.preventDefault();
        const startY = e.clientY;
        const startH = tier1.getBoundingClientRect().height;
        // 上限给下层留至少 150px（页签 + 一行表格），避免把明细拖到看不见。
        const maxH = Math.max(180, Math.round(body.clientHeight - 150));
        document.body.classList.add('ho-resizing');
        function onMove(ev) {
          const h = Math.max(180, Math.min(maxH, startH + ev.clientY - startY));
          HEALTH_SPLIT_H = Math.round(h);
          tier1.style.height = HEALTH_SPLIT_H + 'px';
          tier1.classList.add('sized');
        }
        function onUp() {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          document.body.classList.remove('ho-resizing');
        }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });
      // 双击尺寸抓手：回到默认尺寸（右边缘复位宽度 / 下边缘复位高度，与导出向导字段列表的「双击复位」同一手势）
      backdrop.addEventListener('dblclick', function (e) {
        if (e.target.closest('#healthWinResizeH')) HEALTH_WIN_H = 0;
        else if (e.target.closest('#healthWinResize')) HEALTH_WIN_W = 0;
        else return;
        applyHealthWinSize(backdrop);
      });
      // 「Item 详细列表」/「Item 详细列表 2」搜索：只过滤列表，不触发重算。
      backdrop.addEventListener('input', function (e) {
        // 统计进行中：搜索框同样不接受输入（遮罩挡住鼠标，但焦点可能还在输入框里），输入内容回滚
        if (backdrop.hasAttribute('data-ho-busy')) {
          if (e.target.id === 'healthItemSearch') e.target.value = HEALTH_ITEM_SEARCH;
          else if (e.target.id === 'healthItem2Search') e.target.value = HEALTH_ITEM2_SEARCH;
          return;
        }
        if (e.target.id === 'healthItemSearch') {
          HEALTH_ITEM_SEARCH = e.target.value;
          HEALTH_PAGE.peritem = 1;
          repaintHealthFromCache();
          return;
        }
        if (e.target.id !== 'healthItem2Search') return;
        HEALTH_ITEM2_SEARCH = e.target.value;
        HEALTH_PAGE.items2 = 1;
        repaintHealthFromCache();
      });
      // 每次打开都从「总体概览」页签、「无搜索、第 1 页」、自动上层高度、默认窗口尺寸开始（上次的状态不带过来）。
      HEALTH_TAB = 'overview';
      HEALTH_SPLIT_H = 0;
      // 窗口宽 / 高不缓存：每次打开都回到样式表默认尺寸（需要时当场拖，不记到下次）
      HEALTH_WIN_W = 0;
      HEALTH_WIN_H = 0;
      HEALTH_ITEM_SEARCH = '';
      HEALTH_ITEM2_SEARCH = '';
      HEALTH_ITEM_TAB = HEALTH_OPTS.items ? 'items' : 'items2';
      HEALTH_PAGE.peritem = 1;
      HEALTH_PAGE.items2 = 1;
      document.body.appendChild(backdrop);
      applyHealthWinSize(backdrop); // 上次拖定的窗口尺寸（0 = 样式表默认）
      // 统计进行中：Tab 也锁在弹窗里 —— 否则能 Tab 到背景工具栏切主题 / 语言、开帮助，
      // 等于「统计时还能操作别的东西」。整轮统计期间直接吞掉 Tab（内容本就压着遮罩）。
      const onHoBusyKey = function (e) {
        if (!document.body.contains(backdrop)) { document.removeEventListener('keydown', onHoBusyKey, true); return; }
        if (e.key !== 'Tab' || !backdrop.hasAttribute('data-ho-busy')) return;
        e.preventDefault();
      };
      document.addEventListener('keydown', onHoBusyKey, true);
      renderHealthBody('ALL', 'ALL');
    }

    /* ---------- 数据导出（向导：导出选项 → 导出预览 → 导出） ----------
     * 设计要点：
     *   - 范围四选一（侧栏筛选结果 / 当前批次 / 指定包含 / 指定排除）；
     *   - item 级列 + 可选字段级列（字段级会按 item 拆成 sheet / 文件）；
     *   - **算行在前端**（口径复用 itemStatsPure / flatFields），**写文件在服务端**
     *     （POST /api/export → CSV / XLSX 直接落到 <数据根>/exports，不弹保存对话框）；
     *   - 默认值与显隐由 config.dataExport 决定，用户选择存 localStorage（只记格式与列）。 */
    let EXPORT_CFG = null;
    const EXPORT_PREF_KEY = 'reportValidationExportPrefs.v2';
    // 多批次导出的数据作用域（null = 单批次：行为与以前完全相同）：
    //   { multi:true, items, ignoreConfig:{byBatch,fallback}, batchCount, batchLabelOf(bid), fieldNames }
    // item 级列（顺序 = 导出列顺序）。cfgItemFields[key] === false 时不提供该列。
    // 注意：用户标签（fieldDef.userTag）是**字段级**属性，只在字段明细里导，不在这里聚合。
    const EXPORT_ITEM_FIELDS = [
      ['tradeId', 'exportColTradeId'],
      ['counterpartyTradeId', 'exportColCounterparty'],
      ['platformOriTradeId', 'exportColPlatformOriTradeId'],
      ['platform', 'exportColPlatform'],
      ['productCategory', 'exportColProductCategory'],
      ['product', 'exportColProduct'],
      ['reportChannel', 'exportColReportChannel'],
      ['sourceChannel', 'exportColSourceChannel'],
      ['result', 'exportColResult'],
      ['fieldTotal', 'exportColFieldTotal'],
      ['fieldPassed', 'exportColFieldPassed'],
      ['fieldFailed', 'exportColFieldFailed'],
      ['passRate', 'exportColPassRate'],
      ['uncomparedCount', 'exportColUncomparedCount'],
    ];
    // 字段级明细列（顺序 = 导出列顺序）。第三项 true = **恒携带**，用户在向导里取消不掉。
    // tradeId 默认放第一列（方便把明细与 item 级结果 / 未来数据关联）。
    const EXPORT_FIELD_COLUMNS = [
      ['tradeId', 'exportColFieldTradeId', true],
      ['reportChannel', 'exportColReportChannel', true],
      ['sourceChannel', 'exportColSourceChannel', false],
      ['fieldName', 'exportColFieldName', false],
      ['eo', 'exportColEo', false],
      ['ao', 'exportColAo', false],
      ['eoUnconverted', 'exportColEoUnconverted', false],
      ['aoUnconverted', 'exportColAoUnconverted', false],
      ['result', 'exportColFieldResult', false],
      ['userTags', 'exportColFieldUserTag', false],
    ];
    // 「固定勾选、不可取消」的可选明细列（配置 fieldLevel.requiredColumns，默认 字段名称 / EO / AO / 结果）。
    // 恒携带列（第三项 true）不在这里：它们无论如何都输出。
    function exportRequiredCols() {
      const cfg = exportCfg();
      const list = Array.isArray(cfg.fieldLevel.requiredColumns) ? cfg.fieldLevel.requiredColumns : ['fieldName', 'eo', 'ao', 'result'];
      const allowed = EXPORT_FIELD_COLUMNS.filter(function (c) { return !c[2]; }).map(function (c) { return c[0]; });
      return list.filter(function (k) { return allowed.indexOf(k) !== -1; });
    }
    // 多批次导出：item 级 / 字段级各多一列「批次」（单批次不出现，保持原有 14 / 10 列不变）。
    const EXPORT_BATCH_ITEM_FIELD = ['batch', 'exportColBatch'];
    const EXPORT_BATCH_FIELD_COL = ['batch', 'exportColBatch', true];
    let EXPORT_SCOPE = null;
    // 打开导出向导时的起始步骤：1 = 「导出选项」（默认 / 多批次面板的「导出选项」），
    // 2 = 「导出预览」（多批次面板的「开始导出」已把选项提前设好，不再进选项步骤；
    // 预览里仍可点「上一步」回去改）。openExportWizard 读完即复位为 1。
    let EXPORT_START_STEP = 1;
    function exportScopeItems() { return EXPORT_SCOPE ? EXPORT_SCOPE.items : ((DATA && DATA.items) || []); }
    function exportScopeIgnore() { return EXPORT_SCOPE ? EXPORT_SCOPE.ignoreConfig : IGNORE_CONFIG; }
    function exportItemFields() { return EXPORT_SCOPE ? [EXPORT_BATCH_ITEM_FIELD].concat(EXPORT_ITEM_FIELDS) : EXPORT_ITEM_FIELDS; }
    function exportFieldColumns() { return EXPORT_SCOPE ? [EXPORT_BATCH_FIELD_COL].concat(EXPORT_FIELD_COLUMNS) : EXPORT_FIELD_COLUMNS; }
    // 数据里出现过的字段名（取自顶层 reportChannelDefs[].fieldDefs，按首次出现排序；
    // 同名字段跨渠道只记一次）。
    function exportFieldNameList() {
      // 多批次：字段名取各批次声明表的并集（调用方已算好并随作用域下发）
      if (EXPORT_SCOPE && Array.isArray(EXPORT_SCOPE.fieldNames)) return EXPORT_SCOPE.fieldNames.slice();
      const regs = (DATA_REGISTRIES && DATA_REGISTRIES.channels) || {};
      const out = [];
      Object.keys(regs).forEach(function (id) {
        const ch = regs[id];
        ((ch && ch.fieldDefs) || []).forEach(function (d) {
          const name = d && d.name ? String(d.name) : '';
          if (name && out.indexOf(name) === -1) out.push(name);
        });
      });
      return out;
    }
    function exportCfg() {
      const d = EXPORT_CFG && typeof EXPORT_CFG === 'object' ? EXPORT_CFG : {};
      const box = function (v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
      const arr = function (v, def) { return Array.isArray(v) ? v : def; };
      return {
        defaultFormat: d.defaultFormat === 'csv' ? 'csv' : 'xlsx',
        formats: box(d.formats),
        defaultRange: ['batch', 'include', 'exclude', 'filtered'].indexOf(d.defaultRange) !== -1 ? d.defaultRange : 'batch',
        ranges: box(d.ranges),
        defaultMatchBy: d.defaultMatchBy === 'platformItemId' ? 'platformItemId' : 'itemId',
        output: box(d.output),
        itemFields: box(d.itemFields),
        // item 级：哪些列固定勾选（取消不掉）/ 哪些列默认勾选
        requiredItemColumns: arr(d.requiredItemColumns, ['tradeId', 'reportChannel', 'result']),
        defaultItemColumns: arr(d.defaultItemColumns,
          ['tradeId', 'reportChannel', 'result', 'fieldTotal', 'fieldPassed', 'fieldFailed', 'passRate']),
        fieldLevel: box(d.fieldLevel),
        limits: box(d.limits),
      };
    }
    function exportItemFieldOn(cfg, key) { return cfg.itemFields[key] !== false; }
    // 配置关掉的格式 / 范围不选（配置优先于本地偏好与默认值）：依次回退到 默认值 → 任一可用项
    function exportAllowedFormat(cfg, want) {
      const ok = function (v) { return cfg.formats[v] !== false; };
      if (ok(want)) return want;
      if (ok(cfg.defaultFormat)) return cfg.defaultFormat;
      return ['xlsx', 'csv'].filter(ok)[0] || cfg.defaultFormat;
    }
    function exportAllowedRange(cfg, want) {
      const ok = function (v) { return cfg.ranges[v] !== false; };
      if (ok(want)) return want;
      if (ok(cfg.defaultRange)) return cfg.defaultRange;
      return ['batch', 'include', 'exclude', 'filtered'].filter(ok)[0] || cfg.defaultRange;
    }
    // 「固定勾选、不可取消」的 Item 级列（配置 requiredItemColumns，默认 TradeId / 报告渠道 / 结果）
    function exportRequiredItemCols() {
      const allowed = exportItemFields().map(function (f) { return f[0]; });
      const out = exportCfg().requiredItemColumns.filter(function (k) { return allowed.indexOf(k) !== -1; });
      // 多批次：来源批次不可区分就无法对账 → 「批次」列固定勾选、取消不掉
      if (EXPORT_SCOPE && out.indexOf('batch') === -1) out.unshift('batch');
      return out;
    }
    // Item 级列的默认勾选（requiredItemColumns 一定在内，其余取配置 defaultItemColumns）
    function exportDefaultItemCols() {
      const cfg = exportCfg();
      const allowed = exportItemFields().filter(function (f) { return exportItemFieldOn(cfg, f[0]); })
        .map(function (f) { return f[0]; });
      const out = exportRequiredItemCols().filter(function (k) { return allowed.indexOf(k) !== -1; });
      cfg.defaultItemColumns.forEach(function (k) {
        if (allowed.indexOf(k) !== -1 && out.indexOf(k) === -1) out.push(k);
      });
      return out;
    }
    function exportFieldColOn(cfg, key) { return cfg.fieldLevel.columns && cfg.fieldLevel.columns[key] === false ? false : true; }

    // 字段级卡片里两个字段列表的可见高度（下边框可拖动调整，夹在上下限之间）
    const EXP_PICK_H_DEF = 150;
    const EXP_PICK_H_MIN = 90;
    const EXP_PICK_H_MAX = 380;
    const EXP_PICK_H_FIT_MAX = 900;
    function exportClampPickH(px) {
      const n = Math.round(Number(px));
      if (!isFinite(n)) return EXP_PICK_H_DEF;
      return Math.max(EXP_PICK_H_MIN, Math.min(EXP_PICK_H_MAX, n));
    }
    function exportPickHeight(st) {
      return exportClampPickH(st && st.pickH != null ? st.pickH : EXP_PICK_H_DEF);
    }
    // 实际渲染高度 = 用户设定高度 + 「跟着左栏底部对齐」的补高（pickFit，切换导出范围时重算）
    function exportPickApplied(st) {
      return Math.max(EXP_PICK_H_MIN, Math.min(EXP_PICK_H_FIT_MAX, exportPickHeight(st) + (st && st.pickFit ? st.pickFit : 0)));
    }

    // 顺序工具：用户拖拽出来的顺序优先；配置里后来新增的列追加到末尾（不会因为旧顺序而丢列）
    function exportOrderKeys(keys, order) {
      const want = Array.isArray(order) ? order : [];
      const out = [];
      want.forEach(function (k) { if (keys.indexOf(k) !== -1 && out.indexOf(k) === -1) out.push(k); });
      keys.forEach(function (k) { if (out.indexOf(k) === -1) out.push(k); });
      return out;
    }
    // Item 级列 / 明细列的「面板顺序 + 导出顺序」（都已过配置门禁）
    function exportItemOrder(st) {
      const cfg = exportCfg();
      const allowed = exportItemFields().filter(function (f) { return exportItemFieldOn(cfg, f[0]); });
      const byKey = {};
      allowed.forEach(function (f) { byKey[f[0]] = f; });
      return exportOrderKeys(allowed.map(function (f) { return f[0]; }), st && st.itemOrder)
        .map(function (k) { return byKey[k]; });
    }
    function exportFieldColOrder(st) {
      const cfg = exportCfg();
      const allowed = exportFieldColumns().filter(function (c) { return c[2] || exportFieldColOn(cfg, c[0]); });
      const byKey = {};
      allowed.forEach(function (c) { byKey[c[0]] = c; });
      return exportOrderKeys(allowed.map(function (c) { return c[0]; }), st && st.fieldColOrder)
        .map(function (k) { return byKey[k]; });
    }

    // 上次的格式 / 列选择（范围文本刻意不记：包含/排除清单每次都不一样）
    function loadExportPrefs() {
      try {
        const raw = JSON.parse(localStorage.getItem(storageKey(EXPORT_PREF_KEY)) || 'null');
        return raw && typeof raw === 'object' ? raw : {};
      } catch (e) { return {}; }
    }
    function saveExportPrefs(st) {
      try {
        localStorage.setItem(storageKey(EXPORT_PREF_KEY), JSON.stringify({
          format: st.format, itemFields: st.itemFields, fieldLevel: st.fieldLevel,
          fieldCols: st.fieldCols, matchBy: st.matchBy,
          itemOrder: st.itemOrder, fieldColOrder: st.fieldColOrder, pickH: exportPickHeight(st),
        }));
      } catch (e) {}
    }

    function exportDefaultState() {
      const cfg = exportCfg();
      const prefs = loadExportPrefs();
      const itemFields = {};
      const itemRequired = exportRequiredItemCols();
      const itemDefaults = exportDefaultItemCols();
      exportItemFields().forEach(function (f) {
        if (!exportItemFieldOn(cfg, f[0])) return;
        if (itemRequired.indexOf(f[0]) !== -1) { itemFields[f[0]] = true; return; }
        itemFields[f[0]] = prefs.itemFields && typeof prefs.itemFields[f[0]] === 'boolean'
          ? prefs.itemFields[f[0]] : itemDefaults.indexOf(f[0]) !== -1;
      });
      // 明细列：恒携带三列直接开；requiredColumns 里的列固定勾选；其余按用户上次勾选（默认关）
      const requiredCols = exportRequiredCols();
      const fieldCols = {};
      exportFieldColumns().forEach(function (c) {
        if (c[2]) { fieldCols[c[0]] = true; return; }
        if (!exportFieldColOn(cfg, c[0])) return;
        if (requiredCols.indexOf(c[0]) !== -1) { fieldCols[c[0]] = true; return; }
        fieldCols[c[0]] = prefs.fieldCols && typeof prefs.fieldCols[c[0]] === 'boolean' ? prefs.fieldCols[c[0]] : false;
      });
      // 字段名：**每次打开都默认全选**（不记忆上次的取舍，避免“上次少选了几个”默默漏导出）
      const nameList = exportFieldNameList();
      const fieldNames = {};
      const fieldNameOrder = [];
      nameList.forEach(function (n) {
        fieldNames[n] = true;
        fieldNameOrder.push(n);
      });
      return {
        step: 1,
        // 配置可关闭某个格式 / 范围（`formats.csv=false` / `ranges.exclude=false` = 向导里不显示该项）：
        // 本地偏好或默认值指向被关掉的项时，回退到仍然可用的项（配置优先于偏好，单/多批次一样）。
        format: exportAllowedFormat(cfg, prefs.format === 'csv' ? 'csv' : cfg.defaultFormat),
        // 多批次没有「侧栏筛选结果」这个范围（侧栏是单批次上下文）→ 回退到「全部选中批次」
        range: exportAllowedRange(cfg, (EXPORT_SCOPE && cfg.defaultRange === 'filtered') ? 'batch' : cfg.defaultRange),
        matchBy: prefs.matchBy === 'platformItemId' ? 'platformItemId' : cfg.defaultMatchBy,
        text: '',
        // 自定义导出目录（相对导出根的子目录或绝对路径，空 = 用配置 / 默认 exports）；只在本次向导内有效
        dir: '',
        // 目录策略的服务端校验结果（驱动器根 / 系统目录 / 非空目录），非空即禁止导出
        dirPolicy: '',
        itemFields: itemFields,
        // 字段级开关：用户上次的选择（预置）优先；没有记录时用配置 fieldLevel.defaultOn（默认 true）。
        // fieldLevel.enabled === false 时整块隐藏，开关强制为关。
        fieldLevel: cfg.fieldLevel.enabled !== false && (typeof prefs.fieldLevel === 'boolean'
          ? prefs.fieldLevel
          : cfg.fieldLevel.defaultOn !== false),
        fieldCols: fieldCols,
        // 列顺序（拖拽可调；导出按此顺序输出）
        itemOrder: exportOrderKeys(exportItemFields().filter(function (f) { return exportItemFieldOn(cfg, f[0]); }).map(function (f) { return f[0]; }), prefs.itemOrder),
        fieldColOrder: exportOrderKeys(exportFieldColumns().filter(function (c) { return c[2] || exportFieldColOn(cfg, c[0]); }).map(function (c) { return c[0]; }), prefs.fieldColOrder),
        // 字段列表高度（拖动下边框调整过就记住）
        pickH: exportPickHeight({ pickH: prefs.pickH }),
        // 切换导出范围时自动追加的补高（让右栏字段级卡片底部对齐左栏），不持久化
        pickFit: 0,
        fieldNames: fieldNames,
        fieldNameOrder: fieldNameOrder,
        busy: false,
        result: null,
        error: '',
      };
    }

    // 解析「包含 / 排除」文本：换行 / 逗号 / 分号 / 空格都算分隔符，去重保序。
    function parseExportIds(text) {
      const out = [];
      String(text || '').split(/[\s,;，；]+/).forEach(function (s) {
        const v = s.trim();
        if (v && out.indexOf(v) === -1) out.push(v);
      });
      return out;
    }

    // 按范围取 item 列表；返回未命中的 id（供预览提示）
    function exportTargets(st) {
      const all = exportScopeItems();
      // 多批次没有「侧栏筛选结果」（侧栏是单批次上下文）→ 退化成全部选中批次的 item
      if (st.range === 'filtered') return { list: EXPORT_SCOPE ? all.slice() : filteredItems().slice(), ids: [], unmatched: [] };
      if (st.range === 'batch') return { list: all.slice(), ids: [], unmatched: [] };
      const ids = parseExportIds(st.text);
      const byPid = st.matchBy === 'platformItemId';
      const hit = {};
      const matched = [];
      ids.forEach(function (id) {
        const found = all.filter(function (it) {
          return byPid ? (it.platformOriTradeId || '') === id : it.tradeId === id;
        });
        if (!found.length) return;
        hit[id] = true;
        found.forEach(function (it) { if (matched.indexOf(it) === -1) matched.push(it); });
      });
      const unmatched = ids.filter(function (id) { return !hit[id]; });
      if (st.range === 'include') return { list: matched, ids: ids, unmatched: unmatched };
      const excluded = new Set(matched);
      return { list: all.filter(function (it) { return !excluded.has(it); }), ids: ids, unmatched: unmatched };
    }

    // 单条 item 的导出行（与界面统计完全同口径：itemStatsPure + 启用渠道）
    function exportItemValues(it, st) {
      const stats = itemStatsPure(it, exportScopeIgnore());
      const tagLabels = searchTagLabels();
      const chNames = [];
      const srcNames = [];
      enabledChannelsOf(it).forEach(function (e) {
        if (e.ch && e.ch.name && chNames.indexOf(e.ch.name) === -1) chNames.push(e.ch.name);
        (e.ch && e.ch.sources || []).forEach(function (s) {
          if (s && s.name && srcNames.indexOf(s.name) === -1) srcNames.push(s.name);
        });
      });
      const rows = flatFields(it, tagLabels);
      const result = stats.failed > 0 ? t('exportResultFail') : (stats.total > 0 ? t('exportResultPass') : t('exportResultNone'));
      const rate = stats.total ? (stats.passed / stats.total * 100).toFixed(2) : '';
      const map = {
        // 多批次：这条 item 来自哪个批次（单批次为空串，不影响原有 14 列）
        batch: EXPORT_SCOPE ? (EXPORT_SCOPE.batchLabelOf(it.__batchId) || '') : '',
        tradeId: it.tradeId || '',
        counterpartyTradeId: it.counterpartyItemId || '',
        platformOriTradeId: it.platformOriTradeId || '',
        platform: it.platform || '',
        productCategory: it.productCategory || '',
        product: it.product || '',
        reportChannel: chNames.join(';'),
        sourceChannel: srcNames.join(';'),
        result: result,
        fieldTotal: String(stats.total),
        fieldPassed: String(stats.passed),
        fieldFailed: String(stats.failed),
        passRate: rate,
        uncomparedCount: String(stats.uncompared),
      };
      return { values: map, stats: stats, rows: rows };
    }

    function exportFieldValues(r, tagLabels, tradeId) {
      // 第 4 个参数（批次名）用 arguments 取：函数签名保持不变（单批次调用方无需改动）
      const batch = arguments.length > 3 ? arguments[3] : '';
      const lab = r.userTag ? (tagLabels && tagLabels[r.userTag] != null ? String(tagLabels[r.userTag]) : r.userTag) : '';
      return {
        batch: batch || '',
        tradeId: tradeId || '',
        reportChannel: r.channel || '',
        sourceChannel: r.source || '',
        userTags: lab,
        fieldName: r.field || '',
        eo: r.eo == null ? '' : String(r.eo),
        ao: r.ao == null ? '' : String(r.ao),
        eoUnconverted: r.eoUnconverted == null ? '' : String(r.eoUnconverted),
        aoUnconverted: r.aoUnconverted == null ? '' : String(r.aoUnconverted),
        result: r.result || '',
      };
    }

    // 实际导出列 = 配置允许的列 ∩ 用户勾选的列，**按用户在面板里拖出来的顺序**
    // （配置关闭的列连向导都不显示，所以在 exportItemOrder 里先拦一道；requiredItemColumns 取消不掉）。
    function exportItemCols(st) {
      const required = exportRequiredItemCols();
      return exportItemOrder(st).filter(function (f) {
        return required.indexOf(f[0]) !== -1 || st.itemFields[f[0]] !== false;
      });
    }
    // 字段级输出列 = 配置允许且已勾选的列，按拖拽后的顺序；
    // requiredColumns 与恒携带列永远输出（用户取消不掉）。
    function exportFieldCols(st) {
      const required = exportRequiredCols();
      return exportFieldColOrder(st).filter(function (c) {
        if (c[2] || required.indexOf(c[0]) !== -1) return true;
        return !st.fieldCols || st.fieldCols[c[0]] !== false;
      });
    }

    // 当前勾选的字段名（空集 = 不筛选，全部字段都导）
    function exportChosenFieldNames(st) {
      // 多批次：不同批次的报告字段可能完全不同（如不同产品的批量）→ 不做字段名筛选，
      // 每个 item 按自己的实际字段导出（flatFields）。
      if (EXPORT_SCOPE) return [];
      const list = exportFieldNameList();
      return list.filter(function (n) { return st.fieldNames && st.fieldNames[n] !== false; });
    }

    // 自定义导出目录：校验「相对导出根的子目录」；allowAbsolutePath 为 true 时才允许绝对路径。
    // 返回 ''（合法）/ 'bad'（非法字符或 ..）/ 'abs'（不允许的绝对路径）。
    function exportDirCheck(dir, allowAbs) {
      const s = String(dir == null ? '' : dir).trim();
      if (!s) return '';
      const isAbs = /^[\\/]/.test(s) || /^[A-Za-z]:[\\/]/.test(s);
      if (isAbs) {
        if (!allowAbs) return 'abs';
        // 已开启绝对路径：盘符自己的 ':' 合法，但其余片段仍按 Windows 文件名规则校验；
        // 盘符存不存在 / 有没有写权限本地看不出来，交给服务端策略校验
        const rest = s.replace(/^[A-Za-z]:/, '');
        return /[\u0000-\u001F<>:"|?*]/.test(rest) ? 'bad' : '';
      }
      if (/[<>:"|?*\u0000-\u001F]/.test(s)) return 'bad';
      if (s.split(/[\\/]+/).some(function (x) { return x === '..'; })) return 'bad';
      return '';
    }
    // 与 lib/export-writer.js 的 sheetName() **逐字一致**（Excel sheet 名 / CSV 文件名的清洗规则）：
    // 去掉 []:*?/\<>"| → _、剔除控制字符、去首尾单引号、截到 31 字符、不以点/空格结尾、
    // 避开 Windows 保留名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）、空名回退 Sheet、重名补 -2/-3 后缀。
    // 预览的「文件清单 / 工作表清单」必须用它算出同样的名字，否则用户看到的和落盘的对不上。
    const EXPORT_WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
    function exportSheetName(raw, used) {
      const seen = used || new Set();
      let base = String(raw == null ? '' : raw)
        .replace(/[\[\]:*?/\\<>"|]/g, '_')
        .replace(/[\u0000-\u001F\u007F]/g, '')
        .replace(/^'+|'+$/g, '')
        .slice(0, 31)
        .replace(/[. ]+$/g, '');
      if (!base) base = 'Sheet';
      if (EXPORT_WIN_RESERVED.test(base)) base = '_' + base.slice(0, 30);
      let name = base;
      let i = 2;
      while (seen.has(name.toLowerCase())) {
        const suffix = '-' + i++;
        name = base.slice(0, 31 - suffix.length) + suffix;
      }
      seen.add(name.toLowerCase());
      return name;
    }
    // 导出根的绝对路径（懒加载：打开预览时问一次 /api/export/dir）
    let EXPORT_DIR_ROOT = '';
    let EXPORT_DIR_ROOT_REQ = null;
    function ensureExportRoot() {
      if (EXPORT_DIR_ROOT) return Promise.resolve(EXPORT_DIR_ROOT);
      // 失败/空结果不缓存（接口可能是刚重启的服务、或那一刻网络抖动），下次调用会重试
      if (EXPORT_DIR_ROOT_REQ) return EXPORT_DIR_ROOT_REQ;
      EXPORT_DIR_ROOT_REQ = fetch('/api/export/dir').then(function (r) { return r.json(); }).then(function (j) {
        EXPORT_DIR_ROOT_REQ = null;
        EXPORT_DIR_ROOT = (j && j.ok && j.root) ? String(j.root) : '';
        return EXPORT_DIR_ROOT;
      }).catch(function () {
        EXPORT_DIR_ROOT_REQ = null;
        return '';
      });
      return EXPORT_DIR_ROOT_REQ;
    }
    // 绝对目录：用户直接填的绝对路径，或（导出根 + 子目录）；拿不到时返回 ''（回退到相对文案）
    function exportDirAbs(st) {
      const raw = String((st && st.dir) || '').trim();
      if (/^[\\/]/.test(raw) || /^[A-Za-z]:[\\/]/.test(raw)) return raw.replace(/\\/g, '/');
      if (!EXPORT_DIR_ROOT) return '';
      const sub = raw.replace(/\\/g, '/').replace(/^\.?\/*/, '').replace(/\/+$/, '');
      return sub ? EXPORT_DIR_ROOT.replace(/\/+$/, '') + '/' + sub : EXPORT_DIR_ROOT;
    }
    // 预览/提示用的目录文案：优先绝对路径，拿不到时退回「默认目录（exports）/ 默认目录/子目录」
    function exportDirLabel(st) {
      const abs = exportDirAbs(st);
      if (abs) return abs;
      const cfg = exportCfg();
      const base = cfg.output.dir || 'exports';
      const sub = String((st && st.dir) || '').trim();
      if (!sub) return cfg.output.dir ? base : t('exportPreviewOutputDefault');
      return base + '/' + sub;
    }

    // 预览的「数据量」估算：不为算体积再序列化一遍（也不发第二遍全量数据），
    // 就在「算行」的同一个循环里累加，并且**刻意上浮**——
    // 含非 ASCII 的串一律按 3 字节/字符算（中文恰好 3 字节，中英混排时会偏高）。
    const EXP_NON_ASCII = /[^\x00-\x7F]/;
    const EXP_NEED_QUOTE = /[",\r\n]/;
    // xlsx 是单文件 + deflate：实测 ≈ 0.37×文本 + 0.6 KB/工作表（sheet 越少固定开销占比越高）。
    // 取 0.45 + 0.75 KB/sheet 作上浮系数（实测各规模均偏高 20%～25%，不会低估）。
    const EXP_XLSX_RATIO = 0.45;
    const EXP_XLSX_SHEET_BYTES = 768;
    function exportBytesOf(s) {
      if (!s) return 0;
      return EXP_NON_ASCII.test(s) ? s.length * 3 : s.length;
    }
    // 一行 CSV 的字节数：单元格 + 分隔逗号 + CRLF（要加引号的 +2）
    function exportCsvRowBytes(cells) {
      let n = 0;
      for (let i = 0; i < cells.length; i++) {
        const s = cells[i];
        let b = exportBytesOf(s);
        if (s && (s.charCodeAt(0) === 61 || EXP_NEED_QUOTE.test(s))) b += 2;
        n += b;
      }
      return n + (cells.length > 1 ? cells.length - 1 : 0) + 2;
    }

    // 多批次：这条 item 的批次名（单批次为空串）
    function batchLabelOfItem(it) {
      return EXPORT_SCOPE ? (EXPORT_SCOPE.batchLabelOf(it && it.__batchId) || '') : '';
    }
    // 字段明细的 sheet / 文件名：单批次 = tradeId；多批次 = <批次名>_<tradeId>
    function exportFieldSheetName(it, i) {
      const base = (it && it.tradeId) ? String(it.tradeId) : ('item-' + (i + 1));
      if (!EXPORT_SCOPE) return base;
      const bl = EXPORT_SCOPE.batchLabelOf(it && it.__batchId) || 'batch';
      return bl + '_' + base;
    }

    // 生成要发给服务端的数据（同时用于预览统计）
    function buildExportPayload(st, onProgress) {
      const cfg = exportCfg();
      const targets = exportTargets(st);
      const itemCols = exportItemCols(st);
      const fieldCols = st.fieldLevel ? exportFieldCols(st) : [];
      const nameSet = st.fieldLevel ? exportChosenFieldNames(st) : [];
      const tagLabels = searchTagLabels();
      const header = itemCols.map(function (f) { return t(f[1]); });
      const fieldHeader = fieldCols.map(function (c) { return t(c[1]); });
      const rows = [];
      const fields = [];
      let fieldRowCount = 0;
      // 文本体积（≈ CSV 全部文件之和：items.csv 的 BOM + 表头，每个字段文件同样各一份）
      let textBytes = 3 + exportCsvRowBytes(header);
      const fieldFileBase = fieldCols.length ? 3 + exportCsvRowBytes(fieldHeader) : 0;
      targets.list.forEach(function (it, i) {
        const built = exportItemValues(it, st);
        const rowCells = itemCols.map(function (f) { return built.values[f[0]] == null ? '' : String(built.values[f[0]]); });
        rows.push(rowCells);
        textBytes += exportCsvRowBytes(rowCells);
        if (fieldCols.length) {
          const frows = built.rows
            .filter(function (r) { return !nameSet.length || nameSet.indexOf(r.field) !== -1; })
            .map(function (r) {
              const v = exportFieldValues(r, tagLabels, it.tradeId, batchLabelOfItem(it));
              return fieldCols.map(function (c) { return v[c[0]] == null ? '' : String(v[c[0]]); });
            });
          fieldRowCount += frows.length;
          textBytes += fieldFileBase;
          for (let k = 0; k < frows.length; k++) textBytes += exportCsvRowBytes(frows[k]);
          fields.push({ sheet: exportFieldSheetName(it, i), header: fieldHeader, rows: frows });
        }
        if (onProgress) onProgress(i + 1, targets.list.length);
      });
      const stamp = exportStamp();
      const src = BATCH_STATE.active && BATCH_STATE.active.batchName ? BATCH_STATE.active.batchName
        : (BATCH_STATE.active && BATCH_STATE.active.batchId ? BATCH_STATE.active.batchId : 'default');
      // 预览的 sheet / 文件名：按落盘时的同一规则算出最终名字（清洗 + 重名后缀）
      // xlsx：items sheet 占第一个名；csv：items.csv 固定名、后续 fields_* 不与之撞车
      const itemsSheetName = exportSheetName(t('exportItemsSheet'));
      const nameUsed = new Set();
      if (st.format === 'xlsx') nameUsed.add(itemsSheetName.toLowerCase());
      const sheetNames = fields.map(function (f) { return exportSheetName(f.sheet, nameUsed); });
      return {
        format: st.format,
        baseName: (EXPORT_SCOPE
          ? ('validation_export_multi' + (EXPORT_SCOPE.batchCount || 1) + '_' + stamp)
          : ('validation_export_' + String(src).replace(/[\\/:*?"<>|\s]+/g, '_') + '_' + stamp)).slice(0, 120),
        itemsSheetName: itemsSheetName,
        items: { header: header, rows: rows },
        fields: fields,
        // 预览用（不发服务端）
        meta: {
          range: st.range,
          matchBy: st.matchBy,
          itemCount: targets.list.length,
          fieldRowCount: fieldRowCount,
          sheetCount: fields.length ? fields.length + 1 : 1,
          unmatched: targets.unmatched,
          givenIds: targets.ids.length,
          matchedIds: targets.ids.length - targets.unmatched.length,
          itemColCount: itemCols.length,
          fieldColCount: fieldCols.length,
          // 列名清单（预览里逐列展示，顺序与导出一致）
          itemColTitles: itemCols.map(function (f) { return t(f[1]); }),
          fieldColTitles: fieldCols.map(function (c) { return t(c[1]); }),
          // 字段名范围：没筛字段时按「全部」算
          fieldNameTotal: exportFieldNameList().length,
          fieldNameCount: nameSet.length || exportFieldNameList().length,
          // 输出目录（相对数据根；空 = 默认 exports）
          outputDir: cfg.output.dir || '',
          // 预览清单：xlsx 的工作表名 / csv 的文件名都按 item 顺序生成
          sheetNames: sheetNames,
          // 体积：csv 用文本字节；xlsx 是压缩后的单文件（文本 × 系数 + 每个 sheet 的固定开销）
          dataBytes: Math.round(st.format === 'xlsx'
            ? textBytes * EXP_XLSX_RATIO + (fields.length ? fields.length + 1 : 1) * EXP_XLSX_SHEET_BYTES
            : textBytes),
          warnSheets: Number(cfg.limits.warnSheets) > 0 ? Number(cfg.limits.warnSheets) : 50,
          maxSheets: Number(cfg.limits.maxSheets) > 0 ? Number(cfg.limits.maxSheets) : 500,
        },
      };
    }

    function exportStamp() {
      const d = new Date();
      const p = function (n) { return String(n).padStart(2, '0'); };
      return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
    }

    /* ---------- 数据导出向导（渲染与交互） ---------- */
    // 步骤条：1 选项 → 2 预览 → 3 导出 → 4 完成（第 3 步拿到结果后才点亮第 4 步）
    function expStepsHTML(st) {
      const labels = [t('exportStepOptions'), t('exportStepPreview'), t('exportStepRun'), t('exportStepDone')];
      const active = (st.step === 3 && st.result) ? 4 : st.step;
      return '<ol class="exp-steps">' + labels.map(function (l, i) {
        const n = i + 1;
        const cls = n === active ? ' active' : (n < active ? ' done' : '');
        return '<li class="exp-step' + cls + '"><span class="exp-step-num">' + n + '</span>' + esc(l) + '</li>';
      }).join('') + '</ol>';
    }

    // 一级分区标题（① / ②）
    function expGroupHeadHTML(idx, title, note) {
      return '<div class="exp-group-head"><span class="exp-group-idx">' + idx + '</span>' +
        '<h4>' + esc(title) + '</h4>' +
        (note ? '<span class="exp-group-note">' + esc(note) + '</span>' : '') +
      '</div>';
    }

    // 可选卡片（单选项）：整块可点，选中态靠 .on
    function expOptHTML(name, value, label, note, on) {
      return '<label class="exp-opt' + (on ? ' on' : '') + '">' +
        '<input type="radio" name="' + name + '" value="' + value + '"' + (on ? ' checked' : '') + '>' +
        '<span class="exp-opt-main"><b>' + esc(label) + '</b>' +
          (note ? '<i>' + esc(note) + '</i>' : '') + '</span>' +
      '</label>';
    }

    // 「导出字段」双栏选择器：左待选（多选）、中添加/移除、右已选（序号 + 拖拽排序 + ✕）
    // 只做筛选：勾上的字段才会进字段明细（一个都不选时按「全部」处理）。
    // 「导出字段」：左边只列**还没选**的字段（点一下即加入右侧，加入后从左边消失）；
    // 中间 ↦ / ↤ 批量；右边已选按顺序排列，序号 + 名称 + ↑ ↓ ✕（首/末行方向键禁用）。
    function expFieldsPickHTML(st) {
      const all = exportFieldNameList();
      const pickH = exportPickApplied(st);
      const listStyle = ' style="height:' + pickH + 'px"';
      const isOn = function (k) { return st.fieldNames[k] !== false; };
      const chosen = (st.fieldNameOrder || []).filter(function (k) { return all.indexOf(k) !== -1 && isOn(k); });
      all.forEach(function (k) { if (isOn(k) && chosen.indexOf(k) === -1) chosen.push(k); });
      const avail = all.filter(function (k) { return !isOn(k); });
      const chip = function (k) {
        return '<button type="button" class="exp-availchip' +
          '" data-exp-pickone="names" data-key="' + esc(k) + '"' +
          ' title="' + esc(t('exportPickAdd')) + '">' + esc(k) + '</button>';
      };
      const row = function (k, i, total) {
        const upOff = i === 0;
        const downOff = i === total - 1;
        return '<div class="exp-row" draggable="true" data-exp-row="names" data-key="' + esc(k) + '">' +
          '<span class="exp-row-idx">' + (i + 1) + '</span>' +
          '<span class="exp-row-name" title="' + esc(k) + '">' + esc(k) + '</span>' +
          '<span class="exp-row-acts">' +
            '<button type="button" class="exp-row-btn" data-exp-move="up" data-key="' + esc(k) + '" title="' + esc(t('exportMoveUp')) + '"' + (upOff ? ' disabled' : '') + '>↑</button>' +
            '<button type="button" class="exp-row-btn" data-exp-move="down" data-key="' + esc(k) + '" title="' + esc(t('exportMoveDown')) + '"' + (downOff ? ' disabled' : '') + '>↓</button>' +
            '<button type="button" class="exp-row-btn exp-row-x" data-exp-row-rm="names" data-key="' + esc(k) + '" title="' + esc(t('exportPickRemove')) + '">✕</button>' +
          '</span>' +
        '</div>';
      };
      return '<div class="exp-pick2 exp-pick2-chips" data-exp-pick="names">' +
        '<div class="exp-pick2-body">' +
          '<div class="exp-pick2-col">' +
            '<div class="exp-pick-title">' + esc(t('exportPickAvailable')) + '<b class="exp-pick-num">' + avail.length + '</b></div>' +
            '<div class="exp-chiplist" data-exp-chiplist' + listStyle + '>' + (avail.length
              ? avail.map(chip).join('')
              : '<div class="exp-row-empty">' + esc(t('exportPickAllChosen')) + '</div>') + '</div>' +
          '</div>' +
          '<div class="exp-pick-mid">' +
            '<button type="button" class="exp-arrow" data-exp-add-all="names" title="' + esc(t('exportPickAddAll')) + '" aria-label="' + esc(t('exportPickAddAll')) + '">→</button>' +
            '<button type="button" class="exp-arrow" data-exp-remove-all="names" title="' + esc(t('exportPickRemoveAll')) + '" aria-label="' + esc(t('exportPickRemoveAll')) + '">←</button>' +
          '</div>' +
          '<div class="exp-pick2-col">' +
            '<div class="exp-pick-title">' + esc(t('exportPickChosen')) +
              '<b class="exp-pick-num">' + chosen.length + '</b></div>' +
            '<div class="exp-rows" data-exp-rows="names"' + listStyle + '>' + (chosen.length
              ? chosen.map(function (k, i) { return row(k, i, chosen.length); }).join('')
              : '<div class="exp-row-empty">' + esc(t('exportPickEmpty')) + '</div>') + '</div>' +
          '</div>' +
        '</div>' +
        // 卡片下边框：按住上下拖动调整上面两个列表的可见高度（双击复位）
        '<div class="exp-resize" data-exp-resize="pick" title="' + esc(t('exportResizeHint')) + '"></div>' +
      '</div>';
    }

    // 「明细列」：简单复选框（含恒携带列）。requiredColumns 与恒携带列的复选框置灰、不可取消。
    // 顺序可拖拽调整（导出明细按这个顺序）。
    function expColChecksHTML(st) {
      const required = exportRequiredCols();
      const items = exportFieldColOrder(st);
      const locked = function (c) { return c[2] || required.indexOf(c[0]) !== -1; };
      return '<div class="exp-colchecks">' +
        '<div class="exp-checks">' + items.map(function (c) {
          const req = locked(c);
          const checked = req || st.fieldCols[c[0]] !== false;
          return '<label class="exp-check' + (req ? ' exp-check-fixed' : '') + (checked ? ' on' : '') + '" draggable="true"' +
            ' data-exp-drag="col" data-key="' + c[0] + '" title="' + esc(t('exportDragHint')) + '">' +
            '<input type="checkbox" data-exp-fieldcol="' + c[0] + '"' + (checked ? ' checked' : '') + (req ? ' disabled' : '') + '>' +
            '<span>' + esc(t(c[1])) + '</span>' +
          '</label>';
        }).join('') + '</div>' +
      '</div>';
    }

    function expFieldPickerHTML(st) {
      if (!st.fieldLevel) return '';
      // 上面：明细列（复选框）；下面：导出字段（双栏选择）
      // 多批次：不同批次的报告字段可能完全不同 → 不做自定义字段选择（待选 / 已选双栏去掉），
      // 字段明细固定导出全部字段，导出时按每个 item / 批次实际拥有的字段读。
      if (EXPORT_SCOPE) return expColChecksHTML(st) + expFieldsAllNoteHTML();
      return expColChecksHTML(st) + expFieldsPickHTML(st);
    }
    // 多批次字段明细的说明（取代原来的待选 / 已选双栏选择器）
    function expFieldsAllNoteHTML() {
      return '<div class="exp-fields-all">' +
        '<span class="exp-fields-all-ico" aria-hidden="true">ⓘ</span>' +
        '<span>' + esc(t('exportFieldsAllMulti')) + '</span>' +
      '</div>';
    }

    // 导出格式卡片的图标（内联 SVG，离线可用）
    const EXPORT_ICON_XLSX = '<svg viewBox="0 0 40 40" width="38" height="38" aria-hidden="true">' +
      '<rect x="3" y="3" width="34" height="34" rx="8" fill="#107C41"/>' +
      '<path d="M13 13 L27 27 M27 13 L13 27" stroke="#fff" stroke-width="3.6" stroke-linecap="round"/></svg>';
    const EXPORT_ICON_CSV = '<svg viewBox="0 0 40 40" width="38" height="38" aria-hidden="true">' +
      '<path d="M9 3h14l9 9v25a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="#4472C4"/>' +
      '<path d="M23 3l9 9h-9z" fill="#AFC6EC"/>' +
      '<path d="M12 19h15M12 25h15M12 31h10" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>';

    function expStep1HTML(st) {
      const cfg = exportCfg();
      // 格式：图标大卡片（左上下拉圈、中间图标、下方两行文字）
      const fmtCard = function (v, ico, title, sub) {
        if (cfg.formats && cfg.formats[v] === false) return '';
        const on = st.format === v;
        return '<label class="exp-fmt' + (on ? ' on' : '') + '">' +
          '<input type="radio" name="expFormat" value="' + v + '"' + (on ? ' checked' : '') + '>' +
          '<span class="exp-fmt-ico">' + ico + '</span>' +
          '<span class="exp-fmt-title">' + esc(title) + '</span>' +
          '<span class="exp-fmt-sub">' + esc(sub) + '</span>' +
        '</label>';
      };
      const rngOpt = function (v, label, note) {
        if (cfg.ranges && cfg.ranges[v] === false) return '';
        return expOptHTML('expRange', v, label, note, st.range === v);
      };
      const matchOpt = function (v, label, note) {
        return expOptHTML('expMatchBy', v, label, note, st.matchBy === v);
      };
      const itemList = exportItemFields().filter(function (f) { return exportItemFieldOn(cfg, f[0]); });
      const itemRequired = exportRequiredItemCols();
      const isOn = function (k) { return itemRequired.indexOf(k) !== -1 || st.itemFields[k] !== false; };
      const picked = itemList.filter(function (f) { return isOn(f[0]); });
      // chip 顺序 = 用户拖拽后的顺序（导出也按这个顺序）；requiredItemColumns 固定勾选、不可取消
      const chips = exportItemOrder(st).map(function (f) {
        const req = itemRequired.indexOf(f[0]) !== -1;
        const on = isOn(f[0]);
        return '<label class="exp-chip' + (on ? ' on' : '') + (req ? ' exp-chip-fixed' : '') + '" draggable="true"' +
          ' data-exp-chip="' + f[0] + '" data-exp-drag="item" data-key="' + f[0] + '"' +
          ' title="' + esc(t('exportDragHint')) + '">' +
          '<input type="checkbox" data-exp-itemfield="' + f[0] + '"' + (on ? ' checked' : '') + (req ? ' disabled' : '') + '>' +
          '<span>' + esc(t(f[1])) + '</span></label>';
      }).join('');
      const needIds = st.range === 'include' || st.range === 'exclude';
      return '<div class="exp-layout">' +
        // 左栏：格式 + 范围（决定「导什么」）
        '<div class="exp-col exp-col-left">' +
          expGroupHeadHTML('①', t('exportGroupBasic')) +
          '<div class="exp-card">' +
            '<div class="exp-card-head"><span class="exp-card-title">' + esc(t('exportFormat')) + '</span></div>' +
            '<div class="exp-fmts">' +
              fmtCard('xlsx', EXPORT_ICON_XLSX, t('exportFormatXlsxTitle'), t('exportFormatXlsxSub')) +
              fmtCard('csv', EXPORT_ICON_CSV, t('exportFormatCsvTitle'), t('exportFormatCsvSub')) +
            '</div>' +
            '<div class="exp-info"><span class="exp-info-ico" aria-hidden="true">i</span>' +
              '<span>' + esc(t('exportFormatHint')) + '</span></div>' +
          '</div>' +
          '<div class="exp-card">' +
            '<div class="exp-card-head"><span class="exp-card-title">' + esc(t('exportRange')) + '</span></div>' +
            '<div class="exp-opts">' +
              (EXPORT_SCOPE ? '' : rngOpt('filtered', t('exportRangeFiltered'))) +
              rngOpt('batch', EXPORT_SCOPE ? t('exportRangeAllBatches') : t('exportRangeBatch')) +
              rngOpt('include', t('exportRangeInclude')) + rngOpt('exclude', t('exportRangeExclude')) + '</div>' +
            (needIds
              ? '<div class="exp-ids">' +
                  '<div class="exp-ids-head">' + esc(t('exportMatchBy')) + '</div>' +
                  '<div class="exp-opts exp-opts-inline">' + matchOpt('itemId', t('exportMatchByItemId')) + matchOpt('platformItemId', t('exportMatchByPlatformId')) + '</div>' +
                  '<textarea data-exp-text rows="4" spellcheck="false" placeholder="' + esc(t('exportIdsPlaceholder')) + '">' + esc(st.text) + '</textarea>' +
                '</div>'
              : '') +
          '</div>' +
        '</div>' +
        // 右栏：导出内容（Item 级 / 字段级）
        '<div class="exp-col exp-col-right">' +
          expGroupHeadHTML('②', t('exportGroupContent')) +
          '<div class="exp-card exp-card-item">' +
            '<div class="exp-card-head">' +
              '<span class="exp-badge">' + esc(t('exportLevelItem')) + '</span>' +
            '</div>' +
            '<div class="exp-chips">' + chips + '</div>' +
          '</div>' +
          (cfg.fieldLevel.enabled === false ? '' :
            '<div class="exp-card exp-card-field' + (st.fieldLevel ? ' on' : '') + '">' +
              '<div class="exp-card-head">' +
                '<span class="exp-badge exp-badge-field">' + esc(t('exportLevelField')) + '</span>' +
                '<span class="exp-spacer"></span>' +
                '<label class="exp-switch"><input type="checkbox" data-exp-fieldlevel' + (st.fieldLevel ? ' checked' : '') + '>' +
                  '<span class="exp-switch-track"><i></i></span>' +
                  '<span class="exp-switch-text">' + esc(t('exportFieldLevelOn')) + '</span></label>' +
              '</div>' +
              expFieldPickerHTML(st) +
            '</div>') +
        '</div>' +
      '</div>';
    }

    // 第二步「导出预览」：上方数字卡给规模，下面两列给「导出什么」与「产出什么」。
    // 顺序与导出一致（列名取自实际 payload 的表头），不做完整数据渲染。
    function expStep2HTML(st) {
      const p = st.payload;
      if (!p) return '<div class="empty">' + esc(t('exportPreviewEmpty')) + '</div>';
      const m = p.meta;
      const isXlsx = st.format === 'xlsx';
      const fileCount = m.fieldColCount ? m.itemCount + 1 : 1;
      const rangeKey = (m.range === 'batch' && EXPORT_SCOPE) ? 'exportRangeAllBatches'
        : ({ batch: 'exportRangeBatch', include: 'exportRangeInclude', exclude: 'exportRangeExclude', filtered: 'exportRangeFiltered' }[m.range] || 'exportRangeBatch');
      const needIds = m.range === 'include' || m.range === 'exclude';
      const warns = [];
      if (m.unmatched.length) {
        warns.push('<div class="exp-warn">' + esc(t('exportUnmatched').replace('{n}', String(m.unmatched.length)).replace('{list}', m.unmatched.slice(0, 10).join('、') + (m.unmatched.length > 10 ? ' …' : ''))) + '</div>');
      }
      if (!m.itemCount) warns.push('<div class="exp-warn exp-warn-bad">' + esc(t('exportNoItems')) + '</div>');
      if (isXlsx && m.sheetCount > m.maxSheets) {
        warns.push('<div class="exp-warn exp-warn-bad">' + esc(t('exportTooManySheets').replace('{n}', String(m.sheetCount)).replace('{max}', String(m.maxSheets))) + '</div>');
      } else if (isXlsx && m.sheetCount > m.warnSheets) {
        warns.push('<div class="exp-warn">' + esc(t('exportManySheets').replace('{n}', String(m.sheetCount)).replace('{max}', String(m.warnSheets))) + '</div>');
      }
      const tags = function (list) {
        return list.length
          ? list.map(function (x) { return '<span class="exp-prev-tag">' + esc(x) + '</span>'; }).join('')
          : '<span class="exp-prev-none">' + esc(t('exportPreviewNone')) + '</span>';
      };
      const kv = function (k, v, mono) {
        return '<div class="exp-kv"><span>' + esc(k) + '</span><b' + (mono ? ' class="mono"' : '') + '>' + esc(v) + '</b></div>';
      };
      // 「输出目录」行单独给个 id：输入框边打边更新（不重建面板，避免丢焦点）；绝对路径过长时省略号 + hover 看全
      const kvOut = function (v) {
        return '<div class="exp-kv"><span>' + esc(t('exportPreviewOutput')) + '</span>' +
          '<b class="mono exp-path" id="expOutDir" title="' + esc(v) + '">' + esc(v) + '</b></div>';
      };
      const idLine = needIds
        ? t('exportPreviewIdsLine').replace('{n}', String(m.givenIds)).replace('{m}', String(m.matchedIds))
        : '';
      const cfgOut = exportCfg().output;
      const dirWarn = exportDirCheck(st.dir, cfgOut.allowAbsolutePath === true);
      const dirWarnText = dirWarn === 'abs' ? t('exportDirWarnAbs') : (dirWarn === 'bad' ? t('exportDirWarnBad') : '');
      return warns.join('') +
        '<div class="exp-prev">' +
          '<div class="exp-prev-col">' +
            '<div class="exp-prev-card">' +
              '<div class="exp-prev-head"><span class="exp-badge">' + esc(t('exportLevelItem')) + '</span></div>' +
              '<div class="exp-prev-tags">' + tags(m.itemColTitles) + '</div>' +
              '<div class="exp-prev-sub">' + esc(t('exportPreviewColsInline').replace('{n}', String(m.itemColCount))) + '</div>' +
            '</div>' +
            '<div class="exp-prev-card' + (st.fieldLevel ? '' : ' exp-prev-off') + '">' +
              '<div class="exp-prev-head"><span class="exp-badge exp-badge-field">' + esc(t('exportLevelField')) + '</span></div>' +
              '<div class="exp-prev-tags">' + tags(m.fieldColTitles) + '</div>' +
              '<div class="exp-prev-sub">' + esc(t('exportPreviewColsInline').replace('{n}', String(m.fieldColCount))) +
                (st.fieldLevel
                  // 多批次不做字段筛选（按各批次实际字段全量导）→ 不展示「已选 / 总数」占比，改用说明
                  ? ' · ' + esc(t(EXPORT_SCOPE ? 'exportFieldsAllMulti' : 'exportPreviewFieldScope').replace('{n}', String(m.fieldNameCount)).replace('{m}', String(m.fieldNameTotal))) +
                    ' · ' + esc(t('exportPreviewFieldRowsInline').replace('{n}', String(m.fieldRowCount)))
                  : '') +
              '</div>' +
            '</div>' +
            // 左下角：自定义导出目录（只留输入框 + 恢复默认：浏览器拿不到“选目录”的绝对路径，选目录没意义）
            '<div class="exp-prev-card exp-dirpick-card">' +
              '<div class="exp-prev-head"><span class="exp-prev-title">' + esc(t('exportDirTitle')) + '</span></div>' +
              '<div class="exp-dirpick">' +
                '<span class="exp-dirpick-ico" aria-hidden="true">▤</span>' +
                '<input type="text" class="exp-dirpick-input' + (dirWarn ? ' bad' : '') + '" data-exp-dir' +
                  ' value="' + esc(st.dir) + '" placeholder="' + esc(cfgOut.dir || 'exports') + '"' +
                  ' spellcheck="false" autocomplete="off">' +
                '<button type="button" class="tool-btn exp-dirpick-btn" data-exp-dir-reset' + (st.dir ? '' : ' disabled') + '>' + esc(t('exportDirReset')) + '</button>' +
              '</div>' +
              '<div class="exp-prev-sub">' + esc(t('exportDirHint').replace('{dir}', cfgOut.dir || 'exports')) +
                (cfgOut.allowAbsolutePath === true ? ' ' + esc(t('exportDirHintAbs')) : '') + '</div>' +
              '<div class="exp-prev-warn" id="expDirWarn"' + (dirWarnText ? '' : ' hidden') + '>' + esc(dirWarnText) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="exp-prev-col">' +
            '<div class="exp-prev-card">' +
              '<div class="exp-prev-head"><span class="exp-prev-title">' + esc(t('exportPreviewFile')) + '</span></div>' +
              kv(t('exportFormat'), isXlsx
                ? t('exportPreviewFormatXlsx').replace('{n}', String(m.sheetCount))
                : t('exportPreviewFormatCsv').replace('{n}', String(fileCount))) +
              kv(t('exportRange'), t(rangeKey) + (idLine ? ' · ' + idLine : '') + ' · ' + t('exportPreviewItemCount').replace('{n}', String(m.itemCount))) +
              (needIds ? kv(t('exportMatchBy'), t(m.matchBy === 'platformItemId' ? 'exportMatchByPlatformId' : 'exportMatchByItemId')) : '') +
              kvOut(exportDirLabel(st)) +
              kv(t('exportPreviewDataSize'), exportSize(m.dataBytes)) +
            '</div>' +
            '<div class="exp-prev-card">' +
              '<div class="exp-prev-head"><span class="exp-prev-title">' + esc(isXlsx ? t('exportPreviewSheetList') : t('exportPreviewFileList')) + '</span></div>' +
              '<div class="exp-prev-tags">' + (function () {
                // 只列前 5 个，剩下的用「… 共 N 个」概括
                const names = isXlsx
                  ? [p.itemsSheetName].concat(m.sheetNames.map(function (s) { return String(s); }))
                  : ['items.csv'].concat(m.sheetNames.map(function (s) { return 'fields_' + String(s) + '.csv'; }));
                const head = names.slice(0, 5).map(function (n) { return '<span class="exp-prev-tag">' + esc(n) + '</span>'; });
                if (names.length > 5) head.push('<span class="exp-prev-none">' + esc(t('exportPreviewMore').replace('{n}', String(names.length))) + '</span>');
                return head.join('');
              })() + '</div>' +
            '</div>' +
          '</div>' +
        '</div>';
    }

    // 失败原因归一到人话：网络类错误（服务没起 / 连接被拒）单独提示，其余原样展示
    function exportErrText(e) {
      const msg = (e && e.message) ? String(e.message) : String(e || '');
      if (!msg) return t('exportErrNetwork');
      if (/failed to fetch|networkerror|load failed|err_connection/i.test(msg)) return t('exportErrNetwork');
      return msg;
    }
    // 进度百分比 → 子阶段序号（1 准备 / 2 生成 / 3 写入 / 4 完成）
    function expRunStageIndex(p) {
      if (p >= 1) return 4;
      if (p >= 0.85) return 3;
      if (p >= 0.3) return 2;
      return 1;
    }

    function expStep3HTML(st) {
      if (st.busy) {
        // 导出进度：标题 + 百分比 + 进度条 + 当前阶段/用时 + 四个子阶段
        const pct = Math.round((st.progress || 0) * 100);
        const cur = expRunStageIndex(st.progress || 0);
        const subs = [t('exportStagePrepare'), t('exportStageBuild'), t('exportStageWrite'), t('exportStageDone')];
        return '<div class="exp-run">' +
          '<div class="exp-run-head">' +
            '<span class="exp-spin" aria-hidden="true"></span>' +
            '<span class="exp-run-title">' + esc(t('exportRunning')) + '</span>' +
            '<b class="exp-run-pct" id="expPct">' + pct + '%</b>' +
          '</div>' +
          '<div class="exp-prog"><div class="exp-prog-bar" id="expBar" style="width:' + pct + '%"></div></div>' +
          '<div class="exp-run-meta">' +
            '<span id="expStage">' + esc(st.stage || '') + '</span>' +
            '<span class="exp-run-elapsed">' + esc(t('exportElapsed')) + ' <b id="expElapsed">0.0s</b></span>' +
          '</div>' +
          '<ol class="exp-substeps">' + subs.map(function (l, i) {
            const n = i + 1;
            const cls = n === cur ? ' active' : (n < cur ? ' done' : '');
            return '<li class="exp-substep' + cls + '"><span>' + n + '</span>' + esc(l) + '</li>';
          }).join('') + '</ol>' +
        '</div>';
      }
      if (st.error) {
        // 失败面板：图标 + 标题 + 可能原因 + 原始信息 + 「返回上一步 / 重试」
        return '<div class="exp-fail">' +
          '<div class="exp-fail-head">' +
            '<span class="exp-fail-ico" aria-hidden="true">!</span>' +
            '<div class="exp-fail-headtext">' +
              '<div class="exp-fail-title">' + esc(t('exportErrTitle')) + '</div>' +
              '<div class="exp-fail-hint">' + esc(t('exportErrHint')) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="exp-fail-msg"><code>' + esc(st.error) + '</code></div>' +
          '<div class="exp-fail-acts">' +
            '<button type="button" class="tool-btn" data-exp-back>' + esc(t('exportBack')) + '</button>' +
            '<button type="button" class="tool-btn primary" data-exp-retry>' + esc(t('exportRetry')) + '</button>' +
          '</div>' +
        '</div>';
      }
      const r = st.result;
      if (!r) return '<div class="empty">' + esc(t('exportNothing')) + '</div>';
      const files = Array.isArray(r.files) ? r.files : [];
      // 服务端没开 features.revealPath 时不渲染「打开目录」按钮（否则点了只会得到 403，静默失败）；
      // 改为把输出目录直接展示出来，用户自己拷到资源管理器里打开。
      const revealOn = !!APP_FEATURES.revealPath;
      const outDir = String(r.baseDir || r.dir || '');
      const totalBytes = files.reduce(function (a, f) { return a + (Number(f.bytes) || 0); }, 0);
      // 只列前 8 个（够看清产物构成），剩下的折成一行文字，不再给长列表加满屏滚动
      const head = files.slice(0, 8);
      const rest = files.length - head.length;
      const fileRows = head.map(function (f) {
        // CSV 多文件时服务端返回 `<baseName>/items.csv`；目录不再展示，这里只显示文件名
        const short = String(f.name || '').split('/').pop();
        return '<div class="exp-file" title="' + esc(f.name) + '">' +
          '<span class="exp-file-ico" aria-hidden="true">' + (/\.xlsx$/i.test(short) ? '▤' : '▦') + '</span>' +
          '<span class="exp-file-nm">' + esc(short) + '</span>' +
          '<span class="exp-file-sz">' + esc(exportSize(f.bytes)) + '</span>' +
        '</div>';
      }).join('');
      // 布局：成功横幅（标题 + 摘要 + 打开目录）→ 文件清单（表头带数量，可滚动）
      // 输出路径：能点「在资源管理器中打开」时不再重复展示；按钮不可用时必须给出来，否则用户无从下手。
      return '<div class="exp-done">' +
        '<div class="exp-done-banner">' +
          '<span class="exp-done-ico" aria-hidden="true">✓</span>' +
          '<div class="exp-done-headtext">' +
            '<div class="exp-done-title">' + esc(t('exportDoneTitle')) + '</div>' +
            '<div class="exp-done-sub">' + esc(t('exportDoneTotal').replace('{n}', String(files.length)).replace('{size}', exportSize(totalBytes))) +
              '<span class="exp-done-fmt">' + esc(st.format === 'xlsx' ? 'Excel (.xlsx)' : 'CSV') + '</span></div>' +
            (revealOn ? '' : '<div class="exp-done-path" title="' + esc(outDir) + '">' + esc(outDir) + '</div>') +
          '</div>' +
          (revealOn ? '<button type="button" class="tool-btn primary exp-done-open" data-exp-open>' + esc(t('exportOpenDir')) + '</button>' : '') +
        '</div>' +
        '<div class="exp-done-note" id="expDoneNote">' + (revealOn ? '' : esc(t('exportOpenDirOff'))) + '</div>' +
        '<div class="exp-filelist">' +
          '<div class="exp-file exp-file-head">' +
            '<span class="exp-file-ico" aria-hidden="true"></span>' +
            '<span class="exp-file-nm">' + esc(t('exportListName')) + '<b class="exp-pick-num">' + files.length + '</b></span>' +
            '<span class="exp-file-sz">' + esc(t('exportListSize')) + '</span>' +
          '</div>' +
          (fileRows || '<div class="exp-row-empty">—</div>') +
          (rest > 0 ? '<div class="exp-file-more" title="' + esc(String(rest)) + '">…</div>' : '') +
        '</div>' +
      '</div>';
    }

    // 文件大小格式化（结果面板用）
    function exportSize(n) {
      const b = Number(n) || 0;
      if (b < 1024) return b + ' B';
      if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
      return (b / 1024 / 1024).toFixed(2) + ' MB';
    }

    function openExportWizard() {
      const st = exportDefaultState();
      // 多批次面板的「开始导出」：选项已提前设好 → 跳过「导出选项」直接进「导出预览」
      if (EXPORT_START_STEP === 2) st.step = 2;
      EXPORT_START_STEP = 1; // 只对本次打开生效
      st.payload = null;
      st.progress = 0;
      st.stage = '';
      // 直接从预览开始时也得先把预览需要的载荷（行数 / sheet 数）算好（同 goNext 的 1→2）
      if (st.step === 2) st.payload = buildExportPayload(st, null);
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop exp-backdrop';
      const paintPane = function () {
        const pane = backdrop.querySelector('#expPane');
        if (!pane) return;
        pane.innerHTML = st.step === 1 ? expStep1HTML(st) : (st.step === 2 ? expStep2HTML(st) : expStep3HTML(st));
        // 预览里要显示绝对路径：根还没拿到时补问一次，拿到后只刷新目录相关文案（不重建面板）
        if (st.step === 2 && !EXPORT_DIR_ROOT) {
          ensureExportRoot().then(function (root) { if (root) syncDirUI(); });
        }
        // 进预览就问一次目录策略（驱动器根 / 系统目录 / 非空目录），有错立刻提示并禁用「开始导出」
        if (st.step === 2) checkDirPolicy();
      };
      // 只刷「壳」：步骤条 + 底部按钮 + 左下提示。选项里的勾选 / 输入不重建，避免失焦与闪烁。
      const render = function () {
        // 导出进行中：弹窗整体进入「锁定」态（✕ 弱化、ESC 不关窗、Tab 不出窗）
        backdrop.setAttribute('data-exp-busy', st.busy ? '1' : '0');
        const closeX = backdrop.querySelector('.modal-close');
        if (closeX) closeX.setAttribute('aria-disabled', st.busy ? 'true' : 'false');
        const stepsBox = backdrop.querySelector('#expSteps');
        if (stepsBox) stepsBox.innerHTML = expStepsHTML(st);
        const foot = backdrop.querySelector('.modal-foot');
        // 第 3 步是结果面板：底部三个按钮不再需要（关闭走右上角 ✕ / 点遮罩），整条 footer 隐藏
        if (foot) foot.hidden = st.step === 3;
        const prev = backdrop.querySelector('[data-exp-prev]');
        const next = backdrop.querySelector('[data-exp-next]');
        const cancel = backdrop.querySelector('[data-exp-cancel]');
        if (prev) prev.hidden = st.step === 1 || st.busy;
        if (cancel) cancel.hidden = st.busy;
        if (next) {
          next.hidden = st.busy;
          next.textContent = st.step === 1 ? t('exportNext') : t('exportStart');
          const noItems = st.step === 2 && st.payload && !st.payload.meta.itemCount;
          const needIds = st.step === 1 && (st.range === 'include' || st.range === 'exclude') && !parseExportIds(st.text).length;
          const tooMany = st.step === 2 && st.format === 'xlsx' && st.payload && st.payload.meta.sheetCount > st.payload.meta.maxSheets;
          // 目录不合法（本地校验 / 服务端策略）也禁用「开始导出」
          const badDir = st.step === 2 && (!!st.dirPolicy || !!exportDirCheck(st.dir, exportCfg().output.allowAbsolutePath === true));
          next.disabled = !!(noItems || needIds || tooMany || badDir);
        }
        // 底部提示只用于报错（如打开目录失败），平时清空
        const note = backdrop.querySelector('#expNote');
        if (note) note.textContent = '';
      };
      const renderAll = function () { paintPane(); render(); };
      // 「导出字段」选择器状态（明细列已改为简单复选框，不再有顺序表）
      const pickMeta = function () {
        return { on: st.fieldNames, order: st.fieldNameOrder, keys: exportFieldNameList() };
      };
      const setPick = function (kind, key, on) {
        const m = pickMeta();
        if (!key || m.keys.indexOf(key) === -1) return;
        m.on[key] = !!on;
        const i = m.order.indexOf(key);
        if (on) {
          if (i === -1) m.order.push(key);
        } else if (i !== -1) {
          m.order.splice(i, 1);
        }
      };
      const movePick = function (kind, fromKey, toKey, after) {
        const m = pickMeta();
        const i = m.order.indexOf(fromKey);
        if (i === -1) return;
        m.order.splice(i, 1);
        let j = toKey == null ? m.order.length : m.order.indexOf(toKey);
        if (j === -1) j = m.order.length;
        else if (after) j += 1;
        m.order.splice(j, 0, fromKey);
      };
      // 上/下移一格（已选字段的 ↑↓ 按钮）
      const moveBy = function (delta, key) {
        const m = pickMeta();
        const i = m.order.indexOf(key);
        const j = i + delta;
        if (i === -1 || j < 0 || j >= m.order.length) return;
        m.order.splice(i, 1);
        m.order.splice(j, 0, key);
      };
      // chip 拖拽排序：item = Item 级列，col = 明细列（导出按这个顺序输出列）
      const moveChip = function (kind, fromKey, toKey, after) {
        const arr = (kind === 'col' ? exportFieldColOrder(st) : exportItemOrder(st)).map(function (c) { return c[0]; });
        const i = arr.indexOf(fromKey);
        if (i === -1) return;
        arr.splice(i, 1);
        let j = arr.indexOf(toKey);
        if (j === -1) j = arr.length;
        else if (after) j += 1;
        arr.splice(j, 0, fromKey);
        if (kind === 'col') st.fieldColOrder = arr; else st.itemOrder = arr;
      };
      // item 级列的就地刷新（勾选后只改 chip 样式，不重建 DOM）
      const syncItemChips = function () {
        const cfg = exportCfg();
        const required = exportRequiredItemCols();
        const list = exportItemFields().filter(function (f) { return exportItemFieldOn(cfg, f[0]); });
        list.forEach(function (f) {
          const on = required.indexOf(f[0]) !== -1 || st.itemFields[f[0]] !== false;
          const chip = backdrop.querySelector('[data-exp-chip="' + f[0] + '"]');
          if (chip) chip.classList.toggle('on', on);
        });
      };
      // 进度 → 子阶段序号（1 准备 / 2 生成 / 3 写入 / 4 完成）
      const setProgress = function (pct, stage) {
        st.progress = pct; st.stage = stage;
        const pctText = Math.round(pct * 100) + '%';
        const bar = backdrop.querySelector('#expBar');
        if (bar) bar.style.width = pctText;
        const pctEl = backdrop.querySelector('#expPct');
        if (pctEl) pctEl.textContent = pctText;
        const el = backdrop.querySelector('#expStage');
        if (el) el.textContent = stage;
        // 子阶段跟着百分比走：已过的打勾、当前的亮起来
        const cur = expRunStageIndex(pct);
        Array.from(backdrop.querySelectorAll('.exp-substep')).forEach(function (li, i) {
          const n = i + 1;
          li.classList.toggle('active', n === cur);
          li.classList.toggle('done', n < cur);
        });
      };
      // 计时器：每 100ms 刷一次「已用 x.xs」，不重建面板
      let runT0 = 0;
      let runTick = 0;
      const startRunClock = function () {
        runT0 = Date.now();
        clearInterval(runTick);
        const paint = function () {
          const el = backdrop.querySelector('#expElapsed');
          if (el) el.textContent = ((Date.now() - runT0) / 1000).toFixed(1) + 's';
        };
        paint();
        runTick = setInterval(paint, 100);
      };
      const stopRunClock = function () { clearInterval(runTick); runTick = 0; };
      const runExport = async function () {
        st.busy = true; st.error = ''; st.result = null; st.progress = 0; st.stage = t('exportStagePrepare');
        renderAll();
        startRunClock();
        const t0 = Date.now();
        // 进度至少展示这么久：小数据量下本来几十毫秒就完事，一闪而过反而让人以为没执行
        const minBusy = 600;
        // 让出两帧，先把"正在导出"画出来（大数据量下生成行是同步循环）
        await new Promise(function (r) { setTimeout(r, 30); });
        try {
          if (isMultiMode()) {
            setProgress(0.05, t('exportStageLoad'));
            await ensureAllLoaded(function (pg) {
              setProgress(0.05 + 0.25 * (pg.total ? pg.done / pg.total : 1), t('exportStageLoad') + ' ' + pg.done + '/' + pg.total);
            });
          }
          setProgress(0.35, t('exportStageBuild'));
          await new Promise(function (r) { setTimeout(r, 10); });
          const payload = buildExportPayload(st, function (done, total) {
            setProgress(0.35 + 0.5 * (total ? done / total : 1), t('exportStageBuild') + ' ' + done + '/' + total);
          });
          setProgress(0.9, t('exportStageWrite'));
          const res = await fetch('/api/export', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ format: payload.format, baseName: payload.baseName, itemsSheetName: payload.itemsSheetName, dir: st.dir || '', items: payload.items, fields: payload.fields }),
          });
          const data = await res.json().catch(function () { return null; });
          if (!res.ok || !data || data.ok !== true) {
            throw new Error((data && data.error) ? data.error : ('HTTP ' + res.status));
          }
          st.result = data;
          st.payload = payload;
          setProgress(1, t('exportStageDone'));
        } catch (e) {
          st.error = exportErrText(e);
        }
        // 成功 / 失败都等够 minBusy：失败来得再快（服务没起、秒回 500）也不会让进度一闪而过，
        // 用户能看到进度停在哪个阶段，再切到失败面板
        const rest = minBusy - (Date.now() - t0);
        if (rest > 0) await new Promise(function (r) { setTimeout(r, rest); });
        stopRunClock();
        st.busy = false;
        saveExportPrefs(st);
        renderAll();
      };
      const goNext = async function () {
        if (st.step === 1) {
          st.step = 2;
          st.payload = buildExportPayload(st, null); // 预览只做统计，不写文件
          renderAll(); // 步骤指示器也要跟着走
          // 预览里要显示导出的**绝对路径**：拿一次导出根再重绘
          ensureExportRoot().then(function () { if (st.step === 2) renderAll(); });
          return;
        }
        if (st.step === 2) {
          // 目录不合法（本地校验 / 服务端策略：驱动器根、系统目录、非空目录）就不写盘
          const local = exportDirCheck(st.dir, exportCfg().output.allowAbsolutePath === true);
          if (local || st.dirPolicy) {
            setExportNote(null, local === 'abs' ? t('exportDirWarnAbs')
              : (local === 'bad' ? t('exportDirWarnBad') : st.dirPolicy));
            return;
          }
          st.step = 3;
          renderAll();
          runExport();
          return;
        }
        backdrop.remove();
        EXPORT_SCOPE = null;
      };
      backdrop.innerHTML =
        '<div class="modal modal-export" role="dialog" aria-modal="true" aria-label="' + esc(t('exportTitle')) + '">' +
          '<div class="modal-head"><h3>' + esc(t('exportTitle')) + '</h3><button class="modal-close" aria-label="' + esc(t('closeLabel')) + '">✕</button></div>' +
          '<div class="modal-body"><div id="expSteps"></div><div id="expPane"></div></div>' +
          '<div class="modal-foot"><span class="exp-note" id="expNote"></span>' +
            '<button type="button" class="tool-btn" data-exp-cancel>' + esc(t('exportCancel')) + '</button>' +
            '<button type="button" class="tool-btn" data-exp-prev>' + esc(t('exportPrev')) + '</button>' +
            '<button type="button" class="tool-btn primary" data-exp-next>' + esc(t('exportNext')) + '</button>' +
          '</div>' +
        '</div>';
      // 第 2 步（多批次「开始导出」直接进预览）得等 syncDirUI / checkDirPolicy 这些 helper 定义完再画：
      // 否则 paintPane → checkDirPolicy() 会踩到 const 的暂时性死区。
      if (st.step !== 2) renderAll();
      // 两个列表的高度（base + 补高）直接写回 DOM，不重建面板
      const applyPickHeights = function () {
        const h = exportPickApplied(st) + 'px';
        Array.from(backdrop.querySelectorAll('.exp-chiplist, .exp-rows')).forEach(function (n) { n.style.height = h; });
      };
      // 右栏「字段级」卡片底部对齐左栏底部：先回到用户设定高度量一次差值，再把差值当作补高加回去。
      // 只在「切换导出范围 / 打开向导 / 开关字段级 / 回到第一步」时算，手动拖动的高度不会被抹掉。
      const fitFieldCard = function () {
        st.pickFit = 0;
        applyPickHeights();
        const left = backdrop.querySelector('.exp-col-left');
        const right = backdrop.querySelector('.exp-col-right');
        if (!left || !right || st.step !== 1 || !st.fieldLevel) return;
        // 高度是小数，量一次可能差 1px；再量几轮把余量补上（只调高，不压缩用户设定的高度）
        for (let i = 0; i < 3; i++) {
          const diff = Math.round(left.getBoundingClientRect().bottom - right.getBoundingClientRect().bottom);
          if (diff <= 0) break;
          st.pickFit += diff;
          applyPickHeights();
        }
      };
      fitFieldCard();

      backdrop.addEventListener('change', function (e) {
        const el = e.target;
        if (el.name === 'expFormat') { st.format = el.value === 'csv' ? 'csv' : 'xlsx'; saveExportPrefs(st); renderAll(); return; }
        // 换范围会增减左侧内容（指定 id 面板），右栏字段级卡片跟着对齐底部
        if (el.name === 'expRange') { st.range = el.value; renderAll(); fitFieldCard(); return; }
        if (el.name === 'expMatchBy') { st.matchBy = el.value === 'platformItemId' ? 'platformItemId' : 'itemId'; saveExportPrefs(st); renderAll(); return; }
        // 勾选 item 级列：就地改 chip 样式 + 计数，不重建 DOM（避免滚动位置与焦点丢失）
        if (el.hasAttribute('data-exp-itemfield')) {
          const key = el.getAttribute('data-exp-itemfield');
          if (exportRequiredItemCols().indexOf(key) !== -1) { el.checked = true; return; }
          st.itemFields[key] = !!el.checked;
          saveExportPrefs(st);
          syncItemChips();
          return;
        }
        if (el.hasAttribute('data-exp-fieldlevel')) { st.fieldLevel = !!el.checked; saveExportPrefs(st); renderAll(); fitFieldCard(); return; }
        // 明细列复选框：requiredColumns 里的列不可取消
        if (el.hasAttribute('data-exp-fieldcol')) {
          const key = el.getAttribute('data-exp-fieldcol');
          if (exportRequiredCols().indexOf(key) !== -1) { el.checked = true; return; }
          st.fieldCols[key] = !!el.checked;
          saveExportPrefs(st);
          renderAll();
        }
      });
      backdrop.addEventListener('input', function (e) {
        // 输入只回写状态 + 刷新底部按钮可用性（重建面板会丢光标）
        if (e.target.hasAttribute('data-exp-text')) { st.text = e.target.value; render(); }
        // 自定义导出目录：边打边更新「输出目录」行与校验提示，不重建面板
        if (e.target.hasAttribute('data-exp-dir')) { st.dir = e.target.value.trim(); syncDirUI(); }
      });
      // 自定义导出目录的联动（输入 / 恢复默认 共用）
      const syncDirUI = function () {
        const allowAbs = exportCfg().output.allowAbsolutePath === true;
        const warn = exportDirCheck(st.dir, allowAbs);
        const input = backdrop.querySelector('[data-exp-dir]');
        if (input) {
          if (input.value !== st.dir) input.value = st.dir;
          input.classList.toggle('bad', !!warn || !!st.dirPolicy);
        }
        const out = backdrop.querySelector('#expOutDir');
        if (out) { out.textContent = exportDirLabel(st); out.title = exportDirLabel(st); }
        const reset = backdrop.querySelector('[data-exp-dir-reset]');
        if (reset) reset.disabled = !st.dir;
        const warnEl = backdrop.querySelector('#expDirWarn');
        if (warnEl) {
          // 本地校验（非法字符 / 相对 ..）优先；否则用服务端策略校验结果（根目录 / 系统目录 / 非空）
          const msg = warn === 'abs' ? t('exportDirWarnAbs')
            : (warn === 'bad' ? t('exportDirWarnBad') : (st.dirPolicy || ''));
          warnEl.textContent = msg;
          warnEl.hidden = !msg;
        }
        // 导出根还没拿到（首次失败 / 接口刚重启）：再问一次，拿到后重算成绝对路径
        if (!EXPORT_DIR_ROOT) {
          ensureExportRoot().then(function (root) { if (root) syncDirUI(); });
        }
        // 服务端策略校验（去抖 350ms）：驱动器根 / 系统目录 / 非空目录
        checkDirPolicy();
      };
      // 目录策略的服务端校验（默认目录一定放行）
      let dirPolicySeq = 0;
      let dirPolicyTimer = 0;
      const checkDirPolicy = function () {
        const seq = ++dirPolicySeq;
        clearTimeout(dirPolicyTimer);
        dirPolicyTimer = setTimeout(function () {
          fetch('/api/export/dir?dir=' + encodeURIComponent(st.dir || '')).then(function (r) { return r.json(); }).then(function (j) {
            if (seq !== dirPolicySeq) return;
            st.dirPolicy = (j && j.ok && j.valid === false) ? dirPolicyText(j.reason, j.reasonText, j.reasonRoot) : '';
            applyDirPolicy();
          }).catch(function () { /* 接口不可用时以本地校验为准 */ });
        }, 350);
      };
      const dirPolicyText = function (reason, fallback, root) {
        if (reason === 'root') return t('exportDirErrRoot');
        if (reason === 'system') return t('exportDirErrSystem');
        if (reason === 'notEmpty') return t('exportDirErrNotEmpty');
        if (reason === 'noDrive') return t('exportDirErrNoDrive').replace('{root}', root || '');
        if (reason === 'forbidden' || reason === 'invalid') return fallback || t('exportDirErrForbidden');
        return fallback || '';
      };
      const applyDirPolicy = function () {
        // 本地校验（非法字符 / 相对 ..）优先；否则用服务端策略结论（根目录 / 系统目录 / 非空）
        const local = exportDirCheck(st.dir, exportCfg().output.allowAbsolutePath === true);
        const msg = local === 'abs' ? t('exportDirWarnAbs')
          : (local === 'bad' ? t('exportDirWarnBad') : (st.dirPolicy || ''));
        const warnEl = backdrop.querySelector('#expDirWarn');
        if (warnEl) { warnEl.textContent = msg; warnEl.hidden = !msg; }
        const input = backdrop.querySelector('[data-exp-dir]');
        if (input) input.classList.toggle('bad', !!msg);
        // 「开始导出」按钮跟着禁用
        const next = backdrop.querySelector('[data-exp-next]');
        if (next && st.step === 2 && !next.hidden) {
          const noItems = !(st.payload && st.payload.meta.itemCount);
          const tooMany = st.format === 'xlsx' && st.payload && st.payload.meta.sheetCount > st.payload.meta.maxSheets;
          next.disabled = !!(noItems || tooMany || msg);
        }
      };
      // 字段级卡片下边框：按住上下拖动调整两个字段列表的可见高度（拖动时不重建 DOM，松手才存偏好）
      let resizeInfo = null;
      backdrop.addEventListener('pointerdown', function (e) {
        const handle = e.target.closest('[data-exp-resize]');
        if (!handle || st.busy) return;
        e.preventDefault();
        const card = backdrop.querySelector('.exp-card-field');
        if (card) card.classList.add('resizing');
        try { handle.setPointerCapture(e.pointerId); } catch (err) {}
        resizeInfo = {
          startY: e.clientY,
          startH: exportPickHeight(st),
          lists: Array.from(backdrop.querySelectorAll('.exp-chiplist, .exp-rows')),
        };
      });
      backdrop.addEventListener('pointermove', function (e) {
        if (!resizeInfo) return;
        // 拖动改的是「用户设定高度」，对齐补高（pickFit）保持不变
        st.pickH = exportClampPickH(resizeInfo.startH + (e.clientY - resizeInfo.startY));
        const h = exportPickApplied(st) + 'px';
        resizeInfo.lists.forEach(function (n) { n.style.height = h; });
      });
      const endResize = function () {
        if (!resizeInfo) return;
        resizeInfo = null;
        const card = backdrop.querySelector('.exp-card-field');
        if (card) card.classList.remove('resizing');
        saveExportPrefs(st);
      };
      backdrop.addEventListener('pointerup', endResize);
      backdrop.addEventListener('pointercancel', endResize);
      backdrop.addEventListener('dblclick', function (e) {
        // 双击下边框：字段列表高度复位（回到默认 150px）
        if (e.target.closest('[data-exp-resize]')) {
          st.pickH = EXP_PICK_H_DEF;
          saveExportPrefs(st);
          renderAll();
          return;
        }
        const sel = e.target.closest('[data-exp-avail]');
        if (!sel) return;
        const kind = sel.getAttribute('data-exp-avail');
        Array.from(sel.selectedOptions || []).forEach(function (o) { setPick(kind, o.value, true); }); // 双击即添加
        saveExportPrefs(st);
        renderAll();
      });

      // 拖拽排序：拖「⠿」行到另一行的上/下半区 → 插到前/后；chip（Item 级列 / 明细列）
      // 之间同样可拖，按水平中心判断插在前还是后。顺序会带到导出产物里。
      let dragInfo = null;
      const chipAfter = function (el, e) {
        const rect = el.getBoundingClientRect();
        if (e.clientY > rect.bottom) return true;
        if (e.clientY < rect.top) return false;
        return e.clientX > rect.left + rect.width / 2;
      };
      backdrop.addEventListener('dragstart', function (e) {
        const row = e.target.closest('.exp-row[draggable="true"]');
        const chip = e.target.closest('[data-exp-drag][draggable="true"]');
        if (row) {
          dragInfo = { type: 'row', kind: row.getAttribute('data-exp-row'), key: row.getAttribute('data-key') };
          row.classList.add('dragging');
        } else if (chip) {
          dragInfo = { type: 'chip', kind: chip.getAttribute('data-exp-drag'), key: chip.getAttribute('data-key') };
          chip.classList.add('dragging');
        } else {
          return;
        }
        try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragInfo.key); } catch (err) {}
      });
      backdrop.addEventListener('dragover', function (e) {
        if (!dragInfo) return;
        if (dragInfo.type === 'row') {
          const row = e.target.closest('.exp-row[draggable="true"]');
          if (!row || row.getAttribute('data-exp-row') !== dragInfo.kind) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          const rect = row.getBoundingClientRect();
          const after = e.clientY > rect.top + rect.height / 2;
          Array.from(backdrop.querySelectorAll('.exp-row.drop-before, .exp-row.drop-after')).forEach(function (n) {
            n.classList.remove('drop-before', 'drop-after');
          });
          row.classList.add(after ? 'drop-after' : 'drop-before');
          return;
        }
        const chip = e.target.closest('[data-exp-drag]');
        if (!chip || chip.getAttribute('data-exp-drag') !== dragInfo.kind) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        Array.from(backdrop.querySelectorAll('[data-exp-drag].drop-before, [data-exp-drag].drop-after')).forEach(function (n) {
          n.classList.remove('drop-before', 'drop-after');
        });
        chip.classList.add(chipAfter(chip, e) ? 'drop-after' : 'drop-before');
      });
      backdrop.addEventListener('drop', function (e) {
        if (!dragInfo) return;
        e.preventDefault();
        const info = dragInfo;
        dragInfo = null;
        if (info.type === 'row') {
          const row = e.target.closest('.exp-row[draggable="true"]');
          if (row && row.getAttribute('data-exp-row') === info.kind) {
            const rect = row.getBoundingClientRect();
            const after = e.clientY > rect.top + rect.height / 2;
            const toKey = row.getAttribute('data-key');
            if (toKey !== info.key) movePick(info.kind, info.key, toKey, after);
          }
        } else {
          const chip = e.target.closest('[data-exp-drag]');
          if (chip && chip.getAttribute('data-exp-drag') === info.kind) {
            const toKey = chip.getAttribute('data-key');
            if (toKey !== info.key) moveChip(info.kind, info.key, toKey, chipAfter(chip, e));
          }
        }
        saveExportPrefs(st);
        renderAll();
      });
      backdrop.addEventListener('dragend', function () {
        dragInfo = null;
        Array.from(backdrop.querySelectorAll('.dragging, .drop-before, .drop-after')).forEach(function (n) {
          n.classList.remove('dragging', 'drop-before', 'drop-after');
        });
      });
      // 导出进行中：键盘也锁在弹窗里 —— Tab 不跑到背景工具栏（那里能点主题 / 语言 / 帮助，
      // 等于「导出时还能操作别的东西」）。挂在 document 上：重绘后焦点落在 body，
      // 事件不会经过弹窗元素；弹窗被移除后自动摘掉（ESC 由全局 keydown 里的 busy 判断拦住）。
      const onExpBusyKey = function (e) {
        if (!document.body.contains(backdrop)) { document.removeEventListener('keydown', onExpBusyKey, true); return; }
        if (!st.busy || e.key !== 'Tab') return;
        e.preventDefault();
        const focusables = Array.prototype.filter.call(
          backdrop.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
          function (el) { return !el.disabled && el.offsetParent !== null; }
        );
        if (!focusables.length) return;
        const i = focusables.indexOf(document.activeElement);
        if (i === -1) { focusables[0].focus(); return; }
        const step = e.shiftKey ? -1 : 1;
        focusables[(i + step + focusables.length) % focusables.length].focus();
      };
      document.addEventListener('keydown', onExpBusyKey, true);
      // 导出面板的关窗入口（✕ / 取消按钮 / ESC 共用）：导出进行中不关；多批次作用域一并清掉
      const closeExp = function () {
        if (st.busy) return;
        backdrop.remove();
        EXPORT_SCOPE = null;
      };
      backdrop.__escClose = closeExp;
      backdrop.addEventListener('click', function (e) {
        // 导出面板只允许显式关闭：右上角 ✕ / 取消按钮 / ESC（点遮罩外的背景不关，避免误点丢进度）
        if (e.target.closest('.modal-close')) { closeExp(); return; }
        const tgt = e.target.closest('button');
        if (!tgt) return;
        if (tgt.hasAttribute('data-exp-cancel')) { closeExp(); return; }
        if (tgt.hasAttribute('data-exp-prev')) { if (st.step > 1 && !st.busy) { st.step -= 1; renderAll(); fitFieldCard(); } return; }
        if (tgt.hasAttribute('data-exp-next')) { if (!tgt.disabled) goNext(); return; }
        // 自定义导出目录：打开原生目录选择 / 恢复默认
        if (tgt.hasAttribute('data-exp-dir-reset')) { st.dir = ''; syncDirUI(); return; }
        if (tgt.hasAttribute('data-exp-row-rm')) {
          setPick(tgt.getAttribute('data-exp-row-rm'), tgt.getAttribute('data-key'), false);
          saveExportPrefs(st);
          renderAll();
          return;
        }
        // 左侧 chip：只出现"还没选"的字段，点一下即加入右侧
        if (tgt.hasAttribute('data-exp-pickone')) {
          setPick('names', tgt.getAttribute('data-key'), true);
          saveExportPrefs(st);
          renderAll();
          return;
        }
        // 已选行的 ↑ / ↓
        if (tgt.hasAttribute('data-exp-move')) {
          moveBy(tgt.getAttribute('data-exp-move') === 'up' ? -1 : 1, tgt.getAttribute('data-key'));
          saveExportPrefs(st);
          renderAll();
          return;
        }
        if (tgt.hasAttribute('data-exp-pick-all') || tgt.hasAttribute('data-exp-pick-none')) {
          const kind = tgt.getAttribute('data-exp-pick-all') || tgt.getAttribute('data-exp-pick-none');
          const on = tgt.hasAttribute('data-exp-pick-all');
          pickMeta(kind).keys.forEach(function (k) { setPick(kind, k, on); });
          saveExportPrefs(st);
          renderAll();
          return;
        }
        if (tgt.hasAttribute('data-exp-add') || tgt.hasAttribute('data-exp-add-all') || tgt.hasAttribute('data-exp-remove-all')) {
          const kind = tgt.getAttribute('data-exp-add') || tgt.getAttribute('data-exp-add-all') || tgt.getAttribute('data-exp-remove-all');
          const all = tgt.hasAttribute('data-exp-add-all') || tgt.hasAttribute('data-exp-remove-all');
          const add = tgt.hasAttribute('data-exp-add') || tgt.hasAttribute('data-exp-add-all');
          if (all) {
            pickMeta(kind).keys.forEach(function (k) { setPick(kind, k, add); });
          } else {
            const sel = backdrop.querySelector('[data-exp-avail="' + kind + '"]');
            Array.from((sel && sel.selectedOptions) || []).forEach(function (o) { setPick(kind, o.value, add); });
          }
          saveExportPrefs(st);
          renderAll();
          return;
        }
        if (tgt.hasAttribute('data-exp-retry')) { runExport(); return; }
        // 失败后回到预览，改目录 / 范围 / 列后重试（第 3 步的 footer 已隐藏）
        if (tgt.hasAttribute('data-exp-back')) {
          if (st.busy) return;
          st.error = ''; st.result = null; st.step = 2;
          renderAll(); fitFieldCard();
          return;
        }
        if (tgt.hasAttribute('data-exp-open')) {
          if (!st.result || !st.result.dir) return;
          tgt.disabled = true;
          fetch('/api/reveal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: st.result.dir }) })
            .then(function (r) { return r.json().catch(function () { return null; }); })
            .then(function (j) {
              tgt.disabled = false;
              // 失败：把原因写到结果面板里的 #expDoneNote（第 3 步 footer 是隐藏的，写到那里用户看不见）
              if (!j || j.ok !== true) {
                const msg = (j && j.code === 'disabled') ? t('exportOpenDirOff')
                  : ((j && j.error) ? t('exportOpenDirFail') + '：' + j.error : t('exportOpenDirFail'));
                setExportNote(tgt, msg);
                return;
              }
              // 成功但用户很可能「看不到窗口」的两种情况，如实说明
              if (j.session === 'services') setExportNote(tgt, t('exportOpenSession0'));
              else if (j.remote === true) setExportNote(tgt, t('exportOpenRemote'));
            })
            .catch(function () { tgt.disabled = false; setExportNote(tgt, t('exportOpenDirFail')); });
        }
      });
      document.body.appendChild(backdrop);
      // 直接进预览（多批次「开始导出」）：此时 helper 都已就绪，补上首次渲染 + 导出根路径重绘
      if (st.step === 2) {
        renderAll();
        ensureExportRoot().then(function () { if (st.step === 2) renderAll(); });
      }
    }

    function setExportNote(btn, msg) {
      const note = document.getElementById('expNote');
      if (note) note.textContent = msg;
      // 第 3 步（结果面板）footer 整条隐藏，同一个提示必须同时写到结果面板里才看得见
      const done = document.getElementById('expDoneNote');
      if (done) done.textContent = msg;
    }

    /* ---------- 多批次（合并统计 / 合并导出） ----------
     * 入口：批次面板工具行（与「重新扫描」同一行）+ 折叠 dock 栏（★ 收藏夹按钮下方）；
     * 与单批次「健康总览」「数据导出」互不影响，但共用同一套「多批次选择器 + 设置 + 预检」。
     * 纯计算在 core.js：sortBatchesForMultiBatch / mergeBatchDatasets / multiBatchPrecheck。 */
    // 多批次状态**不做缓存**：每次打开工作台都是全新的一份 —— 已选批次为空，
    // 允许跨环境 / 重复策略回到 config.multiBatch 的默认值；localStorage 不读也不写。
    // （早期版本存过 reportValidationMultiBatchPrefs.v1，这里顺手抹掉，免得旧偏好残留）
    const MULTI_PREF_KEY_LEGACY = 'reportValidationMultiBatchPrefs.v1';
    let MULTI_CFG = null;                                  // config.multiBatch（可选）
    let MULTI_OPTIONS = { allowCrossEnv: false, dupStrategy: 'none' };
    let MULTI_SELECTED = [];                               // 已选 batchId
    const MULTI_PICKER = { search: '', dateFrom: '', dateTo: '', env: '', tags: [], tagMode: 'any', tagsOpen: false };
    const MULTI_DS = new Map();                            // batchId → 数据集缓存（含 item 文件加载结果）
    // 面板分两个选项卡（统计 / 导出）：每个选项卡有自己的预检结果与「预检 + 开始」两个按钮
    let MULTI_TAB = 'stats';
    const MULTI_PRECHECK = { stats: null, export: null };
    let MULTI_BUSY = false;
    let MULTI_OPTS_AFTER = null;                           // 统计选项窗口「应用」后的回调（多批次面板）

    function multiBatchCfg() {
      const d = (MULTI_CFG && typeof MULTI_CFG === 'object') ? MULTI_CFG : {};
      const lim = (d.limits && typeof d.limits === 'object') ? d.limits : {};
      const pos = function (v, def) { const n = Number(v); return (Number.isFinite(n) && n > 0) ? Math.floor(n) : def; };
      return {
        maxBatches: pos(lim.maxBatches, MULTI_BATCH_LIMIT_DEFAULTS.maxBatches),
        maxItems: pos(lim.maxItems, MULTI_BATCH_LIMIT_DEFAULTS.maxItems),
        cacheBatches: pos(d.cacheBatches, 3),
        allowCrossEnvDefault: d.allowCrossEnvDefault === true,
        duplicateStrategyDefault: MULTI_BATCH_DUP_STRATEGIES.indexOf(d.duplicateStrategyDefault) !== -1 ? d.duplicateStrategyDefault : 'none',
      };
    }
    // 入口 / 按钮显隐：多批次统计与多批次导出各自独立；两个都关时连入口也不出现
    function multiFeatureOn(kind) {
      if (!APP_FEATURES.recentBatches) return false;
      if (kind === 'stats') return APP_FEATURES.multiBatchStats !== false;
      if (kind === 'export') return APP_FEATURES.multiBatchExport !== false;
      return APP_FEATURES.multiBatchStats !== false || APP_FEATURES.multiBatchExport !== false;
    }
    // 多批次统计维度：直接读「统计选项」的统计方式（fields 在多批次看来就是 items）
    function multiStatsDimension() { return HEALTH_OPTS.mode === 'platforms' ? 'platforms' : 'items'; }
    // 每次打开多批次工作台都回默认：已选批次清空 + 选项取 config.multiBatch 的默认值（不缓存）
    function resetMultiState() {
      const cfg = multiBatchCfg();
      MULTI_SELECTED = [];
      MULTI_OPTIONS = { allowCrossEnv: cfg.allowCrossEnvDefault, dupStrategy: cfg.duplicateStrategyDefault };
      try { localStorage.removeItem(storageKey(MULTI_PREF_KEY_LEGACY)); } catch (e) {}
    }
    function multiIndexById() {
      const m = {};
      (BATCHES_INDEX.batches || []).forEach(function (b) { if (b && b.batchId) m[String(b.batchId)] = b; });
      return m;
    }
    // 已选批次的 canonical 顺序（executedAt → date → batchId 升序）；索引里已不存在的追加在末尾
    function multiCanonicalIds() {
      const idx = multiIndexById();
      const present = [];
      const extra = [];
      MULTI_SELECTED.forEach(function (id) {
        const b = idx[id];
        if (b) present.push(b);
        else if (extra.indexOf(id) === -1) extra.push(id);
      });
      const sorted = sortBatchesForMultiBatch(present).map(function (b) { return String(b.batchId); });
      extra.forEach(function (id) { if (sorted.indexOf(id) === -1) sorted.push(id); });
      return sorted;
    }
    function multiBatchName(batchId) {
      const b = multiIndexById()[batchId];
      return b ? (b.batchName || b.batchId || batchId) : String(batchId);
    }
    // 选择器候选：只列「版本兼容且未删除」的批次（搜索 / 日期范围 / 环境 / 标签 复用批次列表面板的同一套匹配）
    function multiPickCandidates() {
      const q = MULTI_PICKER.search.trim().toLowerCase();
      const dateOk = function (v) { return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''; };
      let from = dateOk(String(MULTI_PICKER.dateFrom || '').trim());
      let to = dateOk(String(MULTI_PICKER.dateTo || '').trim());
      // 起止填反了也能用：自动归一成 [min, max]；只填一边 = 开区间；两边相同 = 只要那一天
      if (from && to && from > to) { const tmp = from; from = to; to = tmp; }
      const list = (BATCHES_INDEX.batches || []).filter(function (b) {
        if (!b || b.deleted === true) return false;
        if (!batchCompatible(b)) return false;
        if (q) {
          const hay = ((b.batchName || '') + ' ' + (b.batchId || '') + ' ' + (b.description || '')).toLowerCase();
          if (hay.indexOf(q) === -1) return false;
        }
        if (from || to) {
          const bd = String(b.date || String(b.executedAt || '').slice(0, 10));
          if (!/^\d{4}-\d{2}-\d{2}$/.test(bd)) return false;
          if (from && bd < from) return false;
          if (to && bd > to) return false;
        }
        if (MULTI_PICKER.env && String(b.reportEnv || '') !== MULTI_PICKER.env) return false;
        if (!batchTagMatch(b.tags, MULTI_PICKER.tags, MULTI_PICKER.tagMode)) return false;
        return true;
      });
      return sortBatchesForMultiBatch(list).reverse(); // 新的在前
    }
    function multiPickEnvs() {
      const out = [];
      (BATCHES_INDEX.batches || []).forEach(function (b) {
        if (!b || b.deleted === true || !batchCompatible(b)) return;
        const e = String(b.reportEnv || '').trim();
        if (e && out.indexOf(e) === -1) out.push(e);
      });
      return out.sort();
    }
    function multiPickTags() {
      return batchTagFacets((BATCHES_INDEX.batches || []).filter(function (b) { return b && b.deleted !== true && batchCompatible(b); }));
    }
    // 加载一个批次的完整数据集（多文件模式：把每个 item 的独立文件也全量拉下来）；结果缓存到 MULTI_DS。
    // 失败原因存进 ds.error（预检的 batchLoadFailed 逐条列出）；item 文件个别失败则保留 stub → itemFilesUnloaded 阻断。
    async function multiEnsureBatchLoaded(batch, onStep) {
      const id = String(batch.batchId);
      const cached = MULTI_DS.get(id);
      if (cached && cached.ok) {
        // 命中缓存：刷新它在 Map 里的顺序（Map 插入顺序 = 最久未用→最近使用，缓存淘汰靠它）
        MULTI_DS.delete(id); MULTI_DS.set(id, cached);
        if (onStep) onStep(null);
        return cached;
      }
      const ds = { ok: false, error: '', dataUrl: '', registries: null, ignoreConfig: {}, ignoreMissing: false, items: [], skippedItems: [] };
      MULTI_DS.set(id, ds);
      try {
        const dataUrl = resolveUrl(indexBaseUrl(), batch.dataUrl || '');
        ds.dataUrl = dataUrl;
        const json = await fetchJSON(dataUrl);
        if (!json || !Array.isArray(json.items)) throw new Error(t('multiBatchErrBadData'));
        ds.registries = registriesOf(json);
        // 多文件模式的 stub（没有 channels、带 file）**保持原样**：hydrateItem 会把 channels 补成 []，
        // 那样「item 文件未加载」就看不出来了（预检的 itemFilesUnloaded 靠 channels 不是数组来判定）。
        ds.items = json.items.map(function (it) {
          if (!it || typeof it !== 'object') return it;
          if (!Array.isArray(it.channels) && it.file) return it;
          return hydrateItem(it, ds.registries);
        });
        // skippedItems 走 hydrateDataset（只传空 items，顺便把渠道 / 来源名称补回）
        const hydSkip = hydrateDataset(Object.assign({}, json, { items: [] }));
        ds.skippedItems = Array.isArray(hydSkip.skippedItems) ? hydSkip.skippedItems.slice() : [];
        // 多文件模式：把 item 独立文件拉全（统计前必须全量加载）
        const pending = [];
        ds.items.forEach(function (it, i) { if (it && !Array.isArray(it.channels) && it.file) pending.push(i); });
        if (pending.length) {
          const SIZE = 8;
          for (let k = 0; k < pending.length; k += SIZE) {
            const chunk = pending.slice(k, k + SIZE);
            await Promise.all(chunk.map(async function (i) {
              try {
                const full = await fetchJSON(resolveUrl(dataUrl, ds.items[i].file));
                if (full && typeof full === 'object') ds.items[i] = hydrateItem(full, ds.registries);
              } catch (e) { /* 保留 stub（无 channels）→ 预检 itemFilesUnloaded 阻断 */ }
            }));
            if (onStep) onStep({ done: Math.min(pending.length, k + SIZE), total: pending.length });
          }
        }
        // 批次级忽略配置（失败只记 warn）
        if (batch.ignoreUrl) {
          try {
            const r = await fetch(resolveUrl(indexBaseUrl(), batch.ignoreUrl), { cache: 'no-store' });
            if (r.ok) {
              const norm = normalizeIgnoreConfig(await r.json());
              if (norm) ds.ignoreConfig = norm; else ds.ignoreMissing = true;
            } else ds.ignoreMissing = true;
          } catch (e) { ds.ignoreMissing = true; }
        }
        ds.ok = true;
      } catch (e) {
        ds.ok = false;
        ds.error = String((e && e.message) || e || 'load failed');
      }
      return ds;
    }
    async function multiLoadSelected(onProgress) {
      const idx = multiIndexById();
      const ids = multiCanonicalIds().filter(function (id) {
        const b = idx[id];
        return b && b.deleted !== true && batchCompatible(b);
      });
      // 缓存裁剪：选中集合之外的旧数据集按「最久未用」淘汰；总上限 = max(选中数, config.multiBatch.cacheBatches)
      const cap = Math.max(ids.length, multiBatchCfg().cacheBatches);
      const keep = {};
      ids.forEach(function (id) { keep[id] = true; });
      Array.from(MULTI_DS.keys()).forEach(function (k) {
        if (keep[k]) return;
        if (MULTI_DS.size <= cap) return;
        MULTI_DS.delete(k);
      });
      for (let k = 0; k < ids.length; k++) {
        const b = idx[ids[k]];
        const nm = b.batchName || b.batchId;
        if (onProgress) onProgress(t('multiBatchNoteLoading').replace('{name}', String(nm)).replace('{done}', String(k)).replace('{total}', String(ids.length)));
        await multiEnsureBatchLoaded(b, function (p) {
          if (!p || !onProgress) return;
          onProgress(t('multiBatchNoteLoadingItems').replace('{name}', String(nm)).replace('{done}', String(p.done)).replace('{total}', String(p.total)));
        });
      }
    }
    async function multiRunPrecheck(dimension, onProgress) {
      await multiLoadSelected(onProgress);
      const idx = multiIndexById();
      const ids = multiCanonicalIds();
      const datasets = {};
      const loadErrors = {};
      const ignoreMissing = {};
      ids.forEach(function (id) {
        const ds = MULTI_DS.get(id);
        if (!ds) return;
        if (ds.ok) {
          datasets[id] = { items: ds.items, skippedItems: ds.skippedItems };
          if (ds.ignoreMissing) ignoreMissing[id] = true;
        } else loadErrors[id] = ds.error || 'load failed';
      });
      const cfg = multiBatchCfg();
      return multiBatchPrecheck({
        selectedIds: ids,
        indexById: idx,
        compatibleApiVersions: COMPATIBLE_API_VERSIONS,
        options: { allowCrossEnv: MULTI_OPTIONS.allowCrossEnv, dupStrategy: MULTI_OPTIONS.dupStrategy, dimension: dimension === 'platforms' ? 'platforms' : 'items' },
        datasets: datasets,
        loadErrors: loadErrors,
        ignoreMissing: ignoreMissing,
        limits: { maxBatches: cfg.maxBatches, maxItems: cfg.maxItems },
      });
    }
    function multiStrategyText(s) {
      return s === 'newest' ? t('mbStrategyNewest') : (s === 'oldest' ? t('mbStrategyOldest') : t('mbStrategyNone'));
    }
    // 预检 finding 的文案（逐项）
    function multiBatchFindingText(f) {
      if (!f) return '';
      const p = f.params || {};
      const names = function (list) {
        const l = (list || []).map(multiBatchName);
        return l.slice(0, 3).join('、') + (l.length > 3 ? ' …' : '');
      };
      switch (f.code) {
        case 'noSelection': return t('mbNoSelection').replace('{n}', String(p.n || 0));
        case 'tooManyBatches': return t('mbTooManyBatches').replace('{n}', String(p.n || 0)).replace('{max}', String(p.max || 0));
        case 'batchMissing': return t('mbBatchMissing').replace('{n}', String(p.count || 0)).replace('{list}', names(f.batchIds));
        case 'batchDeleted': return t('mbBatchDeleted').replace('{n}', String(p.count || 0)).replace('{list}', names(f.batchIds));
        case 'batchIncompat': return t('mbBatchIncompat').replace('{n}', String(p.count || 0)).replace('{list}', names(f.batchIds));
        case 'batchNoEnv': return t('mbBatchNoEnv').replace('{n}', String(p.count || 0)).replace('{list}', names(f.batchIds));
        case 'mixedVersions': return t('mbMixedVersions').replace('{list}', (p.detail || []).map(function (d) { return 'v' + d.version + ' ×' + d.count; }).join('、'));
        case 'crossEnv': return t('mbCrossEnv').replace('{envs}', (p.envs || []).join(' / ')).replace('{list}', names(f.batchIds));
        case 'crossEnvAllowed': return t('mbCrossEnvAllowed').replace('{envs}', (p.envs || []).join(' / '));
        case 'batchLoadFailed': return t('mbBatchLoadFailed').replace('{n}', String(p.count || 0)).replace('{list}', names(f.batchIds));
        case 'batchNotLoaded': return t('mbBatchNotLoaded').replace('{n}', String(p.count || 0)).replace('{list}', names(f.batchIds));
        case 'itemFilesUnloaded': return t('mbItemFilesUnloaded').replace('{n}', String(p.count || 0)).replace('{list}', (p.detail || []).map(function (d) { return multiBatchName(d.batchId) + ' ×' + d.n; }).join('、'));
        case 'ignoreConfigMissing': return t('mbIgnoreConfigMissing').replace('{n}', String(p.count || 0)).replace('{list}', names(f.batchIds));
        case 'dupItems': return t('mbDupItems').replace('{count}', String(p.count || 0)).replace('{items}', String(p.items || 0)).replace('{list}', (p.samples || []).join('、'));
        case 'dupResolved': return t('mbDupResolved').replace('{strategy}', multiStrategyText(p.strategy)).replace('{count}', String(p.count || 0)).replace('{groups}', String(p.groups || 0));
        case 'dupStrategyIdle': return t('mbDupStrategyIdle').replace('{strategy}', multiStrategyText(p.strategy));
        case 'dataErrors': return t('mbDataErrors').replace('{badIds}', String(p.badIds || 0)).replace('{badNames}', String(p.badNames || 0)).replace('{dupIds}', String(p.dupIds || 0));
        case 'msgRefErrors': return t('mbMsgRefErrors').replace('{n}', String(p.count || 0));
        case 'platformConflicts': return t('mbPlatformConflicts').replace('{n}', String(p.count || 0));
        case 'platformPidAcrossBatches': return t('mbPidAcrossBatches').replace('{n}', String(p.count || 0));
        case 'skippedItems': return t('mbSkippedItems').replace('{n}', String(p.count || 0));
        case 'noItems': return t('mbNoItems');
        case 'tooManyItems': return t('mbTooManyItems').replace('{n}', String(p.n || 0)).replace('{max}', String(p.max || 0));
        default: return f.code || '';
      }
    }
    // 批次卡片：与主界面批次列表同一套结构与样式（.batch-item + .bi-top/.bi-name/.bi-time/.bi-desc/.bi-badges），
    // 两侧列表不再自己画一种紧凑行（需求 6）；勾选框 / 移除按钮作为卡片自己的动作区。
    function multiCardHTML(b, opts) {
      const o = opts || {};
      const id = String(b.batchId);
      const desc = (typeof b.description === 'string' && b.description.trim()) ? b.description.trim() : '';
      const descLine = desc.split('\n')[0].trim();
      return '<div class="batch-item mb-card-item' + (o.on ? ' active' : '') + '" data-mb-id="' + esc(id) + '" role="button" tabindex="0">' +
        '<div class="bi-top">' +
          (o.check ? '<input type="checkbox" class="mb-card-check"' + (o.on ? ' checked' : '') + ' data-mb-check="' + esc(id) + '" aria-label="' + esc(b.batchName || b.batchId) + '">' : '') +
          '<span class="bi-name">' + esc(b.batchName || b.batchId) + '</span>' +
          (o.actions || '') +
        '</div>' +
        '<div class="bi-time">' + esc(formatBatchTime(b.executedAt)) + (b.reportEnv ? ' · ' + esc(b.reportEnv) : '') + '</div>' +
        (descLine ? '<div class="bi-desc" title="' + esc(desc) + '">' + esc(descLine) + '</div>' : '') +
        '<div class="bi-badges">' + batchBadgesHTML(b, { withItems: true }) + '</div>' +
      '</div>';
    }
    function multiListHTML() {
      const cand = multiPickCandidates();
      if (!cand.length) return '<div class="empty">' + esc(t('multiBatchEmptyList')) + '</div>';
      return cand.map(function (b) {
        const id = String(b.batchId);
        return multiCardHTML(b, { on: MULTI_SELECTED.indexOf(id) !== -1, check: true });
      }).join('');
    }
    function multiSelHTML() {
      const ids = multiCanonicalIds();
      if (!ids.length) return '<div class="empty">' + esc(t('multiBatchNoneSelected')) + '</div>';
      const idx = multiIndexById();
      const rm = function (id) {
        return '<button type="button" class="bi-del mb-card-rm" data-mb-rm="' + esc(id) + '" title="' + esc(t('multiBatchRemove')) + '" aria-label="' + esc(t('multiBatchRemove')) + '">✕</button>';
      };
      return ids.map(function (id) {
        const b = idx[id];
        // 索引里已经没有的批次（已删除/被清掉）：只给名字与移除按钮，不去假设它的元数据
        if (!b) return '<div class="batch-item mb-card-item active deleted" data-mb-id="' + esc(id) + '">' +
          '<div class="bi-top"><span class="bi-name">' + esc(id) + '</span>' + rm(id) + '</div></div>';
        return multiCardHTML(b, { on: true, actions: rm(id) });
      }).join('');
    }
    // 「重复 Item 处理」：只在预检检测到重复（dupItems / dupResolved）或已选了策略时才显示；
    // 默认（还没预检 / 没有重复）整张卡不出现。
    function multiDupVisible() {
      if (MULTI_OPTIONS.dupStrategy !== 'none') return true;
      return ['stats', 'export'].some(function (k) {
        const r = MULTI_PRECHECK[k];
        return !!(r && Array.isArray(r.findings) && r.findings.some(function (f) {
          return f.code === 'dupItems' || f.code === 'dupResolved';
        }));
      });
    }
    // 「选项」卡：只放重复 Item 处理（跨环境开关在选择器筛选行的右侧）；
    // 无可见项时返回空串（调用方据此隐藏整张卡）。
    function multiSettingsHTML() {
      if (!multiDupVisible()) return '';
      const o = MULTI_OPTIONS;
      return '<div class="mb-card-head"><b>' + esc(t('multiBatchSettings')) + '</b></div>' +
        '<div class="mb-set-grid">' +
          '<div class="mb-set-field">' +
            '<div class="mb-set-title">' + esc(t('multiBatchDupTitle')) + '</div>' +
            '<div class="mb-set-opts">' +
              '<label class="mb-check"><input type="checkbox" data-mb-dup="newest"' + (o.dupStrategy === 'newest' ? ' checked' : '') + '> ' + esc(t('multiBatchDupNewest')) + '</label>' +
              '<label class="mb-check"><input type="checkbox" data-mb-dup="oldest"' + (o.dupStrategy === 'oldest' ? ' checked' : '') + '> ' + esc(t('multiBatchDupOldest')) + '</label>' +
            '</div>' +
          '</div>' +
        '</div>';
    }
    // 「选项」卡的显隐：预检后可能才冒出重复项，所以预检完也要刷一次
    function multiRefreshOptions(backdrop) {
      const setEl = backdrop.querySelector('#mbSettingsBox');
      if (!setEl) return;
      const html = multiSettingsHTML();
      setEl.innerHTML = html;
      setEl.hidden = !html;
    }
    function multiTagPanelHTML() {
      if (!MULTI_PICKER.tagsOpen) return '';
      const tags = multiPickTags();
      return '<div class="mb-tagpanel">' +
        '<div class="mb-tagmode">' +
          '<button type="button" class="mb-tagmode-btn' + (MULTI_PICKER.tagMode === 'any' ? ' active' : '') + '" data-mb-tagmode="any" title="' + esc(t('multiBatchTagAnyTip')) + '">' + esc(t('multiBatchTagAny')) + '</button>' +
          '<button type="button" class="mb-tagmode-btn' + (MULTI_PICKER.tagMode === 'all' ? ' active' : '') + '" data-mb-tagmode="all" title="' + esc(t('multiBatchTagAllTip')) + '">' + esc(t('multiBatchTagAll')) + '</button>' +
          '<button type="button" class="mb-tagclear" data-mb-tagclear' + (MULTI_PICKER.tags.length ? '' : ' disabled') + '>' + esc(t('multiBatchTagsClear')) + '</button>' +
        '</div>' +
        '<div class="mb-taglist">' + (tags.length ? tags.map(function (f) {
          const on = MULTI_PICKER.tags.indexOf(f.tag) !== -1;
          return '<button type="button" class="mb-tag' + (on ? ' on' : '') + '" data-mb-tag="' + esc(f.tag) + '">' + esc(f.tag) + ' <span>' + f.count + '</span></button>';
        }).join('') : '<span class="mb-dim">' + esc(t('multiBatchNoTags')) + '</span>') + '</div>' +
      '</div>';
    }
    // 预检结果（stats / export 两个选项卡各自一份）
    function multiPrecheckHTML(kind) {
      const r = MULTI_PRECHECK[kind === 'export' ? 'export' : 'stats'];
      if (!r) return '<div class="mb-dim">' + esc(t('multiBatchPrecheckHint')) + '</div>';
      if (!r.findings.length) return '<div class="mb-finding mb-ok"><span class="mb-f-ico">✓</span><span>' + esc(t('multiBatchPrecheckOk')) + '</span></div>';
      return r.findings.map(function (f) {
        const ico = f.level === 'block' ? '✕' : (f.level === 'warn' ? '!' : 'i');
        return '<div class="mb-finding mb-' + f.level + '"><span class="mb-f-ico">' + ico + '</span><span>' + esc(multiBatchFindingText(f)) + '</span></div>';
      }).join('');
    }
    // 两个选项卡（统计 / 导出）：功能开关关掉的那个选项卡不出现
    function multiActiveTab() {
      if (MULTI_TAB === 'stats' && multiFeatureOn('stats')) return 'stats';
      if (MULTI_TAB === 'export' && multiFeatureOn('export')) return 'export';
      return multiFeatureOn('stats') ? 'stats' : 'export';
    }
    function multiTabsHTML() {
      const cur = multiActiveTab();
      const tabs = [];
      if (multiFeatureOn('stats')) tabs.push({ key: 'stats', label: t('multiBatchTabStats') });
      if (multiFeatureOn('export')) tabs.push({ key: 'export', label: t('multiBatchTabExport') });
      return '<div class="mb-tabs" role="tablist">' + tabs.map(function (x) {
        return '<button type="button" class="mb-tab' + (x.key === cur ? ' active' : '') + '" role="tab" data-mb-tab="' + x.key + '" aria-selected="' + (x.key === cur ? 'true' : 'false') + '">' + esc(x.label) + '</button>';
      }).join('') + '</div>';
    }
    // 每个选项卡 = 自己的预检结果 + 一个预检按钮 + 一个选项按钮 + 一个开始按钮（需求 2）；
    // 「统计选项」/「导出选项」都摆在「开始」的左边（需求 1 / 2）。
    function multiPanesHTML() {
      const cur = multiActiveTab();
      const panes = [];
      if (multiFeatureOn('stats')) {
        const dim = multiStatsDimension();
        panes.push('<section class="mb-pane" data-mb-pane="stats"' + (cur === 'stats' ? '' : ' hidden') + '>' +
          '<div class="mb-pane-opts">' +
            '<span class="mb-set-label">' + esc(t('multiBatchDim')) + '</span>' +
            '<span class="mb-dim-value" id="mbStatDim">' + esc(dim === 'platforms' ? t('multiBatchDimPlatforms') : t('multiBatchDimItems')) + '</span>' +
            '<span class="mb-dim">' + esc(t('multiBatchDimFromOpts')) + '</span>' +
          '</div>' +
          '<div class="mb-card mb-precheck-card">' +
            '<div class="mb-card-head"><b>' + esc(t('multiBatchPrecheckTitle')) + '</b></div>' +
            '<div id="mbPreStats">' + multiPrecheckHTML('stats') + '</div>' +
          '</div>' +
          '<div class="mb-pane-foot">' +
            '<button type="button" class="tool-btn mb-pre-btn" data-mb-precheck="stats">' + esc(t('multiBatchPrecheck')) + '</button>' +
            (healthOptsAnyVisible(HEALTH_OPTS)
              ? '<button type="button" class="tool-btn primary mb-opts-btn" data-mb-hosts>' + esc(t('healthOptionsTitle')) + ' <span aria-hidden="true">⚙</span></button>'
              : '') +
            '<button type="button" class="tool-btn primary" data-mb-stats>' + esc(t('multiBatchStartStats')) + '</button>' +
          '</div>' +
        '</section>');
      }
      if (multiFeatureOn('export')) {
        panes.push('<section class="mb-pane" data-mb-pane="export"' + (cur === 'export' ? '' : ' hidden') + '>' +
          '<div class="mb-card mb-precheck-card">' +
            '<div class="mb-card-head"><b>' + esc(t('multiBatchPrecheckTitle')) + '</b></div>' +
            '<div id="mbPreExport">' + multiPrecheckHTML('export') + '</div>' +
          '</div>' +
          '<div class="mb-pane-foot">' +
            '<button type="button" class="tool-btn mb-pre-btn" data-mb-precheck="export">' + esc(t('multiBatchPrecheck')) + '</button>' +
            '<button type="button" class="tool-btn primary mb-opts-btn" data-mb-expopts>' + esc(t('multiBatchExpOptions')) + ' <span aria-hidden="true">⚙</span></button>' +
            '<button type="button" class="tool-btn primary" data-mb-export>' + esc(t('multiBatchStartExport')) + '</button>' +
          '</div>' +
        '</section>');
      }
      return panes.join('');
    }
    function multiSyncButtons(backdrop) {
      const any = MULTI_SELECTED.length >= 1;
      // 预检未完成 / 未通过（含改选择 / 改设置 / 改统计选项把它作废）时：
      // 两个选项卡的「选项」与「开始」按钮全部置灰，只有「预检」可点（需求 3）。
      const ready = function (k) { const r = MULTI_PRECHECK[k]; return !!(r && r.ok); };
      const lock = function (sel, locked) {
        const el = backdrop.querySelector(sel);
        if (el) el.disabled = MULTI_BUSY || !any || locked;
      };
      backdrop.querySelectorAll('[data-mb-precheck]').forEach(function (b) { b.disabled = MULTI_BUSY || !any; });
      lock('[data-mb-stats]', !ready('stats'));
      lock('[data-mb-hosts]', !ready('stats'));
      lock('[data-mb-export]', !ready('export'));
      lock('[data-mb-expopts]', !ready('export'));
    }
    function multiRefresh(backdrop) {
      const listEl = backdrop.querySelector('#mbList');
      if (listEl) listEl.innerHTML = multiListHTML();
      const cntEl = backdrop.querySelector('#mbPickCount');
      if (cntEl) cntEl.textContent = String(multiPickCandidates().length);
      const selEl = backdrop.querySelector('#mbSelList');
      if (selEl) selEl.innerHTML = multiSelHTML();
      const selCnt = backdrop.querySelector('#mbSelCount');
      if (selCnt) selCnt.textContent = String(MULTI_SELECTED.length);
      const setEl = backdrop.querySelector('#mbSettingsBox');
      if (setEl) multiRefreshOptions(backdrop);
      const tagEl = backdrop.querySelector('#mbTagPanel');
      if (tagEl) tagEl.innerHTML = multiTagPanelHTML();
      const tagBtn = backdrop.querySelector('#mbTagBtn');
      if (tagBtn) {
        tagBtn.classList.toggle('has-filter', MULTI_PICKER.tags.length > 0);
        tagBtn.textContent = t('multiBatchTags') + (MULTI_PICKER.tags.length ? ' · ' + MULTI_PICKER.tags.length : '') + ' ▾';
      }
      const tabsEl = backdrop.querySelector('#mbTabs');
      if (tabsEl) tabsEl.innerHTML = multiTabsHTML();
      const panesEl = backdrop.querySelector('#mbPanes');
      if (panesEl) panesEl.innerHTML = multiPanesHTML();
      multiSyncButtons(backdrop);
    }
    function setMultiNote(text) {
      const el = document.getElementById('mbNote');
      if (el) el.textContent = text || '';
    }
    // 预检（选择 / 设置变更后两个选项卡的预检都作废 → 这里重新加载数据并预检当前选项卡）
    async function multiEnsurePrecheck(backdrop, kind) {
      const k = kind === 'export' ? 'export' : 'stats';
      MULTI_BUSY = true;
      multiSyncButtons(backdrop);
      setMultiNote(t('multiBatchNotePrecheck'));
      try {
        MULTI_PRECHECK[k] = await multiRunPrecheck(k === 'stats' ? multiStatsDimension() : 'items', function (text) { setMultiNote(text); });
      } finally {
        MULTI_BUSY = false;
        multiSyncButtons(backdrop);
      }
      const preEl = backdrop.querySelector(k === 'stats' ? '#mbPreStats' : '#mbPreExport');
      if (preEl) preEl.innerHTML = multiPrecheckHTML(k);
      multiRefreshOptions(backdrop); // 预检后才发现重复 → 「选项」卡可能刚冒出来
      setMultiNote(MULTI_PRECHECK[k] && MULTI_PRECHECK[k].ok ? '' : t('multiBatchNoteBlocked'));
      return MULTI_PRECHECK[k];
    }
    function multiChangeSelection(id, on) {
      const i = MULTI_SELECTED.indexOf(id);
      if (on && i === -1) MULTI_SELECTED.push(id);
      if (!on && i !== -1) MULTI_SELECTED.splice(i, 1);
      MULTI_PRECHECK.stats = null;
      MULTI_PRECHECK.export = null;
    }
    function openMultiBatchModal() {
      if (!multiFeatureOn('all')) return;
      resetMultiState();
      MULTI_PRECHECK.stats = null;
      MULTI_PRECHECK.export = null;
      MULTI_OPTS_AFTER = null;
      MULTI_TAB = multiActiveTab();
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML =
        '<div class="modal modal-multi" role="dialog" aria-modal="true" aria-label="' + esc(t('multiBatchTitle')) + '">' +
          '<div class="modal-head"><h3>' + esc(t('multiBatchTitle')) + '</h3><button class="modal-close" aria-label="' + esc(t('closeLabel')) + '">✕</button></div>' +
          '<div class="modal-body">' +
            '<div class="mb-grid">' +
              '<section class="mb-card mb-pick">' +
                '<div class="mb-card-head"><b>' + esc(t('multiBatchPickTitle')) + '</b><span class="mb-count" id="mbPickCount"></span></div>' +
                '<div class="mb-filters">' +
                  '<input type="search" id="mbSearch" placeholder="' + esc(t('multiBatchSearch')) + '" value="' + esc(MULTI_PICKER.search) + '">' +
                  // 日期范围：两侧都可填/只填一侧/两边相同（只要那一天）
                  '<span class="mb-daterange">' +
                    '<input type="text" id="mbDateFrom" placeholder="' + esc(t('multiBatchDateFrom')) + '" maxlength="10" inputmode="numeric" value="' + esc(MULTI_PICKER.dateFrom) + '" aria-label="' + esc(t('multiBatchDateFrom')) + '">' +
                    '<span class="mb-dash" aria-hidden="true">–</span>' +
                    '<input type="text" id="mbDateTo" placeholder="' + esc(t('multiBatchDateTo')) + '" maxlength="10" inputmode="numeric" value="' + esc(MULTI_PICKER.dateTo) + '" aria-label="' + esc(t('multiBatchDateTo')) + '">' +
                  '</span>' +
                  '<select id="mbEnv"><option value="">' + esc(t('multiBatchEnvAll')) + '</option>' +
                    multiPickEnvs().map(function (e) { return '<option value="' + esc(e) + '"' + (MULTI_PICKER.env === e ? ' selected' : '') + '>' + esc(e) + '</option>'; }).join('') +
                  '</select>' +
                  '<button type="button" class="side-multi mb-tagbtn' + (MULTI_PICKER.tags.length ? ' has-filter' : '') + '" id="mbTagBtn">' + esc(t('multiBatchTags')) + (MULTI_PICKER.tags.length ? ' · ' + MULTI_PICKER.tags.length : '') + ' ▾</button>' +
                  // 跨环境开关：贴在筛选行右侧（原来在「选项」卡里的那项）
                  '<label class="mb-check mb-crossenv" title="' + esc(t('multiBatchAllowCrossEnv')) + '"><input type="checkbox" data-mb-opt="allowCrossEnv"' + (MULTI_OPTIONS.allowCrossEnv ? ' checked' : '') + '> ' + esc(t('multiBatchAllowCrossEnv')) + '</label>' +
                '</div>' +
                '<div id="mbTagPanel"></div>' +
                '<div class="mb-list" id="mbList"></div>' +
              '</section>' +
              '<section class="mb-card mb-sel">' +
                '<div class="mb-card-head"><b>' + esc(t('multiBatchSelected')) + '（<span id="mbSelCount">0</span>）</b><button type="button" class="tool-btn mb-clear" id="mbClearSel">' + esc(t('multiBatchClear')) + '</button></div>' +
                '<div class="mb-sel-list" id="mbSelList"></div>' +
              '</section>' +
            '</div>' +
            '<section class="mb-card" id="mbSettingsBox"></section>' +
            '<div id="mbTabs"></div>' +
            '<div id="mbPanes"></div>' +
            '<div class="exp-note mb-note" id="mbNote"></div>' +
          '</div>' +
        '</div>';
      const close = function () { backdrop.remove(); MULTI_OPTS_AFTER = null; };
      const runPrecheckAndThen = async function (kind) {
        if (MULTI_BUSY) return;
        setMultiNote('');
        const r = await multiEnsurePrecheck(backdrop, kind);
        if (!r || !r.ok) { setMultiNote(t('multiBatchNoteBlocked')); return; }
        setMultiNote('');
        close();
        if (kind === 'stats') openMultiBatchStats(r);
        else {
          // 「开始导出」不再进「导出选项」步骤：选项已通过面板的「导出选项」提前设好 → 直接进预览（仍可点「上一步」回去改）
          EXPORT_START_STEP = 2;
          openMultiBatchExport(r);
        }
      };
      const invalidate = function () { MULTI_PRECHECK.stats = null; MULTI_PRECHECK.export = null; };
      backdrop.addEventListener('input', function (e) {
        if (e.target.id === 'mbSearch') { MULTI_PICKER.search = e.target.value; multiRefresh(backdrop); return; }
        if (e.target.id === 'mbDateFrom') { MULTI_PICKER.dateFrom = e.target.value; multiRefresh(backdrop); return; }
        if (e.target.id === 'mbDateTo') { MULTI_PICKER.dateTo = e.target.value; multiRefresh(backdrop); return; }
      });
      backdrop.addEventListener('change', function (e) {
        const el = e.target;
        if (el.hasAttribute('data-mb-check')) {
          multiChangeSelection(el.getAttribute('data-mb-check'), el.checked);
          multiRefresh(backdrop);
          return;
        }
        if (el.id === 'mbEnv') { MULTI_PICKER.env = el.value; multiRefresh(backdrop); return; }
        if (el.getAttribute('data-mb-opt') === 'allowCrossEnv') { MULTI_OPTIONS.allowCrossEnv = !!el.checked; invalidate(); multiRefresh(backdrop); return; }
        const dup = el.getAttribute('data-mb-dup');
        if (dup) {
          if (el.checked) MULTI_OPTIONS.dupStrategy = dup === 'oldest' ? 'oldest' : 'newest';
          else if (MULTI_OPTIONS.dupStrategy === dup) MULTI_OPTIONS.dupStrategy = 'none';
          invalidate(); multiRefresh(backdrop);
          return;
        }
      });
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop || e.target.closest('.modal-close')) { close(); return; }
        const tgt = e.target;
        // 选项卡切换（统计 / 导出）
        const tab = tgt.closest('[data-mb-tab]');
        if (tab) { MULTI_TAB = tab.getAttribute('data-mb-tab') === 'export' ? 'export' : 'stats'; setMultiNote(''); multiRefresh(backdrop); return; }
        // 「统计选项」：与健康总览同一个设置窗口（多批次口径：无按字段统计、无 Item 明细列表）
        if (tgt.closest('[data-mb-hosts]')) {
          if (MULTI_BUSY) return;
          MULTI_OPTS_AFTER = function () { invalidate(); multiRefresh(backdrop); };
          openHealthOptions('multi');
          return;
        }
        // 「导出选项」：把导出选项设置提前——直接打开导出向导的「导出选项」步骤
        if (tgt.closest('[data-mb-expopts]')) {
          if (MULTI_BUSY) return;
          const r = MULTI_PRECHECK.export;
          if (!r || !r.ok) return;
          close();
          EXPORT_START_STEP = 1;
          openMultiBatchExport(r);
          return;
        }
        const tagMode = tgt.closest('[data-mb-tagmode]');
        if (tagMode) { MULTI_PICKER.tagMode = tagMode.getAttribute('data-mb-tagmode') === 'all' ? 'all' : 'any'; multiRefresh(backdrop); return; }
        if (tgt.closest('[data-mb-tagclear]')) {
          // 一键清除所有已选标签（模式也回到「或」）
          MULTI_PICKER.tags = [];
          MULTI_PICKER.tagMode = 'any';
          multiRefresh(backdrop);
          return;
        }
        const tagBtn = tgt.closest('[data-mb-tag]');
        if (tagBtn) {
          const tg = tagBtn.getAttribute('data-mb-tag');
          const i = MULTI_PICKER.tags.indexOf(tg);
          if (i === -1) MULTI_PICKER.tags.push(tg); else MULTI_PICKER.tags.splice(i, 1);
          if (!MULTI_PICKER.tags.length) MULTI_PICKER.tagMode = 'any';
          multiRefresh(backdrop);
          return;
        }
        if (tgt.closest('#mbTagBtn')) { MULTI_PICKER.tagsOpen = !MULTI_PICKER.tagsOpen; multiRefresh(backdrop); return; }
        const rm = tgt.closest('[data-mb-rm]');
        if (rm) { multiChangeSelection(rm.getAttribute('data-mb-rm'), false); multiRefresh(backdrop); return; }
        if (tgt.closest('#mbClearSel')) { MULTI_SELECTED = []; invalidate(); multiRefresh(backdrop); return; }
        const pre = tgt.closest('[data-mb-precheck]');
        if (pre) { if (!MULTI_BUSY) multiEnsurePrecheck(backdrop, pre.getAttribute('data-mb-precheck')); return; }
        if (tgt.closest('[data-mb-stats]')) { runPrecheckAndThen('stats'); return; }
        if (tgt.closest('[data-mb-export]')) { runPrecheckAndThen('export'); return; }
        // 卡片整张可点（仅左侧候选列表；勾选框自己处理 change；右侧要移除请点 ✕）
        const row = tgt.closest('.mb-card-item');
        if (row && tgt.closest('#mbList') && !tgt.closest('input') && !tgt.closest('button')) {
          const id = row.getAttribute('data-mb-id');
          multiChangeSelection(id, MULTI_SELECTED.indexOf(id) === -1);
          multiRefresh(backdrop);
        }
      });
      document.body.appendChild(backdrop);
      multiRefresh(backdrop);
    }
    // 多批次合并作用域（统计 / 导出共用同一份去重后的 item 集合与按批次的忽略配置）
    function multiMergedScope(r) {
      const dsIgnore = {};
      const fieldNames = [];
      MULTI_DS.forEach(function (ds, id) {
        if (!ds || !ds.ok) return;
        dsIgnore[id] = ds.ignoreConfig || {};
        Object.keys((ds.registries && ds.registries.channels) || {}).forEach(function (cid) {
          const ch = ds.registries.channels[cid];
          ((ch && ch.fieldDefs) || []).forEach(function (d) {
            const n = d && d.name ? String(d.name) : '';
            if (n && fieldNames.indexOf(n) === -1) fieldNames.push(n);
          });
        });
      });
      const names = {};
      multiCanonicalIds().forEach(function (id) { names[id] = multiBatchName(id); });
      return {
        multi: true,
        items: r.merged.items,
        skippedItems: r.merged.skippedItems,
        ignoreConfig: { byBatch: dsIgnore, fallback: {} },
        batchCount: multiCanonicalIds().length,
        batchLabelOf: function (bid) { return names[bid] || String(bid || ''); },
        fieldNames: fieldNames,
        // 健康总览的统计缓存键：合并口径变了（批次集合 / 去重策略 / 维度）就不能用旧结果
        sig: 'multi|' + multiCanonicalIds().join(',') + '|' + MULTI_OPTIONS.dupStrategy + '|' + multiStatsDimension(),
      };
    }
    function openMultiBatchExport(r) {
      EXPORT_SCOPE = multiMergedScope(r);
      openExportWizard();
    }
    // 多批次统计：不另起一套统计界面 —— 直接复用「健康总览」（作用域换成合并去重后的 item 集合）。
    // 维度读自「统计选项」（多批次口径下默认按 Item Id），且不渲染两个 Item 明细列表（需求 7）。
    function openMultiBatchStats(r) {
      multiEnterHealthScope(multiMergedScope(r));
      openHealthOverview();
    }

    function openHelp() {
      const shortcuts = [
        ['/', t('helpSearch')],
        ['G', t('helpGlobal')],
        ['H', t('helpHealth')],
        ['J / K', t('helpNav')],
        ['↑ / ↓', t('helpRowNav')],
        ['Enter', t('helpRowOpen')],
        ['Space', t('helpRowIgnore')],
        ['Esc', t('helpEsc')],
      ];
      const syntax = [
        ['field:', t('helpSyntaxField')],
        ['tag:', t(tagSyntaxHelpKey())],
        ['xpath:', t('helpSyntaxXpath')],
        ['csv:', t('helpSyntaxCsv')],
        ['eo:', t('helpSyntaxEo')],
        ['ao:', t('helpSyntaxAo')],
        ['ctx:', t('helpSyntaxCtx')],
        ['desc:', t('helpSyntaxDesc')],
      ];
      const regexRows = [
        ['regex:', t('helpRegexAll')],
        ['regex:xpath:', t('helpRegexField')],
        ['xpath:regex:', t('helpRegexExample')],
      ];
      const row = function (r) { return '<div class="help-row"><kbd>' + esc(r[0]) + '</kbd><span class="help-desc">' + esc(r[1]) + '</span></div>'; };
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML =
        '<div class="modal" style="max-width:600px"><div class="modal-head"><h3>' + t('helpTitle') + '</h3><button class="modal-close" aria-label="' + t('closeLabel') + '">✕</button></div>' +
        '<div class="modal-body">' +
        '<div class="help-section"><div class="help-section-title"><span class="help-badge help-badge-kbd">' + t('helpShortcutsTitle') + '</span></div>' +
        '<div class="help-grid">' + shortcuts.map(row).join('') + '</div></div>' +
        '<div class="help-section"><div class="help-section-title"><span class="help-badge help-badge-syntax">' + t('helpSearchSyntaxTitle') + '</span></div>' +
        '<div class="help-note">' + t('helpSyntaxDefault') + '</div>' +
        '<div class="help-grid">' + syntax.map(row).join('') + '</div></div>' +
        '<div class="help-section"><div class="help-section-title"><span class="help-badge help-badge-regex">' + t('helpRegexTitle') + '</span></div>' +
        '<div class="help-list">' + regexRows.map(row).join('') + '</div></div>' +
        '</div></div>';
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop || e.target.closest('.modal-close')) backdrop.remove();
      });
      document.body.appendChild(backdrop);
    }

    /* ---------- 全局搜索（跨 item，重计算在 Worker） ---------- */
    // 用户标签的搜索能力与 columns.userTag.raw 联动（与界面显示保持一致）：
    //   raw = true  → 界面显示原始值 → 返回空映射，只按原始值搜索；
    //   raw = false → 界面显示当前语言标签（columns.userTag.labels）→ 返回「原始值 → 标签」映射，原始值与标签都能搜。
    function searchTagLabels() {
      const m = {};
      if (USER_TAG_RAW) return m;
      const vals = Object.keys(TYPE_META).concat(Object.keys(USER_TAG_LABELS));
      vals.forEach(function (v) {
        const l = userTagLabel(v);
        if (l && l !== v && m[v] == null) m[v] = l;
      });
      return m;
    }
    // 标签搜索能力的文案：与上面同一开关，避免提示与实际能力不符。
    function tagSyntaxHelpKey() { return USER_TAG_RAW ? 'helpSyntaxTagRaw' : 'helpSyntaxTag'; }
    async function globalSearchResults(q) {
      if (isMultiMode()) await ensureAllLoaded();
      const tagLabels = searchTagLabels();
      try {
        return await workerCall('globalSearch', { items: DATA.items, q: q, limit: APP_LIMITS.globalSearchLimit, tagLabels: tagLabels });
      } catch (e) {
        return globalSearchPure(DATA.items, q, APP_LIMITS.globalSearchLimit, { tagLabels: tagLabels });
      }
    }
    function openGlobalSearch() {
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML =
        '<div class="modal" style="max-width:860px"><div class="modal-head"><h3>' + t('globalSearch') + '</h3><button class="modal-close" aria-label="' + t('closeLabel') + '">✕</button></div>' +
        '<div class="modal-body">' +
        '<input class="pop-control" id="globalSearchInput" placeholder="' + t('globalSearchPlaceholder') + '">' +
        '<div id="globalSearchResults" style="margin-top:12px;max-height:62vh;overflow:auto"></div>' +
        '</div></div>';
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop || e.target.closest('.modal-close')) { backdrop.remove(); return; }
        const row = e.target.closest('[data-goto]');
        if (!row) return;
        const itemId = row.getAttribute('data-goto');
        const fieldId = row.getAttribute('data-field-id');
        const ch = row.getAttribute('data-channel');
        const src = row.getAttribute('data-source');
        backdrop.remove();
        selectItem(itemId);
        if (fieldId) setTimeout(function () { openModal(ch, src, fieldId, true); }, 60);
      });
      document.body.appendChild(backdrop);
      const input = backdrop.querySelector('#globalSearchInput');
      let timer = null;
      const doSearch = async function () {
        const q = input.value.trim();
        const box = backdrop.querySelector('#globalSearchResults');
        if (!q) { box.innerHTML = ''; return; }
        const results = await globalSearchResults(q);
        // 查询提示：① 未知限定名（如 `foo:bar`）会被当成全文搜索，必须告知；
        // ② 命中数达到 globalSearchLimit 时结果被截断，也要告知（否则会以为只有这么多）。
        const pq = parseSearchQuery(q);
        const notes = [];
        if (pq.unknownKey) {
          notes.push('<div class="gs-note">' + esc(t('gsUnknownQualifier').replace('{key}', pq.unknownKey)) + '</div>');
        }
        if (results.length >= APP_LIMITS.globalSearchLimit) {
          notes.push('<div class="gs-note">' + esc(t('gsTruncated').replace('{n}', String(APP_LIMITS.globalSearchLimit))) + '</div>');
        }
        box.innerHTML = notes.join('') + (results.length
          ? results.map(function (r) {
              return '<div class="gs-row" data-goto="' + esc(r.itemId) + '" data-field-id="' + esc(r.fieldId) + '" data-channel="' + esc(r.channel) + '" data-source="' + esc(r.source) + '">' +
                '<span class="gs-item mono">' + esc(r.itemId) + '</span>' +
                '<span class="chip channel-chip">' + esc(r.channel) + '</span>' +
                (r.userTag ? userTagHTML(r.userTag) : '') +
                '<span class="mono">' + esc(r.field) + '</span>' +
                '<span class="gs-snippet">' + highlight(r.snippet, q) + '</span>' +
                '</div>';
            }).join('')
          : '<div class="empty">' + t('globalSearchNoResults') + '</div>');
      };
      input.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(doSearch, 150); });
      setTimeout(function () { input.focus(); }, 60);
    }

    /* ---------- 忽略配置导入（分部覆盖：以文件为准，只接受分组格式） ---------- */
    // 导入结果提示：逐部分说明「已覆盖 N 条」或「未包含，保持不变」。
    function importResultText(parsed) {
      const parts = [['warn', 'importPartWarnings'], ['xpath', 'importPartXpaths'], ['csv', 'importPartCsvs']];
      const counts = { warn: 0, xpath: 0, csv: 0 };
      Object.keys(parsed.flat || {}).forEach(function (k) {
        try { const a = JSON.parse(k); if (a && counts[a[0]] !== undefined) counts[a[0]]++; } catch (e) {}
      });
      const lines = parts.map(function (p) {
        const covered = parsed.kinds.indexOf(p[0]) !== -1;
        return '• ' + t(p[1]) + '：' + (covered ? t('importPartCount').replace('N', counts[p[0]]) : t('importPartKept'));
      });
      return t('importSuccess') + '\n' + lines.join('\n');
    }
    function importIgnoreConfigFile(file) {
      const reader = new FileReader();
      reader.onload = function () {
        const r = parseIgnoreImport(String(reader.result));
        if (!r.ok) {
          if (r.reason === 'legacy') alert(t('importLegacyFail'));
          else if (r.reason === 'buckets') alert(t('importShapeFail'));
          else alert(t('importFail'));
          return;
        }
        // 分部覆盖：只替换文件里出现的部分（warnings / uncomparedXpaths / uncomparedCsvs），其余保持不变。
        IGNORE_CONFIG = applyIgnoreImport(IGNORE_CONFIG, r);
        saveIgnoreConfig(function () { IGNORE_CONFIG = applyIgnoreImport(IGNORE_CONFIG, r); });
        renderAfterIgnoreChange();
        alert(importResultText(r));
      };
      reader.readAsText(file);
    }

    /* ---------- 顶栏「New Validation」入口 ----------
     * 向导本身是独立模块（task-wizard.js + task-wizard.css + task-config.json），
     * 这里只负责：按 features.taskWizard + /api/task/config 决定按钮显隐、打开向导、提供「刷新数据」回调。
     * 两道门都得过：① config.json 的 features.taskWizard（dev/test 默认开、prod 默认关，
     * 目前暂不对 prod 开放）；② task-config.json 的 enabled + cli.command 已配置。 */
    function bindTaskButton() {
      const btn = document.getElementById('taskNewBtn');
      if (!btn) return;
      btn.title = t('taskNewTitle');
      btn.setAttribute('aria-label', t('taskNewTitle'));
      if (!APP_FEATURES.taskWizard) return;
      fetch('/api/task/config', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; })
        .then(function (cfg) {
          if (!cfg || cfg.enabled === false || cfg.configured === false) return;
          if (!Array.isArray(cfg.taskTypes) || !cfg.taskTypes.length) return;
          btn.hidden = false;
          btn.addEventListener('click', function () {
            openTaskWizard({
              t: t,
              esc: esc,
              // 执行完后（尤其是「下载报告」）让用户一键重新扫描批次索引
              onRefresh: function () { reloadBatchesIndex(); },
            });
          });
        });
    }

    /* ---------- 事件绑定 ---------- */
    function bindEvents() {
      applyStaticText();
      applyTheme(THEME);
      document.getElementById('themeSelect').addEventListener('change', function (e) { applyTheme(e.target.value); savePrefs(); });
      document.getElementById('langSelect').addEventListener('change', function (e) { setLang(e.target.value); });
      document.getElementById('healthBtn').addEventListener('click', function () { openHealthOverview(); });
      document.getElementById('exportBtn').addEventListener('click', function () { openExportWizard(); });
      bindTaskButton();
      document.getElementById('globalSearchBtn').addEventListener('click', function () { openGlobalSearch(); });
      document.getElementById('helpBtn').addEventListener('click', function () { openHelp(); });
      // 顶栏（与帮助按钮同风格）：清除偏好记忆（受 features.clearLocalCache 控制）与回到站点根主页。
      // 注意：.help-btn 显式声明了 display:inline-flex，会盖掉 UA 的 [hidden]{display:none}，
      // 因此关闭开关时必须同时设置 hidden 与内联 display:none（与其它功能开关的写法一致）。
      const clearPrefsBtn = document.getElementById('clearPrefsBtn');
      if (clearPrefsBtn) {
        if (APP_FEATURES.clearLocalCache) clearPrefsBtn.addEventListener('click', function () { clearLocalCacheNow(); });
        else { clearPrefsBtn.hidden = true; clearPrefsBtn.style.display = 'none'; }
      }
      const homeBtn = document.getElementById('homeBtn');
      if (homeBtn) {
        if (APP_FEATURES.homeButton) {
          homeBtn.addEventListener('click', function () {
            // 「主页」：回到站点根（不带查询参数与深链接）并重新加载。
            // 先 replaceState 去掉 query/hash（不触发 hashchange，避免被 syncHash 写回），再 reload 做一次全新加载。
            try { history.replaceState(null, '', webRootUrl()); } catch (e) {}
            location.reload();
          });
        } else { homeBtn.hidden = true; homeBtn.style.display = 'none'; }
      }
      document.getElementById('importIgnoreFile').addEventListener('change', function (e) {
        if (e.target.files && e.target.files[0]) importIgnoreConfigFile(e.target.files[0]);
        e.target.value = '';
      });
      document.getElementById('sideCollapse').addEventListener('click', function () { document.body.classList.add('sidebar-collapsed'); });
      document.getElementById('sideExpand').addEventListener('click', function () {
        document.body.classList.remove('sidebar-collapsed');
        // 折叠期间无法量度（display:none）→ 展开后等本帧样式生效再重排列表可视区，
        // 否则列表会盖住侧栏头部 / 筛选区（需手动点一下侧栏才能恢复）。
        requestAnimationFrame(function () {
          if (SIDEBAR_MODE === 'combined' && state && state._sidebarAll) renderSidebarVirtual(state._sidebarAll);
          else layoutSidebarList();
        });
      });
      // 「统计图表」左侧的常驻导航（在 .item-bar 里，不在侧栏内）：条目点击 → 上/下一个 item。
      document.getElementById('itemNavBar').addEventListener('click', function (e) {
        const nav = e.target.closest('[data-item-nav]');
        if (nav && !nav.disabled) moveItem(parseInt(nav.getAttribute('data-item-nav'), 10));
      });
      document.getElementById('topCollapse').addEventListener('click', function () {
        const collapsed = document.body.classList.toggle('top-collapsed');
        const btn = document.getElementById('topCollapse');
        btn.setAttribute('aria-expanded', String(!collapsed));
        // 图标为侧栏折叠同款字符 ⟨（CSS 依 aria-expanded 旋转 90°/-90° 得上下方向），此处不再改文本。
        btn.title = collapsed ? t('topExpandTitle') : t('topCollapseTitle');
        syncMiniSummary();
      });

      document.getElementById('backTop').addEventListener('click', function () {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });

      /* 最近批次面板事件 */
      document.getElementById('batchDock').addEventListener('click', function (e) {
        const toggle = e.target.closest('#batchToggle');
        if (toggle) { toggleBatchPanel(); return; }
        const refresh = e.target.closest('#batchRefreshDock');
        if (refresh) { reloadBatchesIndex(); return; }
        if (e.target.closest('#multiDockBtn')) { openMultiBatchModal(); return; }
        const help = e.target.closest('#batchHelpBtn');
        if (help) { openBatchHelp(); return; }
        const favToggle = e.target.closest('#favToggle');
        if (favToggle) { toggleFavoritesPanel(); return; }
        const chip = e.target.closest('[data-batch]');
        if (chip) {
          const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === chip.getAttribute('data-batch'); });
          if (b) selectBatch(b);
        }
      });
      document.getElementById('batchDock').addEventListener('mousedown', function (e) {
        const grip = e.target.closest('.bd-grip');
        if (!grip) return;
        e.preventDefault();
        const dock = document.getElementById('batchDock');
        const startY = e.clientY;
        const startTop = dock.getBoundingClientRect().top;
        document.body.classList.add('dock-dragging');
        function onMove(ev) {
          const h = dock.offsetHeight;
          const top = Math.max(8, Math.min(window.innerHeight - h - 8, startTop + (ev.clientY - startY)));
          BATCH_STATE.dockY = top;
          dock.style.top = top + 'px';
          dock.style.bottom = 'auto';
          dock.style.transform = 'none';
          positionBatchPanel();
        }
        function onUp() {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          document.body.classList.remove('dock-dragging');
          savePrefs();
        }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });
      document.getElementById('batchDock').addEventListener('mouseover', function (e) {
        const chip = e.target.closest('.bd-chip');
        if (chip) showBdCard(chip, chip.getAttribute('data-batch'));
      });
      document.getElementById('batchDock').addEventListener('mouseout', function (e) {
        if (e.target.closest('.bd-chip')) hideBdCard();
      });
      document.getElementById('batchPanel').addEventListener('click', function (e) {
        const noticeClose = e.target.closest('#batchNoticeClose');
        if (noticeClose) { setBatchNotice(''); return; }
        const delBtn = e.target.closest('[data-batch-del]');
        if (delBtn) { markBatchPending(delBtn.getAttribute('data-batch-del')); return; }
        const pinBtn = e.target.closest('[data-batch-pin]');
        if (pinBtn) { toggleBatchPin(pinBtn.getAttribute('data-batch-pin')); return; }
        const undoBtn = e.target.closest('[data-batch-undo]');
        if (undoBtn) { unmarkBatchPending(undoBtn.getAttribute('data-batch-undo')); return; }
        const confirmBtn = e.target.closest('[data-batch-confirm]');
        if (confirmBtn) { confirmBatchDelete(confirmBtn.getAttribute('data-batch-confirm')); return; }
        const favBtn = e.target.closest('[data-batch-fav]');
        if (favBtn) { toggleBatchFavorite(favBtn.getAttribute('data-batch-fav')); return; }
        const tagBtn = e.target.closest('[data-batch-edit]');
        if (tagBtn) { openBatchEditor(tagBtn.getAttribute('data-batch-edit')); return; }
        const itemFirst = e.target.closest('[data-batch]');
        if (!itemFirst) hideBatchQuickDetail();
        const sideFlip = e.target.closest('#batchSideFlip');
        if (sideFlip) { toggleBatchSide(); return; }
        const close = e.target.closest('#batchClose');
        if (close) { toggleBatchPanel(false); return; }
        const refresh = e.target.closest('#batchRefresh');
        if (refresh) { reloadBatchesIndex(); return; }
        if (e.target.closest('#batchMultiBtn')) { openMultiBatchModal(); return; }
        const compatBtn = e.target.closest('#batchCompatFilter');
        if (compatBtn) {
          // 三态循环：≡ 全部批次 -> ✓ 仅看兼容 -> 🗑 全部批次(含已删除) -> ≡
          BATCH_STATE.batchScope = BATCH_STATE.batchScope === 'all' ? 'compat' : (BATCH_STATE.batchScope === 'compat' ? 'allDeleted' : 'all');
          BATCH_STATE.page = 1;
          if (BATCH_STATE.batchScope !== 'allDeleted') hideBatchQuickDetail();
          renderBatchPanel(); renderBatchDock(); return;
        }
        const clearSearch = e.target.closest('#batchSearchClear');
        if (clearSearch) { BATCH_STATE.search = ''; BATCH_STATE.page = 1; renderBatchPanel(); return; }
        const clearCmd = e.target.closest('#batchCmdClear');
        if (clearCmd) { BATCH_STATE.cmd = ''; BATCH_STATE.page = 1; renderBatchPanel(); return; }
        const clearDesc = e.target.closest('#batchDescClear');
        if (clearDesc) { BATCH_STATE.desc = ''; BATCH_STATE.page = 1; renderBatchPanel(); return; }
        const searchToggle = e.target.closest('#batchSearchToggle');
        if (searchToggle) { BATCH_STATE.searchCollapsed = !BATCH_STATE.searchCollapsed; renderBatchPanel(); return; }
        const filtersToggle = e.target.closest('#batchFiltersToggle');
        if (filtersToggle) { BATCH_STATE.filtersCollapsed = !BATCH_STATE.filtersCollapsed; renderBatchPanel(); return; }
        const clearDate = e.target.closest('#batchDateClear');
        if (clearDate) { BATCH_STATE.date = ''; BATCH_STATE.page = 1; renderBatchPanel(); return; }
        const chipAll = e.target.closest('[data-bchip-all]');
        if (chipAll) { clearAllBatchFilters(); return; }
        const chip = e.target.closest('[data-bchip]');
        if (chip) {
          const f = BATCH_FILTERS[parseInt(chip.getAttribute('data-bchip'), 10)];
          if (f) f.clear();
          BATCH_STATE.page = 1;
          renderBatchPanel();
          return;
        }
        const dateCal = e.target.closest('#batchDateCal');
        if (dateCal) { openBatchDatePicker(dateCal); return; }
        const tagFilterBtn = e.target.closest('#batchTagBtn');
        if (tagFilterBtn) { openBatchTagPanel(tagFilterBtn); return; }
        const sortBtn = e.target.closest('#batchSort');
        if (sortBtn) { BATCH_STATE.sortDir = BATCH_STATE.sortDir === -1 ? 1 : -1; BATCH_STATE.page = 1; renderBatchPanel(); return; }
        const info = e.target.closest('[data-binfor]');
        if (info) {
          const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === info.getAttribute('data-binfor'); });
          if (b) openBatchInfo(b);
          return;
        }
        const pg = e.target.closest('[data-bpage]');
        if (pg && !pg.disabled) { BATCH_STATE.page = parseInt(pg.getAttribute('data-bpage'), 10); renderBatchList(); return; }
        const lm = e.target.closest('[data-bloadmore]');
        if (lm) { BATCH_STATE.page++; renderBatchList(); return; }
        const item = e.target.closest('[data-batch]');
        if (item) {
          const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === item.getAttribute('data-batch'); });
          if (b) {
            // 已删除批次：仅查看详情，不加载。
            if (b.deleted) openBatchDetail(item, b);
            else if (BATCH_STATE.detailMode === 'quick') showBatchQuickDetail(item, b);
            else selectBatch(b);
          }
          return;
        }
      });
      document.getElementById('favoritesPanel').addEventListener('click', function (e) {
        const close = e.target.closest('#favClose');
        if (close) { toggleFavoritesPanel(false); return; }
        const clearSearch = e.target.closest('#favSearchClear');
        if (clearSearch) { FAV_SEARCH = ''; renderFavoritesPanel(); return; }
        const toggle = e.target.closest('.fav-toggle');
        if (toggle) {
          const pkg = toggle.getAttribute('data-fav-pkg');
          FAV_COLLAPSED[pkg] = !FAV_COLLAPSED[pkg];
          renderFavoritesPanel();
          return;
        }
        const remove = e.target.closest('[data-fav-remove]');
        if (remove) { removeFavorite(remove.getAttribute('data-fav-pkg'), remove.getAttribute('data-fav-remove')); return; }
        const load = e.target.closest('[data-fav-load]');
        if (load) {
          // 收藏项单击：在侧边（与批次列表一致，默认出现在右侧）查看批次详情；双击：加载该批次（见下方 dblclick）。
          const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === load.getAttribute('data-fav-load'); });
          if (b) showBatchQuickDetail(load, b);
          return;
        }
      });
      document.getElementById('favoritesPanel').addEventListener('dblclick', function (e) {
        const load = e.target.closest('[data-fav-load]');
        if (!load) return;
        const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === load.getAttribute('data-fav-load'); });
        if (b) { hideBatchQuickDetail(); selectBatch(b); }
      });
      document.getElementById('favoritesPanel').addEventListener('input', function (e) {
        if (e.target && e.target.id === 'favSearch') {
          FAV_SEARCH = e.target.value;
          renderFavoritesPanel();
          const inp = document.getElementById('favSearch');
          if (inp) { inp.focus(); const v = inp.value; inp.setSelectionRange(v.length, v.length); }
        }
      });
      document.getElementById('batchPanel').addEventListener('dblclick', function (e) {
        if (BATCH_STATE.detailMode !== 'quick') return;
        const item = e.target.closest('[data-batch]');
        if (!item) return;
        const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === item.getAttribute('data-batch'); });
        if (b && !b.deleted) { hideBatchQuickDetail(); selectBatch(b); }
      });
      document.getElementById('batchPanel').addEventListener('scroll', function (e) {
        if (e.target && e.target.id === 'batchList' && BATCH_STATE._slice && BATCH_STATE._slice.length) {
          if (BATCH_SCROLL_PENDING) return;
          BATCH_SCROLL_PENDING = true;
          requestAnimationFrame(function () {
            BATCH_SCROLL_PENDING = false;
            const listEl = document.getElementById('batchList');
            if (listEl && BATCH_STATE._slice) renderBatchListVirtual(listEl, BATCH_STATE._slice);
          });
        }
      }, true);
      document.getElementById('batchPanel').addEventListener('input', function (e) {
        if (e.target.id === 'batchSearch') {
          BATCH_STATE.search = e.target.value; BATCH_STATE.page = 1;
          clearTimeout(BATCH_LIST_TIMER);
          BATCH_LIST_TIMER = setTimeout(renderBatchList, 150);
        } else if (e.target.id === 'batchCmd') {
          BATCH_STATE.cmd = e.target.value; BATCH_STATE.page = 1;
          clearTimeout(BATCH_LIST_TIMER);
          BATCH_LIST_TIMER = setTimeout(renderBatchList, 150);
        } else if (e.target.id === 'batchDesc') {
          BATCH_STATE.desc = e.target.value; BATCH_STATE.page = 1;
          clearTimeout(BATCH_LIST_TIMER);
          BATCH_LIST_TIMER = setTimeout(renderBatchList, 150);
        } else if (e.target.id === 'batchDate') {
          const digits = e.target.value.replace(/\D/g, '').slice(0, 8);
          let formatted = digits;
          if (digits.length > 4) formatted = digits.slice(0, 4) + '-' + digits.slice(4);
          if (digits.length > 6) formatted = digits.slice(0, 4) + '-' + digits.slice(4, 6) + '-' + digits.slice(6);
          if (formatted !== e.target.value) e.target.value = formatted;
          BATCH_STATE.date = formatted;
          BATCH_STATE.page = 1;
          updateBatchDateHint();
          clearTimeout(BATCH_LIST_TIMER);
          BATCH_LIST_TIMER = setTimeout(renderBatchList, 150);
        }
      });
      document.getElementById('batchPanel').addEventListener('change', function (e) {
        if (e.target && e.target.id === 'batchEnv') {
          BATCH_STATE.env = e.target.value;
          BATCH_STATE.page = 1;
          renderBatchList();
        }
      });
      document.getElementById('batchPanel').addEventListener('keydown', function (e) {
        const items = Array.prototype.slice.call(document.querySelectorAll('#batchList .batch-item'));
        const idx = items.indexOf(document.activeElement);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!items.length) return;
          if (idx === -1) { items[0].focus(); return; }
          const next = e.key === 'ArrowDown' ? Math.min(idx + 1, items.length - 1) : Math.max(idx - 1, 0);
          items[next].focus();
        } else if (e.key === 'Enter') {
          if (idx !== -1) {
            e.preventDefault();
            const item = items[idx];
            const b = BATCHES_INDEX.batches.find(function (x) { return x.batchId === item.getAttribute('data-batch'); });
            if (b) { hideBatchQuickDetail(); openBatchDetail(item, b); }
          }
        }
      });
      function startBatchResize(e, isTop) {
        e.preventDefault();
        const panel = document.getElementById('batchPanel');
        const startY = e.clientY;
        const startH = BATCH_STATE.listH != null ? BATCH_STATE.listH : 480;
        document.body.classList.add('bp-resizing');
        function onMove(ev) {
          const minH = 320, maxH = Math.max(320, window.innerHeight - 240);
          const dy = ev.clientY - startY;
          const delta = isTop ? -dy : dy;
          const h = Math.max(minH, Math.min(maxH, startH + delta));
          BATCH_STATE.listH = h;
          panel.style.setProperty('--bp-list-h', h + 'px');
        }
        function onUp() {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          document.body.classList.remove('bp-resizing');
          savePrefs();
        }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      }
      document.getElementById('batchPanel').addEventListener('mousedown', function (e) {
        const bottom = e.target.closest('#batchResize');
        if (bottom) { startBatchResize(e, false); return; }
        const top = e.target.closest('#batchResizeTop');
        if (top) startBatchResize(e, true);
      });
      document.getElementById('batchBadge').addEventListener('click', function (e) {
        if (BATCH_STATE.active) showBatchQuickDetailBelow(e.currentTarget, BATCH_STATE.active);
      });
      document.getElementById('batchBadge').addEventListener('mouseover', function (e) {
        if (BATCH_STATE.active) showBatchQuickDetailBelow(e.currentTarget, BATCH_STATE.active);
      });
      document.getElementById('batchBadge').addEventListener('mouseout', function (e) {
        // 移出徽标后延迟隐藏；若移入详情框则由其 mouseenter 取消。
        scheduleBatchQdHide();
      });
      document.getElementById('batchBackDefault').addEventListener('click', function () { fallbackToDefaultReport(); });

      document.getElementById('sideResize').addEventListener('mousedown', function (e) {
        e.preventDefault();
        const startX = e.clientX, startW = SIDEBAR_WIDTH;
        document.body.classList.add('side-resizing');
        function onMove(ev) {
          const w = Math.max(180, Math.min(480, startW + (ev.clientX - startX)));
          SIDEBAR_WIDTH = w;
          document.documentElement.style.setProperty('--side-w', w + 'px');
        }
        function onUp() {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          document.body.classList.remove('side-resizing');
          savePrefs();
        }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });
      window.addEventListener('hashchange', function () { onHashChange(); });
      // 主列表行选中状态（data-rid = 源数组下标，稳定短ID）→ 同步到 URL 深链接（fr 参数）。
      document.addEventListener('focusin', function (e) {
        const el = e.target;
        if (!el || !el.closest) return;
        const tr = el.closest('#fTbody tr[data-rid], #mTbody tr[data-rid]');
        if (!tr) return;
        const rid = parseInt(tr.getAttribute('data-rid'), 10);
        if (!isNaN(rid) && rid !== state.rowId) { state.rowId = rid; syncHash(); }
      });
      window.addEventListener('scroll', syncMiniSummary);

      const dateInput = document.getElementById('reportDateFilter');
      const datePicker = document.getElementById('reportDatePickerHelper');
      function formatDateDigits(v) {
        const digits = v.replace(/\D/g, '').slice(0, 8);
        let out = digits;
        if (digits.length > 4) out = digits.slice(0, 4) + '-' + digits.slice(4);
        if (digits.length > 6) out = digits.slice(0, 4) + '-' + digits.slice(4, 6) + '-' + digits.slice(6);
        return out;
      }
      dateInput.value = state.reportDateFilter || '';
      dateInput.parentElement.classList.toggle('has-value', !!state.reportDateFilter);
      dateInput.addEventListener('input', function (e) {
        const formatted = formatDateDigits(e.target.value);
        if (formatted !== e.target.value) e.target.value = formatted;
        const digits = formatted.replace(/\D/g, '');
        state.sidebarPage = 1;
        if (digits.length === 8) {
          state.reportDateFilter = formatted;
          e.target.parentElement.classList.toggle('has-value', true);
          renderSidebar();
          renderSidebarChips();
        } else if (digits.length === 0) {
          state.reportDateFilter = '';
          e.target.parentElement.classList.toggle('has-value', false);
          renderSidebar();
          renderSidebarChips();
        }
      });
      document.getElementById('reportDateClear').addEventListener('click', function () {
        state.reportDateFilter = '';
        state.sidebarPage = 1;
        dateInput.value = '';
        datePicker.value = '';
        dateInput.parentElement.classList.remove('has-value');
        renderSidebar();
        renderSidebarChips();
      });
      document.getElementById('reportDateCal').addEventListener('click', function () {
        openReportDatePicker(this);
      });
      datePicker.addEventListener('change', function () {
        if (datePicker.value) {
          state.reportDateFilter = datePicker.value;
          state.sidebarPage = 1;
          dateInput.value = datePicker.value;
          dateInput.parentElement.classList.toggle('has-value', true);
          renderSidebar();
          renderSidebarChips();
        }
      });

      document.getElementById('search').addEventListener('input', function (e) {
        if (searchIsLocked()) return; // 只读兜底：非字段页签不接受输入
        state.search = e.target.value; state.page = 1; state.msgPage = 1;
        clearTimeout(SEARCH_TIMER);
        SEARCH_TIMER = setTimeout(function () { renderFilterChips(); renderContent(); }, 150);
      });

      // 非「字段比较」页签下搜索框只读：hover 走原生 title（syncSearchBoxLock 自动替换），点击才 toast。
      document.getElementById('search').addEventListener('click', notifySearchLocked);

      document.getElementById('itemSearch').addEventListener('input', function (e) {
        state.itemSearch = e.target.value;
        state.sidebarPage = 1;
        e.target.parentElement.classList.toggle('has-value', !!e.target.value);
        clearTimeout(ITEM_SEARCH_TIMER);
        ITEM_SEARCH_TIMER = setTimeout(function () { renderSidebar(); }, 150);
      });

      document.getElementById('itemSearchClear').addEventListener('click', function () {
        const input = document.getElementById('itemSearch');
        input.value = '';
        input.parentElement.classList.remove('has-value');
        state.itemSearch = '';
        state.sidebarPage = 1;
        renderSidebar();
      });

      document.getElementById('itemFilter').addEventListener('change', function (e) {
        state.itemFilter = e.target.value;
        state.sidebarPage = 1;
        renderSidebar();
        renderSidebarChips();
      });

      // 侧栏排序：原始顺序 / Item Id 升•降 / Item Id(平台) 升•降。
      // 只换顺序，不重算任何统计；非法值回落 raw。
      document.getElementById('itemSort').addEventListener('change', function (e) {
        const v = e.target.value;
        state.itemSort = SIDEBAR_SORTS.indexOf(v) === -1 ? 'raw' : v;
        state.sidebarPage = 1;
        renderSidebar();
      });

      document.getElementById('sidebarChips').addEventListener('click', function (e) {
        if (e.target.closest('[data-side-clear-all]')) { clearAllSidebarFilters(); return; }
        const btn = e.target.closest('[data-sideclear]');
        if (!btn) return;
        const idx = parseInt(btn.getAttribute('data-sideclear'), 10);
        if (SIDEBAR_FILTERS[idx]) SIDEBAR_FILTERS[idx].clear();
        state.sidebarPage = 1;
        renderSidebar();
        renderSidebarChips();
      });

      document.getElementById('platformFilterBtn').addEventListener('click', function () {
        openSideMulti(this);
      });

      document.getElementById('productFilterBtn').addEventListener('click', function () {
        openSideMulti(this);
      });

      document.getElementById('itemCopyBtn').addEventListener('click', function () {
        openItemCopyMenu(this);
      });

      document.getElementById('reportCats').addEventListener('click', function (e) {
        const btn = e.target.closest('.report-cat');
        if (!btn) return;
        const cat = btn.getAttribute('data-cat');
        state.reportCat = (state.reportCat === cat) ? null : cat;
        renderReportCats();
      });

      document.getElementById('summary').addEventListener('click', function (e) {
        const card = e.target.closest('[data-action]');
        if (!card) return;
        const action = card.getAttribute('data-action');
        if (action === 'rate') {
          state.reportCat = (state.reportCat === 'charts') ? null : 'charts';
          renderReportCats();
          return;
        }
        state.page = 1;
        state.rowId = -1;
        if (action === 'fields') { state.tab = 'fields'; state.colFilter.result = 'ALL'; }
        else if (action === 'passed') { state.tab = 'fields'; state.colFilter.result = 'PASSED'; }
        else if (action === 'failed') { state.tab = 'fields'; state.colFilter.result = 'FAILED'; }
        else if (action === 'warnings') { state.tab = 'warnings'; }
        else if (action === 'errors') { state.tab = 'errors'; }
        render();
      });

      document.getElementById('filterChips').addEventListener('click', function (e) {
        if (e.target.closest('[data-lock-filters]')) { toggleFilterLock(); return; }
        if (e.target.closest('[data-clear-all]')) { clearAllFilters(); return; }
        const btn = e.target.closest('[data-clear]');
        if (!btn) return;
        const idx = parseInt(btn.getAttribute('data-clear'), 10);
        if (ACTIVE_FILTERS[idx]) ACTIVE_FILTERS[idx].clear();
        state.page = 1;
        render();
      });

      document.getElementById('sidebar').addEventListener('click', function (e) {
        const nav = e.target.closest('[data-item-nav]');
        if (nav) {
          if (!nav.disabled) moveItem(parseInt(nav.getAttribute('data-item-nav'), 10));
          return;
        }
        const lm = e.target.closest('[data-loadmore]');
        if (lm) {
          state.sidebarPage++;
          renderSidebar();
          return;
        }
        const pg = e.target.closest('[data-sidepage]');
        if (pg && !pg.disabled) {
          state.sidebarPage = parseInt(pg.getAttribute('data-sidepage'), 10);
          if (SIDEBAR_MODE === 'combined') {
            document.getElementById('sidebarList').scrollTop = (state.sidebarPage - 1) * state.sidebarPageSize * sidebarRowH();
          }
          renderSidebar();
          return;
        }
        const el = e.target.closest('[data-id]');
        if (!el) return;
        selectItem(el.getAttribute('data-id'));
      });

      document.getElementById('sidebarList').addEventListener('keydown', function (e) {
        const items = Array.prototype.slice.call(document.querySelectorAll('#sidebarList .item'));
        const idx = items.indexOf(document.activeElement);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!items.length) return;
          if (idx === -1) { items[0].focus(); return; }
          const next = e.key === 'ArrowDown' ? Math.min(idx + 1, items.length - 1) : Math.max(idx - 1, 0);
          items[next].focus();
        } else if (e.key === 'Enter') {
          if (idx !== -1) { e.preventDefault(); items[idx].click(); }
        }
      });

      document.getElementById('sidebarList').addEventListener('scroll', function () {
        if (SIDEBAR_MODE !== 'combined' || !state._sidebarAll || !state._sidebarAll.length) return;
        if (SIDEBAR_SCROLL_PENDING) return;
        SIDEBAR_SCROLL_PENDING = true;
        requestAnimationFrame(function () {
          SIDEBAR_SCROLL_PENDING = false;
          renderSidebarVirtual(state._sidebarAll);
        });
      });

      window.addEventListener('resize', function () {
        layoutSidebarList();
        syncMiniSummary();
        if (SIDEBAR_MODE === 'combined' && state._sidebarAll && state._sidebarAll.length) renderSidebarVirtual(state._sidebarAll);
      });

      // item id（报告日期左侧）：鼠标悬停展示关联属性浮层（原为点击触发）。
      const itemMetaEl = document.getElementById('itemMeta');
      itemMetaEl.addEventListener('mouseover', function (e) {
        const a = e.target.closest('[data-item-info]');
        if (!a) return;
        // 已为该 id 展开时仅取消收起计时，避免 mouseover 重开。
        if (a.classList.contains('active')) { clearTimeout(ITEM_INFO_HIDE_TIMER); return; }
        openItemInfoPopover(a, currentItem());
      });
      itemMetaEl.addEventListener('mouseout', function (e) {
        if (e.target.closest('[data-item-info]')) scheduleItemInfoHide();
      });

      document.getElementById('tabs').addEventListener('click', function (e) {
        const el = e.target.closest('[data-tab]');
        if (!el) return;
        // 切换选项卡**保留**当前分页：字段比较用 state.page、消息类（警告 / 错误 / 未比较…）用 state.msgPage，
        // 各选项卡页码本身互不干扰，因此无需在切换时重置，否则来回切换会被拽回第 1 页。
        // 页码越界由 renderFields / renderMsgTable 自动收敛（paginateRows）；
        // 真正改变数据集的操作（切 item / 改筛选 / 全局搜索 / 换每页条数 / 汇总卡片等）仍各自重置页码。
        state.tab = el.getAttribute('data-tab');
        state.rowId = -1;
        state.msgSort = { key: '', dir: 1 };
        state.msgFilter = {};
        closePopover();
        renderTabs(); renderChannelTabs(); renderFilterChips(); renderContent();
      });

      document.getElementById('channelTabs').addEventListener('click', function (e) {
        const fieldMsgBtn = e.target.closest('#fieldMsgToggle');
        if (fieldMsgBtn) { toggleFieldMsg(); return; }
        const colToggle = e.target.closest('.col-toggle');
        if (colToggle) { openColumnMenu(colToggle); return; }
        const srcEl = e.target.closest('[data-source]');
        if (srcEl) {
          state.source = srcEl.getAttribute('data-source'); state.page = 1;
          state.colFilter.source = state.source;
          render();
          return;
        }
        const el = e.target.closest('[data-channel]');
        if (!el) return;
        state.channel = el.getAttribute('data-channel'); state.page = 1;
        state.source = 'ALL';
        // 点渠道 tab 属于「换作用域」，只重置 channel / source 两个键：整体重建 colFilter 会连带清掉
        // 字段列头过滤器（锁定过滤时表现为「锁定失效」，过滤凭空消失）。
        state.colFilter.channel = state.channel;
        state.colFilter.source = 'ALL';
        render();
      });

      document.getElementById('content').addEventListener('click', function (e) {
        // 「完整日志」：单击某条 scope="field" 的日志行 → 同字段（channel+source+field）的所有行一起淡色高亮。
        // 非字段级日志行（item / channel）没有 data-log-key，不参与。
        const logLine = e.target.closest('.log-line[data-log-key]');
        if (logLine) {
          // 显式聚焦：按下时浏览器通常已给焦点，但个别浏览器点击 div[tabindex] 不给；
          // 而 focusout 是「焦点消失取消高亮」的唯一信号，必须保证它一定能触发。
          if (document.activeElement !== logLine) logLine.focus();
          highlightLogField(logLine.getAttribute('data-log-key'));
          return;
        }
        const ctxTag = e.target.closest('.ctx-tag');
        if (ctxTag) { showCtxDefPopup(ctxTag, ctxTag.getAttribute('data-ctx')); return; }
        const valExp = e.target.closest('[data-val-expand]');
        if (valExp) { openValPanel(valExp, valExp.getAttribute('data-val')); return; }
        const pg = e.target.closest('[data-page]');
        if (pg && !pg.disabled) {
          state.page = parseInt(pg.getAttribute('data-page'), 10);
          renderContent();
          return;
        }
        const cpPage = e.target.closest('[data-cp-page]');
        if (cpPage && !cpPage.disabled) {
          state.compare.page = parseInt(cpPage.getAttribute('data-cp-page'), 10);
          renderContent();
          return;
        }
        const msgPage = e.target.closest('[data-msg-page]');
        if (msgPage && !msgPage.disabled) {
          state.msgPage = parseInt(msgPage.getAttribute('data-msg-page'), 10);
          renderContent();
          return;
        }
        const jfield = e.target.closest('[data-jump-field]');
        if (jfield) {
          // 单击即跳到主列表该字段位置。该链接**不再有双击手势**（双击要等 300ms 判定，
          // 体验差；要看该字段的关联日志行请用字段详情页标题后的 ▸）。
          jumpToFieldRow(jfield.getAttribute('data-jch'), jfield.getAttribute('data-jsrc'),
            jfield.getAttribute('data-jump-field'));
          return;
        }
        const fmsg = e.target.closest('[data-field-msg]');
        if (fmsg) { jumpToFieldMsg(fmsg.getAttribute('data-field-msg'), fmsg.getAttribute('data-fch'), fmsg.getAttribute('data-fsrc'), fmsg.getAttribute('data-ffield')); return; }
        const detail = e.target.closest('[data-detail]');
        if (detail) {
          // 单击「报告字段」即时打开比较详情：不做双击判定（详情页标题后的 ▸ 可跳到该字段的关联日志行，
          // 因此这里不需要双击手势，避免单击要等 300ms 才弹窗）。
          const loc = parseFieldLoc(detail.getAttribute('data-detail'));
          openModal(loc.channel, loc.source, loc.id);
          return;
        }
        const ign = e.target.closest('.ignore-btn');
        if (ign) { toggleIgnoreByKey(ign.getAttribute('data-ignore')); return; }
        const exp = e.target.closest('#exportIgnoreBtn');
        if (exp) { exportIgnoreConfig(); return; }
        const mgr = e.target.closest('#manageIgnoreBtn');
        if (mgr) { openIgnoreManager(); return; }
        const imp = e.target.closest('#importIgnoreBtn');
        if (imp) { document.getElementById('importIgnoreFile').click(); return; }
        const bulk = e.target.closest('.bulk-toggle');
        if (bulk) { openBulkIgnoreDialog(); return; }
        const cf = e.target.closest('[data-cf]');
        if (cf) { openCompareFilter(cf); return; }
        const hf = e.target.closest('.hf-toggle');
        if (hf) { openHfPopover(hf); return; }
        const mhf = e.target.closest('.mhf-toggle');
        if (mhf) { openMsgFilterPopover(mhf); return; }
        const special = e.target.closest('.special-toggle');
        if (special) { openSpecialPopover(special); return; }
        const colToggle = e.target.closest('.col-toggle');
        if (colToggle) { openColumnMenu(colToggle); return; }
        const th = e.target.closest('th.sortable');
        if (th && !e.target.closest('.hf-toggle') && !e.target.closest('.mhf-toggle') && !e.target.closest('.special-toggle') && !e.target.closest('.bulk-toggle') && !e.target.closest('.col-resize')) {
          const key = th.getAttribute('data-sort');
          const sort = state.tab === 'fields' ? state.sort : (state.tab === 'compare' ? state.compare.sort : state.msgSort);
          if (sort.key === key) {
            if (sort.dir === 1) sort.dir = -1;
            else if (sort.dir === -1) { sort.key = ''; sort.dir = 1; }
          } else { sort.key = key; sort.dir = 1; }
          state.page = 1;
          state.msgPage = 1;
          renderContent();
        }
      });

      // 「完整日志」字段关联行高亮：焦点消失即取消（字段日志行带 tabindex=-1，点击会聚焦它；
      // 点到别处 / 切到别的行 / 窗口失焦都会触发 focusout → 清掉上一组高亮；
      // 若焦点紧接着落到另一条字段日志行，随后的 click 会重新高亮它那一组）。
      document.getElementById('content').addEventListener('focusout', function (e) {
        if (!LOG_FIELD_SELECTION) return;
        if (e.target && e.target.closest && e.target.closest('.log-line[data-log-key]')) clearLogFieldHighlight();
      });

      document.getElementById('content').addEventListener('mousedown', function (e) {
        const handle = e.target.closest('.col-resize');
        if (!handle) return;
        const colKey = handle.getAttribute('data-resize');
        const cw = COL_WIDTHS[colKey];
        if (!cw || cw.resizable === false) return;
        e.preventDefault();
        const startX = e.clientX;
        const startW = colWidth(colKey);
        const guide = document.createElement('div');
        guide.className = 'col-resize-guide';
        document.body.appendChild(guide);
        const header = handle.closest('th');
        if (header) header.classList.add('resizing');
        document.body.classList.add('col-resizing');
        function onMove(ev) {
          const w = Math.max(cw.min, Math.min(cw.max, startW + (ev.clientX - startX)));
          state.colWidths[colKey] = w;
          applyColWidth(colKey);
          guide.style.left = ev.clientX + 'px';
        }
        function onUp() {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          document.body.classList.remove('col-resizing');
          guide.remove();
          if (header) header.classList.remove('resizing');
        }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });

      document.getElementById('content').addEventListener('mouseover', function (e) {
        if (!APP_FEATURES.columnHover) return;
        const cell = e.target.closest('#content th, #content td');
        if (!cell) {
          document.querySelectorAll('#content .col-hover').forEach(function (el) { el.classList.remove('col-hover'); });
          return;
        }
        const table = cell.closest('table');
        if (!table) return;
        const idx = Array.prototype.indexOf.call(cell.parentElement.children, cell);
        document.querySelectorAll('#content .col-hover').forEach(function (el) { el.classList.remove('col-hover'); });
        table.querySelectorAll('tr').forEach(function (tr) {
          const c = tr.children[idx];
          if (c) c.classList.add('col-hover');
        });
      });

      document.getElementById('content').addEventListener('change', function (e) {
        if (!e.target) return;
        if (e.target.id === 'pageSize') {
          state.pageSize = parseInt(e.target.value, 10);
          state.page = 1;
          renderContent();
        } else if (e.target.id === 'compareMode') {
          state.compare.mode = e.target.value;
          if (isMultiMode() && state.compare.mode === 'item') ensureAllLoaded().then(renderContent);
          else renderContent();
        }
        else if (e.target.id === 'compareChannelA') { state.compare.channelA = e.target.value; renderContent(); }
        else if (e.target.id === 'compareChannelB') { state.compare.channelB = e.target.value; renderContent(); }
        else if (e.target.id === 'compareItemB') { state.compare.itemB = e.target.value; renderContent(); }
        else if (e.target.id === 'comparePageSize') { state.compare.pageSize = parseInt(e.target.value, 10); state.compare.page = 1; renderContent(); }
        else if (e.target.id === 'msgPageSize') { state.msgPageSize = parseInt(e.target.value, 10); state.msgPage = 1; renderContent(); }
      });

      document.addEventListener('keydown', function (e) {
        const t = e.target;
        const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
        if (e.key === 'Escape') {
          if (CTX_DEF_POPUP) { closeCtxDefPopup(); return; }
          if (RULE_POPUP) { closeRulePopup(); return; }
          if (VAL_PANEL) { closeValPanel(); return; }
          // 导出进行中：ESC 不关窗 —— 请求还在跑，关了结果/失败面板就丢了（要等结果出来）
          if (document.querySelector('.exp-backdrop[data-exp-busy="1"]')) return;
          // 健康总览统计进行中：同理，ESC 也不关窗
          if (document.querySelector('.modal-backdrop[data-ho-busy="1"]')) return;
          // 验证任务执行中：ESC 不关抽屉（输出还在流，关了面板就丢了）
          if (document.querySelector('.tw-backdrop[data-task-busy="1"]')) return;
          // 验证任务向导：全窗只有右上角的 ✕ 能关 —— ESC 一律不关（点遮罩也不关，见 task-wizard.js）
          if (document.querySelector('.tw-backdrop')) return;
          // 统计结果 / 导出 / 统计选项：ESC 关**最上面那层**并走它自己的收尾（挂 backdrop.__escClose），
          // 否则叠了两层时会关掉下面那层、留下孤儿弹窗。
          const escModals = document.querySelectorAll('.modal-backdrop');
          if (escModals.length) {
            const escTop = escModals[escModals.length - 1];
            if (typeof escTop.__escClose === 'function') { escTop.__escClose(); return; }
          }
          if (document.querySelector('.modal-backdrop')) { closeModal(); return; }
          if (POPOVER.el) { closePopover(); return; }
          return;
        }
        if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
        if (document.querySelector('.modal-backdrop')) return;
        if (!APP_FEATURES.keyboardShortcuts) return;
        if (e.key === '/') { e.preventDefault(); const s = document.getElementById('search'); if (s) s.focus(); notifySearchLocked(); return; }
        if (e.key === '?') { e.preventDefault(); openHelp(); return; }
        if (e.key === 'g' || e.key === 'G') { if (APP_FEATURES.globalSearch) { e.preventDefault(); openGlobalSearch(); } return; }
        if (e.key === 'h' || e.key === 'H') { if (APP_FEATURES.healthOverview) { e.preventDefault(); openHealthOverview(); } return; }
        if (e.key === 'j' || e.key === 'J') { e.preventDefault(); moveItem(1); return; }
        if (e.key === 'k' || e.key === 'K') { e.preventDefault(); moveItem(-1); return; }
        // L：锁定 / 解锁当前过滤（「逐 item 查看同一批字段」的开关）。
        // 只作用于「字段比较」tab —— 锁定的是那里的过滤，在别的 tab 按下去既看不到标签也看不到按钮。
        // L：锁定过滤（任何页签都可用；该页没有可锁的过滤时 toggleFilterLock 内部直接返回）
        if (e.key === 'l' || e.key === 'L') { e.preventDefault(); toggleFilterLock(); return; }
      });

      // 表格行键盘导航：↑/↓ 移动焦点，Enter 打开字段详情，Space 切换忽略。
      document.addEventListener('keydown', function (e) {
        const t = e.target;
        if (!t || t.tagName !== 'TR' || t.getAttribute('tabindex') !== '0') return;
        const tbody = t.parentElement;
        if (!tbody || tbody.tagName !== 'TBODY') return;
        const rows = Array.prototype.filter.call(tbody.children, function (tr) { return tr.getAttribute && tr.getAttribute('tabindex') === '0'; });
        if (!rows.length) return;
        const idx = rows.indexOf(t);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const next = e.key === 'ArrowDown' ? Math.min(idx + 1, rows.length - 1) : Math.max(idx - 1, 0);
          if (rows[next] && rows[next] !== t) rows[next].focus();
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          const fid = t.getAttribute('data-fid');
          if (fid) { const loc = parseFieldLoc(fid); openModal(loc.channel, loc.source, loc.id); return; }
          const ign = t.querySelector('.ignore-btn');
          if (ign) ign.click();
          return;
        }
        if (e.key === ' ' || e.key === 'Spacebar') {
          const ign = t.querySelector('.ignore-btn');
          if (ign) { e.preventDefault(); ign.click(); }
        }
      });

      document.addEventListener('click', function (e) {
        if (CTX_DEF_POPUP && !e.target.closest('.ctx-def-popup') && !e.target.closest('.ctx-tag')) closeCtxDefPopup();
        if (RULE_POPUP && !e.target.closest('.rule-popup') && !e.target.closest('[data-rule-popup]')) closeRulePopup();
        if (VAL_PANEL && !e.target.closest('.val-panel') && !e.target.closest('[data-val-expand]')) closeValPanel();
        if (BATCH_QD && !e.target.closest('#batchPanel') && !e.target.closest('#favoritesPanel') && !e.target.closest('.batch-qd') && !e.target.closest('#batchBadge')) hideBatchQuickDetail();
        const cp = e.target.closest('[data-copy]');
        if (cp) {
          copyText(cp.getAttribute('data-copy'));
          const old = cp.textContent;
          cp.textContent = '✓';
          cp.classList.add('copied');
          setTimeout(function () { cp.textContent = old; cp.classList.remove('copied'); }, 1200);
        }
      });

      // 批次目录双击：在系统文件管理器中打开对应目录（需服务端 features.revealPath 开启）。
      document.addEventListener('dblclick', function (e) {
        const el = e.target.closest('[data-reveal-dir]');
        if (!el) return;
        e.preventDefault();
        revealBatchDir(el.getAttribute('data-reveal-dir'));
      });

      // 列表/页面滚动时关闭 Ctx 详情弹框（捕获阶段，覆盖嵌套滚动容器）；
      // 弹框自身内部滚动（命中情况/规则原始配置）不关闭。
      document.addEventListener('scroll', function (e) {
        if (CTX_DEF_POPUP && !CTX_DEF_POPUP.contains(e.target)) closeCtxDefPopup();
        if (RULE_POPUP && !RULE_POPUP.contains(e.target)) closeRulePopup();
        if (VAL_PANEL && !VAL_PANEL.contains(e.target)) closeValPanel();
        // 通用浮层（表头筛选等）在容器滚动后会与锚点脱节，一并关闭；浮层自身内部滚动不关闭。
        if (POPOVER.el && !POPOVER.el.contains(e.target)) closePopover();
      }, true);
    }

    function applyFeatureVisibility() {
      const el = function (id) { return document.getElementById(id); };
      const searchWrap = el('itemSearch') ? el('itemSearch').parentElement : null;
      if (searchWrap) searchWrap.style.display = APP_FEATURES.sidebarSearch ? '' : 'none';
      const gsBtn = el('globalSearchBtn');
      if (gsBtn) gsBtn.style.display = APP_FEATURES.globalSearch ? '' : 'none';
      const hBtn = el('healthBtn');
      if (hBtn) hBtn.style.display = APP_FEATURES.healthOverview ? '' : 'none';
      const expBtn = el('exportBtn');
      if (expBtn) expBtn.style.display = APP_FEATURES.dataExport ? '' : 'none';
      const dock = el('batchDock');
      if (dock) dock.hidden = !APP_FEATURES.recentBatches;
      const panel = el('batchPanel');
      if (panel) panel.hidden = !(APP_FEATURES.recentBatches && BATCH_STATE.expanded);
      const favPanel = el('favoritesPanel');
      if (favPanel) favPanel.hidden = !(APP_FEATURES.recentBatches && BATCH_STATE.favoritesOpen);
      const badge = el('batchBadge');
      if (badge) badge.hidden = !(APP_FEATURES.recentBatches && BATCH_STATE.active);
    }

    async function initApp() {
      await loadAppConfig();
      await loadI18n();
      await loadBatchHelp();
      loadPrefs();
      loadPinnedId();
      await loadFavorites();
      applyTheme(THEME);
      applySidebarWidth();
      applyBatchSide();
      applyBatchDockY();
      applyBatchListH();
      await loadBatchesIndex();
      applyFeatureVisibility();
      // 启动加载优先级：URL batch > 置顶 > 上次 > 默认数据。
      const urlBatch = hashParams().batch;
      let loaded = false;
      if (urlBatch) {
        const b = batchById(urlBatch);
        if (b && batchCompatible(b)) {
          const ok = await loadBatchData(b, false, resolveUrl(indexBaseUrl(), b.dataUrl || ''));
          if (ok) loaded = true;
        } else {
          setBatchNotice(b ? t('batchUrlIncompat') : t('batchUrlMissing'));
        }
      }
      if (!loaded) {
        const pinned = restorePinnedBatch();
        if (pinned) {
          const ok = await loadBatchData(pinned.batch, pinned.forced, resolveUrl(indexBaseUrl(), pinned.batch.dataUrl || ''));
          if (ok) loaded = true;
        }
      }
      if (!loaded) {
        const restored = restoreActiveBatch();
        if (restored) {
          const ok = await loadBatchData(restored.batch, restored.forced, resolveUrl(indexBaseUrl(), restored.batch.dataUrl || ''));
          if (ok) loaded = true;
        }
      }
      if (!loaded) {
        await loadIgnoreConfig();
        DATA = await loadData();
      }
      initState();
      await ensureHashItemLoaded();
      applyHash();
      applyDateFilterVisibility();
      applyFeatureVisibility();
      bindEvents();
      render();
      preloadAllItems();
      renderBatchDock();
      renderBatchPanel();
      renderBatchBadge();
      renderForceBanner();
      syncMiniSummary();
      const boot = document.getElementById('boot');
      if (boot) { boot.classList.add('done'); setTimeout(function () { boot.remove(); }, 200); }
    }

    function applyDateFilterVisibility() {
      const dates = {};
      DATA.items.forEach(function (it) { dates[it.reportDate] = true; });
      document.getElementById('reportDateWrap').style.display = Object.keys(dates).length <= 1 ? 'none' : '';
    }

    // 启动期任何未预期异常都不能把用户留在全屏骨架层（观感等同空白页）：
    // 无条件移除 #boot，并用最少 DOM 依赖的方式给出可读提示；
    // 提示后附「或 回到主页」链接，指向 web 根（不含查询参数与深链接）。
    function bootFailed(err) {
      try { console.error('[boot] 初始化失败：', err); } catch (e) {}
      const boot = document.getElementById('boot');
      if (boot) boot.remove();
      if (document.getElementById('bootError')) return;
      const bar = document.createElement('div');
      bar.id = 'bootError';
      bar.className = 'boot-error';
      bar.setAttribute('role', 'alert');
      bar.appendChild(document.createTextNode(t('bootError') + ' ' + t('bootErrorOr') + ' '));
      const home = document.createElement('a');
      home.className = 'boot-error-home';
      home.href = webRootUrl();
      home.textContent = t('bootErrorHome');
      bar.appendChild(home);
      (document.body || document.documentElement).appendChild(bar);
    }

    if (typeof document !== 'undefined' && document.getElementById) initApp().catch(bootFailed);

    // 供 Node 测试与工具使用的导出（纯函数 + 测试挂点）。
    export {
      groupedToFlat, flatToGrouped, parseIgnoreImport, applyIgnoreImport, msgIgnoreKey, msgIsIgnored,
      filteredFields, getMsgRows, diffSegments, sortValue,
      parseSearchQuery, makeMatcher, matchRow, stateToHash,
      fieldMsgCount, rowPageFor,
      // 本地缓存作用域（纯函数）：键清单 / 按作用域清除 / IDB key 判定。
      localCacheKeys, clearLocalCacheStorage, idbKeyInScope,
    };
    export const __test = {
      setState(s) { state = s; },
      // 与生产加载链路一致：先把顶层登记表的定义补回 item，再交给上层使用。
      setData(d) {
        DATA_REGISTRIES = registriesOf(d);
        DATA = hydrateDataset(d);
        return DATA;
      },
      setIgnoreConfig(c) { IGNORE_CONFIG = c; },
      // 功能开关（沿用 config.json 的 features 语义）：测试可临时关掉某项验证门禁。
      setFeatures(patch) { APP_FEATURES = Object.assign({}, APP_FEATURES, patch || {}); return APP_FEATURES; },
      getFeatures() { return APP_FEATURES; },
      getData() { return DATA; },
      // 数据导出（向导里用到的纯计算部分，供测试直接调用）
      setExportConfig(c) { EXPORT_CFG = c || null; return EXPORT_CFG; },
      exportCfg,
      exportDefaultState,
      parseExportIds,
      exportTargets,
      exportItemCols,
      exportFieldCols,
      buildExportPayload,
    };
  