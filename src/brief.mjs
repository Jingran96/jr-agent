// 站点简报：“这周最该知道的事”。
// 代码先把一个站这一周的数整理成一条条事实，每条带编号、来源、证据强弱（代码按样本量和变化幅度算的，见 strength*）；
// 模型只从里面挑最该知道的几件、说成人话，必须引用事实编号。代码再把关（checkBrief）：
// - 引用了不存在的编号的删掉，一条都没引用对的整件删掉
// - 证据强弱取引用的事实里最强的，模型不能自己定
// - 句子里的数字在引用的事实里找不到的，标出来（页面上写“这几个数在依据里找不到”）
// 不在打开页面时调模型：点了“生成”才跑（用复盘的模型），结果按站按天存在 data/briefs/<站>/<日期>.json，再打开直接看存的。
import fs from 'node:fs';
import path from 'node:path';
import { DATA, config, localDate } from './config.mjs';
import { runJson } from './ai.mjs';
import { siteReport } from './sites.mjs';
import { listTrafficSites, splitTraffic, trafficStats } from './traffic.mjs';
import { gscSite, gscTable } from './gsc.mjs';
import { siteFlow, UNKNOWN } from './flow.mjs';
import { siteDoubts } from './doubts.mjs';

const RANK = { strong: 3, medium: 2, weak: 1 };
const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const pct = (x, d = 0) => `${(x * 100).toFixed(d)}%`;
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const shiftDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const delta = (now, prev) => (!prev ? (now ? '前 7 天是 0' : '持平') : Math.abs(now - prev) / prev < 0.005 ? '持平' : `${now >= prev ? '+' : '−'}${Math.round((Math.abs(now - prev) / prev) * 100)}%`);

/** 两个计数比涨跌：泊松近似，z = 差 ÷ √(两边相加)。量小的变化再大也只算弱 */
export function strengthCount(now, prev) {
  const z = Math.abs(now - prev) / Math.sqrt(Math.max(1, now + prev));
  const rel = prev ? Math.abs(now - prev) / prev : now ? 1 : 0;
  if (z >= 4 && rel >= 0.2) return 'strong';
  if (z >= 2.5 && rel >= 0.1) return 'medium';
  return 'weak';
}
/** 比例差几个百分点：分母（次数）够大、差得多才算强 */
export function strengthRate(now, prev, n) {
  const pp = Math.abs(now - prev) * 100;
  if (n >= 200 && pp >= 5) return 'strong';
  if (n >= 50 && pp >= 3) return 'medium';
  return 'weak';
}
/** 只是一个水平（没有比较）：样本越大越可信 */
export const strengthSize = (n) => (n >= 100 ? 'strong' : n >= 30 ? 'medium' : 'weak');

/**
 * 一个站这一周的事实。每条 { id, source, text, strength }，text 里的数字就是页面上能核对的数。
 * 读不到的部分跳过，在 gaps 里写明（模型知道哪些没看到，不会说“没有问题”）
 */
