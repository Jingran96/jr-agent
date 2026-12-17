#!/usr/bin/env node
/**
 * 客服邮件本地归档（IMAP，只读）
 *
 * 把“接数据”页填的几个客服邮箱的信存进本地 SQLite，jr-agent 的“客服邮件”页读这个归档（src/mail.mjs）。
 * 用的是邮箱通用的 IMAP：Gmail、Zoho、飞书邮箱、腾讯企业邮……都一样，登录用各家的“应用专用密码”。
 *
 * - 邮箱配置：data/connect/mail.json（“接数据”页写的，只有自己能读），密码只读不输出，报错里也会抹掉
 * - 每个邮箱存三个文件夹：收件箱（INBOX）、已发送（SENT）、垃圾邮件（SPAM）。
 *   已发送、垃圾邮件按服务器标的 \Sent \Junk 找，没标的按常见名字找（Sent、已发送、Spam、垃圾邮件……）
 * - 只读：文件夹用 EXAMINE 打开，取信用 BODY.PEEK，不会把信标成已读，不删不移
 * - 第一次往前拉 90 天，之后只拉新来的（按 UID）；服务器把文件夹重新编号了（UIDVALIDITY 变了）就重拉这个文件夹
 * - 会话：按 Message-ID / In-Reply-To / References 连起来，编号取这一串开头那封信的 Message-ID，下次同步、重拉编号都不变
 * - 方向：已发送里的、发件人是这个邮箱的算“发出”，别的算“收到”；垃圾邮件文件夹里的算垃圾邮件
 * - jr-agent 开着时每 10 分钟跑一次；同一时间只跑一个（数据库旁边的 .imap.lock 文件）
 *
 * 用法：
 *   node connectors/mail-archive.mjs                 拉全部邮箱
 *   node connectors/mail-archive.mjs --box a@b.com   只拉一个邮箱
 *   node connectors/mail-archive.mjs --check         只试登录、看收件箱最近 30 天几封、找没找到已发送和垃圾邮件（不写归档，不发信）
 *   node connectors/mail-archive.mjs --summary       每个邮箱存了多少封
 *   加 --json：最后一行输出一个 JSON 小结，过程写到 stderr（jr-agent 自己调用时用）
 *   --key 文件  邮箱配置（默认 data/connect/mail.json）
 *   --db 文件   归档（默认 JOT_MAIL_DB，再默认 data/archive/mail.sqlite）
 *   --days N    第一次往前拉几天（默认 90）
 *
 * 表（和飞书、Zoho 的归档同一套，客服邮件页不用分开读）：
 *   mailboxes    每个邮箱：名字、同步时间、报错、provider = 'imap'
 *   messages     每封信：文件夹、方向、时间、发件人、收件人、主题、正文（只存文字，最多 6 万字）、附件名、会话编号
 *   imap_folders 每个邮箱的每个文件夹：服务器上的名字、UIDVALIDITY、拉到哪个 UID
 *   runs         每次跑的记录和报错
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { KEYS, OWN } from '../src/connect-files.mjs';
import { cliOptions, openArchive, takeLock } from './lib.mjs';
import { imapDate, imapLogin, scrub, MailNetError } from './imap.mjs';
import { msgIds, parseMessage } from './mime.mjs';
import { smtpCheck } from './smtp.mjs';

export class MailArchiveError extends Error {}
const fail = (m) => {
  throw new MailArchiveError(m);
};

export const configFile = () => KEYS.mail;
export const dbFile = () => process.env.JOT_MAIL_DB || OWN.mail;

const DAY = 86_400_000;
const BATCH = 10;
const MAX_FETCH = 2_000_000; // 一封信最多取前 2 MB（文字都在前面，大附件后面的不要）
const BODY_V = 1;
const ADDR = /^[^\s@<>()",;:\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$|^localhost$|^127\.0\.0\.1$/i;

// ---------- 配置 ----------

function server(s, what, defPort, defTls) {
  const host = String(s?.host || '').trim().toLowerCase();
  if (!HOST.test(host)) fail(`${what}服务器地址不对`);
  const port = Number(s?.port || defPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`${what}端口不对`);
  // tls：true 直接加密（993 / 465），false 先连上再 STARTTLS（143 / 587）。不加密的连接不支持
  const secure = s?.tls === undefined ? defTls(port) : s.tls !== false && s.tls !== 'starttls';
  return { host, port, tls: secure };
}

/** 一个邮箱的配置，检查过、去掉多余的字段 */
export function normalizeMailbox(raw = {}) {
  const address = String(raw.address || '').trim().toLowerCase();
  if (!ADDR.test(address)) fail('邮箱地址不对');
  const user = String(raw.user || address).trim();
  if (!user || user.length > 200 || /[\r\n]/.test(user)) fail('登录名不对');
  const password = String(raw.password ?? '');
  if (/[\r\n]/.test(password) || password.length > 300) fail('密码不对');
  return {
    address,
    name: String(raw.name || '').trim().slice(0, 80),
    site: String(raw.site || '').trim().toLowerCase().slice(0, 120),
    preset: String(raw.preset || 'other').replace(/[^a-z0-9-]/gi, '').slice(0, 20) || 'other',
    imap: server(raw.imap, '收信（IMAP）', 993, (p) => p !== 143),
    smtp: server(raw.smtp, '发信（SMTP）', 465, (p) => p !== 587 && p !== 25),
    user,
    password,
    // 发出去的信谁放进“已发送”：server = 服务器自己放（Gmail、Zoho）；auto = 没放的话 jr-agent 放一份
    sent_copy: raw.sent_copy === 'server' ? 'server' : 'auto',
  };
}

