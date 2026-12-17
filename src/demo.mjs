// 示例：编一套假的站和记录，给第一次打开的人看“用起来是什么样”。
// 放在单独的文件夹里（默认是系统临时目录下的 jr-agent-demo），和你自己的 data/ 完全分开；
// 每次打开都重新生成，日期跟着今天走。示例里不调 AI（JOT_AI=none），也不读本机的 Claude / Codex 会话和真实站点档案；
// 访客、GA4、业务库（注册、订单、作品）、GSC / Bing 都换成按日期算出来的假数（demo-plausible / demo-ga4 / demo-stats / demo-search），
// 作品墙的小图是画出来的假风景（demo-works），修图站有一份照事实拼的“这周最该知道的事”。
//
// 用法：jot demo（命令行），或者欢迎页 / 设置页的“先看看示例”（POST /api/demo）。
// 示例服务开在 8767 端口，点侧栏顶上的“关掉示例”、jot demo stop，或者 3 小时没人用就自己退出。
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEMO_PORT = Number(process.env.JOT_DEMO_PORT || 8767);
export const demoRoot = () => process.env.JOT_DEMO_DIR || path.join(os.tmpdir(), 'jr-agent-demo');
const MARK = '.jr-agent-demo';
const AUTHOR = { name: 'jr', email: 'jr@example.com' };

/** 示例服务的环境：数据、代码、站点档案都指到示例文件夹，查本机会话和网站数据的都指到空处 */
export function demoEnv(root = demoRoot(), mainPort = Number(process.env.JOT_PORT || 8766)) {
  const empty = path.join(root, 'empty');
  return {
    JOT_DEMO: '1',
    JOT_MAIN_PORT: String(mainPort),
    JOT_PORT: String(DEMO_PORT),
    JOT_DATA: path.join(root, 'data'),
    JOT_AICODING: path.join(root, 'code'),
    JOT_BUTLER: path.join(root, 'butler'),
    JOT_SITES: path.join(root, 'sites.json'),
    JOT_AI: 'none',
    JOT_CLAUDE_DIR: empty,
    JOT_CODEX_HOME: empty,
    JOT_SITE_STATS: path.join(ROOT, 'src', 'demo-stats.mjs'), // 假的业务数据：注册、生成、订单
    JOT_TRAFFIC_STATS: path.join(ROOT, 'src', 'demo-plausible.mjs'), // 假的访客统计，数按日期算
    JOT_GA4_STATS: path.join(ROOT, 'src', 'demo-ga4.mjs'), // 假的 GA4，数按日期算
    JOT_GSC_DB: path.join(root, 'archive', 'gsc.sqlite'), // 假的搜索数据，生成示例时建（demo-search.mjs）
    JOT_BING_DB: path.join(root, 'archive', 'bing.sqlite'),
    JOT_MAIL_DB: path.join(root, 'archive', 'mail.sqlite'), // 假的客服邮件，生成示例时建（demo-mail.mjs）
  };
}

// ---------- 编的内容 ----------

const SITES = [
  { domain: 'avatarly.example', project: '头像站', dir: 'avatarly', category: 'image', payment: 'stripe', locales: ['en', 'ja', 'es'], stage: '已上线', goal: '保住每天 15 单以上，退款压到 2% 以下' },
  { domain: 'subcap.example', project: '字幕站', dir: 'subcap', category: 'video', payment: 'creem', locales: ['en', 'es', 'pt'], stage: '推广中', goal: '月收入做到 $3,000' },
  { domain: 'photofix.example', project: '修图站', dir: 'photofix', category: 'image', payment: 'creem', locales: ['en', 'zh'], stage: '推广中', goal: '这个月付费做到 100 单' },
  { domain: 'tunebox.example', project: '配乐站', dir: 'tunebox', category: 'music', payment: 'stripe', locales: ['en'], stage: '开发中', goal: '月底上线第一版，先免费试用' },
  { domain: 'resumekit.example', project: '简历站', dir: 'resumekit', category: 'tool', payment: 'none', locales: ['en'], stage: '想法', goal: '先看清竞品，再决定做不做' },
];

