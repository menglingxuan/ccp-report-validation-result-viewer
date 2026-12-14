# 验证任务（新报告验证 / New Validation）

顶栏的 **新报告验证**（英文界面下为 **New Validation**）按钮会打开一块**幻灯片式（deck）画布**，
用来配置并执行外部的**验证任务 CLI**，并把它的终端输出（含 ANSI 彩色）实时显示在查看器里。

入口位置：在顶栏**右侧控件组的最右端**（帮助 `?` / 清除偏好记忆 / 主页之后），
与左侧图标组之间留 20px（控件间距是 10px），形成分组；样式沿用顶栏的白系语言，
但它是这排里**唯一的实心白胶囊**（34px 高、深蓝字、纯文字无图标），靠明度差与体量充当主操作。
按钮文案走 i18n（`taskNewBtn` / 向导标题 `taskWizardTitle`）：简体 **新报告验证**、繁體 **新報告驗證**、
English **New Validation**；HTML 里的英文只是 JS 未执行前的兜底。
显隐要同时满足两个条件：

1. `config.json` 的 `features.taskWizard`（`config.json` / dev / test 默认 `true`，**prod 默认 `false`：目前不对 prod 开放**）；
2. `task-config.json`（prod 为 `task-config-prod.json`，见下文）的 `enabled` 为真且 `cli.command` 已配置
   （否则按钮不出现，不会露一个空跑向导）。

交互形态：

- 一步一屏：每页一个大标题 + 一句话说明，只讲一件事；
- **版式只有两种**（第 1 步以外全部统一，见 `centerSlideHTML`）：
  - 第 1 步「验证路径」：居中大标题 + 一排可选路线卡（圆形图标 / 名称 / 一句话 / 量级胶囊 / 推荐角标）；
  - 其余步骤：居中大标题 + 一句话 + **一张卡片**，卡片里按步骤类型分别是
    「可选卡」（环境：渐变圆标 + 名称 + 副标题，整卡居中，选中 = 强调色描边 + 淡底 + 右上角对勾；**默认不选**）、
    「大号数字 + 输入区」（验证项目：id 计数实时刷新 + textarea + 选择文件行）、
    「复选行」（额外参数：勾选框 + 名称 + 绑定的命令行参数，行间细线）、
    「堆叠字段」（任务信息：小标签在上、控件在下）、
    「提醒清单 + 确认行」（执行前提醒）；
  环境卡片的文字只有 **label + desc**（副标题来自 `steps.env.values[].desc`，如「生产环境」）；
  圆标里的字母取自 **label 的最后一段**（「环境 A」→「A」），并按顺序轮换三档蓝/紫渐变（`tone-1/2/3`）；
  `id`（A / B / C）只是传给命令行的取值，**不作为界面文案**（点选状态靠描边 / 淡底 / 右上角对勾表示）；
- 底部圆点导航（当前页拉长成胶囊，已完成的圆点可点回退）+ 画布左右圆形箭头翻页，顶部不再放进度条；
- 第 2 步起底部常驻命令预览条，跟随所选内容实时刷新（参数不齐显示「待补全」）；
- 翻页动画：前进从右侧切入、后退从左侧切入（`prefers-reduced-motion` 下自动关闭）；
- 键盘：`←` / `→`（或 `PageUp` / `PageDown`）翻页，输入框内不拦截（留给光标）；
- **关闭只有一个入口：右上角的 ✕**。点遮罩 / 按 `ESC` 都不关窗（`app.js` 的 `ESC` 处理遇到
  `.tw-backdrop` 直接返回），避免误点把这一轮填写或已经跑完的结果关掉；
- 点【执行】后画布变成「左侧信息栏 + 终端」两栏，宽度可拖动调整。

这个模块是**独立模块**，与查看器主配置 `config.json` 完全解耦：

| 组成 | 文件 | 说明 |
|------|------|------|
| 配置 | `task-config.json` | 开发 / 测试共用（CLI 命令、步骤↔参数绑定、候选参数、提醒） |
| 配置（prod） | `task-config-prod.json` | prod 专属：显式指定（`--task-config=名字`）> `task-config-<profile>.json` > `task-config-<runType>.json` > `task-config.json` |
| 文案 | `public/task-i18n.json` | 向导 / 顶栏入口 / 配置文字字段的多语言文案（三语齐平） |
| 服务端 | `lib/task-runner.js` | 配置规范化、项目 id 解析、命令行拼接、子进程执行 |
| 接口 | `server.js` → `/api/task/*` | 配置 / 预览 / 执行 / SSE 流 / 取消 / 下载输出 |
| 前端 | `public/task-wizard.js` | 向导（步骤、校验、命令预览、终端面板） |
| 样式 | `public/task-wizard.css` | 只依赖 `themes.css` 的主题变量 |
| ANSI | `public/ansi.js` | SGR 解析 + 流式渲染（`\r` 行内覆盖、颜色、属性） |
| 演示 CLI | `tools/DemoTaskCli.java` | 默认（`java tools/DemoTaskCli.java …`，JDK 11+ 单文件直接跑）；接真实 CLI 后可可删 |
| 演示 CLI（备选） | `tools/demo-task-cli.mjs` | 不想装 JDK 时用：把 `cli.command` 改成 `["node","tools/demo-task-cli.mjs"]` |

### 配置文件怎么选（dev / test / prod / 自定义）

```bash
# ① 显式指定：值像路径就用路径，否则当“配置名” → task-config-<名字>.json
node server.js --task-config=uat            # → task-config-uat.json（名字随意，不限于 prod）
node server.js --task-config task-config-uat.json   # → 同名文件（也支持空格写法）
node server.js --task-config=config/task-x.json     # → 直接当路径
REPORT_VIEWER_TASK_CONFIG=uat node server.js        # 环境变量同样支持“名字”写法
```

