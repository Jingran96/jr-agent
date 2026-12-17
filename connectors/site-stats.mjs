#!/usr/bin/env node
/**
 * 业务库的数字（Supabase 的 Postgres，只读）
 *
 * 用只读账号 stats_reader 调库里 stats 这个 schema 的统计函数（docs/supabase-stats-reader*.sql 建的）。
 * 这个账号读不到任何原表，默认只拿得到按天的汇总数字；下面这几项例外，装了对应的 SQL 才有：
 *   works   作品：提示词、图片视频地址，新版函数还带生成它的用户的名字、邮箱、头像
 *   orders  订单：付款成功的订单，带客户名字、邮箱、国家、账单链接
 *   people  新注册和下单没付：一人一行，带名字、邮箱
 * jr-agent 的数据页、作品页、订单页、用户页和对话里的 site_stats 工具都靠 src/sites.mjs 调这个脚本（单独一个进程，查完就退）。
 *
 * 配置：“接数据”页存的 data/connect/db.json（只有自己能读，0600），一个站一项：
 *   { "example.com": { "domain": "example.com", "host": "aws-0-us-east-1.pooler.supabase.com", "port": 5432,
 *                      "database": "postgres", "user": "stats_reader.<项目 ref>", "password": "…",
 *                      "template": "shipany" | "mksaas", "schema": "stats_example"（shipany 才有）, "sslmode": "require"（可以不写） } }
 *   连接一定加密。传了 data/connect/db-ca.pem（Supabase 的根证书）就再核对证书和主机名（verify-full），
 *   没传就只加密不核对（require，和 psql、Supabase 文档里的默认一样）：Supabase 的证书是它自己的根证书签的，系统不认。
 *
 * 用法（输出和原来的 ~/.config/supabase/site-stats.mjs 一样，src/sites.mjs 认得）：
 *   node connectors/site-stats.mjs --list
 *   node connectors/site-stats.mjs --site example.com [--days 28]
 *        [--metric overview|signups|usage|success|health|credits|payments|hourly|sofar|fails|sources] [--json] [--csv out.csv]
 *   --day 2026-11-26：usage、credits、payments 只要窗口里的这一天（UTC）。--days 要盖得住这一天（今天是 1，昨天是 2……）
 *   --metric works [--days 90] [--limit 60] [--before '<created_at>|<id>'] [--kind image|video|model] [--model 模型]
 *        [--status success|failed|running|all] [--user 邮箱 [--from … --to …]] [--json]
 *   --metric work_models --days 3 --from 2026-11-24T16:00:00.000Z --to 2026-11-25T16:00:00.000Z [--json]
 *        一段时间（最多 8 天）里各模型、各用户成功的作品数（同一个任务的几张图算一个）
 *   --metric sources [--days 30] [--by source,landing_page] [--json]   注册来源
 *   --metric orders [--days 30] [--limit 500] [--json]                   付款成功的订单（mksaas 模板的库里没有金额，没有这项）
 *   --metric people [--days 7] [--limit 2000] [--json]                   新注册的人、按小时的几步人数、下单没付的单
 *   天都是 UTC 的天，--days 7 是今天和前面 6 天。
 *
 * 环境变量：
 *   JOT_DB_CONFIG  配置文件（默认 data/connect/db.json，跟着 JOT_DATA 走）
 *   JOT_DB_CA      多信任的根证书（默认 data/connect/db-ca.pem）
 *   JOT_PG_SSL     所有站都用这个加密方式（disable|allow|prefer|require|verify-ca|verify-full），测试用
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { KEYS } from '../src/connect-files.mjs';
import { connect, isLocalHost, SSL_MODES } from './pg.mjs';

export const METRICS = ['overview', 'signups', 'usage', 'success', 'health', 'credits', 'payments', 'hourly', 'sofar', 'works', 'work_models', 'fails', 'sources', 'orders', 'people'];
export const TEMPLATES = ['mksaas', 'shipany'];
export const SCHEMA_RE = /^[a-z_][a-z0-9_]{0,62}$/;

/** 写给人看的错：脚本把它打到 stderr，退出码 1 */
export class StatsError extends Error {}
const fail = (message) => {
  throw new StatsError(message);
};

/**
 * 一个指标一条查询，$1 是天数。只调 stats.* 的函数，函数都带天数，好用 created_at 上的索引，不扫整张表。
 * 几个站共用一个 Supabase 项目时函数在这个站自己的 schema 里（配置的 schema），跑之前把 stats. 换掉
 */
const DAYS = `select generate_series(current_date - ($1::int - 1), current_date, interval '1 day')::date as day`;

