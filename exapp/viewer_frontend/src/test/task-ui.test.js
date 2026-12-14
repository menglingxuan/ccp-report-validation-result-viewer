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
const RUNNER = read(path.join(SRC, 'lib', 'task-runner.js'));
// 「新报告验证」模块的文案在 task-i18n.json（与站点 i18n.json 分开），这里合并成一份使用
const I18N_MAIN = JSON.parse(read(path.join(PUBLIC, 'i18n.json')));
const I18N_TASK = JSON.parse(read(path.join(PUBLIC, 'task-i18n.json')));
const I18N = {};
Object.keys(I18N_TASK).forEach((lang) => { I18N[lang] = Object.assign({}, I18N_MAIN[lang] || {}, I18N_TASK[lang]); });
const TASK_CFG = JSON.parse(read(path.join(SRC, 'task-config.json')));
const TASK_CFG_PROD = JSON.parse(read(path.join(SRC, 'task-config-prod.json')));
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
  // 每个参数对象都显式声明 joining（默认 "=" → `--date=2026-12-10`，而不是 `--date 2026-12-10`）
  assert.equal(TASK_CFG.steps.date.joining, '=');
  assert.equal(TASK_CFG.steps.env.joining, '=');
  assert.equal(TASK_CFG.steps.projects.joining, '=');
  assert.equal(TASK_CFG.steps.meta.name.joining, '=');
  assert.equal(TASK_CFG.steps.meta.desc.joining, '=');
  assert.equal(TASK_CFG.steps.meta.tags.joining, '=');
  assert.ok(TASK_CFG.steps.env.values.length >= 3, '环境至少 A/B/C');
  // 额外参数：每项必须绑 flag；类型只能是 bool / list / file；list 要有候选值
  TASK_CFG.extraOptions.forEach((o) => {
    assert.equal(typeof o.flag, 'string', o.id + ' 必须绑定参数名 flag');
    assert.ok(o.flag.startsWith('--'), o.id + ' 的 flag 要以 -- 开头');
    assert.ok(['bool', 'list', 'file', 'date', 'input', 'text'].indexOf(o.type || 'bool') !== -1, o.id + ' 的 type 只能是 bool/list/file/date/input/text');
    if (o.type === 'list') assert.ok(Array.isArray(o.args) && o.args.length, o.id + '（list）必须给出候选值 args');
    if (o.type === 'file') assert.ok(['win', 'linux'].indexOf(o.pathStyle || 'win') !== -1, o.id + '（file）的 pathStyle 只能是 win/linux');
    // 名称里不再重复参数名：右侧已经显示 `--xxx` 了
    assert.equal(o.label.indexOf('--'), -1, o.id + ' 的名称不要重复写参数名');
  });
  assert.ok(TASK_CFG.extraOptions.some((o) => (o.type || 'bool') === 'list'), '示例里要有 list 类型');
  assert.ok(TASK_CFG.extraOptions.some((o) => o.type === 'file'), '示例里要有 file 类型');
  TASK_CFG.warnings.forEach((w) => assert.ok(!w.flag && !w.args, '提醒不绑定任何命令行参数'));
  // 任务类型级 cli：每个类型都有（默认 {}），键集与顶层一致；prod 示例给了一份真实覆盖
  TASK_CFG.taskTypes.forEach((t) => {
    assert.equal(typeof t.cli, 'object', t.id + ' 要有 cli 键');
    assert.deepEqual(Object.keys(t.cli), [], t.id + ' 的 cli 是默认空覆盖');
  });
  const prodValidate = TASK_CFG_PROD.taskTypes.find((t) => t.id === 'validate');
  assert.equal(prodValidate.cli.alias, 'run-validate', 'prod：任务类型级 alias 覆盖');
  assert.ok(prodValidate.cli.timeoutMs > 0, 'prod：任务类型级 timeoutMs 覆盖');
  assert.deepEqual(prodValidate.cli.env, { TZ: 'Asia/Shanghai' }, 'prod：任务类型级 env 覆盖');
  // 类型专属的额外参数（与 warnings 同一个位置，只对那个类型生效）
  const own = validate.extraOptions || [];
  assert.ok(own.length, '示例里要有类型专属的额外参数');
  own.forEach((o) => {
    assert.ok(o.flag && o.flag.startsWith('--'), o.id + ' 也要绑 flag');
    assert.equal(o.label.indexOf('--'), -1, o.id + ' 的名称不要重复写参数名');
  });
  assert.equal(download.extraOptions, undefined, '下载报告不需要专属项');
  // 样例配置要覆盖新增能力：errors（全局 + 类型级）、多个项目选项卡 + 每个选项卡自带的 file、file.expandContent
  [TASK_CFG, TASK_CFG_PROD].forEach((cfg, i) => {
    const tag = i ? 'prod ' : 'dev ';
    const v = cfg.taskTypes.find((t) => t.id === 'validate');
    assert.ok(Array.isArray(cfg.errors) && cfg.errors.length, tag + '要有全局 errors 示例');
    assert.ok(Array.isArray(v.errors) && v.errors.length, tag + '要有类型级 errors 示例');
    cfg.errors.concat(v.errors).forEach((e) => {
      assert.ok(e.id && e.text, tag + 'errors 要有 id 与 text');
      assert.equal(e.level, undefined, tag + 'errors 不分级（没有 level）');
    });
    const proj = cfg.steps.projects;
    assert.ok(proj.subprojects.length >= 2, tag + '至少两个项目选项卡（父项 + subprojects）');
    proj.subprojects.forEach((sp) => {
      assert.ok(sp.file && sp.file.flag, tag + sp.flag + ' 要带自己的 file 参数示例');
      assert.equal(typeof sp.file.expandContent, 'boolean', tag + sp.flag + ' 要显式写 expandContent');
    });
    assert.equal(typeof proj.file.expandContent, 'boolean', tag + 'projects.file 要显式写 expandContent');
    assert.ok(proj.subprojects.some((sp) => sp.file.expandContent === false), tag + '要有一份 expandContent: false 的写法');
  });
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

