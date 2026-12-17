// “接数据”页的两张卡片：业务库（各站 Supabase 里的注册、付费、生成、订单）和 GA4。
//
// 业务库：一个站一个只读账号的连接，存在 data/connect/db.json（只有自己能读，0600）：
//   { "example.com": { domain, host, port, database, user, password, template, schema, tables, site_id, sslmode } }
//   键是站点档案里的域名；和本机原来的 ~/.config/supabase/sites.json 一个样子，取数脚本 connectors/site-stats.mjs 按它连。
//   schema 是统计函数所在的 schema（mksaas 是 stats，shipany 一个站一个 stats_<站>）；tables、site_id 只用来再生成 SQL。
//   页面上只看得到 用户名@主机 和密码末尾 4 位，密码存进去就不再给出来。连接串里是 postgres 账号的，换成只读的 stats_reader，
//   postgres 的密码不存。Supabase 的根证书（可以不传：没传只加密不核对证书，传了再核对）存在 data/connect/db-ca.pem。
//   要在 Supabase 里执行的 SQL 就是 docs/ 下那几份：页面按这个站填好占位再复制（只认 SQL_FILES 里的文件名）。
// GA4：和 Google 搜索共用服务账号的 JSON，这里不存东西，只有“试一下”：能读哪些媒体资源、对上了哪些站。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.mjs';
import { clean, DEMO, fail, family, remember, tail, writeSecret, writeState } from './connect.mjs';
import { dbSites, exists, ga4Source, KEYS, siteStatsSource, tilde } from './connect-files.mjs';
import { clearGa4Cache, ga4Properties, runCalls } from './ga4.mjs';
import { registrySites } from './registry.mjs';
import { resetKnownSecrets } from './secrets.mjs';
import { clearSiteCache, listSites, siteStats } from './sites.mjs';
import { isLocalHost, parseUrl } from '../connectors/pg.mjs';
import { checkSite, explainQuery, SCHEMA_RE } from '../connectors/site-stats.mjs';
import { parseKey as parseGscKey } from '../connectors/gsc-archive.mjs';

// ---------- 要在 Supabase 里执行的 SQL ----------

/** 页面上列的几份，按要执行的先后排。people：会把客户的名字、邮箱交给只读账号 */
export const SQL_LIST = {
  shipany: [
    { file: 'supabase-stats-reader-shipany.sql', title: '统计（必装）', what: '建只读账号 stats_reader 和按天汇总的函数：注册、付费、生成、积分', required: true },
    { file: 'supabase-jr-sources-shipany.sql', title: '注册来源', what: '新建一张 jr_signup_source 表记每个人从哪来（不动原来的表）；订单、新注册要先装它' },
    { file: 'supabase-orders-shipany.sql', title: '订单', what: '订单页：每一单的金额、商品、客户', people: true },
    { file: 'supabase-people-shipany.sql', title: '新注册和下单没付', what: '用户页：最近注册的人、下了单没付成的单', people: true },
    { file: 'supabase-works-shipany.sql', title: '作品', what: '作品页：提示词、生成出来的图和视频、是谁生成的', people: true },
    { file: 'supabase-fail-reasons-shipany.sql', title: '失败原因', what: '数据页：生成失败时的报错，按原因数个数' },
    { file: 'supabase-stats-indexes.sql', title: '加索引', what: '表大（几十万行以上）页面等很久才要。一条一条执行', indexes: true },
  ],
  mksaas: [
    { file: 'supabase-stats-reader.sql', title: '统计（必装）', what: '建只读账号 stats_reader 和按天汇总的函数：注册、付费、生成、积分', required: true },
    { file: 'supabase-works.sql', title: '作品', what: '作品页：提示词、生成出来的图和视频、是谁生成的', people: true },
    { file: 'supabase-fail-reasons.sql', title: '失败原因', what: '数据页：生成失败时的报错，按原因数个数' },
    { file: 'supabase-stats-indexes.sql', title: '加索引', what: '表大（几十万行以上）页面等很久才要。一条一条执行', indexes: true },
  ],
};
const SQL_FILES = new Set(Object.values(SQL_LIST).flat().map((x) => x.file));
const TEMPLATES = ['shipany', 'mksaas'];
const TABLES_RE = /^[A-Za-z0-9_-]{1,63}$/;
const SITE_ID_RE = /^[\w.:-]{1,100}$/;

