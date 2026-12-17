// 客服邮件（src/mail.mjs）：拆引用、认分类、按会话算待回复 / 推销 / 已回复 / 不用回 / 垃圾邮件，
// 并回单独成会话的回信、群发的推销，“处理完了”和“是不是推销”记在本机，和 /api/mail/* 接口。
// 全用临时目录：自己建的 SQLite 归档（JOT_MAIL_DB，表和 ~/.config/feishu-mail/mail-archive.mjs 一样）、
// 假档案（JOT_SITES）、假归档脚本（JOT_MAIL_ARCHIVE），不读 ~/.config，也不连飞书。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-mail-')));
const AI = path.join(tmp, 'aicoding');
const DATA = path.join(tmp, 'data');
const DB = path.join(tmp, 'mail.sqlite');
const SITES = path.join(tmp, 'sites.json');
const ARCHIVE = path.join(tmp, 'mail-archive.mjs');
const RAN = path.join(tmp, 'archive-ran');
process.env.JOT_DATA = DATA;
process.env.JOT_AICODING = AI;
process.env.JOT_SITES = SITES;
process.env.JOT_MAIL_DB = DB;
process.env.JOT_MAIL_ARCHIVE = ARCHIVE;
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

fs.mkdirSync(AI, { recursive: true });
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ projects: [] }));
// a.com 搬过家，老域名 old-a.com 是别名；b.com 暂停了
fs.writeFileSync(SITES, JSON.stringify({ sites: [
  { domain: 'a.com', status: 'live', project: null, aliases: ['old-a.com'] },
  { domain: 'b.com', status: 'paused', project: null },
] }));
fs.writeFileSync(ARCHIVE, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(RAN)}, 'ok');\n`);

const { DatabaseSync } = await import('node:sqlite');
const db = new DatabaseSync(DB);
db.exec(`
  create table mailboxes (box text primary key, name text, folders text, synced_at text, error text, gone integer default 0);
  create table messages (
    box text not null, id text not null, thread_id text, folder text, state integer, at integer,
    from_addr text, from_name text, to_json text, cc_json text, reply_to text,
    subject text, body text, body_len integer, attachments text, labels text,
    smtp_id text, in_reply_to text, risk integer default 0,
    unread integer default 0, gone integer default 0, fetched_at text, quote_at integer, body_v integer default 2,
    primary key (box, id)
  );
  create table runs (id integer primary key, started_at text, finished_at text, boxes integer, fetched integer, error text);
