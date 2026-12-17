// 脱敏：已知值原样遮、常见密钥格式、带标签的值；正常文字和代码不误伤。
// 假密钥在运行时拼出来，仓库里不出现完整的密钥形状（免得被密钥扫描当真）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { hasSecret, MASK, randomToken, redact, redactDeep } from '../src/redact.mjs';
import { loadKnownSecrets, useKnownSecrets, valuesFromText } from '../src/secrets.mjs';

const j = (...p) => p.join('');
const A = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dF';
const hex = (n) => '0123456789abcdef'.repeat(8).slice(0, n);

test('常见服务的密钥格式都遮掉', () => {
  useKnownSecrets([]);
  const samples = [
    j('sk', '-proj-', A),
    j('sk', '-ant-api03-', A),
    j('sk', '_live_', A),
    j('rk', '_test_', A),
    j('wh', 'sec_', A),
    j('cre', 'em_test_', A),
    j('gh', 'p_', A),
    j('github', '_pat_', A, '_', A),
    j('gl', 'pat-', A),
    j('AK', 'IA', 'ABCDEFGHIJ234567'),
    j('AI', 'za', A, 'xyz'),
    j('GOC', 'SPX-', A),
    j('ya', '29.', A),
    j('1/', '/0', A, 'xx'),
    j('xo', 'xb-', '1234567890-', A),
    j('h', 'f_', A, 'xx'),
    j('g', 'sk_', A, 'xx'),
    j('x', 'ai-', A, 'xx'),
    j('r', '8_', A, 'xx'),
    j('n', 'pm_', A, 'xx'),
    j('r', 'e_', 'a1b2c3d4', '_', A),
    j('s', 'bp_', hex(40)),
    j('sb', '_secret_', A),
    j('n', 'pg_', 'Ab12Cd34Ef56'),
    j('S', 'G.', A, '.', A),
    j('S', 'K', hex(32)),
    j(hex(8), '-', hex(4), '-', hex(4), '-', hex(4), '-', hex(12), ':', hex(32)),
    j('123456789', ':AA', A),
    j('ey', 'J', 'hbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxMjM0In0', '.', A),
    j('https://hooks.', 'slack.com/services/T000/B000/', A),
    j('https://discord.com/api/', 'webhooks/123456/', A),
    j('Bear', 'er ', A),
    j('Bas', 'ic ', 'dXNlcjpwYXNzd29yZDEyMw=='),
    j('-----BEGIN ', 'PRIVATE KEY-----\nMIIE\n-----END ', 'PRIVATE KEY-----'),
  ];
  for (const s of samples) {
    const r = redact(`前文 ${s} 后文`);
    assert.ok(r.hits > 0 && !r.text.includes(s), `没遮住：${s.slice(0, 6)}…`);
  }
});

test('带标签的值：留标签遮值', () => {
  useKnownSecrets([]);
  const cases = [
    ['数据库 postgres://app:Pa55word@db.example.com:5432/main', 'postgres://app:[已脱敏]@db.example.com'],
    ['https://api.example.com/v1?key=abcd1234efgh&x=1', 'key=[已脱敏]&x=1'],
    ['OPENAI_API_KEY=abc123def456', 'OPENAI_API_KEY=[已脱敏]'],
    ['  STRIPE_WEBHOOK_SECRET: "wh-xyz-12345678"', 'STRIPE_WEBHOOK_SECRET: "[已脱敏]"'],
    ['export DATABASE_URL=mysql://x', 'DATABASE_URL=[已脱敏]'],
    ['{"client_secret": "abcDEF123456789"}', '"client_secret": "[已脱敏]"'],
    ['{"password": "hunter22"}', '"password": "[已脱敏]"'],
    ['Cookie: sid=abc123; theme=dark', 'Cookie: [已脱敏]'],
    ['后台密码：abcdefgh', '密码：[已脱敏]'],
    ['token=Zx81kLmN0q', 'token=[已脱敏]'],
    ['卡号 4111 1111 1111 1111 到期', '卡号 [已脱敏] 到期'],
    ['卡号 5555555555554444', '卡号 [已脱敏]'],
  ];
  for (const [input, want] of cases) {
    const r = redact(input);
    assert.ok(r.text.includes(want), `${input} → ${r.text}`);
  }
});

test('正常文字和代码不误伤', () => {
  useKnownSecrets([]);
  const safe = [
    '今天 token：4.5万，比昨天多 12%',
    'Token 用量：18000',
    'const token = await getToken();',
    'password: z.string().min(8),',
    'apiKey: process.env.OPENAI_API_KEY,',
    'token: string;',
    'secret: SECRET,',
    'const API_KEY = process.env.API_KEY',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY=public-anon',
    '{"max_tokens": 4000, "keywords": "ai image, banana"}',
    '{"publishable_key": "pk_test_123456789012"}',
    'url = `${proto}://${user}:${password}@${host}`',
    '提交 4f5a904e2b1c3d5e6f7a8b9c0d1e2f3a4b5c6d7e，会话 0f8fad5b-d9cb-469f-a165-70867728950e',
    'https://demo3d.app/pricing?ref=abc&utm_source=x',
    '订单号 202611250001234',
    // 下面两个编号、两个时间戳的数字都能过 Luhn 校验，旧规则会当成卡号遮掉
    '记录 [[20261125-104509-3b7e]] 和 [[20261125-104517-0a1b]]',
    '时间戳 1764063000004、1764063000012',
    'jr-agent 自己不存任何密钥：连接串放在 ~/.config 里',
  ];
  for (const s of safe) {
    const r = redact(s);
    assert.equal(r.text, s, `误伤：${s} → ${r.text}`);
    assert.equal(r.hits, 0);
  }
});

