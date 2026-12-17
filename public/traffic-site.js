/* 流量 · 单个站点的看板：照 Plausible 的站点页做。
   上面一条：站点切换、在线人数、筛选、时间段（快捷键和 Plausible 一样：D 今天、E 昨天、W 7 天、T 30 天、M 本月、Y 今年、L 12 个月、A 全部、C 自定义、X 对比，← → 翻）。
   下面：六个数（点一个，图就画哪个）、走势图（点一天钻进那天）、来源 / 页面 / 地区 / 设备四块排行（点一行就按它筛选，“详情”看全部）。
   数据来自 /api/traffic/dash 和 /api/traffic/breakdown（见 src/traffic.mjs），状态都在地址栏里，刷新、前进后退都还在。
   和 app.js 共用全局的 esc、api、state、view 等。来源名、页面路径是访客浏览器上报的，一律 esc()。 */
'use strict';

const TS_METRICS = [
  { k: 'visitors', label: '访客', tip: '这段时间去重后的人数' },
  { k: 'visits', label: '访问次数', tip: '同一个人隔 30 分钟以上再来，算新的一次' },
  { k: 'pageviews', label: '浏览量', tip: '一共看了多少个页面，刷新也算' },
  { k: 'views_per_visit', label: '每次访问页数', tip: '每次访问平均看几页' },
  { k: 'bounce_rate', label: '跳出率', pct: true, lowerBetter: true, tip: '只看了一页就走的访问占多少' },
  { k: 'visit_duration', label: '平均停留', dur: true, tip: '每次访问平均待多久' },
];

const TS_PERIODS = [
  [{ id: 'day', label: '今天', key: 'D' }, { id: 'yesterday', label: '昨天', key: 'E' }],
  [{ id: '7d', label: '最近 7 天', key: 'W' }, { id: '30d', label: '最近 30 天', key: 'T' }],
  [{ id: 'month', label: '本月', key: 'M' }, { id: 'last_month', label: '上个月' }],
  [{ id: 'year', label: '今年', key: 'Y' }, { id: '12mo', label: '最近 12 个月', key: 'L' }],
  [{ id: 'all', label: '全部时间', key: 'A' }, { id: 'custom', label: '自定义…', key: 'C' }],
];
const TS_KEYS = { d: 'day', e: 'yesterday', w: '7d', t: '30d', m: 'month', y: 'year', l: '12mo', a: 'all', c: 'custom' };
const TS_INTERVALS = { hour: '小时', date: '天', month: '月' };

const TS_UTM = [['utm_medium', 'UTM 媒介'], ['utm_source', 'UTM 来源'], ['utm_campaign', 'UTM 活动'], ['utm_content', 'UTM 内容'], ['utm_term', 'UTM 关键词']];
const TS_FILTER_GROUPS = [
  { id: 'page', label: '页面', props: [['page', '页面'], ['entry_page', '落地页'], ['exit_page', '退出页']] },
  { id: 'source', label: '来源', props: [['source', '来源'], ['referrer', '引荐网址']] },
  { id: 'location', label: '地区', props: [['country', '国家/地区'], ['region', '省/州'], ['city', '城市']] },
  { id: 'device', label: '屏幕', props: [['device', '屏幕']] },
  { id: 'browser', label: '浏览器', props: [['browser', '浏览器']] },
  { id: 'os', label: '系统', props: [['os', '系统']] },
  { id: 'utm', label: 'UTM 标签', props: TS_UTM },
  { id: 'goal', label: '转化与事件', props: [['goal', '转化目标'], ['event', '事件']] },
];
const TS_PROP = Object.fromEntries(TS_FILTER_GROUPS.flatMap((g) => g.props.map(([k, label]) => [k, { label, group: g.id }])));

const TS_PANELS = [
  { id: 'sources', color: 'src', tabs: [{ id: 'all', label: '全部', prop: 'source', title: '来源', col: '来源' }, { id: 'utm', label: 'UTM', utm: true }] },
  { id: 'pages', color: 'page', tabs: [{ id: 'page', label: '热门页面', prop: 'page', title: '热门页面', col: '页面' }, { id: 'entry_page', label: '落地页', prop: 'entry_page', title: '落地页', col: '页面' }, { id: 'exit_page', label: '退出页', prop: 'exit_page', title: '退出页', col: '页面' }] },
  { id: 'locations', color: 'loc', tabs: [{ id: 'map', label: '地图', prop: 'country', title: '地区', map: true }, { id: 'country', label: '国家', prop: 'country', title: '国家和地区', col: '国家/地区' }, { id: 'region', label: '省/州', prop: 'region', title: '省/州', col: '省/州' }, { id: 'city', label: '城市', prop: 'city', title: '城市', col: '城市' }] },
  { id: 'devices', color: 'dev', pct: true, tabs: [{ id: 'browser', label: '浏览器', prop: 'browser', title: '浏览器', col: '浏览器' }, { id: 'os', label: '系统', prop: 'os', title: '系统', col: '系统' }, { id: 'device', label: '屏幕', prop: 'device', title: '屏幕尺寸', col: '屏幕' }] },
  { id: 'goals', color: 'goal', full: true, tabs: [{ id: 'goal', label: '转化目标', prop: 'goal', title: '转化与事件', col: '目标' }, { id: 'event', label: '全部事件', prop: 'event', title: '转化与事件', col: '事件' }] },
];
// 详情里每种排行的列；pct 是占全部访客的比例
const TS_COLS = {
  base: [['visitors', '访客'], ['bounce_rate', '跳出率', 'pct'], ['visit_duration', '平均停留', 'dur']],
  page: [['visitors', '访客'], ['pageviews', '浏览量'], ['bounce_rate', '跳出率', 'pct'], ['time_on_page', '页面停留', 'dur']],
  entry_page: [['visitors', '访客'], ['visits', '进入次数'], ['bounce_rate', '跳出率', 'pct'], ['visit_duration', '平均停留', 'dur']],
  exit_page: [['visitors', '访客'], ['visits', '退出次数']],
  device: [['visitors', '访客'], ['share', '占比', 'share'], ['bounce_rate', '跳出率', 'pct'], ['visit_duration', '平均停留', 'dur']],
  goal: [['visitors', '访客'], ['events', '触发次数'], ['conversion_rate', '转化率', 'pct1']],
  event: [['visitors', '访客'], ['events', '触发次数'], ['share', '占访客', 'share']],
};
const tsCols = (prop) => TS_COLS[prop] || (['browser', 'os', 'device'].includes(prop) ? TS_COLS.device : TS_COLS.base);
const TS_SCREEN = { Desktop: '电脑', Laptop: '笔记本', Mobile: '手机', Tablet: '平板', '(not set)': '未知' };
const TS_NOTE = '流量来自 Plausible，按站点在 Plausible 里设的时区（北京时间）分天。时间段的算法和 Plausible 一样：“最近 7 天”含今天，今天还没过完，图上虚线那段是进行中；箭头是和紧挨着的上一段比，跳出率比的是差几个百分点。来源名和页面路径是访客浏览器上报的，可能有刷量的假数据。';

const TS = { site: null, p: null, data: null, seq: 0, pseq: {}, panels: {}, live: null, liveTimer: null, sites: null, world: null, modal: null };

