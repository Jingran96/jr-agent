/* 搜索数据（Google Search Console）：流量页切到 GSC 时的总览，和单站的“效果”报告（照 GSC 网页做）。
   数据都来自本机归档（src/gsc.mjs 读，归档在“接数据”页接上 Google 后自动同步），不联网。依赖 app.js 里的 esc、api、tvN 等。 */
'use strict';

const GS_RANGES = [['24h', '24 小时'], ['7d', '7 天'], ['28d', '28 天'], ['3m', '3 个月']];
const GS_MORE = [['6m', '过去 6 个月'], ['12m', '过去 12 个月'], ['16m', '过去 16 个月']];
const GS_ALL_RANGES = [...GS_RANGES, ...GS_MORE].map(([k]) => k);
const GS_RANGE_TEXT = { '24h': '最近 24 小时', '7d': '最近 7 天', '28d': '最近 28 天', '3m': '最近 3 个月', '6m': '最近 6 个月', '12m': '最近 12 个月', '16m': '最近 16 个月', custom: '自定义' };
const GS_METRICS = [
  { k: 'clicks', label: '总点击次数', col: '点击次数', axis: '点击次数', cnt: true },
  { k: 'impressions', label: '总曝光次数', col: '展示', axis: '展示', cnt: true },
  { k: 'ctr', label: '平均点击率', col: '点击率', axis: '点击率', pct: true },
  { k: 'position', label: '平均排名', col: '排名', axis: '排名', pos: true },
];
const GS_TABS = [['query', '查询数', '热门查询'], ['page', '网页', '排名靠前的网页'], ['country', '国家/地区', '国家/地区'], ['device', '设备', '设备'], ['date', '日期', '日期']];
const GS_OPS = { contains: '包含', not_contains: '不包含', eq: '完全匹配' };
const GS_DIM = { query: '查询', page: '网页', country: '国家/地区', device: '设备' };
const GS_LIMITS = [10, 25, 50, 100, 500];
const GS_NOTE = '数据来自 Google Search Console 的本机归档，每小时更新一次，只算网页搜索（不含图片、视频、Discover）。日期是 GSC 的日子（太平洋时间，比北京晚 15 或 16 小时）；最近一两天是 GSC 的新数据，图上虚线那段还会变。24 小时按本机时间显示。点击率 = 点击 ÷ 展示；平均排名按展示加权，数字越小越靠前。按查询词加起来比总数少，是 Google 隐去了少量查询词。';
const GS_ICON = {
  down: '<svg class="gs-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 6.5 3.5 3.5 3.5-3.5"/></svg>',
  plus: '<svg class="gs-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>',
  x: '<svg class="gs-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>',
  dl: '<svg class="gs-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5v8M4.8 7.5 8 10.7l3.2-3.2M3 13.5h10"/></svg>',
  rows: '<svg class="gs-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M4.5 8h7M6.5 12h3"/></svg>',
  ext: '<svg class="gs-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5v4H2.5V4h4"/></svg>',
  check: '<svg class="gs-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>',
  arrow: '<svg class="gs-ic gs-sort" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M4 9l4 4 4-4"/></svg>',
  prev: '<svg class="gs-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5"/></svg>',
  next: '<svg class="gs-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>',
};

const gsStore = (key, fallback) => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};
const gsSave = (key, v) => {
  try {
    localStorage.setItem(key, v);
  } catch {}
};

// ---------- 格式 ----------
const gsInt = (n) => Number(n ?? 0).toLocaleString('en-US');
/** 大数照 GSC 用“万”：10234 → 1.02万，328000 → 32.8万 */
const gsBig = (n) => {
  const v = Number(n ?? 0);
  if (v >= 1e8) return `${Number((v / 1e8).toPrecision(3))}亿`;
  if (v >= 1e4) return `${Number((v / 1e4).toPrecision(3))}万`;
  return gsInt(v);
};
const gsPctStr = (v) => `${(v * 100).toFixed(v >= 0.1 ? 1 : v >= 0.01 ? 1 : 2).replace(/\.?0+$/, '') || '0'}%`;
const gsVal = (m, v) => (v === null || v === undefined ? '–' : m.fmt ? m.fmt(v) : m.pct ? gsPctStr(v) : m.pos ? v.toFixed(1) : gsInt(v));
const gsTileVal = (m, v) => (v === null || v === undefined ? '–' : m.fmt ? m.fmt(v) : m.pct ? gsPctStr(v) : m.pos ? v.toFixed(1) : gsBig(v));
const gsN = (m, html) => (m.cnt ? tvN(html) : html);
/** 和上一段比：次数看百分比，点击率看差几个点，排名看差几名（数字变小是变好） */
function gsDelta(m, a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return '<span class="dv-d">–</span>';
  if (m.pos) {
    const diff = a - b;
    return Math.abs(diff) < 0.05 ? DV_FLAT : dvChg(diff > 0, `${Math.abs(diff).toFixed(1)}（${diff < 0 ? '变好' : '变差'}）`, true);
  }
  if (m.pct) {
    const pts = (a - b) * 100;
    return Math.abs(pts) < 0.005 ? DV_FLAT : dvChg(pts > 0, `${Math.abs(pts).toFixed(Math.abs(pts) < 0.1 ? 2 : 1)} 个点`, m.inv);
  }
  if (a === b) return DV_FLAT;
  if (!b) return dvChg(true, '前一段是 0', m.inv);
  const r = ((a - b) / b) * 100;
  return dvChg(r > 0, `${Math.abs(r) >= 100 ? Math.round(Math.abs(r)) : Math.abs(r).toFixed(1)}%`, m.inv);
}
const gsDay = (d) => `${d.slice(0, 4)}/${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const gsMD = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const gsWeek = (d) => `周${'日一二三四五六'[new Date(`${d}T00:00:00Z`).getUTCDay()]}`;
/** UTC 整点 → 本机时间 { day: 'YYYY-MM-DD', hm: 'HH:00' } */
const gsLocal = (iso) => {
  const d = new Date(iso);
  return { day: toDate(d), hm: `${pad(d.getHours())}:00` };
};
const gsKeyText = (unit, t) => (unit === 'hour' ? (({ day, hm }) => `${gsMD(day)} ${hm}`)(gsLocal(t)) : `${gsDay(t)} ${gsWeek(t)}`);
const gsSpan = (d) => (d.unit === 'hour' ? `${gsKeyText('hour', d.from)} – ${gsKeyText('hour', d.to)}` : d.from === d.to ? gsDay(d.from) : `${gsDay(d.from)} – ${gsDay(d.to)}`);
const gsAge = (iso) => {
  if (!iso) return '';
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return mins < 1 ? '刚刚' : mins < 60 ? `${mins} 分钟前` : `${(mins / 60).toFixed(mins < 600 ? 1 : 0).replace(/\.0$/, '')} 小时前`;
};
const gsHref = (site, r) => `#/gsc/${encodeURIComponent(site)}${r ? `?r=${r}` : ''}`;

// ---------- 流量页切到 GSC / Bing：总览（两家共用一套卡片和表格，不同的地方写在 GS_OV 里，Bing 的在 bing-site.js 里补上） ----------
const GS_SHORT = { clicks: '点击', impressions: '展示', ctr: '点击率', position: '平均排名' };
const GS_UNIT = { clicks: '次点击', impressions: '次展示', ctr: '点击率', position: '平均排名' };
const GS_OV = {
  gsc: {
    cls: 'gs-ov',
    api: (r) => `/api/gsc/overview?range=${r}`,
    ranges: GS_RANGES,
    rangeKey: 'jot.gsRange',
    rangeDef: '7d',
    rangeText: GS_RANGE_TEXT,
    metrics: GS_METRICS,
    metricsKey: 'jot.gsOvMetrics',
    href: (site, r) => gsHref(site, r),
    engine: 'Google 搜索',
    topLabel: '主要查询词',
    noTop: '没有带点击的查询词',
    empty: (reason) => `<b>还没有 GSC 归档</b>${esc(reason || '')}。在<a href="#/connect?to=gsc">接数据</a>页上传 Google 服务账号的 JSON 密钥，jr-agent 会把数据存到本机，第一次往回补 16 个月，要几分钟。`,
    missing: (list) => `GSC 里读不到、没有归档的 ${list.length} 个站：${list.map((s) => esc(s.site)).join('、')}。要在这些站的 Search Console → 设置 → 用户和权限，把服务账号的邮箱加成“受限”用户（邮箱在<a href="#/connect?to=gsc">接数据</a>页能复制），下一次同步就有了。`,
    note: () => GS_NOTE,
  },
};
const gsRange = (cfg = GS_OV.gsc) => {
  const r = gsStore(cfg.rangeKey, cfg.rangeDef);
  return cfg.ranges.some(([k]) => k === r) ? r : cfg.rangeDef;
};