```
--task-config=(名字|路径) / REPORT_VIEWER_TASK_CONFIG   ← 显式指定，最高优先级
        ↓ 没指定
task-config-<config>.json     <config> 取自**当前生效的配置文件**：
                              config-uat.json → task-config-uat.json
        ↓ 不存在
task-config-<runType>.json     runType 来自当前生效的 config-*.json
        ↓ 不存在
task-config.json               没有同名配置时共用的默认
```

- **不用显式指定也能自动配对**：用 `--config=uat`（或 `REPORT_VIEWER_CONFIG=uat`）拉起服务时，
  `config-uat.json` 会自动对应 `task-config-uat.json`；没有这个文件才回退 `task-config.json`；
- 启动日志会打一行 `[report-viewer] Task config: <实际使用的文件>`，排查时先看它；
- **显式指定（`--task-config=xxx` / `REPORT_VIEWER_TASK_CONFIG`）但文件不存在或内容坏掉**：
  打印错误（含解析出的文件路径）并**阻止启动**（退出码 1）——指定了配置却静默跑成另一份最容易误判；
- **未显式指定、默认 `task-config.json` 也不存在**：告警 + 「向导禁用」，服务其余功能照常启动
  （批次浏览 / 导出 / 健康总览都不受影响）；
- 任意环境都能有自己的配置：放一份 `task-config-<名字>.json`（配同名的 `config-<名字>.json` 或直接用
  `--task-config=<名字>`），prod 文件里请放**真实 CLI**（示例写的是 `java -jar lib/validation-cli.jar`），
  dev 的演示命令不要带上去。

### 配置文件与多语言（`task-i18n.json`）

「新报告验证」用到的所有界面文案都集中在 `public/task-i18n.json`（站点其余文案仍在 `public/i18n.json`）：

```jsonc
// public/task-i18n.json
{
  "zh-CN": { "taskWizardTitle": "新报告验证", "taskCfgOptForce": "跳过前置校验", … },
  "zh-HK": { … },
  "en":    { … }
}
```

- `app.js` 启动时把这两份字典**按语言合并**，所以 `t('taskXxx')` 一处可达，语言切换逻辑不分叉；
- `task-config.json` / `task-config-prod.json` 里的文字字段（`label` / `desc` / `text` / `placeholder` 等）
  可以写成 **`"i18n:<key>"`**，浏览器按当前语言去 `task-i18n.json` 取词：

```jsonc
{ "id": "force", "label": "i18n:taskCfgOptForce", "type": "bool", "flag": "--force" }
```

- 解析在浏览器侧（`core.js` 的 `localizeTaskConfig`）：服务端下发的仍是原始键，**切语言不用重新请求配置**；
- 写普通字面量也照旧显示；键写错时界面显示**键名本身**（不会把 `i18n:` 前缀漏给用户）；
- 示例配置里所有 `label` / `desc` / `text` 已经是 i18n 键（`taskCfg*`），
  新增配置文案时在 `task-i18n.json` 三种语言里各加一条即可（契约测试会检查三语齐平 + 不缺键）。

## 步骤 ↔ 命令行参数

步骤顺序由 `taskTypes[].steps` 决定，**不同任务类型可以有不同步数**：

| 步骤 id | 内容 | 绑定 |
|---------|------|------|
| `type` | 选择任务类型（下载报告 / 新的验证） | 子命令 `taskTypes[].subcommand` |
| `date` | 报告日期（默认「昨天」） | `steps.date.flag` + `steps.date.joining` |

- `steps.date.defaultOffsetDays`：默认日期相对「今天」的偏移（默认 `-1` = 昨天）；
- `steps.date.timeZone`：算「今天」用的时区（IANA 名称），**默认固定 `Asia/Hong_Kong`**，不再看浏览器 / 本机时区
  （用户机器设成 UTC 等也会按香港时间算「昨天」）；可改成 `Asia/Shanghai` 等；写错时区名时回落到香港时间，不报错；
  向导日期页的说明文案会把这个时区显示出来（`taskDateHint` 里的 `{tz}`）。
| `env` | 环境 A / B / C（**必填，默认不选**：没选不能进下一步，可以回上一步） | `steps.env.flag` + `steps.env.values` + `steps.env.joining` + `steps.env.required` |
| `projects` | 验证项目：多行文本或选择文件，换行/逗号/分号/空格分隔，自动去重；可配多个**选项卡**（每页一个参数名） | `steps.projects.flag`（逗号拼接成一个参数）+ `.joining` + `.subprojects[]` + `.file` |
| `options` | 额外参数：勾选条目 → 按 `type` 展开（开关 / 多选 / 文件），每一项自己绑参数；可按类型专属配置 | `extraOptions[].type` + `.flag` + `.args` + `.joining` + `.separator` + `.pathStyle` + `.pathMode` + `.when` |
| `meta` | 任务名称 / 描述 / 标签（都可选，空则不传） | `steps.meta.{name,desc,tags}.flag` + 各自的 `.joining` |
| `warnings` | 执行前提醒，**不产生任何参数**，需勾选「我已知悉」 | — |

拼出的命令行形如（默认 `joining: "="`，flag 与取值合成一个参数）：

```
<job> <subcommand> --date=2026-12-09 --env=B --projects=P-1,P-2 --task-name=回归 --tags=a,b --force --log-level trace
```

把 `steps.*.joining` 置为 `""` 就是传统的两步写法（`--date 2026-12-09`），换成 `":"` 等分隔符同理。
`extraOptions[]` 的每一项自己描述参数（见下面的「额外参数」一节），不再局限于字面量数组。

## 配置示例

