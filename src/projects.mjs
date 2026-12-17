// 项目进度：把电脑上的提交和会话、jr-agent 里的记录和待办、井然管家的待拍板按项目归拢，
// 算出每个项目最近在做什么、下一步是什么、多久没动。全部本地计算，不调模型。
//
// 项目从哪来：config 里的项目列表，加上在项目页手动加的（data/projects.json 的 added），
// 再加上站点档案里在运营、没归到任何项目的站——一个站自己就是一个项目，不然它的数谁也看不到。
// 文件夹归哪个项目：手动指定的优先（dirs）；否则 代码目录下第一层文件夹名以项目名开头
// （忽略大小写和符号，demobanana-2----3.10 → demobanana-2），或括号里写的就是项目名（nano-banana（DEMOIMG) → demoimg）。
// 都对不上的文件夹列在“没归类的文件夹”里，等你点一下归到哪个项目。
import fs from 'node:fs';
import path from 'node:path';
import { activityRange } from './activity.mjs';
import { pendingDecisions } from './butler.mjs';
import { commitLine, gridRange } from './calendar.mjs';
import { commitZh } from './commit-zh.mjs';
import { AICODING, addDays, config, DATA, localDate } from './config.mjs';
import { buildFeed, latestOf } from './pj-feed.mjs';
import { redact } from './redact.mjs';
import { registrySite, registrySites } from './registry.mjs';
import { capturedDate, firstLine } from './store.mjs';

export const STAGES = ['想法', '开发中', '已上线', '推广中', '维护', '暂停'];
const WINDOW = 91; // 看最近 91 天的活动：判断多久没动，干活波动最多画 13 周（这一周加前面 12 个整周，最多 91 天）
const TIMELINE = 30; // 详情页列最近 30 天

// 文件夹名和项目名对不上的，内置几个
const ALIASES = { 井然管家: ['jingran-butler'], SEO与外链: ['外链收集', 'seo-check'] };

// 项目接的网站数据站点（~/.config/supabase/sites.json 里的名字，见 sites.mjs）
const SITE_NAME = /^[\w.-]{1,60}$/;

const NAME_OK = (n) => !!n && n.length <= 60 && !/[/\\\n]/.test(n) && n !== '.' && n !== '..';

const FILE = () => path.join(DATA, 'projects.json');
const empty = () => ({ added: [], hidden: [], dirs: {}, meta: {} });

export function readSettings() {
  try {
    const s = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return {
      added: Array.isArray(s.added) ? s.added.filter((x) => typeof x === 'string') : [],
      hidden: Array.isArray(s.hidden) ? s.hidden.filter((x) => typeof x === 'string') : [],
      dirs: s.dirs && typeof s.dirs === 'object' ? { ...s.dirs } : {},
      meta: s.meta && typeof s.meta === 'object' ? { ...s.meta } : {},
    };
  } catch {
    return empty();
  }
}

