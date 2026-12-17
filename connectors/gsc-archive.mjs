#!/usr/bin/env node
/**
 * GSC 本地归档（只读）
 *
 * 按站点档案里在运营的站，把 Google Search Console 的搜索数据按天存进本地 SQLite。
 * GSC 只保留 16 个月，存在本地才有长期历史。jr-agent 的“搜索”页读这个归档（src/gsc.mjs）。
 *
 * - 只用只读权限（webmasters.readonly）。密钥是“接数据”页上传的服务账号 JSON（data/connect/gsc-service-account.json），不输出
 * - 站点 = 档案里在运营的域名 ∩ 服务账号现在能读的资源。在 Search Console 里给新站加了这个账号，下次自动带上
 * - 按天：第一次往回补 16 个月。之后从已存的最后一天往前退 4 天重拉（最近几天 GSC 还会补数），一直拉到今天。
 *   含 GSC 的“新数据”（dataState=all，和 GSC 网页上看到的一样），还没定稿的日子记在 site_meta.incomplete_date
 * - 按小时：每次都重拉最近 3 天（GSC 只给最近 10 天的按小时数据），整站和按 query / page / country / device 各一份
 * - jr-agent 开着时大约每小时跑一次：按小时的每次都拉；按天的一个站 6 小时拉一次（上次成功不到 6 小时就跳过）
 * - 同一段日期重拉时先删后写，在一个事务里，可以放心重复跑；同一时间只跑一个（数据库旁边的 .lock 文件）
 * - 只存网页搜索（web），不存图片、视频、Discover
 *
 * 用法：
 *   node connectors/gsc-archive.mjs                    按小时的都拉，按天的到点才拉
 *   node connectors/gsc-archive.mjs --daily            按天的也马上拉，不管上次是什么时候
 *   node connectors/gsc-archive.mjs --site example.com 只跑一个站
 *   node connectors/gsc-archive.mjs --from 2026-10-01 --to 2026-10-31   重拉一段
 *   node connectors/gsc-archive.mjs --summary          看每个站存到哪天、多少行
 *   node connectors/gsc-archive.mjs --check            只看服务账号能读哪些资源、和站点档案对不对得上（不写归档）
 *   加 --json：最后一行输出一个 JSON 小结，过程写到 stderr（jr-agent 自己调用时用）
 *   --key 文件  服务账号 JSON（默认 JOT_GSC_KEY，再默认 data/connect/gsc-service-account.json）
 *   --db 文件   归档（默认 JOT_GSC_DB，再默认 data/archive/gsc.sqlite）
 *   站点档案：JOT_SITES，默认见 src/connect-files.mjs
 *
 * 表（都按 site + date）：
 *   site_daily        每天整站的点击、展示、点击率、平均排名（总数是准的）
 *   dim_daily         每天按 query / page / country / device 分开的数（Google 会隐去少量查询词，加起来比总数少）
 *   query_page_daily  每天 查询词 × 页面
 *   hourly            最近 3 天每小时（hour 是 UTC 整点；dim 为空是整站，否则 query / page / country / device）
 *   site_meta         每站：没定稿的第一天、没完整的第一个小时、按小时上次拉的时间和报错
 *   runs              每次按天拉的记录和报错
 */
import { createPrivateKey, createSign } from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { KEYS, OWN } from '../src/connect-files.mjs';
import { registrySites } from '../src/registry.mjs';
import { cliOptions, openArchive, takeLock } from './lib.mjs';

export const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
// 测试时换成本机的假服务器；正式用的就是 Google 的地址（不认密钥文件里的 token_uri，免得密钥被发到别处）
export const tokenUrl = () => process.env.JOT_GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
export const apiBase = () => (process.env.JOT_GSC_API || 'https://searchconsole.googleapis.com/webmasters/v3').replace(/\/+$/, '');
export const keyFile = () => process.env.JOT_GSC_KEY || KEYS.gsc;
export const dbFile = () => process.env.JOT_GSC_DB || OWN.gsc;

