// 最小的 IMAP4rev1 客户端（RFC 3501），只做客服邮件归档要的几样：
// 登录（LOGIN / AUTHENTICATE PLAIN）、列文件夹（认 \Sent \Junk）、只读打开（EXAMINE）、按 UID 搜信和取信、
// 往“已发送”里放一份（APPEND）、退出。取信用 BODY.PEEK，不会把信标成已读。
// 默认走 TLS（993 直接 TLS；143 用 STARTTLS）。JOT_MAIL_TLS=0 只给测试用：连本机的假服务器时不加密。
import net from 'node:net';
import tls from 'node:tls';

export class MailNetError extends Error {
  constructor(message, { auth = false, code = '' } = {}) {
    super(message);
    this.auth = auth;
    this.code = code;
  }
}

const LOCAL = new Set(['127.0.0.1', 'localhost', '::1']);
/** 测试开关：只有连本机时 JOT_MAIL_TLS=0 才不加密，连外面的服务器一律加密 */
export const plainOk = (host) => process.env.JOT_MAIL_TLS === '0' && LOCAL.has(String(host));

/** 网络错误换成一句看得懂的话 */
export function netError(e, host, port, what = '邮箱服务器') {
  const code = e?.code || '';
  if (e instanceof MailNetError) return e;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new MailNetError(`找不到${what} ${host}：地址写错了，或者这台电脑没联网`, { code });
  if (code === 'ECONNREFUSED') return new MailNetError(`${what} ${host}:${port} 拒绝连接：端口可能不对`, { code });
  if (code === 'ETIMEDOUT' || code === 'TIMEOUT') return new MailNetError(`连 ${host}:${port} 超时：端口可能不对，或者网络连不上`, { code });
  if (code === 'ECONNRESET' || code === 'EPIPE') return new MailNetError(`${what}把连接断了`, { code });
  if (/wrong version number|ssl3_get_record|packet length too long|unknown protocol/i.test(e?.message || '')) {
    return new MailNetError(`${host}:${port} 不是直接加密的端口：换成 STARTTLS（或换端口）再试`, { code: 'TLS' });
  }
  if (/certificate|self.signed|CERT_|UNABLE_TO_VERIFY/i.test(`${code} ${e?.message || ''}`)) return new MailNetError(`${host} 的证书不对：服务器地址可能写错了`, { code: 'CERT' });
  return new MailNetError(`连 ${host}:${port} 出错：${String(e?.message || e).slice(0, 200)}`, { code });
}

/** 连上服务器：secure=true 直接 TLS，否则先明文（之后要 STARTTLS） */
export function openSocket({ host, port, secure, timeout = 20_000 }) {
  return new Promise((resolve, reject) => {
    const plain = plainOk(host);
    const sock = secure && !plain
      ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, minVersion: 'TLSv1.2' })
      : net.connect({ host, port });
    const fail = (e) => {
      clearTimeout(timer);
      sock.destroy();
      reject(netError(e, host, port));
    };
    const timer = setTimeout(() => fail(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })), timeout);
    sock.once(secure && !plain ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer);
      sock.off('error', fail);
      resolve(sock);
    });
    sock.once('error', fail);
  });
}

/** STARTTLS 之后把明文连接升级成 TLS */
export function upgradeSocket(sock, host, timeout = 20_000) {
  if (plainOk(host)) return Promise.resolve(sock);
  return new Promise((resolve, reject) => {
    sock.removeAllListeners('data');
    sock.removeAllListeners('close');
    sock.removeAllListeners('error');
    const t = tls.connect({ socket: sock, servername: net.isIP(host) ? undefined : host, minVersion: 'TLSv1.2' });
    const timer = setTimeout(() => {
      t.destroy();
      reject(new MailNetError(`${host} 的 STARTTLS 超时`, { code: 'TIMEOUT' }));
    }, timeout);
    t.once('secureConnect', () => {
      clearTimeout(timer);
      resolve(t);
    });
    t.once('error', (e) => {
      clearTimeout(timer);
      reject(netError(e, host, 'STARTTLS'));
    });
  });
}

// ---------- 文件夹名：修改过的 UTF-7（RFC 3501 5.1.3） ----------
export function decodeMutf7(s) {
  return String(s).replace(/&([^-]*)-/g, (m, b) => {
    if (!b) return '&';
    const bytes = Buffer.from(b.replace(/,/g, '/'), 'base64');
    let out = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    return out;
  });
}
export function encodeMutf7(s) {
  return String(s).replace(/&/g, '&-').replace(/[^\x20-\x7e]+/g, (run) => {
    const b = Buffer.alloc(run.length * 2);
    for (let i = 0; i < run.length; i++) b.writeUInt16BE(run.charCodeAt(i), i * 2);
    return `&${b.toString('base64').replace(/=+$/, '').replace(/\//g, ',')}-`;
  });
}

