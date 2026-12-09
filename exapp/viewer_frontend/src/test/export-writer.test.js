// 数据导出写盘器：CSV 转义 / XLSX 包结构 / 落盘行为。
//
// 本文件只测「写」这一层（纯函数 + 临时目录），前端「算行」的口径由 core.js 的测试覆盖。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { csvCell, csvText, colName, sheetName, xlsxBuffer, writeExportFiles } from '../lib/export-writer.js';

// 解析我们自己产出的 zip（EOCD → 中央目录 → 本地头），用来验证 xlsx 里到底写了什么。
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
    // 本地头：30 + 名字长度 + 额外长度
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    out[name] = method === 8 ? zlib.inflateRawSync(raw) : raw;
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/* ---------------- CSV ---------------- */

test('csvCell：必要时才加引号，内部引号成对转义', () => {
  assert.equal(csvCell('abc'), 'abc');
  assert.equal(csvCell(123), '123');
  assert.equal(csvCell(null), '', '空值写空');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('he said "hi"'), '"he said ""hi"""');
  assert.equal(csvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(csvCell('crlf\r\n'), '"crlf\r\n"');
});

test('csvCell：以 = 开头的值加前缀，避免被 Excel 当公式执行', () => {
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('==A1'), "'==A1");
  assert.equal(csvCell('-5'), '-5', '负数不受影响');
});

test('csvText：带 BOM、CRLF 行尾，表头在第一行', () => {
  const text = csvText(['TradeId', '结果'], [['T-1', '通过'], ['T-2', 'a,b']]);
  assert.equal(text.charCodeAt(0), 0xFEFF, '必须有 UTF-8 BOM（Excel 中文不乱码）');
  const lines = text.slice(1).split('\r\n');
  assert.deepEqual(lines, ['TradeId,结果', 'T-1,通过', 'T-2,"a,b"', ''], '以单个 CRLF 结尾');
});

/* ---------------- XLSX ---------------- */

test('colName：Excel 列号换算', () => {
  assert.equal(colName(0), 'A');
  assert.equal(colName(25), 'Z');
  assert.equal(colName(26), 'AA');
  assert.equal(colName(27), 'AB');
  assert.equal(colName(51), 'AZ');
  assert.equal(colName(52), 'BA');
  assert.equal(colName(701), 'ZZ');
  assert.equal(colName(702), 'AAA');
});

test('sheetName：去非法字符、截断 31 字符、同名自动加序号', () => {
  const used = new Set();
  assert.equal(sheetName('T-20240814-1001', used), 'T-20240814-1001');
  assert.equal(sheetName('a[b]:c*d?e/f\\g', used), 'a_b__c_d_e_f_g', 'Excel 禁用字符替换为下划线');
  const long = 'x'.repeat(40);
  assert.equal(sheetName(long, used).length, 31, '最长 31');
  assert.equal(sheetName(long, used), 'x'.repeat(29) + '-2', '重名加 -2');
  assert.equal(sheetName('', used), 'Sheet', '空名兜底');
});

test('xlsxBuffer：是合法 zip，含 workbook / 每个 sheet / styles，单元格按文本写', () => {
  const buf = xlsxBuffer([
    { name: 'Item 概览', rows: [['TradeId', '通过率'], ['T-1', '85.42']] },
    { name: 'T-1', rows: [['字段名称', '结果'], ['notional', 'PASSED']] },
  ]);
  assert.equal(buf.subarray(0, 2).toString('latin1'), 'PK', '应是 zip 容器');
  const files = unzip(buf);
  ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml',
    'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml'].forEach((n) => {
    assert.ok(files[n], '缺少部件：' + n);
  });
  const wb = String(files['xl/workbook.xml']);
  assert.match(wb, /name="Item 概览"/, '概览 sheet 名');
  assert.match(wb, /name="T-1"/, '每 item 一个 sheet');
  const s1 = String(files['xl/worksheets/sheet1.xml']);
  assert.match(s1, /<c r="A1" t="inlineStr"><is><t xml:space="preserve">TradeId<\/t><\/is><\/c>/, '表头是文本单元格');
  assert.match(s1, /<c r="B2" t="inlineStr">/, '85.42 也按文本写（避免浮点误差 / 科学计数）');
  assert.match(s1, /<row r="2">/, '行号从 1 开始');
  // 内容类型要覆盖每个 sheet，否则 Excel 会拒绝打开
  const ct = String(files['[Content_Types].xml']);
  assert.match(ct, /PartName="\/xl\/worksheets\/sheet2\.xml"/);
});

