/* 作品页：各站用户最近成功生成的图片、视频、音乐、3D 模型。
   总览照数据页：每个站一张卡，最近任务按时间混排，连续失败合一格，最多 8 格；
   点进去是这个站的作品墙：卡片照 demobanana-2 后台 AI Tasks 的样子（图、作者、提示词、四格信息、时间和任务 id、参数 / 结果），
   右上角能换成照后台表格的列表（wkRow，一天一张表），按类型、模型筛，按天分组，往下翻自动接着读，点图看大图、全部输出和提示词。3D 模型点开能转着看，
   没有预览图的在本机画一张当封面（见 works3d.js）。
   图、视频、模型和头像都经本机转一道（/api/works/media，见 src/works.mjs），页面不直接连外部地址。
   提示词、作者名字和邮箱、参数原文都是外来的，一律 esc() 后显示。
   依赖 app.js（$、esc、api、toast、view、state、setTab、chev、tvIcon、tvIconBind、tvFilter、tvN、dvDays、dvSeg、dvBind、dvAge）、
   gsc-site.js（gsInt）、traffic-site.js（TS_ICONS、tsCloseMenus）、data-site.js（dmName、dmIcon、DM_MARK）
   和 works3d.js（w3dCanView、w3dFmt、w3dPoster、w3dStage、w3dMount、w3dSideNote、W3D_ROTATE）。 */
'use strict';

const wkHref = (site, status) => `#/works/${encodeURIComponent(site)}${status === 'failed' ? '?status=failed' : ''}`;
const WK_KIND = { image: '图片', video: '视频', model: '3D 模型', model_export: '3D 导出', audio: '音频', music: '音乐', 'music-persona': '音色' };
const wkKind = (k) => WK_KIND[k] || k;
const wkHead = (lede) => `<div class="page-head"><div class="ph-title"><h1>作品</h1></div>${lede ? `<p class="lede">${lede}</p>` : ''}</div>`;
const WK_SETUP = '在那个站的 Supabase → SQL Editor 里执行一次作品函数：仓库 docs/ 下的 supabase-works.sql（shipany 模板用 supabase-works-shipany.sql，里面的占位按站替换好）。执行后刷新这一页。';