// [几天前, 几点, 来源, 项目, 类型, 标题, 原文]
const ENTRIES = [
  [13, '10:20', 'web', '修图站', '决定', '修图站定价改成三档', '修图站 定价改成三档：入门 $9、进阶 $19、专业 $39。先跑两周看转化，别中途再改。'],
  [12, '16:05', 'codex', '修图站', '记录', '修图站接上 Creem 支付', `修图站 接上 Creem 支付
做了什么：结账页、回调、积分到账
结果和证据：提交 a1b2c3d，线上用测试卡下单走通，积分到账
经验：在接 Creem / Stripe 支付回调时，要先在后台把 webhook 地址填成线上域名再测，因为本地地址收不到回调，白测了半小时`],
  [11, '21:40', 'web', '配乐站', '想法', '配乐站：按视频情绪自动配乐', '配乐站 想法：做一个“按视频情绪自动配乐”的入口。用户上传视频、选一个情绪（开心 / 紧张 / 温柔），出 3 段候选，挑一段直接下载。'],
  [10, '14:12', 'web', '简历站', '资料', '简历站竞品：免费额度和导出限制', '简历站 先看竞品：两家头部都是“免费做、导出 PDF 要付费”，年付 $50~$80。我们可以反过来：导出免费，AI 改写要付费。'],
  [9, '11:30', 'claude', '修图站', '记录', '修图站博客上了 5 篇教程', `修图站 博客上了 5 篇教程（老照片修复、去划痕、上色…）
结果和证据：提交 4f5a904，线上 5 个页面都能打开，<title> 核对过
下一步：
- [我] 到 GSC 提交 sitemap，点“请求编入索引”｜等：这次上线`],
  [8, '09:15', 'web', '修图站', '问题', '修图站：用户说 HEIC 图片传不上去', '修图站 有两个用户发邮件说 iPhone 拍的 HEIC 图片传不上去，一直转圈。'],
  [7, '17:48', 'codex', '修图站', '记录', '修图站修好 HEIC 上传', `修图站 修好 HEIC 上传：前端先转成 JPEG 再传
结果和证据：提交 8f3e2a1，线上用 iPhone 原图测过 3 张
经验：在给上传加新的图片格式时，要在前端先转成 JPEG / PNG 再传，因为后端的图片库不认 HEIC，报错也不明显
T-0008 已完成：HEIC 能传了`],
  [6, '13:02', 'web', '配乐站', '问题', '配乐站免费额度给多少', '配乐站 免费额度给多少？每天 3 首，还是每月 10 首？每天给的话回访多，但成本不好控。'],
  [5, '19:26', 'claude', '配乐站', '记录', '配乐站首页和生成页做完', `配乐站 首页和生成页做完了，样式照修图站那套
结果和证据：提交 c41d9e0，本地跑通，还没上线
下一步：
- [agent] 生成页加进度条｜在哪：tunebox 仓库｜完成标准：生成时能看到百分比，失败有提示`],
  [4, '10:40', 'web', '修图站', '资料', '这周买了两条外链', '修图站 这周买了两条 guest post，DR 50 左右，各 $80。一条已经发了，另一条卖家说周五发。'],
  [3, '22:10', 'codex', '简历站', '记录', '简历站起了个空项目', '简历站 起了个空项目：Next.js + Better Auth，能登录、能存一份简历草稿。先不接支付。'],
  [2, '09:50', 'web', '修图站', '记录', '修图站上周付费转化 2.1%', '修图站 上周付费转化 2.1%，比前一周高一点；退款 1 单（说效果不满意，已经退了）。定价先不动。'],
  [1, '18:30', 'claude', '配乐站', '记录', '配乐站生成接口接上了', `配乐站 生成接口接上了：30 秒出一段，失败率 4%
结果和证据：提交 e7b21f3，本地连测 50 次，失败 2 次（都是超时）
经验：在调第三方生成接口时，要先连测 50 次看失败率再定超时和重试，因为单测几次看不出偶发超时`],
  [0, '09:05', 'web', null, '待办', '今天先写配乐站定价页，下午看修图站 GSC', '今天：先把配乐站的定价页写完，下午看修图站的 GSC，有没有新收录。'],
  [0, '11:20', 'web', '修图站', '想法', '修图站加一个“老照片上色”落地页', '想法：修图站加一个“老照片上色”的落地页，搜这个词的人不少，现有功能就能做。'],
  // 下面两条后加的，放在最后：任务卡按下标引用上面的记录
  [8, '20:15', 'codex', '头像站', '记录', '头像站：Stripe 退款后自动扣回积分', `头像站 Stripe 退款后自动扣回积分
结果和证据：提交 d93a1c2，测试环境退了 2 单，积分都扣回了
经验：在接 Stripe 退款时，要同时听 charge.refunded 和 charge.dispute.created，因为拒付不会触发退款事件，积分会白送`],
  [3, '16:40', 'web', '字幕站', '记录', '字幕站：ChatGPT 带来的订单变多了', '字幕站 这周有 6 单是从 chatgpt.com 来的，落地页都是首页。问答里提到我们的那篇可以再补一段 YouTube 字幕的用法。'],
];

const LESSONS = [
  { ago: 12, kind: 'pitfall', status: 'confirmed', when: '接 Creem / Stripe 支付回调时', do: '先在后台把 webhook 地址填成线上域名，再用测试卡下单', why: '本地地址收不到回调，白测半天', projects: ['修图站'] },
  { ago: 26, kind: 'playbook', status: 'confirmed', when: 'SEO 改动上线后', do: '先推 IndexNow，再去 GSC 点“验证修复”', why: '只点验证要等两周才重新抓取', projects: ['修图站'] },
  { ago: 7, kind: 'pitfall', status: 'candidate', when: '给上传加新的图片格式时', do: '在前端先转成 JPEG / PNG 再传', why: '后端的图片库不认 HEIC，报错也不明显', projects: ['修图站'] },
  { ago: 1, kind: 'habit', status: 'candidate', when: '调第三方生成接口时', do: '先连测 50 次看失败率，再定超时和重试', why: '单测几次看不出偶发超时', projects: ['配乐站'] },
  { ago: 19, kind: 'habit', status: 'confirmed', when: '改了定价以后', do: '至少跑两周再判断转化，中途别再改', why: '前几天的数据波动大，改来改去看不出是哪次改动起的作用', projects: [] },
];