function writeSettings(s) {
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  const tmp = `${FILE()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  fs.renameSync(tmp, FILE());
}

/** 每个站点接在哪些项目上：{ 站点名: [项目名] }，数据页用。手动接的，加上档案里写了业务库、项目没另外接的 */
export function siteProjects(s = readSettings()) {
  const out = {};
  for (const [name, meta] of Object.entries(s.meta)) {
    if (SITE_NAME.test(meta?.site || '')) (out[meta.site] ??= []).push(name);
  }
  const { of } = siteOwners(s);
  for (const reg of registrySites()) {
    const name = of.get(reg.domain);
    if (!name || !reg.stats || siteOf(name, s, of) !== reg.stats) continue;
    const list = (out[reg.stats] ??= []);
    if (!list.includes(name)) list.push(name);
  }
  return out;
}

/** 一个项目的网站数据读哪个站点：手动接过（或断开过）的按手动的，没动过的用档案里它名下第一个有业务库的站 */
function siteOf(name, s, of = siteOwners(s).of) {
  const meta = s.meta[name];
  if (meta && Object.hasOwn(meta, 'site')) return SITE_NAME.test(meta.site || '') ? meta.site : '';
  const reg = registrySites().find((r) => r.status === 'live' && SITE_NAME.test(r.stats || '') && of.get(r.domain) === name);
  return reg ? reg.stats : '';
}

/** 自己列的项目：config 里的加上手动加的 */
const ownNames = (s) => [...new Set([...config().projects, ...s.added])];

/** 所有项目名：自己列的，加上档案里自成一个项目的站。自动整理给记录选项目也用这份 */
export function projectNames(s = readSettings()) {
  return [...new Set([...ownNames(s), ...siteOwners(s).auto])];
}

const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9㐀-鿿]/g, '');
const paren = (x) => (String(x).match(/[（(]([^）)]*)[）)]/) || [])[1] || '';

/** 项目名就是域名的（档案里自成一个项目的站），不带后缀的也认：demosong2 → demosong2.app */
const bareDomain = (n) => (n.includes('.') && registrySite(n)?.domain === n ? [n.split('.').slice(0, -1).join('.')] : []);

/** 一个名字（文件夹、待拍板写的项目）归哪个项目：以项目名开头，或括号里就是项目名；对得上的里最长的赢 */
export function matchName(name, names) {
  const f = norm(name);
  const p = norm(paren(name));
  let best = null;
  let len = 0;
  for (const n of names) {
    for (const k of [n, ...(ALIASES[n] || []), ...bareDomain(n)].map(norm)) {
      if (k.length < 3 || k.length <= len) continue;
      if (f.startsWith(k) || p === k) {
        best = n;
        len = k.length;
      }
    }
  }
  return best;
}

function topFolders() {
  try {
    return fs.readdirSync(AICODING, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
  } catch {
    return [];
  }
}

/** 项目对应 代码目录下哪些 git 仓库（绝对路径）：手动归的按手动的，其余按名字认。任务卡没写仓库时用它补 */
export function projectFolders(name, s = readSettings()) {
  if (!name) return [];
  const own = folderOwner(s);
  const { of } = siteOwners(s);
  const dirs = topFolders().filter((f) => own(f) === name).map((f) => path.join(AICODING, f));
  // 仓库不在第一层的（sparkdemo/spark-demo），按档案写的目录找；里面没有代码仓库的不算
  for (const r of registrySites()) if (r.dir && of.get(r.domain) === name) dirs.push(path.resolve(r.dir));
  return [...new Set(dirs)].filter((dir) => fs.existsSync(path.join(dir, '.git'))).sort();
}

/** agent 现在所在的目录归哪个项目（jot lessons --here 用），对不上返回 null */
export function projectOfDir(dir, s = readSettings()) {
  let d = path.resolve(dir);
  // 当前目录是解析过软链接的真实路径（/private/var/…），代码目录本身可能是软链接，比较前对齐
  try {
    const rel = path.relative(fs.realpathSync(AICODING), fs.realpathSync(d));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) d = path.join(AICODING, rel);
  } catch {}
  return makeResolver(s, projectNames(s))(d).project;
}

/** 活动的目录 → { folder, project }。代码目录下按第一层文件夹；在别处（worktree、临时目录）按目录名认 */
function makeResolver(s, names) {
  const folders = topFolders();
  const cache = new Map();
  const ofFolder = folderOwner(s);
  // 一个文件夹下放了几个站（sparkdemo 下有 spark-demo 和 sparkdemoai）：按档案写的目录分，最里层的先认
  const { of } = siteOwners(s);
  const deep = registrySites().filter((r) => r.dir && of.get(r.domain)).map((r) => ({ dir: path.resolve(r.dir), project: of.get(r.domain) })).sort((a, b) => b.dir.length - a.dir.length);
  const within = (dir) => deep.find((x) => dir === x.dir || dir.startsWith(x.dir + path.sep))?.project;
  return (dir) => {
    if (cache.has(dir)) return cache.get(dir);
    let out = { folder: null, project: null };
    if (dir) {
      const rel = path.relative(AICODING, dir);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        const f = rel.split(path.sep)[0];
        out = { folder: f, project: (Object.hasOwn(s.dirs, f) ? null : within(path.resolve(dir))) || ofFolder(f) };
      } else {
        const base = path.basename(dir);
        const f = folders.filter((x) => base === x || base.startsWith(`${x}-`)).sort((a, b) => b.length - a.length)[0];
        out = f ? { folder: f, project: ofFolder(f) } : { folder: null, project: matchName(base, names) };
      }
    }
    cache.set(dir, out);
    return out;
  };
}

/** 档案写的代码目录在 代码目录下的第一层文件夹名，不在下面的是 null */
function regFolder(reg) {
  const rel = reg.dir ? path.relative(AICODING, reg.dir) : '';
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep)[0] : null;
}

/** 第一层文件夹 → 项目：手动归过的按手动的；档案里只有一个项目的站放在下面的算它的；否则按名字认 */
function folderOwner(s) {
  const { names, of } = siteOwners(s);
  const inside = new Map();
  for (const r of registrySites()) {
    const f = regFolder(r);
    const p = of.get(r.domain);
    if (f && p) (inside.get(f) ?? inside.set(f, new Set()).get(f)).add(p);
  }
  return (f) => {
    if (Object.hasOwn(s.dirs, f)) return s.dirs[f] || null;
    const only = inside.get(f);
    return only?.size === 1 ? [...only][0] : matchName(f, names);
  };
}

/** 域名按名字认项目：先找和域名对得上的文件夹，再找域名以它开头的文件夹，都没有就按项目名认 */
function guessDomain(d, names, s, folders) {
  const ofFolder = (f) => (Object.hasOwn(s.dirs, f) ? s.dirs[f] || null : matchName(f, names));
  const base = d.split('.').slice(0, -1).join('.') || d;
  const exact = folders.find((f) => [d, base, d.replace(/\./g, '-')].includes(f.toLowerCase()));
  const nb = norm(base);
  const prefix = exact ? null : folders.filter((f) => norm(f).length >= 4 && nb.startsWith(norm(f))).sort((a, b) => norm(b).length - norm(a).length)[0];
  const f = exact || prefix;
  return f ? ofFolder(f) : matchName(base, names);
}

/**
 * 档案里每个站归哪个项目：{ of: Map(域名 → 项目名 | null), auto: [自成一个项目的站用的名字], names: 全部项目名 }。
 * 代码文件夹在项目页手动归过的按手动的（归成“不算项目”也照办）；档案写了项目的用档案的；都没有就按名字认。
 * 还是对不上、又在运营的站，自己算一个项目：档案写了项目名就用那个，没写用域名。暂停的站不自动加。
 */
function siteOwners(s) {
  const own = ownNames(s);
  const regs = registrySites();
  const folders = regs.length ? topFolders() : [];
  const of = new Map();
  const auto = [];
  for (const reg of regs) {
    const folder = regFolder(reg);
    let p = null;
    if (folder && Object.hasOwn(s.dirs, folder)) p = s.dirs[folder] || null;
    else if (reg.project && own.includes(reg.project)) p = reg.project;
    else {
      const named = reg.status === 'live' && reg.project && NAME_OK(reg.project) ? reg.project : null;
      p = named || guessDomain(reg.domain, own, s, folders);
      if (!p && reg.status === 'live') p = reg.domain;
      if (p && !own.includes(p) && !auto.includes(p)) auto.push(p);
    }
    of.set(reg.domain, p);
  }
  return { of, auto, names: [...own, ...auto] };
}

/**
 * 流量站点（域名）归哪个项目：{ 域名: 项目名 | null }。档案里有的（旧域名也认）按 siteOwners；
 * 档案里没有的按名字认：先找和域名对得上的文件夹（demo3d.ai → demo3d，veodemo-3.app → veodemo-3-app），
 * 文件夹归哪个项目就算哪个；再找域名以它开头的文件夹（seedancedemo25prompts.com → seedancedemo2-5）；都没有就按项目名认（demoimg.ai → demoimg）。
 */
export function domainProjects(domains, s = readSettings()) {
  const { of, names } = siteOwners(s);
  const folders = topFolders();
  const out = {};
  for (const domain of domains) {
    const d = String(domain).toLowerCase();
    const reg = registrySite(d);
    out[domain] = reg ? of.get(reg.domain) ?? null : guessDomain(d, names, s, folders);
  }
  return out;
}

const pad2 = (n) => String(n).padStart(2, '0');
const stamp = (time) => {
  const t = typeof time === 'number' ? time : Date.parse(time);
  return Number.isFinite(t) ? t : 0;
};
const hm = (t) => (t ? `${pad2(new Date(t).getHours())}:${pad2(new Date(t).getMinutes())}` : '');
const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`)) / 86400000);
const safe = (t) => redact(String(t || '')).text;
const entryTitle = (e) => safe(e.title || firstLine(e.text, 60) || (e.images?.length ? '图片' : '（空）'));

