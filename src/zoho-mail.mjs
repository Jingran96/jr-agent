// Zoho 发信：客服邮件里 Zoho 的邮箱（mailboxes.provider 是 zoho）回信走这里，飞书的公共邮箱还是走 feishu-user.mjs。
// 凭证和 Zoho 归档脚本（~/.config/zoho-mail/mail-archive.mjs）共用 ~/.config/zoho-mail/：
// - app.json：Zoho API Console 的 Self Client（client_id、client_secret，accounts / api 是哪个区的地址）
// - token.json：refresh_token（Self Client 的不过期）和 access_token（一小时，快到期用 refresh_token 换，存回去）
// 授权只开了读信和 ZohoMail.messages.CREATE（发信、回信），删不了信、改不了信。token 不进 data/、不进 git、不发给页面。
// 授权失效了（Zoho 那边撤销、换了账号）要在 API Console 重新生成授权码换一次，页面上没有“连接”按钮。
// 测试时（JOT_DATA 或 JOT_AICODING 指到临时目录）不碰真实凭证，除非用 JOT_ZOHO_DIR 明确指定。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const bad = (msg, status = 400, extra = {}) => Object.assign(new Error(msg), { status, ...extra });
const testing = () => process.env.JOT_DATA || process.env.JOT_AICODING;
const EARLY = 5 * 60_000; // 离过期不到 5 分钟就先换

export function zohoDir() {
  if (process.env.JOT_ZOHO_DIR) return process.env.JOT_ZOHO_DIR;
  if (testing()) return null;
  return path.join(os.homedir(), '.config/zoho-mail');
}

const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};

function zohoApp() {
  const dir = zohoDir();
  const app = dir && readJson(path.join(dir, 'app.json'));
  if (!app?.client_id || !app?.client_secret) throw bad('没有 Zoho 的凭证（~/.config/zoho-mail/app.json）', 503, { code: 'config' });
  return { ...app, accounts: app.accounts || 'https://accounts.zoho.com', api: app.api || 'https://mail.zoho.com' };
}

const tokenFile = () => path.join(zohoDir(), 'token.json');
let lastError = null;

/** 页面上显示的状态。不含任何 token */
export function zohoStatus() {
  let app = null;
  try {
    app = zohoApp();
  } catch {}
  const t = app ? readJson(tokenFile()) : null;
  return { configured: !!app, connected: !!t?.refresh_token && !lastError, error: lastError };
}