const STICKIES = [
  ['周五前上线配乐站定价页', 'y'],
  ['外链预算这个月还剩 $140', 'b'],
  ['记得回 3 封客服邮件', 'p'],
];

const COMMITS = {
  avatarly: [[12, '日文首页的标题改短'], [8, 'Stripe 退款后自动扣回积分'], [5, '上传前先检测有没有人脸'], [1, '定价页加年付']],
  subcap: [[10, 'YouTube 链接直接出字幕'], [7, 'SRT 翻译支持西语、葡语'], [3, '博客：给视频加字幕的 3 种办法'], [0, '结账页加 Creem 优惠码']],
  photofix: [[13, '定价页改成三档'], [12, '接上 Creem 支付和回调'], [12, '积分到账后发邮件'], [9, '博客：5 篇修图教程'], [7, '修复 HEIC 上传：前端先转 JPEG'], [4, '首页加用户评价'], [2, 'sitemap 加上博客文章']],
  tunebox: [[11, '起项目：首页草稿'], [6, '生成页：选情绪、出 3 段候选'], [5, '首页和生成页样式'], [3, '接生成接口'], [1, '生成失败时重试一次'], [0, '定价页草稿']],
  resumekit: [[3, '起项目：Next.js + Better Auth'], [3, '简历草稿能存'], [1, '导出 PDF 试做']],
};

const DAILY_SOP = `---
items:
  - { name: "看一眼各站的订单和退款", freq: daily, owner: 我 }
  - { name: "回客服邮件（当天回完）", freq: daily, owner: 我 }
  - { name: "发一条外链", freq: weekly, owner: 我 }
  - { name: "周复盘（周日晚上）", freq: weekly, owner: 我 }
---

示例的每日清单。真用的时候换成你自己的。
`;

// ---------- 生成 ----------

const at = (daysAgo, hm, base) => {
  const d = new Date(base);
  d.setDate(d.getDate() - daysAgo);
  const [h, m] = hm.split(':').map(Number);
  d.setHours(h, m, 0, 0);
  // 早上打开示例时，“今天下午”的事还没发生：按比例挪进今天零点到现在这一段，先后顺序不变，也不会掉到昨天
  if (d <= base) return d;
  const start = new Date(base);
  start.setHours(0, 0, 0, 0);
  return new Date(start.getTime() + Math.floor((base - start) * (h * 60 + m) / 1440));
};

function git(cwd, args, date) {
  const iso = date.toISOString();
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', `user.name=${AUTHOR.name}`, '-c', `user.email=${AUTHOR.email}`, ...args], {
    cwd,
    stdio: 'ignore',
    env: { ...process.env, GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso, GIT_AUTHOR_NAME: AUTHOR.name, GIT_AUTHOR_EMAIL: AUTHOR.email, GIT_COMMITTER_NAME: AUTHOR.name, GIT_COMMITTER_EMAIL: AUTHOR.email },
  });
}

function makeRepos(codeRoot, now) {
  for (const s of SITES) {
    const dir = path.join(codeRoot, s.dir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'README.md'), `# ${s.project}（示例）\n\n${s.domain}\n`);
    if (s.dir === 'photofix') {
      fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'public', `${INDEXNOW_KEY}.txt`), INDEXNOW_KEY);
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'photofix', private: true, scripts: { 'indexnow:submit': 'node scripts/indexnow.mjs' } }, null, 2));
    }
    try {
      git(dir, ['init', '-q', '-b', 'main'], now);
      COMMITS[s.dir].forEach(([d, msg], i) => {
        const when = at(d, `${10 + (i % 8)}:${String((i * 17) % 60).padStart(2, '0')}`, now);
        fs.appendFileSync(path.join(dir, 'CHANGELOG.md'), `- ${msg}\n`);
        git(dir, ['add', '-A'], when);
        git(dir, ['commit', '-q', '-m', msg], when);
      });
    } catch {
      // 没装 git：项目页没有提交记录，别的照常
    }
  }
}

/** 审查：给五个站编好首页、法务页、robots、sitemap，用审查本身的代码去查，结果和真的一样存。
 * 头像站、字幕站、修图站在卖，大多数项都过了；配乐站还在做，缺得多；简历站还没上线 */
