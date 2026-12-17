// 通用邮箱（IMAP 收信 + SMTP 发信）：connectors/mime.mjs、imap.mjs、smtp.mjs、mail-archive.mjs，和 mail-send.mjs 里 provider 是 imap 的发信。
// 假的 IMAP、SMTP 服务器开在本机（test/fake-mail.mjs），JOT_MAIL_TLS=0 只对本机地址不加密。不连真邮箱、不发真信。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { eml, fakeImap, fakeSmtp } from './fake-mail.mjs';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-imap-')));
const DATA = path.join(tmp, 'data');
const SITES = path.join(tmp, 'sites.json');
Object.assign(process.env, {
  JOT_DATA: DATA, JOT_AICODING: path.join(tmp, 'aicoding'), JOT_SITES: SITES, JOT_ZOHO_DIR: path.join(tmp, 'zoho'),
  JOT_FEISHU_APP: path.join(tmp, 'no-feishu.json'), JOT_FEISHU_TOKEN: path.join(tmp, 'no-feishu-token.json'),
  JOT_MAIL_TLS: '0', JOT_MAIL_SENT_WAIT: '0', JOT_KNOWN_SECRETS: 'off',
});
delete process.env.JOT_MAIL_DB;
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ projects: [] }));
fs.writeFileSync(SITES, JSON.stringify({ sites: [{ domain: 'acme-shop.com', status: 'live', project: null }] }));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const mime = await import('../connectors/mime.mjs');
const imap = await import('../connectors/imap.mjs');
const smtp = await import('../connectors/smtp.mjs');
const arc = await import('../connectors/mail-archive.mjs');
const files = await import('../src/connect-files.mjs');

const DAY = 86_400_000;
const NOW = Date.now();
const BOX = 'help@acme-shop.com';
const PASS = ['imap', 'app', 'pw', 'Zq81xT'].join('-');
const gbk = (...bytes) => Buffer.from(bytes);
const GBK_HELLO = gbk(0xc4, 0xe3, 0xba, 0xc3, 0xa3, 0xac, 0xce, 0xd2, 0xd2, 0xaa, 0xcd, 0xcb, 0xbf, 0xee); // 你好，我要退款
const GBK_REFUND = gbk(0xcd, 0xcb, 0xbf, 0xee); // 退款
const tid = (root) => `it-${crypto.createHash('sha256').update(`${BOX}|${root}`).digest('hex').slice(0, 16)}`;

// ---------- 信的内容 ----------

test('信头：编码过的主题、名字（UTF-8 / GBK / Q 编码），相邻的编码段接起来', () => {
  assert.equal(mime.decodeWords('=?UTF-8?B?5L2g5aW9?= =?UTF-8?Q?_world?='), '你好 world');
  assert.equal(mime.decodeWords('=?gb2312?B?xOO6ww==?='), '你好', 'gb2312 按 gbk 解');
  assert.equal(mime.decodeWords('Re: =?iso-8859-1?Q?caf=E9_ok?='), 'Re: café ok');
  assert.equal(mime.decodeWords('plain subject'), 'plain subject');
  assert.deepEqual(mime.addrList('"=?UTF-8?B?5byg5LiJ?=" <ZS@Example.com>, Bob <bob@x.org>, undisclosed-recipients:;'), [
    { addr: 'zs@example.com', name: '张三' },
    { addr: 'bob@x.org', name: 'Bob' },
  ]);
  assert.deepEqual(mime.msgIds('<a@x> junk <b@y>'), ['<a@x>', '<b@y>']);
});