/** 库里的时间是 UTC、不带时区，带到微秒 */
const wkDate = (at) => new Date(`${String(at).slice(0, 23)}Z`);
const wkTime = (at) => {
  const d = wkDate(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const wkDay = (at) => toDate(wkDate(at));
function wkDayLabel(day) {
  const d = parseDate(day);
  const wd = '日一二三四五六'[d.getDay()];
  const rel = day === today() ? ' · 今天' : day === addDays(today(), -1) ? ' · 昨天' : '';
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 周${wd}${rel}`;
}
function wkAgo(at) {
  const mins = Math.round((Date.now() - wkDate(at).getTime()) / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  if (mins < 60 * 24) return `${Math.floor(mins / 60)} 小时前`;
  return `${Math.floor(mins / 60 / 24)} 天前`;
}
const wkCut = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
/** 卡片和小格子用的那一个：第一个图片（含 3D 的预览图、输入图），没有就是视频的封面 */
const wkCover = (w) => w.media.find((m) => m.thumb) || null;

const WK_PLAY = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.8v8.4L12.2 8z"/></svg>';
const WK_PAUSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3h3v10H4zm5 0h3v10H9z"/></svg>';
const WK_CUBE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8 20 7.3v9.4L12 21.2 4 16.7V7.3z"/><path d="M4 7.3 12 12l8-4.7M12 12v9.2"/></svg>';
// 卡片上的线条小图标（描边，跟着字的颜色）
const wkSvg = (d) => `<svg class="wk-i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const WK_ICON = {
  image: wkSvg('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>'),
  video: wkSvg('<rect x="2.5" y="2.5" width="19" height="19" rx="2"/><path d="M7 2.5v19M17 2.5v19M2.5 12h19M2.5 7H7M2.5 17H7M17 17h4.5M17 7h4.5"/>'),
  audio: wkSvg('<path d="M9 17V5l12-2v12M9 9l12-2"/><ellipse cx="6" cy="17.5" rx="3" ry="2.5"/><ellipse cx="18" cy="15.5" rx="3" ry="2.5"/>'),
  model: wkSvg('<path d="M12 2.8 20 7.3v9.4L12 21.2 4 16.7V7.3z"/><path d="M4 7.3 12 12l8-4.7M12 12v9.2"/>'),
};
const WK_EXT = wkSvg('<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>');
const WK_CLOCK = wkSvg('<circle cx="12" cy="12" r="9.5"/><path d="M12 6.5V12h4"/>');
const WK_COINS = wkSvg('<circle cx="8" cy="8" r="6"/><path d="M18.1 10.4A6 6 0 1 1 10.3 18M7 6h1v4M16.7 13.9l.7.7-2.8 2.8"/>');
const WK_BRACES = wkSvg('<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1M16 21h1a2 2 0 0 0 2-2v-5a2 2 0 0 1 2-2 2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/>');
const wkKindIcon = (k) => WK_ICON[k === 'model_export' ? 'model' : k === 'music' ? 'audio' : k] || WK_ICON.image;
const wkSecs = (d) => (/^\d+$/.test(d) ? `${d} 秒` : d);
const wkWhen = (at) => {
  const d = wkDate(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${wkTime(at)}`;
};

/** 3D 模型在格子里要的：[模型地址, 格式]，本机还没画预览图时拿它去画（见 works3d.js） */
const wkModelOf = (m) => (m.type === 'model' ? [m.src, m.format || ''] : null);
/** 封面打不开时依次换上的：这个作品里别的有小图的（[小图, 原图, 角色, 模型]） */
const wkAlts = (w, c) => w.media.filter((m) => m !== c && m.thumb).map((m) => [m.thumb, m.type === 'image' ? m.src : '', m.role || '', wkModelOf(m)]);
/** 3D 作品的格子：白底、整个模型放得下（模型商的预览图是白底方图，铺满会切掉头脚） */
const wkIs3d = (w) => w.kind === 'model' || w.kind === 'model_export' || w.media.some((m) => m.type === 'model');
/** 一个格子里的图：先放小图，小图做不出来换原图，原图也不行换作品里的下一张，都不行才显示“打不开” */
function wkImg(m, cls = 'wk-img', alts = []) {
  if (!m) return '';
  const full = m.type === 'image' ? ` data-full="${esc(m.src)}"` : '';
  const model = m.type === 'model' ? ` data-model="${esc(JSON.stringify(wkModelOf(m)))}"` : '';
  const alt = alts.length ? ` data-alt="${esc(JSON.stringify(alts))}"` : '';
  return `<img class="${cls}" src="${esc(m.thumb)}"${full}${model}${alt} alt="" loading="lazy" decoding="async">`;
}
/** 换作品里的下一张；都试过了：3D 作品放个方块（不说“打不开”，多半只是 FBX 这种画不了的格式），别的标成打不开 */
function wkNextAlt(img) {
  let alts = [];
  try {
    alts = JSON.parse(img.dataset.alt || '[]');
  } catch {}
  const wasModel = Boolean(img.dataset.model);
  if (alts.length) {
    const [thumb, full, role, model] = alts.shift();
    img.dataset.alt = JSON.stringify(alts);
    delete img.dataset.tried;
    delete img.dataset.drawn;
    if (full) img.dataset.full = full;
    else delete img.dataset.full;
    if (model) img.dataset.model = JSON.stringify(model);
    else delete img.dataset.model;
    // 顶上来的是用户传的图、源模型：格子上补个角标
    const bs = img.closest('.wk-w')?.querySelector('.wk-bs');
    if (role === 'input' && bs && !bs.querySelector('[data-wk-input]')) bs.insertAdjacentHTML('beforeend', `<i class="wk-b" data-wk-input>${model ? '源模型' : '输入图'}</i>`);
    img.src = thumb;
    return;
  }
  const box = img.parentElement;
  if (wasModel && box) {
    const mini = img.matches('.wk-mimg');
    img.insertAdjacentHTML('afterend', mini ? `<span class="wk-mph">${WK_CUBE}</span>` : `<span class="wk-ph">${WK_CUBE}<small>没有预览图，点开看文件</small></span>`);
    img.remove();
    return;
  }
  box?.classList.add('wk-broken');
  img.remove();
}
// 图片的 error 不冒泡，在捕获阶段统一处理：小图失败换原图一次；3D 模型还没有预览图就在本机画一张；再不行换下一张
document.addEventListener('error', (ev) => {
  const img = ev.target;
  if (!(img instanceof HTMLImageElement)) return;
  // 头像打不开（多半是 Google 头像过期）：换成名字的第一个字
  if (img.matches('.wk-avimg')) {
    const av = img.parentElement;
    img.remove();
    if (av) av.textContent = av.dataset.l || '?';
    return;
  }
  if (!img.matches('.wk-img, .wk-mimg, .wk-sthumb img')) return;
  if (img.dataset.full && !img.dataset.tried) {
    img.dataset.tried = '1';
    img.src = img.dataset.full;
    return;
  }
  // 3D 模型的小图是本机画好存下的，还没画过是 404：排队画一张（一次一个），画好换上；画不了再往下换
  if (img.dataset.model && !img.dataset.drawn && !img.matches('.wk-sthumb img')) {
    img.dataset.drawn = '1';
    let model = null;
    try {
      model = JSON.parse(img.dataset.model);
    } catch {}
    const m = model && { type: 'model', src: model[0], format: model[1] };
    if (m && w3dCanView(m)) {
      const box = img.parentElement;
      box?.classList.add('wk-drawing');
      img.classList.add('wk-wait');
      w3dPoster(m).then((ok) => {
        box?.classList.remove('wk-drawing');
        img.classList.remove('wk-wait');
        if (!img.isConnected) return;
        if (ok) img.src = `${img.src.replace(/&v=\d+$/, '')}&v=${Date.now()}`;
        else wkNextAlt(img);
      });
      return;
    }
  }
  wkNextAlt(img);
}, true);

// ---------- 总览 ----------

async function renderWorks({ fresh = false } = {}) {
  state.route = { name: 'works' };
  setTab('works');
  const days = dvDays();
  if (!$('.wk-ov')) view.innerHTML = wkHead('正在读取各站点最新的作品…');
  let d;
  try {
    d = await api(`/api/works?days=${days}${fresh ? '&fresh=1' : ''}`);
  } catch (e) {
    if (state.route?.name === 'works' && !state.route.arg) view.innerHTML = `${wkHead('')}<div class="empty"><b>读不到作品</b>${esc(e.message)}</div>`;
    return;
  }
  if (state.route?.name !== 'works' || state.route.arg || dvDays() !== d.days) return;
  if (!d.sites.length) {
    view.innerHTML = `${wkHead('还没有配置站点。')}<div class="empty"><b>还没有站点</b>作品页和数据页用同一个取数脚本，先照 docs/manual.md 里“网站数据”一节接上站点。</div>`;
    return;
  }
  wkOvPaint(d);
}

function wkMiniStatus(label, { failed = false, caption = '', detail = '' } = {}) {
  const title = detail ? `${label} · ${detail}` : label;
  return `<span class="wk-mini wk-mini-status${failed ? ' wk-mini-fail' : ''}" title="${esc(title)}"><b>${esc(label)}</b>${caption ? `<small>${esc(caption)}</small>` : ''}</span>`;
}

function wkMini(w) {
  if (w.status === 'failed') {
    const count = w.failed_count ?? 1;
    const partial = w.failed_count_partial;
    const details = [partial && '可能还有更早的失败', w.error && `最近报错：${w.error}`].filter(Boolean);
    return wkMiniStatus(`${pjNum(count)}${partial ? '+' : ''} 个失败`, {
      failed: true,
      caption: count > 1 || partial ? '连续失败' : '',
      detail: details.join(' · '),
    });
  }
  if (wkBad(w)) {
    return wkMiniStatus(wkStatusLabel(w.status), {
      failed: w.status === 'canceled',
      detail: w.error || '',
    });
  }
  const c = wkCover(w);
  const badge = w.kind === 'video' || (c?.type === 'video') ? `<i class="wk-mb">${WK_PLAY}</i>` : '';
  const inner = c ? wkImg(c, 'wk-mimg', wkAlts(w, c)) : `<span class="wk-mph">${wkIs3d(w) ? WK_CUBE : w.media.some((m) => m.type === 'audio') ? WK_ICON.audio : esc(wkKind(w.kind))}</span>`;
  return `<span class="wk-mini${wkIs3d(w) ? ' wk-3dbox' : ''}" title="${esc(wkCut(w.prompt, 120))}">${inner}${badge}</span>`;
}

function wkOverviewFailures(f, days) {
  const rate = wkFailRate(f?.tasks, days);
  const status = rate || (f?.available ? '暂无已结束任务' : '失败率暂不可用');
  const reasons = f?.reasons || [];
  const rows = reasons.map((r) => `<div class="wk-ov-reason">
    <span title="${esc(r.label)}">${esc(r.label)}</span><span>${pjNum(r.tasks)} 个</span>
    ${r.example ? `<small title="${esc(r.example)}">${esc(r.example)}</small>` : ''}
  </div>`).join('');
  const missing = f?.tasks?.failed && !rows ? '<div class="wk-ov-reason">暂无失败原因明细</div>' : '';
  return `<div class="wk-ov-health">${status}${rows || missing}</div>`;
}

function wkCard(s, d) {
  const name = dmName(d, s.site);
  const pjs = d.projects?.[s.site] || [];
  const q = esc(`${name} ${s.site} ${pjs.join(' ')}`.toLowerCase());
  const top = `<div class="tv-ch">${dmIcon(name)}<b class="tv-dom">${esc(name)}</b>${pjs.length ? `<span class="tv-pj">${esc(pjs.join('、'))}</span>` : ''}</div>`;
  const f = s.failures;
  const span = d.days === 1 ? '今天' : `最近 ${d.days} 天`;
  const failedCount = !s.task_previews && f?.tasks?.failed > 0 ? `${pjNum(f.tasks.failed)} 个失败` : '';
  const summary = failedCount ? wkMiniStatus(failedCount, { failed: true, caption: '失败汇总', detail: `${span} · 逐条任务暂未提供` }) : '';
  const tiles = (s.latest || []).slice(0, summary ? 7 : 8).map(wkMini).join('');
  let wall;
  if (s.off) wall = `<div class="wk-cwall wk-cnote"><b>作品预览已关闭</b>${failedCount ? `<span class="over">${span} ${failedCount} · 失败汇总</span>` : '显示汇总'}</div>`;
  else if (s.needs_sql) wall = '<div class="wk-cwall wk-cnote"><b>还没装作品函数</b>点进去看怎么装</div>';
  else if (s.error) wall = `<div class="tv-cerr">读不到：${esc(s.error)}</div>`;
  else if (summary || tiles) wall = `<div class="wk-cwall">${summary}${tiles}</div>`;
  else wall = `<div class="wk-cwall wk-cnote">最近 30 天${s.task_previews ? '暂无任务' : '没有成功的作品'}</div>`;
  const c = s.counts;
  const kinds = c ? Object.entries(c.by_kind).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]) : [];
  const nums = c ? `<div class="tv-cf"><span class="tv-num"><b>${tvN(gsInt(c.total))}</b> 个作品</span><span class="dv-d">${span}${kinds.length > 1 ? ` · ${kinds.map(([k, n]) => `${wkKind(k)} ${tvN(gsInt(n))}`).join(' · ')}` : ''}</span></div>` : '';
  const models = c?.models?.length && c.total
    ? `<div class="tv-cs">最多的模型 ${c.models.map((m) => `${esc(mdlName(d.model_names?.[s.site], m.model))} ${Math.round((m.tasks / c.total) * 100)}%`).join(' · ')}</div>` : '';
  const last = s.last_at ? `<div class="tv-cs">${s.task_previews ? '最近任务' : '最近作品'} ${wkAgo(s.last_at)}</div>` : '';
  const drill = f?.tasks?.failed || f?.reasons?.length
    ? `<a class="text-btn wk-ov-drill" href="${s.task_previews ? wkHref(s.site, 'failed') : dvHref(s.site)}">${s.task_previews ? '看失败任务' : '看失败原因'}</a>`
    : '';
  return `<article class="tv-card wk-card${wkHot(f?.tasks) ? ' wk-alert' : ''}" data-q="${q}">
    <a class="wk-card-main" href="${wkHref(s.site)}">${top}${wkOverviewFailures(f, d.days)}${wall}${nums}${models}${last}</a>
    ${drill}
  </article>`;
}

function wkOvPaint(d) {
  const good = d.sites.filter((s) => s.counts);
  const total = good.reduce((a, s) => a + s.counts.total, 0);
  const kinds = {};
  for (const s of good) for (const [k, n] of Object.entries(s.counts.by_kind)) kinds[k] = (kinds[k] || 0) + n;
  const kindText = Object.entries(kinds).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${wkKind(k)} ${tvN(gsInt(n))}`).join('、');
  const setup = d.sites.filter((s) => s.needs_sql);
  const off = d.sites.filter((s) => s.off);
  const hot = d.sites.filter((s) => wkHot(s.failures?.tasks)).length;
  const rank = (s) => (wkHot(s.failures?.tasks) ? 0 : s.off ? 3 : s.needs_sql || s.error ? 2 : 1);
  const sites = [...d.sites].sort((a, b) => {
    const aRank = rank(a);
    const priority = aRank - rank(b);
    if (priority) return priority;
    if (aRank === 0) {
      const risk = wkRate(b.failures.tasks) - wkRate(a.failures.tasks) || b.failures.tasks.failed - a.failures.tasks.failed;
      if (risk) return risk;
    }
    return (b.counts?.total ?? -1) - (a.counts?.total ?? -1) || dmName(d, a.site).localeCompare(dmName(d, b.site));
  });
  const span = d.days === 1 ? '今天（UTC 0 点起）' : `最近 ${d.days} 天（含今天，UTC）`;
  const lede = `<b>${d.sites.length}</b> 个站点，${span}一共 <b>${tvN(gsInt(total))}</b> 个成功的作品${kindText ? `（${kindText}）` : ''}。${hot ? ` <b class="over">${hot} 个站失败率偏高</b>，已排在前面。` : ''}`;
  const q = $('[data-tv-q]')?.value || '';
  const wasOpen = $('.wk-miss')?.open;
  const miss = d.missing?.length ? `<details class="pj-idle tv-fold dm-miss wk-miss"${wasOpen ? ' open' : ''}><summary>还没接业务数据的 ${d.missing.length} 个站</summary>
      <div class="dm-chips">${d.missing.map((dom) => `<span class="dm-chip" data-q="${esc(dom)}">${tvIcon(dom)}${esc(dom)}</span>`).join('')}</div>
      <p class="pj-note">作品和数据用同一个只读账号：先按数据页的说明接上业务数据，再装作品函数。</p>
    </details>` : '';
  view.innerHTML = `<div class="dv-page wk-ov">
    ${wkHead(lede)}
    <div class="dv-bar tv-tbar">
      <div class="tv-left"><label class="tv-search"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg><input type="search" data-tv-q value="${esc(q)}" placeholder="按 / 搜索站点或项目" aria-label="搜索站点或项目" autocomplete="off"></label></div>
      <div class="tv-tools">${dvSeg(d.days)}<button class="text-btn" data-dv-refresh>刷新</button></div>
    </div>
    <div class="tv-grid">${sites.map((s) => wkCard(s, d)).join('')}</div>
    <div class="none" data-tv-none hidden>没有对得上的站点</div>
    ${miss}
    <p class="pj-note dv-foot">失败率按所选时间内已结束的任务计算，取消计入失败。失败率至少 20% 且失败至少 5 个时标为偏高。缩略图显示最近 30 天内最新的任务，失败汇总跟随所选时间。${setup.length ? ` ${setup.map((s) => esc(dmName(d, s.site))).join('、')} 还没装作品函数：${WK_SETUP}` : ''}${off.length ? ` ${off.map((s) => esc(dmName(d, s.site))).join('、')} 的作品预览已关闭。` : ''}${good[0]?.fetched_at ? ` ${esc(dvAge(good[0].fetched_at))}。` : ''}</p>
  </div>`;
  tvIconBind();
  dvBind(renderWorks);
  const input = $('[data-tv-q]');
  input.addEventListener('input', tvFilter);
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    input.value = '';
    tvFilter();
    input.blur();
  });
  if (q) tvFilter();
}

// ---------- 单站的作品墙 ----------

// view：卡片（grid）还是列表（list），记在本机；credits：这个站的作品带不带积分、服务商（列表那一列写积分还是参数）
// user：只看哪个用户（{ email, name, avatar }，从热门用户里点的）；top / utop：热门模型、热门用户读到的；topBy：热门榜看哪个（记在本机）
/** 这个站的模型在网站上的叫法（单站页接口给的 model_names），筛选和翻页照旧用库里的 id */
const wkM = (id) => mdlName(WKS.data?.model_names, id);
const WKS = { site: null, seq: 0, data: null, items: [], byId: new Map(), next: null, loading: false, kind: '', model: '', user: null, status: 'all', statusPicked: false, tasks30: null, q: '', day: '', dayCounts: null, lastDay: null, lb: null, io: null, view: pref.get('jot.wkView') === 'list' ? 'list' : 'grid', credits: false, top: null, utop: null, topBy: pref.get('jot.wkTopBy') === 'user' ? 'user' : 'model' };

function wkShell(site) {
  return `<div class="dm wk" data-site="${esc(site)}">
    <a class="ts-home" href="#/works" title="回到全部站点，换一个站看">${DM_MARK}<span><b>jr-agent</b><small>${chev(-1)}全部站点</small></span></a>
    <header class="ts-top">
      <div class="ts-who">
        <div class="ts-dd">
          <button class="ts-site" data-wk-sites aria-haspopup="true" aria-expanded="false">${dmIcon(site)}<b>${esc(site)}</b>${TS_ICONS.down}</button>
          <div class="ts-menu ts-sites" data-wk-menu hidden></div>
        </div>
        <h1 class="dm-h">作品</h1>
        <span class="dm-sub"></span>
      </div>
      <div class="ts-ctrl">${wkViewSeg()}<a class="ts-btn" href="${dvHref(site)}">看数据</a><button class="ts-btn" data-wk-refresh>刷新</button></div>
    </header>
    <div class="wk-bar"></div>
    <div class="wk-body"><div class="ts-wait">正在读取…</div></div>
    <div class="wk-foot"></div>
  </div>`;
}

