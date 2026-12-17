// 测试用的假 Postgres：说够 connectors/pg.mjs 要用的那点协议（SSLRequest、SCRAM-SHA-256 / md5 / 明文登录、
// 扩展查询），查询交给 handler(sql, params) 回答。只在本机的随机端口上听，不连任何真的库。
//
//   const db = await fakePg({ user: 'stats_reader', password: '…', auth: 'scram', tls: { key, cert }, handler });
//   db.port、db.calls（每次查询的 { sql, params }）、db.close()
// handler 返回 { fields: [[列名, 类型 oid]], rows: [[文字或 null, …]] }，或者 { error: { code, message } }
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

const msg = (type, ...parts) => {
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
  const head = Buffer.alloc(5);
  head.write(type, 0, 'latin1');
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const i16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeInt16BE(n);
  return b;
};
const i32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};
const z = (s) => Buffer.from(`${s}\0`);
const errorMsg = (code, message) => msg('E', z('SERROR'), z('VERROR'), z(`C${code}`), z(`M${message}`), Buffer.from([0]));
const ready = () => msg('Z', 'I');
const hmac = (k, t) => createHmac('sha256', k).update(t).digest();
const sha = (b) => createHash('sha256').update(b).digest();
const md5 = (b) => createHash('md5').update(b).digest('hex');

