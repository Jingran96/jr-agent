// 干活波动：项目列表上面那张图（每天一根，按项目分色）、每一行的小柱子、项目页动态上面那张图（每天一根，按提交 / 对话 / 记录叠）。
// 数在 /api/projects 和 /api/project/<名> 的 acts 里：{ 日期: [提交, 对话, 记录, 办完的待办] }，没动的日子不列，口径和日历看板一样。
// 图的样子用订单页那套（orders.css 的 od-chart / od-plot / od-tip），小柱子和这边多出来的在 projects.css。
const PA_KIND = ['提交', '对话', '记录', '办完待办'];
const PA_RANGE = [['14', '14 天'], ['30', '30 天'], ['13w', '13 周']];
const PA_COLORS = 8; // --cc1..8
const PA_TOP = 6; // 几个项目单独上色，再多就花了
const PA_OTHER = '__other';
const PA_H = 168; // 图高，和 projects.css 的 .pa .od-plot 一致
const PA = { focus: '', anim: false, list: null, detail: null };

const paRange = () => {
  let v = '';
  try { v = localStorage.getItem('jot.pjAct') || ''; } catch {}
  return PA_RANGE.some(([k]) => k === v) ? v : '30';
};
const paMd = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const paZero = () => [0, 0, 0, 0];
const paAdd = (a, b) => (b ? a.map((v, i) => v + b[i]) : a);
const paTot = (a) => a[0] + a[1] + a[2] + a[3];
const paKinds = (a) => PA_KIND.map((k, i) => (a[i] ? `${k} ${pjNum(a[i])}` : '')).filter(Boolean).join(' · ');

/** 柱子：14、30 天一天一根；13 周一周一根（这一周加前面 12 个整周）。prev 是再往前同样长的一段，13 周不比 */
function paBuckets(range = paRange()) {
  const t = today();
  if (range === '13w') {
    const mon = addDays(t, -((parseDate(t).getDay() + 6) % 7));
    return { week: true, unit: '周', prev: [], list: Array.from({ length: 13 }, (_, i) => {
      const from = addDays(mon, (i - 12) * 7);
      const days = Array.from({ length: 7 }, (_, k) => addDays(from, k)).filter((d) => d <= t);
      return { key: from, days, part: i === 12, title: `${i === 12 ? '这周 ' : ''}${paMd(from)} – ${paMd(days.at(-1))}`, label: i === 12 ? '这周' : paMd(from) };
    }) };
  }
  const n = Number(range);
  const list = Array.from({ length: n }, (_, i) => addDays(t, i - n + 1)).map((d) => {
    const wk = `周${'日一二三四五六'[parseDate(d).getDay()]}`;
    const rel = relDay(d);
    return { key: d, days: [d], part: d === t, title: `${rel ? `${rel} ` : ''}${Number(d.slice(5, 7))} 月 ${Number(d.slice(8, 10))} 日 ${wk}`, label: d === t ? '今天' : paMd(d), sub: n <= 14 ? wk : '' };
  });
  return { week: false, unit: '天', prev: list.map((b) => addDays(b.key, -n)), list };
}
/** 刻度顶格：比 kbNice 分得细，图矮，别空出半截 */
function paTop(x) {
  if (x <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(x));
  return [1, 1.2, 1.6, 2, 2.4, 3, 4, 5, 6, 8, 10].map((k) => Math.round(k * p)).find((v) => v >= x);
}
const paSum = (acts, days) => days.reduce((a, d) => paAdd(a, acts?.[d]), paZero());

/** 近 30 天动得最多的 6 个项目各有一个固定颜色，记在本机，换时间段不变色；在订单页有颜色的先用同一个。其余的项目是灰的 */
function paColors(projects) {
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch { return {}; } };
  const saved = read('jot.pjColors');
  if (!projects) return saved;
  const top = projects.map((p) => [p.name, paRecent(p)]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]).slice(0, PA_TOP).map(([p]) => p);
  const od = read('jot.odColors');
  const out = {};
  const used = new Set();
  const take = (p, i) => {
    if (out[p] !== undefined || !Number.isInteger(i) || i < 0 || i >= PA_COLORS || used.has(i)) return;
    out[p] = i;
    used.add(i);
  };
  for (const p of top) take(p, saved[p]);
  for (const p of top) take(p, od[p]);
  for (const p of top) take(p, [...Array(PA_COLORS).keys()].find((i) => !used.has(i)));
  try { localStorage.setItem('jot.pjColors', JSON.stringify(out)); } catch {}
  return out;
}
const paRecent = (p) => {
  const from = addDays(today(), -29);
  return Object.entries(p.acts).reduce((a, [d, x]) => a + (d >= from ? paTot(x) : 0), 0);
};
const paColor = (name, colors = paColors()) => (Number.isInteger(colors[name]) ? `var(--cc${colors[name] + 1})` : 'var(--ink-4)');

