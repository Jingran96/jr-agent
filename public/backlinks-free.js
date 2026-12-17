/* 免费外链（外链页的另一块，地址 #/links/free、#/links/channels）：
   总表：不是买来的外链，一个域名一行：Semrush AS、看网址猜的类型、链到我们的哪些页面、给哪个站（还没对上的写“没对上”）。
     像垃圾的（卖 PBN、卖外链的站）标红；其实是买的（付费外链里有同一个站）标出来，点一下跳过去。
   免费平台：能自己去免费发外链的平台（Product Hunt、dev.to……），链接属性、成本、适合做什么、要注意的、提交入口。
   图标不去读这些站（好些是垃圾站），只显示首字母。
   总表上面是看板（board.js）：五格（点一格看那一档）→ AS 分布（点一根看那一档）+ 右边各类型（点一个只看它）。
   看板不跟着筛选变：筛了档或类型时另读一份全部的（BL.freeAll）给看板用。
   依赖 backlinks.js（BL、blHead、blTabs、BL_SEARCH、blExt、blDay、blFilter、blHref）和 app.js。 */
'use strict';

const FL_VIEWS = [['all', '全部'], ['high', 'AS 40+'], ['mid', '20–39'], ['low', '20 以下'], ['none', '没分数'], ['spam', '像垃圾'], ['paid', '是买的']];
const FL_KINDS = { article: '文章页', comment: '评论', forum: '论坛', profile: '个人页', directory: '目录', platform: '博客平台' };
const FL_KIND_TIPS = {
  article: '别人站上的一篇文章或一页里有我们的链接',
  comment: '博客文章下面的评论里带的链接',
  forum: '论坛帖子、社区问答里带的链接',
  profile: '个人主页、作者页上的链接',
  directory: 'AI 工具导航、产品发布、站点资料这类目录站',
  platform: 'Substack、Steemit、Medium 这类博客平台上发的帖子',
};

async function flRender(q) {
  BL.fview = FL_VIEWS.some(([k]) => k === q.get('v')) ? q.get('v') : 'all';
  BL.fkind = FL_KINDS[q.get('k')] ? q.get('k') : '';
  await flLoad();
}

async function flLoad({ quiet = false } = {}) {
  const seq = ++BL.seq;
  try {
    const qs = new URLSearchParams({ view: BL.fview });
    if (BL.fkind) qs.set('kind', BL.fkind);
    const filtered = BL.fview !== 'all' || Boolean(BL.fkind);
    const [free, all, channels] = await Promise.all([
      api(`/api/backlinks/free?${qs}`),
      BL.tab === 'free' && filtered ? api('/api/backlinks/free') : null,
      BL.tab === 'channels' ? api('/api/backlinks/channels') : null,
    ]);
    if (seq !== BL.seq) return;
    BL.free = free;
    BL.freeAll = all || free;
    if (channels) BL.channels = channels;
  } catch (e) {
    if (seq === BL.seq && state.route?.name === 'links' && !quiet) view.innerHTML = `${blHead('')}<div class="empty"><b>读不到外链库</b>${esc(e.message)}</div>`;
    return;
  }
  if (state.route?.name !== 'links' || !blIsFree()) return;
  if (BL.tab === 'channels') flPaintChannels();
  else flPaint();
}

// ---------- 总表 ----------
function flLede(d) {
  const t = d.totals;
  const v = d.views;
  if (!t.domains) return '不是买来的外链记在这里：Semrush 导出的外链、自己发的帖子和评论，一个域名一行。让 agent 用 jot backlink free-import 导。';
  return [
    `<b>${kbN(t.domains)}</b> 个域名、${kbN(t.pages)} 个页面`,
    `AS 40+ <b>${kbN(v.high)}</b> 个`,
    t.spam && `<b class="over">${kbN(t.spam)}</b> 个像垃圾`,
    `对上项目 <b>${kbN(t.mapped)}</b> 个`,
  ].filter(Boolean).join(' · ');
}

// ---------- 看板 ----------
// AS 一档 10 分；颜色是同一个蓝由深到浅（分越高越深），没分数灰，像垃圾的叠在上面用红
const FL_TIERS = [['high', 'AS 40+', 'var(--cc1)'], ['mid', '20–39', 'color-mix(in srgb, var(--cc1) 58%, transparent)'], ['low', '20 以下', 'color-mix(in srgb, var(--cc1) 30%, transparent)'], ['none', '没分数', KB_GRAY]];
const flTier = (as) => (as === null || as === undefined ? 'none' : as >= 40 ? 'high' : as >= 20 ? 'mid' : 'low');
const flTierC = (k) => FL_TIERS.find(([t]) => t === k)[2];
const FL_SRC = { semrush: 'Semrush', list: '名单' };