let refreshing = null;
async function refresh() {
  refreshing ||= (async () => {
    const app = zohoApp();
    const t = readJson(tokenFile());
    if (!t?.refresh_token) throw bad('Zoho 还没授权：要在 Zoho API Console 的 Self Client 生成授权码换一次', 401, { code: 'auth' });
    const r = await fetch(`${app.accounts}/oauth/v2/token`, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: app.client_id, client_secret: app.client_secret, refresh_token: t.refresh_token }),
      signal: AbortSignal.timeout(30_000),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.access_token) {
      // invalid_code：refresh token 被撤销了，只能重新授权；别的（限频、网络）下次再试
      if (j.error === 'invalid_code' || j.error === 'invalid_client') lastError = 'Zoho 授权失效了：要在 Zoho API Console 重新生成授权码换一次';
      throw bad(lastError || `Zoho 换不到 access token：${String(j.error || `HTTP ${r.status}`).slice(0, 100)}`, 401, { code: 'auth' });
    }
    lastError = null;
    // 归档脚本可能刚换过、写过：在最新的文件上改，别把它的覆盖掉
    const next = { ...(readJson(tokenFile()) || t), access_token: j.access_token, expires_at: Date.now() + (Number(j.expires_in) || 3600) * 1000, refreshed_at: new Date().toISOString() };
    const tmp = `${tokenFile()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, tokenFile());
    return next.access_token;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function accessToken({ force = false } = {}) {
  zohoApp();
  const t = readJson(tokenFile());
  if (!t?.refresh_token) throw bad('Zoho 还没授权：要在 Zoho API Console 的 Self Client 生成授权码换一次', 401, { code: 'auth' });
  if (!force && t.access_token && Number(t.expires_at) - Date.now() > EARLY) return t.access_token;
  return refresh();
}

/**
 * 调 Zoho Mail 的接口。Zoho 说 token 失效（401）就换一次再试：401 是没收下这次请求，重试不会发两封。
 * 返回 { status, j }
 */
export async function zohoFetch(pathname, { method = 'GET', body } = {}) {
  const app = zohoApp();
  const call = async (token) => {
    const r = await fetch(`${app.api}${pathname}`, {
      method,
      headers: { authorization: `Zoho-oauthtoken ${token}`, 'content-type': 'application/json; charset=utf-8', accept: 'application/json' },
      body: body == null ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, j: j || {} };
  };
  let r = await call(await accessToken());
  if (r.status === 401) r = await call(await accessToken({ force: true }));
  return r;
}

const ZOHO_ERR = {
  INVALID_OAUTHSCOPE: 'Zoho 授权里没有发信权限：重新生成授权码时要带上 ZohoMail.messages.CREATE',
  INVALID_OAUTHTOKEN: 'Zoho 授权失效了：要在 Zoho API Console 重新生成授权码换一次',
  INVALID_FROM_ADDRESS: 'Zoho 不让用这个地址发信：在 Zoho 邮箱设置里确认它能“发件人”',
  URL_RULE_NOT_CONFIGURED: 'Zoho 的接口地址不对（区域不对？）',
  MAIL_SEND_LIMIT_EXCEEDED: '今天用 Zoho 发的信到上限了',
};

const headerSafe = (s) => String(s ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim();

/**
 * 回一封信。不用 Zoho 的“回复这封信”接口（action=reply）：它会自己在后面再贴一遍原信，引用头按账号的语言写
 * （“On 周一, 31 8月 2026 … wrote”），和我们拼的英文引用叠成两份。
 * 改用发信接口（POST /api/accounts/{账号}/messages）带上 inReplyTo / refHeader（文档写在“存草稿”那页，同一个地址，
 * 2026-11-28 实测发信也认），客户那边一样串在原来的会话里。
 * html 是拼好的正文（转义过的文字 + 客户最后一封信的引用）。返回 { message_id }
 */
export async function zohoReply({ account, from, fromName = '', to, subject, html, inReplyTo = '', references = '' }) {
  if (!/^\d{5,30}$/.test(String(account || ''))) throw bad('Zoho 的账号编号不对，同步一下再回');
  const name = headerSafe(fromName).replace(/["\\<>]/g, '');
  const body = {
    fromAddress: name ? `"${name}" <${headerSafe(from)}>` : headerSafe(from),
    toAddress: headerSafe(to),
    subject: headerSafe(subject),
    content: html,
    mailFormat: 'html',
  };
  if (inReplyTo) body.inReplyTo = headerSafe(inReplyTo);
  if (references) body.refHeader = headerSafe(references);
  const r = await zohoFetch(`/api/accounts/${account}/messages`, { method: 'POST', body });
  const code = Number(r.j?.status?.code);
  if (r.status >= 200 && r.status < 300 && (code === 200 || code === 201 || !code)) {
    return { message_id: String(r.j?.data?.messageId || r.j?.data?.messageid || '') };
  }
  const ec = String(r.j?.data?.errorCode || '');
  const msg = ZOHO_ERR[ec] || `Zoho 没发出去：${String(r.j?.data?.moreInfo || r.j?.status?.description || `HTTP ${r.status}`).slice(0, 200)}${ec ? `（${ec}）` : ''}`;
  throw bad(msg, r.status >= 400 && r.status < 600 ? (r.status === 401 ? 401 : r.status) : 502, { code: ec || r.status });
}