/** 总览上看哪些指标（卡片上的线和数、表格的列），像 GSC 那四块一样勾选。记在本机，至少留一个 */
const gsOvMetrics = (cfg = GS_OV.gsc) => {
  const ks = String(gsStore(cfg.metricsKey, cfg.metrics[0].k)).split(',');
  const sel = cfg.metrics.filter((m) => ks.includes(m.k));
  return sel.length ? sel : [cfg.metrics[0]];
};
/** 卡片和表格上的数：次数过万写“万”，点击率是百分比，排名一位小数 */
const gsOvVal = (m, v) => (v === null || v === undefined ? '–' : m.cnt ? tvN(gsBig(v)) : m.fmt ? m.fmt(v) : m.pct ? gsPctStr(v) : v.toFixed(1));

/**
 * 卡片和表格里的小图：选的每一项一条线；排名倒过来，越靠前越高。只选一项时下面填色。鼠标移上去看那个点的数。
 * axes：选几项以内带刻度（流量总览的卡片给 2，像 GSC：一项左边一条，两项左右各一条，两边格数对齐）；
 * 不带刻度时（表格、数据页，或选了三项以上）各按自己的高低撑开，只看形状。
 * 数据页也用它：pts 是 [{ t, 各项的数 }]，when(p) 给悬停时的日子
 */
const gsShort = (m) => m.short || GS_SHORT[m.k];
function gsSparkScales(pts, sel) {
  const ok = (v) => v !== null && v !== undefined;
  const ss = sel.map((m) => gsTicks(Math.max(0, ...pts.map((p) => p[m.k]).filter(ok)), m, 2));
  const n = Math.max(...ss.map((s) => s.ticks.length - 1));
  // 两边格数不一样时，少的那边按自己的一格往上补，横线才对得上两边的字
  return ss.map((s) => {
    const step = s.ticks[1];
    return { max: step * n, ticks: Array.from({ length: n + 1 }, (_, i) => step * i) };
  });
}
function gsSparkAxis(m, s, side, key) {
  const labs = s.ticks.map((t) => (m.pos && !t ? '' : gsTick(m, t)));
  const marks = s.ticks.map((t, i) => {
    if (!labs[i]) return '';
    const f = m.pos ? t / s.max : 1 - t / s.max;
    const sw = key && t === s.max ? `<i class="gs-sw gs-${m.k}"></i>` : '';
    return `<span style="top:calc(4px + (100% - 4px) * ${f.toFixed(4)})">${side === 'r' ? `${labs[i]}${sw}` : `${sw}${labs[i]}`}</span>`;
  }).join('');
  const sizer = labs.filter(Boolean).map((l) => `${key ? '<i class="gs-sw"></i>' : ''}${l}`).join('<br>');
  return `<div class="gs-sax ${side}${m.cnt ? ' cnt' : ''}" title="${side === 'r' ? '右' : '左'}边刻度：${esc(gsShort(m))}"><span class="gs-saz" aria-hidden="true">${sizer}</span>${marks}</div>`;
}
function gsSpark(pts, sel, { area = false, when = (p) => gsMD(p.t), axes = 0 } = {}) {
  const n = pts.length;
  if (!n) return '<div class="dv-chart none">没有数据</div>';
  const x = (i) => ((i + 0.5) / n) * 100;
  const ok = (v) => v !== null && v !== undefined;
  const scaled = sel.length <= axes ? gsSparkScales(pts, sel) : null;
  const ys = sel.map((m, j) => {
    if (scaled) {
      const top = scaled[j].max;
      return (v) => (!ok(v) ? null : m.pos ? (v / top) * 100 : 100 - (v / top) * 100);
    }
    const vals = pts.map((p) => p[m.k]).filter(ok);
    if (!vals.length) return () => null;
    const hi = Math.max(...vals);
    if (m.pos) {
      const lo = Math.min(...vals);
      return (v) => (!ok(v) ? null : hi === lo ? 50 : 5 + ((v - lo) / (hi - lo)) * 90);
    }
    return (v) => (!ok(v) ? null : hi ? 100 - (v / hi) * 100 : 100);
  });
  const lines = sel.map((m, j) => {
    let path = '';
    let pen = false;
    pts.forEach((p, i) => {
      const y = ys[j](p[m.k]);
      if (y === null) {
        pen = false;
        return;
      }
      path += `${pen ? 'L' : 'M'}${x(i).toFixed(2)} ${y.toFixed(2)}`;
      pen = true;
    });
    return path ? `<path class="gs-${m.k}" d="${path}"/>` : '';
  });
  const one = sel.length === 1 ? sel[0] : null;
  const fill = area && one && !one.pos && n > 1 && pts.every((p) => ok(p[one.k]))
    ? `<path class="area gs-${one.k}" d="${lines[0].match(/d="([^"]+)"/)[1]}L${x(n - 1).toFixed(2)} 100L${x(0).toFixed(2)} 100Z"/>`
    : '';
  const hits = pts.map((p, i) => {
    const tip = `${when(p)}：${sel.map((m) => `${gsShort(m)} ${gsVal(m, p[m.k])}`).join(' · ')}`;
    const side = x(i) < 22 ? ' l' : x(i) > 78 ? ' r' : '';
    const dots = sel.map((m, j) => {
      const y = ys[j](p[m.k]);
      return y === null ? '' : `<b class="gs-${m.k}" style="top:${y.toFixed(2)}%"></b>`;
    }).join('');
    return `<i class="dv-hit${side}" data-tip="${esc(tip)}">${dots}</i>`;
  }).join('');
  const two = scaled && sel.length === 2;
  // 刻度横线：底线已经有了，从第一格往上画
  const grid = scaled ? scaled[0].ticks.slice(1).map((t) => {
    const f = 100 - (t / scaled[0].max) * 100;
    return `<path class="grid" d="M0 ${f.toFixed(2)}H100"/>`;
  }).join('') : '';
  return `<div class="dv-chart compact gs-sp${area ? ' area' : ''}${scaled ? ' gs-spax' : ''}${two ? ' two' : ''}">
    ${scaled ? gsSparkAxis(sel[0], scaled[0], 'l', two) : ''}
    <div class="dv-plot" role="img" aria-label="${esc(`${sel.map(gsShort).join('、')}的走势`)}">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${grid}${fill}${lines.join('')}</svg>
      <div class="dv-hits">${hits}</div>
    </div>
    ${two ? gsSparkAxis(sel[1], scaled[1], 'r', true) : ''}
  </div>`;
}

const gsWhen = (d) => (p) => (d.unit === 'hour' ? gsKeyText('hour', p.t) : gsMD(p.t));