function flTiles(d, items) {
  const t = d.totals;
  const v = d.views;
  const tile = (k, x) => ({ ...x, act: `data-fl-v="${k}"`, on: BL.fview === k });
  const mine = items.filter((x) => x.spam && !x.spam_guessed).length;
  return kbTiles([
    tile('all', { label: '域名', value: kbN(t.domains), unit: '个', sub: d.sources.map((s) => `${esc(FL_SRC[s.source] || s.label)} <b>${kbN(s.n)}</b>`).join(' · ') }),
    { label: '页面', value: kbN(t.pages), unit: '个', sub: t.domains ? `每个域名 <b>${(t.pages / t.domains).toFixed(1)}</b> 个` : '' },
    tile('high', {
      label: 'AS 40+', value: kbN(v.high), unit: '个', sub: `20–39 <b>${kbN(v.mid)}</b> · 20 以下 <b>${kbN(v.low)}</b>`,
      mix: FL_TIERS.map(([k, name, c]) => ({ name, c, v: v[k] || 0 })),
      tip: `Semrush 的 Authority Score：40 以上 ${v.high} 个，20–39 ${v.mid} 个，20 以下 ${v.low} 个，没分数 ${v.none} 个`,
    }),
    tile('spam', {
      label: '像垃圾', value: kbN(v.spam), unit: '个', tone: v.spam ? 'over' : 'dim',
      sub: v.spam ? `看网址猜的 <b>${kbN(v.spam - mine)}</b> · 自己标的 <b>${kbN(mine)}</b>` : '没有',
      tip: '卖 PBN、卖外链、批量注册的 SEO 站这类，点一下看',
    }),
    {
      label: '还没对上项目', value: kbN(t.domains - t.mapped), unit: '个', tone: t.domains - t.mapped ? '' : 'dim', meter: kbPct(t.mapped, t.domains),
      sub: [`对上 <b>${kbN(t.mapped)}</b> 个`, t.paid && `是买的 ${kbN(t.paid)} 个`].filter(Boolean).join(' · '),
      tip: '链到我们哪个站、算哪个项目的还没对上；进度条是对上的比例',
    },
  ]);
}

/** AS 分布：一档 10 分一根，70 以上并成一根，没分数单独一根；点一根看那一档 */
function flAsChart(items) {
  const edges = [0, 10, 20, 30, 40, 50, 60, 70];
  const cols = edges.map((lo, i) => {
    const hi = i === edges.length - 1 ? Infinity : edges[i + 1];
    const xs = items.filter((x) => x.as !== null && x.as !== undefined && x.as >= lo && x.as < hi);
    return { label: hi === Infinity ? `${lo}+` : `${lo}–${hi - 1}`, xs, tier: flTier(lo) };
  });
  cols.push({ label: '没分数', xs: items.filter((x) => x.as === null || x.as === undefined), tier: 'none' });
  const bars = cols.map((c) => {
    const spam = c.xs.filter((x) => x.spam).length;
    return {
      label: c.label, href: blHref({ tab: 'free', fview: c.tier, fkind: '' }),
      segs: [{ v: c.xs.length - spam, c: flTierC(c.tier), name: '正常' }, { v: spam, c: 'var(--over)', name: '像垃圾' }],
      tip: `AS ${c.label}：${c.xs.length} 个域名${spam ? `，${spam} 个像垃圾` : ''}\n点一下看“${FL_VIEWS.find(([k]) => k === c.tier)[1]}”那一档`,
    };
  });
  const scored = items.map((x) => x.as).filter((a) => a !== null && a !== undefined).sort((a, b) => a - b);
  const mid = scored.length ? scored[Math.floor(scored.length / 2)] : null;
  return kbPanel({
    title: 'AS 分布',
    sub: `Semrush 的 Authority Score，一档 10 分${mid !== null ? ` · 有分数的 ${kbN(scored.length)} 个，中位数 <b>${mid}</b>` : ''}`,
    body: `${kbLegend([...FL_TIERS.map(([, name, c]) => ({ name, c })), { name: '像垃圾', c: 'var(--over)' }])}${kbBars({ cols: bars, height: 190 })}`,
    cls: 'kb-chart',
  });
}

