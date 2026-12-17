// Zoho 的客服邮箱（src/zoho-mail.mjs、mail.mjs / mail-send.mjs 里按 provider 分开走）：
// 归档里 provider 是 zoho 的邮箱照常列出来；回信走 Zoho 的“回复这封信”，不走飞书；授权和归档脚本共用 token.json。
// 用假的 Zoho 服务和临时目录，不碰真实凭证、不发真信。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-zoho-')));
const DATA = path.join(tmp, 'data');
const AI = path.join(tmp, 'aicoding');
const DB = path.join(tmp, 'mail.sqlite');
const SITES = path.join(tmp, 'sites.json');
const ZDIR = path.join(tmp, 'zoho');
const FEISHU_ARCHIVE = path.join(tmp, 'feishu-archive.mjs');
const ZOHO_ARCHIVE = path.join(tmp, 'zoho-archive.mjs');
const RAN = path.join(tmp, 'ran.log');
Object.assign(process.env, {
  JOT_DATA: DATA, JOT_AICODING: AI, JOT_SITES: SITES, JOT_MAIL_DB: DB, JOT_ZOHO_DIR: ZDIR,
  JOT_MAIL_ARCHIVE: FEISHU_ARCHIVE, JOT_ZOHO_ARCHIVE: ZOHO_ARCHIVE,
  JOT_FEISHU_APP: path.join(tmp, 'no-feishu.json'), JOT_FEISHU_TOKEN: path.join(tmp, 'no-feishu-token.json'),
});
for (const d of [DATA, AI, ZDIR]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ projects: [] }));
fs.writeFileSync(SITES, JSON.stringify({ sites: [{ domain: 'z.run', status: 'live', project: null }, { domain: 'f.com', status: 'live', project: null }] }));
// 假归档脚本：记一下自己被怎么调的
for (const [f, name] of [[FEISHU_ARCHIVE, 'feishu'], [ZOHO_ARCHIVE, 'zoho']]) {
  fs.writeFileSync(f, `import fs from 'node:fs';\nawait new Promise((r) => setTimeout(r, 30));\nfs.appendFileSync(${JSON.stringify(RAN)}, ${JSON.stringify(name)} + ' ' + process.argv.slice(2).join(' ') + '\\n');\n`);
}

// ---------- 假归档：一个飞书邮箱、一个 Zoho 邮箱 ----------
const { DatabaseSync } = await import('node:sqlite');
const db = new DatabaseSync(DB);
db.exec(`
  create table mailboxes (box text primary key, name text, folders text, synced_at text, error text, gone integer default 0, provider text, account text);
  create table messages (
    box text not null, id text not null, thread_id text, folder text, state integer, at integer,
    from_addr text, from_name text, to_json text, cc_json text, reply_to text,
    subject text, body text, body_len integer, attachments text, labels text,
    smtp_id text, in_reply_to text, risk integer default 0,
    unread integer default 0, gone integer default 0, fetched_at text, quote_at integer, body_v integer default 1, refs text,
    primary key (box, id)
  );
  create table runs (id integer primary key, started_at text, finished_at text, boxes integer, fetched integer, error text);
`);
const Z = 'hi@z.run';
const F = 'support@f.com';
const ACCOUNT = '7666115000000008002';
const NOW = Date.now();
db.prepare('insert into mailboxes (box, name, synced_at, provider, account) values (?, ?, ?, ?, ?)').run(Z, 'Z Run', new Date().toISOString(), 'zoho', ACCOUNT);
db.prepare('insert into mailboxes (box, name, synced_at) values (?, ?, ?)').run(F, 'F Site', new Date().toISOString());
const ins = db.prepare(`insert into messages (box, id, thread_id, folder, state, at, from_addr, from_name, to_json, cc_json, reply_to, subject, body, body_len, attachments, smtp_id, in_reply_to)
  values (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?, ?, '[]', ?, ?)`);
const mail = ({ box = Z, id, thread, out = false, at, from, name = '', subject, body, smtp = null, parent = null }) =>
  ins.run(box, id, thread, out ? 'SENT' : 'INBOX', out ? 2 : 1, at, out ? box : from, name, JSON.stringify([{ addr: out ? from : 'support@z.run', name: '' }]), subject, body, body.length, smtp, parent);
