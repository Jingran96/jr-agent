/* 站点总表：#/site/<域名>。从总览点一个站进来，这个站散在各页的东西收成一页：
   这一周（全景）、订单、数据、访客（Plausible）、GA4、Google 搜索、Bing 搜索、作品。每块是那一页原样嵌进来的（iframe，地址带 ?embed=块名），
   样子、时间段、筛选、点开看详情都和单独打开时一样。
   进来先只露每块的第一屏（那一页最上面那张主卡），下面折着，点“展开全部”看全；往下翻到哪块才读哪块，进来不卡。
   展开了哪几块记在本机浏览器（jot.hubOpen），下次进来还是那样。没接的块不占地方，最后一行写明没接什么、为什么。

   嵌进去的那一页（app.js 的 EMBED 不是空的）：藏掉侧栏、站点切换、标题、隐藏人数开关（总表顶上统一管），不连实时、不读侧栏；
   量好自己多高、第一屏到哪，发给外面；点了去别的页的链接交给外面开；开了抽屉、大图、详情弹窗时外面把它铺满窗口，关了再放回去。
   两边只认同源的消息，外面只认自己嵌的那几个 iframe，里面只认外面那一层。 */
'use strict';

// main：那一页的第一屏到哪个元素为止（按顺序找第一个有的）；h：还没量到时先占多高；more：折起来的部分有什么
const HUB_PARTS = [
  { key: 'pano', title: '这一周', sub: '各处的数和前 7 天比、要留意的事', href: (h) => `#/pano/${encodeURIComponent(h.domain)}`, main: ['.pv-watch', '.pv-pulse'], h: 560, more: '访客流向、AI 渠道、Google 和 Bing 对比、客服和项目、页面体检' },
  { key: 'orders', title: '订单', sub: (h) => (h.project ? `项目 ${h.project} 的单` : ''), href: (h) => `#/orders/${encodeURIComponent(h.project || h.domain)}`, main: ['.od-board'], h: 680, more: '流水：一单一张卡片，点开看来源、落地页、付款前做了什么' },
  { key: 'data', title: '数据', sub: (h) => `业务库 ${h.site}`, href: (h) => `#/data/${encodeURIComponent(h.site)}`, main: ['.dm-main'], h: 720, more: '疑点、模型用量、积分和订单、注册来源、模型可用性、失败、每天明细' },
  { key: 'traffic', title: '访客', sub: 'Plausible', href: (h) => `#/traffic/${encodeURIComponent(h.domain)}`, main: ['.ts-main'], h: 600, more: '来源、热门页面、地区、设备' },
  { key: 'ga4', title: 'GA4', sub: '', href: (h) => `#/ga4/${encodeURIComponent(h.domain)}`, main: ['.ga-row1'], h: 640, more: '国家/地区、首次来源、页面、城市、事件、设备、新老用户' },
  { key: 'gsc', title: 'Google 搜索', sub: 'GSC', href: (h) => `#/gsc/${encodeURIComponent(h.domain)}`, main: ['.gs-main'], h: 620, more: '查询词、网页、国家/地区、设备、日期' },
  { key: 'bing', title: 'Bing 搜索', sub: '', href: (h) => `#/bing/${encodeURIComponent(h.domain)}`, main: ['.bg-perf'], h: 640, more: '关键词、网页' },
  { key: 'works', title: '作品', sub: '用户最近生成的', href: (h) => `#/works/${encodeURIComponent(h.site)}`, main: ['.wk-day .wk-w', '.wk-day'], h: 760, more: '更早的作品，按类型、模型、日期筛，点开看大图和提示词' },
];
const HUB_KEY = 'jot.hubOpen';
const HUB_LATE = 9000; // 这么久还没量到第一屏（读不到、没数），就按整页高度给
const HUB_EXT = '<svg class="hub-ext" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5h5v5M9.5 2.5 3 9"/></svg>';

function hubLoadOpen() {
  try {
    const v = JSON.parse(localStorage.getItem(HUB_KEY) || '[]');
    return new Set(Array.isArray(v) ? v.filter((k) => HUB_PARTS.some((p) => p.key === k)) : []);
  } catch {
    return new Set();
  }
}
const HUB = { domain: null, info: null, seq: 0, io: null, frames: new Map(), open: hubLoadOpen(), sites: null };
const hubPart = (key) => HUB_PARTS.find((p) => p.key === key);
const hubSec = (key) => document.querySelector(`.hub-sec[data-hub="${key}"]`);

