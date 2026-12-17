// 站点全景：#/pano/<域名>（站点总表 #/site/<域名> 最上面那块就是它，见 hub.js）。一个站在业务库、Plausible、GA4、GSC、Bing、外链、客服邮件、项目各处的数收成一页，能画的都画成图：
// 1. 这一周：六格核心数。大数是这 7 天，旁边是和前 7 天比的涨跌，小柱是 14 天里每天的数（浅的前 7 天，深的这 7 天）
// 2. 要留意：这周的简报和疑点（页面自己读，不调模型）
// 3. 访客流向：每个来源一条带子，从访客流到注册、生成过，粗细按人数；付过钱的人画成点，细线连回来源
// 4. AI 渠道画成一条链（从 AI 点进来 → 注册 → 付钱），Google 和 Bing 并排比
// 5. 外链、客服、项目三张小卡；页面体检；最下面收着各处的原数（每节三四个数加一句话），点开才看
// 顶上一排是跳到各块的按钮（不能用 <a href="#x">：地址的 # 是路由）。没接的不占地方，最后一行写明没接什么、为什么。

const PV = { domain: null, data: null, seq: 0, brief: null, doubts: null, check: null, extra: [], lanes: null, ro: null, raw: false };
const PV_FOLD = new Set(['none']);
// 来源分几类上色（颜色在 panorama.css）：AI、搜索、直接访问各一种颜色，别的是灰的
const PV_KIND = { ai: 'AI 对话', search: '搜索引擎', direct: '直接访问', other: '其他网站', rest: '零散来源', unknown: '没记到来源' };
const PV_ORDER = ['ai', 'search', 'direct', 'other', 'rest', 'unknown'];
const pvFmt = (v) => Number(v || 0).toLocaleString('en-US');
const pvPct = (x) => (x === null || x === undefined || !Number.isFinite(x) ? '–' : `${(x * 100).toFixed(x >= 0.1 ? 0 : x >= 0.01 ? 1 : 2)}%`);
const pvMD = (d) => (/^\d{4}-\d{2}-\d{2}/.test(d || '') ? gsMD(d) : d || '');
const pvWin = (s) => String(s?.window || '').replace(/（.*$/, '');

/** 一个数怎么写：人数次数、金额跟着“隐藏人数”藏起来，比例、名次、时长照写 */
function pvVal(n) {
  const v = n?.value;
  if (v === null || v === undefined) return '–';
  if (n.kind === 'pct') return gsPctStr(v);
  if (n.kind === 'pos') return v.toFixed(1);
  if (n.kind === 'sec') return tvDur(v);
  if (n.kind === 'usd') return tvN(dmUsd(v));
  return tvN(gsBig(Math.round(v)));
}
const pvDelta = (n) => (!n || n.prev === null || n.prev === undefined ? '' : gsDelta({ pct: n.kind === 'pct', pos: n.kind === 'pos', inv: n.better === 'down' }, n.value, n.prev));
/** 节里的一个数：按标签找，“成功率（估）”这种带括号的也认 */
const pvNum = (s, label) => s?.nums?.find((n) => n.label === label || n.label.startsWith(`${label}（`)) || null;
const pvGet = (key) => PV.data?.sections.find((s) => s.key === key) || null;

function pvShell(domain) {
  return `<div class="pv" data-domain="${esc(domain)}">
    <a class="ts-home" href="#/site/${encodeURIComponent(domain)}" title="回到这个站的总表">${DM_MARK}<span><b>jr-agent</b><small>${chev(-1)}总表</small></span></a>
    <header class="ts-top">
      <div class="ts-who">
        <span class="ts-site pv-site">${tvIcon(domain)}<b>${esc(domain)}</b></span>
        <h1 class="dm-h">站点全景</h1>
        <span class="dm-sub pv-sub"></span>
      </div>
      <div class="ts-ctrl">${tvHideBtn()}<button class="ts-btn" data-pv-refresh>刷新</button></div>
      <nav class="pv-nav" aria-label="跳到"></nav>
    </header>
    <div class="dm-body pv-body"><div class="ts-wait">正在读取这个站在各处的数…</div></div>
    <div class="pv-tip" role="tooltip" hidden></div>
  </div>`;
}

async function renderSitePanorama(domain, { fresh = false } = {}) {
  state.route = { name: 'pano', arg: domain };
  setTab('overview');
  const seq = ++PV.seq;
  if ($('.pv')?.dataset.domain !== domain) {
    PV.domain = domain;
    PV.data = null;
    PV.brief = null;
    PV.doubts = null;
    PV.check = null;
    PV.extra = [];
    PV.lanes = null;
    PV.raw = false;
    view.innerHTML = pvShell(domain);
    tvIconBind();
    pvBind();
    scrollTo({ top: 0 });
  } else $('.pv-body')?.classList.add('busy');
  let p;
  try {
    p = await api(`/api/site/panorama?domain=${encodeURIComponent(domain)}${fresh ? '&fresh=1' : ''}`);
  } catch (e) {
    if (seq === PV.seq && state.route?.name === 'pano' && state.route.arg === domain) {
      const body = $('.pv-body');
      body.classList.remove('busy');
      body.innerHTML = `<div class="empty"><b>读不到这个站</b>${esc(e.message)}</div>`;
    }
    return;
  }
  if (seq !== PV.seq || state.route?.name !== 'pano' || state.route.arg !== domain) return;
  PV.data = p;
  pvPaint();
  pvWatchLoad(p, { fresh });
  pvCheckLoad(p, { fresh });
}

