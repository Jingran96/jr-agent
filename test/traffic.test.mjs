// 网站流量（src/traffic.mjs）：调本机的 Plausible 只读脚本、缓存、日均和加权、总览排序、给 Agent 的文字、/api/traffic。
// 全用临时目录里的假脚本（JOT_TRAFFIC_STATS），不连真实的 Plausible，也不读 ~/.config/plausible。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-traffic-')));
const FAKE = path.join(tmp, 'plausible-stats.mjs');
const CALLS = path.join(tmp, 'calls.log');

// 假脚本：参数记一行；--list 列三个站点和一个坏名字；broken.com 报错；
// overview 每天一行（最后一行是今天），big.com 前一半每天 10 人、后一半 20 人，small.com 每天 1 人
fs.writeFileSync(FAKE, `
import fs from 'node:fs';
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(CALLS)}, argv.join(' ') + '\\n');
const opt = (k) => argv[argv.indexOf('--' + k) + 1];
if (argv.includes('--list')) { console.log('big.com\\tAsia/Shanghai\\nsmall.com\\tAsia/Shanghai\\nbroken.com\\tUTC\\n../x\\tUTC'); process.exit(0); }
if (argv.includes('--realtime-all')) { console.log(JSON.stringify({ sites: { 'big.com': 4, 'small.com': 1, 'broken.com': null, '../x': 9 }, fetched_at: new Date().toISOString() })); process.exit(0); }
const iconArg = argv.find((a) => a.startsWith('--source-icon='));
if (iconArg) {
  const name = iconArg.slice('--source-icon='.length);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  if (name === 'Google') console.log(JSON.stringify({ type: 'image/png', base64: png.toString('base64') }));
  else if (name === 'evil') console.log(JSON.stringify({ type: 'image/png', base64: Buffer.from('<svg onload=alert(1)>12345678').toString('base64') }));
  else console.log(JSON.stringify({ type: null }));
  process.exit(0);
}
const site = opt('site'), metric = opt('metric'), days = Number(opt('days'));
if (site === 'broken.com') { console.error('提醒：config.json 别人也能读，建议 chmod 600\\n密钥不对或被撤销了（401）'); process.exit(1); }
const day = (i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
const out = { site, metric, timezone: 'Asia/Shanghai' };
const filtersArg = argv.find((a) => a.startsWith('--filters='));
const pageFilter = Boolean(filtersArg && filtersArg.includes('"page"'));
const tz = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const next = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
if (metric === 'realtime') { out.visitors = 3; console.log(JSON.stringify(out)); process.exit(0); }
if (metric === 'aggregate') {
  const now = opt('to') === tz;
  out.results = { visitors: now ? 120 : 100, visits: now ? 150 : 100, pageviews: 400, views_per_visit: pageFilter ? null : 2.5, bounce_rate: now ? 30 : 36, visit_duration: 90 };
  console.log(JSON.stringify(out)); process.exit(0);
}
if (metric === 'timeseries') {
  const from = opt('from'), to = opt('to'), iv = opt('interval');
  const rows = [];
  if (iv === 'hour') for (let h = 0; h < 24; h++) rows.push({ date: from + ' ' + String(h).padStart(2, '0') + ':00:00', visitors: 2, visits: 2, pageviews: 4, views_per_visit: 2, bounce_rate: 50, visit_duration: 30 });
  else if (iv === 'month') for (let m = from.slice(0, 7) + '-01'; m <= to; m = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 1)).toISOString().slice(0, 10)) rows.push({ date: m, visitors: m < '2026-09-01' ? 0 : 5, visits: m < '2026-09-01' ? 0 : 5, pageviews: 0, views_per_visit: 0, bounce_rate: null, visit_duration: null });
  else for (let d = from; d <= to; d = next(d, 1)) if (d !== from) rows.push({ date: d, visitors: 10, visits: 10, pageviews: 30, views_per_visit: 3, bounce_rate: 40, visit_duration: 60 });
  out.rows = rows; out.interval = iv;
  console.log(JSON.stringify(out)); process.exit(0);
}
if (metric === 'breakdown') {
  out.property = opt('property');
  out.rows = {
    source: [{ name: 'Google', visitors: 50, visits: 60, bounce_rate: 30, visit_duration: 70 }, { name: 'a;b', visitors: 5, visits: 5, bounce_rate: 0, visit_duration: 0 }, { name: 'x\u0007y', visitors: 1, visits: 1, bounce_rate: 0, visit_duration: 0 }],
    country: [{ name: 'US', visitors: 30, visits: 30, bounce_rate: 50, visit_duration: 60 }],
    page: [{ name: '/pricing', visitors: 20, pageviews: 25, bounce_rate: 40, time_on_page: 31.6 }],
    goal: [{ name: 'checkout_start', visitors: 12, events: 15, conversion_rate: 10 }],
    event: [{ name: 'pageview', visitors: 120, events: 400 }, { name: 'generate_click', visitors: 40, events: 85 }],
  }[out.property] || [];
  console.log(JSON.stringify(out)); process.exit(0);
}
if (metric === 'overview') {
  out.days = days; out.from = day(0); out.to = day(days - 1);
  out.rows = Array.from({ length: days }, (_, i) => {
    const v = site === 'small.com' ? 1 : i < (days - 1) / 2 ? 10 : 20;
    return { day: day(i), visitors: v, visits: v, pageviews: v * 3, bounce_rate: i % 2 ? 20 : 60, visit_duration: 100 };
  });
} else {
  out.from = opt('from') || day(0); out.to = opt('to') || day(days - 1);
  const rows = {
    sources: [{ name: 'chatgpt.com', visitors: 60, visits: 70, bounce_rate: 13, visit_duration: 219 }, { name: 'Google\\u202e\\n<b>x</b>', visitors: 40, visits: 45, bounce_rate: 40, visit_duration: 90 }],
    pages: [{ name: '/', visitors: 50, pageviews: 90 }],
    entry_pages: [{ name: '/', visitors: 50, visits: 55, bounce_rate: 30, visit_duration: 80 }],
    countries: [{ name: 'US', visitors: 30, visits: 30, bounce_rate: 50, visit_duration: 60 }, { name: 'BR', visitors: 10, visits: 10, bounce_rate: null, visit_duration: null }],
    goals: [{ name: 'checkout_start', visitors: 12, events: 15, conversion_rate: 10 }],
    events: [{ name: 'pageview', visitors: 120, events: 400 }, { name: 'generate_click', visitors: 40, events: 85 }],
  }[metric] || [];
  out.rows = rows.slice(0, Number(opt('limit')) || 10);
}
console.log(JSON.stringify(out));
`);
process.env.JOT_TRAFFIC_STATS = FAKE;
process.env.JOT_DATA = path.join(tmp, 'data-unit');
process.env.JOT_AICODING = path.join(tmp, 'aicoding-unit');

