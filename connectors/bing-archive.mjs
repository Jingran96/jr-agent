#!/usr/bin/env node
/**
 * Bing 搜索数据本地归档（只读）
 *
 * 按站点档案里在运营的站，把 Bing Webmaster Tools 的搜索数据存进本地 SQLite。
 * Bing 接口只给最近几个月，存在本地才有长期历史。jr-agent 的“搜索 → Bing”页读这个归档（src/bing.mjs）。
 *
 * - 密钥：“接数据”页填的 API Key（data/connect/bing-api-key），只读不输出，报错里也会抹掉
 * - 站点 = 档案里在运营的域名 ∩ Bing 里已验证的站。在 Bing 里加了新站并验证，下次自动带上
 * - 每次都把接口给的整段重拉一遍（接口没有日期参数），按天的按日期覆盖，按周的按那一周覆盖，接口不再给的老数据留着
 * - jr-agent 开着时每 6 小时跑一次，Bing 的数一天更新一次；同一时间只跑一个（数据库旁边的 .lock 文件）
 *
 * Bing 接口给的数（和 Bing 网页上不完全一样）：
 * - GetRankAndTrafficStats：整站每天的点击、展示（没有排名）。日期是 UTC 的日子
 * - GetQueryStats / GetPageStats：按关键词 / 网页，只按周给。接口里的日期是那一周后面的周五，
 *   实际是它前面 7 天（上周五到这周四），这里存成那一周的第一天（week 列）。正在过的这一周要等周五才有
 * - 设备、国家、搜索类型（Web / Chat）接口不给，只能去 Bing 网页上看
 *
 * 用法：
 *   node connectors/bing-archive.mjs                     拉全部
 *   node connectors/bing-archive.mjs --site example.com  只拉一个站
 *   node connectors/bing-archive.mjs --summary           看每个站存到哪天、多少行
 *   node connectors/bing-archive.mjs --check             只看 Bing 里有哪些验证过的站、和站点档案对不对得上（不写归档）
 *   加 --json：最后一行输出一个 JSON 小结，过程写到 stderr（jr-agent 自己调用时用）
 *   --key 文件  API Key（默认 JOT_BING_KEY，再默认 data/connect/bing-api-key）
 *   --db 文件   归档（默认 JOT_BING_DB，再默认 data/archive/bing.sqlite）
 *   站点档案：JOT_SITES，默认见 src/connect-files.mjs
 *
 * 表：
 *   site_daily  每天整站的点击、展示（site + date）
 *   weekly      每周按 query / page 分开的点击、展示、平均排名（site + dim + week + key）
 *   site_meta   每站：Bing 里的网址、上次拉的时间、报错
 *   runs        每次跑的记录和报错
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { KEYS, OWN } from '../src/connect-files.mjs';
import { registrySites } from '../src/registry.mjs';
import { cliOptions, openArchive, takeLock } from './lib.mjs';

// 测试时换成本机的假服务器
export const apiBase = () => (process.env.JOT_BING_API || 'https://ssl.bing.com/webmaster/api.svc/json').replace(/\/+$/, '');
export const keyFile = () => process.env.JOT_BING_KEY || KEYS.bing;
export const dbFile = () => process.env.JOT_BING_DB || OWN.bing;
export const KEY_RE = /^[A-Za-z0-9]{16,64}$/;

/** 写给人看的错 */
export class BingSyncError extends Error {}
const fail = (msg) => {
  throw new BingSyncError(msg);
};
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plain = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);

export function readKey(file = keyFile()) {
  let key;
  try {
    key = fs.readFileSync(file, 'utf8').trim();
  } catch {
    fail('还没接 Bing：到“接数据”页填上 Bing Webmaster 的 API Key');
  }
  if (!KEY_RE.test(key)) fail('存的 Bing API Key 格式不对，重新填一次');
  return key;
}

/** Bing 的报错 → 一句能照着办的话 */
export function explainBing(status, text) {
  const t = plain(text);
  if (/InvalidApiKey|ApiKey|NotAuthorized|Unauthorized/i.test(t) || status === 401) return `Bing 不认这个 API Key（${status}）：可能填错了，或者在 Bing 里重新生成过。去 Bing Webmaster → 设置 → API 访问 复制新的`;
  if (status === 429 || /ThrottleUser|quota/i.test(t)) return '查询太频繁，被 Bing 限流了，过一会再试';
  return `Bing 返回 ${status}${t ? `：${t}` : ''}`;
}

