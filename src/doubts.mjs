// 疑点：一个站的几份数据互相对一对，对不上的列出来。全在代码里算，不问模型。
// 每一项写明拿什么和什么比、哪几天、证据多强；对得上的也列（查过了，没问题），缺数据没法查的写明为什么。
//
// 1. GSC 点击 对 Plausible 的 Google 访客：两边应该差不多大。Plausible 少很多是统计丢了（有些页面没装脚本、被挡了），
//    多很多是 Google 来的不全是自然搜索（广告链接没带 utm、伪造的引荐）。GSC 最后两三天还在补数，用补完的 7 天；
//    GSC 按太平洋时间分天，Plausible 按站点时区，边上差几个小时，7 天合计影响不大
// 2. 访客 对 注册：照上周每百访客的注册数，这周该有多少，实际差得远（泊松分布下 3 个标准差以外）就是注册流程可能坏了；
//    最近 3 天里哪天 Plausible 一个访客都没有、库里却有注册（统计脚本掉了），或者访客照常、一个注册都没有（注册坏了）
// 3. 注册 对 生成：这几天注册的人里多少发起过生成（注册来源的库函数给的，装了的站才有）；某个来源的人明显比别的来源少，单列
// 4. 买的外链 对 Plausible 的引荐站：已发出的外链有没有带来过访客。外链主要给 Google 看，没人点过来不一定是坏事，证据弱
import { gscSite } from './gsc.mjs';
import { listTrafficSites, trafficBreakdown, trafficStats, dayIn } from './traffic.mjs';
import { siteStats, optionalStats } from './sites.mjs';
import { listBacklinks } from './backlinks.mjs';
import { RETURN_REFERRERS, signupSource, UNKNOWN, resolveStatsSite } from './flow.mjs';

export const STRENGTH_CN = { strong: '证据强', medium: '证据一般', weak: '证据弱' };
const RANK = { strong: 0, medium: 1, weak: 2 };
const TTL = 10 * 60 * 1000;
const memo = new Map();

const shiftDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
// 和页面上的日期一个写法：11/21
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const span = (from, to) => `${md(from)} – ${md(to)}`;
const pct = (x) => `${Math.round(x * 100)}%`;
const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const sum = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
// 涨跌不到 5% 算“差不多”（返回空串，调用的地方写“差不多”）
const change = (now, prev) => (prev && Math.abs(now - prev) / prev >= 0.05 ? `${now >= prev ? '+' : '−'}${Math.round((Math.abs(now - prev) / prev) * 100)}%` : '');
const host = (u) => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
};
const skip = (base, why) => ({ ...base, status: 'skip', why });
const trafficHref = (domain, from, to, f) => `#/traffic/${encodeURIComponent(domain)}?period=custom&from=${from}&to=${to}${f ? `&f=${encodeURIComponent(JSON.stringify(f))}` : ''}`;