/** 一个项目的所有活动，统一成 { kind, date, t（毫秒）, hm（本地时分）, title, id }。各来源的时间格式不一样（UTC、带时区），先换成毫秒再排 */
function items(b, since) {
  const out = [];
  const seen = new Set();
  for (const r of b.rows) {
    if (r.date < since) continue;
    const key = `${r.kind}:${r.id}:${r.date}`; // Codex 会话“新开”和“最后活动”在同一天只算一次
    if (seen.has(key)) continue;
    seen.add(key);
    const t = stamp(r.time);
    out.push({ kind: r.kind, date: r.date, t, hm: hm(t), title: safe(r.title), id: r.id });
  }
  for (const e of b.entries) {
    const d = capturedDate(e);
    const t = stamp(e.captured_at);
    if (d >= since) out.push({ kind: 'entry', date: d, t, hm: hm(t), title: entryTitle(e), id: e.id, type: e.type || null });
  }
  for (const t of b.done) {
    const d = String(t.at).slice(0, 10);
    const ms = stamp(t.at);
    if (d >= since) out.push({ kind: 'done', date: d, t: ms, hm: hm(ms), title: safe(t.text), id: t.entry_id });
  }
  return out.sort((x, y) => y.t - x.t);
}

/** 先过期和有日期的（早的在前），再没日期的（新记的在前） */
function sortTodos(list) {
  return [...list].sort((a, b) => {
    if (a.due && b.due) return a.due.localeCompare(b.due);
    if (a.due || b.due) return a.due ? -1 : 1;
    return String(b.captured).localeCompare(String(a.captured));
  });
}

