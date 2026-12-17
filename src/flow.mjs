// 访客流向：一个站这段时间，每个来源 访客 → 没跳出 → 注册 → 生成过 → 付过钱 → 金额。
// 前两步来自 Plausible（按来源的访客、跳出率），后面来自站点库的注册来源（stats_<站>.signup_sources，装了来源记录的站才有）。
// 两边对不齐的地方照实给，不硬凑：
// - Plausible 按站点时区（北京时间）分天，业务库按 UTC，同样“最近 7 天加今天”差 8 小时
// - 访客按次数去重（Plausible 每天换一次识别码），注册按人
// - Plausible 的来源有 utm_source 就用它（chatgpt.com），没有就按引荐站归成 Google、Bing 这类名字；
//   库里存的是 utm_source 和引荐站的域名（去掉 www），这里换成 Plausible 的叫法再对
// - Google 登录、Stripe 付款完跳回来的访问会被 Plausible 算成新的一次来访（来源 Google、checkout.stripe.com），
//   不是拉新：按引荐站查出来，从对应的来源里减掉，减了多少单独给。不用 Plausible 的“引荐站不是”筛选：
//   老接口（v1）的 visit:referrer!=a|b 实际按 ==a|b 算，单个值才对
// - 开始记来源以前注册、又没带 utm 的人分不出来源，单列“没记到来源”
import { listTrafficSites, trafficBreakdown, dayIn } from './traffic.mjs';
import { listSites, optionalStats } from './sites.mjs';
import { registrySites } from './registry.mjs';

export const FLOW_DAYS = [7, 14, 30, 90];
// 登录、付款跳回本站的引荐站：Plausible 里是一次新的来访，但不是从外面来的人
export const RETURN_REFERRERS = ['accounts.google.com', 'checkout.stripe.com', 'billing.stripe.com', 'creem.io', 'www.creem.io', 'checkout.creem.io', 'appleid.apple.com'];
export const UNKNOWN = '(没记到来源)';
export const DIRECT = 'Direct / None';

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const shiftDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

// 引荐站的域名 → Plausible 的来源名（它对常见的搜索引擎、社交站有固定叫法，其余就是域名本身）
const KNOWN = [
  [/(^|\.)google\.[a-z.]+$/, 'Google'],
  [/(^|\.)bing\.com$/, 'Bing'],
  [/(^|\.)baidu\.com$/, 'Baidu'],
  [/(^|\.)yahoo\.[a-z.]+$/, 'Yahoo!'],
  [/(^|\.)yandex\.[a-z.]+$/, 'Yandex'],
  [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo'],
  [/(^|\.)coccoc\.com$/, 'Coccoc'],
  [/(^|\.)naver\.com$/, 'Naver'],
  [/(^|\.)ecosia\.org$/, 'Ecosia'],
  [/(^|\.)(facebook|fb)\.com$/, 'Facebook'],
  [/^(t\.co|twitter\.com|x\.com)$/, 'Twitter'],
  [/(^|\.)reddit\.com$/, 'Reddit'],
  [/(^|\.)youtube\.com$/, 'Youtube'],
  [/(^|\.)linkedin\.com$/, 'LinkedIn'],
];
// AI 助手带来的来源：ChatGPT 的链接带 utm_source=chatgpt.com，别家多半只有引荐站域名。
// gemini.google.com 在上面按 Google 算了（Plausible 也这么算），这里认不出来
const AI_SOURCE = /^(chatgpt\.com|chat\.openai\.com|openai\.com|perplexity\.ai|perplexity|claude\.ai|copilot\.microsoft\.com|copilot\.com|chat\.deepseek\.com|deepseek\.com|grok\.com|you\.com|phind\.com|kimi\.(com|ai)|kimi\.moonshot\.cn|doubao\.com|poe\.com|chat\.mistral\.ai|meta\.ai|chat\.qwen\.ai|tongyi\.aliyun\.com|yuanbao\.tencent\.com|chatgpt|claude|copilot|deepseek|grok|gemini|kimi|doubao)$/i;
/** 这个来源名（Plausible 的叫法）是不是 AI 助手 */
export const isAiSource = (name) => AI_SOURCE.test(String(name || '').trim().replace(/^www\./i, ''));

/** 一个引荐站域名在 Plausible 里叫什么 */
export function sourceName(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^www\./, '');
  if (!h) return DIRECT;
  return KNOWN.find(([re]) => re.test(h))?.[1] || h;
}

