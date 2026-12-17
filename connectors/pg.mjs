/**
 * 最小的 PostgreSQL 客户端（不依赖第三方包），业务库的取数程序 connectors/site-stats.mjs 用。
 *
 * 只做取数要用的那一点：
 *   - 连接：TCP，先发 SSLRequest 升级成 TLS（默认要加密、核对证书），可以多信任一张 CA 证书（Supabase 自己的根证书）
 *   - 登录：SCRAM-SHA-256（Supabase 用的），也认 md5 和明文密码
 *   - 查询：扩展查询协议（Parse / Bind / Describe / Execute / Sync），参数按文字单独发过去，不拼进 SQL
 *   - 结果：一行一个对象；常见类型换成 JS 的值（和 postgres.js 的默认一样：int8、numeric 是文字，免得丢精度）
 *
 * ssl（和 libpq 的 sslmode 一个意思）：
 *   verify-full  加密，核对证书和主机名（默认）
 *   verify-ca    加密，核对证书，不核对主机名
 *   require      加密，不核对证书
 *   prefer/allow 能加密就加密，不核对证书
 *   disable      不加密（只给本机的库和测试用）
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

export const SSL_MODES = ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'];
const MAX_MESSAGE = 256 * 1024 * 1024;

/** 库返回的错（ErrorResponse），或者连接、登录、超时的错。code 是 SQLSTATE 或者下面几个字 */
export class PgError extends Error {
  constructor(message, fields = {}) {
    super(message);
    this.name = 'PgError';
    Object.assign(this, fields);
  }
}

const closedError = () => new PgError('数据库连接断了', { code: 'CONNECTION_CLOSED' });

// ---------- 连接串 ----------

/**
 * postgres:// 或 postgresql:// 的连接串 → { host, port, database, user, password, sslmode }。
 * 用户名可以带点（Supabase 连接池的 stats_reader.<项目 ref>），密码按 URL 编码；
 * 没编码的特殊字符也尽量认（按最后一个 @ 切开）。密码还是 [YOUR-PASSWORD] 这种占位的算没填。
 */
export function parseUrl(text) {
  let s = String(text ?? '').trim().replace(/^["'`]+|["'`]+$/g, '');
  const m = /^postgres(?:ql)?:\/\//i.exec(s);
  if (!m) throw new PgError('连接串要以 postgresql:// 开头');
  s = s.slice(m[0].length);
  const hash = s.indexOf('#');
  const at = s.lastIndexOf('@');
  if (hash > at) s = s.slice(0, hash);
  const userinfo = at >= 0 ? s.slice(0, at) : '';
  let rest = at >= 0 ? s.slice(at + 1) : s;
  let query = '';
  const q = rest.indexOf('?');
  if (q >= 0) {
    query = rest.slice(q + 1);
    rest = rest.slice(0, q);
  }
  const slash = rest.indexOf('/');
  const hostport = slash >= 0 ? rest.slice(0, slash) : rest;
  const dbpart = slash >= 0 ? rest.slice(slash + 1) : '';
  if (hostport.includes(',')) throw new PgError('连接串里只能有一个主机');
  let host;
  let portText = '';
  if (hostport.startsWith('[')) {
    const end = hostport.indexOf(']');
    if (end < 0) throw new PgError('连接串里的主机写错了');
    host = hostport.slice(1, end);
    portText = hostport.slice(end + 1).replace(/^:/, '');
  } else {
    const colon = hostport.lastIndexOf(':');
    host = colon >= 0 ? hostport.slice(0, colon) : hostport;
    portText = colon >= 0 ? hostport.slice(colon + 1) : '';
  }
  host = decode(host).trim();
  if (!host) throw new PgError('连接串里没有主机地址');
  if (!/^[\w.:%-]{1,253}$/.test(host)) throw new PgError('连接串里的主机地址不对');
  const port = portText === '' ? 5432 : Number(portText);
  if (!/^\d{1,5}$/.test(portText || '5432') || !(port >= 1 && port <= 65535)) throw new PgError('连接串里的端口不对');
  const colon = userinfo.indexOf(':');
  const user = decode(colon >= 0 ? userinfo.slice(0, colon) : userinfo);
  let password = colon >= 0 ? decode(userinfo.slice(colon + 1)) : '';
  if (/^\[[A-Z0-9_ -]*PASSWORD[A-Z0-9_ -]*\]$/i.test(password)) password = '';
  const params = new URLSearchParams(query);
  const sslmode = params.get('sslmode') || '';
  if (sslmode && !SSL_MODES.includes(sslmode)) throw new PgError(`sslmode 只能是：${SSL_MODES.join('、')}`);
  return { host, port, database: decode(dbpart) || 'postgres', user, password, sslmode };
}

function decode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** 本机的库（可以不加密） */
export const isLocalHost = (host) => ['localhost', '127.0.0.1', '::1'].includes(String(host).toLowerCase());

// ---------- 读写消息 ----------

/** 拼一条前端消息：类型 1 字节（启动消息没有）+ 长度 4 字节 + 内容 */
function message(type, ...parts) {
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
  const head = Buffer.alloc(type ? 5 : 4);
  if (type) {
    head.write(type, 0, 'latin1');
    head.writeInt32BE(body.length + 4, 1);
  } else head.writeInt32BE(body.length + 4, 0);
  return Buffer.concat([head, body]);
}
const cstr = (s) => Buffer.from(`${s}\0`, 'utf8');
const int16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeInt16BE(n);
  return b;
};
const int32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};