/** 读邮箱配置：{ mailboxes: [...] }；没有文件返回空列表 */
export function readMailConfig(file = configFile()) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return { mailboxes: [] };
    fail(`读不了邮箱配置 ${path.basename(file)}：不是合法的 JSON`);
  }
  const out = [];
  for (const b of Array.isArray(raw?.mailboxes) ? raw.mailboxes : []) {
    try {
      const n = normalizeMailbox(b);
      if (!out.some((x) => x.address === n.address)) out.push(n);
    } catch {}
  }
  return { mailboxes: out };
}

const loginOf = (b, which) => ({ ...b[which], user: b.user, password: b.password });

// ---------- 试一下 ----------

/**
 * 试一个邮箱：收信登录、收件箱最近 30 天几封、找没找到已发送和垃圾邮件；发信只登录（EHLO + AUTH）就退出，不发信。
 * 返回 { ok, imap: { ok, error, inbox, sent, junk }, smtp: { ok, error } }
 */
export async function testMailbox(box, { days = 30, now = Date.now() } = {}) {
  const secrets = [box.password, box.user];
  const imap = (async () => {
    const c = await imapLogin(loginOf(box, 'imap'), { timeout: 30_000 });
    try {
      const f = await c.folders();
      await c.examine(f.inbox);
      const recent = await c.search(`SINCE ${imapDate(now - days * DAY)}`);
      const label = (name) => (name ? f.all.find((x) => x.name === name)?.label || name : null);
      return { ok: true, inbox: recent.length, sent: label(f.sent), junk: label(f.junk) };
    } finally {
      await c.logout();
    }
  })().catch((e) => ({ ok: false, error: scrub(e.message, secrets).slice(0, 300), auth: Boolean(e.auth) }));
  const smtp = smtpCheck(loginOf(box, 'smtp'))
    .then(() => ({ ok: true }))
    .catch((e) => ({ ok: false, error: scrub(e.message, secrets).slice(0, 300), auth: Boolean(e.auth) }));
  const [i, s] = await Promise.all([imap, smtp]);
  return { ok: i.ok && s.ok, imap: i, smtp: s };
}

// ---------- 发出去的信放进“已发送” ----------

/**
 * 用 SMTP 发的信，有的邮箱不会自己放进“已发送”。等几秒看“已发送”里有没有这封（按 Message-ID 找），没有就放一份。
 * 返回 { saved, reason }
 */