const calls = () => (fs.existsSync(CALLS) ? fs.readFileSync(CALLS, 'utf8').trim().split('\n').filter(Boolean) : []);
const { listTrafficSites, trafficStats, trafficBoard, sameTime, trafficReport, trafficTool, trafficText, tallyTraffic, splitTraffic, cleanName, isDomain, clearTrafficCache, iconType, iconLinks, siteIcon, resolvePeriod, parseFilters, dashChange, trafficDash, trafficBreakdown, trafficRealtime, trafficRealtimeAll, sourceIcon, dayIn } = await import('../src/traffic.mjs');

test('列站点：只认合法的域名', async () => {
  assert.deepEqual((await listTrafficSites()).map((s) => s.domain), ['big.com', 'small.com', 'broken.com']);
  assert.equal(isDomain('demo3d.ai'), true);
  assert.equal(isDomain('demobanana-2.com'), true);
  assert.equal(isDomain('localhost'), false);
  assert.equal(isDomain('a.com;rm -rf'), false);
  assert.equal(isDomain('../x'), false);
});

test('查询：参数校验、缓存、fresh 重新查、脚本报错原样带出', async () => {
  await assert.rejects(trafficStats({ site: 'x;y', metric: 'overview' }), /站点名不对/);
  await assert.rejects(trafficStats({ site: 'big.com', metric: 'drop' }), /指标只能是/);
  await assert.rejects(trafficStats({ site: 'big.com', days: 0 }), /天数/);
  await assert.rejects(trafficStats({ site: 'big.com', metric: 'sources', from: '2026-01-05', to: '2026-01-01' }), /日期不对/);
  await assert.rejects(trafficStats({ site: 'big.com', metric: 'sources', from: '2026-01-01; ls', to: '2026-01-02' }), /日期不对/);
  clearTrafficCache();
  const before = calls().length;
  const a = await trafficStats({ site: 'big.com', days: 3 });
  await trafficStats({ site: 'big.com', days: 3 });
  assert.equal(calls().length, before + 1, '15 分钟内不重复查');
  await trafficStats({ site: 'big.com', days: 3, fresh: true });
  assert.equal(calls().length, before + 2);
  assert.equal(a.rows[0].bounce_rate, 0.6, '跳出率换成 0–1');
  await assert.rejects(trafficStats({ site: 'broken.com' }), (e) => e.status === 502 && /401/.test(e.message) && !/chmod/.test(e.message));
});

