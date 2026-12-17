// 线上报错（src/vercel-logs.mjs）：所有站一张表、单站明细、给 Agent 的 site_errors 工具。
// 全用临时目录：假档案（JOT_SITES）、自己建的 SQLite 归档（JOT_VERCEL_DB，表和 ~/.config/vercel-logs/vercel-logs-archive.mjs 一样），不连 Vercel。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-vercel-')));
process.env.JOT_DATA = path.join(tmp, 'data');
process.env.JOT_AICODING = path.join(tmp, 'aicoding');
delete process.env.JOT_VERCEL_DB;
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
fs.mkdirSync(process.env.JOT_DATA, { recursive: true });
fs.mkdirSync(process.env.JOT_AICODING, { recursive: true });

const SITES = path.join(tmp, 'sites.json');
fs.writeFileSync(SITES, JSON.stringify({
  sites: [
    { domain: 'a.com', status: 'live', project: 'alpha', aliases: ['old-a.com'] },
    { domain: 'b.com', status: 'live', project: null },
    { domain: 'c.com', status: 'live', project: null }, // Vercel 里没对上项目
  ],
}));
process.env.JOT_SITES = SITES;

const { DatabaseSync } = await import('node:sqlite');
const UNTIL = '2026-12-03T12:00:00.000Z'; // 归档拉到这里；时间段的终点是它，不是现在
const H = (h) => new Date(Date.parse(UNTIL) - h * 3600_000).toISOString();

function makeDb(file, { coveredFrom }) {
  const db = new DatabaseSync(file);
  db.exec(`
    create table runtime_errors (key text primary key, site text not null, ts text not null, day text not null, level text, source text, path text, method text, deployment text, request_id text, region text, system integer, message text, sig text);
    create table requests_5xx (key text primary key, site text not null, ts text not null, day text not null, status integer, path text, route text, method text, path_type text, deployment text, request_id text, country text, ua text);
    create table site_project (site text primary key, team text, team_name text, project text, project_id text, updated_at text);
    create table fetch_state (site text not null, kind text not null, until text, fetched_at text, error text, truncated integer default 0, first_from text, primary key (site, kind));
    create table gaps (site text not null, kind text not null, from_ts text not null, to_ts text not null, noted_at text, primary key (site, kind, from_ts));
    create table runs (id integer primary key, started_at text, finished_at text, sites integer, errors integer, requests integer, error text);
  `);
  const proj = db.prepare('insert into site_project values (?, ?, ?, ?, ?, ?)');
  proj.run('a.com', 'team-a', "A's projects", 'a-app', 'prj_a', UNTIL);
  proj.run('b.com', 'team-b', "B's projects", 'b-app', 'prj_b', UNTIL);
  const st = db.prepare('insert into fetch_state values (?, ?, ?, ?, null, 0, ?)');
  for (const s of ['a.com', 'b.com']) for (const k of ['runtime', 'requests']) st.run(s, k, UNTIL, UNTIL, coveredFrom);
  let i = 0;
  const err = db.prepare('insert into runtime_errors values (?, ?, ?, ?, ?, \'function\', ?, \'GET\', ?, ?, \'iad1\', 0, ?, ?)');
  const e = (site, hAgo, sig, message, p = '/api/x', dep = 'dpl_1') => err.run(`k${i++}`, site, H(hAgo), H(hAgo).slice(0, 10), 'error', p, dep, `req${i}`, message, sig);
  // a.com 这一段（最近 24 小时）：一种老错 3 次（前一段也有 2 次）、一种新错 1 次、Node 警告 2 次
  for (const h of [1, 2, 3]) e('a.com', h, 'Failed to subscribe user <email> to newsletter', 'Failed to subscribe user someone@example.com to newsletter', '/api/auth/get-session');
  for (const h of [30, 40]) e('a.com', h, 'Failed to subscribe user <email> to newsletter', 'Failed to subscribe user x@example.com to newsletter');
  e('a.com', 5, 'Vercel Runtime Timeout Error: Task timed out after <n> seconds', 'Vercel Runtime Timeout Error: Task timed out after 300 seconds', '/sitemap.xml', 'dpl_2');
  for (const h of [4, 6]) e('a.com', h, '(node:<n>) TimeoutNegativeWarning: -<n> is a negative number. Timeout duration was set to <n>.', '(node:4) TimeoutNegativeWarning: -1 is a negative number.');
  // 太老的（48 小时前之外）不算进任何一段
  e('a.com', 60, 'ancient', 'ancient');
  // b.com：只有前一段有错
  e('b.com', 30, 'kie job failed <id>', 'kie job failed abc123def456');
  const req = db.prepare('insert into requests_5xx values (?, ?, ?, ?, ?, ?, ?, \'POST\', \'func\', \'dpl_1\', ?, \'US\', \'ua\')');
  req.run('r1', 'a.com', H(2), H(2).slice(0, 10), 500, '/api/pay/notify/creem', '/api/pay/notify/[provider]', 'q1');
  req.run('r2', 'a.com', H(3), H(3).slice(0, 10), 500, '/api/pay/notify/stripe', '/api/pay/notify/[provider]', 'q2');
  req.run('r3', 'a.com', H(4), H(4).slice(0, 10), 504, '/sitemap.xml', '/sitemap.xml', 'q3');
  req.run('r4', 'a.com', H(30), H(30).slice(0, 10), 500, '/api/pay/notify/creem', '/api/pay/notify/[provider]', 'q4');
  // b.com：这一段只有 5xx，再加一个太老的
  req.run('b1', 'b.com', H(2), H(2).slice(0, 10), 500, '/es/blog/page/2', '/[locale]/blog/page/[page]', 'u1');
  req.run('b2', 'b.com', H(1), H(1).slice(0, 10), 500, '/fr/blog/page/3', '/[locale]/blog/page/[page]', 'u2');
  req.run('b3', 'b.com', H(5), H(5).slice(0, 10), 504, '/blog/x', '/[locale]/blog/[slug]', 'u3');
  req.run('b4', 'b.com', H(5), H(5).slice(0, 10), 500, '/blog/page/9', '/[locale]/blog/page/[page]', 'u4');
  req.run('b5', 'b.com', H(200), H(200).slice(0, 10), 500, '/blog/page/9', '/[locale]/blog/page/[page]', 'u5');
  db.close();
}

