# 数据说明（DATA SCHEMA）

数据文件位于 web 根目录（`public/`），由 `config.json` 的 `urls.data` 引用（`urls.defaultData` 可选，不配置即用同一个文件）。

- 单文件模式：一个文件包含全部 item。
- 多文件模式：一个**清单文件**（manifest）+ 每个 item 一个独立文件。

两种模式都由顶层 `"mode"` 字段标记：`"single"` 或 `"multi"`（缺省按 `"single"` 处理）。

> 多文件模式下，主数据（`urls.data`）与批次数据文件都是清单：
> 生成器（Java `validationJsonJob -m multi` 与 `node tools/generate-sample-data.js --split`）会写出清单，
> 并引用同一套 `data/items/<tradeId>.json`（批次目录则为 `<批次目录>/data/items/<tradeId>.json`）。

---

## 1. 单文件模式（`mode: "single"`）

```json
{
  "mode": "single",
  "reportEnv": "OTCXXX",
  "creationType": "sample",
  "reportChannelDefs": [ { "id": 1, "name": "HKTR", "desc": "香港交易资料储存库", "format": "xml", "fieldDefs": [ { "id": "1", "name": "tradeId", "userTag": "contextAssertion", "type": "id" } ] } ],
  "sourceChannelDefs": [ { "id": 1, "name": "来源渠道 A", "format": "csv" } ],
  "usedCtxKeyDefs": [ { "name": "hktr.ctx.default", "id": 1, "type": "builtin", "rules": ["fmd"], "def": "HKTR 默认上下文（标准报送场景）" } ],
  "skippedItems": [ { "itemId": "...", "channel": "HKTR", "channelId": 1, "source": "来源渠道 A", "sourceId": 1, "reason": "..." } ],
  "items": [ { "tradeId": "...", "ctxDtls": [ { "id": 1, "hits": "..." } ], "channels": [ { "id": 1, "files": {}, "sources": [ { "id": 1, "fields": [] } ] } ] } ]
}
```

| 顶层键 | 类型 | 说明 |
|---|---|---|
| `mode` | 字符串 | `"single"` |
| `reportEnv` | 字符串 | 运行环境标识（可选） |
| `creationType` | 字符串 | 数据来源：`"sample"`（内置样例）/ `"user"`（真实用户数据） |
| `reportChannelDefs` | 数组 | **报告渠道声明表**：`{ id, name, desc, format, fieldDefs }`（定义只写一次，见 §3.1） |
| `sourceChannelDefs` | 数组 | **来源渠道声明表**：`{ id, name, format }`（数据集级，id 全局唯一） |
| `usedCtxKeyDefs` | 数组 | **被用到的 ctxKey 声明表**：`{ name, id, type, rules, def }`（`rules` 为规则名数组；`name` 允许重复、`id` 唯一，见 §3.1） |
| `skippedItems` | 数组 | 未能参与比较的 item 记录（顶层，`channel`/`source` 可为 null） |
| `items` | 数组 | 完整 item 列表（每个 item 内联 `ctxDtls`；渠道 / 来源渠道 / 字段定义只写 id 引用） |

> 键顺序固定为 `mode` → `reportEnv` → `creationType` → `reportChannelDefs` → `sourceChannelDefs` → `usedCtxKeyDefs` → `skippedItems` → `items`
> （声明表写在数据前、`skippedItems` 紧跟声明表之后，然后才是 `items`；JSON 对象键顺序不影响解析）。
>
> **改名说明（无向后兼容）**：以下旧键名会被 `lib/validate.js` 直接报错（本项目不提供迁移工具，旧数据需自行改写）：
>
> | 旧键名 | 新键名 |
> |---|---|
> | 根级 `channels` | `reportChannelDefs` |
> | 根级 `sources` | `sourceChannelDefs` |
> | 根级 `ctxKeyDefs` | `usedCtxKeyDefs` |
> | `item.platformTradeId` | `item.platformOriTradeId` |
> | `item.platformDealId` | `item.platformOriTradeDealId` |
> | `item.ctxDefs`（`{ id, hits }`） | `item.ctxDtls`（数组 `[{ id, hits }]`，v4 起） |
> | 规则对象 `ctx` | 规则对象 `ctxRaw`（v4） |
> | 规则对象 `ctxs` | 规则对象 `metaCtxs`（v4） |
> | `usedCtxKeyDefs[].rules` 旧值 `fdm` | `fmd`（v4：旧写法是笔误，现在会被 `lib/validate.js` 报错） |

> **ctxKey 声明的两种形态（都在 v4 契约内，格式版本号不变）**
> —— 因为同一个 dataset 内可能出现 **ctxKey 名相同、id 不同** 的情况（不同注册表 / 租户带来的同名 ctx），
> 对象键会把后一条整条覆盖掉，所以改用数组 + id 引用。旧形态**仍然可读**（不升版本号即可兼容旧文件）：
>
> | 键 | 新形态（写端默认） | 旧形态（仍可读） |
> |---|---|---|
> | `usedCtxKeyDefs` | `[ { name, id, type, rules, def } ]` | `{ <ctxKey>: { id, type, rules, def } }` |
> | `item.ctxDtls` | `[ { id, hits } ]` | `{ <ctxKey>: { hits } }` |
>
> 两种形态**不得混用**（声明表是数组时 item 必须数组，反之亦然，否则 `lib/validate.js` 报「形态不一致」）。
> 旧对象形态无法表达同名不同 id（同名只能保留一条），因此新数据一律写数组形态。

## 2. 多文件模式（`mode: "multi"`）

清单文件（`report-validation-data.json`）：

```json
{
  "mode": "multi",
  "reportEnv": "OTCXXX",
  "creationType": "sample",
  "reportChannelDefs": [ { "id": 1, "name": "HKTR", "desc": "香港交易资料储存库", "format": "xml", "fieldDefs": [ … ] } ],
  "sourceChannelDefs": [ { "id": 1, "name": "来源渠道 A", "format": "csv" } ],
  "usedCtxKeyDefs": [ { "name": "hktr.ctx.default", "id": 1, "type": "builtin", "rules": ["fmd"], "def": "…" } ],
  "skippedItems": [ { "itemId": "...", "channel": null, "source": null, "reason": "..." } ],
  "items": [
    {
      "tradeId": "T-20240814-1001",
      "reportDate": "2024-08-10",
      "generatedAt": "2024-08-14 10:23:00.000",
      "platform": "OTC-PLATFORM-A",
      "product": "IRS",
      "productCategory": "IR",
      "counterpartyItemId": "T-20240814-1002",
      "platformOriTradeId": "PT-20240814-1001",
      "platformOriTradeDealId": "PD-20240814-1001",
      "file": "data/items/T-20240814-1001.json",
      "summary": {
        "total": 78, "passed": 64, "failed": 14, "rate": 82,
        "warnings": 5, "warningsIgnored": 0, "errors": 3, "uncompared": 1, "logs": 62
      }
    }
  ]
}
```

清单的**顶层字段与单文件模式完全一致**（多文件模式只把 `items` 换成轻量条目）：

| 顶层键 | 类型 | 说明 |
|---|---|---|
| `mode` | 字符串 | `"multi"` |
| `reportEnv` | 字符串 | 运行环境标识（可选） |
| `creationType` | 字符串 | 数据来源：`"sample"`（内置样例）/ `"user"`（真实用户数据）；查看器据此决定是否展示 Sample 徽标与「示例数据」提示，缺省按 `"sample"` 处理 |
| `skippedItems` | 数组 | 未能参与比较的 item 记录（结构见 §3 的 `skippedItems`） |
| `reportChannelDefs` / `sourceChannelDefs` / `usedCtxKeyDefs` | 数组 / 数组 / 数组 | 三张声明表（与单文件模式同一套定义）；**清单必须携带**，否则 item 文件里的 id 引用无从解析 |
| `items` | 数组 | 轻量清单条目（下表） |

| 清单 item 键 | 类型 | 说明 |
|---|---|---|
| `tradeId` / `reportDate` / `generatedAt` / `platform` / `product` / `productCategory` | 字符串 | item 元数据（供侧栏搜索/筛选） |
| `counterpartyItemId` / `platformOriTradeId` / `platformOriTradeDealId` | 字符串 | 可选元数据 |
| `file` | 字符串 | 该 item 完整数据文件的路径（**相对清单文件所在目录**；因此根目录清单用 `data/items/<tradeId>.json`，批次清单也一样） |
| `summary` | 对象 | 预计算统计摘要（侧栏与统计卡无需加载完整 item） |

