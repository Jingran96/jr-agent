// 搜索数据（Bing Webmaster Tools）：读本机归档，只读打开，不联网、不碰密钥。
// 归档在 data/archive/bing.sqlite，由 connectors/bing-archive.mjs 写（“接数据”页填了 API Key，jr-agent 开着时每 6 小时拉一次），
// 按站点档案里在运营、Bing 里验证过的站；本机原来就有 ~/.config/jingran/archive/bing.sqlite 的接着读那个。
//
// 归档里的数（Bing 接口只给这些）：
// - 整站每天（site_daily）：点击、展示，没有排名。日期是 UTC 的日子，一般到前天或昨天。
//   一个站在 Bing 有数据之前的日子算“没有数据”（null），不算 0
// - 关键词、网页只按周（weekly）：一周是周五到周四，week 列是那周的第一天。正在过的这一周要等周五才有。
//   表格按周算：一周里有 4 天以上落在选的时间段里就算进来；时间段太短一周都凑不上时，退成“有重叠就算”
// - 设备、国家、搜索类型（Web / Chat）接口不给，页面上指到 Bing 网页去看
//
// 汇总：点击率 = 点击 ÷ 展示；平均排名（只有关键词、网页才有）按展示加权，用的是 Bing 的“平均展示排名”。
//
// 测试时（JOT_DATA 或 JOT_AICODING 指到临时目录）不读真实归档，除非用 JOT_BING_DB 明确指定。
import fs from 'node:fs';
import { bingSource } from './connect-files.mjs';
import { loadSqlite, addDays, addMonths, daysBetween } from './gsc.mjs';
import { domainProjects } from './projects.mjs';
import { registrySite, registrySites } from './registry.mjs';

// 和 Bing 网页一样的时间段；custom 要带 from / to
export const BING_RANGES = ['7d', '30d', '3m', '6m', '12m', '18m', '24m', 'custom'];
// 对比：prev 紧挨着的上一段，yoy 去年同期，custom 自己选（pf / pt）
export const BING_CMPS = ['prev', 'yoy', 'custom'];
const DIMS = ['query', 'page'];
const SORTS = ['key', 'clicks', 'impressions', 'ctr', 'position'];
const LIMITS = [10, 25, 50, 100, 500];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function bingFile() {
  return bingSource().file;
}

class BingError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

async function openArchive() {
  const file = bingFile();
  if (!file || !fs.existsSync(file)) return { reason: '还没有 Bing 归档' };
  const Db = await loadSqlite();
  if (!Db) return { reason: '这个 Node 版本没有 node:sqlite，要 Node 22.13 以上' };
  const db = new Db(file, { readOnly: true });
  if (!db.prepare("select 1 from sqlite_master where type = 'table' and name = 'site_daily'").get()) {
    db.close();
    return { reason: 'Bing 归档是空的' };
  }
  return { db };
}

async function withArchive(fn, empty) {
  const a = await openArchive();
  if (!a.db) return { available: false, reason: a.reason, ...empty };
  try {
    return fn(a);
  } finally {
    a.db.close();
  }
}

const days = (from, to) => Array.from({ length: daysBetween(from, to) + 1 }, (_, i) => addDays(from, i));
const rangeOf = (r, fallback = '3m') => (BING_RANGES.includes(r) ? r : fallback);
const cmpOf = (c) => (BING_CMPS.includes(c) ? c : null);

/**
 * 时间段 → 这一段和拿来比的那一段。到归档里最新那天为止。
 * 返回 { from, to, prev_from, prev_to, keys, prev_keys }；prev 默认是紧挨着的上一段（一样长）
 */
