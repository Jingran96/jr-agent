/* 数据页（业务数据）：注册、活跃、成功生成、已付订单、成功率（按站点的口径，见 DM_RATE）、消耗积分。
   总览照流量页：卡片 / 表格、搜索、隐藏人数、像 GSC 那样勾选看哪几项；单站照 Plausible 和 GSC 的站点页：
   上面六块能勾选的指标和一张大折线，下面是模型用量、积分和订单、注册来源、模型可用性、每天明细几张卡
   （注册来源只有装了来源记录的站才有，没装的不画）。
   数字来自本机的只读脚本（src/sites.mjs），按 UTC 分天；对比只用完整的日子，今天单独标“进行中”。
   时间段多一个“今天”：数字是今天到现在，和昨天 0 点到同一时刻比，大折线换成每小时的（库里有 overview_by 才有）；
   没有的站只把昨天全天放在旁边作参照，不算涨跌（成功率、失败率是比例，照常比）。
   “今天”换成了按天看：两个箭头加日期下拉，能往回看过去某一天（UTC 全天，和前一天全天比），见 dmTime。
   依赖 app.js（esc、api、tvN、dvDays…）和 gsc-site.js（gsSpark、gsPlot、gsDelta…）。 */
'use strict';

// k 是每天那行的键，tk 是一段合计的键（活跃用户每天去重，不能相加，合计给日均）。颜色跟着指标走（data.css 的 gs-<k>）
const DM = [
  { k: 'signups', tk: 'signups', short: '注册', label: '注册', unit: '个注册', cnt: true },
  { k: 'active_users', tk: 'active_avg', short: '活跃用户', label: '活跃用户', sub: '日均', unit: '日均活跃用户', cnt: true },
  { k: 'generations', tk: 'generations', short: '成功生成', label: '成功生成', unit: '次成功生成', cnt: true },
  { k: 'paid_payments', tk: 'paid_payments', short: '已付订单', label: '已付订单', unit: '笔已付订单', cnt: true },
  { k: 'success_rate', tk: 'success_rate', short: '成功率', label: '估算成功率', unit: '估算成功率', pct: true },
  { k: 'credits_used', tk: 'credits_used', short: '消耗积分', label: '消耗积分', unit: '消耗积分', cnt: true },
].map((m) => ({ ...m, col: m.label, axis: m.label }));
const DM_DEFAULT = 'signups,paid_payments';
const DV_CREDIT = { USAGE: '消耗', REFUND: '失败退款', REGISTER_GIFT: '注册赠送', DAILY_CHECK_IN: '每日签到', SUBSCRIPTION_RENEWAL: '订阅续费', PURCHASE_PACKAGE: '购买积分包', MONTHLY_REFRESH: '每月刷新', EXPIRE: '过期', SUBSCRIPTION: '订阅开通', GIFT: '赠送', REWARD: '活动奖励', CHECK_IN: '签到活动', REVOKE: '违规收回', GOOGLE_VIDEO_TRIAL: '视频试用', SIGNUP_VIDEO_TRIAL: '注册送视频试用' };
const DV_NOTE = '按 UTC 分天，比北京时间晚 8 小时。对比只算完整的日子，今天还没过完，单独标“进行中”。';
// 成功率的口径跟着站点走（接口的 basis）：mksaas 模板按退款估算；shipany 模板每个任务都有最终状态，照实算，不是估算
const DM_RATE = {
  refunds: '成功率按退款估算（1 − 退款笔数 ÷ 消耗笔数），不含排除名单里的用户。',
  tasks: '成功率按任务的最终状态算（1 − 失败数 ÷ 任务数，失败和取消算失败，含免费任务），不含排除名单里的用户。',
};
const dmTasks = (s) => s?.basis === 'tasks';
const dmM = (m, s) => (m.k === 'success_rate' && dmTasks(s) ? { ...m, label: '成功率', unit: '成功率', col: '成功率', axis: '成功率' } : m);
// “今天”：库里有按小时汇总的函数（overview_by）的站，和昨天到同一时刻比、画每小时走势；还没有的，只把昨天全天放在旁边作参照
const DM_TODAY_NOTE = '“今天”从 UTC 0 点（北京时间 8 点）算到现在，涨跌都是和昨天 0 点到同一时刻比（模型失败率是比例，和昨天全天比）；走势图是每小时的数，淡的那条是昨天同一小时，最后一个小时还没过完。';
const DM_TODAY_OLD = '库里还没有按小时汇总的函数，只把昨天全天放在旁边作参照、不算涨跌（没过完的一天比整天总会显得在跌），成功率是比例，照常和昨天比。';
/** 今天的说明：有站还没有按小时的数，就点名 */
function dmTodayNote(d, good) {
  const old = good.filter((s) => !s.same_time);
  if (!old.length) return DM_TODAY_NOTE;
  if (old.length === good.length) return `“今天”从 UTC 0 点（北京时间 8 点）算起。${DM_TODAY_OLD}`;
  return `${DM_TODAY_NOTE}${old.map((s) => dmName(d, s.site)).join('、')} 的${DM_TODAY_OLD}`;
}
/** 单站页没开对比时的说明：只说今天怎么算，涨跌和淡线留给“和昨天比” */
const dmTodayPlain = (d) => `“今天”从 UTC 0 点（北京时间 8 点）算到现在${dmHourly(d) ? '，走势图是每小时的数，最后一个小时还没过完' : ''}。要和昨天比，打开右上角的“和昨天比”。`;
const dvHref = (site) => `#/data/${encodeURIComponent(site)}`;

/**
 * 看哪段时间：1 是按天看，其余 7/14/30/90 天。天数和流量页共用一个记忆（app.js 的 dvDays）。
 * 按天看时 state.dmDay 是过去的哪一天（UTC 的 YYYY-MM-DD），null 是今天。它只在内存里：重开窗口回到今天，
 * 免得隔天打开还停在一个旧日子上；在流量页点“今天”或在哪儿换了天数，也回到今天（dvSetDays 清掉）
 */
const DM_PAST_DAYS = 29; // 和 src/sites.mjs 的 PAST_DAYS 一样：按小时的库函数最多取 31 天，还要带上前一天
const dmUtcToday = () => new Date().toISOString().slice(0, 10);
const dmShift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dmDays = () => dvDays();
const dmSetDays = (n) => dvSetDays(n);
/** 正在看的过去某一天；看今天、看几天、或者那天已经超出能看的范围，都是 null */
const dmDay = () => {
  const d = dmDays() === 1 ? state.dmDay : null;
  const t = dmUtcToday();
  return d && d < t && d >= dmShift(t, -DM_PAST_DAYS) ? d : null;
};
function dmSetDay(day) {
  dvSetDays(1);
  state.dmDay = day && day !== dmUtcToday() ? day : null;
}
/** 接口的查询参数：天数，按天看过去某一天时再带上 day */
const dmQ = () => `days=${dmDays()}${dmDay() ? `&day=${dmDay()}` : ''}`;
/** 读回来的数据是不是现在选的这段（换得快时，慢的那次回来就不画了） */
const dmIsCur = (d) => dmDays() === d.days && (dmDay() || null) === (d.day || null);
/** 一天的叫法：今天、昨天，再往前写日期和星期（UTC 的天） */
const dmDayName = (day) => {
  const t = dmUtcToday();
  return day === t ? '今天' : day === dmShift(t, -1) ? '昨天' : `${gsMD(day)} ${gsWeek(day)}`;
};
const dmDayFull = (day) => (day === dmUtcToday() || day === dmShift(dmUtcToday(), -1) ? `${dmDayName(day)} ${gsMD(day)} ${gsWeek(day)}` : dmDayName(day));
/**
 * 时间段：左边按天看（前一天 / 后一天两个箭头，旁边是日期下拉，今天往前 29 天），右边 7/14/30/90 天。
 * 看几天时下拉写“按天看”，箭头从那儿出发：往前是昨天，往后是今天
 */
