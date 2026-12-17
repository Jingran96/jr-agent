/* jr-agent 前端：无构建、无依赖。所有用户内容都经 esc() 渲染，粘贴内容不可信。 */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const drawer = $('#drawer');
const scrim = $('#scrim');
// 嵌在站点总表里（index.html?embed=<块名>，见 hub.js）：不要侧栏、不连实时、不读侧栏，去别的页交给外面那一层
const EMBED = (() => {
  try {
    return window.parent !== window ? new URLSearchParams(location.search).get('embed') || '' : '';
  } catch {
    return '';
  }
})();
if (EMBED) document.documentElement.dataset.embed = EMBED;

// 能附的文本文件：按 MIME 或扩展名认（.ts 在 macOS 上会被当成视频，所以扩展名也要看）
const TEXT_EXTS = 'md markdown mdx txt text csv tsv json jsonl yaml yml toml xml html htm css scss less js mjs cjs jsx ts tsx vue svelte py rb go rs java kt swift c h cc cpp hpp cs php sh zsh bash sql log ini conf cfg env properties srt vtt tex rst org diff patch'.split(' ');
const PICK_ACCEPT = ['image/*', 'text/*', ...TEXT_EXTS.map((x) => `.${x}`)].join(',');
const AT_BTN = '<button class="icon-btn at-btn" id="atBtn" title="@ 记录：选几条记录让 Agent 分析" aria-label="@ 一条记录">@</button>';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** 先转义再识别链接，只放行 http(s) */
const linkify = (s) =>
  esc(s).replace(/https?:\/\/[^\s<>"'，。；）)]+/g, (u) => `<a class="link" href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);

const assetUrl = (rel) => `/assets/${String(rel).split('/').map(encodeURIComponent).join('/')}`;

async function api(url, opts = {}) {
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers: opts.method && opts.method !== 'GET' ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : opts.method && opts.method !== 'GET' ? '{}' : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `请求失败 ${res.status}`), { status: res.status });
  return data;
}

// ---------- 日期 ----------
const pad = (n) => String(n).padStart(2, '0');
const toDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => toDate(new Date());
const parseDate = (s) => new Date(`${s}T00:00:00`);
const addDays = (s, n) => {
  const d = parseDate(s);
  d.setDate(d.getDate() + n);
  return toDate(d);
};
const WK = '日一二三四五六';
const fmtDay = (s) => {
  const d = parseDate(s);
  return `${d.getMonth() + 1}月${d.getDate()}日 周${WK[d.getDay()]}`;
};
const shortDay = (s) => {
  const d = parseDate(s);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const relDay = (s) => {
  const diff = Math.round((parseDate(s) - parseDate(today())) / 86400000);
  return { 0: '今天', [-1]: '昨天', 1: '明天', 2: '后天' }[diff] || '';
};
const ymOf = (s) => s.slice(0, 7);
const shiftYm = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};
/** 周一开头的月历格子 */
function monthCells(ym) {
  const [y, m] = ym.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7));
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    // 只在整周的开头判断，最后一行总能排满
    if (i % 7 === 0 && i >= 28 && d.getMonth() !== m - 1) break;
    cells.push({ date: toDate(d), other: d.getMonth() !== m - 1, n: d.getDate() });
  }
  return cells;
}

const SOURCE = { web: '网页', cli: '命令行', grok: 'Grok', codex: 'Codex', claude: 'Claude', agent: 'Agent 对话' };
// 现在用的那家 AI 叫什么（对话页“正在想”、回复下面的模型名用）；没接 AI 时叫 AI
const AI_CN = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini', openai: '模型' };
const aiName = () => AI_CN[state.overview?.setup?.ai] || 'AI';
const TYPES_FALLBACK = ['待办', '决定', '想法', '资料', '问题', '复盘', '记录'];
const fmtTok = (n) => (n >= 10000 ? `${(n / 10000).toFixed(1)} 万` : String(n || 0));
const chev = (dir) => `<svg class="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="${dir < 0 ? 'M10 3 5 8l5 5' : 'M6 3l5 5-5 5'}"/></svg>`;

// ---------- 全局状态 ----------
const state = {
  overview: null, route: null, openEntryId: null, attach: [], refs: [], viewDate: today(),
  miniYm: null, dayFilter: null, day: null, dayAct: null, sop: null, wasOff: false, introDone: false, seen: null,
  doneWho: 'all', doneAll: false, cal: null, calFewOpen: false, calYear: null, calPick: null, calFocus: null, sopHistoryRaw: null,
  recent: [], pageHash: null, openEntry: null,
  mode: 'note', chat: null, chats: [], // mode：首页输入框是“记录”还是“问 Agent”
  pjRaw: null, pendingAsk: null, // pendingAsk：从项目页点“问 Agent”带过去的问题，只填进输入框，不自动发
};

const pref = {
  get(k) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch {}
  },
};

