#!/usr/bin/env node
/**
 * Google Analytics 4（只读）
 *
 * 用服务账号的只读权限（analytics.readonly）调 GA4 的 Admin API（列媒体资源）和 Data API（出报表），改不了任何设置。
 * jr-agent 的流量页（切到 GA4 时）靠 src/ga4.mjs 调这个脚本（单独一个进程，查完就退）。
 *
 * 密钥：和 Google 搜索共用“接数据”页上传的服务账号 JSON（data/connect/gsc-service-account.json），只在本机读，不输出。
 * 要先在同一个 Google Cloud 项目里启用 Google Analytics Admin API 和 Google Analytics Data API，
 * 再在每个 GA4 账号的 管理 → 账号访问权限管理 里把服务账号的邮箱加成“查看者”。
 *
 * 用法（输出和原来的 ~/.config/ga4/ga4-stats.mjs 一样）：
 *   node connectors/ga4-stats.mjs list
 *       → { properties: [{ account, account_name, property, name, time_zone, currency, domains: [...] }], authuser }
 *   node connectors/ga4-stats.mjs run < calls.json
 *       calls.json 是 { "calls": [{ "property": "123", "kind": "batch" | "report" | "realtime", "body": {...} }] }，最多 20 个
 *       → { results: [{ ok: true, data } | { ok: false, error }] }，顺序和 calls 一样
 *
 * 环境变量：
 *   JOT_GSC_KEY           服务账号 JSON（默认 data/connect/gsc-service-account.json）
 *   JOT_GOOGLE_TOKEN_URL、JOT_GA4_ADMIN_API、JOT_GA4_DATA_API  测试时换成本机的假服务器
 */
import { statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { keyFile, makeJwt, readKey, tokenUrl } from './gsc-archive.mjs';

export const SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
const adminBase = () => (process.env.JOT_GA4_ADMIN_API || 'https://analyticsadmin.googleapis.com/v1beta').replace(/\/+$/, '');
const dataBase = () => (process.env.JOT_GA4_DATA_API || 'https://analyticsdata.googleapis.com/v1beta').replace(/\/+$/, '');
const KINDS = { batch: 'batchRunReports', report: 'runReport', realtime: 'runRealtimeReport' };
const MAX_CALLS = 20;
const PARALLEL = 4;

/** 写给人看的错 */
export class Ga4StatsError extends Error {}
const fail = (msg) => {
  throw new Ga4StatsError(msg);
};

export const ADMIN_API_URL = 'https://console.cloud.google.com/apis/library/analyticsadmin.googleapis.com';
export const DATA_API_URL = 'https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com';

const plain = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

/** Google 的报错 → 一句能照着办的话 */
export function explainGa4(status, body) {
  const desc = plain(body?.error_description || body?.error?.message || (typeof body?.error === 'string' ? body.error : ''));
  const disabled = /has not been used|is disabled|SERVICE_DISABLED|accessNotConfigured/i.test(desc);
  if (disabled && /analyticsadmin|Admin API/i.test(desc)) return '这个 Google Cloud 项目还没启用 Google Analytics Admin API：在 Google Cloud 的 API 库里搜它，点“启用”，等一两分钟再试';
  if (disabled && /analyticsdata|Data API/i.test(desc)) return '这个 Google Cloud 项目还没启用 Google Analytics Data API：在 Google Cloud 的 API 库里搜它，点“启用”，等一两分钟再试';
  if (disabled) return `这个 Google Cloud 项目还有 API 没启用：${desc}`;
  if (/invalid_grant|Invalid JWT/i.test(`${body?.error || ''} ${desc}`)) return `密钥被拒了（${desc || status}）：可能已经在 Google Cloud 里删掉了，或者电脑时间不准。重新建一个 JSON 密钥上传`;
  if (status === 403 && /permission/i.test(desc)) return `服务账号没有这个媒体资源的权限（403）：在 GA4 → 管理 → 账号访问权限管理 把它加成“查看者”`;
  if (status === 429) return '查询太频繁，被限流了（429），过一会再试';
  return `GA4 ${status}：${desc || '查询失败'}`;
}

/** 本机连 Google 偶尔整段断（代理），网络错和 429 / 5xx 退避重试几次 */
async function call(url, init) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(25_000) });
    } catch (e) {
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt));
        continue;
      }
      throw new Ga4StatsError(`连不上 Google（${e.cause?.code || e.name}）`);
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
      continue;
    }
    return res;
  }
}