/** 顺着读消息内容的小工具 */
class Reader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
  }
  int16() {
    const v = this.buf.readInt16BE(this.pos);
    this.pos += 2;
    return v;
  }
  int32() {
    const v = this.buf.readInt32BE(this.pos);
    this.pos += 4;
    return v;
  }
  cstr() {
    const end = this.buf.indexOf(0, this.pos);
    if (end < 0) throw new PgError('服务器发来的数据格式不对', { code: 'PROTOCOL' });
    const s = this.buf.toString('utf8', this.pos, end);
    this.pos = end + 1;
    return s;
  }
  bytes(n) {
    const v = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }
}

/** ErrorResponse / NoticeResponse 的字段 → PgError */
function errorFrom(body) {
  const r = new Reader(body);
  const f = {};
  while (r.pos < body.length) {
    const t = body[r.pos++];
    if (!t) break;
    f[String.fromCharCode(t)] = r.cstr();
  }
  return new PgError(f.M || '数据库报错', {
    code: f.C || undefined,
    severity: f.V || f.S || undefined,
    detail: f.D || undefined,
    hint: f.H || undefined,
    position: f.P || undefined,
  });
}

// ---------- 类型 ----------

const NUMBER_TYPES = new Set([21, 23, 26, 700, 701]); // int2 int4 oid float4 float8
const JSON_TYPES = new Set([114, 3802]);

/** 文字格式的一个值 → JS 的值。int8、numeric 留成文字（和 postgres.js 一样） */
export function parseValue(type, text) {
  if (text === null) return null;
  if (NUMBER_TYPES.has(type)) return Number(text);
  if (type === 16) return text === 't';
  if (JSON_TYPES.has(type)) return JSON.parse(text);
  if (type === 1082) return text; // date：YYYY-MM-DD
  if (type === 1114) return text.replace(' ', 'T'); // 不带时区的时间，原样（不按本机时区换）
  if (type === 1184) return timestamptz(text);
  return text;
}

/** '2026-11-24 16:00:00.123456+08' → '2026-11-24T08:00:00.123Z'（换不了就原样） */
function timestamptz(text) {
  const m = /^(\d{4,}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d+)?)([+-]\d\d)(?::?(\d\d))?(?::?(\d\d))?$/.exec(text);
  if (!m) return text;
  const d = new Date(`${m[1]}T${m[2]}${m[3]}:${m[4] || '00'}`);
  return Number.isNaN(d.getTime()) ? text : d.toISOString();
}

/** 参数 → 文字（null 不发） */
function serialize(v) {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'boolean') return v ? 't' : 'f';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// ---------- 连接 ----------

function openSocket(host, port) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    s.setNoDelay(true);
    s.once('connect', () => {
      s.removeListener('error', reject);
      s.on('error', () => {}); // 套上 TLS 以后报错走 TLS 那层；这里兜底，免得没人接的 error 把进程弄崩
      resolve(s);
    });
    s.once('error', reject);
  });
}

