// 数据导出：各类**特殊值**能正常写入文件并原样存储。
//
// 覆盖点（需求：「测试并验证各类特殊值（如空格、含特殊标点、字符、换行等）能够正常写入文件并存储」）：
//   1) CSV 单元格转义：空格 / 逗号 / 引号 / 分号 / 制表符 / 换行 / 公式前缀；
//   2) CSV 往返：真写到磁盘，再按 RFC 4180 解析回来，逐字比对（含多行单元格）；
//   3) XLSX 往返：特殊值（中文 / emoji / 标点 / 换行 / XML 字符 / 前后空格）逐字保留；
//   4) XLSX：控制字符与非法 XML 字符被剔除，产物仍是合法 XML（Excel 能打开）；
//   5) 超长文本不被截断；
//   6) sheet 名 / CSV 文件名：Windows 非法字符与保留设备名被清洗，能真的落盘。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { csvCell, csvText, sheetName, xlsxBuffer, writeExportFiles } from '../lib/export-writer.js';

/* ---------------- 工具：解 zip / 解析 CSV / 反解 XML 实体 ---------------- */

function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  assert.notEqual(eocd, -1, '找不到 EOCD');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(off), 0x02014b50, '中央目录签名不对');
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    out[name] = method === 8 ? zlib.inflateRawSync(raw) : raw;
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// 极简 RFC 4180 解析器（只用于测试：双引号包裹、"" 转义、CRLF / LF 行尾）。
function parseCsv(text) {
  const s = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let cell = '';
  let inQ = false;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (inQ) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i += 2; continue; }
        inQ = false; i++; continue;
      }
      cell += c; i++; continue;
    }
    if (c === '"') { inQ = true; i++; continue; }
    if (c === ',') { row.push(cell); cell = ''; i++; continue; }
    if (c === '\r' && s[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i += 2; continue; }
    if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; continue; }
    cell += c; i++;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function unescapeXml(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

// 取出 sheet XML 里所有文本单元格（按出现顺序），用于逐字比对。
function sheetCells(xml) {
  return Array.from(xml.matchAll(/<c r="([A-Z]+\d+)" t="inlineStr"><is><t xml:space="preserve">([\s\S]*?)<\/t><\/is><\/c>/g))
    .map((m) => unescapeXml(m[2]));
}

// XML 合法性自查：不允许未转义的 &、XML 1.0 非法控制字符、U+FFFE/FFFF。
function assertXmlSafe(xml, label) {
  assert.equal(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9A-Fa-f]+);)/.test(xml), false, label + '：出现未转义的 &');
  assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(xml), false, label + '：含 XML 非法字符');
}

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-sv-' + tag + '-'));
}

/* ---------------- 特殊值素材 ---------------- */

// CSV 侧：除了「= 开头的公式前缀」之外，写入后必须**逐字**还原（控制字符也保留，CSV 无损）。
const CSV_VALUES = [
  '',
  ' ',
  '   ',
  '  padded  ',
  'leading',
  'trailing ',
  'a,b',
  'a;b',
  'a\tb',
  'he said "hi"',
  '""',
  '中文 带空格',
  '😀 emoji 🎯',
  '<tag attr="v">',
  "it's fine",
  '=1+1',
  '+1+1',
  '-5',
  '-ABC',
  '@SUM(A1)',
  '#N/A',
  '50%',
  'C:\\path\\to\\file',
  'a|b',
  'line1\nline2',
  'crlf\r\nend',
  'cr\ronly',
  'multi\nline,with "quotes"\tand tab',
  '\u0001ctl',
  'a\u0000b',
];
// 公式前缀会被加一个单引号（Excel 的文本标记），比对时按同样规则折算。
const csvExpected = (v) => {
  const s = String(v);
  const looksNumeric = /^[+\-]?\d+(\.\d+)?$/.test(s);
  if (s.charAt(0) === '=' || (/^[+\-@]/.test(s) && !looksNumeric)) return "'" + s;
  return s;
};

/* ---------------- CSV ---------------- */

test('csvCell：空格 / 标点 / 引号 / 换行 / 制表符 / 公式前缀的转义规则', () => {
  assert.equal(csvCell('abc'), 'abc', '普通文本不加引号');
  assert.equal(csvCell('a,b'), '"a,b"', '逗号要引号');
  assert.equal(csvCell('a"b'), '"a""b"', '内部引号成对');
  assert.equal(csvCell('a;b'), 'a;b', '分号不是分隔符，无需引号');
  assert.equal(csvCell('a\tb'), '"a\tb"', '制表符也要引号（避免被当分隔符 / 被 trim）');
  assert.equal(csvCell(' pad '), '" pad "', '首尾空格必须引号，否则会被解析器 trim');
  assert.equal(csvCell(' '), '" "', '纯空格同样要保留');
  assert.equal(csvCell('l1\nl2'), '"l1\nl2"', 'LF 换行');
  assert.equal(csvCell('a\r\nb'), '"a\r\nb"', 'CRLF 换行');
  assert.equal(csvCell('a\rb'), '"a\rb"', 'CR 单换行');
  assert.equal(csvCell('\u0001x'), '\u0001x', '控制字符原样写入（CSV 无损）');
  // 公式注入
  assert.equal(csvCell('=1+1'), "'=1+1", '= 开头加单引号');
  assert.equal(csvCell('+1+1'), "'+1+1", '+ 开头的公式');
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)", '@ 开头的公式');
  assert.equal(csvCell('-ABC'), "'-ABC", '- 开头的公式');
  assert.equal(csvCell('-5'), '-5', '负数不受影响');
  assert.equal(csvCell('+3.2'), '+3.2', '正数不受影响');
});

