// 外链库：买来的外链一条一行，卖家给的报价单一站一行，都存在 data/backlinks.json（data/ 不进 git）。
//
// 买过的（items）：发在哪个站（media）、给我们哪个站（site，用站点档案里的域名；旧域名照样认）、链到哪页、锚文字、
//   找谁买的（vendor、channel）、价钱和付没付、什么时候下单、什么时候发出来、文章地址、
//   Google 收没收录（页面上点，或 agent 用 jot backlink set 填）、核对结果（文章打不打得开、我们的链接在不在、
//   是不是 nofollow、页面有没有 noindex）。
// 报价单（offers）：卖家外链表里的站，按“卖家 + 站”一行：最新价钱（涨过价留着历史）、DR、流量、引用域、
//   Semrush AS、链接类型。质量是站的属性，不是某一次购买的：买过的那一条自己没填质量，就用同一个站报价单上的。
// 免费外链（free）：不是买来的、别处查到的外链，一个域名一行：Semrush AS、链到我们的页面（网址、标题、
//   nofollow、给哪个站）、从哪导进来的。类型（评论、论坛……）和像不像垃圾是看网址和标题猜的，自己标过的盖过猜的。
// 免费平台（channels）：能自己去免费发外链的平台（Product Hunt、dev.to……）：类型、链接属性、成本、适合做什么、要注意的、提交入口。
//
// 核对只是用本机去读那篇文章，不登录、不提交任何东西。好些新闻站挂着 Cloudflare 验证，读不到就标“被拦了”，
// 自己点开看过以后标“链接在 / 不在”。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { domainToUnicode } from 'node:url';
import { DATA, localDate, localIso } from './config.mjs';
import { registrySite } from './registry.mjs';

export const STATUS_CN = { ordered: '等发', published: '已发', cancelled: '不做了' };
export const LINK_TYPES = ['dofollow', 'nofollow', 'sponsored', 'ugc'];
export const VIEWS = ['all', 'ordered', 'published', 'unindexed', 'problem', 'unpaid'];
export const QUALITY_KEYS = ['dr', 'da', 'as', 'traffic', 'sem_traffic', 'ref_domains', 'link_type', 'theme', 'sample_url'];
const CHECK_MAX = 3 * 1024 * 1024;
const CHECK_TIMEOUT = 20_000;
// 发出后这么多天内第一次查到收录，才算得出“发出后几天收录”；更晚才第一次查的，只知道收了，不知道哪天收的
const LAG_WINDOW = 14;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
export const backlinksFile = () => process.env.JOT_BACKLINKS || path.join(DATA, 'backlinks.json');

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(backlinksFile(), 'utf8'));
    return {
      items: Array.isArray(d?.items) ? d.items.filter((x) => x && /^B-\d{4,}$/.test(x.id)) : [],
      offers: Array.isArray(d?.offers) ? d.offers.filter((x) => x && typeof x.media === 'string') : [],
      free: Array.isArray(d?.free) ? d.free.filter((x) => x && /^F-\d{4,}$/.test(x.id)) : [],
      channels: Array.isArray(d?.channels) ? d.channels.filter((x) => x && typeof x.domain === 'string') : [],
    };
  } catch {
    return { items: [], offers: [], free: [], channels: [] };
  }
}

function save(d) {
  const f = backlinksFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, items: d.items, offers: d.offers, free: d.free || [], channels: d.channels || [] }, null, 2)}\n`);
  fs.renameSync(tmp, f);
}

// 同一时刻只有一处在改：服务和 jot 命令行是两个进程，靠一个锁文件排队（最多等 3 秒，锁放了 30 秒还在就当是死锁）
function withLock(fn) {
  const lock = `${backlinksFile()}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const until = Date.now() + 3000;
  for (;;) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
      break;
    } catch {
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 30_000) fs.rmSync(lock, { force: true });
      } catch {}
      if (Date.now() > until) throw bad('外链库正被别处改着，过一会儿再试', 409);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
    }
  }
  try {
    const d = load();
    const out = fn(d);
    save(d);
    return out;
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

// ---------- 清洗输入 ----------
const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
/** 写成网址、带 www、带路径都行，存成小写的裸域名；认不出是 '' */
export function cleanDomain(v) {
  let s = String(v ?? '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^[a-z]+:\/\//, '').split(/[/?#\s]/)[0].replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.$/, '');
  return s.length <= 100 && DOMAIN_RE.test(s) ? s : '';
}
/** 网址：没写协议的补 https://；不是 http(s) 或认不出域名的是 null，空是 '' */
export function cleanUrl(v, max = 600) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
    if (!/^https?:$/.test(u.protocol) || !cleanDomain(u.hostname) || s.length > max) return null;
    return u.href;
  } catch {
    return null;
  }
}
const cleanText = (v, max = 200) => String(v ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max);
const cleanDate = (v) => {
  const s = String(v ?? '').trim();
  if (!s) return '';
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) ? s : null;
};
const cleanNum = (v, { min = 0, max = 1e9, int = false } = {}) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/[,\s$]/g, ''));
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return int ? Math.round(n) : Math.round(n * 100) / 100;
};
/** “50K”“1.2m”“3万”这种流量写法也认；空是 null，认不出是 undefined */
export function cleanCount(v) {
  if (v === '' || v === null || v === undefined) return null;
  const m = String(v).trim().replace(/,/g, '').match(/^(\d+(?:\.\d+)?)\s*([kKmM万])?$/);
  if (!m) return undefined;
  const mul = { k: 1e3, K: 1e3, m: 1e6, M: 1e6, 万: 1e4 }[m[2]] || 1;
  return Math.round(Number(m[1]) * mul);
}
const yesNo = (v) => (v === true || v === 'yes' || v === 'y' || v === '1' ? true : v === false || v === 'no' || v === 'n' || v === '0' ? false : v === '' || v === null ? null : undefined);

