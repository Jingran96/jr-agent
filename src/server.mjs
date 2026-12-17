// 本地服务：只绑 127.0.0.1；校验 Host 和 Origin，防止任意网页跨站读写本机数据。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { activityRange, foldByProject } from './activity.mjs';
import { addBacklink, checkAll, checkBacklink, checking, knownMedia, listBacklinks, listChannels, listFree, listOffers, removeBacklink, removeFree, restoreBacklink, restoreFree, updateBacklink, updateFree } from './backlinks.mjs';
import { pendingDecisions } from './butler.mjs';
import { buildDays, commitLine, gridRange, monthTotals, shortProject } from './calendar.mjs';
import { addQuestion, answer, chatMode, listChats, normalizeFiles, normalizeRefs, prepareRetry, readChat, readLookups, restoreChat, setEditUndone, trashChat, withSites } from './chat.mjs';
import { addDays, config, dirs, ensureDirs, isDate, localDate, PORT, PROVIDERS, publicConfig, ROOT, updateUserConfig } from './config.mjs';
import { testAi } from './ai.mjs';
import { modules } from './modules.mjs';
import { connectStatus, forgetConnect, onConnectChange, removeRegistrySite, saveConnect, saveRegistrySite, startConnectSync, startSync, syncEnabled, testConnect } from './connect.mjs';
import { removeMailbox, saveMailbox, testMailboxConnect } from './connect-mail.mjs';
import { forgetDb, forgetDbCa, saveDb, saveDbCa, sqlText, testDb, testGa4 } from './connect-db.mjs';
import { autostartOff, autostartOn, autostartStatus } from './autostart.mjs';
import { gscOverview, gscProjects, gscSite, gscTable } from './gsc.mjs';
import { bingOverview, bingSite, bingTable } from './bing.mjs';
import { ga4List, ga4Live, ga4Overview, ga4Site } from './ga4.mjs';
import { authStatus, disconnect as mailDisconnect, keepAlive as mailKeepAlive, startAuth as mailStartAuth } from './feishu-user.mjs';
import { mailCounts, mailFile, mailList, mailSync, mailThread, setMailDone, setMailKind } from './mail.mjs';
import { mailDraft, mailSend } from './mail-send.mjs';
import { mailTranslate } from './mail-translate.mjs';
import { zohoStatus } from './zoho-mail.mjs';
import { editLesson, LESSON_KIND_CN, LESSON_STATUS_CN, lessonCounts, listLessons, reviewLesson, TAG_CN } from './lessons.mjs';
import { closeGoal, createGoal, createRule, dismissSuggestion as dismissFocusSuggestion, focusCounts, focusView, goalDetail, linkTasks, relatedTasks, readFocus, setGoalStatus, settleGoal, undismissSuggestion as undismissFocusSuggestion, unlinkTask, updateGoal, updateRule } from './focus.mjs';
import { focusAiState, readFocusAi, startFocusAi } from './focus-ai.mjs';
import { availableModels, EFFORT_CN, modelSettings, PROVIDER_CN, setModel, USES } from './models.mjs';
import { Organizer } from './organizer.mjs';
import { translateCommits } from './commit-zh.mjs';
import { addProject, assignFolder, domainProjects, projectCalendar, projectCommits, projectDetail, projectYear, projectNames, projectsOverview, setProject, siteProjects } from './projects.mjs';
import { privacyTerms } from './privacy.mjs';
import { redact } from './redact.mjs';
import { adoptSuggestion, dismissSuggestion, generateReview, getReview, listReviews, weekRange } from './review.mjs';
import { isSiteName, listSites, siteReport, sitesBoard, siteSummary } from './sites.mjs';
import { siteFlow } from './flow.mjs';
import { siteDoubts } from './doubts.mjs';
import { briefState, startBrief } from './brief.mjs';
import { sitePanorama } from './panorama.mjs';
import { siteHub } from './hub.mjs';
import { overviewPart, overviewSites } from './overview.mjs';
import { siteCheck } from './pagecheck.mjs';
import { addAuditItem, adoptCandidate, auditAll, auditBoard, auditCandidates, auditChecklist, auditGoal, auditItemView, auditSite, auditTask, auditView, dismissCandidate, PHASES as AUDIT_PHASES, removeAuditItem, startAuditTimer, tickAudit } from './audit.mjs';
import { registrySites, statsModelNames } from './registry.mjs';
import { domainIcon, listTrafficSites, siteIcon, sourceIcon, trafficBoard, trafficBreakdown, trafficDash, trafficRealtime, trafficRealtimeAll, trafficReport } from './traffic.mjs';
import { saveWorksPoster, serveWorksMedia, worksBoard, worksOff, worksSite, worksTop, worksUsers } from './works.mjs';
import { ordersBoard, usersBoard } from './orders.mjs';
import { setSop, sopDays, sopHistory, sopView } from './sop.mjs';
import { addSticky, listStickies, orderStickies, removeSticky, restoreSticky, updateSticky } from './stickies.mjs';
import { addEntry, capturedDate, firstLine, Index, readEntry, restoreEntry, saveImage, sniffExt, trashEntry, TYPES, updateEntry } from './store.mjs';
import { startDemo } from './demo.mjs';
import { approveTask, confirmMaybe, dismissMaybe, finishTask, migrateLegacyTodos, readiness, readTask, rejectTask, reopenTask, setTask } from './tasks.mjs';

ensureDirs();
const PUBLIC = path.join(ROOT, 'public');
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);
const MAX_BODY = 60 * 1024 * 1024;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.heic': 'image/heic', '.bmp': 'image/bmp', '.tiff': 'image/tiff', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.ico': 'image/x-icon',
};

const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);
// 示例（src/demo.mjs 开的那份）：数据是编的，放在临时目录；不改开机启动，没人用 3 小时自己关
const DEMO = process.env.JOT_DEMO === '1';
const MAIN_PORT = Number(process.env.JOT_MAIN_PORT || 8766);
let lastSeen = Date.now();
if (DEMO) {
  setInterval(() => {
    if (Date.now() - lastSeen > 3 * 3600_000) process.exit(0);
  }, 60_000).unref();
}
const index = new Index();
index.refresh();
// 以前的待办存在记录里，第一次用新版本启动时搬成任务卡
try {
  const n = migrateLegacyTodos(index);
  if (n) log(`migrated ${n} todos to tasks`);
} catch (e) {
  log(`migrate todos failed: ${e.message}`);
}

const clients = new Set();
function broadcast(type = 'change') {
  for (const res of clients) res.write(`data: ${JSON.stringify({ type })}\n\n`);
}

// 用 change 不用 state：整理结果要刷新卡片。整理器自己刷新过索引，文件监听那边不会再通知一次
const organizer = new Organizer(index, { onChange: () => broadcast('change'), log });

function syncFromDisk() {
  if (index.refresh()) {
    broadcast('change');
    organizer.schedule();
  }
}
let debounce;
// 任务卡也要盯：别的 agent 用 jot task 领了、做完了，页面上要马上变
for (const dir of [dirs.entries, dirs.tasks]) {
  try {
    fs.watch(dir, { recursive: true }, () => {
      clearTimeout(debounce);
      debounce = setTimeout(syncFromDisk, 150);
    });
  } catch (e) {
    log(`watch unavailable: ${e.message}`);
  }
}
// 经验卡不进索引，变了直接让页面重读
let lessonDebounce;
try {
  fs.watch(dirs.lessons, () => {
    clearTimeout(lessonDebounce);
    lessonDebounce = setTimeout(() => broadcast('change'), 150);
  });
} catch (e) {
  log(`watch lessons unavailable: ${e.message}`);
}
// 客服邮件归档（launchd 每 10 分钟写一次）变了，让开着的页面重读。WAL 模式下写的是 -wal 文件，两个都看
let mailDebounce;
const mailDb = mailFile();
if (mailDb) {
  for (const f of [mailDb, `${mailDb}-wal`]) {
    fs.watchFile(f, { interval: 20_000 }, (cur, prev) => {
      if (cur.mtimeMs === prev.mtimeMs) return;
      clearTimeout(mailDebounce);
      mailDebounce = setTimeout(() => broadcast('mail'), 1500);
    });
  }
}
// 回信用的飞书授权：refresh token 大约 7 天过期，服务开着就每 6 小时看一次，快到期提前换
const mailAlive = () => mailKeepAlive().catch((e) => log(`飞书发信授权续期失败：${e.message}`));
setTimeout(mailAlive, 30_000).unref();
setInterval(mailAlive, 6 * 3600_000).unref();
// 兜底轮询：CLI 和 Grok 写入不依赖 watch 也能很快出现在窗口里
setInterval(syncFromDisk, 3000).unref();
// 跨天后解除每日上限：周期性重试
setInterval(() => organizer.schedule(0), 10 * 60 * 1000).unref();
organizer.schedule(1500);

// ---------- 数据视图 ----------

const slim = (e) => ({
  id: e.id, title: e.title, type: e.type, project: e.project, status: e.status, source: e.source,
  captured_at: e.captured_at, event_date: e.event_date, summary: e.summary, tags: e.tags, todos: e.todos,
  images: e.images, sensitive: e.sensitive,
  // 时间线和搜索结果可能被截图或共屏，敏感条目只在点开详情时显示原文
  text: e.sensitive ? redact(e.text).text : e.text,
});