function fakeSite(domain) {
  const live = domain !== 'resumekit.example';
  const done = ['photofix.example', 'avatarly.example', 'subcap.example'].includes(domain);
  const head = `<title>${domain.split('.')[0]} – demo site</title>
<meta name="description" content="A demo site made up for jr-agent.">
<link rel="canonical" href="https://${domain}/">${done ? `
<meta property="og:image" content="https://${domain}/og.png">
<script defer data-domain="${domain}" src="https://plausible.io/js/script.js"></script>` : ''}`;
  const nav = done
    ? `<a href="/pricing">Pricing</a> <a href="/privacy">Privacy</a> <a href="/terms">Terms</a> <a href="mailto:hi@${domain}">hi@${domain}</a>`
    : '<a href="/about">About</a>';
  const html = (title, body) => `<!doctype html><html lang="en"><head>${title}</head><body><nav>${nav}</nav><main>${body}</main></body></html>`;
  const pages = {
    '/': live ? [200, html(head, `<h1>${domain}</h1><p>This is a made-up site used by the jr-agent demo.</p>`), 'text/html'] : [503, 'Service Unavailable', 'text/plain'],
    '/robots.txt': [200, `User-agent: *\nAllow: /\nSitemap: https://${domain}/sitemap.xml\n`, 'text/plain'],
    '/sitemap.xml': [200, `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://${domain}/</loc></url></urlset>`, 'application/xml'],
  };
  const page = (title, h1, desc) => [200, html(`<title>${title}</title>\n<meta name="description" content="${desc}">`, `<h1>${h1}</h1><p>${desc}</p>`), 'text/html'];
  if (domain === 'photofix.example') {
    pages['/blog/restore-old-photos'] = page('How to Restore Old Photos with AI', 'Restore old photos in 3 steps', 'Upload a scan, pick a mode, download the fixed photo.');
    pages['/blog/remove-scratches-from-photos'] = page('Remove Scratches from Photos', 'Remove scratches and dust', 'Clean up scratches, dust and folds on old prints.');
    pages['/blog/colorize-black-and-white-photos'] = page('Colorize Black and White Photos', 'Colorize black and white photos', 'Turn black and white family photos into color.');
    pages['/blog/fix-blurry-photos'] = page('Fix Blurry Photos', 'Fix blurry photos', 'Sharpen blurry or low-resolution photos.');
    pages['/zh/'] = page('老照片修复', '在线修复老照片', '上传老照片，一键去划痕、上色、变清晰。');
  }
  if (domain === 'tunebox.example') pages['/create'] = page('Create music for your video', 'Create music for your video', 'Upload a video, pick a mood, get three tracks.');
  if (done) {
    pages['/privacy'] = [200, html('<title>Privacy</title>', '<h1>Privacy Policy</h1><p>We keep your photos for 24 hours.</p>'), 'text/html'];
    pages['/terms'] = [200, html('<title>Terms</title>', '<h1>Terms of Service</h1>'), 'text/html'];
    const price = { 'photofix.example': '$9 / $19 / $39', 'avatarly.example': '$6 / $12 / $29', 'subcap.example': '$10 / $24 / $49' }[domain];
    pages['/pricing'] = [200, html('<title>Pricing</title>', `<h1>Pricing</h1><p>${price} a month. Refund within 7 days if you are not happy.</p>`), 'text/html'];
    if (domain === 'photofix.example') pages[`/${INDEXNOW_KEY}.txt`] = [200, INDEXNOW_KEY, 'text/plain'];
  }
  return pages;
}

const INDEXNOW_KEY = 'demo0indexnow0key0photofix';

/** 照真的网站走：http 跳 https、www 跳主域名，别的路径按上面编好的回 */
async function fakeFetch(url) {
  const u = new URL(url);
  const bare = u.hostname.replace(/^www\./, '');
  if (u.protocol === 'http:' || u.hostname !== bare) return new Response(null, { status: 308, headers: { location: `https://${bare}${u.pathname}` } });
  const [status, body, type] = fakeSite(bare)[u.pathname] || [404, 'Not Found', 'text/plain'];
  return new Response(body, { status, headers: { 'content-type': type } });
}

// 搜索、业务数据、访客、客服邮件都读示例自己的假数据（见 demoEnv）；DNS 不编，直接给结果
const OFFLINE_SOURCES = {
  mx: async (domain) => (['photofix.example', 'avatarly.example', 'subcap.example'].includes(domain) ? [{ exchange: 'mx.zoho.com', priority: 10 }] : []),
};

