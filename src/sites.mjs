// 网站数据：注册、使用量、付费、成功率（mksaas 模板按退款估算，shipany 模板按任务的最终状态，见 basis）。
// 数据库在单独的进程里查：取数脚本用 stats_reader 账号调 Supabase 里的汇总函数（只有按天的数字，没有任何单个用户的信息）。
// 脚本用哪个见 src/connect-files.mjs 的 siteStatsSource()：本机原来的 ~/.config/supabase/site-stats.mjs，
// 或者自带的 connectors/site-stats.mjs（“接数据”页的业务库那一步接好以后）。
// 结果在内存里缓存 15 分钟，项目页和对话的 site_stats 工具共用。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { siteStatsSource } from './connect-files.mjs';
import { redact } from './redact.mjs';
import { statsModelNames } from './registry.mjs';

const SCRIPT = () => siteStatsSource().file;
export const METRICS = ['overview', 'signups', 'usage', 'success', 'health', 'credits', 'payments', 'hourly', 'sofar', 'fails', 'sources'];
// 注册来源可以按这几列再合计（脚本的 --by），别的指标不行
export const SOURCE_DIMS = ['source', 'landing_page', 'referrer', 'country'];
export const BY_DIMS = { sources: SOURCE_DIMS };
const TTL = 15 * 60 * 1000;
const LIST_TTL = 60 * 1000;
const MAX_DAYS = 181; // 数据页看 90 天时要连前 90 天一起取，再加今天
const TOOL_MAX_DAYS = 90;
const TIMEOUT = 30_000;

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const cache = new Map(); // key -> { at, value }
const inflight = new Map(); // key -> Promise

/** 站点名只能是脚本配置里的键：字母、数字、点、下划线、短横线 */
export const isSiteName = (s) => typeof s === 'string' && /^[\w.-]{1,60}$/.test(s);

function runScript(args, { maxBuffer = 4 * 1024 * 1024, timeout = TIMEOUT } = {}) {
  return new Promise((resolve, reject) => {
    const script = SCRIPT();
    if (!script) return reject(Object.assign(new Error('还没接业务库：到“接数据”页的业务库那一步接上'), { status: 404 }));
    if (!fs.existsSync(script)) return reject(Object.assign(new Error(`没找到网站数据脚本：${script}`), { status: 404 }));
    execFile(process.execPath, [script, ...args], { timeout, maxBuffer }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      // 脚本的报错是写给人看的一两行，带出来；万一里面有连接串、密码（驱动的原始报错），先遮掉
      const msg = redact(String(stderr || '').trim().split('\n').slice(0, 2).join(' ') || (err.killed ? '查询超时了' : err.message)).text;
      reject(Object.assign(new Error(msg.slice(0, 300)), { status: 502 }));
    });
  });
}

function remember(key, ttl, fresh, load) {
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.value);
  if (inflight.has(key)) return inflight.get(key);
  const p = load()
    .then((value) => {
      cache.set(key, { at: Date.now(), value });
      return value;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** 脚本里配了哪些站点。脚本不在或没配就是空的 */
export async function listSites({ fresh = false } = {}) {
  try {
    return await remember('list', LIST_TTL, fresh, async () =>
      (await runScript(['--list'])).split('\n').map((l) => l.split('\t')[0].trim()).filter(isSiteName));
  } catch {
    cache.delete('list'); // 脚本没了或坏了：别再拿之前列出来的站点
    return [];
  }
}

/**
 * 一个站点一项指标的原始结果：{ site, metric, days, timezone, total, rows, fetched_at }。
 * day（UTC 日期）只给按种类合计的几项（DAY_METRICS）：窗口里只要这一天，数据页看过去某一天用（脚本的 --day）
 */
export const DAY_METRICS = ['usage', 'credits', 'payments'];
export async function siteStats({ site, metric = 'overview', days = 7, day = null, by = null, fresh = false } = {}) {
  if (!isSiteName(site)) throw bad('站点名不对');
  if (!METRICS.includes(metric)) throw bad(`指标只能是：${METRICS.join('、')}`);
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > MAX_DAYS) throw bad(`天数要在 1 到 ${MAX_DAYS} 之间`);
  if (day && (!DAY_METRICS.includes(metric) || !isDay(day))) throw bad('只看一天只能配模型用量、积分流水、付费订单，日期写成 2026-11-26');
  if (by && (!BY_DIMS[metric] || !String(by).split(',').every((k) => BY_DIMS[metric].includes(k)))) {
    throw bad(BY_DIMS[metric] ? `按哪几列合计只能是：${BY_DIMS[metric].join('、')}` : '只有注册来源能按列合计');
  }
  const args = ['--site', site, '--metric', metric, '--days', String(n), ...(day ? ['--day', day] : []), ...(by ? ['--by', by] : []), '--json'];
  return remember(`${site}|${metric}|${n}${day ? `|${day}` : ''}${by ? `|by:${by}` : ''}`, TTL, fresh, async () => {
    const out = JSON.parse(await runScript(args));
    return { ...out, fetched_at: new Date().toISOString() };
  });
}

// ---------- 作品页：最近成功的生成结果 ----------
// 和别的指标不一样，这里有提示词、图片视频地址和作者的名字、邮箱、头像（库里要先装 recent_works，见 docs/supabase-works*.sql）。
// 只在内存里留几分钟：作品墙要看新的，也不让用户的原话和邮箱在本机长时间留着。整理成作品在 works.mjs。

const WORKS_TTL = 3 * 60 * 1000;
export const WORKS_LIMIT = 200;
export const WORKS_MAX_DAYS = 365;
/** 翻页游标：上一页最后一行的 created_at（到微秒）和 id，中间一个竖线 */
export const isWorksCursor = (s) => typeof s === 'string' && s.length <= 240 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?\|[^|\s]{1,200}$/.test(s);

/** 一页原始行：{ site, rows: [{ id, task_id, created_at, kind, model, prompt, url, aspect_ratio, info, result, options }], fetched_at } */
// 作品页看哪种状态：success 是成功的作品（recent_works），其余调 recent_tasks（见 docs/supabase-works-shipany.sql 末尾）
export const WORK_STATUSES = ['success', 'failed', 'running', 'all'];

export async function siteWorks({ site, days = 90, limit = 60, before = null, kind = null, model = null, user = null, from = null, to = null, status = 'success', fresh = false } = {}) {
  if (!isSiteName(site)) throw bad('站点名不对');
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > WORKS_MAX_DAYS) throw bad(`天数要在 1 到 ${WORKS_MAX_DAYS} 之间`);
  const lim = Number(limit);
  if (!Number.isInteger(lim) || lim < 1 || lim > WORKS_LIMIT) throw bad(`一页要在 1 到 ${WORKS_LIMIT} 行之间`);
  if (before && !isWorksCursor(before)) throw bad('翻页位置不对');
  if (kind && !/^[a-z0-9_-]{1,20}$/.test(kind)) throw bad('类型不对');
  // 模型名会当成脚本参数传：不能以 - 开头（会被当成选项），不能带换行
  if (model && (typeof model !== 'string' || model.length > 200 || /^-|[\r\n]/.test(model))) throw bad('模型名不对');
  // 只看某个用户（邮箱）：脚本在库里一页页挑，要给时间范围（最多 8 天），自己给下一页的位置
  if (user && (typeof user !== 'string' || !USER_EMAIL.test(user))) throw bad('用户邮箱不对');
  if (user && (!ISO_UTC.test(from || '') || !ISO_UTC.test(to || ''))) throw bad('只看某个用户时要给时间范围');
  if (!WORK_STATUSES.includes(status)) throw bad(`状态只能是：${WORK_STATUSES.join('、')}`);
  const now = Date.now();
  for (const [k, v] of cache) if (k.startsWith('works|') && now - v.at > WORKS_TTL) cache.delete(k);
  const args = ['--site', site, '--metric', 'works', '--days', String(n), '--limit', String(lim), '--json'];
  if (before) args.push('--before', before);
  if (kind) args.push('--kind', kind);
  if (model) args.push('--model', model);
  if (user) args.push('--user', user, '--from', from, '--to', to);
  if (status !== 'success') args.push('--status', status);
  return remember(`works|${site}|${n}|${lim}|${before || ''}|${kind || ''}|${model || ''}|${user ? `${user}|${from}|${to}` : ''}|${status}`, WORKS_TTL, fresh, async () => {
    const out = JSON.parse(await runScript(args, { maxBuffer: 32 * 1024 * 1024, timeout: user ? 60_000 : TIMEOUT }));
    const page = { site, rows: Array.isArray(out.rows) ? out.rows : [], fetched_at: new Date().toISOString() };
    if (user) page.next = typeof out.next === 'string' ? out.next : null;
    return page;
  });
}

