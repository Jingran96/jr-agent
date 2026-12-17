#!/usr/bin/env node
/**
 * 访客统计（Plausible，只读）
 *
 * 用 Plausible Stats API v1 和一把 Stats API 的密钥查按天的汇总（访客、页面、来源、国家）。这种密钥只能读统计，
 * 改不了站点；Plausible 本身也不存单个访客的信息，所以这里查不出任何一个人的事。
 * jr-agent 的流量页、对话里的 site_traffic 工具都靠 src/traffic.mjs 调这个脚本（单独一个进程，查完就退）。
 *
 * 配置：“接数据”页存的 data/connect/plausible.json（只有自己能读，0600）
 *   { "host": "https://plausible.io", "api_key": "...", "timezone": "Asia/Shanghai" }
 *   host 自己搭的 Plausible 就写自己的地址，要 https（本机 localhost 除外）。
 *   timezone 可以不写，默认用这台电脑的时区；站点档案里一个站写了 timezone 就用那个。
 *   时区要和 Plausible 里这个站设的一样：它决定哪天算“今天”。
 * 站点：站点档案里在运营的站（status 不是 paused、plausible 不是 false）。配置里写了 "sites": ["a.com", …] 就只用这些。
 *
 * 用法（输出和 src/traffic.mjs 认的一样）：
 *   node connectors/plausible-stats.mjs --list
 *   node connectors/plausible-stats.mjs --site example.com [--days 7] [--json]
 *        按天的总览；--days 7 是今天和前面 6 天
 *   node connectors/plausible-stats.mjs --site example.com --metric sources
 *        [--from 2026-11-17 --to 2026-11-23 | --days 7] [--limit 10] [--json]
 *        metric: sources | pages | entry_pages | countries | goals | events
 *
 *   站点看板（同一个只读接口）：
 *   --site D --metric aggregate  --from A --to B [--filters JSON]
 *        visitors, visits, pageviews, views_per_visit, bounce_rate (0-100), visit_duration (秒)
 *   --site D --metric timeseries --from A --to B [--interval date|month|hour] [--filters JSON]
 *        hour 要 from == to（一天 24 行）
 *   --site D --metric breakdown  --property P --from A --to B [--filters JSON] [--limit 100] [--page 1]
 *        P: source referrer utm_medium utm_source utm_campaign utm_content utm_term
 *           page entry_page exit_page country region city browser os device goal event prop:<属性名>
 *   --site D --metric realtime   最近 5 分钟的访客
 *   --realtime-all               所有站的实时访客
 *   --source-icon NAME           Plausible 给一个来源显示的小图标（不带密钥）
 *   --filters 是 JSON：[["is" | "is_not", 属性, [值, ...]], ...]（同一条里的值是“或”）
 *
 * 环境变量：
 *   JOT_PLAUSIBLE_CONFIG  配置文件（默认 data/connect/plausible.json，跟着 JOT_DATA 走）
 *   JOT_SITES             站点档案（默认见 src/connect-files.mjs）
 */
import { readFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { KEYS } from '../src/connect-files.mjs';
import { registrySites } from '../src/registry.mjs';

export const METRICS = ['overview', 'sources', 'pages', 'entry_pages', 'countries', 'goals', 'events', 'aggregate', 'timeseries', 'breakdown', 'realtime'];
/** 排行、筛选用的属性：短名字 → Plausible v1 的属性名 */
export const PROPS = {
  source: 'visit:source', referrer: 'visit:referrer',
  utm_medium: 'visit:utm_medium', utm_source: 'visit:utm_source', utm_campaign: 'visit:utm_campaign', utm_content: 'visit:utm_content', utm_term: 'visit:utm_term',
  page: 'event:page', entry_page: 'visit:entry_page', exit_page: 'visit:exit_page',
  country: 'visit:country', region: 'visit:region', city: 'visit:city',
  browser: 'visit:browser', os: 'visit:os', device: 'visit:device',
  goal: 'event:goal', event: 'event:name',
};
const PROP_CUSTOM = /^prop:([a-zA-Z0-9_-]{1,64})$/;
const resolveProp = (p) => {
  if (Object.hasOwn(PROPS, p)) return PROPS[p];
  const m = PROP_CUSTOM.exec(String(p || ''));
  return m ? `event:props:${m[1]}` : null;
};
const SIX = ['visitors', 'visits', 'pageviews', 'views_per_visit', 'bounce_rate', 'visit_duration'];
const BREAKDOWN_METRICS = {
  page: 'visitors,pageviews,bounce_rate,time_on_page',
  entry_page: 'visitors,visits,bounce_rate,visit_duration',
  exit_page: 'visitors,visits,pageviews',
  goal: 'visitors,events,conversion_rate',
  event: 'visitors,events',
};
const INTERVALS = ['date', 'month', 'hour'];
const MAX_SPAN = 20 * 366; // 天
const PROPERTY = { sources: 'visit:source', pages: 'event:page', entry_pages: 'visit:entry_page', countries: 'visit:country', goals: 'event:goal', events: 'event:name' };
const KEY = { sources: 'source', pages: 'page', entry_pages: 'entry_page', countries: 'country', goals: 'goal', events: 'name' };
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIMEOUT = 20_000;
export const DEFAULT_HOST = 'https://plausible.io';

/** 写给人看的错：脚本把它打到 stderr，退出码 1 */
export class PlausibleError extends Error {}
const fail = (message) => {
  throw new PlausibleError(message);
};

export function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    // 只按第一个“=”拆：值（筛选 JSON、页面路径）里也可能有“=”
    const eq = arg.indexOf('=');
    const key = eq < 0 ? arg.slice(2) : arg.slice(2, eq);
    const inline = eq < 0 ? undefined : arg.slice(eq + 1);
    opts[key] = inline ?? (argv[i + 1] === undefined || argv[i + 1].startsWith('--') ? 'true' : argv[++i]);
  }
  return opts;
}

/** 某个时区里的日期（YYYY-MM-DD） */
export function dayIn(timezone, at = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const localZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

/** 检查 host：要 https（本机 localhost 除外），返回 origin */
export function checkHost(raw) {
  let host;
  try {
    host = new URL(String(raw || DEFAULT_HOST));
  } catch {
    fail('Plausible 的地址不对，写成 https://plausible.io 这样');
  }
  if (host.protocol !== 'https:' && !(host.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(host.hostname))) fail('Plausible 的地址要是 https 开头');
  if (host.username || host.password) fail('Plausible 的地址里不要带用户名、密码');
  return host.origin;
}

export const configFile = () => process.env.JOT_PLAUSIBLE_CONFIG || KEYS.plausible;

/** 读配置和站点。file 不传就用默认位置 */
export function loadConfig(file = configFile()) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    fail('还没接 Plausible：到“接数据”页填上 Stats API 的密钥');
  }
  try {
    if (statSync(file).mode & 0o077) console.error(`提醒：${file} 别人也能读，建议 chmod 600`);
  } catch {}
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch {
    fail('Plausible 的配置文件不是合法的 JSON');
  }
  const origin = checkHost(cfg.host);
  const fallback = cfg.timezone || localZone();
  const sites = new Map();
  const add = (domain, timezone) => {
    if (!DOMAIN.test(String(domain || ''))) return;
    const d = String(domain).toLowerCase();
    sites.set(d, { domain: d, timezone: timezone || fallback });
  };
  if (Array.isArray(cfg.sites)) {
    for (const s of cfg.sites) add(typeof s === 'string' ? s : s?.domain, typeof s === 'object' ? s?.timezone : null);
  } else {
    for (const s of registrySites()) if (s.status !== 'paused' && s.plausible !== false) add(s.domain, s.timezone);
  }
  for (const s of sites.values()) {
    try {
      dayIn(s.timezone);
    } catch {
      fail(`时区不对：${s.timezone}`);
    }
  }
  return { origin, apiKey: String(cfg.api_key || ''), sites };
}