/** GSC 补完的最近 7 天的点击，和 Plausible 同几天从 Google 来的访客（扣掉从 Google 登录跳回来的） */
export async function gscCheck(domain, tsite, { fresh = false } = {}) {
  const base = { key: 'gsc', title: 'GSC 点击 对 Plausible 的 Google 访客', from: ['GSC', 'Plausible'] };
  if (!domain) return skip(base, '站点档案里没有它的域名');
  if (!tsite) return skip(base, 'Plausible 里没有这个站');
  let g;
  try {
    g = await gscSite({ site: domain, range: '7d' });
  } catch (e) {
    return skip(base, e.message);
  }
  if (!g.available) return skip(base, g.reason || '读不到 GSC 归档');
  const to = g.incomplete_from ? shiftDay(g.incomplete_from, -1) : g.to;
  const from = shiftDay(to, -6);
  const w = await gscSite({ site: domain, range: 'custom', from, to });
  const clicks = w.now?.clicks ?? 0;
  const refs = (await trafficBreakdown(domain, { period: 'custom', from, to, property: 'referrer', filters: [['is', 'source', ['Google']]], limit: 50, fresh })).rows || [];
  const back = refs.filter((r) => RETURN_REFERRERS.includes(r.name));
  const ret = sum(back, 'visitors');
  const google = sum(refs, 'visitors') - ret;
  const out = {
    ...base,
    window: { from, to, note: 'GSC 按太平洋时间分天，Plausible 按站点时区' },
    facts: [
      { label: 'GSC 点击', value: clicks },
      { label: 'Plausible 的 Google 访客', value: google },
      ...(ret ? [{ label: '已扣掉从 Google 登录跳回来的', value: ret }] : []),
    ],
    links: [
      { label: '流量页只看 Google', href: trafficHref(domain, from, to, [['is', 'source', ['Google']]]) },
      { label: 'GSC 页', href: `#/gsc/${encodeURIComponent(domain)}?r=custom&from=${from}&to=${to}` },
    ],
  };
  if (clicks < 30 && google < 30) return skip(out, `${span(from, to)} GSC 点击 ${clicks}、Plausible 的 Google 访客 ${google}，量太少比不出来`);
  const ratio = clicks ? google / clicks : Infinity;
  out.facts.push({ label: 'Plausible ÷ GSC', value: Number.isFinite(ratio) ? `${ratio.toFixed(ratio >= 2 ? 1 : 2)} 倍` : '—', text: true });
  const where = `${span(from, to)} GSC 有 ${fmt(clicks)} 次点击，Plausible 同几天从 Google 来的访客 ${fmt(google)}${ret ? `（已扣掉从 Google 登录跳回来的 ${fmt(ret)}）` : ''}。两边正常应该差不多大：访客按人、点击按次，统计脚本还会被广告拦截挡掉一些。`;
  if (ratio < 0.6 && clicks >= 30) {
    return {
      ...out,
      status: 'doubt',
      strength: clicks >= 100 && ratio < 0.5 ? 'strong' : 'medium',
      headline: `Plausible 只记到 GSC 点击的 ${pct(ratio)}，统计可能丢了`,
      detail: `${where}差这么多，多半是有些页面没装统计脚本、脚本加载失败被挡了，或者统计装到了别的域名上。看 GSC 里点击多的页面在 Plausible 里有没有访客。`,
    };
  }
  if (ratio > 2 && google - clicks >= 30) {
    const top = refs.filter((r) => !RETURN_REFERRERS.includes(r.name)).slice(0, 3).map((r) => `${r.name} ${fmt(r.visitors)}`).join('、');
    return {
      ...out,
      status: 'doubt',
      strength: ratio >= 4 && google >= 100 ? 'strong' : 'medium',
      headline: Number.isFinite(ratio) ? `Plausible 的 Google 访客是 GSC 点击的 ${ratio.toFixed(1)} 倍，多出来的不是自然搜索` : 'GSC 没有点击，Plausible 却有 Google 来的访客',
      detail: `${where}多出来的多半是 Google 广告（链接没带 utm，Plausible 只看得到从 google.com 来）、Google 的别的产品，或者伪造的引荐${top ? `；引荐站是 ${top}` : ''}。在流量页只看 Google，看落地页和国家对不对得上投放。`,
    };
  }
  return { ...out, status: 'ok', headline: `对得上：GSC 点击 ${fmt(clicks)}，Plausible 的 Google 访客 ${fmt(google)}` };
}

