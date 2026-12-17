// 首页右边的便利贴：像贴在显示器边上的几张小纸条。
// 两种：自己写的一句话（text），或者从待办里挑出来贴上的（task，存任务卡编号）。
// 存在 data/state/stickies.json，数组顺序就是贴的顺序。待办那种只存编号和当时的标题，
// 显示时按任务卡现在的样子来：改了标题跟着变，勾掉了划线，做完的第二天自动撕掉。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dirs, localDate, localIso } from './config.mjs';

export const COLORS = ['y', 'p', 'b', 'g']; // 黄、粉、蓝、绿
export const MAX_STICKIES = 8;
const TEXT_MAX = 200;

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const file = () => path.join(dirs.state, 'stickies.json');

function load() {
  try {
    const list = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return Array.isArray(list) ? list.filter((n) => n && typeof n.id === 'string') : [];
  } catch {
    return [];
  }
}

function save(list) {
  const f = file();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`);
  fs.renameSync(tmp, f);
}

const cleanText = (v) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, TEXT_MAX);
const cleanColor = (v, fallback = 'y') => (COLORS.includes(v) ? v : fallback);
const isTaskId = (v) => typeof v === 'string' && /^T-\d{4,}$/.test(v);

/** 贴上的待办现在什么样。任务卡没了（删了、不做了）就标 gone，留给你自己撕 */
function view(n, index, today) {
  if (!n.task) return { id: n.id, color: n.color, text: n.text };
  const t = index?.tasks?.get(n.task);
  const gone = !t || t.status === 'dropped';
  return {
    id: n.id,
    color: n.color,
    task: n.task,
    text: t?.title || n.text,
    due: gone ? null : t.due || null,
    done: !gone && t.status === 'done',
    done_today: !gone && t.status === 'done' && String(t.done_at || '').slice(0, 10) === today,
    gone,
    project: t?.project || null,
    entry_id: t?.sources?.at(-1) || null,
  };
}

/** 做完的待办只留到做完那天，之后自动撕掉 */
export function listStickies(index) {
  const today = localDate();
  const list = load();
  const shown = [];
  const keep = [];
  for (const n of list) {
    const v = view(n, index, today);
    if (v.done && !v.done_today) continue;
    keep.push(n);
    shown.push(v);
  }
  if (keep.length !== list.length) save(keep);
  return { notes: shown, max: MAX_STICKIES, colors: COLORS };
}

export function addSticky({ text, color, task, at } = {}, index) {
  const list = load();
  if (list.length >= MAX_STICKIES) throw bad(`最多贴 ${MAX_STICKIES} 张，先撕掉一张`);
  const note = { id: `s${crypto.randomBytes(4).toString('hex')}`, color: cleanColor(color), created_at: localIso() };
  if (task !== undefined) {
    if (!isTaskId(task)) throw bad('待办编号不对');
    if (list.some((n) => n.task === task)) throw bad('这件待办已经贴上了');
    const t = index?.tasks?.get(task);
    if (!t) throw bad('没有这件待办', 404);
    note.task = task;
    note.text = cleanText(t.title);
  } else {
    note.text = cleanText(text);
    if (!note.text) throw bad('写点什么再贴');
  }
  const i = Number.isInteger(at) ? Math.max(0, Math.min(at, list.length)) : list.length;
  list.splice(i, 0, note);
  save(list);
  return note;
}

export function updateSticky(id, { text, color } = {}) {
  const list = load();
  const n = list.find((x) => x.id === id);
  if (!n) throw bad('这张便利贴已经撕掉了', 404);
  if (text !== undefined) {
    if (n.task) throw bad('待办贴的字跟着待办走，去待办里改');
    const next = cleanText(text);
    if (!next) throw bad('写点什么再贴');
    n.text = next;
  }
  if (color !== undefined) n.color = cleanColor(color, n.color);
  save(list);
  return n;
}

/** 撕掉一张，返回它原来的样子和位置，撤销时原样贴回去 */
export function removeSticky(id) {
  const list = load();
  const at = list.findIndex((x) => x.id === id);
  if (at < 0) throw bad('这张便利贴已经撕掉了', 404);
  const [note] = list.splice(at, 1);
  save(list);
  return { note, at };
}

export function restoreSticky({ note, at } = {}) {
  if (!note || typeof note.id !== 'string' || !/^s[0-9a-f]{8}$/.test(note.id)) throw bad('贴不回去了');
  const list = load();
  if (list.some((x) => x.id === note.id)) return note;
  if (list.length >= MAX_STICKIES) throw bad(`最多贴 ${MAX_STICKIES} 张，先撕掉一张`);
  const clean = { id: note.id, color: cleanColor(note.color), created_at: typeof note.created_at === 'string' ? note.created_at : localIso() };
  if (note.task !== undefined) {
    if (!isTaskId(note.task)) throw bad('待办编号不对');
    if (list.some((n) => n.task === note.task)) return note;
    clean.task = note.task;
  }
  clean.text = cleanText(note.text);
  if (!clean.text && !clean.task) throw bad('贴不回去了');
  const i = Number.isInteger(at) ? Math.max(0, Math.min(at, list.length)) : list.length;
  list.splice(i, 0, clean);
  save(list);
  return clean;
}

/** 拖动换位置：按给的编号排，没提到的接在后面 */
export function orderStickies(ids) {
  if (!Array.isArray(ids)) throw bad('顺序格式不对');
  const list = load();
  const rank = new Map(ids.map((id, i) => [id, i]));
  const sorted = [...list].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
  save(sorted);
  return sorted;
}
