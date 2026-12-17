# 多批次合并统计 与 多批次数据导出 — 规划

> 范围：在**不改动**单批次统计（健康总览）与单批次导出（数据导出向导）现有行为的前提下，
> 新增两个**独立入口**的功能，并让它们**共用**同一套「多批次选择 + 设置 + 预检」能力：
>
> 1. **多批次统计**：把多个批次的 item 合并到同一份统计里（只支持「按 Item Id 统计」与「按 Item Id(平台) 统计」两个维度）；
> 2. **多批次导出**：把多个批次的 item 合并导出为 xlsx / csv（复用现有导出向导的选项、列配置与落盘流程）。

---

## 1. 目标与边界

| 项 | 结论 |
|---|---|
| 单批次健康总览 | **不变**：仍在顶栏「健康总览」进入，统计口径、筛选、布局全部保持现状 |
| 单批次数据导出 | **不变**：仍在顶栏「数据导出」进入，范围 / 列 / 偏好全部保持现状 |
| 多批次入口 | **独立**：批次面板工具行（「重新扫描」按钮那一行）+ 折叠 dock 栏（收藏夹 ★ 按钮下方）；与单批次入口互不影响 |
| 多批次选择器 | **独立且共用**：统计与导出共用同一个选择器（同一份已选集合与设置） |
| 支持的数据 | 仅**版本兼容**（`formatVersion ∈ compatibleApiVersions`）且**未标记删除**的批次 |
| 统计维度 | 仅 `items`（按 Item Id 统计）与 `platforms`（按 Item Id(平台) 统计）；**不提供** `fields`（按字段统计） |
| 预检 | 正式开始统计 / 导出前执行；有问题逐项提示；存在**阻断项**时不允许继续 |

术语：

- **批次集合（BatchSet）**：一次多批次操作的全部输入 = 已选批次 id 列表 + 设置（跨环境 / 重复策略）+ 预检结果 + 合并后的数据集（已去重）。
  统计与导出都只读这一个对象，保证两边口径一致。
- **批次生成时间**：取批次索引里的 `executedAt`（缺失时回退 `date`，再回退 `batchId` 字典序），用于重复 Item 的「早 / 晚优先」判定与批次排序。

---

## 2. 入口与流程

### 2.1 两个入口

| 入口 | 位置 | 说明 |
|---|---|---|
| 批次面板工具行 | `.bp-toggle-row` 里与「重新扫描 ⟳」同一行（建议放在刷新按钮左侧，图标 + 极简文案） | 批次面板展开时可见 |
| dock 栏 | 折叠 dock 栏（竖向）里**收藏夹 ★ 按钮下方**新增一枚按钮（如「⧉」/「叠」图标） | dock 栏常驻可见 |

两个入口打开**同一个**多批次工作台（modal）。`features.multiBatch`（或 `features.multiBatchStats` / `features.multiBatchExport`）可分别关掉统计 / 导出能力（见 §7）。

### 2.2 工作台流程（单个 modal，分为四大区）

```
┌ 多批次 ─────────────────────────────────────────────┐
│ [1] 批次选择器（左/上）        [2] 已选批次（右/下）  │
│  搜索 / 日期 / 环境 / 标签      已选 chips（可移除）   │
│  （复用批次列表面板的筛选）      数量 / 清空           │
├──────────────────────────────────────────────────────┤
│ [3] 设置：允许跨环境批次 □                             │
│          重复 Item：晚优先 □ / 早优先 □                │
├──────────────────────────────────────────────────────┤
│ [4] 预检结果（逐项）：红=阻断 / 黄=警告 / 蓝=说明       │
├──────────────────────────────────────────────────────┤
│ 底部：[重新预检]        [开始统计]  [开始导出]          │
└──────────────────────────────────────────────────────┘
```

- 选择变化 / 设置变化 → 自动重跑预检（防抖）；也可手动「重新预检」。
- 「开始统计」「开始导出」在存在阻断项时置灰，并在按钮旁提示原因。
- 统计完成后进入统计视图（复用健康总览渲染，见 §5）；导出按现有导出向导的步骤继续（见 §6）。

---

## 3. 多批次选择器

**独立实现，但复用批次列表面板已有的检索/筛选能力**（同样的字段与交互，不重复造）：

| 能力 | 来源 | 说明 |
|---|---|---|
| 搜索 | 批次面板的 `batchName` / `desc` / `cmd` 搜索（可折叠区） | 复用同一套匹配函数 |
| 日期 | `batch.date` | 复用 |
| 环境 | `batch.reportEnv` 下拉 | 复用 |
| 标签 | `batchTagFacets` + 多选浮层（「任一 / 全部」模式 + 标签搜索） | 复用同一套组件与状态 |
| 排序 | 批次时间升/降 | 复用 |
| 范围过滤 | 只列**版本兼容且未删除**的批次（已删除 / 不兼容的不出现、不可添加） | 选择器特有 |