async function renderWorksSite(site, { fresh = false, showFailed = false } = {}) {
  wkStopAudio();
  state.route = { name: 'works', arg: site };
  setTab('works');
  const seq = ++WKS.seq;
  if ($('.wk')?.dataset.site !== site) {
    const status = showFailed ? 'failed' : WK_NO_TASKS.has(site) ? 'success' : 'all';
    Object.assign(WKS, { site, data: null, models: null, kind: '', model: '', user: null, status, statusPicked: showFailed, tasks30: null, q: '', day: '', dayCounts: null, credits: false });
    view.innerHTML = wkShell(site);
    tvIconBind();
    wkBind();
    scrollTo({ top: 0 });
  } else {
    if (showFailed) Object.assign(WKS, { status: 'failed', statusPicked: true });
    $('.wk-body')?.classList.add('busy');
  }
  wkTopLoad({ fresh }); // 和作品墙一起要，不等它
  let d;
  try {
    d = await api(wkUrl(site, { fresh }));
  } catch (e) {
    if (seq === WKS.seq && state.route?.arg === site) {
      const body = $('.wk-body');
      body.classList.remove('busy');
      body.innerHTML = `<div class="empty"><b>读不到这个站点的作品</b>${esc(e.message)}</div>`;
    }
    return;
  }
  if (seq !== WKS.seq || state.route?.name !== 'works' || state.route.arg !== site) return;
  WKS.data = d;
  wkPaint();
}

function wkUrl(site, { before = null, fresh = false } = {}) {
  const p = new URLSearchParams({ site });
  if (WKS.kind) p.set('kind', WKS.kind);
  if (WKS.model) p.set('model', WKS.model);
  if (WKS.user) p.set('user', WKS.user.email);
  if (WKS.status !== 'success') p.set('status', WKS.status);
  wkDayRange(p, { week: Boolean(WKS.user) });
  if (before) p.set('before', before);
  if (fresh) p.set('fresh', '1');
  return `/api/works/site?${p}`;
}

/** 任务状态：默认全部状态（成功、失败、还在生成的一起列，失败的卡上写原因）；“失败”连取消的一起（和站点后台 AI Tasks 一样） */
const WK_STATUS = { success: '成功', failed: '失败', canceled: '已取消', pending: '排队中', processing: '生成中', awaiting_upload: '待上传' };
const WK_STATUS_SEG = [['all', '全部状态'], ['success', '成功'], ['failed', '失败']];
/**
 * 总览和单站用同一个口径：已结束任务中的失败比例，不含排除名单里的用户。
 * 20% 以上、失败 5 个以上标“偏高”（和数据页一样）。没读到、一个结束的任务都没有就不写
 */
const wkRate = (t) => t && t.completed + t.failed > 0 ? t.failed / (t.completed + t.failed) : null;
const wkHot = (t) => t?.failed >= 5 && wkRate(t) >= 0.2;

function wkFailRate(t, days = 30) {
  const rate = wkRate(t);
  if (rate === null) return '';
  const hot = wkHot(t);
  const span = days === 1 ? '今天（UTC）' : `最近 ${days} 天（UTC）`;
  const tip = `${span}按任务表统计：成功 ${gsInt(t.completed)}，失败 ${gsInt(t.failed)}（含取消）${t.pending ? `，未结束 ${gsInt(t.pending)}` : ''}。失败率 = 失败 ÷（成功 + 失败）。模型覆盖范围见数据页。`;
  return `<span class="wk-frate${hot ? ' hot' : ''}" title="${esc(tip)}">失败 ${tvN(gsInt(t.failed))} 个，失败率 <b>${pjPct(rate)}</b>${hot ? '<span class="dm-hot">偏高</span>' : ''}</span>`;
}
/** 列不出失败任务的站（库里没装 recent_tasks）：默认的“全部状态”读不了时退回只看成功的，记到这次关掉页面为止，免得每次先白问一遍 */
const WK_NO_TASKS = new Set();
const wkBad = (w) => Boolean(w.status && w.status !== 'success');
const wkStatusLabel = (st) => WK_STATUS[st] || st;
/** 看的是哪种：成功的作品 / 失败的任务 / 全部任务 */
const wkNoun = () => (WKS.status === 'failed' ? '失败的任务' : WKS.status === 'all' ? '任务' : '成功的作品');
const WK_TASKS_SETUP = '看失败的要多装一个 recent_tasks 函数：在仓库 docs/supabase-works-shipany.sql 的末尾（整份再执行一次就行，原来的作品函数会一起换成新的）。执行后刷新这一页。成功的作品照常能看，点上面的“成功”。';

/** 热门用户、只看某个用户时，没选日子就看最近几天（按用户没有汇总，要一页页数，90 天数不动） */
const WK_USER_DAYS = 7;

/**
 * 读哪段时间，换成 UTC 的 ISO 起止给服务端（日子按这台电脑的时区切）：选了某一天就是那天本地 0 点到第二天 0 点；
 * 没选、但要按用户看（week）时是最近 7 天（今天和前 6 天）；都不是就是 null（全部日期）
 */
function wkSpan({ week = false } = {}) {
  if (!WKS.day && !week) return null;
  const a = parseDate(WKS.day || addDays(today(), -(WK_USER_DAYS - 1)));
  const b = WKS.day ? new Date(a.getFullYear(), a.getMonth(), a.getDate() + 1) : parseDate(addDays(today(), 1));
  return { from: a.toISOString(), to: b.toISOString() };
}

function wkDayRange(p, opts) {
  const r = wkSpan(opts);
  if (!r) return;
  p.set('from', r.from);
  p.set('to', r.to);
}

// ---------- 热门榜（筛选栏右边）：模型 / 用户 ----------

const WK_TOP_N = 5;

/** 读热门榜：模型每次都读；用户只在看用户那页时读（没选日子时要数十来秒） */
function wkTopLoad({ fresh = false } = {}) {
  wkTopGet('top', fresh);
  if (WKS.topBy === 'user') wkTopGet('utop', fresh);
}

/**
 * 读一种：站和时间没变就用读过的（换类型、模型只是重画）；要现数的先画个空架子。
 * 模型：全部日期用 90 天的汇总，某一天现数。用户：某一天或最近 7 天，都是现数（同一天和模型是同一遍）
 */
async function wkTopGet(slot, fresh = false) {
  const users = slot === 'utop';
  const site = WKS.site;
  const r = wkSpan({ week: users });
  const key = `${site}|${r ? `${r.from}|${r.to}` : ''}`;
  const had = WKS[slot]?.key === key ? WKS[slot] : null;
  if (!fresh && (had?.data || had?.loading)) return wkTopPaint();
  WKS[slot] = { key, loading: true, data: had?.data || null };
  wkTopPaint();
  const p = new URLSearchParams({ site });
  if (r) {
    p.set('from', r.from);
    p.set('to', r.to);
  }
  if (fresh) p.set('fresh', '1');
  let next;
  try {
    next = { key, data: await api(`/api/works/${users ? 'users' : 'top'}?${p}`) };
  } catch (e) {
    next = { key, error: e.message };
  }
  if (WKS[slot]?.key !== key) return; // 等的时候换了站或日子
  WKS[slot] = next;
  wkTopPaint();
}

const wkTopNow = () => (WKS.topBy === 'user' ? WKS.utop : WKS.top);

function wkTopPaint() {
  const el = $('.wk-top');
  if (!el) return;
  // 重画会丢掉焦点：键盘在“模型 / 用户”上的，画完放回去
  const focus = document.activeElement?.closest?.('.wk-top [data-wk-topby]')?.dataset.wkTopby;
  el.innerHTML = wkTopInner();
  const t = wkTopNow();
  el.classList.toggle('busy', Boolean(t?.loading && t.data));
  if (focus) $(`.wk-top [data-wk-topby="${focus}"]`)?.focus();
}

/** 放在筛选栏里的那一块；没装作品函数的站不放（下面是安装说明） */
const wkTopBox = () => (WKS.data?.needs_sql ? '' : `<section class="wk-top" aria-label="热门榜">${wkTopInner()}</section>`);

const wkTopInner = () => (WKS.topBy === 'user' ? wkTopUsers() : wkTopModels());

/** 时间的说法：全部日期时模型是最近 90 天、用户是最近 7 天；某一天是今天、昨天、M 月 D 日 */
function wkTopWhen(users) {
  const day = WKS.day;
  if (!day) return `最近 ${users ? WK_USER_DAYS : WKS.data?.wall_days || 90} 天`;
  return day === today() ? '今天' : day === addDays(today(), -1) ? '昨天' : wkDayLabel(day).replace(/ 周.*$/, '');
}

/** 标题：“热门”、模型 / 用户、排的是哪段时间哪些作品，右边是合计 */
function wkTopHead(what, right = '') {
  const tab = (v, label) => `<button data-wk-topby="${v}" aria-pressed="${WKS.topBy === v}"${WKS.topBy === v ? ' class="on"' : ''}>${label}</button>`;
  return `<header class="wk-toph"><b>热门</b><div class="wk-topby" role="group" aria-label="排什么">${tab('model', '模型')}${tab('user', '用户')}</div><span title="${esc(what)}">${esc(what)}</span>${right ? `<em>${right}</em>` : ''}</header>`;
}

const wkTopSkel = (head) => `${head}<ol class="wk-topl wk-topsk" aria-hidden="true">${'<li></li>'.repeat(WK_TOP_N)}</ol>`;

/** 前 5 名 [[名次, 项]]；选中的那个在 5 名外时换掉第 5 名，写它真实的名次 */
function wkTopPick(ranked, isOn) {
  const rows = ranked.slice(0, WK_TOP_N).map((x, i) => [i + 1, x]);
  const sel = ranked.findIndex(isOn);
  if (sel >= WK_TOP_N) rows[WK_TOP_N - 1] = [sel + 1, ranked[sel]];
  return rows;
}

/** 一条：名次、名字（用户带头像）、横条（按第一名的比例）、数量；指上去浮出名次、数量、占比 */
function wkTopRow({ rank, name, sub = '', av = '', n, max, total, on, dim, attr, act }) {
  const share = Math.round((n / total) * 1000) / 10;
  return `<li><button class="wk-tr${on ? ' on' : dim ? ' dim' : ''}" ${attr} aria-pressed="${on}" aria-label="${esc(`第 ${rank} 名 ${name}，${gsInt(n)} 个，占 ${share}%。${act}`)}">
      <span class="wk-trk">${rank}</span><span class="wk-trn">${av}${esc(name)}</span>
      <span class="wk-trb"><i style="width:${Math.max(1.5, (n / max) * 100).toFixed(1)}%"></i></span>
      <span class="wk-trv">${tvN(gsInt(n))}</span>
      <span class="wk-tip" aria-hidden="true"><b>${esc(name)}</b>${sub ? `<span class="wk-tsub">${esc(sub)}</span>` : ''}<span>第 ${rank} 名 · ${tvN(gsInt(n))} 个 · 占 ${share}%</span><small>${act}</small></span>
    </button></li>`;
}

