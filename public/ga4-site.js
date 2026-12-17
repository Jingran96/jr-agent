/* GA4：流量页切到 GA4 时的总览（卡片和表格跟 GSC 共用，在 gsc-site.js 的 GS_OV），和单站的“首页”（照 GA4 网页的首页排：
   主卡片切指标看走势、过去 30 分钟、国家地图、来源、页面、城市、事件、设备、新用户与回访用户）。
   数据由 src/ga4.mjs 现查 GA4（只读），缓存 15 分钟，实时 1 分钟。依赖 app.js、traffic-site.js（地图）和 gsc-site.js 里的格式、折线。
   来源、页面标题、城市、事件名是访客浏览器上报的，谁都能伪造：一律 esc() 再上页面。 */
'use strict';

/** 时长：86 → “1 分 26 秒”，和 GA4 一样 */
const gaDur = (v) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return '–';
  const s = Math.round(v);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} 分 ${s % 60} 秒` : `${m} 分`;
  return m % 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${Math.floor(m / 60)} 小时`;
};

// 主卡片上能切的指标，顺序和 GA4 首页一样
const GA_METRICS = [
  { k: 'activeUsers', label: '活跃用户', short: '活跃用户', col: '活跃用户', axis: '活跃用户', unit: '位活跃用户', cnt: true, tip: '这段时间来过、有互动的用户（GA4 去重，不能按天相加）' },
  { k: 'newUsers', label: '新用户', short: '新用户', col: '新用户', axis: '新用户', unit: '位新用户', cnt: true, tip: '第一次来的用户' },
  { k: 'sessions', label: '会话数', short: '会话', col: '会话数', axis: '会话', unit: '次会话', cnt: true, tip: '访问的次数：一个人隔 30 分钟以上再来算新的一次' },
  { k: 'screenPageViews', label: '浏览次数', short: '浏览', col: '浏览次数', axis: '浏览', unit: '次浏览', cnt: true, tip: '打开网页的次数，重复看的也算' },
  { k: 'eventCount', label: '事件数', short: '事件', col: '事件数', axis: '事件', unit: '个事件', cnt: true, tip: '所有事件加起来：浏览、滚动、点击、自定义事件' },
  { k: 'engagement', label: '每次会话的平均互动时长', short: '平均互动时长', col: '平均互动时长', axis: '互动时长', unit: '每次会话', fmt: gaDur, dur: true, tip: '用户互动时长 ÷ 会话数：网页在前台、有焦点的时间' },
];
const GA_M = Object.fromEntries(GA_METRICS.map((m) => [m.k, m]));
// 总览上能勾的：活跃用户、会话、浏览、互动时长（颜色沿用 GSC 那四个）
const GA_OV_METRICS = [GA_M.activeUsers, GA_M.sessions, GA_M.screenPageViews, GA_M.engagement];
const GA_RANGES = [['today', '今天'], ['yesterday', '昨天'], ['7d', '过去 7 天'], ['28d', '过去 28 天'], ['90d', '过去 90 天']];
const GA_RANGE_TEXT = { today: '今天', yesterday: '昨天', '7d': '过去 7 天', '28d': '过去 28 天', '90d': '过去 90 天' };
// 首页下面的表：键、标题、第一列、数的列、悬停说明
const GA_TABLES = [
  ['country', '按国家/地区划分的活跃用户', '国家/地区', '活跃用户', '按访客 IP 判断的国家或地区'],
  ['first_source', '按首次互动来源/媒介划分的活跃用户', '首次用户来源/媒介', '活跃用户', '用户第一次来的时候是从哪儿来的（之后再来也算在第一次的来源上）'],
  ['session_source', '按会话来源/媒介划分的会话数', '会话来源/媒介', '会话数', '每一次访问是从哪儿来的'],
  ['page', '按网页标题划分的浏览次数', '网页标题', '浏览次数', '网页的 <title>，同一个标题的几个网址算在一起'],
  ['city', '按城市划分的活跃用户', '城市', '活跃用户', '按访客 IP 判断的城市，不一定准'],
  ['event', '按事件名称划分的事件数', '事件名称', '事件数', 'page_view、scroll、click 这些，还有站里自己埋的事件'],
];
const GA_DEV = { desktop: '桌面', mobile: '手机', tablet: '平板', 'smart tv': '智能电视' };
// 设备的颜色跟着设备走，不跟排名走
const GA_DEV_C = { desktop: 'gs-clicks', mobile: 'gs-ctr', tablet: 'gs-impressions', 'smart tv': 'gs-position' };
const GA_NR = [
  { k: 'new', col: '新用户', axis: '活跃用户', cnt: true },
  { k: 'returning', col: '回访用户', axis: '活跃用户', cnt: true },
];
const GA_ICON_EXT = '<svg class="gs-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5v3.2c0 .5-.4.8-.8.8H3.3c-.5 0-.8-.3-.8-.8V4.8c0-.4.3-.8.8-.8h3.2"/></svg>';
const GA_ARROW = '<svg class="gs-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8h11M9 3.5 13.5 8 9 12.5"/></svg>';

