// 站点档案：一个站一条（域名、旧域名、代码目录、仓库、归哪个项目、接了哪些数据）。
// 放在哪见 src/connect-files.mjs：本机原来有 ~/.config/jingran/sites.json 就读它（只读，自己用编辑器改）；
// 没有就用 jr-agent 自己的 data/sites.json，“接数据”页可以加、改、删（没认得的字段原样留着）。
//
// 测试时（JOT_DATA 或 JOT_AICODING 指到临时目录）不读真实档案，除非用 JOT_SITES 明确指定。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dbSites, exists, KEYS, LEGACY, OWN, sitesSource, testMode } from './connect-files.mjs';

const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export function registryFile() {
  return sitesSource().file;
}

let cache = { file: null, mtime: 0, db: null, sites: [] };
let dbNames = { file: null, mtime: 0, map: new Map() };

/**
 * “接数据”页接了业务库的站：域名 → 取数脚本里的站名（就是域名本身）。只在用自带的取数脚本时才有，
 * 档案里没写 stats 的站就按这个对上；环境变量指定的、本机原来的脚本有自己的站名，不掺和
 */
function dbStatsNames() {
  if (process.env.JOT_SITE_STATS || (!testMode() && exists(LEGACY.siteStats))) return null;
  const file = process.env.JOT_DB_CONFIG || KEYS.db;
  let mtime;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  if (dbNames.file !== file || dbNames.mtime !== mtime) {
    const map = new Map();
    for (const [key, s] of Object.entries(dbSites(file))) {
      const d = String(s?.domain || key).toLowerCase();
      if (!map.has(d)) map.set(d, key);
    }
    dbNames = { file, mtime, map };
  }
  return dbNames;
}

/**
 * 模型在网站上的叫法：档案里的 models 是 { 库里存的模型 id: 网站上给用户看的名字 }。
 * 有的站对外换了名字（sample-2.run 把 bytedance/seedance-2-fast 叫 SAMPLE-2），库里只记服务商的 id，页面按这个对照显示
 */
function modelNames(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw)
    .filter(([k, v]) => k.length <= 120 && typeof v === 'string' && v.trim())
    .slice(0, 200)
    .map(([k, v]) => [k, v.trim().slice(0, 60)]));
}

/**
 * 支付：档案里写 "stripe" 或 ["creem","stripe"]（第一个是默认那家），"none" 是不收款。
 * 没写是 null（不知道），写了不收款是 []
 */
function payments(raw) {
  if (raw === 'none' || (Array.isArray(raw) && !raw.length)) return [];
  const list = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,，+\s]+/) : [])
    .filter((p) => typeof p === 'string').map((p) => p.trim().toLowerCase()).filter((p) => /^[a-z][a-z0-9-]{1,19}$/.test(p));
  return list.length ? [...new Set(list)].slice(0, 6) : null;
}
/** 语言：档案里写 ["en","zh"] 或者只写个数 5 */
function localeList(raw) {
  if (!Array.isArray(raw)) return null;
  const list = raw.filter((x) => typeof x === 'string' && /^[a-z]{2,3}(-[a-z0-9]{2,4})?$/i.test(x));
  return list.length ? [...new Set(list)].slice(0, 60) : null;
}
const short = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
/** IANA 时区名（Asia/Shanghai、UTC），认不得就是 null */
export function timeZone(v) {
  if (typeof v !== 'string' || !v.trim() || v.length > 60) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v.trim() });
    return v.trim();
  } catch {
    return null;
  }
}