export const QUERIES = {
  overview: `
    with days as (${DAYS}),
    gen as (
      select day, sum(tasks)::int as tasks from stats.daily_generations($1::int) group by 1
    ),
    cr as (
      select day, coalesce(-sum(credits) filter (where type = 'USAGE'), 0)::int as credits_used
      from stats.daily_credits($1::int) group by 1
    ),
    pay as (
      select day, sum(payments)::int as paid_payments from stats.daily_payments($1::int) where paid group by 1
    )
    select to_char(d.day, 'YYYY-MM-DD')       as day,
           coalesce(s.signups, 0)             as signups,
           coalesce(a.active_users, 0)        as active_users,
           coalesce(g.tasks, 0)               as generations,
           coalesce(u.usage_count, 0)         as usage_count,
           coalesce(u.refund_count, 0)        as refund_count,
           coalesce(c.credits_used, 0)        as credits_used,
           coalesce(p.paid_payments, 0)       as paid_payments
    from days d
    left join stats.daily_signups($1::int) s      on s.day = d.day
    left join stats.daily_active_users($1::int) a on a.day = d.day
    left join gen g                               on g.day = d.day
    left join cr c                                on c.day = d.day
    left join stats.daily_success($1::int) u      on u.day = d.day
    left join pay p                               on p.day = d.day
    order by d.day`,

  // 某天的累计用户 = 现在的总数 - 这天以后注册的
  signups: `
    with days as (${DAYS}),
    s as (
      select d.day, coalesce(x.signups, 0) as signups
      from days d left join stats.daily_signups($1::int) x on x.day = d.day
    )
    select to_char(day, 'YYYY-MM-DD') as day,
           signups,
           ((select stats.total_users())
             - coalesce(sum(signups) over (order by day desc rows between unbounded preceding and 1 preceding), 0))::int as total_users
    from s
    order by day`,

  usage: `
    select kind, model,
           sum(tasks)::int   as tasks,
           sum(outputs)::int as outputs,
           count(*)::int     as days_active,
           sum(excluded_tasks)::int as excluded_tasks
    from stats.daily_generations($1::int)
    group by 1, 2
    order by tasks desc`,

  success: `
    with days as (${DAYS})
    select to_char(d.day, 'YYYY-MM-DD')           as day,
           coalesce(u.usage_count, 0)             as usage_count,
           coalesce(u.refund_count, 0)            as refund_count,
           coalesce(u.excluded_usage_count, 0)    as excluded_usage_count,
           coalesce(u.excluded_refund_count, 0)   as excluded_refund_count
    from days d
    left join stats.daily_success($1::int) u on u.day = d.day
    order by d.day`,

  // 按模型的任务结果（完成 / 失败 / 没结束），来自任务表
  health: `
    select to_char(day, 'YYYY-MM-DD') as day, model, completed, failed, pending, excluded, excluded_completed, excluded_failed
    from stats.daily_model_status($1::int)
    order by day, completed + failed desc, model`,

  credits: `
    select type,
           sum(tx_count)::int as tx_count,
           sum(credits)::int  as credits
    from stats.daily_credits($1::int)
    group by 1
    order by tx_count desc`,

  payments: `
    select type, status, paid,
           sum(payments)::int as payments
    from stats.daily_payments($1::int)
    group by 1, 2, 3
    order by payments desc`,

  // 和 overview 一样的几列，按小时（UTC）分；最后一行是现在这个小时，还没过完。最多 31 天
  hourly: `
    select to_char(bucket, 'YYYY-MM-DD"T"HH24":00"') as hour,
           signups, active_users, generations, usage_count, refund_count, credits_used, paid_payments
    from stats.overview_by($1::int, true)
    order by bucket`,

  // 每天只算到现在这个时刻（UTC），最后一行是今天到现在，前一行是昨天到同一时刻
  sofar: `
    select to_char(bucket, 'YYYY-MM-DD') as day,
           signups, active_users, generations, usage_count, refund_count, credits_used, paid_payments,
           to_char(now() at time zone 'utc', 'HH24:MI') as until_time
    from stats.overview_by($1::int, false)
    order by bucket`,

  // 注册来源：按 utm 来源、落地页、引荐站、国家分组的注册、生成过、付费人数、付费单数和金额（分）
  sources: `
    select source, landing_page, referrer, country, signups, generators, payers, paid_orders, revenue_cents
    from stats.signup_sources($1::int)
    order by signups desc, revenue_cents desc
    limit 2000`,

  // 订单页：最近付款成功的订单，一单一行（shipany 模板，库里要先装 recent_orders）
  orders: `
    select o.order_no, to_char(o.paid_at, 'YYYY-MM-DD"T"HH24:MI:SS') as paid_at,
           o.amount, o.currency, o.paid_amount, o.paid_currency,
           o.product, o.plan, o.pay_type, o.pay_interval, o.provider, o.credits, o.first_paid,
           o.customer_name, o.customer_email, o.country, o.invoice_url,
           o.order_seq, o.user_orders, o.user_paid_cents, to_char(o.signup_at, 'YYYY-MM-DD"T"HH24:MI:SS') as signup_at, o.tasks_before,
           o.src_source, o.src_medium, o.src_campaign, o.src_landing, o.src_referrer,
           to_char(o.src_first_visit, 'YYYY-MM-DD"T"HH24:MI:SS') as src_first_visit
    from stats.recent_orders($1::int, $2::int) o
    order by o.paid_at desc, o.order_no desc`,

  // 订单页的「新注册」「下单没付」：people 一次连接跑这三个（docs/supabase-people-shipany.sql）
  people: `
    select to_char(s.signup_at, 'YYYY-MM-DD"T"HH24:MI:SS') as signup_at, s.name, s.email, s.email_verified, s.locale,
           s.tasks, s.credits_left, s.orders_all, s.orders_paid, s.paid_cents, s.paid_currency,
           to_char(s.last_order_at, 'YYYY-MM-DD"T"HH24:MI:SS') as last_order_at, s.last_order_status, s.last_order_amount, s.last_order_currency, s.last_order_product,
           s.src_source, s.src_medium, s.src_campaign, s.src_landing, s.src_referrer,
           to_char(s.src_first_visit, 'YYYY-MM-DD"T"HH24:MI:SS') as src_first_visit
    from stats.recent_signups($1::int, $2::int) s
    order by s.signup_at desc`,

  people_stages: `
    select to_char(g.hour, 'YYYY-MM-DD"T"HH24:MI:SS') as hour, g.signups, g.used, g.ordered, g.paid
    from stats.signup_stages($1::int) g
    order by g.hour`,

  people_checkouts: `
    select c.order_no, to_char(c.created_at, 'YYYY-MM-DD"T"HH24:MI:SS') as created_at, c.status,
           c.amount, c.currency, c.product, c.plan, c.pay_type, c.pay_interval, c.provider,
           c.customer_name, c.customer_email, to_char(c.signup_at, 'YYYY-MM-DD"T"HH24:MI:SS') as signup_at, c.tasks_before, c.credits_left, c.user_paid,
           to_char(c.later_paid_at, 'YYYY-MM-DD"T"HH24:MI:SS') as later_paid_at, c.later_order_no, c.later_amount, c.later_currency, c.later_product,
           c.src_source, c.src_medium, c.src_campaign, c.src_landing, c.src_referrer,
           to_char(c.src_first_visit, 'YYYY-MM-DD"T"HH24:MI:SS') as src_first_visit
    from stats.recent_checkouts($1::int, $2::int) c
    order by c.created_at desc, c.order_no desc`,

  // 数据页的失败原因：最近 days 天失败（shipany 连取消的）的任务，按（原因, 模型, 状态）数个数。
  // 原因是库里挑出来的一句话（地址只留域名、id 换成 …），没有提示词和用户
  fails: `
    select reason, model, status, tasks, excluded, to_char(last_at, 'YYYY-MM-DD"T"HH24:MI:SS') as last_at
    from stats.fail_reasons($1::int)
    order by tasks + excluded desc, last_at desc
    limit 400`,

  // 作品页：最近成功的生成结果。created_at 带到微秒写成文字，翻页时原样传回来；
  // 翻页位置按文字传（$3::text::timestamp），不经过 JS 的 Date，不会按本机时区挪、也不丢微秒。
  // 新版函数多出来的列（用户名字、邮箱、头像、服务商、积分、场景）打包在 extra 里；旧版函数没有，extra 是 {}
  works: `
    select w.id, w.task_id, to_char(w.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') as created_at,
           w.kind, w.model, w.prompt, w.url, w.aspect_ratio, w.info, w.result, w.options,
           to_jsonb(w) - array['id', 'task_id', 'created_at', 'kind', 'model', 'prompt', 'url', 'aspect_ratio', 'info', 'result', 'options'] as extra
    from stats.recent_works($1::int, $2::int, $3::text::timestamp, $4::text, $5::text, $6::text) w
    order by w.created_at desc, w.id desc`,

  // 作品页的“热门模型”“热门用户”：和 works 同一个函数，一页 200 行，只要数数用的几列
  work_models: `
    select w.id, w.task_id, to_char(w.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') as created_at, w.kind, w.model,
           j.v->>'user_email' as user_email, j.v->>'user_name' as user_name, j.v->>'user_image' as user_image
    from stats.recent_works($1::int, 200, $2::text::timestamp, $3::text, null::text, null::text) w
    cross join lateral (select to_jsonb(w) as v) j
    order by w.created_at desc, w.id desc`,

  // works --user：一页 200 行里只传回这个用户的（邮箱不分大小写），外加这一页最老的那行（tail，接着翻用）
  works_user: `
    select * from (
      select w.id, w.task_id, to_char(w.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') as created_at,
             w.kind, w.model, w.prompt, w.url, w.aspect_ratio, w.info, w.result, w.options,
             j.v - array['id', 'task_id', 'created_at', 'kind', 'model', 'prompt', 'url', 'aspect_ratio', 'info', 'result', 'options'] as extra,
             coalesce(lower(j.v->>'user_email') = $6::text, false) as hit,
             row_number() over (order by w.created_at desc, w.id desc) = count(*) over () as tail,
             count(*) over () as size
      from stats.recent_works($1::int, 200, $2::text::timestamp, $3::text, $4::text, $5::text) w
      cross join lateral (select to_jsonb(w) as v) j
    ) p
    where p.hit or p.tail
    order by p.created_at desc, p.id desc`,
};