function pvPaint() {
  const p = PV.data;
  const root = $('.pv');
  if (!p || !root) return;
  // 标签（模板、支付、语言、品类）：档案没写支付、品类的，这里不猜，jot sites 给建议
  const t = p.tags;
  const tagTip = t ? [t.locales?.length ? `语言：${t.locales.join(' ')}${t.locales_from === 'code' ? '（照代码读的）' : ''}` : '', t.payment ? '' : '支付没写进站点档案（jot sites 看建议）'].filter(Boolean).join('\n') : '';
  $('.pv-sub', root).innerHTML = [
    p.status === 'paused' ? '<span class="pv-paused">暂停了</span>' : '',
    p.tag_line?.length && `<span class="pv-tags"${tagTip ? ` title="${esc(tagTip)}"` : ''}>${p.tag_line.map((x) => `<i>${esc(x)}</i>`).join('')}</span>`,
    p.site && `业务库 <a href="#/data/${encodeURIComponent(p.site)}">${esc(p.site)}</a>`,
    p.project && `项目 <a href="${pjHref(p.project)}">${esc(p.project)}</a>`,
    p.aliases?.length && `旧域名 ${p.aliases.map(esc).join('、')}`,
    p.domain && `<a href="#/audit/${encodeURIComponent(p.domain)}" title="照清单逐项核对这个站：能不能打开、法务页和邮箱、收录、统计">审查清单</a>`,
    esc(dvAge(p.fetched_at)),
  ].filter(Boolean).join(' · ');
  const shown = p.sections.filter((s) => !PV_FOLD.has(s.status));
  const folded = p.sections.filter((s) => PV_FOLD.has(s.status));
  const live = (k) => shown.find((s) => s.key === k) || null;
  const tiles = pvTiles();
  const hasFlow = Boolean(p.flow);
  const watch = Boolean(p.site);
  const ai = live('ai');
  const search = [live('gsc'), live('bing')].filter(Boolean);
  const ops = ['links', 'mail', 'project'].map(live).filter(Boolean);
  const nav = [
    tiles.length && ['pulse', '这一周'],
    watch && ['watch', '要留意'],
    hasFlow && ['flow', '流向'],
    ai && ['ai', 'AI 渠道'],
    search.length && ['search', '搜索'],
    ops.length && ['ops', ops.map((s) => s.title).join('、')],
    ['check', '页面体检'],
    shown.length && ['raw', '各处原数'],
  ].filter(Boolean);
  $('.pv-nav', root).innerHTML = nav.map(([k, l]) => `<button type="button" data-pv-go="${k}">${esc(l)}</button>`).join('');
  const body = $('.pv-body', root);
  body.classList.remove('busy');
  body.innerHTML = `
    ${tiles.length ? `<section class="pv-pulse" data-pv-sec="pulse">
      <div class="pv-ph"><h3>这一周</h3><span>大数是最近 7 天，和前 7 天比；小柱是每天，浅的是前 7 天。各格的日子不一样，鼠标停在格子上看</span></div>
      <div class="pv-tiles" style="--n:${Math.min(6, tiles.length)}">${tiles.map(pvTile).join('')}</div>
    </section>` : ''}
    ${watch ? '<section class="ts-card dm-sec pv-watch" data-pv-sec="watch"></section>' : ''}
    ${hasFlow ? '<section class="ts-card dm-sec pv-sk" data-pv-sec="flow"></section>' : ''}
    ${ai || search.length ? `<div class="pv-duo">${ai ? pvAiCard(ai) : ''}${search.length ? pvSearchCard(live('gsc'), live('bing')) : ''}</div>` : ''}
    ${ops.length ? `<div class="pv-ops" data-pv-sec="ops">${ops.map(pvOpCard).join('')}</div>` : ''}
    <section class="ts-card dm-sec pv-check" data-pv-sec="check"></section>
    ${shown.length ? `<details class="pv-raw" data-pv-sec="raw"${PV.raw ? ' open' : ''}>
      <summary>各处的原数<small>每节三四个数和一句话：活跃用户、访问、停留、GA4、点击率这些上面没画的都在这里</small></summary>
      <div class="pv-grid">${shown.map((s) => pvCard(s, false)).join('')}</div>
    </details>` : ''}
    ${folded.length ? `<p class="pv-none"><b>没接的</b>${folded.map((s) => `<span>${esc(s.title)}：${esc(s.why)}</span>`).join('')}</p>` : ''}
    <p class="pj-note dm-foot">每块用自己数据源的日子：业务库按 UTC 分天，Plausible、GA4 按站点时区，GSC 用补完数的 7 天（最后两三天还在补），Bing 用归档里最新的 7 天；涨跌都是和紧挨着的前一段比。图和句子都是代码照这些数画的，不调模型；“要留意”里的简报要在数据页点“生成”才有。</p>`;
  if (hasFlow) pvFlow();
  if (watch) pvWatch();
  pvCheck();
}

// ---------- 这一周：六格核心数 ----------

function pvTiles() {
  const ok = (s) => s?.status === 'ok';
  const tr = pvGet('traffic');
  const biz = pvGet('biz');
  const money = pvGet('money');
  const gsc = pvGet('gsc');
  const bing = pvGet('bing');
  const ga4 = pvGet('ga4');
  const out = [];
  const err = (s, label) => s?.status === 'error' && out.push({ label, err: s.why });
  if (ok(tr)) out.push({ label: '访客', src: 'Plausible', s: tr, n: pvNum(tr, '访客'), spark: tr.viz?.visitors, sub: [`跳出 ${pvVal(pvNum(tr, '跳出率'))}`, `停留 ${pvVal(pvNum(tr, '平均停留'))}`, ok(ga4) && `GA4 活跃 ${pvVal(pvNum(ga4, '活跃用户'))}`] });
  else err(tr, '访客');
  if (ok(biz)) {
    const rate = pvNum(biz, '成功率');
    out.push({ label: '注册', s: biz, n: pvNum(biz, '注册'), spark: biz.viz?.signups, sub: [`日均活跃 ${pvVal(pvNum(biz, '活跃用户'))}`] });
    out.push({ label: '成功生成', s: biz, n: pvNum(biz, '成功生成'), spark: biz.viz?.generations, sub: [rate && `成功率 ${pvVal(rate)}`] });
  } else err(biz, '注册和生成');
  if (ok(money)) {
    const py = money.viz?.payers;
    out.push({ label: '已付订单', s: money, n: pvNum(money, '已付订单'), spark: money.viz?.paid, sub: [py && `新用户付 ${tvN(dmUsd(py.revenue_cents))}`, py && `${tvN(pvFmt(py.count))} 人`] });
  } else err(money, '已付订单');
  if (ok(gsc)) out.push({ label: 'Google 点击', src: 'GSC', s: gsc, n: pvNum(gsc, '点击'), spark: gsc.viz?.clicks, sub: [`展示 ${pvVal(pvNum(gsc, '展示'))}`, `排名 ${pvVal(pvNum(gsc, '平均排名'))}`] });
  else err(gsc, 'Google 点击');
  if (ok(bing)) {
    // Bing 归档是按周的，没有每天的数：画两根柱，前 7 天和这 7 天
    const n = pvNum(bing, '点击');
    out.push({ label: 'Bing 点击', src: 'Bing', s: bing, n, spark: n?.prev !== null && n?.prev !== undefined ? { days: ['前 7 天', '这 7 天'], cur: 1, values: [n.prev, n.value] } : null, sub: [`展示 ${pvVal(pvNum(bing, '展示'))}`] });
  } else err(bing, 'Bing 点击');
  return out;
}

function pvTile(t) {
  if (t.err) return `<div class="pv-k pv-k-err"><span class="pv-kl">${esc(t.label)}</span><span class="pv-ks">读不到：${esc(t.err)}</span></div>`;
  return `<a class="pv-k" href="${esc(t.s.href || '#')}">
    <span class="pv-kl" title="${esc(`${t.s.window}，和前 7 天比。点开看${t.s.title}`)}">${esc(t.label)}${t.src ? `<small>${esc(t.src)}</small>` : ''}</span>
    <span class="pv-kv"><b>${pvVal(t.n)}</b>${pvDelta(t.n)}</span>
    ${pvSpark(t.spark)}
    <span class="pv-ks">${t.sub.filter(Boolean).join('<i>·</i>')}</span>
  </a>`;
}