/** 质量字段：DR、DA、AS 是 0～100；流量、引用域可以写 50K；链接类型、主题、收录样例网址 */
function cleanQuality(p, into = {}) {
  const q = { ...into };
  const has = (k) => Object.prototype.hasOwnProperty.call(p, k) && p[k] !== undefined;
  for (const k of ['dr', 'da', 'as']) {
    if (!has(k)) continue;
    const v = cleanNum(p[k], { max: 100, int: true });
    if (v === undefined) throw bad(`${k.toUpperCase()} 要是 0 到 100：${p[k]}`);
    q[k] = v;
  }
  for (const k of ['traffic', 'sem_traffic', 'ref_domains']) {
    if (!has(k)) continue;
    const v = cleanCount(p[k]);
    if (v === undefined) throw bad(`${k === 'ref_domains' ? '引用域' : '流量'}不对：${p[k]}（写 50000 或 50K）`);
    q[k] = v;
  }
  if (has('link_type')) {
    const v = String(p.link_type || '').toLowerCase().trim();
    if (v && !LINK_TYPES.includes(v)) throw bad(`链接类型：写 ${LINK_TYPES.join('、')}`);
    q.link_type = v || null;
  }
  if (has('theme')) q.theme = cleanText(p.theme, 60) || null;
  if (has('sample_url')) {
    const v = cleanUrl(p.sample_url);
    if (v === null) throw bad('收录样例不是网址');
    q.sample_url = v || null;
  }
  for (const k of Object.keys(q)) if (q[k] === null || q[k] === '') delete q[k];
  return q;
}

/** 把页面或命令行给的字段洗成能存的样子；不合法的报错，没给的字段不动 */
function applyPatch(item, p = {}) {
  const has = (k) => Object.prototype.hasOwnProperty.call(p, k) && p[k] !== undefined;
  if (has('media')) {
    const v = cleanDomain(p.media);
    if (!v) throw bad('发在哪个站：要写域名，比如 techbullion.com');
    item.media = v;
  }
  if (has('site')) {
    const v = cleanDomain(p.site);
    if (String(p.site ?? '').trim() && !v) throw bad('给哪个站：要写域名，比如 demobanana-2.com');
    // 旧域名记成档案里的现用域名（banana-demo.com → demoimg.ai），链到的页面另外记在 target_url
    item.site = v ? registrySite(v)?.domain || v : '';
  }
  for (const k of ['article_url', 'target_url']) {
    if (!has(k)) continue;
    const v = cleanUrl(p[k]);
    if (v === null) throw bad(`${k === 'article_url' ? '文章地址' : '链到哪页'}不是网址`);
    item[k] = v;
  }
  for (const [k, max] of [['anchor', 200], ['vendor', 80], ['channel', 40], ['note', 2000], ['source', 300]]) {
    if (has(k)) item[k] = cleanText(p[k], max);
  }
  if (has('currency')) item.currency = cleanText(p.currency, 8).toUpperCase() || 'USD';
  for (const k of ['ordered_at', 'published_at', 'paid_at']) {
    if (!has(k)) continue;
    const v = cleanDate(p[k]);
    if (v === null) throw bad(`日期要写成 2026-11-27 这样：${p[k]}`);
    item[k] = v;
  }
  if (has('price')) {
    const v = cleanNum(p.price, { max: 1e6 });
    if (v === undefined) throw bad(`价钱不对：${p.price}`);
    item.price = v;
  }
  if (has('paid')) {
    const v = p.paid === 'paid' ? true : p.paid === 'unpaid' ? false : yesNo(p.paid);
    if (v === undefined) throw bad('付没付：写 yes 或 no');
    item.paid = v === true ? 'paid' : v === false ? 'unpaid' : '';
    if (v === true && !item.paid_at && !has('paid_at')) item.paid_at = localDate();
    if (v !== true && !has('paid_at')) item.paid_at = '';
  }
  if (has('status')) {
    if (p.status && !STATUS_CN[p.status]) throw bad('状态：写 ordered、published 或 cancelled');
    item.status = p.status || '';
  }
  item.quality = cleanQuality(p, item.quality || {});
  if (has('indexed')) setIndex(item, p.indexed, p.indexed_at);
  if (has('link_ok')) {
    const v = yesNo(p.link_ok);
    if (v === undefined) throw bad('链接在不在：写 yes 或 no');
    item.manual = v === null ? null : { found: v, at: localIso() };
  }
}

/** 记一次查收录。“发出后几天收录”只在看到过没收录、或发出后不久第一次查就收了的时候才算得出 */
function setIndex(item, state, at) {
  const v = yesNo(state);
  if (v === undefined) throw bad('收录：写 yes 或 no');
  const day = cleanDate(at) || localDate();
  const prev = item.index || {};
  if (v === null) {
    item.index = null;
    return;
  }
  let first = prev.first_yes || null;
  if (v && !first && (prev.state === 'no' || (item.published_at && daysBetween(item.published_at, day) <= LAG_WINDOW))) first = day;
  item.index = { state: v ? 'yes' : 'no', at: day, first_yes: first };
}

function nextId(items) {
  const max = items.reduce((m, x) => Math.max(m, Number(x.id.slice(2)) || 0), 0);
  return `B-${String(max + 1).padStart(4, '0')}`;
}

// ---------- 读 ----------
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** 现在算哪一档：手动标了不做了就是不做了；有发出日期或文章地址就算已发，否则等发 */
export function stateOf(x) {
  if (x.status === 'cancelled') return 'cancelled';
  return x.published_at || x.article_url ? 'published' : 'ordered';
}

/** 核对出的毛病，没有是 null。自己标过“链接在 / 不在”的，盖过被拦了的自动结果 */
export function problemOf(x, quality = x.quality || {}) {
  if (stateOf(x) !== 'published') return null;
  if (!x.article_url) return '还没填文章地址';
  if (x.manual && !x.manual.found) return '链接不见了（自己看过）';
  const c = x.check;
  if (!c || c.error || c.blocked) return null;
  if (c.gone) return `文章没了（${c.http}）`;
  if (c.found === false && !x.manual?.found) return '文章里没找到我们的链接';
  const out = [];
  if (c.broken) out.push(`链接写错了（${c.broken}），点不到我们的站`);
  if (c.noindex) out.push('文章页写了 noindex，Google 不会收');
  if (c.rel && c.rel !== 'dofollow' && quality.link_type !== c.rel) out.push(`链接是 ${c.rel}`);
  return out.length ? out.join('；') : null;
}