// ---------- 格式 ----------
const tsTrim = (v, d = 1) => Number(v.toFixed(d)).toString();
function tsNum(v) {
  if (v === null || v === undefined) return '–';
  if (v >= 1e6) return `${tsTrim(v / 1e6)}M`;
  if (v >= 1000) return `${tsTrim(v / 1000)}k`;
  return Number.isInteger(v) ? String(v) : tsTrim(v, 2);
}
function tsDur(v) {
  if (v === null || v === undefined) return '–';
  const s = Math.round(v);
  if (s < 60) return `${s}秒`;
  if (s < 3600) return `${Math.floor(s / 60)}分${String(s % 60).padStart(2, '0')}秒`;
  return `${Math.floor(s / 3600)}时${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}分`;
}
const tsFmt = (m, v) => (v === null || v === undefined ? '–' : m.pct ? `${Math.round(v)}%` : m.dur ? tsDur(v) : tsNum(v));
const tsExact = (m, v) => (v === null || v === undefined ? '' : m.pct ? `${v}%` : m.dur ? tsDur(v) : Number(v).toLocaleString('en-US'));
// 访客、访问次数、浏览量是人数，“隐藏人数”打开时盖住（app.js 的 tvN）；每次访问页数、跳出率、停留不是人数
const tsIsCnt = (m) => ['visitors', 'visits', 'pageviews'].includes(m.k);
const tsCnt = (m, html) => (tsIsCnt(m) ? tvN(html) : html);
const tsTitle = (m, v) => (tsIsCnt(m) ? tvTitle(tsExact(m, v)) : ` title="${esc(tsExact(m, v))}"`);
const tsMD = (d) => `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`;
const tsWk = (d) => `周${'日一二三四五六'[new Date(`${d}T00:00:00Z`).getUTCDay()]}`;
const tsDay = (d, td) => (d.slice(0, 4) === (td || '').slice(0, 4) ? tsMD(d) : `${d.slice(0, 4)}年${tsMD(d)}`);
const tsRange = (a, b, td) => (a === b ? tsDay(a, td) : `${tsDay(a, td)} – ${tsDay(b, td)}`);
const tsShiftMonth = (d, n) => {
  const [y, m] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
};
const tsAddDay = (d, n) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const tsToday = () => TS.data?.today || today();
let tsRegionNames;
const tsCountry = (code) => {
  try {
    tsRegionNames ??= new Intl.DisplayNames(['zh-CN'], { type: 'region' });
    return /^[A-Z]{2}$/.test(code) ? tsRegionNames.of(code) || code : code;
  } catch {
    return code;
  }
};
const tsFlag = (code) => (/^[A-Z]{2}$/.test(code || '') ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '');
/** 筛选值在页面上怎么显示：国家给中文名，屏幕给中文 */
const tsValueLabel = (prop, v) => (prop === 'country' ? tsCountry(v) : prop === 'device' ? TS_SCREEN[v] || v : v);

// ---------- 地址栏里的状态 ----------
function tsParseF(raw) {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((f) => Array.isArray(f) && ['is', 'is_not'].includes(f[0]) && TS_PROP[f[1]] && Array.isArray(f[2]) && f[2].length) : [];
  } catch {
    return [];
  }
}
function tsParams() {
  const q = parseRoute().q;
  return {
    period: q.get('period') || '7d', date: q.get('date') || '', from: q.get('from') || '', to: q.get('to') || '',
    f: tsParseF(q.get('f')), cmp: q.get('cmp') === '1', interval: q.get('interval') || '',
  };
}
function tsHash(site, p) {
  const q = new URLSearchParams();
  if (p.period && p.period !== '7d') q.set('period', p.period);
  if (p.date) q.set('date', p.date);
  if (p.period === 'custom') {
    q.set('from', p.from);
    q.set('to', p.to);
  }
  if (p.f?.length) q.set('f', JSON.stringify(p.f));
  if (p.cmp) q.set('cmp', '1');
  if (p.interval) q.set('interval', p.interval);
  const s = q.toString();
  return `${tvHref(site)}${s ? `?${s}` : ''}`;
}
const tsGo = (patch) => {
  location.hash = tsHash(TS.site, { ...TS.p, ...patch });
};
function tsQuery(p, extra = {}) {
  const q = new URLSearchParams({ site: TS.site, period: p.period });
  if (p.date) q.set('date', p.date);
  if (p.period === 'custom') {
    q.set('from', p.from);
    q.set('to', p.to);
  }
  if (p.f.length) q.set('f', JSON.stringify(p.f));
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null && v !== false && v !== '') q.set(k, v === true ? '1' : String(v));
  return q.toString();
}
const tsOnSite = (site) => state.route?.name === 'traffic' && state.route.arg === site && $('.ts')?.dataset.site === site;
const tsStore = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const tsSave = (key, v) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {}
};

// ---------- 时间段 ----------
function tsPeriodLabel(p, td) {
  if (p.period === 'day') {
    const d = p.date || td;
    return d === td ? '今天' : d === tsAddDay(td, -1) ? '昨天' : `${tsDay(d, td)} ${tsWk(d)}`;
  }
  if (p.period === 'month') {
    const d = p.date || td;
    return d.slice(0, 7) === td.slice(0, 7) ? '本月' : `${d.slice(0, 4)}年${Number(d.slice(5, 7))}月`;
  }
  if (p.period === 'year') {
    const d = p.date || td;
    return d.slice(0, 4) === td.slice(0, 4) ? '今年' : `${d.slice(0, 4)}年`;
  }
  if (p.period === 'custom') return p.from && p.to ? tsRange(p.from, p.to, td) : '自定义';
  return { '7d': '最近 7 天', '30d': '最近 30 天', '12mo': '最近 12 个月', all: '全部时间' }[p.period] || '最近 7 天';
}
/** ‹ › 翻到上一天 / 上个月 / 去年；翻不了的时间段返回 null */
function tsStep(p, dir, td) {
  const d = p.date || td;
  let next;
  if (p.period === 'day') next = tsAddDay(d, dir);
  else if (p.period === 'month') next = tsShiftMonth(d, dir);
  else if (p.period === 'year') next = `${Number(d.slice(0, 4)) + dir}-01-01`;
  else return null;
  if (next > td) return dir > 0 ? false : null;
  return next;
}
function tsSetPeriod(id) {
  const td = tsToday();
  if (id === 'custom') return tsCustom();
  if (id === 'compare') return TS.p.period === 'all' ? null : tsGo({ cmp: !TS.p.cmp });
  const patch = { date: '', from: '', to: '', interval: '' };
  if (id === 'yesterday') Object.assign(patch, { period: 'day', date: tsAddDay(td, -1) });
  else if (id === 'last_month') Object.assign(patch, { period: 'month', date: tsShiftMonth(td, -1) });
  else patch.period = id;
  if (patch.period === 'all') patch.cmp = false;
  tsGo(patch);
}

// ---------- 页面骨架 ----------
const TS_ICONS = {
  down: '<svg class="ts-dn" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>',
  search: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>',
  dl: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5v8M4.8 7.5 8 10.7l3.2-3.2M3 13.5h10"/></svg>',
  ext: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5v4H2.5V4h4"/></svg>',
  expand: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></svg>',
  x: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>',
};

function tsShell(site) {
  const panels = TS_PANELS.map((pn) => `<section class="ts-card ts-panel${pn.full ? ' full' : ''}" data-panel="${pn.id}">
      <div class="ts-ph"><h3>&nbsp;</h3><nav class="ts-tabs"></nav></div>
      <div class="ts-pb"><div class="ts-wait">正在读取…</div></div>
      <div class="ts-pf"></div>
    </section>`).join('');
  // 左上角的 jr-agent 标志，像 Plausible 左上角的标志一样点了回到全部站点
  return `<div class="ts" data-site="${esc(site)}">
    <a class="ts-home" href="#/traffic?src=plausible" title="回到全部站点，换一个站看">
      <svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3.5v17M15 3.5v17M3.5 9h17M3.5 15h17"/><rect x="10.6" y="10.6" width="2.8" height="2.8" rx=".7"/></svg>
      <span><b>jr-agent</b><small>${chev(-1)}全部站点</small></span>
    </a>
    <header class="ts-top">
      <div class="ts-who">
        <div class="ts-dd">
          <button class="ts-site" data-menu-btn="sites" aria-haspopup="true">${tvIcon(site)}<b>${esc(site)}</b>${TS_ICONS.down}</button>
          <div class="ts-menu ts-sites" data-menu="sites" hidden></div>
        </div>
        <span class="ts-live" title="最近 5 分钟在站上的人数，每分钟更新" hidden><i></i><span></span></span>
      </div>
      <div class="ts-ctrl">
        <div class="ts-chips"></div>
        ${tvHideBtn()}
        <a class="ts-btn" href="#/site/${encodeURIComponent(site)}" title="这个站的全景、订单、数据、流量、搜索、作品收成一页">总表</a>
        <div class="ts-dd">
          <button class="ts-btn ts-fbtn" data-menu-btn="filter" aria-haspopup="true">${TS_ICONS.search}筛选</button>
          <div class="ts-menu" data-menu="filter" hidden>${TS_FILTER_GROUPS.map((g) => `<button data-ts-fgroup="${g.id}">${g.label}</button>`).join('')}</div>
        </div>
        <div class="ts-nav"></div>
        <div class="ts-dd">
          <button class="ts-btn ts-pbtn" data-menu-btn="period" aria-haspopup="true"><span></span>${TS_ICONS.down}</button>
          <div class="ts-menu ts-pmenu" data-menu="period" hidden></div>
        </div>
        <span class="ts-vs" hidden>对比 <b>上一段</b></span>
      </div>
    </header>
    <section class="ts-card ts-main">
      <div class="ts-stats"><div class="ts-wait">正在读取…</div></div>
      <div class="ts-cbar">
        <span class="ts-cnote"></span>
        <button class="ts-ibtn" data-ts-csv title="下载这张图的数据（CSV）" aria-label="下载 CSV">${TS_ICONS.dl}</button>
        <div class="ts-dd"><button class="ts-ibtn ts-ivbtn" data-menu-btn="interval" aria-haspopup="true"><span></span>${TS_ICONS.down}</button><div class="ts-menu ts-ivmenu" data-menu="interval" hidden></div></div>
      </div>
      <div class="ts-chart"></div>
    </section>
    <div class="ts-grid">${panels}</div>
    <p class="pj-note ts-foot"></p>
  </div>`;
}