function gsCard(s, d, sel, cfg = GS_OV.gsc) {
  const q = esc(`${s.site} ${s.project || ''}`.toLowerCase());
  const pj = s.project && s.project !== s.site ? `<span class="tv-pj">${esc(s.project)}</span>` : '';
  const n = s.now;
  const top = s.error ? `读不到：${esc(s.error)}` : s.top ? `${cfg.topLabel} ${esc(s.top.query)}${s.top.share === null ? '' : ` ${pjPct(s.top.share)}`}` : cfg.noTop;
  const m0 = sel[0];
  const pv = (k) => s.prev?.[k];
  // 选一项：和访客卡片一样一行大数；选几项：并排几列，每列带颜色标记
  const nums = sel.length === 1
    ? `<div class="tv-cf"><span class="tv-num"><b>${gsOvVal(m0, n[m0.k])}</b> ${m0.unit || GS_UNIT[m0.k]}</span>${gsDelta(m0, n[m0.k], pv(m0.k))}</div>`
    : `<div class="gs-cnums" style="--n:${sel.length}">${sel.map((m) => `<div class="gs-cn"><span class="gs-cl"><i class="gs-sw gs-${m.k}"></i>${gsShort(m)}</span><b>${gsOvVal(m, n[m.k])}</b>${gsDelta(m, n[m.k], pv(m.k))}</div>`).join('')}</div>`;
  const rest = cfg.metrics.filter((m) => !sel.includes(m)).map((m) => `${gsShort(m)} ${gsOvVal(m, n[m.k])}`).join(' · ');
  return `<a class="tv-card gs-card" href="${cfg.href(s.site, d.range)}" data-q="${q}">
    <div class="tv-ch">${tvIcon(s.site)}<b class="tv-dom">${esc(s.site)}</b>${pj}</div>
    ${gsSpark(s.series, sel, { area: true, when: gsWhen(d), axes: 2 })}
    ${nums}
    ${rest ? `<div class="tv-cs">${rest}</div>` : ''}
    <div class="tv-cs">${top}</div>
  </a>`;
}

function gsRow(s, d, sel, cfg = GS_OV.gsc) {
  const q = esc(`${s.site} ${s.project || ''}`.toLowerCase());
  const cells = sel.map((m) => `<div class="dv-cell" data-l="${gsShort(m)}">
      <b>${gsOvVal(m, s.now[m.k])}</b>${gsDelta(m, s.now[m.k], s.prev?.[m.k])}
      ${gsSpark(s.series, [m], { when: gsWhen(d) })}
    </div>`).join('');
  const top = s.top ? `<div class="dv-cell tv-src" data-l="${cfg.topLabel}"><b title="${esc(s.top.query)}">${esc(s.top.query)}</b><span class="dv-d">${s.top.share === null ? '' : pjPct(s.top.share)}</span></div>` : `<div class="dv-cell" data-l="${cfg.topLabel}"><span class="dv-d"${s.error ? ` title="${esc(s.error)}"` : ''}>${s.error ? '读不到' : '–'}</span></div>`;
  return `<a class="dv-row" href="${cfg.href(s.site, d.range)}" data-q="${q}">
    <div class="dv-name"><b>${tvIcon(s.site)}${esc(s.site)}</b>${s.project && s.project !== s.site ? `<span>${esc(s.project)}</span>` : ''}</div>
    ${cells}${top}
  </a>`;
}

const renderGscOverview = () => renderSearchOverview('gsc');

/** GSC 或 Bing 的总览：src 是 GS_OV 里的键 */
async function renderSearchOverview(src, { fresh = false } = {}) {
  const cfg = GS_OV[src];
  state.route = { name: 'traffic' };
  setTab('traffic');
  const range = gsRange(cfg);
  if (!$('.tv-page')) view.innerHTML = tvHead(src, cfg.loading || '正在读取各站点的搜索数据…');
  let d;
  try {
    d = await api(cfg.api(range, fresh));
  } catch (e) {
    if (state.route?.name === 'traffic' && tvSrc() === src) view.innerHTML = `${tvHead(src, '')}<div class="empty"><b>${cfg.failed || '读不到搜索数据'}</b>${esc(e.message)}</div>`;
    return;
  }
  if (state.route?.name !== 'traffic' || state.route.arg || tvSrc() !== src || gsRange(cfg) !== range) return;
  if (!d.available) {
    view.innerHTML = `${tvHead(src, '还没有搜索数据。')}<div class="empty">${cfg.empty(d.reason)}</div>`;
    return;
  }
  gsOvPaint(d, src);
}

/** 画总览：换勾选的指标只重画，不重新读数据 */
function gsOvPaint(d, src) {
  const cfg = GS_OV[src];
  const sel = gsOvMetrics(cfg);
  // 按勾选的第一个次数排（点击或展示），只勾了点击率、排名时按点击排
  const by = sel.find((m) => m.cnt) || cfg.metrics[0];
  const cnts = cfg.metrics.filter((m) => m.cnt);
  const nv = (s, k) => s.now?.[k] ?? 0;
  const sites = [...d.sites].sort((x, y) => nv(y, by.k) - nv(x, by.k) || cnts.reduce((a, m) => a || nv(y, m.k) - nv(x, m.k), 0) || x.site.localeCompare(y.site));
  let lede;
  if (cfg.lede) lede = cfg.lede(d, by);
  else {
    const now = d.sites.reduce((a, s) => a + s.now.clicks, 0);
    const prev = d.sites.reduce((a, s) => a + s.prev.clicks, 0);
    const impr = d.sites.reduce((a, s) => a + s.now.impressions, 0);
    lede = `<b>${d.sites.length}</b> 个站点，${cfg.rangeText[d.range]}（${esc(gsSpan(d))}${d.unit === 'hour' ? '，本机时间' : ''}）${cfg.engine}的点击加起来 <b>${tvN(gsInt(now))}</b>，比再往前一段 ${dvDelta({ tk: 'v' }, { v: now }, { v: prev })}；展示 <b>${tvN(gsBig(impr))}</b>。按${gsShort(by)}排。`;
  }
  const mode = tvView();
  const q = $('[data-tv-q]')?.value || '';
  // 折起来的：GA4 里档案暂停、没登记的媒体资源（s.fold）
  const folded = sites.filter((s) => s.fold);
  const shown = sites.filter((s) => !s.fold);
  const wasOpen = [...view.querySelectorAll('.tv-fold')].map((f) => f.open);
  const fold = (i, summary, inner) => `<details class="pj-idle tv-fold"${wasOpen[i] ? ' open' : ''}><summary>${summary}</summary>${inner}</details>`;
  const hd = `<div class="dv-row dv-hd" aria-hidden="true"><span>站点</span>${sel.map((m) => `<span>${gsShort(m)}</span>`).join('')}<span>${cfg.topLabel}</span></div>`;
  let body;
  if (mode === 'cards') {
    body = `<div class="tv-grid">${shown.map((s) => gsCard(s, d, sel, cfg)).join('')}</div>`;
    if (folded.length) body += fold(0, cfg.foldLabel(folded.length), `<div class="tv-grid">${folded.map((s) => gsCard(s, d, sel, cfg)).join('')}</div>`);
  } else {
    const quiet = shown.filter((s) => !nv(s, by.k));
    const busy = shown.filter((s) => nv(s, by.k));
    body = `<div class="dv-table">${hd}${busy.map((s) => gsRow(s, d, sel, cfg)).join('')}</div>`;
    if (quiet.length) body += fold(0, `这段时间没有${gsShort(by)}的 ${quiet.length} 个站`, `<div class="dv-table">${quiet.map((s) => gsRow(s, d, sel, cfg)).join('')}</div>`);
    if (folded.length) body += fold(quiet.length ? 1 : 0, cfg.foldLabel(folded.length), `<div class="dv-table">${folded.map((s) => gsRow(s, d, sel, cfg)).join('')}</div>`);
  }
  const mchk = `<div class="gs-mchk" role="group" aria-label="看哪些指标">${cfg.metrics.map((m) => {
    const on = sel.includes(m);
    return `<button class="gs-mc gs-${m.k}${on ? ' on' : ''}" data-gs-ov-m="${m.k}" aria-pressed="${on}"><i class="gs-cb">${on ? GS_ICON.check : ''}</i>${gsShort(m)}</button>`;
  }).join('')}</div>`;
  const miss = d.missing.length ? `<p>${cfg.missing(d.missing)}</p>` : '';
  const seg = (v, label) => `<button data-tv-view="${v}"${v === mode ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`;
  const rseg = `<div class="seg" role="group" aria-label="时间段">${cfg.ranges.map(([k, label]) => `<button data-gs-ov-range="${k}"${k === d.range ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`).join('')}</div>`;
  view.innerHTML = `<div class="tv-page ${cfg.cls}" style="--gs-n:${sel.length + 1}">
    ${tvHead(src, lede)}
    <div class="dv-bar tv-tbar">
      <div class="tv-left"><label class="tv-search"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg><input type="search" data-tv-q value="${esc(q)}" placeholder="按 / 搜索站点或项目" aria-label="搜索站点或项目" autocomplete="off"></label>${tvHideBtn()}${mchk}</div>
      <div class="tv-tools"><div class="seg" role="group" aria-label="怎么排">${seg('cards', '卡片')}${seg('table', '表格')}</div>${rseg}<button class="text-btn" data-gs-ov-refresh>刷新</button></div>
    </div>
    ${body}
    <div class="none" data-tv-none hidden>没有对得上的站点</div>
    ${kbFoot(`${miss}<p>${cfg.note(d)}${d.updated_at ? `归档 ${esc(gsAge(d.updated_at))}更新。` : ''}</p>`, d.missing.length ? `数据说明 · ${d.missing.length} 个站读不到` : '数据说明')}
  </div>`;
  tvIconBind();
  const input = $('[data-tv-q]');
  input.addEventListener('input', tvFilter);
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    input.value = '';
    tvFilter();
    input.blur();
  });
  view.querySelectorAll('[data-tv-view]').forEach((b) => b.addEventListener('click', () => {
    gsSave('jot.tvView', b.dataset.tvView);
    gsOvPaint(d, src);
  }));
  view.querySelectorAll('[data-gs-ov-m]').forEach((b) => b.addEventListener('click', () => {
    const keys = new Set(sel.map((m) => m.k));
    if (keys.has(b.dataset.gsOvM)) {
      if (keys.size === 1) return toast('至少留一个指标');
      keys.delete(b.dataset.gsOvM);
    } else keys.add(b.dataset.gsOvM);
    gsSave(cfg.metricsKey, cfg.metrics.filter((m) => keys.has(m.k)).map((m) => m.k).join(','));
    gsOvPaint(d, src);
    $(`[data-gs-ov-m="${b.dataset.gsOvM}"]`)?.focus();
  }));
  view.querySelectorAll('[data-gs-ov-range]').forEach((b) => b.addEventListener('click', () => {
    gsSave(cfg.rangeKey, b.dataset.gsOvRange);
    renderSearchOverview(src);
  }));
  $('[data-gs-ov-refresh]')?.addEventListener('click', (ev) => {
    ev.target.disabled = true;
    renderSearchOverview(src, { fresh: true });
  });
  if (q) tvFilter();
}

