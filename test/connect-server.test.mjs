// 接数据的接口（/api/connect…）：存、试、同步、删；响应里从不带密钥；示例里不能存。
// 在临时目录、随机空端口里开服务，假的 Google / Search Console / Bing / Plausible 是本机的小服务器，不连外网。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-connect-srv-')));
const j = (...p) => p.join('');
const PLAUSIBLE_KEY = j('srvPk', 'R4t5Y6u7I8o9P0a1S2d3F4g5');
const BING_KEY = j('Q1w2E3r4T5', 'y6U7i8O9p0A1s2D3');
const { privateKey: PEM } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const EMAIL = 'viewer@sample-proj.iam.gserviceaccount.com';
const SA = JSON.stringify({ type: 'service_account', project_id: 'sample-proj', private_key_id: j('aa11bb22cc33', 'dd44ee55ff66aa77bb88'), private_key: PEM, client_email: EMAIL });
const PEM_BODY = PEM.split('\n')[4];
const SECRETS = [PLAUSIBLE_KEY, BING_KEY, PEM_BODY, 'PRIVATE KEY'];
const day = (n = 0) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p === '/google/token') return json(res, 200, { access_token: 'tok', expires_in: 3600 });
    if (p === '/gsc/sites') return json(res, 200, { siteEntry: [{ siteUrl: 'sc-domain:alpha.com', permissionLevel: 'siteFullUser' }] });
    if (p.startsWith('/gsc/sites/')) {
      const q = JSON.parse(body);
      if (q.dimensions[0] === 'hour') return json(res, 200, { rows: [], metadata: {} });
      const rows = q.startDate <= day(-2) && q.endDate >= day(-2) ? [{ keys: [day(-2), ...q.dimensions.slice(1).map(() => 'k')], clicks: 4, impressions: 80, ctr: 0.05, position: 2 }] : [];
      return json(res, 200, { rows, metadata: { firstIncompleteDate: day() } });
    }
    if (p.startsWith('/bing/')) {
      if (url.searchParams.get('apikey') !== BING_KEY) return json(res, 400, { Message: 'InvalidApiKey' });
      if (p.endsWith('/GetUserSites')) return json(res, 200, { d: [{ Url: 'https://alpha.com/', IsVerified: true }] });
      if (p.endsWith('/GetRankAndTrafficStats')) return json(res, 200, { d: [{ Date: `/Date(${Date.parse(`${day(-2)}T00:00:00Z`)})/`, Clicks: 2, Impressions: 30 }] });
      return json(res, 200, { d: [] });
    }
    if (p === '/api/v1/stats/timeseries') {
      if (req.headers.authorization !== `Bearer ${PLAUSIBLE_KEY}`) return json(res, 401, { error: 'Invalid API key' });
      const [from, to] = url.searchParams.get('date').split(',');
      return json(res, 200, { results: [{ date: from, visitors: 11 }, { date: to, visitors: 3 }] });
    }
    json(res, 404, {});
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const fakeBase = `http://127.0.0.1:${fake.address().port}`;
test.after(() => fake.close());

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
      JOT_CLAUDE_DIR: path.join(tmp, 'claude'), JOT_CODEX_HOME: path.join(tmp, 'no-codex'), JOT_KNOWN_SECRETS: 'off',
      JOT_GOOGLE_TOKEN_URL: `${fakeBase}/google/token`, JOT_GSC_API: `${fakeBase}/gsc`, JOT_BING_API: `${fakeBase}/bing`,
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
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: method === 'GET' ? headers : { 'content-type': 'application/json', ...headers },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    const text = await res.text();
    for (const s of SECRETS) assert.ok(!text.includes(s), `${method} ${url} 的响应里漏了 ${s.slice(0, 6)}…`);
    return { status: res.status, body: JSON.parse(text) };
  };
  return { base, data, call };
}

