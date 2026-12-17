// 看板组件（样式在 board.css）：指标格、柱状图、横条排行、面板、列表小标题。
// 所有页面上面那块都用这几个拼，样子和订单页一致。只拼 HTML，不管数据从哪来；点击各页自己接。
// 约定：value / sub / tip 以外传进来的字由这里转义；value、sub 是调用方拼好的 HTML（数用 kbN 格式化）。

const KB_CC = ['var(--cc1)', 'var(--cc2)', 'var(--cc3)', 'var(--cc4)', 'var(--cc5)', 'var(--cc6)', 'var(--cc7)', 'var(--cc8)'];
const KB_GRAY = 'var(--ink-4)';
const kbN = (n) => (n === null || n === undefined || n === '' ? '—' : typeof n === 'number' ? n.toLocaleString('en-US') : String(n));
const kbPct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

// 和前一段比的小胶囊；前一段是 0 或没有就不画（lowGood：跌了算好，比如过期、失败）
function kbChg(cur, prev, lowGood = false) {
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return '';
  const p = ((cur - prev) / prev) * 100;
  if (Math.abs(p) < 0.05) return '<span class="dv-d dv-chg">持平</span>';
  const a = Math.abs(p);
  return dvChg(p > 0, `${a >= 100 ? Math.round(a) : a.toFixed(1)}%`, lowGood);
}

// 日期：本地时间的 YYYY-MM-DD；一周从周一算
const kbIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function kbWeekOf(s) {
  const d = new Date(`${String(s).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return kbIso(d);
}
function kbLastWeeks(n) {
  const start = new Date(`${kbWeekOf(kbIso(new Date()))}T00:00:00`);
  return Array.from({ length: n }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() - (n - 1 - i) * 7); return kbIso(d); });
}
function kbLastMonths(n) {
  const now = new Date();
  return Array.from({ length: n }, (_, i) => { const d = new Date(now.getFullYear(), now.getMonth() - (n - 1 - i), 1); return kbIso(d).slice(0, 7); });
}
// 前面一段全是 0 的列去掉（至少留 min 列），图不至于左边空一大片
function kbTrim(cols, min = 6) {
  const tot = (c) => c.segs.reduce((a, s) => a + (s.v || 0), 0);
  let i = 0;
  while (i < cols.length - min && !tot(cols[i])) i += 1;
  return cols.slice(i);
}
const kbMd = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;

// 小走势：一条线加浅底，贴在格子底边
function kbSpark(values) {
  const v = (values || []).map((x) => Number(x) || 0);
  if (v.length < 2) return '';
  const max = Math.max(...v), min = Math.min(...v);
  const span = max - min || 1;
  const pts = v.map((x, i) => [(i / (v.length - 1)) * 100, 28 - ((x - min) / span) * 26]);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`).join('');
  return `<div class="kb-spark" aria-hidden="true"><svg viewBox="0 0 100 30" preserveAspectRatio="none"><path class="a" d="${line}L100,30L0,30Z"/><path class="l" d="${line}"/></svg></div>`;
}
const kbMeter = (p) => `<div class="kb-meter" aria-hidden="true"><i style="width:${Math.max(0, Math.min(100, p)).toFixed(1)}%"></i></div>`;
function kbMix(parts) {
  const sum = parts.reduce((a, p) => a + (p.v || 0), 0);
  if (!sum) return '<div class="kb-mix" aria-hidden="true"></div>';
  return `<div class="kb-mix" aria-hidden="true">${parts.filter((p) => p.v).map((p) => `<i style="flex:${p.v};background:${p.c}" title="${esc(p.name || '')} ${kbN(p.v)}"></i>`).join('')}</div>`;
}

