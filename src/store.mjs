// 存储：一条一个 md。frontmatter 每行 `key: <JSON>`（JSON 也是合法 YAML），
// 所有 agent 都能直接读，CLI 不依赖服务进程。任务卡（data/tasks）用同样的格式，见 tasks.mjs。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dirs, ensureDirs, isDate, localDate, localIso, PORT } from './config.mjs';
import { redact } from './redact.mjs';

export const TYPES = ['待办', '决定', '想法', '资料', '问题', '复盘', '记录'];
const IMAGE_EXT = { '.png': 1, '.jpg': 1, '.jpeg': 1, '.gif': 1, '.webp': 1, '.heic': 1, '.bmp': 1, '.tiff': 1 };

export function serialize(meta, body) {
  const lines = Object.entries(meta)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return `---\n${lines.join('\n')}\n---\n${body ?? ''}`;
}

export function parse(raw) {
  if (!raw.startsWith('---\n')) return { meta: {}, body: raw };
  const end = raw.indexOf('\n---\n', 3);
  if (end < 0) return { meta: {}, body: raw };
  const meta = {};
  for (const line of raw.slice(4, end).split('\n')) {
    const i = line.indexOf(': ');
    if (i < 0) continue;
    try {
      meta[line.slice(0, i)] = JSON.parse(line.slice(i + 2));
    } catch {
      meta[line.slice(0, i)] = line.slice(i + 2);
    }
  }
  return { meta, body: raw.slice(end + 5) };
}

export function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

function newId(now) {
  const d = localDate(now).replaceAll('-', '');
  const p = (n) => String(n).padStart(2, '0');
  return `${d}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`;
}

/** id 自带记录日期，路径可直接算出来 */
export function entryPath(id) {
  if (!/^\d{8}-\d{6}-[0-9a-f]{4}$/.test(id)) throw new Error(`bad id: ${id}`);
  return path.join(dirs.entries, id.slice(0, 4), id.slice(4, 6), id.slice(6, 8), `${id}.md`);
}

export function entryUrl(id) {
  return `http://localhost:${PORT}/#/entry/${id}`;
}

function sha(...parts) {
  const h = crypto.createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest('hex');
}

/** 把图片放进 assets，内容相同复用同一个文件 */
export function saveImage({ path: srcPath, name, buffer }, now = new Date()) {
  const buf = buffer ?? fs.readFileSync(srcPath);
  const hash = sha(buf).slice(0, 16);
  let ext = path.extname(name || srcPath || '').toLowerCase();
  if (!IMAGE_EXT[ext]) ext = sniffExt(buf);
  if (!ext) throw new Error(`不是支持的图片格式：${name || srcPath}`);
  const rel = path.join(localDate(now).slice(0, 4), localDate(now).slice(5, 7), `${hash}${ext}`);
  const abs = path.join(dirs.assets, rel);
  if (!fs.existsSync(abs)) writeAtomic(abs, buf);
  return { rel, hash };
}

