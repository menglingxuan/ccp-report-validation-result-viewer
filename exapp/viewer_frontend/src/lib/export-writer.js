// 数据导出：把前端算好的行写成 CSV / 最小 XLSX（**无第三方依赖**）。
//
// 职责边界：前端只负责"算行"（口径复用 core.js 的 itemStatsPure / flatFields），
// 这里只负责"写文件"——CSV 的转义与 BOM、XLSX 的 zip 打包与 sheet 结构。
// 所有单元格一律按**文本**写入：TradeId / 平台 Item Id 这类
// 编号不能被 Excel 当成数字（前导 0 丢失、长数字变科学计数法）。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/* ---------------- CSV ---------------- */

// Excel 打开 UTF-8 CSV 需要有 BOM，否则中文会乱码。
const CSV_BOM = '\uFEFF';
const CSV_EOL = '\r\n';

// 单元格转义：
//   - 含 , " CR LF 或 **制表符**时用双引号包裹，内部 " 变 ""（RFC 4180）；
//   - **首 / 尾空白**（空格、不换行空格等）也加引号：不加的话部分解析器（含 Excel 的“分列”）
//     会把两侧空白 trim 掉，存下来就不是原来的值了；
//   - 公式注入：以 `=` 开头一律前置单引号；`+` / `-` / `@` 开头只在「看起来不像普通数字」时前置，
//     避免把 `-5`、`+3.2` 这类数值变成文本（单引号只是 Excel 的文本标记，不参与显示）。
//     数据本身来自报告内容，可能是任意字符，不能让 Excel 当公式执行。
export function csvCell(value) {
  let s = value == null ? '' : String(value);
  const looksNumeric = /^[+\-]?\d+(\.\d+)?$/.test(s);
  if (s.charAt(0) === '=' || (/^[+\-@]/.test(s) && !looksNumeric)) s = "'" + s;
  if (/[",\r\n\t]/.test(s) || /^\s|\s$/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** 生成 CSV 文本（含 BOM 与 CRLF 行尾）。 */
export function csvText(header, rows) {
  const lines = [];
  lines.push((header || []).map(csvCell).join(','));
  (rows || []).forEach(function (r) { lines.push((r || []).map(csvCell).join(',')); });
  return CSV_BOM + lines.join(CSV_EOL) + CSV_EOL;
}

/* ---------------- XLSX（最小但合法的 OOXML 包） ---------------- */

const CRC_TABLE = (function () {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// 极简 zip：每个条目按需 deflate（比 store 小才用），UTF-8 文件名位置位。
function zip(files) {
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)) & 0xFFFF;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;
  const chunks = [];
  const central = [];
  let offset = 0;
  files.forEach(function (f) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), 'utf8');
    const comp = zlib.deflateRawSync(data);
    const useDeflate = comp.length < data.length;
    const body = useDeflate ? comp : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);              // bit 11：文件名为 UTF-8
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);  // 压缩方法
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, body);
    central.push({ nameBuf, crc, compSize: body.length, size: data.length, offset, method: useDeflate ? 8 : 0 });
    offset += local.length + nameBuf.length + body.length;
  });
  const cdChunks = [];
  let cdSize = 0;
  central.forEach(function (e) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(20, 6);
    h.writeUInt16LE(0x0800, 8);
    h.writeUInt16LE(e.method, 10);
    h.writeUInt16LE(dosTime, 12);
    h.writeUInt16LE(dosDate, 14);
    h.writeUInt32LE(e.crc, 16);
    h.writeUInt32LE(e.compSize, 20);
    h.writeUInt32LE(e.size, 24);
    h.writeUInt16LE(e.nameBuf.length, 28);
    h.writeUInt32LE(e.offset, 42);
    cdChunks.push(h, e.nameBuf);
    cdSize += h.length + e.nameBuf.length;
  });
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat(chunks.concat(cdChunks, [end]));
}

function xmlEsc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
    // XML 1.0 不允许的控制字符：直接剔除（数据里偶发的 \u0000 等会让 Excel 拒绝打开）
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    // 孤立代理项（高位后面没跟低位 / 低位前面没高位）与 U+FFFE / U+FFFF 也不是合法 XML 字符，
    // 留着会让整个 sheet XML 解析失败（Excel：“发现无法读取的内容”）。先剔高位再剔低位，
    // 成对的代理项（emoji 等）会被完整保留。
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
    .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[\uFFFE\uFFFF]/g, '');
}

