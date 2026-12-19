// 订单页：上面是看板（合计几格、每天一根的柱子、各项目排行），下面是流水（一单一张卡片，或者一单一行的简表）。
// 数据来自 /api/orders（src/orders.mjs）：shipany 模板的站直接读业务库，库里没金额的站（demoimg.ai）来自飞书群的付款通知。
// #/orders 是全部站，#/orders/<项目> 是一个项目：同一份数据、同一套样子，只是只算这个项目的单。
// 时间段：左边按天看（前一天 / 后一天两个箭头加日期下拉，北京时间的天，柱子换成一小时一根），右边 7/14/30/90 天。
// 天数和数据页、流量页共用（dvDays，按天看是 1）；看的是过去哪一天只记在内存里（OD.day），重开回到今天。
// “隐藏人数”打开时单数、金额一起藏（tvN）。流水上面的来源一行能点，只看这一类来源；搜索只管流水。
// 看板和流水是连着的：点图例里一个项目（一个项目时是新客 / 老客）只看它，柱子、右边排行、流水一起变；
// 点一根柱子只看那天（那个钟头）的流水，再点一下取消；流水上面一排“只看”写着现在筛了什么，每个都能单独去掉。
// 流水是一条时间线：左边时间，右边一单一张卡片，头两行是买了什么和金额、站和类型，下面三栏写全从哪来、付款以前、客户，点开抽屉看全部。

const OD = { data: null, at: 0, ch: '', q: '', limit: 0, day: null, seq: 0, shown: [], project: '', pick: null, focus: '', anim: true };
const OD_TYPE = { 'one-time': '单次购买', subscription: '新订阅', renew: '续费', change: '订阅变更', sub_pay: '订阅付款' };
const OD_SYM = { usd: '$', cny: '¥', eur: '€', gbp: '£', jpy: 'JP¥', hkd: 'HK$' };
const OD_WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const OD_PAST_DAYS = 89; // 和 src/orders.mjs 的 ORDERS_PAST_DAYS 一样
// 来源的几类，顺序就是来源那一行的顺序；没记到放最后
const OD_CH = { ai: 'AI', search: '自然搜索', paid: '付费广告', social: '社交', referral: '引荐', email: '邮件', direct: '直接访问', unknown: '没记到' };
const OD_CONFLICT = '来源冲突';
let odRegion = null;
try {
  odRegion = new Intl.DisplayNames(['zh-CN'], { type: 'region' });
} catch {}