function setTab(tab) {
  document.documentElement.dataset.page = tab;
  document.querySelectorAll('#tabs a[data-tab]').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  document.querySelector('#tabs a[data-tab].on')?.scrollIntoView({ block: 'nearest' });
  // 流量下面的三个子项：单站页看是哪种站页，总览看当前选的来源
  const rn = state.route?.name;
  const src = tab !== 'traffic' ? null : rn === 'gsc' || rn === 'bing' || rn === 'ga4' ? rn : state.route?.arg ? 'plausible' : tvSrc();
  // 正在看某个站：子项都指向同一个站在各来源的单站页；在总览上就指向各来源的总览
  const site = tab === 'traffic' ? state.route?.arg || null : null;
  let span = null;
  try {
    span = site ? tvSpanNow() : null;
  } catch {}
  document.querySelectorAll('#tabs [data-src]').forEach((a) => {
    a.setAttribute('href', site && a.dataset.src === src ? location.hash : tvSrcHref(a.dataset.src, site, span));
    a.classList.toggle('on', a.dataset.src === src);
    if (a.dataset.src === src) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  // 外链下面的付费 / 免费
  const lk = tab !== 'links' ? null : ['free', 'channels'].includes(state.route?.arg) ? 'free' : 'paid';
  document.querySelectorAll('#tabs [data-lk]').forEach((a) => {
    a.classList.toggle('on', a.dataset.lk === lk);
    if (a.dataset.lk === lk) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, query = ''] = raw.split('?');
  const seg = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  return { name: seg[0] || 'home', arg: seg[1], q: new URLSearchParams(query) };
}

// ---------- 条目 ----------
const cutText = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
const entryTitle = (e) => e.title || String(e.text || '').trim().split('\n')[0] || (e.images?.length ? '图片' : '（空）');

function entryCard(e, { date, showDate } = {}) {
  const title = entryTitle(e);
  const capDay = String(e.captured_at || '').slice(0, 10);
  const time = String(e.captured_at || '').slice(11, 16);
  const moved = date && e.event_date === date && capDay !== date;
  const body = e.summary || (e.title ? '' : String(e.text || '').split('\n').slice(1).join('\n'));
  const pending = e.status === 'pending';
  const running = state.overview?.organizer?.running;
  const stamp = showDate ? `<b>${esc(shortDay(capDay))}</b>${esc(time)}` : moved ? `<b>${esc(shortDay(capDay))}</b>` : esc(time);
  const kind = pending ? `<span class="kind ${running ? 'shim' : ''}">${running ? '正在整理' : '待整理'}</span>`
    : e.status === 'failed' ? '<span class="kind bad">整理失败</span>'
    : e.type ? `<span class="kind">${esc(e.type)}</span>` : '';
  const foot = [
    e.project && `<span>${esc(e.project)}</span>`,
    ...(e.tags || []).map((t) => `<span>#${esc(t)}</span>`),
    e.event_date && !moved && e.event_date !== capDay && `<span>事情日期 ${esc(shortDay(e.event_date))}</span>`,
    moved && `<span>记于 ${esc(shortDay(capDay))} ${esc(time)}</span>`,
    e.sensitive && '<span class="warn" title="检测到疑似密钥，这里已遮住，点开才显示原文">含敏感内容</span>',
    e.source && e.source !== 'web' && `<span>来自 ${esc(SOURCE[e.source] || e.source)}</span>`,
  ].filter(Boolean).join('');
  return `<article class="entry ${pending ? 'pending' : ''}" data-open="${esc(e.id)}">
    <div class="time">${stamp}</div>
    <div class="main">
      <div class="title"><span class="t">${esc(title)}</span>${kind}</div>
      ${body ? `<div class="body">${esc(body)}</div>` : ''}
      ${e.images?.length ? `<div class="imgs">${e.images.map((r) => `<img loading="lazy" src="${assetUrl(r)}" alt="">`).join('')}</div>` : ''}
      ${e.todos?.length ? `<div class="todos">${e.todos.map((t) => todoLine(t)).join('')}</div>` : ''}
      ${foot ? `<div class="foot">${foot}</div>` : ''}
    </div>
  </article>`;
}

function dueLabel(due) {
  if (!due) return '';
  const t = today();
  const cls = due < t ? 'over' : due === t ? 'now' : '';
  const rel = relDay(due);
  return `<span class="due ${cls}">${due < t ? '过期 ' : ''}${esc(rel || shortDay(due))}</span>`;
}

// 待办就是任务卡（T-0042）：后面的小字说它现在在等什么、谁在做、能不能交给 agent、还缺什么
function taskChips(t) {
  if (t.done) return '';
  if (t.state === 'proposed') return '<span class="tchip ask">等你批</span>';
  const c = [];
  if (t.maybe_done) c.push(`<span class="tchip maybe" title="${esc(t.maybe_done.evidence)}">可能已完成</span>`);
  if (t.state === 'claimed') c.push(`<span class="tchip run">${esc(t.claimed_by || 'agent')} 在做</span>`);
  else if (t.state === 'blocked') c.push(`<span class="tchip bad" title="${esc(t.blocked_reason || '')}">卡住了</span>`);
  else if (t.state === 'waiting') c.push(`<span class="tchip">${t.wait_for ? `等：${esc(t.wait_for)}` : t.wait_until ? `等到 ${esc(shortDay(t.wait_until))}` : '在等'}</span>`);
  if (t.executor === 'human' || t.kind === 'decide') c.push('<span class="tchip">我来做</span>');
  else if (t.ready) c.push('<span class="tchip ok" title="字段齐了，别的 agent 用 jot tasks --ready 能看到">agent 可接</span>');
  else if (t.missing?.length) c.push(`<span class="tchip miss" title="补上这些，别的 agent 才能直接接">缺${esc(t.missing.join('、'))}</span>`);
  return c.join('');
}

function todoLine(t) {
  return `<label class="todo ${t.done ? 'done' : ''}" data-stop>
    <input class="check" type="checkbox" data-task="${esc(t.id)}" ${t.done ? 'checked' : ''} aria-label="完成">
    <span class="txt">${esc(t.text)}${dueLabel(t.due)}${taskChips(t)}</span>
  </label>`;
}

function timeline(entries, opts = {}) {
  return `<div class="tl">${entries.map((e) => entryCard(e, opts)).join('')}</div>`;
}

// ---------- 表盘：一天 24 小时，0 点在正上方，顺时针走 ----------
const DIAL_C = 160;
const polar = (deg, r) => {
  const a = (deg * Math.PI) / 180;
  return [+(DIAL_C + r * Math.sin(a)).toFixed(2), +(DIAL_C - r * Math.cos(a)).toFixed(2)];
};
const minutesOf = (iso) => Number(String(iso).slice(11, 13)) * 60 + Number(String(iso).slice(14, 16));

function dialMarkup() {
  const ticks = Array.from({ length: 96 }, (_, i) => {
    const kind = i % 24 === 0 ? 'q' : i % 4 === 0 ? 'h' : '';
    const inner = kind === 'q' ? 139 : kind === 'h' ? 145 : 150;
    const [x1, y1] = polar(i * 3.75, 156);
    const [x2, y2] = polar(i * 3.75, inner);
    return `<line class="${kind}" style="--i:${i}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
  }).join('');
  const labels = [0, 6, 12, 18].map((h) => {
    const [x, y] = polar(h * 15, 98);
    return `<text x="${x}" y="${y}">${h}</text>`;
  }).join('');
  return `<div class="dial" id="dial">
      <div class="trail"></div>
      <svg viewBox="0 0 320 320" role="img" aria-label="一天 24 小时的表盘，圆点是这天记的手记，短线是电脑上的活动">
        <g class="ticks">${ticks}</g>
        <g class="labels">${labels}</g>
        <g class="acts" id="dialActs"></g>
        <g class="dots" id="dialDots"></g>
        <g class="hand"><line x1="160" y1="0" x2="160" y2="28"/></g>
      </svg>
      <div class="dial-c"><div class="dc" id="dialDate"></div><div class="dp" id="dialPeek"></div></div>
    </div>`;
}

function paintDialNow(date = state.viewDate) {
  const dial = $('#dial');
  if (!dial) return;
  const t = today();
  const isToday = date === t;
  const now = new Date();
  const min = now.getHours() * 60 + now.getMinutes();
  dial.classList.toggle('is-today', isToday);
  dial.style.setProperty('--a', `${min / 4}deg`);
  dial.querySelectorAll('.ticks line').forEach((l, i) => l.classList.toggle('on', date < t || (isToday && i * 15 <= min)));
  const tm = $('#dialTime');
  if (tm) tm.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function paintDialDate(date) {
  const el = $('#dialDate');
  if (!el) return;
  const isToday = date === today();
  const d = parseDate(date);
  const year = d.getFullYear() !== new Date().getFullYear() ? `${d.getFullYear()}年` : '';
  const rel = relDay(date);
  el.innerHTML = `<span class="dm">${year}${d.getMonth() + 1}月</span>
    <span class="dn">${d.getDate()}</span>
    <span class="dw">星期${WK[d.getDay()]}${isToday ? '<time class="dt" id="dialTime"></time>' : ''}</span>`;
  $('#bandDate').textContent = `${year}${d.getMonth() + 1}月${d.getDate()}日 星期${WK[d.getDay()]}${!isToday && rel ? `（${rel}）` : ''}`;
  $('#bandBack').hidden = isToday;
  $('#dialPrev').href = `#/day/${addDays(date, -1)}`;
  $('#dialNext').href = `#/day/${addDays(date, 1)}`;
  paintDialNow(date);
}

function paintDialMarks(date, fresh = new Set()) {
  const dots = $('#dialDots');
  const acts = $('#dialActs');
  if (!dots) return;
  const rings = [125, 115, 105];
  const last = rings.map(() => -99);
  const placed = (state.day?.entries || [])
    .filter((e) => String(e.captured_at).slice(0, 10) === date)
    .map((e) => ({ e, deg: minutesOf(e.captured_at) / 4 }))
    .sort((a, b) => a.deg - b.deg);
  dots.innerHTML = placed.map(({ e, deg }) => {
    // 同一时间段的点错开一圈，不叠在一起
    let k = rings.findIndex((_, i) => deg - last[i] >= 5.5);
    if (k < 0) k = rings.length - 1;
    last[k] = deg;
    const [x, y] = polar(deg, rings[k]);
    const cls = [e.status === 'pending' && 'pend', fresh.has(e.id) && 'fresh'].filter(Boolean).join(' ');
    return `<a href="#/entry/${esc(e.id)}" data-dot="${esc(e.id)}" class="${cls}" aria-label="${esc(String(e.captured_at).slice(11, 16))} ${esc(entryTitle(e))}">
      <circle class="hit" cx="${x}" cy="${y}" r="13"/><circle class="d" cx="${x}" cy="${y}" r="4.5"/></a>`;
  }).join('');
  if (!acts) return;
  const rows = (state.dayAct || []).flatMap((p) => [...p.git, ...p.codex, ...p.claude]);
  acts.innerHTML = rows.map((r) => {
    const t = r.time ? new Date(r.time) : null;
    if (!t || Number.isNaN(+t) || toDate(t) !== date) return '';
    const deg = (t.getHours() * 60 + t.getMinutes()) / 4;
    const [x1, y1] = polar(deg, 138);
    const [x2, y2] = polar(deg, 130);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
  }).join('');
}

/** 表盘和时间线互相指认：指着一个，另一个也亮 */
let hotId = null;
function setHot(id, peek) {
  if (id === hotId) return;
  hotId = id;
  document.querySelectorAll('.hot').forEach((x) => x.classList.remove('hot'));
  const dial = $('#dial');
  dial?.classList.remove('peek');
  if (!id) return;
  dial?.querySelector(`[data-dot="${CSS.escape(id)}"]`)?.classList.add('hot');
  view.querySelector(`.ins[data-open="${CSS.escape(id)}"]`)?.classList.add('hot');
  const e = state.day?.entries.find((x) => x.id === id);
  if (peek && e && dial) {
    $('#dialPeek').innerHTML = `<time>${esc(String(e.captured_at).slice(11, 16))}</time><b>${esc(entryTitle(e))}</b>`;
    dial.classList.add('peek');
  }
}
document.addEventListener('mouseover', (ev) => {
  const t = ev.target;
  const dot = t.closest?.('[data-dot]');
  const row = dot ? null : t.closest?.('.ins[data-open]');
  setHot(dot?.dataset.dot || row?.dataset.open || null, Boolean(dot));
});
document.addEventListener('focusin', (ev) => {
  const dot = ev.target.closest?.('[data-dot]');
  if (dot) setHot(dot.dataset.dot, true);
  else if (hotId) setHot(null);
});

// ---------- 左侧栏 ----------
// 没做完几件：和待办页那一格同一个数。等你批的还没答应做，不算在里面，另外写
const todoTotal = (o) => o.todos.overdue.length + o.todos.today.length + o.todos.upcoming.length + o.todos.undated.length;
const RECENT_FOLD = 'jot-recent-fold-v1';
const IMG_ICON = '<svg viewBox="0 0 16 16" aria-label="带图片"><rect x="2.5" y="3" width="11" height="10" rx="1.5"/><circle cx="6" cy="6.5" r="1"/><path d="m3 11.5 3-2.5 2 1.5 2.5-2.5 2.5 2.5"/></svg>';

function paintSideRecent() {
  const el = $('#sideRecent');
  const folded = pref.get(RECENT_FOLD) === '1';
  const top = $('.sn-list', el)?.scrollTop || 0;
  const rows = state.recent.map((e) => {
    const title = esc(entryTitle(e));
    return `<button class="sn-row ${e.id === state.openEntryId ? 'on' : ''}" data-open="${esc(e.id)}" title="${title}"><span>${title}</span>${e.images?.length ? IMG_ICON : ''}</button>`;
  }).join('');
  el.innerHTML = `<div class="sn-hrow"><button class="sn-h" data-recent-fold aria-expanded="${!folded}"><span>最近记录</span><svg viewBox="0 0 10 10" aria-hidden="true"><path d="m2 3.5 3 3 3-3"/></svg></button><a class="sn-all" href="#/archive">全部</a></div>
    ${folded ? '' : `<div class="sn-list">${rows || '<div class="none">还没有记录</div>'}</div>`}`;
  const list = $('.sn-list', el);
  if (list) list.scrollTop = top;
}

async function refreshSide() {
  const [o, recent] = await Promise.all([api('/api/overview'), api('/api/recent?limit=15')]);
  state.overview = o;
  state.recent = recent.entries;
  $('#todoCount').textContent = todoTotal(o) || '';
  $('#lessonCount').textContent = lessonPending(o) || '';
  $('#mailCount').textContent = o.mail?.pending || '';
  $('#sideAvatar').textContent = (o.name || '').slice(0, 1);
  $('#sideWho').innerHTML = `${esc(o.name || '我')}<small> · ${o.setup?.demo ? '示例' : '本机'}</small>`;
  paintDemo(o.setup?.demo);
  applyModules(o);
  paintSideRecent();
}

// ---------- 示例（src/demo.mjs） ----------
// 示例开在另一个端口（默认 8767），数据是编的。主程序这边点“先看看示例”开一份，示例里点“关掉示例”退出、回到自己的
const demoUrl = (port) => `${location.protocol}//${location.hostname}:${port}/`;
function paintDemo(d) {
  $('#demoBar').hidden = !d;
  document.documentElement.dataset.demo = d ? '1' : '';
  if (d) $('#demoBack').href = demoUrl(d.main);
}
document.addEventListener('click', async (ev) => {
  const start = ev.target.closest?.('[data-demo-start]');
  if (start) {
    const label = start.textContent;
    start.disabled = true;
    start.textContent = '正在准备示例…';
    try {
      const r = await api('/api/demo', { method: 'POST' });
      location.href = demoUrl(r.port);
    } catch (e) {
      toast(e.message);
      start.disabled = false;
      start.textContent = label;
    }
    return;
  }
  if (ev.target.closest?.('[data-demo-stop]')) {
    const back = $('#demoBack').href;
    await api('/api/demo/stop', { method: 'POST' }).catch(() => {});
    location.href = back;
  }
});

// 侧栏只显示接上数据的页（没接的在设置里能看到要接什么，也能改成全显示）；第一次用还没设置完时，设置旁边亮个点
function applyModules(o) {
  const m = o.modules;
  if (!m) return;
  document.querySelectorAll('#tabs [data-tab]').forEach((a) => {
    const t = m.tabs[a.dataset.tab];
    a.hidden = Boolean(t && !t.show);
    const sub = document.querySelector(`#tabs [data-sub="${a.dataset.tab}"]`);
    if (sub) sub.hidden = a.hidden;
  });
  document.querySelectorAll('#tabs [data-src]').forEach((a) => {
    const t = m.subs[a.dataset.src];
    a.hidden = Boolean(t && !t.show);
  });
  const dot = $('#setupDot');
  if (dot) dot.textContent = o.setup && (!o.setup.done || o.setup.ai === 'none') ? '·' : '';
}

// 收起后只留图标；窄屏放不下，固定只留图标
const SIDE_KEY = 'jot-side-v1';
const narrowScreen = matchMedia('(max-width: 860px)');
function applySide() {
  const rail = narrowScreen.matches || pref.get(SIDE_KEY) === 'rail';
  document.documentElement.dataset.side = rail ? 'rail' : 'full';
  const label = rail ? '展开侧栏' : '收起侧栏';
  $('#sideToggle').title = label;
  $('#sideToggle').setAttribute('aria-label', label);
}
applySide();
narrowScreen.addEventListener('change', applySide);
$('#sideToggle').addEventListener('click', () => {
  pref.set(SIDE_KEY, document.documentElement.dataset.side === 'rail' ? 'full' : 'rail');
  applySide();
});

// ---------- 首页 ----------
function greeting() {
  const h = new Date().getHours();
  const name = state.overview?.name;
  const who = name ? `，${name}` : '';
  if (h < 5 || h >= 23) return `还没睡${who}？`;
  if (h < 11) return `早上好${who}`;
  if (h < 13) return `中午好${who}`;
  if (h < 18) return `下午好${who}`;
  return `晚上好${who}`;
}

function homeFrame() {
  view.innerHTML = `<div class="home">
    <h1 class="home-hi">
      <svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3.5v17M15 3.5v17M3.5 9h17M3.5 15h17"/><rect x="10.6" y="10.6" width="2.8" height="2.8" rx=".7"/></svg>
      <span id="homeHi">${esc(greeting())}</span>
    </h1>
    <div class="composer hero" id="composer">
      <div class="thumbs" id="attach" hidden></div>
      <textarea id="input" rows="2" placeholder="随手记点什么？文字、链接、截图都行" aria-label="记录内容"></textarea>
      <div class="row">
        <button class="icon-btn" id="pickBtn" title="加图片或文件（md、txt、代码等）" aria-label="加图片或文件"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke-linecap="round"/></svg></button>
        <input type="file" id="pick" accept="${PICK_ACCEPT}" multiple hidden>
        ${AT_BTN}
        <span class="hint" id="homeHint"></span>
        <span class="grow"></span>
        ${chatModelBox()}
        <div class="mode" role="group" aria-label="输入方式">
          <button data-set-mode="note" title="记下来">记录</button>
          <button data-set-mode="chat" title="让 AI 读你的记录来回答">问 Agent</button>
        </div>
        <button class="btn primary small" id="saveBtn">记下</button>
      </div>
    </div>
    <div class="home-meta" id="homeMeta"></div>
    <div class="home-low">
      <div id="homeRecent"></div>
      <aside class="stk" id="stickies" aria-label="便利贴"></aside>
    </div>
  </div>`;
  bindComposer('note');
  applyMode();
  loadModels();
  if (!state.openEntryId) $('#input').focus({ preventScroll: true });
}

async function paintHome() {
  const date = today();
  const [, day, sop] = await Promise.all([refreshSide(), api(`/api/day?date=${date}`), api(`/api/sop?date=${date}`)]);
  const meta = $('#homeMeta');
  if (state.route?.name !== 'home' || !meta) return;
  const o = state.overview;
  const g = o.organizer;
  const sopDone = sop.daily.filter((x) => x.done_at).length;
  $('#homeHi').textContent = greeting();
  meta.innerHTML = `<div class="home-stats">
      <a href="#/day">今天记了 <b>${day.entries.length}</b> 条</a>
      <a href="#/todos">待办 <b>${todoTotal(o)}</b> 件${o.todos.overdue.length ? `<span class="over">，${o.todos.overdue.length} 件过期</span>` : ''}${o.todos.proposed?.length ? `<span class="over">，${o.todos.proposed.length} 件等你批</span>` : ''}</a>
      ${o.focus?.active ? `<a href="#/focus">主线 <b>${o.focus.active}</b> 件在推进${o.focus.verify ? `<span class="now">，${o.focus.verify} 件等你验证</span>` : ''}</a>` : ''}
      ${sop.daily.length ? `<a href="#/day">今天的 SOP <b>${sopDone}</b>/${sop.daily.length}</a>` : ''}
    </div>
    <div class="home-org" title="自动整理">${g.running ? '<span class="pending-dot"></span>' : ''}${esc(organizeText(g))}</div>`;
  const cards = state.recent.slice(0, 4).map((e) => insCard(e, date)).join('');
  $('#homeRecent').innerHTML = `<div class="home-h"><span>最近的记录</span><a href="#/archive">查看全部</a></div>
    ${cards ? `<div class="home-cards">${cards}</div>` : '<div class="none">还没有记录，上面写一句就算开始</div>'}`;
  if (typeof paintStickies === 'function') paintStickies(); // 便利贴在 stickies.js
}

async function renderHome() {
  const fresh = state.route?.name !== 'home' || !$('.home');
  state.route = { name: 'home' };
  setTab('home');
  if (fresh) homeFrame();
  await paintHome();
}

// ---------- 今天/某天 ----------
function dayFrame(date) {
  view.innerHTML = `<div class="today">
    <section class="band">
      <div class="band-dial">${dialMarkup()}</div>
      <div class="band-mid">
        <div class="band-date">
          <a class="round" id="dialPrev" title="前一天（←）" aria-label="前一天">${chev(-1)}</a>
          <span id="bandDate"></span>
          <a class="round" id="dialNext" title="后一天（→）" aria-label="后一天">${chev(1)}</a>
          <a class="text-btn" id="bandBack" href="#/day" hidden>回到今天</a>
        </div>
        <h1 class="headline" id="headline">&nbsp;</h1>
        <p class="legend" id="legend"></p>
      </div>
      <div class="band-mini" id="mini"></div>
    </section>
    <div class="board">
      <section class="col col-in">
        <div class="col-h" id="inHead"></div>
        <div class="composer" id="composer">
          <div class="thumbs" id="attach" hidden></div>
          <textarea id="input" rows="1" placeholder="粘贴或拖图进来，页面任意位置按 ⌘V 也行" aria-label="记录内容"></textarea>
          <div class="fold"><div><div class="row">
            <span class="hint" id="hint"></span>
            <span class="grow"></span>
            <button class="btn primary small" id="saveBtn">记下</button>
          </div></div></div>
        </div>
        <div id="dayBody"></div>
      </section>
      <section class="col col-sop">
        <div id="sopPanel"></div>
        <div class="sub" id="todoPanel"></div>
        <div class="sub" id="decisionPanel"></div>
        <div class="sub" id="status"></div>
      </section>
      <section class="col col-done" id="doneCol"></section>
    </div>
  </div>`;
  if (!state.introDone) {
    state.introDone = true;
    const dial = $('#dial');
    dial.classList.add('intro');
    setTimeout(() => dial.classList.remove('intro'), 1900);
  }
  bindComposer();
  updateHint(date);
}

// 首页、今天页、对话页共用一套输入框逻辑。记录的草稿在首页和今天页之间不丢，对话页的草稿单独存
function bindComposer(draft = 'note') {
  const input = $('#input');
  $('#composer').dataset.draft = draft;
  input.value = drafts[draft];
  input.addEventListener('input', () => {
    drafts[draft] = input.value;
    autosize(input);
    updateMention(input);
  });
  input.addEventListener('blur', () => setTimeout(() => document.activeElement !== input && closeMention(), 120));
  input.addEventListener('keydown', (ev) => {
    if (mentionKey(ev)) return;
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      submitComposer();
    }
  });
  $('#saveBtn').addEventListener('click', () => ($('#saveBtn').dataset.stop ? stopChat() : submitComposer()));
  $('#pickBtn')?.addEventListener('click', () => $('#pick').click());
  $('#atBtn')?.addEventListener('click', () => {
    // 光标前不是空白就先补个空格，免得和前面的字连成邮箱样子
    const before = input.value.slice(0, input.selectionStart);
    input.focus();
    input.setRangeText(before && !/\s$/.test(before) ? ' @' : '@', input.selectionStart, input.selectionEnd, 'end');
    input.dispatchEvent(new Event('input'));
  });
  $('#pick')?.addEventListener('change', async (ev) => {
    const picked = [...ev.target.files];
    ev.target.value = '';
    await addAttach(picked);
    $('#input')?.focus();
  });
  autosize(input);
  renderAttach();
}

// ---------- @ 记录 ----------
// 首页（两种模式都行，选了就切到问 Agent）和对话页的输入框里打 @，弹出记录搜索；选中的变成输入框上方的标签，发送时附给 Agent
const mention = { open: false, items: [], sel: 0, start: -1, q: '', seq: 0 };
const mentionAllowed = () => {
  const c = $('#composer');
  return Boolean(c && (c.dataset.mode === 'chat' || c.querySelector('.mode')));
};
/** 光标前紧挨着的 @词；@ 前面是字母数字（像邮箱）不算 */
function mentionAt(input) {
  const before = input.value.slice(0, input.selectionStart);
  const m = before.match(/(^|[^\w.+-])@([^\s@]{0,24})$/);
  return m ? { q: m[2], start: before.length - m[2].length - 1 } : null;
}
async function updateMention(input) {
  const at = mentionAllowed() && input.selectionStart === input.selectionEnd ? mentionAt(input) : null;
  if (!at) return closeMention();
  Object.assign(mention, { start: at.start, q: at.q });
  const seq = ++mention.seq;
  let d;
  try {
    d = await api(`/api/mention?q=${encodeURIComponent(at.q)}`);
  } catch {
    return;
  }
  if (seq !== mention.seq || !$('#composer')) return;
  Object.assign(mention, { open: true, sel: 0, items: d.entries.filter((e) => !state.refs.some((r) => r.id === e.id)) });
  renderMention();
}
function renderMention() {
  const c = $('#composer');
  if (!c) return;
  let el = $('#mention');
  if (!el) {
    c.insertAdjacentHTML('beforeend', '<div class="mention" id="mention" role="listbox" aria-label="选一条记录"></div>');
    el = $('#mention');
    // mousedown 不抢输入框的焦点
    el.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      const row = ev.target.closest('[data-mention]');
      if (row) pickMention(Number(row.dataset.mention));
    });
  }
  const meta = (e) => [fmtDay(e.date), e.type, e.project].filter(Boolean).map(esc).join(' · ');
  el.innerHTML = `<div class="mention-h">${mention.q ? `搜“${esc(mention.q)}”` : '最近的记录'} · 选几条让 Agent 分析</div>${
    mention.items.length
      ? mention.items.map((e, i) => `<button type="button" class="mention-row${i === mention.sel ? ' on' : ''}" data-mention="${i}" role="option" aria-selected="${i === mention.sel}"><span class="t">${esc(e.title)}</span>${e.images ? IMG_ICON : ''}<span class="m">${meta(e)}</span></button>`).join('')
      : `<div class="mention-none">没找到${mention.q ? `含“${esc(mention.q)}”的` : ''}记录${state.refs.length ? '（已选的不再列出）' : ''}</div>`
  }<div class="mention-f">↑↓ 选择 · Enter 确认 · Esc 关闭</div>`;
  el.querySelector('.mention-row.on')?.scrollIntoView({ block: 'nearest' });
}
function closeMention() {
  mention.seq++;
  mention.open = false;
  $('#mention')?.remove();
}
/** 弹窗开着时接管方向键、回车、Tab、Esc；返回 true 表示已处理 */
function mentionKey(ev) {
  if (!mention.open || !$('#mention') || ev.isComposing) return false;
  const n = mention.items.length;
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    if (!n) return false;
    mention.sel = (mention.sel + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n;
  } else if ((ev.key === 'Enter' || ev.key === 'Tab') && n && !ev.shiftKey) {
    pickMention(mention.sel);
  } else if (ev.key === 'Escape') {
    closeMention();
  } else return false;
  ev.preventDefault();
  if (mention.open) renderMention();
  return true;
}
function pickMention(i) {
  const e = mention.items[i];
  const input = $('#input');
  if (!e || !input) return;
  input.setRangeText('', mention.start, input.selectionStart, 'end');
  closeMention();
  if (state.refs.length >= 5) toast('一次最多 @ 5 条记录');
  else state.refs.push({ id: e.id, title: e.title });
  // 首页记录模式下 @ 记录，多半是想问 Agent
  if ($('#composer .mode') && state.mode !== 'chat') {
    state.mode = 'chat';
    applyMode();
  }
  input.dispatchEvent(new Event('input'));
  renderAttach();
  input.focus();
}

const drafts = { note: '', chat: '' };
const composerMode = () => $('#composer')?.dataset.mode || 'note';

/** 首页输入框在“记录”和“问 Agent”之间切换 */
function applyMode() {
  const c = $('#composer');
  if (!c?.querySelector('.mode')) return;
  const chat = state.mode === 'chat';
  c.dataset.mode = state.mode;
  c.querySelectorAll('[data-set-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.setMode === state.mode)));
  const input = $('#input');
  input.placeholder = chat ? '问 Agent，比如“这周官网改版推进到哪了？”' : '随手记点什么？文字、链接、截图都行';
  input.setAttribute('aria-label', chat ? '问 Agent' : '记录内容');
  const hint = $('#homeHint');
  hint.textContent = chat ? `Enter 发给 ${aiName()}。输入 @ 选记录让它分析，截图、md 文件都能拖进来` : 'Enter 记下，Shift+Enter 换行，图片、md 文件都能拖进来，@ 记录可以问 Agent';
  hint.title = hint.textContent;
  $('#saveBtn').textContent = chat ? '发送' : '记下';
  // 换模型只对问 Agent 有用，记录模式收起来
  const pick = $('.chat-model', c);
  if (pick) {
    pick.hidden = !chat;
    if (!chat) pick.open = false;
  }
  renderAttach();
}
function syncComposer() {
  const c = $('#composer');
  const i = $('#input');
  if (c && i) c.classList.toggle('has', Boolean(i.value.trim()) || state.attach.length > 0 || state.refs.length > 0);
}
function autosize(t) {
  syncComposer();
  if (!t.value) {
    t.style.height = '';
    return;
  }
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight, 240)}px`;
}

function updateHint(date) {
  const el = $('#hint');
  if (!el) return;
  el.textContent = date === today() ? 'Enter 保存，Shift+Enter 换行，图片可以直接拖进来' : `会记到今天，并归到 ${fmtDay(date)}`;
}

/** 用一句人话说清这一天，代替一排数字卡片 */
function paintHeadline() {
  const el = $('#headline');
  if (!el) return;
  const date = state.route?.date;
  const t0 = today();
  const isToday = date === t0;
  const o = state.overview;
  const d = state.day;
  const s = state.sop;
  const entries = d?.entries || [];
  const pending = entries.filter((e) => e.status === 'pending').length;
  const act = state.dayAct || [];
  const total = act.reduce((n, p) => n + p.git.length + p.codex.length + p.claude.length, 0);

  const clauses = [];
  if (isToday && o && s) {
    const t = o.todos;
    const open = t.overdue.length + t.today.length + t.upcoming.length + t.undated.length;
    const done = s.daily.filter((x) => x.done_at).length;
    if (s.daily.length) clauses.push(!done ? '今天的 SOP 还没开始' : done === s.daily.length ? '今天的 SOP 都做完了' : `今天的 SOP 做完 ${done} 件`);
    const gate = s.daily.find((x) => x.needs_ok && !x.done_at);
    if (gate) clauses.push(`${esc(gate.label)}在等你点头`);
    if (t.overdue.length) clauses.push(`<a class="over" href="#/todos">${t.overdue.length} 件待办已经过期</a>`);
    else if (t.today.length) clauses.push(`<a href="#/todos">${t.today.length} 件待办今天到期</a>`);
    else if (open) clauses.push(`还有 <a href="#/todos">${open} 件待办</a>`);
    else if (!s.daily.length) clauses.push('待办都清了');
  } else if (!isToday && d) {
    const dueOpen = (d.due || []).filter((x) => !x.done).length;
    if (date > t0) clauses.push(dueOpen ? `这天有 ${dueOpen} 件待办到期` : '这天还没有安排');
    else {
      const commits = act.reduce((n, p) => n + p.git.length, 0);
      const sopDone = (s?.daily || []).filter((x) => x.done_at).length;
      if (entries.length) clauses.push(`这天记了 ${entries.length} 条`);
      if (commits) clauses.push(`${entries.length ? '' : '这天'}提交 ${commits} 次`);
      if (sopDone) clauses.push(`SOP 勾了 ${sopDone} 件`);
      if (dueOpen) clauses.push(`${dueOpen} 件待办到期没做`);
      if (!clauses.length) clauses.push('这天没有留下记录');
    }
  }
  el.innerHTML = clauses.length
    ? clauses.map((c, i) => `<span class="cl">${c}${i === clauses.length - 1 ? '。' : '，'}</span>`).join('')
    : '&nbsp;';

  const legend = $('#legend');
  if (!legend) return;
  const items = [];
  if (d) items.push(`<span><i class="k-dot"></i>手记 ${entries.length} 条</span>`);
  if (state.dayAct) items.push(`<span><i class="k-act"></i>电脑活动 ${total} 次</span>`);
  if (isToday) items.push('<span><i class="k-now"></i>今天已过去的时间</span>');
  if (pending) items.push(`<span>${pending} 条待整理</span>`);
  if (isToday && o?.decisions_total) items.push(`<button data-jump="decisionPanel">${o.decisions_total} 件等你拍板</button>`);
  legend.innerHTML = items.join('');
}

function typeBar(entries) {
  if (!entries.length) return '';
  const counted = {};
  for (const e of entries) {
    const k = e.type || '待整理';
    counted[k] = (counted[k] || 0) + 1;
  }
  const order = [...(state.overview?.types || TYPES_FALLBACK), '待整理'].filter((k) => counted[k]);
  return `<div class="filters">
      <button class="filter ${state.dayFilter ? '' : 'on'}" data-filter="">全部<b>${entries.length}</b></button>
      ${order.map((k) => `<button class="filter ${state.dayFilter === k ? 'on' : ''}" data-filter="${esc(k)}">${esc(k)}<b>${counted[k]}</b></button>`).join('')}
    </div>`;
}

/** 灵感卡片：有图看图，没图看摘要或原文。点开看大图和全文 */
function insCard(e, date) {
  const title = entryTitle(e);
  const img = e.images?.[0];
  const body = e.summary || (e.title ? String(e.text || '').trim() : String(e.text || '').split('\n').slice(1).join('\n').trim());
  const pending = e.status === 'pending';
  const running = state.overview?.organizer?.running;
  const kind = pending ? `<span class="${running ? 'kind shim' : ''}">${running ? '正在整理' : '待整理'}</span>`
    : e.status === 'failed' ? '<span class="kind bad">整理失败</span>'
    : e.type ? `<span>${esc(e.type)}</span>` : '';
  const capDay = String(e.captured_at || '').slice(0, 10);
  const meta = [
    `<time>${capDay === date ? esc(String(e.captured_at).slice(11, 16)) : `记于 ${esc(shortDay(capDay))}`}</time>`,
    kind,
    e.project && `<span>${esc(e.project)}</span>`,
    e.sensitive && '<span title="检测到疑似密钥，这里已遮住，点开才显示原文">含敏感内容</span>',
  ].filter(Boolean).join('');
  return `<article class="ins ${pending ? 'pending' : ''}" data-open="${esc(e.id)}">
    ${img
      ? `<div class="ins-img"><img loading="lazy" src="${assetUrl(img)}" alt="">${e.images.length > 1 ? `<span class="ins-n">${e.images.length} 张</span>` : ''}</div><div class="ins-t">${esc(title)}</div>`
      : body
        ? `<div class="ins-q"><span>${esc(body)}</span></div><div class="ins-t">${esc(title)}</div>`
        : `<div class="ins-q solo"><span>${esc(title)}</span></div>`}
    <div class="ins-m">${meta}</div>
  </article>`;
}

function paintDayBody(date) {
  const body = $('#dayBody');
  const data = state.day;
  if (!body || !data) return;
  const isToday = date === today();
  const total = state.overview?.entries_total;
  $('#inHead').innerHTML = `<h2>${isToday ? '今天' : '这天'}扔进来 <b>${data.entries.length}</b> 条</h2>${total ? `<a href="#/archive">全部 ${total} 条</a>` : ''}`;
  // 筛选的类型被删光后回到全部，不要显示成“这天没有手记”
  if (state.dayFilter && !data.entries.some((e) => (e.type || '待整理') === state.dayFilter)) state.dayFilter = null;
  const list = state.dayFilter ? data.entries.filter((e) => (e.type || '待整理') === state.dayFilter) : data.entries;
  body.innerHTML = `
    ${typeBar(data.entries)}
    ${list.length
      ? `<div class="ins-grid">${list.map((e) => insCard(e, date)).join('')}</div>`
      : `<div class="empty"><b>${isToday ? '今天还没扔东西进来' : '这天没有手记'}</b>按 ⌘V 粘贴，或者在 Grok 里说「记一下」</div>`}`;

  // 新记的一条滑进来；整理完成的一条淡入新标题。第一次打开这天时不播放。
  const prev = state.seen?.date === date ? state.seen : null;
  const fresh = new Set();
  if (prev) {
    body.querySelectorAll('.ins[data-open]').forEach((el) => {
      const id = el.dataset.open;
      if (!prev.ids.has(id)) {
        el.classList.add('fresh');
        fresh.add(id);
      } else if (prev.pending.has(id) && !el.classList.contains('pending')) {
        el.classList.add('settled');
      }
    });
  }
  state.seen = {
    date,
    ids: new Set(data.entries.map((e) => e.id)),
    pending: new Set(data.entries.filter((e) => e.status === 'pending').map((e) => e.id)),
  };
  hotId = null;
  $('#dial')?.classList.remove('peek');
  paintDialMarks(date, fresh);
}

// ---------- SOP：清单来自井然管家，勾选记在 jr-agent 自己这里 ----------
function sopRow(x, editable) {
  const at = !x.done_at ? '' : x.freq === 'weekly' ? shortDay(x.done_at.slice(0, 10)) : x.done_at.slice(11, 16);
  const who = [x.owner, x.remark].filter(Boolean).join(' · ');
  const side = [
    at && `<time>${esc(at)}</time>`,
    !x.done_at && x.needs_ok && '<span class="gate">等你点头</span>',
    x.link && `<a href="${esc(x.link)}" target="_blank" rel="noopener noreferrer" title="${esc(x.link_name || x.link)}">打开</a>`,
  ].filter(Boolean).join('');
  return `<label class="sop-row ${x.done_at ? 'done' : ''}" data-stop>
    <input class="check" type="checkbox" data-sop="${esc(x.label)}" ${x.done_at ? 'checked' : ''} ${editable ? '' : 'disabled'} aria-label="做完了：${esc(x.label)}">
    <span class="sop-x"><span class="sop-n">${esc(x.label)}</span>${who ? `<span class="sop-w">${esc(who)}</span>` : ''}</span>
    <span class="sop-r">${side}</span>
  </label>`;
}

function paintSop() {
  const el = $('#sopPanel');
  if (!el) return;
  const s = state.sop;
  if (!s) {
    el.innerHTML = '<div class="col-h"><h2>今天的 SOP</h2></div>';
    return;
  }
  const n = (list) => list.filter((x) => x.done_at).length;
  el.innerHTML = `<div class="col-h"><h2>${s.date === today() ? '今天' : '这天'}的 SOP <b>${n(s.daily)}</b>/${s.daily.length}</h2><a href="#/sop">看历史</a></div>
    ${s.daily.map((x) => sopRow(x, s.editable)).join('') || '<div class="none">没读到 SOP 清单</div>'}
    ${s.weekly.length ? `<div class="side-h sub-h">这周<span>${n(s.weekly)}/${s.weekly.length}</span></div>${s.weekly.map((x) => sopRow(x, s.editable)).join('')}` : ''}
    ${s.editable ? '' : '<div class="none">还没到这一天，到了才能勾</div>'}`;
}

async function toggleSop(t) {
  const row = t.closest('.sop-row');
  row?.classList.toggle('done', t.checked);
  try {
    await api('/api/sop', { method: 'POST', body: { label: t.dataset.sop, date: state.route?.date, done: t.checked } });
    refreshSoon();
  } catch (err) {
    t.checked = !t.checked;
    row?.classList.toggle('done', t.checked);
    toast(err.message);
  }
}

function paintTodos() {
  const el = $('#todoPanel');
  const o = state.overview;
  if (!el || !o) return;
  const t = o.todos;
  const open = t.overdue.length + t.today.length + t.upcoming.length + t.undated.length;
  const isToday = state.route?.date === today();
  const rows = isToday ? [...t.overdue, ...t.today, ...t.upcoming, ...t.undated].slice(0, 6) : state.day?.due || [];
  el.innerHTML = `<div class="side-h">${isToday ? `还有 ${open} 件待办` : `这天到期 ${rows.length} 件`}<a href="#/todos">全部待办 ${open}</a></div>
    ${rows.length ? rows.map((x) => `<div class="todo-row ${x.done ? 'done' : ''}">
      <input class="check" type="checkbox" data-task="${esc(x.id)}" ${x.done ? 'checked' : ''} aria-label="完成">
      <a href="${x.entry_id ? `#/entry/${esc(x.entry_id)}` : '#/todos'}">${esc(x.text)}${dueLabel(x.due)}${taskChips(x)}</a>
    </div>`).join('') : `<div class="none">${isToday ? '没有未完成的待办' : '这天没有到期的待办'}</div>`}`;
}

// ---------- 做了什么：提交和勾完的才算做了，只开了会话单独说 ----------
const clock = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(+d) ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function doneRows(date) {
  const rows = [];
  for (const p of state.dayAct || []) {
    for (const r of p.git) rows.push({ at: r.time, what: r.title, who: `${r.short} · 提交`, side: 'agent', done: true });
    const talk = (r, name) => rows.push({ at: r.time, what: r.title, who: `${r.short} · ${name} 会话${r.note === '最后活动' ? '，继续' : ''}`, side: 'agent' });
    p.codex.forEach((r) => talk(r, 'Codex'));
    p.claude.forEach((r) => talk(r, 'Claude'));
  }
  // 每天的项算在所属那天（可以补勾），每周的项算在实际勾选的那天，和日历一致
  const ticked = [...(state.sop?.daily || []).filter((x) => x.done_at), ...(state.sop?.weekly || []).filter((x) => x.done_at?.slice(0, 10) === date)];
  for (const x of ticked) rows.push({ at: x.done_at, what: x.label, who: x.freq === 'weekly' ? 'SOP 这周 · 手动勾选' : 'SOP · 手动勾选', side: 'me', done: true });
  for (const x of state.day?.done_todos || []) {
    const me = !x.done_by || x.done_by === '我';
    rows.push({ at: x.done_at, what: x.text, who: me ? '待办 · 手动勾选' : `待办 · ${x.done_by} 做完`, side: me ? 'me' : 'agent', done: true });
  }
  // 做完的排前面，只开过的会话跟在后面
  return rows.sort((a, b) => Number(b.done || 0) - Number(a.done || 0) || new Date(b.at) - new Date(a.at));
}

function paintDone() {
  const el = $('#doneCol');
  if (!el) return;
  const date = state.route?.date;
  const all = doneRows(date);
  const doneN = all.filter((r) => r.done).length;
  const talks = all.length - doneN;
  const list = state.doneWho === 'all' ? all : all.filter((r) => r.side === state.doneWho);
  const shown = state.doneAll ? list : list.slice(0, 12);
  const seg = [['all', '全部'], ['me', '我'], ['agent', 'Agent']]
    .map(([k, name]) => `<button class="${state.doneWho === k ? 'on' : ''}" data-who="${k}">${name}</button>`).join('');
  const none = !state.dayAct ? '正在读电脑活动…' : state.doneWho === 'me' ? '还没有勾过 SOP 或待办' : '这天电脑上没有动静';
  el.innerHTML = `<div class="col-h"><h2>${date === today() ? '今天' : '这天'}做了 <b>${doneN}</b> 件</h2><div class="seg">${seg}</div></div>
    ${talks ? `<p class="col-note">另有 ${talks} 个会话，开着不算做完</p>` : ''}
    ${shown.length ? shown.map((r) => `<div class="dr ${r.done ? '' : 'talk'}">
      <time>${esc(clock(r.at))}</time>
      <div><span class="what">${esc(r.what)}</span><span class="who">${esc(r.who)}</span></div>
    </div>`).join('') : `<div class="none">${none}</div>`}
    ${list.length > shown.length ? `<button class="text-btn more-btn" data-done-more>还有 ${list.length - shown.length} 条</button>` : ''}`;
}

async function renderDay(date) {
  if (state.route?.date !== date) {
    state.dayFilter = null;
    state.day = null;
    state.dayAct = null;
    state.sop = null;
    state.doneAll = false;
  }
  state.viewDate = date;
  state.miniYm = state.miniYm && state.route?.name === 'day' && state.route?.date === date ? state.miniYm : ymOf(date);
  state.route = { name: 'day', date };
  setTab(date === today() ? 'day' : 'month');
  if (!$('#dayBody')) dayFrame(date);
  else if (!state.day) $('#dayBody').innerHTML = '';
  paintDialDate(date);
  if (!state.day) paintDialMarks(date);
  updateHint(date);
  paintHeadline();
  paintSop();
  paintDone();
  await Promise.all([loadDayBody(date), renderMini(date), renderOverview()]);
}

async function loadDayBody(date) {
  const [data, sop] = await Promise.all([api(`/api/day?date=${date}`), api(`/api/sop?date=${date}`)]);
  if (state.route?.date !== date) return;
  state.day = data;
  state.sop = sop;
  paintDayBody(date);
  paintSop();
  paintTodos();
  paintDone();
  paintHeadline();
  api(`/api/day/activity?date=${date}`).then((a) => {
    if (state.route?.date !== date) return;
    state.dayAct = a.projects;
    paintDone();
    paintDialMarks(date);
    paintHeadline();
  }).catch(() => {});
}

async function renderMini(selected) {
  const el = $('#mini');
  if (!el) return;
  const ym = state.miniYm || ymOf(selected);
  const data = await api(`/api/month?ym=${ym}`);
  const [y, m] = ym.split('-');
  const paint = (activity = {}) => {
    if (!$('#mini')) return;
    const t = today();
    el.innerHTML = `<div class="mini-head">
        <button data-mini="-1" aria-label="上个月">${chev(-1)}</button>
        <a href="#/month/${ym}" title="打开日历">${y} 年 ${Number(m)} 月</a>
        <button data-mini="1" aria-label="下个月">${chev(1)}</button>
        <span class="grow"></span><a class="mini-all" href="#/month/${ym}">看整月</a>
      </div>
      <div class="mini">
        ${'一二三四五六日'.split('').map((w) => `<span class="wk">${w}</span>`).join('')}
        ${monthCells(ym).map((c) => {
          const d = data.days[c.date];
          const has = d && (d.entries.length || d.due.length);
          const act = activity[c.date];
          const cls = [c.other && 'other', has && 'has', c.date === t && 'today', c.date === selected && 'sel'].filter(Boolean).join(' ');
          return `<a class="${cls}" href="#/day/${c.date}">${c.n}${has ? '<i></i>' : act ? '<i class="act"></i>' : ''}</a>`;
        }).join('')}
      </div>`;
  };
  paint();
  api(`/api/month/activity?ym=${ym}`).then((a) => {
    if ((state.miniYm || ymOf(selected)) === ym) paint(a.days);
  }).catch(() => {});
}

const organizeText = (g) => (!g.enabled ? `自动整理已关闭${g.pending ? `，${g.pending} 条未整理` : ''}`
  : g.running ? '正在整理…'
  : g.capped ? '今天的整理次数到上限了，明天继续'
  : g.pending ? `${g.pending} 条排队整理中`
  : '全部整理好了');

// ---------- 换模型：能选的是现在这家 AI 能用的那些（Codex 读 ~/.codex/models_cache.json，Claude 是三个别名，API key 是设置里填的） ----------
const EFFORT_CN = { minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高', ultra: '超高' };
const modelName = (id) => state.models?.models.find((m) => m.id === id)?.name || id;

// 换模型的小框：自动整理在“今天”页右侧，对话在输入框里。用的是同一套下拉，改哪个用途看 data-use
const MODEL_HINT = {
  organize: '力度越高越准（比如认出哪件事已经做完），每次更慢、用量更多。改了从下一批开始用',
  chat: '力度越高答得越细，每问更慢、用量更多。只管对话，自动整理在“今天”页单独换。改了从下一问开始用',
  review: '力度越高越细，每次更慢、用量更多。改了从下一次复盘开始用',
};

/** 取一次能用的模型和各用途现在的设置；取到了把页面上的模型名换成好认的 */
function loadModels() {
  state.modelsLoading ||= api('/api/models').then((r) => {
    state.models = r;
    paintModelNames();
  }, () => {}).finally(() => { state.modelsLoading = null; });
  return state.modelsLoading;
}

function paintModelSummary(box, cur) {
  const b = $('summary b', box);
  if (b) b.textContent = modelName(cur.model) || '…';
  const e = $('summary [data-effort]', box);
  if (e) e.textContent = EFFORT_CN[cur.effort] || cur.effort || '';
}

function paintModelNames() {
  document.querySelectorAll('.org-model').forEach((box) => {
    const cur = state.models?.settings[box.dataset.use];
    if (cur) paintModelSummary(box, cur);
  });
  // 对话回复下面写的模型：原来是型号，换成和“换”入口一样的名字
  document.querySelectorAll('[data-model-id]').forEach((el) => { el.textContent = modelName(el.dataset.modelId); });
}

function modelBox(use, cur, sig, cls = '') {
  // 还没接 AI：不显示模型，指去设置（示例里不接 AI，直接说）
  if (state.overview?.setup?.ai === 'none') {
    return state.overview.setup.demo
      ? `<span class="org-model-none ${esc(cls)}">示例里不接 AI</span>`
      : `<a class="org-model-none ${esc(cls)}" href="#/settings">还没接 AI，去设置</a>`;
  }
  // 第一次画时还不知道好认的名字，后台取一次列表，取到了把名字换上
  if (!state.models) loadModels();
  return `<details class="org-model ${esc(cls)}" data-use="${esc(use)}" data-sig="${esc(sig)}">
    <summary><span class="org-model-k">模型</span><b>${esc(modelName(cur.model) || '…')}</b><span>· 思考<span data-effort>${esc(EFFORT_CN[cur.effort] || cur.effort || '')}</span></span><span class="org-model-go">换</span></summary>
    <div class="org-model-body"><span class="org-model-hint">读取能用的模型…</span></div>
  </details>`;
}

/** 对话输入框里的“换”：只管对话用的模型，和自动整理的分开 */
const chatModelBox = () => modelBox('chat', state.models?.settings.chat || { model: '', effort: '' }, '', 'chat-model');

async function paintModelBox(box) {
  const use = box.dataset.use;
  const body = $('.org-model-body', box);
  try {
    state.models = await api('/api/models');
  } catch (err) {
    body.innerHTML = `<span class="org-model-hint">${esc(err.message)}</span>`;
    return;
  }
  const { models, settings } = state.models;
  const cur = settings[use];
  if (!models.length) {
    body.innerHTML = state.models.provider === 'codex'
      ? '<span class="org-model-hint">读不到 Codex 的模型列表。在终端里打开一次 codex，它会把能用的模型存下来</span>'
      : '<span class="org-model-hint">还没有能选的模型。到 <a href="#/settings">设置</a> 里选一家 AI、填好模型</span>';
    return;
  }
  const m = models.find((x) => x.id === cur.model);
  const opts = (m ? models : [{ id: cur.model, name: `${cur.model}（列表里没有了）`, efforts: [cur.effort] }, ...models])
    .map((x) => `<option value="${esc(x.id)}" ${x.id === cur.model ? 'selected' : ''} title="${esc(x.description || '')}">${esc(x.name)}</option>`).join('');
  const desc = (m?.description || '').trim();
  const efforts = (m?.efforts || [cur.effort]).map((e) => `<option value="${esc(e)}" ${e === cur.effort ? 'selected' : ''}>${esc(EFFORT_CN[e] || e)}</option>`).join('');
  body.innerHTML = `<label>模型<select data-model-pick="model">${opts}</select></label>
    <label>思考力度<select data-model-pick="effort">${efforts}</select></label>
    <span class="org-model-hint">${esc(desc)}${desc ? (/[.。!！]$/.test(desc) ? ' ' : '。') : ''}${esc(MODEL_HINT[use] || MODEL_HINT.organize)}</span>`;
  // summary 上的名字换成好认的，力度也跟着换
  paintModelSummary(box, cur);
}

async function pickModel(sel) {
  const box = sel.closest('.org-model');
  const use = box.dataset.use;
  const model = $('[data-model-pick="model"]', box).value;
  // 换了模型就不带力度，让服务端沿用现在的档，新模型没有这档就用它的默认档
  const effort = sel.dataset.modelPick === 'effort' ? sel.value : null;
  box.querySelectorAll('select').forEach((s) => { s.disabled = true; });
  try {
    const { settings } = await api('/api/models', { method: 'PATCH', body: { use, model, effort } });
    const cur = settings[use];
    box.dataset.sig = `${cur.model}|${cur.effort}`;
    await paintModelBox(box);
    toast(`${{ organize: '整理', chat: '对话', review: '复盘' }[use] || ''}改用 ${modelName(cur.model)} · 思考${EFFORT_CN[cur.effort] || cur.effort}`);
    refreshSoon();
  } catch (err) {
    toast(err.message);
    await paintModelBox(box);
  }
}

// details 的 toggle 不冒泡，只能在捕获阶段接
document.addEventListener('toggle', (ev) => {
  if (ev.target.matches?.('details.org-model') && ev.target.open) paintModelBox(ev.target);
}, true);

async function renderOverview() {
  const o = await api('/api/overview');
  state.overview = o;
  $('#todoCount').textContent = todoTotal(o) || '';
  $('#lessonCount').textContent = lessonPending(o) || '';
  $('#mailCount').textContent = o.mail?.pending || '';
  paintHeadline();

  const status = $('#status');
  if (status) {
    const g = o.organizer;
    // 换模型那块正打开着、模型也没变的话原样留着，别让整理进度一刷新就把下拉框收掉
    const keep = $('.org-model', status);
    const sig = `${g.model}|${g.effort}`;
    status.innerHTML = `<div class="side-h">自动整理</div>
      <div class="status-line ${g.running ? 'busy' : ''}">${g.running ? '<span class="pending-dot"></span>' : ''}${esc(organizeText(g))}</div>
      <div class="status-meta">今天用了 ${g.usage.calls} / ${g.cap} 次，约 ${esc(fmtTok(g.usage.input + g.usage.output))} token</div>
      <div class="org-model-slot"></div>
      ${g.failed ? `<div class="status-bad">${g.failed} 条整理失败，点开那条可以重试</div>` : ''}
      ${g.lastError ? `<div class="err-box">${esc(g.lastError)}</div>` : ''}
      ${g.enabled && g.pending && !g.running ? '<button class="text-btn" data-flush>现在就整理</button>' : ''}`;
    const slot = $('.org-model-slot', status);
    if (keep && keep.dataset.sig === sig) slot.replaceWith(keep);
    else slot.outerHTML = modelBox('organize', g, sig);
  }

  paintTodos();

  const dec = $('#decisionPanel');
  if (dec) {
    // 只露出最久的 4 件，其余收起来，不让它抢当天的注意力
    const item = (d) => `<div class="dec">
        ${esc(d.summary)}
        <div class="p">${d.project ? `<span>${esc(d.project)}</span>` : ''}${d.days_open != null ? `<span>等了 ${d.days_open} 天</span>` : ''}</div>
      </div>`;
    const rest = o.decisions.slice(4);
    const wasOpen = $('.dec-more', dec)?.open;
    dec.innerHTML = `<div class="side-h">待拍板<span>${o.decisions_total} 件</span></div>
      ${o.decisions.length ? o.decisions.slice(0, 4).map(item).join('') : '<div class="none">没有待拍板</div>'}
      ${rest.length ? `<details class="dec-more" ${wasOpen ? 'open' : ''}><summary>再看 ${rest.length} 件</summary>${rest.map(item).join('')}</details>` : ''}`;
  }
  return o;
}

// ---------- 日历：默认按项目看，一行一个项目、一格一天，看这个月重心在哪、哪天推进了什么；也能切回按天的月历 ----------
const calDayLabel = (date) => {
  const d = parseDate(date);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
};
/** 一格的深浅：动静 = 提交 + 会话 + 记录 + 勾完的待办 */
const calHeat = (n) => (n >= 20 ? 4 : n >= 8 ? 3 : n >= 3 ? 2 : n > 0 ? 1 : 0);
const calView = () => (pref.get('jot.calView') === 'day' ? 'day' : 'proj');
const calClip = (s, n = 38) => (s.length > n ? `${s.slice(0, n)}…` : s);
const CAL_FEW = 3; // 这个月只动了一两下的项目先收起来
const calOther = '没归项目的文件夹';

function monthDates(ym) {
  const [y, m] = ym.split('-').map(Number);
  return Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => `${ym}-${pad(i + 1)}`);
}

function calCounts(x) {
  const done = Array.isArray(x.done) ? x.done.length : x.done;
  return [x.git && `提交 ${x.git}`, x.sessions && `会话 ${x.sessions}`, x.notes && `记 ${x.notes}`, done && `完成 ${done}`].filter(Boolean).join(' · ');
}

function calSummary(ym, data) {
  const t = today();
  const month = Number(ym.slice(5));
  if (!data) return { head: ym > ymOf(t) ? `${month} 月还没到。` : `正在读 ${month} 月的记录…`, sub: '' };
  if (ym > ymOf(t)) return { head: `${month} 月还没到。`, sub: data.due.length ? `已经有 ${data.due.length} 件待办定在这个月。` : '' };
  const live = data.projects.filter((p) => !p.other && p.n);
  const { commits, sessions, notes, done } = data.totals;
  if (!live.length && !commits && !sessions && !notes) return { head: `${month} 月没有留下记录。`, sub: '' };
  const when = ym === ymOf(t) ? `${month} 月到今天` : `${month} 月`;
  if (!live.length) return { head: `${when}的提交和会话都不在已有项目里。`, sub: '到项目页把文件夹归进项目，这里就按项目排开。' };
  const head = live.length === 1
    ? `${when}只动了 ${live[0].name}。`
    : `${when}动了 ${live.length} 个项目，主力是 ${live.slice(0, 3).map((p) => p.name).join('、')}。`;
  // 上半月、下半月各自动得最多的项目：看重心有没有挪
  const sum = (p, from, to) => Object.entries(p.cells).reduce((a, [d, c]) => a + (d >= from && d <= to ? c.n : 0), 0);
  const lead = (from, to) => live.map((p) => [p, sum(p, from, to)]).filter(([, n]) => n).sort((a, b) => b[1] - a[1])[0]?.[0];
  const a = lead(`${ym}-01`, `${ym}-15`);
  const b = lead(`${ym}-16`, `${ym}-31`);
  const total = live.reduce((s, p) => s + p.n, 0);
  const one = a || b;
  const shift = a && b && a !== b
    ? `上半月主要在 ${a.name}，下半月转到 ${b.name}。`
    : one ? `${one.name} 占了这个月动静的 ${Math.round((one.n / total) * 100)}%。` : '';
  const over = data.due.filter((x) => x.over).length;
  const ahead = data.due.length - over;
  const tasks = [done && `勾完 ${done} 件待办`, over && `${over} 件过了日期还没做`, ahead && `还有 ${ahead} 件这个月到期`].filter(Boolean).join('，');
  return { head, sub: shift + (tasks ? `${tasks}。` : '') };
}

/** 页头那一行：只放数；原来那两句（主力是谁、重心挪没挪）放到悬停里 */
function calLede(ym, data) {
  const { head, sub } = calSummary(ym, data);
  const t = today();
  const live = data && ym <= ymOf(t) ? data.projects.filter((p) => !p.other && p.n) : [];
  if (!live.length) return { html: esc(head), tip: sub };
  const month = Number(ym.slice(5));
  const { commits, done } = data.totals;
  const over = data.due.filter((x) => x.over).length;
  return {
    html: `${ym === ymOf(t) ? `${month} 月到今天` : `${month} 月`}动了 <b>${live.length}</b> 个项目${commits ? `，<b>${kbN(commits)}</b> 次提交` : ''}${done ? `，勾完 <b>${done}</b> 件待办` : ''}${over ? `，<b class="over">${over}</b> 件过期` : ''}。`,
    tip: head + sub,
  };
}

/** 按项目：一行一个项目，一格一天 */
function calBoard(ym, data, t) {
  const dates = monthDates(ym);
  const wd = (d) => (parseDate(d).getDay() + 6) % 7;
  const col = (d) => [wd(d) === 0 && 'wk', wd(d) >= 5 && 'we', d === t && 'now', d > t && 'fut', d === state.calFocus && 'pick'].filter(Boolean).join(' ');
  // 靠两头的格子，提示往里开，不出屏
  const side = (i) => (i >= dates.length - 7 ? ' tr' : i < 5 ? ' tl' : '');

  const head = `<div class="pb-row pb-hd" aria-hidden="true">
    <span class="pb-l"></span>
    ${dates.map((d) => `<span class="pb-dn ${col(d)}">${d === t ? `<b>${Number(d.slice(8))}</b>` : Number(d.slice(8))}</span>`).join('')}
    <span class="pb-r">这个月</span>
  </div>`;

  const max = Math.max(1, ...dates.map((d) => data.days[d]?.n || 0));
  const bars = dates.map((d, i) => {
    const x = data.days[d];
    if (!x?.n) return `<span class="pb-bar ${col(d)}"></span>`;
    const tip = `${calDayLabel(d)} · 全部\n${calCounts(x)}`;
    return `<a class="pb-bar ${col(d)}${side(i)}" href="#/day/${d}" data-tip="${esc(tip)}" aria-label="${esc(tip)}"><i style="height:${Math.max(3, Math.round((x.n / max) * 34))}px"></i></a>`;
  }).join('');
  const all = `<div class="pb-row pb-all">
    <span class="pb-l"><span class="pb-nm">每天合计</span><span class="pb-sub">柱子越高那天越忙，点开看那天的全部</span></span>
    ${bars}
    <span class="pb-r"><span><b>${data.totals.commits}</b> 次提交</span>${data.totals.done ? `<span>勾完 ${data.totals.done} 件</span>` : ''}</span>
  </div>`;

  const row = (p) => {
    const name = p.other ? calOther : p.name;
    const label = p.other
      ? `<a class="pb-nm" href="#/projects" title="到项目页把它们归进项目">${calOther}</a><span class="pb-sub" title="${esc(p.folders.join('、'))}">${esc(p.folders.slice(0, 3).join('、'))}${p.folders.length > 3 ? ` 等 ${p.folders.length} 个` : ''}</span>`
      : `<a class="pb-nm" href="${pjHref(p.name)}">${esc(p.name)}</a>${p.next ? `<span class="pb-sub" title="${esc(p.next.text)}">下一步：${esc(p.next.text)}</span>` : ''}`;
    const cells = dates.map((d, i) => {
      const c = p.cells[d];
      const due = c?.due.length ? (c.due.some((x) => x.over) ? ' due over' : ' due') : '';
      if (!c || (!c.n && !due)) return `<span class="pb-c ${col(d)}"></span>`;
      const lines = [`${calDayLabel(d)} · ${name}`];
      if (c.n) lines.push(calCounts(c));
      if (c.top) lines.push(`最后一次提交：${calClip(c.top)}`);
      c.done.slice(0, 3).forEach((x) => lines.push(`✓ ${calClip(x)}`));
      if (c.done.length > 3) lines.push(`还勾完 ${c.done.length - 3} 件`);
      c.due.forEach((x) => lines.push(`○ ${calClip(x.text)}${x.over ? '（过期了）' : ''}`));
      return `<a class="pb-c l${calHeat(c.n)} ${col(d)}${due}${side(i)}" href="#/day/${d}" data-tip="${esc(lines.join('\n'))}" aria-label="${esc(lines.join('，'))}"></a>`;
    }).join('');
    const main = p.git ? `<b>${p.git}</b> 次提交` : p.sessions ? `<b>${p.sessions}</b> 个会话` : `<b>${p.notes}</b> 条记录`;
    const sub = p.done ? `勾完 ${p.done} 件` : '';
    return `<div class="pb-row${p.other ? ' other' : ''}${yrKey(p) === state.calPick ? ' pick' : ''}">
      <span class="pb-l">${label}</span>${cells}
      <span class="pb-r"><span>${main}</span>${sub ? `<span>${sub}</span>` : ''}</span>
    </div>`;
  };

  const hasDue = (p) => Object.values(p.cells).some((c) => c.due.length);
  const main = data.projects.filter((p) => !p.other && (p.n > CAL_FEW || hasDue(p)));
  const few = data.projects.filter((p) => !p.other && !main.includes(p));
  const other = data.projects.find((p) => p.other);
  const fewBox = few.length ? `<details class="pb-few"${state.calFewOpen ? ' open' : ''}>
      <summary>还有 ${few.length} 个项目这个月只动了一两下：${esc(few.map((p) => p.name).join('、'))}</summary>
      ${few.map(row).join('')}
    </details>` : '';
  const empty = !main.length && !few.length && !other ? '<div class="pb-row pb-empty"><span class="none">这个月还没有项目动过。</span></div>' : '';

  return `<div class="pb-wrap"><div class="pb" style="--n:${dates.length}">
    ${head}${all}${main.map(row).join('')}${fewBox}${other ? row(other) : ''}${empty}
  </div></div>
  ${calLow(data)}`;
}

/** 看板下面：这个月勾完了什么（按项目），到期没做的，没动的项目 */
function calLow(data) {
  const groups = [];
  for (const x of data.done) {
    const last = groups.at(-1);
    if (last && last.project === x.project) last.items.push(x);
    else groups.push({ project: x.project, items: [x] });
  }
  const day = (d) => `${Number(d.slice(8))} 日`;
  const item = (x, extra = '') => `<a class="pb-it${x.over ? ' over' : ''}" href="${x.entry_id ? `#/entry/${esc(x.entry_id)}` : '#/todos'}">
      <time>${day(x.date)}</time><span>${esc(x.text)}</span>${extra}
    </a>`;
  const done = groups.length
    ? `<div class="pb-groups">${groups.map((g) => `<div class="pb-g">
        <div class="pb-gh">${g.project ? `<a href="${pjHref(g.project)}">${esc(g.project)}</a>` : '<span>没归项目</span>'}<span class="n">${g.items.length}</span></div>
        ${g.items.slice(0, 4).map((x) => item(x)).join('')}
        ${g.items.length > 4 ? `<details class="pb-gm"><summary>还有 ${g.items.length - 4} 件</summary>${g.items.slice(4).map((x) => item(x)).join('')}</details>` : ''}
      </div>`).join('')}</div>`
    : '<div class="none">这个月没有勾完的待办。待办是从记录里整理出来的，勾完会算在勾的那天。</div>';
  const due = data.due.length
    ? data.due.map((x) => item(x, x.project ? `<em>${esc(x.project)}</em>` : '')).join('')
    : '<div class="none">这个月没有定了日期还没做的待办。</div>';
  const quiet = data.quiet.length
    ? `<section class="pb-sec">
        <h3>这个月没动的项目<span class="n">${data.quiet.length}</span></h3>
        <p class="pb-quiet">${data.quiet.map((n) => `<a href="${pjHref(n)}">${esc(n)}</a>`).join('、')}</p>
      </section>`
    : '';
  return `<div class="pb-low">
    <section class="pb-sec"><h3>这个月勾完的事<span class="n">${data.done.length}</span></h3>${done}</section>
    <div class="pb-side">
      <section class="pb-sec"><h3>到期还没做<span class="n">${data.due.length}</span></h3>${due}</section>
      ${quiet}
    </div>
  </div>`;
}

/** 按天：整月一张表，每格只留动过的项目、到期的待办、勾完和记了几条，细节点进那天看 */
function calDayCell(c, data, t) {
  const d = data?.days[c.date];
  const stamp = `<span class="cd-d"><span class="n">${c.n}</span><span class="full">${esc(fmtDay(c.date))}</span></span>`;
  if (c.other) {
    return `<a class="cd other" href="#/day/${c.date}" aria-label="${esc(c.date)}">${stamp}${d?.git ? `<span class="cf">提交 ${d.git}</span>` : ''}</a>`;
  }
  const ps = (data?.projects || [])
    .map((p) => ({ p, x: p.cells[c.date] }))
    .filter(({ x }) => x?.n)
    .sort((a, b) => b.x.n - a.x.n);
  const lines = ps.slice(0, 4).map(({ p, x }) => `<div class="cp"><i class="hq l${calHeat(x.n)}"></i><span>${esc(p.other ? '其他文件夹' : p.name)}</span></div>`);
  if (ps.length > 4) lines.push(`<div class="cf">还有 ${ps.length - 4} 个</div>`);
  const due = (d?.due || []).slice(0, 2).map((x) => `<div class="ci tobe${x.over ? ' over' : ''}"><span class="g">○</span><span class="x">${esc(x.text)}</span></div>`);
  if (d?.due.length > 2) due.push(`<div class="cf">还有 ${d.due.length - 2} 件到期</div>`);
  const foot = d ? [d.done && `勾完 ${d.done}`, d.notes && `记 ${d.notes}`].filter(Boolean).join(' · ') : '';
  const body = [lines.length && `<div class="cps">${lines.join('')}</div>`, due.join(''), foot && `<div class="cf">${esc(foot)}</div>`].filter(Boolean).join('');
  const cls = [c.date === t && 'today', c.date === state.calFocus && 'pick', !body && 'blank'].filter(Boolean).join(' ');
  return `<a class="cd ${cls}" href="#/day/${c.date}" aria-label="${esc(c.date)}">${stamp}${body}</a>`;
}

function calGrid(ym, data, t) {
  return `<div class="mt-wrap"><div class="mt">
    ${'一二三四五六日'.split('').map((w) => `<div class="mt-wk">周${w}</div>`).join('')}
    ${monthCells(ym).map((c) => calDayCell(c, data, t)).join('')}
  </div></div>`;
}

// ---------- 日历顶上的一年总览：一格一天，一列一周，像 GitHub 的贡献图。点月份或格子，下面的看板跳过去；点右边的项目，只看它这一年 ----------
const YR_OTHER = '~other';
const yrKey = (p) => (p.other ? YR_OTHER : p.name);
const yrStart = (end) => addDays(end, -((parseDate(end).getDay() + 6) % 7) - 52 * 7);
const lastOfYm = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${pad(new Date(y, m, 0).getDate())}`;
};
/** 一年的窗口截到今天；翻到一年前的月份时，窗口跟着往回挪 */
function yearEnd(ym) {
  const t = today();
  if (lastOfYm(ym) >= yrStart(t)) return t;
  const e = lastOfYm(shiftYm(ym, 6));
  return e < t ? e : t;
}
/** 深浅按这一年自己的分布分四档，忙的时候和闲的时候都看得出起伏 */
function yrLevels(vals) {
  const nz = vals.filter(Boolean).sort((a, b) => a - b);
  const q = (p) => nz[Math.floor(p * (nz.length - 1))] || 0;
  const [a, b, c] = [q(0.25), q(0.5), q(0.75)];
  return (n) => (!n ? 0 : n <= a ? 1 : n <= b ? 2 : n <= c ? 3 : 4);
}
function yrStreaks(arr, last) {
  let best = 0;
  let run = 0;
  for (let i = 0; i <= last; i++) {
    run = arr[i] ? run + 1 : 0;
    best = Math.max(best, run);
  }
  let cur = 0;
  for (let i = arr[last] ? last : last - 1; i >= 0 && arr[i]; i--) cur++;
  return { best, cur };
}
const yrDay = (d) => `${calDayLabel(d)} 周${WK[parseDate(d).getDay()]}`;

function calYear(ym, Y) {
  if (!Y) return '<section class="yr yr-wait"><div class="none">正在读过去一年的提交、会话和记录…</div></section>';
  const t = today();
  const last = Math.round((parseDate(Y.end) - parseDate(Y.start)) / 864e5);
  const dayCount = (arr) => arr.slice(0, last + 1).filter(Boolean).length;
  const sum = (arr) => arr.slice(0, last + 1).reduce((a, b) => a + b, 0);
  const pick = Y.projects.find((p) => yrKey(p) === state.calPick) || null;
  const pickName = pick && (pick.other ? calOther : pick.name);
  const arr = pick ? pick.days : Y.days.n;
  const lv = yrLevels(arr.slice(0, last + 1));
  const dateAt = (i) => addDays(Y.start, i);

  // 一列一周；月份标在这个月 1 号所在的那一列
  const weeks = [];
  const months = [];
  let band = null;
  for (let w = 0; w < 53; w++) {
    const cells = [];
    for (let r = 0; r < 7; r++) {
      const i = w * 7 + r;
      if (i > last) {
        cells.push('<i class="yc fut"></i>');
        continue;
      }
      const d = dateAt(i);
      if (d.endsWith('-01') || i === 0) months.push({ w, ym: ymOf(d) });
      if (ymOf(d) === ym) band = band ? [band[0], w] : [w, w];
      const n = arr[i];
      const lines = [];
      if (pick) {
        lines.push(`${yrDay(d)} · ${pickName}`);
        const g = pick.gitDays?.[i] || 0;
        lines.push(!n ? '这天没动' : g === n ? `提交 ${g}` : g ? `提交 ${g}，算上会话、记录共 ${n} 次` : `会话、记录、勾完的待办共 ${n} 次`);
      } else {
        const x = { git: Y.days.git[i], sessions: Y.days.sessions[i], notes: Y.days.notes[i], done: Y.days.done[i] };
        lines.push(n ? `${yrDay(d)}\n${calCounts(x)}` : `${yrDay(d)} · 没有动静`);
        const top = Y.projects.filter((p) => p.days[i]).sort((a, b) => b.days[i] - a.days[i]).slice(0, 3);
        if (top.length) lines.push(`主要在 ${top.map((p) => (p.other ? calOther : p.name)).join('、')}`);
      }
      const side = w < 6 ? ' tl' : w > 46 ? ' tr' : '';
      const cls = `yc l${lv(n)}${d === t ? ' now' : ''}${d === state.calFocus ? ' pick' : ''}${side}`;
      cells.push(`<a class="${cls}" href="#/month/${ymOf(d)}" data-yd="${d}" tabindex="-1" data-tip="${esc(lines.join('\n'))}" aria-label="${esc(lines.join('，'))}"></a>`);
    }
    weeks.push(`<span class="yr-w" style="grid-column:${w + 1}">${cells.join('')}</span>`);
  }
  // 开头那个月只露出一两列时不标，免得和下个月挤在一起
  const labels = months
    .filter((m, k) => !(k === 0 && months[1] && months[1].w - m.w < 3))
    .map(({ w, ym: x }) => {
      const mo = Number(x.slice(5));
      const name = mo === 1 ? `${x.slice(0, 4)}` : `${mo}月`;
      return `<a class="yr-m${x === ym ? ' on' : ''}" href="#/month/${x}" style="grid-column:${w + 1} / span ${Math.min(4, 53 - w)}">${name}</a>`;
    }).join('');

  // 标题右边的几个数
  const { best, cur } = yrStreaks(arr, last);
  const active = dayCount(arr);
  const firstI = arr.findIndex(Boolean);
  const lastI = arr.slice(0, last + 1).findLastIndex(Boolean);
  const stat = [
    `${active} 天有动静`,
    best > 1 && `最长连着 ${best} 天`,
    cur >= 3 && `已经连着 ${cur} 天`,
    pick ? pick.git && `${pick.git} 次提交` : `${sum(Y.days.git)} 次提交`,
    pick && firstI > 14 && `${calDayLabel(dateAt(firstI))}开始`,
    pick && lastI >= 0 && lastI < last - 1 && `最近一次 ${calDayLabel(dateAt(lastI))}`,
  ].filter(Boolean).join(' · ');

  // 右边：这一年各项目动过几天，点一下只看它
  const all = dayCount(Y.days.n) || 1;
  const ps = Y.projects
    .map((p) => ({ p, days: dayCount(p.days) }))
    .filter((x) => x.days)
    .sort((a, b) => a.p.other - b.p.other || b.days - a.days);
  const row = ({ p, days }) => {
    const k = yrKey(p);
    const name = p.other ? calOther : p.name;
    return `<button class="yr-p${k === state.calPick ? ' on' : ''}${p.other ? ' other' : ''}" data-yrp="${esc(k)}" title="${esc(`${name}：过去一年 ${days} 天有动静${p.git ? `，${p.git} 次提交` : ''}`)}">
      <span class="nm">${esc(name)}</span><span class="bar"><i style="width:${Math.max(2, Math.round((days / all) * 100))}%"></i></span><span class="v">${days} 天</span>
    </button>`;
  };
  // 列表和格子一样高，多出来的在框里滚，点哪个页面都不跳
  const side = `<div class="yr-side"><div class="yr-list">
    <button class="yr-p all${pick ? '' : ' on'}" data-yrp=""><span class="nm">全部项目</span><span class="v">${all} 天</span></button>
    ${ps.map(row).join('')}
  </div></div>`;

  return `<section class="yr">
    <div class="yr-head">
      <h2>过去一年</h2>
      ${pick ? `<button class="yr-chip" data-yrp="" title="回到全部项目">${esc(pickName)}<span aria-hidden="true">×</span></button>` : ''}
      <span class="yr-stat">${esc(stat)}</span>
      <span class="grow"></span>
      <span class="pb-key" aria-hidden="true">少<i class="hq"></i><i class="hq l1"></i><i class="hq l2"></i><i class="hq l3"></i><i class="hq l4"></i>多</span>
    </div>
    <div class="yr-body">
      <div class="yr-scroll"><div class="yr-map">
        <span class="yr-wd" aria-hidden="true"><i>一</i><i></i><i>三</i><i></i><i>五</i><i></i><i></i></span>
        <nav class="yr-ms" aria-label="跳到某个月">${labels}</nav>
        <div class="yr-grid">${band ? `<span class="yr-band" style="grid-column:${band[0] + 1} / ${band[1] + 2}"></span>` : ''}${weeks.join('')}</div>
      </div></div>
      ${side}
    </div>
  </section>`;
}

function paintCal() {
  const ym = state.route?.ym;
  if (!ym) return;
  const data = state.cal?.ym === ym ? state.cal.data : null;
  const t = today();
  const [y, m] = ym.split('-');
  const lede = calLede(ym, data);
  const v = calView();
  const fewBox = $('.pb-few');
  if (fewBox) state.calFewOpen = fewBox.open;
  const modes = [['proj', '按项目'], ['day', '按天']]
    .map(([k, name]) => `<button class="${v === k ? 'on' : ''}" data-calv="${k}">${name}</button>`).join('');
  const key = v === 'proj'
    ? `<span class="pb-key" aria-hidden="true">少<i class="hq l1"></i><i class="hq l2"></i><i class="hq l3"></i><i class="hq l4"></i>多<i class="hq ring"></i>到期的待办</span>`
    : `<span class="pb-key" aria-hidden="true"><i class="hq l2"></i>方块越深，那个项目那天动得越多</span>`;
  view.innerHTML = `<div class="cal-page">
    <div class="page-head"><div class="ph-title"><h1>日历</h1></div><p class="lede"${lede.tip ? ` title="${esc(lede.tip)}"` : ''}>${lede.html}</p></div>
    ${calYear(ym, state.calYear?.data)}
    <section class="kb-panel cal-month">
    <div class="cal-bar">
      <span class="cal-nav">
        <a class="round" href="#/month/${shiftYm(ym, -1)}" aria-label="上个月">${chev(-1)}</a>
        <b>${y} 年 ${Number(m)} 月</b>
        <a class="round" href="#/month/${shiftYm(ym, 1)}" aria-label="下个月">${chev(1)}</a>
        ${ym !== ymOf(t) ? '<a class="text-btn" href="#/month">回到本月</a>' : ''}
      </span>
      ${key}
      <span class="grow"></span>
      <div class="seg">${modes}</div>
    </div>
    ${!data ? '<div class="none pb-loading">正在汇总这个月各项目的提交、会话、记录和待办…</div>' : v === 'day' ? calGrid(ym, data, t) : calBoard(ym, data, t)}
    </section>
  </div>`;
  const list = $('.yr-list');
  const on = list?.querySelector('.yr-p.on:not(.all)');
  if (on) list.scrollTop = on.offsetTop - list.clientHeight / 2 + on.offsetHeight / 2;
  const sc = $('.yr-scroll');
  if (sc && sc.scrollWidth > sc.clientWidth) {
    const band = $('.yr-band');
    sc.scrollLeft = band ? band.offsetLeft - sc.clientWidth / 2 : sc.scrollWidth;
  }
}

async function renderMonth(ym) {
  state.route = { name: 'month', ym };
  setTab('month');
  if (state.calFocus && ymOf(state.calFocus) !== ym) state.calFocus = null;
  if (state.cal?.ym !== ym || !$('.cal-bar')) paintCal();
  loadCalYear(ym).catch(() => {});
  const data = await api(`/api/calendar/projects?ym=${ym}`);
  if (state.route?.ym !== ym) return;
  // 内容没变就不重画，放着看的时候页面不闪
  const raw = JSON.stringify(data);
  if (state.cal?.ym === ym && state.cal.raw === raw && $('.cal-bar')) return;
  state.cal = { ym, data, raw };
  paintCal();
}

/** 一年总览单独取：冷启动要读一年的 git，慢一点，不挡着这个月先出来 */
async function loadCalYear(ym) {
  const y = await api(`/api/calendar/year?end=${yearEnd(ym)}`);
  if (state.route?.name !== 'month' || state.route.ym !== ym) return;
  const raw = JSON.stringify(y);
  if (state.calYear?.raw === raw && $('.yr-grid')) return;
  state.calYear = { data: y, raw };
  paintCal();
}

// ---------- SOP 历史：每项一行，横向看做没做，顺序跟清单走，不按成绩重排 ----------
const monthDay = (s) => fmtDay(s).split(' ')[0];

/** 做得最多和最少的项。名字太多就说“等 N 项” */
function sopExtremes(side) {
  const rated = side.items.filter((x) => !x.removed && x.due);
  if (!rated.length) return null;
  const counts = rated.map((x) => x.done);
  const hi = Math.max(...counts);
  const lo = Math.min(...counts);
  const names = (n) => {
    const list = rated.filter((x) => x.done === n).map((x) => x.label);
    return list.length > 2 ? `${list.slice(0, 2).join('、')}等 ${list.length} 项` : list.join('、');
  };
  return { hi, lo, most: names(hi), least: names(lo), span: Math.max(...rated.map((x) => x.due)) };
}

function sopHistorySummary(h) {
  const { daily, weekly } = h;
  if (!daily.since && !weekly.since) {
    return { head: 'SOP 还没有打卡记录。', sub: '在今天页勾第一项，这里就从那天开始记。之前的日子留白，不算没做。' };
  }
  const weekSpan = h.weeks.filter((w) => weekly.since && w >= weekly.since).length;
  let weekText = '';
  if (weekly.since) {
    const listed = weekly.items.filter((x) => !x.removed);
    const e = weekSpan >= 3 ? sopExtremes(weekly) : null;
    if (!e) weekText = `每周的项这周勾了 ${listed.filter((x) => x.marks[h.this_week]).length}/${listed.length}。`;
    else if (e.hi === e.lo) weekText = `每周的项 ${e.span} 周来都做了 ${e.hi} 次。`;
    else weekText = `每周的项里，${e.least}${e.lo ? `最常漏，${e.span} 周只做了 ${e.lo} 次` : `，${e.span} 周一次都没做`}。`;
  }
  if (!daily.since) return { head: '每天的 SOP 还没开始勾。', sub: weekText };
  const span = h.days.filter((d) => d >= daily.since).length;
  if (span < 7) {
    const total = daily.items.reduce((n, x) => n + x.done, 0);
    return { head: `从 ${monthDay(daily.since)}开始记，第 ${span} 天，勾了 ${total} 次。`, sub: `记满 7 天再比较哪项常漏。${weekText}` };
  }
  const e = sopExtremes(daily);
  if (!e) return { head: `最近 ${span} 天的 SOP 记录。`, sub: weekText };
  const head = e.hi === e.lo
    ? `最近 ${e.span} 天，每项都做了 ${e.hi} 次。`
    : `最近 ${e.span} 天，${e.most}做得最多，${e.hi} 次；${e.least}${e.lo ? `最常漏，只做了 ${e.lo} 次` : '一次都没做'}。`;
  return { head, sub: weekText };
}

function sopHistoryCell(period, x, side, current, kind, h) {
  const mark = x.marks[period];
  const st = mark ? 'done' : x.removed ? 'off' : period === current ? 'wait' : side.since && period >= side.since ? 'miss' : 'off';
  const name = kind === 'daily' ? fmtDay(period) : `${monthDay(period)}那周`;
  let tip = { wait: '还没做', miss: '没做', off: x.removed ? '没有记录' : '还没开始记' }[st];
  if (mark && kind === 'weekly') tip = `${shortDay(mark.slice(0, 10))} 勾的`;
  else if (mark) tip = mark.slice(0, 10) === period ? `做了 ${mark.slice(11, 16)}` : `${shortDay(mark.slice(0, 10))} 补勾`;
  const cls = [st, period === current && 'now', kind === 'daily' && parseDate(period).getDay() === 1 && 'wk'].filter(Boolean).join(' ');
  const target = kind === 'weekly' && period === current ? h.today : period;
  return `<a class="sh-c ${cls}" href="#/day/${target}" data-tip="${esc(`${name} · ${tip}`)}" tabindex="-1" aria-hidden="true"></a>`;
}

function sopHistoryRow(x, side, periods, current, kind, h) {
  const unit = kind === 'daily' ? '天' : '周';
  const who = x.removed ? '已从清单拿掉' : [x.owner, x.needs_ok && '须你点头'].filter(Boolean).join(' · ');
  const rel = x.last ? relDay(x.last) : '';
  const lastText = x.last ? (rel ? `${rel}做了` : `上次 ${shortDay(x.last)}`) : side.since ? '没做过' : '';
  const said = x.due ? `最近 ${x.due} ${unit}做了 ${x.done} 次` : x.removed ? `已从清单拿掉，做过 ${x.done} 次` : '还没开始记';
  return `<div class="sh-row ${x.removed ? 'gone' : ''}" role="img" aria-label="${esc(`${x.label}：${said}`)}">
    <div class="sh-x" title="${esc([x.label, x.owner, x.remark].filter(Boolean).join(' · '))}">
      <span class="sh-n">${esc(x.label)}</span>${who ? `<span class="sh-w">${esc(who)}</span>` : ''}
    </div>
    <div class="sh-cells" style="--n:${periods.length}">${periods.map((p) => sopHistoryCell(p, x, side, current, kind, h)).join('')}</div>
    <div class="sh-s">${x.due ? `<b>${x.done}</b>/${x.due}` : x.done ? `<b>${x.done}</b> 次` : '—'}${lastText ? `<span>${esc(lastText)}</span>` : ''}</div>
  </div>`;
}

function sopHistoryBlock(title, side, periods, current, kind, h, legend) {
  if (!side.items.length) return '';
  const axis = periods.map((p, i) => {
    const away = periods.length - 1 - i;
    let label = '';
    if (kind === 'daily') {
      const d = parseDate(p);
      if (away === 0) label = '今天';
      else if (d.getDay() === 1 && away >= 3) label = `${d.getMonth() + 1}/${d.getDate()}`;
    } else if (away === 0) label = '本周';
    else if (away % 2 === 0) label = `${Number(p.slice(5, 7))}/${Number(p.slice(8))}`;
    return `<span class="sh-t ${away === 0 ? 'now' : ''}">${label}</span>`;
  }).join('');
  const range = `最近 ${periods.length} ${kind === 'daily' ? '天' : '周'}${side.since && side.since >= periods[0] ? `，${monthDay(side.since)}开始记` : ''}`;
  return `<section class="sh">
    <div class="cal-bar">
      <b class="sh-h">${title}</b>
      <span class="sh-range">${esc(range)}</span>
      <span class="grow"></span>
      ${legend ? `<span class="sh-key">
        <span><i class="sh-dot done"></i>做了</span>
        <span><i class="sh-dot miss"></i>没做</span>
        <span><i class="sh-dot off"></i>还没开始记</span>
        <span class="sh-hint">点圆点去那天，可以补勾</span>
      </span>` : ''}
    </div>
    <div class="sh-row ax" aria-hidden="true">
      <div class="sh-x"></div>
      <div class="sh-cells" style="--n:${periods.length}">${axis}</div>
      <div class="sh-s">做了/该做</div>
    </div>
    ${side.items.map((x) => sopHistoryRow(x, side, periods, current, kind, h)).join('')}
  </section>`;
}

async function renderSopHistory() {
  state.route = { name: 'sop' };
  setTab('sop');
  const h = await api('/api/sop/history');
  if (state.route?.name !== 'sop') return;
  // 内容没变就不重画，放着看的时候页面不闪
  const raw = JSON.stringify(h);
  if (state.sopHistoryRaw === raw && $('.sh-page')) return;
  state.sopHistoryRaw = raw;
  const { head, sub } = sopHistorySummary(h);
  const live = (side) => side.items.filter((x) => !x.removed);
  const rate = (side) => { const due = side.items.reduce((a, x) => a + (x.due || 0), 0); return due ? Math.round((side.items.reduce((a, x) => a + (x.due ? x.done : 0), 0) / due) * 100) : null; };
  const part = (side, name, now, cur) => {
    const list = live(side);
    if (!list.length) return '';
    const r = rate(side);
    return `${name} <b>${list.length}</b> 项，${now}勾了 <b>${list.filter((x) => x.marks[cur]).length}</b>/${list.length}${r !== null ? `，完成率 <b>${r}%</b>` : ''}`;
  };
  const lede = [part(h.daily, '每天', '今天', h.today), part(h.weekly, '每周', '这周', h.this_week)].filter(Boolean).join('；');
  const blocks = sopHistoryBlock('每天的项', h.daily, h.days, h.today, 'daily', h, true)
    + sopHistoryBlock('每周的项', h.weekly, h.weeks, h.this_week, 'weekly', h, !h.daily.items.length);
  view.innerHTML = `<div class="sh-page">
    <div class="page-head"><div class="ph-title"><h1>SOP</h1></div><p class="lede" title="${esc(head + sub)}">${lede ? `${lede}。` : esc(head)}</p></div>
    ${blocks || '<div class="none">没读到 SOP 清单</div>'}
  </div>`;
}

// ---------- 待办 ----------
// 上面是看板：五格（没做完、等你批、已过期、近期到期、可能做完了）、还没做完的是哪几周记下的、各项目；
// 下面是列表，一组一个面板，一组先放 40 件，多的点“再看”。点格子、项目、上面的切换只看那一部分（不重新读数）。
const TD_PAGE = 40;
const TD_KINDS = [
  ['run', 'agent 在做', 'var(--cc3)'],
  ['block', '卡住了', 'var(--cc8)'],
  ['ready', 'agent 能接', 'var(--cc1)'],
  ['wait', '在等', 'var(--cc7)'],
  ['you', '你来做', 'var(--cc4)'],
  ['miss', '缺信息', 'var(--ink-4)'],
];
const tdKind = (x) => (x.state === 'claimed' ? 'run' : x.state === 'blocked' ? 'block' : x.ready ? 'ready'
  : x.state === 'waiting' ? 'wait' : x.executor === 'human' || x.kind === 'decide' ? 'you' : 'miss');
// 这件事该谁动手：you 是你（你来做的、卡住的、可能做完了要确认的、到期了还没人接的），agent 是能接或正在做的，空的是在等或缺信息。项目页也按它分
const tdWho = (x) => {
  if (x.state === 'proposed' || x.maybe_done) return 'you';
  const k = tdKind(x);
  if (k === 'ready' || k === 'run') return 'agent';
  return k === 'you' || k === 'block' || (x.due && x.due <= today()) ? 'you' : '';
};
const TD_SECS = [['ask', '等你批', 'now'], ['maybe', '可能做完了，等你确认', 'over'], ['over', '已过期', 'over'], ['today', '今天', 'now'], ['upcoming', '接下来', ''], ['undated', '没定日期', '']];

async function renderTodos() {
  state.route = { name: 'todos' };
  setTab('todos');
  const o = await renderOverview();
  if (state.route?.name !== 'todos') return;
  state.td = state.td || { sec: 'all', pj: null, more: {} };
  // 从项目页点“还有几件”过来（?pj=项目&who=you）：只看那个项目的那一类，直接停在列表上
  const q = parseRoute().q;
  const pj = q.get('pj');
  if (pj) {
    state.td = { sec: 'all', pj, who: PJ_WHO[q.get('who')] ? q.get('who') : null, more: {} };
    history.replaceState(null, '', '#/todos');
    state.pageHash = '#/todos';
  }
  paintTodoPage(o);
  if (pj) $('.td-bar')?.scrollIntoView({ block: 'start' });
}

function paintTodoPage(o = state.overview) {
  const t = o.todos;
  const T = state.td;
  const all = [...t.overdue, ...t.today, ...t.upcoming, ...t.undated];
  const asks = t.proposed || [];
  const maybe = all.filter((x) => x.maybe_done);
  const rest = (list) => list.filter((x) => !x.maybe_done);
  const groups = { ask: asks, maybe, over: rest(t.overdue), today: rest(t.today), upcoming: rest(t.upcoming), undated: rest(t.undated) };
  const pjOf = (x) => x.project || '没归项目';
  const inPj = (list) => list.filter((x) => (!T.pj || pjOf(x) === T.pj) && (!T.who || tdWho(x) === T.who));

  // 指标格：没做完的按状态分色；点一格只看那一组
  const kinds = Object.fromEntries(TD_KINDS.map(([k]) => [k, 0]));
  all.forEach((x) => { kinds[tdKind(x)] += 1; });
  const firstOver = t.overdue.map((x) => x.due).filter(Boolean).sort()[0];
  const soon = t.today.length + t.upcoming.length;
  const tile = (sec, x) => ({ ...x, act: `data-td-sec="${sec}"`, on: T.sec === sec });
  const tiles = kbTiles([
    tile('all', { label: '没做完', value: kbN(all.length), unit: '件', sub: `agent 能接 <b>${kinds.ready}</b> · 在等 <b>${kinds.wait}</b> · 你来做 <b>${kinds.you}</b>`, mix: TD_KINDS.map(([k, name, c]) => ({ v: kinds[k], c, name })) }),
    tile('ask', { label: '等你批', value: kbN(asks.length), unit: '件', tone: asks.length ? 'now' : 'dim', sub: 'agent 提的，批了才能领' }),
    tile('over', { label: '已过期', value: kbN(t.overdue.length), unit: '件', tone: t.overdue.length ? 'over' : 'dim', sub: firstOver ? `最早 ${esc(shortDay(firstOver))} 到期` : '没有过期的' }),
    tile('upcoming', { label: '有日期的', value: kbN(soon), unit: '件', sub: `今天 <b>${t.today.length}</b> · 接下来 <b>${t.upcoming.length}</b>` }),
    tile('maybe', { label: '可能做完了', value: kbN(maybe.length), unit: '件', tone: maybe.length ? '' : 'dim', sub: maybe.length ? '记录里说做完了，等你点一下' : '没有' }),
  ], { hero: true });

  // 图：还没做完的是哪几周记下的，一周一根，按状态叠
  const weeks = kbLastWeeks(12);
  const byWeek = new Map(weeks.map((w) => [w, Object.fromEntries(TD_KINDS.map(([k]) => [k, 0]))]));
  let older = 0;
  inPj(all).forEach((x) => {
    const w = byWeek.get(kbWeekOf(x.captured));
    if (w) w[tdKind(x)] += 1; else older += 1;
  });
  const thisWeek = weeks.at(-1);
  const cols = weeks.map((w) => ({
    label: kbMd(w), now: w === thisWeek,
    segs: TD_KINDS.map(([k, name, c]) => ({ v: byWeek.get(w)[k], c, name })),
  }));
  const chart = kbPanel({
    title: '还没做完的，是哪几周记下的',
    sub: `${T.pj ? `只看 ${esc(T.pj)} · ` : ''}${T.who ? `${PJ_WHO[T.who]}的 · ` : ''}一周一根，按现在的状态分色${older ? ` · 更早的还有 ${older} 件` : ''}`,
    body: `${kbLegend(TD_KINDS.map(([, name, c]) => ({ name, c })))}${kbBars({ cols: kbTrim(cols, 8), height: 210 })}`,
    cls: 'kb-chart',
  });

  // 右边：各项目没做完几件，点一个只看它
  const pjCount = new Map();
  all.forEach((x) => pjCount.set(pjOf(x), (pjCount.get(pjOf(x)) || 0) + 1));
  const overPj = new Map();
  t.overdue.forEach((x) => overPj.set(pjOf(x), (overPj.get(pjOf(x)) || 0) + 1));
  const rank = [...pjCount].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({
    name, n, on: T.pj === name, act: `data-td-pj="${esc(name)}"`,
    sub: overPj.get(name) ? `<span class="over">${overPj.get(name)} 件过期</span>` : '',
  }));
  const side = kbPanel({ title: '各项目', sub: '没做完的件数，点一个只看它', body: kbRank(rank, { more: 8 }) });

  // 列表：一组一个面板
  const card = (x) => `<div class="tcard">
      <input class="check" type="checkbox" data-task="${esc(x.id)}" aria-label="完成">
      <div><div class="txt">${esc(x.text)}${dueLabel(x.due)}${taskChips(x)}</div>
      <div class="td-meta"><a class="meta" href="${x.entry_id ? `#/entry/${esc(x.entry_id)}` : '#/todos'}">${esc(x.id)} · ${x.project ? `${esc(x.project)}：` : ''}${esc(x.entry_title || '')}</a>
      ${x.missing?.length && x.executor !== 'human' ? `<button class="text-btn tfill" data-task-fill="${esc(x.id)}" data-missing="${esc(x.missing.join('、'))}">补一句</button>` : ''}</div></div>
    </div>`;
  const maybeCard = (x) => `<div class="tcard">
      <div><div class="txt">${esc(x.text)}</div>
      <div class="tquote">“${esc(x.maybe_done.evidence)}”</div>
      <a class="meta" href="#/entry/${esc(x.maybe_done.entry_id || x.entry_id)}">${esc(x.id)}${x.project ? ` · ${esc(x.project)}` : ''}</a></div>
      <div class="tacts"><button class="btn small" data-task-confirm="${esc(x.id)}">确认做完了</button><button class="text-btn" data-task-dismiss="${esc(x.id)}">还没做完</button></div>
    </div>`;
  // agent 提的：标题和完成标准露在外面，做什么、花多少、为什么收起来
  const askCard = (x) => `<div class="tcard">
      <div><div class="txt">${esc(x.text)}${dueLabel(x.due)}</div>
      ${x.done_when ? `<div class="td-dw">完成标准：${esc(x.done_when)}</div>` : ''}
      ${x.context ? `<details class="kb-fold"><summary>做什么、花多少、为什么</summary><div class="tctx">${esc(x.context)}</div></details>` : ''}
      <a class="meta" href="${x.entry_id ? `#/entry/${esc(x.entry_id)}` : '#/todos'}">${esc(x.id)}${x.project ? ` · ${esc(x.project)}` : ''}${x.by ? ` · ${esc(SOURCE[x.by] || x.by)} 提的` : ''}</a></div>
      <div class="tacts"><button class="btn small" data-task-approve="${esc(x.id)}">批准</button><button class="text-btn" data-task-reject="${esc(x.id)}">不做</button><button class="text-btn" data-task-fill="${esc(x.id)}" data-missing="意见">补一句</button></div>
    </div>`;
  const draw = { ask: askCard, maybe: maybeCard };
  const want = T.sec === 'all' ? TD_SECS : TD_SECS.filter(([k]) => k === T.sec || (T.sec === 'upcoming' && k === 'today'));
  const list = want.map(([k, name, cls]) => {
    const items = inPj(groups[k]);
    if (!items.length) return '';
    const shown = T.more[k] || TD_PAGE;
    const left = items.length - shown;
    return `${kbSec({ title: name, n: items.length, cls })}
      <div class="kb-list td-list">${items.slice(0, shown).map(draw[k] || card).join('')}
      ${left > 0 ? `<button type="button" class="kb-more" data-td-more="${k}">再看 ${Math.min(left, TD_PAGE)} 件 · 还有 ${left} 件</button>` : ''}</div>`;
  }).join('');
  const seg = `<div class="seg" role="group" aria-label="看哪一组">${[['all', '全部'], ...TD_SECS.filter(([k]) => groups[k].length).map(([k, n]) => [k, n.replace(/，.*/, '')])]
    .map(([k, n]) => `<button data-td-sec="${k}"${T.sec === k ? ' class="on" aria-pressed="true"' : ''}>${esc(n)}</button>`).join('')}</div>`;
  const pjChip = T.pj ? `<button type="button" class="od-fc" data-td-pj="${esc(T.pj)}">只看 ${esc(T.pj)}<svg viewBox="0 0 16 16"><path d="M5 5l6 6M11 5l-6 6"/></svg></button>` : '';
  const whoChip = T.who ? `<button type="button" class="od-fc" data-td-who>只看${esc(PJ_WHO[T.who])}的<svg viewBox="0 0 16 16"><path d="M5 5l6 6M11 5l-6 6"/></svg></button>` : '';

  const lede = !all.length && !asks.length ? '都做完了。'
    : `<b>${kbN(all.length)}</b> 件没做完${t.overdue.length ? `，<b class="over">${t.overdue.length}</b> 件过期` : ''}${asks.length ? `，<b>${asks.length}</b> 件等你批` : ''}。`;
  view.innerHTML = `<div class="page-head"><div class="ph-title"><h1>待办</h1></div><p class="lede">${lede}</p></div>
    <div class="kb">${tiles}<div class="kb-row">${chart}${side}</div></div>
    <div class="td-bar">${seg}${pjChip}${whoChip}</div>
    ${list || '<div class="kb-empty">这一组没有待办</div>'}`;
}

// ---------- 经验 ----------
// 做站学到的坑和打法（src/lessons.mjs）。候选的等你过目：确认了 agent 接活时优先带上，划掉的以后不再提
// 上面是看板：五格、每周新增几条（按坑 / 打法 / 习惯叠）、按主题或项目排；下面一组一个面板，一条一行，点开看全，30 条一页
const lessonPending = (o) => (o?.lessons ? (o.lessons.candidate || 0) + (o.lessons.doubted || 0) : 0);
const LS_PAGE = 30;
const LS_KINDS = [['pitfall', 'var(--cc2)'], ['playbook', 'var(--cc1)'], ['habit', 'var(--cc7)']];
const LS_SECS = [['review', '等你过目'], ['confirmed', '确认的'], ['old', '过时和划掉']];

function lessonCard(l, d) {
  const chips = [
    `<span class="tchip">${esc(d.kinds[l.kind] || '坑')}</span>`,
    l.status === 'doubted' && '<span class="tchip bad">被说不对</span>',
    l.used_in.length && `<span class="tchip ok">用上过 ${l.used_in.length} 次</span>`,
  ].filter(Boolean).join('');
  const row = (k, v) => (v ? `<dt>${k}</dt><dd>${esc(v)}</dd>` : '');
  const src = l.sources.slice(-3).map((id) => `<a href="#/entry/${esc(id)}">${esc(l.source_titles[l.sources.indexOf(id)] || id)}</a>`).join('、');
  const meta = [
    l.projects.length && esc(l.projects.join('、')),
    l.tags.length && esc(l.tags.map((t) => d.tags[t] || t).join('、')),
    l.sources.length > 1 && `碰到过 ${l.sources.length} 次`,
    l.by && `${esc(SOURCE[l.by] || l.by)} 提的`,
  ].filter(Boolean).join(' · ');
  const wrong = l.wrong_in?.length ? l.wrong_in.map((w) => `<div class="tquote">被说不对：“${esc(w.reason)}”</div>`).join('') : '';
  const acts = {
    candidate: [['confirm', '确认', 'btn small'], ['edit', '改一下'], ['reject', '划掉']],
    doubted: [['confirm', '还是对的', 'btn small'], ['edit', '改一下'], ['reject', '划掉']],
    confirmed: [['edit', '改一下'], ['stale', '过时了'], ['reject', '划掉']],
  }[l.status] || [['reopen', '放回候选']];
  // 收起时一行：标题、小标签，下面一行“怎么做”；点开才看什么情况、因为、出处
  return `<article class="ls-card" data-lesson="${esc(l.id)}">
    <details class="ls-fold">
      <summary><div class="ls-top"><b class="ls-title">${esc(l.title)}</b>${chips}</div>
        <div class="ls-line">${esc(l.do || l.when || '')}</div></summary>
      <dl class="ls-body">${row('什么情况', l.when)}${row('怎么做', l.do)}${row('因为', l.why)}</dl>
      ${wrong}
      <div class="ls-meta"><span>${esc(l.id)}</span>${meta ? ` · ${meta}` : ''}${src ? `<div>出处：${src}</div>` : ''}</div>
    </details>
    <div class="tacts">${acts.map(([a, label, cls = 'text-btn']) => `<button class="${cls}" data-lesson-act="${a}">${label}</button>`).join('')}</div>
  </article>`;
}

function editLessonCard(card, l) {
  if (!card || !l) return;
  card.classList.add('editing');
  const fold = $('.ls-fold', card);
  if (fold) fold.open = true;
  const f = (k, label, v, rows = 2) => `<label><span>${label}</span><textarea data-f="${k}" rows="${rows}">${esc(v || '')}</textarea></label>`;
  $('.ls-body', card).outerHTML = `<div class="ls-form">${f('title', '标题', l.title, 1)}${f('when', '什么情况', l.when)}${f('do', '怎么做', l.do)}${f('why', '因为', l.why)}</div>`;
  $('.tacts', card).innerHTML = '<button class="btn small" data-lesson-act="save">保存</button><button class="text-btn" data-lesson-act="cancel">取消</button>';
  $('textarea[data-f="do"]', card).focus();
}

async function renderLessons() {
  state.route = { name: 'lessons' };
  setTab('lessons');
  const d = await api('/api/lessons');
  // 正在改的时候实时刷新先不重画，免得改到一半的字没了
  if (state.route?.name !== 'lessons' || $('.ls-card.editing')) return;
  const raw = JSON.stringify(d);
  if (state.lessonsRaw === raw && $('.ls-board')) return;
  state.lessonsRaw = raw;
  state.lessons = d;
  paintLessons();
}

function paintLessons() {
  const d = state.lessons;
  if (!d) return;
  const L = (state.ls ||= { sec: null, by: 'tag', key: null, more: {} });
  const newest = (list) => [...list].reverse();
  const groups = {
    review: [...newest(d.lessons.filter((l) => l.status === 'doubted')), ...newest(d.lessons.filter((l) => l.status === 'candidate'))],
    confirmed: newest(d.lessons.filter((l) => l.status === 'confirmed')),
    old: newest(d.lessons.filter((l) => l.status === 'stale' || l.status === 'rejected')),
  };
  if (!L.sec || !groups[L.sec].length) L.sec = groups.review.length ? 'review' : 'confirmed';
  const keysOf = (l) => (L.by === 'tag' ? (l.tags.length ? l.tags : ['_none']) : (l.projects.length ? l.projects : ['_none']));
  const nameOf = (k) => (k === '_none' ? (L.by === 'tag' ? '没标主题' : '没归项目') : L.by === 'tag' ? d.tags[k] || k : k);
  const hit = (l) => !L.key || keysOf(l).includes(L.key);
  const n = d.counts;
  const live = d.lessons.filter((l) => l.status !== 'rejected' && l.status !== 'stale');
  const used = d.lessons.reduce((a, l) => a + l.used_in.length, 0);
  const usedBy = d.lessons.filter((l) => l.used_in.length).length;

  const tile = (sec, t) => ({ ...t, act: `data-ls-sec="${sec}"`, on: t.on ?? L.sec === sec });
  const tiles = kbTiles([
    { label: '全部', value: kbN(live.length), unit: '条', sub: LS_KINDS.map(([k]) => `${esc(d.kinds[k])} <b>${live.filter((l) => l.kind === k).length}</b>`).join(' · '),
      mix: LS_KINDS.map(([k, c]) => ({ v: live.filter((l) => l.kind === k).length, c, name: d.kinds[k] })) },
    tile('confirmed', { label: '确认的', value: kbN(n.confirmed), unit: '条', sub: 'agent 接活时优先带上' }),
    tile('review', { label: '等你过目', value: kbN(groups.review.length), unit: '条', tone: groups.review.length ? 'now' : 'dim', sub: '没确认的每次最多带 2 条' }),
    tile('review', { label: '被说不对', value: kbN(n.doubted), unit: '条', tone: n.doubted ? 'over' : 'dim', sub: n.doubted ? '在“等你过目”最前面' : '没有', on: false }),
    { label: '用上过', value: kbN(used), unit: '次', sub: `${usedBy} 条用上过` },
  ], { hero: true });

  // 每周新增几条，按坑 / 打法 / 习惯叠（跟着右边选的主题或项目）
  const weeks = kbLastWeeks(16);
  const wk = new Map(weeks.map((w) => [w, Object.fromEntries(LS_KINDS.map(([k]) => [k, 0]))]));
  d.lessons.filter(hit).forEach((l) => { const w = wk.get(kbWeekOf(l.created_at)); if (w && w[l.kind] !== undefined) w[l.kind] += 1; });
  const cols = weeks.map((w, i) => ({ label: kbMd(w), now: i === weeks.length - 1, segs: LS_KINDS.map(([k, c]) => ({ v: wk.get(w)[k], c, name: d.kinds[k] })) }));
  const chart = kbPanel({
    title: '每周新学到几条',
    sub: `${L.key ? `只看 ${esc(nameOf(L.key))} · ` : ''}一周一根，按坑、打法、习惯分色`,
    body: `${kbLegend(LS_KINDS.map(([k, c]) => ({ name: d.kinds[k], c })))}${kbBars({ cols: kbTrim(cols, 8), height: 210 })}`,
    cls: 'kb-chart',
  });

  // 右边：按主题或按项目数一数，点一个只看它
  const cnt = new Map();
  live.forEach((l) => keysOf(l).forEach((k) => cnt.set(k, (cnt.get(k) || 0) + 1)));
  const conf = new Map();
  live.filter((l) => l.status === 'confirmed').forEach((l) => keysOf(l).forEach((k) => conf.set(k, (conf.get(k) || 0) + 1)));
  const rank = [...cnt].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({
    name: nameOf(k), n: v, on: L.key === k, act: `data-ls-key="${esc(k)}"`, sub: conf.get(k) ? `确认 ${conf.get(k)}` : '',
  }));
  const bySeg = `<div class="seg" role="group" aria-label="按什么排">${[['tag', '按主题'], ['project', '按项目']].map(([k, t]) => `<button data-ls-by="${k}"${L.by === k ? ' class="on" aria-pressed="true"' : ''}>${t}</button>`).join('')}</div>`;
  const side = kbPanel({ title: L.by === 'tag' ? '各主题' : '各项目', sub: '几条经验，点一个只看它', right: bySeg, body: kbRank(rank, { more: 8 }) });

  // 列表：当前这一组，30 条一页
  const items = groups[L.sec].filter(hit);
  const shown = L.more[L.sec] || LS_PAGE;
  const left = items.length - shown;
  const seg = `<div class="seg" role="group" aria-label="看哪一组">${LS_SECS.filter(([k]) => groups[k].length).map(([k, t]) => `<button data-ls-sec="${k}"${L.sec === k ? ' class="on" aria-pressed="true"' : ''}>${t} ${groups[k].length}</button>`).join('')}</div>`;
  const chip = L.key ? `<button type="button" class="od-fc" data-ls-key="${esc(L.key)}">只看 ${esc(nameOf(L.key))}<svg viewBox="0 0 16 16"><path d="M5 5l6 6M11 5l-6 6"/></svg></button>` : '';
  const secName = LS_SECS.find(([k]) => k === L.sec)[1];
  const list = items.length ? `<div class="kb-list ls-list">${items.slice(0, shown).map((l) => lessonCard(l, d)).join('')}
      ${left > 0 ? `<button type="button" class="kb-more" data-ls-more="${L.sec}">再看 ${Math.min(left, LS_PAGE)} 条 · 还有 ${left} 条</button>` : ''}</div>`
    : '<div class="kb-empty">这一组没有</div>';

  const lede = !d.lessons.length ? '还没有经验。agent 写记录时加一行“经验：在…，要…，因为…”就会出现在这里。'
    : `确认的 <b>${n.confirmed}</b> 条${groups.review.length ? `，<b>${kbN(groups.review.length)}</b> 条等你过目` : ''}${n.doubted ? `，<b class="over">${n.doubted}</b> 条被说不对` : ''}。`;
  view.innerHTML = `<div class="page-head"><div class="ph-title"><h1>经验</h1></div><p class="lede" title="确认的 agent 接活时优先带上；没确认的也会带，但每次最多 2 条并标着“没确认”。对的点确认，说得不准的改一下，没用的划掉。">${lede}</p></div>
    <div class="ls-board">
      <div class="kb">${tiles}<div class="kb-row">${chart}${side}</div></div>
      <div class="td-bar">${seg}${chip}</div>
      ${kbSec({ title: secName, n: items.length, cls: L.sec === 'review' ? 'now' : '' })}
      ${list}
    </div>`;
}

// ---------- 项目 ----------
// 每个项目最近在做什么、下一步、多久没动。数据全在本机算（/api/projects），不调模型
const pjHref = (name) => `#/projects/${encodeURIComponent(name)}`;
const pjDay = (d) => relDay(d) || `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`;
const pjAgo = (p) => (p.quiet === 0 ? '今天' : p.quiet === 1 ? '昨天' : `${p.quiet} 天前`);
const pjStatus = (s) => `<span class="pj-st ${esc(s.kind)}"><i></i>${esc(s.label)}</span>`;
// 有输入框或下拉框正在用时，实时刷新先不重画，免得打到一半的字没了
const pjBusy = () => Boolean(document.activeElement?.matches?.('#view input:not([type=checkbox]), #view select'));

// 项目页一行回答三件事：等你做什么、能交给 agent 什么、最近做成了什么。
// 待办来自 /api/overview（和待办页同一份，分类也用 tdKind），最近做的来自 /api/projects 的 latest（和项目页的动态同一份）
const PJ_NONE = '没归项目';

/** 每个项目：等你做的、agent 能接的（都按急的在前排好）、在等的几件、缺信息的几件、到期的几件 */
function pjNeeds(o) {
  const map = new Map();
  const get = (name) => {
    if (!map.has(name)) map.set(name, { you: [], agent: [], wait: 0, miss: 0, due: 0 });
    return map.get(name);
  };
  const TAG = { run: (x) => `${x.claimed_by || 'agent'} 在做`, block: () => '卡住了', wait: () => '在等', miss: () => '缺信息' };
  const put = (n, who, x, rank, tag = '') => n[who].push({ id: x.id, tick: x.state !== 'proposed' && !x.maybe_done, text: x.text, due: x.due || null, captured: x.captured || '', rank, tag });
  for (const x of o.todos.proposed || []) put(get(x.project || PJ_NONE), 'you', x, 2, '等你批');
  for (const x of [...o.todos.overdue, ...o.todos.today, ...o.todos.upcoming, ...o.todos.undated]) {
    const n = get(x.project || PJ_NONE);
    const k = tdKind(x);
    const who = tdWho(x);
    const hot = Boolean(x.due && x.due <= o.today);
    if (hot) n.due += 1;
    if (!who) n[k] += 1;
    else if (x.maybe_done) put(n, who, x, hot ? 0 : 3, '可能做完了，等你确认');
    else put(n, who, x, hot ? 0 : k === 'block' ? 1 : x.due ? 4 : 5, TAG[k]?.(x));
  }
  const by = (x, y) => x.rank - y.rank || String(x.due || '').localeCompare(String(y.due || '')) || y.captured.localeCompare(x.captured);
  for (const n of map.values()) for (const k of ['you', 'agent']) n[k].sort(by);
  return map;
}

/** 站点图标放在一块白色小方块里；没有站点的项目放首字母 */
const pjIcon = (p, cls = '') => `<span class="pj-ic${cls}">${p.traffic_sites?.length ? tvIcon(p.traffic_sites[0]) : `<span class="tv-ic pv-ic" aria-hidden="true"><b>${esc([...p.name][0].toUpperCase())}</b></span>`}</span>`;

/** 一格：几件 + 最该先做的那件，点了去待办页看这个项目的这一类；asks 是还在等拍板的几件，在项目页里看 */
const PJ_WHO = { you: '等你做', agent: '能交给 agent' };
// 前面的空隙用一个宽空格，换行时它留在上一行，标签顶头排
const PJ_GAP = '<span class="pj-gap"> </span>';
const pjTag = (x) => `${x.due ? PJ_GAP + dueLabel(x.due) : ''}${x.tag ? `${PJ_GAP}<span class="pj-tag">${esc(x.tag)}</span>` : ''}`;
function pjCell(list, name, who, asks = 0) {
  const x = list[0];
  const ask = asks ? `<a class="pj-n" href="${pjHref(name)}">${asks} 件等你拍板</a>` : '';
  return `<div class="pj-c" data-l="${PJ_WHO[who]}">${x
    ? `<a class="pj-q" href="#/todos?pj=${encodeURIComponent(name)}&who=${who}" title="${esc(`${PJ_WHO[who]} ${list.length} 件，第一件：${x.text}`)}"><b>${list.length}</b><span><em>${esc(x.text)}</em>${pjTag(x)}</span></a>`
    : asks ? '' : '<span class="pj-nil">–</span>'}${ask}</div>`;
}

// ---------- 动态：一件事一条（src/pj-feed.mjs） ----------
const PJ_GIT = { feat: '新增', fix: '修复', docs: '文档', doc: '文档', refactor: '重构', perf: '提速', test: '测试', style: '样式', seo: 'SEO', i18n: '多语言', copy: '文案', ui: '界面', ux: '体验', build: '构建', ci: '构建', db: '数据库', assets: '素材', analytics: '统计' };
const PJ_GIT_RE = /^([a-z0-9]+)(?:\(([^)]*)\))?!?:\s*/i;
const PJ_TALK = { codex: 'Codex', claude: 'Claude' };

/** 上线了没有。说的是写那条记录的时候：后来同一个 PR 上线了会改口，没有 PR 号的对不上，所以提示里说清楚 */
function pjLive(x) {
  if (x.state === 'live') return '<span class="pj-live on">上线了</span>';
  if (x.later) return `<span class="pj-live on" title="写这条记录时还没上线，同一个 PR 在 ${esc(pjDay(x.later))}上线了">后来上线了</span>`;
  if (x.state) return `<span class="pj-live" title="写这条记录时的情况。后来要是上线了，看上面更新的那条">${x.state === 'dirty' ? '没提交' : '没上线'}</span>`;
  return '';
}

/** 一个提交：类别 + 说了什么。翻过的显示中文，悬停看原文 */
function pjCommit(c) {
  const m = c.title.match(PJ_GIT_RE);
  const label = (m && PJ_GIT[m[1].toLowerCase()]) || '提交';
  return { label, text: c.zh || (m ? c.title.slice(m[0].length) : c.title), tip: c.zh ? c.title : '' };
}

/** 最近 7 天一句话 */
function pjWeek(l) {
  const w = l.week;
  if (w.n) return `最近 7 天做了 <b>${w.n}</b> 件事${w.live ? `，上线 <b>${w.live}</b> 件` : ''}`;
  return l.commits ? `最近 7 天有 <b>${l.commits}</b> 个提交，没写记录` : '';
}

/** 列表里“最近做的”：最近一件事，下面一句到哪一步、哪天、这 7 天一共几件。细节悬停看，或点进去 */
function pjDid(p) {
  const { event: x, commit: c, week: w, commits } = p.latest;
  const step = !x ? '' : x.state === 'live' ? '<em>上线了</em>' : x.later ? '<em>后来上线了</em>' : x.state ? `<span>${x.state === 'dirty' ? '没提交' : '没上线'}</span>` : '';
  const foot = (d, lead = '') => `<small>${[lead, `<time>${esc(pjDay(d))}</time>`, w.n ? `<span class="wk">7 天做了 ${w.n} 件</span>` : commits ? `<span class="wk">7 天 ${commits} 个提交</span>` : ''].filter(Boolean).join('<i>·</i>')}</small>`;
  // 最近一条记录比提交旧、这 7 天又没写记录的，说提交
  if (x && (p.latest.week.n || !c || c.date <= x.date)) {
    return `<div class="pj-c pj-did" data-l="最近做的"><a href="#/entry/${esc(x.id)}"${x.summary ? ` title="${esc(x.summary)}"` : ''}>${esc(x.title)}</a>${foot(x.date, step)}</div>`;
  }
  if (c) {
    const g = pjCommit(c);
    return `<div class="pj-c pj-did" data-l="最近做的"><span${g.tip ? ` title="${esc(g.tip)}"` : ''}>${esc(g.label)}：${esc(g.text)}</span>${foot(c.date)}</div>`;
  }
  return `<div class="pj-c pj-did" data-l="最近做的"><span class="pj-nil">${p.last ? `上次动是 ${esc(pjDay(p.last))}` : '还没有动静'}</span></div>`;
}

function pjRow(p, n) {
  const state = [p.stage, n.wait && `在等 ${n.wait}`, n.miss && `缺信息 ${n.miss}`].filter(Boolean).join(' · ');
  return `<div class="pj-row" data-pj="${esc(p.name)}">
    <div class="pj-name">${pjIcon(p)}<div><a class="pj-go" href="${pjHref(p.name)}">${esc(p.name)}</a>${state ? `<small>${esc(state)}</small>` : ''}${p.goal ? `<small class="pj-aim" title="${esc(p.goal)}">${esc(p.goal)}</small>` : ''}</div></div>
    <div class="pj-c pj-act" data-l="干活波动"></div>
    <div class="pj-tv" data-l="日均访客">${p.traffic_sites?.length ? '<i class="pj-sk"></i>' : '<span class="pj-nil">–</span>'}</div>
    ${pjCell(n.you, p.name, 'you', p.asks)}
    ${pjCell(n.agent, p.name, 'agent')}
    ${pjDid(p)}
  </div>`;
}

const PJ_EMPTY = { you: [], agent: [], wait: 0, miss: 0, due: 0 };
const PJ_HEAD = '<div class="pj-row pj-hd" aria-hidden="true"><span>项目</span><span data-pa-head>干活波动</span><span class="r">日均访客</span><span>等你做</span><span>能交给 agent</span><span>最近做的</span></div>';

/** 三组：到期的先看，然后是在推进的，再是停下来的；完全没动静的收在最下面 */
function pjGroups(list, needs) {
  const due = list.filter((p) => needs.get(p.name)?.due);
  const rest = list.filter((p) => !due.includes(p));
  return {
    main: [
      ['有到期的', due, 'over'],
      ['在推进', rest.filter((p) => p.quiet !== null && p.quiet <= 7), ''],
      ['停下来了', rest.filter((p) => p.quiet !== null && p.quiet > 7 && p.status.kind !== 'idle'), ''],
    ].filter(([, xs]) => xs.length),
    idle: rest.filter((p) => p.status.kind === 'idle'),
  };
}

function pjLede(list, needs) {
  if (!list.length) return '还没有项目。在下面加一个，或者把没归类的文件夹归成项目。';
  const sum = (k) => [...needs.values()].reduce((a, n) => a + n[k].length, 0);
  const due = list.filter((p) => needs.get(p.name)?.due).length;
  return `等你做的 <b>${sum('you')}</b> 件，能交给 agent 的 <b>${sum('agent')}</b> 件${due ? `；<b class="over">${due}</b> 个项目有到期的` : ''}。`;
}

async function renderProjects({ refresh = false } = {}) {
  state.route = { name: 'projects' };
  setTab('projects');
  if (refresh && pjBusy()) return;
  if (!$('.pj-page')) view.innerHTML = '<div class="page-head"><div class="ph-title"><h1>项目</h1></div><p class="lede">正在汇总各项目的提交、会话、记录和待办…</p></div>';
  const [d, o] = await Promise.all([api('/api/projects'), renderOverview()]);
  if (state.route?.name !== 'projects' || state.route.arg) return;
  const raw = JSON.stringify([d, o.todos]);
  if (state.pjRaw === raw && $('.pj-page')) return pjTvList();
  state.pjRaw = raw;
  const first = !$('[data-pa-list]');
  const open = Object.fromEntries(['.pj-idle', '.pj-manage'].map((k) => [k, $(k)?.open || false]));
  const needs = pjNeeds(o);
  const row = (p) => pjRow(p, needs.get(p.name) || PJ_EMPTY);
  const { main, idle } = pjGroups(d.projects, needs);
  // 没归到项目的待办：也是要做的，放在表的最后一行，不然没人看得见
  const none = needs.get(PJ_NONE);
  const noneRow = none ? `<div class="pj-row pj-none">
      <div class="pj-name"><span class="pj-ic"><span class="tv-ic" aria-hidden="true"><b>?</b></span></span><div><a class="pj-go" href="#/todos?pj=${encodeURIComponent(PJ_NONE)}">没归到项目的</a><small>${[none.wait && `在等 ${none.wait}`, none.miss && `缺信息 ${none.miss}`].filter(Boolean).join(' · ')}</small></div></div>
      <div class="pj-c pj-act"></div><div class="pj-tv"></div>${pjCell(none.you, PJ_NONE, 'you')}${pjCell(none.agent, PJ_NONE, 'agent')}<div class="pj-c pj-did"></div>
    </div>` : '';
  const opts = d.names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  const loose = d.loose.length ? `<h3>没归类的文件夹<small>最近 30 天有动静，名字对不上项目</small></h3>
      <div class="kb-list">${d.loose.map((l) => `<div class="pj-lrow">
        <div><b>${esc(l.folder)}</b><span>最近 ${esc(pjDay(l.last))}${l.git ? ` · 提交 ${l.git}` : ''}${l.sessions ? ` · 会话 ${l.sessions}` : ''}</span></div>
        <select data-loose="${esc(l.folder)}" aria-label="把 ${esc(l.folder)} 归到哪个项目">
          <option value="">归到…</option>${opts}
          <option value="__new">单独作为新项目</option>
          <option value="__ignore">不算项目，别再列出</option>
        </select>
      </div>`).join('')}</div>` : '';
  const add = `<form class="pj-add" id="pjAdd">
      <input name="name" maxlength="40" placeholder="新项目名，比如 my-new-site" aria-label="新项目名" autocomplete="off">
      <button class="btn small">加项目</button>
    </form>`;
  const manageOpen = open['.pj-manage'] || !d.projects.length;
  view.innerHTML = `<div class="pj-page">
    <div class="page-head"><div class="ph-title"><h1>项目</h1></div><p class="lede">${pjLede(d.projects, needs)}</p></div>
    ${d.projects.some((p) => Object.keys(p.acts).length) ? '<section class="od-chart pa" data-pa-list></section>' : ''}
    ${main.length || noneRow ? `<div class="pj-table kb-list">${PJ_HEAD}${main.map(([title, xs, cls]) => `<h2 class="pj-g${cls ? ` ${cls}` : ''}">${title}<small>${xs.length}</small></h2>${xs.map(row).join('')}`).join('')}${noneRow ? `<h2 class="pj-g">其他</h2>${noneRow}` : ''}</div>` : ''}
    ${idle.length ? `<details class="pj-idle"${open['.pj-idle'] ? ' open' : ''}><summary>还没动静或已经停了的 ${idle.length} 个</summary><div class="pj-table kb-list">${idle.map(row).join('')}</div></details>` : ''}
    <details class="pj-idle pj-manage"${manageOpen ? ' open' : ''}><summary>加项目、归类文件夹${d.loose.length ? `（${d.loose.length} 个文件夹没归类）` : ''}</summary>
      ${add}
      ${loose}
      ${d.hidden.length ? `<p class="pj-hidden">已隐藏：${d.hidden.map((n) => `<a class="link" href="${pjHref(n)}">${esc(n)}</a>`).join('、')}</p>` : ''}
    </details>
    ${kbFoot(`<p>“等你做”是标着你来做的、要你批的、卡住的、到期了还没人接的；“能交给 agent”是信息齐了、agent 现在就能领的。每格前面的数是一共几件，后面写最该先做的一件：到期的在前，其次是卡住的，再是新记的。“在等”“缺信息”只写件数。</p>
      <p>“最近做的”写最近的一条记录，绿色的“上线了”是那条记录里说的；没写记录的项目写最近一次提交。点项目进去看全部动态。</p>
      <p>“干活波动”数的是动静：一次提交、一次和 agent 的对话、一条记录、一件办完的待办各算一次，和日历看板一样数。上面的图按项目分色，近 30 天动得最多的 6 个各有颜色，其余的和那天太少画不出来的都算在灰色里；每行的小柱子按这个项目自己最高那天画，看的是起伏，多少看下面的数。文件夹名以项目名开头（忽略大小写和符号）就算进这个项目，比如 my-app-v2 算 my-app。</p>
      <p data-pj-tv-note hidden>日均访客是最近 ${PJ_TV_DAYS} 个完整日的，箭头和再往前 ${PJ_TV_DAYS} 天比；一个项目有几个站的加在一起，指上去看各站。域名按文件夹名对上项目。每个站的来源和走势在<a class="link" href="#/traffic">流量</a>。</p>`, '说明')}
  </div>`;
  tvIconBind();
  PA.list = d.projects;
  paListPaint(first);
  pjTvList();
  view.querySelectorAll('[data-loose]').forEach((el) => el.addEventListener('change', async () => {
    const folder = el.dataset.loose;
    const v = el.value;
    if (!v) return;
    el.disabled = true;
    try {
      if (v === '__new') await api('/api/projects/add', { method: 'POST', body: { name: folder, folder } });
      else await api('/api/projects/assign', { method: 'POST', body: { folder, project: v === '__ignore' ? '' : v } });
      toast(v === '__new' ? `已加项目 ${folder}` : v === '__ignore' ? `${folder} 不再列出` : `${folder} 已归到 ${v}`);
      el.blur();
      await renderProjects();
    } catch (e) {
      el.disabled = false;
      toast(e.message);
    }
  }));
  $('#pjAdd').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const name = ev.target.name.value.trim();
    if (!name) return;
    try {
      const out = await api('/api/projects/add', { method: 'POST', body: { name } });
      location.hash = pjHref(out.name);
    } catch (e) {
      toast(e.message);
    }
  });
}