- 列表每行：批次名、时间、环境、item 数、标签、是否已选（复选框 / 点击整行切换）。
- 「添加当前筛选结果」「清空已选」两个快捷动作（可选，默认提供「清空已选」）。
- 已选集合以 chips 展示（按批次时间排序），可单个移除；已选 0 个时底部按钮置灰并提示「请至少选择 2 个批次」。
- 若索引重扫后某个已选批次消失 / 变 deleted / 变不兼容 → 该 chip 标红并在预检里作为阻断项提示（提供一次点击移除）。

---

## 4. 多批次设置

| 设置 | 键（`multiBatch.options`） | 默认 | 行为 |
|---|---|---|---|
| 统计维度 | `dimension` | `items` | `items` = 按 Item Id 统计（重复判定键 = `tradeId`）；`platforms` = 按 Item Id(平台) 统计（重复判定键 = `platformOriTradeId`）。**切换维度会改变重复判定键 → 自动重跑预检** |
| 允许跨环境批次 | `allowCrossEnv` | `false` | 未勾选时，选中的批次 `reportEnv` 必须全部一致，否则预检阻断；**`reportEnv` 缺失的批次视为一种错误（阻断）** |
| 重复 Item：批次生成时间晚优先 | `dupStrategy = 'newest'` | 未勾选 | 同一判定键出现在多个批次时，保留 `executedAt` 最晚的批次里的那条 item |
| 重复 Item：批次生成时间早优先 | `dupStrategy = 'oldest'` | 未勾选 | 同上，保留最早的批次 |

- 两个重复策略是**互斥**的（复选外观 / 单选语义：勾一个自动取消另一个；都可不勾）。
- 默认**都不勾选**；预检检测到重复 Item 且都未勾选 → 阻断，并提示「必须勾选其一才能继续」。
- 策略勾了但没有重复 Item → 预检给一条说明（不阻断）。
- ~~设置值与已选批次集合记入 localStorage（键 `reportValidationMultiBatchPrefs.v1`）~~ → **第 9 轮改为不缓存**：
  每次打开工作台都是空选择 + `config.multiBatch` 的默认值（不读写 localStorage，打开时顺手删旧键）。

---

## 5. 预检（统计 / 导出前的唯一门槛）

预检在**纯函数**里完成（`public/core.js`，便于单测），返回一组 `finding`：

```js
{ code: 'crossEnv', level: 'block', params: { envs: ['A','B'] }, batchIds: ['b1','b2'] }
```

- `level: 'block'`（红，阻断：按钮置灰）/ `'warn'`（黄，提示但可继续）/ `'info'`（蓝，说明）。
- UI 按 `code` 取 i18n 文案 + `params` 渲染为**逐项列表**（每条一行，带对应的批次名 / item id 摘要，最多列 3 个 + 「等 N 个」）。

### 5.1 检查项清单

| # | code | 级别 | 触发条件 |
|---|---|---|---|
| 1 | `noSelection` | block | 已选 < 2 个批次（多批次合并至少要 2 个） |
| 2 | `tooManyBatches` | block | 已选批次数 > `multiBatch.limits.maxBatches` |
| 3 | `tooManyItems` | block | 合并后 item 总数 > `multiBatch.limits.maxItems` |
| 4 | `batchMissing` | block | 已选批次在最新索引里找不到（索引被重扫 / 删除） |
| 5 | `batchDeleted` | block | 已选批次标记 `deleted: true` |
| 6 | `batchIncompat` | block | 已选批次 `formatVersion` 不在 `compatibleApiVersions` |
| 6b | `batchNoEnv` | block | 已选批次缺少 `reportEnv`（**视为一种错误**，阻断） |
| 7 | `mixedVersions` | warn（**不阻断**） | 选中集合里存在 **≥2 个不同的兼容版本**（列出每版本及其批次数） |
| 8 | `crossEnv` | block | `reportEnv` 不一致且未勾选「允许跨环境批次」（按环境分组列出） |
| 9 | `crossEnvAllowed` | info | 已勾选跨环境且确实跨了（列出环境） |
| 10 | `dupItems` | block | 存在跨批次的重复判定键（见 §5.2，按当前统计维度）且两个重复策略都未勾选 |
| 11 | `dupResolved` | info | 已按策略去重（「已按『晚优先』移除 N 条重复 Item（涉及 M 个批次）」）；勾了策略但没有重复时 `dupStrategyIdle` info |
| 12 | `batchLoadFailed` | block | 某个批次的数据文件加载失败（404 / JSON 非法 / 结构无效）— 每条带「重试」动作 |
| 13 | `itemFilesUnloaded` | **block**（已确认） | 多文件批次里个别 item 文件加载失败（`unloaded > 0`）—— 统计会少算，直接阻断；带「重试」动作 |
| 14 | `dataErrors` | block | 沿用现有统计前校验：缺 `tradeId` / 渠道名解析不出 / 消息渠道引用错误 / **同批次内**重复 `tradeId` / 平台 Item Id 属性冲突（按批次分别列出；平台冲突仅在 `platforms` 维度阻断） |
| 15 | `platformPidAcrossBatches` | info | 跨批次出现相同 `platformOriTradeId`（`items` 维度下：说明：不合并分组，各批次分别统计） |
| 16 | `skippedItems` | info | 选中批次里存在未比较 Item（汇总个数，不阻断） |
| 17 | `ignoreConfigMissing` | warn（**不阻断**） | 某批次的忽略配置加载失败（按 fallback 处理） |
| 18 | `noItems` | block | 合并（去重后）没有任何 item 可供统计 |