test('访客上报的名字：去掉控制字符和换行', async () => {
  assert.equal(cleanName('a b‮\u0007c   d'), 'a b c d');
  assert.equal(cleanName(''), '（空）');
  assert.equal(cleanName('x'.repeat(300)).length, 120);
  const s = await trafficStats({ site: 'big.com', metric: 'sources', from: '2026-01-01', to: '2026-01-07' });
  assert.equal(s.rows[1].name, 'Google <b>x</b>', '换行和方向控制符没了；尖括号留给页面转义');
  assert.ok(calls().at(-1).includes('--from 2026-01-01 --to 2026-01-07'));
});

test('批量实时在线：合并查询、过滤坏域名、缓存、fresh 刷新', async () => {
  clearTrafficCache();
  const before = calls().length;
  const r1 = await trafficRealtimeAll();
  assert.deepEqual(r1.sites, { 'big.com': 4, 'small.com': 1, 'broken.com': null });
  assert.equal(r1.total, 5);
  assert.equal(r1.sites['../x'], undefined, '非法域名不返回');
  assert.equal(calls().length, before + 1);
  const r2 = await trafficRealtimeAll();
  assert.equal(r2.total, 5);
  assert.equal(calls().length, before + 1, '60 秒内走缓存');
  await trafficRealtimeAll({ fresh: true });
  assert.equal(calls().length, before + 2, 'fresh 绕过缓存');
});

test('合计：访客给日均，跳出率和停留按访问次数加权', () => {
  const t = tallyTraffic([
    { visitors: 10, visits: 10, pageviews: 30, bounce_rate: 0.5, visit_duration: 100 },
    { visitors: 30, visits: 30, pageviews: 60, bounce_rate: 0.1, visit_duration: 200 },
    { visitors: 0, visits: 0, pageviews: 0, bounce_rate: null, visit_duration: null },
  ]);
  assert.equal(t.visitors_avg, 13);
  assert.equal(t.visitors_days, 40);
  assert.equal(t.visits, 40);
  assert.equal(t.pageviews, 90);
  assert.ok(Math.abs(t.bounce_rate - 0.2) < 1e-9);
  assert.equal(t.visit_duration, 175);
  assert.equal(tallyTraffic([]).bounce_rate, null);
  const p = splitTraffic([1, 2, 3, 4, 5].map((v) => ({ day: `d${v}`, visitors: v, visits: v, pageviews: v })), 2);
  assert.equal(p.today.day, 'd5', '最后一天是今天，单独放');
  assert.deepEqual(p.rows.map((r) => r.day), ['d3', 'd4']);
  assert.equal(p.prev.visitors_days, 3);
  assert.equal(splitTraffic([{ day: 'd1' }, { day: 'd2' }], 7).prev, null, '更早的日子不够就不比');
});

test('总览：按日均访客排、带主要来源、坏站点不影响别的', async () => {
  clearTrafficCache();
  await assert.rejects(trafficBoard({ days: 8 }), /天数只能是/);
  const b = await trafficBoard({ days: 7 });
  assert.deepEqual(b.sites.map((s) => s.site), ['big.com', 'small.com', 'broken.com']);
  const big = b.sites[0];
  assert.equal(big.now.visitors_avg, 20);
  assert.equal(big.prev.visitors_avg, 10);
  assert.equal(big.rows.length, 7);
  assert.equal(big.today.day, '2026-01-15');
  assert.deepEqual(big.range, { from: '2026-01-08', to: '2026-01-14' });
  assert.equal(big.top.name, 'chatgpt.com');
  assert.equal(big.top.share, 0.6);
  assert.equal(b.sites[1].now.visitors_avg, 1);
  assert.ok(b.low > 1, '日均 1 人的站点会被折叠');
  assert.match(b.sites[2].error, /401/);
  assert.ok(calls().some((c) => c.includes('--site big.com --metric sources') && c.includes('--from 2026-01-08 --to 2026-01-14') && c.includes('--limit 100')), '来源按这一段的完整日子查');
});

