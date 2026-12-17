// GA4（Google Analytics 4）：流量页切到 GA4 时的总览、单站首页（照 GA4 的“首页”做）、实时。
// 在单独的进程里查：取数脚本用服务账号的 analytics.readonly 权限查报表，改不了 GA4 的任何设置。
// 脚本用哪个见 src/connect-files.mjs 的 ga4Source()：本机原来的 ~/.config/ga4/ga4-stats.mjs，
// 或者自带的 connectors/ga4-stats.mjs（和 Google 搜索共用“接数据”页上传的服务账号 JSON）。
// 结果在内存里缓存：媒体资源列表 1 小时，报表 15 分钟，实时 1 分钟。
//
// 口径（和 GA4 网页一样）：
// - 时间按媒体资源自己的时区算（大多是北京时间）。“过去 7 天”是昨天往前数 7 天，不含今天；和紧挨着的、一样长的上一段比
// - “今天”：GA4 今天的数要几个小时才处理完，最近几个小时偏少。所以今天只算到“已经有数的最后一个钟点”，
//   拿昨天 0 点到同一个钟点结束来比（hour ≤ 那个钟点的过滤条件两天都套上，GA4 按这个去重算人数）
// - 活跃用户、新用户按 GA4 的去重算，不能按天相加；每次会话的平均互动时长 = 用户互动时长 ÷ 会话数
// - 来源、页面标题、城市是访客浏览器上报的，谁都能伪造：页面上一律转义显示
//
// 测试时用 JOT_GA4_STATS 指向假脚本。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { ga4Source } from './connect-files.mjs';
import { domainProjects } from './projects.mjs';
import { redact } from './redact.mjs';
import { registrySite, registrySites } from './registry.mjs';

const SCRIPT = () => ga4Source().file;
export const GA4_RANGES = ['today', 'yesterday', '7d', '28d', '90d'];
export const GA4_OV_RANGES = ['today', '7d', '28d', '90d'];
const TTL = 15 * 60 * 1000;
const LIST_TTL = 60 * 60 * 1000;
const LIVE_TTL = 60 * 1000;
const TIMEOUT = 90_000;
const ROWS = 7; // 每张表卡片上显示几行，和 GA4 一样
const MORE = 25; // 展开后最多几行

// 主卡片上能切的指标（GA4 首页那几项），总数、走势都按这些取
const CORE = ['activeUsers', 'newUsers', 'sessions', 'screenPageViews', 'eventCount', 'userEngagementDuration'];

class Ga4Error extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const cache = new Map();
const inflight = new Map();
async function cached(key, ttl, fresh, fn) {
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < ttl) return hit.value;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try {
      const value = await fn();
      cache.set(key, { at: Date.now(), value });
      return value;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}
export const clearGa4Cache = () => cache.clear();

/** 跑共享脚本：args 是子命令，input 写进标准输入。脚本的报错是写给人看的一两行，先遮再截 */
function runScript(args, input) {
  return new Promise((resolve, reject) => {
    const script = SCRIPT();
    if (!script) return reject(new Ga4Error('还没接 GA4：到“接数据”页的 GA4 那一步接上', 404));
    if (!fs.existsSync(script)) return reject(new Ga4Error(`没找到 GA4 脚本：${script}`, 404));
    const child = spawn(process.execPath, [script, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT);
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      err += d;
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new Ga4Error(e.message, 502));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) {
        try {
          return resolve(JSON.parse(out));
        } catch {
          return reject(new Ga4Error('GA4 脚本的输出不是 JSON', 502));
        }
      }
      const lines = err.trim().split('\n').filter((l) => l && !l.startsWith('提醒：'));
      const msg = lines.slice(0, 2).join(' ') || (signal ? '查询超时了' : `脚本退出码 ${code}`);
      reject(new Ga4Error(redact(msg).text.slice(0, 300), 502));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input || '');
  });
}