/** 默认的统计 schema：stats_ 加域名第一段（小写字母、数字、下划线） */
export const statsSchemaFor = (domain) => `stats_${String(domain || '').split('.')[0].toLowerCase().replace(/[^a-z0-9_]/g, '_')}`.slice(0, 63);

// 订单、新注册里“第一次来时的来源”：记在 jr_signup_source（注册来源那份建的表），没有就用 user 表本来存的 utm_source
const SRC = (site, who) => `select coalesce(nullif(s.utm_source, ''), nullif(x.utm_source, '')) as source, nullif(s.utm_medium, '') as medium, `
  + `nullif(s.utm_campaign, '') as campaign, nullif(s.landing_page, '') as landing, nullif(s.referrer, '') as referrer, s.first_visit_at as first_visit `
  + `from ${site}."user" x left join ${site}.jr_signup_source s on s.user_id = x.id where x.id = ${who}`;

/**
 * 一份 SQL，按这个站填好占位：q = { template, domain, tables（表所在 schema，默认 public）, stats（统计 schema）, site_id }。
 * 只换不是注释的行（注释里的占位是说明）。create role 那行的密码占位不换：密码只在页面上填，不经过这里
 */
export function sqlText(name, q = {}) {
  if (!SQL_FILES.has(name)) throw fail('没有这份 SQL', 404);
  const text = fs.readFileSync(path.join(ROOT, 'docs', name), 'utf8');
  const template = TEMPLATES.includes(q.template) ? q.template : name.includes('shipany') ? 'shipany' : 'mksaas';
  const tables = String(q.tables || 'public').trim();
  if (!TABLES_RE.test(tables)) throw fail('表所在的 schema 只能是字母、数字、下划线和横线');
  const stats = String(q.stats || '').trim() || statsSchemaFor(q.domain || 'site');
  if (!SCHEMA_RE.test(stats)) throw fail('统计函数的 schema 只能是小写字母、数字和下划线，字母开头');
  const siteId = String(q.site_id || '').trim();
  if (siteId && !SITE_ID_RE.test(siteId)) throw fail('site_id 只能是字母、数字和 . _ : -');
  const site = `"${tables}"`;
  const domain = String(q.domain || '').toLowerCase().replace(/[^a-z0-9.-]/g, '').slice(0, 100);
  const head = [`-- ${name}${domain ? `，给 ${domain} 填好的` : ''}（jr-agent “接数据”页生成）`];

  if (name === 'supabase-stats-indexes.sql') {
    // 文件里 mksaas 的两条是现成的语句，shipany 的两条是注释（表名要换），挑出这个模板的
    const lines = text.split('\n').filter((l) => /create index concurrently/i.test(l));
    const picked = template === 'shipany'
      ? lines.filter((l) => l.startsWith('--') && l.includes('__SITE__')).map((l) => l.replace(/^--\s*/, '').replaceAll('__SITE__', site))
      : lines.filter((l) => !l.startsWith('--'));
    return `${head.join('\n')}\n-- 一条一条执行：选中一条再点 Run，等它跑完（表大要几十秒到几分钟）再执行下一条，不要两条一起跑。\n-- 可以重复执行。表小（几万行以内）可以不加。\n\n${picked.join('\n\n')}\n`;
  }
  if (template === 'shipany') head.push(`-- 表在 ${site}，统计函数放在 ${stats}${siteId ? `，只算 site_id = '${siteId}' 的` : ''}。`);
  head.push(text.includes('<在这里换成你的密码>')
    ? '-- 下面说明里要手动换的地方都已经换好了（密码在“接数据”页点“复制”时填进去），整段粘进 SQL Editor 点 Run 就行。'
    : '-- 下面说明里要手动换的地方都已经换好了，整段粘进 SQL Editor 点 Run 就行。');
  const fill = (l) => l
    .replaceAll('__SRC_U__', SRC(site, 'u.id'))
    .replaceAll('__SRC__', SRC(site, 'o.user_id'))
    .replaceAll('__AND_SITE__', siteId ? `and site_id = '${siteId}'` : '')
    .replaceAll('__STATS__', stats)
    .replaceAll('__SITE__', site);
  const body = text.split('\n').map((l) => (l.trimStart().startsWith('--') ? l : fill(l))).join('\n');
  return `${head.join('\n')}\n\n${body}`;
}