```jsonc
{
  "enabled": true,
  "cli": {
    "alias": "run-report",                          // 展示用命令名：预览/日志/列表以它开头（不参与执行）
    "command": ["java", "tools/DemoTaskCli.java"], // 换成真实 CLI：["java","-jar","validation-cli.jar"]；字符串写法也支持
    "script": "",                                  // 启动脚本（推荐）：自己决定 jar / classpath / JVM 参数；非空时优先于 command
    "launcher": "auto",                            // auto | bash | cmd | powershell | direct（auto 按脚本扩展名推断）
    "bashPath": "",                                // 可选：bash 绝对路径（不填就按 PATH 查）
    "cwd": "",                                     // 空 = 服务进程当前目录（有 script 时默认脚本所在目录）
    "shell": false,                                // .cmd/.bat 请用 script + launcher，不要开 shell:true
    "timeoutMs": 0,                                // >0 时到点自动终止
    "env": {}                                      // 追加环境变量
  },
  "taskTypes": [
    { "id": "download", "label": "下载报告", "desc": "走捷径，直接获取报告文件", "recommended": false,
      "subcommand": ["download"], "steps": ["type", "date", "env", "warnings"],
      "warnings": [{ "id": "overwrite", "level": "warn", "text": "同名报告会被覆盖" }] },
    { "id": "validate", "label": "新的验证", "desc": "完整配置，从零开始验证", "recommended": true,
      "subcommand": ["validate"],
      "steps": ["type", "date", "env", "projects", "options", "meta", "warnings"],
      "warnings": [{ "id": "scope", "level": "warn", "text": "请再次确认验证项目清单" }],
      // 可选：任务类型级 cli 覆盖（与顶层同一套键，默认 {}；同名键盖掉全局）
      "cli": { "alias": "run-validate" },
      // 可选：本类型专属的额外参数（与 warnings 同一个位置）
      "extraOptions": [{ "id": "strict", "label": "严格模式", "type": "bool", "flag": "--strict" }] },
  ],
  "steps": {
    "date": { "flag": "--date", "joining": "=", "defaultOffsetDays": -1, "timeZone": "Asia/Hong_Kong" },
    "env": { "flag": "--env", "joining": "=", "required": true, "default": "", "values": [{ "id": "A", "label": "环境 A", "desc": "生产环境" }, { "id": "B", "label": "环境 B", "desc": "测试环境" }] },
    "projects": {
      "flag": "--projects", "joining": "=", "separator": ",", "required": true, "maxItems": 2000,
      "label": "项目 Id",
      "subprojects": [{ "flag": "--subprojects", "label": "子项目 Id", "desc": "按子项目 id 传递" }],
      "file": { "flag": "--projects-file", "pathStyle": "win", "pathMode": "relative", "expandContent": true }
    },
    "meta": {
      "name": { "flag": "--task-name", "joining": "=", "maxLength": 120 },
      "desc": { "flag": "--task-desc", "joining": "=", "maxLength": 4000 },
      "tags": { "flag": "--tags", "joining": "=", "separator": ",", "maxLength": 200 }
    }
  },
  "extraOptions": [
    { "id": "force", "label": "跳过前置校验", "type": "bool", "flag": "--force" },
    { "id": "trace", "label": "输出调试日志", "type": "bool", "flag": "--log-level", "args": ["trace"], "joining": "" },
    { "id": "platforms", "label": "限定平台", "type": "list", "flag": "--platforms", "args": ["OTC", "HKTR", "CFTC"], "separator": "," },
    { "id": "ignoreFile", "label": "自定义忽略清单", "type": "file", "flag": "--ignore-file", "pathStyle": "win", "pathMode": "relative" }
  ],
  "warnings": [{ "id": "envC", "level": "warn", "text": "环境 C 指向生产数据", "when": ["validate"] }],
  "limits": { "maxOutputBytes": 5242880, "allowConcurrent": false }
}
```

几点约定：

- `label` / `text` 这类文字字段可以写**字面量**，也可以写成 `"i18n:<key>"`（键在 `task-i18n.json`，见下面的「配置文件与多语言」）；
- `steps.env.required`（默认 `true`）+ `steps.env.default`（默认空）是两个独立旋钮：
  - `default` 为空 → 打开向导时**不预选**环境；`required` 为真时没选就**不能进入下一步**
    （「上一步」仍可用），执行也会被拒绝（`code: "env"`，预览里算「待补全」）；
  - 想强制某个环境：把 `default` 写成该 id（如 `"A"`），向导会预选；
  - 环境可留空：`required: false`，此时留空的命令里**不带** `--env`；
- `steps.*.joining`（含 `meta` 的三个子对象）控制 **flag 与取值的拼接方式**，默认 `"="`：
  - `"="` → `--date=2026-12-09`（一个参数，推荐：值里带空格 / 冒号也不会被拆开）；
  - `""`（空串或纯空白）→ `--date 2026-12-09`（两个参数）；
  - 其他分隔符按需（如 `":"` → `--date:2026-12-09`）；非字符串 / 带控制字符的值会被归一到默认值；
  - 只作用于 `steps`，`extraOptions[].args` 与 `subcommand` 是字面量数组，原样传递；
- 提醒两种写法，都是「只影响展示、不产生参数」：
  - 全局 `warnings[]`：`when` 写任务类型 id 表示只对该类型显示，空数组 = 所有类型；
  - 类型内的 `taskTypes[].warnings[]`：跟着该类型走，与其它类型**完全分开配置**（例如下载报告的
    「同名文件会被覆盖」只出现在下载报告里）。两者在 `warnings` 步骤里合并展示；
- **`errors[]`（错误消息）**：与 `warnings` 同形状、同一套合并规则（全局 `when` 圈定类型 + 类型内
  `taskTypes[].errors[]`），只是**没有 `level`**、行样式是红色 + `✕` 图标，并且**永远排在 warnings 前面**：