test('正文：QP、base64 的 GBK、multipart 里优先纯文本、RFC 2231 的中文附件名', () => {
  assert.equal(mime.decodeBytes(mime.qpDecode('a=3Db=\r\nc=E4=BD=A0'), 'utf-8'), 'a=bc你');
  const raw = [
    `From: =?gbk?B?${gbk(0xc0, 0xee, 0xcb, 0xc4).toString('base64')}?= <Li@QQ.com>`,
    'To: help@acme-shop.com',
    `Subject: =?gbk?B?${GBK_REFUND.toString('base64')}?=`,
    'Message-ID: <m1@qq.com>',
    'Content-Type: multipart/mixed; boundary="b1"',
    '',
    '--b1',
    'Content-Type: multipart/alternative; boundary="b2"',
    '',
    '--b2',
    'Content-Type: text/plain; charset=gbk',
    'Content-Transfer-Encoding: base64',
    '',
    GBK_HELLO.toString('base64'),
    '--b2',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    '<p>=E4=BD=A0=E5=A5=BD</p>',
    '--b2--',
    '--b1',
    'Content-Type: application/pdf',
    "Content-Disposition: attachment; filename*=UTF-8''%E5%8F%91%E7%A5%A8.pdf",
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('PDFDATA').toString('base64'),
    '--b1',
    'Content-Type: message/rfc822',
    '',
    'Subject: inner',
    '',
    'inner body',
    '--b1--',
    '',
  ].join('\r\n');
  const p = mime.parseMessage(Buffer.from(raw, 'latin1'));
  assert.equal(p.subject, '退款');
  assert.deepEqual(p.from, { addr: 'li@qq.com', name: '李四' });
  assert.equal(p.text, '你好，我要退款', '短的纯文本也用纯文本，不换成 HTML');
  assert.equal(p.messageId, '<m1@qq.com>');
  assert.deepEqual(p.attachments, [{ name: '发票.pdf', size: 7, inline: false }, { name: 'message.eml', size: p.attachments[1].size, inline: false }]);
  assert.ok(!p.text.includes('inner body'), '转发的整封信算附件，不并进正文');
});

test('正文：只有 HTML 的信转成文字，去掉脚本，记下引用从哪开始；纯文本是空壳时用 HTML；flowed 的软换行接回去', () => {
  const h = mime.parseMessage(Buffer.from([
    'From: a@b.com', 'Subject: x', 'Content-Type: text/html; charset=iso-8859-1', 'Content-Transfer-Encoding: quoted-printable', '',
    '<div>Caf=E9 &amp; more<script>alert(1)</script></div><div class=3D"gmail_quote">On Mon wrote:<blockquote>old</blockquote></div>', '',
  ].join('\r\n'), 'latin1'));
  assert.ok(h.text.startsWith('Café & more'));
  assert.ok(!h.text.includes('alert'));
  assert.equal(h.text.slice(h.quoteAt).trim().startsWith('On Mon wrote:'), true);

  const shell = mime.parseMessage(Buffer.from([
    'From: a@b.com', 'Content-Type: multipart/alternative; boundary=z', '',
    '--z', 'Content-Type: text/plain', '', ' ', '--z', 'Content-Type: text/html', '',
    '<p>The real message is only in the HTML part and it is long enough.</p>', '--z--', '',
  ].join('\r\n')));
  assert.equal(shell.text, 'The real message is only in the HTML part and it is long enough.');

  const flowed = mime.parseMessage(Buffer.from(['From: a@b.com', 'Content-Type: text/plain; charset=utf-8; format=flowed', '', 'one two ', 'three', '', 'next'].join('\r\n')));
  assert.equal(flowed.text, 'one two three\n\nnext');

  const odd = mime.parseMessage(Buffer.from(['From: a@b.com', 'Content-Type: text/plain; charset=x-made-up', '', 'still readable'].join('\r\n')));
  assert.equal(odd.text, 'still readable', '认不出的字符集不出错');

  const long = mime.parseMessage(Buffer.from(['From: a@b.com', '', 'x'.repeat(mime.BODY_MAX + 500)].join('\r\n')));
  assert.equal(long.text.length, mime.BODY_MAX);
  assert.equal(long.len, mime.BODY_MAX + 500);
});

