// 站点审查：把“一个站该有的样子”写成一张清单，每个站逐项核对，看得到的自动打勾，看不到的人来勾。
// 思路借自上站清单（分阶段、能自动核对的不让人勾、每项写清为什么和怎么做、AI 也能读），清单和代码是自己写的。
//
// - 清单 = 内置检查项（本文件 CHECKS）+ 你加的检查项（data/audit.json 的 items，C-0001 起）。
//   你加的可以是“人看”，也可以让它自动查：某个网址能打开、页面里有 / 没有某句话、代码里有某个文件
// - 结果存 data/state/audit/<域名>.json；状态变了记一行 history.jsonl（新冒出来的、修好了的）
// - 没过的一项一键建任务卡（完成标准就是这一项复查过了），复查过了自动关卡；
//   同一项好几个站都没过，一键建成主线上的一件要事，每个站一张卡挂上去
// - 记录里写“检查项候选：……”、主线上的准则，会出现在清单的建议区，点采纳才进清单
//
// 只 GET 档案里的站，不登录、不提交、不改线上和档案。
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
import { DATA, dirs, localDate, localIso } from './config.mjs';
import { registrySites, registrySite } from './registry.mjs';
import { inspectPage } from './pagecheck.mjs';
import { writeAtomic } from './store.mjs';
import { createTask, finishTask, readTask, withFileLock, inQuotes } from './tasks.mjs';
import { createGoal, linkTasks, readFocus, AREAS } from './focus.mjs';
import { domainProjects, projectNames } from './projects.mjs';
import { pickLessons, lessonLine, listLessons } from './lessons.mjs';
import { gscSite, gscTable } from './gsc.mjs';
import { bingOverview } from './bing.mjs';
import { listTrafficSites, trafficStats } from './traffic.mjs';
import { listSites, optionalStats } from './sites.mjs';
import { mailList } from './mail.mjs';
import { listBacklinks, listFree } from './backlinks.mjs';
import { isAiSource } from './flow.mjs';

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const AI_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot';
const TIMEOUT = 15_000;
const MAX = 2 * 1024 * 1024;

export const PHASES = [
  { key: 'base', title: '底子', note: '档案登记全，后面的数据才对得上' },
  { key: 'live', title: '能打开', note: '用户和爬虫都只认一个能打开的主域名' },
  { key: 'pages', title: '页面', note: '首页、法务页、价格页，用户和支付平台都会看' },
  { key: 'index', title: '收录', note: 'Google、Bing、AI 搜索能找到、能读' },
  { key: 'data', title: '数据', note: '接上统计，后面才看得到效果' },
  { key: 'grow', title: '增长', note: '外链、AI 推荐，这些要持续做' },
  { key: 'ops', title: '运营', note: '上线以后要一直看着的' },
];
const PHASE_KEYS = PHASES.map((p) => p.key);

export const STATUSES = ['pass', 'fail', 'warn', 'wait', 'manual', 'blocked', 'skip', 'error'];
export const STATUS_CN = { pass: '过了', fail: '没过', warn: '要看看', wait: '在等', manual: '要人看', blocked: '等前一项', skip: '不适用', error: '查不了' };
const BAD = new Set(['fail', 'warn']);
const RANK = { fail: 0, manual: 1, warn: 2, wait: 3, error: 4, blocked: 5, pass: 6, skip: 7 };
const WHO = ['agent', 'human', 'either'];

// ---------- 抓网页 ----------

async function readCapped(res, max = MAX) {
  if (!res.body?.getReader) return String(await res.text()).slice(0, max);
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.length;
    if (n >= max) {
      reader.cancel().catch(() => {});
      break;
    }
  }
  return Buffer.concat(chunks).toString('utf8').slice(0, max);
}

const NET_CN = { ENOTFOUND: '域名解析不到', EAI_AGAIN: '域名解析不到', ECONNREFUSED: '连不上', ECONNRESET: '连接被断开', CERT_HAS_EXPIRED: 'HTTPS 证书过期了', ERR_TLS_CERT_ALTNAME_INVALID: 'HTTPS 证书和域名对不上', DEPTH_ZERO_SELF_SIGNED_CERT: 'HTTPS 证书是自签的' };
const netError = (e) => (e?.name === 'AbortError' ? '超时（15 秒）' : NET_CN[e?.cause?.code] || NET_CN[e?.code] || e?.cause?.code || e?.message || '打不开');

/** 一次审查里同一个地址只抓一次。跟着跳转走（最多 6 跳），每一跳都记下 */
function makeFetcher(fetchImpl) {
  const memo = new Map();
  const once = async (url, ua) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT);
    try {
      const res = await fetchImpl(url, {
        redirect: 'manual',
        signal: ctl.signal,
        headers: { 'user-agent': ua, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5', 'accept-language': 'en-US,en;q=0.9' },
      });
      const redirect = res.status >= 300 && res.status < 400;
      return {
        status: res.status,
        location: res.headers.get('location'),
        type: res.headers.get('content-type') || '',
        robots: res.headers.get('x-robots-tag') || '',
        text: redirect ? '' : await readCapped(res),
      };
    } finally {
      clearTimeout(timer);
    }
  };
  return (url, { ua = UA, follow = true } = {}) => {
    const key = `${ua === UA ? '' : 'ai|'}${follow ? '' : 'nf|'}${url}`;
    if (!memo.has(key)) {
      memo.set(key, (async () => {
        const chain = [];
        let u = url;
        for (let i = 0; i < 7; i++) {
          let r;
          try {
            r = await once(u, ua);
          } catch (e) {
            return { url: u, chain, error: netError(e) };
          }
          chain.push({ url: u, status: r.status });
          if (follow && r.status >= 300 && r.status < 400 && r.location) {
            try {
              u = new URL(r.location, u).href;
            } catch {
              return { url: u, chain, error: `跳转地址不对：${r.location}` };
            }
            continue;
          }
          return { ...r, url: u, chain };
        }
        return { url: u, chain, error: '跳转太多次' };
      })());
    }
    return memo.get(key);
  };
}

// ---------- 读 HTML 的小工具 ----------