export function sniffExt(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return '.png';
  if (b[0] === 0xff && b[1] === 0xd8) return '.jpg';
  if (b[0] === 0x47 && b[1] === 0x49) return '.gif';
  if (b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') return '.webp';
  return '';
}

/**
 * 记一条。同步落盘，成功返回就意味着不会丢。
 * key 给定时全局幂等（Grok 重试安全）；没给时同一天同内容算重复。
 */
export function addEntry({ text = '', images = [], source = 'web', key, eventDate, preset, now = new Date() }) {
  ensureDirs();
  const body = String(text).replace(/\r\n/g, '\n').trim();
  if (!body && images.length === 0) throw new Error('内容为空');
  if (eventDate && !isDate(eventDate)) throw new Error(`日期格式不对：${eventDate}（要 YYYY-MM-DD）`);

  const saved = images.map((img) => saveImage(img, now));
  const contentHash = sha(body, ...saved.map((s) => s.hash));
  const dedupe = key ? sha('key:', String(key)) : sha('day:', localDate(now), contentHash);
  const marker = path.join(dirs.dedupe, dedupe);

  const id = newId(now);
  try {
    fs.writeFileSync(marker, id, { flag: 'wx' });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const existing = fs.readFileSync(marker, 'utf8').trim();
    if (existing && fs.existsSync(entryPath(existing))) {
      return { id: existing, date: `${existing.slice(0, 4)}-${existing.slice(4, 6)}-${existing.slice(6, 8)}`, duplicate: true, url: entryUrl(existing) };
    }
    // 上一条已删或进程曾中途退出：占位后继续
    fs.writeFileSync(marker, id);
  }

  const { hits } = redact(body);
  // preset：写的人已经给好了标题这些（比如 jot task done 自动记的那条），不用再花额度整理
  const meta = {
    id,
    captured_at: localIso(now),
    event_date: eventDate || null,
    source,
    status: preset ? 'organized' : 'pending',
    title: preset?.title ?? null,
    type: preset?.type ?? null,
    project: preset?.project ?? null,
    tags: preset?.tags ?? [],
    summary: preset?.summary ?? null,
    images: saved.map((s) => s.rel),
    ocr: null,
    sensitive: hits > 0,
    attempts: 0,
    edited: [],
  };
  writeAtomic(entryPath(id), serialize(meta, body));
  return { id, date: localDate(now), duplicate: false, url: entryUrl(id) };
}

export function readEntry(id) {
  const raw = fs.readFileSync(entryPath(id), 'utf8');
  const { meta, body } = parse(raw);
  return { ...meta, id, text: body };
}

/** 合并字段写回。fromOrganizer 时不覆盖用户手动改过的字段 */
export function updateEntry(id, patch, { fromOrganizer = false } = {}) {
  const raw = fs.readFileSync(entryPath(id), 'utf8');
  const parsed = parse(raw);
  const { meta } = parsed;
  let { body } = parsed;
  const { text, ...fields } = patch;
  // 原文只有用户能改，自动整理碰不到
  if (text !== undefined && !fromOrganizer) {
    body = String(text).replace(/\r\n/g, '\n').trim();
    if (!body && !meta.images?.length) throw Object.assign(new Error('原文不能为空，要删掉这条请点删除'), { status: 400 });
    meta.sensitive = redact(body).hits > 0 || redact(meta.ocr || '').hits > 0;
  }
  const edited = new Set(meta.edited || []);
  for (const [k, v] of Object.entries(fields)) {
    if (fromOrganizer && edited.has(k)) continue;
    meta[k] = v;
    if (!fromOrganizer && ['title', 'type', 'project', 'event_date', 'tags', 'summary'].includes(k)) edited.add(k);
  }
  meta.edited = [...edited];
  writeAtomic(entryPath(id), serialize(meta, body));
  return { ...meta, id, text: body };
}

export function trashEntry(id) {
  const from = entryPath(id);
  fs.mkdirSync(dirs.trash, { recursive: true });
  fs.renameSync(from, path.join(dirs.trash, `${id}.md`));
}

export function restoreEntry(id) {
  const to = entryPath(id);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(path.join(dirs.trash, `${id}.md`), to);
}

export function* walk(dir) {
  let list;
  try {
    list = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of list) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) yield* walk(p);
    else if (d.name.endsWith('.md')) yield p;
  }
}

/**
 * 任务卡现在是什么状态。claimed 过了期限就当没人领；wait_until 没到、或写着要等某件事，就是在等。
 * 只看字段，不读文件，页面、CLI、整理器都用这一个判断。
 */
export function taskState(t, now = new Date()) {
  if (t.status === 'done' || t.status === 'dropped' || t.status === 'blocked' || t.status === 'proposed') return t.status;
  if (t.status === 'claimed' && t.claim_until && new Date(t.claim_until) > now) return 'claimed';
  if (t.wait_until && t.wait_until > localDate(now)) return 'waiting';
  if (t.wait_for) return 'waiting';
  return 'open';
}

/** 任务卡挂到记录上的样子。text 沿用以前待办的字段名，搜索、复盘、对话读到的还是“待办” */
export function todoView(t, now = new Date()) {
  return {
    id: t.id, text: t.title, due: t.due || null, done: t.status === 'done', done_at: t.done_at || null,
    state: taskState(t, now), project: t.project || null, kind: t.kind || null, executor: t.executor || null,
  };
}

/** 读一个目录下的 md，只重新解析 mtime 变过的。正文放进 bodyKey：记录叫 text，任务卡叫 context */
function loadDir(dir, map, mtimes, { keep = () => true, bodyKey = 'text' } = {}) {
  const seen = new Set();
  let changed = false;
  for (const file of walk(dir)) {
    const id = path.basename(file, '.md');
    seen.add(id);
    let mtime;
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch {
      continue;
    }
    if (mtimes.get(id) === mtime) continue;
    try {
      const { meta, body } = parse(fs.readFileSync(file, 'utf8'));
      if (!keep(meta, id)) continue;
      map.set(id, { ...meta, id, [bodyKey]: body });
      mtimes.set(id, mtime);
      changed = true;
    } catch {}
  }
  for (const id of [...map.keys()]) {
    if (!seen.has(id)) {
      map.delete(id);
      mtimes.delete(id);
      changed = true;
    }
  }
  return changed;
}

