// 主线：跨所有项目、你亲自点头的“要事”，和你确认过的“准则”。存在 data/focus.json 一个文件，改之前占锁。
//
// 要事 G-0001：要做成什么（title）、为什么重要（why）、怎么算闭环（done_when），挂着哪几张任务卡（tasks）。
//   每件走一圈：定（写清为什么、怎么算闭环）→ 做（挂上的待办）→ 验（待办做完了，你对照标准核对、写证据）→ 沉（闭环时沉淀成一条准则）。
//   进度、到了哪一步、下一步、卡在哪，都按任务卡现算，不存，agent 用 jot task done 做完一张，这里马上跟着动。
// 准则 R-0001：只有你写的、或者你点了采纳的才进来，所以是“非常确认”的那一层。
//   agent 接活时（jot lessons --here、jot task brief）带上；写“R-0003 用上了 / 不对：…”记到上面。
//
// 建议：代码按任务卡、经验卡、便利贴的字段挑（不花额度）；“让 Agent 理一遍”在 focus-ai.mjs，引用的编号代码核对过才收。
// 所有建议都要你点采纳才进主线。
import fs from 'node:fs';
import path from 'node:path';
import { addDays, DATA, dirs, localDate, localIso } from './config.mjs';
import { LESSON_KIND_CN, listLessons, readLesson, reviewLesson, tagsOf } from './lessons.mjs';
import { projectNames } from './projects.mjs';
import { redact } from './redact.mjs';
import { mondayOf } from './sop.mjs';
import { firstLine, taskState, writeAtomic } from './store.mjs';
import { inQuotes, readiness, withFileLock } from './tasks.mjs';

export const AREAS = {
  ship: '上线与可用性', seo: 'SEO 与流量', money: '支付与收入', auth: '登录与账号',
  content: '内容与文案', ops: '运营与客服', work: '做事方式', other: '其他',
};
export const STAGE_CN = { plan: '先定清楚', doing: '推进中', verify: '等你验证', closed: '已闭环', settled: '已沉淀', dropped: '不做了' };
const AREA_OF_TAG = {
  deploy: 'ship', perf: 'ship', frontend: 'ship', 'model-api': 'ship', vercel: 'ship', cloudflare: 'ship', db: 'ship', supabase: 'ship',
  seo: 'seo', 'ai-traffic': 'seo', analytics: 'seo',
  payment: 'money', credits: 'money', creem: 'money', stripe: 'money', dodo: 'money',
  auth: 'auth', 'better-auth': 'auth', content: 'content', i18n: 'content', email: 'ops',
};
const LOG_MAX = 60;

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const FILE = () => path.join(DATA, 'focus.json');
const one = (v, n) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, n) : null;
};
const multi = (v, n) => {
  const s = String(v ?? '').replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return s ? s.slice(0, n) : null;
};
const safe = (s) => redact(String(s || '')).text;
const md = (d) => `${Number(String(d).slice(5, 7))}-${String(d).slice(8, 10)}`;
const entryDay = (id) => (/^\d{8}-/.test(id) ? `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}` : null);
const isTask = (id) => typeof id === 'string' && /^T-\d{4,}$/.test(id);
const isLesson = (id) => typeof id === 'string' && /^L-\d{4,}$/.test(id);

/** 这句话讲的是哪一块：先认客服运营，再按经验卡的技术词表，最后看几个常见的词 */
export function areaOf(text) {
  const s = String(text || '');
  if (/客服|回信|退款|用户反馈|外链|推广|社媒|X ?账号|运营|邮件营销/.test(s)) return 'ops';
  for (const t of tagsOf(s)) if (AREA_OF_TAG[t]) return AREA_OF_TAG[t];
  if (/上线|可用|实测|故障|上传|生成|部署|回滚|配置|宕机|报错/.test(s)) return 'ship';
  if (/git|worktree|分支|提交|\bPR\b|agent|codex|claude|仓库|工作区|复盘/i.test(s)) return 'work';
  if (/文案|标题|博客|文章|翻译/.test(s)) return 'content';
  return 'other';
}

// ---------- 存储 ----------

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return {
      goals: Array.isArray(j.goals) ? j.goals.filter((g) => g && /^G-\d+$/.test(g.id)) : [],
      rules: Array.isArray(j.rules) ? j.rules.filter((r) => r && /^R-\d+$/.test(r.id)) : [],
      dismissed: Array.isArray(j.dismissed) ? j.dismissed.filter((k) => typeof k === 'string') : [],
    };
  } catch {
    return { goals: [], rules: [], dismissed: [] };
  }
}

/** 读主线：要事和准则的原样数据 */
export function readFocus() {
  const d = load();
  for (const g of d.goals) Object.assign(g, { tasks: g.tasks || [], projects: g.projects || [], log: g.log || [] });
  for (const r of d.rules) Object.assign(r, { projects: r.projects || [], lessons: r.lessons || [], used_in: r.used_in || [], wrong_in: r.wrong_in || [], log: r.log || [] });
  return d;
}

/** 占锁、读、改、写回。fn 返回什么就返回什么；fn 抛错就什么都不写 */
function mutate(fn) {
  fs.mkdirSync(DATA, { recursive: true });
  return withFileLock(FILE(), '主线', () => {
    const d = readFocus();
    const out = fn(d);
    writeAtomic(FILE(), `${JSON.stringify(d, null, 1)}\n`);
    return out;
  });
}

const pushLog = (x, by, what, now) => {
  x.log = [...(x.log || []), { at: localIso(now), by, what }].slice(-LOG_MAX);
};
const nextId = (list, p) => `${p}-${String(list.reduce((m, x) => Math.max(m, Number(x.id.slice(2)) || 0), 0) + 1).padStart(4, '0')}`;
const findGoal = (d, id) => d.goals.find((g) => g.id === id) || (() => { throw bad(`没有这件要事：${id}`, 404); })();
const findRule = (d, id) => d.rules.find((r) => r.id === id) || (() => { throw bad(`没有这条准则：${id}`, 404); })();
const taskExists = (id) => isTask(id) && fs.existsSync(path.join(dirs.tasks, `${id}.md`));

function cleanProjects(list) {
  const names = new Set(projectNames());
  return [...new Set((Array.isArray(list) ? list : []).map((p) => String(p || '').trim()).filter((p) => names.has(p)))];
}