/** 右边：各类型几个域名；点一个只看它，再点一下看全部 */
function flKindRank(d, items) {
  const spam = new Map();
  items.forEach((x) => x.spam && spam.set(x.kind, (spam.get(x.kind) || 0) + 1));
  const rank = Object.entries(FL_KINDS).filter(([k]) => d.kinds[k]).sort((a, b) => d.kinds[b[0]] - d.kinds[a[0]]).map(([k, name]) => ({
    name, n: d.kinds[k], on: BL.fkind === k, act: `data-fl-k="${k}"`,
    sub: spam.get(k) ? `<span class="over">${spam.get(k)} 个像垃圾</span>` : '',
  }));
  return kbPanel({ title: '各类型', sub: BL.fkind ? '再点一下看全部类型' : '看网址和标题猜的，点一个只看它', body: kbRank(rank, { more: 6 }) });
}

function flBoard(d) {
  if (!d.totals.domains) return '';
  const all = BL.freeAll || d;
  return `<section class="kb bl-board" aria-label="看板">${flTiles(all, all.items)}
    <div class="kb-row">${flAsChart(all.items)}${flKindRank(all, all.items)}</div></section>`;
}

function flPaint() {
  const d = BL.free;
  const views = FL_VIEWS.map(([k, label]) => `<button data-fl-v="${k}"${BL.fview === k ? ' class="on" aria-pressed="true"' : ''}>${label}${d.views[k] && k !== 'all' ? `<span class="n">${d.views[k]}</span>` : ''}</button>`).join('');
  const kinds = Object.entries(FL_KINDS).filter(([k]) => d.kinds[k] || BL.fkind === k).map(([k, label]) => `<option value="${k}"${BL.fkind === k ? ' selected' : ''}>${label}（${d.kinds[k] || 0}）</option>`).join('');
  const kindSel = `<select data-fl-kind-filter aria-label="哪种外链"><option value="">全部类型</option>${kinds}</select>`;
  const rows = d.items.map(flRow).join('');
  const empty = !d.items.length ? `<div class="kb-list bl-panel"><div class="empty bl-empty"><b>${d.totals.domains ? '这一档没有' : '还没有免费外链'}</b></div></div>` : '';
  const title = [BL.fview !== 'all' && FL_VIEWS.find(([k]) => k === BL.fview)?.[1], BL.fkind && FL_KINDS[BL.fkind]].filter(Boolean).join(' · ') || '明细';
  view.innerHTML = `<div class="bl-page fl-page">
    ${blHead(flLede(d))}
    <div class="dv-bar bl-bar">
      <div class="tv-left">${blTabs()}</div>
    </div>
    ${flBoard(d)}
    <div class="kb-sec bl-sec"><h2>${esc(title)}<small>${kbN(d.items.length)}</small></h2><span class="grow"></span>
      ${BL_SEARCH('搜域名、页面标题、网址')}${kindSel}<div class="seg" role="group" aria-label="看哪一档">${views}</div></div>
    ${rows ? `<div class="kb-list bl-panel"><div class="dm-scroll"><table class="dm-t bl-t fl-t">
      <thead><tr><th>域名</th><th class="n" title="Semrush 的 Authority Score，0–100">AS</th><th title="看网址和标题猜的，点一下改">类型</th><th>链到我们的页面</th><th>给哪个站</th></tr></thead>
      <tbody>${rows}</tbody></table></div></div>` : empty}
    <div class="none" data-bl-none hidden>没有对得上的</div>
    ${kbFoot(`<p>${d.sources.length ? `数据来自${d.sources.map((s) => `${esc(s.label)} ${s.n} 个${s.at ? `（${esc(s.at)}）` : ''}`).join('、')}。` : ''}AS 是 Semrush 的 Authority Score（0–100），从导进来的表上抄的，名单导进来的没有分数。</p><p>类型和“像垃圾”是看网址、标题猜的：类型不对点一下改；鼠标移到那一行，点“是垃圾 / 不是垃圾”改标记。nofollow 只有一部分页面知道。这一页不去读这些站，图标只显示首字母。上面的看板总是算全部，不跟着下面的筛选变。</p>`)}
  </div>`;
  flBind();
}

const flPath = (u) => String(u).replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
// 按字符截（cutText 按 UTF-16 截，会把 🏆 这种字切成半个）
const flCut = (v, n) => {
  const a = [...String(v ?? '')];
  return a.length > n ? `${a.slice(0, n).join('').trimEnd()}…` : a.join('');
};

