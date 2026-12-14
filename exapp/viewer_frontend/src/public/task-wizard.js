// New Validation —— 验证任务向导（独立模块）
//
// 设计：
//   · 抽屉式（右侧滑入）逐步引导，可前进 / 后退；步骤与参数绑定关系全部来自
//     `task-config.json`（由服务端 /api/task/config 下发），前端不硬编码任何 CLI 参数；
//   · 执行时把抽屉切成「终端面板」，用 SSE 接收子进程输出（保留 ANSI 转义），
//     由 ./ansi.js 增量渲染成彩色 HTML；
//   · 执行期间整窗锁定：✕ / Tab / 已握焦点的控件全部无效，
//     只留一个【停止】（配置限制之外唯一可用的操作）；
//   · 关窗只有一个入口：右上角的 ✕。点遮罩、按 ESC 都不关（ESC 的全局处理在 app.js 里
//     遇到 .tw-backdrop 直接返回）—— 避免误点把这一轮填写或已经跑完的结果关掉；
//   · 版式分两种：第 1 步（验证路径）是一排可选路线卡；其余步骤统一「居中大标题 + 一句话 +
//     一张卡片」（卡片里分别是可选卡 / 大号数字 + 输入区 / 复选行 / 字段 / 提醒清单）。
import { AnsiStream, stripAnsi } from './ansi.js';
import { localizeTaskConfig } from './core.js';

const MAX_DOM_CHARS = 400000;
// 还没选任务类型时的最小步骤集（与「下载报告」一致），避免步骤条只显示 1 步
const BASE_TASK_STEPS = ['type', 'date', 'env'];

