// New Validation 模块的「接线」回归：独立配置文件、顶栏入口、样式、锁定与 i18n 覆蓋。
// 逻辑细节由 task-runner.test.js / ansi.test.js / task-api.test.js 覆盖，这里守住模块边界。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC = path.join(SRC, 'public');
const read = (p) => fs.readFileSync(p, 'utf8');

const APP = read(path.join(PUBLIC, 'app.js'));
const HTML = read(path.join(PUBLIC, 'index.html'));
const WIZARD = read(path.join(PUBLIC, 'task-wizard.js'));
const CSS = read(path.join(PUBLIC, 'task-wizard.css'));
const SERVER = read(path.join(SRC, 'server.js'));
const I18N = JSON.parse(read(path.join(PUBLIC, 'i18n.json')));
const TASK_CFG = JSON.parse(read(path.join(SRC, 'task-config.json')));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

test('独立配置文件：task-config.json 结构完整，且与 config.json 无关', () => {
  assert.equal(typeof TASK_CFG.enabled, 'boolean');
  assert.ok(Array.isArray(TASK_CFG.cli.command), 'cli.command 支持数组写法');
  const ids = TASK_CFG.taskTypes.map((x) => x.id);
  assert.deepEqual(ids, ['download', 'validate'], '两种任务类型：下载报告 / 新的验证');
  const download = TASK_CFG.taskTypes.find((x) => x.id === 'download');
  const validate = TASK_CFG.taskTypes.find((x) => x.id === 'validate');
  assert.deepEqual(download.steps, ['type', 'date', 'env', 'warnings'], '下载报告 = 3 步参数 + 提醒');
  assert.deepEqual(validate.steps, ['type', 'date', 'env', 'projects', 'options', 'meta', 'warnings']);
  // 提醒按任务类型分开配：类型自带 warnings + 全局 prompts（when 圈定类型）
  assert.ok(Array.isArray(download.warnings) && download.warnings.length, '下载报告要有自己的提醒');
  assert.ok(Array.isArray(validate.warnings) && validate.warnings.length, '新的验证要有自己的提醒');
  assert.notDeepEqual(download.warnings.map((w) => w.id), validate.warnings.map((w) => w.id), '两类提醒应各自独立');
  // 每步绑定的 flag 都在配置里（步骤 1 由 subcommand 承担，步骤 7 不绑参数）
  ['date', 'env', 'projects', 'meta'].forEach((k) => assert.ok(TASK_CFG.steps[k], '缺少 steps.' + k));
  assert.ok(TASK_CFG.steps.date.flag.startsWith('--'));
  assert.ok(TASK_CFG.steps.env.values.length >= 3, '环境至少 A/B/C');
  TASK_CFG.extraOptions.forEach((o) => assert.ok(Array.isArray(o.args) && o.args.length, o.id + ' 必须绑定参数'));
  TASK_CFG.warnings.forEach((w) => assert.ok(!w.args, '提醒不绑定任何命令行参数'));
});