/** 一个只读的 Bing 客户端。报错里会抹掉密钥 */
export function createClient(key, { tries = 6 } = {}) {
  const scrub = (s) => String(s).split(key).join('[key]');
  async function api(method, params = {}) {
    const url = `${apiBase()}/${method}?${new URLSearchParams({ ...params, apikey: key })}`;
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetch(url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(60_000) });
      } catch (e) {
        // 网络层出错（断网、代理重置连接、超时）：等一会儿重试
        if (attempt < tries - 1) {
          await sleep(3000 * 2 ** attempt);
          continue;
        }
        fail(`连不上 Bing（${e.cause?.code || e.name || '网络出错'}），试了 ${tries} 次都失败`);
      }
      if (res.ok) {
        let body;
        try {
          body = await res.json();
        } catch {
          fail(`Bing ${method} 返回的不是 JSON`);
        }
        return Array.isArray(body?.d) ? body.d : [];
      }
      const text = scrub((await res.text()).slice(0, 300));
      if ((res.status === 429 || res.status >= 500) && attempt < Math.min(tries, 5) - 1) {
        await sleep(2000 * 2 ** attempt);
        continue;
      }
      fail(scrub(explainBing(res.status, text)));
    }
  }

  /** Bing 里加过的所有站：[{ url, verified }] */
  async function userSites() {
    return (await api('GetUserSites'))
      .filter((s) => typeof s?.Url === 'string')
      .map((s) => ({ url: s.Url.slice(0, 200), verified: Boolean(s.IsVerified) }));
  }

  return { api, userSites, scrub };
}

/** "/Date(1784073600000)/" 或带时区 "/Date(1784073600000-0700)/" → 那一天 YYYY-MM-DD */
export function dayOf(s) {
  const m = /\/Date\((-?\d+)([+-]\d{4})?\)\//.exec(String(s));
  if (!m) return null;
  let ms = Number(m[1]);
  if (m[2]) {
    const sign = m[2][0] === '-' ? -1 : 1;
    ms += sign * (Number(m[2].slice(1, 3)) * 60 + Number(m[2].slice(3))) * 60_000;
  }
  return new Date(ms).toISOString().slice(0, 10);
}

/** Bing 里的网址对应的域名：https://www.example.com/ 是 example.com；带路径的不算 */
export function siteDomain(url) {
  const m = /^https?:\/\/(?:www\.)?([^/]+)\/?$/i.exec(String(url));
  return m ? m[1].toLowerCase() : null;
}

/** 每个域名挑一个：验证过的优先，同样验证过时 https 优先。返回 { 域名: { url, verified } } */
export function pickSites(list) {
  const rank = (s) => (s.verified ? 0 : 10) + (/^https:/i.test(s.url) ? 0 : 1);
  const map = {};
  for (const s of list) {
    const d = siteDomain(s.url);
    if (!d) continue;
    if (!map[d] || rank(s) < rank(map[d])) map[d] = s;
  }
  return map;
}

export const liveSites = () => registrySites().filter((s) => s.status !== 'paused').map((s) => s.domain);

/**
 * 看 Bing 里有哪些站、和站点档案对不对得上（不写归档）。
 * sites：每个在运营的站 { domain, url, state: ok | unverified | none }
 */
export async function check({ key = readKey(), tries = 2 } = {}) {
  const client = createClient(key, { tries });
  const list = await client.userSites();
  const picked = pickSites(list);
  const sites = liveSites().map((domain) => {
    const s = picked[domain];
    if (!s) return { domain, url: null, state: 'none' };
    return { domain, url: s.url, state: s.verified ? 'ok' : 'unverified' };
  });
  const known = new Set(sites.map((s) => s.domain));
  return { sites, bing: list.map((s) => ({ ...s, domain: siteDomain(s.url), registered: known.has(siteDomain(s.url)) })) };
}

// ---------- 归档 ----------

