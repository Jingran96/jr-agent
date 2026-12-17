/* Bing 搜索：流量页切到 Bing 时的总览（卡片和表格跟 GSC 共用，在 gsc-site.js 的 GS_OV），和单站的“搜索效果”页（照 Bing Webmaster Tools 做）。
   数据都来自本机归档（src/bing.mjs 读，归档在“接数据”页接上 Bing 后自动同步），不联网。依赖 app.js 和 gsc-site.js 里的格式、折线、弹窗。 */
'use strict';

const BG_METRICS = [
  { k: 'clicks', label: '总点击次数', col: '点击', axis: '点击', cnt: true, tip: '从 Bing 搜索结果点进这个站的次数' },
  { k: 'impressions', label: '总展示次数', col: '展示', axis: '展示', cnt: true, tip: '这个站出现在 Bing 搜索结果里的次数' },
  { k: 'ctr', label: '平均点击率', col: '点击率', axis: '点击率', pct: true, tip: '点击 ÷ 展示' },
];
// 表格的列，顺序和 Bing 一样：展示、点击、点击率、平均排名（排名只有关键词、网页才有）
const BG_COLS = [BG_METRICS[1], BG_METRICS[0], BG_METRICS[2], { k: 'position', col: '平均排名', pos: true }];
const BG_RANGES = [['7d', '7 天'], ['30d', '30 天'], ['3m', '3 个月'], ['6m', '6 个月'], ['12m', '12 个月'], ['18m', '18 个月'], ['24m', '24 个月']];
const BG_RANGE_TEXT = { '7d': '最近 7 天', '30d': '最近 30 天', '3m': '最近 3 个月', '6m': '最近 6 个月', '12m': '最近 12 个月', '18m': '最近 18 个月', '24m': '最近 24 个月', custom: '自定义' };
// 对比弹窗里的选项，和 Bing 一样
const BG_CMPS = [
  ['7d', 'prev', '最近 7 天和上一段比'], ['30d', 'prev', '最近 30 天和上一段比'], ['3m', 'prev', '最近 3 个月和上一段比'],
  ['6m', 'prev', '最近 6 个月和上一段比'], ['12m', 'prev', '最近 1 年和上一段比'],
  ['7d', 'yoy', '最近 7 天和去年同期比'], ['30d', 'yoy', '最近 30 天和去年同期比'], ['3m', 'yoy', '最近 3 个月和去年同期比'],
];
const BG_TABS = [['query', '关键词'], ['page', '网页']];
const BG_VS = { prev: '上一段', yoy: '去年同期', custom: '对比的那段' };
const BG_NOTE = '数据来自 Bing Webmaster Tools 的本机归档，每 6 小时更新一次。上面的总数和走势按天（UTC 的日子，一般到前天或昨天，最近一两天 Bing 还会补）；关键词和网页 Bing 只按周给（周五到周四），表格按整周算，正在过的这一周要等周五才有。点击率 = 点击 ÷ 展示；平均排名是 Bing 的平均展示排名，按展示加权，数字越小越靠前。设备、国家和搜索类型（网页 / Chat）Bing 的接口不给，要看去 Bing 网页。';
const BG_INFO_IC = '<svg class="gs-ic bg-iic" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M8 7.2v4M8 4.9v.1"/></svg>';
const BG_DATE = /^\d{4}-\d{2}-\d{2}$/;

const bgHref = (site, r) => `#/bing/${encodeURIComponent(site)}${r ? `?r=${r}` : ''}`;
const bgBingUrl = (url) => `https://www.bing.com/webmasters/searchperf?siteUrl=${encodeURIComponent(url)}`;
const bgSpan = (from, to) => (from === to ? gsDay(from) : `${gsDay(from)} – ${gsDay(to)}`);
const bgAddDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

