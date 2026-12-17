// 页面体检：从 HTML 数字数、标题层级、没写 alt 的图、结构化数据，挑出要看的问题；只查站点档案里的站。
// 不联网：页面用假的 fetch 给。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-pagecheck-'));
Object.assign(process.env, { JOT_DATA: path.join(TMP, 'data'), JOT_SITES: path.join(TMP, 'sites.json'), JOT_GSC_DB: path.join(TMP, 'no-gsc.sqlite') });
fs.writeFileSync(process.env.JOT_SITES, JSON.stringify({ sites: [{ domain: 'shop.com', aliases: ['old-shop.com'] }, { domain: 'other.com' }] }));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const P = await import('../src/pagecheck.mjs');

const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const GOOD = `<!doctype html><html lang="en"><head>
<title>Image to 3D: turn a photo into a 3D model online</title>
<meta name="description" content="${'Turn any photo into a printable 3D model in seconds. '.repeat(2).trim()}">
<link rel="canonical" href="https://shop.com/">
<link rel="alternate" hreflang="zh" href="https://shop.com/zh">
<meta property="og:image" content="https://shop.com/og.png">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite"},{"@type":["Organization","Brand"]}]}</script>
<script type="application/ld+json">[{"@type":"FAQPage","mainEntity":[{"@type":"Question"}]}]</script>
</head><body>
<h1>Image to <b>3D</b></h1><h2>How it works</h2><h3>Step 1</h3><h3>Step 2</h3>
<p>${words(320)}</p>
<img src="/a.png" alt="A cat"><img src="/deco.png" alt=""><img src="/b.png" alt>
<script>self.__next_f.push(["${words(500)}"])</script><style>.x{}</style>
</body></html>`;

test('读一页：字数不算脚本样式，标题层级、图、结构化数据（含 @graph、数组）都数出来；没问题就不列', () => {
  const p = P.inspectPage(GOOD, 'https://shop.com/');
  assert.equal(p.title_len, 48);
  assert.equal(p.words, 320 + 10, '正文 320 个词加 H1–H3 里的 10 个，脚本里的 500 个不算');
  assert.deepEqual(p.h1, ['Image to 3D']);
  assert.equal(p.h2_count, 1);
  assert.equal(p.h3_count, 2);
  assert.equal(p.images, 3);
  assert.equal(p.no_alt, 0, 'alt="" 和单写 alt 都算写了（装饰图）');
  assert.equal(p.empty_alt, 2);
  assert.deepEqual(p.schema, ['WebSite', 'Organization', 'Brand', 'FAQPage'], '只列顶层的，FAQPage 里面的 Question 不列');
  assert.equal(p.hreflang, 1);
  assert.equal(p.lang, 'en');
  assert.deepEqual(p.issues, []);
});

test('挑问题：noindex（meta 或响应头）、canonical 指别处、没 H1 / 多个 H1、字少、没 alt、JSON-LD 写坏、没 lang、没分享图', () => {
  const html = `<html><head><title>Short</title><meta name="robots" content="noindex, follow"><link rel="canonical" href="https://shop.com/other">
    <script type="application/ld+json">{bad json</script></head><body><h1>A</h1><h1>B</h1><p>few words here</p><img src="/x.png"><img src='/y.png' alt='y'></body></html>`;
  const p = P.inspectPage(html, 'https://shop.com/page');
  const msgs = p.issues.map((i) => `${i.level}:${i.msg}`);
  assert.ok(msgs.includes('bad:写了 noindex，Google 不收这页'));
  assert.ok(msgs.some((m) => m.startsWith('warn:canonical 指到别的页（https://shop.com/other）')));
  assert.ok(msgs.includes('warn:标题 5 字（建议 30–65）'));
  assert.ok(msgs.includes('warn:没有描述（meta description）'));
  assert.ok(msgs.includes('warn:H1 有 2 个'));
  assert.ok(msgs.includes('warn:没有 H2'));
  assert.ok(msgs.some((m) => /^warn:正文只有 \d+ 字/.test(m)));
  assert.ok(msgs.includes('warn:1 张图没写 alt'));
  assert.deepEqual(p.no_alt_src, ['/x.png']);
  assert.ok(msgs.includes('bad:1 段结构化数据（JSON-LD）写坏了，解析不了'));
  assert.ok(msgs.includes('warn:<html> 没写 lang'));
  assert.ok(msgs.includes('warn:没有 og:image，分享出去没图'));
  // 响应头的 noindex 也算；canonical 只差结尾斜杠、www 不算指到别处
  const q = P.inspectPage(GOOD.replace('https://shop.com/"', 'https://www.shop.com"'), 'https://shop.com/', { robots: 'noindex' });
  assert.deepEqual(q.issues.map((i) => i.msg), ['写了 noindex，Google 不收这页']);
});

