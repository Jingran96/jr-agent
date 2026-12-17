// 读井然管家资料库（待拍板、SOP、偏好）。除了用户点“采纳”写 SOP，这里只读。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BUTLER, localDate } from './config.mjs';

const LIB = path.join(BUTLER, 'library');
const SOP_DIR = path.join(LIB, 'sop');

let cache = { mtime: 0, items: [] };

function loadIndex() {
  const file = path.join(LIB, 'index.json');
  try {
    const mtime = fs.statSync(file).mtimeMs;
    if (mtime === cache.mtime) return cache.items;
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    cache = { mtime, items: Array.isArray(d) ? d : d.items || [] };
  } catch {}
  return cache.items;
}

/** days_open 是写入时的天数，这里加上写入后过去的天数 */
export function pendingDecisions() {
  const today = new Date(`${localDate()}T00:00:00`);
  return loadIndex()
    .filter((i) => i.category === '待拍板' && i.summary)
    .map((i) => {
      const updated = i.updated ? new Date(`${i.updated}T00:00:00`) : null;
      const elapsed = updated && !Number.isNaN(updated.getTime()) ? Math.max(0, Math.round((today - updated) / 86400000)) : 0;
      return {
        ref: `D:${path.basename(i.file || '', '.md')}`,
        project: i.project || null,
        summary: i.summary,
        days_open: typeof i.days_open === 'number' ? i.days_open + elapsed : null,
        file: i.file,
        updated: i.updated,
      };
    })
    .sort((a, b) => (b.days_open ?? -1) - (a.days_open ?? -1));
}

export function listSops() {
  try {
    return fs
      .readdirSync(SOP_DIR)
      .filter((f) => f.endsWith('.md'))
      .map((f) => ({ file: f, ref: `S:${f}`, text: fs.readFileSync(path.join(SOP_DIR, f), 'utf8') }));
  } catch {
    return [];
  }
}

export function readPreferences() {
  const out = {};
  for (const f of ['pain-points.md', 'management-rules.md', 'current-focus.md']) {
    try {
      out[f] = fs.readFileSync(path.join(LIB, 'preferences', f), 'utf8').replace(/^---[\s\S]*?\n---\n/, '').trim();
    } catch {}
  }
  return out;
}

/** 用户点“采纳”才调用：只在 SOP 文件末尾追加修订记录，不改原有内容 */
export function appendSop({ file, text, reviewLabel }) {
  const name = path.basename(file);
  if (name !== file || !name.endsWith('.md')) throw new Error(`SOP 文件名不合法：${file}`);
  const target = path.join(SOP_DIR, name);
  const line = `- ${localDate()}（来自 ${reviewLabel} 复盘）：${text.replace(/\s*\n\s*/g, ' ')}\n`;
  if (!fs.existsSync(target)) {
    const title = name.replace(/\.md$/, '');
    fs.writeFileSync(target, `---\ntitle: ${title}\ncategory: 每日SOP\ntags: [SOP, 复盘沉淀]\nupdated: ${localDate()}\n---\n# ${title}\n\n## 复盘修订\n${line}`);
  } else {
    const cur = fs.readFileSync(target, 'utf8');
    const sep = cur.endsWith('\n') ? '' : '\n';
    fs.writeFileSync(target, cur.includes('## 复盘修订') ? `${cur}${sep}${line}` : `${cur}${sep}\n## 复盘修订\n${line}`);
  }
  execFile('python3', [path.join(LIB, 'build_index.py')], { cwd: BUTLER, timeout: 30_000 }, () => {});
  return target;
}