// ---------- 订单页：最近付款成功的订单 ----------
// 一单一行，带客户的名字、邮箱、国家（库里要先装 recent_orders，见 docs/supabase-orders-shipany.sql）。
// 和作品一样只在内存里留几分钟。整理、和飞书付款通知合在一起在 orders.mjs。
const ORDERS_TTL = 3 * 60 * 1000;
export const ORDERS_MAX_DAYS = 92;
/** 脚本报的“库里没有订单函数”（shipany 站没装，或者 mksaas 模板的站本来就没有） */
export const ordersMissing = (msg) => /recent_orders\b.*does not exist|订单函数|库里没有订单金额/.test(String(msg || ''));

/** 一个站最近 days 个 UTC 天付款成功的订单：{ site, rows, fetched_at }。库里没装函数的记一小时，期间不再跑脚本（fresh 照样去问） */
export async function siteOrders({ site, days = 8, fresh = false } = {}) {
  if (!isSiteName(site)) throw bad('站点名不对');
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > ORDERS_MAX_DAYS) throw bad(`天数要在 1 到 ${ORDERS_MAX_DAYS} 之间`);
  const key = `${site}|orders`;
  const at = missing.get(key);
  if (!fresh && at && Date.now() - at < MISSING_TTL) throw Object.assign(new Error('这个站的库里没有订单函数'), { status: 502, missing: true });
  const now = Date.now();
  for (const [k, v] of cache) if (k.startsWith('orders|') && now - v.at > ORDERS_TTL) cache.delete(k);
  try {
    const out = await remember(`orders|${site}|${n}`, ORDERS_TTL, fresh, async () => {
      const raw = JSON.parse(await runScript(['--site', site, '--metric', 'orders', '--days', String(n), '--limit', '500', '--json'], { maxBuffer: 16 * 1024 * 1024 }));
      return { site, rows: Array.isArray(raw.rows) ? raw.rows : [], fetched_at: new Date().toISOString() };
    });
    missing.delete(key);
    return out;
  } catch (e) {
    if (ordersMissing(e.message)) {
      missing.set(key, Date.now());
      e.missing = true;
    }
    throw e;
  }
}

// ---------- 用户页：注册的人、没付成的单 ----------
// 一个站一次连接取三样：最近注册的人、按小时的几步人数、没付成的单（库里要先装 docs/supabase-people-shipany.sql）。
// 和订单一样只在内存里留几分钟。整理在 orders.mjs 的 peopleBoard。
export const PEOPLE_LIMIT = 2000;
/** 脚本报的“库里没有新注册和下单没付的函数” */
export const peopleMissing = (msg) => /recent_signups\b.*does not exist|signup_stages\b.*does not exist|recent_checkouts\b.*does not exist|新注册和下单没付的函数/.test(String(msg || ''));