/**
 * 选的时间里成功作品最多的 5 个模型：筛了类型只排这一类。点一条只看这个模型，再点一下看全部
 */
function wkTopModels() {
  const t = WKS.top;
  const head = (right) => wkTopHead(`${wkTopWhen(false)}${WKS.kind ? ` · ${wkKind(WKS.kind)}` : ''}`, right);
  if (!t || (t.loading && !t.data)) return wkTopSkel(head('正在数…'));
  if (t.error) return `${head()}<p class="wk-topx" title="${esc(t.error)}">数不出来：${esc(t.error)}</p>`;
  // 同一个模型出现在几类里（没筛类型时）：加在一起，和模型筛选一样只认名字
  const by = new Map();
  for (const m of t.data.models || []) if (!WKS.kind || m.kind === WKS.kind) by.set(m.model, (by.get(m.model) || 0) + m.tasks);
  const ranked = [...by].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return `${head()}<p class="wk-topx">这段时间没有成功的${WKS.kind ? esc(wkKind(WKS.kind)) : '作品'}</p>`;
  const total = ranked.reduce((a, [, n]) => a + n, 0);
  const max = ranked[0][1];
  return `${head(`共 ${tvN(gsInt(total))}${t.data.partial ? '+' : ''}`)}<ol class="wk-topl">${wkTopPick(ranked, ([m]) => Boolean(WKS.model) && m === WKS.model).map(([rank, [model, n]]) => {
    const on = model === WKS.model;
    return wkTopRow({ rank, name: wkM(model), n, max, total, on, dim: Boolean(WKS.model), attr: `data-wk-top="${esc(model)}"`, act: on ? '再点一下看全部模型' : '点一下只看这个模型' });
  }).join('')}</ol>`;
}

/**
 * 选的时间里成功作品最多的 5 个用户（没选日子时是最近 7 天）：筛了类型、模型就只数这些。
 * 右上是一共几个人；占比按这段时间全部的作品算（含不知道是谁的）。点一条只看这个人的，再点一下看全部
 */
function wkTopUsers() {
  const t = WKS.utop;
  const head = (right) => wkTopHead([wkTopWhen(true), WKS.kind && wkKind(WKS.kind), WKS.model && wkM(WKS.model)].filter(Boolean).join(' · '), right);
  if (!t || (t.loading && !t.data)) return wkTopSkel(head(WKS.day ? '正在数…' : '正在数，要十来秒…'));
  if (t.error) return `${head()}<p class="wk-topx" title="${esc(t.error)}">数不出来：${esc(t.error)}</p>`;
  const keep = ([k, m]) => (!WKS.kind || k === WKS.kind) && (!WKS.model || m === WKS.model);
  const count = (by) => by.reduce((a, b) => a + (keep(b) ? b[2] : 0), 0);
  const ranked = (t.data.users || []).map((u) => [u, count(u.by)]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].email.localeCompare(b[0].email));
  const unknown = count(t.data.unknown || []);
  if (!ranked.length) return `${head()}<p class="wk-topx">${unknown ? '这个站的作品函数是旧版，不带用户；重新执行一次作品 SQL 就有' : `这段时间没有成功的${WKS.kind ? esc(wkKind(WKS.kind)) : '作品'}`}</p>`;
  const total = ranked.reduce((a, [, n]) => a + n, 0) + unknown;
  const max = ranked[0][1];
  const me = WKS.user?.email;
  return `${head(`${tvN(gsInt(ranked.length))} 人${t.data.partial ? '+' : ''}`)}<ol class="wk-topl">${wkTopPick(ranked, ([u]) => Boolean(me) && u.email === me).map(([rank, [u, n]]) => {
    const on = u.email === me;
    return wkTopRow({ rank, name: u.name || u.email, sub: u.name ? u.email : '', av: wkAv(u, 'wk-tav'), n, max, total, on, dim: Boolean(me), attr: `data-wk-topu="${esc(u.email)}"`, act: on ? '再点一下看全部用户' : '点一下只看这个用户的作品' });
  }).join('')}</ol>`;
}

function wkPaint() {
  const d = WKS.data;
  const root = $('.wk');
  if (!d || !root) return;
  // 默认的“全部状态”这个站读不了（没装 recent_tasks）：不摆安装说明，退回只看成功的；自己点的“全部状态”“失败”照旧给说明
  if (d.needs_tasks && WKS.status === 'all' && !WKS.statusPicked) {
    WK_NO_TASKS.add(WKS.site);
    if ('tasks30' in d) WKS.tasks30 = d.tasks30;
    WKS.status = 'success';
    wkRefilter();
    return;
  }
  const name = d.domain || d.site;
  const btn = $('[data-wk-sites]', root);
  if (btn.dataset.name !== name) {
    btn.dataset.name = name;
    btn.innerHTML = `${dmIcon(name)}<b>${esc(name)}</b>${TS_ICONS.down}`;
    tvIconBind(btn);
  }
  // 模型列表只在第一页带（最近 30 天的数量）；换筛选时沿用
  if (d.models) WKS.models = d.models;
  if (d.counts) WKS.dayCounts = wkDayCounts(d.counts);
  // 有的任务没记积分：一页里有一个带的就算这个站有
  WKS.credits ||= (d.items || []).some((w) => 'credits' in w || w.provider);
  const models = WKS.models || [];
  const total30 = models.reduce((a, m) => a + m.tasks, 0);
  if ('tasks30' in d) WKS.tasks30 = d.tasks30;
  $('.dm-sub', root).innerHTML = [
    name !== d.site && esc(d.site),
    d.projects?.length && `项目 ${d.projects.map((p) => `<a href="${pjHref(p)}">${esc(p)}</a>`).join('、')}`,
    total30 && `最近 30 天 ${tvN(gsInt(total30))} 个作品`,
    wkFailRate(WKS.tasks30),
    WK_NO_TASKS.has(WKS.site) && WKS.status === 'success' && !WKS.statusPicked && `<span class="wk-stmiss" title="这个站的库里没有列失败任务的函数 recent_tasks，作品墙先只列成功的；前面的失败率照样算得出来（来自任务表）。recent_tasks 现在只有 shipany 的站有，装法看点“失败”后的说明">失败的任务还列不出来</span>`,
  ].filter(Boolean).map((s) => `<span class="wk-sp">${s}</span>`).join(' · '); // 窗口窄时只在“·”处折行
  wkBar();
  const body = $('.wk-body', root);
  body.classList.remove('busy');
  WKS.items = [];
  WKS.byId = new Map();
  WKS.lastDay = null;
  WKS.next = d.next;
  if (d.off) {
    $('.wk-bar', root).innerHTML = '';
    body.innerHTML = '<div class="empty wk-setup"><b>这个站先不接作品</b>写在 data/config.json 的 works.off 里，不去查库，也不用装作品函数。要看了就从那里删掉这个站名，重启 jr-agent，再按页面提示装函数。</div>';
    $('.wk-foot', root).innerHTML = '';
    return;
  }
  if (d.needs_sql) {
    body.innerHTML = `<div class="empty wk-setup"><b>这个站还没装作品函数</b>${WK_SETUP}<br><span class="wk-err">${esc(d.error)}</span></div>`;
    $('.wk-foot', root).innerHTML = '';
    return;
  }
  if (d.needs_tasks) {
    body.innerHTML = `<div class="empty wk-setup"><b>这个站还看不了${WKS.status === 'failed' ? '失败的任务' : '全部状态'}</b>${WK_TASKS_SETUP}<br><span class="wk-err">${esc(d.error)}</span></div>`;
    $('.wk-foot', root).innerHTML = '';
    return;
  }
  body.innerHTML = '';
  if (!d.items.length) {
    body.innerHTML = `<div class="empty"><b>没有对得上的作品</b>${WKS.day ? esc(wkDayLabel(WKS.day)) : `最近 ${WKS.user ? WK_USER_DAYS : d.wall_days} 天里`}${WKS.user ? ` ${esc(WKS.user.name || WKS.user.email)} ` : ''}没有${WKS.kind ? wkKind(WKS.kind) : ''}${WKS.model ? `用 ${esc(wkM(WKS.model))} 的` : ''}${wkNoun()}。${wkDayNext()}</div>`;
  } else wkAppend(d.items);
  wkFoot();
}

/** 按天看能选的日子：今天往前 90 天（和作品墙一样长） */
const wkDays = () => Array.from({ length: WKS.data?.wall_days || 90 }, (_, i) => addDays(today(), -i));

/** 每小时的数量（UTC 整点）按这台电脑的时区加成每天；数据开头那天不完整，不算 */
function wkDayCounts({ from, hours }) {
  const start = new Date(`${from}:00Z`).getTime();
  const m = new Map();
  for (const [h, n] of hours) {
    const day = toDate(new Date(`${h}:00Z`));
    if (parseDate(day).getTime() >= start) m.set(day, (m.get(day) || 0) + n);
  }
  // 数据覆盖到的日子里没有量的，记 0（和“不知道”分开）
  for (const day of wkDays()) if (!m.has(day) && parseDate(day).getTime() >= start) m.set(day, 0);
  return m;
}

/** 日期下拉：全部日期，或今天往前的某一天（括号里是那天成功的作品数，只有最近 31 天有），两边是前一天、后一天 */
function wkDayPick() {
  const days = wkDays();
  const c = WKS.dayCounts;
  const opt = (v, label, n) => `<option value="${v}"${v === WKS.day ? ' selected' : ''}>${esc(label)}${n !== undefined && n !== null ? `（${tvN(gsInt(n))}）` : ''}</option>`;
  const i = days.indexOf(WKS.day);
  const older = WKS.day ? days[i + 1] : days[0];
  const newer = WKS.day ? days[i - 1] ?? '' : null;
  return `<div class="wk-dpick">
      <button class="icon-btn wk-dstep" data-wk-day="${older ?? ''}" title="${WKS.day ? '前一天' : '从今天开始一天一天看'}" aria-label="前一天"${older ? '' : ' disabled'}>${chev(-1)}</button>
      <select class="wk-dsel" data-wk-day-sel aria-label="看哪一天（括号里是那天成功的作品数）" title="括号里是那天成功的作品数，不分类型、模型；只有最近 31 天有">
        ${opt('', `全部日期（最近 ${WKS.user ? WK_USER_DAYS : days.length} 天）`)}
        ${days.map((d) => opt(d, wkDayLabel(d), c?.get(d))).join('')}
      </select>
      <button class="icon-btn wk-dstep" data-wk-day="${newer ?? ''}" title="${newer === '' ? '回到全部日期' : '后一天'}" aria-label="后一天"${newer === null ? ' disabled' : ''}>${chev(1)}</button>
    </div>`;
}

