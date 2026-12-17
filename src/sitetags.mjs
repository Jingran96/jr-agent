// 站点标签：模板（ShipAny / MkSaaS）、支付（Creem / Stripe / Dodo…）、语言、品类。
// 站点档案（在哪见 src/connect-files.mjs）里写了的为准。没写的：语言照代码现读；支付、品类只给建议（jot sites），jr-agent 不改档案。
//
// 支付为什么要档案写：ShipAny 的仓库里 Creem、Stripe 的包都装着，真正用哪家是后台设置里选的（存在数据库 configs 表），
// 代码里看不出来。建议按这个顺序找：线上 /api/config/public（ShipAny 新版公开给前端的设置）→ 本地 .env → package.json。
import fs from 'node:fs';
import path from 'node:path';
import { registrySites } from './registry.mjs';

export const TEMPLATE_CN = { shipany: 'ShipAny', mksaas: 'MkSaaS' };
export const PAY_CN = { creem: 'Creem', stripe: 'Stripe', dodo: 'Dodo', paypal: 'PayPal', alipay: '支付宝', wechat: '微信支付' };
export const templateFamily = (t) => (/shipany/i.test(t || '') ? 'shipany' : /mksaas/i.test(t || '') ? 'mksaas' : null);

const LOCALE = /^[a-z]{2,3}(-[a-z0-9]{2,4})?$/i;
const read = (f) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return null;
  }
};

/** 从 { 开始找到配对的 }，返回中间的文字 */
function block(text, at) {
  const open = text.indexOf('{', at);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i);
  }
  return '';
}
/** 对象最外一层的键（en: …、'zh-CN': …），里面嵌套的不算 */
function topKeys(body) {
  const keys = [];
  let depth = 0;
  for (const m of body.matchAll(/[{}]|(?:^|[\s,])['"]?([a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,4})?)['"]?\s*:/g)) {
    if (m[0] === '{') depth++;
    else if (m[0] === '}') depth--;
    else if (depth === 0 && LOCALE.test(m[1])) keys.push(m[1]);
  }
  return keys;
}

/** 代码里配了哪些语言：ShipAny 的 src/config/locale/index.ts，MkSaaS 的 src/config/website.tsx。认不出来是 null */
export function codeLocales(dir) {
  if (!dir) return null;
  const ship = read(path.join(dir, 'src/config/locale/index.ts'));
  if (ship) {
    const lit = ship.match(/export\s+const\s+locales\b[^=]*=\s*\[([^\]]*)\]/);
    if (lit) {
      const list = [...lit[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]).filter((x) => LOCALE.test(x));
      if (list.length) return [...new Set(list)];
    }
    if (/export\s+const\s+locales\b[^=]*=\s*Object\.keys\(\s*localeNames\s*\)/.test(ship)) {
      const at = ship.search(/\blocaleNames\b[^=]*=/);
      const list = at >= 0 ? topKeys(block(ship, at)) : [];
      if (list.length) return [...new Set(list)];
    }
  }
  const mk = read(path.join(dir, 'src/config/website.tsx'));
  if (mk) {
    const i18n = mk.search(/\bi18n\s*:/);
    const at = i18n >= 0 ? mk.indexOf('locales', i18n) : -1;
    const list = at >= 0 ? topKeys(block(mk, at)) : [];
    if (list.length) return [...new Set(list)];
  }
  return null;
}

/** 这个站现在的标签：档案写了的为准，语言没写就读代码。只读本地文件，不联网 */
export function siteTags(site) {
  if (!site) return null;
  const family = templateFamily(site.template);
  let locales = site.locales;
  let localesFrom = locales ? 'registry' : null;
  if (!locales && !site.localeCount) {
    const code = codeLocales(site.dir);
    if (code) [locales, localesFrom] = [code, 'code'];
  }
  return {
    template: family,
    template_raw: site.template || null,
    payment: site.payment, // null 是档案没写（不知道），[] 是写了没有收款
    locales: locales || null,
    locale_count: locales ? locales.length : site.localeCount || null,
    locales_from: localesFrom || (site.localeCount ? 'registry' : null),
    category: site.category || null,
  };
}

/** 标签写成一行短字，全景页标题下面用：ShipAny · Stripe · 5 种语言 · 3D */
export function tagsLine(t) {
  if (!t) return [];
  return [
    t.template ? TEMPLATE_CN[t.template] : ['blank', 'other'].includes(t.template_raw) ? null : t.template_raw,
    t.payment ? (t.payment.length ? t.payment.map((p) => PAY_CN[p] || p).join(' + ') : '不收款') : null,
    t.locale_count ? `${t.locale_count} 种语言` : null,
    t.category,
  ].filter(Boolean);
}

// ---------- 建议（jot sites 用）----------

const ENV_FILES = ['.env.production', '.env.production.local', '.env', '.env.local'];
const PAY_KEYS = [['creem', /^CREEM_(API_KEY|SECRET_KEY)$/], ['stripe', /^STRIPE_SECRET_KEY$/], ['dodo', /^DODO_(API_KEY|PAYMENTS_API_KEY)$/], ['paypal', /^PAYPAL_CLIENT_SECRET$/]];

/** 本地 .env 里的支付：DEFAULT_PAYMENT_PROVIDER 的值，或者哪家的密钥填了。只看有没有值，不读出密钥 */
export function envPayment(dir) {
  if (!dir) return null;
  let def = null;
  const filled = new Set();
  for (const f of ENV_FILES) {
    const text = read(path.join(dir, f));
    if (!text) continue;
    for (const line of text.split('\n')) {
      const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*["']?([^"'#\s]*)/);
      if (!m || !m[2]) continue;
      if (m[1] === 'DEFAULT_PAYMENT_PROVIDER' && /^[a-z]{3,12}$/.test(m[2]) && !def) def = m[2];
      for (const [p, re] of PAY_KEYS) if (re.test(m[1])) filled.add(p);
    }
  }
  if (def) return { payment: [def], from: '.env 的 DEFAULT_PAYMENT_PROVIDER' };
  if (filled.size === 1) return { payment: [...filled], from: '.env 里只填了这家的密钥' };
  if (filled.size > 1) return { payment: [...filled], from: '.env 里几家的密钥都填了，默认哪家要看后台', unsure: true };
  return null;
}

/** 线上 ShipAny 公开的设置：默认支付方式和开着的几家。旧版没有这个接口，返回 null */
export async function livePayment(domain, { timeoutMs = 8000 } = {}) {
  try {
    const r = await fetch(`https://${domain}/api/config/public`, { signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'jot-sites/1.0', accept: 'application/json' } });
    if (!r.ok || !/json/.test(r.headers.get('content-type') || '')) return null;
    const j = await r.json();
    const d = j?.data && typeof j.data === 'object' ? j.data : j;
    const on = Object.keys(PAY_CN).filter((p) => String(d?.[`${p}_enabled`]) === 'true');
    const def = /^[a-z]{3,12}$/.test(d?.default_payment_provider || '') ? d.default_payment_provider : null;
    if (!def && !on.length) return null;
    return { payment: def ? [def, ...on.filter((p) => p !== def)] : on, from: '线上 /api/config/public（后台设置）' };
  } catch {
    return null;
  }
}

// 品类按名字里的词猜：先看域名和项目名，都对不上再看模型名（imgacme-2 也挂着视频模型，按模型猜会猜成视频）。只是建议；
// 名字里看不出来的站，在站点档案里直接写 category
const CATEGORY = [
  ['3D', /3d|stl|tripo|hunyuan/i],
  ['提示词', /prompts?\b|prompts?\./i],
  ['MCP', /mcp/i],
  ['视频', /video|seedance|kling|veo|sora|\bwan-?\d|hailuo|minimax|magi-?\d|shorts|clip|movie|film/i],
  ['图片', /image|img|banana|seedream|flux|gpt-?image|imagen/i],
];
export function guessCategory(site) {
  const by = (text) => CATEGORY.find(([, re]) => re.test(text))?.[0] || null;
  return by([site.domain, ...(site.aliases || []), site.project].filter(Boolean).join(' '))
    || by([...Object.keys(site.models || {}), ...Object.values(site.models || {})].join(' '));
}

const same = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());

