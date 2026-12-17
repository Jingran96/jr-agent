// 示例用的假 GA4（src/demo.mjs 把 JOT_GA4_STATS 指到这里）。命令和输出照取数脚本（connectors/ga4-stats.mjs）：
// list 给媒体资源，run 从标准输入读 { calls: [{ property, kind: report|batch|realtime, body }] }，按请求的维度、指标、时间段造出
// GA4 Data API 那样的报表。数按日期算：同一天每次一样，日期跟着今天走，和假的访客统计（demo-plausible.mjs）一个走势，
// 活跃用户比 Plausible 的访客少一点（GA4 被拦得多）。不联网。
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const PROPS = [
  { property: '400000101', domain: 'avatarly.example', name: 'Avatarly', base: 1300, since: 430 },
  { property: '400000102', domain: 'subcap.example', name: 'Subcap', base: 480, since: 210 },
  { property: '400000103', domain: 'photofix.example', name: 'PhotoFix', base: 200, since: 400 },
  { property: '400000104', domain: 'tunebox.example', name: 'Tunebox', base: 11, since: 9 },
];

if (process.argv[2] === 'list') {
  console.log(JSON.stringify({ authuser: 0, properties: PROPS.map((p) => ({ account: '300000100', account_name: 'jr 的站（示例）', property: p.property, name: p.name, time_zone: TZ, currency: 'USD', domains: [p.domain] })) }));
  process.exit(0);
}
if (process.argv[2] !== 'run') {
  console.error('用法：demo-ga4.mjs list | run');
  process.exit(1);
}

