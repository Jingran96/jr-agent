// 接数据页的业务库、GA4（src/connect-db.mjs 和 /api/connect/db…、/api/connect/ga4/test、/api/connect/sql/…）：
// 存、试、删；postgres 账号换成只读的 stats_reader、它的密码不存；响应里从不带密码；示例里不能存；SQL 只给列出来的几份。
// 数据库和 Google 都是本机的假服务器（test/fake-pg.mjs、下面的 http 服务），不连外网、不连真的库。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakePg } from './fake-pg.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-connect-db-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const j = (...p) => p.join('');
const PW = j('Rd7', 'Kq2xWm9', 'pLs4Tz');
const SUPER_PW = j('Sup3r', 'Adm1nPw', 'Zz8');
const { privateKey: PEM } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const EMAIL = 'reader@sample-proj.iam.gserviceaccount.com';
const SA = JSON.stringify({ type: 'service_account', project_id: 'sample-proj', private_key_id: j('ab12cd34', 'ef56ab78cd90'), private_key: PEM, client_email: EMAIL });
const SECRETS = [PW, SUPER_PW, PEM.split('\n')[4], 'PRIVATE KEY'];

// ---------- 假的库：只认 stats_reader.ref1 ----------
const OVERVIEW = [['day', 25], ['signups', 23], ['active_users', 23], ['generations', 23], ['usage_count', 23], ['refund_count', 23], ['credits_used', 23], ['paid_payments', 23]];
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const db = await fakePg({
  user: 'stats_reader.ref1',
  password: PW,
  handler(sql, params) {
    if (sql.includes('pg_proc')) {
      const fns = params[0] === 'stats_alpha' ? ['daily_signups', 'daily_active_users', 'daily_generations', 'daily_credits', 'daily_payments', 'daily_success', 'daily_model_status', 'total_users', 'overview_by', 'signup_sources', 'recent_orders'] : ['daily_signups'];
      return { fields: [['name', 19], ['ok', 16]], rows: fns.map((f) => [f, 't']) };
    }
    if (sql.includes('stats_nope.')) return { error: { code: '3F000', message: 'schema "stats_nope" does not exist' } };
    if (sql.includes('daily_signups')) return { fields: OVERVIEW, rows: [[day(-1), '7', '3', '40', '40', '2', '300', '2'], [day(0), '1', '1', '5', '5', '0', '20', '0']] };
    return { fields: [], rows: [] };
  },
});
test.after(() => db.close());

// ---------- 假的 Google：令牌、GA4 管理接口、GA4 数据接口 ----------
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const google = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/token') {
      const claims = JSON.parse(Buffer.from(new URLSearchParams(body).get('assertion').split('.')[1], 'base64url'));
      if (claims.scope !== 'https://www.googleapis.com/auth/analytics.readonly') return json(res, 400, { error: 'invalid_scope' });
      return json(res, 200, { access_token: 'ga-tok', expires_in: 3600 });
    }
    if (req.headers.authorization !== 'Bearer ga-tok') return json(res, 401, { error: { message: 'no' } });
    if (p === '/admin/accountSummaries') return json(res, 200, { accountSummaries: [{ account: 'accounts/11', displayName: 'Main', propertySummaries: [{ property: 'properties/501', displayName: 'Alpha' }, { property: 'properties/502', displayName: 'Side' }] }] });
    if (p === '/admin/properties/501') return json(res, 200, { timeZone: 'UTC', currencyCode: 'USD' });
    if (p === '/admin/properties/501/dataStreams') return json(res, 200, { dataStreams: [{ webStreamData: { defaultUri: 'https://www.alpha.com/' } }] });
    if (p === '/admin/properties/502') return json(res, 200, { timeZone: 'UTC' });
    if (p === '/admin/properties/502/dataStreams') return json(res, 200, { dataStreams: [{ webStreamData: { defaultUri: 'https://side.example' } }] });
    if (p === '/data/properties/501:runReport') return json(res, 200, { rows: [{ metricValues: [{ value: '12' }] }] });
    if (p === '/data/properties/502:runReport') return json(res, 403, { error: { code: 403, message: 'User does not have sufficient permissions for this property.', status: 'PERMISSION_DENIED' } });
    json(res, 404, {});
  });
});
await new Promise((r) => google.listen(0, '127.0.0.1', r));
test.after(() => google.close());
const gBase = `http://127.0.0.1:${google.address().port}`;