// 项目页的动态：一件事一条，写清做了什么、上线没有、还等你什么。提交和会话收在每天最后；
// 没写记录的日子才把提交摆出来。最近 7 天摊开，更早的按周折起来
const PJ_OPEN_DAYS = 7;
const PJ_DAY_MAX = 6; // 一天先摆几件
const PJ_GIT_MAX = 4;
const pjFold = (key, summary, body, cls = 'kb-fold') => `<details class="${cls}" data-pj-k="${esc(key)}"><summary>${summary}</summary>${body}</details>`;

/** 等你做的一件：能勾的直接勾，等你批、等你确认的去待办页点 */
const pjTick = (t, name) => (t.tick === false
  ? `<a class="pj-tk" href="#/todos?pj=${encodeURIComponent(name)}&who=you"><i></i><span class="txt">${esc(t.text)}${pjTag(t)}</span></a>`
  : `<label class="todo pj-tk" data-stop><input class="check" type="checkbox" data-task="${esc(t.id)}" aria-label="完成"><span class="txt">${esc(t.text)}${pjTag(t)}</span></label>`);

function pjEvent(x, name) {
  const you = x.you.length ? `<div class="pj-need"><b>等你</b><div>${x.you.slice(0, 2).map((t) => pjTick(t, name)).join('')}${x.you.length > 2 ? `<a class="pj-n" href="#/todos?pj=${encodeURIComponent(name)}&who=you">还有 ${x.you.length - 2} 件</a>` : ''}</div></div>` : '';
  const prs = x.prs.map((p) => `<span class="pj-pr">${extLink(p.url, `#${p.n}`)}</span>`).join('');
  const tone = x.state === 'live' || x.later ? ' live' : x.state ? ' local' : '';
  return `<article class="pj-ev${tone}"><time>${esc(x.hm)}</time><div>
      <header><h3><a href="#/entry/${esc(x.id)}">${esc(x.title)}</a>${x.type ? `<span class="pj-tag">${esc(x.type)}</span>` : ''}</h3><span class="pj-ev-r">${prs}${pjLive(x)}</span></header>
      ${x.summary ? `<p>${esc(x.summary)}</p>` : ''}
      ${you}
    </div></article>`;
}

const pjCommitRow = (c) => {
  const g = pjCommit(c);
  return `<div class="pj-it"><time>${esc(c.hm)}</time><span class="pj-k">${esc(g.label)}</span><span class="pj-tt"${g.tip ? ` title="${esc(g.tip)}"` : ''}>${esc(g.text)}</span></div>`;
};
const pjTalkRow = (t) => `<div class="pj-it"><time>${esc(t.hm)}</time><span class="pj-k">${esc(PJ_TALK[t.who] || t.who)}</span><span class="pj-tt">${esc(t.ask)}</span></div>`;

/** 提交和会话的明细：先提交，再你问过的话；agent 自己派出去的任务只写几次 */
function pjRaw(day) {
  const asks = day.talks.filter((t) => t.ask);
  const mute = day.talks.length - asks.length;
  return `${day.commits.map(pjCommitRow).join('')}${asks.map(pjTalkRow).join('')}${mute ? `<p class="pj-more">另有 ${mute} 次会话是 agent 派出去的任务</p>` : ''}`;
}

function pjDayBlock(day, name) {
  const wk = '日一二三四五六'[parseDate(day.date).getDay()];
  const { events, closed, commits, talks } = day;
  const counts = [commits.length && `${commits.length} 个提交`, talks.length && `${talks.length} 次对话`].filter(Boolean).join(' · ');
  const ev = events.map((x) => pjEvent(x, name));
  const live = events.filter((x) => x.state === 'live').length;
  let body = ev.slice(0, PJ_DAY_MAX).join('');
  if (ev.length > PJ_DAY_MAX) body += pjFold(`${day.date}:ev`, `这天还有 ${ev.length - PJ_DAY_MAX} 件`, ev.slice(PJ_DAY_MAX).join(''), 'pj-sub');
  if (closed.length) body += `<p class="pj-closed"><b>了结待办 ${closed.length} 件</b>${closed.map(esc).join('；')}</p>`;
  if (events.length) {
    if (counts) body += pjFold(`${day.date}:raw`, counts, `<div class="pj-raw">${pjRaw(day)}</div>`, 'pj-sub');
  } else if (commits.length > PJ_GIT_MAX) {
    body += `<div class="pj-raw">${commits.slice(0, PJ_GIT_MAX).map(pjCommitRow).join('')}</div>`
      + pjFold(`${day.date}:raw`, `还有 ${commits.length - PJ_GIT_MAX} 个提交${talks.length ? ` · ${talks.length} 次对话` : ''}`, `<div class="pj-raw">${pjRaw({ ...day, commits: commits.slice(PJ_GIT_MAX) })}</div>`, 'pj-sub');
  } else if (commits.length || talks.length) body += `<div class="pj-raw">${pjRaw(day)}</div>`;
  const rel = relDay(day.date);
  const full = `${Number(day.date.slice(5, 7))} 月 ${Number(day.date.slice(8, 10))} 日`;
  const sum = events.length ? `做了 <b>${events.length}</b> 件${live ? ` · 上线 <b>${live}</b>` : ''}` : commits.length ? '没写记录，只有提交' : talks.length ? '只有对话' : '';
  return `<section class="pj-day" data-day="${day.date}"><div class="pj-dh"><b>${rel || full}</b><span>${rel ? `${full} ` : ''}周${wk}</span><em>${sum}</em></div><div class="pj-card">${body}</div></section>`;
}

function pjFeed(d) {
  const { days, counts } = d.feed;
  const f = state.pjF || 'all';
  if (!days.length) return `${kbSec({ title: '动态', sub: '最近 30 天' })}<div class="pj-card"><div class="kb-empty">最近 30 天没有找到这个项目的记录、提交或会话。如果它在别的文件夹里，在右边“项目设置”里把文件夹归进来。</div></div>`;
  const seg = counts.n ? `<div class="seg" role="group" aria-label="看哪些">${[['all', '全部', ''], ['live', '上线了', counts.live], ['you', '等你的', counts.you]].map(([k, label, n]) => `<button data-pj-f="${k}"${k === f ? ' class="on" aria-pressed="true"' : ''}>${label}${n === '' ? '' : ` ${n}`}</button>`).join('')}</div>` : '';
  const raw = days.flatMap((x) => x.commits).filter((c) => !c.zh && !/[㐀-鿿]/.test(c.title)).length;
  const zh = raw && f === 'all' ? `<button class="btn small" data-pj-zh${state.pjZh ? ' disabled' : ''} title="提交标题是英文的。点一下让 AI 翻成中文，翻过的存在本机，不再重复翻">${state.pjZh ? '正在翻译，大约一分钟…' : `把 ${raw} 条提交翻成中文`}</button>` : '';
  const bar = kbSec({ title: '动态', sub: '最近 30 天', right: zh + seg });
  if (f !== 'all') {
    const hit = days.map((x) => ({ ...x, events: x.events.filter((e) => (f === 'live' ? e.state === 'live' : e.you.length)), closed: [], commits: [], talks: [] })).filter((x) => x.events.length);
    return bar + (hit.length ? hit.map((x) => pjDayBlock(x, d.name)).join('') : '<div class="pj-card"><div class="kb-empty">最近 30 天没有</div></div>');
  }
  const since = addDays(today(), 1 - PJ_OPEN_DAYS);
  // 最近 7 天没怎么动的项目，也至少摊开最近 3 个有动静的日子
  const open = days.filter((x, i) => x.date >= since || i < 3);
  const weeks = new Map();
  for (const x of days.slice(open.length)) {
    const mon = addDays(x.date, -((parseDate(x.date).getDay() + 6) % 7));
    if (!weeks.has(mon)) weeks.set(mon, []);
    weeks.get(mon).push(x);
  }
  const old = [...weeks].map(([mon, xs]) => {
    // 写里面真有的日子：这一周靠后的几天可能已经在上面摊开了
    const to = xs[0].date;
    const from = xs.at(-1).date;
    const evs = xs.flatMap((x) => x.events);
    const live = evs.filter((x) => x.state === 'live').length;
    const git = xs.reduce((a, x) => a + x.commits.length, 0);
    const sum = evs.length ? `做了 <b>${evs.length}</b> 件${live ? ` · 上线 <b>${live}</b>` : ''}` : git ? `${git} 个提交，没写记录` : '只有对话';
    const md = (x) => `${Number(x.slice(5, 7))} 月 ${Number(x.slice(8, 10))} 日`;
    return pjFold(`wk:${mon}`, `<span>${from === to ? md(to) : `${md(from)} – ${md(to)}`}</span><em>${sum}</em>`, xs.map((x) => pjDayBlock(x, d.name)).join(''), 'pj-wk');
  }).join('');
  return bar + open.map((x) => pjDayBlock(x, d.name)).join('') + old;
}

/** 重画动态，展开着的折叠块保持展开 */
function pjFeedPaint(d) {
  const box = $('.pj-feed');
  if (!box) return;
  const open = new Set([...box.querySelectorAll('details[open][data-pj-k]')].map((x) => x.dataset.pjK));
  box.innerHTML = pjFeed(d);
  box.querySelectorAll('[data-pj-k]').forEach((x) => { x.open = open.has(x.dataset.pjK); });
}

// 网站数据：项目接了站点才有数字。服务端调本机的只读脚本并缓存 15 分钟；页面重画时先用上次的结果，不闪
const SITE_TTL = 15 * 60 * 1000;
const pjNum = (n) => Number(n ?? 0).toLocaleString('en-US');
/** 模型在网站上的叫法（接口给的 model_names，来自站点档案的 models）：有叫法显示叫法、悬停看库里的 id，没有就照旧显示 id */
const mdlName = (names, id) => (id && names?.[id]) || id;
const mdlHtml = (names, id) => (id && names?.[id] ? `<span title="${esc(`库里叫 ${id}`)}">${esc(names[id])}</span>` : esc(id));
const pjPct = (v) => (v === null || v === undefined ? '–' : `${(v * 100).toFixed(1)}%`);

/** 一个面板的头：名字、一句小字、右边的操作。和 board.js 的 kbPanel 同一种样子 */
const pjHd = (title, sub = '', acts = '') => `<div class="kb-ph"><div class="kb-ph-t"><b>${esc(title)}${sub ? `<small>${sub}</small>` : ''}</b></div>${acts ? `<span class="pj-acts">${acts}</span>` : ''}</div>`;
/** 几个数排一排：[标签, 数, 涨跌] */
const pjNums = (list) => `<div class="pj-nums">${list.filter(Boolean).map(([label, value, chg = '']) => `<div><span>${label}</span><b>${value}</b>${chg}</div>`).join('')}</div>`;

function pjSiteStats(s) {
  const t = s.now || {};
  const n = (label, tk, pct) => [label, pct ? pjPct(t[tk]) : pjNum(t[tk]), dvDelta({ tk, pct }, t, s.prev)];
  const now = s.today ? `<p class="pj-tvs-m">今天到现在：注册 ${pjNum(s.today.signups)}，已付订单 ${pjNum(s.today.paid_payments)}，不算在上面</p>` : '';
  const rows = [...s.rows].reverse().map((r) => `<tr><td>${esc(r.day.slice(5))}</td><td>${pjNum(r.signups)}</td><td>${pjNum(r.active_users)}</td><td>${pjNum(r.generations)}</td><td>${pjNum(r.paid_payments)}</td><td>${pjPct(r.success_rate)}</td></tr>`).join('');
  const models = s.models.length
    ? `<details class="kb-fold"><summary>成功生成最多的模型</summary>${s.models.map((m) => `<div class="pj-rec"><span>${mdlHtml(s.model_names, m.model)}</span><b>${pjNum(m.tasks)}</b></div>`).join('')}${s.models_total > s.models.length ? `<p class="pj-tvs-m">一共 ${s.models_total} 个模型有量</p>` : ''}</details>`
    : '';
  const mins = Math.max(0, Math.round((Date.now() - new Date(s.fetched_at).getTime()) / 60000));
  const how = `只算完整的日子，箭头和再往前 ${s.days} 天比，和总览、数据页是同一份数。按 UTC 分天，比北京时间晚 8 小时。${s.basis === 'tasks' ? '成功率按任务的最终状态算（失败和取消算失败，含免费任务）。' : '成功率按退款估算（1 − 退款笔数 ÷ 消耗笔数），失败没退款的算不进来。'}${mins < 1 ? '刚刚更新' : `${mins} 分钟前更新`}。`;
  return `${pjNums([
    n('注册', 'signups'),
    n('成功生成', 'generations'),
    n('已付订单', 'paid_payments'),
    n(s.basis === 'tasks' ? '成功率' : '估算成功率', 'success_rate', true),
  ])}
    ${now}
    <details class="kb-fold"><summary>一天一天看</summary><table class="pj-site-t"><thead><tr><th>日期</th><th>注册</th><th>活跃</th><th>生成</th><th>已付</th><th>成功率</th></tr></thead><tbody>${rows}</tbody></table></details>
    ${models}
    <details class="kb-fold"><summary>怎么算的</summary><p class="pj-tvs-m">${how}</p></details>`;
}

async function pjSiteFill(d, { fresh = false } = {}) {
  const box = $('[data-pj-site]');
  if (!box) return;
  const live = () => document.contains(box);
  const relink = async (site) => {
    try {
      await api(`/api/project/${encodeURIComponent(d.name)}`, { method: 'PATCH', body: { site } });
      document.activeElement?.blur();
      await renderProject(d.name);
    } catch (e) {
      toast(e.message);
    }
  };
  const paint = (body, actions = '') => {
    if (!live()) return;
    box.hidden = false;
    const rows = state.siteStats?.[d.site]?.data.rows || [];
    const span = rows.length ? `${gscMd(rows[0].day)} – ${gscMd(rows.at(-1).day)}` : '最近 7 天';
    box.innerHTML = `${pjHd('网站数据', d.site ? span : '', actions)}${body}`;
    box.querySelector('[data-site-refresh]')?.addEventListener('click', () => pjSiteFill(d, { fresh: true }));
    box.querySelector('[data-site-off]')?.addEventListener('click', () => relink(''));
    box.querySelector('[data-site-pick]')?.addEventListener('change', (ev) => ev.target.value && relink(ev.target.value));
  };
  if (!d.site) {
    // 没接站点：脚本里配了站点才给下拉框，没配就不占地方
    try {
      state.siteList ??= (await api('/api/sites')).sites;
    } catch {
      state.siteList = [];
    }
    if (!state.siteList.length) return;
    paint(`<p class="pj-note">接上后，这里显示这个站点最近 7 天的注册、使用量、付费和估算成功率。数据来自只读账号，只有按天汇总的数字。</p>
      <select data-site-pick aria-label="给这个项目接一个站点"><option value="">接一个站点…</option>${state.siteList.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select>`);
    return;
  }
  const acts = `<a class="text-btn" href="${dvHref(d.site)}">看走势</a><button class="text-btn" data-site-refresh>刷新</button><button class="text-btn" data-site-off title="不再显示 ${esc(d.site)} 的网站数据">断开</button>`;
  state.siteStats ??= {};
  const hit = state.siteStats[d.site];
  if (hit) paint(pjSiteStats(hit.data), acts);
  else paint('<div class="none">正在读取网站数据…</div>');
  if (hit && !fresh && Date.now() - hit.at < SITE_TTL) return;
  if (fresh) box.querySelector('[data-site-refresh]')?.setAttribute('disabled', '');
  try {
    const data = await api(`/api/site-stats?site=${encodeURIComponent(d.site)}${fresh ? '&fresh=1' : ''}`);
    state.siteStats[d.site] = { at: Date.now(), data };
    paint(pjSiteStats(data), acts);
  } catch (e) {
    if (hit) {
      paint(pjSiteStats(hit.data), acts);
      toast(`网站数据没更新：${e.message}`);
    } else paint(`<div class="none">读不到网站数据：${esc(e.message)}</div>`, acts);
  }
}

async function pjWorksFill(d) {
  const box = $('[data-pj-works]');
  if (!box || !d.site) return;
  const paint = (body, domain = '', href = '') => {
    if (!document.contains(box)) return;
    box.hidden = false;
    box.innerHTML = `${pjHd('作品', domain ? '最近 7 天' : '', href ? `<a class="text-btn" href="${href}">打开作品墙</a>` : '')}${body}`;
  };
  paint('<div class="none">正在读取作品…</div>');
  try {
    const s = await api(`/api/works/summary?site=${encodeURIComponent(d.site)}`);
    const href = s.off ? '' : wkHref(s.site);
    const kinds = Object.entries(s.counts?.by_kind || {}).filter(([, count]) => count > 0);
    const counts = s.counts
      ? `<div class="pj-tvs-n"><b>${pjNum(s.counts.total)}</b><span>次成功生成</span></div>
         <div class="pj-tvs-m">${kinds.map(([kind, count]) => `${esc(wkKind(kind))} ${pjNum(count)}`).join(' · ')}</div>`
      : `<div class="none">读不到作品数量：${esc(s.counts_error)}</div>`;
    const previews = s.previews.length
      ? `<a class="wk-cwall" href="${href}" aria-label="查看最近作品">${s.previews.map(wkMini).join('')}</a>`
      : `<div class="pj-tvs-m">${s.off ? '作品预览已关闭' : s.needs_sql ? '还未接入作品预览' : s.error ? `读不到作品预览：${esc(s.error)}` : '暂无作品预览'}</div>`;
    paint(counts + previews, s.domain || s.site, href);
  } catch (e) {
    paint(`<div class="none">读不到作品：${esc(e.message)}</div>`, d.site, wkHref(d.site));
  }
}

// 项目页的流量：服务端把 Plausible 的站点按文件夹名归到项目（projects.mjs 的 domainProjects），这里看最近 7 个完整日。
// 第一次要把所有站点查一遍，十来秒，所以先画项目，流量到了再补上；结果在页面里留 15 分钟，服务端也缓存 15 分钟
const PJ_TV_DAYS = 7;
function pjTraffic() {
  const hit = state.pjTv;
  if (hit && Date.now() - hit.at < SITE_TTL) return Promise.resolve(hit.data);
  state.pjTvLoad ??= api(`/api/traffic/projects?days=${PJ_TV_DAYS}`)
    .then((data) => {
      state.pjTv = { at: Date.now(), data };
      return data;
    })
    .finally(() => {
      state.pjTvLoad = null;
    });
  return state.pjTvLoad;
}

function pjTvApply(data) {
  document.querySelectorAll('.pj-row[data-pj] .pj-tv').forEach((cell) => {
    const sites = data?.projects[cell.closest('.pj-row').dataset.pj] || [];
    const ok = sites.filter((s) => !s.error && s.now);
    if (!ok.length) {
      cell.innerHTML = `<span class="pj-nil"${sites.length ? ` title="${esc(sites.map((s) => `${s.site} 读不到`).join('\n'))}"` : ''}>–</span>`;
      return;
    }
    const add = (k, f) => ok.reduce((a, s) => a + (s[k]?.[f] || 0), 0);
    const now = { visitors_days: add('now', 'visitors_days') };
    const prev = ok.some((s) => s.prev) ? { visitors_days: add('prev', 'visitors_days') } : null;
    cell.title = ok.map((s) => `${s.site} 日均 ${tvHidden() ? '•••' : pjNum(s.now.visitors_avg)}`).join('\n');
    // 一天不到 10 个人的站，涨跌几十倍也说明不了什么，不写
    const avg = add('now', 'visitors_avg');
    cell.innerHTML = `<b>${tvN(pjNum(avg))}</b>${avg < 10 ? '' : prev?.visitors_days ? dvDelta({ tk: 'visitors_days' }, now, prev) : '<span class="dv-d">前一段是 0</span>'}`;
  });
  const note = $('[data-pj-tv-note]');
  if (note) note.hidden = !data;
}

async function pjTvList() {
  if (state.pjTv) pjTvApply(state.pjTv.data);
  let data;
  try {
    data = await pjTraffic();
  } catch {
    if (!state.pjTv && state.route?.name === 'projects' && !state.route.arg) pjTvApply(null);
    return; // 流量读不到不影响项目页，数据页会说原因
  }
  if (state.route?.name === 'projects' && !state.route.arg) pjTvApply(data);
}

function pjTvSite(s, many) {
  const head = many ? `<div class="pj-tvs-h"><b>${tvIcon(s.site)} ${esc(s.site)}</b></div>` : '';
  if (s.error) return `<a class="pj-tvs" href="${tvHref(s.site)}">${head}<div class="pj-tvs-m">${many ? '' : `${esc(s.site)} `}读不到：${esc(s.error)}</div></a>`;
  const n = s.now;
  const src = s.sources || [];
  const rest = Math.max(0, 1 - src.reduce((a, x) => a + (x.share || 0), 0));
  const mix = src.length ? `<div class="pj-src">${kbMix([...src.map((x, i) => ({ v: x.share, c: KB_CC[i], name: `${x.name} ${pjPct(x.share)}` })), { v: rest > 0.005 ? rest : 0, c: 'var(--fill-2)', name: '其他' }])}
      <div>${src.map((x, i) => `<span><i style="background:${KB_CC[i]}"></i>${esc(x.name)} <b>${pjPct(x.share)}</b></span>`).join('')}</div></div>` : '';
  return `<a class="pj-tvs" href="${tvHref(s.site)}">${head}
    <div class="pj-tvs-n"><b>${tvN(pjNum(n.visitors_avg))}</b><span>日均访客</span>${dvDelta({ tk: 'visitors_days' }, n, s.prev)}${s.today ? `<em>今天 ${tvN(pjNum(s.today.visitors))}</em>` : ''}</div>
    ${mix}
    <div class="pj-tvs-m">浏览 ${tvN(pjNum(n.pageviews))} 页${n.bounce_rate !== null ? ` · 跳出 ${pjPct(n.bounce_rate)}` : ''}${n.visit_duration !== null ? ` · 停留 ${tvDur(n.visit_duration)}` : ''}</div>
  </a>`;
}

async function pjTvFill(d) {
  const box = $('[data-pj-tv]');
  if (!box || !d.traffic_sites?.length) return;
  const paint = (body) => {
    if (!document.contains(box)) return;
    box.hidden = false;
    box.innerHTML = `${pjHd('流量', `最近 ${PJ_TV_DAYS} 天`, tvHideBtn())}${body}`;
    tvIconBind(box);
  };
  const body = (data) => {
    const sites = data.projects[d.name] || [];
    if (!sites.length) return '<div class="none">这个项目的站点还没有流量数据</div>';
    return `${sites.map((s) => pjTvSite(s, sites.length > 1)).join('')}
      <details class="kb-fold"><summary>怎么算的</summary><p class="pj-tvs-m">按北京时间分天，只算完整的日子，箭头和再往前 ${data.days} 天比。访客每天去重，所以给日均。来源占比按全部来源的访客合计算。${esc(dvAge(sites.find((s) => s.fetched_at)?.fetched_at))}。</p></details>`;
  };
  if (state.pjTv) paint(body(state.pjTv.data));
  else paint(`<div class="none">正在读取 ${esc(d.traffic_sites.join('、'))} 的流量…</div>`);
  try {
    paint(body(await pjTraffic()));
  } catch (e) {
    if (!state.pjTv) paint(`<div class="none">读不到流量：${esc(e.message)}</div>`);
  }
}

// 项目页的搜索数据从 Google 和 Bing 的本机归档读，分别显示报表的日期。
const gscMd = (d) => d.slice(5).replace('-', '/');
function gscDelta(a, b, { lowerIsBetter = false } = {}) {
  if (a === null || b === null || a === undefined || b === undefined) return '<span class="dv-d">–</span>';
  if (lowerIsBetter) {
    const diff = b - a; // 排名数字变小是变好
    return Math.abs(diff) < 0.05 ? DV_FLAT : dvChg(diff > 0, `${Math.abs(diff).toFixed(1)} 名`);
  }
  if (a === b) return DV_FLAT;
  if (!b) return dvChg(true, '前一段是 0');
  const r = ((a - b) / b) * 100;
  return dvChg(r > 0, `${Math.abs(r) >= 100 ? Math.round(Math.abs(r)) : Math.abs(r).toFixed(1)}%`);
}
const gscPos = (p) => (p === null || p === undefined ? '–' : p.toFixed(1));

const pjSearchNums = (n, prev) => pjNums([
  ['点击', tvN(pjNum(n.clicks)), gscDelta(n.clicks, prev.clicks)],
  ['展示', tvN(pjNum(n.impressions)), gscDelta(n.impressions, prev.impressions)],
  ['点击率', pjPct(n.ctr)],
]);
const pjSearchHead = (site, href, many) => (many ? `<div class="pj-tvs-h"><a class="link" href="${href}"><b>${esc(site)}</b></a></div>` : '');

function pjGscSite(s, many) {
  const head = pjSearchHead(s.site, gsHref(s.site, '7d'), many || s.missing);
  if (s.missing) return `<div class="pj-tvs">${head}<div class="pj-tvs-m">GSC 读不到，没有归档。要在这个站的 GSC → 设置 → 用户和权限，把只读服务账号加成“受限”用户</div></div>`;
  const n = s.now;
  const q = s.queries.map((x) => `<tr><td>${esc(x.query)}</td><td>${tvN(pjNum(x.clicks))}</td><td>${tvN(pjNum(x.impressions))}</td><td>${gscPos(x.position)}</td></tr>`).join('');
  return `<div class="pj-tvs">${head}
    ${pjNums([
    ['点击', tvN(pjNum(n.clicks)), gscDelta(n.clicks, s.prev.clicks)],
    ['展示', tvN(pjNum(n.impressions)), gscDelta(n.impressions, s.prev.impressions)],
    ['平均排名', gscPos(n.position), gscDelta(n.position, s.prev.position, { lowerIsBetter: true })],
  ])}
    ${q ? `<table class="pj-site-t pj-gsc-q"><thead><tr><th>查询词</th><th>点击</th><th>展示</th><th>排名</th></tr></thead><tbody>${q}</tbody></table>` : '<div class="pj-tvs-m">这几天没有查询词数据</div>'}
  </div>`;
}

function pjBingSite(s, prevTo, many) {
  const head = pjSearchHead(s.site, bgHref(s.site, '7d'), many);
  if (!s.now) return `<div class="pj-tvs">${head}<div class="pj-tvs-m">${s.waiting ? '已接入，Bing 暂未返回搜索数据' : '暂无 Bing 归档'}</div></div>`;
  return `<div class="pj-tvs">${head}${pjSearchNums(s.now, s.first_date > prevTo ? {} : s.prev)}</div>`;
}

async function pjSearchFill(d) {
  const boxes = { google: $('[data-pj-google]'), bing: $('[data-pj-bing]') };
  if (!boxes.google) return;
  const [google, bing] = await Promise.allSettled([
    api(`/api/gsc/projects?days=${PJ_TV_DAYS}`),
    api('/api/bing/overview?range=7d'),
  ]);
  if (!document.contains(boxes.google)) return;
  const paint = (key, title, data, href, body, note) => {
    boxes[key].hidden = false;
    boxes[key].innerHTML = `${pjHd(title, `${esc(gscMd(data.from))} – ${esc(gscMd(data.to))}`, href ? `<a class="text-btn" href="${href}">看报告</a>` : '')}${body}
      <details class="kb-fold"><summary>怎么算的</summary><p class="pj-tvs-m">${note}</p></details>`;
  };
  const g = google.value;
  const gs = g?.available ? g.projects[d.name] || [] : [];
  if (gs.length) {
    paint('google', 'Google 搜索', g, gs.length === 1 && !gs[0].missing ? gsHref(gs[0].site, '7d') : '', gs.map((s) => pjGscSite(s, gs.length > 1)).join(''),
      '按太平洋时间分天，只算 Google 已经补完数的日子，所以比今天晚三四天，和总览同一段。箭头和再往前 7 天比。');
  }
  const b = bing.value;
  const bs = b?.available ? [...b.sites, ...b.missing].filter((s) => s.project === d.name) : [];
  if (bs.length) {
    paint('bing', 'Bing 搜索', b, bs.length === 1 && bs[0].now ? bgHref(bs[0].site, '7d') : '', bs.map((s) => pjBingSite(s, b.prev_to, bs.length > 1)).join(''),
      '按 UTC 分天。涨跌对比上一个 7 天。');
  }
}

/** 右上的两块：等你做的、能交给 agent 的，各列最急的几件，能直接勾；全部在待办页 */
const PJ_TD_MAX = 5;
function pjTodoBox(list, name, who, { asks = [], extra = '' } = {}) {
  const href = `#/todos?pj=${encodeURIComponent(name)}&who=${who}`;
  const n = list.length + asks.length;
  const ask = asks.map((a) => `<div class="pj-tk"><i></i><span class="txt">${esc(a.summary)}${PJ_GAP}<span class="pj-tag">等你拍板${a.days_open != null ? `，拖了 ${a.days_open} 天` : ''}</span></span></div>`).join('');
  return `<section class="kb-panel pj-box${who === 'you' && n ? ' you' : ''}">
    ${pjHd(PJ_WHO[who], n ? `<em>${n}</em>` : '', list.length > PJ_TD_MAX ? `<a class="text-btn" href="${href}">看全部</a>` : '')}
    ${n ? `<div class="pj-tks">${list.slice(0, PJ_TD_MAX).map((t) => pjTick(t, name)).join('')}${ask}</div>` : `<p class="pj-tvs-m">${who === 'you' ? '没有等你的' : '没有现在能领的'}</p>`}
    ${extra}</section>`;
}

async function renderProject(name, { refresh = false } = {}) {
  state.route = { name: 'projects', arg: name };
  setTab('projects');
  if (refresh && pjBusy()) return;
  let d;
  let o;
  try {
    [d, o] = await Promise.all([api(`/api/project/${encodeURIComponent(name)}`), renderOverview()]);
  } catch (e) {
    view.innerHTML = `<a class="pj-back" href="#/projects">${chev(-1)}全部项目</a><div class="empty"><b>打不开这个项目</b>${esc(e.message)}</div>`;
    return;
  }
  if (state.route?.arg !== name) return;
  const need = pjNeeds(o).get(name) || PJ_EMPTY;
  const raw = JSON.stringify([d, need]);
  if (state.pjRaw === raw && $('.pj-detail')) return;
  const first = !$('.pj-detail') || $('.pj-detail').dataset.name !== name;
  const openKeys = first ? [] : [...view.querySelectorAll('.pj-feed details[open][data-pj-k]')].map((x) => x.dataset.pjK);
  state.pjRaw = raw;
  if (first) Object.assign(state, { pjF: 'all', pjZh: false });
  const week = pjWeek(d.latest);
  const sites = d.traffic_sites || [];
  const meta = [
    ...sites.map((s) => `<a class="pj-dom" href="https://${esc(s)}" target="_blank" rel="noopener noreferrer">${esc(s)}<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M3 2h5v5M8 2 2.5 7.5"/></svg></a>`),
    week || (d.last ? `最近一次动是 <b>${esc(pjAgo(d))}</b>` : '还没找到这个项目的动静'),
  ].join('<i>·</i>');
  const stageOpts = ['', ...d.stages].map((s) => `<option value="${esc(s)}"${s === d.stage ? ' selected' : ''}>${s ? esc(s) : '阶段：没定'}</option>`).join('');
  const done = d.done.length ? `<details class="kb-fold"><summary>最近完成 ${d.done.length} 件</summary>${d.done.map((x) => `<a class="pj-rec done" href="#/entry/${esc(x.entry_id)}"><span>${esc(x.text)}</span><time>${esc(pjDay(x.at.slice(0, 10)))}</time></a>`).join('')}</details>` : '';
  const idle = [need.wait && `${need.wait} 件在等别的事`, need.miss && `${need.miss} 件缺信息`].filter(Boolean).join('，');
  const mine = new Set(d.folders.map((f) => f.folder));
  const folders = (d.folders.length
    ? d.folders.map((f) => `<div class="pj-fold"><b>${esc(f.folder)}</b><span>${f.last ? `最近 ${esc(pjDay(f.last))}` : '30 天没动'}${f.manual ? ' · 手动归的' : ''}</span><button class="text-btn" data-pj-unfolder="${esc(f.folder)}">移出</button></div>`).join('')
    : '<p class="pj-tvs-m">还没有文件夹算进这个项目</p>')
    + `<select data-pj-addfolder aria-label="把文件夹归进这个项目"><option value="">把代码目录下的文件夹归进来…</option>${d.all_folders.filter((f) => !mine.has(f)).map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('')}</select>`;
  const setOpen = !first && $('.pj-set')?.open;
  view.innerHTML = `<div class="pj-detail" data-name="${esc(d.name)}">
    <a class="pj-back" href="#/projects">${chev(-1)}全部项目</a>
    <header class="pj-hero">
      ${pjIcon(d, ' lg')}
      <div class="pj-hero-m"><div class="pj-hero-t"><h1>${esc(d.name)}</h1>${pjStatus(d.status)}</div><p>${meta}</p></div>
      <div class="pj-hero-a">
        <select data-pj-stage aria-label="阶段">${stageOpts}</select>
        ${sites.map((s) => `<a class="btn small" href="#/site/${encodeURIComponent(s)}" title="${esc(s)} 的订单、数据、流量、搜索、作品收成一页">${sites.length > 1 ? `${esc(s)} 总表` : '站点总表'}</a>`).join('')}
        <button class="btn small primary" data-pj-ask>问 Agent</button>
      </div>
      <input class="pj-goal" data-pj-goal maxlength="120" value="${esc(d.goal)}" placeholder="写一句现在的目标，比如：月底前上线付费" aria-label="目标">
    </header>
    <div class="pj-cols">
      <div>${Object.keys(d.acts).length ? '<section class="od-chart pa" data-pa-one></section>' : ''}<div class="pj-feed"></div>
        ${d.entries_total ? `<a class="pj-all" href="#/archive?project=${encodeURIComponent(d.name)}">看这个项目的全部 ${d.entries_total} 条记录</a>` : ''}</div>
      <div class="pj-side">
        ${pjTodoBox(need.you, d.name, 'you', { asks: d.asks, extra: done })}
        ${pjTodoBox(need.agent, d.name, 'agent', { extra: idle ? `<a class="pj-n" href="#/todos?pj=${encodeURIComponent(d.name)}">另有 ${idle}</a>` : '' })}
        <section class="kb-panel pj-box" data-pj-tv hidden></section>
        <section class="kb-panel pj-box" data-pj-google hidden></section>
        <section class="kb-panel pj-box" data-pj-bing hidden></section>
        <section class="kb-panel pj-box" data-pj-site hidden></section>
        <section class="kb-panel pj-box" data-pj-works hidden></section>
        <details class="kb-panel pj-box pj-set"${setOpen ? ' open' : ''}><summary>项目设置<small>${d.folders.length} 个文件夹</small></summary>
          <p class="pj-tvs-m">这些文件夹里的提交和 Claude、Codex 会话算进这个项目。</p>${folders}
          <button class="text-btn" data-pj-hide>${d.hidden ? '恢复显示在列表里' : '从列表隐藏这个项目'}</button></details>
      </div>
    </div>
  </div>`;
  if (first && !refresh) scrollTo({ top: 0 });
  tvIconBind();
  PA.detail = d;
  paDetailPaint(first);
  pjFeedPaint(d);
  view.querySelectorAll('.pj-feed [data-pj-k]').forEach((x) => { x.open = openKeys.includes(x.dataset.pjK); });
  $('.pj-feed').addEventListener('click', async (ev) => {
    const f = ev.target.closest('[data-pj-f]');
    if (f) {
      state.pjF = f.dataset.pjF;
      pjFeedPaint(d);
      return;
    }
    if (!ev.target.closest('[data-pj-zh]') || state.pjZh) return;
    state.pjZh = true;
    pjFeedPaint(d);
    try {
      const out = await api(`/api/project/${encodeURIComponent(d.name)}/commits-zh`, { method: 'POST', body: {} });
      toast(out.left ? `翻好 ${out.done} 条，还有 ${out.left} 条，再点一次` : `翻好 ${out.done} 条`);
    } catch (e) {
      toast(e.message);
    }
    if (state.route?.arg !== d.name) return;
    state.pjZh = false;
    state.pjRaw = '';
    await renderProject(d.name, { refresh: true });
  });
  pjTvFill(d);
  pjSearchFill(d);
  pjSiteFill(d);
  pjWorksFill(d);
  const patch = async (body) => {
    try {
      await api(`/api/project/${encodeURIComponent(d.name)}`, { method: 'PATCH', body });
    } catch (e) {
      toast(e.message);
    }
  };
  const assign = async (folder, project) => {
    try {
      await api('/api/projects/assign', { method: 'POST', body: { folder, project } });
      document.activeElement?.blur();
      await renderProject(d.name);
    } catch (e) {
      toast(e.message);
    }
  };
  $('[data-pj-stage]').addEventListener('change', (ev) => {
    patch({ stage: ev.target.value });
    ev.target.blur();
  });
  const goal = $('[data-pj-goal]');
  goal.addEventListener('change', () => patch({ goal: goal.value }));
  goal.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.isComposing) goal.blur();
  });
  goal.addEventListener('blur', () => setTimeout(() => refreshSoon(), 50));
  $('[data-pj-ask]').addEventListener('click', () => {
    state.pendingAsk = `${d.name} 最近推进到哪了？接下来最该做什么？`;
    location.hash = '#/chat';
  });
  $('[data-pj-hide]').addEventListener('click', async () => {
    await patch({ hidden: !d.hidden });
    toast(d.hidden ? '已恢复到列表里' : '已从列表隐藏，在项目页底部能找回来');
    await renderProject(d.name);
  });
  $('[data-pj-addfolder]').addEventListener('change', (ev) => ev.target.value && assign(ev.target.value, d.name));
  view.querySelectorAll('[data-pj-unfolder]').forEach((b) => b.addEventListener('click', () => assign(b.dataset.pjUnfolder, '')));
}

