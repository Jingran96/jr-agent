// “接数据”页的“客服邮件”卡片：加几个客服邮箱（IMAP 收信 + SMTP 发信），试一下、删掉、现在同步。
//
// - 邮箱配置存在 data/connect/mail.json（只有自己能读，0600）：地址、名字、对应哪个站、收发信服务器、登录名、密码。
//   密码存进去就不再给出来，页面上只看得到“已填”
// - “试一下”：收信登录、收件箱最近 30 天几封、找没找到已发送和垃圾邮件；发信只登录（EHLO + AUTH）就退出，从不发信
// - 存好后后台每 10 分钟把信拉进本地归档（connectors/mail-archive.mjs，和 GSC、Bing 一样单独一个进程），客服邮件页读这个归档
// - 本机原来就有客服邮件归档的（飞书、Zoho 的归档脚本在写），接着用原来的，这里只显示在用哪个，不能加邮箱
// - 常见邮箱的服务器和“怎么拿应用专用密码”写在 MAIL_PRESETS 里，都对过各家的官方帮助页
import fs from 'node:fs';
import path from 'node:path';
import { dirs } from './config.mjs';
import { CONNECT_DIR, KEYS, OWN, exists, mailSource, tilde } from './connect-files.mjs';
import { redact } from './redact.mjs';
import { resetKnownSecrets } from './secrets.mjs';
import { loadSqlite } from '../connectors/lib.mjs';
import { normalizeMailbox, readMailConfig, testMailbox } from '../connectors/mail-archive.mjs';

const DEMO = () => process.env.JOT_DEMO === '1';
const STATE = () => path.join(dirs.state, 'connect.json');
const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
const clean = (s, n = 300) => redact(String(s ?? '')).text.replace(/\s+/g, ' ').trim().slice(0, n);
const MAX_BOXES = 50;

/**
 * 常见邮箱。服务器、端口、步骤都对过官方帮助页：
 * - Gmail：developers.google.com/workspace/gmail/imap/imap-smtp、support.google.com/accounts/answer/185833、
 *   support.google.com/mail/answer/78892（用 SMTP 发的信 Gmail 自己放进“已发送”）
 * - Zoho：zoho.com/mail/help/imap-access.html、zoho.com/mail/help/zoho-smtp.html（组织账号 imappro / smtppro，个人账号 imap / smtp）
 * - 飞书：feishu.cn/hc/zh-CN/articles/902478147400
 * - 腾讯企业邮：open.work.weixin.qq.com/help2/pc/19886、/19902
 * Outlook / Microsoft 365 已经关掉了密码登录（只能 OAuth），不提供。
 */