> 去重（`dupItems` / `dupResolved`）在预检阶段完成并缓存进 BatchSet（`effectiveItems`），
> 统计与导出**共用这一份**去重结果，不允许各自再算一遍。

### 5.2 重复 Item 判定规则（确定性）

- 判定键**随统计维度变化**（已确认）：
  - `按 Item Id 统计`（`items`）→ 按 **Trade Id**（`tradeId`）判定；
  - `按 Item Id(平台) 统计`（`platforms`）→ 按 **平台 Trade Id**（`platformOriTradeId`）判定；没有平台 Trade Id 的 item 回退用自己的 `tradeId`（与现有「自成一组」口径一致）。
- 同批次的重复仍属于数据错误（`dataErrors`），不属于「重复 Item 策略」处理范围。
- 「批次生成时间」取 `batch.executedAt`；缺失回退 `batch.date`；仍缺失按 `batchId` 字典序。
- 并列（时间完全相同）时：晚优先 = `batchId` 字典序较大者；早优先 = 较小者；并在预检里标注「时间相同，按批次 id 判定」。
- 去重是**整条 item 丢弃**（不是字段级合并），统计与导出共用同一结果。

---

## 6. 多批次统计

- 复用健康总览的**渲染层**（卡片 / 图表 / 分布表 / 两张明细表 / 排序 / 分页 / 搜索），
  但统计方式**只保留两项**：`按 Item Id 统计`（`items`）与 `按 Item Id(平台) 统计`（`platforms`）；
  「按 fields 统计」不出现在多批次统计里。
- 统计在 Worker 里进行（复用 `computeHealthPure` / `healthGroupsPure` / `mergeHealthResults`；它们与 `healthItemKey` / `healthGroupKey` 已支持 `__batchId`）；
  忽略配置按批次传入（`ignoreConfigFor({ byBatch, fallback })` 已预留）。
- 合并后的每个 item 打 `__batchId`（以及多文件模式懒加载用的 `__batchBaseUrl`）。
- **批次可见性**：两张明细表新增「批次」列（批次名 + 日期，可排序）；相同 `tradeId` 在不同批次不再报重复（键含批次）。
- 顶部提示条：复用现有提示条样式，增加「多批次：已选 N 个批次 / M 个 item」「已按『晚优先』去除 K 条重复 Item」等说明。
- 进度：加载阶段显示「批次 i/N · item 文件 n/m」，统计阶段复用现有进度遮罩与百分比。
- 统计结果可一键「导出当前结果集」→ 带当前已选批次与设置进入多批次导出（§6 之外的可选联动，见 §8 阶段 P4）。

### 平台分组口径

- `按 Item Id(平台) 统计` 的分组键仍是 `(批次, platformOriTradeId)`（跨批次不合并同一平台 Item Id 的组）；
  跨批次同平台 Item Id 在预检里以 `info` 说明。
- 同一批次内的平台 Item Id 属性冲突仍按现有规则阻断（`dataErrors`）。

---

## 7. 多批次导出

- 与多批次统计共用同一 BatchSet（同一份去重后的 item 集合），**先过同一套预检**。
- 复用现有导出向导的：格式（xlsx / csv）、列开关、列顺序拖拽、「指定包含 / 指定排除」、预览（行数 / sheet 数 / 体积）、落盘流程（`POST /api/export` + `lib/export-writer.js` 不改）。
- 新增 / 变化：

| 项 | 说明 |
|---|---|
| 范围 | 全部选中批次 / 指定包含 / 指定排除（**没有**「侧栏筛选结果」——侧栏是单批次上下文） |
| 新 item 级列 | `批次`（批次名，可选附日期）；多批次时**默认勾选**并进 `requiredItemColumns`（在合并结果里没有它无法区分来源） |
| 明细列 | 字段级明细同样带 `批次`（xlsx 靠 sheet 名区分，CSV 文件名带批次前缀） |
| sheet / 文件名 | `<批次名>_<itemId>`（走 `exportSheetName()` 清洗 + 撞名 `-2` 后缀）；CSV：`fields_<批次名>_<itemId>.csv` |
| baseName | 单批次行为不变；多批次：`validation_export_multi<N>_<stamp>` |
| 上限 | sheet 数 = 1 + 去重后 item 数（仅当开了字段级）；超过 `warnSheets` 提示、超过 `maxSheets` 阻断（可关字段级或改 csv）；`maxRequestBytes` 同理，预览里实时显示 |
| 偏好 | `reportValidationExportPrefs.v3`（新增批次列与顺序） |
| 多文件模式 | 导出前按批次 `ensureAllLoaded`（复用现有进度上报方式，改为「批次 i/N」） |