function hubSaveOpen() {
  try {
    localStorage.setItem(HUB_KEY, JSON.stringify([...HUB.open]));
  } catch {}
}

// ---------- 外面：总表这一页 ----------

function hubShell(domain) {
  return `<div class="hub" data-domain="${esc(domain)}">
    <a class="ts-home" href="#/overview" title="回到总览：所有站一张表">${DM_MARK}<span><b>jr-agent</b><small>${chev(-1)}总览</small></span></a>
    <header class="ts-top hub-top">
      <div class="ts-who">
        <div class="ts-dd">
          <button class="ts-site" data-hub-sites aria-haspopup="true" aria-expanded="false" title="换一个站">${tvIcon(domain)}<b>${esc(domain)}</b>${TS_ICONS.down}</button>
          <div class="ts-menu ts-sites hub-sites" data-hub-menu hidden></div>
        </div>
        <h1 class="dm-h">总表</h1>
        <span class="dm-sub pv-sub hub-sub"></span>
      </div>
      <div class="ts-ctrl">${tvHideBtn()}<button class="ts-btn" data-hub-all hidden>全部展开</button></div>
      <nav class="hub-nav" aria-label="跳到"></nav>
    </header>
    <div class="hub-body"><div class="ts-wait">正在看这个站接了哪几样…</div></div>
  </div>`;
}

function hubStop() {
  HUB.io?.disconnect();
  HUB.io = null;
  HUB.frames.clear();
  document.documentElement.classList.remove('hub-lock');
}

async function renderHub(domain) {
  state.route = { name: 'site', arg: domain };
  setTab('overview');
  const seq = ++HUB.seq;
  hubStop();
  HUB.domain = domain;
  HUB.info = null;
  view.innerHTML = hubShell(domain);
  tvIconBind();
  scrollTo({ top: 0 });
  let info;
  try {
    info = await api(`/api/site/hub?domain=${encodeURIComponent(domain)}`);
  } catch (e) {
    if (seq === HUB.seq) $('.hub-body').innerHTML = `<div class="empty"><b>打不开这个站</b>${esc(e.message)}</div>`;
    return;
  }
  if (seq !== HUB.seq || state.route?.name !== 'site' || state.route.arg !== domain || !$('.hub')) return;
  HUB.info = info;
  hubPaint();
}

function hubPaint() {
  const h = HUB.info;
  const root = $('.hub');
  if (!h || !root) return;
  $('.hub-sub', root).innerHTML = [
    h.status === 'paused' && '<span class="pv-paused">暂停了</span>',
    h.tag_line?.length && `<span class="pv-tags">${h.tag_line.map((x) => `<i>${esc(x)}</i>`).join('')}</span>`,
    h.project && `项目 <a href="#/projects/${encodeURIComponent(h.project)}" title="这个项目的待办、记录、提交">${esc(h.project)}</a>`,
    h.site && `<a href="#/users/${encodeURIComponent(h.domain)}" title="谁注册了、剩多少积分、付没付钱，每次付款成没成功">注册用户和付款记录</a>`,
    `<a href="#/audit" title="这个站该有的样子，逐项核对">审查清单</a>`,
  ].filter(Boolean).join(' · ');
  const on = (p) => p.key === 'pano' || h.parts?.[p.key]?.on !== false;
  const parts = HUB_PARTS.filter(on);
  const off = HUB_PARTS.filter((p) => !on(p));
  $('.hub-nav', root).innerHTML = parts.map((p) => `<button type="button" data-hub-go="${p.key}">${esc(p.title)}</button>`).join('');
  $('.hub-body', root).innerHTML = parts.map((p) => hubSecHtml(p, h)).join('')
    + (off.length ? `<p class="pv-none hub-none"><b>没接的</b>${off.map((p) => `<span>${esc(p.title)}：${esc(h.parts[p.key].why || '没接')}</span>`).join('')}</p>` : '')
    + '<p class="pj-note hub-foot">每块是那一页原样嵌进来的：时间段、筛选、点开看详情都和单独打开时一样，各块各管各的，口径看各块底下的说明。往下翻到哪块才读哪块；展开了哪几块记在这台电脑上，下次进来还是那样。</p>';
  $('[data-hub-all]', root).hidden = false;
  hubAllLabel();
  HUB.io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && hubLoad(e.target.closest('.hub-sec').dataset.hub)), { rootMargin: '400px 0px' });
  root.querySelectorAll('.hub-box').forEach((b) => HUB.io.observe(b));
}

