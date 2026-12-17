# 配置说明（CONFIG）

统一配置文件：`config.json`（项目根目录，即 `src/config.json`）。服务端与浏览器共用同一份配置。

所有配置项均可省略；省略时使用内置默认值。JSON 不支持注释，完整备注见本文件与 `public/config.schema.json`。

## 配置切换（dev / test / prod）

启动时可指定配置名，加载对应的配置文件：

| 配置名 | 加载文件 |
| --- | --- |
| `dev` | `config-dev.json` |
| `test` | `config-test.json` |
| `prod` | `config-prod.json` |
| （缺省） | `config.json` |

```bash
node server.js --config dev      # 或 --profile dev
REPORT_VIEWER_CONFIG=prod node server.js
```

优先级：`--config` 命令行 > 环境变量 `REPORT_VIEWER_CONFIG` > 缺省 `config.json`。

### 配置文件编码与容错

- **编码**：UTF-8（可带 BOM）、**UTF-16LE / UTF-16BE（带 BOM）** 都能正确读取。Windows 下用 PowerShell 5.1 的
  `Out-File` / `Set-Content` 改配置会默认写成 UTF-16LE，这是最常见的问题来源。若用其它工具写入，建议统一存为
  **UTF-8（无 BOM）**。
- **读取时机**：服务端在**启动时读取一次**并缓存（`/config.json` 下发这份缓存），因此改配置需要**重启**服务。
- **解析失败**：服务端启动日志会打印 `[report-viewer] 配置文件解析失败，服务端已回退默认值：<路径> → <原因>`；
  此时 `/config.json` **不会下发空对象**，而是回退到「服务端当前生效配置」（报错文案：`配置文件读取失败，/config.json 将下发服务端当前生效配置`），
  并且只下发浏览器需要的字段（`runType` / `features` / `urls` / `ui` / `limits` / `batches` / `columns` / `compatibleApiVersions`），
  不含 `srcRoot`、数据根等服务器路径。
- **为什么重要**：曾经有过一次故障——改了 prod 配置后前端拿不到 `runType` / `features`（配置被写成 UTF-16 导致解析失败），
  于是「生产环境下未显式配置的功能一律关闭」生效，`features.recentBatches` 变成 `false`，**整条批次 dock（折叠栏 + 展开列表）直接消失**。
  现在前端遇到 `runType` / `features` / `features.recentBatches` 缺失时会在控制台 `console.warn('[config] …')` 明确提示。

## 顶层结构

| 键 | 类型 | 说明 |
|---|---|---|
| `compatibleApiVersions` | 整数数组 | **API（数据契约）版本白名单**（当前 `[4]`），决定批次能否加载，见下文 `compatibleApiVersions` 段 |
| `server` | 对象 | HTTP 服务配置（仅服务端使用） |
| `scan` | 对象 | 批次扫描配置（服务端使用） |
| `runType` | 字符串 | 运行环境（`dev` / `test` / `prod`） |
| `audit` | 布尔 | 是否启用租户 active 追踪与审查日志（默认 `false`） |
| `tenants` | 对象 | 租户配置（固定端口 / 数据根），见 §3.1 |
| `urls` | 对象 | 数据 / 忽略规则 / 批次索引 / 扫描接口的路径 |
| `ui` | 对象 | 界面默认项 |
| `features` | 对象 | 27 个功能开关 |
| `healthOptions` | 对象 | 健康总览「统计选项」的默认值（统计方式 / 结果布局 / 显示哪些过滤器），见 §10 |
| `multiBatch` | 对象 | 多批次（合并统计 / 合并导出）的默认值与上限（跨环境 / 重复策略默认值、预检上限、缓存），见 §12 |
| `dataExport` | 对象 | 「数据导出」向导的默认值与可见性（格式 / 范围 / 列选择 / 输出目录 / 上限），见 §11 |
| `limits` | 对象 | 分页与数量上限 |
| `batches` | 对象 | 最近批次面板的行为配置 |
| `columns` | 对象 | 默认列可见性 |

---

## `compatibleApiVersions`（API / 数据契约版本白名单）

决定**哪些批次的 `formatVersion` 能被加载**。

| 键 | 默认值 | 说明 |
|---|---|---|
| `compatibleApiVersions` | `[4]` | 可加载的 API 版本白名单（整数数组）。会**去重升序**，并**自动补上**当前版本（`public/core.js` 的 `DEFAULT_API_VERSION = 4`），否则本查看器自己生成的批次会被自己判为不兼容 |

```json
"compatibleApiVersions": [4]
```

规则：

- 批次元数据 `batch-meta.json` 的 `formatVersion` 不在列表内 → 列表中显示**红色版本徽章**（「版本不兼容」），加载前需二次确认（强制加载）；未声明 `formatVersion` 的批次按当前版本（`4`）处理。
- 缺省 / 非法（非数组、全是非法项）→ 回退 `DEFAULT_COMPATIBLE_API_VERSIONS = [4]`。
- **v4 不兼容 v2 / v3**：`item.ctxDefs` 已改为 `item.ctxDtls`，规则对象 `ctx` / `ctxs` 已改名 `ctxRaw` / `metaCtxs`；需要同时读两种形态时请把它们并列写进白名单（如 `[3, 4]`），但 v3 数据里的旧键名会被 `lib/validate.js` 报错。
- **ctxKey 声明表 / `item.ctxDtls` 的数组形态不升版本**：它们从「对象键 = ctxKey 名」改为数组 + id 引用（`usedCtxKeyDefs = [{name,id,…}]`、`item.ctxDtls = [{id,hits}]`），**旧对象形态仍然可读**，所以格式版本号仍是 `4`，`compatibleApiVersions` 不需要改。新旧形态互不混用（混用会被 `lib/validate.js` 报错）。
- **写入方不读这个配置**：扫描器缺省值、JS / Java 生成器写入的 `formatVersion` 都取代码常量（`DEFAULT_API_VERSION` / Java `ValidationJsonGenerator.API_VERSION`）；配置只决定「允许加载 / 校验哪些版本」。
- **校验器读这个配置**：扫描（`lib/scanner.js`）、启动时主数据校验（`server.js`）、`node lib/validate.js <file>` 与 `validateFile()` 的版本闸门，可兼容版本均取自本配置项（经 `normalizeCompatibleApiVersions` 归一，与查看器完全同一口径）；只有“显式传入的 `opts.compatibleApiVersions` → 配置项 → `DEFAULT_COMPATIBLE_API_VERSIONS`”全部缺失时才回退代码常量。因此把 `[4]` 改成 `[3, 4]` 时，查看器、扫描与校验器会同时放行 v3。
- 改了本配置需要**重启**服务（与其它配置项一致；`/config.json` 在启动时读取一次并缓存下发，校验器同样缓存首次解析结果）。
- 服务端 `/status` 返回的 `config.compatibleApiVersions` 与这里一致（已是归一形态）。