/** 一次跑几个查询：calls 是 [{ property, kind, body }]，返回同样顺序的 [{ ok, data } | { ok: false, error }] */
export async function runCalls(calls) {
  if (!calls.length) return [];
  const out = [];
  for (let i = 0; i < calls.length; i += 20) {
    const r = await runScript(['run'], JSON.stringify({ calls: calls.slice(i, i + 20) }));
    if (!Array.isArray(r?.results)) throw new Ga4Error('GA4 脚本没返回结果', 502);
    out.push(...r.results.map((x) => (x?.ok ? x : { ok: false, error: redact(String(x?.error || '查询失败')).text.slice(0, 300) })));
  }
  return out;
}

// ---------- 媒体资源 ----------
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const INVISIBLE = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2066-\\u2069]', 'g');
const clean = (s, n = 80) => String(s ?? '').replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * 服务账号能读的 GA4 媒体资源，对上站点档案：数据流的网址对得上档案里的域名（或旧域名）就用档案的域名，
 * 对不上就用数据流的域名；连数据流都没有的写成 p<媒体资源编号>。
 * [{ site, property, account, account_name, name, time_zone, currency, domains, status: 'live'|'paused'|'unlisted', project }]
 */
export async function ga4Properties({ fresh = false } = {}) {
  return cached('list', LIST_TTL, fresh, async () => {
    const raw = await runScript(['list']);
    const props = Array.isArray(raw?.properties) ? raw.properties : [];
    const seen = new Set();
    const list = [];
    for (const p of props) {
      const property = String(p?.property ?? '');
      if (!/^\d{1,15}$/.test(property)) continue;
      const domains = (Array.isArray(p.domains) ? p.domains : []).map((d) => String(d).toLowerCase()).filter((d) => DOMAIN.test(d));
      const reg = domains.map((d) => registrySite(d)).find(Boolean) || null;
      let site = reg?.domain || domains[0] || `p${property}`;
      if (seen.has(site)) site = `p${property}`;
      seen.add(site);
      list.push({
        site,
        property,
        account: /^\d{1,15}$/.test(String(p.account ?? '')) ? String(p.account) : null,
        account_name: clean(p.account_name),
        name: clean(p.name) || site,
        time_zone: typeof p.time_zone === 'string' && /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(p.time_zone) ? p.time_zone : 'UTC',
        currency: typeof p.currency === 'string' && /^[A-Z]{3}$/.test(p.currency) ? p.currency : null,
        domains,
        status: reg ? reg.status : 'unlisted',
      });
    }
    const owner = domainProjects(list.filter((x) => DOMAIN.test(x.site)).map((x) => x.site));
    for (const x of list) x.project = owner[x.site] || null;
    const authuser = Number.isInteger(raw?.authuser) && raw.authuser >= 0 && raw.authuser < 20 ? raw.authuser : null;
    return { properties: list, authuser };
  });
}

async function findProperty(key) {
  const k = String(key || '').toLowerCase().replace(/^www\./, '');
  if (!k || k.length > 100) throw new Ga4Error('要写站点');
  const { properties, authuser } = await ga4Properties();
  const alias = registrySite(k)?.domain;
  const p = properties.find((x) => x.site === k || x.site === alias || x.domains.includes(k) || `p${x.property}` === k);
  if (!p) throw new Ga4Error(`GA4 里没有 ${k}：要在它的 GA4 → 管理 → 账号访问权限管理，把只读服务账号加成“查看者”`, 404);
  return { p, authuser };
}

/** GA4 网页的链接：home 首页、report 报告概况、realtime 实时 */
export function ga4Urls(p, authuser) {
  const base = `https://analytics.google.com/analytics/web/${authuser === null || authuser === undefined ? '' : `?authuser=${authuser}`}#/${p.account ? `a${p.account}` : ''}p${p.property}/`;
  return { home: `${base}reports/intelligenthome`, report: `${base}reports/reportinghub`, realtime: `${base}realtime/overview` };
}