const gaHref = (site, r) => `#/ga4/${encodeURIComponent(site)}${r ? `?r=${r}` : ''}`;
const gaHour = (h) => `${h}:59`;

// ---------- 流量页切到 GA4：总览（画法在 gsc-site.js，这里只写 GA4 不一样的地方） ----------
GS_OV.ga4 = {
  cls: 'gs-ov ga-ov',
  api: (r, fresh) => `/api/ga4/overview?range=${r}${fresh ? '&fresh=1' : ''}`,
  ranges: [['today', '今天'], ['7d', '7 天'], ['28d', '28 天'], ['90d', '90 天']],
  rangeKey: 'jot.gaRange',
  rangeDef: '7d',
  rangeText: GA_RANGE_TEXT,
  metrics: GA_OV_METRICS,
  metricsKey: 'jot.gaOvMetrics',
  href: gaHref,
  engine: 'GA4',
  topLabel: '主要来源',
  noTop: '这段时间没有会话',
  loading: '正在从 GA4 读取各站点的数据…',
  failed: '读不到 GA4',
  lede: (d, by) => {
    const live = d.sites.filter((s) => !s.fold && !s.error);
    const sum = (k, which = 'now') => live.reduce((a, s) => a + (s[which]?.[k] ?? 0), 0);
    const users = sum('activeUsers');
    const withPrev = live.filter((s) => s.prev);
    const pu = withPrev.reduce((a, s) => a + s.prev.activeUsers, 0);
    const nu = withPrev.reduce((a, s) => a + s.now.activeUsers, 0);
    let when = `${GA_RANGE_TEXT[d.range]}（${esc(d.from === d.to ? gsDay(d.from) : `${gsDay(d.from)} – ${gsDay(d.to)}`)}）`;
    if (d.range === 'today') {
      const us = [...new Set(live.map((s) => s.until).filter((u) => u !== null && u !== undefined))];
      when = us.length === 1 ? `今天 0:00 到 ${gaHour(us[0])}（GA4 处理到这儿，和昨天同一段比）` : '今天到 GA4 处理到的钟点（各站不一样，和昨天同一段比）';
    }
    return `<b>${live.length}</b> 个在运营的站接了 GA4，${when}活跃用户加起来 <b>${tvN(gsInt(users))}</b>${withPrev.length ? `，比上一段 ${dvDelta({ tk: 'v' }, { v: nu }, { v: pu })}` : ''}；会话 <b>${tvN(gsBig(sum('sessions')))}</b>。按${gsShort(by)}排。`;
  },
  empty: (reason) => `<b>还没接上 GA4</b>${esc(reason || '')}`,
  missing: (list) => `站点档案里在运营、GA4 里读不到的 ${list.length} 个站：${list.map((s) => esc(s.site)).join('、')}。没装 GA4 的不用管；装了的，在 GA4 → 管理 → 账号访问权限管理，把只读服务账号加成“查看者”，刷新就有了。`,
  foldLabel: (n) => `暂停的、档案里没登记的 ${n} 个媒体资源`,
  note: (d) => `数据从 GA4 现查（只读），缓存 15 分钟，${esc(gsAge(d.fetched_at))}读的。和 GA4 网页一个口径：时间按各媒体资源自己的时区，“7 天”是昨天往前数 7 天、不含今天，和紧挨着的上一段比；今天的数 GA4 要几个小时才处理完，只算到已经有数的钟点。活跃用户是去重人数，各站相加是粗算。主要来源是会话最多的来源和它占的份额。`,
};
const renderGa4Overview = ({ fresh = false } = {}) => renderSearchOverview('ga4', { fresh });