export const MAIL_PRESETS = [
  {
    id: 'gmail',
    name: 'Gmail / Google Workspace',
    imap: { host: 'imap.gmail.com', port: 993, tls: true },
    smtp: { host: 'smtp.gmail.com', port: 465, tls: true },
    sent_copy: 'server',
    nospace: true,
    fixed: true,
    password: '应用专用密码（16 位）',
    steps: [
      { text: '这个 Google 账号要先开两步验证，不然下一步的页面打不开。', link: 'https://myaccount.google.com/signinoptions/two-step-verification', label: '开两步验证' },
      { text: '打开“应用专用密码”，名字填 jr-agent，点“创建”，复制那 16 位密码。', link: 'https://myaccount.google.com/apppasswords', label: '应用专用密码' },
      { text: 'IMAP 现在默认开着，不用另外开。密码里的空格不用删，存的时候会去掉。' },
      { text: '公司、学校的 Workspace 账号找不到“应用专用密码”，是管理员关了，要请管理员打开。', link: 'https://support.google.com/accounts/answer/185833', label: 'Google 的说明' },
    ],
  },
  {
    id: 'zoho',
    name: 'Zoho Mail',
    imap: { host: 'imappro.zoho.com', port: 993, tls: true },
    smtp: { host: 'smtppro.zoho.com', port: 465, tls: true },
    sent_copy: 'server',
    nospace: true,
    hosts: [
      { id: 'pro', label: '自己域名的邮箱（组织账号）', imap: 'imappro.zoho.com', smtp: 'smtppro.zoho.com' },
      { id: 'free', label: '个人的 @zoho.com 邮箱', imap: 'imap.zoho.com', smtp: 'smtp.zoho.com' },
    ],
    password: '应用专用密码',
    steps: [
      { text: '在 Zoho Mail 里：设置 → 邮件账户 → 点你的邮箱 → IMAP 访问，勾上启用，存好。', link: 'https://www.zoho.com/mail/help/imap-access.html', label: 'Zoho 的说明' },
      { text: '开了两步验证的，到“应用专用密码”生成一个（名字填 jr-agent），复制下来；没开的用登录密码。', link: 'https://accounts.zoho.com/home#security/app_password', label: '应用专用密码' },
      { text: '账号不在 zoho.com（比如 zoho.eu、zoho.in、zoho.com.cn）的，服务器地址照同一页“IMAP 访问”下面写的改。' },
    ],
  },
  {
    id: 'feishu',
    name: '飞书邮箱',
    imap: { host: 'imap.feishu.cn', port: 993, tls: true },
    smtp: { host: 'smtp.feishu.cn', port: 465, tls: true },
    sent_copy: 'auto',
    fixed: true,
    password: '第三方客户端专用密码',
    steps: [
      { text: '先请飞书管理员在管理后台允许用第三方邮箱客户端登录。' },
      { text: '在飞书电脑版：左上角头像 → 设置 → 邮箱 → 第三方邮箱客户端登录 → 进入设置，选一个设备，点“生成”，复制那个密码。', link: 'https://www.feishu.cn/hc/zh-CN/articles/902478147400', label: '飞书的说明' },
      { text: '邮件组不能这样登录。Lark（海外版）的服务器不一样，选“其他邮箱”，照 Lark 设置页里写的填。' },
    ],
  },
  {
    id: 'exmail',
    name: '腾讯企业邮',
    imap: { host: 'imap.exmail.qq.com', port: 993, tls: true },
    smtp: { host: 'smtp.exmail.qq.com', port: 465, tls: true },
    sent_copy: 'auto',
    fixed: true,
    password: '邮箱密码或客户端专用密码',
    steps: [
      { text: '管理员先在企业微信管理后台：协作 → 邮件 → 安全管理 → 客户端访问权限，允许用客户端。', link: 'https://open.work.weixin.qq.com/help2/pc/19886', label: '腾讯的说明' },
      { text: '在网页版企业邮箱：设置 → 收发信设置，开启 IMAP/SMTP 服务，勾上“保存已发送到服务器”。' },
      { text: '开了安全登录的：设置 → 邮箱绑定 → 客户端专用密码 → 生成新密码，用它登录；没开的用邮箱密码。', link: 'https://open.work.weixin.qq.com/help2/pc/19902', label: '腾讯的说明' },
    ],
  },
  {
    id: 'other',
    name: '其他邮箱',
    imap: { host: '', port: 993, tls: true },
    smtp: { host: '', port: 465, tls: true },
    sent_copy: 'auto',
    password: '密码或授权码',
    steps: [
      { text: '在邮箱的设置里打开 IMAP 和 SMTP（一般在“账户”“POP/IMAP”“客户端”这类设置里），记下收信、发信服务器的地址和端口。' },
      { text: '有“应用专用密码”“授权码”“客户端专用密码”的，生成一个来用，别填登录密码。' },
      { text: 'Outlook、Microsoft 365 已经不让第三方程序用密码登录，这里接不了。' },
    ],
  },
];
const presetOf = (id) => MAIL_PRESETS.find((p) => p.id === id) || MAIL_PRESETS.at(-1);

// ---------- 状态文件（和 connect.mjs 同一个文件：mail 下面记每个邮箱上次试的结果、上次同步的结果，不含密码） ----------

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE(), 'utf8'));
    return s && typeof s === 'object' ? s : {};
  } catch {
    return {};
  }
}