/**
 * 内存索引：记录和任务卡，只重新解析 mtime 变过的文件，服务和 CLI 共用。
 * 任务卡记着自己来自哪几条记录（sources），这里反过来挂到每条记录的 todos 上，
 * 所以记录卡片、搜索、对话照旧读 e.todos。按天、按项目数待办要用 allTasks()，
 * 不然一张卡来自三条记录就会被数三遍。
 */
export class Index {
  constructor() {
    this.byId = new Map();
    this.mtimes = new Map();
    this.tasks = new Map();
    this.taskMtimes = new Map();
  }

  refresh() {
    const a = loadDir(dirs.entries, this.byId, this.mtimes);
    // 写到一半的文件（只有 id 没有标题）先不收，下次刷新再读
    const b = loadDir(dirs.tasks, this.tasks, this.taskMtimes, { keep: (meta, id) => meta.id === id && typeof meta.title === 'string', bodyKey: 'context' });
    if (a || b) this.link();
    return a || b;
  }

  link() {
    const now = new Date();
    const by = new Map();
    for (const t of this.allTasks()) {
      if (t.status === 'dropped') continue;
      for (const s of t.sources || []) {
        if (!by.has(s)) by.set(s, []);
        by.get(s).push(todoView(t, now));
      }
    }
    for (const e of this.byId.values()) {
      // 以前的待办存在记录自己的 todos 里（没有 id），留给 migrateLegacyTodos 搬成任务卡
      if (Array.isArray(e.todos) && e.todos.some((t) => t && !t.id && typeof t.text === 'string')) e.legacy_todos = e.todos;
      e.todos = by.get(e.id) || [];
    }
  }

  /** 按编号排：先记下的在前 */
  allTasks() {
    return [...this.tasks.values()].sort((a, b) => taskNo(a.id) - taskNo(b.id));
  }

  tasksOf(entryId) {
    return this.byId.get(entryId)?.todos || this.allTasks().filter((t) => t.status !== 'dropped' && (t.sources || []).includes(entryId)).map((t) => todoView(t));
  }

  all() {
    return [...this.byId.values()].sort((a, b) => (a.captured_at < b.captured_at ? 1 : -1));
  }

  /** 一条记录出现在记录日；事件日不同时也出现在事件日，避免日期误判后找不到 */
  onDate(date) {
    return this.all().filter((e) => capturedDate(e) === date || e.event_date === date);
  }

  search(q, { type, project, limit = 200 } = {}) {
    const terms = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const out = [];
    for (const e of this.all()) {
      if (type && e.type !== type) continue;
      if (project && e.project !== project) continue;
      if (terms.length) {
        const hay = [e.title, e.summary, e.text, e.ocr, e.project, e.type, ...(e.tags || []), ...(e.todos || []).map((t) => t.text)]
          .filter(Boolean)
          .join('\n')
          .toLowerCase();
        if (!terms.every((t) => hay.includes(t))) continue;
      }
      out.push(e);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** 没做完的任务（在等、卡住、有人在做的也算），entry_id 指向最近一条提到它的记录 */
  openTodos(now = new Date()) {
    const out = [];
    for (const t of this.allTasks()) {
      if (t.status === 'done' || t.status === 'dropped') continue;
      const e = [...(t.sources || [])].reverse().map((s) => this.byId.get(s)).find(Boolean);
      out.push({
        ...todoView(t, now),
        entry_id: e?.id || null,
        entry_title: e ? e.title || firstLine(e.text) : '',
        captured: e ? capturedDate(e) : String(t.created_at || '').slice(0, 10),
      });
    }
    return out;
  }
}

export const taskNo = (id) => Number(String(id).slice(2)) || 0;

export function capturedDate(e) {
  return String(e.captured_at || '').slice(0, 10);
}

export function firstLine(text, n = 40) {
  const line = String(text || '').trim().split('\n')[0] || '';
  return line.length > n ? `${line.slice(0, n)}…` : line;
}