// ---------- 单站：首页 ----------
const GA = { site: null, r: '7d', data: null, live: null, metric: 'activeUsers', seq: 0, lseq: 0, timer: null, sites: null, more: new Set() };
const gaOn = (site) => state.route?.name === 'ga4' && state.route.arg === site && $('.ga')?.dataset.site === site;

async function renderGa4Site(site, q) {
  state.route = { name: 'ga4', arg: site };
  setTab('traffic');
  let r = q?.get('r') || gsStore('jot.gaSiteRange', '7d');
  if (!GA_RANGES.some(([k]) => k === r)) r = '7d';
  const same = $('.ga')?.dataset.site === site;
  if (!same) {
    const m = gsStore('jot.gaMetric', 'activeUsers');
    GA.metric = GA_M[m] ? m : 'activeUsers';
    GA.data = null;
    GA.live = null;
    GA.more = new Set();
    GA.site = site;
    view.innerHTML = gaShell(site);
    tvIconBind();
    gaBind();
    gaLive();
  }
  if (same && r === GA.r && GA.data) return;
  GA.site = site;
  GA.r = r;
  gsSave('jot.gaSiteRange', r);
  await gaLoad();
}

function gaShell(site) {
  const card = (key, title, tip, cls = '') => `<section class="ga-card ga-tcard${cls}" data-ga-card="${key}">
      <h3 class="ga-ct" title="${esc(tip)}">${title}</h3>
      <div class="ga-cb" data-ga-body="${key}"><div class="gs-wait">正在读取…</div></div>
      <div class="ga-foot">${gaRangeDd()}<a class="ga-go" data-ga-report href="#" target="_blank" rel="noopener noreferrer">在 GA4 看报告${GA_ARROW}</a></div>
    </section>`;
  const t = Object.fromEntries(GA_TABLES.map((x) => [x[0], x]));
  const tcard = (k, cls) => card(k, t[k][1], t[k][4], cls);
  return `<div class="ga" data-site="${esc(site)}">
    <a class="ts-home" href="#/traffic?src=ga4" title="回到全部站点，换一个站看">
      <svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3.5v17M15 3.5v17M3.5 9h17M3.5 15h17"/><rect x="10.6" y="10.6" width="2.8" height="2.8" rx=".7"/></svg>
      <span><b>jr-agent</b><small>${chev(-1)}全部站点</small></span>
    </a>
    <header class="ga-top">
      <div class="ga-prop">
        <div class="ga-crumb"><a href="#/traffic?src=ga4">所有账号</a>${chev(1)}<span data-ga-acc></span></div>
        <div class="gs-dd">
          <button class="gs-prop" data-ga-menu-btn aria-haspopup="true">${tvIcon(site)}<b>${esc(site)}</b>${GS_ICON.down}</button>
          <div class="ts-menu gs-sites" data-ga-menu hidden></div>
        </div>
      </div>
      <span class="gs-pj"></span>
      <div class="ga-acts">${tvHideBtn()}<a class="ga-link" data-ga-open href="https://analytics.google.com/" target="_blank" rel="noopener noreferrer" title="在 GA4 网页里打开这个媒体资源的首页">在 GA4 打开${GA_ICON_EXT}</a><button class="ga-link" data-ga-refresh title="不用缓存，重新从 GA4 读">刷新</button></div>
    </header>
    <h1 class="ga-h">首页</h1>
    <p class="ga-warn" hidden></p>
    <div class="ga-row1">
      <section class="ga-card ga-main">
        <div class="ga-tabsw">
          <button class="ga-arr" data-ga-scroll="-1" aria-label="往左看" hidden>${chev(-1)}</button>
          <div class="ga-tabs" role="tablist" aria-label="图上看哪一项"></div>
          <button class="ga-arr" data-ga-scroll="1" aria-label="往右看" hidden>${chev(1)}</button>
        </div>
        <div class="ga-chart"><div class="gs-wait">正在读取…</div></div>
        <div class="ga-foot">${gaRangeDd()}<a class="ga-go" data-ga-report href="#" target="_blank" rel="noopener noreferrer">查看报告概况${GA_ARROW}</a></div>
      </section>
      <section class="ga-card ga-rt" aria-live="polite">
        <h3 class="ga-ct" title="过去 30 分钟里有互动的用户，每分钟自动刷新">过去 30 分钟的活跃用户数</h3>
        <div class="ga-rtb"><div class="gs-wait">正在读取…</div></div>
        <div class="ga-foot"><span class="ga-rtu"></span><a class="ga-go" data-ga-realtime href="#" target="_blank" rel="noopener noreferrer">查看实时报告${GA_ARROW}</a></div>
      </section>
    </div>
    <h2 class="ga-h2">按维度看</h2>
    <div class="ga-grid">
      ${tcard('country', ' ga-wide')}
      ${tcard('first_source')}
      ${tcard('session_source')}
      ${tcard('page')}
      ${tcard('city')}
      ${tcard('event')}
      ${card('device', '按设备类别划分的活跃用户', '桌面、手机、平板')}
      ${card('newret', '新用户与回访用户', '每天（今天、昨天是每小时）的活跃用户里，第一次来的和以前来过的')}
    </div>
    <details class="kb-foot"><summary>数据说明</summary><p class="ga-note"></p></details>
  </div>`;
}

