// 总览：#/overview（侧栏“总览”）。所有站一张总表，一个站一行：业务（注册、成功生成、已付订单）、访客（Plausible、GA4）、
// 搜索（Google、Bing 点击）、外链、客服邮件、待办，最上面一行是全部加起来。点一行进这个站的总表（hub.js）。
// 先拿站点名单画出空表，各数据源分开读（/api/overview/part?src=），哪路先回来先填哪几列，慢的不拖别的列；
// 读不到的那几列写“读不到”，指上去看原因。人数随“隐藏人数”藏起来，涨跌照常显示。
// 页面从上到下：页头一句话（只写数）→ 一排指标格（全部加起来，和表里“全部”那行同一套算法；点一格按那列排）→ 表格放在圆角面板里 → 数据说明。
// 指标格一开始就画好七格（没回来的先放一条灰条），哪路回来填哪格，版面不跳。

const OV = { sites: null, parts: {}, seq: 0, fresh: false, showPaused: false };
const OV_PARTS = ['gsc', 'bing', 'links', 'mail', 'project', 'biz', 'traffic', 'ga4']; // 本机的先读，联网的后读

const ovPair = (p) => (p ? [p.now, p.prev] : [null, null]);
// 日均访客：用 7 天的合计除，不用取整过的日均，这样涨跌和项目页、流量页是同一个百分比；写出来时再取整
const ovDaily = (r) => (r.visitors_days ? ovPair(r.visitors_days).map((v) => (v === null || v === undefined ? null : v / 7)) : ovPair(r.visitors));
/**
 * 每列：part 是哪一路数据，get 给出 [这一段, 前一段]（前一段是 null 不写涨跌），text 换个写法（外链写“收录 / 已发”），
 * sub 是第二行的小字（不写涨跌的列用它），tip 是指上去的说明。inv：越少越好（待回邮件、待办）
 */