---

## 1. `server`

| 键 | 默认值 | 说明 |
|---|---|---|
| `host` | `127.0.0.1` | 监听地址 |
| `port` | `8123` | 监听端口 |
| `webRoot` | `public` | 静态站点根目录（相对 `src/`） |

## 2. `scan`

| 键 | 默认值 | 说明 |
|---|---|---|
| `basedir` | `batches` | 批次根目录（相对**数据根**解析：租户模式为租户数据根，非租户模式为 web 根，见 §3.1） |
| `out` | `batches-index.json` | 索引输出路径（相对**数据根**解析，同上） |
| `ignore` | `[]` | 排除目录的正则数组 |
| `env` | `null` | 仅扫描指定 `reportEnv` 的批次；`null` = 全部 |

> 环境变量覆盖（优先级：命令行 `--port`/`--host` > 环境变量 > 租户固定端口 > `config.json` > 内置默认值）：
> `REPORT_VIEWER_HOST` / `REPORT_VIEWER_PORT` / `REPORT_VIEWER_WEBROOT` /
> `REPORT_VIEWER_BASEDIR` / `REPORT_VIEWER_OUT` / `REPORT_VIEWER_ENV` / `REPORT_VIEWER_IGNORE`（逗号分隔，**覆盖** `scan.ignore`）/
> `REPORT_VIEWER_TENANT`（租户 id，非空时开启租户模式）/ `REPORT_VIEWER_DATA_ROOT`（数据根）。
>
> 也可用命令行参数覆盖：`node server.js --port 9000 --host 0.0.0.0 --tenant alice --data-root C:/data/alice`；
> `--tenant`（不带参数）取当前系统用户名，`--no-tenant` 强制非租户模式。

## 3. `runType`

| 值 | 含义 |
|---|---|
| `dev` | 开发环境：`features` 中未显式配置的项默认 **true** |
| `test` | 测试环境：同上，默认 **true** |
| `prod` | 生产环境：`features` 中未显式配置的项默认 **false** |

> **`prod` 下特别注意**：`features` 里**未显式声明**的开关一律按 `false` 处理，会直接隐藏对应入口。
> 尤其是 `recentBatches` —— 它为 `false` 时整条**批次 dock（折叠栏 + 展开列表）、批次面板、收藏夹入口与批次徽章全部隐藏**，
> 看上去就像「界面少了一大块」。生产环境请把这几个开关显式写成 `true`：
>
> ```json
> "runType": "prod",
> "features": { "recentBatches": true, "batchHelp": true, "sidebarSearch": true }
> ```
>
> 若 `runType` / `features` / `features.recentBatches` 缺失，浏览器控制台会输出 `[config] …缺失 → …` 告警，便于定位。

### 3.1 `tenants`（租户）

租户模式**可选**：默认非租户模式（共享 web 根下的批次数据）。
通过 `--tenant alice`、`--tenant`（不带参数，取当前系统用户名）或环境变量
`REPORT_VIEWER_TENANT` 开启租户模式；`--no-tenant` 强制回到非租户模式。
多用户同时使用时，每个租户拥有独立的批次目录、批次索引与收藏夹；键为租户 id。

```json
"tenants": {
  "alice": { "port": 9001 },
  "bob":   { "port": 9002, "dataRoot": "C:/data/bob" }
}
```

| 键 | 默认值 | 说明 |
|---|---|---|
| `port` | 无 | 该租户的**固定监听端口**（避免随机端口/共享端口；`0` 表示随机端口） |
| `dataRoot` | `~/.report-viewer/<租户>` | 该租户的数据根目录 |

- 端口优先级：命令行 `--port` > `REPORT_VIEWER_PORT` > 租户 `port` > `server.port` > 默认 `8123`。
- 数据根存放：`batches/`（批次夹具）、`batches-index.json`（扫描输出）、`favorites.json`（收藏夹）。
- 非租户模式（默认）数据根 = 程序 web 根（`public/`），直接使用共享批次数据；租户模式数据根 = `~/.report-viewer/<租户>`（或 `tenants.<id>.dataRoot`）。
- 租户模式首次启动时自动创建兼容的空数据/配置：空批次目录、空 `batches-index.json`、空忽略配置（不复制共享样例数据）。

### 3.2 `audit`（租户 active 追踪 / 审查日志）

默认关闭。开启后，活跃租户信息实时写入**程序自身目录**（`server.js` 同级目录）下的
`.report-viewer/active/<租户>.json`（心跳刷新 `lastSeenAt`），启动/停止记录追加到同目录
`.report-viewer/activity.log`（程序目录只读时回退 `~/.report-viewer/`）。
部署时若直接把 `server.js`/`lib/`/`public/` 部署到目标目录，审计文件就在该目标目录的
`.report-viewer/` 内，不会额外套一层 `src`。

| 方式 | 说明 |
|---|---|
| config `"audit": true` | 配置文件开启 |
| 环境变量 `REPORT_VIEWER_AUDIT=1` | 环境变量开启（`0` 关闭） |
| `--audit` / `--no-audit` | 命令行覆盖（优先级最高） |

优先级：命令行 `--audit`/`--no-audit` > 环境变量 `REPORT_VIEWER_AUDIT` > config `audit` > 默认 `false`。