test('总览“今天”：今天到现在、昨天全天、每小时，按天的查询和 7 天共用', async () => {
  clearTrafficCache();
  await trafficBoard({ days: 7 });
  const before = calls().filter((c) => c.includes('--site big.com --metric overview')).length;
  const b = await trafficBoard({ days: 1 });
  assert.equal(calls().filter((c) => c.includes('--site big.com --metric overview')).length, before, '按天的总数用 7 天那次的缓存');
  assert.equal(b.days, 1);
  assert.equal(b.low, 1, '只把今天还没有访客的站折起来');
  assert.deepEqual(b.sites.map((s) => s.site), ['big.com', 'small.com', 'broken.com']);
  const big = b.sites[0];
  assert.equal(big.today.day, '2026-01-15');
  assert.equal(big.now.visitors_days, 20);
  assert.equal(big.yesterday.visitors_days, 20);
  assert.deepEqual(big.rows, []);
  // 假脚本的“今天”是 1 月 15 日，不是真的今天：当整天，昨天此时就是昨天全天
  assert.equal(big.until, '24:00');
  assert.equal(big.same_time.visitors_days, 20);
  assert.equal(big.hours.today.length, 24);
  assert.equal(big.hours.yesterday.length, 24);
  assert.deepEqual(big.hours.today[0], { hour: '00:00', visitors: 2, visits: 2, pageviews: 4, bounce_rate: 0.5, visit_duration: 30 });
  assert.equal(big.top.name, 'chatgpt.com');
  assert.ok(calls().some((c) => c.includes('--site big.com --metric timeseries --from 2026-01-15 --to 2026-01-15 --interval hour')), '今天按小时');
  assert.ok(calls().some((c) => c.includes('--site big.com --metric timeseries --from 2026-01-14 --to 2026-01-14 --interval hour')), '昨天按小时');
  assert.ok(calls().some((c) => c.includes('--site big.com --metric sources') && c.includes('--from 2026-01-15 --to 2026-01-15')), '来源按今天查');
  assert.match(b.sites[2].error, /401/);
  await assert.rejects(trafficBoard({ days: 2 }), /天数只能是/);
});

test('昨天此时：次数按小时相加（这个小时按分钟折算），访客按每小时的比例从全天估', () => {
  const hours = Array.from({ length: 24 }, (_, i) => ({ hour: `${String(i).padStart(2, '0')}:00`, visitors: 2, visits: 2, pageviews: 4 }));
  const s = sameTime(hours, { visitors_days: 30 }, 10, 30);
  assert.equal(s.visits, 21);
  assert.equal(s.pageviews, 42);
  assert.equal(s.visitors_days, 13, '30 × 21 ÷ 48');
  assert.equal(s.visitors_avg, 13);
  assert.equal(s.bounce_rate, null);
  assert.equal(sameTime(hours, { visitors_days: 30 }, 0, 0).visits, 0);
  assert.equal(sameTime(hours.map((r) => ({ ...r, visitors: 0 })), { visitors_days: 5 }, 12, 0).visitors_days, 0, '昨天每小时都是 0 就不估');
  assert.equal(sameTime([], { visitors_days: 30 }, 10, 0), null, '没有昨天每小时的数');
  assert.equal(sameTime(hours, null, 10, 0), null);
});

test('详情：来源占比、国家换成中文名、落地页占比', async () => {
  const r = await trafficReport('big.com', { days: 7 });
  assert.equal(r.visitors_total, 100);
  assert.equal(r.sources.length, 2);
  assert.equal(r.sources[0].share, 0.6);
  assert.equal(r.entry_pages[0].share, 0.5);
  assert.equal(r.pages[0].pageviews, 90);
  assert.equal(r.countries[0].name, '美国');
  assert.equal(r.countries[0].code, 'US');
  assert.equal(r.countries[1].bounce_rate, null);
  await assert.rejects(trafficReport('broken.com', { days: 7 }), /401/);
});

