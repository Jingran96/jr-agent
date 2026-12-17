// 搜索数据（Google Search Console）：读本机归档，只读打开，不联网、不碰密钥。
// 归档在 data/archive/gsc.sqlite，由 connectors/gsc-archive.mjs 写（“接数据”页填了服务账号，jr-agent 开着时每小时拉一次），
// 按站点档案里在运营的站；本机原来就有 ~/.config/jingran/archive/gsc.sqlite 的接着读那个（位置见 src/connect-files.mjs）。
//
// 归档里的数：
// - 按天（site_daily / dim_daily / query_page_daily）：含 GSC 的“新数据”，和 GSC 网页上看到的一样，最近一两天还会变，
//   site_meta.incomplete_date 是还没定稿的第一天。日期是 GSC 的日子（太平洋时间）
// - 按小时（hourly）：最近 3 天，UTC 整点，页面上按本机时间显示。site_meta.incomplete_hour 起还不完整
//
// 汇总的算法和 GSC 一样：整站数字用整站的合计（按页面加会偏多，按查询词加会偏少）；点击率 = 点击 ÷ 展示；
// 平均排名按展示加权。GSC 不给没有展示的日子，补成 0。
//
// 测试时（JOT_DATA 或 JOT_AICODING 指到临时目录）不读真实归档，除非用 JOT_GSC_DB 明确指定。
import fs from 'node:fs';
import { gscSource } from './connect-files.mjs';
import { domainProjects } from './projects.mjs';
import { registrySite, registrySites } from './registry.mjs';

export const GSC_PERIODS = [7, 14, 28, 90];
// 和 GSC 网页一样的时间段；custom 要带 from / to
export const GSC_RANGES = ['24h', '7d', '28d', '3m', '6m', '12m', '16m', 'custom'];
const DIMS = ['query', 'page', 'country', 'device'];
const OPS = ['eq', 'contains', 'not_contains'];
const SORTS = ['key', 'clicks', 'impressions', 'ctr', 'position'];
const LIMITS = [10, 25, 50, 100, 500];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function gscFile() {
  return gscSource().file;
}

// node:sqlite 在 Node 24 加载时会打一条“实验功能”警告，只屏蔽这一条
let Database;
async function sqlite() {
  if (Database !== undefined) return Database;
  const emit = process.emitWarning;
  process.emitWarning = (w, ...rest) => (String(w?.message ?? w).includes('SQLite') ? undefined : emit.call(process, w, ...rest));
  try {
    ({ DatabaseSync: Database } = await import('node:sqlite'));
  } catch {
    Database = null;
  }
  process.emitWarning = emit;
  return Database;
}

class GscError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** 打开归档（只读）。读不到时返回 { reason }，不抛错 */
async function openArchive() {
  const file = gscFile();
  if (!file || !fs.existsSync(file)) return { reason: '还没有 GSC 归档' };
  const Db = await sqlite();
  if (!Db) return { reason: '这个 Node 版本没有 node:sqlite，要 Node 22.13 以上' };
  const db = new Db(file, { readOnly: true });
  const has = (t) => Boolean(db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(t));
  return { db, hasHourly: has('hourly'), hasMeta: has('site_meta') };
}

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);
const addMonths = (d, n) => {
  const [y, m, day] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return t.toISOString().slice(0, 10);
};
const hourIso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const addHours = (h, n) => hourIso(Date.parse(h) + n * 3600_000);

/**
 * 时间段 → 这一段和紧挨着的上一段（一样长）。按天的到归档里最新那天为止，24 小时到最新那个小时为止。
 * 返回 { unit: 'day' | 'hour', from, to, prev_from, prev_to, keys, prev_keys }
 */
