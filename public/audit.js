// 审查：#/audit（侧栏“审查”）、#/audit/<域名>（一个站）、#/audit?item=<项>（一项在各站）、#/audit?view=items（清单和建议）。
// 数据和规则在 src/audit.mjs：每个站照一张清单逐项核对，看得到的自动打勾，看不到的人来勾；
// 没过的一键建任务卡，好几个站都没过的一键每个站建一张。GET 只读存好的结果，点“重新审查”才去线上核对。

const AU = { raw: null, seq: 0 };
const AU_MARK = {
  pass: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.3 8.3 2.4 2.4 5-5.4"/></svg>',
  fail: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5 5 6 6M11 5l-6 6"/></svg>',
  warn: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 4.5v4.2M8 11.3v.2"/></svg>',
  manual: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.6"/></svg>',
  wait: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 4.8V8l2.2 1.4"/></svg>',
  blocked: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 8h6"/></svg>',
  skip: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 8h6"/></svg>',
  error: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.3 6.2a1.8 1.8 0 1 1 2.4 1.7c-.5.2-.7.6-.7 1.1v.3M8 11.4v.1"/></svg>',
};
const AU_CN = { pass: '过了', fail: '没过', warn: '要看看', wait: '在等', manual: '要人看', blocked: '等前一项', skip: '不适用', error: '查不了' };
const AU_WHO = { agent: 'agent 能做', human: '只有你能做', either: '谁都行' };
const auBusy = () => Boolean(document.activeElement?.matches?.('#view .au input, #view .au textarea, #view .au select') || $('#view .au-offform:not([hidden])'));
const auWhen = (iso) => (iso ? `${Number(iso.slice(5, 7))}月${Number(iso.slice(8, 10))}日 ${iso.slice(11, 16)}` : '');
const auDot = (s, title = '') => `<span class="au-dot ${esc(s || 'none')}"${title ? ` title="${esc(title)}"` : ''}>${AU_MARK[s] || ''}</span>`;
const auChip = (s) => `<span class="au-chip ${esc(s)}">${AU_MARK[s] || ''}${esc(AU_CN[s] || s)}</span>`;

function auRoute() {
  const r = parseRoute();
  return { domain: r.arg || null, item: r.q.get('item'), view: r.q.get('view') };
}

async function renderAudit({ refresh = false } = {}) {
  const r = auRoute();
  state.route = { name: 'audit', arg: r.domain || undefined };
  setTab('audit');
  if (r.domain) return auSite(r.domain, { refresh });
  if (r.item) return auItem(r.item, { refresh });
  if (r.view === 'items') return auItems({ refresh });
  return auBoard({ refresh });
}

/** 别处（实时推送、任务卡改了）让这一页刷新：有表单在填就先不动 */
function auOnEvent() {
  if (state.route?.name !== 'audit' || auBusy()) return;
  renderAudit({ refresh: true }).catch(() => {});
}

function auPaint(html, refresh) {
  const y = window.scrollY;
  view.innerHTML = `<div class="au">${html}</div>`;
  if (refresh) window.scrollTo(0, y);
}
const auSame = (key, data) => {
  const raw = `${key}|${JSON.stringify(data)}`;
  if (raw === AU.raw && $('#view .au')) return true;
  AU.raw = raw;
  return false;
};

// ---------- 主页 ----------

async function auBoard({ refresh }) {
  const seq = ++AU.seq;
  if (!refresh && !$('#view .au-board')) auPaint('<div class="page-head"><div class="ph-title"><h1>审查</h1></div><p class="lede">正在读上次的审查结果…</p></div>');
  const b = await api('/api/audit');
  if (seq !== AU.seq || state.route?.name !== 'audit' || state.route.arg) return;
  if (refresh && auSame('board', b)) return;
  AU.raw = `board|${JSON.stringify(b)}`;
  auPaint(auBoardHtml(b), refresh);
}

function auRunBtn(running, label = '全部重新审查') {
  if (running) return `<button class="btn small" disabled>正在审查 ${running.done}/${running.total}</button>`;
  return `<button class="btn small" data-au="run-all" title="所有在运营的站都去线上核对一遍（只 GET，不改东西）；服务开着时每天会自动跑一次">${label}</button>`;
}

// 主页回答一件事：哪些站缺什么、谁去修。三种看法：按事（同一个毛病一起修，默认）、按站、大表（站 × 项）
const AU_VIEWS = [['item', '按事看'], ['site', '按站看'], ['mx', '大表']];
const AU_VIEW_KEY = 'jot.auditView';
function auView() {
  try {
    const v = localStorage.getItem(AU_VIEW_KEY);
    return AU_VIEWS.some(([k]) => k === v) ? v : 'item';
  } catch {
    return 'item';
  }
}
const AU_FOOT = `<p>每个站照一张清单逐项核对：能不能打开、法务页和邮箱对不对、收录和统计接没接、标题有没有乱改。看得到的自动打勾，看不到的你来勾。</p>
  <p>“没过”是查出来有毛病，要修；“要看看”是没接上或者数字不对劲，不一定是错；“要你核对”是机器看不出来的，你看过了去那个站勾上。标着“新”的是这两周才冒出来的。</p>
  <p>“每个站建一张卡”：没过的每个站各建一张任务卡，复查过了卡会自动关。“全部重新审查”只读线上页面、不改东西；服务开着时每天会自动跑一次。</p>`;