// 一格：label 一行（右边可放涨跌胶囊）、大数、一行小字、底部（走势 / 进度 / 分色条）
// t = { label, value, unit, sub, chg, spark:[n], meter:0-100, mix:[{v,c,name}], tone:'over'|'now'|'good'|'dim', hero, on, href, act:'data-x="y"', tip }
function kbTile(t) {
  const tag = t.href ? 'a' : t.act ? 'button' : 'div';
  const attrs = t.href ? ` href="${esc(t.href)}"` : t.act ? ` type="button" ${t.act}` : '';
  const cls = ['kb-tile', t.tone, t.hero && 'hero', t.on && 'on'].filter(Boolean).join(' ');
  const foot = t.spark ? kbSpark(t.spark) : t.meter !== undefined && t.meter !== null ? kbMeter(t.meter) : t.mix ? kbMix(t.mix) : '';
  return `<${tag} class="${cls}"${attrs}${t.tip ? ` title="${esc(t.tip)}"` : ''}>
    <div class="kb-tile-l"><span>${esc(t.label)}</span>${t.chg || ''}</div>
    <div class="kb-tile-v">${t.value ?? '—'}${t.unit ? `<small>${esc(t.unit)}</small>` : ''}</div>
    ${t.sub ? `<small>${t.sub}</small>` : ''}${foot}
  </${tag}>`;
}
const kbTiles = (list, { hero = false } = {}) => `<div class="kb-tiles${hero ? ' has-hero' : ''}" style="--n:${list.length}">${list.map((t, i) => kbTile({ ...t, hero: hero && i === 0 })).join('')}</div>`;

// 面板：标题一行（右边放切换），下面是图或排行
const kbPanel = ({ title, sub = '', right = '', body = '', cls = '' }) => `<section class="kb-panel ${cls}">
  <div class="kb-ph"><div class="kb-ph-t"><b>${esc(title)}</b>${sub ? `<small>${sub}</small>` : ''}</div>${right}</div>${body}</section>`;

const kbLegend = (items) => `<div class="kb-legend">${items.map((x) => `<span class="kb-lg"><i style="background:${x.c}"></i>${esc(x.name)}</span>`).join('')}</div>`;

// 纵轴取个整数：1、2、2.5、3、4、5、6、8 乘 10 的几次方，柱子尽量顶满
function kbNice(x) {
  if (x <= 0) return 1;
  const m = 10 ** Math.floor(Math.log10(x));
  return [1, 2, 2.5, 3, 4, 5, 6, 8, 10].map((k) => k * m).find((v) => v >= x);
}

// 柱状图：cols = [{ label, sub, segs:[{v,c,name}], tip, href, now }]；能叠几段，柱顶写合计，指上去看提示
function kbBars({ cols, height = 200, fmt = kbN, caps, avg = null, anim = true }) {
  const n = cols.length;
  if (!n) return '<div class="kb-empty">还没有数</div>';
  const tot = cols.map((c) => c.segs.reduce((a, s) => a + (s.v || 0), 0));
  const top = kbNice(Math.max(...tot, 1));
  const showCap = caps ?? n <= 16;
  const peak = Math.max(...tot);
  const every = n > 24 ? Math.ceil(n / 12) : n > 16 ? 2 : 1;
  const grid = [0, 0.5, 1].map((f) => `<i style="top:${(1 - f) * 100}%"><span>${fmt(Math.round(top * f * 100) / 100)}</span></i>`).join('');
  const avgLine = avg !== null && avg > 0 ? `<div class="kb-avg" style="top:${(1 - avg / top) * 100}%"><span>均</span></div>` : '';
  const body = cols.map((c, i) => {
    const h = (tot[i] / top) * 100;
    const tag = c.href ? 'a' : 'div';
    const edge = i < n * 0.15 ? ' edge-l' : i >= n * 0.85 ? ' edge-r' : '';
    const segs = c.segs.filter((s) => s.v > 0).map((s) => `<i style="flex-grow:${s.v};background:${s.c || 'var(--ink-3)'}"></i>`).join('');
    const tip = c.tip ?? `${c.label}${c.sub ? ` ${c.sub}` : ''}：${fmt(tot[i])}${c.segs.length > 1 ? `\n${c.segs.filter((s) => s.v).map((s) => `${s.name}　${fmt(s.v)}`).join('\n')}` : ''}`;
    return `<${tag} class="kb-col${c.now ? ' now' : ''}${edge}"${c.href ? ` href="${esc(c.href)}"` : ''} data-tip="${esc(tip)}">`
      + (tot[i] ? `<div class="kb-stack" style="height:${h.toFixed(2)}%;--d:${(i * 0.025).toFixed(3)}s">${segs}</div>` : '')
      + (showCap && tot[i] ? `<em class="kb-cap${tot[i] === peak ? ' peak' : ''}" style="bottom:${h.toFixed(2)}%">${fmt(tot[i])}</em>` : '')
      + `</${tag}>`;
  }).join('');
  const xs = cols.map((c, i) => `<span${c.now ? ' class="now"' : ''}>${i % every === 0 || c.now ? `${esc(c.label)}${c.sub ? `<small>${esc(c.sub)}</small>` : ''}` : ''}</span>`).join('');
  return `<div class="kb-plot${anim ? ' kb-anim' : ''}" style="--h:${height}px" role="img" aria-label="${esc(cols.map((c, i) => `${c.label} ${fmt(tot[i])}`).join('，'))}">
    <div class="kb-grid">${grid}</div>${avgLine}<div class="kb-cols" style="--n:${n}">${body}</div></div>
    <div class="kb-xs" style="--n:${n}">${xs}</div>`;
}

