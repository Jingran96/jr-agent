// 站点档案（src/registry.mjs）和项目页的搜索数据（src/gsc.mjs）。
// 全用临时目录：假档案（JOT_SITES）、自己建的 SQLite 归档（JOT_GSC_DB），不读 ~/.config/jingran，也不连 GSC。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-gsc-')));
const AI = path.join(tmp, 'aicoding');
const DATA = path.join(tmp, 'data');
process.env.JOT_DATA = DATA;
process.env.JOT_AICODING = AI;
delete process.env.JOT_SITES;
delete process.env.JOT_GSC_DB;

for (const f of ['nano-banana-demoimg', 'demoshorts/demoshorts-6-1', 'klingdemo4ai', 'demo3d']) fs.mkdirSync(path.join(AI, f), { recursive: true });
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ projects: ['demoimg', 'demoshorts', 'shorts', 'klingdemo4', 'demo3d'] }));
// demoshorts 文件夹手动归到 shorts，klingdemo4ai 文件夹手动设成不算项目
fs.writeFileSync(path.join(DATA, 'projects.json'), JSON.stringify({ dirs: { demoshorts: 'shorts', klingdemo4ai: '' } }));

const SITES = path.join(tmp, 'sites.json');
const site = (domain, more = {}) => ({ domain, status: 'live', project: null, ...more });
fs.writeFileSync(SITES, JSON.stringify({
  sites: [
    site('DEMOIMG.ai', { project: 'demoimg', aliases: ['banana-demo.com', 'not a domain'], dir: path.join(AI, 'nano-banana-demoimg'), stats: 'nano-banana' }),
    site('demoimg-two.app', { project: 'demoimg' }),
    site('demoimg-gone.app', { project: 'demoimg' }), // 档案里在运营，但归档里没有（GSC 读不到）
    site('demofruit2.org', { project: 'demoimg', status: 'paused' }),
    site('demoshorts.studio', { project: 'demoshorts', dir: path.join(AI, 'demoshorts/demoshorts-6-1') }),
    site('klingdemo4ai.video', { project: 'klingdemo4', dir: path.join(AI, 'klingdemo4ai') }),
    site('demo3d.ai'), // 档案没写项目，照旧按文件夹认
    site('ghost.app', { project: 'not-a-project', dir: 'relative/path' }),
    site('../x', { project: 'demoimg' }),
    { project: 'demoimg' },
  ],
}));

const { registryFile, registrySite, registrySites } = await import('../src/registry.mjs');
const { domainProjects, matchName, projectFolders, projectNames, projectOfDir, siteProjects } = await import('../src/projects.mjs');
const { gscFile, gscProjects, gscOverview, gscSite, gscTable, parseFilter, countryOf } = await import('../src/gsc.mjs');

test('测试环境默认不读真实档案和归档', () => {
  assert.equal(registryFile(), null);
  assert.deepEqual(registrySites(), []);
  assert.equal(gscFile(), null);
});

test('站点档案：域名小写、坏条目丢掉、旧域名和 www 都认', () => {
  process.env.JOT_SITES = SITES;
  const sites = registrySites();
  assert.deepEqual(sites.map((s) => s.domain), ['demoimg.ai', 'demoimg-two.app', 'demoimg-gone.app', 'demofruit2.org', 'demoshorts.studio', 'klingdemo4ai.video', 'demo3d.ai', 'ghost.app']);
  const demoimg = registrySite('www.Banana-Demo.com');
  assert.equal(demoimg.domain, 'demoimg.ai');
  assert.deepEqual(demoimg.aliases, ['banana-demo.com']);
  assert.equal(demoimg.stats, 'nano-banana');
  assert.equal(registrySite('ghost.app').dir, null); // 相对路径不算
  assert.equal(registrySite('demofruit2.org').status, 'paused');
  assert.equal(registrySite('nope.com'), null);
});

