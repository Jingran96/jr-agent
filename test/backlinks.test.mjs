// 外链库（src/backlinks.mjs）：清洗输入、从文章 HTML 里找我们的链接、核对结果、增删改、收录、报价单、筛选和合计，
// 免费外链总表（猜类型、像垃圾、导入合并、对项目）和免费平台，还有命令行（jot backlinks / jot backlink）和接口。全在临时目录（JOT_BACKLINKS、JOT_SITES），核对用假的 fetch，不联网。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-backlinks-')));
const DATA = path.join(tmp, 'data');
const FILE = path.join(tmp, 'backlinks.json');
const SITES = path.join(tmp, 'sites.json');
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(SITES, JSON.stringify({ sites: [
  { domain: 'demoimg.ai', aliases: ['banana-demo.com'], project: 'demoimg' },
  { domain: 'shop.com', project: 'shop' },
] }));
process.env.JOT_DATA = DATA;
process.env.JOT_BACKLINKS = FILE;
process.env.JOT_SITES = SITES;

const B = await import('../src/backlinks.mjs');
const { localDate } = await import('../src/config.mjs');

const day = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return localDate(d);
};
const reset = () => fs.rmSync(FILE, { force: true });

test('清洗：域名、网址、流量写法', () => {
  assert.equal(B.cleanDomain('https://www.TechBullion.com/some/post?x=1'), 'techbullion.com');
  assert.equal(B.cleanDomain('demoimg.ai.'), 'demoimg.ai');
  assert.equal(B.cleanDomain('not a domain'), '');
  assert.equal(B.cleanUrl('techbullion.com/a'), 'https://techbullion.com/a');
  assert.equal(B.cleanUrl('javascript:alert(1)'), null);
  assert.equal(B.cleanUrl(''), '');
  assert.equal(B.cleanCount('20.2K'), 20200);
  assert.equal(B.cleanCount('1.2m'), 1200000);
  assert.equal(B.cleanCount('3万'), 30000);
  assert.equal(B.cleanCount('1,234'), 1234);
  assert.equal(B.cleanCount(''), null);
  assert.equal(B.cleanCount('很多'), undefined);
});

test('读文章：noindex、canonical、链接类型、旧域名、多一个点的坏链接', () => {
  const html = `<html><head><meta name="robots" content="noindex, follow"><link rel="canonical" href="/post/"></head><body>
    <a href="https://demoimg.ai/tools" rel="nofollow noopener">AI <b>editor</b></a>
    <a href="https://www.banana-demo.com/">Nano Banana</a>
    <a href="https://demoimg.ai./">broken</a>
    <a href="https://other.com/">other</a></body></html>`;
  const r = B.inspectHtml(html, 'https://blog.com/post/', ['demoimg.ai', 'banana-demo.com']);
  assert.equal(r.noindex, true);
  assert.equal(r.canonical, 'https://blog.com/post/');
  assert.equal(r.links.length, 3);
  assert.deepEqual(r.links[0], { href: 'https://demoimg.ai/tools', rel: 'nofollow', text: 'AI editor', broken: null });
  assert.equal(r.links[1].rel, 'dofollow');
  assert.equal(r.links[2].broken, 'demoimg.ai.');
});

test('核对结果：被拦了、文章没了、只有坏链接、x-robots-tag', () => {
  const x = { site: 'demoimg.ai', article_url: 'https://blog.com/a' };
  assert.equal(B.checkResult({ http: 403, final_url: x.article_url, html: '' }, x).blocked, true);
  assert.equal(B.checkResult({ http: 503, final_url: x.article_url, html: '' }, x).blocked, true);
  assert.equal(B.checkResult({ http: 404, final_url: x.article_url, html: '' }, x).gone, true);
  const bad = B.checkResult({ http: 200, final_url: x.article_url, html: '<a href="https://demoimg.ai./">x</a>' }, x);
  assert.equal(bad.found, true);
  assert.equal(bad.broken, 'demoimg.ai.');
  const ok = B.checkResult({ http: 200, final_url: 'https://blog.com/a/', html: '<a href="https://demoimg.ai./">x</a><a href="https://demoimg.ai/">Nano</a>', robots: 'noindex' }, x);
  assert.equal(ok.broken, undefined);
  assert.equal(ok.anchor, 'Nano');
  assert.equal(ok.noindex, true);
  assert.equal(ok.final_url, undefined, '只差末尾斜杠不算跳转');
  const none = B.checkResult({ http: 200, final_url: x.article_url, html: '<p>no links</p>' }, x);
  assert.equal(none.found, false);
});

