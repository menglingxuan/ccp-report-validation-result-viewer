// 「各 item 失败情况」列表的交互/性能回归测试。
//
// 背景：item 数一多，这个列表点折叠、翻页、排序都会明显卡一下。原因不是 DOM 大（本来就只有 30 行/页），
// 而是**每次交互都重新跑了一遍整批统计**（renderHealthBody → Worker 重算），而且：
//   ① 页码按钮是把 1..pages 全量渲染（一万个 item → 300+ 个按钮）；
//   ② 每次重算都要通过 postMessage 把整份 items **结构化克隆**一遍；
//   ③ 行里只有「失败/总数」，看不出通过率。
// 现在：
//   - 折叠 / 翻页 / 排序改用缓存的统计结果重绘（repaintHealthFromCache），不再重算；
//   - 页码复用 pageItems() 做窗口化（‹ 1 … 5 6 7 … 20 ›）；
//   - 行内显示「失败/总数 + 通过率%」，标题带总数徽章、页脚显示当前区间；
//   - items 只在数据 / 忽略配置 / Worker 实例变化时下发，Worker 侧缓存复用。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageItems, DESC_EX_PAGER_MAX_ITEMS } from '../public/core.js';

const SRC_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(SRC_DIR, 'public');
const read = (p) => fs.readFileSync(p, 'utf8');
const APP = read(path.join(PUBLIC_DIR, 'app.js'));
const CORE = read(path.join(PUBLIC_DIR, 'core.js'));
const WORKER = read(path.join(PUBLIC_DIR, 'worker.js'));
const HTML = read(path.join(PUBLIC_DIR, 'index.html'));

function bodyOf(sig) {
  const start = APP.indexOf(sig);
  assert.notEqual(start, -1, '未找到：' + sig);
  let i = APP.indexOf('{', start);
  let depth = 0;
  for (; i < APP.length; i++) {
    if (APP[i] === '{') depth++;
    else if (APP[i] === '}') { depth--; if (depth === 0) return APP.slice(start, i + 1); }
  }
  throw new Error('花括号未闭合：' + sig);
}

test('页码：窗口化渲染（不再 1..pages 全量出按钮），且与 pageItems 规则一致', () => {
  const pager = bodyOf('function healthPagerHTML(kind, pages, page)');
  assert.match(pager, /pageItems\(page, pages\)/, '页码应由 pageItems 生成（窗口化 + 省略号）');
  assert.equal(/for \(let i = 1; i <= pages; i\+\+\)/.test(pager), false, '不应再全量渲染页码按钮');
  assert.match(pager, /pg-gap/, '应渲染省略号占位');
  // 窗口化后按钮数有上限：即使 300 页也只到个位数。
  const items = pageItems(150, 300);
  assert.ok(items.length <= DESC_EX_PAGER_MAX_ITEMS, '页码项数应受限，实际：' + items.length);
  assert.ok(items.includes(null), '中间应有省略号');
  assert.equal(items[0], 1, '总是显示首页');
  assert.equal(items[items.length - 1], 300, '总是显示末页');
});

