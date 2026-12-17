// 站点全景：一个站在业务库、Plausible、GA4、GSC、Bing、外链、客服、项目各处的数收成一页。
// 全是临时目录里的假脚本和自己建的 SQLite，不连真实的服务；GA4 脚本、Bing 和邮件归档故意不给，看“没接”怎么写
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-panorama-'));
const shift = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const utcToday = new Date().toISOString().slice(0, 10);

// 假 Plausible：shop.com 这 7 天每天 120 个访客、上 7 天每天 100 个；来源 Google 600、Direct 240、chatgpt.com 60。
// plain.com 只在 Plausible 里（没有业务库），数和 shop.com 一样
const TRAFFIC = path.join(tmp, 'plausible.mjs');
fs.writeFileSync(TRAFFIC, `
const argv = process.argv.slice(2);
const opt = (k) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : argv[argv.indexOf('--' + k) + 1]; };
if (argv.includes('--list')) { console.log('shop.com\\tAsia/Shanghai\\nplain.com\\tAsia/Shanghai'); process.exit(0); }
const site = opt('site'), metric = opt('metric');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
const day = (n) => new Date(Date.parse(today + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);
const out = { site, metric, timezone: 'Asia/Shanghai' };
if (metric === 'overview') {
  const n = Number(opt('days'));
  out.rows = Array.from({ length: n }, (_, i) => { const k = n - 1 - i; const v = k >= 1 && k <= 7 ? 120 : 100; return { day: day(k), visitors: v, visits: v, pageviews: v, bounce_rate: 40, visit_duration: 60 }; });
} else if (metric === 'breakdown') {
  out.rows = opt('property') === 'source' && !argv.some((x) => x.startsWith('--filters')) ? [{ name: 'Google', visitors: 600, visits: 600, bounce_rate: 40 }, { name: 'Direct / None', visitors: 240, visits: 240, bounce_rate: 50 }, { name: 'chatgpt.com', visitors: 60, visits: 60, bounce_rate: 30 }] : [];
}
console.log(JSON.stringify(out));
`);

// 假业务库：shop 这 7 天每天 6 个注册、上 7 天每天 4 个；每天 1 个已付订单。装了注册来源：Google 来的 10 个里 2 个付了 $30，
// ChatGPT 来的 5 个里 1 个付了 $9.90。dbo 只有业务库（Plausible 里没有），数和 shop 一样
const STATS = path.join(tmp, 'site-stats.mjs');
fs.writeFileSync(STATS, `
const argv = process.argv.slice(2);
const opt = (k) => argv[argv.indexOf('--' + k) + 1];
if (argv.includes('--list')) { console.log('shop\\tdb\\ndbo\\tdb'); process.exit(0); }
const site = opt('site'), metric = opt('metric'), n = Number(opt('days'));
const today = new Date().toISOString().slice(0, 10);
const day = (k) => new Date(Date.parse(today + 'T00:00:00Z') - k * 864e5).toISOString().slice(0, 10);
const out = { site, metric, days: n, timezone: 'UTC', total: null };
if (metric === 'overview') {
  out.rows = Array.from({ length: n }, (_, i) => { const k = n - 1 - i; return { day: day(k), signups: k <= 7 ? 6 : 4, active_users: 2, generations: 10, usage_count: 10, refund_count: 1, credits_used: 5, paid_payments: 1 }; });
} else if (metric === 'sources') {
  out.rows = [{ source: '(none)', landing_page: '/', referrer: 'google.com', country: 'US', signups: 10, generators: 8, payers: 2, paid_orders: 2, revenue_cents: 3000 },
    { source: 'chatgpt.com', landing_page: '/', referrer: '(none)', country: 'US', signups: 5, generators: 3, payers: 1, paid_orders: 1, revenue_cents: 990 }];
} else out.rows = [];
console.log(JSON.stringify(out));
`);