test('服务端：配置路径可覆盖，且 /api/task/config 不下发 cli', () => {
  assert.match(SERVER, /REPORT_VIEWER_TASK_CONFIG/, '支持环境变量指定独立配置文件');
  assert.match(SERVER, /cliValue\('--task-config'\)/, '支持 --task-config 覆盖');
  assert.match(SERVER, /normalizeTaskConfig\(JSON\.parse\(fs\.readFileSync\(TASK_CONFIG_FILE, 'utf8'\)\)\)/, '读取并规范化');
  assert.match(SERVER, /json\(res, 200, Object\.assign\(\{ ok: true \}, sanitizeTaskConfig\(TASK_CFG\)\)\)/, '下发前必须脱敏');
  // 路由齐备
  ['/api/task/config', '/api/task/preview', '/api/task/run', '/api/task/stream', '/api/task/cancel', '/api/task/log']
    .forEach((u) => assert.ok(SERVER.indexOf("'" + u + "'") !== -1, '缺少路由 ' + u));
  assert.match(SERVER, /'Content-Type': 'text\/event-stream; charset=utf-8'/, '输出走 SSE');
  const RUNNER = read(path.join(SRC, 'lib', 'task-runner.js'));
  assert.match(RUNNER, /FORCE_COLOR: '1'/, '必须强制彩色输出（与 CLICOLOR_FORCE / TERM 一起）');
  assert.match(RUNNER, /windowsHide: true/, '子进程不弹控制台窗口');
  assert.match(RUNNER, /'taskkill', \['\/pid'/, 'Windows 下要杀进程树');
});

test('前端：顶栏入口按配置显隐，打开独立模块的向导', () => {
  assert.match(HTML, /<link rel="stylesheet" href="task-wizard\.css">/, '独立样式表要引入');
  assert.match(HTML, /<button class="task-new-btn" id="taskNewBtn" hidden>New Validation<\/button>/, '顶栏按钮默认隐藏');
  // 位置：右侧控件组的最右端（帮助 / 清除 / 主页之后）
  assert.equal(/topbar-action/.test(HTML), false, '不再使用中间槽位');
  const gStart = HTML.indexOf('<div class="topbar-right">');
  const group = HTML.slice(gStart, HTML.indexOf('</header>', gStart));
  assert.match(group, /id="helpBtn"[\s\S]*?id="taskNewBtn"/, '按钮应在 .topbar-right 里、且排在帮助按钮之后');
  const at = group.indexOf('id="taskNewBtn"');
  const tail = group.slice(at + 'id="taskNewBtn"'.length);
  assert.equal(/id="[a-zA-Z]+"/.test(tail), false, '按钮应是右侧控件组的最后一个');
  // 与左侧图标组的间距 + 与顶栏同一套白系材质（唯一的实心白胶囊）+ 稍高的主操作尺寸
  assert.match(CSS, /\.task-new-btn \{[\s\S]{0,140}margin-left: 20px/, '与左侧图标组的间距要大于控件间距');
  assert.match(CSS, /\.task-new-btn \{[\s\S]{0,300}background: #fff/, '实心白：顶栏唯一的实心控件');
  assert.match(CSS, /\.task-new-btn \{[\s\S]{0,460}color: #1e3a8a/, '文字取顶栏渐变中段的深蓝（同色系）');
  assert.match(CSS, /\.task-new-btn \{[\s\S]{0,160}height: 34px/, '比 30px 的图标按钮高一档，保持主操作层级');
  assert.match(CSS, /\.task-new-btn:hover \{[\s\S]{0,120}background: #e8eeff/, '悬停向浅蓝偏一格，与顶栏「变亮」方向一致');
  const btnCss = CSS.slice(CSS.indexOf('.task-new-btn {'), CSS.indexOf('.task-new-btn:hover'));
  assert.equal(/#fbbf24|#f59e0b|--tn-spot/.test(btnCss), false, '入口不再使用琥珀专色（本产品里琥珀=警告语义）');
  assert.equal(/\.task-new-btn::before/.test(CSS), false, '按钮为纯文字胶囊，不加「+」等前置图标');
  assert.match(btnCss, /padding: 0 18px/, '左右等内距（无图标后的居中文字）');
  assert.match(APP, /import \{ openTaskWizard \} from '\.\/task-wizard\.js';/, 'app.js 只负责接线');
  assert.match(APP, /function bindTaskButton\(\)/, '应有入口绑定函数');
  assert.match(APP, /if \(!cfg \|\| cfg\.enabled === false \|\| cfg\.configured === false\) return;/, '未启用 / 未配置时不显示按钮');
  assert.match(APP, /openTaskWizard\(\{[\s\S]{0,200}onRefresh: function \(\) \{ reloadBatchesIndex\(\); \}/, '「刷新数据」复用现有扫描流程');
  // 入口仍走正常配置：features.taskWizard（dev/test 默认开、prod 默认关）
  assert.match(APP, /taskWizard: flag\('taskWizard'\)/, '开关由 config.json 的 features.taskWizard 决定');
  assert.match(APP, /if \(!APP_FEATURES\.taskWizard\) return;/, 'features.taskWizard 关闭时直接不请求配置');
  // 执行中 ESC 不关窗（与导出 / 健康总览同一套写法）
  assert.match(APP, /if \(document\.querySelector\('\.tw-backdrop\[data-task-busy="1"\]'\)\) return;/, 'ESC 要被执行中状态拦住');
});

test('选择类步骤（类型 / 日期 / 环境）：左说明 + 右大卡片', () => {
  assert.match(WIZARD, /const PICK_STEPS = \['type', 'date', 'env'\]/, '这三步用分栏卡片布局');
  assert.match(WIZARD, /class="tw-pick-side"/, '左栏：图标 + 标题 + 一句话说明');
  assert.match(WIZARD, /class="tw-pick-art" aria-hidden="true"/, '左栏顶部有一枚图标（内联 SVG）');
  assert.match(WIZARD, /class="tw-choice' \+ on \+ '"/, '选项是整块可点卡片');
  assert.match(WIZARD, /class="tw-choice-check"/, '选中卡片右上角有对勾');
  assert.match(WIZARD, /aria-pressed="true"/, '卡片要暴露按下状态');
  assert.match(WIZARD, /v\.desc \? '<span class="tw-choice-sub">/, '环境卡片的说明文字来自配置的 desc');
  assert.equal(TASK_CFG.steps.env.values.every((v) => !!v.desc), true, '环境项应配置 desc（卡片副标题）');
  assert.match(CSS, /\.tw-choice \{[\s\S]{0,240}border-radius: 18px/, '卡片圆角');
  assert.match(CSS, /\.tw-choice\.on \{[\s\S]{0,160}border-color: var\(--accent\)/, '选中用强调色描边 + 淡底');
  assert.match(CSS, /\.tw-pick-side \{[\s\S]{0,200}border-right: 1px solid var\(--border\)/, '左右栏之间用细线分隔');
  assert.match(CSS, /\.tw-body\.is-pick \{ padding: 12px 92px 10px; align-items: stretch; \}/, '选择页两侧为浮动箭头让位，内容纵向撑满');
  assert.match(CSS, /\.tw-pick \{[\s\S]{0,220}height: min\(340px, 100%\)/, '卡片区自适应高度、默认封顶 340px');
  assert.match(CSS, /\.tw-pick\.is-2 \{ height: min\(400px, 100%\)/, '两列时可以更高更方');
  assert.match(WIZARD, /class="tw-pick is-' \+ Math\.min\(Math\.max\(pickN, 1\), 3\)/, '按选项数量分档');
  assert.equal(/\.tw-types\b|\.tw-envs\b/.test(CSS), false, '旧的横排/行式选项样式已移除');
  assert.equal(/\.tw-slide\.is-pick::after \{ display: none; \}/.test(CSS), true, '选择页不再画页码水印（会压到卡片）');
});

test('i18n：按钮文案与向导标题随语言切换（中文「新报告验证」）', () => {
  assert.match(APP, /taskBtnEl\.textContent = t\('taskNewBtn'\)/, '按钮文案必须走 i18n，不能写死英文');
  assert.match(WIZARD, /esc\(t\('taskWizardTitle'\)\)/, '向导标题 / aria-label 也要走 i18n');
  assert.equal(/aria-label="New Validation"/.test(WIZARD), false, '向导里不应残留写死的英文标题');
  LANGS.forEach((lang) => {
    assert.equal(typeof I18N[lang].taskNewBtn, 'string', lang + ' 缺 taskNewBtn');
    assert.equal(typeof I18N[lang].taskWizardTitle, 'string', lang + ' 缺 taskWizardTitle');
  });
  assert.equal(I18N['zh-CN'].taskNewBtn, '新报告验证', '简体用中文按钮名');
  assert.equal(I18N['zh-HK'].taskNewBtn, '新報告驗證', '繁體用中文按钮名');
  assert.equal(I18N.en.taskNewBtn, 'New Validation', '英文保留原名');
  assert.equal(I18N['zh-CN'].taskWizardTitle, '新报告验证', '向导标题与按钮同源');
});

test('向导：七步齐全、锁定整窗、终端走 SSE + ANSI 流式渲染', () => {
  ['taskStepType', 'taskStepDate', 'taskStepEnv', 'taskStepProjects', 'taskStepOptions', 'taskStepMeta', 'taskStepWarnings']
    .forEach((k) => assert.ok(WIZARD.indexOf("'" + k + "'") !== -1, '缺少步骤标签 ' + k));
  assert.match(WIZARD, /import \{ AnsiStream, stripAnsi \} from '\.\/ansi\.js';/, '复用独立 ANSI 模块');
  assert.match(WIZARD, /new EventSource\('\/api\/task\/stream\?id='/, '用 SSE 接输出');
  assert.match(WIZARD, /backdrop\.setAttribute\('data-task-busy', st\.busy \? '1' : '0'\);/, '执行中要有锁定标记');
  assert.match(WIZARD, /if \(e\.target === backdrop\) \{ if \(!st\.busy\) closeWizard\(\); return; \}/, '锁定期间点背景不关窗');
  assert.match(WIZARD, /const onBusyKey = function \(e\) \{[\s\S]{0,260}e\.preventDefault\(\);/, '锁定期间 Tab 不跑出抽屉');
  assert.match(WIZARD, /data-tw-stop/, '执行中提供停止');
  assert.match(WIZARD, /fetch\('\/api\/task\/preview'/, '最后一步要能预览命令');
  // 默认日期「昨天」：日期步使用 defaultOffsetDays
  assert.match(WIZARD, /d\.setDate\(d\.getDate\(\) \+ cfg\.steps\.date\.defaultOffsetDays\)/, '默认日期按配置偏移（默认昨天）');
  // 幻灯片（deck）形态：16:9 浮动画布 + 顶部细进度条 + 底部圆点翻页
  assert.match(CSS, /\.tw-drawer \{[\s\S]{0,200}aspect-ratio: 16 \/ 9/, '画布是 16:9 的幻灯片比例');
  assert.match(CSS, /\.tw-backdrop \{[^}]*align-items: center; justify-content: center/, '画布居中浮在遮罩上');
  assert.match(CSS, /\.tw-dotnav\.on \{ width: 22px; background: var\(--accent\); \}/, '当前页的圆点拉长成胶囊');
  // 顶部不再重复步骤指示（底部圆点已承担）
  assert.equal(/\.tw-progress|twTrackFill/.test(WIZARD), false, '向导代码里不应再有顶部进度条');
  // 幻灯片式左右箭头 + 常驻预览条
  assert.match(WIZARD, /class="tw-nav tw-nav-prev" data-tw-prev/, '左箭头翻页');
  assert.match(WIZARD, /class="tw-nav tw-nav-next" data-tw-next/, '右箭头翻页');
  assert.match(CSS, /\.tw-nav \{[\s\S]{0,220}border-radius: 50%/, '箭头是圆形浮层');
  assert.match(WIZARD, /function renderPreviewBar\(\)/, '从第 2 步起常驻命令预览');
  assert.match(WIZARD, /if \(!st\.typeId \|\| stepId\(\) === 'type'\)/, '第 1 步不显示预览');
  assert.match(CSS, /\.tw-previewbar \{[\s\S]{0,420}background: #0f172a/, '预览条是深色代码条');
  // 结果视图：两栏 + 分隔条 + 80vw 封顶
  assert.match(CSS, /\.tw-drawer\.is-term \{[\s\S]{0,200}width: min\(80vw, calc\(var\(--tw-side-w, 300px\) \+ var\(--tw-term-w, 760px\)\)\)/, '窗口宽度 = 侧栏 + 终端列，并封顶 80vw');
  assert.match(WIZARD, /st\.termW = Math\.max\(TERM_MIN, Math\.min\(max, Math\.round\(splitBase \+ \(ev\.clientX - splitFrom\)\)\)\)/, '拖动分隔条改的是终端列宽');
  assert.match(WIZARD, /if \(!st\.termWUser\) st\.termW = termMax\(\);/, '终端默认拉到最大（80vw 封顶）');
  assert.match(CSS, /\.tw-split \{[\s\S]{0,120}cursor: col-resize/, '分隔条可拖动');
  assert.match(WIZARD, /data-tw-split/, '结果视图要有分隔条');
  // 结果视图结构：左栏「分区信息卡」+ 右栏「终端卡片」
  assert.match(WIZARD, /class="tw-term-card"/, '终端要包在卡片里（圆角 + 四周留白）');
  assert.match(WIZARD, /<dl class="tw-kv">/, '参数用定义表（dt/dd）渲染，而不是两端对齐的散行');
  assert.match(WIZARD, /data-tw-copyid/, '任务 id 可单独复制');
  assert.match(CSS, /\.tw-kv-row \{[\s\S]{0,200}border-bottom: 1px solid var\(--border\)/, '参数行之间有细线分隔');
  assert.match(CSS, /\.tw-term-card \{[\s\S]{0,200}border-radius: 12px/, '终端卡片圆角');
  assert.match(CSS, /\.tw-run-main \{ flex: 1; min-width: 0; display: flex; padding: 14px; \}/, '终端卡片四周留白');
  assert.match(CSS, /\.tw-term-head \{[\s\S]{0,160}background: #111c2f/, '终端顶栏是深色（与输出区同一张卡）');
  assert.match(CSS, /\.tw-slide\[data-anim="next"\] \{ animation: tw-page-next/, '前进时横向切入');
  assert.match(CSS, /\.tw-slide\[data-anim="prev"\] \{ animation: tw-page-prev/, '后退时反向切入');
  assert.match(CSS, /\.tw-drawer\.is-term \{[\s\S]{0,160}height: 100%/, '执行时画布放大给终端');
  assert.match(CSS, /\.tw-term-body \{[\s\S]{0,200}background: #0b1220/, '终端底色');
  // 大标题 + 一句话说明：一屏只讲一件事
  assert.match(CSS, /\.tw-headline \{[\s\S]{0,120}font-size: 28px/, '页面大标题');
  assert.match(WIZARD, /class="tw-headline"/, '渲染时要输出大标题');
  assert.match(WIZARD, /function slideMeta\(id\)/, '每页的标题 / 说明由 slideMeta 统一提供');
  // 键盘翻页
  assert.match(WIZARD, /const onNavKey = function \(e\) \{/, '←/→ 翻页');
  assert.match(WIZARD, /e\.key === 'ArrowRight' \|\| e\.key === 'PageDown'/, '右箭头下一页');
  // 模块边界：向导不碰主清单里的 id
  assert.equal(/id="(sidebar|search|healthBtn)/.test(WIZARD), false, '向导不应依赖主界面元素');
});

test('i18n：New Validation 的所有文案三语齐全且带占位符', () => {
  const need = ['taskStepType', 'taskStepProjects', 'taskWarningsAck', 'taskPreviewTitle', 'taskRun',
    'taskStatusSuccess', 'taskStatusFailed', 'taskStatusCancelled',
    'taskStop', 'taskClose', 'taskDisabled', 'taskNotConfigured', 'taskNewTitle'];
  LANGS.forEach((lang) => {
    need.forEach((k) => {
      assert.equal(typeof I18N[lang][k], 'string', lang + '.' + k + ' 缺失');
      assert.ok(I18N[lang][k].length > 0, lang + '.' + k + ' 不应为空');
    });
    assert.match(I18N[lang].taskProjectsCount, /\{n\}/, lang + '.taskProjectsCount 需要 {n}');
    assert.match(I18N[lang].taskExitCode, /\{code\}/, lang + '.taskExitCode 需要 {code}');
    assert.match(I18N[lang].taskPreviewFail, /\{msg\}/, lang + '.taskPreviewFail 需要 {msg}');
  });
});

test('ANSI 解析与终端渲染：\\r 覆盖、颜色属性（细节见 ansi.test.js，这里守导出面）', () => {
  const ansi = read(path.join(PUBLIC, 'ansi.js'));
  assert.match(ansi, /export function stripAnsi/, 'stripAnsi 供复制 / 下载使用');
  assert.match(ansi, /export class AnsiStream/, '流式解析器');
  assert.match(ansi, /export function ansiToHtml/, '一次性转换（测试 / 非流式）');
});

test('演示 CLI：默认走 Java 单文件版，且带 --simulate-fail 之类的失败开关', () => {
  assert.deepEqual(TASK_CFG.cli.command, ['java', 'tools/DemoTaskCli.java'], '默认命令示例应是 java 命令');
  const java = read(path.join(SRC, 'tools', 'DemoTaskCli.java'));
  assert.match(java, /public final class DemoTaskCli/, 'Java 演示 CLI 类名要与文件名一致（单文件源码启动要求）');
  assert.match(java, /--simulate-fail/, '应能模拟失败');
  assert.match(java, /\\u001b\[/, '应输出 ANSI 颜色');
  assert.match(java, /StandardCharsets\.UTF_8/, '输出必须固定 UTF-8（Windows 控制台默认 GBK 会让中文乱码）');
  // Node 版保留为「不想装 JDK 时」的备选，仍可手动切回
  const demo = read(path.join(SRC, 'tools', 'demo-task-cli.mjs'));
  assert.match(demo, /--simulate-fail/, 'Node 版演示 CLI 保留');
});
