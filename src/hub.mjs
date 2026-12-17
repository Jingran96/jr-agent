// 站点总表：#/site/<域名>。一个站的全景、订单、数据、访客、GA4、Google、Bing、作品，原样收进一页，每块先露第一屏，点开看全。
// 这里只回答“这个站接了哪几样”，要快（总表靠它排版），所以只看名单和本机归档，不读数：
// Plausible 名单、GA4 媒体资源名单（冷的时候要两三秒，等不及就算“不知道”，页面照样放这一块，让那一页自己说）、
// GSC 和 Bing 的本机归档、站点档案的业务库（stats）。各块的数由页面里嵌的那一页自己读。
import { registrySite } from './registry.mjs';
import { listTrafficSites } from './traffic.mjs';
import { ga4Properties } from './ga4.mjs';
import { gscOverview } from './gsc.mjs';
import { bingOverview } from './bing.mjs';
import { domainProjects } from './projects.mjs';
import { siteTags, tagsLine } from './sitetags.mjs';

const GA4_WAIT = 1500;

/** 超时算“不知道”（undefined），出错算读不到（null） */
const within = (p, ms) => Promise.race([p.catch(() => null), new Promise((ok) => setTimeout(() => ok(undefined), ms))]);

/**
 * 各块接没接：true 接了，false 没接（why 写原因），null 不知道（页面照样放，让那一页自己说）。
 * 纯函数，方便测：traffic 是 Plausible 名单，ga4 是 ga4Properties() 的结果，gsc、bing 是各自 overview 的结果；
 * 读不到的传 null，还没读完的传 undefined
 */
export function hubParts({ domain, stats, traffic, ga4, gsc, bing }) {
  const biz = stats ? { on: true } : { on: false, why: '站点档案里没写它的业务库（stats）' };
  const part = (on, why) => (on === null ? { on: null } : on ? { on: true } : { on: false, why });
  const has = (list, key = 'site') => (Array.isArray(list) ? list.some((x) => x?.[key] === domain) : null);
  const ga4On = ga4 === undefined || ga4 === null ? null
    : (ga4.properties || []).some((p) => p.site === domain || (p.domains || []).includes(domain));
  const bingOn = !bing?.available ? null : has(bing.sites);
  const bingWait = bing?.available && (bing.missing || []).some((x) => x.site === domain && x.waiting);
  return {
    orders: biz,
    data: biz,
    traffic: part(traffic ? has(traffic, 'domain') : null, 'Plausible 里没有这个站'),
    ga4: part(ga4On, 'GA4 里没有这个站的媒体资源'),
    gsc: part(gsc?.available ? has(gsc.sites) : null, 'GSC 归档里没有这个站（多半是只读账号没加进它的 GSC）'),
    bing: part(bingOn, bingWait ? 'Bing 已经接上，还在等第一批数' : 'Bing 归档里没有这个站'),
    works: biz,
  };
}

export async function siteHub(raw) {
  const reg = registrySite(raw);
  if (!reg) throw Object.assign(new Error(`站点档案里没有 ${raw}`), { status: 404 });
  const d = reg.domain;
  const [traffic, ga4, gsc, bing] = await Promise.all([
    listTrafficSites().catch(() => null),
    within(ga4Properties(), GA4_WAIT),
    gscOverview({ range: '7d' }).catch(() => null),
    bingOverview({ range: '7d' }).catch(() => null),
  ]);
  const tags = siteTags(reg);
  return {
    domain: d,
    site: reg.stats || null,
    project: domainProjects([d])[d] || null,
    status: reg.status,
    aliases: reg.aliases,
    tag_line: tagsLine(tags),
    parts: hubParts({ domain: d, stats: reg.stats, traffic, ga4, gsc, bing }),
  };
}