function writeMailState(fn) {
  const s = readState();
  s.mail = s.mail && typeof s.mail === 'object' ? s.mail : {};
  fn(s.mail);
  fs.mkdirSync(path.dirname(STATE()), { recursive: true });
  const tmp = `${STATE()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  fs.renameSync(tmp, STATE());
}

// ---------- 配置文件 ----------

const configFile = () => KEYS.mail;

function readConfig() {
  try {
    return readMailConfig(configFile());
  } catch {
    return { mailboxes: [], broken: true };
  }
}

function writeConfig(cfg) {
  const file = configFile();
  if (!cfg.mailboxes.length) {
    fs.rmSync(file, { force: true });
  } else {
    fs.mkdirSync(CONNECT_DIR, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(CONNECT_DIR, 0o700);
    } catch {}
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ mailboxes: cfg.mailboxes }, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
  }
  // 新存的密码也要能被遮掉
  resetKnownSecrets();
}

/** 填了邮箱没有 */
export const mailConfigured = () => readConfig().mailboxes.length > 0;

/** 发信用：这个邮箱的完整配置（带密码，只在服务器里用） */
export function mailboxConfig(address) {
  const a = String(address || '').trim().toLowerCase();
  return readConfig().mailboxes.find((b) => b.address === a) || null;
}

/** 发信用：给出去的邮箱有哪些（不带密码） */
export function imapStatus() {
  return { configured: mailConfigured(), boxes: readConfig().mailboxes.map((b) => b.address) };
}

// ---------- 归档里的情况 ----------

async function archiveInfo(file, { own }) {
  if (!file || !exists(file)) return { available: false };
  const Db = await loadSqlite();
  if (!Db) return { available: false, reason: '这个 Node 版本没有 node:sqlite' };
  let db;
  try {
    db = new Db(file, { readOnly: true });
    const has = (t) => Boolean(db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(t));
    if (!has('mailboxes') || !has('messages')) return { available: false };
    const cols = new Set(db.prepare('pragma table_info(mailboxes)').all().map((c) => c.name));
    const boxes = db.prepare(`select box, name, synced_at, error, gone${cols.has('provider') ? ', provider' : ", null as provider"} from mailboxes`).all();
    const counts = new Map(db.prepare(`select box, count(*) as n, sum(folder = 'INBOX') as inbox, sum(folder = 'SENT') as sent, sum(folder = 'SPAM') as spam,
      max(at) as latest from messages where gone = 0 group by box`).all().map((r) => [r.box, r]));
    const live = boxes.filter((b) => !b.gone);
    const out = {
      available: true,
      boxes: live.length,
      messages: [...counts.values()].reduce((n, r) => n + Number(r.n || 0), 0),
      providers: [...new Set(live.map((b) => b.provider || 'feishu'))],
      updated_at: live.map((b) => b.synced_at).filter(Boolean).sort().at(-1) || null,
    };
    if (own) {
      out.byBox = Object.fromEntries(boxes.filter((b) => b.provider === 'imap').map((b) => {
        const c = counts.get(b.box) || {};
        return [b.box, { synced_at: b.synced_at || null, error: b.error ? clean(b.error, 200) : null, gone: Boolean(b.gone), inbox: Number(c.inbox || 0), sent: Number(c.sent || 0), spam: Number(c.spam || 0), latest: c.latest || null }];
      }));
    }
    return out;
  } catch (e) {
    return { available: false, reason: clean(e.message, 200) };
  } finally {
    db?.close();
  }
}

/** 这个邮箱现在好不好：上次同步出错算出错；试一下比上次同步晚、又没通过，也算出错。都没有返回 null */
function boxOk(test, a) {
  if (a?.error) return false;
  if (test && !test.ok && (!a?.synced_at || String(test.at) >= String(a.synced_at))) return false;
  if (test?.ok || a?.synced_at) return true;
  return null;
}

const publicServer = (s) => ({ host: s.host, port: s.port, tls: s.tls });

/**
 * 给页面的卡片（从不带密码）。sync 是 connect.mjs 管的同步状态
 */
export async function mailCard({ sync = {}, running = false, auto = false } = {}) {
  const s = mailSource();
  const st = readState().mail || {};
  const own = s.from === 'own';
  const archive = await archiveInfo(s.file || (own ? OWN.mail : null), { own });
  const cfg = own ? readConfig() : { mailboxes: [] };
  const tests = st.tests || {};
  const boxes = cfg.mailboxes.map((b) => {
    const a = archive.byBox?.[b.address] || null;
    const t = tests[b.address] || null;
    const p = presetOf(b.preset);
    return {
      address: b.address,
      name: b.name,
      site: b.site,
      preset: p.id,
      preset_name: p.name,
      imap: publicServer(b.imap),
      smtp: publicServer(b.smtp),
      user: b.user,
      password_set: Boolean(b.password),
      sent_copy: b.sent_copy,
      test: t,
      archive: a,
      ok: boxOk(t, a),
    };
  });
  const out = {
    from: s.from,
    file: s.file ? tilde(s.file) : own ? tilde(OWN.mail) : null,
    readonly: !own || DEMO(),
    demo: DEMO(),
    configured: boxes.length > 0,
    broken: cfg.broken ? '存的邮箱配置读不出来，删掉重新加' : null,
    boxes,
    presets: MAIL_PRESETS.map(({ id, name, imap, smtp, hosts, steps, password, fixed, nospace }) => ({ id, name, imap, smtp, hosts: hosts || null, steps, password, fixed: Boolean(fixed), nospace: Boolean(nospace) })),
    archive: { available: archive.available, boxes: archive.boxes || 0, messages: archive.messages || 0, providers: archive.providers || [], updated_at: archive.updated_at || null, reason: archive.reason || null },
    sync: { ...sync, running, every: '每 10 分钟', auto },
    can_sync: own && boxes.length > 0 && !DEMO(),
  };
  if (!own) out.status = archive.available ? 'on' : 'off';
  else if (!boxes.length) out.status = 'off';
  else out.status = boxes.some((b) => b.ok === false) || (sync.finishedAt && sync.ok === false) ? 'error' : 'on';
  return out;
}

// ---------- 存、删、试 ----------

function canWrite() {
  if (DEMO()) throw fail('示例里的数据是编的，不能加邮箱', 409);
  const s = mailSource();
  if (s.from === 'legacy') throw fail(`现在用的是本机原来的客服邮件归档 ${tilde(s.file)}，这里不用填`, 409);
  if (s.from === 'env') throw fail('客服邮件归档是用环境变量指定的，这里不改', 409);
}

/**
 * 加一个邮箱或改一个邮箱。body：{ address, name, site, preset, imap: { host, port, tls }, smtp, user, password, orig }
 * orig 是改之前的地址；改的时候密码空着就留原来的
 */
export function saveMailbox(body = {}) {
  canWrite();
  const cfg = readConfig();
  const p = presetOf(String(body.preset || 'other'));
  const orig = String(body.orig || '').trim().toLowerCase();
  const old = orig ? cfg.mailboxes.find((b) => b.address === orig) : null;
  if (orig && !old) throw fail('没有这个邮箱了，刷新一下再改', 404);
  let password = String(body.password ?? '');
  password = p.nospace ? password.replace(/\s+/g, '') : password.trim();
  const address = String(body.address || '').trim().toLowerCase();
  if (!password && old && old.address === address) password = old.password;
  if (!password) throw fail('先填密码');
  const pick = (which) => {
    if (p.fixed) return p[which];
    const s = body[which] || {};
    const host = String(s.host || '').trim();
    if (!host) throw fail(`先填${which === 'imap' ? '收信（IMAP）' : '发信（SMTP）'}服务器地址`);
    return { host, port: Number(s.port || p[which].port), tls: s.tls !== false && s.tls !== 'starttls' && s.tls !== 'false' };
  };
  let box;
  try {
    box = normalizeMailbox({
      address,
      name: body.name,
      site: body.site,
      preset: p.id,
      imap: pick('imap'),
      smtp: pick('smtp'),
      user: String(body.user || '').trim() || address,
      password,
      sent_copy: p.sent_copy,
    });
  } catch (e) {
    throw fail(e.message);
  }
  const rest = cfg.mailboxes.filter((b) => b.address !== orig && b.address !== box.address);
  if (!orig && cfg.mailboxes.some((b) => b.address === box.address)) throw fail('这个邮箱已经加过了，要改点它后面的“改”');
  if (orig && orig !== box.address && cfg.mailboxes.some((b) => b.address === box.address)) throw fail('这个地址已经有了');
  if (rest.length >= MAX_BOXES) throw fail(`最多 ${MAX_BOXES} 个邮箱`);
  const at = old ? cfg.mailboxes.indexOf(old) : cfg.mailboxes.length;
  const next = [...cfg.mailboxes];
  next.splice(at, old ? 1 : 0, box);
  writeConfig({ mailboxes: next.filter((b, i, a) => a.findIndex((x) => x.address === b.address) === i) });
  writeMailState((m) => {
    m.tests = { ...(m.tests || {}) };
    delete m.tests[orig];
    delete m.tests[box.address];
  });
  return { ok: true, address: box.address };
}

/** 删掉一个邮箱：配置里去掉，归档里的信留着（客服邮件页不再显示这个邮箱） */
export async function removeMailbox(address) {
  canWrite();
  const a = String(address || '').trim().toLowerCase();
  const cfg = readConfig();
  if (!cfg.mailboxes.some((b) => b.address === a)) throw fail('没有这个邮箱', 404);
  writeConfig({ mailboxes: cfg.mailboxes.filter((b) => b.address !== a) });
  writeMailState((m) => {
    if (m.tests) delete m.tests[a];
  });
  const file = mailSource().file || OWN.mail;
  if (exists(file)) {
    const Db = await loadSqlite();
    let db;
    try {
      db = new Db(file);
      db.exec('pragma busy_timeout = 5000');
      db.prepare("update mailboxes set gone = 1 where box = ? and provider = 'imap'").run(a);
    } catch {} finally {
      db?.close();
    }
  }
  return { ok: true };
}

/** 试一个邮箱：登录收信、看收件箱、找已发送和垃圾邮件、登录发信（不发信） */
export async function testMailboxConnect(address) {
  if (DEMO()) throw fail('示例里的邮箱是编的，试不了', 409);
  const s = mailSource();
  if (s.from !== 'own') throw fail('用的是本机原来的客服邮件归档，这里不用试', 409);
  const box = mailboxConfig(address);
  if (!box) throw fail('没有这个邮箱，先加上', 404);
  let r;
  try {
    r = await testMailbox(box);
  } catch (e) {
    r = { ok: false, imap: { ok: false, error: e.message }, smtp: { ok: false, error: '' } };
  }
  const err = (x) => (x?.error ? clean(x.error, 300) : null);
  const result = {
    at: new Date().toISOString(),
    ok: Boolean(r.ok),
    error: !r.imap.ok ? `收信：${err(r.imap)}` : !r.smtp.ok ? `发信：${err(r.smtp)}` : null,
    imap: r.imap.ok ? { ok: true, inbox: r.imap.inbox, sent: r.imap.sent ? clean(r.imap.sent, 80) : null, junk: r.imap.junk ? clean(r.imap.junk, 80) : null } : { ok: false, error: err(r.imap), auth: Boolean(r.imap.auth) },
    smtp: r.smtp.ok ? { ok: true } : { ok: false, error: err(r.smtp), auth: Boolean(r.smtp.auth) },
  };
  writeMailState((m) => {
    m.tests = { ...(m.tests || {}), [box.address]: result };
  });
  return result;
}
