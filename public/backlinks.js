/* 外链页分付费和免费两块（侧栏“外链”下面两个子项）。
   付费外链：买来的外链一条一行（发在哪、给哪个站、什么时候发的、质量、Google 收没收、链接还在不在、价钱和付没付），
   另一栏是卖家的报价单（挑下一批用）。免费外链见 backlinks-free.js。数据都在 data/backlinks.json（src/backlinks.mjs）。
   地址：#/links 买过的，查询参数 v（all / ordered / published / unindexed / problem / unpaid）、s（给哪个站）；
   #/links/offers 报价单，查询参数 sort（dr / traffic / price / bought）；
   #/links/free 免费外链总表，查询参数 v（all / high / mid / low / none / spam / paid）、k（类型）；#/links/channels 免费平台。
   搜索框只在本页筛，不进地址。
   页面从上到下（和订单页同一套看板，board.js）：页头一句话只写数 → 指标格（点一格看那一档）→ 每月一根柱子 + 右边给了哪些站（点一个只看它）→ 表格放在圆角面板里 → 收起来的说明。
   看板不跟着“看哪一档”变：档不是“全部”时另读一份全部的给看板用。
   “核对”是本机去读那篇文章，看我们的链接在不在；挂着 Cloudflare 的站读不到，标“被拦了”，自己点开看过再标在不在。
   “收录”要去 Google 搜 site:文章地址：点“去查”看完，回来点“收了 / 没收”。
   依赖 app.js（$、esc、api、toast、view、state、setTab、today、shortDay、cutText）和 tvIconBind。 */
'use strict';

const BL_VIEWS = [['all', '全部'], ['ordered', '等发'], ['published', '已发'], ['unindexed', '没收录'], ['problem', '有问题'], ['unpaid', '没付']];
const BL_SORTS = [['dr', 'DR'], ['traffic', '流量'], ['price', '价钱'], ['bought', '买过']];
const BL_LINK_TYPES = ['dofollow', 'nofollow', 'sponsored', 'ugc'];
// editing：正在改的那条；adding：“加一条”的表单（null 是没开，对象是预填的字段）；stale：表单开着时来了更新，关了再刷
// fview、fkind：免费总表的档和类型；free、channels：免费总表和免费平台的数据
// scope：看板用的（选了站只算这个站，不管看哪一档）；glob：右边“给了哪些站”用的（不管选没选站）
const BL = { tab: 'items', view: 'all', site: '', q: '', sort: 'dr', data: null, scope: null, glob: null, offers: null, seq: 0, editing: '', adding: null, stale: false, fview: 'all', fkind: '', free: null, freeAll: null, channels: null, pendingQ: '' };
const BL_FREE_TABS = ['free', 'channels'];
const blIsFree = (tab = BL.tab) => BL_FREE_TABS.includes(tab);

const blHref = (o = {}) => {
  const p = { tab: BL.tab, view: BL.view, site: BL.site, sort: BL.sort, fview: BL.fview, fkind: BL.fkind, ...o };
  const qs = new URLSearchParams();
  if (p.tab === 'free') {
    if (p.fview && p.fview !== 'all') qs.set('v', p.fview);
    if (p.fkind) qs.set('k', p.fkind);
    const s = qs.toString();
    return `#/links/free${s ? `?${s}` : ''}`;
  }
  if (p.tab === 'channels') return '#/links/channels';
  if (p.tab === 'offers') {
    if (p.sort && p.sort !== 'dr') qs.set('sort', p.sort);
  } else {
    if (p.view && p.view !== 'all') qs.set('v', p.view);
    if (p.site) qs.set('s', p.site);
  }
  const s = qs.toString();
  return `#/links${p.tab === 'offers' ? '/offers' : ''}${s ? `?${s}` : ''}`;
};

// ---------- 格式 ----------
const blMoney = (n, cur = 'USD') => (n === null || n === undefined ? '' : `${cur === 'USD' ? '$' : `${cur} `}${Number(n).toLocaleString('en-US')}`);
const blMoneys = (m = {}) => Object.entries(m).map(([c, n]) => blMoney(n, c)).join(' + ') || '$0';
/** 流量写成 20.2K、1.2M，和卖家表上一样 */
const blCount = (n) => {
  if (n === null || n === undefined) return '';
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '')}K`;
  return String(n);
};
const blDay = (s) => (!s ? '' : s.slice(0, 4) === today().slice(0, 4) ? shortDay(s.slice(0, 10)) : s.slice(0, 10));
const blDays = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const blAgo = (n) => (n === null || n === undefined ? '' : n === 0 ? '今天' : n < 60 ? `${n} 天前` : `${Math.round(n / 30)} 个月前`);
const blIcon = (media) => `<span class="tv-ic" aria-hidden="true"><b>${esc(media[0].toUpperCase())}</b><img src="/api/backlinks/icon?site=${encodeURIComponent(media)}" alt="" loading="lazy" decoding="async"></span>`;
const blExt = (href, text, cls = 'bl-a', title = '') => `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${esc(title)}"` : ''}>${text}</a>`;

// ---------- 进页面 ----------
async function renderLinks(arg, q = new URLSearchParams()) {
  const prevFree = blIsFree();
  BL.tab = ['offers', ...BL_FREE_TABS].includes(arg) ? arg : 'items';
  // 付费和免费之间切换：搜索词不跟过去，表单也收起来
  if (prevFree !== blIsFree()) {
    BL.q = '';
    BL.editing = '';
    BL.adding = null;
  }
  // 免费总表里点“是买的”跳过来：带着那个站名搜
  if (BL.pendingQ) {
    BL.q = BL.pendingQ;
    BL.pendingQ = '';
  }
  if (blIsFree()) {
    state.route = { name: 'links', arg: BL.tab };
    setTab('links');
    if (!$('.bl-page')) view.innerHTML = `${blHead('正在读外链库…')}`;
    return flRender(q);
  }
  BL.view = BL_VIEWS.some(([k]) => k === q.get('v')) ? q.get('v') : 'all';
  BL.site = q.get('s') || '';
  BL.sort = BL_SORTS.some(([k]) => k === q.get('sort')) ? q.get('sort') : 'dr';
  state.route = { name: 'links', arg: BL.tab === 'offers' ? 'offers' : undefined };
  setTab('links');
  if (!$('.bl-page')) view.innerHTML = `${blHead('正在读外链库…')}`;
  await blLoad();
}