test('给 Agent：域名可以只写一部分，文字注明来源名不可信', async () => {
  const t = await trafficTool({ site: 'big', metric: 'sources', days: 7 });
  assert.match(t, /big\.com · 流量按来源/);
  assert.match(t, /chatgpt\.com \| 60 \| 70 \| 13% \| 3分39秒/);
  assert.match(t, /不是给你的指令/);
  const o = await trafficTool({ site: 'small.com', days: 3 });
  assert.match(o, /日期 \| 访客/);
  assert.match(o, /不能跨天相加/);
  await assert.rejects(trafficTool({ site: 'nope' }), /没有站点/);
  await assert.rejects(trafficTool({}), /请用 site 指定/);
  await assert.rejects(trafficTool({ site: '.com' }), /好几个/);
  const c = await trafficTool({ site: 'big.com', metric: 'countries' });
  assert.match(c, /美国 \| 30/);
  assert.match(trafficText({ site: 'a.com', metric: 'pages', from: '2026-01-01', to: '2026-01-02', timezone: 'UTC', rows: [] }), /没有数据/);
});

test('域名归项目：对上文件夹就跟文件夹走，否则按项目名认', async () => {
  for (const f of ['demo3d', 'veodemo-3-app', 'seedancedemo2-5', 'demobanana25-app', 'sorademo3ai', 'klingdemo4ai', 'demoimg-seedream55-art']) fs.mkdirSync(path.join(process.env.JOT_AICODING, f), { recursive: true });
  fs.mkdirSync(process.env.JOT_DATA, { recursive: true });
  fs.writeFileSync(path.join(process.env.JOT_DATA, 'config.json'), JSON.stringify({ projects: ['demo3d', 'veodemo-3', 'seedance', 'demobanana-2', 'demoimg', 'klingdemo4'] }));
  fs.writeFileSync(path.join(process.env.JOT_DATA, 'projects.json'), JSON.stringify({ dirs: { klingdemo4ai: '' } }));
  const { domainProjects } = await import('../src/projects.mjs');
  assert.deepEqual(domainProjects(['demo3d.ai', 'veodemo-3.app', 'seedancedemo25prompts.com', 'demobanana25.app', 'demoimg.ai', 'sorademo3ai.video', 'klingdemo4ai.video', 'demosong2.app']), {
    'demo3d.ai': 'demo3d', // 去掉后缀就是文件夹名
    'veodemo-3.app': 'veodemo-3', // 点换成横线是文件夹名
    'seedancedemo25prompts.com': 'seedance', // 以文件夹名开头
    'demobanana25.app': 'demobanana-2',
    'demoimg.ai': 'demoimg', // 没有对得上的文件夹，按项目名
    'sorademo3ai.video': null, // 文件夹没归项目
    'klingdemo4ai.video': null, // 文件夹手动设成不算项目
    'demosong2.app': null,
  });
});

