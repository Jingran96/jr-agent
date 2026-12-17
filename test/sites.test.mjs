// 网站数据（src/sites.mjs）：调本机的只读脚本、缓存、给 Agent 的文字、项目接站点、/api/site-stats。
// 全用临时目录里的假脚本（JOT_SITE_STATS），不连真实数据库，也不读 ~/.config/supabase。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-sites-')));
const FAKE = path.join(tmp, 'site-stats.mjs');
const CALLS = path.join(tmp, 'calls.log');

// 假脚本：参数记一行到 calls.log；--list 列两个站点；broken 站点报错；其余按指标回固定数字
fs.writeFileSync(FAKE, `
import fs from 'node:fs';
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(CALLS)}, argv.join(' ') + '\\n');
const opt = (k) => argv[argv.indexOf('--' + k) + 1];
if (argv.includes('--list')) { console.log('shop\\tdb.example.com\\nblog\\tdb2.example.com\\n坏 名字\\tx'); process.exit(0); }
const site = opt('site'), metric = opt('metric'), days = Number(opt('days'));
if (site === 'broken') { console.error('查询失败（28P01）：password authentication failed'); process.exit(1); }
const out = { site, metric, days, timezone: 'UTC', basis: site === 'blog' ? 'tasks' : 'refunds' }; // blog 当 shipany 模板的站
// FAKE_REAL_DATES：日期从真的 UTC 今天往回排（按天看过去某一天要用），k 是离今天几天，数字跟着 k 走好核对
const REAL = process.env.FAKE_REAL_DATES === '1';
const ago = (k) => new Date(Date.now() - k * 864e5).toISOString().slice(0, 10);
const each = (f) => Array.from({ length: days }, (_, i) => f(days - 1 - i));
const pick = argv.includes('--day') ? opt('day') : null;
// --by：照真脚本按这几列合计、数字相加
const rollup = (rows) => {
  if (!argv.includes('--by')) return rows;
  const by = opt('by').split(','), m = new Map();
  for (const r of rows) {
    const key = by.map((k) => r[k]).join('\\u0001');
    const g = m.get(key) || Object.fromEntries(by.map((k) => [k, r[k]]));
    for (const [k, v] of Object.entries(r)) if (typeof v === 'number') g[k] = (g[k] || 0) + v;
    m.set(key, g);
  }
  return [...m.values()];
};
if (metric === 'sources' && site === 'blog') {
  // blog 的库里没装来源记录：和真脚本一样先报 42883，再接一句说明
  console.error('查询失败（42883）：function stats_blog.signup_sources(integer) does not exist\\n库里还没有注册来源统计的函数：执行 docs/supabase-jr-sources-shipany.sql'); process.exit(1);
} else if (metric === 'sources') {
  out.rows = rollup([
    { source: 'chatgpt.com', landing_page: '/models/a', referrer: '(none)', country: 'US', signups: 3, generators: 2, payers: 1, paid_orders: 1, revenue_cents: 990 },
    { source: 'chatgpt.com', landing_page: '(unknown)', referrer: '(none)', country: '(unknown)', signups: 5, generators: 4, payers: 0, paid_orders: 0, revenue_cents: 0 },
    { source: '(none)', landing_page: '/', referrer: 'google.com', country: 'DE', signups: 2, generators: 1, payers: 1, paid_orders: 2, revenue_cents: 1980 },
  ]);
  out.total = null;
} else if (REAL && metric === 'hourly' && site === 'blog') {
  console.error('查询失败（42883）：库里还没有按小时汇总的函数 overview_by'); process.exit(1);
} else if (REAL && metric === 'overview') {
  out.rows = each((k) => ({ day: ago(k), signups: 100 + k, active_users: 10, generations: 10 + k, usage_count: 10, refund_count: k % 2, credits_used: 100, paid_payments: k === 4 ? 0 : 1, success_rate: k % 2 ? 0.9 : 1 }));
  out.total = null;
} else if (REAL && metric === 'signups') {
  out.rows = each((k) => ({ day: ago(k), signups: 100 + k, total_users: 5000 - k }));
  out.total = null;
} else if (REAL && metric === 'hourly') {
  // 每天 24 个小时（今天只有 4 个），每小时的注册数就是 k
  out.rows = each((k) => Array.from({ length: k ? 24 : 4 }, (_, h) => ({ hour: ago(k) + 'T' + String(h).padStart(2, '0') + ':00', signups: k, active_users: 1, generations: k, usage_count: k, refund_count: 0, credits_used: k, paid_payments: 0 }))).flat();
  out.total = null;
} else if (REAL && metric === 'success') {
  out.rows = each((k) => ({ day: ago(k), usage_count: 10, refund_count: 1, excluded_usage_count: k, excluded_refund_count: 1 }));
  out.total = { day: '合计', excluded_usage_count: 999, excluded_refund_count: 999 };
} else if (REAL && metric === 'health') {
  out.rows = each((k) => ({ day: ago(k), model: 'pro', completed: 10, failed: k, pending: 0, excluded: 0 }));
  out.total = null;
} else if (pick && metric === 'usage') {
  out.rows = [{ kind: 'image', model: 'day-' + pick, tasks: 5, outputs: 5, days_active: 1, excluded_tasks: 0 }];
  out.total = null;
} else if (pick && metric === 'payments') {
  out.rows = [{ type: 'subscription', status: 'active', paid: true, payments: 1 }];
  out.total = null;
} else if (metric === 'overview' && days > 7) {
  // 数据页要的长区间：每天一行，最后一行是“今天”。前一半退款多，后一半退款少
  out.rows = Array.from({ length: days }, (_, i) => ({ day: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), signups: i + 1, active_users: 10, generations: 10, usage_count: 10, refund_count: i < (days - 1) / 2 ? 5 : 1, credits_used: 100, paid_payments: 1, success_rate: i < (days - 1) / 2 ? 0.5 : 0.9 }));
  out.total = null;
} else if (metric === 'overview') {
  out.rows = [
    { day: '2026-01-01', signups: 3, active_users: 5, generations: 40, usage_count: 50, refund_count: 10, credits_used: 200, paid_payments: 1, success_rate: 0.8 },
    { day: '2026-01-02', signups: 4, active_users: 6, generations: 0, usage_count: 0, refund_count: 0, credits_used: 0, paid_payments: 0, success_rate: null },
  ];
  out.total = { day: '合计', signups: 7, active_users: null, generations: 40, usage_count: 50, refund_count: 10, credits_used: 200, paid_payments: 1, success_rate: 0.8 };
} else if (metric === 'usage') {
  // 只取 1 天就是今天到现在：m0 今天 30 个，m7 全是今天的
  out.rows = days === 1 ? [{ kind: 'image', model: 'm7', tasks: 73 }, { kind: 'image', model: 'm0', tasks: 30 }]
    : Array.from({ length: 8 }, (_, i) => ({ kind: 'image', model: 'm' + i, tasks: 80 - i, outputs: 80 - i, days_active: 2 }));
  out.total = null;
} else if (metric === 'works') {
  out.rows = [{
    id: 'g1', task_id: 't1', created_at: '2026-01-02T01:00:00', kind: 'image', model: 'm1',
    prompt: 'private prompt', url: 'https://cdn.example.com/result.jpg', extra: { user_email: 'writer@example.com' },
  }, {
    id: 'g2', task_id: 't2', created_at: '2026-01-02T00:00:00', kind: 'music', model: 'm2',
    options: '{"title":"private title"}', result: '["https://cdn.example.com/song.flac"]',
  }];
  out.total = null;
} else if (metric === 'signups') {
  out.rows = [{ day: '2026-01-02', signups: 4, total_users: 1234 }];
  out.total = { day: '合计', signups: 4, total_users: 1234 };
} else if (metric === 'health') {
  // days = 这一段 × 2 + 1。前一段 pro 失败一半，这一段失败 1/5，今天 1 个完成
  const n = (days - 1) / 2, day = (i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
  out.rows = [
    { day: day(0), model: 'pro', completed: 5, failed: 5, pending: 0, excluded: 100 },
    { day: day(n), model: 'pro', completed: 8, failed: 2, pending: 1, excluded: 3 },
    { day: day(n), model: 'old', completed: 0, failed: 0, pending: 0, excluded: 0 },
    { day: day(n + 1), model: 'demoimg2', completed: 20, failed: 0, pending: 0, excluded: 0 },
    { day: day(days - 1), model: 'pro', completed: 1, failed: 0, pending: 2, excluded: 4 },
  ];
  out.total = null;
} else if (metric === 'success') {
  out.rows = [];
  out.total = { day: '合计', usage_count: 80, refund_count: 8, excluded_usage_count: 30, excluded_refund_count: 25, success_rate: 0.9 };
} else if (metric === 'payments' && days > 7) {
  out.rows = [{ day: '2026-01-02', type: 'subscription', status: 'active', paid: true, payments: 2, users: 2 }];
  out.total = null;
} else if ((metric === 'hourly' || metric === 'sofar') && site === 'blog') {
  console.error('查询失败（42883）：库里还没有按小时汇总的函数 overview_by'); process.exit(1);
} else if (metric === 'hourly') {
  // 昨天 24 个小时每小时 1 个注册，今天到现在 4 个小时每小时 2 个
  const h = (d, i, n) => ({ hour: d + 'T' + String(i).padStart(2, '0') + ':00', signups: n, active_users: 1, generations: n, usage_count: n, refund_count: 0, credits_used: n, paid_payments: 0 });
  out.rows = [...Array.from({ length: 24 }, (_, i) => h('2026-01-07', i, 1)), ...Array.from({ length: 4 }, (_, i) => h('2026-01-08', i, 2))];
  out.total = null;
} else if (metric === 'sofar') {
  // 每天都只算到现在这个时刻：昨天到 03:30、今天到 03:30
  out.rows = [
    { day: '2026-01-07', signups: 4, active_users: 3, generations: 4, usage_count: 5, refund_count: 1, credits_used: 10, paid_payments: 0, until_time: '03:30' },
    { day: '2026-01-08', signups: 8, active_users: 6, generations: 8, usage_count: 9, refund_count: 1, credits_used: 18, paid_payments: 1, until_time: '03:30' },
  ];
  out.total = null;
} else { out.rows = []; out.total = null; }
console.log(JSON.stringify(out));
`);
process.env.JOT_SITE_STATS = FAKE;
process.env.JOT_DATA = path.join(tmp, 'data-unit');