```jsonc
"errors": [
  { "id": "prodData", "text": "环境 C 指向生产数据，请再次确认", "when": ["validate"] }
],
"taskTypes": [
  { "id": "validate", "errors": [{ "id": "scope", "text": "验证项目清单有误将直接污染批次数据" }] }
]
```

- 只要该类型包含 `warnings` 步骤、且解析出至少一条**提醒或错误**，就必须勾选「我已知悉」才能执行
  （`errors` 同样参与确认门槛，但不阻止执行）；
- `limits.allowConcurrent` 默认 `false`：同一时间只允许一个任务；
- `cli.command` 与 `cli.script` 都为空时向导会显示「尚未配置 CLI」，前端入口不出现。

### 验证项目的选项卡（`steps.projects.subprojects`）

输入框上方的选项卡就是「同一个多行文本框 + 换一个参数名」。选项卡只显示 `label`（参数名只写进 `data-tw-projtab` / 悬停提示，界面上不出现），
样式是**贴在输入框上边框上的页签**（选中的那个与输入框连通，没有整条下划线）。

```jsonc
"projects": {
  "flag": "--projects",            // 父项的参数名 = 第一个选项卡（默认值）
  "label": "项目 Id",             // 第一个选项卡的标题（留空用步骤名兜底）
  "subprojects": [                 // 额外选项卡：每项一处参数名
    {
      "flag": "--subprojects", "label": "子项目 Id", "desc": "按子项目 id 传递",
      // 可选：这个选项卡单独绑定的文件参数（不写就回落父级 projects.file）
      "file": { "flag": "--subprojects-file", "pathStyle": "linux", "pathMode": "absolute", "expandContent": false }
    }
  ],
  "file": { "flag": "--projects-file", "pathStyle": "win", "pathMode": "relative" }
}
```

| 字段 | 作用 |
|---|---|
| `label` | 第一个选项卡（父项 `flag`）的标题；只有一项时不画切换条 |
| `subprojects[].flag` | 切到这个选项卡时用的参数名；与父项同名、重复、为空的项会被丢掉 |
| `subprojects[].label` | 选项卡标题（界面上显示的就是它），留空 = 直接用 `flag` |
| `subprojects[].desc` | 选项卡的悬停提示（`title`），不再占界面版面 |
| `subprojects[].file` | 可选，形状与 `steps.projects.file` 完全一致；**当前选项卡配了就用它的**（参数名 / 路径风格都跟着变），没配才回落 `steps.projects.file` |

- **只发送当前选项卡的 id**，参数名跟着选项卡变（`--projects=P-1,P-2` ⇄ `--subprojects=P-1,P-2`），不会两个参数一起带；
  （如果选了文件且该层配了 `file.flag`，连这个 id 参数也不出，只出文件参数 —— 见下一节）
- 每个选项卡的输入内容各自保存，来回切不会串；`required` / `maxItems` / 校验规则对当前选项卡生效；
- 命令预览始终显示当前选项卡拼出的那个参数，不会「默默丢掉选的东西」。

### 选择文件单独绑参数（`steps.projects.file`）

| 字段 | 默认 | 作用 |
|---|---|---|
| `flag` | 空 | 非空时这个文件会作为一个独立参数传递；为空则只把文件内容读进输入框 |
| `expandContent` | `true` | 传给命令行的是**文件内容**（按输入框规则拆开、去重，再用 `projects.separator` 连起来，如 `--projects-file=12121,234235`）；`false` 时才传文件名 / 路径（这时才出现可编辑的路径框） |
| `pathStyle` | `"win"` | 分隔符风格：`win` → `dir\sub\ids.txt`，`linux` → `dir/sub/ids.txt`（仅 `expandContent: false` 时用） |
| `pathMode` | `"relative"` | `relative` → 相对 `cli.cwd`（已给相对路径的保持原样）；`absolute` → 相对 `cli.cwd` 解析成绝对路径（仅 `expandContent: false` 时用） |

- 选完文件后：`expandContent: false` 时路径框先填**文件名**（相对路径，可手改）；默认（`true`）不给路径框（路径不进命令行，显示文件名即可）；
- **选了文件且配了 `file.flag` 时，`file.flag` 顶掉 `projects.flag` / `subprojects.flag`**：命令行只出文件参数
  （`--projects-file=…` 或 `subprojects[].file.flag`），不再同时带 `--projects=` / `--subprojects=` 的 id 列表；
  `file.flag` 为空（含 subproject 没配 file 且父级也没配）、或（`expandContent: false` 时）路径为空 / 清洗后为空 → 回落成 id 列表参数；
- 没选文件（路径为空）→ 不管 `expandContent` 是什么，都还是传 `--projects=` / `--subprojects=` 的 id 列表；
- 选项卡（`subprojects[].file`）配了自己的 `file` 时，这个文件参数改用它那一份（`flag` / `expandContent` / `pathStyle` / `pathMode` 都按它算）；
  没配该字段的选项卡仍用这里的 `projects.file`；配了但 `flag` 为空 → 该选项卡不把文件当参数传，只读内容进输入框；
- 留空 = 不带这个参数（它**不是必填**，不影响「命令是否完整」）；
- 路径里的控制字符会被剔除、长度封顶 500；还是没走到 `projects` 这一步时，预览里也不会出现它。

### 额外参数（`extraOptions[]`）

「额外参数」这一步永远是**一行行复选框**；勾选后按该项的 `type` 展开子面板：