/** 一天看完了：接着看前一天 */
function wkDayNext() {
  if (!WKS.day) return '';
  const days = wkDays();
  const prev = days[days.indexOf(WKS.day) + 1];
  if (!prev) return '';
  const n = WKS.dayCounts?.get(prev);
  return `<button class="ts-btn wk-dnext" data-wk-day="${prev}">接着看前一天：${esc(wkDayLabel(prev))}${n !== undefined ? `（${tvN(gsInt(n))}）` : ''}</button>`;
}

function wkSetDay(day) {
  if (day === WKS.day) return;
  WKS.day = day;
  // 从页面下面点的：回到筛选栏，从这一天的开头看
  const bar = $('.wk-bar');
  const top = bar?.getBoundingClientRect().top;
  if (top < 0) scrollBy({ top: top - 16 });
  wkRefilter();
}

function wkBar() {
  const models = WKS.models || [];
  const kinds = [...new Set(models.map((m) => m.kind))];
  if (WKS.kind && !kinds.includes(WKS.kind)) kinds.push(WKS.kind);
  const seg = kinds.length > 1
    ? `<div class="seg" role="group" aria-label="看哪类">${[['', '全部'], ...kinds.map((k) => [k, wkKind(k)])].map(([k, label]) => `<button data-wk-kind="${esc(k)}"${k === WKS.kind ? ' class="on" aria-pressed="true"' : ''}>${esc(label)}</button>`).join('')}</div>` : '';
  // 模型用下拉框（一个站常有十几二十个模型，摊开占好几行）；括号里是最近 30 天的作品数
  const shown = models.filter((m) => !WKS.kind || m.kind === WKS.kind);
  const opts = [{ model: '', tasks: shown.reduce((a, m) => a + m.tasks, 0) }, ...shown];
  if (WKS.model && !shown.some((m) => m.model === WKS.model)) opts.push({ model: WKS.model, tasks: null });
  const pick = shown.length > 1 || WKS.model
    ? `<select class="wk-msel" data-wk-model-sel aria-label="看哪个模型（括号里是最近 30 天的作品数）" title="括号里是最近 30 天的作品数">${opts.map((m) => `<option value="${esc(m.model)}"${m.model === WKS.model ? ' selected' : ''}>${esc(m.model ? wkM(m.model) : '全部模型')}${m.tasks !== null ? `（${tvN(gsInt(m.tasks))}）` : ''}</option>`).join('')}</select>` : '';
  // 只看某个用户（在热门用户里点的）：一个小牌子，点一下取消
  const u = WKS.user;
  const who = u ? `<button class="wk-uchip" data-wk-user-clear title="${esc(`只看 ${u.email} ${WKS.day ? '这一天' : `最近 ${WK_USER_DAYS} 天`}的作品，点一下看全部用户`)}" aria-label="${esc(`只看 ${u.name || u.email} 的作品，点一下取消`)}">${wkAv(u, 'wk-uav')}<span>${esc(u.name || u.email)}</span><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m3.5 3.5 5 5m0-5-5 5"/></svg></button>` : '';
  const st = `<div class="seg wk-st" role="group" aria-label="看哪种状态">${WK_STATUS_SEG.map(([v, label]) => `<button data-wk-status="${v}"${v === WKS.status ? ' class="on" aria-pressed="true"' : ''}${v === 'failed' ? ' title="失败和取消的任务，卡片上写着失败原因"' : v === 'all' ? ' title="成功、失败、还在生成的都列出来"' : ''}>${label}</button>`).join('')}</div>`;
  $('.wk-bar').innerHTML = `<div class="wk-bin"><div class="wk-filters">
      ${st}
      ${seg}
      ${wkDayPick()}
      ${pick}
      ${who}
      <label class="tv-search wk-q"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg><input type="search" data-wk-q value="${esc(WKS.q)}" placeholder="在已读到的里搜提示词、用户" aria-label="在已读到的作品里搜提示词、用户名字或邮箱" autocomplete="off"></label>
    </div>${wkTopBox()}</div>`;
  const t = wkTopNow();
  $('.wk-top')?.classList.toggle('busy', Boolean(t?.loading && t.data));
  $('[data-wk-model-sel]')?.addEventListener('change', (ev) => {
    WKS.model = ev.target.value;
    wkRefilter();
  });
  $('[data-wk-day-sel]')?.addEventListener('change', (ev) => wkSetDay(ev.target.value));
  const input = $('[data-wk-q]');
  input.addEventListener('input', () => {
    WKS.q = input.value;
    wkFilter();
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    input.value = '';
    WKS.q = '';
    wkFilter();
    input.blur();
  });
}

/** 谁生成的：头像（经本机转的小图，打不开换成名字的第一个字）、名字、邮箱。旧版作品函数不给，就没有这一行 */
function wkUser(w) {
  const u = w.user;
  if (!u) return '';
  return `<div class="wk-user">${wkAv(u)}<span class="wk-un"><b>${esc(u.name || u.email)}</b>${u.name && u.email ? `<small>${esc(u.email)}</small>` : ''}</span></div>`;
}

/** 头像：经本机转的小图，没有或打不开（见上面的 error 处理）换成名字的第一个字 */
function wkAv(u, cls = '') {
  const letter = esc((Array.from((u.name || u.email || '?').trim())[0] || '?').toUpperCase());
  const img = u.avatar ? `<img class="wk-avimg" src="${esc(u.avatar)}" alt="" loading="lazy" decoding="async">` : letter;
  return `<span class="wk-av${cls ? ` ${cls}` : ''}" data-l="${letter}">${img}</span>`;
}

/** 卡片下面那四格：shipany 的站和后台一样是模型、服务商、积分、场景；mksaas 的站没有后三样，换成比例、时长、格式这些 */
function wkFacts(w) {
  const rows = 'credits' in w || w.provider
    ? [['模型', wkM(w.model)], ['服务商', w.provider], ['积分', w.credits, WK_COINS], ['场景', w.scene]]
    : [['模型', wkM(w.model)], ...[['比例', w.ratio], ['时长', w.duration && wkSecs(w.duration)], ['清晰度', w.resolution], ['格式', w.format], ['张数', w.count]].filter(([, v]) => v).slice(0, 3)];
  return `<dl class="wk-dl">${rows.map(([k, v, icon]) => {
    const empty = v === null || v === undefined || v === '';
    return `<div><dt>${icon || ''}${k}</dt><dd${empty ? ' class="wk-dim"' : ` title="${esc(String(v))}"`}>${empty ? '—' : esc(String(v))}</dd></div>`;
  }).join('')}</dl>`;
}

const WK_DETAIL = [['options', '参数（options）'], ['info', '任务信息（task_info）'], ['result', '结果（task_result）']];
/** 参数和结果原文（服务端排好了版，地址只留域名和文件名）；没有就给空串 */
function wkDetBlocks(w) {
  const d = w.detail;
  if (!d) return '';
  return WK_DETAIL.filter(([k]) => d[k]).map(([k, label]) => `<div class="wk-detb"><p>${label}</p><pre>${esc(d[k])}</pre></div>`).join('');
}
/** 看大图右栏里可展开的参数和结果 */
function wkDetail(w) {
  const blocks = wkDetBlocks(w);
  return blocks ? `<details class="wk-det"><summary>${WK_BRACES}参数 / 结果</summary>${blocks}</details>` : '';
}

/** 没成功的任务没有结果时，图的位置写什么 */
const wkNoOut = (w) => (w.status === 'pending' || w.status === 'processing' ? '还在生成，没有结果' : w.status === 'canceled' ? '取消了，没有结果' : '没有生成出来');
/** 失败原因（任务信息里 errorMessage 这类）；失败、取消的没写原因也说一声，还在生成的不放 */
const wkWhy = (w) => (w.error ? esc(w.error) : w.status === 'failed' || w.status === 'canceled' ? '<span class="wk-dim">（任务信息里没写原因）</span>' : '');

// 列表和卡片只在点播放时创建一个音频元素。滚动加载几百条作品也不会提前下载音频。
let wkActiveAudio = null;
const wkAudioTime = (s) => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
const wkTrackTitle = (w, m) => m.label || w.title || wkM(w.model);
const wkAudioHint = (m) => m.duration ? wkAudioTime(m.duration) : m.format?.toUpperCase() || '播放';
function wkPlayer(w, compact) {
  const tracks = w.media.filter((m) => m.type === 'audio');
  if (!tracks.length) return '';
  const m = tracks[0];
  const title = esc(wkTrackTitle(w, m));
  return `<div class="wk-audio" data-wk-audio="${esc(w.id)}" data-track="0">
    ${compact ? '' : `<button class="wk-atitle" data-wk-open="${esc(w.id)}" title="查看作品详情">${WK_ICON.audio}<b>${title}</b></button>`}
    <div class="wk-acontrols">
      <button class="wk-aplay" data-wk-play aria-label="播放 ${title}" title="播放">${WK_PLAY}</button>
      ${tracks.length > 1 ? `<button class="wk-anext" data-wk-next-track aria-label="切换到下一首" title="切换到下一首"><span>1/${tracks.length}</span>${chev(1)}</button>` : ''}
    </div>
    <input type="range" class="wk-aseek" min="0" max="100" step="0.1" value="0" aria-label="播放进度" disabled>
    <span class="wk-atime">${esc(wkAudioHint(m))}</span>
    ${compact ? '' : `<button class="wk-adetail" data-wk-open="${esc(w.id)}">查看详情${chev(1)}</button>`}
  </div>`;
}

function wkStopAudio() {
  if (!wkActiveAudio) return;
  const { audio, box, track } = wkActiveAudio;
  wkActiveAudio = null;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  audio.remove();
  wkAudioPaint(box, track);
}

function wkAudioPaint(box, track, audio = null) {
  const play = $('.wk-aplay', box);
  const seek = $('.wk-aseek', box);
  const time = $('.wk-atime', box);
  const playing = audio && !audio.paused && !audio.ended;
  const duration = Number.isFinite(audio?.duration) ? audio.duration : track.duration;
  const t = audio?.currentTime || 0;
  const error = Boolean(audio?.error);
  const label = error ? '重新播放' : playing ? '暂停' : '播放';
  if (play.title !== label) {
    play.innerHTML = playing ? WK_PAUSE : WK_PLAY;
    play.title = label;
    play.setAttribute('aria-label', label);
  }
  box.classList.toggle('playing', Boolean(playing));
  box.classList.toggle('unavailable', error);
  seek.disabled = !audio || error || !duration || !audio.readyState;
  seek.value = duration ? t / duration * 100 : 0;
  seek.style.setProperty('--played', `${seek.value}%`);
  const clock = duration ? `${wkAudioTime(t)} / ${wkAudioTime(duration)}` : wkAudioTime(t);
  seek.setAttribute('aria-valuetext', clock);
  time.textContent = error ? '无法播放 · 重试' : playing && audio.readyState < 3 ? '加载中…' : audio ? clock : wkAudioHint(track);
  time.title = error ? '音频可能已过期或暂时不可用，点播放重试' : '';
}