// ---------- 流量页切到 Bing：总览（画法在 gsc-site.js，这里只写 Bing 不一样的地方） ----------
GS_OV.bing = {
  cls: 'gs-ov bg-ov',
  api: (r) => `/api/bing/overview?range=${r}`,
  ranges: [['7d', '7 天'], ['30d', '30 天'], ['3m', '3 个月']],
  rangeKey: 'jot.bgRange',
  rangeDef: '7d',
  rangeText: BG_RANGE_TEXT,
  metrics: BG_METRICS,
  metricsKey: 'jot.bgOvMetrics',
  href: bgHref,
  engine: 'Bing 搜索',
  topLabel: '主要关键词',
  noTop: '这几周 Bing 没给关键词',
  empty: (reason) => `<b>还没有 Bing 归档</b>${esc(reason || '')}。在<a href="#/connect?to=bing">接数据</a>页填上 Bing Webmaster Tools 的 API Key，jr-agent 会把数据存到本机，每 6 小时更新一次。`,
  missing: (list) => {
    const waiting = list.filter((s) => s.waiting).map((s) => esc(s.site));
    const missing = list.filter((s) => !s.waiting).map((s) => esc(s.site));
    return [
      waiting.length && `已接入、暂未返回搜索数据：${waiting.join('、')}。`,
      missing.length && `没有 Bing 归档：${missing.join('、')}。在 Bing Webmaster Tools 里添加并验证后，下次同步会读取。`,
    ].filter(Boolean).join(' ');
  },
  note: (d) => `数据来自 Bing Webmaster Tools 的本机归档，每 6 小时更新一次。点击和展示按天（UTC 的日子，一般到前天或昨天）；主要关键词 Bing 只按周给（周五到周四）${d.weeks ? `，这里按 ${esc(bgSpan(d.weeks.from, d.weeks.to))} 这${d.weeks.n > 1 ? ` ${d.weeks.n} ` : '一'}周算，百分比是它占这几周关键词点击的多少` : ''}。Bing 只给到点击率，没有整站的平均排名。`,
};
const renderBingOverview = () => renderSearchOverview('bing');

// ---------- 单站：搜索效果 ----------
const BG = { site: null, p: null, data: null, table: null, tab: 'query', metrics: null, sort: null, dir: null, offset: 0, limit: 10, q: '', seq: 0, tseq: 0, sites: null };

function bgLoadPrefs() {
  const tab = gsStore('jot.bgTab', 'query');
  BG.tab = BG_TABS.some(([k]) => k === tab) ? tab : 'query';
  const ms = String(gsStore('jot.bgMetrics', 'clicks,impressions')).split(',').filter((k) => BG_METRICS.some((m) => m.k === k));
  BG.metrics = new Set(ms.length ? ms : ['clicks', 'impressions']);
  const lim = Number(gsStore('jot.bgLimit', '10'));
  BG.limit = GS_LIMITS.includes(lim) ? lim : 10;
}

/** 链接里的参数：r 时间段（custom 带 from / to），cmp 对比（prev / yoy / custom，custom 带 pf / pt） */
function bgParams(q) {
  let r = q.get('r') || gsStore('jot.bgSiteRange', '3m');
  const from = q.get('from') || '';
  const to = q.get('to') || '';
  if (r === 'custom' && !(BG_DATE.test(from) && BG_DATE.test(to))) r = '3m';
  if (r !== 'custom' && !BG_RANGES.some(([k]) => k === r)) r = '3m';
  let cmp = ['prev', 'yoy', 'custom'].includes(q.get('cmp')) ? q.get('cmp') : '';
  const pf = q.get('pf') || '';
  const pt = q.get('pt') || '';
  if (cmp === 'custom' && !(BG_DATE.test(pf) && BG_DATE.test(pt))) cmp = '';
  return { r, from: r === 'custom' ? from : '', to: r === 'custom' ? to : '', cmp, pf: cmp === 'custom' ? pf : '', pt: cmp === 'custom' ? pt : '' };
}
function bgSetQs(qs, p) {
  if (p.r === 'custom') {
    qs.set('from', p.from);
    qs.set('to', p.to);
  }
  if (p.cmp) qs.set('cmp', p.cmp);
  if (p.cmp === 'custom') {
    qs.set('pf', p.pf);
    qs.set('pt', p.pt);
  }
  return qs;
}
const bgHash = (site, p) => `#/bing/${encodeURIComponent(site)}?${bgSetQs(new URLSearchParams({ r: p.r }), p)}`;
const bgGo = (patch) => {
  location.hash = bgHash(BG.site, { ...BG.p, ...patch });
};
const bgQuery = (extra = {}) => bgSetQs(new URLSearchParams({ site: BG.site, range: BG.p.r, ...extra }), BG.p).toString();
const bgOn = (site) => state.route?.name === 'bing' && state.route.arg === site && $('.bg')?.dataset.site === site;
const bgVs = () => BG_VS[BG.p?.cmp] || '上一段';

