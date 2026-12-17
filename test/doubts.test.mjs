// 疑点：GSC、Plausible、业务库、外链库互相对。全是临时目录里的假脚本和自己建的 SQLite，不连真实的服务
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-doubts-'));
const shift = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const utcToday = new Date().toISOString().slice(0, 10);

// 假 Plausible：shop.com 每天 100 个访客，Google 来的 300 个（GSC 才 14 次点击，多出来的不是搜索）；
// low.com 前天一个访客都没有（统计掉了），Google 来的只有 20 个（GSC 140 次点击）
const TRAFFIC = path.join(tmp, 'plausible.mjs');
fs.writeFileSync(TRAFFIC, `
const argv = process.argv.slice(2);
const opt = (k) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : argv[argv.indexOf('--' + k) + 1]; };
if (argv.includes('--list')) { console.log('shop.com\\tAsia/Shanghai\\nlow.com\\tAsia/Shanghai'); process.exit(0); }
const site = opt('site'), metric = opt('metric');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
const day = (n) => new Date(Date.parse(today + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);
const out = { site, metric, timezone: 'Asia/Shanghai' };
if (metric === 'overview') {
  const n = Number(opt('days'));
  out.rows = Array.from({ length: n }, (_, i) => { const k = n - 1 - i; const v = site === 'low.com' && k === 2 ? 0 : 100; return { day: day(k), visitors: v, visits: v, pageviews: v, bounce_rate: 40, visit_duration: 60 }; });
} else if (metric === 'breakdown') {
  const f = opt('filters') || '';
  if (f.includes('"source",["Google"]')) out.rows = site === 'shop.com'
    ? [{ name: 'google.com', visitors: 300, visits: 300, bounce_rate: 40 }, { name: 'accounts.google.com', visitors: 20, visits: 20, bounce_rate: 40 }]
    : [{ name: 'google.com', visitors: 20, visits: 20, bounce_rate: 40 }];
  else if (f.includes('"referrer",[')) out.rows = f.includes('techbullion.com') ? [{ name: 'techbullion.com', visitors: 6, visits: 6, bounce_rate: 0 }] : [];
  else out.rows = [];
}
console.log(JSON.stringify(out));
`);

// 假业务库：shop 上 7 天每天 10 个注册，这 7 天每天 3 个（访客没变，注册掉了七成）；low 每天 5 个。
// shop 装了注册来源：chatgpt.com 来的 30 个只有 3 个生成过，Google 来的 40 个有 32 个；low 没装
const STATS = path.join(tmp, 'site-stats.mjs');
fs.writeFileSync(STATS, `
const argv = process.argv.slice(2);
const opt = (k) => argv[argv.indexOf('--' + k) + 1];
if (argv.includes('--list')) { console.log('shop\\tdb\\nlow\\tdb'); process.exit(0); }
const site = opt('site'), metric = opt('metric'), n = Number(opt('days'));
const today = new Date().toISOString().slice(0, 10);
const day = (k) => new Date(Date.parse(today + 'T00:00:00Z') - k * 864e5).toISOString().slice(0, 10);
const out = { site, metric, days: n, timezone: 'UTC', total: null };
if (metric === 'overview') {
  out.rows = Array.from({ length: n }, (_, i) => { const k = n - 1 - i; return { day: day(k), signups: site === 'low' ? 5 : k === 0 ? 1 : k <= 7 ? 3 : 10, active_users: 1, generations: 1, usage_count: 1, refund_count: 0, credits_used: 1, paid_payments: 0 }; });
} else if (metric === 'sources') {
  if (site === 'low') { console.error('查询失败（42883）：function stats_low.signup_sources(integer) does not exist\\\\n库里还没有注册来源统计的函数'); process.exit(1); }
  out.rows = [
    { source: 'chatgpt.com', landing_page: '/', referrer: '(none)', country: 'US', signups: 30, generators: 3, payers: 0, paid_orders: 0, revenue_cents: 0 },
    { source: '(none)', landing_page: '/', referrer: 'google.com', country: 'US', signups: 40, generators: 32, payers: 2, paid_orders: 2, revenue_cents: 2000 },
    { source: '(none)', landing_page: '(unknown)', referrer: '(none)', country: '(unknown)', signups: 5, generators: 0, payers: 0, paid_orders: 0, revenue_cents: 0 },
  ];
} else out.rows = [];
console.log(JSON.stringify(out));
`);