function cleanFrom(from) {
  if (!from || typeof from !== 'object') return { kind: 'me', key: null, ref: null };
  const kind = ['me', 'task', 'cluster', 'sticky', 'lesson', 'ai', 'goal', 'said'].includes(from.kind) ? from.kind : 'me';
  return { kind, key: one(from.key, 120), ref: one(from.ref, 80) };
}

/** 一张任务卡同一时间只挂在一件进行中的要事上 */
function claimTasks(d, ids, goalId) {
  const out = [];
  for (const id of [...new Set(ids || [])]) {
    if (!taskExists(id)) throw bad(`没有这张任务卡：${id}`);
    const other = d.goals.find((g) => g.id !== goalId && g.status === 'active' && g.tasks.includes(id));
    if (other) throw bad(`${id} 已经挂在 ${other.id}「${other.title}」上了，先从那边拿下来`);
    out.push(id);
  }
  return out;
}

// ---------- 要事 ----------

export function createGoal(fields, { by = '我', now = new Date() } = {}) {
  const title = one(fields.title, 80);
  if (!title) throw bad('要事要有个名字：要做成什么');
  return mutate((d) => {
    const g = {
      id: nextId(d.goals, 'G'),
      title,
      why: multi(fields.why, 600),
      done_when: multi(fields.done_when, 400),
      projects: cleanProjects(fields.projects),
      tasks: claimTasks(d, fields.tasks, null),
      due: /^\d{4}-\d{2}-\d{2}$/.test(fields.due || '') ? fields.due : null,
      status: 'active',
      from: cleanFrom(fields.from),
      created_at: localIso(now),
      updated_at: localIso(now),
      log: [],
    };
    pushLog(g, by, g.from.kind === 'me' ? '定下这件要事' : `从建议采纳（${g.from.key || g.from.kind}）`, now);
    d.goals.push(g);
    return g;
  });
}

export function updateGoal(id, fields, { by = '我', now = new Date() } = {}) {
  return mutate((d) => {
    const g = findGoal(d, id);
    const changed = [];
    if (fields.title !== undefined) {
      const t = one(fields.title, 80);
      if (!t) throw bad('名字不能清空');
      g.title = t;
      changed.push('名字');
    }
    if (fields.why !== undefined) { g.why = multi(fields.why, 600); changed.push('为什么重要'); }
    if (fields.done_when !== undefined) { g.done_when = multi(fields.done_when, 400); changed.push('闭环标准'); }
    if (fields.projects !== undefined) { g.projects = cleanProjects(fields.projects); changed.push('项目'); }
    if (fields.due !== undefined) {
      if (fields.due && !/^\d{4}-\d{2}-\d{2}$/.test(fields.due)) throw bad('日期写成 2026-12-31 这样');
      g.due = fields.due || null;
      changed.push('期限');
    }
    if (!changed.length) throw bad('没有要改的');
    g.updated_at = localIso(now);
    pushLog(g, by, `改了${changed.join('、')}`, now);
    return g;
  });
}

export function linkTasks(id, ids, { by = '我', now = new Date() } = {}) {
  return mutate((d) => {
    const g = findGoal(d, id);
    const add = claimTasks(d, ids, id).filter((t) => !g.tasks.includes(t));
    if (!add.length) return g;
    g.tasks = [...g.tasks, ...add];
    g.updated_at = localIso(now);
    pushLog(g, by, `挂上 ${add.join('、')}`, now);
    return g;
  });
}

export function unlinkTask(id, taskId, { by = '我', now = new Date() } = {}) {
  return mutate((d) => {
    const g = findGoal(d, id);
    if (!g.tasks.includes(taskId)) return g;
    g.tasks = g.tasks.filter((t) => t !== taskId);
    g.updated_at = localIso(now);
    pushLog(g, by, `拿下 ${taskId}`, now);
    return g;
  });
}

/**
 * 闭环：必须写证据（没有证据不算闭环）。写了沉淀，就同时生成一条准则，挂回这件要事。
 */
export function closeGoal(id, { evidence, takeaway, why, area, projects } = {}, { by = '我', now = new Date() } = {}) {
  const ev = multi(evidence, 1500);
  if (!ev) throw bad('闭环要写证据：对照闭环标准核对的结果、数据、PR 或线上实测');
  const lesson = one(takeaway, 300);
  return mutate((d) => {
    const g = findGoal(d, id);
    if (g.status !== 'active') throw bad('这件要事不在进行中');
    Object.assign(g, { status: 'closed', closed_at: localIso(now), evidence: ev, updated_at: localIso(now) });
    pushLog(g, by, '闭环了', now);
    if (lesson) {
      const r = newRule(d, {
        text: lesson,
        why: why ?? `${g.title}：${g.why || ''}`.replace(/：$/, ''),
        area: area || areaOf(`${lesson} ${g.title}`),
        projects: projects ?? g.projects,
        from: { kind: 'goal', key: `goal:${g.id}`, ref: g.id },
      }, { by, now });
      g.rule = r.id;
      pushLog(g, by, `沉淀成准则 ${r.id}`, now);
    }
    return g;
  });
}

/** 闭环之后再补沉淀：给一件已闭环、还没沉淀的要事写一条准则 */
export function settleGoal(id, { takeaway, why, area, projects } = {}, { by = '我', now = new Date() } = {}) {
  const lesson = one(takeaway, 300);
  if (!lesson) throw bad('写一句以后同类的事要怎么做');
  return mutate((d) => {
    const g = findGoal(d, id);
    if (g.status !== 'closed') throw bad('先闭环再沉淀');
    if (g.rule) throw bad(`已经沉淀成 ${g.rule} 了`);
    const r = newRule(d, {
      text: lesson, why: why ?? `${g.title}：${g.why || ''}`.replace(/：$/, ''), area: area || areaOf(`${lesson} ${g.title}`),
      projects: projects ?? g.projects, from: { kind: 'goal', key: `goal:${g.id}`, ref: g.id },
    }, { by, now });
    g.rule = r.id;
    g.updated_at = localIso(now);
    pushLog(g, by, `沉淀成准则 ${r.id}`, now);
    return g;
  });
}

export function setGoalStatus(id, status, { by = '我', now = new Date() } = {}) {
  if (!['active', 'dropped'].includes(status)) throw bad('只能放回进行中（active）或不做了（dropped）');
  return mutate((d) => {
    const g = findGoal(d, id);
    if (status === 'active') {
      // 重新打开时，挂着的卡可能已经被别的要事挂走了
      claimTasks(d, g.tasks, g.id);
      pushLog(g, by, g.status === 'closed' ? '重新打开' : '放回进行中', now);
      g.status = 'active';
      delete g.closed_at;
    } else {
      g.status = 'dropped';
      pushLog(g, by, '不做了', now);
    }
    g.updated_at = localIso(now);
    return g;
  });
}