> 可选字段的显式 `null` 视为「未提供」（Java 生成器的 ObjectMapper 保留 null）：顶层 `reportEnv` / `creationType` / `skippedItems` 与 item 的 `summary` 均允许为 `null`。

每个 item 文件内容与单文件模式中的 item 结构相同（含 `ctxDtls`、`channels`、`logs`；
字段定义不在 item 里，而在清单的 `reportChannelDefs[].fieldDefs` —— item 只写字段 id 引用，见 §3.1）。

> 多文件模式下：查看器先加载清单（轻量），点击 item 时按需加载完整文件；搜索/筛选/统计对全部 item 的合并数据生效。
> 清单未加载的 item 只有元数据（无 `channels` / `ctxDtls` / `logs`），需要完整 item 的功能（忽略开关、字段比较、关联错误、日志）都先确保 item 已加载。

### 2.0 文件书写格式与体积（紧凑 JSON）

数据文件的**内容格式**由本节各节定义，**书写格式**统一为**紧凑 JSON**（无缩进 + 单个结尾换行），由 `lib/json-write.js` 单点控制：

- 缩进只服务于人阅读，却要占 40%+ 体积（实测样例：4,566,418 B 缩进版 → **2,688,717 B 紧凑版**，−41%）；查看器只解析内容，不看缩进。
- 真实数据由 Java 生成器产出（`MAPPER.writeValueAsString`）本来就是紧凑的；JS 侧工具此前用 `JSON.stringify(obj, null, 2)`，导致「同一种数据两种体积」，现已统一。
- 需要人工排查时加 `--pretty`：`node tools/generate-sample-data.js --pretty`、`node tools/merge-batch.mjs --batch <id> --pretty`。
- **例外（保持缩进）**：`batches-index.json`（索引，人也会看）、`favorites.json` / `batch-meta.json` / 租户配置等**用户态小文件**（便于手工编辑与 diff；服务端 `POST /api/batch` 写回时也是缩进版，JS 侧生成器与之一致）。
  > 注：Java 样例生成器（`BasicBatchMetaGenerator` / `ValidationJsonGenerator`）写 `batch-meta.json` 时用的是默认紧凑序列化，与本条不同（历史差异；被查看器写回一次后会规整为缩进版）。此差异不影响读取，故本轮未改 Java 侧。

配合服务端的 **brotli/gzip** 协商（见 `README.md` 的「静态资源压缩」），首屏要传的样例数据从 4.57 MB 降到约 **75 KB**：

| 形态 | 体积（样例 18 items） |
|---|---|
| 缩进 JSON | 4,566,418 B（4.57 MB） |
| 紧凑 JSON | 2,688,717 B（−41%） |
| 紧凑 + gzip | ≈ 208 KB |
| 紧凑 + brotli(q9) | **≈ 75 KB（−98.4%）** |

> 解析耗时不是瓶颈：`JSON.parse` 4.5 MB 实测 **8.4 ms**；真正的成本在传输体积与 DOM 规模。进一步的结构优化（分片按需加载、日志分组索引、共享登记表等）见仓库记忆中的重构提案。

### 2.1 模式转换（多文件 → 单文件）

命令行工具 `tools/merge-batch.mjs`（npm：`npm run merge-batch`）把**指定的一个多文件批次**合并为单文件批次：

```
node tools/merge-batch.mjs --list                                  # 列出批次及其当前模式
node tools/merge-batch.mjs --batch <batchId|批次目录>               # 合并（原地覆盖清单）
node tools/merge-batch.mjs --batch <id> --dry-run                   # 只校验+统计，不写文件
node tools/merge-batch.mjs --batch <id> --tenant[=id] | --no-tenant # 租户 / 非租户模式
```

- 清单定位：`--manifest <name>` > `batch-meta.json` 的 `dataUrl`（相对批次目录）> `report-validation-data.json`；批次目录可由 `batches-index.json`（batchId）或目录名解析。
- 合并规则：输出 `mode: "single"`，item 内容取各 item 文件原文、顺序与清单一致；清单里除 `mode` / `items` 之外的顶层字段（`reportEnv` / `creationType` / `skippedItems` / 自定义字段）原样保留，item 上的 `file` / `summary` 不会写入。
  **v4 契约同样原样搬运**：三张声明表（`reportChannelDefs` / `sourceChannelDefs` / `usedCtxKeyDefs`）、item 的 `ctxDtls`（`[{ id, hits }]`）、规则对象的 `ctxRaw` / `metaCtxs` 均逐字节保留（回归测试：`test/merge-batch.test.js` 与 `test/ctx-forms-compat.test.js`）。
  **两种 ctx 形态都原样搬运**：旧对象形态的多文件批次合并后仍是对象形态（不会被静默升级），新数组形态同理。
- 安全措施：写入前按 `lib/validate.js` 校验（失败则拒绝写入，可用 `--force` 覆盖）；默认把原清单备份为 `<清单名>.multi.bak`（`--no-backup` 关闭）；**不删除** `data/items/*.json`，因此随时可用 `splitToFiles()` 再拆回多文件。
  > 转换工具只做**结构校验**（不套用版本闸门）：不兼容版本的数据也能合并 / 拆分，便于迁移；版本闸门只作用于「扫描 / 加载查看」（见 §2 的校验说明）。
- 合并后默认刷新 `batches-index.json`（`--no-scan` 跳过），使查看器立即看到单文件模式与 `summary.items`。
- 租户模式与 `server.js` 同一套解析：`--tenant[=id]` / `--no-tenant` / `REPORT_VIEWER_TENANT`、`--config dev|test|prod`、`--data-root <dir>`、`REPORT_VIEWER_DATA_ROOT`；批次根与索引分别取 `scan.basedir` / `scan.out`（相对各自数据根解析）。

---

## 3. item 结构

| 键 | 类型 | 说明 |
|---|---|---|
| `tradeId` | 字符串 | item 唯一标识 |
| `reportDate` | 字符串 | 报告日期（`YYYY-mm-dd`） |
| `generatedAt` | 字符串 | 生成时间 |
| `platform` / `product` / `productCategory` | 字符串 | 平台 / 产品 / 产品类别 |
| `counterpartyItemId` / `platformOriTradeId` / `platformOriTradeDealId` | 字符串\|空 | 对手方 / 原始平台标识（旧键 `platformTradeId` / `platformDealId` 已改名） |
| `ctxDtls` | 数组 | **本 item 命中的 ctxKey**：`[ { id, hits } ]`（名称 / 定义在顶层 `usedCtxKeyDefs`，见 §3.1；**按 id 引用**，因此同名不同 id 不会混淆） |
| `channels` | 数组 | 各渠道比较结果：**只写 id 引用**（渠道定义在顶层 `reportChannelDefs`；启用标记为 `channels[].enabled`），见 §3.1 |
| `warnings` / `errors` | 数组 | item 级警告 / 错误（**只写名称**：scope / source / channel / type / level / text / field；source 可能为空） |
| `uncompared` | 数组 | item 级未比较条目（合并 XPath 与 CSV，**只写名称**：type / channel / source / value / note；channel、source 可为 null，source 非空时 channel 不可为空） |
| `logs` | 数组 | item 级日志（对象式 `{scope, channelId, sourceId, field, text}`：**只写 id**，名称为展示用、不落盘；见下方「`item.logs` 日志行」） |

### 3.1 声明表（`reportChannelDefs` / `sourceChannelDefs` / `usedCtxKeyDefs`）与 id 引用

**渠道、来源渠道、ctxKey、字段的定义只在顶层声明表里写一次**，item 里只留 id 引用：

```json
// 顶层三张声明表（定义）
"reportChannelDefs": [
  { "id": 1, "name": "HKTR", "desc": "香港交易资料储存库", "format": "xml",
    "fieldDefs": [ { "id": "1", "name": "tradeId", "userTag": "contextAssertion", "type": "id" } ] }
],
"sourceChannelDefs": [ { "id": 1, "name": "来源渠道 A", "format": "csv" } ],
"usedCtxKeyDefs": [
  { "name": "hktr.ctx.default", "id": 1, "type": "builtin", "rules": ["fmd"], "def": "HKTR 默认上下文（标准报送场景）" }
],

// item 里的引用（本 item 自身的数据：files / sources[].fields，以及命中的 ctxKey id）
"ctxDtls": [ { "id": 1, "hits": "命中 3 个映射条目（EO 2 / AO 1）" } ],
"channels": [
  { "id": 1, "files": { … }, "sources": [ { "id": 1, "fields": [ { "id": "1", … } ] } ] },
  { "id": 2, "enabled": false, "files": { … }, "sources": [ … ] }   // 不参与本次比较
]
```