test('IMAP 的小工具：中文文件夹名（修改过的 UTF-7）、UID 区间、字面量、时间', () => {
  assert.equal(imap.decodeMutf7('&XfJT0ZAB-'), '已发送');
  assert.equal(imap.encodeMutf7('已发送'), '&XfJT0ZAB-');
  assert.equal(imap.decodeMutf7(imap.encodeMutf7('垃圾邮件')), '垃圾邮件');
  assert.equal(imap.encodeMutf7('A&B'), 'A&-B');
  assert.equal(imap.decodeMutf7('A&-B'), 'A&B');
  assert.equal(imap.uidSet([8, 1, 2, 3, 5, 7, 2]), '1:3,5,7:8');
  const r = imap.takeResponse(Buffer.from('* 1 FETCH (UID 9 BODY[]<0> {5}\r\nhello)\r\nJ1 OK'));
  assert.equal(r.segs.length, 3);
  const t = imap.tokenize(r.segs);
  assert.deepEqual(t.slice(0, 3), ['*', '1', 'FETCH']);
  assert.equal(t[3][0], 'UID');
  assert.equal(t[3][2], 'BODY[]<0>');
  assert.equal(t[3][3].toString(), 'hello');
  assert.equal(imap.takeResponse(Buffer.from('* 1 FETCH (BODY[] {10}\r\nhal')), null, '字面量没收全先不拆');
  assert.equal(imap.parseInternalDate('17-Jul-1996 02:44:25 -0700'), Date.UTC(1996, 6, 17, 9, 44, 25));
  assert.equal(imap.imapDate(Date.UTC(2026, 11, 1, 23)), '1-Dec-2026');
  // 测试开关只对本机地址有用
  assert.equal(imap.plainOk('127.0.0.1'), true);
  assert.equal(imap.plainOk('imap.gmail.com'), false);
});

// ---------- 发信 ----------

test('SMTP：行首的点多加一个；发信走 AUTH PLAIN，只有 LOGIN 时用 LOGIN；收件人地址里夹换行的不发', async (t) => {
  assert.equal(smtp.dotStuff('.a\nb\n..c\r\n.').toString(), '..a\r\nb\r\n...c\r\n..\r\n.\r\n');
  assert.equal(smtp.dotStuff('ok\r\n').toString(), 'ok\r\n.\r\n');

  const s = await fakeSmtp({ user: BOX, password: PASS });
  t.after(() => s.close());
  const cfg = { host: '127.0.0.1', port: s.port, tls: true, user: BOX, password: PASS };
  const body = 'Subject: hi\r\n\r\n.hidden line\r\n..two dots\r\nend';
  const r = await smtp.smtpSend(cfg, { from: BOX, to: ['amy@gmail.com'], eml: body });
  assert.deepEqual(r.accepted, ['amy@gmail.com']);
  assert.match(r.response, /queued/);
  assert.equal(s.messages.length, 1);
  assert.equal(s.messages[0].data, body, '服务器去掉多加的点以后和原文一样');
  assert.match(s.messages[0].raw, /\r\n\.\.hidden line\r\n\.\.\.two dots/);
  assert.deepEqual(s.commands, ['EHLO localhost', 'AUTH PLAIN', `MAIL FROM:<${BOX}>`, 'RCPT TO:<amy@gmail.com>', 'DATA', 'QUIT']);

  const l = await fakeSmtp({ user: BOX, password: PASS, mechs: 'LOGIN' });
  t.after(() => l.close());
  assert.deepEqual(await smtp.smtpCheck({ ...cfg, port: l.port }), { auth: 'LOGIN' });

  await assert.rejects(smtp.smtpSend(cfg, { from: BOX, to: ['amy@gmail.com>\r\nRCPT TO:<x@evil.com'], eml: body }), /不该有的字符/);
  assert.equal(s.messages.length, 1);
});

test('SMTP 试一下：只登录就退出，不发信；密码不对给中文原因，不带密码；不开测试开关时不肯明文连', async (t) => {
  const s = await fakeSmtp({ user: BOX, password: PASS });
  t.after(() => s.close());
  const cfg = { host: '127.0.0.1', port: s.port, tls: true, user: BOX, password: PASS };
  assert.deepEqual(await smtp.smtpCheck(cfg), { auth: 'PLAIN' });
  assert.deepEqual(s.commands, ['EHLO localhost', 'AUTH PLAIN', 'QUIT']);
  assert.equal(s.messages.length, 0);

  const wrong = ['wrong', 'secret', 'Pw77'].join('-');
  const e = await smtp.smtpCheck({ ...cfg, password: wrong }).catch((x) => x);
  assert.equal(e.auth, true);
  assert.match(e.message, /发信登录被拒/);
  assert.ok(!e.message.includes(wrong));
  assert.ok(!s.commands.some((c) => /MAIL|RCPT|DATA/.test(c)), '试一下从不发信');

  delete process.env.JOT_MAIL_TLS;
  try {
    const before = s.commands.length;
    await assert.rejects(smtp.smtpCheck(cfg, { timeout: 3000 }));
    assert.ok(!s.commands.slice(before).some((c) => c.startsWith('AUTH')), '没加密就不会把密码发出去');
  } finally {
    process.env.JOT_MAIL_TLS = '0';
  }
});