// ---------- 数据 ----------
// 数据页本身（总览和单站）在 data-site.js 里。这里留着流量页也用的小工具：天数、涨跌、小折线、时间段按钮。
const tvDur = (v) => (v === null || v === undefined ? '–' : v >= 60 ? `${Math.floor(v / 60)}分${String(Math.round(v % 60)).padStart(2, '0')}秒` : `${Math.round(v)}秒`);
const dvFmt = (m, v) => (v === null || v === undefined ? '–' : m.pct ? pjPct(v) : m.dur ? tvDur(v) : pjNum(v));
/**
 * 看哪段时间：1 是“今天”（0 点到现在），其余是 7/14/30/90 天。流量页和数据页共用一个记忆：
 * 天数记在 jot.dvDays，“今天”是另一个开关 jot.dmToday，选回几天时关掉，原来的天数还在
 */
const dvDays = () => {
  let t = state.dvToday;
  let n = state.dvDays;
  try {
    t ??= localStorage.getItem('jot.dmToday') === '1';
    n ??= Number(localStorage.getItem('jot.dvDays'));
  } catch {}
  return t ? 1 : [7, 14, 30, 90].includes(n) ? n : 7;
};
function dvSetDays(n) {
  state.dvToday = n === 1;
  state.dmDay = null; // 数据页按天看时选的过去某一天（data-site.js 的 dmSetDay 随后再设上）
  if (n !== 1) state.dvDays = n;
  try {
    localStorage.setItem('jot.dmToday', n === 1 ? '1' : '0');
    if (n !== 1) localStorage.setItem('jot.dvDays', String(n));
  } catch {}
}

