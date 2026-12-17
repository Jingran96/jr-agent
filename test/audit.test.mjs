// 站点审查：清单逐项核对、建任务和复查关卡、勾选和不适用、你加的检查项、记录里的建议、几个站共有的毛病。
// 全在临时目录里：站点档案是假的，网站是假的 fetch，GSC / Bing / 统计 / 邮件这些数据源也是注入的假数据，不联网。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-audit-'));
const DATA = path.join(TMP, 'data');
const SITES = path.join(TMP, 'sites.json');
const CODE = path.join(TMP, 'code', 'shop');
Object.assign(process.env, { JOT_DATA: DATA, JOT_AICODING: path.join(TMP, 'aicoding'), JOT_BUTLER: path.join(TMP, 'no-butler'), JOT_SITES: SITES });
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(process.env.JOT_AICODING, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ projects: ['shopapp', 'blue'] }));
fs.writeFileSync(SITES, JSON.stringify({
  sites: [
    { domain: 'shop.test', project: 'shopapp', dir: CODE, repo: 'me/shop', template: 'tpl', gsc: 'sc-domain:shop.test', gscAccess: 'siteRestrictedUser', stats: 'shop', payment: 'stripe' },
    { domain: 'blue.test', project: 'blue', payment: 'none' },
  ],
}));
// shop.test 的代码：IndexNow 的 key 文件和推送脚本
const KEY = 'abcd1234efgh5678';
fs.mkdirSync(path.join(CODE, 'public'), { recursive: true });
fs.writeFileSync(path.join(CODE, 'public', `${KEY}.txt`), KEY);
fs.writeFileSync(path.join(CODE, 'package.json'), JSON.stringify({ scripts: { 'indexnow:submit': 'node scripts/indexnow.mjs' } }));

const A = await import('../src/audit.mjs');
const T = await import('../src/tasks.mjs');
const F = await import('../src/focus.mjs');
const { addEntry, Index } = await import('../src/store.mjs');

after(() => fs.rmSync(TMP, { recursive: true, force: true }));
beforeEach(() => {
  for (const d of ['tasks', 'state', 'entries', '.dedupe']) fs.rmSync(path.join(DATA, d), { recursive: true, force: true });
  for (const f of ['audit.json', 'focus.json']) fs.rmSync(path.join(DATA, f), { force: true });
});

const NOW = new Date('2026-12-04T10:00:00+08:00');
const later = (h) => new Date(NOW.getTime() + h * 3600000);

// ---------- 假网站 ----------

const page = (title, body, head = '') => `<!doctype html><html lang="en"><head><title>${title}</title>
<meta name="description" content="${title} turns plain product shots into clean studio photos in seconds. Free credits on signup, paid plans from nine dollars a month.">
<link rel="canonical" href="https://shop.test/"><meta property="og:image" content="https://shop.test/og.png">${head}</head>
<body><main><h1>${title}</h1>${body}<p>${'Make product photos for your store with one click. '.repeat(30)}</p></main></body></html>`;

function shopWeb({ title = 'Shop Test product photos' } = {}) {
  const home = page(title, `<nav><a href="/pricing">Pricing</a></nav><footer><a href="/privacy-policy">Privacy Policy</a><a href="/terms-of-service">Terms of Service</a><a href="/refund-policy">Refund policy</a> Write to support@shop.test</footer>`,
    '<script defer data-domain="shop.test" src="https://plausible.io/js/script.js"></script>');
  return {
    'https://shop.test/': { body: home },
    'http://shop.test/': { status: 301, location: 'https://shop.test/' },
    'https://www.shop.test/': { status: 308, location: 'https://shop.test/' },
    'https://shop.test/privacy-policy': { body: page('Privacy Policy', '<p>Shop Test collects your email to run your account.</p>') },
    'https://shop.test/terms-of-service': { body: page('Terms of Service', '<p>Refunds within 7 days.</p>') },
    'https://shop.test/pricing': { body: page('Pricing', '<p>Starter $9. Refund within 7 days.</p>') },
    'https://shop.test/robots.txt': { type: 'text/plain', body: 'User-agent: *\nAllow: /\nSitemap: https://shop.test/sitemap.xml\n' },
    'https://shop.test/sitemap.xml': { type: 'application/xml', body: '<?xml version="1.0"?><urlset><url><loc>https://shop.test/</loc></url><url><loc>https://shop.test/pricing</loc></url></urlset>' },
    [`https://shop.test/${KEY}.txt`]: { type: 'text/plain', body: KEY },
  };
}