test('站点档案：文件改了就重读，读坏了是空列表', () => {
  process.env.JOT_SITES = path.join(tmp, 'sites-edit.json');
  fs.writeFileSync(process.env.JOT_SITES, JSON.stringify({ sites: [site('a.com')] }));
  assert.equal(registrySites().length, 1);
  fs.writeFileSync(process.env.JOT_SITES, JSON.stringify({ sites: [site('a.com'), site('b.com')] }));
  fs.utimesSync(process.env.JOT_SITES, new Date(), new Date(Date.now() + 5000));
  assert.equal(registrySites().length, 2);
  fs.writeFileSync(process.env.JOT_SITES, '{ 坏的');
  fs.utimesSync(process.env.JOT_SITES, new Date(), new Date(Date.now() + 10000));
  assert.deepEqual(registrySites(), []);
  process.env.JOT_SITES = path.join(tmp, 'missing.json');
  assert.deepEqual(registrySites(), []);
});

test('域名归项目：手动归的文件夹 > 档案写的项目 > 按名字认', () => {
  process.env.JOT_SITES = SITES;
  assert.deepEqual(domainProjects(['demoimg.ai', 'banana-demo.com', 'demoshorts.studio', 'klingdemo4ai.video', 'demo3d.ai', 'ghost.app', 'demoimg-two.app']), {
    'demoimg.ai': 'demoimg', // 文件夹没手动归过，用档案的
    'banana-demo.com': 'demoimg', // 旧域名跟着新域名走
    'demoshorts.studio': 'shorts', // 嵌套目录按第一层文件夹，手动归的优先
    'klingdemo4ai.video': null, // 文件夹手动设成不算项目
    'demo3d.ai': 'demo3d', // 档案没写项目，按文件夹名
    'ghost.app': 'not-a-project', // 档案写的项目不在项目列表里，自己算一个项目
    'demoimg-two.app': 'demoimg', // 没有目录，用档案的
  });
});

test('档案里在运营、没归到项目的站自己算一个项目：名字、文件夹、网站数据都接上，暂停的不加', () => {
  const file = path.join(tmp, 'sites-auto.json');
  fs.mkdirSync(path.join(AI, 'duo/one/.git'), { recursive: true });
  fs.mkdirSync(path.join(AI, 'duo/two/.git'), { recursive: true });
  fs.mkdirSync(path.join(AI, 'solo-repo/.git'), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ sites: [
    site('solo.app', { dir: path.join(AI, 'solo-repo'), stats: 'solo-db' }),
    site('one.ai', { dir: path.join(AI, 'duo/one') }),
    site('two.ai', { dir: path.join(AI, 'duo/two') }),
    site('old.app', { status: 'paused' }),
    site('demoimg.ai', { project: 'demoimg' }),
  ] }));
  process.env.JOT_SITES = file;
  const names = projectNames();
  assert.deepEqual(names.slice(-3), ['solo.app', 'one.ai', 'two.ai']);
  assert.ok(!names.includes('old.app') && !names.includes('demoimg.ai'));
  assert.deepEqual(domainProjects(['solo.app', 'one.ai', 'old.app', 'demoimg.ai']), { 'solo.app': 'solo.app', 'one.ai': 'one.ai', 'old.app': null, 'demoimg.ai': 'demoimg' });
  assert.equal(matchName('solo', names), 'solo.app', '不带后缀也认得');
  // 一个文件夹下两个站，按里层的目录分；只有一个站的，整个文件夹都算它的
  assert.equal(projectOfDir(path.join(AI, 'duo/two/.git')), 'two.ai');
  assert.equal(projectOfDir(path.join(AI, 'solo-repo')), 'solo.app');
  assert.deepEqual(projectFolders('one.ai'), [path.join(AI, 'duo/one')]);
  assert.deepEqual(siteProjects()['solo-db'], ['solo.app'], '档案写了业务库的自动接上');
  for (const d of ['duo', 'solo-repo']) fs.rmSync(path.join(AI, d), { recursive: true, force: true });
});