export async function briefFacts(site, domain, { fresh = false } = {}) {
  const facts = [];
  const gaps = [];
  const add = (source, text, strength) => facts.push({ id: `F${facts.length + 1}`, source, text, strength });
  const tsite = domain ? (await listTrafficSites({ fresh }).catch(() => [])).find((x) => x.domain === domain) || null : null;
  const [rep, tr, flow, doubts, gsc] = await Promise.all([
    siteReport(site, { days: 7, fresh }).catch((e) => ({ error: e.message })),
    tsite ? trafficStats({ site: domain, metric: 'overview', days: 15, fresh }).catch((e) => ({ error: e.message })) : { error: domain ? 'Plausible 里没有这个站' : '站点档案里没有域名' },
    siteFlow(site, domain, { days: 7, fresh }).catch((e) => ({ error: e.message })),
    siteDoubts(site, domain, { fresh }).catch((e) => ({ error: e.message })),
    domain ? gscWeek(domain).catch((e) => ({ error: e.message })) : { error: '站点档案里没有域名' },
  ]);

  // 业务库（UTC 分天）：最近 7 个完整日对前 7 天
  if (rep.error) gaps.push(`站点库读不到：${rep.error}`);
  else if (rep.prev && rep.rows.length) {
    const win = `${md(rep.rows[0].day)}–${md(rep.rows.at(-1).day)}（UTC）`;
    const n = rep.now;
    const p = rep.prev;
    add('站点库', `最近 7 个完整日 ${win} 注册 ${fmt(n.signups)}，前 7 天 ${fmt(p.signups)}（${delta(n.signups, p.signups)}）`, strengthCount(n.signups, p.signups));
    add('站点库', `同期成功生成 ${fmt(n.generations)}，前 7 天 ${fmt(p.generations)}（${delta(n.generations, p.generations)}）`, strengthCount(n.generations, p.generations));
    add('站点库', `同期已付订单 ${fmt(n.paid_payments)}，前 7 天 ${fmt(p.paid_payments)}（${delta(n.paid_payments, p.paid_payments)}）`, strengthCount(n.paid_payments, p.paid_payments));
    add('站点库', `同期活跃用户日均 ${fmt(n.active_avg)}，前 7 天日均 ${fmt(p.active_avg)}（${delta(n.active_avg, p.active_avg)}）`, strengthCount(n.active_avg * 7, p.active_avg * 7) === 'strong' ? 'medium' : 'weak');
    if (n.success_rate !== null && p.success_rate !== null) {
      add('站点库', `同期生成成功率 ${pct(n.success_rate, 1)}，前 7 天 ${pct(p.success_rate, 1)}（共 ${fmt(n.usage_count)} 个任务）`, strengthRate(n.success_rate, p.success_rate, n.usage_count));
    }
  } else gaps.push('站点库不满两周，没法和前 7 天比');

  // 模型失败率：这 7 天失败率高（≥15%、失败 ≥10 个）或者比前 7 天高出 5 个百分点以上的
  if (!rep.error && rep.health?.models) {
    for (const m of rep.health.models) {
      const done = m.now.completed + m.now.failed;
      if (!done || m.now.fail_rate === null) continue;
      const prev = m.prev && m.prev.fail_rate !== null ? m.prev.fail_rate : null;
      const high = m.now.fail_rate >= 0.15 && m.now.failed >= 10;
      const up = prev !== null && m.now.fail_rate - prev >= 0.05 && done >= 50;
      if (!high && !up) continue;
      // 涨上来的按涨了多少算强弱；一直这么高的按失败了多少个算（“失败率高”这件事有多可信）
      add('站点库', `模型 ${m.model} 最近 7 天失败率 ${pct(m.now.fail_rate)}（失败 ${fmt(m.now.failed)} / 完成加失败 ${fmt(done)}）${prev !== null ? `，前 7 天 ${pct(prev)}` : ''}`, up ? strengthRate(m.now.fail_rate, prev, done) : strengthSize(m.now.failed));
    }
  }
  if (!rep.error && rep.fails?.kinds?.length && rep.fails.total) {
    const top = rep.fails.kinds.filter((k) => k.tasks).slice(0, 2);
    for (const k of top) add('站点库', `失败的任务里“${k.label}”${fmt(k.tasks)} 个，占 ${pct(k.tasks / rep.fails.total)}（这 7 天加今天共失败 ${fmt(rep.fails.total)} 个）`, strengthSize(k.tasks));
  }

  // Plausible（站点时区分天）
  if (tr.error) gaps.push(`Plausible 读不到：${tr.error}`);
  else {
    const t = splitTraffic(tr.rows || [], 7);
    if (t.prev && t.rows.length) {
      const win = `${md(t.rows[0].day)}–${md(t.rows.at(-1).day)}（${tr.timezone || 'UTC'}）`;
      add('Plausible', `最近 7 个完整日 ${win} 访客 ${fmt(t.now.visitors_days)}，前 7 天 ${fmt(t.prev.visitors_days)}（${delta(t.now.visitors_days, t.prev.visitors_days)}）`, strengthCount(t.now.visitors_days, t.prev.visitors_days));
      if (t.now.bounce_rate !== null && t.prev.bounce_rate !== null) add('Plausible', `同期跳出率 ${pct(t.now.bounce_rate)}，前 7 天 ${pct(t.prev.bounce_rate)}`, strengthRate(t.now.bounce_rate, t.prev.bounce_rate, t.now.visits));
    } else gaps.push('Plausible 不满两周，没法和前 7 天比');
  }

  // 访客流向：前几个来源从访客到付钱（7 天加今天）
  if (flow.error) gaps.push(`访客流向读不到：${flow.error}`);
  else {
    const has = { tr: !flow.traffic?.error, su: !flow.signups?.error };
    if (!has.su) gaps.push('这个站没装注册来源，看不到每个来源的注册和付费');
    const rows = flow.rows.filter((r) => r.name !== UNKNOWN).slice(0, 5);
    for (const r of rows) {
      const parts = [];
      if (has.tr) parts.push(`访客 ${fmt(r.visitors)}`);
      if (has.su) parts.push(`注册 ${fmt(r.signups)}`, `生成过 ${fmt(r.generators)}`, `付过钱 ${fmt(r.payers)}`, `收入 $${(r.revenue_cents / 100).toFixed(2)}`);
      if (!r.visitors && !r.signups) continue;
      add('访客流向', `最近 7 天加今天，来源 ${r.name}：${parts.join('，')}`, strengthSize(Math.max(r.visitors, r.signups)));
    }
    const unk = flow.rows.find((r) => r.name === UNKNOWN);
    if (unk?.signups) add('访客流向', `同期有 ${fmt(unk.signups)} 个注册没记到来源（开始记以前注册的，或注册时没带上来源 cookie）`, 'strong');
    if (has.tr && flow.total) add('访客流向', `同期全部来源访客 ${fmt(flow.total.visitors)}${has.su ? `，注册 ${fmt(flow.total.signups)}，付过钱 ${fmt(flow.total.payers)}，这些注册带来的收入 $${(flow.total.revenue_cents / 100).toFixed(2)}` : ''}`, 'strong');
  }

  // GSC（太平洋时间分天，最后两三天还在补数，用补完的 7 天）
  if (gsc.error) gaps.push(`GSC 读不到：${gsc.error}`);
  else {
    const win = `${md(gsc.from)}–${md(gsc.to)}`;
    add('GSC', `GSC 补完数的 7 天 ${win} 点击 ${fmt(gsc.now.clicks)}，前 7 天 ${fmt(gsc.prev.clicks)}（${delta(gsc.now.clicks, gsc.prev.clicks)}）；展示 ${fmt(gsc.now.impressions)}，前 7 天 ${fmt(gsc.prev.impressions)}（${delta(gsc.now.impressions, gsc.prev.impressions)}）`, strengthCount(gsc.now.clicks, gsc.prev.clicks));
    if (gsc.top.length) add('GSC', `同期点击最多的词：${gsc.top.map((q) => `“${q.key}”${fmt(q.clicks)} 次`).join('、')}`, strengthSize(gsc.top[0].clicks));
  }

  // 疑点：代码对出来的不对劲，强弱照搬
  if (doubts.error) gaps.push(`疑点没查成：${doubts.error}`);
  else {
    for (const d of doubts.items.filter((x) => x.status === 'doubt')) add('疑点', `${d.headline}（${d.title}）`, d.strength);
    const ok = doubts.items.filter((x) => x.status === 'ok').map((x) => x.title);
    if (ok.length) add('疑点', `对得上、没发现问题的：${ok.join('；')}`, 'medium');
  }
  return { facts, gaps };
}