/** 在示例的环境里（JOT_DEMO=1、JOT_DATA 指到示例文件夹）把内容写进去。直接跑：node src/demo.mjs build */
export async function buildDemo(now = new Date()) {
  if (process.env.JOT_DEMO !== '1' || !process.env.JOT_DATA) throw new Error('只能在示例的环境里生成（JOT_DEMO=1）');
  const root = path.dirname(process.env.JOT_DATA);
  const codeRoot = process.env.JOT_AICODING;
  fs.mkdirSync(path.join(root, 'empty'), { recursive: true });
  fs.mkdirSync(process.env.JOT_DATA, { recursive: true });
  fs.writeFileSync(path.join(process.env.JOT_DATA, 'config.json'), JSON.stringify({
    name: 'jr',
    setupDone: true,
    projects: SITES.map((s) => s.project),
    organize: { enabled: false },
    gitAuthors: [AUTHOR.name],
    ai: { provider: 'none' },
    hiddenTabs: ['works'], // 作品页要真的图片和提示词，示例里不放
  }, null, 1));
  fs.writeFileSync(process.env.JOT_SITES, JSON.stringify({
    sites: SITES.map((s) => ({
      domain: s.domain,
      project: s.project,
      dir: path.join(codeRoot, s.dir),
      repo: `jr/${s.dir}`,
      template: 'shipany',
      category: s.category,
      payment: s.payment === 'none' ? [] : [s.payment],
      locales: s.locales,
      // 上线了的两个站接了 GSC 和业务库（假的，见 demo-search.mjs、demo-stats.mjs）
      ...(s.stage !== '想法' ? { gsc: `sc-domain:${s.domain}`, stats: s.dir } : {}),
    })),
  }, null, 1));
  const sopDir = path.join(process.env.JOT_BUTLER, 'library', 'sop');
  fs.mkdirSync(sopDir, { recursive: true });
  fs.writeFileSync(path.join(sopDir, 'daily.md'), DAILY_SOP);
  makeRepos(codeRoot, now);
  fs.mkdirSync(path.join(root, 'archive'), { recursive: true });
  const { writeGscArchive, writeBingArchive } = await import('./demo-search.mjs');
  await writeGscArchive(process.env.JOT_GSC_DB, now);
  await writeBingArchive(process.env.JOT_BING_DB, now);
  if (process.env.JOT_MAIL_DB) await (await import('./demo-mail.mjs')).writeMailArchive(process.env.JOT_MAIL_DB, now);
  (await import('./demo-works.mjs')).writeDemoWorkThumbs(process.env.JOT_DATA); // 修图站作品墙的小图

  const { addEntry } = await import('./store.mjs');
  const tasks = await import('./tasks.mjs');
  const { createLesson } = await import('./lessons.mjs');
  const { assignFolder, setProject } = await import('./projects.mjs');
  const { addSticky } = await import('./stickies.mjs');
  const { addBacklink } = await import('./backlinks.mjs');
  const { auditSite } = await import('./audit.mjs');
  const { localDate } = await import('./config.mjs');

  for (const s of SITES) {
    assignFolder({ folder: s.dir, project: s.project });
    setProject(s.project, { stage: s.stage, goal: s.goal, site: s.domain });
  }

  const ids = [];
  for (const [d, hm, source, project, type, title, text] of ENTRIES) {
    const r = addEntry({ text, source, now: at(d, hm, now), preset: { title, type, project, tags: [], summary: null } });
    ids.push(r.id);
  }
  const src = (i) => [ids[i]];

  for (const { ago: d, ...l } of LESSONS) createLesson({ ...l, sources: [] }, { by: d > 3 ? 'codex' : 'claude', now: at(d, '18:00', now) });

  const ago = (d, hm = '12:00') => at(d, hm, now);
  const day = (d) => localDate(ago(d));
  const repo = (dir) => path.join(codeRoot, dir);
  const mk = (fields, d, hm) => tasks.createTask({ kind: 'do', executor: 'agent', ...fields }, { by: '整理', now: ago(d, hm) });
  const t = {
    pricing: mk({ title: '配乐站：写定价页（三档套餐 + 常见问题）', project: '配乐站', repo: repo('tunebox'), done_when: '定价页能打开，三档价格和常见问题都在', sources: src(13), context: '定价先照修图站：$9 / $19 / $39，免费额度按 T-0004 定' }, 0, '09:06'),
    colorize: mk({ title: '修图站：做“老照片上色”落地页', project: '修图站', repo: repo('photofix'), done_when: '/colorize 能打开，标题、描述、示例图都在，进了 sitemap', sources: src(14) }, 0, '11:21'),
    template: mk({ title: '简历站：定一个模板方向（极简 / 设计感 / ATS 友好）', project: '简历站', kind: 'decide', executor: 'human', sources: src(3) }, 10, '14:13'),
    quota: mk({ title: '配乐站：定免费额度（每天 3 首还是每月 10 首）', project: '配乐站', kind: 'decide', executor: 'human', sources: src(7) }, 6, '13:03'),
    sitemap: mk({ title: '修图站：sitemap 加上博客文章', project: '修图站', repo: repo('photofix'), done_when: 'sitemap.xml 里有 5 篇博客的地址', sources: src(4) }, 9, '11:31'),
    gsc: mk({ title: '到 GSC 提交 sitemap，点“请求编入索引”', project: '修图站', kind: 'check', executor: 'human', where: 'Google Search Console', sources: src(4) }, 9, '11:31'),
    progress: mk({ title: '配乐站：生成页加进度条', project: '配乐站', repo: repo('tunebox'), done_when: '生成时能看到百分比，失败有提示', sources: src(8) }, 5, '19:27'),
    heic: mk({ title: '修图站：HEIC 图片传不上去', project: '修图站', repo: repo('photofix'), done_when: 'iPhone 原图能传、能出结果', sources: src(5) }, 8, '09:16'),
    creem: mk({ title: '修图站：接 Creem 支付', project: '修图站', repo: repo('photofix'), done_when: '测试卡下单走通、积分到账', sources: src(1) }, 13, '10:30'),
    stripe: mk({ title: '配乐站：接 Stripe 支付', project: '配乐站', repo: repo('tunebox'), done_when: '测试卡下单走通，订阅能续费', sources: src(12) }, 2, '10:00'),
    links: mk({ title: '修图站：核对两条外链收录了没有', project: '修图站', kind: 'check', executor: 'either', done_when: 'Google 里 site: 搜得到两篇文章', sources: src(9) }, 4, '10:41'),
  };
  const id = (k) => t[k].id;
  // 各种状态都有一张：有人在做、在等、待验收、做完了、卡住了、等你批
  try {
    tasks.claimTask(id('sitemap'), { by: 'codex', hours: 2, now: new Date(now.getTime() - 20 * 60_000) });
  } catch {}
  tasks.setTask(id('links'), { wait_until: day(-3), wait_for: '卖家说周五发第二篇，发了再一起查' }, { by: '我', now: ago(4, '10:45') });
  tasks.reviewTask(id('progress'), { evidence: '提交 9a0c7d2，本地生成页能看到百分比；请在 /create 页面点“生成”看一眼', by: 'claude', now: ago(1, '20:10') });
  tasks.finishTask(id('heic'), { evidence: '提交 8f3e2a1，线上用 iPhone 原图测过 3 张', by: 'codex', record: false, now: ago(7, '17:50') });
  tasks.finishTask(id('creem'), { evidence: '提交 a1b2c3d，测试卡下单走通，积分到账', by: 'codex', record: false, now: ago(12, '16:06') });
  tasks.blockTask(id('stripe'), { reason: '要你在 Stripe 后台建好三个价格，把价格 ID 发给我', by: 'claude', now: ago(2, '10:30') });
  tasks.noteTask(id('quota'), '查了几家：按天给的回访多，按月给的成本好控。建议先按月 10 首，两周后看数据再调。', { by: 'claude', now: ago(5, '20:00') });
  tasks.proposeTask({
    title: '修图站：首页加“用户作品墙”',
    project: '修图站',
    repo: repo('photofix'),
    done_when: '首页能看到最近 12 张修好的图（用户同意公开的）',
    context: '做什么：首页加一排最近修好的图，只放用户勾了“可以公开”的。\n花多少钱：不花钱，半天工作量。\n为什么：落地页上有真实效果图，转化一般会高一些。',
  }, { by: 'claude', now: ago(1, '21:00') });

  for (const [text, color] of STICKIES) addSticky({ text, color });

  const links = [
    { media: 'techdaily.example', site: 'photofix.example', article_url: 'https://techdaily.example/restore-old-photos-with-ai', target_url: 'https://photofix.example/', anchor: 'AI photo restoration', vendor: '外链卖家 A', price: 80, currency: 'USD', ordered_at: day(6), published_at: day(4), paid: 'paid', paid_at: day(6), note: 'DR 52，dofollow' },
    { media: 'creatorhub.example', site: 'photofix.example', target_url: 'https://photofix.example/blog/colorize', anchor: 'colorize old photos', vendor: '外链卖家 A', price: 80, currency: 'USD', ordered_at: day(6), note: '卖家说周五发' },
    { media: 'indiepost.example', site: 'tunebox.example', article_url: 'https://indiepost.example/best-ai-music-tools', target_url: 'https://tunebox.example/', anchor: 'AI music for videos', vendor: '外链卖家 B', price: 120, currency: 'USD', ordered_at: day(20), published_at: day(16), paid: 'paid', paid_at: day(20) },
    // 卖货的站早些时候买的，大多已经被 Google 收录
    { media: 'aitoolsweekly.example', site: 'avatarly.example', article_url: 'https://aitoolsweekly.example/best-ai-avatar-makers', target_url: 'https://avatarly.example/', anchor: 'AI avatar maker', vendor: '外链卖家 A', price: 90, currency: 'USD', ordered_at: day(48), published_at: day(44), paid: 'paid', paid_at: day(48), indexed: 'yes', indexed_at: day(38) },
    { media: 'creatorbeat.example', site: 'avatarly.example', article_url: 'https://creatorbeat.example/profile-picture-ideas', target_url: 'https://avatarly.example/styles', anchor: 'profile picture styles', vendor: '外链卖家 B', price: 60, currency: 'USD', ordered_at: day(35), published_at: day(31), paid: 'paid', paid_at: day(35), indexed: 'yes', indexed_at: day(25) },
    { media: 'startupstack.example', site: 'avatarly.example', article_url: 'https://startupstack.example/indie-ai-apps-2026', target_url: 'https://avatarly.example/', anchor: 'avatarly', vendor: '外链卖家 A', price: 70, currency: 'USD', ordered_at: day(22), published_at: day(18), paid: 'paid', paid_at: day(22), indexed: 'yes', indexed_at: day(12) },
    { media: 'videotips.example', site: 'subcap.example', article_url: 'https://videotips.example/auto-subtitles-for-youtube', target_url: 'https://subcap.example/', anchor: 'auto subtitles', vendor: '外链卖家 B', price: 75, currency: 'USD', ordered_at: day(30), published_at: day(26), paid: 'paid', paid_at: day(30), indexed: 'yes', indexed_at: day(20) },
    { media: 'podcastnotes.example', site: 'subcap.example', article_url: 'https://podcastnotes.example/transcribe-and-caption', target_url: 'https://subcap.example/srt', anchor: 'SRT generator', vendor: '外链卖家 A', price: 55, currency: 'USD', ordered_at: day(14), published_at: day(10), paid: 'paid', paid_at: day(14), indexed: 'yes', indexed_at: day(5) },
    { media: 'photoblog.example', site: 'photofix.example', article_url: 'https://photoblog.example/fix-blurry-photos', target_url: 'https://photofix.example/', anchor: 'fix blurry photos', vendor: '外链卖家 B', price: 65, currency: 'USD', ordered_at: day(40), published_at: day(36), paid: 'paid', paid_at: day(40), indexed: 'yes', indexed_at: day(29) },
  ];
  for (const l of links) {
    try {
      addBacklink(l);
    } catch {}
  }

  for (const s of SITES) {
    try {
      await auditSite(s.domain, { fetchImpl: fakeFetch, sources: OFFLINE_SOURCES, now });
    } catch {}
  }

  await sampleChat(now, ids);
  try {
    await sampleBrief();
  } catch {}
  fs.writeFileSync(path.join(root, MARK), `示例数据，${now.toISOString()} 生成。整个文件夹可以随时删。\n`);
  return { root, entries: ids.length };
}