// 横条排行：items = [{ name, icon, value, n, sub, c, href, act, on, chg }]；多出 more 个的折起来
function kbRank(items, { more = 6, fmt = kbN, unit = '' } = {}) {
  if (!items.length) return '<div class="kb-empty">没有</div>';
  const max = Math.max(...items.map((x) => x.n || 0), 1);
  const hasOn = items.some((x) => x.on);
  const rows = items.map((x, i) => {
    const tag = x.href ? 'a' : x.act ? 'button' : 'div';
    const attrs = x.href ? ` href="${esc(x.href)}"` : x.act ? ` type="button" ${x.act}` : '';
    return `<${tag} class="kb-rk${x.on ? ' on' : ''}${i >= more ? ' kb-rk-more' : ''}"${attrs}>
      <div class="kb-rk-n">${x.c ? `<i class="kb-sw" style="background:${x.c}"></i>` : ''}${x.icon || ''}<span>${esc(x.name)}</span></div>
      <div class="kb-rk-v">${x.chg || ''}<b>${x.value ?? fmt(x.n)}${unit}</b></div>
      <div class="kb-rk-bar"><i style="width:${(((x.n || 0) / max) * 100).toFixed(1)}%${x.c ? `;background:${x.c}` : ''}"></i></div>
      <small>${x.sub || ''}</small>
    </${tag}>`;
  }).join('');
  const tog = items.length > more ? `<button type="button" class="text-btn kb-rk-tog" data-n="${items.length - more}">还有 ${items.length - more} 个</button>` : '';
  return `<div class="kb-rks${hasOn ? ' has-on' : ''}">${rows}</div>${tog}`;
}

// 列表上面的小标题：h2 + 个数，右边放筛选或搜索
const kbSec = ({ title, n = null, right = '', cls = '', sub = '' }) => `<div class="kb-sec"><h2${cls ? ` class="${cls}"` : ''}>${esc(title)}${n !== null ? `<small>${kbN(n)}</small>` : ''}${sub ? `<small>${sub}</small>` : ''}</h2><span class="grow"></span>${right}</div>`;

// 页底的说明：默认收起，一行小字
const kbFoot = (html, label = '数据说明') => `<details class="kb-foot"><summary>${esc(label)}</summary>${html}</details>`;

document.addEventListener('click', (e) => {
  const tog = e.target.closest?.('.kb-rk-tog');
  if (!tog) return;
  const box = tog.previousElementSibling;
  if (!box?.classList.contains('kb-rks')) return;
  const all = box.classList.toggle('all');
  tog.textContent = all ? '收起' : `还有 ${tog.dataset.n} 个`;
});