// ---------- 时间 ----------
const pad = (n) => String(n).padStart(2, '0');
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** 某个时区现在的日子和钟点 */
export function zoneNow(tz, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24, minute: Number(parts.minute) };
}

/** 时区里的“某天某点” → UTC 的 ISO 时间（页面按本机时间显示） */
export function zonedIso(day, hour, tz) {
  const guess = Date.parse(`${day}T${pad(hour)}:00:00Z`);
  const at = (ms) => {
    const z = zoneNow(tz, new Date(ms));
    return Date.parse(`${z.date}T${pad(z.hour)}:${pad(z.minute)}:00Z`);
  };
  const off = at(guess) - guess;
  let ms = guess - off;
  const off2 = at(ms) - ms; // 夏令时切换那天再校一次
  if (off2 !== off) ms = guess - off2;
  return new Date(ms).toISOString();
}

/** 时间段 → 这一段和上一段（GA4 的口径：不含今天；今天、昨天按小时） */
export function ga4Window(range, tz, now = new Date()) {
  const r = GA4_RANGES.includes(range) ? range : '7d';
  const today = zoneNow(tz, now).date;
  if (r === 'today') return { range: r, unit: 'hour', from: today, to: today, prev_from: addDays(today, -1), prev_to: addDays(today, -1) };
  if (r === 'yesterday') {
    const y = addDays(today, -1);
    return { range: r, unit: 'hour', from: y, to: y, prev_from: addDays(y, -1), prev_to: addDays(y, -1) };
  }
  const n = Number(r.slice(0, -1));
  const to = addDays(today, -1);
  const from = addDays(to, -(n - 1));
  return { range: r, unit: 'day', from, to, prev_from: addDays(from, -n), prev_to: addDays(from, -1), days: n };
}

const ranges = (w, both = true) => [{ startDate: w.from, endDate: w.to, name: 'cur' }, ...(both ? [{ startDate: w.prev_from, endDate: w.prev_to, name: 'prev' }] : [])];
/** 只算到 hour 点结束（含这个钟点）：今天和昨天都套上，GA4 按这个去重算人数 */
const upToHour = (h) => ({ filter: { fieldName: 'hour', numericFilter: { operation: 'LESS_THAN_OR_EQUAL', value: { int64Value: String(h) } } } });
const M = (names) => names.map((name) => ({ name }));

// ---------- 读 GA4 的返回 ----------
/** 报表的行 → [{ dims: { 维度名: 值 }, range: 'cur'|'prev', m: { 指标名: 数 } }] */
function rowsOf(rep) {
  const dh = (rep?.dimensionHeaders || []).map((h) => h.name);
  const mh = (rep?.metricHeaders || []).map((h) => h.name);
  return (rep?.rows || []).map((row) => {
    const dims = {};
    dh.forEach((n, i) => {
      dims[n] = row.dimensionValues?.[i]?.value ?? '';
    });
    const m = {};
    mh.forEach((n, i) => {
      const v = Number(row.metricValues?.[i]?.value);
      m[n] = Number.isFinite(v) ? v : 0;
    });
    return { dims, range: dims.dateRange || 'cur', m };
  });
}
const totalsOf = (rep) => {
  const out = {};
  const mh = (rep?.metricHeaders || []).map((h) => h.name);
  for (const t of rep?.totals || []) {
    const name = t.dimensionValues?.find((v) => v.value === 'cur' || v.value === 'prev')?.value || 'cur';
    out[name] = Object.fromEntries(mh.map((n, i) => [n, Number(t.metricValues?.[i]?.value) || 0]));
  }
  return out;
};

/** 每次会话的平均互动时长（秒）；没有会话时是 null */
const withDerived = (m) => (m ? { ...m, engagement: m.sessions ? m.userEngagementDuration / m.sessions : m.sessions === 0 ? 0 : null } : null);
const zero = () => Object.fromEntries(CORE.map((k) => [k, 0]));