const now = new Date();
const zoned = (d) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
const Z = zoned(now);
const TODAY = `${Z.year}-${Z.month}-${Z.day}`;
const HOUR_NOW = Number(Z.hour) % 24;
const DONE_HOUR = HOUR_NOW - 3; // GA4 今天的数要几个小时才处理完
const DAY = 86400_000;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysAgo = (d) => Math.round((Date.parse(`${TODAY}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / DAY);

function noise(...parts) {
  let h = 2166136261;
  for (const c of parts.join('|')) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}
// 一天里各小时的人多人少（站点时区）
const HOUR_W = Array.from({ length: 24 }, (_, h) => 0.3 + 0.7 * Math.max(0, Math.cos(((h - 15) / 24) * 2 * Math.PI)));
const HOUR_SUM = HOUR_W.reduce((a, b) => a + b, 0);

/** 一个媒体资源一天的数（整天），越近越多，周末少一点 */
function dayStats(p, day) {
  const k = daysAgo(day);
  if (k < 0 || k > p.since) return null;
  const trend = 0.55 + 0.45 * (1 - Math.min(k, 120) / 120);
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  const users = p.base * trend * (dow === 0 || dow === 6 ? 0.82 : 1) * (0.85 + 0.3 * noise(p.property, day));
  const n = noise(p.property, day, 'm');
  const sessions = users * (1.16 + 0.1 * n);
  const views = sessions * (2.3 + 0.6 * n);
  return { activeUsers: users, newUsers: users * (0.7 + 0.08 * n), sessions, screenPageViews: views, eventCount: views * (3 + 0.4 * n), userEngagementDuration: sessions * (48 + 30 * n) };
}
/** 某天某个钟点的数；今天还没处理完的钟点是 null */
function hourStats(p, day, h) {
  if (day === TODAY && h > DONE_HOUR) return null;
  const d = dayStats(p, day);
  if (!d) return null;
  const w = (HOUR_W[h] / HOUR_SUM) * (0.85 + 0.3 * noise(p.property, day, h));
  return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v * w]));
}

const range = (r) => {
  const out = [];
  for (let d = r.startDate; d <= r.endDate; d = addDays(d, 1)) out.push(d);
  return out;
};
const hourCap = (body) => {
  const v = body.dimensionFilter?.filter?.numericFilter?.value?.int64Value;
  return v === undefined ? 23 : Number(v);
};
/** 一段时间加起来；activeUsers、newUsers 按人去重，多天的不能直接相加，打个折 */
function totalOf(p, days, cap) {
  const t = { activeUsers: 0, newUsers: 0, sessions: 0, screenPageViews: 0, eventCount: 0, userEngagementDuration: 0 };
  for (const day of days) {
    for (let h = 0; h <= cap; h++) {
      const x = hourStats(p, day, h);
      if (x) for (const k of Object.keys(t)) t[k] += x[k];
    }
  }
  if (days.length > 1) {
    t.activeUsers *= 0.9;
    t.newUsers *= 0.94;
  }
  return t;
}

// 分维度的表：[值, 占比]（按 GA4 的写法）
const SHARE = {
  sessionSource: [[['google'], 0.5], [['(direct)'], 0.25], [['reddit.com'], 0.06], [['bing'], 0.05], [['chatgpt.com'], 0.05], [['techdaily.example'], 0.03], [['perplexity.ai'], 0.02]],
  sessionSourceMedium: [[['google / organic'], 0.5], [['(direct) / (none)'], 0.25], [['reddit.com / referral'], 0.06], [['bing / organic'], 0.05], [['chatgpt.com / referral'], 0.05], [['techdaily.example / referral'], 0.03], [['perplexity.ai / referral'], 0.02], [['newsletter / email'], 0.01]],
  firstUserSourceMedium: [[['google / organic'], 0.54], [['(direct) / (none)'], 0.22], [['reddit.com / referral'], 0.07], [['chatgpt.com / referral'], 0.05], [['bing / organic'], 0.05], [['techdaily.example / referral'], 0.03], [['perplexity.ai / referral'], 0.02]],
  'countryId,country': [[['US', 'United States'], 0.33], [['IN', 'India'], 0.1], [['GB', 'United Kingdom'], 0.07], [['DE', 'Germany'], 0.06], [['BR', 'Brazil'], 0.05], [['CA', 'Canada'], 0.04], [['PH', 'Philippines'], 0.04], [['JP', 'Japan'], 0.03], [['FR', 'France'], 0.03], [['AU', 'Australia'], 0.03], [['ES', 'Spain'], 0.02], [['MX', 'Mexico'], 0.02], [['NL', 'Netherlands'], 0.02]],
  pageTitle: [[['Home'], 0.36], [['Pricing'], 0.14], [['How to restore old photos'], 0.13], [['Remove scratches from photos'], 0.09], [['Colorize black and white photos'], 0.09], [['Fix blurry photos'], 0.07], [['Sign in'], 0.06], [['Dashboard'], 0.06]],
  'city,countryId': [[['Los Angeles', 'US'], 0.04], [['London', 'GB'], 0.035], [['New York', 'US'], 0.03], [['Mumbai', 'IN'], 0.025], [['Toronto', 'CA'], 0.02], [['São Paulo', 'BR'], 0.02], [['Berlin', 'DE'], 0.018], [['Manila', 'PH'], 0.018]],
  eventName: [[['page_view'], 0.34], [['user_engagement'], 0.22], [['session_start'], 0.16], [['scroll'], 0.12], [['first_visit'], 0.08], [['click'], 0.05], [['generate_image'], 0.02], [['purchase'], 0.002]],
  deviceCategory: [[['desktop'], 0.56], [['mobile'], 0.42], [['tablet'], 0.02]],
  newVsReturning: [[['new'], 0.68], [['returning'], 0.32]],
};

// 页面标题按站分（上面那份是修图站的）
const TITLES = {
  'avatarly.example': [[['Home'], 0.38], [['AI Headshot Generator'], 0.2], [['Anime Avatar Maker'], 0.15], [['Pricing'], 0.1], [['ホーム'], 0.07], [['LinkedIn headshot tips'], 0.05], [['Dashboard'], 0.05]],
  'subcap.example': [[['Home'], 0.42], [['YouTube Subtitle Generator'], 0.2], [['Pricing'], 0.12], [['How to add subtitles to a video'], 0.1], [['Translate SRT files'], 0.08], [['Dashboard'], 0.08]],
  'tunebox.example': [[['Home'], 0.6], [['Create music'], 0.3], [['Pricing'], 0.1]],
};

function report(p, body) {
  const ranges = body.dateRanges || [{ startDate: TODAY, endDate: TODAY, name: 'cur' }];
  const multi = ranges.length > 1;
  const dims = (body.dimensions || []).map((d) => d.name);
  const mets = (body.metrics || []).map((m) => m.name);
  const cap = hourCap(body);
  const rows = [];
  const totals = [];
  const row = (vals, name, m) => rows.push({ dimensionValues: [...vals, ...(multi ? [name] : [])].map((value) => ({ value: String(value) })), metricValues: mets.map((k) => ({ value: String(Math.round(m[k] || 0)) })) });
  for (const r of ranges) {
    const name = r.name || 'cur';
    const days = range(r);
    const tot = totalOf(p, days, cap);
    const first = dims[0];
    if (first === 'nthDay' || first === 'hour') {
      const slots = first === 'nthDay' ? days.map((d, i) => [String(i).padStart(4, '0'), totalOf(p, [d], cap)]) : Array.from({ length: 24 }, (_, h) => {
        const t = { activeUsers: 0, newUsers: 0, sessions: 0, screenPageViews: 0, eventCount: 0, userEngagementDuration: 0 };
        let any = false;
        for (const d of days) {
          const x = h <= cap ? hourStats(p, d, h) : null;
          if (x) {
            any = true;
            for (const k of Object.keys(t)) t[k] += x[k];
          }
        }
        return any ? [String(h), t] : null;
      }).filter(Boolean);
      for (const [v, m] of slots) {
        if (dims[1] === 'newVsReturning') for (const [[k], s] of SHARE.newVsReturning) row([v, k], name, { activeUsers: m.activeUsers * s });
        else row([v], name, m);
      }
    } else if (dims.length) {
      const key = dims.join(',');
      const list = (key === 'pageTitle' && TITLES[p.domain]) || SHARE[key] || [];
      for (const [vals, s] of list) {
        const jitter = 0.9 + 0.2 * noise(p.property, name, vals.join());
        row(vals, name, Object.fromEntries(mets.map((k) => [k, tot[k] * s * jitter])));
      }
    } else row([], name, tot);
    if (body.metricAggregations) totals.push({ dimensionValues: [...dims.map(() => ({ value: 'RESERVED_TOTAL' })), ...(multi ? [{ value: name }] : [])], metricValues: mets.map((k) => ({ value: String(Math.round(tot[k] || 0)) })) });
  }
  return { dimensionHeaders: [...dims, ...(multi ? ['dateRange'] : [])].map((name) => ({ name })), metricHeaders: mets.map((name) => ({ name })), rows, totals, rowCount: rows.length };
}

/** 实时：过去 30 分钟，按分钟、按国家 */
function realtime(p, body) {
  const dims = (body.dimensions || []).map((d) => d.name);
  const perMin = (dayStats(p, TODAY)?.activeUsers || 0) / 1440 * (HOUR_W[HOUR_NOW] / (HOUR_SUM / 24));
  const total = Math.max(3, Math.round(perMin * 30 * 0.8));
  const rows = [];
  if (!dims.length) rows.push({ dimensionValues: [], metricValues: [{ value: String(total) }] });
  else if (dims[0] === 'minutesAgo') {
    for (let m = 0; m < 30; m++) {
      const v = Math.round(perMin * (0.4 + 1.2 * noise(p.property, TODAY, HOUR_NOW, m)));
      if (v) rows.push({ dimensionValues: [{ value: String(m).padStart(2, '0') }], metricValues: [{ value: String(v) }] });
    }
  } else {
    let left = total;
    for (const [vals, s] of SHARE['countryId,country'].slice(0, 6)) {
      const v = Math.min(left, Math.max(1, Math.round(total * s * 1.4)));
      left -= v;
      if (v) rows.push({ dimensionValues: vals.map((value) => ({ value })), metricValues: [{ value: String(v) }] });
    }
  }
  return { dimensionHeaders: dims.map((name) => ({ name })), metricHeaders: [{ name: 'activeUsers' }], rows, rowCount: rows.length };
}

let input = '';
for await (const c of process.stdin) input += c;
const { calls = [] } = JSON.parse(input || '{}');
const results = calls.map((c) => {
  const p = PROPS.find((x) => x.property === String(c.property));
  if (!p) return { ok: false, error: `GA4 403：没有媒体资源 ${c.property} 的权限` };
  try {
    if (c.kind === 'batch') return { ok: true, data: { reports: (c.body.requests || []).map((b) => report(p, b)) } };
    if (c.kind === 'realtime') return { ok: true, data: realtime(p, c.body) };
    return { ok: true, data: report(p, c.body) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
console.log(JSON.stringify({ results }));