const calls = () => (fs.existsSync(CALLS) ? fs.readFileSync(CALLS, 'utf8').trim().split('\n').filter(Boolean) : []);
const { listSites, siteStats, siteSummary, siteStatsTool, statsText, clearSiteCache, isSiteName, tally, splitPeriods, sitesBoard, siteReport } = await import('../src/sites.mjs');

test('列站点：只认合法的名字', async () => {
  assert.deepEqual(await listSites(), ['shop', 'blog']);
  assert.equal(isSiteName('nano-banana'), true);
  assert.equal(isSiteName('a b'), false);
  assert.equal(isSiteName('../x'), false);
});

test('查指标：参数校验、缓存 15 分钟、fresh 重新查', async () => {
  await assert.rejects(siteStats({ site: 'a;rm -rf', metric: 'overview' }), /站点名不对/);
  await assert.rejects(siteStats({ site: 'shop', metric: 'drop' }), /指标只能是/);
  await assert.rejects(siteStats({ site: 'shop', days: 0 }), /天数/);
  await assert.rejects(siteStats({ site: 'shop', days: 182 }), /天数/);
  await assert.rejects(siteStats({ site: 'shop', days: '7; x' }), /天数/);

  clearSiteCache();
  const before = calls().length;
  const [a, b] = await Promise.all([siteStats({ site: 'shop' }), siteStats({ site: 'shop' })]);
  assert.equal(a.total.signups, 7);
  assert.equal(a, b, '同时来的两次请求只跑一次脚本');
  await siteStats({ site: 'shop' });
  assert.equal(calls().length - before, 1, '缓存期内不再跑脚本');
  assert.equal(calls().at(-1), '--site shop --metric overview --days 7 --json');
  await siteStats({ site: 'shop', fresh: true });
  assert.equal(calls().length - before, 2);
  assert.ok(!Number.isNaN(Date.parse(a.fetched_at)));
});

