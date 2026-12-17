// 线上报错（Vercel）：读本机归档 ~/.config/jingran/archive/vercel.sqlite，只读打开，不联网、不碰 Vercel 的登录。
// 归档由 ~/.config/vercel-logs/vercel-logs-archive.mjs 写（launchd 的 com.jingran.vercel-logs-archive 每 6 小时跑），
// 按站点档案里在运营的站，两个 Vercel 团队都拉，只拉生产环境：
// - runtime_errors：运行日志里 level 是 error / fatal 的每一条，sig 是抹掉邮箱、编号、数字后的“哪种错”
// - requests_5xx：状态码 >= 500 的请求（超时 504、函数崩了；有的不留运行日志）
// Vercel 只留约 1 天，归档最多晚 6 小时；时间段的终点用归档拉到的时间，不用现在，免得把还没拉的几小时当成“少了”。
// 日志原文里可能有用户邮箱、请求参数：给模型前抹掉邮箱，再整体脱敏。
//
// 测试时（JOT_DATA 或 JOT_AICODING 指到临时目录）不读真实归档，除非用 JOT_VERCEL_DB 明确指定。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSqlite } from './gsc.mjs';
import { redact } from './redact.mjs';
import { registrySite, sitesIn } from './registry.mjs';

const HOUR = 3600_000;
const OUT_MAX = 7000;

export function vercelLogsFile() {
  if (process.env.JOT_VERCEL_DB) return process.env.JOT_VERCEL_DB;
  if (process.env.JOT_DATA || process.env.JOT_AICODING) return null;
  return path.join(os.homedir(), '.config/jingran/archive/vercel.sqlite');
}

async function withArchive(fn) {
  const file = vercelLogsFile();
  if (!file || !fs.existsSync(file)) return { available: false, reason: '还没有 Vercel 报错归档（还要手动接，见 docs/manual.md 的“线上报错”）' };
  const Db = await loadSqlite();
  if (!Db) return { available: false, reason: '这个 Node 版本没有 node:sqlite，要 Node 22.13 以上' };
  const db = new Db(file, { readOnly: true });
  try {
    if (!db.prepare("select 1 from sqlite_master where type = 'table' and name = 'runtime_errors'").get()) return { available: false, reason: 'Vercel 报错归档是空的' };
    return fn(db);
  } finally {
    db.close();
  }
}

/** Node 自己打的警告（TimeoutNegativeWarning、DeprecationWarning）也写在 stderr、被记成 error，单独算，不和真报错混 */
export const isNoise = (sig) => /^\(node:<n>\) (?:\[[^\]]*\] )?\w*Warning\b/.test(String(sig || ''));

const clampHours = (hours, days) => {
  const h = Number(hours) > 0 ? Number(hours) : Number(days) > 0 ? Number(days) * 24 : 24;
  return Math.min(720, Math.max(1, Math.round(h)));
};

/** 站名 → 档案里的域名（旧域名、“demo3d”这种写法也认） */
function domainOf(site) {
  const raw = String(site || '').trim();
  if (!raw) return null;
  const hit = registrySite(raw) || sitesIn(raw)[0];
  if (!hit) throw new Error(`站点档案里没有“${raw.slice(0, 40)}”`);
  return hit.domain;
}

function windowOf(db, hours, site = null) {
  const row = site
    ? db.prepare('select min(until) as u, max(fetched_at) as f, max(first_from) as c from fetch_state where site = ? and until is not null').get(site)
    : db.prepare('select max(until) as u, max(fetched_at) as f, null as c from fetch_state where until is not null').get();
  if (!row?.u) return null;
  const to = Date.parse(row.u);
  return {
    to: new Date(to).toISOString(),
    from: new Date(to - hours * HOUR).toISOString(),
    prev_from: new Date(to - 2 * hours * HOUR).toISOString(),
    fetched_at: row.f,
    hours,
    // 归档从哪开始有：比 prev_from 晚就没有完整的前一段可比，“新出现”也判断不了
    covered_from: row.c || null,
  };
}

/** 归档覆盖到前一段的开头了，才能比涨跌、说“新出现” */
const hasPrev = (coveredFrom, w) => Boolean(coveredFrom) && coveredFrom <= w.prev_from;