// ---------- 上面一条 ----------
function tsHeader() {
  const root = $('.ts');
  if (!root) return;
  const p = TS.p;
  const td = tsToday();
  $('.ts-pbtn span', root).textContent = tsPeriodLabel(p, td);
  const prev = tsStep(p, -1, td);
  const next = tsStep(p, 1, td);
  $('.ts-nav', root).innerHTML = prev === null && next === null ? '' : `
    <button class="ts-arrow" data-ts-step="-1"${prev ? '' : ' disabled'} title="往前（←）" aria-label="往前">${chev(-1)}</button>
    <button class="ts-arrow" data-ts-step="1"${next ? '' : ' disabled'} title="往后（→）" aria-label="往后">${chev(1)}</button>`;
  $('.ts-vs', root).hidden = !p.cmp || p.period === 'all';
  const items = TS_PERIODS.map((grp) => grp.map((it) => {
    const on = it.id === p.period || (it.id === 'yesterday' && p.period === 'day' && p.date === tsAddDay(td, -1));
    const cur = on && !(it.id === 'day' && p.date && p.date !== td) && !(it.id === 'month' && p.date && p.date.slice(0, 7) !== td.slice(0, 7)) && !(it.id === 'year' && p.date && p.date.slice(0, 4) !== td.slice(0, 4));
    return `<button data-ts-period="${it.id}"${cur ? ' class="on"' : ''}>${it.label}${it.key ? `<kbd>${it.key}</kbd>` : ''}</button>`;
  }).join('')).join('<hr>');
  $('.ts-pmenu', root).innerHTML = `${items}<hr><button data-ts-period="compare"${p.period === 'all' ? ' disabled' : ''}>${p.cmp ? '取消对比' : '和上一段对比'}<kbd>X</kbd></button>`;
  $('.ts-chips', root).innerHTML = p.f.map(([op, prop, vals]) => {
    const text = `${TS_PROP[prop].label} ${op === 'is' ? '是' : '不是'} ${vals.map((v) => tsValueLabel(prop, v)).join(' 或 ')}`;
    return `<span class="ts-chip"><button data-ts-fgroup="${TS_PROP[prop].group}" title="${esc(text)}">${esc(text)}</button><button class="ts-chip-x" data-ts-unfilter="${prop}" title="去掉这个筛选" aria-label="去掉这个筛选">${TS_ICONS.x}</button></span>`;
  }).join('') + (p.f.length > 1 ? '<button class="text-btn ts-clear" data-ts-unfilter="*">全部清除</button>' : '');
}

async function tsSitesMenu() {
  const menu = $('.ts-sites');
  if (!menu) return;
  if (!TS.sites) {
    menu.innerHTML = '<div class="ts-mnote">正在读取…</div>';
    try {
      TS.sites = (await api('/api/traffic/list')).sites.map((s) => s.domain);
    } catch (e) {
      menu.innerHTML = `<div class="ts-mnote">读不到：${esc(e.message)}</div>`;
      return;
    }
  }
  const keep = { ...TS.p, f: [], interval: '' };
  menu.innerHTML = `<a href="#/traffic?src=plausible" class="ts-all">${chev(-1)}全部站点</a><hr>${TS.sites.map((s) => `<a href="${esc(tsHash(s, keep))}"${s === TS.site ? ' class="on"' : ''}>${tvIcon(s)}<span>${esc(s)}</span></a>`).join('')}`;
  tvIconBind(menu);
}

async function tsLiveTick() {
  const site = TS.site;
  if (!tsOnSite(site)) return tsLiveStop();
  if (document.visibilityState !== 'visible') return;
  try {
    const r = await api(`/api/traffic/realtime?site=${encodeURIComponent(site)}`);
    const el = $('.ts-live');
    if (!tsOnSite(site) || !el) return;
    el.hidden = false;
    el.classList.toggle('zero', !r.visitors);
    $('span', el).innerHTML = `${tvN(r.visitors)} 人在线`;
  } catch {}
}
function tsLiveStop() {
  clearInterval(TS.liveTimer);
  TS.liveTimer = null;
}
function tsLiveStart() {
  tsLiveStop();
  tsLiveTick();
  TS.liveTimer = setInterval(tsLiveTick, 60_000);
}

// ---------- 六个数 ----------
function tsMetric() {
  const k = tsStore('jot.tsMetric', 'visitors');
  const m = TS_METRICS.find((x) => x.k === k) || TS_METRICS[0];
  return TS.data && TS.data.aggregate[m.k] === null ? TS_METRICS[0] : m;
}
function tsChg(m, ch) {
  if (ch === null || ch === undefined) return '';
  if (ch === 0) return '<span class="ts-ch">〜 0%</span>';
  const good = m.lowerBetter ? ch < 0 : ch > 0;
  return `<span class="ts-ch ${good ? 'good' : 'bad'}" title="${m.pct ? `差 ${Math.abs(ch)} 个百分点` : `比上一段${ch > 0 ? '多' : '少'} ${Math.abs(ch)}%`}">${ch > 0 ? '↑' : '↓'} ${Math.abs(ch)}%</span>`;
}
function tsStats() {
  const d = TS.data;
  const sel = tsMetric().k;
  const td = d.today;
  const evFilter = TS.p.f.some((f) => f[1] === 'goal' || f[1] === 'event');
  $('.ts-stats').innerHTML = TS_METRICS.map((m) => {
    const v = d.aggregate[m.k];
    const off = v === null && (m.k === 'views_per_visit' || (evFilter && m.k !== 'visitors'));
    const offTip = evFilter ? '按转化目标或事件筛选时，Plausible 只按访客和事件次数统计' : '按页面筛选时，Plausible 算不了这一项';
    const pv = d.prev_aggregate?.[m.k];
    const cmp = d.compare && d.prev;
    return `<button class="ts-stat${m.k === sel ? ' on' : ''}" data-ts-metric="${m.k}"${off ? ` disabled title="${offTip}"` : ` title="${esc(m.tip)}"`}>
      <span class="ts-sl">${m.label}</span>
      <span class="ts-sv"><b${tsTitle(m, v)}>${tsCnt(m, tsFmt(m, v))}</b>${cmp ? '' : tsChg(m, d.change?.[m.k])}</span>
      ${cmp ? `<span class="ts-sd">${esc(tsRange(d.from, d.to, td))}</span>
        <span class="ts-sv prev"><b${tsTitle(m, pv)}>${tsCnt(m, tsFmt(m, pv))}</b></span>
        <span class="ts-sd">${esc(tsRange(d.prev.from, d.prev.to, td))}</span>` : ''}
    </button>`;
  }).join('');
}

