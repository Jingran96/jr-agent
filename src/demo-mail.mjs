// 示例的客服邮件归档：三个卖货的站各一个邮箱，几封编的来信和回信，表结构和飞书归档一样（见 mail.mjs）。
// 时间都按生成示例的那一刻往前推，所以“待回”“这周来信”总是新的。人和邮箱都是编的（*.example）。
// 每个来信的人用自己的域名：几个站收到同一个公司域名的信会被当成群发的推销（见 mail.mjs 的 markBulk）。
// 邮箱记成“接数据”页加的（provider 是 imap），页面上回信框和真的一样；示例里发信接口一律不发（server.mjs）。
// 头像站“扣了两次钱”那封是示例业务数据（demo-stats.mjs）里真有的一单：客户、单号、金额对得上，问 Agent 查订单能查到。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSqlite } from './gsc.mjs';

const H = 3600_000;

// [站, 会话, 几小时前, 谁发的（null 是我们回的）, 名字, 主题, 正文, 没读]
const MAILS = [
  ['avatarly.example', 'av1', 2, 'emma@emmaruiz.example', 'Emma R.', 'Charged twice for Plus', 'Hi, I see two charges of $12 on my card this morning. Could you refund one of them? Thanks.', 1],
  ['avatarly.example', 'av5', 26, 'mark@growthlinks.example', 'Mark', 'Guest post on avatarly.example?', 'Hi, we place sponsored guest posts with a do-follow backlink on DR 60+ sites. Interested?', 0],
  ['avatarly.example', 'av2', 6, 'kenji@kenjiplays.example', 'Kenji', 'Can I use the avatars on my YouTube channel?', 'Hello, are the avatars okay to use commercially, for a channel with ads?', 0],
  ['avatarly.example', 'av3', 30, 'lina@linak.example', 'Lina K.', 'Credits not added after payment', 'I paid for Basic but my credits still show 0.', 0],
  ['avatarly.example', 'av3', 28, null, '', 'Re: Credits not added after payment', 'Sorry about that, the credits are on your account now. Enjoy!', 0],
  ['avatarly.example', 'av4', 75, 'paul@moreau.example', 'Paul M.', 'Delete my account', 'Please delete my account and my photos.', 0],
  ['avatarly.example', 'av4', 72, null, '', 'Re: Delete my account', 'Done: your account and all uploaded photos are deleted.', 0],
  ['subcap.example', 'sc1', 1, 'diego@diegocuts.example', 'Diego', 'Subtitles drift on a 2h video', 'After about 90 minutes the subtitles are 2 seconds late. File attached.', 1],
  ['subcap.example', 'sc3', 9, 'jonas@jonas-schmidt.example', 'Jonas S.', 'Rechnung mit Firmenadresse', 'Hallo, ich brauche für meine Firma eine Rechnung mit unserer Adresse und USt-IdNr. Geht das auch nachträglich?\n\nViele Grüße\nJonas', 1],
  ['subcap.example', 'sc2', 50, 'ana@anasilva.example', 'Ana S.', 'Export to Spanish SRT?', 'Can I export a Spanish SRT on the Creator plan?', 0],
  ['subcap.example', 'sc2', 47, null, '', 'Re: Export to Spanish SRT?', 'Yes, Creator includes translated SRT export. Pick Spanish under Export.', 0],
  ['photofix.example', 'pf1', 20, 'rachel@rbrown.example', 'Rachel B.', 'HEIC upload works now, thanks', 'Just wanted to say the iPhone photos upload fine now.', 0],
  ['photofix.example', 'pf1', 19, null, '', 'Re: HEIC upload works now, thanks', 'Great to hear, thanks for letting us know!', 0],
  ['photofix.example', 'pf3', 4, 'grace@gracelee.example', 'Grace L.', 'Restored photo came out blurry', "I restored my grandmother's photo with the Advanced pack, but her face looks blurry in the download. Is there a sharper export?", 1],
  ['photofix.example', 'pf4', 27, 'mark@growthlinks.example', 'Mark', 'Guest post on photofix.example?', 'Hi, we place sponsored guest posts with a do-follow backlink on DR 60+ sites. Interested?', 0],
  ['photofix.example', 'pf2', 100, 'tom@tomw-design.example', 'Tom W.', 'Invoice for my company', 'Could you send an invoice with my company name for the Pro plan?', 0],
  ['photofix.example', 'pf2', 98, null, '', 'Re: Invoice for my company', 'Here is the invoice with your company name attached.', 0],
];

export const MAIL_SITES = [...new Set(MAILS.map((m) => m[0]))];

const STATS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'demo-stats.mjs');

/** 头像站最近两天里一单月付的订阅（付了至少 3 小时），给“扣了两次钱”那封信用；算不出来就用编好的 Emma */
export function demoOrder(now = new Date()) {
  try {
    const out = execFileSync(process.execPath, [STATS, '--site', 'avatarly', '--metric', 'orders', '--days', '2'], { encoding: 'utf8', timeout: 15_000 });
    const rows = JSON.parse(out).rows || [];
    return rows.find((o) => o.pay_type === 'subscription' && Date.parse(`${o.paid_at}Z`) < now.getTime() - 3 * H) || null;
  } catch {
    return null;
  }
}

/** 换成真有的那一单：同一个会话、同一个“没读”，人、主题、正文和时间跟着订单走 */
function withOrder(mails, order, now) {
  if (!order) return mails;
  const name = order.customer_name;
  const usd = `$${(order.amount / 100).toFixed(2).replace(/\.00$/, '')}`;
  const ago = Math.max(1, (now.getTime() - Date.parse(`${order.paid_at}Z`)) / H - 0.75); // 付款后 45 分钟来的信
  const body = `Hi, I upgraded to ${order.product} (order ${order.order_no}) and my card shows two charges of ${usd}. Could you refund one of them?\n\nThanks,\n${name.split(' ')[0]}`;
  return mails.map((m) => (m[1] === 'av1' ? [m[0], m[1], ago, order.customer_email, name, `Charged twice for ${order.product}`, body, m[7]] : m));
}

export async function writeMailArchive(file, now = new Date(), { order = demoOrder(now) } = {}) {
  const Db = await loadSqlite();
  if (!Db) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  const db = new Db(file);
  db.exec(`
    create table mailboxes (box text primary key, name text, folders text, synced_at text, error text, gone integer default 0, provider text, account text);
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
  const t = now.getTime();
  const synced = new Date(t - 10 * 60_000).toISOString();
  const box = (site) => `hi@${site}`;
  const mails = withOrder(MAILS, order, now);
  for (const site of MAIL_SITES) db.prepare("insert into mailboxes (box, name, synced_at, provider) values (?, ?, ?, 'imap')").run(box(site), site, synced);
  db.prepare('insert into runs (started_at, finished_at, boxes, fetched) values (?, ?, ?, ?)').run(synced, synced, MAIL_SITES.length, mails.length);
  const ins = db.prepare(`insert into messages (box, id, thread_id, folder, state, at, from_addr, from_name, to_json, cc_json, subject, body, body_len, attachments, unread)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, '[]', ?)`);
  mails.forEach(([site, thread, ago, from, name, subject, body, unread], i) => {
    const b = box(site);
    const out = !from;
    const peer = out ? mails.find((m) => m[1] === thread && m[3])[3] : b;
    ins.run(b, `${thread}-${i}`, thread, out ? 'SENT' : 'INBOX', out ? 2 : 1, t - ago * H, out ? b : from, name, JSON.stringify([{ addr: peer, name: '' }]), subject, body, body.length, unread);
  });
  db.close();
  return true;
}