// ---------- 存着的连接 ----------

/** 业务库用的是哪里的：env（环境变量指定，示例和测试）、legacy（本机原来的脚本）、own（这里填的 data/connect/db.json） */
function dbSource() {
  const s = siteStatsSource();
  if (s.from !== 'own') return s;
  if (process.env.JOT_DB_CONFIG) return { file: process.env.JOT_DB_CONFIG, from: 'env' };
  return { file: KEYS.db, from: 'own' };
}

function canWriteDb() {
  if (DEMO()) throw fail('示例里的数据是编的，不能存连接', 409);
  const s = dbSource();
  if (s.from === 'legacy') throw fail(`现在用的是本机原来的 ${tilde(s.file)}，这里不用填`, 409);
  if (s.from === 'env') throw fail('业务库是用环境变量指定的，这里不改', 409);
}

function caInfo() {
  try {
    const c = new crypto.X509Certificate(fs.readFileSync(KEYS.dbCa));
    const cn = /(?:^|\n)CN=([^\n]+)/.exec(c.subject)?.[1] || c.subject.split('\n')[0];
    return { name: clean(cn, 100), expires: new Date(c.validTo).toISOString().slice(0, 10) };
  } catch {
    return exists(KEYS.dbCa) ? { name: '读不出来的证书', expires: null, broken: true } : null;
  }
}

/** 卡片：连接只给看 用户名@主机 和密码末尾 4 位 */
export function dbCard(state) {
  const s = dbSource();
  const st = state.db || {};
  const out = { from: s.from, file: s.file ? tilde(s.file) : null, test: st.test || null, sql: SQL_LIST };
  if (s.from !== 'own') {
    out.readonly = true;
    out.status = s.file && exists(s.file) ? 'on' : 'off';
    return out;
  }
  const tests = st.sites || {};
  const all = dbSites(KEYS.db);
  out.sites = Object.entries(all).map(([name, x]) => ({
    domain: name,
    template: x?.template === 'shipany' ? 'shipany' : 'mksaas',
    user: String(x?.user || ''),
    host: String(x?.host || ''),
    port: Number(x?.port) || 6543,
    pw_tail: tail(String(x?.password || '')),
    has_password: Boolean(x?.password),
    schema: String(x?.schema || 'stats'),
    tables: x?.tables ? String(x.tables) : null,
    site_id: x?.site_id ? String(x.site_id) : null,
    sslmode: x?.sslmode ? String(x.sslmode) : null,
    test: tests[name] || null,
  }));
  out.choices = registrySites().map((r) => ({ domain: r.domain, template: family(r.template), status: r.status }));
  out.ca = caInfo();
  out.configured = out.sites.length > 0;
  out.status = !out.configured ? 'off' : out.sites.some((x) => x.test?.ok === false) ? 'error' : 'on';
  return out;
}

/**
 * 存一个站的连接。body = { domain, template, url（连接串）, password（只读账号的密码）, stats, tables, site_id }。
 * 连接串里是 postgres 账号的（Supabase 复制出来就是），换成 stats_reader，postgres 的密码不存。
 * 密码：填了用填的；没填用连接串里的（不是 postgres 账号时）；还没有就用同一个库同一个账号已经存过的
 */