---

## 8. 数据层与实现落点

| 模块 / 点 | 内容 |
|---|---|
| `public/core.js`（纯函数） | `multiBatchPrecheck(input)`、`dedupeBatchItems(items, strategy)`、`mergeBatchDatasets(datasets, opts)`；全部可在 `node --test` 里覆盖 |
| `public/app.js` — `MULTI_BATCH` 状态 | `{ selectedIds, options, datasets: Map<batchId, dataset>, precheck, effective }` |
| 数据集缓存 | 按 `batchId` 缓存（LRU，默认 3，可配 `multiBatch.cacheBatches`）；索引重扫 / 批次删除 / 忽略配置变更时失效 |
| 批次加载 | `loadBatchDatasetForMulti(batch)`：复用 `normalizeLoaded`，**按批次**保留 `dataFileUrl` / `registries` / `ignoreConfig`（现有全局 `DATA_FILE_URL` / `DATA_REGISTRIES` / `IGNORE_CONFIG` 是单批次假设，不能直接复用） |
| item 文件懒加载 | `loadItemFile()` 改为优先用 `item.__batchBaseUrl`（回退 `DATA_FILE_URL`）；统计 / 导出前按选定策略**全量加载**（用户已选：全量加载）并上报进度 |
| 视图复用 | 把健康总览的渲染层参数化（传入结果对象与"作用域上下文"）：单批次健康总览与多批次统计共用；健康总览现行为逐字不变（回归测试） |
| 导出复用 | 现有导出向导的 state / 行生成函数参数化数据源：单批次用 `DATA.items`，多批次用 `BatchSet.effective.items` |
| Worker | 复用现有 `worker.js` 的 `health` 调用；多批次把合并后 items + `{ byBatch, fallback }` 忽略配置下发；`HEALTH_SENT` 的签名改为 BatchSet 签名（批次 id 排序 + 版本 + 策略） |
| 服务端 | **不需要改** `/api/export`（行与列仍由前端算好）；`/api/export/dir` 复用；`/api/reveal` 复用 |

---

## 9. 配置与文案

新增配置块（`config*.json`，带默认值、可选）：

```jsonc
"features": {
  "multiBatchStats": true,     // 多批次统计
  "multiBatchExport": true     // 多批次导出
},
"multiBatch": {
  "allowCrossEnvDefault": false,
  "duplicateStrategyDefault": "none",   // none | newest | oldest
  "limits": { "maxBatches": 20, "maxItems": 5000 },
  "cacheBatches": 3
}
```

- 全部文案进 `public/i18n.json`（站点字典，三语）；新增键需过死键 / 1:1 测试。
- 新增配置项写进 `docs/CONFIG.md`、`docs/README.md`；`config.json` / `-dev` / `-test` / `-prod` 同步。

---

## 10. 分期与验收

| 期 | 内容 | 验收 |
|---|---|---|
| **P1** | `core.js` 纯函数：`mergeBatchDatasets` / `dedupeBatchItems` / `multiBatchPrecheck`（含全部检查项） | 单测逐规则覆盖（每条 finding 的 code / level / params）；去重确定性（并列时间） |
| **P2** | 入口（批次面板工具行 + dock ★ 下方）、选择器 modal（复用批次面板搜索 / 日期 / 环境 / 标签筛选）、已选集合与设置、预检结果渲染 | 浏览器：不兼容 / 已删除批次不可选；未允许跨环境时阻断、勾选后通过；重复 Item 未选策略时阻断、勾选后通过并显示去重计数；多兼容版本提示 |
| **P3** | 多批次统计视图：合并数据集 + Worker 统计 + 复用健康总览渲染（只 items / platforms）+ 批次列 + 进度 | 浏览器：单文件批次 ×2、多文件批次 + 单文件批次混选；与单批次健康总览结果对照可解释（同一批次单独统计的数字与合并后单批次子集一致） |
| **P4** | 多批次导出：范围 / 批次列 / sheet 与文件命名 / 上限 / 偏好 v3 / 进度 | 产物断言（xlsx sheet 名与列头、CSV 文件名与列头）+ 浏览器（xlsx 与 csv 各一遍） |
| **P5** | 文档（CONFIG / README / 本计划转正）、配置四份同步、清理 | 全量单测 + 浏览器基线（单批次健康总览 / 导出行为无变化） |

全量回归门：`cd exapp\viewer_frontend\src && node --test`。

---

## 11. 建议补充的细节（第 9 点）