const keyOf = (vendor, media) => `${String(vendor || '').toLowerCase()}|${media}`;

/** 每个发布站最新的一份报价（同一个站几家都报过，取最近报的） */
function latestOffers(offers) {
  const m = new Map();
  for (const o of offers) {
    const cur = m.get(o.media);
    if (!cur || String(o.at || '') > String(cur.at || '')) m.set(o.media, o);
  }
  return m;
}

/** 这一条的质量：自己填的优先，没填的用报价单上同一个站的 */
function qualityOf(x, offer) {
  const own = x.quality || {};
  const q = {};
  for (const k of QUALITY_KEYS) {
    if (own[k] !== undefined && own[k] !== null) q[k] = own[k];
    else if (offer?.[k] !== undefined && offer?.[k] !== null) q[k] = offer[k];
  }
  return q;
}

function view(x, today, offers) {
  const st = stateOf(x);
  const offer = offers.get(x.media) || null;
  const quality = qualityOf(x, offer);
  return {
    ...x,
    quality,
    own_quality: x.quality || {},
    quality_from: offer && Object.keys(quality).some((k) => x.quality?.[k] === undefined) ? { vendor: offer.vendor, at: offer.at } : null,
    offer_price: offer?.price ?? null,
    state: st,
    problem: problemOf(x, quality),
    days_live: st === 'published' && x.published_at ? Math.max(0, daysBetween(x.published_at, today)) : null,
    waiting_days: st === 'ordered' && x.ordered_at ? Math.max(0, daysBetween(x.ordered_at, today)) : null,
    index_lag: x.published_at && x.index?.first_yes ? Math.max(0, daysBetween(x.published_at, x.index.first_yes)) : null,
    google_url: x.article_url ? googleCheckUrl(x.article_url) : null,
  };
}

// 没付：明说没付的，或者没记付没付但有价钱的（价钱是 0 的免费补发不算）
const unpaidOf = (x) => x.state !== 'cancelled' && (x.paid === 'unpaid' || (x.paid !== 'paid' && !!x.price));

function matches(x, viewName, q) {
  if (viewName === 'all' && x.state === 'cancelled') return false;
  if (viewName === 'ordered' && x.state !== 'ordered') return false;
  if (viewName === 'published' && x.state !== 'published') return false;
  if (viewName === 'unindexed' && !(x.state === 'published' && x.index?.state !== 'yes')) return false;
  if (viewName === 'problem' && !x.problem) return false;
  if (viewName === 'unpaid' && !unpaidOf(x)) return false;
  if (!q) return true;
  const hay = [x.id, x.media, x.site, x.anchor, x.vendor, x.channel, x.note, x.article_url, x.target_url].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

const sortKey = (x) => `${x.published_at || x.ordered_at || x.created_at?.slice(0, 10) || ''}|${x.id}`;

function totals(list) {
  const live = list.filter((x) => x.state !== 'cancelled');
  const spent = {};
  const unpaid = {};
  for (const x of live) {
    if (!x.price) continue;
    const c = x.currency || 'USD';
    spent[c] = (spent[c] || 0) + x.price;
    if (x.paid !== 'paid') unpaid[c] = (unpaid[c] || 0) + x.price;
  }
  const pub = live.filter((x) => x.state === 'published');
  const lags = pub.map((x) => x.index_lag).filter((n) => n !== null);
  return {
    count: live.length,
    published: pub.length,
    ordered: live.filter((x) => x.state === 'ordered').length,
    indexed: pub.filter((x) => x.index?.state === 'yes').length,
    not_indexed: pub.filter((x) => x.index?.state === 'no').length,
    index_unknown: pub.filter((x) => !x.index?.state).length,
    problems: live.filter((x) => x.problem).length,
    unpaid_count: live.filter(unpaidOf).length,
    unpaid_no_price: live.filter((x) => unpaidOf(x) && (x.price === null || x.price === undefined)).length,
    no_price: live.filter((x) => x.price === null || x.price === undefined).length,
    spent,
    unpaid,
    avg_index_lag: lags.length ? Math.round(lags.reduce((a, b) => a + b, 0) / lags.length) : null,
    cancelled: list.length - live.length,
  };
}

/** 外链库：筛选后的列表、各站各卖家有几条、总数和花了多少 */
export function listBacklinks({ site = '', view: viewName = 'all', q = '' } = {}) {
  const today = localDate();
  const d = load();
  const offers = latestOffers(d.offers);
  const all = d.items.filter((x) => !x.deleted_at).map((x) => view(x, today, offers));
  const s = cleanDomain(site);
  const inSite = s ? all.filter((x) => x.site === s) : all;
  const v = VIEWS.includes(viewName) ? viewName : 'all';
  const items = inSite.filter((x) => matches(x, v, String(q || '').trim())).sort((a, b) => sortKey(b).localeCompare(sortKey(a)));
  const count = (key) => {
    const m = new Map();
    for (const x of all) if (x[key] && x.state !== 'cancelled') m.set(x[key], (m.get(x[key]) || 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, n]) => ({ name, n }));
  };
  const views = Object.fromEntries(VIEWS.map((k) => [k, inSite.filter((x) => matches(x, k, '')).length]));
  return { items, totals: totals(inSite), views, sites: count('site'), vendors: count('vendor'), offers_count: d.offers.length };
}

/** 记过的发布站（买过的和报价单上的），给图标用 */
export function knownMedia() {
  const d = load();
  return new Set([...d.items.filter((x) => !x.deleted_at).map((x) => x.media), ...d.offers.map((o) => o.media)]);
}

export function readBacklink(id) {
  const d = load();
  const x = d.items.find((b) => b.id === id && !b.deleted_at);
  if (!x) throw bad(`没有这条外链：${id}`, 404);
  return view(x, localDate(), latestOffers(d.offers));
}