async function gather(index) {
  const today = localDate();
  const start = addDays(today, -(WINDOW - 1));
  const s = readSettings();
  const names = projectNames(s);
  const resolve = makeResolver(s, names);
  const buckets = new Map();
  const get = (name) => {
    if (!buckets.has(name)) buckets.set(name, { name, rows: [], entries: [], tasks: [], todos: [], done: [], asks: [], folders: new Map() });
    return buckets.get(name);
  };
  for (const n of names) get(n);
  const loose = new Map();
  for (const r of await activityRange(start, today)) {
    const { folder, project } = resolve(r.dir);
    if (project) {
      const b = get(project);
      b.rows.push(r);
      if (folder && (b.folders.get(folder) || '') < r.date) b.folders.set(folder, r.date);
    } else if (folder && !Object.hasOwn(s.dirs, folder)) {
      if (!loose.has(folder)) loose.set(folder, { folder, rows: [] });
      loose.get(folder).rows.push(r);
    }
  }
  for (const [f, p] of Object.entries(s.dirs)) if (p && !get(p).folders.has(f)) get(p).folders.set(f, null);
  for (const e of index.all()) {
    if (e.project) get(e.project).entries.push(e);
  }
  // 待办按任务卡自己的项目算：一条记录里可能列了好几个项目要做的事
  for (const t of index.openTodos()) {
    if (t.project) get(t.project).todos.push({ id: t.id, text: safe(t.text), due: t.due || null, state: t.state, executor: t.executor, entry_id: t.entry_id, captured: t.captured });
  }
  for (const t of index.allTasks()) {
    if (!t.project) continue;
    get(t.project).tasks.push(t);
    if (t.status === 'done' && t.done_at && String(t.done_at).slice(0, 10) >= start) {
      get(t.project).done.push({ id: t.id, text: t.title, at: t.done_at, entry_id: t.sources?.at(-1) || null });
    }
  }
  for (const d of pendingDecisions()) {
    const n = d.project && (names.includes(d.project) ? d.project : matchName(d.project, names));
    if (n) get(n).asks.push({ summary: safe(d.summary), days_open: d.days_open });
  }
  return { today, s, names, of: siteOwners(s).of, buckets, loose, zh: commitZh() };
}

/** 最近 30 天的动态：一件事一条（pj-feed.mjs） */
const feedOf = (b, { today, zh }) => buildFeed({ entries: b.entries, rows: b.rows, tasks: b.tasks, since: addDays(today, -(TIMELINE - 1)), today, zh });