| 键 | 类型 | 说明 |
|---|---|---|
| `reportChannelDefs[].id` | 正整数 | 渠道稳定标识，**数据集内全局唯一且一致**（同一 id ↔ 同一名称）；**取值由本文件的声明表自己定**，任意正整数均可，校验不依赖任何代码内预设（样例生成器习惯用 `HKTR=1` / `JSFA=2` / `CFTC=3`，仅是样例约定） |
| `reportChannelDefs[].name` / `.desc` / `.format` | 字符串 | 渠道定义（`format` ∈ `xml` / `csv`） |
| `reportChannelDefs[].fieldDefs` | 数组 | **该报告渠道的字段定义**：`{ id, name, userTag, type }`（结构见「`fieldDefs` 字段定义声明表」） |
| `sourceChannelDefs[].id` / `.name` | 正整数 / 字符串 | 来源渠道定义，**id 与名称都数据集内唯一**；id 同样由本文件自己声明（样例生成器习惯用 `来源渠道 A=1` / `来源渠道 B=2`） |
| `sourceChannelDefs[].format` | 字符串 | 来源渠道数据格式：`csv`（默认）或 `xml` —— 由生成器从该来源比对值侧的 `cmpLeft.valueSrcFmt` 推导 |
| `usedCtxKeyDefs[].name` | 字符串 | ctxKey 名（如 `hktr.ctx.default`）——**允许重复**（同名不同 id 是不同 ctxKey），所以它不是 id |
| `usedCtxKeyDefs[].id` | 正整数 | ctxKey 稳定标识，**数据集内唯一**；引用方为字段各规则的 `metaCtxs`（id 数组）与 item 的 `ctxDtls[].id` |
| `usedCtxKeyDefs[].type` / `.def` | 字符串 | 上下文来源类型（`builtin` / `user`）与定义文本 |
| `usedCtxKeyDefs[].rules` | 字符串数组 | **规则名数组**：`fmd`（字段映射）/ `cvt`（值转换）/ `vdt`（终值校验）；同一个 ctxKey 可参与多种规则，故为数组 |
| `item.ctxDtls[].id` | 正整数 | **引用 `usedCtxKeyDefs[].id`**（必填）：同名不同 id 才是不同的 ctxKey |
| `item.ctxDtls[].hits` | 字符串 | 本 item 的命中摘要（item 级信息，不能提到顶层）；`name` / `type` / `rules` / `def` 均不得写在 item 里 |
| `item.channels[].id` | 正整数 | 引用 `reportChannelDefs`；必须在声明表里存在 |
| `item.channels[].enabled` | 布尔（可省略） | 是否参与本次比较；**省略 = 启用**，只需在被禁用时写 `false` |
| `item.channels[].sources[].id` | 正整数 | 引用 `sourceChannelDefs` 声明表 |
| `item.channels[].sources[].fields[].id` | 数字字符串 | **引用父报告渠道的 `fieldDefs[].id`**（字段定义不在 item 里） |
| `item.channels[].files` | 对象 | **保留在 item 内**：文件名含 tradeId，故逐 item |

> 字段定义的查找规则：`sources[].fields[].id` 只在**父报告渠道**的 `fieldDefs` 里有意义。
> 不同报告渠道的字段**即便名称相同，id 也必然不同**（例如 HKTR 的 `notional` 与 CFTC 的 `notional` 是两个 id），
> 因此查看器 / 工具在按字段 id 查定义时，先按 `channels[].id` 定位到父报告渠道，再读它的 `fieldDefs`（`public/core.js` 的
> `hydrateItem()` 已经把 `fieldDefs` 注入到 item 渠道上，下游渲染 / 搜索逻辑无需感知声明表）。

**谁负责把定义补回去（hydrate）**：查看器加载数据时调用 `core.js` 的 `hydrateDataset()`（多文件模式逐 item 调 `hydrateItem()` 并传入清单的声明表），
把 `name` / `desc` / `format` / 来源名称 / `fieldDefs` / ctxKey 的 `type`·`rules`·`def` 补回内存中的 item，
**并同样按 id 补回 `warnings` / `errors` / `uncompared` / `logs` / `skippedItems` 里缺失的渠道 / 来源渠道名称**
（只补缺的、不覆盖已有的，也**不解析日志文本**）；生成器（JS `hoistRegistries()` / Java `ValidationJsonGenerator.hoistRegistries()`）做的是反向变换：
把定义提到三张声明表、item 只留引用，并**删掉消息里的 `channelId` / `sourceId`**（消息只留名称）。
两者互为逆操作（`hoist(hydrate(x)) === x`，已有测试断言），因此两形态可以互相转换。

**契约：引用 ⊆ 声明**（`lib/validate.js` 强制）：

- `item.channels[].id` 与 `item.channels[].sources[].id` **必须**能在 `reportChannelDefs` / `sourceChannelDefs` 里解析。
- `item.ctxDtls[].id` **必须**在 `usedCtxKeyDefs[].id` 里声明（数组形态的引用防线）；旧对象形态下则是 `item.ctxDtls` 的 key 必须在声明表里有同名条目；`sources[].fields[].id` **必须**在父报告渠道的 `fieldDefs` 里声明；规则 `metaCtxs` 里的 id 也必须已声明，且必须出现在本 item 的 `ctxDtls` 里。
- `item.ctxDtls` 与顶层 `usedCtxKeyDefs` 的**形态必须一致**（都数组或都对象）；不一致会被报错。
- item 里不再接受新定义：写 `channels[].name` / `desc` / `format` / `fieldDefs`、来源 `name` / `format`、ctxKey 的 `type` / `def` / `rules` 都会被校验器报错。
- `skippedItems` 引用的渠道 / 来源渠道**同样必须已声明**（被跳过的 item 不在 `items` 里，而引用要在声明表里解析）；
  `hoistRegistries()` 会把 `skippedItems` 的引用一起补进声明表，保证生成的数据天然满足该契约。
- 三张声明表都可以省略，**只有在没有任何引用时**才不需要（空数据集 / 没有 channels 的夹具）。
- 因此**旧形态（定义写在 item 里、顶层无声明；或旧的键名 `channels` / `sources` / `ctxKeyDefs`）不再合法**，
  查看器仍然能读（`hydrateDataset()` 不依赖声明），但**数据契约要求先改写**（本项目不提供迁移工具）。

这条契约的意义：声明集是**完备且权威**的，所以「某个 id 指向哪个渠道 / 来源渠道 / ctxKey / 字段」只有一处答案，
`lib/validate.js` 不必再用预设表或名称反查做回退，这同时也是「引用只留 id」方案的前提（见 `docs/README.md` 的声明表条目）。

**id 用在哪里 / 不用在哪里**（这是数据契约的一部分，不要混用）：

| 场景 | 使用的键 |
|---|---|
| 日志锚点（DOM `id` / `data-log-key`）、内部 locator（`data-detail` / `data-fid` 等） | **id** |
| 跨 item 关联（同一渠道 / 来源渠道 / 字段在不同 item 里对应同一实体） | **id** |
| URL / 深链接（`ch=` / `src=` 参数与 hash）、忽略配置 key（`msgIgnoreKey`）、界面展示 | **名称**（加载时由登记表 hydrate 得到） |

> 保留名称口径是有意为之：`ignore-config-by-platform.json` 是**按平台共享**的（跨 item / 跨批次），深链接也要能在不同批次间通用，
> 二者换成 id 会让已有配置与老链接失效。登记表只是把“定义写在哪里”收敛到一处，并不改变查看器仍按名称工作这一事实。

### 3.2 名称 / id 引用与校验

| 数据段 | 渠道 / 来源渠道引用写法 |
|---|---|
| `warnings` / `errors` / `uncompared` | **只写名称**：`{ "channel": "HKTR", "source": "来源渠道 A", … }`（不再双写 `channelId` / `sourceId`） |
| `logs`（日志行） | **只写 id**：`{ "channelId": 1, "sourceId": 1, "field": "2", "text": "…" }` |
| `skippedItems`（顶层） | **名称 + id 双写**：`{ "channel": "HKTR", "channelId": 1, "source": "来源渠道 A", "sourceId": 1, … }` |