const blank = () => ({
  id: '', media: '', site: '', target_url: '', anchor: '', article_url: '', vendor: '', channel: '', price: null, currency: 'USD', paid: '', paid_at: '',
  ordered_at: '', published_at: '', status: '', quality: {}, index: null, check: null, manual: null, note: '', source: '', created_at: '', updated_at: '',
});

/** 加一条。同一个发布站 + 同一篇文章（或同一个站 + 还没发）已经有了就报重复，免得记两遍 */
export function addBacklink(input = {}) {
  return withLock((d) => {
    const item = { ...blank(), id: nextId(d.items), created_at: localIso(), updated_at: localIso() };
    const { index, check, manual, ...rest } = input;
    applyPatch(item, rest);
    if (!item.media) throw bad('发在哪个站：要写域名，比如 techbullion.com');
    if (!item.ordered_at && !Object.prototype.hasOwnProperty.call(input, 'ordered_at')) item.ordered_at = item.published_at || localDate();
    // 导入历史数据时可以直接带上查过的收录和核对结果
    if (index !== undefined) item.index = index;
    if (check !== undefined) item.check = check;
    if (manual !== undefined) item.manual = manual;
    const dup = d.items.find((x) => !x.deleted_at && x.media === item.media && x.site === item.site && (item.article_url ? x.article_url === item.article_url : !x.article_url && stateOf(x) === 'ordered'));
    if (dup && !input.allow_dup) throw bad(`已经记过了：${dup.id}（${dup.media}${dup.site ? ` → ${dup.site}` : ''}）。真要再记一条，加 allow_dup`, 409);
    d.items.push(item);
    return view(item, localDate(), latestOffers(d.offers));
  });
}

export function updateBacklink(id, patch = {}) {
  return withLock((d) => {
    const item = d.items.find((x) => x.id === id && !x.deleted_at);
    if (!item) throw bad(`没有这条外链：${id}`, 404);
    const before = { article_url: item.article_url, site: item.site, target_url: item.target_url };
    applyPatch(item, patch);
    if (!item.media) throw bad('发在哪个站不能空');
    // 文章地址或链到哪换了，上次核对的结果就不算数了
    if (before.article_url !== item.article_url || before.site !== item.site || before.target_url !== item.target_url) {
      item.check = null;
      item.manual = null;
    }
    item.updated_at = localIso();
    return view(item, localDate(), latestOffers(d.offers));
  });
}

export function removeBacklink(id) {
  return withLock((d) => {
    const item = d.items.find((x) => x.id === id && !x.deleted_at);
    if (!item) throw bad(`没有这条外链：${id}`, 404);
    item.deleted_at = localIso();
    return { ok: true, id };
  });
}

export function restoreBacklink(id) {
  return withLock((d) => {
    const item = d.items.find((x) => x.id === id);
    if (!item) throw bad(`没有这条外链：${id}`, 404);
    delete item.deleted_at;
    return view(item, localDate(), latestOffers(d.offers));
  });
}

// ---------- 报价单 ----------
/**
 * 导入一张卖家的外链表：每行至少有 media，可带 price 和质量字段。按“卖家 + 站”更新，价钱变了留一条历史。
 * 表上没有的站不删（卖家这次没列，不等于不卖了）。返回加了几个、更新了几个、价钱变了的有哪些
 */
export function importOffers(rows = [], { vendor = '', at = '', source = '', currency = 'USD' } = {}) {
  const day = cleanDate(at) || localDate();
  const who = cleanText(vendor, 80);
  if (!Array.isArray(rows) || !rows.length) throw bad('报价单是空的');
  return withLock((d) => {
    let added = 0;
    let updated = 0;
    const changed = [];
    for (const r of rows) {
      const media = cleanDomain(r.media || r.site || r.website);
      if (!media) continue;
      const price = r.price === undefined ? undefined : cleanNum(r.price, { max: 1e6 });
      if (price === undefined && r.price !== undefined) throw bad(`${media} 的价钱不对：${r.price}`);
      const q = cleanQuality(r);
      const k = keyOf(r.vendor || who, media);
      let o = d.offers.find((x) => keyOf(x.vendor, x.media) === k);
      if (!o) {
        o = { media, vendor: cleanText(r.vendor || who, 80), price: null, currency, at: day, prices: [], source: '' };
        d.offers.push(o);
        added++;
      } else updated++;
      if (price !== undefined && price !== null && price !== o.price) {
        if (o.price !== null && o.price !== undefined) changed.push({ media, from: o.price, to: price });
        o.prices = [...(o.prices || []), { at: day, price }].slice(-12);
        o.price = price;
      }
      Object.assign(o, q, { at: day, currency: r.currency || o.currency || currency, source: cleanText(r.source || source, 300) || o.source });
    }
    return { added, updated, changed };
  });
}