function summarize(b, { today, s, of }, feed) {
  const all = items(b, addDays(today, -(WINDOW - 1)));
  const dates = [...all.map((x) => x.date), ...b.entries.map(capturedDate)].filter((d) => d && d <= today);
  const last = dates.length ? dates.reduce((a, c) => (c > a ? c : a)) : null;
  const quiet = last ? daysBetween(last, today) : null;
  const overdue = b.todos.filter((t) => t.due && t.due < today).length;
  const status = overdue
    ? { kind: 'over', label: `过期 ${overdue} 件` }
    : quiet === null ? { kind: 'idle', label: '还没有动静' }
    : quiet <= 7 ? { kind: 'active', label: '在推进' }
    : quiet <= 30 ? { kind: 'quiet', label: `${quiet} 天没动` }
    : { kind: 'idle', label: '停了' };
  // 干活波动：哪天动了几下，分 [提交, 对话, 记录, 办完的待办]；没动的日子不列。和日历看板一样数
  const acts = {};
  for (const x of all) if (x.date <= today) (acts[x.date] ??= [0, 0, 0, 0])[ACT[x.kind]] += 1;
  const month = all.filter((x) => x.date >= addDays(today, -(TIMELINE - 1)));
  const uniq = (kinds) => new Set(month.filter((x) => kinds.includes(x.kind)).map((x) => `${x.kind}:${x.id}`)).size;
  const todos = sortTodos(b.todos);
  const meta = s.meta[b.name] || {};
  return {
    name: b.name,
    stage: STAGES.includes(meta.stage) ? meta.stage : '',
    goal: typeof meta.goal === 'string' ? meta.goal : '',
    site: siteOf(b.name, s, of),
    hidden: s.hidden.includes(b.name),
    status,
    last,
    quiet,
    acts,
    latest: latestOf(feed, today),
    next: todos[0] ? { id: todos[0].id, text: todos[0].text, due: todos[0].due, entry_id: todos[0].entry_id } : null,
    open: todos.length,
    overdue,
    asks: b.asks.length,
    totals: { git: uniq(['git']), sessions: uniq(['codex', 'claude']), records: month.filter((x) => x.kind === 'entry').length, done: month.filter((x) => x.kind === 'done').length },
    folders: [...b.folders].map(([folder, d]) => ({ folder, last: d, manual: Object.hasOwn(s.dirs, folder) })).sort((x, y) => String(y.last || '').localeCompare(String(x.last || ''))),
  };
}

const ACT = { git: 0, codex: 1, claude: 1, entry: 2, done: 3 };
const RANK = { over: 0, active: 1, quiet: 2, idle: 3 };

/** 项目列表：有过期的排前面，然后按最后动的时间 */
export async function projectsOverview(index) {
  const g = await gather(index);
  const list = [...g.buckets.values()].map((b) => summarize(b, g, feedOf(b, g)));
  const visible = list
    .filter((p) => !p.hidden)
    .sort((a, b) => RANK[a.status.kind] - RANK[b.status.kind] || String(b.last || '').localeCompare(String(a.last || '')) || a.name.localeCompare(b.name));
  const since = addDays(g.today, -(TIMELINE - 1));
  const loose = [...g.loose.values()]
    .map((l) => {
      const ids = (kinds) => new Set(l.rows.filter((r) => kinds.includes(r.kind) && r.date >= since).map((r) => r.id)).size;
      const last = l.rows.reduce((a, r) => (r.date > a ? r.date : a), '');
      return { folder: l.folder, last, git: ids(['git']), sessions: ids(['codex', 'claude']) };
    })
    .filter((l) => l.last >= since)
    .sort((a, b) => b.last.localeCompare(a.last));
  return { today: g.today, projects: visible, hidden: list.filter((p) => p.hidden).map((p) => p.name), loose, stages: STAGES, names: g.names };
}

/** 一个项目的详情：最近 30 天的动态（一件事一条）、待办、记录、待拍板、算进来的文件夹 */
export async function projectDetail(index, name) {
  const g = await gather(index);
  const b = g.buckets.get(name);
  if (!b) throw Object.assign(new Error(`没有这个项目：${name}`), { status: 404 });
  const feed = feedOf(b, g);
  const sum = summarize(b, g, feed);
  const entries = [...b.entries]
    .sort((x, y) => stamp(y.captured_at) - stamp(x.captured_at))
    .slice(0, 30)
    .map((e) => ({ id: e.id, title: entryTitle(e), type: e.type || null, captured_at: e.captured_at, summary: e.sensitive ? null : e.summary || null }));
  return {
    ...sum,
    today: g.today,
    known: g.names.includes(name),
    feed,
    todos: sortTodos(b.todos),
    done: b.done.sort((x, y) => stamp(y.at) - stamp(x.at)).slice(0, 10).map((t) => ({ text: safe(t.text), at: t.at, entry_id: t.entry_id })),
    entries,
    entries_total: b.entries.length,
    asks: b.asks,
    stages: STAGES,
    names: g.names,
    all_folders: topFolders().sort((x, y) => x.localeCompare(y)),
  };
}

