// connectors/site-stats.mjs：和原来的取数脚本一样的命令行和输出，对着本机的假 Postgres 跑，不连真的库。
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakePg } from './fake-pg.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = path.join(ROOT, 'connectors', 'site-stats.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-site-stats-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const j = (...p) => p.join('');
const PW = j('Sx9', '-kq2', 'Wm7pLr');

const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
const OVERVIEW = [['day', 25], ['signups', 23], ['active_users', 23], ['generations', 23], ['usage_count', 23], ['refund_count', 23], ['credits_used', 23], ['paid_payments', 23]];

function handler(sql, params) {
  if (sql.includes('pg_proc')) {
    const fns = params[0] === 'stats_demo' ? ['daily_signups', 'daily_active_users', 'daily_generations', 'daily_credits', 'daily_payments', 'daily_success', 'daily_model_status', 'total_users', 'overview_by', 'recent_orders'] : ['daily_signups'];
    return { fields: [['name', 19], ['ok', 16]], rows: fns.map((f) => [f, 't']) };
  }
  if (sql.includes('nope_missing')) return { error: { code: '42883', message: 'x' } };
  if (sql.includes('recent_orders')) return { error: { code: '42883', message: 'function stats.recent_orders(integer, integer) does not exist' } };
  if (sql.includes('recent_works($1::int, 200')) {
    // 热门榜和按用户翻：一页不到 200 行就是翻到底了。按翻页位置（$2）给这一段里的两行
    const before = params[1];
    const rows = [['w1', 'task-1', '2026-11-24T20:00:00.000001', 'image', 'm1', 'Ann@Example.com', 'Ann', null], ['w2', 'task-1', '2026-11-24T19:00:00.000001', 'image', 'm1', 'ann@example.com', 'Ann', null], ['w3', null, '2026-11-24T08:00:00.000001', 'video', 'm2', null, null, null]]
      .filter((r) => !before || r[2] < before);
    if (sql.includes('as hit')) {
      return { fields: [['id', 25], ['task_id', 25], ['created_at', 25], ['kind', 25], ['model', 25], ['extra', 3802], ['hit', 16], ['tail', 16], ['size', 20]], rows: rows.map((r, i) => [r[0], r[1], r[2], r[3], r[4], '{}', String(r[5] || '').toLowerCase() === params[5] ? 't' : 'f', i === rows.length - 1 ? 't' : 'f', String(rows.length)]) };
    }
    return { fields: [['id', 25], ['task_id', 25], ['created_at', 25], ['kind', 25], ['model', 25], ['user_email', 25], ['user_name', 25], ['user_image', 25]], rows };
  }
  if (sql.includes('recent_tasks')) return { fields: [['id', 25], ['created_at', 25], ['extra', 3802]], rows: [['t1', '2026-11-24T10:00:00.000001', '{"status":"failed"}']] };
  if (sql.includes('recent_signups')) return { fields: [['signup_at', 25], ['name', 25], ['email', 25], ['paid_cents', 20]], rows: [['2026-11-24T10:00:00', 'Ann', 'ann@example.com', '1990']] };
  if (sql.includes('signup_stages')) return { fields: [['hour', 25], ['signups', 23], ['used', 23], ['ordered', 23], ['paid', 23]], rows: [['2026-11-24T10:00:00', '3', '2', '1', '1']] };
  if (sql.includes('recent_checkouts')) return { fields: [['order_no', 25], ['later_paid_at', 25]], rows: [['o1', null]] };
  if (sql.includes('signup_sources')) return { fields: [['source', 25], ['landing_page', 25], ['referrer', 25], ['country', 25], ['signups', 23], ['generators', 23], ['payers', 23], ['paid_orders', 23], ['revenue_cents', 20]], rows: [['google', '/', '', 'US', '3', '2', '1', '1', '990'], ['google', '/a', '', 'DE', '2', '1', '0', '0', '0']] };
  if (sql.includes('daily_credits') && sql.includes('tx_count')) return { fields: [['type', 25], ['tx_count', 23], ['credits', 23]], rows: [['USAGE', '4', '-40']] };
  if (sql.includes('daily_signups')) {
    const n = Number(params[0]);
    const rows = [];
    for (let i = n - 1; i >= 0; i--) rows.push([new Date(Date.now() - i * 864e5).toISOString().slice(0, 10), String(i + 1), '2', '5', '10', '1', '30', i === 1 ? '2' : '0']);
    return { fields: OVERVIEW, rows };
  }
  return { fields: [], rows: [] };
}