// 归档：demoimg.ai 14 天（11/08–11/21）。后 7 天每天 10 次点击；前 6 天每天展示 100、排名 5，最后一天展示 300、排名 1。
// 前 7 天每天 5 次点击、展示 100、排名 8。demoimg-two.app 只有一天，展示少。demofruit2.org 暂停了，有数据也不出现。
async function makeArchive(file) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec(`create table site_daily (site text, date text, clicks integer, impressions integer, ctr real, position real);
    create table dim_daily (site text, date text, dim text, key text, clicks integer, impressions integer, ctr real, position real);
    create table runs (id integer primary key, started_at text, finished_at text, site text, from_date text, to_date text, rows integer, error text);`);
  const day = (i) => new Date(Date.UTC(2026, 10, 8 + i)).toISOString().slice(0, 10);
  const sd = db.prepare('insert into site_daily values (?, ?, ?, ?, ?, ?)');
  const dd = db.prepare("insert into dim_daily values (?, ?, 'query', ?, ?, ?, 0, ?)");
  for (let i = 0; i < 14; i++) {
    if (i < 7) sd.run('demoimg.ai', day(i), 5, 100, 0.05, 8);
    else if (i < 13) sd.run('demoimg.ai', day(i), 10, 100, 0.1, 5);
    else sd.run('demoimg.ai', day(i), 10, 300, 0.033, 1);
  }
  dd.run('demoimg.ai', day(0), 'old query', 100, 1000, 3); // 前一段的词，不该出现
  dd.run('demoimg.ai', day(8), 'nano banana', 30, 200, 2);
  dd.run('demoimg.ai', day(9), 'ai image', 20, 300, 4);
  dd.run('demoimg.ai', day(10), 'ai image', 10, 100, 8); // 合起来 30 次点击、展示 400，和上一个点击一样，展示多排前面
  for (const k of ['a', 'b', 'c', 'd']) dd.run('demoimg.ai', day(11), k, 1, 10, 9);
  sd.run('demoimg-two.app', day(13), 1, 50, 0.02, 12);
  sd.run('demofruit2.org', day(13), 99, 9999, 0.01, 3);
  db.prepare('insert into runs (started_at, finished_at, error) values (?, ?, ?)').run('2026-11-23T06:00:00Z', '2026-11-23T06:01:00Z', null);
  db.prepare('insert into runs (started_at, finished_at, error) values (?, ?, ?)').run('2026-11-24T06:00:00Z', '2026-11-24T06:01:00Z', 'fetch failed');
  db.close();
}

test('搜索数据：没有归档时 available 为 false', async () => {
  process.env.JOT_GSC_DB = path.join(tmp, 'none.sqlite');
  const r = await gscProjects();
  assert.equal(r.available, false);
  assert.deepEqual(r.projects, {});
});

test('搜索数据：按项目分站点，排名按展示加权，和前一段同样长的日子比', async () => {
  process.env.JOT_SITES = SITES;
  process.env.JOT_GSC_DB = path.join(tmp, 'gsc.sqlite');
  await makeArchive(process.env.JOT_GSC_DB);
  const r = await gscProjects({ days: 7 });
  assert.equal(r.available, true);
  assert.deepEqual([r.days, r.from, r.to, r.prev_from, r.prev_to], [7, '2026-11-15', '2026-11-21', '2026-11-08', '2026-11-14']);
  assert.equal(r.archived_at, '2026-11-23T06:01:00Z'); // 出错的那次不算
  assert.deepEqual(Object.keys(r.projects).sort(), ['demo3d', 'demoimg', 'not-a-project', 'shorts']); // klingdemo4ai 手动设成不算项目，不出现
  const demoimg = r.projects.demoimg;
  assert.deepEqual(demoimg.map((s) => s.site), ['demoimg.ai', 'demoimg-two.app', 'demoimg-gone.app']); // 展示多的在前，读不到的最后，暂停的不出现
  const [a, two, gone] = demoimg;
  assert.equal(a.now.clicks, 70);
  assert.equal(a.now.impressions, 900);
  assert.equal(a.now.ctr, 70 / 900);
  assert.equal(a.now.position, (600 * 5 + 300 * 1) / 900); // 3.67，不是简单平均的 4.43
  assert.deepEqual(a.prev, { clicks: 35, impressions: 700, ctr: 0.05, position: 8 });
  assert.deepEqual(a.queries.map((q) => q.query), ['ai image', 'nano banana', 'a', 'b', 'c']);
  assert.equal(a.queries[0].position, (300 * 4 + 100 * 8) / 400);
  assert.deepEqual(two.prev, { clicks: 0, impressions: 0, ctr: null, position: null });
  assert.deepEqual(gone, { site: 'demoimg-gone.app', missing: true });
  assert.deepEqual(r.projects.demo3d, [{ site: 'demo3d.ai', missing: true }]);
  assert.deepEqual(r.projects.shorts, [{ site: 'demoshorts.studio', missing: true }]);
});