export async function saveSentCopy(b, eml, messageId, { wait = 3000 } = {}) {
  if (wait) await new Promise((r) => setTimeout(r, wait));
  const c = await imapLogin(loginOf(b, 'imap'), { timeout: 20_000 });
  try {
    const f = await c.folders();
    if (!f.sent) return { saved: false, reason: '没找到“已发送”文件夹' };
    await c.examine(f.sent);
    const id = String(messageId || '').replace(/["\\\r\n]/g, '');
    if (id && (await c.search(`HEADER Message-ID "${id}"`)).length) return { saved: false, reason: '服务器已经放了' };
    await c.append(f.sent, eml, ['\\Seen']);
    return { saved: true };
  } finally {
    await c.logout();
  }
}

// ---------- 归档 ----------

const SCHEMA = `
  pragma journal_mode = wal;
  pragma busy_timeout = 15000;
  create table if not exists mailboxes (
    box text primary key, name text, folders text, synced_at text, error text, gone integer default 0
  );
  create table if not exists messages (
    box text not null, id text not null,
    thread_id text, folder text, state integer, at integer,
    from_addr text, from_name text, to_json text, cc_json text, reply_to text,
    subject text, body text, body_len integer, attachments text, labels text,
    smtp_id text, in_reply_to text, risk integer default 0,
    unread integer default 0, gone integer default 0, fetched_at text,
    quote_at integer, body_v integer default 1,
    primary key (box, id)
  );
  create index if not exists messages_thread on messages (box, thread_id);
  create index if not exists messages_at on messages (at);
  create table if not exists runs (
    id integer primary key, started_at text, finished_at text, boxes integer, fetched integer, error text
  );
  create table if not exists imap_folders (
    box text not null, folder text not null, name text, uidvalidity integer, last_uid integer default 0, synced_at text,
    primary key (box, folder)
  );
`;

export async function openDb(file) {
  const db = await openArchive(file, SCHEMA, MailArchiveError);
  const cols = (t) => new Set(db.prepare(`pragma table_info(${t})`).all().map((c) => c.name));
  const m = cols('messages');
  if (!m.has('quote_at')) db.exec('alter table messages add column quote_at integer');
  if (!m.has('body_v')) db.exec('alter table messages add column body_v integer default 1');
  if (!m.has('refs')) db.exec('alter table messages add column refs text');
  const b = cols('mailboxes');
  if (!b.has('provider')) db.exec('alter table mailboxes add column provider text');
  if (!b.has('account')) db.exec('alter table mailboxes add column account text');
  return db;
}

function statements(db) {
  return {
    upsertBox: db.prepare(`insert into mailboxes (box, name, gone, provider, account) values (?, ?, 0, 'imap', null)
      on conflict (box) do update set name = excluded.name, gone = 0, provider = 'imap', account = null`),
    boxDone: db.prepare('update mailboxes set folders = ?, synced_at = ?, error = null where box = ?'),
    boxErr: db.prepare('update mailboxes set error = ? where box = ?'),
    folderRow: db.prepare('select * from imap_folders where box = ? and folder = ?'),
    folderSet: db.prepare(`insert into imap_folders (box, folder, name, uidvalidity, last_uid, synced_at) values (?, ?, ?, ?, ?, ?)
      on conflict (box, folder) do update set name = excluded.name, uidvalidity = excluded.uidvalidity, last_uid = excluded.last_uid, synced_at = excluded.synced_at`),
    dropFolder: db.prepare('delete from messages where box = ? and folder = ?'),
    folderMsgs: db.prepare('select id, unread, gone from messages where box = ? and folder = ?'),
    insert: db.prepare(`insert into messages
      (box, id, thread_id, folder, state, at, from_addr, from_name, to_json, cc_json, reply_to, subject, body, body_len,
       attachments, labels, smtp_id, in_reply_to, refs, risk, unread, gone, fetched_at, quote_at, body_v)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, 0, ?, 0, ?, ?, ?)
      on conflict (box, id) do update set folder = excluded.folder, state = excluded.state, at = excluded.at,
        from_addr = excluded.from_addr, from_name = excluded.from_name, to_json = excluded.to_json, cc_json = excluded.cc_json,
        reply_to = excluded.reply_to, subject = excluded.subject, body = excluded.body, body_len = excluded.body_len,
        attachments = excluded.attachments, smtp_id = excluded.smtp_id, in_reply_to = excluded.in_reply_to, refs = excluded.refs,
        unread = excluded.unread, gone = 0, fetched_at = excluded.fetched_at, quote_at = excluded.quote_at, body_v = excluded.body_v`),
    setUnread: db.prepare('update messages set unread = ? where box = ? and id = ?'),
    dup: db.prepare('select 1 from messages where box = ? and folder = ? and smtp_id = ? and id != ? and gone = 0 limit 1'),
    setGone: db.prepare('update messages set gone = 1 where box = ? and id = ?'),
    threadRows: db.prepare('select id, thread_id, at, smtp_id, in_reply_to, refs from messages where box = ? order by at, id'),
    setThread: db.prepare('update messages set thread_id = ? where box = ? and id = ?'),
  };
}

const tidOf = (box, first) => `it-${crypto.createHash('sha256').update(`${box}|${first}`).digest('hex').slice(0, 16)}`;

/**
 * 会话：按 Message-ID / In-Reply-To / References 连起来。会话编号取同一串里最早那封信说的“开头那封”
 * （References 的第一个，没有就 In-Reply-To，再没有就是它自己）：开头那封删了、没拉到、文件夹重拉，编号都不变
 */
export function rethread(db, box) {
  const q = statements(db);
  const rows = q.threadRows.all(box);
  const parent = new Map();
  const node = (x) => {
    if (!parent.has(x)) parent.set(x, x);
    return x;
  };
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(node(a));
    const rb = find(node(b));
    if (ra !== rb) parent.set(rb, ra);
  };
  const own = (r) => r.smtp_id || `id:${r.id}`;
  for (const r of rows) {
    node(own(r));
    for (const x of [...msgIds(r.in_reply_to), ...msgIds(r.refs)]) union(own(r), x);
  }
  const start = (r) => msgIds(r.refs)[0] || msgIds(r.in_reply_to)[0] || own(r);
  const first = new Map();
  for (const r of rows) {
    const root = find(own(r));
    if (!first.has(root)) first.set(root, start(r));
  }
  let changed = 0;
  db.exec('begin');
  try {
    for (const r of rows) {
      const tid = tidOf(box, first.get(find(own(r))));
      if (r.thread_id !== tid) {
        q.setThread.run(tid, box, r.id);
        changed++;
      }
    }
    db.exec('commit');
  } catch (e) {
    db.exec('rollback');
    throw e;
  }
  return changed;
}

const uidOf = (id) => Number(String(id).split('-').pop());
const maxOf = (list, init = 0) => list.reduce((a, b) => (b > a ? b : a), init);
const minOf = (list, init) => list.reduce((a, b) => (b < a ? b : a), init);

/** 一个文件夹：拉新信、标出服务器上已经没有的、更新未读。返回新拉了几封 */
async function syncFolder(db, q, c, box, key, name, { days, now }) {
  const st = await c.examine(name);
  let row = q.folderRow.get(box, key);
  if (row && (row.name !== name || Number(row.uidvalidity) !== st.uidvalidity)) {
    // 换了文件夹，或者服务器把编号重排了（UIDVALIDITY 变了）：这个文件夹的信重新拉
    q.dropFolder.run(box, key);
    db.prepare('delete from imap_folders where box = ? and folder = ?').run(box, key);
    row = null;
  }
  const prefix = `${key}-${st.uidvalidity}-`;
  const stored = new Map(q.folderMsgs.all(box, key).filter((r) => r.id.startsWith(prefix)).map((r) => [uidOf(r.id), r]));
  const last = Number(row?.last_uid || 0);
  let all;
  let unseen;
  if (!row) {
    // 第一次：往前拉 days 天
    const since = `SINCE ${imapDate(now - days * DAY)}`;
    all = await c.search(since);
    unseen = all.length ? await c.search(`${since} UNSEEN`) : [];
  } else {
    // 之后：上次拉到的后面那些是新信；存过的那段再对一遍，标出删掉、移走的，更新未读
    const live = [...stored.entries()].filter(([, r]) => !r.gone).map(([u]) => u);
    const lo = Math.max(1, minOf(live, last + 1));
    // n:* 总会带上最大的那个 UID，不在范围里的去掉
    all = (await c.search(`UID ${lo}:*`)).filter((u) => u >= lo);
    unseen = all.length ? (await c.search(`UID ${lo}:* UNSEEN`)).filter((u) => u >= lo) : [];
    const present = new Set(all);
    for (const u of live) if (!present.has(u)) q.setGone.run(box, `${prefix}${u}`);
  }
  const unread = new Set(unseen);
  for (const [u, r] of stored) {
    const want = unread.has(u) ? 1 : 0;
    if (!r.gone && r.unread !== want) q.setUnread.run(want, box, r.id);
  }
  const todo = all.filter((u) => !stored.has(u) && u > last);
  const stamp = () => new Date().toISOString();
  let top = maxOf(all.filter((u) => stored.has(u)), last);
  let fetched = 0;
  for (let i = 0; i < todo.length; i += BATCH) {
    const part = todo.slice(i, i + BATCH);
    const msgs = await c.fetch(part, { maxBytes: MAX_FETCH });
    const at = stamp();
    db.exec('begin');
    try {
      for (const m of msgs) {
        const p = parseMessage(m.body || Buffer.alloc(0));
        const id = `${prefix}${m.uid}`;
        const out = key === 'SENT' || (p.from.addr && p.from.addr === box);
        q.insert.run(
          box, id, tidOf(box, p.references[0] || p.inReplyTo.split(' ')[0] || p.messageId || `id:${id}`), key, out ? 2 : 1, m.internaldate ?? p.date ?? now,
          p.from.addr, p.from.name, JSON.stringify(p.to), JSON.stringify(p.cc), JSON.stringify(p.replyTo),
          p.subject, p.text, p.len,
          JSON.stringify(p.attachments.map((a) => ({ name: a.name, size: a.size, inline: a.inline, big: false }))),
          p.messageId || null, p.inReplyTo || null, p.references.join(' ') || null,
          unread.has(m.uid) ? 1 : 0, at, p.quoteAt, BODY_V,
        );
        // 同一个文件夹里同一封信有两份（比如发信后服务器和 jr-agent 都往“已发送”放了一份）：只留一份
        if (p.messageId && q.dup.get(box, key, p.messageId, id)) q.setGone.run(box, id);
        fetched++;
      }
      // 拉到哪记下来：中途断了，下次接着拉
      top = maxOf(part, top);
      q.folderSet.run(box, key, name, st.uidvalidity, top, at);
      db.exec('commit');
    } catch (e) {
      db.exec('rollback');
      throw e;
    }
  }
  // 拉完了：记到服务器现在最大的编号（第一次时，比 days 天更早的信不拉）
  let end = maxOf(all, top);
  if (!row) end = Math.max(end, st.uidnext ? st.uidnext - 1 : maxOf(await c.search('UID *')));
  q.folderSet.run(box, key, name, st.uidvalidity, end, stamp());
  return fetched;
}

/** 一个邮箱：登录、三个文件夹各拉一遍、重新连会话 */
async function archiveBox(db, b, { days, now, log }) {
  const q = statements(db);
  q.upsertBox.run(b.address, b.name || b.address.split('@')[1]);
  const c = await imapLogin(loginOf(b, 'imap'));
  let fetched = 0;
  const folders = [];
  try {
    const f = await c.folders();
    for (const [key, name] of [['INBOX', f.inbox], ['SENT', f.sent], ['SPAM', f.junk]]) {
      if (!name) continue;
      const n = await syncFolder(db, q, c, b.address, key, name, { days, now });
      fetched += n;
      folders.push({ key, name: f.all.find((x) => x.name === name)?.label || name, fetched: n });
      log(`    ${key}  ${n} 封新信`);
    }
  } finally {
    await c.logout();
  }
  rethread(db, b.address);
  q.boxDone.run(JSON.stringify(folders.map(({ key, name }) => ({ key, name }))), new Date().toISOString(), b.address);
  return { fetched, folders };
}

/**
 * 跑一次归档。返回小结 { sites（邮箱数）, rows（新拉的信）, failed: [{ site: 邮箱, error }], missing, skipped }
 */
export async function run({ config = readMailConfig(), db: file = dbFile(), box: onlyBox, days = 90, now = Date.now(), log = () => {} } = {}) {
  const boxes = config.mailboxes || [];
  let targets = boxes;
  const only = onlyBox ? String(onlyBox).toLowerCase() : null;
  if (only) {
    targets = boxes.filter((b) => b.address === only);
    if (!targets.length) fail(`${only} 不在邮箱配置里`);
  }
  const release = takeLock(`${file}.imap`);
  if (!release) return { skipped: true, sites: 0, rows: 0, failed: [], missing: [] };
  let db;
  try {
    db = await openDb(file);
    const q = statements(db);
    const runRow = db.prepare('insert into runs (started_at) values (?)').run(new Date().toISOString());
    // 配置里删掉的邮箱：信留着，标成不在了
    if (!only) {
      const keep = new Set(boxes.map((b) => b.address));
      for (const r of db.prepare("select box from mailboxes where provider = 'imap' and gone = 0").all()) {
        if (!keep.has(r.box)) db.prepare('update mailboxes set gone = 1 where box = ?').run(r.box);
      }
    }
    log(`${new Date().toISOString()}  ${targets.length} 个邮箱 → ${file}`);
    const failed = [];
    let total = 0;
    for (const b of targets) {
      try {
        const r = await archiveBox(db, b, { days, now, log });
        total += r.fetched;
        log(`  ✓ ${b.address}  ${r.fetched} 封新信`);
      } catch (e) {
        const msg = scrub(e?.message || String(e), [b.password, b.user]).slice(0, 300);
        failed.push({ site: b.address, error: msg });
        q.boxErr.run(msg, b.address);
        log(`  ✗ ${b.address}  ${msg}`);
      }
    }
    db.prepare('update runs set finished_at = ?, boxes = ?, fetched = ?, error = ? where id = ?')
      .run(new Date().toISOString(), targets.length - failed.length, total, failed.length ? `${failed.length} 个邮箱失败` : null, runRow.lastInsertRowid);
    return { sites: targets.length, rows: total, failed, missing: [] };
  } finally {
    db?.close();
    release();
  }
}

/** 每个邮箱存了多少封 */
export async function summary(file = dbFile()) {
  if (!fs.existsSync(file)) return [];
  const db = await openDb(file);
  try {
    return db.prepare(`
      select b.box, b.name, b.synced_at, b.error, b.gone,
        sum(m.folder = 'INBOX' and not m.gone) as inbox, sum(m.folder = 'SENT' and not m.gone) as sent,
        sum(m.folder = 'SPAM' and not m.gone) as spam, count(distinct m.thread_id) as threads
      from mailboxes b left join messages m on m.box = b.box where b.provider = 'imap' group by b.box order by b.box`).all();
  } finally {
    db.close();
  }
}

// ---------- 命令行 ----------

async function main() {
  const { opt, ...f } = cliOptions(process.argv.slice(2), ['summary', 'check', 'json', 'help']);
  const o = { ...f, key: opt('key'), db: opt('db'), box: opt('box'), days: Number(opt('days') || 90) };
  if (o.help) {
    console.log('用法：mail-archive.mjs [--box 邮箱] [--summary] [--check] [--json] [--key 文件] [--db 文件] [--days 90]');
    return;
  }
  const log = o.json ? (s) => console.error(s) : (s) => console.log(s);
  const file = o.db || dbFile();
  if (o.summary) {
    const rows = await summary(file);
    if (o.json) console.log(JSON.stringify({ db: file, boxes: rows }));
    else console.table(rows);
    return;
  }
  const config = readMailConfig(o.key || configFile());
  if (!config.mailboxes.length) fail('还没有邮箱：先在“接数据”页的“客服邮件”里加一个');
  if (o.check) {
    const list = o.box ? config.mailboxes.filter((b) => b.address === String(o.box).toLowerCase()) : config.mailboxes;
    const out = [];
    for (const b of list) {
      const r = await testMailbox(b);
      out.push({ box: b.address, ...r });
      if (!o.json) {
        console.log(`${b.address}`);
        console.log(r.imap.ok ? `  收信：能登录，收件箱最近 30 天 ${r.imap.inbox} 封；已发送：${r.imap.sent || '没找到'}；垃圾邮件：${r.imap.junk || '没找到'}` : `  收信：${r.imap.error}`);
        console.log(r.smtp.ok ? '  发信：能登录（没发信）' : `  发信：${r.smtp.error}`);
      }
    }
    if (o.json) console.log(JSON.stringify({ boxes: out }));
    if (out.some((r) => !r.ok)) process.exitCode = 1;
    return;
  }
  const days = Number.isFinite(o.days) && o.days > 0 ? Math.min(o.days, 3650) : 90;
  const r = await run({ config, db: file, box: o.box, days, log });
  if (r.skipped) log('另一个邮件归档正在跑，这次跳过');
  if (o.json) console.log(JSON.stringify(r));
  if (r.failed.length) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    console.error(String(e?.message || e).slice(0, 300));
    process.exitCode = 1;
  });
}

export { MailNetError };