// ---------- 单站：效果报告 ----------
const GS = { site: null, p: null, data: null, table: null, tab: 'query', metrics: null, sort: null, dir: null, offset: 0, limit: 10, q: '', seq: 0, tseq: 0, sites: null, searchOpen: false };

function gsLoadPrefs() {
  const tab = gsStore('jot.gsTab', 'query');
  GS.tab = GS_TABS.some(([k]) => k === tab) ? tab : 'query';
  const ms = String(gsStore('jot.gsMetrics', 'clicks,impressions')).split(',').filter((k) => GS_METRICS.some((m) => m.k === k));
  GS.metrics = new Set(ms.length ? ms : ['clicks', 'impressions']);
  const lim = Number(gsStore('jot.gsLimit', '10'));
  GS.limit = GS_LIMITS.includes(lim) ? lim : 10;
}

function gsParams(q) {
  let r = q.get('r') || gsStore('jot.gsSiteRange', '3m');
  const from = q.get('from') || '';
  const to = q.get('to') || '';
  if (r === 'custom' && !(/^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to))) r = '3m';
  if (r !== 'custom' && !GS_ALL_RANGES.includes(r)) r = '3m';
  return { r, from: r === 'custom' ? from : '', to: r === 'custom' ? to : '', f: q.get('f') || '', cmp: q.get('cmp') === '1' };
}
function gsHash(site, p) {
  const qs = new URLSearchParams({ r: p.r });
  if (p.r === 'custom') {
    qs.set('from', p.from);
    qs.set('to', p.to);
  }
  if (p.f) qs.set('f', p.f);
  if (p.cmp) qs.set('cmp', '1');
  return `#/gsc/${encodeURIComponent(site)}?${qs}`;
}
const gsGo = (patch) => {
  location.hash = gsHash(GS.site, { ...GS.p, ...patch });
};
const gsQuery = (extra = {}) => {
  const p = GS.p;
  const qs = new URLSearchParams({ site: GS.site, range: p.r, ...extra });
  if (p.r === 'custom') {
    qs.set('from', p.from);
    qs.set('to', p.to);
  }
  if (p.f) qs.set('f', p.f);
  if (p.cmp) qs.set('cmp', '1');
  return qs.toString();
};
const gsFilter = () => {
  const m = (GS.p?.f || '').match(/^(query|page|country|device):(eq|contains|not_contains):([\s\S]+)$/);
  return m ? { dim: m[1], op: m[2], value: m[3] } : null;
};
const gsOn = (site) => state.route?.name === 'gsc' && state.route.arg === site && $('.gs')?.dataset.site === site;

function gsShell(site) {
  return `<div class="gs" data-site="${esc(site)}">
    <a class="ts-home" href="#/traffic?src=gsc" title="回到全部站点，换一个站看">
      <svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3.5v17M15 3.5v17M3.5 9h17M3.5 15h17"/><rect x="10.6" y="10.6" width="2.8" height="2.8" rx=".7"/></svg>
      <span><b>jr-agent</b><small>${chev(-1)}全部站点</small></span>
    </a>
    <header class="gs-top">
      <div class="gs-dd">
        <button class="gs-prop" data-gs-menu-btn="sites" aria-haspopup="true">${tvIcon(site)}<b>${esc(site)}</b>${GS_ICON.down}</button>
        <div class="ts-menu gs-sites" data-gs-menu="sites" hidden></div>
      </div>
      <h1 class="gs-h">效果</h1>
      <span class="gs-pj"></span>
      <div class="gs-acts">${tvHideBtn()}<button class="gs-tbtn" data-gs-csv title="把下面这张表全部导出成 CSV">${GS_ICON.dl}导出</button></div>
    </header>
    <div class="gs-bar">
      <div class="gs-ranges" role="group" aria-label="时间段"></div>
      <span class="gs-pill gs-type" title="归档里只存网页搜索">搜索类型：网页</span>
      <div class="gs-chips"></div>
      <span class="gs-upd"></span>
    </div>
    <section class="gs-panel gs-main">
      <div class="gs-tiles"></div>
      <div class="gs-chart"><div class="gs-wait">正在读取…</div></div>
    </section>
    <section class="gs-panel gs-tabp">
      <nav class="gs-tabs" role="tablist">${GS_TABS.map(([k, label]) => `<button role="tab" data-gs-tab="${k}">${label}</button>`).join('')}</nav>
      <div class="gs-tbar"></div>
      <div class="gs-tbody"><div class="gs-wait">正在读取…</div></div>
      <div class="gs-pg"></div>
    </section>
    <p class="pj-note gs-foot">${GS_NOTE}</p>
  </div>`;
}

async function renderGscSite(site, q) {
  state.route = { name: 'gsc', arg: site };
  setTab('traffic');
  const p = gsParams(q);
  const same = $('.gs')?.dataset.site === site;
  if (!same) {
    gsLoadPrefs();
    GS.sort = null;
    GS.dir = null;
    GS.q = '';
    GS.searchOpen = false;
    GS.data = null;
    GS.table = null;
    view.innerHTML = gsShell(site);
    tvIconBind();
    gsBind();
  }
  const changed = !same || JSON.stringify(p) !== JSON.stringify(GS.p);
  GS.site = site;
  GS.p = p;
  if (p.r !== 'custom') gsSave('jot.gsSiteRange', p.r);
  if (!changed) return;
  GS.offset = 0;
  gsBar();
  await Promise.all([gsLoad(), gsLoadTable()]);
}

