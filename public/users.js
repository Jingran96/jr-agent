// 用户页：#/users/<站>。每天看一个站用的：谁注册了、剩多少积分、付没付钱；每一次付款成功了没有。
// 只有两张表，地址里带着（?tab=pay 是付款记录，?f= 是只看哪种），能收藏、能从别处直接点进来：
// - 注册用户：一个人一行，剩余积分和付款情况就在行里；点一行看这个人的每一次付款、从哪来
// - 付款记录：一次付款一行，成功、付款失败、没付直接标出来；点一行看这个人
// 侧栏点“用户”直接打开上次看的那个站（记在本机浏览器）。时间、站、看哪张表都记着。
// 数据是 /api/users（src/orders.mjs 的 usersBoard）：付款成功的来自 recent_orders，注册和没付成的来自
// docs/supabase-people-shipany.sql 那三个只读函数。客户名字邮箱只在内存里，不存。借用 orders.js 的时间、金额、来源写法。

const US_STEP = 100; // 一次列几行
const US_AGE = 120000; // 两分钟内来回切不重读
const US_RANGES = [['today', '今天'], ['yesterday', '昨天'], ['7', '7 天'], ['30', '30 天']];
const US_STATE = { paid: ['ok', '成功'], failed: ['bad', '付款失败'], unpaid: ['warn', '没付'], open: ['warn', '没付'] };
/** 注册的人付款走到哪：付了 / 下了单没付成 / 没下单 */
const usPay = (s) => (s.orders_paid > 0 ? 'paid' : s.orders_all > 0 ? 'undone' : 'none');
const US_FIL = {
  reg: [['all', '全部', () => true], ['paid', '付了', (s) => usPay(s) === 'paid'], ['undone', '下单没付成', (s) => usPay(s) === 'undone'], ['none', '没下单', (s) => usPay(s) === 'none']],
  pay: [['all', '全部', () => true], ['paid', '成功', (p) => p.state === 'paid'], ['failed', '付款失败', (p) => p.state === 'failed'], ['unpaid', '没付', (p) => p.state === 'unpaid' || p.state === 'open']],
};
const US = {
  site: '', tab: 'reg', fil: 'all', q: '', limit: 0, seq: 0, open: new Set(), cache: new Map(), list: null,
  range: US_RANGES.some(([k]) => k === pref.get('jot.usersRange')) ? pref.get('jot.usersRange') : '7',
};

const usHref = (site, tab = US.tab, fil = 'all') => {
  const q = [tab === 'pay' && 'tab=pay', fil !== 'all' && `f=${fil}`].filter(Boolean).join('&');
  return `#/users/${encodeURIComponent(site)}${q ? `?${q}` : ''}`;
};
const usQuery = () => (US.range === 'today' ? 'days=1' : US.range === 'yesterday' ? `day=${addDays(today(), -1)}` : `days=${US.range}`);
const usKey = () => `${US.site}|${usQuery()}|${today()}`;
const usData = () => US.cache.get(usKey())?.data || null;
const usMail = (x) => String(x.email || '').toLowerCase();

async function renderUsers({ site = '', q = new URLSearchParams() } = {}) {
  state.route = { name: 'users', arg: site || undefined };
  setTab('users');
  if (!site) {
    // 侧栏点进来：打开上次看的站；第一次来打开名单里第一个
    let to = pref.get('jot.usersSite');
    if (!to) {
      view.innerHTML = '<div class="ts-wait">正在读取站点…</div>';
      US.list = (await api('/api/users')).list;
      to = US.list[0]?.domain;
    }
    if (state.route?.name !== 'users') return;
    if (!to) {
      view.innerHTML = '<div class="empty"><b>还没有能看的站</b>站点档案里写了业务库（stats）的站才看得到注册和付款。</div>';
      return;
    }
    const last = pref.get('jot.usersTab') === 'pay' ? 'pay' : 'reg';
    return location.replace(usHref(to, last));
  }
  const tab = q.get('tab') === 'pay' ? 'pay' : 'reg';
  const fil = US_FIL[tab].some(([k]) => k === q.get('f')) ? q.get('f') : 'all';
  if (US.site !== site) {
    US.open.clear();
    US.q = '';
    US.limit = 0;
    scrollTo(0, 0);
  }
  if (US.tab !== tab || US.fil !== fil) US.limit = 0;
  Object.assign(US, { site, tab, fil });
  pref.set('jot.usersTab', tab);
  view.innerHTML = usShell();
  tvIconBind();
  usBind();
  usPaint();
  await usLoad();
}