/** 档案里的站点，读不到或格式不对就是空列表（jr-agent 照旧按文件夹名认） */
export function registrySites() {
  const file = registryFile();
  if (!file) return [];
  let mtime;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    return [];
  }
  const names = dbStatsNames();
  const db = names ? `${names.file}:${names.mtime}` : null;
  if (cache.file === file && cache.mtime === mtime && cache.db === db) return cache.sites;
  const statsOf = (s, domain) => {
    if (typeof s.stats === 'string' && s.stats) return s.stats;
    if (!names) return null;
    return [domain, ...(Array.isArray(s.aliases) ? s.aliases : [])].map((d) => names.map.get(String(d).toLowerCase())).find(Boolean) || null;
  };
  let sites = [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    sites = (Array.isArray(raw.sites) ? raw.sites : [])
      .filter((s) => s && typeof s.domain === 'string' && DOMAIN.test(s.domain.toLowerCase()))
      .map((s) => ({
        domain: s.domain.toLowerCase(),
        status: s.status === 'paused' ? 'paused' : 'live',
        project: typeof s.project === 'string' && s.project ? s.project : null,
        aliases: (Array.isArray(s.aliases) ? s.aliases : []).filter((a) => typeof a === 'string' && DOMAIN.test(a.toLowerCase())).map((a) => a.toLowerCase()),
        dir: typeof s.dir === 'string' && path.isAbsolute(s.dir) ? s.dir : null,
        stats: statsOf(s, s.domain.toLowerCase()),
        models: modelNames(s.models),
        // 标签：经验卡挑“同类站”按这个对（src/lessons.mjs），全景页标题下面也写着。没写的看 jot sites 的建议
        template: short(s.template, 40),
        payment: payments(s.payment),
        locales: localeList(s.locales),
        localeCount: Number.isInteger(s.locales) && s.locales > 0 && s.locales < 200 ? s.locales : null,
        category: short(s.category, 20),
        // 站点审查（src/audit.mjs）要核对的几样：仓库、GSC 资源和服务账号的权限、有没有加进 Plausible
        repo: short(s.repo, 120),
        gsc: short(s.gsc, 120),
        gscAccess: short(s.gscAccess, 40),
        plausible: typeof s.plausible === 'boolean' ? s.plausible : null,
        // 站点的时区：访客统计按它算“今天”“昨天”，要和 Plausible 里这个站设的时区一样。没写就用 Plausible 那边的默认
        timezone: timeZone(s.timezone),
      }));
  } catch {
    sites = [];
  }
  cache = { file, mtime, db, sites };
  return sites;
}

/** 业务数据的站名（脚本里的键，如 sample-2）→ 它的模型叫法；不传就是所有配了叫法的站 */
export function statsModelNames(stats) {
  const all = Object.fromEntries(registrySites().filter((s) => s.stats && Object.keys(s.models).length).map((s) => [s.stats, s.models]));
  return stats === undefined ? all : all[stats] || {};
}

/** 按域名（或旧域名）找档案里的那一条，找不到是 null */
export function registrySite(domain) {
  const d = String(domain || '').toLowerCase().replace(/^www\./, '');
  return registrySites().find((s) => s.domain === d || s.aliases.includes(d)) || null;
}

// ---------- 改档案：只改 jr-agent 自己的 data/sites.json ----------
// 只动页面上那几个字段（域名、项目、代码文件夹、模板、时区），手写的别的字段原样留着。

/** 档案在哪、能不能在页面上改：环境变量指定的、本机原来的都只读 */
export function registryInfo() {
  const src = sitesSource();
  return { file: src.file || OWN.sites, from: src.from, writable: src.from === 'own' };
}

const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
const CONTROL = /[\u0000-\u001f\u007f]/;
export const TEMPLATES = ['shipany', 'mksaas', 'other'];
const family = (t) => (/shipany/i.test(t || '') ? 'shipany' : /mksaas/i.test(t || '') ? 'mksaas' : t ? 'other' : '');

/** 填的域名：去掉 https://、路径、端口、www.，转小写；不像域名就是 null */
export function normalizeDomain(raw) {
  const d = String(raw ?? '').trim().toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  return d.length <= 100 && DOMAIN.test(d) ? d : null;
}