/** 时间段按钮、过滤条件、对比的小块 */
function gsBar() {
  const root = $('.gs');
  if (!root) return;
  const p = GS.p;
  const more = !GS_RANGES.some(([k]) => k === p.r);
  const moreLabel = p.r === 'custom' ? `${gsDay(p.from)} – ${gsDay(p.to)}` : more ? GS_MORE.find(([k]) => k === p.r)?.[1] : '详细信息';
  $('.gs-ranges', root).innerHTML = `${GS_RANGES.map(([k, label]) => `<button data-gs-range="${k}"${k === p.r ? ' class="on" aria-pressed="true"' : ''}>${k === p.r ? GS_ICON.check : ''}${label}</button>`).join('')}<button data-gs-more${more ? ' class="on"' : ''}>${more ? GS_ICON.check : ''}${esc(moreLabel)}${GS_ICON.down}</button>`;
  const f = gsFilter();
  const shown = GS.data?.filter && GS.data.filter.dim === f?.dim && GS.data.filter.op === f?.op ? GS.data.filter.label : f?.dim === 'country' ? f.value.toUpperCase() : f?.value;
  const label = f ? `${GS_DIM[f.dim]}：${f.op === 'eq' ? '' : `${GS_OPS[f.op]} `}${shown}` : '';
  $('.gs-chips', root).innerHTML = `${f ? `<span class="gs-chip"><button data-gs-fedit title="${esc(label)}">${esc(label.length > 48 ? `${label.slice(0, 47)}…` : label)}</button><button class="gs-chip-x" data-gs-unf title="去掉这个过滤条件" aria-label="去掉这个过滤条件">${GS_ICON.x}</button></span>` : ''}
    <button class="gs-pill gs-add" data-gs-fedit>${GS_ICON.plus}添加过滤条件</button>
    ${p.cmp ? `<span class="gs-chip"><button data-gs-more>对比上一段</button><button class="gs-chip-x" data-gs-uncmp title="不对比了" aria-label="不对比了">${GS_ICON.x}</button></span>` : ''}`;
}

async function gsLoad() {
  const seq = ++GS.seq;
  const site = GS.site;
  let d;
  try {
    d = await api(`/api/gsc/site?${gsQuery()}`);
  } catch (e) {
    if (seq !== GS.seq || !gsOn(site)) return;
    $('.gs-tiles').innerHTML = '';
    $('.gs-chart').innerHTML = `<div class="gs-wait">读不到：${esc(e.message)}</div>`;
    return;
  }
  if (seq !== GS.seq || !gsOn(site)) return;
  if (!d.available) {
    $('.gs-chart').innerHTML = `<div class="gs-wait">${esc(d.reason || '还没有 GSC 归档')}</div>`;
    return;
  }
  GS.data = d;
  $('.gs-pj').innerHTML = d.project ? `项目 <a href="#/projects/${encodeURIComponent(d.project)}">${esc(d.project)}</a>` : '';
  $('.gs-upd').textContent = d.updated_at ? `上次更新：${gsAge(d.updated_at)}` : '';
  gsBar();
  gsTiles();
  gsChart();
}

function gsTiles() {
  const d = GS.data;
  if (!d) return;
  $('.gs-tiles').innerHTML = GS_METRICS.map((m) => {
    const on = GS.metrics.has(m.k);
    const v = d.now[m.k];
    return `<button class="gs-tile gs-${m.k}${on ? ' on' : ''}" data-gs-m="${m.k}" aria-pressed="${on}">
      <span class="gs-tl"><i class="gs-cb">${on ? GS_ICON.check : ''}</i>${m.label}</span>
      <b${m.cnt ? tvTitle(gsInt(v)) : ''}>${gsN(m, gsTileVal(m, v))}</b>
      <span class="gs-td">${d.prev ? `${gsDelta(m, v, d.prev[m.k])}<span class="gs-tp">上一段 ${gsN(m, gsTileVal(m, d.prev[m.k]))}</span>` : ''}</span>
    </button>`;
  }).join('');
}

// 刻度：0 起，最多 parts 格（大图 3 格，卡片小图 2 格），每格是 1、2、2.5、5 乘 10 的几次方；次数不出现 2.5 这种半个
function gsTicks(max, m, parts = 3) {
  // 时长（秒）按 15 秒、半分钟、1 分钟……取整
  if (m.dur) {
    const raw = Math.max(max, 30) / parts;
    const step = [10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].find((k) => k >= raw) || Math.ceil(raw / 3600) * 3600;
    const n = Math.max(1, Math.ceil(Math.max(max, 30) / step - 1e-9));
    return { max: step * n, ticks: Array.from({ length: n + 1 }, (_, i) => step * i) };
  }
  const top = m.pct ? Math.max(max, 0.001) : Math.max(max, m.pos ? 1 : 5);
  const raw = top / parts;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= raw && (!m.cnt || Number.isInteger(k)));
  const n = Math.max(1, Math.ceil(top / step - 1e-9));
  return { max: step * n, ticks: Array.from({ length: n + 1 }, (_, i) => step * i) };
}
const gsTick = (m, v) => (m.fmt ? m.fmt(v) : m.pct ? gsPctStr(v) : m.pos ? String(Number(v.toFixed(1))) : gsBig(v));

/** 横轴刻度：不超过 10 个点就每个都标，多了标 7 个（按小时 8 个）；图窄放不下的，画完由 gsXFit 量过再藏 */
function gsXLabels(d) {
  const n = d.series.length;
  const k = n <= 10 ? n : Math.min(n, d.unit === 'hour' ? 8 : 7);
  const idx = [...new Set(Array.from({ length: k }, (_, i) => Math.round((i * (n - 1)) / Math.max(1, k - 1))))];
  return idx.map((i) => {
    const t = d.series[i].t;
    let text;
    if (d.unit === 'hour') {
      const { day, hm } = gsLocal(t);
      text = i === 0 ? `<b>${hm}</b><small>${gsDay(day)}</small>` : hm;
    } else text = gsDay(t);
    return `<span style="left:${n === 1 ? 50 : (i / (n - 1)) * 100}%"${i === 0 ? ' class="l"' : i === n - 1 ? ' class="r"' : ''}>${text}</span>`;
  }).join('');
}

function gsChart() {
  const d = GS.data;
  const box = $('.gs-chart');
  if (!d || !box) return;
  const sel = GS_METRICS.filter((m) => GS.metrics.has(m.k));
  if (!sel.length) {
    box.innerHTML = '<div class="gs-wait">在上面选一个指标看走势</div>';
    return;
  }
  gsPlot(box, {
    series: d.series,
    sel,
    prev: d.prev_series || null,
    inc: d.incomplete_from ? d.series.findIndex((p) => p.t >= d.incomplete_from) : -1,
    key: (p) => gsKeyText(d.unit, p.t),
    xl: gsXLabels(d),
  });
}

/**
 * 大折线图，GSC 单站报告和数据页共用。
 * series：[{ t, 各项的数 }]；sel：要画的指标（k、col、axis，pct / pos / cnt）；prev：上一段，同样长，画成淡线；
 * inc：从第几个点起是还会变的数，画虚线；maxAxes：选几项以内画刻度（GSC 两项左右各一条，数据页只画一项的）；
 * area：只画一项时线下面填色；key(p)：悬停时的标题；xl：横轴的字
 */
/** 横轴刻度量过再藏：首尾两个总留着，中间的和前一个或最后一个挨太近就藏起来，窄屏上日期就不会叠在一起 */
function gsXFit(xl) {
  const ss = [...xl.children];
  if (ss.length < 3 || !xl.clientWidth) return;
  const gap = 8;
  const last = ss[ss.length - 1].getBoundingClientRect();
  let prev = ss[0].getBoundingClientRect();
  ss.slice(1, -1).forEach((s) => {
    const r = s.getBoundingClientRect();
    s.hidden = r.left < prev.right + gap || r.right > last.left - gap;
    if (!s.hidden) prev = r;
  });
}

