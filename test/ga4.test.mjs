// GA4（src/ga4.mjs）：调本机的 GA4 只读脚本、对上站点档案、时间段口径、“今天”只算到 GA4 处理到的钟点、
// 首页的表（清掉访客上报名字里的控制字符）、实时、/api/ga4/*。
// 全用临时目录里的假脚本（JOT_GA4_STATS）和假档案（JOT_SITES），不连 Google，也不读 ~/.config/ga4。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-ga4-')));
const FAKE = path.join(tmp, 'ga4-stats.mjs');
const FAIL = path.join(tmp, 'ga4-fail.mjs');
const CALLS = path.join(tmp, 'calls.log');
const SITES = path.join(tmp, 'sites.json');

// 假脚本：list 给五个媒体资源（一个编号不合法）；run 按请求的维度、指标、时间段造出 GA4 那样的报表。
// 每个维度组合的数 = (组合数 - 第几个) × 指标的基数，上一段是一半，且没有第二个组合（测“新出现”）。
// 今天的小时只到 5 点（GA4 还在处理）。555 号的查询都失败。每次 run 把 calls 记一行
fs.writeFileSync(FAKE, `
import fs from 'node:fs';
const cmd = process.argv[2];
if (cmd === 'list') {
  console.log(JSON.stringify({ authuser: 1, properties: [
    { account: '9', account_name: 'Acc\\u0007ount', property: '111', name: 'Big', time_zone: 'Asia/Shanghai', currency: 'USD', domains: ['big.com'] },
    { account: '9', account_name: 'Acc', property: '222', name: 'Other', time_zone: 'America/Los_Angeles', currency: 'USD', domains: ['other.com'] },
    { account: '9', account_name: 'Acc', property: '333', name: 'No stream', time_zone: 'UTC', domains: [] },
    { account: '9', account_name: 'Acc', property: '1;2', name: 'Bad', time_zone: 'UTC', domains: ['bad.com'] },
    { account: '9', account_name: 'Acc', property: '555', name: 'Broken', time_zone: 'Asia/Shanghai', domains: ['broken.com'] },
  ] }));
  process.exit(0);
}
let input = '';
for await (const c of process.stdin) input += c;
const { calls } = JSON.parse(input);
fs.appendFileSync(${JSON.stringify(CALLS)}, JSON.stringify(calls) + '\\n');
const BASE = { activeUsers: 10, newUsers: 6, sessions: 12, screenPageViews: 30, eventCount: 50, userEngagementDuration: 600 };
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const days = (r) => Math.round((Date.parse(r.endDate) - Date.parse(r.startDate)) / 86400000) + 1;
const VALS = {
  sessionSource: [['google'], ['(direct)']],
  'countryId,country': [['US', 'United States'], ['CN', 'China'], ['(not set)', '(not set)']],
  firstUserSourceMedium: [['google / organic'], ['evil\\u202e<b>x</b>\\u0007 / referral']],
  sessionSourceMedium: [['google / organic'], ['(direct) / (none)']],
  pageTitle: [['Home'], ['']],
  'city,countryId': [['Shanghai', 'CN'], ['', 'US']],
  eventName: [['page_view'], ['click']],
  deviceCategory: [['desktop'], ['mobile']],
  minutesAgo: [['00'], ['03'], ['29'], ['45']],
};
function combos(dims, r) {
  if (!dims.length) return [[]];
  const key = dims.join(',');
  if (VALS[key]) return VALS[key];
  const first = dims[0];
  let slots;
  if (first === 'nthDay') slots = Array.from({ length: days(r) }, (_, i) => String(i).padStart(4, '0'));
  else if (first === 'hour') slots = Array.from({ length: r.startDate === today ? 6 : 24 }, (_, i) => String(i));
  else throw new Error('假脚本不认识的维度：' + key);
  if (dims[1] === 'newVsReturning') return slots.flatMap((s) => ['new', 'returning', '(not set)'].map((k) => [s, k]));
  return slots.map((s) => [s]);
}
function report(body) {
  const ranges = body.dateRanges || [{ name: 'cur', startDate: today, endDate: today }];
  const multi = ranges.length > 1;
  const dims = (body.dimensions || []).map((d) => d.name);
  const mets = (body.metrics || []).map((m) => m.name);
  const rows = [];
  const totals = [];
  for (const r of ranges) {
    const name = r.name || 'cur';
    const cs = combos(dims, r);
    const sum = mets.map(() => 0);
    cs.forEach((c, i) => {
      if (name === 'prev' && i === 1 && cs.length > 1) return;
      const vals = mets.map((m) => ((cs.length - i) * (BASE[m] || 10)) / (name === 'prev' ? 2 : 1));
      vals.forEach((v, j) => { sum[j] += v; });
      rows.push({ dimensionValues: [...c, ...(multi ? [name] : [])].map((value) => ({ value })), metricValues: vals.map((v) => ({ value: String(v) })) });
    });
    if (body.metricAggregations) totals.push({ dimensionValues: [...dims.map(() => ({ value: 'RESERVED_TOTAL' })), ...(multi ? [{ value: name }] : [])], metricValues: sum.map((v) => ({ value: String(v) })) });
  }
  return { dimensionHeaders: [...dims, ...(multi ? ['dateRange'] : [])].map((name) => ({ name })), metricHeaders: mets.map((name) => ({ name })), rows, totals, rowCount: rows.length };
}
const results = calls.map((c) => {
  if (c.property === '555') return { ok: false, error: 'GA4 403：User does not have sufficient permissions' };
  return { ok: true, data: c.kind === 'batch' ? { reports: c.body.requests.map(report) } : report(c.body) };
});
console.log(JSON.stringify({ results }));
`);
fs.writeFileSync(FAIL, `process.stderr.write('提醒：/x/service-account.json 别人也能读，建议 chmod 600\\n拿不到 Google 的访问令牌（400 invalid_grant）\\n'); process.exit(1);`);
fs.writeFileSync(SITES, JSON.stringify({ sites: [
  { domain: 'big.com', status: 'live' },
  { domain: 'broken.com', status: 'live' },
  { domain: 'other.com', status: 'paused' },
  { domain: 'nothere.com', status: 'live' },
] }));
process.env.JOT_GA4_STATS = FAKE;
process.env.JOT_SITES = SITES;
process.env.JOT_DATA = path.join(tmp, 'data-unit');
process.env.JOT_AICODING = path.join(tmp, 'aicoding-unit');