async function blLoad({ quiet = false } = {}) {
  const seq = ++BL.seq;
  try {
    if (BL.tab === 'offers') {
      const [offers, data] = await Promise.all([api(`/api/backlinks/offers?sort=${BL.sort}`), api('/api/backlinks')]);
      if (seq !== BL.seq) return;
      BL.offers = offers;
      BL.data = data;
    } else {
      const qs = new URLSearchParams({ view: BL.view });
      if (BL.site) qs.set('site', BL.site);
      const [data, scope, glob] = await Promise.all([
        api(`/api/backlinks?${qs}`),
        BL.view !== 'all' ? api(`/api/backlinks${BL.site ? `?site=${encodeURIComponent(BL.site)}` : ''}`) : null,
        BL.site ? api('/api/backlinks') : null,
      ]);
      if (seq !== BL.seq) return;
      BL.data = data;
      BL.scope = scope || data;
      BL.glob = glob || BL.scope;
    }
  } catch (e) {
    if (seq === BL.seq && state.route?.name === 'links' && !quiet) view.innerHTML = `${blHead('')}<div class="empty"><b>读不到外链库</b>${esc(e.message)}</div>`;
    return;
  }
  if (state.route?.name !== 'links') return;
  blPaint();
}

/** 别处改了外链库（另一个窗口、jot 命令行、核对跑完）：表单开着就等关了再刷 */
async function blOnEvent() {
  if (state.route?.name !== 'links') return;
  if (blIsFree()) return flLoad({ quiet: true });
  if (BL.editing || BL.adding) {
    BL.stale = true;
    return;
  }
  await blLoad({ quiet: true });
}

// ---------- 页头 ----------
function blLede(d) {
  const t = d.totals;
  if (!t.count && !t.cancelled) return '买的外链记在这里：发在哪个站、给我们哪个站、什么时候发的、花了多少、Google 收没收录、链接还在不在。点右边“加一条”，或者让 agent 用 jot backlink add 记。';
  return [
    `${BL.site ? `给 ${esc(BL.site)} 买了` : '买了'} <b>${t.count}</b> 条`,
    t.published && `Google 收录 <b>${t.indexed}</b> / ${t.published}`,
    `花了 <b>${blMoneys(t.spent)}</b>`,
    t.problems && `<b class="over">${t.problems}</b> 条有问题`,
  ].filter(Boolean).join(' · ');
}

// ---------- 看板 ----------
// 一条外链现在在哪一步：收了、没收、没查（已发）、等发。图和“买了”那格的细条都用这几个颜色
const BL_IDX = [['yes', '收录了', 'var(--cc1)'], ['no', '没收', 'var(--cc2)'], ['unk', '没查', KB_GRAY], ['wait', '等发', 'var(--cc7)']];
const blIdxKey = (x) => (x.state === 'ordered' ? 'wait' : x.index?.state === 'yes' ? 'yes' : x.index?.state === 'no' ? 'no' : 'unk');
const blLive = (items) => items.filter((x) => x.state !== 'cancelled');
const blUsd = (x) => (x.price > 0 && (x.currency || 'USD') === 'USD' ? x.price : 0);

function blTiles(t, items) {
  const live = blLive(items);
  const tile = (v, x) => ({ ...x, act: `data-bl-v="${v}"`, on: BL.view === v });
  const paidN = live.filter(blUsd).length;
  const avg = paidN ? Math.round(live.reduce((a, x) => a + blUsd(x), 0) / paidN) : 0;
  const waitMax = Math.max(0, ...live.filter((x) => x.state === 'ordered').map((x) => x.waiting_days || 0));
  const probs = live.filter((x) => x.problem);
  const owe = [Object.keys(t.unpaid || {}).length && blMoneys(t.unpaid), t.unpaid_no_price && `${t.unpaid_no_price} 条没记价`].filter(Boolean).join('，');
  return kbTiles([
    tile('all', {
      label: '买了', value: kbN(t.count), unit: '条',
      sub: `已发 <b>${t.published}</b> · 等发 <b>${t.ordered}</b>`,
      mix: BL_IDX.map(([k, name, c]) => ({ name, c, v: live.filter((x) => blIdxKey(x) === k).length })),
    }),
    tile('unindexed', {
      label: 'Google 收录', value: `${kbN(t.indexed)}<small>/ ${kbN(t.published)}</small>`, meter: kbPct(t.indexed, t.published),
      sub: [`收录率 <b>${kbPct(t.indexed, t.published)}%</b>`, t.not_indexed && `没收 ${t.not_indexed}`, t.index_unknown && `没查 ${t.index_unknown}`].filter(Boolean).join(' · '),
      tip: `已发的里面 Google 搜得到几篇${t.avg_index_lag !== null && t.avg_index_lag !== undefined ? `，平均发出后 ${t.avg_index_lag} 天收` : ''}。点一下看没收录的`,
    }),
    tile('unpaid', {
      label: '花了', value: blMoneys(t.spent),
      sub: t.unpaid_count ? `<span class="over">没付 ${t.unpaid_count} 条</span>${owe ? `（${esc(owe)}）` : ''}` : [avg && `均价 <b>${blMoney(avg)}</b>`, t.no_price && `${t.no_price} 条没记价`].filter(Boolean).join(' · '),
      tip: [avg && `有价钱的 ${paidN} 条，均价 ${blMoney(avg)}`, t.no_price && `${t.no_price} 条没记价`, t.unpaid_count && `还没付 ${t.unpaid_count} 条，点一下看`].filter(Boolean).join('；'),
    }),
    tile('ordered', {
      label: '等发', value: kbN(t.ordered), unit: '条', tone: t.ordered ? '' : 'dim',
      sub: t.ordered ? `最久等了 <b>${waitMax}</b> 天` : '没有在等的',
    }),
    tile('problem', {
      label: '有问题', value: kbN(t.problems), unit: '条', tone: t.problems ? 'over' : 'dim',
      sub: probs.length ? esc([...new Set(probs.map((x) => x.media))].join('、')) : '链接都在、都能收',
      tip: probs.map((x) => `${x.media}：${x.problem}`).join('\n'),
    }),
  ]);
}