## 4. `urls`

| 键 | 默认值 | 说明 |
|---|---|---|
| `data` | `report-validation-data.json` | 主数据文件（单文件或多文件清单），相对 web 根目录；同时充当默认模板数据 |
| `defaultData` | （空） | 默认模板数据文件；**可选**，留空即用 `data` 指向的文件 |
| `defaultDataMode` | `default` | 默认数据源：`init`（不加载文件，直接用空数据集）/ `default`（默认模板数据）/ 某个已扫描批次名（其他值等同 `default`） |
| `ignore` | `ignore-config-by-platform.json` | 忽略配置，相对 web 根目录；同时作为 `POST /api/ignore` 的**默认回写目标**（租户模式下读取地址重写为 `/tenant/<该路径>`，写入租户数据根内的同路径）。查看器的忽略新增 / 取消忽略 / 批量 / 导入 / 「管理忽略配置」里删除都回写到该文件（批次级配置由 `batch-meta.json` 的 `ignoreUrl` 覆盖） |
| `batches` | `batches-index.json` | 批次索引，相对 web 根目录（租户模式下读取地址重写为 `/tenant/<该路径>`，写入租户数据根内的索引） |
| `help` | `batch-help.json` | docker 帮助文档内容文件，相对 web 根目录 |
| `scan` | `/scan` | 批次自动扫描接口（相对站点根） |

## 5. `ui`

| 键 | 可选值 | 默认值 |
|---|---|---|
| `lang` | `zh-CN` / `zh-HK` / `en` | `zh-CN` |
| `theme` | `light` / `dark` / `warm` / `forest` / `midnight` / `ocean` / `graphite` / `violet` / `sunset` / `neon` / `aurora` | `light` |
| `sidebarMode` | `combined` / `lazy` / `pagination` | `combined` |
| `sidebarWidth` | 数字（≥160） | `280` |
| `reportCatDefault` | `null` / `charts` / `files` / `note` | `null` |
| `batchDockSide` | `left` / `right` | `left` |
| `progressBarStyle` | `status` / `uniform` | `status` |

## 6. `features`（27 项，布尔）