/** 这个项目最近 30 天的提交 [{ id, title, zh }]，翻成中文时用 */
export async function projectCommits(index, name) {
  const g = await gather(index);
  const b = g.buckets.get(name);
  if (!b) throw Object.assign(new Error(`没有这个项目：${name}`), { status: 404 });
  return feedOf(b, g).days.flatMap((d) => d.commits);
}

// ---------- 日历看板 ----------

/**
 * 日历看板：一个月里每个项目每天动了多少，到期的待办落在哪天，这个月完成了哪些事。
 * 动静 = 提交 + 会话 + 记录 + 勾完的待办，和项目页的“两周动静”一样数。
 * 项目按项目页的规则认（sample2video.im、sample-2.run-geo 都算 sample-2）；对不上的文件夹并成一行“没归项目的文件夹”。
 * 范围是月历整周（含上月末、下月初），按天的视图要用；合计只算本月。全部本地算，不调模型。
 */
export async function projectCalendar(index, ym) {
  const today = localDate();
  const { start, end } = gridRange(ym);
  const s = readSettings();
  const names = projectNames(s);
  const resolve = makeResolver(s, names);
  const canon = (p) => (p ? (names.includes(p) ? p : matchName(p, names) || p) : null);
  const inRange = (d) => !!d && d >= start && d <= end;
  const inMonth = (d) => !!d && d.startsWith(ym);

  const OTHER = '\0other';
  const rowsBy = new Map();
  const row = (name) => {
    if (!rowsBy.has(name)) rowsBy.set(name, { name, cells: {}, sessions: new Set(), folders: new Map() });
    return rowsBy.get(name);
  };
  const cell = (r, date) => (r.cells[date] ??= { n: 0, git: 0, sessions: 0, notes: 0, done: [], due: [], top: '', t: 0 });
  const days = {};
  const day = (date) => (days[date] ??= { n: 0, git: 0, sessions: 0, notes: 0, done: 0, due: [] });
  const monthSessions = new Set();

  const seen = new Set();
  for (const r of await activityRange(start, end)) {
    if (!inRange(r.date)) continue;
    const key = `${r.kind}:${r.id}:${r.date}`; // Codex 会话“新开”和“最后活动”在同一天只算一次
    if (seen.has(key)) continue;
    seen.add(key);
    const { folder, project } = resolve(r.dir);
    const p = row(project || OTHER);
    if (!project && folder && inMonth(r.date)) p.folders.set(folder, (p.folders.get(folder) || 0) + 1);
    const c = cell(p, r.date);
    const d = day(r.date);
    c.n++;
    d.n++;
    if (r.kind === 'git') {
      c.git++;
      d.git++;
      const t = stamp(r.time);
      if (t >= c.t) Object.assign(c, { t, top: commitLine(r.title) });
    } else {
      c.sessions++;
      d.sessions++;
      if (inMonth(r.date)) {
        p.sessions.add(`${r.kind}:${r.id}`);
        monthSessions.add(`${r.kind}:${r.id}`);
      }
    }
  }

  for (const e of index.all()) {
    const date = capturedDate(e);
    if (!inRange(date)) continue;
    day(date).notes++;
    day(date).n++;
    const name = canon(e.project);
    if (!name) continue;
    const c = cell(row(name), date);
    c.notes++;
    c.n++;
  }

  const doneList = [];
  const dueList = [];
  for (const t of index.allTasks()) {
    if (t.status === 'dropped') continue;
    const name = canon(t.project);
    const item = { id: t.id, text: safe(t.title), entry_id: t.sources?.at(-1) || null };
    if (t.status === 'done') {
      const date = String(t.done_at || '').slice(0, 10);
      if (!inRange(date)) continue;
      day(date).done++;
      day(date).n++;
      if (name) {
        const c = cell(row(name), date);
        c.done.push(item.text);
        c.n++;
      }
      if (inMonth(date)) doneList.push({ ...item, date, project: name });
    } else if (inRange(t.due)) {
      const due = { ...item, date: t.due, project: name, over: t.due < today };
      day(t.due).due.push(due);
      if (name) cell(row(name), t.due).due.push({ text: due.text, over: due.over });
      if (inMonth(t.due)) dueList.push(due);
    }
  }

  const open = new Map();
  for (const t of index.openTodos()) {
    const name = canon(t.project);
    if (!name) continue;
    if (!open.has(name)) open.set(name, []);
    open.get(name).push({ id: t.id, text: safe(t.text), due: t.due || null, captured: t.captured });
  }

  const hidden = new Set(s.hidden);
  const projects = [];
  for (const r of rowsBy.values()) {
    if (hidden.has(r.name)) continue;
    const month = Object.entries(r.cells).filter(([d]) => inMonth(d));
    const sum = (k) => month.reduce((a, [, c]) => a + (Array.isArray(c[k]) ? c[k].length : c[k]), 0);
    const n = sum('n');
    if (!n && !sum('due')) continue;
    const active = month.filter(([, c]) => c.n).map(([d]) => d).sort();
    const todos = sortTodos(open.get(r.name) || []);
    const other = r.name === OTHER;
    projects.push({
      name: other ? '' : r.name,
      other,
      folders: other ? [...r.folders].sort((a, b) => b[1] - a[1]).map(([f]) => f) : [],
      n,
      git: sum('git'),
      sessions: r.sessions.size,
      notes: sum('notes'),
      done: sum('done'),
      first: active[0] || null,
      last: active.at(-1) || null,
      open: todos.length,
      next: todos[0] ? { id: todos[0].id, text: todos[0].text, due: todos[0].due } : null,
      cells: Object.fromEntries(Object.entries(r.cells).map(([d, c]) => [d, { n: c.n, git: c.git, sessions: c.sessions, notes: c.notes, done: c.done, due: c.due, top: c.top }])),
    });
  }
  // 动静多的在上；没归项目的文件夹放最后
  projects.sort((a, b) => a.other - b.other || b.n - a.n || String(b.last).localeCompare(String(a.last)));

  const shown = new Set(projects.map((p) => p.name));
  const quiet = names.filter((n) => !shown.has(n) && !hidden.has(n));
  const monthDays = Object.entries(days).filter(([d]) => inMonth(d)).map(([, d]) => d);
  const total = (k) => monthDays.reduce((a, d) => a + d[k], 0);
  const order = new Map(projects.map((p, i) => [p.name, i]));
  const byRow = (a, b) => (order.get(a.project) ?? 1e3) - (order.get(b.project) ?? 1e3);
  return {
    ym,
    start,
    end,
    today,
    totals: { commits: total('git'), sessions: monthSessions.size, notes: total('notes'), done: total('done'), projects: projects.filter((p) => !p.other && p.n).length },
    days,
    projects,
    quiet,
    done: doneList.sort((a, b) => byRow(a, b) || b.date.localeCompare(a.date)),
    due: dueList.sort((a, b) => a.date.localeCompare(b.date) || byRow(a, b)),
  };
}