/** 小柱图：每天一根，前一段浅、这一段深；停在柱子上看那天的数 */
function pvSpark(sr) {
  if (!sr?.values?.length) return '<span class="pv-sp pv-sp-none"></span>';
  const vals = sr.values;
  const n = vals.length;
  const max = Math.max(...vals, 1);
  const W = 140;
  const H = 34;
  const gap = n > 2 ? 2 : 36;
  const bw = (W - gap * (n - 1)) / n;
  const bars = vals.map((v, i) => {
    const h = v > 0 ? Math.max(1.5, (v / max) * H) : 0.8;
    const x = i * (bw + gap);
    const cur = i >= n - sr.cur;
    const d = sr.days[i];
    const tip = /^\d{4}-/.test(d) ? `${gsMD(d)} ${gsWeek(d)}${cur ? '' : '（前 7 天）'}` : d;
    return `<g data-tip="${esc(tip)}" data-tip-cnt="${pvFmt(v)}"><rect class="pv-sp-hit" x="${(x - gap / 2).toFixed(2)}" y="0" width="${(bw + gap).toFixed(2)}" height="${H}"/><rect class="pv-sp-b${cur ? ' cur' : ''}" x="${x.toFixed(2)}" y="${(H - h).toFixed(2)}" width="${bw.toFixed(2)}" height="${h.toFixed(2)}"/></g>`;
  }).join('');
  const ends = /^\d{4}-/.test(sr.days[0]) ? `<span class="pv-spx"><i>${pvMD(sr.days[0])}</i><i>${pvMD(sr.days.at(-1))}</i></span>` : `<span class="pv-spx"><i>前 7 天</i><i>这 7 天</i></span>`;
  return `<span class="pv-spw${n === 2 ? ' two' : ''}"><svg class="pv-sp" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>${ends}</span>`;
}

// ---------- 访客流向：来源 → 访客 → 注册 → 生成过 → 付过钱 ----------

function pvSum(name, rows) {
  const out = { name, kind: 'rest', members: rows, bounce_rate: null };
  for (const k of ['visitors', 'visits', 'engaged', 'signups', 'generators', 'payers', 'paid_orders', 'revenue_cents']) out[k] = rows.reduce((a, r) => a + (r[k] || 0), 0);
  return out;
}

/** 挑几条带子：访客多的几个来源各一条，付过钱的也单列，其余并成“其他 N 个来源”；没记到来源的注册放最后。按类排，同类按人数 */
function pvLanes(f) {
  const tr = !f.traffic?.error;
  const score = (r) => (tr ? r.visitors : r.signups);
  const kind = (r) => r.kind || 'other';
  const unknown = f.rows.find((r) => kind(r) === 'unknown' && r.signups > 0);
  const named = f.rows.filter((r) => kind(r) !== 'unknown' && (r.visitors > 0 || r.signups > 0));
  const sorted = [...named].sort((a, b) => score(b) - score(a) || b.signups - a.signups || b.revenue_cents - a.revenue_cents);
  const all = sorted.reduce((a, r) => a + score(r), 0);
  const lanes = sorted.filter((r, i) => i < 6 && score(r) > 0 && (i < 3 || score(r) >= all * 0.02));
  for (const r of sorted) if (!lanes.includes(r) && r.payers > 0 && lanes.length < 8) lanes.push(r);
  const rest = sorted.filter((r) => !lanes.includes(r));
  const out = lanes.map((r) => ({ ...r, kind: kind(r) }));
  if (rest.length === 1) out.push({ ...rest[0], kind: kind(rest[0]) });
  else if (rest.length) out.push(pvSum(`其他 ${rest.length} 个来源`, rest));
  if (unknown) out.push({ ...unknown, name: '没记到来源', kind: 'unknown' });
  const ord = (k) => PV_ORDER.indexOf(k);
  return out.sort((a, b) => ord(a.kind) - ord(b.kind) || score(b) - score(a));
}

function pvFlow() {
  const el = $('[data-pv-sec="flow"]');
  const f = PV.data?.flow;
  if (!el || !f) return;
  const head = (sub) => `<div class="ts-ph"><h3>访客流向${sub ? `<b>${sub}</b>` : ''}</h3><span class="pv-lg"></span></div>`;
  if (f.error) {
    el.innerHTML = `${head('')}<div class="ts-empty">读不到：${esc(f.error)}</div>`;
    return;
  }
  const tr = !f.traffic?.error;
  const su = !f.signups?.error;
  if (!tr && !su) {
    el.remove();
    $('[data-pv-go="flow"]')?.remove();
    return;
  }
  const lanes = pvLanes(f);
  PV.lanes = lanes;
  const kinds = PV_ORDER.filter((k) => lanes.some((l) => l.kind === k));
  const legend = kinds.map((k) => `<span><i class="pv-sw k-${k}"></i>${PV_KIND[k]}</span>`).join('');
  const back = (f.returns || []).filter((r) => r.visitors > 0);
  const win = tr ? `${pvMD(f.traffic.from)} – ${pvMD(f.traffic.to)}` : su ? `${pvMD(f.signups.since)} 起注册的人` : '';
  const how = [
    tr && `访客是 ${pvMD(f.traffic.from)}–${pvMD(f.traffic.to)}（${esc(f.traffic.timezone || 'UTC')}）Plausible 记的`,
    su && `注册、生成过、付过钱是 ${pvMD(f.signups.since)} 起注册的人（UTC，站点库），付钱不限时间`,
    !su && esc(f.signups?.missing ? '这个站没装注册来源，只能看访客从哪来' : `注册来源读不到：${f.signups?.error || ''}`),
    !tr && esc(`Plausible 读不到：${f.traffic?.error || ''}`),
    back.length && `已减掉登录、付款跳回来的访问（${back.map((r) => `${esc(r.name)} ${tvN(pvFmt(r.visitors))}`).join('、')}）`,
    tr && su && '注册的来源按 Plausible 的叫法对上，同一个来源两边相除只当大概',
  ].filter(Boolean).join('；');
  const rows = [...f.rows].filter((r) => r.visitors || r.signups).sort((a, b) => b.visitors - a.visitors || b.signups - a.signups);
  const cell = (v) => `<td class="n">${v ? tvN(pvFmt(v)) : '<span class="pv-dim">0</span>'}</td>`;
  const table = `<details class="pv-skd"><summary>每个来源的数（${rows.length} 个）</summary><div class="dm-scroll"><table class="dm-t pv-skt">
    <thead><tr><th>来源</th>${tr ? '<th class="n">访客</th><th class="n">跳出率</th>' : ''}${su ? '<th class="n">注册</th><th class="n">生成过</th><th class="n">付过钱</th><th class="n">金额</th>' : ''}</tr></thead>
    <tbody>${rows.map((r) => `<tr><td><i class="pv-sw k-${r.kind || 'other'}"></i>${esc(r.name)}</td>${tr ? `${cell(r.visitors)}<td class="n">${r.bounce_rate === null || r.bounce_rate === undefined ? '–' : pvPct(r.bounce_rate)}</td>` : ''}${su ? `${cell(r.signups)}${cell(r.generators)}${cell(r.payers)}<td class="n">${r.revenue_cents ? tvN(dmUsd(r.revenue_cents)) : '<span class="pv-dim">–</span>'}</td>` : ''}</tr>`).join('')}</tbody>
  </table></div></details>`;
  el.innerHTML = `${head(win)}
    <p class="pv-sk-sub">${su ? '每个来源一条带子，粗细按人数，从左往右看人走到哪一步；付过钱的一人一个点。鼠标停在带子上看这个来源的数' : '这个站没装注册来源，只能看访客从哪来：每个来源一条，长短按人数'}</p>
    <div class="pv-skw"></div>
    <p class="pv-sk-how">${how}。<a href="#/data/${encodeURIComponent(PV.data.site)}">数据页</a>有同一份流向和注册来源的明细。</p>
    ${table}`;
  $('.pv-lg', el).innerHTML = legend;
  PV.ro?.disconnect();
  const wrap = $('.pv-skw', el);
  if (lanes.length && tr && !su) wrap.innerHTML = pvSourceBars(lanes);
  else {
    pvSankey();
    if (window.ResizeObserver) {
      PV.ro = new ResizeObserver(() => requestAnimationFrame(pvSankey));
      PV.ro.observe(wrap);
    }
  }
}