test('脚本报错：带出脚本的说明，失败不进缓存', async () => {
  await assert.rejects(siteStats({ site: 'broken' }), (e) => e.status === 502 && /28P01/.test(e.message));
  const n = calls().length;
  await assert.rejects(siteStats({ site: 'broken' }), /28P01/);
  assert.equal(calls().length, n + 1);
});

test('项目页的一屏：总览、累计用户、前 6 个模型', async () => {
  clearSiteCache();
  const s = await siteSummary('shop');
  assert.equal(s.total_users, 1234);
  // 和数据页、总览同一份数：7 个完整日和再往前 7 天，今天单独给
  const board = (await sitesBoard({ days: 7 })).sites.find((x) => x.site === 'shop');
  assert.deepEqual([s.now, s.prev, s.today], [board.now, board.prev, board.today]);
  assert.equal(s.rows.length, 7);
  assert.ok(!s.rows.some((r) => r.day === s.today.day), '没过完的今天不算进合计');
  // 模型也只数这 7 个完整日：减掉今天的，重新排，只有今天才有量的不列
  assert.deepEqual(s.models.map((m) => `${m.model} ${m.tasks}`), ['m1 79', 'm2 78', 'm3 77', 'm4 76', 'm5 75', 'm6 74']);
  assert.equal(s.models_total, 7);
  assert.equal(s.timezone, 'UTC');
});