test('xlsxBuffer：XML 特殊字符与控制字符被安全处理', () => {
  const buf = xlsxBuffer([{ name: 'S', rows: [['a&b<c>"d"', 'x\u0001y']] }]);
  const xml = String(unzip(buf)['xl/worksheets/sheet1.xml']);
  assert.match(xml, /a&amp;b&lt;c&gt;&quot;d&quot;/, '特殊字符转义');
  assert.equal(/[\u0000-\u0008]/.test(xml), false, '控制字符被剔除');
});

/* ---------------- 落盘 ---------------- */

test('writeExportFiles / xlsx：单文件落在目标目录，多 sheet', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-xlsx-'));
  try {
    const out = writeExportFiles({
      format: 'xlsx', dir, baseName: 'validation_export_test_20261209-0300', itemsSheetName: 'Item 概览',
      header: ['TradeId'], rows: [['T-1']],
      fields: [{ sheet: 'T-1', header: ['字段名称'], rows: [['notional']] }],
    });
    assert.equal(out.files.length, 1);
    assert.equal(out.files[0].name, 'validation_export_test_20261209-0300.xlsx');
    const file = path.join(dir, out.files[0].name);
    assert.ok(fs.existsSync(file), '文件应已生成');
    assert.equal(fs.existsSync(file + '.tmp'), false, '不留下临时文件');
    const files = unzip(fs.readFileSync(file));
    assert.equal(Object.keys(files).filter((n) => n.startsWith('xl/worksheets/')).length, 2, '概览 + 1 个字段 sheet');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeExportFiles / csv：一个目录，items.csv + 每 item 一个 fields_*.csv', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-csv-'));
  try {
    const out = writeExportFiles({
      format: 'csv', dir, baseName: 'validation_export_test_20261209-0300',
      header: ['TradeId', '结果'], rows: [['T-1', '通过']],
      fields: [{ sheet: 'T-1', header: ['字段名称'], rows: [['notional']] }],
    });
    const folder = path.join(dir, 'validation_export_test_20261209-0300');
    assert.equal(out.dir, folder);
    assert.deepEqual(out.files.map((f) => f.name).sort(), [
      'validation_export_test_20261209-0300/fields_T-1.csv',
      'validation_export_test_20261209-0300/items.csv',
    ]);
    const items = fs.readFileSync(path.join(folder, 'items.csv'), 'utf8');
    assert.equal(items.charCodeAt(0), 0xFEFF, 'CSV 带 BOM');
    assert.match(items, /TradeId,结果\r\nT-1,通过\r\n/);
    assert.equal(fs.existsSync(folder + '.tmp'), false, '不留下临时目录');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeExportFiles / csv：只有 item 级时仍是一个目录 + items.csv', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-csv2-'));
  try {
    const out = writeExportFiles({
      format: 'csv', dir, baseName: 'x', header: ['TradeId'], rows: [], fields: [],
    });
    assert.equal(out.files.length, 1);
    assert.equal(fs.existsSync(path.join(dir, 'x', 'items.csv')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeExportFiles / csv：tradeId 带非法字符或重复时，文件名清洗 + 重名补后缀，不互相覆盖', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-csv3-'));
  try {
    const sheets = ['T-1', 'T/2', 'T/2', 'a:b*c', '', 'x'.repeat(40)];
    const out = writeExportFiles({
      format: 'csv', dir, baseName: 'b', header: ['TradeId'], rows: [['T-1']],
      fields: sheets.map((s, i) => ({ sheet: s, header: ['v'], rows: [['row' + i]] })),
    });
    const names = out.files.map((f) => f.name.split('/').pop()).sort();
    const long = 'fields_' + 'x'.repeat(31) + '.csv';
    assert.deepEqual(names, [
      'fields_Sheet.csv', 'fields_T-1.csv', 'fields_T_2-2.csv', 'fields_T_2.csv',
      'fields_a_b_c.csv', 'items.csv', long,
    ].sort());
    // 报给前端的文件数 == 真正落盘的文件数（重复的 tradeId 不能互相覆盖）
    const onDisk = fs.readdirSync(out.dir);
    assert.equal(out.files.length, onDisk.length, '文件清单与磁盘一致');
    // 每个 item 的内容都各自保留（没被后续同名文件覆写）
    assert.match(fs.readFileSync(path.join(out.dir, 'fields_T_2.csv'), 'utf8'), /row1/);
    assert.match(fs.readFileSync(path.join(out.dir, 'fields_T_2-2.csv'), 'utf8'), /row2/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