/**
 * 每个站：档案里现在写的、建议写的、建议从哪来。只读：不改档案，联网只是 GET 自己站的公开设置（offline 就不连）。
 * todo 是档案里还缺、而且有建议的字段，写成 sites.json 里的样子。语言不进 todo：每次照代码现读，写进档案反倒会过时
 */
export async function suggestTags({ offline = false, sites = registrySites() } = {}) {
  return Promise.all(sites.map(async (s) => {
    const now = siteTags(s);
    const fam = now.template;
    let pay = null;
    if (fam === 'shipany' && !offline && s.status !== 'paused') pay = await livePayment(s.domain);
    if (!pay) pay = envPayment(s.dir);
    const code = codeLocales(s.dir);
    const cat = guessCategory(s);
    const todo = {};
    if (!s.payment && pay && !pay.unsure) todo.payment = pay.payment;
    if (!s.category && cat) todo.category = cat;
    return {
      domain: s.domain,
      status: s.status,
      template: fam,
      template_raw: s.template || null,
      payment: { now: s.payment, suggest: pay?.payment || null, from: pay?.from || null, unsure: Boolean(pay?.unsure), differs: Boolean(s.payment && pay && !same(s.payment, pay.payment)) },
      locales: { now: s.locales || null, code, differs: Boolean(s.locales && code && !same(s.locales, code)) },
      category: { now: s.category || null, guess: cat },
      todo,
    };
  }));
}