/** 换访问令牌：只发到 Google 的地址（不认密钥文件里的 token_uri） */
export async function token(key = readKey(keyFile())) {
  const res = await call(tokenUrl(), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: makeJwt(key, { scope: SCOPE }) }),
  });
  const j = await res.json().catch(() => ({}));
  if (!j.access_token) fail(`拿不到 Google 的访问令牌：${explainGa4(res.status, j)}`);
  return j.access_token;
}

async function getJson(url, tok, body) {
  const res = await call(url, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${tok}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Ga4StatsError(explainGa4(res.status, j));
  return j;
}

async function pool(items, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

const hostOf = (uri) => {
  try {
    return new URL(uri).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
};

/** 服务账号能读的媒体资源，带时区、币种和数据流的域名 */
export async function list() {
  const tok = await token();
  const admin = adminBase();
  const accounts = [];
  let page = '';
  do {
    const j = await getJson(`${admin}/accountSummaries?pageSize=200${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`, tok);
    accounts.push(...(j.accountSummaries || []));
    page = j.nextPageToken || '';
  } while (page);
  const props = accounts.flatMap((a) => (a.propertySummaries || []).map((p) => ({
    account: String(a.account || '').replace('accounts/', ''),
    account_name: a.displayName || '',
    property: String(p.property || '').replace('properties/', ''),
    name: p.displayName || '',
  }))).filter((p) => /^\d{1,15}$/.test(p.property));
  const full = await pool(props, async (p) => {
    const [info, streams] = await Promise.all([
      getJson(`${admin}/properties/${p.property}`, tok).catch(() => ({})),
      getJson(`${admin}/properties/${p.property}/dataStreams?pageSize=50`, tok).catch(() => ({})),
    ]);
    const domains = [...new Set((streams.dataStreams || []).map((s) => hostOf(s.webStreamData?.defaultUri)).filter(Boolean))];
    return { ...p, time_zone: info.timeZone || null, currency: info.currencyCode || null, domains };
  });
  return { properties: full, authuser: null };
}

/** 一次跑几个报表 */
export async function run(calls) {
  if (!Array.isArray(calls) || !calls.length || calls.length > MAX_CALLS) fail(`calls 要是 1 到 ${MAX_CALLS} 个`);
  for (const c of calls) {
    if (!/^\d{1,15}$/.test(String(c?.property ?? ''))) fail('property 只能是数字');
    if (!Object.hasOwn(KINDS, c.kind)) fail('kind 只能是 batch、report、realtime');
    if (!c.body || typeof c.body !== 'object') fail('body 要是对象');
  }
  const tok = await token();
  const data = dataBase();
  const results = await pool(calls, async (c) => {
    try {
      return { ok: true, data: await getJson(`${data}/properties/${c.property}:${KINDS[c.kind]}`, tok, c.body) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  return { results };
}

async function main() {
  const cmd = process.argv[2];
  if (cmd !== 'list' && cmd !== 'run') {
    console.log('用法：ga4-stats.mjs list | run < calls.json');
    process.exitCode = 1;
    return;
  }
  try {
    if (statSync(keyFile()).mode & 0o077) console.error(`提醒：${keyFile()} 别人也能读，建议 chmod 600`);
  } catch {}
  if (cmd === 'list') {
    console.log(JSON.stringify(await list()));
    return;
  }
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  let calls;
  try {
    calls = JSON.parse(input).calls;
  } catch {
    fail('输入要是 JSON：{ "calls": [...] }');
  }
  console.log(JSON.stringify(await run(calls)));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    console.error(String(e?.message || e).replace(/\s+/g, ' ').slice(0, 300));
    process.exitCode = 1;
  });
}
