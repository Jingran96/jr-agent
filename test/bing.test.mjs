// Bing 搜索数据（src/bing.mjs）：总览、单站、关键词 / 网页明细表，和三个接口。
// 全用临时目录：假档案（JOT_SITES）、自己建的 SQLite 归档（JOT_BING_DB），不读 ~/.config/jingran，也不连 Bing。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-bing-')));
const AI = path.join(tmp, 'aicoding');
const DATA = path.join(tmp, 'data');
process.env.JOT_DATA = DATA;
process.env.JOT_AICODING = AI;
delete process.env.JOT_SITES;
delete process.env.JOT_BING_DB;
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

fs.mkdirSync(AI, { recursive: true });
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ projects: ['alpha'] }));
const SITES = path.join(tmp, 'sites.json');
const site = (domain, more = {}) => ({ domain, status: 'live', project: null, ...more });
fs.writeFileSync(SITES, JSON.stringify({
  sites: [
    site('a.com', { project: 'alpha' }),
    site('b.com'), // Bing 里 11/18 才开始有数
    site('c.com'), // Bing 里没验证，归档里没有
    site('d.com', { status: 'paused' }), // 归档里有，但档案里暂停了
    site('e.com', { project: 'alpha' }), // 已验证且拉取成功，Bing 暂未返回数据
  ],
}));

// 造归档：和 ~/.config/bing/bing-archive.mjs 一样的表。最新一天 2026-11-22（周日）；周从周五开始
const DB = path.join(tmp, 'bing.sqlite');
const { DatabaseSync } = await import('node:sqlite');
{
  const db = new DatabaseSync(DB);
  db.exec(`
    create table site_daily (site text not null, date text not null, clicks integer, impressions integer, primary key (site, date));
    create table weekly (site text not null, dim text not null, week text not null, key text not null, clicks integer, impressions integer, position real, click_position real, primary key (site, dim, week, key));
    create table site_meta (site text primary key, bing_url text, fetched_at text, error text);
    create table runs (id integer primary key, started_at text, finished_at text, sites integer, rows integer, error text);
  `);
  const day = db.prepare('insert into site_daily values (?, ?, ?, ?)');
  const each = (from, to, fn) => {
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400_000) fn(new Date(t).toISOString().slice(0, 10));
  };
  each('2026-08-01', '2026-11-22', (d) => day.run('a.com', d, 2, 20));
  each('2026-11-18', '2026-11-22', (d) => day.run('b.com', d, 1, 10));
  each('2026-11-01', '2026-11-22', (d) => day.run('d.com', d, 50, 500));
  const wk = db.prepare('insert into weekly values (?, ?, ?, ?, ?, ?, ?, ?)');
  // 11/13 那周（11/13–11/19）
  wk.run('a.com', 'query', '2026-11-13', 'demo 3d', 5, 50, 3, 2);
  wk.run('a.com', 'query', '2026-11-13', 'ai_3d', 1, 30, 8, -1);
  wk.run('a.com', 'query', '2026-11-13', '100%', 0, 5, null, null);
  wk.run('a.com', 'page', '2026-11-13', 'https://a.com/', 6, 80, 4, 3);
  // 11/6 那周（11/6–11/12）
  wk.run('a.com', 'query', '2026-11-06', 'demo 3d', 3, 40, 5, 4);
  wk.run('a.com', 'query', '2026-11-06', 'other', 2, 10, 2, 2);
  wk.run('b.com', 'query', '2026-11-13', 'b thing', 1, 4, 6, 6);
  const meta = db.prepare('insert into site_meta values (?, ?, ?, ?)');
  meta.run('a.com', 'https://www.a.com/', '2026-11-24T06:20:00.000Z', null);
  meta.run('b.com', 'https://b.com/', '2026-11-24T08:20:00.000Z', 'GetPageStats 超时');
  meta.run('e.com', 'https://e.com/', '2026-11-24T08:20:00.000Z', null);
  db.close();
}

const { bingFile, bingOverview, bingSite, bingTable } = await import('../src/bing.mjs');

test('测试环境默认不读真实归档：没指定就是“还没有归档”', async () => {
  assert.equal(bingFile(), null);
  const d = await bingOverview();
  assert.equal(d.available, false);
  assert.deepEqual(d.sites, []);
  const s = await bingSite({ site: 'a.com' });
  assert.equal(s.available, false);
});