// ---------- 在临时目录开一个 jr-agent ----------
const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

async function startServer(t, extra = {}) {
  const port = await freePort();
  const data = path.join(tmp, `data-${port}`);
  fs.mkdirSync(data, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('JOT_')));
  const server = spawn(process.execPath, ['src/server.mjs'], {
    cwd: ROOT,
    env: {
      ...env,
      JOT_PORT: String(port), JOT_DATA: data, JOT_AICODING: path.join(tmp, 'code'), JOT_BUTLER: path.join(tmp, 'butler'),
      JOT_CLAUDE_DIR: path.join(tmp, 'claude'), JOT_CODEX_HOME: path.join(tmp, 'no-codex'), JOT_KNOWN_SECRETS: 'off', JOT_CONNECT_SYNC: '0',
      JOT_PG_SSL: 'disable', // 假的库不加密；正式用时默认要加密、核对证书
      JOT_GOOGLE_TOKEN_URL: `${gBase}/token`, JOT_GA4_ADMIN_API: `${gBase}/admin`, JOT_GA4_DATA_API: `${gBase}/data`,
      ...extra,
    },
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
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 80; i++) {
    if (await fetch(`${base}/api/connect`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    const text = await res.text();
    for (const s of SECRETS) assert.ok(!text.includes(s), `${method} ${url} 的响应里漏了 ${s.slice(0, 4)}…`);
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed, type: res.headers.get('content-type') || '', headers: res.headers };
  };
  return { base, data, call, dbFile: path.join(data, 'connect', 'db.json') };
}

const url = (user, pw) => `postgresql://${user}:${pw}@127.0.0.1:${db.port}/postgres`;

test('业务库：存、试、删；postgres 换成 stats_reader、它的密码不存；密码从不出去', async (t) => {
  const { call, dbFile } = await startServer(t);
  for (const [domain, template] of [['alpha.com', 'shipany'], ['beta.io', 'mksaas'], ['gamma.net', 'mksaas'], ['delta.org', 'shipany']]) {
    assert.equal((await call('POST', '/api/connect/site', { site: { domain, template } })).status, 200);
  }
  let st = (await call('GET', '/api/connect')).body;
  assert.equal(st.db.from, 'own');
  assert.equal(st.db.status, 'off');
  assert.deepEqual(st.db.choices.map((c) => c.domain).sort(), ['alpha.com', 'beta.io', 'delta.org', 'gamma.net']);
  assert.equal(st.db.sql.shipany[0].file, 'supabase-stats-reader-shipany.sql');
  assert.ok(st.db.sql.mksaas.every((x) => !x.file.includes('orders')), 'mksaas 没有订单那份');

  // 不在站点名单里的、没连接串的、连接串不对的
  assert.match((await call('POST', '/api/connect/db', { domain: 'nope.com', url: url('stats_reader.ref1', PW) })).body.error, /先在上面的“站点”里加上/);
  assert.match((await call('POST', '/api/connect/db', { domain: 'alpha.com' })).body.error, /连接串/);
  assert.match((await call('POST', '/api/connect/db', { domain: 'alpha.com', url: 'mysql://x@y/z' })).body.error, /postgresql:\/\//);
  assert.match((await call('POST', '/api/connect/db', { domain: 'alpha.com', url: `${url('postgres.ref1', SUPER_PW).replace('127.0.0.1', 'db.example.com')}?sslmode=disable` })).body.error, /要加密/);
  // postgres 账号、没填只读账号的密码：不拿 postgres 的密码顶
  assert.match((await call('POST', '/api/connect/db', { domain: 'alpha.com', url: url('postgres.ref1', SUPER_PW) })).body.error, /只读账号的密码/);

  // Supabase 复制出来的连接串（postgres.<ref>），密码填在旁边那格
  let r = await call('POST', '/api/connect/db', { domain: 'alpha.com', url: url('postgres.ref1', SUPER_PW), password: PW });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.warnings.join(' '), /stats_reader/);
  const saved = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  assert.equal(fs.statSync(dbFile).mode & 0o777, 0o600);
  assert.deepEqual(saved['alpha.com'], { domain: 'alpha.com', host: '127.0.0.1', port: db.port, database: 'postgres', user: 'stats_reader.ref1', password: PW, template: 'shipany', schema: 'stats_alpha', tables: 'public' });
  assert.ok(!fs.readFileSync(dbFile, 'utf8').includes(SUPER_PW), 'postgres 的密码不存');
  // 脱敏认得出这个密码（src/secrets.mjs 读 data/connect/ 下的每个文件）
  const { loadKnownSecrets } = await import('../src/secrets.mjs');
  const known = loadKnownSecrets({ home: tmp, aicoding: tmp, data: path.dirname(path.dirname(dbFile)) });
  assert.ok(known.has(PW), 'stats_reader 的密码收进已知密钥');
  st = r.body.status;
  assert.equal(st.db.status, 'on');
  assert.deepEqual(st.db.sites.map((s) => [s.domain, s.user, s.host, s.pw_tail, s.schema]), [['alpha.com', 'stats_reader.ref1', '127.0.0.1', PW.slice(-4), 'stats_alpha']]);

  // 试刚存的这一个：昨天的数、装了哪几份
  r = await call('POST', '/api/connect/db/test', { domain: 'alpha.com' });
  assert.equal(r.status, 200);
  const a = r.body.result.sites[0];
  assert.equal(r.body.result.ok, true);
  assert.deepEqual(a.yesterday, { day: day(-1), signups: 7, paid_payments: 2, generations: 40 });
  assert.equal(a.parts.stats, true);
  assert.equal(a.parts.sources, true);
  assert.equal(a.parts.orders, true);
  assert.equal(a.parts.people, false);
  assert.deepEqual(db.calls.find((c) => c.sql.includes('pg_proc')).params, ['stats_alpha']);
  assert.equal(r.body.status.db.sites[0].test.ok, true);

  // 同一个库同一个账号的第二个站：密码不填就用存过的
  r = await call('POST', '/api/connect/db', { domain: 'beta.io', url: url('postgres.ref1', '[YOUR-PASSWORD]') });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(JSON.parse(fs.readFileSync(dbFile, 'utf8'))['beta.io'].password, PW);
  assert.equal(JSON.parse(fs.readFileSync(dbFile, 'utf8'))['beta.io'].schema, 'stats');
  // 同一个库里统计 schema 重名
  assert.match((await call('POST', '/api/connect/db', { domain: 'delta.org', url: url('stats_reader.ref1', PW), stats: 'stats_alpha' })).body.error, /已经给 alpha\.com 用了/);
  assert.match((await call('POST', '/api/connect/db', { domain: 'delta.org', url: url('stats_reader.ref1', PW), stats: 'Bad-Name' })).body.error, /schema/);

  // 不是 postgres 账号的连接串：用里面的密码（这里是错的）
  assert.match((await call('POST', '/api/connect/db', { domain: 'gamma.net', url: url('stats_reader.ref1', 'wrong-password-1') })).body.error, /MkSaaS 的站一个 Supabase 项目只放一个/);
  assert.equal((await call('POST', '/api/connect/db', { domain: 'gamma.net', template: 'shipany', stats: 'stats_gamma', url: url('stats_reader.ref1', 'wrong-password-1') })).status, 200);
  // 统计函数没装（schema 不存在）
  assert.equal((await call('POST', '/api/connect/db', { domain: 'delta.org', url: url('stats_reader.ref1', PW), stats: 'stats_nope' })).status, 200);

  // 全部试一下：通的给数，不通的说清为什么
  r = await call('POST', '/api/connect/db/test', {});
  const by = Object.fromEntries(r.body.result.sites.map((s) => [s.domain, s]));
  assert.equal(r.body.result.ok, true);
  assert.equal(by['beta.io'].ok, true);
  assert.equal(by['gamma.net'].ok, false);
  assert.match(by['gamma.net'].error, /密码不对/);
  assert.match(by['gamma.net'].detail, /password authentication failed/);
  assert.equal(by['delta.org'].ok, false);
  assert.match(by['delta.org'].error, /统计 SQL/);
  st = r.body.status;
  assert.equal(st.db.status, 'error', '有站没通就标出错');
  assert.equal(st.db.sites.find((s) => s.domain === 'gamma.net').test.ok, false);

  // 页面状态里没有密码
  const text = JSON.stringify((await call('GET', '/api/connect')).body);
  assert.ok(!text.includes(PW) && !text.includes('wrong-password-1'));

  // 删：删一个；删光了文件也没了
  assert.equal((await call('DELETE', '/api/connect/db?domain=nope.com')).status, 404);
  for (const d of ['gamma.net', 'delta.org', 'beta.io']) assert.equal((await call('DELETE', `/api/connect/db?domain=${d}`)).status, 200);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(dbFile, 'utf8'))), ['alpha.com']);
  r = await call('DELETE', '/api/connect/db?domain=alpha.com');
  assert.equal(r.body.status.db.status, 'off');
  assert.ok(!fs.existsSync(dbFile));
});