const auSiteHref = (domain, key) => `#/audit/${encodeURIComponent(domain)}${key ? `?at=${encodeURIComponent(key)}` : ''}`;
const auItemHref = (key) => `#/audit?item=${encodeURIComponent(key)}`;

/** 一项卡在哪几个站：站名排开，新冒出来的标“新”，已经建了任务的指上去看编号；多的收起来 */
function auSites(list, key, b, { show = 16 } = {}) {
  const cell = (d) => b.sites.find((s) => s.domain === d)?.cells[key] || {};
  const fresh = new Set(b.broke.filter((h) => h.key === key).map((h) => h.domain));
  const sorted = [...list].sort((x, y) => fresh.has(y) - fresh.has(x));
  const chip = (d) => {
    const c = cell(d);
    const tip = [c.task && `任务 ${c.task}${c.mismatch ? '，标了做完但复查还没过' : ''}`, fresh.has(d) && '这两周新冒出来的'].filter(Boolean).join('；');
    return `<a href="${auSiteHref(d, key)}"${tip ? ` title="${esc(tip)}"` : ''}>${esc(d)}${fresh.has(d) ? '<i class="au-new">新</i>' : ''}${c.task ? `<i class="au-has">${esc(c.task)}</i>` : ''}</a>`;
  };
  const left = sorted.length - show;
  return `<div class="au-c-sites">${sorted.slice(0, show).map(chip).join('')}${left > 0 ? `<a class="au-c-more" href="${auItemHref(key)}">还有 ${left} 个站</a>` : ''}</div>`;
}

// 要修的一件事：几个站、为什么、哪几个站、怎么做、建任务
function auFix(x, b) {
  const one = x.fail.length === 1 ? x.fail[0] : null;
  const oneTask = one && b.sites.find((s) => s.domain === one)?.cells[x.key]?.task;
  const act = x.goal
    ? `<button class="text-btn" data-au="goal" data-key="${esc(x.key)}" title="新没过的站也各建一张卡">新没过的也建卡</button>`
    : one ? (oneTask ? '' : `<button class="btn small" data-au="task" data-domain="${esc(one)}" data-key="${esc(x.key)}" title="建一张任务卡，完成标准是这一项复查过了">建任务</button>`)
      : `<button class="btn small" data-au="goal" data-key="${esc(x.key)}" title="没过的每个站各建一张任务卡，复查过了卡会自动关">每个站建一张卡</button>`;
  return `<article class="au-fix">
    <span class="au-fix-n"><b>${x.fail.length}</b>个站</span>
    <div class="au-fix-m">
      <h3><a href="${auItemHref(x.key)}">${esc(x.fix || x.title)}</a></h3>
      ${x.why ? `<p>${esc(x.why)}</p>` : ''}
      ${auSites(x.fail, x.key, b)}
      ${x.how ? `<details class="kb-fold"><summary>怎么做</summary><p>${esc(x.how)}</p></details>` : ''}
    </div>
    <div class="au-fix-a">${act}</div>
  </article>`;
}

// 不急的一件事：一行，点开看是哪几个站
const auLine = (x, list, b) => `<details class="au-line">
    <summary><span class="au-line-n"><b>${list.length}</b>个站</span><span class="au-line-t">${esc(x.fix || x.title)}</span></summary>
    <div class="au-line-b">${x.why ? `<p>${esc(x.why)}</p>` : ''}${auSites(list, x.key, b, { show: 60 })}<a class="text-btn" href="${auItemHref(x.key)}">看每个站的情况</a></div>
  </details>`;

function auByItem(b) {
  const bySize = (k) => b.items.filter((x) => x[k].length).sort((x, y) => y[k].length - x[k].length);
  const fails = bySize('fail');
  const group = (title, list) => (list.length
    ? `${kbSec({ title, sub: `${list.length} 件事，${list.reduce((a, x) => a + x.fail.length, 0)} 处` })}<div class="kb-list">${list.map((x) => auFix(x, b)).join('')}</div>` : '');
  const mine = fails.filter((x) => x.who === 'human');
  const agent = fails.filter((x) => x.who !== 'human');
  const lines = (title, k, sub) => {
    const list = bySize(k);
    return list.length ? `<section>${kbSec({ title, n: list.length, sub })}<div class="kb-list">${list.map((x) => auLine(x, x[k], b)).join('')}</div></section>` : '';
  };
  const rest = [lines('要看看', 'warn', '没接上或数字不对劲，不一定是错'), lines('要你核对', 'manual', '机器看不出来，看过了去那个站勾上')].filter(Boolean);
  return `${fails.length ? '' : '<div class="kb-list"><div class="kb-empty au-none">自动查的都过了，没有要修的。</div></div>'}
    ${group('只有你能做', mine)}
    ${group('可以交给 agent', agent)}
    ${rest.length ? `<div class="au-two">${rest.join('')}</div>` : ''}`;
}