test('总览：按点击排，没归档的站列在 missing，暂停的站不出现', async () => {
  process.env.JOT_SITES = SITES;
  process.env.JOT_BING_DB = DB;
  const d = await bingOverview({ range: '7d' });
  assert.equal(d.available, true);
  assert.equal(d.range, '7d');
  assert.equal(d.from, '2026-11-16');
  assert.equal(d.to, '2026-11-22');
  assert.equal(d.prev_from, '2026-11-09');
  assert.equal(d.prev_to, '2026-11-15');
  // 关键词按周：11/13 那周有 4 天（11/16–11/19）在这 7 天里
  assert.deepEqual(d.weeks, { from: '2026-11-13', to: '2026-11-19', n: 1 });
  assert.equal(d.updated_at, '2026-11-24T08:20:00.000Z');
  assert.deepEqual(d.sites.map((s) => s.site), ['a.com', 'b.com']);
  assert.deepEqual(d.missing, [{ site: 'c.com', project: 'c.com' }, { site: 'e.com', project: 'alpha', waiting: true }]);
  const a = d.sites[0];
  assert.equal(a.project, 'alpha');
  assert.deepEqual(a.now, { clicks: 14, impressions: 140, ctr: 0.1 });
  assert.deepEqual(a.prev, { clicks: 14, impressions: 140, ctr: 0.1 });
  assert.equal(a.series.length, 7);
  // 主要关键词占这几周关键词点击的多少：5 / (5 + 1 + 0)
  assert.equal(a.top.query, 'demo 3d');
  assert.equal(a.top.share, 5 / 6);
  // b.com 11/18 才有数：之前两天是 null，不算 0；上一段整段都没有
  const b = d.sites[1];
  assert.equal(b.first_date, '2026-11-18');
  assert.deepEqual(b.series.slice(0, 3).map((p) => p.clicks), [null, null, 1]);
  assert.deepEqual(b.now, { clicks: 5, impressions: 50, ctr: 0.1 });
  assert.deepEqual(b.prev, { clicks: 0, impressions: 0, ctr: null });
});

test('总览：时间段只有 7 天 / 30 天 / 3 个月，别的退回 7 天', async () => {
  const m = await bingOverview({ range: '3m' });
  assert.equal(m.from, '2026-08-23');
  assert.equal(m.sites[0].series.length, 92);
  const d30 = await bingOverview({ range: '30d' });
  assert.equal(d30.from, '2026-10-24');
  assert.deepEqual(d30.weeks, { from: '2026-11-06', to: '2026-11-19', n: 2 });
  assert.equal((await bingOverview({ range: '12m' })).range, '7d');
});

test('单站：总数、每天的走势、拿来比的那段', async () => {
  const s = await bingSite({ site: 'www.A.com', range: '7d' });
  assert.equal(s.site, 'a.com');
  assert.equal(s.project, 'alpha');
  assert.equal(s.cmp, null);
  assert.equal(s.prev_series, undefined);
  assert.deepEqual(s.now, { clicks: 14, impressions: 140, ctr: 0.1 });
  assert.equal(s.first_date, '2026-08-01');
  assert.equal(s.last_date, '2026-11-22');
  assert.equal(s.bing_url, 'https://www.a.com/');
  assert.equal(s.error, null);

  // 去年同期：那时候 Bing 还没这个站的数，整段是 null
  const y = await bingSite({ site: 'a.com', range: '7d', cmp: 'yoy' });
  assert.equal(y.prev_from, '2025-11-16');
  assert.equal(y.prev_to, '2025-11-22');
  assert.equal(y.prev_series.length, 7);
  assert.ok(y.prev_series.every((p) => p.clicks === null));
  assert.deepEqual(y.prev, { clicks: 0, impressions: 0, ctr: null });

  // 自定义时间段和自定义对比；结束日期超过最新一天就截到最新一天
  const c = await bingSite({ site: 'a.com', range: 'custom', from: '2026-11-01', to: '2026-12-31', cmp: 'custom', pf: '2026-10-01', pt: '2026-10-10' });
  assert.equal(c.from, '2026-11-01');
  assert.equal(c.to, '2026-11-22');
  assert.equal(c.series.length, 22);
  assert.equal(c.prev_series.length, 10);
  assert.deepEqual(c.prev, { clicks: 20, impressions: 200, ctr: 0.1 });

  // 上一段默认一样长、紧挨着
  const p = await bingSite({ site: 'a.com', range: '30d', cmp: 'prev' });
  assert.equal(p.prev_to, '2026-10-23');
  assert.equal(p.prev_series.length, 30);

  const b = await bingSite({ site: 'b.com', range: '7d' });
  assert.equal(b.error, 'GetPageStats 超时');
  assert.equal(b.weeks.n, 1);
});