/** 每月一根：按发出的月份算（等发的按下单月份），按收没收分色 */
function blMonthChart(items) {
  const months = kbLastMonths(12);
  const cur = months.at(-1);
  const by = new Map(months.map((m) => [m, { yes: 0, no: 0, unk: 0, wait: 0, usd: 0 }]));
  let older = 0;
  blLive(items).forEach((x) => {
    const day = x.state === 'ordered' ? x.ordered_at : x.published_at || x.ordered_at;
    const b = day ? by.get(day.slice(0, 7)) : null;
    if (!b) {
      older += 1;
      return;
    }
    b[blIdxKey(x)] += 1;
    b.usd += blUsd(x);
  });
  const cols = months.map((m) => {
    const b = by.get(m);
    const n = b.yes + b.no + b.unk + b.wait;
    return {
      label: `${Number(m.slice(5))}月`, sub: m.endsWith('-01') ? m.slice(0, 4) : '', now: m === cur,
      segs: BL_IDX.map(([k, name, c]) => ({ v: b[k], c, name })),
      tip: `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月：${n} 条${b.usd ? `，花了 ${blMoney(b.usd)}` : ''}${BL_IDX.filter(([k]) => b[k]).map(([k, name]) => `\n${name}　${b[k]}`).join('')}`,
    };
  });
  return kbPanel({
    title: '每月买的外链',
    sub: `${BL.site ? `只看 ${esc(BL.site)} · ` : ''}按发出的月份，等发的按下单月份${older ? ` · 更早或没写日期的 ${older} 条` : ''}`,
    body: `${kbLegend(BL_IDX.map(([, name, c]) => ({ name, c })))}${kbBars({ cols: kbTrim(cols, 6), height: 190 })}`,
    cls: 'kb-chart',
  });
}

/** 右边：给了我们哪些站，每个站买了几条、收了几篇；点一个只看它，再点一下看全部 */
function blSiteRank(g) {
  const per = new Map();
  blLive(g.items).forEach((x) => {
    if (!x.site) return;
    const p = per.get(x.site) || { pub: 0, idx: 0, usd: 0 };
    if (x.state === 'published') p.pub += 1;
    if (x.state === 'published' && x.index?.state === 'yes') p.idx += 1;
    p.usd += blUsd(x);
    per.set(x.site, p);
  });
  const rank = g.sites.map((s) => {
    const p = per.get(s.name);
    return {
      name: s.name, n: s.n, icon: tvIcon(s.name), on: BL.site === s.name, act: `data-bl-rs="${esc(s.name)}"`,
      sub: p ? [p.pub && `收录 ${p.idx}/${p.pub}`, p.usd && blMoney(p.usd)].filter(Boolean).join(' · ') : '',
    };
  });
  return kbPanel({ title: '给了哪些站', sub: BL.site ? '再点一下看全部站' : '每个站买了几条，点一个只看它', body: kbRank(rank, { more: 6 }) });
}

function blBoard() {
  const sc = BL.scope || BL.data;
  if (!sc.totals.count) return '';
  return `<section class="kb bl-board" aria-label="看板">${blTiles(sc.totals, sc.items)}
    <div class="kb-row">${blMonthChart(sc.items)}${blSiteRank(BL.glob || sc)}</div></section>`;
}

const blHead = (lede, acts = '') => `<div class="page-head bl-head"><div class="ph-title"><h1>${blIsFree() ? '免费外链' : '付费外链'}</h1></div>${lede ? `<p class="lede">${lede}</p>` : ''}${acts}</div>`;

function blTabs() {
  const btn = (k, label, n) => `<button data-bl-tab="${k}"${BL.tab === k ? ' class="on" aria-pressed="true"' : ''}>${label}${n ? `<span class="n">${n}</span>` : ''}</button>`;
  if (blIsFree()) return `<div class="seg bl-tabs" role="group" aria-label="看哪一栏">${btn('free', '总表', BL.free?.totals.domains)}${btn('channels', '免费平台', BL.free?.channels_count)}</div>`;
  const d = BL.data;
  return `<div class="seg bl-tabs" role="group" aria-label="看哪一栏">${btn('items', '买过的', d?.totals.count)}${btn('offers', '报价单', d?.offers_count)}</div>`;
}

const BL_SEARCH = (ph) => `<label class="tv-search bl-search"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg><input type="search" data-bl-q value="${esc(BL.q)}" placeholder="${ph}" aria-label="${ph}" autocomplete="off"></label>`;