/** 一个站最近 days 个 UTC 天：{ site, signups, stages, checkouts, fetched_at }。库里没装的记一小时，期间不再跑脚本（fresh 照样去问） */
export async function sitePeople({ site, days = 8, fresh = false } = {}) {
  if (!isSiteName(site)) throw bad('站点名不对');
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > ORDERS_MAX_DAYS) throw bad(`天数要在 1 到 ${ORDERS_MAX_DAYS} 之间`);
  const key = `${site}|people`;
  const at = missing.get(key);
  if (!fresh && at && Date.now() - at < MISSING_TTL) throw Object.assign(new Error('这个站的库里还没装新注册和下单没付的函数'), { status: 502, missing: true });
  const now = Date.now();
  for (const [k, v] of cache) if (k.startsWith('people|') && now - v.at > ORDERS_TTL) cache.delete(k);
  try {
    const out = await remember(`people|${site}|${n}`, ORDERS_TTL, fresh, async () => {
      const raw = JSON.parse(await runScript(['--site', site, '--metric', 'people', '--days', String(n), '--limit', String(PEOPLE_LIMIT), '--json'], { maxBuffer: 32 * 1024 * 1024, timeout: 45_000 }));
      const arr = (v) => (Array.isArray(v) ? v : []);
      return { site, signups: arr(raw.signups), stages: arr(raw.stages), checkouts: arr(raw.checkouts), fetched_at: new Date().toISOString() };
    });
    missing.delete(key);
    return out;
  } catch (e) {
    if (peopleMissing(e.message)) {
      missing.set(key, Date.now());
      e.missing = true;
    }
    throw e;
  }
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
// 当成脚本参数传：不能以 - 开头，不能有空白
const USER_EMAIL = /^[^\s@-][^\s@]{0,199}@[^\s@]{1,200}$/;
const PAST_TTL = 30 * 60 * 1000;
const WEEK_TTL = 10 * 60 * 1000;
/**
 * 作品页的“热门模型”“热门用户”：一段时间（最多 8 天，页面按本地时区给 UTC 起止）里各模型、各用户成功的作品数。
 * 脚本要从作品函数里一页页数（work_models），慢一些：过去的天不会再变，留 30 分钟；还没过完的一天 3 分钟，一周 10 分钟。
 * 用户带名字、邮箱、头像地址，只放在内存里，和作品列表一样不落盘。
 * { site, rows: [{ kind, model, tasks }], users: [{ email, name, image, tasks, by }], unknown, pages, partial, fetched_at }
 */
export async function siteWorkModels({ site, days, from, to, fresh = false } = {}) {
  if (!isSiteName(site)) throw bad('站点名不对');
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > WORKS_MAX_DAYS) throw bad(`天数要在 1 到 ${WORKS_MAX_DAYS} 之间`);
  if (!ISO_UTC.test(from || '') || !ISO_UTC.test(to || '')) throw bad('日期范围要写成 UTC 的 ISO 时间');
  const ttl = Date.parse(to) <= Date.now() ? PAST_TTL : Date.parse(to) - Date.parse(from) > 26 * 3600e3 ? WEEK_TTL : WORKS_TTL;
  return remember(`work_models|${site}|${from}|${to}`, ttl, fresh, async () => {
    const out = JSON.parse(await runScript(['--site', site, '--metric', 'work_models', '--days', String(n), '--from', from, '--to', to, '--json'], { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 }));
    const list = (x) => (Array.isArray(x) ? x : []);
    return { site, rows: list(out.rows), users: list(out.users), unknown: list(out.unknown), pages: out.pages ?? null, partial: Boolean(out.partial), fetched_at: new Date().toISOString() };
  });
}

/**
 * 最近 n 个完整日各模型的成功数，加起来和 periodData 的“成功生成”是同一个数。
 * usage 是按模型合计的，分不出哪天：取 n+1 天（含今天）的，再减掉今天的。
 */
export async function usageFull(site, days = 7, { fresh = false } = {}) {
  const n = period(days);
  const [all, today] = await Promise.all([
    siteStats({ site, metric: 'usage', days: n === 1 ? 1 : n + 1, fresh }),
    n === 1 ? null : siteStats({ site, metric: 'usage', days: 1, fresh }),
  ]);
  if (!today) return all.rows;
  const key = (r) => `${r.kind}|${r.model}`;
  const cut = new Map(today.rows.map((r) => [key(r), Number(r.tasks ?? 0)]));
  return all.rows.map((r) => ({ kind: r.kind, model: r.model, tasks: Number(r.tasks ?? 0) - (cut.get(key(r)) ?? 0) }))
    .filter((r) => r.tasks > 0).sort((a, b) => b.tasks - a.tasks);
}

/**
 * 项目页用的一屏：这一段的合计和前一段、每天的总览、今天到现在、累计用户、成功生成最多的几个模型。
 * 和数据页、总览是同一份数：只算完整的日子，今天单独给
 */
export async function siteSummary(site, { days = 7, fresh = false } = {}) {
  const n = period(days);
  const [base, usage] = await Promise.all([periodData(site, n, fresh), usageFull(site, n, { fresh })]);
  return {
    site,
    days: n,
    timezone: base.timezone,
    fetched_at: base.fetched_at,
    basis: base.basis,
    total_users: base.total_users,
    now: base.now,
    prev: base.prev,
    today: base.today,
    rows: base.rows,
    models: usage.slice(0, 6),
    models_total: usage.length,
  };
}

// ---------- 数据页：每个站点一段时间的数字、和前一段比的变化 ----------
// 今天（UTC）还没过完，拿它去比会显得在跌，所以对比只用完整的日子：
// “最近 7 天”= 昨天往前数 7 个完整日，对比再往前的 7 天；今天单独给，页面上标“进行中”。
// 1 是“今天”：数字是今天（UTC）到现在，昨天全天只作参照，不算涨跌。脚本只有按天的数，没有按小时的。

