// 示例（src/demo.mjs，假数据 demo-plausible / demo-ga4 / demo-stats / demo-works / demo-search）：生成的内容齐不齐、和真数据分开、
// 编的注册订单前后对得上、示例服务能开能关、主程序上能开示例。
// 全在临时目录、随机空端口里跑，不碰 8766 / 8767，不弹窗口。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-demo-')));
const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});
const DEMO_PORT = await freePort();
process.env.JOT_DEMO_PORT = String(DEMO_PORT);
process.env.JOT_DEMO_DIR = path.join(tmp, 'demo');
const { buildDemo, demoEnv, startDemo, stopDemo } = await import('../src/demo.mjs');

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('JOT_') && k !== 'NODE_TEST_CONTEXT'));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const post = (port, p) => fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

test.after(() => stopDemo().catch(() => {}));

test('不在示例的环境里不生成，免得写进真数据', async () => {
  await assert.rejects(buildDemo(), /只能在示例的环境里生成/);
});

test('生成：站、记录、各种状态的任务卡、经验、审查、外链、对话都有，日期跟着今天走', () => {
  const root = path.join(tmp, 'built');
  fs.mkdirSync(root);
  const env = { ...cleanEnv(), ...demoEnv(root) };
  execFileSync(process.execPath, [path.join(ROOT, 'src', 'demo.mjs'), 'build'], { env, stdio: 'pipe' });
  const data = path.join(root, 'data');

  const config = readJson(path.join(data, 'config.json'));
  assert.equal(config.setupDone, true);
  assert.deepEqual(config.projects, ['头像站', '字幕站', '修图站', '配乐站', '简历站']);
  const sites = readJson(path.join(root, 'sites.json')).sites;
  assert.deepEqual(sites.map((s) => s.domain), ['avatarly.example', 'subcap.example', 'photofix.example', 'tunebox.example', 'resumekit.example']);
  assert.deepEqual(sites.map((s) => s.stats || null), ['avatarly', 'subcap', 'photofix', 'tunebox', null], '上线了的站接了业务库');
  assert.deepEqual(config.hiddenTabs, ['works']);
  assert.ok(fs.existsSync(path.join(root, '.jr-agent-demo')));
  // 修图站作品墙的小图：画好放进作品页的缓存，文件头是图片
  const thumbs = fs.readdirSync(path.join(data, 'cache', 'works'));
  assert.equal(thumbs.length, 48);
  assert.ok(thumbs.every((f) => /^[0-9a-f]{40}\.jpg$/.test(f)));
  assert.equal(fs.readFileSync(path.join(data, 'cache', 'works', thumbs[0])).subarray(1, 4).toString(), 'PNG');
  // 修图站这周的简报：走真的把关流程，引用的事实都对得上，句子里的数都在事实里
  const briefs = fs.readdirSync(path.join(data, 'briefs', 'photofix'));
  assert.equal(briefs.length, 1);
  const brief = readJson(path.join(data, 'briefs', 'photofix', briefs[0]));
  assert.equal(brief.model, '示例');
  assert.ok(brief.headline && brief.items.length >= 1);
  assert.ok(brief.items.every((it) => it.facts.length && !it.unverified.length));

  const tasks = fs.readdirSync(path.join(data, 'tasks')).map((f) => fs.readFileSync(path.join(data, 'tasks', f), 'utf8'));
  const statuses = new Set(tasks.map((t) => t.match(/^status: "(\w+)"/m)?.[1]));
  for (const st of ['open', 'claimed', 'done', 'blocked', 'proposed']) assert.ok(statuses.has(st), `少了 ${st} 的卡`);
  assert.ok(tasks.some((t) => /^maybe_done: /m.test(t)), '少了交验收的卡');
  assert.ok(tasks.some((t) => /^wait_until: "\d{4}-/m.test(t)), '少了在等的卡');
  assert.equal(fs.readdirSync(path.join(data, 'lessons')).length, 5);
  assert.equal(fs.readdirSync(path.join(data, 'chats')).filter((f) => f.endsWith('.json')).length, 1);
  assert.equal(readJson(path.join(data, 'backlinks.json')).items.length, 9);
  assert.ok(fs.existsSync(path.join(path.dirname(data), 'archive', 'mail.sqlite')), '少了假的客服邮件归档');

  // 今天有记录；最早的是两周前
  const today = new Date();
  const ymd = (d) => `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  assert.ok(fs.existsSync(path.join(data, 'entries', ymd(today))), '今天没有记录');

  // 审查用编好的网页查过：修图站几乎都过了，简历站还打不开
  const auditDir = path.join(data, 'state', 'audit');
  const files = fs.readdirSync(auditDir).join(' ');
  for (const d of ['photofix.example', 'tunebox.example', 'resumekit.example']) assert.match(files, new RegExp(d.replace('.', '\\.')));
  const run = (domain) => execFileSync(process.execPath, [path.join(ROOT, 'bin', 'jot.mjs'), 'audit', domain, '--cached'], { env, encoding: 'utf8' });
  assert.match(run('photofix.example'), /0 项没过/);
  assert.match(run('resumekit.example'), /首页能打开（home）：没过/);
  // 搜索、业务库读的是示例自己的假数据：四个已上线的站都接上了搜索
  const audit = (d) => readJson(path.join(auditDir, `${d}.json`)).results;
  const pf = audit('photofix.example');
  for (const k of ['gsc', 'bing', 'biz', 'sources', 'ai_seen']) assert.equal(pf[k].status, 'pass', `修图站 ${k}：${pf[k].detail}`);
  assert.equal(audit('tunebox.example').bing.status, 'pass');

  // 两个假的搜索归档：修图站一年多的数、到昨天为止；Bing 到前天
  const { DatabaseSync } = require('node:sqlite');
  const gsc = new DatabaseSync(path.join(root, 'archive', 'gsc.sqlite'), { readOnly: true });
  const g = gsc.prepare("select count(*) n, max(date) last from site_daily where site = 'photofix.example'").get();
  assert.ok(g.n > 300);
  const utc = (k) => new Date(Date.now() - k * 864e5).toISOString().slice(0, 10);
  assert.equal(g.last, utc(1));
  assert.ok(gsc.prepare("select count(*) n from dim_daily where dim = 'query'").get().n > 1000);
  assert.ok(gsc.prepare('select count(*) n from hourly').get().n > 0);
  gsc.close();
  const bing = new DatabaseSync(path.join(root, 'archive', 'bing.sqlite'), { readOnly: true });
  assert.equal(bing.prepare('select max(date) d from site_daily').get().d, utc(2));
  assert.equal(bing.prepare('select count(distinct site) n from site_daily').get().n, 4);
  assert.ok(bing.prepare("select count(*) n from weekly where dim = 'query'").get().n > 100);
  bing.close();

  // 有 git 的话，三个仓库里有 jr 的提交
  try {
    const log = execFileSync('git', ['-C', path.join(root, 'code', 'photofix'), 'log', '--format=%an'], { encoding: 'utf8' });
    assert.match(log, /^jr$/m);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
});

test('假的访客统计：最后一天是今天，配乐站上线前没有数，不认识的站报错', () => {
  const script = path.join(ROOT, 'src', 'demo-plausible.mjs');
  const run = (...a) => JSON.parse(execFileSync(process.execPath, [script, ...a, '--json'], { encoding: 'utf8' }));
  const o = run('--site', 'photofix.example', '--metric', 'overview', '--days', '15');
  assert.equal(o.rows.length, 15);
  const d = new Date();
  assert.equal(o.rows.at(-1).day, `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  assert.ok(o.rows.slice(0, -1).every((r) => r.visitors > 50));
  assert.deepEqual(run('--site', 'photofix.example', '--metric', 'overview', '--days', '15'), o, '同一天每次一样');
  const t = run('--site', 'tunebox.example', '--metric', 'overview', '--days', '30');
  assert.equal(t.rows[0].visitors, 0);
  const src = run('--site', 'photofix.example', '--metric', 'breakdown', '--property', 'source', '--from', o.rows[0].day, '--to', o.rows.at(-1).day, '--limit', '3');
  assert.equal(src.rows.length, 3);
  assert.equal(src.rows[0].name, 'Google');
  assert.throws(() => execFileSync(process.execPath, [script, '--site', 'other.com', '--metric', 'overview', '--days', '7'], { stdio: 'pipe' }));
});

test('假的 GA4：列出示例站的媒体资源，按请求的维度和时间段出报表，实时有人，同一天每次一样', () => {
  const script = path.join(ROOT, 'src', 'demo-ga4.mjs');
  const list = JSON.parse(execFileSync(process.execPath, [script, 'list'], { encoding: 'utf8' })).properties;
  assert.deepEqual(list.map((p) => p.domains[0]), ['avatarly.example', 'subcap.example', 'photofix.example', 'tunebox.example']);
  const pf = list.find((p) => p.domains[0] === 'photofix.example').property;
  const day = (n) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
  const ranges = [{ startDate: day(7), endDate: day(1), name: 'cur' }, { startDate: day(14), endDate: day(8), name: 'prev' }];
  const calls = [
    { property: pf, kind: 'batch', body: { requests: [
      { dateRanges: ranges, dimensions: [{ name: 'nthDay' }], metrics: [{ name: 'activeUsers' }, { name: 'sessions' }] },
      { dateRanges: ranges, dimensions: [{ name: 'sessionSourceMedium' }], metrics: [{ name: 'sessions' }], metricAggregations: ['TOTAL'] },
    ] } },
    { property: pf, kind: 'realtime', body: { metrics: [{ name: 'activeUsers' }] } },
    { property: '1', kind: 'report', body: {} },
  ];
  const run = () => JSON.parse(execFileSync(process.execPath, [script, 'run'], { input: JSON.stringify({ calls }), encoding: 'utf8' })).results;
  const [batch, live, bad] = run();
  const [series, src] = batch.data.reports;
  assert.equal(series.rows.length, 14, '两段各 7 天');
  assert.ok(series.rows.every((r) => Number(r.metricValues[0].value) > 50 && Number(r.metricValues[1].value) >= Number(r.metricValues[0].value)));
  assert.equal(src.rows[0].dimensionValues[0].value, 'google / organic');
  assert.equal(src.totals.length, 2);
  assert.ok(Number(live.data.rows[0].metricValues[0].value) > 0);
  assert.equal(bad.ok, false);
  assert.deepEqual(run()[0], batch, '同一天每次一样');
});

test('假的作品：只有修图站有，每小时的个数和成功生成、失败对得上，能按游标往前翻', () => {
  const script = path.join(ROOT, 'src', 'demo-stats.mjs');
  const run = (...a) => JSON.parse(execFileSync(process.execPath, [script, ...a, '--json'], { encoding: 'utf8' }));
  const yday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
  const all = run('--site', 'photofix', '--metric', 'works', '--days', '2', '--limit', '2000', '--status', 'all').rows.filter((w) => w.created_at.startsWith(yday));
  const o = run('--site', 'photofix', '--metric', 'overview', '--days', '2').rows.find((r) => r.day === yday);
  assert.equal(all.filter((w) => w.extra.status === 'success').length, o.generations);
  assert.equal(all.filter((w) => w.extra.status !== 'success').length, o.refund_count);
  const page = run('--site', 'photofix', '--metric', 'works', '--days', '90', '--limit', '30').rows;
  assert.equal(page.length, 30);
  assert.ok(page.every((w, i) => w.extra.status === 'success' && (!i || w.created_at <= page[i - 1].created_at)), '成功的，新的在前');
  assert.ok(page.every((w) => JSON.parse(w.info).images[0].url.startsWith('https://cdn.photofix.example/')));
  const last = page.at(-1);
  const next = run('--site', 'photofix', '--metric', 'works', '--days', '90', '--limit', '5', '--before', `${last.created_at}|${last.id}`).rows;
  assert.ok(next.length === 5 && next.every((w) => w.created_at < last.created_at));
  assert.ok(run('--site', 'photofix', '--metric', 'works', '--days', '90', '--limit', '10', '--status', 'failed').rows.every((w) => w.extra.status !== 'success' && JSON.parse(w.info).errorMessage));
  assert.deepEqual(run('--site', 'avatarly', '--metric', 'works', '--days', '7', '--limit', '10').rows, []);
  const top = run('--site', 'photofix', '--metric', 'work_models', '--days', '1', '--from', `${yday}T00:00:00Z`, '--to', `${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  assert.equal(top.rows.reduce((a, r) => a + r.tasks, 0), o.generations, '热门模型只数成功的');
  assert.ok(top.users.length > 0 && top.users.every((u) => u.by.reduce((a, b) => a + b[2], 0) === u.tasks));
});

test('假的业务数据：注册、订单、付款的人前后对得上，配乐站没有订单，同一天每次一样', () => {
  const script = path.join(ROOT, 'src', 'demo-stats.mjs');
  const run = (...a) => JSON.parse(execFileSync(process.execPath, [script, ...a, '--json'], { encoding: 'utf8' }));
  assert.deepEqual(execFileSync(process.execPath, [script, '--list'], { encoding: 'utf8' }).trim().split('\n').map((l) => l.split('\t')[0]), ['photofix', 'avatarly', 'subcap', 'tunebox']);

  const o = run('--site', 'photofix', '--metric', 'overview', '--days', '7');
  assert.equal(o.rows.length, 7);
  assert.equal(o.rows.at(-1).day, new Date().toISOString().slice(0, 10), '按 UTC 分天，最后一天是今天');
  assert.equal(o.total.signups, o.rows.reduce((a, r) => a + r.signups, 0));
  assert.ok(o.rows.slice(0, -1).every((r) => r.signups > 5 && r.usage_count >= r.generations));
  assert.deepEqual(run('--site', 'photofix', '--metric', 'overview', '--days', '7'), o, '同一天每次一样');

  // 订单：和总览的“已付订单”一样多；付钱的人都在注册名单里
  const orders = run('--site', 'photofix', '--metric', 'orders', '--days', '7', '--limit', '500').rows;
  assert.equal(orders.length, o.total.paid_payments);
  assert.ok(orders.length > 10);
  assert.ok(orders.every((x) => x.provider === 'creem' && [900, 1900, 3900].includes(x.amount) && x.signup_at < x.paid_at));
  const people = run('--site', 'photofix', '--metric', 'people', '--days', '20', '--limit', '2000');
  const emails = new Set(people.signups.map((p) => p.email));
  assert.ok(orders.every((x) => emails.has(x.customer_email)), '付钱的人要在注册名单里');
  assert.equal(people.signups.filter((p) => p.orders_paid).length > 0, true);
  assert.ok(people.checkouts.length > 0 && people.stages.length > 0);
  assert.ok(people.signups.every((p) => /@example\.(com|org|net)$/.test(p.email)), '邮箱都是保留的示例域名');

  // 注册来源合计和注册数一样
  const src = run('--site', 'photofix', '--metric', 'sources', '--days', '7');
  assert.equal(src.rows.reduce((a, r) => a + r.signups, 0), o.total.signups);

  // 头像站用 Stripe、字幕站用 Creem，各有自己的价格和单号前缀
  const av = run('--site', 'avatarly', '--metric', 'orders', '--days', '7', '--limit', '500').rows;
  assert.ok(av.length > orders.length && av.every((x) => x.provider === 'stripe' && [600, 1200, 2900].includes(x.amount) && x.order_no.startsWith('AV')));
  const sc = run('--site', 'subcap', '--metric', 'orders', '--days', '7', '--limit', '500').rows;
  assert.ok(sc.length > 0 && sc.every((x) => x.provider === 'creem' && x.order_no.startsWith('SC')));

  // 配乐站：Stripe 还卡着，没有订单；上线前没有数
  assert.deepEqual(run('--site', 'tunebox', '--metric', 'orders', '--days', '30', '--limit', '500').rows, []);
  const t = run('--site', 'tunebox', '--metric', 'overview', '--days', '30');
  assert.equal(t.rows[0].signups, 0);
  assert.equal(t.total.paid_payments, 0);
  assert.throws(() => execFileSync(process.execPath, [script, '--site', 'other', '--metric', 'overview', '--days', '7', '--json'], { stdio: 'pipe' }));
  assert.throws(() => execFileSync(process.execPath, [script, '--site', 'photofix', '--metric', 'bots', '--days', '7', '--json'], { stdio: 'pipe' }), /指标只能是/);
});

test('示例服务：开起来是示例、不改开机启动、点关掉就退出；不删没有标记的文件夹', async () => {
  const r = await startDemo({ mainPort: 1 });
  assert.equal(r.port, DEMO_PORT);
  const o = await (await fetch(`http://127.0.0.1:${DEMO_PORT}/api/overview`)).json();
  assert.deepEqual(o.setup.demo, { main: 1 });
  assert.equal(o.name, 'jr');
  assert.equal(o.setup.ai, 'none');
  // 总览的注册、订单、搜索点击有数
  const part = async (src) => (await fetch(`http://127.0.0.1:${DEMO_PORT}/api/overview/part?src=${src}`)).json();
  const [biz, gsc, bing] = await Promise.all([part('biz'), part('gsc'), part('bing')]);
  assert.ok(biz.rows['photofix.example'].signups.now > 0 && biz.rows['photofix.example'].paid.now > 0);
  assert.ok(gsc.rows['photofix.example'].clicks.now > 0);
  assert.ok(bing.rows['photofix.example'].clicks.now > 0);
  const orders = await (await fetch(`http://127.0.0.1:${DEMO_PORT}/api/orders?days=7`)).json();
  assert.ok(orders.orders.length > 0);
  assert.deepEqual(await (await fetch(`http://127.0.0.1:${DEMO_PORT}/api/demo`)).json(), { demo: true });
  const auto = await fetch(`http://127.0.0.1:${DEMO_PORT}/api/settings/autostart`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"on":true}' });
  assert.equal(auto.status, 409);
  assert.equal((await post(DEMO_PORT, '/api/demo')).status, 409, '示例里不能再开示例');

  // 再开一次：先关掉旧的、重新生成
  const again = await startDemo({ mainPort: 1 });
  assert.equal(again.port, DEMO_PORT);

  const stop = await post(DEMO_PORT, '/api/demo/stop');
  assert.deepEqual(await stop.json(), { ok: true, main: 1 });
  for (let i = 0; i < 50; i++) {
    const up = await fetch(`http://127.0.0.1:${DEMO_PORT}/api/demo`).then(() => true, () => false);
    if (!up) break;
    await new Promise((res) => setTimeout(res, 100));
  }
  await assert.rejects(fetch(`http://127.0.0.1:${DEMO_PORT}/api/demo`));

  // 示例文件夹里有别的东西（没有标记）：不删，报错
  fs.rmSync(path.join(tmp, 'demo', '.jr-agent-demo'));
  await assert.rejects(startDemo({ mainPort: 1 }), /不敢删/);
  assert.ok(fs.existsSync(path.join(tmp, 'demo', 'data', 'config.json')));
});

test('主程序：GET /api/demo 说不是示例，/api/demo/stop 不让关自己', async () => {
  const port = await freePort();
  const data = path.join(tmp, 'main-data');
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.mjs')], {
    env: { ...cleanEnv(), JOT_PORT: String(port), JOT_DATA: data, JOT_AICODING: path.join(tmp, 'main-code'), JOT_AI: 'none' },
    stdio: 'ignore',
  });
  try {
    let res;
    for (let i = 0; i < 100; i++) {
      res = await fetch(`http://127.0.0.1:${port}/api/demo`).catch(() => null);
      if (res) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.deepEqual(await res.json(), { demo: false });
    assert.equal((await post(port, '/api/demo/stop')).status, 404);
    const o = await (await fetch(`http://127.0.0.1:${port}/api/overview`)).json();
    assert.equal(o.setup.demo, undefined);
  } finally {
    child.kill();
  }
});
