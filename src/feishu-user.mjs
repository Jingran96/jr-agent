// 飞书“用户身份”：回信用。飞书的发信接口只认 user_access_token（应用身份只能读邮件），
// 所以要用户本人授权一次：设备码登录，jr-agent 给一个飞书的链接，你在浏览器里点“授权”就好，不用配回调地址。
// 拿到的 token 存在 ~/.config/feishu-mail/user-token.json（权限 600），不进 data/、不进 git，也不发给页面。
//
// 只申请两项：发送邮件（mail:user_mailbox.message:send）和续期（offline_access）。
// access token 2 小时过期，用 refresh token 换新的（每换一次 refresh token 也跟着换）；
// refresh token 大约 7 天过期，服务开着时每 6 小时看一次，快到期就提前换，免得一周没发信就要重新授权。
// 测试时（JOT_DATA 或 JOT_AICODING 指到临时目录）不碰真实凭证，除非用 JOT_FEISHU_APP、JOT_FEISHU_TOKEN 明确指定。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SEND_SCOPE = 'mail:user_mailbox.message:send';
const SCOPE = `${SEND_SCOPE} offline_access`;
const EARLY = 2 * 60_000; // access token 还剩 2 分钟就换
const KEEP = 2 * 86_400_000; // refresh token 还剩 2 天就提前换

const bad = (msg, status = 400, extra = {}) => Object.assign(new Error(msg), { status, ...extra });
const testing = () => process.env.JOT_DATA || process.env.JOT_AICODING;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms).unref?.());

export function appFile() {
  if (process.env.JOT_FEISHU_APP) return process.env.JOT_FEISHU_APP;
  if (testing()) return null;
  return path.join(os.homedir(), '.config/feishu-mail/app.json');
}

export function tokenFile() {
  if (process.env.JOT_FEISHU_TOKEN) return process.env.JOT_FEISHU_TOKEN;
  if (testing()) return null;
  return path.join(os.homedir(), '.config/feishu-mail/user-token.json');
}

/** 飞书应用的凭证（读邮件用的同一个应用）。base 是开放平台，accounts 是授权页所在的域名 */
export function feishuApp() {
  const f = appFile();
  if (!f) throw bad('没有配置飞书应用', 404);
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    throw bad('读不到飞书应用的配置 ~/.config/feishu-mail/app.json', 404);
  }
  if (!cfg?.app_id || !cfg?.app_secret) throw bad('飞书应用的配置里缺 app_id 或 app_secret', 404);
  const base = String(cfg.base || 'https://open.feishu.cn').replace(/\/+$/, '');
  const accounts = String(cfg.accounts || base.replace('://open.', '://accounts.')).replace(/\/+$/, '');
  return { id: String(cfg.app_id), secret: String(cfg.app_secret), base, accounts };
}

function readToken() {
  const f = tokenFile();
  if (!f) return null;
  try {
    const t = JSON.parse(fs.readFileSync(f, 'utf8'));
    return t?.access_token ? t : null;
  } catch {
    return null;
  }
}

function writeToken(t) {
  const f = tokenFile();
  if (!f) throw bad('没有地方存飞书授权', 500);
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(t, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, f);
  fs.chmodSync(f, 0o600);
}

function tokenRow(j, prev = {}) {
  const now = Date.now();
  return {
    access_token: String(j.access_token),
    expires_at: now + (Number(j.expires_in) || 7200) * 1000,
    refresh_token: j.refresh_token ? String(j.refresh_token) : '',
    refresh_expires_at: j.refresh_token ? now + (Number(j.refresh_token_expires_in) || 604_800) * 1000 : 0,
    scope: String(j.scope || prev.scope || ''),
    user: prev.user || null,
    at: new Date(now).toISOString(),
  };
}

async function postForm(url, form, headers = {}) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(20_000),
  });
  let j = {};
  try {
    j = await r.json();
  } catch {}
  return { status: r.status, j: j || {} };
}

const tokenUrl = (app) => `${app.base}/open-apis/authen/v2/oauth/token`;
const why = (j, status) => String(j.error_description || j.error || j.msg || `HTTP ${status}`).slice(0, 200);