/**
 * 一年总览：截到 end 那一周，往前 53 周，一天一个数（提交 + 会话 + 记录 + 勾完的待办），
 * 再按项目各拆一份。数组按天排，第 i 个是 start 之后第 i 天。项目归属和月看板一样。
 */
export async function projectYear(index, end = localDate()) {
  const today = localDate();
  if (end > today) end = today;
  const wd = (new Date(`${end}T12:00:00`).getDay() + 6) % 7; // 周一 = 0
  const start = addDays(end, -wd - 52 * 7);
  const len = 53 * 7;
  const at = (d) => (d && d >= start && d <= end ? Math.round((Date.parse(`${d}T12:00:00`) - Date.parse(`${start}T12:00:00`)) / 864e5) : -1);
  const s = readSettings();
  const names = projectNames(s);
  const resolve = makeResolver(s, names);
  const canon = (p) => (p ? (names.includes(p) ? p : matchName(p, names) || p) : null);
  const zero = () => new Array(len).fill(0);
  const total = { n: zero(), git: zero(), sessions: zero(), notes: zero(), done: zero() };
  const OTHER = '\0other';
  const rows = new Map();
  const add = (name, i, k) => {
    total.n[i]++;
    total[k][i]++;
    if (!name) return;
    if (!rows.has(name)) rows.set(name, { n: zero(), git: zero() });
    const r = rows.get(name);
    r.n[i]++;
    if (k === 'git') r.git[i]++;
  };

  // 过去的天缓存得久，只有今天这段常读
  const past = end === today ? addDays(today, -1) : end;
  const acts = [...(past >= start ? await activityRange(start, past) : []), ...(end === today ? await activityRange(today, today) : [])];
  const seen = new Set();
  for (const r of acts) {
    const i = at(r.date);
    const key = `${r.kind}:${r.id}:${r.date}`;
    if (i < 0 || seen.has(key)) continue;
    seen.add(key);
    add(resolve(r.dir).project || OTHER, i, r.kind === 'git' ? 'git' : 'sessions');
  }
  for (const e of index.all()) {
    const i = at(capturedDate(e));
    if (i >= 0) add(canon(e.project), i, 'notes');
  }
  for (const t of index.allTasks()) {
    if (t.status !== 'done') continue;
    const i = at(String(t.done_at || '').slice(0, 10));
    if (i >= 0) add(canon(t.project), i, 'done');
  }

  const hidden = new Set(s.hidden);
  const projects = [...rows]
    .filter(([name]) => !hidden.has(name))
    .map(([name, r]) => ({ name: name === OTHER ? '' : name, other: name === OTHER, n: r.n.reduce((a, b) => a + b, 0), git: r.git.reduce((a, b) => a + b, 0), days: r.n, gitDays: r.git }))
    .filter((p) => p.n)
    .sort((a, b) => a.other - b.other || b.n - a.n);
  return { start, end, today, days: total, projects };
}

