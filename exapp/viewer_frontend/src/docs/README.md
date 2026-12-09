# CCP Report Validation Result Viewer（前端查看器）

金融监管报告比较结果的**单页查看器**与**单一批次扫描服务**，两者已整合进同一个 Node HTTP 服务。

- 技术栈：原生 JavaScript（ES Modules）+ Node.js 内置模块（**零运行时依赖**）
- 运行时：Node.js **>= 24**
- 入口：`server.js`（静态站点 + 批次扫描 API 合二为一）

## 特性

- **New Validation（验证任务向导，独立模块）**：顶栏按钮打开抽屉式向导，把「任务类型 / 日期 / 环境 / 验证项目 / 额外参数 / 任务信息 / 执行前提醒」逐步配置成一条 CLI 命令并执行，
  实时展示带 ANSI 颜色的终端输出；执行期间整窗锁定，支持停止与输出下载。参数绑定全部走独立配置 `task-config.json`，
  说明见 [`docs/TASK.md`](TASK.md)。
- **保留原有全部 UI 风格**：11 套主题、17 列可配置字段比较表（列可见性与显示名见「配置」的 `columns`）、侧栏虚拟滚动、健康总览、全局搜索、字段对比（Compare）、消息忽略、批次 dock 面板等。
- **单文件 / 多文件数据模式**：
  - 单文件：一个 `report-validation-data.json` 包含全部 item。
  - 多文件：`report-validation-data.json` 为清单（manifest），每个 item 一个独立文件，支持**动态加载**、跨文件**搜索/筛选/统计**。
  - 清单的**顶层字段与单文件模式完全一致**（`mode` / `reportEnv` / `creationType` / 三张声明表 `reportChannelDefs`·`sourceChannelDefs`·`usedCtxKeyDefs` / `skippedItems`），只把 `items` 换成轻量条目（`file` + 预计算 `summary`）；Java 生成器（`validationJsonJob -m multi`）与 `splitToFiles()`（JS / Java）都会写出这些字段，且**键顺序一致**：`mode` → `reportEnv` → `creationType` → `reportChannelDefs` → `sourceChannelDefs` → `usedCtxKeyDefs` → `skippedItems` → `items`。
  - 所有近期功能（typed Ctx 标签/弹框、批次删除/收藏、新增徽章、可配置默认数据源、空数据占位、来源渠道筛选、字段详情左右导航与规则折叠、任务说明扩展内容等）均同时适配单文件与多文件模式。
- **任务说明扩展内容（`descriptionEx`，只读）**：`batch-meta.json` 可选字段 `{ contentType, plainContent }`；`contentType: "markDownTable"` 时把 Markdown 表格渲染到「任务说明」**末尾**（**表头 `⚲` 字段筛选**（与主列表同款浮层输入框，列间 AND）/ **列排序**（升序 → 降序 → 原序）/ **分页**（紧凑页码 17×17 + 轻灰当前页，位于表格右上，每页 `limits.descExPageSize` 默认 5））；
  总页数 `≤ 3` 时不显示排序/筛选图标；列宽按**整表最大内容宽度**定宽（分页/排序切换时宽度固定，单列 56–360px）；页码控件位于表格右侧、**默认收起**（`▸` 展开 / `▾` 收起）、展开后为简约主题色竖向页码，仅 1 页时不显示；
  该块采用**弱化配色 + 虚线边框**的描述性样式（无独立工具条、无强调色、无冗余提示文案），与主题内容拉开层次；
  内容**不进批次索引**（索引只写 `metaUrl`，打开「任务说明」时懒加载 `batch-meta.json`），不显示在批次详情，也不可通过「编辑批次描述」/ `POST /api/batch` 修改；
  开关 `features.descriptionEx`（所有配置文件默认 `true`），契约与扩展步骤见 [`docs/DATA_SCHEMA.md` §6.3](DATA_SCHEMA.md)。
- **item 只保留 ctx 命中，定义在顶层 `usedCtxKeyDefs`**：`item.ctxDtls = [ { id, hits } ]`（按 **ctxKey id** 引用，`hits` 是本 item 的命中摘要），
  ctxKey 的 `name` / `type` / `rules` / `def` 只在顶层声明表 `usedCtxKeyDefs = [ { name, id, … } ]` 里写一次（见 `docs/DATA_SCHEMA.md` §3.1）。
  - 为什么用数组 + id：同一个 dataset 里可能出现 **ctxKey 名相同、id 不同** 的情况（不同注册表 / 租户带来的同名 ctx），对象键会把后一条整条覆盖掉。
    **旧的对象形态（`usedCtxKeyDefs = {<ctxKey>:…}`、`item.ctxDtls = {<ctxKey>:{hits}}`）仍然可读**（格式版本号不变），但两种形态不得混用。
  - 声明表里存在同名多条目时，界面用 `name#id` 区分（`display` 字段，由 `hydrateItem()` 现算）；旧对象形态下则无法表达同名不同 id（校验器会要求改用数组）。
  - `rules` 为**规则名数组**：`fmd` 字段映射 / `cvt` 值转换 / `vdt` 终值校验；同一 ctx 可配置在多种规则中；`type` 为 `builtin`（内置）/ `user`（用户自定义）。旧的数字 `scopes: [1,2,3]` 已废弃（查看器仍能读老数据）。
  - 主列表「命中Ctx」列展示各规则 `metaCtxs` 的 id 并集（解析为 CtxKey），统一使用主题配色标签；字段详情页各规则 section 直接展示各自 `metaCtxs` 的 id 引用（`ctxRaw` 为命中 ctxKey 的原始表达式）。
  - 「命中Ctx」标签单击即弹出定义/命中详情（主列表与详情页均可，弹框跟随标签，长文本/多行可滚动），命中详情内展示该 CtxKey 的**全部 rules** 徽章。
- **字段定义注册表在 report channel 级别**：`reportChannelDefs[].fieldDefs`（`id` / `name` / `userTag` / `type`）每个报告渠道各自维护（不同渠道的字段定义不同）；
  比较字段通过 `id` 关联**其父报告渠道**的 fieldDefs（同名不同渠道的字段 id 也不相同）；查看器 hydrate 时会把它注入 item 渠道，下游逻辑无感。
- **默认数据源可配置**：`urls.defaultDataMode` 取值 `init`（不加载任何文件，直接用空数据集）、`default`（加载默认模板数据，即 `urls.defaultData`；未配置时就是主数据文件 `urls.data`）或某个已扫描批次名（加载该批次数据）；其他值等同 `default`。
  - 空数据集下「运行环境」显示为空（`reportEnv` 为 `INIT`），查看器展示友好空状态 —— 不再需要单独的空占位数据文件。
- **批次管理**：批次软删除（元数据 `deleted` 标记），可即时撤销/确认删除；删除后即时以删除样式区分，刷新/重启后默认不再展示；搜索/筛选/统计默认只作用于正常批次。
  - 批次面板右上角的范围按钮为**三态循环**：`≡` 全部批次 → `✓` 仅看兼容 → `🗑` 全部批次(含已删除) → `≡`。
  - 「全部批次(含已删除)」范围会展示带 `deleted` 标记的批次（批次名置灰 + 「已删除」徽章），可查看详情、参与排序/搜索/筛选，但**不支持加载 / 收藏 / 删除 / 钉住**等操作。
  - 扫描器不再跳过 `deleted` 批次，而是带上 `deleted` 标记写入 `batches-index.json`（因此服务端 `POST /api/batch { deleted: false }` 可恢复）。
- **批次标签（`tags`）**：`batch-meta.json` 的 `tags` 字符串数组（去空白 / 去重 / 单个 ≤ 24 字符 / 最多 12 个），在列表卡片与详情中展示（卡片中位于 item 数量标签之前）。
  - 筛选面板在「报告环境」下方提供**按标签筛选（多选）**：`筛选 ▾` 展开后点「标签 ▾」（`#batchTagBtn`）打开**标签面板**，候选项来自当前范围（`scopeBatches()`）的批次标签去重收集，每行显示该标签**命中的批次数**（`batchTagFacets()`，同一批次内重复标签只计一次）。
    - **或 / 与**：面板**标题行右侧**的分段开关（与「按标签筛选」同行，胶囊轨道 + 选中项实心 accent 填充、`aria-pressed` 同步，字号向标题文字看齐；`BATCH_TAG_MODES = ['any','all']`）——「或」= 命中任一所选标签，「与」= 须同时命中全部所选标签；纯函数 `batchTagMatch(batchTags, selected, mode)` 判断，未知 mode 退化为 `any`，精确字符串比较（大小写 / 空白敏感），未选任何标签时不过滤（此时点「与」会回落为「或」）。
    - **候选过多时用搜索**：候选数 ≥ `TAG_PANEL_SEARCH_MIN`（11）时才显示面板内搜索框，否则整行隐藏（少量候选直接点选更快）。
    - **已选项即筛选标签**：每个已选标签在批次列表上方各成一条 chip（✕ 只移除该标签，移除最后一个时模式自动回落到「或」）；「与」模式额外一条「标签: 与（同时满足）」chip，点掉即回到「或」。「全选 / 清空」与「已选 N」在面板底部，按钮上同步显示 `标签 · N ▾` 并用 `has-filter` 高亮。
    - **失效标签自动剔除**：`pruneBatchTags()` 在每次 `renderBatchPanel()` 开头按 `scopeBatches()` 裁剪已选标签（例：切到「全部批次(含已删除)」又切回，或删除了唯一带该标签的批次），避免"筛出 0 条却看不出原因"。
    - **面板打开时只重绘列表**：勾选 / 模式切换 / 全选清空只调 `renderBatchList()` + `updateBatchTagButton()`，**不**调 `renderBatchPanel()`（否则浮层 anchor 失效、面板闪一下重开）；搜索框输入只过滤候选行。标签状态 `BATCH_STATE.tags` / `tagMode` 仅存内存（不进 localStorage / hash）。
- **批次编辑（✎，仅兼容批次）**：列表卡片提供铅笔入口，可同时编辑**批次名 / 批次描述（多行）/ 标签**，保存后经 `POST /api/batch` 直接回写 `batch-meta.json`（不兼容与已删除批次不提供该入口，也拒绝保存）。删除 / 收藏 / 编辑等全部元数据写回都走同一入口并带 `If-Match` 乐观并发（写前先取 `GET /api/batch` 的 `etag`，冲突时提示「批次元数据已被其他会话修改」并用服务端返回的最新 etag **重放一次**；因 `POST /api/batch` 是字段级补丁，重放不会覆盖其它字段）。
  - **批次名允许重复**：若输入的名称与其它批次重名，编辑器仅给出告警（列出同名批次 ID）且**不阻止保存**——与 `urls.defaultDataMode` 按批次名解析时取首个匹配的现状一致；批次名为空则不提交（服务端也返回 400）。
- **批次详情里的复制按钮**：批次详情的「批次目录」、「命令行参数」、「批次描述」都在标题/值行末尾带 ⧉ 复制按钮（`data-copy` + 全局点击代理，点击后图标短暂变 ✓ 并置 `--pass` 色）。图标**默认透明（`opacity: 0`，位置照旧占位）**，鼠标移到该行或图标本身（或键盘聚焦）才浮现，`copied` 期间强制可见；命令行参数复制 `commandLine.join(' ')`（与正文完全一致），批次描述复制原文（不 trim、保留换行）；两段由 `batchDetailCmdHTML()` / `batchDetailDescHTML()` 统一渲染，**详情弹窗**（`openBatchInfo`，`batches.detailMode = modal`）与**悬停小卡片**（`buildBatchQuickDetail`，quick 模式）共用，因此两种交互都有。
- **批次目录双击打开**：批次详情中的「批次目录」支持双击，经 `POST /api/reveal` 在系统文件管理器中打开该目录（`features.revealPath`：dev/test 默认开启，prod 默认关闭；路径限定在批次根目录内）。Launcher 用**系统绝对路径**解析（Windows 用 `%SystemRoot%\explorer.exe`，不依赖 `PATH` —— 某些环境下 `PATH` 含畸形条目会让 Node 的 PATH 查找整体失效，`spawn('explorer.exe')` 直接 ENOENT）；启动失败会如实返回 500 并在页面上提示，不再无声无息。
- **清除偏好记忆（顶栏）**：顶栏帮助按钮右侧新增同风格按钮（逆时针重置箭头内联 SVG 图标，尺寸与帮助按钮一致；hover 提示「清除偏好记忆（语言、列可见性、批次置顶等）」），**无二次确认**，点击即清除**当前作用域**的本地状态（localStorage 5 项 + IndexedDB 数据缓存，共 6 项）；完成后于视口顶部弹出完成提示（`.app-toast`，自动消失）并自动刷新本页。缓存项清单、作用域规则与实现约束见 [`docs/LOCAL_CACHE.md`](LOCAL_CACHE.md)。
  - **按租户隔离**：租户模式下 localStorage 键带 `@<tenantId>` 后缀、IndexedDB key 带 `tenant:<id>:` 前缀（租户标识由服务端在下发的 `/config.json` 里提供，仅 `enabled`/`id`），多租户共用同一 origin 时互不干扰；非租户模式沿用历史键名（不做迁移）。清理不使用 `localStorage.clear()`，也不会删 IDB 库，同源下其它应用/租户的数据不受影响。
  - 开关 `features.clearLocalCache`（`config.json` / dev / test 默认 `true`，**prod 默认 `false`**，关闭时按钮隐藏）；服务器端数据（批次、收藏夹、忽略配置）不受影响。其它已打开的标签页建议一并刷新，否则可能把旧状态写回。