/** 对话页放一段做好的样例：示例里不调 AI，看看问答是什么样 */
async function sampleChat(now, ids) {
  const { addQuestion } = await import('./chat.mjs');
  const { dirs, localIso } = await import('./config.mjs');
  const q = at(0, '09:30', now);
  const chat = addQuestion(null, '修图站这周推进到哪了？还有什么没做完？', q);
  const file = path.join(dirs.chats, `${chat.id}.json`);
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  c.messages.push({
    role: 'assistant',
    at: localIso(new Date(q.getTime() + 40_000)),
    model: '示例',
    ms: 38_000,
    usage: { input: 12_400, output: 610 },
    text: `这周修图站主要做了三件事：

1. **修好了 HEIC 上传**（7 天前，T-0008 已完成）：前端先转成 JPEG 再传，线上用 iPhone 原图测过。
2. **博客上了 5 篇教程**（9 天前）：页面都能打开，但还没提交给 Google。
3. **买了两条外链**（4 天前）：一条已经发了，另一条卖家说周五发。

还没做完的：

- **sitemap 加上博客文章**：Codex 正在做（T-0005）。
- **到 GSC 提交 sitemap**：只有你能做，等上面那张做完再去点。
- **核对外链收录**：在等第二篇发出来（T-0011）。
- **“老照片上色”落地页**：今天刚记的想法，已经建了卡（T-0002），能直接交给 agent。

付费转化上周 2.1%，比前一周高一点。定价改了还不到两周，按经验先别动。`,
  });
  c.updated_at = c.messages.at(-1).at;
  fs.writeFileSync(file, JSON.stringify(c, null, 1));
}