function blueWeb({ wwwFixed = false } = {}) {
  const home = page('Blue', '<footer><a href="/privacy">Privacy</a><a href="/terms">Terms</a> Contact support@shop.test or hello@your-domain.com</footer>');
  return {
    'https://blue.test/': { body: home },
    'http://blue.test/': { status: 301, location: 'https://blue.test/' },
    'https://www.blue.test/': wwwFixed ? { status: 308, location: 'https://blue.test/' } : { body: home },
    'https://blue.test/privacy': { body: page('Privacy', '<p>This policy covers shop.test and its users.</p>') },
    'https://blue.test/terms': { body: page('Terms', '<p>Blue terms.</p>') },
    'https://blue.test/robots.txt': { type: 'text/plain', body: 'User-agent: *\nDisallow: /\n' },
  };
}

/** 假 fetch：按网址给固定的回应，没写的 404 */
function fakeFetch(routes) {
  return async (url) => {
    const r = routes[url];
    if (!r) return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
    if (r.location) return new Response(null, { status: r.status, headers: { location: r.location } });
    return new Response(r.body, { status: r.status || 200, headers: { 'content-type': r.type || 'text/html; charset=utf-8' } });
  };
}
const web = (o = {}) => fakeFetch({ ...shopWeb(o.shop), ...blueWeb(o.blue) });

const noRecord = () => Object.assign(new Error('no mx'), { code: 'ENODATA' });
const SOURCES = {
  gsc: async () => ({ available: true, now: { impressions: 1200, clicks: 30 } }),
  gscPages: async (d) => ({ rows: d === 'shop.test' ? [{ key: 'https://shop.test/pricing', clicks: 5 }] : [] }),
  bing: async () => ({ available: true, sites: [{ site: 'shop.test', now: { impressions: 10, clicks: 1 } }], missing: [{ site: 'blue.test', waiting: true }] }),
  trafficSites: async () => [{ domain: 'shop.test' }],
  traffic: async () => ({ rows: [{ visitors: 40 }] }),
  trafficSources: async () => ({ rows: [{ name: 'chatgpt.com', visitors: 3 }] }),
  statsSites: async () => ['shop'],
  stats: async () => ({ rows: [] }),
  mail: async () => ({ available: true, boxes: [{ box: 'support@shop.test', pending: 1 }] }),
  backlinks: () => ({ totals: { count: 0 } }),
  free: async () => ({ items: [] }),
  mx: async (d) => {
    if (d === 'shop.test') return [{ exchange: 'mx.zoho.com', priority: 10 }];
    throw noRecord();
  },
};
const run = (domain, o = {}) => A.auditSite(domain, { fetchImpl: web(o), sources: SOURCES, now: o.now || NOW, only: o.only || null });
const statuses = (v) => Object.fromEntries(v.phases.flatMap((p) => p.items).map((r) => [r.key, r.status]));
const row = (v, key) => v.phases.flatMap((p) => p.items).find((r) => r.key === key);

// ---------- 读页面的小工具 ----------