/** 只有访客、没有注册来源的站：画成横条，每个来源占多少 */
function pvSourceBars(lanes) {
  const max = Math.max(1, ...lanes.map((l) => l.visitors));
  const all = lanes.reduce((a, l) => a + l.visitors, 0);
  return `<div class="pv-sbars">${lanes.map((l, i) => `<div class="pv-sbar" data-lane="${i}"><span><i class="pv-sw k-${l.kind}"></i>${esc(l.name)}</span><span class="pv-sbt"><i class="k-${l.kind}" style="width:${((l.visitors / max) * 100).toFixed(1)}%"></i></span><b>${tvN(pvFmt(l.visitors))}</b><small>${pvPct(all ? l.visitors / all : null)}</small></div>`).join('')}</div>`;
}

/** 名字太长就截断（SVG 的字不会自己省略）：中文按一个字宽，英文数字按半个多 */
function pvClip(s, px, size = 12.5) {
  let w = 0;
  let out = '';
  for (const ch of String(s)) {
    w += /[⺀-￿]/.test(ch) ? size : size * 0.58;
    if (w > px) return `${out}…`;
    out += ch;
  }
  return out;
}

/** 画流向图：按格子的实际宽度画，字不跟着缩放；窗口变宽变窄时重画 */
function pvSankey() {
  const wrap = $('.pv-skw');
  const f = PV.data?.flow;
  const lanes = PV.lanes;
  if (!wrap || !f || !lanes) return;
  const W = Math.max(680, Math.round(wrap.clientWidth));
  if (wrap.dataset.w === String(W)) return;
  wrap.dataset.w = String(W);
  const tr = !f.traffic?.error;
  const su = !f.signups?.error;
  const stages = [tr && ['visitors', '访客'], su && ['signups', '注册'], su && ['generators', '生成过']].filter(Boolean);
  const wide = W >= 900;
  const padL = wide ? 210 : 172;
  const endW = su ? (wide ? 310 : 260) : 24;
  const top = 64;
  const H = Math.max(220, Math.min(320, lanes.length * 48));
  const gap = 6;
  const bw = 12;
  const span = W - padL - endW - bw;
  const xs = stages.map((_, i) => padL + (stages.length > 1 ? (i * span) / (stages.length - 1) : 0));
  const r1 = (v) => Math.round(v * 10) / 10;
  // 比例尺：每一列都要放得下（人数加上带子之间的缝）
  const scale = Math.min(...stages.map(([k]) => {
    const vals = lanes.map((l) => l[k] || 0).filter((v) => v > 0);
    const sum = vals.reduce((a, b) => a + b, 0);
    return sum ? (H - gap * Math.max(0, vals.length - 1)) / sum : Infinity;
  }));
  const pos = stages.map(([k]) => {
    const hs = lanes.map((l) => (l[k] > 0 ? Math.max(2, l[k] * scale) : 0));
    const nz = hs.filter((h) => h > 0).length;
    const colH = hs.reduce((a, b) => a + b, 0) + gap * Math.max(0, nz - 1);
    let y = top + Math.max(0, (H - colH) / 2);
    return hs.map((h) => {
      const s = { y0: r1(y), y1: r1(y + h) };
      if (h > 0) y += h + gap;
      return s;
    });
  });
  const parts = [];
  const first = stages[0][0];
  // 带子：相邻两列之间，同一个来源连起来；下一列是 0 的收成一个尖
  for (let i = 0; i < stages.length - 1; i++) {
    const x0 = xs[i] + bw;
    const x1 = xs[i + 1];
    const c = r1((x0 + x1) / 2);
    lanes.forEach((l, li) => {
      if (!(l[stages[i][0]] > 0)) return;
      const a = pos[i][li];
      const b = pos[i + 1][li];
      parts.push(`<path class="pv-rb k-${l.kind}" data-lane="${li}" d="M${x0},${a.y0}C${c},${a.y0} ${c},${b.y0} ${x1},${b.y0}L${x1},${b.y1}C${c},${b.y1} ${c},${a.y1} ${x0},${a.y1}Z"/>`);
    });
  }
  // 每一列的块，和够高的块旁边的数（第一列的数写在左边的名字旁）
  stages.forEach(([k], i) => lanes.forEach((l, li) => {
    const s = pos[i][li];
    const h = s.y1 - s.y0;
    if (h <= 0) return;
    parts.push(`<rect class="pv-sg k-${l.kind}" data-lane="${li}" x="${r1(xs[i])}" y="${s.y0}" width="${bw}" height="${r1(h)}" rx="${h >= 5 ? 2 : 0}"/>`);
    if (i > 0 && h >= 15 && l[first] > 0) parts.push(`<text class="pv-sv cnt" data-lane="${li}" x="${r1(xs[i] + bw + 6)}" y="${r1((s.y0 + s.y1) / 2 + 4)}">${pvFmt(l[k])}</text>`);
  }));
  // 列头：哪一步、一共多少人；两列之间是这一步走过去的比例
  const chip = (cx, text, tip) => {
    const w = text.length * 7 + 18;
    return `<g class="pv-cv" data-tip="${esc(tip)}"><rect x="${r1(cx - w / 2)}" y="19" width="${w}" height="20" rx="10"/><text x="${r1(cx)}" y="33" text-anchor="middle">${esc(text)}</text></g>`;
  };
  stages.forEach(([k, name], i) => {
    const cx = r1(xs[i] + bw / 2);
    parts.push(`<text class="pv-sh" x="${cx}" y="14" text-anchor="middle">${name}</text><text class="pv-sn cnt" x="${cx}" y="46" text-anchor="middle">${pvFmt(f.total[k])}</text>`);
    if (i < stages.length - 1) {
      const [k2, name2] = stages[i + 1];
      const r = f.total[k] ? f.total[k2] / f.total[k] : null;
      const cross = k === 'visitors';
      if (r !== null) parts.push(chip((xs[i] + bw + xs[i + 1]) / 2, `${cross ? '约 ' : ''}${pvPct(r)} →`, `${name2} ÷ ${name}${cross ? '。注册来自站点库（UTC），访客来自 Plausible，两边不是一份数，只当大概' : ''}`));
    }
  });
  // 左边：来源的名字和第一列的人数；挤在一起的往下错开，用细线连到自己的块
  const want = lanes.map((l, li) => (l[first] > 0 ? { li, y: (pos[0][li].y0 + pos[0][li].y1) / 2 } : null)).filter(Boolean);
  let prev = -Infinity;
  for (const w of want) {
    w.ly = Math.max(w.y, prev + 20);
    prev = w.ly;
  }
  let lim = top + H + 6;
  for (let i = want.length - 1; i >= 0; i--) {
    want[i].ly = Math.min(want[i].ly, lim);
    lim = want[i].ly - 20;
  }
  const valX = padL - 20;
  for (const { li, y, ly } of want) {
    const l = lanes[li];
    const lead = Math.abs(ly - y) > 1 ? `M${valX + 5},${r1(ly)}C${valX + 13},${r1(ly)} ${xs[0] - 9},${r1(y)} ${xs[0] - 2},${r1(y)}` : `M${valX + 5},${r1(ly)}H${xs[0] - 2}`;
    parts.push(`<g class="pv-ll" data-lane="${li}" tabindex="0"><rect class="pv-hit" x="0" y="${r1(ly - 10)}" width="${padL - 2}" height="20"/>
      <rect class="pv-sw k-${l.kind}" x="0" y="${r1(ly - 4.5)}" width="9" height="9" rx="2.5"/>
      <text class="pv-ln" x="15" y="${r1(ly + 4.5)}">${esc(pvClip(l.name, valX - 15 - 50))}</text>
      <text class="pv-lv cnt" x="${valX}" y="${r1(ly + 4.5)}" text-anchor="end">${pvFmt(l[first])}</text><path class="pv-ld" d="${lead}"/></g>`);
  }
  // 第一列没有人的（没记到来源的注册）：名字写在它出现的那一列下面
  lanes.forEach((l, li) => {
    if (l[first] > 0) return;
    const i = stages.findIndex(([k]) => l[k] > 0);
    if (i < 0) return;
    const s = pos[i][li];
    parts.push(`<g class="pv-ll" data-lane="${li}" tabindex="0"><text class="pv-lx" x="${r1(xs[i] + bw / 2)}" y="${r1(s.y1 + 16)}" text-anchor="middle">${esc(l.name)} <tspan class="cnt">${pvFmt(l[stages[i][0]])}</tspan></text></g>`);
  });
  // 右边：付过钱的人，一人一个点（人多了一个点算几个人），细线连回来源
  let bottom = top + H + 30;
  if (su) {
    const last = stages.length - 1;
    const lx = r1(xs[last] + bw);
    const ex = W - endW + 110;
    const payers = f.total.payers || 0;
    const unit = payers > 60 ? Math.ceil(payers / 60) : 1;
    const pitch = 14;
    const cols = Math.max(4, Math.floor((W - ex - 6) / pitch));
    parts.push(`<text class="pv-sh" x="${ex}" y="14">付过钱</text><text class="pv-sn" x="${ex}" y="46"><tspan class="cnt">${pvFmt(payers)}</tspan> 人${f.total.revenue_cents ? ` · <tspan class="cnt">${esc(dmUsd(f.total.revenue_cents))}</tspan>` : ''}</text>`);
    const g = f.total.generators;
    if (g) parts.push(chip((lx + ex) / 2 - 4, `${pvPct(payers / g)} →`, '付过钱的人 ÷ 生成过的人（付款不限时间）'));
    let y = top + 4;
    const payLanes = lanes.map((l, li) => [l, li]).filter(([l]) => l.payers > 0);
    for (const [l, li] of payLanes) {
      const n = Math.max(1, Math.round(l.payers / unit));
      const rows = Math.ceil(n / cols);
      for (let j = 0; j < n; j++) parts.push(`<circle class="pv-dot k-${l.kind}" data-lane="${li}" cx="${ex + 5 + (j % cols) * pitch}" cy="${y + 5 + Math.floor(j / cols) * pitch}" r="5"/>`);
      const s = pos[last][li];
      const sy = s.y1 > s.y0 ? r1((s.y0 + s.y1) / 2) : s.y0;
      const fy = y + 5;
      const c = r1((lx + ex - 4) / 2);
      parts.push(`<path class="pv-th k-${l.kind}" data-lane="${li}" d="M${lx},${sy}C${c},${sy} ${c},${fy} ${ex - 3},${fy}"/>`);
      let ty = y + rows * pitch + 11;
      const tail = `<tspan class="cnt">${pvFmt(l.payers)}</tspan> 人${l.revenue_cents ? ` · <tspan class="cnt">${esc(dmUsd(l.revenue_cents))}</tspan>` : ''}`;
      const tailW = (`${pvFmt(l.payers)} 人 · ${l.revenue_cents ? dmUsd(l.revenue_cents) : ''}`.length + 1) * 7;
      const avail = W - ex - 6;
      if (pvClip(l.name, avail - tailW, 12) === l.name) parts.push(`<text class="pv-pl" data-lane="${li}" x="${ex}" y="${ty}">${esc(l.name)} ${tail}</text>`);
      else {
        parts.push(`<text class="pv-pl" data-lane="${li}" x="${ex}" y="${ty}">${esc(pvClip(l.name, avail, 12))}</text>`);
        ty += 15;
        parts.push(`<text class="pv-pl" data-lane="${li}" x="${ex}" y="${ty}">${tail}</text>`);
      }
      y = ty + 14;
    }
    if (!payLanes.length) parts.push(`<text class="pv-lx" x="${ex}" y="${top + 16}">还没人付过钱</text>`);
    if (unit > 1) {
      parts.push(`<text class="pv-lx" x="${ex}" y="${y + 6}">每个点 = ${unit} 人</text>`);
      y += 16;
    }
    bottom = Math.max(bottom, y + 10);
  }
  wrap.innerHTML = `<svg class="pv-skc" width="${W}" height="${r1(bottom)}" viewBox="0 0 ${W} ${r1(bottom)}" role="img" aria-label="访客流向：每个来源从访客走到注册、生成过、付过钱的人数">${parts.join('')}</svg>`;
}