`);
const A = 'support@a.com';
const B = 'support@b.com';
db.prepare('insert into mailboxes (box, name, synced_at) values (?, ?, ?)').run(A, 'A Site', '2026-11-27T10:00:00.000Z');
db.prepare('insert into mailboxes (box, name, synced_at) values (?, ?, ?)').run(B, 'B Site', '2026-11-27T10:00:00.000Z');
db.prepare("insert into runs (started_at, finished_at, boxes, fetched) values ('2026-11-27T10:00:00Z', '2026-11-27T10:01:00Z', 2, 3)").run();

const T0 = Date.UTC(2026, 10, 20, 8);
const H = 3600_000;
const ins = db.prepare(`insert into messages (box, id, thread_id, folder, state, at, from_addr, from_name, to_json, cc_json, subject, body, body_len, attachments, unread, quote_at)
  values (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?)`);
function mail({ box = A, id, thread = id, folder = 'INBOX', out = false, at, from, name = '', to, subject, body = '', quote = null, unread = 0, atts = [] }) {
  const sender = out ? box : from;
  const rcpt = out ? to : box;
  ins.run(box, id, thread, out ? 'SENT' : folder, out ? 2 : 1, at, sender, name, JSON.stringify([{ addr: rcpt, name: '' }]),
    subject, body, body.length, JSON.stringify(atts), unread, quote);
}

// 1 退款：客户来信，没回 → 待回复，未读，带一个附件
mail({ id: 'r1', at: T0, from: 'alice@gmail.com', name: 'Alice', subject: 'Refund request', body: 'Please refund my order 123.', unread: 1, atts: [{ name: 'shot.png', inline: false }, { name: 'logo.png', inline: true }] });
// 2 删号：来信 → 我们回了（同一个会话）→ 已回复
mail({ id: 'd1', thread: 'td', at: T0 + H, from: 'bob@gmail.com', subject: 'Delete my account', body: 'please delete my account' });
mail({ id: 'd2', thread: 'td', out: true, at: T0 + 2 * H, to: 'bob@gmail.com', subject: 'Re: Delete my account', body: 'Done.\n\nOn Fri, Nov 20, 2026 at 9:00 AM Bob <\nbob@gmail.com> wrote:\n> please delete my account' });
// 3 回过之后客户只说了句谢谢 → 已回复
mail({ id: 'k1', thread: 'tk', at: T0, from: 'carol@gmail.com', subject: 'Credits missing', body: 'My credits are missing' });
mail({ id: 'k2', thread: 'tk', out: true, at: T0 + H, to: 'carol@gmail.com', subject: 'Re: Credits missing', body: 'Fixed' });
mail({ id: 'k3', thread: 'tk', at: T0 + 2 * H, from: 'carol@gmail.com', subject: 'Re: Credits missing', body: 'It worked, thank you!\n\nFixed', quote: 23 });
// 4 飞书把我们的回信单独放了一个会话：主题 Re: 原主题、发给同一个人 → 并进去，算已回复
mail({ id: 'm1', thread: 'tm', at: T0, from: 'dave@gmail.com', subject: 'Login problem', body: "I can't log in" });
mail({ id: 'm2', thread: 'tm-reply', out: true, at: T0 + H, to: 'dave@gmail.com', subject: '回复：Login problem', body: 'Try again now' });
// 5 我们主动发的通知（不是回信）：不并、算已回复
mail({ id: 'n1', thread: 'tn', out: true, at: T0, to: 'dave@gmail.com', subject: 'We moved', body: 'New address' });
// 6 推销：主题就是推销 → 推销，不算待回复（正文里写了 refund 也是推销）
mail({ id: 'p1', at: T0 + 3 * H, from: 'seo@linkfarm.io', subject: 'Guest post opportunity DR 70', body: 'Full refund if the link is removed.' });
// 7 群发：同一个公司域名给两个邮箱发，认不出类别 → 推销
mail({ id: 'g1', at: T0 + 4 * H, from: 'hi@launchy.co', subject: 'Hello A', body: 'Just saying hi' });
mail({ box: B, id: 'g2', at: T0 + 4 * H, from: 'team@launchy.co', subject: 'Hello B', body: 'Just saying hi' });
// 8 不用回：no-reply、自己的老域名、验证码、自动回复
mail({ id: 'a1', at: T0, from: 'no-reply@service.com', subject: 'Your weekly report', body: 'stats' });
mail({ id: 'a2', at: T0, from: 'support@old-a.com', subject: 'We moved to a.com', body: 'hello users' });
mail({ id: 'a3', at: T0, from: 'auth@vendor.ai', subject: 'Your verification code: 765697', body: 'code' });
mail({ id: 'a4', at: T0, from: 'x@qq.com', subject: '自动回复: 登录验证码：024196', body: '' });
// 9 垃圾邮件文件夹里的
mail({ id: 's1', folder: 'SPAM', at: T0 + 5 * H, from: 'win@lottery.biz', subject: 'You won', body: 'claim now' });
// 10 B 站：付款，带控制字符和反转字符；正文按位置拆出引用
mail({ box: B, id: 'b1', at: T0 + 6 * H, from: 'erin@outlook.com', name: 'Er‮in', subject: 'Charged twice\u0007', body: 'I was charged twice for my subscription.\n\nFrom: B Site <support@b.com>\nSent: Monday\nOld text', quote: 42 });
// 11 韩文的退款，德文的取消订阅
mail({ id: 'i1', at: T0 + 7 * H, from: 'kim@naver.com', subject: '나노바나나 환불 요청', body: '환불 부탁드립니다' });
mail({ id: 'i2', at: T0 + 7 * H, from: 'hans@gmx.de', subject: 'Kündigung des Abonnements', body: 'Bitte kündigen' });
// 12 推销跟进：第一封就是推销，同一个人后面单开会话的跟进信（自己看不出是推销）也算推销
mail({ id: 'f1', at: T0 + 8 * H, from: 'cj@pitchkit.io', subject: 'Quick question on A', body: 'We just launched on Product Hunt today.' });
mail({ id: 'f2', at: T0 + 9 * H, from: 'cj@pitchkit.io', subject: 'Re: Quick question on A', body: 'Any thoughts?' });
// 13 第一封只写了 hii，后面才推销 → 推销
mail({ id: 'h1', thread: 'th', at: T0 + 8 * H, from: 'ella.seo@gmail.com', subject: '', body: 'hii' });
mail({ id: 'h2', thread: 'th', at: T0 + 9 * H, from: 'ella.seo@gmail.com', subject: 'Re:', body: 'Please check our sites: technology.org DR 72, traffic 204K' });
db.close();

const mail_ = await import('../src/mail.mjs');
const { categorize, mailCounts, mailList, mailSync, mailThread, setMailDone, setMailKind, splitQuoted } = mail_;

test('拆引用：归档给的位置优先，纯文本按“On … wrote:”（折成两行也认）、“名字 <地址> schrieb”、From/Sent 块认', () => {
  assert.deepEqual(splitQuoted('Thanks!\n\nquoted part', 9), { main: 'Thanks!', quoted: 'quoted part' });
  assert.equal(splitQuoted('Ok\nOn Mon, Jul 20, 2026 at 8:38 AM Site <\nsupport@x.com> wrote:\nold').main, 'Ok');
  assert.equal(splitQuoted('Danke\nSite <support@x.com> schrieb am Di. 6. Okt. 2026 um 19:38:\nalt').main, 'Danke');
  assert.equal(splitQuoted('收到\n发件人： a@b.com\n时间： 2026年5月13日\n主题： x').main, '收到');
  assert.equal(splitQuoted('Hi\nFrom: Site <s@x.com>\nDate: Thursday\nTo: me').main, 'Hi');
  assert.equal(splitQuoted('No quote here').quoted, '');
  // 位置是 0：整封都是引用（转发）
  assert.deepEqual(splitQuoted('fwd body', 0), { main: '', quoted: 'fwd body' });
});

test('认分类：主题里的删号、退款最先；主题像推销就是推销；正文里要退款比主题的“收据”优先', () => {
  assert.equal(categorize('Delete my account', ''), 'delete');
  assert.equal(categorize('Guest post opportunity', 'refund guaranteed'), 'promo');
  assert.equal(categorize('Your receipt from X #123', 'Please refund me'), 'refund');
  assert.equal(categorize('Your receipt from X #123', 'Thanks'), 'billing');
  assert.equal(categorize('Help', 'The generation failed with an error'), 'bug');
  assert.equal(categorize('Hello', 'Just saying hi'), 'other');
  assert.equal(categorize("I'd like to ask a quick question about your website", ''), 'promo');
  assert.equal(categorize('나노바나나 환불 요청', ''), 'refund');
  assert.equal(categorize('Kündigung des Abonnements', ''), 'billing');
  // 引用里的字不算：只看新写的部分
  assert.equal(categorize('Re: hi', 'thanks\n> please refund', null), 'other');
  // 群发工具在信尾加的 Unsubscribe 不算客户要退订；正文里说要退订的照样算付款
  assert.equal(categorize('Hi', 'Any thoughts? CJ\nUnsubscribe'), 'other');
  assert.equal(categorize('Hi', 'Please unsubscribe me from the Pro plan'), 'billing');
  assert.equal(categorize('Re: hi', 'Last one from me. Should I stop reaching out?'), 'promo');
});

test('会话列表：各种状态、并回信、群发推销、邮箱上的数', async () => {
  const d = await mailList({ view: 'all', limit: 100 });
  assert.equal(d.available, true);
  const by = Object.fromEntries(d.threads.map((t) => [t.thread, t]));
  assert.equal(by.r1.status, 'pending');
  assert.equal(by.r1.cat, 'refund');
  assert.equal(by.r1.unread, true);
  assert.equal(by.r1.attachments, 1, '内嵌图片不算附件');
  assert.equal(by.td.status, 'replied');
  assert.equal(by.td.count, 2);
  assert.equal(by.tk.status, 'replied', '回过之后只说谢谢的不用再回');
  assert.equal(by.tm.status, 'replied', '单独成会话的回信并进来了');
  assert.equal(by.tm.count, 2);
  assert.equal(by['tm-reply'], undefined);
  assert.equal(by.tn.status, 'replied', '主动发的通知不并');
  assert.equal(by.p1.status, 'promo');
  assert.equal(by.g1.status, 'promo', '同一个公司域名给两个邮箱发信是群发');
  assert.equal(by.f2.status, 'promo', '推销的人单开会话发的跟进信也算推销');
  assert.equal(by.th.status, 'promo', '第一封只写 hii、后面才推销的会话');
  for (const id of ['a1', 'a2', 'a3', 'a4']) assert.equal(by[id].status, 'auto', id);
  assert.equal(by.s1, undefined, '“全部”里不放垃圾邮件');
  assert.equal(by.i1.cat, 'refund');
  assert.equal(by.i2.cat, 'billing');
  // 控制字符、反转字符去掉了；主题去掉 Re:
  const b1 = d.threads.find((t) => t.box === B && t.thread === 'b1');
  assert.equal(b1.subject, 'Charged twice');
  assert.equal(b1.from.name, 'Erin');
  assert.equal(by.td.subject, 'Delete my account');

  assert.deepEqual(d.counts, { pending: 4, promo: 6, replied: 8, spam: 1, all: 18 });
  const a = d.boxes.find((x) => x.box === A);
  const b = d.boxes.find((x) => x.box === B);
  assert.equal(a.pending, 3);
  assert.equal(a.promo, 5);
  assert.equal(a.spam, 1);
  assert.equal(b.pending, 1);
  assert.equal(b.paused, true, '站点档案里暂停了');
  assert.equal(d.boxes[0].box, A, '暂停的站排后面');

  const pend = await mailList({ view: 'pending' });
  assert.deepEqual(pend.threads.map((t) => t.thread).sort(), ['b1', 'i1', 'i2', 'r1']);
  assert.equal(pend.total, 4);
  assert.equal(pend.cats.refund, 2);
  assert.equal((await mailList({ view: 'pending', cat: 'refund' })).total, 2);
  assert.equal((await mailList({ view: 'pending', box: B })).total, 1);
  assert.equal((await mailList({ view: 'all', q: 'charged twice' })).total, 1);
  assert.equal((await mailList({ view: 'spam' })).threads[0].thread, 's1');
  assert.equal((await mailCounts()).pending, 4);
  await assert.rejects(mailList({ view: 'nope' }), (e) => e.status === 400);
  await assert.rejects(mailList({ box: 'x@y.com' }), (e) => e.status === 404);
});

test('读一个会话：并进来的回信也在，正文拆好、去掉怪字符；没有的会话 404', async () => {
  const t = await mailThread({ box: A, thread: 'tm' });
  assert.deepEqual(t.messages.map((m) => [m.id, m.out]), [['m1', false], ['m2', true]]);
  assert.equal(t.status, 'replied');
  const d = await mailThread({ box: A, thread: 'td' });
  assert.equal(d.messages[1].main, 'Done.');
  assert.match(d.messages[1].quoted, /^On Fri/);
  const b = await mailThread({ box: B, thread: 'b1' });
  assert.equal(b.messages[0].main, 'I was charged twice for my subscription.');
  assert.match(b.messages[0].quoted, /^From: B Site/);
  assert.equal(b.messages[0].from.name, 'Erin');
  assert.equal(b.box_name, 'B Site');
  const r = await mailThread({ box: A, thread: 'r1' });
  assert.deepEqual(r.messages[0].attachments.map((x) => x.name), ['shot.png', 'logo.png']);
  await assert.rejects(mailThread({ box: A, thread: 'nope' }), (e) => e.status === 404);
  await assert.rejects(mailThread({ box: '', thread: 'r1' }), (e) => e.status === 400);
});

test('处理完了 / 是不是推销：记在本机；客户再来信又算待回复', async () => {
  assert.equal((await setMailDone({ box: A, thread: 'r1' })).status, 'done');
  assert.equal((await mailCounts()).pending, 3);
  const saved = JSON.parse(fs.readFileSync(path.join(DATA, 'state', 'mail.json'), 'utf8'));
  assert.equal(saved.done[`${A}|r1`].upto, T0);
  assert.equal((await mailThread({ box: A, thread: 'r1' })).status, 'done');

  // 推销认错了：改成客户 → 待回复；客户的信改成推销 → 推销
  assert.equal((await setMailKind({ box: A, thread: 'p1', kind: 'customer' })).status, 'pending');
  assert.equal((await setMailKind({ box: A, thread: 'i2', kind: 'promo' })).status, 'promo');
  assert.equal((await mailList({ view: 'promo' })).threads.some((t) => t.thread === 'i2' && t.kind === 'promo'), true);
  assert.equal((await setMailKind({ box: A, thread: 'i2', kind: null })).status, 'pending');
  await assert.rejects(setMailKind({ box: A, thread: 'p1', kind: 'bad' }), (e) => e.status === 400);

  // 客户又来信了（归档文件变了，缓存会重读）
  const w = new DatabaseSync(DB);
  w.prepare(`insert into messages (box, id, thread_id, folder, state, at, from_addr, to_json, subject, body, body_len)
    values (?, 'r2', 'r1', 'INBOX', 1, ?, 'alice@gmail.com', '[]', 'Re: Refund request', 'Any update?', 11)`).run(A, T0 + 9 * H);
  w.close();
  assert.equal((await mailThread({ box: A, thread: 'r1' })).status, 'pending');
  assert.equal((await setMailDone({ box: A, thread: 'r1', done: false })).status, 'pending');
  await assert.rejects(setMailDone({ box: A, thread: 'nope' }), (e) => e.status === 404);
});

test('立即同步：跑归档脚本，跑完回调', async () => {
  await new Promise((resolve, reject) => {
    const r = mailSync({ onDone: resolve });
    assert.deepEqual(r, { started: true, running: true });
    setTimeout(() => reject(new Error('归档脚本没跑完')), 5000);
  });
  assert.equal(fs.readFileSync(RAN, 'utf8'), 'ok');
});

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

test('接口：/api/mail、/thread、/done、/kind，总览里有待回复的数；没指定归档时什么都不读', async (t) => {
  const port = await freePort();
  const base = `http://localhost:${port}`;
  const data = path.join(tmp, 'server-data');
  fs.mkdirSync(data, { recursive: true });
  fs.copyFileSync(path.join(DATA, 'config.json'), path.join(data, 'config.json'));
  const server = spawn(process.execPath, ['src/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, JOT_PORT: String(port), JOT_DATA: data, JOT_AICODING: AI, JOT_SITES: SITES, JOT_MAIL_DB: DB, JOT_MAIL_ARCHIVE: ARCHIVE, JOT_BUTLER: path.join(tmp, 'butler'), JOT_CLAUDE_DIR: path.join(tmp, 'claude'), JOT_CODEX_HOME: path.join(tmp, 'no-codex') },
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
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/overview`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const call = async (url, body) => {
    const res = await fetch(base + url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    return { status: res.status, body: await res.json() };
  };
  const list = await call('/api/mail?view=pending');
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 4, '换了一个数据目录：上一个测试点的“是推销 / 不是推销”不在这里');
  assert.equal((await call('/api/overview')).body.mail.pending, 4);
  const th = await call(`/api/mail/thread?box=${encodeURIComponent(A)}&thread=tm`);
  assert.equal(th.body.messages.length, 2);
  assert.equal((await call('/api/mail/done', { box: A, thread: 'r1' })).body.status, 'done');
  assert.equal((await call('/api/mail/kind', { box: A, thread: 'i1', kind: 'promo' })).body.status, 'promo');
  assert.equal((await call('/api/overview')).body.mail.pending, 2);
  assert.equal((await call('/api/mail?view=bad')).status, 400);
  assert.equal((await call(`/api/mail/thread?box=${encodeURIComponent(A)}&thread=nope`)).status, 404);
});

test('测试数据目录下没指定 JOT_MAIL_DB：不读真实归档', async () => {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', "const m = await import('./src/mail.mjs'); console.log(JSON.stringify(await m.mailList()))"], {
    cwd: ROOT,
    env: { ...process.env, JOT_MAIL_DB: '', JOT_MAIL_ARCHIVE: '', JOT_DATA: path.join(tmp, 'other') },
    encoding: 'utf8',
  });
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.equal(out.available, false);
});
