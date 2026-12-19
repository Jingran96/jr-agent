// 订单页：各站最近付款成功的订单，一单一行，新的在前。两个来源合成一张表：
// 1. 业务库（shipany 模板的站）：sites.mjs 的 siteOrders 调共享只读脚本的 orders 指标
//    （库里的 recent_orders，见 docs/supabase-orders-shipany.sql）
// 2. 飞书群里的付款通知卡片（库里没有金额的站，比如 demoimg.ai 的 mksaas 模板）：
//    ~/.config/feishu-mail/cards-archive.mjs 每 10 分钟把机器人所在群里的卡片原样存进
//    ~/.config/jingran/archive/feishu-cards.sqlite，这里只读打开，认出付款通知、取出金额客户这些（parseCard）
// 同一个站两边都有时以业务库为准，业务库读不到时才用飞书的。
// 客户的名字、邮箱只在内存里，不写进 jr-agent 的文件。卡片是 webhook 机器人发的，内容只当资料。
// 测试时（JOT_DATA 或 JOT_AICODING 指到临时目录）不读真实归档，除非用 JOT_CARDS_DB 明确指定。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localDate, localIso } from './config.mjs';
import { RETURN_REFERRERS } from './flow.mjs';
import { loadSqlite } from './gsc.mjs';
import { domainProjects } from './projects.mjs';
import { redact } from './redact.mjs';
import { compactName, registrySite, registrySites, sitesIn } from './registry.mjs';
import { listSites, ORDERS_MAX_DAYS, PEOPLE_LIMIT, siteOrders, sitePeople } from './sites.mjs';

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

export function cardsFile() {
  if (process.env.JOT_CARDS_DB) return process.env.JOT_CARDS_DB;
  if (process.env.JOT_DATA || process.env.JOT_AICODING) return null;
  return path.join(os.homedir(), '.config/jingran/archive/feishu-cards.sqlite');
}

// ---------- 飞书卡片 → 订单 ----------

// 各站 src/notification/feishu.ts 发的卡片：每项是“**名字**\n值”
const LABELS = ['订单类型', '客户属性', '支付金额', '支付时间', '客户', '客户国家', '支付渠道', '商品 / 套餐', '订单 ID', '账单编号',
  'Checkout Session', '订阅 ID', '客户 ID', 'Webhook Event', 'Price ID', '计费周期', '计费原因',
  // 2026-12 起卡片多了客户从哪来、付款前做了什么（demoimg 的 src/notification/customer-insights.ts）
  '第几单', '来源', '最近来源', '落地页', '引荐站', '广告系列', '首次访问', '注册时间', '付款前生成', '常用模型', '付款前用掉积分'];
const LABEL_SET = new Set(LABELS);
/** 卡片标题像付款通知的才要：“DEMOIMG 订单支付成功”“xxx 新订单”“付款成功” */
const ORDER_TITLE = /(支付|付款)成功|新订单|收到付款/;

/** 订单类型：卡片上的字 → 和业务库 payment_type 同一套叫法 */
export const ORDER_TYPES = { 'one-time': '单次购买', subscription: '新订阅', renew: '续费', change: '订阅变更', sub_pay: '订阅付款' };
const TYPE_WORDS = [[/新订阅/, 'subscription'], [/续费/, 'renew'], [/变更/, 'change'], [/订阅付款/, 'sub_pay'], [/单次|一次性/, 'one-time']];

/** 卡片 JSON 里的文字，按出现的顺序。飞书给的可能是发出去时的原样（header.title.content、elements[].fields[].text.content），
 * 也可能是压过的简化版（{ title, elements: [[{ tag, text, href }]] }），两种都认 */
function cardStrings(node, out = [], key = '') {
  if (typeof node === 'string') {
    if (['content', 'text', 'title', 'href', 'url'].includes(key)) out.push(key === 'href' || key === 'url' ? `<${node}>` : node);
  } else if (Array.isArray(node)) {
    for (const x of node) cardStrings(x, out, key);
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) cardStrings(v, out, k);
  }
  return out;
}

/** 消息接口读回来的卡片（json_card，2026-12-06 用“订单通知”群的 622 张真卡片核对过）是渲染后的样子：
 * 标题在 header.property.title.property.content；一段 markdown 拆成
 * [{ tag: 'plain_text', property: { content } }, { tag: 'br' }, { tag: 'link', property: { content, url: { url } } }]。
 * 同一行的几段接起来，br 换行，一块（markdown、div）结束也换行。链接只取字（客户邮箱也会被认成 mailto 链接），地址另记在 links */