/**
 * 一个涨跌标记：箭头加文字，再按好坏上色（绿是变好、红是变差），不只靠颜色。
 * lowGood：跳出率、失败率、排名这种越低越好的，跌了是变好。卡片上的大一点、带浅底（style.css 的 .dv-chg）
 */
const dvChg = (up, text, lowGood = false) => `<span class="dv-d dv-chg ${up ? 'up' : 'down'} ${up !== Boolean(lowGood) ? 'good' : 'bad'}"><i>${up ? '▲' : '▼'}</i>${text}</span>`;
const DV_FLAT = '<span class="dv-d dv-chg">持平</span>';

/** 和前一段比：数量看涨跌百分比，成功率看差了几个点。m.inv 是越低越好（跳出率） */
function dvDelta(m, now, prev) {
  if (!prev) return '<span class="dv-d">没有更早的数据可比</span>';
  const a = now[m.tk];
  const b = prev[m.tk];
  if (a === null || b === null || a === undefined || b === undefined) return '<span class="dv-d">–</span>';
  if (m.pct) {
    const pts = (a - b) * 100;
    return Math.abs(pts) < 0.05 ? DV_FLAT : dvChg(pts > 0, `${Math.abs(pts).toFixed(1)} 个点`, m.inv);
  }
  if (a === b) return DV_FLAT;
  if (!b) return dvChg(true, '前一段是 0', m.inv);
  const r = ((a - b) / b) * 100;
  return dvChg(r > 0, `${Math.abs(r) >= 100 ? Math.round(Math.abs(r)) : Math.abs(r).toFixed(1)}%`, m.inv);
}

const dvNice = (v) => {
  if (v <= 5) return 5;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= v);
};

/**
 * 一项指标的折线：一条线一个刻度。完整的日子连实线，到今天那一段是虚线，今天是空心点。鼠标移上去看那天的数。
 * 流量页的“今天”自己给点（pts：今天每小时，最后一个小时没过完标 today）、悬停时的说法（when）和图说（per）
 */
const dvWhen = (p) => `${p.day.slice(5)}${p.today ? '（今天，进行中）' : ''}`;
function dvChart(d, m, { compact = false, area = false, pts: given, when = dvWhen, per = '每天' } = {}) {
  const pts = given || [...d.rows.map((r) => ({ day: r.day, v: r[m.rk] })), ...(d.today && !compact ? [{ day: d.today.day, v: d.today[m.rk], today: true }] : [])]; // 小图只画完整的日子，今天没过完会把形状压扁
  const n = pts.length;
  if (!n) return '<div class="dv-chart none">没有数据</div>';
  const vals = pts.map((p) => p.v).filter((v) => v !== null && v !== undefined);
  const max = m.pct ? 1 : dvNice(Math.max(1, ...vals));
  // 详情图从 0 画起，高低能直接比；总览里的小图没有刻度，只看形状，按自己的高低撑开
  // 成功率挤在高处，从 0 画看不出起伏：下沿取到最低值下面的整十，并把下沿标出来
  // 流量卡片的面积图也从 0 画起：全是 0 的站贴在底上，一眼看出没流量
  const lo = !vals.length || area ? 0 : compact ? Math.min(...vals) : m.pct ? Math.max(0, Math.floor(Math.min(...vals) * 10 - 0.5) / 10) : 0;
  const hi = compact && vals.length ? Math.max(...vals) : max;
  const x = (i) => ((i + 0.5) / n) * 100;
  const y = (v) => (hi === lo ? (area ? 100 : 50) : 100 - ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * 100);
  const ok = (p) => p && p.v !== null && p.v !== undefined;
  let solid = '';
  let pen = false;
  pts.forEach((p, i) => {
    if (p.today || !ok(p)) {
      pen = false;
      return;
    }
    solid += `${pen ? 'L' : 'M'}${x(i).toFixed(2)} ${y(p.v).toFixed(2)}`;
    pen = true;
  });
  const last = pts[n - 1];
  const before = pts[n - 2];
  const dash = last.today && ok(last) && ok(before) ? `M${x(n - 2).toFixed(2)} ${y(before.v).toFixed(2)}L${x(n - 1).toFixed(2)} ${y(last.v).toFixed(2)}` : '';
  const hits = pts.map((p, i) => {
    const tip = `${when(p)}：${dvFmt(m, p.v)}`;
    const side = x(i) < 22 ? ' l' : x(i) > 78 ? ' r' : '';
    return `<i class="dv-hit${side}${p.today ? ' today' : ''}" data-tip="${esc(tip)}">${ok(p) ? `<b style="top:${y(p.v).toFixed(2)}%"></b>` : ''}</i>`;
  }).join('');
  const label = `${m.label}${per}的走势：${pts.map((p) => `${when(p)} ${dvFmt(m, p.v)}`).join('，')}`;
  const full = pts.filter((p) => !p.today);
  const fill = area && full.length > 1 && full.every(ok) ? `<path class="area" d="${solid}L${x(full.length - 1).toFixed(2)} 100L${x(0).toFixed(2)} 100Z"/>` : '';
  return `<div class="dv-chart${compact ? ' compact' : ''}${area ? ' area' : ''}">
    ${compact ? '' : `<span class="dv-max">${esc(dvFmt(m, max))}</span>${lo ? `<span class="dv-min">${esc(dvFmt(m, lo))}</span>` : ''}`}
    <div class="dv-plot" role="img" aria-label="${esc(label)}">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${compact ? '' : '<path class="grid" d="M0 50H100"/>'}${fill}<path d="${solid}"/>${dash ? `<path class="dash" d="${dash}"/>` : ''}</svg>
      <div class="dv-hits">${hits}</div>
    </div>
    ${compact ? '' : `<div class="dv-x"><span>${esc(pts[0].day.slice(5))}</span><span>${last.today ? '今天' : esc(last.day.slice(5))}</span></div>`}
  </div>`;
}