// ---------- 走势图 ----------
function tsNiceStep(raw, dur) {
  if (dur) return [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].find((s) => s >= raw) || Math.ceil(raw / 3600) * 3600;
  if (raw <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= raw);
}
function tsTickLabel(m, v) {
  if (m.pct) return `${tsTrim(v)}%`;
  if (m.dur) return v >= 3600 ? `${tsTrim(v / 3600)}时` : v >= 60 ? `${tsTrim(v / 60)}分` : `${v}秒`;
  return tsNum(v);
}
function tsXLabel(t, iv, i, td) {
  if (iv === 'hour') return `${Number(t.slice(11, 13))}时`;
  if (iv === 'month') return t.slice(5, 7) === '01' || i === 0 ? `${t.slice(0, 4)}年${Number(t.slice(5, 7))}月` : `${Number(t.slice(5, 7))}月`;
  return t.slice(0, 4) !== td.slice(0, 4) && i === 0 ? `${t.slice(0, 4)}/${Number(t.slice(5, 7))}/${Number(t.slice(8, 10))}` : `${Number(t.slice(5, 7))}/${Number(t.slice(8, 10))}`;
}
function tsTLabel(t, iv, td) {
  if (iv === 'hour') return `${tsDay(t.slice(0, 10), td)} ${t.slice(11, 16)}`;
  if (iv === 'month') return `${t.slice(0, 4)}年${Number(t.slice(5, 7))}月`;
  return `${tsDay(t, td)} ${tsWk(t)}`;
}

function tsChart() {
  const d = TS.data;
  const box = $('.ts-chart');
  if (!d || !box) return;
  const m = tsMetric();
  const iv = d.interval;
  const W = Math.max(200, Math.floor(box.clientWidth));
  const H = W < 560 ? 210 : 280;
  const L = 46;
  const R = 14;
  const T = 12;
  const B = 28;
  const cur = d.series.map((r) => (r.future ? null : r[m.k]));
  const prev = d.prev_series ? d.prev_series.map((r) => r[m.k]) : null;
  const n = Math.max(cur.length, prev?.length || 0);
  const vals = [...cur, ...(prev || [])].filter((v) => v !== null && v !== undefined);
  const hi = Math.max(m.pct ? 10 : m.dur ? 30 : 1, ...vals);
  const step = tsNiceStep(hi / 5, m.dur);
  const top = Math.min(m.pct ? 100 : Infinity, Math.ceil(hi / step) * step) || step;
  const x = (i) => L + (n <= 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (n - 1));
  const y = (v) => T + (1 - Math.min(v, top) / top) * (H - T - B);
  const ok = (v) => v !== null && v !== undefined;
  // 完整的格子连实线；最后一格还没过完，从前一格用虚线连过去
  const solidEnd = d.partial > 0 ? d.partial - 1 : d.partial === 0 ? -1 : cur.length - 1;
  const line = (arr, end) => {
    let s = '';
    let pen = false;
    arr.forEach((v, i) => {
      if (i > end || !ok(v)) {
        pen = false;
        return;
      }
      s += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
      pen = true;
    });
    return s;
  };
  const area = (arr, end) => {
    const idx = arr.map((v, i) => i).filter((i) => i <= end && ok(arr[i]));
    if (idx.length < 2) return '';
    return `M${x(idx[0]).toFixed(1)} ${y(0).toFixed(1)}${idx.map((i) => `L${x(i).toFixed(1)} ${y(arr[i]).toFixed(1)}`).join('')}L${x(idx.at(-1)).toFixed(1)} ${y(0).toFixed(1)}Z`;
  };
  const solid = line(cur, solidEnd);
  const p = d.partial;
  const dash = p > 0 && ok(cur[p]) && ok(cur[p - 1]) ? `M${x(p - 1).toFixed(1)} ${y(cur[p - 1]).toFixed(1)}L${x(p).toFixed(1)} ${y(cur[p]).toFixed(1)}` : '';
  const ticks = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
  const grid = ticks.map((v) => `<path class="g" d="M${L} ${y(v).toFixed(1)}H${W - R}"/><text class="yl${tsIsCnt(m) ? ' cnt' : ''}" x="${L - 8}" y="${(y(v) + 4).toFixed(1)}">${esc(tsTickLabel(m, v))}</text>`).join('');
  const maxLabels = Math.max(2, Math.floor((W - L - R) / (iv === 'month' ? 70 : 62)));
  const every = Math.max(1, Math.ceil(n / maxLabels));
  const xl = d.series.map((r, i) => (i % every === 0 || (i === n - 1 && (n - 1) % every > every / 2) ? `<text class="xl" x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="${i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle'}">${esc(tsXLabel(r.t, iv, i, d.today))}</text>` : '')).join('');
  const dot = n === 1 && ok(cur[0]) ? `<circle class="c1" cx="${x(0)}" cy="${y(cur[0])}" r="3.5"/>` : '';
  box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${m.label}的走势`)}">
      <defs><linearGradient id="tsGrad" x1="0" x2="0" y1="0" y2="1"><stop offset="0" class="s0"/><stop offset="1" class="s1"/></linearGradient></defs>
      ${grid}
      ${prev ? `<path class="pa" d="${area(prev, prev.length - 1)}"/><path class="pl" d="${line(prev, prev.length - 1)}"/>` : ''}
      <path class="a" d="${area(cur, solidEnd)}"/>
      <path class="l" d="${solid}"/>${dash ? `<path class="l dash" d="${dash}"/>` : ''}${dot}
      ${xl}
      <g class="hv" hidden><path class="hl" d=""/><circle class="hc" r="4"/><circle class="hp" r="3.5"/></g>
      <rect class="hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}"/>
    </svg><div class="ts-tt" hidden></div>`;
  const svg = $('svg', box);
  const hv = $('.hv', svg);
  const tt = $('.ts-tt', box);
  const at = (ev) => {
    const r = svg.getBoundingClientRect();
    const mx = ev.clientX - r.left;
    return n <= 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((mx - L) / (W - L - R)) * (n - 1))));
  };
  const show = (i) => {
    const row = d.series[i];
    const v = cur[i];
    const pv = prev?.[i];
    if (!row || (!ok(v) && !ok(pv))) {
      hv.hidden = true;
      tt.hidden = true;
      return;
    }
    hv.hidden = false;
    $('.hl', hv).setAttribute('d', `M${x(i).toFixed(1)} ${T}V${H - B}`);
    const hc = $('.hc', hv);
    hc.style.display = ok(v) ? '' : 'none';
    if (ok(v)) {
      hc.setAttribute('cx', x(i).toFixed(1));
      hc.setAttribute('cy', y(v).toFixed(1));
    }
    const hp = $('.hp', hv);
    hp.style.display = ok(pv) ? '' : 'none';
    if (ok(pv)) {
      hp.setAttribute('cx', x(i).toFixed(1));
      hp.setAttribute('cy', y(pv).toFixed(1));
    }
    let chg = '';
    if (prev && ok(v) && ok(pv)) {
      const c = m.pct ? Math.round(v - pv) : pv ? Math.round(((v - pv) / pv) * 100) : v > 0 ? 100 : 0;
      chg = tsChg(m, c);
    }
    const prow = d.prev_series?.[i];
    const partial = i === d.partial;
    tt.innerHTML = `<div class="tt-h">${esc(m.label)}${chg}</div>
      ${ok(v) ? `<div class="tt-r"><i class="cur"></i><span>${esc(tsTLabel(row.t, iv, d.today))}${partial ? '（还没过完）' : ''}</span><b>${tsCnt(m, esc(tsExact(m, v)))}</b></div>` : ''}
      ${prow && ok(pv) ? `<div class="tt-r"><i class="prev"></i><span>${esc(tsTLabel(prow.t, iv, d.today))}</span><b>${tsCnt(m, esc(tsExact(m, pv)))}</b></div>` : ''}
      ${iv !== 'hour' && ok(v) ? `<div class="tt-f">点一下看这${iv === 'month' ? '个月' : '一天'}</div>` : ''}`;
    tt.hidden = false;
    const bw = box.clientWidth;
    const tw = tt.offsetWidth;
    const left = x(i) + 14 + tw > bw ? x(i) - 14 - tw : x(i) + 14;
    tt.style.left = `${Math.max(0, left)}px`;
    tt.style.top = `${Math.max(0, Math.min(H - tt.offsetHeight, (ok(v) ? y(v) : y(pv)) - tt.offsetHeight / 2))}px`;
  };
  const hit = $('.hit', svg);
  hit.addEventListener('mousemove', (ev) => show(at(ev)));
  hit.addEventListener('mouseleave', () => {
    hv.hidden = true;
    tt.hidden = true;
  });
  hit.addEventListener('click', (ev) => {
    const row = d.series[at(ev)];
    if (!row || row.future || iv === 'hour') return;
    if (iv === 'month') tsGo({ period: 'month', date: row.t > d.today ? d.today : row.t, from: '', to: '', interval: '' });
    else tsGo({ period: 'day', date: row.t, from: '', to: '', interval: '' });
  });
  hit.classList.toggle('drill', iv !== 'hour');
  // 图下面的小字和按小时/天/月
  const note = $('.ts-cnote');
  if (note) note.textContent = d.partial >= 0 ? `虚线那段${iv === 'hour' ? '是这个小时' : iv === 'month' ? '是这个月' : '是今天'}，还没过完` : '';
  const ivb = $('.ts-ivbtn span');
  if (ivb) ivb.textContent = TS_INTERVALS[iv] || '天';
  const ivm = $('.ts-ivmenu');
  if (ivm) ivm.innerHTML = d.intervals.map((k) => `<button data-ts-interval="${k}"${k === iv ? ' class="on"' : ''}>按${TS_INTERVALS[k]}</button>`).join('');
  $('.ts-ivbtn')?.toggleAttribute('disabled', d.intervals.length < 2);
}