test('加、改、重复、删、撤销', () => {
  reset();
  const a = B.addBacklink({ media: 'https://www.techbullion.com/x', site: 'banana-demo.com', price: '$30', vendor: 'Alex', ordered_at: day(-3) });
  assert.equal(a.id, 'B-0001');
  assert.equal(a.media, 'techbullion.com');
  assert.equal(a.site, 'demoimg.ai', '旧域名记成档案里的现用域名');
  assert.equal(a.price, 30);
  assert.equal(a.state, 'ordered');
  assert.equal(a.waiting_days, 3);
  assert.throws(() => B.addBacklink({ media: 'techbullion.com', site: 'demoimg.ai' }), (e) => e.status === 409 && /B-0001/.test(e.message));
  assert.equal(B.addBacklink({ media: 'techbullion.com', site: 'demoimg.ai', allow_dup: true }).id, 'B-0002');
  assert.throws(() => B.addBacklink({ site: 'demoimg.ai' }), /发在哪个站/);
  assert.throws(() => B.addBacklink({ media: 'a.com', published_at: '11/27' }), /日期/);
  assert.throws(() => B.addBacklink({ media: 'a.com', dr: 120 }), /DR/);

  // 没写下单日期：按发出日期算
  const p = B.addBacklink({ media: 'nerdbot.com', site: 'shop.com', article_url: 'https://nerdbot.com/p', published_at: day(-1) });
  assert.equal(p.ordered_at, day(-1));
  assert.equal(p.state, 'published');

  // 付了没写日期记成今天；改文章地址把上次核对清掉
  B.updateBacklink('B-0001', { article_url: 'https://techbullion.com/post', published_at: day(0), paid: 'yes' });
  const fs1 = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  fs1.items[0].check = { at: 'x', found: true };
  fs.writeFileSync(FILE, JSON.stringify(fs1));
  let u = B.readBacklink('B-0001');
  assert.equal(u.paid, 'paid');
  assert.equal(u.paid_at, localDate());
  assert.equal(u.state, 'published');
  assert.ok(u.check);
  u = B.updateBacklink('B-0001', { article_url: 'https://techbullion.com/post-2' });
  assert.equal(u.check, null);
  u = B.updateBacklink('B-0001', { paid: 'no' });
  assert.equal(u.paid, 'unpaid');
  assert.equal(u.paid_at, '');
  assert.throws(() => B.updateBacklink('B-0001', { media: '' }), /发在哪个站/);

  B.removeBacklink('B-0002');
  assert.equal(B.listBacklinks().items.some((x) => x.id === 'B-0002'), false);
  assert.throws(() => B.readBacklink('B-0002'), (e) => e.status === 404);
  B.restoreBacklink('B-0002');
  assert.equal(B.readBacklink('B-0002').media, 'techbullion.com');
  // 删掉的编号不复用
  B.removeBacklink('B-0002');
  assert.equal(B.addBacklink({ media: 'c.com' }).id, 'B-0004');
});

test('收录：发出后不久查到的才算得出几天收录', () => {
  reset();
  const fresh = B.addBacklink({ media: 'a.com', article_url: 'https://a.com/1', published_at: day(-5) });
  let x = B.updateBacklink(fresh.id, { indexed: 'yes' });
  assert.equal(x.index.state, 'yes');
  assert.equal(x.index.first_yes, localDate());
  assert.equal(x.index_lag, 5);

  // 很早发的、第一次查就收了：只知道收了，不知道哪天收的
  const old = B.addBacklink({ media: 'b.com', article_url: 'https://b.com/1', published_at: day(-100) });
  x = B.updateBacklink(old.id, { indexed: 'yes' });
  assert.equal(x.index.first_yes, null);
  assert.equal(x.index_lag, null);

  // 先查过没收，后来收了：算得出
  const late = B.addBacklink({ media: 'c.com', article_url: 'https://c.com/1', published_at: day(-100) });
  B.updateBacklink(late.id, { indexed: 'no', indexed_at: day(-40) });
  x = B.updateBacklink(late.id, { indexed: 'yes', indexed_at: day(-30) });
  assert.equal(x.index.first_yes, day(-30));
  assert.equal(x.index_lag, 70);
  // 清掉
  assert.equal(B.updateBacklink(late.id, { indexed: '' }).index, null);
  assert.throws(() => B.updateBacklink(late.id, { indexed: 'maybe' }), /收录/);
});