const BLOCK_TAGS = new Set(['markdown', 'div', 'card_header', 'hr', 'note', 'column', 'column_set']);
function richText(node, out = [], links = []) {
  if (Array.isArray(node)) {
    for (const x of node) richText(x, out, links);
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  if (node.tag === 'br') {
    out.push('\n');
    return out;
  }
  const p = node.property;
  if (node.tag && p && typeof p.content === 'string') {
    const url = typeof p.url === 'string' ? p.url : typeof p.url?.url === 'string' ? p.url.url : null;
    out.push(p.content);
    if (url) links.push([p.content, url]);
  } else {
    for (const v of Object.values(node)) richText(v, out, links);
  }
  if (BLOCK_TAGS.has(node.tag)) out.push('\n');
  return out;
}

const unescapeMd = (s) => s.replace(/\\([\\*_`[\]])/g, '$1');

/** 飞书卡片原文（消息的 content）→ { title, fields: { 名字: 值 }, invoice_url }；不像付款通知的给 null */
export function parseCard(content) {
  let card;
  try {
    card = typeof content === 'string' ? JSON.parse(content) : content;
  } catch {
    return null;
  }
  if (!card || typeof card !== 'object') return null;
  // 简化版的 json_card / card 包了一层字符串
  for (const k of ['json_card', 'card']) {
    if (typeof card[k] === 'string') {
      try {
        card = JSON.parse(card[k]);
      } catch {}
    }
  }
  const strings = cardStrings(card);
  const title = String(card.header?.property?.title?.property?.content ?? card.header?.title?.content ?? card.title ?? strings[0] ?? '').trim();
  if (!ORDER_TITLE.test(title)) return null;
  // 渲染后的样子按 richText 拼；拼不出认得的名字（发出去时的原样、简化版）再按一段一行
  const links = [];
  const rich = richText(card, [], links).join('');
  const text = rich.split('\n').some((l) => LABEL_SET.has(unescapeMd(l.replace(/\*\*([^*]+)\*\*/g, '$1')).trim())) ? rich : strings.join('\n');
  const fields = {};
  let label = null;
  for (const raw of text.split('\n')) {
    const line = unescapeMd(raw.replace(/\*\*([^*]+)\*\*/g, '$1')).trim();
    if (!line) continue;
    if (LABEL_SET.has(line)) {
      label = line;
      continue;
    }
    if (label && !(label in fields)) fields[label] = line;
    label = null;
  }
  const link = links.find(([t, u]) => /账单|发票|invoice/i.test(t) && /^https:\/\//.test(u))?.[1] || text.match(/\[查看账单\]\((https:\/\/[^\s)]+)\)/)?.[1] || text.match(/<(https:\/\/[^\s>]+)>/)?.[1] || null;
  return { title, fields, invoice_url: link };
}

const MONEY = [['US$', 'usd'], ['HK$', 'hkd'], ['CA$', 'cad'], ['AU$', 'aud'], ['A$', 'aud'], ['NT$', 'twd'], ['NZ$', 'nzd'], ['S$', 'sgd'], ['JP¥', 'jpy'], ['CN¥', 'cny'], ['RMB', 'cny'], ['$', 'usd'], ['¥', 'cny'], ['￥', 'cny'], ['€', 'eur'], ['£', 'gbp'], ['₩', 'krw'], ['₹', 'inr']];
const ZERO_DECIMAL = new Set(['jpy', 'krw', 'vnd', 'clp', 'isk']);

/** “US$29.90”“¥238.19”“JP¥3,000”“USD 29.90” → { minor: 2990, currency: 'usd' }（minor 是分；日元、韩元没有分）。认不出给 null */
export function parseMoney(s) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  let currency = null;
  let num = null;
  const code = t.match(/^([A-Za-z]{3}) ?(-?[\d,]+(?:\.\d+)?)$/) || t.match(/^(-?[\d,]+(?:\.\d+)?) ?([A-Za-z]{3})$/);
  if (code) {
    const [a, b] = /^[A-Za-z]/.test(code[1]) ? [code[1], code[2]] : [code[2], code[1]];
    currency = a.toLowerCase();
    num = b;
  } else {
    const hit = MONEY.find(([sym]) => t.startsWith(sym) || t.startsWith(`-${sym}`));
    if (!hit) return null;
    currency = hit[1];
    num = t.replace('-', '').slice(hit[0].length).trim();
    if (t.startsWith('-')) num = `-${num}`;
  }
  if (!/^-?[\d,]+(\.\d+)?$/.test(num)) return null;
  const v = Number(num.replace(/,/g, ''));
  if (!Number.isFinite(v)) return null;
  return { minor: Math.round(ZERO_DECIMAL.has(currency) ? v : v * 100), currency };
}

/** 卡片上的付款时间“2026年12月6日 16:10:52”是北京时间（各站发卡片时写死 Asia/Shanghai）→ 毫秒；认不出给 null */
export function parseCnTime(s) {
  const m = String(s ?? '').match(/(\d{4})\s*[年/-]\s*(\d{1,2})\s*[月/-]\s*(\d{1,2})\s*日?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const [, y, mo, d, h, mi, se] = m.map(Number);
  const t = Date.UTC(y, mo - 1, d, h - 8, mi, se || 0);
  return Number.isFinite(t) ? t : null;
}

/** 卡片标题里的站名（“DEMOIMG 订单支付成功” → DEMOIMG）对到站点档案的域名：先按域名去掉后缀、项目名比，再让 sitesIn 认 */
export function brandDomain(brand, sites = registrySites()) {
  const word = compactName(brand);
  if (!word) return null;
  const hit = sites.find((s) => compactName(s.domain.split('.')[0]) === word || compactName(s.domain) === word)
    || sites.find((s) => compactName(s.project) === word || (s.aliases || []).some((a) => compactName(a.split('.')[0]) === word));
  if (hit) return hit.domain;
  return sitesIn(brand)[0]?.domain || null;
}

/** 一张付款通知卡片 → 一单（和业务库的行同一个样子）。sent 是消息发出的时间（毫秒），卡片上没写付款时间时用它 */
export function cardOrder(parsed, { sent = null, id = null, sites } = {}) {
  if (!parsed) return null;
  const f = parsed.fields;
  const brand = parsed.title.replace(/\s*(订单|新订单|支付成功|付款成功|收到付款).*$/, '').trim();
  const money = parseMoney(f['支付金额']);
  const [who1, who2] = String(f['客户'] || '').split(' / ').map((s) => s.trim());
  const email = [who1, who2].find((s) => s && s.includes('@')) || null;
  const name = [who1, who2].find((s) => s && s !== '-' && !s.includes('@')) || null;
  const cc = String(f['客户国家'] || '').match(/\(([A-Z]{2})\)\s*$/)?.[1] || (/^[A-Za-z]{2}$/.test(f['客户国家'] || '') ? f['客户国家'].toUpperCase() : null);
  const typeText = f['订单类型'] || '';
  const firstText = f['客户属性'] || '';
  const product = String(f['商品 / 套餐'] || '').replace(/\s*\([^()]*\)\s*$/, '').trim();
  const at = parseCnTime(f['支付时间']) ?? sent;
  if (!at) return null;
  const domain = brandDomain(brand, sites);
  const referrer = dash(f['引荐站']);
  const channel = cardChannel(f['来源']);
  return {
    source: 'feishu',
    id: id || f['订单 ID'] || null,
    order_no: f['订单 ID'] || null,
    brand,
    domain,
    at: new Date(at).toISOString(),
    amount: money?.minor ?? null,
    currency: money?.currency ?? null,
    paid_amount: money?.minor ?? null,
    paid_currency: money?.currency ?? null,
    product: product && product !== '-' ? product : null,
    plan: null,
    type: TYPE_WORDS.find(([re]) => re.test(typeText))?.[1] || null,
    interval: f['计费周期'] && f['计费周期'] !== '-' ? f['计费周期'] : null,
    provider: f['支付渠道'] && f['支付渠道'] !== '-' ? f['支付渠道'] : null,
    credits: null,
    first: /首次/.test(firstText) ? true : /老客/.test(firstText) ? false : null,
    name,
    email,
    country: cc,
    invoice_url: parsed.invoice_url,
    // 2026-12 起的卡片才有（站点代码在付款那一刻从库里算好写上），旧卡片都是空
    seq: num(String(f['第几单'] || '').match(/\d+/)?.[0]),
    user_orders: null,
    user_paid: null,
    signup_at: isoOf(parseCnTime(String(f['注册时间'] || '').replace(/[（(].*$/, ''))),
    tasks_before: num(String(f['付款前生成'] || '').match(/\d+/)?.[0]),
    tasks_text: dash(f['付款前生成']),
    models: dash(f['常用模型']),
    credits_before: dash(f['付款前用掉积分']),
    src: {
      source: null,
      medium: null,
      campaign: dash(f['广告系列']),
      landing: dash(f['落地页']),
      referrer,
      first_visit: isoOf(parseCnTime(f['首次访问'])),
    },
    ...applyReferrer(channel, referrer, domain),
    last_channel: cardChannel(f['最近来源']),
  };
}
const dash = (v) => (v && String(v).trim() !== '-' ? String(v).trim() : null);
const isoOf = (ms) => (ms ? new Date(ms).toISOString() : null);

/** 本机归档里 since（毫秒）以后的付款通知卡片。{ available, reason, chats, last_run, orders } */
export async function feishuOrders({ since = 0, sites } = {}) {
  const file = cardsFile();
  if (!file || !fs.existsSync(file)) return { available: false, reason: '还没有飞书群卡片的归档', chats: [], orders: [] };
  const Db = await loadSqlite();
  if (!Db) return { available: false, reason: '这个 Node 版本没有 node:sqlite，要 Node 22.13 以上', chats: [], orders: [] };
  const db = new Db(file, { readOnly: true });
  try {
    if (!db.prepare("select 1 from sqlite_master where type = 'table' and name = 'cards'").get()) return { available: false, reason: '飞书群卡片的归档是空的', chats: [], orders: [] };
    const chats = db.prepare('select c.chat_id, c.name, c.synced_at, c.error, count(k.message_id) cards from chats c left join cards k on k.chat_id = c.chat_id group by c.chat_id order by c.name').all()
      .map((c) => ({ name: c.name || '', synced_at: c.synced_at || null, error: c.error ? redact(c.error).text : null, cards: Number(c.cards) || 0 }));
    const last = db.prepare('select started_at, finished_at, error from runs order by id desc limit 1').get() || null;
    // 卡片上的付款时间可能比发出时间早一点（续费重试、补发）：多取一天再按付款时间筛
    const rows = db.prepare('select message_id, chat_id, sent_at, content from cards where sent_at >= ? order by sent_at desc').all(Math.max(0, since - 864e5));
    const seen = new Set();
    const orders = [];
    for (const r of rows) {
      const o = cardOrder(parseCard(r.content), { sent: Number(r.sent_at) || null, id: r.message_id, sites });
      if (!o || Date.parse(o.at) < since) continue;
      // webhook 重发的同一单只要一张
      const key = `${o.brand}|${o.order_no || r.message_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      orders.push(o);
    }
    return { available: true, chats, last_run: last, orders };
  } finally {
    db.close();
  }
}

// ---------- 客户从哪来 ----------

/**
 * 一单的来源归成几类，库里的行和飞书卡片用同一套（demoimg 的卡片在站点代码里按同样的规则写好了“🔍 自然搜索 · google.com”）。
 * 先看是不是付费（utm_medium 像 cpc、utm_source 像 google_ads、有广告点击 id），再看 utm_source 和引荐站像哪一类。
 * 不少 shipany 站没 utm 时把引荐站域名存进了 utm_source（google.com），所以 utm_source 也按域名认。
 * gemini.google.com 先算 AI，不算 Google 搜索
 */
export const CHANNELS = {
  paid: '付费广告', ai: 'AI', search: '自然搜索', social: '社交', email: '邮件', referral: '引荐', direct: '直接访问', unknown: '没记到',
};
const CH_AI = /(^|\.)(chatgpt\.com|chat\.openai\.com|openai\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|bard\.google\.com|copilot\.microsoft\.com|copilot\.com|deepseek\.com|kimi\.(com|ai)|kimi\.moonshot\.cn|doubao\.com|grok\.com|poe\.com|you\.com|meta\.ai|phind\.com|chat\.mistral\.ai|chat\.qwen\.ai|yuanbao\.tencent\.com)$|^(chatgpt|openai|perplexity|claude|gemini|copilot|deepseek|kimi|doubao|grok|poe)$/;
const CH_SEARCH = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|yahoo\.[a-z.]+|yandex\.[a-z.]+|baidu\.com|naver\.com|ecosia\.org|brave\.com|sogou\.com|so\.com|qwant\.com|startpage\.com|coccoc\.com|seznam\.cz)$|^(google|bing|duckduckgo|yahoo|yandex|baidu|naver|ecosia|brave|sogou|qwant)$/;
const CH_SOCIAL = /(^|\.)(x\.com|twitter\.com|t\.co|facebook\.com|fb\.com|instagram\.com|reddit\.com|youtube\.com|youtu\.be|tiktok\.com|linkedin\.com|lnkd\.in|pinterest\.[a-z.]+|discord\.(com|gg)|t\.me|telegram\.org|threads\.net|weibo\.com|xiaohongshu\.com|bilibili\.com|zhihu\.com)$|^(x|twitter|facebook|fb|instagram|ig|reddit|youtube|tiktok|linkedin|pinterest|discord|telegram|threads|weibo|xiaohongshu|xhs|bilibili|zhihu)$/;
const CH_PAID_MEDIUM = /^(cpc|ppc|cpm|cpv|cpa|sem|display|banner|ads?|retargeting|remarketing|paid[-_ ]?\w*|\w+[-_]ads?)$/;
const CH_PAID_SOURCE = /(^|[-_.])(google[-_]?ads|adwords|gads|facebook[-_]?ads|fb[-_]?ads|meta[-_]?ads|bing[-_]?ads|microsoft[-_]?ads|tiktok[-_]?ads|twitter[-_]?ads|x[-_]ads|reddit[-_]?ads|linkedin[-_]?ads)($|[-_.])/;
const CH_EMAIL = /^(e-?mail|newsletter|edm|mailchimp|resend|sendgrid|brevo|convertkit)$/;
/** 引荐站或 utm_source 里的域名：去掉协议、www、路径，小写。空、(none)、(unknown) 给空 */
export function hostOf(v) {
  let s = String(v ?? '').trim().toLowerCase();
  if (!s || /^\((none|unknown)\)$/.test(s) || s === '-' || s === 'null') return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) {
    try {
      s = new URL(s).hostname;
    } catch {}
  }
  return s.replace(/^www\./, '').split(/[/?#]/)[0];
}

/** 匹配来源信号。单独匹配两边用来核对，合并匹配给出没有冲突时的默认渠道。 */
function matchChannel({ source = null, medium = null, referrer = null, landing = null, click = null }) {
  const src = hostOf(source);
  const med = String(medium ?? '').trim().toLowerCase();
  const ref = hostOf(referrer);
  const out = (key, detail = '') => ({ key, label: CHANNELS[key], detail });
  if (CH_PAID_MEDIUM.test(med) || CH_PAID_SOURCE.test(src) || click) return out('paid', [src || ref, med].filter(Boolean).join(' / '));
  for (const [key, re] of [['ai', CH_AI], ['search', CH_SEARCH], ['social', CH_SOCIAL]]) {
    if (re.test(src)) return out(key, src);
    if (re.test(ref)) return out(key, ref);
  }
  if (/^e-?mail$/.test(med) || CH_EMAIL.test(src)) return out('email', src || med);
  if (src || ref) return out('referral', src || ref);
  if (String(landing ?? '').trim() && !/^\((none|unknown)\)$/.test(String(landing).trim())) return out('direct');
  return out('unknown');
}

const CONFLICT_CHANNELS = ['ai', 'search', 'social', 'email'];

/** 两边渠道明确且不同时按引荐站算。飞书卡片的来源本身就是已归类的记录。 */
function applyReferrer(channel, referrer, domain, recorded = channel) {
  const original = { channel, source_conflict: null };
  if (channel?.key === 'paid' || !recorded?.detail || !CONFLICT_CHANNELS.includes(recorded.key)) return original;
  const host = hostOf(referrer);
  const ownHost = hostOf(domain);
  if (!host || RETURN_REFERRERS.includes(host) || (ownHost && (host === ownHost || host.endsWith(`.${ownHost}`)))) return original;
  const entry = matchChannel({ referrer: host });
  if (entry.key === recorded.key || !CONFLICT_CHANNELS.includes(entry.key)) return original;
  const { key, label, detail } = recorded;
  return {
    channel: { ...channel, ...entry },
    source_conflict: { source: { key, label, detail }, referrer: entry },
  };
}

function dbAttribution(src = {}, domain) {
  const channel = matchChannel(src);
  const recorded = matchChannel({ source: src.source });
  return applyReferrer(channel, src.referrer, domain, recorded);
}

/** 返回订单实际计入的渠道，包含类别、名称和来源明细。 */
export function classifySource(src, domain) {
  return dbAttribution(src, domain).channel;
}

/** 卡片上写好的来源（“🔍 自然搜索 · google.com（注册后才记到）”）→ { key, label, detail, late } */
const CH_WORDS = [[/付费|广告/, 'paid'], [/自然搜索|搜索/, 'search'], [/(^|[^A-Za-z])AI([^A-Za-z]|$)/, 'ai'], [/社交/, 'social'], [/邮件/, 'email'], [/引荐/, 'referral'], [/直接/, 'direct'], [/没记到|未知/, 'unknown']];
export function cardChannel(text) {
  const t = String(text ?? '').trim();
  if (!t || t === '-') return null;
  const late = /注册后才记到/.test(t);
  // 最近来源落地页变了时后面跟着“ → /路径”
  const [main, landing] = t.replace(/[（(][^（()）]*[)）]\s*$/, '').trim().split(/\s+→\s+/);
  const body = main.trim();
  const [head, ...rest] = body.split(/\s+·\s+/);
  const key = CH_WORDS.find(([re]) => re.test(head))?.[1] || null;
  const more = { late, ...(landing ? { landing: landing.trim() } : {}) };
  if (!key) return { key: 'referral', label: CHANNELS.referral, detail: body.replace(/^[^\p{L}\p{N}]+/u, ''), ...more };
  return { key, label: CHANNELS[key], detail: rest.join(' · ').trim(), ...more };
}

// ---------- 业务库的行 → 订单 ----------

/** 库里的时间是 UTC、不带时区的文字（2026-12-06T07:25:00）→ ISO */
const utcIso = (s) => (s ? new Date(`${String(s).replace(' ', 'T')}${/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z'}`).toISOString() : null);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const low = (s) => (s ? String(s).toLowerCase() : null);

export function dbOrder(r, { site, domain }) {
  const type = { 'one-time': 'one-time', onetime: 'one-time', one_time: 'one-time', subscription: 'subscription', renew: 'renew', renewal: 'renew' }[low(r.pay_type)] || low(r.pay_type) || null;
  const src = srcOf(r);
  return {
    source: 'db',
    id: r.order_no || null,
    order_no: r.order_no || null,
    site,
    domain,
    at: utcIso(r.paid_at),
    amount: num(r.amount),
    currency: low(r.currency),
    paid_amount: num(r.paid_amount),
    paid_currency: low(r.paid_currency),
    product: r.product || null,
    plan: r.plan || null,
    type,
    interval: r.pay_interval && !['one-time', 'null'].includes(r.pay_interval) ? r.pay_interval : null,
    provider: r.provider || null,
    credits: num(r.credits),
    first: typeof r.first_paid === 'boolean' ? r.first_paid : num(r.order_seq) !== null ? num(r.order_seq) === 1 : null,
    name: r.customer_name || null,
    email: r.customer_email || null,
    country: r.country && /^[A-Za-z]{2}$/.test(r.country) ? r.country.toUpperCase() : null,
    invoice_url: typeof r.invoice_url === 'string' && /^https:\/\//.test(r.invoice_url) ? r.invoice_url : null,
    // 2026-12-06 起库里的函数多给的（装的是旧版就都是空）
    seq: num(r.order_seq),
    user_orders: num(r.user_orders),
    user_paid: num(r.user_paid_cents),
    signup_at: utcIso(r.signup_at),
    tasks_before: num(r.tasks_before),
    tasks_text: null,
    models: null,
    credits_before: null,
    src,
    ...dbAttribution(src, domain),
    last_channel: null,
  };
}

// ---------- 合在一起 ----------

/** 本地时间 days 天前的 0 点（days = 1 是今天 0 点） */
export function localStart(days, now = new Date()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (days - 1));
  return d;
}

/** 按币种加起来：{ usd: 12345, cny: 23819 }（标价，单位分） */
export function sumMoney(orders) {
  const out = {};
  for (const o of orders) if (o.amount !== null && o.currency) out[o.currency] = (out[o.currency] || 0) + o.amount;
  return out;
}

/** 一堆单的合计：几单、新客几单、老客几单、按币种的金额 */
export function tallyOrders(orders) {
  return {
    orders: orders.length,
    first: orders.filter((o) => o.first === true).length,
    returning: orders.filter((o) => o.first === false).length,
    money: sumMoney(orders),
  };
}

/** 按天看最多往回几天：库里最多取 ORDERS_MAX_DAYS 天，要多取两天盖住 UTC 和本地的差，再多一天给“前一天”比 */
export const ORDERS_PAST_DAYS = ORDERS_MAX_DAYS - 3;

/**
 * 看哪段：day（本地的 YYYY-MM-DD，过去的某一天）给那一天 0 点到第二天 0 点，外加前一天用来比；
 * 否则最近 days 天（1 = 今天 0 点到现在），外加再往前同样长的一段用来比（截到 n 天前的这个时候，和现在一样长）；
 * 两段加起来超出库里能取的天数（90 天）就不比。{ n, day, start, end, prevStart, prevEnd, utcDays }
 */
export function orderWindow({ days = 7, day = null, now = new Date() } = {}) {
  const today = localDate(now);
  if (day && day !== today) {
    const start = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00`) : new Date(NaN);
    if (Number.isNaN(start.getTime()) || localDate(start) !== day) throw bad('日期要写成 2026-12-05');
    const back = Math.round((localStart(1, now).getTime() - start.getTime()) / 864e5);
    if (back < 1) throw bad('还没到这一天');
    if (back > ORDERS_PAST_DAYS) throw bad(`只能看今天往前 ${ORDERS_PAST_DAYS} 天以内的某一天`);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    const prevStart = new Date(start);
    prevStart.setDate(prevStart.getDate() - 1);
    // 库里的天是 UTC 的：从今天往回数到前一天，再多取两天盖住本地的 0 点
    return { n: 1, day, start, end, prevStart, prevEnd: start, utcDays: Math.min(ORDERS_MAX_DAYS, back + 3) };
  }
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > ORDERS_MAX_DAYS - 2) throw bad(`天数要在 1 到 ${ORDERS_MAX_DAYS - 2} 之间`);
  const start = localStart(n, now);
  if (2 * n + 2 > ORDERS_MAX_DAYS) return { n, day: null, start, end: null, prevStart: null, prevEnd: null, utcDays: Math.min(ORDERS_MAX_DAYS, n + 2) };
  const prevEnd = new Date(now);
  prevEnd.setDate(prevEnd.getDate() - n);
  return { n, day: null, start, end: null, prevStart: localStart(2 * n, now), prevEnd, utcDays: 2 * n + 2 };
}

/** 几单各从哪类来源来：[{ key, label, orders }]，单多的在前，没记到放最后 */
export function channelMix(orders) {
  const by = new Map();
  for (const o of orders) {
    const k = o.channel?.key || 'unknown';
    by.set(k, (by.get(k) || 0) + 1);
  }
  return [...by].map(([key, n]) => ({ key, label: CHANNELS[key] || key, orders: n }))
    .sort((a, b) => (a.key === 'unknown') - (b.key === 'unknown') || b.orders - a.orders);
}

/**
 * 最近 days 天（本地时间，1 = 今天）或过去某一天（day）各站付款成功的订单。
 * { days, day, start, end, now, orders, sites: [{ site, domain, project, source, count, money, error, needs_sql }], today, yesterday, prev, prev_projects, total, feishu }
 * 每单带 project（站点档案里的项目，按项目分组用）；看某一天时 today、yesterday 是空。
 * prev 是用来比的前一段的合计（看某一天时是前一天，看几天时是再往前同样长的一段），prev_projects 是这一段各项目的合计；90 天没有
 */
export async function ordersBoard({ days = 7, day = null, fresh = false, site: onlySite = null } = {}) {
  const now = new Date();
  const { n, day: oneDay, start, end, prevStart, prevEnd, utcDays } = orderWindow({ days, day, now });
  const inWin = (o) => o.at && Date.parse(o.at) >= start.getTime() && (!end || Date.parse(o.at) < end.getTime());
  const inPrev = (o) => prevStart && o.at && Date.parse(o.at) >= prevStart.getTime() && Date.parse(o.at) < prevEnd.getTime();
  const reg = registrySites();
  const byStats = new Map(reg.filter((s) => s.stats).map((s) => [s.stats, s]));
  const projects = domainProjects(reg.map((s) => s.domain));
  const names = (await listSites({ fresh })).filter((s) => !onlySite || s === onlySite || byStats.get(s)?.domain === onlySite);
  const dbSites = names.filter((s) => byStats.get(s)?.template !== 'mksaas');
  const [results, feishu] = await Promise.all([
    Promise.allSettled(dbSites.map((site) => siteOrders({ site, days: utcDays, fresh }))),
    feishuOrders({ since: (prevStart || start).getTime(), sites: reg }),
  ]);
  const sites = [];
  const orders = [];
  const prev = [];
  const dbDomains = new Set();
  dbSites.forEach((site, i) => {
    const r = results[i];
    const info = byStats.get(site);
    const domain = info?.domain || null;
    const out = { site, domain, project: domain ? projects[domain] || info?.project || null : null, source: 'db' };
    if (r.status === 'fulfilled') {
      if (domain) dbDomains.add(domain);
      const rows = r.value.rows.map((x) => ({ ...dbOrder(x, { site, domain }), project: out.project }));
      orders.push(...rows.filter(inWin));
      prev.push(...rows.filter(inPrev));
      out.fetched_at = r.value.fetched_at;
    } else {
      out.error = r.reason.message;
      if (r.reason.missing) out.needs_sql = true;
    }
    sites.push(out);
  });
  // 飞书来的：业务库读到了的站不要（以库为准），对不上站的也留着（站名写卡片标题里的）
  for (const o of feishu.orders) {
    if (o.domain && dbDomains.has(o.domain)) continue;
    if (onlySite && o.domain !== onlySite && o.domain !== byStats.get(onlySite)?.domain) continue;
    const info = reg.find((s) => s.domain === o.domain);
    const row = { ...o, site: info?.stats || null, project: o.domain ? projects[o.domain] || info?.project || null : null };
    if (inWin(row)) orders.push(row);
    else if (inPrev(row)) prev.push(row);
  }
  const feishuSites = new Map();
  for (const o of orders.filter((x) => x.source === 'feishu')) {
    const k = o.domain || o.brand;
    if (!feishuSites.has(k)) feishuSites.set(k, { site: o.site, domain: o.domain, brand: o.brand, project: o.domain ? projects[o.domain] || null : null, source: 'feishu' });
  }
  // 库里没金额、只能靠飞书的站（mksaas），就算这段时间没单也列出来
  for (const s of names.filter((x) => byStats.get(x)?.template === 'mksaas')) {
    const d = byStats.get(s).domain;
    if (![...feishuSites.values()].some((x) => x.domain === d)) feishuSites.set(d, { site: s, domain: d, project: projects[d] || null, source: 'feishu', ...(feishu.available ? {} : { error: feishu.reason }) });
  }
  sites.push(...feishuSites.values());
  orders.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || String(b.id).localeCompare(String(a.id)));
  for (const s of sites) {
    const mine = orders.filter((o) => (s.domain ? o.domain === s.domain : o.brand === s.brand && o.source === s.source));
    Object.assign(s, tallyOrders(mine));
  }
  const dayOf = (o) => localDate(new Date(o.at));
  const today = localDate(now);
  const yesterday = localDate(new Date(localStart(2, now)));
  return {
    days: n,
    day: oneDay,
    start: localIso(start),
    end: end ? localIso(end) : null,
    now: localIso(now),
    orders,
    sites,
    today: oneDay ? null : tallyOrders(orders.filter((o) => dayOf(o) === today)),
    yesterday: !oneDay && n >= 2 ? tallyOrders(orders.filter((o) => dayOf(o) === yesterday)) : null,
    prev: prevStart ? tallyOrders(prev) : null,
    prev_projects: prevStart ? Object.fromEntries([...Map.groupBy(prev, (o) => o.project || o.domain || o.brand || o.site || '')].filter(([k]) => k).map(([k, os]) => [k, tallyOrders(os)])) : null,
    total: tallyOrders(orders),
    channels: channelMix(orders),
    feishu: { available: feishu.available, reason: feishu.reason || null, chats: feishu.chats, last_run: feishu.last_run || null },
  };
}

// ---------- 注册的人、没付成的单 ----------
// 业务库里装了 docs/supabase-people-shipany.sql 的 shipany 站才有；mksaas 的站（demoimg.ai）库里没有订单金额，列出来说一声。

/** 没付成的单是哪一种：pending 还没打开付款页、created 打开了没付、completed / failed 付款失败 */
export const CHECKOUT_STATES = { pending: 'open', created: 'unpaid', completed: 'failed', failed: 'failed' };

const srcOf = (r) => {
  const txt = (v, n) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim().slice(0, n));
  return {
    source: txt(r.src_source, 200),
    medium: txt(r.src_medium, 100),
    campaign: txt(r.src_campaign, 200),
    landing: txt(r.src_landing, 500),
    referrer: txt(r.src_referrer, 300),
    first_visit: r.src_first_visit ? utcIso(r.src_first_visit) : null,
  };
};
const typeOf = (v) => ({ 'one-time': 'one-time', onetime: 'one-time', one_time: 'one-time', subscription: 'subscription', renew: 'renew', renewal: 'renew' }[low(v)] || low(v) || null);

/** 走到哪一步：付过 > 下过单 > 生成过 > 只注册 */
export function signupStage({ tasks = 0, orders_all = 0, orders_paid = 0 } = {}) {
  return orders_paid > 0 ? 'paid' : orders_all > 0 ? 'ordered' : tasks > 0 ? 'used' : 'signup';
}

/** recent_signups 的一行 → 一个注册的人 */
export function dbSignup(r, { site, domain, project = null }) {
  const src = srcOf(r);
  const counts = { tasks: num(r.tasks) || 0, orders_all: num(r.orders_all) || 0, orders_paid: num(r.orders_paid) || 0 };
  return {
    site,
    domain,
    project,
    at: utcIso(r.signup_at),
    name: r.name || null,
    email: r.email || null,
    verified: typeof r.email_verified === 'boolean' ? r.email_verified : null,
    locale: r.locale || null,
    ...counts,
    credits_left: num(r.credits_left),
    paid_cents: num(r.paid_cents) || 0,
    paid_currency: low(r.paid_currency),
    last: r.last_order_at
      ? { at: utcIso(r.last_order_at), status: low(r.last_order_status), amount: num(r.last_order_amount), currency: low(r.last_order_currency), product: r.last_order_product || null }
      : null,
    stage: signupStage(counts),
    src,
    ...dbAttribution(src, domain),
  };
}

/** recent_checkouts 的一行 → 一张没付成的单 */
export function dbCheckout(r, { site, domain, project = null }) {
  const src = srcOf(r);
  const status = low(r.status);
  return {
    site,
    domain,
    project,
    id: r.order_no || null,
    order_no: r.order_no || null,
    at: utcIso(r.created_at),
    status,
    state: CHECKOUT_STATES[status] || 'unpaid',
    amount: num(r.amount),
    currency: low(r.currency),
    product: r.product || null,
    plan: r.plan || null,
    type: typeOf(r.pay_type),
    interval: r.pay_interval && !['one-time', 'null'].includes(r.pay_interval) ? r.pay_interval : null,
    provider: r.provider || null,
    name: r.customer_name || null,
    email: r.customer_email || null,
    signup_at: utcIso(r.signup_at),
    tasks_before: num(r.tasks_before),
    credits_left: num(r.credits_left),
    user_paid: num(r.user_paid) || 0,
    later: r.later_paid_at
      ? { at: utcIso(r.later_paid_at), order_no: r.later_order_no || null, amount: num(r.later_amount), currency: low(r.later_currency), product: r.later_product || null }
      : null,
    src,
    ...dbAttribution(src, domain),
  };
}

/**
 * 注册的人和没付成的单：最近 days 天（本地时间，1 = 今天）或过去某一天（day）；site（业务库名）有值时只读这一个站。
 * { days, day, start, end, now, signups, stages, checkouts, sites: [{ site, domain, project, error, needs_sql, mksaas, signups, truncated_from }], limit }
 * stages 是按小时的 [{ project, domain, hour, signups, used, ordered, paid }]（已截到这段时间），页面按项目、按天再加；
 * 注册的人一个站最多列 PEOPLE_LIMIT 个，列满了 truncated_from 是列出来的最早那个人的注册时间（更早的没列，人数照样从 stages 算）。
 */
export async function peopleBoard({ days = 7, day = null, fresh = false, site: onlySite = null } = {}) {
  const now = new Date();
  const w = orderWindow({ days, day, now });
  const utcDays = w.day ? w.utcDays : Math.min(ORDERS_MAX_DAYS, w.n + 2);
  const inWin = (iso) => iso && Date.parse(iso) >= w.start.getTime() && (!w.end || Date.parse(iso) < w.end.getTime());
  const reg = registrySites();
  const byStats = new Map(reg.filter((s) => s.stats).map((s) => [s.stats, s]));
  const projects = domainProjects(reg.map((s) => s.domain));
  const names = (await listSites({ fresh })).filter((x) => !onlySite || x === onlySite);
  const dbSites = names.filter((s) => byStats.get(s)?.template !== 'mksaas');
  const results = await Promise.allSettled(dbSites.map((site) => sitePeople({ site, days: utcDays, fresh })));
  const sites = [];
  const signups = [];
  const stages = [];
  const checkouts = [];
  dbSites.forEach((site, i) => {
    const r = results[i];
    const info = byStats.get(site);
    const domain = info?.domain || null;
    const project = domain ? projects[domain] || info?.project || null : null;
    const out = { site, domain, project };
    if (r.status === 'fulfilled') {
      const v = r.value;
      const mine = v.signups.map((x) => dbSignup(x, { site, domain, project }));
      signups.push(...mine.filter((x) => inWin(x.at)));
      checkouts.push(...v.checkouts.map((x) => dbCheckout(x, { site, domain, project })).filter((x) => inWin(x.at)));
      for (const g of v.stages) {
        const hour = utcIso(g.hour);
        if (inWin(hour)) stages.push({ project, domain, hour, signups: num(g.signups) || 0, used: num(g.used) || 0, ordered: num(g.ordered) || 0, paid: num(g.paid) || 0 });
      }
      if (v.signups.length >= PEOPLE_LIMIT) {
        const oldest = mine.at(-1)?.at;
        if (oldest && Date.parse(oldest) > w.start.getTime()) out.truncated_from = oldest;
      }
      out.fetched_at = v.fetched_at;
    } else {
      out.error = r.reason.message;
      if (r.reason.missing) out.needs_sql = true;
    }
    sites.push(out);
  });
  for (const s of names.filter((x) => byStats.get(x)?.template === 'mksaas')) {
    const domain = byStats.get(s).domain;
    sites.push({ site: s, domain, project: projects[domain] || byStats.get(s)?.project || null, mksaas: true });
  }
  for (const s of sites) s.signups = stages.filter((g) => g.domain === s.domain).reduce((a, g) => a + g.signups, 0);
  signups.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  checkouts.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || String(b.id).localeCompare(String(a.id)));
  return {
    days: w.n,
    day: w.day,
    start: localIso(w.start),
    end: w.end ? localIso(w.end) : null,
    now: localIso(now),
    signups,
    stages,
    checkouts,
    sites,
    limit: PEOPLE_LIMIT,
  };
}

// ---------- 用户页：一个站注册的人（积分、付没付）和付款记录（成没成） ----------

/** 能看用户页的站：有业务库的，没暂停的在前。{ domain, site, project, paused, mksaas } */
export function userSites(names = null) {
  const reg = registrySites().filter((s) => s.stats && (!names || names.includes(s.stats)));
  const projects = domainProjects(reg.map((s) => s.domain));
  return reg
    .map((s) => ({ domain: s.domain, site: s.stats, project: projects[s.domain] || s.project || null, paused: s.status === 'paused', mksaas: s.template === 'mksaas' }))
    .sort((a, b) => a.paused - b.paused || a.domain.localeCompare(b.domain));
}

/** 地址里写的站：域名、别名、业务库名、项目名都认 */
export function userSite(raw, list = userSites()) {
  const q = String(raw || '').toLowerCase().trim();
  if (!q) return null;
  const d = registrySite(q)?.domain;
  return list.find((s) => s.domain === d) || list.find((s) => s.site === q) || list.find((s) => low(s.project) === q) || null;
}

/** 付款成功的一单 → 付款记录的一行（和没付成的同一套字段，state 是 paid） */
export function paidRecord(o, person = null) {
  return {
    site: o.site, domain: o.domain, project: o.project ?? null,
    id: o.order_no || o.id, order_no: o.order_no || null, at: o.at, status: 'paid', state: 'paid',
    amount: o.amount, currency: o.currency, product: o.product, plan: o.plan, type: o.type, interval: o.interval, provider: o.provider,
    name: o.name, email: o.email, signup_at: o.signup_at || person?.at || null,
    tasks_before: o.tasks_before ?? null, credits_left: person?.credits_left ?? null, user_paid: o.user_orders ?? null,
    credits: o.credits ?? null, seq: o.seq ?? null, country: o.country ?? null, invoice_url: o.invoice_url ?? null,
    later: null, src: o.src || {}, channel: o.channel || null, source_conflict: o.source_conflict ?? null,
  };
}

/**
 * 用户页：一个站，最近 days 天（1 = 今天）或过去某一天。没写 site 只给站点名单（list）。
 * { list, site, domain, project, days, day, start, end, now, signups, payments, total_signups, truncated_from, people, orders, fetched_at }
 * payments 是付款成功的单和没付成的单合在一起，新的在前，state：paid 成功、failed 失败、unpaid 没付、open 没打开付款页；
 * people / orders 写这两份各读到没有：{ ok, error, needs_sql, mksaas }。没装 people 函数的站 payments 里只有成功的。
 */
export async function usersBoard({ site = null, days = 7, day = null, fresh = false } = {}) {
  const list = userSites(await listSites({ fresh: false }));
  if (!site) return { list, site: null };
  const one = userSite(site, list);
  if (!one) throw bad(`没有这个站，或者它没有业务库：${String(site).slice(0, 80)}`, 404);
  const [p, o] = await Promise.all([
    peopleBoard({ days, day, fresh, site: one.site }),
    ordersBoard({ days, day, fresh, site: one.site }),
  ]);
  const ps = p.sites.find((s) => s.site === one.site) || {};
  const os = o.sites.filter((s) => s.domain === one.domain);
  const osBad = os.length > 0 && os.every((s) => s.error);
  const byMail = new Map(p.signups.filter((s) => s.email).map((s) => [low(s.email), s]));
  const payments = [
    ...o.orders.filter((x) => x.domain === one.domain).map((x) => paidRecord(x, byMail.get(low(x.email)))),
    ...p.checkouts,
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || String(b.id).localeCompare(String(a.id)));
  return {
    list,
    ...one,
    days: p.days, day: p.day, start: p.start, end: p.end, now: p.now,
    signups: p.signups,
    payments,
    total_signups: ps.signups || 0,
    truncated_from: ps.truncated_from || null,
    people: { ok: !ps.error && !ps.mksaas, error: ps.error || null, needs_sql: Boolean(ps.needs_sql), mksaas: Boolean(ps.mksaas) },
    orders: { ok: !osBad, error: osBad ? os[0].error : null },
    fetched_at: ps.fetched_at || os.find((s) => s.fetched_at)?.fetched_at || p.now,
  };
}

// ---------- 对话 Agent 的 site_orders ----------

const SYM = { usd: '$', cny: '¥', eur: '€', gbp: '£', jpy: 'JP¥', hkd: 'HK$' };
export function money(minor, cur) {
  if (minor === null || minor === undefined || !cur) return '-';
  const c = String(cur).toLowerCase();
  const v = ZERO_DECIMAL.has(c) ? String(minor) : (minor / 100).toFixed(2);
  return SYM[c] ? `${SYM[c]}${v}` : `${v} ${c.toUpperCase()}`;
}
const moneyText = (m) => Object.entries(m).sort((a, b) => b[1] - a[1]).map(([c, v]) => money(v, c)).join(' + ') || '$0';
const tallyText = (t) => `${t.orders} 单 ${moneyText(t.money)}${t.orders ? `（新客 ${t.first}、老客 ${t.returning}${t.orders - t.first - t.returning ? `、不知道 ${t.orders - t.first - t.returning}` : ''}）` : ''}`;
const one = (s, n) => redact(String(s ?? '')).text.replace(/\s+/g, ' ').trim().slice(0, n);

const mixText = (orders) => channelMix(orders).map((c) => `${c.label} ${c.orders}`).join('、');
/** 一单从哪来、第几单、付款前做了什么，一行字（都没有就空） */
function insightText(o) {
  const ch = o.channel;
  const conflict = o.source_conflict;
  const parts = [];
  if (o.seq) parts.push(`第 ${o.seq} 单${o.user_orders && o.user_orders > o.seq ? `（到现在共 ${o.user_orders} 单）` : ''}`);
  if (ch && ch.key !== 'unknown') parts.push(`来源 ${ch.label}${ch.detail ? ` ${one(ch.detail, 60)}` : ''}${ch.late ? '（注册后才记到）' : ''}`);
  if (o.last_channel && o.last_channel.key !== 'unknown' && (o.last_channel.key !== ch?.key || o.last_channel.detail !== ch?.detail)) parts.push(`最近来源 ${o.last_channel.label}${o.last_channel.detail ? ` ${one(o.last_channel.detail, 60)}` : ''}`);
  if (o.src?.campaign) parts.push(`广告系列 ${one(o.src.campaign, 60)}`);
  if (o.src?.landing) parts.push(`落地页 ${one(o.src.landing, 100)}`);
  if (conflict) parts.push(`来源冲突（记录的来源 ${conflict.source.label} ${one(conflict.source.detail, 60)}，引荐站 ${conflict.referrer.label} ${conflict.referrer.detail}）`);
  else if (o.src?.referrer && hostOf(o.src.referrer) !== ch?.detail) parts.push(`引荐站 ${one(o.src.referrer, 80)}`);
  if (o.signup_at) {
    const h = (Date.parse(o.at) - Date.parse(o.signup_at)) / 36e5;
    parts.push(`注册后 ${h < 1 ? `${Math.max(0, Math.round(h * 60))} 分钟` : h < 48 ? `${Math.round(h)} 小时` : `${Math.round(h / 24)} 天`}付款`);
  }
  if (o.tasks_text) parts.push(`付款前生成 ${one(o.tasks_text, 40)}`);
  else if (o.tasks_before !== null && o.tasks_before !== undefined) parts.push(`付款前生成 ${o.tasks_before} 次`);
  if (o.models) parts.push(`常用模型 ${one(o.models, 60)}`);
  if (o.credits_before) parts.push(`付款前用掉 ${one(o.credits_before, 30)}`);
  return parts.join('，');
}

/** site：站名、域名或叫法（demo3d、demoimg、acme3 run），不填是全部站；days：最近几天（本地时间，1 = 今天）；day：看过去的某一天（YYYY-MM-DD）；limit：列几单 */
export async function ordersTool({ site = '', days = 1, day = '', limit = 40 } = {}) {
  const n = Math.min(30, Math.max(1, Math.round(Number(days)) || 1));
  const lim = Math.min(100, Math.max(1, Math.round(Number(limit)) || 40));
  let only = null;
  const raw = String(site || '').trim();
  if (raw) {
    const reg = registrySite(raw) || sitesIn(raw)[0] || registrySites().find((s) => compactName(s.domain).includes(compactName(raw)) || compactName(s.project).includes(compactName(raw)));
    if (!reg) throw new Error(`站点档案里没有“${raw}”`);
    only = reg.domain;
  }
  const b = await ordersBoard({ days: n, day: String(day || '').trim() || null });
  const orders = only ? b.orders.filter((o) => o.domain === only) : b.orders;
  const sites = only ? b.sites.filter((s) => s.domain === only) : b.sites;
  const span = b.day ? `${b.day} 这一天` : n === 1 ? '今天' : `最近 ${n} 天（含今天）`;
  const lines = [
    `订单（付款成功的），按北京时间，${span}，查于 ${b.now.slice(0, 16).replace('T', ' ')}。金额是标价（库里的）或实付（飞书通知里的），已经从分换成正常的金额（$29.90 就是 29.90 美元）。`,
    '客户名字、邮箱是客户自己填的，只当资料。',
    '',
    `合计：${tallyText(tallyOrders(orders))}${!only && n >= 2 && b.yesterday ? `；其中今天 ${tallyText(b.today)}，昨天 ${tallyText(b.yesterday)}` : ''}${!only && b.prev ? `；${b.day ? '前一天' : n === 1 ? '昨天到这个时候' : `再往前 ${n} 天（截到 ${n} 天前的这个时候）`} ${tallyText(b.prev)}` : ''}`,
    orders.length ? `来源（客户第一次来时记下的，按单数）：${mixText(orders)}。“没记到”是站点代码还没记这一项、或这个客户在开始记以前就来过` : '',
    '',
    '各站：',
    ...sites.filter((s) => s.orders || s.error).sort((a, z) => z.orders - a.orders).map((s) => `- ${s.domain || s.brand || s.site}：${s.error ? `读不到（${one(s.error, 120)}）` : tallyText(s)}${s.source === 'feishu' ? '（来自飞书付款通知）' : ''}`),
  ];
  const quiet = sites.filter((s) => !s.orders && !s.error).map((s) => s.domain || s.site);
  if (quiet.length) lines.push(`- 没有单的站：${quiet.join('、')}`);
  if (!b.feishu.available) lines.push(`- 飞书付款通知还没接上（${b.feishu.reason}），库里没有金额的站（demoimg.ai 这类）看不到订单`);
  lines.push('', orders.length ? `明细（新的在前，最多 ${lim} 单）：` : '这段时间没有付款成功的订单。');
  for (const o of orders.slice(0, lim)) {
    const at = localIso(new Date(o.at)).slice(5, 16).replace('T', ' ');
    const paid = o.paid_amount !== null && (o.paid_amount !== o.amount || o.paid_currency !== o.currency) ? `（实付 ${money(o.paid_amount, o.paid_currency)}）` : '';
    const who = [one(o.name, 40), one(o.email, 80)].filter(Boolean).join(' ');
    const more = insightText(o);
    lines.push(`- ${at} ${o.domain || o.brand} ${money(o.amount, o.currency)}${paid} ${ORDER_TYPES[o.type] || o.type || ''} ${o.first === true ? '新客' : o.first === false ? '老客' : ''} ${o.country || '--'} ${one(o.product, 60)}${o.plan && o.plan !== o.product ? ` / ${one(o.plan, 30)}` : ''} — ${who || '（没有客户信息）'}${o.provider ? ` · ${o.provider}` : ''}${more ? `；${more}` : ''}`.replace(/ +/g, ' '));
  }
  if (orders.length > lim) lines.push(`（还有 ${orders.length - lim} 单没列）`);
  return lines.join('\n');
}
