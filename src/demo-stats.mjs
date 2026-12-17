// 示例用的假业务数据（src/demo.mjs 把 JOT_SITE_STATS 指到这里）。参数、输出和真的业务库只读脚本一样：
// 注册、生成、积分、付费订单、新注册的人、下单没付的、注册来源。
// 数按日期算出来：同一天每次打开都一样，日期跟着今天走。按 UTC 分天，和真脚本一样。不联网。
//
// 故事和示例记录对得上：修图站 12 天前接上 Creem，订单从那天开始，三档 $9 / $19 / $39；
// 配乐站上周才放出去试用，Stripe 还卡着，只有注册和生成，没有订单。
// 头像站是一年多前上线的老站，Stripe 收款，订单最多；字幕站半年前上线，Creem 收款，在推广。
import { demoWorkRows } from './demo-works.mjs';

const argv = process.argv.slice(2);
const opt = (k) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const fail = (m) => {
  console.error(m);
  process.exit(1);
};

const SITES = {
  photofix: {
    since: 400, signups: 26, orders: 5, paySince: 12, gift: 10, cost: 2, failRate: 0.05, kind: 'image', provider: 'creem', prefix: 'PF',
    plans: [['Starter', 900, 100, 50], ['Advanced', 1900, 250, 35], ['Pro', 3900, 600, 15]],
    models: [['restore-v2', 0.44], ['colorize', 0.26], ['scratch-fix', 0.18], ['upscale-4x', 0.12]],
    locales: [['en', 0.9], ['zh', 0.1]],
    pages: [['/', 0.4], ['/blog/restore-old-photos', 0.18], ['/pricing', 0.12], ['/blog/remove-scratches-from-photos', 0.1], ['/blog/colorize-black-and-white-photos', 0.1], ['/blog/fix-blurry-photos', 0.1]],
    fails: [
      ['Content safety blocked this request', 'failed', 0.38],
      ['Upstream timeout after 120s', 'failed', 0.27],
      ['Image too large (max 20 MB)', 'failed', 0.2],
      ['Face not detected, cannot restore', 'failed', 0.15],
    ],
  },
  avatarly: {
    since: 430, signups: 64, orders: 17, paySince: 400, gift: 5, cost: 1, failRate: 0.04, kind: 'image', provider: 'stripe', prefix: 'AV',
    plans: [['Basic', 600, 60, 45], ['Plus', 1200, 150, 38], ['Studio', 2900, 500, 17]],
    models: [['headshot-pro', 0.5], ['anime-avatar', 0.3], ['linkedin-photo', 0.2]],
    locales: [['en', 0.72], ['ja', 0.16], ['es', 0.12]],
    pages: [['/', 0.42], ['/ai-headshot', 0.2], ['/anime-avatar', 0.14], ['/pricing', 0.1], ['/ja/', 0.08], ['/blog/linkedin-headshot-tips', 0.06]],
    fails: [
      ['No face found in upload', 'failed', 0.45],
      ['Upstream timeout after 90s', 'failed', 0.35],
      ['Content safety blocked this request', 'failed', 0.2],
    ],
  },
  subcap: {
    since: 210, signups: 18, orders: 6, paySince: 150, gift: 30, cost: 3, failRate: 0.07, kind: 'video', provider: 'creem', prefix: 'SC',
    plans: [['Creator', 1000, 120, 55], ['Team', 2400, 400, 35], ['Agency', 4900, 1000, 10]],
    models: [['whisper-large', 0.7], ['translate-srt', 0.3]],
    locales: [['en', 0.8], ['es', 0.1], ['pt', 0.1]],
    pages: [['/', 0.48], ['/youtube-subtitles', 0.22], ['/pricing', 0.12], ['/blog/add-subtitles-to-video', 0.1], ['/translate-srt', 0.08]],
    fails: [
      ['Video has no audio track', 'failed', 0.5],
      ['Upstream timeout after 300s', 'failed', 0.3],
      ['User cancelled', 'cancelled', 0.2],
    ],
  },
  tunebox: {
    since: 9, signups: 4, orders: 0, paySince: -1, gift: 15, cost: 5, failRate: 0.11, kind: 'music',
    models: [['mood-music', 0.72], ['loop-gen', 0.28]],
    locales: [['en', 1]],
    pages: [['/', 0.62], ['/create', 0.3], ['/pricing', 0.08]],
    fails: [
      ['Upstream timeout after 300s', 'failed', 0.55],
      ['Video has no audio track', 'failed', 0.25],
      ['User cancelled', 'cancelled', 0.2],
    ],
  },
};

