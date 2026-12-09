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
2. `task-config.json` 的 `enabled` 为真且 `cli.command` 已配置（否则按钮不出现，不会露一个空跑向导）。

交互形态：

- 一步一屏：每页一个大标题 + 一句话说明，只讲一件事；
- **选择类步骤（任务类型 / 日期 / 环境）用分栏卡片布局**：左侧图标 + 标题 + 一句话说明（右侧一条细线与选项隔开），
  右侧是整块可点的大卡片（圆形字符 + 名称 + 副标题，选中 = 强调色描边 + 淡底 + 右上角对勾）；
  卡片区会纵向撑满并根据列数分档封顶（两张 400px / 三张及日期页 340px），避免大片空白也不被拉成细长条；
  环境卡片的副标题来自 `steps.env.values[].desc`（如「生产环境」）；
- 底部圆点导航（当前页拉长成胶囊，已完成的圆点可点回退）+ 画布左右圆形箭头翻页，顶部不再放进度条；
- 第 2 步起底部常驻命令预览条，跟随所选内容实时刷新（参数不齐显示「待补全」）；
- 翻页动画：前进从右侧切入、后退从左侧切入（`prefers-reduced-motion` 下自动关闭）；
- 键盘：`←` / `→`（或 `PageUp` / `PageDown`）翻页，输入框内不拦截（留给光标）；
- 底部左侧「已选摘要」胶囊实时显示当前类型 / 日期 / 环境 / 项目数；
- 点【执行】后画布变成「左侧信息栏 + 终端」两栏，宽度可拖动调整。

这个模块是**独立模块**，与查看器主配置 `config.json` 完全解耦：

| 组成 | 文件 | 说明 |
|------|------|------|
| 配置 | `task-config.json` | 独立配置文件（CLI 命令、步骤↔参数绑定、候选参数、提醒） |
| 服务端 | `lib/task-runner.js` | 配置规范化、项目 id 解析、命令行拼接、子进程执行 |
| 接口 | `server.js` → `/api/task/*` | 配置 / 预览 / 执行 / SSE 流 / 取消 / 下载输出 |
| 前端 | `public/task-wizard.js` | 向导（步骤、校验、命令预览、终端面板） |
| 样式 | `public/task-wizard.css` | 只依赖 `themes.css` 的主题变量 |
| ANSI | `public/ansi.js` | SGR 解析 + 流式渲染（`\r` 行内覆盖、颜色、属性） |
| 演示 CLI | `tools/DemoTaskCli.java` | 默认（`java tools/DemoTaskCli.java …`，JDK 11+ 单文件直接跑）；接真实 CLI 后可可删 |
| 演示 CLI（备选） | `tools/demo-task-cli.mjs` | 不想装 JDK 时用：把 `cli.command` 改成 `["node","tools/demo-task-cli.mjs"]` |

## 步骤 ↔ 命令行参数

步骤顺序由 `taskTypes[].steps` 决定，**不同任务类型可以有不同步数**：

| 步骤 id | 内容 | 绑定 |
|---------|------|------|
| `type` | 选择任务类型（下载报告 / 新的验证） | 子命令 `taskTypes[].subcommand` |
| `date` | 报告日期（默认「昨天」） | `steps.date.flag` |
| `env` | 环境 A / B / C | `steps.env.flag` + `steps.env.values` |
| `projects` | 验证项目：多行文本或选择文件，换行/逗号/分号/空格分隔，自动去重 | `steps.projects.flag`（逗号拼接成一个参数） |
| `options` | 额外参数：勾选条目 → 各自绑定一组命令行参数 | `extraOptions[].args` |
| `meta` | 任务名称 / 描述 / 标签（都可选，空则不传） | `steps.meta.{name,desc,tags}.flag` |
| `warnings` | 执行前提醒，**不产生任何参数**，需勾选「我已知悉」 | — |

拼出的命令行形如：

```
<job> <subcommand> --date 2026-12-09 --env B --projects P-1,P-2 --task-name "回归" --tags a,b --force --log-level trace
```

## 配置示例

```jsonc
{
  "enabled": true,
  "cli": {
    "command": ["java", "tools/DemoTaskCli.java"], // 换成真实 CLI：["java","-jar","validation-cli.jar"]；字符串写法也支持
    "cwd": "",                                        // 空 = 服务进程当前目录
    "shell": false,                                   // .cmd/.bat 需要 shell:true
    "timeoutMs": 0,                                   // >0 时到点自动终止
    "env": {}                                         // 追加环境变量
  },
  "taskTypes": [
    { "id": "download", "label": "下载报告", "subcommand": ["download"], "steps": ["type", "date", "env", "warnings"],
      "warnings": [{ "id": "overwrite", "level": "warn", "text": "同名报告会被覆盖" }] },
    { "id": "validate", "label": "新的验证", "subcommand": ["validate"],
      "steps": ["type", "date", "env", "projects", "options", "meta", "warnings"],
      "warnings": [{ "id": "scope", "level": "warn", "text": "请再次确认验证项目清单" }] }
  ],
  "steps": {
    "date": { "flag": "--date", "defaultOffsetDays": -1 },
    "env": { "flag": "--env", "default": "A", "values": [{ "id": "A", "label": "环境 A", "desc": "生产环境" }, { "id": "B", "label": "环境 B", "desc": "测试环境" }] },
    "projects": { "flag": "--projects", "separator": ",", "required": true, "maxItems": 2000 },
    "meta": {
      "name": { "flag": "--task-name", "maxLength": 120 },
      "desc": { "flag": "--task-desc", "maxLength": 4000 },
      "tags": { "flag": "--tags", "separator": ",", "maxLength": 200 }
    }
  },
  "extraOptions": [{ "id": "force", "label": "跳过前置校验", "args": ["--force"] }],
  "warnings": [{ "id": "envC", "level": "warn", "text": "环境 C 指向生产数据", "when": ["validate"] }],
  "limits": { "maxOutputBytes": 5242880, "allowConcurrent": false }
}
```

