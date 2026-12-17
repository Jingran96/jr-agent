// 测试用的假 IMAP、假 SMTP 服务器：在测试进程里开在 127.0.0.1 的随机端口，明文（客户端靠 JOT_MAIL_TLS=0 才肯连）。
// 只做 connectors/imap.mjs、smtp.mjs 用到的那几条命令，收到的每条命令都记下来（commands），测试据此断言没发信、没改信。
import net from 'node:net';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const internalDate = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
};
const sinceMs = (s) => {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(s);
  return Date.UTC(Number(m[3]), MON.findIndex((x) => x.toLowerCase() === m[2].toLowerCase()), Number(m[1]));
};

/** 拆命令参数：引号串、字面量（已经换成 Buffer）、括号里的一组、原子 */
function words(parts) {
  const out = [];
  for (const p of parts) {
    if (Buffer.isBuffer(p)) {
      out.push(p);
      continue;
    }
    const re = /"((?:[^"\\]|\\.)*)"|\(([^)]*)\)|(\S+)/g;
    let m;
    while ((m = re.exec(p))) out.push(m[1] != null ? m[1].replace(/\\(.)/g, '$1') : m[2] != null ? `(${m[2]})` : m[3]);
  }
  return out;
}

const inSet = (set, n, max) => set.split(',').some((r) => {
  const [a, b] = r.split(':').map((x) => (x === '*' ? max : Number(x)));
  if (b === undefined) return n === a;
  return n >= Math.min(a, b) && n <= Math.max(a, b);
});

/**
 * 假 IMAP。opts：
 *   user、password                  登录用的
 *   caps                            CAPABILITY 里的（默认 IMAP4rev1 AUTH=PLAIN SASL-IR SPECIAL-USE LITERAL+）
 *   folders: [{ name, flags: ['\\Sent'], uidvalidity, messages: [{ uid, raw, flags: ['\\Seen'], date(ms) }] }]
 * 返回 { port, commands, logins, folder(name), add(name, msg), close() }
 */