test('给 Agent 的文字：带表头、合计、估算说明；站点可省可模糊', async () => {
  const text = statsText(await siteStats({ site: 'shop' }));
  assert.match(text, /^网站 shop · overview · 最近 7 天（按 UTC 分天/);
  assert.match(text, /日期 \| 注册 \| 活跃用户/);
  assert.match(text, /2026-01-01 \| 3 \| 5 \| 40 \| 50 \| 10 \| 200 \| 1 \| 80\.0%/);
  assert.match(text, /2026-01-02 .* \| -$/m, '没有消耗的那天成功率是 -');
  assert.match(text, /合计 \| 7 \| - \|/);
  assert.match(text, /估算成功率 = 1 − 退款笔数 ÷ 消耗笔数/);
  assert.match(text, /不能跨天相加/);

  await assert.rejects(siteStatsTool({}), /有多个站点.*shop、blog/);
  await assert.rejects(siteStatsTool({ site: 'nope' }), /没有站点“nope”/);
  assert.match(await siteStatsTool({ site: 'SHOP', metric: 'usage', days: 14 }), /^网站 shop · usage · 最近 14 天/);
  assert.match(await siteStatsTool({ site: 'shop', metric: '乱写', days: 9999 }), /overview · 最近 90 天/);
  assert.match(await siteStatsTool({ site: 'shop', metric: 'credits' }), /没有 credits 数据/);
  // 按小时的最多看 2 天，同一时刻的不给天数默认 2 天
  const hourly = await siteStatsTool({ site: 'shop', metric: 'hourly', days: 30 });
  assert.match(hourly, /^网站 shop · hourly · 最近 2 天/);
  assert.match(hourly, /^小时（UTC） \| 注册/m);
  assert.match(hourly, /2026-01-08T03:00 \| 2 \|/);
  assert.match(hourly, /不能加起来/);
  const sofar = await siteStatsTool({ site: 'shop', metric: 'sofar' });
  assert.match(sofar, /^网站 shop · sofar · 最近 2 天/);
  assert.match(sofar, /只算到 UTC 03:30/);

  const { callTool } = await import('../src/lookup.mjs');
  assert.match(await callTool('site_stats', { site: 'shop' }), /^网站 shop/);

  // shipany 模板的站：成功率按任务的最终状态算，表头和说明跟着换，不说“估算”
  const tasks = statsText(await siteStats({ site: 'blog' }));
  assert.match(tasks, /成功生成 \| 任务数 \| 失败数 \| 消耗积分 \| 已付订单 \| 成功率$/m);
  assert.match(tasks, /按每个任务的最终状态算.*不是估算/);
  assert.doesNotMatch(tasks, /估算成功率|退款笔数/);
  const health = (basis) => statsText({ site: 'x', metric: 'health', days: 7, basis, rows: [{ day: '2026-01-01', model: 'm', completed: 1, failed: 1, fail_rate: 0.5 }], total: null });
  assert.match(health('tasks'), /所有模型都有/);
  assert.match(health('refunds'), /只有走任务表的模型才有/);
});