const plain = (s) => String(s).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200);

/** 按状态码和 Plausible 的报错说清哪里不对 */
export function explain(status, why) {
  // Stats API v1 对“密钥不对”和“这把密钥看不到这个站”回的是同一句（Invalid API key or site ID…），分不开
  const noSite = /site ID|access to the site|does not exist|sufficient access|not found/i.test(why || '');
  if (status === 401 && noSite) return '密钥不对，或者 Plausible 里没有这个站（401）：先确认密钥是整串复制的，再看 Plausible 里加没加这个站（名字和域名一样）';
  if (status === 401) return `密钥不对或被撤销了（401）${why ? `：${why}` : ''}`;
  if (status === 429) return '查询太频繁，被限流了（429），过一会再试';
  if (noSite) return `Plausible 里没找到这个站，或者这把密钥看不到它（${status}）：先在 Plausible 里加上这个站，名字和域名一样`;
  if (status === 402 || /subscription|plan/i.test(why || '')) return `这个 Plausible 账号的套餐不能用 Stats API（${status}）${why ? `：${why}` : ''}`;
  return `查询失败（${status}）${why ? `：${why}` : ''}`;
}

async function get(cfg, endpoint, params, { raw = false } = {}) {
  if (!cfg.apiKey) fail('还没填 Plausible 的密钥');
  const url = new URL(`/api/v1/stats/${endpoint}`, cfg.origin);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  let res;
  try {
    // redirect: 'error'：密钥只发给配置里的这台服务器，被重定向就停下
    res = await fetch(url, { headers: { authorization: `Bearer ${cfg.apiKey}`, accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) });
  } catch (e) {
    fail(e?.name === 'TimeoutError' ? '查询超时了' : `连不上 ${cfg.origin}`);
  }
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!res.ok) fail(explain(res.status, typeof body?.error === 'string' ? plain(body.error) : ''));
  if (raw) {
    if (body === null || body === undefined) fail('返回的数据格式不对');
    return body;
  }
  if (!body || !Array.isArray(body.results)) fail('返回的数据格式不对');
  return body.results;
}

const num = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));

/** 从 from 到 to 每一天，Plausible 没给的补 0 */
export async function overview(cfg, site, days) {
  const to = dayIn(site.timezone);
  const from = addDays(to, -(days - 1));
  const results = await get(cfg, 'timeseries', {
    site_id: site.domain, period: 'custom', date: `${from},${to}`, interval: 'date',
    metrics: 'visitors,visits,pageviews,bounce_rate,visit_duration',
  });
  const by = new Map(results.map((r) => [String(r.date).slice(0, 10), r]));
  const rows = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const r = by.get(d) || {};
    const visits = num(r.visits) ?? 0;
    rows.push({
      day: d,
      visitors: num(r.visitors) ?? 0,
      visits,
      pageviews: num(r.pageviews) ?? 0,
      bounce_rate: visits ? num(r.bounce_rate) : null, // 百分比，0–100
      visit_duration: visits ? num(r.visit_duration) : null, // 秒
    });
  }
  return { from, to, rows };
}