const calls = () => (fs.existsSync(CALLS) ? fs.readFileSync(CALLS, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const { ga4Properties, ga4Overview, ga4Site, ga4Live, ga4List, ga4Window, ga4Urls, zonedIso, clearGa4Cache } = await import('../src/ga4.mjs');

test('媒体资源：对上档案，没登记的、没数据流的、编号不对的', async () => {
  const { properties, authuser } = await ga4Properties();
  assert.equal(authuser, 1);
  assert.deepEqual(properties.map((p) => [p.site, p.status]), [['big.com', 'live'], ['other.com', 'paused'], ['p333', 'unlisted'], ['broken.com', 'live']], '编号带分号的跳过');
  assert.equal(properties[0].account_name, 'Acc ount', '名字里的控制字符清掉');
  assert.deepEqual((await ga4List()).sites.map((s) => s.site), ['big.com', 'other.com', 'p333', 'broken.com']);
});

test('时间段：和 GA4 一样不含今天，和紧挨着的上一段比；今天、昨天按小时', () => {
  const now = new Date('2026-11-26T03:00:00Z'); // 北京 11:00
  assert.deepEqual(ga4Window('7d', 'Asia/Shanghai', now), { range: '7d', unit: 'day', from: '2026-11-19', to: '2026-11-25', prev_from: '2026-11-12', prev_to: '2026-11-18', days: 7 });
  assert.equal(ga4Window('28d', 'Asia/Shanghai', now).prev_to, '2026-10-28');
  assert.deepEqual(ga4Window('today', 'America/Los_Angeles', now), { range: 'today', unit: 'hour', from: '2026-11-25', to: '2026-11-25', prev_from: '2026-11-24', prev_to: '2026-11-24' }, '洛杉矶那边还是 25 号');
  assert.equal(ga4Window('yesterday', 'Asia/Shanghai', now).from, '2026-11-25');
  assert.equal(ga4Window('nope', 'UTC', now).range, '7d');
  assert.equal(zonedIso('2026-11-26', 0, 'Asia/Shanghai'), '2026-11-25T16:00:00.000Z');
  assert.equal(zonedIso('2026-07-01', 9, 'America/Los_Angeles'), '2026-07-01T16:00:00.000Z', '夏令时');
  assert.equal(ga4Urls({ account: '9', property: '111' }, 1).home, 'https://analytics.google.com/analytics/web/?authuser=1#/a9p111/reports/intelligenthome');
  assert.equal(ga4Urls({ account: null, property: '111' }, null).realtime, 'https://analytics.google.com/analytics/web/#/p111/realtime/overview');
});

test('总览：总数、上一段、平均互动时长、主要来源、折叠的、读不到的、没接 GA4 的', async () => {
  clearGa4Cache();
  const d = await ga4Overview({ range: '7d' });
  assert.equal(d.available, true);
  assert.equal(d.range, '7d');
  const big = d.sites.find((s) => s.site === 'big.com');
  assert.equal(big.now.activeUsers, 10);
  assert.equal(big.prev.activeUsers, 5);
  assert.equal(big.now.engagement, 50, '互动时长 ÷ 会话数');
  assert.deepEqual(big.top, { query: 'google', share: 24 / 36 });
  assert.equal(big.series.length, 7);
  assert.equal(big.series[0].activeUsers, 70);
  assert.equal(big.fold, false);
  assert.equal(d.sites.find((s) => s.site === 'other.com').fold, true, '档案里暂停的折起来');
  assert.equal(d.sites.find((s) => s.site === 'p333').fold, true, '没登记的折起来');
  const broken = d.sites.find((s) => s.site === 'broken.com');
  assert.match(broken.error, /403/);
  assert.equal(broken.prev, null);
  assert.deepEqual(d.missing, [{ site: 'nothere.com' }], '档案里在运营、GA4 里没有的');
  const n = calls().length;
  await ga4Overview({ range: '7d' });
  assert.equal(calls().length, n, '15 分钟内不重复查');
  await ga4Overview({ range: '7d', fresh: true });
  assert.ok(calls().length > n);
});

test('今天：只算到 GA4 处理到的钟点，昨天也套上同一个条件', async () => {
  clearGa4Cache();
  const before = calls().length;
  const d = await ga4Overview({ range: 'today' });
  const big = d.sites.find((s) => s.site === 'big.com');
  assert.equal(big.until, 5);
  assert.equal(big.series.length, 24);
  assert.ok(big.prev, '有数就能比');
  const batch = calls().slice(before).flat().find((c) => c.property === '111' && c.kind === 'batch');
  const f = batch.body.requests[0].dimensionFilter.filter;
  assert.deepEqual(f, { fieldName: 'hour', numericFilter: { operation: 'LESS_THAN_OR_EQUAL', value: { int64Value: '5' } } });
  assert.equal(batch.body.requests[0].dateRanges.length, 2, '今天和昨天同一个条件');
  const s = await ga4Site({ site: 'big.com', range: 'today' });
  assert.equal(s.until, 5);
  assert.equal(s.cmp_none, false);
  assert.equal(s.series.length, 24);
  assert.equal(s.prev_series.length, 24);
  assert.equal(s.unit, 'hour');
});

test('单站首页：指标、表、名字清理、新用户与回访用户、设备、链接', async () => {
  clearGa4Cache();
  const d = await ga4Site({ site: 'big.com', range: '7d' });
  assert.equal(d.property, '111');
  assert.equal(d.rows_shown, 7);
  assert.equal(d.now.sessions, 12);
  assert.equal(d.prev.sessions, 6);
  assert.equal(d.series.length, 7);
  assert.equal(d.prev_series.length, 7);
  assert.equal(d.urls.home, 'https://analytics.google.com/analytics/web/?authuser=1#/a9p111/reports/intelligenthome');
  const c = d.tables.country;
  assert.equal(c.total, 60);
  assert.deepEqual(c.rows.map((r) => [r.key, r.code, r.now, r.prev]), [['US', 'US', 30, 15], ['CN', 'CN', 20, 0], ['(not set)', null, 10, 5]], '上一段没有的是 0');
  assert.equal(c.rows[0].share, 0.5);
  assert.equal(d.tables.first_source.rows[1].name, 'evil <b>x</b> / referral', '方向控制符、响铃字符清掉；尖括号留给页面转义');
  assert.equal(d.tables.page.rows[1].name, '(not set)');
  assert.deepEqual(d.tables.city.rows.map((r) => [r.name, r.code]), [['Shanghai', 'CN'], ['(not set)', 'US']]);
  assert.deepEqual(d.device.map((x) => [x.key, x.now]), [['desktop', 20], ['mobile', 10]]);
  assert.equal(d.newret.length, 7);
  assert.equal(d.newret[0].new, 210);
  assert.equal(d.newret[0].returning, 200, '(not set) 不算进新用户、回访用户');
  // 别名：数据流的域名、p<编号> 都能找到
  assert.equal((await ga4Site({ site: 'p333', range: '7d' })).property, '333');
  await assert.rejects(ga4Site({ site: 'nothere.com' }), (e) => e.status === 404 && /查看者/.test(e.message));
  await assert.rejects(ga4Site({ site: '' }), (e) => e.status === 400);
  await assert.rejects(ga4Site({ site: 'broken.com' }), (e) => e.status === 502 && /403/.test(e.message));
});

test('实时：每分钟对上位置，超过 30 分钟的不要，国家按人数排', async () => {
  clearGa4Cache();
  const l = await ga4Live({ site: 'big.com' });
  assert.equal(l.total, 10);
  assert.equal(l.minutes.length, 30);
  assert.equal(l.minutes[29], 40, '最右边是这一分钟');
  assert.equal(l.minutes[26], 30);
  assert.equal(l.minutes[0], 20);
  assert.equal(l.minutes.reduce((a, b) => a + b, 0), 90, '45 分钟前的不算');
  assert.deepEqual(l.countries.map((x) => [x.code, x.users]), [['US', 30], ['CN', 20], [null, 10]]);
});

test('脚本报错：去掉“提醒”那行，原因带出来', async () => {
  process.env.JOT_GA4_STATS = FAIL;
  clearGa4Cache();
  try {
    await assert.rejects(ga4Properties({ fresh: true }), (e) => e.status === 502 && /访问令牌/.test(e.message) && !/chmod/.test(e.message));
    process.env.JOT_GA4_STATS = path.join(tmp, 'nope.mjs');
    await assert.rejects(ga4Properties({ fresh: true }), (e) => e.status === 404);
  } finally {
    process.env.JOT_GA4_STATS = FAKE;
    clearGa4Cache();
  }
});

test('服务：/api/ga4/*', async (t) => {
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ organize: { enabled: false } }));
  const port = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port: p } = s.address();
      s.close(() => resolve(p));
    });
  });
  const base = `http://localhost:${port}`;
  const empty = path.join(tmp, 'empty');
  fs.mkdirSync(empty);
  const server = spawn(process.execPath, ['src/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, JOT_PORT: String(port), JOT_DATA: data, JOT_BUTLER: empty, JOT_AICODING: empty, JOT_CLAUDE_DIR: empty, JOT_CODEX_HOME: empty, JOT_GA4_STATS: FAKE, JOT_SITES: SITES },
    stdio: 'ignore',
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      await new Promise((r) => {
        server.once('exit', r);
        server.kill();
      });
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/overview`).then(() => true, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const get = async (url) => {
    const res = await fetch(base + url);
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const ov = await get('/api/ga4/overview?range=bogus');
  assert.equal(ov.status, 200);
  assert.equal(ov.body.range, '7d', '不认识的时间段按 7 天');
  assert.equal(ov.body.sites.length, 4);
  const site = await get('/api/ga4/site?site=big.com&range=28d');
  assert.equal(site.status, 200);
  assert.equal(site.body.series.length, 28);
  assert.equal((await get('/api/ga4/site?site=nothere.com')).status, 404);
  assert.equal((await get('/api/ga4/site?site=')).status, 400);
  assert.equal((await get('/api/ga4/live?site=big.com')).body.minutes.length, 30);
  assert.equal((await get('/api/ga4/list')).body.sites.length, 4);
});