/** 访客和注册：这 7 个完整日对上 7 天的每百访客注册数；最近 3 天里有没有哪天一边是 0 */
export async function convCheck(site, domain, tsite, { fresh = false } = {}) {
  const base = { key: 'conv', title: '访客 对 注册', from: ['Plausible', '站点库'] };
  if (!tsite) return [skip(base, 'Plausible 里没有这个站')];
  const [pl, db] = await Promise.all([
    trafficStats({ site: domain, metric: 'overview', days: 15, fresh }),
    siteStats({ site, metric: 'overview', days: 15, fresh }),
  ]);
  const P = (pl.rows || []).slice(0, -1).slice(-14);
  const D = (db.rows || []).slice(0, -1).slice(-14);
  if (P.length < 14 || D.length < 14) return [skip(base, '不到两周的数，比不了')];
  const out = [];
  // 一天里一边是 0：统计脚本掉了，或者注册坏了。两边分天的时区差 8 小时，0 对上几个还是看得出
  const pv = new Map(P.map((r) => [r.day, Number(r.visitors) || 0]));
  const before = D.slice(0, -3);
  const avgS = sum(before, 'signups') / before.length;
  const avgV = P.slice(0, -3).reduce((a, r) => a + (Number(r.visitors) || 0), 0) / Math.max(1, P.length - 3);
  for (const r of D.slice(-3)) {
    const v = pv.get(r.day);
    const s = Number(r.signups) || 0;
    if (v === 0 && s >= 3) {
      out.push({ ...base, key: `conv:${r.day}`, status: 'doubt', strength: 'strong', window: { from: r.day, to: r.day }, headline: `${md(r.day)} Plausible 一个访客都没记到，库里却有 ${s} 个注册`, detail: '统计脚本那天多半没加载（部署时漏了、域名改了、脚本地址被挡）。打开网站看一下页面源码里还有没有 Plausible 的脚本。', facts: [{ label: 'Plausible 访客', value: 0 }, { label: '注册', value: s }] });
    } else if (s === 0 && avgS >= 5 && v >= avgV * 0.5) {
      out.push({ ...base, key: `conv:${r.day}`, status: 'doubt', strength: 'strong', window: { from: r.day, to: r.day }, headline: `${md(r.day)} 一个注册都没有，访客照常 ${fmt(v)}`, detail: `前些天平均每天 ${avgS.toFixed(1)} 个注册。注册或登录多半坏了（OAuth 回调、邮件发不出去、按钮报错），自己去注册一次试试。`, facts: [{ label: '访客', value: v }, { label: '注册', value: 0 }, { label: '前些天日均注册', value: Number(avgS.toFixed(1)) }] });
    }
  }
  const v0 = sum(P.slice(0, 7), 'visitors');
  const v1 = sum(P.slice(7), 'visitors');
  const s0 = sum(D.slice(0, 7), 'signups');
  const s1 = sum(D.slice(7), 'signups');
  const from = P[7].day;
  const to = P.at(-1).day;
  const facts = [
    { label: '访客', value: v1, prev: v0 },
    { label: '注册', value: s1, prev: s0 },
  ];
  const week = { ...base, window: { from, to, prev_from: P[0].day, prev_to: P[6].day, note: 'Plausible 按站点时区，库里按 UTC 分天' }, facts };
  if (s0 < 10 || v0 < 100) {
    out.push(skip(week, !v0 && !s0 ? `上 7 天（${span(P[0].day, P[6].day)}）两边都是 0，多半是刚上线，满两周再比` : `上 7 天访客 ${fmt(v0)}、注册 ${fmt(s0)}，量太少比不出来`));
    return out;
  }
  const r0 = s0 / v0;
  const r1 = v1 ? s1 / v1 : 0;
  const expect = v1 * r0;
  const z = expect > 0 ? (expect - s1) / Math.sqrt(expect) : 0;
  facts.push({ label: '每百访客注册', value: `${(r1 * 100).toFixed(1)}`, prev: `${(r0 * 100).toFixed(1)}`, text: true });
  if (expect >= 10 && s1 < expect * 0.7 && z >= 3) {
    out.push({
      ...week,
      status: 'doubt',
      strength: z >= 5 ? 'strong' : 'medium',
      headline: `访客${change(v1, v0) || '差不多'}，注册${change(s1, s0) || '差不多'}：每百访客的注册从 ${(r0 * 100).toFixed(1)} 掉到 ${(r1 * 100).toFixed(1)}`,
      detail: `照上 7 天的转化，${span(from, to)} 该有约 ${fmt(Math.round(expect))} 个注册，实际 ${fmt(s1)} 个，差得超出了正常波动。可能是注册流程出了问题，也可能多出来的访客本来就不注册（爬虫、刷量、换了来源）。先看访客流向里哪个来源的注册少了。`,
    });
  } else {
    out.push({ ...week, status: 'ok', headline: `对得上：每百访客的注册 ${(r0 * 100).toFixed(1)} → ${(r1 * 100).toFixed(1)}，在正常波动里` });
  }
  return out;
}