// 按站看：一个站一行，没过的和要看看的直接写成字；都过了的站收成一行
function auBySite(b) {
  const name = new Map(b.items.map((x) => [x.key, x]));
  const keys = (s, st) => b.items.filter((x) => s.cells[x.key]?.s === st).map((x) => x.key);
  const tags = (s, st) => keys(s, st).map((k) => `<a class="${st}" href="${auSiteHref(s.domain, k)}" title="${esc(`${name.get(k).title}：${AU_CN[st]}`)}">${esc(name.get(k).fix || name.get(k).title)}</a>`).join('') || '<span class="au-nil">没有</span>';
  const bad = b.sites.filter((s) => s.counts.fail).sort((x, y) => y.counts.fail - x.counts.fail || y.counts.warn - x.counts.warn || x.domain.localeCompare(y.domain));
  const soft = b.sites.filter((s) => !s.counts.fail && s.counts.warn).sort((x, y) => y.counts.warn - x.counts.warn || x.domain.localeCompare(y.domain));
  const clean = b.sites.filter((s) => !s.counts.fail && !s.counts.warn);
  const row = (s) => `<div class="au-st">
    <div class="au-site"><a href="${auSiteHref(s.domain)}">${esc(s.domain)}</a>${s.project && s.project !== s.domain ? `<small>${esc(s.project)}</small>` : ''}</div>
    <div class="au-tags" data-l="要修">${tags(s, 'fail')}</div>
    <div class="au-tags" data-l="要看看">${tags(s, 'warn')}</div>
  </div>`;
  const table = (list) => `<div class="kb-list"><div class="au-st au-st-h" aria-hidden="true"><span>站点</span><span>要修</span><span>要看看</span></div>${list.map(row).join('')}</div>`;
  return `${bad.length ? kbSec({ title: '有要修的', n: bad.length }) + table(bad) : ''}
    ${soft.length ? kbSec({ title: '没有要修的，有几项要看看', n: soft.length }) + table(soft) : ''}
    ${clean.length ? `<p class="kb-note au-clean">自动查的都过了：${clean.map((s) => `<a class="link" href="${auSiteHref(s.domain)}">${esc(s.domain)}</a>`).join('、')}</p>` : ''}`;
}

// 大表：站 × 项，过了的压淡，只让没过的、要看的跳出来
function auMatrix(b) {
  const phases = b.phases.map((p) => ({ ...p, items: b.items.filter((x) => x.phase === p.key) })).filter((p) => p.items.length);
  const cols = phases.flatMap((p) => p.items);
  const head = `<tr class="au-ph"><th rowspan="2" class="au-site-h">站点</th>${phases.map((p) => `<th colspan="${p.items.length}" title="${esc(p.note || '')}">${esc(p.title)}</th>`).join('')}</tr>
    <tr class="au-it">${cols.map((x) => `<th><a href="${auItemHref(x.key)}" title="${esc(x.title)}：${x.fail.length} 个站没过，点开看各站">${esc(x.title)}</a></th>`).join('')}</tr>`;
  const rows = b.sites.map((s) => `<tr>
    <th class="au-site"><a href="${auSiteHref(s.domain)}">${esc(s.domain)}</a>${s.project && s.project !== s.domain ? `<small>${esc(s.project)}</small>` : ''}</th>
    ${cols.map((x) => {
      const c = s.cells[x.key] || {};
      const tip = `${x.title}：${AU_CN[c.s] || '没查过'}${c.task ? `（任务 ${c.task}）` : ''}${c.mismatch ? '，标了做完但复查还没过' : ''}`;
      return `<td class="au-cell"><a href="${auSiteHref(s.domain, x.key)}" aria-label="${esc(`${s.domain} ${tip}`)}">${auDot(c.s, tip)}${c.task ? '<i class="au-tk"></i>' : ''}</a></td>`;
    }).join('')}
  </tr>`).join('');
  return `${kbSec({ title: '每个站', n: b.sites.length, sub: '点格子看那一项', right: legendHtml() })}
    <div class="au-mx-panel"><div class="au-mx-wrap"><table class="au-mx"><thead>${head}</thead><tbody>${rows}</tbody></table></div></div>`;
}

// 最近两周：平时收着，一行写清新冒出来几处、修好几处；点开各列一边
function auChanges(b) {
  if (!b.broke.length && !b.fixed.length) return '';
  const SHOW = 8;
  const moreN = (list) => `${list.length}${list.length >= 20 ? '+' : ''}`;
  const change = (list, kind) => {
    if (!list.length) return '<div class="kb-list"><div class="kb-empty au-none">没有</div></div>';
    const rows = list.map((h, i) => `<a class="kb-item au-ch${i >= SHOW ? ' au-ch-more' : ''}" href="${auSiteHref(h.domain, h.key)}">
      <span class="au-ch-d">${esc(kbMd(h.at))}</span>
      <div><div class="kb-item-t"><b>${esc(h.domain)}</b>${esc(h.title)}</div>${kind === 'broke' && h.detail ? `<div class="kb-item-s">${esc(h.detail)}</div>` : ''}</div>
      <span class="kb-item-r">${auChip(kind === 'broke' ? h.to : 'pass')}</span></a>`).join('');
    const left = list.length - SHOW;
    return `<div class="kb-list au-chl">${rows}${left > 0 ? `<button type="button" class="kb-more" data-au="more" data-n="${left}">再看 ${left} 条</button>` : ''}</div>`;
  };
  return `<details class="au-hist"><summary>近两周新冒出来 <b>${moreN(b.broke)}</b> 处，修好 <b>${moreN(b.fixed)}</b> 处</summary>
    <div class="au-two">
      <section>${kbSec({ title: '新冒出来的', n: moreN(b.broke) })}${change(b.broke, 'broke')}</section>
      <section>${kbSec({ title: '修好了的', n: moreN(b.fixed) })}${change(b.fixed, 'fixed')}</section>
    </div></details>`;
}

