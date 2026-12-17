// 项目动态：把一个项目的记录、做完的待办、提交、会话归成“一件事一条”，给项目页看。全部本地算，不调模型。
//
// 以前按来源各列一行，同一件事会出现三四次（记录、完成、提交），标题还常常只有提交号。现在：
// - 记录是主角：一条记录一件事，标题去掉开头的提交号和 PR 号，下面带一句摘要、上线了没有、这件事后面还等你做什么
// - jot task done 自动写的“T-0001 做完了：…”，同一件事另有正式记录时并进那条；没有才单独成一条
// - 在页面上勾完的待办（那天没有对应的记录），一天并成一行
// - 提交和会话按天放在后面。哪天没写记录，就只有它们
import { redact } from './redact.mjs';
import { addDays, localDate } from './config.mjs';
import { askLine } from './calendar.mjs';
import { capturedDate, firstLine } from './store.mjs';

const safe = (t) => redact(String(t || '')).text;
const pad2 = (n) => String(n).padStart(2, '0');
const stamp = (time) => {
  const t = typeof time === 'number' ? time : Date.parse(time);
  return Number.isFinite(t) ? t : 0;
};
const hm = (t) => (t ? `${pad2(new Date(t).getHours())}:${pad2(new Date(t).getMinutes())}` : '');
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

// ---------- 上线了没有 ----------

const NOT_LIVE = /(?:未|没有?|尚未|还没有?|暂不|并未|待|等待?|不)(?:正式|实际|真正|真的)?(?:(?:提交|推送|验收)[、，或和及]?(?:未|没有?)?)?(?:合并|上线|发布|部署|推送(?!通知|消息))(?!索引|收录)(?:[、，或和及并]?(?:上线|发布|部署|推送))*|(?:只|仅)(?:在|限)?(?:本地|本机|预览)|本地(?:版)?(?:已?完成|做完|做好|验收)|草稿|未(?:改|动|碰|上)(?:线上|生产)(?!配置|数据|库)/;
// “未提交索引”“未提交真实生成”说的不是代码
const NOT_COMMITTED = /(?:未|没有?|尚未|还没有?|待)提交(?!索引|收录|生成|付费|真实|IndexNow|支付|表单|任务|订单|任何|新)/;
const LIVE = /上线|(?:合并|推送)(?:并|后)?(?:已)?(?:发布|部署)|已(?:正式)?(?:发布|部署)|生产(?:环境)?(?:部署)?(?:已|验收|核验|核对|实测)?(?:成功|完成|通过|就绪|ready)|线上(?:已|核对|核验|验证|实测|验收|复核)/i;
// 说的是以后的事或条件，不是已经上线
const MAYBE = /上线(?:前|后|时|要|再|以后|之后)|(?:是否|能否|决定|批准后?|同意后?|准备|可以|等|再|后)(?:再)?上线|[“"「]上线[”"」]/g;
// 正文里话多，顺口提到“上线”“未提交”的不少，只认说死了的
const LIVE_BODY = /(?:已|并)(?:正式)?上线|部署上线|合并(?:为|提交)|生产(?:环境)?(?:部署)?[^，。；\n]{0,12}(?:ready|成功|就绪)|线上(?:核对|核验|验证|实测|验收)/i;

const LOCAL_BODY = /(?:未|没有?|尚未|还没有?)(?:提交|推送)?[、，或和及]?(?:未|没有?)?(?:合并|上线|部署)|(?:改动|代码|分支)[^，。；\n]{0,6}(?:未|没有?)提交/;
// 查问题、看数据的记录不产生上线的东西，正文里的“上线”说的是别的事
const LOOKING = /排查|核查|核对|核实|调研|研究|归因|复盘|复核|对比|分析|收录/;

/** 一句话在说上线了（live）、没上线（local）、没提交（dirty），说不清是 null */
export function liveWord(s, { body = false } = {}) {
  const t = String(s || '');
  const local = (body ? LOCAL_BODY : NOT_LIVE).test(t);
  const dirty = !body && NOT_COMMITTED.test(t);
  const rest = t.replace(new RegExp(NOT_LIVE.source, 'g'), '').replace(MAYBE, '');
  const live = (body ? LIVE_BODY : LIVE).test(rest);
  if (live) return local || dirty ? null : 'live';
  return local ? 'local' : dirty ? 'dirty' : null;
}

const HEADS = '做了什么|结果和证据|结果|证据|下一步|经验|准则候选|要事候选|检查项候选';
/** 记录正文里的一段，比如“做了什么：……” */
export function section(text, name) {
  const m = String(text || '').match(new RegExp(`(?:^|\\n)\\s*${name}[：:]([\\s\\S]*?)(?=\\n\\s*(?:(?:${HEADS})[：:]|[TLR]-\\d{4})|$)`));
  return m ? m[1].trim() : '';
}

