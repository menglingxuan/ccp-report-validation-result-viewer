// 「新报告验证」配置的多语言契约测试：
//   ① task-i18n.json 三语 1:1；
//   ② task-config*.json 里的文字字段用 `i18n:<key>` 引用，且键都在 task-i18n.json 里；
//   ③ localizeTaskConfig() 按当前语言展开（字面量原样、缺键退回键名）；
//   ④ prod 用 task-config-prod.json，其余共享 task-config.json。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localizeTaskConfig, TASK_I18N_PREFIX } from '../public/core.js';

const SRC = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC = path.join(SRC, 'public');
const read = (p) => fs.readFileSync(p, 'utf8');

const TASK_I18N = JSON.parse(read(path.join(PUBLIC, 'task-i18n.json')));
const MAIN_I18N = JSON.parse(read(path.join(PUBLIC, 'i18n.json')));
const DEV_CFG = JSON.parse(read(path.join(SRC, 'task-config.json')));
const PROD_CFG = JSON.parse(read(path.join(SRC, 'task-config-prod.json')));
const SERVER = read(path.join(SRC, 'server.js'));
const APP = read(path.join(PUBLIC, 'app.js'));
const LANGS = ['zh-CN', 'zh-HK', 'en'];

// 收集配置里所有 `i18n:<key>` 引用
function i18nKeysIn(value, out) {
  const acc = out || [];
  if (typeof value === 'string') {
    if (value.indexOf(TASK_I18N_PREFIX) === 0) acc.push(value.slice(TASK_I18N_PREFIX.length));
    return acc;
  }
  if (Array.isArray(value)) { value.forEach((v) => i18nKeysIn(v, acc)); return acc; }
  if (value && typeof value === 'object') { Object.values(value).forEach((v) => i18nKeysIn(v, acc)); return acc; }
  return acc;
}

test('task-i18n.json：三语键集 1:1 且都是非空字符串', () => {
  assert.deepEqual(Object.keys(TASK_I18N).sort(), ['en', 'zh-CN', 'zh-HK']);
  const base = Object.keys(TASK_I18N['zh-CN']);
  assert.ok(base.length > 100, '验证向导的文案应集中在这一份文件里');
  LANGS.forEach((lang) => {
    const keys = Object.keys(TASK_I18N[lang]);
    assert.deepEqual(base.filter((k) => !(k in TASK_I18N[lang])), [], lang + ' 缺少键');
    assert.deepEqual(keys.filter((k) => !(k in TASK_I18N['zh-CN'])), [], lang + ' 存在多余键');
    base.forEach((k) => {
      assert.equal(typeof TASK_I18N[lang][k], 'string', lang + '.' + k + ' 应为字符串');
      assert.ok(TASK_I18N[lang][k].length > 0, lang + '.' + k + ' 不应为空');
    });
  });
  // 站点字典里不再残留验证向导的键（只留「任务说明」那个属于批次的功能）
  const main = Object.keys(MAIN_I18N['zh-CN']);
  const leftover = main.filter((k) => k.indexOf('task') === 0 && k !== 'taskNoteTitle');
  assert.deepEqual(leftover, [], '这些键应已迁到 task-i18n.json：' + leftover.join(', '));
  assert.ok(main.indexOf('taskNoteTitle') !== -1, '「任务说明」属于站点功能，保留在原字典');
});

test('task-config*.json：文字字段一律走 i18n 键，且键都已定义', () => {
  [['task-config.json', DEV_CFG], ['task-config-prod.json', PROD_CFG]].forEach(([name, cfg]) => {
    const keys = i18nKeysIn(cfg);
    assert.ok(keys.length > 10, name + ' 应大量使用 i18n 键');
    keys.forEach((k) => {
      LANGS.forEach((lang) => {
        assert.ok(k in TASK_I18N[lang], name + ' 引用了未定义的键 ' + k + '（' + lang + '）');
      });
    });
    // label / desc / text 这些纯文案字段必须走 i18n（不许再写死中文）
    const texts = [];
    (cfg.taskTypes || []).forEach((t) => {
      texts.push(t.label, t.desc || '');
      (t.warnings || []).forEach((w) => texts.push(w.text));
      (t.extraOptions || []).forEach((o) => texts.push(o.label));
    });
    ((cfg.steps && cfg.steps.env && cfg.steps.env.values) || []).forEach((v) => texts.push(v.label, v.desc || ''));
    if (cfg.steps && cfg.steps.projects) {
      texts.push(cfg.steps.projects.label || '');
      (cfg.steps.projects.subprojects || []).forEach((s) => texts.push(s.label, s.desc || ''));
    }
    (cfg.extraOptions || []).forEach((o) => texts.push(o.label));
    (cfg.warnings || []).forEach((w) => texts.push(w.text));
    const hardcoded = texts.filter((t) => t && t.indexOf(TASK_I18N_PREFIX) !== 0);
    assert.deepEqual(hardcoded, [], name + ' 里还有写死的文案：' + hardcoded.join(' / '));
  });
});