test('robots.txt：点名的那组优先，最长规则赢，一样长时 Allow 赢；Disallow 空着是全放行', () => {
  const p = A.parseRobots('User-agent: *\nDisallow: /admin\nAllow: /admin/public\n\nUser-agent: GPTBot\nUser-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: Claude-User\nDisallow:\nSitemap: https://a.test/sitemap.xml');
  assert.deepEqual(p.sitemaps, ['https://a.test/sitemap.xml']);
  assert.equal(p.groups.length, 3);
  assert.deepEqual(p.groups[1].agents, ['gptbot', 'oai-searchbot'], '连着写的几个 User-agent 是一组');
  assert.equal(A.robotsBlocks(p, 'Googlebot', '/'), false);
  assert.equal(A.robotsBlocks(p, 'Googlebot', '/admin/x'), true);
  assert.equal(A.robotsBlocks(p, 'Googlebot', '/admin/public/a'), false);
  assert.equal(A.robotsBlocks(p, 'OAI-SearchBot', '/'), true);
  assert.equal(A.robotsBlocks(p, 'Claude-User', '/admin'), false);
  assert.equal(A.robotsBlocks(A.parseRobots(''), 'Googlebot', '/'), false, '没有 robots 不算挡');
});

test('页面里的邮箱：输入框的 placeholder 不算，Cloudflare 混淆的能解出来，模板占位邮箱认得出', () => {
  const k = 0x2a;
  const enc = (s) => k.toString(16).padStart(2, '0') + [...s].map((c) => (c.charCodeAt(0) ^ k).toString(16).padStart(2, '0')).join('');
  const html = `<input type="email" placeholder="you@example.com"><p>Mail SUPPORT@Shop.test</p><a data-cfemail="${enc('hi@blue.test')}">[email protected]</a><img src="logo@2x.png">
    <script>{"placeholder":"name@company.com"}</script><script>self.__next_f.push([1,"{\\"email_placeholder\\":\\"you@example.com\\",\\"title\\":\\"Sign in\\"}"])</script>
    <script>const f={placeholder:'me@domain.com'}</script>`;
  assert.deepEqual(A.emailsOf(html).sort(), ['hi@blue.test', 'support@shop.test']);
  assert.ok(A.PLACEHOLDER_MAIL.test('support@your-domain.com'));
  assert.ok(A.PLACEHOLDER_MAIL.test('a@example.com'));
  assert.ok(!A.PLACEHOLDER_MAIL.test('a@shop.test'));
  assert.equal(A.visibleText('<body><header>Menu</header><main>Hi <b>there</b></main><footer>f</footer><script>x()</script></body>', { main: true }), 'Hi there');
});

// ---------- 审查一个站 ----------

test('做得齐的站：能自动核对的都过了，要人看的等人勾；现在做的是第一项要人看的', async () => {
  const v = await run('shop.test');
  const s = statuses(v);
  for (const k of ['registry', 'home', 'host', 'home_seo', 'legal', 'contact_email', 'pricing', 'robots', 'sitemap', 'ai_bots', 'gsc', 'bing', 'indexnow', 'plausible', 'biz', 'sources', 'ai_seen', 'mail', 'tdh']) {
    assert.equal(s[k], 'pass', `${k}：${row(v, k).detail}`);
  }
  assert.equal(s.geo, 'manual');
  assert.equal(s.backlinks, 'manual');
  assert.match(row(v, 'contact_email').detail, /support@shop\.test（MX 有 1 条）/);
  assert.match(row(v, 'tdh').detail, /记下了 2 页/);
  assert.match(row(v, 'ai_seen').detail, /从 AI 来的访客 3 人/, 'AI 在看只看 Plausible 里从 AI 点进来的访客');
  assert.equal(v.next.key, 'geo');
  assert.equal(v.score, Math.round((19 / 21) * 100));
  // 结果存下来了，不重新查也读得到
  assert.equal(A.auditView('shop.test', { withLessons: false }).counts.pass, 19);
  assert.match(A.auditText(v), /现在做：按 GEO 的要求过一遍主要页面/);
});