const OV_COLS = [
  { key: 'signups', part: 'biz', group: 'biz', label: '注册', get: (r) => ovPair(r.signups), tip: (r) => (r.today?.signups != null ? `今天到现在 ${pjNum(r.today.signups)} 个（UTC）` : '') },
  { key: 'gens', part: 'biz', group: 'biz', label: '成功生成', get: (r) => ovPair(r.generations), tip: (r) => [r.success?.now != null && `成功率 ${pjPct(r.success.now)}`, r.active?.now != null && `日均活跃用户 ${pjNum(r.active.now)}`].filter(Boolean).join('，') },
  { key: 'paid', part: 'biz', group: 'biz', label: '已付订单', get: (r) => ovPair(r.paid), tip: (r) => (r.today?.paid != null ? `今天到现在 ${pjNum(r.today.paid)} 单（UTC）` : '') },
  { key: 'visitors', part: 'traffic', group: 'visit', label: 'Plausible', hint: '日均访客', get: ovDaily, tip: (r) => [r.top && `最多来自 ${r.top.name}（${pjPct(r.top.share)}）`, r.bounce?.now != null && `跳出率 ${pjPct(r.bounce.now)}`, r.today != null && `今天到现在 ${pjNum(r.today)} 人`].filter(Boolean).join('，') },
  { key: 'ga4', part: 'ga4', group: 'visit', label: 'GA4', hint: '活跃用户', get: (r) => ovPair(r.users), tip: (r) => [r.new_users && `新用户 ${pjNum(r.new_users.now)}`, r.sessions && `会话 ${pjNum(r.sessions.now)}`].filter(Boolean).join('，') },
  { key: 'gsc', part: 'gsc', group: 'search', label: 'Google', hint: '点击', get: (r) => ovPair(r.clicks), tip: (r) => [r.impressions && `展示 ${pjNum(r.impressions.now)}`, r.position?.now != null && `平均排名 ${r.position.now.toFixed(1)}`, r.top && `点得最多的词“${r.top}”`].filter(Boolean).join('，') },
  { key: 'bing', part: 'bing', group: 'search', label: 'Bing', hint: '点击', get: (r) => ovPair(r.clicks), tip: (r) => [r.impressions && `展示 ${pjNum(r.impressions.now)}`, r.top && `点得最多的词“${r.top}”`].filter(Boolean).join('，') },
  {
    key: 'links', part: 'links', group: 'links', label: '收录 / 已发', get: (r) => [r.indexed, null],
    text: (r) => `${tvN(pjNum(r.indexed))}<i class="ov-of">/ ${tvN(pjNum(r.published))}</i>`,
    sub: (r) => (r.problems ? `<span class="ov-warn">${r.problems} 条有毛病</span>` : r.ordered ? `${r.ordered} 条等发` : r.not_indexed ? `${r.not_indexed} 条没收录` : ''),
    tip: (r) => [`买过 ${r.count} 条`, r.ordered && `${r.ordered} 条还在等发`, r.not_indexed && `${r.not_indexed} 条已发还没收录`, r.problems && `${r.problems} 条有毛病`, r.unpaid && `${r.unpaid} 条没付钱`, r.spent_cents != null && `花了 ${dmUsd(r.spent_cents)}`].filter(Boolean).join('，'),
  },
  {
    key: 'mail', part: 'mail', group: 'mail', label: '待回', inv: true, get: (r) => [r.pending, null],
    sub: (r) => (r.week_in ? `这周来信 ${r.week_in}` : ''),
    tip: (r) => [r.boxes.join('、'), r.unread && `${r.unread} 封没读`, r.last_in_at && `最近一封来信 ${new Date(r.last_in_at).toLocaleDateString('zh-CN')}`].filter(Boolean).join('，'),
  },
  {
    key: 'todo', part: 'project', group: 'todo', label: '待办', inv: true, get: (r) => [r.open, null],
    sub: (r) => (r.overdue ? `<span class="ov-warn">过期 ${r.overdue} 件</span>` : r.sites > 1 ? `${r.sites} 个站合用` : r.status && r.status.kind !== 'active' ? esc(r.status.label) : ''),
    tip: (r) => [`项目 ${r.name}${r.sites > 1 ? `（${r.sites} 个站合用这些待办）` : ''}`, r.next && `下一件：${r.next.text}${r.next.due ? `（${gsMD(r.next.due)} 到期）` : ''}`, r.last && `最后一次动是 ${gsMD(r.last)}`].filter(Boolean).join('\n'),
  },
];
const OV_GROUPS = [['biz', '业务'], ['visit', '访客'], ['search', '搜索'], ['links', '外链'], ['mail', '客服'], ['todo', '项目']];
const OV_PART_CN = { biz: '业务库', traffic: 'Plausible', ga4: 'GA4', gsc: 'GSC', bing: 'Bing', links: '外链库', mail: '客服邮件', project: '项目和待办' };

/** 某个站在某一路里没有数时，指上去说为什么 */
function ovMissWhy(site, part, p) {
  if (part === 'biz') return site.stats ? `业务库 ${site.stats} 这几天没读到` : '站点档案里没写业务库（stats）';
  if (part === 'traffic') return 'Plausible 里没有这个站';
  if (part === 'ga4') return 'GA4 里没有这个站的媒体资源';
  if (part === 'gsc') return p.missing?.includes(site.domain) ? 'GSC 归档里还没有这个站' : 'GSC 里没有这个站';
  if (part === 'bing') return p.waiting?.includes(site.domain) ? 'Bing 已经接上，还在等第一批数' : 'Bing 归档里没有这个站';
  if (part === 'links') return '没给这个站买过外链';
  if (part === 'mail') return '这个站没有接客服邮箱';
  return '这个站还没归到任何项目里';
}