const SCHEMA = `
  pragma journal_mode = wal;
  create table if not exists site_daily (
    site text not null, date text not null, clicks integer, impressions integer,
    primary key (site, date)
  );
  create table if not exists weekly (
    site text not null, dim text not null, week text not null, key text not null,
    clicks integer, impressions integer, position real, click_position real,
    primary key (site, dim, week, key)
  );
  create table if not exists site_meta (
    site text primary key, bing_url text, fetched_at text, error text
  );
  create table if not exists runs (
    id integer primary key, started_at text, finished_at text, sites integer, rows integer, error text
  );
`;

export const openDb = (file = dbFile()) => openArchive(file, SCHEMA, BingSyncError);

const pos = (v) => (typeof v === 'number' && v > 0 ? v : null);

function statements(db) {
  return {
    daily: db.prepare('insert or replace into site_daily values (?, ?, ?, ?)'),
    week: db.prepare('insert or replace into weekly values (?, ?, ?, ?, ?, ?, ?, ?)'),
    delWeek: db.prepare('delete from weekly where site = ? and dim = ? and week = ?'),
    metaOk: db.prepare('insert into site_meta (site, bing_url, fetched_at, error) values (?, ?, ?, null) on conflict(site) do update set bing_url = excluded.bing_url, fetched_at = excluded.fetched_at, error = null'),
    metaErr: db.prepare('insert into site_meta (site, bing_url, error) values (?, ?, ?) on conflict(site) do update set bing_url = excluded.bing_url, error = excluded.error'),
  };
}

/** 拉一个站：整站每天、关键词和网页按周 */
export async function archiveSite(db, client, site, url) {
  const st = statements(db);
  const [daily, queries, pages] = await Promise.all([
    client.api('GetRankAndTrafficStats', { siteUrl: url }),
    client.api('GetQueryStats', { siteUrl: url }),
    client.api('GetPageStats', { siteUrl: url }),
  ]);
  let rows = 0;
  db.exec('begin');
  try {
    for (const r of daily) {
      const d = dayOf(r.Date);
      if (!d) continue;
      st.daily.run(site, d, r.Clicks ?? 0, r.Impressions ?? 0);
      rows++;
    }
    for (const [dim, list] of [['query', queries], ['page', pages]]) {
      // 接口的日期是那一周后面的周五，往前退 7 天是这一周的第一天
      const byWeek = new Map();
      for (const r of list) {
        const d = dayOf(r.Date);
        if (!d || !r.Query) continue;
        const week = addDays(d, -7);
        if (!byWeek.has(week)) byWeek.set(week, []);
        byWeek.get(week).push(r);
      }
      for (const [week, rs] of byWeek) {
        st.delWeek.run(site, dim, week);
        for (const r of rs) {
          st.week.run(site, dim, week, String(r.Query), r.Clicks ?? 0, r.Impressions ?? 0, pos(r.AvgImpressionPosition), pos(r.AvgClickPosition));
          rows++;
        }
      }
    }
    st.metaOk.run(site, url, new Date().toISOString());
    db.exec('commit');
  } catch (e) {
    db.exec('rollback');
    throw e;
  }
  return { rows, days: daily.length, queries: queries.length, pages: pages.length };
}

/**
 * 跑一次归档。返回小结 { sites, rows, failed: [{ site, error }], missing, skipped }
 */