test('「Item 详细列表」：搜索行 + 表格式结果，百分比两位小数', () => {
  const body = bodyOf('function renderHealthPerItem(h, entries)');
  // 页签名已经写明了「Item 详细列表（共 N 个）」，面板里只留搜索框
  assert.match(body, /class="hp-head"/, '应有搜索行');
  assert.equal(/class="hp-title"/.test(body), false, '面板内不再重复标题');
  assert.match(body, /id="healthItemSearch"/, '应有搜索框');
  assert.match(body, /placeholder="' \+ esc\(t\('healthItemSearch'\)\)/, '搜索框应提示搜什么');
  assert.equal(/data-fold="peritem"/.test(body), false, '页签里不需要折叠按钮');
  // 表格列：Item | 字段总数 | 通过字段数 | 失败字段数 | 通过率 | 分布 | 详情
  assert.match(body, /<table class="hp-table">/, '结果应为表格式');
  const head = body.slice(body.indexOf('<thead>'), body.indexOf('</thead>'));
  const thOrder = ["t('colItemId')", "t('fieldsTotal')", "t('healthColPassFields')", "t('healthColFailFields')", "t('passRate')", "t('healthColDist')"];
  let last = -1;
  thOrder.forEach((k) => {
    const at = head.indexOf(k);
    assert.ok(at > last, '表头顺序不对：' + k);
    last = at;
  });
  // 单元格：字段总数 / 通过字段数 / 失败字段数 同色，再是通过率 / 堆叠条 / 详情
  assert.match(body, /<td class="hp-num mono">' \+ p\.total/, '字段总数列');
  assert.match(body, /<td class="hp-num mono">' \+ passedN/, '通过字段数列与字段总数同色');
  assert.match(body, /<td class="hp-num mono">' \+ p\.failed/, '失败字段数列与字段总数同色');
  assert.equal(/hp-num pass|hp-num fail/.test(APP), false, '数值列不再单独着红绿');
  assert.match(body, /class="hp-item-pct">' \+ rateText2\(passedN, p\.total\)/, '通过率列（与其它数值同色）');
  assert.match(body, /class="hp-seg pass" style="width:' \+ passPct/, '绿段 = 通过占比');
  assert.match(body, /class="hp-seg fail" style="width:' \+ failPct/, '红段 = 失败占比');
  assert.equal(/hp-seg warn/.test(body), false, '不应有警告色段（item 无 WARN 结果类型）');
  assert.equal(/hp-pill/.test(body), false, '状态胶囊已移除');
  // 两位小数 + 百分比颜色（100% 绿，否则红）；且只有真·100% 才显示 100.00%（见 core.js rateText2）
  assert.match(APP, /rateLabel, ratePct, rateText2,/, 'app 应从 core 引入 rateText2');
  assert.match(CORE, /export function rateText2\(passed, total\) \{\s*\r?\n\s*if \(!total\) return '0\.00%';\s*\r?\n\s*const pct = passed \/ total \* 100;\s*\r?\n\s*if \(passed < total && pct\.toFixed\(2\) === '100\.00'\)/, '通过率两位小数且有失败时不给 100.00%');
  assert.equal(/rateCls/.test(APP), false, '通过率不再按红/绿分色（红绿只留给分布堆叠条）');
  // 悬停说明、区间页脚、分页、空结果
  assert.match(body, /t\('passed'\) \+ ' ' \+ passedN \+ ' \/ ' \+ t\('failed'\)/, '悬停说明');
  assert.match(body, /hp-item-meta/);
  assert.match(APP, /const HEALTH_PERITEM_PAGE_SIZE = 10;/, '默认为 10 条/页');
  assert.match(body, /HEALTH_PERITEM_PAGE_SIZE/, '仍应分页');
  assert.match(body, /t\('healthItemNoMatch'\)/, '无匹配时应有提示');
  // 作用域内 0 个字段的 item 不列（过滤逻辑落在 healthPerItemEntries，页签计数与表格共用）
  const entriesFn = bodyOf('function healthPerItemEntries(h)');
  assert.match(entriesFn, /if \(!\(p\.total > 0\)\) return false;/, '应过滤掉作用域内无字段的 item');
});

test('搜索：只匹配 item id / 平台 Trade ID，纯前端过滤不重算', () => {
  const entriesFn = bodyOf('function healthPerItemEntries(h)');
  assert.match(APP, /let HEALTH_ITEM_SEARCH = '';/, '应有列表搜索状态');
  assert.match(entriesFn, /const q = HEALTH_ITEM_SEARCH\.trim\(\)\.toLowerCase\(\);/, '取当前搜索词');
  assert.match(entriesFn, /const id = String\(p\.id == null \? '' : p\.id\)\.toLowerCase\(\);/, '缺 id 的行走安全串而不是崩');
  assert.match(entriesFn, /id\.indexOf\(q\) !== -1 \|\| String\(pidOf\(p\.id\)\)\.toLowerCase\(\)\.indexOf\(q\) !== -1/,
    '只搜 item id 或平台 Trade ID');
  assert.match(APP, /function platformIdLookup\(on\) \{/, '平台 Trade ID 应走查表');
  assert.match(APP, /m\.set\(it\.tradeId, it\.platformOriTradeId \|\| ''\)/, '查表取 platformOriTradeId');
  // 输入事件：更新搜索词 + 回第 1 页 + 缓存重绘（不重算）
  assert.match(APP, /if \(e\.target\.id === 'healthItemSearch'\) \{/);
  assert.match(APP, /if \(e\.target\.id !== 'healthItem2Search'\) return;/, '第二个列表也有搜索框');
  assert.match(APP, /HEALTH_ITEM_SEARCH = e\.target\.value;[\s\S]{0,120}HEALTH_PAGE\.peritem = 1;[\s\S]{0,40}repaintHealthFromCache\(\);/,
    '输入时应重置页码并只重绘');
  // 重绘会重建输入框：必须还原焦点与光标，否则输入第二个字符就丢焦点
  assert.match(APP, /const focusId = \(active && \(active\.id === 'healthItemSearch' \|\| active\.id === 'healthItem2Search'\)\)/, '两个搜索框都还原焦点');
  assert.match(APP, /input\.setSelectionRange\(caret, caret\)/, '重绘后应还原光标');
  // 每次开窗清空搜索词
  assert.match(APP, /HEALTH_ITEM_SEARCH = '';[\s\S]{0,260}HEALTH_PAGE\.peritem = 1;[\s\S]{0,80}document\.body\.appendChild\(backdrop\);/);
});

test('上下层之间可拖动调整高度（分隔条 + 高度保持）', () => {
  let state = /let HEALTH_SPLIT_H = 0;/.test(APP);
  assert.ok(state, '应有上层高度状态（0 = 自动）');
  const paint = bodyOf('function paintHealthBody(h)');
  assert.match(paint, /'<div class="ho-tier1' \+ \(HEALTH_SPLIT_H \? ' sized' : ''\)/, '上层按拖动高度加 sized 类');
  assert.match(paint, /style="height:' \+ HEALTH_SPLIT_H \+ 'px"/, '上层应用拖定高度');
  assert.match(paint, /class="ho-splitter" id="healthSplitter" role="separator"/, '应有分隔条');
  assert.match(paint, /t\('healthSplitTip'\)/, '分隔条应有提示文案');
  // 拖拽：改高度 + 夹在 180 与「弹窗高度 - 150」之间，松手后移除监听
  const open = bodyOf('async function openHealthOverview()');
  assert.match(open, /e\.target\.closest\('#healthSplitter'\)/, '应识别分隔条');
  assert.match(open, /const maxH = Math\.max\(180, Math\.round\(body\.clientHeight - 150\)\);/, '上限给下层留空间');
  assert.match(open, /const h = Math\.max\(180, Math\.min\(maxH, startH \+ ev\.clientY - startY\)\);/, '高度按拖动距离计算并夹紧');
  assert.match(open, /HEALTH_SPLIT_H = Math\.round\(h\);/, '拖动结果写入状态（重绘后保持）');
  assert.match(open, /document\.body\.classList\.remove\('ho-resizing'\);/, '松手后恢复光标');
  assert.match(open, /HEALTH_SPLIT_H = 0;/, '每次开窗回到自动高度');
  // 样式：分隔条可拖、设高后层内滚（避免两层滚动条）
  assert.match(HTML, /\.ho-splitter \{[^}]*cursor: ns-resize;/, '分隔条显示上下拖动光标');
  assert.match(HTML, /\.ho-tier1 \{ overflow-y: auto; \}/, '上层可内部滚动');
  assert.match(HTML, /\.ho-tier1\.sized \.health-charts \{ max-height: none; overflow-y: visible; \}/, '设高后图表区不再二次滚动');
  assert.match(HTML, /body\.ho-resizing \{ cursor: ns-resize;/, '拖动时全局光标');
});

test('窗口宽度可拖动（右边缘抓手 + 不缓存 + 拖宽后图表自适应列数）', () => {
  assert.match(APP, /let HEALTH_WIN_W = 0;/, '应有窗口宽度状态（0 = 样式表默认宽度）');
  assert.match(APP, /const HEALTH_WIN_MIN = 520;/, '最小宽度');
  const open = bodyOf('async function openHealthOverview()');
  assert.match(open, /class="ho-winresize" id="healthWinResize" role="separator" aria-orientation="vertical"/, '面板右边缘应有抓手');
  assert.match(open, /t\('healthWinResize'\)/, '抓手带提示文案');
  assert.match(open, /e\.target\.closest\('#healthWinResize'\)/, '应识别抓手');
  assert.match(open, /const w = Math\.max\(HEALTH_WIN_MIN, Math\.min\(maxW, Math\.round\(startW \+ ev\.clientX - startX\)\)\);/, '宽度按拖动距离计算并夹紧');
  assert.match(open, /HEALTH_WIN_W = w;/, '拖动结果写入状态');
  assert.match(open, /modal\.style\.width = w \+ 'px';/, '面板宽度跟着拖动走');
  assert.match(open, /modal\.style\.maxWidth = 'none';/, '拖宽后解除 1260px 上限');
  assert.match(open, /modal\.classList\.toggle\('ho-wide', w > 1300\);/, '够宽时切到自适应列数');
  assert.match(open, /document\.body\.classList\.remove\('ho-winresizing'\);/, '松手后恢复光标');
  assert.match(open, /document\.body\.appendChild\(backdrop\);[\s\S]{0,80}applyHealthWinSize\(backdrop\);/, '开窗按当前状态应用尺寸');
  assert.match(open, /else if \(e\.target\.closest\('#healthWinResize'\)\) HEALTH_WIN_W = 0;/, '双击右边缘抓手只复位宽度');
  // 宽 / 高**不缓存**：不写 localStorage、也不读回；每次开窗都回默认尺寸
  assert.equal(/healthWinW/.test(APP), false, '宽度不写进本地偏好');
  assert.equal(/healthWinH/.test(APP), false, '高度不写进本地偏好');
  assert.match(open, /HEALTH_SPLIT_H = 0;[\s\S]{0,160}HEALTH_WIN_W = 0;[\s\S]{0,80}HEALTH_WIN_H = 0;/, '每次开窗清除拖定的宽 / 高');
  const winDrag = open.slice(open.indexOf("document.body.classList.remove('ho-winresizing');"), open.indexOf('const rzH ='));
  assert.equal(/savePrefs\(\)/.test(winDrag), false, '拖动结束后不写偏好');
  // 样式：抓手可拖 + 拖宽后图表列数自适应
  assert.match(HTML, /\.ho-winresize \{[^}]*cursor: col-resize;/, '抓手显示左右拖动光标');
  assert.match(HTML, /body\.ho-winresizing \{ cursor: col-resize;/, '拖动时全局光标');
  assert.match(HTML, /\.modal\.modal-health\.ho-wide \.health-charts \{ grid-template-columns: repeat\(auto-fit, minmax\(190px, 1fr\)\); \}/, '拖宽后图表列数自适应');
  // 文案三语齐全
  const I18N = JSON.parse(read(path.join(PUBLIC_DIR, 'i18n.json')));
  ['zh-CN', 'zh-HK', 'en'].forEach((l) => assert.ok(I18N[l].healthWinResize, l + ' 应有 healthWinResize'));
});

test('窗口高度可拖动（下边缘抓手 + 拖高后图表区解除限高 + 双击复位）', () => {
  assert.match(APP, /let HEALTH_WIN_H = 0;/, '应有窗口高度状态（0 = 样式表默认高度）');
  assert.match(APP, /const HEALTH_WIN_MIN_H = 320;/, '最小高度');
  const open = bodyOf('async function openHealthOverview()');
  assert.match(open, /class="ho-winresize-h" id="healthWinResizeH" role="separator" aria-orientation="horizontal"/, '面板下边缘应有抓手');
  assert.match(open, /t\('healthWinResizeH'\)/, '抓手带提示文案');
  assert.match(open, /e\.target\.closest\('#healthWinResizeH'\)/, '应识别下边缘抓手');
  assert.match(open, /const h2 = Math\.max\(HEALTH_WIN_MIN_H, Math\.min\(maxH2, Math\.round\(startH \+ ev\.clientY - startY2\)\)\);/, '高度按拖动距离计算并夹紧');
  assert.match(open, /HEALTH_WIN_H = h2;/, '拖动结果写入状态');
  assert.match(open, /modal\.style\.height = h2 \+ 'px';/, '面板高度跟着拖动走');
  assert.match(open, /modal\.classList\.add\('ho-tall'\);/, '拖高后给面板加 ho-tall');
  assert.match(open, /document\.body\.classList\.remove\('ho-winresizing-h'\);/, '松手后恢复光标');
  assert.match(open, /if \(e\.target\.closest\('#healthWinResizeH'\)\) HEALTH_WIN_H = 0;/, '双击下边缘抓手只复位高度');
  // 高度也不缓存（点「松手后恢复光标」后的收尾不能写偏好）
  const hDrag = open.slice(open.indexOf("document.body.classList.remove('ho-winresizing-h');"), open.indexOf('const sp ='));
  assert.equal(/savePrefs\(\)/.test(hDrag), false, '拖动结束后不写偏好');
  // 上限与宽度一套规则（遮罩可用尺寸 − 40）
  assert.match(bodyOf('function healthWinMaxH(backdrop)'), /return Math\.max\(HEALTH_WIN_MIN_H, Math\.round\(base - 40\)\);/, '高度上限 = 遮罩可用高度 − 40');
  const size = bodyOf('function applyHealthWinSize(backdrop)');
  assert.match(size, /modal\.style\.height = h \+ 'px';/, '按状态应用高度');
  assert.match(size, /modal\.style\.maxHeight = 'none';/, '拖高后解除 92vh 上限');
  assert.match(size, /modal\.classList\.add\('ho-tall'\);/, '还原时加回 ho-tall');
  // 样式：下边缘可拖 + 拖高后图表区 / 卡内条形不再限高 + 两个抓手不重叠
  assert.match(HTML, /\.ho-winresize-h \{[^}]*cursor: ns-resize;/, '下边缘抓手显示上下拖动光标');
  assert.match(HTML, /body\.ho-winresizing-h \{ cursor: ns-resize;/, '拖动时全局光标');
  assert.match(HTML, /\.modal\.modal-health\.ho-tall \.health-charts \{ max-height: none; overflow-y: visible; \}/, '拖高后图表区不再自己限高');
  assert.match(HTML, /\.modal\.modal-health\.ho-tall \.chart-bars \{ max-height: none; overflow-y: visible; \}/, '拖高后卡内条形列表也摊开');
  assert.match(HTML, /\.ho-winresize \{[^}]*bottom: 12px;/, '右边缘抓手避开右下角');
  assert.match(HTML, /\.ho-winresize-h \{[^}]*right: 12px;/, '下边缘抓手避开右下角');
  const I18N = JSON.parse(read(path.join(PUBLIC_DIR, 'i18n.json')));
  ['zh-CN', 'zh-HK', 'en'].forEach((l) => assert.ok(I18N[l].healthWinResizeH, l + ' 应有 healthWinResizeH'));
});

test('交互：详情按钮关总览并切到该 item', () => {
  const open = bodyOf('async function openHealthOverview()');
  assert.match(open, /const openItem = e\.target\.closest\('\[data-health-open\]'\);/, '应识别详情按钮');
  assert.match(open, /const id = openItem\.getAttribute\('data-health-open'\);/, '取行上的 item id');
  assert.match(open, /backdrop\.remove\(\);[\s\S]{0,80}selectItem\(id\);/, '关窗后 selectItem 切到该 item');
});

test('页签式布局：上层汇总页签 + 下层 Item 明细页签', () => {
  const tabs = bodyOf('function healthTabsHTML(h, entries)');
  assert.match(tabs, /role="tablist"/, '应有页签容器');
  assert.match(tabs, /\{ key: 'overview', label: t\('healthTabOverview'\)/, '第一个页签是总体概览');
  assert.match(tabs, /if \(distOn\) tabs\.push\(\{ key: 'err'/, '错误分布页签受 healthDist + 统计选项控制');
  assert.match(tabs, /if \(warningsEnabled\(\) && distOn\) tabs\.push\(\{ key: 'warn'/, '警告分布页签受 warnings + healthDist + 统计选项控制');
  assert.equal(/key: 'items'/.test(tabs), false, 'Item 明细不在上层页签里');
  assert.match(tabs, /if \(!tabs\.some\(function \(x\) \{ return x\.key === HEALTH_TAB; \}\)\) HEALTH_TAB = 'overview';/, '当前页签不可用时回退到总体概览');
  // 下层页签：逐个 item + （开启时）按平台 Trade ID 合并的「Item 详细列表 2」
  const sub = bodyOf('function healthItemTierHTML(entries, groups)');
  assert.match(sub, /ho-tabs-sub/, '下层是独立一条页签栏');
  assert.match(sub, /tabs\.push\(\{ key: 'items', label: t\('healthPerItem'\)/, '下层页签是 Item 详细列表');
  assert.match(sub, /healthPerItemTotal/, '带「共 N 个」');
  assert.match(sub, /if \(HEALTH_OPTS\.itemsPlatform\) tabs\.push\(\{ key: 'items2'/, '开启时多一个「Item 详细列表（平台）」页签');
  assert.match(sub, /healthPerItem2Tip/, '页签带「按平台 Trade ID 合并」的提示');
  // 上下两层都渲染：面板内容跟随上层页签，明细表常驻下层
  const paint = bodyOf('function paintHealthBody(h)');
  assert.match(paint, /healthTabsHTML\(h, perItemEntries\)/, '应渲染上层页签栏');
  assert.match(paint, /'<div class="ho-panel" role="tabpanel">' \+ \(panels\[HEALTH_TAB\] \|\| ''\)/, '只渲染当前上层页签内容');
  assert.match(paint, /healthItemTierHTML\(perItemEntries, groupEntries\)/, '应渲染下层页签栏');
  assert.match(paint, /\(panels\[HEALTH_ITEM_TAB\] \|\| ''\)/, '下层按当前页签渲染对应表格');
  assert.match(paint, /HEALTH_OPTS\.cards/, '总体概览的摘要卡片受布局选项控制');
  assert.match(paint, /<div class="health-charts">' \+ chartsHTML/, '图表受布局选项控制');
  // 页签里不再有图标
  assert.equal(/ho-tab-ico|<svg/.test(APP.slice(APP.indexOf('function healthTabButton('), APP.indexOf('function renderHealthPerItem('))), false, '页签不应带图标');
  // 切页签走缓存：数据没变，绝不重新统计
  const open = bodyOf('async function openHealthOverview()');
  assert.match(open, /HEALTH_TAB = tab\.getAttribute\('data-htab'\);[\s\S]{0,80}repaintHealthFromCache\(\);/, '切页签只重绘');
  assert.match(open, /HEALTH_TAB = 'overview';/, '每次开窗回到总体概览页签');
});

test('交互：排序 / 翻页 / 切页签 / 列表搜索走缓存重绘，不再重算统计', () => {
  const open = bodyOf('async function openHealthOverview()');
  // 排序 / 翻页 / 切页签 / 搜索 四处交互都必须调用 repaintHealthFromCache()
  // （统计选项已改成独立窗口，其重绘在 openHealthOptions 里；下层页签切换与第二个搜索框是新增的两处）
  assert.equal((open.match(/repaintHealthFromCache\(\);/g) || []).length, 7,
    '提示条关闭 / 排序 / 翻页 / 上下层页签切换 / 两个列表的搜索 都应重绘而非重算');
  // renderHealthBody（重新统计）只允许出现在筛选 change 处理器里（外加首次打开那次）；
  // 点击类的排序 / 翻页 / 切页签 / 搜索一律重绘。
  const changeBlock = open.slice(open.indexOf("backdrop.addEventListener('change'"), open.indexOf("backdrop.addEventListener('mousedown'"));
  assert.equal((open.match(/renderHealthBody\(/g) || []).length,
    (changeBlock.match(/renderHealthBody\(/g) || []).length + 1,
    '除首次打开外，只有筛选变更（date / channel / 平台 / 产品分类 / 产品）才重新统计');
  assert.match(open, /renderHealthBody\('ALL', 'ALL'\);/, '首次打开按全部日期 / 渠道统计');
  // 缓存本身：新一轮计算开始时失效，算完写入。
  const render = bodyOf('async function renderHealthBody(date, channel)');
  assert.match(render, /HEALTH_CACHE = null;/, '开始新一轮计算时应让旧缓存失效');
  assert.match(render, /HEALTH_CACHE = \{ key: healthCacheKey\(HEALTH_DATE, HEALTH_CHANNEL\), result: h \};/, '算完应写入缓存（用归一后的筛选值）');
  // 缓存命中判定必须同时比对日期与渠道（否则切了筛选却拿旧结果）。
  assert.match(APP, /function healthCacheKey\(date, channel\) \{ return String\(date\) \+ '\|' \+ String\(channel\) \+ '\|' \+ healthPlanSig\(\) \+ '\|' \+ healthFilterSig\(\) \+ '\|' \+ healthScopeSig\(\); \}/, '缓存键带统计计划 / 筛选 / 作用域');
  assert.match(APP, /if \(!HEALTH_CACHE \|\| HEALTH_CACHE\.key !== healthCacheKey\(HEALTH_DATE, HEALTH_CHANNEL\)\) \{/);
});

test('Worker 数据复用：items 仅在输入变化时重新下发（避免每次切筛选都克隆整份数据）', () => {
  assert.match(WORKER, /let HEALTH_ITEMS = null;/, 'Worker 应缓存上次收到的 items');
  assert.match(WORKER, /if \(Array\.isArray\(p\.items\)\) HEALTH_ITEMS = p\.items;/, '收到 items 时更新缓存');
  assert.match(WORKER, /if \(!HEALTH_ITEMS\) throw new Error\('health: items not provided'\);/, '无缓存且未下发时应报错，而不是静默算空');
  assert.match(WORKER, /computeHealthChunked\(\s*HEALTH_ITEMS,/, '应基于缓存的 items 计算');
  // 主线程侧：变化条件包含数据数组、懒加载数量、忽略配置 etag、Worker 实例。
  assert.match(APP, /const sameInput = HEALTH_SENT\.itemsRef === healthScopeItems\(\)/);
  assert.match(APP, /&& HEALTH_SENT\.loaded === loaded/);
  assert.match(APP, /&& HEALTH_SENT\.ignoreEtag === etag/);
  assert.match(APP, /&& HEALTH_SENT\.instance === WORKER_INSTANCE/);
  assert.match(APP, /WORKER_INSTANCE\+\+;/, '新建 Worker 时应递增实例号（新实例没有 items 缓存）');
  assert.match(APP, /function loadedItemCount\(\)/, '应统计已懒加载的 item 数作为失效依据');
  // Worker 失败退到主线程后，下次必须重新下发 items。
  assert.match(APP, /HEALTH_SENT\.instance = -1;/);
});

test('样式：表格布局、搜索框、两段堆叠条、详情按钮', () => {
  assert.match(HTML, /\.hp-head \{ display: flex; align-items: center; justify-content: flex-start;/, '搜索行布局');
  assert.match(HTML, /\.hp-search \{[^}]*border-radius: 999px/, '搜索框为胶囊形');
  assert.match(HTML, /\.ho-tab\.active \{ color: var\(--accent\); font-weight: 700;/, '当前页签高亮');
  assert.match(HTML, /\.ho-tab\.active::after \{[^}]*height: 3px; background: var\(--accent\);/, '当前页签下划线');
  assert.match(HTML, /\.ho-tier2 \{[^}]*border-top: 1px dashed var\(--ho-line\);/, '下层页签与上层分隔');
  assert.match(HTML, /\.modal\.modal-health \{ max-width: 1260px;/, '健康总览窗口更宽（5 个筛选要挤在一行）');
  assert.match(HTML, /\.health-charts \{[^}]*max-height: 300px; overflow-y: auto;/, '图表区限高并内滚动');
  assert.match(HTML, /\.ho-panel \{ min-height: 140px; \}/, '页签面板');
  assert.match(HTML, /\.hp-table \{ width: 100%; border-collapse: collapse;/, '表格式结果');
  assert.match(HTML, /\.hp-table \.hp-col-num, \.hp-table \.hp-col-rate \{ text-align: center; \}/, '数值列表头居中');
  assert.match(HTML, /\.hp-table td\.hp-num, \.hp-table td\.hp-item-pct[^{]*\{ text-align: center; \}/, '数值单元格与表头同对齐');
  assert.match(HTML, /\.hp-stack \{[^}]*display: flex;/, '堆叠条应横向拼两段');
  assert.match(HTML, /\.hp-seg\.pass \{ background: var\(--pass\); \}/);
  assert.match(HTML, /\.hp-seg\.fail \{ background: var\(--fail\); \}/);
  assert.match(HTML, /\.hp-table \.hp-num \{[^}]*font-family: var\(--mono\);/, '数值列统一用等宽字体');
  assert.match(HTML, /\.hp-table \.hp-num \{[^}]*font-weight: 400;/, '明细表统计数字不加粗');
  assert.equal(/\.hp-table \.hp-num\.(pass|fail)/.test(HTML), false, '数值列不再有自己的颜色规则（与字段总数一致）');
  assert.match(HTML, /\.hp-item-pct \{[^}]*font-family: var\(--mono\);/, '通过率用等宽字体');
  assert.match(HTML, /\.hp-item-pct \{[^}]*font-weight: 400;/, '通过率不加粗');
  assert.equal(/\.hp-item-pct\.(pass|fail)/.test(HTML), false, '通过率不再有自己的颜色规则（与其它数值一致）');
  assert.match(HTML, /\.hp-item-open \{[^}]*border-radius: 999px/, '详情按钮为胶囊形');
  assert.match(HTML, /\.hp-item-meta \{[^}]*text-align: right/, '区间页脚右对齐');
  assert.match(HTML, /\.hf-count \{[^}]*border-radius: 999px/, '总数徽章样式');
});