/** 鼠标停在一条带子上：这个来源每一步的数 */
function pvLaneTip(l) {
  const f = PV.data.flow;
  const tr = !f.traffic?.error;
  const su = !f.signups?.error;
  const c = (v) => (tvHidden() ? '•••' : pvFmt(v));
  const out = [`${l.name}（${PV_KIND[l.kind] || '其他'}）`];
  if (tr && l.kind !== 'unknown') out.push(`访客 ${c(l.visitors)}${l.bounce_rate !== null && l.bounce_rate !== undefined ? `，跳出率 ${pvPct(l.bounce_rate)}` : ''}`);
  if (su) {
    out.push(`注册 ${c(l.signups)}${tr && l.visitors ? `（约访客的 ${pvPct(l.signups / l.visitors)}）` : ''}`);
    out.push(`生成过 ${c(l.generators)}${l.signups ? `（注册的 ${pvPct(l.generators / l.signups)}）` : ''}`);
    out.push(`付过钱 ${c(l.payers)} 人${l.revenue_cents ? `，${tvHidden() ? '•••' : dmUsd(l.revenue_cents)}` : ''}`);
  }
  if (l.members) out.push(`含 ${l.members.slice(0, 6).map((m) => m.name).join('、')}${l.members.length > 6 ? ` 等 ${l.members.length} 个` : ''}`);
  if (l.kind === 'unknown') out.push('开始记来源以前注册的，或者注册时没带上来源');
  return out;
}

// ---------- AI 渠道一条链、搜索两家并排 ----------