export async function fakePg({ user = 'stats_reader', password = 'pw', auth = 'scram', tls: tlsOpts = null, handler = () => ({ fields: [], rows: [] }), badSignature = false, extraAfterSsl = false } = {}) {
  const calls = [];
  const sockets = new Set();
  const server = net.createServer((raw) => {
    sockets.add(raw);
    raw.on('close', () => sockets.delete(raw));
    raw.on('error', () => {});
    serve(raw);
  });

  function serve(raw) {
    let sock = raw;
    let buf = Buffer.alloc(0);
    let started = false;
    let scram = null;
    let pending = [];
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (!started) {
          if (buf.length < 8) return;
          const len = buf.readInt32BE(0);
          if (buf.length < len) return;
          const code = buf.readInt32BE(4);
          const body = buf.subarray(8, len);
          buf = buf.subarray(len);
          if (code === 80877103) {
            if (tlsOpts) {
              sock.removeListener('data', onData);
              sock.write(extraAfterSsl ? 'SZ' : 'S');
              const t = new tls.TLSSocket(sock, { isServer: true, key: tlsOpts.key, cert: tlsOpts.cert });
              t.on('error', () => {});
              sock = t;
              t.on('data', onData);
            } else sock.write('N');
            continue;
          }
          started = true;
          const parts = body.toString('utf8').split('\0');
          const params = {};
          for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) params[parts[i]] = parts[i + 1];
          if (params.user !== user) {
            sock.write(errorMsg('28000', `role "${params.user}" does not exist`));
            sock.end();
            return;
          }
          if (auth === 'trust') finishLogin();
          else if (auth === 'cleartext') sock.write(msg('R', i32(3)));
          else if (auth === 'md5') {
            scram = { salt: randomBytes(4) };
            sock.write(msg('R', i32(5), scram.salt));
          } else sock.write(msg('R', i32(10), z('SCRAM-SHA-256'), Buffer.from([0])));
          continue;
        }
        if (buf.length < 5) return;
        const type = String.fromCharCode(buf[0]);
        const len = buf.readInt32BE(1);
        if (buf.length < len + 1) return;
        const body = buf.subarray(5, len + 1);
        buf = buf.subarray(len + 1);
        handle(type, body);
      }
    };
    sock.on('data', onData);

    function finishLogin() {
      sock.write(Buffer.concat([
        msg('R', i32(0)),
        msg('S', z('server_version'), z('16.0')),
        msg('K', i32(1), i32(2)),
        ready(),
      ]));
    }

    function handle(type, body) {
      if (type === 'p') return password_(body);
      if (type === 'X') return sock.end();
      if (type === 'S') return runSync();
      pending.push({ type, body });
    }

    function password_(body) {
      if (auth === 'cleartext') {
        if (body.toString('utf8').replace(/\0$/, '') === password) return finishLogin();
        return badPassword();
      }
      if (auth === 'md5') {
        const want = `md5${md5(Buffer.concat([Buffer.from(md5(password + user)), scram.salt]))}`;
        if (body.toString('utf8').replace(/\0$/, '') === want) return finishLogin();
        return badPassword();
      }
      if (!scram) {
        // SASLInitialResponse：机制名、长度、client-first
        const end = body.indexOf(0);
        const first = body.subarray(end + 5).toString('utf8');
        const bare = first.slice(first.indexOf(',', first.indexOf(',') + 1) + 1);
        const cnonce = /r=([^,]+)/.exec(bare)[1];
        const salt = randomBytes(16);
        const nonce = cnonce + randomBytes(12).toString('base64');
        const serverFirst = `r=${nonce},s=${salt.toString('base64')},i=4096`;
        scram = { bare, serverFirst, salt, nonce };
        sock.write(msg('R', i32(11), serverFirst));
        return;
      }
      const final = body.toString('utf8');
      const withoutProof = final.slice(0, final.lastIndexOf(',p='));
      const proof = Buffer.from(final.slice(final.lastIndexOf(',p=') + 3), 'base64');
      const salted = pbkdf2Sync(password, scram.salt, 4096, 32, 'sha256');
      const clientKey = hmac(salted, 'Client Key');
      const storedKey = sha(clientKey);
      const authMsg = `${scram.bare},${scram.serverFirst},${withoutProof}`;
      const sig = hmac(storedKey, authMsg);
      const recovered = Buffer.from(proof.map((b, i) => b ^ sig[i]));
      if (!withoutProof.includes(`r=${scram.nonce}`) || proof.length !== 32 || !timingSafeEqual(sha(recovered), storedKey)) return badPassword();
      const serverSig = badSignature ? randomBytes(32) : hmac(hmac(salted, 'Server Key'), authMsg);
      sock.write(msg('R', i32(12), `v=${serverSig.toString('base64')}`));
      finishLogin();
    }

    function badPassword() {
      sock.write(errorMsg('28P01', `password authentication failed for user "${user}"`));
      sock.end();
    }

    async function runSync() {
      const batch = pending;
      pending = [];
      const parse = batch.find((m) => m.type === 'P');
      const bind = batch.find((m) => m.type === 'B');
      if (!parse) return sock.write(ready());
      let p = parse.body.indexOf(0) + 1;
      const sql = parse.body.toString('utf8', p, parse.body.indexOf(0, p));
      const params = [];
      if (bind) {
        let q = bind.body.indexOf(0) + 1;
        q = bind.body.indexOf(0, q) + 1;
        const nf = bind.body.readInt16BE(q);
        q += 2 + nf * 2;
        const n = bind.body.readInt16BE(q);
        q += 2;
        for (let i = 0; i < n; i++) {
          const len = bind.body.readInt32BE(q);
          q += 4;
          if (len < 0) params.push(null);
          else {
            params.push(bind.body.toString('utf8', q, q + len));
            q += len;
          }
        }
      }
      calls.push({ sql, params });
      let out;
      try {
        out = await handler(sql, params);
      } catch (e) {
        out = { error: { code: 'XX000', message: e.message } };
      }
      if (out?.hang) return;
      if (out?.error) return sock.write(Buffer.concat([msg('1'), errorMsg(out.error.code, out.error.message), ready()]));
      const fields = out?.fields || [];
      const rows = out?.rows || [];
      const parts = [msg('1'), msg('2')];
      parts.push(fields.length
        ? msg('T', i16(fields.length), ...fields.flatMap(([name, oid]) => [z(name), i32(0), i16(0), i32(oid), i16(-1), i32(-1), i16(0)]))
        : msg('n'));
      for (const r of rows) {
        parts.push(msg('D', i16(r.length), ...r.flatMap((v) => (v === null ? [i32(-1)] : [i32(Buffer.byteLength(String(v))), Buffer.from(String(v))]))));
      }
      parts.push(msg('C', z(`SELECT ${rows.length}`)), ready());
      sock.write(Buffer.concat(parts));
    }
  }

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: server.address().port,
    calls,
    close: () => new Promise((r) => {
      for (const s of sockets) s.destroy();
      server.close(() => r());
    }),
  };
}
