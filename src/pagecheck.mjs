// 页面体检：读一页的 HTML（服务端给的那份，Google 第一眼看到的），数正文字数、H1–H3、没写 alt 的图、结构化数据，
// 再看标题、描述、canonical、noindex、语言、分享图。上站前和改完页面后用：站点全景最下面一块，命令行 jot page-check。
//
// 只查站点档案里的站（域名和旧域名，带不带 www 都行），不帮着去读别人的网站；只 GET，不登录、不提交。
// 浏览器里才渲染出来的字（客户端组件）这里数不到，正好也是 Google 第一遍抓不到的。
import { registrySite } from './registry.mjs';
import { gscTable } from './gsc.mjs';

const MAX = 3 * 1024 * 1024;
const TIMEOUT = 20_000;
const TTL = 30 * 60 * 1000;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? '') : null;
};
const hasAttr = (tag, name) => new RegExp(`\\s${name}(\\s*=|[\\s/>])`, 'i').test(tag);
function decode(s) {
  return String(s)
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Math.min(parseInt(n, 16), 0x10ffff)))
    .replace(/&amp;/g, '&');
}
const text = (html) => decode(String(html).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯]/g;
/** 字数：英文这类按词数，中日韩按字数，两样相加 */
export function wordCount(s) {
  const str = String(s || '');
  const cjk = (str.match(CJK) || []).length;
  const words = (str.replace(CJK, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
  return { words: words + cjk, cjk };
}

/** 结构化数据：JSON-LD 里的 @type（含 @graph 里的），写坏了的段数；microdata 的 itemtype */
function structured(html) {
  const types = [];
  let broken = 0;
  const walk = (x, depth = 0) => {
    if (!x || typeof x !== 'object' || depth > 6) return;
    if (Array.isArray(x)) return x.forEach((y) => walk(y, depth + 1));
    const t = x['@type'];
    if (depth <= 2) for (const v of Array.isArray(t) ? t : t ? [t] : []) if (typeof v === 'string') types.push(v);
    if (x['@graph']) walk(x['@graph'], depth + 1);
  };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walk(JSON.parse(m[1].trim()));
    } catch {
      broken++;
    }
  }
  const micro = [...html.matchAll(/\sitemtype\s*=\s*["']?https?:\/\/schema\.org\/([A-Za-z]+)/gi)].map((m) => m[1]);
  return { types: [...new Set([...types, ...micro])], broken, blocks: (html.match(/application\/ld\+json/gi) || []).length };
}

const sameUrl = (a, b) => {
  const n = (u) => {
    try {
      const x = new URL(u);
      return `${x.protocol}//${x.hostname.replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '') || '/'}${x.search}`;
    } catch {
      return u;
    }
  };
  return n(a) === n(b);
};

/** 一页 HTML 的体检结果（不联网，测试和命令行都用它）。url 是最后落到的地址 */
export function inspectPage(html, url, { robots = '' } = {}) {
  const src = String(html || '');
  const headEnd = src.search(/<\/head>/i);
  const head = headEnd > 0 ? src.slice(0, headEnd) : src.slice(0, 200_000);
  const metas = head.match(/<meta\b[^>]*>/gi) || [];
  const meta = (key, val) => metas.find((t) => (attr(t, key) || '').toLowerCase() === val);
  const links = head.match(/<link\b[^>]*>/gi) || [];
  const title = text((head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '') || null;
  const desc = attr(meta('name', 'description') || '', 'content');
  const canonTag = links.find((t) => /(^|\s)canonical(\s|$)/i.test(attr(t, 'rel') || ''));
  let canonical = null;
  try {
    canonical = canonTag ? new URL(attr(canonTag, 'href') || '', url).href : null;
  } catch {}
  const robotsMeta = [meta('name', 'robots'), meta('name', 'googlebot')].filter(Boolean).map((t) => attr(t, 'content') || '').join(',');
  const noindex = /noindex/i.test(robotsMeta) || /noindex/i.test(robots);
  const hreflang = links.filter((t) => /alternate/i.test(attr(t, 'rel') || '') && attr(t, 'hreflang')).length;
  const lang = attr((src.match(/<html\b[^>]*>/i) || [''])[0], 'lang');
  const ogImage = attr(meta('property', 'og:image') || meta('name', 'og:image') || meta('name', 'twitter:image') || '', 'content');

  // 正文：去掉 head、脚本、样式、svg 这些不给人看的
  const body = (src.match(/<body\b[^>]*>([\s\S]*)<\/body>/i) || [null, src.slice(headEnd > 0 ? headEnd : 0)])[1]
    .replace(/<(script|style|noscript|template|svg|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const heads = (n) => [...body.matchAll(new RegExp(`<h${n}\\b[^>]*>([\\s\\S]*?)<\\/h${n}>`, 'gi'))].map((m) => text(m[1]).slice(0, 120)).filter((x) => x);
  const h1 = heads(1);
  const h2 = heads(2);
  const h3 = heads(3);
  const imgs = body.match(/<img\b[^>]*>/gi) || [];
  const noAlt = imgs.filter((t) => !hasAttr(t, 'alt'));
  const emptyAlt = imgs.filter((t) => hasAttr(t, 'alt') && !(attr(t, 'alt') || '').trim());
  const { words, cjk } = wordCount(text(body));
  const sd = structured(src);
  const cjkPage = words > 0 && cjk / words > 0.3;

  const out = {
    title, title_len: title ? [...title].length : 0,
    description: desc, description_len: desc ? [...desc].length : 0,
    canonical, noindex, lang: lang || null, hreflang, og_image: Boolean(ogImage),
    words, cjk_page: cjkPage,
    h1, h2_count: h2.length, h3_count: h3.length, h2: h2.slice(0, 8),
    images: imgs.length, no_alt: noAlt.length, empty_alt: emptyAlt.length,
    no_alt_src: noAlt.slice(0, 5).map((t) => (attr(t, 'src') || '').slice(0, 160)),
    schema: sd.types, schema_broken: sd.broken,
  };
  out.issues = issuesOf(out, url);
  return out;
}

// 门槛按常见的 SEO 建议；中日韩为主的页面标题、描述按字数另算
function issuesOf(p, url) {
  const list = [];
  const add = (level, msg) => list.push({ level, msg });
  const [tMin, tMax, dMin, dMax] = p.cjk_page ? [10, 35, 40, 100] : [30, 65, 70, 170];
  if (p.noindex) add('bad', '写了 noindex，Google 不收这页');
  if (p.canonical && !sameUrl(p.canonical, url)) add('warn', `canonical 指到别的页（${p.canonical}）`);
  if (!p.title) add('bad', '没有标题');
  else if (p.title_len < tMin || p.title_len > tMax) add('warn', `标题 ${p.title_len} 字（建议 ${tMin}–${tMax}）`);
  if (!p.description) add('warn', '没有描述（meta description）');
  else if (p.description_len < dMin || p.description_len > dMax) add('warn', `描述 ${p.description_len} 字（建议 ${dMin}–${dMax}）`);
  if (!p.h1.length) add('bad', '没有 H1');
  else if (p.h1.length > 1) add('warn', `H1 有 ${p.h1.length} 个`);
  if (!p.h2_count) add('warn', '没有 H2');
  if (p.words < 300) add('warn', `正文只有 ${p.words} 字（服务端给的 HTML 里）`);
  if (p.no_alt) add('warn', `${p.no_alt} 张图没写 alt`);
  if (p.schema_broken) add('bad', `${p.schema_broken} 段结构化数据（JSON-LD）写坏了，解析不了`);
  else if (!p.schema.length) add('warn', '没有结构化数据');
  if (!p.lang) add('warn', '<html> 没写 lang');
  if (!p.og_image) add('warn', '没有 og:image，分享出去没图');
  return list;
}

/** 这个地址是不是站点档案里的站（域名、旧域名，带不带 www），是就返回档案那一条 */
export function siteOfUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || ''));
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || (u.port && u.port !== '443' && u.port !== '80')) return null;
  return registrySite(u.hostname.toLowerCase().replace(/^www\./, ''));
}

async function fetchPage(url, fetchImpl) {
  const t0 = Date.now();
  const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT), headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en-US,en;q=0.9' } });
  const chunks = [];
  let size = 0;
  if (res.body) {
    for await (const chunk of res.body) {
      size += chunk.length;
      chunks.push(chunk);
      if (size > MAX) {
        await res.body.cancel?.().catch(() => {});
        break;
      }
    }
  }
  return { http: res.status, final_url: res.url || url, html: Buffer.concat(chunks).toString('utf8'), robots: res.headers?.get?.('x-robots-tag') || '', type: res.headers?.get?.('content-type') || '', ms: Date.now() - t0 };
}

const cache = new Map(); // url -> { at, out }
/** 查一页。只查档案里的站；跳转到档案外的站就不往下看了 */
export async function checkPage(url, { fresh = false, fetchImpl = fetch } = {}) {
  if (!siteOfUrl(url)) throw bad('只查站点档案里的站（域名或旧域名），地址要以 https:// 开头');
  const hit = cache.get(url);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.out;
  let out;
  try {
    const r = await fetchPage(url, fetchImpl);
    out = { url, final_url: r.final_url, http: r.http, ms: r.ms, checked_at: new Date().toISOString() };
    if (r.final_url !== url && !siteOfUrl(r.final_url)) out.issues = [{ level: 'bad', msg: `跳到了档案外的地址（${r.final_url}）` }];
    else if (r.http >= 400) out.issues = [{ level: 'bad', msg: `打不开（HTTP ${r.http}）${[401, 403, 429, 503].includes(r.http) ? '，可能是防爬拦了脚本，自己用浏览器看一下' : ''}` }];
    else if (r.type && !/html/i.test(r.type)) out.issues = [{ level: 'bad', msg: `不是网页（${r.type.split(';')[0]}）` }];
    else Object.assign(out, inspectPage(r.html, r.final_url, { robots: r.robots }));
    if (!sameUrl(r.final_url, url) && out.title !== undefined) out.issues.unshift({ level: 'warn', msg: `跳转到了 ${r.final_url}` });
  } catch (e) {
    out = { url, http: null, checked_at: new Date().toISOString(), issues: [{ level: 'bad', msg: `读不到：${e.name === 'TimeoutError' ? `${TIMEOUT / 1000} 秒没读完` : e.message}` }] };
  }
  cache.set(url, { at: Date.now(), out });
  return out;
}

/** 一个站该查哪几页：首页，加上 GSC 近 28 天点击最多的几页（同一个站的，去掉首页） */
export async function pagesToCheck(domain, { limit = 5 } = {}) {
  const home = `https://${domain}/`;
  let top = [];
  try {
    const t = await gscTable({ site: domain, range: '28d', dim: 'page', limit: 10 });
    top = (t.rows || []).map((r) => r.key).filter((u) => siteOfUrl(u)?.domain === domain && !sameUrl(u, home));
  } catch {}
  return [{ url: home, why: '首页' }, ...top.slice(0, limit - 1).map((url) => ({ url, why: 'GSC 近 28 天点击多' }))];
}

/** 一个站的体检：首页和 GSC 点得多的几页，3 页一起读。url 给了就只查那一页 */
export async function siteCheck(domain, { url = null, fresh = false, fetchImpl = fetch } = {}) {
  const reg = registrySite(domain);
  if (!reg) throw bad(`站点档案里没有 ${domain}`, 404);
  if (url) {
    const s = siteOfUrl(url);
    if (!s || s.domain !== reg.domain) throw bad(`只能查 ${reg.domain} 的页面`);
  }
  const list = url ? [{ url, why: '手动查的' }] : await pagesToCheck(reg.domain);
  const pages = [];
  for (let i = 0; i < list.length; i += 3) {
    pages.push(...(await Promise.all(list.slice(i, i + 3).map(async (p) => ({ ...(await checkPage(p.url, { fresh, fetchImpl })), why: p.why })))));
  }
  return { domain: reg.domain, pages, checked_at: new Date().toISOString() };
}