const odHead = (lede) => `<div class="page-head"><div class="ph-title"><h1>订单</h1></div>${lede ? `<p class="lede">${lede}</p>` : ''}</div>`;
function odMoney(minor, cur) {
  if (minor === null || minor === undefined || !cur) return '–';
  const c = String(cur).toLowerCase();
  const v = ['jpy', 'krw'].includes(c) ? pjNum(minor) : (minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return OD_SYM[c] ? `${OD_SYM[c]}${v}` : `${v} ${c.toUpperCase()}`;
}
/** 按币种的合计：{ usd: 30940, cny: 23819 } → “$309.40 + ¥238.19” */
const odSum = (m) => Object.entries(m || {}).sort((a, b) => b[1] - a[1]).map(([c, v]) => odMoney(v, c)).join(' + ') || '$0.00';
/** 小字里用的短写法：上千的不写分（$9,935），不到一千照写（$41.40） */
const odMoneyS = (minor, cur) => {
  const c = String(cur || '').toLowerCase();
  const v = ['jpy', 'krw'].includes(c) ? minor : minor / 100;
  return Math.abs(v) >= 1000 && OD_SYM[c] ? `${OD_SYM[c]}${Math.round(v).toLocaleString('en-US')}` : odMoney(minor, cur);
};
const odSumS = (m) => Object.entries(m || {}).sort((a, b) => b[1] - a[1]).map(([c, v]) => odMoneyS(v, c)).join(' + ') || '$0';
const odCountry = (cc) => {
  if (!cc) return '';
  try {
    return odRegion?.of(cc) || cc;
  } catch {
    return cc;
  }
};
const odName = (o) => o.domain || o.brand || o.site || '未知站点';
const odProject = (o) => o.project || odName(o);
const odDay = (iso) => toDate(new Date(iso));
const odTime = (iso) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** 12 月 6 日 周日 15:25:41 */
const odWhen = (iso, sec = false) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${OD_WEEK[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}${sec ? `:${pad(d.getSeconds())}` : ''}`;
};
/** 两个时间差多少：25 分钟、3 小时 10 分、2 天 7 小时 */
function odGap(ms) {
  if (!Number.isFinite(ms)) return '';
  const m = Math.max(0, Math.round(ms / 60e3));
  if (m < 1) return '不到 1 分钟';
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} 小时${m % 60 ? ` ${m % 60} 分` : ''}`;
  return `${Math.floor(h / 24)} 天${h % 24 ? ` ${h % 24} 小时` : ''}`;
}
/** 一天的叫法：今天、昨天、前天，再往前写日期和星期（北京时间的天） */
const odDayName = (day) => {
  const t = today();
  const d = parseDate(day);
  return day === t ? '今天' : day === addDays(t, -1) ? '昨天' : day === addDays(t, -2) ? '前天' : `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
};
const odDayFull = (day) => `${odDayName(day)}${/日$/.test(odDayName(day)) ? '' : ` ${parseDate(day).getMonth() + 1} 月 ${parseDate(day).getDate()} 日`} ${OD_WEEK[parseDate(day).getDay()]}`;
function odTally(list) {
  const money = {};
  for (const o of list) if (o.amount !== null && o.currency) money[o.currency] = (money[o.currency] || 0) + o.amount;
  return { orders: list.length, first: list.filter((o) => o.first === true).length, returning: list.filter((o) => o.first === false).length, money };
}
const odTallyText = (t) => `${tvN(pjNum(t.orders))} 单 · ${tvN(esc(odSum(t.money)))}${t.orders ? ` · 新客 ${tvN(pjNum(t.first))}` : ''}`;
const odChKey = (o) => o.channel?.key || 'unknown';
const odSourceMatches = (o, key) => key === 'conflict' ? Boolean(o.source_conflict) : odChKey(o) === key;
/** 几单各从哪类来：[[key, 单数]]，按 OD_CH 的顺序 */
function odMix(list) {
  const n = {};
  for (const o of list) n[odChKey(o)] = (n[odChKey(o)] || 0) + 1;
  return Object.keys(OD_CH).filter((k) => n[k]).map((k) => [k, n[k]]);
}
const odMixText = (list) => odMix(list).map(([k, n]) => `${OD_CH[k]} ${tvN(pjNum(n))}`).join(' · ');

/** 正在看的过去某一天；看今天、看几天、或者那天已经超出能看的范围，都是 null */
const odCurDay = () => {
  const d = dvDays() === 1 ? OD.day : null;
  const t = today();
  return d && d < t && d >= addDays(t, -OD_PAST_DAYS) ? d : null;
};

/** project 有值时是这个项目的流水（#/orders/项目）；没值是全部订单。两边同一份数据，两分钟内来回切不重读 */
async function renderOrders({ fresh = false, project = OD.project } = {}) {
  const moved = project !== OD.project;
  OD.project = project;
  if (moved) {
    OD.ch = '';
    OD.q = '';
    OD.limit = 0;
    OD.pick = null;
    OD.focus = '';
    OD.anim = true;
  }
  state.route = { name: 'orders', arg: project || undefined };
  setTab('orders');
  const days = dvDays();
  const day = odCurDay();
  const seq = ++OD.seq;
  const d0 = OD.data;
  if (!fresh && d0 && d0.days === days && (d0.day || null) === (day || null) && Date.now() - OD.at < 120000) {
    odPaint();
    if (moved) window.scrollTo(0, 0);
    return;
  }
  if (!$('.od') || moved) view.innerHTML = `${odHead(project ? `正在读取 ${esc(project)} 的订单…` : '正在读取各站的订单…')}<div class="ts-wait">正在读取…</div>`;
  else $('.od')?.classList.add('busy');
  let d;
  const live = () => seq === OD.seq && state.route?.name === 'orders' && (state.route.arg || '') === project;
  try {
    d = await api(`/api/orders?days=${days}${day ? `&day=${day}` : ''}${fresh ? '&fresh=1' : ''}`);
  } catch (e) {
    if (live()) view.innerHTML = `${odHead('')}<div class="empty"><b>读不到订单</b>${esc(e.message)}</div>`;
    return;
  }
  if (!live() || dvDays() !== d.days || (odCurDay() || null) !== (d.day || null)) return;
  OD.data = d;
  OD.at = Date.now();
  OD.pick = null;
  OD.anim = true;
  odPaint();
}

const odKey = (s) => s.domain || s.brand || s.site || '';

function odLede(d) {
  if (d.day) {
    const t = d.total;
    const p = d.prev;
    return `${esc(odDayFull(d.day))}：<b>${tvN(pjNum(t.orders))}</b> 单，${tvN(esc(odSum(t.money)))}${t.orders ? `，新客 ${tvN(pjNum(t.first))}、老客 ${tvN(pjNum(t.returning))}` : ''}${p ? `；前一天 ${tvN(pjNum(p.orders))} 单，${tvN(esc(odSum(p.money)))}` : ''}。`;
  }
  const t = d.today;
  const parts = [`今天 <b>${tvN(pjNum(t.orders))}</b> 单，${tvN(esc(odSum(t.money)))}${t.orders ? `，新客 ${tvN(pjNum(t.first))}、老客 ${tvN(pjNum(t.returning))}` : ''}`];
  if (d.yesterday) parts.push(`昨天 ${tvN(pjNum(d.yesterday.orders))} 单，${tvN(esc(odSum(d.yesterday.money)))}`);
  if (d.days > 2) parts.push(`最近 ${d.days} 天一共 ${tvN(pjNum(d.total.orders))} 单，${tvN(esc(odSum(d.total.money)))}`);
  return `${parts.join('；')}。`;
}

/** 时间段：按天看（两个箭头、日期下拉）+ 7/14/30/90 天。看几天时下拉写“按天看”，箭头从今天出发 */
function odTimeCtl(d) {
  const t = today();
  const cur = d.days === 1 ? d.day || t : null;
  const oldest = addDays(t, -OD_PAST_DAYS);
  const older = cur ? (cur > oldest ? addDays(cur, -1) : null) : addDays(t, -1);
  const newer = cur ? (cur < t ? addDays(cur, 1) : null) : t;
  const step = (to, dir) => {
    const what = dir < 0 ? '前一天' : '后一天';
    const tip = to ? `${cur ? what : '看'}：${odDayFull(to)}` : dir < 0 ? `最多往回看 ${OD_PAST_DAYS} 天` : '已经是今天了';
    return `<button type="button" class="dm-dstep" data-od-day="${to || ''}" aria-label="${what}" title="${esc(tip)}"${to ? '' : ' disabled'}>${chev(dir)}</button>`;
  };
  const list = Array.from({ length: OD_PAST_DAYS + 1 }, (_, i) => addDays(t, -i));
  const opts = `${cur ? '' : '<option value="" selected disabled hidden>按天看</option>'}${list.map((x) => `<option value="${x}"${x === cur ? ' selected' : ''}>${esc(odDayName(x))}${/日$/.test(odDayName(x)) ? ` ${OD_WEEK[parseDate(x).getDay()]}` : ''}</option>`).join('')}`;
  return `<div class="dm-dnav${cur ? ' on' : ''}" role="group" aria-label="按天看">
      <span class="dm-dsteps">${step(older, -1)}${step(newer, 1)}</span>
      <select class="dm-dsel" data-od-day-sel aria-label="看哪一天（北京时间）" title="北京时间的一天；最多往回看 ${OD_PAST_DAYS} 天">${opts}</select>
    </div>
    <div class="seg" role="group" aria-label="看最近几天">${[[7, '7 天'], [14, '14 天'], [30, '30 天'], [90, '90 天']].map(([n, label]) => `<button data-od-days="${n}"${n === d.days ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`).join('')}</div>`;
}

/** 来源那一行：一条按单数分段的细条，下面每类几单，点一类只看它 */
function odMixBar(list) {
  const mix = odMix(list);
  if (!list.length) return '';
  const known = list.filter((o) => odChKey(o) !== 'unknown').length;
  const conflicts = list.filter((o) => o.source_conflict).length;
  const conflictOnly = OD.ch === 'conflict';
  return `<div class="od-mix">
    <span class="od-mix-l" title="客户第一次来时记下的来源，按单数">从哪来</span>
    <div class="od-mix-bar" aria-hidden="true">${mix.map(([k, n]) => `<i class="od-ch-${k}" style="flex:${n}"></i>`).join('')}</div>
    <div class="od-mix-keys" role="group" aria-label="只看哪类来源">${mix.map(([k, n]) => `<button class="od-mix-k${OD.ch === k ? ' on' : ''}" data-od-ch="${k}"><i class="od-dot od-ch-${k}"></i>${OD_CH[k]}<small>${tvN(pjNum(n))}</small></button>`).join('')}</div>
    ${conflicts ? `<button type="button" class="od-mix-k od-mix-conflict${conflictOnly ? ' on' : ''}" data-od-ch="conflict" aria-pressed="${conflictOnly}" title="只看记录的来源和引荐站指向不同渠道的订单">${OD_CONFLICT}<small>${tvN(pjNum(conflicts))} 单</small></button>` : ''}
    ${known < list.length ? `<span class="od-mix-n">${tvN(pjNum(known))} / ${tvN(pjNum(list.length))} 单记到了来源</span>` : ''}
  </div>`;
}

const odConflictText = ({ source, referrer }) => `原始来源为 ${source.label} · ${source.detail}，按引荐站 ${referrer.detail} 计入${referrer.label}`;
const odConflictTag = (o) => o.source_conflict ? `<span class="od-tag od-conflict" title="${esc(odConflictText(o.source_conflict))}">${OD_CONFLICT}</span>` : '';

/** 来源的小标：类别加原始来源（chatgpt.com、google / cpc） */
function odChTag(o) {
  const k = odChKey(o);
  const c = o.channel;
  const detail = c?.detail || '';
  const tip = k === 'unknown' ? (c ? '这个客户来的时候没记下来源' : '这单没带来源信息') : `${OD_CH[k]}${detail ? ` · ${detail}` : ''}${c?.late ? '（注册后才记到）' : ''}${o.src?.landing ? `，落地页 ${o.src.landing}` : ''}`;
  return `<span class="od-src" title="${esc(tip)}"><b><i class="od-dot od-ch-${k}"></i>${OD_CH[k]}</b>${detail || o.src?.landing ? `<small>${esc(detail || o.src.landing)}</small>` : ''}${odConflictTag(o)}</span>`;
}

function odRow(o, i, withDate) {
  const paid = o.paid_amount !== null && o.paid_amount !== undefined && (o.paid_amount !== o.amount || o.paid_currency !== o.currency)
    ? `<small>实付 ${tvN(esc(odMoney(o.paid_amount, o.paid_currency)))}</small>` : '';
  const what = [OD_TYPE[o.type] || o.type, o.interval === 'month' ? '月付' : o.interval === 'year' ? '年付' : '', o.credits ? `${pjNum(o.credits)} 积分` : '', o.provider].filter(Boolean).join(' · ');
  const tag = o.seq > 1 ? `<span class="od-tag" title="这个客户付款成功的第 ${o.seq} 单">第 ${o.seq} 单</span>`
    : o.first === true ? '<span class="od-tag new" title="这个客户第一次付款">新客</span>' : o.first === false ? '<span class="od-tag">老客</span>' : '<span class="od-tag dim">不确定</span>';
  const cc = o.country ? `<span class="od-cc" title="${esc(odCountry(o.country))}">${esc(o.country)}</span>` : '<span class="od-cc dim" title="支付渠道没给国家">--</span>';
  const name = odName(o);
  const plan = o.plan && o.plan !== o.product && !String(o.product || '').includes(o.plan) ? ` / ${o.plan}` : '';
  const q = esc(odQ(o));
  const inv = o.invoice_url ? `<a class="od-inv" href="${esc(o.invoice_url)}" target="_blank" rel="noreferrer noopener" title="打开支付渠道的账单页">账单</a>` : '';
  const d = new Date(o.at);
  return `<div class="od-row" data-q="${q}" data-od-i="${i}" style="--pc:${odCardColor(o)}" role="button" tabindex="0" aria-label="看这单的详情">
    <time class="od-t" datetime="${esc(o.at)}">${withDate ? `<small>${d.getMonth() + 1}-${pad(d.getDate())}</small>` : ''}${odTime(o.at)}</time>
    <span class="od-site">${name.includes('.') ? tvIcon(name) : ''}<span>${esc(name)}</span></span>
    <span class="od-amt"><b>${tvN(esc(odMoney(o.amount, o.currency)))}</b>${paid}</span>
    <span class="od-what"><b>${esc(o.product || '（没写商品）')}${esc(plan)}</b><small>${esc(what)}${o.source === 'feishu' ? ' · 飞书通知' : ''}</small></span>
    <span class="od-tags">${tag}${cc}</span>
    ${odChTag(o)}
    <span class="od-who"><b>${esc(o.name || '（没有名字）')}</b>${o.email ? `<small>${esc(o.email)}</small>` : ''}</span>
    <span class="od-end">${inv}</span>
  </div>`;
}

function odFoot(d) {
  const db = d.sites.filter((s) => s.source === 'db' && !s.error).length;
  const f = d.feishu || {};
  const fs = d.sites.filter((s) => s.source === 'feishu').map(odKey);
  const chats = (f.chats || []).map((c) => c.name).filter(Boolean);
  const errs = d.sites.filter((s) => s.error && !s.needs_sql).map(odKey);
  const sql = d.sites.filter((s) => s.needs_sql).map(odKey);
  const last = f.last_run?.finished_at || f.last_run?.started_at;
  const feishu = !f.available
    ? `飞书付款通知还没接上（${esc(f.reason || '没有归档')}），${esc(fs.join('、') || '库里没有金额的站')}的订单看不到。`
    : !chats.length
      ? `${esc(fs.join('、') || '库里没有金额的站')}的订单来自飞书群的付款通知，但你的飞书应用机器人还不在任何群里：在飞书群右上角“添加群成员”里搜它加进来，十分钟内就会同步过来。`
      : `${esc(fs.join('、') || '库里没有金额的站')}的订单来自飞书群“${esc(chats.join('”“'))}”的付款通知，每 10 分钟同步一次${last ? `，${esc(dvAge(last).replace('更新', '同步'))}` : ''}。`;
  return `<p class="pj-note dv-foot">${db} 个站直接读业务库（只读），金额是标价，实付不一样（带税、换了币种）时下面小字写实付。${feishu}${sql.length ? ` ${esc(sql.join('、'))} 的库里还没装订单函数：执行仓库 docs/supabase-orders-shipany.sql（文件开头写着要按站替换的占位，说明见 docs/manual.md 的“订单”）。` : ''}${errs.length ? ` ${esc(errs.join('、'))} 这次没读到。` : ''} 来源是客户第一次来时站点代码记下的（链接上的 utm、引荐站、落地页），“没记到”是站点还没记这一项、或者客户在开始记以前就来过。时间是北京时间。${d.sites.find((s) => s.fetched_at)?.fetched_at ? ` ${esc(dvAge(d.sites.find((s) => s.fetched_at).fetched_at))}。` : ''}</p>`;
}

// ---------- 一单的详情：右边抽屉和项目流水里的卡片用同一份 ----------

/** 落地页做成能点的链接：/pricing → https://站/pricing */
function odLanding(o) {
  const l = o.src?.landing;
  if (!l) return '';
  const href = /^https?:\/\//.test(l) ? l : l.startsWith('/') && o.domain ? `https://${o.domain}${l}` : '';
  return href ? `<a href="${esc(href)}" target="_blank" rel="noreferrer noopener">${esc(l)}</a>` : esc(l);
}
const odRow2 = (label, value, tip = '') => (value ? `<dt>${label}</dt><dd${tip ? ` title="${esc(tip)}"` : ''}>${value}</dd>` : '');
const odDl = (rows) => rows.map((r) => odRow2(...r)).join('');

/**
 * 一单能说的都拿出来：{ what, plan, paid, srcNote, srcShort, sections: [{ key, title, rows: [[名字, html, 提示]], note }] }。
 * 没有的项不出现；整段没有的段落只留“从哪来”（写清为什么没记到）
 */
function odFacts(o) {
  const ch = o.channel;
  const k = odChKey(o);
  const at = Date.parse(o.at);
  const paid = o.paid_amount !== null && o.paid_amount !== undefined && (o.paid_amount !== o.amount || o.paid_currency !== o.currency) ? `实付 ${tvN(esc(odMoney(o.paid_amount, o.paid_currency)))}` : '';
  const what = [OD_TYPE[o.type] || o.type, o.interval === 'month' ? '月付' : o.interval === 'year' ? '年付' : '', o.credits ? `${pjNum(o.credits)} 积分` : ''].filter(Boolean).join(' · ');
  // 飞书卡片的计费周期是一段日期（2026年12月4日 … → 2027年12月4日 …），单独一行
  // 单次购买的起止是同一刻，不写
  const period = o.interval && !['month', 'year'].includes(o.interval) && new Set(String(o.interval).split(/\s*→\s*/)).size > 1 ? o.interval : '';
  const plan = o.plan && o.plan !== o.product && !String(o.product || '').includes(o.plan) ? ` / ${o.plan}` : '';
  // 客户：第几单、一共几单、一共付了多少
  const seqText = o.seq ? `第 ${o.seq} 单${o.user_orders > o.seq ? `，到现在一共 ${o.user_orders} 单` : ''}` : o.first === true ? '第一次付款' : o.first === false ? '付过钱的老客' : '';
  const total = o.user_paid && o.user_orders > 1 ? `${tvN(esc(odMoney(o.user_paid, o.currency)))}（标价加起来）` : '';
  // 从哪来
  const old = o.source === 'feishu' && !ch;
  const chText = ch ? `<span class="od-chip-b od-ch-${k}"><i class="od-dot od-ch-${k}"></i>${OD_CH[k]}</span>${ch.detail ? ` ${esc(ch.detail)}` : ''}${ch.late ? '<small class="od-dd-note">注册后才记到，可能不是第一次来时的来源</small>' : ''}` : '';
  const last = o.last_channel && o.last_channel.key !== 'unknown' && (o.last_channel.key !== k || o.last_channel.detail !== ch?.detail)
    ? `<i class="od-dot od-ch-${o.last_channel.key}"></i>${OD_CH[o.last_channel.key] || ''}${o.last_channel.detail ? ` · ${esc(o.last_channel.detail)}` : ''}${o.last_channel.landing ? `<small class="od-dd-note">那次打开的是 ${esc(o.last_channel.landing)}</small>` : ''}` : '';
  const utm = [o.src?.source && `utm_source=${o.src.source}`, o.src?.medium && `utm_medium=${o.src.medium}`].filter(Boolean).join('　');
  const srcNote = old ? '这张飞书通知是旧样子，没写来源；站点代码更新后的新订单才有。'
    : k === 'unknown' ? '没记到来源：这个站还没在客户第一次来时记下来源（utm、引荐站、落地页），或者这个客户在开始记以前就来过。' : '';
  const srcShort = old ? '旧通知没写来源' : k === 'unknown' ? '站点没记下这位客户的来源' : '';
  // 付款前
  const signup = o.signup_at ? `${esc(odWhen(o.signup_at))}<small class="od-dd-note">注册后 ${odGap(at - Date.parse(o.signup_at))}付的款</small>` : '';
  const firstVisit = o.src?.first_visit ? `${esc(odWhen(o.src.first_visit))}<small class="od-dd-note">第一次来以后 ${odGap(at - Date.parse(o.src.first_visit))}付的款</small>` : '';
  const tasks = o.tasks_text ? esc(o.tasks_text) : o.tasks_before !== null && o.tasks_before !== undefined ? `${pjNum(o.tasks_before)} 次` : '';
  return {
    what, plan, paid, srcNote, srcShort,
    sections: [
      { key: 'who', title: '客户', rows: [
        ['名字', esc(o.name || '（没有名字）')],
        ['邮箱', o.email ? esc(o.email) : ''],
        ['国家', o.country ? `${esc(odCountry(o.country))}（${esc(o.country)}）` : '支付渠道没给'],
        ['第几单', seqText ? `${o.seq === 1 || (!o.seq && o.first) ? '<span class="od-tag new">新客</span> ' : ''}${esc(seqText)}` : ''],
        ['一共付了', total],
      ] },
      { key: 'src', title: '从哪来', note: srcNote, rows: [
        ['来源', chText || '<span class="od-dd-dim">没记到</span>'],
        [OD_CONFLICT, o.source_conflict ? esc(odConflictText(o.source_conflict)) : ''],
        ['最近来源', last, '最后一次带着广告或链接参数来时的来源'],
        ['落地页', odLanding(o), '第一次来时打开的页面'],
        ['引荐站', o.src?.referrer ? esc(o.src.referrer) : '', '浏览器给的来路（ChatGPT 常常不给）'],
        ['广告系列', o.src?.campaign ? esc(o.src.campaign) : ''],
        ['链接参数', utm ? esc(utm) : ''],
      ] },
      { key: 'before', title: '付款以前', rows: [
        ['第一次来', firstVisit],
        ['注册', signup],
        ['付款前生成', tasks, '付款以前发起的生成任务'],
        ['常用模型', o.models ? esc(o.models) : '', '付款以前用得最多的模型'],
        ['用掉积分', o.credits_before ? esc(o.credits_before) : '', '付款以前用掉的积分（退回的已扣掉）：看是不是先把免费积分用完了才买'],
      ] },
      { key: 'order', title: '这一单', rows: [
        ['付款时间', esc(odWhen(o.at, true))],
        ['支付渠道', o.provider ? esc(o.provider) : ''],
        ['计费周期', period ? esc(period) : ''],
        ['订单号', o.order_no ? `<code>${esc(o.order_no)}</code>` : ''],
        ['账单', o.invoice_url ? `<a href="${esc(o.invoice_url)}" target="_blank" rel="noreferrer noopener">打开支付渠道的账单页</a>` : ''],
        ['站', esc(odName(o))],
        ['数据来自', o.source === 'feishu' ? '飞书群的付款通知' : '站点的业务库（只读）'],
      ] },
    ].map((x) => ({ ...x, rows: x.rows.filter((r) => r[1]) })).filter((x) => x.rows.length || x.note),
  };
}

function odOpen(o) {
  if (!o) return;
  const f = odFacts(o);
  const proj = odProject(o);
  drawer.innerHTML = `<div class="od-detail">
    <div class="bar">
      <span class="stamp">${esc(odWhen(o.at, true))} · ${esc(odName(o))}</span>
      <span class="grow"></span>
      <a class="btn small" href="${odHref(proj)}" data-close title="这个项目的订单一张张往下看">看 ${esc(proj)} 的流水</a>
      <button class="icon-btn" data-close aria-label="关闭"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" stroke-linecap="round"/></svg></button>
    </div>
    <div class="od-d-head">
      <b class="od-d-amt">${tvN(esc(odMoney(o.amount, o.currency)))}</b>
      <div><b>${esc(o.product || '（没写商品）')}${esc(f.plan)}</b><small>${esc(f.what)}${f.paid ? `，${f.paid}` : ''}</small></div>
    </div>
    <h4>从进来到付款</h4>
    <div class="od-d-path" style="--pc:${odCardColor(o)}">${odPath(o, f)}</div>
    ${f.sections.map((x) => `<h4>${x.title}</h4><dl class="od-dl">${odDl(x.rows)}</dl>${x.note ? `<p class="od-d-note">${x.note}</p>` : ''}`).join('')}
  </div>`;
  drawer.classList.add('on');
  drawer.setAttribute('aria-hidden', 'false');
  scrim.classList.add('on');
  drawer.scrollTop = 0;
  drawer.dataset.id = '';
  drawer.querySelector('button[data-close]')?.focus();
}

// 订单详情开着时按 Esc 关掉（记录的抽屉 app.js 自己管）
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !ev.isComposing && drawer.classList.contains('on') && drawer.querySelector('.od-detail')) closeDrawer();
});