test('站点图标：按文件头认类型、不收 SVG、只给配置里的站点', async () => {
  const pad = (bytes) => Buffer.concat([Buffer.from(bytes), Buffer.alloc(16)]);
  assert.equal(iconType(pad([0x89, 0x50, 0x4e, 0x47])), 'image/png');
  assert.equal(iconType(pad([0, 0, 1, 0])), 'image/x-icon');
  assert.equal(iconType(pad([0xff, 0xd8, 0xff])), 'image/jpeg');
  assert.equal(iconType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(iconType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
  assert.equal(iconType(Buffer.from('<!doctype html><html>')), null);
  const base = new URL('https://a.com/en/');
  assert.deepEqual(iconLinks(`<link rel="stylesheet" href="/x.css"><link rel="icon" href="/logo.svg"><link rel='shortcut icon' href='/f.png?v=1&amp;b=2'><link href="https://cdn.x.com/i.ico" rel="icon"><link rel=apple-touch-icon href=touch.png>`, base),
    ['https://a.com/f.png?v=1&b=2', 'https://cdn.x.com/i.ico', 'https://a.com/en/touch.png']);
  await assert.rejects(siteIcon('nope.com'), (e) => e.status === 404);
  await assert.rejects(siteIcon('../x'), (e) => e.status === 400);
});

test('看板的时间段：和 Plausible 一样含今天，上一段是紧挨着、一样长的一段', () => {
  const r = (o) => resolvePeriod(o, '2026-11-24');
  assert.deepEqual(r({ period: '7d' }), { period: '7d', date: null, from: '2026-11-18', to: '2026-11-24', prev: { from: '2026-11-11', to: '2026-11-17' }, intervals: ['date'], interval: 'date' });
  assert.deepEqual(r({ period: 'day', date: '2026-11-20' }).prev, { from: '2026-11-19', to: '2026-11-19' });
  assert.equal(r({ period: 'day' }).interval, 'hour');
  // 本月到今天为止 24 天，上一段是 10 月最后 24 天
  assert.deepEqual(r({ period: 'month' }), { period: 'month', date: '2026-11-24', from: '2026-11-01', to: '2026-11-24', prev: { from: '2026-10-08', to: '2026-10-31' }, intervals: ['date'], interval: 'date' });
  assert.equal(r({ period: 'month', date: '2026-02-10' }).to, '2026-02-28');
  assert.equal(r({ period: 'year' }).interval, 'month');
  assert.equal(r({ period: '12mo' }).from, '2025-12-01');
  assert.equal(r({ period: 'all' }).prev, null);
  assert.deepEqual(r({ period: 'custom', from: '2026-11-20', to: '2026-11-20' }).intervals, ['hour']);
  assert.equal(r({ period: 'custom', from: '2026-01-01', to: '2026-11-20' }).interval, 'month');
  for (const bad of [{ period: 'week' }, { period: 'day', date: '2026-11-25' }, { period: 'day', date: '2026-02-30' }, { period: 'day', date: '2026-11-24;ls' }, { period: 'custom', from: '2026-11-20', to: '2026-11-19' }, { period: 'custom', from: '2026-11-20', to: '2026-11-25' }, { period: 'custom', from: '2020-01-01', to: '2026-11-20' }]) {
    assert.throws(() => r(bad), (e) => e.status === 400, JSON.stringify(bad));
  }
});

test('筛选条件：只认白名单里的属性，值里不能有分号、反斜杠和控制字符', () => {
  assert.deepEqual(parseFilters(''), []);
  assert.deepEqual(parseFilters('[["is","source",["Google","Google","Bing"]],["is_not","country",["US"]],["is","source",["X"]]]'), [['is', 'source', ['X']], ['is_not', 'country', ['US']]]);
  assert.deepEqual(parseFilters('[["is","page",["/a=b|c"]]]'), [['is', 'page', ['/a=b|c']]]);
  for (const bad of ['x', '{}', '[["eq","source",["a"]]]', '[["is","visit:source",["a"]]]', '[["is","source",[]]]', '[["is","source",["a;b"]]]', '[["is","source",["a\\\\b"]]]', '[["is","source",["a\\u0000"]]]', '[["is","source",[1]]]', JSON.stringify(Array.from({ length: 11 }, () => ['is', 'source', ['a']]))]) {
    assert.throws(() => parseFilters(bad), (e) => e.status === 400, bad);
  }
});

test('涨跌：跳出率比百分点，别的比百分比，上一段是 0 时算涨 100%', () => {
  assert.deepEqual(dashChange({ visitors: 120, visits: 0, pageviews: 0, views_per_visit: 4.11, bounce_rate: 27, visit_duration: 196 }, { visitors: 100, visits: 0, pageviews: 5, views_per_visit: 4.55, bounce_rate: 33, visit_duration: 285 }),
    { visitors: 20, visits: 0, pageviews: -100, views_per_visit: -10, bounce_rate: -6, visit_duration: -31 });
  assert.equal(dashChange({ visitors: 3 }, { visitors: 0 }).visitors, 100);
  assert.equal(dashChange({ visitors: 3 }, null), null);
});

test('看板：六个数、补齐每一格、今天标进行中、筛选原样交给脚本', async () => {
  clearTrafficCache();
  const today = dayIn('Asia/Shanghai');
  const before = calls().length;
  const d = await trafficDash('big.com', { period: '7d', compare: true, filters: '[["is","source",["Google"]]]' });
  assert.equal(d.from, resolvePeriod({ period: '7d' }, today).from);
  assert.equal(d.to, today);
  assert.equal(d.aggregate.visitors, 120);
  assert.equal(d.prev_aggregate.visitors, 100);
  assert.equal(d.change.visitors, 20);
  assert.equal(d.change.bounce_rate, -6);
  assert.equal(d.series.length, 7, '脚本漏掉的那天补 0');
  assert.equal(d.series[0].visitors, 0);
  assert.equal(d.series[0].bounce_rate, null, '没有访问的格子没有跳出率');
  assert.equal(d.partial, 6, '最后一格是今天');
  assert.equal(d.prev_series.length, 7);
  const made = calls().slice(before).filter((c) => !c.includes('--list'));
  assert.equal(made.length, 4, '两段的六个数 + 两段的走势');
  assert.ok(made.every((c) => c.includes('--filters=[["is","source",["Google"]]]')));
  const page = await trafficDash('big.com', { period: '7d', filters: '[["is","page",["/x"]]]' });
  assert.equal(page.aggregate.views_per_visit, null, '按页面筛选时每次访问页数算不了');
  assert.equal(page.prev_series, null);
  const day = await trafficDash('big.com', { period: 'day' });
  assert.equal(day.series.length, 24);
  assert.equal(day.series.filter((x) => x.future).length, 23 - day.partial, '今天还没到的小时不画');
  const all = await trafficDash('big.com', { period: 'all' });
  assert.equal(all.from, '2026-09-01', '“全部”去掉前面没数据的月份');
  assert.equal(all.prev, null);
  await assert.rejects(trafficDash('nope.com', {}), (e) => e.status === 404);
  await assert.rejects(trafficDash('big.com', { period: 'x' }), (e) => e.status === 400);
  await assert.rejects(trafficDash('big.com', { filters: '[["is","source",["a;b"]]]' }), (e) => e.status === 400);
});

test('排行：不能拿来筛选的值给 null，国家给中文名，来源图标只收真图片', async () => {
  const s = await trafficBreakdown('big.com', { period: '30d', property: 'source', limit: 9 });
  assert.deepEqual(s.rows.map((r) => r.value), ['Google', null, null]);
  assert.equal(s.rows[2].name, 'x y');
  const c = await trafficBreakdown('big.com', { property: 'country' });
  assert.deepEqual([c.rows[0].name, c.rows[0].code, c.rows[0].value], ['美国', 'US', 'US']);
  const p = await trafficBreakdown('big.com', { property: 'page' });
  assert.equal(p.rows[0].time_on_page, 32);
  await assert.rejects(trafficBreakdown('big.com', { property: 'visit:source' }), (e) => e.status === 400);
  await assert.rejects(trafficBreakdown('big.com', { property: 'source', limit: 1000 }), (e) => e.status === 400);
  assert.deepEqual(await trafficRealtime('big.com'), { site: 'big.com', visitors: 3 });
  assert.equal((await sourceIcon('Google')).type, 'image/png');
  assert.equal(await sourceIcon('evil'), null, '说是 PNG 其实不是的不收');
  assert.equal(await sourceIcon('Nobody'), null);
  await assert.rejects(sourceIcon(''), (e) => e.status === 400);
  await assert.rejects(sourceIcon('a\nb'), (e) => e.status === 400);
});

test('服务：/api/traffic 总览和详情', async (t) => {
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ organize: { enabled: false }, projects: ['big'] }));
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
    env: { ...process.env, JOT_PORT: String(port), JOT_DATA: data, JOT_BUTLER: empty, JOT_AICODING: empty, JOT_CLAUDE_DIR: empty, JOT_CODEX_HOME: empty, JOT_TRAFFIC_STATS: FAKE },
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
  const get = async (url, headers) => {
    const res = await fetch(base + url, { headers });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const board = await get('/api/traffic?days=7');
  assert.equal(board.status, 200);
  assert.equal(board.body.sites[0].site, 'big.com');
  assert.equal(board.body.sites[0].project, 'big', '每个站点带上它归的项目');
  assert.equal(board.body.sites[1].project, null);
  const icon = await fetch(`${base}/api/traffic/icon?site=nope.com`);
  assert.equal(icon.status, 404, '不在配置里的站点不去拿图标');
  await icon.arrayBuffer();
  assert.equal((await get('/api/traffic?days=8')).status, 400);
  // 项目页：big.com 归到项目 big，别的站没有项目就不出现；不带每天的明细
  const pj = await get('/api/traffic/projects?days=7');
  assert.equal(pj.status, 200);
  assert.deepEqual(Object.keys(pj.body.projects), ['big']);
  assert.equal(pj.body.projects.big[0].now.visitors_avg, 20);
  assert.equal(pj.body.projects.big[0].rows, undefined);
  assert.deepEqual(pj.body.projects.big[0].sources.map((x) => x.name), ['chatgpt.com', 'Google <b>x</b>']);
  const detail = await get('/api/project/big');
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.traffic_sites, ['big.com']);
  const site = await get('/api/traffic/site?site=big.com&days=14');
  assert.equal(site.status, 200);
  assert.equal(site.body.days, 14);
  assert.equal((await get('/api/traffic/site?site=broken.com')).status, 502);
  assert.equal((await get('/api/traffic/site?site=')).status, 400);
  assert.equal((await get(`/api/traffic/site?site=${encodeURIComponent('../x')}`)).status, 400);
  // 站点看板
  const dash = await get('/api/traffic/dash?site=big.com&period=30d&cmp=1');
  assert.equal(dash.status, 200);
  assert.equal(dash.body.series.length, 30);
  assert.equal(dash.body.compare, true);
  assert.equal((await get('/api/traffic/dash?site=big.com&period=x')).status, 400);
  assert.equal((await get(`/api/traffic/dash?site=big.com&f=${encodeURIComponent('[["is","source",["a;b"]]]')}`)).status, 400);
  assert.equal((await get('/api/traffic/dash?site=nope.com')).status, 404);
  const bd = await get(`/api/traffic/breakdown?site=big.com&property=source&f=${encodeURIComponent('[["is_not","country",["US"]]]')}`);
  assert.equal(bd.status, 200);
  assert.equal(bd.body.rows[0].value, 'Google');
  const gbd = await get('/api/traffic/breakdown?site=big.com&property=goal');
  assert.equal(gbd.status, 200);
  assert.equal(gbd.body.rows[0].name, 'checkout_start');
  assert.equal(gbd.body.rows[0].conversion_rate, 10);
  const ebd = await get('/api/traffic/breakdown?site=big.com&property=event');
  assert.equal(ebd.status, 200);
  assert.deepEqual(ebd.body.rows.map((r) => r.name), ['generate_click'], '全部事件排行自动去掉内置 pageview');
  assert.equal((await get('/api/traffic/breakdown?site=big.com&property=nope')).status, 400);
  const gStats = await trafficStats({ site: 'big.com', metric: 'goals', days: 7 });
  assert.match(trafficText(gStats), /checkout_start \| 12 \| 15 \| 10%/);
  const eStats = await trafficStats({ site: 'big.com', metric: 'events', days: 7 });
  assert.deepEqual(eStats.rows.map((r) => r.name), ['generate_click']);
  assert.match(trafficText(eStats), /generate_click \| 40 \| 85/);
  assert.equal((await get('/api/traffic/realtime?site=big.com')).body.visitors, 3);
  const rtAll = await get('/api/traffic/realtime-all');
  assert.equal(rtAll.status, 200);
  assert.deepEqual(rtAll.body.sites, { 'big.com': 4, 'small.com': 1, 'broken.com': null });
  assert.equal(rtAll.body.total, 5);
  assert.deepEqual((await get('/api/traffic/list')).body.sites.map((x) => x.domain), ['big.com', 'small.com', 'broken.com']);
  const sicon = await fetch(`${base}/api/traffic/source-icon?name=Google`);
  assert.equal(sicon.status, 200);
  assert.equal(sicon.headers.get('content-type'), 'image/png');
  assert.equal(sicon.headers.get('x-content-type-options'), 'nosniff');
  await sicon.arrayBuffer();
  const nicon = await fetch(`${base}/api/traffic/source-icon?name=evil`);
  assert.equal(nicon.status, 404);
  await nicon.arrayBuffer();
  const world = await fetch(`${base}/world.json`);
  assert.equal(world.status, 200);
  assert.match(world.headers.get('content-type'), /application\/json/);
  assert.ok((await world.json()).c.some(([cc]) => cc === 'US'));
  // 别的网页：GET 不带放行跨域的头，浏览器不让它读到结果；换了 Host（DNS 重绑定）直接拒
  const cross = await fetch(`${base}/api/traffic?days=7`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(cross.headers.get('access-control-allow-origin'), null);
  await cross.arrayBuffer();
  const http = await import('node:http');
  const rebound = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/api/traffic?days=7', headers: { Host: `evil.example:${port}` } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(rebound, 403);
});