/** 卡片底下的“过去 7 天 ▾”：换的是整页的时间段（GA4 每张卡能单独换，这里一起换） */
const gaRangeDd = () => `<div class="gs-dd ga-rdd"><button class="ga-rbtn" data-ga-rbtn aria-haspopup="true" title="换时间段（整页一起换）"><span data-ga-rtext>${GA_RANGE_TEXT[GA.r] || '过去 7 天'}</span>${GS_ICON.down}</button><div class="ts-menu ga-rmenu" hidden>${GA_RANGES.map(([k, label]) => `<a href="${gaHref(GA.site || '', k)}" data-ga-r="${k}">${label}</a>`).join('')}</div></div>`;

async function gaLoad(fresh = false) {
  const seq = ++GA.seq;
  const site = GA.site;
  const root = $('.ga');
  root.classList.add('loading');
  root.querySelectorAll('[data-ga-rtext]').forEach((el) => {
    el.textContent = GA_RANGE_TEXT[GA.r];
  });
  root.querySelectorAll('[data-ga-r]').forEach((a) => {
    a.classList.toggle('on', a.dataset.gaR === GA.r);
    a.href = gaHref(site, a.dataset.gaR);
  });
  let d;
  try {
    d = await api(`/api/ga4/site?site=${encodeURIComponent(site)}&range=${GA.r}${fresh ? '&fresh=1' : ''}`);
  } catch (e) {
    if (seq !== GA.seq || !gaOn(site)) return;
    root.classList.remove('loading');
    $('.ga-tabs').innerHTML = '';
    $('.ga-chart').innerHTML = `<div class="gs-wait">读不到：${esc(e.message)}</div>`;
    root.querySelectorAll('[data-ga-body]').forEach((el) => {
      el.innerHTML = '<div class="gs-wait">–</div>';
    });
    return;
  }
  if (seq !== GA.seq || !gaOn(site)) return;
  GA.data = d;
  root.classList.remove('loading');
  gaPaint();
}

function gaPaint() {
  const d = GA.data;
  const root = $('.ga');
  $('[data-ga-acc]', root).textContent = d.account_name || '';
  $('.gs-prop', root).title = `GA4 媒体资源：${d.name}（${d.property}）`;
  $('.gs-pj', root).innerHTML = d.project ? `项目 <a href="#/projects/${encodeURIComponent(d.project)}">${esc(d.project)}</a>` : '';
  $('[data-ga-open]', root).href = d.urls.home;
  root.querySelectorAll('[data-ga-report]').forEach((a) => {
    a.href = d.urls.report;
  });
  $('[data-ga-realtime]', root).href = d.urls.realtime;
  const warn = $('.ga-warn', root);
  warn.hidden = d.range !== 'today';
  if (d.range === 'today') {
    warn.innerHTML = d.until === null
      ? 'GA4 今天还没有处理好的数据（一般要几个小时），过一会儿再看，或者看“昨天”。'
      : `GA4 今天的数还在处理：上面的总数和下面的表只算到 <b>${gaHour(d.until)}</b>，和昨天 0:00–${gaHour(d.until)} 比；图上点线那段还会涨。`;
  }
  $('.ga-note', root).textContent = `数据从 GA4 现查（只读），缓存 15 分钟（过去 30 分钟那张 1 分钟，每分钟自动刷新），${gsAge(d.fetched_at)}读的。时间按这个媒体资源的时区（${d.time_zone}）；“过去 7 天”和 GA4 一样是昨天往前数 7 天、不含今天，和紧挨着的上一段比；今天、昨天按小时。活跃用户、新用户是 GA4 去重的人数，按天加起来会比总数多。每张表显示前 ${d.rows_shown} 行，能展开到 25 行；来源、网页标题、城市、事件名是访客浏览器报上来的，看着不对的别当真。`;
  gaMain();
  gaTables();
  gaDevice();
  gaNewRet();
}