// Zoho：客户写给 support@z.run（群组），归到 hi@z.run；我们回过一次，客户又来信
mail({ id: '1795000000000000001', thread: 'zt-aaaa', at: NOW - 5 * 86400_000, from: 'lin@gmail.com', name: 'Lin', subject: 'Video too short', body: 'Can I make longer videos?', smtp: '<a1@mail.gmail.com>' });
mail({ id: '1795000000000000002', thread: 'zt-aaaa', out: true, at: NOW - 4 * 86400_000, from: 'lin@gmail.com', subject: 'Re: Video too short', body: 'Yes, up to 15s.', smtp: '<b1@z.run>', parent: '<a1@mail.gmail.com>' });
mail({ id: '1795000000000000003', thread: 'zt-aaaa', at: NOW - 3600_000, from: 'lin@gmail.com', name: 'Lin', subject: 'Re: Video too short', body: 'Thanks! And <b>20s</b>? <script>alert(1)</script>', smtp: '<a2@mail.gmail.com>', parent: '<b1@z.run>' });
// Zoho 自己发的欢迎信：不用回
mail({ id: '1795000000000000009', thread: 'zt-bbbb', at: NOW - 7200_000, from: 'welcome@zoho.com', subject: 'Welcome aboard! Your new inbox is here', body: 'Hello from Zoho' });
// 飞书的邮箱：照旧
mail({ box: F, id: 'f1', thread: 'tf1', at: NOW - 7200_000, from: 'amy@gmail.com', subject: 'Login problem', body: 'I cannot log in' });