test('选择类步骤（环境）：与「验证路径」同一套可选卡片语言', () => {
  assert.match(WIZARD, /class="tw-cardgrid'/, '环境选项排成居中的卡片网格');
  assert.match(WIZARD, /class="tw-choice' \+ \(on \? ' on' : ''\) \+ '"/, '选项是整块可点卡片');
  assert.match(WIZARD, /class="tw-choice-check"/, '选中卡片右上角有对勾');
  assert.match(WIZARD, /aria-pressed="' \+ \(on \? 'true' : 'false'\)/, '卡片要暴露按下状态');
  assert.match(WIZARD, /v\.desc \? '<span class="tw-choice-sub">/, '环境卡片的说明文字来自配置的 desc');
  // 卡片上不再显示参数胶囊（--env=A）—— 参数形状看底部命令预览即可
  assert.equal(/tw-pill/.test(WIZARD), false, '环境卡片不再有参数胶囊');
  assert.equal(/\.tw-pill/.test(CSS), false, '胶囊样式已删除');
  // 默认不选 + 必填：没选就不能进入下一步（但允许回上一步）
  assert.equal(TASK_CFG.steps.env.default, '', '配置里没有默认环境');
  assert.equal(TASK_CFG.steps.env.required, true, '环境是必填项');
  assert.match(WIZARD, /st\.env = \(cfg\.steps\.env && cfg\.steps\.env\.default\) \|\| '';/, '不再回落到第一个环境');
  assert.match(WIZARD, /if \(!st\.env && conf\.required === false\) return \{ ok: true, msg: '' \};/, 'required:false 时才允许留空');
  assert.match(WIZARD, /navNextEl\.disabled = last \? !canRun : !v\.ok;/, '没选环境时「下一步」不可用');
  assert.match(WIZARD, /navPrevEl\.hidden = st\.step === 0 \|\| st\.busy;/, '「上一步」仍可用');
  assert.equal(TASK_CFG.steps.env.values.every((v) => !!v.desc), true, '环境项应配置 desc（卡片副标题）');
  // 与第一步的卡片同形：居中、渐变圆标、大字名称、副标题
  assert.match(CSS, /\.tw-cardgrid \{[\s\S]{0,180}justify-content: center/, '卡片网格居中排布');
  assert.match(CSS, /\.tw-choice \{[\s\S]{0,200}align-items: center/, '内容居中（渐变圆标在上）');
  assert.match(CSS, /\.tw-choice \{[\s\S]{0,260}border-radius: 22px/, '卡片大圆角');
  assert.match(CSS, /\.tw-choice\.on \{[\s\S]{0,160}border-color: var\(--accent\)/, '选中用强调色描边 + 淡底');
  assert.match(CSS, /\.tw-choice-ico \{[\s\S]{0,220}border-radius: 50%/, '圆形徽标');
  assert.match(CSS, /\.tw-choice-ico \{[\s\S]{0,320}linear-gradient/, '圆标是渐变色');
  assert.match(CSS, /\.tw-choice-ico\.tone-2 \{[\s\S]{0,150}linear-gradient/, '三种色阶轮换');
  assert.match(CSS, /\.tw-choice-ico\.tone-3 \{[\s\S]{0,150}linear-gradient/);
  // 圆标上的字取自 label（不是 id），卡片文字仍只有 label + desc
  assert.match(WIZARD, /function envBadgeText\(label\)/, '圆标文字由 label 推导');
  assert.match(WIZARD, /class="tw-choice-ico tone-' \+ \(\(i % 3\) \+ 1\) \+ '"/, '按顺序轮换色阶');
  assert.equal(/' \+ esc\(v\.id\) \+ '<\/span>'/.test(WIZARD), false, '卡片上不渲染 id');

  // 多条目自适应：类型 > 3 / 环境 > 4 时切紧凑版式，一屏能装下
  const typeFn = WIZARD.slice(WIZARD.indexOf('function typeStepHTML()'), WIZARD.indexOf('const CALENDAR_ICON'));
  assert.match(typeFn, /const many = list\.length > 3;/, '任务类型多于 3 个就切紧凑版式');
  assert.match(typeFn, /<div class="tw-paths' \+ \(many \? ' is-many' : ''\) \+ '">/, '紧凑版式用 is-many 标记');
  assert.match(typeFn, /many \? t\('taskPathLeadMany'\) : t\('taskPathLead'\)/, '多路线换成「每条路线各不相同」的副标题');
  const envFn = WIZARD.slice(WIZARD.indexOf('function envStepHTML()'), WIZARD.indexOf('function projTabs()'));
  assert.match(envFn, /values\.length > 4 \? ' is-many' : ''/, '环境多于 4 个就切紧凑网格');
  // 紧凑版式的关键约束（4 列小卡 / 去掉只对两条路线成立的装饰 / 小圆标）
  assert.match(CSS, /\.tw-paths\.is-many \.tw-paths-grid \{[\s\S]{0,140}minmax\(186px, 232px\)/, '紧凑路径网格排到 4 列');
  assert.match(CSS, /\.tw-paths\.is-many \.tw-paths-art \{ display: none; \}/, '多路线时去掉「两条虚线汇聚」装饰');
  assert.match(CSS, /\.tw-paths\.is-many \.tw-path \{[\s\S]{0,120}min-height: 0/, '紧凑路径卡不再撑 210px 高');
  assert.match(CSS, /\.tw-cardgrid\.is-many \.tw-choice \{[\s\S]{0,160}flex: 0 1 176px/, '紧凑环境卡定宽换行');
  assert.match(CSS, /\.tw-cardgrid\.is-many \.tw-choice-ico \{[\s\S]{0,90}width: 44px/, '紧凑环境卡用小圆标');
  LANGS.forEach((lang) => {
    assert.equal(typeof I18N[lang].taskPathLeadMany, 'string', lang + ' 缺 taskPathLeadMany');
  });
  assert.match(WIZARD, /class="tw-choice-name">' \+ esc\(v\.label\)/, '名称来自 label');
  // 旧的分栏版式（左说明 + 右大卡片）已整体移除
  assert.equal(/tw-pick-side|tw-pick-art|tw-choices\b/.test(WIZARD), false, '向导不再用分栏版式');
  assert.equal(/\.tw-pick\b|\.tw-pick-side|\.tw-choices\b/.test(CSS), false, '分栏样式已删除');
});

test('其余步骤（项目 / 参数 / 任务信息 / 提醒）：统一「居中标题 + 一张卡片」', () => {
  const proj = WIZARD.slice(WIZARD.indexOf('function projectsStepHTML()'), WIZARD.indexOf('function optionsStepHTML()'));
  const opts = WIZARD.slice(WIZARD.indexOf('function optionsStepHTML()'), WIZARD.indexOf('function metaStepHTML()'));
  const meta = WIZARD.slice(WIZARD.indexOf('function metaStepHTML()'), WIZARD.indexOf('function warningsStepHTML()'));
  const warn = WIZARD.slice(WIZARD.indexOf('function warningsStepHTML()'), WIZARD.indexOf('function stepBodyHTML()'));
  // ④ 验证项目：大号计数（与日期页的大号日期同一种「一个主事实」版式）+ 输入区 + 文件行
  assert.match(proj, /class="tw-card tw-card-wide"/, '内容收在一张卡片里');
  assert.match(proj, /class="tw-hero"/, '大号计数 + 说明');
  assert.match(proj, /class="tw-bigvalue" id="twProjBig"/, '计数是视觉主体');
  assert.match(proj, /class="tw-textarea big" id="twProjects"/, '输入区仍是原 textarea（事件接线不变）');
  assert.match(proj, /class="tw-cardrow"/, '底部一行：选择文件 + 文件名');
  assert.match(proj, /data-tw-pickfile/, '文件导入按钮保留');
  assert.match(WIZARD, /const big = document\.getElementById\('twProjBig'\);/, '输入 / 导入时大号计数同步刷新');
  // ⑤ 额外参数：一张卡内的复选行
  assert.match(opts, /class="tw-card tw-card-wide tw-optcard"/, '额外参数卡片带限高类');
  assert.match(opts, /class="tw-opts"/);
  assert.match(opts, /data-tw-opt=/, '勾选接线不变');
  assert.match(opts, /class="tw-opt-args"/, '行内右侧仍展示绑定的命令行参数');
  // ⑥ 任务信息：一张卡内三组「小标签在上、控件在下」的字段
  assert.match(meta, /class="tw-card tw-card-wide"/);
  assert.match(meta, /class="tw-label">' \+ esc\(t\('taskMetaName'\)\) \+ flag\('name'\)/, '标签 + 绑定参数');
  assert.match(CSS, /\.tw-field \{ display: flex; flex-direction: column/, 'label 在上、控件在下（与日期框同一结构）');
  // ⑦ 提醒：清单 + 卡底确认行
  assert.match(warn, /class="tw-card tw-card-wide"/);
  assert.match(warn, /class="tw-warns"/);
  assert.match(warn, /class="tw-ack"><input type="checkbox" id="twAck"/, '确认行在卡片底部');
  assert.match(CSS, /\.tw-ack:has\(input:checked\)/, '勾选后确认行上色');
  // errors 永远排在 warnings 前面（各自保持配置顺序），行样式 / 图标不同
  assert.match(warn, /errs\.map\(function \(w\) \{ return rowHTML\(w\.text, 'is-err', '✕'\); \}\)/, 'errors 先渲染，红色 + ✕ 图标');
  assert.match(WIZARD, /errs\.map\(function \(w\) \{ return rowHTML[\s\S]{0,200}list\.map\(function \(w\) \{ return rowHTML/, 'errors 在 warnings 之前');
  assert.match(WIZARD, /if \(!errs\.length && !list\.length\) return '<div class="tw-card"><div class="tw-empty">'/, '两类都没有才显示空状态');
  assert.match(WIZARD, /function errorsOf\(typeId\) \{[\s\S]{0,260}st\.cfg\.errors/, 'errors 的合并规则与 warnings 相同');
  assert.match(WIZARD, /st\.acknowledged \|\| !\(errorsOf\(st\.typeId\)\.length \+ warningsOf\(st\.typeId\)\.length\)/, '有 errors 也要勾选确认');
  assert.match(CSS, /\.tw-warn\.is-err \{[\s\S]{0,200}color: var\(--fail\);/, '错误行用 --fail 色');
  assert.match(CSS, /\.tw-warn\.is-err \.tw-warn-ico \{ background: var\(--fail\); \}/, '错误图标底色');
  // 共用版式：第一步之外一律「居中标题 + 一句话 + 卡片」
  assert.match(WIZARD, /function centerSlideHTML\(id, bodyHTML\)/, '所有非第一步共用同一个版式函数');
  assert.match(WIZARD, /const inner = paths \? typeStepHTML\(\) : centerSlideHTML\(id, stepBodyHTML\(\)\);/, '第一步之外都走卡片版式');
});

test('验证项目选项卡：subprojects 决定输入框所属选项卡，切选项卡 = 换参数名', () => {
  const proj = WIZARD.slice(WIZARD.indexOf('function projectsStepHTML()'), WIZARD.indexOf('function optionsStepHTML()'));
  // 配置结构：父项 flag 是默认选项卡，subprojects 里每项一处参数名
  assert.match(WIZARD, /function projTabs\(\)/, '选项卡清单由配置生成');
  assert.match(WIZARD, /const main = \{ flag: p\.flag \|\| '--projects', label: p\.label \|\| t\('taskProjectsTitle'\), desc: '', file: p\.file \|\| null \};/, '父项 flag = 默认选项卡（并带上父级 file）');
  assert.match(WIZARD, /return \[main\]\.concat\(p\.subprojects \|\| \[\]\);/, 'subprojects 追加在后面');
  assert.match(proj, /data-tw-projtab="' \+ esc\(x\.flag\) \+ '"/, '每个选项卡带自己的参数名');
  assert.equal(/tw-tab-flag/.test(proj), false, '选项卡上不显示参数名（只在 data-tw-projtab / title 里）');
  assert.match(proj, /class="tw-tab-label">' \+ esc\(x\.label\)/, 'label 作为选项卡标题');
  assert.match(proj, /x\.desc \? ' title="' \+ esc\(x\.desc\)/, 'desc 只作为悬停提示');
  assert.equal(/tw-tabdesc/.test(proj), false, '选项卡说明不再显示在输入框下方');
  assert.match(proj, /tabs\.length > 1 \?/, '只有一个选项卡时不画切换条');
  // 切选项卡：内容各存一份，不串味
  assert.match(WIZARD, /if \(btn\.hasAttribute\('data-tw-projtab'\)\) \{[\s\S]{0,260}st\.projTab = flag;[\s\S]{0,120}st\.projectsText = projText\(\);[\s\S]{0,60}render\(\);/, '切换选项卡');
  assert.match(WIZARD, /st\.projTexts\[st\.projTab\] = s;/, '每个选项卡各自一份输入内容');
  assert.match(WIZARD, /return st\.projTexts\[st\.projTab\] \|\| '';/, '读当前选项卡的内容');
  // 选择内容随请求下发
  assert.match(WIZARD, /projectsFlag: st\.projTab,/, '把当前选项卡的参数名发给服务端');
  assert.match(WIZARD, /projectsFile: st\.filePath,/, '文件路径也一并下发');
  assert.match(SERVER, /projectsFlag: typeof d\.projectsFlag === 'string' \? d\.projectsFlag : '',/, '接口透传选项卡');
  assert.match(SERVER, /projectsFile: typeof d\.projectsFile === 'string' \? d\.projectsFile : '',/, '接口透传文件路径');
  // 文件路径框：配置了 file.flag 才单独绑参数；subproject 可自带 file，没配回落父级
  assert.match(proj, /const fileCfg = active\.file \|\| conf\.file \|\| \{\};/, '按当前选项卡取 file 配置（没配回落父级）');
  assert.match(proj, /fileCfg\.flag && fileCfg\.expandContent === false/, '只有 expandContent: false 才画可编辑路径框');
  assert.match(proj, /const fileHTML = \(fileCfg\.flag && fileCfg\.expandContent === false\)\s*\n\s*\?/, '配了 flag 且传路径时才出现路径框');
  assert.match(proj, /id="twFilePath"/, '路径可编辑（相对 / 绝对都行）');
  assert.match(WIZARD, /if \(el\.id === 'twFilePath'\) \{ st\.filePath = el\.value;/, '手改路径');
  assert.match(WIZARD, /st\.filePath = file\.name;/, '选文件后先把文件名填进路径框');
  // CSS
  assert.match(CSS, /\.tw-tabs \{[\s\S]{0,160}display: flex/, '选项卡一行排布');
  assert.equal(/\.tw-tabs \{[\s\S]{0,160}border-bottom/.test(CSS), false, '选项卡条不再画一整条下划线');
  assert.match(CSS, /\.tw-tab\.on \{[\s\S]{0,200}border-bottom: none/, '选中态底边断开，页签贴住输入框上边框');
  assert.match(CSS, /\.tw-filepath \{[\s\S]{0,120}flex: 1/, '路径框与按钮同一行');
  LANGS.forEach((lang) => {
    const s = I18N[lang].taskProjectsFilePathPh;
    assert.equal(typeof s, 'string', lang + ' 缺 taskProjectsFilePathPh');
    assert.ok(s.length > 0, lang + ' 的路径框占位符不能为空');
    assert.match(I18N[lang].taskProjectsFilePathTip, /\{flag\}/, lang + '.taskProjectsFilePathTip 需要 {flag}（不同选项卡参数名不同）');
  });
});

test('额外参数：初始是复选框列表，勾选后按 type 展开（list 多选 / file 路径）', () => {
  const opts = WIZARD.slice(WIZARD.indexOf('const OPT_PLACEHOLDER'), WIZARD.indexOf('function metaStepHTML()'));
  // 初始：仍是一行行复选框
  assert.match(opts, /<div class="tw-optwrap' \+ \(on \? ' on' : ''\) \+ '">/, '每项一个容器');
  assert.match(opts, /<input type="checkbox" data-tw-opt="' \+ esc\(o.id\)/, '复选框接线不变');
  assert.match(opts, /class="tw-opt-args" data-tw-optcode="/, '右侧显示并标记这一项会加什么参数');
  // 可选副标题：配置了 desc 才渲染一行，没配时 DOM 与原来完全一致
  assert.match(opts, /\(o\.desc \? '<span class="tw-opt-desc">' \+ esc\(o\.desc\) \+ '<\/span>' : ''\)/, 'desc 有值才多一行副标题');
  assert.match(CSS, /\.tw-opt-desc \{[\s\S]{0,200}grid-column: 2 \/ -1; grid-row: 2;/, '副标题占第二行、对齐文字列');
  assert.match(RUNNER, /desc: str\(x\.desc\)\.trim\(\),/, 'normalize 保留 desc');
  assert.match(RUNNER, /id: o\.id, label: o\.label, desc: o\.desc \|\| '', type: o\.type/, 'sanitize 下发 desc');
  assert.match(WIZARD, /function optArgv\(o\)/, '参数预览按类型拼');
  assert.match(WIZARD, /const OPT_PLACEHOLDER = '…';/, 'list / file 还没选值时占位');
  // list：候选值渲染成多个复选框，用 separator 连接
  assert.match(opts, /function optListPanelHTML\(o\)/, 'list 子面板');
  assert.match(opts, /data-tw-optval="' \+ esc\(o.id\) \+ '" value="' \+ esc\(v.value\)/, '每个候选值一个复选框');
  assert.match(opts, /class="tw-subopt' \+ \(on \? ' on' : ''\)/, '选中值上色');
  assert.match(opts, /taskOptionsListHint'\)\.replace\('\{flag\}', o\.flag\)\.replace\('\{sep\}', o\.separator\)/, '提示里带上参数名与分隔符');
  assert.match(WIZARD, /picked\.join\(o\.separator\)/, '选中值按 separator 连接');
  assert.match(RUNNER, /const known = o\.values\.map\(function \(v\) \{ return v\.value; \}\)/, '只认配置里的候选值');
  // file：选择文件 + 可编辑路径框（pathStyle / pathMode 由配置决定）
  assert.match(opts, /function optFilePanelHTML\(o\)/, 'file 子面板');
  assert.match(opts, /data-tw-optpick="' \+ esc\(o.id\)/, '选择文件按钮');
  assert.match(opts, /data-tw-optpath="' \+ esc\(o.id\)/, '路径可编辑');
  assert.match(opts, /<input type="file" data-tw-optfile="' \+ esc\(o.id\) \+ '" hidden>/, '自己的隐藏 file input');
  assert.match(WIZARD, /if \(btn\.hasAttribute\('data-tw-optpick'\)\)/, '按钮接线');
  assert.match(WIZARD, /if \(el\.hasAttribute && el\.hasAttribute\('data-tw-optpath'\)\)/, '手改路径');
  assert.match(WIZARD, /st\.options\[id\] = el\.files\[0\]\.name;/, '选文件后先把文件名填进路径框');
  // 勾选 / 取消勾选：按类型初始化值，并整页重绘以展开子面板
  assert.match(WIZARD, /if \(el\.checked\) st\.options\[id\] = optInitValue\(o\);/, '按类型初始化');
  assert.match(WIZARD, /else delete st\.options\[id\];/, '取消勾选 = 不带这项');
  assert.match(WIZARD, /function syncOptCode\(id\)/, '就地刷新右侧参数预览');
  // 提交：id → 值 的对象（bool true / list 数组 / file 路径）
  assert.match(WIZARD, /function optionPayload\(\)/, '按类型提交取值');
  assert.match(WIZARD, /out\[o\.id\] = st\.options\[o\.id\];/, '原样带上值');
  assert.match(SERVER, /options: Array\.isArray\(d\.options\) \|\| \(d\.options && typeof d\.options === 'object'\) \? d\.options : \{\}/, '接口透传取值对象');
  // 侧栏「本次参数」显示名称而不是 id
  assert.match(WIZARD, /const opts = optList\(\)\.filter\(optChecked\);/, '侧栏按勾选过滤');
  // CSS
  assert.match(CSS, /\.tw-optwrap \{ border-bottom: 1px solid var\(--border\); \}/, '细线画在整项上（子面板不被切开）');
  // 条目多时列表自己滚，卡片不越过舞台压到命令预览条上
  assert.match(opts, /return '<div class="tw-card tw-card-wide tw-optcard">' \+ rows \+ '<\/div>';/, '额外参数卡片带 .tw-optcard');
  assert.match(CSS, /\.tw-optcard \{ flex: 0 1 auto; min-height: 0; max-height: 100%; \}/, '卡片可以收缩');
  assert.match(CSS, /\.tw-opts \{[\s\S]{0,400}overflow-y: auto;[\s\S]{0,200}max-height: min\(44vh, 300px\);/, '列表限高 + 内部滚动');
  assert.match(CSS, /\.tw-opts \{[\s\S]{0,300}overscroll-behavior: contain;/, '滚到底不把整页带着滚');
  assert.match(CSS, /\.tw-slide\.is-center \{[^}]*min-height: 0;/, '整页允许压缩，卡片收缩才生效');
  assert.match(CSS, /\.tw-subpanel \{[\s\S]{0,120}display: flex/, '子面板');
  assert.match(CSS, /\.tw-subopt\.on \{[\s\S]{0,160}border-color: var\(--accent\)/, '候选值选中态');
  assert.match(CSS, /\.tw-subpanel\.tw-filepick \{[\s\S]{0,80}flex-wrap: nowrap/, 'file 子面板一行到底');
  // i18n：三语齐全且带占位符
  LANGS.forEach((lang) => {
    const list = I18N[lang].taskOptionsListHint;
    assert.equal(typeof list, 'string', lang + ' 缺 taskOptionsListHint');
    assert.match(list, /\{flag\}/, lang + ' 的 list 提示要带参数名');
    assert.match(list, /\{sep\}/, lang + ' 的 list 提示要带分隔符');
    assert.match(I18N[lang].taskOptionsFilePathPh, /\{flag\}/, lang + ' 的 file 占位符要带参数名');
    assert.equal(typeof I18N[lang].taskOptionsPickFile, 'string', lang + ' 缺 taskOptionsPickFile');
  });
});

test('额外参数：类型专属项（taskTypes[].extraOptions）+ 全局项按 when 圈定', () => {
  // 前端与 warningsOf() 同一套合并规则：全局 when 命中 + 类型自带（同 id 类型优先）
  assert.match(WIZARD, /function optList\(\) \{/, '选项清单按当前类型算');
  assert.match(WIZARD, /const own = \(currentType\(\) && currentType\(\)\.extraOptions\) \|\| \[\];/, '类型自带的项');
  assert.match(WIZARD, /if \(o\.when && o\.when\.length && o\.when\.indexOf\(st\.typeId\) === -1\) return false;/, '全局项按 when 过滤');
  assert.match(WIZARD, /return ownIds\.indexOf\(o\.id\) === -1;/, '同 id 类型自带优先');
  assert.match(WIZARD, /return shared\.concat\(own\);/, '全局在前、专属在后');
  // 换路线：把上一轮的勾选清掉（不然会把不属于这个类型的参数带出去）
  assert.match(WIZARD, /st\.reached = 1;[\s\S]{0,220}st\.options = \{\};/, '换任务类型时清空已勾选的额外参数');
  // 配置 / 下发
  assert.ok(Array.isArray(TASK_CFG.extraOptions), '顶层仍然有全局 extraOptions');
  assert.match(RUNNER, /extraOptions: normalizeOptionList\(o\.extraOptions, id\),/, '类型级配置归一');
  assert.match(RUNNER, /optionsForType\(c, type\.id\)\.forEach/, '拼命令行用「该类型实际可用的项」');
  assert.match(RUNNER, /extraOptions: sanitizeOptionList\(t\.extraOptions\),/, '类型专属项也要下发给浏览器');
  assert.match(RUNNER, /export function optionsForType\(cfg, typeId\)/, '导出合并函数（与前端同规则）');
});

test('额外参数：date / input / text 用日期框与文本框', () => {
  const opts = WIZARD.slice(WIZARD.indexOf('const OPT_PLACEHOLDER'), WIZARD.indexOf('function metaStepHTML()'));
  assert.match(opts, /function optFreePanelHTML\(o\)/, '三种自由输入共用一个面板函数');
  assert.match(opts, /<input type="date" class="tw-input tw-fielddate" data-tw-optfree="/, 'date → 原生日期框');
  assert.match(opts, /<textarea class="tw-textarea tw-field100" data-tw-optfree="/, 'text → 多行文本框');
  assert.match(opts, /<input type="text" class="tw-input tw-field100" data-tw-optfree="/, 'input → 单行文本框');
  assert.match(opts, /maxlength="' \+ o\.maxLength \+ '"/, '长度上限来自配置');
  assert.match(opts, /taskOptionsTextHint'\)\.replace\('\{flag\}', o\.flag\)\.replace\('\{sep\}', o\.separator\)/, 'text 的提示带上参数名与分隔符');
  assert.match(opts, /o\.type === 'bool' \? '' : optFreePanelHTML\(o\)/, 'bool 没有子面板');
  // 行内预览：date / input 直接显示值，text 显示按 separator 连接后的结果
  assert.match(WIZARD, /if \(o\.type === 'date' \|\| o\.type === 'input'\)/, 'date / input 直接显示');
  assert.match(WIZARD, /const joined = optLines\(st\.options\[o\.id\]\)\.join\(o\.separator\);/, 'text 先按行拆再连接');
  assert.match(WIZARD, /function optInitValue\(o\)[\s\S]{0,220}return String\(o\.default \|\| ''\);/, '勾选时可用 default 预填');
  assert.match(WIZARD, /if \(el\.hasAttribute && el\.hasAttribute\('data-tw-optfree'\)\)/, '输入接线');
  assert.match(CSS, /\.tw-field100 \{ flex: 1 1 100%; min-width: 0; \}/, '自由输入占满一行');
  assert.match(CSS, /\.tw-fielddate \{ flex: 0 0 190px; width: 190px; \}/, '日期框固定宽度');
  LANGS.forEach((lang) => {
    assert.match(I18N[lang].taskOptionsInputPh, /\{flag\}/, lang + ' 的 input 占位符要带参数名');
    assert.equal(typeof I18N[lang].taskOptionsTextPh, 'string', lang + ' 缺 taskOptionsTextPh');
    const hint = I18N[lang].taskOptionsTextHint;
    assert.match(hint, /\{flag\}/, lang + ' 的 text 提示要带参数名');
    assert.match(hint, /\{sep\}/, lang + ' 的 text 提示要带分隔符');
  });
});

test('命令预览：只拼「已经走到」的步骤（第 2 步不出现 --env，退回前面的步骤仍保留）', () => {
  // 前端：每次预览都带上「最大已到达步序」，且只增不减
  assert.match(WIZARD, /reached: st\.reached,/, '预览请求要带进度');
  assert.match(WIZARD, /st\.reached = Math\.max\(st\.reached, st\.step\);/, '只增不减（退回前面的步骤不丢已选参数）');
  assert.match(WIZARD, /if \(!same\) \{\s*\n\s*st\.typeId = id;\s*\n\s*st\.reached = 1;/, '换路线时重置进度');
  // 服务端：只对预览（partial）生效，执行永远用完整命令
  assert.match(RUNNER, /const reached = partial && Number\.isFinite\(reachedRaw\)/, 'reached 只影响预览');
  assert.match(RUNNER, /if \(i > reached\) \{ problems\.push\(step\); return; \}/, '没走到的步骤不拼，并算「待补全」');
  assert.match(SERVER, /reached: Number\.isFinite\(reached\) \? Math\.max\(0, Math\.trunc\(reached\)\) : undefined/, '接口透传 reached');
  assert.match(SERVER, /if \(plan\.problems\.length\) complete = false;/, '没走到的步骤也算待补全（否则下载报告第 2 步会误显示成完整命令）');
});

test('结果页操作：再执行一次 / 新报告验证 都在左栏，「重新扫描批次」只留终端底栏', () => {
  const side = WIZARD.slice(WIZARD.indexOf('function sideHTML()'), WIZARD.indexOf('function renderTerm()'));
  assert.match(side, /data-tw-copyterm/, '复制输出');
  assert.match(side, /data-tw-copyterm>' \+ esc\(t\('taskCopyOutput'\)\)/, '复制输出用独立文案（命令条那颗才是「复制」）');
  assert.match(side, /data-tw-dl/, '下载输出');
  const dlAt = side.indexOf('data-tw-dl');
  const againAt = side.indexOf('data-tw-newrun');
  assert.ok(againAt > dlAt && dlAt !== -1, '【再执行一次】排在【下载输出】后面');
  assert.match(side, /class="tw-side-btn is-primary" data-tw-newrun/, '【再执行一次】有专属色');
  assert.match(side, /class="tw-side-btn is-accent" data-tw-restart/, '【新报告验证】也有自己的色（浅色强调色）');
  // 「重新扫描批次」只在终端底栏（左栏不再重复），且只对 rescanAfterRun 的类型显示
  assert.equal(/data-tw-refresh/.test(side), false, '左栏不再重复「重新扫描批次」');
  assert.match(WIZARD, /function wantsRefresh\(\) \{[\s\S]{0,200}ty\.rescanAfterRun === true/, '按钮由 taskTypes[].rescanAfterRun 控制');
  assert.match(WIZARD, /function termFootHTML\(\)[\s\S]{0,900}wantsRefresh\(\) \? '<button type="button" class="tw-mini" data-tw-refresh>/, '终端底栏按类型给「重新扫描批次」');
  // 默认配置：验证类打开、下载类不打开（下载只是拿文件，不会产生新批次目录）
  const byId = (id) => TASK_CFG.taskTypes.find((x) => x.id === id) || {};
  assert.equal(byId('validate').rescanAfterRun, true, '验证类默认打开');
  assert.equal(byId('download').rescanAfterRun, undefined, '下载类不写这个字段');
  // 底部动作区在结果视图里收起（按钮全在左栏）
  assert.match(WIZARD, /footEl\.innerHTML = '';\s*\n\s*footEl\.hidden = true;/, '结果视图隐藏底部动作区');
  assert.match(CSS, /\.tw-foot\[hidden\] \{ display: none; \}/, 'hidden 要能盖掉 .tw-foot 的 display:flex');
  assert.match(CSS, /\.tw-side-btn\.is-primary \{[\s\S]{0,200}linear-gradient/, '专属色 = 强调色渐变');
  assert.match(CSS, /\.tw-side-btn\.is-accent \{[\s\S]{0,160}background: var\(--accent-bg\)/, '新报告验证 = 浅色强调色');
  // 【新报告验证】：回到第一张卡 + 清空这一轮的选择
  assert.match(WIZARD, /function restartWizard\(\)/, '有重置函数');
  assert.match(WIZARD, /st\.step = 0;\s*\n\s*st\.reached = 0;[\s\S]{0,300}st\.typeId = '';[\s\S]{0,800}st\.acknowledged = false;/, '重置到第一步并清空选择');
  assert.match(WIZARD, /st\.projTexts = \{\};[\s\S]{0,200}st\.filePath = '';/, '选项卡内容与文件路径也一起清空');
  assert.match(WIZARD, /st\.date = defaultDate\(\);\s*\n\s*st\.env = \(st\.cfg && st\.cfg\.steps && st\.cfg\.steps\.env && st\.cfg\.steps\.env\.default\) \|\| '';/, '日期 / 环境回到默认');
  assert.match(WIZARD, /if \(btn\.hasAttribute\('data-tw-restart'\)\) \{ restartWizard\(\); return; \}/, '按钮接线');
  LANGS.forEach((lang) => assert.equal(typeof I18N[lang].taskAgain, 'string', lang + ' 缺 taskAgain'));
});

test('关窗：只认右上角的 ✕（点遮罩 / ESC / 底部按钮都不关）', () => {
  // 顶栏：✕ 是 .tw-head 的最后一个子元素，CSS 再把它推到最右
  const head = WIZARD.slice(WIZARD.indexOf('<header class="tw-head">'), WIZARD.indexOf('</header>'));
  assert.match(head, /class="tw-close" data-tw-close/, '右上角关闭按钮');
  const closeAt = head.indexOf('data-tw-close');
  assert.equal(/class="tw-[a-z-]+"/.test(head.slice(closeAt + 'data-tw-close'.length)), false, '✕ 之后没有别的元素（它就在最右）');
  assert.match(CSS, /\.tw-close \{[\s\S]{0,240}margin-left: auto/, 'CSS 把 ✕ 推到右上角');
  // 点选罩 / 点空白：不再关窗（只有 button 才会触发）
  assert.equal(/e\.target === backdrop/.test(WIZARD), false, '点背景不再关窗');
  assert.match(WIZARD, /const btn = e\.target\.closest\('button, \[data-tw-goto\]'\);/, '只有按钮才进分支');
  // 底部 / 失败页不再提供第二个关闭入口
  assert.equal((WIZARD.match(/class="tw-[a-z-]+" data-tw-close/g) || []).length, 1, '全窗只有一个关闭按钮（右上角 ✕）');
  assert.equal(/data-tw-close>' \+ esc\(t\('taskClose'\)\)/.test(WIZARD), false, '不再有文字「关闭」按钮');
  // ESC：全局处理器在向导打开时直接返回
  assert.match(APP, /if \(document\.querySelector\('\.tw-backdrop'\)\) return;/, 'ESC 在向导打开时一律不关窗');
});

test('第一步「验证路径」：居中大标题 + 两张大卡片（图标 / 名称 / 说明 / 量级胶囊 / 推荐角标）', () => {
  assert.match(WIZARD, /function typeStepHTML\(\)/, '第一步有专属渲染函数');
  assert.match(WIZARD, /class="tw-paths'/, '整页容器');
  assert.match(WIZARD, /class="tw-paths-title">' \+ esc\(t\('taskPathTitle'\)\)/, '居中大标题走 i18n');
  assert.match(WIZARD, /class="tw-paths-lead">' \+ esc\(many \? t\('taskPathLeadMany'\) : t\('taskPathLead'\)\)/, '标题下方一句话说明（路线多于两条时换文案）');
  assert.match(WIZARD, /class="tw-paths-art"[\s\S]{0,160}class="is-a"[\s\S]{0,120}class="is-b"/, '背景两条装饰虚线（左右各一条）');
  assert.match(WIZARD, /class="tw-path' \+ \(on \? ' on' : ''\) \+ \(rec \? ' is-rec' : ''\)/, '卡片：选中态 + 推荐态');
  assert.match(WIZARD, /data-tw-type="' \+ esc\(ty\.id\)/, '卡片仍带 data-tw-type（点击接线不变）');
  assert.match(WIZARD, /aria-pressed="' \+ \(on \? 'true' : 'false'\)/, '卡片暴露按下状态');
  assert.match(WIZARD, /class="tw-path-ico" aria-hidden="true">' \+ \(PATH_ART\[ty\.id\] \|\| PATH_ART_FALLBACK\)/, '圆形图标（内联 SVG，未知类型有兜底）');
  assert.match(WIZARD, /class="tw-path-name">' \+ esc\(ty\.label\)/, '卡片标题 = 配置的 label');
  assert.match(WIZARD, /ty\.desc \? '<span class="tw-path-desc">' \+ esc\(ty\.desc\)/, '一句话说明来自配置的 desc');
  assert.match(WIZARD, /class="tw-path-pill"><i aria-hidden="true"><\/i>/, '量级胶囊（圆点 + 文案）');
  assert.match(WIZARD, /taskPathKindLight[\s\S]{0,120}taskPathKindFull/, '轻量 / 完整按步数分档');
  assert.match(WIZARD, /class="tw-path-ribbon">★ ' \+ esc\(t\('taskPathRecommended'\)\)/, '推荐角标（星标 + 文案）');
  assert.match(WIZARD, /function recommendedTypeIds\(list\)/, '推荐路线集中在一处判定');
  assert.match(WIZARD, /ty\.recommended === true/, '配置标了 recommended 的优先');
  assert.match(WIZARD, /class="tw-paths-hint">' \+ esc\(t\('taskPathHint'\)\)/, '底部提示语');
  assert.match(WIZARD, /const paths = id === 'type';/, '第一步单独走 paths 版式');
  assert.match(WIZARD, /bodyEl\.classList\.toggle\('is-paths', paths\);/, 'body 也要带 is-paths（给足样式钩子）');
  // CSS：卡片外观、选中态、装饰线、窄屏降级
  assert.match(CSS, /\.tw-path \{[\s\S]{0,340}border-radius: 20px/, '卡片圆角');
  assert.match(CSS, /\.tw-path\.on \{[\s\S]{0,160}border-color: var\(--tw-path-tone\)/, '选中 = 该路线强调色描边');
  assert.match(CSS, /\.tw-path\.is-rec \{ --tw-path-tone: var\(--tw-path-tone-b\); \}/, '推荐卡片换一套强调色');
  assert.match(CSS, /\.tw-paths-art path \{[\s\S]{0,120}stroke-dasharray/, '装饰线是虚线');
  assert.match(CSS, /\.tw-path-ribbon \{[\s\S]{0,160}position: absolute; top: 14px; right: 14px/, '推荐角标在右上角');
  assert.match(CSS, /@media \(max-width: 720px\)[\s\S]{0,200}\.tw-paths-grid \{ grid-template-columns: minmax\(0, 1fr\)/, '窄屏单列');
  // 文案与配置
  LANGS.forEach((lang) => {
    ['taskPathTitle', 'taskPathLead', 'taskPathRecommended', 'taskPathKindLight', 'taskPathKindFull', 'taskPathSteps', 'taskPathHint']
      .forEach((k) => assert.equal(typeof I18N[lang][k], 'string', lang + ' 缺 ' + k));
  });
  assert.equal(I18N['zh-CN'].taskPathTitle, '选择你的验证路径');
  TASK_CFG.taskTypes.forEach((ty) => {
    assert.equal(typeof ty.desc, 'string', ty.id + ' 应有卡片说明 desc');
    assert.ok(ty.desc.length > 0, ty.id + ' 的 desc 不能为空');
  });
  assert.equal(TASK_CFG.taskTypes.filter((t) => t.recommended === true).length, 1, '恰好一条推荐路线');
  // recommended 按任务类型判：true 就推荐（可多条），false 不推荐，全都未写才兜底
  assert.match(WIZARD, /const picks = list\.filter\(function \(ty\) \{ return ty\.recommended === true; \}\)/, 'true 的（可多条）都是推荐路线');
  assert.match(WIZARD, /if \(picks\.length\) return picks;/, '一个或多个 true → 直接用');
  assert.match(WIZARD, /if \(list\.some\(function \(ty\) \{ return ty\.recommended === false; \}\)\) return \[\];/, '显式 false 且无 true → 不推荐任何一条');
  assert.match(WIZARD, /const recIds = list\.length > 1 \? recommendedTypeIds\(list\) : \[\];/, '推荐判定返回 id 列表');
  assert.match(WIZARD, /const rec = recIds\.indexOf\(ty\.id\) !== -1;/, '每张卡各自判是否推荐');
  assert.match(RUNNER, /recommended: o\.recommended === true \? true : \(o\.recommended === false \? false : null\)/, 'normalize 保三态');
  assert.match(RUNNER, /recommended: t\.recommended === true \? true : \(t\.recommended === false \? false : null\)/, 'sanitize 保三态');
});

test('向导外壳：顶栏只留标题 + 关闭，第一步不提供导航键，选中即进入下一步', () => {
  // 顶栏：不再有「当前类型」副标题；底部不再有已选摘要胶囊
  assert.equal(/class="tw-sub"/.test(WIZARD), false, '顶栏不再显示当前任务类型');
  assert.equal(/function summaryHTML/.test(WIZARD), false, '底部不再渲染已选摘要胶囊');
  assert.equal(/\.tw-sub\s*\{/.test(CSS), false, '对应的空样式已删除');
  assert.equal(/\.tw-chips\s*\{/.test(CSS), false, '摘要胶囊样式已删除');
  // 第一步（step 0）没有左右箭头：两个都隐藏；CSS 里要让 hidden 真正生效（否则 display:flex 会盖掉）
  assert.match(WIZARD, /navPrevEl\.hidden = st\.step === 0 \|\| st\.busy;/, '第一步隐藏「‹」');
  assert.match(WIZARD, /navNextEl\.hidden = st\.step === 0;/, '第一步隐藏「›」（必须点卡片才能前进）');
  assert.match(CSS, /\.tw-nav\[hidden\] \{ display: none; \}/, 'hidden 要真的盖掉 .tw-nav 的 display:flex');
  // 渲染完就同步箭头状态（第一步没有预览请求，不在这里同步会停留在上一页的状态），
  // 预览用 0 延迟立刻拉：翻页/点选不该再等 200ms 的防抖窗口
  assert.match(WIZARD, /footEl\.innerHTML = footHTML\(\);[\s\S]{0,260}syncFoot\(\);[\s\S]{0,80}requestPreview\(0\);/, 'render() 末尾要调用 syncFoot() 并立刻拉预览');
  // 未选路线时 validateStep('type') 不通过（前进按钮因此不可用），选中卡片直接进下一步
  assert.match(WIZARD, /if \(id === 'type'\) \{\s*if \(!st\.typeId\) return \{ ok: false, msg: '' \};/, '未选路线 → 校验不通过');
  assert.match(WIZARD, /if \(btn\.hasAttribute\('data-tw-type'\)\) \{[\s\S]{0,420}st\.step = 1;/, '选中卡片直接进入下一步');
  // 从后面的步骤退回第一张卡时，**重选同一条路线**也要能继续（第一步没有箭头）
  assert.equal(/if \(id === st\.typeId\) return;/.test(WIZARD), false, '不再「同一路线直接 return」');
  assert.match(WIZARD, /const same = id === st\.typeId;/, '区分同 / 不同路线');
  assert.match(WIZARD, /if \(!same\) \{[\s\S]{0,120}st\.reached = 1;/, '只有换路线才重置已到达步序');
});

test('第二步「日期」：居中标题 + 大卡片（大号日期 / 快选胶囊 / 带日历图标的日期框）', () => {
  const html = WIZARD.slice(WIZARD.indexOf('function dateStepHTML()'), WIZARD.indexOf('function envStepHTML()'));
  assert.match(html, /class="tw-card tw-datecard"/, '日期内容收在一张卡片里（复用通用卡片基座）');
  assert.match(html, /class="tw-bigvalue" id="twBigDate"/, '大号日期是视觉主体');
  assert.match(html, /class="tw-chipbtn' \+ on \+ '" data-tw-quickdate=/, '快选仍是胶囊按钮（昨天 / 今天 / 前天）');
  assert.match(html, /class="tw-datefield"/, '日期框：标签 + 取值 + 图标三段式');
  assert.match(html, /class="tw-datefield-k" id="twDateFieldK"[^>]*>' \+ esc\(t\('taskDateLabel'\)\)/, '框内上方是「报告日期」小标签');
  assert.match(html, /class="tw-datefield-in" id="twDate"/, '取值仍是原生 date 输入（保留 id 供事件绑定）');
  assert.match(html, /class="tw-datefield-ico" data-tw-datepick/, '右侧日历按钮');
  assert.match(WIZARD, /if \(btn\.hasAttribute\('data-tw-datepick'\)\) \{[\s\S]{0,220}showPicker/, '点日历按钮打开原生选择器（不支持则聚焦）');
  // 日期步「选完就前进」：快捷按钮 / 日历选择立即翻页；**手动键入则等失焦或回车**
  // （原生日期框分段编辑，填完「月」就已经是合法日期，此时翻页根本输不完完整日期）
  assert.match(WIZARD, /function advanceFromDate\(\)/, '日期确定后自动滑到下一步');
  assert.match(WIZARD, /st\.date = shiftYmd\(btn\.getAttribute\('data-tw-quickdate'\)\);[\s\S]{0,160}advanceFromDate\(\)/, '点「昨天 / 今天 / 前天」即前进');
  assert.match(WIZARD, /if \(el\.id === 'twDate'\) \{[\s\S]{0,260}if \(byTyping\) \{ syncFoot\(\); return; \}/, '键盘改值时 change 只落值不翻页');
  assert.match(WIZARD, /if \(byTyping\) \{ syncFoot\(\); return; \}[\s\S]{0,220}if \(!advanceFromDate\(\)\) syncFoot\(\);/, '日历选择（无键盘的 change）仍立即前进');
  assert.match(WIZARD, /backdrop\.addEventListener\('keydown', function \(e\) \{[\s\S]{0,140}e\.target\.id === 'twDate'\) dateTyping = true;/, '日期框里按键盘 → 标记手动输入');
  assert.match(WIZARD, /backdrop\.addEventListener\('focusout', function \(e\) \{[\s\S]{0,900}if \(!advanceFromDate\(\)\) syncFoot\(\);/, '失焦才滑到下一步');
  assert.match(WIZARD, /if \(stepId\(\) !== 'date' \|\| !backdrop\.contains\(el\)\) return;/, '翻页重绘后不再用旧值覆盖 st.date');
  assert.match(WIZARD, /if \(el && el\.id === 'twDate'\) \{[\s\S]{0,160}advanceFromDate\(\)/, '日期框里回车 = 确认并前进');
  assert.match(WIZARD, /if \(!el\.value\) return;/, '段未填完（value 为空）时不清空大号日期');
  // 年份上限：原生日期框的「年」段能敲到 6 位（Chrome 上限 275760）→ 202612-12-13
  assert.match(html, /id="twDate"[\s\S]{0,120}max="9999-12-31"/, '日期框带 max，浏览器自己卡住年份');
  assert.match(WIZARD, /function clampDateInput\(el\) \{[\s\S]{0,200}\.slice\(0, 4\)/, '年超过 4 位就截成前 4 位');
  assert.match(WIZARD, /if \(el\.id === 'twDate'\) \{\s*\n\s*\/\/ 年敲成 6 位（202612-12-13）时先拉回来\s*\n\s*clampDateInput\(el\);/, 'input 路径兜底');
  assert.match(WIZARD, /if \(el\.id === 'twDate'\) \{\s*\n\s*clampDateInput\(el\);/, 'change 路径兜底');
  assert.match(WIZARD, /data-tw-optfree="' \+ esc\(o\.id\) \+ '" value="' \+ esc\(v\) \+ '" max="9999-12-31"/, '额外参数的日期框同样加上限');
  // 年份下限 2020：不合法时标签位就地变红提示，并禁止前进
  assert.match(WIZARD, /const MIN_DATE_YEAR = 2020;/, '年份下限 2020');
  assert.match(WIZARD, /if \(dateYearTooEarly\(\)\) return \{ ok: false, msg: '' \};/, '早于 2020 不让走（提示在日期框内，不重复报一遍）');
  assert.match(html, /class="tw-datefield-k" id="twDateFieldK" aria-live="polite"/, '标签位带 id + aria-live，供就地改写');
  assert.match(WIZARD, /function syncDateWarn\(\) \{[\s\S]{0,260}k\.classList\.toggle\('is-bad', bad\);/, '不合法时切红');
  assert.match(WIZARD, /k\.textContent = bad \? t\('taskDateYearMin'\)/, '提示文案走 i18n');
  assert.match(WIZARD, /function syncFoot\(\) \{[\s\S]{0,200}syncDateWarn\(\);/, '每次 syncFoot 都刷新提示（打字时即时可见）');
  assert.match(CSS, /\.tw-datefield-k\.is-bad \{ color: var\(--fail\);/, '标签变红');
  LANGS.forEach((lang) => assert.match(I18N[lang].taskDateYearMin, /\{year\}/, lang + '.taskDateYearMin 需要 {year}'));
  assert.match(WIZARD, /if \(!validateStep\('date'\)\.ok\) return false;/, '日期不合法（如清空）时留在本页');
  // 版式：日期步走居中版式（不再用左说明 + 右卡片）
  assert.match(WIZARD, /const inner = paths \? typeStepHTML\(\) : centerSlideHTML\(id, stepBodyHTML\(\)\);/, '除第一步外都走居中卡片版式');
  assert.match(WIZARD, /class="tw-center-title">' \+ esc\(meta\.title\)/, '居中大标题');
  assert.match(WIZARD, /date: \{ title: t\('taskDateTitle'\)/, '标题文案用「选择报告日期」');
  // CSS
  assert.match(CSS, /\.tw-body\.is-center \{/, '居中版式的内边距');
  assert.match(CSS, /\.tw-card \{[\s\S]{0,260}border-radius: 22px/, '卡片圆角');
  assert.match(CSS, /\.tw-datecard \{[\s\S]{0,80}width: min\(640px, 100%\)/, '日期卡片定宽居中');
  assert.match(CSS, /\.tw-bigvalue \{[\s\S]{0,200}text-align: center/, '大号日期居中');
  assert.match(CSS, /\.tw-chipbtn \{[\s\S]{0,120}flex: 1 1 0/, '快选三颗等宽');
  assert.match(CSS, /\.tw-chipbtn\.on \{[\s\S]{0,160}linear-gradient/, '选中项用渐变填充');
  assert.match(CSS, /\.tw-datefield \{[\s\S]{0,260}grid-template-columns: minmax\(0, 1fr\) auto/, '日期框两列（取值 / 图标）');
  assert.match(CSS, /\.tw-datefield-in::-webkit-calendar-picker-indicator \{ opacity: 0/, '原生小日历图标隐藏（改用我们的图标）');
  // 顶栏类型胶囊 + 底部提示 + 命令条提示符
  assert.match(WIZARD, /<span class="tw-typebadge" id="twTypeBadge" hidden><\/span>/, '顶栏带类型胶囊（默认隐藏）');
  assert.match(WIZARD, /typeBadgeEl\.hidden = !show;/, '选了路线且离开第一步才显示胶囊');
  assert.match(CSS, /\.tw-typebadge \{[\s\S]{0,200}border-radius: 999px/, '胶囊样式');
  assert.match(WIZARD, /class="tw-foothint">' \+ esc\(t\('taskFootHint'\)\)/, '底部圆点下方一行提示');
  assert.match(CSS, /\.tw-footmain \{[\s\S]{0,140}grid-template-columns: 1fr auto 1fr/, '底部三栏：错误 / 圆点居中 / 操作');
  assert.match(WIZARD, /class="tw-prevbar-prompt" aria-hidden="true">&gt;_</, '命令条左侧是终端提示符图标');
  assert.match(WIZARD, /class="tw-copyico" aria-hidden="true">⧉</, '复制按钮带图标');
  LANGS.forEach((lang) => {
    ['taskDateTitle', 'taskFootHint'].forEach((k) => assert.equal(typeof I18N[lang][k], 'string', lang + ' 缺 ' + k));
  });
  assert.equal(I18N['zh-CN'].taskDateTitle, '选择报告日期');
});

test('命令预览：文字被省略时点击命令区域弹出完整命令（复用 .val-panel 浮层）', () => {
  // 溢出判定：scrollWidth > clientWidth 才打 is-clipped（短命令点了不弹）
  assert.match(WIZARD, /function syncPreviewClip\(\) \{[\s\S]{0,220}classList\.toggle\('is-clipped', codeEl\.scrollWidth > codeEl\.clientWidth \+ 1\)/, '按实际溢出标记');
  assert.match(WIZARD, /previewBarEl\.innerHTML = '<span class="tw-prevbar-prompt"[\s\S]{0,180}syncPreviewClip\(\);/, '每次重绘命令条都重算');
  assert.match(WIZARD, /window\.addEventListener\('resize', syncPreviewClip\);/, '窗口尺寸变化也重算');
  // 点击：只有被截断的 code 才弹浮层
  assert.match(WIZARD, /const codeEl = e\.target\.closest \? e\.target\.closest\('\.tw-previewbar code'\) : null;/, '点命令区域');
  assert.match(WIZARD, /codeEl\.classList\.contains\('is-clipped'\) && st\.preview && st\.preview\.display\) \{[\s\S]{0,260}openCmdPanel\(usePointer \? e\.clientX : r\.left \+ 8, usePointer \? e\.clientY : r\.top, String\(st\.preview\.display\)\);/, '只有被截断才弹，并且把光标坐标传进去');
  // 浮层：与主列表同一套 .val-panel 皮肤 + 复制按钮 + 视口内定位
  assert.match(WIZARD, /panel\.className = 'val-panel tw-cmdpanel';/, '复用 .val-panel');
  assert.match(WIZARD, /<pre class="val-panel-pre">' \+ esc\(text\) \+ '<\/pre>'/, '完整内容按多行显示');
  assert.match(WIZARD, /data-tw-copypanel/, '浮层内可复制');
  assert.match(WIZARD, /function openCmdPanel\(x, y, text\) \{[\s\S]{0,160}if \(cmdPanel\) \{ closeCmdPanel\(\); return; \}/, '再点一次收起');
  assert.match(WIZARD, /let left = x \+ 10;\s*\n\s*let top = y \+ 14;/, '浮层跟在鼠标处（光标右下方）；光标坐标作锥点');
  assert.match(WIZARD, /if \(left \+ pw > window\.innerWidth - 8\) left = Math\.max\(8, x - pw - 10\);/, '右边放不下→翻到光标左侧');
  assert.match(WIZARD, /if \(top \+ ph > window\.innerHeight - 8\) top = Math\.max\(8, y - ph - 14\);/, '下面放不下→翻到光标上方');
  // 关闭时机：Esc / 点外面 / 翻页重绘 / 关窗
  assert.match(WIZARD, /if \(e\.key === 'Escape' && cmdPanel\) \{ closeCmdPanel\(\); e\.preventDefault\(\); return; \}/, 'Esc 关闭');
  assert.match(WIZARD, /if \(panel\.contains\(e\.target\) \|\| e\.target\.closest\('\.tw-previewbar code'\)\) return;/, '点外面关闭');
  assert.match(WIZARD, /function render\(\) \{[\s\S]{0,140}closeCmdPanel\(\);/, '重绘 / 翻页收起');
  assert.match(WIZARD, /function closeWizard\(\) \{[\s\S]{0,260}closeCmdPanel\(\);[\s\S]{0,120}removeEventListener\('resize', syncPreviewClip\)/, '关窗清理');
  // 样式
  assert.match(CSS, /\.tw-previewbar code\.is-clipped \{ cursor: zoom-in; \}/, '被截断时鼠标变可放大');
});

test('默认日期按固定时区算（默认香港，可配 steps.date.timeZone），不用本机时区', () => {
  assert.match(WIZARD, /const DEFAULT_DATE_TZ = 'Asia\/Hong_Kong';/, '默认时区 = 香港');
  assert.match(WIZARD, /function ymdInTz\(offsetDays, tz\) \{[\s\S]{0,460}timeZone: z, year: 'numeric'/, '用 Intl 按指定时区取「今天」');
  assert.match(WIZARD, /catch \(e\) \{ parts = fmt\(DEFAULT_DATE_TZ\); \}/, '时区名写错 → 回落默认，不能抛异常');
  assert.match(WIZARD, /function shiftYmd\(offsetDays\) \{ return ymdInTz\(offsetDays, DATE_TZ\); \}/, '昨天 / 今天 / 前天走同一套时区');
  assert.equal(/d\.getDate\(\) \+ Number\(offsetDays/.test(WIZARD), false, '不再用本机时区的 Date 偏移');
  assert.match(WIZARD, /DATE_TZ = \(cfg && cfg\.steps && cfg\.steps\.date && cfg\.steps\.date\.timeZone\) \|\| DEFAULT_DATE_TZ;/, '配置可覆盖时区');
  // 日期页那句说明要显示当前时区
  assert.match(WIZARD, /date: \{ title: t\('taskDateTitle'\), lead: t\('taskDateHint'\)\.replace\('\{tz\}', DATE_TZ\) \}/, '说明文案带上时区');
  LANGS.forEach((lang) => assert.match(I18N[lang].taskDateHint, /\{tz\}/, lang + '.taskDateHint 需要 {tz}'));
  // 两个配置文件都显式写上香港时区
  assert.equal(TASK_CFG.steps.date.timeZone, 'Asia/Hong_Kong', 'dev/test 配置：香港时区');
  assert.equal(TASK_CFG_PROD.steps.date.timeZone, 'Asia/Hong_Kong', 'prod 配置：香港时区');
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
  assert.match(WIZARD, /const btn = e\.target\.closest\('button, \[data-tw-goto\]'\);/, '点背景（非按钮）不关窗：唯一关闭入口是右上角 ✕');
  assert.match(WIZARD, /const onBusyKey = function \(e\) \{[\s\S]{0,260}e\.preventDefault\(\);/, '锁定期间 Tab 不跑出抽屉');
  assert.match(WIZARD, /data-tw-stop/, '执行中提供停止');
  assert.match(WIZARD, /fetch\('\/api\/task\/preview'/, '最后一步要能预览命令');
  // 默认日期「昨天」：日期步使用 defaultOffsetDays
  assert.match(WIZARD, /function defaultDate\(\)[\s\S]{0,220}defaultOffsetDays : -1/, '默认日期按配置偏移（默认昨天）');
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
  assert.match(CSS, /\.tw-previewbar \{[\s\S]{0,420}background: var\(--tw-code-bg\)/, '预览条底色走主题派生变量（不写死深海军蓝）');
  assert.match(CSS, /--tw-code-bg: color-mix\(in srgb, var\(--accent\) 5%, var\(--surface-2\)\)/, '浅色主题：一层很淡的强调色浅底');
  assert.match(CSS, /body\.theme-dark \.tw-backdrop[\s\S]{0,900}--tw-code-bg: var\(--surface-2\)/, '深色主题：命令条用更暗一级的 --surface-2（凹陷代码条，与输入框同层）');
  assert.equal(/#0f172a|#0b1220|#111c2f/.test(CSS), false, '向导样式里不应再有写死的深蓝底色（全部走主题变量）');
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
  // 结果摘要：侧栏内容比终端矮时把空白填上（用时 / 退出码 / 输出行数）
  assert.match(WIZARD, /function resultSummaryHTML\(\)/, '跑完后有「执行结果」摘要块');
  assert.match(WIZARD, /class="tw-side-k">' \+ esc\(t\('taskResultTitle'\)\)/, '摘要块标题走 i18n');
  assert.match(WIZARD, /t\('taskOutputLines'\)\.replace\('\{n\}', String\(lines\)\)/, '输出行数来自实测输出');
  assert.match(CSS, /\.tw-side-body \{[\s\S]{0,160}overflow: auto/, '内容区自己滚，操作按钮不被顶出视线');
  assert.match(CSS, /\.tw-side-acts \{ flex: none; display: grid/, '操作区固定在侧栏最下方');
  // 终端视图不能带着向导的页面类（.tw-body.is-center 会把两栏居中缩窄）
  assert.match(WIZARD, /bodyEl\.classList\.remove\('is-paths', 'is-center'\);/, '进入终端视图前清掉向导版式类');
  assert.match(CSS, /\.tw-kv-row \{[\s\S]{0,200}border-bottom: 1px solid var\(--border\)/, '参数行之间有细线分隔');
  assert.match(CSS, /\.tw-term-card \{[\s\S]{0,200}border-radius: 12px/, '终端卡片圆角');  assert.match(CSS, /\.tw-run-main \{ flex: 1; min-width: 0; display: flex; padding: 14px; \}/, '终端卡片四周留白');
  assert.match(CSS, /\.tw-term-head \{[\s\S]{0,160}background: var\(--tw-term-head\)/, '终端顶栏用主题推导色板（与输出区同一张卡）');
  assert.match(CSS, /\.tw-slide\[data-anim="next"\] \{ animation: tw-page-next/, '前进时横向切入');
  assert.match(CSS, /\.tw-slide\[data-anim="prev"\] \{ animation: tw-page-prev/, '后退时反向切入');
  assert.match(CSS, /\.tw-drawer\.is-term \{[\s\S]{0,160}height: 100%/, '执行时画布放大给终端');
  assert.match(CSS, /\.tw-term-body \{[\s\S]{0,200}background: var\(--tw-term-bg\)/, '终端底色来自主题色板');
  // 大标题 + 一句话说明：一屏只讲一件事
  assert.match(CSS, /\.tw-center-title \{[\s\S]{0,160}font-size: 34px/, '页面大标题');
  assert.match(WIZARD, /class="tw-center-title"/, '渲染时要输出大标题');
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
    'taskStop', 'taskClose', 'taskDisabled', 'taskNotConfigured', 'taskNewTitle',
    'taskResultTitle', 'taskOutputLines'];
  LANGS.forEach((lang) => {
    need.forEach((k) => {
      assert.equal(typeof I18N[lang][k], 'string', lang + '.' + k + ' 缺失');
      assert.ok(I18N[lang][k].length > 0, lang + '.' + k + ' 不应为空');
    });
    assert.match(I18N[lang].taskProjectsCount, /\{n\}/, lang + '.taskProjectsCount 需要 {n}');
    assert.match(I18N[lang].taskOutputLines, /\{n\}/, lang + '.taskOutputLines 需要 {n}');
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

test('任务信息页输入要立刻刷新命令预览（与其它输入框一致）', () => {
  // 回归：twName / twDesc / twTags 曾只调 syncFoot()，预览条停留在上一次的命令
  assert.match(WIZARD, /if \(el\.id === 'twName'\) \{ st\.meta\.name = el\.value; syncFoot\(\); requestPreview\(\); return; \}/, '任务名输入 → 刷新预览');
  assert.match(WIZARD, /if \(el\.id === 'twDesc'\) \{ st\.meta\.desc = el\.value; syncFoot\(\); requestPreview\(\); return; \}/, '描述输入 → 刷新预览');
  assert.match(WIZARD, /if \(el\.id === 'twTags'\) \{ st\.meta\.tags = el\.value; syncFoot\(\); requestPreview\(\); return; \}/, '标签输入 → 刷新预览');
});

test('超时与手动取消要区分开：状态 / 徽标 / 底栏提示都单独处理', () => {
  // 服务端：超时独立记账，不再复用 cancelRequested
  assert.match(RUNNER, /timedOut: false,/, '任务对象要有 timedOut 标志');
  assert.match(RUNNER, /task\.timedOut = true;/, '超时回调置 timedOut');
  assert.match(RUNNER, /const status = task\.timedOut \? 'timeout'/, '超时 → status=timeout');
  assert.match(RUNNER, /\[超时\] 超过 ' \+ cli\.timeoutMs \+ ' ms/, '输出里要留超时说明');
  // 前端：四种状态各自有文案 / 徽标，底栏给超时提示
  assert.match(WIZARD, /if \(st\.status === 'timeout'\) return '<span class="tw-badge warn">'/, '侧栏要有「超时」徽标');
  assert.match(WIZARD, /res\.status === 'timeout' \? 'timeout'/, 'finishRun 要识别 timeout');
  assert.match(WIZARD, /st\.result\.timedOut[\s\S]{0,140}taskTimeoutNotice/, '底栏要显示超时提示');
  LANGS.forEach((lang) => {
    assert.equal(typeof I18N[lang].taskStatusTimeout, 'string', lang + '.taskStatusTimeout 缺失');
    assert.match(I18N[lang].taskTimeoutNotice, /\{ms\}/, lang + '.taskTimeoutNotice 需要 {ms}');
  });
});

test('<html lang> 跟随语言切换（屏幕阅读器 / :lang() 依赖它）', () => {
  assert.match(APP, /document\.documentElement\.lang = LANG;/, 'applyStaticText 里要同步 <html lang>');
});

test('结果页按钮开关：ui.copyOutput / ui.downloadOutput，prod 默认隐藏（含重新扫描批次）', () => {
  // 前端：两颗按钮都过 uiOn()，只有显式 false 才不渲染
  assert.match(WIZARD, /function uiOn\(name\) \{[\s\S]{0,140}return u\[name\] !== false;/, 'uiOn：只有显式 false 才关');
  assert.match(WIZARD, /\(uiOn\('copyOutput'\)[\s\S]{0,160}data-tw-copyterm/, '【复制输出】受 ui.copyOutput 控制');
  assert.match(WIZARD, /\(uiOn\('downloadOutput'\)[\s\S]{0,160}data-tw-dl/, '【下载输出】受 ui.downloadOutput 控制');
  // 服务端：只认 === false，不写=显示；并下发到浏览器
  const RUNNER_SRC = read(path.join(SRC, 'lib', 'task-runner.js'));
  assert.match(RUNNER_SRC, /copyOutput: uiRaw\.copyOutput !== false,/, 'normalize：默认开');
  assert.match(RUNNER_SRC, /ui: \{ copyOutput: c\.ui\.copyOutput !== false, downloadOutput: c\.ui\.downloadOutput !== false \}/, 'sanitize：下发 ui.*');

  // 配置：dev/test 全开；prod 三颗全隐藏
  assert.deepEqual(TASK_CFG.ui, { copyOutput: true, downloadOutput: true }, 'dev/test 显示两颗按钮');
  assert.equal(TASK_CFG.taskTypes.find((x) => x.id === 'validate').rescanAfterRun, true, 'dev/test 显示【重新扫描批次】');
  assert.deepEqual(TASK_CFG_PROD.ui, { copyOutput: false, downloadOutput: false }, 'prod 隐藏【复制输出】【下载输出】');
  assert.equal(TASK_CFG_PROD.taskTypes.find((x) => x.id === 'validate').rescanAfterRun, false, 'prod 隐藏【重新扫描批次】');
});