async function usLoad({ fresh = false } = {}) {
  const key = usKey();
  const hit = US.cache.get(key);
  if (!fresh && hit?.data && Date.now() - hit.at < US_AGE) return;
  const seq = ++US.seq;
  $('.us-body')?.classList.toggle('busy', Boolean(hit?.data));
  const entry = {};
  try {
    entry.data = await api(`/api/users?site=${encodeURIComponent(US.site)}&${usQuery()}${fresh ? '&fresh=1' : ''}`);
  } catch (e) {
    entry.error = e.message;
  }
  if (seq !== US.seq) return;
  // 这次没读到、手上有旧的：旧的留着，说一声
  if (entry.error && hit?.data) {
    $('.us-body')?.classList.remove('busy');
    toast(`没刷新成功：${entry.error}`);
    return;
  }
  if (US.cache.size > 12) US.cache.clear();
  US.cache.set(key, { ...entry, at: Date.now() });
  if (entry.data) US.list = entry.data.list;
  if (state.route?.name !== 'users' || !$('.us')) return;
  const d = entry.data;
  // 地址里写的是项目名、别名：换成域名，下次从侧栏进来也是它
  if (d && d.domain !== US.site) {
    US.site = d.domain;
    US.cache.set(usKey(), { ...entry, at: Date.now() });
    state.route.arg = d.domain;
    usUrl();
    view.innerHTML = usShell();
    tvIconBind();
    usBind();
  }
  if (d) pref.set('jot.usersSite', d.domain);
  $('.us-body')?.classList.remove('busy');
  usPaint();
}

/** 筛选写进地址，不留一串历史 */
function usUrl() {
  history.replaceState(null, '', usHref(US.site, US.tab, US.fil));
  state.pageHash = location.hash;
}

// ---------- 画 ----------

const usSiteBtn = () => `${tvIcon(US.site)}<b>${esc(US.site)}</b>${TS_ICONS.down}`;