/** GSC 补完数的最近 7 天和前 7 天，点击最多的 3 个词 */
export async function gscWeek(domain) {
  const g = await gscSite({ site: domain, range: '7d' });
  if (!g.available) throw new Error(g.reason || '读不到 GSC 归档');
  const to = g.incomplete_from ? shiftDay(g.incomplete_from, -1) : g.to;
  const from = shiftDay(to, -6);
  const w = await gscSite({ site: domain, range: 'custom', from, to, cmp: true });
  const t = await gscTable({ site: domain, range: 'custom', from, to, dim: 'query', limit: 10 });
  // 每天的走势（前 7 天 + 这 7 天），站点全景画小柱图用
  const day = (x) => ({ day: x.t, clicks: x.clicks, impressions: x.impressions });
  return { from, to, now: w.now, prev: w.prev, top: (t.rows || []).filter((r) => r.clicks > 0).slice(0, 3), days: [...(w.prev_series || []), ...(w.series || [])].map(day) };
}

export const BRIEF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'items'],
  properties: {
    headline: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'why', 'next', 'facts'],
        properties: {
          title: { type: 'string' },
          why: { type: 'string' },
          next: { type: ['string', 'null'] },
          facts: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
};

export function briefPrompt(site, domain, { facts, gaps }) {
  return `你在帮一个做 AI 工具站的独立开发者看他的网站 ${domain || site} 这一周的数据。下面是代码整理好的事实，每条有编号、来源和证据强弱（代码按样本量和变化幅度算的，不用你重新判断）。

挑出这周最该知道的 1 到 3 件事。没有值得说的就少写，不要凑数。每件：
- title：一句话结论，25 个字以内
- why：为什么这么说，1 到 2 句。数字只能用下面事实里出现过的，原样照抄，不要自己算新的比例或差值
- next：建议下一步具体做什么（去哪个页面看什么、改什么），没有就写 null
- facts：这件事依据的事实编号，至少一个，只写真的用到的

先后：证据强的问题（尤其“疑点”里证据强的，一定要提）> 证据强或一般的明显变化 > 机会。证据弱的只能说“可能”“留意”，不能写成确定的结论。不要猜原因以外的事，不要提事实里没有的数据。
headline：一句话总结这周，30 个字以内。

事实：
${facts.map((f) => `${f.id}【${f.source} · ${{ strong: '证据强', medium: '证据一般', weak: '证据弱' }[f.strength]}】${f.text}`).join('\n')}
${gaps.length ? `\n没看到的（不要说这些方面没问题）：\n${gaps.map((g) => `- ${g}`).join('\n')}` : ''}`;
}

