// 站点全景：一个站散在数据、流量、GA4、GSC、Bing、外链、客服邮件、项目这几处的数，收成一页。
// 每一节三四个数（这一段和上一段）加一句话，句子是代码按数拼的，不调模型；点进去才到各自的详细页。
// 各节各用自己数据源的日子（业务库 UTC、Plausible 和 GA4 按站点时区、GSC 补完数的 7 天、Bing 归档最新的 7 天），
// 页面上每节写明是哪几天。一节读不到不影响别的节：读不到的写原因，没接的写“没接”。
// 访客流向（最上面那张图）也一起给；疑点和简报页面另外读（/api/data/doubts、/api/data/brief），慢的不拖整页。
import { registrySite } from './registry.mjs';
import { siteReport } from './sites.mjs';
import { dayIn, listTrafficSites, splitTraffic, trafficStats, trafficBreakdown } from './traffic.mjs';
import { ga4Overview, ga4Window } from './ga4.mjs';
import { bingOverview } from './bing.mjs';
import { listBacklinks } from './backlinks.mjs';
import { mailList } from './mail.mjs';
import { domainProjects, projectDetail } from './projects.mjs';
import { isAiSource, siteFlow, UNKNOWN } from './flow.mjs';
import { gscWeek } from './brief.mjs';
import { siteTags, tagsLine } from './sitetags.mjs';