/** 一个页面：标题（没有标题、或和上一页标题一样时写网址）链到那一页，悬停看全 */
function flPage(p, prevTitle = '') {
  const text = esc(flCut(p.title && p.title !== prevTitle ? p.title : flPath(p.url), 64));
  const tip = [p.title, p.url, p.follow && `链接：${p.follow}`, p.seen && `Semrush 第一次看到：${p.seen}`, p.site && `给 ${p.site}`].filter(Boolean).join('\n');
  return blExt(p.url, text, 'fl-pg', tip);
}

function flRow(x) {
  const hay = [x.id, x.domain, x.note, ...x.sites, ...x.pages.flatMap((p) => [p.url, p.title])].join(' ').toLowerCase();
  const icon = `<span class="tv-ic" aria-hidden="true"><b>${esc(([...x.domain][0] || '?').toUpperCase())}</b></span>`;
  const name = blExt(`https://${x.domain}/`, `${icon}<span>${esc(x.domain)}</span>`, 'bl-media', `打开 ${x.domain}`);
  const tags = [
    x.spam && `<span class="fl-tag bad" title="${x.spam_guessed ? '看标题和域名猜的：卖 PBN、卖外链、批量注册的 SEO 站' : '自己标的'}">像垃圾</span>`,
    x.paid_ids.length && `<button class="fl-tag" data-fl-paid="${esc(x.domain)}" title="付费外链里发在这个站的：${esc(x.paid_ids.join('、'))}，点一下过去看">是买的 · ${x.paid_ids.length} 条</button>`,
  ].filter(Boolean).join('');
  const spamBtn = x.spam
    ? `<button class="bl-mini" data-fl-spam="no" title="${x.spam_guessed ? '猜错了，不是垃圾' : '改成不是垃圾'}">不是垃圾</button>`
    : '<button class="bl-mini" data-fl-spam="yes" title="标成垃圾链接">是垃圾</button>';
  const undoSpam = !x.spam_guessed ? '<button class="bl-mini" data-fl-spam="" title="不用自己标的，回到猜的">按猜的</button>' : '';
  const src = x.source === 'list' ? '名单' : x.source === 'semrush' ? 'Semrush' : x.source_label || '';
  const first = x.pages[0];
  const more = x.pages.length > 1 ? `<details class="fl-more"><summary>还有 ${x.pages.length - 1} 个页面</summary><ul>${x.pages.slice(1).map((p, i) => `<li>${flPage(p, x.pages[i].title)}</li>`).join('')}</ul></details>` : '';
  const pages = first ? `${flPage(first)}<div class="bl-s">${esc(flCut(flPath(first.url), 56))}</div>${more}` : '<span class="bl-dim">表上没有网址</span>';
  const kindTip = `${FL_KIND_TIPS[x.kind]}${x.kind_guessed ? '。看网址猜的，点一下改' : '。自己标的，点一下改'}`;
  // 链接属性只有一部分页面知道（Semrush 表上带了标记的）；几个页面不一样就写“部分 nofollow”
  const nofollow = x.follow.includes('nofollow') ? (x.follow.length > 1 ? '部分 nofollow' : 'nofollow') : x.follow.includes('dofollow') ? 'dofollow' : '';
  return `<tr class="bl-r fl-r${x.spam ? ' fl-spam' : ''}" data-fl-id="${esc(x.id)}" data-q="${esc(hay)}">
    <td>${name}<div class="bl-s bl-btns"><span${x.note ? ` title="${esc(x.note)}"` : ''}>${esc([x.id, src].filter(Boolean).join(' · '))}</span>${tags}<span class="bl-rowacts">${spamBtn}${undoSpam}<button class="bl-mini" data-fl-del title="删掉这个域名（能撤销）">删</button></span></div></td>
    <td class="n">${x.as === null || x.as === undefined ? '<span class="bl-dim">—</span>' : x.as >= 40 ? `<b>${x.as}</b>` : x.as}</td>
    <td><button class="fl-kind${x.kind_guessed ? ' guessed' : ''}" data-fl-kind title="${esc(kindTip)}">${FL_KINDS[x.kind]}</button>${nofollow ? `<div class="bl-s">${nofollow}</div>` : ''}</td>
    <td class="fl-pages">${pages}</td>
    <td>${x.sites.length ? esc(x.sites.join('、')) : '<span class="bl-dim">没对上</span>'}</td>
  </tr>`;
}