// 报告日期的时区：默认固定香港时间（UTC+8），不看浏览器/系统时区 ——
// 用户机器可能设成别的时区（甚至 UTC），「昨天」必须与报表口径一致。
// 可用配置 steps.date.timeZone 覆盖（IANA 名称，如 "Asia/Shanghai"）。
const DEFAULT_DATE_TZ = 'Asia/Hong_Kong';
let DATE_TZ = DEFAULT_DATE_TZ;
function ymdInTz(offsetDays, tz) {
  const zone = tz || DEFAULT_DATE_TZ;
  const fmt = function (z) {
    return new Intl.DateTimeFormat('en-US', { timeZone: z, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  };
  let parts;
  try { parts = fmt(zone); } catch (e) { parts = fmt(DEFAULT_DATE_TZ); }  // 时区名写错时回落到默认
  const pick = function (type) {
    const p = parts.find(function (x) { return x.type === type; });
    return p ? Number(p.value) : 0;
  };
  const base = Date.UTC(pick('year'), pick('month') - 1, pick('day'));
  return new Date(base + Number(offsetDays || 0) * 86400000).toISOString().slice(0, 10);
}
function yesterday() { return ymdInTz(-1, DATE_TZ); }
function shiftYmd(offsetDays) { return ymdInTz(offsetDays, DATE_TZ); }
function splitIds(text) {
  const parts = String(text == null ? '' : text).split(/[\s,;，；]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  const seen = new Set();
  const ids = [];
  let dup = 0;
  parts.forEach(function (p) {
    if (seen.has(p)) { dup += 1; return; }
    seen.add(p); ids.push(p);
  });
  return { ids: ids, duplicates: dup };
}
const ID_RE = /^[A-Za-z0-9._:/-]{1,120}$/;

/**
 * 打开向导。
 * @param {{ t:Function, esc:Function, onRefresh?:Function }} deps
 */
export function openTaskWizard(deps) {
  const t = deps.t;
  const esc = deps.esc;
  const onRefresh = deps.onRefresh || null;

  const st = {
    cfg: null,
    step: 0,
    // 已经走到过的最大步序：预览只拼「走到过」的步骤（第 2 步不出现 --env），
    // 而从后面的步骤退回前面时不会缩小它（选过的参数仍在命令里）。
    reached: 0,
    typeId: '',
    date: yesterday(),
    env: '',
    projectsText: '',
    // 验证项目的选项卡：projTab = 当前选项卡的参数名，projTexts = 每个选项卡各自的输入内容
    projTab: '',
    projTexts: {},
    fileName: '',
    // 「选择文件」单独绑定到参数时，真正传给命令行的路径（可手动改）
    filePath: '',
    options: {},
    meta: { name: '', desc: '', tags: '' },
    acknowledged: false,
    view: 'wizard',
    anim: '',            // 'next' | 'prev'：本页的切入方向（PPT 翻页观感）
    busy: false,
    task: null,
    status: '',
    runStartedAt: 0,
    preview: null,
    previewError: '',
    previewSeq: 0,
    result: null,
    sideW: 300,          // 结果视图里左侧信息栏的宽度（固定）
    termW: 760,          // 结果视图里终端列的宽度（默认进房就拉到上限，拖动分隔条后才记住自定义值）
    termWUser: false,    // 用户是否手动调过终端列宽
  };

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop tw-backdrop';
  backdrop.innerHTML =
    '<aside class="tw-drawer" role="dialog" aria-modal="true" aria-label="' + esc(t('taskWizardTitle')) + '">' +
      '<header class="tw-head">' +
        '<span class="tw-title">' + esc(t('taskWizardTitle')) + '</span>' +
        '<span class="tw-typebadge" id="twTypeBadge" hidden></span>' +
        // 全窗唯一的关闭入口：右上角 ✕（点遮罩 / ESC 都不关，见下方 click 与 app.js 的 ESC 处理）
        '<button type="button" class="tw-close" data-tw-close aria-label="' + esc(t('taskClose')) + '" title="' + esc(t('taskClose')) + '">✕</button>' +
      '</header>' +
      '<div class="tw-stage">' +
        '<button type="button" class="tw-nav tw-nav-prev" data-tw-prev aria-label="' + esc(t('taskPrev')) + '" title="' + esc(t('taskPrev')) + '">‹</button>' +
        '<button type="button" class="tw-nav tw-nav-next" data-tw-next aria-label="' + esc(t('taskNext')) + '" title="' + esc(t('taskNext')) + '">›</button>' +
        '<div class="tw-body" id="twBody"></div>' +
        '<div class="tw-previewbar" id="twPreviewBar" hidden></div>' +
        '<footer class="tw-foot" id="twFoot"></footer>' +
      '</div>' +
    '</aside>';
  document.body.appendChild(backdrop);

  const closeBtn = backdrop.querySelector('[data-tw-close]');
  const bodyEl = backdrop.querySelector('#twBody');
  const footEl = backdrop.querySelector('#twFoot');
  const previewBarEl = backdrop.querySelector('#twPreviewBar');
  const typeBadgeEl = backdrop.querySelector('#twTypeBadge');
  const navPrevEl = backdrop.querySelector('[data-tw-prev]');
  const navNextEl = backdrop.querySelector('[data-tw-next]');

  // 日期框是不是正在被键盘编辑：键盘改值时 change 会在「填完一段」就触发
  // （填完月份就成合法日期），这时不能翻页，否则根本输不完完整日期；
  // 手动输入要等失焦（focusout）或回车才滑到下一步。
  let dateTyping = false;

  /* ---------------- 步骤与校验 ---------------- */

  function types() { return (st.cfg && st.cfg.taskTypes) || []; }
  function currentType() { return types().find(function (x) { return x.id === st.typeId; }) || null; }
  function steps() {
    const ty = currentType();
    if (ty && ty.steps.length) return ty.steps;
    return BASE_TASK_STEPS;
  }
  function stepId() { return steps()[st.step] || 'type'; }
  function stepLabel(id) {
    const map = {
      type: 'taskStepType', date: 'taskStepDate', env: 'taskStepEnv', projects: 'taskStepProjects',
      options: 'taskStepOptions', meta: 'taskStepMeta', warnings: 'taskStepWarnings',
    };
    return t(map[id] || 'taskStepType');
  }
  function maxProjects() { return (st.cfg && st.cfg.steps.projects.maxItems) || 2000; }

  // 报告日期的年份下限：报表都是近年数据，早于 2020 的一律不收（提示画在日期框下方，见 syncDateWarn）。
  const MIN_DATE_YEAR = 2020;
  function dateYearOf(ymd) {
    const m = /^(\d{4})-\d{2}-\d{2}$/.exec(String(ymd || ''));
    return m ? Number(m[1]) : NaN;
  }
  function dateYearTooEarly() {
    const y = dateYearOf(st.date);
    return Number.isFinite(y) && y < MIN_DATE_YEAR;
  }

  // 默认报告日期：按配置 steps.date.defaultOffsetDays 偏移（默认 -1 = 昨天）。
  // 打开向导与【新报告验证】都走这里，保证两条路径的默认值一致。
  function defaultDate() {
    const d = st.cfg && st.cfg.steps && st.cfg.steps.date;
    const off = d && Number.isFinite(d.defaultOffsetDays) ? d.defaultOffsetDays : -1;
    return shiftYmd(off);
  }

  // 当前步骤的校验结果：{ ok, msg }
  function validateStep(id) {
    const cfg = st.cfg || { steps: {} };
    if (id === 'type') {
      if (!st.typeId) return { ok: false, msg: '' };
      return { ok: true, msg: '' };
    }
    if (id === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(st.date)) return { ok: false, msg: t('taskDateInvalid') };
      // 年份早于 2020：不让走（提示用日期框下面那行，不要和底部错误重复一遍）
      if (dateYearTooEarly()) return { ok: false, msg: '' };
      return { ok: true, msg: '' };
    }
    if (id === 'env') {
      const conf = cfg.steps.env || {};
      const values = conf.values || [];
      // 环境是必填项（steps.env.required，默认 true）：没选就不能进入下一步；
      // 允许上一步。配了 required:false 时留空也算通过。
      if (!st.env && conf.required === false) return { ok: true, msg: '' };
      return values.some(function (v) { return v.id === st.env; }) ? { ok: true, msg: '' } : { ok: false, msg: t('taskEnvRequired') };
    }
    if (id === 'projects') {
      const parsed = splitIds(projText());
      const required = !cfg.steps.projects || cfg.steps.projects.required !== false;
      if (required && !parsed.ids.length) return { ok: false, msg: t('taskProjectsEmpty') };
      if (parsed.ids.length > maxProjects()) return { ok: false, msg: t('taskProjectsTooMany').replace('{n}', String(maxProjects())) };
      const bad = parsed.ids.filter(function (x) { return !ID_RE.test(x); });
      if (bad.length) return { ok: false, msg: t('taskProjectsBad').replace('{list}', bad.slice(0, 3).join(', ')) };
      return { ok: true, msg: '' };
    }
    if (id === 'meta') {
      const m = (st.cfg && st.cfg.steps.meta) || {};
      if (m.name && st.meta.name.length > m.name.maxLength) return { ok: false, msg: t('taskMetaTooLong').replace('{field}', t('taskMetaName')).replace('{n}', String(m.name.maxLength)) };
      if (m.desc && st.meta.desc.length > m.desc.maxLength) return { ok: false, msg: t('taskMetaTooLong').replace('{field}', t('taskMetaDesc')).replace('{n}', String(m.desc.maxLength)) };
      if (m.tags && st.meta.tags.length > m.tags.maxLength) return { ok: false, msg: t('taskMetaTooLong').replace('{field}', t('taskMetaTags')).replace('{n}', String(m.tags.maxLength)) };
      return { ok: true, msg: '' };
    }
    if (id === 'warnings') {
      // 没勾选就不能过：errors / warnings 任一存在都要确认
      return { ok: st.acknowledged || !(errorsOf(st.typeId).length + warningsOf(st.typeId).length), msg: t('taskWarningsNeedAck') };
    }
    return { ok: true, msg: '' };
  }

  // 错误消息（errors）：与 warnings 同一套合并规则（全局按 when 圈定 + 类型自带的），
  // 界面上永远排在 warnings 前面。
  function errorsOf(typeId) {
    const ty = types().find(function (x) { return x.id === typeId; }) || null;
    const own = (ty && ty.errors) || [];
    const shared = ((st.cfg && st.cfg.errors) || []).filter(function (w) {
      return !w.when || !w.when.length || w.when.indexOf(typeId) !== -1;
    });
    return shared.concat(own);
  }

  function warningsOf(typeId) {
    // 类型专属提醒（taskTypes[].warnings）+ 全局提醒里 when 命中该类型的
    const ty = types().find(function (x) { return x.id === typeId; }) || null;
    const own = (ty && ty.warnings) || [];
    const shared = ((st.cfg && st.cfg.warnings) || []).filter(function (w) {
      return !w.when || !w.when.length || w.when.indexOf(typeId) !== -1;
    });
    return shared.concat(own);
  }

  // 所有步骤都过一遍（用于「执行」按钮）
  function allValid() {
    return steps().every(function (id) { return validateStep(id).ok; });
  }

  /* ---------------- 渲染 ---------------- */

  // 额外参数的提交值：{ id: true }（bool）/ { id: [值...] }（list）/ { id: '路径' }（file）
  function optionPayload() {
    const out = {};
    optList().forEach(function (o) {
      if (!optChecked(o)) return;
      out[o.id] = st.options[o.id];
    });
    return out;
  }

  function selection() {
    return {
      typeId: st.typeId,
      date: st.date,
      env: st.env,
      projects: splitIds(projText()).ids,
      // 选项卡：服务端按它决定用哪个参数名；文件路径单独绑一个参数
      projectsFlag: st.projTab,
      projectsFile: st.filePath,
      options: optionPayload(),
      meta: { name: st.meta.name, desc: st.meta.desc, tags: st.meta.tags },
      acknowledged: st.acknowledged,
      // 预览用：还没走到的步骤不拼进命令（服务端忽略这个字段的是执行请求）
      reached: st.reached,
    };
  }

  // 每一页的「大标题 + 一句话说明」：一屏只讲一件事。
  // 第一步（类型）有专门的「路径卡片」版式（自带标题），不在这里取文案。
  function slideMeta(id) {
    const map = {
      date: { title: t('taskDateTitle'), lead: t('taskDateHint').replace('{tz}', DATE_TZ) },
      env: { title: t('taskStepEnv'), lead: t('taskEnvHint') },
      projects: { title: t('taskProjectsTitle'), lead: t('taskProjectsHint') },
      options: { title: t('taskStepOptions'), lead: t('taskOptionsHint') },
      meta: { title: t('taskStepMeta'), lead: t('taskMetaHint') },
      warnings: { title: t('taskStepWarnings'), lead: t('taskLeadWarnings') },
    };
    return map[id] || { title: '', lead: '' };
  }

  // 底部页码圆点（PPT 的页导航）：当前页拉长成胶囊，已完成的可以点回退
  function dotsHTML() {
    return steps().map(function (id, i) {
      const cls = i === st.step ? ' on' : (i < st.step ? ' done' : '');
      const label = stepLabel(id);
      return '<button type="button" class="tw-dotnav' + cls + '" data-tw-goto="' + i + '"' +
        ' title="' + esc(label) + '" aria-label="' + esc(label) + '"' +
        (i <= st.step ? '' : ' aria-disabled="true"') + '></button>';
    }).join('');
  }

  // 第一步「验证路径」：居中大标题 + 两张大卡片（图标 / 名称 / 一句话 / 量级胶囊 / 推荐角标），
  // 背景用两条淡色虚线把两张卡片“汇”到底部，视觉上强调「两条不同路线」。
  const PATH_ART = {
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4.5v9.4"/><path d="m7.9 10.2 4.1 4.1 4.1-4.1"/><path d="M5 18.6h14"/></svg>',
    validate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.2 12.3 4.3 4.3L18.8 7"/></svg>',
  };
  const PATH_ART_FALLBACK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="7.6"/><path d="M12 8.4v3.6l2.4 1.6"/></svg>';

  // 推荐路线：**按任务类型判** —— recommended === true 的就推荐（可同时多条）；
  // 显式 false 的不推荐；全都未写（null / undefined）时才按步数最多那条兜底（兼容旧配置）
  function recommendedTypeIds(list) {
    const picks = list.filter(function (ty) { return ty.recommended === true; })
      .map(function (ty) { return ty.id; });
    if (picks.length) return picks;
    if (list.some(function (ty) { return ty.recommended === false; })) return [];
    let best = list[0];
    list.forEach(function (ty) {
      if (((ty.steps || []).length) > ((best.steps || []).length)) best = ty;
    });
    return best ? [best.id] : [];
  }

  function typeStepHTML() {
    const list = types();
    if (!list.length) return '<div class="tw-empty">' + esc(t('taskNoTypes')) + '</div>';
    // 只有一条路线时不做「推荐」区分，避免自己给自己挂牌
    const recIds = list.length > 1 ? recommendedTypeIds(list) : [];
    // 超过 3 条路线就走紧凑版式（4 列、小图标、去掉“两条路线汇聚”的装饰）
    const many = list.length > 3;
    return '<div class="tw-paths' + (many ? ' is-many' : '') + '">' +
        '<div class="tw-paths-head">' +
          '<h2 class="tw-paths-title">' + esc(t('taskPathTitle')) + '</h2>' +
          '<p class="tw-paths-lead">' + esc(many ? t('taskPathLeadMany') : t('taskPathLead')) + '</p>' +
        '</div>' +
        '<svg class="tw-paths-art" viewBox="0 0 880 300" preserveAspectRatio="none" aria-hidden="true">' +
          '<path class="is-a" d="M232 6C232 150 340 178 440 294"/>' +
          '<path class="is-b" d="M648 6C648 150 540 178 440 294"/>' +
        '</svg>' +
        '<div class="tw-paths-grid">' + list.map(function (ty) {
          const on = ty.id === st.typeId;
          const rec = recIds.indexOf(ty.id) !== -1;
          const n = (ty.steps || []).length;
          const kind = n <= 4 ? t('taskPathKindLight') : t('taskPathKindFull');
          return '<button type="button" class="tw-path' + (on ? ' on' : '') + (rec ? ' is-rec' : '') + '"' +
              ' data-tw-type="' + esc(ty.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
            (rec ? '<span class="tw-path-ribbon">★ ' + esc(t('taskPathRecommended')) + '</span>' : '') +
            '<span class="tw-path-ico" aria-hidden="true">' + (PATH_ART[ty.id] || PATH_ART_FALLBACK) + '</span>' +
            '<span class="tw-path-name">' + esc(ty.label) + '</span>' +
            (ty.desc ? '<span class="tw-path-desc">' + esc(ty.desc) + '</span>' : '') +
            '<span class="tw-path-pill"><i aria-hidden="true"></i>' +
              esc(kind + ' · ' + t('taskPathSteps').replace('{n}', String(n))) + '</span>' +
          '</button>';
        }).join('') + '</div>' +
        '<p class="tw-paths-hint">' + esc(t('taskPathHint')) + '</p>' +
      '</div>';
  }

  const CALENDAR_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.6" y="5.2" width="16.8" height="15.2" rx="2.8"/><path d="M3.6 9.9h16.8"/><path d="M8.3 3.1v4.2"/><path d="M15.7 3.1v4.2"/></svg>';

  // 原生日期框的「年」段最多能敲 6 位（Chrome 上限 275760），会输成 202612-12-13。
  // 除了给两个日期框加 max="9999-12-31" 让浏览器自己卡住，这里再兜一层：
  // 年超过 4 位就截成前 4 位（与「年只允许 4 位」的约定一致，不把怪日期下发给 CLI）。
  function clampDateInput(el) {
    if (!el || !el.value) return;
    const m = /^(\d{4,})-(\d{2})-(\d{2})$/.exec(el.value);
    if (!m) return;
    el.value = m[1].slice(0, 4) + '-' + m[2] + '-' + m[3];
  }

  // 年份早于下限的提示：直接改日期框上方那行小字（不整页重绘，否则输入框会丢焦点；
  // 也不另占一行高度 —— 日期卡片本来就顶得满，再加一行会被预览条裁掉）。
  // 打字过程中每敲一下都会走 syncFoot → 这里，所以「输入时」就能看到提示。
  function syncDateWarn() {
    const k = document.getElementById('twDateFieldK');
    if (!k) return;
    const bad = dateYearTooEarly();
    k.classList.toggle('is-bad', bad);
    k.textContent = bad ? t('taskDateYearMin').replace('{year}', String(MIN_DATE_YEAR)) : t('taskDateLabel');
  }

  // 第二步：大号日期 + 三颗快选胶囊 + 带图标的日期框（居中版式）
  function dateStepHTML() {
    const quick = [[-1, t('taskDateYesterday')], [0, t('taskDateToday')], [-2, t('taskDateDayBefore')]];
    return '<div class="tw-card tw-datecard">' +
        '<div class="tw-bigvalue" id="twBigDate">' + esc(st.date) + '</div>' +
        '<div class="tw-quick">' + quick.map(function (q) {
          const on = st.date === shiftYmd(q[0]) ? ' on' : '';
          return '<button type="button" class="tw-chipbtn' + on + '" data-tw-quickdate="' + q[0] + '">' + esc(q[1]) + '</button>';
        }).join('') + '</div>' +
        '<div class="tw-datefield">' +
          '<span class="tw-datefield-k" id="twDateFieldK" aria-live="polite">' + esc(t('taskDateLabel')) + '</span>' +
          '<input type="date" class="tw-datefield-in" id="twDate" value="' + esc(st.date) + '" max="9999-12-31" aria-label="' + esc(t('taskDateLabel')) + '">' +
          '<button type="button" class="tw-datefield-ico" data-tw-datepick tabindex="-1" aria-label="' + esc(t('taskDateLabel')) + '">' + CALENDAR_ICON + '</button>' +
        '</div>' +
      '</div>';
  }

  // ③ 环境：与「验证路径」同一套卡片语言 —— 一排可选卡（圆形字标 / 名称 / 说明），
  // 选中 = 强调色描边 + 右上角对勾。**默认不选**：环境是必填项，没选就不能进入下一步（可以回上一步）。
  // 圆标上的字：取 label 的最后一段首字符（「环境 A」→「A」、「Environment B」→「B」，单段文案取首字符）。
  // v.id 只用来拼 --env=A，**不作为界面文案**。
  function envBadgeText(label) {
    const parts = String(label == null ? '' : label).trim().split(/\s+/).filter(Boolean);
    const seg = parts.length > 1 ? parts[parts.length - 1] : (parts[0] || '');
    const chars = Array.from(seg);
    return chars.length ? chars[0].toUpperCase() : '·';
  }

  // 卡片：渐变圆标（按顺序轮换三种色阶）+ 名称 + 副标题，整卡居中；文字只有 label + desc。
  function envStepHTML() {
    const conf = (st.cfg && st.cfg.steps && st.cfg.steps.env) || {};
    const values = conf.values || [];
    // 超过 4 个环境就用紧凑网格（小圆标 / 小字号，一行能排下更多），否则维持大卡片
    return '<div class="tw-cardgrid' + (values.length > 4 ? ' is-many' : '') + '">' + values.map(function (v, i) {
        const on = v.id === st.env;
        return '<button type="button" class="tw-choice' + (on ? ' on' : '') + '" data-tw-env="' + esc(v.id) + '"' +
            ' aria-pressed="' + (on ? 'true' : 'false') + '">' +
          '<span class="tw-choice-check" aria-hidden="true">✓</span>' +
          '<span class="tw-choice-ico tone-' + ((i % 3) + 1) + '" aria-hidden="true">' + esc(envBadgeText(v.label)) + '</span>' +
          '<span class="tw-choice-name">' + esc(v.label) + '</span>' +
          (v.desc ? '<span class="tw-choice-sub">' + esc(v.desc) + '</span>' : '') +
        '</button>';
      }).join('') + '</div>';
  }

  // 验证项目的选项卡清单：第一个是父项（父项 flag 指定的参数名 = 默认值），
  // 后面是配置里的 subprojects（每个对象一处参数名 + 选项卡标题 + 说明）。
  function projTabs() {
    const p = (st.cfg && st.cfg.steps && st.cfg.steps.projects) || {};
    // 父项（默认选项卡）用父级 projects.file；subprojects 各自带自己的 file（null = 没配，回落父级）
    const main = { flag: p.flag || '--projects', label: p.label || t('taskProjectsTitle'), desc: '', file: p.file || null };
    return [main].concat(p.subprojects || []);
  }
  function projActiveTab() {
    const list = projTabs();
    return list.find(function (x) { return x.flag === st.projTab; }) || list[0];
  }
  // 当前选项卡生效的 file 配置（选项卡自带优先，没配回落父级 projects.file）
  function projFileCfg() {
    const conf = (st.cfg && st.cfg.steps && st.cfg.steps.projects) || {};
    return projActiveTab().file || conf.file || {};
  }
  // 当前选项卡下的输入内容（每个选项卡各自一份，切回来不会丢）
  function projText() {
    return st.projTexts[st.projTab] || '';
  }
  function setProjText(v) {
    const s = String(v);
    st.projTexts[st.projTab] = s;
    st.projectsText = s;   // 兼容旧逻辑（校验 / 侧栏统计都读它）
  }

  // ④ 验证项目：与「日期」页同一套「一个大号数字 + 一张卡」的版式 —— 大号计数是视觉主体，
  // 上面一行选项卡（切到哪个选项卡，命令行就用哪个参数名），中间是输入区，
  // 最底下一行是「从文件导入 + 文件路径（可单独绑定一个参数）」。
  function projectsStepHTML() {
    const conf = (st.cfg && st.cfg.steps && st.cfg.steps.projects) || {};
    const tabs = projTabs();
    const active = projActiveTab();
    const parsed = splitIds(projText());
    const dup = parsed.duplicates ? '<span class="tw-dup">' + esc(t('taskProjectsDup').replace('{n}', String(parsed.duplicates))) + '</span>' : '';
    const tabsHTML = tabs.length > 1 ? '<div class="tw-tabs" role="tablist">' + tabs.map(function (x) {
        const on = x.flag === active.flag;
        // 参数名与说明都只放在属性里（data-tw-projtab / title），界面上只显示名称
        return '<button type="button" role="tab" class="tw-tab' + (on ? ' on' : '') + '"' +
          ' aria-selected="' + (on ? 'true' : 'false') + '"' +
          ' data-tw-projtab="' + esc(x.flag) + '"' +
          (x.desc ? ' title="' + esc(x.desc) + '"' : '') + '>' +
          '<span class="tw-tab-label">' + esc(x.label) + '</span>' +
        '</button>';
      }).join('') + '</div>' : '';
    // 有选项卡时输入区少一行：多出来的高度留给选项卡，卡片整体高度不至于把小窗口撑到要滚动
    const rows = tabs.length > 1 ? 4 : 5;
    // 选中的文件要不要单独绑定一个参数，由配置决定（file.flag 为空时只把内容读进输入框）
    // 当前选项卡（subproject）自己有 file 配置就用它的，没配才回落到父级 projects.file
    const fileCfg = active.file || conf.file || {};
    // expandContent（默认 true）= 传给命令行的是文件内容（就是输入框里那些 id），不是路径，
    // 所以这时不给可编辑的路径框（给了也不会进命令行）
    const fileHTML = (fileCfg.flag && fileCfg.expandContent === false)
      ? '<input type="text" class="tw-textarea tw-filepath" id="twFilePath" spellcheck="false" value="' + esc(st.filePath) + '"' +
        ' placeholder="' + esc(t('taskProjectsFilePathPh')) + '"' +
        ' title="' + esc(t('taskProjectsFilePathTip').replace('{flag}', fileCfg.flag)) + '">'
      : '<span class="tw-file">' + esc(st.fileName || t('taskProjectsNoFile')) + '</span>';
    return '<div class="tw-card tw-card-wide">' +
        '<div class="tw-hero">' +
          '<span class="tw-bigvalue" id="twProjBig">' + String(parsed.ids.length) + '</span>' +
          '<span class="tw-count">' + esc(t('taskProjectsCount').replace('{n}', String(parsed.ids.length))) + dup + '</span>' +
        '</div>' +
        tabsHTML +
        '<textarea class="tw-textarea big" id="twProjects" rows="' + rows + '" spellcheck="false" placeholder="' +
          esc(t('taskProjectsPlaceholder')) + '">' + esc(projText()) + '</textarea>' +
        '<div class="tw-cardrow">' +
          '<button type="button" class="tw-btn" data-tw-pickfile>' + esc(t('taskProjectsFile')) + '</button>' +
          fileHTML +
        '</div>' +
        '<input type="file" id="twFile" accept=".txt,.csv,text/plain" hidden>' +
      '</div>';
  }

  // ⑤ 额外参数：一张卡内是「复选行」清单（行内左侧勾选框 / 中间名称 / 右侧绑定的命令行参数），
  // 行与行之间用细线分隔，选中行整行上色。勾选后按 type 展开子面板：
  //   bool → 无子面板；list → 候选值多选；file → 路径框 + 选择文件；
  //   date → 日期框；input → 单行文本框；text → 多行文本框（逐行去空、按 separator 连接）。
  const OPT_PLACEHOLDER = '…';
  // 当前任务类型可用的额外参数 = 全局里 when 命中它的 + 类型自带的（同 id 时类型自带优先），
  // 与 warningsOf() 同一套用法；某个类型没配就只看全局项。
  function optList() {
    const own = (currentType() && currentType().extraOptions) || [];
    const ownIds = own.map(function (o) { return o.id; });
    const shared = ((st.cfg && st.cfg.extraOptions) || []).filter(function (o) {
      if (o.when && o.when.length && o.when.indexOf(st.typeId) === -1) return false;
      return ownIds.indexOf(o.id) === -1;
    });
    return shared.concat(own);
  }
  function findOpt(id) { return optList().find(function (o) { return o.id === id; }) || null; }
  function optChecked(o) { return Object.prototype.hasOwnProperty.call(st.options, o.id); }
  // 勾选一项时的初始值：bool = true，list = 空数组，file/date/input/text = 字符串（可用 default 预填）
  function optInitValue(o) {
    if (o.type === 'list') return [];
    if (o.type === 'bool') return true;
    return String(o.default || '');
  }
  // 多行文本的逐行去空（与 task-runner 的 optionLines 一致，用于行内预览）
  function optLines(v) {
    return String(v == null ? '' : v).replace(/\r\n?/g, '\n').split('\n')
      .map(function (s) { return s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(); })
      .filter(Boolean);
  }
  // 这一项会往命令行里加什么（列表右侧的 code，值变了就地刷新）
  function optArgv(o) {
    const j = o.joining == null ? '=' : String(o.joining);
    const sep = j === '' ? ' ' : j;
    if (o.type === 'list') {
      const picked = st.options[o.id] || [];
      return o.flag + sep + (picked.length ? picked.join(o.separator) : OPT_PLACEHOLDER);
    }
    if (o.type === 'file') {
      const v = String(st.options[o.id] || '');
      // 只做分隔符风格的展示（相对 → 绝对要按 cli.cwd 解析，那是服务端的事，命令行里看最终结果）
      const shown = v
        ? (o.pathStyle === 'linux' ? v.replace(/\\/g, '/') : v.replace(/\//g, '\\'))
        : OPT_PLACEHOLDER;
      return o.flag + sep + shown;
    }
    if (o.type === 'date' || o.type === 'input') {
      const v = String(st.options[o.id] || '').trim();
      return o.flag + sep + (v || OPT_PLACEHOLDER);
    }
    if (o.type === 'text') {
      const joined = optLines(st.options[o.id]).join(o.separator);
      return o.flag + sep + (joined || OPT_PLACEHOLDER);
    }
    const args = o.args || [];
    if (!args.length) return o.flag;
    return o.flag + sep + args.join(' ');
  }

  // 列表右侧的参数预览就地刷新（勾选候选值 / 改路径时用，避免整页重绘丢焦点）
  function syncOptCode(id) {
    const o = findOpt(id);
    const code = bodyEl.querySelector('[data-tw-optcode="' + id + '"]');
    if (o && code) code.textContent = optArgv(o);
  }

  // list 类型的子面板：候选值一排胶囊式复选框
  function optListPanelHTML(o) {
    const picked = st.options[o.id] || [];
    const boxes = (o.values || []).map(function (v) {
      const on = picked.indexOf(v.value) !== -1;
      return '<label class="tw-subopt' + (on ? ' on' : '') + '">' +
          '<input type="checkbox" data-tw-optval="' + esc(o.id) + '" value="' + esc(v.value) + '"' + (on ? ' checked' : '') + '>' +
          '<span>' + esc(v.label) + '</span>' +
        '</label>';
    }).join('');
    return '<div class="tw-subpanel">' +
        '<div class="tw-subhint">' + esc(t('taskOptionsListHint').replace('{flag}', o.flag).replace('{sep}', o.separator)) + '</div>' +
        '<div class="tw-subopts">' + boxes + '</div>' +
      '</div>';
  }

  // date / input / text 类型的子面板：一个控件（日期框 / 单行 / 多行），值原样交给服务端
  function optFreePanelHTML(o) {
    const v = String(st.options[o.id] || '');
    const ph = o.placeholder;
    if (o.type === 'date') {
      return '<div class="tw-subpanel">' +
          '<input type="date" class="tw-input tw-fielddate" data-tw-optfree="' + esc(o.id) + '" value="' + esc(v) + '" max="9999-12-31">' +
        '</div>';
    }
    if (o.type === 'text') {
      const hint = t('taskOptionsTextHint').replace('{flag}', o.flag).replace('{sep}', o.separator);
      return '<div class="tw-subpanel">' +
          '<div class="tw-subhint">' + esc(hint) + '</div>' +
          '<textarea class="tw-textarea tw-field100" data-tw-optfree="' + esc(o.id) + '" rows="3" spellcheck="false"' +
            ' maxlength="' + o.maxLength + '" placeholder="' + esc(ph || t('taskOptionsTextPh')) + '">' + esc(v) + '</textarea>' +
        '</div>';
    }
    return '<div class="tw-subpanel">' +
        '<input type="text" class="tw-input tw-field100" data-tw-optfree="' + esc(o.id) + '" spellcheck="false"' +
          ' maxlength="' + o.maxLength + '"' +
          ' placeholder="' + esc(ph || t('taskOptionsInputPh').replace('{flag}', o.flag)) + '"' +
          ' title="' + esc(t('taskOptionsInputTip').replace('{flag}', o.flag)) + '" value="' + esc(v) + '">' +
      '</div>';
  }

  // file 类型的子面板：选择文件 + 可编辑的路径框（路径风格 / 相对绝对由配置决定）
  function optFilePanelHTML(o) {
    const v = String(st.options[o.id] || '');
    return '<div class="tw-subpanel tw-filepick">' +
        '<button type="button" class="tw-btn" data-tw-optpick="' + esc(o.id) + '">' + esc(t('taskOptionsPickFile')) + '</button>' +
        '<input type="text" class="tw-textarea tw-filepath" data-tw-optpath="' + esc(o.id) + '" spellcheck="false" value="' + esc(v) + '"' +
          ' placeholder="' + esc(t('taskOptionsFilePathPh').replace('{flag}', o.flag)) + '"' +
          ' title="' + esc(t('taskOptionsFilePathTip').replace('{flag}', o.flag)) + '">' +
        '<input type="file" data-tw-optfile="' + esc(o.id) + '" hidden>' +
      '</div>';
  }

  function optionsStepHTML() {
    const list = optList();
    const rows = list.length ? '<div class="tw-opts">' + list.map(function (o) {
        const on = optChecked(o);
        // 未勾选时子面板不渲染（bool 永远没有子面板），勾选后才按类型展开
        const panel = !on ? '' : (o.type === 'list' ? optListPanelHTML(o)
          : (o.type === 'file' ? optFilePanelHTML(o)
            : (o.type === 'bool' ? '' : optFreePanelHTML(o))));
        return '<div class="tw-optwrap' + (on ? ' on' : '') + '">' +
            '<label class="tw-opt">' +
              '<input type="checkbox" data-tw-opt="' + esc(o.id) + '"' + (on ? ' checked' : '') + '>' +
              '<span class="tw-opt-label">' + esc(o.label) + '</span>' +
              // desc 配了才多一行副标题；不配时 DOM 与原来完全一致
              (o.desc ? '<span class="tw-opt-desc">' + esc(o.desc) + '</span>' : '') +
              '<code class="tw-opt-args" data-tw-optcode="' + esc(o.id) + '">' + esc(optArgv(o)) + '</code>' +
            '</label>' +
            panel +
          '</div>';
      }).join('') + '</div>'
      : '<div class="tw-empty">' + esc(t('taskOptionsNone')) + '</div>';
    return '<div class="tw-card tw-card-wide tw-optcard">' + rows + '</div>';
  }

  // ⑥ 任务信息：一张卡内三组「小标签在上、控件在下」的字段（与日期页的日期框同一套堆叠结构）。
  function metaStepHTML() {
    const m = (st.cfg && st.cfg.steps && st.cfg.steps.meta) || {};
    const flag = function (k) { return m[k] ? ' <code>' + esc(m[k].flag) + '</code>' : ''; };
    return '<div class="tw-card tw-card-wide">' +
        '<label class="tw-field"><span class="tw-label">' + esc(t('taskMetaName')) + flag('name') + '</span>' +
          '<input type="text" class="tw-input" id="twName" maxlength="' + ((m.name && m.name.maxLength) || 120) + '" value="' + esc(st.meta.name) + '" placeholder="' + esc(t('taskMetaNamePh')) + '"></label>' +
        '<label class="tw-field"><span class="tw-label">' + esc(t('taskMetaDesc')) + flag('desc') + '</span>' +
          '<textarea class="tw-textarea" id="twDesc" rows="3" placeholder="' + esc(t('taskMetaDescPh')) + '">' + esc(st.meta.desc) + '</textarea></label>' +
        '<label class="tw-field"><span class="tw-label">' + esc(t('taskMetaTags')) + flag('tags') + '</span>' +
          '<input type="text" class="tw-input" id="twTags" value="' + esc(st.meta.tags) + '" placeholder="' + esc(t('taskMetaTagsPh')) + '"></label>' +
      '</div>';
  }

  // ⑦ 执行前提醒：一张卡内是提醒清单 + 底部的「我已知悉」确认行（未勾选不能执行）。
  function warningsStepHTML() {
    // errors 永远排在 warnings 前面（两类各自保持配置顺序）
    const errs = errorsOf(st.typeId);
    const list = warningsOf(st.typeId);
    if (!errs.length && !list.length) return '<div class="tw-card"><div class="tw-empty">' + esc(t('taskWarningsNone')) + '</div></div>';
    const rowHTML = function (text, cls, ico) {
      return '<li class="tw-warn ' + cls + '">' +
          '<span class="tw-warn-ico">' + ico + '</span>' +
          '<span class="tw-warn-text">' + esc(text) + '</span>' +
        '</li>';
    };
    return '<div class="tw-card tw-card-wide">' +
        '<ul class="tw-warns">' +
        errs.map(function (w) { return rowHTML(w.text, 'is-err', '✕'); }).join('') +
        list.map(function (w) { return rowHTML(w.text, (w.level === 'warn' ? 'is-warn' : 'is-info'), (w.level === 'warn' ? '!' : 'i')); }).join('') +
        '</ul>' +
        '<label class="tw-ack"><input type="checkbox" id="twAck"' + (st.acknowledged ? ' checked' : '') + '> ' + esc(t('taskWarningsAck')) + '</label>' +
      '</div>';
  }

  function stepBodyHTML() {
    const id = stepId();
    let html = '';
    if (id === 'type') html = typeStepHTML();
    else if (id === 'date') html = dateStepHTML();
    else if (id === 'env') html = envStepHTML();
    else if (id === 'projects') html = projectsStepHTML();
    else if (id === 'options') html = optionsStepHTML();
    else if (id === 'meta') html = metaStepHTML();
    else if (id === 'warnings') html = warningsStepHTML();
    return html;
  }

  function footHTML() {
    const last = st.step >= steps().length - 1;
    const v = validateStep(stepId());
    // 末页不再放「执行」按钮：执行就是右侧那颗 ▶ 导航键（或直接敲 Enter），少一个重复入口
    return '<div class="tw-footmain">' +
        '<div class="tw-err" id="twErr">' + (v.ok ? '' : esc(v.msg)) + '</div>' +
        '<div class="tw-dots">' + dotsHTML() + '</div>' +
        '<div class="tw-actions"></div>' +
      '</div>' +
      (last ? '' : '<p class="tw-foothint">' + esc(t('taskFootHint')) + '</p>');
  }

  // 除第一步（验证路径）外，所有步骤共用同一版式：居中大标题 + 一句话说明 + 一张卡片
  // （内容按步骤类型分别是：一排可选卡 / 输入区 / 复选行 / 字段 / 提醒清单）。
  function centerSlideHTML(id, bodyHTML) {
    const meta = slideMeta(id);
    return '<div class="tw-center">' +
        '<h2 class="tw-center-title">' + esc(meta.title) + '</h2>' +
        '<p class="tw-center-lead">' + esc(meta.lead) + '</p>' +
        bodyHTML +
      '</div>';
  }

  /* ---------------- 翻页过渡 ----------------
   * 旧版只有「新页淡入」：旧页是瞬间消失的，加上每页高度不同（内容垂直居中），
   * 翻页时会先闪一下白、再跳一下位置。这里补上旧页残影：
   * 克隆当前这一页 → 绝对定位钉在它原来的位置 → 反向淡出，新页同时在它上方错峰入场，
   * 于是视觉上是一次「交叉溶解 + 轻微横移」，而不是一次重绘。 */

  // 残影副本：去掉 id（否则和真页面的 getElementById 撞车）、禁掉命中测试与无障碍树
  function ghostOf(el, anim) {
    const bodyRect = bodyEl.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    const g = el.cloneNode(true);
    g.removeAttribute('data-anim');
    g.classList.add('is-ghost');
    g.setAttribute('data-ghost', anim === 'prev' ? 'prev' : 'next');
    g.setAttribute('aria-hidden', 'true');
    if ('inert' in g) g.inert = true; else g.setAttribute('inert', '');
    Array.prototype.forEach.call(g.querySelectorAll('[id]'), function (n) { n.removeAttribute('id'); });
    // 钉在原位：算上容器自身的滚动量，残影才会和「刚才看到的」完全重合
    g.style.left = (rect.left - bodyRect.left + bodyEl.scrollLeft) + 'px';
    g.style.top = (rect.top - bodyRect.top + bodyEl.scrollTop) + 'px';
    g.style.width = rect.width + 'px';
    g.style.height = rect.height + 'px';
    return g;
  }

  function mountSlide(html, anim) {
    const current = bodyEl.querySelector('.tw-slide');
    const ghost = (anim && current && !reduceMotion()) ? ghostOf(current, anim) : null;
    bodyEl.innerHTML = html;
    if (!ghost) return;
    bodyEl.appendChild(ghost);
    const drop = function () { if (ghost.parentNode) ghost.parentNode.removeChild(ghost); };
    ghost.addEventListener('animationend', drop, { once: true });
    setTimeout(drop, 700);   // 兜底：动画被中断 / 禁用时也必须清掉
  }

  // 系统开了「减少动态效果」时不做残影（新页的入场动画由 CSS 那边关掉）
  function reduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function render() {
    if (st.view === 'term') { renderTerm(); return; }
    closeCmdPanel();   // 翻页 / 重绘时旧命令已失效，浮层一并收起
    const id = stepId();
    const paths = id === 'type';
    const anim = st.anim;   // 'next' | 'prev' | ''（只有翻页才做过渡，普通重绘不做）
    // 记录「最大已到达步序」：往前进就抬高，往回翻不降低（预览里已选过的参数不该消失）
    st.reached = Math.max(st.reached, st.step);
    const inner = paths ? typeStepHTML() : centerSlideHTML(id, stepBodyHTML());
    mountSlide('<div class="tw-slide' + (paths ? ' is-paths' : ' is-center') + '" data-anim="' + (anim || 'none') + '" data-n="' + String(st.step + 1).padStart(2, '0') + '">' +
        inner +
      '</div>', anim);
    bodyEl.classList.toggle('is-paths', paths);
    bodyEl.classList.toggle('is-center', !paths);
    bodyEl.classList.remove('is-term');
    // 顶栏右侧的类型胶囊：选了路线且已经离开第一步时才显示
    if (typeBadgeEl) setTypeBadge(st.step > 0);
    footEl.hidden = false;
    footEl.innerHTML = footHTML();
    backdrop.setAttribute('data-task-busy', '0');
    st.anim = '';
    renderPreviewBar();
    // 箭头 / 主按钮的可用性必须每页都同步：第一步没有预览请求（requestPreview 会提前返回），
    // 不在这里同步的话「‹ / ›」会停留在上一次的状态（第一步不该有后退、未选路线不能前进）。
    syncFoot();
    requestPreview(0);   // 翻页 / 离散重绘：立刻拉预览（不排队等防抖）
    // 页码圆点只在翻页时做「胶囊展开」动画（普通重绘时重放会很吵）
    footEl.classList.toggle('is-anim', !!anim);
  }

  // 顶栏的类型胶囊：on = false 时清空并隐藏（第一步 / 失败页）
  function setTypeBadge(on) {
    const ty = currentType();
    const show = !!(on && ty);
    typeBadgeEl.hidden = !show;
    typeBadgeEl.textContent = show ? ty.label : '';
  }

  /* ---------------- 常驻命令预览条 ----------------
   * 从第 2 步起一直在底部显示「即将执行的命令」，跟随当前选择刷新；
   * 命令行由服务端拼（partial 模式：缺什么就省略什么），保证与真正执行同源。 */
  function renderPreviewBar() {
    if (!previewBarEl) return;
    const show = stepId() !== 'type';
    previewBarEl.hidden = !show;
    if (!show) { previewBarEl.innerHTML = ''; return; }
    let body;
    if (st.previewError) {
      body = '<span class="tw-prevbar-err">' + esc(t('taskPreviewFail').replace('{msg}', st.previewError)) + '</span>';
    } else if (!st.preview) {
      body = '<span class="tw-prevbar-dim">' + esc(t('taskPreviewLoading')) + '</span>';
    } else {
      const pend = st.preview.complete ? '' : '<span class="tw-prevbar-tag">' + esc(t('taskPreviewIncomplete')) + '</span>';
      body = '<code>' + esc(st.preview.display) + '</code>' + pend +
        '<button type="button" class="tw-mini" data-tw-copycmd><span class="tw-copyico" aria-hidden="true">⧉</span>' + esc(t('taskCopy')) + '</button>';
    }
    // 左侧用终端提示符图标代替文字标签（标题走 title / aria-label，保持可访问性与 i18n）
    // 悬停提示带上具体命令：鼠标停一下就能看全（命令条本身是单行省略的）
    const cmd = st.preview && st.preview.display ? String(st.preview.display) : '';
    previewBarEl.title = cmd ? t('taskPreviewTitleTip').replace('{cmd}', cmd) : t('taskPreviewTitle');
    previewBarEl.setAttribute('aria-label', t('taskPreviewTitle'));
    previewBarEl.innerHTML = '<span class="tw-prevbar-prompt" aria-hidden="true">&gt;_</span>' + body;
    syncPreviewClip();
  }

  // 命令比命令条宽（单行省略）时打个 is-clipped，鼠标变成可放大图标，点击可弹完整命令
  function syncPreviewClip() {
    const codeEl = previewBarEl && previewBarEl.querySelector('code');
    if (!codeEl) return;
    codeEl.classList.toggle('is-clipped', codeEl.scrollWidth > codeEl.clientWidth + 1);
  }

  // 完整命令浮层（复用主列表那个长文本 .val-panel 的皮肤）：出现在鼠标处，位置夹在视口内
  let cmdPanel = null;
  function closeCmdPanel() {
    if (cmdPanel) { cmdPanel.remove(); cmdPanel = null; }
  }
  function openCmdPanel(x, y, text) {
    if (cmdPanel) { closeCmdPanel(); return; }   // 再点一次收起
    const panel = document.createElement('div');
    panel.className = 'val-panel tw-cmdpanel';
    panel.innerHTML =
      '<pre class="val-panel-pre">' + esc(text) + '</pre>' +
      '<button class="val-panel-copy" type="button" data-tw-copypanel title="' + esc(t('taskCopy')) + '" aria-label="' + esc(t('taskCopy')) + '">⧉</button>';
    document.body.appendChild(panel);
    const pw = panel.offsetWidth, ph = panel.offsetHeight;
    // 跟随鼠标：以光标为锚点，右下放不下就往左上翻，整体夹在视口内
    let left = x + 10;
    let top = y + 14;
    if (left + pw > window.innerWidth - 8) left = Math.max(8, x - pw - 10);
    if (top + ph > window.innerHeight - 8) top = Math.max(8, y - ph - 14);
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
    panel.__text = text;
    panel.addEventListener('click', function (e) {
      const cp = e.target.closest('[data-tw-copypanel]');
      if (!cp) return;
      copyText(panel.__text);
      cp.classList.add('copied');
      setTimeout(function () { cp.classList.remove('copied'); }, 1200);
    });
    // 点外面 / 点回命令条都收起
    const outside = function (e) {
      if (panel.contains(e.target) || e.target.closest('.tw-previewbar code')) return;
      document.removeEventListener('click', outside, true);
      closeCmdPanel();
    };
    setTimeout(function () { document.addEventListener('click', outside, true); }, 0);
    cmdPanel = panel;
  }

  /* ---------------- 命令预览（打字防抖，离散操作立刻请求） ---------------- */

  // 只有「连续输入」需要防抖；翻页 / 勾选 / 切选项卡这类一次性操作没理由再等 200ms，
  // 否则命令条和「下一步」按钮会晚一拍才更新（本地接口本身只要几毫秒）。
  const PREVIEW_TYPING_DELAY = 200;
  let previewTimer = 0;
  function requestPreview(delay) {
    // 选完任务类型（即从第 2 步起）就一直拉，不再限定最后一步
    if (!st.typeId || stepId() === 'type') { st.preview = null; st.previewError = ''; return; }
    clearTimeout(previewTimer);
    previewTimer = 0;
    const fire = function () {
      const seq = ++st.previewSeq;
      fetch('/api/task/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selection()),
      }).then(function (r) { return r.json(); }).then(function (j) {
        if (seq !== st.previewSeq || st.view === 'term') return;
        if (j && j.ok) { st.preview = j; st.previewError = ''; }
        else { st.preview = null; st.previewError = (j && j.error) || 'HTTP'; }
        renderPreviewBar();
        syncFoot();
      }).catch(function (e) {
        if (seq !== st.previewSeq) return;
        st.preview = null; st.previewError = String((e && e.message) || e);
        renderPreviewBar();
        syncFoot();
      });
    };
    const wait = typeof delay === 'number' ? delay : PREVIEW_TYPING_DELAY;
    if (wait > 0) previewTimer = setTimeout(fire, wait);
    else fire();
  }

  // 现在能不能执行：停在末页 + 校验全过 + 预览已就绪（按钮 / 箭头 / Enter 共用这一份判定）
  function canRunNow() {
    if (st.busy || st.view !== 'wizard') return false;
    if (st.step < steps().length - 1) return false;
    return allValid() && !!st.preview && !st.previewError;
  }

  // 箭头 / 导航键的可用性（箭头兼当「执行」：最后一页的右箭头就是运行）
  function syncFoot() {
    const v = validateStep(stepId());
    const err = document.getElementById('twErr');
    if (err) err.textContent = v.ok ? '' : v.msg;
    syncDateWarn();
    const last = st.step >= steps().length - 1;
    const canRun = canRunNow();
    if (navPrevEl) { navPrevEl.hidden = st.step === 0 || st.busy; navPrevEl.disabled = st.step === 0; }
    if (navNextEl) {
      // 第一步（验证路径）不提供导航键：选中卡片即自动进入下一步，没选就停在这一页
      navNextEl.hidden = st.step === 0;
      navNextEl.innerHTML = last ? '▶' : '›';
      // 末页的悬停提示：预览失败时直接告诉他原因，否则提示「执行（Enter）」
      navNextEl.title = last
        ? (st.previewError ? t('taskPreviewFail').replace('{msg}', st.previewError) : t('taskRunEnter'))
        : t('taskNext');
      navNextEl.classList.toggle('is-run', last);
      // 末页这颗键就是「执行」：可访问名也跟着换成「执行」（title 上再补一句 Enter 快捷键）
      navNextEl.setAttribute('aria-label', last ? t('taskRun') : t('taskNext'));
      navNextEl.disabled = last ? !canRun : !v.ok;
    }
  }

  /* ---------------- 终端视图 ---------------- */

  const term = {
    stream: null,
    outEl: null,
    liveEl: null,
    es: null,
    follow: true,
    timer: 0,
    domChars: 0,
    truncated: false,
  };

  function resetAnsi() {
    term.stream = new AnsiStream();
    term.follow = true;
    term.domChars = 0;
    term.truncated = false;
  }
  function closeEs() {
    if (term.es) { try { term.es.close(); } catch (e) {} term.es = null; }
  }

  function feed(text) {
    if (!text) return;
    const r = term.stream.write(text);
    if (term.outEl && r.commit) {
      if (term.domChars < MAX_DOM_CHARS) {
        term.outEl.insertAdjacentHTML('beforeend', r.commit);
        term.domChars += r.commit.length;
      } else if (!term.truncated) {
        term.truncated = true;
        term.outEl.insertAdjacentHTML('beforeend', '<span class="tw-term-cut">\n' + esc(t('taskTruncated')) + '\n</span>');
      }
    }
    if (term.liveEl) term.liveEl.innerHTML = r.live;
    if (term.follow) {
      const pre = term.outEl && term.outEl.closest('.tw-term-body');
      if (pre) pre.scrollTop = pre.scrollHeight;
    }
  }

  function statusBadge() {
    if (st.status === 'success') return '<span class="tw-badge ok">' + esc(t('taskStatusSuccess')) + '</span>';
    if (st.status === 'failed') return '<span class="tw-badge bad">' + esc(t('taskStatusFailed')) + '</span>';
    if (st.status === 'timeout') return '<span class="tw-badge warn">' + esc(t('taskStatusTimeout')) + '</span>';
    if (st.status === 'cancelled') return '<span class="tw-badge warn">' + esc(t('taskStatusCancelled')) + '</span>';
    return '<span class="tw-badge run"><i class="tw-dot"></i>' + esc(t('taskRunning')) + ' <b id="twElapsed">0.0s</b></span>';
  }

  // 左侧信息栏：状态 + 任务 id + 本次参数 + 命令 + 结果操作
  // 结构：顶部「状态胶囊 + id(可复制)」→ 参数定义表 → 命令代码块 → 底部吸底的两列按钮
  // 左欄「执行结果」摘要（跑完后出现）：用时 / 退出码 / 输出行数。
  // 侧栏内容往往比终端矮，这块填住中间大片空白，同时把结果集中在一处。
  function resultSummaryHTML() {
    if (!st.result) return '';
    const dur = ((st.result.durationMs || 0) / 1000).toFixed(1) + 's';
    const code = st.result.code == null ? '-' : String(st.result.code);
    const text = st.outputForCopy();
    const lines = text ? text.split('\n').filter(function (l) { return l.trim() !== ''; }).length : 0;
    return '<div class="tw-side-block">' +
        '<div class="tw-side-k">' + esc(t('taskResultTitle')) + '</div>' +
        '<div class="tw-sum">' +
          '<span class="tw-sum-line">' + esc(t('taskDuration').replace('{s}', dur)) + '</span>' +
          '<span class="tw-sum-line">' + esc(t('taskExitCode').replace('{code}', code)) + '</span>' +
          '<span class="tw-sum-line">' + esc(t('taskOutputLines').replace('{n}', String(lines))) + '</span>' +
        '</div>' +
      '</div>';
  }

  function sideHTML() {
    const ty = currentType();
    const rows = [];
    if (ty) rows.push([t('taskStepType'), ty.label]);
    if (st.date) rows.push([t('taskDateLabel'), st.date]);
    if (st.env) rows.push([t('taskStepEnv'), st.env]);
    const n = splitIds(projText()).ids.length;
    // 非默认选项卡时把参数名一并写出来：命令里换的就是它
    if (n) {
      const tabFlag = st.projTab || '';
      const defFlag = (st.cfg && st.cfg.steps && st.cfg.steps.projects && st.cfg.steps.projects.flag) || '';
      const label = t('taskProjectsCount').replace('{n}', String(n));
      rows.push([t('taskProjectsTitle'), (tabFlag && tabFlag !== defFlag ? tabFlag + ' · ' : '') + label]);
    }
    if (st.filePath) rows.push([t('taskProjectsFilePath'), st.filePath]);
    const opts = optList().filter(optChecked);
    if (opts.length) rows.push([t('taskStepOptions'), opts.map(function (o) { return o.label; }).join(', ')]);
    const id = st.task ? st.task.id : '';
    return '<div class="tw-side-body">' +
        '<div class="tw-side-top">' +
          statusBadge() +
          '<div class="tw-side-idrow">' +
            '<code class="tw-side-id' + (id ? '' : ' is-empty') + '">' + esc(id || '—') + '</code>' +
            (id ? '<button type="button" class="tw-iconbtn" data-tw-copyid title="' + esc(t('taskCopyId')) + '" aria-label="' + esc(t('taskCopyId')) + '">⧉</button>' : '') +
          '</div>' +
        '</div>' +
        '<div class="tw-side-block">' +
          '<div class="tw-side-k">' + esc(t('taskSideParams')) + '</div>' +
          '<dl class="tw-kv">' +
            rows.map(function (r) {
              return '<div class="tw-kv-row"><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>';
            }).join('') +
          '</dl>' +
        '</div>' +
        // 结果摘要放在命令块之前：命令块可能很长，摘要才是这个面板最该被看见的东西
        resultSummaryHTML() +
        (st.preview && st.preview.display
          ? '<div class="tw-side-block">' +
              '<div class="tw-side-k">' + esc(t('taskPreviewTitle')) + '</div>' +
              '<pre class="tw-side-cmd">' + esc(st.preview.display) + '</pre>' +
            '</div>'
          : '') +
      '</div>' +
      '<div class="tw-side-acts">' +
        // 复制的是终端输出（不是命令）：用独立文案，免得和命令条那颗「复制」混淆
        // 两颗都能用 ui.copyOutput / ui.downloadOutput 关掉（prod 默认关闭，避免把输出带出环境）
        (uiOn('copyOutput')
          ? '<button type="button" class="tw-side-btn" data-tw-copyterm>' + esc(t('taskCopyOutput')) + '</button>'
          : '') +
        (uiOn('downloadOutput')
          ? '<button type="button" class="tw-side-btn" data-tw-dl>' + esc(t('taskDownload')) + '</button>'
          : '') +
        // 跑完后才有意义的两颗（执行中整窗锁定，不给入口）：
        // 【再执行一次】= 留在本向导、回到最后一页（参数都还在）；专属色（强调色渐变）
        (st.status !== '' ? '<button type="button" class="tw-side-btn is-primary" data-tw-newrun>' + esc(t('taskAgain')) + '</button>' : '') +
        // 【新报告验证】= 回到第一步（验证路径）并清空这一轮的选择
        (st.status !== '' ? '<button type="button" class="tw-side-btn is-accent" data-tw-restart>' + esc(t('taskNewBtn')) + '</button>' : '') +
      '</div>';
  }

  function renderTerm() {
    st.view = 'term';
    st.busy = st.status === '';
    // 默认把终端列拉到上限（= 整体宽度达到 80vw 封顶），让输出区一开始就是最大的；
    // 用户拖过分隔条之后就尊重他的宽度，不再自动拉满。
    if (!st.termWUser) st.termW = termMax();
    const drawer = backdrop.querySelector('.tw-drawer');
    if (drawer) {
      drawer.classList.add('is-term');
      drawer.style.setProperty('--tw-side-w', st.sideW + 'px');
      drawer.style.setProperty('--tw-term-w', st.termW + 'px');
      fitTermW();
    }
    backdrop.setAttribute('data-task-busy', st.busy ? '1' : '0');
    closeBtn.setAttribute('aria-disabled', st.busy ? 'true' : 'false');
    if (navPrevEl) navPrevEl.hidden = true;
    if (navNextEl) navNextEl.hidden = true;
    if (previewBarEl) { previewBarEl.hidden = true; previewBarEl.innerHTML = ''; }
    // 执行视图把类型胶囊当标题旁的标识（顶栏没有别的副标题了）
    setTypeBadge(true);
    // 向导的页面类不能带进终端视图（.tw-body.is-center 会盖掉 is-term 的 padding / align-items，
    // 左右两栏会被居中并缩成内容宽，看着像一大片空白）
    bodyEl.classList.remove('is-paths', 'is-center');
    bodyEl.innerHTML =
      '<div class="tw-run">' +
        '<aside class="tw-run-side" id="twRunSide">' + sideHTML() + '</aside>' +
        '<div class="tw-split" data-tw-split role="separator" aria-orientation="vertical"' +
          ' title="' + esc(t('taskSplitHint')) + '"></div>' +
        '<div class="tw-run-main">' +
          '<div class="tw-term-card">' +
            '<div class="tw-term-head">' +
              '<span class="tw-term-dots" aria-hidden="true"><i></i><i></i><i></i></span>' +
              '<span class="tw-term-title">' + esc(t('taskTermTitle')) + '</span>' +
              (st.status === '' ? '<i class="tw-spin"></i>' + '<span class="tw-term-state run">' + esc(t('taskRunning')) + '</span>' : '') +
              '<span class="tw-spacer"></span>' +
              (st.status === '' ? '<button type="button" class="tw-mini danger" data-tw-stop>' + esc(t('taskStop')) + '</button>' : '') +
            '</div>' +
            '<pre class="tw-term-body" id="twTermBody"><span id="twTermOut"></span><span id="twTermLive"></span></pre>' +
            '<div class="tw-term-foot" id="twTermFoot">' + termFootHTML() + '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
    footEl.innerHTML = '';
    footEl.hidden = true;

    term.outEl = document.getElementById('twTermOut');
    term.liveEl = document.getElementById('twTermLive');
    const pre = document.getElementById('twTermBody');
    if (pre) {
      pre.addEventListener('scroll', function () {
        term.follow = (pre.scrollHeight - pre.scrollTop - pre.clientHeight) < 24;
      });
    }
    if (st.status === '') startClock(); else stopClock();
  }

  /* 拖动分隔条：改的是「终端列」的宽度，整个窗口宽度由 CSS 跟着算（封顶 80vw，小屏自动收） */
  let splitFrom = 0;
  let splitBase = 0;
  const TERM_MIN = 420;
  /* 终端列上限：既不超过 1400px，也不让「侧栏 + 终端」超过 80vw */
  function termMax() {
    return Math.max(TERM_MIN, Math.min(1400, Math.floor(window.innerWidth * 0.8) - st.sideW));
  }
  /* 屏幕变小 / 首次进入时把终端列收到允许范围内，保证整体仍 ≤ 80vw */
  function fitTermW() {
    const capped = Math.max(TERM_MIN, Math.min(st.termW, termMax()));
    if (capped !== st.termW) st.termW = capped;
    const drawer = backdrop.querySelector('.tw-drawer');
    if (drawer) drawer.style.setProperty('--tw-term-w', st.termW + 'px');
  }
  window.addEventListener('resize', function () {
    if (st.view === 'term') fitTermW();
  });
  backdrop.addEventListener('pointerdown', function (e) {
    const sp = e.target.closest('[data-tw-split]');
    if (!sp) return;
    e.preventDefault();
    const drawer = backdrop.querySelector('.tw-drawer');
    splitFrom = e.clientX;
    splitBase = st.termW;
    if (drawer) drawer.classList.add('is-dragging');
    try { sp.setPointerCapture(e.pointerId); } catch (err) {}
    document.body.style.cursor = 'col-resize';
    const onMove = function (ev) {
      const max = termMax();
      st.termWUser = true;
      st.termW = Math.max(TERM_MIN, Math.min(max, Math.round(splitBase + (ev.clientX - splitFrom))));
      if (drawer) drawer.style.setProperty('--tw-term-w', st.termW + 'px');
    };
    const onUp = function () {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.body.style.cursor = '';
      if (drawer) drawer.classList.remove('is-dragging');
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  });

  // 跑完之后要不要提示「重新扫描批次」：由配置 taskTypes[].rescanAfterRun 决定
  // （验证类任务会改写批次数据，默认打开；纯下载 / 归档类一般不写这个字段）
  function wantsRefresh() {
    const ty = currentType();
    return !!(onRefresh && ty && ty.rescanAfterRun === true);
  }

  // 结果页按钮开关（task-config 的 ui.*）：只有显式 false 才隐藏，不写 = 显示。
  function uiOn(name) {
    const u = (st.cfg && st.cfg.ui) || {};
    return u[name] !== false;
  }

  function termFootHTML() {
    if (st.status === '') return '<span>' + esc(t('taskRunningHint')) + '</span>';
    const dur = st.result ? (st.result.durationMs / 1000).toFixed(1) + 's' : '-';
    const code = st.result && st.result.code != null ? String(st.result.code) : '-';
    return '<span>' + esc(t('taskDuration').replace('{s}', dur)) + '</span>' +
      '<span>' + esc(t('taskExitCode').replace('{code}', code)) + '</span>' +
      (st.result && st.result.timedOut
        ? '<span class="tw-warnish">' + esc(t('taskTimeoutNotice').replace('{ms}', String(st.result.timeoutMs || 0))) + '</span>'
        : '') +
      (st.result && st.result.truncated ? '<span class="tw-warnish">' + esc(t('taskTruncated')) + '</span>' : '') +
      '<span class="tw-spacer"></span>' +
      (wantsRefresh() ? '<button type="button" class="tw-mini" data-tw-refresh>' + esc(t('taskRefresh')) + '</button>' : '');
  }

  let clockTimer = 0;
  function startClock() {
    stopClock();
    clockTimer = setInterval(function () {
      const el = document.getElementById('twElapsed');
      if (!el) return;
      el.textContent = ((Date.now() - st.runStartedAt) / 1000).toFixed(1) + 's';
    }, 100);
  }
  function stopClock() { if (clockTimer) { clearInterval(clockTimer); clockTimer = 0; } }

  /* ---------------- 执行 ---------------- */

  function runTask() {
    if (st.busy) return;
    const body = JSON.stringify(selection());
    st.status = '';
    st.result = null;
    st.task = null;
    st.runStartedAt = Date.now();
    resetAnsi();
    closeEs();
    st.view = 'term';
    st.busy = true;
    renderTerm();
    bodyEl.classList.add('is-term');

    fetch('/api/task/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) throw new Error((j && j.error) || 'HTTP');
        st.task = j;
        backfillTaskId();
        openStream(j.id);
      })
      .catch(function (e) {
        st.busy = false;
        st.status = 'failed';
        st.result = { code: null, durationMs: 0, truncated: false };
        renderTerm();
        feed('\u001b[31m' + t('taskRunFail').replace('{msg}', String((e && e.message) || e)) + '\u001b[0m\n');
      });
  }

  function backfillTaskId() {
    const el = bodyEl.querySelector('.tw-term-title');
    if (el && st.task) el.textContent = st.task.id;
  }

  function openStream(id) {
    let es;
    try { es = new EventSource('/api/task/stream?id=' + encodeURIComponent(id)); }
    catch (e) { return; }
    term.es = es;
    es.onmessage = function (ev) {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.type === 'snapshot') {
        // 首帧 / 自动重连：清掉已有 DOM 再喂完整快照，避免重复输出
        resetAnsi();
        if (!term.outEl) renderTerm();
        if (term.outEl) term.outEl.innerHTML = '';
        if (term.liveEl) term.liveEl.innerHTML = '';
        feed(msg.task.output || '');
        if (msg.task.status !== 'running') finishRun({ status: msg.task.status, code: msg.task.code, durationMs: msg.task.durationMs || 0, truncated: msg.task.truncated, signal: msg.task.signal, timedOut: msg.task.timedOut, timeoutMs: msg.task.timeoutMs });
        return;
      }
      if (msg.type === 'chunk') { feed(msg.text); return; }
      if (msg.type === 'exit') { finishRun(msg); }
    };
    es.onerror = function () {
      // 连接断了但任务状态未知：不强行判定失败，交给 /api/task/stream 重连（EventSource 自动重试）
    };
  }

  function finishRun(res) {
    stopClock();
    st.busy = false;
    st.status = res.status === 'success' ? 'success'
      : res.status === 'timeout' ? 'timeout'
        : (res.status === 'cancelled' ? 'cancelled' : 'failed');
    st.result = res;
    closeEs();
    backdrop.setAttribute('data-task-busy', '0');
    closeBtn.setAttribute('aria-disabled', 'false');
    const head = bodyEl.querySelector('.tw-term-head');
    if (head) {
      const stateCls = st.status === 'success' ? 'ok' : (st.status === 'failed' ? 'bad' : 'warn');
      const stateTxt = st.status === 'success' ? t('taskStatusSuccess')
        : st.status === 'timeout' ? t('taskStatusTimeout')
          : (st.status === 'cancelled' ? t('taskStatusCancelled') : t('taskStatusFailed'));
      const glyph = st.status === 'success' ? '✓' : (st.status === 'timeout' ? '⏱' : (st.status === 'cancelled' ? '■' : '!'));
      head.innerHTML =
        '<span class="tw-term-dots" aria-hidden="true"><i></i><i></i><i></i></span>' +
        '<span class="tw-term-title">' + esc(t('taskTermTitle')) + '</span>' +
        '<span class="tw-term-state ' + stateCls + '">' + glyph + ' ' + esc(stateTxt) + '</span>' +
        '<span class="tw-spacer"></span>';
    }
    // 侧栏同步：状态徽标与「重新扫描批次」按钮只在这里出现
    const side = document.getElementById('twRunSide');
    if (side) side.innerHTML = sideHTML();
    const foot = document.getElementById('twTermFoot');
    if (foot) foot.innerHTML = termFootHTML();
    // 结果页的操作全部在左栏（侧栏）：底部条不再需要，直接收起
    footEl.innerHTML = '';
    footEl.hidden = true;
    feed('\n');
  }

  function stopTask() {
    if (!st.busy || !st.task) return;
    if (!window.confirm(t('taskStopConfirm'))) return;
    fetch('/api/task/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: st.task.id }) })
      .then(function (r) { return r.json(); })
      .catch(function () {});
  }

  /* ---------------- 事件 ---------------- */

  // 执行期间：Tab 也不许跑出抽屉（背景工具栏能切主题 / 语言）
  const onBusyKey = function (e) {
    if (!document.body.contains(backdrop)) { document.removeEventListener('keydown', onBusyKey, true); return; }
    if (!st.busy || e.key !== 'Tab') return;
    e.preventDefault();
  };
  document.addEventListener('keydown', onBusyKey, true);
  // 窗口变宽 / 变窄时命令条的「是否被截断」要重算
  window.addEventListener('resize', syncPreviewClip);

  // 键盘：← / → （以及 PageUp / PageDown）翻页；Enter 在末页直接开始执行
  const onNavKey = function (e) {
    if (!document.body.contains(backdrop)) { document.removeEventListener('keydown', onNavKey); return; }
    if (st.busy || st.view === 'term') return;
    if (e.key === 'Escape' && cmdPanel) { closeCmdPanel(); e.preventDefault(); return; }
    const el = e.target;
    const inTextarea = el && (el.tagName === 'TEXTAREA' || el.isContentEditable);
    const typing = el && (el.tagName === 'INPUT' || inTextarea);
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // Enter：停在末页且校验都过、预览已就绪时直接开跑。
    // 多行文本框里 Enter 是它的换行；焦点在按钮上时交给原生 click（否则会跑两次）。
    if (e.key === 'Enter') {
      if (inTextarea) return;
      if (el && el.tagName === 'BUTTON') return;
      // 日期框里回车 = 确认这次手动输入（与失焦同一条路：合法就进入下一步）
      if (el && el.id === 'twDate') {
        st.date = el.value;
        dateTyping = false;
        if (!advanceFromDate()) syncFoot();
        e.preventDefault();
        return;
      }
      if (!canRunNow()) return;
      e.preventDefault();
      runTask();
      return;
    }
    if (typing) return; // 输入框里 ←/→ 要留给光标
    const back = (e.key === 'ArrowLeft' || e.key === 'PageUp');
    const fwd = (e.key === 'ArrowRight' || e.key === 'PageDown');
    if (!back && !fwd) return;
    if (fwd) {
      if (st.step >= steps().length - 1) return;
      if (!validateStep(stepId()).ok) return;
      e.preventDefault();
      st.step += 1; st.anim = 'next'; render();
      return;
    }
    if (st.step === 0) return;
    e.preventDefault();
    st.step -= 1; st.anim = 'prev'; render();
  };
  document.addEventListener('keydown', onNavKey);

  /* 日期步：值一确定（快捷按钮 / 日历选择 / 输入完成失焦）就滑到下一步。
   * 不跟每个键入字符走："31" 打到第一个"3"时值也是合法日期（...-03），会误跳。
   * @returns {boolean} 是否已翻页（false 表示调用方需自己 render） */
  function advanceFromDate() {
    if (st.busy || st.view !== 'wizard') return false;
    if (stepId() !== 'date') return false;
    if (st.step >= steps().length - 1) return false;
    if (!validateStep('date').ok) return false;
    st.step += 1; st.anim = 'next'; render();
    return true;
  }

  backdrop.addEventListener('click', function (e) {
    // 命令条：文字被截断时，点一下弹出完整命令（再点一次收起）
    const codeEl = e.target.closest ? e.target.closest('.tw-previewbar code') : null;
    if (codeEl && codeEl.classList.contains('is-clipped') && st.preview && st.preview.display) {
      // 浮层跟着鼠标：有坐标就用光标位置；键盘触发（clientX/Y 为 0）才回退到命令条位置
      const r = codeEl.getBoundingClientRect();
      const usePointer = !!(e.clientX || e.clientY);
      openCmdPanel(usePointer ? e.clientX : r.left + 8, usePointer ? e.clientY : r.top, String(st.preview.display));
      return;
    }
    // 关窗只认右上角的 ✕：点遮罩 / 点空白一律不关（避免误点把正在填写或已经跑完的结果关掉）。
    const btn = e.target.closest('button, [data-tw-goto]');
    if (!btn) return;
    if (btn.hasAttribute('data-tw-close')) { if (!st.busy) closeWizard(); return; }
    if (btn.hasAttribute('data-tw-prev')) { if (!st.busy && st.step > 0) { st.step -= 1; st.anim = 'prev'; render(); } return; }
    if (btn.hasAttribute('data-tw-next')) {
      if (btn.disabled) return;
      if (st.step >= steps().length - 1) { runTask(); return; } // 最后一页：右箭头就是执行
      st.step += 1; st.anim = 'next'; render();
      return;
    }
    if (btn.hasAttribute('data-tw-goto')) {
      if (st.busy) return;
      const i = parseInt(btn.getAttribute('data-tw-goto'), 10);
      if (Number.isFinite(i) && i >= 0 && i < steps().length && i <= st.step) {
        st.anim = i < st.step ? 'prev' : 'next';
        st.step = i; render();
      }
      return;
    }
    if (btn.hasAttribute('data-tw-type')) {
      const id = btn.getAttribute('data-tw-type');
      const same = id === st.typeId;
      // 换路线：步骤列表跟着换，所以回到第 2 步并把「已到达步序」重置；
      // 同一路线再点一次也要能进入下一步 —— 否则从后面的步骤退回第一张卡后就卡住了
      // （第一步没有左右箭头，只能靠点卡片前进）。
      if (!same) {
        st.typeId = id;
        st.reached = 1;
        // 额外参数是按类型给的：换路线就把上一轮的勾选清掉，避免带着不属于这个类型的参数
        st.options = {};
      }
      st.step = 1;
      st.anim = 'next';
      const ty = currentType();
      if (ty && ty.steps.indexOf('env') !== -1 && !st.env) st.env = (st.cfg.steps.env && st.cfg.steps.env.default) || '';
      render();
      return;
    }
    // 环境：选中即滑到下一步（与第一步「点卡片就进入」同一套手感），当帧就切，不插延迟动画
    if (btn.hasAttribute('data-tw-env')) {
      st.env = btn.getAttribute('data-tw-env');
      if (st.step < steps().length - 1) { st.step += 1; st.anim = 'next'; }
      render();
      return;
    }
    // 快捷日期（昨天 / 今天 / 前天）：选了就滑到下一步，与「环境」同一套手感
    if (btn.hasAttribute('data-tw-quickdate')) {
      st.date = shiftYmd(btn.getAttribute('data-tw-quickdate'));
      // 整页重绘（居中标题 / 卡片是一体的，只换卡片会把标题和副标题弄没了）
      if (!advanceFromDate()) render();
      return;
    }
    // 日期框右侧的日历按钮：打开浏览器原生日历（不支持 showPicker 时退回聚焦）
    if (btn.hasAttribute('data-tw-datepick')) {
      const input = document.getElementById('twDate');
      if (input) {
        if (typeof input.showPicker === 'function') { try { input.showPicker(); return; } catch (e) { /* 忽略 */ } }
        input.focus();
      }
      return;
    }
    if (btn.hasAttribute('data-tw-pickfile')) {
      const input = document.getElementById('twFile');
      if (input) input.click();
      return;
    }
    // file 类型的额外参数：点「选择文件…」打开它自己的隐藏 file input
    if (btn.hasAttribute('data-tw-optpick')) {
      const id = btn.getAttribute('data-tw-optpick');
      const input = bodyEl.querySelector('[data-tw-optfile="' + id + '"]');
      if (input) input.click();
      return;
    }
    // 验证项目的选项卡：只换「用哪个参数名」，各选项卡的输入内容各自保留
    if (btn.hasAttribute('data-tw-projtab')) {
      const flag = btn.getAttribute('data-tw-projtab');
      if (flag === st.projTab) return;
      st.projTab = flag;
      st.projectsText = projText();
      // 参数名变了 → render 里会立刻重新拉预览（不用再补一次请求）
      render();
      return;
    }
    if (btn.hasAttribute('data-tw-copycmd')) { copyText(st.preview ? st.preview.display : ''); return; }
    if (btn.hasAttribute('data-tw-copyid')) { copyText(st.task ? st.task.id : ''); return; }
    if (btn.hasAttribute('data-tw-copyterm')) { copyText(stripAnsi(st.outputForCopy())); return; }
    if (btn.hasAttribute('data-tw-dl')) { downloadLog(); return; }
    if (btn.hasAttribute('data-tw-stop')) { stopTask(); return; }
    if (btn.hasAttribute('data-tw-refresh')) { if (onRefresh) onRefresh(); return; }
    if (btn.hasAttribute('data-tw-newrun')) { resetToWizard(); return; }
    if (btn.hasAttribute('data-tw-restart')) { restartWizard(); return; }
  });

  backdrop.addEventListener('input', function (e) {
    if (st.busy) return;
    const el = e.target;
    if (el.id === 'twFilePath') { st.filePath = el.value; syncFoot(); requestPreview(); return; }
    // file 类型的额外参数：手改路径
    if (el.hasAttribute && el.hasAttribute('data-tw-optpath')) {
      const id = el.getAttribute('data-tw-optpath');
      if (!findOpt(id)) return;
      st.options[id] = el.value;
      syncOptCode(id);
      syncFoot();
      requestPreview();
      return;
    }
    if (el.id === 'twProjects') { setProjText(el.value); st.fileName = ''; updateProjectCount(); syncFoot(); requestPreview(); return; }
    // date / input / text 类型的额外参数：日期框或文本框，值原样保存（格式由服务端按类型校验）
    if (el.hasAttribute && el.hasAttribute('data-tw-optfree')) {
      const id = el.getAttribute('data-tw-optfree');
      if (!findOpt(id)) return;
      if (el.type === 'date') clampDateInput(el);
      st.options[id] = el.value;
      syncOptCode(id);
      syncFoot();
      requestPreview();
      return;
    }
    if (el.id === 'twName') { st.meta.name = el.value; syncFoot(); requestPreview(); return; }
    if (el.id === 'twDesc') { st.meta.desc = el.value; syncFoot(); requestPreview(); return; }
    if (el.id === 'twTags') { st.meta.tags = el.value; syncFoot(); requestPreview(); return; }
    if (el.id === 'twDate') {
      // 年敲成 6 位（202612-12-13）时先拉回来
      clampDateInput(el);
      // 段还没填完时 value 是空串（浏览器行为）：此时不要清空大号日期，否则边打字边闪
      if (!el.value) return;
      st.date = el.value;
      const big = document.getElementById('twBigDate');
      if (big) big.textContent = st.date;
      // 快捷按钮的选中态跟着变
      Array.prototype.forEach.call(bodyEl.querySelectorAll('[data-tw-quickdate]'), function (b) {
        b.classList.toggle('on', shiftYmd(b.getAttribute('data-tw-quickdate')) === st.date);
      });
      syncFoot();
      return;
    }
  });

  // 日期框里一旦用键盘（数字 / 退格 / 方向键）改过值，就标记为「手动输入」，
  // 让 change 不翻页（浏览器的日期框填完月份就成合法日期了）。
  backdrop.addEventListener('keydown', function (e) {
    if (e.target && e.target.id === 'twDate') dateTyping = true;
  });

  // 日期框失焦：手动输入完成后才滑到下一步。
  // 若焦点落到「自己会改日期 / 自己会翻页」的控件上，交给那颗按钮自己处理，
  // 否则会抢在它前面用旧值翻页。
  backdrop.addEventListener('focusout', function (e) {
    if (st.busy || st.view !== 'wizard') return;
    const el = e.target;
    if (!el || el.id !== 'twDate') return;
    // 已经翻页 / 旧输入框已被重绘移除：浏览器此时也会补一发 focusout，
    // 别拿那个残留的旧值去覆盖 st.date（否则刚点快捷胶囊选的日期会被冲掉）。
    if (stepId() !== 'date' || !backdrop.contains(el)) return;
    dateTyping = false;
    st.date = el.value;
    const to = e.relatedTarget;
    // 焦点落到「自己会改日期 / 自己会翻页」的控件上时别抢跑（快捷胶囊、箭头、步骤点、日历图标、关闭）：
    // 交给那颗按钮的 click 处理，否则会拿旧日期先跳走。
    if (to && backdrop.contains(to) && to.closest && to.closest('[data-tw-quickdate],[data-tw-next],[data-tw-prev],[data-tw-goto],[data-tw-datepick],[data-tw-close]')) { syncFoot(); return; }
    if (!advanceFromDate()) syncFoot();
  });

  backdrop.addEventListener('change', function (e) {
    if (st.busy) return;
    const el = e.target;
    // 日期：日历里选完直接滑到下一步；键盘敲出来的值先只落值，等失焦再走（见 focusout）
    if (el.id === 'twDate') {
      clampDateInput(el);
      st.date = el.value;
      const byTyping = dateTyping;
      dateTyping = false;
      // 手动输入（含退格 / 方向键）：change 会在填完月份时就触发，此时翻页就输不完完整日期
      if (byTyping) { syncFoot(); return; }
      // 没定下来（清空 / 填了一半）时不整页重绘，否则输入框会丢焦点，只同步提示
      if (!advanceFromDate()) syncFoot();
      return;
    }
    if (el.id === 'twAck') { st.acknowledged = !!el.checked; syncFoot(); }
    // 额外参数：勾选 / 取消勾选 → 按类型初始化值并展开子面板
    if (el.hasAttribute && el.hasAttribute('data-tw-opt')) {
      const id = el.getAttribute('data-tw-opt');
      const o = findOpt(id);
      if (!o) return;
      if (el.checked) st.options[id] = optInitValue(o);
      else delete st.options[id];
      // 子面板要跟着出现 / 消失，整页重绘最省事（这一页没有需要保留焦点的文本框）
      render();
      syncFoot();
      return;
    }
    // list 类型：勾选候选值 → 就地刷新右侧的参数预览（不重绘，避免丢焦点）
    if (el.hasAttribute && el.hasAttribute('data-tw-optval')) {
      const id = el.getAttribute('data-tw-optval');
      if (!findOpt(id)) return;
      const cur = Array.isArray(st.options[id]) ? st.options[id].slice() : [];
      const at = cur.indexOf(el.value);
      if (el.checked && at === -1) cur.push(el.value);
      if (!el.checked && at !== -1) cur.splice(at, 1);
      st.options[id] = cur;
      const box = el.closest('.tw-subopt');
      if (box) box.classList.toggle('on', !!el.checked);
      syncOptCode(id);
      syncFoot();
      requestPreview(0);
      return;
    }
    // file 类型：选完文件先把文件名填进路径框（相对路径，可手改）
    if (el.hasAttribute && el.hasAttribute('data-tw-optfile') && el.files && el.files[0]) {
      const id = el.getAttribute('data-tw-optfile');
      if (!findOpt(id)) return;
      st.options[id] = el.files[0].name;
      const ip = bodyEl.querySelector('[data-tw-optpath="' + id + '"]');
      if (ip) ip.value = st.options[id];
      syncOptCode(id);
      syncFoot();
      requestPreview(0);
      return;
    }
    if (el.id === 'twFile' && el.files && el.files[0]) {
      const file = el.files[0];
      st.fileName = file.name;
      // 配了「单独绑定参数」时，路径框先填文件名（相对路径，可手改）；
      // 没路径框（expandContent）也要记下文件名 —— 服务端靠 projectsFile 是否存在判断「选了文件」
      const fileCfg = projFileCfg();
      if (fileCfg.flag) {
        st.filePath = file.name;
        const ip = document.getElementById('twFilePath');
        if (ip) ip.value = st.filePath;
      }
      if (file.text) {
        file.text().then(function (text) {
          setProjText(String(text || '').replace(/\r\n?/g, '\n'));
          const ta = document.getElementById('twProjects');
          if (ta) ta.value = st.projectsText;
          const meta = bodyEl.querySelector('.tw-file');
          if (meta) meta.textContent = st.fileName;
          updateProjectCount();
          syncFoot();
          requestPreview(0);
        });
      } else {
        requestPreview(0);
      }
    }
  });

  function updateProjectCount() {
    const parsed = splitIds(st.projectsText);
    // 大号计数（卡片主体）与说明文字一起刷新
    const big = document.getElementById('twProjBig');
    if (big) big.textContent = String(parsed.ids.length);
    const el = bodyEl.querySelector('.tw-count');
    if (el) {
      el.innerHTML = esc(t('taskProjectsCount').replace('{n}', String(parsed.ids.length))) +
        (parsed.duplicates ? '<span class="tw-dup">' + esc(t('taskProjectsDup').replace('{n}', String(parsed.duplicates))) + '</span>' : '');
    }
  }

  function copyText(text) {
    if (!text) return;
    const done = function () { flash(t('taskCopied')); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(done);
      return;
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      done();
    } catch (e) {}
  }

  function flash(msg) {
    const el = document.createElement('div');
    el.className = 'tw-toast';
    el.textContent = msg;
    backdrop.appendChild(el);
    setTimeout(function () { el.remove(); }, 1200);
  }

  function downloadLog() {
    if (!st.task) return;
    fetch('/api/task/log?id=' + encodeURIComponent(st.task.id))
      .then(function (r) { return r.text(); })
      .then(function (text) {
        const blob = new Blob([stripAnsi(text)], { type: 'text/plain;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = st.task.id + '.log';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
      })
      .catch(function () {});
  }

  function resetToWizard() {
    stopClock();
    closeEs();
    st.view = 'wizard';
    st.status = '';
    st.busy = false;
    st.result = null;
    st.task = null;
    st.step = Math.min(st.step, steps().length - 1);
    bodyEl.classList.remove('is-term');
    const drawer = backdrop.querySelector('.tw-drawer');
    if (drawer) drawer.classList.remove('is-term');
    backdrop.setAttribute('data-task-busy', '0');
    closeBtn.setAttribute('aria-disabled', 'false');
    render();
  }

  // 【新报告验证】：回到第一张卡（验证路径）并把这一轮的选择全清空 ——
  // 与「再执行一次」（留在本页、参数都还在）区分开。
  function restartWizard() {
    stopClock();
    closeEs();
    st.view = 'wizard';
    st.step = 0;
    st.reached = 0;
    st.anim = '';
    st.typeId = '';
    st.date = defaultDate();
    st.env = (st.cfg && st.cfg.steps && st.cfg.steps.env && st.cfg.steps.env.default) || '';
    st.projectsText = '';
    st.projTab = (st.cfg && st.cfg.steps && st.cfg.steps.projects && st.cfg.steps.projects.flag) || '--projects';
    st.projTexts = {};
    st.fileName = '';
    st.filePath = '';
    st.options = {};
    st.meta = { name: '', desc: '', tags: '' };
    st.acknowledged = false;
    st.status = '';
    st.busy = false;
    st.task = null;
    st.result = null;
    st.preview = null;
    st.previewError = '';
    st.previewSeq += 1;            // 丢弃还在飞的预览响应
    bodyEl.classList.remove('is-term');
    const drawer = backdrop.querySelector('.tw-drawer');
    if (drawer) drawer.classList.remove('is-term');
    backdrop.setAttribute('data-task-busy', '0');
    closeBtn.setAttribute('aria-disabled', 'false');
    render();
  }

  function closeWizard() {
    if (st.busy) return;
    stopClock();
    closeEs();
    closeCmdPanel();
    window.removeEventListener('resize', syncPreviewClip);
    document.removeEventListener('keydown', onBusyKey, true);
    document.removeEventListener('keydown', onNavKey);
    backdrop.remove();
  }

  /* ---------------- 启动 ---------------- */

  fetch('/api/task/config').then(function (r) { return r.json(); }).then(function (raw) {
    // 配置里的 label / desc / 提醒文案等可以是 "i18n:xxx"（指向 task-i18n.json），
    // 先按当前语言展开，后面所有渲染只用展开后的纯文本。
    const cfg = localizeTaskConfig(raw, t);
    st.cfg = cfg;
    // 日期时区：配置 steps.date.timeZone 优先，不写则固定香港时间
    DATE_TZ = (cfg && cfg.steps && cfg.steps.date && cfg.steps.date.timeZone) || DEFAULT_DATE_TZ;
    if (!cfg || cfg.ok === false || cfg.enabled === false) { fail(t('taskDisabled')); return; }
    if (cfg.configured === false) { fail(t('taskNotConfigured')); return; }
    // 环境默认不选：只有配置显式给了 default 才预选（不再回落到第一个值）。
    st.env = (cfg.steps.env && cfg.steps.env.default) || '';
    // 验证项目的选项卡：默认停在父项（= 父项 flag 指定的参数名）
    st.projTab = (cfg.steps.projects && cfg.steps.projects.flag) || '--projects';
    st.projTexts = {};
    st.date = defaultDate();
    render();
  }).catch(function (e) { fail(String((e && e.message) || e)); });

  function fail(msg) {
    setTypeBadge(false);
    if (navPrevEl) navPrevEl.hidden = true;
    if (navNextEl) navNextEl.hidden = true;
    if (previewBarEl) { previewBarEl.hidden = true; previewBarEl.innerHTML = ''; }
    bodyEl.innerHTML = '<div class="tw-fail"><div class="tw-fail-ico">!</div><div class="tw-fail-text">' + esc(msg) + '</div></div>';
    footEl.innerHTML = '';
    footEl.hidden = true;
  }

  // 供复制使用：拼出当前已产出的纯文本（不含 ANSI）
  st.outputForCopy = function () {
    const out = term.outEl ? term.outEl.textContent : '';
    const live = term.liveEl ? term.liveEl.textContent : '';
    return out + live;
  };

  return backdrop;
}