export async function breakdown(cfg, site, metric, { from, to, limit }) {
  const metrics = metric === 'pages'
    ? 'visitors,pageviews'
    : metric === 'goals'
      ? 'visitors,events,conversion_rate'
      : metric === 'events'
        ? 'visitors,events'
        : 'visitors,visits,bounce_rate,visit_duration';
  const results = await get(cfg, 'breakdown', {
    site_id: site.domain, period: 'custom', date: `${from},${to}`, property: PROPERTY[metric], limit, metrics,
  });
  return results.map((r) => ({
    name: String(r[KEY[metric]] ?? ''),
    visitors: num(r.visitors) ?? 0,
    ...(metric === 'pages'
      ? { pageviews: num(r.pageviews) ?? 0 }
      : metric === 'goals'
        ? { events: num(r.events) ?? 0, conversion_rate: num(r.conversion_rate) }
        : metric === 'events'
          ? { events: num(r.events) ?? 0 }
          : { visits: num(r.visits) ?? 0, bounce_rate: num(r.bounce_rate), visit_duration: num(r.visit_duration) }),
  }));
}

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/** --filters 的 JSON → Plausible v1 的筛选串。同一条里的值是“或”；值里的“|”转义，“;”和“\”不收 */
export function filterString(json) {
  if (json === undefined || json === '' || json === 'true') return '';
  let list;
  try {
    list = JSON.parse(json);
  } catch {
    fail('--filters 不是合法的 JSON');
  }
  if (!Array.isArray(list) || list.length > 10) fail('--filters 要是数组，最多 10 条');
  return list.map((f) => {
    const [op, prop, values] = Array.isArray(f) ? f : [];
    const target = resolveProp(prop);
    if (!['is', 'is_not'].includes(op) || !target || !Array.isArray(values) || !values.length || values.length > 10) fail('筛选条件不对');
    const vals = values.map((v) => {
      if (typeof v !== 'string' || !v || v.length > 300 || /[;\\\u0000-\u001f\u007f]/.test(v)) fail('筛选的值不对');
      return v.replace(/\|/g, '\\|');
    });
    return `${target}${op === 'is' ? '==' : '!='}${vals.join('|')}`;
  }).join(';');
}

const hasPageFilter = (filters) => /(^|;)event:page[!=]=/.test(filters);
const hasEventFilter = (filters) => /(^|;)event:(goal|name|props:[a-zA-Z0-9_-]+)[!=]=/.test(filters);

function range(opts, { maxSpan = MAX_SPAN } = {}) {
  const { from, to } = opts;
  if (!DATE.test(String(from)) || !DATE.test(String(to)) || from > to) fail('--from、--to 要是 YYYY-MM-DD，而且 from 不晚于 to');
  if (daysBetween(from, to) > maxSpan) fail('日期跨度太大');
  return { from, to };
}

/** 一段日子的六个大数。按事件、目标筛的时候问不了访问类的数；按页面筛的时候问不了每次访问看几页 */
export async function aggregate(cfg, site, { from, to, filters = '' }) {
  const ev = hasEventFilter(filters);
  const metrics = ev ? ['visitors', 'events'] : hasPageFilter(filters) ? SIX.filter((m) => m !== 'views_per_visit') : SIX;
  const body = await get(cfg, 'aggregate', { site_id: site.domain, period: 'custom', date: `${from},${to}`, metrics: metrics.join(','), ...(filters ? { filters } : {}) }, { raw: true });
  const r = body?.results;
  if (!r || typeof r !== 'object') fail('返回的数据格式不对');
  const out = Object.fromEntries(SIX.map((m) => [m, num(r[m]?.value)]));
  if (ev) out.events = num(r.events?.value);
  return out;
}

/** 按天、月或小时一行。按小时只能看一天 */
export async function timeseries(cfg, site, { from, to, interval = 'date', filters = '' }) {
  if (!INTERVALS.includes(interval)) fail(`--interval 只能是：${INTERVALS.join('、')}`);
  if (interval === 'hour' && from !== to) fail('按小时只能看一天');
  if (interval === 'date' && daysBetween(from, to) > 3 * 366) fail('按天最多看三年，再长请按月');
  const ev = hasEventFilter(filters);
  const metrics = ev ? ['visitors', 'events'] : hasPageFilter(filters) ? SIX.filter((m) => m !== 'views_per_visit') : SIX;
  const params = interval === 'hour'
    ? { site_id: site.domain, period: 'day', date: from } // v1 只给一天的小时数，不认 interval=hour
    : { site_id: site.domain, period: 'custom', date: `${from},${to}`, interval };
  const results = await get(cfg, 'timeseries', { ...params, metrics: metrics.join(','), ...(filters ? { filters } : {}) });
  return results.map((r) => ({
    date: String(r.date ?? ''),
    ...Object.fromEntries(SIX.map((m) => [m, num(r[m])])),
    ...(ev ? { events: num(r.events) } : {}),
  }));
}