test('报价单：价钱变了留历史，买过的那条没填质量就用报价单上的', () => {
  reset();
  const r1 = B.importOffers([{ media: 'https://techbullion.com/', price: '22$', dr: '81.0', traffic: '20.2K', link_type: 'Dofollow' }, { media: 'nerdbot.com', price: 20 }], { vendor: 'Alex', at: '2026-07-01' });
  assert.deepEqual(r1, { added: 2, updated: 0, changed: [] });
  const r2 = B.importOffers([{ media: 'techbullion.com', price: 30, dr: 81, traffic: '20.2K' }, { media: '', price: 1 }], { vendor: 'Alex', at: '2026-11-27' });
  assert.deepEqual(r2, { added: 0, updated: 1, changed: [{ media: 'techbullion.com', from: 22, to: 30 }] });
  assert.throws(() => B.importOffers([{ media: 'x.com', price: 'free' }], { vendor: 'Alex' }), /价钱不对/);
  assert.throws(() => B.importOffers([], {}), /空的/);

  B.addBacklink({ media: 'techbullion.com', site: 'demoimg.ai', article_url: 'https://techbullion.com/a', published_at: day(-20), price: 22, paid: 'paid', vendor: 'Alex', indexed: 'yes' });
  B.addBacklink({ media: 'techbullion.com', site: 'shop.com', price: 30, vendor: 'Alex', dr: 70 });
  const items = B.listBacklinks().items;
  const pub = items.find((x) => x.site === 'demoimg.ai');
  assert.equal(pub.quality.dr, 81);
  assert.equal(pub.quality.link_type, 'dofollow');
  assert.deepEqual(pub.quality_from, { vendor: 'Alex', at: '2026-11-27' });
  assert.deepEqual(pub.own_quality, {});
  assert.equal(pub.offer_price, 30);
  const own = items.find((x) => x.site === 'shop.com');
  assert.equal(own.quality.dr, 70, '自己填的优先');
  assert.equal(own.quality.traffic, 20200);

  const o = B.listOffers({ sort: 'bought' });
  assert.equal(o.offers[0].media, 'techbullion.com');
  assert.deepEqual(o.offers[0].prices, [{ at: '2026-07-01', price: 22 }, { at: '2026-11-27', price: 30 }]);
  assert.deepEqual(o.offers[0].bought, { n: 2, published: 1, indexed: 1, sites: ['demoimg.ai', 'shop.com'], last: localDate(), last_price: 30, avg_price: 26 });
  assert.equal(o.offers[1].bought, null);
  assert.equal(o.updated_at, '2026-11-27');
  assert.deepEqual(B.listOffers({ sort: 'price' }).offers.map((x) => x.media), ['nerdbot.com', 'techbullion.com']);
  assert.deepEqual(B.listOffers({ q: 'nerd' }).offers.map((x) => x.media), ['nerdbot.com']);
  assert.equal(B.knownMedia().has('nerdbot.com'), true);
  assert.equal(B.knownMedia().has('evil.com'), false);
});

