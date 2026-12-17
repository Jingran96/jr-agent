// 两个归档脚本（gsc-archive.mjs、bing-archive.mjs）共用的小工具：打开 SQLite、同一时间只跑一个。
import fs from 'node:fs';
import path from 'node:path';

// node:sqlite 在 Node 24 加载时会打一条“实验功能”警告，只屏蔽这一条。没有 node:sqlite 的 Node 返回 null
let Database;
export async function loadSqlite() {
  if (Database !== undefined) return Database;
  const emit = process.emitWarning;
  process.emitWarning = (w, ...rest) => (String(w?.message ?? w).includes('SQLite') ? undefined : emit.call(process, w, ...rest));
  try {
    ({ DatabaseSync: Database } = await import('node:sqlite'));
  } catch {
    Database = null;
  }
  process.emitWarning = emit;
  return Database;
}

/** 打开（没有就建）归档，只有自己能读；schema 是建表的 SQL */
export async function openArchive(file, schema, Err = Error) {
  const Db = await loadSqlite();
  if (!Db) throw new Err('这个 Node 版本没有 node:sqlite，要 Node 22.13 以上');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new Db(file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
  db.exec(schema);
  return db;
}

/**
 * 同一时间只跑一个：在归档旁边放一个 .lock，里面是进程号。拿到锁返回放锁的函数；
 * 别的进程正在跑返回 null。上次没放掉的锁（进程已经不在了）直接接过来
 */
export function takeLock(file) {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  } catch {
    let pid = 0;
    try {
      pid = Number(fs.readFileSync(lock, 'utf8'));
    } catch {}
    let alive = false;
    try {
      if (pid && pid !== process.pid) {
        process.kill(pid, 0);
        alive = true;
      }
    } catch {}
    if (alive) return null;
    fs.writeFileSync(lock, String(process.pid));
  }
  const drop = () => {
    try {
      if (fs.readFileSync(lock, 'utf8') === String(process.pid)) fs.unlinkSync(lock);
    } catch {}
  };
  process.on('exit', drop);
  return () => {
    process.off('exit', drop);
    drop();
  };
}

/** 读命令行：--name 值、--flag */
export function cliOptions(argv, flags) {
  const opt = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined;
  };
  const out = {};
  for (const f of flags) out[f] = argv.includes(`--${f}`);
  return { opt, ...out };
}