/**
 * 库里的 utm_source 换成 Plausible 的叫法。不少 shipany 站链接上没有 utm 时，把引荐站域名（google.com、cn.bing.com）
 * 存进了 utm_source，Plausible 对同一批人叫 Google、Bing，不换两边对不上。像域名的按引荐站的规则换（chatgpt.com 这类
 * 不在已知名单里的原样留着，Plausible 也是这么叫）；和已知名字只差大小写的（google）也换。
 * 真有人把 utm_source 写成 google.com 的会被算进 Google，Plausible 那边是单列的，量很小，不管
 */
export function utmName(utm) {
  const v = String(utm || '').trim();
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v)) return sourceName(v);
  const known = KNOWN.find(([, name]) => name.toLowerCase() === v.toLowerCase());
  return known ? known[1] : v;
}

/** 库里一组注册（signup_sources 的一行）算哪个来源：有 utm_source 用它，没有看引荐站，开始记以前的分不出来 */
export function signupSource(r) {
  const utm = String(r.source || '');
  if (utm && utm !== '(none)') return utmName(utm);
  if (!r.landing_page || r.landing_page === '(unknown)') return UNKNOWN;
  const ref = String(r.referrer || '');
  return !ref || ref === '(none)' ? DIRECT : sourceName(ref);
}

const NUMS = ['signups', 'generators', 'payers', 'paid_orders', 'revenue_cents'];
const blank = (name) => ({ name, visitors: 0, visits: 0, bounce_rate: null, engaged: 0, signups: 0, generators: 0, payers: 0, paid_orders: 0, revenue_cents: 0, traffic: false, tracked: false });

/**
 * 把两边合成一张表：traffic 是 Plausible 按来源的行（bounce_rate 是百分数），signups 是 signup_sources 的行，
 * returns 是登录、付款跳回来的引荐站（Plausible 按引荐站的行），从它们算进的来源里减掉。
 * engaged（没跳出）= 访客 ×（1 − 跳出率）：跳出率按访问算，这里拿来估人数
 */
export function mergeFlow(traffic, signups, returns = []) {
  const by = new Map();
  const get = (name) => {
    if (!by.has(name)) by.set(name, blank(name));
    return by.get(name);
  };
  for (const t of traffic || []) {
    const r = get(String(t.name || DIRECT));
    r.traffic = true;
    r.visitors += Number(t.visitors) || 0;
    r.visits += Number(t.visits) || 0;
    // 同名合并时跳出率按访问次数加权
    const b = t.bounce_rate === null || t.bounce_rate === undefined ? null : Number(t.bounce_rate) / 100;
    if (b !== null) r._bounced = (r._bounced || 0) + b * (Number(t.visits) || 0);
  }
  // 跳回来的访问：引荐站 accounts.google.com 在 Plausible 里算进 Google，checkout.stripe.com 自己一个来源
  for (const t of returns || []) {
    const r = by.get(sourceName(t.name));
    if (!r) continue;
    const visits = Number(t.visits) || 0;
    r.visitors = Math.max(0, r.visitors - (Number(t.visitors) || 0));
    r.visits = Math.max(0, r.visits - visits);
    if (r._bounced !== undefined && t.bounce_rate !== null && t.bounce_rate !== undefined) r._bounced = Math.max(0, r._bounced - (Number(t.bounce_rate) / 100) * visits);
  }
  for (const r of [...by.values()]) if (!r.visits && !r.visitors) by.delete(r.name);
  for (const s of signups || []) {
    const r = get(signupSource(s));
    r.tracked = true;
    for (const k of NUMS) r[k] += Number(s[k]) || 0;
  }
  const rows = [...by.values()].map(({ _bounced, ...r }) => {
    const bounce = r.visits && _bounced !== undefined ? _bounced / r.visits : null;
    return { ...r, bounce_rate: bounce, engaged: bounce === null ? r.visitors : Math.round(r.visitors * (1 - bounce)) };
  });
  // 有访客的按访客排，只有注册的（对不上 Plausible 的来源）排在后面，没记到来源的放最后
  rows.sort((a, b) => (a.name === UNKNOWN) - (b.name === UNKNOWN) || b.visitors - a.visitors || b.signups - a.signups || a.name.localeCompare(b.name));
  const total = blank('合计');
  for (const r of rows) for (const k of ['visitors', 'visits', 'engaged', ...NUMS]) total[k] += r[k];
  return { rows, total };
}