const BACKFILL_DAYS = 480; // GSC 保留约 16 个月
const REFETCH_DAYS = 4; // 最近几天 GSC 还会补数，每次重拉
const CHUNK_DAYS = 31; // 一次请求的日期跨度
const ROW_LIMIT = 25000; // API 每页上限
const DIMS = ['query', 'page', 'country', 'device'];
const HOURLY_DAYS = 3; // 按小时重拉最近几天（24 小时和它前面的 24 小时都要有）
const DAILY_EVERY_HOURS = 6; // 按天的多久拉一次
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const READABLE = new Set(['siteOwner', 'siteFullUser', 'siteRestrictedUser']);

/** 写给人看的错 */
export class GscSyncError extends Error {}
const fail = (msg) => {
  throw new GscSyncError(msg);
};

const day = (offset = 0, base = new Date()) => new Date(base.getTime() + offset * 86400_000).toISOString().slice(0, 10);
const addDays = (d, n) => day(n, new Date(`${d}T00:00:00Z`));
const minDate = (a, b) => (a < b ? a : b);
const maxDate = (a, b) => (a > b ? a : b);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 密钥 ----------

/** 检查服务账号 JSON，返回要用的几项；不对就抛错，说清怎么办 */
export function parseKey(text) {
  if (Buffer.byteLength(String(text)) > 20_000) fail('这个文件太大了，不像服务账号的密钥');
  let k;
  try {
    k = JSON.parse(String(text));
  } catch {
    fail('这不是 JSON 文件。要的是 Google Cloud 里服务账号“密钥”页下载的 JSON');
  }
  if (!k || k.type !== 'service_account') fail('这不是服务账号的密钥（里面的 type 要是 service_account）。要在 Google Cloud → 服务账号 → 密钥 里建 JSON 密钥');
  if (typeof k.client_email !== 'string' || !EMAIL.test(k.client_email) || k.client_email.length > 200) fail('密钥里没有 client_email');
  if (typeof k.private_key !== 'string') fail('密钥里没有 private_key');
  try {
    createPrivateKey(k.private_key);
  } catch {
    fail('密钥里的 private_key 读不出来，重新下载一个 JSON 密钥');
  }
  return {
    client_email: k.client_email,
    project_id: typeof k.project_id === 'string' ? k.project_id.slice(0, 100) : null,
    private_key: k.private_key,
  };
}

export function readKey(file = keyFile()) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    fail('还没接 Google 搜索：到“接数据”页上传服务账号的 JSON 密钥');
  }
  return parseKey(text);
}

/** 服务账号换 token 用的 JWT（RS256）。scope 默认是 Search Console 的只读，GA4 传自己的 */
export function makeJwt(key, { now = Math.floor(Date.now() / 1000), aud = tokenUrl(), scope = SCOPE } = {}) {
  const b64 = (x) => Buffer.from(x).toString('base64url');
  const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64(JSON.stringify({ iss: key.client_email, scope, aud, iat: now, exp: now + 3600 }));
  const sig = createSign('RSA-SHA256').update(`${head}.${claims}`).sign(key.private_key).toString('base64url');
  return `${head}.${claims}.${sig}`;
}

const plain = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);

/** Google 的报错 → 一句能照着办的话 */
export function explainGoogle(status, body, text) {
  const desc = plain(body?.error_description || body?.error?.message || (typeof body?.error === 'string' ? body.error : '') || text);
  if (/has not been used|is disabled|SERVICE_DISABLED|accessNotConfigured/i.test(desc)) return '这个 Google Cloud 项目还没启用 Google Search Console API：到 API 和服务 → 库 里搜它，点“启用”，等一两分钟再试';
  if (/invalid_grant|Invalid JWT/i.test(`${body?.error || ''} ${desc}`)) return `密钥被拒了（${desc || status}）：可能已经在 Google Cloud 里删掉了，或者电脑时间不准。重新建一个 JSON 密钥上传`;
  if (status === 401) return `Google 不认这把密钥（401）${desc ? `：${desc}` : ''}`;
  if (status === 403) return `没有权限（403）${desc ? `：${desc}` : ''}`;
  if (status === 429) return '查询太频繁，被限流了（429），过一会再试';
  return `GSC 返回 ${status}${desc ? `：${desc}` : ''}`;
}

async function readBody(res) {
  const text = await res.text();
  try {
    return { text, body: JSON.parse(text) };
  } catch {
    return { text, body: null };
  }
}