function auBoardHtml(b) {
  const acts = (first) => `<div class="au-acts">${auRunBtn(b.running, first ? '开始第一次审查' : undefined)}<a class="btn small" href="#/audit?view=items">清单${b.candidates ? `<span class="au-badge">${b.candidates} 条建议</span>` : ''}</a></div>`;
  if (!b.sites.length) {
    return `<div class="au-board"><div class="page-head"><div class="ph-title"><h1>审查</h1></div>
      <p class="lede">还没审查过。</p>${acts(true)}</div>
      <div class="kb-list au-empty"><div class="kb-item"><span></span><div><div class="kb-item-t">点“开始第一次审查”，几分钟后这里会列出每个站缺什么</div><div class="kb-item-s">每个站照一张清单逐项核对：能不能打开、法务页和邮箱、收录和统计、标题有没有乱改</div></div><span></span></div></div></div>`;
  }
  const fails = b.sites.reduce((a, s) => a + (s.counts.fail || 0), 0);
  const failSites = b.sites.filter((s) => s.counts.fail).length;
  const last = b.last_full_at ? `上次全部审查：${relDay(b.last_full_at.slice(0, 10)) || kbMd(b.last_full_at)} ${b.last_full_at.slice(11, 16)}。` : '';
  const lede = `${fails ? `<b>${b.sites.length}</b> 个站里 <b>${failSites}</b> 个有要修的，一共 <b class="over">${fails}</b> 处。` : `<b>${b.sites.length}</b> 个站，自动查的都过了。`}${last}`;
  const v = auView();
  const seg = `<div class="seg" role="group" aria-label="怎么看">${AU_VIEWS.map(([k, t]) => `<button data-au="view" data-v="${k}"${v === k ? ' class="on" aria-pressed="true"' : ''}>${t}</button>`).join('')}</div>`;
  const never = b.never.length ? `<p class="kb-note">还没审查过：${b.never.map((x) => `<a class="link" href="${auSiteHref(x.domain)}">${esc(x.domain)}</a>`).join('、')}</p>` : '';
  return `<div class="au-board">
    <div class="page-head"><div class="ph-title"><h1>审查</h1></div><p class="lede">${lede}</p>${acts(false)}</div>
    <div class="td-bar">${seg}</div>
    ${v === 'site' ? auBySite(b) : v === 'mx' ? auMatrix(b) : auByItem(b)}
    ${never}
    ${auChanges(b)}
    ${kbFoot(AU_FOOT, '说明')}
  </div>`;
}

const legendHtml = () => `<span class="au-legend">${['pass', 'fail', 'warn', 'manual', 'wait', 'blocked', 'error'].map((s) => `<span>${auDot(s)}${AU_CN[s]}</span>`).join('')}</span>`;

// ---------- 一个站 ----------

async function auSite(domain, { refresh }) {
  const seq = ++AU.seq;
  if (!refresh) auPaint(`<div class="page-head"><div class="ph-title"><h1>${esc(domain)}</h1></div><p class="lede">正在读上次的审查结果…</p></div>`);
  const { view: v } = await api(`/api/audit/site?domain=${encodeURIComponent(domain)}`);
  if (seq !== AU.seq || state.route?.arg !== domain) return;
  if (refresh && auSame(`site:${domain}`, v)) return;
  AU.raw = `site:${domain}|${JSON.stringify(v)}`;
  auPaint(v ? auSiteHtml(v) : `<div class="page-head"><div class="ph-title"><a class="au-back" href="#/audit">审查</a><h1>${esc(domain)}</h1></div><p class="lede">这个站还没审查过。</p>
    <div class="au-acts"><button class="btn small primary" data-au="run" data-domain="${esc(domain)}">现在审查</button></div></div>`, refresh);
  const at = parseRoute().q.get('at');
  if (at && !refresh) {
    const el = $(`#au-${CSS.escape(at)}`);
    const fold = el?.closest('.au-done');
    if (fold) fold.open = true;
    el?.scrollIntoView({ block: 'center' });
    el?.classList.add('flash');
  }
}