export function saveDb(body = {}) {
  canWriteDb();
  const domain = String(body.domain || '').trim().toLowerCase();
  const reg = registrySites().find((r) => r.domain === domain);
  if (!reg) throw fail('先在上面的“站点”里加上这个站');
  const template = String(body.template || family(reg.template) || '');
  if (!TEMPLATES.includes(template)) throw fail(template === 'other' ? '现成的统计 SQL 只有 ShipAny 和 MkSaaS 两种模板的' : '选一下这个站用的模板：ShipAny 还是 MkSaaS');
  const all = dbSites(KEYS.db);
  const old = Object.hasOwn(all, domain) ? all[domain] : null;
  const warnings = [];

  let conn;
  let urlPassword = '';
  const url = String(body.url || '').trim();
  if (url) {
    let u;
    try {
      u = parseUrl(url);
    } catch (e) {
      throw fail(e.message);
    }
    let user = u.user;
    if (!user) throw fail('连接串里没有用户名');
    if (user === 'postgres' || /^postgres\.[\w-]+$/.test(user)) {
      user = user.replace(/^postgres/, 'stats_reader');
      warnings.push('连接串里是 postgres 账号，已经换成只读的 stats_reader；postgres 的密码没存');
    } else urlPassword = u.password;
    if (!/^[\w.-]{1,100}$/.test(user)) throw fail('连接串里的用户名不对');
    if (!/^[\w.-]{1,63}$/.test(u.database)) throw fail('连接串里的库名不对');
    if (u.sslmode && ['disable', 'allow', 'prefer'].includes(u.sslmode) && !isLocalHost(u.host)) throw fail('连外面的库要加密：把连接串末尾的 sslmode 去掉，或者改成 require');
    if (/^db\.[a-z0-9]+\.supabase\.co$/i.test(u.host)) warnings.push('这是直连地址，只有 IPv6，很多网络连不上；连不上就在 Connect 里换成 Session pooler 的连接串');
    conn = { host: u.host, port: u.port, database: u.database, user, sslmode: u.sslmode || null };
  } else if (old) {
    conn = { host: old.host, port: old.port, database: old.database, user: old.user, sslmode: old.sslmode || null };
  } else throw fail('先粘贴连接串：Supabase 项目顶上的 Connect → Session pooler');

  let password = String(body.password ?? '');
  if (password && (password.length < 6 || password.length > 200 || /[\r\n]/.test(password))) throw fail('密码要 6 到 200 个字，不能换行');
  if (!password) password = urlPassword;
  if (!password) {
    const same = [old, ...Object.values(all)].find((x) => x && x.host === conn.host && x.user === conn.user && x.password);
    if (same) password = same.password;
  }
  if (!password) throw fail('还要填只读账号的密码：就是第一份 SQL 里建 stats_reader 时写的那个');

  let schema = 'stats';
  let tables = null;
  let siteId = null;
  if (template === 'shipany') {
    schema = String(body.stats || '').trim() || old?.schema || statsSchemaFor(domain);
    if (!SCHEMA_RE.test(schema)) throw fail('统计函数的 schema 只能是小写字母、数字和下划线，字母开头');
    tables = String(body.tables || '').trim() || old?.tables || 'public';
    if (!TABLES_RE.test(tables)) throw fail('表所在的 schema 只能是字母、数字、下划线和横线');
    siteId = String(body.site_id ?? old?.site_id ?? '').trim() || null;
    if (siteId && !SITE_ID_RE.test(siteId)) throw fail('site_id 只能是字母、数字和 . _ : -');
  }
  const clash = Object.entries(all).find(([name, x]) => name !== domain && x?.host === conn.host && x?.user === conn.user && (x?.schema || 'stats') === schema);
  if (clash) throw fail(template === 'shipany' ? `同一个库里 ${schema} 已经给 ${clash[0]} 用了，换一个名字` : `${clash[0]} 已经用了这个库：MkSaaS 的站一个 Supabase 项目只放一个`);

  const entry = { domain, ...conn, password, template, schema };
  if (!entry.sslmode) delete entry.sslmode;
  if (tables) entry.tables = tables;
  if (siteId) entry.site_id = siteId;
  writeSecret(KEYS.db, `${JSON.stringify({ ...all, [domain]: entry }, null, 2)}\n`);
  clearSiteCache();
  writeState((s) => {
    s.db = { ...(s.db || {}), savedAt: new Date().toISOString(), sites: { ...(s.db?.sites || {}), [domain]: null } };
  });
  return { ok: true, domain, warnings };
}

/** 删掉一个站的连接（库里的账号和函数不动）；删光了连文件一起删 */
export function forgetDb(domain) {
  canWriteDb();
  const d = String(domain || '').trim().toLowerCase();
  const all = dbSites(KEYS.db);
  if (!Object.hasOwn(all, d)) throw fail('业务库里没有这个站', 404);
  delete all[d];
  if (Object.keys(all).length) writeSecret(KEYS.db, `${JSON.stringify(all, null, 2)}\n`);
  else {
    fs.rmSync(KEYS.db, { force: true });
    resetKnownSecrets();
  }
  clearSiteCache();
  writeState((s) => {
    const sites = { ...(s.db?.sites || {}) };
    delete sites[d];
    s.db = { ...(s.db || {}), sites, test: null };
  });
  return { ok: true };
}