/** SSLRequest 的回答只有一个字节：S 可以加密，N 不行。多发了东西就不对（防中间人塞数据） */
function readByte(socket) {
  return new Promise((resolve, reject) => {
    const done = () => {
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
    };
    const onData = (d) => {
      done();
      if (d.length !== 1) reject(new PgError('服务器在加密之前多发了数据', { code: 'PROTOCOL' }));
      else resolve(String.fromCharCode(d[0]));
    };
    const onError = (e) => {
      done();
      reject(e);
    };
    const onClose = () => {
      done();
      reject(closedError());
    };
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

function startTls(socket, { host, ssl, ca }) {
  return new Promise((resolve, reject) => {
    const verify = ssl === 'verify-full' || ssl === 'verify-ca';
    const opts = { socket, rejectUnauthorized: verify };
    if (!net.isIP(host)) opts.servername = host;
    if (ca) opts.ca = [...tls.rootCertificates, ...[].concat(ca).map(String)];
    if (ssl === 'verify-ca') opts.checkServerIdentity = () => undefined;
    const t = tls.connect(opts);
    t.once('secureConnect', () => {
      t.removeListener('error', onError);
      resolve(t);
    });
    const onError = (e) => {
      e.tls = true;
      reject(e);
    };
    t.once('error', onError);
  });
}

/**
 * 连上并登录。opts：{ host, port, database, user, password, ssl, ca, connectTimeout, queryTimeout, applicationName }。
 * 返回 Client：client.query(sql, params) → 行的数组；client.end() 关掉
 */
export async function connect(opts = {}) {
  const o = {
    host: opts.host,
    port: Number(opts.port ?? 5432),
    database: opts.database || 'postgres',
    user: opts.user,
    password: opts.password ?? '',
    ssl: opts.ssl || 'verify-full',
    ca: opts.ca || null,
    connectTimeout: opts.connectTimeout ?? 10_000,
    queryTimeout: opts.queryTimeout ?? 30_000,
    applicationName: opts.applicationName ?? 'jr-agent',
  };
  if (!o.host) throw new PgError('没有主机地址');
  if (!o.user) throw new PgError('没有用户名');
  if (!SSL_MODES.includes(o.ssl)) throw new PgError(`ssl 只能是：${SSL_MODES.join('、')}`);
  let socket = null;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      socket?.destroy();
      reject(new PgError(`连接数据库超时（${Math.round(o.connectTimeout / 1000)} 秒）`, { code: 'CONNECT_TIMEOUT' }));
    }, o.connectTimeout);
  });
  const run = async () => {
    socket = await openSocket(o.host, o.port);
    if (o.ssl !== 'disable') {
      socket.write(message('', int32(80877103)));
      const answer = await readByte(socket);
      if (answer === 'S') socket = await startTls(socket, o);
      else if (answer !== 'N') throw new PgError('服务器对加密请求的回答不对', { code: 'PROTOCOL' });
      else if (!['allow', 'prefer'].includes(o.ssl)) throw new PgError('服务器不支持加密连接', { code: 'SSL_REFUSED' });
    }
    const client = new Client(socket, o);
    await client.startup();
    return client;
  };
  const attempt = run();
  try {
    return await Promise.race([attempt, timeout]);
  } catch (e) {
    socket?.destroy();
    attempt.catch(() => {});
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export class Client {
  #socket;
  #o;
  #buf = Buffer.alloc(0);
  #queue = [];
  #waiter = null;
  #dead = null;
  #chain = Promise.resolve();

  constructor(socket, o) {
    this.#socket = socket;
    this.#o = o;
    this.parameters = {};
    socket.on('data', (d) => this.#feed(d));
    socket.on('error', (e) => this.#die(e));
    socket.on('close', () => this.#die(closedError()));
  }

  get closed() {
    return Boolean(this.#dead);
  }

  #feed(chunk) {
    this.#buf = this.#buf.length ? Buffer.concat([this.#buf, chunk]) : chunk;
    while (this.#buf.length >= 5) {
      const len = this.#buf.readInt32BE(1);
      if (len < 4 || len > MAX_MESSAGE) {
        this.#die(new PgError('服务器发来的数据格式不对', { code: 'PROTOCOL' }));
        this.#socket.destroy();
        return;
      }
      if (this.#buf.length < len + 1) break;
      const msg = { type: String.fromCharCode(this.#buf[0]), body: this.#buf.subarray(5, len + 1) };
      this.#buf = this.#buf.subarray(len + 1);
      if (this.#waiter) {
        const w = this.#waiter;
        this.#waiter = null;
        w.resolve(msg);
      } else this.#queue.push(msg);
    }
  }

  #die(err) {
    if (this.#dead) return;
    this.#dead = err;
    if (this.#waiter) {
      const w = this.#waiter;
      this.#waiter = null;
      w.reject(err);
    }
  }

  #next() {
    if (this.#queue.length) return Promise.resolve(this.#queue.shift());
    if (this.#dead) return Promise.reject(this.#dead);
    return new Promise((resolve, reject) => {
      this.#waiter = { resolve, reject };
    });
  }

  #send(buf) {
    if (this.#dead) throw this.#dead;
    this.#socket.write(buf);
  }

  /** 启动消息、登录，一直到 ReadyForQuery */
  async startup() {
    const o = this.#o;
    const params = { user: o.user, database: o.database, client_encoding: 'UTF8', application_name: o.applicationName };
    this.#send(message('', int32(196608), ...Object.entries(params).flatMap(([k, v]) => [cstr(k), cstr(v)]), Buffer.from([0])));
    let scram = null;
    for (;;) {
      const m = await this.#next();
      if (m.type === 'E') throw errorFrom(m.body);
      if (m.type === 'R') {
        const r = new Reader(m.body);
        const kind = r.int32();
        if (kind === 0) {
          if (scram && !scram.verified) throw new PgError('服务器没有证明它知道密码', { code: 'AUTH' });
          continue;
        }
        if (kind === 3) {
          this.#send(message('p', cstr(o.password)));
          continue;
        }
        if (kind === 5) {
          const salt = r.bytes(4);
          const inner = md5(Buffer.from(o.password + o.user, 'utf8'));
          this.#send(message('p', cstr(`md5${md5(Buffer.concat([Buffer.from(inner), salt]))}`)));
          continue;
        }
        if (kind === 10) {
          const mechs = [];
          for (let s = r.cstr(); s; s = r.cstr()) mechs.push(s);
          if (!mechs.includes('SCRAM-SHA-256')) throw new PgError(`服务器要的登录方式不支持：${mechs.join('、')}`, { code: 'AUTH' });
          scram = scramStart();
          const first = Buffer.from(scram.clientFirst, 'utf8');
          this.#send(message('p', cstr('SCRAM-SHA-256'), int32(first.length), first));
          continue;
        }
        if (kind === 11) {
          if (!scram) throw new PgError('登录过程不对', { code: 'AUTH' });
          this.#send(message('p', scramContinue(scram, o.password, m.body.toString('utf8', 4))));
          continue;
        }
        if (kind === 12) {
          if (!scram) throw new PgError('登录过程不对', { code: 'AUTH' });
          scramFinish(scram, m.body.toString('utf8', 4));
          continue;
        }
        throw new PgError(`服务器要的登录方式不支持（${kind}）`, { code: 'AUTH' });
      }
      if (m.type === 'S') {
        const r = new Reader(m.body);
        const k = r.cstr();
        this.parameters[k] = r.cstr();
        continue;
      }
      if (m.type === 'Z') return;
      // K（BackendKeyData）、N（提醒）、v（协议版本协商）都不用管
    }
  }

  /** 跑一条查询。params 按文字发，$1、$2… 对上；返回行的数组（每行一个对象） */
  query(text, params = []) {
    const run = this.#chain.then(() => this.#query(text, params));
    this.#chain = run.catch(() => {});
    return run;
  }

  async #query(text, params) {
    if (params.length > 65535) throw new PgError('参数太多');
    const values = params.map(serialize);
    const bind = [cstr(''), cstr(''), int16(0), int16(values.length)];
    for (const v of values) {
      if (v === null) bind.push(int32(-1));
      else {
        const b = Buffer.isBuffer(v) ? v : Buffer.from(v, 'utf8');
        bind.push(int32(b.length), b);
      }
    }
    bind.push(int16(0));
    this.#send(Buffer.concat([
      message('P', cstr(''), cstr(text), int16(0)),
      message('B', ...bind),
      message('D', Buffer.from('P'), cstr('')),
      message('E', cstr(''), int32(0)),
      message('S'),
    ]));
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new PgError(`查询超时（${Math.round(this.#o.queryTimeout / 1000)} 秒）`, { code: 'QUERY_TIMEOUT' });
        this.#die(err);
        this.#socket.destroy();
        reject(err);
      }, this.#o.queryTimeout);
    });
    try {
      return await Promise.race([this.#collect(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async #collect() {
    let fields = [];
    const rows = [];
    let error = null;
    for (;;) {
      const m = await this.#next();
      switch (m.type) {
        case 'T': fields = rowDescription(m.body); break;
        case 'D': if (!error) rows.push(dataRow(m.body, fields)); break;
        case 'E': error = errorFrom(m.body); break;
        case 'C': rows.command = m.body.toString('utf8', 0, Math.max(0, m.body.length - 1)); break;
        case 'Z':
          if (error) throw error;
          return rows;
        default: break; // 1 2 n I s N S A
      }
    }
  }

  /** 发 Terminate 再关掉 */
  async end() {
    if (this.#dead) return;
    try {
      this.#socket.write(message('X'));
    } catch {}
    this.#die(closedError());
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        this.#socket.destroy();
        resolve();
      }, 1000);
      this.#socket.once('close', () => {
        clearTimeout(t);
        resolve();
      });
      this.#socket.end();
    });
  }
}