test('克隆没改干净的站：法务页和邮箱写着别的站、www 能单独打开、robots 挡了整站；不收款的不查价格页', async () => {
  const v = await run('blue.test');
  const s = statuses(v);
  assert.equal(s.registry, 'fail', '档案没写代码目录');
  assert.equal(s.indexnow, 'blocked', '要先有代码目录');
  assert.equal(s.host, 'fail');
  assert.match(row(v, 'host').detail, /www\.blue\.test 能单独打开/);
  assert.equal(s.legal, 'fail');
  assert.match(row(v, 'legal').detail, /隐私政策里写着别的站：shop\.test/);
  assert.equal(s.contact_email, 'fail');
  assert.match(row(v, 'contact_email').detail, /support@shop\.test 是别的站的邮箱/);
  assert.match(row(v, 'contact_email').detail, /hello@your-domain\.com 是模板里的占位邮箱/);
  assert.equal(s.robots, 'fail');
  assert.equal(s.ai_bots, 'fail');
  assert.equal(s.ai_seen, 'blocked');
  assert.equal(s.pricing, 'skip');
  assert.equal(s.biz, 'skip');
  assert.equal(s.gsc, 'fail');
  assert.equal(s.bing, 'wait');
  assert.equal(s.mail, 'warn');
  assert.equal(v.next.key, 'registry', '按阶段顺序，先修最前面没过的');
});