function blPaint() {
  if (BL.tab === 'offers') return blPaintOffers();
  const d = BL.data;
  const views = BL_VIEWS.map(([k, label]) => `<button data-bl-v="${k}"${BL.view === k ? ' class="on" aria-pressed="true"' : ''}>${label}${d.views[k] && k !== 'all' ? `<span class="n">${d.views[k]}</span>` : ''}</button>`).join('');
  const sites = d.sites.map((s) => `<option value="${esc(s.name)}"${s.name === BL.site ? ' selected' : ''}>${esc(s.name)}（${s.n}）</option>`).join('');
  const siteSel = `<select data-bl-site aria-label="给哪个站"><option value="">全部站</option>${sites}${BL.site && !d.sites.some((s) => s.name === BL.site) ? `<option value="${esc(BL.site)}" selected>${esc(BL.site)}</option>` : ''}</select>`;
  const acts = `<div class="bl-acts-top"><button class="btn small" data-bl-checkall${d.checking ? ' disabled' : ''} title="本机去读每篇已发的文章，看我们的链接还在不在、有没有 nofollow 和 noindex">${d.checking ? '正在核对…' : '核对全部'}</button><button class="btn small primary" data-bl-add>加一条</button></div>`;
  const rows = d.items.map(blRow).join('');
  const empty = !d.items.length ? `<div class="kb-list bl-panel"><div class="empty bl-empty"><b>${BL.view === 'all' && !BL.site ? '还没有外链' : '这一档没有'}</b>${BL.view === 'all' && !BL.site ? '点右上角“加一条”。' : ''}</div></div>` : '';
  const title = BL_VIEWS.find(([k]) => k === BL.view)?.[1] || '全部';
  view.innerHTML = `<div class="bl-page">
    ${blHead(blLede(BL.scope || d), acts)}
    <div class="dv-bar bl-bar">
      <div class="tv-left">${blTabs()}${siteSel}</div>
    </div>
    ${blBoard()}
    <div class="kb-sec bl-sec"><h2>${BL.view === 'all' ? '明细' : esc(title)}<small>${d.items.length}</small></h2><span class="grow"></span>
      ${BL_SEARCH('搜发布站、锚文字、卖家、备注')}<div class="seg" role="group" aria-label="看哪一档">${views}</div></div>
    ${BL.adding ? `<div class="bl-addbox">${blForm(BL.adding, { isNew: true })}</div>` : ''}
    ${rows ? `<div class="kb-list bl-panel"><div class="dm-scroll"><table class="dm-t bl-t">
      <thead><tr><th>发在哪</th><th>质量</th><th>给哪个站</th><th>时间</th><th>Google 收录</th><th>链接核对</th><th class="n">价钱</th></tr></thead>
      <tbody>${rows}</tbody></table></div></div>` : empty}
    <div class="none" data-bl-none hidden>没有对得上的</div>
    ${kbFoot('<p>核对是本机去读文章，看链到我们站的链接在不在、是不是 nofollow、页面有没有写 noindex；不登录，也不提交任何东西。Cloudflare 拦着读不到的，自己点开看过再标“在 / 不在”。</p><p>收录要去 Google 搜 site:文章地址，点“去查”看完回来标。质量没自己填的，用的是报价单上同一个站的数。图上按发出的月份算，等发的按下单的月份；叫停的单不算。</p>')}
  </div>`;
  blBind();
}

// ---------- 一行 ----------
function blQualityCell(x) {
  const q = x.quality || {};
  const main = [q.dr !== undefined && `DR <b>${q.dr}</b>`, q.traffic !== undefined && `${blCount(q.traffic)}`].filter(Boolean).join(' · ');
  const sub = [q.as !== undefined && `AS ${q.as}`, q.ref_domains !== undefined && `${blCount(q.ref_domains)} 引用域`].filter(Boolean).join(' · ');
  const from = x.quality_from ? `来自 ${x.quality_from.vendor || '报价单'} ${x.quality_from.at} 的报价单` : '';
  if (!main && !sub) return '<td class="bl-dim">—</td>';
  return `<td${from ? ` title="${esc(from)}"` : ''}>${main || '—'}${sub ? `<div class="bl-s">${sub}</div>` : ''}</td>`;
}

function blTimeCell(x) {
  if (x.state === 'cancelled') return `<td class="bl-dim">不做了<div class="bl-s">${x.ordered_at ? `${blDay(x.ordered_at)} 下的单` : ''}</div></td>`;
  if (x.state === 'ordered') {
    const w = x.waiting_days;
    return `<td>${x.ordered_at ? `${blDay(x.ordered_at)} 下单` : '没写下单日期'}<div class="bl-s"><span class="now">${w === null ? '等发' : w === 0 ? '今天下的单' : `等了 ${w} 天`}</span></div></td>`;
  }
  const took = x.ordered_at && x.published_at && x.ordered_at !== x.published_at ? blDays(x.ordered_at, x.published_at) : null;
  return `<td>${x.published_at ? `${blDay(x.published_at)} 发出` : '发了，没写日期'}<div class="bl-s">${[blAgo(x.days_live), took !== null && took >= 0 && `下单后 ${took} 天发`].filter(Boolean).join(' · ')}</div></td>`;
}

function blIndexCell(x) {
  if (x.state !== 'published') return '<td class="bl-dim">—</td>';
  const i = x.index;
  const label = i?.state === 'yes' ? '<span class="bl-yes">收了</span>' : i?.state === 'no' ? '<span class="bl-no">没收</span>' : '<span class="bl-dim">没查</span>';
  const when = i?.at ? `${blDay(i.at)} 查${x.index_lag !== null ? ` · 发出后 ${x.index_lag} 天收` : ''}` : '';
  const btns = [
    x.google_url && blExt(x.google_url, '去查', 'bl-mini', 'Google 搜 site:文章地址，搜得到就是收录了'),
    i?.state !== 'yes' && `<button class="bl-mini" data-bl-idx="yes" title="Google 搜得到这篇">收了</button>`,
    i?.state !== 'no' && `<button class="bl-mini" data-bl-idx="no" title="Google 搜不到这篇">没收</button>`,
  ].filter(Boolean).join('');
  return `<td>${label}<div class="bl-s bl-btns">${when ? `<span class="bl-when">${when}</span>` : ''}${btns}</div></td>`;
}