// ---------- 收信、归档 ----------

const A1 = '<a1@gmail.com>';
const S1 = '<s1@acme-shop.com>';
const A2 = '<a2@gmail.com>';
const inboxMsgs = () => [
  { uid: 1, date: NOW - 120 * DAY, raw: eml({ from: 'old@gmail.com', to: BOX, subject: 'Very old', id: '<old@gmail.com>', date: NOW - 120 * DAY }) },
  { uid: 2, date: NOW - 5 * DAY, flags: ['\\Seen'], raw: eml({ from: 'Amy <amy@gmail.com>', to: BOX, subject: 'Refund please', id: A1, date: NOW - 5 * DAY, body: 'I want a refund for order 1001.' }) },
  { uid: 3, date: NOW - 2 * DAY, raw: eml({ from: 'Amy <amy@gmail.com>', to: BOX, subject: 'Re: Refund please', id: A2, inReplyTo: S1, references: `${A1} ${S1}`, date: NOW - 2 * DAY, body: 'Still waiting.\r\n\r\nOn Tue you wrote:\r\n> We are on it' }) },
  {
    uid: 4,
    date: NOW - 1 * DAY,
    raw: Buffer.concat([
      Buffer.from([`From: Bob <bob@qq.com>`, `To: ${BOX}`, `Subject: =?gbk?B?${GBK_REFUND.toString('base64')}?=`, 'Message-ID: <b1@qq.com>', 'Content-Type: text/plain; charset=gbk', 'Content-Transfer-Encoding: base64', '', ''].join('\r\n')),
      Buffer.from(`${GBK_HELLO.toString('base64')}\r\n`),
    ]),
  },
];

async function gmailLike() {
  return fakeImap({
    user: BOX,
    password: PASS,
    folders: [
      { name: 'INBOX', uidvalidity: 1, messages: inboxMsgs() },
      { name: '[Gmail]/All Mail', flags: ['\\HasNoChildren', '\\All'], uidvalidity: 1, messages: [{ uid: 1, raw: eml({ from: BOX, to: 'x@y.com', subject: 'all', id: '<all@x>' }) }] },
      { name: '[Gmail]/Sent Mail', flags: ['\\HasNoChildren', '\\Sent'], uidvalidity: 1, messages: [{ uid: 7, date: NOW - 3 * DAY, flags: ['\\Seen'], raw: eml({ from: `Acme <${BOX}>`, to: 'amy@gmail.com', subject: 'Re: Refund please', id: S1, inReplyTo: A1, references: A1, date: NOW - 3 * DAY, body: 'We are on it' }) }] },
      { name: '[Gmail]/Spam', flags: ['\\HasNoChildren', '\\Junk'], uidvalidity: 1, messages: [{ uid: 3, date: NOW - DAY, raw: eml({ from: 'win@lottery.biz', to: BOX, subject: 'You won', id: '<w1@lottery.biz>', date: NOW - DAY }) }] },
      { name: '[Gmail]', flags: ['\\Noselect', '\\HasChildren'] },
    ],
  });
}

const imapSrv = await gmailLike();
const smtpSrv = await fakeSmtp({ user: BOX, password: PASS });
test.after(() => Promise.all([imapSrv.close(), smtpSrv.close()]));
const boxCfg = (extra = {}) => arc.normalizeMailbox({
  address: BOX, name: 'Acme Support', preset: 'other', password: PASS,
  imap: { host: '127.0.0.1', port: imapSrv.port, tls: true }, smtp: { host: '127.0.0.1', port: smtpSrv.port, tls: true }, ...extra,
});
const DB = path.join(DATA, 'archive', 'mail.sqlite');
const { DatabaseSync } = await import('node:sqlite');
const rows = (sql, ...a) => {
  const db = new DatabaseSync(DB, { readOnly: true });
  try {
    return db.prepare(sql).all(...a);
  } finally {
    db.close();
  }
};
const READ_ONLY = /^(SELECT|STORE|EXPUNGE|COPY|MOVE|DELETE|CREATE|RENAME|UID (STORE|COPY|MOVE|EXPUNGE))\b/i;