function wkToggleAudio(box, next) {
  const w = WKS.byId.get(box.dataset.wkAudio);
  const tracks = w?.media.filter((m) => m.type === 'audio');
  if (!tracks?.length) return;
  if (!next && wkActiveAudio?.box === box && !wkActiveAudio.audio.error) {
    const { audio } = wkActiveAudio;
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
    return;
  }
  wkStopAudio();
  const i = (Number(box.dataset.track) + (next ? 1 : 0)) % tracks.length;
  const track = tracks[i];
  box.dataset.track = String(i);
  if (next) {
    $('.wk-anext span', box).textContent = `${i + 1}/${tracks.length}`;
    const title = $('.wk-atitle b', box);
    if (title) title.textContent = wkTrackTitle(w, track);
  }
  const audio = document.createElement('audio');
  box.append(audio);
  wkActiveAudio = { audio, box, track };
  const paint = () => {
    if (wkActiveAudio?.audio === audio) wkAudioPaint(box, track, audio);
  };
  for (const name of ['play', 'playing', 'pause', 'timeupdate', 'loadedmetadata', 'waiting', 'ended', 'error']) audio.addEventListener(name, paint);
  audio.src = track.src;
  audio.play().catch(paint);
}

/** 一个作品一张卡，照站点后台 AI Tasks 的样子：上面 4:3 的图，下面谁生成的、提示词、四格信息，底边一行时间、“参数”、任务 ID，“参数”点开在下面展开 */
function wkTile(w) {
  const c = wkCover(w);
  const player = wkPlayer(w, false);
  const vids = w.media.filter((m) => m.type === 'video').length;
  const outs = w.media.filter((m) => m.role !== 'input').length; // 用户传的图不算结果
  const isModel = wkIs3d(w);
  // 3D：结果文件的格式（GLB、STL……），能转着看的在图上放个转圈的标记
  const file = w.media.find((m) => m.type === 'model' && m.role !== 'input');
  const canView = w.media.some(w3dCanView);
  const bad = wkBad(w);
  const badges = [
    bad && `<i class="wk-b wk-bad">${esc(wkStatusLabel(w.status))}</i>`,
    (w.kind === 'video' || vids) && w.duration && `<i class="wk-b">${WK_PLAY}${esc(wkSecs(w.duration))}</i>`,
    file && `<i class="wk-b">${esc(w3dFmt(file))}</i>`,
    c?.role === 'input' && `<i class="wk-b" data-wk-input>${c.type === 'model' ? '源模型' : '输入图'}</i>`,
    outs > 1 && `<i class="wk-b">×${outs}</i>`,
    !w.media.length && !bad && `<i class="wk-b">${isModel ? '没有文件' : '没有地址'}</i>`,
  ].filter(Boolean).join('');
  const empty = !w.media.length ? (bad ? wkNoOut(w) : isModel ? '这个任务没有生成文件' : '结果里没有能显示的地址') : esc(wkKind(w.kind));
  const why = bad && wkWhy(w);
  const inner = c ? wkImg(c, 'wk-img', wkAlts(w, c))
    : `<span class="wk-ph">${isModel ? WK_CUBE : ''}<small>${empty}</small>${w.note ? `<em class="wk-note">${esc(w.note)}</em>` : ''}</span>`;
  const first = w.media.find((m) => m.role !== 'input') || w.media[0];
  const det = wkDetBlocks(w);
  const ext = first ? `<a class="wk-ext" href="${esc(first.src)}" target="_blank" rel="noopener"${first.type === 'model' ? ' download' : ''} title="${first.type === 'model' ? '下载模型文件' : '新窗口打开原文件'}" aria-label="${first.type === 'model' ? '下载模型文件' : '新窗口打开原文件'}">${WK_EXT}</a>` : '';
  return `<article class="wk-w${bad ? ' wk-fail' : ''}" data-wk-id="${esc(w.id)}" data-kind="${esc(w.kind)}">
    <div class="wk-wm${isModel ? ' wk-3dbox' : ''}">
      ${player || `<button class="wk-wo" data-wk-open="${esc(w.id)}" aria-label="${canView ? '转着看 3D 模型，看完整提示词' : '看大图和完整提示词'}">${inner}${vids ? `<span class="wk-play">${WK_PLAY}</span>` : ''}${canView && !vids ? `<span class="wk-play wk-3dm" title="点开转着看">${W3D_ROTATE}</span>` : ''}</button>`}
      <span class="wk-bs">${badges}</span>
      <span class="wk-kb">${wkKindIcon(w.kind)}${esc(wkKind(w.kind))}</span>
      ${c && w.note ? `<em class="wk-note wk-note-on" title="这次的结果">${esc(w.note)}</em>` : ''}
      ${ext}
    </div>
    <div class="wk-wb">
      ${wkUser(w)}
      ${why ? `<div class="wk-wp wk-why"><p class="wk-lbl">${w.status === 'canceled' ? '取消原因' : '失败原因'}</p><p class="wk-pt"${w.error ? ` title="${esc(w.error)}"` : ''}>${why}</p></div>` : ''}
      <div class="wk-wp"><p class="wk-lbl">提示词</p><p class="wk-pt">${w.prompt ? esc(w.prompt) : '<span class="wk-dim">（没有提示词）</span>'}</p></div>
      ${wkFacts(w)}
    </div>
    <footer class="wk-wf">
      <div class="wk-wfr"><time>${WK_CLOCK}<span>${wkWhen(w.at)}</span></time>${det ? `<button class="wk-dbtn" data-wk-det aria-expanded="false" title="看任务的参数和返回">${WK_BRACES}参数</button>` : ''}<button class="wk-id" data-wk-copyid="${esc(w.id)}" title="任务 ID ${esc(w.id)}，点一下复制">${esc(w.id)}</button></div>
      ${det ? `<div class="wk-detp" hidden>${det}</div>` : ''}
    </footer>
  </article>`;
}

/** 列表的一行，照站点后台 AI Tasks 的表格：预览、时间、用户、积分（没有积分的站换成比例、清晰度）、类型、模型和服务商、提示词、任务 ID。
    状态不单开一列（成功的占多数）：没成功的在时间下面标一下，失败原因写在提示词下面。点这一行的空处也是看大图 */
function wkRow(w) {
  const c = wkCover(w);
  const player = wkPlayer(w, true);
  const isModel = wkIs3d(w);
  const vids = w.media.some((m) => m.type === 'video');
  const outs = w.media.filter((m) => m.role !== 'input').length;
  const file = w.media.find((m) => m.type === 'model' && m.role !== 'input');
  const inner = c ? wkImg(c, 'wk-mimg', wkAlts(w, c))
    : `<span class="wk-mph">${isModel ? WK_CUBE : esc(w.media.length ? wkKind(w.kind) : wkBad(w) ? wkStatusLabel(w.status) : '没有地址')}</span>`;
  const why = wkBad(w) && wkWhy(w);
  const sub = [(w.kind === 'video' || vids) && w.duration && wkSecs(w.duration), file && w3dFmt(file), c?.role === 'input' && (c.type === 'model' ? '封面是源模型' : '封面是输入图'), outs > 1 && `${outs} 个输出`].filter(Boolean).join(' · ');
  const dash = '<span class="wk-dim">—</span>';
  const cost = WKS.credits
    ? (Number.isFinite(w.credits) ? `<span class="wk-tc">${esc(String(w.credits))}</span>` : dash)
    : [w.ratio, w.resolution].filter(Boolean).map((v) => `<small title="${esc(v)}">${esc(v)}</small>`).join('') || dash;
  const by = [w.provider, w.scene].filter(Boolean).join(' · ');
  const ago = Date.now() - wkDate(w.at).getTime() < 864e5 ? `<small>${wkAgo(w.at)}</small>` : '';
  return `<tr class="wk-r${wkBad(w) ? ' wk-fail' : ''}" data-wk-id="${esc(w.id)}" data-kind="${esc(w.kind)}">
    <td><div class="wk-wm wk-rm${isModel ? ' wk-3dbox' : ''}">${player || `<button class="wk-wo" data-wk-open="${esc(w.id)}" aria-label="看大图和完整提示词">${inner}${vids ? `<span class="wk-play">${WK_PLAY}</span>` : ''}</button>`}</div></td>
    <td class="wk-tt"><b title="${esc(wkWhen(w.at))}">${wkTime(w.at)}</b>${ago}${wkBad(w) ? `<i class="wk-b wk-bad">${esc(wkStatusLabel(w.status))}</i>` : ''}</td>
    <td>${wkUser(w) || dash}</td>
    <td>${cost}</td>
    <td><span class="wk-tk">${wkKindIcon(w.kind)}${esc(wkKind(w.kind))}</span>${sub ? `<small title="${esc(sub)}">${esc(sub)}</small>` : ''}</td>
    <td class="wk-tm"><b title="${esc(w.model)}">${esc(wkM(w.model))}</b>${by ? `<small title="${esc(by)}">${esc(by)}</small>` : ''}</td>
    <td>${w.prompt ? `<p class="wk-tq">${esc(w.prompt)}</p>` : '<span class="wk-dim">（没有提示词）</span>'}${why ? `<p class="wk-terr"${w.error ? ` title="${esc(w.error)}"` : ''}>${why}</p>` : ''}</td>
    <td><button class="wk-id" data-wk-copyid="${esc(w.id)}" title="任务 ID ${esc(w.id)}，点一下复制">${esc(w.id)}</button></td>
  </tr>`;
}
/** 列表里一天一张表；列宽是定的，几天的表上下对得齐 */
function wkTable() {
  const cols = [['预览', 'p'], ['时间', 't'], ['用户', 'u'], [WKS.credits ? '积分' : '参数', 'n'], ['类型', 'k'], ['模型', 'm'], ['提示词', 'q'], ['任务 ID', 'i']];
  return `<div class="wk-tw"><table class="wk-tbl"><colgroup>${cols.map(([, c]) => `<col class="wk-c${c}">`).join('')}</colgroup><thead><tr>${cols.map(([h]) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody></tbody></table></div>`;
}
const wkItem = (w) => (WKS.view === 'list' ? wkRow(w) : wkTile(w));
/** 右上角的“卡片 / 列表” */
const wkViewSeg = () => `<div class="seg wk-view" role="group" aria-label="怎么排">${[['grid', '卡片'], ['list', '列表']].map(([v, label]) => `<button data-wk-view="${v}"${v === WKS.view ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`).join('')}</div>`;

/** 接着往后加：同一个任务分在两页的，并进已有的那个；换了一天就起一个新的分组 */
function wkAppend(items) {
  const body = $('.wk-body');
  for (const w of items) {
    const had = WKS.byId.get(w.id);
    if (had) {
      for (const m of w.media) if (!had.media.some((x) => x.src === m.src)) had.media.push(m);
      const tile = wkTileOf(w.id);
      if (tile) tile.outerHTML = wkItem(had);
      continue;
    }
    WKS.items.push(w);
    WKS.byId.set(w.id, w);
    const day = wkDay(w.at);
    if (day !== WKS.lastDay) {
      WKS.lastDay = day;
      const n = WKS.status === 'success' && !WKS.kind && !WKS.model && !WKS.user ? WKS.dayCounts?.get(day) : null;
      body.insertAdjacentHTML('beforeend', `<section class="wk-day" data-day="${day}"><h2 class="wk-dh">${wkDayLabel(day)}${n ? `<small title="这一天成功的作品数，往下翻会接着读">${tvN(gsInt(n))} 个</small>` : ''}</h2>${WKS.view === 'list' ? wkTable() : '<div class="wk-grid"></div>'}</section>`);
    }
    body.lastElementChild.querySelector('.wk-grid, .wk-tbl tbody').insertAdjacentHTML('beforeend', wkItem(w));
  }
  wkFilter();
}

/** 换卡片 / 列表：已读到的原样重排，不重新读；翻到下面换的，停在原来看到的那个作品 */
function wkSetView(v) {
  if (v === WKS.view) return;
  wkStopAudio();
  WKS.view = v;
  pref.set('jot.wkView', v);
  const body = $('.wk-body');
  // 顶上那条（站名、卡片 / 列表、刷新）宽窗口里是钉住的，挡着的那截不算看得到
  const head = Math.max(0, $('.wk .ts-top')?.getBoundingClientRect().bottom || 0);
  const below = $('.wk-bar')?.getBoundingClientRect().bottom < head;
  const anchor = below && [...body.querySelectorAll('[data-wk-id]')].find((el) => !el.closest('[hidden]') && el.getBoundingClientRect().bottom > head + 8);
  const y0 = anchor && Math.max(anchor.getBoundingClientRect().top, head + 8);
  $('.wk-view')?.replaceWith(Object.assign(document.createElement('div'), { innerHTML: wkViewSeg() }).firstElementChild);
  if (!WKS.items.length || !body.querySelector('.wk-day')) return;
  const items = WKS.items;
  body.innerHTML = '';
  WKS.items = [];
  WKS.byId = new Map();
  WKS.lastDay = null;
  wkAppend(items);
  const el = anchor && wkTileOf(anchor.dataset.wkId);
  if (el) scrollBy(0, el.getBoundingClientRect().top - y0);
}

function wkFilter() {
  const q = WKS.q.trim().toLowerCase();
  let shown = 0;
  $('.wk-body')?.querySelectorAll('.wk-day').forEach((sec) => {
    let n = 0;
    sec.querySelectorAll('[data-wk-id]').forEach((t) => {
      const w = WKS.byId.get(t.dataset.wkId);
      t.hidden = Boolean(q) && !`${w?.title || ''} ${w?.prompt || ''} ${w?.model || ''} ${w?.model ? wkM(w.model) : ''} ${w?.user?.name || ''} ${w?.user?.email || ''} ${w?.error || ''}`.toLowerCase().includes(q);
      if (t.hidden && wkActiveAudio && t.contains(wkActiveAudio.box)) wkStopAudio();
      if (!t.hidden) n++;
    });
    sec.hidden = n === 0;
    shown += n;
  });
  const none = $('.wk-none');
  if (q && !shown && !none) $('.wk-body').insertAdjacentHTML('afterbegin', '<div class="none wk-none">已读到的作品里没有对得上的提示词或用户，往下翻会接着读更早的</div>');
  if ((!q || shown) && none) none.remove();
}

function wkFoot() {
  const foot = $('.wk-foot');
  if (!foot) return;
  const n = WKS.items.length;
  foot.innerHTML = WKS.next
    ? `<button class="ts-btn wk-more" data-wk-more${WKS.loading ? ' disabled' : ''}>${WKS.loading ? '正在读取…' : '再读一页'}</button>`
    : n ? `<p class="pj-note">${WKS.user ? `${esc(WKS.user.name || WKS.user.email)} ` : ''}${WKS.day ? esc(wkDayLabel(WKS.day)) : `最近 ${WKS.user ? WK_USER_DAYS : WKS.data?.wall_days || 90} 天`}的${WKS.status !== 'success' ? `${WKS.kind ? wkKind(WKS.kind) : ''}${WKS.status === 'failed' ? '失败任务' : '任务'}` : WKS.kind ? wkKind(WKS.kind) : '作品'}${WKS.model ? `（${esc(wkM(WKS.model))}）` : ''}都在这里了，一共 ${gsInt(n)} 个。</p>${wkDayNext()}` : '';
  // 翻到底自动接着读
  WKS.io?.disconnect();
  const more = $('[data-wk-more]', foot);
  // 嵌在总表里时整页都“在眼前”，自动接着读会一直读下去，只留按钮
  if (more && !EMBED && 'IntersectionObserver' in window) {
    WKS.io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && wkMore(), { rootMargin: '600px 0px' });
    WKS.io.observe(more);
  }
}