/** 0 → A，25 → Z，26 → AA…（XLSX 的列引用）。 */
export function colName(index) {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// sheet 名 / CSV 文件名：
//   - Excel 限制 31 字符，不能含 []:*?/\，不能重名，不能以单引号开头/结尾；
//   - CSV 模式下同一个名字还会当**文件名**用，所以一并按 Windows 文件名的限制处理：
//     剔除 <>"| 与 C0 控制字符，不以 **点 / 空格** 结尾，避开 CON / PRN / AUX / NUL / COM1-9 / LPT1-9。
// 前端 app.js 的 exportSheetName() 必须与这里逐字一致（预览清单 = 落盘文件名）。
const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export function sheetName(raw, used) {
  const seen = used || new Set();
  let base = String(raw == null ? '' : raw)
    .replace(/[\[\]:*?/\\<>"|]/g, '_')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/^'+|'+$/g, '')
    .slice(0, 31)
    .replace(/[. ]+$/g, '');
  if (!base) base = 'Sheet';
  if (WIN_RESERVED.test(base)) base = '_' + base.slice(0, 30);
  let name = base;
  let i = 2;
  while (seen.has(name.toLowerCase())) {
    const suffix = '-' + i++;
    name = base.slice(0, 31 - suffix.length) + suffix;
  }
  seen.add(name.toLowerCase());
  return name;
}

function sheetXml(rows) {
  const out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'];
  (rows || []).forEach(function (row, ri) {
    out.push('<row r="' + (ri + 1) + '">');
    (row || []).forEach(function (cell, ci) {
      const text = cell == null ? '' : String(cell);
      if (text === '') return;
      out.push('<c r="' + colName(ci) + (ri + 1) + '" t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(text) + '</t></is></c>');
    });
    out.push('</row>');
  });
  out.push('</sheetData></worksheet>');
  return out.join('');
}

/**
 * 生成 .xlsx 内容。
 * @param {Array<{name:string, rows:Array<Array<string>>}>} sheets 第一个 sheet 放概览
 * @returns {Buffer}
 */
export function xlsxBuffer(sheets) {
  const list = (sheets || []).filter(function (s) { return s && Array.isArray(s.rows); });
  if (!list.length) throw new Error('xlsx: at least one sheet is required');
  const used = new Set();
  const named = list.map(function (s) { return { name: sheetName(s.name, used), rows: s.rows }; });
  const files = [];
  files.push({
    name: '[Content_Types].xml',
    data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + named.map(function (s, i) {
        return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
      }).join('')
      + '</Types>',
  });
  files.push({
    name: '_rels/.rels',
    data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '</Relationships>',
  });
  files.push({
    name: 'xl/workbook.xml',
    data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
      + named.map(function (s, i) {
        return '<sheet name="' + xmlEsc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
      }).join('')
      + '</sheets></workbook>',
  });
  files.push({
    name: 'xl/_rels/workbook.xml.rels',
    data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + named.map(function (s, i) {
        return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
      }).join('')
      + '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + '</Relationships>',
  });
  files.push({
    name: 'xl/styles.xml',
    data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>'
      + '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>'
      + '<borders count="1"><border/></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>'
      + '</styleSheet>',
  });
  named.forEach(function (s, i) {
    files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: sheetXml(s.rows) });
  });
  return zip(files);
}

/* ---------------- 落盘 ---------------- */

// 写入时先写 .tmp 再改名：任何一个文件失败都不留下半成品（用户明确要求"整体失败不出文件"）。
function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

/**
 * xlsx 的工作表列表：第 1 个是 item 概览，后面每个 item 一个字段明细 sheet。
 * 写盘与「预览体积」共用，保证两边算的是同一份内容。
 */
function xlsxSheets(o) {
  const sheets = [{ name: o.itemsSheetName || 'Items', rows: [o.header].concat(o.rows) }];
  (o.fields || []).forEach(function (f) {
    sheets.push({ name: f.sheet, rows: [f.header].concat(f.rows) });
  });
  return sheets;
}

/**
 * CSV 的每个文件（名字已做非法字符清洗 + 重名后缀）。
 * 写盘与「预览体积」共用，保证预览的文件名 / 字节数与实际落盘一致。
 */
function csvEntries(o) {
  const out = [{ name: 'items.csv', text: csvText(o.header, o.rows) }];
  // 同一个 used 集合贯穿所有 item：tradeId 重复 / 清洗后撞名时补 -2 后缀，避免互相覆盖
  const used = new Set();
  (o.fields || []).forEach(function (f) {
    out.push({ name: 'fields_' + sheetName(f.sheet, used) + '.csv', text: csvText(f.header, f.rows) });
  });
  return out;
}

/**
 * 按格式写盘。
 *   xlsx：单文件 <dir>/<baseName>.xlsx（多 sheet）
 *   csv ：建目录 <dir>/<baseName>/，写 items.csv（+ 每 item 一份 fields_<sheet>.csv）
 * @returns {{dir:string, files:Array<{name:string, bytes:number}>}}
 */
export function writeExportFiles(opts) {
  const o = opts || {};
  const dir = o.dir;
  const baseName = o.baseName;
  const written = [];
  if (o.format === 'xlsx') {
    const buf = xlsxBuffer(xlsxSheets(o));
    const file = path.join(dir, baseName + '.xlsx');
    writeAtomic(file, buf);
    written.push({ name: path.basename(file), bytes: buf.length });
    return { dir: dir, files: written };
  }
  // CSV：一个 item 一个文件需要一个目录（CSV 没有 sheet 概念）
  const target = path.join(dir, baseName);
  const tmpDir = target + '.tmp';
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  csvEntries(o).forEach(function (e) {
    fs.writeFileSync(path.join(tmpDir, e.name), e.text);
    written.push({ name: baseName + '/' + e.name, bytes: Buffer.byteLength(e.text, 'utf8') });
  });
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(tmpDir, target);
  return { dir: target, files: written };
}