// GSC 归档：两个站最近 10 天。shop.com 每天 2 次点击，最后一天还在补数（incomplete）；low.com 每天 20 次
const GSC = path.join(tmp, 'gsc.sqlite');
{
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(GSC);
  db.exec(`create table site_daily (site text, date text, clicks integer, impressions integer, ctr real, position real);
    create table dim_daily (site text, date text, dim text, key text, clicks integer, impressions integer, ctr real, position real);
    create table runs (id integer primary key, started_at text, finished_at text, site text, from_date text, to_date text, rows integer, error text);
    create table site_meta (site text primary key, incomplete_date text, incomplete_hour text, hourly_at text, hourly_error text);`);
  const latest = shift(utcToday, -2);
  const ins = db.prepare('insert into site_daily values (?, ?, ?, ?, 0, 5)');
  for (let k = 0; k < 10; k++) {
    ins.run('shop.com', shift(latest, -k), 2, 100);
    ins.run('low.com', shift(latest, -k), 20, 500);
  }
  db.prepare('insert into site_meta (site, incomplete_date) values (?, ?)').run('shop.com', latest);
  db.prepare('insert into runs (started_at, finished_at) values (?, ?)').run('2026-11-29T00:00:00Z', '2026-11-29T00:01:00Z');
  db.close();
}

// 外链库：shop.com 买过两条，techbullion 有人点过来，ourcodeworld 没人点、Google 也没收
const BACKLINKS = path.join(tmp, 'backlinks.json');
fs.writeFileSync(BACKLINKS, JSON.stringify({ version: 1, items: [
  { id: 'B-0001', media: 'techbullion.com', site: 'shop.com', published_at: shift(utcToday, -30), article_url: 'https://techbullion.com/a', index: { state: 'yes' } },
  { id: 'B-0002', media: 'ourcodeworld.com', site: 'shop.com', published_at: shift(utcToday, -20), article_url: 'https://ourcodeworld.com/b', index: { state: 'no' } },
], offers: [], free: [], channels: [] }));

const SITES = path.join(tmp, 'sites.json');
fs.writeFileSync(SITES, JSON.stringify({ sites: [{ domain: 'shop.com', stats: 'shop', status: 'live' }, { domain: 'low.com', stats: 'low', status: 'live' }] }));
Object.assign(process.env, { JOT_TRAFFIC_STATS: TRAFFIC, JOT_SITE_STATS: STATS, JOT_GSC_DB: GSC, JOT_BACKLINKS: BACKLINKS, JOT_SITES: SITES, JOT_DATA: path.join(tmp, 'data') });

const { siteDoubts, doubtsText, doubtsTool } = await import('../src/doubts.mjs');
const pick = (out, key) => out.items.find((x) => x.key === key);