test('数据页：只拿完整的日子对比，今天单独放', async () => {
  const day = (signups, usage, refund, active = 4) => ({ signups, active_users: active, generations: usage - refund, usage_count: usage, refund_count: refund, credits_used: usage * 2, paid_payments: 1 });
  const t = tally([day(1, 10, 5, 3), day(2, 10, 1, 6)]);
  assert.deepEqual(t, { signups: 3, active_avg: 5, generations: 14, paid_payments: 2, credits_used: 40, usage_count: 20, refund_count: 6, success_rate: 0.7 });
  assert.equal(tally([]).success_rate, null, '没有消耗就没有成功率');
  assert.equal(tally([day(1, 2, 9)]).success_rate, 0, '退款比消耗多也不出负数');

  const rows = [day(1, 10, 5), day(2, 10, 5), day(3, 10, 1), day(4, 10, 1), day(99, 1, 0)];
  const s = splitPeriods(rows, 2);
  assert.equal(s.today.signups, 99);
  assert.deepEqual(s.rows.map((r) => r.signups), [3, 4]);
  assert.equal(s.now.signups, 7);
  assert.equal(s.prev.signups, 3);
  assert.equal(splitPeriods(rows.slice(1), 2).prev, null, '前一段不满就不比');

  clearSiteCache();
  const before = calls().length;
  const board = await sitesBoard({ days: 7 });
  assert.equal(board.days, 7);
  assert.deepEqual(board.sites.map((x) => x.site), ['shop', 'blog']);
  assert.deepEqual(board.sites.map((x) => x.basis), ['refunds', 'tasks'], '成功率的口径带给页面');
  const shop = board.sites[0];
  assert.equal(shop.rows.length, 7);
  assert.equal(shop.now.signups, 77);
  assert.equal(shop.prev.signups, 28);
  assert.equal(shop.today.signups, 15);
  assert.equal(shop.now.success_rate, 0.9);
  assert.equal(shop.prev.success_rate, 0.5);
  assert.equal(shop.total_users, 1234);
  assert.ok(calls().slice(before).includes('--site shop --metric overview --days 15 --json'));
  assert.ok(!calls().slice(before).some((c) => / --metric (hourly|sofar) /.test(c)), '一段时间不查按小时的');
  await assert.rejects(sitesBoard({ days: 8 }), /天数只能是/);

  // “今天”：数字是今天到现在，昨天全天只作参照（不给前一段，免得没过完的今天显得在跌），走势给最近 7 个完整日
  const t1 = splitPeriods(rows, 1);
  assert.deepEqual([t1.now.signups, t1.today.signups, t1.yesterday.signups, t1.prev], [99, 99, 4, null]);
  assert.deepEqual(t1.rows.map((r) => r.signups), [1, 2, 3, 4]);
  const tb = await sitesBoard({ days: 1 });
  assert.equal(tb.days, 1);
  assert.deepEqual([tb.sites[0].rows.length, tb.sites[0].now.signups, tb.sites[0].yesterday.signups], [7, 8, 7]);
  assert.ok(calls().includes('--site shop --metric overview --days 8 --json'));
  // 库里有按小时汇总的函数：今天到现在和昨天到同一时刻比，给每小时的数；没有（blog）就照旧，带上为什么
  const [ts, tbg] = tb.sites;
  assert.deepEqual([ts.now.signups, ts.same_time.signups, ts.until, ts.today.day, ts.today.until_time], [8, 4, '03:30', '2026-01-08', undefined]);
  assert.equal(ts.same_time.success_rate, 0.8);
  assert.deepEqual([ts.hours.today.length, ts.hours.yesterday.length, ts.hours.today.at(-1).hour], [4, 24, '2026-01-08T03:00']);
  assert.equal(ts.yesterday.signups, 7, '昨天全天还在，详情页放第二行');
  assert.ok(calls().includes('--site shop --metric hourly --days 2 --json') && calls().includes('--site shop --metric sofar --days 2 --json'));
  assert.equal(tbg.same_time, undefined);
  assert.match(tbg.clock_error, /overview_by/);
  assert.equal(tbg.now.signups, 8, '没有按小时的数，今天的数照旧从按天的来');
  const { withClock } = await import('../src/sites.mjs');
  const one = withClock({ today: { day: '2026-01-08', signups: 1 } }, { hourly: [{ hour: '2026-01-08T00:00', signups: 2 }], sofar: [{ day: '2026-01-08', signups: 2, until_time: '00:10' }] });
  assert.deepEqual([one.same_time, one.hours.yesterday, one.today.signups, one.until], [null, [], 2, '00:10'], '只有今天一行就不比');
  assert.equal(withClock({ a: 1 }, { error: 'x' }).clock_error, 'x');
  const rep = await siteReport('shop', { days: 1 });
  assert.deepEqual([rep.same_time.signups, rep.hours.today.length], [4, 4], '详情页也带');
  await siteReport('shop', { days: 1 });
  for (const m of ['usage', 'credits', 'payments', 'success']) assert.ok(calls().includes(`--site shop --metric ${m} --days 1 --json`), `${m} 只取今天`);
  assert.ok(calls().includes('--site shop --metric health --days 2 --json'), '失败率和昨天比');

  const r = await siteReport('shop', { days: 14 });
  assert.equal(r.rows.length, 14);
  assert.equal(r.models.length, 8, '详情页给全部模型');
  assert.deepEqual(r.excluded, { usage_count: 30, refund_count: 25 });
  assert.equal(r.payments[0].payments, 2);
  assert.deepEqual(r.credits, []);
  assert.equal(r.health.excluded, 7, '排除的任务只算这一段和今天');
  assert.deepEqual(r.health.models.map((m) => m.model).slice(0, 2), ['demoimg2', 'pro'], '按任务量排，没任务的不列');
  assert.equal(r.health.models[0].coverage, null, '作品表里没有这个模型就不算覆盖');
  const m0 = r.health.models.find((m) => m.model === 'm0');
  assert.deepEqual([m0.tracked, m0.generated, m0.coverage, m0.now.fail_rate], [false, 80, 0, null], '作品表有量、任务表没有的模型也列出来');
  const pro = r.health.models[1];
  assert.deepEqual(pro.now, { completed: 8, failed: 2, pending: 1, fail_rate: 0.2 });
  assert.equal(pro.prev.fail_rate, 0.5);
  assert.deepEqual(pro.today, { completed: 1, failed: 0, pending: 2, fail_rate: 0 });
  assert.equal(r.health.models[0].prev.fail_rate, null, '前一段没有任务就没有失败率');
  const { withCoverage } = await import('../src/sites.mjs');
  const cov = withCoverage({ excluded: 0, models: [{ model: 'a', now: { completed: 30, failed: 10, pending: 0, fail_rate: 0.25 }, prev: null, today: { completed: 10, failed: 0, pending: 0, fail_rate: 0 } }] },
    [{ model: 'a', tasks: 120, excluded_tasks: 20 }, { model: 'b', tasks: 5, excluded_tasks: 5 }]);
  assert.deepEqual([cov.models[0].generated, cov.models[0].coverage], [100, 0.4]);
  assert.equal(cov.models.length, 1, '只有排除用户在用的模型不列');
  await assert.rejects(siteReport('broken'), (e) => e.status === 502);
  await assert.rejects(siteReport('a b'), (e) => e.status === 400);
});