/** 报价单：每个站一行，带上买过几次、给了哪些站、Google 收了几篇，用来挑下一批 */
export function listOffers({ q = '', sort = 'dr' } = {}) {
  const d = load();
  const today = localDate();
  const offers = latestOffers(d.offers);
  const items = d.items.filter((x) => !x.deleted_at).map((x) => view(x, today, offers)).filter((x) => x.state !== 'cancelled');
  const bought = new Map();
  for (const x of items) {
    const b = bought.get(x.media) || { n: 0, published: 0, indexed: 0, sites: new Set(), last: '', last_price: null, prices: [] };
    b.n++;
    if (x.state === 'published') b.published++;
    if (x.index?.state === 'yes') b.indexed++;
    if (x.site) b.sites.add(x.site);
    const when = x.published_at || x.ordered_at || '';
    if (when >= b.last) {
      b.last = when;
      if (x.price) b.last_price = x.price;
    }
    if (x.price) b.prices.push(x.price);
    bought.set(x.media, b);
  }
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const list = d.offers
    .filter((o) => !words.length || words.every((w) => `${o.media} ${o.vendor} ${o.theme || ''}`.toLowerCase().includes(w)))
    .map((o) => {
      const b = bought.get(o.media);
      return { ...o, bought: b ? { n: b.n, published: b.published, indexed: b.indexed, sites: [...b.sites], last: b.last || null, last_price: b.last_price, avg_price: b.prices.length ? Math.round(b.prices.reduce((s, n) => s + n, 0) / b.prices.length) : null } : null };
    });
  const num = (v) => (typeof v === 'number' ? v : -1);
  const by = {
    dr: (a, b) => num(b.dr) - num(a.dr) || num(b.traffic) - num(a.traffic),
    traffic: (a, b) => num(b.traffic) - num(a.traffic) || num(b.dr) - num(a.dr),
    price: (a, b) => (a.price ?? 1e9) - (b.price ?? 1e9) || num(b.dr) - num(a.dr),
    bought: (a, b) => (b.bought?.n || 0) - (a.bought?.n || 0) || num(b.dr) - num(a.dr),
  }[sort] || ((a, b) => num(b.dr) - num(a.dr));
  return { offers: list.sort((a, b) => by(a, b) || a.media.localeCompare(b.media)), vendors: [...new Set(d.offers.map((o) => o.vendor).filter(Boolean))], updated_at: d.offers.reduce((m, o) => (String(o.at) > m ? String(o.at) : m), '') || null };
}

// ---------- 核对：读文章，看我们的链接在不在 ----------
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3] ?? '').replace(/&amp;/g, '&') : null;
};
const rawHost = (u) => {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return '';
  }
};
const underDomain = (host, dom) => !!host && !!dom && (host === dom || host.endsWith(`.${dom}`));

/** 从文章 HTML 里找链到 targets（我们的域名）的链接，和页面的 noindex、canonical */
export function inspectHtml(html, base, targets) {
  const out = { links: [], noindex: false, canonical: null };
  const head = String(html).slice(0, 200_000);
  for (const tag of head.match(/<meta\b[^>]*>/gi) || []) {
    if (/^(robots|googlebot)$/i.test(attr(tag, 'name') || '') && /noindex/i.test(attr(tag, 'content') || '')) out.noindex = true;
  }
  for (const tag of head.match(/<link\b[^>]*>/gi) || []) {
    if (/(^|\s)canonical(\s|$)/i.test(attr(tag, 'rel') || '')) {
      try {
        out.canonical = new URL(attr(tag, 'href') || '', base).href;
      } catch {}
      break;
    }
  }
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (let m; (m = re.exec(html)) && out.links.length < 20;) {
    const tag = `<a ${m[1]}>`;
    const href = attr(tag, 'href');
    if (!href) continue;
    let u;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    // 域名后面多一个点（demoimg.ai./）浏览器打不开我们的站：照样算找到了，但标成写错了
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const trimmed = host.replace(/\.+$/, '');
    if (!targets.some((t) => underDomain(trimmed, t))) continue;
    const relRaw = (attr(tag, 'rel') || '').toLowerCase();
    const rels = LINK_TYPES.filter((t) => t !== 'dofollow' && new RegExp(`(^|\\s)${t}(\\s|$)`).test(relRaw));
    const text = m[2].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().slice(0, 120);
    out.links.push({ href: u.href, rel: rels.length ? rels.join(' ') : 'dofollow', text, broken: host !== trimmed ? `${trimmed}.` : null });
  }
  return out;
}

// 401/403/429/503 多半是防爬（Cloudflare 之类），说明不了文章在不在；404/410 才是文章没了
const BLOCK_CODES = new Set([401, 403, 429, 503]);
const GONE_CODES = new Set([404, 410]);

/** 读一篇文章（跟跳转，最多 3MB），返回 { http, final_url, html, robots } */
async function fetchArticle(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(CHECK_TIMEOUT), headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en-US,en;q=0.9' } });
  const chunks = [];
  let size = 0;
  if (res.body) {
    for await (const chunk of res.body) {
      size += chunk.length;
      chunks.push(chunk);
      if (size > CHECK_MAX) {
        await res.body.cancel?.().catch(() => {});
        break;
      }
    }
  }
  return { http: res.status, final_url: res.url || url, html: Buffer.concat(chunks).toString('utf8'), robots: res.headers?.get?.('x-robots-tag') || '' };
}

/** 找哪些域名的链接：给的站、它在档案里的旧域名、链到的那页的域名 */
function targetsOf(x) {
  const reg = x.site ? registrySite(x.site) : null;
  return [...new Set([x.site, ...(reg?.aliases || []), cleanDomain(rawHost(x.target_url))].filter(Boolean))];
}