function auRowActs(v, r) {
  const d = esc(v.domain);
  const k = esc(r.key);
  const acts = [];
  const openTask = r.task && !['done', 'dropped'].includes(r.task.status);
  if (r.off) acts.push(`<button class="text-btn" data-au="undo-off" data-domain="${d}" data-key="${k}">撤销不适用</button>`);
  else if (r.tick && (r.kind === 'manual' || ['backlinks', 'tdh'].includes(r.key))) acts.push(`<button class="text-btn" data-au="undo-tick" data-domain="${d}" data-key="${k}" title="${esc(`${r.tick.by} ${String(r.tick.at).slice(0, 10)} 勾的`)}">撤销勾选</button>`);
  if (!r.off && (r.status === 'manual' || (r.key === 'tdh' && r.status === 'warn'))) acts.push(`<button class="btn small primary" data-au="tick" data-domain="${d}" data-key="${k}">${r.key === 'tdh' ? '知道了，是有意改的' : '核对过了，勾上'}</button>`);
  if (['fail', 'warn', 'manual'].includes(r.status) && !openTask) acts.push(`<button class="btn small" data-au="task" data-domain="${d}" data-key="${k}" title="建一张任务卡，完成标准是这一项复查过了">建任务</button>`);
  if (r.kind === 'auto' && !r.off) acts.push(`<button class="text-btn" data-au="rerun" data-domain="${d}" data-key="${k}">重查这一项</button>`);
  if (!r.off && r.status !== 'skip') acts.push(`<button class="text-btn" data-au="off" data-key="${k}">不适用</button>`);
  return acts.join('');
}

function auRow(v, r) {
  const task = r.task ? `<a class="au-task ${r.task.mismatch ? 'over' : ''}" href="#/todos" title="${esc(r.task.title)}">${esc(r.task.id)} ${esc({ open: '没开始', claimed: '有人在做', waiting: '在等', blocked: '卡住了', done: '做完了', dropped: '不做了' }[r.task.status] || r.task.status)}${r.task.mismatch ? '，复查还没过' : ''}</a>` : '';
  const lessons = (r.lessons || []).length ? `<details class="au-ls"><summary>以前的经验 ${r.lessons.length} 条</summary>${r.lessons.map((l) => `<p><a class="link" href="#/lessons">${esc(l.id)}</a> ${esc(l.line.replace(/^L-\d+/, ''))}</p>`).join('')}</details>` : '';
  return `<li class="au-row ${esc(r.status)}" id="au-${esc(r.key)}">
    ${auDot(r.status)}
    <div class="au-r-main">
      <div class="au-r-top"><b class="au-r-t">${esc(r.title)}</b>${r.custom ? '<span class="au-tag">你加的</span>' : ''}${r.kind === 'manual' ? '<span class="au-tag">人看</span>' : ''}${['wait', 'blocked', 'error'].includes(r.status) ? `<span class="au-r-st">${esc(r.status_cn)}</span>` : ''}${task}</div>
      ${r.detail ? `<p class="au-r-d">${esc(r.detail)}</p>` : ''}
      <details class="au-r-more" ${r.status === 'fail' && r.how ? 'open' : ''}><summary>为什么、怎么做</summary>
        ${r.why ? `<p><b>为什么：</b>${esc(r.why)}</p>` : ''}${r.how ? `<p><b>怎么做：</b>${esc(r.how)}</p>` : ''}
        <p class="muted">${esc(AU_WHO[r.who] || '')}${r.recheck ? `；勾过 ${r.recheck} 天后要再看一遍` : ''}；命令行：<code>jot audit ${esc(v.domain)} --only ${esc(r.key)}</code></p>
        ${lessons}
      </details>
      <div class="au-r-acts">${auRowActs(v, r)}</div>
      <form class="au-offform" data-domain="${esc(v.domain)}" data-key="${esc(r.key)}" hidden><input name="note" maxlength="200" placeholder="为什么对这个站不适用（比如：这个站不收款）" required><button class="btn small" type="submit">标不适用</button><button class="text-btn" type="button" data-au="off-cancel">算了</button></form>
    </div>
  </li>`;
}

// 一个站：没过的、要看看的、要你核对的排在前面，过了的收起来
const AU_GROUPS = [
  ['没过', ['fail'], 'over'],
  ['要看看', ['warn'], ''],
  ['要你核对', ['manual'], ''],
  ['还没轮到', ['wait', 'blocked', 'error'], ''],
];
function auSiteHtml(v) {
  const c = v.counts;
  const all = Object.values(c).reduce((a, x) => a + x, 0) - (c.skip || 0);
  const rows = v.phases.flatMap((p) => p.items);
  const of = (sts) => rows.filter((r) => sts.includes(r.status));
  const lede = `要查 <b>${all}</b> 项，过了 <b>${c.pass}</b> 项${c.fail ? `，<b class="over">${c.fail}</b> 处没过` : ''}。${v.at ? `审查于${relDay(v.at.slice(0, 10)) || kbMd(v.at)} ${v.at.slice(11, 16)}。` : ''}`;
  const list = (xs) => `<ul class="au-rows kb-list">${xs.map((r) => auRow(v, r)).join('')}</ul>`;
  const groups = AU_GROUPS.map(([title, sts, cls]) => {
    const xs = of(sts);
    return xs.length ? `<section class="au-phase">${kbSec({ title, n: xs.length, cls })}${list(xs)}</section>` : '';
  }).join('');
  const fold = (title, sts) => {
    const xs = of(sts);
    return xs.length ? `<details class="au-hist au-done"><summary>${title} <b>${xs.length}</b> 项</summary>${list(xs)}</details>` : '';
  };
  return `<div class="au-site-page">
    <div class="page-head"><div class="ph-title"><a class="au-back" href="#/audit">审查</a><h1>${esc(v.domain)}</h1>${v.project && v.project !== v.domain ? `<span class="year">${esc(v.project)}</span>` : ''}</div>
      <p class="lede">${lede}</p>
      <div class="au-acts"><button class="btn small" data-au="run" data-domain="${esc(v.domain)}">重新审查</button><a class="btn small" href="#/site/${encodeURIComponent(v.domain)}">站点总表</a></div></div>
    ${groups || '<div class="kb-list"><div class="kb-empty au-none">清单上的都过了。</div></div>'}
    ${fold('过了的', ['pass'])}
    ${fold('不适用的', ['skip'])}
  </div>`;
}