test('中日韩为主的页面：字按字数，标题、描述的门槛另算', () => {
  const html = `<html lang="zh"><head><title>图片转 3D 模型，在线免费生成</title></head><body><h1>图片转 3D</h1><p>${'把照片变成可以打印的模型。'.repeat(30)}</p></body></html>`;
  const p = P.inspectPage(html, 'https://shop.com/zh');
  assert.equal(p.cjk_page, true);
  assert.ok(p.words >= 360);
  assert.ok(!p.issues.some((i) => i.msg.startsWith('标题')), '15 个字的中文标题不算短');
  assert.deepEqual(P.wordCount('Hello world 你好'), { words: 4, cjk: 2 });
});

test('只查档案里的站：旧域名、www 都认；别的站、本机、带账号密码、奇怪端口都不查', async () => {
  assert.equal(P.siteOfUrl('https://www.old-shop.com/x')?.domain, 'shop.com');
  for (const u of ['https://example.com/', 'http://localhost:8766/', 'https://user:pw@shop.com/', 'https://shop.com:8443/', 'file:///etc/passwd', 'not a url']) assert.equal(P.siteOfUrl(u), null, u);
  let called = 0;
  const fetchImpl = async () => {
    called++;
    return new Response('x');
  };
  await assert.rejects(P.checkPage('https://example.com/', { fetchImpl }), /只查站点档案里的站/);
  await assert.rejects(P.siteCheck('shop.com', { url: 'https://other.com/', fetchImpl }), /只能查 shop\.com 的页面/);
  await assert.rejects(P.siteCheck('nope.com', { fetchImpl }), /站点档案里没有/);
  assert.equal(called, 0);
});

test('读的时候：跳到档案外不往下看；防爬拦了、不是网页、读不到都写清楚；同一页 30 分钟内不重读', async () => {
  const res = (body, { status = 200, url, type = 'text/html; charset=utf-8', headers = {} } = {}) => {
    const r = new Response(body, { status, headers: { 'content-type': type, ...headers } });
    Object.defineProperty(r, 'url', { value: url });
    return r;
  };
  let n = 0;
  const pages = {
    'https://shop.com/': () => res(GOOD, { url: 'https://shop.com/' }),
    'https://shop.com/out': () => res(GOOD, { url: 'https://evil.com/' }),
    'https://shop.com/blocked': () => res('denied', { status: 403, url: 'https://shop.com/blocked' }),
    'https://shop.com/img.png': () => res('png', { url: 'https://shop.com/img.png', type: 'image/png' }),
    'https://shop.com/moved': () => res(GOOD, { url: 'https://shop.com/' }),
    'https://shop.com/hdr': () => res(GOOD, { url: 'https://shop.com/hdr', headers: { 'x-robots-tag': 'noindex' } }),
  };
  const fetchImpl = async (u) => {
    n++;
    if (u === 'https://shop.com/down') throw new Error('connect ECONNREFUSED');
    return pages[u]();
  };
  const one = (u) => P.checkPage(u, { fetchImpl, fresh: true });
  assert.match((await one('https://shop.com/out')).issues[0].msg, /跳到了档案外的地址/);
  assert.equal((await one('https://shop.com/out')).title, undefined, '档案外的页面不分析');
  assert.match((await one('https://shop.com/blocked')).issues[0].msg, /HTTP 403.*防爬/);
  assert.match((await one('https://shop.com/img.png')).issues[0].msg, /不是网页（image\/png）/);
  assert.match((await one('https://shop.com/down')).issues[0].msg, /读不到：connect ECONNREFUSED/);
  assert.match((await one('https://shop.com/moved')).issues[0].msg, /跳转到了 https:\/\/shop\.com\//);
  assert.match((await one('https://shop.com/hdr')).issues[0].msg, /noindex/);

  n = 0;
  const a = await P.siteCheck('shop.com', { fetchImpl });
  assert.deepEqual(a.pages.map((p) => [p.url, p.why]), [['https://shop.com/', '首页']], '没有 GSC 归档就只查首页');
  await P.siteCheck('shop.com', { fetchImpl });
  assert.equal(n, 1, '30 分钟内不重读');
  await P.siteCheck('shop.com', { fetchImpl, fresh: true });
  assert.equal(n, 2);
});
