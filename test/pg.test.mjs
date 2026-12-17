// connectors/pg.mjs：连接串、SCRAM / md5 / 明文登录、扩展查询和类型、报错、超时、TLS。
// 对着本机的假 Postgres（test/fake-pg.mjs），不连任何真的库。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { connect, parseUrl, parseValue, PgError } from '../connectors/pg.mjs';
import { explainConnect } from '../connectors/site-stats.mjs';
import { fakePg } from './fake-pg.mjs';

const j = (...p) => p.join('');
const PW = j('pw-', 'Xq7', 'Lm2Zr9');
const base = (db, extra = {}) => ({ host: '127.0.0.1', port: db.port, user: 'stats_reader', password: PW, ssl: 'disable', ...extra });

test('连接串：Supabase 连接池、编码过的密码、没编码的特殊字符、占位密码、sslmode', () => {
  assert.deepEqual(parseUrl('postgresql://postgres.abcdefghijkl:[YOUR-PASSWORD]@aws-0-us-east-1.pooler.supabase.com:5432/postgres'), {
    host: 'aws-0-us-east-1.pooler.supabase.com', port: 5432, database: 'postgres', user: 'postgres.abcdefghijkl', password: '', sslmode: '',
  });
  const a = parseUrl(' "postgres://stats_reader.ref:p%40ss%2Fw@db.example.com:6543/app?sslmode=require&pgbouncer=true" ');
  assert.equal(a.user, 'stats_reader.ref');
  assert.equal(a.password, 'p@ss/w');
  assert.equal(a.port, 6543);
  assert.equal(a.database, 'app');
  assert.equal(a.sslmode, 'require');
  assert.equal(parseUrl('postgresql://u:a@b#c?d@h.example.com').password, 'a@b#c?d');
  assert.equal(parseUrl('postgresql://u:x@[::1]:5433/d').host, '::1');
  assert.equal(parseUrl('postgresql://u:x@h.example.com').port, 5432);
  assert.equal(parseUrl('postgresql://u:x@h.example.com').database, 'postgres');
  assert.throws(() => parseUrl('mysql://u:x@h'), /postgresql:\/\//);
  assert.throws(() => parseUrl('postgresql://u:x@h:99999/d'), /端口/);
  assert.throws(() => parseUrl('postgresql://u:x@h1,h2/d'), /一个主机/);
  assert.throws(() => parseUrl('postgresql://u:x@h/d?sslmode=bogus'), /sslmode/);
});

test('类型：int8、numeric 留文字，int4 和 float 是数，bool、json、日期', () => {
  assert.equal(parseValue(23, '42'), 42);
  assert.equal(parseValue(701, '1.5'), 1.5);
  assert.equal(parseValue(20, '9007199254740993'), '9007199254740993');
  assert.equal(parseValue(1700, '12.30'), '12.30');
  assert.equal(parseValue(16, 't'), true);
  assert.deepEqual(parseValue(3802, '{"a":[1]}'), { a: [1] });
  assert.equal(parseValue(1082, '2026-11-24'), '2026-11-24');
  assert.equal(parseValue(1114, '2026-11-24 16:00:00.123456'), '2026-11-24T16:00:00.123456');
  assert.equal(parseValue(1184, '2026-11-24 16:00:00+08'), '2026-11-24T08:00:00.000Z');
  assert.equal(parseValue(25, null), null);
});

for (const auth of ['scram', 'md5', 'cleartext']) {
  test(`登录（${auth}）后跑带参数的查询：参数单独发、不拼进 SQL`, async () => {
    const db = await fakePg({ password: PW, auth, handler: (sql, params) => ({
      fields: [['day', 25], ['n', 23], ['big', 20], ['ok', 16], ['extra', 3802], ['__proto__', 25], ['nothing', 25]],
      rows: [['2026-11-24', '7', '12345678901234567890', 't', '{"x":1}', 'p', null], [params[0], '0', '0', 'f', '{}', 'q', null]],
    }) });
    try {
      const c = await connect(base(db));
      assert.equal(c.parameters.server_version, '16.0');
      const evil = "x'); drop table users; --";
      const rows = await c.query('select * from stats.daily_signups($1::int) where name = $2::text', [7, evil]);
      assert.equal(rows.length, 2);
      assert.deepEqual({ ...rows[0] }, { day: '2026-11-24', n: 7, big: '12345678901234567890', ok: true, extra: { x: 1 }, ['__proto__']: 'p', nothing: null });
      assert.equal(Object.getPrototypeOf(rows[0]), Object.prototype);
      assert.equal(rows[1].day, '7');
      const call = db.calls.at(-1);
      assert.equal(call.sql, 'select * from stats.daily_signups($1::int) where name = $2::text');
      assert.deepEqual(call.params, ['7', evil]);
      // null、布尔、对象也能当参数
      await c.query('select $1, $2, $3', [null, false, { a: 1 }]);
      assert.deepEqual(db.calls.at(-1).params, [null, 'f', '{"a":1}']);
      await c.end();
      assert.equal(c.closed, true);
    } finally {
      await db.close();
    }
  });
}

test('密码不对：28P01；账号不存在：28000；都不带密码', async () => {
  const db = await fakePg({ password: PW });
  try {
    await assert.rejects(connect(base(db, { password: 'wrong' })), (e) => e instanceof PgError && e.code === '28P01' && !e.message.includes('wrong'));
    await assert.rejects(connect(base(db, { user: 'nobody' })), (e) => e.code === '28000' && /does not exist/.test(e.message));
    assert.match(explainConnect({ code: '28P01' }), /密码不对/);
    assert.match(explainConnect({ code: '28000', message: 'role "nobody" does not exist' }), /还没有 stats_reader/);
  } finally {
    await db.close();
  }
});

test('服务器的 SCRAM 签名不对就不登录（防假冒的服务器）', async () => {
  const db = await fakePg({ password: PW, badSignature: true });
  try {
    await assert.rejects(connect(base(db)), (e) => e.code === 'AUTH');
  } finally {
    await db.close();
  }
});

test('查询报错带 SQLSTATE，连接还能接着用', async () => {
  const db = await fakePg({ password: PW, handler: (sql) => (sql.includes('nope') ? { error: { code: '42883', message: 'function stats.nope(integer) does not exist' } } : { fields: [['one', 23]], rows: [['1']] }) });
  try {
    const c = await connect(base(db));
    await assert.rejects(c.query('select stats.nope($1::int)', [1]), (e) => e.code === '42883' && /does not exist/.test(e.message));
    assert.deepEqual([...(await c.query('select 1 as one'))].map((r) => r.one), [1]);
    // 一个连接上的查询排队一个个跑
    const [a, b] = await Promise.all([c.query('select 1 as one'), c.query('select 1 as one')]);
    assert.equal(a[0].one + b[0].one, 2);
    await c.end();
  } finally {
    await db.close();
  }
});

test('超时：查询超时、连不上、要加密服务器不支持', async () => {
  const db = await fakePg({ password: PW, handler: () => ({ hang: true }) });
  try {
    const c = await connect(base(db, { queryTimeout: 200 }));
    await assert.rejects(c.query('select 1'), (e) => e.code === 'QUERY_TIMEOUT');
    assert.equal(c.closed, true);
    await assert.rejects(connect(base(db, { ssl: 'require' })), (e) => e.code === 'SSL_REFUSED');
    // prefer：服务器不加密也接着连
    const p = await connect(base(db, { ssl: 'prefer' }));
    await p.end();
  } finally {
    await db.close();
  }
  // 只收不答的服务器：连接超时
  const net = await import('node:net');
  const silent = net.createServer(() => {});
  await new Promise((r) => silent.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(connect({ host: '127.0.0.1', port: silent.address().port, user: 'u', password: 'x', ssl: 'disable', connectTimeout: 300 }), (e) => e.code === 'CONNECT_TIMEOUT');
  } finally {
    silent.close();
  }
  await assert.rejects(connect({ host: '127.0.0.1', port: 1, user: 'u', password: 'x', ssl: 'disable' }), (e) => e.code === 'ECONNREFUSED');
});

let openssl = true;
try {
  execFileSync('openssl', ['version'], { stdio: 'ignore' });
} catch {
  openssl = false;
}

test('TLS：默认核对证书，传了根证书才过；require 只加密不核对；SSL 回答后多塞数据就停', { skip: !openssl && '没有 openssl，跳过' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-pg-tls-'));
  try {
    const run = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
    run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=Test Root CA');
    run('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'srv.key', '-out', 'srv.csr', '-subj', '/CN=localhost');
    fs.writeFileSync(path.join(dir, 'ext.cnf'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
    run('x509', '-req', '-in', 'srv.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'srv.pem', '-days', '2', '-extfile', 'ext.cnf');
    const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
    const db = await fakePg({ password: PW, tls: { key: read('srv.key'), cert: read('srv.pem') }, handler: () => ({ fields: [['n', 23]], rows: [['5']] }) });
    try {
      // 不认识的根证书：verify-full（默认）不过，说清怎么办
      const err = await connect(base(db, { ssl: undefined })).catch((e) => e);
      assert.ok(err instanceof Error);
      assert.match(explainConnect(err), /证书核对不过/);
      // 传了根证书：过
      const c = await connect(base(db, { ssl: 'verify-full', ca: read('ca.pem') }));
      assert.equal((await c.query('select 5 as n'))[0].n, 5);
      await c.end();
      // require：只加密不核对
      const r = await connect(base(db, { ssl: 'require' }));
      await r.end();
    } finally {
      await db.close();
    }
    const stuffed = await fakePg({ password: PW, tls: { key: read('srv.key'), cert: read('srv.pem') }, extraAfterSsl: true });
    try {
      await assert.rejects(connect(base(stuffed, { ssl: 'require' })), (e) => e.code === 'PROTOCOL');
    } finally {
      await stuffed.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