/**
 * 修图站“这周最该知道的事”放一份做好的：示例里不调 AI，走真的流程（整理事实 → 把关 → 存），
 * 只是“模型”换成照事实拼句子的一小段代码，句子里的数都是事实里原样有的。哪条事实今天没有就少一件
 */
async function sampleBrief() {
  const { generateBrief } = await import('./brief.mjs');
  const run = async ({ prompt }) => {
    const facts = [...prompt.matchAll(/^(F\d+)【([^·】]+) · [^】]+】(.+)$/gm)].map(([, id, src, text]) => ({ id, src: src.trim(), text }));
    const find = (re) => {
      for (const f of facts) {
        const m = f.text.match(re);
        if (m) return { id: f.id, m };
      }
      return null;
    };
    const items = [];
    const paid = find(/^同期已付订单 ([\d,]+)，前 7 天 ([\d,]+)（([+−]\d+%)）/);
    const signups = find(/注册 [\d,]+，前 7 天 [\d,]+（([+−]\d+%|持平)）/);
    const flat = signups && (signups.m[1] === '持平' || Math.abs(parseInt(signups.m[1].slice(1), 10)) < 5);
    if (paid) {
      const up = paid.m[3].startsWith('+');
      items.push({
        title: up ? '付费单比前一周多了一截' : '付费单比前一周少',
        why: `已付订单 ${paid.m[1]}，前 7 天 ${paid.m[2]}（${paid.m[3]}）。${flat ? `注册和前一周差不多，${up ? '多出来的主要是转化' : '少的主要是转化'}。` : ''}`,
        next: '去订单页看这几天的单是从哪来的、买的哪一档',
        facts: [paid.id, ...(flat ? [signups.id] : [])],
      });
    }
    const fail = find(/^失败的任务里“(.+?)”([\d,]+) 个，占 (\d+%)/);
    if (fail) {
      items.push({
        title: `失败的任务里“${fail.m[1]}”最多`,
        why: `这 7 天加今天失败的任务里，“${fail.m[1]}”${fail.m[2]} 个，占 ${fail.m[3]}。`,
        next: '去作品页筛“失败”，看被拦下的提示词是不是拦错了',
        facts: [fail.id],
      });
    }
    const query = find(/点击最多的词：“(.+?)”([\d,]+) 次/);
    if (query) {
      items.push({
        title: `“${query.m[1]}”带来的点击最多`,
        why: `GSC 同期点击最多的词是“${query.m[1]}”，${query.m[2]} 次。`,
        next: '看这个词落到哪一页，标题和描述再对一下这个词',
        facts: [query.id],
      });
    }
    const headline = [paid && (paid.m[3].startsWith('+') ? '付费单变多' : '付费单变少'), fail && `失败多是“${fail.m[1]}”`].filter(Boolean).join('，') || '这周没有大的变化';
    return { data: { headline, items }, usage: null, ms: 0 };
  };
  const out = await generateBrief('photofix', 'photofix.example', { run });
  // 存下来的“用的哪个模型”写成示例，别让人以为是真的模型写的
  const { DATA } = await import('./config.mjs');
  fs.writeFileSync(path.join(DATA, 'briefs', 'photofix', `${out.date}.json`), JSON.stringify({ ...out, model: '示例' }, null, 1));
}