test('本机已知的值原样遮，网址编码过的也遮', () => {
  const v = 'plainlookingpass42';
  useKnownSecrets([v, encodeURIComponent('p@ss/w0rd!x'), 'p@ss/w0rd!x']);
  const r = redact(`连接串里有 ${v}，还有 p%40ss%2Fw0rd!x`);
  assert.equal(r.hits, 2);
  assert.ok(!r.text.includes(v) && !r.text.includes('p%40ss'));
  assert.ok(hasSecret(`查一下 ${v}`));
  assert.ok(!hasSecret('查一下 demo3d 的注册'));
  useKnownSecrets([]);
});

test('收集本机密钥值：密钥文件、.env 收；站点登记、本机开发库、普通词、域名不收', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-secrets-'));
  const w = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), text);
  };
  const dbPw = 'Xk82mQpw0Lz';
  w('.config/bing/api-key', `${A}\n`);
  w('.config/supabase/sites.json', JSON.stringify({ sites: { a: { host: 'aws-0.pooler.supabase.com', port: 6543, user: 'postgres.abc', password: dbPw } } }));
  w('.config/plausible/config.json', JSON.stringify({ key: j('pl_', A), sites: ['demo3d.app', 'sample-2.run'] }));
  w('.config/jingran/sites.json', JSON.stringify({ sites: [{ domain: 'demo3d.app', src: 'abcdefghijkl12345678' }] }));
  w('aicoding/site/.env.local', [
    'DATABASE_URL=postgresql://postgres:postgres@localhost:5432/dev',
    'DATABASE_PROVIDER=postgresql',
    'MINIO_ACCESS_KEY=minioadmin',
    'BETTER_AUTH_SECRET=Qw3rTy8uI0oP',
    'NEXT_PUBLIC_SITE_URL=https://demo3d.app',
    'PROD_DB=postgres://app:Rr4tT6yY8u@db.example.com/main',
  ].join('\n'));
  const got = loadKnownSecrets({ home, aicoding: path.join(home, 'aicoding') });
  for (const v of [A, dbPw, j('pl_', A), 'Qw3rTy8uI0oP', 'Rr4tT6yY8u']) assert.ok(got.has(v), `漏收 ${v.slice(0, 3)}…`);
  for (const v of ['postgres', 'postgresql', 'minioadmin', 'demo3d.app', 'sample-2.run', 'abcdefghijkl12345678', 'https://demo3d.app']) assert.ok(!got.has(v), `误收 ${v}`);
  fs.rmSync(home, { recursive: true, force: true });
});

test('valuesFromText：cookie 文件一行多对、单值文件', () => {
  assert.deepEqual(valuesFromText(`${A}\n`, 'api-key'), [A]);
  const got = valuesFromText('sessionid=abcdef1234567890; lang=zh', 'cookie.txt');
  assert.ok(got.includes('abcdef1234567890') && !got.includes('zh'));
});

test('没标签的长随机串、私钥正文、更多格式、中文“是”', () => {
  useKnownSecrets([]);
  const B = j('Zq8xV2mPw4Lr7', 'Tn1Ks9Bd3Hf6Jc0Yg5A');
  const line64 = () => j('MIIEvQIBADANBgkqhkiG9w0BAQEF', 'AASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj');
  const cases = [
    [`R2 的密钥 ${hex(64)} 放在后台`, hex(64)],
    [`用这个 ${B} 就行`, B],
    [`Cloudflare ${j('7fJk2Lq9Xz_wR4', 'tYp8NcVb3Mh6Gd1Se0Ua5Ko2Ix')}`, 'tYp8NcVb3Mh6'],
    [j('数据库密码是 ', 'Xk29fjQ0pLm'), 'Xk29fjQ0pLm'],
    [j('新密码改成：', 'sunshine42'), 'sunshine42'],
    [j('Authorization: Tok', 'en ', 'Zx81kfjQ0pLmT93nVb72'), 'Zx81kfjQ0pLmT93nVb72'],
    [j('X-API-Key: ', 'abcd1234efgh5678'), 'abcd1234efgh5678'],
    [j('ph', 'x_', A), A],
    [j('s', 'k_', hex(48)), hex(48)],
    [j('https://', hex(32), '@o123456.ingest.sentry.io/1'), hex(32)],
    [j('-----BEGIN PGP ', 'PRIVATE KEY BLOCK-----\nlQOYBF\n-----END PGP ', 'PRIVATE KEY BLOCK-----'), 'lQOYBF'],
    [`${line64()}\n${line64()}\nAB12==\n`, 'MIIEvQIBADAN'],
    [`GOOGLE_SA_B64=${Buffer.from('{"type":"service_account","private_key":"x"}').toString('base64')}`, 'eyJ0eXBlIjoi'],
  ];
  for (const [input, core] of cases) {
    const r = redact(input);
    assert.ok(r.hits > 0 && !r.text.includes(core), `没遮住：${input.slice(0, 12)}… → ${r.text.slice(0, 60)}`);
  }
  const keep = [
    j('4f5a904e2b1c3d5e6f7a', '8b9c0d1e2f3a4b5c6d7e'), // git 提交号
    '0f8fad5b-d9cb-469f-a165-70867728950e',
    'useQueryClientProviderWithAuth2024Token',
    'src/app/api/3d-studio/model/route.ts',
    'v3.0-20250812 和 v3.1-20260211',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY_FOR_BROWSER_2024',
    '密码是必填的，至少 8 位',
    'price_1QxYzAbCdEfGhIjKlMnOp',
    '12345678901234567890123456789012345',
  ];
  for (const s of keep) assert.equal(redact(s).hits, 0, `误伤：${s}`);
  assert.equal(randomToken(B), true);
  assert.equal(randomToken('camelCaseIdentifierThatIsQuiteLong12'), false);
});