test('单站：没归档、暂停、写错参数都给清楚的错', async () => {
  await assert.rejects(bingSite({ site: 'c.com' }), (e) => e.status === 404 && /Bing Webmaster Tools/.test(e.message));
  await assert.rejects(bingSite({ site: 'e.com' }), (e) => e.status === 404 && /已接入，暂未返回搜索数据/.test(e.message));
  await assert.rejects(bingSite({ site: 'd.com' }), (e) => e.status === 404 && /站点档案/.test(e.message));
  await assert.rejects(bingSite({ site: 'nope.com' }), (e) => e.status === 404);
  await assert.rejects(bingSite({ site: 'a.com', range: 'custom', from: '2026-11-10', to: '2026-11-01' }), (e) => e.status === 400);
  await assert.rejects(bingSite({ site: 'a.com', range: 'custom', from: '2024-01-01', to: '2026-11-22' }), /太长/);
  await assert.rejects(bingSite({ site: 'a.com', cmp: 'custom', pf: 'x', pt: '2026-10-10' }), (e) => e.status === 400);
  // 不认识的时间段退回 3 个月
  assert.equal((await bingSite({ site: 'a.com', range: '99y' })).range, '3m');
});

test('明细表：按周算、默认按展示排、排名按展示加权', async () => {
  const t = await bingTable({ site: 'a.com', range: '7d' });
  assert.deepEqual(t.weeks, { from: '2026-11-13', to: '2026-11-19', n: 1 });
  assert.equal(t.sort, 'impressions');
  assert.equal(t.dir, 'desc');
  assert.equal(t.total, 3);
  assert.deepEqual(t.rows.map((r) => r.key), ['demo 3d', 'ai_3d', '100%']);
  assert.deepEqual(t.rows[0], { key: 'demo 3d', clicks: 5, impressions: 50, ctr: 0.1, position: 3 });
  assert.equal(t.rows[2].position, null);
  assert.equal(t.prev_weeks, undefined);

  // 30 天：两周加起来；排名 (3×50 + 5×40) / 90
  const m = await bingTable({ site: 'a.com', range: '30d' });
  assert.equal(m.weeks.n, 2);
  const h = m.rows.find((r) => r.key === 'demo 3d');
  assert.equal(h.clicks, 8);
  assert.equal(h.impressions, 90);
  assert.ok(Math.abs(h.position - 350 / 90) < 1e-9);

  const pages = await bingTable({ site: 'a.com', range: '7d', dim: 'page' });
  assert.deepEqual(pages.rows.map((r) => r.key), ['https://a.com/']);
});

test('明细表：排序、分页、搜索里的 % 和 _ 当普通字', async () => {
  const keys = async (o) => (await bingTable({ site: 'a.com', range: '7d', ...o })).rows.map((r) => r.key);
  assert.deepEqual(await keys({ sort: 'key' }), ['100%', 'ai_3d', 'demo 3d']);
  assert.deepEqual(await keys({ sort: 'key', dir: 'desc' }), ['demo 3d', 'ai_3d', '100%']);
  // 排名默认从小到大，没有排名的放最后
  assert.deepEqual(await keys({ sort: 'position' }), ['demo 3d', 'ai_3d', '100%']);
  assert.deepEqual(await keys({ sort: 'position', dir: 'desc' }), ['ai_3d', 'demo 3d', '100%']);
  assert.deepEqual(await keys({ sort: 'clicks' }), ['demo 3d', 'ai_3d', '100%']);
  assert.deepEqual(await keys({ sort: 'bogus' }), ['demo 3d', 'ai_3d', '100%']);
  assert.deepEqual(await keys({ q: '%' }), ['100%']);
  assert.deepEqual(await keys({ q: '_' }), ['ai_3d']);
  assert.deepEqual(await keys({ q: 'DEMO' }), ['demo 3d']); // like 不分大小写
  const page = await bingTable({ site: 'a.com', range: '7d', offset: 1, limit: 7 });
  assert.equal(page.limit, 10); // 不认识的每页行数退回 10
  assert.equal(page.total, 3);
  assert.deepEqual(page.rows.map((r) => r.key), ['ai_3d', '100%']);
});