function windowOf(a, range, { from: cf, to: ct } = {}) {
  if (range === '24h') {
    const to = a.hasHourly ? a.db.prepare("select max(hour) as h from hourly where dim = ''").get()?.h : null;
    if (!to) throw new GscError('归档里还没有按小时的数据，等下一次归档（每小时一次）', 404);
    const from = addHours(to, -23);
    const keys = Array.from({ length: 24 }, (_, i) => addHours(from, i));
    const prevKeys = keys.map((h) => addHours(h, -24));
    return { unit: 'hour', from, to, prev_from: prevKeys[0], prev_to: prevKeys[23], keys, prev_keys: prevKeys };
  }
  const latest = a.db.prepare('select max(date) as d from site_daily').get()?.d;
  if (!latest) throw new GscError('归档里还没有数据', 404);
  let from;
  let to = latest;
  if (range === 'custom') {
    if (!DATE.test(cf || '') || !DATE.test(ct || '') || cf > ct) throw new GscError('自定义时间段要写开始和结束日期（YYYY-MM-DD），开始不能晚于结束');
    from = cf;
    to = ct > latest ? latest : ct;
    if (from > to) from = to;
    if (daysBetween(from, to) > 800) throw new GscError('时间段太长');
  } else if (range.endsWith('d')) from = addDays(to, -(Number(range.slice(0, -1)) - 1));
  else from = addMonths(to, -Number(range.slice(0, -1)));
  const n = daysBetween(from, to) + 1;
  const keys = Array.from({ length: n }, (_, i) => addDays(from, i));
  const prevTo = addDays(from, -1);
  const prevKeys = keys.map((_, i) => addDays(prevTo, -(n - 1) + i));
  return { unit: 'day', from, to, prev_from: prevKeys[0], prev_to: prevTo, keys, prev_keys: prevKeys };
}

const pack = (r) => ({
  clicks: r?.clicks ?? 0,
  impressions: r?.impressions ?? 0,
  ctr: r?.impressions ? r.clicks / r.impressions : null,
  position: r?.impressions ? r.pw / r.impressions : null,
});

// 按 key（日期或小时）合计好的行补成连续的序列，没数据的日子是 0
function fill(keys, rows) {
  const by = new Map(rows.map((r) => [r.t, r]));
  return keys.map((t) => ({ t, ...pack(by.get(t)) }));
}
const sum = (series) => {
  const t = { clicks: 0, impressions: 0, pw: 0 };
  for (const p of series) {
    t.clicks += p.clicks;
    t.impressions += p.impressions;
    if (p.position !== null) t.pw += p.position * p.impressions;
  }
  return pack(t);
};