const db = await fakePg({ password: PW, handler });
test.after(() => db.close());
const CONFIG = path.join(tmp, 'db.json');
fs.writeFileSync(CONFIG, JSON.stringify({
  'alpha.com': { domain: 'alpha.com', host: '127.0.0.1', port: db.port, database: 'postgres', user: 'stats_reader', password: PW, template: 'mksaas' },
  'beta.io': { domain: 'beta.io', host: '127.0.0.1', port: db.port, database: 'postgres', user: 'stats_reader', password: PW, template: 'shipany', schema: 'stats_demo' },
  'gamma.net': { domain: 'gamma.net', host: '127.0.0.1', port: db.port, user: 'stats_reader', password: 'not-it', template: 'mksaas' },
}), { mode: 0o600 });

const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('JOT_'))), JOT_DB_CONFIG: CONFIG, JOT_PG_SSL: 'disable', JOT_DATA: path.join(tmp, 'data'), JOT_DB_CA: path.join(tmp, 'none.pem') };
const run = (...args) => new Promise((resolve) => {
  execFile(process.execPath, [SCRIPT, ...args], { env, timeout: 20_000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
});
const callsSince = (n) => db.calls.slice(n);

test('--list：一行一个站，站名和主机', async () => {
  const r = await run('--list');
  assert.equal(r.code, 0);
  assert.equal(r.stdout, 'alpha.com\t127.0.0.1\nbeta.io\t127.0.0.1\ngamma.net\t127.0.0.1\n');
});

test('overview --json：形状和原来的脚本一样，天数按参数传', async () => {
  const n = db.calls.length;
  const r = await run('--site', 'alpha.com', '--days', '7', '--json');
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ['site', 'metric', 'days', 'timezone', 'basis', 'total', 'rows']);
  assert.equal(out.site, 'alpha.com');
  assert.equal(out.metric, 'overview');
  assert.equal(out.days, 7);
  assert.equal(out.timezone, 'UTC');
  assert.equal(out.basis, 'refunds');
  assert.equal(out.rows.length, 7);
  assert.equal(out.rows.at(-1).day, today);
  assert.equal(out.rows[0].success_rate, 0.9);
  assert.equal(out.total.day, '合计');
  assert.equal(out.total.active_users, null);
  assert.equal(out.total.paid_payments, 2);
  const calls = callsSince(n);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, ['7']);
  assert.match(calls[0].sql, /join stats\.daily_signups\(\$1::int\)/);
});

test('shipany：函数在这个站自己的 schema 里，成功率按任务算', async () => {
  const n = db.calls.length;
  const r = await run('--site', 'beta.io', '--days', '2', '--json');
  assert.equal(r.code, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).basis, 'tasks');
  const sql = callsSince(n)[0].sql;
  assert.match(sql, /stats_demo\.daily_signups/);
  assert.doesNotMatch(sql, /\bstats\.daily/);
  // 文字输出：表格加合计
  const t = await run('--site', 'beta.io', '--days', '2');
  assert.match(t.stdout, /beta\.io · overview · 最近 2 天/);
  assert.match(t.stdout, /合计/);
  assert.match(t.stdout, /成功率 = 1 − 失败数/);
});

test('--day 作为第二个参数传，不拼进 SQL；--by 按列合计', async () => {
  const n = db.calls.length;
  const r = await run('--site', 'alpha.com', '--metric', 'credits', '--days', '3', '--day', yesterday, '--json');
  assert.equal(r.code, 0, r.stderr);
  const c = callsSince(n)[0];
  assert.match(c.sql, /from stats\.daily_credits\(\$1::int\) where day = \$2::date/);
  assert.deepEqual(c.params, ['3', yesterday]);
  assert.ok(!c.sql.includes(yesterday));
  const s = JSON.parse((await run('--site', 'alpha.com', '--metric', 'sources', '--by', 'source', '--json')).stdout);
  assert.deepEqual(s.rows, [{ source: 'google', signups: 5, generators: 3, payers: 1, paid_orders: 1 }]);
  assert.equal(s.total, null);
});

test('作品：--status 改调 recent_tasks，状态是第 7 个参数', async () => {
  const n = db.calls.length;
  const r = await run('--site', 'beta.io', '--metric', 'works', '--status', 'failed', '--kind', 'image', '--json');
  assert.equal(r.code, 0, r.stderr);
  const c = callsSince(n)[0];
  assert.match(c.sql, /stats_demo\.recent_tasks\(\$1::int, \$2::int, \$3::text::timestamp, \$4::text, \$5::text, \$6::text, \$7::text\)/);
  assert.deepEqual(c.params, ['28', '60', null, null, 'image', null, 'failed']);
  assert.deepEqual(JSON.parse(r.stdout).rows[0].extra, { status: 'failed' });
});

test('people：一个连接跑三条，JSON 里 signups、stages、checkouts', async () => {
  const r = await run('--site', 'beta.io', '--metric', 'people', '--days', '7', '--json');
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.rows, []);
  assert.equal(out.total, null);
  assert.equal(out.signups[0].email, 'ann@example.com');
  assert.equal(out.signups[0].paid_cents, '1990'); // bigint 是文字，和原来一样
  assert.equal(out.stages[0].signups, 3);
  assert.equal(out.checkouts.length, 1);
  const text = await run('--site', 'beta.io', '--metric', 'people', '--days', '7');
  assert.match(text.stdout, /注册 3 人：生成过 2、下过单 1、付过 1/);
  assert.doesNotMatch(text.stdout, /ann@example\.com/);
});