/** 授权的是谁（名字、企业邮箱），页面上显示“以谁的身份发” */
async function whoami(app, token) {
  const r = await fetch(`${app.base}/open-apis/authen/v1/user_info`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  const j = await r.json().catch(() => ({}));
  if (j.code !== 0) return null;
  const d = j.data || {};
  return { name: String(d.name || d.en_name || '').slice(0, 80), email: String(d.enterprise_email || d.email || '').slice(0, 200) };
}

// ---------- 设备码授权 ----------
let pending = null; // { device_code, url, user_code, expires_at, interval, error }

const pendingView = (p) => (p ? { url: p.url, user_code: p.user_code, expires_at: p.expires_at } : null);

/** 开始授权：返回飞书的授权链接。后台每隔几秒问一次飞书，用户点了“授权”就存下 token，调 onChange */
export async function startAuth({ onChange } = {}) {
  const app = feishuApp();
  const basic = Buffer.from(`${app.id}:${app.secret}`).toString('base64');
  const { status, j } = await postForm(`${app.accounts}/oauth/v1/device_authorization`, { client_id: app.id, scope: SCOPE }, { authorization: `Basic ${basic}` });
  const url = String(j.verification_uri_complete || j.verification_uri || '');
  if (status >= 400 || j.error || !j.device_code || !/^https:\/\//.test(url)) throw bad(`飞书没给授权链接：${why(j, status)}`, 502);
  const run = {
    device_code: String(j.device_code),
    url,
    user_code: String(j.user_code || ''),
    expires_at: Date.now() + (Number(j.expires_in) || 240) * 1000,
    interval: Math.max(1, Number(j.interval) || 5),
    error: '',
  };
  pending = run;
  poll(app, run, onChange).catch(() => {});
  return pendingView(run);
}

async function poll(app, run, onChange) {
  const fail = (msg) => {
    if (pending !== run) return;
    run.error = msg;
    run.expires_at = 0;
    onChange?.();
  };
  while (pending === run && Date.now() < run.expires_at) {
    await sleep(run.interval * 1000);
    if (pending !== run) return;
    let r;
    try {
      r = await postForm(tokenUrl(app), { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: run.device_code, client_id: app.id, client_secret: app.secret });
    } catch {
      continue; // 网络抖一下，下一轮再问
    }
    const err = r.j.error;
    if (!err && r.j.access_token) {
      const row = tokenRow(r.j);
      row.user = await whoami(app, row.access_token).catch(() => null);
      writeToken(row);
      if (pending === run) pending = null;
      onChange?.();
      return;
    }
    if (err === 'authorization_pending') continue;
    if (err === 'slow_down') {
      run.interval = Math.min(run.interval + 5, 60);
      continue;
    }
    if (err === 'access_denied') return fail('你在飞书里点了拒绝，没有授权');
    if (err === 'expired_token' || err === 'invalid_grant') return fail('授权链接过期了，重新点一次“连接飞书发信”');
    return fail(`飞书授权没成功：${why(r.j, r.status)}`);
  }
  fail('授权链接过期了，重新点一次“连接飞书发信”');
}

// ---------- 用 token ----------
let refreshing = null;

/** 用 refresh token 换一组新的。同一时间只换一次（refresh token 用一次就作废） */
function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const t = readToken();
    if (!t) throw bad('还没连接飞书发信：先点“连接飞书发信”授权一次', 401, { code: 'auth' });
    if (!t.refresh_token || !(t.refresh_expires_at > Date.now())) throw bad('飞书授权过期了：重新点“连接飞书发信”授权一次', 401, { code: 'auth' });
    const app = feishuApp();
    const r = await postForm(tokenUrl(app), { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: app.id, client_secret: app.secret });
    if (r.j.error || !r.j.access_token) {
      if (/invalid_grant|expired|revoked/i.test(String(r.j.error || ''))) writeToken({ ...t, refresh_token: '', refresh_expires_at: 0, expires_at: Math.min(t.expires_at, Date.now()) });
      throw bad(`飞书授权续不上了（${why(r.j, r.status)}）：重新点“连接飞书发信”授权一次`, 401, { code: 'auth' });
    }
    const row = tokenRow(r.j, t);
    writeToken(row);
    return row;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** 发信要用的 user_access_token；快过期就先换。force：飞书说 token 失效了，强制换一次 */
export async function userToken({ force = false } = {}) {
  const t = readToken();
  if (!t) throw bad('还没连接飞书发信：先点“连接飞书发信”授权一次', 401, { code: 'auth' });
  if (!force && t.expires_at - Date.now() > EARLY) return t.access_token;
  return (await refresh()).access_token;
}

/** refresh token 快到期了就提前换（服务开着时定时调） */
export async function keepAlive() {
  const t = readToken();
  if (!t?.refresh_token) return false;
  const left = t.refresh_expires_at - Date.now();
  if (left <= 0 || left > KEEP) return false;
  await refresh();
  return true;
}

/** 页面上显示的状态。不含任何 token */
export function authStatus() {
  let configured = true;
  try {
    feishuApp();
  } catch {
    configured = false;
  }
  const now = Date.now();
  const t = configured ? readToken() : null;
  const alive = !!t && (t.expires_at > now || (!!t.refresh_token && t.refresh_expires_at > now));
  const live = pending && !pending.error && pending.expires_at > now ? pending : null;
  return {
    configured,
    connected: alive,
    can_send: alive && (!t.scope || t.scope.split(/\s+/).includes(SEND_SCOPE)),
    user: alive ? t.user || null : null,
    until: alive ? Math.max(t.expires_at, t.refresh_expires_at || 0) : null,
    pending: pendingView(live),
    error: pending?.error || null,
  };
}

/** 断开：删掉本机存的授权。飞书那边 2 小时内自然过期 */
export function disconnect() {
  pending = null;
  const f = tokenFile();
  if (f) fs.rmSync(f, { force: true });
  return authStatus();
}

/**
 * 以用户身份调飞书开放平台的接口，带上 token。飞书说 token 失效（99991668、99991677）就换一次再试；
 * 发信带了 dedupe_key，重试也不会发两封。返回 { status, j }
 */
export async function userFetch(pathname, { method = 'GET', body } = {}) {
  const app = feishuApp();
  const call = async (token) => {
    const r = await fetch(`${app.base}${pathname}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
      body: body == null ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, j: j || {} };
  };
  let r = await call(await userToken());
  if (r.j.code === 99991668 || r.j.code === 99991677) r = await call(await userToken({ force: true }));
  return r;
}