export const PERIODS = [1, 7, 14, 30, 90];
// 过去的某一天：最多往回看几天。按小时的函数 overview_by 最多取 31 天，还要带上前一天画淡线
export const PAST_DAYS = 29;
const DAY_MS = 864e5;
const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
const shiftDay = (day, n) => utcDay(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);
/** 真有这一天的 YYYY-MM-DD（2 月 30 日这种 Date 会顺延，对不回来就不算） */
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && utcDay(Date.parse(`${s}T00:00:00Z`)) === s;
/** 这一天离今天（UTC）几天：不给或是今天是 0；格式不对、还没到、太早都报 400 */
export function daysAgo(day, now = Date.now()) {
  if (!day) return 0;
  if (!isDay(day)) throw bad('日期要写成 2026-11-26');
  const k = Math.round((Date.parse(`${utcDay(now)}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY_MS);
  if (k < 0) throw bad('这一天还没到');
  if (k > PAST_DAYS) throw bad(`最多往回看 ${PAST_DAYS} 天`);
  return k;
}
const period = (days) => {
  const n = Number(days) || 7;
  if (!PERIODS.includes(n)) throw bad(`天数只能是：${PERIODS.join('、')}`);
  return n;
};
const sum = (rows, k) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0);

/** 一段日子的合计。活跃用户是每天去重的人数，不能相加，给日均 */
export function tally(rows) {
  const usage = sum(rows, 'usage_count');
  const refund = sum(rows, 'refund_count');
  return {
    signups: sum(rows, 'signups'),
    active_avg: rows.length ? Math.round(sum(rows, 'active_users') / rows.length) : 0,
    generations: sum(rows, 'generations'),
    paid_payments: sum(rows, 'paid_payments'),
    credits_used: sum(rows, 'credits_used'),
    usage_count: usage,
    refund_count: refund,
    success_rate: usage ? Math.max(0, Math.min(1, 1 - refund / usage)) : null,
  };
}

/** 总览拆成：这一段、前一段、今天。“今天”（days = 1）时这一段就是今天，另给昨天全天和最近 7 个完整日当走势的背景 */
export function splitPeriods(rows, days) {
  const today = rows.at(-1) || null;
  const full = rows.slice(0, -1);
  if (days === 1) {
    const y = full.at(-1);
    return { today, rows: full.slice(-7), now: tally(today ? [today] : []), prev: null, yesterday: y ? tally([y]) : null };
  }
  const cur = full.slice(-days);
  const prev = full.slice(-days * 2, -days);
  // prev_rows：前一段每天的数，站点全景画“前 7 天 + 这 7 天”的小柱图用
  return { today, rows: cur, now: tally(cur), prev: prev.length === days ? tally(prev) : null, prev_rows: prev };
}

/**
 * 过去的某一天（UTC 全天）：rows 是到今天为止每天一行。这一天放在 today（页面拿它当“看的这一天”），
 * 前一天全天放在 yesterday——两天都过完了，可以算涨跌；走势的背景给这一天之前的 7 天
 */
export function splitDay(rows, day) {
  const i = rows.findIndex((r) => r.day === day);
  if (i < 0) return null;
  const y = i > 0 ? rows[i - 1] : null;
  return { today: rows[i], rows: rows.slice(Math.max(0, i - 7), i), now: tally([rows[i]]), prev: null, yesterday: y ? tally([y]) : null };
}

/** 一个站点过去某一天的总览：按天的数、那天结束时的累计用户、那天和前一天每小时的数（库里没有 overview_by 就不给，带上为什么） */
async function dayData(site, day, k, fresh) {
  const [overview, signups, hourly] = await Promise.all([
    siteStats({ site, metric: 'overview', days: k + 8, fresh }),
    siteStats({ site, metric: 'signups', days: k + 1, fresh }),
    siteStats({ site, metric: 'hourly', days: k + 2, fresh }).catch((e) => ({ error: e.message })),
  ]);
  const part = splitDay(overview.rows, day);
  if (!part) throw Object.assign(new Error(`库里没有 ${day} 这一天的数`), { status: 502 });
  const total = signups.rows.find((r) => r.day === day)?.total_users ?? null;
  const out = { site, days: 1, day, timezone: overview.timezone || 'UTC', fetched_at: overview.fetched_at, basis: overview.basis || 'refunds', total_users: total, ...part };
  if (hourly.error) return { ...out, clock_error: hourly.error };
  const at = (d) => hourly.rows.filter((r) => r.hour.slice(0, 10) === d);
  return { ...out, hours: { today: at(day), yesterday: at(shiftDay(day, -1)) } };
}

async function periodData(site, days, fresh) {
  const [overview, signups, clock] = await Promise.all([
    siteStats({ site, metric: 'overview', days: days === 1 ? 8 : days * 2 + 1, fresh }),
    siteStats({ site, metric: 'signups', days: 1, fresh }),
    days === 1 ? todayClock(site, fresh) : null,
  ]);
  const out = { site, days, timezone: overview.timezone || 'UTC', fetched_at: overview.fetched_at, basis: overview.basis || 'refunds', total_users: signups.total?.total_users ?? null, ...splitPeriods(overview.rows, days) };
  return clock ? withClock(out, clock) : out;
}

/**
 * “今天”的每小时和“昨天到同一时刻”：库里的 overview_by 函数给的（hourly 按小时，sofar 每天只算到现在这个时刻）。
 * 库里还没有这个函数、或者这一下没查到，返回 { error }，页面照旧拿昨天全天当参照。
 */
async function todayClock(site, fresh) {
  try {
    const [hourly, sofar] = await Promise.all([
      siteStats({ site, metric: 'hourly', days: 2, fresh }),
      siteStats({ site, metric: 'sofar', days: 2, fresh }),
    ]);
    return { hourly: hourly.rows, sofar: sofar.rows };
  } catch (e) {
    return { error: e.message };
  }
}

/** 把每小时和同一时刻的数并进“今天”：今天到现在也改用同一次查询的数，和昨天同一时刻是同一个时刻，比得才准 */
export function withClock(base, { hourly, sofar, error }) {
  if (error || !sofar?.length) return { ...base, clock_error: error || '没有数据' };
  const t = sofar.at(-1);
  const y = sofar.length > 1 ? sofar.at(-2) : null;
  const { until_time: until, ...today } = t;
  const day = (r) => r.hour.slice(0, 10);
  return {
    ...base,
    today: { ...base.today, ...today },
    now: tally([today]),
    until,
    same_time: y ? tally([y]) : null,
    hours: {
      today: hourly.filter((r) => day(r) === t.day),
      yesterday: y ? hourly.filter((r) => day(r) === y.day) : [],
    },
  };
}

/** 数据页总览：每个站点一行。一个站点查不到不影响别的。days = 1 时可以给 day：过去的某一天（今天就当没给） */
export async function sitesBoard({ days = 7, day = null, fresh = false } = {}) {
  const n = period(days);
  const k = n === 1 ? daysAgo(day) : 0;
  const names = await listSites({ fresh });
  const load = (site) => (k ? dayData(site, day, k, fresh) : periodData(site, n, fresh));
  const sites = await Promise.all(names.map((site) => load(site).catch((e) => ({ site, days: n, error: e.message }))));
  return { days: n, ...(k ? { day } : {}), periods: PERIODS, past_days: PAST_DAYS, sites };
}

const failRate = (completed, failed) => (completed + failed ? failed / (completed + failed) : null);

/**
 * 每个模型的可用性：这一段、前一段、今天各自完成多少、失败多少、失败率。
 * rows 是 health 指标按天按模型的行；cur 是这一段包含的日子，today 是今天。
 */
export function modelHealth(rows, { cur, today, hasPrev }) {
  const days = new Set(cur);
  const first = cur[0] || today || '';
  const blank = () => ({ completed: 0, failed: 0, pending: 0 });
  const by = new Map();
  let excluded = 0;
  for (const r of rows) {
    const part = r.day === today ? 'today' : days.has(r.day) ? 'now' : r.day < first ? 'prev' : null;
    if (!part) continue;
    if (!by.has(r.model)) by.set(r.model, { model: r.model, now: blank(), prev: blank(), today: blank() });
    const t = by.get(r.model)[part];
    for (const k of ['completed', 'failed', 'pending']) t[k] += Number(r[k] ?? 0);
    if (part !== 'prev') excluded += Number(r.excluded ?? 0);
  }
  const models = [...by.values()].map((m) => {
    for (const k of ['now', 'prev', 'today']) m[k].fail_rate = failRate(m[k].completed, m[k].failed);
    if (!hasPrev) m.prev = null;
    return m;
  }).filter((m) => m.now.completed + m.now.failed + m.now.pending + m.today.completed + m.today.failed + m.today.pending > 0)
    .sort((a, b) => (b.now.completed + b.now.failed) - (a.now.completed + a.now.failed) || a.model.localeCompare(b.model));
  return { models, excluded };
}

/**
 * 对账：任务表里记了多少。generated = 作品表里这个模型成功的任务数（这一段加今天，不含排除的用户），
 * coverage = 任务表里完成的 ÷ generated。远小于 1 说明这个模型多数请求没进任务表，失败率不能代表全部。
 * 作品表里有量、任务表里完全没有的模型也列出来（tracked: false），免得以为它没问题。
 */
export function withCoverage(health, usage) {
  const made = new Map();
  for (const u of usage) made.set(u.model, (made.get(u.model) || 0) + Number(u.tasks ?? 0) - Number(u.excluded_tasks ?? 0));
  const seen = new Set();
  const models = health.models.map((m) => {
    seen.add(m.model);
    const generated = made.has(m.model) ? made.get(m.model) : null;
    const done = m.now.completed + m.today.completed;
    return { ...m, tracked: true, generated, coverage: generated ? done / generated : null };
  });
  const blank = () => ({ completed: 0, failed: 0, pending: 0, fail_rate: null });
  for (const [model, generated] of [...made].sort((a, b) => b[1] - a[1])) {
    if (seen.has(model) || generated <= 0) continue;
    models.push({ model, now: blank(), prev: null, today: blank(), tracked: false, generated, coverage: 0 });
  }
  return { ...health, models };
}

// ---------- 失败原因 ----------
// 库里的 fail_reasons 按（原因原话, 模型, 状态）给数（docs/supabase-fail-reasons*.sql）。这里把原话归成几类好看懂，
// 每类下面留着原话（最多几条），归不进的原话自己一类。规则从上往下，先对上的算
const FAIL_KINDS = [
  ['config', '站点配置没配好', /not configured|is not enabled because|missing (api )?key|no api key|未配置/i],
  ['credits', '积分不足', /insufficient credits|not enough credits|积分不足|余额不足/i],
  ['free', '免费账号限制', /free (account|plan|user|tier)s?\b|upgrade (to|your plan)|subscri(be|ption) (to|required)/i],
  ['policy', '内容审核拦下', /content (policy|safety|guideline|moderation)|safety (filter|review|check)|moderation|sensitive|nsfw|violat|prohibited|inappropriate|explicit|celebrity|public figure|minors?\b|real human|infringement|copyright|declined|blocked|green net|flagged|审核|违规|敏感/i],
  ['timeout', '超时', /timed? ?out|timeout|time limit|polling time|超时/i],
  ['input', '输入不合要求（图片、参数）', /input url|not accessible|valid image|invalid (resolution|image|input|param|size|format)|resolution|frame rate|supports at most|missing uploaded|unsupported|not supported|too (large|small|long)|分辨率|图片大小|图片损坏|占比|几何|cos链接|格式/i],
  ['busy', '上游忙、暂时不可用', /busy|rate limit|too many requests|temporarily unavailable|service unavailable|overloaded|allocating resources|try again later/i],
  ['upstream', '上游没生成出来（没说原因）', /could not be (completed|confirmed|accepted)|generation failed|no (content|images?) (was )?(generated|found)|internal (server )?error|fetch failed|aborted|not found|task failed|failed|error|失败/i],
];
/** 库里给的原因是 JSON 字符串里的原样（带 \" \u4e2d 这类转义），还原成正常的字 */
function unescapeReason(raw) {
  const t = String(raw || '').trim();
  if (!t.includes('\\')) return t;
  try {
    return JSON.parse(`"${t}"`);
  } catch {
    return t.replace(/\\"/g, '"').replace(/\\[nrt]/g, ' ');
  }
}
export function failKind(reason, status) {
  const text = reason.trim();
  if (!text) return status === 'canceled' ? ['canceled', '取消了（没写原因）'] : ['none', '库里没写原因'];
  for (const [key, label, re] of FAIL_KINDS) if (re.test(text)) return [key, label];
  return [`raw:${text.toLowerCase()}`, text];
}

/**
 * 失败原因归类：{ total, excluded, kinds: [{ key, label, tasks, excluded, last_at, models: [{ model, tasks }], texts: [{ text, tasks }] }] }
 * tasks 不含排除名单里的用户（和失败率一个口径）；只有排除用户失败的类也留着，按 tasks + excluded 排在后面
 */
export function failReasons(rows) {
  const by = new Map();
  let total = 0;
  let excluded = 0;
  for (const r of rows || []) {
    const text = unescapeReason(r.reason).replace(/\s+/g, ' ').slice(0, 300);
    const [key, label] = failKind(text, r.status);
    const k = by.get(key) || { key, label, tasks: 0, excluded: 0, last_at: null, models: new Map(), texts: new Map() };
    const n = Number(r.tasks) || 0;
    const x = Number(r.excluded) || 0;
    k.tasks += n;
    k.excluded += x;
    total += n;
    excluded += x;
    if (r.last_at && (!k.last_at || r.last_at > k.last_at)) k.last_at = r.last_at;
    // 原话、模型各记两个数：不含排除用户的（和失败率一个口径）、含的（只有排除用户失败时拿它排）
    const add = (m, key) => { const c = m.get(key) || [0, 0]; m.set(key, [c[0] + n, c[1] + n + x]); };
    add(k.models, r.model);
    if (text) add(k.texts, text);
    by.set(key, k);
  }
  const top = (m) => [...m].sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1]);
  const kinds = [...by.values()]
    .map((k) => ({ ...k, models: top(k.models).map(([model, [tasks, all]]) => ({ model, tasks, all })), texts: top(k.texts).slice(0, 5).map(([text, [tasks, all]]) => ({ text, tasks, all })), text_count: k.texts.size }))
    .sort((a, b) => b.tasks - a.tasks || b.excluded - a.excluded);
  return { total, excluded, kinds };
}

// ---------- 注册来源 ----------
// 装了来源记录的站才有（站点代码记来源，库里执行 docs/supabase-jr-sources-shipany.sql；demo3d 2026-11-29 起）：
// 注册时记下 utm 来源、落地页、引荐站、国家，库里按这四列分组给注册、生成过、付过钱的人数。
// 库里只读用户表、任务表、订单表，按组合计，不带单个用户。没装的站读不到，一小时内不再去问，页面上不显示这一块

const SOURCE_NUMS = ['signups', 'generators', 'payers', 'paid_orders', 'revenue_cents'];
const MISSING_TTL = 60 * 60 * 1000;
const missing = new Map(); // `${site}|${metric}` -> 发现库里没装的时间
/** 脚本报的“库里没有这个函数 / 表 / 列”（42883、42P01、42703 时脚本会接一句“库里还没有注册来源统计的函数”） */
export const sourcesMissing = (msg) => /signup_sources\b.*does not exist|库里还没有注册来源/.test(String(msg || ''));

/** 查注册来源：查不到不影响详情页别的部分；库里没装的记一小时，期间不再跑脚本（fresh 照样去问） */
export async function optionalStats(opts) {
  const key = `${opts.site}|${opts.metric}`;
  const at = missing.get(key);
  if (!opts.fresh && at && Date.now() - at < MISSING_TTL) return { error: '这个站的库里还没装注册来源统计', missing: true };
  try {
    const out = await siteStats(opts);
    missing.delete(key);
    return out;
  } catch (e) {
    const miss = sourcesMissing(e.message);
    if (miss) missing.set(key, Date.now());
    return { error: e.message, missing: miss };
  }
}

/**
 * 注册来源的合计：这段时间注册的人一共多少、生成过的、付过钱的（付款时间不限）、付费单数和金额（分）。
 * tracked 是记到落地页的注册数：开始记以前注册的、注册时没带上来源 cookie 的，落地页和国家都是 (unknown)。
 * 行原样给页面（最多 2000 组），页面按来源、落地页、国家、引荐站自己合计，点一行还能只看它
 */
export function signupSources(rows) {
  const list = (Array.isArray(rows) ? rows : []).map((r) => ({
    ...Object.fromEntries(SOURCE_DIMS.map((k) => [k, String(r[k] ?? '')])),
    ...Object.fromEntries(SOURCE_NUMS.map((k) => [k, Number(r[k]) || 0])),
  }));
  const total = Object.fromEntries(SOURCE_NUMS.map((k) => [k, list.reduce((a, r) => a + r[k], 0)]));
  const tracked = list.filter((r) => r.landing_page && r.landing_page !== '(unknown)').reduce((a, r) => a + r.signups, 0);
  return { rows: list, total, tracked };
}

/**
 * 数据页的站点详情：每天的数字、模型用量、积分流水、付费订单。
 * days = 1 时可以给 day（过去的某一天）：模型、积分、订单只取那一天，失败率和前一天比；
 * 失败原因、注册来源的库函数只能按“最近几天”取，分不出单独一天，这时不查，页面上说明
 */
export async function siteReport(site, { days = 7, day = null, fresh = false } = {}) {
  const n = period(days);
  const k = n === 1 ? daysAgo(day) : 0;
  // 明细表按“这一段 + 今天”取，和上面的数字对得上；“今天”只取今天；过去的某一天取到那天为止的窗口、只要那一天
  const span = k ? { days: k + 1, day } : { days: n === 1 ? 1 : n + 1 };
  const [base, usage, credits, payments, success, health, fails, sources] = await Promise.all([
    k ? dayData(site, day, k, fresh) : periodData(site, n, fresh),
    siteStats({ site, metric: 'usage', ...span, fresh }),
    siteStats({ site, metric: 'credits', ...span, fresh }),
    siteStats({ site, metric: 'payments', ...span, fresh }),
    siteStats({ site, metric: 'success', days: span.days, fresh }),
    // 按模型的任务结果要和前一段比，取两段加今天（“今天”取昨天和今天，过去的某一天取到它的前一天）。站点没有任务表时这一项为空，不影响别的
    siteStats({ site, metric: 'health', days: k ? k + 2 : n === 1 ? 2 : n * 2 + 1, fresh }).catch((e) => ({ error: e.message })),
    // 失败原因（库里没装 fail_reasons 的站这一项为空，不影响别的）：和模型用量一样是这一段加今天
    k ? { error: '失败原因只能按最近几天合计，单看过去的一天分不出来', past: true } : siteStats({ site, metric: 'fails', days: span.days, fresh }).catch((e) => ({ error: e.message })),
    // 注册来源也只能按最近几天合计（库里的函数按注册时间往回取，不分天）。过去的某一天只看装没装（取今天那一份），没装的页面上整块不画
    k
      ? optionalStats({ site, metric: 'sources', days: 1, fresh }).then((s) => ({ error: '注册来源只能按最近几天合计，单看过去的一天分不出来', past: true, missing: Boolean(s.missing) }))
      : optionalStats({ site, metric: 'sources', days: span.days, fresh }),
  ]);
  // “今天”：这一段就是今天，和昨天全天比失败率（比例，没过完的一天也能比）；过去的某一天和它的前一天比
  const parts = n === 1
    ? { cur: base.today ? [base.today.day] : [], today: null, hasPrev: !!base.yesterday }
    : { cur: base.rows.map((r) => r.day), today: base.today?.day, hasPrev: !!base.prev };
  // 排除名单里的用户：一段时间看合计，过去的某一天只看那一天
  const ex = k ? success.rows.find((r) => r.day === day) : success.total;
  return {
    ...base,
    periods: PERIODS,
    models: usage.rows,
    credits: credits.rows,
    payments: payments.rows,
    health: health.error ? { error: health.error } : withCoverage(modelHealth(health.rows, parts), usage.rows),
    fails: fails.past ? { error: fails.error, past: true } : fails.error ? { error: fails.error, needs_sql: /fail_reasons/.test(fails.error) } : failReasons(fails.rows),
    excluded: { usage_count: ex?.excluded_usage_count ?? 0, refund_count: ex?.excluded_refund_count ?? 0 },
    sources: sources.past ? sources : sources.error ? { error: sources.error, missing: Boolean(sources.missing) } : signupSources(sources.rows),
  };
}

// ---------- 给 Agent 看的文字 ----------

const LABELS = {
  day: '日期', hour: '小时（UTC）', until_time: '截至（UTC）', signups: '注册', total_users: '累计用户', active_users: '活跃用户', generations: '成功生成',
  usage_count: '消耗笔数', refund_count: '退款笔数', excluded_usage_count: '另：排除的消耗', excluded_refund_count: '另：排除的退款', credits_used: '消耗积分', paid_payments: '已付订单',
  success_rate: '估算成功率', completed: '完成', failed: '失败', pending: '未结束', excluded: '另：排除的任务', fail_rate: '失败率', kind: '类型', model: '模型', tasks: '任务数', outputs: '产出数', days_active: '有量的天数', excluded_tasks: '其中排除用户的', excluded_completed: '排除的完成', excluded_failed: '排除的失败',
  type: '类型', tx_count: '笔数', credits: '积分', status: '状态', paid: '已付', payments: '订单数', reason: '失败原因', last_at: '最近一次（UTC）',
  source: '来源（utm_source）', landing_page: '落地页', referrer: '引荐站', country: '国家', generators: '生成过的人', gen_rate: '生成率',
  payers: '付过钱的人', pay_rate: '付费率', paid_orders: '付费单数', revenue_usd: '金额（美元）',
};
// basis 是 tasks 的站（shipany 模板）：usage_count / refund_count 是任务数 / 失败数，成功率不是估算
const TASK_LABELS = { ...LABELS, usage_count: '任务数', refund_count: '失败数', excluded_usage_count: '另：排除的任务', excluded_refund_count: '另：排除的失败', success_rate: '成功率' };
const RATE_KEYS = new Set(['success_rate', 'fail_rate', 'gen_rate', 'pay_rate']);
const cell = (k, v) => (v === null || v === undefined ? '-' : RATE_KEYS.has(k) ? `${(v * 100).toFixed(1)}%` : typeof v === 'boolean' ? (v ? '是' : '否') : String(v));

export function statsText(out) {
  const rows = out.total ? [...out.rows, out.total] : out.rows;
  if (!rows.length) return `${out.site} 最近 ${out.days} 天没有 ${out.metric} 数据。`;
  const keys = Object.keys(rows[0]);
  const tasks = out.basis === 'tasks';
  const lines = [
    `网站 ${out.site} · ${out.metric} · 最近 ${out.days} 天（按 UTC 分天，比北京时间晚 8 小时）`,
    keys.map((k) => (tasks ? TASK_LABELS : LABELS)[k] || k).join(' | '),
    ...rows.slice(0, 100).map((r) => keys.map((k) => cell(k, r[k])).join(' | ')),
  ];
  if (keys.includes('success_rate') && tasks) lines.push('成功率 = 1 − 失败数 ÷ 任务数，按每个任务的最终状态算（失败和取消算失败，含免费任务），不是估算。任务数、失败数和成功率不含用户指定排除的个别特殊用户。');
  else if (keys.includes('success_rate')) lines.push('估算成功率 = 1 − 退款笔数 ÷ 消耗笔数。失败但没退款的任务算不进来，实际可能更低；引用时要说明是估算。消耗笔数、退款笔数和成功率不含用户指定排除的个别特殊用户。');
  if (keys.includes('fail_rate') && tasks) lines.push('失败率 = 失败 ÷（完成 + 失败），按每个任务的最终状态算（失败和取消算失败），所有模型都有，不含还没结束的任务和用户指定排除的个别特殊用户。');
  else if (keys.includes('fail_rate')) lines.push('失败率 = 失败 ÷（完成 + 失败），按任务表里每个任务的最终状态算，不含还没结束的任务和用户指定排除的个别特殊用户。只有走任务表的模型才有（网页端的 nano-banana-pro、demoimg / demoimg2、nano-banana-2-1、gpt-image-2-6 和开放 API），别的模型分不出来。');
  if (keys.includes('reason')) lines.push('失败原因是库里从任务信息挑出来的原话（地址只留域名，任务 id 换成 …），按原因、模型、状态数个数；任务数不含用户指定排除的个别特殊用户，他们的在“另：排除的任务”。原因空着的是任务里没写。');
  if (keys.includes('generators')) lines.push('注册来源：这段时间注册的人，按注册时记下的来源分组。来源是链接上的 utm_source（ChatGPT 的链接自带 utm_source=chatgpt.com，(none) 是没带）；落地页是第一次来打开的页面，引荐站是浏览器给的来路域名（ChatGPT 常常不给），国家看注册那次请求。落地页、引荐站、国家是这个站开始记来源以后才有的，之前注册的、注册时没带上来源 cookie 的写 (unknown)。生成过的人 = 其中发起过至少一个生成任务的（成功失败都算）；付过钱的人、付费单数、金额是这些人到现在为止付过的（付款时间不限），金额是订单金额直接相加，没扣手续费。生成率、付费率都是除以注册数。');
  if (keys.includes('hour')) lines.push('按小时（UTC）分，最后一行是现在这个小时，还没过完。活跃用户是每小时去重的人数，不能加起来。');
  else if (keys.includes('until_time')) lines.push(`每天都只算到 UTC ${rows.at(-1).until_time}（现在这个时刻），最后一行是今天到现在，拿它和前几天同一时刻比才公平。`);
  else if (keys.includes('active_users')) lines.push('活跃用户是每天去重的人数，不能跨天相加。');
  return lines.join('\n');
}

/**
 * 注册来源给 Agent 看时补上生成率、付费率，金额换成美元，最后一行合计（第一列写“合计”，别的维度空着）。
 * 模型自己除容易算错，这里算好
 */
export function withSourceRates(out) {
  const rate = (a, b) => (b ? a / b : null);
  const shape = (r) => {
    const { generators, payers, paid_orders: orders, revenue_cents: cents, signups, ...dims } = r;
    return { ...dims, signups, generators, gen_rate: rate(generators, signups), payers, pay_rate: rate(payers, signups), paid_orders: orders, revenue_usd: Number(((Number(cents) || 0) / 100).toFixed(2)) };
  };
  const rows = out.rows.map((r) => shape(r));
  if (!rows.length) return { ...out, rows };
  const dims = Object.keys(out.rows[0]).filter((k) => SOURCE_DIMS.includes(k));
  const total = Object.fromEntries(dims.map((k, i) => [k, i ? '' : '合计']));
  for (const k of SOURCE_NUMS) total[k] = out.rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  return { ...out, rows, total: shape(total) };
}

/** Agent 的 site_stats 工具：不给 site 时，只配了一个站点就用它，否则让它挑 */
export async function siteStatsTool({ site, metric, days, by } = {}) {
  const sites = await listSites();
  if (!sites.length) throw new Error('还没配置任何站点：业务库还没接（到“接数据”页的业务库那一步接上）');
  let name = site ? String(site).trim() : '';
  if (name && !sites.includes(name)) {
    const hit = sites.filter((s) => s.toLowerCase().includes(name.toLowerCase()) || name.toLowerCase().includes(s.toLowerCase()));
    if (hit.length !== 1) throw new Error(`没有站点“${name}”。现有：${sites.join('、')}`);
    [name] = hit;
  }
  if (!name) {
    if (sites.length > 1) throw new Error(`有多个站点，请用 site 指定：${sites.join('、')}`);
    [name] = sites;
  }
  const m = METRICS.includes(metric) ? metric : 'overview';
  // 按小时的只看今天和昨天（一天 24 行，多了截断时会丢掉最近的），同一时刻的最多比 8 天
  const cap = m === 'hourly' ? 2 : m === 'sofar' ? 8 : TOOL_MAX_DAYS;
  const n = Math.min(cap, Math.max(1, Math.round(Number(days)) || (m === 'hourly' || m === 'sofar' ? 2 : 7)));
  // 注册来源按哪几列合计：认不出的列丢掉，一列都没有就按来源
  let group = null;
  if (BY_DIMS[m]) {
    const keys = [...new Set(String(by || '').split(/[,，\s]+/).filter((k) => BY_DIMS[m].includes(k)))];
    group = keys.length ? keys.join(',') : 'source';
  }
  const out = await siteStats({ site: name, metric: m, days: n, by: group });
  const text = statsText(m === 'sources' ? withSourceRates(out) : out);
  // 库里记的是服务商的模型 id，有的站对外换了名字（档案的 models），给 Agent 一张对照，回答时用网站上的叫法
  const names = Object.entries(statsModelNames(name)).filter(([id]) => text.includes(id));
  return names.length ? `${text}\n这个站的模型在网站上的叫法（左边是库里的 id，查代码时用它）：${names.map(([id, label]) => `${id} = ${label}`).join('；')}` : text;
}

/** 测试用：清掉缓存 */
export function clearSiteCache() {
  cache.clear();
  missing.clear();
}