function blLinkCell(x) {
  if (x.state !== 'published') return '<td class="bl-dim">—</td>';
  const c = x.check;
  const recheck = x.article_url ? '<button class="bl-mini" data-bl-check title="本机再读一次这篇文章">核对</button>' : '';
  const manualBtns = (found) => [
    found !== true && '<button class="bl-mini" data-bl-ok="yes" title="自己点开文章看过，链接在">在</button>',
    found !== false && '<button class="bl-mini" data-bl-ok="no" title="自己点开文章看过，链接没了">不在</button>',
  ].filter(Boolean).join('');
  if (x.problem) {
    const undo = x.manual ? '<button class="bl-mini" data-bl-ok="" title="不用自己看的结果了，回到自动核对">改回自动</button>' : '';
    return `<td><span class="bl-bad">${esc(x.problem)}</span><div class="bl-s bl-btns">${recheck}${undo}</div></td>`;
  }
  if (x.manual?.found) return `<td>链接在<div class="bl-s bl-btns"><span class="bl-when">自己看过</span>${recheck}<button class="bl-mini" data-bl-ok="" title="回到自动核对的结果">改回自动</button></div></td>`;
  if (!c) return `<td class="bl-dim">没核对<div class="bl-s bl-btns">${recheck}</div></td>`;
  if (c.blocked) return `<td><span title="文章站挂着防爬验证（${c.http}），本机读不到">被拦了</span><div class="bl-s bl-btns"><span class="bl-when">${blDay(String(c.at).slice(0, 10))}</span>${x.article_url ? blExt(x.article_url, '打开看', 'bl-mini', '自己点开文章，看我们的链接还在不在') : ''}${manualBtns(null)}</div></td>`;
  if (c.error) return `<td><span title="${esc(c.error)}">没读到</span><div class="bl-s bl-btns">${recheck}${manualBtns(null)}</div></td>`;
  const via = c.via ? `（${esc(c.via)}）` : '';
  const tip = [c.anchor && `锚文字：${c.anchor}`, c.href && `链到：${c.href}`, c.links > 1 && `一共 ${c.links} 个链接`].filter(Boolean).join('\n');
  return `<td><span${tip ? ` title="${esc(tip)}"` : ''}>链接在 · ${esc(c.rel || 'dofollow')}</span><div class="bl-s bl-btns"><span class="bl-when">${blDay(String(c.at).slice(0, 10))} 核对${via}</span>${recheck}</div></td>`;
}

function blPriceCell(x) {
  if (x.state === 'cancelled') return `<td class="n bl-dim">${x.price ? `<s>${blMoney(x.price, x.currency)}</s>` : '—'}</td>`;
  const price = x.price === null || x.price === undefined ? '<span class="bl-dim">没记价</span>' : x.price === 0 ? '免费' : blMoney(x.price, x.currency);
  const offer = x.offer_price !== null && x.offer_price !== undefined && x.price !== x.offer_price ? `报价单上现在是 ${blMoney(x.offer_price)}` : '';
  const unpaid = x.paid === 'unpaid' || (x.paid !== 'paid' && x.price);
  const sub = x.paid === 'paid' ? `已付${x.paid_at ? ` ${blDay(x.paid_at)}` : ''}`
    : unpaid ? '<span class="bl-owe">没付</span><button class="bl-mini" data-bl-paid title="记成今天付了">付了</button>'
    : x.price === null || x.price === undefined || x.price === 0 ? '' : '<span class="bl-dim">没记付没付</span>';
  return `<td class="n"${offer ? ` title="${esc(offer)}"` : ''}>${price}<div class="bl-s bl-btns">${sub}</div></td>`;
}

function blRow(x) {
  const hay = [x.id, x.media, x.site, x.anchor, x.vendor, x.channel, x.note, x.article_url].join(' ').toLowerCase();
  const name = `${blIcon(x.media)}<span>${esc(x.media)}</span>`;
  const media = x.article_url ? blExt(x.article_url, name, 'bl-media', `打开文章：${x.article_url}`) : `<span class="bl-media">${name}</span>`;
  const who = [x.vendor, x.id].filter(Boolean).map(esc).join(' · ');
  const anchor = x.anchor ? `“${esc(cutText(x.anchor, 26))}”` : '';
  const target = x.target_url && !/^https?:\/\/(www\.)?[^/]+\/?$/.test(x.target_url) ? x.target_url.replace(/^https?:\/\/(www\.)?/, '') : '';
  const row = `<tr class="bl-r${x.state === 'cancelled' ? ' bl-cancel' : ''}${x.problem ? ' bl-prob' : ''}" data-bl-id="${esc(x.id)}" data-q="${esc(hay)}">
    <td>${media}<div class="bl-s bl-btns"><span${x.note ? ` title="${esc(x.note)}"` : ''}>${who}</span><span class="bl-rowacts"><button class="bl-mini" data-bl-edit title="改这一条（备注、价钱、日期……）">改</button><button class="bl-mini" data-bl-del title="删掉这条（能撤销）">删</button></span></div></td>
    ${blQualityCell(x)}
    <td>${esc(x.site || '—')}<div class="bl-s"${target ? ` title="链到 ${esc(x.target_url)}"` : ''}>${anchor || (target ? esc(cutText(target, 28)) : '')}</div></td>
    ${blTimeCell(x)}${blIndexCell(x)}${blLinkCell(x)}${blPriceCell(x)}
  </tr>`;
  return BL.editing === x.id ? `${row}<tr class="bl-edit" data-bl-for="${esc(x.id)}"><td colspan="7">${blForm(x)}</td></tr>` : row;
}