/** 把读到的页面变成核对结果（单独拿出来，导入历史数据和测试都用它） */
export function checkResult({ http, final_url, html, robots = '' }, x, { via } = {}) {
  const at = localIso();
  if (BLOCK_CODES.has(http)) return { at, http, blocked: true, via };
  if (GONE_CODES.has(http)) return { at, http, gone: true, via };
  const ins = inspectHtml(html, final_url, targetsOf(x));
  const good = ins.links.filter((l) => !l.broken);
  const best = good.find((l) => l.rel === 'dofollow') || good[0] || ins.links[0] || null;
  const strip = (u) => String(u || '').replace(/[#?].*$/, '').replace(/\/$/, '');
  return {
    at,
    http,
    via,
    final_url: strip(final_url) !== strip(x.article_url) ? final_url : undefined,
    found: http < 400 ? ins.links.length > 0 : null,
    broken: !good.length && ins.links.length ? ins.links[0].broken : undefined,
    rel: best?.rel || null,
    anchor: best?.text || null,
    href: best?.href || null,
    links: ins.links.length,
    noindex: ins.noindex || /noindex/i.test(robots),
    canonical: ins.canonical && strip(ins.canonical) !== strip(final_url) ? ins.canonical : undefined,
  };
}

/** 核对一条：结果存进 check，返回这一条 */
export async function checkBacklink(id, { fetchImpl } = {}) {
  const x = readBacklink(id);
  if (!x.article_url) throw bad('还没填文章地址，没法核对');
  if (!targetsOf(x).length) throw bad('还没填给哪个站，不知道找哪个链接');
  let check;
  try {
    check = checkResult(await fetchArticle(x.article_url, fetchImpl), x);
  } catch (e) {
    check = { at: localIso(), error: e.name === 'TimeoutError' ? '超时了' : e.cause?.code || e.message || '读不到' };
  }
  return withLock((d) => {
    const item = d.items.find((b) => b.id === id && !b.deleted_at);
    if (!item) throw bad(`没有这条外链：${id}`, 404);
    // 这次被拦了、上次读到过：留着上次的结果，只记一笔这次没读到
    item.check = (check.blocked || check.error) && item.check && !item.check.blocked && !item.check.error ? { ...item.check, last_try: check } : check;
    return view(item, localDate(), latestOffers(d.offers));
  });
}

let running = null;
/** 核对全部已发的（一次 3 条并发）；已经在跑就不再开 */
export function checkAll({ onDone, fetchImpl } = {}) {
  if (running) return { started: false, running: true };
  const ids = listBacklinks({ view: 'published' }).items.filter((x) => x.article_url && targetsOf(x).length).map((x) => x.id);
  running = (async () => {
    const queue = [...ids];
    const results = [];
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (queue.length) {
        const id = queue.shift();
        results.push(await checkBacklink(id, { fetchImpl }).catch((e) => ({ id, error: e.message })));
      }
    }));
    return results;
  })().finally(() => {
    running = null;
    onDone?.();
  });
  return { started: true, count: ids.length, done: running };
}
export const checking = () => !!running;