// ---------- 准则 ----------

function newRule(d, fields, { by, now }) {
  const text = one(fields.text, 300);
  if (!text) throw bad('准则要写清以后要怎么做');
  const lessons = [...new Set((fields.lessons || []).filter(isLesson))];
  const r = {
    id: nextId(d.rules, 'R'),
    text,
    why: multi(fields.why, 500),
    area: AREAS[fields.area] ? fields.area : areaOf(`${text} ${fields.why || ''}`),
    projects: cleanProjects(fields.projects),
    status: 'active',
    from: cleanFrom(fields.from),
    lessons,
    used_in: [],
    wrong_in: [],
    created_at: localIso(now),
    updated_at: localIso(now),
    log: [],
  };
  pushLog(r, by, r.from.kind === 'me' ? '写下这条准则' : `从${{ goal: '要事', lesson: '经验', sticky: '便利贴', ai: 'Agent 建议', said: '记录里的准则候选' }[r.from.kind] || '建议'}采纳（${r.from.ref || r.from.key || ''}）`, now);
  d.rules.push(r);
  return r;
}

export function createRule(fields, { by = '我', now = new Date() } = {}) {
  const r = mutate((d) => newRule(d, fields, { by, now }));
  // 升成准则的经验就是你确认过的：还是候选的顺手确认
  for (const id of r.lessons) {
    try {
      if (['candidate', 'doubted'].includes(readLesson(id).status)) reviewLesson(id, { action: 'confirm', by, now });
    } catch {}
  }
  return r;
}

export function updateRule(id, fields, { by = '我', now = new Date() } = {}) {
  return mutate((d) => {
    const r = findRule(d, id);
    const changed = [];
    if (fields.text !== undefined) {
      const t = one(fields.text, 300);
      if (!t) throw bad('准则不能清空');
      r.text = t;
      changed.push('内容');
    }
    if (fields.why !== undefined) { r.why = multi(fields.why, 500); changed.push('原因'); }
    if (fields.area !== undefined) {
      if (!AREAS[fields.area]) throw bad(`分类只能是 ${Object.keys(AREAS).join(' / ')}`);
      r.area = fields.area;
      changed.push('分类');
    }
    if (fields.projects !== undefined) { r.projects = cleanProjects(fields.projects); changed.push('适用项目'); }
    if (fields.status !== undefined) {
      if (!['active', 'retired'].includes(fields.status)) throw bad('只能是 active 或 retired');
      r.status = fields.status;
      if (fields.status === 'active') r.wrong_in = []; // 你复核过了
      changed.push(fields.status === 'active' ? '恢复' : '停用');
    }
    if (fields.ok) { r.wrong_in = []; changed.push('复核过，还是对的'); }
    if (!changed.length) throw bad('没有要改的');
    r.updated_at = localIso(now);
    pushLog(r, by, changed.join('、'), now);
    return r;
  });
}

/** 建议里点了“不是”：以后不再提 */
export function dismissSuggestion(key) {
  const k = one(key, 160);
  if (!k || !/^(task|cluster|sticky|lesson|ai|said):/.test(k)) throw bad('不认得这条建议');
  return mutate((d) => {
    if (!d.dismissed.includes(k)) d.dismissed = [...d.dismissed, k].slice(-2000);
    return { ok: true, key: k };
  });
}

export function undismissSuggestion(key) {
  return mutate((d) => {
    d.dismissed = d.dismissed.filter((k) => k !== key);
    return { ok: true, key };
  });
}

// ---------- 记录里的“R-0003 用上了 / 不对” ----------

export function ruleFeedback(text) {
  const out = [];
  const re = /(R-\d{4,})\s*(用上了|有用|管用|不对|不适用|过时了?)\s*[：:，,]?\s*([^\n]*?)(?=[，,；;。]?\s*[RL]-\d{4,}|\n|$)/g;
  const quoted = inQuotes(text);
  for (const m of String(text || '').matchAll(re)) {
    if (quoted(m.index)) continue;
    const [, ref, word, rest] = m;
    const used = ['用上了', '有用', '管用'].includes(word);
    out.push({ ref, used, reason: used ? null : one(safe(rest), 300) || word });
  }
  return out;
}

/** 整理一条记录时调：记到对应的准则上。同一条记录不重复算 */
export function applyRuleFeedback(entry, { now = new Date(), text } = {}) {
  const fb = ruleFeedback(text ?? entry.text);
  const out = { used: [], wrong: [] };
  if (!fb.length || !fs.existsSync(FILE())) return out;
  const date = entry.captured_at && !Number.isNaN(Date.parse(entry.captured_at)) ? entry.captured_at : localIso(now);
  const who = entry.source || 'web';
  mutate((d) => {
    for (const f of fb) {
      const r = d.rules.find((x) => x.id === f.ref);
      if (!r) continue;
      if (f.used) {
        if (r.used_in.includes(entry.id)) continue;
        r.used_in = [...r.used_in, entry.id];
        r.last_used_at = date;
        pushLog(r, who, `记录 ${entry.id} 说用上了`, now);
        out.used.push(r.id);
      } else {
        if (r.wrong_in.some((w) => w.entry === entry.id)) continue;
        r.wrong_in = [...r.wrong_in, { entry: entry.id, reason: f.reason, at: localIso(now) }];
        pushLog(r, who, `记录 ${entry.id} 说不对：${f.reason}`, now);
        out.wrong.push(r.id);
      }
    }
  });
  return out;
}

// ---------- 现算：一件要事现在到了哪一步 ----------

function taskLite(t, now) {
  const state = taskState(t, now);
  const r = t.status === 'done' || t.status === 'dropped' ? { ready: false, missing: [] } : readiness(t, { now });
  return {
    id: t.id, title: t.title, project: t.project || null, kind: t.kind || null, executor: t.executor || null,
    due: t.due || null, state, done: t.status === 'done', dropped: t.status === 'dropped',
    done_at: t.done_at || null, done_by: t.done_by || null, evidence: t.evidence || null,
    claimed_by: state === 'claimed' ? t.claimed_by : null, blocked_reason: t.blocked_reason || null,
    wait_for: t.wait_for || null, wait_until: t.wait_until || null, maybe_done: t.maybe_done || null,
    ready: r.ready, missing: r.missing, mine: t.executor === 'human' || t.kind === 'decide',
    updated_at: t.updated_at || t.created_at || null, entry_id: (t.sources || []).at(-1) || null,
  };
}