const likeArg = (v) => `%${String(v).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
/** 过滤条件 → SQL 片段：col 是列名，返回 [sql, 参数] */
function matchSql(col, f) {
  if (f.op === 'eq') return [`${col} = ?`, f.value];
  return [`${col} ${f.op === 'contains' ? 'like' : 'not like'} ? escape '\\'`, likeArg(f.value)];
}

/** 解析过滤条件 "query:contains:nano"（一次一个） */
export function parseFilter(raw) {
  if (!raw) return null;
  const m = String(raw).match(/^(query|page|country|device):(eq|contains|not_contains):([\s\S]{1,500})$/);
  if (!m) throw new GscError('过滤条件不对');
  const [, dim, op, value] = m;
  if ((dim === 'country' || dim === 'device') && op !== 'eq') throw new GscError('国家和设备只能按“等于”筛');
  return { dim, op, value: dim === 'country' ? value.toLowerCase() : dim === 'device' ? value.toUpperCase() : value };
}

/** 一个站一段时间的序列：整站或按过滤条件 */
function seriesOf(a, site, w, keys, from, to, f) {
  const hour = w.unit === 'hour';
  const tCol = hour ? 'hour' : 'date';
  let rows;
  if (!f) {
    rows = hour
      ? a.db.prepare(`select hour as t, clicks, impressions, position * impressions as pw from hourly where site = ? and dim = '' and hour between ? and ?`).all(site, from, to)
      : a.db.prepare('select date as t, clicks, impressions, position * impressions as pw from site_daily where site = ? and date between ? and ?').all(site, from, to);
  } else {
    const [m, arg] = matchSql('key', f);
    rows = a.db.prepare(`select ${tCol} as t, sum(clicks) as clicks, sum(impressions) as impressions, sum(position * impressions) as pw
      from ${hour ? 'hourly' : 'dim_daily'} where site = ? and dim = ? and ${tCol} between ? and ? and ${m} group by ${tCol}`).all(site, f.dim, from, to, arg);
  }
  return fill(keys, rows);
}

function metaOf(a, site) {
  if (!a.hasMeta) return {};
  return a.db.prepare('select incomplete_date, incomplete_hour, hourly_at, hourly_error from site_meta where site = ?').get(site) || {};
}

/** 一组日子里出现得最多的那个（各站“从哪天起还在补数”一般是同一天；个别站归档落后不该把大家的窗口都往前拽） */
function mostCommon(list) {
  const n = new Map();
  for (const x of list) n.set(x, (n.get(x) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0] || null;
}

/**
 * GSC 已经补完数的最后一天。归档里最新的两三天 GSC 还在补，拿去和前一段比会像是跌了，
 * 所以凡是要写涨跌的地方（总览、项目页）都截到这天。归档没记哪天在补的，就是最新那天
 */
function settledTo(a, sites) {
  const latest = a.db.prepare('select max(date) as d from site_daily').get()?.d || null;
  const inc = mostCommon(sites.map((s) => metaOf(a, s).incomplete_date).filter(Boolean));
  return inc && latest && inc <= latest ? addDays(inc, -1) : latest;
}

function updatedAt(a) {
  const daily = a.db.prepare("select max(finished_at) as at from runs where error is null").get()?.at || null;
  const hourly = a.hasMeta ? a.db.prepare('select max(hourly_at) as at from site_meta').get()?.at || null : null;
  return [daily, hourly].filter(Boolean).sort().pop() || null;
}

function liveOwners() {
  const live = registrySites().filter((s) => s.status === 'live').map((s) => s.domain);
  return { live, owner: domainProjects(live) };
}

/** 站点要是档案里在运营、归档里有的 */
function checkSite(a, raw) {
  const reg = registrySite(raw);
  if (!reg || reg.status !== 'live') throw new GscError('站点档案里没有这个在运营的站', 404);
  const site = reg.domain;
  if (!a.db.prepare('select 1 from site_daily where site = ? limit 1').get(site)) throw new GscError(`${site} 没有 GSC 归档：要在它的 GSC → 设置 → 用户和权限 把只读服务账号加成“受限”用户`, 404);
  return site;
}

const rangeOf = (r) => (GSC_RANGES.includes(r) ? r : '28d');

async function withArchive(fn, empty) {
  const a = await openArchive();
  if (!a.db) return { available: false, reason: a.reason, ...empty };
  try {
    return fn(a);
  } finally {
    a.db.close();
  }
}

/**
 * 流量页的 GSC 总览：每个在运营的站一张卡。
 * { available, range, unit, from, to, prev_from, prev_to, updated_at, sites: [{ site, project, now, prev, series, top, incomplete_from }], missing: [{ site, project }] }
 * settled：只算 GSC 已经补完数的日子（7d 就是补完数的最后 7 天），要和前一段比涨跌时用。
 * 站点按点击、再按展示排。missing 是档案里在运营、但归档里没有的（多半是 GSC 读不到）
 */
export async function gscOverview({ range = '7d', from, to, settled = false } = {}) {
  const r = rangeOf(range);
  return withArchive((a) => {
    const { live, owner } = liveOwners();
    const end = settled && /^\d+d$/.test(r) ? settledTo(a, live) : null;
    const w = end ? windowOf(a, 'custom', { from: addDays(end, -(Number(r.slice(0, -1)) - 1)), to: end }) : windowOf(a, r, { from, to });
    const archived = new Set(a.db.prepare('select distinct site from site_daily').all().map((x) => x.site));
    const hour = w.unit === 'hour';
    const tCol = hour ? 'hour' : 'date';
    const grab = (f, t) => {
      const rows = hour
        ? a.db.prepare(`select site, hour as t, clicks, impressions, position * impressions as pw from hourly where dim = '' and hour between ? and ?`).all(f, t)
        : a.db.prepare('select site, date as t, clicks, impressions, position * impressions as pw from site_daily where date between ? and ?').all(f, t);
      const by = new Map();
      for (const x of rows) (by.get(x.site) ?? by.set(x.site, []).get(x.site)).push(x);
      return by;
    };
    const now = grab(w.from, w.to);
    const prev = grab(w.prev_from, w.prev_to);
    // 每站点击最多的查询词，看流量集中在哪个词上
    const tops = new Map();
    for (const x of a.db.prepare(`select site, key, sum(clicks) as clicks from ${hour ? 'hourly' : 'dim_daily'} where dim = 'query' and ${tCol} between ? and ? group by site, key`).all(w.from, w.to)) {
      if (x.clicks > (tops.get(x.site)?.clicks ?? 0)) tops.set(x.site, x);
    }
    const sites = [];
    const missing = [];
    for (const site of live) {
      if (!archived.has(site)) {
        missing.push({ site, project: owner[site] || null });
        continue;
      }
      const series = fill(w.keys, now.get(site) || []);
      const total = sum(series);
      const top = tops.get(site);
      const m = metaOf(a, site);
      sites.push({
        site,
        project: owner[site] || null,
        now: total,
        prev: sum(fill(w.prev_keys, prev.get(site) || [])),
        series,
        top: top ? { query: top.key, clicks: top.clicks, share: total.clicks ? top.clicks / total.clicks : null } : null,
        incomplete_from: (hour ? m.incomplete_hour : m.incomplete_date) || null,
      });
    }
    sites.sort((x, y) => y.now.clicks - x.now.clicks || y.now.impressions - x.now.impressions || x.site.localeCompare(y.site));
    return { available: true, range: r, ...strip(w), updated_at: updatedAt(a), sites, missing };
  }, { sites: [], missing: [] });
}

const strip = ({ keys, prev_keys, ...w }) => w;

/**
 * 单站：四个总数和每天（或每小时）的走势，可带一个过滤条件，cmp 时带上一段的走势。
 * { site, project, range, unit, from, to, prev_from, prev_to, filter, now, prev, series, prev_series?, incomplete_from, first_date, updated_at }
 */
export async function gscSite({ site: raw, range = '28d', from, to, f, cmp = false } = {}) {
  const r = rangeOf(range);
  const filter = parseFilter(f);
  return withArchive((a) => {
    const site = checkSite(a, raw);
    const w = windowOf(a, r, { from, to });
    const series = seriesOf(a, site, w, w.keys, w.from, w.to, filter);
    const prevSeries = seriesOf(a, site, w, w.prev_keys, w.prev_from, w.prev_to, filter);
    const m = metaOf(a, site);
    return {
      available: true,
      site,
      project: domainProjects([site])[site] || null,
      range: r,
      ...strip(w),
      filter: filter && { ...filter, label: filterLabel(filter) },
      now: sum(series),
      prev: sum(prevSeries),
      series,
      ...(cmp && { prev_series: prevSeries }),
      incomplete_from: (w.unit === 'hour' ? m.incomplete_hour : m.incomplete_date) || null,
      hourly_error: m.hourly_error || null,
      first_date: a.db.prepare('select min(date) as d from site_daily where site = ?').get(site)?.d || null,
      updated_at: updatedAt(a),
    };
  }, {});
}

// GSC 的国家是小写的 ISO 三位码，换成两位码再用 Intl 取中文名
const A3 = Object.fromEntries('afg:AF,ala:AX,alb:AL,dza:DZ,asm:AS,and:AD,ago:AO,aia:AI,ata:AQ,atg:AG,arg:AR,arm:AM,abw:AW,aus:AU,aut:AT,aze:AZ,bhs:BS,bhr:BH,bgd:BD,brb:BB,blr:BY,bel:BE,blz:BZ,ben:BJ,bmu:BM,btn:BT,bol:BO,bes:BQ,bih:BA,bwa:BW,bvt:BV,bra:BR,iot:IO,brn:BN,bgr:BG,bfa:BF,bdi:BI,cpv:CV,khm:KH,cmr:CM,can:CA,cym:KY,caf:CF,tcd:TD,chl:CL,chn:CN,cxr:CX,cck:CC,col:CO,com:KM,cog:CG,cod:CD,cok:CK,cri:CR,civ:CI,hrv:HR,cub:CU,cuw:CW,cyp:CY,cze:CZ,dnk:DK,dji:DJ,dma:DM,dom:DO,ecu:EC,egy:EG,slv:SV,gnq:GQ,eri:ER,est:EE,swz:SZ,eth:ET,flk:FK,fro:FO,fji:FJ,fin:FI,fra:FR,guf:GF,pyf:PF,atf:TF,gab:GA,gmb:GM,geo:GE,deu:DE,gha:GH,gib:GI,grc:GR,grl:GL,grd:GD,glp:GP,gum:GU,gtm:GT,ggy:GG,gin:GN,gnb:GW,guy:GY,hti:HT,hmd:HM,vat:VA,hnd:HN,hkg:HK,hun:HU,isl:IS,ind:IN,idn:ID,irn:IR,irq:IQ,irl:IE,imn:IM,isr:IL,ita:IT,jam:JM,jpn:JP,jey:JE,jor:JO,kaz:KZ,ken:KE,kir:KI,prk:KP,kor:KR,kwt:KW,kgz:KG,lao:LA,lva:LV,lbn:LB,lso:LS,lbr:LR,lby:LY,lie:LI,ltu:LT,lux:LU,mac:MO,mdg:MG,mwi:MW,mys:MY,mdv:MV,mli:ML,mlt:MT,mhl:MH,mtq:MQ,mrt:MR,mus:MU,myt:YT,mex:MX,fsm:FM,mda:MD,mco:MC,mng:MN,mne:ME,msr:MS,mar:MA,moz:MZ,mmr:MM,nam:NA,nru:NR,npl:NP,nld:NL,ncl:NC,nzl:NZ,nic:NI,ner:NE,nga:NG,niu:NU,nfk:NF,mkd:MK,mnp:MP,nor:NO,omn:OM,pak:PK,plw:PW,pse:PS,pan:PA,png:PG,pry:PY,per:PE,phl:PH,pcn:PN,pol:PL,prt:PT,pri:PR,qat:QA,reu:RE,rou:RO,rus:RU,rwa:RW,blm:BL,shn:SH,kna:KN,lca:LC,maf:MF,spm:PM,vct:VC,wsm:WS,smr:SM,stp:ST,sau:SA,sen:SN,srb:RS,syc:SC,sle:SL,sgp:SG,sxm:SX,svk:SK,svn:SI,slb:SB,som:SO,zaf:ZA,sgs:GS,ssd:SS,esp:ES,lka:LK,sdn:SD,sur:SR,sjm:SJ,swe:SE,che:CH,syr:SY,twn:TW,tjk:TJ,tza:TZ,tha:TH,tls:TL,tgo:TG,tkl:TK,ton:TO,tto:TT,tun:TN,tur:TR,tkm:TM,tca:TC,tuv:TV,uga:UG,ukr:UA,are:AE,gbr:GB,usa:US,umi:UM,ury:UY,uzb:UZ,vut:VU,ven:VE,vnm:VN,vgb:VG,vir:VI,wlf:WF,esh:EH,yem:YE,zmb:ZM,zwe:ZW,xkk:XK'.split(',').map((p) => p.split(':')));
let regionNames;
export function countryOf(a3) {
  const a2 = A3[String(a3).toLowerCase()] || null;
  if (!a2) return { code: null, name: a3 === 'zzz' ? '未知地区' : String(a3).toUpperCase() };
  regionNames ??= new Intl.DisplayNames(['zh-CN'], { type: 'region' });
  let name = a2;
  try {
    name = regionNames.of(a2) || a2;
  } catch {}
  return { code: a2, name };
}
const DEVICES = { DESKTOP: '桌面设备', MOBILE: '移动设备', TABLET: '平板电脑' };

const DIM_LABEL = { query: '查询词', page: '网页', country: '国家/地区', device: '设备' };

/** 过滤条件里那个值给人看的样子：国家写中文名，设备写中文 */
function filterLabel(f) {
  if (f.dim === 'country') return countryOf(f.value).name;
  if (f.dim === 'device') return DEVICES[f.value] || f.value;
  return f.value;
}

/**
 * 单站的明细表：按查询词 / 网页 / 国家 / 设备 / 日期分，可搜、可排、分页，cmp 时每行带上一段的数。
 * 带过滤条件时：同一维度直接筛；查询词 × 网页用 query_page_daily（只有按天的）；别的交叉归档里没有，unavailable 写原因。
 * { dim, rows: [{ key, label?, code?, clicks, impressions, ctr, position, prev? }], total, offset, limit, unavailable? }
 */
export async function gscTable({ site: raw, range = '28d', from, to, f, dim = 'query', q = '', sort, dir, offset = 0, limit = 10, cmp = false } = {}) {
  const r = rangeOf(range);
  const filter = parseFilter(f);
  if (![...DIMS, 'date'].includes(dim)) throw new GscError('dim 只能是 query / page / country / device / date');
  const lim = LIMITS.includes(Number(limit)) ? Number(limit) : 10;
  const off = Math.max(0, Math.min(1e6, Math.floor(Number(offset) || 0)));
  const by = SORTS.includes(sort) ? sort : dim === 'date' ? 'key' : 'clicks';
  const asc = dir ? dir === 'asc' : by === 'key' ? dim !== 'date' : by === 'position';
  const search = String(q || '').slice(0, 200).trim();
  return withArchive((a) => {
    const site = checkSite(a, raw);
    const w = windowOf(a, r, { from, to });
    const hour = w.unit === 'hour';
    const tCol = hour ? 'hour' : 'date';
    const base = { dim, offset: off, limit: lim, sort: by, dir: asc ? 'asc' : 'desc' };

    // 日期这一页：就是走势，倒过来排
    if (dim === 'date') {
      let rows = seriesOf(a, site, w, w.keys, w.from, w.to, filter).map((p) => ({ key: p.t, clicks: p.clicks, impressions: p.impressions, ctr: p.ctr, position: p.position }));
      if (cmp) {
        const prev = seriesOf(a, site, w, w.prev_keys, w.prev_from, w.prev_to, filter);
        rows = rows.map((x, i) => ({ ...x, prev: { clicks: prev[i].clicks, impressions: prev[i].impressions, ctr: prev[i].ctr, position: prev[i].position }, prev_key: prev[i].t }));
      }
      const val = (x) => (by === 'key' ? x.key : x[by] ?? (asc ? Infinity : -Infinity));
      rows.sort((x, y) => (val(x) < val(y) ? -1 : val(x) > val(y) ? 1 : 0) * (asc ? 1 : -1));
      return { ...base, total: rows.length, rows: rows.slice(off, off + lim) };
    }

    // 选数据源
    let table;
    let keyCol;
    const where = [];
    const args = [];
    if (!filter || filter.dim === dim) {
      table = hour ? 'hourly' : 'dim_daily';
      keyCol = 'key';
      where.push('dim = ?');
      args.push(dim);
      if (filter) {
        const [m, v] = matchSql('key', filter);
        where.push(m);
        args.push(v);
      }
    } else if (!hour && ((filter.dim === 'query' && dim === 'page') || (filter.dim === 'page' && dim === 'query'))) {
      table = 'query_page_daily';
      keyCol = dim;
      const [m, v] = matchSql(filter.dim, filter);
      where.push(m);
      args.push(v);
    } else {
      const why = hour
        ? `按小时的归档里没有交叉数据：按${DIM_LABEL[filter.dim]}筛的时候，24 小时看不了按${DIM_LABEL[dim]}分。换成 7 天或更长`
        : `归档里没有“${DIM_LABEL[filter.dim]} × ${DIM_LABEL[dim]}”的交叉数据，按${DIM_LABEL[filter.dim]}筛的时候看不了按${DIM_LABEL[dim]}分（只有查询词和网页能互相筛）`;
      return { ...base, total: 0, rows: [], unavailable: why };
    }
    if (search) {
      where.push(`${keyCol} like ? escape '\\'`);
      args.push(likeArg(search));
    }
    const cond = `site = ? and ${tCol} between ? and ?${where.length ? ` and ${where.join(' and ')}` : ''}`;
    // 别名不和表里的列同名，排序时不会认成原始列
    const agg = `${keyCol} as k, sum(clicks) as s_clicks, sum(impressions) as s_impressions,
      sum(clicks) * 1.0 / nullif(sum(impressions), 0) as s_ctr, sum(position * impressions) / nullif(sum(impressions), 0) as s_position`;
    const out = (x) => ({ key: x.k, clicks: x.s_clicks, impressions: x.s_impressions, ctr: x.s_ctr, position: x.s_position });
    const total = a.db.prepare(`select count(*) as n from (select 1 from ${table} where ${cond} group by ${keyCol})`).get(site, w.from, w.to, ...args).n;
    const order = by === 'key' ? `k ${asc ? 'asc' : 'desc'}` : `s_${by} is null, s_${by} ${asc ? 'asc' : 'desc'}, s_clicks desc, s_impressions desc, k asc`;
    let rows = a.db.prepare(`select ${agg} from ${table} where ${cond} group by ${keyCol} order by ${order} limit ? offset ?`).all(site, w.from, w.to, ...args, lim, off).map(out);
    if (cmp && rows.length) {
      const keys = rows.map((x) => x.key);
      const prev = new Map(a.db.prepare(`select ${agg} from ${table} where site = ? and ${tCol} between ? and ?${where.length ? ` and ${where.join(' and ')}` : ''} and ${keyCol} in (${keys.map(() => '?').join(',')}) group by ${keyCol}`)
        .all(site, w.prev_from, w.prev_to, ...args, ...keys).map((x) => { const { key, ...v } = out(x); return [key, v]; }));
      rows = rows.map((x) => ({ ...x, prev: prev.get(x.key) || { clicks: 0, impressions: 0, ctr: null, position: null } }));
    }
    if (dim === 'country') rows = rows.map((x) => ({ ...x, ...(({ code, name }) => ({ code, label: name }))(countryOf(x.key)) }));
    if (dim === 'device') rows = rows.map((x) => ({ ...x, label: DEVICES[x.key] || x.key }));
    return { ...base, total, rows };
  }, { rows: [], total: 0 });
}

/**
 * 每个项目名下的站点搜索数据（项目页侧栏用）：{ available, days, from, to, prev_from, prev_to, archived_at, projects: { 项目: [站点] } }。
 * 站点：{ site, now, prev, queries } 或 { site, missing: true }（档案里在运营、归了项目，但归档里没有，多半是 GSC 读不到）。
 * 只算 GSC 已经补完数的日子，和总览同一段。
 * 读不到归档时 available 为 false，reason 写原因，页面就不画这一块。
 */
export async function gscProjects({ days = 7 } = {}) {
  const n = GSC_PERIODS.includes(Number(days)) ? Number(days) : 7;
  return withArchive((a) => {
    const { live, owner } = liveOwners();
    const to = settledTo(a, live);
    if (!to) return { available: false, reason: '归档里还没有数据', projects: {} };
    const from = addDays(to, -(n - 1));
    const prevTo = addDays(from, -1);
    const prevFrom = addDays(prevTo, -(n - 1));
    const archived = new Set(a.db.prepare('select distinct site from site_daily').all().map((r) => r.site));
    const agg = a.db.prepare('select sum(clicks) as clicks, sum(impressions) as impressions, sum(position * impressions) as pw from site_daily where site = ? and date between ? and ?');
    const top = a.db.prepare(`select key as query, sum(clicks) as clicks, sum(impressions) as impressions, sum(position * impressions) as pw
      from dim_daily where site = ? and dim = 'query' and date between ? and ? group by key order by clicks desc, impressions desc limit 5`);
    const projects = {};
    for (const site of live) {
      const p = owner[site];
      if (!p) continue;
      const list = (projects[p] ??= []);
      if (!archived.has(site)) {
        list.push({ site, missing: true });
        continue;
      }
      list.push({
        site,
        now: pack(agg.get(site, from, to)),
        prev: pack(agg.get(site, prevFrom, prevTo)),
        queries: top.all(site, from, to).map((r) => ({ query: r.query, ...pack(r) })),
      });
    }
    for (const list of Object.values(projects)) list.sort((x, y) => (y.now?.impressions ?? -1) - (x.now?.impressions ?? -1));
    return { available: true, days: n, from, to, prev_from: prevFrom, prev_to: prevTo, archived_at: updatedAt(a), projects };
  }, { projects: {} });
}

// bing.mjs 也用：读 SQLite、日期加减
export { GscError, sqlite as loadSqlite, addDays, addMonths, daysBetween };