/** 去 Google 查收录的搜索地址：site: 加上文章地址去掉协议和末尾斜杠 */
export const googleCheckUrl = (articleUrl) => `https://www.google.com/search?hl=en&q=${encodeURIComponent(`site:${String(articleUrl).replace(/^https?:\/\//, '').replace(/#.*$/, '').replace(/\/$/, '')}`)}`;

// ---------- 免费外链 ----------
export const FREE_KINDS = { article: '文章页', comment: '评论', forum: '论坛', profile: '个人页', directory: '目录', platform: '博客平台' };
export const FREE_VIEWS = ['all', 'high', 'mid', 'low', 'none', 'spam', 'paid'];
// AS（Semrush Authority Score）分三档；名单导进来的没有分数
const tierOf = (as) => (as === null || as === undefined ? 'none' : as >= 40 ? 'high' : as >= 20 ? 'mid' : 'low');

/** 域名：带协议、www、路径都行；中文、泰文这种域名也认，存成能读的样子；认不出是 '' */
export function cleanHost(v) {
  const s = String(v ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').split(/[/?#\s]/)[0].replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.$/, '');
  if (!s || s.length > 120) return '';
  try {
    const h = new URL(`https://${s}`).hostname.replace(/^www\./, '');
    return DOMAIN_RE.test(h) ? domainToUnicode(h) || h : '';
  } catch {
    return '';
  }
}
const pageHost = (u) => cleanHost(rawHost(u));

// 博客平台：在上面发自己的帖子或文章（同一个平台上不同人的博客也算这一类）
const PLATFORMS = ['substack.com', 'steemit.com', 'medium.com', 'blogspot.com', 'blogger.com', 'wordpress.com', 'tumblr.com', 'dev.to', 'hashnode.dev', 'hashnode.com', 'notion.site', 'telegra.ph', 'livejournal.com', 'weebly.com', 'wixsite.com', 'over-blog.com', 'hatenablog.com', 'note.com'];
// 目录：AI 工具导航、产品发布、站点资料页
const DIRECTORY_DOMAIN = /tools?[.-]|[.-]tools?\b|^tool(ify|atlas|s\b)|directory|submit|launch|alternatives?|producthunt|sideprojectors|saashub|startup|lineofsites|gptdemo|^creati\.ai$|topai|aihub|toolhub/;
const DIRECTORY_TITLE = /\bdirectory\b|\bsubmit\b|alternatives\b|\bai tools?\b|— features|: directory|discover, /i;
const KIND_RULES = [
  ['comment', /comment|replytocom|#respond|guestbook/i],
  ['profile', /\/(users?|members?|profiles?|author|people|accounts?)\/|\/@[^/?#]+\/?$|[?&](uid|user|userid)=/i],
  ['forum', /forums?[./]|viewtopic|showthread|\/threads?\/|\/topics?\/|\/community\/|\/discussions?\//i],
];

/** 看域名、网址、标题猜是哪种外链。评论、个人页、论坛按页面多数算（一样多算特别的那种），都不像算文章页 */
export function guessKind(x) {
  const dom = x.domain || '';
  if (PLATFORMS.some((p) => underDomain(dom, p))) return 'platform';
  const pages = x.pages || [];
  if (DIRECTORY_DOMAIN.test(dom) || pages.some((p) => DIRECTORY_TITLE.test(p.title || ''))) return 'directory';
  const n = { article: 0 };
  for (const p of pages) {
    const hit = KIND_RULES.find(([, re]) => re.test(p.url));
    n[hit ? hit[0] : 'article'] = (n[hit ? hit[0] : 'article'] || 0) + 1;
  }
  const best = KIND_RULES.map(([k]) => k).filter((k) => n[k]).sort((a, b) => n[b] - n[a])[0];
  return best && n[best] >= n.article ? best : 'article';
}

// 像垃圾：卖 PBN、卖外链的站，和批量注册的 seo-xxx.shop 这种域名
const SPAM_TITLE = /\bPBN\b|link ?building|(buy|quality|cheap|premium) backlinks|backlinks? for\b|SEO resource|boost your (google )?rank/i;
const SPAM_DOMAIN = /backlink|domraider|^seo(pxl)?-|^seopxl/i;
export const looksSpam = (x) => SPAM_DOMAIN.test(x.domain || '') || (x.pages || []).some((p) => SPAM_TITLE.test(p.title || ''));

/** 付费外链里发在这个域名上的那几条（Semrush 导出来的总表里也有买的） */
function paidIndex(items) {
  const live = items.filter((x) => !x.deleted_at && x.status !== 'cancelled');
  return (domain) => live.filter((x) => underDomain(x.media, domain)).map((x) => x.id);
}

function freeView(x, paidOf) {
  const pages = x.pages || [];
  const kind = FREE_KINDS[x.kind] ? x.kind : guessKind(x);
  const spam = typeof x.spam === 'boolean' ? x.spam : looksSpam(x);
  const sites = [...new Set(pages.map((p) => p.site).filter(Boolean))];
  const follow = [...new Set(pages.map((p) => p.follow).filter(Boolean))];
  return {
    ...x,
    pages,
    kind,
    kind_guessed: !FREE_KINDS[x.kind],
    spam,
    spam_guessed: typeof x.spam !== 'boolean',
    paid_ids: paidOf(x.domain),
    sites,
    follow,
    tier: tierOf(x.as),
  };
}

function freeMatches(x, viewName, q, kind) {
  if (viewName === 'spam' && !x.spam) return false;
  if (viewName === 'paid' && !x.paid_ids.length) return false;
  if (['high', 'mid', 'low', 'none'].includes(viewName) && x.tier !== viewName) return false;
  if (kind && x.kind !== kind) return false;
  if (!q) return true;
  const hay = [x.id, x.domain, x.note, x.source_label, ...x.sites, ...x.pages.flatMap((p) => [p.url, p.title])].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

const FREE_SORTS = {
  as: (a, b) => (b.as ?? -1) - (a.as ?? -1) || b.pages.length - a.pages.length || a.domain.localeCompare(b.domain),
  pages: (a, b) => b.pages.length - a.pages.length || (b.as ?? -1) - (a.as ?? -1) || a.domain.localeCompare(b.domain),
  domain: (a, b) => a.domain.localeCompare(b.domain),
};

/** 免费外链总表：筛选后的列表，和各档、各类型有几个 */
export function listFree({ view: viewName = 'all', q = '', kind = '', sort = 'as' } = {}) {
  const d = load();
  const paidOf = paidIndex(d.items);
  const all = d.free.filter((x) => !x.deleted_at).map((x) => freeView(x, paidOf));
  const v = FREE_VIEWS.includes(viewName) ? viewName : 'all';
  const k = FREE_KINDS[kind] ? kind : '';
  const items = all.filter((x) => freeMatches(x, v, String(q || '').trim(), k)).sort(FREE_SORTS[sort] || FREE_SORTS.as);
  const sources = new Map();
  for (const x of all) {
    const key = x.source || '';
    const s = sources.get(key) || { source: key, label: x.source_label || key || '没写', at: x.imported_at || '', n: 0 };
    s.n++;
    sources.set(key, s);
  }
  return {
    items,
    totals: {
      domains: all.length,
      pages: all.reduce((n, x) => n + x.pages.length, 0),
      scored: all.filter((x) => x.as !== null && x.as !== undefined).length,
      spam: all.filter((x) => x.spam).length,
      paid: all.filter((x) => x.paid_ids.length).length,
      mapped: all.filter((x) => x.sites.length).length,
      nofollow_known: all.filter((x) => x.follow.length).length,
    },
    views: Object.fromEntries(FREE_VIEWS.map((key) => [key, all.filter((x) => freeMatches(x, key, '', '')).length])),
    kinds: Object.fromEntries(Object.keys(FREE_KINDS).map((key) => [key, all.filter((x) => x.kind === key).length])),
    sources: [...sources.values()],
    channels_count: d.channels.length,
  };
}

export function readFree(id) {
  const d = load();
  const x = d.free.find((f) => f.id === id && !f.deleted_at);
  if (!x) throw bad(`没有这条免费外链：${id}`, 404);
  return freeView(x, paidIndex(d.items));
}

function nextFreeId(list) {
  const max = list.reduce((m, x) => Math.max(m, Number(x.id.slice(2)) || 0), 0);
  return `F-${String(max + 1).padStart(4, '0')}`;
}

const cleanFollow = (v) => {
  const s = String(v ?? '').toLowerCase();
  return /nofollow/.test(s) ? 'nofollow' : /sponsored/.test(s) ? 'sponsored' : /ugc/.test(s) ? 'ugc' : /dofollow|follow/.test(s) ? 'dofollow' : '';
};

/**
 * 导入免费外链：每行 { domain?, url?, title?, as?, follow?, site?, seen? }。按域名合并，同一个网址只记一次；
 * 有网址没域名的，归到已有的那个域名（网址的主机在它下面），没有就新开一个。分数只在原来没有时补上，
 * 给哪个站（site）有就写上，所以以后对项目可以再导一遍只带 url 和 site 的表。
 * 返回加了几个域名、补了几个页面、对上了几个页面的项目
 */
export function importFree(rows = [], { source = '', label = '', at = '' } = {}) {
  if (!Array.isArray(rows) || !rows.length) throw bad('表是空的');
  const day = cleanDate(at) || localDate();
  return withLock((d) => {
    let added = 0;
    let pagesAdded = 0;
    let mapped = 0;
    let skipped = 0;
    const live = () => d.free.filter((x) => !x.deleted_at);
    for (const r of rows) {
      const url = r.url ? cleanUrl(r.url, 2000) : '';
      const host = url ? pageHost(url) : '';
      const domain = cleanHost(r.domain) || '';
      if (!domain && !host) {
        skipped++;
        continue;
      }
      let x = domain ? live().find((f) => f.domain === domain) : null;
      // 没写域名的（比如以后只带网址和项目的表）：先找记过的同一个网址，再找网址在它下面的域名
      if (!x && !domain) x = live().find((f) => f.pages.some((p) => p.url === url)) || live().filter((f) => underDomain(host, f.domain)).sort((a, b) => b.domain.length - a.domain.length)[0];
      if (!x) {
        x = { id: nextFreeId(d.free), domain: domain || host, as: null, pages: [], source: cleanText(r.source || source, 40), source_label: cleanText(r.source_label || label, 80), imported_at: day, kind: '', spam: null, note: '', created_at: localIso(), updated_at: localIso() };
        d.free.push(x);
        added++;
      }
      const as = r.as === undefined ? null : cleanNum(r.as, { max: 100, int: true });
      if (as !== null && as !== undefined && (x.as === null || x.as === undefined)) x.as = as;
      if (url) {
        let p = x.pages.find((pg) => pg.url === url);
        if (!p) {
          p = { url, title: '' };
          x.pages.push(p);
          pagesAdded++;
        }
        const title = cleanText(r.title, 300);
        if (title && !p.title) p.title = title;
        const follow = cleanFollow(r.follow);
        if (follow && !p.follow) p.follow = follow;
        const seen = cleanDate(r.seen);
        if (seen && !p.seen) p.seen = seen;
        const site = cleanDomain(r.site);
        if (site) {
          const s = registrySite(site)?.domain || site;
          if (p.site !== s) mapped++;
          p.site = s;
        }
      }
      if (r.note && !x.note) x.note = cleanText(r.note, 2000);
      x.updated_at = localIso();
    }
    return { added, pages_added: pagesAdded, mapped, skipped, total: live().length };
  });
}

/** 改一条免费外链：类型、像不像垃圾（'' 回到猜的）、备注、分数；site 加 url 只改那一页，不带 url 改全部页面 */
export function updateFree(id, p = {}) {
  return withLock((d) => {
    const x = d.free.find((f) => f.id === id && !f.deleted_at);
    if (!x) throw bad(`没有这条免费外链：${id}`, 404);
    const has = (k) => Object.prototype.hasOwnProperty.call(p, k) && p[k] !== undefined;
    if (has('kind')) {
      if (p.kind && !FREE_KINDS[p.kind]) throw bad(`类型：写 ${Object.keys(FREE_KINDS).join('、')}，或空着回到猜的`);
      x.kind = p.kind || '';
    }
    if (has('spam')) {
      const v = yesNo(p.spam);
      if (v === undefined) throw bad('像不像垃圾：写 yes、no，或空着回到猜的');
      x.spam = v;
    }
    if (has('as')) {
      const v = cleanNum(p.as, { max: 100, int: true });
      if (v === undefined) throw bad(`AS 要是 0 到 100：${p.as}`);
      x.as = v;
    }
    if (has('note')) x.note = cleanText(p.note, 2000);
    if (has('site')) {
      const v = cleanDomain(p.site);
      if (String(p.site ?? '').trim() && !v) throw bad('给哪个站：要写域名，比如 demobanana-2.com');
      const s = v ? registrySite(v)?.domain || v : '';
      const url = has('url') ? cleanUrl(p.url, 2000) : '';
      const pages = url ? x.pages.filter((pg) => pg.url === url) : x.pages;
      if (url && !pages.length) throw bad(`${id} 下面没有这个网址`);
      for (const pg of pages) {
        if (s) pg.site = s;
        else delete pg.site;
      }
    }
    x.updated_at = localIso();
    return freeView(x, paidIndex(d.items));
  });
}

export function removeFree(id) {
  return withLock((d) => {
    const x = d.free.find((f) => f.id === id && !f.deleted_at);
    if (!x) throw bad(`没有这条免费外链：${id}`, 404);
    x.deleted_at = localIso();
    return { ok: true, id };
  });
}

export function restoreFree(id) {
  return withLock((d) => {
    const x = d.free.find((f) => f.id === id);
    if (!x) throw bad(`没有这条免费外链：${id}`, 404);
    delete x.deleted_at;
    return freeView(x, paidIndex(d.items));
  });
}

// ---------- 免费平台 ----------
const CHANNEL_TEXT = { name: 80, kind: 80, cost: 120, link: 160, use: 400, note: 1200 };

/** 导入能免费发外链的平台：每行 { name, domain, url, kind, cost, link, rank, votes, use, note }，按域名合并 */
export function importChannels(rows = [], { at = '' } = {}) {
  if (!Array.isArray(rows) || !rows.length) throw bad('表是空的');
  const day = cleanDate(at) || localDate();
  return withLock((d) => {
    let added = 0;
    let updated = 0;
    for (const r of rows) {
      const domain = cleanHost(r.domain || r.url);
      if (!domain) continue;
      let c = d.channels.find((x) => x.domain === domain);
      if (!c) {
        c = { domain, at: day };
        d.channels.push(c);
        added++;
      } else updated++;
      for (const [k, max] of Object.entries(CHANNEL_TEXT)) if (r[k] !== undefined) c[k] = cleanText(r[k], max);
      const url = cleanUrl(r.url);
      if (url) c.url = url;
      c.link_type = cleanFollow(r.link_type ?? r.link) || null;
      for (const k of ['rank', 'votes']) if (r[k] !== undefined) c[k] = cleanNum(String(r[k]).replace(/[^\d.]/g, ''), { int: true }) ?? null;
      // 提交入口：备注里提到的、不是首页的网址
      const entries = [...new Set([...(r.entry_urls || []), ...String(r.note || '').match(/https?:\/\/[^\s，。；、）)]+/g) || []].map((u) => cleanUrl(u)).filter((u) => u && u !== c.url))];
      if (entries.length || r.entry_urls) c.entry_urls = entries;
      c.at = day;
    }
    return { added, updated, total: d.channels.length };
  });
}

/** 免费平台：按榜单排名排，带上总表里这个平台已经有几个页面 */
export function listChannels() {
  const d = load();
  const free = d.free.filter((x) => !x.deleted_at);
  const channels = d.channels.map((c) => {
    const hits = free.filter((x) => underDomain(x.domain, c.domain) || underDomain(c.domain, x.domain));
    return { ...c, in_free: hits.length ? { ids: hits.map((x) => x.id), pages: hits.reduce((n, x) => n + x.pages.length, 0) } : null };
  });
  return { channels: channels.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.domain.localeCompare(b.domain)), updated_at: d.channels.reduce((m, c) => (String(c.at) > m ? String(c.at) : m), '') || null };
}