function hubSecHtml(p, h) {
  const open = HUB.open.has(p.key);
  const sub = typeof p.sub === 'function' ? p.sub(h) : p.sub;
  return `<section class="hub-sec${open ? ' open' : ''}" data-hub="${p.key}" aria-label="${esc(p.title)}">
    <div class="hub-sh">
      <h2>${esc(p.title)}${sub ? `<small>${esc(sub)}</small>` : ''}</h2>
      <span class="hub-acts"><button type="button" class="text-btn" data-hub-toggle>${open ? '收起' : '展开全部'}</button><a class="text-btn" href="${p.href(h)}" title="离开总表，单独打开这一页">单独打开${HUB_EXT}</a></span>
    </div>
    <div class="hub-box" style="height:${p.h}px"><div class="hub-wait">翻到这里才读…</div></div>
    <button type="button" class="hub-fold" data-hub-toggle hidden></button>
  </section>`;
}

function hubLoad(key) {
  const h = HUB.info;
  const sec = hubSec(key);
  const p = hubPart(key);
  if (!h || !sec || !p || HUB.frames.has(key)) return;
  const box = $('.hub-box', sec);
  $('.hub-wait', box).textContent = '正在读取…';
  const fr = document.createElement('iframe');
  fr.className = 'hub-if';
  fr.title = p.title;
  fr.setAttribute('scrolling', 'no');
  fr.style.height = `${p.h}px`;
  fr.src = `${location.pathname}?embed=${key}${p.href(h)}`;
  box.append(fr);
  // 框只裁不滚；里面有什么把它带着滚了（聚焦、露出某个元素），拨回去
  box.addEventListener('scroll', () => {
    box.scrollTop = 0;
  });
  const f = { key, sec, box, fr, full: 0, main: 0, t0: Date.now() };
  HUB.frames.set(key, f);
  HUB.io?.unobserve(box);
  f.late = setTimeout(() => hubFit(key), HUB_LATE);
}

/** 按量到的高度摆：收着露第一屏，展开露全部；iframe 本身总是整页高，里面不滚 */
function hubFit(key) {
  const f = HUB.frames.get(key);
  const p = hubPart(key);
  if (!f || !p || !f.sec.isConnected || f.fr.classList.contains('hub-full')) return;
  const open = HUB.open.has(key);
  const late = Date.now() - f.t0 >= HUB_LATE;
  if (!f.full) return;
  const main = f.main ? Math.min(f.main, f.full) : late ? Math.min(f.full, p.h) : p.h;
  const more = f.full - main > 48;
  const h = open ? f.full : more ? main : f.full;
  if (!f.main && !late && !open) {
    f.box.style.height = `${p.h}px`;
  } else f.box.style.height = `${h}px`;
  f.fr.style.height = `${Math.max(f.full, p.h)}px`;
  f.sec.classList.toggle('clip', !open && more);
  const fold = $('.hub-fold', f.sec);
  fold.hidden = !(more || (open && f.full - main > 48));
  fold.innerHTML = open ? `<span>收起</span>${chev(-1)}` : `<span>展开全部</span><small>下面还有：${esc(p.more)}</small>${chev(1)}`;
}