/** 一个属性的排行，每行是名字加这个属性说得通的几个数 */
export async function breakdownBy(cfg, site, { property, from, to, filters = '', limit = 100, page = 1 }) {
  const target = resolveProp(property);
  if (!target) fail(`--property 只能是：${Object.keys(PROPS).join('、')} 或 prop:<属性名>`);
  const ev = hasEventFilter(filters);
  const customProp = PROP_CUSTOM.exec(String(property || ''));
  const metrics = property === 'goal'
    ? 'visitors,events,conversion_rate'
    : (ev || customProp || property === 'event')
      ? 'visitors,events'
      : BREAKDOWN_METRICS[property] || 'visitors,visits,bounce_rate,visit_duration';
  const results = await get(cfg, 'breakdown', {
    site_id: site.domain, period: 'custom', date: `${from},${to}`, property: target, limit, page, metrics, ...(filters ? { filters } : {}),
  });
  const key = customProp ? customProp[1] : target.split(':')[1];
  return results.map((r) => ({ name: String(r[key] ?? ''), ...Object.fromEntries(metrics.split(',').map((m) => [m, num(r[m])])) }));
}

export async function realtime(cfg, site) {
  const n = num(await get(cfg, 'realtime/visitors', { site_id: site.domain }, { raw: true }));
  if (n === null) fail('返回的数据格式不对');
  return { visitors: n };
}

