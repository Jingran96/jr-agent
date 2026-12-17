// 总览（侧栏“总览”，#/overview）：所有站一张总表，一个站一行，业务、付费、流量、GA4、搜索、外链、客服邮件、待办各一两个数，
// 不用在各个分栏之间跳。点一行进这个站的全景（panorama.mjs），那里是同样这些数的展开。
//
// 页面先拿站点名单（overviewSites，只读本机档案），再分几路读各数据源（overviewPart），哪路先回来先填哪几列：
// GSC、Bing、外链、邮件、待办读本机文件，马上就有；业务库、Plausible、GA4 要联网，慢的不拖别的列，读不到的只影响那几列。
// 各路都用数据源自己的总览函数和缓存，和数据页、流量页、GSC 页看到的是同一份数。日子也照各自的：
// 业务库最近 7 个完整日（UTC），Plausible 最近 7 个完整日（站点时区），GA4 最近 7 天，GSC 补完数的 7 天，Bing 归档里最新的 7 天；
// 涨跌都和紧挨着的前一段比。
import { registrySite, registrySites } from './registry.mjs';
import { sitesBoard } from './sites.mjs';
import { trafficBoard } from './traffic.mjs';
import { ga4Overview } from './ga4.mjs';
import { gscOverview } from './gsc.mjs';
import { bingOverview } from './bing.mjs';
import { listBacklinks } from './backlinks.mjs';
import { mailList } from './mail.mjs';
import { domainProjects, projectsOverview } from './projects.mjs';

export const OVERVIEW_PARTS = ['biz', 'traffic', 'ga4', 'gsc', 'bing', 'links', 'mail', 'project'];
const TIMEOUT = 45_000;

const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const span = (from, to) => (from && to ? `${md(from)} – ${md(to)}` : '');
/** 这一段和前一段：前一段没有（新站、数据源没给）是 null，页面就不写涨跌 */
const pair = (now, prev) => ({ now: now ?? null, prev: prev ?? null });
/** 别的数据源里的域名对到档案的域名上（旧域名也认），档案里没有的不要 */
const home = (d) => registrySite(d)?.domain || null;
const none = (msg) => Object.assign(new Error(msg), { none: true });

function withTimeout(p, ms = TIMEOUT) {
  let t;
  return Promise.race([p, new Promise((_, no) => (t = setTimeout(() => no(new Error(`${Math.round(ms / 1000)} 秒没读完`)), ms)))]).finally(() => clearTimeout(t));
}

/**
 * 表上的站：档案里的每个站，带归哪个项目、业务库叫什么。在运营的在前，暂停的页面折在最下面。
 * { sites: [{ domain, status, project, stats, aliases }], parts }
 */
export function overviewSites() {
  const reg = registrySites();
  const owner = domainProjects(reg.map((s) => s.domain));
  const sites = reg
    .map((s) => ({ domain: s.domain, status: s.status, project: owner[s.domain] || null, stats: s.stats, aliases: s.aliases }))
    .sort((a, b) => (a.status === 'paused') - (b.status === 'paused') || a.domain.localeCompare(b.domain));
  return { sites, parts: OVERVIEW_PARTS };
}

// ---------- 各路 ----------
// 每路返回 { window, rows: { 域名: {...} } }；某个站读不到写 rows[域名] = { error }；这一路整个没接就 throw none(原因)

async function bizPart(fresh) {
  const byStats = new Map(registrySites().filter((s) => s.stats).map((s) => [s.stats, s.domain]));
  if (!byStats.size) throw none('站点档案里没有写业务库（stats）的站');
  const board = await sitesBoard({ days: 7, fresh });
  const rows = {};
  let win = null;
  for (const s of board.sites) {
    const d = byStats.get(s.site);
    if (!d) continue;
    if (s.error) {
      rows[d] = { error: s.error };
      continue;
    }
    const n = s.now || {};
    const p = s.prev || null;
    rows[d] = {
      signups: pair(n.signups, p?.signups),
      active: pair(n.active_avg, p?.active_avg),
      generations: pair(n.generations, p?.generations),
      success: pair(n.success_rate, p?.success_rate),
      paid: pair(n.paid_payments, p?.paid_payments),
      today: s.today ? { signups: s.today.signups ?? null, paid: s.today.paid_payments ?? null } : null,
    };
    if (!win && s.rows?.length) win = `${span(s.rows[0].day, s.rows.at(-1).day)}（UTC）`;
  }
  return { window: win || '最近 7 个完整日（UTC）', rows };
}