/** 注册的人里多少发起过生成；某个来源明显比别的来源少的单列 */
export async function activationCheck(site, { fresh = false } = {}) {
  const base = { key: 'activation', title: '注册 对 生成', from: ['站点库'], window: { days: 7, note: '最近 7 天加今天注册的人（UTC），生成不限时间' } };
  const src = await optionalStats({ site, metric: 'sources', days: 8, fresh });
  if (src.error) return [skip(base, src.missing ? '这个站还没装注册来源，算不了注册的人后来有没有生成' : src.error)];
  const rows = src.rows || [];
  const S = sum(rows, 'signups');
  const G = sum(rows, 'generators');
  if (S < 20) return [skip(base, `这几天注册 ${S} 个，太少看不出来`)];
  const rate = G / S;
  const facts = [{ label: '注册', value: S }, { label: '生成过', value: G }, { label: '生成率', value: pct(rate), text: true }];
  const out = [];
  if (rate < 0.4) {
    out.push({
      ...base,
      facts,
      status: 'doubt',
      strength: S >= 50 && rate < 0.3 ? 'strong' : 'medium',
      headline: `注册的 ${fmt(S)} 人里只有 ${pct(rate)} 生成过，新用户卡在注册后`,
      detail: '可能是进来找不到生成入口、免费额度不够、第一个生成就失败了。看模型可用性和失败原因有没有偏高的，再自己用新账号走一遍。',
    });
  } else {
    out.push({ ...base, facts, status: 'ok', headline: `对得上：注册的 ${fmt(S)} 人里 ${pct(rate)} 生成过` });
  }
  // 按来源：有 20 个注册以上、生成率不到其余来源一半的
  const by = new Map();
  for (const r of rows) {
    const name = signupSource(r);
    if (name === UNKNOWN) continue;
    const x = by.get(name) || { signups: 0, generators: 0 };
    x.signups += Number(r.signups) || 0;
    x.generators += Number(r.generators) || 0;
    by.set(name, x);
  }
  const known = [...by.values()].reduce((a, x) => ({ signups: a.signups + x.signups, generators: a.generators + x.generators }), { signups: 0, generators: 0 });
  for (const [name, x] of by) {
    if (x.signups < 20) continue;
    const rest = { signups: known.signups - x.signups, generators: known.generators - x.generators };
    if (rest.signups < 20) continue;
    const a = x.generators / x.signups;
    const b = rest.generators / rest.signups;
    if (a < b * 0.5 && b - a >= 0.2) {
      out.push({
        ...base,
        key: `activation:${name}`,
        status: 'doubt',
        strength: 'medium',
        headline: `从 ${name} 来的 ${fmt(x.signups)} 个注册只有 ${pct(a)} 生成过，别的来源 ${pct(b)}`,
        detail: '可能是刷的注册，或者这个来源的人落地的页面没把他们带到生成。看注册来源里这个来源落在哪些页面。',
        facts: [{ label: `${name} 注册`, value: x.signups }, { label: '生成过', value: x.generators }, { label: '别的来源生成率', value: pct(b), text: true }],
      });
    }
  }
  return out;
}

/** 已发出的外链近 90 天（或发出以来）有没有带来访客 */
export async function backlinkCheck(domain, tsite, { fresh = false } = {}) {
  const base = { key: 'backlinks', title: '买的外链 对 Plausible 的引荐站', from: ['外链库', 'Plausible'] };
  if (!domain) return skip(base, '站点档案里没有它的域名');
  const items = listBacklinks({ site: domain, view: 'published' }).items;
  if (!items.length) return skip(base, '没有给这个站买过已发出的外链');
  if (!tsite) return skip(base, 'Plausible 里没有这个站');
  const today = dayIn(tsite.timezone || 'UTC');
  const first = items.map((x) => x.published_at).filter(Boolean).sort()[0] || shiftDay(today, -89);
  const from = first > shiftDay(today, -89) ? first : shiftDay(today, -89);
  // 一个发布站一行：文章可能发在子域名上，文章地址的域名也认
  const media = new Map();
  for (const x of items) {
    const m = String(x.media || '').toLowerCase().replace(/^www\./, '');
    if (!m) continue;
    const e = media.get(m) || { name: m, hosts: new Set([m]), ids: [], visitors: 0, indexed: false, unindexed: false };
    const h = host(x.article_url);
    if (h) e.hosts.add(h);
    e.ids.push(x.id);
    if (x.index?.state === 'yes') e.indexed = true;
    else if (x.index?.state === 'no') e.unindexed = true;
    media.set(m, e);
  }
  const names = [...new Set([...media.values()].flatMap((e) => [...e.hosts]))];
  const seen = new Map();
  for (let i = 0; i < names.length; i += 10) {
    const rows = (await trafficBreakdown(domain, { period: 'custom', from, to: today, property: 'referrer', filters: [['is', 'referrer', names.slice(i, i + 10)]], limit: 50, fresh })).rows || [];
    for (const r of rows) seen.set(r.name, (seen.get(r.name) || 0) + (Number(r.visitors) || 0));
  }
  for (const e of media.values()) e.visitors = [...e.hosts].reduce((a, h) => a + (seen.get(h) || 0), 0);
  const list = [...media.values()].sort((a, b) => b.visitors - a.visitors || a.name.localeCompare(b.name));
  const zero = list.filter((e) => !e.visitors);
  // 没人点过来、Google 也没收录（这个站上的每一条都没收）：多半没起作用
  const dead = zero.filter((e) => e.unindexed && !e.indexed);
  const out = {
    ...base,
    window: { from, to: today, note: '近 90 天，发出得晚的从最早那条发出算起' },
    facts: list.map((e) => ({ label: `${e.name}${e.unindexed && !e.indexed ? '（没收录）' : ''}`, value: e.visitors, ids: e.ids })),
    links: [{ label: '外链页', href: `#/links?s=${encodeURIComponent(domain)}&v=published` }],
  };
  if (!zero.length) return { ...out, status: 'ok', headline: `对得上：${list.length} 个发布站都带来过访客` };
  const all = zero.length === list.length;
  return {
    ...out,
    status: 'doubt',
    strength: (all && list.length >= 3) || dead.length ? 'medium' : 'weak',
    headline: `${all ? `买的 ${list.length} 个发布站，${span(from, today)} 一个访客都没带来` : `买的 ${list.length} 个发布站里 ${zero.length} 个 ${span(from, today)} 没带来过访客`}${dead.length ? `，其中 ${dead.map((e) => e.name).join('、')} Google 也没收录` : ''}`,
    detail: '外链主要是给 Google 看的，没人点过来不一定有问题；没带来访客、Google 也没收录的，多半没起作用。收录和链接还在不在，在外链页看。',
  };
}