// ---------- 读服务器的回应 ----------
/** 从缓冲里取出一条完整的回应（含 {n} 字面量）：{ segs: [行文字, 字面量 Buffer, 行文字…], end } */
export function takeResponse(buf) {
  const segs = [];
  let pos = 0;
  for (;;) {
    const nl = buf.indexOf('\r\n', pos);
    if (nl < 0) return null;
    const line = buf.toString('latin1', pos, nl);
    const m = /\{(\d+)\+?\}$/.exec(line);
    if (m) {
      const n = Number(m[1]);
      if (buf.length < nl + 2 + n) return null;
      segs.push(line, buf.subarray(nl + 2, nl + 2 + n));
      pos = nl + 2 + n;
      continue;
    }
    segs.push(line);
    return { segs, end: nl + 2 };
  }
}

/** 回应拆成词：原子是字符串、"带引号"是字符串、字面量是 Buffer、(…) 是数组、NIL 是 null */
export function tokenize(segs) {
  const root = [];
  const stack = [root];
  for (const seg of segs) {
    if (Buffer.isBuffer(seg)) {
      stack.at(-1).push(seg);
      continue;
    }
    let i = 0;
    while (i < seg.length) {
      const c = seg[i];
      if (c === ' ') {
        i++;
      } else if (c === '(') {
        const l = [];
        stack.at(-1).push(l);
        stack.push(l);
        i++;
      } else if (c === ')') {
        if (stack.length > 1) stack.pop();
        i++;
      } else if (c === '"') {
        let j = i + 1;
        let s = '';
        while (j < seg.length && seg[j] !== '"') {
          if (seg[j] === '\\' && j + 1 < seg.length) j++;
          s += seg[j];
          j++;
        }
        stack.at(-1).push(s);
        i = j + 1;
      } else if (c === '{' && /^\{\d+\+?\}$/.test(seg.slice(i))) {
        i = seg.length; // 后面那段就是字面量
      } else {
        let j = i;
        let depth = 0;
        while (j < seg.length) {
          const ch = seg[j];
          if (ch === '[') depth++;
          else if (ch === ']') depth--;
          else if (depth <= 0 && (ch === ' ' || ch === '(' || ch === ')')) break;
          j++;
        }
        const atom = seg.slice(i, j);
        stack.at(-1).push(atom.toUpperCase() === 'NIL' ? null : atom);
        i = j;
      }
    }
  }
  return root;
}

const str = (v) => (Buffer.isBuffer(v) ? v.toString('utf8') : v == null ? '' : String(v));

/** "17-Jul-1996 02:44:25 -0700" → 毫秒 */
export function parseInternalDate(s) {
  const m = /^\s*(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})\s*$/.exec(String(s || ''));
  if (!m) return null;
  const mon = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].toLowerCase());
  if (mon < 0) return null;
  const utc = Date.UTC(Number(m[3]), mon, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
  const off = (Number(m[8]) * 60 + Number(m[9])) * 60_000 * (m[7] === '-' ? -1 : 1);
  return utc - off;
}

/** SEARCH SINCE 要的日期：1-Dec-2025 */
export function imapDate(ms) {
  const d = new Date(ms);
  return `${d.getUTCDate()}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}-${d.getUTCFullYear()}`;
}

/** [1,2,3,5,7,8] → "1:3,5,7:8" */
export function uidSet(uids) {
  const s = [...new Set(uids.map(Number))].filter((n) => n > 0).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(j > i ? `${s[i]}:${s[j]}` : String(s[i]));
    i = j;
  }
  return out.join(',');
}

// 常见的“已发送”“垃圾邮件”文件夹名：服务器没标 \Sent \Junk 时按名字找
const SENT_NAMES = ['sent', 'sent items', 'sent messages', 'sent mail', '[gmail]/sent mail', '[google mail]/sent mail', 'inbox.sent', 'inbox/sent', '已发送', '已发送邮件', '已傳送', '寄件備份', 'gesendet', 'envoyés', 'enviados'];
const JUNK_NAMES = ['junk', 'spam', 'junk e-mail', 'junk email', 'bulk mail', '[gmail]/spam', '[google mail]/spam', 'inbox.junk', 'inbox.spam', 'inbox/junk', 'inbox/spam', '垃圾邮件', '垃圾箱', '垃圾郵件', 'spamverdacht'];