几点约定：

- `label` / `text` 是**字面量**（不走 i18n），所以想换语言直接改配置；
- 提醒两种写法，都是「只影响展示、不产生参数」：
  - 全局 `warnings[]`：`when` 写任务类型 id 表示只对该类型显示，空数组 = 所有类型；
  - 类型内的 `taskTypes[].warnings[]`：跟着该类型走，与其它类型**完全分开配置**（例如下载报告的
    「同名文件会被覆盖」只出现在下载报告里）。两者在 `warnings` 步骤里合并展示；
- 只要该类型包含 `warnings` 步骤、且解析出至少一条提醒，就必须勾选「我已知悉」才能执行；
- `limits.allowConcurrent` 默认 `false`：同一时间只允许一个任务；
- `cli.command` 为空时向导会显示「尚未配置 CLI」，前端入口不出现。

### 配置文件位置

优先级：`--task-config <file>` > 环境变量 `REPORT_VIEWER_TASK_CONFIG` > `src/task-config.json`。
文件不存在/解析失败时模块自动禁用，并在服务端日志里留一条告警（不影响查看器其它功能）。

## 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/task/config` | 浏览器侧视图（**不含** `cli`：命令、工作目录、环境变量不下发） |
| POST | `/api/task/preview` | 返回将要执行的 `argv` / `display`，与真正执行完全同源 |
| POST | `/api/task/run` | 启动任务，返回 `id`；`warnings` 步骤存在时必须带 `acknowledged:true` |
| GET | `/api/task/stream?id=` | SSE：`snapshot`（含已有输出）→ `chunk`（原文，保留 ANSI）→ `exit` |
| POST | `/api/task/cancel` | 终止进程树（Windows 用 `taskkill /T /F`） |
| GET | `/api/task/log?id=` | 下载原始输出（含 ANSI） |

请求体只携带「选了哪几项 + 文本」，**命令行一律由服务端按配置拼**，浏览器无法构造任意参数。

## 执行期间的行为

- 画布切换成两栏：左「信息卡」+ 右「终端卡片」，整体宽度 = `min(80vw, 侧栏 300px + 终端列)`；
  进入结果视图时终端列默认拉到上限（整体 = 80vw），用户拖过分隔条后才按自定义宽度；
- 左栏自上而下：状态胶囊 → 任务 id（可单独复制）→ 本次参数（`<dl>` 定义表，行间细线）→
  将执行的命令 → 吸底的两列操作按钮；
- 右栏是**深色终端卡片**（圆角 + 四周 14px 留白 + 浅色底衬托），卡内分三段：
  深色顶栏（红黄绿点 + `终端输出` + 运行中/成功/失败 + 【停止】）、输出区、底栏（用时 / 退出码 / 刷新）；
- 拖动分隔条改的是**终端列宽**（420–1400px，且整体不超 80vw），窗口宽度跟着伸缩，窗口变小时自动收回；
- ✕ / 遮罩点击 / ESC / Tab / 已握焦点的控件都无效，只留【停止】；
- 输出超过 `limits.maxOutputBytes` 会被截断并提示（浏览器侧另有 40 万字符的 DOM 上限）；
- 日志落盘：`<数据根>/tasks/<taskId>/output.log`（原始 ANSI 文本）与 `summary.json`；
- 结束后可用【刷新数据】重新扫描批次索引（下载报告场景常用）。
- **CRLF**：Windows CLI 默认输出的 `\r\n` 按换行处理，只有裸 `\r` 才是「行内覆盖」——
  否则 java / cmd 工具的输出会被整行清空（`public/ansi.js` 有回归测试）。

## 交互（PPT 式向导）

- 一页一件事：标题 + 一句话说明 + 大号选项（类型行 / 环境块 / 日期大字）；
- 翻页用画布左右两侧的圆形箭头或键盘 `←` `→` `PageUp` `PageDown`，末页右箭头变成 `▶`（执行）；
- 步骤进度只保留底部圆点（可点击直达已解锁步骤），顶部不再重复进度条；
- **从第 2 步起底部常驻命令预览条**，改日期 / 环境 / 项目 / 附加参数都会即时刷新；参数不齐时显示
  「待补全」标签并列出缺失项（预览走 `/api/task/preview` 的 `partial` 模式，不报错）。

## ANSI 支持范围

已实现：`30-37 / 90-97` 前景、`40-47 / 100-107` 背景、`38;5;n` / `38;2;r;g;b`、粗体 / 暗淡 /
斜体 / 下划线 / 反色及其复位、`\r` 行内覆盖（进度条）、清行类 CSI 丢弃。
未实现：光标定位 / 清屏 / 多屏缓冲（在 `<pre>` 里没有对应语义，直接忽略）。
