// 展示模式：给朋友看 jr-agent 时，自己的站名、域名换成星号（页面上怎么换见 public/privacy.js）。
// 这里出要换的词，都从站点档案来：域名、旧域名、去掉后缀的域名（demo3d.ai → demo3d）、项目名、业务库里的站名、
// 仓库名、代码文件夹名，再加上项目列表里像域名的名字（档案外的 img.io 这种）。
// 项目列表里不是网站的（井然管家、个人生活）不换。
import path from 'node:path';
import { projectNames } from './projects.mjs';
import { registrySites } from './registry.mjs';

const MIN = 3; // 太短的词换起来误伤多
const DOMAIN_LIKE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** 去掉后缀的域名：demo3d.ai → demo3d，www.sample-3d.si → sample-3d */
const bare = (d) => d.replace(/^www\./, '').split('.').slice(0, -1).join('.');

/** 要换成星号的词，小写、去重，长的在前（页面上按顺序认，demo3d.ai 先于 demo3d） */
export function privacyTerms(sites = registrySites(), projects = projectNames()) {
  const out = new Set();
  const add = (t) => {
    if (typeof t !== 'string') return;
    const s = t.trim().toLowerCase();
    if (s.length >= MIN && s.length <= 120) out.add(s);
  };
  for (const s of sites) {
    for (const d of [s.domain, ...(s.aliases || [])]) {
      add(d);
      add(bare(d));
    }
    add(s.project);
    add(s.stats);
    if (s.repo) {
      add(s.repo);
      add(s.repo.split('/').pop());
    }
    if (s.dir) add(path.basename(s.dir));
  }
  const own = new Set(sites.map((s) => s.project).filter(Boolean));
  for (const p of projects) if (own.has(p) || DOMAIN_LIKE.test(p)) add(p);
  return [...out].sort((a, b) => b.length - a.length || a.localeCompare(b));
}