function totalsFrom(rep) {
  const rows = rowsOf(rep);
  const pick = (name) => withDerived({ ...zero(), ...(rows.find((r) => r.range === name)?.m || {}) });
  return { now: pick('cur'), prev: pick('prev') };
}

/** 走势：按天（nthDay）或按小时（hour），两段对齐。缺的天补 0；today 还没到的钟点是 null */
function seriesFrom(rep, w, tz, { until = null } = {}) {
  const rows = rowsOf(rep);
  const hourly = w.unit === 'hour';
  const n = hourly ? 24 : w.days;
  const slot = (r) => Number(hourly ? r.dims.hour : r.dims.nthDay);
  const build = (name, start) => Array.from({ length: n }, (_, i) => {
    const t = hourly ? zonedIso(start, i, tz) : addDays(start, i);
    const hit = rows.find((r) => r.range === name && slot(r) === i);
    if (name === 'cur' && until !== null && i > until) return { t, ...Object.fromEntries([...CORE, 'engagement'].map((k) => [k, null])) };
    return { t, ...withDerived({ ...zero(), ...(hit?.m || {}) }) };
  });
  return { series: build('cur', w.from), prev_series: build('prev', w.prev_from) };
}

/** 维度表：两段合在一起，按这一段的数从大到小；share 是占这一段总数的多少（GA4 行下面那道细条） */
function tableFrom(rep, keyOf, metric, { limit = MORE } = {}) {
  const rows = rowsOf(rep);
  const tot = totalsOf(rep);
  const by = new Map();
  for (const r of rows) {
    const key = keyOf(r.dims);
    if (!key) continue;
    const x = by.get(key.key) || by.set(key.key, { ...key, now: 0, prev: 0, seen_prev: false }).get(key.key);
    if (r.range === 'prev') {
      x.prev += r.m[metric] || 0;
      x.seen_prev = true;
    } else x.now += r.m[metric] || 0;
  }
  const total = tot.cur?.[metric] ?? [...by.values()].reduce((a, x) => a + x.now, 0);
  const list = [...by.values()].filter((x) => x.now > 0).sort((a, b) => b.now - a.now || String(a.key).localeCompare(String(b.key)));
  return {
    total,
    prev_total: tot.prev?.[metric] ?? null,
    count: list.length,
    rows: list.slice(0, limit).map(({ seen_prev, ...x }) => ({ ...x, prev: seen_prev ? x.prev : 0, share: total ? x.now / total : 0 })),
  };
}

// 首页下面那几张表：维度、指标、怎么取名字（都是访客上报的，清掉控制字符、截短）
const TABLES = {
  country: { dims: ['countryId', 'country'], metric: 'activeUsers', limit: 300, key: (d) => (d.countryId && d.countryId !== '(not set)' ? { key: d.countryId, code: /^[A-Z]{2}$/.test(d.countryId) ? d.countryId : null, name: clean(d.country) } : { key: '(not set)', code: null, name: '(not set)' }) },
  first_source: { dims: ['firstUserSourceMedium'], metric: 'activeUsers', limit: 100, key: (d) => ({ key: clean(d.firstUserSourceMedium, 120), name: clean(d.firstUserSourceMedium, 120) }) },
  session_source: { dims: ['sessionSourceMedium'], metric: 'sessions', limit: 100, key: (d) => ({ key: clean(d.sessionSourceMedium, 120), name: clean(d.sessionSourceMedium, 120) }) },
  page: { dims: ['pageTitle'], metric: 'screenPageViews', limit: 100, key: (d) => ({ key: clean(d.pageTitle, 160), name: clean(d.pageTitle, 160) || '(not set)' }) },
  city: { dims: ['city', 'countryId'], metric: 'activeUsers', limit: 100, key: (d) => ({ key: `${clean(d.city)}|${d.countryId}`, name: clean(d.city) || '(not set)', code: /^[A-Z]{2}$/.test(d.countryId) ? d.countryId : null }) },
  event: { dims: ['eventName'], metric: 'eventCount', limit: 100, key: (d) => ({ key: clean(d.eventName, 100), name: clean(d.eventName, 100) }) },
};
const tableReq = (w, t, filter) => ({
  dateRanges: ranges(w),
  dimensions: t.dims.map((name) => ({ name })),
  metrics: M([t.metric]),
  orderBys: [{ metric: { metricName: t.metric }, desc: true }],
  limit: t.limit * 2,
  metricAggregations: ['TOTAL'],
  ...(filter ? { dimensionFilter: filter } : {}),
});