function windowOf(a, range, { from: cf, to: ct, cmp, pf, pt } = {}) {
  const latest = a.db.prepare('select max(date) as d from site_daily').get()?.d;
  if (!latest) throw new BingError('归档里还没有数据', 404);
  let from;
  let to = latest;
  if (range === 'custom') {
    if (!DATE.test(cf || '') || !DATE.test(ct || '') || cf > ct) throw new BingError('自定义时间段要写开始和结束日期（YYYY-MM-DD），开始不能晚于结束');
    from = cf;
    to = ct > latest ? latest : ct;
    if (from > to) from = to;
    if (daysBetween(from, to) > 800) throw new BingError('时间段太长');
  } else if (range.endsWith('d')) from = addDays(to, -(Number(range.slice(0, -1)) - 1));
  else from = addDays(addMonths(to, -Number(range.slice(0, -1))), 1);
  let prevFrom;
  let prevTo;
  if (cmp === 'yoy') {
    prevFrom = addMonths(from, -12);
    prevTo = addMonths(to, -12);
  } else if (cmp === 'custom') {
    if (!DATE.test(pf || '') || !DATE.test(pt || '') || pf > pt) throw new BingError('自定义对比要写拿来比的那一段的开始和结束日期（YYYY-MM-DD）');
    if (daysBetween(pf, pt) > 800) throw new BingError('对比的时间段太长');
    prevFrom = pf;
    prevTo = pt;
  } else {
    prevTo = addDays(from, -1);
    prevFrom = addDays(prevTo, -daysBetween(from, to));
  }
  return { from, to, prev_from: prevFrom, prev_to: prevTo, keys: days(from, to), prev_keys: days(prevFrom, prevTo) };
}
const strip = ({ keys, prev_keys, ...w }) => w;

const pack = (r) => ({
  clicks: r?.clicks ?? 0,
  impressions: r?.impressions ?? 0,
  ctr: r?.impressions ? r.clicks / r.impressions : null,
});

/** 每天的序列：没数据的日子补 0；这个站在 Bing 有数据之前的日子是 null（图上断开，不算 0） */
function fill(keys, rows, first) {
  const by = new Map(rows.map((r) => [r.t, r]));
  return keys.map((t) => (first && t >= first ? { t, ...pack(by.get(t)) } : { t, clicks: null, impressions: null, ctr: null }));
}
const sum = (series) => {
  const t = { clicks: 0, impressions: 0 };
  for (const p of series) {
    t.clicks += p.clicks ?? 0;
    t.impressions += p.impressions ?? 0;
  }
  return pack(t);
};

function firstDates(a) {
  return new Map(a.db.prepare('select site, min(date) as d from site_daily group by site').all().map((r) => [r.site, r.d]));
}

/**
 * 时间段 → 算进来的那几周（week 是周五，一周到下周四）。一周里 4 天以上在这段里才算；
 * 一周都没有时退成有重叠就算。site 给了就只看这个站有数据的周。返回 { lo, hi, from, to, n } 或 null
 */
function weeksOf(a, site, from, to) {
  const q = a.db.prepare(`select min(week) as lo, max(week) as hi, count(distinct week) as n from weekly where ${site ? 'site = ? and ' : ''}week between ? and ?`);
  for (const [lo, hi] of [[addDays(from, -3), addDays(to, -3)], [addDays(from, -6), to]]) {
    const r = q.get(...(site ? [site] : []), lo, hi);
    if (r?.n) return { lo, hi, from: r.lo, to: addDays(r.hi, 6), n: r.n };
  }
  return null;
}

function updatedAt(a) {
  return a.db.prepare('select max(fetched_at) as at from site_meta').get()?.at || null;
}

function liveOwners() {
  const live = registrySites().filter((s) => s.status === 'live').map((s) => s.domain);
  return { live, owner: domainProjects(live) };
}

function hasBingFetch(a, site) {
  return Boolean(a.db.prepare('select 1 from site_meta where site = ? and fetched_at is not null and error is null').get(site));
}

function checkSite(a, raw) {
  const reg = registrySite(raw);
  if (!reg || reg.status !== 'live') throw new BingError('站点档案里没有这个在运营的站', 404);
  const site = reg.domain;
  if (!a.db.prepare('select 1 from site_daily where site = ? limit 1').get(site)) {
    const reason = hasBingFetch(a, site) ? 'Bing 已接入，暂未返回搜索数据' : '没有 Bing 归档：要先在 Bing Webmaster Tools 里添加并验证这个站（可以从 GSC 导入）';
    throw new BingError(`${site} ${reason}`, 404);
  }
  return site;
}