// ---------- 按项目：项目卡片 → 点进去是这个项目的流水 ----------

const odHref = (project) => `#/orders/${encodeURIComponent(project)}`;

/** 各项目这段时间的合计：[{ project, domains, orders: [...] }]，单多的在前；这段时间没单的项目也列（放后面） */
function odProjects(d, orders) {
  const by = new Map();
  const get = (p) => {
    if (!by.has(p)) by.set(p, { project: p, domains: new Set(), orders: [], errors: [] });
    return by.get(p);
  };
  for (const s of d.sites) {
    const g = get(s.project || odKey(s));
    g.domains.add(odKey(s));
    if (s.error) g.errors.push(`${odKey(s)}：${s.needs_sql ? '库里还没装订单函数' : s.error}`);
  }
  for (const o of orders) {
    const g = get(odProject(o));
    g.domains.add(odName(o));
    g.orders.push(o);
  }
  const usd = (g) => g.orders.reduce((n, o) => n + (o.currency === 'usd' && o.amount ? o.amount : 0), 0);
  return [...by.values()].map((g) => ({ ...g, domains: [...g.domains] }))
    .sort((a, b) => b.orders.length - a.orders.length || usd(b) - usd(a) || a.project.localeCompare(b.project));
}

/** 国旗：两位国家代码 → 🇪🇸（系统不认国旗时显示成两个字母，照样能看） */
const odFlag = (cc) => (/^[A-Za-z]{2}$/.test(cc || '') ? String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 127397 + c.charCodeAt(0))) : '');
/** 卡片里的短时间：和付款同一天只写钟点，不同天写 12/4 18:01，不是同一年再带上年 */
function odAtS(iso, ref) {
  const t = new Date(iso);
  const r = new Date(ref);
  const hm = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  if (toDate(t) === toDate(r)) return hm;
  return `${t.getFullYear() !== r.getFullYear() ? `${t.getFullYear()}/` : ''}${t.getMonth() + 1}/${t.getDate()} ${hm}`;
}
const odLinkIc = '<svg class="od-ext" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5h5v5M9.5 2.5 3 9"/></svg>';

/**
 * 卡片第一栏：从哪来。来源（类别和原始来源）写大，下面落地页、引荐站、广告系列、链接参数、最近一次从哪来；
 * 没有的项不写，什么都没记到时写清是站点没记
 */
function odCardSrc(o) {
  const k = odChKey(o);
  const ch = o.channel;
  const f = odFacts(o);
  const s = o.src || {};
  const lead = k === 'unknown'
    ? `<span class="od-pill od-ch-unknown" title="${esc(f.srcNote)}"><i class="od-dot"></i>没记到</span><small>${esc(f.srcShort)}</small>`
    : `<span class="od-pill od-ch-${k}"><i class="od-dot"></i>${OD_CH[k]}</span>${ch?.detail ? `<b>${esc(ch.detail)}</b>` : ''}${ch?.late ? '<small title="注册以后才记到的，可能不是第一次来时的来源">注册后才记到</small>' : ''}`;
  const land = odLanding(o);
  const utm = [s.source && `utm_source=${s.source}`, s.medium && `utm_medium=${s.medium}`].filter(Boolean).join('  ');
  const last = o.last_channel && o.last_channel.key !== 'unknown' && (o.last_channel.key !== k || o.last_channel.detail !== ch?.detail)
    ? `<i class="od-dot od-ch-${o.last_channel.key}"></i>${OD_CH[o.last_channel.key] || ''}${o.last_channel.detail ? ` · ${esc(o.last_channel.detail)}` : ''}` : '';
  const rows = [
    ['落地页', land, '第一次来时打开的页面', 'land'],
    ['引荐站', s.referrer && s.referrer !== ch?.detail ? esc(s.referrer) : '', '浏览器给的来路'],
    ['广告系列', s.campaign ? esc(s.campaign) : '', 'utm_campaign'],
    ['链接参数', utm && (s.medium || s.source !== ch?.detail) ? esc(utm) : '', '链接上带的 utm 参数'],
    ['原始来源', o.source_conflict && !s.source ? esc(o.source_conflict.source.detail) : '', '付款通知记录的来源'],
    ['最近一次', last, '最后一次带着广告或链接参数来时的来源'],
  ].filter((r) => r[1]);
  return `<section class="od-cs od-cs-src od-ch-${k}"><h5>从哪来</h5>
    <div class="od-cs-lead">${lead}${odConflictTag(o)}</div>
    ${rows.length ? `<dl>${rows.map(([l, v, tip, cls]) => `<dt>${l}</dt><dd${cls ? ` class="${cls}"` : ''} title="${esc(tip)}">${v}${cls === 'land' && /<a /.test(v) ? odLinkIc : ''}</dd>`).join('')}</dl>` : ''}
  </section>`;
}

/**
 * 从进来到付款的路：进来（从哪来）→ 注册 → 付款，三个点连成一条线。
 * 线上写隔了多久；注册到付款那段线下写这中间用了什么（生成几次、常用模型、用掉的积分）。
 * 没记到的那步是空心虚线点、写“没记到”，不知道隔多久的那段线是虚线。卡片头上和详情里都用它
 */
