// 客服邮件：读本机归档 ~/.config/jingran/archive/mail.sqlite（只读打开），不连飞书、Zoho，不碰凭证。
// 归档有两个脚本写，都是 launchd 每 10 分钟跑：
// - 飞书：~/.config/feishu-mail/mail-archive.mjs（com.jingran.mail-archive），读飞书里各站的客服公共邮箱（support@… 这些），个人邮箱读不到
// - Zoho：~/.config/zoho-mail/mail-archive.mjs（com.jingran.zoho-mail-archive），一个 Zoho 账号收的几个地址（主邮箱、别名）各算一个邮箱
// 两边的邮箱在 mailboxes 表里用 provider 分开（空是飞书，zoho 是 Zoho），回信时按这个走各自的发信接口（见 mail-send.mjs）。
// 别的用户在“接数据”页加的客服邮箱（IMAP 收信、SMTP 发信，见 connect-mail.mjs）由 connectors/mail-archive.mjs 写进
// jr-agent 自己的归档 data/archive/mail.sqlite，provider 是 imap。本机原来有上面那个归档的，接着读原来的。
//
// 页面上按“会话”看（飞书给的 thread_id，回信和来信在一个会话里）：
// - 待回复：最后一封来信比我们最后一次回信晚，也没在页面上点过“处理完了”
// - 已回复：我们最后回的信不比最后一封来信早
// - 处理完了：在页面上点的，只记在本机 data/state/mail.json；之后客户再来信就又算待回复
// - 推销：外链、投稿、目录收录、“合作”这些群发的推销信。不算待回复，单独一栏能看，认错了也找得回来
// - 不用回：系统通知、退信、自动回复（no-reply、mailer-daemon 这些发件人，“自动回复：”这种主题）
// - 垃圾邮件：来信都在飞书的垃圾邮件文件夹里。不算待回复，但单独能看：真客户的信有时会被分进去
// 分类（退款、删号、付款、故障、合作推广、其他）按主题和正文的关键词认，不调模型；
// 同一个公司域名给我们两个以上的站发信、同一个主题好几个人发，也算推销（群发的）。
//
// 邮件是外来的：服务端去掉控制字符，页面上一律转义、只显示文字，不渲染 HTML、不加载图片。
// 测试时（JOT_DATA 或 JOT_AICODING 指到临时目录）不读真实归档，除非用 JOT_MAIL_DB 明确指定。
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dirs } from './config.mjs';
import { CONNECTORS, KEYS, OWN, mailSource } from './connect-files.mjs';
import { mailConfigured } from './connect-mail.mjs';
import { loadSqlite } from './gsc.mjs';
import { domainProjects } from './projects.mjs';
import { registrySite, registrySites } from './registry.mjs';

export const MAIL_VIEWS = ['pending', 'promo', 'replied', 'spam', 'all'];
export const MAIL_CATS = ['refund', 'delete', 'billing', 'bug', 'promo', 'other'];
export const MAIL_CAT_CN = { refund: '退款', delete: '删号', billing: '付款', bug: '故障', promo: '合作推广', other: '其他' };
export const MAIL_STATUS_CN = { pending: '待回复', promo: '推销', replied: '已回复', done: '处理完了', auto: '不用回', spam: '垃圾邮件' };

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

/** 归档在哪：JOT_MAIL_DB → 本机原来的 ~/.config/jingran/archive/mail.sqlite → jr-agent 自己的（见 connect-files.mjs） */
export function mailFile() {
  return mailSource().file;
}

export function mailArchiveScript() {
  if (process.env.JOT_MAIL_ARCHIVE) return process.env.JOT_MAIL_ARCHIVE;
  if (process.env.JOT_DATA || process.env.JOT_AICODING) return null;
  return path.join(os.homedir(), '.config/feishu-mail/mail-archive.mjs');
}

export function zohoArchiveScript() {
  if (process.env.JOT_ZOHO_ARCHIVE) return process.env.JOT_ZOHO_ARCHIVE;
  if (process.env.JOT_DATA || process.env.JOT_AICODING) return null;
  return path.join(os.homedir(), '.config/zoho-mail/mail-archive.mjs');
}

async function openArchive() {
  const file = mailFile();
  if (!file || !fs.existsSync(file)) return { reason: '还没有客服邮件归档' };
  const Db = await loadSqlite();
  if (!Db) return { reason: '这个 Node 版本没有 node:sqlite，要 Node 22.13 以上' };
  const db = new Db(file, { readOnly: true });
  if (!db.prepare("select 1 from sqlite_master where type = 'table' and name = 'messages'").get()) {
    db.close();
    return { reason: '客服邮件归档是空的' };
  }
  return { db };
}

async function withArchive(fn, empty) {
  const a = await openArchive();
  if (!a.db) return { available: false, reason: a.reason, ...empty };
  try {
    return await fn(a.db);
  } finally {
    a.db.close();
  }
}

// ---------- 本机记的：“处理完了”和改过的“是不是推销” ----------
// data/state/mail.json：{ done: { "邮箱|会话": { at, upto } }, kind: { "邮箱|会话": "promo" | "customer" },
//   sent: { "邮箱|会话": { at, message_id } } }（在 jr-agent 里回过信：归档还没同步到那封回信之前，也先算已回复）
const doneFile = () => path.join(dirs.state, 'mail.json');
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

function loadDone() {
  try {
    const raw = JSON.parse(fs.readFileSync(doneFile(), 'utf8'));
    return { done: obj(raw?.done), kind: obj(raw?.kind), sent: obj(raw?.sent) };
  } catch {
    return { done: {}, kind: {}, sent: {} };
  }
}