// ---------- 免费平台 ----------
/** 免费平台上面三格：几个平台、链接属性、总表里发过几个（都从表上直接数） */
function flChannelTiles(d) {
  const list = d.channels;
  const have = list.filter((c) => c.in_free);
  const n = (t) => list.filter((c) => c.link_type === t).length;
  const unk = list.filter((c) => !c.link_type).length;
  return kbTiles([
    { label: '免费平台', value: kbN(list.length), unit: '个', sub: d.updated_at ? `${esc(blDay(d.updated_at))} 整理的 · 按榜单排` : '按榜单排' },
    { label: 'dofollow', value: kbN(n('dofollow')), unit: '个', sub: [`nofollow <b>${n('nofollow')}</b>`, unk && `没写 ${unk}`].filter(Boolean).join(' · '), mix: [{ v: n('dofollow'), c: 'var(--cc1)', name: 'dofollow' }, { v: n('nofollow'), c: 'color-mix(in srgb, var(--cc1) 35%, transparent)', name: 'nofollow' }, { v: unk, c: KB_GRAY, name: '没写' }] },
    { label: '发过的', value: kbN(have.length), unit: `/ ${list.length}`, meter: kbPct(have.length, list.length), sub: have.length ? esc(have.map((c) => c.name || c.domain).join('、')) : '总表里一个都还没有', tip: '免费外链总表里已经有这个平台的页面' },
  ]);
}

function flPaintChannels() {
  const d = BL.channels;
  const have = d.channels.filter((c) => c.in_free);
  const lede = !d.channels.length
    ? '能自己去免费发外链的平台记在这里：类型、链接属性、成本、适合做什么、要注意的。让 agent 用 jot backlink channels-import 导。'
    : `<b>${d.channels.length}</b> 个平台 · 发过 <b>${have.length}</b> 个 · 还没发 ${d.channels.length - have.length} 个`;
  const rows = d.channels.map(flChannelRow).join('');
  view.innerHTML = `<div class="bl-page fl-page">
    ${blHead(lede)}
    <div class="dv-bar bl-bar">
      <div class="tv-left">${blTabs()}</div>
    </div>
    ${d.channels.length ? `<section class="kb bl-board" aria-label="看板">${flChannelTiles(d)}</section>` : ''}
    <div class="kb-sec bl-sec"><h2>免费平台<small>${d.channels.length}</small></h2><span class="grow"></span>${BL_SEARCH('搜平台、类型、用途')}</div>
    ${rows ? `<div class="kb-list bl-panel"><div class="dm-scroll"><table class="dm-t bl-t fl-ct">
      <thead><tr><th>平台</th><th>类型</th><th>链接</th><th>成本</th><th>适合做什么</th><th>要注意的</th><th>总表里</th></tr></thead>
      <tbody>${rows}</tbody></table></div></div>` : '<div class="kb-list bl-panel"><div class="empty bl-empty"><b>还没有免费平台</b></div></div>'}
    <div class="none" data-bl-none hidden>没有对得上的</div>
    ${kbFoot('<p>榜单排名、票数、链接属性和评价是从截图上抄的，不是我们自己量的。“总表里”是免费外链总表里有没有这个平台的页面。</p>')}
  </div>`;
  flBind();
}