test('很长的输入也不卡（行首空白不跨行、网址前缀限长）', () => {
  useKnownSecrets([]);
  for (const s of ['\n'.repeat(40000), ' \n'.repeat(40000), 'a.'.repeat(40000), 'a:'.repeat(40000), 'x@'.repeat(40000), 'Aa1'.repeat(30000)]) {
    const t = Date.now();
    redact(s);
    assert.ok(Date.now() - t < 500, `太慢：${JSON.stringify(s.slice(0, 4))} ${Date.now() - t}ms`);
  }
});

test('redactDeep：对象里每段文字都遮，结构不变', () => {
  useKnownSecrets([]);
  const B = j('Zq8xV2mPw4Lr7', 'Tn1Ks9Bd3Hf6Jc0Yg5A');
  const got = redactDeep({ id: 'T-0042', n: 3, ok: true, evidence: `token=${B}`, log: [{ text: `密码是 ${B}` }], none: null });
  assert.deepEqual(got, { id: 'T-0042', n: 3, ok: true, evidence: 'token=[已脱敏]', log: [{ text: '密码是 [已脱敏]' }], none: null });
});

test('收集：plist、jsonc、密码键下的普通词、本机库里的随机口令；默认口令和占位不收；编码过的已知值也遮', () => {
  const has = (t, f, v) => valuesFromText(t, f).includes(v);
  assert.ok(has(`<key>MY_TOKEN</key>\n<string>${hex(40)}</string>`, 'com.x.plist', hex(40)));
  assert.ok(has(`{\n  // 注释\n  "apiKey": "${A}",\n}`, 'mcp.json', A));
  assert.ok(has('DB_PASSWORD=sunshinedragon', '.env', 'sunshinedragon'));
  assert.ok(has('DATABASE_URL=postgres://admin:Xk29fjQ0pLmT@pgprod:5432/app', '.env', 'Xk29fjQ0pLmT'));
  assert.deepEqual(valuesFromText('POSTGRES_PASSWORD=postgres', '.env'), []);
  assert.deepEqual(valuesFromText('DATABASE_URL=postgres://postgres:postgres@db:5432/x', '.env'), []);
  assert.deepEqual(valuesFromText('API_SECRET=your_secret_here', '.env.example'), []);
  assert.ok(has(`SERVICE_ROLE_KEY=${j('eyJhbGciOiJIUzI1NiJ9', '.eyJyb2xlIjoic2VydmljZSJ9.abcDEF123456')}`, '.env', j('eyJhbGciOiJIUzI1NiJ9', '.eyJyb2xlIjoic2VydmljZSJ9.abcDEF123456')));

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-secrets-'));
  const w = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), text);
  };
  const v = 'plainlookingpass42';
  w('Library/Preferences/.wrangler/config/default.toml', `oauth_token = "${v}"\n`);
  w('Library/LaunchAgents/com.x.gateway.plist', `<dict><key>GATEWAY_TOKEN</key><string>${hex(48)}</string></dict>`);
  w('aicoding/site/.claude/worktrees/x/.dev.vars', `R2_SECRET=${j('Qw3rTy8uI0oP', 'zz')}\n`);
  const got = loadKnownSecrets({ home, aicoding: path.join(home, 'aicoding') });
  for (const x of [v, hex(48), j('Qw3rTy8uI0oP', 'zz')]) assert.ok(got.has(x), `漏收 ${x.slice(0, 3)}…`);
  useKnownSecrets(got);
  for (const enc of [Buffer.from(v).toString('base64').replace(/=+$/, ''), Buffer.from(v).toString('hex')]) assert.ok(hasSecret(`搜一下 ${enc}`), '编码过的已知值也要认出来');
  useKnownSecrets([]);
  fs.rmSync(home, { recursive: true, force: true });
});

test('MASK 对外一致', () => {
  assert.equal(MASK, '[已脱敏]');
});