test('DNS 没回不算“没有 MX”：重试几次还不行是“查不了”', async () => {
  let calls = 0;
  const flaky = { ...SOURCES, mx: async () => { calls++; throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' }); } };
  const v = await A.auditSite('shop.test', { fetchImpl: web(), sources: flaky, now: NOW, only: ['contact_email'] });
  assert.equal(row(v, 'contact_email').status, 'error');
  assert.match(row(v, 'contact_email').detail, /DNS 没回/);
  assert.equal(calls, 3);
});

// ---------- 建任务、复查关卡、变化 ----------

test('没过的一项建成任务卡，完成标准是复查过了；复查过了卡自动关，记一笔“修好了”', async () => {
  await run('blue.test');
  const { task, existed } = A.auditTask('blue.test', 'host');
  assert.equal(existed, false);
  assert.equal(task.title, 'blue.test：让 http、www 和旧域名都 301 到主域名');
  assert.equal(task.project, 'blue');
  assert.match(task.done_when, /jot audit blue\.test --only host/);
  assert.equal(A.auditTask('blue.test', 'host').existed, true, '有没做完的卡就不再建');
  let v = A.auditView('blue.test', { withLessons: false });
  assert.equal(row(v, 'host').task.id, task.id);
  assert.notEqual(v.next.key, 'host', '已经有卡在做的不当“现在做”');

  v = await run('blue.test', { blue: { wwwFixed: true }, only: ['host'], now: later(2) });
  assert.equal(row(v, 'host').status, 'pass');
  assert.equal(row(v, 'legal').status, 'fail', '只查一项时别的项沿用上次结果');
  const t = T.readTask(task.id);
  assert.equal(t.status, 'done');
  assert.match(t.evidence || JSON.stringify(t), /站点审查/);

  const b = A.auditBoard({ now: later(3) });
  assert.ok(b.fixed.some((h) => h.domain === 'blue.test' && h.key === 'host' && h.from === 'fail'));
  assert.equal(b.sites[0].domain, 'blue.test', '完成度低的排前面');
});

test('有流量的页面标题改了要提醒，勾“知道了”以后不再提醒', async () => {
  await run('shop.test');
  let v = await run('shop.test', { shop: { title: 'Shop Test new headline' }, only: ['tdh'], now: later(1) });
  assert.equal(row(v, 'tdh').status, 'warn');
  assert.match(row(v, 'tdh').detail, /标题改了/);
  A.tickAudit('shop.test', 'tdh', { now: later(2) });
  v = await run('shop.test', { shop: { title: 'Shop Test new headline' }, only: ['tdh'], now: later(3) });
  assert.equal(row(v, 'tdh').status, 'pass');
});

test('要人看的勾上就过，过了复查天数又要再看；自动核对的不让勾；标不适用就跳过，能撤销', async () => {
  await run('shop.test');
  A.tickAudit('shop.test', 'geo', { by: 'claude', note: '首页开头改过了', now: NOW });
  let v = await run('shop.test', { only: ['geo'], now: later(1) });
  assert.equal(row(v, 'geo').status, 'pass');
  assert.match(row(v, 'geo').detail, /claude .*核对过：首页开头改过了/);
  v = await run('shop.test', { only: ['geo'], now: new Date(NOW.getTime() + 91 * 86400000) });
  assert.equal(row(v, 'geo').status, 'manual', '90 天后要再看一遍');

  assert.throws(() => A.tickAudit('shop.test', 'robots'), /自动核对的/);
  A.tickAudit('shop.test', 'backlinks', { note: '在别处发过' });
  v = await run('shop.test', { only: ['backlinks'] });
  assert.equal(row(v, 'backlinks').status, 'pass', '外链库没有、人勾过也算');

  A.tickAudit('shop.test', 'mail', { off: true, note: '这个站不收信' });
  v = await run('shop.test', { only: ['mail'] });
  assert.equal(row(v, 'mail').status, 'skip');
  assert.match(row(v, 'mail').detail, /不适用：这个站不收信/);
  A.tickAudit('shop.test', 'mail', { off: true, undo: true });
  v = await run('shop.test', { only: ['mail'] });
  assert.equal(row(v, 'mail').status, 'pass');
});

// ---------- 你加的检查项 ----------

test('加检查项：页面里有某句话、某个网址能打开、代码里有某个文件；只管某个项目的别的站不查；删了就没了', async () => {
  const a = A.addAuditItem({ title: '首页写了退款期限', check: { type: 'contains', path: '/terms-of-service', text: 'within 7 days' }, phase: 'pages', projects: ['shopapp', '没这个项目'] });
  assert.equal(a.id, 'C-0001');
  assert.deepEqual(a.projects, ['shopapp'], '不认识的项目名丢掉');
  const b = A.addAuditItem({ title: '有退款政策页', check: { type: 'page', path: '/refund-policy' } });
  const c = A.addAuditItem({ title: '有 llms.txt', check: { type: 'file', file: 'public/llms.txt' }, who: 'agent' });
  const m = A.addAuditItem({ title: '客服话术过一遍', recheck: 30 });
  assert.equal(m.check.type, 'manual');
  assert.equal(m.phase, 'ops', '人看的默认放运营');
  assert.throws(() => A.addAuditItem({ title: '坏路径', check: { type: 'file', file: '../x' } }), /相对路径/);
  assert.throws(() => A.addAuditItem({ title: '没写字', check: { type: 'contains', path: '/' } }), /那句话/);

  const v = await run('shop.test');
  assert.equal(row(v, a.id).status, 'pass');
  assert.equal(row(v, b.id).status, 'fail');
  assert.match(row(v, b.id).detail, /\/refund-policy 返回 HTTP 404/);
  assert.equal(row(v, c.id).status, 'fail');
  assert.equal(row(v, m.id).status, 'manual');
  assert.equal(row(v, a.id).custom, true);

  const w = await run('blue.test');
  assert.equal(row(w, a.id).status, 'skip', '只管 shopapp');
  assert.equal(row(w, c.id).status, 'blocked', '没代码目录先等档案');

  const list = A.auditChecklist();
  assert.ok(list.every((x) => !('run' in x) && !('applies' in x)), '给页面的清单不带函数');
  assert.deepEqual(list.find((x) => x.key === a.id).check, { type: 'contains', path: '/terms-of-service', text: 'within 7 days' });

  A.removeAuditItem(b.id);
  assert.ok(!A.auditItems().some((x) => x.key === b.id));
});

// ---------- 建议：记录里的“检查项候选”、主线准则 ----------

test('记录里写的“检查项候选”和讲上线的准则会成为建议；采纳了变成检查项，划掉了不再出现', () => {
  addEntry({ text: 'shopapp 修好退款页\n做了什么：……\n检查项候选：退款政策页能打开｜因为：Creem 审核要看｜怎么查：打开 /refund-policy｜项目：shopapp、不存在｜阶段：页面\n检查项候选：短', source: 'claude' });
  addEntry({ text: '引用别人的话：“检查项候选：这句不算”', source: 'codex' });
  F.createRule({ text: '新站上线前先在 GSC 提交 sitemap', area: 'ship' });
  F.createRule({ text: '动手前先读经验卡', area: 'work' });
  const idx = new Index();
  idx.refresh();

  let cands = A.auditCandidates(idx);
  const said = cands.find((c) => c.kind === 'said');
  assert.ok(said);
  assert.equal(said.title, '退款政策页能打开');
  assert.equal(said.why, 'Creem 审核要看');
  assert.equal(said.how, '打开 /refund-policy');
  assert.deepEqual(said.projects, ['shopapp']);
  assert.equal(said.phase, 'pages');
  assert.equal(cands.filter((c) => c.kind === 'said').length, 1, '太短的、引号里的不算');
  const rule = cands.find((c) => c.kind === 'rule');
  assert.equal(rule.title, '新站上线前先在 GSC 提交 sitemap');
  assert.equal(cands.filter((c) => c.kind === 'rule').length, 1, '只要讲上线、SEO、运营这些的准则（做事方式的不算）');

  const item = A.adoptCandidate(idx, said.key, { check: { type: 'page', path: '/refund-policy' } });
  assert.equal(item.from, said.key);
  assert.equal(item.check.type, 'page');
  assert.throws(() => A.adoptCandidate(idx, said.key), /不在了/);
  A.dismissCandidate(rule.key);
  cands = A.auditCandidates(idx);
  assert.equal(cands.length, 0);
});

// ---------- 总表、几个站共有的毛病 ----------

test('总表：每站一行每项一格；两个站都没过的一项建成主线要事，每站一张卡挂上去，再建就是挂新卡', async () => {
  const x = A.addAuditItem({ title: '首页有 Trustpilot 评价', check: { type: 'contains', path: '/', text: 'Trustpilot' } });
  await run('shop.test');
  await run('blue.test');
  const b = A.auditBoard({ now: NOW });
  assert.equal(b.sites.length, 2);
  assert.equal(b.sites[0].cells.legal.s, 'fail');
  const common = b.common.find((c) => c.key === x.id);
  assert.deepEqual(common.fail.sort(), ['blue.test', 'shop.test']);
  assert.ok(!b.common.some((c) => c.key === 'legal'), '只有一个站没过的不算共有');
  assert.deepEqual(b.never, []);

  const g = A.auditGoal(x.id, { now: NOW });
  assert.equal(g.existed, false);
  assert.equal(g.tasks.length, 2);
  assert.match(g.goal.title, /所有站：首页有 Trustpilot 评价/);
  assert.deepEqual(F.readFocus().goals[0].tasks.sort(), g.tasks.sort());
  assert.equal(A.auditBoard({ now: NOW }).common.find((c) => c.key === x.id).goal.id, g.goal.id);
  const again = A.auditGoal(x.id, { now: NOW });
  assert.equal(again.existed, true);
  assert.equal(again.goal.id, g.goal.id);
  assert.throws(() => A.auditGoal('bing'), /没有站卡在这一项上/);

  const iv = A.auditItemView(x.id);
  assert.equal(iv.sites.length, 2);
  assert.ok(iv.sites.every((s) => s.status === 'fail' && s.task));
});

test('全部跑一遍：几个站一起查，Bing、邮件这些只读一次，记下这次全部审查的时间', async () => {
  let bingCalls = 0;
  const sources = { ...SOURCES, bing: async () => { bingCalls++; return SOURCES.bing(); } };
  const seen = [];
  const out = await A.auditAll({ fetchImpl: web(), sources, onSite: (d) => seen.push(d), now: NOW });
  assert.deepEqual(out.map((o) => o.domain).sort(), ['blue.test', 'shop.test']);
  assert.deepEqual(seen.sort(), ['blue.test', 'shop.test']);
  assert.equal(bingCalls, 1);
  assert.ok(A.auditBoard().last_full_at);
});