/** 里面要跳到某一节：在收着的那截下面就先展开，再把外面滚过去 */
function hubReveal(f, y) {
  if (y > f.box.offsetHeight - 40 && !HUB.open.has(f.key)) hubToggle(f.key, true);
  const at = f.fr.getBoundingClientRect().top + y;
  if (at > 128 && at < innerHeight * 0.7) return; // 已经在眼前
  scrollTo({ top: Math.max(0, at + scrollY - 128), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function hubToggle(key, open = !HUB.open.has(key)) {
  const sec = hubSec(key);
  if (!sec) return;
  if (open) HUB.open.add(key);
  else HUB.open.delete(key);
  hubSaveOpen();
  sec.classList.toggle('open', open);
  $('.hub-acts [data-hub-toggle]', sec).textContent = open ? '收起' : '展开全部';
  if (!HUB.frames.has(key)) hubLoad(key);
  hubFit(key);
  hubAllLabel();
  // 在下面点的“收起”：收完把这块的头挪回眼前，不然一下跳到很远的地方
  if (!open && sec.getBoundingClientRect().top < 0) sec.scrollIntoView({ block: 'start' });
}

function hubAllLabel() {
  const b = $('[data-hub-all]');
  if (!b) return;
  const keys = [...document.querySelectorAll('.hub-sec')].map((s) => s.dataset.hub);
  const all = keys.length && keys.every((k) => HUB.open.has(k));
  b.textContent = all ? '全部收起' : '全部展开';
  b.dataset.all = all ? '1' : '';
}

/** 开了抽屉、大图、详情弹窗：把那个 iframe 铺满窗口，关了再放回去（等收回的动画走完） */
function hubOverlay(f, on) {
  clearTimeout(f.ovT);
  if (on) {
    const y = Math.max(0, -f.box.getBoundingClientRect().top);
    f.fr.classList.add('hub-full');
    document.documentElement.classList.add('hub-lock');
    f.fr.contentWindow?.postMessage({ jrHub: 'scroll', y }, location.origin);
    return;
  }
  f.ovT = setTimeout(() => {
    f.fr.classList.remove('hub-full');
    document.documentElement.classList.remove('hub-lock');
    f.fr.contentWindow?.postMessage({ jrHub: 'scroll', y: 0 }, location.origin);
    hubFit(f.key);
  }, 340);
}

async function hubSitesMenu(menu) {
  menu.innerHTML = '<div class="ts-mnote">正在读取…</div>';
  try {
    HUB.sites ??= (await api('/api/overview/sites')).sites;
  } catch (e) {
    menu.innerHTML = `<div class="ts-mnote">读不到站点：${esc(e.message)}</div>`;
    return;
  }
  const list = [...HUB.sites].sort((a, b) => (a.status === 'paused') - (b.status === 'paused') || a.domain.localeCompare(b.domain));
  menu.innerHTML = list.map((s) => `<a href="#/site/${encodeURIComponent(s.domain)}"${s.domain === HUB.domain ? ' aria-current="page"' : ''}>${tvIcon(s.domain)}<span>${esc(s.domain)}</span>${s.status === 'paused' ? '<small>暂停</small>' : s.project ? `<small>${esc(s.project)}</small>` : ''}</a>`).join('');
  tvIconBind(menu);
}

document.addEventListener('click', (ev) => {
  const root = ev.target.closest?.('.hub');
  const menu = $('[data-hub-menu]');
  if (menu && !menu.hidden && !ev.target.closest('[data-hub-menu], [data-hub-sites]')) {
    menu.hidden = true;
    $('[data-hub-sites]')?.setAttribute('aria-expanded', 'false');
  }
  if (!root) return;
  const sites = ev.target.closest('[data-hub-sites]');
  if (sites) {
    const open = menu.hidden;
    menu.hidden = !open;
    sites.setAttribute('aria-expanded', String(open));
    if (open) hubSitesMenu(menu);
    return;
  }
  if (ev.target.closest('[data-hub-menu] a')) {
    menu.hidden = true;
    return;
  }
  const tg = ev.target.closest('[data-hub-toggle]');
  if (tg) return hubToggle(tg.closest('.hub-sec').dataset.hub);
  const all = ev.target.closest('[data-hub-all]');
  if (all) {
    const open = !all.dataset.all;
    document.querySelectorAll('.hub-sec').forEach((s) => hubToggle(s.dataset.hub, open));
    return;
  }
  const go = ev.target.closest('[data-hub-go]');
  if (go) {
    const sec = hubSec(go.dataset.hubGo);
    if (!sec) return;
    hubLoad(sec.dataset.hub);
    sec.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
});

document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  const menu = $('[data-hub-menu]');
  if (menu && !menu.hidden) {
    menu.hidden = true;
    $('[data-hub-sites]')?.focus();
  }
});

// 嵌着的那几页发来的：量好的高度、要去别的页、提示、开关弹窗
addEventListener('message', (ev) => {
  const d = ev.data;
  if (EMBED || ev.origin !== location.origin || !d || typeof d !== 'object' || !d.jrEmbed) return;
  const f = [...HUB.frames.values()].find((x) => x.fr.contentWindow === ev.source);
  if (!f) return;
  if (d.type === 'size') {
    const n = (v) => (Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 200000) : 0);
    f.full = n(d.full);
    f.main = n(d.main);
    if (f.full) $('.hub-wait', f.box)?.remove();
    hubFit(f.key);
  } else if (d.type === 'go' && typeof d.hash === 'string' && d.hash.startsWith('#/')) location.hash = d.hash;
  else if (d.type === 'toast' && typeof d.text === 'string') toast(d.text.slice(0, 300));
  else if (d.type === 'reveal' && Number.isFinite(d.y)) hubReveal(f, d.y);
  else if (d.type === 'overlay') hubOverlay(f, Boolean(d.on));
});

// ---------- 里面：嵌在总表里的那一页 ----------

const HUB_E = { base: null, hash: '' };
const hubPost = (m) => parent.postMessage({ jrEmbed: EMBED, ...m }, location.origin);
const hubLeaving = (r) => Boolean(HUB_E.base) && (r.name !== HUB_E.base.name || (r.arg || '') !== (HUB_E.base.arg || ''));

/** navigate() 先问这里：换到别的页（名字或站点不同）就交给外面开，这里退回原来的地址，不画 */
function hubEmbedLeave(r) {
  if (!HUB_E.base) HUB_E.base = { name: r.name, arg: r.arg };
  if (!hubLeaving(r)) {
    HUB_E.hash = location.hash;
    return false;
  }
  hubPost({ type: 'go', hash: location.hash });
  history.replaceState(null, '', HUB_E.hash);
  return true;
}

function hubEmbedMeasure() {
  const y = scrollY;
  const full = Math.ceil(view.getBoundingClientRect().bottom + y);
  let main = 0;
  for (const sel of hubPart(EMBED)?.main || []) {
    const el = document.querySelector(sel);
    if (!el || el.offsetHeight < 40) continue;
    if (!el.querySelector('.ts-wait, .gs-wait')) main = Math.ceil(el.getBoundingClientRect().bottom + y + 14);
    break;
  }
  return { full, main };
}

function hubEmbedInit() {
  // 这一页在外面是整页高、自己不滚。scrollIntoView 和 focus 会顺着把外面的框和整页一起带着滚，拦下来：
  // 跳到某一节的（block: 'start'，比如点柱子跳到那天的流水）交给外面滚；只是让东西露在眼前的，不用管
  Element.prototype.scrollIntoView = function (o) {
    if (o?.block !== 'start') return;
    hubPost({ type: 'reveal', y: this.getBoundingClientRect().top + scrollY });
  };
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (o) {
    return focus.call(this, { ...(o && typeof o === 'object' ? o : {}), preventScroll: true });
  };
  // 量高度：内容变了就量一次（不用 requestAnimationFrame：不在眼前的 iframe 可能不给）
  let last = '';
  let t = 0;
  const report = () => {
    t = 0;
    const m = hubEmbedMeasure();
    const k = `${m.full}/${m.main}`;
    if (k === last) return;
    last = k;
    hubPost({ type: 'size', ...m });
  };
  const soon = () => {
    t ||= setTimeout(report, 60);
  };
  new ResizeObserver(soon).observe(view);
  new MutationObserver(soon).observe(view, { childList: true, subtree: true });
  // 抽屉、大图、详情弹窗开着没有
  let ov = false;
  const ovCheck = () => {
    const on = Boolean(document.querySelector('#drawer.on, .ts-modal, .wk-lb'));
    if (on === ov) return;
    ov = on;
    hubPost({ type: 'overlay', on });
  };
  new MutationObserver(ovCheck).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  // 去别的页的链接交给外面开（点之前就拦下，不留一条历史）
  document.addEventListener('click', (ev) => {
    const a = ev.target.closest?.('a[href^="#/"]');
    if (!a || a.target === '_blank') return;
    const hash = a.getAttribute('href');
    const raw = hash.replace(/^#\/?/, '').split('?')[0];
    const seg = raw.split('/').filter(Boolean).map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
    if (!hubLeaving({ name: seg[0] || 'home', arg: seg[1] })) return;
    ev.preventDefault();
    ev.stopPropagation();
    hubPost({ type: 'go', hash });
  }, true);
  addEventListener('message', (ev) => {
    if (ev.source !== parent || ev.origin !== location.origin || ev.data?.jrHub !== 'scroll') return;
    scrollTo(0, Number(ev.data.y) || 0);
  });
  // 外面拨了隐藏人数、换了深浅色，这里跟着变
  addEventListener('storage', (ev) => {
    if (ev.key === 'jot.tvHide') {
      const on = ev.newValue === '1';
      document.documentElement.classList.toggle('tv-hide', on);
      document.querySelectorAll('[data-tv-title]').forEach((el) => (on ? el.removeAttribute('title') : el.setAttribute('title', el.dataset.tvTitle)));
    } else if (ev.key === THEME_KEY) applyTheme(ev.newValue);
  });
}