const ovSortNow = () => {
  try {
    const v = JSON.parse(localStorage.getItem('jot.ovSort') || 'null');
    if (v && OV_COLS.some((c) => c.key === v.key)) return { key: v.key, asc: Boolean(v.asc) };
  } catch {}
  return { key: 'visitors', asc: false };
};
/** 上次排好的顺序：数据还没回来时先照这个排，回来以后不会整张表跳一下 */
const ovLastOrder = () => {
  try {
    const v = JSON.parse(localStorage.getItem('jot.ovOrder') || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

async function renderOverviewBoard({ fresh = false } = {}) {
  state.route = { name: 'overview' };
  setTab('overview');
  const seq = ++OV.seq;
  OV.fresh = fresh;
  if (!$('.ov-page')) {
    view.innerHTML = `<div class="ov-page">
      <div class="page-head"><div class="ph-title"><h1>总览</h1></div><p class="lede ov-lede">正在读取站点名单…</p></div>
      <div class="dv-bar tv-tbar">
        <div class="tv-left"></div>
        <div class="tv-tools"><span class="ov-state" aria-live="polite"></span>${tvHideBtn()}<button class="text-btn" data-ov-refresh>刷新</button></div>
      </div>
      <section class="kb ov-board" aria-label="全部加起来">${ovTiles([])}</section>
      <div class="kb-sec ov-sec"><h2>各站<small class="ov-n"></small></h2><span class="grow"></span>
        <label class="tv-search"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg><input type="search" data-tv-q placeholder="按 / 搜索站点或项目" aria-label="搜索站点或项目" autocomplete="off"></label>
      </div>
      <div class="ov-panel"><div class="ov-wrap"></div></div>
      <div class="none" data-tv-none hidden>没有对得上的站点</div>
      <details class="kb-foot ov-foot"><summary>数据说明</summary><p class="ov-foot-t"></p></details>
    </div>`;
    ovBind();
  }
  let list;
  try {
    list = await api('/api/overview/sites');
  } catch (e) {
    if (seq === OV.seq) {
      $('.ov-board').innerHTML = '';
      $('.ov-wrap').innerHTML = `<div class="empty ov-empty"><b>读不到站点名单</b>${esc(e.message)}</div>`;
    }
    return;
  }
  if (seq !== OV.seq || state.route?.name !== 'overview') return;
  OV.sites = list.sites;
  OV.parts = {};
  if (!OV.sites.length) {
    $('.ov-lede').textContent = '站点档案里还没有站。';
    $('.ov-board').innerHTML = '';
    $('.ov-wrap').innerHTML = '<div class="empty ov-empty"><b>还没有站点</b>到<a href="#/connect?to=sites">接数据</a>页添上你的网站，写上域名就会出现在这里。</div>';
    return;
  }
  ovPaint();
  // 各路分开读，回来一路填一路
  for (const src of OV_PARTS) {
    api(`/api/overview/part?src=${src}${fresh ? '&fresh=1' : ''}`)
      .then((p) => p, (e) => ({ src, status: 'error', why: e.message }))
      .then((p) => {
        if (seq !== OV.seq || state.route?.name !== 'overview') return;
        OV.parts[src] = p;
        ovPaint();
      });
  }
}

function ovBind() {
  const input = $('.ov-page [data-tv-q]');
  input.addEventListener('input', ovFilter);
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    input.value = '';
    ovFilter();
    input.blur();
  });
  $('[data-ov-refresh]').addEventListener('click', (ev) => {
    ev.target.disabled = true;
    renderOverviewBoard({ fresh: true });
  });
  // 点表头或上面的指标格：按那一列排，再点一下倒过来
  const sortBy = (key) => {
    const cur = ovSortNow();
    const next = { key, asc: cur.key === key ? !cur.asc : false };
    try {
      localStorage.setItem('jot.ovSort', JSON.stringify(next));
    } catch {}
    ovPaint();
  };
  $('.ov-board').addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-ov-sort]');
    if (t) sortBy(t.dataset.ovSort);
  });
  const wrap = $('.ov-wrap');
  wrap.addEventListener('click', (ev) => {
    const th = ev.target.closest('[data-ov-sort]');
    if (th) {
      sortBy(th.dataset.ovSort);
      return;
    }
    if (ev.target.closest('[data-ov-paused]')) {
      OV.showPaused = !OV.showPaused;
      ovPaint();
      return;
    }
    // 点一行的空处也进总表（站名本身是链接）
    const tr = ev.target.closest('tr[data-href]');
    if (tr && !ev.target.closest('a')) location.hash = tr.dataset.href;
  });
}

function ovFilter() {
  const q = ($('.ov-page [data-tv-q]')?.value || '').trim().toLowerCase();
  let shown = 0;
  view.querySelectorAll('.ov-table tr[data-q]').forEach((tr) => {
    tr.hidden = Boolean(q) && !tr.dataset.q.includes(q);
    if (!tr.hidden) shown++;
  });
  const none = $('.ov-page [data-tv-none]');
  if (none) none.hidden = !q || shown > 0;
}