- **主页（顶栏）**：同一排新增按钮（简约房子内联 SVG 图标，与帮助 / 清除按钮同一套 30×30 圆形按钮与 15×15 图标尺寸，画布占比对齐；hover 提示「回到站点根」/ Back to Site Root），点击回到站点根（`origin + pathname`，不带查询参数与深链接）并重新加载页面（先 `history.replaceState` 去掉 query/hash，避免被查看器的 `syncHash` 写回，再 `location.reload`）；与启动失败提示条里的「回到主页」链接共用 `webRootUrl()`；开关 `features.homeButton`（prod 默认 `false`）。
- **数据导出（顶栏「数据导出」按钮，健康总览右侧）**：三步向导「导出选项 → 预览 → 执行」，数据按**与界面完全一致的口径**（`itemStatsPure` / `flatFields` / 已启用渠道）在前端算好后经 `POST /api/export` **直接写到服务端目录**（不弹浏览器保存对话框）：
  - 格式二选一：**Excel** = 单个 `.xlsx`（`Item 概览` sheet + 每个 item 一个字段明细 sheet；sheet 数超过 `limits.warnSheets` 时提示改用 CSV，超过 `limits.maxSheets` 直接禁止导出）/ **CSV** = 目录下 `items.csv` + 每个 item 一个 `fields_<itemId>.csv`（UTF-8 BOM + CRLF，Excel 直接可读）。CSV 不支持多 sheet，所以用多文件表达「每个 item 一份明细」。
  - 范围四选一（第 1 项为侧栏筛选结果）：侧栏筛选结果 / 当前批次 / 只导出指定 id / 排除指定 id；指定 id 可按 `TradeId`（「按 TradeId」）或 `PlatformOriTradeId`（「按 PlatformOriTradeId」，一个 id 可能命中多条 item，全部导出）匹配，两个选项单行并排；未命中的 id 在预览页列出并提示。
  - 列：选项按**两个层级**分区且视觉上明显区隔——「Item 级」（chip 网格，每行一个 item，14 列：TradeId / 对手方 TradeId / 平台 Item Id / 平台 / 产品类 / 产品名称 / 报告渠道 / 来源渠道 / 结果（Item） / 字段总数 / 通过字段数 / 失败字段数 / 通过率 / 未比较数，带「已选 n/m」；`TradeId` / `报告渠道` / `结果（Item）` 是**必填**列（置灰不可取消），默认只勾必填三列 + 字段总数 / 通过字段数 / 失败字段数 / 通过率，对手方 / 平台 Item Id / 平台 / 产品类 / 产品名称 / 来源渠道 / 未比较数 默认不勾选；错误消息数 / 警告消息数已彻底移除）；「字段级」（主色描边的独立卡片 + 开关，每个 item 一份字段明细）。字段级内部：**明细列**在最上面，用一排简单复选框——`TradeId` / 报告渠道 恒携带（默认排最前），`字段名称` / `期望值（EO）` / `实际值（AO）` / `结果` 默认勾选且置灰不可取消，`来源渠道` / `用户标签` / 未转换的两列默认不勾选、按需勾上；**导出字段**是 chip 选择器——左边「待选字段」只列**还没选**的报告字段（取自顶层 `reportChannelDefs[].fieldDefs[].name`，同名跨渠道只记一次；点一下即加入右侧并从左边消失），中间 `→` / `←` 批量加入 / 移除，右边「已选字段」每行是「序号 + 字段名 + ↑ ↓ ✕」（首/末行的方向键禁用，行也可拖动）。移除掉某些字段即只导剩下的；字段默认**全部选中**（每次打开向导都重新全选，不记忆上次的取舍）；字段名顺序只影响面板里的排列，导出明细的行顺序仍按数据原顺序。**Item 级列与明细列都能拖动 chip 调整顺序，导出产物（表头 / 明细列 / CSV 列）一律按调整后的顺序输出**，顺序记在本地偏好里（配置后来新增的列自动补到末尾）。字段级卡片的下边框可以按住向下拖动，把左右两个字段列表一起拉高 / 压矮（夹在 90–380px，双击手柄复位到 150px），高度也记在本地偏好里；**切换导出范围（尤其选「指定包含 / 指定排除」时左栏多出 id 面板）会自动把字段级卡片底部补高到与左侧栏底部对齐**，补高只在切换范围 / 打开向导 / 开关字段级 / 回到第一步时重算，不写进偏好。
  - 预览与结果：第二步是**两列详情**（不设独立数字卡，各项计数就近展示）——左列两张卡片只保留层级徽标（`Item 级` / `字段级`），列数写在卡片底行（`7 列` / `6 列 · 导出字段 14 / 14 · 明细行 970`）；右列是**产物信息**（导出格式与工作表/文件数、导出范围「… · n 个 item」与「指定 n 个 id · 命中 m 个」、匹配方式、**输出目录（绝对路径，过长省略号 + hover 看全）**、数据量（**本地估算**：在算行的同一个循环里按「字符数 + 逗号 / 换行 / BOM + 引号开销」累加，含非 ASCII 的串按 3 字节/字符算，xlsx 再按 `0.45 × 文本 + 0.75 KB/工作表` 折算，所以**刻意偏高**（实测 +1%～+36%），不会低估））与 **工作表 / 文件清单**（`Item 概览` 或 `items.csv` 打头，最多列 5 个，其余概括为「… 共 N 个」）；未命中 id、空范围、sheet 超阈值 / 超上限的提示都在最上方；左下角还有 **自定义导出目录**卡片（**只有输入框 + 「恢复默认」**，默认仍是 `exports`，填的是导出根下的相对子目录，如 `2026-12`，留空即默认且**不记入偏好**；`dataExport.output.allowAbsolutePath` 默认在四份配置里都开启，所以**可以直接填任意绝对目录**（如 `C:/Users/Public/out`，目录不存在会自动创建；关掉该开关则只接受导出根下的相对子目录）；预览里在右列「输出目录」显示完整绝对路径（过长自动换行））；**不提供「选择目录…」**——浏览器的 `showDirectoryPicker()` / `webkitdirectory` 都只给文件夹名、拿不到绝对路径，选了也只能当子目录，容易让人误以为“选哪写哪”，所以直接拿掉，改为提示直接粘贴绝对路径；第三步的完成面板：顶部**绿色成功横幅**（✓ + 导出完成 + 共 N 个文件 · 总大小 + 右侧「在资源管理器中打开」主按钮）→ 三个**统计块**（文件数 / 总大小 / 导出格式）→ **输出目录**（可一键复制，路径完整换行不截断）→ **文件清单表格**（吸顶表头「文件名 / 大小」，图标 + 等宽文件名 + 右对齐大小，可滚动）；结果面板里**不再有「再次导出」**，底部按钮行也整条隐藏（关闭走右上角 ✕ 或点遮罩）。
  - 默认值与可见性全在 `dataExport` 配置里（格式 / 范围 / item 列及其必填与默认勾选 / 字段级列 / 输出目录 / 上限），用户上次的选择存在本地（`reportValidationExportPrefs.v2`，按租户作用域），范围文本不记忆；开关 `features.dataExport`（四个配置文件默认 `true`）。输出目录、路径安全与上限见 [`docs/CONFIG.md` §11](CONFIG.md)。
- **版本兼容性合并到版本号标签**：批次列表卡片、dock 悬停小卡片与批次详情的标签行统一由 `batchBadgesHTML` 渲染，不再单独展示「版本兼容 / 版本不兼容」标签，兼容性以版本号标签的配色 + title 提示表达；详情标签与卡片一致（仅不含 item 数量标签）。
  - **API 版本白名单是配置项**：批次能否加载只看 `batch-meta.json` 的 `formatVersion` 是否在 `config.json` 的 `compatibleApiVersions` 内（默认 `[4]`，会自动补上当前版本 `4`）；**扫描 / 启动校验 / `node lib/validate.js` 的版本闸门也读同一配置项**（不再写死），只有配置缺失/非法时才回退代码常量。写入方（扫描器缺省值 / JS / Java 生成器）仍用代码常量（`public/core.js` 的 `DEFAULT_API_VERSION` / Java `API_VERSION`）。改该配置需重启服务。
- **Item 关联属性浮层（hover 展示）**：主列表「报告日期」左侧的 item id **鼠标悬停**即弹出（原为点击），移出后延迟收起；鼠标进入浮层内部保持展开，便于点击复制。浮层首行为带标签的 `Item ID` 行并附复制按钮（其余行为对手方 Item ID / 平台 Trade ID / 平台 Trade Deal ID，均带复制按钮）。
- **激活筛选标签（chips）与「清除全部」**：
  - Item 列表（左栏）与批次列表都会在列表上方显示当前激活的筛选标签（Item：**报告日期** / 状态 / 平台 / 产品；批次：名称 / 命令行 / 描述 / 日期 / 环境 / 标签），主列表字段筛选同样沿用该样式。批次标签位于列表上方的**独立区域**（在拖动标记之上，不随列表高度拖拽变化，无标签时自动收起）。
  - 标签下方以**小字**（`.chip-count`，`--muted` 11px）显示当前筛选**匹配数量**（`chipMatchCount`：「匹配 N 项」/「{N} matches」）——Item 列表取 `filteredItems().length`，批次列表取 `visibleBatches().length`；无标签时文本为空、整行自动收起（`:empty { display: none }`）。
  - 标签数 **> 1** 时额外显示「清除全部」，一键清除全部标签并重置对应筛选状态与分页（Item 侧含**报告日期**）；单个标签仍可用自身 ✕ 移除。日期筛选的每个入口（📅 浮层、手动输入、✕ 清除、原生日期选择器）都会刷新标签，因此选完日期立刻能看到并可一键移除。
  - **日期提示互斥**：「N 个报告日期（有数据）」/「N 个批次日期（有数据）」提示**仅在未指定具体日期时显示**，选定某个日期后自动隐藏（批次侧 `updateBatchDateHint()`，手动输入即时生效）。
  - Item 列表的标签区高度变化后会自动重算列表起始位置（`renderSidebarChips` → `layoutSidebarList`），**并计入下方计数小字的高度**，避免首个 item 被标签或计数行遮挡。
  - **筛选控件与 state 必须双向同步**：`#itemSearch` / `#itemFilter`（状态下拉）/ `#reportDateFilter` 这三个控件**不随 render 回写**，因此统一由 `syncSidebarFilterControls()`（state → 控件）处理 —— `initState()`（切批次 / 回退默认数据后清空）与 `applyHash()`（深链接回填）**共用同一处**。此前只清 state 不清控件，会出现「下拉仍显示『全部通过』，但过滤标签与 item 列表已经重置」的错位（刷新页面反而是对的，因为控件由 HTML 默认值重建）。
  - **侧栏折叠期间不重排列表**：折叠时 `.sidebar` 是 `display:none`，所有量度都是 0，此时若切 item / 切批次触发 `renderSidebar()`，`layoutSidebarList()` 会写入 `top:0/bottom:0` → 展开后列表**盖住侧栏头部与筛选区**（以前得手动点一下侧栏才恢复）。现在 `layoutSidebarList()` 以 `list.offsetParent === null` 守卫直接跳过（保留上一次正确的 top/bottom），并在 `#sideExpand` 的点击里用 `requestAnimationFrame` 重新排一次（combined 模式直接 `renderSidebarVirtual()` 重建可见窗口）。
- **常驻 item 导航（`‹ N / M ›`，位于「统计图表」图标左侧）**：
  - 位置：详情标题栏 `.item-bar` 里的 `#itemNavBar`，排在 `#reportCats`（统计图表 / 输入·配置文件 / 任务说明 三个 SVG 图标）**之前** → 紧贴「统计图表」左侧；与侧栏标题处 hover 浮出的箭头是两处入口、同一份状态。
  - 显隐：**常驻**，仅当（筛选后的）item 总数 `<= 1` 时隐藏（没有可切换的目标）。
  - 位置数字取**侧栏筛选后列表**（与 `J/K`、`moveItem` 同源），当前 item 被筛掉时显示 `– / M`；两处按钮 HTML 都由 `itemNavButtonHTML()` 生成，首/末项的置灰规则共用 `itemNavState()`。
  - **默认选中的 item = 侧栏列表的第一项**：`initState()` 用 `filteredItems()[0]`（侧栏按报告日期倒序，与数据文件里的顺序不同），而不是 `DATA.items[0]` —— 否则加载批次后位置会显示成「26 / 28」这种非 1 的值，而且选中项还落在侧栏可视区之外。深链接（`item=`）仍然优先。
  - 重算时机：`renderSidebar` 两个分支、`renderSidebarChips`（筛选变化会改总数）。点击由 `#itemNavBar` 自己的委托处理（它不在侧栏内，侧栏的委托覆盖不到）。
  - **为什么不在侧栏里**：`.layout` 是 grid + stretch，侧栏高度严格等于详情列高度，而 `.table-wrap` 有 `max-height: 65vh` 内部滚动 → 侧栏可视 item 行数常年固定（实测 1404×898 窗口恒为 5 行），任何「按可视行数显隐」的阈值（试过 `< 3` 与 `>= 8`）都会与主列表高度耦合、难以稳定命中；放到标题栏常驻后与高度无关。
  - 顺带：`pagerHTML()` 在只有 1 页时返回空串（省掉无意义的分页行）。
  - 回归测试：`test/item-nav.test.js`。