async function trafficPart(fresh) {
  const board = await trafficBoard({ days: 7, fresh });
  if (!board.sites.length) throw none('Plausible 里还没有配置站点');
  const rows = {};
  let win = null;
  for (const s of board.sites) {
    const d = home(s.site);
    if (!d) continue;
    if (s.error) {
      rows[d] = { error: s.error };
      continue;
    }
    rows[d] = {
      visitors: pair(s.now?.visitors_avg, s.prev?.visitors_avg),
      visitors_days: pair(s.now?.visitors_days, s.prev?.visitors_days),
      bounce: pair(s.now?.bounce_rate, s.prev?.bounce_rate),
      top: s.top ? { name: s.top.name, share: s.top.share } : null,
      today: s.today?.visitors ?? null,
    };
    if (!win && s.range) win = `${span(s.range.from, s.range.to)}（${s.timezone === 'Asia/Shanghai' ? '北京时间' : s.timezone || 'UTC'}）`;
  }
  return { window: win || '最近 7 个完整日', rows };
}

async function ga4Part(fresh) {
  // 没装 GA4 脚本（404）算没接，不算出错
  const ov = await ga4Overview({ range: '7d', fresh }).catch((e) => {
    throw e.status === 404 ? none(e.message) : e;
  });
  if (ov.available === false) throw none(ov.reason || '读不到 GA4');
  const rows = {};
  for (const s of ov.sites || []) {
    const d = home(s.site);
    if (!d) continue;
    if (s.error) {
      rows[d] = { error: s.error };
      continue;
    }
    rows[d] = {
      users: pair(s.now?.activeUsers, s.prev?.activeUsers),
      new_users: pair(s.now?.newUsers, s.prev?.newUsers),
      sessions: pair(s.now?.sessions, s.prev?.sessions),
    };
  }
  return { window: ov.from ? `${span(ov.from, ov.to)}（站点时区）` : '最近 7 天', rows };
}

async function gscPart() {
  // 补完数的 7 天：最后两三天 GSC 还在补，和前一段比会像是跌了。项目页、全景页也是这一段
  const ov = await gscOverview({ range: '7d', settled: true });
  if (!ov.available) throw none(ov.reason || '读不到 GSC 归档');
  const rows = {};
  for (const s of ov.sites || []) {
    const d = home(s.site);
    if (!d) continue;
    rows[d] = {
      clicks: pair(s.now?.clicks, s.prev?.clicks),
      impressions: pair(s.now?.impressions, s.prev?.impressions),
      position: pair(s.now?.impressions ? s.now.position : null, s.prev?.impressions ? s.prev.position : null),
      top: s.top?.clicks ? s.top.query : null,
    };
  }
  // 档案里在运营、GSC 归档里还没有的站
  const missing = (ov.missing || []).map((m) => home(m.site)).filter(Boolean);
  return { window: `${span(ov.from, ov.to)}（太平洋时间，补完数的 7 天）`, rows, missing, from: ov.from, to: ov.to };
}

async function bingPart() {
  const ov = await bingOverview({ range: '7d' });
  if (!ov.available) throw none(ov.reason || '读不到 Bing 归档');
  const rows = {};
  for (const s of ov.sites || []) {
    const d = home(s.site);
    if (!d) continue;
    rows[d] = {
      clicks: pair(s.now?.clicks, s.prev?.clicks),
      impressions: pair(s.now?.impressions, s.prev?.impressions),
      top: s.top?.clicks ? s.top.query : null,
    };
  }
  const waiting = (ov.missing || []).filter((m) => m.waiting).map((m) => home(m.site)).filter(Boolean);
  return { window: `${span(ov.from, ov.to)}（Bing 归档最新的 7 天）`, rows, waiting };
}