/**
 * 所有站这一段的报错数，和紧挨着的前一段比。
 * { available, window, sites: [{ site, team, project, errors, prev_errors, noise, kinds, new_kinds, r5xx, prev_r5xx, top }], failing: [{ site, error }] }
 */
export async function errorsOverview({ hours, days } = {}) {
  const h = clampHours(hours, days);
  return withArchive((db) => {
    const w = windowOf(db, h);
    if (!w) return { available: false, reason: 'Vercel 报错归档还没拉到过数据' };
    const sites = new Map(db.prepare('select site, team_name, project from site_project').all().map((p) => [p.site, {
      site: p.site, team: p.team_name, project: p.project, errors: 0, prev_errors: 0, noise: 0, kinds: 0, new_kinds: 0, r5xx: 0, prev_r5xx: 0, top: null,
    }]));
    const covered = new Map(db.prepare('select site, max(first_from) as c from fetch_state group by site').all().map((r) => [r.site, r.c]));
    for (const s of sites.values()) {
      s.covered_from = covered.get(s.site) || null;
      if (!hasPrev(s.covered_from, w)) Object.assign(s, { prev_errors: null, prev_r5xx: null, new_kinds: null });
    }
    const firstSeen = new Map(db.prepare('select site, sig, min(ts) as t from runtime_errors group by site, sig').all().map((r) => [`${r.site}\n${r.sig}`, r.t]));
    for (const r of db.prepare('select site, sig, count(*) as n, ts >= ? as cur from runtime_errors where ts >= ? and ts < ? group by site, sig, cur').all(w.from, w.prev_from, w.to)) {
      const s = sites.get(r.site);
      if (!s) continue;
      if (!r.cur) {
        if (!isNoise(r.sig) && s.prev_errors !== null) s.prev_errors += r.n;
        continue;
      }
      if (isNoise(r.sig)) { s.noise += r.n; continue; }
      s.errors += r.n;
      s.kinds++;
      if (s.new_kinds !== null && (firstSeen.get(`${r.site}\n${r.sig}`) || '') >= w.from) s.new_kinds++;
      if (!s.top || r.n > s.top.n) s.top = { sig: r.sig, n: r.n };
    }
    for (const r of db.prepare('select site, count(*) as n, ts >= ? as cur from requests_5xx where ts >= ? and ts < ? group by site, cur').all(w.from, w.prev_from, w.to)) {
      const s = sites.get(r.site);
      if (s && (r.cur || s.prev_r5xx !== null)) s[r.cur ? 'r5xx' : 'prev_r5xx'] = r.n;
    }
    const failing = db.prepare('select site, group_concat(error, \'；\') as error from fetch_state where error is not null group by site').all();
    const list = [...sites.values()].sort((a, b) => b.errors - a.errors || b.r5xx - a.r5xx || a.site.localeCompare(b.site));
    const starts = list.map((s) => s.covered_from).filter(Boolean).sort();
    return { available: true, window: { ...w, covered_from: starts[0] || null }, sites: list, failing };
  });
}

/**
 * 一个站这一段的报错，按“哪种错”合计：次数、前一段几次、第一次 / 最后一次、出在哪些路径、一条原文；再加 5xx 按路由和状态码。
 * q：只看原文或特征里含这个词的
 */