1. **BatchSet 作为单一事实来源**：选择器、预检、统计、导出都只读写它；去重只做一次。
2. **批次排序与确定性**：统一按 `executedAt` 升序（同值按 `batchId`），界面、去重、明细默认顺序都用同一顺序。
3. **批次列在明细里可排序 / 可搜索**：合并后同名 item 必须一眼看出属于哪个批次。
4. **失败批次可重试**：预检的 `batchLoadFailed` 项带「重试」；只重试失败批次，不重下已成功批次。
5. **缓存失效**：索引重扫、编辑批次、删除批次、忽略配置变更 → 丢弃对应批次的缓存并自动重跑预检。
6. **取消与中断**：加载 / 统计中可取消（丢弃本轮进度，回到选择器），已加载批次保留在 LRU 缓存里。
7. **空状态**：选中 0 / 1 个批次、批次 0 item、所有 item 都被去重掉 → 明确文案，不出现空白弹窗。
8. **单批次退化**：多批次工作台选 1 个批次时提示「至少 2 个」（不偷偷走单批次路径，避免两套行为混淆）。
9. **持久化**：已选集合 + 设置存 localStorage（按租户），索引变化导致失效时自动剔除并提示。
10. **深链接（可选，P4 之后）**：`#multi=b1,b2&mbmode=items&...` 便于分享 / 刷新恢复。
11. **测试数据**：现有样例里已有 `formatVersion: 1`（不兼容）与 `deleted: true` 批次，可直接用于预检验证。
12. **性能**：多批次全量加载 item 文件可能很大；进度按「批次 i/N · item 文件 n/m」；统计下发 Worker 的 items 体量增大，注意缓存签名（BatchSet 签名）避免重复发送。

---

## 12. 已确认（2026-12-16）

1. **多兼容版本的提示**：仅作为**黄色警告**逐项列出，不阻断。
2. **警告类的阻断规则**：`mixedVersions` 不阻断；`itemFilesUnloaded` **阻断**；`ignoreConfigMissing` 不阻断。
3. **重复 Item 判定**：按统计维度判定 —— `按 Item Id 统计` 按 **Trade Id**（`tradeId`）；`按 Item Id(平台) 统计` 按 **平台 Trade Id**（`platformOriTradeId`）。
4. **`reportEnv` 缺失**：视为**一种错误**（预检阻断，`batchNoEnv`）。

---

## 13. 实施记录（P1–P5 已完成）

| 期 | 交付 | 位置 |
|---|---|---|
| P1 | 纯函数：`sortBatchesForMultiBatch` / `multiBatchDupKey` / `mergeBatchDatasets` / `multiBatchPrecheck`（17+ 条规则） | `public/core.js`；单测 `test/multi-batch-core.test.js`（23 条） |
| P2 | 入口（批次面板工具行 + dock ★ 下方）、多批次工作台（选择器复用批次的搜索/日期/环境/标签筛选、已选集合、设置、预检结果）、持久化 `reportValidationMultiBatchPrefs.v1`（第 9 轮已改为**不缓存**，见 §15） | `public/app.js`、`public/index.html`（`.mb-*` 样式）、`public/i18n.json` |
| P3 | 多批次统计（只 items / platforms 两维度）：卡片 + 可搜索明细表（带「批次」列） | `public/app.js`（`openMultiBatchStats` / `paintMultiStats`） |
| P4 | 多批次导出：`EXPORT_SCOPE` 作用于现有导出向导；「批次」列（固定必选）、`<批次名>_<tradeId>` sheet 文件名、`validation_export_multi<N>_<stamp>`、无「侧栏筛选结果」范围 | `public/app.js`（导出段落） |
| P5 | 配置四份 + schema（`features.multiBatchStats/Export`、`multiBatch` 块）、文案三语、文档（CONFIG §12 / README）、UI 回归测试 | `config*.json`、`public/config.schema.json`、`docs/*`、`test/multi-batch-ui.test.js`（10 条） |

与最初草案的差异（实现时做的取舍）：

- **统计视图是独立弹窗**（不复用健康总览的图表 / 分布页签）：需求 5 只要「按 Item Id」「按 Item Id(平台)」两个维度，
  因此复用 core 的计算（`computeHealthChunked` / `healthGroupsPure`）与健康总览的卡片样式（`.health-grid` / `.health-card`），
  不再把健康总览的 fields 维度、图表、分布表带进来。
- **统计维度是设置项**（不是事后切换的独立开关）：重复 Item 判定键随维度变化，维度必须在预检前确定；统计结果里的两个维度页签只做查看切换。
- **多文件批次的 stub 不做 hydrate**：`hydrateItem` 会把 `channels` 补成 `[]`，那样预检的 `itemFilesUnloaded`（靠 `channels` 不是数组判定）会失效；stub 保持原样直到 item 文件加载成功。
- 预检的加载检查（`batchLoadFailed` / `batchNotLoaded` / `itemFilesUnloaded`）只针对「未删除且版本兼容」的批次（其余已单独阻断，不再重复报未加载）。

---

## 14. 交互细化（第 7 轮反馈，已完成）