test('数据页：按天看过去的某一天，和前一天全天比', async () => {
  const { daysAgo, splitDay } = await import('../src/sites.mjs');
  const now = Date.parse('2026-11-28T03:00:00Z');
  assert.deepEqual([daysAgo(null, now), daysAgo('2026-11-28', now), daysAgo('2026-11-27', now), daysAgo('2026-10-30', now)], [0, 0, 1, 29]);
  assert.throws(() => daysAgo('2026-10-29', now), /最多往回看 29 天/);
  assert.throws(() => daysAgo('2026-11-29', now), /还没到/);
  assert.throws(() => daysAgo('2026-02-30', now), /日期要写成/, '2 月 30 日不会被顺延成 3 月');
  assert.throws(() => daysAgo('11/27', now), (e) => e.status === 400);
  const rows = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'].map((dd, i) => ({ day: `2026-01-${dd}`, signups: i, active_users: 1, generations: 1, usage_count: 1, refund_count: 0, credits_used: 1, paid_payments: 0 }));
  const sd = splitDay(rows, '2026-01-09');
  assert.deepEqual([sd.today.day, sd.now.signups, sd.yesterday.signups, sd.prev, sd.rows.map((r) => r.day.slice(-2))], ['2026-01-09', 8, 7, null, ['02', '03', '04', '05', '06', '07', '08']]);
  assert.equal(splitDay(rows, '2026-01-01').yesterday, null, '窗口里没有前一天就不比');
  assert.equal(splitDay(rows, '2025-12-31'), null);

  process.env.FAKE_REAL_DATES = '1';
  clearSiteCache();
  try {
    const ago = (k) => new Date(Date.now() - k * 864e5).toISOString().slice(0, 10);
    const D = ago(3);
    const before = calls().length;
    const b = await sitesBoard({ days: 1, day: D });
    assert.deepEqual([b.days, b.day, b.past_days], [1, D, 29]);
    const [shop, blog] = b.sites;
    assert.deepEqual([shop.today.day, shop.now.signups, shop.yesterday.signups, shop.total_users, shop.prev], [D, 103, 104, 4997, null], '这一天全天、前一天全天、到这天的累计用户');
    assert.deepEqual([shop.rows.length, shop.rows.at(-1).day], [7, ago(4)], '走势的背景是这一天之前 7 天');
    assert.equal(shop.now.paid_payments, 1);
    assert.equal(shop.yesterday.paid_payments, 0);
    assert.deepEqual([shop.hours.today.length, shop.hours.yesterday.length], [24, 24]);
    assert.ok(shop.hours.today.every((r) => r.hour.startsWith(D)) && shop.hours.yesterday.every((r) => r.hour.startsWith(ago(4))));
    assert.equal(shop.same_time, undefined, '过完的一天不用“同一时刻”');
    assert.match(blog.clock_error, /overview_by/, '没有按小时的函数：照样给按天的数，带上为什么');
    assert.deepEqual([blog.hours, blog.now.signups], [undefined, 103]);
    const made = calls().slice(before);
    for (const c of ['--site shop --metric overview --days 11 --json', '--site shop --metric signups --days 4 --json', '--site shop --metric hourly --days 5 --json']) assert.ok(made.includes(c), c);
    assert.ok(!made.some((c) => / --metric sofar /.test(c)), '过去的一天不查“到同一时刻”');

    assert.equal((await sitesBoard({ days: 1, day: ago(0) })).day, undefined, '选今天就是平常的“今天”');
    assert.equal((await sitesBoard({ days: 7, day: D })).day, undefined, '看几天时不认 day');
    await assert.rejects(sitesBoard({ days: 1, day: ago(30) }), (e) => e.status === 400);
    await assert.rejects(siteStats({ site: 'shop', metric: 'overview', day: D }), (e) => e.status === 400, '按天的指标不能带 day');

    const n0 = calls().length;
    const r = await siteReport('shop', { days: 1, day: D });
    const got = calls().slice(n0);
    for (const m of ['usage', 'credits', 'payments']) assert.ok(got.includes(`--site shop --metric ${m} --days 4 --day ${D} --json`), `${m} 只取那一天`);
    assert.ok(got.includes('--site shop --metric health --days 5 --json'), '失败率和前一天比');
    assert.ok(!got.some((c) => / --metric fails /.test(c)), '失败原因分不出单独一天，不查');
    assert.deepEqual([r.day, r.models[0].model, r.payments[0].payments, r.fails.past], [D, `day-${D}`, 1, true]);
    assert.deepEqual(r.excluded, { usage_count: 3, refund_count: 1 }, '排除的用户只算那一天，不拿合计');
    const pro = r.health.models.find((m) => m.model === 'pro');
    assert.deepEqual([pro.now.failed, pro.prev.failed, pro.today.failed], [3, 4, 0], '那一天和前一天，后面的日子不算');
    assert.ok(!got.some((c) => / --metric sources .*--day /.test(c)), '注册来源分不出单独一天，不按那一天取');
    assert.deepEqual([r.sources.past, r.sources.missing], [true, false], '装了来源记录的站：写明只能看最近几天');
    const pb = await siteReport('blog', { days: 1, day: D });
    assert.deepEqual([pb.sources.past, pb.sources.missing], [true, true], '没装的站按天看也整块不画');
  } finally {
    delete process.env.FAKE_REAL_DATES;
    clearSiteCache();
  }
});