/** 主卡片：上面一排指标（能左右翻），下面是选中那项这一段和上一段的走势 */
function gaMain() {
  const d = GA.data;
  $('.ga-tabs').innerHTML = GA_METRICS.map((m) => {
    const on = m.k === GA.metric;
    const v = d.now[m.k];
    return `<button class="ga-tab${on ? ' on' : ''}" role="tab" aria-selected="${on}" data-ga-m="${m.k}" title="${esc(m.tip)}">
      <span class="ga-tl">${m.label}</span>
      <b${m.cnt ? tvTitle(gsInt(v)) : ''}>${gsN(m, gsTileVal(m, v))}</b>
      ${gaChg(m, v, d.prev?.[m.k])}
    </button>`;
  }).join('');
  gaChart();
  gaArrows();
  $('.ga-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** 和上一段比：GA4 那样 ↑ 26.4%；上一段是 0 的写“新出现”，没得比的不写 */
function gaChg(m, a, b) {
  if (b === null || b === undefined || a === null || a === undefined) return '';
  if (!b && a) return '<span class="dv-d ga-newk">新出现</span>';
  return gsDelta(m, a, b);
}

const gaKey = (d, t) => (d.unit === 'hour' ? gsKeyText('hour', t) : `${gsDay(t)} ${gsWeek(t)}`);
/** 横轴：按天的写“19”，换月的地方下面加“11月”（GA4 的写法）；按小时的沿用 GSC 的 */
function gaXLabels(d, series = d.series) {
  if (d.unit === 'hour') return gsXLabels({ ...d, series });
  const n = series.length;
  const k = n <= 10 ? n : 7;
  const idx = [...new Set(Array.from({ length: k }, (_, i) => Math.round((i * (n - 1)) / Math.max(1, k - 1))))];
  let last = null;
  return idx.map((i) => {
    const t = series[i].t;
    const mo = Number(t.slice(5, 7));
    const text = mo !== last ? `<b>${Number(t.slice(8, 10))}</b><small>${mo}月</small>` : String(Number(t.slice(8, 10)));
    last = mo;
    return `<span style="left:${n === 1 ? 50 : (i / (n - 1)) * 100}%"${i === 0 ? ' class="l"' : i === n - 1 ? ' class="r"' : ''}>${text}</span>`;
  }).join('');
}
const gaSpan = (from, to) => (from === to ? gsDay(from) : `${gsDay(from)} – ${gsDay(to)}`);
/** 今天从 GA4 还在处理的那个钟点起画点线 */
const gaInc = (d) => (d.range === 'today' && d.until !== null ? d.until : -1);

function gaChart() {
  const d = GA.data;
  const m = GA_M[GA.metric];
  gsPlot($('.ga-chart'), {
    series: d.series,
    sel: [m],
    prev: d.cmp_none ? null : d.prev_series,
    inc: gaInc(d),
    key: (p) => gaKey(d, p.t),
    prevKey: (p) => `${gaKey(d, p.t)}（上一段）`,
    xl: gaXLabels(d),
    area: false,
    partial: 'GA4 还在处理，还会涨',
    dashNote: '点线：GA4 还在处理',
    prevNote: `虚线：上一段（${gaSpan(d.prev_from, d.prev_to)}）`,
  });
}

/** 指标多，一排放不下时左右箭头翻 */
function gaArrows() {
  const box = $('.ga-tabs');
  if (!box) return;
  const [l, r] = [$('[data-ga-scroll="-1"]'), $('[data-ga-scroll="1"]')];
  const over = box.scrollWidth > box.clientWidth + 2;
  l.hidden = !over;
  r.hidden = !over;
  l.disabled = box.scrollLeft <= 2;
  r.disabled = box.scrollLeft + box.clientWidth >= box.scrollWidth - 2;
}

// ---------- 下面的表 ----------
function gaRowName(key, r) {
  if (key === 'country') return r.code ? `<span class="ga-flag" aria-hidden="true">${tsFlag(r.code)}</span>${esc(tsCountry(r.code))}` : esc(r.name);
  if (key === 'city') return `${esc(r.name)}${r.code ? `<small>${esc(tsCountry(r.code))}</small>` : ''}`;
  return esc(r.name);
}
const gaRowTitle = (key, r) => (key === 'country' && r.code ? `${tsCountry(r.code)}（${r.name}）` : key === 'city' && r.code ? `${r.name}，${tsCountry(r.code)}` : r.name);

function gaTable(key) {
  const d = GA.data;
  const t = d.tables[key];
  const spec = GA_TABLES.find((x) => x[0] === key);
  const m = { cnt: true };
  const open = GA.more.has(key);
  const rows = t.rows.slice(0, open ? 25 : d.rows_shown);
  const cmp = !d.cmp_none;
  const body = rows.length
    ? rows.map((r) => `<div class="ga-tr">
        <span class="ga-tk" title="${esc(gaRowTitle(key, r))}"><span class="ga-tn">${gaRowName(key, r)}</span><i class="ga-share" style="width:${Math.max(1, r.share * 100).toFixed(1)}%"></i></span>
        <b${tvTitle(gsInt(r.now))}>${tvN(gsInt(r.now))}</b>
        ${cmp ? `<span class="ga-tc">${gaChg(m, r.now, r.prev)}</span>` : ''}
      </div>`).join('')
    : '<div class="ga-none">没有可用数据</div>';
  const more = t.rows.length > d.rows_shown
    ? `<button class="ga-more" data-ga-more="${key}" aria-expanded="${open}">${open ? '收起' : `展开（共 ${gsInt(t.count)} 行${t.count > 25 ? '，最多看前 25 行' : ''}）`}</button>`
    : '';
  return `<div class="ga-th${cmp ? '' : ' nocmp'}"><span>${spec[2]}</span><span>${spec[3]}</span>${cmp ? '<span>比上一段</span>' : ''}</div><div class="ga-rows${cmp ? '' : ' nocmp'}">${body}</div>${more}`;
}

function gaTables() {
  for (const [key] of GA_TABLES) {
    const el = $(`[data-ga-body="${key}"]`);
    if (!el) continue;
    if (key === 'country') {
      el.innerHTML = `<div class="ga-mapw"><div class="ga-map"></div><div class="ga-mt">${gaTable(key)}</div></div>`;
      gaMap();
    } else el.innerHTML = gaTable(key);
  }
}

async function gaMap() {
  const site = GA.site;
  const d = GA.data;
  let world;
  try {
    world = await tsWorld();
  } catch {
    return;
  }
  if (!gaOn(site) || GA.data !== d) return;
  const box = $('.ga-map');
  if (!box) return;
  const rows = d.tables.country.rows.filter((r) => r.code).map((r) => ({ code: r.code, visitors: r.now, name: r.name }));
  box.innerHTML = tsMap(world, rows);
  const map = $('.ts-map', box);
  $('svg', map).setAttribute('aria-label', '活跃用户的国家分布地图，具体的数看右边的表');
  const by = new Map(rows.map((r) => [r.code, r]));
  const tt = $('.ts-mtt', map);
  map.addEventListener('mousemove', (ev) => {
    const cc = ev.target.closest?.('path')?.dataset.cc;
    if (!cc) {
      tt.hidden = true;
      return;
    }
    const r = by.get(cc);
    tt.innerHTML = `<div class="tt-r"><span>${tsFlag(cc)} ${esc(tsCountry(cc))}</span><b>${r ? `${tvN(gsInt(r.visitors))} 位活跃用户` : '没有活跃用户'}</b></div>`;
    tt.hidden = false;
    const b = map.getBoundingClientRect();
    tt.style.left = `${Math.max(0, Math.min(ev.clientX - b.left + 14, b.width - tt.offsetWidth))}px`;
    tt.style.top = `${Math.max(0, ev.clientY - b.top - tt.offsetHeight - 10)}px`;
  });
  map.addEventListener('mouseleave', () => {
    tt.hidden = true;
  });
}

/** 设备：环形图，颜色跟着设备走；旁边写名字、占比、人数，不只靠颜色认 */
function gaDevice() {
  const el = $('[data-ga-body="device"]');
  const list = GA.data.device;
  const total = list.reduce((a, x) => a + x.now, 0);
  if (!total) {
    el.innerHTML = '<div class="ga-none ga-ring0">没有可用数据</div>';
    return;
  }
  const gap = list.length > 1 ? 0.8 : 0;
  let at = 0;
  const segs = list.map((x) => {
    const pct = (x.now / total) * 100;
    const seg = `<circle class="${GA_DEV_C[x.key] || 'ga-other'}" cx="60" cy="60" r="46" pathLength="100" stroke-dasharray="${Math.max(0.01, pct - gap).toFixed(2)} ${(100 - pct + gap).toFixed(2)}" stroke-dashoffset="${(-at).toFixed(2)}"><title>${esc(GA_DEV[x.key] || x.key)} ${pct.toFixed(1)}%</title></circle>`;
    at += pct;
    return seg;
  }).join('');
  el.innerHTML = `<div class="ga-ring">
      <svg viewBox="0 0 120 120" role="img" aria-label="${esc(list.map((x) => `${GA_DEV[x.key] || x.key} ${((x.now / total) * 100).toFixed(1)}%`).join('，'))}"><g transform="rotate(-90 60 60)">${segs}</g></svg>
      <div class="ga-rc"><b>${((list[0].now / total) * 100).toFixed(1)}%</b><span>${esc(GA_DEV[list[0].key] || list[0].key)}</span></div>
    </div>
    <div class="ga-rl">${list.map((x) => `<div class="ga-rli"><i class="gs-sw ${GA_DEV_C[x.key] || 'ga-other'}"></i><span>${esc(GA_DEV[x.key] || x.key)}</span><b>${((x.now / total) * 100).toFixed(1)}%</b><em>${tvN(gsInt(x.now))}</em></div>`).join('')}</div>`;
}

/** 新用户与回访用户：两条线同一把尺子 */
function gaNewRet() {
  const d = GA.data;
  const el = $('[data-ga-body="newret"]');
  const sum = (k) => d.newret.reduce((a, p) => a + (p[k] || 0), 0);
  if (!sum('new') && !sum('returning')) {
    el.innerHTML = '<div class="ga-none">没有可用数据</div>';
    return;
  }
  el.innerHTML = '<div class="ga-nrc"></div><div class="ga-nrl"></div>';
  gsPlot($('.ga-nrc', el), {
    series: d.newret,
    sel: GA_NR,
    shared: true,
    inc: gaInc(d),
    key: (p) => gaKey(d, p.t),
    xl: gaXLabels(d, d.newret),
    partial: 'GA4 还在处理，还会涨',
    dashNote: '点线：还在处理',
  });
  $('.ga-nrl', el).innerHTML = GA_NR.map((m) => `<span><i class="gs-sw gs-${m.k}"></i>${m.col}<b>${tvN(gsInt(sum(m.k)))}</b></span>`).join('') + '<small>按天、按小时去重，加起来比活跃用户总数多</small>';
}

// ---------- 过去 30 分钟 ----------
async function gaLive(fresh = false) {
  const seq = ++GA.lseq;
  const site = GA.site;
  clearTimeout(GA.timer);
  let l;
  try {
    l = await api(`/api/ga4/live?site=${encodeURIComponent(site)}${fresh ? '&fresh=1' : ''}`);
  } catch (e) {
    if (seq !== GA.lseq || !gaOn(site)) return;
    $('.ga-rtb').innerHTML = `<div class="gs-wait">读不到：${esc(e.message)}</div>`;
    GA.timer = setTimeout(() => gaOn(site) && gaLive(), 60_000);
    return;
  }
  if (seq !== GA.lseq || !gaOn(site)) return;
  GA.live = l;
  gaLivePaint();
  // 每分钟自己刷新，离开这一页就停
  GA.timer = setTimeout(() => gaOn(site) && gaLive(), 60_000);
}

function gaLivePaint() {
  const l = GA.live;
  const max = Math.max(1, ...l.minutes);
  const bars = l.minutes.map((v, i) => {
    const ago = 29 - i;
    const tip = `${ago ? `${ago} 分钟前` : '这一分钟'}：${v} 位`;
    return `<i class="${v ? 'on' : ''}" style="--h:${((v / max) * 100).toFixed(1)}%"${tvTitle(tip)}></i>`;
  }).join('');
  const top = l.countries.slice(0, 5);
  $('.ga-rtb').innerHTML = `<b class="ga-rtn"${tvTitle(gsInt(l.total))}>${tvN(gsInt(l.total))}</b>
    <div class="ga-rts">每分钟活跃用户数</div>
    <div class="ga-bars" role="img" aria-label="过去 30 分钟每分钟的活跃用户，最右边是这一分钟">${bars}</div>
    <div class="ga-th"><span>国家/地区</span><span>活跃用户</span></div>
    <div class="ga-rows">${top.length ? top.map((c) => `<div class="ga-tr">
      <span class="ga-tk" title="${esc(c.code ? tsCountry(c.code) : c.name)}"><span class="ga-tn">${c.code ? `<span class="ga-flag" aria-hidden="true">${tsFlag(c.code)}</span>${esc(tsCountry(c.code))}` : esc(c.name)}</span><i class="ga-share" style="width:${Math.max(1, (c.users / Math.max(1, l.total)) * 100).toFixed(1)}%"></i></span>
      <b>${tvN(gsInt(c.users))}</b>
    </div>`).join('') : '<div class="ga-none">这会儿没人</div>'}</div>`;
  $('.ga-rtu').textContent = `${gsAge(l.fetched_at)}更新，每分钟自动刷新`;
}

// ---------- 菜单、点击 ----------
async function gaSitesMenu(menu) {
  if (!GA.sites) {
    menu.innerHTML = '<div class="ts-mnote">正在读取…</div>';
    try {
      GA.sites = (await api('/api/ga4/list')).sites;
    } catch (e) {
      menu.innerHTML = `<div class="ts-mnote">读不到：${esc(e.message)}</div>`;
      return;
    }
  }
  const tag = { paused: '暂停', unlisted: '没登记' };
  menu.innerHTML = GA.sites.map((s) => `<a href="${gaHref(s.site, GA.r)}"${s.site === GA.site ? ' class="on"' : ''} title="${esc(s.name)}">${tvIcon(s.site)}<span>${esc(s.site)}</span>${tag[s.status] ? `<kbd>${tag[s.status]}</kbd>` : ''}</a>`).join('') + '<a href="#/traffic?src=ga4" class="gs-all">全部站点</a>';
  tvIconBind(menu);
}

function gaBind() {
  const root = $('.ga');
  const closeMenus = (except) => root.querySelectorAll('.ts-menu').forEach((m) => {
    if (m !== except) m.hidden = true;
  });
  root.addEventListener('click', (ev) => {
    const t = ev.target;
    const menuBtn = t.closest('[data-ga-menu-btn]');
    if (menuBtn) {
      const menu = $('[data-ga-menu]', root);
      closeMenus(menu);
      menu.hidden = !menu.hidden;
      if (!menu.hidden) gaSitesMenu(menu);
      return;
    }
    const rbtn = t.closest('[data-ga-rbtn]');
    if (rbtn) {
      const menu = rbtn.nextElementSibling;
      closeMenus(menu);
      menu.hidden = !menu.hidden;
      return;
    }
    if (!t.closest('.ts-menu')) closeMenus();
    else if (t.closest('a')) closeMenus();
    const tab = t.closest('[data-ga-m]');
    if (tab) {
      if (tab.dataset.gaM === GA.metric || !GA.data) return;
      GA.metric = tab.dataset.gaM;
      gsSave('jot.gaMetric', GA.metric);
      gaMain();
      $(`[data-ga-m="${GA.metric}"]`)?.focus();
      return;
    }
    const sc = t.closest('[data-ga-scroll]');
    if (sc) {
      const box = $('.ga-tabs');
      box.scrollBy({ left: Number(sc.dataset.gaScroll) * box.clientWidth * 0.6, behavior: 'smooth' });
      return;
    }
    const more = t.closest('[data-ga-more]');
    if (more) {
      const k = more.dataset.gaMore;
      if (GA.more.has(k)) GA.more.delete(k);
      else GA.more.add(k);
      if (k === 'country') $('.ga-mt').innerHTML = gaTable(k);
      else $(`[data-ga-body="${k}"]`).innerHTML = gaTable(k);
      $(`[data-ga-more="${k}"]`)?.focus();
      return;
    }
    if (t.closest('[data-ga-refresh]')) {
      gaLoad(true);
      gaLive(true);
    }
  });
  root.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeMenus();
  });
  $('.ga-tabs', root).addEventListener('scroll', gaArrows, { passive: true });
  if (!GA.resized) {
    GA.resized = true;
    window.addEventListener('resize', () => {
      if (gaOn(GA.site)) gaArrows();
    });
  }
}