function rowDescription(body) {
  const r = new Reader(body);
  const n = r.int16();
  const fields = [];
  for (let i = 0; i < n; i++) {
    const name = r.cstr();
    r.int32(); // 表
    r.int16(); // 列号
    const type = r.int32();
    r.int16(); // 长度
    r.int32(); // typmod
    r.int16(); // 格式
    fields.push({ name, type });
  }
  return fields;
}

function dataRow(body, fields) {
  const r = new Reader(body);
  const n = r.int16();
  const row = {};
  for (let i = 0; i < n; i++) {
    const len = r.int32();
    const text = len < 0 ? null : r.bytes(len).toString('utf8');
    const f = fields[i] || { name: `column${i + 1}`, type: 25 };
    // defineProperty：列名是 __proto__ 也只是普通的键
    Object.defineProperty(row, f.name, { value: parseValue(f.type, text), enumerable: true, writable: true, configurable: true });
  }
  return row;
}

// ---------- 登录 ----------

const md5 = (buf) => createHash('md5').update(buf).digest('hex');
const hmac = (key, text) => createHmac('sha256', key).update(text).digest();
const sha256 = (buf) => createHash('sha256').update(buf).digest();

/** 密码里只有 ASCII 就原样用；有别的字符按 NFKC 规范化（SASLprep 的主要一步，和服务器存密码时一样） */
const prep = (password) => (/^[\x00-\x7f]*$/.test(password) ? password : password.normalize('NFKC'));