test('出错：说清怎么办，从不带密码；爬虫那几项没有了', async () => {
  const orders = await run('--site', 'beta.io', '--metric', 'orders', '--json');
  assert.equal(orders.code, 1);
  assert.match(orders.stderr, /查询失败（42883）：function stats\.recent_orders/);
  assert.match(orders.stderr, /订单函数/);
  const mk = await run('--site', 'alpha.com', '--metric', 'orders');
  assert.match(mk.stderr, /库里没有订单金额/);
  const bad = await run('--site', 'gamma.net');
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /28P01/);
  assert.match(bad.stderr, /密码不对/);
  for (const r of [orders, mk, bad]) {
    assert.ok(!r.stderr.includes(PW) && !r.stderr.includes('not-it'));
  }
  for (const m of ['bots', 'bot_hits']) {
    const r = await run('--site', 'alpha.com', '--metric', m);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /--metric 只能是/);
  }
  const by = await run('--site', 'alpha.com', '--metric', 'overview', '--by', 'source');
  assert.match(by.stderr, /--by 只能配 --metric sources/);
  const none = await run('--site', 'nobody.com');
  assert.match(none.stderr, /业务库里没有 "nobody\.com"/);
});

test('没接业务库、外面的库不加密：都不连', async () => {
  const r = await new Promise((resolve) => execFile(process.execPath, [SCRIPT, '--list'], { env: { ...env, JOT_DB_CONFIG: path.join(tmp, 'missing.json') } }, (err, stdout, stderr) => resolve({ code: err?.code, stderr })));
  assert.equal(r.code, 1);
  assert.match(r.stderr, /还没接业务库/);
  const plain = path.join(tmp, 'plain.json');
  fs.writeFileSync(plain, JSON.stringify({ 'x.com': { host: 'db.example.com', port: 5432, user: 'stats_reader', password: 'x', sslmode: 'disable' } }), { mode: 0o600 });
  const p = await new Promise((resolve) => execFile(process.execPath, [SCRIPT, '--site', 'x.com'], { env: { ...env, JOT_DB_CONFIG: plain, JOT_PG_SSL: '' } }, (err, stdout, stderr) => resolve({ code: err?.code, stderr })));
  assert.equal(p.code, 1);
  assert.match(p.stderr, /要加密/);
});

test('checkSite（接数据页的试一下）：装了哪几份、今天和昨天的数', async () => {
  process.env.JOT_PG_SSL = 'disable';
  process.env.JOT_DB_CA = path.join(tmp, 'none.pem');
  try {
    const { checkSite } = await import('../connectors/site-stats.mjs');
    const site = JSON.parse(fs.readFileSync(CONFIG, 'utf8'))['beta.io'];
    const r = await checkSite(site);
    assert.equal(r.schema, 'stats_demo');
    assert.deepEqual(r.parts, { stats: true, sources: false, orders: true, people: false, works: false, fails: false });
    assert.equal(r.yesterday.day, yesterday);
    assert.equal(r.yesterday.signups, 2);
    assert.equal(r.yesterday.paid_payments, 2);
    assert.equal(r.today.day, today);
    const params = db.calls.find((c) => c.sql.includes('pg_proc')).params;
    assert.deepEqual(params, ['stats_demo']);
  } finally {
    delete process.env.JOT_PG_SSL;
    delete process.env.JOT_DB_CA;
  }
});

test('热门榜、按用户翻：几段同时翻（小连接池），同一个任务算一个', async () => {
  const r = await run('--site', 'alpha.com', '--metric', 'work_models', '--days', '3', '--from', '2026-11-24T00:00:00.000Z', '--to', '2026-11-25T00:00:00.000Z', '--json');
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.rows, [{ kind: 'image', model: 'm1', tasks: 1 }, { kind: 'video', model: 'm2', tasks: 1 }]);
  assert.equal(out.users[0].email, 'ann@example.com');
  assert.equal(out.users[0].tasks, 1);
  assert.equal(out.partial, false);
  const u = await run('--site', 'alpha.com', '--metric', 'works', '--user', 'ANN@example.com', '--from', '2026-11-24T00:00:00.000Z', '--to', '2026-11-25T00:00:00.000Z', '--json');
  assert.equal(u.code, 0, u.stderr);
  const found = JSON.parse(u.stdout);
  assert.deepEqual(found.rows.map((x) => x.id), ['w1', 'w2']);
  assert.ok(found.rows.every((x) => !('hit' in x) && !('tail' in x) && !('size' in x)));
});