function tsCsv() {
  const d = TS.data;
  if (!d) return;
  const cell = (v) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const rows = [['时间', '访客', '访问次数', '浏览量', '每次访问页数', '跳出率(%)', '平均停留(秒)'], ...d.series.filter((r) => !r.future).map((r) => [r.t, r.visitors, r.visits, r.pageviews, r.views_per_visit, r.bounce_rate, r.visit_duration])];
  const blob = new Blob([`﻿${rows.map((r) => r.map(cell).join(',')).join('\n')}\n`], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${d.site}_${d.from}_${d.to}${d.filters.length ? '_筛选后' : ''}.csv`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- 四块排行 ----------
function tsTabOf(pn) {
  const saved = tsStore('jot.tsTabs', {})[pn.id];
  if (pn.id === 'sources' && TS_UTM.some(([k]) => k === saved)) return saved;
  return pn.tabs.some((t) => t.id === saved && !t.utm) ? saved : pn.tabs[0].id;
}
/** 这一块现在看的是什么：{ prop, title, col, map } */
function tsPanelView(pn) {
  const tab = tsTabOf(pn);
  if (pn.id === 'sources') {
    const utm = TS_UTM.find(([k]) => k === tab);
    if (utm) return { tab, prop: utm[0], title: utm[1], col: utm[1] };
    const src = TS.p.f.find((f) => f[1] === 'source');
    // 按某个来源筛选时，“全部”换成这个来源下面具体的引荐网址，和 Plausible 一样
    if (src && src[0] === 'is' && src[2].length === 1) return { tab, prop: 'referrer', title: '引荐网址', col: '引荐网址', drill: src[2][0] };
    return { tab, prop: 'source', title: '来源', col: '来源' };
  }
  const t = pn.tabs.find((x) => x.id === tab);
  return { tab, prop: t.prop, title: t.title, col: t.col, map: t.map };
}

function tsPanelHead(pn) {
  const el = $(`.ts-panel[data-panel="${pn.id}"]`);
  if (!el) return;
  const v = tsPanelView(pn);
  $('h3', el).textContent = v.title;
  $('.ts-tabs', el).innerHTML = pn.tabs.map((t) => {
    if (t.utm) {
      const utm = TS_UTM.find(([k]) => k === v.tab);
      return `<div class="ts-dd"><button data-menu-btn="utm"${utm ? ' class="on"' : ''}>${utm ? esc(utm[1]) : 'UTM'}${TS_ICONS.down}</button><div class="ts-menu ts-utm" data-menu="utm" hidden>${TS_UTM.map(([k, label]) => `<button data-ts-tab="${pn.id}:${k}"${k === v.tab ? ' class="on"' : ''}>${label}</button>`).join('')}</div></div>`;
    }
    return `<button data-ts-tab="${pn.id}:${t.id}"${t.id === v.tab ? ' class="on"' : ''}>${t.label}</button>`;
  }).join('');
}

function tsRowLabel(prop, r) {
  if (prop === 'country') return `<span class="ts-flag" aria-hidden="true">${tsFlag(r.code)}</span>${esc(r.name)}`;
  if (prop === 'device') return esc(TS_SCREEN[r.name] || r.name);
  if (prop === 'source' || prop === 'referrer') return `<img class="ts-fav" src="/api/traffic/source-icon?name=${encodeURIComponent(r.value || r.name)}" alt="" loading="lazy" decoding="async">${esc(r.name)}`;
  return esc(r.name);
}
// 页面行链到站点上的这页；引荐网址是域名（或域名加路径）的链到那个网址，别的（android-app:// 之类）不链
const TS_REF_URL = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[^\s"'<>]*)?$/i;
const tsPageLink = (prop, r) => {
  const href = ['page', 'entry_page', 'exit_page'].includes(prop) && r.value?.startsWith('/') ? `https://${TS.site}${r.value}` : prop === 'referrer' && TS_REF_URL.test(r.value || '') ? `https://${r.value}` : '';
  return href ? `<a class="ts-ext" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="在新标签页打开" aria-label="打开链接">${TS_ICONS.ext}</a>` : '';
};
const tsBindFav = (root) => root.querySelectorAll('img.ts-fav').forEach((img) => {
  const drop = () => img.remove();
  img.addEventListener('error', drop);
  if (img.complete && !img.naturalWidth) drop();
});
const tsTotal = () => TS.data?.aggregate?.visitors || null;
const tsShare = (r, total) => (total ? `${tsTrim(Math.min(100, (r.visitors / total) * 100))}` : '–');

function tsRows(rows, prop, { color, pct }) {
  const max = Math.max(1, ...rows.map((r) => r.visitors));
  const total = tsTotal() || rows.reduce((a, r) => a + r.visitors, 0);
  const isGoal = prop === 'goal' || prop === 'event';
  return rows.map((r) => {
    const w = Math.max(0.5, (r.visitors / max) * 100).toFixed(1);
    const click = r.value !== null && r.value !== undefined;
    const extra = isGoal
      ? `<span class="ts-rp"${tvTitle(pjNum(r.events ?? 0))}>${tvN(tsNum(r.events ?? 0))}</span><span class="ts-rp">${prop === 'goal' ? (r.conversion_rate === null || r.conversion_rate === undefined ? '–' : `${tsTrim(r.conversion_rate)}%`) : `${tsShare(r, total)}%`}</span>`
      : pct
        ? `<span class="ts-rp">${tsShare(r, total)}</span>`
        : '';
    return `<div class="ts-row${click ? ' click' : ''}"${click ? ` role="button" tabindex="0" data-ts-filter="${prop}" data-val="${esc(r.value)}" title="按“${esc(tsValueLabel(prop, r.value))}”筛选"` : ''}>
      <div class="ts-rn"><i class="ts-bar ${color}" style="width:${w}%"></i><span class="ts-lab">${tsRowLabel(prop, r)}</span>${tsPageLink(prop, r)}</div>
      <span class="ts-rv"${tvTitle(pjNum(r.visitors))}>${tvN(tsNum(r.visitors))}</span>${extra}
    </div>`;
  }).join('');
}

async function tsWorld() {
  TS.world ??= fetch('/world.json').then((r) => (r.ok ? r.json() : Promise.reject(new Error('地图没读到')))).catch((e) => {
    TS.world = null;
    throw e;
  });
  return TS.world;
}
function tsMap(world, rows) {
  const by = new Map(rows.map((r) => [r.code, r]));
  const max = Math.max(1, ...rows.map((r) => r.visitors));
  const paths = world.c.map(([code, dd]) => {
    const r = by.get(code);
    const lv = r ? 0.2 + 0.8 * Math.sqrt(r.visitors / max) : 0;
    return `<path d="${dd}" data-cc="${code}"${r ? ` class="on" style="fill-opacity:${lv.toFixed(3)}"` : ''}/>`;
  }).join('');
  return `<div class="ts-map"><svg viewBox="0 0 ${world.w} ${world.h}" role="img" aria-label="访客分布地图">${paths}</svg><div class="ts-tt ts-mtt" hidden></div></div>`;
}
function tsMapBind(el, rows) {
  const box = $('.ts-map', el);
  if (!box) return;
  const by = new Map(rows.map((r) => [r.code, r]));
  const tt = $('.ts-mtt', box);
  box.addEventListener('mousemove', (ev) => {
    const cc = ev.target.closest?.('path')?.dataset.cc;
    if (!cc) {
      tt.hidden = true;
      return;
    }
    const r = by.get(cc);
    tt.innerHTML = `<div class="tt-r"><span>${tsFlag(cc)} ${esc(r?.name || tsCountry(cc))}</span><b>${r ? `${tvN(pjNum(r.visitors))} 位访客` : '没有访客'}</b></div>`;
    tt.hidden = false;
    const b = box.getBoundingClientRect();
    const left = ev.clientX - b.left + 14;
    tt.style.left = `${Math.min(left, b.width - tt.offsetWidth)}px`;
    tt.style.top = `${Math.max(0, ev.clientY - b.top - tt.offsetHeight - 10)}px`;
  });
  box.addEventListener('mouseleave', () => {
    tt.hidden = true;
  });
  box.addEventListener('click', (ev) => {
    const cc = ev.target.closest?.('path')?.dataset.cc;
    if (cc && by.get(cc)?.value) tsAddFilter('country', by.get(cc).value);
  });
}

function tsPanelPaint(id) {
  const pn = TS_PANELS.find((x) => x.id === id);
  const el = $(`.ts-panel[data-panel="${id}"]`);
  const got = TS.panels[id];
  if (!pn || !el || !got) return;
  const body = $('.ts-pb', el);
  const foot = $('.ts-pf', el);
  body.classList.remove('busy');
  const v = got.view;
  if (got.error) {
    body.innerHTML = `<div class="ts-empty">读不到：${esc(got.error)}</div>`;
    foot.innerHTML = '';
    return;
  }
  const rows = got.rows;
  if (!rows.length) {
    const why = ['region', 'city'].includes(v.prop)
      ? '没有数据。自建的 Plausible 没装城市级的 IP 库时，分不到省和城市。'
      : v.prop.startsWith('utm_')
        ? '这段时间没有带 UTM 参数的访问。'
        : v.prop === 'goal'
          ? '还没有配置转化目标（在 Plausible 的站点设置 → Goals 添加，或切到“全部事件”查看已上报的自定义事件）。'
          : v.prop === 'event'
            ? '这段时间没有收到自定义事件。'
            : '这段时间没有数据。';
    body.innerHTML = `<div class="ts-empty">${why}</div>`;
    foot.innerHTML = '';
    return;
  }
  if (v.map && got.world) {
    body.innerHTML = tsMap(got.world, rows);
    tsMapBind(body, rows);
  } else {
    const head = v.prop === 'goal' || v.prop === 'event'
      ? `<div class="ts-rh"><span>${esc(v.col)}</span><span>访客</span><span>次数</span><span>${v.prop === 'goal' ? '转化率' : '占访客'}</span></div>`
      : `<div class="ts-rh"><span>${esc(v.col)}</span><span>访客</span>${pn.pct ? '<span>%</span>' : ''}</div>`;
    body.innerHTML = head + tsRows(rows.slice(0, 9), v.prop, pn);
    tsBindFav(body);
  }
  foot.innerHTML = got.more || rows.length > 9 || v.map ? `<button class="ts-more" data-ts-details="${id}">${TS_ICONS.expand}详情</button>` : '';
}

async function tsPanel(id, { fresh = false } = {}) {
  const pn = TS_PANELS.find((x) => x.id === id);
  const el = $(`.ts-panel[data-panel="${id}"]`);
  if (!pn || !el) return;
  tsPanelHead(pn);
  const view_ = tsPanelView(pn);
  const seq = (TS.pseq[id] = (TS.pseq[id] || 0) + 1);
  const site = TS.site;
  $('.ts-pb', el).classList.add('busy');
  const limit = view_.map ? 300 : 10;
  let got;
  try {
    const [r, world] = await Promise.all([api(`/api/traffic/breakdown?${tsQuery(TS.p, { property: view_.prop, limit, fresh })}`), view_.map ? tsWorld().catch(() => null) : null]);
    got = { view: view_, rows: r.rows, more: r.more, world };
  } catch (e) {
    got = { view: view_, error: e.message };
  }
  if (seq !== TS.pseq[id] || !tsOnSite(site)) return;
  TS.panels[id] = got;
  tsPanelPaint(id);
}
const tsPanelsAll = (opts) => TS_PANELS.forEach((pn) => tsPanel(pn.id, opts));

// ---------- 筛选 ----------
function tsAddFilter(prop, value, op = 'is') {
  const f = TS.p.f.filter((x) => x[1] !== prop);
  f.push([op, prop, [value]]);
  tsCloseModal();
  tsGo({ f });
}
function tsUnfilter(prop) {
  tsGo({ f: prop === '*' ? [] : TS.p.f.filter((x) => x[1] !== prop) });
}

function tsCloseModal() {
  TS.modal?.el.remove();
  TS.modal = null;
}
function tsModal(cls, html) {
  tsCloseMenus();
  tsCloseModal();
  const el = document.createElement('div');
  el.className = `ts-modal ${cls}`;
  el.innerHTML = `<div class="ts-mbox" role="dialog" aria-modal="true">${html}</div>`;
  document.body.append(el);
  el.addEventListener('mousedown', (ev) => {
    if (ev.target === el) tsCloseModal();
  });
  el.querySelectorAll('[data-ts-close]').forEach((b) => b.addEventListener('click', tsCloseModal));
  TS.modal = { el };
  return el;
}

/** 筛选窗：一组里每个属性一行，“是 / 不是”加上若干个值（多个值是“或”）。值可以从这段时间出现过的里面挑，也可以直接输入 */
function tsFilterModal(groupId) {
  const g = TS_FILTER_GROUPS.find((x) => x.id === groupId);
  if (!g) return;
  const cur = Object.fromEntries(TS.p.f.filter((f) => TS_PROP[f[1]].group === g.id).map((f) => [f[1], { op: f[0], vals: [...f[2]] }]));
  const st = Object.fromEntries(g.props.map(([k]) => [k, cur[k] || { op: 'is', vals: [] }]));
  const el = tsModal('ts-fmodal', `
    <div class="ts-mh"><h2>按${esc(g.label)}筛选</h2><button class="ts-x" data-ts-close aria-label="关闭">${TS_ICONS.x}</button></div>
    ${g.props.map(([k, label]) => `<div class="ts-frow" data-prop="${k}">
      <label>${esc(label)}</label>
      <select aria-label="${esc(label)}的条件"><option value="is">是</option><option value="is_not">不是</option></select>
      <div class="ts-combo"><div class="ts-vals"></div><input type="text" placeholder="挑一个或输入…" autocomplete="off" aria-label="${esc(label)}的值"><ul class="ts-sug" hidden></ul></div>
    </div>`).join('')}
    <div class="ts-mf"><button class="ts-btn ts-apply">应用</button>${Object.keys(cur).length ? '<button class="text-btn ts-drop">去掉这组筛选</button>' : ''}</div>`);
  const sugs = {};
  const paintVals = (k) => {
    const row = $(`.ts-frow[data-prop="${k}"]`, el);
    $('.ts-vals', row).innerHTML = st[k].vals.map((v, i) => `<span class="ts-val">${esc(tsValueLabel(k, v))}<button data-i="${i}" aria-label="去掉">${TS_ICONS.x}</button></span>`).join('');
  };
  const loadSug = async (k) => {
    if (sugs[k]) return sugs[k];
    const p = { ...TS.p, f: TS.p.f.filter((f) => f[1] !== k) };
    sugs[k] = api(`/api/traffic/breakdown?${tsQuery(p, { property: k, limit: 100 })}`).then((r) => r.rows.filter((x) => x.value)).catch(() => []);
    return sugs[k];
  };
  const showSug = async (k) => {
    const row = $(`.ts-frow[data-prop="${k}"]`, el);
    const input = $('input', row);
    const ul = $('.ts-sug', row);
    const q = input.value.trim().toLowerCase();
    const list = (await loadSug(k)).filter((r) => !st[k].vals.includes(r.value) && (!q || r.value.toLowerCase().includes(q) || r.name.toLowerCase().includes(q))).slice(0, 12);
    if (document.activeElement !== input) return;
    ul.innerHTML = list.length ? list.map((r, i) => `<li data-v="${esc(r.value)}"${i === 0 && q ? ' class="hi"' : ''}><span>${k === 'country' ? `${tsFlag(r.code)} ` : ''}${esc(tsValueLabel(k, r.value))}</span><b>${tvN(pjNum(r.visitors))}</b></li>`).join('') : `<li class="none">${q ? '没有对得上的，按回车直接用输入的' : '这段时间没有'}</li>`;
    ul.hidden = false;
  };
  const add = (k, v) => {
    v = String(v || '').trim();
    if (!v || st[k].vals.includes(v) || st[k].vals.length >= 10) return;
    if (/[;\\\u0000-\u001f\u007f]/.test(v) || v.length > 300) return toast('这个值里有分号、反斜杠或控制字符，Plausible 没法按它筛选');
    st[k].vals.push(v);
    paintVals(k);
  };
  g.props.forEach(([k]) => {
    const row = $(`.ts-frow[data-prop="${k}"]`, el);
    const input = $('input', row);
    const ul = $('.ts-sug', row);
    $('select', row).value = st[k].op;
    $('select', row).addEventListener('change', (ev) => {
      st[k].op = ev.target.value;
    });
    paintVals(k);
    input.addEventListener('focus', () => showSug(k));
    input.addEventListener('input', () => showSug(k));
    input.addEventListener('blur', () => setTimeout(() => {
      ul.hidden = true;
    }, 150));
    input.addEventListener('keydown', async (ev) => {
      if (ev.key === 'Enter' && !ev.isComposing) {
        ev.preventDefault();
        const hi = $('li.hi', ul) || (input.value.trim() ? null : $('li[data-v]', ul));
        const typed = input.value.trim();
        if (hi?.dataset.v) add(k, hi.dataset.v);
        else if (typed) {
          // 国家要用两位代码：输入中文名时从出现过的里找
          const hit = k === 'country' ? (await loadSug(k)).find((r) => r.name === typed || r.value === typed.toUpperCase()) : null;
          if (k === 'country' && !hit && !/^[A-Za-z]{2}$/.test(typed)) return toast('国家请从列表里挑，或输入两位代码（比如 US）');
          add(k, hit ? hit.value : k === 'country' ? typed.toUpperCase() : typed);
        }
        input.value = '';
        showSug(k);
      }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        const lis = [...ul.querySelectorAll('li[data-v]')];
        if (!lis.length) return;
        const i = lis.findIndex((li) => li.classList.contains('hi'));
        lis.forEach((li) => li.classList.remove('hi'));
        lis[(i + (ev.key === 'ArrowDown' ? 1 : -1) + lis.length) % lis.length].classList.add('hi');
      }
      if (ev.key === 'Backspace' && !input.value && st[k].vals.length) {
        st[k].vals.pop();
        paintVals(k);
      }
    });
    ul.addEventListener('mousedown', (ev) => {
      const li = ev.target.closest('li[data-v]');
      if (!li) return;
      ev.preventDefault();
      add(k, li.dataset.v);
      input.value = '';
      showSug(k);
    });
    $('.ts-vals', row).addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-i]');
      if (!b) return;
      st[k].vals.splice(Number(b.dataset.i), 1);
      paintVals(k);
    });
  });
  const apply = (drop) => {
    const rest = TS.p.f.filter((f) => TS_PROP[f[1]].group !== g.id);
    const mine = drop ? [] : g.props.filter(([k]) => st[k].vals.length).map(([k]) => [st[k].op, k, st[k].vals]);
    tsCloseModal();
    tsGo({ f: [...rest, ...mine] });
  };
  $('.ts-apply', el).addEventListener('click', () => apply(false));
  $('.ts-drop', el)?.addEventListener('click', () => apply(true));
  $('input', el)?.focus();
}