只有日志行保留 id：日志量最大（样例数据里 9 成以上的引用点都在 `logs`），名称在每一行重复写入纯属冗余，
且日志需要**稳定的锚点**（`channelId` + `sourceId` + `field`）用于跳转高亮；名称由查看器在加载时
`hydrateItem()` **按 id** 从声明表解析（见 `public/core.js`），展示 / 筛选 / 深链接仍全部按名称工作。

反过来，消息（`warnings` / `errors` / `uncompared`）数量少、以人读为主，**双写的 id 纯属冗余**（名称已经能唯一确定渠道），
所以直接去掉 `channelId` / `sourceId`；`skippedItems` 则因为“被跳过的 item 不在数据集里、锚点无从推断”而继续保留 id。

> **`text` 是展示内容，不是数据通道**：任何代码都**不得**从日志文本（包括 `[渠道名]` 前缀）推断渠道 / 来源渠道；
> 真实数据的文本可能完全不含渠道信息（生产环境由外部系统生成）。查看器侧只认 `channelId` / `sourceId`
> 与（老数据的）`channel` / `source` 字段，与文本内容无关。

`lib/validate.js` 会对以下情形报错：

> **⓪ 版本闸门先跑**：校验的**第一步**是判版本号是否兼容（版本取自 `batch-meta.json` 的 `formatVersion`；
> 扫描器与 `validateFile()` 会自动读取，数据文件顶层的 `formatVersion` 也认，都没有则视为当前版本）。
> **不兼容时只报一条**「数据文件版本不兼容：formatVersion=N，兼容版本为 vX」，**直接跳过下面全部字段级校验** —— 
> 不兼容变更通常是结构性大改，继续逐字段检查只会产出一堆误导性的「缺字段」噪音。返回结果带
> `versionIncompatible: true`，调用方可据此区分「版本问题」与「结构问题」。

1. 顶层出现旧键名 `channels` / `sources` / `ctxKeyDefs`（分别改名为 `reportChannelDefs` / `sourceChannelDefs` / `usedCtxKeyDefs`），
   或 item 出现旧键名 `platformTradeId` / `platformDealId`（改名为 `platformOriTradeId` / `platformOriTradeDealId`）；
2. 三张声明表内部冲突：同 id 不同名称 / 同名不同 id（**仅限渠道与来源渠道**；ctxKey 的**名称允许重复**、只有 `id` 必须唯一）/ ctxKey `id` 重复 / 同一渠道内 `fieldDefs[].id` 重复
   （`fieldDefs[].id` 必须**数据集内唯一**，即不同报告渠道的同名字段也不能同 id）；
3. 声明表字段非法：`reportChannelDefs[].format` / `sourceChannelDefs[].format` ∉ `csv`·`xml`、`usedCtxKeyDefs[].rules` ∉ `fmd`·`cvt`·`vdt`、
   `fieldDefs[].id` 不是数字字符串、`usedCtxKeyDefs[].hits` 出现（hits 是 item 级信息）、声明里写 `scopes`（旧键名，已改为 `rules`）、
   `usedCtxKeyDefs[]` 缺 `name` / 缺正整数 `id` / `id` 重复；
4. item 里的悬空引用：`channels[].id` / `sources[].id` 未在声明表里声明；`ctxDtls[].id` 未在 `usedCtxKeyDefs` 里声明
   （旧对象形态则是 ctxKey 名未声明）；`sources[].fields[].id` 不在**父报告渠道的 `fieldDefs`** 里；
4.1 **形态混用**：声明表是数组但 `item.ctxDtls` 是对象（或反之）—— 写端只改了一半；
4.2 旧对象形态遇到**同名不同 id**：声明表里有两条同名 ctxKey 时，item 必须用数组形态（对象键无法确定指向哪一条）；
5. item 里重复写定义：渠道 `name` / `desc` / `format` / `fieldDefs`、来源 `name` / `format`、ctxKey 的 `type` / `def` / `rules`，
   或 item 级 `fields`（已迁到 `reportChannelDefs[].fieldDefs`）；
6. 字段三元组 `valueSrcFmt` 不是 `csv` / `xml`，或出现旧键 `srcType`（int，已改名 `valueSrcFmt`）；
7. 日志行：`field` 非空 ⇒ `scope === "field"` 且 `channelId` / `sourceId` 均非空；`scope` ∈ `item`·`channel`·`source`·`field`
   （`scope="source"` / `"field"` 时 `sourceId` 必填）；写了 `channel` / `source` 名称（只写 id）；
8. `skippedItems` 的 `channelId` / `sourceId` 未在声明表里声明；`sourceId` 非空时 `channelId` 必须非空；
9. 出现 `enabledChannels`（顶层或 item 级）—— 已移除，不允许两份口径共存。

> `skippedItems` 是**数据集级**条目，它引用的 item 往往不在本数据集里，但渠道 / 来源渠道本身仍是数据集级的声明（`hoistRegistries()` 会为它们补声明）。

### `item.logs` 日志行

```json
"logs": [
  { "scope": "item",    "channelId": null, "sourceId": null, "field": null, "text": "2024-08-14 10:23:00.100 INFO  开始比较 item=T-20240814-1001，报告日期=2024-08-10" },
  { "scope": "channel", "channelId": 1,    "sourceId": null, "field": null, "text": "2024-08-14 10:23:00.200 INFO  [HKTR] 读取报送文件 …" },
  { "scope": "source",  "channelId": 1,    "sourceId": 1,    "field": null, "text": "2024-08-14 10:23:00.300 INFO  [HKTR/来源渠道 A] 读取 CSV 共 120 行 …" },
  { "scope": "field",   "channelId": 1,    "sourceId": 1,    "field": "2",  "text": "2024-08-14 10:24:10.140 INFO  [HKTR/来源渠道 A] EO=…，AO=… → FAILED（…）" }
]
```

| 键 | 类型 | 说明 |
|---|---|---|
| `scope` | 字符串 | `item`（item 级，开始/加载/初始化/完成）/ `channel`（渠道执行步骤与该渠道自身日志）/ `source`（来源渠道级，如读 CSV、来源级过滤）/ `field`（字段比较过程日志） |
| `channelId` | 正整数\|null | 渠道的**稳定标识**（引用 `reportChannelDefs` 声明表）；`scope=item` 时为 `null` |
| `sourceId` | 正整数\|null | 来源渠道的**稳定标识**（引用 `sourceChannelDefs` 声明表）；`sourceId` 非空时 `channelId` 必须非空；`scope=source` / `field` 时必填 |
| `channel` / `source` | 字符串\|null | **新数据不再写入**（可选、老数据仍可读）：仅在需要人读的分段数据里出现，且必须与声明一致 |
| `field` | 字符串\|null | **字段 id（引用父报告渠道的 `reportChannelDefs[].fieldDefs[].id`）**；仅 `scope="field"` 的行有值（string），其余行必须为 `null` / 省略 |
| `text` | 字符串 | 日志正文（单行；时间戳与渠道前缀包含在正文内）——**仅展示，代码不得解析** |

> **不变式**（`lib/validate.js` 会报错）：`field` 非空 ⇒ `scope === "field"` 且 `channelId` / `sourceId` 均非空；
> `scope === "source"` / `"field"` ⇒ `sourceId` 非空（两者都要定位到具体来源渠道）。
> **名称不是必填项**：日志行只写 id 时由查看器按 id 解析名称（`hydrateItem`）；名称缺失不算错误。
> **字段级日志行只在 `item.logs` 里存一份**：`fields[]` 不新增任何字段（字段上的 `prints` 保留待用）。
>
> **用途**：查看器用 **`channelId` + `sourceId` + `field`**（id 三元组，数字天然无歧义）给这些行建立**日志锚点**：
> 渲染时把合成键记在 `data-log-key`（形如 `1|1|2`），DOM `id` 形如 `log-<渠道id>-<来源id>-f<字段id>.<同键序号>`（例 `log-1-1-f2.1`，不超过 18 字符）。
> 从而实现「字段比较 / 关联字段 / 字段详情 → 完整日志」的定位高亮（详见 `docs/README.md` 的「完整日志的字段定位」）。
> 同一三元组可对应多行日志（字段比较过程打印多行），跳转取**首个**（`.1`）；序号按 `item.logs` 顺序编号，与搜索 / 作用域筛选无关，因此 id 稳定。
> 老数据没有 id 时，查看器按名称 + 预设表回退解析（见 §3.1），不影响定位。

### `skippedItems`（顶层，与 `reportEnv` 同级）