// ---------- 假 Zoho ----------
const fake = { refreshes: 0, access: new Set(['zat-valid']), replies: [], deny401: 0, errorCode: '' };
const readBody = (req) => new Promise((r) => {
  let s = '';
  req.on('data', (c) => (s += c));
  req.on('end', () => r(s));
});
const zoho = http.createServer(async (req, res) => {
  const raw = await readBody(req);
  const json = (code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/oauth/v2/token' && req.method === 'POST') {
    const f = new URLSearchParams(raw);
    assert.equal(f.get('grant_type'), 'refresh_token');
    assert.equal(f.get('client_secret'), 'zsec_test');
    if (f.get('refresh_token') !== 'zrt-1') return json(200, { error: 'invalid_code' });
    fake.refreshes += 1;
    await new Promise((r) => setTimeout(r, 40));
    const a = `zat-${fake.refreshes}`;
    fake.access.add(a);
    return json(200, { access_token: a, expires_in: 3600, api_domain: 'https://www.zohoapis.com', token_type: 'Bearer' });
  }
  const m = url.pathname.match(/^\/api\/accounts\/(\d+)\/messages$/);
  if (m && req.method === 'POST') {
    const token = String(req.headers.authorization || '').replace(/^Zoho-oauthtoken /, '');
    if (fake.deny401 > 0 || !fake.access.has(token)) {
      if (fake.deny401 > 0) fake.deny401 -= 1;
      fake.access.delete(token);
      return json(401, { status: { code: 401, description: 'Invalid Input' }, data: { errorCode: 'INVALID_OAUTHTOKEN' } });
    }
    if (fake.errorCode) return json(400, { status: { code: 400, description: 'Invalid Input' }, data: { errorCode: fake.errorCode } });
    const body = JSON.parse(raw);
    await new Promise((r) => setTimeout(r, 30));
    fake.replies.push({ account: m[1], token, ...body });
    return json(200, { status: { code: 200, description: 'success' }, data: { messageId: `18000000000000000${fake.replies.length}` } });
  }
  json(404, { status: { code: 404, description: 'not found' } });
});
await new Promise((r) => zoho.listen(0, '127.0.0.1', r));
const ZOHO = `http://127.0.0.1:${zoho.address().port}`;
fs.writeFileSync(path.join(ZDIR, 'app.json'), JSON.stringify({ client_id: '1000.TESTCLIENT', client_secret: 'zsec_test', accounts: ZOHO, api: ZOHO }));
// access token 已经过期：第一次发信要先换
fs.writeFileSync(path.join(ZDIR, 'token.json'), JSON.stringify({ refresh_token: 'zrt-1', access_token: 'zat-old', expires_at: NOW - 1000 }));
test.after(() => {
  zoho.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const mm = await import('../src/mail.mjs');
const ms = await import('../src/mail-send.mjs');
const zm = await import('../src/zoho-mail.mjs');

test('Zoho 的邮箱和飞书的一起列出来，带 provider；Zoho 自己发的通知不用回', async () => {
  const all = await mm.mailList({ view: 'all' });
  const zb = all.boxes.find((b) => b.box === Z);
  const fb = all.boxes.find((b) => b.box === F);
  assert.equal(zb.provider, 'zoho');
  assert.equal(fb.provider, 'feishu');
  assert.equal(zb.pending, 1, '客户回信晚于我们的回信：待回复');
  const welcome = all.threads.find((t) => t.thread === 'zt-bbbb');
  assert.equal(welcome.status, 'auto');
  const d = await mm.mailThread({ box: Z, thread: 'zt-aaaa' });
  assert.equal(d.provider, 'zoho');
  assert.equal(d.reply.to.addr, 'lin@gmail.com');
  assert.equal(d.messages.length, 3);
  // 短编号也认
  assert.equal((await mm.mailThread({ box: Z, thread: d.ref })).thread, 'zt-aaaa');
  const t = await mm.replyTarget({ box: Z, thread: 'zt-aaaa' });
  assert.equal(t.provider, 'zoho');
  assert.equal(t.account, ACCOUNT);
  assert.equal(t.reply_id, '1795000000000000003', '回客户最后一封来信');
});

test('Zoho 回信：access token 过期先换（同时两个只换一次）；带 In-Reply-To / References 接在会话里；正文和引用是转义过的；同一个去重键只发一封', async () => {
  const ok = { box: Z, thread: 'zt-aaaa', text: 'Hi Lin,\n\nYes, <20s> works & more.', to: 'lin@gmail.com', dedupe: 'zoho-key-0001', confirm: true };
  await assert.rejects(ms.mailSend({ ...ok, confirm: false }), /确认发送/);
  await assert.rejects(ms.mailSend({ ...ok, to: 'other@gmail.com' }), (e) => e.status === 409);
  assert.equal(fake.replies.length, 0);

  // 连点两下：同一个键，只发一封
  const [r1, r2] = await Promise.all([ms.mailSend(ok), ms.mailSend(ok)]);
  assert.deepEqual(r1, r2);
  assert.equal(fake.replies.length, 1);
  assert.equal(fake.refreshes, 1, '过期的 token 只换了一次');
  const sent = fake.replies[0];
  assert.equal(sent.account, ACCOUNT);
  assert.equal(sent.action, undefined, '不用 Zoho 的 action=reply（它会再贴一份中文引用头的原信）');
  assert.equal(sent.inReplyTo, '<a2@mail.gmail.com>', '接在客户最后一封信后面');
  assert.equal(sent.refHeader, '<b1@z.run> <a2@mail.gmail.com>');
  assert.equal(sent.mailFormat, 'html');
  assert.equal(sent.fromAddress, '"Z Run" <hi@z.run>', '带上邮箱的名字');
  assert.equal(sent.toAddress, 'lin@gmail.com');
  assert.equal(sent.subject, 'Re: Video too short');
  assert.match(sent.content, /Yes, &lt;20s&gt; works &amp; more\./);
  assert.match(sent.content, /<blockquote[^>]*>Thanks! And &lt;b&gt;20s&lt;\/b&gt;\? &lt;script&gt;/);
  assert.ok(!/<script>|<b>20s/.test(sent.content), '客户原信里的 HTML 不会带进回信');
  assert.equal(r1.ok, true);
  assert.equal(r1.message_id, '180000000000000001');

  // 换来的 token 存回 token.json（和归档脚本共用），refresh token 还在
  const tok = JSON.parse(fs.readFileSync(path.join(ZDIR, 'token.json'), 'utf8'));
  assert.equal(tok.refresh_token, 'zrt-1');
  assert.equal(tok.access_token, 'zat-1');
  assert.ok(tok.expires_at > Date.now());

  // 记成已回复；发信记录不记正文，记了是哪边发的
  assert.equal((await mm.mailThread({ box: Z, thread: 'zt-aaaa' })).status, 'replied');
  const log = fs.readFileSync(path.join(DATA, 'state', 'mail-sent.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(log.at(-1).provider, 'zoho');
  assert.ok(!JSON.stringify(log).includes('works'));
  // 再点一次：直接给上次的结果
  assert.deepEqual(await ms.mailSend(ok), r1);
  assert.equal(fake.replies.length, 1);
});

test('Zoho 说 token 失效：换一次再发；拒发时给中文原因；授权被撤销时状态里说要重新授权，不带 token', async () => {
  fake.deny401 = 1;
  const r = await ms.mailSend({ box: Z, thread: 'zt-aaaa', text: 'Second note', to: 'lin@gmail.com', dedupe: 'zoho-key-0002', confirm: true });
  assert.equal(r.ok, true);
  assert.equal(fake.refreshes, 2);
  assert.equal(fake.replies.length, 2);

  fake.errorCode = 'INVALID_FROM_ADDRESS';
  await assert.rejects(ms.mailSend({ box: Z, thread: 'zt-aaaa', text: 'Third', to: 'lin@gmail.com', dedupe: 'zoho-key-0003', confirm: true }), (e) => e.status === 400 && /不让用这个地址发信/.test(e.message));
  fake.errorCode = '';

  const st = zm.zohoStatus();
  assert.deepEqual(st, { configured: true, connected: true, error: null });
  // refresh token 被撤销
  const f = path.join(ZDIR, 'token.json');
  const keep = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, JSON.stringify({ refresh_token: 'zrt-revoked', access_token: 'zat-gone', expires_at: 0 }));
  await assert.rejects(ms.mailSend({ box: Z, thread: 'zt-aaaa', text: 'Fourth', to: 'lin@gmail.com', dedupe: 'zoho-key-0004', confirm: true }), (e) => e.status === 401 && /重新生成授权码/.test(e.message));
  const off = zm.zohoStatus();
  assert.equal(off.connected, false);
  assert.match(off.error, /重新生成授权码/);
  assert.ok(!JSON.stringify(off).includes('zrt') && !JSON.stringify(off).includes('zat'), '状态里没有 token');
  fs.writeFileSync(f, keep);
  assert.equal(fake.replies.length, 2, '失败的都没发出去');
});

test('飞书的邮箱还是走飞书：没连飞书时发不了，也不会跑去 Zoho 发', async () => {
  const before = fake.replies.length;
  await assert.rejects(ms.mailSend({ box: F, thread: 'tf1', text: 'Hi', to: 'amy@gmail.com', dedupe: 'feishu-key-01', confirm: true }), /飞书/);
  assert.equal(fake.replies.length, before);
});

test('立即同步：两个归档脚本都跑，都跑完才算完；只同步 Zoho 的邮箱时只跑 Zoho 的脚本', async () => {
  fs.rmSync(RAN, { force: true });
  await new Promise((resolve, reject) => {
    const r = mm.mailSync({ onDone: resolve });
    assert.equal(r.started, true);
    assert.equal(mm.syncing(), true);
    assert.deepEqual(mm.mailSync({ onDone: reject }), { started: false, running: true }, '正在同步就不再跑');
  });
  assert.equal(mm.syncing(), false);
  assert.deepEqual(fs.readFileSync(RAN, 'utf8').trim().split('\n').map((l) => l.trim()).sort(), ['feishu', 'zoho']);

  fs.rmSync(RAN, { force: true });
  await mm.mailList({ view: 'all' }); // 邮箱是哪边的，从读过的归档里认
  await new Promise((resolve) => mm.mailSync({ box: Z, onDone: resolve }));
  assert.equal(fs.readFileSync(RAN, 'utf8').trim(), `zoho --box ${Z}`);
  fs.rmSync(RAN, { force: true });
  await new Promise((resolve) => mm.mailSync({ box: F, onDone: resolve }));
  assert.equal(fs.readFileSync(RAN, 'utf8').trim(), `feishu --box ${F}`);
});