if (argv.includes('--list')) {
  console.log(Object.keys(SITES).map((s) => `${s}\tdemo`).join('\n'));
  process.exit(0);
}

const site = opt('site');
const metric = opt('metric') || 'overview';
const days = Number(opt('days') || 7);
const S = SITES[site];
if (!S) fail(`没有这个站：${site}`);
if (!Number.isInteger(days) || days < 1 || days > 400) fail('--days 不对');

// ---------- 日期（UTC） ----------

const NOW = Date.now();
const DAY = 86400_000;
const HOUR = 3600_000;
const iso = (t) => new Date(t).toISOString().slice(0, 19);
const TODAY = iso(NOW).slice(0, 10);
const T0 = Date.parse(`${TODAY}T00:00:00Z`);
const ago = (k) => iso(T0 - k * DAY).slice(0, 10);
const agoOf = (day) => Math.round((T0 - Date.parse(`${day}T00:00:00Z`)) / DAY);
const windowDays = (n) => Array.from({ length: n }, (_, i) => ago(n - 1 - i));

function hash(...parts) {
  let h = 2166136261;
  for (const c of `${site}|${parts.join('|')}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
const rnd = (...p) => (hash(...p) % 10007) / 10007;
const pick = (list, r) => {
  let acc = 0;
  const total = list.reduce((a, x) => a + x.at(-1), 0);
  for (const x of list) {
    acc += x.at(-1) / total;
    if (r < acc) return x;
  }
  return list.at(-1);
};

// 一天里各小时的人多人少：美国下午、欧洲晚上最多
const HOUR_W = Array.from({ length: 24 }, (_, h) => 0.35 + 0.65 * Math.max(0, Math.cos(((h - 19) / 24) * 2 * Math.PI)));
const HOUR_SUM = HOUR_W.reduce((a, b) => a + b, 0);
const HOURS = HOUR_W.map((w, h) => [h, w]);
/** 一天里的某个时刻（按上面的人多人少分） */
const timeIn = (day, ...p) => {
  const [h] = pick(HOURS, rnd(...p, 'h'));
  return Date.parse(`${day}T00:00:00Z`) + h * HOUR + Math.floor(rnd(...p, 'm') * HOUR);
};

/** 这一天的热度：越近越多，周末少一点（和假的访客统计一个走势） */
function level(day) {
  const k = agoOf(day);
  if (k < 0 || k > S.since) return 0;
  const trend = 0.55 + 0.45 * (1 - Math.min(k, 120) / 120);
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  return trend * (dow === 0 || dow === 6 ? 0.82 : 1) * (0.8 + 0.4 * rnd(day, 'lv'));
}

// ---------- 人：每天注册的、付的钱、没付成的单 ----------

const FIRST = ['Emma', 'Liam', 'Olivia', 'Noah', 'Ava', 'Lucas', 'Mia', 'Ethan', 'Sofia', 'Mateo', 'Chloe', 'Arjun', 'Hannah', 'Leo', 'Yuki', 'Priya', 'Jonas', 'Clara', 'Diego', 'Nina', 'Omar', 'Grace', 'Felix', 'Ines', 'Ravi', 'Zoe', 'Tom', 'Lena', 'Kai', 'Maya'];
const LAST = 'WKMRSTBLPHDGNCF';
const COUNTRIES = [['US', 34], ['IN', 9], ['GB', 7], ['DE', 6], ['BR', 5], ['CA', 4], ['PH', 4], ['JP', 3], ['FR', 3], ['AU', 3], ['ES', 2], ['MX', 2], ['NL', 2]];
// 从哪来：[utm_source, utm_medium, 引荐页, 落地页（空 = 按站的页面分）, 占比]
const CHANNELS = [
  [null, null, 'https://www.google.com/', null, 44],
  [null, null, null, '/', 18],
  ['chatgpt.com', null, 'https://chatgpt.com/', '/', 5],
  [null, null, 'https://www.reddit.com/', '/blog/restore-old-photos', 6],
  [null, null, 'https://www.bing.com/', null, 5],
  [null, null, 'https://techdaily.example/restore-old-photos-with-ai', '/', 3],
  [null, null, 'https://www.perplexity.ai/', '/', 2],
  ['newsletter', 'email', null, '/pricing', 2],
  [null, null, null, null, 12], // 没记到
];
// 另外两个老站的来源：头像站社交来的多、还投了点搜索广告，字幕站 YouTube 和 AI 推荐来的多（最后一项都是没记到）
const CHANNELS_OF = {
  avatarly: [
    [null, null, 'https://www.google.com/', null, 38],
    [null, null, null, '/', 16],
    ['chatgpt.com', null, 'https://chatgpt.com/', '/', 6],
    [null, null, 'https://www.tiktok.com/', '/anime-avatar', 7],
    [null, null, 'https://www.instagram.com/', '/', 5],
    [null, null, 'https://www.bing.com/', null, 4],
    [null, null, 'https://www.perplexity.ai/', '/', 2],
    ['producthunt', null, 'https://www.producthunt.com/', '/', 3],
    ['newsletter', 'email', null, '/pricing', 2],
    ['google', 'cpc', 'https://www.google.com/', '/anime-avatar', 4], // 投了 Google 搜索广告
    [null, null, null, null, 9],
  ],
  subcap: [
    [null, null, 'https://www.google.com/', null, 40],
    [null, null, null, '/', 17],
    ['chatgpt.com', null, 'https://chatgpt.com/', '/', 9],
    [null, null, 'https://www.youtube.com/', '/youtube-subtitles', 8],
    [null, null, 'https://www.bing.com/', null, 4],
    [null, null, 'https://www.perplexity.ai/', '/', 3],
    [null, null, 'https://www.reddit.com/', '/blog/add-subtitles-to-video', 4],
    [null, null, null, null, 10],
  ],
};

const memo = new Map();
const cached = (key, f) => (memo.has(key) ? memo.get(key) : memo.set(key, f()).get(key));

/** 这一天注册的人（今天只到现在） */
function signupsOn(day) {
  return cached(`s|${day}`, () => {
    const n = Math.round(S.signups * level(day));
    const out = [];
    for (let i = 0; i < n; i++) {
      const t = timeIn(day, day, i);
      if (t > NOW) continue;
      const first = FIRST[hash(day, i, 'f') % FIRST.length];
      const last = LAST[hash(day, i, 'l') % LAST.length];
      const chs = CHANNELS_OF[site] || CHANNELS;
      const ch = pick(chs, rnd(day, i, 'c'));
      const known = ch !== chs.at(-1);
      const landing = !known ? null : (site === 'photofix' && ch[3]) || (site !== 'photofix' ? (ch[3] && (CHANNELS_OF[site] || ch[3] === '/' || ch[3] === '/pricing') ? ch[3] : pick(S.pages, rnd(day, i, 'p'))[0]) : agoOf(day) > 9 && rnd(day, i, 'b') < 0.6 ? '/' : pick(S.pages, rnd(day, i, 'p'))[0]);
      out.push({
        key: `${day}|${i}`,
        t,
        name: `${first} ${last}.`,
        email: `${first.toLowerCase()}.${last.toLowerCase()}${100 + (hash(day, i, 'n') % 900)}@${['example.com', 'example.org', 'example.net'][hash(day, i, 'd') % 3]}`,
        verified: rnd(day, i, 'v') < 0.86,
        locale: pick(S.locales, rnd(day, i, 'lo'))[0],
        country: pick(COUNTRIES, rnd(day, i, 'co'))[0],
        tasks: rnd(day, i, 'u') < 0.24 ? 0 : 1 + Math.floor(rnd(day, i, 'k') ** 2 * 24),
        src: known
          ? { source: ch[0], medium: ch[1], campaign: ch[1] === 'email' ? 'december-tips' : ch[1] === 'cpc' ? 'anime-avatar-us' : null, landing, referrer: ch[2], first_visit: iso(t - Math.floor(rnd(day, i, 'fv') * 3 * DAY)) }
          : { source: null, medium: null, campaign: null, landing: null, referrer: null, first_visit: null },
      });
    }
    return out;
  });
}

/** 付钱的人多半是这几天注册的：往前 0–3 天里挑一个，要早于付款时间 */
function payer(day, j, t, salt) {
  for (let lag = Math.floor(rnd(day, j, salt, 'lag') * 4); lag < 8; lag++) {
    const list = signupsOn(ago(agoOf(day) + lag)).filter((p) => p.t < t - 10 * 60_000 && p.tasks > 0);
    if (list.length) return list[hash(day, j, salt, 'who') % list.length];
  }
  return null;
}

const PLANS = (S.plans || []).map(([product, amount, credits, w]) => ({ product, amount, credits, w }));
const orderNo = (t, ...p) => `${S.prefix || 'XX'}${iso(t).slice(2, 10).replace(/-/g, '')}${String(hash(...p, 'no') % 100000).padStart(5, '0')}`;

/** 这一天付了钱的单和没付成的单（修图站接上 Creem 之后才有） */
function ordersOn(day) {
  return cached(`o|${day}`, () => {
    const k = agoOf(day);
    if (S.paySince < 0 || k > S.paySince || k < 0) return { paid: [], open: [] };
    const paid = [];
    const open = [];
    const n = Math.round(S.orders * level(day) * (k === S.paySince ? 0.5 : 1));
    for (let j = 0; j < n; j++) {
      const t = timeIn(day, day, j, 'o');
      if (t > NOW) continue;
      const who = payer(day, j, t, 'o');
      if (!who) continue;
      const plan = pick(PLANS.map((p) => [p, p.w]), rnd(day, j, 'plan'))[0];
      const sub = rnd(day, j, 'sub') < 0.65;
      const o = {
        order_no: orderNo(t, day, j), t, who, plan, sub,
        tasks_before: Math.max(1, Math.round(who.tasks * (0.3 + 0.5 * rnd(day, j, 'tb')))),
      };
      paid.push(o);
      // 四个里有一个先开了结账页没付，过一会儿又回来付了
      if (rnd(day, j, 'retry') < 0.25) open.push({ ...o, order_no: orderNo(t - HOUR, day, j, 'x'), t: t - (10 + Math.floor(rnd(day, j, 'gap') * 40)) * 60_000, status: 'created', later: o });
    }
    const m = Math.round(n * 0.7 * (0.7 + 0.6 * rnd(day, 'open')));
    for (let j = 0; j < m; j++) {
      const t = timeIn(day, day, j, 'c');
      if (t > NOW) continue;
      const who = payer(day, j, t, 'c');
      if (!who) continue;
      const plan = pick(PLANS.map((p) => [p, p.w]), rnd(day, j, 'cplan'))[0];
      const status = NOW - t < 2 * HOUR ? 'pending' : rnd(day, j, 'st') < 0.15 ? 'failed' : 'created';
      open.push({ order_no: orderNo(t, day, j, 'c'), t, who, plan, sub: rnd(day, j, 'csub') < 0.65, status, tasks_before: who.tasks });
    }
    return { paid, open };
  });
}

/** 最近 92 天里每个人付过的单（按注册的 key） */
function ordersByPerson() {
  return cached('byPerson', () => {
    const by = new Map();
    for (let k = 0; k <= Math.max(0, S.paySince); k++) {
      const { paid, open } = ordersOn(ago(k));
      for (const o of [...paid.map((x) => ({ ...x, status: 'paid' })), ...open]) by.set(o.who.key, [...(by.get(o.who.key) || []), o]);
    }
    return by;
  });
}

const srcCols = (p) => ({ src_source: p.src.source, src_medium: p.src.medium, src_campaign: p.src.campaign, src_landing: p.src.landing, src_referrer: p.src.referrer, src_first_visit: p.src.first_visit });

// ---------- 按小时的数，按天的都由它加起来 ----------

const PART_OF_NOW = (NOW % HOUR) / HOUR;
function hourRow(day, h) {
  const start = Date.parse(`${day}T00:00:00Z`) + h * HOUR;
  if (start > NOW) return null;
  const part = NOW - start < HOUR ? PART_OF_NOW : 1;
  const lv = level(day);
  const inHour = (t) => t >= start && t < start + HOUR && t <= NOW;
  const signups = signupsOn(day).filter((p) => inHour(p.t)).length;
  // 一天的任务数大约是注册数的 10 倍（老用户也在用），按小时的人多人少分
  // 小站一小时只有一两个任务，四舍五入会全变成 0：按随机数决定进不进位
  const usage = Math.floor(S.signups * 10 * lv * (HOUR_W[h] / HOUR_SUM) * (0.8 + 0.4 * rnd(day, h, 'us')) * part + rnd(day, h, 'ur'));
  const failed = Math.min(usage, Math.floor(usage * S.failRate * (0.5 + rnd(day, h, 'f')) + rnd(day, h, 'fr')));
  const gens = usage - failed;
  return {
    hour: iso(start).slice(0, 13) + ':00',
    signups,
    active_users: Math.round(usage / 2.6),
    generations: gens,
    usage_count: usage,
    refund_count: failed,
    credits_used: gens * S.cost,
    paid_payments: ordersOn(day).paid.filter((o) => inHour(o.t)).length,
  };
}
const hoursOf = (day) => cached(`h|${day}`, () => Array.from({ length: 24 }, (_, h) => hourRow(day, h)).filter(Boolean));
const SUM_KEYS = ['signups', 'generations', 'usage_count', 'refund_count', 'credits_used', 'paid_payments'];
function dayRow(day, hours = hoursOf(day)) {
  const r = { day };
  for (const k of SUM_KEYS) r[k] = hours.reduce((a, x) => a + x[k], 0);
  // 一天的活跃用户不是每小时相加（同一个人会算好几次）
  r.active_users = Math.round(r.usage_count / 4.2);
  return Object.fromEntries(['day', 'signups', 'active_users', 'generations', 'usage_count', 'refund_count', 'credits_used', 'paid_payments'].map((k) => [k, r[k]]));
}

const successRate = (u, f) => (u ? Math.round((1 - f / u) * 10000) / 10000 : null);
const failRate = (c, f) => (c + f ? Math.round((f / (c + f)) * 10000) / 10000 : null);
function summarize(rows) {
  if (!rows.length || !('day' in rows[0])) return null;
  const total = { day: '合计' };
  for (const key of Object.keys(rows[0])) {
    if (key === 'day' || key === 'success_rate' || key === 'fail_rate') continue;
    if (key === 'model') total[key] = '（全部）';
    else if (key === 'active_users') total[key] = null;
    else if (key === 'total_users') total[key] = rows.at(-1)[key];
    else total[key] = rows.reduce((sum, row) => sum + Number(row[key] ?? 0), 0);
  }
  if ('usage_count' in total) total.success_rate = successRate(total.usage_count, total.refund_count);
  if ('completed' in total) total.fail_rate = failRate(total.completed, total.failed);
  return total;
}
const withRate = (rows) => rows.map((r) => ('usage_count' in r ? { ...r, success_rate: successRate(r.usage_count, r.refund_count) } : 'completed' in r ? { ...r, fail_rate: failRate(r.completed, r.failed) } : r));

/** 按几列合计（--by），和真脚本一样数字相加 */
function rollup(rows) {
  const by = opt('by');
  if (!by) return rows;
  const keys = by.split(',');
  const m = new Map();
  for (const r of rows) {
    const key = keys.map((k) => r[k]).join('\u0001');
    const g = m.get(key) || Object.fromEntries(keys.map((k) => [k, r[k]]));
    for (const [k, v] of Object.entries(r)) if (typeof v === 'number' && !keys.includes(k)) g[k] = (g[k] || 0) + v;
    m.set(key, g);
  }
  return [...m.values()];
}

// 只看一天（--day）：窗口里只留那一天
const span = () => (opt('day') ? [opt('day')] : windowDays(days));
const share = (list, i, day, salt) => list[i][1] * (0.85 + 0.3 * rnd(day, list[i][0], salt));

function modelDay(day) {
  const d = dayRow(day);
  return S.models.map(([model], i) => {
    const tasks = Math.round(d.usage_count * share(S.models, i, day, 'mt'));
    const failed = Math.min(tasks, Math.round(d.refund_count * share(S.models, i, day, 'mf')));
    return { day, model, tasks, completed: tasks - failed, failed };
  });
}

/** 修图站的作品：个数照每小时的成功生成（作品墙每天的数和数据页对得上） */
const photofixWorks = ({ days: n, limit, before = null, model = null, status = 'success' }) => demoWorkRows({
  now: NOW, days: n, limit, before, model, status, models: S.models, fails: S.fails, people: signupsOn, hash,
  perHour: (day) => hoursOf(day).map((r) => [Date.parse(`${r.hour}:00Z`), r.generations, r.refund_count]),
});

const metrics = {
  overview: () => windowDays(days).map((d) => dayRow(d)),
  signups: () => {
    // 累计用户：从开站到今天注册的总数，往前每天减掉那天之后注册的
    let total = 0;
    for (let k = 0; k <= S.since; k++) total += signupsOn(ago(k)).length;
    const list = windowDays(days).map((day) => ({ day, signups: signupsOn(day).length }));
    let after = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      list[i].total_users = total - after;
      after += list[i].signups;
    }
    return list;
  },
  hourly: () => windowDays(Math.min(days, 31)).flatMap((d) => hoursOf(d)),
  sofar: () => {
    // 每天只算到现在这个时刻
    const cut = NOW - T0;
    return windowDays(days).map((day) => {
      const end = Date.parse(`${day}T00:00:00Z`) + cut;
      const hours = hoursOf(day).filter((h) => Date.parse(`${h.hour}:00Z`) < end).map((h) => {
        const start = Date.parse(`${h.hour}:00Z`);
        if (end - start >= HOUR || day === TODAY) return h;
        // 现在这个小时：昨天也只算到同一分钟
        const f = (end - start) / HOUR;
        const inPart = (t) => t >= start && t < end;
        const usage = Math.round(h.usage_count * f);
        const failed = Math.round(h.refund_count * f);
        return { ...h, signups: signupsOn(day).filter((p) => inPart(p.t)).length, usage_count: usage, refund_count: failed, generations: usage - failed, credits_used: (usage - failed) * S.cost, paid_payments: ordersOn(day).paid.filter((o) => inPart(o.t)).length };
      });
      return { ...dayRow(day, hours), until_time: iso(NOW).slice(11, 16) };
    });
  },
  success: () => windowDays(days).map((day) => {
    const d = dayRow(day);
    return { day, usage_count: d.usage_count, refund_count: d.refund_count, excluded_usage_count: 0, excluded_refund_count: 0 };
  }),
  usage: () => {
    const by = new Map();
    for (const day of span()) {
      for (const m of modelDay(day)) {
        const g = by.get(m.model) || { kind: S.kind, model: m.model, tasks: 0, outputs: 0, days_active: 0, excluded_tasks: 0 };
        g.tasks += m.tasks;
        g.outputs += m.completed * (S.kind === 'music' ? 2 : 1);
        if (m.tasks) g.days_active++;
        by.set(m.model, g);
      }
    }
    return [...by.values()].sort((a, b) => b.tasks - a.tasks);
  },
  health: () => windowDays(days).flatMap((day) => modelDay(day).map((m) => {
    const pending = day === TODAY ? hash(day, m.model, 'pd') % 3 : 0;
    return { day, model: m.model, completed: m.completed, failed: m.failed, pending, excluded: 0, excluded_completed: 0, excluded_failed: 0 };
  })),
  credits: () => {
    const t = { USAGE: [0, 0], REFUND: [0, 0], REGISTER_GIFT: [0, 0], SUBSCRIPTION: [0, 0], PURCHASE_PACKAGE: [0, 0] };
    const add = (k, n, c) => { t[k][0] += n; t[k][1] += c; };
    for (const day of span()) {
      const d = dayRow(day);
      add('USAGE', d.usage_count, -d.usage_count * S.cost);
      add('REFUND', d.refund_count, d.refund_count * S.cost);
      add('REGISTER_GIFT', d.signups, d.signups * S.gift);
      for (const o of ordersOn(day).paid) add(o.sub ? 'SUBSCRIPTION' : 'PURCHASE_PACKAGE', 1, o.plan.credits);
    }
    return Object.entries(t).filter(([, [n]]) => n).map(([type, [tx_count, credits]]) => ({ type, tx_count, credits })).sort((a, b) => b.tx_count - a.tx_count);
  },
  payments: () => {
    const by = new Map();
    const add = (type, status, paid) => {
      const k = `${type}|${status}`;
      const g = by.get(k) || { type, status, paid, payments: 0 };
      g.payments++;
      by.set(k, g);
    };
    for (const day of span()) {
      const { paid, open } = ordersOn(day);
      for (const o of paid) add(o.sub ? 'subscription' : 'one-time', 'paid', true);
      for (const o of open) add(o.sub ? 'subscription' : 'one-time', o.status, false);
    }
    return [...by.values()].sort((a, b) => b.payments - a.payments);
  },
  fails: () => {
    const all = windowDays(days).flatMap(modelDay);
    const out = [];
    for (const [reason, status, w] of S.fails) {
      for (const [model] of S.models) {
        const tasks = Math.round(all.filter((m) => m.model === model).reduce((a, m) => a + m.failed, 0) * w);
        if (!tasks) continue;
        const last = NOW - Math.floor(rnd(reason, model, 'la') * 20 * HOUR);
        out.push({ reason, model, status, tasks, excluded: 0, last_at: iso(last) });
      }
    }
    return out.sort((a, b) => b.tasks - a.tasks);
  },
  sources: () => {
    const by = new Map();
    const orders = ordersByPerson();
    for (const day of windowDays(days)) {
      for (const p of signupsOn(day)) {
        const host = p.src.referrer ? new URL(p.src.referrer).hostname.replace(/^www\./, '') : '(none)';
        const row = { source: p.src.source || '(none)', landing_page: p.src.landing || '(unknown)', referrer: host, country: p.src.landing ? p.country : '(unknown)' };
        const key = Object.values(row).join('|');
        const g = by.get(key) || { ...row, signups: 0, generators: 0, payers: 0, paid_orders: 0, revenue_cents: 0 };
        const paid = (orders.get(p.key) || []).filter((o) => o.status === 'paid');
        g.signups++;
        if (p.tasks) g.generators++;
        if (paid.length) g.payers++;
        g.paid_orders += paid.length;
        g.revenue_cents += paid.reduce((a, o) => a + o.plan.amount, 0);
        by.set(key, g);
      }
    }
    return rollup([...by.values()].sort((a, b) => b.signups - a.signups || b.revenue_cents - a.revenue_cents));
  },
  // 作品只有修图站有（假图见 demo-works.mjs）。成功的、失败的都按每小时的数编；还在生成的没有
  works: () => {
    const status = opt('status') || 'success';
    if (site !== 'photofix' || !['success', 'failed', 'all'].includes(status)) return [];
    const rows = photofixWorks({ days, limit: Number(opt('limit') || 60), before: opt('before'), model: opt('model'), status });
    return opt('kind') && opt('kind') !== 'image' ? [] : rows;
  },
  work_models: () => {
    if (site !== 'photofix') return { rows: [], users: [], unknown: [] };
    const a = opt('from') || '';
    const b = opt('to') || '';
    const list = photofixWorks({ days: Math.min(days + 1, 9), limit: 100000 }).filter((w) => `${w.created_at}Z` >= a && w.created_at < b.replace(/Z$/, ''));
    const by = new Map();
    const users = new Map();
    for (const w of list) {
      by.set(w.model, (by.get(w.model) || 0) + 1);
      const e = w.extra.user_email;
      if (!e) continue;
      const u = users.get(e) || { email: e, name: w.extra.user_name, image: null, tasks: 0, m: new Map() };
      u.tasks++;
      u.m.set(w.model, (u.m.get(w.model) || 0) + 1);
      users.set(e, u);
    }
    return {
      rows: [...by].map(([model, tasks]) => ({ kind: 'image', model, tasks })).sort((x, y) => y.tasks - x.tasks),
      users: [...users.values()].sort((x, y) => y.tasks - x.tasks).slice(0, 50).map(({ m, ...u }) => ({ ...u, by: [...m].map(([model, n]) => ['image', model, n]) })),
      unknown: [],
      pages: 1,
      partial: false,
    };
  },
  orders: () => {
    const limit = Number(opt('limit') || 500);
    const first = ordersByPerson();
    const list = windowDays(days).flatMap((d) => ordersOn(d).paid).sort((a, b) => b.t - a.t).slice(0, limit);
    return list.map((o) => {
      const mine = (first.get(o.who.key) || []).filter((x) => x.status === 'paid').sort((a, b) => a.t - b.t);
      const seq = mine.findIndex((x) => x.order_no === o.order_no) + 1 || 1;
      return {
        order_no: o.order_no,
        paid_at: iso(o.t),
        amount: o.plan.amount, currency: 'usd', paid_amount: o.plan.amount, paid_currency: 'usd',
        product: o.plan.product, plan: o.sub ? 'Monthly' : 'Credit pack',
        pay_type: o.sub ? 'subscription' : 'one-time', pay_interval: o.sub ? 'month' : 'one-time',
        provider: S.provider, credits: o.plan.credits, first_paid: seq === 1,
        customer_name: o.who.name, customer_email: o.who.email, country: o.who.country, invoice_url: null,
        order_seq: seq, user_orders: mine.length, user_paid_cents: mine.reduce((a, x) => a + x.plan.amount, 0),
        signup_at: iso(o.who.t), tasks_before: o.tasks_before,
        ...srcCols(o.who),
      };
    });
  },
  people: () => {
    const limit = Number(opt('limit') || 2000);
    const byPerson = ordersByPerson();
    const people = windowDays(days).flatMap(signupsOn).sort((a, b) => b.t - a.t);
    const signups = people.slice(0, limit).map((p) => {
      const mine = (byPerson.get(p.key) || []).sort((a, b) => a.t - b.t);
      const paid = mine.filter((o) => o.status === 'paid');
      const last = mine.at(-1);
      const bought = paid.reduce((a, o) => a + o.plan.credits, 0);
      return {
        signup_at: iso(p.t), name: p.name, email: p.email, email_verified: p.verified, locale: p.locale,
        tasks: p.tasks,
        credits_left: Math.max(0, S.gift + bought - p.tasks * S.cost),
        orders_all: mine.length, orders_paid: paid.length,
        paid_cents: paid.reduce((a, o) => a + o.plan.amount, 0), paid_currency: paid.length ? 'usd' : null,
        last_order_at: last ? iso(last.t) : null, last_order_status: last?.status || null, last_order_amount: last?.plan.amount ?? null,
        last_order_currency: last ? 'usd' : null, last_order_product: last?.plan.product || null,
        ...srcCols(p),
      };
    });
    // 按注册的小时：注册了几个、其中用过的、下过单的、付了钱的
    const stages = new Map();
    for (const p of people) {
      const hour = iso(p.t).slice(0, 13) + ':00:00';
      const g = stages.get(hour) || { hour, signups: 0, used: 0, ordered: 0, paid: 0 };
      const mine = byPerson.get(p.key) || [];
      g.signups++;
      if (p.tasks) g.used++;
      if (mine.length) g.ordered++;
      if (mine.some((o) => o.status === 'paid')) g.paid++;
      stages.set(hour, g);
    }
    const checkouts = windowDays(days).flatMap((d) => ordersOn(d).open).sort((a, b) => b.t - a.t).slice(0, limit).map((o) => ({
      order_no: o.order_no, created_at: iso(o.t), status: o.status,
      amount: o.plan.amount, currency: 'usd', product: o.plan.product, plan: o.sub ? 'Monthly' : 'Credit pack',
      pay_type: o.sub ? 'subscription' : 'one-time', pay_interval: o.sub ? 'month' : 'one-time', provider: S.provider,
      customer_name: o.who.name, customer_email: o.who.email, signup_at: iso(o.who.t), tasks_before: o.tasks_before,
      credits_left: Math.max(0, S.gift - o.who.tasks * S.cost), user_paid: o.later ? 0 : (byPerson.get(o.who.key) || []).filter((x) => x.status === 'paid' && x.t < o.t).length,
      later_paid_at: o.later ? iso(o.later.t) : null, later_order_no: o.later?.order_no || null, later_amount: o.later?.plan.amount ?? null,
      later_currency: o.later ? 'usd' : null, later_product: o.later?.plan.product || null,
      ...srcCols(o.who),
    }));
    return { rows: [], signups, stages: [...stages.values()].sort((a, b) => a.hour.localeCompare(b.hour)), checkouts };
  },
};

if (!metrics[metric]) fail(`指标只能是：${Object.keys(metrics).join('、')}`);
const got = metrics[metric]();
const body = Array.isArray(got) ? { rows: withRate(got) } : got;
// 按小时的、一行一个的不出合计（和真脚本一样）
const noTotal = ['hourly', 'sofar', 'works', 'work_models', 'fails', 'sources', 'orders', 'people'];
console.log(JSON.stringify({ site, metric, days, timezone: 'UTC', basis: 'tasks', total: noTotal.includes(metric) ? null : summarize(body.rows), ...body }));