function flChannelRow(c) {
  const hay = [c.name, c.domain, c.kind, c.cost, c.use, c.note].join(' ').toLowerCase();
  const sub = [c.domain, c.rank && `榜单第 ${c.rank}`, c.votes && `${c.votes} 票`].filter(Boolean).map(esc).join(' · ');
  const link = c.link_type ? esc(c.link_type) : '<span class="bl-dim">没写</span>';
  const entries = (c.entry_urls || []).map((u) => blExt(u, '提交入口', 'bl-mini', u)).join('');
  const inFree = c.in_free
    ? `<button class="bl-mini" data-fl-goto="${esc(c.domain)}" title="${esc(c.in_free.ids.join('、'))}">有 ${c.in_free.pages} 个页面</button>`
    : '<span class="bl-dim">还没有</span>';
  return `<tr class="bl-r" data-q="${esc(hay)}">
    <td>${blExt(c.url || `https://${c.domain}/`, `<span class="tv-ic" aria-hidden="true"><b>${esc((c.name || c.domain)[0].toUpperCase())}</b></span><span>${esc(c.name || c.domain)}</span>`, 'bl-media', `打开 ${c.domain}`)}<div class="bl-s">${sub}</div></td>
    <td class="fl-wrap">${esc(c.kind || '—')}</td>
    <td${c.link ? ` title="${esc(c.link)}"` : ''}>${link}</td>
    <td class="fl-wrap">${esc(c.cost || '—')}</td>
    <td class="fl-wrap">${esc(c.use || '—')}</td>
    <td class="fl-wrap fl-note">${esc(c.note || '—')}</td>
    <td><div class="bl-btns">${inFree}${entries}</div></td>
  </tr>`;
}

// ---------- 交互 ----------
async function flAct(id, body, done) {
  try {
    await api(`/api/backlinks/free/${id}`, { method: 'POST', body });
    if (done) toast(done);
    await flLoad({ quiet: true });
  } catch (e) {
    toast(e.message);
  }
}

/** 点类型：换成一个下拉框，选了就存；“按猜的”回到猜的 */
function flEditKind(btn, id) {
  const x = BL.free.items.find((i) => i.id === id);
  if (!x) return;
  const sel = document.createElement('select');
  sel.className = 'fl-kindsel';
  sel.setAttribute('aria-label', `${x.domain} 是哪种外链`);
  sel.innerHTML = `${Object.entries(FL_KINDS).map(([k, label]) => `<option value="${k}"${k === x.kind ? ' selected' : ''}>${label}</option>`).join('')}${x.kind_guessed ? '' : '<option value="">按猜的</option>'}`;
  btn.replaceWith(sel);
  sel.focus();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    // change 只在换了选项时才来，所以 save 时一定是改了
    if (save) flAct(id, { kind: sel.value }, sel.value ? `${x.domain} 记成${FL_KINDS[sel.value]}` : `${x.domain} 回到猜的类型`);
    else flPaint();
  };
  sel.addEventListener('change', () => finish(true));
  sel.addEventListener('blur', () => finish(false));
  sel.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      finish(false);
    }
  });
}

function flBind() {
  tvIconBind(view);
  const input = $('[data-bl-q]');
  input?.addEventListener('input', () => {
    BL.q = input.value;
    blFilter();
  });
  input?.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !input.value) return;
    ev.preventDefault();
    input.value = '';
    BL.q = '';
    blFilter();
  });
  if (BL.q) blFilter();
  view.querySelectorAll('[data-bl-tab]').forEach((b) => b.addEventListener('click', () => (location.hash = blHref({ tab: b.dataset.blTab }))));
  view.querySelectorAll('[data-fl-v]').forEach((b) => b.addEventListener('click', () => (location.hash = blHref({ fview: b.dataset.flV }))));
  $('[data-fl-kind-filter]')?.addEventListener('change', (ev) => (location.hash = blHref({ fkind: ev.target.value })));
  // 右边“各类型”：点一个只看它，再点一下看全部
  view.querySelectorAll('[data-fl-k]').forEach((b) => b.addEventListener('click', () => (location.hash = blHref({ fkind: BL.fkind === b.dataset.flK ? '' : b.dataset.flK }))));
  // 是买的：跳到付费外链，搜这个站
  view.querySelectorAll('[data-fl-paid]').forEach((b) => b.addEventListener('click', () => {
    BL.pendingQ = b.dataset.flPaid;
    location.hash = blHref({ tab: 'items', view: 'all', site: '' });
  }));
  // 免费平台“有几个页面”：跳到总表，搜这个平台
  view.querySelectorAll('[data-fl-goto]').forEach((b) => b.addEventListener('click', () => {
    BL.q = b.dataset.flGoto;
    location.hash = blHref({ tab: 'free', fview: 'all', fkind: '' });
  }));
  view.querySelectorAll('tr[data-fl-id]').forEach((tr) => {
    const id = tr.dataset.flId;
    const on = (sel, fn) => tr.querySelectorAll(sel).forEach((el) => el.addEventListener('click', (ev) => {
      ev.preventDefault();
      fn(el);
    }));
    on('[data-fl-kind]', (el) => flEditKind(el, id));
    on('[data-fl-spam]', (el) => {
      const v = el.dataset.flSpam;
      flAct(id, { spam: v }, v === 'yes' ? `${id} 标成垃圾了` : v === 'no' ? `${id} 标成不是垃圾` : `${id} 回到猜的`);
    });
    on('[data-fl-del]', async () => {
      try {
        await api(`/api/backlinks/free/${id}/delete`, { method: 'POST' });
        await flLoad({ quiet: true });
        toast(`删了 ${id}`, { label: '撤销', fn: () => api(`/api/backlinks/free/${id}/restore`, { method: 'POST' }).then(() => flLoad({ quiet: true }), (e) => toast(e.message)) });
      } catch (e) {
        toast(e.message);
      }
    });
  });
}