function dmTime(days) {
  const t = dmUtcToday();
  const cur = days === 1 ? dmDay() || t : null;
  const oldest = dmShift(t, -DM_PAST_DAYS);
  const older = cur ? (cur > oldest ? dmShift(cur, -1) : null) : dmShift(t, -1);
  const newer = cur ? (cur < t ? dmShift(cur, 1) : null) : t;
  const step = (to, dir) => {
    const what = dir < 0 ? '前一天' : '后一天';
    const tip = to ? `${cur ? what : '看'}：${dmDayFull(to)}` : dir < 0 ? `最多往回看 ${DM_PAST_DAYS} 天` : '已经是今天了';
    return `<button type="button" class="dm-dstep" data-dm-day="${to || ''}" aria-label="${what}" title="${esc(tip)}"${to ? '' : ' disabled'}>${chev(dir)}</button>`;
  };
  const list = Array.from({ length: DM_PAST_DAYS + 1 }, (_, i) => dmShift(t, -i));
  const opts = `${cur ? '' : '<option value="" selected disabled hidden>按天看</option>'}${list.map((d) => `<option value="${d}"${d === cur ? ' selected' : ''}>${esc(dmDayName(d))}</option>`).join('')}`;
  return `<div class="dm-dnav${cur ? ' on' : ''}" role="group" aria-label="按天看">
      <span class="dm-dsteps">${step(older, -1)}${step(newer, 1)}</span>
      <select class="dm-dsel" data-dm-day-sel aria-label="看哪一天（按 UTC 分天）" title="按 UTC 分天，比北京时间晚 8 小时；最多往回看 ${DM_PAST_DAYS} 天">${opts}</select>
    </div>
    <div class="seg" role="group" aria-label="看最近几天">${[[7, '7 天'], [14, '14 天'], [30, '30 天'], [90, '90 天']].map(([n, label]) => `<button data-dm-days="${n}"${n === days ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`).join('')}</div>`;
}
/** 过去某一天的说明：总览和单站共用前半句 */
const dmPastNote = (day) => `“${dmDayName(day)}”是 UTC 全天（北京时间那天 8 点到第二天 8 点）。`;
/** 没有按小时的数的站点个名：它们的小走势是这天之前 7 天每天的数 */
const dmNoHours = (d, good) => {
  const old = good.filter((s) => !s.hours);
  return old.length ? `${old.map((s) => dmName(d, s.site)).join('、')} 的库里还没有按小时汇总的函数，小走势是这天之前 7 天每天的数。` : '';
};
/** “今天”时活跃用户就是今天的人数，不是日均 */
const dmSub = (m, days) => (days === 1 ? '' : m.sub || '');
const dmUnit = (m, days) => (days === 1 && m.sub ? m.label : m.unit);
/**
 * 和什么比：一段时间比前一段；“今天”和昨天到同一时刻比。
 * 库里还没有按小时的数时，只把昨天全天放在旁边（没过完的一天比整天会显得在跌），成功率是比例，照常比
 */
/** 和昨天同一时刻比：昨天此时是 0 就只给箭头（旁边写着“昨天此时 0”，不再说“前一段是 0”） */
const dmVsSame = (m, v, b) => (!m.pct && b === 0 && v > 0 ? dvChg(true, '') : gsDelta(m, v, b));

function dmVs(m, s) {
  const v = s.now[m.tk];
  if (s.days !== 1) return gsDelta(m, v, s.prev?.[m.tk]);
  // 过去的某一天：两天都过完了，和前一天全天比
  if (s.day) return s.yesterday ? `${dmVsSame(m, v, s.yesterday[m.tk])}<span class="dv-d">前一天 ${dmBig(m, s.yesterday[m.tk])}</span>` : '<span class="dv-d">没有前一天的数</span>';
  if (s.same_time) return `${dmVsSame(m, v, s.same_time[m.tk])}<span class="dv-d">昨天此时 ${dmBig(m, s.same_time[m.tk])}</span>`;
  const y = s.yesterday?.[m.tk];
  return m.pct ? `<span class="dv-d">比昨天</span> ${gsDelta(m, v, y)}` : `<span class="dv-d">昨天全天 ${dmBig(m, y)}</span>`;
}
/** UTC 的今天过了多久，按数据读出来的那一刻算 */
const dmElapsed = (iso) => {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? '' : `已过 ${t.getUTCHours()} 小时 ${t.getUTCMinutes()} 分`;
};

/** 勾了哪几项：记在本机，至少留一个 */
const dmPick = (key) => {
  const ks = String(gsStore(key, DM_DEFAULT)).split(',');
  const sel = DM.filter((m) => ks.includes(m.k));
  return sel.length ? sel : DM.filter((m) => DM_DEFAULT.split(',').includes(m.k));
};
/** 点一项：勾上或去掉，最后一项不让去 */
function dmToggle(key, k) {
  const keys = new Set(dmPick(key).map((m) => m.k));
  if (keys.has(k)) {
    if (keys.size === 1) {
      toast('至少留一个指标');
      return false;
    }
    keys.delete(k);
  } else keys.add(k);
  gsSave(key, DM.filter((m) => keys.has(m.k)).map((m) => m.k).join(','));
  return true;
}
/** 大数照 GSC 写“万”，人数类的套上隐藏；成功率是百分比 */
const dmBig = (m, v) => (v === null || v === undefined ? '–' : m.pct ? gsPctStr(v) : tvN(gsBig(v)));
/** 卡片和表格里的小走势：一段时间按天；“今天”有按小时的数就按小时（到现在这个小时） */
const dmHourly = (s) => s.days === 1 && s.hours?.today.length;
const dmSeries = (s) => (dmHourly(s) ? s.hours.today.map((r) => ({ ...r, t: r.hour })) : s.rows.map((r) => ({ ...r, t: r.day })));
const dmWhen = (s) => (dmHourly(s) ? (p) => `UTC ${p.t.slice(11, 13)} 时` : undefined);
const dmChk = (sel, attr) => `<div class="gs-mchk" role="group" aria-label="看哪些指标">${DM.map((m) => {
  const on = sel.includes(m);
  return `<button class="gs-mc gs-${m.k}${on ? ' on' : ''}" ${attr}="${m.k}" aria-pressed="${on}"><i class="gs-cb">${on ? GS_ICON.check : ''}</i>${m.short}</button>`;
}).join('')}</div>`;

// ---------- 总览 ----------
let dmOvData = null;
const dmView = () => (gsStore('jot.dvView', 'cards') === 'table' ? 'table' : 'cards');
const dmName = (d, site) => d.domains?.[site] || site;
/** 站点图标：对上了域名才去取 favicon，脚本里的站点名（如 nano-banana）只放首字母 */
const dmIcon = (name) => (name.includes('.') ? tvIcon(name) : `<span class="tv-ic pv-ic" aria-hidden="true"><b>${esc(name[0].toUpperCase())}</b></span>`);
const dmHead = (lede) => `<div class="page-head"><div class="ph-title"><h1>数据</h1></div>${lede ? `<p class="lede">${lede}</p>` : ''}</div>`;

async function renderData({ fresh = false } = {}) {
  state.route = { name: 'data' };
  setTab('data');
  if (!$('.dm-ov')) view.innerHTML = dmHead('正在读取各站点的数据…');
  else $('.dm-ov')?.classList.add('busy');
  let d;
  try {
    d = await api(`/api/data?${dmQ()}${fresh ? '&fresh=1' : ''}`);
  } catch (e) {
    if (state.route?.name === 'data' && !state.route.arg) view.innerHTML = `${dmHead('')}<div class="empty"><b>读不到数据</b>${esc(e.message)}</div>`;
    return;
  }
  if (state.route?.name !== 'data' || state.route.arg || !dmIsCur(d)) return;
  if (!d.sites.length) {
    view.innerHTML = `${dmHead('还没有配置站点。')}<div class="empty"><b>还没有站点</b>在站点的 Supabase 里执行 docs/ 下对应模板的只读 SQL（supabase-stats-reader.sql 或 -shipany.sql），再照 docs/manual.md 里“网站数据”一节接上取数脚本，这里就会出现。</div>`;
    return;
  }
  dmOvData = d;
  dmOvPaint(d);
}

function dmCard(s, d, sel) {
  const name = dmName(d, s.site);
  const pjs = d.projects?.[s.site] || [];
  const q = esc(`${name} ${s.site} ${pjs.join(' ')}`.toLowerCase());
  const top = `<div class="tv-ch">${dmIcon(name)}<b class="tv-dom">${esc(name)}</b>${pjs.length ? `<span class="tv-pj">${esc(pjs.join('、'))}</span>` : ''}</div>`;
  if (s.error) return `<a class="tv-card" href="${dvHref(s.site)}" data-q="${q}">${top}<div class="tv-cerr">读不到：${esc(s.error)}</div></a>`;
  const n = s.now;
  const m0 = sel[0];
  // 选一项：和访客卡片一样一行大数；选几项：并排几列（最多三列一行），每列带颜色标记
  const nums = sel.length === 1
    ? `<div class="tv-cf"><span class="tv-num"><b>${dmBig(m0, n[m0.tk])}</b> ${dmUnit(dmM(m0, s), s.days)}</span>${dmVs(m0, s)}</div>`
    : `<div class="gs-cnums" style="--n:${Math.min(3, sel.length)}">${sel.map((m) => `<div class="gs-cn"><span class="gs-cl"><i class="gs-sw gs-${m.k}"></i>${m.short}${dmSub(m, s.days) ? `（${m.sub}）` : ''}</span><b>${dmBig(m, n[m.tk])}</b>${dmVs(m, s)}</div>`).join('')}</div>`;
  const rest = DM.filter((m) => !sel.includes(m)).map((m) => `${m.short} ${dmBig(m, n[m.tk])}`).join(' · ');
  const today = s.today && s.days !== 1 ? `今天到现在 ${sel.filter((m) => m.cnt).slice(0, 2).map((m) => `${m.short} ${tvN(gsInt(s.today[m.k]))}`).join(' · ') || `注册 ${tvN(gsInt(s.today.signups))}`}` : '';
  const total = s.total_users === null || s.total_users === undefined ? '' : `${s.day ? '到这天' : ''}累计用户 ${tvN(gsBig(s.total_users))}`;
  const foot = [today, total].filter(Boolean).join(' · ');
  return `<a class="tv-card gs-card" href="${dvHref(s.site)}" data-q="${q}">
    ${top}
    ${gsSpark(dmSeries(s), sel, { area: true, when: dmWhen(s) })}
    ${nums}
    ${rest ? `<div class="tv-cs">${rest}</div>` : ''}
    ${foot ? `<div class="tv-cs">${foot}</div>` : ''}
  </a>`;
}

function dmRow(s, d, sel) {
  const name = dmName(d, s.site);
  const pjs = d.projects?.[s.site] || [];
  const q = esc(`${name} ${s.site} ${pjs.join(' ')}`.toLowerCase());
  const sub = [name !== s.site && s.site, ...pjs].filter(Boolean).map(esc).join(' · ');
  const head = `<div class="dv-name"><b>${dmIcon(name)}${esc(name)}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
  if (s.error) return `<a class="dv-row" href="${dvHref(s.site)}" data-q="${q}">${head}<div class="dv-err">读不到：${esc(s.error)}</div></a>`;
  const cells = sel.map((m) => `<div class="dv-cell" data-l="${dmM(m, s).label}${dmSub(m, s.days) ? `（${m.sub}）` : ''}">
      <b>${dmBig(m, s.now[m.tk])}</b>${dmVs(m, s)}
      ${gsSpark(dmSeries(s), [m], { when: dmWhen(s) })}
    </div>`).join('');
  const total = `<div class="dv-cell" data-l="累计用户"><b>${s.total_users === null || s.total_users === undefined ? '–' : tvN(gsBig(s.total_users))}</b>${s.today && s.days !== 1 ? `<span class="dv-d">今天注册 ${tvN(gsInt(s.today.signups))}</span>` : ''}</div>`;
  return `<a class="dv-row" href="${dvHref(s.site)}" data-q="${q}">${head}${cells}${total}</a>`;
}

/** 总览的成功率说明：有按任务算的站就点名，免得和按退款估算的混在一起看 */
function dmRateNote(d, good) {
  const tk = good.filter(dmTasks);
  if (!tk.length) return DM_RATE.refunds;
  if (tk.length === good.length) return DM_RATE.tasks;
  return `${DM_RATE.refunds}${tk.map((s) => dmName(d, s.site)).join('、')} 按任务的最终状态算（失败和取消算失败，含免费任务），不是估算。`;
}

/** 画总览：换勾选的指标只重画，不重新读数据 */
function dmOvPaint(d) {
  const sel = dmPick('jot.dvOvMetrics');
  // 按勾选的第一个次数排（只勾了成功率就按注册排）
  const by = sel.find((m) => m.cnt) || DM[0];
  const good = d.sites.filter((s) => !s.error);
  const sites = [...good].sort((a, b) => (b.now[by.tk] ?? 0) - (a.now[by.tk] ?? 0) || b.now.signups - a.now.signups || dmName(d, a.site).localeCompare(dmName(d, b.site)))
    .concat(d.sites.filter((s) => s.error));
  const rows = good[0]?.rows || [];
  const span = rows.length ? `${gsMD(rows[0].day)} – ${gsMD(rows.at(-1).day)}，UTC` : 'UTC';
  const sum = (k, which) => good.reduce((a, s) => a + (s[which]?.[k] ?? 0), 0);
  const allPrev = good.length && good.every((s) => s.prev);
  const part = (m) => `${m.label} <b>${tvN(gsInt(sum(m.tk, 'now')))}</b>${allPrev ? ` ${dvDelta({ tk: 'v' }, { v: sum(m.tk, 'now') }, { v: sum(m.tk, 'prev') })}` : ''}`;
  const td = good[0]?.today;
  const same = d.days === 1 && good.length && good.every((s) => s.same_time);
  const allY = good.length && good.every((s) => s.yesterday);
  const lede = d.day
    ? `<b>${d.sites.length}</b> 个站点，${esc(dmDayFull(d.day))}全天（UTC）${[DM[0], DM[3], DM[2]].map((m) => `${m.label} <b>${tvN(gsInt(sum(m.tk, 'now')))}</b>${allY ? ` ${dmVsSame(m, sum(m.tk, 'now'), sum(m.tk, 'yesterday'))}` : ''}`).join('，')}${allY ? `，箭头是和前一天（${gsMD(dmShift(d.day, -1))}）全天比` : ''}。按${by.label}排。`
    : same
    ? `<b>${d.sites.length}</b> 个站点，今天 ${gsMD(td.day)} 0:00–${good[0].until}（UTC）${[DM[0], DM[3], DM[2]].map((m) => `${m.label} <b>${tvN(gsInt(sum(m.tk, 'now')))}</b> ${dmVsSame(m, sum(m.tk, 'now'), sum(m.tk, 'same_time'))}`).join('，')}，箭头是和昨天到同一时刻比。按${by.label}排。`
    : d.days === 1
    ? `<b>${d.sites.length}</b> 个站点，今天到现在（UTC ${td ? gsMD(td.day) : ''}，${dmElapsed(good[0]?.fetched_at)}）${[DM[0], DM[3], DM[2]].map((m) => `${m.label} <b>${tvN(gsInt(sum(m.tk, 'now')))}</b>`).join('，')}；昨天全天分别是 ${[DM[0], DM[3], DM[2]].map((m) => tvN(gsInt(sum(m.tk, 'yesterday')))).join('、')}。按${by.label}排。`
    : `<b>${d.sites.length}</b> 个站点，最近 <b>${d.days}</b> 个完整日（${span}）${[DM[0], DM[3], DM[2]].map(part).join('，')}，箭头是和再往前 ${d.days} 天比。按${by.label}排。`;
  const mode = dmView();
  const q = $('[data-tv-q]')?.value || '';
  let body;
  if (mode === 'cards') body = `<div class="tv-grid">${sites.map((s) => dmCard(s, d, sel)).join('')}</div>`;
  else {
    const hd = `<div class="dv-row dv-hd" aria-hidden="true"><span>站点</span>${sel.map((m) => `<span>${m.label}${dmSub(m, d.days) ? `（${m.sub}）` : ''}</span>`).join('')}<span>累计用户</span></div>`;
    body = `<div class="dv-table">${hd}${sites.map((s) => dmRow(s, d, sel)).join('')}</div>`;
  }
  // 档案里还没接业务数据的站：收起来，一个站一个小标签，搜索也搜得到
  const wasOpen = $('.dm-miss')?.open;
  const miss = d.missing?.length ? `<details class="pj-idle tv-fold dm-miss"${wasOpen ? ' open' : ''}><summary>还没接业务数据的 ${d.missing.length} 个站</summary>
      <div class="dm-chips">${d.missing.map((dom) => `<span class="dm-chip" data-q="${esc(dom)}">${tvIcon(dom)}${esc(dom)}</span>`).join('')}</div>
      <p class="pj-note">要接上：在站点的数据库里装只读账号（docs/supabase-stats-reader.sql，shipany 模板用 -shipany.sql），照 docs/manual.md 里“网站数据”一节把这个站加进取数脚本，再在站点档案里给这个站填上 stats。</p>
    </details>` : '';
  const seg = (v, label) => `<button data-dm-view="${v}"${v === mode ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`;
  view.innerHTML = `<div class="dv-page dm-ov" style="--gs-n:${sel.length + 1}">
    ${dmHead(lede)}
    <div class="dv-bar tv-tbar">
      <div class="tv-left"><label class="tv-search"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg><input type="search" data-tv-q value="${esc(q)}" placeholder="按 / 搜索站点或项目" aria-label="搜索站点或项目" autocomplete="off"></label>${tvHideBtn()}${dmChk(sel, 'data-dm-ov-m')}</div>
      <div class="tv-tools"><div class="seg" role="group" aria-label="怎么排">${seg('cards', '卡片')}${seg('table', '表格')}</div>${dmTime(d.days)}<button class="text-btn" data-dv-refresh>刷新</button></div>
    </div>
    ${body}
    <div class="none" data-tv-none hidden>没有对得上的站点</div>
    ${miss}
    ${kbFoot(`<p>${DV_NOTE}${dmRateNote(d, good)}${d.day ? `${dmPastNote(d.day)}涨跌和前一天全天比，小走势是那天每小时的数。${dmNoHours(d, good)}最多往回看 ${DM_PAST_DAYS} 天。` : d.days === 1 ? dmTodayNote(d, good) : ''}${good.length ? esc(dvAge(good[0].fetched_at)) + '。' : ''}</p>`)}
  </div>`;
  tvIconBind();
  dvBind(renderData);
  const input = $('[data-tv-q]');
  input.addEventListener('input', tvFilter);
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    input.value = '';
    tvFilter();
    input.blur();
  });
  view.querySelectorAll('[data-dm-days]').forEach((b) => b.addEventListener('click', () => {
    dmSetDays(Number(b.dataset.dmDays));
    renderData();
  }));
  view.querySelectorAll('[data-dm-day]').forEach((b) => b.addEventListener('click', () => {
    dmSetDay(b.dataset.dmDay);
    renderData();
  }));
  $('[data-dm-day-sel]')?.addEventListener('change', (ev) => {
    dmSetDay(ev.target.value);
    renderData();
  });
  view.querySelectorAll('[data-dm-view]').forEach((b) => b.addEventListener('click', () => {
    gsSave('jot.dvView', b.dataset.dmView);
    dmOvPaint(d);
  }));
  view.querySelectorAll('[data-dm-ov-m]').forEach((b) => b.addEventListener('click', () => {
    if (!dmToggle('jot.dvOvMetrics', b.dataset.dmOvM)) return;
    dmOvPaint(d);
    $(`[data-dm-ov-m="${b.dataset.dmOvM}"]`)?.focus();
  }));
  if (q) tvFilter();
}

// ---------- 单站 ----------
// cmp：要不要对比（格子里的涨跌、图上的淡线、失败率比昨天）。默认关，从别的页进来都重新关上；开着时换站、换时间段不关
// src：注册来源按哪一列看；srcPick：点了哪一行只看它（{k, v}），换站时清掉
// flow：访客流向读回来的（{ key: 站|天数, data | error }），flowSeq 防慢的那次回来盖掉新的，flowFresh 是点了刷新
const DS = { site: null, data: null, seq: 0, models: 'all', money: 'credits', more: {}, cmp: false, src: 'source', srcPick: null, flow: null, flowSeq: 0, flowFresh: false, doubts: null, doubtsSeq: 0, doubtsFresh: false, brief: null, briefTimer: 0 };
const dmCmpLabel = (days) => (days === 1 ? (dmDay() ? '和前一天比' : '和昨天比') : '和前一段比');
const dmCmpTip = (days, on) => `${on ? '点一下关掉对比' : '点一下打开对比'}：${days !== 1 ? `和前 ${days} 天比涨跌` : dmDay() ? '和前一天全天比涨跌，图上加前一天同一小时的淡线' : '和昨天 0 点到同一时刻比涨跌，图上加昨天同一小时的淡线'}`;
const dmCmpBtn = (days) => `<button type="button" class="tv-sw" role="switch" aria-checked="${DS.cmp}" data-dm-cmp title="${esc(dmCmpTip(days, DS.cmp))}"><span class="tv-sw-t" aria-hidden="true"><i></i></span><span class="tv-sw-l">${dmCmpLabel(days)}</span></button>`;
const DM_MARK = '<svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3.5v17M15 3.5v17M3.5 9h17M3.5 15h17"/><rect x="10.6" y="10.6" width="2.8" height="2.8" rx=".7"/></svg>';

function dmShell(site) {
  return `<div class="dm" data-site="${esc(site)}">
    <a class="ts-home" href="#/data" title="回到全部站点，换一个站看">${DM_MARK}<span><b>jr-agent</b><small>${chev(-1)}全部站点</small></span></a>
    <header class="ts-top">
      <div class="ts-who">
        <div class="ts-dd">
          <button class="ts-site" data-dm-sites aria-haspopup="true" aria-expanded="false">${dmIcon(site)}<b>${esc(site)}</b>${TS_ICONS.down}</button>
          <div class="ts-menu ts-sites" data-dm-menu hidden></div>
        </div>
        <h1 class="dm-h">数据</h1>
        <span class="dm-sub"></span>
      </div>
      <div class="ts-ctrl">${tvHideBtn()}<span class="dm-cmp">${dmCmpBtn(dmDays())}</span><span class="dm-days"></span><a class="ts-btn dm-pano" href="#/data" title="这个站的全景、订单、数据、流量、搜索、作品收成一页" hidden>总表</a><a class="ts-btn dm-works" href="#/works/${encodeURIComponent(site)}" title="这个站的用户最近生成了什么">看作品</a><button class="ts-btn" data-dm-refresh>刷新</button></div>
    </header>
    <div class="dm-body"><div class="ts-wait">正在读取…</div></div>
  </div>`;
}

async function renderDataSite(site, { fresh = false } = {}) {
  state.route = { name: 'data', arg: site };
  setTab('data');
  const days = dmDays();
  const seq = ++DS.seq;
  if (!$('.dm:not(.wk)')) DS.cmp = false;
  if ($('.dm:not(.wk)')?.dataset.site !== site) {
    DS.more = {};
    DS.srcPick = null;
    view.innerHTML = dmShell(site);
    tvIconBind();
    dmBind();
    scrollTo({ top: 0 });
  } else $('.dm-body')?.classList.add('busy');
  $('.dm-days').innerHTML = dmTime(days);
  $('.dm-cmp').innerHTML = dmCmpBtn(days);
  let d;
  try {
    d = await api(`/api/data/site?site=${encodeURIComponent(site)}&${dmQ()}${fresh ? '&fresh=1' : ''}`);
  } catch (e) {
    if (seq === DS.seq && state.route?.arg === site) {
      const body = $('.dm-body');
      body.classList.remove('busy');
      body.innerHTML = `<div class="empty"><b>读不到这个站点的数据</b>${esc(e.message)}</div>`;
    }
    return;
  }
  if (seq !== DS.seq || state.route?.name !== 'data' || state.route.arg !== site || !dmIsCur(d)) return;
  DS.site = site;
  DS.data = d;
  if (fresh) DS.flowFresh = DS.doubtsFresh = true;
  dmPaint();
}

function dmPaint() {
  const d = DS.data;
  const root = $('.dm');
  if (!d || !root) return;
  const name = d.domain || d.site;
  const btn = $('[data-dm-sites]', root);
  if (btn.dataset.name !== name) {
    btn.dataset.name = name;
    btn.innerHTML = `${dmIcon(name)}<b>${esc(name)}</b>${TS_ICONS.down}`;
    tvIconBind(btn);
  }
  const pano = $('.dm-pano', root);
  pano.hidden = !d.domain;
  if (d.domain) pano.href = `#/site/${encodeURIComponent(d.domain)}`;
  const range = d.rows.length ? `${gsMD(d.rows[0].day)} – ${gsMD(d.rows.at(-1).day)}` : '';
  $('.dm-sub', root).innerHTML = [
    name !== d.site && esc(d.site),
    d.projects.length && `项目 ${d.projects.map((p) => `<a href="${pjHref(p)}">${esc(p)}</a>`).join('、')}`,
    d.total_users !== null && d.total_users !== undefined && `${d.day ? '到这天' : ''}累计用户 <span${tvTitle(gsInt(d.total_users))}>${tvN(gsInt(d.total_users))}</span>`,
    d.day ? `${esc(dmDayFull(d.day))} 全天（UTC）${DS.cmp ? '，和前一天比' : ''}` : d.days === 1 ? d.today && (d.until ? `今天 ${gsMD(d.today.day)} 0:00–${d.until}（UTC）${DS.cmp ? '，和昨天同一时段比' : ''}` : `今天到现在 ${gsMD(d.today.day)}（UTC，${dmElapsed(d.fetched_at)}）`) : range && `最近 ${d.days} 个完整日 ${range}（UTC）`,
  ].filter(Boolean).join(' · ');
  $('.dm-days', root).innerHTML = dmTime(d.days);
  $('.dm-cmp', root).innerHTML = dmCmpBtn(d.days);
  const excl = !d.excluded.usage_count ? ''
    : dmTasks(d) ? `排除名单里的用户这段时间另有 ${pjNum(d.excluded.usage_count)} 个任务、${pjNum(d.excluded.refund_count)} 个失败，没算进成功率。`
    : `排除名单里的用户这段时间另有 ${pjNum(d.excluded.usage_count)} 笔消耗、${pjNum(d.excluded.refund_count)} 笔退款，没算进成功率。`;
  const body = $('.dm-body', root);
  body.classList.remove('busy');
  body.innerHTML = `
    <section class="ts-card dm-sec dm-brief" data-dm-sec="brief"></section>
    <section class="ts-card dm-main">
      <div class="gs-tiles dm-tiles"></div>
      <div class="gs-chart dm-chart"></div>
    </section>
    <section class="ts-card dm-sec" data-dm-sec="doubts" hidden></section>
    <section class="ts-card dm-sec" data-dm-sec="flow" hidden></section>
    <div class="ts-grid dm-grid">
      <section class="ts-card ts-panel" data-dm-panel="models"></section>
      <section class="ts-card ts-panel" data-dm-panel="money"></section>
    </div>
    <section class="ts-card dm-sec" data-dm-sec="sources" hidden></section>
    <section class="ts-card dm-sec" data-dm-sec="health"></section>
    <section class="ts-card dm-sec" data-dm-sec="fails"></section>
    <section class="ts-card dm-sec" data-dm-sec="daily"></section>
    <p class="pj-note dm-foot">${DV_NOTE}${DM_RATE[dmTasks(d) ? 'tasks' : 'refunds']}${d.day ? dmPastFoot(d) : d.days === 1 ? (DS.cmp ? dmTodayNote(d, [d]) : dmTodayPlain(d)) : ''}${excl}${esc(dvAge(d.fetched_at))}。</p>`;
  dmTiles();
  dmChart();
  dmBriefLoad();
  dmDoubtsLoad();
  dmFlowLoad();
  dmModels();
  dmMoney();
  dmSources();
  dmHealth();
  dmFails();
  dmDaily();
}

/** 单站页看过去某一天时的说明 */
const dmPastFoot = (d) => `${dmPastNote(d.day)}模型用量、积分流水、付费订单也只算这一天；失败原因的库函数只能按最近几天合计，这一天单独看不了。${dmHourly(d) ? '走势图是那天每小时的数。' : '这个站的库里还没有按小时汇总的函数，走势图是这天和之前 7 天每天的数。'}${DS.cmp ? '涨跌和前一天全天比。' : '要和前一天比，打开右上角的“和前一天比”。'}`;

/** 六块指标：点一块勾上或去掉，勾上的填那项的颜色，折线跟着变 */
function dmTiles() {
  const d = DS.data;
  const sel = dmPick('jot.dvMetrics');
  $('.dm-tiles').innerHTML = DM.map((m0) => {
    const m = dmM(m0, d);
    const on = sel.includes(m0);
    const v = d.now[m.tk];
    const y = d.yesterday?.[m.tk];
    const same = d.days === 1 && d.same_time;
    const prev = !DS.cmp ? ''
      : d.day
      ? `${d.yesterday ? dmVsSame(m, v, y) : ''}<span class="gs-tp">前一天 ${dmBig(m, y)}</span>`
      : same
      ? `${dmVsSame(m, v, d.same_time[m.tk])}<span class="gs-tp">昨天到 ${d.until} ${dmBig(m, d.same_time[m.tk])}</span>`
      : d.days === 1
      ? `${m.pct ? gsDelta(m, v, y) : ''}<span class="gs-tp">昨天全天 ${dmBig(m, y)}</span>`
      : d.prev ? `${gsDelta(m, v, d.prev[m.tk])}<span class="gs-tp">前 ${d.days} 天 ${dmBig(m, d.prev[m.tk])}</span>` : '<span class="gs-tp">没有更早的数据可比</span>';
    return `<button class="gs-tile gs-${m.k}${on ? ' on' : ''}" data-dm-m="${m.k}" aria-pressed="${on}">
      <span class="gs-tl"><i class="gs-cb">${on ? GS_ICON.check : ''}</i>${m.label}${dmSub(m, d.days) ? `<small>（${m.sub}）</small>` : ''}</span>
      <b${m.cnt ? tvTitle(gsInt(v)) : ''}>${dmBig(m, v)}</b>
      ${prev ? `<span class="gs-td">${prev}</span>` : ''}
      ${d.today && d.days !== 1 ? `<span class="gs-td dm-today">今天到现在 ${dmBig(m, d.today[m.k])}</span>` : same && DS.cmp ? `<span class="gs-td dm-today">昨天全天 ${dmBig(m, y)}</span>` : ''}
    </button>`;
  }).join('');
}

/** 大折线：完整的日子连实线，到今天那段是虚线。只勾一项时画刻度、线下填色；勾几项时各按自己的高低画，不画两套刻度 */
function dmChart() {
  const d = DS.data;
  const box = $('.dm-chart');
  if (!d || !box) return;
  const sel = dmPick('jot.dvMetrics').map((m) => dmM(m, d));
  if (dmHourly(d)) return dmHourChart(box, d, sel);
  const series = [...d.rows, ...(d.today ? [d.today] : [])].map((r) => ({ ...r, t: r.day }));
  gsPlot(box, {
    series,
    sel,
    inc: d.today && !d.day ? d.rows.length : -1, // 过去的某一天已经过完了，不画虚线
    maxAxes: 1,
    area: true,
    key: (p) => `${gsDay(p.t)} ${gsWeek(p.t)}`,
    xl: gsXLabels({ series, unit: 'day' }),
    partial: '今天，还没过完',
    dashNote: '虚线：今天，还没过完',
  });
}

/**
 * 按天看的走势：UTC 0–23 时每小时一个点，实线是这一天，开了对比再加一条淡的前一天同一小时。
 * 看今天时现在这个小时还没过完，画虚线；过去的某一天整天都过完了，不画
 */
function dmHourChart(box, d, sel) {
  const name = d.day ? dmDayName(d.day) : '今天';
  const before = d.day ? '前一天' : '昨天';
  const slots = (rows) => Array.from({ length: 24 }, (_, h) => {
    const r = rows.find((x) => Number(x.hour.slice(11, 13)) === h);
    return r ? { ...r, t: h } : { t: h };
  });
  const hh = (h) => `${String(h).padStart(2, '0')}:00`;
  gsPlot(box, {
    series: slots(d.hours.today),
    prev: DS.cmp && d.hours.yesterday.length ? slots(d.hours.yesterday) : null,
    sel,
    inc: d.day ? -1 : d.hours.today.length - 1,
    maxAxes: 1,
    area: true,
    key: (p) => `${name} ${hh(p.t)}–${hh(p.t + 1)} UTC（北京 ${(p.t + 8) % 24}–${(p.t + 9) % 24} 时）`,
    prevKey: (p) => `${before} ${hh(p.t)}–${hh(p.t + 1)}`,
    xl: [0, 4, 8, 12, 16, 20, 23].map((h) => `<span style="left:${((h / 23) * 100).toFixed(2)}%"${h === 0 ? ' class="l"' : h === 23 ? ' class="r"' : ''}>${hh(h)}</span>`).join(''),
    partial: '这个小时还没过完',
    dashNote: '虚线：这个小时还没过完',
    prevNote: `淡的是${before}同一小时`,
  });
}

const dmTabs = (panel, tabs, cur) => `<nav class="ts-tabs">${tabs.map(([k, label]) => `<button data-dm-tab="${panel}:${k}"${k === cur ? ' class="on"' : ''}>${label}</button>`).join('')}</nav>`;
const dmMore = (key, n, limit) => (n > limit ? `<div class="ts-pf"><button class="ts-more" data-dm-more="${key}">${TS_ICONS.expand}${DS.more[key] ? '收起' : `展开全部 ${n} 个`}</button></div>` : '');
const dmPct = (v, total) => (total ? `${Number(Math.min(100, (v / total) * 100).toFixed(1))}` : '–');

// 任务的种类（脚本给的 kind，就是任务表的 media_type）：3D 站（demo3d）还有 3D 模型和模型导出、后处理；
// 音乐站（demosong2）是 music，建 Suno 歌手人设是 music-persona
const DM_KIND = { image: '图片', video: '视频', model: '3D 模型', model_export: '模型导出', music: '音乐', 'music-persona': '歌手人设' };

/** 模型用量：照 Plausible 的排行，底条是任务数。不止一种任务时分页签，“全部”里给少数那几种标上种类 */
function dmModels() {
  const d = DS.data;
  const el = $('[data-dm-panel="models"]');
  const sumOf = (k) => d.models.reduce((a, x) => a + (x.kind === k ? x.tasks : 0), 0);
  const kinds = [...new Set(d.models.map((x) => x.kind))].sort((a, b) => sumOf(b) - sumOf(a));
  if (DS.models !== 'all' && !kinds.includes(DS.models)) DS.models = 'all';
  const kindName = (k) => DM_KIND[k] || k;
  const tabs = [['all', '全部'], ...(kinds.length > 1 ? kinds.map((k) => [k, kindName(k)]) : [])];
  const rows = d.models.filter((x) => DS.models === 'all' || x.kind === DS.models);
  const total = rows.reduce((a, x) => a + x.tasks, 0);
  const max = Math.max(1, ...rows.map((x) => x.tasks));
  const shown = DS.more.models ? rows : rows.slice(0, 9);
  const list = shown.map((x) => `<div class="ts-row" title="${esc(`${mdlName(d.model_names, x.model)}${mdlName(d.model_names, x.model) !== x.model ? `（库里叫 ${x.model}）` : ''}：任务 ${gsInt(x.tasks)}，产出 ${gsInt(x.outputs)}，有量的天数 ${x.days_active}`)}">
      <div class="ts-rn"><i class="ts-bar" style="width:${Math.max(0.5, (x.tasks / max) * 100).toFixed(1)}%"></i><span class="ts-lab">${esc(mdlName(d.model_names, x.model))}${DS.models === 'all' && kinds.length > 1 && x.kind !== kinds[0] ? `<span class="dm-kind">${esc(kindName(x.kind))}</span>` : ''}</span></div>
      <span class="ts-rv">${tvN(gsInt(x.tasks))}</span><span class="ts-rp">${dmPct(x.tasks, total)}</span>
    </div>`).join('');
  el.innerHTML = `<div class="ts-ph"><h3>模型用量</h3>${tabs.length > 1 ? dmTabs('models', tabs, DS.models) : ''}</div>
    <div class="ts-pb">${rows.length ? `<div class="ts-rh"><span>模型（${d.day ? esc(dmDayName(d.day)) : d.days === 1 ? '今天' : '含今天'}）</span><span>成功任务</span><span>%</span></div>${list}` : '<div class="ts-empty">这段时间没有成功生成的任务</div>'}</div>
    ${dmMore('models', rows.length, 9)}`;
}

/** 积分流水和付费订单：一张卡两个标签 */
function dmMoney() {
  const d = DS.data;
  const el = $('[data-dm-panel="money"]');
  el.dataset.tab = DS.money;
  let head;
  let list;
  if (DS.money === 'credits') {
    const rows = [...d.credits].sort((a, b) => Math.abs(b.credits) - Math.abs(a.credits));
    const max = Math.max(1, ...rows.map((x) => Math.abs(x.credits)));
    head = `<div class="ts-rh"><span>类型（${d.day ? esc(dmDayName(d.day)) : d.days === 1 ? '今天' : '含今天'}，所有用户）</span><span>积分</span><span>笔数</span></div>`;
    list = rows.map((x) => `<div class="ts-row">
        <div class="ts-rn"><i class="ts-bar page" style="width:${Math.max(0.5, (Math.abs(x.credits) / max) * 100).toFixed(1)}%"></i><span class="ts-lab">${esc(DV_CREDIT[x.type] || x.type)}</span></div>
        <span class="ts-rv"${tvTitle(gsInt(x.credits))}>${x.credits > 0 ? '+' : x.credits < 0 ? '−' : ''}${tvN(gsBig(Math.abs(x.credits)))}</span><span class="ts-rp">${tvN(gsInt(x.tx_count))}</span>
      </div>`).join('');
  } else {
    const rows = [...d.payments].sort((a, b) => b.paid - a.paid || b.payments - a.payments);
    const max = Math.max(1, ...rows.map((x) => x.payments));
    // mksaas 写 one_time，shipany 写 one-time，续费单是 renew
    const type = (t) => ({ subscription: '订阅', one_time: '一次性', 'one-time': '一次性', renew: '续费' })[t] || t;
    head = `<div class="ts-rh"><span>类型 · 状态（${d.day ? esc(dmDayName(d.day)) : d.days === 1 ? '今天' : '含今天'}）</span><span>订单数</span></div>`;
    list = rows.map((x) => `<div class="ts-row">
        <div class="ts-rn"><i class="ts-bar${x.paid ? ' dev' : ''}" style="width:${Math.max(0.5, (x.payments / max) * 100).toFixed(1)}%"></i><span class="ts-lab">${esc(type(x.type))} · ${esc(x.status)}${x.paid ? '' : '<span class="dm-kind dm-unpaid">没付</span>'}</span></div>
        <span class="ts-rv">${tvN(gsInt(x.payments))}</span>
      </div>`).join('');
  }
  const n = DS.money === 'credits' ? d.credits.length : d.payments.length;
  el.innerHTML = `<div class="ts-ph"><h3>${DS.money === 'credits' ? '积分流水' : '付费订单'}</h3>${dmTabs('money', [['credits', '积分流水'], ['pays', '付费订单']], DS.money)}</div>
    <div class="ts-pb">${n ? head + list : `<div class="ts-empty">这段时间没有${DS.money === 'credits' ? '积分流水' : '订单'}</div>`}</div>`;
}

/** 模型可用性：失败率是主角，偏高的标出来；没有任务记录的模型收在最后 */
function dmHealth() {
  const d = DS.data;
  const el = $('[data-dm-sec="health"]');
  const h = d.health;
  const how = `<details class="dm-how"><summary>怎么算的</summary></details>`;
  const why = `<p class="dm-howp" hidden>失败率 = 失败 ÷（完成 + 失败），按每个任务的最终结果算（自动重试后仍失败才算失败），不含还没结束的任务和排除名单里的用户${h?.excluded ? `（他们这段时间另有 ${pjNum(h.excluded)} 个任务）` : ''}。${dmTasks(d) ? '这个站每个生成任务都在任务表（ai_task）里有最终状态，失败和取消都算失败，<b>记录覆盖</b>应该都是 100%。' : '数据来自任务表（api_generation），不是每个请求都会进这张表。<b>记录覆盖</b> = 任务表里完成的 ÷ 作品表里这个模型实际成功的任务数（这一段加今天）：接近 100% 时失败率才代表全部请求，偏低说明多数请求没被记录；“没有记录”的模型失败时只留下一笔不带模型的退款，分不出来。'}失败率 20% 以上、失败 5 个以上的标“偏高”。</p>`;
  const title = (n) => `<div class="ts-ph"><h3>模型可用性${n ? `<b>${n}</b>` : ''}</h3>${how}</div>${why}`;
  if (!h || h.error) {
    el.innerHTML = `${title(0)}<div class="ts-empty">${h?.error ? `读不到：${esc(h.error)}` : '这个站点没有按模型的任务记录'}</div>`;
    return dmHowBind(el);
  }
  const tracked = h.models.filter((m) => m.tracked !== false);
  const untracked = h.models.filter((m) => m.tracked === false);
  if (!h.models.length) {
    el.innerHTML = `${title(0)}<div class="ts-empty">这段时间没有任务记录</div>`;
    return dmHowBind(el);
  }
  const rate = (t) => (t && t.fail_rate !== null && t.fail_rate !== undefined ? pjPct(t.fail_rate) : '–');
  const delta = (m) => {
    if (!m.prev || m.prev.fail_rate === null || m.now.fail_rate === null) return '<span class="dv-d">–</span>';
    const pts = (m.now.fail_rate - m.prev.fail_rate) * 100;
    return Math.abs(pts) < 0.05 ? DV_FLAT : dvChg(pts > 0, `${Math.abs(pts).toFixed(1)} 个点`, true); // 失败率涨了是变差
  };
  const cover = (m) => (m.generated === null || m.generated === undefined ? '–' : `${m.coverage > 1 ? '100%+' : pjPct(m.coverage)}<small>${pjNum(m.now.completed + m.today.completed)} / ${pjNum(m.generated)}</small>`);
  const hot = (m) => m.now.fail_rate >= 0.2 && m.now.failed >= 5;
  const shown = DS.more.health ? tracked : tracked.slice(0, 10);
  const tcol = d.days !== 1;
  const cmp = DS.cmp;
  const row = (m) => (m.tracked === false
    ? `<tr><td>${mdlHtml(d.model_names, m.model)}</td><td><span class="dv-d">没有记录</span></td>${'<td class="n">–</td>'.repeat(3 + (cmp ? 1 : 0) + (tcol ? 1 : 0))}<td class="n">${cover(m)}</td></tr>`
    : `<tr><td>${mdlHtml(d.model_names, m.model)}</td>
      <td><span class="dm-rate"><span class="dm-rbar"><i style="width:${m.now.fail_rate ? Math.max(1, m.now.fail_rate * 100).toFixed(1) : 0}%"></i></span><b>${rate(m.now)}</b>${hot(m) ? '<span class="dm-hot">偏高</span>' : ''}</span></td>
      ${cmp ? `<td class="n">${delta(m)}</td>` : ''}
      <td class="n">${tvN(pjNum(m.now.failed))}</td><td class="n">${tvN(pjNum(m.now.completed))}</td><td class="n">${tvN(pjNum(m.now.pending))}</td>
      ${tcol ? `<td class="n">${m.today.completed + m.today.failed ? `${rate(m.today)}<small>${pjNum(m.today.failed)} / ${pjNum(m.today.completed + m.today.failed)}</small>` : '–'}</td>` : ''}
      <td class="n">${cover(m)}</td></tr>`);
  const rest = DS.more.health ? untracked : [];
  el.innerHTML = `${title(h.models.length)}
    <div class="dm-scroll"><table class="dm-t">
      <thead><tr><th>模型</th><th>失败率</th>${cmp ? `<th class="n">${tcol ? `比前 ${d.days} 天` : d.day ? '比前一天' : '比昨天'}</th>` : ''}<th class="n">失败</th><th class="n">完成</th><th class="n">未结束</th>${tcol ? '<th class="n">今天到现在</th>' : ''}<th class="n">记录覆盖</th></tr></thead>
      <tbody>${[...shown, ...rest].map(row).join('')}</tbody>
    </table></div>
    ${tracked.length > 10 || untracked.length ? `<div class="dm-pf"><button class="ts-more" data-dm-more="health">${TS_ICONS.expand}${DS.more.health ? '收起' : `展开全部${untracked.length ? `（含 ${untracked.length} 个没有任务记录的）` : ''}`}</button></div>` : ''}`;
  dmHowBind(el);
}
/** 失败原因：库里记的原话按意思归成几类（服务端 failReasons），失败多的在上；每类下面列原话，模型写网站上的叫法 */
function dmFails() {
  const d = DS.data;
  const el = $('[data-dm-sec="fails"]');
  if (!el) return;
  const f = d.fails;
  if (f?.past) {
    el.innerHTML = `<div class="ts-ph"><h3>失败原因</h3></div><div class="ts-empty">失败原因只能看今天和最近 7 / 14 / 30 / 90 天：库里的函数按“最近几天”合计，分不出单独的一天。各模型这天失败了多少，看上面的模型可用性。</div>`;
    return;
  }
  // 作品页能看失败任务的站（shipany，接了作品），给个入口直接看那些失败的任务
  const go = dmTasks(d) && !d.works_off ? `<a class="ts-btn dm-fgo" href="${wkHref(d.site, 'failed')}">在作品页看失败的任务</a>` : '';
  const how = '<details class="dm-how"><summary>怎么算的</summary></details>';
  const why = `<p class="dm-howp" hidden>原因是任务表里记的原话（shipany 的站从 task_info 里挑 errorMessage、failure_reason 这类，mksaas 的站是 error_message），地址只留域名，任务 id 换成 …。jr-agent 按意思归成几类：内容审核、超时、积分不足、免费账号限制、输入不合要求、上游忙、上游没说原因，“站点配置没配好”是站点自己要修的；归不进的原话单独一行。时间是${d.days === 1 ? '今天' : `这 ${d.days} 天加今天`}（UTC），${dmTasks(d) ? '失败和取消都算' : '只算失败的'}，不含排除名单里的用户${f?.excluded ? `（他们另有 ${pjNum(f.excluded)} 个失败）` : ''}。</p>`;
  const head = (n) => `<div class="ts-ph"><h3>失败原因${n ? `<b>${tvN(pjNum(n))}</b>` : ''}</h3><span class="dm-fph">${how}${go}</span></div>${why}`;
  if (!f || f.error) {
    el.innerHTML = `${head(0)}<div class="ts-empty">${f?.needs_sql ? '这个站的库里还没装失败原因的函数：照仓库 docs/ 下的 supabase-fail-reasons.sql 装上（shipany 模板用 -shipany.sql，里面的占位按站替换好）' : `读不到：${esc(f?.error || '没有数据')}`}</div>`;
    return dmHowBind(el);
  }
  if (!f.kinds.length) {
    el.innerHTML = `${head(0)}<div class="ts-empty">${d.days === 1 ? '今天' : '这段时间'}没有失败的任务</div>`;
    return dmHowBind(el);
  }
  const base = f.total || f.excluded;
  // 数的口径和失败率一样不含排除名单里的用户；这段时间只有他们失败时才拿含他们的数
  const cnt = (k) => (f.total ? k.tasks : k.tasks + k.excluded);
  const sub = (x) => (f.total ? x.tasks : x.all);
  const kinds = f.total ? f.kinds.filter((k) => k.tasks) : f.kinds;
  const shown = DS.more.fails ? kinds : kinds.slice(0, 8);
  const row = (k) => {
    const raw = k.key.startsWith('raw:');
    // 一类下面列原话：归了类的列最多 3 条；原话自己一类的，标题就是那句话，不再重复
    const texts = raw ? '' : k.texts.slice(0, 3).map((t) => `<span class="dm-ftx" title="${esc(t.text)}">${esc(t.text)}${k.texts.length > 1 && sub(t) ? `<small>${pjNum(sub(t))}</small>` : ''}</span>`).join('')
      + (k.text_count > 3 ? `<span class="dm-ftx dm-dim">另有 ${k.text_count - 3} 种说法</span>` : '');
    const models = k.models.filter(sub).slice(0, 3).map((m) => `${esc(mdlName(d.model_names, m.model))}<small>${pjNum(sub(m))}</small>`).join('<span class="dm-dim"> · </span>')
      + (k.models.filter(sub).length > 3 ? `<span class="dm-dim"> 等 ${k.models.filter(sub).length} 个</span>` : '');
    const allModels = k.models.filter(sub).map((m) => `${mdlName(d.model_names, m.model)}${mdlName(d.model_names, m.model) !== m.model ? `（库里叫 ${m.model}）` : ''} ${sub(m)}`).join('\n');
    const v = cnt(k);
    return `<tr>
      <td class="dm-fr"><b${raw ? ` title="${esc(k.label)}"` : ''}>${esc(k.label)}</b>${k.key === 'config' ? '<span class="dm-hot">站点要修</span>' : ''}${texts}</td>
      <td class="n">${tvN(pjNum(v))}${f.total && k.excluded ? `<small title="排除名单里的用户，没算进来">另 ${pjNum(k.excluded)}</small>` : ''}</td>
      <td><span class="dm-rate"><span class="dm-rbar"><i style="width:${Math.max(1, (v / base) * 100).toFixed(1)}%"></i></span><b>${dmPct(v, base)}%</b></span></td>
      <td class="dm-fm" title="${esc(allModels)}">${models}</td>
      <td class="n"${k.last_at ? ` title="${esc(`${wkWhen(k.last_at)}（本机时间）`)}"` : ''}>${k.last_at ? wkAgo(k.last_at) : '–'}</td>
    </tr>`;
  };
  el.innerHTML = `${head(f.total || f.excluded)}
    <div class="dm-scroll"><table class="dm-t dm-ft">
      <thead><tr><th>原因</th><th class="n">失败</th><th>占比</th><th>模型</th><th class="n">最近一次</th></tr></thead>
      <tbody>${shown.map(row).join('')}</tbody>
    </table></div>
    ${kinds.length > 8 ? `<div class="dm-pf"><button class="ts-more" data-dm-more="fails">${TS_ICONS.expand}${DS.more.fails ? '收起' : `展开全部 ${kinds.length} 类`}</button></div>` : ''}`;
  dmHowBind(el);
}

// ---------- 访客流向 ----------
// 每个来源一条带子，从左到右 访客 → 没跳出 → 注册 → 生成过 → 付过钱，粗细按人数（所有来源同一个比例，付费那头细是真的细），
// 每一步上面写数，右边是金额和每百访客带来多少钱。数据从 /api/data/flow 单独读（src/flow.mjs，Plausible 慢，不拖住别的），
// 只在看 7 天以上时有：两边分天差 8 小时，一天的数对不齐
const DM_FLOW_STEPS = [['visitors', '访客'], ['engaged', '没跳出'], ['signups', '注册'], ['generators', '生成过'], ['payers', '付过钱']];
// ---------- 这周最该知道的事（brief.mjs：代码整理事实、模型挑重点、代码把关） ----------
// 打开页面只读存好的；点“生成”才调模型。生成要一两分钟，期间每 4 秒问一次好了没有

async function dmBriefLoad({ start = false } = {}) {
  const d = DS.data;
  const el = $('[data-dm-sec="brief"]');
  if (!d || !el) return;
  const site = d.site;
  clearTimeout(DS.briefTimer);
  if (!start && DS.brief?.key === site && DS.brief.data && !DS.brief.data.running) return dmBrief();
  if (DS.brief?.key !== site) {
    DS.brief = { key: site };
    el.innerHTML = '<div class="ts-ph"><h3>这周最该知道的事</h3></div>';
  }
  try {
    const x = await api(`/api/data/brief?site=${encodeURIComponent(site)}`, start ? { method: 'POST' } : {});
    if (DS.data?.site !== site) return;
    DS.brief = { key: site, data: x };
  } catch (e) {
    if (DS.data?.site !== site) return;
    DS.brief = { key: site, data: DS.brief?.data, error: e.message };
  }
  dmBrief();
  if (DS.brief.data?.running) DS.briefTimer = setTimeout(() => DS.data?.site === site && $('[data-dm-sec="brief"]') && dmBriefLoad(), 4000);
}

const dmHM = (iso) => new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

function dmBrief() {
  const el = $('[data-dm-sec="brief"]');
  if (!el || !DS.brief) return;
  const x = DS.brief.data;
  const b = x?.brief;
  const running = !!x?.running;
  const how = '<details class="dm-how"><summary>怎么来的</summary></details>';
  const why = '<p class="dm-howp" hidden>先由代码把这个站最近 7 个完整日的数整理成一条条事实：业务库的注册、生成、订单、成功率和前 7 天比，失败率偏高的模型和最多的失败原因，Plausible 的访客、跳出，访客流向里前几个来源，GSC 补完数的 7 天，还有上面“疑点”对出来的。每条的<b>证据强弱</b>是代码按样本量和变化幅度算的（两个计数比涨跌用泊松近似，差得超过 4 个标准差、又变了两成以上才算强）。模型（用复盘那个模型）只从里面挑最该知道的 1 到 3 件、说成人话，必须写明依据哪几条；代码再把关：依据不存在的删掉，一件事的强弱取依据里最强的，句子里的数在依据里找不到的标出来。打开页面不调模型，点“生成”才跑，结果按站按天存着（data/briefs/），同一天再生成会盖掉。</p>';
  const btn = (label) => `<button class="ts-btn" data-dm-brief${running ? ' disabled' : ''}>${running ? '正在生成…' : label}</button>`;
  const stale = b && b.date !== x.today;
  const sub = b ? (stale ? `${gsMD(b.date)} 生成的` : `今天 ${dmHM(b.generated_at)} 生成`) : '';
  const meta = b ? `<span class="dm-dbt-at">${esc(b.model || '')}</span>` : '';
  const head = `<div class="ts-ph"><h3>这周最该知道的事${sub ? `<b>${esc(sub)}</b>` : ''}</h3><span class="dm-fph">${meta}${how}${btn(b ? (stale ? '生成今天的' : '重新生成') : '生成')}</span></div>${why}`;
  const waitSec = running && x.started_at ? Math.max(0, Math.round((Date.now() - Date.parse(x.started_at)) / 1000)) : 0;
  const notes = [
    running && `<p class="dm-br-run">正在整理这一周的数、让模型挑重点，已经 ${waitSec} 秒（一般一两分钟）。${b ? '下面先放着上一次的。' : ''}</p>`,
    !running && x?.error && `<p class="dm-br-err">上次生成没成：${esc(x.error)}</p>`,
    DS.brief.error && `<p class="dm-br-err">读不到：${esc(DS.brief.error)}</p>`,
  ].filter(Boolean).join('');
  if (!b) {
    el.innerHTML = `${head}${notes}${running ? '' : '<p class="dm-br-empty">还没生成过。点“生成”，模型会从这一周的数里挑出最该知道的几件事，每件写明依据哪几条数据、证据多强。</p>'}`;
    dmHowBind(el);
    return;
  }
  const byId = new Map((b.facts || []).map((f) => [f.id, f]));
  const fact = (f) => `<li><span class="dm-br-fs s-${esc(f.strength)}">${esc(DM_STRENGTH[f.strength] || '')}</span><span class="dm-br-src">${esc(f.source)}</span>${dmNumText(f.text)}</li>`;
  const item = (it) => `<li class="dm-br-it s-${esc(it.strength)}">
      <div class="dm-dbt-h"><span class="dm-dbt-s">${DM_STRENGTH[it.strength] || ''}</span><b>${dmNumText(it.title)}</b></div>
      <p class="dm-br-why">${dmNumText(it.why)}</p>
      ${it.next ? `<p class="dm-br-next"><b>下一步</b>${dmNumText(it.next)}</p>` : ''}
      ${it.unverified?.length ? `<p class="dm-br-err">这几个数在依据里找不到，可能是模型自己算的或写错了：${it.unverified.map(esc).join('、')}</p>` : ''}
      <details class="dm-br-facts"><summary>依据 ${it.facts.length} 条</summary><ul>${it.facts.map((id) => byId.get(id)).filter(Boolean).map(fact).join('')}</ul></details>
    </li>`;
  el.innerHTML = `${head}${notes}
    <div class="${running ? 'dm-br-old' : ''}">
      ${b.headline ? `<p class="dm-br-head">${dmNumText(b.headline)}</p>` : ''}
      ${b.items.length ? `<ul class="dm-br">${b.items.map(item).join('')}</ul>` : '<p class="dm-br-empty">模型这次没挑出值得说的事。</p>'}
      <details class="dm-br-all"><summary>全部 ${(b.facts || []).length} 条事实${b.gaps?.length ? `，${b.gaps.length} 处没看到` : ''}</summary>
        <ul>${(b.facts || []).map(fact).join('')}</ul>
        ${b.gaps?.length ? `<p>没看到：${b.gaps.map(esc).join('；')}</p>` : ''}
      </details>
    </div>`;
  dmHowBind(el);
}

// ---------- 疑点：几份数据互相对一对（doubts.mjs 在代码里算，不问模型） ----------
const DM_STRENGTH = { strong: '证据强', medium: '证据一般', weak: '证据弱' };

/** 读疑点：和看几天无关（都按最近 7 个完整日），一个站读过就直接画；fresh 是点了刷新 */
async function dmDoubtsLoad() {
  const d = DS.data;
  const el = $('[data-dm-sec="doubts"]');
  if (!d || !el) return;
  const key = d.site;
  const fresh = DS.doubtsFresh;
  DS.doubtsFresh = false;
  el.hidden = false;
  if (!fresh && DS.doubts?.key === key && (DS.doubts.data || DS.doubts.error)) return dmDoubts();
  if (DS.doubts?.key !== key || !DS.doubts.data) {
    DS.doubts = { key };
    el.innerHTML = '<div class="ts-ph"><h3>疑点</h3></div><div class="ts-wait">正在拿 GSC、Plausible、库里的数和外链库互相对…</div>';
  } else dmDoubts();
  const seq = ++DS.doubtsSeq;
  try {
    const x = await api(`/api/data/doubts?site=${encodeURIComponent(key)}${fresh ? '&fresh=1' : ''}`);
    if (seq === DS.doubtsSeq) DS.doubts = { key, data: x };
  } catch (e) {
    if (seq === DS.doubtsSeq) DS.doubts = { key, error: e.message };
  }
  if (seq === DS.doubtsSeq && DS.data?.site === key) dmDoubts();
}

/** 后端写好的句子里，人数换成能藏的数字。日期（11/21）、小数、比例、倍数、天数、域名里的数字不算 */
function dmNumText(raw) {
  const s = String(raw ?? '');
  let out = '';
  let last = 0;
  for (const m of s.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)) {
    const n = m[0];
    const prev = s[m.index - 1] || '';
    const rest = s.slice(m.index + n.length);
    const keep = n.includes('.') || /[-.\w/:]/.test(prev) || /^[-\w/]/.test(rest) || /^\s*(天|小时|倍|%|个完整日|个标准差|月|日)/.test(rest);
    out += esc(s.slice(last, m.index)) + (keep ? esc(n) : tvN(n));
    last = m.index + n.length;
  }
  return out + esc(s.slice(last));
}

const dmDbtVal = (f, v) => (f.text ? esc(v) : tvN(pjNum(v)));
const dmDbtWin = (w) => (!w?.from ? '' : `${gsMD(w.from)}${w.to && w.to !== w.from ? ` – ${gsMD(w.to)}` : ''}${w.prev_from ? `，和 ${gsMD(w.prev_from)} – ${gsMD(w.prev_to)} 比` : ''}`);

function dmDoubts() {
  const el = $('[data-dm-sec="doubts"]');
  if (!el || !DS.doubts) return;
  const how = '<details class="dm-how"><summary>怎么算的</summary></details>';
  const why = `<p class="dm-howp" hidden>几份数据互相对一对，全在代码里算，不问模型；和上面选几天无关，都看最近的完整日子。<b>GSC 对 Plausible</b>：GSC 补完数的最近 7 天的点击，和 Plausible 同几天从 Google 来的访客（扣掉从 Google 登录跳回来的）比，两边该差不多大，Plausible 不到 0.6 倍像是统计丢了，超过 2 倍说明 Google 来的不全是自然搜索。<b>访客对注册</b>：照上 7 天每百访客的注册数，这 7 天该有多少注册，实际少了三成以上、而且超出正常波动（3 个标准差）才算；最近 3 天里哪天 Plausible 一个访客都没有却有注册、或者访客照常一个注册都没有，单独列。<b>注册对生成</b>：最近 7 天加今天注册的人里发起过生成的不到四成，或者某个来源不到别的来源一半（装了注册来源的站才查）。<b>外链</b>：已发出的外链近 90 天有没有带来访客，没带来不一定是坏事，证据弱。<b>证据强</b> = 量够、差得远，基本可以确定；<b>证据一般</b> = 值得去看一眼；<b>证据弱</b> = 知道就行。这些是线索，原因要到对应的页面确认。</p>`;
  const head = (sub, meta = '') => `<div class="ts-ph"><h3>疑点${sub ? `<b>${sub}</b>` : ''}</h3><span class="dm-fph">${meta}${how}</span></div>${why}`;
  if (!DS.doubts.data) {
    if (DS.doubts.error) {
      el.innerHTML = `${head('')}<div class="ts-empty">读不到：${esc(DS.doubts.error)}</div>`;
      dmHowBind(el);
    }
    return;
  }
  const x = DS.doubts.data;
  const bad = x.items.filter((i) => i.status === 'doubt');
  const ok = x.items.filter((i) => i.status === 'ok');
  const skip = x.items.filter((i) => i.status === 'skip');
  const facts = (list) => {
    const shown = list.slice(0, 8);
    const more = list.length - shown.length;
    return `<div class="dm-dbt-f">${shown.map((f) => `<span>${esc(f.label)} <b>${dmDbtVal(f, f.value)}</b>${f.prev !== undefined ? `<small>（上 7 天 ${dmDbtVal(f, f.prev)}）</small>` : ''}</span>`).join('')}${more > 0 ? `<span>另 ${more} 个</span>` : ''}</div>`;
  };
  const links = (list) => (list?.length ? `<div class="dm-dbt-l">${list.map((l) => `<a class="link" href="${esc(l.href)}">${esc(l.label)}</a>`).join('')}</div>` : '');
  const row = (i) => `<li class="dm-dbt-it s-${esc(i.strength)}">
      <div class="dm-dbt-h"><span class="dm-dbt-s">${DM_STRENGTH[i.strength] || ''}</span><b>${dmNumText(i.headline)}</b></div>
      <div class="dm-dbt-m">${esc(i.title)}${i.window?.from ? ` · ${esc(dmDbtWin(i.window))}` : ''}${i.window?.note ? ` · ${esc(i.window.note)}` : ''}</div>
      ${i.facts?.length ? facts(i.facts) : ''}
      <p class="dm-dbt-d">${dmNumText(i.detail)}</p>
      ${links(i.links)}
    </li>`;
  const sub = bad.length ? `${bad.length} 项对不上` : ok.length ? '都对得上' : '';
  el.innerHTML = `${head(sub, `<span class="dm-dbt-at">代码核对 · ${esc(dvAge(x.checked_at))}</span>`)}
    ${bad.length ? `<ul class="dm-dbt">${bad.map(row).join('')}</ul>` : ''}
    ${ok.length ? `<ul class="dm-dbt-ok">${ok.map((i) => `<li><b>${esc(i.title)}</b>${dmNumText(i.headline.replace(/^对得上：/, '：'))}</li>`).join('')}</ul>` : ''}
    ${skip.length ? `<details class="dm-dbt-skip"><summary>没法查 ${skip.length} 项</summary><ul>${skip.map((i) => `<li><b>${esc(i.title)}</b>：${dmNumText(i.why)}</li>`).join('')}</ul></details>` : ''}`;
  dmHowBind(el);
}

const DM_FLOW_UNKNOWN = '(没记到来源)';
const DM_FLOW_LANES = 6; // 前几个来源各一条，其余并成“其他”（付过钱的来源总单列）
const DM_FLOW_BAND = 96; // 最粗的一条多高（px）

/** 读流向：同一个站同一段时间读过就直接画；fresh 是点了刷新 */
async function dmFlowLoad() {
  const d = DS.data;
  const el = $('[data-dm-sec="flow"]');
  if (!d || !el) return;
  if (d.day || d.days === 1) {
    el.hidden = true;
    return;
  }
  const key = `${d.site}|${d.days}`;
  const fresh = DS.flowFresh;
  DS.flowFresh = false;
  if (!fresh && DS.flow?.key === key && (DS.flow.data || DS.flow.error)) return dmFlow();
  el.hidden = false;
  if (DS.flow?.key !== key || !DS.flow.data) {
    DS.flow = { key };
    el.innerHTML = `<div class="ts-ph"><h3>访客流向</h3></div><div class="ts-wait">正在读取 Plausible 的来源和库里的注册来源…</div>`;
  } else dmFlow();
  const seq = ++DS.flowSeq;
  try {
    const f = await api(`/api/data/flow?site=${encodeURIComponent(d.site)}&days=${d.days}${fresh ? '&fresh=1' : ''}`);
    if (seq === DS.flowSeq) DS.flow = { key, data: f };
  } catch (e) {
    if (seq === DS.flowSeq) DS.flow = { key, error: e.message };
  }
  if (seq === DS.flowSeq && DS.data && `${DS.data.site}|${DS.data.days}` === key) dmFlow();
}

/** 几行并成一行（“其他 N 个来源”） */
function dmFlowSum(name, rows) {
  const out = { name, other: rows.length, traffic: rows.some((r) => r.traffic), tracked: rows.some((r) => r.tracked), bounce_rate: null };
  for (const k of ['visitors', 'visits', 'engaged', 'signups', 'generators', 'payers', 'paid_orders', 'revenue_cents']) out[k] = rows.reduce((a, r) => a + (r[k] || 0), 0);
  return out;
}

/** 一条带子：上沿平，下沿按每一步的人数收窄，步和步之间用曲线接。vals 里 null 的步不画 */
function dmFlowPath(vals, scale) {
  const idx = vals.map((v, i) => (v === null ? -1 : i)).filter((i) => i >= 0);
  if (!idx.length) return '';
  // 只画从第一个有数的步开始连着的那一段
  const run = [idx[0]];
  for (const i of idx.slice(1)) if (i === run.at(-1) + 1) run.push(i);
  const x = (i) => (i + 0.5) * 200;
  const half = 46;
  const h = (i) => (vals[i] > 0 ? Math.max(1.5, vals[i] * scale) : 0.6);
  const a = run[0];
  const b = run.at(-1);
  let p = `M${x(a) - half},0 H${x(b) + half} V${h(b).toFixed(1)} H${x(b) - half}`;
  for (let k = run.length - 1; k > 0; k--) {
    const i = run[k];
    const j = run[k - 1];
    const x1 = x(i) - half;
    const x0 = x(j) + half;
    const m = (x0 + x1) / 2;
    p += ` C${m},${h(i).toFixed(1)} ${m},${h(j).toFixed(1)} ${x0},${h(j).toFixed(1)} H${x(j) - half}`;
  }
  return `${p} Z`;
}

/** 画流向。默认画数据页那一块；站点全景页（panorama.js）传自己的格子、数据和“其他来源展没展开” */
function dmFlow(el = $('[data-dm-sec="flow"]'), flow = DS.flow, more = Boolean(DS.more.flow)) {
  if (!el || !flow) return;
  const how = '<details class="dm-how"><summary>怎么算的</summary></details>';
  const why = `<p class="dm-howp" hidden>每个来源一条带子，粗细按人数，所有来源用同一个比例。<b>访客</b>和<b>跳出率</b>来自 Plausible，按北京时间分天；<b>没跳出</b> = 访客 ×（1 − 跳出率），跳出率按访问次数算，是估的。<b>注册</b>以后来自站点的库，算的是这段时间（UTC 分天，和 Plausible 差 8 小时）注册的人：<b>生成过</b>是发起过至少一个生成任务的，<b>付过钱</b>和金额不限付款时间。来源的叫法跟 Plausible：链接带 utm_source 就是它（ChatGPT 给的链接是 chatgpt.com），没带就按引荐站归成 Google、Bing 这类名字，Direct / None 是没有引荐站；库里的注册按同样的规则换过名字再对上。Google 登录、Stripe 付款完跳回来的访问 Plausible 会算成一次新来访，这里按引荐站减掉了。访客里有老用户，注册的人也可能更早就来过，同一个来源两边相除只当大概。</p>`;
  const head = (sub) => `<div class="ts-ph"><h3>访客流向${sub ? `<b>${sub}</b>` : ''}</h3><span class="dm-fph">${how}</span></div>${why}`;
  if (!flow.data) {
    if (flow.error) {
      el.innerHTML = `${head('')}<div class="ts-empty">读不到：${esc(flow.error)}</div>`;
      dmHowBind(el);
    }
    return;
  }
  const f = flow.data;
  const tr = !f.traffic.error;
  const su = !f.signups.error;
  if (!tr && !su) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  // 挑哪几条：访客多的几个来源，加上付过钱的，其余并成“其他”；没记到来源的注册单列在最后
  const unknown = f.rows.find((r) => r.name === DM_FLOW_UNKNOWN);
  const named = f.rows.filter((r) => r !== unknown);
  const score = (r) => (tr ? r.visitors : r.signups);
  const sorted = [...named].sort((a, b) => score(b) - score(a) || b.signups - a.signups || b.revenue_cents - a.revenue_cents);
  const lanes = sorted.slice(0, DM_FLOW_LANES).filter((r) => score(r) > 0 || r.signups > 0);
  for (const r of sorted.slice(DM_FLOW_LANES)) if (r.payers) lanes.push(r);
  const rest = named.filter((r) => !lanes.includes(r) && (r.visitors || r.signups));
  const shownRest = more ? rest : [];
  lanes.push(...shownRest);
  if (rest.length && !more) lanes.push(dmFlowSum(`其他 ${rest.length} 个来源`, rest));
  if (unknown?.signups) lanes.push(unknown);
  // 每条在每一步的数：这一半没有就是 null（不画、不写）
  const vals = (r) => DM_FLOW_STEPS.map(([k], i) => {
    if (i < 2) return tr && r.traffic ? r[k] : null;
    return su ? r[k] : null;
  });
  const max = Math.max(1, ...lanes.flatMap((r) => vals(r).filter((v) => v !== null)));
  const scale = DM_FLOW_BAND / max;
  const n = (v) => tvN(pjNum(v));
  const pct = (a, b) => (b ? pjPct(a / b) : '–');
  // 指上去（或键盘移上去）那条的说明：每一步占上一步多少。人数和金额套 tvN，隐藏人数时跟着藏
  // 合计那行：有分不出来源的注册时，注册占没跳出的比例会偏高（那些人没算进访客），不写
  const tip = (r, { mixed = false } = {}) => {
    const v = vals(r);
    const parts = DM_FLOW_STEPS.map(([, label], i) => (v[i] === null ? null : `${label} <b>${n(v[i])}</b>${i && v[i - 1] !== null && !(mixed && i === 2) ? `<small>${pct(v[i], v[i - 1])}</small>` : ''}`)).filter(Boolean);
    const name = r.name === DM_FLOW_UNKNOWN ? '没记到来源' : esc(r.name);
    return `<span class="dm-fl-who">${name}</span>${parts.join('<span class="dm-dim">→</span>')}${su ? `<span class="dm-dim">·</span><b>${tvN(dmUsd(r.revenue_cents))}</b>` : ''}${tr && r.traffic && su && r.visitors ? `<small>每百访客 ${tvN(dmUsd((r.revenue_cents / r.visitors) * 100))}</small>` : ''}`;
  };
  const label = (r) => {
    if (r.name === DM_FLOW_UNKNOWN) return '<span class="dm-ph">没记到来源</span>';
    const icon = r.other ? '' : `<img class="ts-fav" src="/api/traffic/source-icon?name=${encodeURIComponent(r.name)}" alt="" loading="lazy" decoding="async">`;
    return `${icon}<span>${esc(r.name)}</span>`;
  };
  const sub = (r) => {
    if (r.name === DM_FLOW_UNKNOWN) return '开始记来源以前注册的';
    if (tr && !r.traffic && !r.other) return 'Plausible 里没有这个来源';
    return tr && r.bounce_rate !== null && r.bounce_rate !== undefined ? `跳出 ${pjPct(r.bounce_rate)}` : '';
  };
  const lane = (r, i) => {
    const v = vals(r);
    const hpx = Math.max(...v.filter((x) => x !== null).map((x) => (x > 0 ? Math.max(1.5, x * scale) : 0.6)), 1);
    const money = su ? `<b>${r.revenue_cents ? tvN(dmUsd(r.revenue_cents)) : '–'}</b>${tr && r.traffic && r.visitors && r.revenue_cents ? `<small>每百访客 ${tvN(dmUsd((r.revenue_cents / r.visitors) * 100))}</small>` : ''}` : '';
    return `<div class="dm-fl-lane${r.name === DM_FLOW_UNKNOWN ? ' dm-fl-unk' : ''}" tabindex="0" data-dm-fl="${i}">
      <div class="dm-fl-name"><b>${label(r)}</b>${sub(r) ? `<small>${sub(r)}</small>` : ''}</div>
      <div class="dm-fl-area">
        <div class="dm-fl-nums">${v.map((x) => `<span>${x === null ? '' : n(x)}</span>`).join('')}</div>
        <svg viewBox="0 0 1000 ${hpx.toFixed(1)}" preserveAspectRatio="none" style="height:${hpx.toFixed(1)}px" aria-hidden="true"><path d="${dmFlowPath(v, scale)}"/></svg>
      </div>
      <div class="dm-fl-money">${money}</div>
    </div>`;
  };
  const tot = f.total;
  const stepTot = DM_FLOW_STEPS.map(([k], i) => ((i < 2 ? tr : su) ? n(tot[k]) : ''));
  const range = tr ? `${gsMD(f.traffic.from)} – ${gsMD(f.traffic.to)}` : '';
  // 下面几行说明：哪一半没有、减掉了什么、没记到来源的有多少
  const notes = [];
  if (!su) notes.push(f.signups.missing ? '这个站的库里还没装注册来源，只画到“没跳出”：装上以后（站点代码记来源，库里执行 docs/supabase-sources-shipany.sql）这里接着画到注册、生成、付费。' : `注册那一半读不到：${esc(f.signups.error)}`);
  if (!tr) notes.push(`访客那一半没有：${esc(f.traffic.error)}，只从注册画起。`);
  if (f.returns.length) notes.push(`已减掉登录、付款跳回来的访问（Plausible 会算成一次新来访）：${f.returns.map((r) => `${esc(r.name)} ${pjNum(r.visitors)} 人${r.source !== r.name ? `（算在 ${esc(r.source)} 里）` : ''}`).join('、')}。`);
  if (unknown?.signups) notes.push(`${pjNum(unknown.signups)} 个注册是开始记来源以前注册、又没带 utm 的，分不出是 Google、Bing 还是直接来的，单列在最后；记的日子长了会越来越少。`);
  el.innerHTML = `${head(range)}
    <p class="dm-funnel dm-fl-tip" aria-live="polite">${tip({ ...tot, name: '全部来源', traffic: tr }, { mixed: Boolean(unknown?.signups) })}</p>
    <div class="dm-flow">
      <div class="dm-fl-head"><span></span><div class="dm-fl-steps">${DM_FLOW_STEPS.map(([, l], i) => `<span><b>${l}</b>${stepTot[i] ? `<small>${stepTot[i]}</small>` : !su && i >= 2 ? '<small class="dm-ph">没接</small>' : ''}</span>`).join('')}</div><span class="dm-fl-mh">${su ? `金额<small>${n(tot.paid_orders)} 单 ${tvN(dmUsd(tot.revenue_cents))}</small>` : ''}</span></div>
      ${lanes.map(lane).join('')}
    </div>
    ${rest.length ? `<div class="dm-pf"><button class="ts-more" data-dm-more="flow">${TS_ICONS.expand}${more ? '收起' : `把其他 ${rest.length} 个来源也列出来`}</button></div>` : ''}
    ${notes.length ? `<p class="pj-note dm-srcnote">${notes.join('')}</p>` : ''}`;
  const tipEl = $('.dm-fl-tip', el);
  const all = tipEl.innerHTML;
  el.querySelectorAll('[data-dm-fl]').forEach((x) => {
    const show = () => (tipEl.innerHTML = tip(lanes[Number(x.dataset.dmFl)]));
    const back = () => (tipEl.innerHTML = all);
    x.addEventListener('mouseenter', show);
    x.addEventListener('focus', show);
    x.addEventListener('mouseleave', back);
    x.addEventListener('blur', back);
  });
  el.querySelectorAll('.ts-fav').forEach((img) => img.addEventListener('error', () => img.remove(), { once: true }));
  dmHowBind(el);
}

// ---------- 注册来源（装了来源记录的站才有，没装的整块不画） ----------
// 注册来源按哪一列看：接口给的是四列一起分组的行（src/sites.mjs signupSources），页面自己按一列合计
const DM_SRC = [['source', '来源'], ['landing_page', '落地页'], ['country', '国家'], ['referrer', '引荐站']];
const dmSrcLabel = (k) => DM_SRC.find(([x]) => x === k)?.[1] || k;
/** 一格怎么写：国家给国旗和中文名；(none)、(unknown) 是库里的占位，写成话。值来自访客的链接，一律转义 */
function dmSrcVal(k, v) {
  if (!v || v === '(unknown)') return '<span class="dm-ph">没记到</span>';
  if (v === '(none)') return `<span class="dm-ph">${k === 'referrer' ? '没有引荐站' : '没带来源'}</span>`;
  if (k === 'country') return `${tsFlag(v)} ${esc(tsCountry(v))}`;
  return esc(v);
}
const dmUsd = (cents) => `$${((Number(cents) || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dmRateOf = (a, b) => (b ? a / b : null);
/** 这一块的时间：按天看是那一天，“今天”是今天，几天是这几天加今天 */
const dmSpanName = (d) => (d.day ? dmDayName(d.day) : d.days === 1 ? '今天' : '含今天');

/** 注册来源：注册 → 生成过 → 付过钱，按来源 / 落地页 / 国家 / 引荐站合计；点一行只看它，换到另一列接着拆 */
function dmSources() {
  const d = DS.data;
  const el = $('[data-dm-sec="sources"]');
  if (!el) return;
  const s = d.sources;
  // 库里没装就整块不画
  if (!s || s.missing) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const how = '<details class="dm-how"><summary>怎么算的</summary></details>';
  const why = `<p class="dm-howp" hidden>算的是${d.days === 1 ? '今天' : `这 ${d.days} 天加今天`}（UTC）注册的人，按注册时记下的来源分组。<b>来源</b>是链接上的 utm_source（ChatGPT 给的链接自带 utm_source=chatgpt.com），没带的写“没带来源”；<b>落地页</b>是第一次来时打开的页面；<b>引荐站</b>是浏览器给的来路域名，ChatGPT 常常不给；<b>国家</b>看注册那次请求。落地页、引荐站、国家是这个站开始记来源以后才有的，之前注册的、注册时没带上来源 cookie 的写“没记到”。<b>生成过</b>是其中发起过至少一个生成任务的人（成功失败都算）；<b>付过钱</b>和金额是这些人到现在为止付过的（付款时间不限，状态是已付），金额是订单金额直接相加，没扣手续费和退款。比例都是除以注册数。</p>`;
  const head = (n) => `<div class="ts-ph"><h3>注册来源${n ? `<b>${tvN(pjNum(n))}</b>` : ''}</h3><span class="dm-fph">${how}</span></div>${why}`;
  if (s.past) {
    el.innerHTML = `${head(0)}<div class="ts-empty">注册来源只能看今天和最近 7 / 14 / 30 / 90 天：库里按“最近几天注册的人”合计，分不出单独的一天。</div>`;
    return dmHowBind(el);
  }
  if (s.error) {
    el.innerHTML = `${head(0)}<div class="ts-empty">读不到：${esc(s.error)}</div>`;
    return dmHowBind(el);
  }
  const pick = DS.srcPick;
  const rows = pick ? s.rows.filter((r) => r[pick.k] === pick.v) : s.rows;
  const tabs = DM_SRC.filter(([k]) => !pick || k !== pick.k);
  if (!tabs.some(([k]) => k === DS.src)) DS.src = tabs[0][0];
  const k = DS.src;
  // 按这一列合计
  const groups = new Map();
  for (const r of rows) {
    const g = groups.get(r[k]) || { v: r[k], signups: 0, generators: 0, payers: 0, paid_orders: 0, revenue_cents: 0 };
    for (const n of ['signups', 'generators', 'payers', 'paid_orders', 'revenue_cents']) g[n] += r[n];
    groups.set(r[k], g);
  }
  // 没记到的、没带的放在最后，免得把它当成一个落地页
  const filler = (v) => (!v || v === '(unknown)' ? 2 : v === '(none)' ? 1 : 0);
  const list = [...groups.values()].sort((a, b) => filler(a.v) - filler(b.v) || b.signups - a.signups || b.revenue_cents - a.revenue_cents || String(a.v).localeCompare(String(b.v)));
  const sum = (n) => rows.reduce((a, r) => a + r[n], 0);
  const tot = { signups: sum('signups'), generators: sum('generators'), payers: sum('payers'), paid_orders: sum('paid_orders'), revenue_cents: sum('revenue_cents') };
  const n = (v) => tvN(pjNum(v));
  const rate = (a, b) => {
    const r = dmRateOf(a, b);
    return r === null ? '–' : `<span class="dm-rate"><span class="dm-rbar"><i style="width:${Math.max(r ? 1 : 0, Math.min(100, r * 100)).toFixed(1)}%"></i></span><b>${pjPct(r)}</b></span>`;
  };
  const funnel = `<p class="dm-funnel">注册 <b>${n(tot.signups)}</b><span class="dm-dim">→</span>生成过 <b>${n(tot.generators)}</b><small>${pjPct(dmRateOf(tot.generators, tot.signups))}</small><span class="dm-dim">→</span>付过钱 <b>${n(tot.payers)}</b><small>${pjPct(dmRateOf(tot.payers, tot.signups))}</small><span class="dm-dim">·</span>${n(tot.paid_orders)} 单 <b>${tvN(dmUsd(tot.revenue_cents))}</b></p>`;
  const chip = pick ? `<span class="dm-srcpick">只看${esc(dmSrcLabel(pick.k))}：<b>${dmSrcVal(pick.k, pick.v)}</b><button type="button" data-dm-src-clear aria-label="不筛了，看全部" title="不筛了，看全部">×</button></span>` : '';
  // 落地页、国家、引荐站只有开始记以后注册的人才有
  const known = pick ? rows.filter((r) => r.landing_page && r.landing_page !== '(unknown)').reduce((a, r) => a + r.signups, 0) : s.tracked;
  const gap = k !== 'source' && tot.signups && known < tot.signups ? `<p class="pj-note dm-srcnote">这 ${pjNum(tot.signups)} 个注册里有 ${pjNum(known)} 个记到了${esc(dmSrcLabel(k))}，其余 ${pjNum(tot.signups - known)} 个是这个站开始记来源以前注册的，或注册时没带上来源 cookie，写“没记到”。</p>` : '';
  const shown = DS.more.sources ? list : list.slice(0, 10);
  // 点一行：只看这一行，再换到另一列拆开（来源 → 落地页，其他 → 来源）
  const cell = (g) => (pick ? dmSrcVal(k, g.v) : `<button type="button" class="dm-srcb" data-dm-src="${esc(g.v)}" title="只看这个，再按${k === 'source' ? '落地页' : '来源'}拆开">${dmSrcVal(k, g.v)}</button>`);
  el.innerHTML = `${head(tot.signups)}
    <div class="dm-srcbar">${dmTabs('sources', tabs, k)}${chip}</div>
    ${funnel}
    ${list.length ? `<div class="dm-scroll"><table class="dm-t dm-src">
      <thead><tr><th>${esc(dmSrcLabel(k))}（${dmSpanName(d)}注册的人）</th><th class="n">注册</th><th class="n">生成过</th><th>生成率</th><th class="n">付过钱</th><th>付费率</th><th class="n">金额</th></tr></thead>
      <tbody>${shown.map((g) => `<tr><td class="dm-srcv">${cell(g)}</td><td class="n">${n(g.signups)}</td><td class="n">${n(g.generators)}</td><td>${rate(g.generators, g.signups)}</td><td class="n">${n(g.payers)}</td><td>${rate(g.payers, g.signups)}</td><td class="n">${g.revenue_cents ? `${tvN(dmUsd(g.revenue_cents))}<small>${pjNum(g.paid_orders)} 单</small>` : '–'}</td></tr>`).join('')}</tbody>
    </table></div>` : `<div class="ts-empty">${d.days === 1 ? '今天' : '这段时间'}没有${pick ? '对得上的' : ''}注册</div>`}
    ${list.length > 10 ? `<div class="dm-pf"><button class="ts-more" data-dm-more="sources">${TS_ICONS.expand}${DS.more.sources ? '收起' : `展开全部 ${list.length} 个`}</button></div>` : ''}
    ${gap}`;
  dmHowBind(el);
}

function dmHowBind(el) {
  const det = $('.dm-how', el);
  const p = $('.dm-howp', el);
  det?.addEventListener('toggle', () => (p.hidden = !det.open));
}

/** 每天明细：新的在上，今天标“进行中” */
function dmDaily() {
  const d = DS.data;
  const el = $('[data-dm-sec="daily"]');
  // 今天标“进行中”；过去的某一天标出正在看的那一行
  const rows = [...d.rows, ...(d.today ? [{ ...d.today, [d.day ? '_pick' : '_today']: true }] : [])].reverse();
  const n = (v) => tvN(pjNum(v));
  el.innerHTML = `<div class="ts-ph"><h3>每天明细</h3></div>
    ${rows.length ? `<div class="dm-scroll"><table class="dm-t">
      <thead><tr><th>日期（UTC）</th><th class="n">注册</th><th class="n">活跃</th><th class="n">成功生成</th>${dmTasks(d) ? '<th class="n">任务数</th><th class="n">失败数</th><th class="n">成功率</th>' : '<th class="n">消耗笔数</th><th class="n">退款笔数</th><th class="n">估算成功率</th>'}<th class="n">消耗积分</th><th class="n">已付订单</th></tr></thead>
      <tbody>${rows.map((r) => `<tr${r._today ? ' class="dm-now"' : r._pick ? ' class="dm-pick"' : ''}><td>${esc(gsMD(r.day))} ${gsWeek(r.day)}</td><td class="n">${n(r.signups)}</td><td class="n">${n(r.active_users)}</td><td class="n">${n(r.generations)}</td><td class="n">${n(r.usage_count)}</td><td class="n">${n(r.refund_count)}</td><td class="n">${pjPct(r.success_rate)}</td><td class="n">${n(r.credits_used)}</td><td class="n">${n(r.paid_payments)}</td></tr>`).join('')}</tbody>
    </table></div>` : '<div class="ts-empty">这段时间没有数据</div>'}`;
}

/** 换站的下拉：列出脚本里配了的站 */
async function dmSitesMenu(menu) {
  menu.innerHTML = '<div class="ts-mnote">正在读取…</div>';
  try {
    const d = await api(`/api/data?${dmQ()}`);
    menu.innerHTML = d.sites.map((s) => {
      const name = dmName(d, s.site);
      return `<a href="${dvHref(s.site)}"${s.site === DS.site ? ' class="on"' : ''}>${dmIcon(name)}<span>${esc(name)}</span></a>`;
    }).join('') + '<hr><a class="ts-all" href="#/data">全部站点</a>';
    tvIconBind(menu);
  } catch (e) {
    menu.innerHTML = `<div class="ts-mnote">读不到：${esc(e.message)}</div>`;
  }
}

/** 单站页的点击都在这里（外壳换站时才重建，绑一次） */
function dmBind() {
  const root = $('.dm');
  root.addEventListener('change', (ev) => {
    if (!ev.target.matches('[data-dm-day-sel]')) return;
    dmSetDay(ev.target.value);
    renderDataSite(DS.site || root.dataset.site);
  });
  root.addEventListener('click', (ev) => {
    const t = ev.target.closest('button, a');
    if (!t || !root.contains(t)) return;
    if (t.dataset.dmM) {
      if (!dmToggle('jot.dvMetrics', t.dataset.dmM)) return;
      dmTiles();
      dmChart();
      $(`[data-dm-m="${t.dataset.dmM}"]`)?.focus();
    } else if (t.dataset.dmDays) {
      dmSetDays(Number(t.dataset.dmDays));
      renderDataSite(DS.site || root.dataset.site);
    } else if (t.dataset.dmDay !== undefined) {
      dmSetDay(t.dataset.dmDay);
      renderDataSite(DS.site || root.dataset.site);
    } else if ('dmCmp' in t.dataset) {
      DS.cmp = !DS.cmp;
      $('.dm-cmp', root).innerHTML = dmCmpBtn(DS.data?.days ?? dmDays());
      dmPaint();
      $('[data-dm-cmp]')?.focus();
    } else if ('dmBrief' in t.dataset) {
      t.disabled = true;
      dmBriefLoad({ start: true });
    } else if ('dmRefresh' in t.dataset) {
      t.disabled = true;
      renderDataSite(root.dataset.site, { fresh: true }).finally(() => (t.disabled = false));
    } else if (t.dataset.dmTab) {
      const [panel, k] = t.dataset.dmTab.split(':');
      if (panel === 'models') {
        DS.models = k;
        DS.more.models = false;
        dmModels();
      } else if (panel === 'sources') {
        DS.src = k;
        DS.more.sources = false;
        dmSources();
      } else {
        DS.money = k;
        dmMoney();
      }
    } else if (t.dataset.dmSrc !== undefined) {
      // 只看这一行，再换一列拆开：来源 → 落地页，别的 → 来源
      DS.srcPick = { k: DS.src, v: t.dataset.dmSrc };
      DS.src = DS.src === 'source' ? 'landing_page' : 'source';
      DS.more.sources = false;
      dmSources();
      $('[data-dm-src-clear]')?.focus();
    } else if ('dmSrcClear' in t.dataset) {
      if (DS.srcPick) DS.src = DS.srcPick.k;
      DS.srcPick = null;
      DS.more.sources = false;
      dmSources();
    } else if (t.dataset.dmMore) {
      const k = t.dataset.dmMore;
      DS.more[k] = !DS.more[k];
      if (k === 'models') dmModels();
      else if (k === 'fails') dmFails();
      else if (k === 'sources') dmSources();
      else if (k === 'flow') dmFlow();
      else dmHealth();
    } else if ('dmSites' in t.dataset) {
      const menu = $('[data-dm-menu]', root);
      const open = menu.hidden;
      tsCloseMenus();
      menu.hidden = !open;
      t.setAttribute('aria-expanded', String(open));
      if (open) dmSitesMenu(menu);
    }
  });
}