const TIMEOUT = 25_000;
const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const pct = (x, d = 0) => `${(x * 100).toFixed(d)}%`;
const usd = (cents) => `$${(Number(cents || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const span = (from, to) => (from && to ? `${md(from)} – ${md(to)}` : '');
// 涨跌：不到 5% 算差不多；上一段是 0 的不说涨跌
const move = (now, prev) => {
  if (prev === null || prev === undefined || !Number.isFinite(prev) || !prev) return null;
  const r = (now - prev) / prev;
  return Math.abs(r) < 0.05 ? '差不多' : `${r > 0 ? '+' : '−'}${Math.round(Math.abs(r) * 100)}%`;
};
const said = (label, now, prev) => {
  const m = move(now, prev);
  return m === null ? `${label} ${fmt(now)}` : m === '差不多' ? `${label}和上一段差不多` : `${label} ${m}`;
};

/** 每天的走势：前一段 + 这一段，页面画小柱图。cur 是后面几天属于这一段 */
const daily = (prevRows, curRows, pick) => {
  const all = [...(prevRows || []), ...(curRows || [])];
  return { days: all.map((r) => r.day), cur: (curRows || []).length, values: all.map((r) => Number(pick(r)) || 0) };
};

// 来源归哪一类（流向图按类上色）：AI 助手、搜索引擎、直接访问、其他；没记到来源的注册单独一类
const SEARCH = /^(google|bing|duckduckgo|baidu|yandex|yahoo!?|yahoo japan|ecosia|naver|daum|sogou|so\.com|360\.cn|sm\.cn|brave|startpage|qwant|seznam|aol|ask|petal search)$/i;
export function sourceKind(name) {
  const n = String(name || '').trim();
  if (n === UNKNOWN) return 'unknown';
  if (isAiSource(n)) return 'ai';
  if (/^direct\b/i.test(n)) return 'direct';
  if (SEARCH.test(n.replace(/^www\./i, ''))) return 'search';
  return 'other';
}

/** 一个数：value 这一段，prev 上一段（没有是 null）；kind 决定页面怎么写（int 人数次数，可随“隐藏人数”藏起来）；better 是哪个方向算好 */
const num = (label, value, prev = null, kind = 'int', better = 'up') => ({ label, value: value ?? null, prev: prev ?? null, kind, better });

function withTimeout(p, ms = TIMEOUT) {
  let t;
  return Promise.race([p, new Promise((_, no) => (t = setTimeout(() => no(new Error(`${Math.round(ms / 1000)} 秒没读完`)), ms)))]).finally(() => clearTimeout(t));
}

/** 一节：读成功是 { status:'ok', nums, line, window }；没接的 { status:'none', why }；出错 { status:'error', why } */
async function section(base, fn) {
  try {
    const out = await withTimeout(fn());
    return { ...base, status: 'ok', ...out };
  } catch (e) {
    return { ...base, status: e.none ? 'none' : 'error', why: e.message };
  }
}
const none = (msg) => Object.assign(new Error(msg), { none: true });

// ---------- 各节 ----------

async function bizSection(stats, rep) {
  if (!stats) throw none('站点档案里没写它的业务库（stats），看不到注册、生成');
  const r = await rep;
  if (r.error) throw new Error(r.error);
  if (!r.rows?.length) throw none('库里这几天没有数');
  const n = r.now;
  const p = r.prev || {};
  const parts = [said('注册', n.signups, p.signups), said('成功生成', n.generations, p.generations)];
  // 失败率高的模型（和简报的口径一样：≥15%、失败 ≥10 个），挑最高的一个说
  const bad = (r.health?.models || [])
    .filter((m) => m.now.fail_rate !== null && m.now.fail_rate >= 0.15 && m.now.failed >= 10)
    .sort((a, b) => b.now.failed - a.now.failed)[0];
  const tail = bad ? `模型 ${bad.model} 失败率 ${pct(bad.now.fail_rate)}（失败 ${fmt(bad.now.failed)} 个）` : n.success_rate !== null && n.success_rate !== undefined ? `成功率 ${pct(n.success_rate, 1)}` : '';
  return {
    window: `${span(r.rows[0].day, r.rows.at(-1).day)}（UTC）`,
    nums: [
      num('注册', n.signups, p.signups),
      num('活跃用户（日均）', n.active_avg, p.active_avg),
      num('成功生成', n.generations, p.generations),
      num(r.basis === 'tasks' ? '成功率' : '成功率（估）', n.success_rate, p.success_rate ?? null, 'pct'),
    ],
    line: `${parts.join('，')}${tail ? `；${tail}` : ''}。`,
    viz: {
      signups: daily(r.prev_rows, r.rows, (x) => x.signups),
      generations: daily(r.prev_rows, r.rows, (x) => x.generations),
      active: daily(r.prev_rows, r.rows, (x) => x.active_users),
    },
  };
}

async function moneySection(stats, rep, flowP) {
  if (!stats) throw none('站点档案里没写它的业务库（stats），看不到订单');
  const [r, f] = await Promise.all([rep, flowP]);
  if (r.error) throw new Error(r.error);
  const n = r.now || {};
  const p = r.prev || {};
  const su = f && !f.error && !f.signups?.error ? f : null;
  const nums = [num('已付订单', n.paid_payments, p.paid_payments)];
  let line;
  let note = null;
  if (su) {
    const t = su.total;
    nums.push(num('付过钱的新用户', t.payers), num('新用户付的', t.revenue_cents, null, 'usd'), num('新用户付费率', t.signups ? t.payers / t.signups : null, null, 'pct'));
    note = `后三个数是 ${md(su.signups.since)} 到今天（UTC）注册的人，付款不限时间；已付订单是这几天所有用户的。`;
    const top = su.rows.filter((x) => x.revenue_cents > 0 && x.name !== UNKNOWN).sort((a, b) => b.revenue_cents - a.revenue_cents)[0];
    line = `${said('已付订单', n.paid_payments, p.paid_payments)}；${md(su.signups.since)} 到今天注册的 ${fmt(t.signups)} 人里 ${fmt(t.payers)} 人付过钱，共 ${usd(t.revenue_cents)}${top ? `，最多来自 ${top.name}（${usd(top.revenue_cents)}）` : ''}。`;
  } else {
    line = `${said('已付订单', n.paid_payments, p.paid_payments)}；${f?.signups?.missing ? '这个站没装注册来源，看不到金额和谁付的钱' : '读不到注册来源，看不到金额'}。`;
  }
  const viz = { paid: daily(r.prev_rows, r.rows, (x) => x.paid_payments) };
  if (su) viz.payers = { count: su.total.payers, revenue_cents: su.total.revenue_cents, signups: su.total.signups, since: su.signups.since };
  return { window: r.rows?.length ? `${span(r.rows[0].day, r.rows.at(-1).day)}（UTC）` : '', nums, line, note, viz };
}

async function trafficSection(domain, tsite, fresh) {
  if (!tsite) throw none('Plausible 里没有这个站');
  const o = await trafficStats({ site: domain, metric: 'overview', days: 15, fresh });
  const t = splitTraffic(o.rows || [], 7);
  if (!t.rows.length) throw none('Plausible 里还没有数');
  const from = t.rows[0].day;
  const to = t.rows.at(-1).day;
  const src = (await trafficBreakdown(domain, { period: 'custom', from, to, property: 'source', limit: 100, fresh })).rows || [];
  const all = src.reduce((a, r) => a + (Number(r.visitors) || 0), 0);
  const top = src.filter((r) => r.visitors > 0).slice(0, 2);
  const p = t.prev;
  return {
    window: `${span(from, to)}（${o.timezone || tsite.timezone || 'UTC'}）`,
    nums: [
      num('访客（每天相加）', t.now.visitors_days, p?.visitors_days),
      num('访问', t.now.visits, p?.visits),
      num('跳出率', t.now.bounce_rate, p?.bounce_rate, 'pct', 'down'),
      num('平均停留', t.now.visit_duration, p?.visit_duration, 'sec'),
    ],
    line: `${said('访客', t.now.visitors_days, p?.visitors_days)}${top.length && all ? `；最多来自 ${top.map((r) => `${r.name}（${pct(r.visitors / all)}）`).join('、')}` : ''}。`,
    links_extra: { from, to },
    viz: { visitors: daily((o.rows || []).slice(0, -1).slice(-14, -t.rows.length), t.rows, (x) => x.visitors) },
  };
}

// AI 渠道：从 AI 点进来的访客（Plausible）→ 注册 → 付钱（站点记的注册来源）。
// 访客和注册用访客流向那一份（这 7 天加今天）；没有业务库的站只有访客，按同样的日子另查一次 Plausible；
// Plausible 里没有的站只有注册那一半
const shiftDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
async function aiSection(domain, stats, tsite, flowP, fresh) {
  const f = flowP ? await flowP : null;
  const flow = f && !f.error ? f : null;
  let rows = [];
  let all = 0;
  let win = null;
  let tracked = false;
  if (flow && !flow.traffic?.error) {
    rows = flow.rows.filter((r) => isAiSource(r.name));
    all = flow.rows.reduce((a, r) => a + r.visitors, 0);
    win = { from: flow.traffic.from, to: flow.traffic.to, tz: flow.traffic.timezone };
    tracked = !flow.signups?.error;
  } else if (tsite) {
    const to = dayIn(tsite.timezone);
    const from = shiftDay(to, -7);
    const src = (await trafficBreakdown(domain, { period: 'custom', from, to, property: 'source', limit: 300, fresh })).rows || [];
    rows = src.filter((r) => isAiSource(r.name)).map((r) => ({ name: r.name, visitors: Number(r.visitors) || 0, signups: 0, payers: 0, revenue_cents: 0 }));
    all = src.reduce((a, r) => a + (Number(r.visitors) || 0), 0);
    win = { from, to, tz: tsite.timezone };
  } else if (flow && !flow.signups?.error) {
    rows = flow.rows.filter((r) => isAiSource(r.name));
    tracked = true;
  }
  if (!win && !tracked) {
    // 访客流向没读成、注册来源读出错（不是没装）的，照实说
    const err = f?.error || (flow?.signups?.error && !flow.signups.missing ? flow.signups.error : null);
    if (err) throw new Error(err);
    throw none(`${stats ? 'Plausible 里没有这个站，也没装注册来源' : 'Plausible 里没有这个站，站点档案里也没写业务库'}，看不到从 AI 来的人`);
  }
  const v = rows.reduce((a, r) => a + r.visitors, 0);
  const t = Object.fromEntries(['signups', 'payers', 'revenue_cents'].map((k) => [k, rows.reduce((a, r) => a + (r[k] || 0), 0)]));
  const nums = [];
  if (win) nums.push(num('从 AI 来的访客', v), num('占全部访客', all ? v / all : null, null, 'pct'));
  if (tracked) nums.push(num('从 AI 来的注册', t.signups), num('付过钱', t.payers));
  // 来自哪几家：有访客按访客排，只有注册那一半时按注册排
  const by = win ? 'visitors' : 'signups';
  const names = rows.filter((r) => r[by] > 0).sort((a, b) => b[by] - a[by]).slice(0, 3);
  const parts = [];
  if (win) parts.push(v ? `从 AI 点进来 ${fmt(v)} 个访客（${names.map((r) => `${r.name} ${fmt(r.visitors)}`).join('、')}），占全部 ${all ? pct(v / all, 1) : '–'}` : '这几天没有从 AI 点进来的访客');
  if (tracked) {
    const paid = `${fmt(t.payers)} 人付过钱${t.revenue_cents ? `（${usd(t.revenue_cents)}）` : ''}`;
    if (!t.signups) parts.push('没有从 AI 来的注册');
    else parts.push(win ? `注册 ${fmt(t.signups)} 个，${paid}` : `从 AI 来的注册 ${fmt(t.signups)} 个（${names.map((r) => `${r.name} ${fmt(r.signups)}`).join('、')}），${paid}`);
  }
  const notes = [];
  if (win && tracked) notes.push(`访客按 ${win.tz || 'UTC'} 分天，注册按 UTC`);
  if (win && !tracked) notes.push(stats ? '没装注册来源，看不到 AI 来的人注册没有' : '没写业务库，看不到注册');
  if (!win) notes.push('Plausible 里没有这个站，看不到从 AI 点进来的访客');
  // 画成一条链：点进来 → 注册 → 付钱。量不到的那一环是 null
  const chain = {
    visitors: win ? v : null,
    share: win && all ? v / all : null,
    sources: names.map((r) => ({ name: r.name, visitors: r.visitors, signups: r.signups })),
    signups: tracked ? t.signups : null,
    payers: tracked ? t.payers : null,
    revenue_cents: tracked ? t.revenue_cents : null,
  };
  return {
    window: win ? `${span(win.from, win.to)}（${win.tz || 'UTC'}）` : `${span(flow.signups.since, new Date().toISOString().slice(0, 10))}（UTC）`,
    viz: { chain },
    nums,
    line: `${parts.join('；')}。`,
    note: `${notes.join('；')}。认作 AI 的来源：chatgpt.com、perplexity.ai、claude.ai、copilot、deepseek 这类（gemini.google.com 算在 Google 里，分不出来）。`,
  };
}

async function ga4Section(domain, fresh) {
  // 没装 GA4 脚本（404）算没接，不算出错
  const ov = await ga4Overview({ range: '7d', fresh }).catch((e) => {
    throw e.status === 404 ? none(e.message) : e;
  });
  const s = (ov.sites || []).find((x) => x.site === domain);
  if (!s) throw none('GA4 里没有找到这个站的媒体资源');
  if (s.error) throw new Error(s.error);
  const w = ga4Window('7d', s.time_zone);
  return {
    window: `${span(w.from, w.to)}（${s.time_zone}）`,
    nums: [
      num('活跃用户', s.now.activeUsers, s.prev?.activeUsers),
      num('新用户', s.now.newUsers, s.prev?.newUsers),
      num('会话', s.now.sessions, s.prev?.sessions),
      num('每次会话互动', s.now.engagement, s.prev?.engagement, 'sec'),
    ],
    line: `${said('活跃用户', s.now.activeUsers, s.prev?.activeUsers)}${s.top ? `；会话最多来自 ${s.top.query}${s.top.share !== null && s.top.share !== undefined ? `（${pct(s.top.share)}）` : ''}` : ''}。`,
  };
}

async function gscSection(domain) {
  const g = await gscWeek(domain).catch((e) => {
    throw /没有|not found|归档/.test(e.message) ? none(e.message) : e;
  });
  return {
    window: `${span(g.from, g.to)}（太平洋时间，补完数的 7 天）`,
    nums: [
      num('点击', g.now.clicks, g.prev.clicks),
      num('展示', g.now.impressions, g.prev.impressions),
      num('点击率', g.now.ctr, g.prev.ctr, 'pct'),
      num('平均排名', g.now.position, g.prev.position, 'pos', 'down'),
    ],
    line: `${said('点击', g.now.clicks, g.prev.clicks)}，${said('展示', g.now.impressions, g.prev.impressions)}${g.top.length ? `；点得最多的词：${g.top.map((q) => `“${q.key}”`).join('、')}` : '；这几天没有带来点击的词'}。`,
    from: g.from,
    to: g.to,
    viz: {
      clicks: daily(g.days?.slice(0, -7), g.days?.slice(-7), (x) => x.clicks),
      impressions: daily(g.days?.slice(0, -7), g.days?.slice(-7), (x) => x.impressions),
      top: g.top.map((q) => ({ key: q.key, clicks: q.clicks })),
    },
  };
}

async function bingSection(domain) {
  const ov = await bingOverview({ range: '7d' });
  if (!ov.available) throw none(ov.reason || '读不到 Bing 归档');
  const s = (ov.sites || []).find((x) => x.site === domain);
  if (!s) {
    const m = (ov.missing || []).find((x) => x.site === domain);
    throw none(m?.waiting ? 'Bing 已经接上，还在等第一批数' : 'Bing 归档里没有这个站');
  }
  return {
    window: `${span(ov.from, ov.to)}（Bing 归档最新的 7 天）`,
    nums: [num('点击', s.now.clicks, s.prev?.clicks), num('展示', s.now.impressions, s.prev?.impressions), num('点击率', s.now.ctr, s.prev?.ctr, 'pct')],
    line: `${said('点击', s.now.clicks, s.prev?.clicks)}，${said('展示', s.now.impressions, s.prev?.impressions)}${s.top?.clicks ? `；点得最多的词：“${s.top.query}”` : ''}。`,
    viz: { top: s.top?.clicks ? [{ key: s.top.query, clicks: s.top.clicks }] : [] },
  };
}

function linksSection(domain) {
  const { totals: t } = listBacklinks({ site: domain });
  if (!t.count) throw none('没给这个站买过外链');
  const cur = Object.keys(t.spent);
  const spent = cur.length === 1 && cur[0] === 'USD' ? t.spent.USD * 100 : null;
  const parts = [];
  if (t.problems) parts.push(`${fmt(t.problems)} 条有毛病（链接不见了、写错了、noindex 这类）`);
  if (t.not_indexed) parts.push(`${fmt(t.not_indexed)} 条已发还没收录`);
  if (t.ordered) parts.push(`${fmt(t.ordered)} 条还在等发`);
  if (t.unpaid_count) parts.push(`${fmt(t.unpaid_count)} 条没付钱`);
  return {
    window: '全部（不分日子）',
    nums: [
      num('买过', t.count),
      num('已发', t.published),
      num('已收录', t.indexed),
      spent !== null ? num('花了', spent, null, 'usd') : num('等发', t.ordered),
    ],
    line: parts.length ? `${parts.join('，')}。` : `已发的 ${fmt(t.published)} 条都收录了，没发现毛病。`,
    note: spent === null && cur.length ? `花费有几种币：${cur.map((c) => `${c} ${fmt(t.spent[c])}`).join('、')}` : null,
    // 画成一条进度：已收录、没收录、还没查、等发、别的状态；有毛病的另外标
    viz: { indexed: t.indexed, not_indexed: t.not_indexed, unknown: t.index_unknown, ordered: t.ordered, other: Math.max(0, t.count - t.published - t.ordered), problems: t.problems, unpaid: t.unpaid_count },
  };
}

async function mailSection(domain) {
  const l = await mailList({ view: 'pending', limit: 1 });
  if (!l.available) throw none(l.reason || '读不到邮件归档');
  const boxes = (l.boxes || []).filter((b) => b.site === domain && !b.gone);
  if (!boxes.length) throw none('这个站没有接客服邮箱');
  const tot = (k) => boxes.reduce((a, b) => a + (b[k] || 0), 0);
  const last = boxes.reduce((m, b) => Math.max(m, b.last_in_at || 0), 0);
  const ago = last ? Math.floor((Date.now() - last) / 86400_000) : null;
  const pending = tot('pending');
  return {
    window: '待回复是现在；来信是最近 7 天',
    nums: [num('待回复', pending, null, 'int', 'down'), num('这周来信', tot('week_in')), num('没读的', tot('unread'), null, 'int', 'down')],
    line: `${pending ? `有 ${fmt(pending)} 个会话等着回` : '没有等着回的'}${ago === null ? '' : `；最近一封来信是${ago === 0 ? '今天' : ago === 1 ? '昨天' : ` ${ago} 天前`}`}。`,
    boxes: boxes.map((b) => b.box),
    viz: { ago },
  };
}

async function projectSection(domain, index) {
  const name = domainProjects([domain])[domain];
  if (!name) throw none('这个站还没归到任何项目里');
  if (!index) throw none('没有记录索引');
  const p = await projectDetail(index, name);
  return {
    window: '待办是现在；记录是最近 30 天',
    nums: [num('没做完的待办', p.open, null, 'int', 'down'), num('过期的', p.overdue, null, 'int', 'down'), num('记录', p.totals?.records), num('提交', p.totals?.git)],
    line: `${p.next ? `下一件：${String(p.next.text).slice(0, 60)}${p.next.due ? `（${md(p.next.due)} 到期）` : ''}` : '没有没做完的待办'}${p.last ? `；最后一次动是 ${md(p.last)}` : ''}。`,
    viz: { next: p.next ? { text: String(p.next.text).slice(0, 120), due: p.next.due || null } : null, last: p.last || null },
  };
}

/**
 * 一个站的全景。domain 是站点档案里的域名（旧域名也认）。
 * { domain, site(业务库的名字), project, status, aliases, tags, tag_line, sections: [...], flow, fetched_at }
 * tags 是模板、支付、语言、品类（档案写了的为准，语言没写就读代码），tag_line 是写成短字的几个
 * 每节 { key, title, href, links, status: ok|none|error, window, nums, line, why, note, viz }
 * viz 是画图用的：每天的走势 { days, cur, values }（前一段 + 这一段）、AI 那条链、外链各状态的条数这类；flow.rows 多一个 kind（ai/search/direct/other/unknown）
 */
export async function sitePanorama(domain, { index = null, fresh = false } = {}) {
  const reg = registrySite(domain);
  if (!reg) throw Object.assign(new Error(`站点档案里没有 ${domain}`), { status: 404 });
  const d = reg.domain;
  const stats = reg.stats;
  const enc = encodeURIComponent;
  const tsite = (await listTrafficSites({ fresh }).catch(() => [])).find((x) => x.domain === d) || null;
  // 业务库和访客流向两节共用，各读一次
  const rep = stats ? withTimeout(siteReport(stats, { days: 7, fresh })).catch((e) => ({ error: e.message })) : null;
  const flowP = stats ? withTimeout(siteFlow(stats, d, { days: 7, fresh })).catch((e) => ({ error: e.message })) : Promise.resolve(null);
  const project = domainProjects([d])[d] || null;
  const sections = await Promise.all([
    section({ key: 'biz', title: '业务', href: stats ? `#/data/${enc(stats)}` : null, links: stats ? [{ label: '数据页', href: `#/data/${enc(stats)}` }, { label: '作品', href: `#/works/${enc(stats)}` }] : [] }, () => bizSection(stats, rep)),
    section({ key: 'money', title: '付费', href: stats ? `#/data/${enc(stats)}` : null, links: stats ? [{ label: '数据页的订单和来源', href: `#/data/${enc(stats)}` }] : [] }, () => moneySection(stats, rep, flowP)),
    section({ key: 'traffic', title: '流量（Plausible）', href: `#/traffic/${enc(d)}`, links: [{ label: '流量页', href: `#/traffic/${enc(d)}` }] }, () => trafficSection(d, tsite, fresh)),
    section({ key: 'ai', title: 'AI 渠道', href: stats ? `#/data/${enc(stats)}` : `#/traffic/${enc(d)}`, links: [...(stats ? [{ label: '数据页的访客流向', href: `#/data/${enc(stats)}` }] : []), { label: '流量页', href: `#/traffic/${enc(d)}` }] }, () => aiSection(d, stats, tsite, stats ? flowP : null, fresh)),
    section({ key: 'ga4', title: 'GA4', href: `#/ga4/${enc(d)}`, links: [{ label: 'GA4 页', href: `#/ga4/${enc(d)}` }] }, () => ga4Section(d, fresh)),
    section({ key: 'gsc', title: '搜索（GSC）', href: `#/gsc/${enc(d)}`, links: [{ label: 'GSC 页', href: `#/gsc/${enc(d)}` }] }, () => gscSection(d)),
    section({ key: 'bing', title: '搜索（Bing）', href: `#/bing/${enc(d)}`, links: [{ label: 'Bing 页', href: `#/bing/${enc(d)}` }] }, () => bingSection(d)),
    section({ key: 'links', title: '外链', href: `#/links?s=${enc(d)}`, links: [{ label: '外链页', href: `#/links?s=${enc(d)}` }] }, async () => linksSection(d)),
    section({ key: 'mail', title: '客服邮件', href: null, links: [] }, () => mailSection(d)),
    section({ key: 'project', title: '项目', href: project ? `#/projects/${enc(project)}` : null, links: project ? [{ label: '项目页', href: `#/projects/${enc(project)}` }] : [] }, () => projectSection(d, index)),
  ]);
  // 有了数据才知道的链接：GSC 按补完的那 7 天打开，客服按邮箱打开
  for (const s of sections) {
    if (s.key === 'gsc' && s.from) s.links = [{ label: 'GSC 页（同样这 7 天）', href: `#/gsc/${enc(d)}?r=custom&from=${s.from}&to=${s.to}` }];
    if (s.key === 'traffic' && s.links_extra) s.links = [{ label: '流量页（同样这 7 天）', href: `#/traffic/${enc(d)}?period=custom&from=${s.links_extra.from}&to=${s.links_extra.to}` }];
    if (s.key === 'mail' && s.boxes) s.links = s.boxes.map((b) => ({ label: b, href: `#/mail/${enc(b)}` }));
    s.href = s.links[0]?.href || s.href;
    delete s.links_extra;
    delete s.boxes;
    delete s.from;
    delete s.to;
  }
  const flow = stats ? await flowP : null;
  return {
    domain: d,
    site: stats,
    project,
    status: reg.status,
    aliases: reg.aliases,
    tags: siteTags(reg),
    tag_line: tagsLine(siteTags(reg)),
    sections,
    flow: flow && !flow.error ? { ...flow, rows: (flow.rows || []).map((r) => ({ ...r, kind: sourceKind(r.name) })) } : flow ? { error: flow.error } : null,
    fetched_at: new Date().toISOString(),
  };
}