/** 所有站的实时访客，一个进程里查完（同时 6 个）。哪个站查不到就是 null */
export async function realtimeAll(cfg) {
  const list = [...cfg.sites.values()];
  const sites = {};
  let i = 0;
  async function worker() {
    while (i < list.length) {
      const s = list[i++];
      try {
        const url = new URL('/api/v1/stats/realtime/visitors', cfg.origin);
        url.searchParams.set('site_id', s.domain);
        const res = await fetch(url, { headers: { authorization: `Bearer ${cfg.apiKey}`, accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
        if (!res.ok) {
          sites[s.domain] = null;
          continue;
        }
        const n = num(JSON.parse(await res.text()));
        sites[s.domain] = n === null ? null : n;
      } catch {
        sites[s.domain] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker));
  return { sites };
}

/** 看开头几个字节认图片格式，不是这几种就是 null */
export function imageType(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return 'image/x-icon';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Plausible 给一个来源显示的图标（它自己去找那个网站的图标）。公开地址，不带密钥；SVG 不收 */
export async function sourceIcon(cfg, name) {
  if (typeof name !== 'string' || !name || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name)) fail('来源名不对');
  const url = new URL(`/favicon/sources/${encodeURIComponent(name)}`, cfg.origin);
  let res;
  try {
    res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  } catch {
    fail(`连不上 ${cfg.origin}`);
  }
  if (!res.ok || !res.body) return { type: null };
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > 256 * 1024) return { type: null };
    chunks.push(chunk);
  }
  const buf = Buffer.concat(chunks);
  const type = imageType(buf);
  return type ? { type, base64: buf.toString('base64') } : { type: null };
}

function table(rows) {
  if (!rows.length) return '（没有数据）';
  const keys = Object.keys(rows[0]);
  const cells = [keys, ...rows.map((r) => keys.map((k) => (r[k] === null || r[k] === undefined ? '-' : String(r[k]))))];
  const w = keys.map((_, i) => Math.max(...cells.map((c) => c[i].length)));
  return cells.map((c) => c.map((v, i) => v.padEnd(w[i])).join('  ')).join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || (!opts.list && !opts.site && opts['source-icon'] === undefined && !opts['realtime-all'])) {
    console.log('用法：\n  plausible-stats.mjs --list\n  plausible-stats.mjs --realtime-all\n  plausible-stats.mjs --site <域名> [--metric ' + METRICS.join('|') + '] [--days 7] [--from 日期 --to 日期] [--limit 10] [--json]');
    process.exitCode = opts.help ? 0 : 1;
    return;
  }
  const cfg = loadConfig();
  if (opts['realtime-all']) {
    console.log(JSON.stringify(await realtimeAll(cfg)));
    return;
  }
  if (opts['source-icon'] !== undefined) {
    console.log(JSON.stringify(await sourceIcon(cfg, opts['source-icon'])));
    return;
  }
  if (opts.list) {
    for (const s of cfg.sites.values()) console.log(`${s.domain}\t${s.timezone}`);
    return;
  }
  const site = cfg.sites.get(String(opts.site).toLowerCase());
  if (!site) fail(`站点档案里没有 "${opts.site}"。现有：${[...cfg.sites.keys()].join('、') || '（空）'}`);
  const metric = opts.metric || 'overview';
  if (!METRICS.includes(metric)) fail(`--metric 只能是：${METRICS.join('、')}`);
  const days = opts.days === undefined ? 7 : Number(opts.days);
  if (!Number.isInteger(days) || days < 1 || days > 400) fail('--days 要在 1 到 400 之间');

  let out;
  if (['aggregate', 'timeseries', 'breakdown', 'realtime'].includes(metric)) {
    if (metric === 'realtime') out = { site: site.domain, metric, ...(await realtime(cfg, site)) };
    else {
      const { from, to } = range(opts);
      const filters = filterString(opts.filters);
      if (metric === 'aggregate') out = { site: site.domain, metric, timezone: site.timezone, from, to, results: await aggregate(cfg, site, { from, to, filters }) };
      if (metric === 'timeseries') out = { site: site.domain, metric, timezone: site.timezone, from, to, interval: opts.interval || 'date', rows: await timeseries(cfg, site, { from, to, interval: opts.interval || 'date', filters }) };
      if (metric === 'breakdown') {
        const limit = opts.limit === undefined ? 100 : Number(opts.limit);
        const page = opts.page === undefined ? 1 : Number(opts.page);
        if (!Number.isInteger(limit) || limit < 1 || limit > 1000) fail('--limit 要在 1 到 1000 之间');
        if (!Number.isInteger(page) || page < 1 || page > 1000) fail('--page 要在 1 到 1000 之间');
        out = { site: site.domain, metric, property: opts.property, timezone: site.timezone, from, to, rows: await breakdownBy(cfg, site, { property: opts.property, from, to, filters, limit, page }) };
      }
    }
    console.log(opts.json || metric !== 'breakdown' ? JSON.stringify(out, null, opts.json ? 2 : 0) : table(out.rows));
    return;
  }
  if (metric === 'overview') {
    const o = await overview(cfg, site, days);
    out = { site: site.domain, metric, days, timezone: site.timezone, from: o.from, to: o.to, rows: o.rows };
  } else {
    const limit = opts.limit === undefined ? 10 : Number(opts.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) fail('--limit 要在 1 到 1000 之间');
    let { from, to } = opts;
    if (from || to) {
      if (!DATE.test(String(from)) || !DATE.test(String(to)) || from > to) fail('--from、--to 要是 YYYY-MM-DD，而且 from 不晚于 to');
    } else {
      to = dayIn(site.timezone);
      from = addDays(to, -(days - 1));
    }
    out = { site: site.domain, metric, timezone: site.timezone, from, to, rows: await breakdown(cfg, site, metric, { from, to, limit }) };
  }
  if (opts.json) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  console.log(`${out.site} · ${metric} · ${out.from} 到 ${out.to}（${out.timezone}）\n`);
  console.log(table(out.rows));
  if (metric === 'overview') console.log('\n访客是每天去重的人数，跨天不能直接相加。跳出率是百分比，停留是秒。');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    console.error(String(e instanceof PlausibleError ? e.message : e?.message || e).slice(0, 300));
    process.exitCode = 1;
  });
}
