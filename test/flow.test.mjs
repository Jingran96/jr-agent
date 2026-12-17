// 访客流向：Plausible 的来源接上库里的注册来源。两边都是临时目录里的假脚本，不连真实的 Plausible 和数据库
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-flow-'));
const CALLS = path.join(tmp, 'calls.log');

// 假 Plausible：shop.com 一个站；按来源给四行，按引荐站（筛选登录、付款跳回来的）给两行
const TRAFFIC = path.join(tmp, 'plausible.mjs');
fs.writeFileSync(TRAFFIC, `
import fs from 'node:fs';
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(CALLS)}, 'traffic ' + argv.join(' ') + '\\n');
const opt = (k) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : argv[argv.indexOf('--' + k) + 1]; };
if (argv.includes('--list')) { console.log('shop.com\\tAsia/Shanghai'); process.exit(0); }
const prop = opt('property');
let rows = [];
if (prop === 'source') rows = [
  { name: 'Google', visitors: 100, visits: 110, bounce_rate: 50, visit_duration: 60 },
  { name: 'chatgpt.com', visitors: 40, visits: 40, bounce_rate: 10, visit_duration: 200 },
  { name: 'Direct / None', visitors: 30, visits: 30, bounce_rate: 60, visit_duration: 30 },
  { name: 'checkout.stripe.com', visitors: 3, visits: 3, bounce_rate: 0, visit_duration: 900 },
];
if (prop === 'referrer') rows = [
  { name: 'accounts.google.com', visitors: 20, visits: 22, bounce_rate: 80, visit_duration: 10 },
  { name: 'checkout.stripe.com', visitors: 3, visits: 3, bounce_rate: 0, visit_duration: 900 },
];
console.log(JSON.stringify({ site: 'shop.com', rows }));
`);

// 假业务库：shop 装了注册来源，blog 没装（和真脚本一样报 42883）
const STATS = path.join(tmp, 'site-stats.mjs');
fs.writeFileSync(STATS, `
import fs from 'node:fs';
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(CALLS)}, 'stats ' + argv.join(' ') + '\\n');
const opt = (k) => argv[argv.indexOf('--' + k) + 1];
if (argv.includes('--list')) { console.log('shop\\tdb\\nblog\\tdb'); process.exit(0); }
const site = opt('site');
if (site === 'blog') { console.error('查询失败（42883）：function stats_blog.signup_sources(integer) does not exist\\\\n库里还没有注册来源统计的函数'); process.exit(1); }
const r = (source, landing_page, referrer, signups, generators, payers, revenue_cents) => ({ source, landing_page, referrer, country: 'US', signups, generators, payers, paid_orders: payers, revenue_cents });
console.log(JSON.stringify({ site, metric: opt('metric'), days: Number(opt('days')), rows: [
  r('chatgpt.com', '/a', '(none)', 10, 8, 2, 2000),
  r('(none)', '/', 'google.com', 4, 2, 1, 990),
  r('(none)', '/b', 'cn.bing.com', 1, 1, 0, 0),
  r('(none)', '/', '(none)', 3, 1, 0, 0),
  r('(none)', '(unknown)', '(none)', 7, 3, 1, 500),
  r('newsletter', '(unknown)', '(none)', 2, 1, 0, 0),
], total: null }));
`);

const SITES = path.join(tmp, 'sites.json');
fs.writeFileSync(SITES, JSON.stringify({ sites: [{ domain: 'shop.com', stats: 'shop', status: 'live' }, { domain: 'blog.com', stats: 'blog', status: 'live' }] }));
process.env.JOT_TRAFFIC_STATS = TRAFFIC;
process.env.JOT_SITE_STATS = STATS;
process.env.JOT_DATA = path.join(tmp, 'data');
process.env.JOT_SITES = SITES;

const calls = () => (fs.existsSync(CALLS) ? fs.readFileSync(CALLS, 'utf8').trim().split('\n') : []);
const { sourceName, signupSource, mergeFlow, siteFlow, flowText, flowTool, isAiSource, UNKNOWN, DIRECT } = await import('../src/flow.mjs');

