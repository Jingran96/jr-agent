// 接数据（src/connect.mjs、connectors/）：站点档案的增改删、三个自带的取数程序、密钥会被遮住。
// 全在临时目录里：假的 Google / Search Console / Bing / Plausible 都是本机起的小服务器（地址用环境变量换），
// 不读 ~/.config，不连外网。
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-connect-')));
const DATA = path.join(tmp, 'data');
process.env.JOT_DATA = DATA;
process.env.JOT_AICODING = path.join(tmp, 'code');
process.env.JOT_KNOWN_SECRETS = 'off';
for (const k of ['JOT_SITES', 'JOT_GSC_DB', 'JOT_BING_DB', 'JOT_TRAFFIC_STATS', 'JOT_PLAUSIBLE_CONFIG', 'JOT_GSC_KEY', 'JOT_BING_KEY', 'JOT_DEMO', 'JOT_CONNECT_SYNC']) delete process.env[k];
fs.mkdirSync(DATA, { recursive: true });

// 测试里的密钥都拼出来，免得整串出现在仓库里
const j = (...p) => p.join('');
const PLAUSIBLE_KEY = j('pk', 'Tq7Lw2Xr9Vb4Nm8Kd3Hs6Gf1Jz5Yc0Ue');
const BING_KEY = j('b1C2d3E4f5', 'G6h7I8j9K0l1M2n3');
const { privateKey: PEM, publicKey: PUB } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const EMAIL = 'reader@demo-proj.iam.gserviceaccount.com';
const SA = {
  type: 'service_account',
  project_id: 'demo-proj',
  private_key_id: j('0f1e2d3c4b5a', '69788796a5b4c3d2e1f0'),
  private_key: PEM,
  client_email: EMAIL,
  client_id: '100000000000000000001',
  // 密钥里写的换 token 地址不认，只发给 Google（测试里是 JOT_GOOGLE_TOKEN_URL）
  token_uri: 'https://token.invalid/token',
};
const PEM_BODY = PEM.split('\n')[5]; // 私钥中间的一行，拿来查有没有漏出去

const day = (n = 0) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const RECENT = new Set(Array.from({ length: 10 }, (_, i) => day(-i)));
const lastFriday = () => {
  const d = new Date(`${day()}T00:00:00Z`);
  while (d.getUTCDay() !== 5) d.setUTCDate(d.getUTCDate() - 1);
  return d;
};