/** 标题说了算，其次摘要，都没说再看正文。只有“记录”才谈得上线没上线 */
function stateOf(e, did, proof) {
  if (e.type && e.type !== '记录') return null;
  return liveWord(e.title) || liveWord(e.summary) || (LOOKING.test(e.title || '') ? null : liveWord(`${did}\n${proof}`, { body: true }));
}

// ---------- 标题 ----------

const LEAD = /^(?:做完\s*)?(?:T-\d{4,}\s*(?:做完了)?|PR\s*#\d+(?:\s*[–\-~/、，,和及与]\s*#?\d+)*|[0-9a-f]{7,40}(?![0-9a-z]))\s*[:：]?\s*/i;
// 去掉 PR 号以后只剩“合并并上线”，就看不出说的是谁了，这种留着
const BARE = /^(?:已|合并|上线|推送|部署|提交|通过|验收|草稿|正式|的|并|和|在|与|、|，)/;
const BARE_LEN = 10;
// “2692c5d上线，关联官方X账号”：上线没有旁边有标签，标题留后半句
const DONE_LEAD = /^(?:已)?(?:合并|部署)?(?:并)?(?:上线|合并|部署)(?:了)?\s*[，：:]\s*(?=.{5})/;

/** “PR #10补导出表”→“补导出表”；“PR #9 上线，6 个功能页验收通过”→“6 个功能页验收通过” */
export function plainTitle(title) {
  const t = String(title || '').trim();
  const rest = t.replace(LEAD, '').trim().replace(DONE_LEAD, '');
  if (rest === t || rest.length < 4) return t;
  if (/^PR/i.test(t) && BARE.test(rest) && rest.length < BARE_LEN) return t;
  return rest;
}

// ---------- 一条记录 → 一件事 ----------

const AUTO = /^(T-\d{4,}) 做完了：([^\n]*)\n证据：([\s\S]*)$/;
const PR_URL = /(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/)(\d+)((?:\s*[、，,]\s*\/\d+)*)/g;

/** 提到的 PR 号。“PR #43–45”算三个，“/pull/43 、/44”也认 */
function prNumbers(s) {
  const out = new Set();
  const t = String(s || '');
  for (const m of t.matchAll(/(?:PR\s*)?#(\d{1,5})(?:\s*[–\-~]\s*#?(\d{1,5}))?/gi)) {
    const a = Number(m[1]);
    const b = Number(m[2] || m[1]);
    for (let n = a; n <= b && n - a < 20; n++) out.add(n);
  }
  for (const m of t.matchAll(/\/pull\/(\d+)((?:\s*[、，,]\s*\/\d+)*)/g)) {
    out.add(Number(m[1]));
    for (const x of m[2].matchAll(/\/(\d+)/g)) out.add(Number(x[1]));
  }
  return out;
}

const cache = new WeakMap(); // 索引里的记录没变就是同一个对象，变了会换新的

export function recordEvent(e) {
  const hit = cache.get(e);
  if (hit) return hit;
  const text = safe(e.text);
  const auto = text.match(AUTO);
  const did = section(text, '做了什么');
  const proof = auto ? auto[3].trim() : section(text, '结果和证据') || section(text, '证据');
  const t = stamp(e.captured_at);
  const title = safe(e.title || firstLine(e.text, 60) || (e.images?.length ? '图片' : '（空）'));
  const prs = new Map();
  for (const m of `${did}\n${proof}`.matchAll(PR_URL)) for (const n of [m[2], ...m[3].match(/\d+/g) || []]) prs.set(Number(n), `${m[1]}${n}`);
  const ev = {
    id: e.id,
    date: capturedDate(e),
    t,
    hm: hm(t),
    title: auto ? auto[2].trim() : plainTitle(title),
    summary: safe(e.summary) || clip((auto ? proof : did).replace(/\s+/g, ' ').trim(), 90),
    type: e.type && e.type !== '记录' ? e.type : '',
    state: stateOf(e, did, proof),
    prs: [...prs].slice(0, 3).map(([n, url]) => ({ n, url })),
    auto: auto?.[1] || null,
    main: prNumbers(`${e.title || ''}\n${did}`), // 这条主要说的是哪几个 PR
    all: prNumbers(`${e.title || ''}\n${did}\n${proof}`),
    tids: new Set(text.match(/T-\d{4,}/g) || []),
    hashes: new Set((text.match(/(?<![0-9a-z])[0-9a-f]{7,40}(?![0-9a-z])/g) || []).filter((h) => /\d/.test(h) && /[a-f]/.test(h)).map((h) => h.slice(0, 7))),
  };
  cache.set(e, ev);
  return ev;
}

const shares = (a, b) => [...a].some((x) => b.has(x));
const MERGE_MS = 6 * 3600_000;

/**
 * 一个项目从 since 到今天的动态，新的在前：
 * { days: [{ date, events, closed, commits, talks }], counts: { n, live, you } }
 *
 * events  { id, hm, title, summary, type, state, later, prs, you, agent }
 *   state：live 上线了 / local 没上线 / dirty 没提交 / null 没说。说的是写那条记录的时候
 *   later：写的时候没上线、后来同一个 PR 上线了，是哪天。没有 PR 号的对不上，所以不数“还有几件没上线”
 *   you：这件事后面还等你做的（任务卡）
 * closed  在页面上勾完的待办标题；commits { id, hm, title, zh }；talks { hm, who, ask }（ask 是你问的第一句话，agent 派出去的任务没有）
 */
export function buildFeed({ entries = [], rows = [], tasks = [], since, today = localDate(), zh = {} }) {
  const events = entries.map(recordEvent).filter((x) => x.date >= since && x.date <= today).sort((a, b) => b.t - a.t);
  const human = events.filter((x) => !x.auto);
  // 自动写的“做完了”：同一天前后另有记录说同一件事（同一个任务号或提交号），就不单独列
  const list = events.filter((x) => !x.auto || !human.some((y) => Math.abs(y.t - x.t) < MERGE_MS && (y.tids.has(x.auto) || shares(x.hashes, y.hashes))))
    .map((x) => ({ ...x, you: [], later: null }));

  // 后来上线了没有：同一个 PR，更晚的一条说上线了
  for (const x of list) {
    if (x.state !== 'local' || !x.main.size) continue;
    const up = list.filter((y) => y.t > x.t && y.state === 'live' && shares(x.main, y.all)).at(-1);
    if (up) x.later = up.date;
  }

  const days = new Map();
  const day = (date) => {
    if (!days.has(date)) days.set(date, { date, events: [], closed: [], commits: [], talks: [] });
    return days.get(date);
  };
  const byId = new Map(list.map((x) => [x.id, x]));
  const dateOf = new Map(events.map((x) => [x.id, x.date]));
  for (const t of tasks) {
    if (t.status === 'dropped') continue;
    const last = [...(t.sources || [])].reverse().find((s) => byId.has(s));
    if (t.status === 'done') {
      const date = String(t.done_at || '').slice(0, 10);
      // 关掉它的那条记录当天就在，那条里已经说了；否则是在页面上勾的
      if (date >= since && date <= today && !(t.sources || []).some((s) => dateOf.get(s) === date)) day(date).closed.push(safe(t.title));
      continue;
    }
    const x = last && byId.get(last);
    if (x && t.status !== 'proposed' && (t.executor === 'human' || t.kind === 'decide')) x.you.push({ id: t.id, text: safe(t.title), due: t.due || null });
  }

  for (const { id, date, hm: at, title, summary, type, state, later, prs, you } of list) day(date).events.push({ id, hm: at, title, summary, type, state, later, prs, you });

  const seen = new Set();
  for (const r of [...rows].sort((a, b) => stamp(b.time) - stamp(a.time))) {
    if (r.date < since || r.date > today) continue;
    const git = r.kind === 'git';
    // 同一个提交推到两个分支是两个号、标题一样；Codex 会话“新开”和“最后活动”在同一天只算一次
    const key = git ? `git:${r.date}:${r.title}` : `${r.kind}:${r.id}:${r.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const at = hm(stamp(r.time));
    if (git) day(r.date).commits.push({ id: r.id, hm: at, title: safe(r.title), zh: zh[r.id] || '' });
    else day(r.date).talks.push({ hm: at, who: r.kind, ask: askLine(safe(r.title)) || '' });
  }

  return { days: [...days.values()].sort((a, b) => b.date.localeCompare(a.date)), counts: countEvents(list) };
}

const countEvents = (list) => ({ n: list.length, live: list.filter((x) => x.state === 'live').length, you: list.filter((x) => x.you.length).length });

/** 项目列表里的一格：最近一件事（没有就给最近一次提交），和最近 7 天做了几件、上线几件 */
export function latestOf(feed, today = localDate()) {
  const since = addDays(today, -6);
  const top = feed.days.find((d) => d.events.length);
  const git = feed.days.find((d) => d.commits.length);
  return {
    event: top ? { date: top.date, ...top.events[0] } : null,
    commit: git ? { date: git.date, ...git.commits[0] } : null,
    week: countEvents(feed.days.filter((d) => d.date >= since).flatMap((d) => d.events)),
    commits: feed.days.filter((d) => d.date >= since).reduce((a, d) => a + d.commits.length, 0),
  };
}