```jsonc
"extraOptions": [
  { "id": "force",  "label": "跳过前置校验", "desc": "不跑前置校验，直接执行任务", "type": "bool", "flag": "--force" },
  { "id": "trace",  "label": "输出调试日志", "type": "bool", "flag": "--log-level", "args": ["trace"], "joining": "" },
  { "id": "platforms", "label": "限定平台", "type": "list", "flag": "--platforms",
    "args": ["OTC", "HKTR", "CFTC"], "separator": "," },
  { "id": "ignoreFile", "label": "自定义忽略清单", "type": "file", "flag": "--ignore-file",
    "pathStyle": "win", "pathMode": "relative" },
  { "id": "since", "label": "起始日期", "type": "date", "flag": "--since" },
  { "id": "note",  "label": "备注", "type": "input", "flag": "--note", "maxLength": 200, "default": "回归" },
  { "id": "scopes", "label": "限定范围", "type": "text", "flag": "--scopes", "separator": "," }
]
```

| `type` | UI（勾选后展开） | 拼出的参数 |
|---|---|---|
| `bool`（默认） | 无子面板 | `--force`；带 `args` 时 `--log-level trace` |
| `list` | 候选值胶囊多选 | `--platforms=OTC,HKTR`（`separator` 连接；一个没选就不带） |
| `file` | 选择文件 + 可编辑路径框 | `--ignore-file=data\ids.txt`（按 `pathStyle` / `pathMode`） |
| `date` | 原生日期框 | `--since=2026-12-01`（只收 `YYYY-MM-DD`，格式不对就不带） |
| `input` | 单行文本框 | `--note=回归`（控制字符变空格、`trim`、截到 `maxLength`） |
| `text` | 多行文本框 | `--scopes=CN,HK`（逐行去空后用 `separator` 连接，默认上限 4000） |

| 字段 | 默认 | 作用 |
|---|---|---|
| `id` | `opt1`… | 提交时用的键（前端不认识参数名，只传 `id → 值`） |
| `label` | = `id` | 显示名称。**不要再重复写参数名**，右侧已经显示了 `--xxx` |
| `desc` | 空 | 可选副标题：配了就在 `label` 下一行显示一行小字说明；不写 / 空串则保持原来的单行样式。同样支持 `i18n:<key>`，不进命令行 |
| `type` | `"bool"` | `bool` / `list` / `file` / `date` / `input` / `text`（见下表） |
| `flag` | 必填 | 参数名（`--log-level`）。没有参数名的项会被丢弃 |
| `joining` | `"="` | flag 与取值之间的拼接符；`""` → 两段式（`--log-level trace`） |
| `args` | — | `bool`：跟在 flag 后的字面量（第一个按 `joining` 拼上）；`list`：候选值（字符串或 `{ value, label }`） |
| `separator` | `","` | `list` / `text` 专用：多个值之间的连接符 |
| `pathStyle` | `"win"` | `file` 专用：`win` → `data\ids.txt`，`linux` → `data/ids.txt` |
| `pathMode` | `"relative"` | `file` 专用：`relative` 保持相对（绝对路径转为相对 `cli.cwd`）；`absolute` 相对 `cli.cwd` 解析成绝对 |
| `default` | 空 | `date` / `input` / `text` 专用：勾选时预填的值 |
| `maxLength` | `200`（`text` 为 `4000`） | `input` / `text` 专用：长度上限 |
| `placeholder` | 空 | `input` / `text` 专用：输入框占位文案（字面量或 `i18n:<key>`，留空用内置文案） |
| `when` | `[]` | 全局项专用：只对哪些任务类型生效（空 = 全部） |

对应的命令行（勾选 `force` + `trace`，`platforms` 选 OTC/HKTR，`ignoreFile` 填 `data/ids.txt`）：

```
run-report validate … --force --log-level trace --platforms=OTC,HKTR --ignore-file=data\ids.txt
```

- 追加顺序恒为**配置里的顺序**，与勾选顺序无关；
- `list` 没勾任何候选值、`file` 留空、`date` / `input` / `text` 没填 → 这一项**不带参数**；
  `list` 只认配置里列出的候选值、`date` 只收 `YYYY-MM-DD`（前端不能自造参数）；
- `file` 的子面板是「选择文件 + 可编辑路径框」，选完先把文件名填好，再手动补目录即可；
- `input` 是单行（换行会被压成空格），`text` 是多行（逐行去空后用 `separator` 连接）；两者都截到 `maxLength`；
- 兼容旧写法：只在 `args` 里写一串字面量参数（如 `["--log-level","trace"]`）仍照旧拼，
  等价于 `flag = args[0]`、剩下的当 `args`、`joining = ""`。

#### 每个任务类型自己的额外参数

和 `warnings` 一样，**额外参数可以写在任务类型里**，于是「下载报告」和「新的验证」各有一套：

```jsonc
{
  "taskTypes": [
    { "id": "download", "steps": ["type", "date", "env", "options"],
      "extraOptions": [{ "id": "zip", "label": "保留压缩包", "type": "bool", "flag": "--zip" }] },
    { "id": "validate", "steps": ["type", "date", "env", "projects", "options", "meta", "warnings"],
      "extraOptions": [{ "id": "strict", "label": "严格模式", "type": "bool", "flag": "--strict" }] }
  ],
  "extraOptions": [
    { "id": "force", "label": "跳过前置校验", "type": "bool", "flag": "--force" },            // 所有类型
    { "id": "keep",  "label": "保留报告文件", "type": "bool", "flag": "--keep", "when": ["download"] } // 只给下载报告
  ]
}
```

- 某个类型实际可用的项 = **全局里 `when` 命中它的** + **类型自带的**（顺序即命令行顺序）；
  `when` 为空数组 / 不写 = 所有类型都可用；
- 同 `id` 时**类型自带的覆盖全局那项**（命令里只出现一次，方便某一类改用不同参数名）；
- 类型要显示这些项，`taskTypes[].steps` 里必须包含 `"options"`；没这个步骤的类型即使配了也不会出现、也不会拼进命令；
- 向导切换路线时会清空上一轮勾选的额外参数，避免把不属于该类型的参数带出去。

