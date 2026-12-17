// “接数据”页的“客服邮件”卡片（/api/connect/mail…）：加邮箱、试一下、现在同步、改、删；密码只进不出；示例里不能存。
// 服务开在临时目录、随机空端口；假的 IMAP、SMTP 服务器在本测试进程里（test/fake-mail.mjs），JOT_MAIL_TLS=0 只对本机地址不加密。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { eml, fakeImap, fakeSmtp } from './fake-mail.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-connect-mail-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const BOX = 'support@photofix.example';
const PASS = ['card', 'app', 'pw', 'Hq72Lm'].join('-');
const GMAIL_PASS = 'abcd efgh ijkl mnop';
const SECRETS = [PASS, GMAIL_PASS, GMAIL_PASS.replace(/ /g, '')];
const DAY = 86_400_000;

const imapSrv = await fakeImap({
  user: BOX,
  password: PASS,
  folders: [
    { name: 'INBOX', messages: [
      { date: Date.now() - 2 * DAY, raw: eml({ from: 'Amy <amy@gmail.com>', to: BOX, subject: 'Where is my photo?', id: '<p1@gmail.com>', body: 'Hi, <b>still</b> waiting' }) },
      { date: Date.now() - DAY, raw: eml({ from: 'Ben <ben@gmail.com>', to: BOX, subject: 'Refund', id: '<p2@gmail.com>' }) },
    ] },
    { name: 'Sent', flags: ['\\Sent'] },
    { name: 'Junk', flags: ['\\Junk'], messages: [{ raw: eml({ from: 'x@spam.biz', to: BOX, subject: 'Win', id: '<j1@spam.biz>' }) }] },
  ],
});
const smtpSrv = await fakeSmtp({ user: BOX, password: PASS });
test.after(() => Promise.all([imapSrv.close(), smtpSrv.close()]));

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
      JOT_SITES: path.join(tmp, 'sites.json'), JOT_MAIL_TLS: '0', JOT_CONNECT_SYNC: '0',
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
    for (const s of SECRETS) assert.ok(!text.includes(s), `${method} ${url} 的响应里漏了密码`);
    return { status: res.status, body: JSON.parse(text) };
  };
  return { data, call };
}
fs.writeFileSync(path.join(tmp, 'sites.json'), JSON.stringify({ sites: [{ domain: 'photofix.example', status: 'live' }] }));

const mailbox = (extra = {}) => ({
  address: BOX, name: 'PhotoFix', site: 'photofix.example', preset: 'other', password: PASS,
  imap: { host: '127.0.0.1', port: imapSrv.port, tls: true }, smtp: { host: '127.0.0.1', port: smtpSrv.port, tls: true }, ...extra,
});