// ---------- 一项在各站 ----------

async function auItem(key, { refresh }) {
  const seq = ++AU.seq;
  const out = await api(`/api/audit/item?key=${encodeURIComponent(key)}`);
  if (seq !== AU.seq || state.route?.name !== 'audit') return;
  if (refresh && auSame(`item:${key}`, out)) return;
  AU.raw = `item:${key}|${JSON.stringify(out)}`;
  const x = out.item;
  const cnt = (st) => out.sites.filter((s) => s.status === st).length;
  const failing = cnt('fail');
  const passing = cnt('pass');
  const parts = [[failing, '没过', 'over'], [cnt('warn'), '要看看'], [cnt('manual'), '要你核对'], [cnt('wait') + cnt('blocked') + cnt('error'), '还没轮到'], [passing, '过了']].filter(([n]) => n);
  const li = (s) => `<li class="au-row ${esc(s.status || 'none')}">${auDot(s.status)}<div class="au-r-main"><div class="au-r-top"><a class="au-r-t" href="${auSiteHref(s.domain, x.key)}">${esc(s.domain)}</a><span class="au-r-st ${esc(s.status || '')}">${esc(s.status_cn)}</span>${s.task ? `<span class="au-task">${esc(s.task.id)}</span>` : ''}</div>${s.detail ? `<p class="au-r-d">${esc(s.detail)}</p>` : ''}</div></li>`;
  const ul = (list) => `<ul class="au-rows kb-list">${list.map(li).join('')}</ul>`;
  const done = out.sites.filter((s) => ['pass', 'skip'].includes(s.status));
  const todo = out.sites.filter((s) => !done.includes(s));
  auPaint(`<div class="au-item-page">
    <div class="page-head"><div class="ph-title"><a class="au-back" href="#/audit">审查</a><h1>${esc(x.title)}</h1></div>
      <p class="lede">${parts.map(([n, t, cls]) => `<b${cls ? ` class="${cls}"` : ''}>${n}</b> 个站${t}`).join('，')}。</p>
      <div class="au-acts">${failing ? `<button class="btn small primary" data-au="goal" data-key="${esc(x.key)}">建成要事</button>` : ''}</div></div>
    ${x.why || x.how ? `<div class="kb-panel au-howbox">${x.why ? `<p><b>为什么</b>${esc(x.why)}</p>` : ''}${x.how ? `<p><b>怎么做</b>${esc(x.how)}</p>` : ''}</div>` : ''}
    ${todo.length ? kbSec({ title: failing ? '要动手的站' : '还没过的站', n: todo.length }) + ul(todo) : ''}
    ${done.length ? `<details class="au-hist au-done"${todo.length ? '' : ' open'}><summary>过了和不适用的 <b>${done.length}</b> 个站</summary>${ul(done)}</details>` : ''}
  </div>`, refresh);
}

// ---------- 清单和建议 ----------