function tsCustom() {
  const td = tsToday();
  const p = TS.p;
  const from = p.period === 'custom' && p.from ? p.from : TS.data?.from || tsAddDay(td, -6);
  const to = p.period === 'custom' && p.to ? p.to : TS.data?.to || td;
  const el = tsModal('ts-cmodal', `
    <div class="ts-mh"><h2>自定义时间段</h2><button class="ts-x" data-ts-close aria-label="关闭">${TS_ICONS.x}</button></div>
    <div class="ts-crow"><label>从<input type="date" data-k="from" min="2019-01-01" max="${td}" value="${esc(from < '2019-01-01' ? '2019-01-01' : from)}"></label><label>到<input type="date" data-k="to" min="2019-01-01" max="${td}" value="${esc(to)}"></label></div>
    <p class="pj-note">最长三年。只选一天时按小时画。</p>
    <div class="ts-mf"><button class="ts-btn ts-apply">应用</button></div>`);
  $('.ts-apply', el).addEventListener('click', () => {
    const a = $('[data-k="from"]', el).value;
    const b = $('[data-k="to"]', el).value;
    if (!a || !b || a > b) return toast('开始日期要早于结束日期');
    if (b > td) return toast('结束日期不能晚于今天');
    tsCloseModal();
    tsGo({ period: 'custom', from: a, to: b, date: '', interval: '' });
  });
}