/**
 * 一个站的访客流向。site 是业务库的站点名，domain 是它在 Plausible 里的域名（站点档案的对应）。
 * 没有 Plausible 的站只给注册那一半，没装注册来源的站只给访客那一半，两边都没有报错
 */
export async function siteFlow(site, domain, { days = 7, fresh = false } = {}) {
  const n = Number(days) || 7;
  if (!FLOW_DAYS.includes(n)) throw bad(`天数只能是：${FLOW_DAYS.join('、')}`);
  const plausible = domain ? (await listTrafficSites()).find((s) => s.domain === domain) : null;
  const today = plausible ? dayIn(plausible.timezone) : null;
  const range = today ? { from: shiftDay(today, -n), to: today } : null;
  const [traffic, returns, sources] = await Promise.all([
    plausible ? trafficBreakdown(domain, { period: 'custom', ...range, property: 'source', limit: 300, fresh }).catch((e) => ({ error: e.message })) : { error: domain ? `Plausible 里没有 ${domain}` : '站点档案里没有这个站的域名' },
    plausible ? trafficBreakdown(domain, { period: 'custom', ...range, property: 'referrer', filters: [['is', 'referrer', RETURN_REFERRERS]], limit: 20, fresh }).catch(() => ({ rows: [] })) : { rows: [] },
    // 和数据页一样：这几天加今天（UTC）注册的人
    optionalStats({ site, metric: 'sources', days: n + 1, fresh }),
  ]);
  const back = traffic.error ? [] : returns.rows || [];
  const merged = mergeFlow(traffic.error ? [] : traffic.rows, sources.error ? [] : sources.rows, back);
  return {
    site,
    domain: domain || null,
    days: n,
    traffic: traffic.error ? { error: traffic.error } : { from: range.from, to: range.to, timezone: plausible.timezone },
    // 剔掉的登录、付款跳回来的访问
    returns: back.map((r) => ({ name: r.name, source: sourceName(r.name), visitors: Number(r.visitors) || 0, visits: Number(r.visits) || 0 })),
    signups: sources.error ? { error: sources.error, missing: Boolean(sources.missing) } : { days: n + 1, since: shiftDay(new Date().toISOString().slice(0, 10), -n) },
    ...merged,
    fetched_at: new Date().toISOString(),
  };
}