function pvAiCard(s) {
  const c = s.viz?.chain;
  if (s.status !== 'ok' || !c) return pvCard(s);
  const cnt = (v) => (v === null || v === undefined ? '–' : tvN(gsBig(v)));
  const nodes = [
    { label: '从 AI 点进来', v: c.visitors, sub: c.visitors && c.share !== null ? `占全部访客 ${pvPct(c.share)}` : '', none: '没接' },
    { label: '注册', v: c.signups, sub: '', none: '没接' },
    { label: '付过钱', v: c.payers, sub: c.revenue_cents ? tvN(dmUsd(c.revenue_cents)) : '', none: '没接' },
  ];
  const max = Math.max(1, ...nodes.map((n) => n.v || 0));
  const dot = (n) => (n.v === null || n.v === undefined ? '<i class="pv-cd none"></i>' : `<i class="pv-cd" style="--d:${Math.max(10, Math.sqrt(n.v / max) * 54).toFixed(1)}px"></i>`);
  // 比例写在两个点中间：点进来 → 注册，注册 → 付钱
  const rate = (a, b, i, tip) => (a && b !== null && b !== undefined ? `<span class="pv-cr" style="left:${((i * 100) / nodes.length).toFixed(2)}%" data-tip="${esc(tip)}">${pvPct(b / a)}</span>` : '');
  // 来自哪几家：有访客的写访客，Plausible 里没有这个站的写注册
  const from = c.visitors === null || c.visitors === undefined
    ? c.sources.filter((x) => x.signups > 0).map((x) => `${esc(x.name)} ${tvN(pvFmt(x.signups))}`)
    : c.sources.filter((x) => x.visitors > 0).map((x) => `${esc(x.name)} ${tvN(pvFmt(x.visitors))}`);
  const said = from.length ? `${c.visitors === null || c.visitors === undefined ? '注册来自' : '点进来的'}：${from.join('、')}` : '';
  const head = `<div class="pv-h"><h3>${s.href ? `<a href="${esc(s.href)}">AI 渠道${chev(1)}</a>` : 'AI 渠道'}</h3>${s.window ? `<span class="pv-win">${esc(s.window)}</span>` : ''}</div>`;
  return `<section class="ts-card pv-card pv-ai" data-pv-sec="ai">${head}
    <div class="pv-chain">
      ${nodes.map((n) => `<div class="pv-cn">${dot(n)}<b>${n.v === null || n.v === undefined ? `<span class="pv-dim">${esc(n.none)}</span>` : cnt(n.v)}</b><small>${esc(n.label)}</small>${n.sub ? `<em>${n.sub}</em>` : ''}</div>`).join('')}
      ${rate(c.visitors, c.signups, 1, '从 AI 来的注册 ÷ 从 AI 来的访客：两边不是一份数，只当大概')}
      ${rate(c.signups, c.payers, 2, '付过钱的人 ÷ 从 AI 来的注册（付款不限时间）')}
    </div>
    ${said ? `<p class="pv-line">${said}。</p>` : ''}
    ${s.note ? `<p class="pv-note">${dmNumText(s.note)}</p>` : ''}
  </section>`;
}

function pvSearchCard(g, b) {
  const eng = [g && ['Google', g], b && ['Bing', b]].filter(Boolean);
  const okEng = eng.filter(([, s]) => s.status === 'ok');
  const bad = eng.filter(([, s]) => s.status !== 'ok');
  const max = (label) => Math.max(1, ...okEng.flatMap(([, s]) => [pvNum(s, label)?.value || 0, pvNum(s, label)?.prev || 0]));
  const bar = (n, m) => {
    if (!n) return '<span class="pv-bb"></span>';
    const w = ((n.value || 0) / m) * 100;
    const pw = n.prev === null || n.prev === undefined ? null : (n.prev / m) * 100;
    return `<span class="pv-bb"><span class="pv-bt"><i style="width:${w.toFixed(1)}%"></i>${pw === null ? '' : `<em style="left:${pw.toFixed(1)}%" data-tip="前 7 天" data-tip-cnt="${pvFmt(n.prev)}"></em>`}</span><span class="pv-bv"><b>${pvVal(n)}</b>${pvDelta(n)}</span></span>`;
  };
  const mi = max('展示');
  const mc = max('点击');
  const rows = okEng.map(([name, s]) => {
    const ctr = pvNum(s, '点击率');
    const pos = pvNum(s, '平均排名');
    return `<a class="pv-se-r" href="${esc(s.href || '#')}" title="${esc(`${name}：${s.window}`)}">
      <span class="pv-se-n"><b>${name}</b><small>${esc(pvWin(s))}</small></span>
      ${bar(pvNum(s, '展示'), mi)}${bar(pvNum(s, '点击'), mc)}
      <span class="pv-se-x"><b>${pvVal(ctr)}</b>${pos ? `<small>排名 ${pvVal(pos)}</small>` : ''}</span>
    </a>`;
  }).join('');
  const qs = okEng.flatMap(([name, s]) => (s.viz?.top || []).map((q) => `<span class="pv-qc"><i>${name}</i>“${esc(q.key)}”<b>${tvN(pvFmt(q.clicks))}</b></span>`));
  return `<section class="ts-card pv-card pv-srch" data-pv-sec="search">
    <div class="pv-h"><h3>搜索</h3><span class="pv-win">各 7 天，和前 7 天比；条里的竖线是前 7 天</span></div>
    ${okEng.length ? `<div class="pv-se"><div class="pv-se-h"><span></span><span>展示</span><span>点击</span><span>点击率</span></div>${rows}</div>` : ''}
    ${qs.length ? `<div class="pv-q"><small>点得最多的词</small>${qs.join('')}</div>` : ''}
    ${bad.map(([name, s]) => `<p class="pv-line pv-err-l">${name} 读不到：${esc(s.why)}</p>`).join('')}
  </section>`;
}

// ---------- 外链、客服、项目 ----------

function pvOpCard(s) {
  if (s.status !== 'ok' || !s.viz) return pvCard(s);
  const head = `<div class="pv-h"><h3>${s.href ? `<a href="${esc(s.href)}">${esc(s.title)}${chev(1)}</a>` : esc(s.title)}</h3>${s.window ? `<span class="pv-win">${esc(s.window)}</span>` : ''}</div>`;
  const v = s.viz;
  let body = '';
  if (s.key === 'links') {
    const parts = [['indexed', '已收录', v.indexed], ['not_indexed', '没收录', v.not_indexed], ['unknown', '还没查收录', v.unknown], ['ordered', '等发', v.ordered], ['other', '别的状态', v.other]].filter(([, , n]) => n > 0);
    const spent = pvNum(s, '花了');
    body = `<div class="pv-big"><b>${pvVal(pvNum(s, '买过'))}</b><small>条外链</small>${spent ? `<span>花了 ${pvVal(spent)}</span>` : ''}</div>
      <div class="pv-seg">${parts.map(([k, l, n]) => `<i class="s-${k}" style="flex:${n}" data-tip="${esc(l)}" data-tip-cnt="${pvFmt(n)} 条"></i>`).join('')}</div>
      <div class="pv-segl">${parts.map(([k, l, n]) => `<span><i class="s-${k}"></i>${esc(l)} <b>${tvN(pvFmt(n))}</b></span>`).join('')}</div>
      ${v.problems ? `<p class="pv-warn">${tvN(pvFmt(v.problems))} 条有毛病（链接不见了、写错了、noindex 这类）</p>` : ''}
      ${v.unpaid ? `<p class="pv-note">${tvN(pvFmt(v.unpaid))} 条还没付钱</p>` : ''}`;
  } else if (s.key === 'mail') {
    const pend = pvNum(s, '待回复');
    const ago = v.ago;
    body = `<div class="pv-big"><b>${pvVal(pend)}</b><small>个会话等着回</small></div>
      <div class="pv-mini"><span><b>${pvVal(pvNum(s, '这周来信'))}</b>这周来信</span><span><b>${pvVal(pvNum(s, '没读的'))}</b>没读的</span><span><b>${ago === null || ago === undefined ? '–' : ago === 0 ? '今天' : ago === 1 ? '昨天' : `${ago} 天前`}</b>最近一封来信</span></div>
      ${s.links?.length > 1 ? `<span class="pv-more">${s.links.map((l) => `<a href="${esc(l.href)}">${esc(l.label)}</a>`).join('')}</span>` : ''}`;
  } else if (s.key === 'project') {
    const over = pvNum(s, '过期的');
    body = `<div class="pv-big"><b>${pvVal(pvNum(s, '没做完的待办'))}</b><small>件待办没做完</small>${over?.value ? `<span class="pv-warn">过期 ${pvVal(over)}</span>` : ''}</div>
      <p class="pv-next">${v.next ? `<small>下一件</small><span>${esc(v.next.text)}</span>${v.next.due ? `<em>${pvMD(v.next.due)} 到期</em>` : ''}` : '<span class="pv-dim">没有没做完的待办</span>'}</p>
      <div class="pv-mini"><span><b>${pvVal(pvNum(s, '记录'))}</b>条记录</span><span><b>${pvVal(pvNum(s, '提交'))}</b>次提交</span><span><b>${v.last ? pvMD(v.last) : '–'}</b>最后一次动</span></div>`;
  } else return pvCard(s);
  return `<section class="ts-card pv-card pv-op" data-pv-sec="${esc(s.key)}">${head}${body}</section>`;
}