/** 详情：这一块的全部排行，可搜、可按列排、一次多读 100 条 */
async function tsDetails(id) {
  const pn = TS_PANELS.find((x) => x.id === id);
  if (!pn) return;
  const v = tsPanelView(pn);
  const prop = v.prop;
  const cols = tsCols(prop);
  const st = { rows: [], page: 0, more: true, sort: null, dir: -1, q: '' };
  const title = v.map ? '国家和地区' : v.title;
  const el = tsModal('ts-dmodal', `
    <div class="ts-mh"><h2>${esc(title)}</h2>
      <label class="tv-search ts-dsearch">${TS_ICONS.search}<input type="search" placeholder="在已读到的里搜索" aria-label="搜索" autocomplete="off"></label>
      <button class="ts-x" data-ts-close aria-label="关闭">${TS_ICONS.x}</button></div>
    <div class="ts-dbody"><div class="ts-wait">正在读取…</div></div>
    <div class="ts-mf"><button class="ts-btn ts-load" hidden>再读 100 条</button><span class="ts-dcount pj-note"></span></div>`);
  const body = $('.ts-dbody', el);
  const total = tsTotal();
  const val = (r, k) => (k === 'share' ? (total ? r.visitors / total : null) : r[k]);
  const fmt = (r, [k, , kind]) => {
    const x = val(r, k);
    if (x === null || x === undefined) return '–';
    if (kind === 'pct') return `${Math.round(x)}%`;
    if (kind === 'pct1') return `${tsTrim(x)}%`;
    if (kind === 'dur') return tsDur(x);
    if (kind === 'share') return `${tsTrim(x * 100)}%`;
    return tvN(pjNum(x));
  };
  const paint = () => {
    const q = st.q.toLowerCase();
    let rows = st.rows.filter((r) => !q || r.name.toLowerCase().includes(q) || String(r.value || '').toLowerCase().includes(q));
    if (st.sort) rows = [...rows].sort((a, b) => ((val(a, st.sort) ?? -Infinity) - (val(b, st.sort) ?? -Infinity)) * st.dir);
    const th = cols.map(([k, label]) => `<th class="num"><button data-sort="${k}"${st.sort === k ? ` class="on ${st.dir > 0 ? 'asc' : 'desc'}"` : ''}>${label}</button></th>`).join('');
    body.innerHTML = rows.length ? `<table class="ts-dt"><thead><tr><th>${esc(v.col || '国家/地区')}</th>${th}</tr></thead><tbody>${rows.map((r) => {
      const click = r.value !== null && r.value !== undefined;
      return `<tr${click ? ` class="click" data-ts-filter="${prop}" data-val="${esc(r.value)}"` : ''}><td><span class="ts-lab">${tsRowLabel(prop, r)}</span>${tsPageLink(prop, r)}</td>${cols.map((c) => `<td class="num">${fmt(r, c)}</td>`).join('')}</tr>`;
    }).join('')}</tbody></table>` : `<div class="ts-empty">${st.rows.length ? '没有对得上的' : '这段时间没有数据'}</div>`;
    tsBindFav(body);
    $('.ts-load', el).hidden = !st.more;
    $('.ts-dcount', el).textContent = st.rows.length ? `已读到 ${st.rows.length} 条${st.more ? '，还有更多' : ''}。点一行就按它筛选。` : '';
  };
  const more = async () => {
    const btn = $('.ts-load', el);
    btn.disabled = true;
    try {
      const r = await api(`/api/traffic/breakdown?${tsQuery(TS.p, { property: prop, limit: 100, page: st.page + 1 })}`);
      if (TS.modal?.el !== el) return;
      st.page += 1;
      st.rows.push(...r.rows);
      st.more = r.more;
    } catch (e) {
      body.innerHTML = `<div class="ts-empty">读不到：${esc(e.message)}</div>`;
      return;
    } finally {
      btn.disabled = false;
    }
    paint();
  };
  $('.ts-load', el).addEventListener('click', more);
  $('input', el).addEventListener('input', (ev) => {
    st.q = ev.target.value.trim();
    paint();
  });
  body.addEventListener('click', (ev) => {
    const s = ev.target.closest('button[data-sort]');
    if (s) {
      st.dir = st.sort === s.dataset.sort ? -st.dir : -1;
      st.sort = s.dataset.sort;
      return paint();
    }
    if (ev.target.closest('a')) return;
    const tr = ev.target.closest('tr[data-ts-filter]');
    if (tr) tsAddFilter(tr.dataset.tsFilter, tr.dataset.val);
  });
  await more();
}