// ---------- 假服务器：Google 换 token、Search Console、Bing、Plausible ----------
const calls = { token: 0, gsc: 0, bing: [], plausible: [] };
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
    if (p === '/google/token') {
      calls.token++;
      const form = new URLSearchParams(body);
      const [h, c, sig] = String(form.get('assertion')).split('.');
      const ok = form.get('grant_type') === 'urn:ietf:params:oauth:grant-type:jwt-bearer'
        && createVerify('RSA-SHA256').update(`${h}.${c}`).verify(PUB, sig, 'base64url');
      const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
      const head = JSON.parse(Buffer.from(h, 'base64url').toString());
      if (!ok || head.alg !== 'RS256' || claims.iss !== EMAIL || claims.aud !== `${base}/google/token`
        || claims.scope !== 'https://www.googleapis.com/auth/webmasters.readonly' || claims.exp - claims.iat !== 3600) {
        return json(res, 400, { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' });
      }
      return json(res, 200, { access_token: 'fake-token', expires_in: 3600, token_type: 'Bearer' });
    }
    if (p.startsWith('/gsc/')) {
      calls.gsc++;
      if (req.headers.authorization !== 'Bearer fake-token') return json(res, 401, { error: { message: 'no token' } });
      if (p === '/gsc/sites') {
        return json(res, 200, { siteEntry: [
          { siteUrl: 'sc-domain:a.com', permissionLevel: 'siteRestrictedUser' },
          { siteUrl: 'http://a.com/', permissionLevel: 'siteOwner' },
          { siteUrl: 'https://www.b.com/', permissionLevel: 'siteUnverifiedUser' },
          { siteUrl: 'sc-domain:other.org', permissionLevel: 'siteFullUser' },
        ] });
      }
      const m = /^\/gsc\/sites\/([^/]+)\/searchAnalytics\/query$/.exec(p);
      if (!m || decodeURIComponent(m[1]) !== 'sc-domain:a.com') return json(res, 403, { error: { message: 'User does not have sufficient permission' } });
      const q = JSON.parse(body);
      const dims = q.dimensions;
      const metrics = { clicks: 5, impressions: 100, ctr: 0.05, position: 3.5 };
      if (dims[0] === 'hour') {
        const rows = [{ keys: [`${day(-1)}T06:00:00-08:00`], ...metrics }];
        if (dims[1]) rows[0].keys.push(dims[1] === 'query' ? 'ai tool' : dims[1] === 'page' ? 'https://a.com/' : dims[1] === 'country' ? 'usa' : 'DESKTOP');
        return json(res, 200, { rows, metadata: { firstIncompleteHour: `${day()}T01:00:00-08:00` } });
      }
      const rows = [];
      for (let d = q.startDate; d <= q.endDate; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10)) {
        if (!RECENT.has(d)) continue;
        const extra = dims.slice(1).map((x) => (x === 'query' ? 'ai tool' : x === 'page' ? 'https://a.com/' : x === 'country' ? 'usa' : 'DESKTOP'));
        rows.push({ keys: [d, ...extra], ...metrics });
      }
      return json(res, 200, { rows, metadata: { firstIncompleteDate: day() } });
    }
    if (p.startsWith('/bing/')) {
      const method = p.slice('/bing/'.length);
      calls.bing.push(method);
      if (url.searchParams.get('apikey') !== BING_KEY) return json(res, 400, { ErrorCode: 3, Message: `InvalidApiKey ${url.searchParams.get('apikey')}` });
      if (method === 'GetUserSites') return json(res, 200, { d: [{ Url: 'https://a.com/', IsVerified: true }, { Url: 'https://www.b.com/', IsVerified: false }, { Url: 'https://other.org/', IsVerified: true }] });
      const fri = lastFriday().getTime();
      if (method === 'GetRankAndTrafficStats') return json(res, 200, { d: [...RECENT].map((d) => ({ Date: `/Date(${Date.parse(`${d}T00:00:00Z`)})/`, Clicks: 3, Impressions: 40 })) });
      if (method === 'GetQueryStats') return json(res, 200, { d: [{ Date: `/Date(${fri})/`, Query: 'ai tool', Clicks: 2, Impressions: 30, AvgImpressionPosition: 4.5, AvgClickPosition: 3 }] });
      if (method === 'GetPageStats') return json(res, 200, { d: [{ Date: `/Date(${fri})/`, Query: 'https://a.com/', Clicks: 2, Impressions: 30, AvgImpressionPosition: 4.5, AvgClickPosition: 3 }] });
      return json(res, 404, {});
    }
    if (p.startsWith('/api/v1/stats/')) {
      calls.plausible.push(`${p} ${url.searchParams.get('site_id')}`);
      if (req.headers.authorization !== `Bearer ${PLAUSIBLE_KEY}`) return json(res, 401, { error: 'Invalid API key or site ID. Please make sure you are using a valid API key with access to the site you have requested.' });
      if (url.searchParams.get('site_id') !== 'a.com') return json(res, 401, { error: 'Invalid API key or site ID. Please make sure you are using a valid API key with access to the site you have requested.' });
      if (p.endsWith('/timeseries')) {
        const [from, to] = url.searchParams.get('date').split(',');
        const results = [];
        for (let d = from; d <= to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10)) results.push({ date: d, visitors: 7, visits: 9, pageviews: 20, bounce_rate: 50, visit_duration: 60 });
        return json(res, 200, { results });
      }
      return json(res, 200, { results: [] });
    }
    json(res, 404, {});
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${fake.address().port}`;
process.env.JOT_GOOGLE_TOKEN_URL = `${base}/google/token`;
process.env.JOT_GSC_API = `${base}/gsc`;
process.env.JOT_BING_API = `${base}/bing`;
test.after(() => fake.close());

const reg = await import('../src/registry.mjs');
const files = await import('../src/connect-files.mjs');
const connect = await import('../src/connect.mjs');
const gscArchive = await import('../connectors/gsc-archive.mjs');
const bingArchive = await import('../connectors/bing-archive.mjs');
const { gscOverview, gscSite } = await import('../src/gsc.mjs');
const { bingOverview } = await import('../src/bing.mjs');
const { listTrafficSites, trafficStats } = await import('../src/traffic.mjs');
const { loadKnownSecrets, useKnownSecrets } = await import('../src/secrets.mjs');
const { redact } = await import('../src/redact.mjs');

test('测试里不读本机原来的档案和归档：自己的还没有就是没有', () => {
  assert.equal(files.sitesSource().file, null);
  assert.equal(files.gscSource().file, null);
  assert.equal(files.bingSource().file, null);
  assert.deepEqual(files.plausibleSource(), { file: null, from: 'own' });
  assert.equal(reg.registryInfo().file, path.join(DATA, 'sites.json'));
  assert.equal(reg.registryInfo().writable, true);
});

test('站点档案：加、改、删；没认得的字段原样留着；域名不对的不收', () => {
  const file = path.join(DATA, 'sites.json');
  fs.writeFileSync(file, JSON.stringify({ note: '手写的说明', sites: [{ domain: 'b.com', status: 'live', aliases: ['old-b.com'], stats: 'b-site', template: 'shipany-two', custom: { x: 1 } }] }));
  const r = reg.saveSite({ domain: 'https://www.A.com/pricing?x=1', project: 'alpha', template: 'mksaas', timezone: 'Asia/Shanghai', dir: '~/no-such-folder-for-test' });
  assert.equal(r.site.domain, 'a.com');
  assert.equal(r.site.timezone, 'Asia/Shanghai');
  assert.equal(r.site.dir, path.join(os.homedir(), 'no-such-folder-for-test'));
  assert.equal(r.warnings.length, 1, '代码文件夹不存在要提醒');

  // 改 b.com：只动页面上的几项，别的字段留着；模板选的还是 shipany，原来的细分写法不动
  reg.saveSite({ domain: 'b.com', project: 'beta', template: 'shipany', timezone: '' }, { orig: 'b.com' });
  let raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(raw.note, '手写的说明');
  const b = raw.sites.find((s) => s.domain === 'b.com');
  assert.deepEqual(b.aliases, ['old-b.com']);
  assert.equal(b.stats, 'b-site');
  assert.deepEqual(b.custom, { x: 1 });
  assert.equal(b.template, 'shipany-two');
  assert.equal(b.project, 'beta');
  reg.saveSite({ domain: 'b.com', project: 'beta', template: 'other' }, { orig: 'b.com' });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).sites.find((s) => s.domain === 'b.com').template, 'other');

  // 改域名
  reg.saveSite({ domain: 'c.com', project: 'beta' }, { orig: 'b.com' });
  raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(raw.sites.map((s) => s.domain), ['c.com', 'a.com']);
  assert.equal(raw.sites[0].stats, 'b-site', '改域名也留着别的字段');

  for (const bad of ['', 'not a domain', '../x', 'localhost', 'a..com', `${'x'.repeat(100)}.com`]) {
    assert.throws(() => reg.saveSite({ domain: bad }), (e) => e.status === 400 && /域名不对/.test(e.message), bad);
  }
  assert.throws(() => reg.saveSite({ domain: 'd.com', dir: 'relative/path' }), /完整路径/);
  assert.throws(() => reg.saveSite({ domain: 'd.com', template: 'wordpress' }), /模板只能选/);
  assert.throws(() => reg.saveSite({ domain: 'd.com', timezone: 'Mars/Base' }), /时区不对/);
  assert.throws(() => reg.saveSite({ domain: 'a.com' }), (e) => e.status === 409);
  assert.throws(() => reg.saveSite({ domain: 'd.com' }, { orig: 'gone.com' }), (e) => e.status === 404);

  reg.removeSite('c.com');
  assert.deepEqual(reg.registrySites().map((s) => s.domain), ['a.com']);
  assert.throws(() => reg.removeSite('c.com'), (e) => e.status === 404);

  // 环境变量指定的档案只读
  process.env.JOT_SITES = path.join(tmp, 'env-sites.json');
  try {
    assert.equal(reg.registryInfo().writable, false);
    assert.throws(() => reg.saveSite({ domain: 'e.com' }), (e) => e.status === 409);
    assert.equal(reg.fillSiteFields({ 'a.com': { gsc: 'x' } }), 0);
  } finally {
    delete process.env.JOT_SITES;
  }
  reg.saveSite({ domain: 'b.com', project: 'beta' });
  reg.saveSite({ domain: 'paused.com' });
  raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.sites.find((s) => s.domain === 'paused.com').status = 'paused';
  fs.writeFileSync(file, JSON.stringify(raw));
  assert.deepEqual(reg.registrySites().map((s) => `${s.domain}:${s.status}`), ['a.com:live', 'b.com:live', 'paused.com:paused']);
});

test('存密钥：0600，存了不再给出来；格式不对的不收', async () => {
  assert.throws(() => connect.saveConnect('plausible', { host: 'http://plausible.example.com', api_key: PLAUSIBLE_KEY }), /https/);
  assert.throws(() => connect.saveConnect('plausible', { api_key: 'short' }), /不像/);
  assert.throws(() => connect.saveConnect('plausible', {}), /先填密钥/);
  connect.saveConnect('plausible', { host: base, api_key: PLAUSIBLE_KEY });
  assert.throws(() => connect.saveConnect('gsc', { json: '{"type":"authorized_user"}' }), /服务账号/);
  assert.throws(() => connect.saveConnect('gsc', { json: JSON.stringify({ ...SA, private_key: 'nope' }) }), /private_key/);
  connect.saveConnect('gsc', { json: JSON.stringify(SA, null, 2) });
  assert.throws(() => connect.saveConnect('bing', { api_key: 'has space in it 12345' }), /Bing/);
  connect.saveConnect('bing', { api_key: ` ${BING_KEY} ` });
  for (const k of ['plausible', 'gsc', 'bing']) assert.equal(fs.statSync(files.KEYS[k]).mode & 0o777, 0o600, k);
  assert.equal(fs.statSync(files.CONNECT_DIR).mode & 0o777, 0o700);
  assert.equal(fs.readFileSync(files.KEYS.bing, 'utf8'), `${BING_KEY}\n`);

  // 只改地址、密钥空着：留原来的密钥
  connect.saveConnect('plausible', { host: `${base}/`, api_key: '' });
  assert.equal(JSON.parse(fs.readFileSync(files.KEYS.plausible, 'utf8')).api_key, PLAUSIBLE_KEY);

  const st = await connect.connectStatus();
  const text = JSON.stringify(st);
  for (const s of [PLAUSIBLE_KEY, BING_KEY, PEM_BODY, 'PRIVATE KEY', SA.private_key_id]) assert.ok(!text.includes(s), `状态里漏了 ${s.slice(0, 6)}…`);
  assert.equal(st.plausible.key_tail, PLAUSIBLE_KEY.slice(-4));
  assert.equal(st.plausible.host, base);
  assert.equal(st.bing.key_tail, BING_KEY.slice(-4));
  assert.equal(st.gsc.client_email, EMAIL);
  assert.equal(st.gsc.project_id, 'demo-proj');
  assert.equal(st.gsc.status, 'on');
  assert.equal(st.sites.writable, true);
  assert.equal(st.node.sqlite, true);
  assert.equal(st.gsc.sync.auto, false, '测试里不自动同步');
  assert.equal(files.plausibleSource().file, files.CONNECTORS.plausible, '填了密钥就用自带的取数程序');
});

test('密钥会被遮住：Plausible 的 api_key、Bing 的 key、GSC 的私钥收进已知密钥，地址和邮箱不收', () => {
  const got = loadKnownSecrets({ home: path.join(tmp, 'empty-home'), aicoding: path.join(tmp, 'code'), data: DATA });
  for (const v of [PLAUSIBLE_KEY, BING_KEY, PEM.trim()]) assert.ok(got.has(v), `漏收 ${v.slice(0, 6)}…`);
  assert.ok(got.has(PEM.trim().replace(/\n/g, '\\n')), 'JSON 里转义过的私钥也收');
  for (const v of [base, `${base}/`, EMAIL, 'demo-proj', 'service_account']) assert.ok(!got.has(v), `误收 ${v}`);
  useKnownSecrets(got);
  try {
    const out = redact(`key=${PLAUSIBLE_KEY} bing ${BING_KEY} pem ${PEM_BODY} mail ${EMAIL}`).text;
    assert.ok(!out.includes(PLAUSIBLE_KEY) && !out.includes(BING_KEY), out);
    assert.ok(out.includes(EMAIL), '邮箱不遮，要拿去 Search Console 加用户');
  } finally {
    useKnownSecrets([]);
  }
});

test('Plausible：自带的取数程序按 src/traffic.mjs 认的格式给数，带密钥只发给配置的地址', async () => {
  const list = await listTrafficSites({ fresh: true });
  assert.deepEqual(list.map((s) => s.domain), ['a.com', 'b.com'], '档案里在运营的站，暂停的不算');
  assert.equal(list[0].timezone, 'Asia/Shanghai', '档案里写的时区');
  const out = await trafficStats({ site: 'a.com', metric: 'overview', days: 3, fresh: true });
  assert.equal(out.rows.length, 3);
  assert.deepEqual(Object.keys(out.rows[0]), ['day', 'visitors', 'visits', 'pageviews', 'bounce_rate', 'visit_duration']);
  assert.equal(out.rows[0].visitors, 7);
  assert.equal(out.rows[0].bounce_rate, 0.5);
  assert.equal(out.timezone, 'Asia/Shanghai');
  // Plausible 里没有的站：报错说清楚，不带密钥
  await assert.rejects(trafficStats({ site: 'b.com', fresh: true }), (e) => /Plausible 里没有这个站/.test(e.message) && !e.message.includes(PLAUSIBLE_KEY));

  const r = await connect.testConnect('plausible');
  assert.equal(r.ok, true);
  const a = r.sites.find((s) => s.domain === 'a.com');
  assert.equal(a.visitors, 7);
  assert.equal(a.date, new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(Date.now() - 86400_000)));
  assert.match(r.sites.find((s) => s.domain === 'b.com').error, /Plausible 里没有这个站/);
  assert.ok(!JSON.stringify(r).includes(PLAUSIBLE_KEY));
});

test('Plausible 的取数程序：命令行和原来的一样（--list、--site --json），配置用 JOT_PLAUSIBLE_CONFIG 换', async () => {
  const cfg = path.join(tmp, 'other-plausible.json');
  fs.writeFileSync(cfg, JSON.stringify({ host: base, api_key: PLAUSIBLE_KEY, sites: ['a.com', { domain: 'x.org', timezone: 'UTC' }] }), { mode: 0o600 });
  const run = (args) => new Promise((resolve) => execFile(process.execPath, [path.join(ROOT, 'connectors', 'plausible-stats.mjs'), ...args], { env: { ...process.env, JOT_PLAUSIBLE_CONFIG: cfg } }, (err, stdout, stderr) => resolve({ code: err?.code || 0, stdout, stderr })));
  const l = await run(['--list']);
  assert.equal(l.code, 0);
  assert.equal(l.stdout.trim().split('\n')[1], 'x.org\tUTC', '配置里写了 sites 就只用这些');
  const o = await run(['--site', 'A.com', '--days', '2', '--json']);
  assert.equal(JSON.parse(o.stdout).rows.length, 2);
  const bad = await run(['--site', 'nope.com', '--json']);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /没有 "nope.com"/);
});

test('GSC：服务账号换 token（RS256），列出能读的资源、和档案对上；只认 Google 的换 token 地址', async () => {
  const key = gscArchive.readKey();
  const r = await gscArchive.check({ key });
  assert.equal(r.client_email, EMAIL);
  assert.deepEqual(r.sites, [
    { domain: 'a.com', siteUrl: 'sc-domain:a.com', permissionLevel: 'siteRestrictedUser', state: 'ok' },
    { domain: 'b.com', siteUrl: 'https://www.b.com/', permissionLevel: 'siteUnverifiedUser', state: 'unverified' },
  ]);
  assert.deepEqual(r.properties.filter((p) => !p.registered).map((p) => p.siteUrl), ['sc-domain:other.org']);
  assert.ok(calls.token >= 1, '换 token 发到了 JOT_GOOGLE_TOKEN_URL，不是密钥里写的 token_uri');

  // 试一下：顺手把 gsc、gscAccess 写进自己的档案
  const t = await connect.testConnect('gsc');
  assert.equal(t.ok, true);
  assert.equal(t.client_email, EMAIL);
  assert.equal(t.filled, 2);
  assert.equal(reg.registrySite('a.com').gsc, 'sc-domain:a.com');
  assert.equal(reg.registrySite('a.com').gscAccess, 'siteRestrictedUser');
  assert.ok(!JSON.stringify(t).includes(PEM_BODY));
  const raw = JSON.parse(fs.readFileSync(path.join(DATA, 'sites.json'), 'utf8'));
  assert.equal(raw.sites.find((s) => s.domain === 'paused.com').gsc, undefined);

  // 坏的签名：Google 不认，说清怎么办
  const other = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  await assert.rejects(gscArchive.check({ key: { ...key, private_key: other.privateKey } }), /密钥被拒了/);
});

test('GSC 归档：拉进 SQLite，src/gsc.mjs 读得出来；同一时间只跑一个', async () => {
  const db = files.OWN.gsc;
  const logs = [];
  const r = await gscArchive.run({ key: gscArchive.readKey(), db, log: (s) => logs.push(s) });
  assert.equal(r.sites, 1);
  assert.equal(r.daily, 1);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.missing, ['b.com'], 'b.com 在 GSC 里没验证，读不到');
  assert.ok(r.rows > 0);
  assert.equal(fs.statSync(db).mode & 0o777, 0o600);
  assert.ok(!fs.existsSync(`${db}.lock`), '跑完锁要放掉');

  assert.equal(files.gscSource().file, db, '有了自己的归档就读它');
  const ov = await gscOverview({ range: '7d' });
  assert.equal(ov.available, true);
  assert.deepEqual(ov.sites.map((s) => s.site), ['a.com']);
  assert.ok(ov.sites[0].now.clicks > 0);
  assert.equal(ov.sites[0].top.query, 'ai tool');
  assert.deepEqual(ov.missing.map((m) => m.site), ['b.com']);
  const site = await gscSite({ site: 'a.com', range: '28d' });
  assert.equal(site.incomplete_from, day());
  const hour = await gscSite({ site: 'a.com', range: '24h' });
  assert.equal(hour.unit, 'hour');

  // 再跑一次：按天的 6 小时内不重拉，按小时的照拉
  const before = calls.gsc;
  const again = await gscArchive.run({ key: gscArchive.readKey(), db });
  assert.equal(again.daily, 0);
  assert.ok(calls.gsc - before < 10);

  // 有人拿着锁（活着的进程）：这次跳过
  fs.writeFileSync(`${db}.lock`, String(process.ppid));
  try {
    assert.equal((await gscArchive.run({ key: gscArchive.readKey(), db })).skipped, true);
  } finally {
    fs.rmSync(`${db}.lock`, { force: true });
  }
});

test('Bing：列出验证过的站、和档案对上；归档拉进 SQLite，src/bing.mjs 读得出来；报错里没有密钥', async () => {
  const r = await bingArchive.check({ key: bingArchive.readKey() });
  assert.deepEqual(r.sites, [
    { domain: 'a.com', url: 'https://a.com/', state: 'ok' },
    { domain: 'b.com', url: 'https://www.b.com/', state: 'unverified' },
  ]);
  assert.deepEqual(r.bing.filter((s) => !s.registered).map((s) => s.url), ['https://other.org/']);
  const t = await connect.testConnect('bing');
  assert.equal(t.ok, true);

  const db = files.OWN.bing;
  const run = await bingArchive.run({ key: bingArchive.readKey(), db });
  assert.equal(run.sites, 1);
  assert.deepEqual(run.missing, ['b.com']);
  assert.equal(run.rows, 12);
  const ov = await bingOverview({ range: '7d' });
  assert.equal(ov.available, true);
  assert.deepEqual(ov.sites.map((s) => s.site), ['a.com']);
  assert.ok(ov.sites[0].now.clicks > 0);

  const wrong = j('Zz9Yy8Xx7Ww6', 'Vv5Uu4Tt3Ss2');
  await assert.rejects(bingArchive.check({ key: wrong }), (e) => /Bing 不认这个 API Key/.test(e.message) && !e.message.includes(wrong));
});

test('同步：单独一个进程跑取数程序，记下结果；没填密钥、示例里不同步', async () => {
  assert.equal(connect.syncEnabled(), false, '测试里默认不开后台同步');
  assert.equal(connect.startConnectSync(), false);
  const r = await connect.startSync('bing');
  assert.equal(r.started, true);
  assert.equal((await connect.startSync('bing')).running, true, '在跑就不再开一个');
  for (let i = 0; i < 100 && connect.syncRunning('bing'); i++) await new Promise((res) => setTimeout(res, 50));
  const st = await connect.connectStatus();
  assert.equal(st.bing.sync.ok, true, JSON.stringify(st.bing.sync));
  assert.equal(st.bing.sync.sites, 1);
  assert.deepEqual(st.bing.sync.missing, ['b.com']);
  assert.equal(st.bing.archive.available, true);
  await assert.rejects(connect.startSync('plausible'), (e) => e.status === 404);

  connect.forgetConnect('bing');
  assert.ok(!fs.existsSync(files.KEYS.bing));
  assert.equal((await connect.connectStatus()).bing.status, 'off');
  await assert.rejects(connect.startSync('bing'), (e) => e.status === 409 && /API Key/.test(e.message));
  await assert.rejects(connect.testConnect('bing'), /先把上面的填好/);
});