test('试一下（收信）：登录、收件箱最近 30 天几封、按 \\Sent \\Junk 找到已发送和垃圾邮件；发信只登录', async () => {
  const r = await arc.testMailbox(boxCfg());
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.imap, { ok: true, inbox: 3, sent: '[Gmail]/Sent Mail', junk: '[Gmail]/Spam' });
  assert.deepEqual(r.smtp, { ok: true });
  assert.ok(!imapSrv.commands.some((c) => READ_ONLY.test(c)), '只用 EXAMINE，不改信');
  assert.equal(smtpSrv.messages.length, 0);
  assert.ok(!smtpSrv.commands.some((c) => /^(MAIL|RCPT|DATA)/.test(c)));

  const bad = await arc.testMailbox(boxCfg({ password: 'nope-nope-nope' }));
  assert.equal(bad.ok, false);
  assert.equal(bad.imap.auth, true);
  assert.match(bad.imap.error, /登录被拒/);
  assert.match(bad.smtp.error, /发信登录被拒/);
  assert.ok(!JSON.stringify(bad).includes('nope-nope-nope'));
});

test('试一下（收信）：没标 \\Sent \\Junk 的按名字找，中文文件夹名也认；没有 AUTH=PLAIN 时用 LOGIN', async (t) => {
  const sent = imap.encodeMutf7('已发送');
  const junk = imap.encodeMutf7('垃圾邮件');
  const s = await fakeImap({
    user: 'kf@shop.cn', password: PASS, caps: 'IMAP4rev1',
    folders: [{ name: 'INBOX', messages: [{ uid: 1, raw: eml({ from: 'a@b.com', to: 'kf@shop.cn', subject: 'hi', id: '<x@b.com>' }) }] }, { name: 'Drafts' }, { name: sent }, { name: junk }],
  });
  t.after(() => s.close());
  const box = arc.normalizeMailbox({ address: 'kf@shop.cn', password: PASS, imap: { host: '127.0.0.1', port: s.port }, smtp: { host: '127.0.0.1', port: smtpSrv.port } });
  const r = await arc.testMailbox({ ...box, user: BOX });
  assert.equal(r.imap.ok, false, '登录名不对');
  const ok = await arc.testMailbox({ ...box, user: 'kf@shop.cn' });
  assert.deepEqual(ok.imap, { ok: true, inbox: 1, sent: '已发送', junk: '垃圾邮件' });
  assert.ok(s.commands.includes('LOGIN'));
  assert.ok(!s.commands.includes('AUTHENTICATE'));

  // AUTH=PLAIN 但没有 SASL-IR：等服务器的“+”再发
  const p = await fakeImap({ user: BOX, password: PASS, caps: 'IMAP4rev1 AUTH=PLAIN', folders: [{ name: 'INBOX' }] });
  t.after(() => p.close());
  const c = await imap.imapLogin({ host: '127.0.0.1', port: p.port, tls: true, user: BOX, password: PASS });
  await c.logout();
  assert.equal(p.state.logins, 1);
});