/** 下一件该做的：过期的、等你确认的、卡住的、有期限的、要你亲自做的，再按编号 */
function pickNext(open, today) {
  const rank = (t) => (t.due && t.due < today ? 0 : t.maybe_done ? 1 : t.state === 'blocked' ? 2 : t.due ? 3 : t.mine ? 4 : t.state === 'claimed' ? 5 : t.ready ? 6 : 7);
  return [...open].sort((a, b) => rank(a) - rank(b) || String(a.due || '9').localeCompare(String(b.due || '9')) || a.id.localeCompare(b.id))[0] || null;
}

const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`)) / 86400000);

export function goalView(g, index, { now = new Date() } = {}) {
  const today = localDate(now);
  const all = g.tasks.map((id) => index.tasks.get(id)).filter(Boolean).map((t) => taskLite(t, now));
  const live = all.filter((t) => !t.dropped);
  const done = live.filter((t) => t.done);
  const open = live.filter((t) => !t.done);
  const overdue = open.filter((t) => t.due && t.due < today);
  const blocked = open.filter((t) => t.state === 'blocked');
  const mine = open.filter((t) => t.mine);
  const running = open.filter((t) => t.state === 'claimed');
  const maybe = open.filter((t) => t.maybe_done);
  const ready = open.filter((t) => t.ready);
  let stage;
  if (g.status === 'closed') stage = g.rule ? 'settled' : 'closed';
  else if (g.status === 'dropped') stage = 'dropped';
  else if (!g.done_when || !live.length) stage = 'plan';
  else if (!open.length) stage = 'verify';
  else stage = 'doing';

  // 定 → 做 → 验 → 沉：每一步 done / cur / todo
  const closed = g.status === 'closed';
  const steps = [
    { key: 'define', label: '定', state: g.done_when ? 'done' : 'cur', note: g.done_when ? '写清了怎么算闭环' : '写清怎么算闭环' },
    { key: 'do', label: '做', state: closed || (live.length && !open.length) ? 'done' : g.done_when ? 'cur' : 'todo', note: live.length ? `${done.length}/${live.length} 件做完` : '还没挂待办' },
    { key: 'verify', label: '验', state: closed ? 'done' : stage === 'verify' ? 'cur' : 'todo', note: closed ? '有证据' : '对照标准核对、写证据' },
    { key: 'settle', label: '沉', state: g.rule ? 'done' : closed ? 'cur' : 'todo', note: g.rule ? `沉淀成 ${g.rule}` : '沉淀成准则' },
  ];

  const next = pickNext(open, today);
  let hint;
  if (stage === 'plan') hint = !g.done_when ? '先写清怎么算闭环' : '挂上要做的待办';
  else if (stage === 'verify') hint = '待办都做完了：对照闭环标准核一遍，写下证据';
  else if (stage === 'closed') hint = '可以沉淀成一条准则';
  else if (stage === 'settled') hint = `沉淀成了 ${g.rule}`;
  else if (stage === 'dropped') hint = '不做了';
  else if (overdue.length) hint = `${overdue.length} 件过期了`;
  else if (maybe.length) hint = `${maybe.length} 件可能做完了，等你确认`;
  else if (blocked.length) hint = `${blocked.length} 件卡住了`;
  else if (mine.length) hint = `${mine.length} 件要你亲自做`;
  else if (running.length) hint = `${running[0].claimed_by || 'agent'} 在做`;
  else if (ready.length) hint = `${ready.length} 件 agent 能直接接`;
  else hint = `还有 ${open.length} 件`;

  const stamps = [g.updated_at, ...all.map((t) => t.updated_at), ...all.map((t) => t.done_at)].filter(Boolean).map((s) => String(s).slice(0, 10)).sort();
  const last = stamps.at(-1) || String(g.created_at || '').slice(0, 10);
  const quiet = last ? Math.max(0, daysBetween(last, today)) : null;
  // 排序：等你验证 > 有过期 > 卡住/等确认 > 没定清楚 > 要你做的 > 其余；同级按期限、最近动静
  const attention = stage === 'verify' ? 0 : overdue.length ? 1 : blocked.length || maybe.length ? 2 : stage === 'plan' ? 3 : mine.length ? 4 : 5;
  const needsYou = stage === 'verify' || overdue.length > 0 || maybe.length > 0 || blocked.length > 0 || (stage === 'plan' && !g.done_when);
  return {
    id: g.id, title: g.title, why: g.why || null, done_when: g.done_when || null, projects: g.projects, due: g.due || null,
    status: g.status, stage, stage_label: STAGE_CN[stage], steps, hint,
    progress: { done: done.length, total: live.length },
    counts: { overdue: overdue.length, blocked: blocked.length, mine: mine.length, running: running.length, maybe: maybe.length, ready: ready.length, open: open.length },
    next, tasks: all, last, quiet, attention, needs_you: needsYou,
    overdue_goal: Boolean(g.due && g.due < today && g.status === 'active'),
    created_at: g.created_at, closed_at: g.closed_at || null, evidence: g.evidence || null, rule: g.rule || null, from: g.from || null,
  };
}

// ---------- 建议（代码挑，不花额度） ----------

const IMPORTANT = /重要|必须|紧急|可用性|故障|坏了|挂了|不可用|收入|付费|转化|退款|被封|封号|丢单|掉量/;
const RULEY = /必须|必测|一定要|一定得|不要|别再|每次|之后要|后必|先.{1,12}再/;

function readStickies() {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(dirs.state, 'stickies.json'), 'utf8'));
    return Array.isArray(list) ? list.filter((n) => n && typeof n.id === 'string') : [];
  } catch {
    return [];
  }
}

const cleanTitle = (s) => one(String(s || '').replace(/^\s*(做了什么|结果和证据|下一步|记录)\s*[：:]\s*/, '').replace(/^[（(][^）)]{1,20}[）)]\s*/, ''), 60);

/** 便利贴上写着规矩的那句话拆成“准则 + 原因”：带“必须、每次、别再”的最后一句是准则，其余是原因 */
export function splitRuleText(text) {
  const raw = String(text || '').replace(/^\s*重要\s*[·・:：]\s*/, '').trim();
  const parts = raw.split(/(?<=[。；;！!])\s*/).map((s) => s.trim()).filter(Boolean);
  let i = -1;
  for (let k = parts.length - 1; k >= 0; k--) if (RULEY.test(parts[k])) { i = k; break; }
  if (i < 0 || parts.length < 2) return { text: one(raw, 300), why: null };
  return { text: one(parts[i].replace(/[。；;！!]+$/, ''), 300), why: one(parts.filter((_, k) => k !== i).join(' ').replace(/[。；;]+$/, ''), 500) };
}

/**
 * 记录里 agent 替你提的：一行“准则候选：……”或“要事候选：……”，后面可以用“｜”接“因为：”“闭环：”“项目：”。
 * 多半是你在对话里说过的规矩、agent 觉得该进主线的事。只进建议区，你点采纳才算数。引号里的是在举例，不算
 */
const PROPOSE_RE = /^[ \t]*(?:[-*·•]\s*)?(准则候选|要事候选)\s*[：:]\s*(.+)$/gm;
const PROPOSE_KEYS = [
  [/^(因为|为什么|原因|why)$/i, 'why'],
  [/^(闭环|闭环标准|怎么算闭环|完成标准)$/, 'done_when'],
  [/^(项目|只管|站|适用)$/, 'projects'],
];
export function proposals(index, { now = new Date(), days = 60 } = {}) {
  const since = addDays(localDate(now), -days);
  const names = projectNames();
  const out = { goals: [], rules: [] };
  for (const e of index?.all?.() || []) {
    if (String(e.captured_at || '').slice(0, 10) < since) break;
    const text = String(e.text || '');
    if (!text.includes('候选')) continue;
    const quoted = inQuotes(text);
    let n = 0;
    for (const m of text.matchAll(PROPOSE_RE)) {
      if (quoted(m.index + m[0].indexOf(m[1]))) continue;
      const [head, ...rest] = m[2].split(/\s*[｜|]\s*/);
      const x = { why: null, done_when: null, projects: [] };
      for (const part of rest) {
        const kv = part.match(/^([^：:]{1,8})\s*[：:]\s*(.+)$/);
        const k = kv && PROPOSE_KEYS.find(([re]) => re.test(kv[1].trim()))?.[1];
        if (!k) continue;
        if (k === 'projects') x.projects = kv[2].split(/[、,，/\s]+/).map((p) => p.trim()).filter((p) => names.includes(p));
        else x[k] = one(safe(kv[2]), k === 'why' ? 500 : 400);
      }
      const main = one(safe(head).replace(/[。；;]+$/, ''), m[1] === '准则候选' ? 300 : 80);
      if (!main || main.length < 4) continue;
      const projects = x.projects.length ? x.projects : m[1] === '要事候选' && e.project ? [e.project] : x.projects;
      const who = e.source === 'web' || !e.source ? '你' : e.source;
      const reasons = [`${who} 在 ${md(String(e.captured_at).slice(0, 10))} 的记录里提的`];
      const key = `said:${e.id}:${n++}`;
      if (m[1] === '准则候选') out.rules.push({ key, kind: 'said', text: main, why: x.why, area: areaOf(`${main} ${x.why || ''}`), projects: x.projects, lessons: [], reasons, entry_id: e.id });
      else out.goals.push({ key, kind: 'said', title: main, why: x.why, done_when: x.done_when, projects, tasks: [], task_titles: [], reasons, entry_id: e.id });
    }
  }
  return out;
}

function taken(d) {
  const keys = new Set(d.dismissed);
  for (const x of [...d.goals, ...d.rules]) if (x.from?.key) keys.add(x.from.key);
  return keys;
}

export function goalSuggestions(d, index, { now = new Date(), limit = 6, ai = null } = {}) {
  const today = localDate(now);
  const skip = taken(d);
  const linked = new Set(d.goals.filter((g) => g.status === 'active').flatMap((g) => g.tasks));
  const open = index.allTasks().filter((t) => t.status !== 'done' && t.status !== 'dropped' && !linked.has(t.id));
  const pinned = new Set(readStickies().filter((s) => s.task).map((s) => s.task));
  const out = [];

  // Agent 理出来的放最前（引用的待办核对过；已经挂走、做完的去掉）
  const openIds = new Set(open.map((t) => t.id));
  for (const s of ai?.goals || []) {
    if (skip.has(s.key)) continue;
    const tasks = s.tasks.filter((id) => openIds.has(id));
    if (!tasks.length) continue;
    out.push({ ...s, kind: 'ai', tasks, task_titles: tasks.slice(0, 5).map((id) => index.tasks.get(id)?.title || id), score: 100 - out.length });
  }

  // agent 在记录里写的“要事候选：”
  for (const p of proposals(index, { now }).goals) if (!skip.has(p.key)) out.push({ ...p, score: 60 - out.length });

  // 一条记录拆出好几件：多半是同一件大事的几步
  const groups = new Map();
  for (const t of open) {
    const s = t.sources?.[0];
    if (!s) continue;
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s).push(t);
  }
  const inCluster = new Set();
  for (const [eid, list] of groups) {
    if (list.length < 3) continue;
    const key = `cluster:${eid}`;
    if (skip.has(key)) continue;
    const e = index.byId.get(eid);
    const over = list.filter((t) => t.due && t.due < today).length;
    const mine = list.filter((t) => t.executor === 'human' || t.kind === 'decide').length;
    const projects = [...new Set(list.map((t) => t.project).filter(Boolean))];
    const reasons = [`一条记录拆出 ${list.length} 件`, over && `${over} 件过期`, mine && `${mine} 件要你做`].filter(Boolean);
    const title = cleanTitle(e?.title || firstLine(e?.text || '', 60)) || list[0].title;
    out.push({
      key, kind: 'cluster', title: `${projects.length === 1 && !title.includes(projects[0]) ? `${projects[0]}：` : ''}${title}`,
      projects, tasks: list.map((t) => t.id), task_titles: list.slice(0, 5).map((t) => t.title), reasons, entry_id: eid,
      score: 3 + list.length * 0.5 + over * 2 + (IMPORTANT.test(list.map((t) => t.title).join(' ')) ? 1.5 : 0),
    });
    for (const t of list) inCluster.add(t.id);
  }

  // 单件但信号很强的：过期、贴在便利贴上、被反复提起、讲到要紧的事、等你拍板
  for (const t of open) {
    if (inCluster.has(t.id)) continue;
    const key = `task:${t.id}`;
    if (skip.has(key)) continue;
    let score = 0;
    const reasons = [];
    if (t.due && t.due < today) { score += 3; reasons.push(`过期 ${md(t.due)}`); }
    if (pinned.has(t.id)) { score += 3; reasons.push('贴在便利贴上'); }
    if ((t.sources || []).length >= 3) { score += Math.min(t.sources.length - 1, 4); reasons.push(`被提了 ${t.sources.length} 次`); }
    if (IMPORTANT.test(`${t.title} ${t.context || ''}`)) { score += 1.5; reasons.push('讲到要紧的事'); }
    if (t.kind === 'decide') { score += 1; reasons.push('等你拍板'); }
    if (taskState(t, now) === 'blocked') { score += 1; reasons.push('卡住了'); }
    if (score < 3) continue;
    out.push({ key, kind: 'task', title: t.title, projects: t.project ? [t.project] : [], tasks: [t.id], task_titles: [t.title], reasons, done_when: t.done_when || null, score });
  }

  // 便利贴上写的“重要”，不像规矩的当要事
  for (const s of readStickies()) {
    if (s.task || !IMPORTANT.test(s.text || '') || RULEY.test(s.text || '')) continue;
    const key = `sticky:${s.id}`;
    if (skip.has(key)) continue;
    out.push({ key, kind: 'sticky', title: one(String(s.text).replace(/^\s*重要\s*[·・:：]\s*/, ''), 80), projects: [], tasks: [], task_titles: [], reasons: ['便利贴上标了重要'], score: 6 });
  }

  out.sort((a, b) => b.score - a.score);
  // 同一个项目最多两条，别让一个站占满
  const per = new Map();
  const picked = [];
  for (const s of out) {
    const p = s.kind === 'ai' ? null : s.projects[0] || '';
    if (p !== null && (per.get(p) || 0) >= 2) continue;
    if (p !== null) per.set(p, (per.get(p) || 0) + 1);
    picked.push(s);
    if (picked.length >= limit) break;
  }
  return picked;
}

export function ruleSuggestions(d, { lessons = listLessons(), limit = 5, ai = null, index = null, now = new Date() } = {}) {
  const skip = taken(d);
  const cited = new Set(d.rules.flatMap((r) => r.lessons));
  const out = [];
  const lessonIds = new Set(lessons.map((l) => l.id));
  for (const s of ai?.rules || []) {
    if (skip.has(s.key)) continue;
    const ids = s.lessons.filter((id) => lessonIds.has(id) && !cited.has(id));
    if (!ids.length) continue;
    out.push({ ...s, kind: 'ai', lessons: ids, score: 100 - out.length });
  }
  // agent 在记录里写的“准则候选：”（多半是你在对话里说过的规矩）
  for (const p of proposals(index, { now }).rules) if (!skip.has(p.key)) out.push({ ...p, score: 60 - out.length });
  for (const s of readStickies()) {
    if (s.task || !RULEY.test(s.text || '')) continue;
    const key = `sticky:${s.id}`;
    if (skip.has(key)) continue;
    const { text, why } = splitRuleText(s.text);
    out.push({ key, kind: 'sticky', text, why, area: areaOf(s.text), projects: [], lessons: [], reasons: ['便利贴上写的规矩'], score: 50 });
  }
  const names = projectNames();
  for (const l of lessons) {
    if (cited.has(l.id) || skip.has(`lesson:${l.id}`)) continue;
    const used = l.used_in.length;
    if (l.status !== 'confirmed' && used < 3 && l.projects.length < 2) continue;
    if (['stale', 'rejected', 'doubted'].includes(l.status)) continue;
    const when = String(l.when || '').replace(/^在\s*/, '');
    const text = when ? `在${when}，${l.do}` : l.do;
    // 讲到具体站名的只管那个站，其余默认所有项目。只讲一个站的（账号、scope、项目名这类）更像站点档案，不像跨站的规矩，往后排
    const named = l.projects.filter((p) => `${l.title} ${l.when} ${l.do}`.toLowerCase().includes(p.toLowerCase()));
    const score = (l.status === 'confirmed' ? 3 : 0) + Math.min(used, 20) * 0.3 + Math.min(l.sources.length - 1, 4) + (l.projects.length >= 2 ? 3 : 0) + (l.by === 'web' ? 2 : 0)
      - (named.length ? 6 : 0);
    const reasons = [
      l.status === 'confirmed' ? '你确认过的经验' : '还没确认的经验',
      used && `agent 用上 ${used} 次`,
      l.projects.length >= 2 && `${l.projects.length} 个站碰到过`,
      l.sources.length >= 2 && `碰到过 ${l.sources.length} 次`,
    ].filter(Boolean);
    out.push({
      key: `lesson:${l.id}`, kind: 'lesson', text: one(text, 300), why: l.why || null, area: areaOf(`${l.title} ${text}`),
      projects: named.filter((p) => names.includes(p)), lessons: [l.id], lesson_kind: LESSON_KIND_CN[l.kind] || '坑', reasons, score,
    });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

// ---------- 成长：最近 12 周 ----------

export function growth(d, index, { now = new Date(), weeks = 12, lessons = listLessons() } = {}) {
  const thisWeek = mondayOf(localDate(now));
  const starts = Array.from({ length: weeks }, (_, i) => addDays(thisWeek, -7 * (weeks - 1 - i)));
  const rows = starts.map((week) => ({ week, closed: 0, rules: 0, used: 0, done: 0 }));
  const slot = (day) => {
    if (!day || day < starts[0]) return null;
    const i = Math.floor(daysBetween(starts[0], day) / 7);
    return rows[i] || null;
  };
  for (const g of d.goals) if (g.status === 'closed' && g.closed_at) { const s = slot(String(g.closed_at).slice(0, 10)); if (s) s.closed++; }
  for (const r of d.rules) if (r.status === 'active') { const s = slot(String(r.created_at).slice(0, 10)); if (s) s.rules++; }
  for (const r of d.rules) for (const e of r.used_in) { const s = slot(entryDay(e)); if (s) s.used++; }
  for (const l of lessons) for (const e of l.used_in) { const s = slot(entryDay(e)); if (s) s.used++; }
  for (const t of index.allTasks()) if (t.status === 'done' && t.done_at) { const s = slot(String(t.done_at).slice(0, 10)); if (s) s.done++; }
  const sum = (k, n = weeks) => rows.slice(-n).reduce((a, r) => a + r[k], 0);
  return {
    weeks: rows,
    totals: {
      closed: d.goals.filter((g) => g.status === 'closed').length,
      rules: d.rules.filter((r) => r.status === 'active').length,
      used4: sum('used', 4),
      done4: sum('done', 4),
      closed4: sum('closed', 4),
      rules4: sum('rules', 4),
      used_prev4: rows.slice(-8, -4).reduce((a, r) => a + r.used, 0),
      done_prev4: rows.slice(-8, -4).reduce((a, r) => a + r.done, 0),
    },
  };
}

// ---------- 页面用的一整份 ----------

export function ruleView(r, d) {
  const from = r.from || {};
  return {
    id: r.id, text: r.text, why: r.why || null, area: r.area, area_label: AREAS[r.area] || '其他', projects: r.projects, status: r.status,
    from: { ...from, goal_title: from.kind === 'goal' ? d.goals.find((g) => g.id === from.ref)?.title || null : null },
    lessons: r.lessons, used: r.used_in.length, last_used_at: r.last_used_at || null, wrong: r.wrong_in.slice(-3), created_at: r.created_at,
  };
}

export function focusView(index, { now = new Date(), ai = null } = {}) {
  const d = readFocus();
  const lessons = listLessons();
  const goals = d.goals.map((g) => goalView(g, index, { now }));
  const active = goals.filter((g) => g.status === 'active').sort((a, b) => a.attention - b.attention || String(a.due || '9').localeCompare(String(b.due || '9')) || String(b.last).localeCompare(String(a.last)));
  const closed = goals.filter((g) => g.status === 'closed').sort((a, b) => String(b.closed_at).localeCompare(String(a.closed_at)));
  const dropped = goals.filter((g) => g.status === 'dropped');
  const rules = d.rules.map((r) => ruleView(r, d));
  return {
    today: localDate(now),
    goals: active, closed, dropped,
    rules: rules.filter((r) => r.status === 'active'),
    retired: rules.filter((r) => r.status === 'retired'),
    areas: AREAS,
    suggest: {
      goals: goalSuggestions(d, index, { now, ai }),
      rules: ruleSuggestions(d, { lessons, ai, index, now }),
      dismissed: d.dismissed.length,
    },
    growth: growth(d, index, { now, lessons }),
    counts: focusCounts(index, { now, d, views: goals }),
    projects: projectNames(),
  };
}

/** 侧栏的数：要你动手的要事（等你验证、过期、卡住、没定清楚）加被说不对的准则 */
export function focusCounts(index, { now = new Date(), d = readFocus(), views = null } = {}) {
  const gs = views || d.goals.filter((g) => g.status === 'active').map((g) => goalView(g, index, { now }));
  const act = gs.filter((g) => g.status === 'active');
  return {
    active: act.length,
    verify: act.filter((g) => g.stage === 'verify').length,
    attention: act.filter((g) => g.needs_you).length + d.rules.filter((r) => r.status === 'active' && r.wrong_in.length).length,
    rules: d.rules.filter((r) => r.status === 'active').length,
  };
}

// ---------- 一件要事的详情 ----------

const squash = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
function overlap(a, b) {
  const x = squash(a);
  const y = squash(b);
  if (x.length < 2 || !y) return 0;
  let hit = 0;
  for (let i = 0; i < x.length - 1; i++) if (y.includes(x.slice(i, i + 2))) hit++;
  return hit / (x.length - 1);
}

/** 可能也属于这件要事的待办：同项目、字面对得上、和已挂的来自同一条记录 */
export function relatedTasks(g, index, { limit = 8, q = '' } = {}) {
  const d = readFocus();
  const linked = new Set(d.goals.filter((x) => x.status === 'active').flatMap((x) => x.tasks));
  const mine = new Set(g.tasks);
  const srcs = new Set(g.tasks.flatMap((id) => index.tasks.get(id)?.sources || []));
  const text = [g.title, g.why, g.done_when].filter(Boolean).join(' ');
  const query = String(q || '').trim();
  const out = [];
  for (const t of index.allTasks()) {
    if (t.status === 'done' || t.status === 'dropped' || mine.has(t.id) || linked.has(t.id)) continue;
    let score;
    if (query) {
      const hay = `${t.id} ${t.title} ${t.project || ''} ${t.context || ''}`.toLowerCase();
      if (!query.toLowerCase().split(/\s+/).every((w) => hay.includes(w))) continue;
      score = 1 + overlap(query, t.title);
    } else {
      const sameProject = g.projects.length && g.projects.includes(t.project);
      const sameSource = (t.sources || []).some((s) => srcs.has(s));
      const sim = overlap(t.title, text);
      score = (sameSource ? 3 : 0) + (sameProject ? 1 : 0) + sim * 3;
      if (!sameSource && sim < 0.34) continue;
      if (!sameSource && !sameProject && g.projects.length && t.project) continue;
    }
    out.push({ id: t.id, title: t.title, project: t.project || null, due: t.due || null, kind: t.kind || null, executor: t.executor || null, state: taskState(t), score });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

export function goalDetail(index, id, { now = new Date() } = {}) {
  const d = readFocus();
  const g = d.goals.find((x) => x.id === id);
  if (!g) throw bad(`没有这件要事：${id}`, 404);
  const v = goalView(g, index, { now });
  // 经过：要事自己的变动 + 挂着的任务卡的变动，按时间倒排
  const events = (g.log || []).map((l) => ({ at: l.at, by: l.by, what: l.what, goal: true }));
  for (const tid of g.tasks) {
    const t = index.tasks.get(tid);
    for (const l of t?.log || []) if (l.by !== '迁移整理') events.push({ at: l.at, by: l.by, what: l.what, task: tid, task_title: t.title });
  }
  // 同一分钟里的几件，后发生的排前面
  events.reverse().sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const rule = g.rule ? d.rules.find((r) => r.id === g.rule) : null;
  return {
    ...v,
    events: events.slice(0, 60),
    related: g.status === 'active' ? relatedTasks(g, index) : [],
    rule: rule ? ruleView(rule, d) : null,
    log: g.log,
    areas: AREAS,
    projects_all: projectNames(),
    // 闭环表单预填：做完的待办各自写的证据
    evidence_hint: v.tasks.filter((t) => t.done && t.evidence && !/^在(?:页面上|手账里)勾掉的$/.test(t.evidence)).map((t) => `${t.id} ${t.title}：${String(t.evidence).replace(/\s+/g, ' ').slice(0, 200)}`).join('\n'),
  };
}

// ---------- 给 agent：挑几条准则、这张卡属于哪件要事 ----------

/**
 * 给一件事挑准则：管所有项目的、和管这个项目的。项目专属的、讲同一块的、字面对得上的、被用上过的排前面。
 * 准则是你确认过的，数量本来就少；条数、字数仍由代码封顶
 */
export function pickRules({ project = null, text = '', limit = 10, chars = 1800, all = false } = {}) {
  const d = readFocus();
  const topics = new Set([areaOf(text)]);
  const scored = [];
  for (const r of d.rules) {
    if (r.status !== 'active') continue;
    if (!all && r.projects.length && !(project && r.projects.includes(project))) continue;
    const score = (project && r.projects.includes(project) ? 3 : 0) + (text && topics.has(r.area) ? 1.5 : 0)
      + (text ? 2 * overlap(r.text, text) : 0) + 0.2 * Math.min(r.used_in.length, 5) - (r.wrong_in.length ? 1 : 0);
    scored.push({ r, score });
  }
  scored.sort((a, b) => b.score - a.score || a.r.id.localeCompare(b.r.id));
  const out = [];
  let used = 0;
  for (const { r } of scored) {
    if (out.length >= limit) break;
    const len = ruleLine(r).length;
    if (out.length && used + len > chars) continue;
    out.push(r);
    used += len;
  }
  return out;
}

export function ruleLine(r) {
  const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const why = r.why ? `（因为：${cut(safe(r.why).replace(/\s+/g, ' '), 120)}）` : '';
  const scope = r.projects.length ? `［只管 ${r.projects.join('、')}］` : '';
  const flag = r.wrong_in?.length ? '［有人说不对，用户还没复核］' : '';
  return `- ${r.id}［${AREAS[r.area] || '其他'}］${scope}${flag}${cut(safe(r.text), 200)}${why}`;
}

export function rulesSection(list, { heading = '## 你的准则（用户确认过的做事规矩）' } = {}) {
  if (!list.length) return '';
  return `${heading}