/** 一节的原样：三四个数、一句话。anchor=false 的（收在“各处的原数”里）不当跳转目标 */
function pvCard(s, anchor = true) {
  const more = s.links?.length > 1 ? `<span class="pv-more">${s.links.slice(1).map((l) => `<a href="${esc(l.href)}">${esc(l.label)}</a>`).join('')}</span>` : '';
  const head = `<div class="pv-h"><h3>${s.href ? `<a href="${esc(s.href)}">${esc(s.title)}${chev(1)}</a>` : esc(s.title)}</h3>${s.window ? `<span class="pv-win">${esc(s.window)}</span>` : ''}</div>`;
  const at = anchor ? ` data-pv-sec="${esc(s.key)}"` : '';
  if (s.status === 'error') return `<section class="ts-card pv-card pv-err"${at}>${head}<p class="pv-line">读不到：${esc(s.why)}</p></section>`;
  return `<section class="ts-card pv-card"${at}>${head}
    <div class="pv-nums">${s.nums.map((n) => `<div class="pv-num"><small>${esc(n.label)}</small><b>${pvVal(n)}</b>${pvDelta(n)}</div>`).join('')}</div>
    <p class="pv-line">${dmNumText(s.line)}</p>
    ${s.note ? `<p class="pv-note">${dmNumText(s.note)}</p>` : ''}
    ${more}
  </section>`;
}

// ---------- 鼠标停留：小柱、带子、比例的说明 ----------

function pvTipShow(x, y, lines) {
  const t = $('.pv-tip');
  if (!t) return;
  t.innerHTML = lines.map((s, i) => (i ? `<span>${esc(s)}</span>` : `<b>${esc(s)}</b>`)).join('');
  t.hidden = false;
  pvTipMove({ clientX: x, clientY: y });
}
function pvTipMove(ev) {
  const t = $('.pv-tip');
  if (!t || t.hidden) return;
  const r = t.getBoundingClientRect();
  let x = ev.clientX + 14;
  let y = ev.clientY + 16;
  if (x + r.width > innerWidth - 8) x = ev.clientX - r.width - 14;
  if (y + r.height > innerHeight - 8) y = ev.clientY - r.height - 12;
  t.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
}
function pvHl(li) {
  const svg = $('.pv-skc');
  if (!svg) return;
  svg.classList.toggle('hl', li !== null);
  for (const e of svg.querySelectorAll('[data-lane]')) e.classList.toggle('on', e.dataset.lane === String(li));
}
function pvHover(target, x, y) {
  const el = target?.closest?.('[data-lane], [data-tip]');
  if (!el) {
    pvHl(null);
    const t = $('.pv-tip');
    if (t) t.hidden = true;
    return;
  }
  if (el.dataset.lane !== undefined && PV.lanes?.[el.dataset.lane]) {
    pvHl(Number(el.dataset.lane));
    pvTipShow(x, y, pvLaneTip(PV.lanes[el.dataset.lane]));
    return;
  }
  pvHl(null);
  const cnt = el.dataset.tipCnt;
  pvTipShow(x, y, [el.dataset.tip, ...(cnt && !tvHidden() ? [cnt] : [])]);
}

/** 要留意：这周的简报（只读存好的，不生成）和疑点。两样都是另外读的，慢的不拖整页 */
async function pvWatchLoad(p, { fresh = false } = {}) {
  if (!p.site) return;
  const site = encodeURIComponent(p.site);
  const domain = p.domain;
  const same = () => PV.data?.domain === domain;
  const brief = api(`/api/data/brief?site=${site}`).then((b) => same() && (PV.brief = { data: b })).catch((e) => same() && (PV.brief = { error: e.message }));
  const doubts = api(`/api/data/doubts?site=${site}${fresh ? '&fresh=1' : ''}`).then((d) => same() && (PV.doubts = { data: d })).catch((e) => same() && (PV.doubts = { error: e.message }));
  await Promise.all([brief.then(() => same() && pvWatch()), doubts.then(() => same() && pvWatch())]);
}

function pvWatch() {
  const el = $('[data-pv-sec="watch"]');
  const p = PV.data;
  if (!el || !p) return;
  const href = `#/data/${encodeURIComponent(p.site)}`;
  const b = PV.brief?.data?.brief;
  let brief;
  if (!PV.brief) brief = '<div class="pv-wait">正在读这周的简报…</div>';
  else if (PV.brief.error) brief = `<div class="pv-wait">简报读不到：${esc(PV.brief.error)}</div>`;
  else if (!b) brief = `<div class="pv-wait">还没生成过简报。<a href="${href}">去数据页点“生成”</a>（要调一次模型，十几秒）。</div>`;
  else {
    const old = b.date !== PV.brief.data.today;
    brief = `<div class="pv-brief">
      <div class="pv-bh"><b>${dmNumText(b.headline)}</b><span class="pv-win">${old ? `${gsMD(b.date)} 生成的` : `今天 ${dmHM(b.generated_at)} 生成`} · <a href="${href}">${old ? '去数据页生成今天的' : '看全文和依据'}</a></span></div>
      ${b.items?.length ? `<ul class="pv-bl">${b.items.map((it) => `<li class="s-${esc(it.strength)}"><span class="dm-dbt-s">${DM_STRENGTH[it.strength] || ''}</span>${dmNumText(it.title)}</li>`).join('')}</ul>` : ''}
    </div>`;
  }
  let dbt;
  const d = PV.doubts?.data;
  if (!PV.doubts) dbt = '<div class="pv-wait">正在把几份数据对一对…</div>';
  else if (PV.doubts.error) dbt = `<div class="pv-wait">疑点没查成：${esc(PV.doubts.error)}</div>`;
  else {
    const bad = d.items.filter((i) => i.status === 'doubt');
    dbt = `<div class="pv-dbt">
      <div class="pv-bh"><b>疑点</b><span class="pv-win">${bad.length ? `${bad.length} 项对不上` : '没发现对不上的'}${d.counts.ok ? `，${d.counts.ok} 项对得上` : ''}${d.counts.skip ? `，${d.counts.skip} 项没法查` : ''} · <a href="${href}">看细节</a></span></div>
      ${bad.length ? `<ul class="pv-bl">${bad.map((i) => `<li class="s-${esc(i.strength)}"><span class="dm-dbt-s">${DM_STRENGTH[i.strength] || ''}</span>${dmNumText(i.headline)}</li>`).join('')}</ul>` : ''}
    </div>`;
  }
  el.innerHTML = `<div class="ts-ph"><h3>要留意</h3></div>${brief}${dbt}`;
}