/** 把查询里的 stats. 换成这个站的 schema */
export const inSchema = (q, schema = 'stats') => (schema === 'stats' ? q : q.replace(/\bstats\./g, `${schema}.`));

/**
 * 翻页是一页一页等，所以把时间等分成几段同时翻：最多 SCAN_CONNECTIONS 段（也是连接数，免得占满库的连接池），
 * 每段至少 6 小时。一段最多翻 CHUNK_PAGES 页
 */
export const SCAN_CONNECTIONS = 4;
const CHUNK_MIN_MS = 6 * 3600e3;
const CHUNK_PAGES = 60;
const iso19 = (ms) => new Date(ms).toISOString().slice(0, 19);

/** [from, start) 从后往前等分成几段：[[段开头, 段结尾], …]，最新的在前。时间是不带时区的 UTC 文字 */
export function splitSpan(from, start) {
  const a = Date.parse(`${from.slice(0, 19)}Z`);
  const b = Date.parse(`${start.slice(0, 23)}Z`);
  if (!(b > a)) return [];
  const n = Math.max(1, Math.min(SCAN_CONNECTIONS, Math.ceil((b - a) / CHUNK_MIN_MS)));
  const cut = (i) => (i === 0 ? b : i === n ? a : b - Math.round(((b - a) * i) / n));
  return Array.from({ length: n }, (_, i) => [iso19(cut(i + 1)), iso19(cut(i))]);
}

