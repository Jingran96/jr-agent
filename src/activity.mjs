// 只读活动流：git 提交、Codex 线程、Claude 会话，按天按项目折叠。不调模型，不写任何来源。
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addDays, AICODING, config, localDate } from './config.mjs';
import { redact } from './redact.mjs';

const HOME = os.homedir();
// 测试时用 JOT_CODEX_HOME / JOT_CLAUDE_DIR 指到临时目录
export const CODEX_HOME = process.env.JOT_CODEX_HOME || path.join(HOME, '.codex');
export const CODEX_DB = path.join(CODEX_HOME, 'state_5.sqlite');
export const CLAUDE_PROJECTS = process.env.JOT_CLAUDE_DIR || path.join(HOME, '.claude', 'projects');
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', 'build', '.git', '.vercel', 'vendor', 'cache', 'public']);
// 只数自己的提交：设置里写了 gitAuthors 就按它（可以写几个名字或邮箱），没写就用本机 git 配的名字和邮箱；都没有就不筛
let gitSelf;
function authors() {
  const set = config().gitAuthors;
  if (set.length) return set;
  if (gitSelf === undefined) {
    gitSelf = [];
    for (const k of ['user.name', 'user.email']) {
      try {
        const v = execFileSync('git', ['config', '--global', k], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        if (v) gitSelf.push(v);
      } catch {}
    }
  }
  return gitSelf;
}

export function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15_000, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8', ...opts }, (err, stdout) =>
      resolve(err ? '' : stdout),
    );
  });
}

// Codex 把附带的文件路径写在标题开头，真正的话在 “## My request” 后面
const CODEX_FILES = /^\s*#\s*Files mentioned by the user:[\s\S]*?(?:##\s*My request[^:\n]*:\s*|$)/i;

/** 标题清洗：去实体、去链接语法、脱敏、截断 */
export function cleanTitle(s, n = 70) {
  const raw = String(s || '');
  const body = raw.replace(CODEX_FILES, '');
  let t = (raw.trim() && !body.trim() ? '（只发了文件）' : body)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&(amp|lt|gt|quot);/g, (m) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' })[m])
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]{1,60}>/g, ' ')
    .replace(/[\w.+\\-]+@[\w-]+\.[\w.-]+/g, '（邮箱）') // 窗口可能被截图或共屏，会话标题里的邮箱不露出来
    .replace(/\s+/g, ' ')
    .trim();
  t = redact(t).text;
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

export function projectOf(p) {
  if (!p) return '其他';
  const rel = path.relative(AICODING, p);
  if (!rel.startsWith('..') && rel) return rel.split(path.sep).slice(0, 2).join('/');
  return path.basename(p) || '其他';
}

// ---------- git ----------

let repoCache = { at: 0, list: [] };