test('来源名：引荐站换成 Plausible 的叫法，库里的注册按同样的规则归来源', () => {
  assert.deepEqual(['google.com', 'www.google.co.uk', 'cn.bing.com', 'm.baidu.com', 'search.yahoo.co.jp', 'yandex.ru', 'duckduckgo.com', 't.co', 'search.brave.com', 'WWW.Example.com', ''].map(sourceName),
    ['Google', 'Google', 'Bing', 'Baidu', 'Yahoo!', 'Yandex', 'DuckDuckGo', 'Twitter', 'search.brave.com', 'example.com', DIRECT]);
  assert.equal(signupSource({ source: 'chatgpt.com', landing_page: '(unknown)', referrer: '(none)' }), 'chatgpt.com', '有 utm 就用它，开始记以前的也认');
  assert.equal(signupSource({ source: '(none)', landing_page: '/x', referrer: 'google.com' }), 'Google');
  assert.equal(signupSource({ source: '(none)', landing_page: '/x', referrer: '(none)' }), DIRECT);
  assert.equal(signupSource({ source: '(none)', landing_page: '(unknown)', referrer: '(none)' }), UNKNOWN, '开始记以前、没带 utm 的分不出来');
  // 有的站没 utm 时把引荐站域名存进 utm_source：换成 Plausible 的叫法才对得上访客
  assert.deepEqual(['google.com', 'google.com.hk', 'cn.bing.com', 'duckduckgo.com', 'yandex.tm', 'google', 'chatgpt.com', 'sogou.com', 'toolify', 'l.meta.ai'].map((source) => signupSource({ source, landing_page: '(unknown)', referrer: '(none)' })),
    ['Google', 'Google', 'Bing', 'DuckDuckGo', 'Yandex', 'Google', 'chatgpt.com', 'sogou.com', 'toolify', 'l.meta.ai']);
});

test('AI 来源：chatgpt.com、perplexity.ai、claude.ai、www 开头的也认；Google、域名里带 ai 的普通站不算', () => {
  for (const n of ['chatgpt.com', 'ChatGPT', 'perplexity.ai', 'claude.ai', 'www.perplexity.ai', 'copilot.microsoft.com', 'chat.deepseek.com', 'doubao.com', 'grok.com']) assert.ok(isAiSource(n), n);
  for (const n of ['Google', 'gemini-ai.com', 'demo3d.ai', 'openai-tools.net', 'Direct / None', '', null]) assert.ok(!isAiSource(n), String(n));
});

test('合成一张表：减掉登录、付款跳回来的访问，跳出率按访问加权，对不上的照实列', () => {
  const traffic = [
    { name: 'Google', visitors: 100, visits: 110, bounce_rate: 50 },
    { name: 'checkout.stripe.com', visitors: 3, visits: 3, bounce_rate: 0 },
    { name: 'Direct / None', visitors: 30, visits: 30, bounce_rate: null },
  ];
  const returns = [{ name: 'accounts.google.com', visitors: 20, visits: 22, bounce_rate: 80 }, { name: 'checkout.stripe.com', visitors: 3, visits: 3, bounce_rate: 0 }];
  const { rows, total } = mergeFlow(traffic, [{ source: 'newsletter', landing_page: '/', referrer: '(none)', signups: 2, generators: 1, payers: 0, paid_orders: 0, revenue_cents: 0 }], returns);
  const g = rows.find((r) => r.name === 'Google');
  // 跳出的访问 55 − 17.6 = 37.4，剩 88 次访问 → 跳出率 0.425，没跳出 80 × 0.575 = 46
  assert.deepEqual([g.visitors, g.visits, Number(g.bounce_rate.toFixed(3)), g.engaged], [80, 88, 0.425, 46]);
  assert.ok(!rows.some((r) => r.name === 'checkout.stripe.com'), '付款跳回来的减完是 0，不列');
  const d = rows.find((r) => r.name === DIRECT);
  assert.deepEqual([d.bounce_rate, d.engaged], [null, 30], '没有跳出率就不估');
  assert.deepEqual(rows.map((r) => r.name), ['Google', DIRECT, 'newsletter'], '有访客的在前，只有注册的在后');
  assert.deepEqual([rows[2].traffic, rows[2].tracked, total.visitors, total.signups], [false, true, 110, 2]);
});