function saveDone(marks) {
  const f = doneFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ done: marks.done, kind: marks.kind, sent: marks.sent || {} }, null, 2)}\n`);
  fs.renameSync(tmp, f);
}

/** 分类：手动改过“是推销 / 不是推销”的按改过的 */
function catOf(t, marks) {
  const k = marks.kind[t.key];
  if (k === 'promo') return 'promo';
  if (k === 'customer' && t.cat === 'promo') return 'other';
  return t.cat;
}

// ---------- 认邮件 ----------
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '').slice(0, n);
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const parseJson = (s, fallback) => {
  try {
    return JSON.parse(s) ?? fallback;
  } catch {
    return fallback;
  }
};
const jsonList = (s) => {
  const v = parseJson(s, []);
  return Array.isArray(v) ? v : [];
};

/** 系统发的信：不用回 */
const AUTO_FROM = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?|alerts?|noreply-[\w-]+)@|@(.*\.)?(stripe\.com|creem\.io|vercel\.com|github\.com|google\.com|accounts\.google\.com|supabase\.(io|com)|cloudflare\.com|paypal\.com|payproglobal\.com|paddle\.com|lemonsqueezy\.com|dodopayments\.com|feishu\.cn|larksuite\.com|zoho\.com|zohoaccounts\.com|zohocorp\.com)$/i;
/** 自动回复、退信：对方邮箱替人回的，不用回 */
const AUTO_SUBJECT = /^\s*(自动回复|自动答复|自動回覆|auto(matic)?[- ]?(reply|response|antwort)|out of (the )?office|abwesenheit|r[ée]ponse automatique|respuesta autom[áa]tica|undeliverable|undelivered mail|delivery status notification|mail delivery (failed|subsystem)|returned mail|退信|系统退信)|^\s*(your )?(verification|login|sign-?in|security|one-time|confirmation) code\s*(is)?\s*[:：]?\s*\d{4,8}\b|验证码\s*[:：]?\s*\d{4,8}\s*$/i;
/** 免费邮箱：同一个域名给好几个站发信不能算群发 */
const FREEMAIL = /@(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton(mail)?|pm|qq|163|126|139|yeah|sina|sohu|foxmail|aliyun|gmx|web|mail|yandex|naver|daum|hanmail|seznam|wp|o2|libero|orange|free|t-online|bk|inbox|zoho)\.[a-z.]+$/i;

// 引用的原信从这里开始。归档从 HTML 认出来的位置（quote_at）最准；纯文本的信再按这些认：
// > 开头、“On … wrote:”（Gmail 常折成两行）、“名字 <地址> schrieb/napisał/写道:”、Outlook / 飞书 / QQ 的“From: … Date/Sent:”块、分隔线
const QUOTE_START = [
  /^>/m,
  /^On [^\n]{6,200}(\n[^\n]{0,160})?wrote:\s*$/m,
  /^[^\n]{0,200}<[^>\s]+@[^>\s]+>[^\n]{0,120}(wrote|schrieb|napisał\(a\)|napisał|escribió|a écrit|escreveu|ha scritto|schreef|skrev|kirjoitti|написал\(а\)|написал|写道|寫道|のメッセージ)[^\n]{0,60}[:：]?\s*$/im,
  /^-{2,}\s*(Original( Message)?|Forwarded message|原始邮件|邮件原文|转发的邮件|Ursprüngliche Nachricht|Message d'origine|Mensaje original|Mensagem original)\s*-{2,}/im,
  /^(From|De|Von|Fra|Da|Od|От|Van|Från|Lähettäjä|发件人|寄件者|差出人)\s*[:：][^\n]+\n(?:[^\n]*\n){0,3}?\s*(Date|Sent|Enviado|Gesendet|Datum|Envoyé|Date d'envoi|Data|Inviato|Wysłano|Отправлено|Verzonden|Skickat|发送时间|时间|日期|寄件日期|送信日時)\s*[:：]/im,
  /^在 [^\n]{4,120}写道[:：]\s*$/m,
  /^Le [^\n]{6,160}a écrit\s*:\s*$/m,
  /^Am [^\n]{6,160}schrieb [^\n]{0,80}:\s*$/m,
  /^El [^\n]{6,160}escribió:\s*$/m,
  /^Em [^\n]{6,160}escreveu:\s*$/m,
];

/** 正文拆成新写的部分和引用的原信。quoteAt 是归档认出来的引用位置（没有就是 null） */
export function splitQuoted(body, quoteAt = null) {
  const text = String(body || '');
  let cut = Number.isInteger(quoteAt) && quoteAt >= 0 && quoteAt < text.length ? quoteAt : text.length;
  const head = text.slice(0, cut);
  for (const re of QUOTE_START) {
    const m = re.exec(head);
    if (m && m.index < cut && m.index > 0) cut = m.index;
  }
  return { main: text.slice(0, cut).trim(), quoted: text.slice(cut).trim() };
}

// 认法：主题加正文（新写的部分）里先找删号、退款（客户最急的两种，推销信里也很少出现）；
// 再看像不像推销（外链、投稿、目录收录、“给你的品牌/创业公司”……）；都不是再看付款、故障，主题优先于正文
const CAT_RULES = {
  delete: /delete (my |the |our |this )?(account|data|profile)|(account|data|profile) (deletion|removal|closure)|(remove|erase|close|terminate|deactivate) (my |the )?(account|personal data|data)|right to (be forgotten|erasure)|gdpr (request|erasure|deletion)|删除(我的)?(账号|帐号|账户|数据)|注销|削除|退会|탈퇴|계정 삭제|удал(ить|ите) (мой )?(аккаунт|учетную запись)|cancelar (mi|minha) conta|(konto|account) löschen|supprimer (mon )?compte/i,
  refund: /refund|chargeback|(my|our) money back|reimburs|退款|退钱|返金|環金|환불|remboursement|reembolso|rückerstattung|erstattung|rimborso|возврат|верните/i,
  billing: /\b(payments?|paid|payed|charged?|charges|invoices?|receipts?|billing|billed|subscriptions?|subscribe|unsubscribe|renewal|auto-?renew(al)?|credit card|transaction|paypal|stripe|creem|membership)\b|cancel (my |the )?(plan|subscription|membership)|\b(monthly|annual|yearly|pro|max|plus|starter|premium) plan\b|订阅|续费|扣款|扣费|发票|付款|支付|解約|해지|결제|구독|подписк|оплат|cobran|assinatura|abonnement|désabonnement|résiliation|r[ée]silier|kündigung|kuendigung|zahlung|rechnung|factur|\bpago\b/i,
  bug: /\b(error|errors|failed|fail(s|ing|ure)?|not working|doesn'?t work|does not work|bug|broken|stuck|missing|disappeared|can'?t|cannot|unable|issue|problem|crash|timeout|login|log in|sign in|verification|verify|credits? (not|didn'?t|did not|missing))\b|报错|失败|出错|生成不了|登录不了|没收到|积分异常|bug/i,
};
const PROMO = /guest (post|posting|article|blog|contribut)|\bgp (opportunit|sites?|post)|客座文章|sponsored (review|post|article|content)|(a )?quick question about (your|the) (website|site|brand|business|tool|product|app)|(i'?d|i would) like to ask a quick question about|right place to ask questions about your|question after (seeing|checking|visiting)|(after|while) (checking|seeing|visiting|looking (at|through)) your (website|site)|spent a few minutes (looking|going) (through|at|over)|quick (observation|retention idea|idea for)|costly mistake|case studies|saw your (tool|product|site|app|website) on|\bis live on\b|page draft|check this list|search (index|engines)\b|juggling|what if one|\bon (betalist|fazier|uneed|themegatools|softwarereviews|futurepedia|toolify|theresanaiforthat|aitoolnet|saashub|capterra)\b|backlinks?\b|link[- ]?(building|insertion|placement|exchange)|do-?follow|niche edits?|\b(dr|da)\s?\d{2}\b|high (da|dr|authority)|sponsored (post|article|content)|press release|betalist|product ?hunt|\bdirector(y|ies)\b|(listed|listing|featured) (on|in) |\bwe (added|listed|featured|included) |saved .{0,30}a spot|spreadsheet shared with you|collaborat|partnership|white-?label|\boutreach\b|editorial|publications?\b|we built a page|free (scan|listing|audit)|is your website always this slow|quality sites|premium (websites|placement|sites)|(for|to) your (brand|agency|startup|platform|audience|business)\b|your startup|exact-match|domain .{0,40}\$\s?\d|\bseo\b|growth opportunity|strategy idea|content idea|affiliate program|in front of .{0,40}shoppers|launch (feed|for|on)\b|another launch|maker community|tool discovery|curated collection|\bsaas (websites|opportunit)|technology website|msn\.com|sorry for reaching out|should i stop reaching out|reply stop\b|not a fit\?|i will leave it|leave you alone|last one from me|are you still working on|rather than pitching|worth flagging|strategy doc|organic traffic|fifteen minutes|calendly\.com|calendar\.app\.google|(through|behind) one api|interested in our services|\bda,? pa\b|\bdr traffic\b|外链|推广|投放|收购|商务合作|合作(提案|问询|意向|机会)|业务对接/i;

export function categorize(subject, body, quoteAt = null) {
  const s = oneLine(subject);
  // 群发工具会在信尾加一个 Unsubscribe 链接，不是客户要退订
  const b = oneLine(splitQuoted(body, quoteAt).main).slice(0, 3000).replace(/\s+unsubscribe\s*$/i, '');
  // 主题里写了删号、退款最准；主题像推销就是推销（推销信正文里也会写 refund、payment）；再看正文
  for (const cat of ['delete', 'refund']) if (CAT_RULES[cat].test(s)) return cat;
  if (PROMO.test(s)) return 'promo';
  for (const cat of ['delete', 'refund']) if (CAT_RULES[cat].test(b)) return cat;
  if (PROMO.test(b)) return 'promo';
  for (const part of [s, b]) for (const cat of ['billing', 'bug']) if (CAT_RULES[cat].test(part)) return cat;
  return 'other';
}

/** 会话的类别：看第一封来信；第一封只写了“hi”、后面才推销的，也算推销（删号、退款优先） */
function threadCat(head, inbound) {
  const cat = categorize(head.subject, head.body, head.quote_at);
  if (cat === 'promo' || cat === 'delete' || cat === 'refund') return cat;
  const pitch = inbound.some((m) => m !== head && PROMO.test(oneLine(splitQuoted(m.body, m.quote_at).main).slice(0, 3000)));
  return pitch ? 'promo' : cat;
}

// 我们回过之后，客户只回了一句“谢谢 / 好了”：不用再回
const THANKS = /^(hi|hello|dear)?[\s,!]*(many |great,? |ok,? |okay,? )?(thanks?|thank you|thx|ty|it works|it worked|works now|got it|perfect|great|solved|resolved|received|谢谢|感谢|多谢|好的|收到|可以了|解决了|已解决|danke|merci|gracias|obrigad[oa])\b[^?？]{0,160}$/i;

const stripPrefix = (s) => oneLine(s).replace(/^((re|fwd?|fw|回复|答复|转发|aw|wg|tr|sv|rv)\s*[:：]\s*)+/i, '');

// ---------- 会话 ----------
let cache = { key: '', threads: [], boxes: [], runs: null };

function archiveKey(file) {
  const st = (f) => {
    try {
      const s = fs.statSync(f);
      return `${s.mtimeMs}:${s.size}`;
    } catch {
      return '-';
    }
  };
  return `${file}|${st(file)}|${st(`${file}-wal`)}`;
}

function siteOf(box) {
  const domain = String(box).split('@')[1] || '';
  const reg = registrySite(domain);
  return { domain: reg?.domain || domain, paused: reg?.status === 'paused', known: !!reg };
}

const isOut = (m, box) => m.state === 2 || m.folder === 'SENT' || m.from_addr === box;
const firstTo = (m) => String(jsonList(m.to_json)[0]?.addr || '').toLowerCase();

// 飞书偶尔把我们的回信单独放一个会话（客户那封的 Message-ID 没对上）：
// 只有我们发出去的、主题是“Re: / 回复：原主题”的会话，并到同一个邮箱里那位客户同主题、更早的来信会话里
function mergeLoneReplies(map) {
  const byPeer = new Map();
  for (const t of map.values()) {
    const first = t.msgs.find((m) => !isOut(m, t.box));
    if (!first) continue;
    const k = `${t.box}|${String(first.from_addr || '').toLowerCase()}|${stripPrefix(first.subject).toLowerCase()}`;
    if (!byPeer.has(k)) byPeer.set(k, t);
  }
  for (const [key, t] of map) {
    if (t.msgs.some((m) => !isOut(m, t.box))) continue;
    const m0 = t.msgs[0];
    if (stripPrefix(m0.subject) === oneLine(m0.subject)) continue; // 不是回信，是我们主动发的
    const into = byPeer.get(`${t.box}|${firstTo(m0)}|${stripPrefix(m0.subject).toLowerCase()}`);
    if (!into || into === t || into.msgs[0].at > m0.at) continue;
    into.msgs.push(...t.msgs);
    into.msgs.sort((a, b) => a.at - b.at);
    map.delete(key);
  }
}

// 群发的推销：同一个公司域名给我们两个以上的邮箱发信，同一个地址给三个以上的邮箱发信，
// 或者同一个主题好几个人发（只改认不出类别的）。删号、退款不动
function markBulk(threads) {
  const sender = (t) => String(t.from.addr || '').toLowerCase();
  const domainOf = (a) => a.split('@')[1] || '';
  const domainBoxes = new Map();
  const addrBoxes = new Map();
  const subjAddrs = new Map();
  const add = (m, k, v) => (k ? m.set(k, (m.get(k) || new Set()).add(v)) : m);
  for (const t of threads) {
    if (!t.in_count || t.auto) continue;
    const a = sender(t);
    add(addrBoxes, a, t.box);
    if (!FREEMAIL.test(a)) add(domainBoxes, domainOf(a), t.box);
    const subj = t.subject.toLowerCase();
    if (subj.length >= 16) add(subjAddrs, subj, a);
  }
  for (const t of threads) {
    if (!t.in_count || t.auto || t.cat === 'promo' || t.cat === 'delete' || t.cat === 'refund') continue;
    const a = sender(t);
    const bulk = (!FREEMAIL.test(a) && domainBoxes.get(domainOf(a))?.size >= 2)
      || addrBoxes.get(a)?.size >= 3
      || (t.cat === 'other' && subjAddrs.get(t.subject.toLowerCase())?.size >= 2);
    if (bulk) t.cat = 'promo';
  }
  // 推销是一串跟进信，常常一封一个会话：同一个人在同一个邮箱已经有一封算推销，他别的信也算（删号、退款除外）
  const pitched = new Set(threads.filter((t) => t.cat === 'promo' && !t.auto).map((t) => `${t.box}|${sender(t)}`));
  for (const t of threads) {
    if (!t.in_count || t.auto || t.cat === 'promo' || t.cat === 'delete' || t.cat === 'refund') continue;
    if (pitched.has(`${t.box}|${sender(t)}`)) t.cat = 'promo';
  }
}

/** 我们自己的域名：客服邮箱的域名和站点档案里的域名（含别名，比如搬家前的老域名） */
function ownDomains(boxes) {
  const set = new Set(boxes.map((b) => String(b.box).split('@')[1]).filter(Boolean));
  try {
    for (const site of registrySites()) for (const d of [site.domain, ...(site.aliases || [])]) if (d) set.add(String(d).toLowerCase());
  } catch {}
  return set;
}

function buildThreads(db) {
  // provider、account 是 Zoho 归档加的列，老库没有
  const boxes = db.prepare('select * from mailboxes order by box').all()
    .map((b) => ({ box: b.box, name: b.name, synced_at: b.synced_at, error: b.error, gone: b.gone, provider: b.provider === 'zoho' || b.provider === 'imap' ? b.provider : 'feishu', account: b.account || null }));
  const own = new Set(boxes.map((b) => b.box));
  const ours = ownDomains(boxes);
  const fromUs = (a) => own.has(a) || ours.has(String(a || '').split('@')[1] || '');
  const rows = db.prepare(`select box, id, thread_id, folder, state, at, from_addr, from_name, to_json, subject,
      substr(body, 1, 4000) as body, quote_at, attachments, unread, risk
    from messages where gone = 0 and (state is null or state != 3) order by at`).all();
  const map = new Map();
  for (const r of rows) {
    const key = `${r.box}|${r.thread_id || r.id}`;
    let t = map.get(key);
    if (!t) {
      t = { key, box: r.box, thread: r.thread_id || r.id, msgs: [] };
      map.set(key, t);
    }
    t.msgs.push(r);
  }
  mergeLoneReplies(map);
  const threads = [];
  for (const t of map.values()) {
    const out = (m) => isOut(m, t.box);
    const inbound = t.msgs.filter((m) => !out(m));
    const outbound = t.msgs.filter(out);
    const lastMsg = t.msgs.at(-1);
    // 客户：第一封来信的发件人；全是我们发出去的（比如主动发的信）就是第一个收件人
    const first = inbound[0] || t.msgs[0];
    const lastIn = inbound.at(-1);
    const spam = inbound.length > 0 && inbound.every((m) => m.folder === 'SPAM');
    const auto = inbound.length > 0 && inbound.every((m) => AUTO_FROM.test(m.from_addr || '') || fromUs(m.from_addr) || AUTO_SUBJECT.test(m.subject || ''));
    const lastInMain = lastIn ? oneLine(splitQuoted(lastIn.body, lastIn.quote_at).main) : '';
    const thanked = !!lastIn && outbound.some((m) => m.at < lastIn.at) && lastInMain.length <= 200 && THANKS.test(lastInMain);
    const head = inbound[0] || t.msgs[0];
    const snippetSrc = splitQuoted(lastMsg.body, lastMsg.quote_at).main || lastMsg.body;
    threads.push({
      key: t.key,
      box: t.box,
      thread: t.thread,
      subject: clean(stripPrefix(head.subject) || stripPrefix(lastMsg.subject) || '（没有主题）', 300),
      from: { addr: clean(first.from_addr, 200), name: clean(first.from_name, 120) },
      first_at: t.msgs[0].at,
      last_at: lastMsg.at,
      last_in_at: lastIn?.at ?? null,
      last_out_at: outbound.at(-1)?.at ?? null,
      last_out: out(lastMsg),
      count: t.msgs.length,
      in_count: inbound.length,
      out_count: outbound.length,
      unread: inbound.some((m) => m.unread),
      risk: t.msgs.some((m) => m.risk),
      attachments: t.msgs.reduce((n, m) => n + jsonList(m.attachments).filter((a) => !a.inline).length, 0),
      snippet: clean(oneLine(snippetSrc), 220),
      cat: threadCat(head, inbound),
      spam,
      auto,
      thanked,
      ids: t.msgs.map((m) => m.id),
      hay: `${head.subject} ${first.from_addr} ${first.from_name} ${t.msgs.map((m) => oneLine(m.body).slice(0, 1500)).join(' ')}`.toLowerCase(),
    });
  }
  markBulk(threads);
  threads.sort((a, b) => b.last_at - a.last_at);
  const runs = db.prepare('select started_at, finished_at, error from runs order by id desc limit 1').get() || null;
  return { threads, boxes, runs: runs && { ...runs } };
}

async function loadThreads() {
  const file = mailFile();
  const key = archiveKey(file);
  if (cache.key === key) return cache;
  const a = await openArchive();
  if (!a.db) return { reason: a.reason };
  try {
    cache = { key, ...buildThreads(a.db) };
  } finally {
    a.db.close();
  }
  return cache;
}

function statusOf(t, marks) {
  if (t.spam) return 'spam';
  if (t.auto) return 'auto';
  if (!t.last_in_at) return 'replied';
  if (t.last_out_at && t.last_out_at >= t.last_in_at) return 'replied';
  if (t.thanked) return 'replied';
  if (Number(marks.sent?.[t.key]?.at) >= t.last_in_at) return 'replied';
  const d = marks.done[t.key];
  if (d && Number(d.upto) >= t.last_in_at) return 'done';
  if (catOf(t, marks) === 'promo') return 'promo';
  return 'pending';
}

const inView = (status, view) => (view === 'pending' ? status === 'pending'
  : view === 'promo' ? status === 'promo'
  : view === 'replied' ? status === 'replied' || status === 'done' || status === 'auto'
  : view === 'spam' ? status === 'spam'
  : status !== 'spam');

function publicThread(t, status, marks) {
  const { hay, ids, ...rest } = t;
  return { ...rest, cat: catOf(t, marks), status, kind: marks.kind[t.key] || null };
}

function boxInfo(b, threads, done, projects) {
  const mine = threads.filter((t) => t.box === b.box);
  const since = Date.now() - 7 * 86400_000;
  const st = mine.map((t) => statusOf(t, done));
  const site = siteOf(b.box);
  return {
    box: b.box,
    name: clean(b.name, 80) || b.box,
    provider: b.provider || 'feishu',
    site: site.domain,
    paused: site.paused,
    known: site.known,
    project: projects[site.domain] || null,
    synced_at: b.synced_at,
    error: b.error ? clean(b.error, 300) : null,
    gone: !!b.gone,
    pending: st.filter((s) => s === 'pending').length,
    promo: st.filter((s) => s === 'promo').length,
    unread: mine.filter((t, i) => st[i] !== 'spam' && t.unread).length,
    spam: st.filter((s) => s === 'spam').length,
    threads: mine.length,
    week_in: mine.filter((t, i) => st[i] !== 'spam' && (t.last_in_at || 0) >= since).length,
    last_in_at: mine.filter((t, i) => st[i] !== 'spam').reduce((m, t) => Math.max(m, t.last_in_at || 0), 0) || null,
  };
}

/** 侧栏的数：待回复几个会话。读不到归档就是 0 */
export async function mailCounts() {
  const c = await loadThreads().catch(() => null);
  if (!c?.threads) return { pending: 0 };
  const done = loadDone();
  return { pending: c.threads.filter((t) => statusOf(t, done) === 'pending').length };
}

/**
 * 列表：左边的邮箱（各自待回复几个）+ 中间的会话。
 * box 空是全部邮箱；view 是 pending / all / replied / spam；cat 分类；q 搜主题、发件人、正文
 */
export async function mailList({ box = '', view = 'pending', cat = '', q = '', limit = 150 } = {}) {
  const c = await loadThreads();
  if (!c.threads) return { available: false, reason: c.reason, boxes: [], threads: [] };
  if (view && !MAIL_VIEWS.includes(view)) throw bad('view 只能是 pending、promo、replied、spam、all');
  if (cat && !MAIL_CATS.includes(cat)) throw bad('分类不对');
  const b = String(box || '').toLowerCase();
  if (b && !c.boxes.some((x) => x.box === b)) throw bad('没有这个邮箱', 404);
  const done = loadDone();
  const projects = domainProjects(c.boxes.map((x) => siteOf(x.box).domain));
  const boxes = c.boxes.map((x) => boxInfo(x, c.threads, done, projects))
    .sort((x, y) => Number(x.gone) - Number(y.gone) || Number(x.paused) - Number(y.paused) || y.pending - x.pending || (y.last_in_at || 0) - (x.last_in_at || 0));
  const words = oneLine(q).toLowerCase().split(' ').filter(Boolean).slice(0, 8);
  const scoped = c.threads.filter((t) => !b || t.box === b).map((t) => ({ t, s: statusOf(t, done) }));
  const shown = scoped.filter(({ t, s }) => inView(s, view || 'all') && words.every((w) => t.hay.includes(w)));
  const cats = Object.fromEntries(MAIL_CATS.map((k) => [k, shown.filter(({ t }) => catOf(t, done) === k).length]));
  const list = shown.filter(({ t }) => !cat || catOf(t, done) === cat);
  const n = Math.max(1, Math.min(500, Number(limit) || 150));
  return {
    available: true,
    boxes,
    synced_at: boxes.reduce((m, x) => (x.synced_at && x.synced_at > m ? x.synced_at : m), '') || null,
    last_run: c.runs,
    syncing: syncing(),
    counts: Object.fromEntries(MAIL_VIEWS.map((v) => [v, scoped.filter(({ t, s }) => inView(s, v) && words.every((w) => t.hay.includes(w))).length])),
    cats,
    total: list.length,
    threads: list.slice(0, n).map(({ t, s }) => publicThread(t, s, done)),
  };
}

/** 一个会话里的每封信，按时间排。正文拆成新写的和引用的 */
// 会话的短编号：飞书的会话 id 是 48 位像密钥的乱码，Agent 工具结果出口的脱敏会把它遮掉，Agent 就指不出是哪个会话。
// 给 Agent 的结果、对话里的链接和回信卡片都用这个短编号，mailThread 认得出来、换回真的 id
export const mailRef = (box, thread) => `m${crypto.createHash('sha256').update(`${String(box).toLowerCase()}|${thread}`).digest('hex').slice(0, 10)}`;
export const isMailRef = (s) => /^m[0-9a-f]{10}$/.test(String(s || ''));

export async function mailThread({ box, thread }) {
  const b = String(box || '').toLowerCase();
  let id = String(thread || '');
  if (!b || !id) throw bad('要给邮箱和会话');
  const c = await loadThreads();
  if (isMailRef(id)) {
    const hit = c.threads?.find((x) => x.box === b && mailRef(b, x.thread) === id);
    if (!hit) throw bad(c.threads ? '没有这个会话（编号和邮箱对不上）' : c.reason || '读不到客服邮件归档', 404);
    id = hit.thread;
  }
  const t = c.threads?.find((x) => x.box === b && x.thread === id);
  return withArchive(async (db) => {
    // 会话里有哪些信用整理好的（单独成会话的回信已经并进来了）；还没整理到的新会话按飞书的 thread_id 找
    const cols = `id, folder, state, at, from_addr, from_name, to_json, cc_json, reply_to, subject, body, body_len, quote_at, attachments, unread, risk, gone`;
    const rows = t?.ids?.length
      ? db.prepare(`select ${cols} from messages where box = ? and id in (${t.ids.map(() => '?').join(',')}) order by at`).all(b, ...t.ids)
      : db.prepare(`select ${cols} from messages where box = ? and (thread_id = ? or id = ?) and (state is null or state != 3) order by at`).all(b, id, id);
    if (!rows.length) throw bad('没有这个会话', 404);
    const done = loadDone();
    const site = siteOf(b);
    const bx = c.boxes?.find((x) => x.box === b);
    const name = bx?.name || b;
    const people = (s) => jsonList(s).map((a) => ({ addr: clean(a.addr, 200), name: clean(a.name, 120) }));
    const lastIn = rows.filter((m) => !isOut(m, b)).at(-1);
    return {
      available: true,
      box: b,
      box_name: clean(name, 80),
      // 用哪边发信：feishu（飞书的公共邮箱）或 zoho
      provider: bx?.provider || 'feishu',
      // 回信发给谁、主题是什么（和真正发信时算的一样，见 replyTarget）；会话里没有客户来信就是 null
      reply: lastIn ? { to: replyTo(lastIn), subject: replySubject(lastIn.subject || t?.subject) } : null,
      site: site.domain,
      thread: id,
      ref: mailRef(b, id),
      subject: t?.subject || clean(stripPrefix(rows[0].subject), 300),
      status: t ? statusOf(t, done) : 'replied',
      cat: t ? catOf(t, done) : categorize(rows[0].subject, rows[0].body, rows[0].quote_at),
      kind: done.kind[`${b}|${id}`] || null,
      done_at: done.done[`${b}|${id}`]?.at || null,
      // 客户最后一封来信的时间、在 jr-agent 里最后一次回信的时间（对话里的回信卡片看这个提示“已经回过”）
      last_in_at: lastIn?.at || null,
      sent_at: done.sent[`${b}|${id}`]?.at || null,
      messages: rows.map((m) => {
        // 先按位置拆再去掉怪字符，不然 quote_at 对不上
        const parts = splitQuoted(String(m.body || ''), m.quote_at);
        const main = clean(parts.main, 60_000);
        const quoted = clean(parts.quoted, 60_000);
        return {
          id: m.id,
          at: m.at,
          out: isOut(m, b),
          folder: m.folder,
          gone: !!m.gone,
          unread: !!m.unread,
          risk: !!m.risk,
          from: { addr: clean(m.from_addr, 200), name: clean(m.from_name, 120) },
          to: people(m.to_json),
          cc: people(m.cc_json),
          subject: clean(m.subject, 500),
          main,
          quoted,
          cut: (m.body_len || 0) > String(m.body || '').length,
          attachments: jsonList(m.attachments).map((a) => ({ name: clean(a.name, 200), inline: !!a.inline, big: !!a.big })),
        };
      }),
    };
  }, {});
}

/** 在页面上点“处理完了”（done=false 取消）。只记到当时最后一封来信，客户再来信就又是待回复 */
export async function setMailDone({ box, thread, done = true }) {
  const b = String(box || '').toLowerCase();
  const id = String(thread || '');
  if (!b || !id || id.length > 200) throw bad('要给邮箱和会话');
  const c = await loadThreads();
  const t = c.threads?.find((x) => x.box === b && x.thread === id);
  if (!t) throw bad('没有这个会话', 404);
  const all = loadDone();
  if (done) all.done[t.key] = { at: new Date().toISOString(), upto: t.last_in_at || t.last_at };
  else delete all.done[t.key];
  saveDone(all);
  return { ok: true, status: statusOf(t, all) };
}

/** 改“是不是推销”：kind 是 promo（是推销）、customer（不是推销，是客户）、空（按规则认） */
export async function setMailKind({ box, thread, kind }) {
  const b = String(box || '').toLowerCase();
  const id = String(thread || '');
  if (!b || !id || id.length > 200) throw bad('要给邮箱和会话');
  if (kind && kind !== 'promo' && kind !== 'customer') throw bad('kind 只能是 promo、customer 或空');
  const c = await loadThreads();
  const t = c.threads?.find((x) => x.box === b && x.thread === id);
  if (!t) throw bad('没有这个会话', 404);
  const all = loadDone();
  if (kind) all.kind[t.key] = kind;
  else delete all.kind[t.key];
  saveDone(all);
  return { ok: true, status: statusOf(t, all), cat: catOf(t, all) };
}

// ---------- 回信要用的 ----------
const ADDR = /^[^\s@<>()",;:\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** 回给谁：客户最后一封信的 Reply-To，没有就是发件人 */
function replyTo(m) {
  const rt = jsonList(m.reply_to).find((a) => ADDR.test(String(a.addr || '')));
  const addr = String(rt?.addr || m.from_addr || '').trim().toLowerCase();
  return { addr: ADDR.test(addr) ? clean(addr, 200) : '', name: clean(rt ? rt.name : m.from_name, 120).trim() };
}

/** 回信主题：原主题前面加 Re:（已经有 Re: / 回复： 的不再加） */
export function replySubject(subject) {
  const s = clean(oneLine(subject), 300);
  if (!s || s === '（没有主题）') return 'Re: Your message';
  return /^(re|回复|答复|aw|sv|antw)\s*[:：]/i.test(s) ? s : `Re: ${s}`;
}

const msgId = (s) => {
  const v = String(s || '').trim().replace(/^<|>$/g, '').replace(/[\s<>]/g, '');
  return v ? `<${v}>` : '';
};

/**
 * 发信时用：回给谁、主题、接在哪封信后面（In-Reply-To / References），引用客户最后一封信的哪段话。
 * 会话里没有客户来信、发件人地址不对就不让回
 */
export async function replyTarget({ box, thread }) {
  const b = String(box || '').toLowerCase();
  const id = String(thread || '');
  if (!b || !id || id.length > 200) throw bad('要给邮箱和会话');
  const c = await loadThreads();
  if (!c.threads) throw bad(c.reason || '读不到客服邮件归档', 404);
  const t = c.threads.find((x) => x.box === b && x.thread === id);
  if (!t) throw bad('没有这个会话', 404);
  const box_ = c.boxes.find((x) => x.box === b);
  if (!box_ || box_.gone) throw bad(box_?.provider === 'zoho' ? 'Zoho 账号里已经没有这个邮箱了' : box_?.provider === 'imap' ? '“接数据”页里已经删掉这个邮箱了' : '飞书里已经没有这个公共邮箱了', 404);
  const r = await withArchive((db) => {
    const rows = db.prepare(`select id, folder, state, at, from_addr, from_name, reply_to, subject, body, quote_at, smtp_id, in_reply_to
      from messages where box = ? and id in (${t.ids.map(() => '?').join(',')}) order by at`).all(b, ...t.ids);
    const last = rows.filter((m) => !isOut(m, b)).at(-1);
    if (!last) throw bad('这个会话里没有客户的来信，没法回');
    const to = replyTo(last);
    if (!to.addr) throw bad('客户的邮箱地址认不出来，没法回');
    const parent = msgId(last.smtp_id);
    return {
      available: true,
      box: b,
      box_name: clean(box_.name || b, 80),
      site: siteOf(b).domain,
      thread: id,
      key: t.key,
      // Zoho 发信要账号编号（reply_id 是客户最后那封信在归档里的编号，Zoho 的就是它在 Zoho 里的编号）
      provider: box_.provider || 'feishu',
      account: box_.account || null,
      reply_id: last.id,
      to,
      subject: replySubject(last.subject || t.subject),
      in_reply_to: parent,
      references: [...new Set([msgId(last.in_reply_to), parent].filter(Boolean))].join(' '),
      quote: {
        at: last.at,
        from: { addr: clean(last.from_addr, 200), name: clean(last.from_name, 120) },
        text: clean(splitQuoted(String(last.body || ''), last.quote_at).main, 20_000).trim(),
      },
    };
  }, {});
  if (!r.available) throw bad(r.reason || '读不到客服邮件归档', 404);
  return r;
}

/** 这个邮箱最近回过的几封信（只要新写的部分），给 Agent 起草时学语气和落款 */
export async function recentReplies(box, n = 5) {
  const b = String(box || '').toLowerCase();
  const r = await withArchive((db) => {
    const rows = db.prepare(`select body, quote_at from messages where box = ? and (state = 2 or folder = 'SENT' or from_addr = ?) order by at desc limit 40`).all(b, b);
    const seen = new Set();
    const out = [];
    for (const m of rows) {
      const main = clean(splitQuoted(String(m.body || ''), m.quote_at).main, 1200).trim();
      const k = oneLine(main).slice(0, 80);
      if (main.length < 20 || seen.has(k)) continue;
      seen.add(k);
      out.push(main);
      if (out.length >= n) break;
    }
    return { available: true, list: out };
  }, { list: [] });
  return r.list;
}

/** 从 jr-agent 发出去了：先记成已回复（归档同步到那封回信之后就以归档为准） */
export function recordSent(key, { message_id = '' } = {}) {
  const all = loadDone();
  all.sent[key] = { at: Date.now(), message_id: String(message_id).slice(0, 200) };
  delete all.done[key];
  saveDone(all);
}

// ---------- 立即同步 ----------
let job = null;

// 飞书归档的锁是 mail.sqlite.lock，Zoho 的是 mail.sqlite.zoho.lock，IMAP 的是 mail.sqlite.imap.lock：哪个在跑都算在同步
function lockAlive() {
  const file = mailFile();
  if (!file) return false;
  return ['.lock', '.zoho.lock', '.imap.lock'].some((ext) => {
    try {
      const pid = Number(fs.readFileSync(`${file}${ext}`, 'utf8'));
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });
}

export function syncing() {
  return !!job || lockAlive();
}

/**
 * 跑一次归档脚本（定时的也在跑就不重复跑）：飞书、Zoho、IMAP（“接数据”页加的邮箱）有几个跑几个，都跑完调 onDone。
 * 给了 box 只同步这一个邮箱（刚回完信用）：Zoho 的邮箱只跑 Zoho 的脚本，IMAP 的只拉这一个邮箱
 */
export function mailSync({ onDone, box = '' } = {}) {
  const have = (f) => (f && fs.existsSync(f) ? f : null);
  const feishu = have(mailArchiveScript());
  const zoho = have(zohoArchiveScript());
  const imap = mailSource().from !== 'legacy' && mailConfigured() ? CONNECTORS.mail : null;
  if (!feishu && !zoho && !imap) throw bad('还没接客服邮箱：在“接数据”页的“客服邮件”里加一个', 404);
  if (syncing()) return { started: false, running: true };
  const b = String(box || '').toLowerCase();
  if (b && !ADDR.test(b)) throw bad('邮箱地址不对');
  const provider = b ? cache.boxes?.find((x) => x.box === b)?.provider || 'feishu' : '';
  const imapRun = imap && [imap, '--key', KEYS.mail, '--db', mailFile() || OWN.mail];
  const pickOne = () => (provider === 'zoho' ? zoho : provider === 'imap' ? imapRun : feishu);
  const runs = (b ? [pickOne()] : [feishu, zoho, imapRun]).filter(Boolean);
  if (!runs.length) throw bad(`找不到${provider === 'zoho' ? ' Zoho' : provider === 'imap' ? '客服邮件' : '飞书'}的归档程序`, 404);
  const me = {};
  job = me;
  let left = runs.length;
  const finish = () => {
    if (--left > 0 || job !== me) return;
    job = null;
    onDone?.();
  };
  for (const run of runs) {
    const args = Array.isArray(run) ? run : [run];
    const child = spawn(process.execPath, [...args, ...(b ? ['--box', b] : [])], { stdio: 'ignore', detached: false });
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      finish();
    };
    child.on('exit', once);
    child.on('error', once);
  }
  return { started: true, running: true };
}