用户亲自确认过的，照着做；和这次的事对不上、或者做不到，先停下来问用户，不要自己绕开。
${list.map(ruleLine).join('\n')}
用上了哪条，汇报里写“${list[0].id} 用上了”；发现哪条不对，写“${list[0].id} 不对：原因”。`;
}

/** 这张任务卡挂在哪件进行中的要事上 */
export function goalOfTask(taskId) {
  return readFocus().goals.find((g) => g.status === 'active' && g.tasks.includes(taskId)) || null;
}

export function goalSection(g, index, { now = new Date() } = {}) {
  if (!g) return '';
  const v = goalView(g, index, { now });
  return `## 这张卡属于主线上的一件要事
${g.id} ${safe(g.title)}（${v.stage_label}，${v.progress.done}/${v.progress.total} 件做完）
${g.why ? `- 为什么重要：${safe(g.why)}\n` : ''}${g.done_when ? `- 怎么算闭环：${safe(g.done_when)}\n` : ''}做这张卡时对照这件要事；做完了在汇报里写一句对闭环有什么帮助、离闭环还差什么。`;
}

/** jot focus：给人看、也给 agent 看的主线全貌。已脱敏 */
export function focusText(index, { now = new Date(), project = null } = {}) {
  const d = readFocus();
  const gs = d.goals.filter((g) => g.status === 'active' && (!project || !g.projects.length || g.projects.includes(project)))
    .map((g) => goalView(g, index, { now })).sort((a, b) => a.attention - b.attention);
  const lines = [`# 主线（${localDate(now)}${project ? `，${project}` : ''}）`];
  lines.push(`\n## 要事（${gs.length} 件在推进）`);
  if (!gs.length) lines.push('（还没有。用户在“主线”页上定）');
  for (const g of gs) {
    lines.push(`- ${g.id}［${g.stage_label} ${g.progress.done}/${g.progress.total}］${safe(g.title)}${g.projects.length ? ` · ${g.projects.join('、')}` : ''}${g.due ? ` · 期限 ${g.due}` : ''}`);
    if (g.why) lines.push(`  为什么：${safe(g.why).replace(/\s+/g, ' ')}`);
    if (g.done_when) lines.push(`  闭环标准：${safe(g.done_when).replace(/\s+/g, ' ')}`);
    if (g.next) lines.push(`  下一步：${g.next.id} ${safe(g.next.title)}${g.next.due ? `（${g.next.due < localDate(now) ? '过期 ' : ''}${g.next.due}）` : ''}${g.next.mine ? '［只有用户能做］' : g.next.ready ? '［agent 可接］' : ''}`);
    else lines.push(`  下一步：${g.hint}`);
  }
  const rules = pickRules({ project, all: !project, limit: 50, chars: 8000 });
  lines.push(`\n## 准则（${rules.length} 条）`);
  if (!rules.length) lines.push('（还没有）');
  lines.push(...rules.map(ruleLine));
  if (rules.length) lines.push('\n用上了哪条，汇报里写“R-0001 用上了”；发现哪条不对，写“R-0001 不对：原因”。');
  return lines.join('\n');
}