/** 按顺序把 jobs 交给 n 个人同时做；stop() 返回 true 时不再开新的 */
async function inPool(n, jobs, work, stop = () => false) {
  const res = new Array(jobs.length);
  let i = 0;
  const run = async () => {
    while (i < jobs.length && !stop(res)) {
      const k = i++;
      res[k] = await work(jobs[k]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, run));
  return res;
}

/** 一段里某个用户的作品：从 start 往前翻，翻过段开头、翻到底、凑够 limit 个或翻满 CHUNK_PAGES 页就停 */
async function scanPart(query, s, part, limit) {
  const out = [];
  let cur = part.start;
  for (let pages = 1; ; pages++) {
    const rows = await query([s.days, cur[0], cur[1], s.kind, s.model, s.email, ...(s.status === undefined ? [] : [s.status])]);
    let done = !rows.length || Number(rows[0].size) < 200;
    let tail = null;
    for (const r of rows) {
      if (r.tail) tail = r;
      if (part.from && r.created_at < part.from) {
        done = true;
        continue;
      }
      if (part.to && r.created_at >= part.to) continue;
      if (r.hit) {
        const { hit, tail: _t, size, ...row } = r;
        out.push(row);
      }
    }
    if (done || !tail) return { rows: out, done: true, pages };
    cur = [tail.created_at, String(tail.id)];
    if (out.length >= limit || pages >= CHUNK_PAGES) return { rows: out, done: false, next: cur, pages };
  }
}

/**
 * 只要某个用户的作品：从 before（没给就从 to，再没给就从最新）往前翻，库里只传回他的行和每页最老的一行。
 * 给了 from 时等分成几段同时翻，按时间顺序接起来；next 是下次接着翻的位置。query(params) 跑一页（works_user）
 */
export async function scanUserWorks(query, { days, email, from = null, to = null, before = null, kind = null, model = null, limit = 60, status }) {
  const s = { days, email, kind, model, status };
  const start = before || (to ? [to, '~'] : [null, null]);
  if (!from || !start[0]) {
    const r = await scanPart(query, s, { start, from, to }, limit);
    return { rows: r.rows, next: r.done ? null : r.next.join('|'), pages: r.pages };
  }
  const parts = splitSpan(from, start[0]).map(([f, t], i) => ({ start: i ? [t, '~'] : start, from: f, to: i ? t : to }));
  // 前面（更新的）几段都翻完了、已经够数，后面的就不用开了
  const enough = (res) => {
    let n = 0;
    for (const r of res) {
      if (!r) return false;
      n += r.rows.length;
      if (!r.done || n >= limit) return true;
    }
    return false;
  };
  const res = await inPool(SCAN_CONNECTIONS, parts, (part) => scanPart(query, s, part, limit), enough);
  const out = [];
  let pages = 0;
  for (let k = 0; k < parts.length; k++) {
    const r = res[k];
    if (!r) return { rows: out, next: parts[k].start.join('|'), pages };
    pages += r.pages;
    out.push(...r.rows);
    if (!r.done) return { rows: out, next: r.next.join('|'), pages };
    if (out.length >= limit) return { rows: out, next: parts[k + 1] ? parts[k + 1].start.join('|') : null, pages };
  }
  return { rows: out, next: null, pages };
}

/**
 * 一段时间里各模型成功的作品数：等分成几段同时翻，每段从段结尾往前一页页翻，翻过段开头就停。
 * 同一个任务的几张图算一个作品。同时按用户数：users 是 [{ email, name, image, tasks, by: [[类型, 模型, 个数]] }]，
 * unknown 是没有用户的作品，也按 [类型, 模型, 个数] 给
 */
export async function countWorkModels(query, { days, from, to }) {
  const seen = new Map(); // 任务 → [类型, 模型, 邮箱, 名字, 头像]
  const countPart = async ([a, b]) => {
    let before = [b, '~'];
    for (let pages = 1; ; pages++) {
      const rows = await query([days, ...before]);
      let done = rows.length < 200;
      for (const r of rows) {
        if (r.created_at < a) {
          done = true;
          break;
        }
        if (r.created_at >= b) continue;
        const key = String(r.task_id || r.id);
        if (!seen.has(key)) seen.set(key, [r.kind, r.model ?? '(未知)', r.user_email ? String(r.user_email).toLowerCase() : null, r.user_name || null, r.user_image || null]);
      }
      if (done) return { pages, partial: false };
      if (pages >= CHUNK_PAGES) return { pages, partial: true };
      const last = rows.at(-1);
      before = [last.created_at, String(last.id)];
    }
  };
  const done = await inPool(SCAN_CONNECTIONS, splitSpan(from, to), countPart);
  const pages = done.reduce((n, r) => n + r.pages, 0);
  const partial = done.some((r) => r.partial);
  const counts = new Map();
  const people = new Map();
  const unknown = new Map();
  const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  for (const [kind, model, email, name, image] of seen.values()) {
    const k = JSON.stringify([kind, model]);
    bump(counts, k);
    if (!email) {
      bump(unknown, k);
      continue;
    }
    if (!people.has(email)) people.set(email, { name, image, tasks: 0, by: new Map() });
    const u = people.get(email);
    u.name ||= name;
    u.image ||= image;
    u.tasks++;
    bump(u.by, k);
  }
  const triples = (m) => [...m].map(([k, n]) => [...JSON.parse(k), n]).sort((a, b) => b[2] - a[2]);
  const rows = [...counts].map(([k, tasks]) => {
    const [kind, model] = JSON.parse(k);
    return { kind, model, tasks };
  }).sort((a, b) => b.tasks - a.tasks || String(a.model).localeCompare(String(b.model)));
  const users = [...people].map(([email, u]) => ({ email, name: u.name, image: u.image, tasks: u.tasks, by: triples(u.by) }))
    .sort((a, b) => b.tasks - a.tasks || a.email.localeCompare(b.email));
  return { rows, users, unknown: triples(unknown), pages, partial };
}

const HEADERS = {
  day: '日期',
  hour: '小时（UTC）',
  until_time: '截至（UTC）',
  signups: '注册',
  total_users: '累计用户',
  active_users: '活跃用户',
  generations: '成功生成',
  usage_count: '消耗笔数',
  refund_count: '退款笔数',
  excluded_usage_count: '另：排除的消耗',
  excluded_refund_count: '另：排除的退款',
  credits_used: '消耗积分',
  paid_payments: '已付订单',
  success_rate: '估算成功率',
  completed: '完成',
  failed: '失败',
  pending: '未结束',
  excluded: '另：排除的任务',
  excluded_completed: '排除的完成',
  excluded_failed: '排除的失败',
  excluded_tasks: '其中排除用户的',
  fail_rate: '失败率',
  kind: '类型',
  model: '模型',
  tasks: '任务数',
  outputs: '产出数',
  days_active: '有量的天数',
  type: '类型',
  tx_count: '笔数',
  credits: '积分',
  status: '状态',
  paid: '已付',
  payments: '订单数',
  source: '来源',
  landing_page: '落地页',
  referrer: '引荐站',
  country: '国家',
  generators: '生成过',
  payers: '付费人数',
  paid_orders: '付费单数',
  revenue_cents: '金额（分）',
};

// --by：把 sources 的行按这几列再合计，数字列相加
const ROLLUP = {
  sources: { dims: ['source', 'landing_page', 'referrer', 'country'], sort: 'signups' },
};
export function rollup(metric, rows, by) {
  const spec = ROLLUP[metric];
  if (!spec || !by) return rows;
  const keys = String(by).split(',').map((k) => k.trim()).filter(Boolean);
  const groups = new Map();
  for (const row of rows) {
    const id = JSON.stringify(keys.map((k) => row[k]));
    let g = groups.get(id);
    if (!g) {
      g = Object.fromEntries(keys.map((k) => [k, row[k]]));
      for (const [k, v] of Object.entries(row)) if (!spec.dims.includes(k) && typeof v === 'number') g[k] = 0;
      groups.set(id, g);
    }
    for (const [k, v] of Object.entries(row)) if (!spec.dims.includes(k) && typeof v === 'number') g[k] += v;
  }
  return [...groups.values()].sort((a, b) => b[spec.sort] - a[spec.sort]);
}

export function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const [key, inline] = arg.slice(2).split('=');
    opts[key] = inline ?? (argv[i + 1] === undefined || argv[i + 1].startsWith('--') ? 'true' : argv[++i]);
  }
  return {
    site: opts.site,
    days: Number(opts.days ?? 28),
    metric: opts.metric ?? 'overview',
    json: 'json' in opts,
    csv: opts.csv,
    list: 'list' in opts,
    help: 'help' in opts,
    limit: Number(opts.limit ?? 60),
    before: opts.before,
    kind: opts.kind,
    model: opts.model,
    from: opts.from,
    to: opts.to,
    user: opts.user,
    status: opts.status,
    day: opts.day,
    by: opts.by,
  };
}

/** 估算成功率：1 - 退款 / 消耗，没有消耗是 null */
export function successRate(usageCount, refundCount) {
  if (!usageCount) return null;
  return Math.max(0, Math.min(1, 1 - refundCount / usageCount));
}

/** 带 usage_count 和 refund_count 的行加上 success_rate；带 completed 和 failed 的加上 fail_rate */
export function withSuccessRate(rows) {
  return rows.map((row) =>
    'usage_count' in row && 'refund_count' in row
      ? { ...row, success_rate: successRate(row.usage_count, row.refund_count) }
      : 'completed' in row && 'failed' in row
        ? { ...row, fail_rate: failRate(row.completed, row.failed) }
        : row
  );
}