test('明细表：凑不上一整周时退成有重叠就算，一点都不重叠就是空的', async () => {
  // 11/18–11/19：落在 11/13 那周，但不够 4 天，退成有重叠
  const two = await bingTable({ site: 'a.com', range: 'custom', from: '2026-11-18', to: '2026-11-19' });
  assert.deepEqual(two.weeks, { from: '2026-11-13', to: '2026-11-19', n: 1 });
  assert.equal(two.total, 3);
  // 11/20–11/22：正在过的这一周，Bing 还没给
  const none = await bingTable({ site: 'a.com', range: 'custom', from: '2026-11-20', to: '2026-11-22' });
  assert.equal(none.weeks, null);
  assert.deepEqual(none.rows, []);
  assert.equal(none.total, 0);
});

test('明细表：对比时每行带上拿来比的那几周，没有的行补 0', async () => {
  const t = await bingTable({ site: 'a.com', range: '7d', cmp: 'prev' });
  assert.deepEqual(t.prev_weeks, { from: '2026-11-06', to: '2026-11-12', n: 1 });
  const by = Object.fromEntries(t.rows.map((r) => [r.key, r.prev]));
  assert.deepEqual(by['demo 3d'], { clicks: 3, impressions: 40, ctr: 3 / 40, position: 5 });
  assert.deepEqual(by['ai_3d'], { clicks: 0, impressions: 0, ctr: null, position: null });
  // 去年同期没有周数据
  const y = await bingTable({ site: 'a.com', range: '7d', cmp: 'yoy' });
  assert.equal(y.prev_weeks, null);
  assert.ok(y.rows.every((r) => r.prev.clicks === 0));
});

test('明细表：设备、国家 Bing 不给，说清楚', async () => {
  await assert.rejects(bingTable({ site: 'a.com', dim: 'country' }), (e) => e.status === 400 && /Bing 接口不给/.test(e.message));
  await assert.rejects(bingTable({ site: 'c.com' }), (e) => e.status === 404);
});

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

test('接口：/api/bing/overview、/site、/table', async (t) => {
  const port = await freePort();
  const base = `http://localhost:${port}`;
  const data = path.join(tmp, 'server-data');
  fs.mkdirSync(data, { recursive: true });
  fs.copyFileSync(path.join(DATA, 'config.json'), path.join(data, 'config.json'));
  const server = spawn(process.execPath, ['src/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, JOT_PORT: String(port), JOT_DATA: data, JOT_AICODING: AI, JOT_SITES: SITES, JOT_BING_DB: DB, JOT_BUTLER: path.join(tmp, 'butler'), JOT_CLAUDE_DIR: path.join(tmp, 'claude'), JOT_CODEX_HOME: path.join(tmp, 'no-codex') },
    stdio: 'ignore',
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      await new Promise((r) => {
        server.once('exit', r);
        server.kill();
      });
    }
  });
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/bing/overview`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const get = async (url) => {
    const res = await fetch(base + url);
    return { status: res.status, body: await res.json() };
  };
  const ov = await get('/api/bing/overview?range=30d');
  assert.equal(ov.status, 200);
  assert.deepEqual(ov.body.sites.map((s) => s.site), ['a.com', 'b.com']);
  const s = await get('/api/bing/site?site=a.com&range=7d&cmp=yoy');
  assert.equal(s.status, 200);
  assert.equal(s.body.prev_from, '2025-11-16');
  const tb = await get('/api/bing/table?site=a.com&range=7d&q=ai_&sort=key');
  assert.equal(tb.status, 200);
  assert.deepEqual(tb.body.rows.map((r) => r.key), ['ai_3d']);
  assert.equal((await get('/api/bing/table?site=a.com&dim=device')).status, 400);
  const miss = await get('/api/bing/site?site=c.com');
  assert.equal(miss.status, 404);
  assert.match(miss.body.error, /Bing Webmaster Tools/);
});