/**
 * 一个只读的 GSC 客户端。tries 是网络出错、限流、5xx 时一共试几次（定时归档多试几次，“试一下”只试两次）
 */
export function createClient(key, { tries = 6 } = {}) {
  let token = null;
  let tokenAt = 0;
  async function getToken() {
    if (token && Date.now() - tokenAt < 50 * 60_000) return token;
    let res;
    try {
      res = await fetch(tokenUrl(), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: makeJwt(key) }),
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      fail(`连不上 Google（${e.cause?.code || e.name || '网络出错'}）`);
    }
    const { text, body } = await readBody(res);
    if (!res.ok) fail(`拿不到 token：${explainGoogle(res.status, body, text)}`);
    if (typeof body?.access_token !== 'string') fail('拿 token 时 Google 返回的格式不对');
    token = body.access_token;
    tokenAt = Date.now();
    return token;
  }

  async function api(pathname, payload) {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetch(`${apiBase()}${pathname}`, {
          method: payload ? 'POST' : 'GET',
          headers: { authorization: `Bearer ${await getToken()}`, ...(payload && { 'content-type': 'application/json' }) },
          ...(payload && { body: JSON.stringify(payload) }),
          redirect: 'error',
          signal: AbortSignal.timeout(60_000),
        });
      } catch (e) {
        if (e instanceof GscSyncError) throw e;
        // 网络层出错（断网、代理重置连接、超时）：等一会儿重试
        if (attempt < tries - 1) {
          await sleep(3000 * 2 ** attempt);
          continue;
        }
        fail(`连不上 GSC（${e.cause?.code || e.name || '网络出错'}），试了 ${tries} 次都失败`);
      }
      if (res.ok) return res.json();
      const { text, body } = await readBody(res);
      if ((res.status === 429 || res.status >= 500) && attempt < Math.min(tries, 5) - 1) {
        await sleep(2000 * 2 ** attempt);
        continue;
      }
      fail(explainGoogle(res.status, body, text));
    }
  }

  /** 一段日期、一组维度，翻页拿全。返回的数组上挂着 meta（firstIncompleteDate / firstIncompleteHour） */
  async function queryAll(siteUrl, startDate, endDate, dimensions, dataState = 'all') {
    const out = [];
    for (let startRow = 0; ; startRow += ROW_LIMIT) {
      const j = await api(`/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, {
        startDate, endDate, dimensions, type: 'web', dataState, rowLimit: ROW_LIMIT, startRow,
      });
      if (startRow === 0) out.meta = j.metadata ?? {};
      const rows = Array.isArray(j.rows) ? j.rows : [];
      out.push(...rows);
      if (rows.length < ROW_LIMIT) return out;
    }
  }

  /** 服务账号在 Search Console 里看得到的所有资源：[{ siteUrl, permissionLevel }] */
  async function properties() {
    const j = await api('/sites');
    return (Array.isArray(j.siteEntry) ? j.siteEntry : [])
      .filter((e) => typeof e?.siteUrl === 'string')
      .map((e) => ({ siteUrl: e.siteUrl.slice(0, 200), permissionLevel: String(e.permissionLevel || '') }));
  }

  return { getToken, api, queryAll, properties };
}

// ---------- 资源和站点对上 ----------

/** 资源对应的域名：sc-domain:example.com、https://www.example.com/ 都是 example.com；带路径的网址资源不算 */
export function propertyDomain(siteUrl) {
  const m = /^sc-domain:(.+)$/.exec(siteUrl) || /^https?:\/\/(?:www\.)?([^/]+)\/?$/.exec(siteUrl);
  return m ? m[1].toLowerCase() : null;
}

/**
 * 每个域名挑一个资源：能读的优先；同样能读时域名资源（sc-domain:）优先，其次 https，再次 http。
 * 返回 { 域名: { siteUrl, permissionLevel, readable } }
 */
export function pickProperties(list) {
  const rank = (p) => (READABLE.has(p.permissionLevel) ? 0 : 10) + (p.siteUrl.startsWith('sc-domain:') ? 0 : p.siteUrl.startsWith('https:') ? 1 : 2);
  const map = {};
  for (const p of list) {
    const d = propertyDomain(p.siteUrl);
    if (!d) continue;
    const cur = map[d];
    if (!cur || rank(p) < rank(cur)) map[d] = { ...p, readable: READABLE.has(p.permissionLevel) };
  }
  return map;
}

/** 档案里在运营的站 */
export const liveSites = () => registrySites().filter((s) => s.status !== 'paused').map((s) => s.domain);

/**
 * 看服务账号能读哪些资源、和站点档案对不对得上（不写归档）。
 * sites：每个在运营的站 { domain, siteUrl, permissionLevel, state: ok | unverified | none }
 */
export async function check({ key = readKey(), tries = 2 } = {}) {
  const client = createClient(key, { tries });
  const list = await client.properties();
  const picked = pickProperties(list);
  const sites = liveSites().map((domain) => {
    const p = picked[domain];
    if (!p) return { domain, siteUrl: null, permissionLevel: null, state: 'none' };
    return { domain, siteUrl: p.siteUrl, permissionLevel: p.permissionLevel, state: p.readable ? 'ok' : 'unverified' };
  });
  const known = new Set(sites.map((s) => s.domain));
  return {
    client_email: key.client_email,
    project_id: key.project_id,
    properties: list.map((p) => ({ ...p, domain: propertyDomain(p.siteUrl), registered: known.has(propertyDomain(p.siteUrl)) })),
    sites,
  };
}

// ---------- 归档 ----------

const SCHEMA = `
  pragma journal_mode = wal;
  create table if not exists site_daily (
    site text not null, date text not null,
    clicks integer, impressions integer, ctr real, position real,
    primary key (site, date)
  );
  create table if not exists dim_daily (
    site text not null, date text not null, dim text not null, key text not null,
    clicks integer, impressions integer, ctr real, position real,
    primary key (site, date, dim, key)
  );
  create table if not exists query_page_daily (
    site text not null, date text not null, query text not null, page text not null,
    clicks integer, impressions integer, ctr real, position real,
    primary key (site, date, query, page)
  );
  create table if not exists runs (
    id integer primary key, started_at text, finished_at text, site text,
    from_date text, to_date text, rows integer, error text
  );
  create table if not exists hourly (
    site text not null, hour text not null, dim text not null, key text not null,
    clicks integer, impressions integer, ctr real, position real,
    primary key (site, hour, dim, key)
  );
  create table if not exists site_meta (
    site text primary key, incomplete_date text, incomplete_hour text, hourly_at text, hourly_error text
  );
`;

export const openDb = (file = dbFile()) => openArchive(file, SCHEMA, GscSyncError);

const metrics = (r) => [r.clicks, r.impressions, r.ctr, r.position];
// GSC 的小时带太平洋时间的偏移（2026-11-23T06:00:00-08:00），存成 UTC 整点
export const utcHour = (k) => new Date(k).toISOString().replace(/:\d\d\.\d{3}Z$/, ':00Z');

function statements(db) {
  return {
    ins: {
      site: db.prepare('insert into site_daily values (?, ?, ?, ?, ?, ?)'),
      dim: db.prepare('insert into dim_daily values (?, ?, ?, ?, ?, ?, ?, ?)'),
      qp: db.prepare('insert into query_page_daily values (?, ?, ?, ?, ?, ?, ?, ?)'),
      hourly: db.prepare('insert into hourly values (?, ?, ?, ?, ?, ?, ?, ?)'),
    },
    del: {
      site: db.prepare('delete from site_daily where site = ? and date between ? and ?'),
      dim: db.prepare('delete from dim_daily where site = ? and date between ? and ?'),
      qp: db.prepare('delete from query_page_daily where site = ? and date between ? and ?'),
    },
    meta: {
      ensure: db.prepare('insert or ignore into site_meta (site) values (?)'),
      date: db.prepare('update site_meta set incomplete_date = ? where site = ?'),
      hour: db.prepare('update site_meta set incomplete_hour = ?, hourly_at = ?, hourly_error = null where site = ?'),
      hourErr: db.prepare('update site_meta set hourly_error = ? where site = ?'),
    },
  };
}

function inTransaction(db, fn) {
  db.exec('begin');
  try {
    fn();
    db.exec('commit');
  } catch (e) {
    db.exec('rollback');
    throw e;
  }
}

async function archiveChunk(db, st, client, site, siteUrl, from, to) {
  // 一次最多同时 2 个请求
  const jobs = [['date'], ['date', 'query', 'page'], ...DIMS.map((d) => ['date', d])];
  const results = [];
  for (let i = 0; i < jobs.length; i += 2) results.push(...(await Promise.all(jobs.slice(i, i + 2).map((dims) => client.queryAll(siteUrl, from, to, dims)))));
  const [totals, qp, ...byDim] = results;
  inTransaction(db, () => {
    // 只有拉到今天的那一段才知道哪天开始没定稿
    if (to >= day(-1)) {
      st.meta.ensure.run(site);
      st.meta.date.run(totals.meta?.firstIncompleteDate ?? null, site);
    }
    for (const t of Object.values(st.del)) t.run(site, from, to);
    for (const r of totals) st.ins.site.run(site, r.keys[0], ...metrics(r));
    for (const r of qp) st.ins.qp.run(site, r.keys[0], r.keys[1], r.keys[2], ...metrics(r));
    DIMS.forEach((d, i) => {
      for (const r of byDim[i]) st.ins.dim.run(site, r.keys[0], d, r.keys[1], ...metrics(r));
    });
  });
  return totals.length + qp.length + byDim.reduce((n, x) => n + x.length, 0);
}

/** 按天拉一个站：from / to 不给就从上次存到的那天往前 4 天拉到今天（第一次往回补 16 个月） */
export async function archiveDaily(db, client, site, siteUrl, { from: fromArg, to: toArg } = {}) {
  const st = statements(db);
  const end = toArg ?? day(0);
  const last = db.prepare('select max(date) as d from site_daily where site = ?').get(site)?.d;
  const earliest = day(-BACKFILL_DAYS);
  const start = fromArg ?? (last ? maxDate(earliest, addDays(last, -REFETCH_DAYS)) : earliest);
  if (start > end) return { rows: 0, from: start, to: end };
  const run = db.prepare('insert into runs (started_at, site, from_date, to_date) values (?, ?, ?, ?)').run(new Date().toISOString(), site, start, end);
  let rows = 0;
  try {
    for (let from = start; from <= end; from = addDays(from, CHUNK_DAYS)) {
      rows += await archiveChunk(db, st, client, site, siteUrl, from, minDate(addDays(from, CHUNK_DAYS - 1), end));
    }
    db.prepare('update runs set finished_at = ?, rows = ? where id = ?').run(new Date().toISOString(), rows, run.lastInsertRowid);
    return { rows, from: start, to: end };
  } catch (e) {
    db.prepare('update runs set finished_at = ?, rows = ?, error = ? where id = ?').run(new Date().toISOString(), rows, String(e.message).slice(0, 500), run.lastInsertRowid);
    throw e;
  }
}

/** 最近几天按小时：整站和四个维度，整站一起换掉 */
export async function archiveHourly(db, client, site, siteUrl) {
  const st = statements(db);
  const from = day(-HOURLY_DAYS);
  const to = day(0);
  const jobs = [['hour'], ...DIMS.map((d) => ['hour', d])];
  const results = [];
  for (let i = 0; i < jobs.length; i += 2) results.push(...(await Promise.all(jobs.slice(i, i + 2).map((dims) => client.queryAll(siteUrl, from, to, dims, 'hourly_all')))));
  const [totals, ...byDim] = results;
  inTransaction(db, () => {
    db.prepare('delete from hourly where site = ?').run(site);
    for (const r of totals) st.ins.hourly.run(site, utcHour(r.keys[0]), '', '', ...metrics(r));
    DIMS.forEach((d, i) => {
      for (const r of byDim[i]) st.ins.hourly.run(site, utcHour(r.keys[0]), d, r.keys[1], ...metrics(r));
    });
    st.meta.ensure.run(site);
    const inc = totals.meta?.firstIncompleteHour;
    st.meta.hour.run(inc ? utcHour(inc) : null, new Date().toISOString(), site);
  });
  return results.reduce((n, x) => n + x.length, 0);
}

function markHourlyError(db, site, message) {
  const st = statements(db);
  st.meta.ensure.run(site);
  st.meta.hourErr.run(String(message).slice(0, 500), site);
}

/** 按天的到点没有：上次成功拉完不到 6 小时就跳过 */
function dailyDue(db, site) {
  const at = db.prepare('select max(finished_at) as at from runs where site = ? and error is null').get(site)?.at;
  return !at || Date.now() - Date.parse(at) >= DAILY_EVERY_HOURS * 3600_000 - 5 * 60_000;
}

/**
 * 跑一次归档。返回小结 { sites, daily, rows, failed: [{ site, error }], missing, skipped }
 * log 是写过程的函数
 */
export async function run({ key = readKey(), db: file = dbFile(), site: onlySite, from, to, daily: forceDaily = false, log = () => {}, tries = 6 } = {}) {
  for (const d of [from, to]) if (d && !DATE.test(d)) fail(`日期要写成 YYYY-MM-DD：${d}`);
  const release = takeLock(file);
  if (!release) return { skipped: true, sites: 0, daily: 0, rows: 0, failed: [], missing: [] };
  let db;
  try {
    db = await openDb(file);
    const client = createClient(key, { tries });
    const live = liveSites();
    const picked = pickProperties(await client.properties());
    const readable = Object.fromEntries(Object.entries(picked).filter(([, p]) => p.readable).map(([d, p]) => [d, p.siteUrl]));
    let targets = live.filter((d) => readable[d]);
    const site = onlySite ? String(onlySite).toLowerCase() : null;
    if (site) {
      if (!live.includes(site)) fail(`${site} 不是站点档案里在运营的站`);
      if (!readable[site]) fail(`${site} 在 GSC 里读不到：在 Search Console → 设置 → 用户和权限 里把 ${key.client_email} 加成受限用户`);
      targets = [site];
    }
    const missing = live.filter((d) => !readable[d]);
    const range = Boolean(from || to);
    const dailyList = targets.filter((d) => forceDaily || range || dailyDue(db, d));
    log(`${new Date().toISOString()}  ${range ? '' : `按小时 ${targets.length} 个站，`}按天 ${dailyList.length} 个站 → ${file}`);
    const failed = [];
    let rows = 0;
    if (!range) {
      let n = 0;
      for (const d of targets) {
        try {
          n += await archiveHourly(db, client, d, readable[d]);
        } catch (e) {
          failed.push({ site: d, error: `按小时：${e.message}` });
          markHourlyError(db, d, e.message);
          log(`  ✗ ${d} 按小时  ${e.message}`);
        }
      }
      rows += n;
      log(`  按小时：${targets.length - failed.length} 个站，${n} 行`);
    }
    for (const d of dailyList) {
      const t0 = Date.now();
      try {
        const r = await archiveDaily(db, client, d, readable[d], { from, to });
        rows += r.rows;
        log(`  ✓ ${d}  ${r.from} → ${r.to}  ${r.rows} 行  ${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
      } catch (e) {
        failed.push({ site: d, error: e.message });
        log(`  ✗ ${d}  ${e.message}`);
      }
    }
    if (missing.length && !site) log(`  GSC 读不到、没归档：${missing.join('、')}`);
    return { sites: targets.length, daily: dailyList.length, rows, failed, missing };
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
        (select count(*) from query_page_daily q where q.site = s.site) as qp_rows
      from site_daily s group by s.site order by impressions desc`).all();
  } finally {
    db.close();
  }
}

// ---------- 命令行 ----------

async function main() {
  const { opt, ...f } = cliOptions(process.argv.slice(2), ['daily', 'summary', 'check', 'json', 'help']);
  const o = { ...f, key: opt('key'), db: opt('db'), site: opt('site'), from: opt('from'), to: opt('to') };
  if (o.help) {
    console.log('用法：gsc-archive.mjs [--daily] [--site 域名] [--from 日期 --to 日期] [--summary] [--check] [--json] [--key 文件] [--db 文件]');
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
      console.log(`服务账号：${r.client_email}`);
      for (const p of r.properties) console.log(`  ${p.siteUrl}  ${p.permissionLevel}${p.registered ? '' : '  （档案里没有）'}`);
      for (const s of r.sites.filter((x) => x.state !== 'ok')) console.log(`  ${s.domain}：${s.state === 'unverified' ? '资源还没验证' : `读不到，要在 Search Console 里把 ${r.client_email} 加成受限用户`}`);
    }
    return;
  }
  const r = await run({ key, db: file, site: o.site, from: o.from, to: o.to, daily: o.daily, log });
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