/** 给 Agent 的文字：每个来源一行，比例算好 */
export function flowText(f) {
  const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '–');
  const usd = (c) => `$${(c / 100).toFixed(2)}`;
  const head = [`网站 ${f.site}${f.domain ? `（${f.domain}）` : ''} · 访客流向 · 最近 ${f.days} 天加今天。`];
  if (f.traffic.error) head.push(`访客那一半没有：${f.traffic.error}`);
  else head.push(`访客来自 Plausible，${f.traffic.from} 到 ${f.traffic.to}，按 ${f.traffic.timezone} 分天；注册来自业务库，按 UTC 分天，差 8 小时。`);
  if (f.signups.error) head.push(`注册那一半没有：${f.signups.missing ? '这个站的库里还没装注册来源' : f.signups.error}，只能看访客和跳出。`);
  // 哪一半没有就不列那几列，免得一排 0 被当成真的没人
  const tr = !f.traffic.error;
  const su = !f.signups.error;
  const cols = [['来源', (r) => r.name]];
  if (tr) cols.push(['访客', (r) => (r.traffic || r === f.total ? r.visitors : '–')], ['跳出率', (r) => (r.bounce_rate === null || r.bounce_rate === undefined ? '–' : pct(r.bounce_rate, 1))], ['没跳出（估）', (r) => (r.traffic || r === f.total ? r.engaged : '–')]);
  if (su) cols.push(['注册', (r) => r.signups], ...(tr ? [['注册/访客', (r) => (r.traffic && r !== f.total ? pct(r.signups, r.visitors) : '–')]] : []), ['生成过', (r) => r.generators], ['付过钱', (r) => r.payers], ['付费/注册', (r) => pct(r.payers, r.signups)], ['金额', (r) => usd(r.revenue_cents)]);
  const lines = [cols.map(([h]) => h).join(' | '), ...[...f.rows, f.total].map((r) => cols.map(([, v]) => v(r)).join(' | '))];
  const notes = [
    '来源的叫法跟 Plausible：有 utm_source 就是它，没有就按引荐站（Google、Bing、Direct / None 是没有引荐站）。',
    `“没跳出”= 访客 ×（1 − 跳出率），跳出率按访问次数算，是估的。注册以后的几列只算这段时间注册的人，付过钱、金额不限付款时间。`,
    `${UNKNOWN} 是开始记来源以前注册、又没带 utm 的人，分不出来源。注册/访客是同名来源两边相除，访客里有老用户，注册的人也可能是更早来的，只当大概。`,
  ];
  if (f.returns.length) notes.push(`已减掉登录、付款跳回来的访问（Plausible 把它们算成一次新来访）：${f.returns.map((r) => `引荐站 ${r.name} ${r.visitors} 人${r.source !== r.name ? `（算在 ${r.source} 里）` : ''}`).join('、')}。`);
  return [...head, ...lines, ...notes].join('\n');
}

/** Agent 的 site_stats 工具 metric=flow：站点名照 site_stats 认（可省、可模糊），域名从站点档案对 */
/** Agent 写的站点名换成脚本里的名字和档案里的域名：写域名、写一部分都认，对不上或有几个对得上就报错 */
export async function resolveStatsSite(site) {
  const sites = await listSites();
  if (!sites.length) throw new Error('还没配置任何站点：业务库还没接（到“接数据”页的业务库那一步接上）');
  let name = site ? String(site).trim() : '';
  if (name && !sites.includes(name)) {
    const hit = sites.filter((x) => x.toLowerCase().includes(name.toLowerCase()) || name.toLowerCase().includes(x.toLowerCase()));
    const byDomain = registrySites().filter((x) => x.stats && x.domain.toLowerCase().includes(name.toLowerCase())).map((x) => x.stats);
    const all = [...new Set([...hit, ...byDomain])];
    if (all.length !== 1) throw new Error(`没有站点“${name}”。现有：${sites.join('、')}`);
    [name] = all;
  }
  if (!name) {
    if (sites.length > 1) throw new Error(`有多个站点，请用 site 指定：${sites.join('、')}`);
    [name] = sites;
  }
  return { name, domain: registrySites().find((x) => x.stats === name)?.domain || null };
}

export async function flowTool({ site, days } = {}) {
  const { name, domain } = await resolveStatsSite(site);
  const n = Number(days) || 7;
  const d = FLOW_DAYS.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
  return flowText(await siteFlow(name, domain, { days: d }));
}