function linksPart() {
  const { sites } = listBacklinks();
  const rows = {};
  for (const { name } of sites) {
    const d = home(name);
    if (!d) continue;
    const t = listBacklinks({ site: name }).totals;
    const cur = Object.keys(t.spent || {});
    rows[d] = {
      count: t.count,
      published: t.published,
      indexed: t.indexed,
      not_indexed: t.not_indexed,
      ordered: t.ordered,
      problems: t.problems,
      unpaid: t.unpaid_count,
      // 都是美元才合成一个数（分），几种币混着的不加
      spent_cents: cur.length === 1 && cur[0] === 'USD' ? Math.round(t.spent.USD * 100) : null,
    };
  }
  return { window: '全部（不分日子）', rows };
}

async function mailPart() {
  const l = await mailList({ view: 'pending', limit: 1 });
  if (!l.available) throw none(l.reason || '读不到邮件归档');
  const rows = {};
  for (const b of l.boxes || []) {
    const d = b.site && !b.gone ? home(b.site) : null;
    if (!d) continue;
    const r = (rows[d] ??= { pending: 0, week_in: 0, unread: 0, boxes: [], last_in_at: 0 });
    r.pending += b.pending || 0;
    r.week_in += b.week_in || 0;
    r.unread += b.unread || 0;
    r.last_in_at = Math.max(r.last_in_at, b.last_in_at || 0);
    if (!r.boxes.includes(b.box)) r.boxes.push(b.box);
  }
  for (const r of Object.values(rows)) r.last_in_at ||= null;
  return { window: '待回复是现在，来信是最近 7 天', rows };
}

async function projectPart(index) {
  if (!index) throw none('没有记录索引');
  const ov = await projectsOverview(index);
  const byName = new Map(ov.projects.map((p) => [p.name, p]));
  const reg = registrySites();
  const owner = domainProjects(reg.map((s) => s.domain));
  // 一个项目有好几个站（demobanana-2.com 和 demobanana25.app）：每行都写，页面标明是几个站合用的
  const shared = {};
  for (const s of reg) if (owner[s.domain]) shared[owner[s.domain]] = (shared[owner[s.domain]] || 0) + 1;
  const rows = {};
  for (const s of reg) {
    const p = byName.get(owner[s.domain]);
    if (!p) continue;
    rows[s.domain] = {
      name: p.name,
      open: p.open ?? 0,
      overdue: p.overdue ?? 0,
      asks: p.asks ?? 0,
      last: p.last || null,
      status: p.status || null,
      next: p.next ? { text: String(p.next.text || '').slice(0, 120), due: p.next.due || null } : null,
      sites: shared[p.name] || 1,
    };
  }
  return { window: '待办是现在', rows };
}

const PARTS = {
  biz: ({ fresh }) => bizPart(fresh),
  traffic: ({ fresh }) => trafficPart(fresh),
  ga4: ({ fresh }) => ga4Part(fresh),
  gsc: () => gscPart(),
  bing: () => bingPart(),
  links: async () => linksPart(),
  mail: () => mailPart(),
  project: ({ index }) => projectPart(index),
};

/**
 * 总表的一路数据。读成功 { src, status:'ok', window, rows, ... }；没接 { src, status:'none', why }；出错 { src, status:'error', why }。
 * 不认识的 src 是 400
 */
export async function overviewPart(src, { index = null, fresh = false } = {}) {
  if (!Object.hasOwn(PARTS, src)) throw Object.assign(new Error(`不认识的数据源：${String(src).slice(0, 20)}`), { status: 400 });
  try {
    const out = await withTimeout(PARTS[src]({ index, fresh }));
    return { src, status: 'ok', ...out, fetched_at: new Date().toISOString() };
  } catch (e) {
    return { src, status: e.none ? 'none' : 'error', why: e.message };
  }
}