test('归档：第一次拉 90 天（更早的不拉），收件箱、已发送、垃圾邮件分开存；会话按 Message-ID 连起来；只读不改', async () => {
  const r = await arc.run({ config: { mailboxes: [boxCfg()] }, db: DB, now: NOW });
  assert.deepEqual(r, { sites: 1, rows: 5, failed: [], missing: [] });
  const msgs = rows('select id, folder, state, thread_id, unread, subject, body, from_addr, smtp_id from messages order by at');
  assert.equal(msgs.length, 5);
  assert.ok(!msgs.some((m) => m.subject === 'Very old'), '90 天以前的不拉');
  const by = Object.fromEntries(msgs.map((m) => [m.smtp_id, m]));
  // 方向和文件夹
  assert.equal(by[S1].folder, 'SENT');
  assert.equal(by[S1].state, 2);
  assert.equal(by[A1].state, 1);
  assert.equal(by['<w1@lottery.biz>'].folder, 'SPAM');
  // 未读：服务器上没 \Seen 的
  assert.equal(by[A1].unread, 0);
  assert.equal(by[A2].unread, 1);
  // GBK 的主题和正文
  assert.equal(by['<b1@qq.com>'].subject, '退款');
  assert.equal(by['<b1@qq.com>'].body, '你好，我要退款');
  // 会话：Amy 的三封（含我们的回信）一个编号，就是开头那封的
  assert.equal(by[A1].thread_id, tid(A1));
  assert.equal(by[S1].thread_id, tid(A1));
  assert.equal(by[A2].thread_id, tid(A1));
  assert.equal(by['<b1@qq.com>'].thread_id, tid('<b1@qq.com>'));
  // 每个文件夹拉到哪
  const f = Object.fromEntries(rows('select folder, name, uidvalidity, last_uid from imap_folders where box = ?', BOX).map((x) => [x.folder, x]));
  assert.deepEqual([f.INBOX.last_uid, f.SENT.last_uid, f.SPAM.last_uid], [4, 7, 3]);
  assert.equal(f.SENT.name, '[Gmail]/Sent Mail');
  const box = rows('select * from mailboxes where box = ?', BOX)[0];
  assert.equal(box.provider, 'imap');
  assert.equal(box.error, null);
  assert.deepEqual(JSON.parse(box.folders).map((x) => x.key), ['INBOX', 'SENT', 'SPAM']);
  // 只读：EXAMINE + BODY.PEEK，不碰“所有邮件”
  assert.ok(!imapSrv.commands.some((c) => READ_ONLY.test(c)));
  const fetches = imapSrv.commands.filter((c) => /^UID FETCH/.test(c));
  assert.ok(fetches.length && fetches.every((c) => c.includes('BODY.PEEK[]')));
  assert.ok(!imapSrv.commands.some((c) => c.includes('All Mail')));
  for (const f of [DB, `${DB}-wal`]) if (fs.existsSync(f)) assert.ok(!fs.readFileSync(f).includes(PASS), '归档里没有密码');
});

test('归档：再跑只拉新信；服务器上删掉的标成不在了，已读未读跟着变；会话编号不变', async () => {
  const before = imapSrv.commands.length;
  let r = await arc.run({ config: { mailboxes: [boxCfg()] }, db: DB, now: NOW });
  assert.equal(r.rows, 0);
  assert.ok(!imapSrv.commands.slice(before).some((c) => /^UID FETCH/.test(c)), '没有新信就不取信');

  const inbox = imapSrv.folder('INBOX');
  imapSrv.add('INBOX', { date: NOW - 1000, raw: eml({ from: 'carl@gmail.com', to: BOX, subject: 'Hello', id: '<c1@gmail.com>' }) });
  inbox.messages.find((m) => m.uid === 3).flags.add('\\Seen');
  inbox.messages.splice(inbox.messages.findIndex((m) => m.uid === 2), 1); // Amy 的第一封在服务器上删了
  const mark = imapSrv.commands.length;
  r = await arc.run({ config: { mailboxes: [boxCfg()] }, db: DB, now: NOW });
  assert.equal(r.rows, 1);
  const fetched = imapSrv.commands.slice(mark).filter((c) => /^UID FETCH/.test(c));
  assert.deepEqual(fetched.map((c) => c.split(' ')[2]), ['5'], '只取新来的那封');
  const by = Object.fromEntries(rows('select smtp_id, gone, unread, thread_id from messages').map((m) => [m.smtp_id, m]));
  assert.equal(by[A1].gone, 1);
  assert.equal(by[A2].unread, 0);
  assert.equal(by['<c1@gmail.com>'].gone, 0);
  assert.equal(by[A2].thread_id, tid(A1));
});