// ---------- 菜单、点击、键盘 ----------
function tsCloseMenus(except) {
  document.querySelectorAll('.ts-menu').forEach((m) => {
    if (m !== except) m.hidden = true;
  });
  document.querySelectorAll('[data-menu-btn][aria-expanded="true"]').forEach((b) => {
    if (b.nextElementSibling !== except) b.setAttribute('aria-expanded', 'false');
  });
}

function tsBind(root) {
  root.addEventListener('click', (ev) => {
    const t = ev.target;
    const mb = t.closest('[data-menu-btn]');
    if (mb) {
      const menu = mb.nextElementSibling;
      const open = menu.hidden;
      tsCloseMenus(menu);
      menu.hidden = !open;
      mb.setAttribute('aria-expanded', String(open));
      if (open && mb.dataset.menuBtn === 'sites') tsSitesMenu();
      return;
    }
    const hit = (sel) => t.closest(sel);
    let b;
    if ((b = hit('[data-ts-period]'))) {
      tsCloseMenus();
      return b.disabled ? null : tsSetPeriod(b.dataset.tsPeriod);
    }
    if ((b = hit('[data-ts-step]'))) {
      const next = tsStep(TS.p, Number(b.dataset.tsStep), tsToday());
      return next ? tsGo({ date: next }) : null;
    }
    if ((b = hit('[data-ts-interval]'))) {
      tsCloseMenus();
      return tsGo({ interval: b.dataset.tsInterval });
    }
    if ((b = hit('[data-ts-metric]'))) {
      if (b.disabled) return;
      tsSave('jot.tsMetric', b.dataset.tsMetric);
      tsStats();
      return tsChart();
    }
    if ((b = hit('[data-ts-fgroup]'))) return tsFilterModal(b.dataset.tsFgroup);
    if ((b = hit('[data-ts-unfilter]'))) return tsUnfilter(b.dataset.tsUnfilter);
    if ((b = hit('[data-ts-tab]'))) {
      tsCloseMenus();
      const [pid, tab] = b.dataset.tsTab.split(':');
      tsSave('jot.tsTabs', { ...tsStore('jot.tsTabs', {}), [pid]: tab });
      return tsPanel(pid);
    }
    if ((b = hit('[data-ts-details]'))) return tsDetails(b.dataset.tsDetails);
    if (hit('[data-ts-csv]')) return tsCsv();
    if (hit('[data-ts-refresh]')) return renderTrafficSite(TS.site, { fresh: true });
    if (hit('a.ts-ext')) return;
    if ((b = hit('.ts-row[data-ts-filter]'))) return tsAddFilter(b.dataset.tsFilter, b.dataset.val);
    if (hit('.ts-menu a')) tsCloseMenus();
  });
  root.addEventListener('keydown', (ev) => {
    const row = ev.target.closest?.('.ts-row[data-ts-filter]');
    if (row && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      tsAddFilter(row.dataset.tsFilter, row.dataset.val);
    }
  });
}

// 点在下拉外面就收起。GSC、Bing、GA4 单站页的下拉包在 .gs-dd 里，也要算“里面”，不然刚打开就被这里关掉
document.addEventListener('click', (ev) => {
  if (!ev.target.closest?.('.ts-dd, .gs-dd')) tsCloseMenus();
});
document.addEventListener('keydown', (ev) => {
  if (!$('.ts') || state.route?.name !== 'traffic' || !state.route.arg) return;
  if (ev.key === 'Escape') {
    if (TS.modal) {
      ev.preventDefault();
      return tsCloseModal();
    }
    return tsCloseMenus();
  }
  if (TS.modal || ev.metaKey || ev.ctrlKey || ev.altKey || ev.isComposing || ev.target.matches?.('input, textarea, select') || state.openEntryId) return;
  const k = ev.key.toLowerCase();
  if (TS_KEYS[k]) {
    ev.preventDefault();
    tsCloseMenus();
    return tsSetPeriod(TS_KEYS[k]);
  }
  if (k === 'x') return tsSetPeriod('compare');
  if (k === 'h') return tvSetHidden(!tvHidden());
  if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
    const next = tsStep(TS.p, ev.key === 'ArrowLeft' ? -1 : 1, tsToday());
    if (next) tsGo({ date: next });
  }
});
window.addEventListener('hashchange', () => tsCloseModal());
let tsResizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(tsResizeTimer);
  tsResizeTimer = setTimeout(() => {
    if ($('.ts') && TS.data) tsChart();
  }, 120);
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && TS.liveTimer && $('.ts')) tsLiveTick();
});

// ---------- 入口 ----------
async function renderTrafficSite(site, { fresh = false } = {}) {
  state.route = { name: 'traffic', arg: site };
  setTab('traffic');
  const p = tsParams();
  const first = $('.ts')?.dataset.site !== site;
  TS.p = p;
  if (first) {
    TS.site = site;
    TS.data = null;
    TS.panels = {};
    tsCloseModal();
    view.innerHTML = tsShell(site);
    tsBind($('.ts'));
    tvIconBind($('.ts'));
    scrollTo({ top: 0 });
    tsLiveStart();
  }
  tsCloseModal();
  tsHeader();
  const seq = ++TS.seq;
  $('.ts-main').classList.add('busy');
  tsPanelsAll({ fresh });
  let d;
  try {
    d = await api(`/api/traffic/dash?${tsQuery(p, { cmp: p.cmp, interval: p.interval, fresh })}`);
  } catch (e) {
    if (seq !== TS.seq || !tsOnSite(site)) return;
    $('.ts-main').classList.remove('busy');
    $('.ts-stats').innerHTML = `<div class="ts-empty">读不到这个站点的流量：${esc(e.message)}</div>`;
    $('.ts-chart').innerHTML = '';
    return;
  }
  if (seq !== TS.seq || !tsOnSite(site)) return;
  TS.data = d;
  $('.ts-main').classList.remove('busy');
  tsHeader();
  tsStats();
  tsChart();
  if (TS.panels.devices) tsPanelPaint('devices'); // 占比要用这段时间的访客总数
  if (TS.panels.goals) tsPanelPaint('goals');
  $('.ts-foot').innerHTML = `${esc(TS_NOTE)} ${esc(dvAge(d.fetched_at))} · <button class="text-btn" data-ts-refresh>重新读取</button>`;
}