/** 今天已经有数的最后一个钟点（GA4 处理到哪儿了）；今天还一点数都没有是 null */
function lastHour(rep) {
  const hours = rowsOf(rep).filter((r) => r.range === 'cur' && (r.m.eventCount || r.m.activeUsers)).map((r) => Number(r.dims.hour));
  return hours.length ? Math.max(...hours) : null;
}

const okData = (res, what) => {
  if (!res?.ok) throw new Ga4Error(`${what}读不到：${res?.error || '查询失败'}`, 502);
  return res.data;
};
const reportsOf = (res, what) => okData(res, what).reports || [];

// ---------- 总览 ----------
const OV_SERIES = ['activeUsers', 'sessions', 'screenPageViews', 'eventCount', 'userEngagementDuration'];

/**
 * 流量页切到 GA4 的总览：每个媒体资源这段时间的总数、上一段、走势和主要来源（会话来源）。
 * 档案里暂停的、没登记的放在 fold 里（页面上折叠）。range 是 today / 7d / 28d / 90d
 */
export async function ga4Overview({ range = '7d', fresh = false } = {}) {
  const r = GA4_OV_RANGES.includes(range) ? range : '7d';
  return cached(`ov:${r}`, TTL, fresh, async () => {
    const { properties } = await ga4Properties({ fresh });
    const live = new Set(registrySites().filter((s) => s.status === 'live').map((s) => s.domain));
    const wins = properties.map((p) => ga4Window(r, p.time_zone));
    const today = r === 'today';
    // 今天要先知道 GA4 处理到几点，再按那个钟点比
    let untils = properties.map(() => null);
    let hourly = [];
    if (today) {
      hourly = await runCalls(properties.map((p, i) => ({ property: p.property, kind: 'report', body: { dateRanges: ranges(wins[i], false), dimensions: [{ name: 'hour' }], metrics: M(OV_SERIES), limit: 30 } })));
      untils = hourly.map((h) => (h.ok ? lastHour(h.data) : null));
    }
    const calls = properties.map((p, i) => {
      const w = wins[i];
      const filter = today && untils[i] !== null ? upToHour(untils[i]) : null;
      const requests = [
        { dateRanges: ranges(w), metrics: M(CORE), ...(filter ? { dimensionFilter: filter } : {}) },
        { dateRanges: ranges(w), dimensions: [{ name: 'sessionSource' }], metrics: M(['sessions']), orderBys: [{ metric: { metricName: 'sessions' }, desc: true }], limit: 2, metricAggregations: ['TOTAL'], ...(filter ? { dimensionFilter: filter } : {}) },
      ];
      if (!today) requests.push({ dateRanges: ranges(w, false), dimensions: [{ name: 'nthDay' }], metrics: M(OV_SERIES), limit: 400 });
      return { property: p.property, kind: 'batch', body: { requests } };
    });
    const res = await runCalls(calls);
    const sites = properties.map((p, i) => {
      const w = wins[i];
      const base = { site: p.site, property: p.property, name: p.name, account_name: p.account_name, project: p.project, status: p.status, fold: p.status !== 'live', time_zone: p.time_zone };
      try {
        const [tot, src, ser] = reportsOf(res[i], 'GA4 报表');
        const { now, prev } = totalsFrom(tot);
        const series = today
          ? (hourly[i]?.ok ? seriesFrom(hourly[i].data, w, p.time_zone, { until: zoneNow(p.time_zone).hour }).series : [])
          : seriesFrom(ser, w, p.time_zone).series;
        const top = tableFrom(src, (d) => ({ key: clean(d.sessionSource, 120), name: clean(d.sessionSource, 120) }), 'sessions', { limit: 1 }).rows[0];
        return { ...base, now, prev: today && untils[i] === null ? null : prev, series, top: top ? { query: top.name, share: top.share } : null, until: today ? untils[i] : undefined };
      } catch (e) {
        return { ...base, error: e.message, now: withDerived(zero()), prev: null, series: [], top: null };
      }
    });
    const w0 = ga4Window(r, properties[0]?.time_zone || 'Asia/Shanghai');
    const have = new Set(properties.map((p) => p.site));
    const missing = [...live].filter((d) => !have.has(d)).map((site) => ({ site }));
    return { available: true, ...w0, sites, missing, fetched_at: new Date().toISOString() };
  });
}