test('归档：服务器重排了编号（UIDVALIDITY 变了）就重拉这个文件夹；开头那封没了会话编号也不变', async () => {
  const inbox = imapSrv.folder('INBOX');
  inbox.uidvalidity = 2;
  inbox.messages.forEach((m, i) => {
    m.uid = i + 1;
  });
  inbox.uidnext = inbox.messages.length + 1;
  const r = await arc.run({ config: { mailboxes: [boxCfg()] }, db: DB, now: NOW });
  assert.equal(r.rows, 3, '90 天里还在的 3 封重新拉');
  const ids = rows("select id, smtp_id, thread_id from messages where folder = 'INBOX'");
  assert.ok(ids.every((m) => m.id.startsWith('INBOX-2-')), '旧编号的都清掉了');
  assert.equal(ids.find((m) => m.smtp_id === A2).thread_id, tid(A1));
  assert.equal(rows('select last_uid, uidvalidity from imap_folders where box = ? and folder = ?', BOX, 'INBOX')[0].uidvalidity, 2);
});

test('归档：密码不对记进邮箱的报错（不带密码）；另一个归档在跑就跳过', async () => {
  const wrong = ['bad', 'pass', 'word', '991'].join('-');
  const r = await arc.run({ config: { mailboxes: [boxCfg({ password: wrong })] }, db: DB, now: NOW });
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].site, BOX);
  assert.match(r.failed[0].error, /登录被拒/);
  assert.ok(!JSON.stringify(r).includes(wrong));
  assert.match(rows('select error from mailboxes where box = ?', BOX)[0].error, /登录被拒/);

  fs.writeFileSync(`${DB}.imap.lock`, String(process.ppid));
  try {
    assert.equal((await arc.run({ config: { mailboxes: [boxCfg()] }, db: DB, now: NOW })).skipped, true);
  } finally {
    fs.rmSync(`${DB}.imap.lock`, { force: true });
  }
  await arc.run({ config: { mailboxes: [boxCfg()] }, db: DB, now: NOW });
  assert.equal(rows('select error from mailboxes where box = ?', BOX)[0].error, null, '下次拉成了报错就清掉');
});

// ---------- 客服邮件页：读归档、回信 ----------

const cm = await import('../src/connect-mail.mjs');
const mm = await import('../src/mail.mjs');
const ms = await import('../src/mail-send.mjs');

test('客服邮件页：IMAP 的邮箱照常列出来，垃圾邮件单独一栏', async () => {
  assert.equal(files.mailSource().from, 'own');
  assert.equal(mm.mailFile(), DB);
  const all = await mm.mailList({ view: 'all' });
  const b = all.boxes.find((x) => x.box === BOX);
  assert.equal(b.provider, 'imap');
  const amy = all.threads.find((x) => x.thread === tid(A1));
  assert.equal(amy.status, 'pending', '客户最后一封晚于我们的回信');
  const spam = await mm.mailList({ view: 'spam' });
  assert.deepEqual(spam.threads.map((x) => x.subject), ['You won']);
  const d = await mm.mailThread({ box: BOX, thread: tid(A1) });
  assert.equal(d.provider, 'imap');
  assert.equal(d.messages.length, 2, '删掉的那封不显示');
});