function usShell() {
  const tabs = [['reg', '注册用户'], ['pay', '付款记录']];
  return `<div class="dv-page us">
    <header class="us-top">
      <div class="ts-dd">
        <button type="button" class="ts-site" data-us-sites aria-haspopup="true" aria-expanded="false" title="换一个站">${usSiteBtn()}</button>
        <div class="ts-menu ts-sites" data-us-menu hidden></div>
      </div>
      <span class="grow"></span>
      <div class="seg" role="group" aria-label="看哪段时间（北京时间）">${US_RANGES.map(([k, label]) => `<button type="button" data-us-range="${k}"${k === US.range ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`).join('')}</div>
      <button type="button" class="text-btn" data-us-refresh>刷新</button>
    </header>
    <p class="lede us-lede" data-us-lede></p>
    <div class="us-tabs" role="tablist" aria-label="看哪张表">${tabs.map(([k, label]) => `<a role="tab" href="${usHref(US.site, k)}" aria-selected="${k === US.tab}"${k === US.tab ? ' class="on"' : ''}>${label}<em data-us-n="${k}"></em></a>`).join('')}</div>
    <div class="us-bar">
      <div class="seg us-fil" role="group" aria-label="只看哪些" data-us-fil></div>
      <span class="grow"></span>
      <label class="tv-search">${TS_ICONS.search}<input type="search" data-tv-q value="${esc(US.q)}" placeholder="按 / 搜名字、邮箱、${US.tab === 'pay' ? '商品、订单号' : '来源'}" aria-label="搜索" autocomplete="off"></label>
    </div>
    <div class="us-body" data-us-body></div>
  </div>`;
}

const usCount = (list, f) => list.reduce((a, x) => a + (f(x) ? 1 : 0), 0);
const usPays = (list) => ({ paid: usCount(list, US_FIL.pay[1][2]), failed: usCount(list, US_FIL.pay[2][2]), unpaid: usCount(list, US_FIL.pay[3][2]) });

/** 一句话：今天（和昨天）几人注册，付款成功几次、失败几次、没付几次 */
function usLede(d) {
  const t = today();
  const say = (day, label) => {
    const reg = usCount(d.signups, (s) => odDay(s.at) === day);
    const pays = d.payments.filter((p) => odDay(p.at) === day);
    const n = usPays(pays);
    const money = odTally(pays.filter((p) => p.state === 'paid')).money;
    const bits = [
      `成功 <b class="${n.paid ? 'us-ok' : ''}">${tvN(pjNum(n.paid))}</b> 次${n.paid ? `（${tvN(esc(odSum(money)))}）` : ''}`,
      d.people.ok && `失败 <b class="${n.failed ? 'us-bad' : ''}">${tvN(pjNum(n.failed))}</b> 次`,
      d.people.ok && `没付 <b>${tvN(pjNum(n.unpaid))}</b> 次`,
    ].filter(Boolean).join('、');
    return `${label}${d.people.ok ? ` <b>${tvN(pjNum(reg))}</b> 人注册，` : ''}付款${bits}`;
  };
  const days = d.day ? [[d.day, odDayName(d.day)]] : [[t, '今天'], ...(d.days > 1 ? [[addDays(t, -1), '昨天']] : [])];
  return `${days.map(([day, label]) => say(day, label)).join('；')}。`;
}

function usPaint() {
  const box = $('[data-us-body]');
  if (!box) return;
  const hit = US.cache.get(usKey());
  const d = hit?.data;
  const lede = $('[data-us-lede]');
  if (!d) {
    lede.textContent = '';
    $('[data-us-fil]').innerHTML = '';
    document.querySelectorAll('[data-us-n]').forEach((el) => { el.textContent = ''; });
    box.innerHTML = hit?.error ? `<div class="empty"><b>读不到这个站</b>${esc(hit.error)}</div>` : '<div class="ts-wait">正在读取注册和付款…</div>';
    return;
  }
  lede.innerHTML = usLede(d);
  const n = { reg: d.people.ok ? pjNum(d.total_signups) : '–', pay: pjNum(d.payments.length) };
  document.querySelectorAll('[data-us-n]').forEach((el) => { el.textContent = n[el.dataset.usN]; });
  const all = US.tab === 'pay' ? d.payments : d.signups;
  const items = US_FIL[US.tab].filter(([k]) => US.tab !== 'pay' || d.people.ok || k === 'all' || k === 'paid');
  $('[data-us-fil]').innerHTML = US.tab === 'reg' && !d.people.ok ? '' : items.map(([k, label, f]) => `<button type="button" data-us-f="${k}" class="${k}${k === US.fil ? ' on' : ''}"${k === US.fil ? ' aria-pressed="true"' : ''}>${label}<small>${pjNum(usCount(all, f))}</small></button>`).join('');
  box.innerHTML = US.tab === 'pay' ? usPayTable(d) : usRegTable(d);
  tvIconBind(box);
}

/** 装没装好读注册的函数；没装时注册那张表看不了，付款记录只有成功的 */
function usMissing(d) {
  const p = d.people;
  if (p.ok) return '';
  if (p.mksaas) return `${esc(d.domain)} 用的是 mksaas 模板，库里没有订单金额，这里只有飞书付款通知里那些付款成功的。注册了多少人看<a href="#/data/${encodeURIComponent(d.site)}">数据页</a>。`;
  if (p.needs_sql) return `${esc(d.domain)} 的库里还没装读注册用户和失败、没付的单的函数，现在只看得到付款成功的。装上（只读，不动数据）：在那个站的 Supabase → SQL Editor 里执行仓库 <code>docs/supabase-people-shipany.sql</code>（文件开头写着要按站替换的占位，说明见 docs/manual.md 的“用户”）`;
  return `这次没读到注册和没付成的单（${esc(String(p.error || '').slice(0, 120))}），点“刷新”再试。`;
}

/** 按天分组的表：list 已筛过，cols 是表头，row 画一行，sum 写一天的合计 */
function usTable(list, { cls, cols, row, sum, none }) {
  if (!list.length) return `<div class="none us-none">${none}</div>`;
  const lim = Math.max(US.limit, US_STEP);
  const all = new Map();
  for (const x of list) {
    const k = odDay(x.at);
    if (!all.has(k)) all.set(k, []);
    all.get(k).push(x);
  }
  let left = lim;
  const body = [...all].map(([day, rows]) => {
    if (left <= 0) return '';
    const shown = rows.slice(0, left);
    left -= shown.length;
    const dd = parseDate(day);
    const name = odDayName(day);
    return `<section class="us-day" aria-label="${esc(odDayFull(day))}">
      <h3 class="us-dh"><b>${esc(name)}</b><span>${/日$/.test(name) ? '' : `${dd.getMonth() + 1} 月 ${dd.getDate()} 日 `}${OD_WEEK[dd.getDay()]}</span><em>${sum(rows)}</em></h3>
      ${shown.map(row).join('')}
    </section>`;
  }).join('');
  const rest = list.length - lim;
  return `<div class="us-t ${cls}">
    <div class="us-r us-head" aria-hidden="true">${cols.map(([label, c]) => `<span${c ? ` class="${c}"` : ''}>${label}</span>`).join('')}</div>
    ${body}
  </div>${rest > 0 ? `<button type="button" class="btn us-more" data-us-more>再看 ${Math.min(rest, US_STEP)} 行<small>后面还有 ${pjNum(rest)} 行</small></button>` : ''}`;
}

const usWho = (x) => `<span class="us-who"><b>${esc(x.name || (x.email ? x.email.split('@')[0] : '（没有名字）'))}</b><small>${esc(x.email || '')}${x.verified === false ? ' · <i title="站点给完成邮箱验证的人发注册积分，没验证的多半是 0">邮箱没验证</i>' : ''}</small></span>`;
const usPill = (tone, text, tip = '') => `<span class="us-st ${tone}"${tip ? ` title="${esc(tip)}"` : ''}>${text}</span>`;
const usProduct = (x) => [x.product || x.plan || '（没写商品）', x.interval === 'month' ? '月付' : x.interval === 'year' ? '年付' : ''].filter(Boolean).join(' · ');
const usLastState = (s) => ({ completed: 'failed', failed: 'failed', pending: 'open', paid: 'paid' }[s] || 'unpaid');
const usFind = (x) => `${x.name || ''} ${x.email || ''} ${x.product || ''} ${x.plan || ''} ${x.last?.product || ''} ${x.order_no || ''} ${x.provider || ''} ${OD_CH[odChKey(x)] || ''} ${x.channel?.detail || ''} ${x.src?.landing || ''}`.toLowerCase();
const usShown = (all) => {
  const f = US_FIL[US.tab].find(([k]) => k === US.fil)?.[2] || (() => true);
  const q = US.q.trim().toLowerCase();
  return all.filter((x) => f(x) && (!q || usFind(x).includes(q)));
};

function usRowWrap(key, cls, cells, detail) {
  const open = US.open.has(key);
  return `<div class="us-i${open ? ' open' : ''}"><div class="us-r ${cls}" data-us-row="${esc(key)}" role="button" tabindex="0" aria-expanded="${open}">${cells}</div>${open ? detail() : ''}</div>`;
}

// ---------- 注册用户 ----------

/** 付款那一格：付了多少；下了单没付成的写是失败还是没付、要买什么；没下单就淡淡一个字 */
function usPayCell(s) {
  const k = usPay(s);
  if (k === 'none') return '<span class="us-pay none">没下单</span>';
  if (k === 'paid') return `<span class="us-pay">${usPill('ok', '付了')}<span><b>${tvN(esc(odMoney(s.paid_cents, s.paid_currency || 'usd')))}</b>${s.orders_paid > 1 ? `<small>${pjNum(s.orders_paid)} 单</small>` : ''}</span></span>`;
  const [tone, label] = US_STATE[usLastState(s.last?.status)];
  return `<span class="us-pay">${usPill(tone, label, s.last?.product || '')}<span><b>${s.last ? esc(odMoney(s.last.amount, s.last.currency)) : ''}</b>${s.orders_all > 1 ? `<small>下单 ${pjNum(s.orders_all)} 次</small>` : ''}</span></span>`;
}

function usRegTable(d) {
  const miss = usMissing(d);
  if (miss) return `<div class="none us-none">${miss}</div>`;
  const list = usShown(d.signups);
  const row = (s) => usRowWrap(`r|${usMail(s) || s.at}`, usPay(s) === 'paid' ? 'is-paid' : '', `
    <time datetime="${esc(s.at)}">${odTime(s.at)}</time>
    ${usWho(s)}
    <span class="us-num us-cr${s.credits_left === 0 ? (s.verified === false ? ' idle' : ' zero') : ''}">${s.credits_left === null ? '–' : tvN(pjNum(s.credits_left))}</span>
    ${usPayCell(s)}
    <span class="us-num us-gen">${s.tasks ? `${tvN(pjNum(s.tasks))} 次` : '<i>没生成</i>'}</span>
    ${odChTag(s)}`, () => usDetail(d, s, s));
  const table = usTable(list, {
    cls: 'us-reg',
    cols: [['注册时间'], ['用户'], ['剩余积分', 'us-num'], ['付款', 'us-pay'], ['生成', 'us-num us-gen'], ['从哪来', 'od-src']],
    row,
    sum: (rows) => [`${tvN(pjNum(rows.length))} 人`, `付了 ${tvN(pjNum(usCount(rows, (s) => usPay(s) === 'paid')))}`, `下单没付成 ${tvN(pjNum(usCount(rows, (s) => usPay(s) === 'undone')))}`].join(' · '),
    none: US.q || US.fil !== 'all' ? '没有对得上的人' : '这段时间没有人注册',
  });
  const cut = d.truncated_from ? `注册的人太多，只列到 ${esc(odWhen(d.truncated_from))}，更早的没列；总人数是全的。` : '';
  return `${table}<p class="pj-note us-foot">${cut}积分、生成次数、付没付都是现在的情况；时间是北京时间。${esc(dvAge(d.fetched_at))}。</p>`;
}

// ---------- 付款记录 ----------

function usPayTable(d) {
  const miss = usMissing(d);
  const list = usShown(d.payments);
  const byMail = new Map(d.signups.map((s) => [usMail(s), s]));
  const row = (p) => {
    const [tone, label] = US_STATE[p.state] || US_STATE.unpaid;
    const note = p.state !== 'paid' && p.later ? '<small class="us-ok">后来付成了</small>' : p.state === 'open' ? '<small>没打开付款页</small>' : p.state === 'paid' && p.type === 'renew' ? '<small>续费</small>' : '';
    return usRowWrap(`p|${p.order_no || p.id || p.at}`, p.state === 'paid' ? 'is-paid' : '', `
      <time datetime="${esc(p.at)}">${odTime(p.at)}</time>
      <span class="us-res">${usPill(tone, label, `订单状态：${p.status || ''}`)}${note}</span>
      ${usWho(p)}
      <span class="us-prod">${esc(usProduct(p))}</span>
      <span class="us-num us-amt">${p.state === 'paid' ? tvN(esc(odMoney(p.amount, p.currency))) : esc(odMoney(p.amount, p.currency))}</span>
      <span class="us-prov">${esc(p.provider || '')}</span>`, () => usDetail(d, p, byMail.get(usMail(p)) || null));
  };
  const table = usTable(list, {
    cls: 'us-pays',
    cols: [['时间'], ['结果', 'us-res'], ['用户'], ['商品', 'us-prod'], ['金额', 'us-num us-amt'], ['渠道', 'us-prov']],
    row,
    sum: (rows) => {
      const n = usPays(rows);
      const money = odTally(rows.filter((p) => p.state === 'paid')).money;
      return [`成功 ${tvN(pjNum(n.paid))}${n.paid ? `，${tvN(esc(odSum(money)))}` : ''}`, d.people.ok && `失败 ${tvN(pjNum(n.failed))}`, d.people.ok && `没付 ${tvN(pjNum(n.unpaid))}`].filter(Boolean).join(' · ');
    },
    none: US.q || US.fil !== 'all' ? '没有对得上的记录' : `这段时间没有${d.people.ok ? '人下单' : '付款成功的单'}`,
  });
  return `${miss ? `<p class="us-warn">${miss}</p>` : ''}${d.orders.ok ? '' : `<p class="us-warn">这次没读到付款成功的单（${esc(String(d.orders.error).slice(0, 120))}），点“刷新”再试。</p>`}${table}
    <p class="pj-note us-foot">一次付款一行：“没付”是下了单没付钱，“付款失败”是付款渠道说没成功。时间是北京时间。${esc(dvAge(d.fetched_at))}。</p>`;
}

// ---------- 点开一行：这个人的每一次付款，和他的情况 ----------

function usDetail(d, x, person) {
  const mail = usMail(x);
  const recs = (mail ? d.payments.filter((p) => usMail(p) === mail) : x.state ? [x] : []).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const when = (iso) => `${new Date(iso).getMonth() + 1}-${pad(new Date(iso).getDate())} ${odTime(iso)}`;
  const tries = recs.map((p) => {
    const [tone, label] = US_STATE[p.state] || US_STATE.unpaid;
    return `<li><time datetime="${esc(p.at)}">${when(p.at)}</time><span class="us-tp">${esc(usProduct(p))} · ${esc(odMoney(p.amount, p.currency))}${p.provider ? ` · ${esc(p.provider)}` : ''}</span>${usPill(`${tone} sm`, label, `订单状态：${p.status || ''}`)}<code title="订单号">${esc(p.order_no || '')}</code></li>`;
  });
  // 下过单、但不在看的这段时间里（按天看时会有）：至少把最近一单写出来
  if (!tries.length && person?.last) {
    const [tone, label] = US_STATE[usLastState(person.last.status)];
    tries.push(`<li><time datetime="${esc(person.last.at)}">${when(person.last.at)}</time><span class="us-tp">${esc(person.last.product || '')} · ${esc(odMoney(person.last.amount, person.last.currency))}</span>${usPill(`${tone} sm`, label)}</li>`);
  }
  const src = person || x;
  const signup = person?.at || x.signup_at;
  const credits = person?.credits_left ?? x.credits_left ?? null;
  const paidN = person ? person.orders_paid : x.user_paid;
  const facts = odDl([
    ['注册', signup ? `${esc(odWhen(signup))}${person?.verified === false ? ' · 邮箱没验证' : ''}` : ''],
    ['剩余积分', credits === null ? '' : `<b>${tvN(esc(pjNum(credits)))}</b>`],
    ['生成', person ? `${esc(pjNum(person.tasks))} 次` : x.tasks_before !== null && x.tasks_before !== undefined ? `下单前 ${esc(pjNum(x.tasks_before))} 次` : ''],
    ['付过', paidN ? `${esc(pjNum(paidN))} 单${person?.paid_cents ? `，${esc(odMoney(person.paid_cents, person.paid_currency || 'usd'))}` : ''}` : '没付过'],
    ['从哪来', odChTag(src)],
    ['落地页', odLanding(src)],
    ['语言', person?.locale ? esc(person.locale) : ''],
    ['国家', x.country ? esc(odCountry(x.country)) : ''],
  ]);
  return `<div class="us-d"><div><h4>这个人的付款记录</h4>${tries.length ? `<ol class="us-tries">${tries.join('')}</ol>` : '<p class="us-dim">还没下过单</p>'}</div><div><h4>这个人的情况</h4><dl class="us-facts">${facts}</dl></div></div>`;
}

// ---------- 点 ----------

async function usSitesMenu(menu) {
  if (!US.list) {
    menu.innerHTML = '<div class="ts-mnote">正在读取…</div>';
    try {
      US.list = (await api('/api/users')).list;
    } catch (e) {
      menu.innerHTML = `<div class="ts-mnote">读不到站点：${esc(e.message)}</div>`;
      return;
    }
  }
  menu.innerHTML = US.list.map((s) => `<a href="${usHref(s.domain)}"${s.domain === US.site ? ' aria-current="page" class="on"' : ''}>${tvIcon(s.domain)}<span>${esc(s.domain)}</span>${s.paused ? '<small>暂停</small>' : ''}</a>`).join('');
  tvIconBind(menu);
}

function usCloseMenu() {
  const menu = $('[data-us-menu]');
  if (!menu || menu.hidden) return false;
  menu.hidden = true;
  $('[data-us-sites]')?.setAttribute('aria-expanded', 'false');
  return true;
}

function usBind() {
  const root = $('.us');
  const toggle = (el) => {
    const k = el.dataset.usRow;
    if (US.open.has(k)) US.open.delete(k);
    else US.open.add(k);
    const y = el.getBoundingClientRect().top;
    usPaint();
    // 展开收起后，点的那一行留在原来的位置
    const again = [...root.querySelectorAll('[data-us-row]')].find((r) => r.dataset.usRow === k);
    if (again) {
      scrollBy(0, again.getBoundingClientRect().top - y);
      again.focus({ preventScroll: true });
    }
  };
  root.addEventListener('click', (ev) => {
    const t = ev.target.closest('button, a');
    if (t?.dataset.usSites !== undefined) {
      const menu = $('[data-us-menu]');
      if (usCloseMenu()) return;
      menu.hidden = false;
      t.setAttribute('aria-expanded', 'true');
      usSitesMenu(menu);
    } else if (t?.dataset.usRange) {
      US.range = t.dataset.usRange;
      US.limit = 0;
      US.open.clear();
      pref.set('jot.usersRange', US.range);
      root.querySelectorAll('[data-us-range]').forEach((b) => {
        b.classList.toggle('on', b === t);
        b.toggleAttribute('aria-pressed', b === t);
      });
      usPaint();
      usLoad();
    } else if (t?.dataset.usRefresh !== undefined) {
      t.disabled = true;
      usLoad({ fresh: true }).finally(() => { t.disabled = false; });
    } else if (t?.dataset.usF) {
      US.fil = t.dataset.usF;
      US.limit = 0;
      usUrl();
      usPaint();
    } else if (t?.dataset.usMore !== undefined) {
      US.limit = Math.max(US.limit, US_STEP) + US_STEP;
      usPaint();
    } else if (!t) {
      const row = ev.target.closest('[data-us-row]');
      if (row && !String(getSelection?.() || '')) toggle(row);
    }
  });
  root.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && usCloseMenu()) return $('[data-us-sites]')?.focus();
    const row = ev.target.closest?.('[data-us-row]');
    if (!row || ev.target !== row || (ev.key !== 'Enter' && ev.key !== ' ')) return;
    ev.preventDefault();
    toggle(row);
  });
  const input = $('[data-tv-q]', root);
  let timer = 0;
  const search = (v) => {
    US.q = v;
    US.limit = 0;
    usPaint();
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => search(input.value), 120);
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    input.value = '';
    search('');
    input.blur();
  });
}

document.addEventListener('click', (ev) => {
  if (!ev.target.closest?.('[data-us-menu], [data-us-sites]')) usCloseMenu();
});
// 切回这个窗口时，超过两分钟的数重新读一遍
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.route?.name === 'users' && $('.us')) usLoad().catch(() => {});
});
