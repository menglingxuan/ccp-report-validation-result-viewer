// ANSI 解析器测试：颜色 / 属性 / \r 覆盖 / 流式拼接（含转义序列被 chunk 切断）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { ansiToHtml, AnsiStream, stripAnsi } from '../public/ansi.js';

test('stripAnsi：去掉 SGR 与 CR，保留可见文本', () => {
  assert.equal(stripAnsi('\u001b[31mred\u001b[0m plain'), 'red plain');
  assert.equal(stripAnsi('a\rb'), 'ab');
  assert.equal(stripAnsi('50%\r100%'), '50%100%');
});

test('ansiToHtml：基础前景色 / 粗体 / 复位', () => {
  const html = ansiToHtml('\u001b[31mERR\u001b[0m ok');
  assert.match(html, /<span style="color:#cd3131">ERR<\/span>/);
  assert.match(html, / ok$/);
  const bold = ansiToHtml('\u001b[1;32mOK\u001b[0m');
  assert.match(bold, /color:#0dbc79/);
  assert.match(bold, /font-weight:600/);
});

test('ansiToHtml：高亮色 / 256 色 / truecolor / 反色 / 下划线', () => {
  assert.match(ansiToHtml('\u001b[95mX\u001b[0m'), /color:#d670d6/);
  assert.match(ansiToHtml('\u001b[38;5;208mX\u001b[0m'), /color:rgb\(255,135,0\)/);
  assert.match(ansiToHtml('\u001b[38;2;10;20;30mX\u001b[0m'), /color:rgb\(10,20,30\)/);
  assert.match(ansiToHtml('\u001b[41mX\u001b[0m'), /background-color:#cd3131/);
  assert.match(ansiToHtml('\u001b[4mX\u001b[0m'), /text-decoration:underline/);
  assert.match(ansiToHtml('\u001b[31;7mX\u001b[0m'), /background-color:#cd3131/);
});

test('ansiToHtml：HTML 转义与无样式原样输出', () => {
  assert.equal(ansiToHtml('<a> & "b"'), '&lt;a&gt; &amp; "b"');
  assert.equal(ansiToHtml('\u001b[32m<\u001b[0m'), '<span style="color:#0dbc79">&lt;</span>');
});

test('ansiToHtml：\\r 行内覆盖只保留最后一段（进度条）', () => {
  assert.equal(ansiToHtml('10%\r50%\r100%'), '100%');
  assert.equal(stripAnsi(ansiToHtml('a\rb')), 'b');
});

test('ansiToHtml：其它 CSI（清行 / 光标）被丢弃，不留垃圾字符', () => {
  const html = ansiToHtml('\u001b[2K\u001b[1Ahello');
  assert.equal(html, 'hello');
});

// 真实故障：Windows 下的 CLI（java 的 System.out / cmd 里的工具）每行以 \r\n 结尾，
// 若把 \r 当成「行内覆盖」，整行文字会被清空，终端只剩一串空行。
test('CRLF：\r\n 视为换行（不能当成行内覆盖把整行清空）', () => {
  assert.equal(ansiToHtml('a\r\nb\r\n'), 'a\nb\n');
  assert.equal(ansiToHtml('\u001b[32mok\u001b[0m\r\nnext'), '<span style="color:#0dbc79">ok</span>\nnext');
  // 裸 \r 仍然是覆盖
  assert.equal(ansiToHtml('10%\r99%\r\n'), '99%\n');
  const s = new AnsiStream();
  const r1 = s.write('line1\r\nline2\r\n');
  assert.equal(r1.commit, 'line1\nline2\n');
  assert.equal(r1.live, '');
});

test('AnsiStream：逐行 commit，未换行的内容走 live', () => {
  const s = new AnsiStream();
  let r = s.write('line1\nline2');
  assert.equal(r.commit, 'line1\n');
  assert.equal(r.live, 'line2');
  r = s.write(' rest\n');
  assert.equal(r.commit, 'line2 rest\n');
  assert.equal(r.live, '');
});

test('AnsiStream：\\r 覆盖当前行，live 随之清空重画', () => {
  const s = new AnsiStream();
  s.write('10%');
  let r = s.write('\r50%');
  assert.equal(r.live, '50%');
  r = s.write('\rdone\n');
  assert.equal(r.commit, 'done\n');
  assert.equal(r.live, '');
});

test('AnsiStream：转义序列被 chunk 切断也能正确续上', () => {  const s = new AnsiStream();
  let r = s.write('\u001b[3');
  assert.equal(r.live, '');
  r = s.write('2mOK\u001b[0m');
  assert.match(r.live, /color:#0dbc79/);
  assert.match(r.live, />OK</);
});

test('AnsiStream：颜色状态跨行保持（与终端一致）', () => {
  const s = new AnsiStream();
  const r = s.write('\u001b[31ma\nb\n');
  assert.equal((r.commit.match(/#cd3131/g) || []).length, 2);
});