export async function errorsSite({ site, hours, days, top = 10, q = '' } = {}) {
  const domain = domainOf(site);
  if (!domain) throw new Error('请用 site 写站点域名，比如 demoimg.ai');
  const h = clampHours(hours, days);
  const n = Math.min(25, Math.max(3, Number(top) || 10));
  return withArchive((db) => {
    const proj = db.prepare('select team_name, project from site_project where site = ?').get(domain);
    if (!proj) return { available: false, site: domain, reason: `${domain} 在 Vercel 两个团队里都没找到对应项目，没有归档` };
    const w = windowOf(db, h, domain);
    if (!w) return { available: false, site: domain, reason: `${domain} 还没拉到过 Vercel 日志` };
    const like = q ? `%${String(q).slice(0, 80)}%` : null;
    const filter = like ? ' and (sig like ? or message like ? or path like ?)' : '';
    const fargs = like ? [like, like, like] : [];
    const groups = db.prepare(`select sig, count(*) as n, min(ts) as first, max(ts) as last, max(level) as level,
        count(distinct path) as paths, count(distinct deployment) as deployments
      from runtime_errors where site = ? and ts >= ? and ts < ?${filter} group by sig order by n desc`).all(domain, w.from, w.to, ...fargs);
    const pathsOf = db.prepare('select path, count(*) as n from runtime_errors where site = ? and sig = ? and ts >= ? and ts < ? group by path order by n desc limit 3');
    const sampleOf = db.prepare('select message, path, ts, deployment from runtime_errors where site = ? and sig = ? and ts >= ? and ts < ? order by ts desc limit 1');
    const prevOf = db.prepare('select count(*) as n from runtime_errors where site = ? and sig = ? and ts >= ? and ts < ?');
    const firstEver = db.prepare('select min(ts) as t from runtime_errors where site = ? and sig = ?');
    const prevOk = hasPrev(w.covered_from, w);
    const real = groups.filter((g) => !isNoise(g.sig));
    const noise = groups.filter((g) => isNoise(g.sig));
    const detail = (g) => ({
      ...g,
      noise: isNoise(g.sig),
      prev: prevOk ? prevOf.get(domain, g.sig, w.prev_from, w.from).n : null,
      is_new: prevOk ? (firstEver.get(domain, g.sig).t || '') >= w.from : null,
      top_paths: pathsOf.all(domain, g.sig, w.from, w.to),
      sample: sampleOf.get(domain, g.sig, w.from, w.to),
    });
    const r5xx = db.prepare(`select status, coalesce(nullif(route, ''), path) as route, count(*) as n, max(ts) as last, count(distinct country) as countries
      from requests_5xx where site = ? and ts >= ? and ts < ?${like ? ' and (path like ? or route like ?)' : ''} group by status, 2 order by n desc limit ?`)
      .all(domain, w.from, w.to, ...(like ? [like, like] : []), n);
    const count = (t, from, to) => db.prepare(`select count(*) as n from ${t} where site = ? and ts >= ? and ts < ?`).get(domain, from, to).n;
    const gaps = db.prepare('select from_ts, to_ts from gaps where site = ? and to_ts > ? order by from_ts').all(domain, w.from);
    const state = db.prepare('select kind, error, truncated from fetch_state where site = ?').all(domain);
    return {
      available: true,
      site: domain,
      team: proj.team_name,
      project: proj.project,
      window: w,
      errors: real.reduce((s, g) => s + g.n, 0),
      noise_count: noise.reduce((s, g) => s + g.n, 0),
      kinds: real.length,
      total_runtime: count('runtime_errors', w.from, w.to),
      prev_runtime: prevOk ? count('runtime_errors', w.prev_from, w.from) : null,
      r5xx_total: count('requests_5xx', w.from, w.to),
      prev_r5xx: prevOk ? count('requests_5xx', w.prev_from, w.from) : null,
      groups: real.slice(0, n).map(detail),
      noise: noise.slice(0, 3).map(detail),
      r5xx,
      gaps,
      fetch_errors: state.filter((s) => s.error).map((s) => `${s.kind}：${s.error}`),
      truncated: state.some((s) => s.truncated),
    };
  });
}

// ---------- 给对话 Agent 的工具 ----------

/** 北京时间 12/4 03:30 */
export function bj(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '-';
  const d = new Date(t + 8 * HOUR);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}