/** 一格：这路还在读、读不到、这个站没接、或者数加涨跌 */
function ovCell(site, col) {
  const p = OV.parts[col.part];
  const td = (cls, html, tip = '') => `<td class="ov-c ${cls}"${tip ? tvTitle(tip) : ''}>${html}</td>`;
  if (!p) return td('ov-wait', '<i></i>');
  if (p.status !== 'ok') return td('ov-na', p.status === 'error' ? '<span class="ov-bad">读不到</span>' : '–', `${OV_PART_CN[col.part]}：${p.why}`);
  const r = p.rows?.[site.domain];
  if (!r) return td('ov-na', col.part === 'bing' && p.waiting?.includes(site.domain) ? '<small>等数</small>' : '–', ovMissWhy(site, col.part, p));
  if (r.error) return td('ov-na', '<span class="ov-bad">读不到</span>', `${OV_PART_CN[col.part]}：${r.error}`);
  const [now, prev] = col.get(r);
  const val = col.text ? col.text(r) : now === null || now === undefined ? '–' : tvN(gsBig(Math.round(now)));
  const delta = prev === null || prev === undefined || now === null || now === undefined ? '' : gsDelta({ inv: col.inv }, now, prev);
  const sub = col.sub ? col.sub(r) : '';
  const tip = col.tip ? col.tip(r) : '';
  const zero = !col.text && !now && !prev;
  return td(zero ? 'ov-zero' : '', `<b>${val}</b>${delta || sub ? `<span class="ov-s">${delta || sub}</span>` : ''}`, tip);
}

/**
 * 一列全部加起来：只加读到了的站；前一段要每个站都有数才给（不然涨跌不准，prev 是 null）。待办按项目去重（几个站合用一个项目）。
 * 还没回来是 { wait }，这一路读不到是 { na, why }；rows 是加进来的那些行，指标格拿它再加别的数
 */
function ovSum(col, sites) {
  const p = OV.parts[col.part];
  if (!p) return { wait: true };
  if (p.status !== 'ok') return { na: true, why: p.why || '' };
  const seen = new Set();
  const out = { now: 0, prev: 0, n: 0, rows: [] };
  let hasPrev = true;
  for (const s of sites) {
    const r = p.rows?.[s.domain];
    if (!r || r.error) continue;
    if (col.part === 'project') {
      if (seen.has(r.name)) continue;
      seen.add(r.name);
    }
    const [a, b] = col.get(r);
    if (a === null || a === undefined) continue;
    out.n++;
    out.now += a;
    if (b === null || b === undefined) hasPrev = false;
    else out.prev += b;
    out.rows.push(r);
  }
  if (!hasPrev) out.prev = null;
  return out;
}
const ovAdd = (rows, pick) => rows.reduce((a, r) => a + (Number(pick(r)) || 0), 0);

/** 全部加起来那一行 */
function ovTotal(col, sites) {
  const t = ovSum(col, sites);
  if (t.wait) return '<td class="ov-c ov-wait"><i></i></td>';
  if (t.na || !t.n) return '<td class="ov-c ov-na">–</td>';
  const val = col.key === 'links' ? `${tvN(pjNum(t.now))}<i class="ov-of">/ ${tvN(pjNum(ovAdd(t.rows, (r) => r.published)))}</i>` : tvN(gsBig(Math.round(t.now)));
  const delta = t.prev !== null && !col.text && col.part !== 'mail' && col.part !== 'project' ? gsDelta({ inv: col.inv }, t.now, t.prev) : '';
  return `<td class="ov-c"><b>${val}</b>${delta ? `<span class="ov-s">${delta}</span>` : ''}</td>`;
}

/** Google、Bing 两路合成一格“搜索点击”：两路都回来才写，有一路读不到就只算读到的那路 */
function ovSearchSum(sites) {
  const g = ovSum(OV_COLS.find((c) => c.key === 'gsc'), sites);
  const b = ovSum(OV_COLS.find((c) => c.key === 'bing'), sites);
  if (g.wait || b.wait) return { wait: true };
  const ok = [g, b].filter((t) => !t.na);
  if (!ok.length) return { na: true, why: [g.why, b.why].filter(Boolean).join('；') };
  return {
    now: ok.reduce((a, t) => a + t.now, 0),
    prev: ok.every((t) => t.prev !== null) ? ok.reduce((a, t) => a + t.prev, 0) : null,
    n: ok.reduce((a, t) => a + t.n, 0),
    rows: [],
    g,
    b,
  };
}

