// 示例用的假访客统计（src/demo.mjs 把 JOT_TRAFFIC_STATS 指到这里）。参数、输出和真的 Plausible 只读脚本一样，
// 数是按日期算出来的：同一天每次打开都一样，日期跟着今天走。不联网。
const argv = process.argv.slice(2);
const opt = (k) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const eqOpt = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const out = (o) => {
  console.log(JSON.stringify(o));
  process.exit(0);
};

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const now = new Date();
const TODAY = ymd(now);
const shift = (day, n) => {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return ymd(d);
};
const daysAgo = (day) => Math.round((new Date(`${TODAY}T12:00:00`) - new Date(`${day}T12:00:00`)) / 86400_000);

// 修图站推广中、每天两百来人，慢慢涨；配乐站上周才放出去试用，每天十来个人；
// 头像站是一年多的老站，每天一千多人；字幕站半年，每天五六百人
const SITES = {
  'avatarly.example': { base: 1500, since: 430 },
  'subcap.example': { base: 560, since: 210 },
  'photofix.example': { base: 230, since: 400 },
  'tunebox.example': { base: 14, since: 9 },
};

function noise(site, day, salt = 0) {
  let h = 2166136261 ^ salt;
  for (const c of `${site}|${day}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}

/** 这一天的访客：越近越多，周末少一点；今天只算到现在 */
function visitorsOn(site, day) {
  const s = SITES[site];
  const ago = daysAgo(day);
  if (!s || ago < 0 || ago > s.since) return 0;
  const trend = 0.55 + 0.45 * (1 - Math.min(ago, 120) / 120);
  const dow = new Date(`${day}T12:00:00`).getDay();
  const week = dow === 0 || dow === 6 ? 0.82 : 1;
  let v = s.base * trend * week * (0.85 + 0.3 * noise(site, day));
  if (ago === 0) v *= Math.max(0.05, (now.getHours() * 60 + now.getMinutes()) / 1440);
  return Math.max(0, Math.round(v));
}

const dayRow = (site, day) => {
  const v = visitorsOn(site, day);
  const n = noise(site, day, 7);
  return { visitors: v, visits: Math.round(v * 1.18), pageviews: Math.round(v * (2.4 + n)), bounce_rate: v ? Math.round(38 + 14 * n) : null, visit_duration: v ? Math.round(70 + 80 * n) : null };
};

function range(from, to) {
  const days = [];
  for (let d = from; d <= to; d = shift(d, 1)) days.push(d);
  return days;
}

const sum = (site, days) => days.reduce((a, d) => a + visitorsOn(site, d), 0);

// 排行：按占比分给各项
const SHARES = {
  // 和 Plausible 一样：有 utm_source 用它（ChatGPT 的链接带 utm_source=chatgpt.com），没有按引荐站叫
  source: [['Google', 0.52], ['Direct / None', 0.24], ['Reddit', 0.06], ['Bing', 0.05], ['chatgpt.com', 0.04], ['techdaily.example', 0.03], ['perplexity.ai', 0.015], ['DuckDuckGo', 0.012], ['newsletter', 0.01]],
  referrer: [['google.com', 0.5], ['reddit.com', 0.06], ['bing.com', 0.05], ['chatgpt.com', 0.04], ['techdaily.example', 0.03], ['perplexity.ai', 0.015], ['duckduckgo.com', 0.012]],
  country: [['US', 0.34], ['IN', 0.09], ['GB', 0.07], ['DE', 0.06], ['BR', 0.05], ['CA', 0.04], ['PH', 0.04], ['JP', 0.03], ['FR', 0.03]],
  region: [['California', 0.08], ['Texas', 0.05], ['England', 0.05], ['New York', 0.04]],
  city: [['Los Angeles', 0.03], ['London', 0.03], ['New York', 0.025], ['Mumbai', 0.02]],
  device: [['Desktop', 0.57], ['Mobile', 0.41], ['Tablet', 0.02]],
  browser: [['Chrome', 0.61], ['Safari', 0.24], ['Edge', 0.08], ['Firefox', 0.05]],
  os: [['Windows', 0.38], ['iOS', 0.24], ['Android', 0.18], ['Mac', 0.16], ['Linux', 0.02]],
  utm_source: [['newsletter', 0.02], ['reddit', 0.015]],
  utm_medium: [['social', 0.02], ['email', 0.015]],
  utm_campaign: [['launch', 0.02]],
  utm_content: [],
  utm_term: [],
};
// 两个老站的来源排行和真的一样按站分；没写的站用上面那份
const SHARES_OF = {
  'avatarly.example': {
    source: [['Google', 0.46], ['Direct / None', 0.22], ['TikTok', 0.08], ['Instagram', 0.05], ['chatgpt.com', 0.05], ['Bing', 0.04], ['producthunt', 0.03], ['perplexity.ai', 0.015], ['Yandex', 0.01]],
    referrer: [['google.com', 0.45], ['tiktok.com', 0.08], ['instagram.com', 0.05], ['chatgpt.com', 0.05], ['bing.com', 0.04], ['producthunt.com', 0.03], ['perplexity.ai', 0.015]],
    country: [['US', 0.29], ['JP', 0.12], ['IN', 0.08], ['MX', 0.06], ['GB', 0.06], ['ES', 0.05], ['DE', 0.05], ['BR', 0.04], ['CA', 0.04]],
  },
  'subcap.example': {
    source: [['Google', 0.48], ['Direct / None', 0.2], ['YouTube', 0.08], ['chatgpt.com', 0.07], ['Reddit', 0.04], ['Bing', 0.04], ['perplexity.ai', 0.025], ['DuckDuckGo', 0.01]],
    referrer: [['google.com', 0.47], ['youtube.com', 0.08], ['chatgpt.com', 0.07], ['reddit.com', 0.04], ['bing.com', 0.04], ['perplexity.ai', 0.025]],
  },
};
const sharesOf = (site, prop) => SHARES_OF[site]?.[prop] || SHARES[prop];
const PAGES = {
  'avatarly.example': [['/', 0.44], ['/ai-headshot', 0.18], ['/anime-avatar', 0.13], ['/pricing', 0.1], ['/ja/', 0.07], ['/blog/linkedin-headshot-tips', 0.05], ['/es/', 0.03]],
  'subcap.example': [['/', 0.46], ['/youtube-subtitles', 0.2], ['/pricing', 0.12], ['/blog/add-subtitles-to-video', 0.1], ['/translate-srt', 0.08], ['/privacy', 0.01]],
  'photofix.example': [['/', 0.55], ['/pricing', 0.14], ['/blog/restore-old-photos', 0.09], ['/blog/remove-scratches-from-photos', 0.06], ['/blog/colorize-black-and-white-photos', 0.05], ['/blog/fix-blurry-photos', 0.04], ['/privacy', 0.01]],
  'tunebox.example': [['/', 0.62], ['/create', 0.24], ['/pricing', 0.08], ['/about', 0.03]],
};
const GOALS = {
  'avatarly.example': [['signup', 0.09], ['upload', 0.26], ['checkout_start', 0.03], ['purchase', 0.017]],
  'subcap.example': [['signup', 0.07], ['upload', 0.22], ['checkout_start', 0.025], ['purchase', 0.012]],
  'photofix.example': [['signup', 0.11], ['upload', 0.3], ['checkout_start', 0.04], ['purchase', 0.021]],
  'tunebox.example': [['generate_click', 0.35], ['download', 0.12]],
};

function rows(site, property, total, limit = 10, page = 1, keep = () => true) {
  const list = property === 'page' || property === 'entry_page' || property === 'exit_page' || property === 'pages' || property === 'entry_pages'
    ? PAGES[site]
    : property === 'goal' || property === 'goals'
      ? GOALS[site]
      : property === 'event' || property === 'events'
        ? [['pageview', 1], ...GOALS[site]]
        : sharesOf(site, { sources: 'source', countries: 'country' }[property] || property) || [];
  const all = list.map(([name, share], i) => {
    const v = Math.max(property === 'event' || property === 'events' ? 0 : 1, Math.round(total * share));
    const n = noise(site, `${property}|${name}`);
    if (['page', 'pages'].includes(property)) return { name, visitors: v, pageviews: Math.round(v * 1.6), bounce_rate: Math.round(35 + 20 * n), time_on_page: Math.round(30 + 60 * n) };
    if (['goal', 'goals'].includes(property)) return { name, visitors: v, events: Math.round(v * 1.3), conversion_rate: Math.round(share * 1000) / 10 };
    if (['event', 'events'].includes(property)) return { name, visitors: v, events: Math.round(v * (i ? 1.4 : 2.8)) };
    return { name, visitors: v, visits: Math.round(v * 1.15), bounce_rate: Math.round(32 + 25 * n), visit_duration: Math.round(50 + 120 * n) };
  }).filter((r) => r.visitors > 0 && keep(r.name));
  return all.slice((page - 1) * limit, page * limit);
}

if (argv.includes('--list')) {
  console.log(Object.keys(SITES).map((s) => `${s}\t${timezone}`).join('\n'));
  process.exit(0);
}
if (argv.includes('--realtime-all')) out({ sites: Object.fromEntries(Object.keys(SITES).map((s) => [s, Math.round(SITES[s].base / 60 + 3 * noise(s, TODAY, now.getMinutes()))])), fetched_at: now.toISOString() });
if (eqOpt('source-icon') !== undefined) out({ type: null });

const site = opt('site');
const metric = opt('metric');
if (!SITES[site]) {
  console.error(`Plausible 里没有这个站：${site}`);
  process.exit(1);
}
const base = { site, metric, timezone };
const limit = Number(opt('limit')) || 10;
const pageNo = Number(opt('page')) || 1;
// 按页面筛的时候，数按这一页的占比缩小
const filters = eqOpt('filters');
const pageShare = (() => {
  try {
    const f = JSON.parse(filters || '[]').find((x) => Array.isArray(x) && /page/.test(String(x[1])));
    if (!f) return 1;
    return PAGES[site].find(([p]) => (f[2] || []).includes(p))?.[1] ?? 0.02;
  } catch {
    return 1;
  }
})();

// 别的筛选（来源、引荐站、国家……）：按那一项在排行里的占比缩小；排行本身就是被筛的那一项时，只留（或去掉）那几行。
// 不在排行里的值（比如 Google 登录跳回来的 accounts.google.com）占比是 0
const FILTERS = (() => {
  try {
    return JSON.parse(filters || '[]').filter((x) => Array.isArray(x) && !/page/.test(String(x[1]))).map(([op, p, v]) => [op, String(p).replace(/^(visit|event):/, ''), v || []]);
  } catch {
    return [];
  }
})();
const REF_SOURCE = { 'google.com': 'Google', 'reddit.com': 'Reddit', 'tiktok.com': 'TikTok', 'instagram.com': 'Instagram', 'youtube.com': 'YouTube', 'producthunt.com': 'producthunt', 'bing.com': 'Bing', 'chatgpt.com': 'chatgpt.com', 'techdaily.example': 'techdaily.example', 'perplexity.ai': 'perplexity.ai', 'duckduckgo.com': 'DuckDuckGo' };
const listOf = (prop) => (prop === 'goal' ? GOALS[site] || [] : sharesOf(site, prop) || []);
const propOf = (property) => ({ sources: 'source', countries: 'country', goals: 'goal' }[property] || property);
function filterShare(skip) {
  let s = 1;
  for (const [op, prop, values] of FILTERS) {
    if (prop === skip || (skip === 'referrer' && prop === 'source')) continue;
    const hit = listOf(prop).filter(([n]) => values.includes(n)).reduce((a, [, x]) => a + x, 0);
    s *= op === 'is' ? hit : Math.max(0, 1 - hit);
  }
  return s;
}
const keepRow = (property) => (name) => FILTERS.every(([op, prop, values]) => {
  const p = propOf(property);
  const v = prop === p ? name : prop === 'source' && p === 'referrer' ? REF_SOURCE[name] : undefined;
  if (v === undefined) return true;
  return op === 'is' ? values.includes(v) : !values.includes(v);
});
const share = pageShare * filterShare(null);

if (metric === 'realtime') out({ ...base, visitors: Math.round((SITES[site].base / 60 + 3 * noise(site, TODAY, now.getMinutes())) * share) });

const from = opt('from');
const to = opt('to');
if (metric === 'aggregate') {
  const days = range(from, to);
  const v = Math.round(sum(site, days) * share);
  const n = noise(site, `${from}|${to}`);
  out({ ...base, results: { visitors: v, visits: Math.round(v * 1.18), pageviews: Math.round(v * 2.9), views_per_visit: share < 1 ? null : 2.5, bounce_rate: Math.round(38 + 12 * n), visit_duration: Math.round(80 + 60 * n) } });
}
if (metric === 'timeseries') {
  const iv = opt('interval');
  const scale = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' && ['visitors', 'visits', 'pageviews'].includes(k) ? Math.round(v * share) : v]));
  const list = [];
  if (iv === 'hour') {
    const total = visitorsOn(site, from) || 0;
    const curve = Array.from({ length: 24 }, (_, h) => 0.4 + Math.sin(((h - 7) / 24) * Math.PI * 2) * 0.35 + 0.35);
    const all = curve.reduce((a, b) => a + b, 0);
    const lastHour = from === TODAY ? now.getHours() : 23;
    const done = from === TODAY ? curve.slice(0, lastHour + 1).reduce((a, b) => a + b, 0) : all;
    for (let h = 0; h <= lastHour; h++) {
      const v = Math.round((total * curve[h]) / done);
      list.push(scale({ date: `${from} ${String(h).padStart(2, '0')}:00:00`, visitors: v, visits: Math.round(v * 1.15), pageviews: Math.round(v * 2.7), views_per_visit: 2.4, bounce_rate: 42, visit_duration: 95 }));
    }
  } else if (iv === 'month') {
    for (let m = `${from.slice(0, 7)}-01`; m <= to; m = shift(m, 32).slice(0, 7) + '-01') {
      const days = range(m < from ? from : m, shift(shift(m, 32).slice(0, 7) + '-01', -1) > to ? to : shift(shift(m, 32).slice(0, 7) + '-01', -1));
      const v = sum(site, days);
      list.push(scale({ date: m, visitors: v, visits: Math.round(v * 1.18), pageviews: Math.round(v * 2.8), views_per_visit: v ? 2.4 : 0, bounce_rate: v ? 41 : null, visit_duration: v ? 96 : null }));
    }
  } else {
    for (const d of range(from, to)) list.push(scale({ date: d, ...dayRow(site, d), views_per_visit: 2.5 }));
  }
  out({ ...base, interval: iv, rows: list });
}
if (metric === 'breakdown') {
  const property = opt('property');
  out({ ...base, property, rows: rows(site, property, Math.round(sum(site, range(from, to)) * pageShare * filterShare(propOf(property))), limit, pageNo, keepRow(property)) });
}

const days = Number(opt('days')) || 7;
if (metric === 'overview') {
  const list = range(shift(TODAY, 1 - days), TODAY);
  out({ ...base, days, from: list[0], to: TODAY, rows: list.map((d) => ({ day: d, ...dayRow(site, d) })) });
}
const f = from || shift(TODAY, 1 - days);
const t = to || TODAY;
out({ ...base, from: f, to: t, rows: rows(site, metric, sum(site, range(f, t)), limit, pageNo) });