test('筛选和合计：等发、已发、没收录、有问题、没付，叫停的不算', () => {
  reset();
  const mk = (o) => B.addBacklink({ vendor: 'Alex', ...o });
  mk({ media: 'a.com', site: 'demoimg.ai', article_url: 'https://a.com/1', published_at: day(-30), price: 30, paid: 'paid', indexed: 'yes' });
  mk({ media: 'b.com', site: 'demoimg.ai', article_url: 'https://b.com/1', published_at: day(-20), price: 20, paid: 'unpaid', indexed: 'no' });
  mk({ media: 'c.com', site: 'shop.com', article_url: 'https://c.com/1', published_at: day(-10), price: 0, paid: 'paid' });
  mk({ media: 'd.com', site: 'shop.com', ordered_at: day(-2) });
  mk({ media: 'e.com', site: 'shop.com', ordered_at: day(-9), price: 125, status: 'cancelled' });
  mk({ media: 'f.com', site: 'demoimg.ai', article_url: 'https://f.com/1', published_at: day(-3), price: 15, paid: 'unpaid' });
  const d0 = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  d0.items.find((x) => x.media === 'b.com').check = { at: 'x', http: 200, found: true, rel: 'dofollow', noindex: true };
  d0.items.find((x) => x.media === 'c.com').check = { at: 'x', http: 403, blocked: true };
  fs.writeFileSync(FILE, JSON.stringify(d0));

  const d = B.listBacklinks();
  assert.equal(d.items.length, 5, '“全部”不列叫停的');
  assert.deepEqual(d.views, { all: 5, ordered: 1, published: 4, unindexed: 3, problem: 1, unpaid: 2 });
  const t = d.totals;
  assert.equal(t.count, 5);
  assert.equal(t.cancelled, 1);
  assert.equal(t.published, 4);
  assert.equal(t.indexed, 1);
  assert.equal(t.not_indexed, 1);
  assert.equal(t.index_unknown, 2);
  assert.deepEqual(t.spent, { USD: 65 });
  assert.deepEqual(t.unpaid, { USD: 35 });
  assert.equal(t.unpaid_count, 2);
  assert.equal(t.no_price, 1);
  assert.equal(B.listBacklinks({ view: 'problem' }).items[0].problem, '文章页写了 noindex，Google 不会收');
  // 被拦了的不算问题；自己看过说不在才算
  assert.equal(B.listBacklinks().items.find((x) => x.media === 'c.com').problem, null);
  const c = B.listBacklinks().items.find((x) => x.media === 'c.com');
  assert.equal(B.updateBacklink(c.id, { link_ok: 'no' }).problem, '链接不见了（自己看过）');
  assert.equal(B.updateBacklink(c.id, { link_ok: '' }).manual, null);

  const s = B.listBacklinks({ site: 'shop.com' });
  assert.deepEqual(s.items.map((x) => x.media), ['d.com', 'c.com']);
  assert.equal(s.totals.cancelled, 1);
  assert.deepEqual(d.sites, [{ name: 'demoimg.ai', n: 3 }, { name: 'shop.com', n: 2 }]);
  assert.deepEqual(B.listBacklinks({ q: 'f.com' }).items.map((x) => x.media), ['f.com']);
  // 最近发的排前面
  assert.deepEqual(B.listBacklinks({ view: 'published' }).items.map((x) => x.media), ['f.com', 'c.com', 'b.com', 'a.com']);
});

test('核对一条：读到了存结果；这次被拦了留着上次的', async () => {
  reset();
  const x = B.addBacklink({ media: 'blog.com', site: 'banana-demo.com', article_url: 'https://blog.com/a', published_at: day(-3) });
  const page = (status, html, url = 'https://blog.com/a') => async () => new Response(html, { status, headers: { 'content-type': 'text/html' } });
  let r = await B.checkBacklink(x.id, { fetchImpl: page(200, '<a href="https://www.banana-demo.com/" rel="sponsored">Nano</a>') });
  assert.equal(r.check.found, true);
  assert.equal(r.check.rel, 'sponsored');
  assert.equal(r.problem, '链接是 sponsored');
  r = await B.checkBacklink(x.id, { fetchImpl: page(403, 'Just a moment...') });
  assert.equal(r.check.found, true, '留着上次读到的');
  assert.equal(r.check.last_try.blocked, true);
  r = await B.checkBacklink(x.id, { fetchImpl: async () => { throw Object.assign(new Error('x'), { cause: { code: 'ENOTFOUND' } }); } });
  assert.equal(r.check.last_try.error, 'ENOTFOUND');
  r = await B.checkBacklink(x.id, { fetchImpl: page(404, 'gone') });
  assert.equal(r.problem, '文章没了（404）');
  const y = B.addBacklink({ media: 'z.com', site: 'demoimg.ai' });
  await assert.rejects(B.checkBacklink(y.id), /还没填文章地址/);

  // 核对全部：只读已发、有文章地址的
  const seen = [];
  const run = B.checkAll({ fetchImpl: async (u) => (seen.push(u), new Response('<a href="https://demoimg.ai/">x</a>', { status: 200 })) });
  assert.equal(run.started, true);
  assert.equal(run.count, 1);
  assert.equal(B.checking(), true);
  assert.equal(B.checkAll().started, false);
  await run.done;
  assert.deepEqual(seen, ['https://blog.com/a']);
  assert.equal(B.checking(), false);
});

test('去 Google 查收录的地址', () => {
  assert.equal(B.googleCheckUrl('https://www.educba.com/nano-banana/'), 'https://www.google.com/search?hl=en&q=site%3Awww.educba.com%2Fnano-banana');
});