const FULL = path.join(tmp, 'full.sqlite');
const FRESH = path.join(tmp, 'fresh.sqlite');
makeDb(FULL, { coveredFrom: H(100) });
makeDb(FRESH, { coveredFrom: H(23) }); // 刚开始存：前一段没有完整的数

const m = await import('../src/vercel-logs.mjs');

test('没有归档时说清楚，不报错', async () => {
  const ov = await m.errorsOverview();
  assert.equal(ov.available, false);
  assert.match(await m.errorsTool({}), /还没有 Vercel 报错归档/);
});

test('所有站：只算真报错，Node 警告单独数，和前一段比，新出现的种类', async () => {
  process.env.JOT_VERCEL_DB = FULL;
  const ov = await m.errorsOverview({ hours: 24 });
  assert.equal(ov.available, true);
  assert.equal(ov.window.to, UNTIL);
  const a = ov.sites.find((s) => s.site === 'a.com');
  assert.deepEqual([a.errors, a.prev_errors, a.noise, a.kinds, a.new_kinds, a.r5xx, a.prev_r5xx], [4, 2, 2, 2, 1, 3, 1]);
  assert.equal(a.top.n, 3);
  const b = ov.sites.find((s) => s.site === 'b.com');
  assert.deepEqual([b.errors, b.prev_errors], [0, 1]);
  assert.equal(ov.sites[0].site, 'a.com'); // 报错多的在前
  const text = await m.errorsTool({});
  assert.match(text, /a\.com \| 4 \| 2 \| 2（1） \| 3 \| 1 \| 2 \|/);
  assert.match(text, /b\.com \| 0 \| 1 \| 0（0） \| 4 \| 0 \|/);
  assert.doesNotMatch(text, /前一段没有完整的数/);
});

test('单站：按种类合计、路径、原文抹掉邮箱，5xx 按路由；站名和旧域名都认', async () => {
  process.env.JOT_VERCEL_DB = FULL;
  const r = await m.errorsSite({ site: 'old-a.com', hours: 24 });
  assert.equal(r.site, 'a.com');
  assert.deepEqual([r.errors, r.kinds, r.noise_count, r.total_runtime, r.prev_runtime, r.r5xx_total, r.prev_r5xx], [4, 2, 2, 6, 2, 3, 1]);
  const [first, second] = r.groups;
  assert.equal(first.n, 3);
  assert.equal(first.prev, 2);
  assert.equal(first.is_new, false);
  assert.equal(first.top_paths[0].path, '/api/auth/get-session');
  assert.equal(second.is_new, true);
  assert.deepEqual(r.r5xx.map((x) => [x.status, x.route, x.n]), [[500, '/api/pay/notify/[provider]', 2], [504, '/sitemap.xml', 1]]);

  const text = await m.errorsTool({ site: 'a.com' });
  assert.match(text, /a\.com 的 Vercel 生产环境报错（A's projects \/ a-app）/);
  assert.match(text, /【新】Vercel Runtime Timeout Error/);
  assert.match(text, /Node 警告/);
  assert.doesNotMatch(text, /someone@example\.com/);
  assert.match(text, /<邮箱>/);
  assert.match(text, /500 \| \/api\/pay\/notify\/\[provider\] \| 2/);
});

test('单站：q 只看含这个词的；没对上 Vercel 项目、档案里没有的站', async () => {
  process.env.JOT_VERCEL_DB = FULL;
  const r = await m.errorsSite({ site: 'a.com', q: 'timed out' });
  assert.deepEqual(r.groups.map((g) => g.n), [1]);
  assert.equal(r.r5xx.length, 0);
  assert.match(await m.errorsTool({ site: 'c.com' }), /没找到对应项目/);
  await assert.rejects(() => m.errorsTool({ site: 'nope.example' }), /站点档案里没有/);
});

test('归档刚开始存：不比涨跌、不标“新”，写明从哪开始', async () => {
  process.env.JOT_VERCEL_DB = FRESH;
  const ov = await m.errorsOverview({ hours: 24 });
  const a = ov.sites.find((s) => s.site === 'a.com');
  assert.deepEqual([a.errors, a.prev_errors, a.new_kinds, a.prev_r5xx], [4, null, null, null]);
  const all = await m.errorsTool({});
  assert.match(all, /前一段没有完整的数/);
  assert.match(all, /a\.com \| 4 \| - \| 2（-） \| 3 \| - \|/);
  const one = await m.errorsTool({ site: 'a.com' });
  assert.doesNotMatch(one, /【新】/);
  assert.match(one, /前一段没有归档/);
});

test('isNoise 只认 Node 自己的警告', () => {
  assert.equal(m.isNoise('(node:<n>) TimeoutNegativeWarning: -<n> is a negative number.'), true);
  assert.equal(m.isNoise('(node:<n>) [DEP<n>] DeprecationWarning: Buffer() is deprecated'), true);
  assert.equal(m.isNoise('Error: Warning sign'), false);
});
