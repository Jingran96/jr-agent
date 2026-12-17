// 最小的 SMTP 发信客户端（RFC 5321 + 提交端口）：465 直接 TLS、587 用 STARTTLS，
// EHLO、AUTH PLAIN / LOGIN、MAIL FROM / RCPT TO / DATA（行首的点要多加一个）、QUIT。
// smtpCheck 只登录不发信（“试一下”用）；smtpSend 才真的发。JOT_MAIL_TLS=0 只给测试连本机的假服务器用。
import { MailNetError, openSocket, upgradeSocket, plainOk, netError, scrub } from './imap.mjs';

/** 正文按 SMTP 的规矩：换行统一成 CRLF，行首的 . 变成 ..，最后以 CRLF.CRLF 结束 */
export function dotStuff(data) {
  let s = Buffer.isBuffer(data) ? data.toString('latin1') : String(data);
  s = s.replace(/\r?\n/g, '\r\n').replace(/(^|\r\n)\./g, '$1..');
  if (!s.endsWith('\r\n')) s += '\r\n';
  return Buffer.from(`${s}.\r\n`, 'latin1');
}

class SmtpConn {
  constructor({ host, port = 465, tls: secure = true, timeout = 60_000 }) {
    this.host = host;
    this.port = Number(port);
    this.secure = secure !== false;
    this.timeout = timeout;
    this.buf = '';
    this.lines = [];
    this.waiter = null;
    this.caps = new Map();
  }

  async connect() {
    this.sock = await openSocket({ host: this.host, port: this.port, secure: this.secure, timeout: Math.min(this.timeout, 20_000) });
    this.attach();
    const g = await this.reply();
    if (g.code !== 220) throw new MailNetError(`发信服务器不让连：${g.text.slice(0, 200)}`);
    await this.ehlo();
    if (!this.secure && !plainOk(this.host)) {
      if (!this.caps.has('STARTTLS')) throw new MailNetError(`${this.host}:${this.port} 不支持 STARTTLS，不加密的连接不连：换成 465 端口直接加密`);
      await this.cmd('STARTTLS', [220]);
      this.sock = await upgradeSocket(this.sock, this.host);
      this.buf = '';
      this.attach();
      await this.ehlo();
    }
    return this;
  }

  attach() {
    this.sock.on('data', (d) => this.onData(d.toString('latin1')));
    this.sock.on('error', (e) => this.fail(netError(e, this.host, this.port, '发信服务器')));
    this.sock.on('close', () => this.fail(new MailNetError(`${this.host} 把连接断了`)));
  }

  onData(d) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      this.lines.push(line);
      if (/^\d{3}(?: |$)/.test(line)) {
        const all = this.lines;
        this.lines = [];
        const w = this.waiter;
        this.waiter = null;
        if (w) {
          clearTimeout(w.timer);
          w.resolve({ code: Number(line.slice(0, 3)), text: all.map((l) => l.slice(4)).join('\n'), lines: all });
        }
      }
    }
  }

  fail(err) {
    const w = this.waiter;
    this.waiter = null;
    if (w) {
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  reply() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        this.sock.destroy();
        reject(new MailNetError(`${this.host} 太久没回应`, { code: 'TIMEOUT' }));
      }, this.timeout);
      this.waiter = { resolve, reject, timer };
    });
  }

  async cmd(line, ok, { secret = false } = {}) {
    const p = this.reply();
    this.sock.write(`${line}\r\n`);
    const r = await p;
    if (!ok.includes(r.code)) {
      const what = secret ? '' : `${line.split(' ')[0]} `;
      throw new MailNetError(`${what}被拒（${r.code}）：${r.text.slice(0, 300)}`, { code: String(r.code), auth: r.code === 535 || r.code === 534 });
    }
    return r;
  }

  async ehlo() {
    let r;
    try {
      r = await this.cmd('EHLO localhost', [250]);
    } catch {
      r = await this.cmd('HELO localhost', [250]);
    }
    this.caps = new Map();
    for (const l of r.lines.slice(1)) {
      const [k, ...rest] = l.slice(4).trim().split(/\s+/);
      if (k) this.caps.set(k.toUpperCase(), rest.map((x) => x.toUpperCase()));
    }
  }

  async auth(user, password) {
    if (!user || !password) throw new MailNetError('要填登录名和密码', { auth: true });
    const mechs = this.caps.get('AUTH') || [];
    try {
      if (mechs.includes('PLAIN') || !mechs.includes('LOGIN')) {
        await this.cmd(`AUTH PLAIN ${Buffer.from(`\0${user}\0${password}`, 'utf8').toString('base64')}`, [235], { secret: true });
        return 'PLAIN';
      }
      await this.cmd('AUTH LOGIN', [334]);
      await this.cmd(Buffer.from(user, 'utf8').toString('base64'), [334], { secret: true });
      await this.cmd(Buffer.from(password, 'utf8').toString('base64'), [235], { secret: true });
      return 'LOGIN';
    } catch (e) {
      if (e instanceof MailNetError && /^5\d\d$/.test(e.code)) {
        throw new MailNetError(`发信登录被拒${scrub(e.message, [user, password]).replace(/^(AUTH )?被拒/, '')}`, { auth: true, code: e.code });
      }
      throw e;
    }
  }

  async quit() {
    try {
      const p = this.reply();
      this.sock.write('QUIT\r\n');
      await Promise.race([p, new Promise((r) => setTimeout(r, 3000))]);
    } catch {}
    this.close();
  }

  close() {
    this.waiter = null;
    this.sock?.removeAllListeners('close');
    this.sock?.destroy();
  }
}

/** 只试登录：连上、EHLO、AUTH、QUIT，不发信。返回 { auth: 'PLAIN' | 'LOGIN' } */
export async function smtpCheck(cfg, { timeout = 30_000 } = {}) {
  const c = new SmtpConn({ host: cfg.host, port: cfg.port, tls: cfg.tls, timeout });
  try {
    await c.connect();
    const auth = await c.auth(cfg.user, cfg.password);
    await c.quit();
    return { auth };
  } finally {
    c.close();
  }
}

/**
 * 发一封信：cfg 是发信服务器和登录，from 是发件地址，to 是收件人地址列表，eml 是整封信（RFC 5322 原文）。
 * 返回 { accepted: [...], response }（服务器最后那句，多半带队列号）
 */
export async function smtpSend(cfg, { from, to, eml }, { timeout = 60_000 } = {}) {
  const rcpts = [...new Set((Array.isArray(to) ? to : [to]).map((a) => String(a || '').trim()).filter(Boolean))];
  if (!from || !rcpts.length) throw new MailNetError('要有发件人和收件人');
  if ([from, ...rcpts].some((a) => /[\r\n<>\s]/.test(a))) throw new MailNetError('邮箱地址里有不该有的字符');
  const c = new SmtpConn({ host: cfg.host, port: cfg.port, tls: cfg.tls, timeout });
  try {
    await c.connect();
    await c.auth(cfg.user, cfg.password);
    await c.cmd(`MAIL FROM:<${from}>`, [250]);
    const accepted = [];
    for (const r of rcpts) {
      await c.cmd(`RCPT TO:<${r}>`, [250, 251]);
      accepted.push(r);
    }
    await c.cmd('DATA', [354]);
    const p = c.reply();
    c.sock.write(dotStuff(eml));
    const done = await p;
    if (done.code !== 250) throw new MailNetError(`信没发出去（${done.code}）：${done.text.slice(0, 300)}`, { code: String(done.code) });
    await c.quit();
    return { accepted, response: done.text.slice(0, 300) };
  } finally {
    c.close();
  }
}