/**
 * 流量页的 Bing 总览：每个在运营的站一张卡。range 只有 7d / 30d / 3m。
 * { available, range, from, to, prev_from, prev_to, updated_at, sites: [{ site, project, now, prev, series, top, first_date }], missing: [{ site, project, waiting? }] }
 */
export async function bingOverview({ range = '7d' } = {}) {
  const r = ['7d', '30d', '3m'].includes(range) ? range : '7d';
  return withArchive((a) => {
    const w = windowOf(a, r);
    const { live, owner } = liveOwners();
    const first = firstDates(a);
    const grab = (f, t) => {
      const by = new Map();
      for (const x of a.db.prepare('select site, date as t, clicks, impressions from site_daily where date between ? and ?').all(f, t)) (by.get(x.site) ?? by.set(x.site, []).get(x.site)).push(x);
      return by;
    };
    const now = grab(w.from, w.to);
    const prev = grab(w.prev_from, w.prev_to);
    // 每站点击最多的关键词（按周的数），占的是同样那几周所有关键词点击的多少
    const weeks = weeksOf(a, null, w.from, w.to);
    const tops = new Map();
    const totals = new Map();
    if (weeks) {
      for (const x of a.db.prepare("select site, key, sum(clicks) as clicks, sum(impressions) as impressions from weekly where dim = 'query' and week between ? and ? group by site, key").all(weeks.lo, weeks.hi)) {
        totals.set(x.site, (totals.get(x.site) ?? 0) + x.clicks);
        const t = tops.get(x.site);
        if (!t || x.clicks > t.clicks || (x.clicks === t.clicks && x.impressions > t.impressions)) tops.set(x.site, x);
      }
    }
    const sites = [];
    const missing = [];
    for (const site of live) {
      if (!first.has(site)) {
        const item = { site, project: owner[site] || null };
        if (hasBingFetch(a, site)) item.waiting = true;
        missing.push(item);
        continue;
      }
      const series = fill(w.keys, now.get(site) || [], first.get(site));
      const top = tops.get(site);
      const all = totals.get(site) ?? 0;
      sites.push({
        site,
        project: owner[site] || null,
        now: sum(series),
        prev: sum(fill(w.prev_keys, prev.get(site) || [], first.get(site))),
        series,
        top: top ? { query: top.key, clicks: top.clicks, impressions: top.impressions, share: all ? top.clicks / all : null } : null,
        first_date: first.get(site),
      });
    }
    sites.sort((x, y) => y.now.clicks - x.now.clicks || y.now.impressions - x.now.impressions || x.site.localeCompare(y.site));
    return { available: true, range: r, ...strip(w), weeks: weeks && { from: weeks.from, to: weeks.to, n: weeks.n }, updated_at: updatedAt(a), sites, missing };
  }, { sites: [], missing: [] });
}

/**
 * 单站：三个总数（点击、展示、点击率）和每天的走势；cmp 时带拿来比的那一段的走势。
 * { site, project, range, cmp, from, to, prev_from, prev_to, now, prev, series, prev_series?, first_date, last_date, weeks, bing_url, error, updated_at }
 */
export async function bingSite({ site: raw, range = '3m', from, to, cmp, pf, pt } = {}) {
  const r = rangeOf(range);
  const c = cmpOf(cmp);
  return withArchive((a) => {
    const site = checkSite(a, raw);
    const w = windowOf(a, r, { from, to, cmp: c, pf, pt });
    const first = a.db.prepare('select min(date) as d, max(date) as l from site_daily where site = ?').get(site);
    const rows = (f, t) => a.db.prepare('select date as t, clicks, impressions from site_daily where site = ? and date between ? and ?').all(site, f, t);
    const series = fill(w.keys, rows(w.from, w.to), first.d);
    const prevSeries = fill(w.prev_keys, rows(w.prev_from, w.prev_to), first.d);
    const meta = a.db.prepare('select bing_url, error from site_meta where site = ?').get(site) || {};
    const weeks = weeksOf(a, site, w.from, w.to);
    return {
      available: true,
      site,
      project: domainProjects([site])[site] || null,
      range: r,
      cmp: c,
      ...strip(w),
      now: sum(series),
      prev: sum(prevSeries),
      series,
      ...(c && { prev_series: prevSeries }),
      first_date: first.d,
      last_date: first.l,
      weeks: weeks && { from: weeks.from, to: weeks.to, n: weeks.n },
      bing_url: meta.bing_url || `https://${site}/`,
      error: meta.error || null,
      updated_at: updatedAt(a),
    };
  }, {});
}