test('接口：加站、存密钥、试一下、同步、删；响应里从不带密钥', async (t) => {
  const { data, call } = await startServer(t);
  let st = (await call('GET', '/api/connect')).body;
  assert.equal(st.demo, false);
  assert.equal(st.sites.status, 'off');
  assert.equal(st.sites.writable, true);
  for (const s of ['plausible', 'gsc', 'bing']) assert.equal(st[s].status, 'off', s);
  assert.equal(st.gsc.sync.auto, false, '测试里不自动同步');

  // 站点
  assert.equal((await call('POST', '/api/connect/site', { site: { domain: 'not a domain' } })).status, 400);
  let r = await call('POST', '/api/connect/site', { site: { domain: 'https://www.Alpha.com/', project: 'alpha', template: 'shipany', timezone: 'UTC' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.site.domain, 'alpha.com');
  assert.deepEqual(r.body.status.sites.sites.map((s) => s.domain), ['alpha.com']);
  r = await call('POST', '/api/connect/site', { site: { domain: 'beta.com' } });
  r = await call('POST', '/api/connect/site', { orig: 'beta.com', site: { domain: 'gamma.com', project: 'g' } });
  assert.deepEqual(r.body.status.sites.sites.map((s) => s.domain), ['alpha.com', 'gamma.com']);
  r = await call('DELETE', '/api/connect/site?domain=gamma.com');
  assert.deepEqual(r.body.status.sites.sites.map((s) => s.domain), ['alpha.com']);
  assert.equal((await call('DELETE', '/api/connect/site?domain=gamma.com')).status, 404);

  // 别的网页来的请求不收
  assert.equal((await call('POST', '/api/connect/bing', { api_key: BING_KEY }, { origin: 'https://evil.example' })).status, 403);

  // Plausible
  assert.equal((await call('POST', '/api/connect/plausible/test')).status, 400, '没填就试，要先填');
  r = await call('POST', '/api/connect/plausible', { host: fakeBase, api_key: PLAUSIBLE_KEY });
  assert.equal(r.status, 200);
  assert.equal(r.body.status.plausible.status, 'on');
  assert.equal(r.body.status.plausible.key_tail, PLAUSIBLE_KEY.slice(-4));
  r = await call('POST', '/api/connect/plausible/test');
  assert.equal(r.status, 200);
  assert.equal(r.body.result.ok, true);
  assert.deepEqual(r.body.result.sites.map((s) => [s.domain, s.visitors]), [['alpha.com', 11]]);
  assert.equal(r.body.status.plausible.test.ok, true);
  const traffic = await call('GET', '/api/traffic?days=7');
  assert.equal(traffic.status, 200);
  assert.deepEqual(traffic.body.sites.map((s) => s.site), ['alpha.com'], '流量页用的就是这里存的密钥');

  // GSC：上传 JSON，只看得到邮箱
  assert.equal((await call('POST', '/api/connect/gsc', { json: '{"type":"nope"}' })).status, 400);
  r = await call('POST', '/api/connect/gsc', { json: SA });
  assert.equal(r.status, 200);
  assert.equal(r.body.status.gsc.client_email, EMAIL);
  r = await call('POST', '/api/connect/gsc/test');
  assert.equal(r.body.result.ok, true);
  assert.deepEqual(r.body.result.sites.map((s) => [s.domain, s.state]), [['alpha.com', 'ok']]);
  assert.equal(r.body.status.sites.sites[0].gsc, 'sc-domain:alpha.com', '对上的资源写进档案');
  r = await call('POST', '/api/connect/gsc/sync');
  assert.equal(r.body.started, true);
  for (let i = 0; i < 100; i++) {
    st = (await call('GET', '/api/connect')).body;
    if (st.gsc.sync.finishedAt) break;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(st.gsc.sync.ok, true, JSON.stringify(st.gsc.sync));
  assert.equal(st.gsc.sync.first, true);
  assert.equal(st.gsc.archive.available, true);
  const gsc = await call('GET', '/api/gsc/overview?range=7d');
  assert.deepEqual(gsc.body.sites.map((s) => s.site), ['alpha.com']);

  // Bing
  r = await call('POST', '/api/connect/bing', { api_key: BING_KEY });
  assert.equal(r.body.status.bing.key_tail, BING_KEY.slice(-4));
  r = await call('POST', '/api/connect/bing/test');
  assert.equal(r.body.result.ok, true);
  r = await call('POST', '/api/connect/bing/sync');
  assert.equal(r.body.started, true);
  for (let i = 0; i < 100; i++) {
    st = (await call('GET', '/api/connect')).body;
    if (st.bing.sync.finishedAt) break;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(st.bing.sync.ok, true, JSON.stringify(st.bing.sync));
  const bing = await call('GET', '/api/bing/overview?range=7d');
  assert.deepEqual(bing.body.sites.map((s) => s.site), ['alpha.com']);
  assert.equal((await call('POST', '/api/connect/plausible/sync')).status, 404);

  // 存的文件只有自己能读；状态文件里没有密钥
  for (const f of ['plausible.json', 'gsc-service-account.json', 'bing-api-key']) assert.equal(fs.statSync(path.join(data, 'connect', f)).mode & 0o777, 0o600, f);
  const state = fs.readFileSync(path.join(data, 'state', 'connect.json'), 'utf8');
  for (const s of SECRETS) assert.ok(!state.includes(s));

  // 删掉
  r = await call('DELETE', '/api/connect/bing');
  assert.equal(r.body.status.bing.status, 'off');
  assert.ok(!fs.existsSync(path.join(data, 'connect', 'bing-api-key')));
  assert.equal(r.body.status.bing.archive.available, true, '归档留着');
});

test('示例里：数据是编的，不能存密钥、不能改站点、不同步', async (t) => {
  const sites = path.join(tmp, 'demo-sites.json');
  fs.writeFileSync(sites, JSON.stringify({ sites: [{ domain: 'photofix.example' }] }));
  const { call } = await startServer(t, { JOT_DEMO: '1', JOT_SITES: sites });
  const st = (await call('GET', '/api/connect')).body;
  assert.equal(st.demo, true);
  assert.equal(st.sites.writable, false);
  assert.equal((await call('POST', '/api/connect/plausible', { api_key: PLAUSIBLE_KEY })).status, 409);
  assert.equal((await call('POST', '/api/connect/bing', { api_key: BING_KEY })).status, 409);
  assert.equal((await call('POST', '/api/connect/site', { site: { domain: 'new.example' } })).status, 409);
  assert.equal((await call('DELETE', '/api/connect/site?domain=photofix.example')).status, 409);
  assert.equal((await call('POST', '/api/connect/gsc/sync')).status, 409);
});