// GSC：shop.com 每天 5 次点击，最后一天还在补数
const GSC = path.join(tmp, 'gsc.sqlite');
{
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(GSC);
  db.exec(`create table site_daily (site text, date text, clicks integer, impressions integer, ctr real, position real);
    create table dim_daily (site text, date text, dim text, key text, clicks integer, impressions integer, ctr real, position real);
    create table runs (id integer primary key, started_at text, finished_at text, site text, from_date text, to_date text, rows integer, error text);
    create table site_meta (site text primary key, incomplete_date text, incomplete_hour text, hourly_at text, hourly_error text);`);
  const latest = shift(utcToday, -2);
  for (let k = 0; k < 16; k++) {
    db.prepare('insert into site_daily values (?, ?, ?, ?, 0, 8)').run('shop.com', shift(latest, -k), 5, 200);
    db.prepare("insert into dim_daily values (?, ?, 'query', 'shop ai', 3, 50, 0, 2)").run('shop.com', shift(latest, -k));
  }
  db.prepare('insert into site_meta (site, incomplete_date) values (?, ?)').run('shop.com', latest);
  db.prepare('insert into runs (started_at, finished_at) values (?, ?)').run('2026-11-29T00:00:00Z', '2026-11-29T00:01:00Z');
  db.close();
}

// 外链：shop.com 两条，一条收录了，一条还在等发，各 $50
const BACKLINKS = path.join(tmp, 'backlinks.json');
fs.writeFileSync(BACKLINKS, JSON.stringify({ version: 1, items: [
  { id: 'B-0001', media: 'a.com', site: 'shop.com', published_at: shift(utcToday, -30), article_url: 'https://a.com/x', index: { state: 'yes' }, price: 50, currency: 'USD', paid: 'paid' },
  { id: 'B-0002', media: 'b.com', site: 'shop.com', ordered_at: shift(utcToday, -3), price: 50, currency: 'USD', paid: 'paid' },
], offers: [], free: [], channels: [] }));

const SITES = path.join(tmp, 'sites.json');
fs.writeFileSync(SITES, JSON.stringify({ sites: [
  { domain: 'shop.com', stats: 'shop', status: 'live', aliases: ['old-shop.com'], template: 'shipany-two', payment: 'creem', locales: 4, category: '图片' },
  { domain: 'bare.com', status: 'paused' },
  { domain: 'plain.com', status: 'live' },
  { domain: 'dbonly.com', stats: 'dbo', status: 'live' },
] }));
Object.assign(process.env, {
  JOT_TRAFFIC_STATS: TRAFFIC, JOT_SITE_STATS: STATS, JOT_GSC_DB: GSC, JOT_BACKLINKS: BACKLINKS, JOT_SITES: SITES,
  JOT_DATA: path.join(tmp, 'data'), JOT_GA4_STATS: path.join(tmp, 'no-ga4.mjs'),
});

const { sitePanorama, sourceKind } = await import('../src/panorama.mjs');
const sec = (p, key) => p.sections.find((s) => s.key === key);
const nums = (s) => Object.fromEntries(s.nums.map((n) => [n.label, [n.value, n.prev]]));