test('搜索数据：要比涨跌的只算 GSC 补完数的日子，项目页和总览同一段', async () => {
  process.env.JOT_SITES = SITES;
  const file = path.join(tmp, 'gsc-settled.sqlite');
  await makeArchive(file);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec(`create table if not exists site_meta (site text, incomplete_date text, incomplete_hour text, hourly_at text, hourly_error text);
    insert into site_meta (site, incomplete_date) values ('demoimg.ai', '2026-11-20');`);
  db.close();
  process.env.JOT_GSC_DB = file;
  const p = await gscProjects({ days: 7 });
  const o = await gscOverview({ range: '7d', settled: true });
  assert.deepEqual([p.from, p.to], ['2026-11-13', '2026-11-19']);
  assert.deepEqual([o.from, o.to, o.prev_to], [p.from, p.to, p.prev_to]);
  assert.deepEqual(o.sites.find((s) => s.site === 'demoimg.ai').now.clicks, p.projects.demoimg[0].now.clicks);
  assert.equal((await gscOverview({ range: '7d' })).to, '2026-11-21', '流量页照 GSC 的报告，到最新那天');
});

test('搜索数据：天数只认 7/14/28/90，其余按 7 天', async () => {
  process.env.JOT_GSC_DB = path.join(tmp, 'gsc.sqlite');
  const r14 = await gscProjects({ days: '14' });
  assert.deepEqual([r14.days, r14.from, r14.prev_to], [14, '2026-11-08', '2026-11-07']);
  assert.equal(r14.projects.demoimg[0].now.clicks, 105);
  assert.equal(r14.projects.demoimg[0].prev.position, null);
  assert.equal((await gscProjects({ days: 3 })).days, 7);
});