/**
 * 一张图。o = { title, acts:(只看的那个)=>acts, B, series:[{ k, label, color, v:(桶)=>数 }], tip:(桶)=>html, go:(桶)=>能不能点, aria, chips, dot:(桶)=>下面要不要绿点, legend:能不能点图例 }
 */
function paChart(o) {
  const { B, series } = o;
  const n = B.list.length;
  const fx = o.legend ? series.find((s) => s.k === PA.focus) : null;
  const rows = B.list.map((b) => {
    const segs = (fx ? [fx] : series).map((s) => [s, s.v(b)]).filter(([, v]) => v);
    return { b, segs, total: segs.reduce((a, [, v]) => a + v, 0) };
  });
  const max = Math.max(0, ...rows.map((r) => r.total));
  const top = paTop(max);
  // 薄得只剩一条线的并进灰色的“其他项目”，不然一根柱子全是细条；准数在提示里
  if (o.legend && !fx) {
    const rest = series.find((s) => s.k === PA_OTHER);
    for (const r of rows) {
      const keep = r.segs.filter(([s, v]) => s !== rest && (v / top) * PA_H >= 4);
      const left = r.total - keep.reduce((a, [, v]) => a + v, 0);
      r.segs = left ? [...keep, [rest, left]] : keep;
    }
  }
  const sum = rows.reduce((a, r) => a + r.total, 0);
  const avg = sum / n;
  const peak = max ? rows.findIndex((r) => r.total === max) : -1;
  const every = n <= 14 ? 1 : 5;
  const ticks = [0, top / 2, top].filter((v) => Number.isInteger(v) && !(v && Math.abs(v - avg) / top < 0.09));
  const on = rows.filter((r) => r.total).length;
  const chg = sum ? paChg(B, o.acts(fx)) : '';
  const sub = !sum ? `这 ${n} ${B.unit}没有动静` : [
    `动了 <b>${on}</b> ${B.unit}`,
    `${B.week ? '周均' : '日均'} <b>${pjNum(avg >= 10 ? Math.round(avg) : Math.round(avg * 10) / 10)}</b> 次`,
    `最高 ${esc(rows[peak].b.label)}${B.week && !rows[peak].b.part ? ' 那周' : ''} <b>${pjNum(max)}</b> 次`,
  ].join('<i>·</i>');
  const legend = series.filter((s) => rows.some((r) => s.v(r.b)));
  return `<div class="od-chart-h">
      <div class="od-chart-t"><b>${o.title}${fx ? `<button type="button" class="od-chart-of" data-pa-focus="${esc(fx.k)}" title="看全部"><i style="background:${fx.color}"></i>${esc(fx.label)}<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5 5 6 6M11 5l-6 6" stroke-linecap="round"/></svg></button>` : ''}</b><span class="od-chart-sum">${sub}${chg ? `<i>·</i>${chg}` : ''}</span></div>
      <span class="grow"></span>
      <div class="seg" role="group" aria-label="看多久">${PA_RANGE.map(([k, label]) => `<button data-pa-range="${k}"${paRange() === k ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`).join('')}</div>
    </div>
    <div class="od-legend${fx ? ' has-focus' : ''}">${legend.map((s) => (o.legend
      ? `<button type="button" class="od-lg${fx?.k === s.k ? ' on' : ''}" data-pa-focus="${esc(s.k)}" data-k="${esc(s.k)}" aria-pressed="${fx?.k === s.k}" title="${fx?.k === s.k ? '再点一下看全部' : `只看${esc(s.label)}`}"><i style="background:${s.color}"></i>${esc(s.label)}</button>`
      : `<span class="od-lg" data-k="${esc(s.k)}"><i style="background:${s.color}"></i>${esc(s.label)}</span>`)).join('')}${o.dot && B.list.some(o.dot) ? '<span class="od-lg pa-lg-live"><i></i>这天有东西上线</span>' : ''}</div>
    <div class="od-plot${PA.anim && !matchMedia('(prefers-reduced-motion: reduce)').matches ? ' od-anim' : ''}" style="--n:${n}">
      <div class="od-grid" aria-hidden="true">${ticks.map((v) => `<i style="bottom:${(v / top) * 100}%">${v || !sum || avg / top > 0.08 ? `<span>${pjNum(v)}</span>` : ''}</i>`).join('')}</div>
      ${sum ? `<div class="od-avg" style="bottom:${(avg / top) * 100}%" aria-hidden="true"><span>${B.week ? '周均' : '日均'}</span></div>` : ''}
      <div class="od-cols" role="group" aria-label="${esc(o.aria)}">${rows.map(({ b, segs, total }, i) => {
        const h = (total / top) * 100;
        const can = o.go(b);
        return `<button type="button" class="od-col${b.part ? ' part' : ''}${can ? '' : ' still'}" data-pa-col="${i}" aria-label="${esc(`${b.title}：${total} 次`)}" style="--d:${Math.round((i / Math.max(1, n - 1)) * 260)}ms">
          ${total ? `<span class="od-stack" style="height:max(3px, ${h}%)">${segs.map(([s, v]) => `<i data-k="${esc(s.k)}" style="background:${s.color};flex-grow:${v}"></i>`).join('')}</span>` : ''}
          ${total && (n <= 14 || i === peak) ? `<em class="od-cap${i === peak ? ' peak' : ''}" style="bottom:${h}%">${pjNum(total)}</em>` : ''}
          ${o.dot?.(b) ? '<u class="pa-live"></u>' : ''}
        </button>`;
      }).join('')}</div>
    </div>
    <div class="od-xs" style="--n:${n}" aria-hidden="true">${B.list.map((b, i) => ((n - 1 - i) % every ? '<span></span>' : `<span>${esc(b.label)}${b.sub ? `<small>${esc(b.sub)}</small>` : ''}</span>`)).join('')}</div>
    <div class="od-tip" role="tooltip" hidden></div>`;
}

/** 和再往前同样长的一段比；没有前一段（13 周）或前一段没动静就不写 */
function paChg(B, acts) {
  if (!B.prev.length) return '';
  const prev = paTot(paSum(acts, B.prev));
  const now = paTot(paSum(acts, B.list.map((b) => b.key)));
  const chg = kbChg(now, prev);
  return chg ? `<span title="再往前 ${B.prev.length} 天是 ${pjNum(prev)} 次">比前 ${B.prev.length} 天 ${chg}</span>` : '';
}

/** 指上去或 Tab 到一根柱子出提示，←→ 在柱子间走；换时间段、图例交给 repaint */
function paBind(box, { B, tip, go }, repaint) {
  box.querySelectorAll('[data-pa-range]').forEach((b) => b.addEventListener('click', () => {
    try { localStorage.setItem('jot.pjAct', b.dataset.paRange); } catch {}
    repaint();
  }));
  const light = (k) => {
    box.classList.toggle('hl', Boolean(k));
    box.querySelectorAll('.od-stack i, .od-lg').forEach((x) => x.classList.toggle('hl', Boolean(k) && x.dataset.k === k));
  };
  box.querySelectorAll('[data-pa-focus]').forEach((b) => b.addEventListener('click', () => {
    PA.focus = PA.focus === b.dataset.paFocus ? '' : b.dataset.paFocus;
    light('');
    repaint();
  }));
  box.querySelectorAll('.od-lg[data-k]').forEach((b) => {
    b.addEventListener('pointerenter', () => light(b.dataset.k));
    b.addEventListener('pointerleave', () => light(''));
  });
  const el = box.querySelector('.od-tip');
  const hide = () => {
    el.hidden = true;
    box.querySelectorAll('.od-col.on').forEach((x) => x.classList.remove('on'));
  };
  const show = (col) => {
    hide();
    col.classList.add('on');
    el.innerHTML = tip(B.list[Number(col.dataset.paCol)]);
    tvIconBind(el);
    el.hidden = false;
    // 放在柱子旁边，右边放不下就放左边；上下不出面板太多
    const r = box.getBoundingClientRect();
    const c = col.getBoundingClientRect();
    const w = el.offsetWidth;
    const right = c.right - r.left + 8;
    el.style.left = `${right + w <= r.width - 8 ? right : Math.max(8, c.left - r.left - w - 8)}px`;
    el.style.top = `${Math.max(8, box.querySelector('.od-plot').offsetTop - 14)}px`;
  };
  const cols = [...box.querySelectorAll('.od-col')];
  cols.forEach((col, i) => {
    const b = B.list[i];
    col.addEventListener('pointerenter', () => show(col));
    col.addEventListener('focus', () => show(col));
    col.addEventListener('blur', hide);
    col.addEventListener('click', () => go(b) && go(b)());
    col.addEventListener('keydown', (ev) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[ev.key];
      if (!step || !cols[i + step]) return;
      ev.preventDefault();
      ev.stopPropagation(); // ←→ 在别处是翻天
      cols[i + step].focus();
    });
  });
  box.querySelector('.od-cols').addEventListener('pointerleave', hide);
}

const paTipHead = (b, a) => `<div class="od-tip-t">${esc(b.title)}${b.part ? '（到现在）' : ''}</div>
  <div class="od-tip-v"><b>${pjNum(paTot(a))}</b><span>次</span></div>`;

// ---------- 项目列表：上面一张图，每行一组小柱子 ----------

/** 一行里的小柱子：每行按自己最高那天画，看的是起伏，多少看下面的数；最高不到 8 次的按 8 次画，只动过一两下的不会顶满格 */
function paMini(p, B, color) {
  const v = B.list.map((b) => paSum(p.acts, b.days));
  const tot = v.map(paTot);
  const max = Math.max(8, ...tot);
  const sum = tot.reduce((a, x) => a + x, 0);
  if (!sum) return `<span class="pj-nil">这 ${B.list.length} ${B.unit}没动</span>`;
  return `<a class="pa-mini" href="${pjHref(p.name)}" style="--c:${color};--n:${B.list.length}" aria-label="${esc(`${p.name} ${B.list.length} ${B.unit}一共 ${sum} 次`)}">${B.list.map((b, i) => `<span data-tip="${esc(`${b.title}\n${tot[i] ? `${pjNum(tot[i])} 次：${paKinds(v[i])}` : '没动'}`)}">${tot[i] ? `<i style="height:${Math.max(9, (tot[i] / max) * 100).toFixed(1)}%"></i>` : ''}</span>`).join('')}</a>
    <small><b>${pjNum(sum)}</b> 次 · 动了 ${tot.filter(Boolean).length} ${B.unit}</small>`;
}

function paListPaint(anim = false) {
  const box = $('[data-pa-list]');
  const ps = PA.list;
  if (!box || !ps) return;
  const B = paBuckets();
  const colors = paColors(ps);
  const at = new Map(ps.map((p) => [p.name, p]));
  const sumOf = (xs) => {
    const out = {};
    for (const p of xs) for (const [d, a] of Object.entries(p.acts)) out[d] = paAdd(a, out[d]);
    return out;
  };
  const all = sumOf(ps);
  const memo = new Map(ps.map((p) => [p.name, new Map(B.list.map((b) => [b.key, paSum(p.acts, b.days)]))]));
  const series = ps.filter((p) => colors[p.name] !== undefined).sort((a, b) => paRecent(b) - paRecent(a))
    .map((p) => ({ k: p.name, label: p.name, color: paColor(p.name, colors), v: (b) => paTot(memo.get(p.name).get(b.key)) }));
  const rest = ps.filter((p) => colors[p.name] === undefined);
  series.push({ k: PA_OTHER, label: '其他项目', color: 'var(--ink-4)', v: (b) => rest.reduce((a, p) => a + paTot(memo.get(p.name).get(b.key)), 0) });
  const opt = {
    B,
    series,
    title: '干活波动',
    acts: (fx) => sumOf(fx ? (fx.k === PA_OTHER ? rest : [at.get(fx.k)]) : ps),
    aria: '每天一根柱子，点一下看那天做了什么',
    legend: true,
    go: (b) => (B.week ? null : () => { location.hash = `#/day/${b.key}`; }),
    tip: (b) => {
      const day = paSum(all, b.days);
      const go = B.week ? '' : '<small class="od-tip-go">点一下看这天做了什么</small>';
      // 只看一个项目时，提示里也先说它
      const one = PA.focus !== PA_OTHER && colors[PA.focus] !== undefined ? at.get(PA.focus) : null;
      if (one) {
        const a = memo.get(one.name).get(b.key);
        return `${paTipHead(b, a)}${paTot(a) ? `<div class="od-tip-seg">${esc(paKinds(a))}</div>` : '<div class="od-tip-more">这个项目没动</div>'}
          ${paTot(day) > paTot(a) ? `<div class="od-tip-more">所有项目一共 ${pjNum(paTot(day))} 次</div>` : ''}${paTot(day) ? go : ''}`;
      }
      const only = PA.focus === PA_OTHER;
      const xs = (only ? rest : ps).map((p) => [p, memo.get(p.name).get(b.key)]).filter(([, a]) => paTot(a)).sort((x, y) => paTot(y[1]) - paTot(x[1]));
      const keep = xs.length > 9 ? 8 : xs.length;
      const sum = only ? xs.reduce((s, [, a]) => paAdd(s, a), paZero()) : day;
      return `${paTipHead(b, sum)}${xs.length ? `<div class="od-tip-ps">${xs.slice(0, keep).map(([p, a]) => `<div class="od-tip-pr">
          <span class="od-tip-pn"><i class="od-sw" style="background:${paColor(p.name, colors)}"></i>${p.traffic_sites?.length ? tvIcon(p.traffic_sites[0]) : ''}<span>${esc(p.name)}</span></span>
          <b>${pjNum(paTot(a))}</b><small>${a[0] ? `提交 ${pjNum(a[0])}` : ''}</small></div>`).join('')}
        ${xs.length > keep ? `<div class="od-tip-more">还有 ${xs.length - keep} 个项目，${pjNum(xs.slice(keep).reduce((s, [, a]) => s + paTot(a), 0))} 次</div>` : ''}</div>
        <div class="od-tip-seg">${esc(paKinds(sum))}</div>` : '<div class="od-tip-more">没有动静</div>'}
        ${xs.length ? go : ''}`;
    },
  };
  PA.anim = anim;
  box.innerHTML = paChart(opt);
  paBind(box, opt, () => paListPaint(true));
  view.querySelectorAll('.pj-row[data-pj] .pj-act').forEach((c) => {
    const p = at.get(c.closest('.pj-row').dataset.pj);
    if (p) c.innerHTML = paMini(p, B, colors[p.name] === undefined ? 'var(--ink-3)' : paColor(p.name, colors));
  });
  const head = $('[data-pa-head]');
  if (head) head.textContent = `干活波动 · ${PA_RANGE.find(([k]) => k === paRange())[1]}`;
}