test('localizeTaskConfig：按语言展开 i18n: 键，字面量原样保留', () => {
  const cfg = {
    taskTypes: [
      { id: 'a', label: 'i18n:taskCfgTypeDownload', desc: '写死的说明', extraOptions: [{ id: 'o', label: 'i18n:taskCfgOptForce' }] },
      { id: 'b', label: 'i18n:taskCfgMissing', desc: '' },
    ],
    steps: { env: { values: [{ id: 'A', label: 'i18n:taskCfgEnvA', desc: 'i18n:taskCfgEnvADesc' }] } },
    flag: 'i18n:not-a-text-field',
    count: 3,
    enabled: true,
  };
  const zh = localizeTaskConfig(cfg, (k) => TASK_I18N['zh-CN'][k]);
  assert.equal(zh.taskTypes[0].label, '下载报告');
  assert.equal(zh.taskTypes[0].desc, '写死的说明', '普通字面量不动');
  assert.equal(zh.taskTypes[0].extraOptions[0].label, '跳过前置校验');
  assert.equal(zh.steps.env.values[0].label, '环境 A');
  assert.equal(zh.steps.env.values[0].desc, '生产环境');
  assert.equal(zh.taskTypes[1].label, 'taskCfgMissing', '缺键时退回键名（不把 i18n: 前缀漏出去）');
  assert.equal(zh.flag, 'not-a-text-field', '任何字符串字段都按同一规则展开');
  assert.equal(zh.count, 3);
  assert.equal(zh.enabled, true);

  const en = localizeTaskConfig(cfg, (k) => TASK_I18N.en[k]);
  assert.equal(en.taskTypes[0].label, 'Download report');
  const hk = localizeTaskConfig(cfg, TASK_I18N['zh-HK']);
  assert.equal(hk.taskTypes[0].label, '下載報告', 'lookup 也可以直接传字典');
  // 不改原对象（避免把译文写回缓存里的配置）
  assert.equal(cfg.taskTypes[0].label, 'i18n:taskCfgTypeDownload');
  // 空键
  assert.equal(localizeTaskConfig({ k: 'i18n:   ' }, () => 'x').k, '');
});

test('向导：拿到配置后先按当前语言展开，再渲染', () => {
  const WIZARD = read(path.join(PUBLIC, 'task-wizard.js'));
  assert.match(WIZARD, /import \{ localizeTaskConfig \} from '\.\/core\.js';/, '从浏览器可用的 core.js 引入');
  assert.match(WIZARD, /const cfg = localizeTaskConfig\(raw, t\);/, '配置先本地化再使用');
});

test('prod 用 task-config-prod.json，dev / test 共享 task-config.json', () => {
  // 文案与配置一起生效：prod 文件同样只引用 i18n 键
  assert.equal(PROD_CFG.taskTypes.length, 2);
  assert.equal(PROD_CFG.cli.alias, 'run-report');
  assert.match(PROD_CFG.cli.command.join(' '), /-jar/, 'prod 指向真实 CLI（jar）');
  assert.notDeepEqual(PROD_CFG.cli.command, DEV_CFG.cli.command, 'prod 与 dev 的命令不同');
  // 服务端选择逻辑：显式 > profile > runType > task-config.json
  assert.match(SERVER, /const custom = cliValue\('--task-config'\) \|\| String\(process\.env\.REPORT_VIEWER_TASK_CONFIG \|\| ''\)\.trim\(\);/);
  assert.match(SERVER, /if \(profile\) names\.push\('task-config-' \+ profile \+ '\.json'\);/, 'REPORT_VIEWER_CONFIG=prod → task-config-prod.json');
  assert.match(SERVER, /if \(runType && runType !== profile\) names\.push\('task-config-' \+ runType \+ '\.json'\);/, 'runType=prod 也命中');
  assert.match(SERVER, /return path\.join\(SRC_ROOT, 'task-config\.json'\);/, '都没有时回退共享配置');
  assert.match(SERVER, /console\.log\('\[report-viewer\] Task config: ' \+ TASK_CONFIG_FILE\);/, '启动日志打印实际用的文件');
});

test('app.js：启动时把 task-i18n.json 合并进同一份字典', () => {
  assert.match(APP, /const TASK_I18N_URL = 'task-i18n\.json';/);
  assert.match(APP, /Object\.keys\(d\)\.forEach\(function \(lang\) \{\s*\n\s*I18N\[lang\] = Object\.assign\(\{\}, I18N\[lang\] \|\| \{\}, d\[lang\] \|\| \{\}\);/, '按语言合并，t() 一处可达');
});
