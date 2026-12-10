#!/usr/bin/env node
/**
 * 演示用的「验证任务 CLI」。
 *
 * 存在的意义：`task-config.json` 的 `cli.command` 默认指向这里，让 New Validation 向导
 * 开箱就能跑通（含 ANSI 彩色输出、\r 进度行、失败退出码），也顺带给出**参数名约定**：
 *
 *   demo-task-cli.mjs <子命令> [--date YYYY-MM-DD] [--env A|B|C] [--projects a,b,c] [--subprojects a,b] [--projects-file path] [--platforms a,b] [--ignore-file path]
 *                     [--task-name "..." --task-desc "..." --tags x,y]
 *                     [--force] [--no-cache] [--log-level X] [--keep-reports]
 *                     [--simulate-fail] [--exit-code N]
 *
 * 参数两种写法都认：`--date 2026-12-10`（两步）与 `--date=2026-12-10`（一步）——
 * 向导默认用后者（`task-config.json` 的 `steps.*.joining` 默认 `"="`）。
 *
 * 接真实 CLI 时把 `cli.command` 改掉即可，本文件可以删。
 */

const argv = process.argv.slice(2);
const has = (flag) => argv.some((a) => a === flag || a.startsWith(flag + '='));
const val = (flag, dflt) => {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === flag) return i + 1 < argv.length ? argv[i + 1] : dflt;
    if (argv[i].startsWith(flag + '=')) return argv[i].slice(flag.length + 1);
  }
  return dflt;
};

// ANSI 颜色（不需要第三方库）
const C = {
  reset: '\u001b[0m',
  bold: '\u001b[1m',
  dim: '\u001b[2m',
  red: '\u001b[31m',
  green: '\u001b[32m',
  yellow: '\u001b[33m',
  blue: '\u001b[34m',
  magenta: '\u001b[35m',
  cyan: '\u001b[36m',
  white: '\u001b[37m',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (s) => process.stdout.write(s + '\n');
const err = (s) => process.stderr.write(s + '\n');

async function main() {
  const sub = argv[0] || '(none)';
  out(`${C.bold}${C.cyan}== demo-task-cli ${C.reset}${C.dim}(演示用，不是真实验证器)${C.reset}`);
  out(`${C.blue}子命令${C.reset}  : ${sub}`);
  out(`${C.blue}报告日期${C.reset}: ${val('--date', '(未指定)')}`);
  out(`${C.blue}环境${C.reset}    : ${val('--env', '(未指定)')}`);

  const projects = String(val('--projects', '') || '');
  const ids = projects ? projects.split(',').filter(Boolean) : [];
  out(`${C.blue}验证项目${C.reset}: ${ids.length ? ids.join(', ') : '(无)'}`);
  if (val('--subprojects')) out(`${C.blue}子项目${C.reset}  : ${val('--subprojects')}`);
  if (val('--projects-file')) out(`${C.blue}项目文件${C.reset}: ${val('--projects-file')}`);
  if (val('--task-name')) out(`${C.blue}任务名称${C.reset}: ${val('--task-name')}`);
  if (val('--tags')) out(`${C.blue}任务标签${C.reset}: ${val('--tags')}`);

  const extra = ['--force', '--no-cache', '--keep-reports', '--strict'].filter((f) => has(f));
  if (has('--log-level')) extra.push('--log-level ' + val('--log-level'));
  if (val('--platforms')) extra.push('--platforms ' + val('--platforms'));
  if (val('--ignore-file')) extra.push('--ignore-file ' + val('--ignore-file'));
  if (val('--since')) extra.push('--since ' + val('--since'));
  if (val('--note')) extra.push('--note ' + val('--note'));
  if (val('--scopes')) extra.push('--scopes ' + val('--scopes'));
  out(`${C.blue}附加参数${C.reset}: ${extra.length ? extra.join(', ') : '(无)'}`);
  out('');

  if (has('--simulate-fail')) {
    err(`${C.red}ERROR${C.reset} 模拟失败：报表文件缺失（demo --simulate-fail）`);
    await sleep(120);
    process.exitCode = Number(val('--exit-code', '1')) || 1;
    return;
  }

  // 模拟逐个项目的处理过程：短进度行用 \r 覆盖，验证前端的行内刷新
  out(`${C.dim}--- 开始处理 ---${C.reset}`);
  for (let i = 0; i < 3; i += 1) {
    process.stdout.write(`\r${C.yellow}准备中 ${'▇'.repeat(i + 1)}${'▁'.repeat(3 - i - 1)} ${(i + 1) * 33}%${C.reset}`);
    await sleep(150);
  }
  process.stdout.write('\r' + ' '.repeat(28) + '\r');

  for (const id of ids.length ? ids : ['(no-project)']) {
    out(`${C.green}✓${C.reset} ${id} ${C.dim}校验通过${C.reset} ${C.magenta}[${ids.length} 项]${C.reset}`);
    await sleep(60);
  }

  out('');
  if (ids.length > 3) out(`${C.yellow}WARN${C.reset} 仅演示，实际只处理了 ${ids.length} 个项目`);
  out(`${C.bold}${C.green}完成${C.reset}：共 ${ids.length} 个项目，用时 ${((Date.now() % 1000) / 1000).toFixed(2)}s`);
  process.exitCode = Number(val('--exit-code', '0')) || 0;
}

main().catch((e) => {
  err(`${C.red}ERROR${C.reset} ${e && e.stack ? e.stack : e}`);
  process.exitCode = 2;
});