function gsPlot(box, { series, sel, prev: prevS = null, inc = -1, maxAxes = 2, area = false, key, xl, partial = '新数据，还会变', dashNote = '虚线：GSC 的新数据，还会变', prevNote = '淡的是上一段', prevKey = null, shared = false }) {
  const n = series.length;
  if (!n) {
    box.innerHTML = '<div class="gs-wait">这段时间没有数据</div>';
    return;
  }
  const W = 1000;
  const H = 300;
  const x = (i) => (n === 1 ? W / 2 : (i / (n - 1)) * W);
  const ok = (v) => v !== null && v !== undefined;
  const scales = Object.fromEntries(sel.map((m) => {
    const vals = [...series, ...(prevS || [])].map((p) => p[m.k]).filter(ok);
    return [m.k, gsTicks(Math.max(0, ...vals), m)];
  }));
  // shared：几条线同一把尺子（比如新用户和回访用户，要比谁多），只有左边一条刻度
  if (shared) {
    const all = gsTicks(Math.max(0, ...sel.flatMap((m) => [...series, ...(prevS || [])].map((p) => p[m.k]).filter(ok))), sel[0]);
    sel.forEach((m) => {
      scales[m.k] = all;
    });
  }
  // 排名倒过来画：数字小（靠前）在上面
  const y = (m, v) => (m.pos ? (v / scales[m.k].max) * H : H - (v / scales[m.k].max) * H);
  const line = (m, pts, from, to) => {
    let out = '';
    let pen = false;
    for (let i = from; i <= to; i++) {
      const v = pts[i]?.[m.k];
      if (!ok(v)) {
        pen = false;
        continue;
      }
      out += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(m, v).toFixed(1)}`;
      pen = true;
    }
    return out;
  };
  const solidTo = inc > 0 ? inc - 1 : inc === 0 ? -1 : n - 1;
  const paths = sel.map((m) => {
    const solid = solidTo >= 0 ? line(m, series, 0, solidTo) : '';
    const dash = inc >= 0 ? line(m, series, Math.max(0, inc - 1), n - 1) : '';
    const prev = prevS ? line(m, prevS, 0, n - 1) : '';
    // 只画一项时线下面填色（只填完整的那段，中间断了就不填）
    const fill = area && sel.length === 1 && !m.pos && solidTo > 0 && series.slice(0, solidTo + 1).every((p) => ok(p[m.k]))
      ? `<path class="gs-area gs-${m.k}" d="${solid}L${x(solidTo).toFixed(1)} ${H}L0 ${H}Z"/>` : '';
    return `${fill}${prev ? `<path class="gs-l gs-${m.k} gs-prev" d="${prev}"/>` : ''}${solid ? `<path class="gs-l gs-${m.k}" d="${solid}"/>` : ''}${dash ? `<path class="gs-l gs-${m.k} gs-dash" d="${dash}"/>` : ''}`;
  }).join('');
  const axes = shared || sel.length <= maxAxes;
  const left = sel[0];
  const right = axes && !shared && sel.length === 2 ? sel[1] : null;
  const grid = scales[left.k].ticks.map((t) => `<path class="gs-grid" d="M0 ${y({ ...left, pos: false }, t).toFixed(1)}H${W}"/>`).join('');
  const tickCol = (m, side) => `<div class="gs-ax gs-ax-${side}">${scales[m.k].ticks.map((t) => (m.pos && !t ? '' : `<span style="top:${((m.pos ? t / scales[m.k].max : 1 - t / scales[m.k].max) * 100).toFixed(2)}%">${gsN(m, gsTick(m, t))}</span>`)).join('')}</div>`;
  const notes = [inc >= 0 && `<span><i class="gs-dash-ic"></i>${esc(dashNote)}</span>`, prevS && `<span><i class="gs-prev-ic"></i>${esc(prevNote)}</span>`, !axes && '<span>选了几项时每条线按自己的高低画，具体的数看悬停</span>'].filter(Boolean).join('');
  const legend = `${axes ? `<span class="gs-axt">${left.axis}</span>` : ''}<span class="gs-leg">${notes}</span>${right ? `<span class="gs-axt r">${right.axis}</span>` : ''}`;
  box.innerHTML = `<div class="gs-ch">${legend}</div>
    <div class="gs-plotwrap${axes ? '' : ' noax'}${right ? ' two' : ''}">
      ${axes ? tickCol(left, 'l') : ''}
      <div class="gs-plot">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${grid}${paths}</svg>
        <div class="gs-hover" hidden><i class="gs-vl"></i>${sel.map((m) => `<b class="gs-dot gs-${m.k}" data-k="${m.k}"></b>`).join('')}</div>
        <div class="gs-tip" hidden></div>
        <div class="gs-hit" role="img" aria-label="${esc(`${sel.map((m) => m.col).join('、')}的走势`)}"></div>
      </div>
      ${right ? tickCol(right, 'r') : ''}
      <div class="gs-xl">${xl}</div>
    </div>`;
  const plot = $('.gs-plot', box);
  const hover = $('.gs-hover', box);
  const tip = $('.gs-tip', box);
  const hit = $('.gs-hit', box);
  gsXFit($('.gs-xl', box));
  const show = (i) => {
    const px = n === 1 ? 50 : (i / (n - 1)) * 100;
    hover.hidden = false;
    tip.hidden = false;
    hover.style.setProperty('--x', `${px}%`);
    hover.querySelectorAll('.gs-dot').forEach((dot) => {
      const m = sel.find((mm) => mm.k === dot.dataset.k);
      const v = series[i][m.k];
      dot.hidden = !ok(v);
      if (!dot.hidden) dot.style.top = `${((y(m, v) / H) * 100).toFixed(2)}%`;
    });
    const p = series[i];
    const pp = prevS?.[i];
    const late = inc >= 0 && i >= inc;
    tip.innerHTML = `<div class="gs-tt">${esc(key(p))}${late ? `<em>${esc(partial)}</em>` : ''}</div>
      ${sel.map((m) => `<div class="gs-tr"><i class="gs-sw gs-${m.k}"></i><span>${m.col}</span><b>${gsN(m, gsVal(m, p[m.k]))}</b></div>`).join('')}
      ${pp ? `<div class="gs-tt gs-tt2">${esc(prevKey ? prevKey(pp) : `${key(pp)}（上一段）`)}</div>${sel.map((m) => `<div class="gs-tr gs-trp"><i class="gs-sw gs-${m.k}"></i><span>${m.col}</span><b>${gsN(m, gsVal(m, pp[m.k]))}</b></div>`).join('')}` : ''}`;
    const w = plot.clientWidth;
    const tw = tip.offsetWidth;
    const lx = (px / 100) * w;
    tip.style.left = `${Math.max(0, Math.min(w - tw, lx + 14 + tw > w ? lx - tw - 14 : lx + 14))}px`;
  };
  hit.addEventListener('mousemove', (ev) => {
    const r = hit.getBoundingClientRect();
    const i = n === 1 ? 0 : Math.round(((ev.clientX - r.left) / r.width) * (n - 1));
    show(Math.max(0, Math.min(n - 1, i)));
  });
  hit.addEventListener('mouseleave', () => {
    hover.hidden = true;
    tip.hidden = true;
  });
}

// ---------- 下面的表 ----------
async function gsLoadTable() {
  const seq = ++GS.tseq;
  const site = GS.site;
  gsTabsPaint();
  const extra = { dim: GS.tab, offset: String(GS.offset), limit: String(GS.limit) };
  if (GS.q) extra.q = GS.q;
  if (GS.sort) {
    extra.sort = GS.sort;
    extra.dir = GS.dir;
  }
  let t;
  try {
    t = await api(`/api/gsc/table?${gsQuery(extra)}`);
  } catch (e) {
    if (seq !== GS.tseq || !gsOn(site)) return;
    $('.gs-tbody').innerHTML = `<div class="gs-wait">读不到：${esc(e.message)}</div>`;
    $('.gs-pg').innerHTML = '';
    return;
  }
  if (seq !== GS.tseq || !gsOn(site)) return;
  GS.table = t;
  gsTablePaint();
}

function gsTabsPaint() {
  const root = $('.gs');
  if (!root) return;
  root.querySelectorAll('[data-gs-tab]').forEach((b) => {
    const on = b.dataset.gsTab === GS.tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  const label = GS_TABS.find(([k]) => k === GS.tab)?.[2] || '';
  $('.gs-tbar', root).innerHTML = GS.tab === 'date' ? '' : `<label class="gs-tsearch${GS.searchOpen || GS.q ? ' on' : ''}">${GS_ICON.rows}<input type="search" data-gs-q value="${esc(GS.q)}" placeholder="过滤行：${esc(label)}包含…" aria-label="过滤这张表的行" autocomplete="off"></label>`;
}

function gsKeyCell(dim, r, unit) {
  if (dim === 'date') return `<td class="gs-k">${esc(gsKeyText(unit, r.key))}</td>`;
  if (dim === 'country') return `<td class="gs-k">${r.code ? `<span class="gs-flag">${tsFlag(r.code)}</span>` : ''}${esc(r.label || r.key)}</td>`;
  if (dim === 'device') return `<td class="gs-k">${esc(r.label || r.key)}</td>`;
  if (dim === 'page') {
    const short = String(r.key).replace(/^https?:\/\//, '');
    const safe = /^https?:\/\//.test(r.key);
    return `<td class="gs-k gs-url"><span title="${esc(r.key)}">${esc(short)}</span>${safe ? `<a class="gs-ext" href="${esc(r.key)}" target="_blank" rel="noopener noreferrer" title="打开这个网页" data-gs-ext>${GS_ICON.ext}</a>` : ''}</td>`;
  }
  return `<td class="gs-k"><span title="${esc(r.key)}">${esc(r.key)}</span></td>`;
}

function gsTablePaint() {
  const t = GS.table;
  const body = $('.gs-tbody');
  const pg = $('.gs-pg');
  if (!t || !body) return;
  if (t.unavailable) {
    body.innerHTML = `<div class="gs-wait">${esc(t.unavailable)}</div>`;
    pg.innerHTML = '';
    return;
  }
  const unit = GS.data?.unit || (GS.p.r === '24h' ? 'hour' : 'day');
  const sel = GS_METRICS.filter((m) => GS.metrics.has(m.k));
  const cols = sel.length ? sel : [GS_METRICS[0]];
  const first = GS_TABS.find(([k]) => k === t.dim)?.[2] || '';
  const th = (k, label, cls = '') => {
    const on = t.sort === k;
    return `<th class="${cls}${on ? ' on' : ''}"><button data-gs-sort="${k}" title="按${esc(label)}排">${on ? `<span class="gs-arr${t.dir === 'asc' ? ' up' : ''}">${GS_ICON.arrow}</span>` : ''}${esc(label)}</button></th>`;
  };
  const head = `<tr>${th('key', first, 'gs-k')}${cols.map((m) => th(m.k, m.col, `gs-n gs-${m.k}`)).join('')}</tr>`;
  const click = t.dim !== 'date';
  const rows = t.rows.map((r) => `<tr${click ? ` data-gs-key="${esc(r.key)}" title="按这个${GS_DIM[t.dim]}过滤"` : ''}>${gsKeyCell(t.dim, r, unit)}${cols.map((m) => `<td class="gs-n gs-${m.k}"><b>${gsN(m, gsVal(m, r[m.k]))}</b>${r.prev ? `<small>${gsN(m, gsVal(m, r.prev[m.k]))} ${gsDelta(m, r[m.k], r.prev[m.k])}</small>` : ''}</td>`).join('')}</tr>`).join('');
  body.innerHTML = t.rows.length
    ? `<table class="gs-t${GS.p.cmp ? ' cmp' : ''}"><thead>${head}</thead><tbody>${rows}</tbody></table>`
    : `<table class="gs-t"><thead>${head}</thead></table><div class="gs-wait">${GS.q ? '没有对得上的行' : '这段时间没有数据'}</div>`;
  const a = t.total ? t.offset + 1 : 0;
  const b = Math.min(t.total, t.offset + t.rows.length);
  pg.innerHTML = `<label>每页行数：<select data-gs-limit>${GS_LIMITS.map((n) => `<option value="${n}"${n === t.limit ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
    <span>第 ${gsInt(a)}-${gsInt(b)} 行，共 ${gsInt(t.total)} 行</span>
    <button class="gs-pgb" data-gs-pg="-1"${t.offset > 0 ? '' : ' disabled'} aria-label="上一页">${GS_ICON.prev}</button>
    <button class="gs-pgb" data-gs-pg="1"${b < t.total ? '' : ' disabled'} aria-label="下一页">${GS_ICON.next}</button>`;
}

// ---------- 弹窗 ----------
function gsModal(html, onApply) {
  document.querySelector('.gs-modal')?.remove();
  const el = document.createElement('div');
  el.className = 'ts-modal gs-modal';
  el.innerHTML = `<div class="ts-mbox gs-mbox" role="dialog" aria-modal="true">${html}<div class="gs-mf"><button class="text-btn" data-gs-cancel>取消</button><button class="gs-apply" data-gs-apply>应用</button></div></div>`;
  document.body.appendChild(el);
  const close = () => {
    el.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (ev) => {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      close();
    } else if (ev.key === 'Enter' && ev.target.tagName === 'INPUT') {
      ev.preventDefault();
      $('[data-gs-apply]', el).click();
    }
  };
  document.addEventListener('keydown', onKey, true);
  el.addEventListener('click', (ev) => {
    if (ev.target === el || ev.target.closest('[data-gs-cancel]')) close();
    else if (ev.target.closest('[data-gs-apply]')) {
      if (onApply(el) !== false) close();
    } else {
      const mt = ev.target.closest('[data-gs-mt]');
      if (mt) {
        el.querySelectorAll('[data-gs-mt]').forEach((b) => b.classList.toggle('on', b === mt));
        el.querySelectorAll('[data-gs-mp]').forEach((p) => (p.hidden = p.dataset.gsMp !== mt.dataset.gsMt));
      }
    }
  });
  setTimeout(() => el.querySelector('input:checked, input[type=text], select')?.focus(), 0);
  return el;
}

function gsRangeModal(startTab = 'filter') {
  const p = GS.p;
  const d = GS.data;
  const latest = d?.unit === 'day' ? d.to : null;
  const max = latest || today();
  const min = d?.first_date || '';
  const opt = (k, label) => `<label class="gs-radio"><input type="radio" name="gs-r" value="${k}"${p.r === k ? ' checked' : ''}><span>${label}</span></label>`;
  const all = [['24h', '过去 24 小时'], ['7d', '过去 7 天'], ['28d', '过去 28 天'], ['3m', '过去 3 个月'], ...GS_MORE];
  gsModal(`<div class="ts-mh"><h2>日期范围</h2></div>
    <nav class="gs-mtabs"><button data-gs-mt="filter"${startTab === 'filter' ? ' class="on"' : ''}>过滤器</button><button data-gs-mt="cmp"${startTab === 'cmp' ? ' class="on"' : ''}>比较</button></nav>
    <div class="gs-mp" data-gs-mp="filter"${startTab === 'filter' ? '' : ' hidden'}>
      ${all.map(([k, label]) => opt(k, label)).join('')}
      ${opt('custom', '自定义')}
      <div class="gs-dates"><label>开始日期<input type="date" name="from" value="${esc(p.from || d?.from || '')}" min="${esc(min)}" max="${esc(max)}"></label><span>–</span><label>结束日期<input type="date" name="to" value="${esc(p.to || (d?.unit === 'day' ? d.to : '') || '')}" min="${esc(min)}" max="${esc(max)}"></label></div>
      <p class="gs-mnote">归档从 ${esc(min ? gsDay(min) : '–')} 开始，GSC 只留 16 个月，更早的只在本机。</p>
    </div>
    <div class="gs-mp" data-gs-mp="cmp"${startTab === 'cmp' ? '' : ' hidden'}>
      <label class="gs-radio"><input type="checkbox" name="cmp"${p.cmp ? ' checked' : ''}><span>和上一段比较（紧挨着前面、一样长的一段）</span></label>
      <p class="gs-mnote">图上多画一条淡的线，表里每行多一行上一段的数和涨跌。</p>
    </div>`, (el) => {
    const r = el.querySelector('input[name=gs-r]:checked')?.value || p.r;
    const cmp = el.querySelector('input[name=cmp]').checked;
    if (r === 'custom') {
      const from = el.querySelector('input[name=from]').value;
      const to = el.querySelector('input[name=to]').value;
      if (!from || !to || from > to) {
        toast('自定义要选开始和结束日期，开始不能晚于结束');
        return false;
      }
      gsGo({ r, from, to, cmp });
    } else gsGo({ r, from: '', to: '', cmp });
  });
  const dates = document.querySelector('.gs-modal .gs-dates');
  dates?.addEventListener('focusin', () => {
    const c = document.querySelector('.gs-modal input[value=custom]');
    if (c) c.checked = true;
  });
}

function gsFilterModal() {
  const f = gsFilter();
  const textDim = !f || f.dim === 'query' || f.dim === 'page';
  if (!textDim) {
    // 国家和设备只能在表里点一行来筛，这里只给改成查询或网页
    toast('国家和设备在下面表里点一行就能筛；这里可以换成按查询或网页筛');
  }
  gsModal(`<div class="ts-mh"><h2>过滤条件</h2></div>
    <div class="gs-mp gs-fform">
      <label>按什么<select name="dim"><option value="query"${f?.dim === 'query' || !textDim ? ' selected' : ''}>查询</option><option value="page"${f?.dim === 'page' ? ' selected' : ''}>网页</option></select></label>
      <label>怎么比<select name="op">${Object.entries(GS_OPS).map(([k, label]) => `<option value="${k}"${(f && textDim ? f.op : 'contains') === k ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
      <label class="gs-fv">内容<input type="text" name="value" value="${esc(f && textDim ? f.value : '')}" maxlength="500" placeholder="比如 nano banana" autocomplete="off"></label>
      <p class="gs-mnote">一次一个条件。也可以直接在下面表里点一行，按那一行筛。按查询筛的时候，网页那一页显示这些查询词落在哪些网页上，反过来也一样。</p>
    </div>`, (el) => {
    const v = el.querySelector('input[name=value]').value.trim();
    if (!v) {
      toast('写上要筛的内容');
      return false;
    }
    gsGo({ f: `${el.querySelector('select[name=dim]').value}:${el.querySelector('select[name=op]').value}:${v}` });
  });
}

async function gsSitesMenu(menu) {
  if (!GS.sites) {
    menu.innerHTML = '<div class="ts-mnote">正在读取…</div>';
    try {
      GS.sites = (await api('/api/gsc/overview?range=7d')).sites.map((s) => s.site);
    } catch (e) {
      menu.innerHTML = `<div class="ts-mnote">读不到：${esc(e.message)}</div>`;
      return;
    }
  }
  menu.innerHTML = GS.sites.map((s) => `<a href="${gsHash(s, { ...GS.p, f: '' })}"${s === GS.site ? ' class="on"' : ''}>${tvIcon(s)}${esc(s)}</a>`).join('') + '<a href="#/traffic?src=gsc" class="gs-all">全部站点</a>';
  tvIconBind(menu);
}

async function gsCsv(btn) {
  const site = GS.site;
  const dim = GS.tab;
  btn.disabled = true;
  try {
    const rows = [];
    let total = Infinity;
    for (let offset = 0; offset < total && offset < 50000; offset += 500) {
      const extra = { dim, offset: String(offset), limit: '500' };
      if (GS.q) extra.q = GS.q;
      if (GS.sort) {
        extra.sort = GS.sort;
        extra.dir = GS.dir;
      }
      const t = await api(`/api/gsc/table?${gsQuery(extra)}`);
      if (t.unavailable) throw new Error(t.unavailable);
      total = t.total;
      rows.push(...t.rows);
      if (!t.rows.length) break;
    }
    const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const unit = GS.data?.unit || 'day';
    const head = [GS_TABS.find(([k]) => k === dim)[2], '点击次数', '展示', '点击率', '排名'];
    const lines = [head, ...rows.map((r) => [dim === 'date' ? (unit === 'hour' ? new Date(r.key).toLocaleString('zh-CN', { hour12: false }) : r.key) : r.label || r.key, r.clicks, r.impressions, r.ctr === null ? '' : `${(r.ctr * 100).toFixed(2)}%`, r.position === null ? '' : r.position.toFixed(1)])];
    const blob = new Blob([`﻿${lines.map((l) => l.map(cell).join(',')).join('\n')}`], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    const d = GS.data;
    a.href = URL.createObjectURL(blob);
    a.download = `gsc-${site}-${dim}-${d ? (d.unit === 'hour' ? '24h' : `${d.from}_${d.to}`) : GS.p.r}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`已导出 ${gsInt(rows.length)} 行`);
  } catch (e) {
    toast(`导出失败：${e.message}`);
  } finally {
    btn.disabled = false;
  }
}

let gsSearchTimer;
function gsBind() {
  const root = $('.gs');
  root.addEventListener('click', (ev) => {
    const t = ev.target;
    const menuBtn = t.closest('[data-gs-menu-btn]');
    if (menuBtn) {
      const menu = root.querySelector(`[data-gs-menu="${menuBtn.dataset.gsMenuBtn}"]`);
      const open = menu.hidden;
      root.querySelectorAll('[data-gs-menu]').forEach((m) => (m.hidden = true));
      menu.hidden = !open;
      if (open && menuBtn.dataset.gsMenuBtn === 'sites') gsSitesMenu(menu);
      return;
    }
    if (!t.closest('[data-gs-menu]')) root.querySelectorAll('[data-gs-menu]').forEach((m) => (m.hidden = true));
    const range = t.closest('[data-gs-range]');
    if (range) return gsGo({ r: range.dataset.gsRange, from: '', to: '' });
    if (t.closest('[data-gs-more]')) return gsRangeModal(t.closest('.gs-chip') ? 'cmp' : 'filter');
    if (t.closest('[data-gs-fedit]')) return gsFilterModal();
    if (t.closest('[data-gs-unf]')) return gsGo({ f: '' });
    if (t.closest('[data-gs-uncmp]')) return gsGo({ cmp: false });
    const tile = t.closest('[data-gs-m]');
    if (tile) {
      const k = tile.dataset.gsM;
      if (GS.metrics.has(k)) {
        if (GS.metrics.size === 1) return toast('至少留一个指标');
        GS.metrics.delete(k);
      } else GS.metrics.add(k);
      gsSave('jot.gsMetrics', GS_METRICS.filter((m) => GS.metrics.has(m.k)).map((m) => m.k).join(','));
      gsTiles();
      gsChart();
      gsTablePaint();
      return;
    }
    const tab = t.closest('[data-gs-tab]');
    if (tab) {
      if (tab.dataset.gsTab === GS.tab) return;
      GS.tab = tab.dataset.gsTab;
      gsSave('jot.gsTab', GS.tab);
      GS.offset = 0;
      GS.sort = null;
      GS.dir = null;
      GS.q = '';
      $('.gs-tbody').innerHTML = '<div class="gs-wait">正在读取…</div>';
      return gsLoadTable();
    }
    const sort = t.closest('[data-gs-sort]');
    if (sort) {
      const k = sort.dataset.gsSort;
      const cur = GS.table?.sort;
      const curDir = GS.table?.dir;
      GS.sort = k;
      GS.dir = cur === k ? (curDir === 'asc' ? 'desc' : 'asc') : k === 'key' ? (GS.tab === 'date' ? 'desc' : 'asc') : k === 'position' ? 'asc' : 'desc';
      GS.offset = 0;
      return gsLoadTable();
    }
    const pgb = t.closest('[data-gs-pg]');
    if (pgb) {
      GS.offset = Math.max(0, GS.offset + Number(pgb.dataset.gsPg) * GS.limit);
      return gsLoadTable();
    }
    if (t.closest('[data-gs-ext]')) return; // 网页行上的“打开”图标：只打开网页，不筛
    const row = t.closest('tr[data-gs-key]');
    if (row && GS.table) return gsGo({ f: `${GS.table.dim}:eq:${row.dataset.gsKey}` });
    const csv = t.closest('[data-gs-csv]');
    if (csv) return gsCsv(csv);
  });
  root.addEventListener('change', (ev) => {
    const sel = ev.target.closest('[data-gs-limit]');
    if (!sel) return;
    GS.limit = Number(sel.value);
    gsSave('jot.gsLimit', String(GS.limit));
    GS.offset = 0;
    gsLoadTable();
  });
  root.addEventListener('input', (ev) => {
    const inp = ev.target.closest('[data-gs-q]');
    if (!inp) return;
    clearTimeout(gsSearchTimer);
    gsSearchTimer = setTimeout(() => {
      GS.q = inp.value.trim();
      GS.searchOpen = true;
      GS.offset = 0;
      const pos = inp.selectionStart;
      gsLoadTable().then(() => {
        const again = $('[data-gs-q]');
        if (again && document.activeElement !== again) {
          again.focus();
          again.setSelectionRange(pos, pos);
        }
      });
    }, 250);
  });
}