// ---------- 项目页：动态上面一张图，点一根跳到下面那天 ----------

function paDetailPaint(anim = false) {
  const box = $('[data-pa-one]');
  const d = PA.detail;
  if (!box || !d) return;
  const B = paBuckets();
  const c = paColors()[d.name] === undefined ? 'var(--ink-2)' : paColor(d.name);
  const tone = (p) => `color-mix(in srgb, ${c} ${p}%, var(--raise))`;
  const days = new Map(d.feed.days.map((x) => [x.date, x]));
  const lives = (b) => b.days.flatMap((x) => days.get(x)?.events || []).filter((x) => x.state === 'live');
  const opt = {
    B,
    // 一种颜色三个深浅：提交最深，对话、记录依次变浅
    series: [
      { k: 'git', label: '提交', color: c, v: (b) => paSum(d.acts, b.days)[0] },
      { k: 'talk', label: '和 agent 的对话', color: tone(60), v: (b) => paSum(d.acts, b.days)[1] },
      { k: 'note', label: '记录和办完的待办', color: tone(32), v: (b) => { const a = paSum(d.acts, b.days); return a[2] + a[3]; } },
    ],
    title: '干活波动',
    acts: () => d.acts,
    aria: '每天一根柱子，点一下跳到下面那天的动态',
    legend: false,
    dot: B.week ? null : (b) => lives(b).length > 0,
    go: (b) => (B.week || !days.has(b.key) ? null : () => paJump(b.key)),
    tip: (b) => {
      const a = paSum(d.acts, b.days);
      const ev = b.days.flatMap((x) => days.get(x)?.events || []);
      const list = [...ev].sort((x, y) => (y.state === 'live') - (x.state === 'live'));
      return `${paTipHead(b, a)}${paTot(a) ? `<div class="od-tip-seg pa-kinds">${PA_KIND.map((k, i) => (a[i] ? `<span>${k} <b>${pjNum(a[i])}</b></span>` : '')).join('')}</div>` : '<div class="od-tip-more">没有动静</div>'}
        ${list.length ? `<div class="pa-ev">${list.slice(0, 4).map((x) => `<div class="${x.state === 'live' ? 'live' : ''}"><span>${esc(x.title)}</span></div>`).join('')}${list.length > 4 ? `<small>还有 ${list.length - 4} 件</small>` : ''}</div>` : ''}
        ${!B.week && days.has(b.key) ? '<small class="od-tip-go">点一下跳到下面这天</small>' : ''}`;
    },
  };
  PA.anim = anim;
  box.innerHTML = paChart(opt);
  paBind(box, opt, () => paDetailPaint(true));
}

/** 跳到动态里那天：筛选先放开，折着的那一段先拉开 */
function paJump(date) {
  if ((state.pjF || 'all') !== 'all') {
    state.pjF = 'all';
    pjFeedPaint(PA.detail);
  }
  const day = $(`.pj-day[data-day="${date}"]`);
  if (!day) return;
  const fold = day.closest('details');
  if (fold) fold.open = true;
  day.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  day.classList.remove('hit');
  requestAnimationFrame(() => day.classList.add('hit'));
}