async function auItems({ refresh }) {
  const seq = ++AU.seq;
  const d = await api('/api/audit/items');
  if (seq !== AU.seq || state.route?.name !== 'audit') return;
  if (refresh && (auBusy() || auSame('items', d))) return;
  AU.raw = `items|${JSON.stringify(d)}`;
  const PHASE = Object.fromEntries(d.phases.map((p) => [p.key, p.title]));
  const cands = d.candidates.length ? `<section class="au-sec">${kbSec({ title: '建议加进清单的', n: d.candidates.length, sub: '来自记录里的“检查项候选”和主线上的准则；点“采纳”填进下面的表' })}
    <ul class="au-cands kb-list">${d.candidates.map((c) => `<li data-cand='${esc(JSON.stringify(c))}'><div><b>${esc(c.title)}</b><small>${c.kind === 'rule' ? `准则 ${esc(c.rule)}${c.area ? ` · ${esc(c.area)}` : ''}` : `${esc(c.source)} ${esc(c.at)} 的记录`}</small>${c.why ? `<p>${esc(c.why)}</p>` : ''}</div>
      <div class="au-cand-acts">${c.entry_id ? `<a class="text-btn" href="#/entry/${esc(c.entry_id)}">看记录</a>` : ''}<button class="text-btn" data-au="dismiss" data-key="${esc(c.key)}">划掉</button><button class="btn small" data-au="adopt" data-key="${esc(c.key)}">采纳</button></div></li>`).join('')}</ul></section>` : '';
  const list = d.phases.map((p) => {
    const xs = d.items.filter((x) => x.phase === p.key);
    if (!xs.length) return '';
    return `<section class="au-phase">${kbSec({ title: p.title, n: xs.length, sub: esc(p.note || '') })}<ul class="au-defs kb-list">${xs.map((x) => `<li><div class="au-def-t"><b>${esc(x.title)}</b><code>${esc(x.key)}</code>${x.kind === 'manual' ? '<span class="au-tag">人看</span>' : '<span class="au-tag">自动</span>'}${x.custom ? '<span class="au-tag">你加的</span>' : ''}${x.recheck ? `<span class="au-tag">${x.recheck} 天复查</span>` : ''}${x.projects?.length ? `<span class="au-tag">只管 ${esc(x.projects.join('、'))}</span>` : ''}
      ${x.custom ? `<button class="text-btn au-del" data-au="del-item" data-id="${esc(x.key)}">删掉</button>` : ''}</div>
      ${x.why ? `<p>${esc(x.why)}</p>` : ''}${x.how ? `<p class="muted">怎么做：${esc(x.how)}</p>` : ''}${x.check && x.check.type !== 'manual' ? `<p class="muted">自动查：${esc(auCheckText(x.check))}</p>` : ''}</li>`).join('')}</ul></section>`;
  }).join('');
  auPaint(`<div class="au-items-page">
    <div class="page-head"><div class="ph-title"><a class="au-back" href="#/audit">审查</a><h1>清单</h1></div>
      <p class="lede"><b>${d.items.length}</b> 项：内置 <b>${d.items.filter((x) => !x.custom).length}</b>，你加的 <b>${d.items.filter((x) => x.custom).length}</b>${d.candidates.length ? `；<b>${d.candidates.length}</b> 条建议` : ''}。</p></div>
    ${cands}
    <section class="au-sec">${kbSec({ title: '加一个检查项', sub: '能自动查的就让它自动查；查不了的选“人看”，到时候勾上' })}${auForm(PHASE)}</section>
    ${list}
    ${kbFoot('<p>每个站都照这张清单核对。内置的项是做站通用的；你踩过的坑、定下的规矩，加成检查项以后每个站都会查，新站上线也不会漏。</p><p>自动查能做的：某个网址能打开、页面里有（或没有）某句话、代码里有某个文件。</p>')}
  </div>`, refresh);
}

const auCheckText = (c) => ({
  page: `${c.path} 能打开`,
  contains: `${c.path} 里有“${c.text}”`,
  absent: `${c.path} 里没有“${c.text}”`,
  file: `代码里有 ${c.file}`,
}[c.type] || '人看');

function auForm(PHASE) {
  return `<form class="au-form" data-from="">
    <label class="au-f wide"><span>要核对什么</span><input name="title" maxlength="60" required placeholder="比如：退款政策页能打开"></label>
    <label class="au-f wide"><span>为什么</span><input name="why" maxlength="400" placeholder="踩过什么坑、不做会怎样"></label>
    <label class="au-f wide"><span>怎么做</span><textarea name="how" rows="2" maxlength="600" placeholder="没过的时候照着做的步骤"></textarea></label>
    <label class="au-f"><span>放在哪个阶段</span><select name="phase">${Object.entries(PHASE).map(([k, t]) => `<option value="${esc(k)}">${esc(t)}</option>`).join('')}</select></label>
    <label class="au-f"><span>怎么查</span><select name="type"><option value="manual">人看，看完勾上</option><option value="page">某个网址能打开</option><option value="contains">页面里有某句话</option><option value="absent">页面里不能有某句话</option><option value="file">代码里有某个文件</option></select></label>
    <label class="au-f" data-for="page contains absent" hidden><span>网址路径</span><input name="path" placeholder="/refund-policy"></label>
    <label class="au-f" data-for="contains absent" hidden><span>那句话</span><input name="text" maxlength="200" placeholder="lorem ipsum"></label>
    <label class="au-f" data-for="file" hidden><span>文件（代码目录里的相对路径）</span><input name="file" placeholder="public/llms.txt"></label>
    <label class="au-f"><span>谁来做</span><select name="who"><option value="either">谁都行</option><option value="agent">agent 能做</option><option value="human">只有我能做</option></select></label>
    <label class="au-f" data-for="manual"><span>勾过几天后再看一遍（不填就是一直算数）</span><input name="recheck" type="number" min="1" max="730" placeholder="90"></label>
    <label class="au-f wide"><span>只管哪几个项目（不填就是所有站）</span><input name="projects" placeholder="用逗号隔开，比如 demo3d, sample-2"></label>
    <div class="au-f-acts"><span class="au-f-from"></span><button class="btn small primary" type="submit">加进清单</button></div>
  </form>`;
}

function auSyncForm(form) {
  const t = form.elements.type.value;
  form.querySelectorAll('[data-for]').forEach((el) => { el.hidden = !el.dataset.for.split(' ').includes(t); });
}

// ---------- 点击 ----------