test('命令行：jot backlink add / set / 单条 / backlinks / offers', () => {
  reset();
  const env = { ...process.env, JOT_DATA: DATA, JOT_BACKLINKS: FILE, JOT_SITES: SITES };
  const jot = (...args) => execFileSync(process.execPath, ['bin/jot.mjs', ...args], { cwd: ROOT, env, encoding: 'utf8' });
  const added = JSON.parse(jot('backlink', 'add', '--media', 'techbullion.com', '--site', 'demoimg.ai', '--article', 'https://techbullion.com/p', '--published', day(-2), '--price', '22', '--vendor', 'Alex'));
  assert.deepEqual(added, { ok: true, id: 'B-0001', media: 'techbullion.com', site: 'demoimg.ai', state: 'published', index: null, problem: null });
  assert.equal(JSON.parse(jot('backlink', 'set', 'B-0001', '--indexed', 'yes', '--paid', 'no')).index, 'yes');
  const dup = (() => {
    try {
      jot('backlink', 'add', '--media', 'techbullion.com', '--site', 'demoimg.ai', '--article', 'https://techbullion.com/p');
    } catch (e) {
      return JSON.parse(e.stdout);
    }
  })();
  assert.equal(dup.ok, false);
  assert.match(dup.error, /已经记过了/);
  assert.equal(JSON.parse(jot('backlink', 'add', '--media', 'techbullion.com', '--site', 'demoimg.ai', '--article', 'https://techbullion.com/p', '--allow-dup')).id, 'B-0002');
  const list = jot('backlinks');
  assert.match(list, /外链 2 条：已发 2/);
  assert.match(list, /B-0001 \[已发\] techbullion\.com → demoimg\.ai/);
  assert.match(list, /\$22 没付/);
  assert.match(jot('backlink', 'B-0001'), /Google 查收录：https:\/\/www\.google\.com\/search/);
  assert.equal(JSON.parse(jot('backlinks', '--view', 'unpaid', '--json')).items.length, 1);
  const rows = path.join(tmp, 'offers.json');
  fs.writeFileSync(rows, JSON.stringify([{ media: 'techbullion.com', price: 30, dr: 81 }]));
  assert.deepEqual(JSON.parse(jot('backlink', 'offers-import', '--file', rows, '--vendor', 'Alex', '--date', '2026-11-27')), { ok: true, added: 1, updated: 0, changed: [] });
  assert.match(jot('backlink', 'offers'), /techbullion\.com {2}\$30 {2}DR 81 {2}· Alex {2}· 买过 2 次（demoimg\.ai），收录 1\/2/);
});

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