async function wkMore() {
  if (WKS.loading || !WKS.next || !WKS.site) return;
  WKS.loading = true;
  wkFoot();
  const seq = WKS.seq;
  try {
    const d = await api(wkUrl(WKS.site, { before: WKS.next }));
    if (seq !== WKS.seq) return;
    WKS.next = d.next;
    wkAppend(d.items);
  } catch (e) {
    toast(`读不到更早的作品：${e.message}`);
  } finally {
    if (seq === WKS.seq) {
      WKS.loading = false;
      wkFoot();
    }
  }
}

async function wkSitesMenu(menu) {
  menu.innerHTML = '<div class="ts-mnote">正在读取…</div>';
  try {
    const d = await api(`/api/data?days=${dvDays()}`);
    menu.innerHTML = d.sites.map((s) => {
      const name = dmName(d, s.site);
      return `<a href="${wkHref(s.site)}"${s.site === WKS.site ? ' class="on"' : ''}>${dmIcon(name)}<span>${esc(name)}</span></a>`;
    }).join('') + '<hr><a class="ts-all" href="#/works">全部站点</a>';
    tvIconBind(menu);
  } catch (e) {
    menu.innerHTML = `<div class="ts-mnote">读不到：${esc(e.message)}</div>`;
  }
}

/** 换筛选：从第一页重新读 */
function wkRefilter() {
  WKS.items = [];
  WKS.next = null;
  renderWorksSite(WKS.site);
}

function wkBind() {
  const root = $('.wk');
  root.addEventListener('input', (ev) => {
    if (!ev.target.matches('.wk-aseek') || !wkActiveAudio?.box.contains(ev.target)) return;
    const { audio } = wkActiveAudio;
    if (Number.isFinite(audio.duration)) audio.currentTime = audio.duration * Number(ev.target.value) / 100;
  });
  root.addEventListener('click', (ev) => {
    const t = ev.target.closest('button, a');
    const player = ev.target.closest('[data-wk-audio]');
    if (player && !t?.hasAttribute('data-wk-open')) {
      if (t?.matches('[data-wk-play], [data-wk-next-track]')) wkToggleAudio(player, t.hasAttribute('data-wk-next-track'));
      return;
    }
    if (!t || !root.contains(t)) {
      // 列表里点一行的空处也看大图（拖着选字的时候不算）
      const row = !t && ev.target.closest('.wk-r');
      if (row && !String(getSelection?.() || '')) wkOpen(row.dataset.wkId);
      return;
    }
    if (t.dataset.wkOpen !== undefined) wkOpen(t.dataset.wkOpen);
    else if (t.dataset.wkCopyid !== undefined) wkCopy(t.dataset.wkCopyid, '任务 ID 复制好了');
    else if (t.dataset.wkDay !== undefined) wkSetDay(t.dataset.wkDay);
    else if (t.dataset.wkView !== undefined) wkSetView(t.dataset.wkView);
    else if (t.dataset.wkTop !== undefined) {
      // 热门模型里点一条：只看这个模型；点的是正在看的那个，换回全部模型
      WKS.model = WKS.model === t.dataset.wkTop ? '' : t.dataset.wkTop;
      wkRefilter();
    } else if (t.dataset.wkTopby !== undefined) {
      // 热门榜换着看模型 / 用户（记在本机）；用户要现数，第一次看时才读
      const by = t.dataset.wkTopby === 'user' ? 'user' : 'model';
      if (by === WKS.topBy) return;
      WKS.topBy = by;
      pref.set('jot.wkTopBy', by);
      if (by === 'user') wkTopGet('utop');
      else wkTopPaint();
    } else if (t.dataset.wkTopu !== undefined) {
      // 热门用户里点一条：只看这个人的（时间是榜上那段）；点的是正在看的那个，换回全部用户
      const email = t.dataset.wkTopu;
      const u = WKS.utop?.data?.users?.find((x) => x.email === email);
      WKS.user = WKS.user?.email === email ? null : { email, name: u?.name || null, avatar: u?.avatar || null };
      wkRefilter();
    } else if ('wkUserClear' in t.dataset) {
      WKS.user = null;
      wkRefilter();
    }
    else if ('wkDet' in t.dataset) {
      const card = t.closest('.wk-w');
      const panel = card?.querySelector('.wk-detp');
      if (!panel) return;
      panel.hidden = !panel.hidden;
      t.setAttribute('aria-expanded', String(!panel.hidden));
      card.classList.toggle('open', !panel.hidden);
    } else if (t.dataset.wkStatus !== undefined) {
      if (WKS.status === t.dataset.wkStatus) return;
      WKS.status = t.dataset.wkStatus;
      WKS.statusPicked = true;
      wkRefilter();
    } else if (t.dataset.wkKind !== undefined) {
      if (WKS.kind === t.dataset.wkKind) return;
      WKS.kind = t.dataset.wkKind;
      if (WKS.model && !(WKS.models || []).some((m) => m.model === WKS.model && (!WKS.kind || m.kind === WKS.kind))) WKS.model = '';
      wkRefilter();
    } else if ('wkMore' in t.dataset) wkMore();
    else if ('wkRefresh' in t.dataset) {
      t.disabled = true;
      renderWorksSite(WKS.site, { fresh: true }).finally(() => (t.disabled = false));
    } else if ('wkSites' in t.dataset) {
      const menu = $('[data-wk-menu]', root);
      const open = menu.hidden;
      tsCloseMenus();
      menu.hidden = !open;
      t.setAttribute('aria-expanded', String(open));
      if (open) wkSitesMenu(menu);
    }
  });
  // 指到视频的图上就放（静音、循环），移开换回封面
  root.addEventListener('mouseover', (ev) => {
    const box = ev.target.closest('.wk-wm');
    const btn = box?.querySelector('.wk-wo');
    if (!btn || btn.querySelector('video')) return;
    const v = WKS.byId.get(btn.dataset.wkOpen)?.media.find((m) => m.type === 'video');
    if (!v) return;
    btn.insertAdjacentHTML('afterbegin', `<video class="wk-hov" src="${esc(v.src)}" muted autoplay loop playsinline preload="auto"></video>`);
  });
  root.addEventListener('mouseout', (ev) => {
    const box = ev.target.closest('.wk-wm');
    if (!box || box.contains(ev.relatedTarget)) return;
    box.querySelector('video.wk-hov')?.remove();
  });
}

async function wkCopy(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast('复制不了，手动选中复制');
  }
}

// ---------- 大图 ----------

/** 点开先看哪个：3D 作品先看能转的模型（结果优先，其次源模型），别的从第一个看起 */
function wkStart(w) {
  const k = w.media.findIndex((m) => m.role !== 'input' && w3dCanView(m));
  if (k >= 0) return k;
  const j = w.media.findIndex(w3dCanView);
  return j >= 0 ? j : 0;
}