- **锁定过滤（逐 item 查看同一批字段 / 同一批消息）**：
  - 入口：过滤标签**行首**「锁定过滤」按钮（`data-lock-filters`，锁定后变实心高亮并显示「已锁定 N」，`aria-pressed` 同步；快捷键 **L，任何选项卡都可用**，该页无可用过滤时内部直接返回）；无过滤时按钮不显示，锁定一个空集合会自动解锁。「清除全部」= 清过滤 + 解锁。
  - **数字与标签必须对得上**：`已锁定 N` 的 N 是「**当前选项卡里可见、且因锁定被保留**的过滤标签数」（字段比较 = 该页全部过滤；消息类页 = 共享的渠道 / 来源渠道 + **该表自己的列头过滤 `msgFilter`**，搜索词只属于字段比较页），由 `lockedVisibleCount()` 统一计算；某页没有可见的锁定标签时**不渲染按钮**（宁可不显示，也不显示一个对不上的数字）。
  - **语义**：锁定 = 切换 item 时**不复位**这些过滤（不是快照），所以锁定期间改过滤是实时生效的，不会出现「快照过期把改动回退掉」。
  - 锁定范围（**按当前选项卡**，`lockedFilterKeys()` 分两支）：字段比较页 = 渠道 / 来源渠道 / 搜索词 / 列头过滤（含汇总卡片的 `result`）/ EO·AO 特殊值；消息类页（警告 / 错误 / 未比较 / 未比较 Item）= 渠道 / 来源渠道 / 该表的列头过滤（`msgFilter`）。**不锁定**侧栏 item 过滤器（`itemSearch` / `itemFilter` / 平台 / 产品 —— 那里是「选哪些 item」，锁定会把自己锁死在列表外）。
  - **跨 item 不切选项卡**：消息类页签锁定后，留在本选项卡切换 item 会保留列头过滤，可直接逐 item 看「同一类消息/同一个过滤条件」的结果；**切到其它选项卡时 `msgFilter` 自动清空**（每张表一套、跟表走，tab 点击处重置），因此不会把 A 表的过滤带到 B 表。
  - **不可应用判定**：只有渠道 / 来源渠道会随 item 不适用（`public/core.js` 的 `scopeFilterDrops()`，渠道被禁用 `enabled:false` 也算不存在）。切换 item（含深链接 / 前进后退）时**只丢弃那一项**并 toast 提示（`lockDropped`），其余过滤继续生效；其余过滤最坏结果是 0 条，属正常结果，不算不适用 —— 空表另有提示（`lockEmptyHint`）。
  - **生命周期**：手动（按钮 / 清除全部 / L）、**切批次自动清除**（`state.filtersLocked` 放在 `state` 内，`initState()` 重建 state 即归零）、**刷新页面自动清除**（不写 localStorage、不进 URL hash）。注意复制的 URL 仍带 `q=` / `filters=` / `ch=`，刷新后**过滤值还在、锁定不再**，与「逐 item」的临时语义一致。
  - 页脚 `meta-note` 常驻「已锁定 N 项过滤，切换 item 时自动套用」（标签栏换行时状态仍可见）；点渠道 tab 只重置 `channel` / `source` 两个键，不再整体重建 `colFilter`（否则会连带清掉列头过滤，表现为「锁定失效」）。
  - 回归测试：`test/filter-lock.test.js`（纯函数 + 源码结构断言）。
- **悬停提示统一带快捷键后缀**（对齐工具栏「全局搜索（G）」「健康总览（H）」的既有惯例）：
  - item 导航：`prevItem` / `nextItem` 文案自带 `（K）` / `（J）`，侧栏标题 hover 箭头与详情标题栏常驻 `‹ N / M ›` **两处共用同一份文案**（都经 `itemNavButtonHTML()` 输出 title/aria-label）。
  - 字段详情页：`modalPrevField` / `modalNextField` 自带 `（←）` / `（→）`，与弹窗内 `ArrowLeft` / `ArrowRight` 的 keydown 绑定一致。
  - 主列表「报告字段」链接：`viewCompareDetailTip` = 「单击查看比较详情（Enter）」—— **原来的「（详情页 ▸ 可定位关联日志行）」已移除**（提示过长），快捷键指向键盘路径「聚焦字段行 → Enter」（见 `#fTbody` 行级 keydown）。
  - 做法：后缀直接写进 i18n 三语文案（不再在代码里拼），改文案时提示与 aria-label 自动同步；回归测试 `test/keyboard-hints.test.js` 会同时校验「文案带后缀」与「实现里确实绑定了该键」。
- **收藏夹**：
  - 按「包名」（`aa.bb.cc`）分层折叠收藏批次；入口位于批次 dock（★）。
  - 收藏/取消收藏会**回写批次元数据**（`favorite` 标记），扫描后仍保留。
  - **自愈（双数据源对账）**：星标来自 `batch-meta.json` 的 `favorite`，收藏夹内容来自 `favorites.json`，两者分开存储，可能因换数据根 / 迁移目录 / 只写成功一半而分叉。服务端在**启动、扫描成功后、元数据写回后的索引重建完成时**自动对账：`favorite: true` 但不在任何收藏包里的批次 → 补进保留包 **`archived`**（不猜原包名；软删除批次不补；幂等；只写 `favorites.json` 不回写 meta），并打一行日志 `收藏自愈（原因）：N 个批次…`。代码见 `lib/favorites.js`（纯函数）+ `server.js` 的 `reconcileFavoritesFile()`。
  - **写入顺序（避免半成功）**：先落库收藏树（`POST /api/favorites`），**成功后才**回写 `batch-meta` 的 `favorite`；任一步失败都会回滚内存并提示（`favSaveFailed` / `favFlagFailed`），不再出现「星标在、收藏夹里没有」或反之。
  - 已收藏批次在批次列表卡片、docker 小卡片与「当前批次」徽章上显式显示 ★ 标记。
  - dock 小卡片**只有一个角标位（左上角）**，同一时刻最多显示一个标记，优先级 `新增 > 置顶 > 收藏 ★ > 版本不兼容`；优先级低的状态**不再换角位显示，直接不显示**（四角各挂一个标记会显得杂乱）。判定集中在 `core.js` 的 `dockBadgeOf()`（纯函数，带单测），完整状态仍写入方块的 `aria-label`，读屏信息不受影响。标记靠**形状 / 颜色**区分：`新增 = 红色实心圆点 ●`、`置顶 = 实心菱形 ◆`、`收藏 = 金色 ★`、`版本不兼容 = 橙色实心圆点 ●`（新增与不兼容同为圆点，靠色相区分）。
  - 记录**收藏时间**（悬停提示）；支持检测被收藏批次是否仍存在（缺失标记）与版本是否兼容（**不兼容**标记）：
    `batchId` 在索引里找不到 / 已软删除 → **缺失**；找得到但 `formatVersion` 不在 `compatibleApiVersions` 内（例如升级数据文件版本号之后）→ **不兼容**（虚线 warn 徽章，处理见 `core.js` 的 `favoriteStateOf()`）。**缺失优先于不兼容**：同一个收藏项只会出现一个徽章。
  - 收藏超过 8 项时显示搜索框，可按「包名 / 批次名」简易搜索。
  - 收藏弹框默认提示包名示例为 `you.category.nickname`。
  - 列表卡片的 ★/☆ 按钮是**开关**：未收藏时弹出「收藏批次」（选择包名）；已收藏时弹出**取消收藏二次确认**（列出该批次所在的收藏包，确认后从所有收藏包移除，取消则不改动）。
  - 收藏夹条目交互：**单击查看详情**（在侧边弹出，与批次列表一致，默认出现在右侧；含版本 / 环境 / 自定义标签等徽章与字段信息），**双击加载**该批次。
  - 批次改名后，收藏夹中缓存的批次名快照同步更新（保存编辑时随 `POST /api/favorites` 一并回写）。
  - **收藏与删除互斥**：已收藏批次不能删除（需先取消收藏）；待删除批次不能收藏。
  - **置顶会自动失效**：批次被物理删除 / 软删除，或升级数据文件版本号后变成**不兼容**时，`prunePinnedBatch()` 强制清除该批次的置顶并提示（不兼容批次不能被默认加载，否则启动会回退到一个加载不了的批次）；`restorePinnedBatch()` 另有一层兼容性兜底。置顶存在 localStorage，键由 `storageKey()` 拼租户后缀，因此**租户模式 / 非租户模式各自生效**。
  - 收藏夹面板与批次面板互斥（打开一个自动隐藏另一个）。