// ---------- 单站：首页 ----------
/**
 * 照 GA4 首页：主卡片的几项指标（这一段、上一段、两段对齐的走势），新用户与回访用户，
 * 下面的表（国家、首次互动来源、会话来源、页面标题、城市、事件），设备类别。range 是 today / yesterday / 7d / 28d / 90d
 */
export async function ga4Site({ site, range = '7d', fresh = false } = {}) {
  const { p, authuser } = await findProperty(site);
  const r = GA4_RANGES.includes(range) ? range : '7d';
  return cached(`site:${p.property}:${r}`, TTL, fresh, async () => {
    const tz = p.time_zone;
    const w = ga4Window(r, tz);
    const hourly = w.unit === 'hour';
    const seriesReq = { dateRanges: ranges(w), dimensions: [{ name: hourly ? 'hour' : 'nthDay' }], metrics: M(CORE), limit: 1000 };
    const newretReq = { dateRanges: ranges(w, false), dimensions: [{ name: hourly ? 'hour' : 'nthDay' }, { name: 'newVsReturning' }], metrics: M(['activeUsers']), limit: 1000 };
    const deviceReq = { dateRanges: ranges(w, false), dimensions: [{ name: 'deviceCategory' }], metrics: M(['activeUsers']), limit: 10 };
    let until = null;
    let first = null;
    if (r === 'today') {
      // 先看 GA4 今天处理到几点，下面的总数和表都只算到那个钟点（昨天也一样）
      [first] = await runCalls([{ property: p.property, kind: 'batch', body: { requests: [seriesReq, newretReq, deviceReq] } }]);
      until = lastHour(reportsOf(first, 'GA4 报表')[0]);
    }
    const filter = r === 'today' && until !== null ? upToHour(until) : null;
    const names = Object.keys(TABLES);
    const reqs = [{ dateRanges: ranges(w), metrics: M(CORE), ...(filter ? { dimensionFilter: filter } : {}) }, ...names.map((k) => tableReq(w, TABLES[k], filter))];
    const calls = [];
    if (!first) calls.push({ property: p.property, kind: 'batch', body: { requests: [seriesReq, newretReq, deviceReq] } });
    calls.push({ property: p.property, kind: 'batch', body: { requests: reqs.slice(0, 4) } }, { property: p.property, kind: 'batch', body: { requests: reqs.slice(4) } });
    const res = await runCalls(calls);
    const head = reportsOf(first || res.shift(), 'GA4 报表');
    const [b1, b2] = [reportsOf(res[0], 'GA4 报表'), reportsOf(res[1], 'GA4 报表')];
    const [totRep, ...tabReps] = [...b1, ...b2];
    const { now, prev } = totalsFrom(totRep);
    const cur = r === 'today' ? zoneNow(tz).hour : null;
    const { series, prev_series } = seriesFrom(head[0], w, tz, { until: cur });
    // 新用户与回访用户：GA4 的 newVsReturning 是 new / returning，没分到的（(not set)）不画
    const nr = rowsOf(head[1]);
    const newret = series.map((pt, i) => {
      const at = (kind) => nr.filter((x) => Number(hourly ? x.dims.hour : x.dims.nthDay) === i && x.dims.newVsReturning === kind).reduce((a, x) => a + x.m.activeUsers, 0);
      return { t: pt.t, new: cur !== null && i > cur ? null : at('new'), returning: cur !== null && i > cur ? null : at('returning') };
    });
    const device = rowsOf(head[2]).map((x) => ({ key: clean(x.dims.deviceCategory, 40) || '(not set)', now: x.m.activeUsers })).filter((x) => x.now > 0).sort((a, b) => b.now - a.now);
    // 国家给全（地图要每个国家都上色），别的表给前 25 行
    const tables = Object.fromEntries(names.map((k, i) => [k, tableFrom(tabReps[i], TABLES[k].key, TABLES[k].metric, { limit: k === 'country' ? TABLES.country.limit : MORE })]));
    return {
      site: p.site,
      property: p.property,
      account_name: p.account_name,
      name: p.name,
      project: p.project,
      status: p.status,
      time_zone: tz,
      currency: p.currency,
      ...w,
      until,
      cmp_none: r === 'today' && until === null,
      now,
      prev: r === 'today' && until === null ? null : prev,
      series,
      prev_series,
      newret,
      device,
      tables,
      rows_shown: ROWS,
      urls: ga4Urls(p, authuser),
      fetched_at: new Date().toISOString(),
    };
  });
}