/** 一个站的全部疑点：对不上的按证据强弱排在前面，再是对得上的，最后是没法查的 */
export async function siteDoubts(site, domain, { fresh = false } = {}) {
  const key = `${site}|${domain || ''}`;
  const hit = memo.get(key);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.value;
  const tsite = domain ? (await listTrafficSites({ fresh }).catch(() => [])).find((x) => x.domain === domain) || null : null;
  const guard = (key, title, p) => p.catch((e) => ({ key, title, status: 'skip', why: `没查成：${e.message}` }));
  const parts = await Promise.all([
    guard('gsc', 'GSC 点击 对 Plausible 的 Google 访客', gscCheck(domain, tsite, { fresh })),
    guard('conv', '访客 对 注册', convCheck(site, domain, tsite, { fresh })),
    guard('activation', '注册 对 生成', activationCheck(site, { fresh })),
    guard('backlinks', '买的外链 对 Plausible 的引荐站', backlinkCheck(domain, tsite, { fresh })),
  ]);
  const order = { doubt: 0, ok: 1, skip: 2 };
  const items = parts.flat().sort((a, b) => order[a.status] - order[b.status] || (RANK[a.strength] ?? 3) - (RANK[b.strength] ?? 3));
  const value = { site, domain, checked_at: new Date().toISOString(), items, counts: { doubt: items.filter((x) => x.status === 'doubt').length, ok: items.filter((x) => x.status === 'ok').length, skip: items.filter((x) => x.status === 'skip').length } };
  memo.set(key, { at: Date.now(), value });
  return value;
}

// ---------- 给 Agent 看的文字 ----------

const factText = (f) => `${f.label} ${f.text ? f.value : fmt(f.value)}${f.prev !== undefined ? `（上 7 天 ${f.text ? f.prev : fmt(f.prev)}）` : ''}`;
const windowText = (w) => (!w ? '' : w.from ? `${w.from}${w.to && w.to !== w.from ? ` ~ ${w.to}` : ''}${w.prev_from ? `，和 ${w.prev_from} ~ ${w.prev_to} 比` : ''}${w.note ? `；${w.note}` : ''}` : w.note || '');

export function doubtsText(out) {
  const head = `网站 ${out.site}${out.domain ? `（${out.domain}）` : ''} · 疑点（几份数据互相对一对，代码算的）`;
  const lines = [head, `对不上 ${out.counts.doubt} 项，对得上 ${out.counts.ok} 项，没法查 ${out.counts.skip} 项`];
  for (const x of out.items) {
    if (x.status === 'doubt') {
      lines.push('', `【对不上 · ${STRENGTH_CN[x.strength]}】${x.headline}`, `  比的是：${x.title}（${x.from.join(' 和 ')}）${x.window ? `；${windowText(x.window)}` : ''}`);
      if (x.facts?.length) lines.push(`  数：${x.facts.map(factText).join('，')}`);
      lines.push(`  ${x.detail}`);
    } else if (x.status === 'ok') {
      lines.push('', `【对得上】${x.title}：${x.headline.replace(/^对得上：/, '')}`);
    } else {
      lines.push('', `【没法查】${x.title}：${x.why}`);
    }
  }
  lines.push('', '说明：证据强 = 量够、差得远，基本可以确定有问题；证据一般 = 值得去看一眼；证据弱 = 知道就行。这是线索不是结论，原因要去对应的页面确认。');
  return lines.join('\n');
}

export async function doubtsTool({ site } = {}) {
  const { name, domain } = await resolveStatsSite(site);
  return doubtsText(await siteDoubts(name, domain));
}