function odPath(o, f = odFacts(o)) {
  const k = odChKey(o);
  const ch = o.channel;
  const at = Date.parse(o.at);
  const first = o.src?.first_visit ? Date.parse(o.src.first_visit) : NaN;
  const signup = o.signup_at ? Date.parse(o.signup_at) : NaN;
  const hasFirst = Number.isFinite(first);
  const hasSign = Number.isFinite(signup);
  const node = (cls, label, value, tip) => `<span class="od-jr-n ${cls}" title="${esc(tip)}"><span class="od-jr-l"><i></i>${label}</span><b>${value}</b></span>`;
  const link = (gap, use, tip) => `<span class="od-jr-c${gap ? '' : ' un'}"${tip ? ` title="${esc(tip)}"` : ''}><span class="od-jr-ln">${gap ? `<em>${gap}</em>` : ''}</span>${use ? `<small>${use}</small>` : ''}</span>`;
  // 进来：从哪来，第一次来的时间写在“进来”后面
  const src = k === 'unknown'
    ? node('un', '进来', '没记到', f.srcNote)
    : node(`src od-ch-${k}`, `进来${hasFirst ? `<small>${esc(odAtS(o.src.first_visit, o.at))}</small>` : ''}`, `${OD_CH[k]}${ch?.detail ? ` · ${esc(ch.detail)}` : ''}`,
      [`${OD_CH[k]}${ch?.detail ? ` · ${ch.detail}` : ''}${ch?.late ? '（注册后才记到，可能不是第一次来时的来源）' : ''}`, o.src?.landing ? `落地页 ${o.src.landing}` : '', hasFirst ? `第一次来 ${odWhen(o.src.first_visit)}` : ''].filter(Boolean).join('\n'));
  const reg = hasSign ? node('', '注册', esc(odAtS(o.signup_at, o.at)), `注册 ${odWhen(o.signup_at)}`) : node('un', '注册', '没记到', '没记到注册时间');
  const pay = node('pay', '付款', esc(odAtS(o.at, o.at)), `付款 ${odWhen(o.at)}`);
  // 两段线：进来 → 注册、注册 → 付款（没记到注册时，第二段写第一次来到付款）
  const gap1 = hasFirst && hasSign && signup >= first ? odGap(signup - first) : '';
  const gap2 = hasSign ? odGap(at - signup) : hasFirst ? odGap(at - first) : '';
  const tasks = o.tasks_text ? esc(o.tasks_text) : o.tasks_before !== null && o.tasks_before !== undefined ? `${tvN(pjNum(o.tasks_before))} 次` : '';
  const use = [tasks && `生成 ${tasks}`, o.models && `常用 ${esc(o.models)}`, o.credits_before && `用掉积分 ${esc(o.credits_before)}`].filter(Boolean);
  const useTip = [tasks && `付款以前生成 ${o.tasks_text || `${o.tasks_before} 次`}`, o.models && `常用 ${o.models}`, o.credits_before && `用掉积分 ${o.credits_before}`].filter(Boolean).join('，');
  const tip2 = gap2 ? `${hasSign ? '注册' : '第一次来'}以后 ${gap2}付的款${useTip ? `；这中间${useTip}` : ''}` : useTip;
  return `<div class="od-jr">${src}${link(gap1, '', gap1 ? `第一次来以后 ${gap1}注册` : '')}${reg}${link(gap2, use.join(' · '), tip2)}${pay}</div>`;
}

/** 卡片第三栏：客户。名字、邮箱，国家和第几单，买过不止一次的写一共付了多少 */
function odCardWho(o) {
  const flag = odFlag(o.country);
  const seq = o.seq ? `第 ${o.seq} 单` : o.first === true ? '第一次付款' : o.first === false ? '付过钱的老客' : '';
  const more = o.user_orders > (o.seq || 1) ? `到现在 ${o.user_orders} 单` : '';
  const total = o.user_paid && o.user_orders > 1 ? `一共付了 <b>${tvN(esc(odMoney(o.user_paid, o.currency)))}</b>` : '';
  const line = [o.country ? `${flag ? `<i class="od-flag" aria-hidden="true">${flag}</i>` : ''}${esc(odCountry(o.country))}` : '', seq, more].filter(Boolean).join('<i>·</i>');
  return `<section class="od-cs od-cs-who"><h5>客户</h5>
    <b class="od-cw-n">${esc(o.name || '（没有名字）')}</b>
    ${o.email ? `<span class="od-cw-e">${esc(o.email)}</span>` : ''}
    ${line ? `<span class="od-cw-x">${line}</span>` : ''}
    ${total ? `<span class="od-cw-x">${total}</span>` : ''}
  </section>`;
}

/** 一单在看板里的颜色：全部订单时是项目的颜色，一个项目时是新客 / 老客，和上面柱子里的那一段同色 */
const odCardColor = (o) => (OD.project ? (o.first === true ? 'var(--od-new)' : o.first === false ? 'var(--od-old)' : 'var(--ink-4)') : odColor(odProject(o)));

/**
 * 流水里的一单：时间线上的一张卡片。头两行是买了什么和金额、站和类型（右边订单号和账单），
 * 中间是从进来到付款的路；下面两栏写全：从哪来、客户。点开抽屉看全部
 */
function odCard(o, i) {
  const f = odFacts(o);
  const name = odName(o);
  const tag = o.seq > 1 ? `<span class="od-tag" title="这个客户付款成功的第 ${o.seq} 单">第 ${o.seq} 单</span>` : o.first === true ? '<span class="od-tag new" title="这个客户第一次付款">新客</span>' : o.first === false ? '<span class="od-tag">老客</span>' : '';
  const site = OD.project ? `<span>${esc(name)}</span>` : `<a class="od-card-site" href="${odHref(odProject(o))}" title="看 ${esc(odProject(o))} 的看板和流水">${esc(name)}</a>`;
  const sub = [site, esc(f.what), o.provider ? esc(o.provider) : '', o.source === 'feishu' ? '飞书通知' : ''].filter(Boolean).join('<i>·</i>');
  const meta = [o.order_no ? `<code title="订单号 ${esc(o.order_no)}">${esc(o.order_no)}</code>` : '',
    o.invoice_url ? `<a href="${esc(o.invoice_url)}" target="_blank" rel="noreferrer noopener" title="打开支付渠道的账单页">账单${odLinkIc}</a>` : ''].filter(Boolean).join('<i>·</i>');
  return `<article class="od-card" data-od-i="${i}" style="--pc:${odCardColor(o)}" tabindex="0" role="button" aria-label="${esc(`${odTime(o.at)} ${name} ${odMoney(o.amount, o.currency)} ${o.product || ''}，看详情`)}">
    <time class="od-card-t" datetime="${esc(o.at)}">${odTime(o.at)}</time>
    <header class="od-card-h">
      <span class="od-card-ic">${name.includes('.') ? tvIcon(name) : `<span class="tv-ic"><b>${esc((name[0] || '?').toUpperCase())}</b></span>`}</span>
      <span class="od-card-what"><b>${esc(o.product || '（没写商品）')}${esc(f.plan)}</b>${tag}</span>
      <span class="od-card-amt">${f.paid ? `<small>${f.paid}</small>` : ''}<b>${tvN(esc(odMoney(o.amount, o.currency)))}</b></span>
      <span class="od-card-sub">${sub}</span>
      ${meta ? `<span class="od-card-meta">${meta}</span>` : ''}
      ${odPath(o, f)}
    </header>
    <div class="od-card-b">${odCardSrc(o)}${odCardWho(o)}</div>
  </article>`;
}

// ---------- 页面：看板 + 流水 ----------

/** 本机记住的两个选择：柱子画金额还是单数，流水用卡片还是简表 */
function odPref(key, ok, def) {
  try {
    const v = localStorage.getItem(key);
    return ok.includes(v) ? v : def;
  } catch {
    return def;
  }
}
function odSetPref(key, v) {
  try {
    localStorage.setItem(key, v);
  } catch {}
}
const odMetric = () => odPref('jot.odMetric', ['money', 'orders'], 'money');
const odView = () => odPref('jot.odFlow', ['card', 'row'], 'card');
const odStep = () => (odView() === 'card' ? 40 : 200);

/** 柱子用哪个币种画：这段时间金额最多的那个（基本都是美元），别的币种只在合计里 */
const odCur = (list) => Object.entries(odTally(list).money).sort((a, b) => b[1] - a[1])[0]?.[0] || 'usd';
/** 新客、老客、不确定三段，柱子从下往上就是这个顺序 */
const OD_SEG = [['new', '新客', (o) => o.first === true], ['old', '老客', (o) => o.first === false], ['unk', '不确定', (o) => o.first !== true && o.first !== false]];

/** 每个项目一个固定颜色（--cc1..8，深浅两套都校过色弱区分度）：第一次见到时按金额从大到小拿空着的颜色，
 *  之后一直用这个（记在本机 jot.odColors），换时间段、换天不会变色。8 个都占了时，只让出这段时间没单的项目的颜色；
 *  还拿不到的算“其他”，灰色 */
const OD_NCOLOR = 8;
function odColors(d) {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem('jot.odColors') || '{}') || {};
  } catch {}
  const cur = odCur(d.orders);
  const by = new Map();
  for (const o of d.orders) {
    const r = by.get(odProject(o)) || { v: 0, n: 0 };
    r.v += o.currency === cur && o.amount ? o.amount : 0;
    r.n += 1;
    by.set(odProject(o), r);
  }
  const owner = new Map();
  for (const [p, i] of Object.entries(saved)) if (Number.isInteger(i) && i >= 0 && i < OD_NCOLOR && !owner.has(i)) owner.set(i, p);
  let changed = false;
  for (const [p] of [...by].sort((a, b) => b[1].v - a[1].v || b[1].n - a[1].n)) {
    if (owner.get(saved[p]) === p) continue;
    let i = [...Array(OD_NCOLOR).keys()].find((k) => !owner.has(k));
    if (i === undefined) i = [...owner].find(([, q]) => !by.has(q))?.[0];
    if (i === undefined) break;
    if (owner.has(i)) delete saved[owner.get(i)];
    owner.set(i, p);
    saved[p] = i;
    changed = true;
  }
  if (changed) {
    try {
      localStorage.setItem('jot.odColors', JSON.stringify(saved));
    } catch {}
  }
  return new Map([...owner].map(([i, p]) => [p, i]));
}
const odColor = (p) => (OD.colors?.has(p) ? `var(--cc${OD.colors.get(p) + 1})` : 'var(--ink-4)');

/** 柱子按什么叠：全部订单时按项目（颜色固定，从下往上按颜色顺序），一个项目时按新客 / 老客 */
function odSeries(list) {
  if (OD.project) return OD_SEG.map(([k, label, f]) => ({ k, label, f, color: k === 'unk' ? 'var(--ink-4)' : `var(--od-${k})` }));
  const present = new Set(list.map(odProject));
  const named = [...(OD.colors || [])].filter(([p]) => present.has(p)).sort((a, b) => a[1] - b[1]);
  const has = new Set(named.map(([p]) => p));
  const s = named.map(([p, i]) => ({ k: `p${i}`, label: p, f: (o) => odProject(o) === p, color: `var(--cc${i + 1})` }));
  if ([...present].some((p) => !has.has(p))) s.push({ k: 'other', label: '其他', f: (o) => !has.has(odProject(o)), color: 'var(--ink-4)' });
  return s;
}

/** 这一页算哪些单：全部，或者只算这个项目 */
const odScope = (d) => (OD.project ? d.orders.filter((o) => odProject(o) === OD.project) : d.orders);

/** 柱子：看几天时一天一根（最早那天到今天），按天看时一小时一根 */
function odBuckets(d, orders) {
  const t = today();
  if (d.days === 1) {
    const day = d.day || t;
    const nowH = day === t ? new Date().getHours() : 24;
    const list = Array.from({ length: 24 }, (_, h) => ({ key: h, title: `${odDayName(day)} ${h}:00–${h}:59`, part: h === nowH, future: h > nowH, orders: [] }));
    for (const o of orders) if (odDay(o.at) === day) list[new Date(o.at).getHours()].orders.push(o);
    return { hourly: true, list };
  }
  const list = Array.from({ length: d.days }, (_, i) => addDays(t, i - d.days + 1)).map((day) => ({ key: day, title: odDayFull(day), part: day === t, future: false, orders: [] }));
  const at = new Map(list.map((b) => [b.key, b]));
  for (const o of orders) at.get(odDay(o.at))?.orders.push(o);
  return { hourly: false, list };
}

/** 纵轴的顶：往上取个整（1、1.2、1.5、2、2.5、3、4、5、6、8 乘 10 的几次方） */
function odNice(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((f) => f * p >= v) || 10) * p;
}
/** 纵轴上的钱：不带小数，上万写 12K */
function odAxisMoney(minor, cur) {
  const v = ['jpy', 'krw'].includes(cur) ? minor : minor / 100;
  const sym = OD_SYM[cur] ?? '';
  return `${sym}${v >= 10000 ? `${Math.round(v / 100) / 10}K` : pjNum(Math.round(v))}${sym ? '' : ` ${cur.toUpperCase()}`}`;
}