test('客服邮件卡片：加邮箱、试一下（只登录不发信）、现在同步、改、删；密码只进不出', async (t) => {
  const { data, call } = await startServer(t);
  let st = (await call('GET', '/api/connect')).body;
  assert.equal(st.mail.status, 'off');
  assert.equal(st.mail.from, 'own');
  assert.equal(st.mail.readonly, false);
  assert.deepEqual(st.mail.presets.map((p) => p.id), ['gmail', 'zoho', 'feishu', 'exmail', 'other']);
  assert.ok(!JSON.stringify(st.mail.presets).match(/outlook\.office365|smtp\.office365/i), '不提供 Outlook');
  for (const p of st.mail.presets) assert.ok(p.steps.length >= 2 && p.steps.length <= 4, `${p.id} 的步骤 2–4 步`);
  assert.equal(st.mail.sync.auto, false, '测试里不自动同步');

  // 填错的
  assert.equal((await call('POST', '/api/connect/mail', mailbox({ address: 'not-an-address' }))).status, 400);
  assert.match((await call('POST', '/api/connect/mail', mailbox({ password: '' }))).body.error, /密码/);
  assert.equal((await call('POST', '/api/connect/mail', mailbox({ imap: { host: '' } }))).status, 400);
  assert.equal((await call('POST', '/api/connect/mail/test', { address: BOX })).status, 404, '还没加的试不了');

  // 加上
  let r = await call('POST', '/api/connect/mail', mailbox());
  assert.equal(r.status, 200);
  assert.equal(r.body.address, BOX);
  const card = r.body.status.mail;
  assert.equal(card.boxes.length, 1);
  assert.equal(card.boxes[0].password_set, true);
  assert.equal(card.boxes[0].preset, 'other');
  assert.ok(!('password' in card.boxes[0]));
  const file = path.join(data, 'connect', 'mail.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, '只有自己能读');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).mailboxes[0].password, PASS);
  assert.match((await call('POST', '/api/connect/mail', mailbox())).body.error, /已经加过/);

  // 试一下
  r = await call('POST', '/api/connect/mail/test', { address: BOX });
  assert.equal(r.status, 200);
  assert.equal(r.body.result.ok, true, JSON.stringify(r.body.result));
  assert.deepEqual(r.body.result.imap, { ok: true, inbox: 2, sent: 'Sent', junk: 'Junk' });
  assert.deepEqual(r.body.result.smtp, { ok: true });
  assert.equal(r.body.status.mail.status, 'on');
  assert.equal(r.body.status.mail.boxes[0].ok, true);
  assert.equal(smtpSrv.messages.length, 0, '试一下从不发信');
  assert.ok(!smtpSrv.commands.some((c) => /^(MAIL|RCPT|DATA)/.test(c)));
  assert.ok(!fs.readFileSync(path.join(data, 'state', 'connect.json'), 'utf8').includes(PASS), '状态文件里没有密码');

  // 改：密码空着就留原来的
  r = await call('POST', '/api/connect/mail', mailbox({ orig: BOX, name: 'PhotoFix Help', password: '' }));
  assert.equal(r.status, 200);
  assert.equal(r.body.status.mail.boxes[0].name, 'PhotoFix Help');
  assert.equal(r.body.status.mail.boxes[0].test, null, '改过就要重新试');
  assert.equal((await call('POST', '/api/connect/mail/test', { address: BOX })).body.result.ok, true);

  // 密码不对：说清是哪边、是密码的事，不带密码
  const wrong = ['wrong', 'pw', '5521x'].join('-');
  await call('POST', '/api/connect/mail', mailbox({ orig: BOX, password: wrong }));
  r = await call('POST', '/api/connect/mail/test', { address: BOX });
  assert.equal(r.body.result.ok, false);
  assert.equal(r.body.result.imap.auth, true);
  assert.match(r.body.result.error, /^收信：登录被拒/);
  assert.ok(!JSON.stringify(r.body).includes(wrong));
  assert.equal(r.body.status.mail.status, 'error');
  await call('POST', '/api/connect/mail', mailbox({ orig: BOX }));

  // 现在同步：单独一个进程拉进 data/archive/mail.sqlite，客服邮件页就能看
  r = await call('POST', '/api/connect/mail/sync');
  assert.equal(r.body.started, true);
  for (let i = 0; i < 100; i++) {
    st = (await call('GET', '/api/connect')).body;
    if (!st.mail.sync.running && st.mail.sync.finishedAt) break;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(st.mail.sync.ok, true, JSON.stringify(st.mail.sync));
  assert.equal(st.mail.sync.rows, 3);
  assert.deepEqual([st.mail.boxes[0].archive.inbox, st.mail.boxes[0].archive.spam], [2, 1]);
  assert.equal(st.mail.archive.available, true);
  assert.ok(fs.existsSync(path.join(data, 'archive', 'mail.sqlite')));
  const list = (await call('GET', '/api/mail?view=all')).body;
  assert.deepEqual(list.boxes.map((b) => [b.box, b.provider]), [[BOX, 'imap']]);
  assert.deepEqual(list.threads.map((x) => x.subject).sort(), ['Refund', 'Where is my photo?']);
  assert.ok(!imapSrv.commands.some((c) => /^(SELECT|STORE|EXPUNGE|COPY|MOVE|APPEND)\b/i.test(c)), '同步只读');

  // Gmail：服务器固定，应用专用密码里的空格去掉
  r = await call('POST', '/api/connect/mail', { address: 'Shop.Help@gmail.com', preset: 'gmail', password: GMAIL_PASS, imap: { host: 'evil.example' } });
  assert.equal(r.status, 200);
  const g = r.body.status.mail.boxes.find((b) => b.address === 'shop.help@gmail.com');
  assert.deepEqual([g.imap.host, g.imap.port, g.smtp.host, g.smtp.port], ['imap.gmail.com', 993, 'smtp.gmail.com', 465]);
  assert.equal(g.sent_copy, 'server');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).mailboxes[1].password, GMAIL_PASS.replace(/ /g, ''));

  // 删：配置里去掉，归档里的信留着，邮箱标成不在了
  r = await call('DELETE', '/api/connect/mail?address=shop.help%40gmail.com');
  assert.equal(r.status, 200);
  assert.equal(r.body.status.mail.boxes.length, 1);
  assert.equal((await call('DELETE', '/api/connect/mail?address=nobody%40x.com')).status, 404);
  r = await call('DELETE', `/api/connect/mail?address=${encodeURIComponent(BOX)}`);
  assert.equal(r.body.status.mail.status, 'off');
  assert.ok(!fs.existsSync(file), '没有邮箱了，配置文件删掉');
  const after = (await call('GET', '/api/mail?view=all')).body;
  assert.equal(after.boxes.find((b) => b.box === BOX)?.gone, true);
  assert.equal((await call('POST', '/api/connect/mail/sync')).status, 409, '没有邮箱不能同步');
});

test('示例里、用的是环境变量指定的归档：卡片只读，不能加、不能试、不能删', async (t) => {
  const demo = await startServer(t, { JOT_DEMO: '1' });
  const st = (await demo.call('GET', '/api/connect')).body.mail;
  assert.equal(st.demo, true);
  assert.equal(st.readonly, true);
  assert.equal(st.can_sync, false);
  assert.equal((await demo.call('POST', '/api/connect/mail', mailbox())).status, 409);
  assert.equal((await demo.call('POST', '/api/connect/mail/test', { address: BOX })).status, 409);
  assert.equal((await demo.call('DELETE', `/api/connect/mail?address=${encodeURIComponent(BOX)}`)).status, 409);
  assert.equal((await demo.call('POST', '/api/connect/mail/sync')).status, 409);

  const env = await startServer(t, { JOT_MAIL_DB: path.join(tmp, 'elsewhere.sqlite') });
  const e = (await env.call('GET', '/api/connect')).body.mail;
  assert.equal(e.from, 'env');
  assert.equal(e.readonly, true);
  assert.equal((await env.call('POST', '/api/connect/mail', mailbox())).status, 409);
});