test('接口：/api/backlinks 读、加、改、删、撤销，图标只给记过的站', async (t) => {
  reset();
  const port = await freePort();
  const base = `http://localhost:${port}`;
  const data = path.join(tmp, 'server-data');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ organize: { enabled: false } }));
  const empty = path.join(tmp, 'empty');
  const server = spawn(process.execPath, ['src/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, JOT_PORT: String(port), JOT_DATA: data, JOT_BACKLINKS: FILE, JOT_SITES: SITES, JOT_BUTLER: empty, JOT_AICODING: empty, JOT_CLAUDE_DIR: empty, JOT_CODEX_HOME: empty },
    stdio: 'ignore',
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      await new Promise((r) => {
        server.once('exit', r);
        server.kill();
      });
    }
  });
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/backlinks`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const call = async (url, body) => {
    const res = await fetch(base + url, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  let r = await call('/api/backlinks');
  assert.equal(r.status, 200);
  assert.equal(r.body.totals.count, 0);
  assert.equal(r.body.checking, false);
  r = await call('/api/backlinks', { media: 'nerdbot.com', site: 'demoimg.ai', price: 25, ordered_at: day(-1) });
  assert.equal(r.status, 200);
  assert.equal(r.body.id, 'B-0001');
  r = await call('/api/backlinks', { media: 'nerdbot.com', site: 'demoimg.ai' });
  assert.equal(r.status, 409);
  r = await call('/api/backlinks', { media: '' });
  assert.equal(r.status, 400);
  r = await call('/api/backlinks/B-0001', { article_url: 'https://nerdbot.com/p', indexed: 'no' });
  assert.equal(r.body.state, 'published');
  assert.equal(r.body.index.state, 'no');
  r = await call('/api/backlinks?view=unindexed');
  assert.deepEqual(r.body.items.map((x) => x.id), ['B-0001']);
  r = await call('/api/backlinks/B-0001/delete', {});
  assert.equal(r.body.ok, true);
  assert.equal((await call('/api/backlinks')).body.totals.count, 0);
  r = await call('/api/backlinks/B-0001/restore', {});
  assert.equal(r.body.id, 'B-0001');
  assert.equal((await call('/api/backlinks/B-0009', { note: 'x' })).status, 404);
  r = await call('/api/backlinks/offers');
  assert.deepEqual(r.body.offers, []);
  const icon = await fetch(`${base}/api/backlinks/icon?site=evil.example`);
  assert.equal(icon.status, 404);
  // 免费外链：读、筛、改标记、删、撤销；免费平台
  B.importFree([{ domain: 'nerdbot.com', as: 38, url: 'https://nerdbot.com/p', title: 'Post' }, { domain: 'seopxl-lab.shop', as: 2 }], { source: 'semrush' });
  B.importChannels([{ name: 'Product Hunt', domain: 'producthunt.com', link: 'Nofollow' }]);
  r = await call('/api/backlinks/free');
  assert.equal(r.body.totals.domains, 2);
  assert.equal(r.body.channels_count, 1);
  assert.deepEqual(r.body.items.find((x) => x.domain === 'nerdbot.com').paid_ids, ['B-0001']);
  r = await call('/api/backlinks/free?view=spam');
  assert.deepEqual(r.body.items.map((x) => x.domain), ['seopxl-lab.shop']);
  r = await call('/api/backlinks/free/F-0002', { spam: 'no' });
  assert.equal(r.body.spam, false);
  r = await call('/api/backlinks/free/F-0001', { kind: 'bogus' });
  assert.equal(r.status, 400);
  r = await call('/api/backlinks/free/F-0001/delete', {});
  assert.equal((await call('/api/backlinks/free')).body.totals.domains, 1);
  r = await call('/api/backlinks/free/F-0001/restore', {});
  assert.equal(r.body.domain, 'nerdbot.com');
  assert.equal((await call('/api/backlinks/free/F-0099', { note: 'x' })).status, 404);
  r = await call('/api/backlinks/channels');
  assert.equal(r.body.channels[0].link_type, 'nofollow');
});

test('免费外链：域名清洗、猜类型、像垃圾', () => {
  assert.equal(B.cleanHost('https://www.Blog.UVM.edu/2020/x'), 'blog.uvm.edu');
  assert.equal(B.cleanHost('ครูไดอารี่.com'), 'ครูไดอารี่.com');
  assert.equal(B.cleanHost('not a domain'), '');
  const kind = (domain, ...urls) => B.guessKind({ domain, pages: urls.map((u) => (typeof u === 'string' ? { url: u } : u)) });
  assert.equal(kind('teach.blogspot.com', 'https://teach.blogspot.com/2020/01/a.html'), 'platform');
  assert.equal(kind('substack.com', 'https://x.substack.com/p/a/comments'), 'platform');
  assert.equal(kind('toolify.ai'), 'directory');
  assert.equal(kind('toolshow.com', 'https://toolshow.com/power-tool-voltages/'), 'article');
  assert.equal(kind('x.com', { url: 'https://x.com/a', title: 'Submit AI Tools – AI Tools Directory' }), 'directory');
  assert.equal(kind('uni-halle.de', 'https://blogs.uni-halle.de/a/comment-page-3/', 'https://blogs.uni-halle.de/b/'), 'comment');
  // 五页里只有一页是作者页：按多数算文章页
  assert.equal(kind('3.st', 'https://3.st/a/', 'https://3.st/b/', 'https://3.st/author/x/', 'https://3.st/about/'), 'article');
  assert.equal(kind('ride.guru', 'https://ride.guru/content/newsroom/a', 'https://ride.guru/content/users/Mia'), 'profile');
  assert.equal(kind('w2solo.com', 'https://w2solo.com/topics/7648'), 'forum');
  assert.equal(kind('example.com', 'https://example.com/post/'), 'article');
  assert.equal(B.looksSpam({ domain: 'gladeflowers.com', pages: [{ url: 'https://gladeflowers.com/a', title: '🏆🏆Boost your Google rankings with Premium PBN & Link Building🏆🏆' }] }), true);
  assert.equal(B.looksSpam({ domain: 'seopxl-ranking-boost-lab.shop', pages: [] }), true);
  assert.equal(B.looksSpam({ domain: 'domraider.eu.com', pages: [] }), true);
  assert.equal(B.looksSpam({ domain: 'seotrainingdenver.com', pages: [{ url: 'https://seotrainingdenver.com/contact', title: 'Contact - Sean Hakes' }] }), false);
});

test('免费外链：导入合并、对项目、改标记、删和撤销、和付费的对上', () => {
  reset();
  B.addBacklink({ media: 'techbullion.com', site: 'demoimg.ai', article_url: 'https://techbullion.com/a', published_at: day(-3) });
  let r = B.importFree([
    { domain: 'techbullion.com', as: 47, url: 'https://techbullion.com/a', title: 'A' },
    { domain: 'uvm.edu', as: 60, url: 'https://blog.uvm.edu/x/', title: 'X' },
    { domain: 'uvm.edu', as: 60, url: 'https://blog.uvm.edu/x/', title: 'X again' },
    { domain: 'gladeflowers.com', as: 2, url: 'https://gladeflowers.com/p', title: 'Premium PBN & Link Building' },
    { domain: 'nourl.com', as: 12 },
    { domain: '', url: '' },
  ], { source: 'semrush', label: 'Semrush 外链导出', at: '2026-08-31' });
  assert.deepEqual(r, { added: 4, pages_added: 3, mapped: 0, skipped: 1, total: 4 });
  // 名单：写了域名的不并到上一级域名去；分数原来没有才补
  r = B.importFree([{ domain: 'blog.uvm.edu', url: 'https://blog.uvm.edu/y/' }, { domain: 'uvm.edu', as: 10 }], { source: 'list' });
  assert.equal(r.added, 1);
  let l = B.listFree();
  assert.equal(l.totals.domains, 5);
  assert.equal(l.items.find((x) => x.domain === 'uvm.edu').as, 60);
  assert.equal(l.items.find((x) => x.domain === 'uvm.edu').pages[0].title, 'X');
  assert.deepEqual(l.items.map((x) => x.domain), ['uvm.edu', 'techbullion.com', 'nourl.com', 'gladeflowers.com', 'blog.uvm.edu']);
  assert.deepEqual(l.views, { all: 5, high: 2, mid: 0, low: 2, none: 1, spam: 1, paid: 1 });
  assert.deepEqual(l.items.find((x) => x.domain === 'techbullion.com').paid_ids, ['B-0001']);
  assert.deepEqual(l.sources.map((s) => [s.source, s.n]), [['semrush', 4], ['list', 1]]);
  // 以后对项目：只带网址和站的表；旧域名记成现用域名
  r = B.importFree([{ url: 'https://blog.uvm.edu/x/', site: 'banana-demo.com' }, { url: 'https://gladeflowers.com/p', site: 'shop.com' }]);
  assert.deepEqual([r.added, r.mapped], [0, 2]);
  l = B.listFree();
  assert.deepEqual(l.items.find((x) => x.domain === 'uvm.edu').sites, ['demoimg.ai']);
  assert.equal(l.totals.mapped, 2);
  // 改：类型、垃圾标记（空回到猜的）、只改一页的项目
  const id = l.items.find((x) => x.domain === 'gladeflowers.com').id;
  let x = B.updateFree(id, { spam: 'no', kind: 'comment' });
  assert.deepEqual([x.spam, x.spam_guessed, x.kind, x.kind_guessed], [false, false, 'comment', false]);
  x = B.updateFree(id, { spam: '', kind: '' });
  assert.deepEqual([x.spam, x.spam_guessed, x.kind, x.kind_guessed], [true, true, 'article', true]);
  assert.throws(() => B.updateFree(id, { kind: 'bogus' }), /类型/);
  assert.throws(() => B.updateFree(id, { site: 'demoimg.ai', url: 'https://gladeflowers.com/none' }), /没有这个网址/);
  x = B.updateFree(id, { site: '' });
  assert.deepEqual(x.sites, []);
  assert.equal(B.listFree({ view: 'spam' }).items.length, 1);
  assert.equal(B.listFree({ kind: 'article', q: 'uvm' }).items.length, 2);
  B.removeFree(id);
  assert.equal(B.listFree().totals.domains, 4);
  assert.throws(() => B.readFree(id), /没有这条免费外链/);
  B.restoreFree(id);
  assert.equal(B.readFree(id).domain, 'gladeflowers.com');
  // 付费那条叫停了就不算“是买的”
  B.updateBacklink('B-0001', { status: 'cancelled' });
  assert.equal(B.listFree().totals.paid, 0);
});

test('免费平台：导入、提交入口、总表里有没有', () => {
  reset();
  B.importFree([{ domain: 'producthunt.com', as: 55, url: 'https://www.producthunt.com/products/x', title: 'X' }]);
  const r = B.importChannels([
    { name: 'Product Hunt', domain: 'producthunt.com', url: 'https://www.producthunt.com/', kind: '产品发布平台', cost: '免费', link: '多为 Nofollow（截图提到）', rank: '1', votes: '69票', use: '新品上线', note: '免费、权重高' },
    { name: 'PromoteProject', domain: 'promoteproject.com', url: 'https://promoteproject.com/', link: 'Dofollow（截图提到）', rank: '14', votes: '', note: '提交入口截图出现 https://www.promoteproject.com/submit-startup。' },
    { name: 'DEV', domain: 'dev.to', link: '未明确', rank: '9' },
  ], { at: '2026-08-31' });
  assert.deepEqual(r, { added: 3, updated: 0, total: 3 });
  const l = B.listChannels();
  assert.deepEqual(l.channels.map((c) => c.domain), ['producthunt.com', 'dev.to', 'promoteproject.com']);
  const [ph, dev, pp] = l.channels;
  assert.deepEqual([ph.link_type, ph.rank, ph.votes, ph.in_free.pages], ['nofollow', 1, 69, 1]);
  assert.deepEqual([dev.link_type, dev.in_free], [null, null]);
  assert.deepEqual([pp.link_type, pp.votes, pp.entry_urls], ['dofollow', null, ['https://www.promoteproject.com/submit-startup']]);
  assert.equal(B.importChannels([{ domain: 'dev.to', cost: '免费' }]).updated, 1);
  assert.equal(B.listChannels().channels.find((c) => c.domain === 'dev.to').cost, '免费');
});

test('命令行：jot backlink free / F-0001 / set F-0001 / free-import / channels', () => {
  reset();
  const env = { ...process.env, JOT_DATA: DATA, JOT_BACKLINKS: FILE, JOT_SITES: SITES };
  const jot = (...args) => execFileSync(process.execPath, ['bin/jot.mjs', ...args], { cwd: ROOT, env, encoding: 'utf8' });
  assert.match(jot('backlink', 'free'), /还没有免费外链/);
  const rows = path.join(tmp, 'free.json');
  fs.writeFileSync(rows, JSON.stringify([{ domain: 'uvm.edu', as: 60, url: 'https://blog.uvm.edu/x/', title: 'X' }, { domain: 'toolify.ai', as: 46 }]));
  assert.deepEqual(JSON.parse(jot('backlink', 'free-import', '--file', rows, '--source', 'semrush', '--label', 'Semrush', '--date', '2026-08-31')), { ok: true, added: 2, pages_added: 1, mapped: 0, skipped: 0, total: 2 });
  const list = jot('backlink', 'free');
  assert.match(list, /免费外链 2 个域名、1 个页面：AS 40\+ 2/);
  assert.match(list, /F-0002 toolify\.ai {2}AS 46 {2}目录（猜的） {2}没有网址/);
  assert.deepEqual(JSON.parse(jot('backlink', 'set', 'F-0001', '--site', 'demoimg.ai', '--kind', 'comment')), { ok: true, id: 'F-0001', domain: 'uvm.edu', kind: 'comment', spam: false, sites: ['demoimg.ai'] });
  assert.match(jot('backlink', 'F-0001'), /- https:\/\/blog\.uvm\.edu\/x\/ {2}「X」 {2}→ demoimg\.ai/);
  assert.equal(JSON.parse(jot('backlink', 'free', '--kind', 'directory', '--json')).items.length, 1);
  const ch = path.join(tmp, 'channels.json');
  fs.writeFileSync(ch, JSON.stringify([{ name: 'DEV', domain: 'dev.to', link: 'Dofollow', cost: '免费' }]));
  assert.equal(JSON.parse(jot('backlink', 'channels-import', '--file', ch)).added, 1);
  assert.match(jot('backlink', 'channels'), /DEV（dev\.to） {2}dofollow {2}免费 {2}· 总表里还没有/);
});