const likeArg = (v) => `%${String(v).replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * 单站的明细表：按关键词 / 网页分（按周的数），可搜、可排、分页；cmp 时每行带拿来比的那几周的数。
 * { dim, rows: [{ key, clicks, impressions, ctr, position, prev? }], total, offset, limit, sort, dir, weeks, prev_weeks? }
 * weeks 是实际算进来的那几周 { from, to, n }，一周都没有时是 null、rows 为空
 */
export async function bingTable({ site: raw, range = '3m', from, to, cmp, pf, pt, dim = 'query', q = '', sort, dir, offset = 0, limit = 10 } = {}) {
  const r = rangeOf(range);
  const c = cmpOf(cmp);
  if (!DIMS.includes(dim)) throw new BingError('dim 只能是 query / page（设备、国家 Bing 接口不给）');
  const lim = LIMITS.includes(Number(limit)) ? Number(limit) : 10;
  const off = Math.max(0, Math.min(1e6, Math.floor(Number(offset) || 0)));
  const by = SORTS.includes(sort) ? sort : 'impressions';
  const asc = dir ? dir === 'asc' : by === 'key' || by === 'position';
  const search = String(q || '').slice(0, 200).trim();
  return withArchive((a) => {
    const site = checkSite(a, raw);
    const w = windowOf(a, r, { from, to, cmp: c, pf, pt });
    const base = { dim, offset: off, limit: lim, sort: by, dir: asc ? 'asc' : 'desc' };
    const weeks = weeksOf(a, site, w.from, w.to);
    if (!weeks) return { ...base, total: 0, rows: [], weeks: null };
    const where = ['site = ?', 'dim = ?'];
    const args = [site, dim];
    if (search) {
      where.push("key like ? escape '\\'");
      args.push(likeArg(search));
    }
    const cond = `${where.join(' and ')} and week between ? and ?`;
    // 别名不和表里的列同名，排序时不会认成原始列
    const agg = `key as k, sum(clicks) as s_clicks, sum(impressions) as s_impressions,
      sum(clicks) * 1.0 / nullif(sum(impressions), 0) as s_ctr,
      sum(position * impressions) / nullif(sum(case when position is not null then impressions end), 0) as s_position`;
    const out = (x) => ({ key: x.k, clicks: x.s_clicks, impressions: x.s_impressions, ctr: x.s_ctr, position: x.s_position });
    const total = a.db.prepare(`select count(distinct key) as n from weekly where ${cond}`).get(...args, weeks.lo, weeks.hi).n;
    const order = by === 'key' ? `k ${asc ? 'asc' : 'desc'}` : `s_${by} is null, s_${by} ${asc ? 'asc' : 'desc'}, s_impressions desc, s_clicks desc, k asc`;
    let rows = a.db.prepare(`select ${agg} from weekly where ${cond} group by key order by ${order} limit ? offset ?`).all(...args, weeks.lo, weeks.hi, lim, off).map(out);
    let prevWeeks;
    if (c) {
      prevWeeks = weeksOf(a, site, w.prev_from, w.prev_to);
      const keys = rows.map((x) => x.key);
      const prev = new Map(prevWeeks && keys.length
        ? a.db.prepare(`select ${agg} from weekly where site = ? and dim = ? and week between ? and ? and key in (${keys.map(() => '?').join(',')}) group by key`)
          .all(site, dim, prevWeeks.lo, prevWeeks.hi, ...keys).map((x) => { const { key, ...v } = out(x); return [key, v]; })
        : []);
      rows = rows.map((x) => ({ ...x, prev: prev.get(x.key) || { clicks: 0, impressions: 0, ctr: null, position: null } }));
    }
    const span = (x) => x && { from: x.from, to: x.to, n: x.n };
    return { ...base, total, rows, weeks: span(weeks), ...(c && { prev_weeks: span(prevWeeks) || null }) };
  }, { rows: [], total: 0 });
}

export { BingError };