test('注册来源：详情页按组给，没装的站不显示，Agent 能按列合计', async () => {
  const { signupSources, sourcesMissing, withSourceRates } = await import('../src/sites.mjs');
  // 合计和“记到落地页的”注册数（(unknown) 不算记到）
  const src = signupSources([
    { source: 'a', landing_page: '/x', referrer: '(none)', country: 'US', signups: '3', generators: 2, payers: 1, paid_orders: 1, revenue_cents: 990 },
    { source: 'a', landing_page: '(unknown)', referrer: '(none)', country: '(unknown)', signups: 5, generators: 4, payers: 0, paid_orders: 0, revenue_cents: null },
  ]);
  assert.deepEqual(src.total, { signups: 8, generators: 6, payers: 1, paid_orders: 1, revenue_cents: 990 });
  assert.equal(src.tracked, 3);
  assert.equal(src.rows[0].signups, 3, '数字转成数');
  assert.deepEqual(signupSources(null), { rows: [], total: { signups: 0, generators: 0, payers: 0, paid_orders: 0, revenue_cents: 0 }, tracked: 0 });

  assert.ok(sourcesMissing('查询失败（42883）：function stats_x.signup_sources(integer) does not exist'));
  assert.ok(sourcesMissing('库里还没有注册来源统计的函数：……'));
  assert.ok(!sourcesMissing('查询失败（28P01）：password authentication failed'), '连不上不算没装');

  // 详情页：shop 装了，blog 没装（只问一次，一小时内不再跑脚本，fresh 照样问）
  clearSiteCache();
  const r = await siteReport('shop', { days: 7 });
  assert.ok(calls().includes('--site shop --metric sources --days 8 --json'), '这一段加今天');
  assert.deepEqual([r.sources.total.signups, r.sources.tracked, r.sources.rows.length], [10, 5, 3]);
  const b1 = await siteReport('blog', { days: 7 });
  assert.equal(b1.sources.missing, true);
  assert.match(b1.sources.error, /signup_sources/);
  assert.equal(b1.rows.length, 7, '没装来源不影响别的');
  const n0 = calls().length;
  await siteReport('blog', { days: 14 });
  assert.ok(!calls().slice(n0).some((c) => / --metric sources /.test(c)), '没装的站一小时内不再问');
  await siteReport('blog', { days: 14, fresh: true });
  assert.ok(calls().slice(n0).some((c) => / --metric sources /.test(c)), '点刷新照样问');
  const t1 = await siteReport('shop', { days: 1 });
  assert.ok(calls().includes('--site shop --metric sources --days 1 --json'), '“今天”只取今天');
  assert.equal(t1.sources.total.signups, 10);

  // --by 只认这几列，带进缓存的键
  await assert.rejects(siteStats({ site: 'shop', metric: 'sources', by: 'email' }), (e) => e.status === 400);
  await assert.rejects(siteStats({ site: 'shop', metric: 'usage', by: 'source' }), (e) => e.status === 400);
  const a = await siteStats({ site: 'shop', metric: 'sources', days: 7, by: 'source' });
  const b = await siteStats({ site: 'shop', metric: 'sources', days: 7, by: 'source,landing_page' });
  assert.deepEqual([a.rows.length, b.rows.length], [2, 3]);
  assert.ok(calls().includes('--site shop --metric sources --days 7 --by source --json'));

  // 给 Agent：生成率、付费率算好，金额换成美元，最后一行合计；认不出的列丢掉
  const out = withSourceRates({ rows: [{ source: 'a', signups: 4, generators: 3, payers: 1, paid_orders: 2, revenue_cents: 1990 }] });
  assert.deepEqual(out.rows[0], { source: 'a', signups: 4, generators: 3, gen_rate: 0.75, payers: 1, pay_rate: 0.25, paid_orders: 2, revenue_usd: 19.9 });
  assert.equal(out.total.source, '合计');
  const txt = await siteStatsTool({ site: 'shop', metric: 'sources', by: 'source，landing_page bogus' });
  assert.ok(calls().includes('--site shop --metric sources --days 7 --by source,landing_page --json'));
  assert.match(txt, /落地页/);
  assert.match(txt, /chatgpt\.com/);
  assert.match(txt, /\/models\/a/);
  assert.match(txt, /生成率/);
  assert.match(txt, /\(unknown\)/);
  assert.match(txt, /utm_source/, '带上口径说明');
  assert.match(await siteStatsTool({ site: 'shop', metric: 'sources' }), /来源（utm_source）/, '默认按来源');
  await assert.rejects(siteStatsTool({ site: 'blog', metric: 'sources' }), /注册来源统计的函数/, 'Agent 问没装的站，照实报');
  await assert.rejects(siteStats({ site: 'shop', metric: 'bots' }), (e) => e.status === 400, '没有这个指标');
});