test('全景：各节三四个数加一句话，各写各的日子，链接打开同样那几天', async () => {
  const p = await sitePanorama('old-shop.com');
  assert.equal(p.domain, 'shop.com', '旧域名认到新域名上');
  assert.equal(p.site, 'shop');
  assert.deepEqual(p.tag_line, ['ShipAny', 'Creem', '4 种语言', '图片'], '档案里的标签写在标题下面');
  assert.deepEqual(p.sections.map((s) => s.key), ['biz', 'money', 'traffic', 'ai', 'ga4', 'gsc', 'bing', 'links', 'mail', 'project']);

  const biz = sec(p, 'biz');
  assert.equal(biz.status, 'ok');
  assert.deepEqual(nums(biz)['注册'], [42, 28]);
  assert.match(biz.window, /（UTC）$/);
  assert.match(biz.line, /^注册 \+50%，成功生成和上一段差不多/);

  const money = sec(p, 'money');
  assert.deepEqual(nums(money)['已付订单'], [7, 7]);
  assert.deepEqual(nums(money)['新用户付的'], [3990, null]);
  assert.match(money.line, /注册的 15 人里 3 人付过钱，共 \$39\.90，最多来自 Google（\$30\.00）/);
  assert.match(money.note, /付款不限时间/);

  const tr = sec(p, 'traffic');
  assert.deepEqual(nums(tr)['访客（每天相加）'], [840, 700]);
  assert.match(tr.line, /访客 \+20%；最多来自 Google（67%）、Direct \/ None（27%）/);

  // AI 渠道：从 AI 来的访客 → 注册 → 付钱
  const ai = sec(p, 'ai');
  assert.equal(ai.status, 'ok');
  assert.deepEqual(nums(ai), { '从 AI 来的访客': [60, null], '占全部访客': [60 / 900, null], '从 AI 来的注册': [5, null], '付过钱': [1, null] });
  assert.match(ai.line, /^从 AI 点进来 60 个访客（chatgpt\.com 60），占全部 6\.7%；注册 5 个，1 人付过钱（\$9\.90）。$/);
  assert.match(ai.note, /访客按 Asia\/Shanghai 分天，注册按 UTC/);
  assert.match(tr.href, /^#\/traffic\/shop\.com\?period=custom&from=\d{4}-\d{2}-\d{2}&to=/, '链接打开同样那几天');
  assert.equal(tr.links_extra, undefined);

  const g = sec(p, 'gsc');
  assert.deepEqual(nums(g)['点击'], [35, 35], '用补完数的 7 天');
  assert.match(g.window, /补完数的 7 天/);
  assert.match(g.line, /点得最多的词：“shop ai”/);
  assert.equal(g.href, `#/gsc/shop.com?r=custom&from=${shift(utcToday, -9)}&to=${shift(utcToday, -3)}`);

  const l = sec(p, 'links');
  assert.deepEqual(['买过', '已发', '已收录', '花了'].map((k) => nums(l)[k][0]), [2, 1, 1, 10000]);
  assert.match(l.line, /1 条还在等发/);

  // 没接的写原因，不算出错
  assert.equal(sec(p, 'ga4').status, 'none');
  assert.match(sec(p, 'ga4').why, /GA4 脚本/);
  assert.equal(sec(p, 'bing').status, 'none');
  assert.equal(sec(p, 'mail').status, 'none');
  assert.equal(sec(p, 'project').status, 'none');

  // 流向一起给，前端画在最上面
  assert.equal(p.flow.total.signups, 15);
});

test('全景：画图用的数——每天的走势带上前 7 天，流向的来源分好类，AI 那条链、外链各状态', async () => {
  const p = await sitePanorama('shop.com');
  const vals = (v) => [v.days.length, v.cur, v.values.slice(0, 1)[0], v.values.at(-1)];
  // 业务库：前 7 天每天 4 个注册，这 7 天每天 6 个；最后一天是昨天（今天没过完不画）
  const biz = sec(p, 'biz').viz;
  assert.deepEqual(vals(biz.signups), [14, 7, 4, 6]);
  assert.equal(biz.signups.days.at(-1), shift(utcToday, -1));
  assert.deepEqual(vals(sec(p, 'money').viz.paid), [14, 7, 1, 1]);
  assert.deepEqual(sec(p, 'money').viz.payers, { count: 3, revenue_cents: 3990, signups: 15, since: sec(p, 'money').viz.payers.since });
  // Plausible：前 7 天每天 100，这 7 天每天 120
  assert.deepEqual(vals(sec(p, 'traffic').viz.visitors), [14, 7, 100, 120]);
  // GSC：补完数的 7 天和前 7 天，每天 5 次点击
  const g = sec(p, 'gsc').viz;
  assert.deepEqual(vals(g.clicks), [14, 7, 5, 5]);
  assert.equal(g.clicks.days.at(-1), shift(utcToday, -3));
  assert.deepEqual(g.top, [{ key: 'shop ai', clicks: 21 }]);
  assert.deepEqual(sec(p, 'links').viz, { indexed: 1, not_indexed: 0, unknown: 0, ordered: 1, other: 0, problems: 0, unpaid: 0 });
  const c = sec(p, 'ai').viz.chain;
  assert.deepEqual([c.visitors, c.share, c.signups, c.payers, c.revenue_cents], [60, 60 / 900, 5, 1, 990]);
  assert.deepEqual(c.sources, [{ name: 'chatgpt.com', visitors: 60, signups: 5 }]);
  assert.deepEqual(Object.fromEntries(p.flow.rows.map((r) => [r.name, r.kind])), { Google: 'search', 'Direct / None': 'direct', 'chatgpt.com': 'ai' });
});

test('全景：AI 渠道只有 Plausible 时只画访客，只有业务库时只画注册和付钱', async () => {
  const pl = sec(await sitePanorama('plain.com'), 'ai');
  assert.equal(pl.status, 'ok');
  assert.deepEqual(nums(pl), { '从 AI 来的访客': [60, null], '占全部访客': [60 / 900, null] });
  assert.match(pl.line, /^从 AI 点进来 60 个访客（chatgpt\.com 60），占全部 6\.7%。$/);
  assert.match(pl.note, /没写业务库，看不到注册/);
  assert.deepEqual([pl.viz.chain.visitors, pl.viz.chain.signups, pl.viz.chain.payers], [60, null, null]);

  const db = sec(await sitePanorama('dbonly.com'), 'ai');
  assert.equal(db.status, 'ok');
  assert.deepEqual(nums(db), { '从 AI 来的注册': [5, null], '付过钱': [1, null] });
  assert.match(db.line, /^从 AI 来的注册 5 个（chatgpt\.com 5），1 人付过钱（\$9\.90）。$/);
  assert.match(db.note, /Plausible 里没有这个站，看不到从 AI 点进来的访客/);
  assert.match(db.window, /（UTC）$/);
  assert.deepEqual([db.viz.chain.visitors, db.viz.chain.share, db.viz.chain.signups, db.viz.chain.payers], [null, null, 5, 1]);
});

test('全景：来源分类', () => {
  assert.deepEqual(['Google', 'DuckDuckGo', 'www.bing', 'chatgpt.com', 'perplexity.ai', 'Direct / None', '(没记到来源)', 'reddit.com', 'accounts.google.com'].map(sourceKind),
    ['search', 'search', 'search', 'ai', 'ai', 'direct', 'unknown', 'other', 'other']);
});

test('全景：没有业务库的站只有能读到的几节；档案里没有的域名是 404', async () => {
  const p = await sitePanorama('bare.com');
  assert.equal(p.status, 'paused');
  assert.equal(p.site, null);
  assert.equal(p.flow, null, '没有业务库就没有流向');
  assert.deepEqual(p.tag_line, [], '档案没写标签、也没有代码目录：一个都不写');
  assert.match(sec(p, 'biz').why, /没写它的业务库/);
  assert.equal(sec(p, 'traffic').status, 'none');
  assert.equal(sec(p, 'ai').status, 'none', '没有 Plausible 也没有业务库：AI 渠道没接');
  assert.match(sec(p, 'ai').why, /Plausible 里没有这个站，站点档案里也没写业务库，看不到从 AI 来的人/);
  assert.match(sec(p, 'links').why, /没给这个站买过外链/);
  await assert.rejects(sitePanorama('nope.com'), (e) => e.status === 404 && /站点档案里没有 nope\.com/.test(e.message));
});