### 第一步的「验证路径」卡片（`taskTypes[].desc` / `recommended`）

第一步是**卡片式路径选择**（居中大标题 + 两张卡片，背景两条淡色虚线把两条路线汇到底部）：

| 字段 | 作用 |
|---|---|
| `label` | 卡片标题（如「下载报告」） |
| `desc` | 卡片标题下方的一句话（如「走捷径，直接获取报告文件」）；留空则不显示该行 |
| `recommended` | 三态、**按任务类型判**：`true` → 该卡片带「★ 推荐路线」角标并换强调色；`false` → 不显示；**允许多条同时为推荐**。全都没写（`null`）时才按步数最多的一条兜底；只有一条类型时不显示角标 |
| `steps` 长度 | 卡片底部胶囊：`≤ 4` 步显示「轻量 · N 步」，否则「完整 · N 步」 |
| `rescanAfterRun` | `true` 时该类任务跑完，结果页终端底栏给一颗【重新扫描批次】（默认 false；**验证类默认打开**，纯下载 / 归档类不写） |

三个文案（标题 / 说明 / 提示语）走 i18n：`taskPathTitle` / `taskPathLead` / `taskPathHint`（都在 `task-i18n.json`）；
卡片的 label / desc 与提醒文本一样，可以写字面量，也可以写 `i18n:<key>`。

### 结果页按钮开关（`ui.*`）

结果页左栏的三颗按钮都能关掉（不写 = 显示，只有显式 `false` 才隐藏）：

| 字段 | 作用 |
|---|---|
| `ui.copyOutput` | 是否显示【复制输出】 |
| `ui.downloadOutput` | 是否显示【下载输出】 |
| `taskTypes[].rescanAfterRun` | 是否显示【重新扫描批次】（见上表，按任务类型分开） |

`task-config-prod.json` 里默认三颗全关（prod 环境不希望把终端输出带出去，也不需要用户手动重扫）；
`task-config.json`（dev / test）里三颗都开着。隐藏后对应的接口仍在，只是界面上没入口。

### 命令别名（`cli.alias`）

界面上的预览 / 运行日志 / 任务列表都以**别名**开头，而不是 `java -jar xxx.jar`：

| 位置 | 内容 |
|---|---|
| `display`（预览 / `task.display`） | `run-report validate --date 2026-12-09 --env B --projects P-1,P-2` |
| `argv`（真正执行，仅接口/诊断可见） | `["java","-jar","validation-cli.jar","validate","--date",...]` 或 `["bash","run-report.sh","validate",...]` |

- 别名只替换**命令前缀**（`cli.command` / `cli.script` 整段），子命令与各步骤参数照旧；
- 只允许字母开头的字母/数字/`_`/`-`（≤ 64），不合法会被忽略并在启动日志里提示；
- 没配别名时 `display` 与 `argv` 一致（与旧版行为完全相同）；
- 任务类型可单独覆盖：`taskTypes[].cli.alias`（默认 `"cli": {}`，见下一节「任务类型级 cli 覆盖」）。

### 任务类型级 cli 覆盖（`taskTypes[].cli`）

每个任务类型都可以带一份 `cli`，**键与顶层 `cli` 完全一致**，默认 `"cli": {}`（= 不覆盖，全部继承）：

```jsonc
{
  "cli": { "command": ["java","-jar","validation-cli.jar"], "alias": "run-report", "env": { "TZ": "UTC" }, "timeoutMs": 0 },
  "taskTypes": [
    { "id": "download", "cli": {} },                                   // 默认：全继承
    { "id": "validate", "cli": { "alias": "run-validate",         // 同名键盖掉全局
                                    "command": ["java","-jar","strict-cli.jar"],
                                    "env": { "TZ": "Asia/Shanghai" },   // env 按键合并
                                    "timeoutMs": 3600000 } }
  ]
}
```

| 键 | 规则 |
|---|---|
| `command` / `script` | 显式给出即覆盖。**只给 `command` 而没给 `script` → 不再沿用全局的启动脚本**（否则 script 会一直压着 command）；只给 `script` 则用它 |
| `alias` | 覆盖预览 / 日志里的命令前缀；非法名忽略（继续继承全局） |
| `cwd` / `launcher` / `bashPath` | 覆盖；`cwd: ""` 表示回到进程当前目录 |
| `shell` | 布尔，显式 `false` 也能盖掉全局的 `true` |
| `timeoutMs` | 覆盖；`0` = 这一类不限时（即使全局设了超时） |
| `env` | **按键合并**：类型级的同名键覆盖全局，其余保留 |

- 顶层 `cli` 不配也行：只要某个类型自己配了 `command` / `script`，`configured` 就算真，向导入口照常出现；
- 执行时用的就是**合并后的 cli**（`cwd` / `env` / `shell` / `timeoutMs` / `bashPath` 全按类型级生效），
  不只是展示串；
- `task-config.json` 里两个类型都是 `"cli": {}`；`task-config-prod.json` 的 `validate` 给了一份真实覆盖示例
  （`alias: run-validate` + `timeoutMs` + `env.TZ`）。

### 启动脚本（`cli.script` / `cli.launcher`）

jar 名字、`-classpath`、JVM 参数、日志开关这类东西交给**启动脚本**决定，配置里只写脚本路径：

```jsonc
"cli": { "alias": "run-report", "script": "tools/run-report.sh", "launcher": "auto" }
```