export async function run({ key = readKey(), db: file = dbFile(), site: onlySite, log = () => {}, tries = 6 } = {}) {
  const release = takeLock(file);
  if (!release) return { skipped: true, sites: 0, rows: 0, failed: [], missing: [] };
  let db;
  try {
    db = await openDb(file);
    const client = createClient(key, { tries });
    const run = db.prepare('insert into runs (started_at) values (?)').run(new Date().toISOString());
    let verified;
    try {
      const picked = pickSites(await client.userSites());
      verified = Object.fromEntries(Object.entries(picked).filter(([, s]) => s.verified).map(([d, s]) => [d, s.url]));
    } catch (e) {
      db.prepare('update runs set finished_at = ?, error = ? where id = ?').run(new Date().toISOString(), client.scrub(e.message), run.lastInsertRowid);
      throw e;
    }
    const live = liveSites();
    let targets = live.filter((d) => verified[d]);
    const site = onlySite ? String(onlySite).toLowerCase() : null;
    if (site) {
      if (!live.includes(site)) fail(`${site} 不是站点档案里在运营的站`);
      if (!verified[site]) fail(`${site} 在 Bing 里没有或没验证：要在 Bing Webmaster Tools 里添加并验证（可以从 GSC 导入）`);
      targets = [site];
    }
    const missing = live.filter((d) => !verified[d]);
    log(`${new Date().toISOString()}  ${targets.length} 个站 → ${file}`);
    const failed = [];
    let total = 0;
    // 一次 2 个站（每站 3 个请求）
    for (let i = 0; i < targets.length; i += 2) {
      await Promise.all(targets.slice(i, i + 2).map(async (d) => {
        try {
          const r = await archiveSite(db, client, d, verified[d]);
          total += r.rows;
          log(`  ✓ ${d}  ${r.days} 天、${r.queries} 行关键词、${r.pages} 行网页`);
        } catch (e) {
          const msg = client.scrub(e.message);
          failed.push({ site: d, error: msg });
          statements(db).metaErr.run(d, verified[d], msg);
          log(`  ✗ ${d}  ${msg}`);
        }
      }));
    }
    db.prepare('update runs set finished_at = ?, sites = ?, rows = ?, error = ? where id = ?')
      .run(new Date().toISOString(), targets.length - failed.length, total, failed.length ? `${failed.length} 个站失败` : null, run.lastInsertRowid);
    if (missing.length && !site) log(`  Bing 里没有或没验证、没归档：${missing.join('、')}`);
    return { sites: targets.length, rows: total, failed, missing };
  } finally {
    db?.close();
    release();
  }
}

/** 每个站存到哪天、多少行 */
export async function summary(file = dbFile()) {
  if (!fs.existsSync(file)) return [];
  const db = await openDb(file);
  try {
    return db.prepare(`
      select s.site, min(s.date) as first, max(s.date) as last, count(*) as days, sum(s.clicks) as clicks, sum(s.impressions) as impressions,
        (select count(*) from weekly w where w.site = s.site and w.dim = 'query') as query_rows,
        (select max(week) from weekly w where w.site = s.site) as last_week
      from site_daily s group by s.site order by impressions desc`).all();
  } finally {
    db.close();
  }
}

// ---------- 命令行 ----------

async function main() {
  const { opt, ...f } = cliOptions(process.argv.slice(2), ['summary', 'check', 'json', 'help']);
  const o = { ...f, key: opt('key'), db: opt('db'), site: opt('site') };
  if (o.help) {
    console.log('用法：bing-archive.mjs [--site 域名] [--summary] [--check] [--json] [--key 文件] [--db 文件]');
    return;
  }
  const log = o.json ? (s) => console.error(s) : (s) => console.log(s);
  const file = o.db || dbFile();
  if (o.summary) {
    const rows = await summary(file);
    if (o.json) console.log(JSON.stringify({ db: file, sites: rows }));
    else {
      console.table(rows);
      if (fs.existsSync(file)) console.log(`${file}  ${(fs.statSync(file).size / 1048576).toFixed(1)} MB`);
    }
    return;
  }
  const key = readKey(o.key || keyFile());
  if (o.check) {
    const r = await check({ key });
    if (o.json) console.log(JSON.stringify(r));
    else {
      for (const s of r.bing) console.log(`  ${s.url}  ${s.verified ? '已验证' : '没验证'}${s.registered ? '' : '  （档案里没有）'}`);
      for (const s of r.sites.filter((x) => x.state !== 'ok')) console.log(`  ${s.domain}：${s.state === 'unverified' ? '在 Bing 里还没验证' : 'Bing 里没有这个站'}`);
    }
    return;
  }
  const r = await run({ key, db: file, site: o.site, log });
  if (r.skipped) log('另一个归档正在跑，这次跳过');
  if (o.json) console.log(JSON.stringify(r));
  if (r.failed.length) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    console.error(String(e?.message || e).slice(0, 300));
    process.exitCode = 1;
  });
}