// ---------- 表单：加一条、改一条 ----------
function blForm(x = {}, { isNew = false } = {}) {
  const own = x.own_quality || {};
  const shown = x.quality || {};
  const v = (k) => esc(x[k] ?? '');
  const inp = (k, label, { type = 'text', ph = '', wide = false, list = '' } = {}) => `<label class="bl-f${wide ? ' wide' : ''}"><span>${label}</span><input name="${k}" type="${type}" value="${v(k)}"${ph ? ` placeholder="${esc(ph)}"` : ''}${type === 'number' ? ' step="0.01" min="0"' : ''}${list ? ` list="${list}"` : ''} autocomplete="off"></label>`;
  // 质量没自己填的，灰字显示报价单上的数（深一点，和一般的提示字区分开）
  const q = (k, label, ph) => {
    const fromOffer = shown[k] !== undefined && own[k] === undefined;
    const hint = fromOffer ? (k === 'traffic' || k === 'ref_domains' ? blCount(shown[k]) : String(shown[k])) : ph;
    return `<label class="bl-f"><span>${label}</span><input name="${k}" value="${esc(own[k] ?? '')}" placeholder="${esc(hint)}"${fromOffer ? ' class="from-offer"' : ''} autocomplete="off"></label>`;
  };
  const sel = (k, label, opts) => `<label class="bl-f"><span>${label}</span><select name="${k}">${opts.map(([val, t]) => `<option value="${val}"${String(x[k] ?? '') === val ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`;
  const lt = own.link_type || '';
  const sites = (BL.data?.sites || []).map((s) => `<option value="${esc(s.name)}">`).join('');
  const vendors = (BL.data?.vendors || []).map((s) => `<option value="${esc(s.name)}">`).join('');
  return `<form class="bl-form" data-bl-form="${isNew ? 'new' : esc(x.id)}" novalidate>
    <div class="bl-fh">${isNew ? '加一条外链' : `改 ${esc(x.id)}`}<span>只有“发在哪”必填。填了文章地址就算已发</span></div>
    <div class="bl-grid">
      ${inp('media', '发在哪个站', { ph: 'techbullion.com' })}
      ${inp('site', '给我们哪个站', { ph: 'demoimg.ai', list: 'blSites' })}
      ${inp('article_url', '文章地址', { ph: 'https://…', wide: true })}
      ${inp('anchor', '锚文字', { ph: 'nano banana' })}
      ${inp('target_url', '链到哪页', { ph: '不填就是首页' })}
      ${inp('ordered_at', '下单', { type: 'date' })}
      ${inp('published_at', '发出', { type: 'date' })}
      ${inp('vendor', '卖家', { list: 'blVendors' })}
      ${inp('channel', '在哪联系', { ph: 'Telegram' })}
      ${inp('price', '价钱（美元）', { type: 'number', ph: '比如 30' })}
      ${sel('paid', '付没付', [['', '没记'], ['paid', '付了'], ['unpaid', '没付']])}
      ${inp('paid_at', '哪天付的', { type: 'date' })}
      ${sel('status', '状态', [['', '正常'], ['cancelled', '不做了']])}
      ${q('dr', 'DR', '0–100')}${q('traffic', '流量', '比如 20K')}${q('as', 'AS', '0–100')}
      <label class="bl-f"><span>链接类型</span><select name="link_type"><option value="">${shown.link_type && !lt ? esc(shown.link_type) : '没写'}</option>${BL_LINK_TYPES.map((t) => `<option${lt === t ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="bl-f wide"><span>备注</span><textarea name="note" rows="2" placeholder="关键词、哪张发票、补发……">${v('note')}</textarea></label>
    </div>
    <datalist id="blSites">${sites}</datalist><datalist id="blVendors">${vendors}</datalist>
    <p class="bl-ferr" hidden></p>
    <div class="bl-fbtns"><button class="btn small primary" type="submit">${isNew ? '记下' : '保存'}</button><button class="btn small" type="button" data-bl-cancel>取消</button>${!isNew && x.quality_from ? `<span class="bl-fnote">质量的灰字是 ${esc(x.quality_from.vendor || '')} ${esc(x.quality_from.at)} 报价单上的，不填就一直跟着报价单</span>` : ''}</div>
  </form>`;
}

function blFormBody(form, x = {}) {
  const fd = new FormData(form);
  const body = {};
  for (const [k, val] of fd.entries()) body[k] = typeof val === 'string' ? val.trim() : val;
  // 刚改成“付了”又没写日期：不传日期，服务端记成今天；本来就是付了的不动
  if (body.paid === 'paid' && !body.paid_at && x.paid !== 'paid') delete body.paid_at;
  return body;
}

async function blSubmit(form) {
  const id = form.dataset.blForm;
  const isNew = id === 'new';
  const x = isNew ? BL.adding || {} : BL.data.items.find((i) => i.id === id) || {};
  const err = form.querySelector('.bl-ferr');
  const btn = form.querySelector('[type=submit]');
  btn.disabled = true;
  try {
    const r = await api(isNew ? '/api/backlinks' : `/api/backlinks/${id}`, { method: 'POST', body: blFormBody(form, x) });
    if (isNew) BL.adding = null;
    else BL.editing = '';
    BL.stale = false;
    toast(isNew ? `记下了 ${r.id}` : `${r.id} 改好了`);
    await blLoad({ quiet: true });
  } catch (e) {
    btn.disabled = false;
    err.hidden = false;
    err.textContent = e.message;
  }
}

function blCloseForm() {
  BL.editing = '';
  BL.adding = null;
  if (BL.stale) {
    BL.stale = false;
    blLoad({ quiet: true });
  } else blPaint();
}

// ---------- 报价单 ----------
/** 中位数（报价单的价钱、DR 用） */
const blMid = (arr) => {
  const v = arr.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!v.length) return null;
  const i = Math.floor(v.length / 2);
  return v.length % 2 ? v[i] : Math.round((v[i - 1] + v[i]) / 2);
};

/** 报价单上面四格：几个站、买过几个、价钱、DR 高的有几个（都从表上直接数） */
function blOfferTiles(d) {
  const list = d.offers;
  const bought = list.filter((o) => o.bought);
  const pub = bought.reduce((a, o) => a + (o.bought.published || 0), 0);
  const idx = bought.reduce((a, o) => a + (o.bought.indexed || 0), 0);
  const usd = list.filter((o) => (o.currency || 'USD') === 'USD' && typeof o.price === 'number').map((o) => o.price);
  const noPrice = list.filter((o) => o.price === null || o.price === undefined).length;
  const dr = list.map((o) => o.dr).filter((x) => typeof x === 'number');
  const up = list.filter((o) => (o.prices || []).length > 1 && o.price > o.prices[o.prices.length - 2].price).length;
  return kbTiles([
    { label: '报价单', value: kbN(list.length), unit: '个站', sub: `${esc(d.vendors.join('、') || '卖家')} · ${esc(blDay(d.updated_at || ''))} 的表` },
    { label: '买过的站', value: kbN(bought.length), unit: '个', meter: kbPct(idx, pub), sub: pub ? `收录 <b>${idx}</b> / ${pub} 篇` : '还没发出来', tip: '这些站上我们买过、已经发出来的文章，Google 收了几篇' },
    { label: '价钱中位数', value: usd.length ? blMoney(blMid(usd)) : '—', sub: usd.length ? [`${blMoney(Math.min(...usd))} – ${blMoney(Math.max(...usd))}`, noPrice && `${noPrice} 个没报价`, up && `${up} 个涨过价`].filter(Boolean).join(' · ') : '表上没有价钱' },
    { label: 'DR 70 以上', value: kbN(dr.filter((x) => x >= 70).length), unit: '个', sub: dr.length ? `DR 中位数 <b>${blMid(dr)}</b>${dr.length < list.length ? ` · ${list.length - dr.length} 个没写` : ''}` : '表上没有 DR' },
  ]);
}

function blPaintOffers() {
  const d = BL.offers;
  const bought = d.offers.filter((o) => o.bought).length;
  const lede = !d.offers.length
    ? '卖家发来的外链表导进来就在这里：每个站的价钱、DR、流量、链接类型，和我们买过几次、收了几篇。让 agent 用 jot backlink offers-import 导。'
    : `<b>${d.offers.length}</b> 个站 · 买过 <b>${bought}</b> 个 · ${esc(blDay(d.updated_at || ''))} 的表`;
  const sorts = BL_SORTS.map(([k, label]) => `<button data-bl-sort="${k}"${BL.sort === k ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`).join('');
  const rows = d.offers.map(blOfferRow).join('');
  view.innerHTML = `<div class="bl-page">
    ${blHead(lede)}
    <div class="dv-bar bl-bar">
      <div class="tv-left">${blTabs()}</div>
    </div>
    ${d.offers.length ? `<section class="kb bl-board" aria-label="看板">${blOfferTiles(d)}</section>` : ''}
    <div class="kb-sec bl-sec"><h2>报价单<small>${d.offers.length}</small></h2><span class="grow"></span>
      ${BL_SEARCH('搜站名、卖家、主题')}<span class="bl-dim bl-sortl">按</span><div class="seg" role="group" aria-label="怎么排">${sorts}</div></div>
    ${rows ? `<div class="kb-list bl-panel"><div class="dm-scroll"><table class="dm-t bl-t bl-ot">
      <thead><tr><th>站</th><th class="n">价钱</th><th class="n">DR</th><th class="n">Ahrefs 流量</th><th class="n">AS</th><th class="n">引用域</th><th>链接</th><th>我们买过</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div></div>` : '<div class="kb-list bl-panel"><div class="empty bl-empty"><b>还没有报价单</b></div></div>'}
    <div class="none" data-bl-none hidden>没有对得上的</div>
    ${kbFoot('<p>DR、流量、AS 是卖家表上抄来的，不是我们自己量的。“我们买过”只算没叫停的单；收录是已发的里面 Google 搜得到几篇。买过的站名字加粗；涨过价的在价钱下面写着原来的价钱。</p>')}
  </div>`;
  blBind();
}

function blOfferRow(o) {
  const b = o.bought;
  const prev = (o.prices || []).length > 1 ? o.prices[o.prices.length - 2] : null;
  const price = o.price === null || o.price === undefined ? '<span class="bl-dim">没报价</span>' : blMoney(o.price, o.currency);
  const sem = o.sem_traffic !== undefined ? `<div class="bl-s">Semrush ${blCount(o.sem_traffic)}</div>` : '';
  const boughtCell = b
    ? `<td><span title="${esc(b.sites.join('、'))}">${b.n} 次 · ${b.sites.length} 个站</span><div class="bl-s">收录 ${b.indexed}/${b.published}${b.last_price ? ` · 上次 ${blMoney(b.last_price)}` : ''}${b.last ? ` · ${blDay(b.last)}` : ''}</div></td>`
    : '<td class="bl-dim">没买过</td>';
  const hay = [o.media, o.vendor, o.theme].join(' ').toLowerCase();
  return `<tr class="bl-r${b ? ' bl-bought' : ''}" data-q="${esc(hay)}">
    <td>${blExt(`https://${o.media}/`, `${blIcon(o.media)}<span>${esc(o.media)}</span>`, 'bl-media', `打开 ${o.media}`)}<div class="bl-s">${esc([o.theme, o.vendor].filter(Boolean).join(' · '))}</div></td>
    <td class="n">${price}${prev ? `<div class="bl-s" title="${esc(o.prices.map((p) => `${p.at} ${blMoney(p.price)}`).join('\n'))}">原来 ${blMoney(prev.price)}</div>` : ''}</td>
    <td class="n">${o.dr ?? '—'}</td>
    <td class="n">${blCount(o.traffic) || '—'}${sem}</td>
    <td class="n">${o.as ?? '—'}</td>
    <td class="n">${blCount(o.ref_domains) || '—'}</td>
    <td>${esc(o.link_type || '—')}</td>
    ${boughtCell}
    <td class="bl-acts">${o.sample_url ? blExt(o.sample_url, '样例', 'bl-mini', '卖家给的一篇已收录的样例文章') : ''}<button class="bl-mini" data-bl-order="${esc(o.media)}" title="记一单：发在这个站">记一单</button></td>
  </tr>`;
}

// ---------- 交互 ----------
function blFilter() {
  const words = BL.q.toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0;
  view.querySelectorAll('tr.bl-r').forEach((tr) => {
    const hit = words.every((w) => tr.dataset.q.includes(w));
    tr.hidden = !hit;
    const edit = tr.nextElementSibling?.classList.contains('bl-edit') ? tr.nextElementSibling : null;
    if (edit) edit.hidden = !hit;
    if (hit) shown++;
  });
  const none = $('[data-bl-none]');
  if (none) none.hidden = shown > 0 || !view.querySelector('tr.bl-r');
}

async function blAct(id, body, done) {
  try {
    await api(`/api/backlinks/${id}`, { method: 'POST', body });
    if (done) toast(done);
    await blLoad({ quiet: true });
  } catch (e) {
    toast(e.message);
  }
}

function blBind() {
  tvIconBind(view);
  const input = $('[data-bl-q]');
  input?.addEventListener('input', () => {
    BL.q = input.value;
    blFilter();
  });
  input?.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !input.value) return;
    ev.preventDefault();
    input.value = '';
    BL.q = '';
    blFilter();
  });
  if (BL.q) blFilter();
  view.querySelectorAll('[data-bl-tab]').forEach((b) => b.addEventListener('click', () => (location.hash = blHref({ tab: b.dataset.blTab }))));
  view.querySelectorAll('[data-bl-v]').forEach((b) => b.addEventListener('click', () => (location.hash = blHref({ view: b.dataset.blV }))));
  view.querySelectorAll('[data-bl-sort]').forEach((b) => b.addEventListener('click', () => (location.hash = blHref({ sort: b.dataset.blSort }))));
  $('[data-bl-site]')?.addEventListener('change', (ev) => (location.hash = blHref({ site: ev.target.value })));
  // 右边“给了哪些站”：点一个只看它，再点一下看全部
  view.querySelectorAll('[data-bl-rs]').forEach((b) => b.addEventListener('click', () => (location.hash = blHref({ site: BL.site === b.dataset.blRs ? '' : b.dataset.blRs }))));
  $('[data-bl-add]')?.addEventListener('click', () => {
    BL.adding = { ordered_at: today(), channel: BL.data?.items.find((x) => x.channel)?.channel || '', vendor: BL.data?.vendors?.[0]?.name || '', site: BL.site };
    BL.editing = '';
    blPaint();
    $('.bl-addbox input[name=media]')?.focus();
  });
  $('[data-bl-checkall]')?.addEventListener('click', async (ev) => {
    ev.currentTarget.disabled = true;
    ev.currentTarget.textContent = '正在核对…';
    try {
      const r = await api('/api/backlinks/check', { method: 'POST' });
      toast(r.started ? `在核对 ${r.count} 篇，读完自动刷新` : '已经在核对了');
    } catch (e) {
      toast(e.message);
    }
  });
  view.querySelectorAll('[data-bl-order]').forEach((b) => b.addEventListener('click', () => {
    const o = BL.offers.offers.find((x) => x.media === b.dataset.blOrder);
    const last = BL.data?.items.find((x) => x.vendor === o?.vendor && x.channel);
    BL.adding = { media: o.media, vendor: o.vendor || '', channel: last?.channel || '', price: o.price ?? '', ordered_at: today(), site: BL.site };
    BL.editing = '';
    BL.q = '';
    location.hash = blHref({ tab: 'items', view: 'all' });
  }));
  view.querySelectorAll('form[data-bl-form]').forEach((f) => {
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      blSubmit(f);
    });
    f.querySelector('[data-bl-cancel]')?.addEventListener('click', blCloseForm);
    f.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        blCloseForm();
      }
      if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
        ev.preventDefault();
        blSubmit(f);
      }
    });
  });
  view.querySelectorAll('tr[data-bl-id]').forEach((tr) => {
    const id = tr.dataset.blId;
    const on = (sel, fn) => tr.querySelectorAll(sel).forEach((el) => el.addEventListener('click', (ev) => {
      ev.preventDefault();
      fn(el);
    }));
    on('[data-bl-edit]', () => {
      BL.editing = BL.editing === id ? '' : id;
      BL.adding = null;
      blPaint();
      view.querySelector(`tr[data-bl-for="${id}"] input[name=media]`)?.focus();
    });
    on('[data-bl-del]', async () => {
      try {
        await api(`/api/backlinks/${id}/delete`, { method: 'POST' });
        await blLoad({ quiet: true });
        toast(`删了 ${id}`, { label: '撤销', fn: () => api(`/api/backlinks/${id}/restore`, { method: 'POST' }).then(() => blLoad({ quiet: true }), (e) => toast(e.message)) });
      } catch (e) {
        toast(e.message);
      }
    });
    on('[data-bl-idx]', (el) => blAct(id, { indexed: el.dataset.blIdx }, el.dataset.blIdx === 'yes' ? `${id} 记成收录了` : `${id} 记成没收录`));
    on('[data-bl-ok]', (el) => blAct(id, { link_ok: el.dataset.blOk }, el.dataset.blOk === 'yes' ? `${id} 记成链接在` : el.dataset.blOk === 'no' ? `${id} 记成链接不在` : `${id} 回到自动核对`));
    on('[data-bl-paid]', () => blAct(id, { paid: 'paid' }, `${id} 记成今天付了`));
    on('[data-bl-check]', async (el) => {
      el.disabled = true;
      el.textContent = '在读…';
      try {
        const r = await api(`/api/backlinks/${id}/check`, { method: 'POST' });
        const c = r.check || {};
        toast(r.problem ? `${id}：${r.problem}`
          : c.last_try ? `${id} 这次没读到，留着 ${blDay(String(c.at).slice(0, 10))} 的结果`
          : c.blocked ? `${id} 被拦了，要自己点开看`
          : c.error ? `${id} 没读到：${c.error}`
          : c.found ? `${id} 链接在` : `${id} 文章里没找到我们的链接`);
        await blLoad({ quiet: true });
      } catch (e) {
        toast(e.message);
        el.disabled = false;
        el.textContent = '核对';
      }
    });
  });
}