| 脚本扩展名（`launcher: "auto"`） | 实际启动方式 | 说明 |
|---|---|---|
| `.sh` / `.bash` | `bash <script> <args...>` | git-bash / WSL / Linux 均可；参数带空格也安全 |
| `.ps1` | `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command <固定前奏>` | 脚本路径与参数走环境变量 `RV_TASK_SCRIPT` / `RV_TASK_ARGS`（JSON），`-Command` 里不含用户输入；前奏顺手把 `[Console]::OutputEncoding` 切成 UTF-8（PS 5.1 默认 gb2312，否则中文日志乱码） |
| `.bat` / `.cmd` | `cmd /d /s /c "\"<script>\" \"<arg>\" ..."` | 自己按 cmd 规则加引号 + `windowsVerbatimArguments`（否则带空格的路径/参数会被拆开）；批量里想拿到无引号参数用 `%~1` |
| 无扩展名（如 `gradlew`） | Windows：有同名 `.bat` → cmd；否则 bash | Linux / macOS 一律按 `bash` |
| 其它扩展名 / `launcher: "direct"` | `<script> <args...>` | 脚本本身就是可执行文件（.exe 等） |

其它约定：
- `script` 与 `command` 同时配置时**以 script 为准**（启动日志会提醒）；
- 脚本路径相对 `cli.cwd`（为空则相对服务进程 cwd，并**默认以脚本所在目录作为工作目录**）；
- 启动前预检：脚本不存在 → `script_not_found`；启动器缺失（如服务器没有 bash）→ `launcher_unavailable`，
  两者都是可读错误，不会等到子进程报 ENOENT；bash 路径可用 `cli.bashPath` 指定；
- `.cmd/.bat` **不要**开场 `shell: true`：那条路会拼字符串（`&` / 空格会拆参数），也是 Node 的已弃用用法。

### `.sh` 脚本里别用 alias

`.sh` 是按 `bash <script> <args...>` 启动的（**非交互、非 login**），bash 在这种模式下不展开 alias，脚本里 `alias x=...` 再调 `x` 会报 `x: command not found`；
解法：用函数代替 alias，或在定义前加 `shopt -s expand_aliases`（定义须在使用它的那行之前）。

### 配置文件位置

```text
--task-config=(名字|路径) / REPORT_VIEWER_TASK_CONFIG   ← 显式指定（缺失即报错、阻止启动）
        ↓ 未指定
task-config-<config>.json     与当前生效的 config-<config>.json 同名配对
        ↓ 不存在
task-config-<runType>.json    runType 取自当前生效的配置
        ↓ 不存在
src/task-config.json          共用默认
```

- 显式指定但文件不存在 / 解析失败 → 打印错误（含解析出的路径）并**退出码 1，不启动**；
- 未显式指定且一路都找不到 → 告警 + 「向导禁用」，服务其余功能照常启动（不影响查看器其它功能）。

完整示例与取舍见上文「配置文件怎么选（dev / test / prod / 自定义）」。

## 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/task/config` | 浏览器侧视图（**不含** `cli`：命令、工作目录、环境变量不下发） |
| POST | `/api/task/preview` | 返回将要执行的 `argv`、展示用的 `display`（配了 `cli.alias` 时以别名开头）与 `alias`，与真正执行完全同源 |
| POST | `/api/task/run` | 启动任务，返回 `id` / `display` / `argv` / `alias`；`warnings` 步骤存在时必须带 `acknowledged:true` |
| GET | `/api/task/stream?id=` | SSE：`snapshot`（含已有输出）→ `chunk`（原文，保留 ANSI）→ `exit` |
| POST | `/api/task/cancel` | 终止进程树（Windows 用 `taskkill /T /F`） |
| GET | `/api/task/log?id=` | 下载原始输出（含 ANSI） |

请求体只携带「选了哪几项 + 文本」，**命令行一律由服务端按配置拼**，浏览器无法构造任意参数。

## 执行期间的行为

- 画布切换成两栏：左「信息卡」+ 右「终端卡片」，整体宽度 = `min(80vw, 侧栏 300px + 终端列)`；
  进入结果视图时终端列默认拉到上限（整体 = 80vw），用户拖过分隔条后才按自定义宽度；
- 左栏自上而下：状态胶囊 → 任务 id（可单独复制）→ 本次参数（`<dl>` 定义表，行间细线）→
  **执行结果**（用时 / 退出码 / 输出行数，跑完后出现）→ 将执行的命令 → 底部操作按钮；
  内容区（`.tw-side-body`）自己滚动、操作按钮固定在最下方——内容多时按钮不会被顶出视线，
  内容少时也不会在中间留出一条空洞；
- 右栏是**深色终端卡片**（圆角 + 四周 14px 留白 + 浅色底衬托），卡内分三段：
  深色顶栏（红黄绿点 + `终端输出` + 运行中/成功/失败 + 【停止】）、输出区、底栏（用时 / 退出码 / 刷新）；
- 拖动分隔条改的是**终端列宽**（420–1400px，且整体不超 80vw），窗口宽度跟着伸缩，窗口变小时自动收回；
- **执行中**整窗锁定：✕ / Tab / 已握焦点的控件都无效，只留【停止】；
  执行结束后 ✕ 恢复可用，底部只留【再执行一次】（不再提供第二个「关闭」按钮）；
- 输出超过 `limits.maxOutputBytes` 会被截断并提示（浏览器侧另有 40 万字符的 DOM 上限）；
- **超时**（`cli.timeoutMs` 到点）与手动【停止】是两个不同状态：超时 → `status: "timeout"`，
  顶栏显示 `⏱ 超时`、底栏提示「超过 N ms 未结束，已终止」，输出里也会追加一行 `[超时] …`；
  手动停止才是 `status: "cancelled"`（`■ 已取消`）。`summary.json` 里另有 `timedOut` / `timeoutMs`；