```json
"skippedItems": [
  { "itemId": "T-20240810-091", "channel": "HKTR", "source": "来源渠道 A", "reason": "在 HKTR 渠道的来源渠道 A 中未找到该 item 的对应记录，已跳过该来源渠道的比较。" },
  { "itemId": "T-20240810-092", "channel": null, "source": null, "reason": "未在任一报告渠道中找到对应记录，该 item 未能参与比较。" }
]
```

| 键 | 类型 | 说明 |
|---|---|---|
| `itemId` | 字符串 | 被跳过 item 的标识 |
| `channel` | 字符串\|null | 报告渠道名；`null` 表示未关联到具体渠道（涵盖全部渠道） |
| `channelId` | 正整数\|null | 报告渠道稳定标识（按登记表 / 预设解析） |
| `source` | 字符串\|null | 来源渠道名；`null` 表示未关联到具体来源 |
| `sourceId` | 正整数\|null | 来源渠道稳定标识（与 `source` 双写；非空时 `channelId` 必须非空） |
| `reason` | 字符串 | 跳过原因 |

### `item.ctxDtls`

item 里只保留**命中摘要**与 ctxKey 的 id 引用（名称 / `type` / `rules` / `def` 全在顶层 `usedCtxKeyDefs`）：

```json
"ctxDtls": [
  { "id": 1, "hits": "命中 3 个映射条目（EO 2 / AO 1）" },
  { "id": 5, "hits": "…" },
  { "id": 7, "hits": "…" }
]
```

| 键 | 类型 | 说明 |
|---|---|---|
| `id` | 正整数 | 引用 `usedCtxKeyDefs[].id`（**必填**） |
| `hits` | 字符串 | 命中说明（**item 级**信息，故留在 item 里） |

> 为什么写 `id` 而不写 ctxKey 名：同一个 dataset 里 ctxKey **名称可能重复**（不同注册表 / 租户带来的同名 ctx），
> 只有 `id` 能唯一定位；而名称与定义在顶层 `usedCtxKeyDefs` 里已经写过一次，item 里再写一遍只是纯冗余。
> 查看器加载时由 `hydrateItem()` 按 id 把 `name` / `type` / `rules` / `def` 补回内存条目（内存里是
> `[{ id, name, display, type, rules, def, hits }]`；`display` 在重名时带 `#id`）。
> 旧数据（`{ <ctxKey>: { hits } }`）仍然可读，加载时同样会被归一成数组。

### `usedCtxKeyDefs`（被用到的 ctxKey 定义声明表，顶层）

```json
"usedCtxKeyDefs": [
  { "name": "hktr.ctx.default",      "id": 1, "type": "builtin", "rules": ["fmd"],         "def": "HKTR 默认上下文（标准报送场景）" },
  { "name": "hktr.ctx.conv.default", "id": 5, "type": "builtin", "rules": ["cvt"],         "def": "…" },
  { "name": "hktr.ctx.val.default",  "id": 7, "type": "user",    "rules": ["fmd", "vdt"], "def": "…" },
  { "name": "hktr.ctx.default",      "id": 9, "type": "user",    "rules": ["fmd"],         "def": "同名 ctxKey 的第二个注册（id 不同）" }
]
```

| 键 | 类型 | 说明 |
|---|---|---|
| `name` | 字符串 | ctxKey 名（如 `hktr.ctx.default`）；**允许重复**（与不同 `id` 组合表示不同的 ctxKey） |
| `id` | 正整数 | 数据集内唯一；字段各规则的 `metaCtxs`（id 数组）与 item 的 `ctxDtls[].id` 引用它 |
| `type` | 字符串 | `builtin`（内置）/ `user`（用户自定义） |
| `rules` | 字符串数组 | **规则名**：`fmd`（字段映射）/ `cvt`（值转换）/ `vdt`（终值校验）；同一个 ctxKey 可参与多种规则，故为数组 |
| `def` | 字符串 | 上下文定义 |

> `rules` 的取值有意用**名称而非数字**（旧的 `scopes: [1,2,3]` 已废弃）：数字在 raw JSON 里无法自解释，而 `fmd` / `cvt` / `vdt` 直接可读。
> 同一组名称也用于查看器侧展示（`public/i18n.json` 的 `ctxTypeMapping` / `ctxTypeConversion` / `ctxTypeValidation` 标签）。
> **`hits` 不在声明表里**：同一个 ctxKey 在不同 item 里的命中数完全不同，放进声明表会变成错的。

### `fieldDefs`（字段定义声明表，位于 `reportChannelDefs[]` 内）

```json
"reportChannelDefs": [
  { "id": 1, "name": "HKTR", "format": "xml",
    "fieldDefs": [
      { "id": "1", "name": "tradeId", "userTag": "contextAssertion", "type": "id" },
      { "id": "2", "name": "notional", "userTag": "productAssertion", "type": "num" }
    ] }
]
```

| 键 | 类型 | 说明 |
|---|---|---|
| `id` | 数字字符串 | 字段标识（如 `"1"`、`"2"`…）；**数据集内唯一**（不同渠道各自一段编号：HKTR 从 1 起、JSFA 从 21 起、CFTC 从 41 起） |
| `name` | 字符串 | 字段名（原 `f`） |
| `userTag` | 字符串 | 断言类型（原 `t`：platformAssertion / productAssertion / contextAssertion） |
| `type` | 字符串 | 值类型（原 `k`：id/num/date/code/product/text/multi） |

> 说明：字段定义属于 **report channel**，故写在 `reportChannelDefs[]` 里；`sources[].fields[].id` 只在其**父报告渠道**的 `fieldDefs` 内解析。
> 不同报告渠道的字段**即便名称相同，id 也必然不同**（同名不同 id 才能让“字段 id → 定义”只有一种答案）。
> 查看器用 (channel, source, field) 三元组唯一定位某个比较字段；`hydrateItem()` 会把 `fieldDefs` 注入到 item 渠道上。
>
> **编写字段定义编号时不能按“每个 item 的字段子集”编号**（样例数据的字段集会逐 item 变化）：同一个字段名在不同 item 里会拿到不同 id，声明表无法归一。
> 生成器（JS `buildChannelFieldRegistry(chName)` / Java `buildChannelFieldRegistry(chName, 全量字段表)`）都是按**渠道的全量字段名单**编号的。

## 空数据集（`defaultDataMode=init`）

想看到「友好空状态」时，把 `config.json` 的 `urls.defaultDataMode` 设为 `init` 即可：查看器**不加载任何数据文件**，
直接用 `{ "mode": "single", "reportEnv": "INIT", "items": [] }` 这个空数据集渲染（不崩溃，不再需要单独的空占位文件）。

## 4. channel

渠道对象有**两种形态**：`reportChannelDefs[]` 里的**声明**（键顺序 `id` / `name` / `desc` / `format` / `fieldDefs`）与 item 里的**引用 + 本 item 数据**（`id` / `enabled?` / `files` / `sources`）。
定义不重复写在 item 里（见 §3.1）。

| 键 | 出现在 | 类型 | 说明 |
|---|---|---|---|
| `id` | 两处 | 正整数 | 渠道**稳定标识**（数据集内全局唯一，取值由本文件声明表自定） |
| `name` | 声明 | 字符串 | 渠道名（HKTR/JSFA/CFTC） |
| `desc` | 声明 | 字符串 | 渠道描述 |
| `format` | 声明 | 字符串 | `xml` 或 `csv` |
| `fieldDefs` | 声明 | 数组 | 该渠道的字段定义声明表（见 `fieldDefs`） |
| `enabled` | item | 布尔（可省略） | 是否参与本次比较；**省略 = 启用**（唯一的启用标记） |
| `files` | item | 对象 | 输入/配置文件（`eo` / `ao` / `other` / `excel`）；文件名含 tradeId，故逐 item |
| `files.other` | item | 数组（可省略） | **额外输入文件**：`[{ name, path }]`（与 `eo` / `ao` 同形；也接受文件名数组）；查看器「输入 / 配置文件」以 **EX** 标签展示，交互同 EO / AO。多文件模式下随 `data/items/*.json` 写入（不进清单），拆分 / 合并 / hydrate 均原样保留 |
| `sources` | item | 数组 | 来源渠道引用 + 比较结果：`{ id, fields }`（`id` 引用 `sourceChannelDefs`） |

