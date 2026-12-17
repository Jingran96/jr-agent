// 日历每天的“记录”和“完成”。只整理已有的手记、提交、会话标题，不调模型。
import { addDays } from './config.mjs';
import { redact } from './redact.mjs';
import { capturedDate } from './store.mjs';

const COMMIT_PREFIX = /^(feat|fix|chore|docs?|seo|copy|ui|ux|test|refactor|style|perf|build|ci|db|assets|analytics|i18n)(\([^)]*\))?!?:\s*/i;
// 这些开头的会话是 agent 派出去的任务，不是你当天问的话
const NOT_A_QUESTION = /^(read-only|#|you are|you write|你是|你在|repo\b|task\b|in this\b|continue\b|follow\b|use (only|your)\b|edit the\b|read brief|reply\b|new session|任务|只读|只调研|调研|简短调研|用中文|在当前仓库|老板问|用户要求|用户授权|请与 |（只发了文件）)/i;
const URLS = /https?:\/\/[^\s，。；）)]+/g;

/** 文件夹名归到项目：demoshorts/wt-x、acme3-run-wt-ad49、demobanana-2----3.10 */
export const shortProject = (p) => String(p || '其他').split('/')[0].replace(/-wt-.*$/, '').replace(/-{2,}.*$/, '') || '其他';

export const commitLine = (title) => String(title || '').replace(COMMIT_PREFIX, '');

/** 会话第一句话变成一条“问过的”；agent 任务、路径返回 null */
export function askLine(title) {
  const t = String(title || '').trim();
  if (t.length < 2 || NOT_A_QUESTION.test(t) || /\/Users\/|\bsrc\//.test(t) || /^[\w./-]+$/.test(t)) return null;
  const urls = t.match(URLS);
  if (!urls) return t;
  const host = urls[0].replace(/^https?:\/\//, '').split('/')[0];
  const rest = t.replace(URLS, ' ').replace(/\s+/g, ' ').trim();
  return rest.length > 1 ? `${rest}（${host}）` : `发来链接 ${host}`;
}

/** 整月合计：同一个提交、同一个会话跨天也只算一次 */
export function monthTotals({ rows = [], entries = [], ym }) {
  const commits = new Set();
  const sessions = new Set();
  for (const r of rows) {
    if (!String(r.date).startsWith(ym)) continue;
    (r.kind === 'git' ? commits : sessions).add(`${r.kind}:${r.id}`);
  }
  return { commits: commits.size, sessions: sessions.size, notes: entries.filter((e) => capturedDate(e).startsWith(ym)).length };
}

/** 周一开头的月历范围，和页面上画的格子一致 */
export function gridRange(ym) {
  const [y, m] = ym.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const pad = (n) => String(n).padStart(2, '0');
  const start = addDays(`${ym}-01`, -((first.getDay() + 6) % 7));
  const lastDay = new Date(y, m, 0).getDate();
  const lastDate = new Date(y, m - 1, lastDay);
  const end = addDays(`${ym}-${pad(lastDay)}`, 6 - ((lastDate.getDay() + 6) % 7));
  return { start, end };
}

/**
 * 把一段时间的手记、活动、SOP 打卡，折成每天一份。
 * 完成 = 提交 + 勾完的 SOP + 勾完的待办；只开了会话不算完成，单独计数。
 */
export function buildDays({ rows = [], entries = [], tasks = [], sop = {}, start, end }) {
  const days = {};
  const day = (d) => (days[d] ??= { notes: [], asks: [], commits: [], commit_total: 0, git: new Set(), talks: new Set(), sop: null, weekly: [], todos_done: [], due: [] });
  const inRange = (d) => d >= start && d <= end;

  for (const e of entries) {
    const cap = capturedDate(e);
    const text = e.sensitive ? redact(e.text).text : String(e.text || '');
    const note = { id: e.id, title: e.title || text.trim().split('\n')[0].slice(0, 40) || (e.images?.length ? '图片' : ''), type: e.type, pending: e.status === 'pending' };
    if (inRange(cap)) day(cap).notes.push(note);
    if (e.event_date && e.event_date !== cap && inRange(e.event_date)) day(e.event_date).notes.push({ ...note, moved: true });
  }

  // 待办按任务卡数：一张卡来自几条记录也只算一件
  for (const t of tasks) {
    if (t.status === 'dropped') continue;
    const done = t.status === 'done';
    if (t.due && !done && inRange(t.due)) day(t.due).due.push({ text: t.title, entry_id: t.sources?.at(-1) || null });
    const doneOn = done && t.done_at ? String(t.done_at).slice(0, 10) : null;
    if (doneOn && inRange(doneOn)) day(doneOn).todos_done.push(t.title);
  }

  for (const r of rows) {
    if (!inRange(r.date)) continue;
    const d = day(r.date);
    if (r.kind === 'git') {
      if (d.git.has(r.id)) continue;
      d.git.add(r.id);
      d.commit_total++;
      const project = shortProject(r.project);
      const c = d.commits.find((x) => x.project === project);
      const title = commitLine(r.title);
      if (!c) d.commits.push({ project, count: 1, title, time: r.time });
      else {
        c.count++;
        // 每个项目展示最近的一次提交
        if (new Date(r.time) > new Date(c.time)) Object.assign(c, { title, time: r.time });
      }
    } else {
      const key = `${r.kind}:${r.id}`;
      if (d.talks.has(key)) continue;
      d.talks.add(key);
      const ask = r.note === '新开' ? askLine(r.title) : null;
      if (ask && !d.asks.includes(ask)) d.asks.push(ask);
    }
  }

  for (const [d, s] of Object.entries(sop)) {
    if (!inRange(d)) continue;
    const x = day(d);
    if (s.done?.length) x.sop = { done: s.done, total: s.total };
    x.weekly = s.weekly || [];
  }

  const out = {};
  for (const [date, d] of Object.entries(days)) {
    out[date] = {
      notes: d.notes,
      asks: d.asks,
      commits: d.commits.sort((a, b) => b.count - a.count).map(({ project, count, title }) => ({ project, count, title })),
      commit_total: d.commit_total,
      sessions: d.talks.size,
      sop: d.sop,
      weekly: d.weekly,
      todos_done: d.todos_done,
      due: d.due,
    };
  }
  return out;
}