function wkOpen(id, i = null) {
  const w = WKS.byId.get(id);
  if (!w) return;
  const player = wkTileOf(id)?.querySelector('[data-wk-audio]');
  if (i === null && player) {
    const track = w.media.filter((m) => m.type === 'audio')[Number(player.dataset.track)];
    if (track) i = w.media.indexOf(track);
  }
  wkStopAudio();
  const back = WKS.lb?.back || document.activeElement;
  WKS.lb = { id, i: Math.min(i ?? wkStart(w), Math.max(0, w.media.length - 1)), back };
  let el = $('.wk-lb');
  if (!el) {
    document.body.insertAdjacentHTML('beforeend', '<div class="wk-lb" role="dialog" aria-modal="true" aria-label="作品"></div>');
    el = $('.wk-lb');
    el.addEventListener('click', wkLbClick);
    // 拖着转模型、松手落在暗处时也会触发 click：只有按下和松开都在暗处才关
    el.addEventListener('pointerdown', (ev) => (WKS.lbDown = ev.target));
  }
  wkLbPaint();
}

function wkLbPaint() {
  const el = $('.wk-lb');
  const w = WKS.lb && WKS.byId.get(WKS.lb.id);
  if (!el || !w) return;
  el.querySelector('audio,video')?.pause();
  const m = w.media[WKS.lb.i];
  const vis = WKS.items.filter((x) => !wkHiddenTile(x.id));
  const pos = vis.findIndex((x) => x.id === w.id);
  let stage;
  const isModel = wkIs3d(w);
  if (!m) stage = `<div class="wk-ph wk-big">${isModel ? WK_CUBE : ''}<small>${wkBad(w) ? wkNoOut(w) : isModel ? '这个任务没有生成文件' : '这个作品的结果里没找到能显示的地址'}${w.note ? `<br>${esc(w.note)}` : ''}</small></div>`;
  else if (m.type === 'video') stage = `<video class="wk-stage" src="${esc(m.src)}" controls autoplay loop playsinline></video>`;
  else if (m.type === 'audio') stage = `<div class="wk-listen">
    ${WK_ICON.audio}<b>${esc(wkTrackTitle(w, m))}</b>
    <span>${esc([m.format?.toUpperCase(), m.duration && wkAudioTime(m.duration)].filter(Boolean).join(' · '))}</span>
    <audio class="wk-stage" controls preload="none" src="${esc(m.src)}" aria-label="播放第 ${WKS.lb.i + 1} 首"></audio>
  </div>`;
  else if (m.type === 'model') {
    stage = w3dCanView(m) ? w3dStage(w, m)
      : `<div class="wk-ph wk-big">${WK_CUBE}<small>${esc(w3dFmt(m))} 文件 ${esc(m.name || '')}：这里转不了这种格式，点右边“下载”用 Blender 之类的软件打开${w.media.some(w3dCanView) ? '；下面的小格子里有能转着看的' : ''}</small></div>`;
  } else stage = `<img class="wk-stage" src="${esc(m.src)}" alt="">`;
  // 下面一排小格子：模型不放图，放方块和格式（源模型标“源”），一眼分得清哪个能转
  const cell = (x, i) => x.type === 'audio'
    ? `<span class="wk-atrack">${WK_ICON.audio}<b>${esc(x.label || `第 ${i + 1} 首`)}</b></span>`
    : (x.type === 'model'
    ? `<span class="wk-s3d">${WK_CUBE}<b>${x.role === 'input' ? '源 ' : ''}${esc(w3dFmt(x))}</b></span>`
    : x.thumb ? `<img src="${esc(x.thumb)}" alt="" loading="lazy">` : `<span>${esc(wkKind(x.type))}</span>`);
  const strip = w.media.length > 1 ? `<div class="wk-strip">${w.media.map((x, i) => `<button class="wk-sthumb${i === WKS.lb.i ? ' on' : ''}" data-wk-i="${i}" aria-label="第 ${i + 1} 个${x.type === 'model' ? `：${esc(w3dFmt(x))} 模型` : ''}">${cell(x, i)}</button>`).join('')}</div>` : '';
  const params = [w.ratio && `比例 ${esc(w.ratio)}`, w.duration && `时长 ${esc(wkSecs(w.duration))}`, w.resolution && `清晰度 ${esc(w.resolution)}`].filter(Boolean).join(' · ');
  const when = `${wkWhen(w.at)}（${wkAgo(w.at)}）`;
  // 没生成文件的任务（绑骨骼检查这类）：结果就是那几项，看的是源模型时在右栏写出来
  const outcome = m && w.note ? `<p class="pj-note">这次的结果：${esc(w.note)}</p>` : '';
  const role = outcome + (m?.type === 'model' ? w3dSideNote(m)
    : m?.role === 'input' ? '<p class="pj-note">这是用户传进来、拿来生成 3D 的原图，不是结果。</p>' : m?.role === 'preview' ? '<p class="pj-note">3D 模型渲染出来的预览图。</p>' : '');
  el.innerHTML = `<div class="wk-lbin">
    <div class="wk-lbmain">
      <button class="wk-nav prev" data-wk-step="-1" aria-label="上一个"${pos <= 0 ? ' disabled' : ''}>${chev(-1)}</button>
      <div class="wk-stagebox">${stage}</div>
      <button class="wk-nav next" data-wk-step="1" aria-label="下一个"${pos >= vis.length - 1 && !WKS.next ? ' disabled' : ''}>${chev(1)}</button>
      ${strip}
    </div>
    <aside class="wk-side">
      <div class="wk-sh"><b title="${esc(w.model)}">${esc(wkM(w.model))}</b><span class="wk-kind">${esc(wkKind(w.kind))}</span>${wkBad(w) ? `<i class="wk-b wk-bad">${esc(wkStatusLabel(w.status))}</i>` : ''}<button class="icon-btn wk-x" data-wk-close aria-label="关掉" title="关掉（Esc）"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button></div>
      <div class="wk-meta">${when}${params ? `<br>${params}` : ''}${w.media.length > 1 ? `<br>共 ${w.media.length} 个输出，这是第 ${WKS.lb.i + 1} 个` : ''}</div>
      ${wkUser(w)}
      ${wkBad(w) && wkWhy(w) ? `<h3>${w.status === 'canceled' ? '取消原因' : '失败原因'}</h3><div class="wk-prompt wk-whyb">${wkWhy(w)}</div>` : ''}
      ${role}
      <h3>提示词</h3>
      <div class="wk-prompt">${w.prompt ? esc(w.prompt) : '<span class="wk-dim">（没有提示词）</span>'}</div>
      ${w.prompt.length >= 2000 ? '<p class="pj-note">只取了前 2000 字。</p>' : ''}
      <div class="wk-acts">
        ${w.prompt ? '<button class="ts-btn" data-wk-copy>复制提示词</button>' : ''}
        ${m ? `<a class="ts-btn" href="${esc(m.src)}" target="_blank" rel="noopener"${m.type === 'model' ? ' download' : ''}>${m.type === 'model' ? '下载' : '新窗口打开原文件'}</a>` : ''}
      </div>
      ${wkFacts(w)}
      <div class="wk-sid">任务 ID <button class="wk-id" data-wk-copyid="${esc(w.id)}" title="点一下复制">${esc(w.id)}</button></div>
      ${wkDetail(w)}
      ${m?.host ? `<p class="pj-note">文件在 ${esc(m.host)}，经本机转过来。打不开多半是那边的临时地址过期了。</p>` : ''}
      <p class="pj-note wk-keys">← → 换一个作品 · Esc 关掉</p>
    </aside>
  </div>`;
  el.querySelectorAll('.wk-stage').forEach((img) => img.addEventListener('error', () => img.replaceWith(Object.assign(document.createElement('div'), { className: 'wk-ph wk-big', innerHTML: '<small>打不开：原文件可能已经过期或删掉了</small>' }))));
  // 3D：停一下再去下模型，按住方向键快翻时不用每个都下
  clearTimeout(WKS.mountTimer);
  const box3d = $('[data-w3d]', el);
  if (box3d) WKS.mountTimer = setTimeout(() => w3dMount(box3d, m), 180);
  $('[data-wk-close]', el)?.focus({ preventScroll: true });
  document.documentElement.classList.add('wk-lock');
  // 快翻到已读到的最后几个时，接着往后读
  if (pos >= vis.length - 3) wkMore();
}

/** 作品墙上的那一个：卡片或列表的一行 */
const wkTileOf = (id) => $(`.wk-body [data-wk-id="${CSS.escape(id)}"]`);
/** 被搜索筛掉的（格子或整天藏着）翻大图时跳过 */
const wkHiddenTile = (id) => {
  const t = wkTileOf(id);
  return !t || Boolean(t.closest('[hidden]'));
};

function wkStep(dir) {
  const vis = WKS.items.filter((x) => !wkHiddenTile(x.id));
  const pos = vis.findIndex((x) => x.id === WKS.lb?.id);
  const next = vis[pos + dir];
  if (!next) {
    if (dir > 0 && WKS.next) toast('正在读更早的作品，稍等再按');
    return;
  }
  WKS.lb = { ...WKS.lb, id: next.id, i: wkStart(next) };
  wkLbPaint();
  wkTileOf(next.id)?.scrollIntoView({ block: 'nearest' });
}

function wkClose() {
  wkStopAudio();
  const el = $('.wk-lb');
  if (!el) return;
  el.querySelector('audio,video')?.pause();
  const back = WKS.lb?.back;
  el.remove();
  WKS.lb = null;
  document.documentElement.classList.remove('wk-lock');
  if (back?.isConnected) back.focus({ preventScroll: true });
}

async function wkLbClick(ev) {
  const t = ev.target.closest('button, a');
  if (!t) {
    // 点在图外面的暗处就关（按下也得在暗处：拖着转模型时松手落到暗处不算）
    const bg = (x) => x?.classList?.contains('wk-lb') || x?.classList?.contains('wk-stagebox');
    if (bg(ev.target) && bg(WKS.lbDown)) wkClose();
    return;
  }
  if ('wkClose' in t.dataset) wkClose();
  else if (t.dataset.wkStep) wkStep(Number(t.dataset.wkStep));
  else if (t.dataset.wkI !== undefined) {
    const playing = $('.wk-lb audio')?.paused === false;
    WKS.lb.i = Number(t.dataset.wkI);
    wkLbPaint();
    if (playing) $('.wk-lb audio')?.play().catch(() => {});
  } else if ('wkCopy' in t.dataset) wkCopy(WKS.byId.get(WKS.lb.id).prompt, '提示词复制好了');
  else if (t.dataset.wkCopyid !== undefined) wkCopy(t.dataset.wkCopyid, '任务 ID 复制好了');
}

document.addEventListener('keydown', (ev) => {
  if (!WKS.lb || !$('.wk-lb')) return;
  if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopImmediatePropagation();
    wkClose();
  } else if ((ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') && !ev.target.matches?.('input, textarea, select, video, audio')) {
    // 拦在这里：焦点在 3D 查看器上时它也认方向键（拿来转），不让它再转一下
    ev.preventDefault();
    ev.stopImmediatePropagation();
    wkStep(ev.key === 'ArrowLeft' ? -1 : 1);
  }
}, true);
window.addEventListener('hashchange', () => wkClose());