export async function fakeImap({ user, password, caps = 'IMAP4rev1 AUTH=PLAIN SASL-IR SPECIAL-USE LITERAL+', folders = [] } = {}) {
  const state = {
    commands: [],
    logins: 0,
    failedLogins: 0,
    folders: folders.map((f) => ({ name: f.name, flags: f.flags || [], uidvalidity: f.uidvalidity || 1, uidnext: 1, messages: [] })),
  };
  const folder = (name) => state.folders.find((f) => f.name === name);
  const add = (name, { uid, raw, flags = [], date = Date.now() }) => {
    const f = folder(name);
    const u = uid || f.uidnext;
    f.messages.push({ uid: u, raw: Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8'), flags: new Set(flags), date });
    f.messages.sort((a, b) => a.uid - b.uid);
    f.uidnext = Math.max(f.uidnext, u + 1);
    return u;
  };
  for (const f of folders) for (const m of f.messages || []) add(f.name, m);
  const capLine = () => caps;

  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    let parts = [];
    let need = 0; // 还要读多少字节的字面量
    let waitAuth = null; // AUTHENTICATE PLAIN 没带初始数据：等下一行
    let selected = null;
    let authed = false;
    const send = (s) => sock.write(s);
    sock.on('error', () => {});
    send(`* OK [CAPABILITY ${capLine()}] fake imap ready\r\n`);

    const okLogin = (u, p) => {
      if (u === user && p === password) {
        authed = true;
        state.logins++;
        return true;
      }
      state.failedLogins++;
      return false;
    };

    const search = (f, args) => {
      let list = [...f.messages];
      const max = f.messages.at(-1)?.uid || 0;
      for (let i = 0; i < args.length; i++) {
        const a = String(args[i]).toUpperCase();
        if (a === 'SINCE') {
          const t = sinceMs(String(args[++i]));
          list = list.filter((m) => m.date >= t);
        } else if (a === 'UNSEEN') list = list.filter((m) => !m.flags.has('\\Seen'));
        else if (a === 'UID') {
          const set = String(args[++i]);
          // n:* 按 RFC 总会带上最大的那个
          list = list.filter((m) => inSet(set, m.uid, max) || (set.endsWith(':*') && m.uid === max));
        } else if (a === 'HEADER') {
          const name = String(args[++i]).toLowerCase();
          const val = String(args[++i]).toLowerCase();
          list = list.filter((m) => {
            const head = m.raw.toString('latin1').split(/\r?\n\r?\n/)[0].toLowerCase();
            return head.split(/\r?\n/).some((l) => l.startsWith(`${name}:`) && l.includes(val));
          });
        } else if (a === 'ALL') {
          // 全部
        } else throw new Error(`fake imap: 不认识的搜索条件 ${a}`);
      }
      return list.map((m) => m.uid);
    };

    const handle = (line, lits) => {
      const m = /^(\S+) (.*)$/.exec(line);
      if (!m) return;
      const [, tag, rest] = m;
      const all = words([rest, ...lits]);
      const cmd = String(all[0]).toUpperCase();
      state.commands.push(cmd === 'AUTHENTICATE' || cmd === 'LOGIN' ? cmd : rest);
      const ok = (t = 'done') => send(`${tag} OK ${t}\r\n`);
      const no = (t) => send(`${tag} NO ${t}\r\n`);
      if (cmd === 'CAPABILITY') {
        send(`* CAPABILITY ${capLine()}\r\n`);
        return ok();
      }
      if (cmd === 'LOGOUT') {
        send('* BYE bye\r\n');
        ok();
        return sock.end();
      }
      if (cmd === 'LOGIN') {
        const u = Buffer.isBuffer(all[1]) ? all[1].toString('utf8') : String(all[1]);
        const p = Buffer.isBuffer(all[2]) ? all[2].toString('utf8') : String(all[2]);
        return okLogin(u, p) ? ok('LOGIN completed') : no('[AUTHENTICATIONFAILED] Invalid credentials');
      }
      if (cmd === 'AUTHENTICATE') {
        const check = (b64) => {
          const [, u, p] = Buffer.from(b64, 'base64').toString('utf8').split('\0');
          return okLogin(u, p) ? ok(`[CAPABILITY ${capLine()}] Authenticated`) : no('[AUTHENTICATIONFAILED] Invalid credentials (Failure)');
        };
        if (all[2]) return check(String(all[2]));
        waitAuth = check;
        return send('+ \r\n');
      }
      if (!authed) return send(`${tag} BAD login first\r\n`);
      if (cmd === 'LIST') {
        for (const f of state.folders) send(`* LIST (${f.flags.join(' ')}) "/" "${f.name}"\r\n`);
        return ok('LIST completed');
      }
      if (cmd === 'EXAMINE' || cmd === 'SELECT') {
        const f = folder(Buffer.isBuffer(all[1]) ? all[1].toString('utf8') : String(all[1]));
        if (!f) return no('no such folder');
        selected = f;
        send(`* ${f.messages.length} EXISTS\r\n`);
        send(`* OK [UIDVALIDITY ${f.uidvalidity}] UIDs valid\r\n`);
        send(`* OK [UIDNEXT ${f.uidnext}] next\r\n`);
        return ok(`[${cmd === 'EXAMINE' ? 'READ-ONLY' : 'READ-WRITE'}] opened`);
      }
      if (cmd === 'APPEND') {
        const f = folder(String(all[1]));
        if (!f) return no('[TRYCREATE] no such folder');
        const flags = String(all[2]).startsWith('(') ? String(all[2]).slice(1, -1).split(/\s+/).filter(Boolean) : [];
        const raw = all.find((x) => Buffer.isBuffer(x));
        const uid = add(f.name, { raw, flags });
        return ok(`[APPENDUID ${f.uidvalidity} ${uid}] APPEND completed`);
      }
      if (cmd === 'UID' && selected) {
        const sub = String(all[1]).toUpperCase();
        if (sub === 'SEARCH') {
          const uids = search(selected, all.slice(2));
          send(`* SEARCH${uids.map((u) => ` ${u}`).join('')}\r\n`);
          return ok('SEARCH completed');
        }
        if (sub === 'FETCH') {
          const set = String(all[2]);
          const items = String(all[3]).toUpperCase();
          const max = selected.messages.at(-1)?.uid || 0;
          selected.messages.forEach((msg, i) => {
            if (!inSet(set, msg.uid, max)) return;
            let head = `* ${i + 1} FETCH (UID ${msg.uid} FLAGS (${[...msg.flags].join(' ')}) INTERNALDATE "${internalDate(msg.date)}" RFC822.SIZE ${msg.raw.length}`;
            const part = /BODY(?:\.PEEK)?\[\]<0\.(\d+)>/.exec(items);
            if (part) {
              const body = msg.raw.subarray(0, Number(part[1]));
              send(`${head} BODY[]<0> {${body.length}}\r\n`);
              send(body);
              send(')\r\n');
            } else send(`${head})\r\n`);
          });
          return ok('FETCH completed');
        }
      }
      return send(`${tag} BAD not supported here\r\n`);
    };

    const pump = () => {
      for (;;) {
        if (need) {
          if (buf.length < need) return;
          parts.push(buf.subarray(0, need));
          buf = buf.subarray(need);
          need = 0;
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.toString('utf8', 0, nl);
        buf = buf.subarray(nl + 2);
        if (waitAuth) {
          const f = waitAuth;
          waitAuth = null;
          f(line.trim());
          continue;
        }
        const lit = /\{(\d+)(\+?)\}$/.exec(line);
        if (lit) {
          parts.push(line.slice(0, lit.index));
          need = Number(lit[1]);
          if (!lit[2]) send('+ go ahead\r\n');
          continue;
        }
        const text = [...parts.filter((p) => !Buffer.isBuffer(p)), line].join('');
        const lits = parts.filter((p) => Buffer.isBuffer(p));
        parts = [];
        // 字面量放在参数最后（只有 LOGIN、APPEND 会带，都在最后）
        handle(text, lits);
      }
    };
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      try {
        pump();
      } catch (e) {
        sock.write(`* BAD ${e.message}\r\n`);
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: server.address().port,
    state,
    commands: state.commands,
    folder,
    add,
    close: () => new Promise((r) => {
      server.close(() => r());
      server.unref();
    }),
  };
}

/**
 * 假 SMTP。opts：user、password、mechs（EHLO 里的 AUTH，默认 'PLAIN LOGIN'）、onMessage({ from, to, data })
 * 返回 { port, commands, messages: [{ from, to, raw（线上原样，点还没去）, data（去掉多加的点以后） }], hooks（可以换 onMessage）, close() }
 */
export async function fakeSmtp({ user, password, mechs = 'PLAIN LOGIN', onMessage = null } = {}) {
  const st = { commands: [], messages: [], logins: 0 };
  const hooks = { onMessage };
  const server = net.createServer((sock) => {
    let buf = '';
    let mode = 'cmd';
    let authStep = null;
    let authUser = '';
    let env = { from: '', to: [] };
    let raw = '';
    let authed = false;
    const send = (s) => sock.write(`${s}\r\n`);
    sock.on('error', () => {});
    send('220 fake.smtp ESMTP ready');
    const login = (u, p) => {
      if (u === user && p === password) {
        authed = true;
        st.logins++;
        return send('235 2.7.0 Authentication successful');
      }
      return send('535 5.7.8 Username and Password not accepted');
    };
    const line = (l) => {
      if (mode === 'data') {
        if (l === '.') {
          mode = 'cmd';
          const data = raw.split('\r\n').map((x) => (x.startsWith('..') ? x.slice(1) : x)).join('\r\n');
          const msg = { ...env, raw, data };
          st.messages.push(msg);
          hooks.onMessage?.(msg);
          env = { from: '', to: [] };
          raw = '';
          return send('250 2.0.0 OK queued as FAKE123');
        }
        raw += (raw ? '\r\n' : '') + l;
        return;
      }
      if (authStep === 'user') {
        authUser = Buffer.from(l, 'base64').toString('utf8');
        authStep = 'pass';
        return send('334 UGFzc3dvcmQ6');
      }
      if (authStep === 'pass') {
        authStep = null;
        return login(authUser, Buffer.from(l, 'base64').toString('utf8'));
      }
      const verb = l.split(' ')[0].toUpperCase();
      st.commands.push(verb === 'AUTH' ? `AUTH ${l.split(' ')[1].toUpperCase()}` : l);
      if (verb === 'EHLO') return sock.write(`250-fake.smtp hello\r\n250-AUTH ${mechs}\r\n250-8BITMIME\r\n250 SIZE 10000000\r\n`);
      if (verb === 'HELO') return send('250 fake.smtp');
      if (verb === 'AUTH') {
        const [, mech, init] = l.split(' ');
        if (!mechs.split(' ').includes(mech.toUpperCase())) return send('504 5.5.4 mechanism not supported');
        if (mech.toUpperCase() === 'PLAIN') {
          const [, u, p] = Buffer.from(init || '', 'base64').toString('utf8').split('\0');
          return login(u, p);
        }
        authStep = 'user';
        return send('334 VXNlcm5hbWU6');
      }
      if (verb === 'QUIT') {
        send('221 2.0.0 bye');
        return sock.end();
      }
      if (!authed) return send('530 5.7.0 Authentication required');
      if (verb === 'MAIL') {
        env.from = /<([^>]*)>/.exec(l)?.[1] || '';
        return send('250 2.1.0 OK');
      }
      if (verb === 'RCPT') {
        env.to.push(/<([^>]*)>/.exec(l)?.[1] || '');
        return send('250 2.1.5 OK');
      }
      if (verb === 'DATA') {
        mode = 'data';
        return send('354 Go ahead');
      }
      if (verb === 'RSET' || verb === 'NOOP') return send('250 OK');
      return send('502 5.5.1 not implemented');
    };
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const l = buf.slice(0, i);
        buf = buf.slice(i + 2);
        line(l);
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: server.address().port,
    commands: st.commands,
    messages: st.messages,
    state: st,
    hooks,
    close: () => new Promise((r) => {
      server.close(() => r());
      server.unref();
    }),
  };
}

/** 拼一封测试用的信（CRLF 换行） */
export function eml({ from, to, subject, id, inReplyTo, references, date = new Date(), body = 'Hello', headers = [] }) {
  const lines = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${new Date(date).toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${id}`,
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
    ...(references ? [`References: ${references}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    ...headers,
    '',
    body,
  ];
  return Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf8');
}