test('疑点：Google 来的比 GSC 点击多很多、注册掉了、某个来源的注册不生成、外链没人点，各列一条，带证据强弱', async () => {
  const out = await siteDoubts('shop', 'shop.com');
  const g = pick(out, 'gsc');
  assert.equal(g.status, 'doubt');
  assert.equal(g.strength, 'strong');
  // GSC 最后一天还在补数，用它前面的 7 天：7 × 2 = 14 次点击；Plausible 300（登录跳回来的 20 已扣）
  assert.equal(g.window.to, shift(utcToday, -3));
  assert.equal(g.window.from, shift(utcToday, -9));
  assert.deepEqual(g.facts.slice(0, 3).map((f) => f.value), [14, 300, 20]);
  assert.match(g.headline, /21\.4 倍/);
  assert.match(g.links[0].href, /^#\/traffic\/shop\.com\?period=custom&from=.+&f=/);

  const c = pick(out, 'conv');
  assert.equal(c.status, 'doubt', '访客照旧，注册从每天 10 个掉到 3 个');
  assert.equal(c.strength, 'strong');
  assert.match(c.headline, /访客差不多，注册−70%：每百访客的注册从 10\.0 掉到 3\.0/);

  assert.equal(pick(out, 'activation').status, 'ok', '整体 35 / 70 生成过，五成');
  const a = pick(out, 'activation:chatgpt.com');
  assert.equal(a.status, 'doubt');
  assert.match(a.headline, /从 chatgpt\.com 来的 30 个注册只有 10% 生成过，别的来源 80%/);

  const b = pick(out, 'backlinks');
  assert.equal(b.status, 'doubt');
  assert.equal(b.strength, 'medium', '没人点、Google 也没收的，证据比单是没人点强');
  assert.match(b.headline, /2 个发布站里 1 个 .* 没带来过访客，其中 ourcodeworld\.com Google 也没收录/);
  assert.deepEqual(b.facts.map((f) => [f.label, f.value]), [['techbullion.com', 6], ['ourcodeworld.com（没收录）', 0]]);

  // 排序：对不上的在前，证据强的在前
  assert.deepEqual(out.items.map((x) => x.status), ['doubt', 'doubt', 'doubt', 'doubt', 'ok']);
  assert.deepEqual(out.items.slice(0, 2).map((x) => x.strength), ['strong', 'strong']);
  assert.deepEqual(out.counts, { doubt: 4, ok: 1, skip: 0 });

  const txt = doubtsText(out);
  assert.match(txt, /对不上 4 项，对得上 1 项/);
  assert.match(txt, /【对不上 · 证据强】Plausible 的 Google 访客是 GSC 点击的 21\.4 倍/);
  assert.match(txt, /【对得上】注册 对 生成/);
});

test('疑点：统计掉了的那天单独列；Plausible 少记一大半；没装注册来源、没买外链的写明为什么没查', async () => {
  const out = await siteDoubts('low', 'low.com');
  const g = pick(out, 'gsc');
  assert.equal(g.status, 'doubt');
  assert.equal(g.strength, 'strong');
  assert.match(g.headline, /Plausible 只记到 GSC 点击的 14%/);
  const day = out.items.find((x) => x.key.startsWith('conv:'));
  assert.ok(day, '前天 Plausible 是 0，库里有 5 个注册');
  assert.equal(day.strength, 'strong');
  assert.match(day.headline, /Plausible 一个访客都没记到，库里却有 5 个注册/);
  assert.equal(pick(out, 'activation').status, 'skip');
  assert.match(pick(out, 'activation').why, /还没装注册来源/);
  assert.match(pick(out, 'backlinks').why, /没有给这个站买过/);

  // 档案里没有域名：要域名的几项都写明没法查，不报错
  const none = await siteDoubts('low', null, { fresh: true });
  assert.ok(none.items.filter((x) => x.key !== 'activation').every((x) => x.status === 'skip'));
  assert.match(pick(none, 'gsc').why, /域名/);

  // Agent 的工具：写域名也认
  assert.match(await doubtsTool({ site: 'low.com' }), /^网站 low（low\.com） · 疑点/);
  const { callTool } = await import('../src/lookup.mjs');
  assert.match(String(await callTool('site_stats', { site: 'shop', metric: 'doubts' })), /【对不上 · 证据强】/);
});

// ---------- 这周最该知道的事：代码整理事实、算强弱，模型的回答经过把关（模型换成假的） ----------

test('简报：两个计数比涨跌按泊松近似分强弱，量小的变化再大也是弱', async () => {
  const { strengthCount, strengthRate, strengthSize } = await import('../src/brief.mjs');
  assert.equal(strengthCount(200, 100), 'strong');
  assert.equal(strengthCount(150, 100), 'medium');
  assert.equal(strengthCount(12, 5), 'weak', '翻了一倍多，但只有十几个');
  assert.equal(strengthRate(0.2, 0.1, 500), 'strong');
  assert.equal(strengthRate(0.2, 0.1, 20), 'weak');
  assert.deepEqual([150, 40, 5].map(strengthSize), ['strong', 'medium', 'weak']);
});

test('简报：模型引用不存在的事实删掉，强弱取依据里最强的，句子里的数在依据里找不到的标出来', async () => {
  const { checkBrief } = await import('../src/brief.mjs');
  const facts = [
    { id: 'F1', source: '站点库', text: '注册 21，前 7 天 70（−70%）', strength: 'strong' },
    { id: 'F2', source: 'GSC', text: '点击 1,400，前 7 天 1,350', strength: 'weak' },
  ];
  const out = checkBrief({ headline: '注册掉了', items: [
    { title: '注册掉了 70%', why: '注册 21，前 7 天 70', next: null, facts: ['F1', 'F9'] },
    { title: '搜索稳住了', why: '点击 1400，比上周多 300 个', next: '看 GSC', facts: ['F2', 'F1'] },
    { title: '编的', why: '没有依据', next: null, facts: ['F7'] },
  ] }, facts);
  assert.equal(out.items.length, 2, '一条依据都没对上的整件删掉');
  assert.deepEqual(out.items[0].facts, ['F1']);
  assert.equal(out.items[0].strength, 'strong');
  assert.deepEqual(out.items[0].unverified, []);
  assert.deepEqual(out.items[1].unverified, ['300'], '1400 和 1,400 是同一个数；300 是模型自己算的');
  assert.equal(out.items[1].strength, 'strong', '依据里有一条强的');
});

test('简报：事实里带上疑点；生成一份存成当天的，正在生成时不重复跑', async () => {
  const { briefFacts, generateBrief, startBrief, briefState, latestBrief } = await import('../src/brief.mjs');
  const { facts, gaps } = await briefFacts('shop', 'shop.com');
  const text = facts.map((f) => `${f.id}【${f.source}·${f.strength}】${f.text}`).join('\n');
  assert.match(text, /【站点库·strong】最近 7 个完整日 .*注册 21，前 7 天 70（−70%）/);
  assert.match(text, /【Plausible·weak】最近 7 个完整日 .*访客 700，前 7 天 700（持平）/);
  assert.match(text, /【疑点·strong】Plausible 的 Google 访客是 GSC 点击的 21\.4 倍/);
  assert.match(text, /【访客流向·[a-z]+】最近 7 天加今天，来源 Google：访客 \d+，注册 40/);
  assert.ok(Array.isArray(gaps));

  let prompt = '';
  const fake = async (o) => {
    prompt = o.prompt;
    await new Promise((r) => setTimeout(r, 30));
    return { data: { headline: '注册掉了七成', items: [{ title: '注册少了 70%', why: '注册 21，前 7 天 70', next: '自己注册一次试试', facts: ['F1'] }] }, usage: { input_tokens: 1 }, ms: 30 };
  };
  const st = startBrief('shop', 'shop.com', { run: fake });
  assert.equal(st.running, true);
  assert.equal(startBrief('shop', 'shop.com', { run: fake }).started_at, st.started_at, '正在跑就不再起一个');
  for (let i = 0; i < 100 && briefState('shop').running; i++) await new Promise((r) => setTimeout(r, 20));
  const s = briefState('shop');
  assert.equal(s.running, false);
  assert.equal(s.error, null);
  assert.equal(s.brief.items[0].strength, 'strong');
  assert.equal(s.brief.date, s.today);
  assert.match(prompt, /F1【站点库 · 证据强】/);
  assert.match(prompt, /数字只能用下面事实里出现过的/);
  assert.equal(latestBrief('shop').generated_at, s.brief.generated_at);
  await assert.rejects(generateBrief('../x', null, { run: fake }));
  assert.equal(briefState('low').brief, null);
});