const dvSeg = (days) => `<div class="seg" role="group" aria-label="看哪段时间">${[[1, '今天'], [7, '7 天'], [14, '14 天'], [30, '30 天'], [90, '90 天']].map(([n, label]) => `<button data-dv-days="${n}"${n === days ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`).join('')}</div>`;
const dvAge = (iso) => {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return mins < 1 ? '刚刚更新' : `${mins} 分钟前更新`;
};
function dvBind(render) {
  view.querySelectorAll('[data-dv-days]').forEach((b) => b.addEventListener('click', () => {
    dvSetDays(Number(b.dataset.dvDays));
    render();
  }));
  $('[data-dv-refresh]')?.addEventListener('click', (ev) => {
    ev.target.disabled = true;
    render({ fresh: true });
  });
}

// ---------- 流量 ----------
// 和业务数据同一页、两个标签：流量来自 Plausible（见 src/traffic.mjs），按站点设的时区分天（现在都是北京时间），
// 业务数据按 UTC 分天，所以两边不放在同一行比。对比只用完整的日子，今天单独标“进行中”。
const TV_METRICS = [
  { rk: 'visitors', tk: 'visitors_avg', label: '访客', sub: '日均' },
  { rk: 'visits', tk: 'visits', label: '访问次数', detail: true },
  { rk: 'pageviews', tk: 'pageviews', label: '浏览量' },
  { rk: 'bounce_rate', tk: 'bounce_rate', label: '跳出率', pct: true, inv: true },
  { rk: 'visit_duration', tk: 'visit_duration', label: '平均停留', dur: true },
];
const tvHref = (site) => `#/traffic/${encodeURIComponent(site)}`;

// 隐藏人数：访客、访问、浏览这些人数换成 •••，防止旁边的人看到。开关记在本机浏览器里，下次进来还是藏着。
// 靠 <html class="tv-hide"> 和 CSS 盖住，切换不用重画；涨跌百分比、跳出率、停留不是人数，照常显示。
// 带具体人数的悬停提示写在 data-tv-title 里，藏着的时候不挂 title。
try {
  if (localStorage.getItem('jot.tvHide') === '1') document.documentElement.classList.add('tv-hide');
} catch {}
const tvHidden = () => document.documentElement.classList.contains('tv-hide');
const tvN = (s) => `<span class="tv-n"><span class="tv-v">${s}</span></span>`;
const tvTitle = (t) => (t ? ` data-tv-title="${esc(t)}"${tvHidden() ? '' : ` title="${esc(t)}"`}` : '');
// 左右拨的开关：拨到右边（亮）是藏着
const TV_HIDE_TIP = (on) => (on ? '人数藏着，下次进来也是藏着的；拨回左边就显示' : '拨到右边，把人数换成 •••，防止旁边的人看到');
const tvHideBtn = () => `<button type="button" class="tv-sw" role="switch" aria-checked="${tvHidden()}" data-tv-hide title="${TV_HIDE_TIP(tvHidden())}"><span class="tv-sw-t" aria-hidden="true"><i></i></span><span class="tv-sw-l">隐藏人数</span></button>`;
function tvSetHidden(on) {
  document.documentElement.classList.toggle('tv-hide', on);
  try {
    localStorage.setItem('jot.tvHide', on ? '1' : '0');
  } catch {}
  document.querySelectorAll('[data-tv-hide]').forEach((b) => {
    b.setAttribute('aria-checked', String(on));
    b.title = TV_HIDE_TIP(on);
  });
  document.querySelectorAll('[data-tv-title]').forEach((el) => (on ? el.removeAttribute('title') : el.setAttribute('title', el.dataset.tvTitle)));
  toast(on ? '人数已藏起来，下次进来也是藏着的' : '人数已显示');
}
document.addEventListener('click', (ev) => {
  const b = ev.target.closest?.('[data-tv-hide]');
  if (!b) return;
  ev.preventDefault();
  ev.stopPropagation();
  tvSetHidden(!tvHidden());
});
const TV_NOTE_HEAD = '流量来自 Plausible，按北京时间分天（站点在 Plausible 里设的时区），和业务数据的 UTC 不一样。';
const TV_NOTE_TAIL = '来源名和页面路径是访客浏览器上报的，可能有刷量的假数据。';
const TV_NOTE = `${TV_NOTE_HEAD}对比只算完整的日子，今天还没过完，单独标“进行中”。访客是每天去重的人数，跨天不能相加，这里给日均；跳出率和平均停留按访问次数加权。${TV_NOTE_TAIL}`;
const TV_TODAY_NOTE = `${TV_NOTE_HEAD}“今天”从 0 点算到现在。访客和浏览量和昨天 0 点到同一时刻比：浏览量按小时相加，正在过的这个小时按过了几分钟折算；访客每小时单独去重、不能相加，“昨天此时”的访客是按昨天每小时访客的比例从昨天全天估出来的，所以写“约”。跳出率和平均停留是比例和平均，和昨天全天比。小图是今天每小时的数，最后一个小时还没过完，画成虚线。${TV_NOTE_TAIL}`;

// ---------- “今天”：今天到现在，和昨天到同一时刻比（后端给 same_time、yesterday、hours） ----------
const tvToday = (s) => s.days === 1;
const tvLink = (s) => `${tvHref(s.site)}${tvToday(s) ? '?period=day' : ''}`;
/** 今天每小时的点：没过完的最后一个小时标 today，画虚线 */
const tvHourPts = (s, m) => {
  const hs = s.hours?.today || [];
  const live = Boolean(s.until) && s.until !== '24:00';
  return hs.map((r, i) => ({ day: r.hour, v: r[m.rk], today: live && i === hs.length - 1 }));
};
const tvHourWhen = (p) => `${Number(p.day.slice(0, 2))} 时${p.today ? '（这个小时还没过完）' : ''}`;
const tvSpark = (s, m, opts = {}) => (tvToday(s) ? dvChart(s, m, { compact: true, ...opts, pts: tvHourPts(s, m), when: tvHourWhen, per: '今天每小时' }) : dvChart(s, m, { compact: true, ...opts }));
/** 和昨天到同一时刻比：昨天此时是 0、今天有人时只给箭头（旁边写着“昨天此时 0”） */
const tvVsSame = (m, v, b) => (!m.pct && b === 0 && v > 0 ? dvChg(true, '', m.inv) : dvDelta(m, { [m.tk]: v }, { [m.tk]: b }));
/** “今天”一格的涨跌：人数和昨天此时比，跳出率和停留和昨天全天比；旁边写上比的是多少 */
function tvTodayVs(m, s) {
  if (m.pct || m.dur) {
    const y = s.yesterday?.[m.tk];
    return y === null || y === undefined ? '<span class="dv-d">昨天没有数</span>' : `${dvDelta(m, s.now, s.yesterday)}<span class="dv-d">昨天全天 ${dvFmt(m, y)}</span>`;
  }
  const b = s.same_time?.[m.tk];
  if (b === null || b === undefined) return s.yesterday ? `<span class="dv-d">昨天全天 ${tvN(pjNum(s.yesterday[m.tk]))}</span>` : '<span class="dv-d">没有昨天的数</span>';
  return `${tvVsSame(m, s.now[m.tk], b)}<span class="dv-d">昨天此时${m.rk === 'visitors' ? '约' : ''} ${tvN(pjNum(b))}</span>`;
}
const tvColName = (m, today) => `${m.label}${m.sub && !today ? `（${m.sub}）` : ''}`;

function tvSource(s) {
  if (!s.top) return '<div class="dv-cell" data-l="主要来源"><span class="dv-d">–</span></div>';
  return `<div class="dv-cell tv-src" data-l="主要来源"><b title="${esc(s.top.name)}">${esc(s.top.name)}</b><span class="dv-d">${pjPct(s.top.share)}</span></div>`;
}

const tvLiveBadge = (site) => `<span class="tv-live" data-tv-live="${esc(site)}" title="最近 5 分钟实时在线人数" hidden><i></i><span></span></span>`;

function tvRow(s) {
  const q = esc(`${s.site} ${s.project || ''}`.toLowerCase());
  if (s.error) return `<a class="dv-row" href="${tvLink(s)}" data-q="${q}"><div class="dv-name"><b>${tvIcon(s.site)}${esc(s.site)}${tvLiveBadge(s.site)}</b></div><div class="dv-err">读不到：${esc(s.error)}</div></a>`;
  const today = tvToday(s);
  const cells = TV_METRICS.filter((m) => !m.detail).map((m) => `<div class="dv-cell" data-l="${tvColName(m, today)}">
      <b>${m.pct || m.dur ? dvFmt(m, s.now[m.tk]) : tvN(dvFmt(m, s.now[m.tk]))}</b>${today ? tvTodayVs(m, s) : dvDelta(m, s.now, s.prev)}
      ${tvSpark(s, m)}
    </div>`).join('');
  const sub = today ? s.yesterday && `昨天全天 ${tvN(pjNum(s.yesterday.visitors_days))} 人` : s.today && `今天到现在 ${tvN(pjNum(s.today.visitors))} 人`;
  return `<a class="dv-row" href="${tvLink(s)}" data-q="${q}">
    <div class="dv-name"><b>${tvIcon(s.site)}${esc(s.site)}${tvLiveBadge(s.site)}</b>${sub ? `<span>${sub}</span>` : ''}</div>
    ${cells}${tvSource(s)}
  </a>`;
}

/** 站点图标：先放首字母，图标（站点自己的 favicon，经本机转一道）到了盖在上面，拿不到就留着首字母 */
// pv-ic：自己站的图标，展示模式开着时换成 *（public/privacy.js）
const tvIcon = (site) => `<span class="tv-ic pv-ic" aria-hidden="true"><b>${esc(site[0].toUpperCase())}</b><img src="/api/traffic/icon?site=${encodeURIComponent(site)}" alt="" loading="lazy" decoding="async"></span>`;
// 有的站放的 favicon 是一张全透明的图，当没有图标，显示首字母
function tvIconBlank(img) {
  const c = document.createElement('canvas');
  c.width = c.height = 16;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(img, 0, 0, 16, 16);
  return !x.getImageData(0, 0, 16, 16).data.some((v, i) => i % 4 === 3 && v > 8);
}
function tvIconBind(root = view) {
  root.querySelectorAll('.tv-ic img').forEach((img) => {
    const drop = () => img.remove();
    const ok = () => (tvIconBlank(img) ? drop() : img.parentElement?.classList.add('ok'));
    img.addEventListener('error', drop);
    img.addEventListener('load', ok);
    if (img.complete) (img.naturalWidth ? ok : drop)();
  });
}

/** 一个站一张卡：图标、域名、实时在线、每天访客的面积图、日均访客和涨跌 */
function tvCard(s) {
  const q = esc(`${s.site} ${s.project || ''}`.toLowerCase());
  const pj = s.project && s.project !== s.site ? `<span class="tv-pj">${esc(s.project)}</span>` : '';
  const top = `<div class="tv-ch">${tvIcon(s.site)}<b class="tv-dom">${esc(s.site)}</b>${tvLiveBadge(s.site)}${pj}</div>`;
  if (s.error) return `<a class="tv-card" href="${tvLink(s)}" data-q="${q}">${top}<div class="tv-cerr">读不到：${esc(s.error)}</div></a>`;
  const today = tvToday(s);
  const st = s.same_time;
  const y = s.yesterday;
  // “今天”：大数是今天到现在的访客，箭头和昨天到同一时刻比，下面写昨天此时和全天
  const yText = today && (st ? `昨天此时约 ${tvN(pjNum(st.visitors_days))}${y ? `，全天 ${tvN(pjNum(y.visitors_days))}` : ''}` : y && `昨天全天 ${tvN(pjNum(y.visitors_days))}`);
  const extra = [today ? yText : s.today && `今天到现在 ${tvN(pjNum(s.today.visitors))} 人`, s.top && `主要来源 ${esc(s.top.name)} ${pjPct(s.top.share)}`].filter(Boolean).join(' · ');
  const num = today
    ? `<span class="tv-num"><b>${tvN(pjNum(s.now.visitors_days))}</b> 今天访客</span>${st ? tvVsSame({ tk: 'visitors_days' }, s.now.visitors_days, st.visitors_days) : y ? '' : '<span class="dv-d">没有昨天的数</span>'}`
    : `<span class="tv-num"><b>${tvN(pjNum(s.now.visitors_avg))}</b> 日均访客</span>${dvDelta({ tk: 'visitors_days' }, s.now, s.prev)}`;
  return `<a class="tv-card" href="${tvLink(s)}" data-q="${q}">
    ${top}
    ${tvSpark(s, TV_METRICS[0], { area: true })}
    <div class="tv-cf">${num}</div>
    ${extra ? `<div class="tv-cs">${extra}</div>` : ''}
  </a>`;
}

const tvView = () => {
  try {
    return localStorage.getItem('jot.tvView') === 'table' ? 'table' : 'cards';
  } catch {
    return 'cards';
  }
};

/** 按域名或项目名筛：卡片和表格行都带 data-q（流量页和数据页共用） */
function tvFilter() {
  const q = ($('[data-tv-q]')?.value || '').trim().toLowerCase();
  let shown = 0;
  view.querySelectorAll('.tv-page [data-q], .dv-page [data-q]').forEach((el) => {
    el.hidden = Boolean(q) && !el.dataset.q.includes(q);
    if (!el.hidden) shown++;
  });
  view.querySelectorAll('.tv-fold').forEach((f) => {
    f.hidden = Boolean(q) && !f.querySelector('[data-q]:not([hidden])');
    if (q && !f.hidden) f.open = true;
  });
  const none = $('[data-tv-none]');
  if (none) none.hidden = !q || shown > 0;
}

/** 流量页看哪个来源：Plausible 的访客、GA4，或 GSC / Bing 的搜索。记在本机，链接里带 ?src= 的以链接为准 */
const TV_SRCS = [['plausible', 'Plausible 访客'], ['ga4', 'GA4 分析'], ['gsc', 'GSC 搜索'], ['bing', 'Bing 搜索']];
const tvSrc = () => {
  try {
    const v = localStorage.getItem('jot.tvSrc');
    return TV_SRCS.some(([k]) => k === v) ? v : 'plausible';
  } catch {
    return 'plausible';
  }
};
const tvSetSrc = (src) => {
  try {
    localStorage.setItem('jot.tvSrc', src);
  } catch {}
};
/** 某个来源的单站页地址；没有站就是那个来源的总览。侧栏“流量”下面的子项用它，在单站页上换来源还看同一个站 */
const TV_SITE_HREF = {
  plausible: (s) => tvHref(s),
  ga4: (s) => `#/ga4/${encodeURIComponent(s)}`,
  gsc: (s) => `#/gsc/${encodeURIComponent(s)}`,
  bing: (s) => `#/bing/${encodeURIComponent(s)}`,
};
const tvSrcHref = (src, site, span = null) => {
  if (!site || !TV_SITE_HREF[src]) return `#/traffic?src=${src}`;
  try {
    if (span) return tvSpanHref(src, site, span);
  } catch {}
  return TV_SITE_HREF[src](site);
};

/* 单站页换来源时带上时间段：先把当前页的时间段说成 { key: today / yesterday / 空, days, from, to }，
   再换成目标来源最接近的那一档。各来源的档位不一样（GSC 3 个月、GA4 90 天、Plausible 没有 3 个月），
   能用日期的（自定义、本月、今年）就按日期带过去，GA4 没有自定义就挑天数最接近的 */
const TV_SPAN_DAYS = { '24h': 1, today: 1, yesterday: 1, '7d': 7, '28d': 28, '30d': 30, '3m': 91, '90d': 90, '6m': 182, '12m': 365, '12mo': 365, '16m': 486, '18m': 548, '24m': 730, all: 9999 };
const tvSpanLen = (from, to) => Math.round((parseDate(to) - parseDate(from)) / 864e5) + 1;
const tvNear = (opts, days) => opts.reduce((a, b) => (Math.abs(Math.log(b[1] / days)) < Math.abs(Math.log(a[1] / days)) ? b : a))[0];
function tvSpanNow() {
  const r = state.route || {};
  const q = parseRoute().q;
  const td = today();
  const custom = (from, to) => (from === to && (to === td || to === addDays(td, -1)) ? fixed(to === td ? 'today' : 'yesterday') : { key: '', days: tvSpanLen(from, to), from, to });
  const fixed = (k) => ({ key: k === '24h' || k === 'today' ? 'today' : k === 'yesterday' ? 'yesterday' : '', days: TV_SPAN_DAYS[k] || 7, from: '', to: '' });
  if (r.name === 'gsc') {
    const p = gsParams(q);
    return p.r === 'custom' ? custom(p.from, p.to) : fixed(p.r);
  }
  if (r.name === 'bing') {
    const p = bgParams(q);
    return p.r === 'custom' ? custom(p.from, p.to) : fixed(p.r);
  }
  if (r.name === 'ga4') return fixed(GA.site === r.arg && GA.r ? GA.r : q.get('r') || gsStore('jot.gaSiteRange', '7d'));
  if (r.name === 'traffic' && r.arg) {
    const p = tsParams();
    if (p.period === 'custom' && p.from && p.to) return custom(p.from, p.to);
    if (p.period === 'day') return !p.date || p.date === td ? fixed('today') : p.date === addDays(td, -1) ? fixed('yesterday') : custom(p.date, p.date);
    if (p.period === 'month' || p.period === 'year') {
      const d = p.date || td;
      const [y, m] = d.split('-').map(Number);
      const from = p.period === 'month' ? `${y}-${pad(m)}-01` : `${y}-01-01`;
      const end = p.period === 'month' ? toDate(new Date(y, m, 0)) : `${y}-12-31`;
      return custom(from, end < td ? end : td);
    }
    return fixed(p.period);
  }
  return null;
}
function tvSpanHref(src, site, s) {
  const td = today();
  const yd = addDays(td, -1);
  // 挑现成的档：没有日期的直接挑最近的；按日期的（自定义、本月）只有到今天为止、天数差不多（15% 以内）才换成现成的档，
  // 这样 GSC 3 个月 → Plausible（自定义最近 91 天）→ 再回 GSC 还是 3 个月
  const preset = (opts, strict = false) => {
    const k = tvNear(opts, s.days);
    const close = Math.abs(Math.log(opts.find(([x]) => x === k)[1] / s.days)) < 0.15;
    if (s.from) return s.to === td && close ? k : null;
    return !strict || close ? k : null;
  };
  if (src === 'gsc') {
    if (s.key === 'today') return gsHash(site, { r: '24h' });
    if (s.key === 'yesterday') return gsHash(site, { r: 'custom', from: yd, to: yd });
    const k = preset([['7d', 7], ['28d', 28], ['3m', 91], ['6m', 182], ['12m', 365], ['16m', 486]]);
    return gsHash(site, k ? { r: k } : { r: 'custom', from: s.from, to: s.to });
  }
  if (src === 'bing') {
    // Bing 按天、最近一两天还没有，今天、昨天都只能看 7 天
    const k = s.key ? '7d' : preset([['7d', 7], ['30d', 30], ['3m', 91], ['6m', 182], ['12m', 365], ['18m', 548], ['24m', 730]]);
    return bgHash(site, k ? { r: k } : { r: 'custom', from: s.from, to: s.to });
  }
  if (src === 'ga4') return gaHref(site, s.key || tvNear([['7d', 7], ['28d', 28], ['90d', 90]], s.days));
  // Plausible：今天、昨天、7 天、30 天、12 个月有现成的档，3 个月、6 个月这种按日期自定义
  if (s.key === 'today') return tsHash(site, { period: 'day' });
  if (s.key === 'yesterday') return tsHash(site, { period: 'day', date: yd });
  if (s.days >= 9999) return tsHash(site, { period: 'all' });
  const k = preset([['7d', 7], ['30d', 30], ['12mo', 365]], true);
  if (k) return tsHash(site, { period: k });
  return tsHash(site, { period: 'custom', from: s.from || addDays(td, -(s.days - 1)), to: s.to || td });
}

// 从单站页点侧栏换来源：按点的那一刻的时间段重算地址；也记下来源，之后点“流量”或“全部站点”回到的是这个来源的总览
document.addEventListener('click', (ev) => {
  const a = ev.target.closest?.('#tabs [data-src]');
  if (!a) return;
  tvSetSrc(a.dataset.src);
  const site = state.route?.arg;
  if (site && ['traffic', 'gsc', 'bing', 'ga4'].includes(state.route.name)) {
    const cur = state.route.name === 'traffic' ? 'plausible' : state.route.name;
    if (a.dataset.src !== cur) a.setAttribute('href', tvSrcHref(a.dataset.src, site, tvSpanNow()));
  }
});
/** 流量页的标题：标题右边是来源开关 */
const tvHead = (src, lede) => `<div class="page-head"><div class="ph-title"><h1>流量</h1><div class="seg tv-srcsw" role="group" aria-label="看哪个来源">${TV_SRCS.map(([k, label]) => `<button data-tv-src="${k}"${k === src ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`).join('')}</div></div>${lede ? `<p class="lede">${lede}</p>` : ''}</div>`;
document.addEventListener('click', (ev) => {
  const b = ev.target.closest?.('[data-tv-src]');
  if (!b || b.classList.contains('on')) return;
  tvSetSrc(b.dataset.tvSrc);
  if (location.hash === '#/traffic') renderTraffic();
  else location.hash = '#/traffic';
});

const TV_LIVE = { map: null, total: null, at: 0, timer: null, seq: 0 };
const tvOnBoard = () => state.route?.name === 'traffic' && !state.route.arg && tvSrc() === 'plausible' && Boolean($('.tv-page'));
function tvLiveStop() {
  clearInterval(TV_LIVE.timer);
  TV_LIVE.timer = null;
}
function tvLivePaint() {
  if (!TV_LIVE.map || !tvOnBoard()) return;
  view.querySelectorAll('[data-tv-live]').forEach((el) => {
    const n = TV_LIVE.map[el.dataset.tvLive];
    if (n === null || n === undefined) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.classList.toggle('zero', !n);
    el.title = `最近 5 分钟实时在线 ${n} 人`;
    $('span', el).innerHTML = tvN(pjNum(n));
  });
  const sum = $('[data-tv-live-total]');
  if (sum && TV_LIVE.total !== null) {
    sum.hidden = false;
    sum.classList.toggle('zero', !TV_LIVE.total);
    $('span', sum).innerHTML = `${tvN(pjNum(TV_LIVE.total))} 人实时在线`;
  }
}
async function tvLiveTick({ fresh = false } = {}) {
  if (!tvOnBoard()) return tvLiveStop();
  if (document.visibilityState === 'hidden' && !fresh) return;
  const seq = ++TV_LIVE.seq;
  try {
    const r = await api(`/api/traffic/realtime-all${fresh ? '?fresh=1' : ''}`);
    if (seq !== TV_LIVE.seq || !tvOnBoard()) return;
    TV_LIVE.map = r.sites || {};
    TV_LIVE.total = Number(r.total) || 0;
    TV_LIVE.at = Date.now();
    tvLivePaint();
  } catch {}
}
function tvLiveStart({ fresh = false } = {}) {
  tvLiveStop();
  if (TV_LIVE.map && Date.now() - TV_LIVE.at < 120_000) tvLivePaint();
  if (fresh || !TV_LIVE.map || Date.now() - TV_LIVE.at >= 55_000) tvLiveTick({ fresh });
  TV_LIVE.timer = setInterval(() => tvLiveTick(), 90_000);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && TV_LIVE.timer && tvOnBoard() && Date.now() - TV_LIVE.at >= 60_000) tvLiveTick();
});

async function renderTraffic({ fresh = false } = {}) {
  if (tvSrc() === 'gsc') return renderGscOverview();
  if (tvSrc() === 'bing') return renderBingOverview();
  if (tvSrc() === 'ga4') return renderGa4Overview({ fresh });
  state.route = { name: 'traffic' };
  setTab('traffic');
  const days = dvDays();
  const head = (lede) => tvHead('plausible', lede);
  if (!$('.tv-page')) view.innerHTML = head('正在读取各站点的流量…');
  let d;
  try {
    d = await api(`/api/traffic?days=${days}${fresh ? '&fresh=1' : ''}`);
  } catch (e) {
    if (state.route?.name === 'traffic' && !state.route.arg && tvSrc() === 'plausible') view.innerHTML = `${head('')}<div class="empty"><b>读不到流量</b>${esc(String(e.message).replace(/[。.\s]+$/, ''))}。去<a href="#/connect?to=plausible">接数据</a>页看看 Plausible 接好了没有。</div>`;
    return;
  }
  if (state.route?.name !== 'traffic' || state.route.arg || dvDays() !== d.days || tvSrc() !== 'plausible') return;
  if (!d.sites.length) {
    view.innerHTML = `${head('还没有配置站点。')}<div class="empty"><b>还没有站点</b>到<a href="#/connect?to=plausible">接数据</a>页添上网站、填上 Plausible 的 Stats API 密钥，这里就会出现。</div>`;
    return;
  }
  const good = d.sites.filter((s) => !s.error);
  const today = d.days === 1;
  const add = (which) => good.reduce((a, s) => a + (s[which]?.visitors_days ?? 0), 0);
  const total = add('now');
  let lede;
  if (today) {
    const td = good.find((s) => s.today);
    const tz = td?.timezone === 'Asia/Shanghai' ? '北京时间' : td?.timezone;
    const span = td ? `今天 ${gsMD(td.today.day)}${td.until ? ` 0:00–${td.until}` : ''}${tz ? `（${tz}）` : ''}` : '今天';
    const same = good.length && good.every((s) => s.same_time) ? add('same_time') : null;
    const yAll = good.some((s) => s.yesterday) ? add('yesterday') : null;
    lede = `<b>${d.sites.length}</b> 个站点，${span}访客加起来 <b>${tvN(pjNum(total))}</b>${same === null ? '' : `，比昨天到同一时刻 ${tvVsSame({ tk: 'v' }, total, same)}`}${yAll === null ? '' : `，昨天全天 ${tvN(pjNum(yAll))}`}。按今天的访客排，点进去看今天每小时的走势、来源和页面。`;
  } else {
    const prev = good.every((s) => s.prev) ? add('prev') : null;
    const all = dvDelta({ tk: 'v' }, { v: total }, prev === null ? null : { v: prev });
    lede = `<b>${d.sites.length}</b> 个站点，最近 <b>${d.days}</b> 个完整日每天的访客加起来 <b>${tvN(pjNum(total))}</b>${prev === null ? '' : `，比再往前 ${d.days} 天 ${all}`}。按日均访客排，点进去看来源、页面和每天的走势。`;
  }
  const mode = tvView();
  const q = $('[data-tv-q]')?.value || '';
  let body;
  if (mode === 'cards') body = `<div class="tv-grid">${d.sites.map(tvCard).join('')}</div>`;
  else {
    const quiet = good.filter((s) => s.now.visitors_avg < d.low);
    const busy = d.sites.filter((s) => !quiet.includes(s));
    const hd = `<div class="dv-row dv-hd" aria-hidden="true"><span>站点</span>${TV_METRICS.filter((m) => !m.detail).map((m) => `<span>${tvColName(m, today)}</span>`).join('')}<span>主要来源</span></div>`;
    const wasOpen = $('.tv-fold')?.open;
    body = `<div class="dv-table">${hd}${busy.map(tvRow).join('')}</div>
      ${quiet.length ? `<details class="pj-idle tv-fold"${wasOpen ? ' open' : ''}><summary>${today ? `今天还没有访客的 ${quiet.length} 个站` : `流量很少的 ${quiet.length} 个站（日均不到 ${d.low} 人）`}</summary><div class="dv-table">${quiet.map(tvRow).join('')}</div></details>` : ''}`;
  }
  const seg = (v, label) => `<button data-tv-view="${v}"${v === mode ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`;
  view.innerHTML = `<div class="tv-page">
    ${head(lede)}
    <div class="dv-bar tv-tbar">
      <div class="tv-left"><label class="tv-search"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg><input type="search" data-tv-q value="${esc(q)}" placeholder="按 / 搜索站点或项目" aria-label="搜索站点或项目" autocomplete="off"></label>${tvHideBtn()}<span class="tv-live tv-live-sum" data-tv-live-total title="全部站点最近 5 分钟实时在线合计" hidden><i></i><span></span></span></div>
      <div class="tv-tools"><div class="seg" role="group" aria-label="怎么排">${seg('cards', '卡片')}${seg('table', '表格')}</div>${dvSeg(d.days)}<button class="text-btn" data-dv-refresh>刷新</button></div>
    </div>
    ${body}
    <div class="none" data-tv-none hidden>没有对得上的站点</div>
    ${kbFoot(`<p>${today ? TV_TODAY_NOTE : TV_NOTE}${good.length ? esc(dvAge(good[0].fetched_at)) + '。' : ''}</p>`)}
  </div>`;
  dvBind(renderTraffic);
  tvIconBind();
  tvLiveStart({ fresh });
  const input = $('[data-tv-q]');
  input.addEventListener('input', tvFilter);
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    input.value = '';
    tvFilter();
    input.blur();
  });
  view.querySelectorAll('[data-tv-view]').forEach((b) => b.addEventListener('click', () => {
    try {
      localStorage.setItem('jot.tvView', b.dataset.tvView);
    } catch {}
    renderTraffic();
  }));
  if (q) tvFilter();
}

// 单个站点的看板（照 Plausible 的站点页）在 traffic-site.js 里：renderTrafficSite

// ---------- 归档与搜索 ----------
async function renderArchive(q) {
  const params = { q: q.get('q') || '', type: q.get('type') || '', project: q.get('project') || '' };
  state.route = { name: 'archive', params };
  setTab('archive');
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
  const data = await api(`/api/search?${qs}`);
  const link = (patch) => `#/archive?${new URLSearchParams(Object.entries({ ...params, ...patch }).filter(([, v]) => v))}`;
  const sorted = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]);
  const facets = (key, obj) => sorted(obj).map(([name, n]) =>
    `<a class="facet ${params[key] === name ? 'on' : ''}" href="${link({ [key]: params[key] === name ? '' : name })}"><span>${esc(name)}</span><span class="n">${n}</span></a>`).join('') || '<div class="none">暂无</div>';
  const scope = [params.q && `搜索「${esc(params.q)}」`, params.type && esc(params.type), params.project && esc(params.project)].filter(Boolean).join('，');
  view.innerHTML = `<div class="page-head">
      <div class="ph-title"><h1>归档</h1></div>
      <p class="lede">${scope ? `${scope}：` : '全部手记：'}<b>${data.entries.length}</b> 条。${params.q || params.type || params.project ? ' <a class="text-btn" href="#/archive">清除筛选</a>' : ''}</p>
    </div>
    <div class="arch">
      <div class="side">
        <div><div class="side-h">类型</div>${facets('type', data.facets.types)}</div>
        <div><div class="side-h">项目</div>${facets('project', data.facets.projects)}</div>
      </div>
      <div>
        ${data.entries.length ? timeline(data.entries, { showDate: true }) : `<div class="empty" style="padding-left:0"><b>${params.q ? '没搜到' : '还没有内容'}</b>${params.q ? '换个词试试，图片里识别出的文字也能搜。' : ''}</div>`}
      </div>
    </div>`;
}

// ---------- 复盘 ----------
async function renderReview(id) {
  state.route = { name: 'review', id };
  setTab('review');
  const meta = await api('/api/reviews');
  const job = meta.job || {};
  const week = (r) => `${shortDay(r.start)} ~ ${shortDay(r.end)}`;
  const chosen = id || meta.reviews[0]?.id;
  const review = chosen ? await api(`/api/review/${chosen}`).catch(() => null) : null;

  const refChip = (r, refs) => {
    const x = refs[r];
    if (!x) return '';
    const label = `${x.date ? `${shortDay(x.date)} ` : ''}${x.label || r}`;
    const href = x.kind === 'entry' ? `#/entry/${x.id}` : x.date ? `#/day/${x.date}` : '#/review';
    return `<a href="${href}" title="${esc(label)}">${esc(label)}</a>`;
  };
  const ev = (list, refs) => {
    const chips = (list || []).map((r) => refChip(r, refs)).filter(Boolean);
    if (!chips.length) return '';
    const head = chips.slice(0, 3).join('');
    const rest = chips.slice(3);
    return `<div class="ev">${head}${rest.length ? `<details class="ev-more"><summary>还有 ${rest.length} 条证据</summary>${rest.join('')}</details>` : ''}</div>`;
  };
  const judged = (it, refs) => `<div class="ritem"><div class="tt">${esc(it.title)}</div>
    <dl><dt>目标</dt><dd>${esc(it.goal)}</dd><dt>结果</dt><dd>${esc(it.result)}</dd></dl>${ev(it.evidence, refs)}</div>`;
  const unknownCard = (x, refs) => `<div class="ritem"><div class="tt">${esc(x.title)}</div><div class="why">${esc(x.missing)}</div>${ev(x.evidence, refs)}</div>`;

  let body = kbPanel({ title: '还没有复盘', sub: '点右上角选一周生成。手记越多，判定越实在；数据不够时它会直说。' });
  if (review) {
    const hasJudged = review.went_well.length || review.went_badly.length;
    const judgedHtml = hasJudged
      ? `<div class="rev-cols">
          <div class="rev-col"><h3>做得好<span class="n">${review.went_well.length}</span></h3>
            ${review.went_well.map((x) => judged(x, review.refs)).join('') || '<div class="none">没有证据充分的项</div>'}</div>
          <div class="rev-col"><h3>做得不好<span class="n">${review.went_badly.length}</span></h3>
            ${review.went_badly.map((x) => judged(x, review.refs)).join('') || '<div class="none">没有证据充分的项</div>'}</div>
          <div class="rev-col"><h3>待确认<span class="n">${review.unconfirmed.length}</span></h3>
            ${review.unconfirmed.map((x) => unknownCard(x, review.refs)).join('') || '<div class="none">无</div>'}</div>
        </div>`
      : `<div class="notice">这一周没有能判定“做得好”或“做得不好”的事：缺事先的目标或验收结果。把目标记下来，下次就能判定。</div>
        ${review.unconfirmed.length ? `<div class="sec-h">待确认<span class="n">${review.unconfirmed.length}</span></div>
          <div class="masonry">${review.unconfirmed.map((x) => unknownCard(x, review.refs)).join('')}</div>` : ''}`;
    body = `<div class="rev-lead">
        <p class="headline">${esc(review.headline)}</p>
        <p class="lede">做得好 <b>${review.went_well.length}</b> 件，做得不好 <b>${review.went_badly.length}</b> 件，<b>${review.unconfirmed.length}</b> 件待确认。反复出现的问题 <b>${review.patterns.length}</b> 个，SOP 修改建议 <b>${review.sop_suggestions.length}</b> 条。</p>
      </div>
      ${judgedHtml}
      ${review.patterns.length ? `<div class="section-title">反复出现的问题</div>
        <div class="patterns">${review.patterns.map((p) => `<div class="ritem"><div class="tt">${esc(p.title)}</div>${ev(p.evidence, review.refs)}</div>`).join('')}</div>` : ''}
      <div class="section-title">SOP 修改建议<small>点“采纳”才会写入井然管家的 SOP 文件末尾</small></div>
      ${review.sop_suggestions.length ? review.sop_suggestions.map((s, i) => `<div class="sop ${s.adopted_at ? 'adopted' : ''} ${s.dismissed ? 'dismissed' : ''}">
        <div>
          <div class="tt">${esc(s.title)}</div>
          <div class="ch">${esc(s.change)}</div>
          <div class="why">为什么：${esc(s.why)}</div>
          <div class="to">写入 library/sop/${esc(s.sop_file)}</div>
          ${ev(s.evidence, review.refs)}
        </div>
        <div class="acts">${
          s.adopted_at ? `<span class="state">已采纳 ${esc(s.adopted_at.slice(5, 10))}</span>`
          : s.dismissed ? '<span class="state">已忽略</span>'
          : `<button class="btn small primary" data-adopt="${esc(review.id)}:${i}">采纳</button><button class="btn small" data-dismiss="${esc(review.id)}:${i}">忽略</button>`
        }</div>
      </div>`).join('') : '<div class="none">这次没有证据充分的修改建议</div>'}
      ${review.next_steps.length ? `<div class="section-title">下一步</div><ol class="next">
        ${review.next_steps.map((n) => `<li><span class="x">${esc(n.text)}</span>${n.recommended ? '<span class="tag rec">推荐</span>' : ''}<span class="tag">${n.costs_money ? '花钱' : '不花钱'}</span></li>`).join('')}
      </ol>` : ''}
      <p class="rev-foot">基于 ${review.counts.entries} 条手记、${review.counts.activity} 条活动、${review.counts.decisions} 件待拍板。模型 ${esc(review.model)}，用了 ${esc(fmtTok((review.usage?.input_tokens || 0) + (review.usage?.output_tokens || 0)))} token，${Math.round((review.ms || 0) / 1000)} 秒。</p>`;
  }

  const n = meta.reviews.length;
  view.innerHTML = `<div class="page-head rev-head">
      <div class="ph-title"><h1>复盘</h1>${n ? `<select id="revPick" aria-label="选择复盘">${meta.reviews.map((r) => `<option value="${esc(r.id)}" ${r.id === chosen ? 'selected' : ''}>${esc(week(r))}</option>`).join('')}</select>` : ''}</div>
      <p class="lede" title="“好/不好”必须有事先目标、实际结果和可查证的证据，缺一项就进“待确认”；提交多不算做得好。">${n ? `已有 <b>${n}</b> 份周复盘。` : ''}生成一次约 1 分钟、3 万 token，点按钮才花额度。</p>
      <div class="rev-acts">
        <button class="btn" data-gen="${meta.last_week.start}:${meta.last_week.end}" ${job.running ? 'disabled' : ''}>生成上周 ${esc(week(meta.last_week))}</button>
        <button class="btn primary" data-gen="${meta.this_week.start}:${meta.this_week.end}" ${job.running ? 'disabled' : ''}>生成本周 ${esc(week(meta.this_week))}</button>
      </div>
    </div>
    ${job.running ? `<div class="warn-box"><span class="pending-dot"></span>正在生成 ${esc(job.id || '')}，完成后自动显示…</div>` : ''}
    ${job.error ? `<div class="err-box">上次生成失败：${esc(job.error)}</div>` : ''}
    ${body}`;
  $('#revPick')?.addEventListener('change', (e) => {
    location.hash = `#/review/${e.target.value}`;
  });
}

// ---------- 抽屉 ----------
async function openEntry(id) {
  state.openEntryId = id;
  const e = await api(`/api/entry/${id}`);
  const o = state.overview || (await api('/api/overview'));
  // 等接口时抽屉可能已经关了，或原文正在编辑，这时重画会把抽屉弹回来、把正在写的字冲掉
  if (state.openEntryId !== id || rawEditor?.e.id === id) return;
  const keepTop = drawer.dataset.id === id && drawer.classList.contains('on') ? drawer.scrollTop : 0;
  const options = (list, cur) => `<option value="">（未分类）</option>${[...new Set([...list, ...(cur ? [cur] : [])])].map((x) => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('')}`;
  drawer.innerHTML = `
    <div class="bar">
      <span class="stamp">${esc(String(e.captured_at).slice(0, 16).replace('T', ' '))}，来自${esc(SOURCE[e.source] || e.source)}</span>
      <span class="grow"></span>
      <button class="btn small" data-ask-entry="${esc(e.id)}" data-ask-title="${esc(cutText(entryTitle(e), 40))}" title="带上这条记录问 Agent，全文和图片一起发">问 Agent</button>
      <button class="btn small" data-copy>复制原文</button>
      <button class="btn small danger" data-delete="${esc(e.id)}">删除</button>
      <button class="icon-btn" data-close aria-label="关闭"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" stroke-linecap="round"/></svg></button>
    </div>
    ${e.sensitive ? '<div class="warn-box">检测到疑似密钥或密码。原文只存在本机，送模型或给 Grok 读取前都会脱敏。</div>' : ''}
    ${e.status === 'failed' ? `<div class="err-box">自动整理失败，原文没丢。<button class="btn small" data-retry="${esc(e.id)}">重试</button></div>` : ''}
    <div class="field"><input class="title-input" data-field="title" value="${esc(e.title || '')}" placeholder="${e.status === 'pending' ? '等待自动整理…' : '标题'}" aria-label="标题"></div>
    <div class="grid3">
      <div class="field"><label>类型</label><select data-field="type">${options(o.types, e.type)}</select></div>
      <div class="field"><label>项目</label><select data-field="project">${options(o.projects, e.project)}</select></div>
      <div class="field"><label>事情日期</label><input type="date" data-field="event_date" value="${esc(e.event_date || '')}"></div>
    </div>
    ${e.todos?.length ? `<div class="field"><span class="l">待办</span>${e.todos.map((t) => todoLine(t)).join('')}</div>` : ''}
    ${e.summary ? `<div class="field"><span class="l">摘要</span>${esc(e.summary)}</div>` : ''}
    ${(e.images || []).map((r) => `<a href="${assetUrl(r)}" target="_blank" rel="noopener"><img class="bigimg" src="${assetUrl(r)}" alt="附图"></a>`).join('')}
    <div class="field">
      <div class="raw-head"><span class="l">原文</span><button class="raw-edit" data-raw-edit>编辑</button><span class="raw-hint" hidden>点别处自动保存，Esc 放弃</span></div>
      <div class="raw raw-view" id="rawText">${rawHtml(e.text)}</div>
    </div>
    ${e.ocr ? `<details class="ocr"><summary>图片里识别出的文字</summary><div class="raw">${linkify(e.ocr)}</div></details>` : ''}
    <div class="kv">编号 ${esc(e.id)}${(e.tags || []).length ? `<br>标签 ${e.tags.map((t) => `#${esc(t)}`).join(' ')}` : ''}${e.edited?.length ? '<br>手动改过的字段不会被自动整理覆盖' : ''}</div>`;
  drawer.classList.add('on');
  drawer.setAttribute('aria-hidden', 'false');
  scrim.classList.add('on');
  drawer.scrollTop = keepTop;
  drawer.dataset.id = id;
  drawer.dataset.text = e.text || '';
  state.openEntry = e;
  paintSideRecent();
  drawer.querySelectorAll('[data-field]').forEach((el) =>
    el.addEventListener('change', async () => {
      try {
        await api(`/api/entry/${e.id}`, { method: 'PATCH', body: { [el.dataset.field]: el.value || null } });
        toast('已保存');
      } catch (err) {
        toast(err.message);
      }
    }),
  );
}

// 原文编辑：平时照常显示，链接能点；点一下变输入框，点别处自动保存，Esc 放弃。
// 改完不自动重新整理（每次约 1 万 token），只在提示里给按钮，点了才花。
const rawHtml = (text) => (text ? linkify(text) : '<span class="raw-empty">没有文字，点这里加一段</span>');
const cleanRaw = (s) => s.replace(/\r\n/g, '\n').trim();
let rawEditor = null; // 编辑中时是 { ta, e }

// 点在哪个字上，光标就放在哪
function caretFromClick(view, ev) {
  const hit = document.caretRangeFromPoint?.(ev.clientX, ev.clientY);
  if (!hit || !view.contains(hit.startContainer)) return undefined;
  const before = document.createRange();
  before.selectNodeContents(view);
  before.setEnd(hit.startContainer, hit.startOffset);
  return before.toString().length;
}

function startRawEdit(caret) {
  const e = state.openEntry;
  const view = $('#rawText');
  if (!e || !view || rawEditor) return;
  const ta = document.createElement('textarea');
  ta.className = 'raw-input';
  ta.setAttribute('aria-label', '原文');
  ta.value = e.text || '';
  view.replaceWith(ta);
  drawer.querySelector('[data-raw-edit]').hidden = true;
  drawer.querySelector('.raw-hint').hidden = false;
  rawEditor = { ta, e };
  ta.focus({ preventScroll: true });
  const at = caret ?? ta.value.length;
  ta.setSelectionRange(at, at);
  ta.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return; // 中文输入法选字时的 Esc 和回车归输入法
    if (ev.key === 'Escape') {
      ev.stopPropagation(); // 不然抽屉也跟着关了
      closeRawEditor();
    } else if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault();
      ev.stopPropagation();
      ta.blur();
    }
  });
  ta.addEventListener('blur', saveRawEdit);
}

function closeRawEditor() {
  if (!rawEditor) return;
  const { ta, e } = rawEditor;
  rawEditor = null;
  if (!ta.isConnected) return;
  const view = document.createElement('div');
  view.className = 'raw raw-view';
  view.id = 'rawText';
  view.innerHTML = rawHtml(e.text);
  ta.replaceWith(view);
  drawer.querySelector('[data-raw-edit]').hidden = false;
  drawer.querySelector('.raw-hint').hidden = true;
}

async function saveRawEdit() {
  if (!rawEditor) return;
  const { ta, e } = rawEditor;
  if (document.activeElement === ta) return; // 只是切到别的窗口，回来接着写
  const next = cleanRaw(ta.value);
  const old = e.text || '';
  if (next === old) return closeRawEditor();
  if (!next && !e.images?.length) {
    closeRawEditor();
    return toast('原文不能为空，已恢复。要删掉这条请点删除');
  }
  drawer.dataset.text = next; // 这次点的可能正是“复制原文”
  try {
    await api(`/api/entry/${e.id}`, { method: 'PATCH', body: { text: next } });
    e.text = next;
    if (document.activeElement !== ta) closeRawEditor();
    if (e.status === 'organized') {
      toast('已保存。标题和摘要还是旧的', { label: '重新整理（约 1 万 token）', fn: () => reorganize(e.id) });
    } else {
      toast('已保存');
    }
  } catch (err) {
    // 编辑框和文字都还在；这次点的是关闭的话，把抽屉打开回来
    drawer.dataset.text = old;
    toast(`没保存上：${err.message}`);
    if (rawEditor?.ta === ta && ta.isConnected && (state.openEntryId == null || state.openEntryId === e.id)) {
      state.openEntryId = e.id;
      drawer.classList.add('on');
      drawer.setAttribute('aria-hidden', 'false');
      scrim.classList.add('on');
      ta.focus({ preventScroll: true });
    }
  }
}