/** 结束了的任务里失败的比例，没有结束的是 null */
export function failRate(completed, failed) {
  const done = Number(completed) + Number(failed);
  return done ? Number(failed) / done : null;
}

/** 按天的行合计成一行 */
export function summarize(rows) {
  if (!rows.length || !('day' in rows[0])) return null;
  const total = { day: '合计' };
  for (const key of Object.keys(rows[0])) {
    if (key === 'day' || key === 'success_rate' || key === 'fail_rate') continue;
    if (key === 'model') { total[key] = '（全部）'; continue; }
    // 每天去重的人数加不成一段时间去重的人数
    if (key === 'active_users') total[key] = null;
    else if (key === 'total_users') total[key] = rows.at(-1)[key];
    else total[key] = rows.reduce((sum, row) => sum + Number(row[key] ?? 0), 0);
  }
  if ('usage_count' in total) total.success_rate = successRate(total.usage_count, total.refund_count);
  if ('completed' in total) total.fail_rate = failRate(total.completed, total.failed);
  return total;
}

function cell(key, value) {
  if (value === null || value === undefined) return '-';
  if (key === 'success_rate' || key === 'fail_rate') return `${(value * 100).toFixed(1)}%`;
  if (typeof value === 'boolean') return value ? '是' : '否';
  return String(value);
}

// 终端里中文占两格
function width(text) {
  let w = 0;
  for (const ch of text) w += ch.codePointAt(0) > 0x2e7f ? 2 : 1;
  return w;
}

// shipany 模板：成功率按任务的最终状态算，usage_count / refund_count 是任务数 / 失败数
export const TASK_HEADERS = { ...HEADERS, usage_count: '任务数', refund_count: '失败数', excluded_usage_count: '另：排除的任务', excluded_refund_count: '另：排除的失败', success_rate: '成功率' };

export function formatTable(rows, headers = HEADERS) {
  if (!rows.length) return '（没有数据）';
  const keys = Object.keys(rows[0]);
  const table = [keys.map((k) => headers[k] ?? k), ...rows.map((row) => keys.map((k) => cell(k, row[k])))];
  const widths = keys.map((_, i) => Math.max(...table.map((line) => width(line[i]))));
  return table
    .map((line) => line.map((text, i) => text + ' '.repeat(widths[i] - width(text))).join('  ').trimEnd())
    .join('\n');
}

export function toCsv(rows) {
  if (!rows.length) return '';
  const keys = Object.keys(rows[0]);
  const escape = (value) => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return [keys.join(','), ...rows.map((row) => keys.map((k) => escape(row[k])).join(','))].join('\n') + '\n';
}

// ---------- 配置和连接 ----------

export const configFile = () => process.env.JOT_DB_CONFIG || KEYS.db;
export const caFile = () => process.env.JOT_DB_CA || KEYS.dbCa;

/** 读配置：{ file, sites }。没有就说去“接数据”页接 */
export function loadSites(file = configFile()) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    fail('还没接业务库：到“接数据”页的业务库那一步填上连接串');
  }
  try {
    if (statSync(file).mode & 0o077) console.error(`提醒：${file} 别人也能读，建议 chmod 600`);
  } catch {}
  let sites;
  try {
    sites = JSON.parse(raw);
  } catch {
    fail('业务库的配置文件不是合法的 JSON');
  }
  if (!sites || typeof sites !== 'object' || Array.isArray(sites)) fail('业务库的配置文件格式不对');
  return { file, sites };
}

/** 这个站的统计函数在哪个 schema（默认 stats） */
export function schemaOf(site, name = '') {
  const schema = site.schema ?? 'stats';
  if (!SCHEMA_RE.test(schema)) fail(`"${name}" 的 schema 只能是小写字母、数字和下划线`);
  return schema;
}

/** 用哪种加密：JOT_PG_SSL（测试）> 配置里的 sslmode > 传了根证书就 verify-full，没传 require */
export function sslOf(site) {
  const ssl = process.env.JOT_PG_SSL || site.sslmode || (readCa() ? 'verify-full' : 'require');
  if (!SSL_MODES.includes(ssl)) fail(`sslmode 只能是：${SSL_MODES.join('、')}`);
  if (['disable', 'allow', 'prefer'].includes(ssl) && !process.env.JOT_PG_SSL && !isLocalHost(site.host)) fail('连外面的库要加密：把 sslmode 改成 require 或去掉');
  return ssl;
}