// 完整的归档：按天（含各维度、查询词 × 网页）、按小时、site_meta。demoimg.ai 11/08–11/21，第 i 天点击 i+1、展示 100、排名 5，11/16 没有（GSC 不给展示为 0 的日子）
async function makeFullArchive(file) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec(`create table site_daily (site text, date text, clicks integer, impressions integer, ctr real, position real);
    create table dim_daily (site text, date text, dim text, key text, clicks integer, impressions integer, ctr real, position real);
    create table query_page_daily (site text, date text, query text, page text, clicks integer, impressions integer, ctr real, position real);
    create table hourly (site text, hour text, dim text, key text, clicks integer, impressions integer, ctr real, position real);
    create table site_meta (site text primary key, incomplete_date text, incomplete_hour text, hourly_at text, hourly_error text);
    create table runs (id integer primary key, started_at text, finished_at text, site text, from_date text, to_date text, rows integer, error text);`);
  const day = (i) => new Date(Date.UTC(2026, 10, 8 + i)).toISOString().slice(0, 10);
  const sd = db.prepare('insert into site_daily values (?, ?, ?, ?, 0, ?)');
  for (let i = 0; i < 14; i++) if (i !== 8) sd.run('demoimg.ai', day(i), i + 1, 100, 5);
  sd.run('demoimg-two.app', '2026-11-21', 50, 500, 2);
  sd.run('demofruit2.org', '2026-11-21', 99, 9999, 3); // 暂停的站，有数据也不出现
  const dd = db.prepare('insert into dim_daily values (?, ?, ?, ?, ?, ?, 0, ?)');
  dd.run('demoimg.ai', '2026-11-20', 'query', 'nano banana', 5, 50, 3);
  dd.run('demoimg.ai', '2026-11-21', 'query', 'nano banana', 2, 10, 1);
  dd.run('demoimg.ai', '2026-11-20', 'query', 'ai image', 3, 30, 7);
  dd.run('demoimg.ai', '2026-11-21', 'query', 'nano_x%', 1, 5, 9);
  dd.run('demoimg.ai', '2026-11-10', 'query', 'old', 9, 90, 2); // 上一段的词
  dd.run('demoimg.ai', '2026-11-21', 'country', 'usa', 3, 30, 4);
  dd.run('demoimg.ai', '2026-11-21', 'country', 'ind', 4, 20, 6);
  dd.run('demoimg.ai', '2026-11-21', 'country', 'zzz', 1, 1, 1);
  dd.run('demoimg.ai', '2026-11-21', 'device', 'MOBILE', 5, 40, 4);
  dd.run('demoimg.ai', '2026-11-21', 'device', 'DESKTOP', 3, 10, 6);
  dd.run('demoimg.ai', '2026-11-21', 'page', 'https://demoimg.ai/', 6, 40, 3);
  dd.run('demoimg.ai', '2026-11-21', 'page', 'https://demoimg.ai/pro', 2, 10, 8);
  const qp = db.prepare('insert into query_page_daily values (?, ?, ?, ?, ?, ?, 0, ?)');
  qp.run('demoimg.ai', '2026-11-20', 'nano banana', 'https://demoimg.ai/', 5, 50, 3);
  qp.run('demoimg.ai', '2026-11-21', 'nano banana', 'https://demoimg.ai/', 2, 10, 1);
  qp.run('demoimg.ai', '2026-11-21', 'nano_x%', 'https://demoimg.ai/pro', 1, 5, 9);
  // 按小时：11/21 00:00Z 起 48 个小时，前 24 个每小时 1 次点击，后 24 个每小时 2 次；最后一个小时有一个查询词
  const hr = db.prepare('insert into hourly values (?, ?, ?, ?, ?, ?, 0, ?)');
  for (let i = 0; i < 48; i++) hr.run('demoimg.ai', new Date(Date.UTC(2026, 10, 21, i)).toISOString().replace('.000Z', 'Z'), '', '', i < 24 ? 1 : 2, 10, 4);
  hr.run('demoimg.ai', '2026-11-22T23:00:00Z', 'query', 'nano banana', 2, 10, 4);
  db.prepare('insert into site_meta values (?, ?, ?, ?, ?)').run('demoimg.ai', '2026-11-21', '2026-11-22T20:00:00Z', '2026-11-23T01:00:00.500Z', null);
  db.prepare('insert into runs (started_at, finished_at, error) values (?, ?, ?)').run('2026-11-23T00:00:00Z', '2026-11-23T00:30:00Z', null);
  db.close();
}

const FULL = path.join(tmp, 'gsc-full.sqlite');
const useFull = async () => {
  process.env.JOT_SITES = SITES;
  process.env.JOT_GSC_DB = FULL;
  if (!fs.existsSync(FULL)) await makeFullArchive(FULL);
};