/** 存 Supabase 的根证书：{ pem } 或 { der（base64） }。只收 CA 证书 */
export function saveDbCa(body = {}) {
  canWriteDb();
  let cert;
  try {
    const raw = body.pem ? String(body.pem) : Buffer.from(String(body.der || ''), 'base64');
    if (!raw.length || raw.length > 20_000) throw new Error('size');
    cert = new crypto.X509Certificate(raw);
  } catch {
    throw fail('这不是证书文件：到 Supabase 的 Project Settings → Database → SSL Configuration 点 Download certificate');
  }
  if (!cert.ca) throw fail('这张不是根证书（CA）：要传 Supabase 那里下载的 .crt');
  writeSecret(KEYS.dbCa, cert.toString());
  clearSiteCache();
  return { ok: true, ca: caInfo() };
}

export function forgetDbCa() {
  canWriteDb();
  fs.rmSync(KEYS.dbCa, { force: true });
  clearSiteCache();
  return { ok: true };
}

// ---------- 试一下 ----------

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

const count = (r) => (r ? { day: r.day, signups: Number(r.signups) || 0, paid_payments: Number(r.paid_payments) || 0, generations: Number(r.generations) || 0 } : null);

/** 这里填的连接：每个站用自己的只读账号连一次，看装了哪几份 SQL、昨天和今天的数 */
async function testOwnDb(only) {
  const all = dbSites(KEYS.db);
  const names = Object.keys(all).filter((n) => !only || n === only);
  if (!names.length) throw fail(only ? '业务库里没有这个站' : '还没接业务库：先在上面填好一个站');
  const sites = await pool(names, 4, async (name) => {
    const s = all[name];
    try {
      if (!s?.password) throw fail('还没填密码');
      const r = await checkSite(s);
      return { domain: name, ok: true, template: s.template, yesterday: count(r.yesterday), today: count(r.today), parts: r.parts };
    } catch (e) {
      const hint = explainQuery(e, {});
      return { domain: name, ok: false, template: s?.template, error: clean(hint || e.message, 400), detail: hint ? clean(e.message, 160) : null };
    }
  });
  const at = new Date().toISOString();
  writeState((st) => {
    const prev = st.db?.sites || {};
    const next = { ...prev };
    for (const x of sites) next[x.domain] = { at, ok: x.ok, error: x.ok ? null : x.error };
    st.db = { ...(st.db || {}), sites: next };
  });
  return sites;
}

/** 本机原来的脚本、环境变量指定的（示例）：列出它有的站，各取昨天和今天的数 */
async function testScriptDb() {
  const names = await listSites({ fresh: true });
  if (!names.length) return { sites: [], error: '取数脚本没列出任何站，检查一下它的配置' };
  const reg = registrySites();
  const domainOf = (n) => reg.find((r) => r.stats === n)?.domain || n;
  const sites = await pool(names.slice(0, 40), 4, async (name) => {
    try {
      const out = await siteStats({ site: name, metric: 'overview', days: 2, fresh: true });
      const rows = out.rows || [];
      return { domain: domainOf(name), ok: true, yesterday: count(rows.at(-2)), today: count(rows.at(-1)) };
    } catch (e) {
      return { domain: domainOf(name), ok: false, error: clean(e.message, 300) };
    }
  });
  return { sites, more: Math.max(0, names.length - 40) };
}