// ---------- 起停示例服务 ----------

const portOpen = (port) => new Promise((resolve) => {
  const s = net.connect({ port, host: '127.0.0.1' });
  s.once('connect', () => {
    s.destroy();
    resolve(true);
  });
  s.once('error', () => resolve(false));
});

/** 示例服务在不在：在的话问它一下是不是示例（别把别的程序当成它） */
export async function demoRunning() {
  if (!(await portOpen(DEMO_PORT))) return false;
  try {
    const r = await fetch(`http://127.0.0.1:${DEMO_PORT}/api/demo`, { signal: AbortSignal.timeout(2000) });
    return (await r.json())?.demo === true;
  } catch {
    return false;
  }
}

/** 关掉正在跑的示例服务（只认自己写的 pid 文件） */
export async function stopDemo(root = demoRoot()) {
  const pidFile = path.join(root, 'server.pid');
  let pid = 0;
  try {
    pid = Number(fs.readFileSync(pidFile, 'utf8')) || 0;
  } catch {}
  if (pid && (await demoRunning())) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
    for (let i = 0; i < 30 && (await portOpen(DEMO_PORT)); i++) await new Promise((r) => setTimeout(r, 100));
  }
  fs.rmSync(pidFile, { force: true });
}

/** 重新生成示例、开示例服务，返回地址。示例文件夹只删带标记的，免得删错 */
export async function startDemo({ mainPort } = {}) {
  const root = demoRoot();
  await stopDemo(root);
  if (await portOpen(DEMO_PORT)) throw Object.assign(new Error(`${DEMO_PORT} 端口被别的程序占着，示例开不了`), { status: 409 });
  if (fs.existsSync(root)) {
    if (!fs.existsSync(path.join(root, MARK)) && fs.readdirSync(root).length) throw Object.assign(new Error(`${root} 里有别的东西，不敢删；换个地方（JOT_DEMO_DIR）`), { status: 409 });
    fs.rmSync(root, { recursive: true, force: true });
  }
  fs.mkdirSync(root, { recursive: true });
  // 别的 JOT_ 开头的设置（指到真实归档、真实凭证的）一律不带过去
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('JOT_'))), ...demoEnv(root, mainPort) };
  delete env.NODE_TEST_CONTEXT;
  execFileSync(process.execPath, [fileURLToPath(import.meta.url), 'build'], { env, stdio: ['ignore', 'ignore', 'pipe'], timeout: 120_000 });
  const log = fs.openSync(path.join(root, 'server.log'), 'a');
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.mjs')], { env, detached: true, stdio: ['ignore', log, log] });
  child.unref();
  fs.writeFileSync(path.join(root, 'server.pid'), String(child.pid));
  for (let i = 0; i < 100; i++) {
    if (await demoRunning()) return { url: `http://127.0.0.1:${DEMO_PORT}/`, port: DEMO_PORT, root };
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`示例服务没起来，看 ${path.join(root, 'server.log')}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === 'build') {
  buildDemo().then(
    (r) => console.log(`示例生成好了：${r.root}，${r.entries} 条记录`),
    (e) => {
      console.error(e.stack || e.message);
      process.exit(1);
    },
  );
}