> 启用口径只有一处：`item.channels[].enabled`。查看器与服务端的**所有**展开 / 计数 / 统计（字段表、侧栏卡片、统计卡、图表、对比、全局搜索、健康总览）都经 `public/core.js` 的 `enabledChannelsOf` 取渠道集合，
> 因此“卡片说 48 个字段、字段表里却有 72 条”这类口径不一致不会再出现（多文件清单里的 `summary` 也由同一个 `itemStatsPure` 口径生成）。
> 三张声明表必须存在：`lib/validate.js` 要求 item 里的 id 引用能落到声明表上。

## 5. field（`channel.sources[].fields[]`）

| 键 | 类型 | 说明 |
|---|---|---|
| `id` | 数字字符串 | 引用**父报告渠道**的 `reportChannelDefs[].fieldDefs[].id`（字段定义不在 item 里） |
| `cmpLeft` | 对象 | 左侧（EO/来源）：`{ value, ctxRaw, metaCtxs, elRaw, el, valueSrcFmt }`；`ctxRaw` 为命中 ctxKey 的 **原始字符串表达式**（如 `"hktr.ctx.default and hktr.ctx.v2"`）；`metaCtxs` 为 `usedCtxKeyDefs` 的 **id 引用数组**；`el` 为 EO 来源元素（CSV 列），`elRaw` 为 EO 字段映射原始配置 |
| `cmpRight` | 对象 | 右侧（AO/报送）：`{ value, ctxRaw, metaCtxs, elRaw, el, valueSrcFmt }`；`ctxRaw` 为原始字符串表达式、`metaCtxs` 为 id 引用数组；`el` 即原 `x`（`valueSrcFmt=xml`）或 `aoCsv`（`valueSrcFmt=csv`），`elRaw` 即原 `excelMapping` |
| `cvtLeft` | 对象\|null | EO 值转换规则：`{ ctxRaw, metaCtxs, el, elRaw, raw }`；`ctxRaw` 为原始字符串表达式、`metaCtxs` 为 id 引用数组；`el` 即原 `conversionRule.value`，`elRaw` 即原 `excelConversionRule`，`raw` 即原 `eoUnconverted`；未配置时为 `null` |
| `cvtRight` | 对象\|null | AO 值转换规则（结构同 `cvtLeft`）；`ctxRaw` 为原始字符串表达式、`metaCtxs` 为 id 引用数组；`raw` 为 AO 未转换值；未配置时为 `null` |
| `vdt` | 对象\|null | AO 终值校验规则：`{ ctxRaw, metaCtxs, el, elRaw }`；`ctxRaw` 为原始字符串表达式、`metaCtxs` 为 id 引用数组；`el` 即原 `validationRule.value`，`elRaw` 即原 `excelValidationRule`；未配置时为 `null` |
| `result` | 字符串 | `PASSED` 或 `FAILED` |
| `remarks` | 字符串 | 说明（原 `note`） |
| `resultText` | 字符串 | 结果说明（原 `resultNote`） |
| `resultAlert` | 字符串\|null | **告警补充说明（可选）**：`null` 或**省略**都表示「无告警」。有内容时：① 字段比较的「报告字段」列在字段名**前面**显示黄色 alert 图标（点击 = 点击字段名，进入同一份字段详情）；② 字段详情页「结果」（`result` + `resultText`）**下方**新增告警框（无标题，图标在正文前），**完整显示、不截断、保留换行**（`white-space: pre-wrap`）。单文件 / 多文件模式都原样保留（拆分、合并、hydrate/hoist 均不裁剪字段键） |
| `resultDetails` | 数组 | 额外结果 `[{label, value}]`（原 `extraResults`） |
| `prints` | 字符串数组 | 相关打印信息（**保留待用**：字段详情页已改为从 `item.logs` 读取按 `channelId` + `sourceId` + `field` 匹配的关联日志行） |

> `valueSrcFmt`（`csv` / `xml`）取代了旧的数字 `srcType`（`1` = XPath、`2` = CSV）：数字在 raw JSON 里不自解释，而 `csv` / `xml` 直接可读。
> 约定：**左侧（EO，来自映射表）永远是 `csv`**，右侧（AO，来自被比较的报文）随所在渠道的 `format`。
> 来源渠道声明表的 `format` 即由该来源比较值侧的 `cmpLeft.valueSrcFmt` 推导（缺省 `csv`）。

> 已移除字段：`eoConverted`（不再需要）、`field.ctxs`（命中上下文现由 `cmpLeft` / `cmpRight` / `cvtLeft` / `cvtRight` / `vdt` 的 `metaCtxs` 取并集）与 `srcType`（已改名 `valueSrcFmt`）。`f` / `t` / `k` 迁移到 `reportChannelDefs[].fieldDefs`；`x` / `aoCsv` / `eo` / `ao` / `eoUnconverted` / `conversionRule` / `validationRule` / `excelMapping` / `excelConversionRule` / `excelValidationRule` 迁移到上述对象；规则对象里的 `ctx`（单数，ctx key 字符串表达式 / id）**已改名 `ctxRaw` 并固定为原始字符串表达式**，`ctxs` **已改名 `metaCtxs`**（`usedCtxKeyDefs` 的 id 引用数组）。
>
> `logs` 为新增字段（与 `prints` 同源：同样是字段比较过程的三行文本，但改为带 `channelId`/`sourceId`/`field` 的日志行，从而能在「完整日志」里定位）——生成器（Java `ValidationJsonGenerator` / JS `lib/sample-data.js`）会同步写 `prints` 与 `item.logs`；**`fields[]` 不新增任何字段**（字段级日志行只在 `item.logs` 里存一份）。

## 6. 批次元数据（`batch-meta.json`）与索引（`batches-index.json`）

批次目录可包含 `batch-meta.json`（可选）与 `report-validation-data.json`（单文件或多文件清单）。扫描器 `lib/scanner.js` 支持两种数据模式：

- 优先读取 `batch-meta.json` 的 `reportEnv` / `dataUrl` / `summary`。
- 否则回退到数据文件（单文件或多文件清单）的顶层 `reportEnv`，item 数量取 `items.length`。

索引 `batches-index.json` 的 `batches[]`（由 `lib/scanner.js` 写入）字段：
`batchId` / `batchName` / `date` / `executedAt` / `formatVersion` / `path` / `reportEnv` / `dataUrl` / `ignoreUrl` / `summary` / `creationType`（`sample` / `user`），以及可选字段：`deleted`（软删除）、`tags`、`favorite`、`argv`（原始命令）、`metaUrl`（批次目录内 `batch-meta.json` 的相对路径，供查看器按需读取扩展内容；仅在文件存在时写入）、`validationErrors`（扫描时数据校验失败项；**有意保留在索引里**，但当前界面尚未展示，只在扫描/启动日志告警）。

> 索引**不写入** `dataMode` / `cwd`（前端从不使用，已移除）；二者如需仍可从对应 `batch-meta.json` 读取。
> 索引也**不写入** `descriptionEx` 正文（避免索引随批次数膨胀）：查看器用 `metaUrl` 懒加载 `batch-meta.json` 后再取该字段，详见 §6.3。

### 6.1 `batch-meta.json` 可选字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `formatVersion` | integer | **API（数据契约）版本**，决定该批次能否被查看器加载、也是扫描 / 启动校验的版本闸门依据：必须在 `config.json` 的 `compatibleApiVersions` 内（默认 `[4]`，由配置驱动而非代码写死）；缺省时扫描器按代码常量 `DEFAULT_API_VERSION`（`4`）填充 |
| `deleted` | boolean | 软删除标记。扫描器**不跳过**该批次，而是写入索引并带 `deleted: true`（默认范围不展示，需切到「全部批次(含已删除)」范围） |
| `favorite` | boolean | 收藏标记（回写元数据，扫描后仍保留） |
| `tags` | string[] | 自定义批次标签。清洗规则（`lib/scanner.js` 的 `sanitizeTags`）：去空白、去重、单个最长 24 字符、最多 12 个；空数组等同未定义 |
| `batchName` | string | 批次名（展示名）。**允许重复**：界面仅告警不阻止；`urls.defaultDataMode` 按名解析时取首个非已删除匹配。经 `POST /api/batch` 回写时去首尾空白、最长 200 字符、不允许为空 |
| `description` | string | 批次描述，支持多行（换行统一为 `\n`，最长 4000 字符）；空值表示清除字段 |
| `ignoreUrl` | string | 批次级忽略配置地址（相对批次目录 / web 根）。扫描器写入索引；查看器 `POST /api/ignore` 按同一地址回写（缺省用 `config.urls.ignore`） |
| `summary` / `commandLine` / `reportEnv` | - | 同原有定义；`summary.items` 以数据文件实际 item 数量为准（扫描时校正） |
| `descriptionEx` | 对象 | 任务说明**扩展内容**（只读）：`{ contentType, plainContent }`，渲染在「任务说明」末尾，见 §6.3 |