- 日志落盘：`<数据根>/tasks/<taskId>/output.log`（原始 ANSI 文本）与 `summary.json`；
- 结束时若该任务类型配了 `rescanAfterRun: true`（dev/test 的「新的验证」打开，prod 关闭），终端底栏多一颗
  【重新扫描批次】——它走的是 `/scan` 全量扫描后重读索引（会重写 `batches-index.json`），
  不是“只刷新页面”；没配这个字段的类型不显示，避免验证一次就白扫一遍盘。
- **CRLF**：Windows CLI 默认输出的 `\r\n` 按换行处理，只有裸 `\r` 才是「行内覆盖」——
  否则 java / cmd 工具的输出会被整行清空（`public/ansi.js` 有回归测试）。

## 交互（PPT 式向导）

- 一页一件事：标题 + 一句话说明 + 一张卡片（可选卡 / 大号数字 + 输入区 / 复选行 / 字段 / 提醒）；
- 翻页用画布左右两侧的圆形箭头或键盘 `←` `→` `PageUp` `PageDown`，末页右箭头变成 `▶`（执行）；
- **执行只有两个入口**：末页的 `▶` 导航键，或直接按 `Enter`（只在末页、校验通过且预览已就绪时生效；
  多行文本框里 `Enter` 仍是换行，焦点在按钮上时交给原生点击）。底栏不再放重复的「执行」按钮；
- **一步就能定下来的页选完自动前进**：第一步的「验证路径」卡片、第二步的「日期」、第三步的「环境」，点中即滑到下一页
  （当帧就切，不留等待）。日期页四种方式：点「昨天 / 今天 / 前天」、日历里选一个 → 立刻前进；
  **手动键入日期则要等失焦（或按 `↲`）**才前进——浏览器日期框是分段的，填完「月」就已是合法日期，
  若此时就翻页根本输不完完整日期（逐字键入时 `change` 只落值，不翻页）；清空 / 填一半则留在本页并提示；
  年份只收 4 位：日期框带 `max="9999-12-31"`，另有 `clampDateInput()` 把 6 位年份（`202612-12-13`）截回前 4 位；
  **年份下限 2020**（`MIN_DATE_YEAR`）：早于 2020 时日期框上方那行小标签就地变红，写「年份需为 2020 年及以后」，
  下一步按钮同时禁用（打字时即时出现，不需要等失焦）；
- 翻页过渡：新页横向滑入 + 页内元素错峰上浮，旧页克隆成残影原地淡出（交叉溶解，不再闪白）；
  系统开了「减少动态效果」时全部关掉；
- 步骤进度只保留底部圆点（可点击直达已解锁步骤），顶部不再重复进度条；
- **多条目自适应**（配置里条目变多时不用改样式）：
  - 任务类型 > 3 条：路径页切「紧凑版式」——4 列小卡（`minmax(186px, 232px)`）、小图标、
    去掉只对两条路线成立的虚线装饰，副标题换成「每条路线的参数和步骤各不相同」；
  - 环境 > 4 个：环境卡改成定宽换行网格（`flex: 0 1 176px`，最后一行也居中），小圆标 + 小字号，
    8 个环境正好 4×2 一屏放完；
  - **额外参数列表限高**（`.tw-opts` 的 `max-height: min(44vh, 300px)` + 自己纵向滚）：条目再多也不会把卡片顶出舞台、
    压到下方的命令预览条上；整页（`.tw-slide.is-center`）允许压缩，卡片才能真正收缩；
  - 再多就纵向滚动（`.tw-body` 自己滚，滚动条位置永久预留，翻页不会左右跳）；
- 关窗只认右上角的 ✕（点遮罩 / `ESC` 都不关，执行中也一样）；
- **从第 2 步起底部常驻命令预览条**，改日期 / 环境 / 项目 / 附加参数都会即时刷新；参数不齐时显示
  「待补全」标签并列出缺失项（预览走 `/api/task/preview` 的 `partial` 模式，不报错）。
  命令条本身单行省略，鼠标悬停的 `title` 是「将执行的命令：<完整命令>」；**被省略时命令文字可以点** ——
  点一下**在鼠标位置**弹出完整命令（复用主列表长文本那个 `.val-panel` 浮层：可拉伸、右上角可复制；
  光标右边/下边放不下时会自动翻到左侧/上方并夹在视口内），再点一次 / 按 `Esc` / 点外面 / 翻页都会收起；
  没有溢出时点了不弹；
  配色全部由主题变量推导：浅色主题是一层很淡的强调色浅底（脚注卡），深色主题是比画布暗一级的
  `--surface-2`（凹陷的代码条，和输入框同层），不再写死深色 —— 暖色 / 森林 / 海洋等主题下也协调。
  结果页的终端面板同理：浅色主题用「主题墨色 + 一点强调色」压出深底（不描外框，靠明暗差立住），
  深色主题用 `--surface-2` 做微凹陷 + `--border` 描边（保持深底以保证 ANSI 亮色可读，色相跟随主题）。
  - 预览**只拼「已经走到过」的步骤**：第 2 步（日期）不会出现 `--env`，即使环境有默认值；
    从后面的步骤退回前面时仍保留（前端传的是「最大已到达步序」，只增不减），
    没走到的步骤也算「待补全」；
  - 真正执行时忽略这个进度字段，仍是**完整命令 + 严格校验**（前端少报不会放松校验）。

## ANSI 支持范围

已实现：`30-37 / 90-97` 前景、`40-47 / 100-107` 背景、`38;5;n` / `38;2;r;g;b`、粗体 / 暗淡 /
斜体 / 下划线 / 反色及其复位、`\r` 行内覆盖（进度条）、清行类 CSI 丢弃。
未实现：光标定位 / 清屏 / 多屏缓冲（在 `<pre>` 里没有对应语义，直接忽略）。
