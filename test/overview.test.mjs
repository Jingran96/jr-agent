// 总览：所有站一张总表，各数据源分开读。全是临时目录里的假脚本和自己建的 SQLite，不连真实的服务；
// GA4 脚本、Bing 和邮件归档、记录索引故意不给，看“没接”怎么写
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-overview-'));
const shift = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const utcToday = new Date().toISOString().slice(0, 10);

// 假 Plausible：shop.com 这 7 天每天 120 个访客、上 7 天每天 100 个；来源 Google 600、Direct 240
const TRAFFIC = path.join(tmp, 'plausible.mjs');
fs.writeFileSync(TRAFFIC, `
const argv = process.argv.slice(2);
const opt = (k) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : argv[argv.indexOf('--' + k) + 1]; };
if (argv.includes('--list')) { console.log('shop.com\\tAsia/Shanghai\\nstranger.com\\tUTC'); process.exit(0); }
const site = opt('site'), metric = opt('metric');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
const day = (n) => new Date(Date.parse(today + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);
const out = { site, metric, timezone: 'Asia/Shanghai' };
const n = Number(opt('days')) || 15;
if (metric === 'overview') {
  out.rows = Array.from({ length: n }, (_, i) => { const k = n - 1 - i; const v = k >= 1 && k <= 7 ? 120 : 100; return { day: day(k), visitors: v, visits: v, pageviews: v, bounce_rate: 40, visit_duration: 60 }; });
} else if (metric === 'sources') {
  out.rows = [{ name: 'Google', visitors: 600 }, { name: 'Direct / None', visitors: 240 }];
} else out.rows = [];
console.log(JSON.stringify(out));
`);

// 假业务库：shop 这 7 天每天 6 个注册、上 7 天每天 4 个；每天 1 个已付订单
const STATS = path.join(tmp, 'site-stats.mjs');
fs.writeFileSync(STATS, `
const argv = process.argv.slice(2);
const opt = (k) => argv[argv.indexOf('--' + k) + 1];
if (argv.includes('--list')) { console.log('shop\\tdb'); process.exit(0); }
const site = opt('site'), metric = opt('metric'), n = Number(opt('days'));
const today = new Date().toISOString().slice(0, 10);
const day = (k) => new Date(Date.parse(today + 'T00:00:00Z') - k * 864e5).toISOString().slice(0, 10);
const out = { site, metric, days: n, timezone: 'UTC', total: null };
if (metric === 'overview') {
  out.rows = Array.from({ length: n }, (_, i) => { const k = n - 1 - i; return { day: day(k), signups: k <= 7 ? 6 : 4, active_users: 2, generations: 10, usage_count: 10, refund_count: 1, credits_used: 5, paid_payments: 1 }; });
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
    // 还在补的那天只有 1 次点击：截掉它，两段才都是 35
    db.prepare('insert into site_daily values (?, ?, ?, ?, 0, 8)').run('shop.com', shift(latest, -k), k === 0 ? 1 : 5, 200);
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
  { domain: 'zzz-paused.com', status: 'paused' },
  { domain: 'shop.com', stats: 'shop', status: 'live', aliases: ['old-shop.com'] },
  { domain: 'bare.com', status: 'live' },
] }));
Object.assign(process.env, {
  JOT_TRAFFIC_STATS: TRAFFIC, JOT_SITE_STATS: STATS, JOT_GSC_DB: GSC, JOT_BACKLINKS: BACKLINKS, JOT_SITES: SITES,
  JOT_DATA: path.join(tmp, 'data'), JOT_GA4_STATS: path.join(tmp, 'no-ga4.mjs'),
});

const { overviewPart, overviewSites, OVERVIEW_PARTS } = await import('../src/overview.mjs');

test('总览：站点名单是档案里的全部站，在运营的在前，暂停的在后', () => {
  const { sites, parts } = overviewSites();
  assert.deepEqual(sites.map((s) => [s.domain, s.status]), [['bare.com', 'live'], ['shop.com', 'live'], ['zzz-paused.com', 'paused']]);
  assert.equal(sites[1].stats, 'shop');
  assert.deepEqual(sites[1].aliases, ['old-shop.com']);
  assert.deepEqual(parts, OVERVIEW_PARTS);
});

test('总览：业务和流量按档案的域名对上，带这一段和前一段', async () => {
  const biz = await overviewPart('biz');
  assert.equal(biz.status, 'ok');
  assert.match(biz.window, /（UTC）$/);
  assert.deepEqual(Object.keys(biz.rows), ['shop.com'], '业务库的站名按档案的 stats 对到域名上');
  assert.deepEqual(biz.rows['shop.com'].signups, { now: 42, prev: 28 });
  assert.deepEqual(biz.rows['shop.com'].paid, { now: 7, prev: 7 });

  const tr = await overviewPart('traffic');
  assert.equal(tr.status, 'ok');
  assert.deepEqual(Object.keys(tr.rows), ['shop.com'], 'Plausible 里有、档案里没有的站不要');
  assert.deepEqual(tr.rows['shop.com'].visitors, { now: 120, prev: 100 });
  assert.equal(tr.rows['shop.com'].top.name, 'Google');
  assert.match(tr.window, /北京时间/);
});

test('总览：GSC 用补完数的 7 天；外链按站合计；没接的写原因', async () => {
  const g = await overviewPart('gsc');
  assert.equal(g.status, 'ok');
  assert.deepEqual(g.rows['shop.com'].clicks, { now: 35, prev: 35 }, '还在补数的那天截掉，不显得跌了');
  assert.equal(g.rows['shop.com'].top, 'shop ai');
  assert.equal(g.to, shift(utcToday, -3));
  assert.match(g.window, /补完数的 7 天/);

  const l = await overviewPart('links');
  assert.deepEqual(l.rows['shop.com'], { count: 2, published: 1, indexed: 1, not_indexed: 0, ordered: 1, problems: 0, unpaid: 0, spent_cents: 10000 });
  assert.equal(l.rows['bare.com'], undefined, '没买过外链的站不出现');

  for (const src of ['ga4', 'bing', 'mail', 'project']) {
    const p = await overviewPart(src);
    assert.equal(p.status, 'none', `${src} 没接`);
    assert.ok(p.why, `${src} 写了原因`);
    assert.equal(p.rows, undefined);
  }
  await assert.rejects(overviewPart('nope'), (e) => e.status === 400);
});