export function findRepos() {
  if (Date.now() - repoCache.at < 3_600_000 && repoCache.list.length) return repoCache.list;
  const out = [];
  const visit = (dir, depth) => {
    let list;
    try {
      list = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (list.some((d) => d.name === '.git')) {
      out.push(dir);
      return;
    }
    if (depth <= 0) return;
    for (const d of list) {
      if (d.isDirectory() && !SKIP_DIRS.has(d.name) && !d.name.startsWith('.')) visit(path.join(dir, d.name), depth - 1);
    }
  };
  visit(AICODING, 3);
  out.sort(); // 顺序固定：同一个提交在几个文件夹里都有时，归给排在前面的那个
  repoCache = { at: Date.now(), list: out };
  return out;
}

async function gitRange(start, end) {
  const repos = findRepos();
  const outs = new Array(repos.length);
  let i = 0;
  const worker = async () => {
    while (i < repos.length) {
      const k = i++;
      outs[k] = await run('git', [
        '-C', repos[k], 'log', '--all', '--no-merges',
        ...authors().map((a) => `--author=${a}`),
        `--since=${start}T00:00:00`, `--until=${addDays(end, 1)}T00:00:00`,
        '--format=%H%x1f%aI%x1f%s',
      ]);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  // 同一个提交常在几个文件夹里都有（复制出来的站、共用的远端）。只算一次，
  // 按文件夹顺序归给第一个，别按哪个 git 先跑完，不然每次刷新归属都可能变
  const seen = new Set();
  const rows = [];
  repos.forEach((repo, k) => {
    for (const line of (outs[k] || '').split('\n')) {
      const [hash, time, subject] = line.split('\x1f');
      if (!hash || seen.has(hash)) continue;
      seen.add(hash);
      rows.push({ kind: 'git', id: hash.slice(0, 8), date: localDate(new Date(time)), time, project: projectOf(repo), dir: repo, title: cleanTitle(subject, 90) });
    }
  });
  return rows;
}

// ---------- codex ----------

/** 去噪：排除 Guardian 评审、子线程、自动化任务 */
export const CODEX_NOISE_SQL =
  "title != 'Guardian review' AND source NOT LIKE '%subagent%' " +
  "AND COALESCE(thread_source,'user') NOT IN ('guardian_review','automation')";

async function codexRange(start, end) {
  if (!fs.existsSync(CODEX_DB)) return [];
  const startSec = Math.floor(new Date(`${start}T00:00:00`).getTime() / 1000);
  const endSec = Math.floor(new Date(`${addDays(end, 1)}T00:00:00`).getTime() / 1000);
  const sql =
    `SELECT id, cwd, title, created_at, updated_at FROM threads WHERE ${CODEX_NOISE_SQL} ` +
    `AND ((updated_at >= ${startSec} AND updated_at < ${endSec}) OR (created_at >= ${startSec} AND created_at < ${endSec}))`;
  const out = await run('sqlite3', ['-readonly', '-json', CODEX_DB, sql]);
  if (!out.trim()) return [];
  let threads;
  try {
    threads = JSON.parse(out);
  } catch {
    return [];
  }
  const rows = [];
  for (const t of threads) {
    const created = localDate(new Date(t.created_at * 1000));
    const updated = localDate(new Date(t.updated_at * 1000));
    const base = { kind: 'codex', id: String(t.id).slice(0, 8), project: projectOf(t.cwd), dir: t.cwd || '', title: cleanTitle(t.title) };
    // updated_at 只代表最后活动，不代表完成
    if (created >= start && created <= end) rows.push({ ...base, date: created, time: new Date(t.created_at * 1000).toISOString(), note: '新开' });
    if (updated !== created && updated >= start && updated <= end) rows.push({ ...base, date: updated, time: new Date(t.updated_at * 1000).toISOString(), note: '最后活动' });
  }
  return rows;
}

// ---------- claude ----------

const claudeCache = new Map();

function readClaudeSession(file, mtimeMs) {
  const hit = claudeCache.get(file);
  if (hit?.mtimeMs === mtimeMs) return hit.value;
  let value = null;
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    let title = null;
    let first = null;
    let cwd = null;
    let startedAt = null;
    for (const line of buf.slice(0, n).toString('utf8').split('\n')) {
      let d;
      try {
        d = JSON.parse(line);
      } catch {
        continue;
      }
      if (d.type === 'custom-title' && d.customTitle) title = d.customTitle;
      if (d.type === 'ai-title' && d.aiTitle && !title) title = d.aiTitle;
      if (!cwd && d.cwd) cwd = d.cwd;
      if (!startedAt && d.timestamp) startedAt = d.timestamp;
      if (!first && d.type === 'user' && !d.isSidechain && !d.isMeta) {
        const c = d.message?.content;
        const text = typeof c === 'string' ? c : Array.isArray(c) ? c.find((x) => x.type === 'text')?.text : '';
        if (text && !/^\s*</.test(text)) first = text;
      }
    }
    if (startedAt && (title || first)) value = { title: cleanTitle(title || first), cwd, startedAt };
  } catch {}
  claudeCache.set(file, { mtimeMs, value });
  return value;
}

function claudeRange(start, end) {
  const rows = [];
  let projects;
  try {
    projects = fs.readdirSync(CLAUDE_PROJECTS);
  } catch {
    return rows;
  }
  for (const p of projects) {
    const dir = path.join(CLAUDE_PROJECTS, p);
    let files;
    try {
      files = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl') || f.startsWith('agent-')) continue;
      const file = path.join(dir, f);
      let st;
      try {
        st = fs.statSync(file);
      } catch {
        continue;
      }
      const updated = localDate(st.mtime);
      if (updated < start) continue;
      const s = readClaudeSession(file, st.mtimeMs);
      if (!s) continue;
      const created = localDate(new Date(s.startedAt));
      const base = { kind: 'claude', id: f.slice(0, 8), project: projectOf(s.cwd), dir: s.cwd || '', title: s.title };
      if (created >= start && created <= end) rows.push({ ...base, date: created, time: s.startedAt, note: '新开' });
      if (updated !== created && updated <= end) rows.push({ ...base, date: updated, time: st.mtime.toISOString(), note: '最后活动' });
    }
  }
  return rows;
}

// ---------- 汇总 ----------

const rangeCache = new Map();

/** 过去的月份基本不变，缓存 6 小时；含今天的范围缓存 3 分钟 */
export async function activityRange(start, end) {
  const key = `${start}|${end}`;
  const ttl = end >= localDate() ? 180_000 : 6 * 3_600_000;
  const hit = rangeCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.rows;
  const [git, codex] = await Promise.all([gitRange(start, end), codexRange(start, end)]);
  const rows = [...git, ...codex, ...claudeRange(start, end)];
  rangeCache.set(key, { at: Date.now(), rows });
  return rows;
}

/** 一天的活动，按项目折叠（默认收起，避免噪声盖过手记） */
export function foldByProject(rows) {
  const map = new Map();
  for (const r of rows) {
    const g = map.get(r.project) || { project: r.project, git: [], codex: [], claude: [] };
    if (!g[r.kind].some((x) => x.id === r.id)) g[r.kind].push(r);
    map.set(r.project, g);
  }
  return [...map.values()].sort((a, b) => b.git.length - a.git.length || b.codex.length - a.codex.length);
}