async function reorganize(id) {
  try {
    await api(`/api/entry/${id}/retry`, { method: 'POST' });
    toast('正在重新整理');
  } catch (err) {
    toast(err.message);
  }
}

// 还在编辑时关窗口或刷新：补存一次。keepalive 让请求在页面没了之后也能发完
window.addEventListener('pagehide', () => {
  if (!rawEditor) return;
  const { ta, e } = rawEditor;
  const next = cleanRaw(ta.value);
  if (next === (e.text || '') || (!next && !e.images?.length)) return;
  fetch(`/api/entry/${e.id}`, { method: 'PATCH', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: next }) }).catch(() => {});
});

/** 记录页点“问 Agent”：在对话里打开的就附到那个对话，否则开新对话，都只附上不自动发 */
function askAboutEntry(id, title) {
  if (state.refs.some((r) => r.id === id)) {
    // 已经附过了
  } else if (state.refs.length >= 5) {
    toast('一次最多 @ 5 条记录，先去输入框上方移掉几条');
  } else {
    state.refs.push({ id, title });
  }
  const inChat = state.route?.name === 'chat';
  closeDrawer();
  if (!inChat) return void (location.hash = '#/chat');
  renderAttach();
  $('#input')?.focus();
}

function closeDrawer() {
  rawEditor?.ta.blur();
  drawer.classList.remove('on');
  drawer.setAttribute('aria-hidden', 'true');
  scrim.classList.remove('on');
  state.openEntryId = null;
  if (location.hash.startsWith('#/entry/')) {
    history.replaceState(null, '', state.pageHash || `#/day/${state.viewDate}`);
  }
  paintSideRecent();
}

// ---------- 记录 ----------
function toast(msg, action) {
  // 嵌在总表里：没有按钮的提示交给外面显示，不然可能落在看不见的地方
  if (EMBED && !action) return void parent.postMessage({ jrEmbed: EMBED, type: 'toast', text: String(msg) }, location.origin);
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button id="toastAct">${esc(action.label)}</button>` : ''}`;
  el.classList.add('on');
  if (action) $('#toastAct').addEventListener('click', () => {
    el.classList.remove('on');
    action.fn();
  });
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('on'), action ? 7000 : 2400);
}

const FILE_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1.8h5.2L12.5 5v9.2H4z"/><path d="M9 1.8V5.3h3.5M6 8.2h4.5M6 10.8h4.5"/></svg>';
const fmtSize = (b) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB` : `${(b / 1048576).toFixed(1)} MB`);
const fmtChars = (n) => (n >= 10_000 ? `${(n / 10_000).toFixed(1).replace(/\.0$/, '')} 万字` : `${n} 字`);
const AT_ICON = '<span class="at" aria-hidden="true">@</span>';
const refChip = (r, href) => {
  const inner = `${AT_ICON}<span class="fn">${esc(r.title)}</span>${r.gone ? '<span class="fs">已删</span>' : ''}`;
  return href && !r.gone ? `<a class="file-chip ref" href="${esc(href)}" title="打开这条记录">${inner}</a>` : `<span class="file-chip ref">${inner}</span>`;
};
const fileChip = (name, meta, title = name) => `<span class="file-chip" title="${esc(title)}">${FILE_ICON}<span class="fn">${esc(name)}</span><span class="fs">${esc(meta)}</span></span>`;

const readAsDataUrl = (file) =>
  new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(file);
  });

/** 当前看的不是今天时，归到正在看的那天 */
const targetDate = () => (state.route?.name === 'day' && state.viewDate !== today() ? state.viewDate : null);

async function capture({ text = '', files = [] }) {
  // 文本文件记成文字：接在正文后面，每个前面标上文件名
  for (const f of files.filter((x) => !isImage(x))) {
    const body = (await fileText(f)).trim();
    text = `${text.trim() ? `${text.trimEnd()}\n\n` : ''}【附件】${f.name}\n${body}`;
  }
  const images = await Promise.all(files.filter(isImage).map(async (f) => ({ name: f.name, data: await readAsDataUrl(f) })));
  const target = targetDate();
  const out = await api('/api/capture', { method: 'POST', body: { text, images, source: 'web', event_date: target } });
  state.dayFilter = null; // 刚记的内容要马上看得到，不能被筛选藏起来
  if (out.duplicate) {
    toast('这条今天已经记过了', { label: '打开', fn: () => (location.hash = `#/entry/${out.id}`) });
  } else {
    toast(target ? `已记下，归到 ${fmtDay(target)}` : '已记下', { label: '撤销', fn: () => removeEntry(out.id) });
  }
  refreshSoon();
  return out;
}

async function removeEntry(id) {
  await api(`/api/entry/${id}`, { method: 'DELETE' });
  toast('已移到回收站', { label: '恢复', fn: async () => {
    await api(`/api/entry/${id}/restore`, { method: 'POST' });
    refreshSoon();
  } });
  if (state.openEntryId === id) closeDrawer();
  refreshSoon();
}

function renderAttach() {
  const el = $('#attach');
  if (!el) return;
  el.hidden = !state.attach.length && !state.refs.length;
  el.innerHTML = state.refs.map((r, i) => `<div class="thumb-wrap file" title="${esc(r.title)}">${refChip(r)}<button data-unref="${i}" aria-label="移除">✕</button></div>`).join('') + state.attach.map((f, i) => isImage(f)
    ? `<div class="thumb-wrap"><img src="${URL.createObjectURL(f)}" alt=""><button data-unattach="${i}" aria-label="移除">✕</button></div>`
    : `<div class="thumb-wrap file" title="${esc(f.name)}">${fileChip(f.name, fmtSize(f.size))}<button data-unattach="${i}" aria-label="移除">✕</button></div>`).join('');
  syncComposer();
}

async function submitComposer() {
  const input = $('#input');
  if (!input) return;
  const text = input.value;
  if (composerMode() === 'chat') return submitChat(input, text);
  const files = state.attach;
  const refs = state.refs;
  if (!text.trim() && !files.length && !refs.length) return;
  // 记录里 @ 的记录写成“相关记录”，带编号，以后 Agent 能认出来
  const body = refs.length ? `${text.trimEnd()}${text.trim() ? '\n\n' : ''}${refs.map((r) => `相关记录：${r.title}（[[${r.id}]]）`).join('\n')}` : text;
  // 先清空，回车要立刻有反应；没存上再把内容原样放回去
  input.value = '';
  drafts.note = '';
  state.attach = [];
  state.refs = [];
  renderAttach();
  autosize(input);
  try {
    await capture({ text: body, files });
  } catch (e) {
    const box = $('#input');
    if (box) {
      box.value = box.value ? `${text}\n${box.value}` : text;
      drafts.note = box.value;
      state.attach = [...files, ...state.attach];
      state.refs = [...refs, ...state.refs];
      renderAttach();
      autosize(box);
    }
    toast(`没记上：${e.message}`);
  }
}

const isImage = (f) => f.type.startsWith('image/');
const extOf = (name) => (String(name).match(/\.([\w]+)$/)?.[1] || '').toLowerCase();
const isText = (f) => !isImage(f) && (f.type.startsWith('text/') || /^application\/(json|xml|x-yaml|yaml|javascript|x-sh|sql)/.test(f.type) || TEXT_EXTS.includes(extOf(f.name)));
const FILE_MAX = 1024 * 1024;
const fileTexts = new WeakMap(); // 附上时就读好并校验，发送时直接用

/** 先按 UTF-8 读，不是合法 UTF-8 再按 GB18030 试（Windows 上存的中文文本常见） */
async function readText(f) {
  const buf = await f.arrayBuffer();
  let text;
  for (const enc of ['utf-8', 'gb18030']) {
    try {
      text = new TextDecoder(enc, { fatal: true }).decode(buf);
      break;
    } catch {}
  }
  text ??= new TextDecoder('utf-8').decode(buf);
  if (text.includes('\u0000')) throw new Error(`${f.name} 看起来不是文本文件`);
  if (!text.trim()) throw new Error(`${f.name} 是空的`);
  return text;
}
const fileText = async (f) => fileTexts.get(f) ?? readText(f);

/** 筛出能附的：图片，和 1MB 以内能读成文字的文件；其他的提示一下 */
async function acceptFiles(list) {
  const ok = [];
  const bad = [];
  for (const f of list) {
    if (isImage(f)) ok.push(f);
    else if (!isText(f)) bad.push(`${f.name} 这种文件先不支持`);
    else if (f.size > FILE_MAX) bad.push(`${f.name} 超过 1MB`);
    else {
      try {
        fileTexts.set(f, await readText(f));
        ok.push(f);
      } catch (e) {
        bad.push(e.message);
      }
    }
  }
  if (bad.length) toast(`${bad[0]}${bad.length > 1 ? `（还有 ${bad.length - 1} 个也没附上）` : ''}。支持图片和 md、txt、json、csv、代码等文本文件`);
  return ok;
}
async function addAttach(list) {
  const ok = await acceptFiles(list);
  if (!ok.length) return;
  state.attach.push(...ok);
  renderAttach();
}

document.addEventListener('paste', async (ev) => {
  const files = [...(ev.clipboardData?.files || [])];
  const text = ev.clipboardData?.getData('text/plain') || '';
  const target = ev.target;
  const inComposer = target?.id === 'input';
  const inField = target?.matches?.('input, textarea, select') && !inComposer;
  if (inField) return;
  // 对话页别处粘贴：放进输入框，不当成记录
  if (!inComposer && state.route?.name === 'chat' && !state.openEntryId) {
    const box = $('#input');
    if (!box) return;
    ev.preventDefault();
    box.focus();
    if (files.length) {
      await addAttach(files);
    } else if (text) {
      box.setRangeText(text, box.selectionStart, box.selectionEnd, 'end');
      box.dispatchEvent(new Event('input'));
    }
    return;
  }
  if (inComposer) {
    // 输入框里粘贴文字走默认行为；图片和文件先附上，按 Enter 一起存
    if (files.length) {
      ev.preventDefault();
      await addAttach(files);
    }
    return;
  }
  if (!text.trim() && !files.length) return;
  ev.preventDefault();
  try {
    const ok = files.length ? await acceptFiles(files) : [];
    if (files.length && !ok.length) return;
    // 从访达复制的文本文件，剪贴板里的文字只是文件名，不当正文
    await capture({ text: ok.some((f) => !isImage(f)) ? '' : text, files: ok });
  } catch (e) {
    toast(`没记上：${e.message}`);
  }
});

// 拖拽
let dragDepth = 0;
const dropEl = $('#drop');
const hasFiles = (ev) => [...(ev.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragenter', (ev) => {
  if (!hasFiles(ev)) return;
  ev.preventDefault();
  dragDepth++;
  dropEl.classList.add('on');
});
document.addEventListener('dragover', (ev) => {
  if (hasFiles(ev)) ev.preventDefault();
});
document.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropEl.classList.remove('on');
});
document.addEventListener('drop', async (ev) => {
  if (!hasFiles(ev)) return;
  ev.preventDefault();
  dragDepth = 0;
  dropEl.classList.remove('on');
  const all = [...ev.dataTransfer.files];
  // 问 Agent 时附到输入框，发送时一起发
  if ($('#input') && composerMode() === 'chat' && !state.openEntryId) {
    await addAttach(all);
    return $('#input')?.focus();
  }
  const files = await acceptFiles(all);
  if (!files.length) return;
  try {
    await capture({ files });
  } catch (e) {
    toast(`没记上：${e.message}`);
  }
});

// 事件委托
document.addEventListener('click', async (ev) => {
  const t = ev.target;
  const closest = (sel) => t.closest?.(sel);
  try {
    if (closest('[data-close]') || t === scrim) return closeDrawer();
    if (closest('[data-recent-fold]')) {
      pref.set(RECENT_FOLD, pref.get(RECENT_FOLD) === '1' ? '0' : '1');
      return paintSideRecent();
    }
    const mode = closest('[data-set-mode]');
    if (mode) {
      state.mode = mode.dataset.setMode;
      applyMode();
      return $('#input')?.focus();
    }
    const ask = closest('[data-ask]');
    if (ask) {
      const box = $('#input');
      box.value = ask.dataset.ask;
      box.dispatchEvent(new Event('input'));
      return box.focus();
    }
    const fup = closest('[data-followup]');
    if (fup) return askFollowup(fup);
    if (closest('[data-chat-retry]')) {
      await api(`/api/chat/${state.route.id}/retry`, { method: 'POST' });
      return paintChat({ scroll: true });
    }
    const sundo = closest('[data-saved-undo]');
    if (sundo) {
      await api(`/api/entry/${sundo.dataset.savedUndo}`, { method: 'DELETE' });
      refreshSide().catch(() => {});
      return paintChat({ force: true });
    }
    const srestore = closest('[data-saved-restore]');
    if (srestore) {
      await api(`/api/entry/${srestore.dataset.savedRestore}/restore`, { method: 'POST' });
      refreshSide().catch(() => {});
      return paintChat({ force: true });
    }
    const eundo = closest('[data-edit-undo], [data-edit-redo]');
    if (eundo) {
      const undo = eundo.hasAttribute('data-edit-undo');
      try {
        await api(`/api/chat/${state.route.id}/edit/${undo ? eundo.dataset.editUndo : eundo.dataset.editRedo}`, { method: 'POST', body: { undo } });
        toast(undo ? '已撤销修改，记录恢复成原来的样子' : '已重新改上');
      } catch (err) {
        toast(err.message);
      }
      refreshSide().catch(() => {});
      return paintChat({ force: true });
    }
    const ereorg = closest('[data-edit-reorg]');
    if (ereorg) return reorganize(ereorg.dataset.editReorg);
    if (closest('[data-chat-redo]')) {
      await api(`/api/chat/${state.route.id}/retry`, { method: 'POST', body: { full: true } });
      return paintChat({ scroll: true });
    }
    const ccopy = closest('[data-chat-copy]');
    if (ccopy) {
      await navigator.clipboard.writeText(plainCites(state.chat?.messages[Number(ccopy.dataset.chatCopy)]?.text));
      return toast('已复制');
    }
    const csave = closest('[data-chat-save]');
    if (csave) return saveAnswer(Number(csave.dataset.chatSave));
    const cdel = closest('[data-chat-del]');
    if (cdel) return delChat(cdel.dataset.chatDel);
    // 已经在首页时点“新建”不会跳转，直接把光标放进输入框
    if (closest('.brand, [data-tab="home"]') && state.route?.name === 'home') $('#input')?.focus();
    if (closest('[data-raw-edit]')) return startRawEdit();
    const rawView = closest('#rawText');
    if (rawView && !closest('a') && getSelection().isCollapsed) return startRawEdit(caretFromClick(rawView, ev));
    const del = closest('[data-delete]');
    if (del) return removeEntry(del.dataset.delete);
    const askEntry = closest('[data-ask-entry]');
    if (askEntry) return askAboutEntry(askEntry.dataset.askEntry, askEntry.dataset.askTitle);
    if (closest('[data-copy]')) {
      await navigator.clipboard.writeText(drawer.dataset.text || '');
      return toast('已复制');
    }
    const retry = closest('[data-retry]');
    if (retry) {
      await api(`/api/entry/${retry.dataset.retry}/retry`, { method: 'POST' });
      closeDrawer();
      return toast('已重新排队整理');
    }
    if (closest('[data-flush]')) {
      await api('/api/organize/flush', { method: 'POST' });
      return toast('开始整理');
    }
    const unref = closest('[data-unref]');
    if (unref) {
      state.refs.splice(Number(unref.dataset.unref), 1);
      renderAttach();
      return $('#input')?.focus();
    }
    const un = closest('[data-unattach]');
    if (un) {
      state.attach.splice(Number(un.dataset.unattach), 1);
      return renderAttach();
    }
    const mini = closest('[data-mini]');
    if (mini) {
      state.miniYm = shiftYm(state.miniYm || ymOf(state.viewDate), Number(mini.dataset.mini));
      return renderMini(state.viewDate);
    }
    const filter = closest('[data-filter]');
    if (filter) {
      const v = filter.dataset.filter;
      state.dayFilter = v && state.dayFilter !== v ? v : null;
      return paintDayBody(state.viewDate);
    }
    const who = closest('[data-who]');
    if (who) {
      state.doneWho = who.dataset.who;
      state.doneAll = false;
      return paintDone();
    }
    if (closest('[data-done-more]')) {
      state.doneAll = true;
      return paintDone();
    }
    const calv = closest('[data-calv]');
    if (calv) {
      pref.set('jot.calView', calv.dataset.calv);
      return paintCal();
    }
    // 一年总览：点格子，下面的看板跳到那个月并标出那天；同一个月就地标出
    const yd = closest('[data-yd]');
    if (yd) {
      state.calFocus = yd.dataset.yd;
      if (ymOf(yd.dataset.yd) !== state.route?.ym) return;
      ev.preventDefault();
      return paintCal();
    }
    const yrp = closest('[data-yrp]');
    if (yrp) {
      const k = yrp.dataset.yrp || null;
      state.calPick = state.calPick === k ? null : k;
      return paintCal();
    }
    const jump = closest('[data-jump]');
    if (jump) return document.getElementById(jump.dataset.jump)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const gen = closest('[data-gen]');
    if (gen) {
      const [start, end] = gen.dataset.gen.split(':');
      await api('/api/review', { method: 'POST', body: { start, end } });
      toast('开始生成复盘');
      return renderReview(`${start}_${end}`);
    }
    const adopt = closest('[data-adopt]');
    if (adopt) {
      const [id, i] = adopt.dataset.adopt.split(':');
      adopt.disabled = true;
      const r = await api(`/api/review/${id}/adopt/${i}`, { method: 'POST' });
      toast(`已写入 ${r.target ? r.target.split('/').slice(-1)[0] : 'SOP'}`);
      return renderReview(id);
    }
    const dis = closest('[data-dismiss]');
    if (dis) {
      const [id, i] = dis.dataset.dismiss.split(':');
      await api(`/api/review/${id}/dismiss/${i}`, { method: 'POST' });
      return renderReview(id);
    }
    // 待办页：点格子、切换、项目只看那一部分，点“再看”多放一页（都不重新读数）
    const tdSec = closest('[data-td-sec]');
    if (tdSec && state.route?.name === 'todos') {
      state.td.sec = tdSec.dataset.tdSec;
      return paintTodoPage();
    }
    const tdPj = closest('[data-td-pj]');
    if (tdPj && state.route?.name === 'todos') {
      state.td.pj = state.td.pj === tdPj.dataset.tdPj ? null : tdPj.dataset.tdPj;
      return paintTodoPage();
    }
    if (closest('[data-td-who]') && state.route?.name === 'todos') {
      state.td.who = null;
      return paintTodoPage();
    }
    const tdMore = closest('[data-td-more]');
    if (tdMore) {
      const k = tdMore.dataset.tdMore;
      state.td.more[k] = (state.td.more[k] || TD_PAGE) + TD_PAGE;
      return paintTodoPage();
    }
    const ta = closest('[data-task-approve]');
    const tr = closest('[data-task-reject]');
    if (ta || tr) {
      const id = (ta || tr).dataset[ta ? 'taskApprove' : 'taskReject'];
      (ta || tr).disabled = true;
      await api(`/api/task/${id}`, { method: 'PATCH', body: ta ? { approve: true } : { reject: true } });
      toast(ta ? `${id} 批准了，agent 可以接了` : `${id} 不做了`);
      refreshSoon();
      return renderTodos();
    }
    const tc = closest('[data-task-confirm]');
    const td = closest('[data-task-dismiss]');
    if (tc || td) {
      const id = (tc || td).dataset[tc ? 'taskConfirm' : 'taskDismiss'];
      await api(`/api/task/${id}`, { method: 'PATCH', body: tc ? { confirm: true } : { dismiss: true } });
      toast(tc ? `${id} 记为做完了` : `${id} 放回没做完`);
      refreshSoon();
      return renderTodos();
    }
    // 经验页：切组、按主题 / 项目排、点一个只看它、再看 30 条（都不重新读数）
    const lsSec = closest('[data-ls-sec]');
    if (lsSec && state.route?.name === 'lessons') {
      state.ls.sec = lsSec.dataset.lsSec;
      return paintLessons();
    }
    const lsBy = closest('[data-ls-by]');
    if (lsBy && state.route?.name === 'lessons') {
      if (state.ls.by !== lsBy.dataset.lsBy) state.ls.key = null;
      state.ls.by = lsBy.dataset.lsBy;
      return paintLessons();
    }
    const lsKey = closest('[data-ls-key]');
    if (lsKey && state.route?.name === 'lessons') {
      state.ls.key = state.ls.key === lsKey.dataset.lsKey ? null : lsKey.dataset.lsKey;
      state.ls.more = {};
      return paintLessons();
    }
    const lsMore = closest('[data-ls-more]');
    if (lsMore) {
      const k = lsMore.dataset.lsMore;
      state.ls.more[k] = (state.ls.more[k] || LS_PAGE) + LS_PAGE;
      return paintLessons();
    }
    // 经验卡：确认、划掉、标过时、放回候选，或者改几个字
    const la = closest('[data-lesson-act]');
    if (la) {
      const card = la.closest('[data-lesson]');
      const id = card.dataset.lesson;
      const act = la.dataset.lessonAct;
      if (act === 'edit') return editLessonCard(card, state.lessons?.lessons.find((x) => x.id === id));
      if (act === 'save') {
        const fields = Object.fromEntries([...card.querySelectorAll('textarea[data-f]')].map((x) => [x.dataset.f, x.value]));
        await api(`/api/lesson/${id}`, { method: 'PATCH', body: { fields } });
        toast(`${id} 改好了`);
      } else if (act !== 'cancel') {
        await api(`/api/lesson/${id}`, { method: 'PATCH', body: { action: act } });
        toast({ confirm: `${id} 确认了，agent 接活时会优先带上`, reject: `${id} 划掉了，以后不再提`, stale: `${id} 标成过时，不再带给 agent`, reopen: `${id} 放回候选` }[act] || '改好了');
      }
      card.classList.remove('editing');
      state.lessonsRaw = null;
      refreshSoon();
      return renderLessons();
    }
    // 补一句：回首页，输入框里先写好编号，记下后整理时会并进这张卡
    const tf = closest('[data-task-fill]');
    if (tf) {
      drafts.note = `${tf.dataset.taskFill} 补充（${tf.dataset.missing}）：`;
      location.hash = '#/';
      return;
    }
    if (t.matches?.('input[type=checkbox][data-task]')) return; // 由 change 处理
    if (closest('[data-stop]') || closest('a')) return;
    const open = closest('[data-open]');
    if (open) location.hash = `#/entry/${open.dataset.open}`;
  } catch (e) {
    toast(e.message);
  }
});

document.addEventListener('change', async (ev) => {
  const t = ev.target;
  if (t.matches?.('input[type=checkbox][data-sop]')) return toggleSop(t);
  if (t.matches?.('select[data-model-pick]')) return pickModel(t);
  if (!t.matches?.('input[type=checkbox][data-task]')) return;
  const id = t.dataset.task;
  // 先给反馈，再存。存失败时退回去。
  const row = t.closest('.todo, .todo-row, .tcard');
  row?.classList.toggle('done', t.checked);
  try {
    await api(`/api/task/${id}`, { method: 'PATCH', body: { done: t.checked } });
    refreshSoon();
    if (state.openEntryId) openEntry(state.openEntryId);
  } catch (err) {
    t.checked = !t.checked;
    row?.classList.toggle('done', t.checked);
    toast(err.message);
  }
});

// 键盘
// 对话里的换模型框是浮层：点别处或按 Esc 收起
document.addEventListener('click', (ev) => {
  document.querySelectorAll('details.chat-model[open]').forEach((d) => { if (!d.contains(ev.target)) d.open = false; });
});

document.addEventListener('keydown', (ev) => {
  const pop = ev.key === 'Escape' && !ev.isComposing && $('details.chat-model[open]');
  if (pop) {
    pop.open = false;
    $('summary', pop).focus();
    return;
  }
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
    ev.preventDefault();
    $('#search').focus();
    $('#search').select();
    return;
  }
  if (ev.key === 'Escape' && state.openEntryId && !ev.isComposing) return closeDrawer();
  // 对话页右边的读信栏：在它的回信框里打字时按 Esc 不关，免得一下子没了
  if (ev.key === 'Escape' && !ev.isComposing && !ev.defaultPrevented && $('#mailPane.on') && !ev.target.closest?.('#mailPane input, #mailPane textarea')) return globalThis.mpClose?.();
  if (ev.target.matches?.('input, textarea, select') || ev.metaKey || ev.ctrlKey) return;
  if (ev.key === '/' && !ev.isComposing && $('[data-tv-q]') && !state.openEntryId) {
    ev.preventDefault();
    $('[data-tv-q]').focus();
    return;
  }
  if (state.route?.name === 'day' && !state.openEntryId) {
    if (ev.key === 'ArrowLeft') location.hash = `#/day/${addDays(state.viewDate, -1)}`;
    if (ev.key === 'ArrowRight') location.hash = `#/day/${addDays(state.viewDate, 1)}`;
  }
});

let searchTimer;
// 侧栏收起时搜索框往右弹出来（position: fixed），要知道搜索图标现在在窗口的哪个高度：菜单可能滚过
$('#search').addEventListener('focus', (ev) => {
  const top = ev.target.closest('.sn-search')?.getBoundingClientRect().top;
  if (Number.isFinite(top)) document.documentElement.style.setProperty('--sn-search-top', `${Math.round(top)}px`);
});
$('#search').addEventListener('input', (ev) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const v = ev.target.value.trim();
    location.hash = v ? `#/archive?q=${encodeURIComponent(v)}` : '#/archive';
  }, 200);
});

// 主题：默认深色
const THEME_KEY = 'jot-theme-v3';
function applyTheme(v) {
  document.documentElement.dataset.theme = v === 'light' ? 'light' : 'dark';
}
try {
  applyTheme(localStorage.getItem(THEME_KEY));
} catch {
  applyTheme('dark');
}
$('#themeBtn').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme(next);
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {}
});

// 表盘每分钟走一格
let lastMinute = -1;
setInterval(() => {
  const m = new Date().getMinutes();
  if (m === lastMinute) return;
  lastMinute = m;
  if (state.route?.name === 'day') paintDialNow(state.viewDate);
}, 1000);
// 对话等回复时的秒数
setInterval(() => {
  const el = $('#chatElapsed');
  if (el) el.textContent = `${Math.max(0, Math.round((Date.now() - Number(el.dataset.since)) / 1000))} 秒`;
}, 1000);


// ---------- Agent 对话 ----------
// 问题发给本机服务，服务带上脱敏后的记录资料去调 Codex；答完通过实时连接通知页面。
// 回复里的 Markdown 只认少数几种写法，先转义再加标签，链接只放行 http(s) 和本机的记录链接。
// 本机链接只认两种：记录（#/entry/…）和客服邮件页（#/mail、#/mail/邮箱，可带 ?v=all&t=会话，src/mail-tool.mjs 的 mailLink 给的）
const LOCAL_HREF = String.raw`#\/entry\/\d{8}-\d{6}-[0-9a-f]{4}|#\/mail(?:\/[A-Za-z0-9._%+-]{3,200})?(?:\?[A-Za-z0-9=&%._-]{1,300})?(?=\))`;
const ENTRY_LINK = new RegExp(String.raw`\[([^\]\n]+)\]\((${LOCAL_HREF})\)`, 'g');
const plainCites = (s) => String(s || '').replace(ENTRY_LINK, '$1');
// 存进记录时去掉 Markdown 符号：记录页面按原样显示文字（和 src/chat.mjs 的 stripMd 一样）
function plainMd(s) {
  return chartsPlain(s)
    .split('\n')
    .filter((l) => !/^\s*```/.test(l) && !(l.includes('|') && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l)))
    .map((l) => (/^\s*\|.*\|\s*$/.test(l) ? l.trim().slice(1, -1).split('|').map((c) => c.trim()).join('｜') : l))
    .map((l, i) => l
      .replace(/^(\s*)#{1,6}\s+(.*?)\s*#*\s*$/, (_, sp, h) => sp + h + (i > 0 && h && !/[：:。！？.!?）)]$/.test(h) ? '：' : ''))
      .replace(/^(\s*)[*+]\s+/, '$1- ')
      .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/, '')
      .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
      .replace(/__([^_\n]+?)__/g, '$1')
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/!\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/g, '图：$1（$2）')
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1（$2）'))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 存进记录时，chart 代码块换成文字表（和 src/chat.mjs 的 chartPlain 一样） */
function chartPlain(src) {
  let c;
  try {
    c = JSON.parse(src);
  } catch {
    return null;
  }
  const x = Array.isArray(c?.x) ? c.x : null;
  const series = Array.isArray(c?.series) ? c.series : Array.isArray(c?.values) ? [{ name: '', values: c.values }] : null;
  if (!x?.length || !series?.length) return null;
  const val = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));
  const lines = [`${c.title || '图'}${c.unit ? `（${c.unit}）` : ''}：`];
  if (series.length > 1) lines.push(series.map((s, i) => s?.name || `第${i + 1}组`).join('｜'));
  for (const [i, l] of x.entries()) lines.push(`${l}：${series.map((s) => val(s?.values?.[i])).join('｜')}`);
  return lines.join('\n');
}
const CHART_BLOCK = /^[ \t]*```[ \t]*chart[^\n]*\n([\s\S]*?)\n[ \t]*```[^\n]*$/gm;
const chartsPlain = (s) => String(s).replace(CHART_BLOCK, (m, body) => chartPlain(body) ?? m);

// 回答里的外站链接：网址里带着一长串像数据的东西（域名一段是乱码、参数是长随机串、参数特别长），
// 可能是网页里藏的指令想借链接把内容带出去，只显示文字、不做成能点的链接
function linkSafe(u) {
  let p;
  try {
    p = new URL(u);
  } catch {
    return false;
  }
  if (p.username || p.password || p.search.length > 300) return false;
  const odd = (l) => l.length >= 20 && (l.match(/\d/g) || []).length >= 4 && /[a-z].*\d|\d.*[a-z]/i.test(l);
  if (p.hostname.split('.').some(odd)) return false;
  for (const v of p.searchParams.values()) if (v.length >= 32 && /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v)) return false;
  return true;
}
const extLink = (href, label) => (linkSafe(href)
  ? `<a class="link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
  : `<span class="link-off" title="这个网址带着一长串像数据的内容，为了安全没做成能点的链接">${label}（链接已停用）</span>`);

function mdInline(src) {
  const keep = [];
  const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
  let t = String(src);
  t = t.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${esc(c)}</code>`));
  // 图片不直接显示：外站图片一显示就会自动发请求，网页里藏的指令可能借图片网址把内容带出去。换成要点一下才打开的链接
  t = t.replace(/!\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)\)/g, (_, alt, href) => hold(extLink(href, `看图${alt ? `：${esc(alt)}` : ''}`)));
  t = t.replace(new RegExp(String.raw`\[([^\]\n]+)\]\((${LOCAL_HREF}|https?:\/\/[^\s)]+)\)`, 'g'), (_, label, href) =>
    hold(href.startsWith('#')
      ? `<a class="cite" href="${esc(href)}">${esc(label)}</a>`
      : extLink(href, esc(label))));
  t = t.replace(/https?:\/\/[^\s<>"'，。；）)\u0000]+/g, (u) => hold(extLink(u, esc(u))));
  t = esc(t);
  const plain = t;
  t = t.replace(/\*\*([^*\n]+)\*\*/g, (all, x, at, str) => {
    if (!MD_NUM.test(x.trim())) return `<b>${x}</b>`;
    const to = MD_LINK && numLink(str, at, at + all.length);
    return to ? `<a class="num" href="${esc(to.href)}" title="${esc(to.title)}">${x}</a>` : `<b class="num">${x}</b>`;
  });
  if (MD_LINK) numContext(plain); // 按原文记“上文提到的站”，不看刚插进去的链接
  return t.replace(/\u0000(\d+)\u0000/g, (_, n) => keep[n]);
}
// 加粗的是一个数（**82.6%**、**914 人**、**+25%**、**$120**、**138/181**、**295 位访客**）：Agent 挑出来要你注意的，加粗之外垫一层底色。
// 数后面可以跟最多 4 个汉字（“位访客”“笔订单”），再长就是一句话了，不算
const MD_NUM = /^[-+−~≈约近超]?\s*[$¥￥€£]?\s*\d[\d,，.]*\s*(%|‰|万|亿|千|[kKmMbB]|pp|个百分点|倍|人|名|位|次|笔|单|个|条|天|周|小时|分钟|秒|元|美元|积分|点|页|词|ms|s)?(\s*[\/／]\s*\d[\d,，.]*\s*\S{0,3})?\s*[\u4e00-\u9fff]{0,4}$/;

// ---------- 加粗的数字点过去看数据 ----------
// 回复带着 sites（这次回答查过的站，服务端从站点档案里对出来的）。画这条回复时设 MD_LINK，加粗的数字：
// 哪类数据看它前后最近的词（注册、付费 → 业务数据；访客、来源 → 流量；点击、曝光、排名 → 搜索），
// 哪个站看这一行里它前面最近提到的站，没提就沿用上文最近提到的，只查过一个站就是它。认不准就不连，只高亮
let MD_LINK = null;
// 只有对话里的回答画回信卡片（```mail-reply，见 mail.js 的 mrCard）：别处没有发信的按钮和状态
let MD_CARDS = false;
const NUM_KINDS = [
  ['search', /点击率|CTR|点击|曝光|展示|排名|关键词|查询词|搜索词|收录|GSC/gi],
  ['traffic', /访客|访问|浏览量|浏览|来源|跳出|停留|落地页|流量|PV|UV|Plausible/gi],
  ['data', /注册|付费|已付|付款|订单|下单|收入|营收|销售额|生成|失败|成功率|成功|积分|订阅|续费|退款|活跃|用户|充值|调用|任务/gi],
];
const NUM_SUB = /[，,、。；;！？!?|]/; // 小句的边界
const NUM_SENT = /[。；;！？!?|]/; // 整句的边界
function numSpan(str, at, end, re) {
  let a = at;
  while (a > 0 && !re.test(str[a - 1])) a--;
  let b = end;
  while (b < str.length && !re.test(str[b])) b++;
  return [a, b];
}
// 离这个数最近的词：数自己里面的（**295 位访客**）最准，其次是前面的，再次是后面的
function numKindIn(str, a, at, end, b) {
  let best = null;
  for (const [kind, re] of NUM_KINDS) {
    for (const m of str.slice(a, b).matchAll(re)) {
      const s = a + m.index;
      const e = s + m[0].length;
      const d = s >= at && e <= end ? -1 : e <= at ? at - e : s >= end ? 1000 + s - end : null;
      if (d != null && (!best || d < best.d)) best = { kind, d };
    }
  }
  return best?.kind || null;
}
function numKind(str, at, end) {
  const [a, b] = numSpan(str, at, end, NUM_SUB);
  const k = numKindIn(str, a, at, end, b);
  if (k) return k;
  const [a2, b2] = numSpan(str, at, end, NUM_SENT);
  return numKindIn(str, a2, at, end, b2);
}
// 一段字里 upto 之前最后提到的站（写域名 example.ai、去掉后缀的 example、业务数据名都认）
function numSiteIn(str, upto) {
  const low = str.slice(0, upto).toLowerCase();
  let best = null;
  for (const site of MD_LINK.sites) {
    for (const n of site.names) {
      const i = low.lastIndexOf(n);
      if (i >= 0 && (!best || i + n.length > best.end)) best = { site, end: i + n.length };
    }
  }
  return best?.site || null;
}
// Google 还是 Bing：这一行里前面最后提到的那个，没提就沿用上文，默认 Google
function numEngineIn(str, upto) {
  const low = str.slice(0, upto).toLowerCase();
  const b = Math.max(low.lastIndexOf('bing'), low.lastIndexOf('必应'));
  const g = Math.max(low.lastIndexOf('google'), low.lastIndexOf('gsc'), low.lastIndexOf('谷歌'));
  return b > g ? 'bing' : g > b ? 'google' : null;
}
function numContext(line) {
  MD_LINK.cur = numSiteIn(line, line.length) || MD_LINK.cur;
  MD_LINK.engine = numEngineIn(line, line.length) || MD_LINK.engine;
}
const numRange = (n, steps) => steps.find(([max]) => n <= max)?.[1] ?? steps.at(-1)[1];
function numLink(str, at, end) {
  const kind = numKind(str, at, end);
  const site = kind && (numSiteIn(str, at) || MD_LINK.cur || (MD_LINK.sites.length === 1 ? MD_LINK.sites[0] : null));
  if (!site) return null;
  const d = site.days || {};
  const dom = encodeURIComponent(site.domain);
  if (kind === 'data') return site.stats ? { href: `#/data/${encodeURIComponent(site.stats)}`, title: `点开看 ${site.domain} 的业务数据` } : null;
  if (kind === 'traffic') {
    if (!site.traffic) return null;
    const p = numRange(d.traffic || 7, [[1, 'day'], [7, ''], [Infinity, '30d']]);
    return { href: `#/traffic/${dom}${p ? `?period=${p}` : ''}`, title: `点开看 ${site.domain} 的流量` };
  }
  const n = d.search || 7;
  if ((numEngineIn(str, at) || MD_LINK.engine) === 'bing') return { href: `#/bing/${dom}?r=${numRange(n, [[7, '7d'], [30, '30d'], [Infinity, '3m']])}`, title: `点开看 ${site.domain} 的 Bing 搜索数据` };
  return { href: `#/gsc/${dom}?r=${numRange(n, [[1, '24h'], [7, '7d'], [28, '28d'], [Infinity, '3m']])}`, title: `点开看 ${site.domain} 的 Google 搜索数据` };
}
/** 画一条 Agent 回复：带着它查过的站，加粗的数字才连得出去 */
function mdAnswer(m) {
  const sites = (m.sites || []).filter((x) => x?.domain).map((x) => ({
    ...x, names: [...new Set([x.domain, x.domain.replace(/\.[a-z]+$/, ''), x.stats].filter((n) => n && n.length >= 4).map((n) => n.toLowerCase()))],
  }));
  MD_LINK = sites.length ? { sites, cur: null, engine: null } : null;
  MD_CARDS = true;
  try {
    return md(m.text);
  } finally {
    MD_LINK = null;
    MD_CARDS = false;
  }
}