function scramStart(nonce = randomBytes(18).toString('base64')) {
  const bare = `n=*,r=${nonce}`;
  return { nonce, bare, clientFirst: `n,,${bare}`, verified: false };
}

function attrs(text) {
  const out = {};
  for (const part of text.split(',')) {
    const eq = part.indexOf('=');
    if (eq > 0) out[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return out;
}

/** 收到 server-first，算出 client-final（带证明） */
export function scramContinue(state, password, serverFirst) {
  const a = attrs(serverFirst);
  const iterations = Number(a.i);
  if (!a.r || !a.r.startsWith(state.nonce) || a.r.length <= state.nonce.length) throw new PgError('服务器的登录回答不对（nonce）', { code: 'AUTH' });
  if (!a.s || !Number.isInteger(iterations) || iterations < 1 || iterations > 10_000_000) throw new PgError('服务器的登录回答不对', { code: 'AUTH' });
  const salted = pbkdf2Sync(prep(password), Buffer.from(a.s, 'base64'), iterations, 32, 'sha256');
  const clientKey = hmac(salted, 'Client Key');
  const withoutProof = `c=biws,r=${a.r}`;
  const auth = `${state.bare},${serverFirst},${withoutProof}`;
  const signature = hmac(sha256(clientKey), auth);
  const proof = Buffer.from(clientKey.map((b, i) => b ^ signature[i]));
  state.serverSignature = hmac(hmac(salted, 'Server Key'), auth);
  return Buffer.from(`${withoutProof},p=${proof.toString('base64')}`, 'utf8');
}

/** 核对 server-final 里服务器的签名 */
export function scramFinish(state, serverFinal) {
  const a = attrs(serverFinal.trim());
  if (a.e) throw new PgError(`登录失败：${a.e}`, { code: 'AUTH' });
  const got = Buffer.from(a.v || '', 'base64');
  if (!state.serverSignature || got.length !== state.serverSignature.length || !timingSafeEqual(got, state.serverSignature)) {
    throw new PgError('服务器没有证明它知道密码', { code: 'AUTH' });
  }
  state.verified = true;
}

export { scramStart };