/** 业务库的试一下：{ domain } 只试这一个站（刚存的），不给就全试 */
export async function testDb({ domain } = {}) {
  const s = dbSource();
  let result;
  if (s.from === 'own') {
    const only = domain ? String(domain).trim().toLowerCase() : null;
    const sites = await testOwnDb(only);
    const have = new Set(Object.keys(dbSites(KEYS.db)));
    const ok = sites.some((x) => x.ok);
    result = {
      ok,
      error: ok ? null : sites[0]?.error || '一个站都没连上',
      sites,
      // 站点名单里有、还没接业务库的（暂停的不算）
      missing: only ? [] : registrySites().filter((r) => r.status !== 'paused' && !have.has(r.domain)).map((r) => r.domain),
    };
  } else {
    if (!s.file) throw fail('还没接业务库');
    const r = await testScriptDb();
    const ok = r.sites.some((x) => x.ok);
    result = { ok, error: ok ? null : r.error || r.sites[0]?.error || '一个站都没查到', sites: r.sites, more: r.more || 0 };
  }
  const at = new Date().toISOString();
  if (!DEMO()) remember('db', 'test', { at, ok: Boolean(result.ok), error: result.error ? clean(result.error) : null });
  return { ...result, at };
}

// ---------- GA4 ----------

function gscKey() {
  try {
    const k = parseGscKey(fs.readFileSync(process.env.JOT_GSC_KEY || KEYS.gsc, 'utf8'));
    return { client_email: k.client_email, project_id: k.project_id || null };
  } catch {
    return null;
  }
}

/** 卡片：GA4 和 Google 搜索共用服务账号，没传那个就接不了；接没接上看上次试的结果 */
export function ga4Card(state) {
  const s = ga4Source();
  const st = state.ga4 || {};
  const out = { from: s.from, file: s.file ? tilde(s.file) : null, test: st.test || null };
  if (s.from !== 'own') {
    out.readonly = true;
    out.status = !s.file || !exists(s.file) ? 'off' : st.test?.ok === false ? 'error' : 'on';
    return out;
  }
  const k = gscKey();
  out.configured = Boolean(k);
  if (k) Object.assign(out, k);
  out.status = !k ? 'off' : st.test?.ok ? 'on' : st.test?.ok === false ? 'error' : 'off';
  return out;
}

const PROBE = 30;
const yesterdayUsers = { dateRanges: [{ startDate: 'yesterday', endDate: 'yesterday' }], metrics: [{ name: 'activeUsers' }] };

/** GA4 的试一下：服务账号能读哪些媒体资源、按数据流的网址对上了哪些站，每个取一下昨天的活跃用户 */
export async function testGa4() {
  const s = ga4Source();
  if (!s.file) throw fail('先在上面 Google 搜索那一步上传服务账号的 JSON，GA4 用同一个');
  const key = s.from === 'own' ? gscKey() : null;
  const who = key?.client_email || '服务账号的邮箱';
  const live = registrySites().filter((r) => r.status !== 'paused').map((r) => r.domain);
  let result;
  try {
    clearGa4Cache();
    const { properties } = await ga4Properties({ fresh: true });
    if (!properties.length) {
      result = { ok: false, error: `服务账号还读不到任何 GA4 媒体资源：在 GA4 → 管理 → 账号访问权限管理，把 ${who} 加成“查看者”`, properties: [], missing: live };
    } else {
      const probe = properties.slice(0, PROBE);
      const res = await runCalls(probe.map((p) => ({ property: p.property, kind: 'report', body: yesterdayUsers })));
      const props = properties.map((p, i) => {
        const x = { site: p.site, property: p.property, name: p.name, account_name: p.account_name, domains: p.domains.slice(0, 5), registered: p.status !== 'unlisted' };
        const r = res[i];
        if (r?.ok) x.users = Number(r.data?.rows?.[0]?.metricValues?.[0]?.value) || 0;
        else if (r) x.error = clean(r.error, 300);
        return x;
      });
      const have = new Set(properties.map((p) => p.site));
      const ok = props.some((p) => p.users !== undefined);
      result = {
        ok,
        error: ok ? null : props.find((p) => p.error)?.error || '一个媒体资源都没读到',
        properties: props.slice(0, 100),
        more: Math.max(0, props.length - 100),
        missing: live.filter((d) => !have.has(d)),
      };
    }
  } catch (e) {
    if (e.status === 409) throw e;
    result = { ok: false, error: clean(e.message), properties: [], missing: [] };
  }
  const at = new Date().toISOString();
  if (!DEMO()) remember('ga4', 'test', { at, ok: Boolean(result.ok), error: result.error ? clean(result.error) : null });
  return { ...result, client_email: key?.client_email || null, at };
}