// 句子里的数：带千分位、小数、百分号的都算；一位数（“1 到 3 件”这种）不查
const numbersIn = (s) => [...String(s || '').matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?%?|\d+(?:\.\d+)?%?/g)].map((m) => m[0]).filter((n) => n.replace(/[,.%]/g, '').length >= 2 || n.endsWith('%'));
const norm = (n) => n.replace(/,/g, '');

/** 代码把关：只留引用对了的事实，强弱取引用里最强的，句子里的数在依据里找不到的标出来 */
export function checkBrief(raw, facts) {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const items = [];
  for (const it of (raw?.items || []).slice(0, 3)) {
    const ids = [...new Set((it.facts || []).filter((id) => byId.has(id)))];
    if (!ids.length) continue;
    const cited = ids.map((id) => byId.get(id));
    const pool = new Set(cited.flatMap((f) => numbersIn(f.text).map(norm)));
    const unverified = [...new Set(numbersIn(`${it.title} ${it.why} ${it.next || ''}`).map(norm).filter((n) => !pool.has(n)))];
    const strength = cited.reduce((a, f) => (RANK[f.strength] > RANK[a] ? f.strength : a), 'weak');
    items.push({ title: String(it.title || '').slice(0, 200), why: String(it.why || '').slice(0, 600), next: it.next ? String(it.next).slice(0, 400) : null, facts: ids, strength, unverified });
  }
  return { headline: String(raw?.headline || '').slice(0, 200), items };
}

// ---------- 存取和任务 ----------

const isSite = (s) => typeof s === 'string' && /^[\w.-]{1,60}$/.test(s);
const briefDir = (site) => {
  if (!isSite(site)) throw Object.assign(new Error('站点名不对'), { status: 400 });
  return path.join(DATA, 'briefs', site);
};

/** 这个站最近一次的简报（不一定是今天的） */
export function latestBrief(site) {
  try {
    const dir = briefDir(site);
    const f = fs.readdirSync(dir).filter((x) => /^\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().pop();
    return f ? JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) : null;
  } catch (e) {
    if (e.status) throw e;
    return null;
  }
}

/** 生成一份：整理事实 → 问模型 → 把关 → 存成当天的（同一天再生成会盖掉） */
export async function generateBrief(site, domain, { run = runJson } = {}) {
  const cfg = config().review;
  const pack = await briefFacts(site, domain);
  if (!pack.facts.length) throw new Error(`这个站一条事实都没整理出来：${pack.gaps.join('；') || '没有数据'}`);
  const { data, usage, ms } = await run({ prompt: briefPrompt(site, domain, pack), schema: BRIEF_SCHEMA, model: cfg.model, effort: cfg.effort, timeoutMs: 300_000 });
  const out = { site, domain, date: localDate(), generated_at: new Date().toISOString(), model: cfg.model, usage, ms, ...checkBrief(data, pack.facts), facts: pack.facts, gaps: pack.gaps };
  const dir = briefDir(site);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${out.date}.json`), JSON.stringify(out, null, 1));
  return out;
}

const jobs = new Map(); // 站 -> { running, error, startedAt }

/** 页面用：最近一次的简报，和这个站是不是正在生成 */
export function briefState(site) {
  const j = jobs.get(site) || {};
  return { brief: latestBrief(site), today: localDate(), running: !!j.running, started_at: j.startedAt || null, error: j.error || null };
}

/** 点了“生成”：已经在跑就不重复跑 */
export function startBrief(site, domain, opts = {}) {
  briefDir(site);
  if (jobs.get(site)?.running) return briefState(site);
  const job = { running: true, error: null, startedAt: new Date().toISOString() };
  jobs.set(site, job);
  generateBrief(site, domain, opts)
    .catch((e) => {
      job.error = e.message;
    })
    .finally(() => {
      job.running = false;
    });
  return briefState(site);
}