function writableFile() {
  const info = registryInfo();
  if (info.writable) return info.file;
  throw fail(info.from === 'legacy'
    ? `站点档案用的是本机原来的 ${info.file.replace(os.homedir(), '~')}，这里不改，用编辑器打开它改`
    : '站点档案是用环境变量 JOT_SITES 指定的，这里不改', 409);
}

function readRaw(file) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return { sites: [] };
    throw fail(`站点档案读不出来（${file.replace(os.homedir(), '~')}），先修好或挪走再改`, 409);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail('站点档案的格式不对，最外层要是 { "sites": [...] }', 409);
  if (!Array.isArray(raw.sites)) raw.sites = [];
  return raw;
}

function writeRaw(file, raw) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`);
  fs.renameSync(tmp, file);
  cache = { file: null, mtime: 0, db: null, sites: [] };
}

const indexOf = (raw, domain) => raw.sites.findIndex((s) => s && typeof s.domain === 'string' && s.domain.toLowerCase().replace(/^www\./, '') === domain);
const setOrDrop = (o, k, v) => {
  if (v === null || v === undefined || v === '') delete o[k];
  else o[k] = v;
};

/** 检查页面上填的几项，返回整理好的值；不对就抛 400，说清怎么写 */
function cleanInput(input) {
  const domain = normalizeDomain(input.domain);
  if (!domain) throw fail('域名不对：写成 example.com 这样');
  const project = String(input.project ?? '').trim();
  if (project.length > 60 || CONTROL.test(project)) throw fail('项目名太长了，60 个字以内');
  let dir = String(input.dir ?? '').trim();
  if (dir) {
    dir = dir.replace(/^~(?=$|[/\\])/, os.homedir());
    if (!path.isAbsolute(dir) || dir.length > 300 || CONTROL.test(dir)) throw fail('代码文件夹要写完整路径，比如 ~/code/example.com');
    dir = path.normalize(dir).replace(/[/\\]+$/, '') || dir;
  }
  const template = String(input.template ?? '').trim().toLowerCase();
  if (template && !TEMPLATES.includes(template)) throw fail(`模板只能选：${TEMPLATES.join('、')}`);
  const tz = String(input.timezone ?? '').trim();
  if (tz && !timeZone(tz)) throw fail('时区不对：写成 Asia/Shanghai、America/New_York、UTC 这样');
  return { domain, project, dir, template, timezone: tz };
}

/**
 * 加一个站，或改一个站（orig 是改之前的域名）。返回改完的那条和提醒（比如代码文件夹不存在）
 */
export function saveSite(input = {}, { orig } = {}) {
  const file = writableFile();
  const v = cleanInput(input);
  const raw = readRaw(file);
  const from = orig ? normalizeDomain(orig) : null;
  const at = from ? indexOf(raw, from) : -1;
  if (from && at < 0) throw fail('档案里没有这个站了，刷新一下再改', 404);
  const dup = indexOf(raw, v.domain);
  if (dup >= 0 && dup !== at) throw fail(`${v.domain} 已经在档案里了`, 409);
  const entry = at >= 0 ? { ...raw.sites[at] } : { domain: v.domain, status: 'live' };
  entry.domain = v.domain;
  setOrDrop(entry, 'project', v.project);
  setOrDrop(entry, 'dir', v.dir);
  // 原来写的是 shipany-two 这种细分写法、选的还是同一家，就留原来的
  if (!v.template) delete entry.template;
  else if (family(entry.template) !== v.template) entry.template = v.template;
  setOrDrop(entry, 'timezone', v.timezone);
  if (at >= 0) raw.sites[at] = entry;
  else raw.sites.push(entry);
  writeRaw(file, raw);
  const warnings = [];
  if (v.dir && !fs.existsSync(v.dir)) warnings.push('这个代码文件夹现在不存在，先存着，建好了项目页就能找到');
  return { site: registrySite(v.domain), warnings };
}

/** 从档案里删掉一个站（只删档案里这一条，归档和别的数据不动） */
export function removeSite(domain) {
  const file = writableFile();
  const d = normalizeDomain(domain);
  const raw = readRaw(file);
  const at = d ? indexOf(raw, d) : -1;
  if (at < 0) throw fail('档案里没有这个站', 404);
  raw.sites.splice(at, 1);
  writeRaw(file, raw);
  return { removed: d };
}

/**
 * 试连 GSC 时顺手补上的字段（gsc、gscAccess）。只改 jr-agent 自己的档案，别处的档案不动；
 * 没变就不写。返回改了几个站
 */
export function fillSiteFields(updates) {
  if (!registryInfo().writable) return 0;
  const file = registryInfo().file;
  let raw;
  try {
    raw = readRaw(file);
  } catch {
    return 0;
  }
  let changed = 0;
  for (const [domain, fields] of Object.entries(updates || {})) {
    const at = indexOf(raw, domain);
    if (at < 0) continue;
    const entry = raw.sites[at];
    let touched = false;
    for (const [k, v] of Object.entries(fields)) {
      if (typeof v === 'string' && v && entry[k] !== v) {
        entry[k] = v;
        touched = true;
      }
    }
    if (touched) changed++;
  }
  if (changed) writeRaw(file, raw);
  return changed;
}

// ---------- 认站名 ----------
// 对话里写的站名常常不规整：“demo 3d”“acme3 run”“demobanana-2”“Seedreamdemo 5.5”。
// 比较时两边都去掉空格、点、横线、下划线，只比字母数字（汉字留着，不会和站名撞上）。
export const compactName = (s) => String(s || '').toLowerCase().replace(/[\s._\-·]+/g, '');

// 太常见、会误认的词：不拿来认站（含这些词的站名照样认得出，只是单独一个 hello 不算）。
// 常见的模型名也算（Google 的 Nano Banana），问提示词时常提到，不当站名；带版本号、后缀的站名照样认得出
const NAME_SKIP = new Set(['hello', 'nano', 'nano banana', 'image', 'video', 'test', 'auto', 'agent', 'app', 'ai'].map(compactName));

/** 一个站能被哪些词认出来：域名、去掉后缀的域名、旧域名、项目名、业务数据名。w 越大越具体 */
function siteKeys(s) {
  const keys = new Map();
  const add = (k, w) => {
    k = compactName(k);
    if (k.length >= 4 && !NAME_SKIP.has(k) && (keys.get(k) || 0) < w) keys.set(k, w);
  };
  for (const d of [s.domain, ...s.aliases]) {
    add(d, 3);
    add(d.replace(/\.[a-z]+$/, ''), 2); // demo3d.ai → demo3d
  }
  if (s.stats) add(s.stats, 2);
  if (s.project) add(s.project, 1); // 一个项目可能有几个站，项目名最不具体
  return keys;
}

/**
 * 一段话里提到了档案里的哪些站，按出现的先后。
 * 同一处对上好几个站时留最具体的（域名比项目名具体）：项目 demobanana-2 下有 demobanana-2.com 和
 * demobanana25.app，写“demobanana-2”只算前一个；对得一样具体的都留着。
 */
export function sitesIn(text) {
  const q = compactName(text);
  if (q.length < 4) return [];
  const hits = [];
  for (const s of registrySites()) {
    let best = null;
    for (const [k, w] of siteKeys(s)) {
      const at = q.indexOf(k);
      if (at >= 0 && (!best || k.length > best.len || (k.length === best.len && w > best.w))) best = { at, len: k.length, w };
    }
    if (best) hits.push({ s, ...best });
  }
  const covers = (a, b) => a.at <= b.at && a.at + a.len >= b.at + b.len && (a.len > b.len || a.w > b.w);
  return hits
    .filter((h) => !hits.some((o) => o !== h && covers(o, h)))
    .sort((a, b) => a.at - b.at || b.len - a.len)
    .map((h) => h.s);
}