// ---------- 设置 ----------

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
function cleanName(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim();
  if (!NAME_OK(n)) throw bad('项目名要 1–60 个字，不能有斜杠');
  return n;
}
function cleanFolder(folder) {
  const f = String(folder || '');
  if (!f || f.length > 200 || /[/\\\n]/.test(f) || f === '.' || f === '..') throw bad('文件夹名不对');
  return f;
}

/** 加一个项目；带 folder 时把那个文件夹归给它 */
export function addProject({ name, folder }) {
  const s = readSettings();
  const n = cleanName(name);
  if (!projectNames(s).includes(n)) s.added.push(n);
  s.hidden = s.hidden.filter((x) => x !== n);
  if (folder) s.dirs[cleanFolder(folder)] = n;
  writeSettings(s);
  return { name: n };
}

/** 文件夹归给哪个项目。project 为 null：恢复按名字自动认；为空字符串：这个文件夹不算任何项目 */
export function assignFolder({ folder, project }) {
  const s = readSettings();
  const f = cleanFolder(folder);
  if (project === null || project === undefined) delete s.dirs[f];
  else if (project === '') s.dirs[f] = '';
  else {
    const n = cleanName(project);
    if (!projectNames(s).includes(n)) throw bad(`没有这个项目：${n}`);
    s.dirs[f] = n;
  }
  writeSettings(s);
  return { folder: f, project: s.dirs[f] ?? null };
}

/** 改阶段、目标、接哪个站点的网站数据，隐藏或显示 */
export function setProject(name, { stage, goal, hidden, site } = {}) {
  const s = readSettings();
  const n = cleanName(name);
  const meta = { ...(s.meta[n] || {}) };
  if (stage !== undefined) {
    if (stage && !STAGES.includes(stage)) throw bad('阶段不对');
    meta.stage = stage || undefined;
  }
  if (goal !== undefined) {
    const t = String(goal).replace(/\s+/g, ' ').trim();
    if (t.length > 120) throw bad('目标最多 120 个字');
    meta.goal = t || undefined;
  }
  if (site !== undefined) {
    if (site && !SITE_NAME.test(String(site))) throw bad('站点名不对');
    // 断开：档案里有业务库的会自动接上，所以记一个空的，表示不要接
    meta.site = site ? String(site) : siteOf(n, { ...s, meta: {} }) ? '' : undefined;
  }
  s.meta[n] = JSON.parse(JSON.stringify(meta));
  if (!Object.keys(s.meta[n]).length) delete s.meta[n];
  if (hidden !== undefined) s.hidden = hidden ? [...new Set([...s.hidden, n])] : s.hidden.filter((x) => x !== n);
  writeSettings(s);
  return { name: n, stage: s.meta[n]?.stage || '', goal: s.meta[n]?.goal || '', site: siteOf(n, s), hidden: s.hidden.includes(n) };
}
