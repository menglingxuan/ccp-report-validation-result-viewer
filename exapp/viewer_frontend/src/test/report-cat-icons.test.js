// 「统计图表 / 输入·配置文件 / 任务说明」三个分类图标按钮的回归测试。
//
// 设计要求：
//   1) 三个图标改用**内联 SVG 线稿**，与顶栏 help / home / clear 同一套规格
//      （viewBox 0 0 16 16、stroke=currentColor、stroke-width 1.5、圆角端点）——
//      旧实现用文字字形（◔ / ▤ / 📄），字形随系统字体与 emoji 字体变化，三个按钮风格不统一；
//   2) 图形贴合功能主题：统计图表 = 饼图；输入 / 配置文件 = 文件夹；任务说明 = 带折角与文字行的文档；
//   3) 颜色仍由 CSS 按 data-cat 决定（主题变量），且按钮尺寸 / 圆角 / 悬停 / 选中态不变；
//   4) 无障碍：图标本身 aria-hidden，语义由按钮的 title / aria-label 承载（多语言经 t() 注入）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public');
const HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
const APP = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
const I18N = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'i18n.json'), 'utf8'));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

// 抽出 #reportCats 容器（三个按钮在其内部）。
function catsBlock() {
  const start = HTML.indexOf('<div class="report-cats" id="reportCats">');
  assert.notEqual(start, -1, 'index.html 缺少 #reportCats 容器');
  const noteAt = HTML.indexOf('data-cat="note"', start);
  assert.notEqual(noteAt, -1, '#reportCats 内缺少 data-cat="note" 按钮');
  const end = HTML.indexOf('</div>', noteAt);
  assert.ok(end > start, '#reportCats 容器未闭合');
  return HTML.slice(start, end);
}

test('结构：三个按钮各含一个统一规格的内联 SVG，旧文字字形已移除', () => {
  const block = catsBlock();
  const buttons = block.match(/<button class="report-cat"[^>]*>/g) || [];
  assert.equal(buttons.length, 3, '应有三个 report-cat 按钮');
  ['charts', 'files', 'note'].forEach((cat) => {
    assert.match(block, new RegExp('data-cat="' + cat + '"'), '缺少 data-cat=' + cat);
  });
  const svgs = block.match(/<svg [^>]*>/g) || [];
  assert.equal(svgs.length, 3, '每个按钮一个 SVG（共 3 个）');
  svgs.forEach((tag) => {
    assert.match(tag, /viewBox="0 0 16 16"/, 'SVG 应使用 16×16 视窗，与顶栏图标一致：' + tag);
    assert.match(tag, /stroke="currentColor"/, '描边颜色应走 currentColor（由 CSS 按 data-cat 上色）');
    assert.match(tag, /stroke-width="1\.5"/, '线宽应统一为 1.5');
    assert.match(tag, /stroke-linecap="round"/, '端点应统一为圆角');
    assert.match(tag, /stroke-linejoin="round"/, '拐角应统一为圆角');
    assert.match(tag, /aria-hidden="true"/, '图标本身应 aria-hidden（语义由按钮承载）');
  });
  // 旧的文字字形 / 包裹 span 必须彻底移除（否则会与 SVG 叠加或受字体影响）。
  ['rc-ico', '◔', '▤', '📄'].forEach((k) => {
    assert.equal(block.indexOf(k), -1, '#reportCats 不应残留：' + k);
  });
  // 按钮仍保留可读文案入口（多语言由 applyStaticText 按 data-cat 写入）。
  ['charts', 'files', 'note'].forEach((cat) => {
    const key = 'reportCat' + cat[0].toUpperCase() + cat.slice(1);
    LANGS.forEach((lang) => {
      assert.ok(I18N[lang][key], lang + '.' + key + ' 缺失（按钮 title/aria-label 依赖它）');
    });
  });
  assert.match(APP, /const key = k === 'charts' \? 'reportCatCharts' : \(k === 'files' \? 'reportCatFiles' : 'reportCatNote'\);/,
    'applyStaticText 仍应按 data-cat 注入多语言提示');
});

test('图形主题：饼图 / 文件夹 / 带折角文档，三者形状不同', () => {
  const block = catsBlock();
  const paths = (block.match(/<path d="[^"]+"/g) || []).map((p) => p.slice(9, -1));
  assert.ok(paths.length >= 6, '三个图标合计应有足够的路径段，实际：' + paths.length);
  // 饼图：圆形弧 + 扇形（含闭合的 z 扇形）。
  assert.ok(paths.some((d) => /A6 6 0 1 1/.test(d)), '统计图表应是大弧（饼图外圈）');
  assert.ok(paths.some((d) => /A6 6 0 0 0 8 2v6z/.test(d)), '统计图表应带一个分离的扇形');
  // 文件夹：一条闭合路径，含折角转出的小斜边（l1.3 2）。
  assert.ok(paths.some((d) => /l1\.3 2h/.test(d) && /z$/.test(d)), '输入 / 配置文件应为文件夹轮廓');
  // 任务说明：折角 + 多条文字行。
  assert.ok(paths.some((d) => /^M9\.3 2\.2v1\.6/.test(d)), '任务说明应有折角线');
  const lines = paths.filter((d) => /^M5\.9 /.test(d));
  assert.equal(lines.length, 2, '任务说明应有 2 条文字行（16px 下 3 条会粘连），实际：' + lines.length);
  // 三个图标不能复用同一条路径（否则就是复制粘贴的图标）。
  assert.equal(new Set(paths).size, paths.length, '不应有重复路径');
});

test('样式：尺寸 / 圆角不变，颜色仍按 data-cat 取主题变量', () => {
  const css = HTML.slice(HTML.indexOf('.report-cats {'), HTML.indexOf('.report-cat[data-cat="note"] svg'));
  assert.match(css, /\.report-cat \{[^}]*width: 30px; height: 30px/, '按钮尺寸应保持 30×30');
  assert.match(css, /\.report-cat \{[^}]*border-radius: 8px/, '按钮圆角应保持 8px');
  assert.match(css, /\.report-cat svg \{ width: 16px; height: 16px; display: block; \}/, 'SVG 尺寸应统一为 16×16');
  assert.match(css, /\.report-cat\[data-cat="charts"\] svg \{ color: var\(--pass\); \}/, '统计图表颜色');
  assert.match(css, /\.report-cat\[data-cat="files"\] svg \{ color: var\(--accent\); \}/, '输入 / 配置文件颜色');
  assert.match(css, /\.report-cat:hover \{ border-color: var\(--accent\); \}/, '悬停态不变');
  assert.match(css, /\.report-cat\.active \{ border-color: var\(--accent\); background: var\(--accent-bg\); \}/, '选中态不变');
  assert.equal(/\.rc-ico/.test(HTML), false, '旧的 .rc-ico 样式应一并移除');
});