test('回信（IMAP 邮箱）：要确认、收件人要对得上；点两下只发一封；接在会话里；没自动放进已发送的放一份', async () => {
  cm.saveMailbox({ address: BOX, name: 'Acme Support', preset: 'other', password: PASS, imap: { host: '127.0.0.1', port: imapSrv.port }, smtp: { host: '127.0.0.1', port: smtpSrv.port } });
  assert.equal(cm.mailboxConfig(BOX).sent_copy, 'auto');
  const ok = { box: BOX, thread: tid(A1), text: 'Hi Amy,\n\nRefunded today.', to: 'amy@gmail.com', dedupe: 'imap-key-0001', confirm: true };
  await assert.rejects(ms.mailSend({ ...ok, confirm: false }), /确认发送/);
  await assert.rejects(ms.mailSend({ ...ok, to: 'other@gmail.com' }), (e) => e.status === 409);
  assert.equal(smtpSrv.messages.length, 0);

  const sentBox = imapSrv.folder('[Gmail]/Sent Mail');
  const n0 = sentBox.messages.length;
  const [r1, r2] = await Promise.all([ms.mailSend(ok), ms.mailSend(ok)]);
  assert.deepEqual(r1, r2);
  assert.equal(smtpSrv.messages.length, 1, '同一个去重键只发一封');
  assert.equal(r1.message_id, '<jr-imap-key-0001@acme-shop.com>');
  const m = smtpSrv.messages[0];
  assert.equal(m.from, BOX);
  assert.deepEqual(m.to, ['amy@gmail.com']);
  assert.match(m.data, /^In-Reply-To: <a2@gmail\.com>$/m);
  assert.match(m.data, /^References: <s1@acme-shop\.com> <a2@gmail\.com>$/m);
  assert.match(m.data, /^Message-ID: <jr-imap-key-0001@acme-shop\.com>$/m);
  assert.match(m.data, /^Subject: Re: Refund please$/m);
  // 放进“已发送”一份（APPEND），不重复放
  assert.equal(sentBox.messages.length, n0 + 1);
  assert.ok(imapSrv.commands.some((c) => c.startsWith('APPEND "[Gmail]/Sent Mail" (\\Seen)')));

  // 发信记录：不记正文
  const log = fs.readFileSync(path.join(DATA, 'state', 'mail-sent.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(log.at(-1).provider, 'imap');
  assert.equal(log.at(-1).message_id, r1.message_id);
  assert.ok(!JSON.stringify(log).includes('Refunded'));
  assert.equal((await mm.mailThread({ box: BOX, thread: tid(A1) })).status, 'replied');

  // 服务重启后（新的模块，没有内存里的记录）同一份回信再点一次：按发信记录认出来，不再发
  const fresh = await import('../src/mail-send.mjs?restart');
  assert.deepEqual(await fresh.mailSend(ok), r1);
  assert.equal(smtpSrv.messages.length, 1);

  // 下次同步：已发送里那封接进同一个会话
  await arc.run({ db: DB, now: Date.now() });
  const sent = rows('select folder, state, thread_id from messages where smtp_id = ?', r1.message_id);
  assert.deepEqual(sent.map((x) => [x.folder, x.state, x.thread_id]), [['SENT', 2, tid(A1)]]);
});

test('回信（IMAP 邮箱）：服务器自己放进已发送的不再放；密码不对给中文原因（不带密码），叫人去重新填', async () => {
  const sentBox = imapSrv.folder('[Gmail]/Sent Mail');
  const cfgFile = files.KEYS.mail;
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  // 像 Gmail 那样：发出去的信服务器自己放进“已发送”
  smtpSrv.hooks.onMessage = (msg) => imapSrv.add('[Gmail]/Sent Mail', { raw: Buffer.from(msg.data, 'latin1'), flags: ['\\Seen'] });
  const appends = () => imapSrv.commands.filter((c) => c.startsWith('APPEND')).length;
  const a0 = appends();
  const n0 = sentBox.messages.length;
  const bob = { box: BOX, thread: tid('<b1@qq.com>'), text: '收到，马上处理。', to: 'bob@qq.com', dedupe: 'imap-key-0002', confirm: true };
  await ms.mailSend(bob);
  assert.equal(appends(), a0, '已发送里已经有了，不再放');
  assert.equal(sentBox.messages.length, n0 + 1);

  // sent_copy 是 server（Gmail、Zoho）：连看都不看
  fs.writeFileSync(cfgFile, JSON.stringify({ mailboxes: cfg.mailboxes.map((b) => ({ ...b, sent_copy: 'server' })) }));
  smtpSrv.hooks.onMessage = null;
  const examines = imapSrv.commands.length;
  await ms.mailSend({ ...bob, dedupe: 'imap-key-0003', text: 'Done.' });
  assert.equal(smtpSrv.messages.length, 3);
  assert.equal(imapSrv.commands.length, examines, '没连收信服务器');

  const wrong = ['changed', 'pass', '4471'].join('-');
  fs.writeFileSync(cfgFile, JSON.stringify({ mailboxes: cfg.mailboxes.map((b) => ({ ...b, password: wrong })) }));
  const e = await ms.mailSend({ ...bob, dedupe: 'imap-key-0004', text: 'Again' }).catch((x) => x);
  assert.equal(e.status, 502);
  assert.match(e.message, /发信登录被拒.*重新填密码/);
  assert.ok(!e.message.includes(wrong));
  assert.equal(smtpSrv.messages.length, 3);
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
});