// 回答里的图：Agent 写一个 ```chart 代码块（JSON），这里画成图。line 看走势，bar 比大小（类别名长或类别多时横着画）。
// 图是 HTML 加一张拉伸的 SVG，宽度跟着对话栏走；悬停看每个点的数，图下能展开数字表。JSON 写坏了就按原样显示代码。
// 系列颜色按固定顺序取 --cc1..4（style.css），不按名次；字一律用中性色。
const MDC_SERIES = 4;
const MDC_POINTS = 60;
const MDC_PRE = new Set(['$', '¥', '￥', '€', '£']);
const mdcNum = (v) => {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(typeof v === 'string' ? v.replace(/[,，\s%]/g, '') : v);
  return Number.isFinite(n) ? n : null;
};
const mdcWide = (s) => [...String(s)].reduce((n, c) => n + (/[⺀-￿]/.test(c) ? 2 : 1), 0);

function mdcFmt(v, unit = '', short = false) {
  if (v === null || v === undefined) return '—';
  const a = Math.abs(v);
  let s;
  if (short && a >= 1e8) s = `${+(v / 1e8).toFixed(1)}亿`;
  else if (short && a >= 1e4) s = `${+(v / 1e4).toFixed(1)}万`;
  else s = v.toLocaleString('zh-CN', { maximumFractionDigits: short && a >= 10 ? 0 : 2 });
  if (!unit) return s;
  if (MDC_PRE.has(unit)) return v < 0 ? `-${unit}${s.replace(/^-/, '')}` : `${unit}${s}`;
  return `${s}${unit}`;
}

function mdcStep(raw) {
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

/** 把 chart 代码块的 JSON 理成 { type, title, unit, note, x, series }，不合格返回 null */
function mdcSpec(src) {
  let spec;
  try {
    spec = JSON.parse(src);
  } catch {
    return null;
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  const type = String(spec.type || 'line').toLowerCase();
  if (type !== 'line' && type !== 'bar') return null;
  const x = (Array.isArray(spec.x) ? spec.x : []).slice(0, MDC_POINTS).map((v) => String(v ?? '').slice(0, 40));
  const raw = Array.isArray(spec.series) ? spec.series : Array.isArray(spec.values) ? [{ name: spec.title || '', values: spec.values }] : [];
  const series = raw.slice(0, MDC_SERIES)
    .map((s, i) => ({ name: String(s?.name ?? (raw.length > 1 ? `第${i + 1}组` : '')).slice(0, 30), values: x.map((_, j) => mdcNum(Array.isArray(s?.values) ? s.values[j] : null)) }))
    .filter((s) => s.values.some((v) => v !== null));
  if (!x.length || !series.length) return null;
  const str = (v, n) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, n) : '');
  // 写成“次／人”这种合在一起的单位只放在标题旁，不接在每个数后面（不然读成“每人几次”）
  const unit = str(spec.unit, 8);
  return { type, title: str(spec.title, 60), unit: /[\/／、,，]/.test(unit) ? '' : unit, unitNote: unit, note: str(spec.note, 120), x, series };
}

function mdChart(src) {
  const c = mdcSpec(src);
  if (!c) return null;
  const { type, title, unit, unitNote, note, x, series } = c;
  const n = x.length;
  const k = series.length;
  const all = series.flatMap((s) => s.values).filter((v) => v !== null);
  const neg = all.some((v) => v < 0);
  const timeLike = x.every((l) => /^\d/.test(l) || /^(周|星期)/.test(l));
  const across = type === 'bar' && !timeLike && !neg && (n > 8 || Math.max(...x.map(mdcWide)) > 10);
  const color = (j) => `var(--cc${j + 1})`;
  const name = (s) => s.name || title || '数值';
  const tipOf = (i) => (k === 1
    ? `${x[i]}：${mdcFmt(series[0].values[i], unit)}`
    : [x[i], ...series.map((s) => `${name(s)}  ${mdcFmt(s.values[i], unit)}`)].join('\n'));
  const legend = k > 1
    ? `<div class="mdc-lg">${series.map((s, j) => `<span><i class="${type === 'line' ? 'ln' : 'sq'}" style="--c:${color(j)}"></i>${esc(name(s))}</span>`).join('')}</div>`
    : '';
  const head = title || unitNote ? `<figcaption class="mdc-t">${title ? `<b>${esc(title)}</b>` : ''}${unitNote ? `<span>单位：${esc(unitNote)}</span>` : ''}</figcaption>` : '';
  const table = `<details class="mdc-tb"><summary>看数字</summary><div class="md-table"><table><thead><tr><th></th>${series.map((s) => `<th>${esc(name(s))}</th>`).join('')}</tr></thead>` +
    `<tbody>${x.map((l, i) => `<tr><td>${esc(l)}</td>${series.map((s) => `<td>${esc(mdcFmt(s.values[i], unit))}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
  const foot = note ? `<p class="mdc-note">${esc(note)}</p>` : '';
  const aria = esc(title || `${series.map(name).join('、')}${type === 'line' ? '的走势' : '的对比'}`);

  if (across) {
    // 横条：一行一个类别，条长按最大值比；一组数时数字写在条尾，几组数时悬停看
    const hi = Math.max(...all, 0) || 1;
    const rows = x.map((l, i) => {
      const bars = series.map((s, j) => {
        const v = s.values[i];
        return `<b class="${v ? 'nz' : ''}" style="--c:${color(j)};width:${v === null ? 0 : ((v / hi) * 100).toFixed(2)}%"></b>`;
      }).join('');
      const val = k === 1 ? `<span class="mdc-v">${esc(mdcFmt(series[0].values[i], unit))}</span>` : '';
      return `<div class="mdc-r${k > 1 ? ' tip' : ''}"${k > 1 ? ` data-tip="${esc(tipOf(i))}"` : ''}><span class="mdc-lb" title="${esc(l)}">${esc(l)}</span><span class="mdc-tr">${bars}</span>${val}</div>`;
    }).join('');
    return `<figure class="mdc">${head}${legend}<div class="mdc-hb${k === 1 ? ' one' : ''}" role="img" aria-label="${aria}">${rows}</div>${foot}${table}</figure>`;
  }

  // 竖着的图：一条 y 轴（从 0 起），横向网格线，悬停一列看这一格所有系列的数
  const lo = Math.min(0, ...all);
  const hi0 = Math.max(0, ...all);
  const hi = hi0 === lo ? lo + 1 : hi0;
  const step = mdcStep((hi - lo) / 4);
  const top = Math.ceil(hi / step - 1e-9) * step;
  const bot = Math.floor(lo / step + 1e-9) * step;
  const y = (v) => ((top - v) / (top - bot || 1)) * 100;
  const ticks = [];
  for (let t = 0; t <= Math.round((top - bot) / step); t++) ticks.push(+(bot + t * step).toFixed(10));
  const tickText = ticks.map((t) => mdcFmt(t, MDC_PRE.has(unit) || unit === '%' ? unit : '', true));
  const yw = Math.max(...tickText.map((t) => mdcWide(t))) * 6.6 + 8;
  const yAxis = `<div class="mdc-y" style="width:${yw.toFixed(0)}px">${ticks.map((t, i) => `<span style="top:${y(t).toFixed(2)}%">${esc(tickText[i])}</span>`).join('')}</div>`;
  const grid = ticks.map((t) => `<path class="${t === 0 ? 'z' : 'g'}" d="M0 ${y(t).toFixed(2)}H100"/>`).join('');
  const cx = (i) => ((i + 0.5) / n) * 100;
  const side = (i) => (cx(i) < 22 ? ' l' : cx(i) > 78 ? ' r' : '');
  let marks = '';
  let hits = '';
  if (type === 'line') {
    marks = series.map((s, j) => {
      let d = '';
      let pen = false;
      s.values.forEach((v, i) => {
        if (v === null) {
          pen = false;
          return;
        }
        d += `${pen ? 'L' : 'M'}${cx(i).toFixed(2)} ${y(v).toFixed(2)}`;
        pen = true;
      });
      return `<path class="ln" style="--c:${color(j)}" d="${d}"/>`;
    }).join('');
    const last = series.map((s) => s.values.findLastIndex((v) => v !== null));
    hits = x.map((_, i) => {
      const dots = series.map((s, j) => {
        const v = s.values[i];
        if (v === null) return '';
        const alone = (i === 0 || s.values[i - 1] === null) && (i === n - 1 || s.values[i + 1] === null);
        return `<b class="${alone || i === last[j] ? 'on' : ''}" style="--c:${color(j)};top:${y(v).toFixed(2)}%"></b>`;
      }).join('');
      return `<i class="mdc-hit${side(i)}" data-tip="${esc(tipOf(i))}">${dots}</i>`;
    }).join('');
  } else {
    hits = x.map((_, i) => {
      const bars = series.map((s, j) => {
        const v = s.values[i];
        if (v === null) return '<span></span>';
        const a = y(Math.max(v, 0));
        const b = y(Math.min(v, 0));
        return `<span><b class="${v < 0 ? 'neg' : ''}${v ? ' nz' : ''}" style="--c:${color(j)};top:${a.toFixed(2)}%;height:${(b - a).toFixed(2)}%"></b></span>`;
      }).join('');
      return `<i class="mdc-hit${side(i)}" data-tip="${esc(tipOf(i))}"><span class="mdc-g" style="--k:${k}">${bars}</span></i>`;
    }).join('');
  }
  // x 轴：日期、小时从最后一格往前隔几格标一个（宽时最多 7 个，窄时 4 个，style.css 按图的宽度切换），类别全标、太长省略
  let xAxis;
  if (timeLike) {
    const pick = (max) => {
      const every = Math.max(1, Math.ceil((n - 1) / (max - 1)));
      return new Set(Array.from({ length: Math.floor((n - 1) / every) + 1 }, (_, m) => n - 1 - m * every));
    };
    const wide = pick(7);
    const thin = pick(4);
    xAxis = `<div class="mdc-x at">${x.map((l, i) => {
      if (!wide.has(i) && !thin.has(i)) return '';
      const cls = [cx(i) < 6 ? 'l' : cx(i) > 94 ? 'r' : '', wide.has(i) ? '' : 'nw', thin.has(i) ? '' : 'w'].filter(Boolean).join(' ');
      return `<span${cls ? ` class="${cls}"` : ''} style="left:${cx(i).toFixed(2)}%">${esc(l)}</span>`;
    }).join('')}</div>`;
  } else {
    xAxis = `<div class="mdc-x">${x.map((l) => `<span title="${esc(l)}">${esc(l)}</span>`).join('')}</div>`;
  }
  return `<figure class="mdc">${head}${legend}<div class="mdc-box">${yAxis}<div class="mdc-main">` +
    `<div class="mdc-plot ${type}" role="img" aria-label="${aria}"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${grid}${marks}</svg><div class="mdc-hits">${hits}</div></div>` +
    `${xAxis}</div></div>${foot}${table}</figure>`;
}

function md(src) {
  const lines = String(src || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let para = [];
  let list = null;
  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(mdInline).join('<br>')}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}${list.start > 1 ? ` start="${list.start}"` : ''}>${list.items.map((x) => `<li>${mdInline(x)}</li>`).join('')}</${list.tag}>`);
    list = null;
  };
  const flush = () => {
    flushPara();
    flushList();
  };
  const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*```\s*([A-Za-z-]*)(.*)$/);
    if (fence) {
      flush();
      const buf = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) buf.push(lines[i]);
      const kind = fence[1].toLowerCase();
      const block = kind === 'chart' ? mdChart(buf.join('\n'))
        : kind === 'mail-reply' && MD_CARDS && typeof mrCard === 'function' ? mrCard(fence[2], buf.join('\n')) : null;
      out.push(block || `<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    if (isRow(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
      flush();
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && isRow(lines[i]); i++) rows.push(cells(lines[i]));
      i--;
      out.push(`<div class="md-table"><table><thead><tr>${head.map((c) => `<th>${mdInline(c)}</th>`).join('')}</tr></thead>` +
        `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${mdInline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const h = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (h) {
      flush();
      out.push(`<h4>${mdInline(h[1])}</h4>`);
      continue;
    }
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*(\d+)[.)、]\s*(.*)$/);
    if (ul || ol) {
      flushPara();
      const tag = ul ? 'ul' : 'ol';
      if (list && list.tag !== tag) flushList();
      list ||= { tag, items: [], start: ol ? Number(ol[1]) : 1 };
      list.items.push(ul ? ul[1] : ol[2]);
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      flush();
      out.push('<hr>');
      continue;
    }
    if (!line.trim()) {
      flushPara(); // 列表项之间隔一个空行仍算同一个列表
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    flushList();
    para.push(line);
  }
  flush();
  return out.join('');
}

const ASKS = ['今天我都做了什么？', '这周哪些待办拖着没做？', '最近记的想法里，哪些值得先做？', '这周 SOP 执行得怎么样，哪里能改？'];
const DEL_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.1a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.1"/></svg>';
const chatWhen = (iso) => {
  const d = String(iso || '').slice(0, 10);
  return d === today() ? String(iso).slice(11, 16) : relDay(d) || `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`;
};

function chatComposer(placeholder) {
  return `<div class="composer hero" id="composer" data-mode="chat">
    <div class="thumbs" id="attach" hidden></div>
    <textarea id="input" rows="1" placeholder="${esc(placeholder)}" aria-label="问 Agent"></textarea>
    <div class="row">
      <button class="icon-btn" id="pickBtn" title="加图片或文件（md、txt、代码等）" aria-label="加图片或文件"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke-linecap="round"/></svg></button>
      <input type="file" id="pick" accept="${PICK_ACCEPT}" multiple hidden>
      ${AT_BTN}
      <span class="hint" title="Enter 发送，输入 @ 选记录，截图、md 文件都能拖进来">Enter 发送，输入 @ 选记录，截图、md 文件都能拖进来</span>
      <span class="grow"></span>
      ${chatModelBox()}
      <button class="btn primary small" id="saveBtn">发送</button>
    </div>
  </div>`;
}

async function renderChatList() {
  const fresh = !$('.chat-home');
  state.route = { name: 'chat' };
  state.chat = null;
  setTab('chat');
  if (fresh) {
    view.innerHTML = `<div class="chat-home">
      <div class="page-head"><div class="ph-title"><h1>对话</h1></div>
        <p class="lede" title="问到你记的东西、待办、项目进展，才带上你的记录（密钥和密码先遮掉）；闲聊和常识问题不带。其中一部分是 AI 工具自己的固定开销。">问记录、待办、项目进展都行。按发送才调用，每问约 <b>1–1.5 万 token</b>。</p></div>
      ${chatComposer('想问什么？比如“这周官网改版推进到哪了？”')}
      <div class="asks">${ASKS.map((a) => `<button class="ask" data-ask="${esc(a)}">${esc(a)}</button>`).join('')}</div>
      <div id="chatList"></div>
    </div>`;
    bindComposer('chat');
    loadModels();
    if (state.pendingAsk) {
      $('#input').value = state.pendingAsk;
      state.pendingAsk = null;
      $('#input').dispatchEvent(new Event('input'));
    }
    $('#input').focus({ preventScroll: true });
  }
  await paintChatList();
}

async function paintChatList(d) {
  d ||= await api('/api/chats');
  state.chats = d.chats;
  paintChatBusy();
  const el = $('#chatList');
  if (!el) return;
  el.innerHTML = d.chats.length ? `<div class="home-h"><span>历史对话</span><span>${d.chats.length} 个</span></div>
    <div class="chat-list">${d.chats.map((c) => `<div class="chat-row">
      <a href="#/chat/${esc(c.id)}"><span class="t">${c.running ? '<span class="pending-dot"></span>' : ''}${esc(c.title)}</span><span class="m">${esc(chatWhen(c.updated_at))} · ${Math.ceil(c.count / 2)} 问</span></a>
      <button class="icon-btn" data-chat-del="${esc(c.id)}" title="删除这个对话" aria-label="删除这个对话">${DEL_ICON}</button>
    </div>`).join('')}</div>` : '';
}

async function renderChat(id) {
  const fresh = state.route?.name !== 'chat' || state.route.id !== id || !$('#chatLog');
  state.route = { name: 'chat', id };
  setTab('chat');
  if (fresh) {
    state.chat = null;
    view.innerHTML = `<div class="chat">
      <div class="chat-top">
        <a class="text-btn" href="#/chat">全部对话</a>
        <span class="chat-title" id="chatTitle"></span>
        <button class="text-btn" data-chat-del="${esc(id)}">删除</button>
        <a class="btn small" href="#/chat">新对话</a>
      </div>
      <div class="chat-log" id="chatLog"></div>
      <div class="chat-dock">${chatComposer('继续问…')}</div>
    </div>`;
    bindComposer('chat');
    loadModels();
  }
  await paintChat({ scroll: fresh });
  if (fresh && !state.openEntryId) $('#input')?.focus({ preventScroll: true });
}

const CHECK_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// Agent 帮你记下的那条：能打开、能撤销
function savedHtml(m) {
  if (m.save_error) return `<div class="msg-saved err">没记上：${esc(m.save_error)}</div>`;
  if (m.note_refused) return '<div class="msg-saved">回复里想记一条，但你这一问没让它记，所以没存。要记就说“记下来”。</div>';
  const s = m.saved;
  if (!s) return '';
  const link = `<a href="#/entry/${esc(s.id)}">${esc(s.title || '打开')}</a>`;
  if (s.gone) return `<div class="msg-saved">已撤销这条记录 <button data-saved-restore="${esc(s.id)}">恢复</button></div>`;
  if (s.duplicate) return `<div class="msg-saved">${CHECK_ICON}今天已经记过：${link}</div>`;
  return `<div class="msg-saved">${CHECK_ICON}已记下：${link} <button data-saved-undo="${esc(s.id)}">撤销</button></div>`;
}
// Agent 改了哪条记录：能打开、能撤销、能再改回去
const EDIT_REFUSED = {
  ask: '回复里想改一条记录，但你这一问没让它改，所以没动。要改就说“把那条改成……”。',
  id: '回复里想改一条记录，但不是这次附给它的那几条，所以没动。说清是哪条，或者打开记录自己改。',
  empty: '回复里的修改是空的或带着遮掉的密钥，所以没动。',
};
function editedHtml(m, i) {
  if (m.edit_error) return `<div class="msg-saved err">没改成：${esc(m.edit_error)}</div>`;
  if (m.edit_refused) return `<div class="msg-saved">${EDIT_REFUSED[m.edit_refused] || EDIT_REFUSED.id}</div>`;
  const d = m.edited;
  if (!d) return '';
  if (d.gone) return `<div class="msg-saved">改过的那条记录已经删了：${esc(d.title)}</div>`;
  const link = `<a href="#/entry/${esc(d.id)}">${esc(d.title || '打开')}</a>`;
  if (d.undone) return `<div class="msg-saved">已撤销对这条的修改：${link} <button data-edit-redo="${i}">重新改上</button></div>`;
  return `<div class="msg-saved">${CHECK_ICON}已改：${link} <button data-edit-undo="${i}">撤销</button><button data-edit-reorg="${esc(d.id)}" title="按新原文重写标题、摘要和待办，约 1 万 token">重新整理标题</button></div>`;
}
const CTX_LABEL = { full: '翻了记录', related: '参考了相关记录', none: '没翻记录' };
function msgHtml(m, i, c) {
  if (m.role === 'user') {
    const imgs = m.images?.length ? `<div class="msg-imgs">${m.images.map((r) => `<a href="${assetUrl(r)}" target="_blank" rel="noopener"><img loading="lazy" src="${assetUrl(r)}" alt="附图"></a>`).join('')}</div>` : '';
    const docs = m.files?.length ? `<div class="msg-files">${m.files.map((f) => {
      const size = f.truncated ? `${fmtChars(f.chars)}，只发了前 ${fmtChars(f.sent)}` : fmtChars(f.chars);
      return fileChip(f.name, size, f.truncated ? `文件太长，只把前面一部分发给了 ${aiName()}` : f.name);
    }).join('')}</div>` : '';
    const refs = m.refs?.length ? `<div class="msg-files">${m.refs.map((r) => refChip(r, `#/entry/${r.id}`)).join('')}</div>` : '';
    return `<div class="msg me">${imgs}${refs}${docs}${m.text ? `<div class="bubble">${linkify(m.text)}</div>` : ''}</div>`;
  }
  const last = i === c.messages.length - 1 && !c.running;
  const retry = last ? ' <button class="text-btn" data-chat-retry>重新回答</button>' : '';
  if (m.stopped) return `<div class="msg ai quiet">已停止。${retry}</div>`;
  if (m.error) return `<div class="msg ai err">没答上：${esc(m.error)}${retry}</div>`;
  const heldNote = m.images_held ? `<div class="msg-saved">有 ${m.images_held} 张图没发给 AI（图里认出了密钥，或本机认不出图里的字），只发了遮掉密钥后的文字。</div>` : '';
  const tok = (m.usage?.input || 0) + (m.usage?.output || 0);
  const ctx = CTX_LABEL[m.ctx] ? ` · ${CTX_LABEL[m.ctx]}` : '';
  const nLook = (m.lookups || []).filter((l) => l.tool !== 'snapshot').length;
  const looked = m.lookups?.length ? ` · <span class="msg-looked" title="${esc(m.lookups.map((l, k) => `${k + 1}. ${l.label}`).join('\n'))}">${m.lookups.some((l) => l.tool === 'snapshot') ? `带上了网站数据${nLook ? `，又查了 ${nLook} 次` : ''}` : `查了 ${nLook} 次`}</span>` : '';
  const redo = last && (m.ctx === 'none' || m.ctx === 'related') ? '<button data-chat-redo title="带上待办、SOP、最近记录和电脑活动重新回答，约 1.5 万 token">翻记录重答</button>' : '';
  return `<div class="msg ai"><div class="md">${mdAnswer(m)}</div>${heldNote}${savedHtml(m)}${editedHtml(m, i)}
    <div class="msg-meta"><span>${m.model ? `<span data-model-id="${esc(m.model)}">${esc(modelName(m.model))}</span>` : esc(aiName())}${m.effort ? ` · 思考${esc(EFFORT_CN[m.effort] || m.effort)}` : ''} · ${esc(fmtTok(tok))} token · ${Math.round((m.ms || 0) / 1000)} 秒${ctx}${looked}</span>
      <button data-chat-copy="${i}">复制</button><button data-chat-save="${i}" title="把这条回复存成一条记录">记下来</button>${redo}</div>${last ? followupsHtml(m) : ''}</div>`;
}

// Agent 建议的追问：只挂在最后一条回复下面，点一下直接发出去
const FOLLOW_ICON = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M4 3v5.5a2 2 0 0 0 2 2h6M9.5 8l2.5 2.5L9.5 13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function followupsHtml(m) {
  if (!m.followups?.length) return '';
  return `<div class="followups" aria-label="接着问">${m.followups.map((q) => `<button class="followup" data-followup="${esc(q)}" title="直接发给 Agent">${FOLLOW_ICON}<span>${esc(q)}</span></button>`).join('')}</div>`;
}

async function askFollowup(btn) {
  const id = state.route?.name === 'chat' ? state.route.id : null;
  if (!id || btn.disabled) return;
  if (state.chat?.running) return toast('还在回答，等它说完或点停止');
  btn.closest('.followups')?.querySelectorAll('button').forEach((b) => (b.disabled = true));
  try {
    await api('/api/chat', { method: 'POST', body: { id, text: btn.dataset.followup } });
    await paintChat({ scroll: true });
  } catch (e) {
    btn.closest('.followups')?.querySelectorAll('button').forEach((b) => (b.disabled = false));
    toast(`没发出去：${e.message}`);
  }
}

function chatTail(c) {
  if (c.running) {
    const l = c.lookups?.at(-1);
    const who = esc(aiName());
    const what = l ? `${who} 正在查（第 ${c.lookups.length} 次：${esc(l.label)}）` : c.ctx === 'full' ? `${who} 正在翻你的记录` : `${who} 正在想`;
    return `<div class="msg ai quiet"><span class="pending-dot"></span>${what}<span class="elapsed" id="chatElapsed" data-since="${Number(c.started_at) || Date.now()}">0 秒</span></div>`;
  }
  if (c.messages.at(-1)?.role === 'user') return '<div class="msg ai quiet">没有收到回复，可能中途重启过。 <button class="text-btn" data-chat-retry>重新回答</button></div>';
  return '';
}

async function paintChat({ scroll = false, force = false } = {}) {
  const id = state.route?.id;
  if (!id) return;
  const c = await api(`/api/chat/${encodeURIComponent(id)}`);
  const log = $('#chatLog');
  if (state.route?.name !== 'chat' || state.route.id !== id || !log) return;
  const doc = document.documentElement;
  const nearBottom = innerHeight + scrollY >= doc.scrollHeight - 160;
  const changed = !state.chat || state.chat.messages.length !== c.messages.length || state.chat.running !== c.running || (state.chat.lookups?.length || 0) !== (c.lookups?.length || 0);
  state.chat = c;
  $('#chatTitle').textContent = c.title;
  if (changed || scroll || force) {
    log.innerHTML = c.messages.map((m, i) => msgHtml(m, i, c)).join('') + chatTail(c);
    globalThis.mrHydrate?.(log).catch(() => {}); // 回信卡片补上收件人、主题和发送按钮（mail.js）
    globalThis.mpMark?.(); // 右边读信栏开着的那封，对话里的链接标出来
  }
  const btn = $('#saveBtn');
  if (btn) {
    btn.textContent = c.running ? '停止' : '发送';
    btn.classList.toggle('primary', !c.running);
    btn.dataset.stop = c.running ? '1' : '';
  }
  if (scroll || (changed && nearBottom)) scrollTo({ top: doc.scrollHeight });
}

async function submitChat(input, text) {
  const files = state.attach;
  const refs = state.refs;
  if (!text.trim() && !files.length && !refs.length) return;
  const imgs = files.filter(isImage);
  const docs = files.filter((f) => !isImage(f));
  if (imgs.length > 6) return toast('一次最多 6 张图');
  if (docs.length > 5) return toast('一次最多 5 个文件');
  const chatId = state.route?.name === 'chat' ? state.route.id : null;
  if (chatId && state.chat?.running) return toast('还在回答，等它说完或点停止');
  const draft = $('#composer').dataset.draft;
  input.value = '';
  drafts[draft] = '';
  state.attach = [];
  state.refs = [];
  renderAttach();
  autosize(input);
  try {
    const images = await Promise.all(imgs.map(async (f) => ({ name: f.name, data: await readAsDataUrl(f) })));
    const sendFiles = await Promise.all(docs.map(async (f) => ({ name: f.name, text: await fileText(f) })));
    const out = await api('/api/chat', { method: 'POST', body: { id: chatId || undefined, text, images, files: sendFiles, refs: refs.map((r) => r.id) } });
    if (chatId) await paintChat({ scroll: true });
    else location.hash = `#/chat/${out.id}`;
  } catch (e) {
    const box = $('#input');
    if (box && !box.value) {
      box.value = text;
      drafts[draft] = text;
      state.attach = [...files, ...state.attach];
      state.refs = [...refs, ...state.refs];
      renderAttach();
      autosize(box);
    }
    toast(`没发出去：${e.message}`);
  }
}

async function stopChat() {
  if (state.route?.name !== 'chat' || !state.route.id) return;
  await api(`/api/chat/${state.route.id}/stop`, { method: 'POST' });
}

async function saveAnswer(i) {
  const c = state.chat;
  const m = c?.messages[i];
  if (!m?.text) return;
  const q = c.messages.slice(0, i).reverse().find((x) => x.role === 'user');
  const text = `${q ? `问 Agent：${q.text}\n\n` : ''}${plainMd(plainCites(m.text))}`;
  const out = await api('/api/capture', { method: 'POST', body: { text, source: 'agent' } });
  toast(out.duplicate ? '这条今天已经记过了' : '已记下', { label: '打开', fn: () => (location.hash = `#/entry/${out.id}`) });
  refreshSide().catch(() => {});
}

async function delChat(id) {
  await api(`/api/chat/${id}`, { method: 'DELETE' });
  toast('对话已删除', { label: '恢复', fn: async () => {
    await api(`/api/chat/${id}/restore`, { method: 'POST' });
    location.hash = `#/chat/${id}`;
  } });
  if (state.route?.name === 'chat' && state.route.id === id) location.hash = '#/chat';
  else if (state.route?.name === 'chat') paintChatList().catch(() => {});
}

/** 侧栏“对话”旁边的小点：有问题正在回答 */
function paintChatBusy() {
  const el = $('#chatBusy');
  if (el) el.innerHTML = state.chats.some((c) => c.running) ? '<span class="pending-dot" title="正在回答"></span>' : '';
}

async function loadChats() {
  try {
    state.chats = (await api('/api/chats')).chats;
    paintChatBusy();
  } catch {}
}

// 回复到了：正在看这个对话就刷新，不在就弹个提示
async function onChatEvent() {
  const was = state.chats.filter((c) => c.running).map((c) => c.id);
  let d;
  try {
    d = await api('/api/chats');
  } catch {
    return;
  }
  state.chats = d.chats;
  paintChatBusy();
  const r = state.route;
  if (r?.name === 'chat') await (r.id ? paintChat() : paintChatList(d)).catch(() => {});
  for (const id of was) {
    const c = d.chats.find((x) => x.id === id);
    if (c && !c.running && !(r?.name === 'chat' && r.id === id)) toast(`Agent 回复了：${c.title}`, { label: '去看看', fn: () => (location.hash = `#/chat/${id}`) });
  }
}

// ---------- 路由与实时刷新 ----------
function fadeView() {
  view.classList.remove('in');
  void view.offsetWidth;
  view.classList.add('in');
}

async function navigate() {
  const r = parseRoute();
  if (EMBED && hubEmbedLeave(r)) return;
  const switched = state.route?.name !== r.name;
  try {
    if (r.name === 'entry' && r.arg) {
      // 已经有页面就原地打开抽屉，关掉还回到这一页；只有直接打开链接时才先显示那一天
      if (!state.route) await renderDay(`${r.arg.slice(0, 4)}-${r.arg.slice(4, 6)}-${r.arg.slice(6, 8)}`);
      return await openEntry(r.arg);
    }
    state.pageHash = location.hash || '#/';
    if (state.openEntryId) {
      drawer.classList.remove('on');
      scrim.classList.remove('on');
      state.openEntryId = null;
    }
    // 对话页右边的读信栏（mail.js）：离开这个对话就关掉
    if (!(r.name === 'chat' && r.arg && r.arg === state.route?.id)) globalThis.mpClose?.();
    if (r.name === 'day') {
      const date = r.arg || today();
      if (state.route?.name !== 'day') {
        view.innerHTML = '';
        fadeView();
      }
      return await renderDay(date);
    }
    if (r.name === 'home') await renderHome();
    else if (r.name === 'month') await renderMonth(r.arg || ymOf(today()));
    else if (r.name === 'todos') await renderTodos();
    else if (r.name === 'lessons') await renderLessons();
    else if (r.name === 'focus') location.hash = '#/'; // 主线页 12/15 撤了
    else if (r.name === 'projects') await (r.arg ? renderProject(r.arg) : renderProjects());
    else if (r.name === 'data') await (r.arg ? renderDataSite(r.arg) : renderData());
    else if (r.name === 'site') await (r.arg ? renderHub(r.arg) : (location.hash = '#/overview'));
    else if (r.name === 'pano') await (r.arg ? renderSitePanorama(r.arg) : (location.hash = '#/overview'));
    else if (r.name === 'overview') await renderOverviewBoard();
    else if (r.name === 'audit') await renderAudit();
    else if (r.name === 'works') await (r.arg ? renderWorksSite(r.arg, { showFailed: r.q.get('status') === 'failed' }) : renderWorks());
    else if (r.name === 'orders') await renderOrders({ project: r.arg || '' });
    else if (r.name === 'users') await renderUsers({ site: r.arg || '', q: r.q });
    else if (r.name === 'mail') await renderMail(r.arg, r.q);
    else if (r.name === 'links') await renderLinks(r.arg, r.q);
    else if (r.name === 'traffic') {
      const src = r.q.get('src');
      if (TV_SRCS.some(([k]) => k === src)) {
        tvSetSrc(src);
        history.replaceState(null, '', '#/traffic');
      }
      await (r.arg ? renderTrafficSite(r.arg) : renderTraffic());
    } else if (r.name === 'gsc') await (r.arg ? renderGscSite(r.arg, r.q) : (location.hash = '#/traffic?src=gsc'));
    else if (r.name === 'bing') await (r.arg ? renderBingSite(r.arg, r.q) : (location.hash = '#/traffic?src=bing'));
    else if (r.name === 'ga4') await (r.arg ? renderGa4Site(r.arg, r.q) : (location.hash = '#/traffic?src=ga4'));
    else if (r.name === 'sop') await renderSopHistory();
    else if (r.name === 'styles') renderStyles();
    else if (r.name === 'archive') await renderArchive(r.q);
    else if (r.name === 'review') await renderReview(r.arg);
    else if (r.name === 'chat') await (r.arg ? renderChat(r.arg) : renderChatList());
    else if (r.name === 'settings') await renderSettings(r.q);
    else if (r.name === 'connect') await renderConnect(r.q);
    else {
      location.hash = '#/';
      return;
    }
    if (switched) fadeView();
  } catch (e) {
    view.innerHTML = `<div class="err-box">加载失败：${esc(e.message)}</div>`;
  }
}

let refreshTimer;
function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    const r = state.route;
    if (!r) return;
    try {
      if (r.name === 'home') await paintHome(); // 只刷新输入框下面的部分，正在写的字不动
      else refreshSide().catch(() => {});
      if (r.name === 'day') await Promise.all([loadDayBody(r.date), renderMini(r.date), renderOverview()]);
      else if (r.name === 'month') await renderMonth(r.ym);
      else if (r.name === 'todos') await renderTodos();
      else if (r.name === 'lessons') await renderLessons();
      else if (r.name === 'projects') await (r.arg ? renderProject(r.arg, { refresh: true }) : renderProjects({ refresh: true }));
      else if (r.name === 'audit') auOnEvent(); // 任务卡关了、建了，格子上的标记跟着变
      else if (r.name === 'sop') await renderSopHistory();
      else if (r.name === 'archive') await renderArchive(new URLSearchParams(r.params)); // 抽屉开着时地址是那一条，不能从地址读筛选
      if (state.openEntryId && document.activeElement?.closest?.('#drawer') == null) await openEntry(state.openEntryId);
    } catch {}
  }, 180);
}

// 正常时不显示连接状态，断开了才提醒
function setOnline(ok) {
  const el = $('#sys');
  el.hidden = ok;
  el.textContent = ok ? '' : '和本机服务断开了，正在重连';
}
function onLiveStatus(ok) {
  setOnline(ok);
  if (!ok) state.wasOff = true;
  else if (state.wasOff) {
    state.wasOff = false;
    refreshSoon();
  }
}
function onLiveMessage(raw) {
  const { type } = JSON.parse(raw);
  if (type === 'change') refreshSoon();
  if (type === 'state') renderOverview().catch(() => {});
  if (type === 'review' && state.route?.name === 'review') renderReview(state.route.id);
  if (type === 'chat') onChatEvent();
  if (type === 'mail') mlOnEvent().catch(() => {});
  if (type === 'backlinks') blOnEvent().catch(() => {});
  if (type === 'audit') auOnEvent();
  if (type === 'connect') cnOnEvent();
}
function connectDirect() {
  const source = new EventSource('/api/stream');
  source.onopen = () => onLiveStatus(true);
  source.onerror = () => onLiveStatus(false);
  source.onmessage = (m) => onLiveMessage(m.data);
}
// 窗口之间共用一条连接，见 events-worker.js；不支持或共用连接从没连上时才自己连
function connectLive() {
  if (!window.SharedWorker) return connectDirect();
  const { port } = new SharedWorker('/events-worker.js');
  port.onmessage = ({ data }) => {
    if ('message' in data) onLiveMessage(data.message);
    else if (data.online || data.ever) onLiveStatus(data.online);
    else {
      port.close();
      connectDirect();
    }
  };
}
window.addEventListener('hashchange', navigate);
if (EMBED) {
  // 后面几个脚本（各页）这时还没读进来，等它们都在了再画
  addEventListener('DOMContentLoaded', () => {
    hubEmbedInit();
    navigate();
  });
} else {
  connectLive();
  // 第一次打开（还没设置、也没记过东西）：先去设置页填称呼、选 AI
  refreshSide().catch(() => {}).finally(() => {
    if (state.overview?.setup && !state.overview.setup.done && parseRoute().name === 'home') location.hash = '#/settings?welcome=1';
    else navigate();
    globalThis.guideAuto?.(); // 示例里第一次打开：一步一步带着看（guide.js）
  });
  loadChats();
  // 能“添加到桌面 / 主屏幕”：注册一个只管“服务没开时显示怎么启动”的 service worker（public/sw.js）
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