test('访客流向：两边接起来，给 Agent 的文字算好比例；没装注册来源的站只有访客那一半', async () => {
  const f = await siteFlow('shop', 'shop.com', { days: 7 });
  const made = calls();
  assert.ok(made.some((c) => c.startsWith('traffic ') && / --property source /.test(c) && !/--filters/.test(c)), '来源不带筛选（老接口的 != 多个值是反的）');
  assert.ok(made.some((c) => / --property referrer /.test(c) && c.includes('["is","referrer",[')), '跳回来的按引荐站单独查');
  assert.ok(made.includes('stats --site shop --metric sources --days 8 --json'), '注册是这 7 天加今天');
  assert.equal(f.traffic.timezone, 'Asia/Shanghai');
  assert.equal(f.traffic.to, new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()));
  assert.deepEqual(f.rows.map((r) => r.name), ['Google', 'chatgpt.com', DIRECT, 'newsletter', 'Bing', UNKNOWN]);
  const by = Object.fromEntries(f.rows.map((r) => [r.name, r]));
  assert.deepEqual([by.Google.visitors, by.Google.signups, by.Google.payers, by.Google.revenue_cents], [80, 4, 1, 990]);
  assert.deepEqual([by['chatgpt.com'].engaged, by['chatgpt.com'].signups, by['chatgpt.com'].revenue_cents], [36, 10, 2000]);
  assert.deepEqual([by[DIRECT].signups, by[UNKNOWN].signups, by[UNKNOWN].visitors], [3, 7, 0]);
  assert.deepEqual(f.returns.map((r) => [r.name, r.source]), [['accounts.google.com', 'Google'], ['checkout.stripe.com', 'checkout.stripe.com']]);
  assert.equal(f.total.signups, 27);

  const txt = flowText(f);
  assert.match(txt, /chatgpt\.com \| 40 \| 10\.0% \| 36 \| 10 \| 25\.0% \| 8 \| 2 \| 20\.0% \| \$20\.00/);
  assert.match(txt, /差 8 小时/);
  assert.match(txt, /accounts\.google\.com 20 人（算在 Google 里）/);
  assert.match(txt, /没记到来源/);

  const b = await siteFlow('blog', 'shop.com', { days: 7 });
  assert.equal(b.signups.missing, true);
  assert.equal(b.rows[0].signups, 0);
  const bt = flowText(b);
  assert.match(bt, /还没装注册来源/);
  assert.match(bt.split('\n').find((l) => l.startsWith('来源 |')), /^来源 \| 访客 \| 跳出率 \| 没跳出（估）$/, '没有的那一半不列，免得一排 0 当成真的没人');

  const none = await siteFlow('shop', null, { days: 7 });
  assert.match(none.traffic.error, /域名/);
  assert.match(flowText(none), /注册 \| 生成过/);
  await assert.rejects(siteFlow('shop', 'shop.com', { days: 5 }), (e) => e.status === 400);

  // Agent 的工具：站点名可以写域名，天数取最近的一档
  assert.match(await flowTool({ site: 'shop.com', days: 6 }), /^网站 shop（shop\.com） · 访客流向 · 最近 7 天加今天/);
  await assert.rejects(flowTool({ site: 'nope' }), /没有站点/);
  const { callTool } = await import('../src/lookup.mjs');
  assert.match(String(await callTool('site_stats', { site: 'shop', metric: 'flow', days: 30 })), /最近 30 天加今天/);
});