/** 对话带的那一节：进行中的要事和全部准则，压短 */
export function focusContext(index, { now = new Date() } = {}) {
  const d = readFocus();
  const gs = d.goals.filter((g) => g.status === 'active').map((g) => goalView(g, index, { now })).sort((a, b) => a.attention - b.attention);
  const rules = d.rules.filter((r) => r.status === 'active');
  if (!gs.length && !rules.length) return '';
  const cut = (s, n) => (String(s).length > n ? `${String(s).slice(0, n)}…` : String(s));
  return [
    `## 主线（用户亲自定的要事 ${gs.length} 件、确认过的准则 ${rules.length} 条；排优先级、问最要紧的事时以这里为准）`,
    ...gs.map((g) => `- 要事 ${g.id}［${g.stage_label} ${g.progress.done}/${g.progress.total}］${cut(safe(g.title), 60)}${g.why ? `；为什么：${cut(safe(g.why).replace(/\s+/g, ' '), 80)}` : ''}${g.done_when ? `；闭环标准：${cut(safe(g.done_when).replace(/\s+/g, ' '), 80)}` : ''}；下一步：${g.next ? `${g.next.id} ${cut(safe(g.next.title), 40)}` : g.hint}`),
    ...rules.slice(0, 20).map((r) => `- 准则 ${r.id}［${AREAS[r.area] || '其他'}］${cut(safe(r.text), 120)}${r.projects.length ? `（只管 ${r.projects.join('、')}）` : ''}`),
  ].join('\n');
}