/** 用来比的前一段：按天看时是前一天，看今天时是昨天到这个时候，看几天时是再往前同样长的一段；90 天不比 */
const odPrevName = (d) => (d.day ? '前一天' : d.days === 1 ? '昨天这时' : `前 ${d.days} 天`);
const odPrevTip = (d) => (d.day ? '和前一天整天比' : d.days === 1 ? '和昨天 0 点到这个时候比' : `和再往前 ${d.days} 天比（截到 ${d.days} 天前的这个时候，和现在一样长）`);
/** 这一页的前一段：全部订单是 d.prev，一个项目是这个项目的那一份（前一段没单就是 0） */
const odPrev = (d) => (!d.prev ? null : OD.project ? d.prev_projects?.[OD.project] || { orders: 0, first: 0, returning: 0, money: {} } : d.prev);
/** 涨跌：▲ 23% / ▼ 8%（app.js 的 dvChg，绿是变好）；前一段是 0 或者没有就不写 */
function odChg(a, b, tip = '') {
  if (a === null || a === undefined || !b) return '';
  if (a === b) return `<span class="dv-d dv-chg"${tip ? ` title="${esc(tip)}"` : ''}>持平</span>`;
  const r = ((a - b) / b) * 100;
  return dvChg(r > 0, `${Math.abs(r) >= 10 ? Math.round(Math.abs(r)) : Math.abs(r).toFixed(1)}%`).replace('<span ', `<span${tip ? ` title="${esc(tip)}"` : ''} `);
}

