// 极简 ANSI 解析：把 CLI 的彩色输出转成可安全插入 DOM 的 HTML 片段。
//
// 只做「终端实际会显示出来的效果」，不追求完整实现：
//   · SGR（\x1b[...m）：30-37 / 90-97 前景、40-47 / 100-107 背景、38;5;n / 48;5;n、
//     38;2;r;g;b / 48;2;r;g;b、1 粗体、2 暗淡、3 斜体、4 下划线、7 反色、22/23/24/27 复位；
//   · \r：行内覆盖（进度条常见），表现为「当前行推倒重来」；
//   · 其余 CSI（清行、光标移动、清屏等）：直接丢弃（在 <pre> 里没有对应语义）。
// 流式用法见 AnsiStream：commit 是已经结束的行，live 是尚未换行的当前行。

const SGR_RE = /\u001b\[([0-9;?]*)([A-Za-z])/g;

const FG = ['#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5'];
const FG_BRIGHT = ['#7f7f7f', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff'];
const BG = ['#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5'];
const BG_BRIGHT = ['#7f7f7f', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff'];

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 去掉全部 ANSI 转义（复制 / 落盘 / 日志用）。 */
export function stripAnsi(text) {
  return String(text == null ? '' : text)
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\u001b\][^\u0007]*\u0007/g, '')
    .replace(/\r/g, '');
}

function cssColor(r, g, b) { return 'rgb(' + r + ',' + g + ',' + b + ')'; }

// xterm 256 色 → rgb（前 16 个用基础色，216 个色块 + 24 级灰阶）
function color256(n) {
  const i = Number(n);
  if (!Number.isFinite(i) || i < 0) return null;
  if (i < 8) return FG[i];
  if (i < 16) return FG_BRIGHT[i - 8];
  if (i < 232) {
    const v = i - 16;
    const steps = [0, 95, 135, 175, 215, 255];
    const r = steps[Math.floor(v / 36) % 6];
    const g = steps[Math.floor(v / 6) % 6];
    const b = steps[v % 6];
    return cssColor(r, g, b);
  }
  const gray = 8 + (i - 232) * 10;
  return cssColor(gray, gray, gray);
}

function styleOf(st) {
  const parts = [];
  const fg = st.inverse ? st.bg : st.fg;
  const bg = st.inverse ? st.fg : st.bg;
  if (fg) parts.push('color:' + fg);
  if (bg) parts.push('background-color:' + bg);
  if (st.bold) parts.push('font-weight:600');
  if (st.dim) parts.push('opacity:.65');
  if (st.italic) parts.push('font-style:italic');
  if (st.underline) parts.push('text-decoration:underline');
  return parts.join(';');
}

function resetState(st) {
  st.fg = null; st.bg = null; st.bold = false; st.dim = false; st.italic = false; st.underline = false; st.inverse = false;
}

/** 应用一条 SGR 参数串（如 "1;31" 或 "38;5;208"）。 */
function applySgr(st, paramText) {
  const raw = String(paramText || '').trim();
  const codes = raw === '' ? [0] : raw.split(';').map(function (x) { return x === '' ? 0 : Number(x); });
  for (let i = 0; i < codes.length; i += 1) {
    const c = codes[i];
    if (!Number.isFinite(c)) continue;
    if (c === 0) { resetState(st); continue; }
    if (c === 1) { st.bold = true; continue; }
    if (c === 2) { st.dim = true; continue; }
    if (c === 3) { st.italic = true; continue; }
    if (c === 4) { st.underline = true; continue; }
    if (c === 7) { st.inverse = true; continue; }
    if (c === 22) { st.bold = false; st.dim = false; continue; }
    if (c === 23) { st.italic = false; continue; }
    if (c === 24) { st.underline = false; continue; }
    if (c === 27) { st.inverse = false; continue; }
    if (c >= 30 && c <= 37) { st.fg = FG[c - 30]; continue; }
    if (c >= 90 && c <= 97) { st.fg = FG_BRIGHT[c - 90]; continue; }
    if (c >= 40 && c <= 47) { st.bg = BG[c - 40]; continue; }
    if (c >= 100 && c <= 107) { st.bg = BG_BRIGHT[c - 100]; continue; }
    if (c === 39) { st.fg = null; continue; }
    if (c === 49) { st.bg = null; continue; }
    if (c === 38 || c === 48) {
      const mode = codes[i + 1];
      let color = null;
      if (mode === 5) { color = color256(codes[i + 2]); i += 2; }
      else if (mode === 2) { color = cssColor(codes[i + 2] || 0, codes[i + 3] || 0, codes[i + 4] || 0); i += 4; }
      else { i += 1; }
      if (color) { if (c === 38) st.fg = color; else st.bg = color; }
      continue;
    }
  }
}

/** 一次性把整段文本转成 HTML（非流式场景 / 测试用）。 */
export function ansiToHtml(text) {
  // CRLF 归一：Windows 下的 CLI（例如 java 的 System.out）每行以 \r\n 结尾，
  // 若把前面的 \r 当成「行内覆盖」，整行文字会被清空成空行 —— 必须先归一再分 \r。
  const s = String(text == null ? '' : text).replace(/\r\n/g, '\n');
  const st = { fg: null, bg: null, bold: false, dim: false, italic: false, underline: false, inverse: false };
  const out = [];
  const lines = s.split('\n');
  lines.forEach(function (line, li) {
    // 行内 \r：后段覆盖前段，只保留最后一段（与终端观感一致）
    const segs = line.split('\r');
    let html = '';
    segs.forEach(function (seg) {
      html = renderSegment(seg, st);
    });
    out.push(html);
    if (li !== lines.length - 1) out.push('\n');
  });
  return out.join('');
}

function renderSegment(seg, st) {
  let out = '';
  let last = 0;
  SGR_RE.lastIndex = 0;
  let m;
  while ((m = SGR_RE.exec(seg)) !== null) {
    if (m.index > last) out += span(seg.slice(last, m.index), st);
    if (m[2] === 'm') applySgr(st, m[1]);
    // 其它 CSI（K / J / H / A ...）在 <pre> 里无意义，直接丢弃
    last = m.index + m[0].length;
  }
  if (last < seg.length) out += span(seg.slice(last), st);
  return out;
}

function span(text, st) {
  if (!text) return '';
  const style = styleOf(st);
  const body = escHtml(text);
  return style ? '<span style="' + style + '">' + body + '</span>' : body;
}

/**
 * 流式解析器：喂 chunk，拿回「已确定的整行」（commit）与「当前未换行的行」（live）。
 *
 * 用法：
 *   const stream = new AnsiStream();
 *   const { commit, live } = stream.write(chunk);
 *   body.insertAdjacentHTML('beforeend', commit);   // 整行追加
 *   liveEl.innerHTML = live;                         // 当前行整行替换（\r 覆盖、逐字刷新都靠它）
 */
export class AnsiStream {
  constructor() { this.reset(); }

  reset() {
    this.state = { fg: null, bg: null, bold: false, dim: false, italic: false, underline: false, inverse: false };
    this.pending = '';   // 未处理的残留（转义序列被 chunk 切断时用）
    this.live = '';      // 当前行已渲染的 HTML
    this.committed = 0;  // 累计 commit 的字符数（便于上层做上限统计）
  }

  write(chunk) {
    const text = this.pending + String(chunk == null ? '' : chunk);
    this.pending = '';
    let commit = '';
    // 末尾若是半条转义序列，先留到下次
    const tail = text.match(/\u001b(\[[0-9;?]*)?$/);
    let usable = text;
    if (tail && tail[0].length > 1) {
      this.pending = tail[0];
      usable = text.slice(0, text.length - tail[0].length);
    } else if (text.endsWith('\u001b')) {
      this.pending = '\u001b';
      usable = text.slice(0, -1);
    }
    // 末尾的裸 \r 也可能是下一个 chunk 里 \r\n 的前半截，先留到下次再判
    if (!this.pending && usable.endsWith('\r')) {
      this.pending = '\r';
      usable = usable.slice(0, -1);
    }
    let i = 0;
    let line = this.live;
    while (i < usable.length) {
      const ch = usable[i];
      if (ch === '\n') {
        commit += line + '\n';
        this.committed += line.length + 1;
        line = '';
        i += 1;
        continue;
      }
      if (ch === '\r') {
        // \r\n = 换行（Windows CLI 默认）；裸 \r = 行内覆盖（进度条）
        if (usable[i + 1] === '\n') {
          commit += line + '\n';
          this.committed += line.length + 1;
          line = '';
          i += 2;
          continue;
        }
        line = '';
        i += 1;
        continue;
      }
      if (ch === '\u001b') {
        SGR_RE.lastIndex = i;
        const m = SGR_RE.exec(usable);
        if (m && m.index === i) {
          if (m[2] === 'm') applySgr(this.state, m[1]);
          i += m[0].length;
          continue;
        }
        // 其它转义：吃掉 ESC 与后续一个字符
        i += 2;
        continue;
      }
      // 普通文本：攒到下一个控制字符/转义一起渲染，减少 span 数量
      let j = i;
      while (j < usable.length && usable[j] !== '\n' && usable[j] !== '\r' && usable[j] !== '\u001b') j += 1;
      line += span(usable.slice(i, j), this.state);
      i = j;
    }
    this.live = line;
    return { commit: commit, live: line };
  }
}