// ---------- 页面体检：首页和 GSC 点得多的几页，读服务端给的 HTML。另外读，慢的不拖整页 ----------

async function pvCheckLoad(p, { fresh = false } = {}) {
  const domain = p.domain;
  try {
    const r = await api(`/api/site/pagecheck?domain=${encodeURIComponent(domain)}${fresh ? '&fresh=1' : ''}`);
    if (PV.data?.domain === domain) PV.check = { data: r };
  } catch (e) {
    if (PV.data?.domain === domain) PV.check = { error: e.message };
  }
  if (PV.data?.domain === domain) pvCheck();
}

/** 查一页（输入框）：写路径就补上这个站的域名；结果排在表的最上面，同一页再查就换掉 */
async function pvCheckOne(raw) {
  const domain = PV.domain;
  const v = String(raw || '').trim();
  if (!v) return;
  const url = /^https?:\/\//i.test(v) ? v : `https://${domain}${v.startsWith('/') ? '' : '/'}${v}`;
  const btn = $('[data-pv-cf] button');
  if (btn) btn.disabled = true;
  try {
    const r = await api(`/api/site/pagecheck?domain=${encodeURIComponent(domain)}&url=${encodeURIComponent(url)}&fresh=1`);
    if (PV.domain !== domain) return;
    PV.extra = [r.pages[0], ...PV.extra.filter((x) => x.url !== r.pages[0].url)].slice(0, 10);
    pvCheck();
    $('[data-pv-url]').value = '';
  } catch (e) {
    toast(e.message);
  } finally {
    const b = $('[data-pv-cf] button');
    if (b) b.disabled = false;
  }
}

function pvPagePath(u) {
  try {
    const x = new URL(u);
    return x.hostname.replace(/^www\./, '') === PV.domain ? `${decodeURI(x.pathname)}${x.search}` : u;
  } catch {
    return u;
  }
}

function pvCheckRow(p) {
  const name = `<td class="pv-cp"><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(pvPagePath(p.url))}</a><small>${esc(p.why || '')}${p.http && p.http !== 200 ? ` · HTTP ${p.http}` : ''}</small></td>`;
  const iss = p.issues?.length
    ? p.issues.map((i) => `<span class="pv-iss ${i.level === 'bad' ? 'bad' : ''}">${esc(i.msg)}</span>`).join('')
    : '<span class="pv-ok">没发现问题</span>';
  if (p.title === undefined) return `<tr>${name}<td colspan="4"></td><td class="pv-ci">${iss}</td></tr>`;
  const sd = p.schema.length ? `${esc(p.schema.slice(0, 3).join('、'))}${p.schema.length > 3 ? `<small title="${esc(p.schema.join('、'))}"> +${p.schema.length - 3}</small>` : ''}` : '<span class="pv-dim">没有</span>';
  const h1tip = p.h1.length ? ` title="${esc(p.h1.join('\n'))}"` : '';
  return `<tr>${name}
    <td class="n">${gsBig(p.words)}</td>
    <td class="n"${h1tip}>${p.h1.length} / ${p.h2_count} / ${p.h3_count}</td>
    <td class="n"${p.no_alt_src?.length ? ` title="${esc(p.no_alt_src.join('\n'))}"` : ''}>${p.images} / ${p.no_alt ? `<b class="pv-bad">${p.no_alt}</b>` : 0}</td>
    <td class="pv-cs">${sd}</td>
    <td class="pv-ci">${iss}</td></tr>`;
}

function pvCheck() {
  const el = $('[data-pv-sec="check"]');
  if (!el) return;
  const c = PV.check;
  const head = `<div class="ts-ph"><h3>页面体检</h3><span class="dm-fph">首页和 GSC 近 28 天点击最多的几页。读的是服务端给的 HTML（Google 第一眼看到的），浏览器里才出来的字不算；30 分钟内不重读</span></div>`;
  const rows = [...PV.extra, ...(c?.data?.pages || []).filter((x) => !PV.extra.some((y) => y.url === x.url))];
  let body;
  if (!c && !rows.length) body = '<div class="pv-wait">正在读这几页…</div>';
  else if (c?.error && !rows.length) body = `<div class="pv-wait">没查成：${esc(c.error)}</div>`;
  else body = `<div class="dm-scroll"><table class="dm-t pv-ct">
      <thead><tr><th>页面</th><th class="n">正文字数</th><th class="n">H1 / H2 / H3</th><th class="n">图 / 没写 alt</th><th>结构化数据</th><th>要看的</th></tr></thead>
      <tbody>${rows.map(pvCheckRow).join('')}</tbody></table></div>`;
  el.innerHTML = `${head}${body}
    <form class="pv-cf" data-pv-cf><input data-pv-url maxlength="300" placeholder="查别的页：写 /pricing 或完整网址" aria-label="要查的页面"><button class="ts-btn" type="submit">查这页</button></form>`;
}

function pvBind() {
  const root = $('.pv');
  root.addEventListener('submit', (ev) => {
    if (!ev.target.closest('[data-pv-cf]')) return;
    ev.preventDefault();
    pvCheckOne($('[data-pv-url]', root)?.value);
  });
  root.addEventListener('click', (ev) => {
    const t = ev.target.closest('button');
    if (!t || t.closest('[data-pv-cf]')) return;
    if ('pvRefresh' in t.dataset) {
      PV.brief = null;
      PV.doubts = null;
      PV.check = null;
      return renderSitePanorama(PV.domain, { fresh: true });
    }
    if (t.dataset.pvGo) {
      const sec = $(`[data-pv-sec="${t.dataset.pvGo}"]`, root);
      if (sec?.tagName === 'DETAILS') sec.open = true;
      sec?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
  // “各处的原数”展开没有，重画时照旧（toggle 不冒泡，在捕获阶段听）
  root.addEventListener('toggle', (ev) => {
    if (ev.target.matches?.('.pv-raw')) PV.raw = ev.target.open;
  }, true);
  root.addEventListener('pointerover', (ev) => pvHover(ev.target, ev.clientX, ev.clientY));
  root.addEventListener('pointermove', pvTipMove);
  root.addEventListener('pointerleave', () => pvHover(null));
  root.addEventListener('focusin', (ev) => {
    if (!ev.target.matches?.('[data-lane]')) return;
    const r = ev.target.getBoundingClientRect();
    pvHover(ev.target, r.right, r.top);
  });
  root.addEventListener('focusout', () => pvHover(null));
}
