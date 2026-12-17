// 示例用的假搜索数据：照真的 GSC 归档和 Bing 归档各建一个 SQLite（表和列都一样），src/demo.mjs 生成示例时调。
// 数按日期算出来，和假的访客统计一个走势：修图站从 Google 来的多、慢慢涨，排名慢慢往前；
// 配乐站上周才放出去，Google 和 Bing 都刚有零星展示；简历站还没上线，两边都没有。
import fs from 'node:fs';
import { loadSqlite } from './gsc.mjs';

const DAY = 86400_000;
const HOUR = 3600_000;

function hash(...parts) {
  let h = 2166136261;
  for (const c of parts.join('|')) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
const rnd = (...p) => (hash(...p) % 10007) / 10007;

// [查询词, 点击占比, 展示占比, 排名（越小越前）, 落地页]
const QUERIES = {
  'avatarly.example': [
    ['ai headshot generator', 0.16, 0.12, 6, '/ai-headshot'],
    ['avatarly', 0.1, 0.015, 1.1, '/'],
    ['anime avatar maker', 0.12, 0.1, 7, '/anime-avatar'],
    ['ai profile picture', 0.09, 0.1, 9, '/'],
    ['linkedin headshot ai', 0.07, 0.07, 8, '/blog/linkedin-headshot-tips'],
    ['professional headshot free', 0.05, 0.09, 14, '/ai-headshot'],
    ['ai アバター 作成', 0.05, 0.05, 5, '/ja/'],
    ['avatar generator from photo', 0.04, 0.06, 12, '/'],
    ['crear avatar con ia', 0.03, 0.04, 9, '/es/'],
  ],
  'subcap.example': [
    ['auto subtitle generator', 0.15, 0.12, 9, '/'],
    ['youtube subtitles download', 0.1, 0.12, 13, '/youtube-subtitles'],
    ['subcap', 0.08, 0.01, 1.3, '/'],
    ['add subtitles to video', 0.09, 0.09, 11, '/blog/add-subtitles-to-video'],
    ['translate srt file', 0.07, 0.06, 8, '/translate-srt'],
    ['ai captions for video free', 0.05, 0.08, 16, '/'],
  ],
  'photofix.example': [
    ['restore old photos', 0.14, 0.1, 8, '/blog/restore-old-photos'],
    ['photofix', 0.08, 0.012, 1.2, '/'],
    ['ai photo restoration', 0.1, 0.08, 11, '/'],
    ['photo restoration free', 0.07, 0.09, 14, '/'],
    ['remove scratches from photo', 0.06, 0.05, 9, '/blog/remove-scratches-from-photos'],
    ['colorize black and white photo', 0.06, 0.07, 12, '/blog/colorize-black-and-white-photos'],
    ['fix blurry photo', 0.04, 0.06, 16, '/blog/fix-blurry-photos'],
    ['old photo repair', 0.04, 0.03, 10, '/'],
    ['restore damaged photos online', 0.03, 0.04, 18, '/'],
    ['enhance old photo quality', 0.02, 0.05, 21, '/'],
    ['how to restore old photos', 0.02, 0.06, 24, '/blog/restore-old-photos'],
    ['ai colorize photo free', 0.02, 0.04, 19, '/blog/colorize-black-and-white-photos'],
  ],
  'tunebox.example': [
    ['ai music for videos', 0.4, 0.3, 38, '/'],
    ['background music generator', 0.3, 0.4, 45, '/create'],
    ['tunebox', 0.3, 0.05, 3, '/'],
  ],
};
const COUNTRIES = [['usa', 0.34], ['ind', 0.1], ['gbr', 0.07], ['deu', 0.05], ['can', 0.05], ['bra', 0.04], ['phl', 0.04], ['aus', 0.03]];
const DEVICES = [['DESKTOP', 0.53], ['MOBILE', 0.44], ['TABLET', 0.03]];
// 修图站的博客 9 天前才上，之前的流量都落在首页和定价页
const BLOG_FROM = 8;

const SITES = {
  'avatarly.example': { since: 430, clicks: 560, bing: 0.08 },
  'subcap.example': { since: 210, clicks: 190, bing: 0.07 },
  'photofix.example': { since: 400, clicks: 120, bing: 0.09 },
  'tunebox.example': { since: 8, clicks: 1.2, bing: 0.35 },
};

/** 某天（k 天前）的点击、展示、排名。最近两天 GSC 还没补完，数偏少 */
function daily(site, day, k) {
  const s = SITES[site];
  if (k > s.since) return null;
  // 最近两个月涨得快一些（博客、外链起作用了）
  const trend = 0.3 + 0.25 * (1 - Math.min(k, 400) / 400) + 0.45 * (1 - Math.min(k, 60) / 60);
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  const fresh = k === 1 ? 0.9 : k === 2 ? 0.97 : 1;
  const clicks = Math.floor(s.clicks * trend * (dow === 0 || dow === 6 ? 0.85 : 1) * (0.93 + 0.14 * rnd(site, day, 'c')) * fresh + rnd(site, day, 'cr'));
  const impressions = Math.max(clicks, Math.round((site === 'tunebox.example' ? 60 : clicks * (26 + 6 * rnd(site, day, 'i'))) * (0.85 + 0.3 * rnd(site, day, 'ii')) * fresh));
  // 排名：一年前二十几，现在十几
  const position = site === 'tunebox.example' ? 40 + 8 * rnd(site, day, 'p') : 13 + 9 * Math.min(k, 300) / 300 + 2 * rnd(site, day, 'p');
  return { clicks, impressions, position };
}

const PAGES_OF = {
  'avatarly.example': [['/', 0.36], ['/ai-headshot', 0.24], ['/anime-avatar', 0.18], ['/blog/linkedin-headshot-tips', 0.08], ['/ja/', 0.09], ['/es/', 0.05]],
  'subcap.example': [['/', 0.44], ['/youtube-subtitles', 0.22], ['/blog/add-subtitles-to-video', 0.14], ['/translate-srt', 0.12], ['/pricing', 0.08]],
};
const pagesOf = (site, k) => (PAGES_OF[site] || (site === 'tunebox.example'
  ? [['/', 0.7], ['/create', 0.3]]
  : k > BLOG_FROM
    ? [['/', 0.8], ['/pricing', 0.12], ['/zh/', 0.08]]
    : [['/', 0.42], ['/blog/restore-old-photos', 0.2], ['/blog/remove-scratches-from-photos', 0.1], ['/blog/colorize-black-and-white-photos', 0.1], ['/blog/fix-blurry-photos', 0.07], ['/pricing', 0.07], ['/zh/', 0.04]]));

/** 把一天的总数按占比分给各项，加一点抖动；展示是 0 的不写（GSC 也不给） */
function split(site, day, d, list, salt) {
  return list.map(([key, cs, is = cs, pos = d.position]) => {
    const clicks = Math.floor(d.clicks * cs * (0.7 + 0.6 * rnd(site, day, key, salt, 'c')) + rnd(site, day, key, salt, 'cr'));
    const impressions = Math.max(clicks, Math.round(d.impressions * is * (0.7 + 0.6 * rnd(site, day, key, salt, 'i'))));
    return { key, clicks, impressions, position: Math.max(1, pos * (0.85 + 0.3 * rnd(site, day, key, salt, 'p'))) };
  }).filter((r) => r.impressions > 0);
}

const ymd = (t) => new Date(t).toISOString().slice(0, 10);
const hourIso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** GSC 归档：按天（整站、各维度、查询词 × 网页）、最近 3 天按小时、site_meta、runs */
export async function writeGscArchive(file, now = new Date()) {
  const Db = await loadSqlite();
  if (!Db) return false;
  fs.rmSync(file, { force: true });
  const db = new Db(file);
  db.exec(`create table site_daily (site text, date text, clicks integer, impressions integer, ctr real, position real);
    create table dim_daily (site text, date text, dim text, key text, clicks integer, impressions integer, ctr real, position real);
    create table query_page_daily (site text, date text, query text, page text, clicks integer, impressions integer, ctr real, position real);
    create table hourly (site text, hour text, dim text, key text, clicks integer, impressions integer, ctr real, position real);
    create table site_meta (site text primary key, incomplete_date text, incomplete_hour text, hourly_at text, hourly_error text);
    create table runs (id integer primary key, started_at text, finished_at text, site text, from_date text, to_date text, rows integer, error text);`);
  const ctr = (r) => (r.impressions ? r.clicks / r.impressions : 0);
  const sd = db.prepare('insert into site_daily values (?, ?, ?, ?, ?, ?)');
  const dd = db.prepare('insert into dim_daily values (?, ?, ?, ?, ?, ?, ?, ?)');
  const qp = db.prepare('insert into query_page_daily values (?, ?, ?, ?, ?, ?, ?, ?)');
  const hr = db.prepare('insert into hourly values (?, ?, ?, ?, ?, ?, ?, ?)');
  const meta = db.prepare('insert into site_meta values (?, ?, ?, ?, ?)');
  const t0 = Date.parse(`${ymd(now)}T00:00:00Z`);
  const lastHour = Math.floor(now.getTime() / HOUR) * HOUR - 3 * HOUR; // 按小时的数晚两三个小时才有
  let rows = 0;
  db.exec('begin');
  for (const site of Object.keys(SITES)) {
    // 按天到昨天为止（GSC 的“新数据”），前天起还没定稿
    for (let k = SITES[site].since; k >= 1; k--) {
      const day = ymd(t0 - k * DAY);
      const d = daily(site, day, k);
      if (!d || !d.impressions) continue;
      sd.run(site, day, d.clicks, d.impressions, ctr(d), d.position);
      rows++;
      const url = (p) => `https://${site}${p}`;
      const qs = split(site, day, d, QUERIES[site].map(([q, cs, is, pos]) => [q, cs, is, pos]), 'q');
      for (const r of qs) dd.run(site, day, 'query', r.key, r.clicks, r.impressions, ctr(r), r.position);
      for (const r of split(site, day, d, pagesOf(site, k).map(([p, s]) => [url(p), s]), 'pg')) dd.run(site, day, 'page', r.key, r.clicks, r.impressions, ctr(r), r.position);
      for (const r of split(site, day, d, COUNTRIES, 'co')) dd.run(site, day, 'country', r.key, r.clicks, r.impressions, ctr(r), r.position);
      for (const r of split(site, day, d, DEVICES, 'dv')) dd.run(site, day, 'device', r.key, r.clicks, r.impressions, ctr(r), r.position);
      for (const r of qs) {
        const page = QUERIES[site].find((q) => q[0] === r.key)[4];
        qp.run(site, day, r.key, url(k > BLOG_FROM && page.startsWith('/blog/') ? '/' : page), r.clicks, r.impressions, ctr(r), r.position);
      }
      rows += qs.length;
    }
    // 按小时：最近 72 个小时（UTC 整点）
    for (let i = 71; i >= 0; i--) {
      const t = lastHour - i * HOUR;
      const k = Math.max(1, Math.round((t0 - t) / DAY));
      const d = daily(site, ymd(t), k);
      if (!d) continue;
      const h = new Date(t).getUTCHours();
      const w = (0.35 + 0.65 * Math.max(0, Math.cos(((h - 17) / 24) * 2 * Math.PI))) / 11.2;
      const one = { clicks: Math.floor(d.clicks * w * 1.8 + rnd(site, t, 'h')), impressions: Math.round(d.impressions * w * 1.8 * (0.8 + 0.4 * rnd(site, t, 'hi'))), position: d.position };
      if (!one.impressions) continue;
      hr.run(site, hourIso(t), '', '', one.clicks, one.impressions, ctr(one), one.position);
      for (const r of split(site, String(t), one, QUERIES[site].slice(0, 6).map(([q, cs, is, pos]) => [q, cs, is, pos]), 'hq')) hr.run(site, hourIso(t), 'query', r.key, r.clicks, r.impressions, ctr(r), r.position);
    }
    meta.run(site, ymd(t0 - 2 * DAY), hourIso(lastHour - 2 * HOUR), new Date(now.getTime() - 40 * 60_000).toISOString(), null);
  }
  db.exec('commit');
  const started = new Date(now.getTime() - 65 * 60_000);
  db.prepare('insert into runs (started_at, finished_at, site, from_date, to_date, rows, error) values (?, ?, ?, ?, ?, ?, ?)')
    .run(started.toISOString(), new Date(started.getTime() + 50_000).toISOString(), null, ymd(t0 - 5 * DAY), ymd(t0 - DAY), rows, null);
  db.close();
  return true;
}

/** Bing 归档：整站每天（到前天）、关键词和网页按周（周五到周四）、site_meta、runs */
export async function writeBingArchive(file, now = new Date()) {
  const Db = await loadSqlite();
  if (!Db) return false;
  fs.rmSync(file, { force: true });
  const db = new Db(file);
  db.exec(`create table site_daily (site text not null, date text not null, clicks integer, impressions integer, primary key (site, date));
    create table weekly (site text not null, dim text not null, week text not null, key text not null, clicks integer, impressions integer, position real, click_position real, primary key (site, dim, week, key));
    create table site_meta (site text primary key, bing_url text, fetched_at text, error text);
    create table runs (id integer primary key, started_at text, finished_at text, sites integer, rows integer, error text);`);
  const t0 = Date.parse(`${ymd(now)}T00:00:00Z`);
  const bingSites = Object.entries(SITES).filter(([, s]) => s.bing);
  const day = db.prepare('insert into site_daily values (?, ?, ?, ?)');
  const wk = db.prepare('insert into weekly values (?, ?, ?, ?, ?, ?, ?, ?)');
  const meta = db.prepare('insert into site_meta values (?, ?, ?, ?)');
  const fetched = new Date(now.getTime() - 2 * HOUR).toISOString();
  let rows = 0;
  db.exec('begin');
  for (const [site, cfg] of bingSites) {
    const k0 = Math.min(300, cfg.since);
    const tag = site === 'photofix.example' ? 'bing' : `bing:${site}`;
    const bingDay = (k) => {
      const d = daily(site, ymd(t0 - k * DAY), Math.max(3, k));
      if (!d) return null;
      const date = ymd(t0 - k * DAY);
      const clicks = Math.floor(d.clicks * cfg.bing * (0.9 + 0.2 * rnd(tag, date, 'c')) + rnd(tag, date, 'cr'));
      return { clicks, impressions: Math.max(clicks, Math.round(d.impressions * (site === 'tunebox.example' ? 0.22 : 0.12) * (0.85 + 0.3 * rnd(tag, date, 'i')))) };
    };
    for (let k = k0; k >= 2; k--) {
      const b = bingDay(k);
      if (!b) continue;
      day.run(site, ymd(t0 - k * DAY), b.clicks, b.impressions);
      rows++;
    }
    // 按周：周五开始，过完了的周才有（正在过的这一周要等下个周五）
    let fri = t0 - ((new Date(t0).getUTCDay() - 5 + 7) % 7) * DAY - 7 * DAY;
    for (; fri + 6 * DAY >= t0 - k0 * DAY; fri -= 7 * DAY) {
      const week = ymd(fri);
      const tot = { clicks: 0, impressions: 0 };
      for (let i = 0; i < 7; i++) {
        const k = Math.round((t0 - fri) / DAY) - i;
        if (k < 2 || k > k0) continue;
        const b = bingDay(k);
        if (!b) continue;
        tot.clicks += b.clicks;
        tot.impressions += b.impressions;
      }
      if (!tot.impressions) continue;
      const kw = Math.round((t0 - fri) / DAY);
      const d = { ...tot, position: site === 'tunebox.example' ? 36 + 6 * rnd(tag, week, 'p') : 9 + 6 * Math.min(kw, 300) / 300 };
      for (const r of split(tag, week, d, QUERIES[site].map(([q, cs, is, pos]) => [q, cs, is, pos * 0.8]), 'bq')) {
        wk.run(site, 'query', week, r.key, r.clicks, r.impressions, r.position, r.clicks ? r.position * (0.8 + 0.3 * rnd(tag, week, r.key, 'cp')) : null);
        rows++;
      }
      for (const r of split(tag, week, d, pagesOf(site, kw).map(([p, s]) => [`https://${site}${p}`, s]), 'bp')) {
        wk.run(site, 'page', week, r.key, r.clicks, r.impressions, r.position, r.clicks ? r.position * 0.9 : null);
        rows++;
      }
    }
    meta.run(site, `https://${site}/`, fetched, null);
  }
  db.exec('commit');
  db.prepare('insert into runs (started_at, finished_at, sites, rows, error) values (?, ?, ?, ?, ?)').run(new Date(now.getTime() - 2 * HOUR - 60_000).toISOString(), fetched, bingSites.length, rows, null);
  db.close();
  return true;
}