/** 平滑的线（单调三次插值：过每个点、不会冲到 0 以下或最高点以上）：[[x, y]] → SVG 路径 */
function odSmooth(pts) {
  const r = (v) => Math.round(v * 100) / 100;
  const n = pts.length;
  if (n < 2) return n ? `M${r(pts[0][0])},${r(pts[0][1])}` : '';
  const dx = [];
  const m = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1][0] - pts[i][0];
    m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i];
  }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  t[n - 1] = m[n - 2];
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const h = a * a + b * b;
    if (h > 9) {
      const s = 3 / Math.sqrt(h);
      t[i] = s * a * m[i];
      t[i + 1] = s * b * m[i];
    }
  }
  let d = `M${r(pts[0][0])},${r(pts[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const c = dx[i] / 3;
    d += `C${r(pts[i][0] + c)},${r(pts[i][1] + t[i] * c)} ${r(pts[i + 1][0] - c)},${r(pts[i + 1][1] - t[i + 1] * c)} ${r(pts[i + 1][0])},${r(pts[i + 1][1])}`;
  }
  return d;
}

/**
 * 一格里的小走势：看几天时每天一个点；看一天时每小时一个点、画的是到那个钟头为止的累计（一天里一路涨上去，比每小时的零星几单好看懂）。
 * 一条平滑的线加一层浅底，最后一个点是实心的；指上去点跟着走，格子下面那行换成那天（到那个钟头）的数，移开恢复。还没到的钟头不画
 */
function odSpark(key, B, valueOf, fmt) {
  let upto = [];
  const pts = B.list.map((b, i) => {
    if (b.future) return [i, null];
    if (!B.hourly) return [i, valueOf(b.orders)];
    upto = upto.concat(b.orders);
    return [i, valueOf(upto)];
  }).filter(([, v]) => v !== null && v !== undefined);
  if (pts.length < 2) return '';
  const n = B.list.length;
  const max = Math.max(...pts.map(([, v]) => v)) || 1;
  const xy = pts.map(([i, v]) => [(i / (n - 1)) * 100, 30 - (v / max) * 26]);
  const line = odSmooth(xy);
  const [lx, ly] = xy.at(-1);
  OD.sparks[key] = { B, pts, xy, fmt };
  return `<div class="od-spark" data-od-spark="${key}" aria-hidden="true">
    <svg viewBox="0 0 100 32" preserveAspectRatio="none"><path class="a" d="${line}L${lx},32L${xy[0][0]},32Z"/><path class="l" d="${line}"/></svg>
    <i class="od-spark-dot" style="left:${lx}%;top:${(ly / 32) * 100}%"></i>
  </div>`;
}

/** 指着小走势：点挪到最近的那天，格子下面一行写那天的数 */
function odBindSparks() {
  view.querySelectorAll('[data-od-spark]').forEach((el) => {
    const sp = OD.sparks?.[el.dataset.odSpark];
    const tile = el.closest('.od-tile');
    const sub = tile?.querySelector(':scope > small');
    const dot = el.querySelector('.od-spark-dot');
    if (!sp || !sub || !dot) return;
    const keep = sub.innerHTML;
    const put = (j) => {
      const [x, y] = sp.xy[j];
      dot.style.left = `${x}%`;
      dot.style.top = `${(y / 32) * 100}%`;
    };
    tile.addEventListener('pointermove', (ev) => {
      const r = el.getBoundingClientRect();
      const fx = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * 100;
      let j = 0;
      sp.xy.forEach(([x], k) => {
        if (Math.abs(x - fx) < Math.abs(sp.xy[j][0] - fx)) j = k;
      });
      put(j);
      const b = sp.B.list[sp.pts[j][0]];
      const when = sp.B.hourly ? `到 ${b.key}:59` : b.part ? '今天' : `${parseDate(b.key).getMonth() + 1}/${parseDate(b.key).getDate()} ${OD_WEEK[parseDate(b.key).getDay()]}`;
      sub.innerHTML = `<b class="od-spark-v">${esc(when)}</b> ${tvN(esc(sp.fmt(sp.pts[j][1])))}`;
      tile.classList.add('peek');
    });
    tile.addEventListener('pointerleave', () => {
      put(sp.xy.length - 1);
      sub.innerHTML = keep;
      tile.classList.remove('peek');
    });
  });
}

/** 上面一排合计：大字是这段时间的数，旁边是和前一段比的涨跌，下面一行写前一段是多少 */
function odTiles(d, list) {
  const t = odTally(list);
  const cur = odCur(d.orders);
  const inCur = list.filter((o) => o.currency === cur && o.amount);
  const avgV = inCur.length ? Math.round(inCur.reduce((n, o) => n + o.amount, 0) / inCur.length) : null;
  const prev = odPrev(d);
  const pn = odPrevName(d);
  const tip = odPrevTip(d);
  const known = list.filter((o) => odChKey(o) !== 'unknown').length;
  const unsure = t.orders - t.first - t.returning;
  const fresh = odTally(list.filter((o) => o.first === true));
  // 一格：上面一行名字和涨跌（靠右），中间大字，下面一行前一段是多少
  const tile = (label, value, chg, sub = '', cls = '', spark = '') => `<div class="od-tile${cls}${spark ? ' has-spark' : ''}"><div class="od-tile-l"><span>${label}</span>${chg || ''}</div><b class="od-tile-v">${value}</b><small${sub ? ` title="${esc(sub.replace(/<[^>]+>/g, ''))}"` : ''}>${sub || '&nbsp;'}</small>${spark}</div>`;
  // 每格下面的小走势，和下面柱状图同一套柱子（每天，或看一天时每小时）
  const B = odBuckets(d, list);
  OD.sparks = {};
  const sumCur = (os) => os.reduce((n, o) => n + (o.currency === cur && o.amount ? o.amount : 0), 0);
  const avgCur = (os) => {
    const c = os.filter((o) => o.currency === cur && o.amount);
    return c.length ? Math.round(sumCur(c) / c.length) : null;
  };
  const mix = odMix(list);
  const mixBar = mix.length ? `<div class="od-tile-mix" aria-hidden="true">${mix.map(([k, n]) => `<i class="od-ch-${k}" style="flex-grow:${n}" title="${esc(`${OD_CH[k]} ${n} 单`)}"></i>`).join('')}</div>` : '';
  // 金额：主币种写大字，别的币种放下面一行，免得大字折成两行
  const big = t.money[cur] != null ? odMoney(t.money[cur], cur) : odSum(t.money);
  const others = Object.entries(t.money).filter(([c]) => c !== cur && t.money[cur] != null);
  const perDay = d.days > 1 ? `一天平均 ${tvN(esc(odMoneyS(Math.round((t.money[cur] || 0) / d.days), cur)))}` : '';
  const moneySub = [prev ? `${pn} ${tvN(esc(odMoneyS(prev.money[cur] || 0, cur)))}` : perDay, others.length && `另有 ${tvN(esc(others.map(([c, v]) => odMoneyS(v, c)).join(' + ')))}`].filter(Boolean).join(' · ');
  // 客单价的前一段：前一段只有这一个币种时才比得了
  const prevAvg = prev && prev.orders && Object.keys(prev.money).every((c) => c === cur) && prev.money[cur] ? Math.round(prev.money[cur] / prev.orders) : null;
  return `<div class="od-tiles">
    ${tile('金额', tvN(esc(big)), prev && odChg(t.money[cur] || 0, prev.money[cur] || 0, tip), moneySub, ' hero', odSpark('money', B, sumCur, (v) => odMoney(v, cur)))}
    ${tile('单数', tvN(pjNum(t.orders)), prev && odChg(t.orders, prev.orders, tip), prev ? `${pn} ${tvN(pjNum(prev.orders))} 单` : d.days > 1 ? `一天平均 ${tvN((t.orders / d.days).toFixed(1))} 单` : '', '', odSpark('orders', B, (os) => os.length, (v) => `${pjNum(v)} 单`))}
    ${tile('新客', tvN(pjNum(t.first)), prev && odChg(t.first, prev.first, tip), `老客 ${tvN(pjNum(t.returning))}${unsure ? ` · 不确定 ${tvN(pjNum(unsure))}` : ''}${t.first ? ` · 新客付了 ${tvN(esc(odSumS(fresh.money)))}` : ''}`, '', odSpark('first', B, (os) => os.filter((o) => o.first === true).length, (v) => `${pjNum(v)} 个新客`))}
    ${tile('客单价', avgV !== null ? tvN(esc(odMoney(avgV, cur))) : '–', prevAvg && avgV !== null ? odChg(avgV, prevAvg, tip) : '', [Object.keys(t.money).length > 1 && `只算 ${esc(cur.toUpperCase())} 的单`, prevAvg && `${pn} ${tvN(esc(odMoney(prevAvg, cur)))}`].filter(Boolean).join(' · '), '', odSpark('avg', B, avgCur, (v) => odMoney(v, cur)))}
    ${tile('记到来源', `${tvN(pjNum(known))}<small> / ${tvN(pjNum(t.orders))}</small>`, '', known ? mix.filter(([k]) => k !== 'unknown').slice(0, 2).map(([k, n]) => `${OD_CH[k]} ${tvN(pjNum(n))}`).join(' · ') : '站点还没记下客户从哪来', '', mixBar)}
  </div>`;
}

/** 图例里点了只看的那一段（项目，或者一个项目时的新客 / 老客）；这段时间没有它了就不算 */
const odFocusSeries = (list) => (OD.focus ? odSeries(list).find((x) => x.k === OD.focus) || null : null);
/** 一单在柱子里属于哪一段（指着柱子里的一段时，提示里亮对应的那一行） */
const odSegKey = (o) => (OD.project ? OD_SEG.find(([, , f]) => f(o))[0] : OD.colors?.has(odProject(o)) ? `p${OD.colors.get(odProject(o))}` : 'other');

/**
 * 每天（或每小时）一根柱子：全部订单时按项目分色叠起来，一个项目时按新客、老客。
 * 图例能点（只看这一段，纵轴跟着缩放），柱子顶上写数（7、14 天每根都写，多了只写最高那根），虚线是日均；
 * 指上去出提示，点一下只看那天的流水（OD.pick），再点取消；←→ 在柱子间走，Esc 取消
 */
function odChart(d, list) {
  const metric = odMetric();
  const cur = odCur(d.orders);
  const series = odSeries(list);
  const fx = odFocusSeries(list);
  const drawn = fx ? [fx] : series;
  const B = odBuckets(d, fx ? list.filter(fx.f) : list);
  const val = (o) => (metric === 'money' ? (o.currency === cur && o.amount ? o.amount : 0) : 1);
  for (const b of B.list) {
    b.segs = drawn.map((x) => [x, b.orders.filter(x.f).reduce((n, o) => n + val(o), 0)]);
    b.total = b.segs.reduce((n, [, v]) => n + v, 0);
  }
  if (OD.pick !== null && !B.list.some((b) => b.key === OD.pick)) OD.pick = null;
  const n = B.list.length;
  const sum = B.list.reduce((a, b) => a + b.total, 0);
  const max = Math.max(0, ...B.list.map((b) => b.total));
  const top = metric === 'orders' ? Math.max(2, odNice(max)) : odNice(max || 10000);
  const fmt = (v) => (metric === 'money' ? odAxisMoney(v, cur) : pjNum(v));
  const fmtFull = (v) => (metric === 'money' ? odMoney(v, cur) : `${pjNum(v)} 单`);
  // 日均：看几天时才画（一小时一根时不画）
  const avg = !B.hourly && sum ? sum / n : 0;
  const ticks = [0, top / 2, top].filter((v) => (metric === 'money' || Number.isInteger(v)) && !(v && avg && Math.abs(v - avg) / top < 0.07));
  const peak = max ? B.list.findIndex((b) => b.total === max) : -1;
  const every = B.hourly ? 3 : n <= 7 ? 1 : n <= 14 ? 2 : n <= 30 ? 5 : 15;
  const xs = B.list.map((b, i) => {
    // 一天一根时从今天往回数着标，保证今天有字；一小时一根时 0、3、6… 点标
    if ((B.hourly ? i : n - 1 - i) % every) return '<span></span>';
    if (B.hourly) return `<span>${b.key}:00</span>`;
    const dt = parseDate(b.key);
    return `<span>${b.part ? '今天' : `${dt.getMonth() + 1}/${dt.getDate()}`}${n <= 7 ? `<small>${OD_WEEK[dt.getDay()]}</small>` : ''}</span>`;
  }).join('');
  const shown = series.filter((x) => list.some(x.f));
  const other = metric === 'money' ? Object.entries(odTally(list).money).filter(([c]) => c !== cur) : [];
  const what = metric === 'money' ? '金额' : '单数';
  const capAll = !B.hourly && n <= 14;
  const pb = peak >= 0 ? B.list[peak] : null;
  const peakName = pb ? (B.hourly ? `${pb.key} 点` : pb.part ? '今天' : `${parseDate(pb.key).getMonth() + 1}/${parseDate(pb.key).getDate()}`) : '';
  const summary = !sum ? '这段时间没有单' : [avg && `日均 <b>${tvN(esc(fmtFull(Math.round(avg))))}</b>`, pb && `最高 ${esc(peakName)} <b>${tvN(esc(fmtFull(max)))}</b>`].filter(Boolean).join('<i>·</i>');
  OD.buckets = B;
  OD.avg = avg;
  OD.metricCur = cur;
  OD.fx = fx;
  const anim = OD.anim && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  OD.anim = false;
  return `<div class="od-chart-h">
      <div class="od-chart-t"><b>${B.hourly ? `${esc(odDayName(d.day || today()))}每小时的${what}` : `每天的${what}`}${fx ? `<button type="button" class="od-chart-of" data-od-focus="" title="看全部"><i style="background:${fx.color}"></i>${esc(fx.label)}<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5 5 6 6M11 5l-6 6" stroke-linecap="round"/></svg></button>` : ''}</b><span class="od-chart-sum">${summary}</span></div>
      <span class="grow"></span>
      <div class="seg" role="group" aria-label="柱子画什么">${[['money', '金额'], ['orders', '单数']].map(([k, label]) => `<button data-od-metric="${k}"${metric === k ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`).join('')}</div>
    </div>
    <div class="od-legend${fx ? ' has-focus' : ''}" role="group" aria-label="只看哪一段">${shown.map((x) => `<button type="button" class="od-lg${fx?.k === x.k ? ' on' : ''}" data-od-focus="${x.k}" data-k="${x.k}" aria-pressed="${fx?.k === x.k}" title="${fx?.k === x.k ? '再点一下看全部' : `只看${esc(x.label)}：柱子、排行和流水一起变`}"><i style="background:${x.color}"></i>${esc(x.label)}</button>`).join('')}</div>
    <div class="od-plot${anim ? ' od-anim' : ''}${capAll && n > 7 ? ' dense' : ''}" style="--n:${n}">
      <div class="od-grid" aria-hidden="true">${ticks.map((v) => `<i style="bottom:${(v / top) * 100}%"><span>${tvN(esc(fmt(v)))}</span></i>`).join('')}</div>
      ${avg ? `<div class="od-avg" style="bottom:${(avg / top) * 100}%" aria-hidden="true"><span>日均</span></div>` : ''}
      <div class="od-cols${OD.pick !== null ? ' has-pick' : ''}" role="group" aria-label="${B.hourly ? '每小时' : '每天'}一根柱子，点一下只看那段的流水">${B.list.map((b, i) => {
        const h = (b.total / top) * 100;
        const label = `${b.title}${b.part ? '（到现在）' : ''}：${b.orders.length} 单，${odSum(odTally(b.orders).money)}`;
        const cap = b.total && (capAll || i === peak);
        return `<button type="button" class="od-col${b.part ? ' part' : ''}${b.future ? ' future' : ''}${b.key === OD.pick ? ' picked' : ''}" data-od-col="${i}" aria-label="${esc(label)}" aria-pressed="${b.key === OD.pick}"${b.future ? ' tabindex="-1"' : ''} style="--d:${Math.round((i / Math.max(1, n - 1)) * 260)}ms">
          ${b.total ? `<span class="od-stack" style="height:max(3px, ${h}%)">${b.segs.filter(([, v]) => v).map(([x, v]) => `<i data-k="${x.k}" style="background:${x.color};flex-grow:${v}"></i>`).join('')}</span>` : ''}
          ${cap ? `<em class="od-cap${i === peak ? ' peak' : ''}" style="bottom:${h}%">${tvN(esc(metric === 'money' ? odAxisMoney(b.total, cur) : pjNum(b.total)))}</em>` : ''}
        </button>`;
      }).join('')}</div>
    </div>
    <div class="od-xs" style="--n:${n}" aria-hidden="true">${xs}</div>
    ${other.length ? `<p class="od-chart-note">柱子只画 ${esc(cur.toUpperCase())} 的单；另有 ${tvN(esc(other.map(([c, v]) => odMoney(v, c)).join(' + ')))} 算在上面的合计里</p>` : ''}
    <div class="od-tip" role="tooltip" hidden></div>`;
}

/** 商品名：商品加套餐（套餐已经写在商品名里的不重复） */
const odGoods = (o) => `${o.product || '（没写商品）'}${o.plan && o.plan !== o.product && !String(o.product || '').includes(o.plan) ? ` / ${o.plan}` : ''}`;

/** 指上一根柱子：先写合计，全部订单时接着一个项目一行、金额写大（这是要看的重点），新客老客放最后一行 */
const OD_TIP_ROWS = 8;
function odTipHtml(b) {
  const t = odTally(b.orders);
  const seg = OD_SEG.map(([k, label, f]) => [k, label, b.orders.filter(f)]).filter(([, , os]) => os.length);
  const segLine = (big) => seg.map(([k, label, os]) => `<div class="od-tip-r${big ? ' big' : ''}" data-k="${k}"><i class="od-k od-seg-${k}"></i><span>${label} ${tvN(pjNum(os.length))} 单</span><b>${tvN(esc(odSum(odTally(os).money)))}</b></div>`).join('');
  let body = segLine(true);
  // 全部订单时一个项目一行；一个项目里（或者图例里只看了一个项目）一个商品一行
  const goods = OD.project || (OD.fx && OD.fx.k !== 'other');
  if (b.orders.length && !(goods && OD.project && new Set(b.orders.map(odGoods)).size < 2)) {
    const cur = odCur(OD.data.orders);
    const key = goods ? odGoods : odProject;
    const by = new Map();
    for (const o of b.orders) by.set(key(o), [...(by.get(key(o)) || []), o]);
    const val = (os) => os.reduce((n, o) => n + (o.currency === cur && o.amount ? o.amount : 0), 0);
    const rows = [...by].map(([p, os]) => ({ p, os, v: val(os), k: goods ? '' : odSegKey(os[0]), site: goods ? '' : os.map((o) => o.domain).find((x) => x && x.includes('.')) }))
      .sort((a, c) => c.v - a.v || c.os.length - a.os.length);
    const keep = rows.length > OD_TIP_ROWS + 1 ? OD_TIP_ROWS : rows.length;
    const rest = rows.slice(keep);
    body = `<div class="od-tip-ps">${rows.slice(0, keep).map((r) => `<div class="od-tip-pr"${r.k ? ` data-k="${r.k}"` : ''}>
        <span class="od-tip-pn">${goods ? '' : `<i class="od-sw" style="background:${odColor(r.p)}"></i>${r.site ? tvIcon(r.site) : ''}`}<span>${esc(r.p)}</span></span>
        <b>${tvN(esc(odSum(odTally(r.os).money)))}</b>
        <small>${tvN(pjNum(r.os.length))} 单</small>
      </div>`).join('')}
      ${rest.length ? `<div class="od-tip-more">还有 ${rest.length} 个${goods ? '商品' : '项目'}，${tvN(esc(odSum(odTally(rest.flatMap((r) => r.os)).money)))}</div>` : ''}</div>
      <div class="od-tip-seg">${segLine(false)}</div>`;
  }
  // 和日均比：今天还没过完不比
  const vsAvg = OD.avg && !b.part && b.orders.length ? odChg(b.total, OD.avg) : '';
  const picked = b.key === OD.pick;
  return `<div class="od-tip-t">${esc(b.title)}${b.part ? '（到现在）' : ''}</div>
    <div class="od-tip-v"><b>${tvN(esc(odSum(t.money)))}</b><span>${tvN(pjNum(t.orders))} 单</span>${vsAvg ? `<em>比日均 ${vsAvg}</em>` : ''}</div>
    ${body}
    ${b.orders.length || picked ? `<small class="od-tip-go">${picked ? '再点一下看全部的流水' : `点一下只看${OD.buckets?.hourly ? '这个钟头' : '这天'}的流水`}</small>` : ''}`;
}

/** 右边：全部站时是各项目排行（点了进项目），一个项目时是卖得最多的商品和国家 */
function odSide(d, list) {
  const cur = odCur(d.orders);
  const val = (os) => os.reduce((n, o) => n + (o.currency === cur && o.amount ? o.amount : 0), 0);
  // 排行先列前几个，跟左边的柱状图差不多高；多的折起来，点“还有 N 个”在原地展开
  const rank = (rows, href, keep, unit) => {
    const max = Math.max(1, ...rows.map((r) => r.v));
    const hidden = rows.length > keep + 1 ? rows.length - keep : 0;
    return rows.map((r, i) => `<${href ? `a href="${href(r)}"` : 'div'} class="od-rk${hidden && i >= keep ? ' od-rk-more' : ''}${r.k && r.k === OD.focus ? ' on' : ''}"${r.k ? ` data-k="${r.k}"` : ''}>
      <span class="od-rk-n">${r.color ? `<i class="od-sw" style="background:${r.color}"></i>` : ''}${r.icon || ''}<span>${esc(r.name)}</span>${r.bad ? `<i class="od-bad" title="${esc(r.bad)}">!</i>` : ''}</span>
      <span class="od-rk-v">${r.chg || ''}<b>${tvN(esc(r.amount))}</b></span>
      <span class="od-rk-bar" aria-hidden="true"><i style="width:${(r.v / max) * 100}%${r.color ? `;background:${r.color}` : ''}"></i></span>
      <small>${r.sub}</small>
    </${href ? 'a' : 'div'}>`).join('') + (hidden ? `<button type="button" class="text-btn od-rk-tog" data-od-side-more aria-expanded="false" data-more="还有 ${hidden} 个${unit}" data-less="收起">还有 ${hidden} 个${unit}</button>` : '');
  };
  if (!OD.project) {
    const groups = odProjects(d, d.orders);
    const all = val(d.orders);
    const pp = d.prev_projects;
    const has = groups.filter((g) => g.orders.length).map((g) => {
      const t = odTally(g.orders);
      const site = g.domains.find((x) => x.includes('.'));
      const v = val(g.orders);
      const share = all ? Math.round((v / all) * 100) : 0;
      const before = pp ? pp[g.project]?.money?.[cur] || 0 : null;
      return { name: g.project, k: odSegKey(g.orders[0]), icon: site ? tvIcon(site) : '', color: odColor(g.project), v, amount: odSum(t.money),
        chg: before ? odChg(v, before, `${odPrevName(d)} ${odMoney(before, cur)}`) : '',
        sub: `${tvN(pjNum(t.orders))} 单${share ? ` · 占 ${share < 1 ? '不到 1' : share}%` : ''}`, bad: g.errors.join('；') };
    }).sort((a, b) => b.v - a.v);
    const none = groups.filter((g) => !g.orders.length);
    return `<h3>各项目<small>点一个看它的看板和流水</small></h3>
      <div class="od-rks">${rank(has, (r) => odHref(r.name), 5, '项目')}</div>
      ${none.length ? `<p class="od-rk-none">这段时间没单：${none.map((g) => `<a href="${odHref(g.project)}"${g.errors.length ? ` title="${esc(g.errors.join('；'))}"` : ''}>${esc(g.project)}${g.errors.length ? '<i class="od-bad">!</i>' : ''}</a>`).join('、')}</p>` : ''}`;
  }
  const group = (key) => {
    const by = new Map();
    for (const o of list) {
      const k = key(o);
      if (k) by.set(k, [...(by.get(k) || []), o]);
    }
    return [...by];
  };
  const goods = group(odGoods)
    .map(([name, os]) => ({ name, v: val(os), amount: odSum(odTally(os).money), sub: `${tvN(pjNum(os.length))} 单` }))
    .sort((a, b) => b.v - a.v);
  const lands = group((o) => o.country || '').map(([cc, os]) => ({ name: `${odCountry(cc)}（${cc}）`, v: os.length, amount: `${pjNum(os.length)} 单`, sub: esc(odSum(odTally(os).money)) }))
    .sort((a, b) => b.v - a.v);
  if (!list.length) return '<h3>卖得最多</h3><p class="od-rk-none">这段时间没有付款成功的订单</p>';
  return `<h3>卖得最多</h3><div class="od-rks">${rank(goods, null, 4, '商品')}</div>
    ${lands.length ? `<h3>哪国人买</h3><div class="od-rks">${rank(lands, null, 3, '国家')}</div>` : ''}`;
}

/** 流水要列的单：这一页的单，再按来源、搜索筛 */
const odQ = (o) => `${odName(o)} ${o.project || ''} ${o.name || ''} ${o.email || ''} ${o.product || ''} ${o.plan || ''} ${o.country || ''} ${odCountry(o.country)} ${OD_TYPE[o.type] || ''} ${OD_CH[odChKey(o)]} ${o.channel?.detail || ''} ${o.source_conflict?.source.detail || ''} ${o.src?.landing || ''} ${o.src?.referrer || ''} ${o.src?.campaign || ''} ${o.order_no || ''}`.toLowerCase();
/** 点了的那根柱子：哪些单算在里面、叫什么（“12 月 2 日 周三”“今天 14:00–14:59”） */
function odPickInfo() {
  if (OD.pick === null || !OD.buckets) return null;
  const b = OD.buckets.list.find((x) => x.key === OD.pick);
  if (!b) return null;
  const match = OD.buckets.hourly ? (o) => new Date(o.at).getHours() === b.key : (o) => odDay(o.at) === b.key;
  return { match, label: OD.buckets.hourly ? b.title : odDayFull(b.key) };
}

/** 流水要列的单：这一页的单，先按图例里只看的那段、点了的那根柱子筛（base，来源那一行按它算），再按来源、搜索筛（list） */
function odFlowList() {
  const scope = odScope(OD.data);
  const fx = odFocusSeries(scope);
  const pk = odPickInfo();
  const base = scope.filter((o) => (!fx || fx.f(o)) && (!pk || pk.match(o)));
  if (OD.ch && !base.some((o) => odSourceMatches(o, OD.ch))) OD.ch = '';
  const q = OD.q.trim().toLowerCase();
  const list = base.filter((o) => (!OD.ch || odSourceMatches(o, OD.ch)) && (!q || odQ(o).includes(q)));
  return { base, list, fx, pk };
}

/** 一天里各项目（一个项目时新客 / 老客）各占多少：一条细细的分色条，和柱子同色 */
function odDayBar(os) {
  const cur = OD.metricCur || odCur(OD.data.orders);
  const by = new Map();
  for (const o of os) {
    const k = odSegKey(o);
    const r = by.get(k) || { v: 0, color: odCardColor(o) };
    r.v += odMetric() === 'money' ? (o.currency === cur && o.amount ? o.amount : 0) : 1;
    by.set(k, r);
  }
  const parts = [...by.values()].filter((r) => r.v);
  return parts.length > 1 ? `<span class="od-dh-bar" aria-hidden="true">${parts.sort((a, b) => b.v - a.v).map((r) => `<i style="flex-grow:${r.v};background:${r.color}"></i>`).join('')}</span>` : '';
}

/** 流水：来源一行（能点）、“只看”一排（每个筛选都能单独去掉）、按天分组的时间线；多了先列一部分，下面“再看” */
function odFlowInner() {
  const { base, list, fx, pk } = odFlowList();
  OD.shown = list;
  const card = odView() === 'card';
  const lim = Math.max(OD.limit, odStep());
  const days = new Map();
  list.forEach((o, i) => {
    const k = odDay(o.at);
    if (!days.has(k)) days.set(k, []);
    days.get(k).push([o, i]);
  });
  const x = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5 5 6 6M11 5l-6 6" stroke-linecap="round"/></svg>';
  const chip = (key, html, label) => `<button type="button" class="od-fc" data-od-unset="${key}" aria-label="不再只看${esc(label)}" title="去掉这个筛选">${html}${x}</button>`;
  const q = OD.q.trim();
  const conflictOnly = OD.ch === 'conflict';
  const sourceLabel = conflictOnly ? OD_CONFLICT : OD_CH[OD.ch];
  const chips = [
    pk && chip('pick', `<svg class="od-fc-i" viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3.5" width="11" height="10" rx="2"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3"/></svg>${esc(pk.label)}`, pk.label),
    fx && chip('focus', `<i class="od-sw" style="background:${fx.color}"></i>${esc(fx.label)}`, fx.label),
    sourceLabel && chip('ch', `${conflictOnly ? '' : `<i class="od-dot od-ch-${OD.ch}"></i>`}${sourceLabel}`, sourceLabel),
    q && chip('q', `“${esc(q)}”`, `搜“${q}”`),
  ].filter(Boolean);
  const what = [pk?.label, fx?.label, sourceLabel, q && `“${q}”`].filter(Boolean).join(' · ');
  const body = !list.length
    ? `<div class="none od-none">${what ? `${esc(what)}：没有对得上的订单` : `${esc(OD.project || '')}这段时间没有付款成功的订单${OD.data.days < 90 && !OD.data.day ? '，可以换成 30 天或 90 天看看' : ''}`}</div>`
    : [...days].map(([day, rows]) => {
      const shown = rows.filter(([, i]) => i < lim);
      if (!shown.length) return '';
      const dd = parseDate(day);
      const os = rows.map(([o]) => o);
      const mix = card ? '' : odMixText(os);
      return `<section class="od-day od-fday" id="od-d-${day}">
        <h3 class="od-dh"><span class="od-dh-d">${esc(odDayName(day))}<small>${/日$/.test(odDayName(day)) ? '' : `${dd.getMonth() + 1} 月 ${dd.getDate()} 日 `}${OD_WEEK[dd.getDay()]}</small></span>${card ? odDayBar(os) : ''}<em>${odTallyText(odTally(os))}${mix ? `<small class="od-h-mix">${mix}</small>` : ''}</em></h3>
        ${card ? `<div class="od-tl">${shown.map(([o, i]) => odCard(o, i)).join('')}</div>` : shown.map(([o, i]) => odRow(o, i, false)).join('')}
      </section>`;
    }).join('');
  const rest = list.length - lim;
  const unk = OD.project ? [...new Set(base.filter((o) => odChKey(o) === 'unknown').map((o) => odFacts(o).srcNote.replace('这张', '这些').replace('这个客户', '这些客户')))] : [];
  return `${odMixBar(base)}
    ${unk.length && card ? `<p class="od-d-note od-led-note">${unk.join('<br>')}</p>` : ''}
    ${chips.length ? `<div class="od-fil"><span class="od-fil-l">只看</span>${chips.join('')}<span class="od-fil-n">${odTallyText(odTally(list))}</span>${chips.length > 1 ? '<button type="button" class="text-btn" data-od-clear>全部去掉</button>' : ''}</div>` : ''}
    ${body}
    ${rest > 0 ? `<button class="btn od-more" data-od-more>再看 ${Math.min(rest, odStep())} 单<small>后面还有 ${pjNum(rest)} 单</small></button>` : ''}`;
}

function odPaint() {
  const d = OD.data;
  const list = odScope(d);
  const card = odView() === 'card';
  OD.colors = odColors(d);
  if (OD.focus && !odFocusSeries(list)) OD.focus = '';
  let head;
  if (OD.project) {
    const g = odProjects(d, list).find((x) => x.project === OD.project) || { domains: [] };
    const span = d.day ? odDayFull(d.day) : d.days === 1 ? '今天' : `最近 ${d.days} 天`;
    const t = odTally(list);
    head = `<a class="od-back" href="#/orders">← 全部订单</a>
      <div class="page-head"><div class="ph-title"><h1>${esc(OD.project)}</h1></div><p class="lede">${esc(g.domains.join('、'))}${g.domains.length ? ' · ' : ''}${esc(span)} <b>${tvN(pjNum(t.orders))}</b> 单，${tvN(esc(odSum(t.money)))}。<a class="us-link" href="#/users/${encodeURIComponent(OD.project)}?tab=pay">看注册用户和付款记录（含失败、没付的）</a></p></div>`;
  } else head = odHead(odLede(d));
  view.innerHTML = `<div class="dv-page od${OD.project ? ' od-led' : ''}">
    ${head}
    <div class="dv-bar tv-tbar"><div class="tv-left"></div><div class="tv-tools">${odTimeCtl(d)}<button class="text-btn" data-dv-refresh>刷新</button></div></div>
    <section class="od-board" aria-label="看板">
      ${odTiles(d, list)}
      <div class="od-board-row">
        <div class="od-chart" data-od-chart>${odChart(d, list)}</div>
        <aside class="od-side">${odSide(d, list)}</aside>
      </div>
    </section>
    <section class="od-flow" aria-label="流水">
      <div class="od-flow-h">
        <h2>流水<small>新的在上</small></h2>
        <span class="grow"></span>
        <label class="tv-search"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg><input type="search" data-tv-q value="${esc(OD.q)}" placeholder="按 / 搜${OD.project ? '' : '站点、'}客户、商品、国家、来源、订单号" aria-label="搜索流水" autocomplete="off"></label>
        <div class="seg" role="group" aria-label="流水怎么列">${[['card', '卡片'], ['row', '简表']].map(([k, label]) => `<button data-od-view="${k}"${(card ? 'card' : 'row') === k ? ' class="on" aria-pressed="true"' : ''}>${label}</button>`).join('')}</div>
      </div>
      <div class="od-flow-b" data-od-flow>${odFlowInner()}</div>
    </section>
    ${odFoot(d)}
  </div>`;
  odBindCommon();
  odBindSparks();
  odBindChart();
  odBindFlow();
}

/** 时间段、刷新：两种页一样 */
function odBindCommon() {
  tvIconBind();
  dvBind(renderOrders);
  view.querySelectorAll('[data-od-days]').forEach((b) => b.addEventListener('click', () => {
    OD.day = null;
    dvSetDays(Number(b.dataset.odDays));
    renderOrders();
  }));
  const goDay = (day) => {
    if (!day) return;
    dvSetDays(1);
    OD.day = day === today() ? null : day;
    renderOrders();
  };
  view.querySelectorAll('[data-od-day]').forEach((b) => b.addEventListener('click', () => goDay(b.dataset.odDay)));
  $('[data-od-day-sel]')?.addEventListener('change', (ev) => goDay(ev.target.value));
  view.querySelectorAll('[data-od-side-more]').forEach((b) => b.addEventListener('click', () => {
    const open = b.parentElement.classList.toggle('all');
    b.setAttribute('aria-expanded', String(open));
    b.textContent = open ? b.dataset.less : b.dataset.more;
  }));
  // 指着右边排行的一个项目：柱子里它亮起来
  view.querySelectorAll('.od-side .od-rk[data-k]').forEach((el) => {
    el.addEventListener('pointerenter', () => odHighlight(el.dataset.k));
    el.addEventListener('pointerleave', () => odHighlight(''));
  });
}

/** 重画柱状图（换金额 / 单数、图例里只看一段时），柱子从底下长出来 */
function odRedrawChart() {
  const box = $('[data-od-chart]');
  if (!box) return;
  OD.anim = true;
  box.innerHTML = odChart(OD.data, odScope(OD.data));
  odBindChart();
}

/** 指着图例、柱子里的一段或者右边排行的一行时，把这一段在柱子、图例、排行里一起点亮，别的变淡；k 为空时恢复 */
function odHighlight(k) {
  const box = $('[data-od-chart]');
  if (!box) return;
  box.classList.toggle('hl', Boolean(k));
  box.querySelectorAll('.od-stack i, .od-lg').forEach((el) => el.classList.toggle('hl', Boolean(k) && el.dataset.k === k));
  view.querySelectorAll('.od-side .od-rk[data-k]').forEach((el) => el.classList.toggle('hl', Boolean(k) && el.dataset.k === k));
  view.querySelector('.od-side .od-rks')?.classList.toggle('hl', Boolean(k));
}

/** 图例里只看一段（再点同一个、点“看全部”取消）：柱子、排行、流水一起变 */
function odSetFocus(k) {
  OD.focus = OD.focus === k ? '' : k;
  OD.limit = 0;
  odRedrawChart();
  view.querySelectorAll('.od-side .od-rk[data-k]').forEach((el) => el.classList.toggle('on', el.dataset.k === OD.focus));
  view.querySelector('.od-side .od-rks')?.classList.toggle('has-focus', Boolean(OD.focus));
  odRepaintFlow();
}

/** 点一根柱子只看它的流水，再点一下取消；流水在屏幕下面看不到时滚过去 */
function odSetPick(key) {
  OD.pick = OD.pick === key ? null : key;
  OD.limit = 0;
  const box = $('[data-od-chart]');
  box?.querySelector('.od-cols')?.classList.toggle('has-pick', OD.pick !== null);
  box?.querySelectorAll('.od-col').forEach((c) => {
    const on = OD.buckets.list[Number(c.dataset.odCol)]?.key === OD.pick;
    c.classList.toggle('picked', on);
    c.setAttribute('aria-pressed', String(on));
  });
  odRepaintFlow();
  if (OD.pick === null) return;
  const flow = $('.od-flow');
  const top = flow?.getBoundingClientRect().top;
  // 嵌在总表里时自己量不准（iframe 是整页高），交给外面看要不要展开、滚过去
  if (flow && (EMBED || top > innerHeight * 0.7 || top < 0)) flow.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}

/** 柱子：指上去或用 Tab 走到时出提示，点了只看那天 / 那个钟头的流水；图例能指能点 */
function odBindChart() {
  const box = $('[data-od-chart]');
  if (!box) return;
  box.querySelectorAll('[data-od-metric]').forEach((b) => b.addEventListener('click', () => {
    odSetPref('jot.odMetric', b.dataset.odMetric);
    odRedrawChart();
  }));
  box.querySelectorAll('[data-od-focus]').forEach((b) => {
    b.addEventListener('click', () => odSetFocus(b.dataset.odFocus || OD.focus));
    if (b.dataset.k) {
      b.addEventListener('pointerenter', () => odHighlight(b.dataset.k));
      b.addEventListener('pointerleave', () => odHighlight(''));
    }
  });
  const tip = box.querySelector('.od-tip');
  const show = (col) => {
    const b = OD.buckets.list[Number(col.dataset.odCol)];
    if (!b || b.future) return;
    box.querySelectorAll('.od-col.on').forEach((x) => x.classList.remove('on'));
    col.classList.add('on');
    tip.innerHTML = odTipHtml(b);
    tvIconBind(tip);
    tip.hidden = false;
    const r = box.getBoundingClientRect();
    const c = col.getBoundingClientRect();
    const s = col.querySelector('.od-stack')?.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const above = (s ? s.top : c.bottom - 6) - r.top - h - 10;
    if (above >= 8) {
      // 柱子上面放得下：放在柱子正上方
      tip.style.left = `${Math.max(8, Math.min(r.width - w - 8, c.left - r.left + c.width / 2 - w / 2))}px`;
      tip.style.top = `${above}px`;
    } else {
      // 柱子太高：放到柱子旁边，右边放不下就放左边，别挡住柱子
      const right = c.right - r.left + 6;
      tip.style.left = `${right + w <= r.width - 8 ? right : Math.max(8, c.left - r.left - w - 6)}px`;
      tip.style.top = `${Math.max(8, Math.min(r.height - h - 8, (s ? s.top : c.top) - r.top))}px`;
    }
  };
  const hide = () => {
    tip.hidden = true;
    box.querySelectorAll('.od-col.on').forEach((x) => x.classList.remove('on'));
  };
  const cols = [...box.querySelectorAll('.od-col')];
  cols.forEach((col, i) => {
    col.addEventListener('pointerenter', () => show(col));
    col.addEventListener('focus', () => show(col));
    col.addEventListener('blur', hide);
    col.addEventListener('click', () => {
      const b = OD.buckets.list[Number(col.dataset.odCol)];
      if (!b || b.future || (!b.orders.length && b.key !== OD.pick)) return;
      odSetPick(b.key);
      if (!tip.hidden) show(col);
    });
    // ←→ 在柱子间走（跳过还没到的钟头），Esc 取消只看那天
    col.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && OD.pick !== null) {
        ev.preventDefault();
        odSetPick(OD.pick);
        return;
      }
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
      ev.preventDefault();
      const step = ev.key === 'ArrowLeft' ? -1 : 1;
      for (let j = i + step; j >= 0 && j < cols.length; j += step) {
        if (!cols[j].classList.contains('future')) {
          cols[j].focus();
          break;
        }
      }
    });
  });
  // 指着柱子里的一段：提示里对应那一行亮起来
  box.querySelectorAll('.od-stack i[data-k]').forEach((seg) => {
    seg.addEventListener('pointerenter', () => tip.querySelectorAll('[data-k]').forEach((r) => r.classList.toggle('hl', r.dataset.k === seg.dataset.k)));
    seg.addEventListener('pointerleave', () => tip.querySelectorAll('[data-k]').forEach((r) => r.classList.remove('hl')));
  });
  box.querySelector('.od-cols')?.addEventListener('pointerleave', hide);
}

function odRepaintFlow() {
  const box = $('[data-od-flow]');
  if (!box) return;
  box.innerHTML = odFlowInner();
  odBindFlowInner();
}

/** 流水上面的搜索和“卡片 / 简表” */
function odBindFlow() {
  const input = $('[data-tv-q]');
  let timer = 0;
  input?.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      OD.q = input.value;
      OD.limit = 0;
      odRepaintFlow();
    }, 120);
  });
  input?.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    input.value = '';
    OD.q = '';
    OD.limit = 0;
    odRepaintFlow();
    input.blur();
  });
  view.querySelectorAll('[data-od-view]').forEach((b) => b.addEventListener('click', () => {
    odSetPref('jot.odFlow', b.dataset.odView);
    view.querySelectorAll('[data-od-view]').forEach((x) => {
      x.classList.toggle('on', x === b);
      x.toggleAttribute('aria-pressed', x === b);
    });
    OD.limit = 0;
    odRepaintFlow();
  }));
  odBindFlowInner();
}

function odBindFlowInner() {
  const box = $('[data-od-flow]');
  tvIconBind(box);
  odBindChips(box);
  box.querySelectorAll('[data-od-ch]').forEach((b) => b.addEventListener('click', () => {
    OD.ch = OD.ch === b.dataset.odCh ? '' : b.dataset.odCh;
    OD.limit = 0;
    odRepaintFlow();
  }));
  box.querySelector('[data-od-more]')?.addEventListener('click', () => {
    OD.limit = Math.max(OD.limit, odStep()) + odStep();
    odRepaintFlow();
  });
  box.querySelectorAll('.od-row, .od-card').forEach((el) => {
    el.addEventListener('click', (ev) => {
      if (ev.target.closest('a') || String(getSelection?.() || '')) return;
      odOpen(OD.shown[Number(el.dataset.odI)]);
    });
    el.addEventListener('keydown', (ev) => {
      if ((ev.key !== 'Enter' && ev.key !== ' ') || ev.target !== el) return;
      ev.preventDefault();
      odOpen(OD.shown[Number(el.dataset.odI)]);
    });
  });
}

/** “只看”一排：去掉一个，或者全部去掉；看板那边的（只看的那段、点了的柱子）跟着取消 */
function odBindChips(box) {
  const unset = (key) => {
    if (key === 'pick' && OD.pick !== null) return odSetPick(OD.pick);
    if (key === 'focus' && OD.focus) return odSetFocus(OD.focus);
    if (key === 'ch') OD.ch = '';
    if (key === 'q') {
      OD.q = '';
      const input = $('[data-tv-q]');
      if (input) input.value = '';
    }
    OD.limit = 0;
    odRepaintFlow();
  };
  box.querySelectorAll('[data-od-unset]').forEach((b) => b.addEventListener('click', () => unset(b.dataset.odUnset)));
  box.querySelector('[data-od-clear]')?.addEventListener('click', () => {
    OD.ch = '';
    OD.q = '';
    const input = $('[data-tv-q]');
    if (input) input.value = '';
    if (OD.pick !== null) odSetPick(OD.pick);
    if (OD.focus) odSetFocus(OD.focus);
    OD.limit = 0;
    odRepaintFlow();
  });
}