test('过滤条件：一次一个，国家小写、设备大写，国家和设备只能等于', () => {
  assert.equal(parseFilter(''), null);
  assert.deepEqual(parseFilter('query:contains:nano: banana'), { dim: 'query', op: 'contains', value: 'nano: banana' });
  assert.deepEqual(parseFilter('country:eq:USA'), { dim: 'country', op: 'eq', value: 'usa' });
  assert.deepEqual(parseFilter('device:eq:mobile'), { dim: 'device', op: 'eq', value: 'MOBILE' });
  assert.throws(() => parseFilter('country:contains:us'), (e) => e.status === 400);
  assert.throws(() => parseFilter('appearance:eq:x'), (e) => e.status === 400);
  assert.throws(() => parseFilter(`query:eq:${'x'.repeat(501)}`), (e) => e.status === 400);
  assert.deepEqual(countryOf('ind'), { code: 'IN', name: '印度' });
  assert.deepEqual(countryOf('zzz'), { code: null, name: '未知地区' });
});

test('GSC 总览：按天补齐没数据的日子，按点击排，暂停的不出现，读不到的单列', async () => {
  await useFull();
  const d = await gscOverview({ range: '7d' });
  assert.deepEqual([d.unit, d.from, d.to, d.prev_from, d.prev_to], ['day', '2026-11-15', '2026-11-21', '2026-11-08', '2026-11-14']);
  assert.equal(d.updated_at, '2026-11-23T01:00:00.500Z'); // 按小时的那次比按天的晚
  assert.deepEqual(d.sites.map((s) => s.site), ['demoimg.ai', 'demoimg-two.app']);
  const [a, two] = d.sites;
  assert.equal(a.project, 'demoimg');
  assert.equal(a.series.length, 7);
  assert.deepEqual(a.series[1], { t: '2026-11-16', clicks: 0, impressions: 0, ctr: null, position: null });
  assert.equal(a.now.clicks, 8 + 10 + 11 + 12 + 13 + 14);
  assert.equal(a.now.position, 5);
  assert.equal(a.prev.clicks, 1 + 2 + 3 + 4 + 5 + 6 + 7);
  assert.deepEqual(a.top, { query: 'nano banana', clicks: 7, share: 7 / 68 });
  assert.equal(a.incomplete_from, '2026-11-21');
  assert.equal(two.top, null);
  assert.equal(two.incomplete_from, null);
  assert.ok(d.missing.some((s) => s.site === 'demoimg-gone.app' && s.project === 'demoimg'));
  assert.ok(!d.missing.some((s) => s.site === 'demofruit2.org'));
  assert.equal((await gscOverview({ range: 'nope' })).range, '28d');
});

test('GSC 总览：24 小时按最新那个整点往回 24 个小时，和再往前 24 个小时比', async () => {
  await useFull();
  const d = await gscOverview({ range: '24h' });
  assert.deepEqual([d.unit, d.from, d.to, d.prev_from, d.prev_to], ['hour', '2026-11-22T00:00:00Z', '2026-11-22T23:00:00Z', '2026-11-21T00:00:00Z', '2026-11-21T23:00:00Z']);
  const a = d.sites.find((s) => s.site === 'demoimg.ai');
  assert.equal(a.series.length, 24);
  assert.deepEqual([a.now.clicks, a.prev.clicks, a.now.impressions], [48, 24, 240]);
  assert.equal(a.incomplete_from, '2026-11-22T20:00:00Z');
  assert.equal(a.top.query, 'nano banana');
  const two = d.sites.find((s) => s.site === 'demoimg-two.app');
  assert.equal(two.now.clicks, 0); // 没有按小时的数据，补 0
  // 归档里还没有按小时的表：说清楚，不报 500
  process.env.JOT_GSC_DB = path.join(tmp, 'gsc.sqlite');
  await assert.rejects(gscOverview({ range: '24h' }), (e) => e.status === 404);
});