| # | 反馈 | 实现 |
|---|---|---|
| 1 | 多批次入口图标像复制按钮，需重新设计并加颜色强调 | 内联 SVG「三层叠放卡片」（`MULTI_ICON_SVG`：实心顶面 + 两层描边，`currentColor`；**第 13 行又改成了「统计/导出分半」图标**）；入口按钮加 `is-multi`，CSS 用 `--accent` / `--accent-bg` 强调（hover 反色） |
| 2 | 一个面板三个按钮 → 一个面板两个选项卡，每个选项卡 = 预检 + 开始 | 面板新增 `#mbTabs` / `#mbPanes`：`统计` 与 `导出` 两个选项卡（功能开关关掉的那个不出现）；每个选项卡自带预检结果区（`#mbPreStats` / `#mbPreExport`）、`预检` 按钮与 `开始统计 / 开始导出`；`MULTI_PRECHECK = { stats, export }` 各自独立，改选择 / 设置 / 统计选项一起作废；预检被阻断时对应的「开始」置灰 |
| 3 | 统计选项卡新增统计选项，复用健康总览的（去掉按字段统计）；移除维度单选 | `multiSettingsHTML` 去掉 `name="mbDim"` 单选；统计选项卡提供「统计选项」按钮 → `openHealthOptions('multi')`（同一个设置窗口）；多批次口径下 `healthOptsFormHTML` 不渲染 `fields` 单选与 `items`/`itemsPlatform` 勾选（`healthFormMulti()`），布局下限 / 计数同步不计它们；维度改读 `HEALTH_OPTS.mode`（`multiStatsDimension()`：`fields` → `items`），单批次口径由 `multiSoloMode()` 保护 |
| 4 | 标签显示改「或」「与」，并可一键清除已选标签 | `multiBatchTagAny/All` 文案改为 或 / 与（zh-HK 或 / 與、en OR / AND）并加 `title` 说明；标签面板新增 `[data-mb-tagclear]`（无已选时置灰），点击清空已选标签并把模式复位为「或」 |
| 5 | 按日期搜索 → 日期范围（可选相同日期） | `MULTI_PICKER.dateFrom / dateTo` + `#mbDateFrom / #mbDateTo`；两边都填时自动归一成 `[min, max]`，起止相同 = 只要那一天，只填一侧 = 开区间 |
| 6 | 左右列表按主界面批次列表的布局与卡片样式 | 新增 `multiCardHTML(b, opts)`：`.batch-item.mb-card-item` + `.bi-top/.bi-name/.bi-time/.bi-desc/.bi-badges`，复用 `batchBadgesHTML`；左侧卡片带勾选框、右侧卡片带 ✕ 移除；删除旧 `.mb-item` / `.mb-sel-item` 样式 |
| 7 | 统计结果要包含健康总览现有各统计项（明细列表除外），显隐与健康总览一致 | `openMultiBatchStats()` 改为 `multiEnterHealthScope(multiMergedScope(r))` + `openHealthOverview()`；删除自绘的 `modal-multi-stats` / `paintMultiStats` / `rowTable`。作用域钩子 `healthScopeItems/Skipped/Sig/Ignore` 读 `MULTI_SCOPE`（`typeof` 守门，便于单测单独求值）；进入作用域时把「有效统计选项」临时装进 `HEALTH_OPTS`（只 items / platforms，且 `items:false, itemsPlatform:false`），退出时用 `multiSoloMode()` 恢复单批次选项；`saveHealthOpts()` 落盘用单批次口径，避免把明细开关关掉写进偏好；`healthChannelFacets()` 改为「声明表顺序 + 数据里多出来的渠道」，跨批次渠道不同也不漏渠道；多批次作用域下不再触发单批次的 `ensureAllLoaded()`；未比较 Item 提示在多批次作用域换用 `mbSkippedItems` 措辞；关窗 / 跳详情 / Esc（`closeModal`）都退出作用域 |

测试：`test/multi-batch-ui.test.js` 扩到 11 条（入口图标与配色 / 日期范围 / 标签或与与清除 / 卡片列表 / 两选项卡 / 统计选项复用 / 健康总览作用域 / 导出作用域 / 文案），
并同步更新 `health-multibatch-prep` / `health-compute-plan` / `health-filters` / `health-progress` / `health-accuracy` / `health-platform-mode` 里与「忽略配置走作用域」「未比较提示措辞」相关的断言。

---

## 15. 按钮与布局细化（第 8 轮反馈，已完成）