> `deleted` / `favorite` / `tags` / `ignoreUrl` 由**查看器与服务端**写入（`POST /api/batch`、`POST /api/ignore`），Java 样例生成器不写这四项；Java 模型 `BatchMeta` 已声明为可选字段（`@JsonInclude(NON_NULL)`，缺失时不序列化）。
> `POST /api/batch` 为**字段级补丁**（只覆盖请求里出现的字段）+ `If-Match` 乐观并发：写前可用 `GET /api/batch?id=<batchId>` 取当前 `batch-meta.json` 的 `etag` 并作为 `ifMatch` 回传，不匹配（或文件已被删除）则 **409** 且不写入，不匹配响应里带回服务端当前 `etag` 供客户端重放一次（详见 [`README.md`](README.md) 的接口表与乐观并发说明）。
> `descriptionEx` 也是可选字段（Java 模型 `DescriptionEx`）：样例生成器（Java / `node tools/generate-sample-data.js --batch`）会写一份 `markDownTable` 示例；查看器与 `POST /api/batch` **都不会修改它**（只读）。

### 6.2 忽略配置（`ignore-config-by-platform.json`）

**默认值为空配置 `{}`**（不忽略任何条目，Java 样例生成器 `ValidationJsonGenerator.generateIgnoreConfig()` 同样输出空 map）；运行时由查看器的「忽略 / 取消忽略 / 批量忽略 / 导入」操作回写。

按「平台」分组，每个平台下三个数组；运行时在 `public/core.js` 中映射为**扁平 key**（`groupedToFlat` 读入 / `flatToGrouped` 导出 / `msgIgnoreKey` 生成）：

| 分组 | 条目字段 | 扁平 key（JSON 数组） |
| --- | --- | --- |
| `warnings` | `channel` / `source` / `scope` / `type` / `level` / `field` | `["warn", platform, channel, source, scope, type, level, field]` |
| `uncomparedXpaths` | `xpath` / `channel` / `source` | `["xpath", xpath, channel, platform, source, ""]` |
| `uncomparedCsvs` | `value` / `channel` / `source` | `["csv", value, channel, platform, source, ""]` |

```json
{
  "OTC-PLATFORM-A": {
    "warnings": [{ "channel": "HKTR", "source": "", "scope": "field", "type": "platformAssertion", "level": "WARN", "field": "notional" }],
    "uncomparedXpaths": [{ "xpath": "/HKTR/foo", "channel": "HKTR", "source": "IRS" }],
    "uncomparedCsvs": []
  }
}
```

- **三种条目均以 `source`（来源渠道）参与 key**，`source` 可能为空（渠道级条目 / 未下发来源时为空串），读取与生成时统一归一化为空串。
- **条目不携带类型字段**：靠所在数组名区分（`warnings` / `uncomparedXpaths` / `uncomparedCsvs`），不存在 `kind`；未比较元素也不写恒空的 `ctx`。历史文件里残留的 `kind` / `ctx` 会被忽略（读入时不看这两个字段），任意一次忽略/取消忽略回写时会随整文件重写而自动消失。
- `platform` 不随消息下发，**跟随 item 注入**（`app.js` 的 `enrichMsg`），key 的平台槽位取当前 item 的 `platform`；因此配置文件按平台分组才能逐平台生效。
- 所有槽位在写入/读取时均归一化为字符串（`|| ''`）：全局未比较条目的 `channel` / `source` 为 `null` 时同样归一为空串，保证「配置文件 → 界面」与「导出 → 重新加载」双向都能命中（key 集合不变）。key 末尾恒为 `""` 的历史保留槽位（对应已废弃的 `ctx` 概念，配置文件中不再作为字段出现）。
- 界面交互：**警告 / 未比较** 选项卡提供逐行「忽略 / 取消忽略」、表头批量忽略，「管理忽略配置」（查看 / 删除），以及「导入 / 导出忽略配置」。
  - **管理（查看 / 删除）**：点击「管理忽略配置」打开模态窗口，按类型分页签查看当前全部忽略项（**警告 / 未比较 XPath / 未比较 CSV**），默认选中入口对应的类型：警告选项卡 → 警告；未比较选项卡 → 有内容的未比较类型（XPath 优先，其次 CSV）。
    - **「忽略条数」列** = **当前 item 内**因该条目被忽略的数据条数（`countIgnoredByKey()`，作用域口径与 `msgIgnoreKey()` 完全一致；不受渠道 / 来源筛选影响）。数据按 item 懒加载，跨 item 统计需拉取全部 item 文件，因此**只统计当前 item**（列头 tooltip 已声明口径；当前 item 内无命中时显示 `—`）。
    - 列表支持**表头排序**与**字段级筛选**（与主列表 / descriptionEx 同一交互）：点击列头三态切换（升序 → 降序 → 原序，箭头 `⇅` / `▲` / `▼`）；列头右侧 `⚲` 打开筛选浮层（列之间 **AND**，有筛选值的列 `⚲` 保持高亮；再次点击同一列 `⚲` 关闭浮层，不改筛选值）；筛选无命中时表格内显示「无匹配条目」。**切换类型页签会关闭筛选浮层并重置排序与筛选**（各类型列数 / 列义不同），关闭窗口同样会关闭浮层。
      - **下拉框式筛选**（默认）：选项 = 「全部」+ 该列在**当前数据中的不同取值**（码位排序，结果确定）+ 当存在空格子时附带的「空值」（哨兵 `FILTER_EMPTY`）；取值按**精确匹配**（大小写不敏感），跨列表如同属下拉框则逐列精确匹配。「忽略条数」列只支持排序、不提供筛选图标（其 `⚲` 不渲染）。
      - **自由输入筛选**（仅字段列：「关联字段」/「元素」）：输入即过滤，按**包含匹配**（大小写不敏感）。
      - 两种规则统一由纯函数 `filterRowsByRules(rows, rules)` 执行（`mode` 为 `exact` / `contains`），行模型与列表一致。
    - **分页**：每页条数 `config.limits.ignoreMgrPageSize`（默认 **10**，无页大小选择器）；**仅当列表条数 > 20** 时才展示表头排序 / 筛选图标（按条数而非页数判定，避免 11~30 条时既不能排序也不能筛选），**仅 1 页时不展示分页控件**。工具隐藏时即便存有排序 / 筛选状态也会被忽略（避免出现无法清除的隐藏行）。切类型 / 排序 / 筛选 / 删除后页码自动收敛（`paginateRows()`）。
    - 该窗口只做**查看与删除**：不做新增（新增请用表格里的「忽略 / 批量忽略」），也不支持编辑条目字段。
    - 删除 = 从内存扁平 key 中移除该条（`removeIgnoreKeys`，纯函数，不修改入参）→ `saveIgnoreConfig()` 回写配置文件（同一套 `POST /api/ignore` + `If-Match` 乐观并发）→ 立即重绘当前数据集（表格、页签计数、批次面板），因此刚被删掉忽略的条目会马上回到列表里。写入失败 / 409 冲突的处理与其它忽略操作一致（顶部提示 + 以服务端为准重新加载）。
  - **导出**：把当前全部忽略项（内存中已加载的完整集合）按本节的**分组格式**下载为 `ignore-config-by-platform.json`（无 `kind`，见下）。导出的内容可直接作为导入文件，也可直接 PUT 给 `POST /api/ignore`。
  - **导入（分部覆盖）**：以导入文件为准，**只覆盖文件中出现的部分**（`warnings` / `uncomparedXpaths` / `uncomparedCsvs`），未出现的部分保持原值 —— 因此可以只导入「忽略警告」或「忽略 CSV」等单个/多个部分（把导出的文件删掉不需要的数组即可）。某一部分出现但数组为空时，该部分被**清空**；空文件 `{}` 视为三部分皆空，即清空全部忽略。
  - 导入只接受**分组格式**：旧版「扁平 key 作为文件内容」的格式会被拒绝（`importLegacyFail`），无任何可识别分组的非空对象会被拒绝（`importShapeFail`），非法 JSON 报 `importFail`（三种失败均不改动当前配置与文件）。
  - 成功后立即 `POST /api/ignore` 回写服务端配置文件，提示按部分列出结果，例如：
    ```
    已分部覆盖导入忽略配置：
    • 警告：2 条
    • 未比较 XPath：未包含，保持不变
    • 未比较 CSV：1 条
    ```
