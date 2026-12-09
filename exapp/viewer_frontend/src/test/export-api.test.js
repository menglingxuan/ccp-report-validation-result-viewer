// 导出接口集成测试：POST /api/export 的落盘、路径约束与入参校验。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const SRC = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 30000 + Math.floor(Math.random() * 10000);

function startServer(extraEnv) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: SRC,
    env: Object.assign({}, process.env, { REPORT_VIEWER_PORT: String(PORT), REPORT_VIEWER_AUDIT: '0' }, extraEnv || {}),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout: ' + out)), 10000);
    child.stdout.on('data', (d) => {
      out += String(d);
      if (out.includes('Started:')) { clearTimeout(timer); resolve(child); }
    });
    child.stderr.on('data', (d) => { out += String(d); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

test('导出接口：默认写到 <数据根>/exports，路径越界被拒，入参非法报 400', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-export-'));
  const child = await startServer({ REPORT_VIEWER_WEBROOT: dataRoot });
  const base = `http://127.0.0.1:${PORT}`;
  const post = (body) => fetch(base + '/api/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = (extra) => Object.assign({
    format: 'xlsx',
    baseName: 'validation_export_it_20261209-0300',
    items: { header: ['TradeId', '通过率'], rows: [['T-1', '85.42']] },
    fields: [{ sheet: 'T-1', header: ['字段名称'], rows: [['notional']] }],
  }, extra || {});
  try {
    // 1) 正常导出：单文件 xlsx 落在 <dataRoot>/exports 下
    const r1 = await post(payload());
    assert.equal(r1.status, 200);
    const b1 = await r1.json();
    assert.equal(b1.ok, true);
    assert.equal(b1.files.length, 1);
    assert.match(b1.dir, /exports$/, '默认目录是 <数据根>/exports');
    const abs = path.join(b1.dir.split('/').join(path.sep), b1.files[0].name);
    assert.ok(fs.existsSync(abs), '文件应已生成：' + abs);
    assert.equal(fs.statSync(abs).size > 0, true, '文件非空');

    // 2) 子目录：允许（相对路径）
    const r2 = await post(payload({ dir: 'sub/dir' }));
    assert.equal(r2.status, 200);
    const b2 = await r2.json();
    assert.match(b2.dir.split('/').join(path.sep), /sub[\\/]dir$/, '写入指定子目录');

    // 2b) 大导出：超过通用 256 KB 写入上限，但仍在 maxRequestBytes（64 MB）内 → 必须放行
    //     （/api/export 是「全部行」的 JSON，量级远大于配置回写；这里造 ~400 KB）
    const bigRows = [];
    const bigFields = [];
    for (let i = 0; i < 60; i++) {
      const rows = [];
      for (let j = 0; j < 100; j++) rows.push(['T-' + i, 'HKTR', 'field' + j, '1234567.89', '1234567.89', '通过']);
      bigFields.push({ sheet: 'T-' + i, header: ['TradeId', '报告渠道', '字段名称', '期望值（EO）', '实际值（AO）', '结果'], rows });
    }
    const bigPayload = {
      format: 'csv', baseName: 'validation_export_big_20261210-0300', dir: 'big',
      items: { header: ['TradeId'], rows: bigRows },
      fields: bigFields,
    };
    const bigBody = JSON.stringify(bigPayload);
    assert.ok(Buffer.byteLength(bigBody, 'utf8') > 300 * 1024, '用例应该超过通用 256 KB 上限，实际 ' + Buffer.byteLength(bigBody, 'utf8'));
    const bigRes = await post(bigPayload);
    assert.equal(bigRes.status, 200, '导出不应被通用的 256 KB 上限拦住');
    assert.equal((await bigRes.json()).files.length, 61);

    // 4) 绝对路径（已开启 allowAbsolutePath）：写到指定的绝对目录
    const elsewhere = path.join(dataRoot, '..', 'viewer-abs-' + Date.now());
    const r4 = await post(payload({ dir: elsewhere }));
    assert.equal(r4.status, 200, '开启 allowAbsolutePath 后应允许绝对路径');
    const b4 = await r4.json();
    assert.equal(path.resolve(b4.dir.split('/').join(path.sep)), path.resolve(elsewhere), '落到指定的绝对目录');
    assert.ok(fs.existsSync(path.join(path.resolve(elsewhere), b4.files[0].name)), '文件应写在绝对目录里');
    fs.rmSync(path.resolve(elsewhere), { recursive: true, force: true });

    // 4b) 目录限制：驱动器根 / 系统目录 / 非空目录 → 400，并带上 code
    const driveRoot = path.parse(process.cwd()).root;
    const rootRes = await post(payload({ dir: driveRoot }));
    assert.equal(rootRes.status, 400, '驱动器根目录应被拒');
    assert.equal((await rootRes.json()).code, 'root');

    const sysDir = process.platform === 'win32'
      ? (process.env.SystemRoot || 'C:\\Windows')
      : '/etc';
    const sysRes = await post(payload({ dir: sysDir }));
    assert.equal(sysRes.status, 400, '系统目录应被拒：' + sysDir);
    assert.equal((await sysRes.json()).code, 'system');

    const dirty = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-dirty-'));
    fs.writeFileSync(path.join(dirty, 'keep.txt'), 'x');
    const dirtyRes = await post(payload({ dir: dirty }));
    assert.equal(dirtyRes.status, 400, '非空目录应被拒');
    assert.equal((await dirtyRes.json()).code, 'notEmpty');

    // 同一个目录清空后即可写入
    fs.rmSync(path.join(dirty, 'keep.txt'));
    const emptyRes = await post(payload({ dir: dirty }));
    assert.equal(emptyRes.status, 200, '空目录可以写入');
    fs.rmSync(dirty, { recursive: true, force: true });

    // 5) format 非法 / baseName 非法 / rows 不是矩阵 → 400
    assert.equal((await post(payload({ format: 'pdf' }))).status, 400);
    assert.equal((await post(payload({ baseName: '../../etc/passwd' }))).status, 400);
    assert.equal((await post(payload({ items: { header: ['a'], rows: [[1], 'x'] } }))).status, 400);

    // 6) CSV：一个目录，items.csv + 每 item 一份
    const r6 = await post(payload({ format: 'csv' }));
    assert.equal(r6.status, 200);
    const b6 = await r6.json();
    assert.equal(b6.files.length, 2, 'items.csv + fields_T-1.csv');
    const folder = b6.dir.split('/').join(path.sep);
    assert.ok(fs.existsSync(path.join(folder, 'items.csv')));
    assert.ok(fs.existsSync(path.join(folder, 'fields_T-1.csv')));
    const items = fs.readFileSync(path.join(folder, 'items.csv'), 'utf8');
    assert.equal(items.charCodeAt(0), 0xFEFF, 'CSV 带 BOM');

    // 7) GET /api/export/dir：给出导出根的绝对路径（预览里显示绝对路径用）
    const rd = await fetch(base + '/api/export/dir');
    assert.equal(rd.status, 200);
    const bd = await rd.json();
    assert.equal(bd.ok, true);
    assert.ok(path.isAbsolute(bd.root.split('/').join(path.sep)), 'root 应是绝对路径：' + bd.root);
    assert.match(bd.root, /exports$/, '默认导出根是 <数据根>/exports');
    assert.equal(bd.dir, bd.root, '不传 dir 时 dir 等于 root');
    const rdSub = await (await fetch(base + '/api/export/dir?dir=2026-12')).json();
    assert.match(rdSub.dir.split('/').join(path.sep), /exports[\\/]2026-12$/, '子目录解析成绝对路径');
    const rdBad = await (await fetch(base + '/api/export/dir?dir=' + encodeURIComponent('../evil'))).json();
    assert.equal(rdBad.dir, null, '越界子目录返回 null');
    assert.equal(bd.allowAbsolutePath, true, '配置已开启 allowAbsolutePath');

    // 7b) 绝对路径的额外校验：不存在或未挂载的盘符 / 路径片段带非法字符
    if (process.platform === 'win32') {
      let ghost = '';
      for (const ch of 'ZYXWVUTSRQPONMLKJIHG') { if (!fs.existsSync(ch + ':' + path.sep)) { ghost = ch + ':'; break; } }
      if (ghost) {
        const rNo = await (await fetch(base + '/api/export/dir?dir=' + encodeURIComponent(ghost + '/nope'))).json();
        assert.equal(rNo.valid, false, '不存在的盘符应判为非法');
        assert.equal(rNo.reason, 'noDrive');
        assert.equal(rNo.reasonRoot, ghost + path.sep, '应告诉前端是哪个盘');
        const postNo = await post(payload({ dir: ghost + '/nope' }));
        assert.equal(postNo.status, 400, '真导出也要拦');
        assert.equal((await postNo.json()).code, 'noDrive');
      }
      const rChar = await (await fetch(base + '/api/export/dir?dir=' + encodeURIComponent('C:/bad:name/x'))).json();
      assert.equal(rChar.valid, false, '路径片段里的 : 应判为非法');
      assert.equal(rChar.reason, 'invalid');
    }
  } finally {
    child.kill();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