/**
 * 上面一排指标格：和“全部”那行同一套加法。六格一开始就画好，这一路还没回来的先放一条灰条、小字和进度条也占着位置，回来了版面不跳。
 * 点一格按那一列排（和点表头一样）
 */
function ovTiles(live) {
  const sort = ovSortNow();
  const N = (n) => tvN(kbN(Math.round(n)));
  const prevTxt = (t) => (t.prev !== null ? `前 7 天 <b>${N(Math.round(t.prev))}</b>` : '');
  const defs = [
    ['signups', '注册', (t) => ({ sub: [prevTxt(t), `今天 <b>${N(ovAdd(t.rows, (r) => r.today?.signups))}</b>`].filter(Boolean).join(' · ') })],
    ['paid', '已付订单', (t) => ({ sub: [prevTxt(t), `今天 <b>${N(ovAdd(t.rows, (r) => r.today?.paid))}</b>`].filter(Boolean).join(' · ') })],
    ['visitors', '日均访客', (t) => ({ sub: prevTxt(t) || '和前 7 天没法比', tip: `Plausible 日均访客；今天到现在 ${kbN(ovAdd(t.rows, (r) => r.today))} 人` })],
    ['gsc', '搜索点击', (t) => {
      const one = (name, x) => (x.na ? `${name} 读不到` : `${name} <b>${N(x.now)}</b>`);
      const chg = (x) => (x.na || x.prev === null ? '' : `，比前 7 天 ${x.now >= x.prev ? '多' : '少'} ${kbPct(Math.abs(x.now - x.prev), x.prev)}%`);
      return {
        sub: `${one('Google', t.g)} · ${one('Bing', t.b)}`,
        tip: `Google、Bing 加起来的点击。Google ${t.g.na ? '读不到' : `${kbN(t.g.now)}${chg(t.g)}`}；Bing ${t.b.na ? '读不到' : `${kbN(t.b.now)}${chg(t.b)}`}`,
      };
    }],
    ['links', '外链收录', (t) => {
      const pub = ovAdd(t.rows, (r) => r.published);
      const bad = ovAdd(t.rows, (r) => r.problems);
      const wait = ovAdd(t.rows, (r) => r.ordered);
      return {
        value: `${N(t.now)}<small>/ ${N(pub)}</small>`,
        meter: kbPct(t.now, pub),
        sub: [`收录率 <b>${kbPct(t.now, pub)}%</b>`, bad && `<span class="over">${bad} 条有毛病</span>`, !bad && wait && `等发 ${wait}`].filter(Boolean).join(' · '),
        tip: `买过的外链里，Google 收录了几条 / 已经发出来几条${wait ? `；还有 ${wait} 条等发` : ''}`,
      };
    }, { meter: 0 }],
    ['mail', '待回客服', (t) => ({
      tone: t.now ? 'now' : 'dim',
      sub: [`这周来信 <b>${N(ovAdd(t.rows, (r) => r.week_in))}</b>`, `没读 ${N(ovAdd(t.rows, (r) => r.unread))}`].join(' · '),
      tip: '各站客服邮箱里等着回的会话',
    })],
  ];
  return kbTiles(defs.map(([key, label, build, hold = {}]) => {
    const col = OV_COLS.find((c) => c.key === key);
    const base = { label, act: `data-ov-sort="${key}"`, on: sort.key === key };
    const how = `点一下，下面的表按这列排`;
    const t = !live.length ? { wait: true } : key === 'gsc' ? ovSearchSum(live) : ovSum(col, live);
    const src = key === 'gsc' ? 'GSC、Bing' : OV_PART_CN[col.part];
    if (t.wait) return { ...base, ...hold, value: '<i class="ov-tw"></i>', sub: '<i class="ov-tw s"></i>', tip: `还在读${src}` };
    if (t.na) return { ...base, ...hold, value: '–', tone: 'dim', sub: `<span class="over">读不到</span> ${esc(src)}`, tip: `${src}：${t.why}` };
    if (!t.n) return { ...base, ...hold, value: '–', tone: 'dim', sub: '没有站接了这一路', tip: how };
    const { tip, ...x } = build(t);
    const chg = t.prev !== null && !col.inv ? kbChg(t.now, t.prev) : '';
    // 提示里带人数：和表格一样挂 data-tv-title，“隐藏人数”开着时不挂 title
    return { ...base, value: N(Math.round(t.now)), chg, ...x, act: `${base.act}${tvTitle([tip, how].filter(Boolean).join('。'))}` };
  }));
}