test('CSV 落盘往返：特殊值逐字还原（含空格 / 引号 / 制表符 / 控制字符）', () => {
  const dir = tmpDir('csv');
  try {
    const header = ['字段名称', '期望值', '说明'];
    // 每个特殊值一行，全部放在中间列，确保跨行 / 跨列都不串味
    const rows = CSV_VALUES.map((v, i) => ['F' + i, v, 'row' + i]);
    const out = writeExportFiles({ format: 'csv', dir, baseName: 'sv', header, rows, fields: [] });
    const file = path.join(out.dir, 'items.csv');
    const raw = fs.readFileSync(file);
    assert.equal(raw[0], 0xEF, 'UTF-8 BOM 第一字节');
    assert.equal(raw[1], 0xBB, 'UTF-8 BOM 第二字节');
    assert.equal(raw[2], 0xBF, 'UTF-8 BOM 第三字节');
    const text = raw.toString('utf8');
    assert.match(text, /\r\n$/, '以 CRLF 结尾');
    const parsed = parseCsv(text);
    assert.deepEqual(parsed[0], header, '表头逐字还原');
    assert.equal(parsed.length, rows.length + 1, '多行单元格没有被拆成额外的行');
    rows.forEach((r, i) => {
      assert.deepEqual(parsed[i + 1], [r[0], csvExpected(r[1]), r[2]], '第 ' + (i + 1) + ' 行（值 ' + JSON.stringify(r[1]) + '）');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CSV：多行单元格内的 LF / CRLF / CR 都被引号包住，解析回来仍是一个单元格', () => {
  const text = csvText(['a', 'b'], [['x\ny', 'z\r\nw'], ['p\rq', 'r,s']]);
  const rows = parseCsv(text);
  assert.deepEqual(rows, [['a', 'b'], ['x\ny', 'z\r\nw'], ['p\rq', 'r,s']]);
});

/* ---------------- XLSX ---------------- */

test('XLSX 往返：中文 / emoji / 标点 / 换行 / XML 字符 / 前后空格逐字保留', () => {
  const values = [
    '  padded  ',
    '   ',
    'leading',
    'trailing ',
    'a,b',
    'a;b',
    'a\tb',
    'he said "hi"',
    '中文 带空格',
    '😀 emoji 🎯',
    '<tag attr="v">',
    "it's fine",
    'a & b < c > d',
    '#N/A',
    '50%',
    'C:\\path\\to\\file',
    'a|b',
    'line1\nline2',
    'crlf\r\nend',
    'multi\nline,with "quotes"\tand tab',
    '=1+1',
    '@SUM(A1)',
  ];
  const buf = xlsxBuffer([{ name: 'Item 概览', rows: [['值']].concat(values.map((v) => [v])) }]);
  const xml = String(unzip(buf)['xl/worksheets/sheet1.xml']);
  assertXmlSafe(xml, 'sheet1.xml');
  const cells = sheetCells(xml);
  assert.equal(cells[0], '值', '表头');
  assert.deepEqual(cells.slice(1), values, '所有特殊值逐字还原（Excel 侧不需要单引号前缀）');
  // 前后空格能保留的前提是 xml:space="preserve"
  assert.match(xml, /<t xml:space="preserve">  padded  <\/t>/, '前后空格用 xml:space 保留');
});

test('XLSX：控制字符与非法 XML 字符被剔除，产物仍是合法 XML', () => {
  const dirty = 'a\u0000b\u0001c\u0008d\u000Be\u000Cf\u001Fg';
  const buf = xlsxBuffer([{ name: 'S', rows: [[dirty, 'ok\uFFFE\uFFFF']] }]);
  const xml = String(unzip(buf)['xl/worksheets/sheet1.xml']);
  assertXmlSafe(xml, 'sheet1.xml');
  const cells = sheetCells(xml);
  assert.equal(cells[0], 'abcdefg', '控制字符整段剔除，其余字符保留');
  assert.equal(cells[1], 'ok', 'U+FFFE / U+FFFF 剔除');
});

test('XLSX：emoji（代理对）不会被误删', () => {
  const buf = xlsxBuffer([{ name: 'S', rows: [['😀', '👨‍👩‍👧‍👦 家庭']] }]);
  const cells = sheetCells(String(unzip(buf)['xl/worksheets/sheet1.xml']));
  assert.deepEqual(cells, ['😀', '👨‍👩‍👧‍👦 家庭']);
});

test('超长文本（5000 字符）在 CSV / XLSX 中都不被截断', () => {
  const long = ('长文本,含"引号"\n与换行\t' + 'x'.repeat(20) + '😀').repeat(300);
  assert.ok(long.length > 5000, '素材长度 ' + long.length);
  // CSV
  const rows = parseCsv(csvText(['c'], [[long]]));
  assert.equal(rows[1][0], long, 'CSV 不截断');
  // XLSX
  const buf = xlsxBuffer([{ name: 'S', rows: [[long]] }]);
  const cells = sheetCells(String(unzip(buf)['xl/worksheets/sheet1.xml']));
  assert.equal(cells[0], long, 'XLSX 不截断');
});

/* ---------------- 文件名 / sheet 名 ---------------- */

test('sheetName：Windows 非法字符、前后空白 / 点、保留设备名都被清洗（CSV 下直接当文件名用）', () => {
  const used = new Set();
  assert.equal(sheetName('a<>b"c|d', used), 'a__b_c_d', '<>"| 替换为下划线（<> 是两个字符 → 两个下划线）');
  assert.equal(sheetName('  lead', used), '  lead', '前导空格保留（不是 Windows 限制项）');
  assert.equal(sheetName('trail.  ', used), 'trail', '结尾的点 / 空格被去掉（Windows 不允许）');
  assert.equal(sheetName("'quoted'", used), 'quoted', "首尾单引号去掉（Excel sheet 名限制）");
  assert.equal(sheetName('CON', used), '_CON', '保留设备名加前缀');
  assert.equal(sheetName('lpt9', used), '_lpt9', 'LPT9 同样处理');
  assert.equal(sheetName('a\u0001b', used), 'ab', '控制字符剔除');
  assert.equal(sheetName('a/b\\c:d*e?f[g]h', used), 'a_b_c_d_e_f_g_h', '路径 / Excel 禁用字符');
  assert.equal(sheetName('   ', used), 'Sheet', '全是空白时兜底');
});

test('落盘：脏 tradeId 生成的文件名在 Windows 上真的能创建（xlsx 与 csv）', () => {
  const dir = tmpDir('names');
  try {
    const dirty = ['a|b', 'a"b', 'a<b>c', 'CON', 'x. ', "'q'", 'a\u0001b', 'trail  '];
    // 写盘器不做 mkdir（由服务端负责），这里先建好两个目标目录
    fs.mkdirSync(path.join(dir, 'x'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'c'), { recursive: true });
    // xlsx：sheet 名走同一套清洗
    const x = writeExportFiles({
      format: 'xlsx', dir: path.join(dir, 'x'), baseName: 'b', itemsSheetName: 'Item 概览',
      header: ['TradeId'], rows: dirty.map((d) => [d]),
      fields: dirty.map((d) => ({ sheet: d, header: ['v'], rows: [['ok']] })),
    });
    assert.equal(x.files.length, 1);
    const xfiles = unzip(fs.readFileSync(path.join(dir, 'x', x.files[0].name)));
    const sheetCount = Object.keys(xfiles).filter((n) => n.startsWith('xl/worksheets/')).length;
    assert.equal(sheetCount, dirty.length + 1, '每个脏名字都各自成 sheet（没被合并且没崩）');
    const wbXml = String(xfiles['xl/workbook.xml']);
    assertXmlSafe(wbXml, 'workbook.xml');
    const wbNames = Array.from(wbXml.matchAll(/<sheet name="((?:[^"]|&quot;)*)"/g)).map((m) => unescapeXml(m[1]));
    assert.equal(wbNames.length, dirty.length + 1, '每个脏名字都成一个 sheet');
    wbNames.forEach((n) => {
      assert.equal(/[<>:"|?*\[\]\\/\u0000-\u001F]/.test(n), false, 'sheet 名里不残留非法字符：' + n);
      assert.equal(/[. ]$/.test(n), false, 'sheet 名不以点 / 空格结尾：' + n);
    });
    // csv：文件名必须能落盘，且清单与磁盘一致
    const c = writeExportFiles({
      format: 'csv', dir: path.join(dir, 'c'), baseName: 'b', header: ['TradeId'], rows: dirty.map((d) => [d]),
      fields: dirty.map((d, i) => ({ sheet: d, header: ['v'], rows: [['row' + i]] })),
    });
    const onDisk = fs.readdirSync(c.dir);
    assert.equal(c.files.length, onDisk.length, '文件清单与磁盘一致');
    assert.equal(new Set(onDisk).size, onDisk.length, '没有互相覆盖');
    onDisk.forEach((n) => {
      assert.equal(/[<>:"|?*\u0000-\u001F]/.test(n), false, '文件名不含 Windows 非法字符：' + n);
      assert.equal(/[. ]$/.test(n), false, '文件名不以点 / 空格结尾：' + n);
    });
    // 内容也没串味：每个 item 的明细行仍在
    const all = onDisk.filter((n) => n.indexOf('fields_') === 0)
      .map((n) => fs.readFileSync(path.join(c.dir, n), 'utf8')).join('\n');
    dirty.forEach((d, i) => assert.match(all, new RegExp('row' + i), '第 ' + i + ' 个 item 的明细存在'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