function monthRange(ym) {
  const [y, m] = ym.split('-').map(Number);
  const start = `${ym}-01`;
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { start, end: addDays(next, -1) };
}

function monthData(ym) {
  const { start, end } = monthRange(ym);
  const days = {};
  const day = (d) => (days[d] ??= { entries: [], due: [] });
  for (const e of index.all()) {
    const cap = capturedDate(e);
    const item = { id: e.id, title: e.title, type: e.type, status: e.status, text: e.title ? undefined : String(e.text || '').slice(0, 40), hasImage: !!e.images?.length };
    if (cap >= start && cap <= end) day(cap).entries.push(item);
    if (e.event_date && e.event_date !== cap && e.event_date >= start && e.event_date <= end) day(e.event_date).entries.push({ ...item, moved: true });
  }
  for (const t of index.openTodos()) {
    if (t.due && t.due >= start && t.due <= end) day(t.due).due.push({ text: t.text, entry_id: t.entry_id, id: t.id });
  }
  return { ym, start, end, days };
}

async function monthActivity(ym) {
  const { start, end } = monthRange(ym);
  const rows = await activityRange(start, end);
  const days = {};
  for (const r of rows) {
    const d = (days[r.date] ??= { git: new Set(), codex: new Set(), claude: new Set() });
    d[r.kind].add(r.id);
  }
  return Object.fromEntries(Object.entries(days).map(([k, v]) => [k, { git: v.git.size, codex: v.codex.size, claude: v.claude.size }]));
}

async function dayActivity(date) {
  const { start, end } = monthRange(date.slice(0, 7));
  const rows = (await activityRange(start, end)).filter((r) => r.date === date);
  return foldByProject(rows.map((r) => ({ ...r, short: shortProject(r.project), title: r.kind === 'git' ? commitLine(r.title) : r.title })));
}

async function calendarView(ym) {
  const { start, end } = gridRange(ym);
  const rows = await activityRange(start, end);
  const entries = index.all();
  return { ym, start, end, totals: monthTotals({ rows, entries, ym }), days: buildDays({ rows, entries, tasks: index.allTasks(), sop: sopDays(start, end), start, end }) };
}

/** 页面上一件待办要的字段：在等什么、谁在做、缺什么、能不能交给 agent */
function taskRow(t) {
  const full = index.tasks.get(t.id);
  if (!full) return t;
  const r = readiness(full);
  return {
    ...t,
    ready: r.ready,
    missing: r.missing,
    wait_for: full.wait_for || null,
    wait_until: full.wait_until || null,
    claimed_by: r.state === 'claimed' ? full.claimed_by : null,
    claim_until: r.state === 'claimed' ? full.claim_until : null,
    blocked_reason: full.blocked_reason || null,
    maybe_done: full.maybe_done || null,
    // 等你批的卡要让你看清做什么、为什么、花多少，才好拍板
    ...(r.state === 'proposed' ? { context: full.context || '', done_when: full.done_when || null, by: full.log?.[0]?.by || null } : {}),
  };
}

function todosView() {
  const today = localDate();
  // proposed：agent 提的、等你批的，单独一栏，不算进“没做完的待办”
  const groups = { proposed: [], overdue: [], today: [], upcoming: [], undated: [] };
  for (const t of index.openTodos().map(taskRow)) {
    if (t.state === 'proposed') groups.proposed.push(t);
    else if (!t.due) groups.undated.push(t);
    else if (t.due < today) groups.overdue.push(t);
    else if (t.due === today) groups.today.push(t);
    else groups.upcoming.push(t);
  }
  const byDue = (a, b) => (a.due < b.due ? -1 : 1);
  groups.overdue.sort(byDue);
  groups.upcoming.sort(byDue);
  return groups;
}

function facets() {
  const types = {};
  const projects = {};
  for (const e of index.all()) {
    if (e.type) types[e.type] = (types[e.type] || 0) + 1;
    if (e.project) projects[e.project] = (projects[e.project] || 0) + 1;
  }
  return { types, projects, total: index.all().length };
}

// ---------- 复盘任务 ----------

let reviewJob = { running: false, error: null, id: null };

function startReview(start, end) {
  if (reviewJob.running) return false;
  reviewJob = { running: true, error: null, id: `${start}_${end}`, startedAt: Date.now() };
  broadcast('state');
  generateReview(index, start, end)
    .then((r) => log(`review ${r.id} done in ${r.ms}ms`))
    .catch((e) => {
      reviewJob.error = e.message;
      log(`review failed: ${e.message}`);
    })
    .finally(() => {
      reviewJob.running = false;
      broadcast('review');
    });
  return true;
}

// ---------- Agent 对话 ----------

const chatJobs = new Map(); // 对话 id -> { ac, startedAt }

function startChat(id, { full = false } = {}) {
  if (chatJobs.has(id)) return false;
  const ac = new AbortController();
  let ctx = 'full';
  try {
    ctx = full ? 'full' : chatMode(index, readChat(id));
  } catch {}
  // Agent 查本地记录时每查一次记一行；回答期间盯着它，页面上显示“正在查……”
  const lookupLog = path.join(dirs.state, 'lookups', `${id}.jsonl`);
  fs.mkdirSync(path.dirname(lookupLog), { recursive: true });
  fs.rmSync(lookupLog, { force: true });
  let seen = 0;
  const watch = setInterval(() => {
    let size = 0;
    try {
      size = fs.statSync(lookupLog).size;
    } catch {}
    if (size !== seen) {
      seen = size;
      broadcast('chat');
    }
  }, 700);
  chatJobs.set(id, { ac, startedAt: Date.now(), ctx, lookupLog });
  broadcast('chat');
  const onSave = (text) => {
    const out = addEntry({ text, source: 'agent' });
    syncFromDisk();
    log(`chat ${id} saved entry ${out.id}`);
    return out;
  };
  // Agent 改已有记录：只换原文，标题和摘要不自动重新整理（每次约 1 万 token），界面上给按钮
  const onEdit = ({ id: eid, text }) => {
    const before = readEntry(eid);
    const prev = before.text || '';
    if (prev.trim() === text.trim()) throw new Error('改完和原来一样');
    updateEntry(eid, { text });
    syncFromDisk();
    log(`chat ${id} edited entry ${eid}`);
    return { prev, title: before.title || firstLine(prev, 40) || '这条记录' };
  };
  answer(index, id, { signal: ac.signal, ctx, onSave, onEdit, lookupLog })
    .then((c) => {
      const m = c?.messages.at(-1);
      log(`chat ${id} ${m?.error ? `failed: ${m.error}` : `answered in ${m?.ms}ms (${ctx}${m?.lookups ? `, ${m.lookups.length} lookups` : ''})`}`);
    })
    .catch((e) => log(`chat ${id} error: ${e.message}`))
    .finally(() => {
      clearInterval(watch);
      fs.rmSync(lookupLog, { force: true });
      chatJobs.delete(id);
      broadcast('chat');
    });
  return true;
}

// 记下的那条后来被删了，界面上显示“已撤销”
// 改过的那条后来被删了，就不给撤销按钮；prev/next 是整段原文，不发给页面
const withSaved = (msgs) => msgs.map((m) => {
  if (!m.saved && !m.edited && !m.files && !m.refs) return m;
  const out = { ...m };
  if (m.refs) out.refs = m.refs.map((r) => ({ ...r, gone: !index.byId.has(r.id) }));
  // 文件正文不回传：回答期间页面一直在轮询，只给名字和字数
  if (m.files) out.files = m.files.map((f) => ({ name: f.name, chars: f.chars, sent: f.text?.length ?? 0, truncated: Boolean(f.truncated) }));
  if (m.saved) out.saved = { ...m.saved, gone: !index.byId.has(m.saved.id) };
  if (m.edited) out.edited = { id: m.edited.id, title: m.edited.title, undone: Boolean(m.edited.undone), gone: !index.byId.has(m.edited.id) };
  return out;
});
const chatState = (c) => {
  const job = chatJobs.get(c.id);
  return { ...c, messages: c.messages ? withSaved(c.messages) : c.messages, running: Boolean(job), started_at: job?.startedAt || null, ctx: job?.ctx || null, lookups: job ? readLookups(job.lookupLog) : [] };
};

// ---------- HTTP ----------

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isBuf ? 'application/octet-stream' : 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    // 回答里的外站链接：不预先解析域名（域名里也能藏数据），点开时不带来源
    'X-DNS-Prefetch-Control': 'off',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  });
  res.end(isBuf ? body : JSON.stringify(body));
}

