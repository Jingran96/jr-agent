// connectors/ga4-stats.mjs：list、run 的输出和原来的脚本一样；令牌只发到指定的地址；报错说清怎么办。
// Google 是本机的假服务器，不连外网。
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = path.join(ROOT, 'connectors', 'ga4-stats.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-ga4-stats-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const j = (...p) => p.join('');
const { privateKey: PEM } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const KEY = path.join(tmp, 'sa.json');
fs.writeFileSync(KEY, JSON.stringify({ type: 'service_account', project_id: 'demo-proj', private_key_id: j('k1', '2345'), private_key: PEM, client_email: 'reader@demo-proj.iam.gserviceaccount.com', token_uri: 'https://evil.example/token' }), { mode: 0o600 });

const seen = [];
let adminDisabled = false;
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const p = new URL(req.url, 'http://x').pathname;
    seen.push({ path: p, auth: req.headers.authorization || '', body });
    if (p === '/token') {
      const claims = JSON.parse(Buffer.from(new URLSearchParams(body).get('assertion').split('.')[1], 'base64url'));
      if (claims.scope !== 'https://www.googleapis.com/auth/analytics.readonly') return json(res, 400, { error: 'invalid_scope' });
      return json(res, 200, { access_token: 'ga-tok', expires_in: 3600 });
    }
    if (req.headers.authorization !== 'Bearer ga-tok') return json(res, 401, { error: { message: 'no' } });
    if (p === '/admin/accountSummaries') {
      if (adminDisabled) return json(res, 403, { error: { code: 403, message: 'Google Analytics Admin API has not been used in project 123 before or it is disabled.', status: 'PERMISSION_DENIED' } });
      return json(res, 200, { accountSummaries: [{ account: 'accounts/11', displayName: 'Main', propertySummaries: [{ property: 'properties/501', displayName: 'Alpha' }, { property: 'properties/502', displayName: 'Beta' }] }] });
    }
    if (p === '/admin/properties/501') return json(res, 200, { timeZone: 'Asia/Shanghai', currencyCode: 'USD' });
    if (p === '/admin/properties/501/dataStreams') return json(res, 200, { dataStreams: [{ webStreamData: { defaultUri: 'https://www.alpha.com' } }] });
    if (p.startsWith('/admin/properties/502')) return json(res, 404, {});
    if (p === '/data/properties/501:runReport') return json(res, 200, { rows: [{ metricValues: [{ value: '12' }] }] });
    if (p === '/data/properties/502:runReport') return json(res, 403, { error: { message: 'User does not have sufficient permissions for this property.' } });
    json(res, 404, {});
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
test.after(() => fake.close());
const base = `http://127.0.0.1:${fake.address().port}`;
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('JOT_'))),
  JOT_DATA: path.join(tmp, 'data'), JOT_GSC_KEY: KEY, JOT_GOOGLE_TOKEN_URL: `${base}/token`, JOT_GA4_ADMIN_API: `${base}/admin`, JOT_GA4_DATA_API: `${base}/data`,
};
const run = (args, input = '') => new Promise((resolve) => {
  const child = execFile(process.execPath, [SCRIPT, ...args], { env, timeout: 60_000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  child.stdin.end(input);
});

test('list：媒体资源、时区、数据流的域名（去掉 www）；令牌不发到密钥里写的 token_uri', async () => {
  const r = await run(['list']);
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.properties[0], { account: '11', account_name: 'Main', property: '501', name: 'Alpha', time_zone: 'Asia/Shanghai', currency: 'USD', domains: ['alpha.com'] });
  assert.deepEqual(out.properties[1].domains, []);
  assert.equal(out.authuser, null);
  assert.ok(seen.some((s) => s.path === '/token'));
  assert.ok(!r.stdout.includes('PRIVATE KEY') && !r.stderr.includes('PRIVATE KEY'));
});

test('run：一次几个报表，顺序不变；一个失败不影响别的', async () => {
  const calls = [{ property: '501', kind: 'report', body: { metrics: [{ name: 'activeUsers' }] } }, { property: '502', kind: 'report', body: {} }];
  const r = await run(['run'], JSON.stringify({ calls }));
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.results[0].ok, true);
  assert.equal(out.results[0].data.rows[0].metricValues[0].value, '12');
  assert.equal(out.results[1].ok, false);
  assert.match(out.results[1].error, /查看者/);
  const bad = await run(['run'], JSON.stringify({ calls: [{ property: '1; drop', kind: 'report', body: {} }] }));
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /property 只能是数字/);
});

test('Admin API 没启用：说清去启用哪个', async () => {
  adminDisabled = true;
  try {
    const r = await run(['list']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /还没启用 Google Analytics Admin API/);
  } finally {
    adminDisabled = false;
  }
});

test('没传服务账号的 JSON：说去接数据页传', async () => {
  const r = await new Promise((resolve) => execFile(process.execPath, [SCRIPT, 'list'], { env: { ...env, JOT_GSC_KEY: path.join(tmp, 'none.json') } }, (err, stdout, stderr) => resolve({ code: err?.code, stderr })));
  assert.equal(r.code, 1);
  assert.match(r.stderr, /接数据/);
});