function ovSortVal(site, key) {
  const col = OV_COLS.find((c) => c.key === key);
  const p = OV.parts[col.part];
  const r = p?.status === 'ok' ? p.rows?.[site.domain] : null;
  if (!r || r.error) return null;
  const v = col.get(r)[0];
  return v === null || v === undefined ? null : v;
}

function ovSorted(sites, { remember = false } = {}) {
  const { key, asc } = ovSortNow();
  const col = OV_COLS.find((c) => c.key === key);
  const last = ovLastOrder();
  const at = (d) => {
    const i = last.indexOf(d);
    return i < 0 ? 1e6 : i;
  };
  // 这一列的数还没回来：照上次的顺序；上次也没有，有业务库的站在前、再按域名
  if (!OV.parts[col.part]) return [...sites].sort((a, b) => at(a.domain) - at(b.domain) || Boolean(b.stats) - Boolean(a.stats) || a.domain.localeCompare(b.domain));
  // 没有数的总排在最后；数一样的按次要的几列（业务库、Plausible）分先后
  const out = [...sites].sort((a, b) => {
    const x = ovSortVal(a, key);
    const y = ovSortVal(b, key);
    if (x === null || y === null) return (x === null) - (y === null) || (ovSortVal(b, 'visitors') ?? -1) - (ovSortVal(a, 'visitors') ?? -1) || a.domain.localeCompare(b.domain);
    return (asc ? x - y : y - x) || (ovSortVal(b, 'visitors') ?? -1) - (ovSortVal(a, 'visitors') ?? -1) || a.domain.localeCompare(b.domain);
  });
  if (remember) {
    try {
      localStorage.setItem('jot.ovOrder', JSON.stringify(out.map((s) => s.domain)));
    } catch {}
  }
  return out;
}

function ovRow(s) {
  const href = `#/site/${encodeURIComponent(s.domain)}`;
  const q = esc(`${s.domain} ${s.project || ''} ${s.stats || ''} ${s.aliases.join(' ')}`.toLowerCase());
  const meta = [s.project && s.project !== s.domain && esc(s.project), s.status === 'paused' && '<span class="ov-paused-tag">暂停</span>'].filter(Boolean).join(' · ');
  return `<tr data-href="${href}" data-q="${q}">
    <th scope="row" class="ov-site"><a href="${href}" title="看 ${esc(s.domain)} 的总表">${tvIcon(s.domain)}<span><b>${esc(s.domain)}</b>${meta ? `<small>${meta}</small>` : ''}</span></a></th>
    ${OV_COLS.map((c) => ovCell(s, c)).join('')}
  </tr>`;
}