function bgShell(site) {
  return `<div class="bg" data-site="${esc(site)}">
    <a class="ts-home" href="#/traffic?src=bing" title="回到全部站点，换一个站看">
      <svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3.5v17M15 3.5v17M3.5 9h17M3.5 15h17"/><rect x="10.6" y="10.6" width="2.8" height="2.8" rx=".7"/></svg>
      <span><b>jr-agent</b><small>${chev(-1)}全部站点</small></span>
    </a>
    <header class="bg-top">
      <h1 class="bg-h">搜索效果</h1>
      <div class="gs-dd">
        <button class="gs-prop" data-bg-menu-btn aria-haspopup="true">${tvIcon(site)}<b>${esc(site)}</b>${GS_ICON.down}</button>
        <div class="ts-menu gs-sites" data-bg-menu hidden></div>
      </div>
      <span class="gs-pj"></span>
      <div class="bg-acts">${tvHideBtn()}<a class="bg-link" data-bg-open href="${esc(bgBingUrl(`https://${site}/`))}" target="_blank" rel="noopener noreferrer" title="在 Bing Webmaster Tools 里打开这个站的搜索效果">在 Bing 打开${GS_ICON.ext}</a><button class="bg-link" data-bg-dl title="把图上每天的数导出成 CSV">下载${GS_ICON.dl}</button></div>
    </header>
    <div class="bg-bar">
      <div class="bg-pills" data-bg-ranges role="group" aria-label="时间段"></div>
      <span class="bg-upd"></span>
    </div>
    <div class="bg-cmpl"></div>
    <section class="bg-perf">
      <div class="bg-tiles" role="group" aria-label="图上画哪些指标"></div>
      <div class="bg-card bg-chartcard"><div class="bg-chart"><div class="gs-wait">正在读取…</div></div><div class="bg-legend"></div></div>
    </section>
    <div class="bg-info"></div>
    <h2 class="bg-h2">按维度看</h2>
    <div class="bg-lbar">
      <div class="bg-pills" role="tablist" aria-label="按什么分">${BG_TABS.map(([k, label]) => `<button role="tab" data-bg-tab="${k}">${label}</button>`).join('')}<span class="bg-na" title="Bing 的接口不给设备和国家，要看去 Bing 网页">设备、国家：Bing 接口不给</span></div>
      <div class="bg-lacts"><label class="gs-tsearch on bg-search">${GS_ICON.rows}<input type="search" data-bg-q placeholder="过滤行：包含…" aria-label="过滤这张表的行" autocomplete="off"></label><button class="bg-link" data-bg-csv title="把这张表全部导出成 CSV">全部下载${GS_ICON.dl}</button></div>
    </div>
    <section class="bg-card bg-tcard"><div class="bg-tbody"><div class="gs-wait">正在读取…</div></div><div class="gs-pg bg-pg"></div></section>
    <p class="pj-note gs-foot">${BG_NOTE}</p>
  </div>`;
}

async function renderBingSite(site, q) {
  state.route = { name: 'bing', arg: site };
  setTab('traffic');
  const p = bgParams(q);
  const same = $('.bg')?.dataset.site === site;
  if (!same) {
    bgLoadPrefs();
    BG.sort = null;
    BG.dir = null;
    BG.q = '';
    BG.data = null;
    BG.table = null;
    view.innerHTML = bgShell(site);
    tvIconBind();
    bgBind();
  }
  const changed = !same || JSON.stringify(p) !== JSON.stringify(BG.p);
  BG.site = site;
  BG.p = p;
  if (p.r !== 'custom') gsSave('jot.bgSiteRange', p.r);
  if (!changed) return;
  BG.offset = 0;
  bgBar();
  await Promise.all([bgLoad(), bgLoadTable()]);
}

/** 药丸形的时间段：7 天到 24 个月、自定义、对比。对比时只亮“对比”，下面一行写清楚比的是哪两段 */
function bgBar() {
  const root = $('.bg');
  if (!root) return;
  const p = BG.p;
  const d = BG.data;
  const on = (yes) => (yes ? ' class="on" aria-pressed="true"' : '');
  const custom = p.r === 'custom' && !p.cmp ? `${gsDay(p.from)} – ${gsDay(p.to)}` : '自定义';
  $('[data-bg-ranges]', root).innerHTML = `${BG_RANGES.map(([k, label]) => `<button data-bg-range="${k}"${on(!p.cmp && p.r === k)}>${label}</button>`).join('')}<button data-bg-custom${on(!p.cmp && p.r === 'custom')}>${esc(custom)}</button><button data-bg-cmp${on(p.cmp)}>对比</button>`;
  let line = '';
  if (p.cmp) {
    const now = d?.cmp === p.cmp ? bgSpan(d.from, d.to) : p.r === 'custom' ? bgSpan(p.from, p.to) : BG_RANGE_TEXT[p.r];
    const prev = d?.cmp === p.cmp ? bgSpan(d.prev_from, d.prev_to) : p.cmp === 'custom' ? bgSpan(p.pf, p.pt) : bgVs();
    line = `<span class="gs-chip"><button data-bg-cmp title="换一个对比">对比 ${esc(now)} 和 ${esc(prev)}（${bgVs()}）</button><button class="gs-chip-x" data-bg-uncmp title="不对比了" aria-label="不对比了">${GS_ICON.x}</button></span>`;
  }
  $('.bg-cmpl', root).innerHTML = line;
}

async function bgLoad() {
  const seq = ++BG.seq;
  const site = BG.site;
  let d;
  try {
    d = await api(`/api/bing/site?${bgQuery()}`);
  } catch (e) {
    if (seq !== BG.seq || !bgOn(site)) return;
    $('.bg-tiles').innerHTML = '';
    $('.bg-legend').innerHTML = '';
    $('.bg-chart').innerHTML = `<div class="gs-wait">读不到：${esc(e.message)}</div>`;
    return;
  }
  if (seq !== BG.seq || !bgOn(site)) return;
  if (!d.available) {
    $('.bg-chart').innerHTML = `<div class="gs-wait">${esc(d.reason || '还没有 Bing 归档')}</div>`;
    return;
  }
  BG.data = d;
  $('.gs-pj').innerHTML = d.project ? `项目 <a href="#/projects/${encodeURIComponent(d.project)}">${esc(d.project)}</a>` : '';
  $('.bg-upd').textContent = d.updated_at ? `上次更新：${gsAge(d.updated_at)}，数据到 ${gsDay(d.to)}` : '';
  $('[data-bg-open]').href = bgBingUrl(d.bing_url);
  bgBar();
  bgTiles();
  bgChart();
  bgInfo();
}

/** 三块指标，和 Bing 一样勾上的填上那项的颜色（渐变），图上就画它 */
function bgTiles() {
  const d = BG.data;
  if (!d) return;
  $('.bg-tiles').innerHTML = BG_METRICS.map((m) => {
    const on = BG.metrics.has(m.k);
    const v = d.now[m.k];
    return `<button class="bg-tile gs-${m.k}${on ? ' on' : ''}" data-bg-m="${m.k}" aria-pressed="${on}" title="${esc(m.tip)}">
      <span class="bg-tl"><i class="gs-cb">${on ? GS_ICON.check : ''}</i>${m.label}</span>
      <b${m.cnt ? tvTitle(gsInt(v)) : ''}>${gsN(m, gsTileVal(m, v))}</b>
      <span class="bg-td">${gsDelta(m, v, d.prev[m.k])}<span>${bgVs()} ${gsN(m, gsTileVal(m, d.prev[m.k]))}</span></span>
    </button>`;
  }).join('');
}

/** 横轴：Bing 那样写“9月6日”，跨年的写全 */
function bgXLabels(series) {
  const n = series.length;
  const k = n <= 10 ? n : 7;
  const idx = [...new Set(Array.from({ length: k }, (_, i) => Math.round((i * (n - 1)) / Math.max(1, k - 1))))];
  const years = series[0].t.slice(0, 4) !== series[n - 1].t.slice(0, 4);
  return idx.map((i) => {
    const t = series[i].t;
    const text = years ? gsDay(t) : `${Number(t.slice(5, 7))}月${Number(t.slice(8, 10))}日`;
    return `<span style="left:${n === 1 ? 50 : (i / (n - 1)) * 100}%"${i === 0 ? ' class="l"' : i === n - 1 ? ' class="r"' : ''}>${text}</span>`;
  }).join('');
}

function bgChart() {
  const d = BG.data;
  const box = $('.bg-chart');
  if (!d || !box) return;
  const sel = BG_METRICS.filter((m) => BG.metrics.has(m.k));
  const vs = bgVs();
  gsPlot(box, {
    series: d.series,
    sel,
    prev: d.prev_series || null,
    key: (p) => gsKeyText('day', p.t),
    prevKey: (p) => `${gsKeyText('day', p.t)}（${vs}）`,
    prevNote: `虚的淡线是${vs}`,
    xl: bgXLabels(d.series),
  });
  const late = d.first_date && d.first_date > d.from ? `<span class="bg-first">Bing 从 ${esc(gsDay(d.first_date))} 才有这个站的数据，之前空着</span>` : '';
  $('.bg-legend').innerHTML = `${sel.map((m) => `<span><i class="bg-lg gs-${m.k}"><b></b></i>${m.col}</span>`).join('')}${late}`;
}

/** 图下面那条说明：表格按哪几周算、设备和国家去哪看 */
function bgInfo() {
  const d = BG.data;
  const box = $('.bg-info');
  if (!box) return;
  const w = BG.table?.weeks ?? d?.weeks ?? null;
  // 选到最新一天的：最后几天在正在过的这一周里，要等周五；往前选的：只是整周和选的日子对不齐
  const tail = !d || !w ? '' : d.to === d.last_date && w.to < d.to ? `，${esc(gsDay(bgAddDay(w.to, 1)))} 以后的要等下一个周五` : w.from !== d.from || w.to !== d.to ? '，和选的日子差几天是因为 Bing 只给整周' : '';
  const span = w
    ? `下面的表按 <b>${esc(bgSpan(w.from, w.to))}</b> 这${w.n > 1 ? ` ${w.n} ` : '一'}周算${tail}`
    : '这段时间还凑不上一整周，下面的表是空的';
  const err = d?.error ? `<p class="bg-err">上次归档这个站出错：${esc(d.error)}</p>` : '';
  box.innerHTML = `${BG_INFO_IC}<div><p><b>关键词</b>和<b>网页</b> Bing 只按周给（周五到周四），${span}。<b>设备</b>、<b>国家</b>和搜索类型 Bing 的接口不给。</p>${err}</div><a href="${esc(bgBingUrl(d?.bing_url || `https://${BG.site}/`))}" target="_blank" rel="noopener noreferrer">去 Bing 看${GS_ICON.ext}</a>`;
}

// ---------- 下面的表 ----------
async function bgLoadTable() {
  const seq = ++BG.tseq;
  const site = BG.site;
  bgTabsPaint();
  const extra = { dim: BG.tab, offset: String(BG.offset), limit: String(BG.limit) };
  if (BG.q) extra.q = BG.q;
  if (BG.sort) {
    extra.sort = BG.sort;
    extra.dir = BG.dir;
  }
  let t;
  try {
    t = await api(`/api/bing/table?${bgQuery(extra)}`);
  } catch (e) {
    if (seq !== BG.tseq || !bgOn(site)) return;
    $('.bg-tbody').innerHTML = `<div class="gs-wait">读不到：${esc(e.message)}</div>`;
    $('.bg-pg').innerHTML = '';
    return;
  }
  if (seq !== BG.tseq || !bgOn(site)) return;
  BG.table = t;
  bgTablePaint();
  bgInfo();
}

function bgTabsPaint() {
  $('.bg')?.querySelectorAll('[data-bg-tab]').forEach((b) => {
    const on = b.dataset.bgTab === BG.tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
}

/** 对比时的“变化”：次数写差多少，点击率写差几个点，排名数字变小是变好 */
function bgDiff(m, a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return '<span class="bg-df">–</span>';
  const d = a - b;
  if (m.pos) return Math.abs(d) < 0.05 ? '<span class="bg-df">0</span>' : `<span class="bg-df ${d < 0 ? 'up' : 'down'}">${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(1)}</span>`;
  if (m.pct) {
    const pts = d * 100;
    return Math.abs(pts) < 0.005 ? '<span class="bg-df">0</span>' : `<span class="bg-df ${pts > 0 ? 'up' : 'down'}">${pts > 0 ? '+' : '−'}${Math.abs(pts).toFixed(2)} 点</span>`;
  }
  return d ? `<span class="bg-df ${d > 0 ? 'up' : 'down'}">${d > 0 ? '+' : '−'}${gsN(m, gsInt(Math.abs(d)))}</span>` : '<span class="bg-df">0</span>';
}

function bgTablePaint() {
  const t = BG.table;
  const body = $('.bg-tbody');
  const pg = $('.bg-pg');
  if (!t || !body) return;
  const cmp = Boolean(BG.p.cmp) && 'prev_weeks' in t;
  const first = t.dim === 'page' ? '网页' : '关键词';
  const btn = (k, label) => {
    const on = t.sort === k;
    return `<button data-bg-sort="${k}" title="按${esc(label)}排">${esc(label)}${on ? `<span class="gs-arr${t.dir === 'asc' ? ' up' : ''}">${GS_ICON.arrow}</span>` : ''}</button>`;
  };
  const cls = (k, extra = '') => `${extra}${t.sort === k ? ' on' : ''}`;
  const vs = bgVs();
  const head = cmp
    ? `<tr><th class="${cls('key', 'gs-k')}" rowspan="2">${btn('key', first)}</th>${BG_COLS.map((m) => `<th class="${cls(m.k, 'gs-n bg-grp')}" colspan="3">${btn(m.k, m.col)}</th>`).join('')}</tr>
       <tr>${BG_COLS.map(() => `<th class="gs-n bg-sub">本期</th><th class="gs-n bg-sub">${vs}</th><th class="gs-n bg-sub">变化</th>`).join('')}</tr>`
    : `<tr><th class="${cls('key', 'gs-k')}">${btn('key', first)}</th>${BG_COLS.map((m) => `<th class="${cls(m.k, 'gs-n')}">${btn(m.k, m.col)}</th>`).join('')}</tr>`;
  const cell = (m, v) => `<td class="gs-n">${gsN(m, gsVal(m, v))}</td>`;
  const rows = t.rows.map((r) => `<tr>${gsKeyCell(t.dim, r, 'day')}${BG_COLS.map((m) => (cmp
    ? `${cell(m, r[m.k])}<td class="gs-n bg-pv">${gsN(m, gsVal(m, r.prev?.[m.k]))}</td><td class="gs-n">${bgDiff(m, r[m.k], r.prev?.[m.k])}</td>`
    : cell(m, r[m.k]))).join('')}</tr>`).join('');
  const why = !t.weeks ? '这段时间还凑不上一整周的数据（Bing 只按周给，正在过的这一周要等周五）' : BG.q ? '没有对得上的行' : `这几周 Bing 没给${first}的数据`;
  body.innerHTML = `<div class="bg-tscroll"><table class="gs-t bg-t${cmp ? ' cmp' : ''}"><thead>${head}</thead>${t.rows.length ? `<tbody>${rows}</tbody>` : ''}</table></div>${t.rows.length ? '' : `<div class="gs-wait">${why}</div>`}`;
  const a = t.total ? t.offset + 1 : 0;
  const b = Math.min(t.total, t.offset + t.rows.length);
  pg.innerHTML = `<label>每页行数：<select data-bg-limit>${GS_LIMITS.map((n) => `<option value="${n}"${n === t.limit ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
    <span>第 ${gsInt(a)}-${gsInt(b)} 行，共 ${gsInt(t.total)} 行</span>
    <button class="gs-pgb" data-bg-pg="-1"${t.offset > 0 ? '' : ' disabled'} aria-label="上一页">${GS_ICON.prev}</button>
    <button class="gs-pgb" data-bg-pg="1"${b < t.total ? '' : ' disabled'} aria-label="下一页">${GS_ICON.next}</button>`;
}

// ---------- 弹窗：自定义时间段、对比 ----------
function bgCustomModal() {
  const p = BG.p;
  const d = BG.data;
  const max = d?.to || today();
  const min = d?.first_date || '';
  const el = gsModal(`<div class="ts-mh"><h2>自定义时间段</h2></div>
    <div class="gs-dates"><label>开始日期<input type="date" name="from" value="${esc(p.from || d?.from || '')}" min="${esc(min)}" max="${esc(max)}"></label><span>–</span><label>结束日期<input type="date" name="to" value="${esc(p.to || d?.to || '')}" min="${esc(min)}" max="${esc(max)}"></label></div>
    <p class="gs-mnote">Bing 从 ${esc(min ? gsDay(min) : '–')} 开始有这个站的数据，最新到 ${esc(d ? gsDay(d.to) : '–')}。本机归档会一直留着。</p>`, (box) => {
    const from = $('[name=from]', box).value;
    const to = $('[name=to]', box).value;
    if (!from || !to || from > to) {
      toast('开始日期要早于结束日期');
      return false;
    }
    bgGo({ r: 'custom', from, to, cmp: '', pf: '', pt: '' });
  });
  el.classList.add('bg-modal');
}

function bgCmpModal() {
  const p = BG.p;
  const d = BG.data;
  const cur = p.cmp === 'custom' ? 'custom' : p.cmp ? `${p.r}:${p.cmp}` : '30d:prev';
  const max = d?.to || today();
  const opt = (v, label) => `<label class="gs-radio"><input type="radio" name="bg-c" value="${v}"${v === cur ? ' checked' : ''}><span>${label}</span></label>`;
  const date = (name, v) => `<input type="date" name="${name}" value="${esc(v || '')}" max="${esc(max)}">`;
  const el = gsModal(`<div class="ts-mh"><h2>对比</h2></div>
    <div class="bg-copts">${BG_CMPS.map(([r, c, label]) => opt(`${r}:${c}`, label)).join('')}${opt('custom', '自定义')}</div>
    <div class="bg-cdates">
      <div class="gs-dates"><label>这一段${date('from', p.from || d?.from)}</label><span>–</span><label>到${date('to', p.to || d?.to)}</label></div>
      <span class="bg-vs">和</span>
      <div class="gs-dates"><label>拿来比的${date('pf', p.pf || d?.prev_from)}</label><span>–</span><label>到${date('pt', p.pt || d?.prev_to)}</label></div>
    </div>`, (box) => {
    const v = box.querySelector('input[name=bg-c]:checked')?.value;
    if (!v) return false;
    if (v !== 'custom') {
      const [r, c] = v.split(':');
      bgGo({ r, from: '', to: '', cmp: c, pf: '', pt: '' });
      return;
    }
    const [from, to, pf, pt] = ['from', 'to', 'pf', 'pt'].map((n) => $(`[name=${n}]`, box).value);
    if (!from || !to || !pf || !pt || from > to || pf > pt) {
      toast('两段都要写开始和结束日期，开始不能晚于结束');
      return false;
    }
    bgGo({ r: 'custom', from, to, cmp: 'custom', pf, pt });
  });
  el.classList.add('bg-modal');
  // 改日期就是选“自定义”
  el.addEventListener('focusin', (ev) => {
    if (ev.target.type === 'date') el.querySelector('input[value=custom]').checked = true;
  });
}

async function bgSitesMenu(menu) {
  if (!BG.sites) {
    menu.innerHTML = '<div class="ts-mnote">正在读取…</div>';
    try {
      BG.sites = (await api('/api/bing/overview?range=7d')).sites.map((s) => s.site);
    } catch (e) {
      menu.innerHTML = `<div class="ts-mnote">读不到：${esc(e.message)}</div>`;
      return;
    }
  }
  menu.innerHTML = BG.sites.map((s) => `<a href="${bgHash(s, BG.p)}"${s === BG.site ? ' class="on"' : ''}>${tvIcon(s)}${esc(s)}</a>`).join('') + '<a href="#/traffic?src=bing" class="gs-all">全部站点</a>';
  tvIconBind(menu);
}

// ---------- 导出 ----------
function bgSaveCsv(name, lines) {
  const cell = (v) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const blob = new Blob([`﻿${lines.map((l) => l.map(cell).join(',')).join('\n')}`], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const bgPct = (v) => (v === null || v === undefined ? '' : `${(v * 100).toFixed(2)}%`);

/** 图上每天的数（对比时带上拿来比的那一段，按第几天对齐） */
function bgDl() {
  const d = BG.data;
  if (!d) return toast('还没读到数据');
  const ps = d.prev_series;
  const head = ['日期', '点击', '展示', '点击率', ...(ps ? [`${bgVs()}日期`, `${bgVs()}点击`, `${bgVs()}展示`, `${bgVs()}点击率`] : [])];
  const lines = [head, ...d.series.map((p, i) => {
    const q = ps?.[i];
    return [p.t, p.clicks, p.impressions, bgPct(p.ctr), ...(ps ? [q?.t, q?.clicks, q?.impressions, bgPct(q?.ctr)] : [])];
  })];
  bgSaveCsv(`bing-${BG.site}-daily-${d.from}_${d.to}.csv`, lines);
  toast(`已导出 ${gsInt(d.series.length)} 天`);
}

async function bgCsv(btn) {
  const site = BG.site;
  const dim = BG.tab;
  btn.disabled = true;
  try {
    const rows = [];
    let total = Infinity;
    let weeks = null;
    for (let offset = 0; offset < total && offset < 50000; offset += 500) {
      const extra = { dim, offset: String(offset), limit: '500' };
      if (BG.q) extra.q = BG.q;
      if (BG.sort) {
        extra.sort = BG.sort;
        extra.dir = BG.dir;
      }
      const t = await api(`/api/bing/table?${bgQuery(extra)}`);
      total = t.total;
      weeks = t.weeks;
      rows.push(...t.rows);
      if (!t.rows.length) break;
    }
    const cmp = Boolean(BG.p.cmp);
    const vs = bgVs();
    const head = [dim === 'page' ? '网页' : '关键词', '展示', '点击', '点击率', '平均排名', ...(cmp ? [`${vs}展示`, `${vs}点击`, `${vs}点击率`, `${vs}平均排名`] : [])];
    const pos = (v) => (v === null || v === undefined ? '' : v.toFixed(2));
    const lines = [head, ...rows.map((r) => [r.key, r.impressions, r.clicks, bgPct(r.ctr), pos(r.position), ...(cmp ? [r.prev?.impressions, r.prev?.clicks, bgPct(r.prev?.ctr), pos(r.prev?.position)] : [])])];
    bgSaveCsv(`bing-${site}-${dim}-${weeks ? `${weeks.from}_${weeks.to}` : BG.p.r}.csv`, lines);
    toast(`已导出 ${gsInt(rows.length)} 行`);
  } catch (e) {
    toast(`导出失败：${e.message}`);
  } finally {
    btn.disabled = false;
  }
}

let bgSearchTimer;
function bgBind() {
  const root = $('.bg');
  root.addEventListener('click', (ev) => {
    const t = ev.target;
    const menuBtn = t.closest('[data-bg-menu-btn]');
    const menu = $('[data-bg-menu]', root);
    if (menuBtn) {
      menu.hidden = !menu.hidden;
      if (!menu.hidden) bgSitesMenu(menu);
      return;
    }
    if (!t.closest('[data-bg-menu]')) menu.hidden = true;
    const range = t.closest('[data-bg-range]');
    if (range) return bgGo({ r: range.dataset.bgRange, from: '', to: '', cmp: '', pf: '', pt: '' });
    if (t.closest('[data-bg-custom]')) return bgCustomModal();
    if (t.closest('[data-bg-cmp]')) return bgCmpModal();
    if (t.closest('[data-bg-uncmp]')) return bgGo({ cmp: '', pf: '', pt: '' });
    const tile = t.closest('[data-bg-m]');
    if (tile) {
      const k = tile.dataset.bgM;
      if (BG.metrics.has(k)) {
        if (BG.metrics.size === 1) return toast('至少留一个指标');
        BG.metrics.delete(k);
      } else BG.metrics.add(k);
      gsSave('jot.bgMetrics', BG_METRICS.filter((m) => BG.metrics.has(m.k)).map((m) => m.k).join(','));
      bgTiles();
      bgChart();
      $(`[data-bg-m="${k}"]`)?.focus();
      return;
    }
    const tab = t.closest('[data-bg-tab]');
    if (tab) {
      if (tab.dataset.bgTab === BG.tab) return;
      BG.tab = tab.dataset.bgTab;
      gsSave('jot.bgTab', BG.tab);
      BG.offset = 0;
      BG.sort = null;
      BG.dir = null;
      BG.q = '';
      const inp = $('[data-bg-q]', root);
      if (inp) inp.value = '';
      $('.bg-tbody').innerHTML = '<div class="gs-wait">正在读取…</div>';
      return bgLoadTable();
    }
    const sort = t.closest('[data-bg-sort]');
    if (sort) {
      const k = sort.dataset.bgSort;
      const cur = BG.table?.sort;
      BG.sort = k;
      BG.dir = cur === k ? (BG.table.dir === 'asc' ? 'desc' : 'asc') : k === 'key' || k === 'position' ? 'asc' : 'desc';
      BG.offset = 0;
      return bgLoadTable();
    }
    const pgb = t.closest('[data-bg-pg]');
    if (pgb) {
      BG.offset = Math.max(0, BG.offset + Number(pgb.dataset.bgPg) * BG.limit);
      return bgLoadTable();
    }
    const csv = t.closest('[data-bg-csv]');
    if (csv) return bgCsv(csv);
    if (t.closest('[data-bg-dl]')) return bgDl();
  });
  root.addEventListener('change', (ev) => {
    const sel = ev.target.closest('[data-bg-limit]');
    if (!sel) return;
    BG.limit = Number(sel.value);
    gsSave('jot.bgLimit', String(BG.limit));
    BG.offset = 0;
    bgLoadTable();
  });
  root.addEventListener('input', (ev) => {
    const inp = ev.target.closest('[data-bg-q]');
    if (!inp) return;
    clearTimeout(bgSearchTimer);
    bgSearchTimer = setTimeout(() => {
      BG.q = inp.value.trim();
      BG.offset = 0;
      bgLoadTable();
    }, 250);
  });
}