export class ImapClient {
  constructor({ host, port = 993, tls: secure = true, timeout = 60_000 } = {}) {
    this.host = host;
    this.port = Number(port);
    this.secure = secure !== false;
    this.timeout = timeout;
    this.buf = Buffer.alloc(0);
    this.seq = 0;
    this.cur = null;
    this.caps = new Set();
    this.closed = false;
    this.greeting = null;
  }

  async connect() {
    this.sock = await openSocket({ host: this.host, port: this.port, secure: this.secure, timeout: Math.min(this.timeout, 20_000) });
    this.attach();
    const g = await this.waitGreeting();
    if (!this.secure && !plainOk(this.host)) {
      await this.capability();
      if (!this.caps.has('STARTTLS')) throw new MailNetError(`${this.host}:${this.port} 不支持 STARTTLS，不加密的连接不连：换成 993 端口直接加密`);
      await this.run(['STARTTLS']);
      this.sock = await upgradeSocket(this.sock, this.host);
      this.buf = Buffer.alloc(0);
      this.attach();
      this.caps.clear();
    }
    const cap = /\[CAPABILITY ([^\]]*)\]/i.exec(g);
    if (cap && this.secure) this.setCaps(cap[1]);
    if (!this.caps.size) await this.capability();
    return this;
  }

  attach() {
    this.sock.on('data', (chunk) => this.onData(chunk));
    this.sock.on('error', (e) => this.fail(netError(e, this.host, this.port)));
    this.sock.on('close', () => {
      this.closed = true;
      this.fail(new MailNetError(`${this.host} 把连接断了`));
    });
  }

  waitGreeting() {
    return new Promise((resolve, reject) => {
      if (this.greeting) return resolve(this.greeting);
      this.onGreeting = { resolve, reject };
    });
  }

  fail(err, destroy = false) {
    const c = this.cur;
    this.cur = null;
    if (c) {
      clearTimeout(c.timer);
      c.reject(err);
    }
    if (this.onGreeting) {
      this.onGreeting.reject(err);
      this.onGreeting = null;
    }
    if (destroy) this.sock?.destroy();
  }

  setCaps(text) {
    this.caps = new Set(String(text).trim().split(/\s+/).map((c) => c.toUpperCase()));
  }

  /** 命令的计时：服务器一直有数据回来就不算超时 */
  arm(c, timeout) {
    clearTimeout(c.timer);
    c.timer = setTimeout(() => this.fail(new MailNetError(`${this.host} 太久没回应`, { code: 'TIMEOUT' }), true), timeout);
    c.timeout = timeout;
  }

  onData(chunk) {
    if (this.cur) this.arm(this.cur, this.cur.timeout);
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const r = takeResponse(this.buf);
      if (!r) return;
      this.buf = this.buf.subarray(r.end);
      this.handle(r.segs);
    }
  }

  handle(segs) {
    const first = segs[0];
    if (first.startsWith('+')) {
      const c = this.cur;
      if (c?.cont) c.cont(first.slice(1).trim());
      return;
    }
    if (first.startsWith('* ')) {
      if (!this.greeting) {
        this.greeting = first;
        const g = this.onGreeting;
        this.onGreeting = null;
        if (/^\* BYE/i.test(first)) g?.reject(new MailNetError(`服务器不让连：${first.slice(6, 200)}`));
        else g?.resolve(first);
        return;
      }
      if (/^\* CAPABILITY /i.test(first)) this.setCaps(first.slice(13));
      if (this.cur) this.cur.untagged.push(segs);
      return;
    }
    const c = this.cur;
    const m = /^(\S+) (OK|NO|BAD)\b ?(.*)$/i.exec(first);
    if (!c || !m || m[1] !== c.tag) return;
    this.cur = null;
    clearTimeout(c.timer);
    const status = m[2].toUpperCase();
    const text = m[3] || '';
    if (status === 'OK') {
      const cap = /\[CAPABILITY ([^\]]*)\]/i.exec(text);
      if (cap) this.setCaps(cap[1]);
      c.resolve({ text, untagged: c.untagged });
    } else {
      const auth = c.auth || /\[(AUTHENTICATIONFAILED|AUTHORIZATIONFAILED)\]/i.test(text);
      c.reject(new MailNetError(text.slice(0, 300) || `${status}`, { auth, code: status }));
    }
  }

  write(data) {
    if (!this.closed) this.sock.write(data);
  }

  /** 发一条命令。pieces 里的字符串照写，Buffer 作为字面量 {n} 发。opts.cont：服务器要更多内容时怎么回 */
  run(pieces, { auth = false, cont = null, timeout = this.timeout } = {}) {
    if (this.closed) return Promise.reject(new MailNetError(`${this.host} 的连接已经断了`));
    if (this.cur) return Promise.reject(new MailNetError('上一条命令还没回'));
    const tag = `J${++this.seq}`;
    return new Promise((resolve, reject) => {
      const c = { tag, untagged: [], resolve, reject, auth, cont: null };
      this.arm(c, timeout);
      this.cur = c;
      const steps = [];
      let text = `${tag} `;
      for (const p of pieces) {
        if (Buffer.isBuffer(p)) {
          steps.push({ text, lit: p });
          text = '';
        } else text += p;
      }
      steps.push({ text: `${text}\r\n`, lit: null });
      let k = 0;
      const next = () => {
        const s = steps[k++];
        if (!s) return;
        if (!s.lit) {
          this.write(s.text);
          c.cont = cont ? (t) => cont(t, (line) => this.write(`${line}\r\n`)) : null;
          return;
        }
        const plus = this.caps.has('LITERAL+');
        this.write(`${s.text}{${s.lit.length}${plus ? '+' : ''}}\r\n`);
        if (plus) {
          this.write(s.lit);
          next();
        } else {
          c.cont = () => {
            c.cont = null;
            this.write(s.lit);
            next();
          };
        }
      };
      next();
    });
  }

  /** 字符串参数：能用引号就用引号，有换行、非 ASCII 的用字面量 */
  static arg(s) {
    const v = String(s ?? '');
    return /^[\x20-\x7e]*$/.test(v) ? `"${v.replace(/[\\"]/g, '\\$&')}"` : Buffer.from(v, 'utf8');
  }

  async capability() {
    await this.run(['CAPABILITY']);
    return this.caps;
  }

  async login(user, password) {
    if (!user || !password) throw new MailNetError('要填登录名和密码', { auth: true });
    const plain = Buffer.from(`\0${user}\0${password}`, 'utf8').toString('base64');
    let r;
    try {
      if (this.caps.has('AUTH=PLAIN')) {
        if (this.caps.has('SASL-IR')) r = await this.run([`AUTHENTICATE PLAIN ${plain}`], { auth: true });
        else r = await this.run(['AUTHENTICATE PLAIN'], { auth: true, cont: (_, send) => send(plain) });
      } else if (this.caps.has('LOGINDISABLED')) {
        throw new MailNetError('服务器不让用密码登录（LOGINDISABLED）', { auth: true });
      } else {
        r = await this.run(['LOGIN ', ImapClient.arg(user), ' ', ImapClient.arg(password)], { auth: true });
      }
    } catch (e) {
      if (e instanceof MailNetError && (e.auth || e.code === 'NO')) {
        throw new MailNetError(`登录被拒：${scrub(e.message, [user, password]) || '用户名或密码不对'}`, { auth: true, code: e.code });
      }
      throw e;
    }
    if (!/\[CAPABILITY /i.test(r?.text || '')) await this.capability().catch(() => {});
    return this;
  }

  /** 全部文件夹：[{ name（发命令用的原名）, label（看得懂的名字）, flags:Set(小写), delim }] */
  async list() {
    let r;
    try {
      r = await this.run([this.caps.has('SPECIAL-USE') ? 'LIST "" "*" RETURN (SPECIAL-USE)' : 'LIST "" "*"']);
    } catch (e) {
      if (!this.caps.has('SPECIAL-USE')) throw e;
      r = await this.run(['LIST "" "*"']);
    }
    const out = [];
    for (const segs of r.untagged) {
      const t = tokenize(segs);
      if (t[0] !== '*' || !/^X?LIST$/i.test(t[1])) continue;
      const flags = new Set((Array.isArray(t[2]) ? t[2] : []).map((f) => String(f).toLowerCase()));
      const name = str(t[4]);
      if (!name) continue;
      out.push({ name, label: decodeMutf7(name), flags, delim: t[3] == null ? '' : str(t[3]) });
    }
    return out;
  }

  /** 收件箱、已发送、垃圾邮件各是哪个文件夹（找不到就是 null） */
  async folders() {
    const all = (await this.list()).filter((f) => !f.flags.has('\\noselect') && !f.flags.has('\\nonexistent'));
    const by = (flag, names) => all.find((f) => f.flags.has(flag))
      || all.find((f) => names.includes(f.label.toLowerCase()))
      || all.find((f) => names.includes(f.label.split(f.delim || '/').pop().toLowerCase()));
    return {
      inbox: all.find((f) => f.name.toUpperCase() === 'INBOX')?.name || 'INBOX',
      sent: by('\\sent', SENT_NAMES)?.name || null,
      junk: (by('\\junk', JUNK_NAMES) || all.find((f) => f.flags.has('\\spam')))?.name || null,
      all,
    };
  }

  /** 只读打开一个文件夹：{ exists, uidvalidity, uidnext } */
  async examine(name) {
    const r = await this.run(['EXAMINE ', ImapClient.arg(name)]);
    const out = { exists: 0, uidvalidity: 0, uidnext: 0 };
    for (const segs of r.untagged) {
      const line = segs[0];
      let m;
      if ((m = /^\* (\d+) EXISTS/i.exec(line))) out.exists = Number(m[1]);
      if ((m = /\[UIDVALIDITY (\d+)\]/i.exec(line))) out.uidvalidity = Number(m[1]);
      if ((m = /\[UIDNEXT (\d+)\]/i.exec(line))) out.uidnext = Number(m[1]);
    }
    this.selected = name;
    return out;
  }

  /** UID SEARCH，返回 UID 列表（从小到大） */
  async search(criteria) {
    const r = await this.run([`UID SEARCH ${criteria}`]);
    const out = [];
    for (const segs of r.untagged) {
      const m = /^\* SEARCH\b(.*)$/i.exec(segs[0]);
      if (m) for (const n of m[1].trim().split(/\s+/)) if (/^\d+$/.test(n)) out.push(Number(n));
    }
    return [...new Set(out)].sort((a, b) => a - b);
  }

  /** 取信：[{ uid, flags:Set, internaldate(毫秒), size, body:Buffer }]；maxBytes 只取前面这么多 */
  async fetch(uids, { maxBytes = 2_000_000, body = true } = {}) {
    if (!uids.length) return [];
    const items = `UID FLAGS INTERNALDATE RFC822.SIZE${body ? ` BODY.PEEK[]<0.${maxBytes}>` : ''}`;
    const r = await this.run([`UID FETCH ${uidSet(uids)} (${items})`]);
    const out = [];
    for (const segs of r.untagged) {
      const t = tokenize(segs);
      if (t[0] !== '*' || String(t[2]).toUpperCase() !== 'FETCH' || !Array.isArray(t[3])) continue;
      const kv = t[3];
      const m = { uid: 0, flags: new Set(), internaldate: null, size: 0, body: null };
      for (let i = 0; i + 1 < kv.length; i += 2) {
        const k = String(kv[i]).toUpperCase();
        const v = kv[i + 1];
        if (k === 'UID') m.uid = Number(v);
        else if (k === 'FLAGS') m.flags = new Set((Array.isArray(v) ? v : []).map((f) => String(f).toLowerCase()));
        else if (k === 'INTERNALDATE') m.internaldate = parseInternalDate(str(v));
        else if (k === 'RFC822.SIZE') m.size = Number(v) || 0;
        else if (k.startsWith('BODY[')) m.body = Buffer.isBuffer(v) ? v : Buffer.from(str(v), 'latin1');
      }
      if (m.uid) out.push(m);
    }
    return out;
  }

  /** 往文件夹里放一封信（发出去的信放进“已发送”） */
  async append(folder, eml, flags = ['\\Seen']) {
    const buf = Buffer.isBuffer(eml) ? eml : Buffer.from(String(eml), 'utf8');
    await this.run(['APPEND ', ImapClient.arg(folder), ` (${flags.join(' ')}) `, buf]);
  }

  async logout() {
    if (this.closed) return;
    try {
      await this.run(['LOGOUT'], { timeout: 5_000 });
    } catch {}
    this.close();
  }

  close() {
    this.closed = true;
    this.sock?.removeAllListeners('close');
    this.sock?.destroy();
  }
}

/** 错误里不能带出登录名、密码 */
export function scrub(text, secrets) {
  let s = String(text || '');
  for (const v of secrets) if (v && String(v).length >= 3) s = s.split(String(v)).join('***');
  return s.replace(/AUTHENTICATE PLAIN \S+/gi, 'AUTHENTICATE PLAIN ***');
}

/** 连上并登录；cfg = { host, port, tls, user, password } */
export async function imapLogin(cfg, { timeout = 60_000 } = {}) {
  const c = new ImapClient({ host: cfg.host, port: cfg.port, tls: cfg.tls, timeout });
  try {
    await c.connect();
    await c.login(cfg.user, cfg.password);
    return c;
  } catch (e) {
    c.close();
    throw e;
  }
}