test('业务库的 SQL：只给列出来的几份，按站填好占位，密码那行不动', async (t) => {
  const { call } = await startServer(t);
  const q = new URLSearchParams({ template: 'shipany', domain: 'alpha.com', tables: 'acme-3', stats: 'stats_alpha', site_id: 'alpha.com' });
  let r = await call('GET', `/api/connect/sql/supabase-stats-reader-shipany.sql?${q}`);
  assert.equal(r.status, 200);
  assert.match(r.type, /^text\/plain/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const code = r.body.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
  assert.match(code, /create schema if not exists stats_alpha;/);
  assert.match(code, /"acme-3"\."user"/);
  assert.match(code, /and site_id = 'alpha\.com'/);
  assert.doesNotMatch(code, /__(SITE|STATS|AND_SITE)__/);
  assert.match(code, /password '<在这里换成你的密码>'/, '密码只在页面上填');

  r = await call('GET', `/api/connect/sql/supabase-orders-shipany.sql?${new URLSearchParams({ template: 'shipany', domain: 'alpha.com', stats: 'stats_alpha' })}`);
  const orders = r.body.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
  assert.match(orders, /left join lateral \(select coalesce\(nullif\(s\.utm_source, ''\).*"public"\.jr_signup_source s .* where x\.id = o\.user_id\) src on true/);
  assert.doesNotMatch(orders, /__SRC(_U)?__|__AND_SITE__/);
  r = await call('GET', '/api/connect/sql/supabase-people-shipany.sql?template=shipany&stats=stats_alpha');
  assert.match(r.body, /where x\.id = u\.id\) src on true/);

  // 索引：按模板挑那两条
  r = await call('GET', '/api/connect/sql/supabase-stats-indexes.sql?template=shipany&tables=public&stats=stats_alpha');
  assert.match(r.body, /^create index concurrently if not exists idx_ai_task_created_at on "public"\.ai_task \(created_at\);$/m);
  assert.doesNotMatch(r.body, /credit_transaction/);
  r = await call('GET', '/api/connect/sql/supabase-stats-indexes.sql?template=mksaas');
  assert.match(r.body, /on public\.credit_transaction \(created_at\);/);
  assert.doesNotMatch(r.body, /ai_task/);
  // mksaas 的没有占位，原样给
  r = await call('GET', '/api/connect/sql/supabase-stats-reader.sql');
  assert.match(r.body, /create role stats_reader login password '<在这里换成你的密码>'/);

  // 别的文件一律不给；占位的值不对就报错
  for (const bad of ['..%2Fpackage.json', 'manual.md', 'supabase-sources-shipany.sql', '%2E%2E%2F%2E%2E%2Fetc%2Fpasswd']) {
    assert.equal((await call('GET', `/api/connect/sql/${bad}`)).status, 404, bad);
  }
  assert.equal((await call('GET', '/api/connect/sql/supabase-works-shipany.sql?stats=Drop%20table')).status, 400);
  assert.equal((await call('GET', '/api/connect/sql/supabase-works-shipany.sql?tables=a%22b')).status, 400);
  assert.equal((await call('GET', "/api/connect/sql/supabase-works-shipany.sql?site_id=x'%20or%201%3D1")).status, 400);
});

let openssl = true;
try {
  execFileSync('openssl', ['version'], { stdio: 'ignore' });
} catch {
  openssl = false;
}

test('业务库的根证书：只收 CA 证书，存成 0600，能删', { skip: !openssl && '没有 openssl，跳过' }, async (t) => {
  const { call, data } = await startServer(t);
  const dir = fs.mkdtempSync(path.join(tmp, 'ca-'));
  const run = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=Test Root CA');
  run('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'srv.key', '-out', 'srv.csr', '-subj', '/CN=localhost');
  run('x509', '-req', '-in', 'srv.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'srv.pem', '-days', '2');
  run('x509', '-in', 'ca.pem', '-outform', 'DER', '-out', 'ca.der');
  const file = path.join(data, 'connect', 'db-ca.pem');

  assert.match((await call('POST', '/api/connect/db-ca', { pem: 'not a cert' })).body.error, /不是证书/);
  assert.match((await call('POST', '/api/connect/db-ca', { pem: fs.readFileSync(path.join(dir, 'srv.pem'), 'utf8') })).body.error, /不是根证书/);
  let r = await call('POST', '/api/connect/db-ca', { der: fs.readFileSync(path.join(dir, 'ca.der')).toString('base64') });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ca.name, 'Test Root CA');
  assert.equal(r.body.status.db.ca.name, 'Test Root CA');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(file, 'utf8'), /^-----BEGIN CERTIFICATE-----/);
  r = await call('DELETE', '/api/connect/db-ca');
  assert.equal(r.body.status.db.ca, null);
  assert.ok(!fs.existsSync(file));
});

test('示例里业务库只能看：存、删、传证书都是 409', async (t) => {
  const sites = path.join(tmp, 'demo-sites.json');
  fs.writeFileSync(sites, JSON.stringify({ sites: [{ domain: 'photofix.example', template: 'shipany' }] }));
  const { call } = await startServer(t, { JOT_DEMO: '1', JOT_SITES: sites, JOT_SITE_STATS: path.join(ROOT, 'src', 'demo-stats.mjs') });
  const st = (await call('GET', '/api/connect')).body;
  assert.equal(st.db.readonly, true);
  assert.equal(st.db.from, 'env');
  assert.equal((await call('POST', '/api/connect/db', { domain: 'photofix.example', url: url('stats_reader.ref1', PW) })).status, 409);
  assert.equal((await call('DELETE', '/api/connect/db?domain=photofix.example')).status, 409);
  assert.equal((await call('POST', '/api/connect/db-ca', { pem: 'x' })).status, 409);
  // 试一下照样能点，读的是编好的数
  const r = await call('POST', '/api/connect/db/test', {});
  assert.equal(r.status, 200);
  assert.equal(r.body.result.ok, true, JSON.stringify(r.body.result));
  assert.ok(r.body.result.sites.length > 0);
  assert.ok(r.body.result.sites[0].yesterday);
});

test('GA4：没传服务账号先说去传；传了以后试一下列出能读的媒体资源、对上哪些站、哪些站没有', async (t) => {
  const { call } = await startServer(t);
  for (const domain of ['alpha.com', 'beta.io']) await call('POST', '/api/connect/site', { site: { domain } });
  let st = (await call('GET', '/api/connect')).body;
  assert.equal(st.ga4.status, 'off');
  assert.equal(st.ga4.configured, false);
  let r = await call('POST', '/api/connect/ga4/test', {});
  assert.equal(r.status, 400);
  assert.match(r.body.error, /先在上面 Google 搜索那一步上传服务账号的 JSON/);

  assert.equal((await call('POST', '/api/connect/gsc', { json: SA })).status, 200);
  st = (await call('GET', '/api/connect')).body;
  assert.equal(st.ga4.configured, true);
  assert.equal(st.ga4.client_email, EMAIL);
  assert.equal(st.ga4.project_id, 'sample-proj');
  assert.equal(st.ga4.status, 'off', '没试过不算接上');

  r = await call('POST', '/api/connect/ga4/test', {});
  assert.equal(r.status, 200);
  const res = r.body.result;
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.client_email, EMAIL);
  const alpha = res.properties.find((p) => p.property === '501');
  assert.equal(alpha.site, 'alpha.com');
  assert.equal(alpha.registered, true);
  assert.equal(alpha.users, 12);
  const side = res.properties.find((p) => p.property === '502');
  assert.equal(side.registered, false);
  assert.match(side.error, /查看者|权限/);
  assert.deepEqual(res.missing, ['beta.io']);
  assert.equal(r.body.status.ga4.status, 'on');
});