| # | 反馈 | 实现 |
|---|---|---|
| 1 | 统计选项卡：把【统计选项】放到【开始统计】左边 | 统计选项卡的底部按钮行改为 `预检 → 统计选项 ⚙ → 开始统计`（原来在顶部右侧）；维度信息改为一行只读文字「统计维度：… （在「统计选项」里修改）」；去掉 `.mb-opts-btn { margin-left: auto }`（否则选项按钮会被推到行首，三按钮不再成组） |
| 2 | 导出选项卡：在【开始导出】左边新增【导出选项】，把导出选项设置提前；【开始导出】不再切到导出选项步骤 | 导出选项卡底部为 `预检 → 导出选项 ⚙ → 开始导出`；「导出选项」= `EXPORT_START_STEP = 1` 打开导出向导（停在「导出选项」步骤）；「开始导出」= `EXPORT_START_STEP = 2` 直接进「导出预览」（步骤条第 1 步标为完成，仍可「上一步」回去改）。`openExportWizard()` 仍保持无参（读完起始步骤即复位为 1，不影响单批次导出）；直接进预览时先 `buildExportPayload` 并把首次 `renderAll()` 延后到 helper（`syncDirUI` / `checkDirPolicy`）定义之后，避开 `const` 的暂时性死区 |
| 3 | 统计 / 导出预检未完成前，统计选项、开始统计、导出选项、开始导出均置灰 | `multiSyncButtons` 改为「该选项卡预检已通过才解锁」：`lock('[data-mb-stats]' / '[data-mb-hosts]', !ready('stats'))`、`lock('[data-mb-export]' / '[data-mb-expopts]', !ready('export'))`；两个选项卡互不影响；只有「预检」按钮不受门禁 |
| 4 | 设置区布局重新调整得更工整 | 设置区改成 `.mb-set-grid` 两张等宽设置卡（卡 1「跨环境」、卡 2「重复 Item 处理」），标题在上、选项在下（`.mb-set-field` / `.mb-set-title` / `.mb-set-opts`），新增文案 `multiBatchCrossEnvTitle` |
| 5 | 【统计选项】【导出选项】与【开始统计】【开始导出】同配色；【预检】另配色 | 选项按钮加 `primary`（与「开始」同一套主题色：`--accent` 实底 + 白字）；预检按钮加 `mb-pre-btn`，用靛蓝配色（`--indigo-bg` 底 + `--indigo-fg` 字与描边，悬停反色、禁用 `opacity .45`）与主题色区分 |
| 6 | 移除「只列版本兼容且未删除的批次」提示；「设置」改「选项」；跨环境选项上移到标签筛选行右侧；重复 Item 处理默认隐藏、检测到重复才显示 | 去掉 `multiBatchPickHint`（连 i18n 三语 key 一起删）；`multiBatchSettings` 文案改为 选项 / 選項 / Options；跨环境勾选框移入 `#mbList` 上方的 `.mb-filters` 行尾（`.mb-crossenv` 靠右）；「选项」卡只剩重复 Item 处理，`multiDupVisible()` 判定（已选策略，或任一选项卡预检出现 `dupItems` / `dupResolved`）→ 不满足时 `multiSettingsHTML()` 返回空串并由 `multiRefreshOptions()` 隐藏整张卡（`#mbSettingsBox.hidden`）；预检完成后也重算一次（预检完才发现重复） |
| 7 | 多批次导出：去掉「自定义导出字段」（待选 / 已选双栏），固定全部字段，按各批次实际字段导出 | `expFieldPickerHTML` 在 `EXPORT_SCOPE` 下只渲染明细列复选框 + 一行说明（`expFieldsAllNoteHTML` / 文案 `exportFieldsAllMulti`），不再渲染 `expFieldsPickHTML`；`exportChosenFieldNames` 在多批次直接返回 `[]`（空集 = 不筛字段）；字段行本来就逐 item 取 `flatFields(it)`，所以跨批次字段不同也各按自己的实际字段导；预览的字段卡在多批次改显示同一句说明（仍保留明细行计数）；单批次导出（双栏选择器）完全不变 |
| 8 | 导出说明文案去掉尾巴；统计选项的「按 Item Id(平台) 统计」加 ⚠️ 提醒 | `exportFieldsAllMulti` 改为「多批次导出：字段明细固定导出全部字段，按各批次实际字段读取。」（zh-HK / en 同步）；`healthPlatformWarnHTML()` 在平台单选项文字右侧渲染 `⚠`（`[data-ho-warn="platforms"]`，`role=button tabindex=0`），hover / 键盘聚焦 / 点击（`.on`）都展开同一条 `healthModePlatformsWarn`，图标靠对话框右侧所以浮层以右缘对齐、向左展开；点击调 `preventDefault` + `stopPropagation`，不连带选中那个单选项；健康总览与多批次统计共用同一张表单，两处都有 |
| 9 | 已选批次与选项改为不缓存 | 删除 `MULTI_PREF_KEY` / `loadMultiPrefs()` / `saveMultiPrefs()` 与全部写入点（改选 / 改设置 / 清空）；新增 `resetMultiState()`（`MULTI_SELECTED = []` + `MULTI_OPTIONS` 取 `multiBatchCfg()` 默认值 + `localStorage.removeItem` 清旧键），在 `openMultiBatchModal()` 开头调用；验证：「多批次偏好不落盘、每次打开都回默认」 |
| 10 | 多批次统计 / 导出选项的默认值与显隐，要跟健康总览 / 单批次导出读同一份配置（prod 下摘要卡应默认隐藏） | `normalizeHealthOpts` 末尾加「配置锁」：`show = false` 的项一律锁回 base（配置值），本地偏好改不动；`loadHealthOpts()` 丢弃旧偏好里的 `show`（显隐只能由配置决定），`saveHealthOpts()` 改经 `healthOptsPrefValue()` 落盘（写出的偏好不含 `show`）。多批次的统计选项窗口 / 统计结果走的就是同一份 `HEALTH_OPTS`（仅去掉 fields 口径与两条 Item 明细列表）。导出：新增 `exportAllowedFormat()` / `exportAllowedRange()`，`exportDefaultState()` 里 `format` / `range` 先过配置（被关掉的格式 / 范围回退到 `defaultFormat` / `defaultRange` → 任一可用项），单 / 多批次共用（多批次仅额外固定追「批次」列、`filtered` → `batch`）。回归：`health-options-config` 新增「配置优先」用例（prod 配置 + dev 式旧偏好 → 摘要卡 / 分布 / 隐藏过滤器均不被偏好改写），`export-config` 新增格式 / 范围回退用例，`health-options` 更新持久化断言；浏览器验证：prod 下（带一份 dev 期存下的偏好）多批次统计选项只有「统计方式 + 结果布局→图表」，统计结果无摘要卡、只有 Overall 页签；临时配置关掉 `formats.csv` + `ranges.filtered` 时，单 / 多批次导出向导都只剩 Excel、范围不含 filtered |
| 11 | 统计结果面板可拖动调整尺寸（把图表完整显示）；统计结果面板 / 导出面板只允许显式关闭 | 健康总览面板加两个抓手：右边缘 `.ho-winresize`（宽度，520–「遮罩宽 − 40」）与下边缘 `.ho-winresize-h`（高度，320–「遮罩高 − 40」），双击各自复位；尺寸按 `healthWinW` / `healthWinH` 记进主偏好（`reportValidationPrefs.v1`）。拖宽 > 1300px 加 `.ho-wide`（图表区 `auto-fit minmax(190px,1fr)`）、拖高加 `.ho-tall`（`.health-charts` / `.chart-bars` 解除限高）。关闭规则：统计结果面板只认 ✕ / ESC（`closeHo`，与 ESC 共用 `backdrop.__escClose`，统计中不关），导出面板只认 ✕ / 取消 / ESC（`closeExp`，导出中不关并清 `EXPORT_SCOPE`），**点遮罩背景一律不关**；全局 ESC 改为关**最上面那层**弹窗（叠了统计选项 / 导出时不误关下面那层）。回归：`health-peritem` 新增高度用例、`panel-close-rules` 新文件（4 条）、`health-progress` / `multi-batch-ui` 同步旧断言；浏览器验证：拖高 622 → 640（`.ho-tall`，图表区无内滚动）、重开还原尺寸、双击复位；点背景不关、ESC 只关最上层、✕ / 取消都能关 |
| 12 | 统计结果面板标题加语境后缀（`·当前批次` / `·多批次统计` / `·统计维度`）；环图第一行统一改「总数」；各图表标题加 hover 说明 | `healthWinTitle()` = `healthTitle · (healthTitleCurrentBatch | multiBatchStatsTitle) · healthStatModeLabel(HEALTH_OPTS.mode)`，标题 `<h3 id="healthWinTitle">`；`openHealthOptions` 应用后调 `refreshHealthWinTitle()`（换维度不重开窗口也能刷新）。环图 `chart-ring-meta` 第一行改为 `t('healthRingTotal')`（「总数」，三口径统一，删掉按口径换标签的 `metaLabel`）。图表 `card(key, title, body, tip)` 给 `.chart-title` 加 `title`，文案由 `healthChartTip(key)` 取六条一句话定义 + `healthChartTipMode`（补「当前统计方式：{mode}。」），CSS `.health-charts .chart-title[title] { cursor: help; }`。回归：新文件 `health-title-chart-tips`（3 条）；浏览器验证：单批次标题 = 「健康总览（跨全部 item） · 当前批次 · 按 fields 统计」、多批次 = 「… · 多批次统计 · 按 Item Id 统计」、切到平台口径后即时变「… · 按 Item Id(平台) 统计」；环图三行 = 「总数 28 / 通过 1 / 失败 27」；六张图标题均有 title 且 cursor: help |
| 13 | 多批次入口图标不够直观 → 改成「一半统计 + 一半导出」 | `MULTI_ICON_SVG` 重画（18×18，`currentColor`）：中间一条淡分隔线（`M12 4.2v15.4`，`opacity .4`）；左半三根升序圆头柱 `M4 19v-4.4M6.6 19v-7.6M9.2 19v-10.8`（`stroke-width 2`）= 统计；右半向下箭头 `M18 4.4v8.8` + 箭头 `M15.4 10.7l2.6 2.8 2.6-2.8` + 落地线 `M14.2 19h7.6` = 导出。dock 与批次面板两个入口共用同一常量（随按钮的 `is-multi` 主题色）。回归：`multi-batch-ui` 图标用例改为逐段断言（左柱 / 右箭头 / 落地线 / 分隔线）；仍不用文字（图标已能读成「统计 + 导出」） |

新增文案：`multiBatchCrossEnvTitle` / `multiBatchDimFromOpts` / `multiBatchExpOptions`（三语齐备）。