- **「当前批次」徽章**：矩形卡片式 + 悬浮/点击弹出完整批次详情（解决长批次名无法完整显示的问题）。
- **可配置帮助入口**：docker 帮助文档 URL 由 `config.json` 的 `urls.help` 配置；帮助图标显隐由 `features.batchHelp`（true/false）控制。
- **配置切换**：`--config dev|test|prod`（或 `REPORT_VIEWER_CONFIG`）分别加载 `config-dev.json` / `config-test.json` / `config-prod.json`。
- **统一配置入口**：`config.json`（服务端 + 浏览器共用）。
- **数据准确性优先的缓存策略**：静态/数据文件统一返回强 `ETag` + `Cache-Control: no-cache`（每次加载强制重校验，304 不返回陈旧数据）；API 响应 `no-store`。前端用 **IndexedDB + ETag 条件请求**（`If-None-Match`）缓存数据文件，任何内容变更都会因 ETag 变化而重新拉取，**杜绝窜数据/错位**。
- **静态资源压缩（brotli 优先，gzip 兜底）**：可压缩资源（HTML/CSS/JS/MJS/JSON/SVG/TXT）按 `Accept-Encoding` 选编码——支持 `br` 就用 brotli，只支持 `gzip` 就用 gzip，都不支持（或显式 `q=0` 拒绝）就原样下发；无论是否压缩都下发 `Vary: Accept-Encoding`（避免中间缓存把压缩体喂给不支持的客户端）。压缩结果按 `ETag` 缓存（上限 32 项），因此同一文件的重复请求不重复压缩，且与 `If-None-Match` → 304 协商共存。brotli 质量取 **9**（实测样例数据：q4 141 KB/7 ms · q6 95 KB/11 ms · **q9 75 KB/21 ms** · q11 65 KB/**2125 ms** · gzip 208 KB/12 ms —— q9 是拐点，比 q11 快 100 倍只大 13%）。小于 1 KB 的文件与二进制类型不压缩。数据文件本身也改为**紧凑 JSON**（见下条），两相叠加后首屏要传的数据是 4.57 MB → **约 75 KB**。
- **数据文件写紧凑 JSON（体积约为缩进版的一半）**：数据文件由生成器 / 迁移工具 / 合并命令统一经 `lib/json-write.js` 写出，**默认紧凑**（无缩进 + 结尾换行）；缩进只服务于人阅读，却要占 40%+ 体积（实测样例 4.57 MB → 2.69 MB），而查看器只解析内容。需要人工排查时给生成器 / 迁移工具 / `merge-batch` 加 `--pretty` 即可拿到缩进版。**例外（保持缩进）**：`batches-index.json`（索引，人也会看）、`favorites.json` / `batch-meta.json` / 租户配置等用户态小文件（便于手工编辑与 diff；服务端 `POST /api/batch` 写回时也是缩进版）。
- **扫描进度 SSE**：`GET /scan/progress`（`text/event-stream`）实时推送目录/批次/跳过计数；前端在「刷新批次」时订阅并在按钮上显示进度。
- **收藏夹服务端持久化**：`GET/POST /api/favorites` 共享收藏树（多用户一致，非管理员账号可写 `favorites.json`），localStorage 仅作离线回退。
- **忽略配置服务端持久化**：忽略 / 取消忽略 / 批量忽略 / 导入会 `POST /api/ignore` 回写到当前生效的 `ignore-config-by-platform.json`（默认空配置，可按租户隔离；与收藏夹同一套原子写入机制）。「导入」为**分部覆盖**语义（以文件为准，只覆盖文件里出现的部分：警告 / 未比较 XPath / 未比较 CSV，其余保持不变；只接受分组格式），「导出」产物可直接重新导入。多会话并发写入用 `If-Match` 乐观并发保护：遇 409 先以服务端为准重载并重绘（含打开着的管理窗口），再用新 `etag` **重放一次**本次变更；同一浏览器的多个标签通过 `BroadcastChannel('report-viewer-ignore')` 互相同步，标签回到前台时再按 `etag` 校验一次。
- **忽略配置管理（查看 / 删除）**：警告 / 未比较选项卡工具栏的「管理忽略配置」打开模态窗口，按类型分页签查看当前全部忽略项（默认选中入口对应类型），含「忽略条数」列（当前 item 内因该条目被忽略的条数，`countIgnoredByKey`），支持**表头三态排序**、**字段级筛选**（`⚲` 浮层，列间 AND，与主列表同一交互：默认下拉框精确匹配、字段列「关联字段 / 元素」自由输入包含匹配；「忽略条数」列仅支持排序、无筛选图标）与**分页**（每页 `limits.ignoreMgrPageSize` 默认 10；条数 > 20 才显示排序 / 筛选图标，单页时不显示分页控件），以及逐条删除；删除即回写配置文件并立即重绘当前数据集（复用 `POST /api/ignore` 的 `If-Match` 乐观并发，409 冲突按既有策略重新加载）。
- **计算 Worker**：健康总览与全局搜索等重计算移到 Web Worker（`worker.js`，复用 `core.js` 纯函数），失败自动回退主线程同步计算。
- **健康总览的统计进度**：数据量大时（多文件模式要拉几百个 item 文件、或单文件里有几十万字段），从点开「健康总览」到出数字之间原本**没有任何反馈**——多文件模式甚至在开窗前就 `await ensureAllLoaded()`，看起来像卡死。现在：
  - 窗口**立即打开**，统计期间弹窗内容被一层**遮罩盖住并虚化**（`backdrop-filter: blur(4px)`，`.health-overlay`），中间浮一张大卡片：旋转环（conic 渐变 + 径向遮罩挖空） + **26px 大号百分比** + 阶段文案（「正在准备统计…」/「正在加载 item 数据（done / total）」/「正在统计（done / total 个 item）」） + 8px 渐变进度条（`accent → pass`）。遮罩是**阻断式**的（`z-index` 盖住内容、期间锁住弹窗滚动并给足 `min-height: 260px`，避免弹窗还矮时卡片装不下），既醒目也避免统计中途误点下面的筛选；
  - 两段进度映射到同一条：**加载 item 文件**占前 45%（`ensureAllLoaded()` 每批 8 个上报 `{ done, total }`，并与启动期 `preloadAllItems()` **单飞合并**，不会重复拉同一文件、进度也不会来回跳），**分块统计**占 45%→95%（`core.js` 的 `computeHealthChunked()` 每块 250 个 item 回报一次）；
  - 还没拿到任何数字时，进度条走**不确定态流动动画**（`.hp-bar.indeterminate` + `hp-slide`），不会停在 0% 像卡死；
  - 分块结果与 `computeHealthPure()` **整批计算完全一致**（`mergeHealthResults()` 按块累加，测试断 deep equal），所以进度不会以任何方式改变数字；
  - Worker 超时改为「**无进度**超时」（每收到一条 `progress` 消息就重置计时），否则大数据总耗时超过固定 4s 会被误杀、再退回主线程白算一遍；主线程回退路径也分块算并**每块让出一帧**，否则长任务会占满主线程，进度条与界面一起卡住；
  - 完成后停在 100% 约 220ms 再收起（直接消失会让人怀疑没算完）；`prefers-reduced-motion` 下关闭旋转与滑动动画、改为常亮条。回归测试：`test/health-progress.test.js`。
- **健康总览「各 item 失败情况」的可读性与流畅度**：item 一多这个列表点折叠 / 翻页 / 排序就会卡一下——DOM 本来只有 30 行/页，卡的是**每次交互都重跑了一遍整批统计**。现在：
  - **折叠 / 翻页 / 排序只重绘不重算**：`HEALTH_CACHE` 按 `date|channel|统计计划签名` 缓存上一次统计结果，`repaintHealthFromCache()` 直接重绘；只有切换报告日期 / 渠道、或改了「统计选项」才需要重算（`renderHealthBody` 在开始计算时立即让缓存失效，避免拿旧结果）。
  - **页码窗口化**：`healthPagerHTML()` 改用 `pageItems()`（`‹ 1 … 5 6 7 … 20 ›`）。原来是把 `1..pages` 全量铺出来，一万个 item 就是 300+ 个按钮（错误 / 警告分布两张表同样受益）。
  - **「Item 详细列表」表格式结果**（原名「各 item 失败情况」）：标题行左侧是标题 + 「共 N 个」徽章，右侧是**列表内搜索框**（只匹配 item id 或平台 Trade ID，纯前端过滤，不重跑统计）；标题行下方是表格，列为
    `Item` / **通过**（绿）/ **失败**（红）/ **字段总数** / **通过率**（固定两位小数，100% 绿、否则红）/ **分布**（通过+失败堆叠条）/ **详情**。
    不再有「正常 / 存在失败」状态胶囊——它和「失败」列、堆叠条、通过率重复。统计结果放在表里，百分比统一保留两位小数（`rateText2()`），例如 `13.64%`。
    堆叠条**只有绿 + 红两段**：本项目的 item 结果只有 `PASSED` / 非 `PASSED`，**没有「警告」结果类型**（警告是消息，不是字段结果），所以不画第三段。
    「详情 ›」会**关掉健康总览并把左侧切到该 item**（等价于在侧栏点它），行悬停仍给出「通过 6 / 失败 38 / 字段总数 44 · 通过率 13.64%」。列表**默认每页 10 条**，底部显示当前区间（`1–10 / 128`）。
  - **过滤空行**：按渠道筛选后，作用域内 0 个字段的 item 不再列成 `0/0 · 0%`（样例数据筛 JSFA 时会多出 6 行这种噪声）。
  - **items 不再每次重发**：`postMessage` 发送 `DATA.items` 需要**结构化克隆整份数据**（大数据下可达数百 ms）。现在只有「数据数组换了 / 懒加载补齐了新 item / 忽略配置 etag 变了 / Worker 实例重建」时才随请求下发，否则 Worker 复用自己缓存的那份（`worker.js` 的 `HEALTH_ITEMS`）。切渠道 / 日期不再卡一大下。回归测试：`test/health-peritem.test.js`。
- **健康总览改为「上下两层页签」布局**：原来所有区块（统计卡 → 图表 → Item 明细 → 两张分布表）纵向堆在一页，item 一多就要一路滚到底才能看到分布表，滚回来又丢了位置。现在分两层：
  - **上层 = 跨 item 的汇总视图**：`总体概览` / `错误分布` / `警告分布`（后两个分别受 `features.healthDist`、`features.warnings` 控制，关掉时页签直接不出现；当前页签不可用时自动回退到「总体概览」）。页签右侧带「（共 N 条）」弱化计数。
  - **下层 = 逐个 item 的明细**：`Item 详细列表（共 N 个）` 常驻在上层内容下方（用虚线分隔 + 独立页签栏表示层级），切换上层页签不会把它顶掉。
  - **两层之间可拖动调整高度**：分隔条 `.ho-splitter`（上下拖动光标）拖定上层高度（夹在 180px 与「弹窗高度 − 150px」之间，永远给明细留位置），拖过之后上层固定高度、内容在层内滚动（此时图表区不再自己限高，避免两条滚动条叠在一起）；高度存在 `HEALTH_SPLIT_H` 里，切页签 / 搜索 / 翻页重绘后保持，重新打开弹窗回到自动高度。
  报告日期 / 渠道筛选留在两层页签**上方**（对所有内容生效），统计进度遮罩仍是阻断式的。切页签只走 `repaintHealthFromCache()` 重绘、**不重算统计**；原来的「▸ 折叠标题」随之取消（页签本身就是内容的开关）。窗口为此加宽（`.modal.modal-health`，max-width 1260px / max-height 92vh），图表固定三列排布、同行卡片等高，卡片高度**随条目数自适应**（条形列表超过 200px 才在卡内滚动；单渠道 / 单产品时不会留一片空白），**整体通过率的环图直径也按同一行条形图的条目数动态伸缩（72–124px，环宽与中心字号跟着按比例缩）**，所以「只有一个渠道」时整行高度从 176px 压到 127px；图表区整体限高 360px 并可滚动。回归测试：`test/health-peritem.test.js`。
- **「统计选项」：独立设置窗口 + 统计方式 + 过滤器 + 结果布局（默认值来自配置）**：健康总览筛选行**最右侧**有一个带主题色背景的「统计选项 ⚙」按钮，点击打开**独立的模态设置窗口**（叠在健康总览之上，`z-index: 60`；需手动关闭：✕ / 「关闭」/ 点遮罩，且只关它自己，不会误关健康总览），选项**按类别组织**：`统计方式` → `过滤器` → `结果布局`（`摘要` / `图表` / `明细` 三个子类；「明细」内顺序为 Item 详细列表 → 失败分布（图）→ 错误·警告分布（表））。窗口里的勾选**只改草稿**：点「应用」才写回 `HEALTH_OPTS` + 存盘 + **重新统计**（选项会改变「算哪些统计项 / 用哪些筛选」，所以一律重算，不复用旧缓存）；✕ / 点遮罩关闭 = 放弃改动。**结果布局至少保留 2 项**：不足 2 项时「应用」置灰并在底栏即时提示（`healthLayoutCount()` / `HEALTH_LAYOUT_MIN`）；表单顶部（标题下方）有一行弱化提示（ⓘ 图标 + 细下划线）：「注意：统计选项将以缓存形式存储！」。统计选项的默认值来自 `config.json` 的 `healthOptions`（省略时用内置默认值），用户点过「应用」后写入 `localStorage`（键 `reportValidationHealthOpts.v1`，带租户前缀）并**优先于配置**；「恢复默认」把草稿恢复成配置里的默认值（仍需点「应用」）。配置项明细见 [`docs/CONFIG.md`](CONFIG.md#10-healthoptions)：
  - **统计方式**：`按 fields 统计`（默认，逐字段累加，与字段表 / 侧栏卡片同口径）、`按 Item Id 统计`（一个 item 只算一次，含任一失败字段即算该 item 失败；多渠道不重复计数）或 `按 Item Id(平台) 统计`（同一 `platformOriTradeId` 的多个 item 合成一个统计单元，组内任一 item 任一字段失败即该组失败）。切到 item / 平台口径后，卡片换成对应计数（「通过 Item」/「Item 数(平台) + 通过 Item(平台)」），环图 / 各维度图表 / 失败分布全部按同一口径计数——口径只在 `healthTotals()` 与 `healthGroupStats(..., mode)` 两处定义，不会各画各的。**平台口径的前提是同一平台 Item Id 下的 item 属性一致**（`platform` / `productCategory` / `product`）：不一致时该模式下**中止统计**（顶部提示条列出冲突的平台 Item Id，下方呈空态），其它口径只提示、照常统计；校验在 `core.js` 的 `platformGroupConflicts()`，统计前先跑一遍（空计划，不过字段）。
  - **结果布局**：摘要卡片、6 张图表可**逐张**勾选（整体通过率 / 渠道 / 失败分布 / 产品分类 / 产品 / 平台），以及「错误·警告分布」（警告开关关闭时该项显示为「错误分布」）与两个明细列表（「Item 详细列表」/「Item 详细列表（平台）」）。关掉两个明细列表时，下层页签与拖动分隔条一并消失；全部关掉时总体概览页签给出提示而不是白屏。
  - **「过滤器」**：决定筛选行显示哪几个下拉（报告日期 / 报告渠道 / 平台 / 产品分类 / 产品）。**默认只启用前三个**；未启用的过滤器既不显示，也**不参与统计**（内部按「全部」处理），把它关掉时已选值会重置为「全部」，不会留下「看不见却仍在过滤」的鬼状态。
  - **哪些选项可见也由配置决定**（`healthOptions.show`，结构与选项一一对应）：`false` 的项不出现在窗口里，但仍按配置值生效（相当于管理员锁定）；某个分组一个可见项都不剩时整组连同标题不渲染，整窗一个可见项都没有时连「统计选项」按钮都不显示；「结果布局至少 2 项」的下限随可见项收缩（`min(2, 可见项数)`），不会出现「管理员缩小选项集后用户点不了应用」。`config-prod.json` 即用这套开关把整个「过滤器」分组收进配置（用户改不了，筛选行照旧），并把「失败分布（按渠道）」与「错误·警告分布」默认关闭且不在窗口里出现。
  默认值 = `按 fields` + 完整布局 + 日期/渠道/平台三个筛选，且以上默认值由 `config.json` 的 `healthOptions` 决定；`localStorage` 里的坏数据 / 隐私模式一律回退到配置默认值。回归测试：`test/health-options.test.js`、`test/health-options-config.test.js`。
- **下层两个明细列表：逐个 item / 按平台 Trade ID 合并**：下层页签栏现在有两个页签，切换只重绘不重算（`HEALTH_ITEM_TAB`）：
  - `Item 详细列表（共 N 个）`：一个 item 一行（原有的表）。
  - `Item 详细列表（平台）（共 M 组）`：**按平台 Item Id**（`item.platformOriTradeId`）合并——同一平台 Item Id 下的多个 item 合成一行（字段数 / 通过字段数 / 失败字段数直接相加，另有**组级**的「通过 / 失败」与「Item 数」列），通过率按合计算；**没有平台 Item Id 的 item 自成一组**（用自身 item id 当键），不会把不相关的 item 乱归并。行悬停可看组内 item id（最多 20 个），有自己的搜索框（按平台 Item Id 或组内 item id）与分页。分组逻辑在 `core.js` 的 `healthGroupsPure()`（纯函数），回归测试：`test/health-item2.test.js`。
  两个列表都可在「统计选项 → 结果布局 → 明细」里单独关掉（配置 `healthOptions.items` / `items2`，可见性 `show.items` / `show.items2`）。
- **「统计选项」按钮常驻主题色**：筛选行右侧的入口按钮不再「浅底蓝字 + 悬停才变实色」，而是始终为实心主题色（蓝底白字），与顶栏主按钮同一观感。
- **健康总览的底色体系（跨主题一致）**：卡片 / 页签 / 分隔线不再直接用 `--surface-2`、`--border` 这些"绝对"色值，而是在 `.modal-health` 上用 `color-mix()` 从主题变量推出：`--ho-card`（`--surface` 混 `--text`，深色主题里比弹窗底色略亮、浅色主题里略深）、`--ho-line`（`--border` 混 `--surface`，更柔）、`--ho-hover`（`--accent` 淡染）。原因：在 dark / midnight / graphite / violet / sunset / neon / aurora 这些深色系主题里，`--surface-2` 比弹窗底色深很多，摘要卡与未选中页签会被画成一个个"黑洞"，而图表卡又用 `--surface` 显得完全透明——两类卡看着不像同一层。现在 12 个主题共用一套推导规则，不需要逐个调色；`.chart-card` / `.chart-ring` 同时被侧栏「统计图表」面板复用，因此写成 `var(--ho-card, var(--surface))` 的带兜底形式，那里保持原样。
- **统计前先看开关：未开启的统计项不计算**：健康总览原来是「一次性全算」（字段总数 + 逐 item 失败数 + 消息条数 + 类型×渠道聚合），哪怕图表和分布页签全关了也照跑；数据量大时这些是白花的 CPU 与等待时间。现在统计开始前由 `healthComputePlan()` 从**当前选项**推导一份计算计划（`{ fields, perItem, counts, agg }`），逐层传下去：
  - `fields`：汇总字段总数 / 通过 / 失败——只有「摘要卡片」或任一图表开着、且不是按 item 口径时才需要；
  - `perItem`：逐 item 的 `{ failed, total, rate, warnings, errors }`——只有「Item 详细列表」/「Item 详细列表（平台）」或按 item / 平台口径统计时才需要；
  - `counts`：警告 / 错误**条数**——只有摘要卡片需要；
  - `agg`：按「类型 × 渠道」聚合——只有「错误·警告分布」页签需要（`features.healthDist` 与选项取「与」）。
  `computeHealthPure()` / `computeHealthChunked()` 都接受 `plan`（缺省全 `true`，其它调用方无需改动；`normalizeHealthPlan()` 只把显式 `false` 当跳过），未开启的部分直接不跑，返回空数组 / 空字典。**已开启的部分数字与全量计算逐字段相同**（有 deep equal 断言）；`perItem` 打开时消息循环照样跑，因为明细行也带该 item 的警告 / 错误数——跳过只会**少算**，绝不会让**已经在显示的数字**变样。`unloaded`（数据没加载全的 item 数）始终统计，只是一次 `Array.isArray` 判断（提示条要用）。
  计划随 Worker 请求下发（`payload.plan`），并计入「输入是否变化」的判断（`HEALTH_SENT.plan`）与**缓存键**（`date|channel|计划签名`），所以「关掉图表 → 应用 → 再打开」不会拿到缺数据的旧结果。回归测试：`test/health-compute-plan.test.js`。
- **健康总览的筛选：报告日期 / 渠道 / 平台 / 产品分类 / 产品**：筛选行最右侧是「统计选项」按钮，其左侧依次是五个下拉，全部默认「全部」：
  - 平台 / 产品分类 / 产品是**新的 item 级筛选**（`HEALTH_PLATFORM` / `HEALTH_CATEGORY` / `HEALTH_PRODUCT`，值域`healthFilterFacets()`**由数据得出**，不写死枚举，选项后面带该值的 item 数，与日期下拉同一风格）。
  - 三者都是 item 自身的属性，所以在 `computeHealthPure()` 里**进入统计前就过滤 item**（`normalizeHealthFilters()`，`'ALL'` / 空值 = 不过滤），字段汇总、逐 item 明细、类型×渠道聚合、各维度图表 / 环图 / 页签计数因此自动跟随，不需要在每个统计函数里各补一遍判断。
  - 改任一筛选即重新统计（与切日期 / 渠道一致）；筛选签名（`healthFilterSig()`）计入缓存键，Worker 请求也带 `filters`，所以不会拿到别的作用域的旧结果。
  - 筛选组合一条 item 都没命中时，窗口顶部给一行中性提示（`health-nomatch` / `healthNoMatch`），而不是只留下一片 0 与「无记录」。
  - 窗口加宽到 1260px 并把筛选行间距 / 下拉宽度收紧（平台单独放宽），五个下拉 + 按钮在 1100px 左右仍能排在一行；更窄时自动折行（按钮右对齐到下一行）。回归测试：`test/health-filters.test.js`。
- **「总体概览」的图表**：整体通过率环图、渠道通过率对比、失败分布（按渠道）、「产品通过率对比」（`item.product`）、「产品分类通过率对比」（`item.productCategory`）与「平台通过率对比」（`item.platform`）——3 列 × 2 行正好排满，不留空格。
  四张分组图共用 `healthGroupStats(h, channel, keyOf)`：维度值直接从数据里取（不写死枚举），字段级统计仍只算**启用渠道**，与统计卡 / 字段表 / 侧栏卡片同一口径。分组超过 `HEALTH_CHART_GROUPS_MAX`（12）时按字段总数取前 12，其余并成「其它」，既不会把卡片拉成一长条，也不静默丢数据。回归测试：`test/contract-ids-enabled.test.js`。
- **分布表的显隐开关（`features.healthDist`）**：健康总览末尾的两张折叠表——「错误分布（类型 × 渠道）」与「警告分布（类型 × 渠道）」——由**同一个**开关控制，四个配置文件均显式默认 `true`（只影响这两个页签，头部统计卡 / 图表 / 各 item 列表 / 分页都不受影响；翻页、排序的缓存重绘照常工作）。警告分布页签额外与 `features.warnings` 取「与」：警告整体关闭时它本来也不存在。回归测试：`test/warnings-feature.test.js`。
- **健康总览的统计口径与界面严格一致**（2026-12 排查「错误分布看起来不对 / 有 failed 却显示 100%」时修的三处）：
  - **消息作用域按名称判定**：`computeHealthPure` / `itemStatsPure` 原来用 `channelId` 判断某条 message 属于哪个渠道，而界面（`scopeErrors` / `scopeWarnings`）一直按 `channel` 名称判断。两者一旦不一致（旧数据、手改数据、id 与名称打架），就会出现「错误选项卡看得到这条错误、健康总览的类型分布里却没有」。现在统一为**名称优先、id 兜底**（名称缺失才按 id 反查，含已禁用渠道），口径即「界面上看到什么就算什么」。
  - **聚合 key 不再出现 `undefined`**：原来直接拼 `e.channel`，item 级（无渠道）错误会聚成 `type|undefined`，表格里冒出一行渠道名 `undefined`；现统一走同一套名称解析，缺失时写空串。
  - **只有真·100% 才显示 100%**：字段数上千时 99.6% 会被 `Math.round` 成 100%，看起来像「明明有 failed 却 100%」。现在按用途拆成三个纯函数（`core.js`，都有单测）：
    - `rateLabel(passed, failed, total)` — **所有百分比文字**（统计卡 / 环图中心 / 渠道与维度条形 / 侧栏 item 行与计数 / 迷你摘要）：有失败且四舍五入会到 100 时改成一位小数（`99.6%`）；
    - `rateText2(passed, total)` — Item 明细表的两位小数（`99.996%` 向下取到 `99.99%`，不会变 `100.00%`）；
    - `ratePct(passed, total)` — **只用于图形宽度**（`conic-gradient` 与条形 `width`）：不取整，避免「文字 99.6% / 图形满格」的矛盾。
    零失败时才出现 `100%` / `100.00%`（`ratePct` 在 `passed === total` 时才会是 100）。
  - **未加载的 item 不再被静默忽略**：多文件模式下若某个 item 文件加载失败，它在统计里是 0 字段（侧栏却按清单 `summary` 显示有失败）——`perItem` 现在带 `loaded` 标记，健康总览顶部会用醒目提示条说明「有 N 个 item 的文件未能加载，以下统计未包含它们」。
  回归测试：`test/health-accuracy.test.js`。
- **纯函数核心拆分**：`public/core.js` 承载无副作用纯函数（搜索/排序/过滤/差异 diff/忽略 key/健康统计/全局搜索），主线程与 Worker 共用，并由 Node 测试直接导入回归。
- **搜索限定名（工具栏字段搜索与全局搜索共用同一语法）**：`field:` 报告字段 / `tag:`（同义词 `userTag:`）**用户标签** / `xpath:` CCP XPath / `csv:` CCP CSV / `eo:` 期望值 / `ao:` 实际值 / `ctx:` 命中 Ctx / `desc:` 说明；可叠加 `regex:`（如 `xpath:regex:`）；不加限定名时在全部字段做普通文本匹配。**`xpath:` 与 `csv:` 按行格式区分**：两者都看 `aoEl`（右侧定位表达式）列，但 `csv:` 只匹配 `valueSrcFmt === 'csv'` 的行、`xpath:` 只匹配其余行（缺省 / 旧数据无此字段按 XPath 处理，与界面只对 csv 行显 CSV 徽章同一口径）；否则两个前缀会变成同一列的别名。**未知限定名**（如 `foo:bar`）不报错，仍按字面文本搜，但全局搜索弹窗会给提示「未知限定名「foo:」，已按全文搜索」（`gsUnknownQualifier`）；命中数达到 `limits.globalSearchLimit` 时提示「仅显示前 N 条」（`gsTruncated`）。**用户标签的搜索能力与 `columns.userTag.raw` 联动**（保证能搜到的东西与界面显示的一致）：`raw: false`（默认）时按「原始值 + 当前语言显示标签」双通道匹配——标签映射（`columns.userTag.labels`）由界面按当前语言解析后作为 `tagLabels` 传给纯函数，Worker 与主线程回退走同一参数，因此结果一致；`raw: true` 时界面显示的就是原始值，只按原始值搜索（`tagLabels` 为空、显示标签不再可搜），帮助面板中 `tag:` 的说明文案也随之切换（`helpSyntaxTag` / `helpSyntaxTagRaw`）。全局搜索结果行还会显示该字段的用户标签徽章，便于确认命中原因。
- **工具栏搜索只作用于「字段比较」页签**：`#search` 写入的 `state.search` 只在字段比较表生效（`filteredFields()`）；警告 / 错误 / 未比较 / 未比较 Item / 完整日志都**不再**按搜索词过滤（各行使用自己的列头筛选 `msgFilter`）。相应地搜索 chip 只在字段比较页显示（其它页签不显示，也不计入锁定按钮的可见标签数），否则会出现「有过滤标签、数据却没变」的错位。**其它页签下搜索框为只读**（`syncSearchBoxLock()`：`readOnly = true` + `.is-locked` 样式 —— 禁用手型 / `--surface-2` 底 / `--muted` 文字；刻意用 `readOnly` 而非 `disabled`，因为 disabled 元素在部分浏览器不派发鼠标事件），**hover 只走原生 `title` 提示**（锁定期间把 `title` 换成 `searchLockedHint`，切回字段比较页恢复原 `title`），**点击（或按 `/`）才 toast** 同一条文案：「工具栏搜索只在「字段比较」页签可用，可使用表头级别搜索或筛选功能」；切回字段比较页自动恢复可输入。提示文案也据此只列 `字段 / 用户标签 / XPath / CSV / 期望值 / 实际值 / Ctx / 说明`（末尾无省略号）；从字段详情跳转日志（`jumpToFieldLog()`）也不再清空用户的搜索词。回归测试：`test/logs-search-exclusion.test.js` / `test/search-scope.test.js`。
- **未比较页签的「说明」列更名为「信息 / Message」**：该列存的是未比较条目的补充信息，与字段比较表的「说明（`remarks`）」不是同一概念。列名复用 `colText`（zh-CN 信息 / zh-HK 信息 / en Message），字段比较表的 `remarks` 仍用 `colNote`（说明 / 說明 / Note）。
- **警告相关入口的整体开关（`features.warnings`）**：`config.json` / dev / test 默认 `true`，**prod 默认 `false`**（未显式声明时按 `runType` 取默认：dev/test 开、prod 关）。关闭时以下入口**整体隐藏或不出现**，且所有数字都当作 0 条（不做任何数据迁移，`item.warnings` 原样保留，重新打开即恢复）：
  - 顶栏「警告 N/M」统计卡，以及滚动后出现的迷你摘要里的警告项（直接不渲染，而不是显示 0 —— 0 会被误读成「确实没有警告」）；
  - 「警告」页签（深链接 `tab=warnings` 会回退到「字段比较」）；
  - 侧栏状态筛选的「存在警告」选项（深链接 `st=WARN` 回退为「全部状态」，残留 chip 一并清除，避免「下拉框看不到、列表却被它筛过」的幽灵筛选）；
  - item 卡片：不再显示「N 未确认警告」，进度条也不再因未忽略警告变成警告色；
  - 字段比较表：字段行不再出现琥珀色警告圆点，工具栏按钮「显示警告错误标记 / 隐藏警告错误标记」改为「显示错误标记 / 隐藏错误标记」（`fieldErrMsgToggle` / `fieldErrMsgToggleOn`，错误圆点不受影响）；
  - 健康总览：「警告」统计卡与「警告分布（类型 × 渠道）」表格；
  - 「管理忽略配置」窗口的「警告」页签（默认落到 XPath / CSV；配置里的警告条目仍原样保留，导入 / 导出不受影响）。
  门禁统一走 `app.js` 的 `warningsEnabled()`（`isTabEnabled` / `scopeStats` / `itemStatsAll` / `fieldMsgCount` / 统计卡 / 页签 / 状态筛选 / 健康总览 / 忽略配置页签），避免出现「统计卡 0 条、页签却还有 12 条」这类自相矛盾。回归测试：`test/warnings-feature.test.js`。
- **侧栏虚拟滚动步长 = 实测行高**：`SIDEBAR_ROW_H = 112` 只是首帧 / 空列表时的估算值，真实 `.item` 高 **120 px**。用估算值当步长会让行位置随「可见窗口起点」线性漂移（每往后一行差 8 px），表现为：切 item 后选中行被推出视口看不全（实测连点 4 次「下一个」，裁切量 12 / 20 / 28 / 36 px）、侧栏最后一行永远滚不到、`scrollHeight` 比真实内容少一截。`renderSidebarVirtual()` 首次量到真实行高后写入 `SIDEBAR_ROW_MEASURED` 并按它重排一次（`sidebarRowH()` 统一取值：`selectItem()` 居中、分页跳转、总高度与可见窗口都用同一口径）。
- **侧栏至少完整显示 1 个 item**：`.layout` 是 `align-items: stretch`，侧栏卡片高度跟随右侧 `.detail`。主列表被过滤到 0 / 1 行时 `.detail` 很矮（实测 356 px），`.sidebar-list` 只剩 76~115 px，而一个 `.item` 实际高 120 px（`SIDEBAR_ROW_H = 112` 只是虚拟滚动的估算步长）→ item 几乎不可见。`layoutSidebarList()` 因此给 `.sidebar` 写一个 `min-height = 头部 + 筛选区 + 1 个 item + 分页器 + 2`（item 高度取 `max(SIDEBAR_ROW_H, 实测 itemHeight)`），窄屏（≤ 920 px）是堆叠布局，会清除该下限。
- **「列选择」至少保留 1 列**：字段比较表的所有列都可以在「列选择」里关闭，但**不允许全关** —— `ensureOneFieldCol()` 会拒绝隐藏最后一列并自动恢复首列（提示「至少保留 1 列」）。同理，从 localStorage 偏好或深链接 `cols=…`（历史 hash 可能带全 0）恢复时也会兜底为至少 1 列。否则页面会变成 0 个表头、每行 0 个单元格的空壳，而页脚仍然报「N 条字段比较记录」，看起来像数据丢失。
- **深链接增强**：URL hash 除 `item/ch/tab/q/result/page` 外，还包含 `batch`（当前批次）、`fr`（强制加载）、`is`（侧栏搜索）、`st/pf/pd/dt`（侧栏与批次筛选）、`sp`（侧栏页码）、`sf`（EO / AO 特殊值过滤，形如 `sf=eo=blank,ao=empty`）、`sort`、`cols`（列可见性）、`filters`（列过滤器 JSON）等，可基本完整还原视图状态。失效的 `batch`（不存在 / 版本不兼容 / 批次目录已被移除）会回退默认数据并给出提示；会话内 hash 变更与「返回默认数据」按钮都经由同一安全入口，回退失败不再产生未捕获异常，提示语也不会丢失。多文件清单为空（`mode: multi` + `items: []`）时直接渲染空状态。hash 解析后会把侧栏筛选**回写到控件**（`#search` / `#itemSearch` / **`#itemFilter` 状态下拉** / `#reportDateFilter`），避免深链接 `st=…` 生效但下拉仍显示「全部状态」的错位。轻量刷新路径（`refreshFieldsBody()`：列头过滤浮层 / 特殊值过滤浮层不经过 `render()`）也会同步 hash，因此「在一列上过滤」这类操作同样进得了 URL。hash 写入统一走 `history.replaceState()`（不产生历史记录），避免每次筛选都往后退栈里塞一条。
- **侧栏「按状态筛选」判定**：`全部通过` → `failed === 0`；`存在失败` → `failed > 0`；`存在警告` → 未忽略的 `warnings > 0`（三者为互不相同的独立过滤，可与平台 / 产品 / 日期筛选叠加）。`failed = 非 PASSED 字段数`。多文件模式下未按需加载的 item 使用清单里的预计算 `summary`，读取时统一经 `normalizeItemSummary()` 归一（缺失 / 非数字 → 0），因此清单里 `summary` 缺字段也不会把 `undefined` 渲染到卡片；**但清单 summary 与 item 文件内容不一致时（summary 缺失 / 过期），筛选与卡片会以 summary 为准，直到该 item 被选中并懒加载后才按实际内容重算**。
- **侧栏「复制结果集」**：侧栏筛选区末尾的「复制 ▾」按钮可把**当前结果集**（已应用的搜索 / 报告日期 / 状态 / 平台 / 产品 过滤之后）一键复制为 `itemId`（`item.tradeId`）或 `platformOriTradeId`。
  - 范围恒为 `state._sidebarAll`（`renderSidebar()` 写入的完整筛选结果），**与侧栏滚动位置、分页 / 懒加载无关**；没有过滤条件时就是全部 item，顺序与侧栏列表一致（报告日期降序，同日期保持原序）。
  - 输出 = **每行一个值**（Excel / 文本编辑器可直接粘贴）+ **自动去重**（同一个 `platformOriTradeId` 可能对应多条 item，保留首次出现顺序）；空值 / 空白值被跳过（不产出空行），完成提示里给出「已复制 N 条（去重 M 条；空值跳过 K 条）」。
  - 结果集为空时按钮置灰；复制走既有的 `copyText()`（`navigator.clipboard` + `execCommand` 兜底，非安全上下文也能用）。多文件模式的清单条目自带 `platformOriTradeId`，无需懒加载 item 文件。取值 / 去重逻辑是纯函数 `core.js` 的 `itemFieldValues()`（`test/sidebar-copy.test.js` 覆盖）。
- **侧栏搜索只覆盖 item id / 平台 Trade ID**：侧栏上方 `#itemSearch` 的匹配串为 `item.tradeId + platformOriTradeId`（多词为 AND），因此**按平台 Trade ID 直接搜**即可。报告日期 / 平台 / 产品**不参与搜索**：它们各自有下方独立的筛选控件（日期下拉 / `平台 ▾` / `产品 ▾`），混进同一个搜索串会让结果难以预期（例：搜 `2024-08-14` 会命中当天所有 item，搜 `IRS` 会命中整个产品）。原先独立的「平台 Trade ID ▾」多选下拉框与 `features.sidebarTradeId`、深链接 `td=` 已一并移除（同名字段仍在 item 属性浮层与「复制结果集」里可用）。回归测试：`test/pure-logic.test.js`。
- **启动期兜底**：`initApp()` 的任何未预期异常都会移除加载骨架层并**贴底**显示固定提示条（`--warn` 配色，「页面初始化失败，请刷新重试…」），避免用户停留在全屏骨架层（观感等同空白页），也不会遮挡页头；提示条不依赖任何页面容器，DOM 缺元素时同样可见。提示条末尾附「或 回到主页」超链接，指向 web 根（`origin + pathname`，不含查询参数与深链接），便于从失效的深链接回到干净主页。
- **主列表分页在选项卡切换间保留**：字段比较用 `state.page`、消息类（警告 / 错误 / 未比较 / 未比较项）用 `state.msgPage`，两者互不干扰，所以切换选项卡（含点当前选项卡）**不再把页码重置为 1**；页码越界由 `computeFieldPage()` / `renderMsgTable()` 调用 `paginateRows()` 自动收敛。会改变数据集的操作仍各自重置页码：切换 item、全局搜索、列 / 特殊值筛选浮层、清除筛选标签与「清除全部」、汇总卡片跳转、字段警告图标的选项卡跳转、每页条数下拉。副作用是 hash 里的 `page=` 在非字段选项卡下也会保留，刷新后可按深链接还原字段比较所在页。
- **键盘导航**：字段表与消息表行可聚焦（↑/↓ 移动、`Enter` 打开字段详情、`Space` 切换忽略）。
- **输入 / 配置文件（含额外输入 EX）**：「输入 / 配置文件」面板按渠道列出 `item.channels[].files`：`eo`（来源 CSV）、`ao`（报送 XML/CSV）、**`other`（额外输入文件，标签 `EX`）**、`excel`（映射配置，标签 `XL`）。`other` 与 `eo` / `ao` 同形（`[{ name, path }]`，可省略；也接受文件名数组），渲染 / 打开链接 / 悬停提示与 EO / AO 完全一致；`lib/validate.js` 会校验 `files` 的形状（`other` 非数组、条目缺 `name` 都会报错）。样例生成器（JS `lib/sample-data.js` 与 Java `ValidationJsonGenerator`）默认写一个 `data/other/*.csv`。`files`（含 `other`）是 **item 级**数据：多文件模式下随 `data/items/*.json` 一起写、**不进清单**，`hydrateItem()` / `hoistRegistries()` / 拆分与合并工具都原样保留（`verify-multi-mode.mjs` 与 `test/files-other.test.js` 均有断言）。
- **声明表（定义与引用分离，三张表）**：报告渠道、来源渠道、ctxKey 与字段定义的**定义只在顶层写一次** ——
  `$root.reportChannelDefs = [{id,name,desc,format,fieldDefs}]`、`$root.sourceChannelDefs = [{id,name,format}]`、`$root.usedCtxKeyDefs = [{name,id,type,rules,def}]`（与 `items` / `skippedItems` 同级）；
  item 里只保留 id 引用（`item.channels[] = {id, enabled?, files, sources:[{id, fields}]}`、`item.ctxDtls = [{id, hits}]`），不再重复写定义。
  （旧的根键 `channels` / `sources` 已改名为 `reportChannelDefs` / `sourceChannelDefs`；旧的 item 级 `fields` 已迁到 `reportChannelDefs[].fieldDefs`。**无向后兼容**：校验器对旧键名直接报错；本项目不提供数据迁移工具，旧数据需自行改写。）
  查看器加载时用 `core.js` 的 `hydrateDataset()`（多文件模式逐 item 用清单的声明表 `hydrateItem()`）把定义补回内存中的 item，因此**渲染 / 搜索 / 忽略配置 / 深链接仍全部按名称工作**；生成器（JS `hoistRegistries()` / Java `ValidationJsonGenerator.hoistRegistries()`）做反向变换，两者互为逆操作（`hoist(hydrate(x)) === x`，有测试断言）。`files` 与 `sources[].fields`（本 item 的比较结果）有意留在 item 内：文件名含 tradeId，字段集也逐 item 可变。
- **数据契约：引用 ⊆ 声明**：`item.channels[].id` 与 `item.channels[].sources[].id` **必须**能在 `reportChannelDefs` / `sourceChannelDefs` 里解析；`item.ctxDtls[].id` 必须在 `usedCtxKeyDefs` 里声明（旧对象形态则是 ctxKey 名必须已声明）；`sources[].fields[].id` 必须在**父报告渠道的** `fieldDefs` 里声明；`skippedItems` 引用的渠道 / 来源渠道同样必须已声明（`hoistRegistries()` 会把它们一起补进声明表）。item 里不再接受新定义（写 `name` / `desc` / `format` / `fieldDefs` / ctxKey 的 `type`·`def`·`rules` 都会被报错）；三张声明表**只有在该数据集没有任何引用时**才可以省略。声明表内部冲突（同 id 不同名称 / ctxKey `id` 重复 / `fieldDefs[].id` 重复）在生成与迁移时**直接报错**，不静默取第一个；ctxKey **名称允许重复**（同名不同 id 是不同 ctxKey），只是此时 item 必须用数组形态。这条契约让「id 指向哪个渠道 / ctxKey / 字段」各只有一处答案，是「引用只留 id」的前提。
- **渠道 / 来源渠道 / ctxKey / 字段稳定标识（id）**：`reportChannelDefs[].id`、`sourceChannelDefs[].id`、`usedCtxKeyDefs[].id` 与 `fieldDefs[].id`（数字字符串，**数据集内唯一**：HKTR 从 1 起 / JSFA 从 21 起 / CFTC 从 41 起）都是必填；**id 的取值由数据文件自己的声明表决定**（任意正整数；样例生成器习惯用 `HKTR=1` / `JSFA=2` / `CFTC=3`、`来源渠道 A=1` / `B=2`，校验器不套用任何代码内预设）；声明表是**数据集级**的，因此来源渠道的 id 与名称同样数据集内唯一（不再只按渠道内唯一）。
  引用写法：`logs` 与 `skippedItems` **保留 id**（名字 + id 双写），`warnings` / `errors` / `uncompared` **只写名称**（消息量小、以人读为主，双写 id 纯冗余）。加载时 `hydrateItem()` 按 `channelId` / `sourceId` 从声明表把名称补回（只补缺的、不覆盖已有的），因此**展示 / 筛选 / 深链接仍全部按名称工作**。
  id 的职责是**稳定标识**：日志锚点、内部 locator（`data-log-key` 等）、跨 item 关联；**URL / 深链接、忽略配置、界面展示仍用名称** —— 忽略配置是跨 item / 跨批次按平台共享的，深链接也要能跨批次通用，改成 id 会让已有配置与老链接失效。
- **来源渠道数据格式（`format`）**：`csv`（默认）或 `xml`；由生成器从该来源比较值侧的 `cmpLeft.valueSrcFmt` 推导。字段两侧的 `valueSrcFmt`（`csv`/`xml`）取代了旧的数字 `srcType`（数字在 raw JSON 里不自解释）：左侧（EO，来自映射表）恒为 `csv`，右侧（AO）随所在渠道的 `format`；CSV/XPath 图表也由它决定。
- **日志文本不是数据通道**：`item.logs[].text` 只是展示内容（含时间戳与 `[渠道/来源]` 前缀，为了人读），代码**不得**从文本里提取渠道 / 来源渠道（真实数据的文本可能完全不含渠道信息）。日志行的归属一律看 `channelId` / `sourceId`（老数据回退看 `channel` / `source` 字段）；`isFieldLogLine()` 与字段日志取数同样只看结构化字段。两种形态的重活量收益实测（18 item 样例，含 9513 个引用点）：raw −6.96%、gzip −3.30%、brotli 约 −0.75%（其中 `logs` 占 91% 的引用）。
- **启用口径单点化（`channels[].enabled`）**：渠道是否参与本次比较**只有一处**——`channels[].enabled`（**省略 = 启用**，只在禁用时写 `false`）；历史上的 `item.enabledChannels` 名单**已彻底移除**（出现即校验报错，不允许两份口径共存）。`public/core.js` 的 `enabledChannelsOf` / `isChannelEnabled` 是唯一入口，字段表展开、侧栏卡片、统计卡、图表、对比、全局搜索、健康总览与多文件清单的 `summary` 全部经它取渠道集合。此前**只有部分消费方尊重启用名单**（选项卡与顶部卡片按启用口径、侧栏卡片按全部渠道直接算），同一个 item 会出现「卡片 48 个字段 / 字段表 72 条」这种自相矛盾的显示；现在所有数字都由 `itemStatsPure` 与 `flatFields` 两个同源函数算出，不可能再对不上。健康总览的**渠道图表**（渠道通过率对比 / 失败分布）同样只算启用渠道，且渠道清单**由数据得出**（不再用写死的 `CHANNELS` 三项去过滤）——否则渠道失败数之和会大于头部的失败总数（样例数据曾出现 258 vs 186），读者只会认为统计坏了。回归测试：`test/contract-ids-enabled.test.js`。
- **完整日志的字段定位（日志锚点）**：`item.logs[]` 的 `field`（字段 id，**仅 `scope: "field"` 的日志行有值，且此时 `channelId` / `sourceId` 必须非空**；渠道 / 来源名称不再是日志行的必填项，查看器加载时按 id 补回）；字段级日志行即原 `field.prints` 的日志化版本，**只在 `item.logs` 里存一份**（`fields[]` 不新增任何字段，字段上只有 `prints` 保留待用）。查看器渲染「完整日志」时给这些行打**id 锚点**：`data-log-key="<渠道id>|<来源id>|<字段id>"`（例 `1|1|2`）+ `id="log-<渠道id>-<来源id>-f<字段id>.<同键序号>"`（例 `log-1-1-f2.1`，不超过 18 字符）。用 id 而非名称是刻意的：**数字天然无歧义**，不需要再把名称 slug 化 / 哈希（旧实现的 36 进制短哈希与碰撞兜底已删除），因此改渠道显示名不会让锚点漂移，**跨 item 也能用同一个合成键关联**同一实体；同键序号按 `item.logs` 顺序编号，与当前搜索 / 作用域筛选无关，因此同一行 id 稳定。跳转时用 `getElementById(logAnchorId(...,1))` 直取并**用 `data-log-key` 复核一致**，不一致或未命中再按 `data-log-key` 扫描兜底（同时覆盖「首个日志行被筛选掉」的情况）。于是可以**从字段侧跳回日志**：字段比较的「报告字段」链接**单击即打开比较详情**；警告 / 错误选项卡的「关联字段」链接**单击即跳到主列表该字段行**（两个链接都是单击即时响应，不做双击判定、无 300ms 延迟）；要跳某字段的关联日志行，统一走**字段详情页**标题后的 ▸（详情页自带日志入口，因此不需要双击手势）。详情页刚弹出的 350 ms 内忽略「点遮罩关闭」，避免对『报告字段』链接习惯性双击时，第二次点击落在遮罩上把刚打开的详情页瞬间关掉。跳转前清空文本搜索、并把会遮住目标行的渠道 / 来源作用域放宽到 `ALL` 后重绘定位，落到目标行时以 `.flash-log` 高亮 1.8s 后**淡到 50% 并保留**（`color-mix` 把 `--mark-bg` 降到 50% 透明度；跳另一行或单击任意日志行时清除），而不是完全消失——让用户仍能看出“刚跳到的是哪一行”。此外，在「完整日志」里**单击**任意一条字段级日志行（行带 `tabindex="-1"`，可聚焦但不进 Tab 顺序），会把**同一字段（id 合成键相同）的所有日志行一起整行高亮**（`.log-hi`，通栏底色带左右外扩到日志框内边距、文字位置不变；底色用专色 `--log-hi-bg`，比 `--accent-bg` 再深一档，9 套主题各自定义），便于一眼看清该字段这次的完整打印；**焦点消失即取消**（点击别处 / 切到别的选项卡 / 窗口失焦都会触发 `focusout` 清掉高亮，单击另一条字段日志行则自动切到那一组）。单击高亮与跳转闪烁可并存（`.flash-log` 动画结束后归位到整行高亮）。
- **字段级告警 `resultAlert`（数据接口新增，可选）**：与 `resultText` 同级，类型为字符串，**允许 `null` 或省略**（两者都按「无告警」处理；纯空白串同样忽略）。
  - 字段比较「报告字段」列：有告警时在**字段名前面**显示黄色 alert 方块图标（`.field-alert-ico`，悬停提示 `fieldAlertTip`）；图标与字段名链接用**同一个 `data-detail`**，因此点击图标 = 点击字段，进入同一份字段详情（也支持键盘聚焦后触发）。
  - 字段详情页：在「结果」（`result` + `resultText`）**下方**新增告警框 `.result-alert`（无标题，图标紧接正文前面并与**首行首字**垂直对齐），**完整显示、不截断、保留换行**（`white-space: pre-wrap` + `word-break: break-word`，无 `max-height` / `text-overflow`），宽度跟随弹窗正文；样式只用主题变量（`--warn-bg` 告警底色 + 1px `--border` 描边 + 圆角，**不加左侧色条**以免看起来像阴影），11 套主题自适配。
  - 链路：`core.js flatFields()` 带出（`null`/省略/空白 → 空串）→ `app.js` 的 `fieldCellHTML()`（列图标）/ `buildFieldDetailHTML()`（详情框）；`lib/validate.js` 校验「字符串或 null」；JS / Java 生成器按同一规则写样例；多文件拆分、合并、`hydrateItem` 均原样保留该键（回归测试：`test/result-alert.test.js`）。
- **字段详情页的「相关打印信息」改为读取关联日志行**：由 `field.prints` 改为从**完整日志**（`item.logs`）中取 `channelId` + `sourceId` + `field` 三者匹配的行（按 id 匹配，不依赖名称是否存在），按原始顺序渲染（字段对象不存日志，没有命中就是「无关联日志行」）；旧 `prints` 字段保留待用（不再读取）。标题标签后新增三角图标（`data-log-jump`）可关闭详情页并跳回「完整日志」中该字段的首个关联日志行——有可定位的日志行时才显示，否则只展示「该字段暂无关联日志行」占位。
- **数据校验**：`lib/validate.js` 校验数据文件结构（**先过版本闸门**：版本号不兼容时只报一条「版本不兼容」并跳过全部字段级校验，避免不兼容变更产生大量误导性错误；版本取自同目录 `batch-meta.json` 的 `formatVersion`，扫描器也会显式传入；顶层三张声明表 `reportChannelDefs` / `sourceChannelDefs` / `usedCtxKeyDefs`（旧键名 `channels` / `sources` / `ctxKeyDefs`、以及旧 item 元数据 `platformTradeId` / `platformDealId` 都直接报错）/ `reportEnv` / `creationType`（`sample`|`user`）/ `skippedItems` 数组与条目字段 / item 只写引用的 `ctxDtls`（`[{id,hits}]`；旧对象形态 `{<ctxKey>:{hits}}` 仍可，但两者不得混用）/ 声明表的 `fieldDefs`（数字字符串 id、数据集内唯一）/ 比较字段的 `valueSrcFmt`（`csv`|`xml`，旧 `srcType` 报错）/ 规则对象 `ctxRaw`·`metaCtxs`（旧 `ctx`·`ctxs` 报错）；可选规则对象 `cvtLeft`·`cvtRight`·`vdt` 允许为 `null`；`item.logs[]` 的日志行契约：`scope` ∈ `item`/`channel`/`source`/`field`（`source` = 来源渠道级，与 `field` 一样要求 `sourceId` 非空）、`text` 必为字符串、`field` 仅 `scope="field"` 时有值且要求 `channelId` / `sourceId` 非空（名称可省，由查看器按 id 解析；**`text` 不参与任何逻辑**）；`warnings` / `errors` / `uncompared` 只写名称（不得再写 id），`skippedItems` 的名字 + id 双写必须与声明表一致（悬空 id 会在扫描时被指出——这类历史数据问题就是引入 id 后第一次被发现），服务启动时对默认数据文件告警。
- **item 元数据改名**：`item.platformTradeId` / `item.platformDealId` 改名为 `platformOriTradeId` / `platformOriTradeDealId`（旧键名会被校验器直接报错，避免筛选静默失效；侧栏搜索与 item 属性浮层已同步改为新键，**界面文案不变**）。
- **独立打包部署**：`npm pack` / `npx report-viewer` 即可运行。

## 环境要求

- Node.js >= 24（推荐 LTS）

## 快速开始

```bash
# 开发运行（默认加载 config.json）
node server.js

# 切换配置：dev / test / prod 分别加载 config-dev.json / config-test.json / config-prod.json
node server.js --config dev
node server.js --config test
node server.js --config prod

# 覆盖监听地址（优先级：命令行 > 环境变量 > 租户固定端口 > config.json > 内置默认值）
node server.js --port 9000
node server.js --host 0.0.0.0 --port 9000
node server.js --port 0        # 由操作系统分配随机空闲端口

# 租户模式（可选）：默认非租户模式，共享 web 根下的批次/索引/收藏夹。
# --tenant alice 开启租户模式并指定 id；--tenant（不带参数）id 取当前系统用户名；--no-tenant 强制非租户。
node server.js --tenant alice
node server.js --tenant
node server.js --no-tenant
node server.js --tenant alice --data-root C:/data/alice

# 不开租户、只用 --data-root 指定数据根（可与其它实例共用同一 web 根，各自数据互不串）：
# 数据根 != web 根时，浏览器会经 /data-root/ 读取该实例自己的批次索引与批次数据。
node server.js --data-root C:/data/team-a --port 9001
node server.js --data-root C:/data/team-b --port 9002

# 租户 active 追踪 / 审查日志：默认关闭；--audit 开启、--no-audit 关闭（或 config 里 audit: true）
node server.js --audit
node server.js --no-audit

# 等价于环境变量
REPORT_VIEWER_CONFIG=prod node server.js
REPORT_VIEWER_TENANT=alice REPORT_VIEWER_DATA_ROOT=C:/data/alice REPORT_VIEWER_AUDIT=1 node server.js

# 或通过 npm script
npm start
```

> 启动前会自动通过 `/status` API 探测目标地址是否已有实例在运行：若已启动则打印
> `Already running` 并退出（不重复监听）；否则正常启动。启动日志统一为英文。
>
> 默认**非租户模式**：直接使用程序 web 根（`public/`）下的共享批次目录、批次索引与收藏夹。
> 通过 `--tenant alice`（或 `--tenant`，缺省取系统用户名）开启**租户模式**：每个租户拥有独立
> 数据根 `~/.report-viewer/<租户>/`（首次启动自动创建兼容的空批次目录 / 空索引 / 空忽略配置），
> 批次索引/批次数据/收藏夹/忽略配置均按租户隔离；`--no-tenant` 可强制回到非租户模式。
> 开启审查（`--audit` 或 config `audit: true`）后，活跃租户信息实时写入**程序自身目录**
> （`server.js` 同级目录）下的 `.report-viewer/active/<租户>.json`（心跳），启动/停止记录追加到
> 同目录 `.report-viewer/activity.log`（程序目录只读时回退到 `~/.report-viewer/`）。
> 部署时若直接部署 `server.js`/`lib/`/`public/` 到目标目录，则审计文件就在该目标目录下的
> `.report-viewer/` 内，不会多套一层 `src`。

浏览器打开 <http://127.0.0.1:8123>（`--port 0` 时以启动日志打印的实际端口为准）。

### 打包与独立部署

```bash
npm pack                       # 生成 ccp-report-validation-result-viewer-6.0.0.tgz
npm install -g <tgz 文件>       # 全局安装
report-viewer                  # 任意目录启动（内置默认数据）
```

## npm scripts

| 命令 | 说明 |
| --- | --- |
| `npm start` / `npm run dev` | 启动服务（`node server.js`） |
| `npm run scan` | 手动触发一次批次扫描（CLI） |
| `npm run generate` | 重新生成样例数据文件（单文件模式） |
| `npm run merge-batch` | 把指定多文件模式批次合并为单文件模式（`node tools/merge-batch.mjs --batch <id>`） |
| `npm run verify:multi` | 多文件模式端到端冒烟验证（`tools/verify-multi-mode.mjs`） |
| `npm run clean` | 清理仓库根的本地构建/运行产物（`bin/` `build/` `.gradle/` `generated/` `logs/` `.apt_generated*`；`--all` 连 `target/`） |
| `npm test` | 运行全部测试（`node --test`） |

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/` | 查看器首页 |
| `GET` | `/config.json` | 统一配置（**启动时读取一次并缓存**，兼容 UTF-8 BOM / UTF-16；解析失败时回退到服务端当前生效配置而非空对象，见 [`CONFIG.md`](CONFIG.md#配置文件编码与容错)。**数据根独立时**——租户模式或 `--data-root`/`REPORT_VIEWER_DATA_ROOT` 指向 web 根以外的目录——`urls.batches` 重写为 `/tenant/`（租户）`/data-root/`（自定义数据根）、`urls.ignore` 重写为对应前缀，并注入解析后的 `features.revealPath`） |
| `POST` / `GET` | `/scan` | 触发一次完整批次扫描（同步返回结果）；已有扫描在跑返回 **409**，失败返回 **500** `{ ok:false, error }` |
| `GET` | `/scan/progress` | 扫描进度 SSE（`text/event-stream`） |
| `GET` | `/tenant/...` | 租户数据根内的文件（批次索引 / 批次数据 / 租户级 `favorites.json`、`ignore-config-by-platform.json` 等）；**仅**全局忽略配置在数据根缺失时回退到共享 web 根，批次索引与批次数据缺失直接 404（否则会静默读到其它实例的批次） |
| `GET` | `/data-root/...` | 同 `/tenant/...`，但用于「未开租户、仅用 `--data-root` 指定数据根」的实例（多个实例共用同一 web 根、各自不同数据根时互不串数据）。不能叫 `/data/`：多文件模式的 item 文件就在 web 根的 `data/items/` 下，会冲突 |
| `GET` / `POST` | `/api/batch` | 批次元数据读取 / 写回。`GET /api/batch?id=<batchId>`（也接受 `batchId=`）返回 `{ ok, batchId, meta, etag }`（`etag` 为当前 `batch-meta.json` 的强 ETag；文件不存在时为 `null`，缺 id 返回 **400**、批次不存在返回 **404**）。`POST` 的 body 为任意组合：`{ "batchId": "...", "deleted": true }` / `{ "favorite": true }` / `{ "batchName": "...", "description": "..." }` / `{ "tags": ["a","b"] }`；`tags: []` 或空 `description` 表示清除对应字段，空 `batchName` 返回 **400**。**写回后服务端会自动重建 `batches-index.json`**，保证刷新页面立即读到新值（收藏标记 / 标签 / 名称 / 软删除状态）；成功响应带新 `etag` |
| `POST` | `/api/reveal` | 在系统文件管理器中打开批次目录（body：`{ "path": "<批次目录绝对路径>" }`）；需 `features.revealPath` 开启，路径限定在 `scan.basedir` 内。返回 `{ ok, path, launcher }`；启动文件管理器失败（如系统未找到可执行文件）返回 **500** 并给出原因，前端提示「打开目录失败」。 |
| `GET` / `POST` | `/api/favorites` | 收藏夹读取 / 整树保存（body：`{ "favorites": {...}, "ifMatch": "<GET 返回的 etag>" }`） |
| `GET` / `POST` | `/api/ignore` | 忽略配置回写（body：`{ "url": "<当前生效的配置地址，缺省用 config.urls.ignore>", "config": {…分组结构…} }`）；仅允许写入 `config.urls.ignore` 指向的配置文件**或** `scan.basedir` 内的 `.json`（批次级忽略配置），路径需落在允许的根目录内（共享模式：web 根；租户 / 自定义数据根：数据根，`/tenant/`、`/data-root/` 前缀自动剥离），原子写入 |
| `GET` | `/status` / `/health` | 服务状态与当前配置（含 `version` 与 `tenant` 块） |

> **写操作通用约束**（`POST /scan` 与全部 `POST /api/*`）：仅允许**同源**调用（带 `Origin` 时其 host 必须与请求 Host 一致，跨源返回 **403**；不带 `Origin` 的 curl/脚本不受限）；请求体上限 **256 KiB**（超出返回 **413**）。
>
> **静态资源压缩**：静态文件（HTML / CSS / JS / MJS / JSON / SVG / TXT）按 `Accept-Encoding` 走 **brotli（优先）/ gzip**，并与强 `ETag` + `Cache-Control: no-cache` 共存（`If-None-Match` → **304**）；压缩结果按 `ETag` 缓存，重复请求不重复压缩。API 响应（`no-store`）与 `/scan/progress`（SSE）不压缩。
>
> **乐观并发**（`/api/ignore`、`/api/favorites`、`/api/batch`）：写入后可得到新 `etag`；客户端应把加载/上次写入得到的 `etag` 作为 `ifMatch` 回传（也接受 `If-Match` 请求头，`*` 表示不校验），若服务端文件已被其他会话修改则返回 **409** 且不写入（不匹配时响应仍带服务端当前 `etag`，文件不存在时 `etag` 为 `null`，首次写入可省略 `ifMatch`）。

## 项目结构

```
src/
├── server.js                  # 统一 HTTP 服务入口（静态站点 + 扫描/写回 API）
├── config.json                # 统一配置（服务端 + 浏览器共用）
├── config-dev.json / config-test.json / config-prod.json   # 按 profile 的配置
├── package.json
├── lib/
│   ├── config.js              # 配置加载器（config.json + 环境变量 + CLI）
│   ├── scanner.js             # 批次扫描器（异步，带 onProgress 进度回调）
│   ├── validate.js            # 数据校验器（validateDataset / validateFile）
│   ├── reveal.js              # 「在系统文件管理器中打开目录」（Launcher 解析 + 错误上抛）
│   ├── json-write.js          # 数据 JSON 输出策略（默认紧凑 + 结尾换行；pretty 可选）
│   └── sample-data.js         # 样例数据生成器（buildDataset / splitToFiles）
├── public/                    # Web 根目录（静态资源与数据）
│   ├── index.html             # 查看器页面（UI 结构与样式）
│   ├── app.js                 # 查看器逻辑（ES 模块，UI 与状态）
│   ├── core.js                # 纯函数核心（无副作用，主线程/Worker/测试共用）
│   ├── worker.js              # 计算 Worker（健康总览 / 全局搜索）
│   ├── themes.css / i18n.json / batch-help.json
│   ├── config.schema.json     # config.json 的 JSON Schema（校验用）
│   ├── report-validation-data.json            # 主数据文件（单文件或多文件清单，同时充当默认模板数据）
│   ├── ignore-config-by-platform.json         # 忽略配置（默认 {}，运行期回写）
│   ├── favorites.json                         # 收藏夹（运行期写入，租户模式下按租户隔离）
│   ├── batches-index.json                     # 批次索引（扫描输出）
│   └── batches/               # 批次目录（扫描 basedir）
├── tools/
│   ├── generate-sample-data.js
│   ├── merge-batch.mjs          # 批次模式转换：多文件模式 -> 单文件模式（租户/非租户均支持）
│   ├── verify-multi-mode.mjs    # 多文件模式端到端冒烟验证（临时 web 根 + 起服务 + HTTP 断言）
│   └── clean.js                 # 清理仓库根的本地构建/运行产物（npm run clean）
├── test/
│   ├── pure-logic.test.js     # 纯函数回归测试（含忽略 key/导入解析）
│   ├── scanner.test.js        # 扫描器测试（含 deleted/tags）
│   ├── validate.test.js       # 数据校验器测试
│   ├── sample-multi.test.js   # 多文件模式样例生成（清单 + item 相对路径）
│   ├── merge-batch.test.js    # 批次模式转换：多文件 -> 单文件（合并/备份/dry-run/错误分支）
│   ├── desc-ex.test.js        # 任务说明扩展内容（descriptionEx）：表格解析/搜索/排序/分页
│   ├── ignore-manage.test.js  # 忽略配置管理：key 解析、列出/排序、筛选规则、命中计数、三态排序、批量删除
│   ├── i18n.test.js           # i18n 契约：3 语言键 1:1、零死键、源码引用键已定义、descriptionEx 键齐备
│   ├── config.test.js         # 配置加载测试（默认值/环境变量/租户）
│   ├── batch-meta.test.js     # 批次元数据测试
│   ├── batch-tag-multi.test.js # 批次标签多选筛选：纯函数（或/与、计数去重）+ 面板/按钮/chips 结构断言
│   ├── sidebar-copy.test.js   # 侧栏「复制 ▾」：itemFieldValues 纯函数 + 按钮位置/菜单/去重/置灰/i18n
│   ├── batch-detail-copy.test.js # 批次详情「命令行参数 / 批次描述」复制按钮（弹窗 + 悬停卡片共用）
│   ├── result-alert.test.js   # 字段级告警 resultAlert：校验器 / flatFields / 生成器 / 拆合 / 前端结构 / i18n
│   ├── config-file-safety.test.js # 配置文件安全读取：UTF-8/UTF-8 BOM/UTF-16LE/BE、非法 JSON、/config.json 不静默下发 {}
│   ├── logs-search-exclusion.test.js # 「完整日志」页签不再被工具栏搜索过滤（搜索框保持可用）
│   ├── search-qualifier.test.js # 搜索限定名：csv:/xpath: 按行格式区分 + 未知限定名 / 结果截断提示
│   ├── search-scope.test.js   # 工具栏搜索只作用于字段比较页 + 两个搜索框提示文案 + 未比较「信息」列改名
│   ├── reveal.test.js         # 打开目录 Launcher 解析与错误传播
│   └── server.test.js         # 服务集成测试
└── docs/
    ├── README.md
    ├── CONFIG.md
    ├── DATA_SCHEMA.md
    ├── LOCAL_CACHE.md
    └── REFACTOR_PLAN.md        # 项目级重构计划与实施方案（兼容层清理 / 生成器去重 / 前端拆模块 / 体积优化）
```

## 配置

统一配置见 `config.json`，完整说明见 [`docs/CONFIG.md`](CONFIG.md)。环境变量（可选覆盖）：

| 环境变量 | 对应配置 |
| --- | --- |
| `REPORT_VIEWER_HOST` / `REPORT_VIEWER_PORT` / `REPORT_VIEWER_WEBROOT` | `server.*` |
| `REPORT_VIEWER_BASEDIR` / `REPORT_VIEWER_OUT` / `REPORT_VIEWER_ENV` / `REPORT_VIEWER_IGNORE` | `scan.*` |

命令行参数（最高优先级）：`--port` / `--host`（覆盖 `server.*`），`--config` / `--profile`（切换配置文件）。

## 数据模式

数据文件结构见 [`docs/DATA_SCHEMA.md`](DATA_SCHEMA.md)。关键点：

- `report-validation-data.json` 顶层 `"mode"` 为 `"single"` 或 `"multi"`。
- **两种模式的顶层字段一致**：`reportEnv` / `creationType`（`sample`|`user`）/ `skippedItems` 在单文件数据集与多文件清单中都存在（`creationType` 决定 Sample 徽标与「示例数据」提示，缺省按 `sample` 处理）。
- 多文件模式：清单中的每个 item 带 `file` 与预计算 `summary`，查看器动态加载 item 文件；搜索/筛选/统计仍作用于全部 item 的合并数据。
- 多文件模式下 item 文件路径**相对清单文件所在目录**解析（根目录与批次目录清单都适用）；主数据 / 默认模板数据 / 批次数据在两种模式下的文件形态一致（`multi` 时均为清单）。
- 每个 item 内联 `ctxDtls`，数组里只写 `{ id, hits }`（`name` / `type` / `rules` / `def` 在顶层 `usedCtxKeyDefs = [ { name, id, … } ]`）；旧对象形态 `{ <ctxKey>: { hits } }` 仍可读，但不与新形态混用。
- 字段定义声明表在每个报告渠道里（`reportChannelDefs[].fieldDefs`，`id` / `name` / `userTag` / `type`），item 只写字段 id 引用。
- **模式转换**：`node tools/merge-batch.mjs --batch <id>` 可把多文件批次合并为单文件（清单 `mode` 改为 `single`、item 内联；
  除 `mode` / `items` 外的清单顶层字段与 item 顺序原样保留；合并前自动备份原清单为 `<清单名>.multi.bak`，**item 文件不删除**，
  因此可用 `splitToFiles` 再拆回去）；命令默认会刷新 `batches-index.json`，使 `summary.items` 与 `mode` 立即生效（`--no-scan` 可跳过）。
  合并 / 解耦都是**原样搬运**：新数组形态与旧对象形态都会被逐字节保留（不会静默升级旧形态，回归测试：`test/ctx-forms-compat.test.js`）。

## 生成样例数据

```bash
node tools/generate-sample-data.js            # 单文件模式
node tools/generate-sample-data.js --split    # 多文件模式（主清单 + data/items/*.json）
node tools/generate-sample-data.js --batch    # 更新全部样例批次（通用切片 + 多文件批次 + 特殊用途批次）
node tools/generate-sample-data.js --special  # 仅更新特殊用途批次（单来源渠道 / 批次分页 / 批次软删除 / ctxKey 同名不同 id）
node tools/generate-sample-data.js --pretty   # 输出缩进版 JSON（仅供人工排查；默认紧凑，体积约为一半）
node tools/merge-batch.mjs --list              # 列出批次及其当前模式（单文件 / 多文件）
node tools/merge-batch.mjs --batch <batchId>   # 把该多文件批次合并为单文件（原地覆盖清单 + 自动备份 + 刷新索引）
node tools/merge-batch.mjs --batch <目录> --dry-run        # 只检查与统计，不写任何文件
node tools/merge-batch.mjs --batch <目录> --tenant[=id]    # 租户模式（批次根/索引按租户数据根解析；--no-tenant 相反）
node tools/verify-multi-mode.mjs              # 多文件模式端到端冒烟验证（自动清理临时目录）
node tools/verify-multi-mode.mjs --keep       # 同上，但保留临时 web 根并打印手工浏览命令
```

`verify-multi-mode.mjs` 会在临时目录造一份 multi 数据（主清单 + 默认模板清单 + `data/items/*.json` + 一个单文件批次 + 一个多文件批次），
以 `REPORT_VIEWER_WEBROOT` 指向它启动 `server.js`，然后断言：清单结构 / 每个 item 文件可按「相对清单目录」加载 /
默认模板清单存在 / 批次清单相对路径解析 / 索引不含 `dataMode` / `cwd` / 单文件与多文件批次共存（共 29 项，全部通过则退出码 0）。

生成批次后需触发一次扫描（`GET /scan` 或界面「刷新批次」）以更新 `batches-index.json`。

> 切片批次与特殊用途批次是从完整数据集里**重新拼出顶层对象**写的（`batchDataset()`），因此必须把三张声明表
> （`reportChannelDefs` / `sourceChannelDefs` / `usedCtxKeyDefs`）一起带上：漏掉就会变成「item 引用了未声明的渠道」形态，
> `lib/validate.js` 会拒绝、查看器也补不出名称。多文件批次的清单同理必须声明 item 文件里出现的全部渠道 / 来源渠道
> （`splitToFiles()` 在缺少声明表时会尝试从 item 里的定义补出）。这两点都有落盘样例数据的守卫测试（`test/declaration-contract.test.js`）。

### 特殊用途样例批次

除通用切片批次（每批 2 / 4 个 item）外，`--batch` / `--special` 还会生成下面固定用途的样例批次：

| 批次目录 | items | 批次名 / 用途 |
| --- | --- | --- |
| `batches/2026-08-17/batch-20260817-0900` | 18 | `single-source-20260817-单一来源渠道测试`：全部 item 仅含 1 个来源渠道（`sourceCount=1`）；标签 `单一来源` / `渠道测试` |
| `batches/2026-08-17/batch-20260817-1200` | 28 | `paging-20260817-批次分页测试-28items`：验证 item 列表分页（8/页 → 4 页）与字段 / 消息表分页（20/页）；标签 `分页测试` / `28items` |
| `batches/2026-08-17/batch-20260817-1500` | 1 | `deleted-20260817-批次软删除测试`：`batch-meta.json` 默认带 `deleted` 标记，默认范围不可见，需切到「全部批次(含已删除)」范围查看（仅供查看，不可加载）；标签 `软删除` / `分页测试` |
| `batches/2026-08-18/batch-20260818-0900` | 4 | `ctx-dup-20260818-ctxKey同名不同id测试`：每个渠道额外带一条**同名但 id 不同**的 ctxKey（`<channel>.ctx.default` 的第二个注册表），用于验证数组形态的声明表 / item.ctxDtls；标签 `ctxKey` / `同名不同id` |

这几类批次自带 `batch-meta.json`，且**不参与通用切片**（否则每次 `--batch` 都会被覆盖成 2 / 4 个 item）。

### ctxKey 数据形态兼容样例（旧形态仍保留两个）

ctxKey 声明表 / `item.ctxDtls` 的**新形态是数组**（`usedCtxKeyDefs = [{name,id,…}]`、`item.ctxDtls = [{id,hits}]`），
但**旧的对象形态仍然可读**（格式版本号不变，仍为 v4）。为了把这条兼容性定住，`--batch` 会故意保留两个旧形态样例：

| 批次 | 模式 | 形态 |
| --- | --- | --- |
| `batches/2026-08-10/batch-20260810-0800` | 单文件 | 旧（对象）—— `usedCtxKeyDefs = {<ctxKey>:…}`、`item.ctxDtls = {<ctxKey>:{hits}}` |
| `batches/2026-08-16/batch-20260816-1700` | 多文件 | 旧（对象）—— 清单与 item 文件都是对象形态 |
| 其余全部批次 + 主数据文件 | 单 / 多 | 新（数组） |

对应的回归测试：`test/ctx-forms-compat.test.js`（旧 / 新形态加载与校验、合并与解耦逐字节往返、同名不同 id、形态混用报错）。

其中 `batch-20260817-1200` 与多文件批次 `batch-20260816-1700` 还带 `descriptionEx`（`contentType: "markDownTable"`，18 行表格）示例，
用于验证「任务说明」末尾的只读 Markdown 表格：表头 `⚲` 字段筛选 / 列排序（升序 → 降序 → 原序）/ 分页（默认 5 行/页，共 4 页 → 工具与页码均展示）。

## License

MIT