`warnings`（**警告相关整体开关**：顶栏「警告」统计卡 / 滚动迷你摘要里的警告项 / 「警告」页签 /
侧栏状态筛选「存在警告」/ item 卡片的「N 未确认警告」与警告色进度条 / 字段行的琥珀警告圆点 /
健康总览的警告卡与「警告分布」表格 / 「管理忽略配置」的警告页签。**只影响展示，不动数据**：
`item.warnings` 原样保留，重新打开即恢复；关闭时依赖它的入口全部隐藏或因 0 条而不出现（例：
「显示警告错误标记」按钮变为「显示错误标记」、深链接 `tab=warnings` / `st=WARN` 自动回退）。
`config.json` / dev / test 默认 `true`，**prod 默认 `false`**）/ 
`healthDist`（健康总览末尾**两张**折叠表的显隐：「错误分布（类型 × 渠道）」与「警告分布（类型 × 渠道）」——
一个开关同时管两张；**四个配置文件均显式默认 `true`**。只影响这两张表的渲染，不影响头部统计卡、图表、各 item 列表与分页。
警告分布表额外与 `warnings` 是**与**关系：警告整体关闭时它本来也不存在）/ 
`uncomparedXpath` / `uncomparedCsv` / `uncomparedItems` / `logs` /
`conversionRule` / `validationRule` / `excelMapping` / `sourceFilter` / `modalRules` /
`columnHover` / `sidebarSearch` / `compare` /
`healthOverview` / `globalSearch` / `keyboardShortcuts` / `modalPrints` / `recentBatches` /
`batchHelp`（docker 帮助图标入口）/ `revealPath`（在系统文件管理器中打开目录：批次详情「批次目录」双击 + 数据导出完成后的「在资源管理器中打开」；
**本仓库四份配置均显式 `true`**（全部本地部署 / 本地运行）；未显式配置时仅 `runType` 为 `dev` / `test` 默认开启，`prod` 需显式设为 `true`）；
关闭时批次目录双击不生效、导出完成面板改为展示输出目录而不给按钮，悬停会提示「当前环境未开启『打开目录』功能」/
`descriptionEx`（是否在「任务说明」末尾渲染 `batch-meta.json` 的 `descriptionEx` 扩展内容，只读、懒加载；
**所有配置文件均显式默认 `true`**，详见 [`DATA_SCHEMA.md` §6.3](DATA_SCHEMA.md)）/
`clearLocalCache`（是否在**顶栏帮助按钮旁**显示「清除偏好记忆」按钮（逆时针重置箭头图标，内联 SVG）：无二次确认，直接清除**当前作用域**的
localStorage（偏好 / 上次批次 / 置顶 / 忽略与收藏镜像）与 IndexedDB 数据缓存；
租户模式下作用域即当前租户（键带 `@<tenantId>` 后缀、IDB key 带 `tenant:<id>:` 前缀），
**不影响其它租户与服务器端数据**；`config.json` / dev / test 默认 `true`，**prod 默认 `false`**）/
`homeButton`（是否显示**顶栏「主页」按钮**（房子图标）：回到站点根 `origin + pathname`（不带查询参数与深链接）并重新加载；
`config.json` / dev / test 默认 `true`，**prod 默认 `false`**；未显式声明时按 `runType` 取默认：dev/test 开、prod 关）/
`taskWizard`（是否显示**顶栏「New Validation」主操作入口**（专色胶囊按钮，位于顶栏**右侧控件组的最右端**，即帮助 / 清除偏好记忆 / 主页之后）：
点开为验证任务向导（下载报告 / 新的验证）。`config.json` / dev / test 默认 `true`，**prod 默认 `false`（目前不对 prod 开放）**；
即使开启，仍需 `task-config.json` 的 `enabled` 与 `cli.command` 均已配置，按钮才会出现（两道门都要过））/
`modalPrints`（字段详情页「相关打印信息」分区：渲染该字段关联的**完整日志行**（`item.logs` 中按 `channelId` + `sourceId` + `field` 匹配的行，
标题后的三角图标可跳回「完整日志」定位高亮；原 `field.prints` 保留待用、不再读取）；关闭时整个分区不渲染，详见
[`DATA_SCHEMA.md` §3 / §5](DATA_SCHEMA.md)）/
`dataExport`（是否在顶栏显示「数据导出」按钮（健康总览右侧），点开为**三步向导**：
导出选项 → 预览 → 执行。三条线全在**前端**算好（口径与界面统计一致），再由 `POST /api/export` 落盘；
**所有配置文件均显式默认 `true`**；关闭时按钮不渲染，`/api/export` 仍可用但界面不提供入口。详见 [§11 `dataExport`](#11-dataexport)）/
`multiBatchStats`（是否开启**多批次统计**入口：批次面板工具栏（与「重新扫描」同一行）+ 折叠 dock 栏（★ 收藏夹按钮下方）；
与单批次「健康总览」互不影响，共用一套多批次选择器 / 设置 / 预检。**四份配置均显式 `true`**；
关闭时入口不出现（两个开关都关时连入口一起隐藏）。详见 [§12 `multiBatch`](#12-multibatch)）/
`multiBatchExport`（是否开启**多批次导出**入口：与单批次「数据导出」互不影响，复用导出向导的选项 / 预览 / 落盘，
另加「批次」列与批次前缀 sheet；**四份配置均显式 `true`**）

## 7. `limits`

| 键 | 默认值 |
|---|---|
| `pageSize` | `20` |
| `pageSizeOptions` | `[10, 20, 50]` |
| `sidebarPageSize` | `8` |
| `msgPageSize` | `20` |
| `globalSearchLimit` | `200` |
| `descExPageSize` | `5`（「任务说明」扩展内容表格每页条数） |
| `ignoreMgrPageSize` | `10`（「管理忽略配置」窗口列表每页条数） |

## 8. `batches`

| 键 | 默认值 | 说明 |
|---|---|---|
| `recentCount` | `5` | dock 中最近批次数量 |
| `pageSize` | `8` | 批次面板每页条数 |
| `listMode` | `lazy` | `lazy` / `pagination` |
| `detailMode` | `quick` | `quick` / `modal` |
| `panelWidth` | `320` | 批次面板宽度（px） |

## 9. `columns`

字段比较表列配置，包含 6 个子项（Java 样例生成器只写 `default`）：

- `default`：列名 → 布尔（`true` 显示 / `false` 隐藏），即各列的默认可见性。
- `labels`：列显示名覆盖（键为列名，值为字面量或 `{语言: 显示名}` 多语对象），未配置时回退到 i18n 默认标签。
- `selector`：列是否在本次部署中**启用**（`true` / `false`），未配置的列默认启用。**`false` 的列既不出现在「列选择」菜单中，也不渲染**（避免留下无法关闭的列；同时覆盖历史预置与深链接 `cols=` 中的旧值）。
  - 可用列名同 `columns.default`；本仓库的 `config.json` / `config-dev.json` / `config-test.json` 显式声明表达式类列（`aoEl`/`eoEl`/`eoCvtEl`/`aoCvtEl`/`vdtEl`/`eoUnconverted`/`aoUnconverted`）与 `userTag`/`type` 均为 `true`；
  - `config-prod.json` 只放开 `aoEl`、`eoUnconverted`、`aoUnconverted` 三列（其余表达式类列 `eoEl`/`eoCvtEl`/`aoCvtEl`/`vdtEl` 置 `false`），并禁用 `type`（`false`），`userTag` 保持 `true`。注意 `selector` 只决定「能不能选」，`columns.default` 里 `aoUnconverted` 仍为 `false`，所以该列在 prod 默认隐藏、需要用户自己在「列选择」里打开。
- `tag`：是否在 `aoEl` 单元格显示 XPath/CSV 标签（默认 `false`）。
- `widths`：列宽配置（键为列名，值为 `{def,min,max,resizable}`，单位 px，`def`=默认宽 / `min`=最小宽 / `max`=最大宽 / `resizable`=是否允许拖拽调整列宽，默认 `true`），未配置的列使用内置默认值。
- `userTag`：用户标签「值 → 显示」配置，含 `raw`（是否只显示原值，普通文本）与 `labels`（值 → 显示标签映射，值为字面量或 `{语言: 显示标签}` 多语对象，标签样式）。
  - **与搜索联动**：`raw: false`（默认）时按「原始值 + 显示标签」双通道搜索；`raw: true` 时界面显示原始值，搜索也**只**按原始值（显示标签不可搜），以保证「能搜到的」与「看到的」一致。

可用列名（对应新数据结构；该顺序也是主列表与「列选择」的列顺序）：

`channel`、`source`、`field`、`userTag`、`type`、`ctxs`、`eoEl`、`aoEl`、`eoCvtEl`、`aoCvtEl`、`vdtEl`、`eoUnconverted`、`eo`、`aoUnconverted`、`ao`、`result`、`remarks`。

| 列名 | 默认标签 | 含义 | 数据来源 |
| --- | --- | --- | --- |
| `channel` | 报告渠道 | 报告渠道 | `channel.name` |
| `source` | 来源渠道 | 来源渠道 | `source.name` |
| `field` | 报告字段 | 字段名 | `reportChannelDefs[].fieldDefs[].name`（渲染时已 hydrate 到 item 渠道的 `fields` 上） |
| `userTag` | 用户标签 | 字段断言类型标签 | `reportChannelDefs[].fieldDefs[].userTag`（同上） |
| `type` | 类型 | 值类型 | `reportChannelDefs[].fieldDefs[].type`（同上） |
| `ctxs` | 命中Ctx | 命中上下文（各规则 `metaCtxs` 的 id 并集，解析为 key） | `cmpLeft`/`cmpRight`/`cvtLeft`/`cvtRight`/`vdt` 的 `metaCtxs` 并集 |
| `eoEl` | 表达式 (CMP-L) | 左侧（EO/来源）定位表达式 | `cmpLeft.el` |
| `aoEl` | 表达式 (CMP-R) | 右侧（AO/报送）定位表达式（XPath 或 CSV 列） | `cmpRight.el`（`valueSrcFmt=xml` 为 XPath，`csv` 为 CSV 列） |
| `eoCvtEl` | 表达式 (CVT-L) | EO 值转换规则表达式 | `cvtLeft.el` |
| `aoCvtEl` | 表达式 (CVT-R) | AO 值转换规则表达式 | `cvtRight.el` |
| `vdtEl` | 表达式 (VDT) | AO 终值校验规则表达式 | `vdt.el` |
| `eoUnconverted` | 期望值 (EO-U) | EO 未转换值 | `cvtLeft.raw` |
| `eo` | 期望值 (EO) | 期望值 | `cmpLeft.value` |
| `aoUnconverted` | 期望值 (AO-U) | AO 未转换值 | `cvtRight.raw` |
| `ao` | 实际值 (AO) | 实际值 | `cmpRight.value` |
| `result` | 结果 | 比对结果 | `field.result` |
| `remarks` | 说明 | 说明 | `field.remarks` |

> `eoEl`/`aoEl`/`eoCvtEl`/`aoCvtEl`/`vdtEl`/`eoUnconverted`/`aoUnconverted` 为数据快速预览列，默认隐藏，可通过「列选择」或 `columns.default` 开启。

## 10. `healthOptions`

健康总览「统计选项」窗口的**默认值**。用户在窗口里点「应用」后，选择会写进浏览器 localStorage（键 `reportValidationHealthOpts.v1`，带租户前缀）并**优先于本配置**；窗口里的「恢复默认」把**草稿**恢复成本块配置的默认值（仍需点「应用」才生效，与其它勾选一致）。

| 键 | 默认值 | 说明 |
|---|---|---|
| `mode` | `fields` | 统计方式：`fields` 逐字段 / `items` 逐 Item ID（一个 item 只算一次，含任一失败字段即算失败）/ `platforms` 按平台 Item Id 合并（同一 `platformOriTradeId` 的多个 item 算一个统计单元，组内任一字段失败即该组失败，与「Item 详细列表（平台）」同口径）。**四份配置（含 prod）默认都是 `fields`** |
| `cards` | `true` | 摘要卡片（Item 数 / 字段总数 / 通过率 / 警告 / 错误；`items` 与 `platforms` 模式下前两张卡换成对应口径的计数）。**prod 默认 `false`（且选项不可见）** |
| `charts.overall` | `true` | 整体通过率环图 |
| `charts.channel` | `true` | 渠道通过率对比 |
| `charts.failDist` | `true` | 失败分布（按渠道） |
| `charts.productCat` | `true` | 产品分类通过率对比 |
| `charts.product` | `true` | 产品通过率对比 |
| `charts.platform` | `true` | 平台通过率对比 |
| `dist` | `true` | 「错误·警告分布」页签（还须 `features.healthDist` 开启） |
| `items` | `true` | 下层「Item 详细列表」 |
| `itemsPlatform` | `true` | 下层「Item 详细列表（平台）」：按**平台 Item Id**（`platformOriTradeId`）合并统计，同一平台 Item Id 的多个 item 合成一行（列：Item 数 / 通过 / 失败 / 通过字段数 / 失败字段数 / 字段总数 / 通过率；「通过 / 失败」是**组级**，组内任一字段失败即该组失败，无平台 Item Id 的 item 自成一组）；**四份配置均为 `true`（prod 也启用且选项可见）**。旧键名 `items2` 仍兼容（新配置应用新名） |

> `platforms` 模式要求**同一平台 Item Id 下的 item 属性一致**（`platform` / `productCategory` / `product`）：不一致时该模式下**中止统计**并在顶部提示冲突的平台 Item Id，其它模式只提示、照常统计。
| `filters.date` | `true` | 筛选行显示「报告日期」（**单选**下拉） |
| `filters.channel` | `true` | 筛选行显示「报告渠道」（**多选**复选浮层） |
| `filters.source` | `false` | 筛选行显示「来源渠道」（位置紧跟在「报告渠道」之后；**多选**；默认不勾选） |
| `filters.platform` | `true` | 筛选行显示「平台」（**多选**） |
| `filters.category` | `false` | 筛选行显示「产品分类」（**多选**） |
| `filters.product` | `false` | 筛选行显示「产品」（**多选**） |
| `show` | 见下 | **统计选项窗口里哪些项对用户可见**（结构与上面的选项一一对应，省略 = 全部可见） |

`show` 子块（完整结构与选项相同，这里只列键名）：

| 键 | 默认值 | 说明 |
|---|---|---|
| `show.mode` | `true` | 显示「统计方式」分组 |
| `show.cards` | `true` | 显示「摘要卡片」 |
| `show.charts.overall` / `.channel` / `.failDist` / `.productCat` / `.product` / `.platform` | `true` | 逐张图表的开关是否可见 |
| `show.dist` | `true` | 显示「错误·警告分布」 |
| `show.items` | `true` | 显示「Item 详细列表」 |
| `show.itemsPlatform` | `true` | 显示「Item 详细列表（平台）」 |
| `show.filters.date` / `.channel` / `.source` / `.platform` / `.category` / `.product` | `true` | 六个过滤器开关是否可见 |

要点：

- **未启用的过滤器 = 不存在**：既不显示在筛选行，也不参与统计（内部按「全部」处理）；用户把它关掉时其已选值会重置为「全部」，不会留下「看不见却仍在过滤」的鬼状态。
- **除「报告日期」外都是多选**：多选之间取并集，一个都不勾 = 全部；底层筛选值是数组（空数组 = 不过滤），所以同一套配置在单选 / 多选上的语义一致。
- **`filters.source`（来源渠道）是渠道下的子维度**：它的值域来自 `item.channels[].sources[].name`（启用渠道下聚合，选项后面带覆盖的 item 数），不是 `item` 上的一个字符串字段。选中后统计做两件事：① 当前渠道作用域里没有该来源的 item 不参与（也就不会出现在明细表）；② 字段循环只算该来源下的字段、消息只算 `source` 命中该来源的（item 级消息没有 `source`，跟着 item 走）。这样「字段总数 / 通过率 / 明细 / 分布」仍然同源。
- **`show` 里的 `false` = 对用户隐藏（管理员锁定）**：该项不再出现在「统计选项」窗口里，但仍按 `healthOptions` 里的值生效；`show.filters.date = false` 与 `filters.date` 是两件事——前者让用户看不到这个开关，后者让这个过滤器根本不存在。
- **配置优先于本地偏好**：`show` 永远以配置为准（不写进 localStorage，旧版本存进去的 `show` 读取时也被丢弃）；被 `show` 隐藏的项本地偏好**改不动**，值一律锁回配置——所以在 dev 点过一次「应用」的浏览器切到 prod，不会把 prod 收起的摘要卡 / 分布再翻出来。多批次统计用的就是同一份选项（`HEALTH_OPTS`），仅额外去掉 fields 口径与两条 Item 明细列表。
- **整组自动隐藏**：某个分组（统计方式 / 过滤器 / 结果布局，以及结果布局下的 摘要 / 图表 / 明细 子组）一个可见项都不剩时，整组连同标题都不渲染；连整窗一个可见项都没有时，「统计选项」按钮本身也不显示。
- 「结果布局至少 2 项」的下限会随可见项收缩（`min(2, 可见项数)`），所以把可选项缩到很少时用户仍能应用。
- 未被统计选项开启的部分**不参与计算**（`healthComputePlan()`），关掉图表 / 分布 / 明细能省掉对应的工作量；已开启部分的数字与全量计算完全一致。
- **「按 Item Id(平台) 统计」旁的 ⚠️ 提醒**（hover / 点击图标都展开提示，点击不会连带选中这个单选项）：提醒并非所有产品都含有效的平台 Item Id、即便存在含义也可能不同，建议仅同类产品时使用；统计选项时它是最后一个提醒，不阻止选择（不是校验）。
- 该块省略时使用内置默认值（即上表），只写部分键时其余沿用默认值。
- **各配置的差异**：`config.json` / `config-dev.json` / `config-test.json` / `config-prod.json` 的统计方式默认值统一为 `fields`（按 fields 统计）。`config-prod.json` 另外把 `cards` 置 `false`（摘要卡片默认不启用，且 `show.cards` 也置 `false`，用户在统计选项里看不到这个开关），把 `charts.failDist` 与 `dist` 置 `false`（失败分布图、错误·警告分布页签默认不启用），并用 `show` 把「过滤器」整组、`show.charts.failDist`、`show.dist` 置 `false`（这些在统计选项里不显示，用户改不了）；`itemsPlatform` 仍为 `true`（「Item 详细列表（平台）」默认启用且选项可见）。筛选行的日期 / 渠道 / 平台照旧可用，统计方式与平台明细仍可在选项里改。

## 11. `dataExport`

「数据导出」向导（顶栏健康总览右侧的「数据导出」按钮，由 `features.dataExport` 控制显隐）的默认值与可见性。
向导固定三步：**导出选项 → 预览 → 执行**；所有行在前端按**与界面完全相同的口径**（`itemStatsPure` / `flatFields` / 已启用渠道）算好，
再由 `POST /api/export` 写成文件，结果落在**服务端目录**（不弹浏览器保存对话框）。

| 键 | 默认值 | 说明 |
|---|---|---|
| `defaultFormat` | `xlsx` | 默认格式：`xlsx` 单个工作簿（`Item 概览` + 每个 item 一个 sheet）/ `csv` 多文件（`items.csv` + 每个 item 一个字段明细文件） |
| `formats.csv` / `.xlsx` | `true` | `false` = 不显示该格式选项 |
| `defaultRange` | `batch` | 范围选项（向导里顺序为：侧栏筛选结果 / 当前批次 / 指定包含 / 指定排除）：`filtered` 侧栏筛选结果 / `batch` 当前批次全部 / `include` 只导出指定 id / `exclude` 排除指定 id |
| `ranges.batch` / `.include` / `.exclude` / `.filtered` | `true` | `false` = 不显示该范围选项 |
| `defaultMatchBy` | `itemId` | 包含 / 排除清单的匹配口径：`itemId`（`TradeId`）/ `platformItemId`（`PlatformOriTradeId`，一个 id 可命中多条 item，全部导出） |
| `output.dir` | `""` | 输出目录，**相对数据根**（`tenant.dataRoot`）；留空用 `exports` |
| `output.allowAbsolutePath` | **`true`**（本仓库四份配置均开启） | 为 `true` 时页面可以直接填任意**绝对目录**（如 `D:/exports/2026-12`）；设为 `false` 则只接受导出根下的相对子目录，绝对路径返回 403 |
| `itemFields.<key>` | 见下 | item 级列开关，`false` = 不提供该列（向导里也不出现） |
| `requiredItemColumns` | `["tradeId","reportChannel","result"]` | item 级**固定勾选、不可取消**的列（向导里复选框置灰，一定会导出） |
| `defaultItemColumns` | `["tradeId","reportChannel","result","fieldTotal","fieldPassed","fieldFailed","passRate"]` | item 级列的**默认勾选**（固定列一定在内），用户上次的选择会覆盖它 |
| `fieldLevel.enabled` | `true` | `false` = 隐藏整个「字段级导出」分区 |
| `fieldLevel.defaultOn` | **`true`**（本仓库四份配置均开启） | 打开向导时「同时导出字段明细」开关的**默认状态**：`true` 默认已勾选（导出时带上字段明细），`false` 默认关闭、需手动打开；用户上次的开关选择存于 localStorage，优先于本项（`fieldLevel.enabled: false` 时无条件为关） |
| `fieldLevel.columns.<key>` | 见下 | 字段级列开关，`false` = 不提供该列；**TradeId / 报告渠道两列总是附带** |
| `fieldLevel.defaultColumns` | — | **已废弃**，改用 `requiredColumns` |
| `fieldLevel.requiredColumns` | `["fieldName","eo","ao","result"]` | 固定勾选、**不可取消**的明细列（向导里置灰）；其余列（未转换值）由用户自行勾选 |
| `limits.warnSheets` | `50` | Excel sheet 数超过该值时**提示改用 CSV**（只提示，不拦） |
| `limits.maxSheets` | `500` | Excel sheet 数硬上限，超过时**禁止导出**（Excel 侧表现不可接受） |
| `limits.maxRequestBytes` | `67108864` | `/api/export` 请求体上限（64 MB），超过返回 413。**只对导出生效**：其它写接口（`/api/ignore`、`/api/favorites`、`/api/batch`…）仍走通用的 256 KB 上限 |

item 级列键（默认导出顺序即定义顺序，可在向导里拖拽调整）：`tradeId` / `counterpartyTradeId` / `platformOriTradeId` / `platform` / `productCategory`（产品类）/ `product` /
`reportChannel` / `sourceChannel` / `result` / `fieldTotal` / `fieldPassed` / `fieldFailed` /
`passRate` / `uncomparedCount`（默认 `false`）。
错误消息数 / 警告消息数已从 item 级列里**彻底移除**（详情仍可在界面与字段明细里看）。
默认只勾选固定三列 + 统计四列（见 `defaultItemColumns`），其余（对手方 / 平台 Item Id / 平台 / 产品类 / 产品 / 来源渠道 / 未比较数）不勾选但仍可选。

字段级列键（默认顺序即定义顺序，可在向导里拖拽调整）：`tradeId`（**恒携带，默认第一列**，方便与 item 级结果 / 未来数据做关联）/ `reportChannel`（**恒携带**）/ `sourceChannel`（默不勾选）/ 
`fieldName` / `eo` / `ao` / `eoUnconverted` / `aoUnconverted` / `result` / `userTags`（默不勾选，仍排最后一列）——
`columns` 决定「能不能选」，`requiredColumns` 决定「哪些列固定导出、用户取消不掉」（当前为**字段名称 / 转换后的期望值 / 转换后的实际值 / 结果**四项）。
注意 `userTags`（用户标签）是**字段级**属性（来自 `reportChannelDefs[].fieldDefs[].userTag`），只在字段明细里导出，不做 item 级聚合。

要点：

- **用户的上次选择优先**：格式 / item 列 / 字段级开关与列选择 / **列顺序** 记在 localStorage（键 `reportValidationExportPrefs.v2`，按租户作用域），
  本配置只提供**默认值**；范围文本（包含 / 排除清单）刻意不记忆，字段名取舍也不记忆（每次打开全选）。「恢复」的办法是清偏好记忆。
- **配置关掉的选项本地偏好也选不中**：`formats.<fmt> = false` / `ranges.<rng> = false`（向导里不显示该项）时，本地偏好或默认值指向它都会被回退
  （优先回退到 `defaultFormat` / `defaultRange`，再回退到任一可用项）；`itemFields` / `fieldLevel.columns` 关掉的列同理（`fieldLevel.enabled = false` 时整块隐藏且开关强制为关）。
  多批次导出的「导出选项」与单批次导出向导共用这一份 `dataExport` 默认值与显隐，仅额外固定追加「批次」列、`filtered` 范围映射为「全部选中批次」。
- **导出目录的额外限制**（`checkExportDirPolicy()`，预览里实时校验并把【开始导出】置灰，服务端 `POST /api/export` 再拦一道 400）：
  ① 不能是**驱动器根目录**（`C:\`、`/`，`code: root`）；② 不能是**系统目录**（Windows：`%SystemRoot%` / `Program Files( x86)` / `ProgramData`；\*nix：`/etc` / `/usr` / `/bin` / `/var` …，`code: system`）；③ 必须是**空目录**（`code: notEmpty`）——
  默认导出根（`output.dir` 解析出的目录）豁免第③条，否则多次导出到同一默认目录会被拦。
- **路径安全**：`output.dir` 与文件名都做白名单校验——拒绝 `..`、绝对路径（除非 `allowAbsolutePath`）、
  控制字符与 `<>:"|?*`，长度上限 120；不合法时直接 4xx，不做「静默改写」。
- **预览页可临时改导出目录**：第二步左下角的「自定义导出目录」会作为 `dir` 字段随 `POST /api/export` 发送，
  服务端走 `resolveExportDir(dir)`：**相对路径**解析为导出根下的子目录（`..` 越界仍拒绝）；**绝对路径**在 `allowAbsolutePath: true` 时
  直接使用（目录不存在会自动创建），为 `false` 时 403。输入框留空则用 `output.dir` / 默认 `exports`。
  目录不记入本地偏好（每次向导默认回到默认目录）。绝对路径导出后「在资源管理器中打开」可用——
  `/api/reveal` 的白名单除批次根 / 导出根外，还会加入**本次进程里真实写过的目录**（`RECENT_EXPORT_DIRS`，上限 20 个）。
  预览里的绝对路径来自只读接口 `GET /api/export/dir[?dir=<子目录>]`（返回 `root` / `dir` / `valid` / `reason` / `allowAbsolutePath`），
  路径过长时界面自动换行。
- **产物**：Excel 为单个 `<baseName>.xlsx`；CSV 为目录 `<baseName>/`，内含 `items.csv` 与 `fields_<itemId>.csv`（UTF-8 BOM + CRLF，Excel 直接可读）。
- **不导出`说明`列**：字段级明细只给可比对内容（渠道 / 来源渠道 / 用户标签 / 字段 / EO / AO / 未转换值 / 结果）。
- **字段级可选「哪些字段」**：候选字段名取自数据里的 `reportChannelDefs[].fieldDefs[].name`，
  默认全部导出；左侧「待选字段」只列没选的字段（点一下即加入并从左边消失），右侧移除即不导该字段，未选任何字段时按「全部」处理。
- **明细列用复选框**：`TradeId` / 报告渠道 恒携带；`字段名称` / `期望值` / `实际值` / `结果` 置灰不可取消（= `requiredColumns`）；
  `来源渠道` / `用户标签` / `未转换的期望值` / `未转换的实际值` 默不勾选，可按需勾上。
- **列顺序可拖拽**：Item 级列 chip 与明细列复选框都支持拖动重排，**导出产物（表头 / 明细列 / CSV 列）按调整后的顺序输出**；
  顺序记在偏好里，配置后来新增的列会自动补到末尾（不会因为旧顺序而丢列）。
- **字段列表高度可拖拽**：字段级卡片的下边框是拖动手柄，按住上下拖动同时改变「待选 / 已选」两个列表的可见高度
  （90–380px，双击手柄复位到 150px），高度按 `pickH` 记在偏好里。
- **切换导出范围时底部自动对齐**：左栏内容变高（如「指定包含 / 指定排除」多出 id 面板）时，右栏字段级卡片会
  自动补高（`pickFit`，上限 900px）把卡片底部对到左栏底部；补高不持久化，只在切换范围 / 打开向导 / 开关字段级 / 回到第一步时重算（只调高，不压缩用户设定的高度）。
- 该块省略时全部用上表默认值；四个配置文件目前都显式写入同一份默认值。

## 12. `multiBatch`

「多批次」（合并统计 / 合并导出）的默认值与上限。入口有两个（**与单批次健康总览 / 数据导出相互独立**）：
批次面板工具栏（与「重新扫描」同一行）与折叠 dock 栏（★ 收藏夹按钮下方）；两个能力共用同一套「多批次选择器 + 设置 + 预检」，
工作台是一个面板两个选项卡（统计 / 导出），每个选项卡自带预检结果 + 「预检」与「开始统计 / 开始导出」两个按钮。
已选批次集合与选项（允许跨环境 / 重复策略）**不缓存**：每次打开工作台都是空选择 + 本配置的默认值（不写 localStorage；
旧版本遗留的 `reportValidationMultiBatchPrefs.v1` 会在打开时删掉）。本配置提供的是**默认值**与**硬上限**；
统计维度不在这里，而是读「统计选项」（见 `healthOptions`）。

| 键 | 默认值 | 说明 |
|---|---|---|
| `allowCrossEnvDefault` | `false` | 「允许跨环境批次」的默认勾选状态。未勾选时，选中批次的 `reportEnv` 必须全部一致，否则预检阻断；`reportEnv` 缺失的批次视为一种错误（`batchNoEnv`，阻断） |
| `duplicateStrategyDefault` | `"none"` | 重复 Item 处理策略默认值：`none`（两个复选框都不勾，默认）/ `newest`（批次生成时间晚优先）/ `oldest`（早优先） |
| `limits.maxBatches` | `20` | 最多可选批次数；超过则预检阻断 |
| `limits.maxItems` | `5000` | 合并（去重）后 item 总数上限；超过则预检阻断 |
| `cacheBatches` | `3` | 多批次数据集缓存上限：总保留数 = max(选中批次数, `cacheBatches`)，选中集合之外的旧数据集按最久未用淘汰 |

要点：

- **只能选版本兼容且未删除的批次**：选择器的候选列表排除了 `deleted: true` 与 `formatVersion ∉ compatibleApiVersions` 的批次；
  若索引重扫后已选批次变成已删除 / 不兼容 / 不存在，预检会逐项阻断并说明。
- **多个兼容版本共存**：只作**警告**（`mixedVersions`）不阻断；`itemFilesUnloaded`（多文件批次个别 item 文件未加载）**阻断**；
  `ignoreConfigMissing`（批次忽略配置加载失败）只警告。
- **重复 Item 判定键随统计维度变化**：`按 Item Id 统计` = 按 `tradeId`；`按 Item Id(平台) 统计` = 按 `platformOriTradeId`
  （缺失时回退 `tradeId`）。判重只跨批次；同批次内重复仍按数据错误阻断。
- **预检（`multiBatchPrecheck`）**：统计 / 导出前必须先过预检；存在 `block` 项时按钮不可继续，逐项列出原因。
  两个选项卡的预检结果互相独立；改选择 / 改设置 / 改统计选项会把两个都作废（必须重新预检）。
  **预检未完成 / 未通过前，该选项卡的「选项」与「开始」按钮置灰**（统计选项 / 开始统计 看统计预检，导出选项 / 开始导出 看导出预检），只有「预检」可点。
- **导出选项提前**：「导出选项」打开导出向导的「导出选项」步骤；「开始导出」不再走选项步骤，直接进「导出预览」（`EXPORT_START_STEP = 2`，仍可点「上一步」回去改）。
- **多批次统计**：不另起一套统计界面 —— 直接复用**健康总览**窗口（统计作用域 = 合并去重后的 item 集合，忽略配置按批次下发）：
  摘要卡 / 图表 / 错误·警告分布都在，统计项显隐完全沿用健康总览的「配置（`healthOptions` / `features.healthDist`）+ 统计选项」控制逻辑；
  多批次不提供两个 Item 明细列表。
- **统计维度读自「统计选项」**：与健康总览同一个设置窗口（多批次口径下只有「按 Item Id 统计」「按 Item Id(平台) 统计」，
  不显示「按字段统计」单选与两个 Item 明细列表勾选）；导出按 `tradeId` 判重。
- **多批次导出**：复用导出向导（格式 / 列 / 预览 / 落盘），但范围没有「侧栏筛选结果」，`batch` 范围文案为「全部选中批次」；
  item 级与字段级各多一列「批次」（固定必选）；字段明细 sheet / CSV 文件名 = `<批次名>_<tradeId>`；
  `baseName` = `validation_export_multi<N>_<stamp>`。单批次导出列清单（14 / 10 列）与行为完全不变。
  多批次的**字段明细不做字段名筛选**：导出选项里去掉待选 / 已选双栏（只保留明细列复选框 + 一行说明），
  固定导出全部字段——不同批次的报告字段可能完全不同（如不同产品），导出时逐 item 按它自己的实际字段（`flatFields`）读。
- 该块省略时全部用上表默认值；四份配置均显式写入同一份默认值。