async function auAct(btn) {
  const a = btn.dataset.au;
  const { domain, key } = btn.dataset;
  const row = btn.closest('.au-row');
  try {
    if (a === 'run-all') {
      await api('/api/audit/run', { method: 'POST', body: {} });
      toast('开始审查所有站，几分钟后这里会更新');
      return renderAudit({ refresh: true });
    }
    if (a === 'run' || a === 'rerun') {
      btn.disabled = true;
      btn.textContent = '正在核对…';
      await api('/api/audit/run', { method: 'POST', body: { domain, ...(a === 'rerun' ? { only: [key] } : {}) } });
      toast(a === 'rerun' ? '这一项重查过了' : '审查完了');
      return renderAudit({ refresh: true });
    }
    if (a === 'tick' || a === 'undo-tick' || a === 'undo-off') {
      btn.disabled = true;
      await api('/api/audit/tick', { method: 'POST', body: { domain, key, undo: a !== 'tick', off: a === 'undo-off' } });
      toast(a === 'tick' ? '勾上了' : '撤销了');
      return renderAudit({ refresh: true });
    }
    if (a === 'off') {
      const f = row.querySelector('.au-offform');
      f.hidden = false;
      f.elements.note.focus();
      return;
    }
    if (a === 'off-cancel') {
      btn.closest('.au-offform').hidden = true;
      return;
    }
    if (a === 'task') {
      btn.disabled = true;
      const r = await api('/api/audit/task', { method: 'POST', body: { domain, key } });
      toast(`${r.existed ? '已经有卡' : '建好了'}：${r.task.id}`);
      return renderAudit({ refresh: true });
    }
    if (a === 'goal') {
      btn.disabled = true;
      const r = await api('/api/audit/goal', { method: 'POST', body: { key } });
      toast(`建好了 ${r.tasks.length} 张任务卡`, { label: '去待办看', fn: () => { location.hash = '#/todos'; } });
      return renderAudit({ refresh: true });
    }
    if (a === 'view') {
      try {
        localStorage.setItem(AU_VIEW_KEY, btn.dataset.v);
      } catch {}
      const b = JSON.parse(AU.raw.slice(AU.raw.indexOf('|') + 1));
      return auPaint(auBoardHtml(b), true);
    }
    if (a === 'more') {
      const all = btn.closest('.au-chl').classList.toggle('all');
      btn.textContent = all ? '收起' : `再看 ${btn.dataset.n} 条`;
      return;
    }
    if (a === 'dismiss') {
      await api('/api/audit/candidates/dismiss', { method: 'POST', body: { key } });
      return renderAudit({ refresh: true });
    }
    if (a === 'adopt') {
      const c = JSON.parse(btn.closest('[data-cand]').dataset.cand);
      const f = $('#view .au-form');
      f.dataset.from = c.key;
      f.elements.title.value = c.title || '';
      f.elements.why.value = c.why || '';
      f.elements.how.value = c.how || '';
      if (c.phase) f.elements.phase.value = c.phase;
      f.elements.projects.value = (c.projects || []).join(', ');
      f.querySelector('.au-f-from').textContent = `采纳：${c.kind === 'rule' ? `准则 ${c.rule}` : '记录里的建议'}`;
      f.scrollIntoView({ behavior: 'smooth', block: 'center' });
      f.elements.title.focus();
      return;
    }
    if (a === 'del-item') {
      await api(`/api/audit/items/${encodeURIComponent(btn.dataset.id)}/delete`, { method: 'POST' });
      toast('删掉了');
      return renderAudit({ refresh: true });
    }
  } catch (e) {
    btn.disabled = false;
    toast(e.message);
    if (a === 'run' || a === 'rerun') renderAudit({ refresh: true }).catch(() => {});
  }
}

async function auSubmit(form) {
  try {
    if (form.classList.contains('au-offform')) {
      await api('/api/audit/tick', { method: 'POST', body: { domain: form.dataset.domain, key: form.dataset.key, off: true, note: form.elements.note.value } });
      toast('标了不适用');
      form.hidden = true;
      return renderAudit({ refresh: true });
    }
    const e = form.elements;
    const fields = {
      title: e.title.value, why: e.why.value, how: e.how.value, phase: e.phase.value, who: e.who.value,
      recheck: e.recheck.value ? Number(e.recheck.value) : null,
      check: { type: e.type.value, path: e.path.value, text: e.text.value, file: e.file.value },
      projects: e.projects.value.split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean),
    };
    const r = form.dataset.from
      ? await api('/api/audit/candidates/adopt', { method: 'POST', body: { key: form.dataset.from, fields } })
      : await api('/api/audit/items', { method: 'POST', body: fields });
    toast(`加进清单了：${r.id}。下次审查每个站都会查这一项`);
    form.reset();
    form.dataset.from = '';
    document.activeElement?.blur?.();
    return renderAudit({ refresh: true });
  } catch (err) {
    toast(err.message);
  }
}

view.addEventListener('click', (ev) => {
  const btn = ev.target.closest('#view .au [data-au]');
  if (!btn) return;
  ev.preventDefault();
  auAct(btn);
});
view.addEventListener('submit', (ev) => {
  const form = ev.target.closest('#view .au form');
  if (!form) return;
  ev.preventDefault();
  auSubmit(form);
});
view.addEventListener('change', (ev) => {
  const form = ev.target.closest('#view .au-form');
  if (form && ev.target.name === 'type') auSyncForm(form);
});