function ovPaint() {
  const wrap = $('.ov-wrap');
  if (!wrap || !OV.sites) return;
  const live = OV.sites.filter((s) => s.status !== 'paused');
  const paused = OV.sites.filter((s) => s.status === 'paused');
  const sort = ovSortNow();
  const groups = OV_GROUPS.map(([g, label]) => `<th colspan="${OV_COLS.filter((c) => c.group === g).length}" scope="colgroup">${label}</th>`).join('');
  const heads = OV_COLS.map((c) => {
    const p = OV.parts[c.part];
    const win = p?.status === 'ok' && p.window ? p.window : '';
    const on = sort.key === c.key;
    const tip = `${c.label}${c.hint ? `（${c.hint}）` : ''}${win ? `：${win}` : ''}。点一下按这列排，再点一下倒过来`;
    return `<th scope="col" data-ov-sort="${c.key}" class="${on ? 'on' : ''}" title="${esc(tip)}"${on ? ` aria-sort="${sort.asc ? 'ascending' : 'descending'}"` : ''}><span>${esc(c.label)}${on ? `<i>${sort.asc ? '↑' : '↓'}</i>` : ''}</span>${c.hint ? `<small>${esc(c.hint)}</small>` : ''}</th>`;
  }).join('');
  const total = `<tr class="ov-total"><th scope="row" class="ov-site"><span><b>全部</b><small>${live.length} 个在运营的站</small></span></th>${OV_COLS.map((c) => ovTotal(c, live)).join('')}</tr>`;
  const pausedRows = paused.length
    ? `<tr class="ov-fold"><td colspan="${OV_COLS.length + 1}"><button type="button" class="text-btn" data-ov-paused aria-expanded="${OV.showPaused}">${OV.showPaused ? '收起' : '看看'}暂停的 ${paused.length} 个站</button></td></tr>${OV.showPaused ? ovSorted(paused).map(ovRow).join('') : ''}`
    : '';
  const keepX = $('.ov-wrap')?.scrollLeft || 0;
  wrap.innerHTML = `<table class="ov-table">
    <thead><tr class="ov-g"><th></th>${groups}</tr><tr class="ov-h"><th scope="col">站点<small>点一行看总表</small></th>${heads}</tr></thead>
    <tbody>${total}${ovSorted(live, { remember: true }).map(ovRow).join('')}${pausedRows}</tbody>
  </table>`;
  wrap.scrollLeft = keepX;
  tvIconBind(wrap);
  ovFilter();
  const board = $('.ov-board');
  if (board) board.innerHTML = ovTiles(live);
  const n = $('.ov-n');
  if (n) n.textContent = paused.length ? `${live.length} 个在运营 · ${paused.length} 个暂停` : String(live.length);
  ovLede(live, paused);
}

/** 页头一句话（只写数：几个站、过期的待办、有毛病的外链）和最下面收起来的说明（各列是哪几天） */
function ovLede(live, paused) {
  const P = OV.parts;
  const waiting = OV_PARTS.filter((k) => !P[k]);
  const failed = OV_PARTS.filter((k) => P[k] && P[k].status === 'error');
  const st = $('.ov-state');
  if (st) st.textContent = waiting.length ? `还在读：${waiting.map((k) => OV_PART_CN[k]).join('、')}` : failed.length ? `读不到：${failed.map((k) => OV_PART_CN[k]).join('、')}` : '';
  if (!waiting.length) {
    const b = $('[data-ov-refresh]');
    if (b) b.disabled = false;
  }
  const sum = (part, pick, dedupe = false) => {
    const p = P[part];
    if (p?.status !== 'ok') return null;
    const seen = new Set();
    let n = 0;
    for (const s of live) {
      const r = p.rows?.[s.domain];
      if (!r || r.error) continue;
      if (dedupe) {
        if (seen.has(r.name)) continue;
        seen.add(r.name);
      }
      n += pick(r) || 0;
    }
    return n;
  };
  const over = sum('project', (r) => r.overdue, true);
  const bad = sum('links', (r) => r.problems);
  const lede = $('.ov-lede');
  if (lede) {
    lede.innerHTML = [
      `<b>${live.length}</b> 个站在运营${paused.length ? `、${paused.length} 个暂停` : ''}`,
      '最近 7 天',
      over && `<b class="over">${pjNum(over)}</b> 件待办过期`,
      bad && `<b class="over">${pjNum(bad)}</b> 条外链有毛病`,
    ].filter(Boolean).join(' · ');
  }
  const foot = $('.ov-foot-t');
  if (foot) {
    const wins = OV_PARTS.filter((k) => P[k]?.status === 'ok' && P[k].window).map((k) => `${OV_PART_CN[k]} ${P[k].window}`);
    foot.textContent = `各列用自己数据源的日子：${wins.length ? wins.join('；') : '读完了写在这里'}。业务库按 UTC 分天，Plausible、GA4 按站点时区；GSC 最后两三天还在补数，所以用补完数的 7 天。箭头和再往前 7 天比。上面的格子和“全部”那行一样，只加读到了的站，待办按项目去重（几个站合用一个项目的只算一次）。指上去看细节，“–”是没接，指上去看为什么。点一行看这个站的总表。`;
  }
}