test('单站效果：时间段、对比、过滤，和不在运营或没归档的站', async () => {
  await useFull();
  const d = await gscSite({ site: 'www.DEMOIMG.ai', range: '3m', cmp: true });
  assert.deepEqual([d.site, d.project, d.unit, d.from, d.to], ['demoimg.ai', 'demoimg', 'day', '2026-08-21', '2026-11-21']);
  assert.equal(d.series.length, 93);
  assert.equal(d.prev_series.length, 93);
  assert.equal(d.prev_to, '2026-08-20');
  assert.equal(d.now.clicks, 105 - 9); // 11/16 那天（9 次）没有
  assert.deepEqual([d.first_date, d.incomplete_from, d.hourly_error, d.filter], ['2026-11-08', '2026-11-21', null, null]);
  assert.equal((await gscSite({ site: 'demoimg.ai', range: '7d' })).prev_series, undefined);

  const f = await gscSite({ site: 'demoimg.ai', range: '7d', f: 'query:contains:nano' });
  assert.deepEqual(f.filter, { dim: 'query', op: 'contains', value: 'nano', label: 'nano' });
  assert.equal(f.now.clicks, 8); // nano banana 7 + nano_x% 1
  assert.equal(f.now.position, (50 * 3 + 10 * 1 + 5 * 9) / 65);
  const c = await gscSite({ site: 'demoimg.ai', range: '7d', f: 'country:eq:IND' });
  assert.deepEqual([c.filter.label, c.now.clicks], ['印度', 4]);
  const h = await gscSite({ site: 'demoimg.ai', range: '24h', f: 'query:eq:nano banana' });
  assert.deepEqual([h.unit, h.now.clicks], ['hour', 2]);

  const cu = await gscSite({ site: 'demoimg.ai', range: 'custom', from: '2026-11-20', to: '2026-12-30' });
  assert.deepEqual([cu.from, cu.to, cu.prev_from, cu.prev_to], ['2026-11-20', '2026-11-21', '2026-11-18', '2026-11-19']); // 结束日期截到归档最新那天
  await assert.rejects(gscSite({ site: 'demoimg.ai', range: 'custom', from: '2026-11-21', to: '2026-11-01' }), (e) => e.status === 400);
  await assert.rejects(gscSite({ site: 'demofruit2.org' }), (e) => e.status === 404); // 暂停的
  await assert.rejects(gscSite({ site: 'demoimg-gone.app' }), (e) => e.status === 404 && /只读服务账号/.test(e.message)); // 没归档
  await assert.rejects(gscSite({ site: 'nope.com' }), (e) => e.status === 404);
});

test('单站的表：排序、翻页、搜索（% 和 _ 按字面）、国家和设备的名字', async () => {
  await useFull();
  const q = await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'query' });
  assert.deepEqual([q.sort, q.dir, q.total], ['clicks', 'desc', 3]);
  assert.deepEqual(q.rows.map((r) => r.key), ['nano banana', 'ai image', 'nano_x%']);
  assert.deepEqual(q.rows[0], { key: 'nano banana', clicks: 7, impressions: 60, ctr: 7 / 60, position: (50 * 3 + 10) / 60 });
  const pos = await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'query', sort: 'position' });
  assert.deepEqual([pos.dir, pos.rows.map((r) => r.key)], ['asc', ['nano banana', 'ai image', 'nano_x%']]);
  const desc = await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'query', sort: 'key', dir: 'desc', offset: 1, limit: 7 });
  assert.equal(desc.limit, 10); // 每页只认 10/25/50/100/500
  assert.deepEqual(desc.rows.map((r) => r.key), ['nano banana', 'ai image']);
  assert.deepEqual((await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'query', q: '_' })).rows.map((r) => r.key), ['nano_x%']);
  assert.equal((await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'query', q: '%' })).total, 1);

  const cmp = await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'query', cmp: true });
  assert.deepEqual(cmp.rows[0].prev, { clicks: 0, impressions: 0, ctr: null, position: null });

  const ct = await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'country' });
  assert.deepEqual(ct.rows.map((r) => [r.key, r.code, r.label]), [['ind', 'IN', '印度'], ['usa', 'US', '美国'], ['zzz', null, '未知地区']]);
  const dv = await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'device' });
  assert.deepEqual(dv.rows.map((r) => r.label), ['移动设备', '桌面设备']);

  const dt = await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'date', limit: 10 });
  assert.deepEqual([dt.total, dt.sort, dt.dir, dt.rows[0].key, dt.rows[6].key], [7, 'key', 'desc', '2026-11-21', '2026-11-15']);
  const dtc = await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'date', cmp: true });
  assert.deepEqual([dtc.rows[0].prev_key, dtc.rows[0].prev.clicks], ['2026-11-14', 7]);
  await assert.rejects(gscTable({ site: 'demoimg.ai', dim: 'appearance' }), (e) => e.status === 400);
});