const hostOf = (u) => {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return '';
  }
};
const bareHost = (h) => String(h || '').toLowerCase().replace(/^www\./, '');
const attrOf = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? '') : null;
};
function decode(s) {
  return String(s)
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Math.min(parseInt(n, 16), 0x10ffff)))
    .replace(/&amp;/g, '&');
}
const plain = (html) => decode(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** 人看得到的正文：去掉脚本、样式；main=true 时再去掉页头、页脚、导航（法务页只看正文） */
export function visibleText(html, { main = false } = {}) {
  let s = String(html || '').replace(/<(script|style|noscript|template|svg|iframe)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
  const body = s.match(/<body\b[^>]*>([\s\S]*)<\/body>/i);
  if (body) s = body[1];
  if (main) s = s.replace(/<(header|footer|nav)\b[\s\S]*?<\/\1>/gi, ' ');
  return plain(s);
}

/** 页面里的链接：[{ href（绝对地址）, text }] */
export function linksOf(html, base) {
  const out = [];
  for (const m of String(html || '').matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attrOf(` ${m[1]}`, 'href');
    if (!href || /^(#|javascript:|mailto:|tel:)/i.test(href)) continue;
    try {
      out.push({ href: new URL(href, base).href, text: plain(m[2]).slice(0, 80) });
    } catch {}
  }
  return out;
}

// Cloudflare 的邮箱混淆（data-cfemail）解出来
function cfEmails(html) {
  const out = [];
  for (const m of String(html || '').matchAll(/data-cfemail\s*=\s*["']?([0-9a-f]{4,})/gi)) {
    const hex = m[1];
    const k = parseInt(hex.slice(0, 2), 16);
    let s = '';
    for (let i = 2; i < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ k);
    out.push(s);
  }
  return out;
}
const EMAIL_SKIP = /(\.(png|jpe?g|gif|webp|svg|avif|css|js)$)|(@(email\.com|sentry\.io|[\w.-]*sentry[\w.-]*|w3\.org|schema\.org|2x|3x)$)/i;
/** 模板没改的占位邮箱 */
export const PLACEHOLDER_MAIL = /@(your-?domain|your-?site|yourcompany|domain|example)\.[a-z]+$/i;
/**
 * 页面里写着的邮箱（去重、小写）。输入框的提示字不算：placeholder="you@example.com"，
 * 和多语言文案里 "email_placeholder":"you@example.com" 这种（Next.js 页面里常是转义过的 \"…\"）
 */
export function emailsOf(html) {
  const src = String(html || '')
    .replace(/\splaceholder\s*=\s*(?:"[^"]*"|'[^']*')/gi, ' ')
    .replace(/\\?["']?[\w-]*placeholder\\?["']?\s*:\s*\\?["'][^"'\\]*\\?["']/gi, ' ');
  const raw = [...decode(src).matchAll(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi)].map((m) => m[0]);
  return [...new Set([...raw, ...cfEmails(src)].map((e) => e.toLowerCase().replace(/^u003e/, '')).filter((e) => !EMAIL_SKIP.test(e) && e.length < 100))];
}
const PERSONAL_MAIL = /@(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|qq|163|126|foxmail|proton|protonmail|yandex)\./i;

/**
 * robots.txt 拆成几组：[{ agents: ['*'], rules: [{ allow, path }] }]，另给 sitemaps。
 * 判断某个爬虫能不能抓某个路径：先找点名它的那组，没有就用 * 那组；规则按最长匹配，一样长时 Allow 赢
 */
export function parseRobots(text) {
  const groups = [];
  const sitemaps = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const k = m[1].toLowerCase();
    const v = m[2].trim();
    if (k === 'user-agent') {
      if (!cur || !lastWasAgent) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(v.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (k === 'sitemap') sitemaps.push(v);
    else if ((k === 'allow' || k === 'disallow') && cur) cur.rules.push({ allow: k === 'allow', path: v });
  }
  return { groups, sitemaps };
}
export function robotsBlocks(parsed, agent, p = '/') {
  const a = agent.toLowerCase();
  const group = parsed.groups.find((g) => g.agents.some((x) => x !== '*' && a.includes(x))) || parsed.groups.find((g) => g.agents.includes('*'));
  if (!group) return false;
  let best = null;
  for (const r of group.rules) {
    if (!r.path) continue; // “Disallow:”空着是全放行
    const re = new RegExp(`^${r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')}`);
    if (!re.test(p)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return Boolean(best && !best.allow);
}

const AI_BOTS = ['OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'Perplexity-User', 'Claude-SearchBot', 'Claude-User'];
const CHALLENGE = /cf-chl-|challenge-platform|just a moment\.\.\.|attention required! \| cloudflare|vercel security checkpoint|_vercel\/challenge|captcha-delivery/i;
const PLACEHOLDER = /your company name|\[(company|your)[^\]]{0,30}\]|lorem ipsum|\{\{\s*[a-z_]+\s*\}\}|your_domain|yourdomain\.com|example\.com/i;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fmtN = (n) => Number(n || 0).toLocaleString('en-US');
const cut = (s, n) => (String(s).length > n ? `${String(s).slice(0, n)}…` : String(s));

// ---------- 内置检查项 ----------
// run(ctx) 返回 { status, detail, evidence? }。after：前一项没过时这一项先不查（显示“等前一项”）。
// applies(ctx) 返回 true，或者一句为什么不适用。q 是挑相关经验用的主题词

const home = (ctx) => ctx.get(`https://${ctx.domain}/`);
async function pageOf(ctx, p) {
  const r = await ctx.get(`https://${ctx.mainHost}${p}`);
  return r.error || r.status !== 200 ? null : r;
}

async function legalPages(ctx) {
  if (ctx.memo.legal) return ctx.memo.legal;
  ctx.memo.legal = (async () => {
    const h = await home(ctx);
    const links = linksOf(h.text, h.url).filter((l) => bareHost(hostOf(l.href)) === bareHost(ctx.mainHost));
    const find = async (re, fallbacks) => {
      const hit = links.find((l) => re.test(new URL(l.href).pathname) || re.test(l.text));
      const tries = [...(hit ? [new URL(hit.href).pathname] : []), ...fallbacks];
      for (const p of [...new Set(tries)]) {
        const r = await pageOf(ctx, p);
        if (r && /html/i.test(r.type)) return r;
      }
      return null;
    };
    const [privacy, terms] = await Promise.all([
      find(/privacy|隐私/i, ['/privacy-policy', '/privacy']),
      find(/terms|\btos\b|条款|服务协议/i, ['/terms-of-service', '/terms', '/tos']),
    ]);
    return { privacy, terms, links };
  })();
  return ctx.memo.legal;
}

async function robotsOf(ctx) {
  if (ctx.memo.robots) return ctx.memo.robots;
  ctx.memo.robots = (async () => {
    const r = await ctx.get(`https://${ctx.mainHost}/robots.txt`);
    const ok = !r.error && r.status === 200 && !/html/i.test(r.type);
    return { r, ok, parsed: parseRobots(ok ? r.text : '') };
  })();
  return ctx.memo.robots;
}

/** 几个站一起审查时，Bing 总览、Plausible 站点名单这些只读一次 */
const once = (store, key, fn) => (store[key] ??= Promise.resolve().then(fn));

/**
 * 查 MX：确实没有（ENODATA / ENOTFOUND）是 []；DNS 没回（几个站一起查时常见）重试两次，还不行是 null（查不了，不算没过）
 */
const NO_RECORD = new Set(['ENODATA', 'ENOTFOUND', 'NXDOMAIN']);
function mxOf(ctx, domain) {
  return once(ctx.shared, `mx:${domain}`, async () => {
    for (let i = 0; i < 3; i++) {
      try {
        return (await ctx.sources.mx(domain)) || [];
      } catch (e) {
        if (NO_RECORD.has(e?.code)) return [];
        await new Promise((r) => setTimeout(r, 400 * (i + 1)));
      }
    }
    return null;
  });
}

export const CHECKS = [
  {
    key: 'registry', phase: 'base', title: '档案登记全', fix: '把站点档案补全', who: 'either', q: '站点档案',
    why: '代码目录、仓库、模板登记了，agent 接活才找得到代码，经验卡才挑得出“同类站”',
    how: '在“接数据”页的站点里给这个站填上代码文件夹（dir，绝对路径）和模板（template）；repo（GitHub 的 owner/name）页面上没有，在站点档案文件里这个站那条手写。`jot sites` 会给建议。要 agent 改档案先跟用户说',
    run: async (ctx) => {
      const r = ctx.reg;
      const miss = [];
      if (!r.dir) miss.push('代码目录（dir）');
      else if (!fs.existsSync(r.dir)) return { status: 'fail', detail: `档案里的代码目录不存在：${r.dir}` };
      if (!r.repo) miss.push('仓库（repo）');
      if (!r.template) miss.push('模板（template）');
      if (!r.dir) return { status: 'fail', detail: `档案缺${miss.join('、')}` };
      return miss.length ? { status: 'warn', detail: `档案缺${miss.join('、')}` } : { status: 'pass', detail: `${r.dir} · ${r.repo} · ${r.template}` };
    },
  },
  {
    key: 'home', phase: 'live', title: '首页能打开', fix: '让首页能正常打开', who: 'agent', q: '部署 首页',
    why: '首页打不开，后面所有检查都没意义',
    how: '用浏览器打开 https://<域名>/ 看报错；Vercel 看最近一次部署有没有失败、域名有没有绑上',
    run: async (ctx) => {
      const r = await home(ctx);
      if (r.error) return { status: 'fail', detail: `https://${ctx.domain}/ 打不开：${r.error}` };
      if (r.status !== 200) return { status: 'fail', detail: `https://${ctx.domain}/ 返回 HTTP ${r.status}` };
      if (!/html/i.test(r.type)) return { status: 'fail', detail: `首页返回的不是网页（${r.type || '没写类型'}）` };
      const h = hostOf(r.url);
      if (bareHost(h) !== ctx.domain) return { status: 'fail', detail: `首页跳到了别的域名：${r.url}` };
      ctx.mainHost = h;
      return { status: 'pass', detail: h === ctx.domain ? 'HTTP 200' : `HTTP 200，主域名是 ${h}` };
    },
  },
  {
    key: 'host', phase: 'live', title: '只有一个主域名', fix: '让 http、www 和旧域名都 301 到主域名', who: 'agent', after: ['home'], q: '域名 跳转 301',
    why: '带不带 www、http 和旧域名要是都能单独打开，Google 会当成几个站，权重分散',
    how: '在 Vercel 的 Domains 里把另一个写法设成 Redirect 到主域名（308/301）；旧域名同样设跳转，不要单独部署',
    run: async (ctx) => {
      const main = ctx.mainHost;
      const other = main.startsWith('www.') ? ctx.domain : `www.${ctx.domain}`;
      const probs = [];
      const notes = [];
      const http = await ctx.get(`http://${ctx.domain}/`);
      if (http.error) notes.push(`http 打不开（${http.error}）`);
      else if (!http.url.startsWith('https://')) probs.push(`http://${ctx.domain}/ 没跳到 https`);
      const w = await ctx.get(`https://${other}/`);
      if (w.error) notes.push(`${other} 没解析（不影响）`);
      else if (hostOf(w.url) !== main) probs.push(`${other} 能单独打开（HTTP ${w.status}），没跳到 ${main}`);
      for (const alias of ctx.reg.aliases) {
        const a = await ctx.get(`https://${alias}/`);
        if (a.error) notes.push(`旧域名 ${alias} 打不开（${a.error}）`);
        else if (bareHost(hostOf(a.url)) !== ctx.domain) probs.push(`旧域名 ${alias} 没跳到 ${main}（落在 ${a.url}）`);
      }
      if (probs.length) return { status: 'fail', detail: [...probs, ...notes].join('；') };
      return { status: 'pass', detail: [`http 和 ${other} 都跳到 ${main}`, ...notes].join('；') };
    },
  },
  {
    key: 'home_seo', phase: 'pages', title: '首页基本 SEO', fix: '补齐首页的标题、描述、H1 这些', who: 'agent', after: ['home'], q: 'SEO 标题 描述 canonical',
    why: '首页是搜索和 AI 读得最多的一页：没标题、没 H1、noindex 会直接收录不了',
    how: '在首页的 metadata 里写标题、描述、canonical、og:image；页面里只放一个 H1；<html> 写 lang。改完跑 `jot page-check <域名>` 看细节',
    run: async (ctx) => {
      const r = await home(ctx);
      const p = inspectPage(r.text, r.url, { robots: r.robots });
      const badOnes = p.issues.filter((i) => i.level === 'bad').map((i) => i.msg);
      const main = p.issues.filter((i) => i.level === 'warn' && /canonical|没有描述|og:image|lang/.test(i.msg)).map((i) => i.msg);
      const minor = p.issues.filter((i) => i.level === 'warn' && !main.includes(i.msg)).map((i) => i.msg);
      const head = `标题 ${p.title_len} 字 · 描述 ${p.description_len} 字 · H1 ${p.h1.length} 个 · 正文 ${p.words} 字`;
      if (badOnes.length) return { status: 'fail', detail: [...badOnes, ...main].join('；') };
      if (main.length) return { status: 'warn', detail: `${main.join('；')}（${head}）` };
      return { status: 'pass', detail: minor.length ? `${head}；小问题：${minor.slice(0, 3).join('；')}` : head };
    },
  },
  {
    key: 'legal', phase: 'pages', title: '隐私政策和服务条款是这个站自己的', fix: '改好隐私政策和服务条款', who: 'agent', after: ['home'], q: '法务 隐私政策 条款 模板',
    why: '同一套模板克隆出来的站，法务页常常还写着别的站的名字和邮箱；支付平台审核、用户投诉时都会看',
    how: '首页页脚要有隐私政策和服务条款的链接；正文里的站名、域名、邮箱、公司名换成这个站的，删掉模板占位字',
    run: async (ctx) => {
      const { privacy, terms } = await legalPages(ctx);
      const miss = [!privacy && '隐私政策', !terms && '服务条款'].filter(Boolean);
      const own = new Set([ctx.domain, ...ctx.reg.aliases]);
      const others = registrySites().flatMap((s) => [s.domain, ...s.aliases]).filter((d) => !own.has(d));
      const probs = [];
      for (const [name, pg] of [['隐私政策', privacy], ['服务条款', terms]]) {
        if (!pg) continue;
        const t = visibleText(pg.text, { main: true }).toLowerCase();
        const hits = others.filter((d) => new RegExp(`(^|[^a-z0-9-])${esc(d)}($|[^a-z0-9-])`).test(t));
        if (hits.length) probs.push(`${name}里写着别的站：${hits.slice(0, 3).join('、')}（${pg.url}）`);
        const ph = t.match(PLACEHOLDER);
        if (ph) probs.push(`${name}里有模板占位字“${ph[0]}”`);
      }
      if (miss.length) return { status: 'fail', detail: [`没找到${miss.join('和')}（首页链接和常见地址都试过）`, ...probs].join('；') };
      if (probs.length) return { status: 'fail', detail: probs.join('；') };
      return { status: 'pass', detail: `${new URL(privacy.url).pathname} · ${new URL(terms.url).pathname}` };
    },
  },
  {
    key: 'contact_email', phase: 'pages', title: '联系邮箱能收信', fix: '把联系邮箱改对、配好收信', who: 'either', after: ['home'], q: '邮箱 MX 客服',
    why: '页面上写了邮箱、域名却没配收信，用户来信全部退回，也没人发现；写成别的站的邮箱更糟',
    how: '首页或条款页写上这个站的联系邮箱；邮箱域名要有 MX 记录（接 Zoho / 飞书等邮箱），再接进 jr-agent 的客服邮件',
    run: async (ctx) => {
      const h = await home(ctx);
      const { privacy, terms } = await legalPages(ctx);
      const emails = [...new Set([h, privacy, terms].filter(Boolean).flatMap((p) => emailsOf(p.text)))];
      if (!emails.length) return { status: 'warn', detail: '首页和法务页里没找到联系邮箱' };
      const own = new Set([ctx.domain, ...ctx.reg.aliases]);
      const others = new Set(registrySites().flatMap((s) => [s.domain, ...s.aliases]).filter((d) => !own.has(d)));
      const probs = [];
      const okList = [];
      const unsure = [];
      for (const e of emails.slice(0, 6)) {
        const d = e.split('@')[1];
        if (PLACEHOLDER_MAIL.test(e)) {
          probs.push(`${e} 是模板里的占位邮箱，没改成这个站的`);
          continue;
        }
        if (others.has(bareHost(d))) {
          probs.push(`${e} 是别的站的邮箱`);
          continue;
        }
        if (own.has(bareHost(d)) || bareHost(d).endsWith(`.${ctx.domain}`)) {
          const mx = await mxOf(ctx, d);
          if (mx === null) unsure.push(`${e} 的 MX 这次没查到（DNS 没回），下次再看`);
          else if (!mx.length) probs.push(`${e} 的域名没有 MX 记录，发来的信收不到`);
          else okList.push(`${e}（MX 有 ${mx.length} 条）`);
          continue;
        }
        okList.push(PERSONAL_MAIL.test(e) ? `${e}（个人邮箱）` : e);
      }
      if (probs.length) return { status: 'fail', detail: [...probs, ...unsure, ...okList].join('；') };
      if (unsure.length) return { status: 'error', detail: [...unsure, ...okList].join('；') };
      return { status: 'pass', detail: okList.join('；') };
    },
  },
  {
    key: 'pricing', phase: 'pages', title: '价格页和退款说明', fix: '加上价格页和退款说明', who: 'agent', after: ['home'], q: '价格 退款 支付',
    why: '收款的站，支付平台审核、用户付钱前都要看价格和退款规则；没有退款说明容易被拒付',
    how: '首页导航放价格页链接；价格页或服务条款里写清退款规则（可以单独一页 /refund-policy）',
    applies: (ctx) => (Array.isArray(ctx.reg.payment) && !ctx.reg.payment.length ? '档案写着不收款' : true),
    run: async (ctx) => {
      const { links, terms } = await legalPages(ctx);
      const hit = links.find((l) => /pricing|plans|\/price|定价|价格/i.test(new URL(l.href).pathname) || /^(pricing|plans|price|定价|价格)$/i.test(l.text));
      let page = null;
      for (const p of [...new Set([...(hit ? [new URL(hit.href).pathname] : []), '/pricing', '/plans'])]) {
        page = await pageOf(ctx, p);
        if (page) break;
      }
      const unknown = !ctx.reg.payment;
      if (!page) return { status: unknown ? 'warn' : 'fail', detail: `没找到价格页${unknown ? '（档案没写收不收款；不收款就在档案写 payment: "none"）' : ''}` };
      const refundLink = links.some((l) => /refund|退款/i.test(l.href) || /refund|退款/i.test(l.text)) || linksOf(page.text, page.url).some((l) => /refund|退款/i.test(l.href));
      const refundText = /refund|退款/i.test(visibleText(page.text)) || (terms && /refund|退款/i.test(visibleText(terms.text)));
      if (!refundLink && !refundText) return { status: 'warn', detail: `价格页 ${new URL(page.url).pathname} 有了，没找到退款说明` };
      return { status: 'pass', detail: `价格页 ${new URL(page.url).pathname}，${refundLink ? '有退款页链接' : '页面里写了退款'}` };
    },
  },
  {
    key: 'robots', phase: 'index', title: 'robots.txt 没挡住收录', fix: '改好 robots.txt', who: 'agent', after: ['home'], q: 'robots sitemap',
    why: '一行 Disallow: / 就能让整站不被收录；Sitemap 那行写错域名，搜索引擎会去抓别的站',
    how: 'robots.txt 里不要对 * 写 Disallow: /；最后写一行 Sitemap: https://<主域名>/sitemap.xml',
    run: async (ctx) => {
      const { r, ok, parsed } = await robotsOf(ctx);
      if (r.error) return { status: 'fail', detail: `robots.txt 打不开：${r.error}` };
      if (!ok) return { status: 'warn', detail: r.status === 200 ? 'robots.txt 返回的是网页，不是文本' : `没有 robots.txt（HTTP ${r.status}）` };
      if (robotsBlocks(parsed, 'Googlebot', '/')) return { status: 'fail', detail: 'robots.txt 挡住了首页（Disallow: /），Google 不收' };
      const probs = [];
      if (!parsed.sitemaps.length) probs.push('没写 Sitemap 那一行');
      for (const s of parsed.sitemaps) if (bareHost(hostOf(s)) !== ctx.domain) probs.push(`Sitemap 指到别的域名：${s}`);
      if (probs.some((p) => p.includes('别的域名'))) return { status: 'fail', detail: probs.join('；') };
      if (probs.length) return { status: 'warn', detail: probs.join('；') };
      return { status: 'pass', detail: `Sitemap：${parsed.sitemaps.join('、')}` };
    },
  },
  {
    key: 'sitemap', phase: 'index', title: 'sitemap 能读、网址都对', fix: '修好 sitemap', who: 'agent', after: ['home'], q: 'sitemap 收录',
    why: 'sitemap 是告诉搜索引擎“有哪些页”的主要途径：读不了、写着别的域名、列着打不开的页，都会拖慢收录',
    how: 'sitemap 里只列能打开（HTTP 200、不跳转）的、这个主域名下的网址；多语言只列有完整内容的版本',
    run: async (ctx) => {
      const { parsed } = await robotsOf(ctx);
      const url = parsed.sitemaps.find((s) => hostOf(s) === ctx.mainHost) || `https://${ctx.mainHost}/sitemap.xml`;
      let r = await ctx.get(url);
      if (r.error || r.status !== 200) return { status: 'fail', detail: `${url} ${r.error || `返回 HTTP ${r.status}`}` };
      const locs = (t) => [...String(t).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decode(m[1]));
      let list = locs(r.text);
      let note = '';
      if (/<sitemapindex/i.test(r.text)) {
        const kids = list;
        if (!kids.length) return { status: 'fail', detail: 'sitemap 索引里没有子 sitemap' };
        const wrong = kids.filter((k) => bareHost(hostOf(k)) !== ctx.domain);
        if (wrong.length) return { status: 'fail', detail: `sitemap 索引指到别的域名：${wrong.slice(0, 2).join('、')}` };
        r = await ctx.get(kids[0]);
        if (r.error || r.status !== 200) return { status: 'fail', detail: `子 sitemap ${kids[0]} ${r.error || `返回 HTTP ${r.status}`}` };
        list = locs(r.text);
        note = `（索引里 ${kids.length} 个子 sitemap，看了第一个）`;
      } else if (!/<urlset/i.test(r.text)) return { status: 'fail', detail: `${url} 不是 sitemap（没有 <urlset>）` };
      if (!list.length) return { status: 'fail', detail: `${url} 里一个网址都没有` };
      const foreign = list.filter((u) => bareHost(hostOf(u)) !== ctx.domain);
      if (foreign.length) return { status: 'fail', detail: `${foreign.length} 个网址不是这个站的，比如 ${foreign[0]}` };
      const otherVariant = list.filter((u) => hostOf(u) !== ctx.mainHost);
      const sample = [...new Set([list[0], list[Math.floor(list.length / 2)], list.at(-1)])];
      const probs = [];
      for (const u of sample) {
        const s = await ctx.get(u, { follow: false });
        if (s.error) probs.push(`${u} 打不开（${s.error}）`);
        else if (s.status >= 300 && s.status < 400) probs.push(`${u} 会跳转（${s.status}），sitemap 里要写最终网址`);
        else if (s.status !== 200) probs.push(`${u} 返回 HTTP ${s.status}`);
      }
      if (otherVariant.length) probs.unshift(`${otherVariant.length} 个网址写的是 ${hostOf(otherVariant[0])}，主域名是 ${ctx.mainHost}`);
      if (probs.length) return { status: 'warn', detail: `${list.length} 个网址${note}；${probs.join('；')}` };
      return { status: 'pass', detail: `${list.length} 个网址${note}，抽查 ${sample.length} 个都能打开` };
    },
  },
  {
    key: 'ai_bots', phase: 'index', title: 'AI 搜索能来读', fix: '放开 AI 搜索爬虫', who: 'agent', after: ['home'], q: 'GEO AI 爬虫 ChatGPT robots',
    why: '用户在 ChatGPT、Perplexity、Claude 里问到相关问题时，它们要现场打开页面才会引用和推荐；被 robots 或防火墙挡住就没有 AI 推荐流量',
    how: 'robots.txt 不要挡 OAI-SearchBot、ChatGPT-User、PerplexityBot、Claude-SearchBot 这些；Vercel / Cloudflare 的防机器人设置不要拦它们',
    run: async (ctx) => {
      const { ok, parsed } = await robotsOf(ctx);
      const blocked = ok ? AI_BOTS.filter((b) => robotsBlocks(parsed, b, '/')) : [];
      const live = await ctx.get(`https://${ctx.mainHost}/`, { ua: AI_UA });
      const probs = [];
      if (blocked.length) probs.push(`robots.txt 挡住了 ${blocked.join('、')}`);
      if (live.error) probs.push(`用 ChatGPT-User 打开首页失败：${live.error}`);
      else if ([401, 403, 429, 503].includes(live.status)) probs.push(`用 ChatGPT-User 打开首页得到 HTTP ${live.status}`);
      else if (CHALLENGE.test(live.text.slice(0, 20000))) probs.push('用 ChatGPT-User 打开首页看到的是人机验证页');
      if (probs.length) return { status: 'fail', detail: probs.join('；') };
      return { status: 'pass', detail: `robots 没挡这 ${AI_BOTS.length} 个 AI 爬虫，ChatGPT-User 打开首页 HTTP ${live.status}` };
    },
  },
  {
    key: 'gsc', phase: 'index', title: 'Google 搜索控制台接上了', fix: '接上 Google 搜索控制台', who: 'human', q: 'GSC 搜索控制台',
    why: '不接 GSC 就不知道收录了多少、哪些词来流量；jr-agent 的搜索数据、页面体检都靠它',
    how: '在 GSC 加“网域”资源并验证；设置 → 用户和权限，把只读服务账号加成“受限”用户；在档案写 gsc（如 sc-domain:<域名>）。第二天归档里就有数',
    run: async (ctx) => {
      if (!ctx.reg.gsc) return { status: 'fail', detail: '档案里没写 GSC 资源（gsc 字段），多半还没加进 GSC' };
      if (ctx.reg.gscAccess === 'siteUnverifiedUser') return { status: 'fail', detail: '服务账号在 GSC 里是“未验证”：资源还没验证，或者验证掉了' };
      let s;
      try {
        s = await ctx.sources.gsc(ctx.domain);
      } catch (e) {
        return { status: 'fail', detail: e.message };
      }
      if (!s?.available) return { status: 'error', detail: `GSC 归档读不到${s?.reason ? `：${s.reason}` : ''}` };
      if (!s.now?.impressions) return { status: 'warn', detail: `28 天展示是 0（归档从 ${s.first_date || '?'} 开始）` };
      return { status: 'pass', detail: `28 天展示 ${fmtN(s.now.impressions)}、点击 ${fmtN(s.now.clicks)}` };
    },
  },
  {
    key: 'bing', phase: 'index', title: 'Bing 接上了', fix: '把站加进 Bing Webmaster', who: 'human', q: 'Bing 导入',
    why: 'Bing 的索引也喂给 ChatGPT 搜索和 Copilot；不接上就少一条收录和 AI 推荐的路',
    how: 'Bing Webmaster → 从 GSC 导入网站：只勾这一个站（预选的其他站全部取消）。接上后归档要等一两天才有数',
    run: async (ctx) => {
      const o = await once(ctx.shared, 'bing', () => ctx.sources.bing());
      if (!o?.available) return { status: 'error', detail: `Bing 归档读不到${o?.reason ? `：${o.reason}` : ''}` };
      const s = o.sites.find((x) => x.site === ctx.domain);
      if (s) return { status: 'pass', detail: `30 天展示 ${fmtN(s.now?.impressions)}、点击 ${fmtN(s.now?.clicks)}` };
      const m = o.missing.find((x) => x.site === ctx.domain);
      if (m?.waiting) return { status: 'wait', detail: 'Bing 已经接上，在等第一批数' };
      return { status: 'fail', detail: 'Bing 归档里没有这个站' };
    },
  },
  {
    key: 'indexnow', phase: 'index', title: 'IndexNow 能推送', fix: '配好 IndexNow', who: 'agent', after: ['registry', 'home'], q: 'IndexNow',
    why: '发了新页、改了旧页后推一下，Bing、Yandex 等几小时内就会来抓，不用干等',
    how: '在 public/ 放一个 <key>.txt（文件内容就是 key），package.json 加一个推送脚本（如 indexnow:submit），推送脚本读的 key 要和这个文件一致；上线后跑一次',
    run: async (ctx) => {
      const pub = path.join(ctx.reg.dir, 'public');
      let key = null;
      try {
        for (const f of fs.readdirSync(pub)) {
          const m = f.match(/^([a-zA-Z0-9-]{8,128})\.txt$/);
          if (m && fs.readFileSync(path.join(pub, f), 'utf8').trim() === m[1]) {
            key = m[1];
            break;
          }
        }
      } catch {}
      if (!key) return { status: 'fail', detail: '代码的 public/ 里没有 IndexNow 的 key 文件' };
      let script = null;
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(ctx.reg.dir, 'package.json'), 'utf8'));
        script = Object.entries(pkg.scripts || {}).find(([k, v]) => /indexnow/i.test(`${k} ${v}`))?.[0] || null;
      } catch {}
      const live = await ctx.get(`https://${ctx.mainHost}/${key}.txt`);
      if (live.error || live.status !== 200 || live.text.trim() !== key) return { status: 'fail', detail: `线上 /${key.slice(0, 6)}….txt ${live.error || (live.status !== 200 ? `返回 HTTP ${live.status}` : '内容和 key 对不上')}（代码里有，没上线？）` };
      if (!script) return { status: 'warn', detail: 'key 文件线上能读，package.json 里没找到推送脚本' };
      return { status: 'pass', detail: `key 文件线上能读，推送脚本 ${script}` };
    },
  },
  {
    key: 'plausible', phase: 'data', title: '访客统计接上了', fix: '接上 Plausible 访客统计', who: 'either', after: ['home'], q: 'Plausible 统计',
    why: '不接统计就不知道人从哪来、看了什么；总览和站点全景的访客数都靠它',
    how: '在 Plausible 加这个站；页面里加统计脚本（data-domain 写这个域名）；jr-agent 的“接数据”页接上 Plausible，站点里也要有这个站',
    run: async (ctx) => {
      const h = await home(ctx);
      const doms = [...h.text.matchAll(/data-domain\\?["']?\s*[:=]\s*\\?["']([^"'\\]+)/gi)].flatMap((m) => m[1].split(',').map((x) => x.trim().toLowerCase()));
      const wrong = doms.length && !doms.some((d) => bareHost(d) === ctx.domain) ? doms[0] : null;
      const ga = /googletagmanager\.com\/gtag|gtag\(|G-[A-Z0-9]{6,}/.test(h.text);
      const listed = (await once(ctx.shared, 'traffic', () => ctx.sources.trafficSites())).some((s) => s.domain === ctx.domain);
      if (wrong) return { status: 'fail', detail: `统计脚本的 data-domain 写的是 ${wrong}，数会记到别的站上` };
      if (!listed) return { status: ga || ctx.reg.plausible === false ? 'warn' : 'fail', detail: `Plausible 里没有这个站${ga ? '（页面里只有 GA4）' : ''}${doms.length ? '，页面里有统计脚本' : ''}` };
      let visitors = null;
      try {
        const o = await ctx.sources.traffic(ctx.domain);
        visitors = (o.rows || []).reduce((a, r) => a + (Number(r.visitors) || 0), 0);
      } catch (e) {
        return { status: 'error', detail: `Plausible 读不到：${e.message}` };
      }
      if (!visitors) return { status: 'warn', detail: `Plausible 里有这个站，7 天访客是 0${doms.length ? '' : '，页面源码里也没看到统计脚本'}` };
      return { status: 'pass', detail: `7 天访客 ${fmtN(visitors)}${doms.length ? '' : '（脚本是浏览器里才加载的）'}` };
    },
  },
  {
    key: 'biz', phase: 'data', title: '业务数据接上了', fix: '把业务库接进 jr-agent', who: 'either', q: '业务数据 统计脚本',
    why: '注册、生成、付费这些数，总览和站点全景都靠它；不接就只能看访客，看不到钱',
    how: '在档案写 stats（业务数据脚本里的站名），把这个站的库（只读账号）加进业务数据的取数脚本（见 docs/manual.md 的“网站数据”）',
    applies: (ctx) => (Array.isArray(ctx.reg.payment) && !ctx.reg.payment.length && !ctx.reg.stats ? '档案写着不收款，也没写业务库' : true),
    run: async (ctx) => {
      if (!ctx.reg.stats) return { status: 'warn', detail: '档案没写业务库（stats），总览里看不到注册和付费' };
      const list = await once(ctx.shared, 'stats', () => ctx.sources.statsSites());
      if (!list.includes(ctx.reg.stats)) return { status: 'fail', detail: `业务数据脚本里没配 ${ctx.reg.stats}` };
      return { status: 'pass', detail: `业务库 ${ctx.reg.stats}` };
    },
  },
  {
    key: 'sources', phase: 'data', title: '记下注册来源', fix: '在库里装注册来源', who: 'agent', after: ['biz'], q: '注册来源 归因',
    why: '记下用户从哪个渠道、哪个落地页来注册，才知道哪条路值得加码',
    how: '照 docs/supabase-jr-sources-shipany.sql 在库里建表和函数，代码里在用户注册好之后写一行记录',
    run: async (ctx) => {
      if (!ctx.reg.stats) return { status: 'blocked', detail: '先在档案写业务库（stats）' };
      const s = await ctx.sources.stats({ site: ctx.reg.stats, metric: 'sources', days: 7 });
      if (!s.error) return { status: 'pass', detail: '注册来源在记' };
      if (!s.missing) return { status: 'error', detail: cut(s.error, 160) };
      return { status: 'warn', detail: '库里还没装注册来源' };
    },
  },
  {
    key: 'ai_seen', phase: 'grow', title: 'AI 在看、在推荐', fix: '让 AI 开始引用和推荐这个站', who: 'either', after: ['ai_bots'], q: 'GEO ChatGPT 推荐',
    why: '这是结果指标：有没有人从 ChatGPT、Perplexity 这些 AI 那里点过来',
    how: '先把“AI 搜索能来读”做好；再做 GEO：页面开头一两句直接回答这是什么、多少钱、适合谁，加对比页和 FAQ，品牌名写法统一',
    run: async (ctx) => {
      const listed = (await once(ctx.shared, 'traffic', () => ctx.sources.trafficSites())).some((s) => s.domain === ctx.domain);
      if (!listed) return { status: 'blocked', detail: '没接 Plausible，看不到从 AI 来的访客' };
      let refs;
      try {
        const o = await ctx.sources.trafficSources(ctx.domain);
        refs = (o.rows || []).filter((r) => isAiSource(r.name)).reduce((a, r) => a + (Number(r.visitors) || 0), 0);
      } catch (e) {
        return { status: 'error', detail: `Plausible 读不到：${cut(e.message, 140)}` };
      }
      if (!refs) return { status: 'warn', detail: '30 天里没有从 AI 来的访客' };
      return { status: 'pass', detail: `30 天里，从 AI 来的访客 ${fmtN(refs)} 人` };
    },
  },
  {
    key: 'geo', phase: 'grow', title: '页面写给 AI 看过一遍', fix: '按 GEO 的要求过一遍主要页面', who: 'either', manual: true, recheck: 90, q: 'GEO',
    why: 'AI 引用的是能直接回答问题、信息可信的页面；写得含糊、宣传的功能站上根本没有，AI 核对后就不推荐',
    how: '首页和主要落地页：开头一两句写清这是什么、多少钱、适合谁；有 FAQ 和“和别家比”的段落；宣传的功能站上真的能用；品牌名、模型名写法统一。看完勾上，90 天后再看一遍',
  },
  {
    key: 'backlinks', phase: 'grow', title: '做过外链', fix: '给这个站做外链', who: 'human', q: '外链',
    why: '新站没有外链，Google 很难给排名；外链库里记着买过的和能免费发的',
    how: '外链页按这个站筛：买过的看收录了没有；免费总表里挑高分的平台发。在别处做过就直接勾上',
    run: async (ctx) => {
      const paid = ctx.sources.backlinks(ctx.domain);
      const free = (await once(ctx.shared, 'free', () => ctx.sources.free())).items.filter((x) => (x.sites || []).includes(ctx.domain));
      const n = paid?.totals?.count || 0;
      if (!n && !free.length) return { status: 'manual', detail: '外链库里没有这个站的外链；在别处做过就勾上' };
      return { status: 'pass', detail: [n && `买过 ${n} 条（收录 ${paid.totals.indexed || 0}）`, free.length && `免费外链对上 ${free.length} 个平台`].filter(Boolean).join('，') };
    },
  },
  {
    key: 'mail', phase: 'ops', title: '用户来信有人看', fix: '把这个站的邮箱接进客服邮件', who: 'either', q: '客服 邮件',
    why: '退款、故障、删号的来信没人回，会变成拒付和差评',
    how: '把这个站的联系邮箱接进 jr-agent 的客服邮件（飞书或 Zoho 归档）；待回的信别攒着',
    run: async (ctx) => {
      const m = await once(ctx.shared, 'mail', () => ctx.sources.mail());
      if (!m?.available) return { status: 'error', detail: `客服邮件归档读不到${m?.reason ? `：${m.reason}` : ''}` };
      const own = new Set([ctx.domain, ...ctx.reg.aliases]);
      const boxes = m.boxes.filter((b) => !b.gone && own.has(bareHost(String(b.site || b.box.split('@')[1] || ''))));
      if (!boxes.length) return { status: 'warn', detail: '这个站的邮箱没接进客服邮件，来信没人看' };
      const pending = boxes.reduce((a, b) => a + (b.pending || 0), 0);
      if (pending >= 5) return { status: 'warn', detail: `${pending} 封待回（${boxes.map((b) => b.box).join('、')}）` };
      return { status: 'pass', detail: `${boxes.map((b) => b.box).join('、')}，待回 ${pending}` };
    },
  },
  {
    key: 'tdh', phase: 'ops', title: '有流量的页面标题没乱改', fix: '核对改过的页面标题', who: 'either', after: ['home'], q: '标题 改版 排名',
    why: '有搜索点击的页面，标题、描述、H1 一大改，排名常常跟着掉，要过几周才回来',
    how: '这里记着首页和 GSC 点击最多的几页的标题、描述、H1，变了就提醒。改是有意的就勾上“知道了”，之后两周留意这几页的点击；不是有意的就改回去',
    run: (ctx) => tdhRun(ctx),
  },
];

// ---------- 有流量的页面：标题、描述、H1 改没改 ----------

const tdhFile = (domain) => path.join(dirs.state, 'audit', 'tdh', `${domain}.json`);
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

async function tdhRun(ctx) {
  let pages = [{ key: ctx.home.url, clicks: null }];
  try {
    const t = await ctx.sources.gscPages(ctx.domain);
    pages = [...pages, ...(t?.rows || []).filter((r) => r.clicks > 0 && hostOf(r.key) === ctx.mainHost)];
  } catch {}
  pages = [...new Map(pages.map((p) => [p.key, p])).values()].slice(0, 7);
  const file = tdhFile(ctx.domain);
  let snap = { pages: {}, changes: [] };
  try {
    snap = { pages: {}, changes: [], ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {}
  const at = localIso(ctx.now);
  const first = !Object.keys(snap.pages).length;
  let seen = 0;
  for (const p of pages) {
    const r = await ctx.get(p.key);
    if (r.error || r.status !== 200 || !/html/i.test(r.type)) continue;
    const x = inspectPage(r.text, r.url);
    const now = { title: norm(x.title), description: norm(x.description), h1: norm(x.h1[0]) };
    const old = snap.pages[p.key];
    seen++;
    if (old) {
      for (const f of ['title', 'description', 'h1']) {
        // 原来是空的（上次没读到或页面本来没写）补上了不算改
        if (old[f] && old[f] !== now[f]) snap.changes.push({ url: p.key, field: f, before: cut(old[f], 200), after: cut(now[f], 200), at, clicks: p.clicks });
      }
    }
    snap.pages[p.key] = { ...now, at, clicks: p.clicks };
  }
  const since = new Date(ctx.now.getTime() - 30 * 86400000).toISOString();
  snap.changes = snap.changes.filter((c) => c.before && new Date(c.at).toISOString() >= since).slice(-40);
  if (!ctx.dry) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeAtomic(file, `${JSON.stringify(snap, null, 1)}\n`);
  }
  const tick = ctx.tick('tdh');
  const open = snap.changes.filter((c) => !tick || tick.at < c.at);
  if (open.length) {
    const FIELD = { title: '标题', description: '描述', h1: 'H1' };
    const list = open.slice(-3).map((c) => `${new URL(c.url).pathname} 的${FIELD[c.field]}改了：“${cut(c.before, 40)}”→“${cut(c.after, 40)}”${c.clicks ? `（28 天 ${c.clicks} 次点击）` : ''}`);
    return { status: 'warn', detail: `${open.length} 处改动没确认：${list.join('；')}`, evidence: open };
  }
  if (!seen) return { status: 'error', detail: '这几页都没读到' };
  return { status: 'pass', detail: first ? `记下了 ${seen} 页的标题、描述、H1，之后改了会提醒` : `${seen} 页没变${tick ? `（${tick.by} ${String(tick.at).slice(0, 10)} 确认过之前的改动）` : ''}` };
}

// ---------- 你加的检查项、勾选、任务链接 ----------

const auditFile = () => path.join(DATA, 'audit.json');
const stateDir = () => path.join(dirs.state, 'audit');
const resultFile = (domain) => path.join(stateDir(), `${domain}.json`);
const historyFile = () => path.join(stateDir(), 'history.jsonl');
const metaFile = () => path.join(stateDir(), 'meta.json');

function readAudit() {
  let d = {};
  try {
    d = JSON.parse(fs.readFileSync(auditFile(), 'utf8'));
  } catch {}
  return { items: [], ticks: {}, off: {}, links: {}, dismissed: [], ...d };
}
function mutateAudit(fn) {
  fs.mkdirSync(DATA, { recursive: true });
  return withFileLock(auditFile(), '审查清单', () => {
    const d = readAudit();
    const out = fn(d);
    writeAtomic(auditFile(), `${JSON.stringify(d, null, 1)}\n`);
    return out;
  });
}

const CHECK_TYPES = ['manual', 'page', 'contains', 'absent', 'file'];
const one = (v, n) => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, n) : null);
function cleanCheck(c) {
  const type = CHECK_TYPES.includes(c?.type) ? c.type : 'manual';
  if (type === 'manual') return { type };
  if (type === 'file') {
    const file = one(c.file, 200);
    if (!file || path.isAbsolute(file) || file.split(/[\\/]/).includes('..')) throw bad('文件要写代码目录里的相对路径，比如 public/llms.txt');
    return { type, file };
  }
  const p = one(c.path, 200) || '/';
  if (!p.startsWith('/')) throw bad('网址路径要以 / 开头，比如 /pricing');
  if (type === 'page') return { type, path: p };
  const text = one(c.text, 200);
  if (!text) throw bad('要写页面里该有（或不该有）的那句话');
  return { type, path: p, text };
}

/** 加一个检查项。projects、templates 空着就是所有站都查 */
export function addAuditItem(fields, { by = '我', now = new Date() } = {}) {
  const title = one(fields.title, 60);
  if (!title || title.length < 3) throw bad('检查项要有个名字：要核对什么');
  const check = cleanCheck(fields.check || { type: fields.type, path: fields.path, text: fields.text, file: fields.file });
  const names = new Set(projectNames());
  return mutateAudit((d) => {
    if (fields.from && d.items.some((x) => x.from === fields.from)) throw bad('这条建议已经采纳过了', 409);
    const id = `C-${String(d.items.reduce((m, x) => Math.max(m, Number(x.id.slice(2)) || 0), 0) + 1).padStart(4, '0')}`;
    const item = {
      id,
      title,
      fix: one(fields.fix, 60),
      why: one(fields.why, 400),
      how: one(fields.how, 600),
      phase: PHASE_KEYS.includes(fields.phase) ? fields.phase : check.type === 'manual' ? 'ops' : 'pages',
      who: WHO.includes(fields.who) ? fields.who : 'either',
      check,
      recheck: Number.isInteger(Number(fields.recheck)) && Number(fields.recheck) > 0 ? Math.min(Number(fields.recheck), 730) : null,
      projects: [...new Set((fields.projects || []).filter((p) => names.has(p)))],
      templates: [...new Set((fields.templates || []).map((t) => one(t, 40)).filter(Boolean))],
      from: one(fields.from, 80),
      created_at: localIso(now),
      created_by: by,
    };
    d.items.push(item);
    return item;
  });
}

export function removeAuditItem(id) {
  return mutateAudit((d) => {
    const i = d.items.findIndex((x) => x.id === id);
    if (i < 0) throw bad(`没有这个检查项：${id}`, 404);
    const [x] = d.items.splice(i, 1);
    if (x.from) d.dismissed = [...new Set([...d.dismissed, x.from])];
    return x;
  });
}

function customCheck(x) {
  const c = x.check || { type: 'manual' };
  const base = { key: x.id, phase: x.phase, title: x.title, fix: x.fix || x.title, why: x.why, how: x.how, who: x.who, q: x.title, custom: true, check: c, recheck: x.recheck, projects: x.projects, templates: x.templates, from: x.from };
  const applies = (ctx) => {
    if (x.projects?.length && !x.projects.includes(ctx.project)) return `只管 ${x.projects.join('、')}`;
    if (x.templates?.length && !x.templates.includes(ctx.reg.template)) return `只管模板 ${x.templates.join('、')}`;
    return true;
  };
  if (c.type === 'manual') return { ...base, manual: true, applies };
  if (c.type === 'file') {
    return {
      ...base, applies, after: ['registry'],
      run: async (ctx) => (fs.existsSync(path.join(ctx.reg.dir, c.file)) ? { status: 'pass', detail: `代码里有 ${c.file}` } : { status: 'fail', detail: `代码里没有 ${c.file}` }),
    };
  }
  return {
    ...base, applies, after: ['home'],
    run: async (ctx) => {
      const r = await ctx.get(`https://${ctx.mainHost}${c.path}`);
      if (r.error || r.status !== 200) return { status: 'fail', detail: `${c.path} ${r.error || `返回 HTTP ${r.status}`}` };
      if (c.type === 'page') return { status: 'pass', detail: `${c.path} 能打开` };
      const has = visibleText(r.text).toLowerCase().includes(c.text.toLowerCase()) || r.text.toLowerCase().includes(c.text.toLowerCase());
      if (c.type === 'contains') return has ? { status: 'pass', detail: `${c.path} 里有“${c.text}”` } : { status: 'fail', detail: `${c.path} 里没有“${c.text}”` };
      return has ? { status: 'fail', detail: `${c.path} 里还有“${c.text}”` } : { status: 'pass', detail: `${c.path} 里没有“${c.text}”` };
    },
  };
}

/** 整张清单：内置的 + 你加的，按阶段排 */
export function auditItems(d = readAudit()) {
  const all = [...CHECKS, ...d.items.map(customCheck)];
  return PHASE_KEYS.flatMap((p) => all.filter((x) => x.phase === p));
}
const itemOf = (key, d) => auditItems(d).find((x) => x.key === key) || null;
const publicItem = (x) => ({
  key: x.key, phase: x.phase, title: x.title, fix: x.fix || x.title, why: x.why || null, how: x.how || null, who: x.who,
  kind: x.manual ? 'manual' : 'auto', custom: Boolean(x.custom), recheck: x.recheck || null,
  ...(x.custom ? { check: x.check, projects: x.projects || [], templates: x.templates || [], from: x.from || null } : {}),
});
/** 清单给页面看：不带函数 */
export const auditChecklist = () => auditItems().map(publicItem);

/** 勾上（人核对过了）、标不适用、撤销 */
export function tickAudit(domain, key, { by = '我', note = '', off = false, undo = false, now = new Date() } = {}) {
  const reg = registrySite(domain);
  if (!reg) throw bad('站点档案里没有这个站', 404);
  return mutateAudit((d) => {
    const item = itemOf(key, d);
    if (!item) throw bad(`清单里没有这一项：${key}`, 404);
    const box = off ? 'off' : 'ticks';
    d[box][reg.domain] ||= {};
    if (undo) delete d[box][reg.domain][key];
    else {
      if (!off && !item.manual && !['backlinks', 'tdh'].includes(key)) throw bad('这一项是自动核对的，不用勾；不适用的话用“标不适用”');
      d[box][reg.domain][key] = { at: localIso(now), by, note: one(note, 200) };
    }
    if (!Object.keys(d[box][reg.domain]).length) delete d[box][reg.domain];
    return { domain: reg.domain, key, [box]: undo ? null : d[box][reg.domain]?.[key] || null };
  });
}

// ---------- 跑一遍 ----------

const DEFAULT_SOURCES = {
  gsc: (domain) => gscSite({ site: domain, range: '28d' }),
  gscPages: (domain) => gscTable({ site: domain, range: '28d', dim: 'page', sort: 'clicks', limit: 10 }),
  bing: () => bingOverview({ range: '30d' }),
  trafficSites: () => listTrafficSites(),
  traffic: (domain) => trafficStats({ site: domain, metric: 'overview', days: 7 }),
  trafficSources: (domain) => trafficStats({ site: domain, metric: 'sources', days: 30, limit: 200 }),
  statsSites: () => listSites(),
  stats: (opts) => optionalStats(opts),
  mail: () => mailList({ view: 'pending', limit: 1 }),
  backlinks: (domain) => listBacklinks({ site: domain }),
  free: () => listFree({}),
  mx: (domain) => dns.promises.resolveMx(domain),
};

const daysSince = (iso, now) => (iso ? Math.floor((now - new Date(iso)) / 86400000) : Infinity);

function readResult(domain) {
  try {
    return JSON.parse(fs.readFileSync(resultFile(domain), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 审查一个站：逐项核对，存结果，状态变了记历史，复查过了的任务卡自动关掉。
 * only：只查这几项（别的项沿用上次的结果）。dry：不写文件（测试、预览用）
 */
export async function auditSite(domain, { only = null, fetchImpl = globalThis.fetch, sources = {}, shared = {}, now = new Date(), dry = false } = {}) {
  const reg = registrySite(domain);
  if (!reg) throw bad('站点档案里没有这个站', 404);
  const d = readAudit();
  const items = auditItems(d);
  const want = only ? new Set([].concat(only)) : null;
  if (want) for (const k of want) if (!items.some((x) => x.key === k)) throw bad(`清单里没有这一项：${k}`, 404);
  const prev = readResult(reg.domain);
  const ctx = {
    domain: reg.domain, reg, now, dry, memo: {}, shared,
    project: domainProjects([reg.domain])[reg.domain] || reg.project || null,
    mainHost: reg.domain,
    get: makeFetcher(fetchImpl),
    sources: { ...DEFAULT_SOURCES, ...sources },
    tick: (key) => d.ticks[reg.domain]?.[key] || null,
  };
  Object.defineProperty(ctx, 'home', { get: () => ctx.memo.homeRes });
  const results = {};
  const done = new Map();
  const runOne = async (item) => {
    const off = d.off[reg.domain]?.[item.key];
    if (off) return { status: 'skip', detail: `${off.by} 标了不适用${off.note ? `：${off.note}` : ''}` };
    const ap = item.applies ? item.applies(ctx) : true;
    if (ap !== true) return { status: 'skip', detail: ap };
    for (const k of item.after || []) {
      const dep = await done.get(k);
      if (dep && !['pass', 'warn', 'skip'].includes(dep.status)) return { status: 'blocked', detail: `先过“${items.find((x) => x.key === k)?.title || k}”` };
    }
    if (item.manual) {
      const t = ctx.tick(item.key);
      const age = t ? daysSince(t.at, now) : Infinity;
      if (t && (!item.recheck || age < item.recheck)) return { status: 'pass', detail: `${t.by} ${String(t.at).slice(0, 10)} 核对过${t.note ? `：${t.note}` : ''}` };
      return { status: 'manual', detail: t ? `上次 ${String(t.at).slice(0, 10)} 核对过，过了 ${age} 天，该再看一遍` : '要人看过再勾上' };
    }
    // 只查几项时别的项沿用上次的结果；首页每次都抓（主域名从它定）
    if (want && !want.has(item.key) && item.key !== 'home' && prev?.results?.[item.key]) return { ...prev.results[item.key], kept: true };
    try {
      const r = await item.run(ctx);
      if (r.status === 'manual') {
        const t = ctx.tick(item.key);
        if (t) return { status: 'pass', detail: `${t.by} ${String(t.at).slice(0, 10)} 勾过${t.note ? `：${t.note}` : ''}（${r.detail}）` };
      }
      return r;
    } catch (e) {
      return { status: 'error', detail: cut(e.message || String(e), 200) };
    }
  };
  // 首页先抓一次，后面的项都用它（mainHost 也从这里定）
  ctx.memo.homeRes = await ctx.get(`https://${reg.domain}/`);
  for (const item of items) {
    const p = runOne(item).then((r) => {
      results[item.key] = { status: r.status, detail: r.detail || '', ...(r.evidence ? { evidence: r.evidence } : {}), ...(r.kept ? { at: r.at || prev?.at } : {}) };
      return results[item.key];
    });
    done.set(item.key, p);
    // home 定下主域名以后其他项才开始，免得拿错域名去抓
    if (item.key === 'home') await p;
  }
  await Promise.all(done.values());
  const out = { domain: reg.domain, at: localIso(now), results: Object.fromEntries(items.map((x) => [x.key, results[x.key]])) };
  if (dry) return siteView(out, { d, items });
  fs.mkdirSync(stateDir(), { recursive: true });
  writeAtomic(resultFile(reg.domain), `${JSON.stringify(out, null, 1)}\n`);
  logChanges(prev, out, items);
  closeFixed(reg.domain, out, d, now);
  return siteView(out, { d: readAudit(), items });
}

const COMPARABLE = new Set(['pass', 'fail', 'warn', 'wait', 'manual']);
function logChanges(prev, cur, items) {
  if (!prev?.results) return;
  const lines = [];
  for (const x of items) {
    const a = prev.results[x.key]?.status;
    const b = cur.results[x.key]?.status;
    if (a && b && a !== b && COMPARABLE.has(a) && COMPARABLE.has(b)) lines.push(JSON.stringify({ at: cur.at, domain: cur.domain, key: x.key, from: a, to: b, detail: cut(cur.results[x.key].detail, 200) }));
  }
  if (lines.length) fs.appendFileSync(historyFile(), `${lines.join('\n')}\n`);
}

const OPEN_TASK = (t) => t && !['done', 'dropped'].includes(t.status) && !t.merged_into;
function linkedTask(d, domain, key) {
  const id = d.links[`${domain}|${key}`];
  if (!id) return null;
  try {
    return readTask(id);
  } catch {
    return null;
  }
}

/** 复查过了的：挂着的任务卡关掉（证据就是这次复查）。别的 agent 领着的不动，等它自己交 */
function closeFixed(domain, out, d, now) {
  for (const [key, r] of Object.entries(out.results)) {
    if (r?.status !== 'pass') continue;
    const t = linkedTask(d, domain, key);
    if (!OPEN_TASK(t)) continue;
    try {
      finishTask(t.id, { evidence: `站点审查 ${localDate(now)} 复查过了：${r.detail}`.slice(0, 300), by: '审查', record: false, now });
    } catch {}
  }
}

// ---------- 给人看、给 agent 看 ----------

function siteView(stored, { d = readAudit(), items = auditItems(d), lessons = null, withLessons = false } = {}) {
  const domain = stored.domain;
  const reg = registrySite(domain);
  const project = domainProjects([domain])[domain] || reg?.project || null;
  const ls = withLessons ? lessons || listLessons() : null;
  const rows = items.map((x) => {
    const r = stored.results?.[x.key] || { status: 'error', detail: '还没查过这一项' };
    const t = linkedTask(d, domain, x.key);
    const row = {
      ...publicItem(x),
      status: r.status, status_cn: STATUS_CN[r.status] || r.status, detail: r.detail, ...(r.evidence ? { evidence: r.evidence } : {}),
      tick: d.ticks[domain]?.[x.key] || null, off: d.off[domain]?.[x.key] || null,
      task: t ? { id: t.id, status: t.status, title: t.title, mismatch: t.status === 'done' && BAD.has(r.status) } : null,
    };
    if (ls && !['pass', 'skip'].includes(r.status)) {
      row.lessons = pickLessons({ project, q: x.q || x.title, limit: 2, lessons: ls }).map((l) => ({ id: l.id, line: lessonLine(l).replace(/^- /, '') }));
    }
    return row;
  });
  const counts = Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]));
  const scored = rows.filter((r) => r.status !== 'skip').length;
  const next = nextOf(rows);
  return {
    domain, project, status: reg?.status || null, at: stored.at,
    score: scored ? Math.round((counts.pass / scored) * 100) : null,
    counts,
    phases: PHASES.map((p) => ({ ...p, items: rows.filter((r) => r.phase === p.key) })).filter((p) => p.items.length),
    next: next && { key: next.key, title: next.title, fix: next.fix, status: next.status, detail: next.detail, how: next.how, who: next.who },
  };
}

/** 现在做哪一项：按阶段顺序，先没过的，再要人看的，再要看看的 */
export function nextOf(rows) {
  for (const s of ['fail', 'manual', 'warn']) {
    const hit = rows.find((r) => r.status === s && !(r.task && OPEN_TASK(r.task)));
    if (hit) return hit;
  }
  return null;
}

/** 一个站上次的审查结果（不重新查）。没查过是 null */
export function auditView(domain, { withLessons = true } = {}) {
  const reg = registrySite(domain);
  if (!reg) throw bad('站点档案里没有这个站', 404);
  const stored = readResult(reg.domain);
  return stored ? siteView(stored, { withLessons }) : null;
}

function readHistory({ days = 14, now = new Date() } = {}) {
  const since = localIso(new Date(now.getTime() - days * 86400000));
  try {
    return fs.readFileSync(historyFile(), 'utf8').split('\n').filter(Boolean).map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    }).filter((x) => x && x.at >= since);
  } catch {
    return [];
  }
}

/** 所有站一张表：每站一行、每项一格；哪几项好几个站都没过；最近新冒出来的和修好了的 */
export function auditBoard({ all = false, now = new Date(), index = null } = {}) {
  const d = readAudit();
  const items = auditItems(d);
  const sites = registrySites().filter((s) => all || s.status === 'live');
  const projects = domainProjects(sites.map((s) => s.domain));
  const goals = readFocus().goals.filter((g) => g.status === 'active' && String(g.from?.key || '').startsWith('audit:'));
  const rows = [];
  const never = [];
  for (const s of sites) {
    const stored = readResult(s.domain);
    if (!stored) {
      never.push({ domain: s.domain, project: projects[s.domain] || s.project || null });
      continue;
    }
    const v = siteView(stored, { d, items });
    rows.push({
      domain: s.domain, project: v.project, status: s.status, at: v.at, score: v.score, counts: v.counts,
      cells: Object.fromEntries(v.phases.flatMap((p) => p.items).map((r) => [r.key, { s: r.status, task: r.task?.id || null, mismatch: r.task?.mismatch || false }])),
      next: v.next && { key: v.next.key, title: v.next.title, status: v.next.status },
    });
  }
  rows.sort((a, b) => (a.score ?? 101) - (b.score ?? 101) || a.domain.localeCompare(b.domain));
  const tally = items.map((x) => {
    const of = (st) => rows.filter((r) => r.cells[x.key]?.s === st).map((r) => r.domain);
    const goal = goals.find((g) => g.from.key === `audit:${x.key}`);
    return { ...publicItem(x), fail: of('fail'), warn: of('warn'), manual: of('manual'), pass: of('pass').length, goal: goal ? { id: goal.id, title: goal.title } : null };
  });
  const hist = readHistory({ days: 14, now }).reverse();
  const titleOf = (k) => items.find((x) => x.key === k)?.title || k;
  const change = (h) => ({ ...h, title: titleOf(h.key) });
  const last = readMeta();
  return {
    phases: PHASES,
    statuses: STATUS_CN,
    items: tally,
    sites: rows,
    never,
    common: tally.filter((x) => x.fail.length >= 2).sort((a, b) => b.fail.length - a.fail.length),
    broke: hist.filter((h) => h.from === 'pass' && BAD.has(h.to)).slice(0, 20).map(change),
    fixed: hist.filter((h) => BAD.has(h.from) && h.to === 'pass').slice(0, 20).map(change),
    candidates: index ? auditCandidates(index, { d }).length : null,
    last_full_at: last.full_at || null,
    running: progress(),
  };
}

/** 一项在所有站上的情况 */
export function auditItemView(key) {
  const d = readAudit();
  const item = itemOf(key, d);
  if (!item) throw bad(`清单里没有这一项：${key}`, 404);
  const sites = registrySites().filter((s) => s.status === 'live').map((s) => {
    const r = readResult(s.domain)?.results?.[key];
    const t = linkedTask(d, s.domain, key);
    return { domain: s.domain, status: r?.status || null, status_cn: r ? STATUS_CN[r.status] : '没查过', detail: r?.detail || '', task: t ? { id: t.id, status: t.status } : null };
  }).sort((a, b) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9) || a.domain.localeCompare(b.domain));
  return { item: publicItem(item), sites };
}

// ---------- 建任务、建要事 ----------

/** 没过的一项建成一张任务卡（已经有没做完的卡就直接给那张） */
export function auditTask(domain, key, { by = '我', now = new Date() } = {}) {
  const reg = registrySite(domain);
  if (!reg) throw bad('站点档案里没有这个站', 404);
  const d = readAudit();
  const item = itemOf(key, d);
  if (!item) throw bad(`清单里没有这一项：${key}`, 404);
  const old = linkedTask(d, reg.domain, key);
  if (OPEN_TASK(old)) return { task: old, existed: true };
  const r = readResult(reg.domain)?.results?.[key];
  const project = domainProjects([reg.domain])[reg.domain] || reg.project || null;
  const manualish = item.manual || r?.status === 'manual' || key === 'tdh';
  const check = manualish ? `核对完在审查页勾上“${item.title}”，或者跑 jot audit tick ${reg.domain} ${key} --by <你的名字>` : `跑 jot audit ${reg.domain} --only ${key}，这一项显示“过了”`;
  const t = createTask({
    title: `${reg.domain}：${item.fix || item.title}`.slice(0, 80),
    project,
    kind: 'do',
    executor: item.who,
    repo: item.who !== 'human' && reg.dir ? reg.dir : null,
    where: reg.dir ? null : `${reg.domain}（线上和各平台后台）`,
    done_when: check,
    context: [
      `站点审查发现（${r ? `${STATUS_CN[r.status]}，${String(readResult(reg.domain)?.at || '').slice(0, 10)}` : '还没查过'}）：${r?.detail || '—'}`,
      item.why && `为什么要管：${item.why}`,
      item.how && `怎么做：${item.how}`,
      `做完怎么核对：${check}。复查过了这张卡会自动关掉。`,
    ].filter(Boolean).join('\n\n'),
  }, { by, what: `从站点审查建（${reg.domain} · ${item.title}）`, now });
  mutateAudit((x) => {
    x.links[`${reg.domain}|${key}`] = t.id;
  });
  return { task: t, existed: false };
}

/** 一项在好几个站都没过：建成主线上的一件要事，每站一张卡挂上去（已有这件要事就把新卡挂上去） */
export function auditGoal(key, { by = '我', now = new Date(), include = ['fail'] } = {}) {
  const d = readAudit();
  const item = itemOf(key, d);
  if (!item) throw bad(`清单里没有这一项：${key}`, 404);
  const failing = registrySites().filter((s) => s.status === 'live' && include.includes(readResult(s.domain)?.results?.[key]?.status)).map((s) => s.domain);
  if (!failing.length) throw bad('没有站卡在这一项上');
  const focus = readFocus();
  const onOther = new Set(focus.goals.filter((g) => g.status === 'active' && g.from?.key !== `audit:${key}`).flatMap((g) => g.tasks));
  const tasks = failing.map((dm) => auditTask(dm, key, { by, now }).task).filter((t) => !onOther.has(t.id));
  const ids = tasks.map((t) => t.id);
  const projects = [...new Set(tasks.map((t) => t.project).filter(Boolean))];
  const existing = focus.goals.find((g) => g.status === 'active' && g.from?.key === `audit:${key}`);
  if (existing) return { goal: linkTasks(existing.id, ids, { by, now }), tasks: ids, existed: true };
  const goal = createGoal({
    title: `所有站：${item.fix || item.title}`.slice(0, 80),
    why: [item.why, `站点审查里 ${failing.length} 个站没过：${failing.join('、')}`].filter(Boolean).join('\n'),
    done_when: `站点审查里“${item.title}”每个站都过了（jot audit --item ${key}）`,
    projects,
    tasks: ids,
    from: { kind: 'me', key: `audit:${key}`, ref: key },
  }, { by, now });
  return { goal, tasks: ids, existed: false };
}

// ---------- 建议：从记录、准则里来的检查项 ----------

const CAND_RE = /^[ \t]*(?:[-*·•]\s*)?检查项候选\s*[：:]\s*(.+)$/gm;
const CAND_KEYS = [
  [/^(因为|为什么|原因)$/, 'why'],
  [/^(怎么查|怎么核对|怎么做|做法)$/, 'how'],
  [/^(项目|只管|站)$/, 'projects'],
  [/^(阶段|放在)$/, 'phase'],
];
const PHASE_CN = Object.fromEntries(PHASES.map((p) => [p.title, p.key]));

/**
 * 还没进清单的建议：记录里写的“检查项候选：……｜因为：……｜怎么查：……｜项目：……”，
 * 和主线上讲上线、SEO、运营的准则。采纳了、划掉了的不再出现
 */
export function auditCandidates(index, { d = readAudit(), now = new Date(), days = 90 } = {}) {
  const taken = new Set([...d.dismissed, ...d.items.map((x) => x.from).filter(Boolean)]);
  const since = localDate(new Date(now.getTime() - days * 86400000));
  const names = projectNames();
  const out = [];
  for (const e of index?.all?.() || []) {
    if (String(e.captured_at || '').slice(0, 10) < since) break;
    const text = String(e.text || '');
    if (!text.includes('检查项候选')) continue;
    const quoted = inQuotes(text);
    let n = 0;
    for (const m of text.matchAll(CAND_RE)) {
      if (quoted(m.index + m[0].indexOf('检查项候选'))) continue;
      const key = `said:${e.id}:${n++}`;
      if (taken.has(key)) continue;
      const [head, ...rest] = m[1].split(/\s*[｜|]\s*/);
      const x = { key, kind: 'said', title: one(head.replace(/[。；;]+$/, ''), 60), why: null, how: null, projects: [], phase: null, entry_id: e.id, source: e.source || 'web', at: String(e.captured_at || '').slice(0, 10) };
      for (const part of rest) {
        const kv = part.match(/^([^：:]{1,6})\s*[：:]\s*(.+)$/);
        const k = kv && CAND_KEYS.find(([re]) => re.test(kv[1].trim()))?.[1];
        if (!k) continue;
        if (k === 'projects') x.projects = kv[2].split(/[、,，/\s]+/).filter((p) => names.includes(p));
        else if (k === 'phase') x.phase = PHASE_CN[kv[2].trim()] || (PHASE_KEYS.includes(kv[2].trim()) ? kv[2].trim() : null);
        else x[k] = one(kv[2], k === 'how' ? 600 : 400);
      }
      if (x.title && x.title.length >= 3) out.push(x);
    }
  }
  for (const r of readFocus().rules) {
    if (r.status !== 'active' || !['ship', 'seo', 'ops', 'content', 'money'].includes(r.area)) continue;
    const key = `rule:${r.id}`;
    if (taken.has(key)) continue;
    out.push({ key, kind: 'rule', rule: r.id, title: one(r.text, 60), why: r.why || null, how: one(r.text, 600), projects: r.projects || [], phase: null, area: AREAS[r.area] });
  }
  return out;
}

export function adoptCandidate(index, key, fields = {}, { by = '我', now = new Date() } = {}) {
  const c = auditCandidates(index).find((x) => x.key === key);
  if (!c) throw bad('这条建议不在了（采纳过或划掉了）', 404);
  return addAuditItem({ title: c.title, why: c.why, how: c.how, projects: c.projects, phase: c.phase, ...fields, from: key }, { by, now });
}

export function dismissCandidate(key) {
  if (!/^(said|rule):/.test(String(key))) throw bad('建议的编号不对');
  return mutateAudit((d) => {
    d.dismissed = [...new Set([...d.dismissed, key])];
    return { ok: true };
  });
}

// ---------- 全部跑一遍、每天自动跑 ----------

let running = null;
let prog = null;
const progress = () => (prog ? { ...prog } : null);

function readMeta() {
  try {
    return JSON.parse(fs.readFileSync(metaFile(), 'utf8'));
  } catch {
    return {};
  }
}

/** 所有在运营的站跑一遍（几个站同时查）。已经在跑就等那一次 */
export function auditAll({ all = false, concurrency = 4, fetchImpl, sources, onSite, now } = {}) {
  if (running) return running;
  const list = registrySites().filter((s) => all || s.status === 'live').map((s) => s.domain);
  prog = { done: 0, total: list.length, started_at: localIso() };
  const shared = {};
  running = (async () => {
    const out = [];
    let i = 0;
    const worker = async () => {
      while (i < list.length) {
        const domain = list[i++];
        try {
          const v = await auditSite(domain, { fetchImpl, sources, shared, now: now || new Date() });
          out.push({ domain, score: v.score, counts: v.counts });
        } catch (e) {
          out.push({ domain, error: e.message });
        }
        prog.done++;
        onSite?.(domain);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, list.length)) }, worker));
    fs.mkdirSync(stateDir(), { recursive: true });
    writeAtomic(metaFile(), `${JSON.stringify({ ...readMeta(), full_at: localIso() }, null, 1)}\n`);
    return out;
  })().finally(() => {
    running = null;
    prog = null;
  });
  return running;
}

/** 服务里每小时看一眼：上次全部审查超过 20 小时、又在白天，就再跑一遍 */
export function startAuditTimer({ onDone } = {}) {
  const tick = () => {
    const last = readMeta().full_at;
    const h = new Date().getHours();
    if (running || h < 6 || (last && Date.now() - new Date(last) < 20 * 3600 * 1000)) return;
    auditAll().then(() => onDone?.(), () => {});
  };
  const first = setTimeout(tick, 3 * 60 * 1000);
  const every = setInterval(tick, 60 * 60 * 1000);
  first.unref?.();
  every.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}

// ---------- 命令行、agent 读的文字版 ----------

const MARK = { pass: '✓', fail: '✖', warn: '△', wait: '…', manual: '○', blocked: '·', skip: '–', error: '?' };
export function auditText(v, { verbose = true } = {}) {
  const lines = [`${v.domain}${v.project ? `（${v.project}）` : ''} 审查 ${String(v.at).slice(0, 16).replace('T', ' ')}：${v.counts.pass} 项过了、${v.counts.fail} 项没过、${v.counts.warn} 项要看看、${v.counts.manual} 项要人看${v.score !== null ? `，完成度 ${v.score}%` : ''}`];
  if (v.next) lines.push(`现在做：${v.next.fix}（${STATUS_CN[v.next.status]}：${v.next.detail}）`);
  for (const p of v.phases) {
    lines.push('', `【${p.title}】${p.note || ''}`);
    for (const r of p.items) {
      lines.push(`  ${MARK[r.status] || '?'} ${r.title}（${r.key}）：${r.status_cn}${r.detail ? ` · ${r.detail}` : ''}${r.task ? ` · 任务 ${r.task.id}${r.task.mismatch ? '（标了做完，复查还没过）' : ''}` : ''}`);
      if (verbose && ['fail', 'warn', 'manual'].includes(r.status)) {
        if (r.how) lines.push(`      怎么做：${r.how}`);
        for (const l of r.lessons || []) lines.push(`      经验 ${l.line}`);
      }
    }
  }
  return lines.join('\n');
}