function serveFile(res, base, rel, extraHeaders = {}) {
  const abs = path.resolve(base, rel);
  if (abs !== base && !abs.startsWith(base + path.sep)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(abs, (err, buf) => {
    if (err) return send(res, 404, { error: 'not found' });
    send(res, 200, buf, { 'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream', ...extraHeaders });
  });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('内容太大（上限 60MB）'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(Object.assign(new Error('JSON 解析失败'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function allowed(req) {
  if (!ALLOWED_HOSTS.has(req.headers.host)) return false;
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) return false;
  return /application\/json/.test(req.headers['content-type'] || '');
}

/** 档案里接了业务数据的站：脚本站点名 → 域名 */
const statsDomains = () => Object.fromEntries(registrySites().filter((s) => s.stats).map((s) => [s.stats, s.domain]));

const bad400 = (msg) => Object.assign(new Error(msg), { status: 400 });
const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);

/** 设置页存的东西：只认这几样，类型不对就报错，没传的不动 */
function applySettings(b) {
  updateUserConfig((u) => {
    if ('name' in b) u.name = str(b.name, 40);
    if ('projects' in b) {
      if (!Array.isArray(b.projects)) throw bad400('projects 要是一组名字');
      u.projects = [...new Set(b.projects.map((x) => str(x, 60)).filter(Boolean))].slice(0, 200);
    }
    if ('codeRoot' in b) {
      const v = str(b.codeRoot, 1000);
      if (v) u.codeRoot = v;
      else delete u.codeRoot;
    }
    if ('showAll' in b) u.showAll = Boolean(b.showAll);
    if ('hiddenTabs' in b) {
      if (!Array.isArray(b.hiddenTabs)) throw bad400('hiddenTabs 要是一组页名');
      u.hiddenTabs = b.hiddenTabs.map((x) => str(x, 30)).filter((x) => /^[a-z0-9-]+$/.test(x)).slice(0, 40);
    }
    if ('setupDone' in b) u.setupDone = Boolean(b.setupDone);
    if (b.ai && typeof b.ai === 'object') {
      u.ai = u.ai && typeof u.ai === 'object' ? u.ai : {};
      if ('provider' in b.ai) {
        const p = str(b.ai.provider, 20);
        if (p !== 'auto' && !PROVIDERS.includes(p)) throw bad400('不认识这家 AI');
        u.ai.provider = p;
      }
      if (b.ai.openai && typeof b.ai.openai === 'object') {
        const o = b.ai.openai;
        u.ai.openai = u.ai.openai && typeof u.ai.openai === 'object' ? u.ai.openai : {};
        if ('baseUrl' in o) {
          const url = str(o.baseUrl, 300).replace(/\/+$/, '');
          if (url && !/^https?:\/\/[^\s]+$/.test(url)) throw bad400('接口地址要以 http:// 或 https:// 开头');
          u.ai.openai.baseUrl = url;
        }
        if ('model' in o) u.ai.openai.model = str(o.model, 300);
        if ('vision' in o) u.ai.openai.vision = Boolean(o.vision);
        if (o.clearKey) delete u.ai.openai.apiKey;
        else if (str(o.apiKey, 500)) u.ai.openai.apiKey = str(o.apiKey, 500);
      }
    }
  });
}

const routes = [
  ['GET', /^\/api\/overview$/, async () => {
    const today = localDate();
    const decisions = pendingDecisions();
    return {
      today,
      name: config().name,
      organizer: organizer.state(),
      review: { running: reviewJob.running, error: reviewJob.error, id: reviewJob.id },
      decisions: decisions.slice(0, 8),
      decisions_total: decisions.length,
      entries_total: index.all().length,
      todos: todosView(),
      lessons: lessonCounts(),
      focus: focusCounts(index),
      mail: await mailCounts(),
      types: TYPES,
      projects: projectNames(),
      setup: { done: config().setupDone || index.all().length > 0, ai: config().ai.provider, ...(DEMO ? { demo: { main: MAIN_PORT } } : {}) },
      modules: modules(),
    };
  }],
  ['GET', /^\/api\/month$/, ({ q }) => {
    const ym = q.get('ym') || localDate().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) throw Object.assign(new Error('bad ym'), { status: 400 });
    return monthData(ym);
  }],
  ['GET', /^\/api\/month\/activity$/, async ({ q }) => {
    const ym = q.get('ym') || localDate().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) throw Object.assign(new Error('bad ym'), { status: 400 });
    return { ym, days: await monthActivity(ym) };
  }],
  ['GET', /^\/api\/day$/, ({ q }) => {
    const date = q.get('date') || localDate();
    if (!isDate(date)) throw Object.assign(new Error('bad date'), { status: 400 });
    const due = index.openTodos().filter((t) => t.due === date).map(taskRow);
    const doneTodos = index.allTasks()
      .filter((t) => t.status === 'done' && String(t.done_at || '').slice(0, 10) === date)
      .map((t) => ({ id: t.id, text: t.title, done_at: t.done_at, done_by: t.done_by || null, entry_id: t.sources.at(-1) || null }));
    return { date, entries: index.onDate(date).map(slim), due, done_todos: doneTodos };
  }],
  ['GET', /^\/api\/calendar$/, ({ q }) => {
    const ym = q.get('ym') || localDate().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) throw Object.assign(new Error('bad ym'), { status: 400 });
    return calendarView(ym);
  }],
  ['GET', /^\/api\/calendar\/projects$/, ({ q }) => {
    const ym = q.get('ym') || localDate().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) throw Object.assign(new Error('bad ym'), { status: 400 });
    return projectCalendar(index, ym);
  }],
  ['GET', /^\/api\/calendar\/year$/, ({ q }) => {
    const end = q.get('end') || localDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) throw Object.assign(new Error('bad end'), { status: 400 });
    return projectYear(index, end);
  }],
  ['GET', /^\/api\/sop$/, ({ q }) => {
    const date = q.get('date') || localDate();
    if (!isDate(date)) throw Object.assign(new Error('bad date'), { status: 400 });
    return sopView(date);
  }],
  ['GET', /^\/api\/sop\/history$/, () => sopHistory()],
  ['POST', /^\/api\/sop$/, ({ body }) => {
    const out = setSop({ label: body.label, date: body.date, done: Boolean(body.done) });
    broadcast('change');
    return out;
  }],
  ['GET', /^\/api\/day\/activity$/, async ({ q }) => {
    const date = q.get('date') || localDate();
    if (!isDate(date)) throw Object.assign(new Error('bad date'), { status: 400 });
    return { date, projects: await dayActivity(date) };
  }],
  ['GET', /^\/api\/projects$/, async () => {
    const [d, list] = await Promise.all([projectsOverview(index), listTrafficSites()]);
    const owner = domainProjects(list.map((x) => x.domain));
    return { ...d, projects: d.projects.map((p) => ({ ...p, traffic_sites: Object.keys(owner).filter((k) => owner[k] === p.name) })) };
  }],
  // traffic_sites：归到这个项目的流量站点，页面据此决定要不要先占一块“正在读取流量”。--list 只读本机配置，不联网
  ['GET', /^\/api\/project\/([^/]+)$/, async ({ m }) => {
    const d = await projectDetail(index, m[1]);
    const owner = domainProjects((await listTrafficSites()).map((x) => x.domain));
    return { ...d, traffic_sites: Object.keys(owner).filter((k) => owner[k] === d.name) };
  }],
  // 提交标题翻成中文（见 commit-zh.mjs）：点了才翻，译文按提交号存在本机
  ['POST', /^\/api\/project\/([^/]+)\/commits-zh$/, async ({ m }) => {
    const out = await translateCommits(await projectCommits(index, m[1]));
    if (out.done) broadcast('change');
    return out;
  }],
  ['POST', /^\/api\/projects\/add$/, ({ body }) => {
    const out = addProject({ name: body.name, folder: body.folder || undefined });
    broadcast('change');
    return out;
  }],
  ['POST', /^\/api\/projects\/assign$/, ({ body }) => {
    const out = assignFolder({ folder: body.folder, project: body.project === undefined ? null : body.project });
    broadcast('change');
    return out;
  }],
  ['PATCH', /^\/api\/project\/([^/]+)$/, ({ m, body }) => {
    const out = setProject(m[1], { stage: body.stage, goal: body.goal, site: body.site, hidden: body.hidden === undefined ? undefined : Boolean(body.hidden) });
    broadcast('change');
    return out;
  }],
  // 展示模式要藏的词：自己的站名、域名（见 privacy.mjs、public/privacy.js）
  ['GET', /^\/api\/privacy$/, () => ({ terms: privacyTerms() })],
  // 网站数据：调本机的只读脚本（见 sites.mjs），结果缓存 15 分钟；fresh=1 重新查
  ['GET', /^\/api\/sites$/, async () => ({ sites: await listSites() })],
  // 数据页：所有站点的总览，和单个站点的详情（趋势、模型、积分、付费）。days=1 时可以带 day=YYYY-MM-DD 看过去的某一天（UTC，最多往回 29 天）。
  // 脚本里的站点名（如 nano-banana）按档案的 stats 对上域名，页面显示域名和图标；missing 是档案里还没接业务数据的站
  ['GET', /^\/api\/data$/, async ({ q }) => {
    const board = await sitesBoard({ days: q.get('days') || 7, day: q.get('day') || null, fresh: q.get('fresh') === '1' });
    const names = board.sites.map((s) => s.site);
    const missing = registrySites().filter((s) => s.status === 'live' && !names.includes(s.stats)).map((s) => s.domain);
    return { ...board, projects: siteProjects(), domains: statsDomains(), missing };
  }],
  // model_names：模型在网站上的叫法（档案的 models），页面显示叫法、悬停看库里的 id
  ['GET', /^\/api\/data\/site$/, async ({ q }) => {
    const site = q.get('site') || '';
    return { ...(await siteReport(site, { days: q.get('days') || 7, day: q.get('day') || null, fresh: q.get('fresh') === '1' })), projects: siteProjects()[site] || [], domain: statsDomains()[site] || null, model_names: statsModelNames(site), works_off: worksOff(site) };
  }],
  // 这周最该知道的事（见 brief.mjs）：GET 只读存好的和在不在生成，POST 才调模型
  // 站点全景：一个站在各处的数收成一页（按站点档案的域名，旧域名也认）
  // 总览：所有站一张总表（见 overview.mjs）。先拿站点名单，各数据源分开读，慢的不拖别的列
  ['GET', /^\/api\/overview\/sites$/, () => overviewSites()],
  ['GET', /^\/api\/overview\/part$/, ({ q }) => overviewPart(String(q.get('src') || '').slice(0, 20), { index, fresh: q.get('fresh') === '1' })],
  // 站点总表：只说这个站接了哪几样（见 hub.mjs），各块的数由页面里嵌的那一页自己读
  ['GET', /^\/api\/site\/hub$/, ({ q }) => siteHub(String(q.get('domain') || '').slice(0, 100))],
  ['GET', /^\/api\/site\/panorama$/, ({ q }) => sitePanorama(String(q.get('domain') || '').slice(0, 100), { index, fresh: q.get('fresh') === '1' })],
  // 页面体检：只读档案里的站的公开页面（首页和 GSC 点得多的几页，或者 url 指定的一页），30 分钟内不重读
  ['GET', /^\/api\/site\/pagecheck$/, ({ q }) => siteCheck(String(q.get('domain') || '').slice(0, 100), { url: q.get('url') ? String(q.get('url')).slice(0, 2000) : null, fresh: q.get('fresh') === '1' })],
  // 站点审查（见 audit.mjs）：GET 只读存好的结果；POST run 才去线上核对（只 GET 档案里的站）
  ['GET', /^\/api\/audit$/, ({ q }) => auditBoard({ index, all: q.get('all') === '1' })],
  ['GET', /^\/api\/audit\/site$/, ({ q }) => ({ view: auditView(String(q.get('domain') || '').slice(0, 100)) })],
  ['GET', /^\/api\/audit\/item$/, ({ q }) => auditItemView(String(q.get('key') || '').slice(0, 40))],
  ['GET', /^\/api\/audit\/items$/, () => ({
    phases: AUDIT_PHASES,
    items: auditChecklist(),
    candidates: auditCandidates(index),
  })],
  ['POST', /^\/api\/audit\/run$/, async ({ body }) => {
    const domain = String(body?.domain || '').slice(0, 100);
    if (!domain) {
      auditAll({ onSite: () => broadcast('audit') }).then(() => broadcast('audit'), () => broadcast('audit'));
      return { started: true };
    }
    const only = Array.isArray(body?.only) ? body.only.map(String).slice(0, 30) : null;
    await auditSite(domain, { only });
    broadcast('audit');
    broadcast('change'); // 复查过了的任务卡会被关掉
    return { view: auditView(domain) };
  }],
  ['POST', /^\/api\/audit\/tick$/, async ({ body }) => {
    const b = body || {};
    const r = tickAudit(String(b.domain || ''), String(b.key || ''), { by: '我', note: b.note || '', off: Boolean(b.off), undo: Boolean(b.undo) });
    await auditSite(r.domain, { only: [r.key] }); // 勾了马上算进结果
    broadcast('audit');
    return { view: auditView(r.domain) };
  }],
  ['POST', /^\/api\/audit\/task$/, ({ body }) => {
    const r = auditTask(String(body?.domain || ''), String(body?.key || ''), { by: '我' });
    broadcast('change');
    broadcast('audit');
    return r;
  }],
  ['POST', /^\/api\/audit\/goal$/, ({ body }) => {
    const r = auditGoal(String(body?.key || ''), { by: '我', include: body?.warn ? ['fail', 'warn'] : ['fail'] });
    broadcast('change');
    broadcast('audit');
    return r;
  }],
  ['POST', /^\/api\/audit\/items$/, ({ body }) => {
    const r = addAuditItem(body || {}, { by: '我' });
    broadcast('audit');
    return r;
  }],
  ['POST', /^\/api\/audit\/items\/(C-\d{4,})\/delete$/, ({ m }) => {
    const r = removeAuditItem(m[1]);
    broadcast('audit');
    return r;
  }],
  ['POST', /^\/api\/audit\/candidates\/adopt$/, ({ body }) => {
    const r = adoptCandidate(index, String(body?.key || ''), body?.fields || {}, { by: '我' });
    broadcast('audit');
    return r;
  }],
  ['POST', /^\/api\/audit\/candidates\/dismiss$/, ({ body }) => {
    const r = dismissCandidate(String(body?.key || ''));
    broadcast('audit');
    return r;
  }],
  ['GET', /^\/api\/data\/brief$/, ({ q }) => briefState(q.get('site') || '')],
  ['POST', /^\/api\/data\/brief$/, ({ q }) => {
    const site = q.get('site') || '';
    if (!isSiteName(site)) throw Object.assign(new Error('站点名不对'), { status: 400 });
    return startBrief(site, statsDomains()[site] || null);
  }],
  // 疑点（见 doubts.mjs）：GSC、Plausible、业务库、外链库互相对一对，代码算的，不问模型
  ['GET', /^\/api\/data\/doubts$/, async ({ q }) => {
    const site = q.get('site') || '';
    if (!isSiteName(site)) throw Object.assign(new Error('站点名不对'), { status: 400 });
    return siteDoubts(site, statsDomains()[site] || null, { fresh: q.get('fresh') === '1' });
  }],
  // 访客流向（见 flow.mjs）：Plausible 按来源的访客、跳出，接上业务库按来源的注册、生成、付费。单独一个接口，
  // 慢的 Plausible 不拖住详情页的其他部分
  ['GET', /^\/api\/data\/flow$/, async ({ q }) => {
    const site = q.get('site') || '';
    return siteFlow(site, statsDomains()[site] || null, { days: Number(q.get('days')) || 7, fresh: q.get('fresh') === '1' });
  }],
  // 作品页：各站最近的作品和任务状态（见 works.mjs）。站点名、域名、项目的对应和数据页一样；
  // 图片和视频的地址都换成了本机的 /api/works/media（下面单独处理），页面不直接连外部
  ['GET', /^\/api\/works$/, async ({ q }) => {
    const board = await worksBoard({ days: q.get('days') || 7, fresh: q.get('fresh') === '1' });
    const names = board.sites.map((s) => s.site);
    const missing = registrySites().filter((s) => s.status === 'live' && !names.includes(s.stats)).map((s) => s.domain);
    return { ...board, projects: siteProjects(), domains: statsDomains(), missing, model_names: statsModelNames() };
  }],
  // 订单页：各站最近付款成功的订单，业务库的和飞书付款通知合在一起（见 orders.mjs）。客户名字邮箱只在内存里
  ['GET', /^\/api\/orders$/, ({ q }) => ordersBoard({ days: Number(q.get('days')) || 7, day: q.get('day') || null, fresh: q.get('fresh') === '1' })],
  // 订单页的「新注册」「下单没付」：同一段时间里注册的人、没付成的单（库里的 recent_signups / recent_checkouts，见 docs/supabase-people-shipany.sql）
  ['GET', /^\/api\/users$/, ({ q }) => usersBoard({ site: q.get('site') || null, days: Number(q.get('days')) || 7, day: q.get('day') || null, fresh: q.get('fresh') === '1' })],
  // 项目详情只查选中的站点。预览只需要媒体和类型，作者和提示词留在作品墙。
  ['GET', /^\/api\/works\/summary$/, async ({ q }) => {
    const site = q.get('site') || '';
    const { sites: [summary] } = await worksBoard({ site, days: 7 });
    if (!summary) throw Object.assign(new Error('没有这个作品数据源'), { status: 404 });
    const { latest, ...rest } = summary;
    const previews = (latest || []).filter((w) => w.media.some((m) => m.thumb || m.type === 'audio')).slice(0, 4)
      .map(({ kind, media }) => ({ kind, media }));
    return { ...rest, domain: statsDomains()[site] || null, previews };
  }],
  ['GET', /^\/api\/works\/site$/, async ({ q }) => {
    const site = q.get('site') || '';
    const out = await worksSite({ site, kind: q.get('kind') || null, model: q.get('model') || null, user: q.get('user') || null, before: q.get('before') || null, from: q.get('from') || null, to: q.get('to') || null, status: q.get('status') || 'success', fresh: q.get('fresh') === '1' });
    return { ...out, projects: siteProjects()[site] || [], domain: statsDomains()[site] || null, model_names: statsModelNames(site) };
  }],
  // 单站作品墙右上的“热门模型”：选的时间（全部日期或某一天）里各模型的作品数
  ['GET', /^\/api\/works\/top$/, ({ q }) => worksTop({ site: q.get('site') || '', from: q.get('from') || null, to: q.get('to') || null, fresh: q.get('fresh') === '1' })],
  // “热门用户”：某一天或最近一周里各用户的作品数（带邮箱，只在本机页面上显示）
  ['GET', /^\/api\/works\/users$/, ({ q }) => worksUsers({ site: q.get('site') || '', from: q.get('from') || null, to: q.get('to') || null, fresh: q.get('fresh') === '1' })],
  // 3D 模型的预览图：页面在本机画好传上来，存进作品缓存（见 works.mjs 的 saveWorksPoster）
  ['POST', /^\/api\/works\/poster$/, ({ q, body }) => saveWorksPoster(q.get('t'), body?.image)],
  // 流量：调本机的 Plausible 只读脚本（见 traffic.mjs），结果缓存 15 分钟；fresh=1 重新查
  ['GET', /^\/api\/traffic$/, async ({ q }) => {
    const board = await trafficBoard({ days: q.get('days') || 7, fresh: q.get('fresh') === '1' });
    const owner = domainProjects(board.sites.map((x) => x.site));
    return { ...board, sites: board.sites.map((x) => ({ ...x, project: owner[x.site] || null })) };
  }],
  // 项目页用：每个项目名下的站点流量（域名归哪个项目见 projects.mjs 的 domainProjects），不带每天的明细
  ['GET', /^\/api\/traffic\/projects$/, async ({ q }) => {
    const board = await trafficBoard({ days: q.get('days') || 7, fresh: q.get('fresh') === '1' });
    const owner = domainProjects(board.sites.map((x) => x.site));
    const projects = {};
    for (const { rows, ...x } of board.sites) if (owner[x.site]) (projects[owner[x.site]] ??= []).push(x);
    return { days: board.days, low: board.low, projects };
  }],
  // 项目页用：每个项目名下的站点搜索数据，读本机的 GSC 归档（见 gsc.mjs），不联网
  ['GET', /^\/api\/gsc\/projects$/, ({ q }) => gscProjects({ days: q.get('days') || 7 })],
  // 流量页切到 GSC：总览、单站（照 GSC 的效果报告）、单站明细表。都只读本机归档
  ['GET', /^\/api\/gsc\/overview$/, ({ q }) => gscOverview({ range: q.get('range') || '7d', from: q.get('from'), to: q.get('to') })],
  ['GET', /^\/api\/gsc\/site$/, ({ q }) => gscSite({ site: q.get('site'), range: q.get('range') || '28d', from: q.get('from'), to: q.get('to'), f: q.get('f'), cmp: q.get('cmp') === '1' })],
  ['GET', /^\/api\/gsc\/table$/, ({ q }) =>
    gscTable({ site: q.get('site'), range: q.get('range') || '28d', from: q.get('from'), to: q.get('to'), f: q.get('f'), dim: q.get('dim') || 'query', q: q.get('q') || '', sort: q.get('sort'), dir: q.get('dir'), offset: q.get('offset'), limit: q.get('limit'), cmp: q.get('cmp') === '1' })],
  // 流量页切到 Bing：总览、单站（照 Bing 的搜索效果页）、单站明细表（关键词 / 网页，按周）。都只读本机的 Bing 归档（见 bing.mjs）
  ['GET', /^\/api\/bing\/overview$/, ({ q }) => bingOverview({ range: q.get('range') || '7d' })],
  ['GET', /^\/api\/bing\/site$/, ({ q }) => bingSite({ site: q.get('site'), range: q.get('range') || '3m', from: q.get('from'), to: q.get('to'), cmp: q.get('cmp'), pf: q.get('pf'), pt: q.get('pt') })],
  ['GET', /^\/api\/bing\/table$/, ({ q }) =>
    bingTable({ site: q.get('site'), range: q.get('range') || '3m', from: q.get('from'), to: q.get('to'), cmp: q.get('cmp'), pf: q.get('pf'), pt: q.get('pt'), dim: q.get('dim') || 'query', q: q.get('q') || '', sort: q.get('sort'), dir: q.get('dir'), offset: q.get('offset'), limit: q.get('limit') })],
  // 流量页切到 GA4：总览、单站首页（照 GA4 的首页）、实时、能看的站。调本机的只读脚本（见 ga4.mjs），结果缓存；fresh=1 重新查
  ['GET', /^\/api\/ga4\/overview$/, ({ q }) => ga4Overview({ range: q.get('range') || '7d', fresh: q.get('fresh') === '1' })],
  ['GET', /^\/api\/ga4\/site$/, ({ q }) => ga4Site({ site: q.get('site') || '', range: q.get('range') || '7d', fresh: q.get('fresh') === '1' })],
  ['GET', /^\/api\/ga4\/live$/, ({ q }) => ga4Live({ site: q.get('site') || '', fresh: q.get('fresh') === '1' })],
  ['GET', /^\/api\/ga4\/list$/, () => ga4List()],
  // 客服邮件：飞书里各站客服公共邮箱的归档（只读，见 mail.mjs）。“处理完了”只记在本机；同步是跑一次归档脚本
  ['GET', /^\/api\/mail$/, ({ q }) => mailList({ box: q.get('box') || '', view: q.get('view') || 'pending', cat: q.get('cat') || '', q: q.get('q') || '', limit: q.get('limit') })],
  ['GET', /^\/api\/mail\/thread$/, ({ q }) => mailThread({ box: q.get('box') || '', thread: q.get('thread') || '' })],
  ['POST', /^\/api\/mail\/done$/, async ({ body }) => {
    const r = await setMailDone({ box: body?.box, thread: body?.thread, done: body?.done !== false });
    broadcast('mail');
    return r;
  }],
  ['POST', /^\/api\/mail\/kind$/, async ({ body }) => { const r = await setMailKind({ box: body?.box, thread: body?.thread, kind: body?.kind || null }); broadcast('mail'); return r; }],
  ['POST', /^\/api\/mail\/sync$/, () => mailSync({ onDone: () => broadcast('mail') })],
  // 回信（见 mail-send.mjs）：飞书的邮箱发信要飞书用户授权一次（设备码，页面上给链接）；Zoho 的邮箱用本机的 Zoho 授权
  // （zoho 那一项，只有状态）。只有页面上点了“确认发送”才发
  ['GET', /^\/api\/mail\/auth$/, () => ({ ...authStatus(), zoho: zohoStatus() })],
  ['POST', /^\/api\/mail\/auth\/start$/, () => mailStartAuth({ onChange: () => broadcast('mail') })],
  ['POST', /^\/api\/mail\/auth\/logout$/, () => { const r = mailDisconnect(); broadcast('mail'); return r; }],
  ['POST', /^\/api\/mail\/draft$/, ({ body }) => mailDraft({ box: body?.box, thread: body?.thread, hint: body?.hint || '' })],
  // 翻译来信（见 mail-translate.mjs）：点了才翻，译成中文，存在本机
  ['POST', /^\/api\/mail\/translate$/, ({ body }) => mailTranslate({ box: body?.box, thread: body?.thread, id: body?.id })],
  ['POST', /^\/api\/mail\/send$/, async ({ body }) => {
    // 示例里的邮箱和客户都是编的：回信框照常能写、能看确认框，发信这一步一律不做
    if (DEMO) throw Object.assign(new Error('示例里不发信：邮箱和客户都是编的'), { status: 409 });
    const r = await mailSend({ box: body?.box, thread: body?.thread, text: body?.text, to: body?.to, dedupe: body?.dedupe, confirm: body?.confirm });
    broadcast('mail');
    // 马上同步这个邮箱，把刚发的回信拉进归档（定时同步正在跑就等它）
    try {
      mailSync({ box: r.box, onDone: () => broadcast('mail') });
    } catch {}
    return r;
  }],
  // 外链库（见 backlinks.mjs）：买来的外链一条一行，存在 data/backlinks.json。核对是本机去读那篇文章，看我们的链接还在不在
  ['GET', /^\/api\/backlinks$/, ({ q }) => ({ ...listBacklinks({ site: q.get('site') || '', view: q.get('view') || 'all', q: q.get('q') || '' }), checking: checking() })],
  ['GET', /^\/api\/backlinks\/offers$/, ({ q }) => listOffers({ q: q.get('q') || '', sort: q.get('sort') || 'dr' })],
  ['POST', /^\/api\/backlinks$/, ({ body }) => { const r = addBacklink(body || {}); broadcast('backlinks'); return r; }],
  ['POST', /^\/api\/backlinks\/(B-\d{4,})$/, ({ m, body }) => { const r = updateBacklink(m[1], body || {}); broadcast('backlinks'); return r; }],
  ['POST', /^\/api\/backlinks\/(B-\d{4,})\/delete$/, ({ m }) => { const r = removeBacklink(m[1]); broadcast('backlinks'); return r; }],
  ['POST', /^\/api\/backlinks\/(B-\d{4,})\/restore$/, ({ m }) => { const r = restoreBacklink(m[1]); broadcast('backlinks'); return r; }],
  ['POST', /^\/api\/backlinks\/(B-\d{4,})\/check$/, async ({ m }) => { const r = await checkBacklink(m[1]); broadcast('backlinks'); return r; }],
  // 免费外链：一个域名一行的总表，和能免费发外链的平台。只记和标，不去读这些站
  ['GET', /^\/api\/backlinks\/free$/, ({ q }) => listFree({ view: q.get('view') || 'all', q: q.get('q') || '', kind: q.get('kind') || '', sort: q.get('sort') || 'as' })],
  ['GET', /^\/api\/backlinks\/channels$/, () => listChannels()],
  ['POST', /^\/api\/backlinks\/free\/(F-\d{4,})$/, ({ m, body }) => { const r = updateFree(m[1], body || {}); broadcast('backlinks'); return r; }],
  ['POST', /^\/api\/backlinks\/free\/(F-\d{4,})\/delete$/, ({ m }) => { const r = removeFree(m[1]); broadcast('backlinks'); return r; }],
  ['POST', /^\/api\/backlinks\/free\/(F-\d{4,})\/restore$/, ({ m }) => { const r = restoreFree(m[1]); broadcast('backlinks'); return r; }],
  ['POST', /^\/api\/backlinks\/check$/, () => {
    const r = checkAll({ onDone: () => broadcast('backlinks') });
    broadcast('backlinks');
    return { started: r.started, running: !!r.running, count: r.count || 0 };
  }],
  ['GET', /^\/api\/traffic\/site$/, ({ q }) => trafficReport(q.get('site') || '', { days: q.get('days') || 7, fresh: q.get('fresh') === '1' })],
  // 站点看板（照 Plausible 的站点页）：period 是 day|7d|30d|month|year|12mo|all|custom，date 给 day/month/year 定位，
  // custom 用 from/to；f 是筛选条件的 JSON，见 traffic.mjs 的 parseFilters
  ['GET', /^\/api\/traffic\/list$/, async () => ({ sites: await listTrafficSites() })],
  ['GET', /^\/api\/traffic\/dash$/, ({ q }) => trafficDash(q.get('site') || '', {
    period: q.get('period') || '7d', date: q.get('date') || undefined, from: q.get('from') || undefined, to: q.get('to') || undefined,
    filters: q.get('f') || undefined, interval: q.get('interval') || undefined, compare: q.get('cmp') === '1', fresh: q.get('fresh') === '1',
  })],
  ['GET', /^\/api\/traffic\/breakdown$/, ({ q }) => trafficBreakdown(q.get('site') || '', {
    period: q.get('period') || '7d', date: q.get('date') || undefined, from: q.get('from') || undefined, to: q.get('to') || undefined,
    filters: q.get('f') || undefined, property: q.get('property') || '', limit: q.get('limit') || 9, page: q.get('page') || 1, fresh: q.get('fresh') === '1',
  })],
  ['GET', /^\/api\/traffic\/realtime$/, ({ q }) => trafficRealtime(q.get('site') || '')],
  ['GET', /^\/api\/traffic\/realtime-all$/, ({ q }) => trafficRealtimeAll({ fresh: q.get('fresh') === '1' })],
  ['GET', /^\/api\/site-stats$/, async ({ q }) => ({ ...(await siteSummary(q.get('site') || '', { fresh: q.get('fresh') === '1' })), model_names: statsModelNames(q.get('site') || '') })],
  ['GET', /^\/api\/search$/, ({ q }) => ({
    entries: index.search(q.get('q') || '', { type: q.get('type') || undefined, project: q.get('project') || undefined }).map(slim),
    facets: facets(),
  })],
  // 输入框里打 @ 时的候选：标题命中的排前面，敏感条目不露原文
  ['GET', /^\/api\/mention$/, ({ q }) => {
    const query = String(q.get('q') || '').trim().toLowerCase();
    const label = (e) => e.title || redact(firstLine(e.text, 40)).text || (e.images?.length ? '（图片）' : '（空）');
    const hits = query ? index.search(query, { limit: 80 }) : index.all().slice(0, 8);
    const inTitle = (e) => label(e).toLowerCase().includes(query);
    const ranked = query ? [...hits.filter(inTitle), ...hits.filter((e) => !inTitle(e))] : hits;
    return { entries: ranked.slice(0, 8).map((e) => ({ id: e.id, title: label(e), date: capturedDate(e), type: e.type || null, project: e.project || null, images: e.images?.length || 0 })) };
  }],
  ['GET', /^\/api\/recent$/, ({ q }) => ({
    entries: index.all().slice(0, Math.min(Number(q.get('limit')) || 15, 50)).map(slim),
  })],
  ['GET', /^\/api\/entry\/([\w-]+)$/, ({ m }) => {
    index.refresh();
    const { todos, ...e } = readEntry(m[1]);
    return { ...e, todos: index.tasksOf(m[1]) };
  }],
  ['GET', /^\/api\/task\/(T-\d+)$/, ({ m }) => {
    const t = readTask(m[1]);
    return { ...t, readiness: readiness(t) };
  }],
  // 页面上动任务卡：勾掉 / 取消勾、确认“可能已完成”、说还没做完、不做了、补字段。都记成“我”做的
  ['PATCH', /^\/api\/task\/(T-\d+)$/, ({ m, body }) => {
    const id = m[1];
    let t;
    if (body.done === true) t = finishTask(id, { evidence: '在页面上勾掉的', by: '我', record: false });
    else if (body.done === false) t = reopenTask(id);
    else if (body.confirm) t = confirmMaybe(id);
    else if (body.dismiss) t = dismissMaybe(id);
    else if (body.approve) t = approveTask(id);
    else if (body.reject) t = rejectTask(id);
    else if (body.fields && typeof body.fields === 'object') t = setTask(id, body.fields);
    else throw Object.assign(new Error('不知道要改什么'), { status: 400 });
    syncFromDisk();
    return t;
  }],
  // 经验卡：页面上过目。确认、划掉、标过时、放回候选，或者改几个字。都记成“我”做的
  ['GET', /^\/api\/lessons$/, () => {
    const list = listLessons();
    const title = new Map(index.all().map((e) => [e.id, e.title || firstLine(e.text)]));
    return {
      lessons: list.map(({ log: history, ...l }) => ({ ...l, source_titles: l.sources.map((s) => title.get(s) || null), last: history.at(-1) || null })),
      counts: lessonCounts(list),
      kinds: LESSON_KIND_CN,
      statuses: LESSON_STATUS_CN,
      tags: TAG_CN,
    };
  }],
  ['PATCH', /^\/api\/lesson\/(L-\d+)$/, ({ m, body }) => {
    const out = body.action ? reviewLesson(m[1], { action: body.action }) : editLesson(m[1], body.fields || {});
    broadcast('change');
    return out;
  }],
  // 主线（见 src/focus.mjs）：跨项目的要事和你确认过的准则。页面上的改动都记成“我”做的
  ['GET', /^\/api\/focus$/, () => ({ ...focusView(index, { ai: readFocusAi() }), ai: focusAiState() })],
  ['GET', /^\/api\/focus\/goal\/(G-\d+)$/, ({ m }) => goalDetail(index, m[1])],
  ['GET', /^\/api\/focus\/goal\/(G-\d+)\/tasks$/, ({ m, q }) => {
    const g = readFocus().goals.find((x) => x.id === m[1]);
    if (!g) throw Object.assign(new Error(`没有这件要事：${m[1]}`), { status: 404 });
    return { tasks: relatedTasks(g, index, { q: q.get('q') || '', limit: 12 }) };
  }],
  ['POST', /^\/api\/focus\/goal$/, ({ body }) => { const g = createGoal(body || {}); broadcast('change'); return g; }],
  ['PATCH', /^\/api\/focus\/goal\/(G-\d+)$/, ({ m, body }) => {
    const id = m[1];
    let g;
    if (body.link) g = linkTasks(id, [].concat(body.link));
    else if (body.unlink) g = unlinkTask(id, body.unlink);
    else if (body.close) g = closeGoal(id, body.close);
    else if (body.settle) g = settleGoal(id, body.settle);
    else if (body.status) g = setGoalStatus(id, body.status);
    else if (body.fields && typeof body.fields === 'object') g = updateGoal(id, body.fields);
    else throw Object.assign(new Error('不知道要改什么'), { status: 400 });
    broadcast('change');
    return g;
  }],
  ['POST', /^\/api\/focus\/rule$/, ({ body }) => { const r = createRule(body || {}); broadcast('change'); return r; }],
  ['PATCH', /^\/api\/focus\/rule\/(R-\d+)$/, ({ m, body }) => { const r = updateRule(m[1], body.fields || {}); broadcast('change'); return r; }],
  ['POST', /^\/api\/focus\/dismiss$/, ({ body }) => {
    const r = body.undo ? undismissFocusSuggestion(String(body.key || '')) : dismissFocusSuggestion(body.key);
    broadcast('change');
    return r;
  }],
  // “让 Agent 帮我理一遍”：只在点按钮时调模型（复盘用的那个模型），跑完通知页面重读
  ['POST', /^\/api\/focus\/ai$/, () => startFocusAi(index, { onDone: () => broadcast('change') })],
  // 首页便利贴：自己写的一句话，或者贴上来的待办（见 src/stickies.mjs）
  ['GET', /^\/api\/stickies$/, () => listStickies(index)],
  ['POST', /^\/api\/stickies$/, ({ body }) => {
    const n = body.restore ? restoreSticky(body.restore) : addSticky({ text: body.text, color: body.color, task: body.task, at: body.at }, index);
    broadcast('change');
    return n;
  }],
  ['POST', /^\/api\/stickies\/order$/, ({ body }) => {
    orderStickies(body.ids);
    broadcast('change');
    return { ok: true };
  }],
  ['PATCH', /^\/api\/stickies\/(s[0-9a-f]{8})$/, ({ m, body }) => {
    const n = updateSticky(m[1], { text: body.text, color: body.color });
    broadcast('change');
    return n;
  }],
  ['DELETE', /^\/api\/stickies\/(s[0-9a-f]{8})$/, ({ m }) => {
    const out = removeSticky(m[1]);
    broadcast('change');
    return out;
  }],
  ['POST', /^\/api\/capture$/, async ({ body }) => {
    const images = (body.images || []).map((img) => ({
      name: img.name || 'paste.png',
      buffer: Buffer.from(String(img.data || '').replace(/^data:[^;]+;base64,/, ''), 'base64'),
    }));
    const out = addEntry({ text: body.text, images, source: body.source || 'web', eventDate: body.event_date || undefined, key: body.key });
    syncFromDisk();
    return { ok: true, ...out };
  }],
  ['PATCH', /^\/api\/entry\/([\w-]+)$/, ({ m, body }) => {
    const patch = {};
    // 待办不在这里改了，走 /api/task
    for (const k of ['title', 'type', 'project', 'event_date', 'summary', 'tags', 'text']) if (k in body) patch[k] = body[k];
    if ('text' in patch && typeof patch.text !== 'string') throw Object.assign(new Error('原文格式不对'), { status: 400 });
    if ('type' in patch && patch.type && !TYPES.includes(patch.type)) throw Object.assign(new Error('bad type'), { status: 400 });
    if (patch.event_date && !isDate(patch.event_date)) throw Object.assign(new Error('日期格式不对'), { status: 400 });
    const e = updateEntry(m[1], patch);
    syncFromDisk();
    return e;
  }],
  ['DELETE', /^\/api\/entry\/([\w-]+)$/, ({ m }) => {
    trashEntry(m[1]);
    syncFromDisk();
    return { ok: true };
  }],
  ['POST', /^\/api\/entry\/([\w-]+)\/restore$/, ({ m }) => {
    restoreEntry(m[1]);
    syncFromDisk();
    return { ok: true };
  }],
  ['POST', /^\/api\/entry\/([\w-]+)\/retry$/, ({ m }) => {
    updateEntry(m[1], { status: 'pending', attempts: 0 }, { fromOrganizer: true });
    syncFromDisk();
    organizer.flush().catch(() => {});
    return { ok: true };
  }],
  // 设置：称呼、项目、代码目录、用哪家 AI、侧栏显示哪些页。密钥只进不出（页面上只看得到最后 4 位）
  ['GET', /^\/api\/settings$/, () => ({ ...publicConfig(), modules: modules(), providers: PROVIDER_CN })],
  ['PATCH', /^\/api\/settings$/, ({ body }) => {
    applySettings(body || {});
    broadcast('change');
    organizer.schedule();
    return { ...publicConfig(), modules: modules(), providers: PROVIDER_CN };
  }],
  ['POST', /^\/api\/settings\/test-ai$/, async () => testAi()],
  // 接数据：站点档案、Plausible、Google 搜索、Bing。密钥只进不出，页面上只看得到最后 4 位（GSC 只给看服务账号的邮箱）
  ['GET', /^\/api\/connect$/, () => connectStatus()],
  ['POST', /^\/api\/connect\/site$/, async ({ body }) => {
    const r = saveRegistrySite(body || {});
    broadcast('change');
    return { ...r, status: await connectStatus() };
  }],
  ['DELETE', /^\/api\/connect\/site$/, async ({ q }) => {
    const r = removeRegistrySite(q.get('domain') || '');
    broadcast('change');
    return { ...r, status: await connectStatus() };
  }],
  ['POST', /^\/api\/connect\/(plausible|gsc|bing)$/, async ({ m, body }) => {
    saveConnect(m[1], body || {});
    broadcast('change');
    return { ok: true, status: await connectStatus() };
  }],
  ['DELETE', /^\/api\/connect\/(plausible|gsc|bing)$/, async ({ m }) => {
    forgetConnect(m[1]);
    broadcast('change');
    return { ok: true, status: await connectStatus() };
  }],
  ['POST', /^\/api\/connect\/(plausible|gsc|bing)\/test$/, async ({ m }) => {
    const result = await testConnect(m[1]);
    return { result, status: await connectStatus() };
  }],
  ['POST', /^\/api\/connect\/(gsc|bing|mail)\/sync$/, async ({ m }) => {
    const r = await startSync(m[1], { full: true });
    return { ...r, status: await connectStatus() };
  }],
  // 客服邮件（见 connect-mail.mjs）：加、改、删邮箱，试一下（只登录收信、发信，不发信）。密码只进不出
  ['POST', /^\/api\/connect\/mail$/, async ({ body }) => {
    const r = saveMailbox(body || {});
    broadcast('change');
    return { ...r, status: await connectStatus() };
  }],
  ['DELETE', /^\/api\/connect\/mail$/, async ({ q }) => {
    const r = await removeMailbox(q.get('address') || '');
    broadcast('change');
    broadcast('mail');
    return { ...r, status: await connectStatus() };
  }],
  ['POST', /^\/api\/connect\/mail\/test$/, async ({ body }) => {
    const result = await testMailboxConnect(body?.address);
    // 试通了马上拉一次，不用等下一轮
    if (result.ok && syncEnabled()) startSync('mail').catch(() => {});
    return { result, status: await connectStatus() };
  }],
  // 业务库（见 connect-db.mjs）：一个站一个只读账号的连接，存、删、试一下；Supabase 的根证书。密码只进不出
  ['POST', /^\/api\/connect\/db$/, async ({ body }) => {
    const r = saveDb(body || {});
    broadcast('change');
    return { ...r, status: await connectStatus() };
  }],
  ['DELETE', /^\/api\/connect\/db$/, async ({ q }) => {
    const r = forgetDb(q.get('domain') || '');
    broadcast('change');
    return { ...r, status: await connectStatus() };
  }],
  ['POST', /^\/api\/connect\/db\/test$/, async ({ body }) => {
    const result = await testDb({ domain: body?.domain });
    return { result, status: await connectStatus() };
  }],
  ['POST', /^\/api\/connect\/db-ca$/, async ({ body }) => ({ ...saveDbCa(body || {}), status: await connectStatus() })],
  ['DELETE', /^\/api\/connect\/db-ca$/, async () => ({ ...forgetDbCa(), status: await connectStatus() })],
  // GA4：和 Google 搜索共用服务账号，这里只有试一下
  ['POST', /^\/api\/connect\/ga4\/test$/, async () => ({ result: await testGa4(), status: await connectStatus() })],
  // 开机自动开服务（装到桌面的图标点开就能用）：测试时不碰真实系统
  // 示例：主程序上点“先看看示例”开一份（重新生成），示例里点“关掉示例”退出
  ['GET', /^\/api\/demo$/, () => ({ demo: DEMO })],
  ['POST', /^\/api\/demo$/, async () => {
    if (DEMO) throw Object.assign(new Error('已经在示例里了'), { status: 409 });
    return startDemo({ mainPort: PORT });
  }],
  ['POST', /^\/api\/demo\/stop$/, () => {
    if (!DEMO) throw Object.assign(new Error('这里不是示例'), { status: 404 });
    setTimeout(() => process.exit(0), 300).unref();
    return { ok: true, main: MAIN_PORT };
  }],
  ['GET', /^\/api\/settings\/autostart$/, () => autostartStatus()],
  ['POST', /^\/api\/settings\/autostart$/, async ({ body }) => {
    if (process.env.NODE_TEST_CONTEXT) throw Object.assign(new Error('测试时不改开机启动'), { status: 409 });
    if (DEMO) throw Object.assign(new Error('示例里不改开机启动'), { status: 409 });
    return body?.on ? autostartOn() : autostartOff();
  }],
  ['GET', /^\/api\/settings\/remote-models$/, async () => ({ models: await (await import('./ai-openai.mjs')).listRemoteModels() })],
  // 整理、对话、复盘用哪个模型：能选的是现在这家 AI 能用的那些
  ['GET', /^\/api\/models$/, () => ({ ...availableModels(), settings: modelSettings(), uses: USES, efforts: EFFORT_CN })],
  ['PATCH', /^\/api\/models$/, ({ body }) => {
    const settings = setModel(String(body?.use || ''), { model: String(body?.model || ''), effort: body?.effort ? String(body.effort) : null });
    log(`model ${body.use} → ${settings[body.use].model} / ${settings[body.use].effort}`);
    broadcast('change');
    return { settings };
  }],
  ['POST', /^\/api\/organize\/flush$/, () => {
    organizer.flush().catch(() => {});
    return { ok: true };
  }],
  ['GET', /^\/api\/reviews$/, () => ({
    reviews: listReviews().map((r) => ({ id: r.id, start: r.start, end: r.end, generated_at: r.generated_at })),
    job: reviewJob,
    this_week: weekRange(0),
    last_week: weekRange(-1),
  })],
  ['GET', /^\/api\/review\/([\d_-]+)$/, ({ m }) => getReview(m[1])],
  ['POST', /^\/api\/review$/, ({ body }) => {
    if (!isDate(body.start) || !isDate(body.end)) throw Object.assign(new Error('日期不对'), { status: 400 });
    return { started: startReview(body.start, body.end) };
  }],
  ['POST', /^\/api\/review\/([\d_-]+)\/adopt\/(\d+)$/, ({ m }) => {
    const { target } = adoptSuggestion(m[1], Number(m[2]));
    return { ok: true, target };
  }],
  ['POST', /^\/api\/review\/([\d_-]+)\/dismiss\/(\d+)$/, ({ m }) => {
    dismissSuggestion(m[1], Number(m[2]));
    return { ok: true };
  }],
  ['GET', /^\/api\/chats$/, () => ({ chats: listChats().map(chatState), model: config().chat.model })],
  ['GET', /^\/api\/chat\/(c[\w-]+)$/, async ({ m }) => ({ ...chatState(await withSites(readChat(m[1]))), model: config().chat.model })],
  ['POST', /^\/api\/chat$/, ({ body }) => {
    const text = String(body.text ?? '').replace(/\r\n/g, '\n').trim();
    const raw = Array.isArray(body.images) ? body.images : [];
    if (raw.length > 6) throw Object.assign(new Error('一次最多 6 张图'), { status: 400 });
    const files = normalizeFiles(body.files);
    const refs = normalizeRefs(body.refs, index);
    if (!text && !raw.length && !files.length && !refs.length) throw Object.assign(new Error('问题是空的'), { status: 400 });
    if (text.length > 20_000) throw Object.assign(new Error('问题太长了（上限 2 万字）'), { status: 413 });
    if (body.id && chatJobs.has(body.id)) throw Object.assign(new Error('上一个问题还在回答'), { status: 409 });
    let images;
    try {
      // 按内容认格式，不信文件名：发给 Codex 的只能是 PNG、JPG、GIF、WebP
      images = raw.map((img) => {
        const buffer = Buffer.from(String(img.data || '').replace(/^data:[^;]+;base64,/, ''), 'base64');
        const ext = sniffExt(buffer);
        if (!ext) throw new Error('只支持 PNG、JPG、GIF、WebP 图片');
        return saveImage({ name: `paste${ext}`, buffer }).rel;
      });
    } catch (e) {
      throw Object.assign(e, { status: 400 });
    }
    const chat = addQuestion(body.id || null, text, new Date(), images, files, refs);
    startChat(chat.id);
    return { id: chat.id };
  }],
  ['POST', /^\/api\/chat\/(c[\w-]+)\/stop$/, ({ m }) => {
    chatJobs.get(m[1])?.ac.abort();
    return { ok: true };
  }],
  // body.full：上一条回复没翻记录，用户点了“翻记录重答”，去掉它，带上全套资料重答
  ['POST', /^\/api\/chat\/(c[\w-]+)\/retry$/, ({ m, body }) => {
    if (chatJobs.has(m[1])) throw Object.assign(new Error('还在回答'), { status: 409 });
    const full = body?.full === true;
    prepareRetry(m[1], { redo: full });
    startChat(m[1], { full });
    return { ok: true };
  }],
  // 撤销 / 重新应用某条回复对记录的修改。记录之后又被改过就不动，免得冲掉后来的修改
  ['POST', /^\/api\/chat\/(c[\w-]+)\/edit\/(\d+)$/, ({ m, body }) => {
    const undo = body?.undo !== false;
    setEditUndone(m[1], Number(m[2]), undo, (eid, text, expected) => {
      const cur = readEntry(eid).text || '';
      if (cur.trim() !== String(expected).trim()) throw Object.assign(new Error('这条记录后来又改过，为了不冲掉后来的修改，没有动它。要改请打开记录手动改'), { status: 409 });
      updateEntry(eid, { text });
    });
    syncFromDisk();
    return { ok: true };
  }],
  ['DELETE', /^\/api\/chat\/(c[\w-]+)$/, ({ m }) => {
    chatJobs.get(m[1])?.ac.abort();
    trashChat(m[1]);
    broadcast('chat');
    return { ok: true };
  }],
  ['POST', /^\/api\/chat\/(c[\w-]+)\/restore$/, ({ m }) => {
    restoreChat(m[1]);
    broadcast('chat');
    return { ok: true };
  }],
];