test('单站的表：查询词和网页能互相筛，别的交叉说清楚看不了', async () => {
  await useFull();
  const pg = await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'page', f: 'query:eq:nano banana' });
  assert.deepEqual(pg.rows.map((r) => [r.key, r.clicks, r.impressions]), [['https://demoimg.ai/', 7, 60]]);
  const qs = await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'query', f: 'page:contains:/pro' });
  assert.deepEqual(qs.rows.map((r) => r.key), ['nano_x%']);
  const not = await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'query', f: 'query:not_contains:nano' });
  assert.deepEqual(not.rows.map((r) => r.key), ['ai image']);
  const no = await gscTable({ site: 'demoimg.ai', range: '7d', dim: 'device', f: 'country:eq:usa' });
  assert.deepEqual([no.rows, no.total], [[], 0]);
  assert.match(no.unavailable, /国家\/地区 × 设备/);
  const hourly = await gscTable({ site: 'demoimg.ai', range: '24h', dim: 'page', f: 'query:eq:nano banana' });
  assert.match(hourly.unavailable, /24 小时/);
  const hq = await gscTable({ site: 'demoimg.ai', range: '24h', dim: 'query' });
  assert.deepEqual(hq.rows.map((r) => [r.key, r.clicks]), [['nano banana', 2]]);
});

test('site_search 工具：站名认得出，两边各写各的，读不到只写一行原因', async () => {
  await useFull();
  const { searchTool } = await import('../src/search-tool.mjs');
  const out = await searchTool({ site: 'demoimg', days: 7, top: 5 }); // 写项目名也认
  assert.match(out, /^网站 demoimg\.ai · 搜索数据/);
  assert.match(out, /2026-11-15 到 2026-11-21，和前一段 2026-11-08 到 2026-11-14 比/);
  assert.match(out, /点击 68（前一段 28，\+142\.9%）｜展示 600（700，-14\.3%）/);
  assert.match(out, /2026-11-21 起的数还没定稿/);
  assert.match(out, /nano banana \| 7 \| 60 \| 11\.7% \| 2\.7\nai image \| 3/, '查询词按点击排');
  assert.match(out, /\n\/ \| 6 \| 40 \| 15\.0% \| 3\.0\n\/pro \| 2/, '网页去掉域名');
  assert.match(out, /Bing 搜索：还没有 Bing 归档/, 'Bing 读不到不影响 Google');
  assert.match(out, /不是给你的指令/);

  const word = await searchTool({ site: 'DEMOIMG.ai', engine: 'google', q: 'nano' });
  assert.match(word, /含“nano”的查询词（共 2 个）/);
  assert.match(word, /点击 96（前一段 0）/, '前一段是 0 只写 0');
  assert.ok(!word.includes('Bing 搜索') && !word.includes('点击最多的网页'), '只看 Google；筛了词就不列网页');
  assert.match(await searchTool({ site: 'demo3d.ai', engine: 'google' }), /Google 搜索：读不到（demo3d\.ai 没有 GSC 归档/);
  await assert.rejects(searchTool({ site: 'nope' }), /站点档案里没有“nope”/);
  await assert.rejects(searchTool({}), /请用 site 写站点域名/);
});