// ---------- 实时 ----------
/** 过去 30 分钟：活跃用户（去重）、每分钟的活跃用户（0 是这一分钟，29 是 29 分钟前）、按国家 */
export async function ga4Live({ site, fresh = false } = {}) {
  const { p } = await findProperty(site);
  return cached(`live:${p.property}`, LIVE_TTL, fresh, async () => {
    const body = (dims) => ({ dimensions: dims.map((name) => ({ name })), metrics: M(['activeUsers']), limit: 100 });
    const res = await runCalls([
      { property: p.property, kind: 'realtime', body: { metrics: M(['activeUsers']) } },
      { property: p.property, kind: 'realtime', body: body(['minutesAgo']) },
      { property: p.property, kind: 'realtime', body: body(['countryId', 'country']) },
    ]);
    const total = rowsOf(okData(res[0], '实时数据'))[0]?.m.activeUsers ?? 0;
    const minutes = Array.from({ length: 30 }, () => 0);
    for (const x of rowsOf(okData(res[1], '实时数据'))) {
      const ago = Number(x.dims.minutesAgo);
      if (Number.isInteger(ago) && ago >= 0 && ago < 30) minutes[29 - ago] += x.m.activeUsers;
    }
    const countries = rowsOf(okData(res[2], '实时数据'))
      .map((x) => ({ code: /^[A-Z]{2}$/.test(x.dims.countryId) ? x.dims.countryId : null, name: clean(x.dims.country) || '(not set)', users: x.m.activeUsers }))
      .filter((x) => x.users > 0)
      .sort((a, b) => b.users - a.users)
      .slice(0, 10);
    return { site: p.site, property: p.property, total, minutes, countries, fetched_at: new Date().toISOString() };
  });
}

/** 属性菜单用：能看的站（域名、名字、归哪个项目、在不在运营） */
export async function ga4List() {
  const { properties } = await ga4Properties();
  return { sites: properties.map(({ site, name, project, status }) => ({ site, name, project, status })) };
}