const server = http.createServer(async (req, res) => {
  if (!allowed(req)) return send(res, 403, { error: 'forbidden' });
  lastSeen = Date.now();
  const url = new URL(req.url, `http://${req.headers.host}`);
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return send(res, 400, { error: 'bad path' });
  }

  // 改成共用连接之前打开的窗口还会连这个地址。回 204 让它们别再重连，把连接名额让出来
  if (pathname === '/api/events') {
    res.writeHead(204);
    return res.end();
  }

  if (pathname === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(': hello\n\n');
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
    });
    return;
  }

  // 站点图标、来源图标是图片不是 JSON，单独处理。拿不到回 404，页面就显示首字母或不显示
  if ((pathname === '/api/traffic/icon' || pathname === '/api/traffic/source-icon') && req.method === 'GET') {
    try {
      const icon = pathname === '/api/traffic/icon' ? await siteIcon(url.searchParams.get('site') || '') : await sourceIcon(url.searchParams.get('name') || '');
      if (!icon) {
        res.writeHead(404, { 'Cache-Control': 'private, max-age=3600' });
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': icon.type, 'Content-Length': icon.buf.length, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
      return res.end(icon.buf);
    } catch (e) {
      return send(res, e.status || 500, { error: e.message });
    }
  }

  // 外链库里发布站的图标：只读记过的发布站，别的域名一律 404
  if (pathname === '/api/backlinks/icon' && req.method === 'GET') {
    const site = url.searchParams.get('site') || '';
    const icon = knownMedia().has(site) ? await domainIcon(site).catch(() => null) : null;
    if (!icon) {
      res.writeHead(404, { 'Cache-Control': 'private, max-age=3600' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': icon.type, 'Content-Length': icon.buf.length, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
    return res.end(icon.buf);
  }

  // 作品的图片、视频：只转发签过名的地址（见 works.mjs），小图走本机缓存
  if (pathname === '/api/works/media' && req.method === 'GET') return serveWorksMedia(req, res, url.searchParams);

  // 业务库那一步要在 Supabase 里执行的 SQL（docs/ 下那几份，按站填好占位）：纯文字，只认列出来的文件名
  if (pathname.startsWith('/api/connect/sql/') && req.method === 'GET') {
    try {
      const text = sqlText(pathname.slice('/api/connect/sql/'.length), Object.fromEntries(url.searchParams));
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
      return res.end(text);
    } catch (e) {
      return send(res, e.status || 500, { error: e.message });
    }
  }

  for (const [method, re, handler] of routes) {
    const m = pathname.match(re);
    if (!m || method !== req.method) continue;
    try {
      const body = method === 'GET' ? null : await readJson(req);
      return send(res, 200, await handler({ m, q: url.searchParams, body }));
    } catch (e) {
      const status = e.status || (e.code === 'ENOENT' ? 404 : e.message?.startsWith('bad id') ? 400 : 500);
      if (status >= 500) log(`error ${req.method} ${pathname}: ${e.stack || e}`);
      return send(res, status, { error: e.message });
    }
  }

  if (req.method !== 'GET') return send(res, 404, { error: 'not found' });
  // 粘贴来的 SVG 里可能带脚本：附件一律放进沙箱
  if (pathname.startsWith('/assets/')) return serveFile(res, dirs.assets, pathname.slice('/assets/'.length), { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" });
  // 3D 查看器（public/vendor/model-viewer.min.js）要的两处：connect-src 的 blob: data:，读模型里嵌的贴图、页面换好格式的模型；
  // script-src 的 'wasm-unsafe-eval'，解 meshopt / zstd 压过的模型（解码器是内嵌的 WebAssembly）。只许编译 WebAssembly，不放开 eval
  const csp = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' blob: data:; base-uri 'none'; form-action 'none'";
  return serveFile(res, PUBLIC, pathname === '/' ? 'index.html' : pathname.slice(1), { 'Content-Security-Policy': csp });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log(`jr-agent 已经在运行：http://localhost:${PORT}`);
    process.exit(0);
  }
  throw e;
});

server.listen(PORT, '127.0.0.1', () => log(`jr-agent http://localhost:${PORT}（${index.all().length} 条）`));
// 站点审查每天自动跑一遍（上次超过 20 小时、又是白天才跑），跑完页面上刷新
if (!process.env.JOT_DATA) startAuditTimer({ onDone: () => broadcast('audit') });
// 接数据：同步开始、结束时通知页面；正式用时 GSC 大约每小时、Bing 每 6 小时在后台拉一次（测试、示例里不拉）
onConnectChange(() => broadcast('connect'));
startConnectSync();