function readCa() {
  const file = caFile();
  try {
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

/** 连上一个站的库。max > 1 时是个小连接池：同时最多 max 个连接 */
export function openDb(site, { max = 1, connectTimeout = 10_000, queryTimeout = 30_000 } = {}) {
  const opts = {
    host: site.host,
    port: site.port ?? 6543,
    database: site.database ?? 'postgres',
    user: site.user,
    password: site.password,
    ssl: sslOf(site),
    ca: readCa(),
    connectTimeout,
    queryTimeout,
  };
  const idle = [];
  const all = [];
  const waiting = [];
  let count = 0;
  const acquire = async () => {
    while (idle.length) {
      const c = idle.pop();
      if (!c.closed) return c;
      count--;
    }
    if (count < max) {
      count++;
      try {
        const c = await connect(opts);
        all.push(c);
        return c;
      } catch (e) {
        count--;
        throw e;
      }
    }
    return new Promise((resolve) => waiting.push(resolve));
  };
  const release = (c) => {
    if (c.closed) {
      count--;
      const w = waiting.shift();
      if (w) acquire().then(w, () => w(Promise.reject(new Error('数据库连接断了'))));
      return;
    }
    const w = waiting.shift();
    if (w) w(c);
    else idle.push(c);
  };
  return {
    async query(text, params = []) {
      const c = await acquire();
      try {
        return await c.query(text, params);
      } finally {
        release(c);
      }
    },
    async end() {
      await Promise.all(all.map((c) => c.end().catch(() => {})));
    },
  };
}

// 连不上（网络抖、连接池冷启动）就换个连接再试一次；查询本身出错不重试
const NET = new Set(['CONNECT_TIMEOUT', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EPIPE', 'CONNECTION_CLOSED', 'CONNECTION_ENDED']);
const CERT = new Set(['SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_UNTRUSTED', 'CERT_SIGNATURE_FAILURE']);

/** 连接、登录这一层的错，说成人话（查询本身的错见 explainQuery）；不认识的是空 */
export function explainConnect(error) {
  const code = error?.code;
  const msg = String(error?.message || '');
  if (code === '28P01') return "密码不对，或者用户名写错了（Supabase 连接池要写成 stats_reader.<项目 ref>）。忘了密码可以在 SQL Editor 执行 alter role stats_reader password '新密码'; 再回来重填。";
  if (code === '28000' && /role .* does not exist/i.test(msg)) return '库里还没有 stats_reader 这个账号：先在 SQL Editor 执行第一份 SQL（建账号和统计函数）。';
  if (code === '28000') return '这个账号不能登录：检查用户名，或者重新执行一次第一份 SQL。';
  if (/tenant or user not found/i.test(msg)) return '连接池找不到这个用户：用户名要写成 stats_reader.<项目 ref>，主机要用这个项目的 Session pooler 地址（在 Supabase 的 Connect 里复制）。';
  if (code === '3D000') return '库名不对，Supabase 的库名一般是 postgres。';
  if (code === '53300' || /max client connections|too many connections|remaining connection slots/i.test(msg)) return '库的连接数满了，过一会再试。';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '找不到这个主机：检查连接串里 @ 后面的地址。';
  if (code === 'ECONNREFUSED') return '主机拒绝连接：检查端口（Session pooler 是 5432）。';
  if (['CONNECT_TIMEOUT', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) return '连不上数据库，多半是网络不通。Supabase 的直连地址（db.<项目 ref>.supabase.co）只有 IPv6，要用 Session pooler 的地址。';
  if (code === 'SSL_REFUSED') return '这个库不支持加密连接。';
  if (CERT.has(code)) return '证书核对不过：传上来的证书和这个库的对不上。到 Supabase 的 Project Settings → Database → SSL Configuration 重新下载证书传上来；或者在“接数据”页把证书删掉（照样加密，只是不核对证书）。';
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') return '证书上的名字和主机对不上：检查主机地址，或者在连接串末尾加 ?sslmode=verify-ca。';
  if (code === 'CERT_HAS_EXPIRED') return '库的证书过期了。';
  if (code === 'AUTH') return '登录过程不对，检查用户名和密码。';
  if (code === 'QUERY_TIMEOUT' || code === '57014') return '查询超时。多半是 created_at 上还没建索引：执行 supabase-stats-indexes.sql 里的语句。';
  return '';
}

/** 查询出错时的提示：ctx = { metric, template, tasks（看失败的作品）, span（热门榜） } */
export function explainQuery(error, { metric, template, tasks, span } = {}) {
  const code = error?.code;
  const works = metric === 'works' || span;
  if (code === '42P01' && metric === 'health') return '这个站点的库里没有任务表，看不了按模型的失败率。';
  if (code === '42883' && metric === 'orders') return template === 'shipany' ? '库里还没有订单函数 recent_orders：到“接数据”页的业务库那一步，执行“订单”那份 SQL（只加函数，不动数据）。' : 'mksaas 模板的站库里没有订单金额，没有 recent_orders。';
  if (code === '42883' && metric === 'people') return template === 'shipany' ? '库里还没有新注册和下单没付的函数（recent_signups、signup_stages、recent_checkouts）：到“接数据”页的业务库那一步，执行“新注册和下单没付”那份 SQL（只加函数，不动数据）。' : 'mksaas 模板的站还没有新注册和下单没付的函数。';
  if (code === '42883' && metric === 'fails') return '库里还没有 fail_reasons（数据页的失败原因要用）：执行“失败原因”那份 SQL（supabase-fail-reasons*.sql）。';
  if (code === '42883' && tasks !== undefined) return '库里还没有 recent_tasks（看失败的、全部的任务要用）：执行一次最新的 supabase-works-shipany.sql。mksaas 模板的站还没有这个函数。';
  if (code === '42883' && works) return '库里还没有作品函数 recent_works：执行“作品”那份 SQL（mksaas 是 supabase-works.sql，shipany 是 supabase-works-shipany.sql）。';
  if (code === '42501' && works) return '这个账号没有调用 recent_works 的权限：重新执行一次作品那份 SQL。';
  if (['42883', '42P01', '42703'].includes(code) && metric === 'sources') return '库里还没有注册来源的函数：执行“注册来源”那份 SQL（supabase-jr-sources-shipany.sql）。';
  if (code === '42883' && (metric === 'hourly' || metric === 'sofar')) return '库里还没有按小时汇总的函数 overview_by：在 SQL Editor 执行一次最新的统计 SQL（只加函数，不动数据）。';
  if (['42883', '42P01', '3F000'].includes(code)) return '库里没有 stats 汇总函数（或者还是旧版），在 Supabase 的 SQL Editor 执行一次最新的统计 SQL（supabase-stats-reader*.sql）。';
  if (code === '42501') return '这个账号没有调用 stats 函数的权限，重新执行一次统计 SQL（supabase-stats-reader*.sql）。';
  return explainConnect(error);
}

/** 连一次、跑 fn(db)，网络错再换个连接试一次 */
async function withDb(site, opts, fn) {
  for (let attempt = 1; ; attempt++) {
    const db = openDb(site, opts);
    try {
      return await fn(db);
    } catch (error) {
      if (attempt > 1 || !NET.has(error.code)) throw error;
    } finally {
      await db.end();
    }
    await new Promise((r) => setTimeout(r, 800));
  }
}

/** 这几份 SQL 各建了哪些函数：试一下时看库里装了哪几份 */
export const PARTS = {
  stats: ['daily_signups', 'daily_active_users', 'daily_generations', 'daily_credits', 'daily_payments', 'daily_success', 'daily_model_status', 'total_users', 'overview_by'],
  sources: ['signup_sources'],
  orders: ['recent_orders'],
  people: ['recent_signups', 'signup_stages', 'recent_checkouts'],
  works: ['recent_works'],
  fails: ['fail_reasons'],
};

/**
 * “接数据”页的试一下：用这个站的账号连上，看装了哪几份 SQL，再取今天和昨天的数（UTC）。
 * 返回 { parts: { stats: true, orders: false, … }, yesterday, today }；连不上、没装统计函数就抛错（explainQuery 能说清的带 hint）
 */
export async function checkSite(site, { connectTimeout = 10_000, queryTimeout = 20_000 } = {}) {
  const schema = schemaOf(site);
  return withDb(site, { connectTimeout, queryTimeout }, async (db) => {
    const have = await db.query(
      `select p.proname as name, bool_or(has_function_privilege(p.oid, 'execute')) as ok
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = $1 group by 1`,
      [schema],
    );
    const can = new Set(have.filter((r) => r.ok).map((r) => r.name));
    const parts = Object.fromEntries(Object.entries(PARTS).map(([k, fns]) => [k, fns.every((f) => can.has(f))]));
    const rows = await db.query(inSchema(QUERIES.overview, schema), [2]);
    const pick = (r) => (r ? { day: r.day, signups: r.signups, paid_payments: r.paid_payments, generations: r.generations } : null);
    return { schema, parts, yesterday: pick(rows[0]), today: pick(rows[1]) };
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || (!opts.list && !opts.site)) {
    console.log(
      '用法：\n' +
        '  site-stats.mjs --list\n' +
        '  site-stats.mjs --site <名字> [--days 28] [--metric ' + METRICS.join('|') + '] [--json] [--csv 文件]'
    );
    process.exitCode = opts.help ? 0 : 1;
    return;
  }

  const { sites } = loadSites();
  if (opts.list) {
    for (const [name, site] of Object.entries(sites)) console.log(`${name}\t${site?.host ?? ''}`);
    return;
  }

  const site = Object.hasOwn(sites, opts.site) ? sites[opts.site] : null;
  if (!site || typeof site !== 'object') fail(`业务库里没有 "${opts.site}"。现有：${Object.keys(sites).join('、') || '（空）'}`);
  if (!site.password || String(site.password).includes('在这里')) fail(`还没填 "${opts.site}" 的密码：到“接数据”页的业务库那一步重新填一次连接串。`);
  if (!METRICS.includes(opts.metric)) fail(`--metric 只能是：${METRICS.join('、')}`);
  if (opts.by !== undefined) {
    const spec = ROLLUP[opts.metric];
    if (!spec) fail('--by 只能配 --metric sources');
    const bad = String(opts.by).split(',').map((k) => k.trim()).filter((k) => !spec.dims.includes(k));
    if (bad.length || !String(opts.by).trim()) fail(`--by 只能是这几列（逗号分开）：${spec.dims.join(',')}`);
  }
  if (!Number.isInteger(opts.days) || opts.days < 1 || opts.days > 730) fail('--days 要在 1 到 730 之间');
  // --from、--to：UTC 的 ISO 时间（带 Z），最多 8 天。换成库里 created_at 那样不带时区的文字，直接比大小
  const isoRange = (from, to) => {
    const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
    if (!ISO.test(from || '') || !ISO.test(to || '')) fail('--from、--to 要写成 UTC 的 ISO 时间，比如 2026-11-24T16:00:00.000Z');
    const a = Date.parse(from);
    const b = Date.parse(to);
    if (!(b > a) || b - a > 8 * 864e5) fail('--from 到 --to 最多 8 天');
    return { from: new Date(a).toISOString().slice(0, 19), to: new Date(b).toISOString().slice(0, 19) };
  };
  // --day：按种类合计的几个指标只要窗口里的一天（UTC 日期），作为 $2 传，不拼进 SQL
  const DAY_METRICS = ['usage', 'credits', 'payments'];
  if (opts.day !== undefined) {
    if (!DAY_METRICS.includes(opts.metric)) fail(`--day 只能配 --metric ${DAY_METRICS.join('、')}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.day) || Number.isNaN(Date.parse(`${opts.day}T00:00:00Z`))) fail('--day 要写成 2026-11-26');
  }
  // works 多几个参数：一页几行、从哪一行往后翻、只看哪类、哪个模型、哪个用户。都是查询参数，不拼进 SQL
  let params = opts.day === undefined ? [opts.days] : [opts.days, opts.day];
  let scan = null;
  let tasks; // --status 不是 success 时：传给 recent_tasks 的 want_status（null 是全部）
  if (opts.metric === 'works') {
    if (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > 200) fail('--limit 要在 1 到 200 之间');
    let beforeAt = null;
    let beforeId = null;
    if (opts.before) {
      const cut = String(opts.before).indexOf('|');
      beforeAt = cut > 0 ? opts.before.slice(0, cut) : '';
      beforeId = cut > 0 ? opts.before.slice(cut + 1) : '';
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?$/.test(beforeAt) || !beforeId || beforeId.length > 200) fail('--before 要写成 <created_at>|<id>');
    }
    if (opts.kind && !/^[a-z0-9_-]{1,20}$/.test(opts.kind)) fail('--kind 只能是小写字母、数字');
    if (opts.model && String(opts.model).length > 200) fail('--model 太长');
    params = [opts.days, opts.limit, beforeAt, beforeId, opts.kind || null, opts.model || null];
    if (opts.status !== undefined && opts.status !== 'success') {
      if (!['failed', 'running', 'all'].includes(opts.status)) fail('--status 只能是 success、failed、running、all');
      tasks = opts.status === 'all' ? null : opts.status;
      params.push(tasks);
    }
    if (opts.user !== undefined) {
      if (!/^[^\s@-][^\s@]{0,199}@[^\s@]{1,200}$/.test(String(opts.user))) fail('--user 要写成邮箱');
      const range = opts.from || opts.to ? isoRange(opts.from, opts.to) : null;
      scan = { days: opts.days, email: String(opts.user).toLowerCase(), from: range?.from ?? null, to: range?.to ?? null, before: beforeAt ? [beforeAt, beforeId] : null, kind: opts.kind || null, model: opts.model || null, limit: opts.limit, ...(tasks === undefined ? {} : { status: tasks }) };
    }
  }
  if (opts.metric === 'orders') {
    if (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > 500) fail('--limit 要在 1 到 500 之间');
    params = [opts.days, opts.limit];
  }
  if (opts.metric === 'people') {
    if (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > 2000) fail('--limit 要在 1 到 2000 之间');
    if (!Number.isInteger(opts.days) || opts.days < 1 || opts.days > 92) fail('--days 要在 1 到 92 之间');
    params = [opts.days, opts.limit];
  }
  // work_models：起止是 UTC 的 ISO 时间（带 Z），最多 8 天
  let span = null;
  if (opts.metric === 'work_models') span = { days: opts.days, ...isoRange(opts.from, opts.to) };
  const schema = schemaOf(site, opts.site);
  let base = scan ? QUERIES.works_user : QUERIES[opts.metric];
  if (opts.day !== undefined) base = base.replace(/(from stats\.daily_\w+\(\$1::int\))/, '$1 where day = $2::date');
  // 两个作品查询的参数都是 $1–$6，recent_tasks 的 want_status 放在 $7
  if (tasks !== undefined) base = base.replace(/recent_works\(([^)]*)\)/, (_, a) => `recent_tasks(${a}, $7::text)`);
  const query = inSchema(base, schema);

  // 总时限：网络出了怪问题时也不一直挂着。热门榜、按用户翻要翻好几页，多给一些
  const limitSecs = span || scan ? 55 : 28;
  setTimeout(() => {
    console.error(`连接数据库超时（${limitSecs} 秒），多半是网络不通，稍后再试。`);
    process.exit(1);
  }, limitSecs * 1000).unref();

  let rows;
  let extra = {};
  try {
    await withDb(site, { max: span || scan ? SCAN_CONNECTIONS : 1, queryTimeout: limitSecs * 1000 }, async (db) => {
      const run = (p) => db.query(query, p);
      if (span) {
        const { rows: counted, ...meta } = await countWorkModels(run, span);
        rows = counted;
        extra = { from: opts.from, to: opts.to, ...meta };
      } else if (scan) {
        const { rows: found, ...meta } = await scanUserWorks(run, scan);
        rows = found;
        extra = meta;
      } else if (opts.metric === 'people') {
        // 注册的人、按小时的几步人数、没付成的单：同一个连接一个个查
        const signups = await run(params);
        const stages = await db.query(inSchema(QUERIES.people_stages, schema), [opts.days]);
        const checkouts = await db.query(inSchema(QUERIES.people_checkouts, schema), params);
        rows = [];
        extra = { signups: [...signups], stages: [...stages], checkouts: [...checkouts] };
      } else rows = rollup(opts.metric, withSuccessRate(await run(params)), opts.by);
    });
  } catch (error) {
    // 不带连接设置（里面有密码）：pg.mjs 的报错只有库和网络说的话
    const hint = explainQuery(error, { metric: opts.metric, template: site.template, tasks, span });
    fail(`查询失败（${error.code ?? error.name}）：${error.message}${hint ? `\n${hint}` : ''}`);
  }

  // 按小时的和“到同一时刻”的，加起来没有意义，不出合计；作品、订单是一行一个，也不出
  const total = ['hourly', 'sofar', 'works', 'work_models', 'fails', 'sources', 'orders', 'people'].includes(opts.metric) ? null : summarize(rows);
  // 成功率的口径：refunds = 按退款估算（mksaas），tasks = 按任务的最终状态（shipany）
  const basis = site.template === 'shipany' ? 'tasks' : 'refunds';
  if (opts.csv) {
    writeFileSync(opts.csv, toCsv(rows));
    console.error(`已写入 ${opts.csv}（${rows.length} 行）`);
  }
  if (opts.json) {
    console.log(JSON.stringify({ site: opts.site, metric: opts.metric, days: opts.days, timezone: 'UTC', basis, total, rows, ...extra }, null, 2));
    return;
  }
  if (span) {
    console.log(`${opts.site} · 各模型成功的作品数 · ${opts.from} 到 ${opts.to}（翻了 ${extra.pages} 页${extra.partial ? '，没数完' : ''}）\n`);
    console.log(formatTable(rows));
    // 用户只列名字和个数，不打邮箱
    console.log(`\n用户 ${extra.users.length} 人${extra.unknown.length ? `，另有 ${extra.unknown.reduce((a, r) => a + r[2], 0)} 个不知道是谁` : ''}；最多的 10 个：`);
    for (const u of extra.users.slice(0, 10)) console.log(`  ${u.tasks}\t${u.name || '（没有名字）'}`);
    return;
  }
  if (opts.metric === 'people') {
    // 文字输出只给数字，不打名字邮箱（要明细用 --json）
    const sum = (k) => extra.stages.reduce((a, r) => a + (r[k] || 0), 0);
    console.log(`${opts.site} · 最近 ${opts.days} 天（UTC）注册 ${sum('signups')} 人：生成过 ${sum('used')}、下过单 ${sum('ordered')}、付过 ${sum('paid')}`);
    const later = extra.checkouts.filter((c) => c.later_paid_at).length;
    console.log(`下了单没付成的 ${extra.checkouts.length} 单${later ? `（其中 ${later} 单后来付了）` : ''}；明细列了 ${extra.signups.length} 个注册的人`);
    return;
  }
  if (opts.metric === 'orders') {
    // 文字输出不打邮箱和账单链接，只列名字（要全的用 --json）
    const money = (c, cur) => (c == null ? '' : `${(c / 100).toFixed(2)} ${String(cur || '').toUpperCase()}`);
    console.log(`${opts.site} · 最近 ${opts.days} 天付款成功的订单（UTC）\n`);
    for (const o of rows) console.log(`${o.paid_at.slice(0, 16)}  ${money(o.amount, o.currency).padEnd(11)} ${o.first_paid ? '新客' : '老客'}  ${o.pay_type || ''}  ${o.country || '--'}  ${o.product || ''}  ${o.customer_name || ''}`);
    console.log(rows.length ? `\n共 ${rows.length} 单` : '（没有）');
    return;
  }
  if (opts.metric === 'works') {
    console.log(`${opts.site} · 最近的作品（UTC）\n`);
    for (const row of rows) console.log(`${row.created_at.slice(0, 16)}  ${row.kind}  ${row.model}  ${String(row.prompt ?? '').replace(/\s+/g, ' ').slice(0, 60)}`);
    if (!rows.length) console.log('（没有）');
    return;
  }
  console.log(`${opts.site} · ${opts.metric} · 最近 ${opts.days} 天（UTC）\n`);
  console.log(formatTable(total ? [...rows, total] : rows, basis === 'tasks' ? TASK_HEADERS : HEADERS));
  if (opts.metric === 'health') {
    console.log('\n失败率 = 失败 ÷（完成 + 失败），不含还没结束的和排除名单里的用户。只有走任务表的模型才有。');
  }
  if (basis === 'tasks' && rows.some((row) => 'success_rate' in row)) {
    console.log('\n成功率 = 1 − 失败数 ÷ 任务数，按每个任务的最终状态算（失败和取消算失败，含免费任务）。');
    console.log('任务数、失败数和成功率不含排除名单里的用户（stats_private.excluded_users）。');
  } else if (rows.some((row) => 'success_rate' in row)) {
    console.log('\n估算成功率 = 1 − 退款笔数 ÷ 消耗笔数。失败但没退款的任务算不进来，实际成功率可能更低。');
    console.log('消耗笔数、退款笔数和成功率不含排除名单里的用户（stats_private.excluded_users）。');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // 不用 process.exit：macOS 上管道是异步写的，一退出大段 JSON 会被截断。连接都关了进程自己会退
  main().catch((e) => {
    console.error(String(e instanceof StatsError ? e.message : `出错了：${e?.message || e}`).slice(0, 600));
    process.exitCode = 1;
  });
}
