// New Validation —— 验证任务向导（独立模块）
//
// 设计：
//   · 抽屉式（右侧滑入）逐步引导，可前进 / 后退；步骤与参数绑定关系全部来自
//     `task-config.json`（由服务端 /api/task/config 下发），前端不硬编码任何 CLI 参数；
//   · 执行时把抽屉切成「终端面板」，用 SSE 接收子进程输出（保留 ANSI 转义），
//     由 ./ansi.js 增量渲染成彩色 HTML；
//   · 执行期间整窗锁定：✕ / 背景点击 / ESC / Tab / 已握焦点的控件全部无效，
//     只留一个【停止】（配置限制之外唯一可用的操作）。
import { AnsiStream, stripAnsi } from './ansi.js';

const MAX_DOM_CHARS = 400000;
// 还没选任务类型时的最小步骤集（与「下载报告」一致），避免步骤条只显示 1 步
const BASE_TASK_STEPS = ['type', 'date', 'env'];

function pad2(n) { return String(n).padStart(2, '0'); }
function ymd(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function yesterday() { const d = new Date(); d.setDate(d.getDate() - 1); return ymd(d); }
function shiftYmd(offsetDays) { const d = new Date(); d.setDate(d.getDate() + Number(offsetDays || 0)); return ymd(d); }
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
    typeId: '',
    date: yesterday(),
    env: '',
    projectsText: '',
    fileName: '',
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
        '<span class="tw-sub" id="twSub"></span>' +
        '<button type="button" class="tw-close" data-tw-close aria-label="' + esc(t('closeLabel')) + '" title="' + esc(t('closeLabel')) + '">✕</button>' +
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
  const subEl = backdrop.querySelector('#twSub');
  const previewBarEl = backdrop.querySelector('#twPreviewBar');
  const navPrevEl = backdrop.querySelector('[data-tw-prev]');
  const navNextEl = backdrop.querySelector('[data-tw-next]');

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

  // 当前步骤的校验结果：{ ok, msg }
  function validateStep(id) {
    const cfg = st.cfg || { steps: {} };
    if (id === 'type') {
      if (!st.typeId) return { ok: false, msg: '' };
      return { ok: true, msg: '' };
    }
    if (id === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(st.date)) return { ok: false, msg: t('taskDateInvalid') };
      return { ok: true, msg: '' };
    }
    if (id === 'env') {
      const values = (cfg.steps.env && cfg.steps.env.values) || [];
      return values.some(function (v) { return v.id === st.env; }) ? { ok: true, msg: '' } : { ok: false, msg: t('taskEnvRequired') };
    }
    if (id === 'projects') {
      const parsed = splitIds(st.projectsText);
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
      return { ok: st.acknowledged || !warningsOf(st.typeId).length, msg: t('taskWarningsNeedAck') };
    }
    return { ok: true, msg: '' };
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

  function selection() {
    return {
      typeId: st.typeId,
      date: st.date,
      env: st.env,
      projects: splitIds(st.projectsText).ids,
      options: Object.keys(st.options).filter(function (k) { return st.options[k]; }),
      meta: { name: st.meta.name, desc: st.meta.desc, tags: st.meta.tags },
      acknowledged: st.acknowledged,
    };
  }

  // 每一页的「大标题 + 一句话说明」：一屏只讲一件事
  function slideMeta(id) {
    const map = {
      type: { title: t('taskChooseType'), lead: t('taskLeadType') },
      date: { title: t('taskStepDate'), lead: t('taskDateHint') },
      env: { title: t('taskStepEnv'), lead: t('taskEnvHint') },
      projects: { title: t('taskProjectsTitle'), lead: t('taskProjectsHint') },
      options: { title: t('taskStepOptions'), lead: t('taskOptionsHint') },
      meta: { title: t('taskStepMeta'), lead: t('taskMetaHint') },
      warnings: { title: t('taskStepWarnings'), lead: t('taskLeadWarnings') },
    };
    return map[id] || map.type;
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

  function typeStepHTML() {
    const list = types();
    if (!list.length) return '<div class="tw-empty">' + esc(t('taskNoTypes')) + '</div>';
    const GLYPH = { download: '↓', validate: '✓' };
    return '<div class="tw-choices">' + list.map(function (ty) {
        const on = ty.id === st.typeId ? ' on' : '';
        return '<button type="button" class="tw-choice' + on + '" data-tw-type="' + esc(ty.id) + '"' +
            (on ? ' aria-pressed="true"' : ' aria-pressed="false"') + '>' +
          '<span class="tw-choice-check" aria-hidden="true">✓</span>' +
          '<span class="tw-choice-ico" aria-hidden="true">' + (GLYPH[ty.id] || '›') + '</span>' +
          '<span class="tw-choice-name">' + esc(ty.label) + '</span>' +
          '<span class="tw-choice-sub">' + esc(t('taskTypeMeta').replace('{n}', String(ty.steps.length))) + '</span>' +
        '</button>';
      }).join('') + '</div>';
  }

  function dateStepHTML() {
    const quick = [[-1, t('taskDateYesterday')], [0, t('taskDateToday')], [-2, t('taskDateDayBefore')]];
    return '<div class="tw-datecard">' +
        '<div class="tw-bigvalue" id="twBigDate">' + esc(st.date) + '</div>' +
        '<div class="tw-quick">' + quick.map(function (q) {
          const on = st.date === shiftYmd(q[0]) ? ' on' : '';
          return '<button type="button" class="tw-chipbtn' + on + '" data-tw-quickdate="' + q[0] + '">' + esc(q[1]) + '</button>';
        }).join('') + '</div>' +
        '<label class="tw-field tw-field-narrow">' +
          '<span class="tw-label">' + esc(t('taskDateLabel')) + '</span>' +
          '<input type="date" class="tw-input" id="twDate" value="' + esc(st.date) + '">' +
        '</label>' +
      '</div>';
  }

  function envStepHTML() {
    const values = (st.cfg.steps.env && st.cfg.steps.env.values) || [];
    return '<div class="tw-choices">' + values.map(function (v) {
        const on = v.id === st.env ? ' on' : '';
        return '<button type="button" class="tw-choice' + on + '" data-tw-env="' + esc(v.id) + '"' +
            (on ? ' aria-pressed="true"' : ' aria-pressed="false"') + '>' +
          '<span class="tw-choice-check" aria-hidden="true">✓</span>' +
          '<span class="tw-choice-ico" aria-hidden="true">' + esc(v.id) + '</span>' +
          '<span class="tw-choice-name">' + esc(v.label) + '</span>' +
          (v.desc ? '<span class="tw-choice-sub">' + esc(v.desc) + '</span>' : '') +
        '</button>';
      }).join('') + '</div>';
  }

  function projectsStepHTML() {
    const parsed = splitIds(st.projectsText);
    const dup = parsed.duplicates ? '<span class="tw-dup">' + esc(t('taskProjectsDup').replace('{n}', String(parsed.duplicates))) + '</span>' : '';
    return '<textarea class="tw-textarea big" id="twProjects" rows="10" spellcheck="false" placeholder="' +
        esc(t('taskProjectsPlaceholder')) + '">' + esc(st.projectsText) + '</textarea>' +
      '<div class="tw-row">' +
        '<button type="button" class="tw-btn" data-tw-pickfile>' + esc(t('taskProjectsFile')) + '</button>' +
        '<span class="tw-file">' + esc(st.fileName || t('taskProjectsNoFile')) + '</span>' +
        '<span class="tw-spacer"></span>' +
        '<span class="tw-count">' + esc(t('taskProjectsCount').replace('{n}', String(parsed.ids.length))) + dup + '</span>' +
      '</div>' +
      '<input type="file" id="twFile" accept=".txt,.csv,text/plain" hidden>';
  }

  function optionsStepHTML() {
    const list = (st.cfg && st.cfg.extraOptions) || [];
    if (!list.length) return '<div class="tw-empty">' + esc(t('taskOptionsNone')) + '</div>';
    return '<div class="tw-opts">' + list.map(function (o) {
        const on = st.options[o.id] ? ' checked' : '';
        const argv = Array.isArray(o.args) ? o.args.join(' ') : '';
        return '<label class="tw-opt">' +
          '<input type="checkbox" data-tw-opt="' + esc(o.id) + '"' + on + '>' +
          '<span class="tw-opt-label">' + esc(o.label) + '</span>' +
          '<code class="tw-opt-args">' + esc(argv) + '</code>' +
        '</label>';
      }).join('') + '</div>';
  }

  function metaStepHTML() {
    const m = (st.cfg.steps.meta || {});
    return '<label class="tw-field"><span class="tw-label">' + esc(t('taskMetaName')) + (m.name ? ' <code>' + esc(m.name.flag) + '</code>' : '') + '</span>' +
        '<input type="text" class="tw-input" id="twName" maxlength="' + ((m.name && m.name.maxLength) || 120) + '" value="' + esc(st.meta.name) + '" placeholder="' + esc(t('taskMetaNamePh')) + '"></label>' +
      '<label class="tw-field"><span class="tw-label">' + esc(t('taskMetaDesc')) + (m.desc ? ' <code>' + esc(m.desc.flag) + '</code>' : '') + '</span>' +
        '<textarea class="tw-textarea" id="twDesc" rows="3" placeholder="' + esc(t('taskMetaDescPh')) + '">' + esc(st.meta.desc) + '</textarea></label>' +
      '<label class="tw-field"><span class="tw-label">' + esc(t('taskMetaTags')) + (m.tags ? ' <code>' + esc(m.tags.flag) + '</code>' : '') + '</span>' +
        '<input type="text" class="tw-input" id="twTags" value="' + esc(st.meta.tags) + '" placeholder="' + esc(t('taskMetaTagsPh')) + '"></label>';
  }

  function warningsStepHTML() {
    const list = warningsOf(st.typeId);
    const box = list.length
      ? '<ul class="tw-warns">' + list.map(function (w) {
        return '<li class="tw-warn ' + (w.level === 'warn' ? 'is-warn' : 'is-info') + '">' +
          '<span class="tw-warn-ico">' + (w.level === 'warn' ? '!' : 'i') + '</span>' +
          '<span class="tw-warn-text">' + esc(w.text) + '</span>' +
        '</li>';
      }).join('') + '</ul>' +
      '<label class="tw-ack"><input type="checkbox" id="twAck"' + (st.acknowledged ? ' checked' : '') + '> ' + esc(t('taskWarningsAck')) + '</label>'
      : '<div class="tw-empty">' + esc(t('taskWarningsNone')) + '</div>';
    return box;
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
    return '<div class="tw-dots">' + dotsHTML() + '</div>' +
      summaryHTML() +
      '<div class="tw-err" id="twErr">' + (v.ok ? '' : esc(v.msg)) + '</div>' +
      (last
        ? '<div class="tw-actions"><button type="button" class="tw-btn primary" data-tw-run' + (allValid() ? '' : ' disabled') + '>' + esc(t('taskRun')) + '</button></div>'
        : '') +
    '</div>';
  }

  // 底部「已选摘要」：像 PPT 的页脚，把当前配置压缩成几个胶囊（没有选完就不显）
  function summaryHTML() {
    const ty = currentType();
    if (!ty) return '';
    const chips = [ty.label];
    if (st.date) chips.push(st.date);
    if (st.env) chips.push(st.env);
    const n = splitIds(st.projectsText).ids.length;
    if (n) chips.push(t('taskProjectsCount').replace('{n}', String(n)));
    return '<div class="tw-chips" aria-hidden="true">' +
      chips.map(function (c) { return '<span class="tw-chip">' + esc(c) + '</span>'; }).join('') +
    '</div>';
  }

  // 三步「选一个」的步骤（类型 / 日期 / 环境）用「左说明 + 右大卡片」的分栏布局，
  // 其余步骤仍是上方大标题 + 内容的单栏结构。
  const PICK_STEPS = ['type', 'date', 'env'];
  const PICK_ART = {
    type: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.2 20.6 7.6 12 12 3.4 7.6 12 3.2Z"/><path d="M3.4 12.2 12 16.6l8.6-4.4"/><path d="M3.4 16.6 12 21l8.6-4.4"/></svg>',
    date: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2.6"/><path d="M3.5 9.8h17"/><path d="M8.2 3v4"/><path d="M15.8 3v4"/><path d="M7.6 13.4h2.2M13.8 13.4h2.6M7.6 16.8h2.2"/></svg>',
    env: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.4" width="17" height="6.2" rx="2"/><rect x="3.5" y="13.4" width="17" height="6.2" rx="2"/><path d="M7.2 7.5h.01M7.2 16.5h.01M11 7.5h5.8M11 16.5h5.8"/></svg>',
  };

  function render() {
    if (st.view === 'term') { renderTerm(); return; }
    const id = stepId();
    const meta = slideMeta(id);
    const ty = currentType();
    subEl.textContent = ty ? ty.label : '';
    const pick = PICK_STEPS.indexOf(id) !== -1;
    // 卡片区高度按列数分档（2 张可以更高更方；3 张要给宽度留余地）
    const pickN = id === 'type' ? types().length
      : id === 'env' ? ((st.cfg.steps.env && st.cfg.steps.env.values) || []).length
      : 1;
    const inner = pick
      ? '<div class="tw-pick is-' + Math.min(Math.max(pickN, 1), 3) + '">' +
          '<div class="tw-pick-side">' +
            '<span class="tw-pick-art" aria-hidden="true">' + (PICK_ART[id] || '') + '</span>' +
            '<h2 class="tw-pick-title">' + esc(meta.title) + '</h2>' +
            '<p class="tw-pick-desc">' + esc(meta.lead) + '</p>' +
          '</div>' +
          '<div class="tw-pick-body">' + stepBodyHTML() + '</div>' +
        '</div>'
      : '<h2 class="tw-headline">' + esc(meta.title) + '</h2>' +
        '<p class="tw-lead">' + esc(meta.lead) + '</p>' +
        stepBodyHTML();
    bodyEl.innerHTML = '<div class="tw-slide' + (pick ? ' is-pick' : '') + '" data-anim="' + (st.anim || 'none') + '" data-n="' + String(st.step + 1).padStart(2, '0') + '">' +
        inner +
      '</div>';
    bodyEl.classList.toggle('is-pick', pick);
    footEl.innerHTML = footHTML();
    backdrop.setAttribute('data-task-busy', '0');
    st.anim = '';
    renderPreviewBar();
    requestPreview();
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
        '<button type="button" class="tw-mini" data-tw-copycmd>' + esc(t('taskCopy')) + '</button>';
    }
    previewBarEl.innerHTML = '<span class="tw-prevbar-k">' + esc(t('taskPreviewTitle')) + '</span>' + body;
  }

  /* ---------------- 命令预览（防抖） ---------------- */

  let previewTimer = 0;
  function requestPreview() {
    // 选完任务类型（即从第 2 步起）就一直拉，不再限定最后一步
    if (!st.typeId || stepId() === 'type') { st.preview = null; st.previewError = ''; return; }
    clearTimeout(previewTimer);
    previewTimer = setTimeout(function () {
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
    }, 200);
  }

  // 箭头 / 主按钮的可用性（箭头兼当「执行」：最后一页的右箭头就是运行）
  function syncFoot() {
    const v = validateStep(stepId());
    const err = document.getElementById('twErr');
    if (err) err.textContent = v.ok ? '' : v.msg;
    const last = st.step >= steps().length - 1;
    const canRun = allValid() && !!st.preview && !st.previewError;
    if (navPrevEl) { navPrevEl.hidden = st.step === 0 || st.busy; navPrevEl.disabled = st.step === 0; }
    if (navNextEl) {
      navNextEl.innerHTML = last ? '▶' : '›';
      navNextEl.title = last ? t('taskRun') : t('taskNext');
      navNextEl.classList.toggle('is-run', last);
      navNextEl.disabled = last ? !canRun : !v.ok;
    }
    const run = footEl.querySelector('[data-tw-run]');
    if (run) {
      run.disabled = !canRun;
      run.title = st.previewError ? t('taskPreviewFail').replace('{msg}', st.previewError) : '';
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
    if (st.status === 'cancelled') return '<span class="tw-badge warn">' + esc(t('taskStatusCancelled')) + '</span>';
    return '<span class="tw-badge run"><i class="tw-dot"></i>' + esc(t('taskRunning')) + ' <b id="twElapsed">0.0s</b></span>';
  }

  // 左侧信息栏：状态 + 任务 id + 本次参数 + 命令 + 结果操作
  // 结构：顶部「状态胶囊 + id(可复制)」→ 参数定义表 → 命令代码块 → 底部吸底的两列按钮
  function sideHTML() {
    const ty = currentType();
    const rows = [];
    if (ty) rows.push([t('taskStepType'), ty.label]);
    if (st.date) rows.push([t('taskDateLabel'), st.date]);
    if (st.env) rows.push([t('taskStepEnv'), st.env]);
    const n = splitIds(st.projectsText).ids.length;
    if (n) rows.push([t('taskProjectsTitle'), t('taskProjectsCount').replace('{n}', String(n))]);
    const opts = Object.keys(st.options).filter(function (k) { return st.options[k]; });
    if (opts.length) rows.push([t('taskStepOptions'), opts.join(', ')]);
    const id = st.task ? st.task.id : '';
    return '<div class="tw-side-top">' +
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
      (st.preview && st.preview.display
        ? '<div class="tw-side-block">' +
            '<div class="tw-side-k">' + esc(t('taskPreviewTitle')) + '</div>' +
            '<pre class="tw-side-cmd">' + esc(st.preview.display) + '</pre>' +
          '</div>'
        : '') +
      '<div class="tw-side-acts">' +
        '<button type="button" class="tw-side-btn" data-tw-copyterm>' + esc(t('taskCopy')) + '</button>' +
        '<button type="button" class="tw-side-btn" data-tw-dl>' + esc(t('taskDownload')) + '</button>' +
        (onRefresh && st.status !== '' ? '<button type="button" class="tw-side-btn" data-tw-refresh>' + esc(t('taskRefresh')) + '</button>' : '') +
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
    subEl.textContent = st.typeId ? ((currentType() || {}).label || '') : '';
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
    footEl.innerHTML = '<div class="tw-actions tw-actions-end">' +
      (st.status === '' ? '' : '<button type="button" class="tw-btn" data-tw-newrun>' + esc(t('taskAgain')) + '</button>') +
      '<button type="button" class="tw-btn primary" data-tw-close>' + esc(t('taskClose')) + '</button>' +
    '</div>';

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

  function termFootHTML() {
    if (st.status === '') return '<span>' + esc(t('taskRunningHint')) + '</span>';
    const dur = st.result ? (st.result.durationMs / 1000).toFixed(1) + 's' : '-';
    const code = st.result && st.result.code != null ? String(st.result.code) : '-';
    return '<span>' + esc(t('taskDuration').replace('{s}', dur)) + '</span>' +
      '<span>' + esc(t('taskExitCode').replace('{code}', code)) + '</span>' +
      (st.result && st.result.truncated ? '<span class="tw-warnish">' + esc(t('taskTruncated')) + '</span>' : '') +
      '<span class="tw-spacer"></span>' +
      (onRefresh ? '<button type="button" class="tw-mini" data-tw-refresh>' + esc(t('taskRefresh')) + '</button>' : '');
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
        if (msg.task.status !== 'running') finishRun({ status: msg.task.status, code: msg.task.code, durationMs: msg.task.durationMs || 0, truncated: msg.task.truncated, signal: msg.task.signal });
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
    st.status = res.status === 'success' ? 'success' : (res.status === 'cancelled' ? 'cancelled' : 'failed');
    st.result = res;
    closeEs();
    backdrop.setAttribute('data-task-busy', '0');
    closeBtn.setAttribute('aria-disabled', 'false');
    const head = bodyEl.querySelector('.tw-term-head');
    if (head) {
      const stateCls = st.status === 'success' ? 'ok' : (st.status === 'cancelled' ? 'warn' : 'bad');
      const stateTxt = st.status === 'success' ? t('taskStatusSuccess') : (st.status === 'cancelled' ? t('taskStatusCancelled') : t('taskStatusFailed'));
      const glyph = st.status === 'success' ? '✓' : (st.status === 'cancelled' ? '■' : '!');
      head.innerHTML =
        '<span class="tw-term-dots" aria-hidden="true"><i></i><i></i><i></i></span>' +
        '<span class="tw-term-title">' + esc(t('taskTermTitle')) + '</span>' +
        '<span class="tw-term-state ' + stateCls + '">' + glyph + ' ' + esc(stateTxt) + '</span>' +
        '<span class="tw-spacer"></span>';
    }
    // 侧栏同步：状态徽标与「刷新数据」按钮只在这里出现
    const side = document.getElementById('twRunSide');
    if (side) side.innerHTML = sideHTML();
    const foot = document.getElementById('twTermFoot');
    if (foot) foot.innerHTML = termFootHTML();
    footEl.innerHTML = '<div class="tw-actions tw-actions-end">' +
      '<button type="button" class="tw-btn" data-tw-newrun>' + esc(t('taskAgain')) + '</button>' +
      '<button type="button" class="tw-btn primary" data-tw-close>' + esc(t('taskClose')) + '</button>' +
    '</div>';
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

  // 幻灯片式翻页：← / → （以及 PageUp / PageDown）切换上一步 / 下一步
  const onNavKey = function (e) {
    if (!document.body.contains(backdrop)) { document.removeEventListener('keydown', onNavKey); return; }
    if (st.busy || st.view === 'term') return;
    const el = e.target;
    const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
    if (typing) return; // 输入框里 ←/→ 要留给光标
    if (e.metaKey || e.ctrlKey || e.altKey) return;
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

  backdrop.addEventListener('click', function (e) {
    if (e.target === backdrop) { if (!st.busy) closeWizard(); return; }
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
    if (btn.hasAttribute('data-tw-run')) { if (!btn.disabled) runTask(); return; }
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
      if (id === st.typeId) return;
      st.typeId = id;
      st.step = 1; // 类型变了，步骤列表也跟着变，回到第 2 步
      st.anim = 'next';
      const ty = currentType();
      if (ty && ty.steps.indexOf('env') !== -1 && !st.env) st.env = (st.cfg.steps.env && st.cfg.steps.env.default) || '';
      render();
      return;
    }
    if (btn.hasAttribute('data-tw-env')) {
      st.env = btn.getAttribute('data-tw-env');
      bodyEl.innerHTML = envStepHTML();
      syncFoot();
      return;
    }
    if (btn.hasAttribute('data-tw-quickdate')) {
      st.date = shiftYmd(btn.getAttribute('data-tw-quickdate'));
      bodyEl.innerHTML = dateStepHTML();
      syncFoot();
      return;
    }
    if (btn.hasAttribute('data-tw-pickfile')) {
      const input = document.getElementById('twFile');
      if (input) input.click();
      return;
    }
    if (btn.hasAttribute('data-tw-copycmd')) { copyText(st.preview ? st.preview.display : ''); return; }
    if (btn.hasAttribute('data-tw-copyid')) { copyText(st.task ? st.task.id : ''); return; }
    if (btn.hasAttribute('data-tw-copyterm')) { copyText(stripAnsi(st.outputForCopy())); return; }
    if (btn.hasAttribute('data-tw-dl')) { downloadLog(); return; }
    if (btn.hasAttribute('data-tw-stop')) { stopTask(); return; }
    if (btn.hasAttribute('data-tw-refresh')) { if (onRefresh) onRefresh(); return; }
    if (btn.hasAttribute('data-tw-newrun')) { resetToWizard(); return; }
  });

  backdrop.addEventListener('input', function (e) {
    if (st.busy) return;
    const el = e.target;
    if (el.id === 'twProjects') { st.projectsText = el.value; st.fileName = ''; updateProjectCount(); syncFoot(); return; }
    if (el.id === 'twName') { st.meta.name = el.value; syncFoot(); return; }
    if (el.id === 'twDesc') { st.meta.desc = el.value; syncFoot(); return; }
    if (el.id === 'twTags') { st.meta.tags = el.value; syncFoot(); return; }
    if (el.id === 'twDate') {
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

  backdrop.addEventListener('change', function (e) {
    if (st.busy) return;
    const el = e.target;
    if (el.id === 'twAck') { st.acknowledged = !!el.checked; syncFoot(); }
    if (el.hasAttribute && el.hasAttribute('data-tw-opt')) {
      st.options[el.getAttribute('data-tw-opt')] = !!el.checked;
      syncFoot();
      requestPreview();
    }
    if (el.id === 'twFile' && el.files && el.files[0]) {
      const file = el.files[0];
      st.fileName = file.name;
      if (file.text) {
        file.text().then(function (text) {
          st.projectsText = String(text || '').replace(/\r\n?/g, '\n');
          const ta = document.getElementById('twProjects');
          if (ta) ta.value = st.projectsText;
          const box = footEl.querySelector('.tw-actions');
          const meta = bodyEl.querySelector('.tw-file');
          if (meta) meta.textContent = st.fileName;
          updateProjectCount();
          syncFoot();
          if (box) box.classList.add('bump');
          setTimeout(function () { if (box) box.classList.remove('bump'); }, 240);
        });
      }
    }
  });

  function updateProjectCount() {
    const parsed = splitIds(st.projectsText);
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
    render();
  }

  function closeWizard() {
    if (st.busy) return;
    stopClock();
    closeEs();
    document.removeEventListener('keydown', onBusyKey, true);
    document.removeEventListener('keydown', onNavKey);
    backdrop.remove();
  }

  /* ---------------- 启动 ---------------- */

  fetch('/api/task/config').then(function (r) { return r.json(); }).then(function (cfg) {
    st.cfg = cfg;
    if (!cfg || cfg.ok === false || cfg.enabled === false) { fail(t('taskDisabled')); return; }
    if (cfg.configured === false) { fail(t('taskNotConfigured')); return; }
    st.env = (cfg.steps.env && cfg.steps.env.default) || ((cfg.steps.env && cfg.steps.env.values[0]) || {}).id || '';
    if (cfg.steps.date && Number.isFinite(cfg.steps.date.defaultOffsetDays)) {
      const d = new Date();
      d.setDate(d.getDate() + cfg.steps.date.defaultOffsetDays);
      st.date = ymd(d);
    }
    render();
  }).catch(function (e) { fail(String((e && e.message) || e)); });

  function fail(msg) {
    subEl.textContent = '';
    if (navPrevEl) navPrevEl.hidden = true;
    if (navNextEl) navNextEl.hidden = true;
    if (previewBarEl) { previewBarEl.hidden = true; previewBarEl.innerHTML = ''; }
    bodyEl.innerHTML = '<div class="tw-fail"><div class="tw-fail-ico">!</div><div class="tw-fail-text">' + esc(msg) + '</div></div>';
    footEl.innerHTML = '<div class="tw-actions tw-actions-end"><button type="button" class="tw-btn primary" data-tw-close>' + esc(t('taskClose')) + '</button></div>';
  }

  // 供复制使用：拼出当前已产出的纯文本（不含 ANSI）
  st.outputForCopy = function () {
    const out = term.outEl ? term.outEl.textContent : '';
    const live = term.liveEl ? term.liveEl.textContent : '';
    return out + live;
  };

  return backdrop;
}