- **持久化（写回）**：忽略 / 取消忽略 / 批量忽略 / 导入会 `POST /api/ignore`（body `{ "url": "<当前生效的配置地址>", "config": { …分组结构… } }`）将配置回写到当前生效的配置文件：
  - `url` 由客户端传入自己**实际加载成功**的地址：全局配置（`config.json` 的 `urls.ignore`），或 `batch-meta.json` 中 `ignoreUrl` 指向的批次级配置（此时读写同一批次下的文件）。客户端会先把地址归一化为**站点根相对路径**，服务端也兼容同源绝对 URL（跨域 / 非 `http(s)` 协议一律 403）。
  - 服务端限定只允许写入 `.json`、且路径必须落在允许的根目录内：非租户模式为 web 根（`public/`），租户模式为租户数据根（`CFG.tenant.dataRoot`，`/tenant/` 前缀会被剥离）。非法路径返回 403，结构不合法返回 400；写入使用原子写（`writeFileAtomic`）。
  - 回写失败（如服务端未更新、路径被拒）时浏览器控制台会告警，并在批次面板顶部提示「忽略配置保存失败」（`ignoreSaveError`）。
  - 与收藏夹（`POST /api/favorites` → `favorites.json`）同一套「按租户隔离 + 原子写入」机制。
  - **乐观并发**：写入响应带 `etag`；客户端把加载时拿到的 `etag` 作为 `ifMatch` 回传，服务端发现文件已被其他会话修改即返回 **409**（不写入）。前端遇到 409 时：**先以服务端为准重新加载并重绘（含打开着的忽略管理窗口），再用新 `etag` 重放一次本次变更（自动重试一次）**；若重试仍冲突，才提示「保存冲突」并停止。这样多会话并发写入不会静默丢失用户的点击。文件不存在时 `etag` 为 `null`，首次写入可省略 `ifMatch`。
  - **跨标签同步**：同一浏览器内多个标签页通过 `BroadcastChannel('report-viewer-ignore')` 广播写入结果（分组配置 + `etag`），其它标签就地更新内存、重绘列表与计数（不再互相撞 409）；不支持 `BroadcastChannel` 时自动降级。此外标签页**回到前台**（`visibilitychange`）时会对配置文件做一次 `etag` 校验，变化才重绘，保证与其它会话（含非本浏览器的会话）最终一致且不靠猜测重载。
- 存储：`localStorage['reportValidationIgnoreConfig.v1']` 保存运行时扁平 key（仅作镜像，加载/切换批次时写入）；刷新时以配置文件为准，文件不可用时回退 localStorage。
- **读取宽松 / 写入严格**：读取端 `normalizeIgnoreConfig()` 仍兼容旧版「扁平 key 对象」格式（老版本导出与本地镜像），但**导入接口不再接受**该格式（`importLegacyFail`），避免静默错配 key。

### 6.3 任务说明扩展内容（`descriptionEx`，只读）

```json
"descriptionEx": {
  "contentType": "markDownTable",
  "plainContent": "| 序号 | 检查项 | 说明 |\n| --- | --- | --- |\n| 1 | 数据接入完整性 | 覆盖 `HKTR` / `JSFA` / `CFTC` |"
}
```

| 键 | 类型 | 说明 |
| --- | --- | --- |
| `contentType` | string | 内容类型（大小写不敏感）。当前支持 `markDownTable`；缺省或未知值按**纯文本**渲染（`descExUnsupported` / `descExBadTable` 提示，不报错、不空白） |
| `plainContent` | string | 内容正文；`markDownTable` 时为 Markdown 表格文本。最长 65536 字符（`core.js` 的 `DESC_EX_MAX_CHARS`），超出截断并提示 |

**渲染与交互**

- 位置：**「任务说明」卡片末尾**（`#taskNote` 内 `.task-note-text` 之后，独立块 `.task-note-descex`），不是批次详情的一部分。
- **视觉定位**：只读描述性内容 —— 弱化配色（`--muted` 文字 + 虚线边框，不使用强调色）、无独立工具条，与主题内容拉开层次。
- 表格能力：
  - **表头字段筛选**：每个列头右侧一个 `⚲` 图标（与主列表字段表的表头筛选完全一致的视觉与交互），点击弹出浮层自由输入框；列之间为 **AND** 关系，输入即就地重绘（不触发整页 `render()`），已生效的列图标高亮；清空输入即取消该列筛选。
  - **列排序**：点击列头标签（升序 → 降序 → 原序；数字列按数值，空值恒排在后），⇅/▲/▼ 提示当前列与方向。
  - **工具显示条件**：数据总页数 `≤ 3`（`core.js` 的 `DESC_EX_TOOLS_MAX_PAGES`）时**不展示**排序与筛选图标，保持纯描述；超过阈值（如样例的 18 行 → 4 页）才出现。
  - **分页**：每页条数 `config.limits.descExPageSize`（默认 **5**）；页码控件位于**表格右侧**，**默认收起**（仅一个 `▸` 三角，点击展开为 `▾`；尺寸与页码按钮同大；无分页时（仅 1 页）不展示）；展开后的页码列位于**折叠三角正下方**，为**简约竖向列**（上一页 / 窗口化页码 / 下一页 / `页码/总页数`）——上一页/下一页**沿用主列表分页的同一字符 `‹` `›` 与同一尺寸与配色，仅用 CSS 旋转 90° 得到上下方向**；无边框/无底色，用主题色（普通页与箭头 `--muted`、当前页 `--accent` 加粗），**不使用白色高亮**；页码多时按窗口显示（`1 … p-1 p p+1 … n`，`core.js` 的 `pageItems`，最多 7 项含省略号）。
- Markdown 支持范围（GFM 子集 + 最小内联格式）：表头 + 分隔行（`---` / `:--:` / `--:`，**仅用于识别表格**）、数据行、`\|` 转义、行内 `` `code` `` / `**bold**` / `*italic*`；**不允许 HTML 直通**（全部先转义），链接与图片不解析。
- 对齐：**单元格与表头统一左对齐**（忽略分隔行中的对齐标记，避免声明与实际渲染不一致）；首/末列有额外左/右侧内边距（默认 14px），避免文字紧贴表格边框。
- 宽度：**按整表的最大内容宽度定宽**（`core.js` 的 `fitColWidths` + `table-layout: fixed`）——列宽在分页切换/排序/筛选时保持不变，单列限制在 56–360px（超出换行），表格总宽 = 各列之和（不强制占满整行，内容超出可用宽度时由外层横向滚动）；页码控件位于**表格右侧**。
- 列数不齐的行按表头列数对齐（补空 / 截断）并给出统计提示；缺少 `|` 的行被忽略并计数；**空行视为表格结束**（其后内容不再解析）。

**数据通路与只读约束**

- 索引只写 `metaUrl`（`batch-meta.json` 的相对路径），**内容不进索引**；查看器在渲染「任务说明」时用 `fetchJSONCached` 懒加载（ETag + IndexedDB 缓存，重复打开不重复下载），失败时提示 `descExLoadFail`。
- **只读**：`POST /api/batch` 的字段白名单（`deleted` / `favorite` / `batchName` / `description` / `tags`）不含 `descriptionEx`，且「编辑批次描述」只读写 `description`；该内容只能由生成器或人工维护 `batch-meta.json`。
- 批次**描述搜索**（批次面板的「描述」筛选）只匹配 `description`，不解析 `descriptionEx`。
- 开关：`config.features.descriptionEx`（**所有配置文件默认 `true`**）；关闭时该块完全不渲染（与未提供 `descriptionEx` 时完全一致）。

**扩展新类型（contentType）**

1. `public/core.js` 增加解析纯函数（如 `parseMarkdownTable` 风格，返回渲染所需数据 + `issues`），并补单测（`test/desc-ex.test.js`）；
2. `public/app.js` 的 `DESC_EX_RENDERERS` 注册渲染器（`parse(raw)` + `render(ctx)`）；
3. 需要时补 i18n 键（3 种语言 1:1）与文档 / 样例数据。

> Java 侧模型：`com.otcc.viewer.model.DescriptionEx`（`contentType` / `plainContent`，`@JsonInclude(NON_NULL)`）；`ValidationConfig.Features.descriptionEx` / `Limits.descExPageSize` 与前端同名同默认值。