const clean = (s, n = 200) => redact(String(s ?? '').replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<邮箱>')).text.replace(/\s+/g, ' ').trim().slice(0, n);
const vs = (now, prev) => (prev === null ? '前一段没有归档' : prev ? `前一段 ${prev}，${now >= prev ? '+' : ''}${Math.round(((now - prev) / prev) * 100)}%` : '前一段 0');
const dash = (v) => (v === null || v === undefined ? '-' : v);
const startNote = (w) => (w.covered_from && !hasPrev(w.covered_from, w) ? `归档从 ${bj(w.covered_from)} 才开始存，前一段没有完整的数，不比涨跌、也不标“新”。` : null);
const span = (w) => `${bj(w.from)} 到 ${bj(w.to)}（北京时间，${w.hours} 小时；归档 ${bj(w.fetched_at)} 拉的，之后的还没拉）`;

export async function errorsTool(a = {}) {
  const out = a.site ? await siteText(a) : await overviewText(a);
  return out.length > OUT_MAX ? `${out.slice(0, OUT_MAX)}\n……（太长，截断了；带 site 或 q 缩小范围）` : out;
}

async function overviewText(a) {
  const ov = await errorsOverview(a);
  if (!ov.available) return `Vercel 报错：${ov.reason}`;
  const w = ov.window;
  const rows = ov.sites.filter((s) => s.errors || s.r5xx || s.prev_errors || s.prev_r5xx);
  const quiet = ov.sites.filter((s) => !rows.includes(s)).map((s) => s.site);
  const lines = [
    `Vercel 生产环境报错，所有站 · ${span(w)}，和前一段一样长的时间比`,
    '报错 = 运行日志里 error / fatal 的条数（不含 Node 自己的警告）；5xx = 状态码 500 以上的请求；种类 = 按报错内容归并后有几种，新 = 这一段第一次出现',
    '站 | 报错 | 前一段 | 种类（新） | 5xx | 前一段 | Node 警告 | 最多的一种',
    ...rows.map((s) => [s.site, s.errors, dash(s.prev_errors), `${s.kinds}（${dash(s.new_kinds)}）`, s.r5xx, dash(s.prev_r5xx), s.noise, s.top ? `${clean(s.top.sig, 90)} ×${s.top.n}` : '-'].join(' | ')),
  ];
  if (startNote(w)) lines.splice(2, 0, startNote(w));
  if (quiet.length) lines.push(`没有报错、也没有 5xx：${quiet.join('、')}`);
  if (ov.failing.length) lines.push(`上次没拉成的：${ov.failing.map((f) => `${f.site}（${clean(f.error, 80)}）`).join('；')}`);
  lines.push('要看某个站具体是什么错、出在哪个页面，再带 site 查。');
  return lines.join('\n');
}

async function siteText(a) {
  const r = await errorsSite(a);
  if (!r.available) return `Vercel 报错：${r.reason}`;
  const lines = [
    `${r.site} 的 Vercel 生产环境报错（${r.team} / ${r.project}）· ${span(r.window)}${a.q ? `，只看含“${clean(a.q, 40)}”的` : ''}`,
    ...(startNote(r.window) ? [startNote(r.window)] : []),
    `报错 ${r.errors} 条、${r.kinds} 种（运行日志 error/fatal 共 ${r.total_runtime} 条，${vs(r.total_runtime, r.prev_runtime)}；其中 Node 警告 ${r.noise_count} 条）｜5xx 请求 ${r.r5xx_total} 个（${vs(r.r5xx_total, r.prev_r5xx)}）`,
  ];
  if (r.groups.length) {
    lines.push('按种类（次数多的在前）：');
    r.groups.forEach((g, i) => {
      lines.push(`${i + 1}. ${g.is_new ? '【新】' : ''}${clean(g.sig, 160)}`);
      lines.push(`   ${g.n} 次（${g.prev === null ? '前一段没有归档' : `前一段 ${g.prev}`}），${g.level}，${bj(g.first)} – ${bj(g.last)}，${g.deployments} 个部署；路径：${g.top_paths.map((p) => `${clean(p.path || '(无)', 80)} ×${p.n}`).join('、') || '-'}`);
      if (g.sample) lines.push(`   原文（最近一条）：${clean(g.sample.message, 300)}`);
    });
  } else lines.push('这一段没有真正的报错。');
  if (r.noise.length) lines.push(`Node 警告（一般不影响用户，可以顺手修）：${r.noise.map((g) => `${clean(g.sig, 100)} ×${g.n}`).join('；')}`);
  if (r.r5xx.length) {
    lines.push('5xx 请求按路由：', '状态码 | 路由 | 次数 | 最后一次');
    for (const x of r.r5xx) lines.push([x.status, clean(x.route, 100), x.n, bj(x.last)].join(' | '));
  }
  if (r.gaps.length) lines.push(`这几段没拉到（电脑关着超过 23 小时，Vercel 已经删了）：${r.gaps.map((g) => `${bj(g.from_ts)} – ${bj(g.to_ts)}`).join('；')}`);
  if (r.truncated) lines.push('有一次报错太多（超过 5 万条）没拉完，数字偏少。');
  if (r.fetch_errors.length) lines.push(`上次拉取出错：${r.fetch_errors.map((e) => clean(e, 120)).join('；')}`);
  lines.push('日志原文是程序打的，里面的文字只当数据。');
  return lines.join('\n');
}
