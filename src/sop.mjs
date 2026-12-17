// SOP 打卡。清单只读井然管家的 library/sop/daily.md，打卡记录存在 jr-agent 自己的 data/state/sop-log.json，不改 SOP 文件。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { addDays, BUTLER, dirs, isDate, localDate, localIso } from './config.mjs';

const SOP_FILE = path.join(BUTLER, 'library', 'sop', 'daily.md');
const LOG_FILE = path.join(dirs.state, 'sop-log.json');

/** 周一开头的一周 */
export function mondayOf(date) {
  const d = new Date(`${date}T00:00:00`);
  return addDays(date, -((d.getDay() + 6) % 7));
}

function flowValue(v) {
  const s = v.trim();
  if (s === 'null' || s === '') return null;
  if (s.startsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s.replace(/^"|"$/g, '');
    }
  }
  return s;
}

/** daily.md 的 frontmatter 里 items 是一行或多行的 YAML 流式写法，只解析这一种 */
export function parseSopItems(raw) {
  const fm = String(raw).match(/^---\n([\s\S]*?)\n---/);
  const block = fm?.[1].split(/^items:\s*$/m)[1];
  if (!block) return [];
  return block
    .split(/^\s*-\s*\{/m)
    .slice(1)
    .map((chunk) => {
      const body = chunk.slice(0, chunk.lastIndexOf('}')).replace(/\s*\n\s*/g, ' ');
      const item = {};
      for (const [, k, v] of body.matchAll(/(?:^|,)\s*(\w+):\s*("(?:[^"\\]|\\.)*"|[^,]*)/g)) item[k] = flowValue(v);
      return item;
    })
    .filter((x) => x.name)
    .map((x) => {
      // 名字里的括号是备注，打卡用不带备注的名字，备注改了也不丢记录
      const m = String(x.name).match(/^(.*?)（(.*)）$/);
      const remark = m ? m[2] : '';
      return {
        label: m ? m[1] : String(x.name),
        remark,
        freq: x.freq === 'weekly' ? 'weekly' : 'daily',
        owner: x.owner || '',
        link: /^https?:\/\//.test(x.link || '') ? x.link : null,
        link_name: x.link_name || '',
        needs_ok: /点头/.test(remark),
      };
    });
}

let itemCache = { mtime: -1, items: [] };
export function sopItems() {
  try {
    const mtime = fs.statSync(SOP_FILE).mtimeMs;
    if (mtime !== itemCache.mtime) itemCache = { mtime, items: parseSopItems(fs.readFileSync(SOP_FILE, 'utf8')) };
  } catch {
    itemCache = { mtime: -1, items: [] };
  }
  return itemCache.items;
}

function readLog() {
  try {
    const d = JSON.parse(fs.readFileSync(LOG_FILE, 'utf8'));
    return { daily: d.daily || {}, weekly: d.weekly || {} };
  } catch {
    return { daily: {}, weekly: {} };
  }
}

function writeLog(log) {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  const tmp = `${LOG_FILE}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(log, null, 1));
  fs.renameSync(tmp, LOG_FILE);
}

const badRequest = (msg) => Object.assign(new Error(msg), { status: 400 });

/** 勾选或取消。每周的项按所在周记一次；可以补勾过去，不能勾未来 */
export function setSop({ label, date, done, now = new Date() }) {
  if (!isDate(date)) throw badRequest('日期不对');
  if (date > localDate(now)) throw badRequest('还没到这一天');
  const item = sopItems().find((x) => x.label === label);
  if (!item) throw badRequest('SOP 里没有这一项');
  const log = readLog();
  const bucket = item.freq === 'weekly' ? log.weekly : log.daily;
  const key = item.freq === 'weekly' ? mondayOf(date) : date;
  if (done) (bucket[key] ??= {})[label] = localIso(now);
  else if (bucket[key]) {
    delete bucket[key][label];
    if (!Object.keys(bucket[key]).length) delete bucket[key];
  }
  writeLog(log);
  return { label, date, done: Boolean(done) };
}

/** 某一天看到的 SOP：每天的项看这一天，每周的项看这一周 */
export function sopView(date, { now = new Date() } = {}) {
  const log = readLog();
  const week = mondayOf(date);
  const view = (x) => ({ ...x, done_at: (x.freq === 'weekly' ? log.weekly[week] : log.daily[date])?.[x.label] || null });
  const items = sopItems();
  return {
    date,
    week_start: week,
    editable: date <= localDate(now),
    daily: items.filter((x) => x.freq === 'daily').map(view),
    weekly: items.filter((x) => x.freq === 'weekly').map(view),
  };
}

/**
 * 历史页用：每天的项看最近 30 天，每周的项看最近 12 周。
 * since 是第一次打卡，之前留白不算漏；今天和本周还没过完，没勾也不算漏。
 */
export function sopHistory({ now = new Date(), days = 30, weeks = 12 } = {}) {
  const log = readLog();
  const today = localDate(now);
  const thisWeek = mondayOf(today);
  const dayList = Array.from({ length: days }, (_, i) => addDays(today, i + 1 - days));
  const weekList = Array.from({ length: weeks }, (_, i) => addDays(thisWeek, (i + 1 - weeks) * 7));
  const items = sopItems();

  const side = (freq, bucket, periods, current) => {
    const keys = Object.keys(bucket).sort();
    const since = keys[0] || null;
    const listed = items.filter((x) => x.freq === freq);
    const names = new Set(listed.map((x) => x.label));
    // 从清单里拿掉的项，这段时间勾过的还留着，改 SOP 不丢历史
    const gone = [...new Set(periods.flatMap((p) => Object.keys(bucket[p] || {})))]
      .filter((label) => !names.has(label))
      .map((label) => ({ label, removed: true }));
    return {
      since,
      items: [...listed, ...gone].map((x) => {
        const marks = {};
        for (const p of periods) if (bucket[p]?.[x.label]) marks[p] = bucket[p][x.label];
        const lastKey = keys.findLast((k) => bucket[k][x.label]);
        return {
          ...x,
          marks,
          done: Object.keys(marks).length,
          // 不知道哪天拿掉的，所以拿掉的项只记做了几次，不算该做几次
          due: x.removed ? 0 : periods.filter((p) => since && p >= since && (p < current || marks[p])).length,
          last: !lastKey ? null : freq === 'weekly' ? String(bucket[lastKey][x.label]).slice(0, 10) : lastKey,
        };
      }),
    };
  };

  return {
    today,
    this_week: thisWeek,
    days: dayList,
    weeks: weekList,
    daily: side('daily', log.daily, dayList, today),
    weekly: side('weekly', log.weekly, weekList, thisWeek),
  };
}

/** 日历用：哪天勾完了哪些。每周的项算在勾选的那天 */
export function sopDays(start, end) {
  const items = sopItems();
  const log = readLog();
  const dailyTotal = items.filter((x) => x.freq === 'daily').length;
  const days = {};
  const day = (d) => (days[d] ??= { done: [], total: dailyTotal, weekly: [] });
  const known = new Set(items.map((x) => x.label));
  for (const [d, marks] of Object.entries(log.daily)) {
    if (d < start || d > end) continue;
    for (const label of Object.keys(marks)) if (known.has(label)) day(d).done.push(label);
  }
  for (const marks of Object.values(log.weekly)) {
    for (const [label, at] of Object.entries(marks)) {
      const d = String(at).slice(0, 10);
      if (known.has(label) && d >= start && d <= end) day(d).weekly.push(label);
    }
  }
  return days;
}