test('没有脚本：站点列表是空的，查询报 404', async () => {
  process.env.JOT_SITE_STATS = path.join(tmp, 'missing.mjs');
  try {
    assert.deepEqual(await listSites({ fresh: true }), []);
    await assert.rejects(siteStats({ site: 'shop', fresh: true }), (e) => e.status === 404);
    await assert.rejects(siteStatsTool({}), /还没配置任何站点/);
  } finally {
    process.env.JOT_SITE_STATS = FAKE;
    await listSites({ fresh: true });
  }
});

test('服务：项目接站点、读网站数据', async (t) => {
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ organize: { enabled: false }, projects: ['shopapp'] }));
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
    env: { ...process.env, JOT_PORT: String(port), JOT_DATA: data, JOT_BUTLER: empty, JOT_AICODING: empty, JOT_CLAUDE_DIR: empty, JOT_CODEX_HOME: empty, JOT_SITE_STATS: FAKE },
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
  const call = async (method, url, body) => {
    const write = method !== 'GET';
    const res = await fetch(base + url, { method, headers: write ? { 'Content-Type': 'application/json' } : undefined, body: write ? JSON.stringify(body || {}) : undefined });
    return { status: res.status, body: await res.json() };
  };

  assert.deepEqual((await call('GET', '/api/sites')).body, { sites: ['shop', 'blog'] });
  assert.equal((await call('GET', '/api/project/shopapp')).body.site, '');
  assert.equal((await call('PATCH', '/api/project/shopapp', { site: 'a b' })).status, 400);
  assert.equal((await call('PATCH', '/api/project/shopapp', { site: 'shop' })).body.site, 'shop');
  assert.equal((await call('GET', '/api/project/shopapp')).body.site, 'shop');
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'projects.json'), 'utf8')).meta.shopapp.site, 'shop');

  const ok = await call('GET', '/api/site-stats?site=shop');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.total_users, 1234);
  assert.equal(ok.body.models.length, 6);
  assert.equal((await call('GET', '/api/site-stats?site=broken')).status, 502);
  assert.equal((await call('GET', '/api/site-stats?site=')).status, 400);
  assert.equal((await call('GET', `/api/site-stats?site=${encodeURIComponent('../x')}`)).status, 400);

  const board = await call('GET', '/api/data?days=7');
  assert.equal(board.status, 200);
  assert.deepEqual(board.body.projects, { shop: ['shopapp'] });
  assert.equal(board.body.sites[0].now.signups, 77);
  assert.equal((await call('GET', '/api/data?days=8')).status, 400);
  const report = await call('GET', '/api/data/site?site=shop&days=7');
  assert.equal(report.status, 200);
  assert.deepEqual(report.body.projects, ['shopapp']);
  assert.equal(report.body.models.length, 8);
  assert.equal((await call('GET', '/api/data/site?site=broken')).status, 502);
  assert.equal((await call('GET', '/api/data/site?site=')).status, 400);

  const before = calls().length;
  const works = await call('GET', '/api/works/summary?site=shop');
  assert.equal(works.status, 200);
  assert.equal(works.body.counts.total, 509, '7 个完整日：8 天的 612 减掉今天的 103');
  assert.deepEqual(Object.keys(works.body.previews[0]), ['kind', 'media']);
  assert.match(works.body.previews[0].media[0].thumb, /^\/api\/works\/media\?t=/);
  assert.equal(works.body.previews[1].media[0].type, 'audio');
  assert.match(works.body.previews[1].media[0].src, /^\/api\/works\/media\?t=/);
  assert.ok(!JSON.stringify(works.body).includes('private title'));
  assert.ok(calls().slice(before).some((line) => line.startsWith('--site shop --metric works ')));
  assert.ok(calls().slice(before).every((line) => !line.startsWith('--site blog ')));
  assert.equal((await call('GET', '/api/works/summary?site=missing')).status, 404);

  assert.equal((await call('PATCH', '/api/project/shopapp', { site: '' })).body.site, '');
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'projects.json'), 'utf8')).meta?.shopapp, undefined, '断开后不留空壳');
});
