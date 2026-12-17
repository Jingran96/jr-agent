/* 客服邮件页：飞书里各站客服公共邮箱的来信，照飞书邮箱排成三栏：左边邮箱（各自待回复几个）、中间会话、右边读信。
   数据来自本机的客服邮件归档（src/mail.mjs 只读打开）：在“接数据”页加的客服邮箱（IMAP），或者本机原来的飞书、Zoho 归档。
   地址：#/mail 全部邮箱，#/mail/<邮箱>；查询参数 v（pending / promo / replied / spam / all）、c（分类）、q（搜索）、t（打开的会话）、
   b（“全部邮箱”里打开的会话属于哪个邮箱）。推销（外链、投稿、目录收录这些群发信）单独一栏，不算待回复。
   邮件是外来的：一律 esc() 后当文字显示，不渲染 HTML、不加载图片，网址也不做成链接。
   “处理完了”只记在本机，不改飞书里的已读。
   读信下面能直接回信（src/mail-send.mjs）：自己写，或写几句要点让 Agent 起草（默认只写英文）；点“立即发送”先给你看
   从哪发、发给谁、主题和正文，再点“确认发送”才发。发信要用飞书账号授权一次（“连接飞书发信”）。
   没发出去的回信按会话存在浏览器里（localStorage），换会话、刷新页面都还在。
   依赖 app.js（$、esc、api、toast、view、state、setTab、pad、toDate、today、addDays、cutText、tvIcon、tvIconBind）。 */
'use strict';

const ML_VIEWS = [['pending', '待回复'], ['promo', '推销'], ['replied', '已回复'], ['spam', '垃圾邮件'], ['all', '全部']];
const ML_CATS = { refund: '退款', delete: '删号', billing: '付款', bug: '故障', promo: '合作推广', other: '其他' };
const ML_STATUS = { pending: '待回复', promo: '推销', replied: '已回复', done: '处理完了', auto: '不用回', spam: '垃圾邮件' };
// tbox：“全部邮箱”里打开的会话属于哪个邮箱（地址上的 b=）
const ML = { box: '', view: 'pending', cat: '', q: '', thread: '', tbox: '', list: null, read: null, seq: 0, auth: null, drafts: null, busy: {}, err: {}, confirming: '' };

const mlHref = (o = {}) => {
  const p = { box: ML.box, view: ML.view, cat: ML.cat, q: ML.q, thread: ML.thread, tbox: ML.tbox, ...o };
  const qs = new URLSearchParams();
  if (p.view && p.view !== 'pending') qs.set('v', p.view);
  if (p.cat) qs.set('c', p.cat);
  if (p.q) qs.set('q', p.q);
  if (p.thread) qs.set('t', p.thread);
  if (p.thread && !p.box && p.tbox) qs.set('b', p.tbox);
  const s = qs.toString();
  return `#/mail${p.box ? `/${encodeURIComponent(p.box)}` : ''}${s ? `?${s}` : ''}`;
};

/** 列表里的时间：今天写钟点，昨天写“昨天”，今年写月日，更早写年月日（和飞书一样） */
function mlWhen(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const day = toDate(d);
  if (day === today()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (day === addDays(today(), -1)) return '昨天';
  if (d.getFullYear() === new Date().getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`;
  return day;
}
const mlFull = (ms) => {
  const d = new Date(ms);
  return `${toDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
function mlAgo(iso) {
  if (!iso) return '';
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  if (mins < 60 * 24) return `${Math.floor(mins / 60)} 小时前`;
  return `${Math.floor(mins / 60 / 24)} 天前`;
}
const mlWho = (p) => p?.name || p?.addr || '（没有发件人）';
const mlLetter = (p) => esc((mlWho(p).replace(/^["'\s]+/, '')[0] || '?').toUpperCase());
const mlHead = (lede, acts = '') => `<div class="page-head ml-head"><div class="ph-title"><h1>客服邮件</h1></div>${lede ? `<p class="lede">${lede}</p>` : ''}${acts}</div>`;

function mlFromRoute(arg, q) {
  ML.box = (arg || '').toLowerCase();
  ML.view = ML_VIEWS.some(([k]) => k === q.get('v')) ? q.get('v') : 'pending';
  ML.cat = ML_CATS[q.get('c')] ? q.get('c') : '';
  ML.q = q.get('q') || '';
  ML.thread = q.get('t') || '';
  ML.tbox = ML.box || (q.get('b') || '').toLowerCase();
}

async function renderMail(arg, q = new URLSearchParams()) {
  const prev = { box: ML.box, view: ML.view, cat: ML.cat, q: ML.q };
  mlFromRoute(arg, q);
  state.route = { name: 'mail', arg: ML.box || undefined };
  setTab('mail');
  const sameList = ML.list && prev.box === ML.box && prev.view === ML.view && prev.cat === ML.cat && prev.q === ML.q && $('.ml');
  if (sameList) {
    // 只是换了打开的会话：列表不重读
    mlMarkRow();
    return mlOpen();
  }
  if (!$('.ml')) view.innerHTML = mlHead('正在读取客服邮箱…');
  await mlLoad();
}

async function mlLoad({ quiet = false } = {}) {
  const seq = ++ML.seq;
  const qs = new URLSearchParams({ view: ML.view });
  if (ML.box) qs.set('box', ML.box);
  if (ML.cat) qs.set('cat', ML.cat);
  if (ML.q) qs.set('q', ML.q);
  let d;
  try {
    // 发信授权的状态一起读（本机的，很快）；读不到就当没连
    [d, ML.auth] = await Promise.all([api(`/api/mail?${qs}`), api('/api/mail/auth').catch(() => ML.auth)]);
  } catch (e) {
    if (seq === ML.seq && state.route?.name === 'mail' && !quiet) view.innerHTML = `${mlHead('')}<div class="empty"><b>读不到客服邮件</b>${esc(e.message)}</div>`;
    return;
  }
  if (seq !== ML.seq || state.route?.name !== 'mail') return;
  ML.list = d;
  if (!d.available) {
    view.innerHTML = `${mlHead('')}<div class="empty"><b>还没有客服邮件</b>${esc(d.reason || '')}。到 <a href="#/connect?to=mail">接数据</a> 页的“客服邮件”里加上客服邮箱，存好后几分钟内就能看到来信。</div>`;
    return;
  }
  mlPaint();
  await mlOpen({ quiet });
}

function mlLede(d) {
  const live = d.boxes.filter((b) => !b.gone);
  const pending = live.reduce((n, b) => n + b.pending, 0);
  const promo = live.reduce((n, b) => n + (b.promo || 0), 0);
  const sync = d.syncing ? '正在同步…' : d.synced_at ? `<span title="每 10 分钟同步一次">${mlAgo(d.synced_at)}同步</span>` : '还没同步过';
  return `<b>${live.length}</b> 个邮箱，<b${pending ? ' class="over"' : ''}>${pending}</b> 个待回复${promo ? `，${promo} 个像推销` : ''}。${sync}`;
}

function mlBoxRow(b) {
  const on = b.box === ML.box;
  const tip = [b.box, b.project && `项目：${b.project}`, b.paused && '站点已暂停', b.error && `同步出错：${b.error}`, b.gone && (b.provider === 'zoho' ? 'Zoho 账号里已经没有这个邮箱' : b.provider === 'imap' ? '“接数据”页里已经删掉这个邮箱' : '飞书里已经没有这个公共邮箱')].filter(Boolean).join('\n');
  return `<a class="ml-box${on ? ' on' : ''}${b.paused || b.gone ? ' dim' : ''}" href="${mlHref({ box: b.box, thread: '', cat: '' })}" title="${esc(tip)}">
    ${b.site?.includes('.') ? tvIcon(b.site) : `<span class="tv-ic"><b>${esc((b.name[0] || '?').toUpperCase())}</b></span>`}
    <span class="ml-bn"><b>${esc(b.name)}</b><small>${esc(b.box)}${b.provider === 'zoho' ? ' · Zoho' : ''}</small></span>
    ${b.error ? '<i class="ml-berr" aria-label="同步出错">!</i>' : ''}
    ${b.pending ? `<span class="ml-n">${b.pending}</span>` : ''}
  </a>`;
}

function mlRow(t) {
  const on = t.thread === ML.thread && t.box === ML.tbox;
  const box = !ML.box ? ML.list.boxes.find((b) => b.box === t.box) : null;
  const flags = [
    `<span class="ml-tag ml-c-${t.cat}">${ML_CATS[t.cat]}</span>`,
    box ? `<span class="ml-bx">${esc(box.name)}</span>` : '',
    t.status !== 'pending' && t.status !== ML.view && ML.view !== 'replied' ? `<span class="ml-st ml-s-${t.status}">${ML_STATUS[t.status]}</span>` : '',
    t.attachments ? `<span class="ml-att" title="${t.attachments} 个附件">📎</span>` : '',
    t.risk ? '<span class="ml-st ml-s-risk" title="飞书标了风险">风险</span>' : '',
  ].join('');
  return `<a class="ml-row${on ? ' on' : ''}${t.unread ? ' unread' : ''}" data-key="${esc(t.box)}|${esc(t.thread)}" href="${mlHref({ thread: t.thread, tbox: t.box })}">
    <div class="ml-r1"><b class="ml-from">${esc(mlWho(t.from))}</b>${t.count > 1 ? `<span class="ml-cnt">${t.count}</span>` : ''}<time>${esc(mlWhen(t.last_at))}</time></div>
    <div class="ml-subj">${t.last_out ? '<span class="ml-re" title="最后一封是我们回的">↩</span>' : ''}${esc(t.subject)}</div>
    <div class="ml-snip">${esc(t.snippet)}</div>
    <div class="ml-flags">${flags}</div>
  </a>`;
}

function mlPaint() {
  const d = ML.list;
  const tabs = ML_VIEWS.map(([k, label]) => `<a class="${k === ML.view ? 'on' : ''}" href="${mlHref({ view: k, thread: '', cat: '' })}">${label}${d.counts[k] ? ` <b>${d.counts[k]}</b>` : ''}</a>`).join('');
  const cats = Object.entries(ML_CATS).filter(([k]) => d.cats[k] || k === ML.cat)
    .map(([k, label]) => `<a class="ml-chip ml-c-${k}${k === ML.cat ? ' on' : ''}" href="${mlHref({ cat: k === ML.cat ? '' : k, thread: '' })}">${label} <b>${d.cats[k] || 0}</b></a>`).join('');
  const all = d.boxes.filter((b) => !b.gone).reduce((n, b) => n + b.pending, 0);
  const empty = ML.q ? '没有搜到' : ML.view === 'pending' ? '没有待回复的，都处理完了' : ML.view === 'promo' ? '没有推销信' : '这里是空的';
  const rows = d.threads.length ? d.threads.map(mlRow).join('') + (d.total > d.threads.length ? `<div class="ml-more">还有 ${d.total - d.threads.length} 个，搜一下或选个邮箱、分类缩小范围</div>` : '') : `<div class="ml-none">${empty}</div>`;
  const acts = `<div class="ml-acts"><button class="btn small" data-ml-sync ${d.syncing ? 'disabled' : ''}>${d.syncing ? '正在同步…' : '立即同步'}</button></div>`;
  // 读信区原样搬到新页面里（不是复制 HTML）：回信框里打的字、光标、按钮都还在
  const oldRead = ML.thread ? $('.ml-read') : null;
  const keepUi = oldRead ? mlKeepUi() : null;
  const listTop = $('.ml-rows')?.scrollTop || 0;
  const typing = document.activeElement?.matches?.('[data-ml-q]') ? document.activeElement.selectionStart : null;
  view.innerHTML = `${mlHead(mlLede(d), acts)}
  <div class="ml${ML.thread ? ' reading' : ''}">
    <nav class="ml-boxes" aria-label="客服邮箱">
      <a class="ml-box ml-all${!ML.box ? ' on' : ''}" href="${mlHref({ box: '', thread: '', cat: '' })}"><span class="tv-ic ml-ic-all"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3.5" width="12" height="9" rx="1.6"/><path d="m2.6 4.4 5.4 4.2 5.4-4.2"/></svg></span><span class="ml-bn"><b>全部邮箱</b></span>${all ? `<span class="ml-n">${all}</span>` : ''}</a>
      ${d.boxes.map(mlBoxRow).join('')}
    </nav>
    <section class="ml-list">
      <div class="ml-tabs">${tabs}</div>
      <label class="ml-search"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg><input type="search" data-ml-q value="${esc(ML.q)}" placeholder="搜主题、发件人、正文" aria-label="搜索邮件"></label>
      ${cats ? `<div class="ml-cats">${cats}</div>` : ''}
      <div class="ml-rows">${rows}</div>
    </section>
    <article class="ml-read">${oldRead ? '' : mlBlank()}</article>
  </div>`;
  if (oldRead) {
    $('.ml-read').replaceWith(oldRead);
    mlRestoreUi(keepUi);
  }
  $('.ml-rows').scrollTop = listTop;
  if (typing != null) {
    const input = $('[data-ml-q]');
    input.focus();
    input.setSelectionRange(typing, typing);
  }
  tvIconBind(view);
  mlBind();
}

const mlBlank = () => `<div class="ml-blank"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3.5" width="12" height="9" rx="1.6"/><path d="m2.6 4.4 5.4 4.2 5.4-4.2"/></svg><span>选一封信来看</span><small title="在飞书里回的，下次同步也会算“已回复”。">能直接回，也能让 Agent 起草；不用回的点“处理完了”。</small></div>`;

function mlMarkRow() {
  view.querySelectorAll('.ml-row').forEach((r) => r.classList.toggle('on', r.dataset.key === `${ML.tbox}|${ML.thread}`));
  $('.ml')?.classList.toggle('reading', !!ML.thread);
}

async function mlOpen({ quiet = false } = {}) {
  const pane = $('.ml-read');
  if (!pane) return;
  if (!ML.thread) {
    ML.read = null;
    pane.innerHTML = mlBlank();
    mlMarkRow();
    return;
  }
  const box = ML.tbox;
  if (!box) {
    pane.innerHTML = mlBlank();
    return;
  }
  if (!quiet && (ML.read?.thread !== ML.thread || ML.read?.box !== box)) pane.innerHTML = '<div class="ml-blank"><span>正在打开…</span></div>';
  let d;
  try {
    d = await api(`/api/mail/thread?${new URLSearchParams({ box, thread: ML.thread })}`);
  } catch (e) {
    if (!quiet) pane.innerHTML = `<div class="ml-blank"><span>打不开这封信</span><small>${esc(e.message)}</small></div>`;
    return;
  }
  // 对话里的链接带的是会话短编号（Agent 看不到长的，见 src/mail.mjs 的 mailRef）：换回真的，地址栏也换掉
  if (ML.thread === d.ref && ML.tbox === d.box && d.ref !== d.thread) {
    ML.thread = d.thread;
    history.replaceState(null, '', mlHref());
  }
  if (ML.thread !== d.thread || ML.tbox !== d.box || state.route?.name !== 'mail') return;
  const same = ML.read?.thread === d.thread && ML.read?.box === d.box;
  // 悄悄重读时信和授权都没变，就不重画（正在打字、用输入法拼字时不被打断）
  const sig = JSON.stringify([d, ML.auth?.connected, ML.auth?.pending?.url, ML.auth?.error, ML.auth?.user, ML.auth?.zoho]);
  if (quiet && same && sig === ML.sig && $('[data-ml-compose], .ml-rh')) return void (ML.read = d);
  ML.sig = sig;
  const keep = mlKeepUi();
  ML.read = d;
  mlMarkRow();
  pane.innerHTML = mlReader(d);
  mlBindReader(d);
  if (quiet && same) mlRestoreUi(keep);
  else pane.scrollTop = 0;
}

// 读信区：客服邮件页右边那栏，或对话页右边的读信栏（见文件末尾）。两处不会同时在
const mlPane = () => $('.ml-read') || $('#mailPane.on');

// 悄悄重读（新邮件同步进来、授权好了）时重画读信区：滚动位置、正在打字的框和光标都留着
function mlKeepUi() {
  const pane = mlPane();
  const a = document.activeElement;
  const field = a?.matches?.('[data-ml-text]') ? '[data-ml-text]' : a?.matches?.('[data-ml-hint]') ? '[data-ml-hint]' : '';
  return { top: pane?.scrollTop || 0, field, start: field ? a.selectionStart : 0, end: field ? a.selectionEnd : 0 };
}
function mlRestoreUi(k) {
  const pane = mlPane();
  if (pane) pane.scrollTop = k.top;
  if (!k.field) return;
  const el = $(k.field);
  if (!el) return;
  el.focus({ preventScroll: true });
  try {
    el.setSelectionRange(k.start, k.end);
  } catch {}
}
function mlRepaint() {
  const pane = mlPane();
  if (!pane || !ML.read) return;
  const keep = mlKeepUi();
  pane.innerHTML = mlReader(ML.read, pane.id === 'mailPane');
  mlBindReader(ML.read);
  mlRestoreUi(keep);
}

// ---------- 翻译来信 ----------
// 不是中文的来信，信头右边、日期左边一个“翻译成中文”：点了才问 Agent（见 src/mail-translate.mjs），译文换掉正文显示，再点切回原文。
// 翻过的存在本机，换会话、刷新页面后再点马上出来。译文和原文一样只当文字显示
const ML_TR = {}; // `${box}|${信的编号}` → { busy } | { err } | { lang, subject, text, cut, show }
const mlTrKey = (box, id) => `${box}|${id}`;
const TR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>';

// 来信大半是中文就不给；日文汉字多，有假名就算外文
function mlNeedsTr(m) {
  if (m.out) return false;
  const s = String(m.main || m.quoted || '').slice(0, 4000).replace(/https?:\/\/\S+|[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '');
  const letters = (s.match(/\p{L}/gu) || []).length;
  if (letters < 3) return false;
  if ((s.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) || []).length >= 2) return true;
  return (s.match(/\p{Script=Han}/gu) || []).length / letters < 0.3;
}

// 信头右边、日期左边的按钮：翻译成中文 → 翻译中… → 看原文 / 看译文；没翻出来是“再试一次”
function mlTrBtn(m, box) {
  if (!mlNeedsTr(m)) return '';
  const t = ML_TR[mlTrKey(box, m.id)];
  const b = (label, title, extra = '') => `<button class="btn small ml-trgo" data-ml-tr="${esc(m.id)}" title="${title}"${extra}>${TR_ICON}${label}</button>`;
  if (t?.busy) return b('翻译中…', '正在翻译，一般几秒', ' aria-busy="true"');
  if (t?.text) return t.show ? b('看原文', '切回客户写的原文') : b('看译文', '再看中文译文');
  if (t?.err) return b('再试一次', '重新翻译');
  return b('翻译成中文', '问一次 Agent，几秒钟。翻过的存在本机，再点马上出来');
}

// 正文那块：点了翻译、没切回原文时显示译文，上面一行小字说译自什么语言；正在翻、没翻出来也在正文上面说一句
function mlMain(m, box) {
  const orig = m.main || (m.quoted ? '' : '（正文是空的）');
  const t = mlNeedsTr(m) ? ML_TR[mlTrKey(box, m.id)] : null;
  if (t?.text && t.show) {
    const note = `${t.lang ? `译自${esc(t.lang)} · ` : ''}Agent 翻译的，金额、编号、链接以原文为准${t.cut ? '；原信太长，只翻了前面一部分' : ''}`;
    return `<div class="ml-body ml-trd"><div class="ml-trn">${note}</div>${t.subject ? `<div class="ml-trs">主题：${esc(t.subject)}</div>` : ''}${esc(t.text)}</div>`;
  }
  const tip = t?.busy ? '<div class="ml-trn">正在翻译成中文，一般几秒…</div>' : t?.err ? `<div class="ml-trn err">没翻出来：${esc(t.err)}</div>` : '';
  return `<div class="ml-body">${tip}${esc(orig)}</div>`;
}

// 只重画这一封信的按钮和正文：别的信展开、收起的样子，回信框里正在写的字都不动
function mlTrPaint(box, id, open = false) {
  const m = ML.read?.box === box ? ML.read.messages.find((x) => x.id === id) : null;
  const el = m && [...(mlPane()?.querySelectorAll('[data-ml-mid]') || [])].find((x) => x.dataset.mlMid === id);
  if (!el) return;
  if (open && el.tagName === 'DETAILS') el.open = true;
  const main = el.querySelector('.ml-main');
  if (main) main.innerHTML = mlMain(m, box);
  const b = el.querySelector('[data-ml-tr]');
  if (b) b.outerHTML = mlTrBtn(m, box);
}

async function mlTr(id) {
  const d = ML.read;
  if (!d?.messages.some((x) => x.id === id)) return;
  const k = mlTrKey(d.box, id);
  const t = ML_TR[k];
  if (t?.busy) return;
  if (t?.text) {
    t.show = !t.show;
    return mlTrPaint(d.box, id, true);
  }
  ML_TR[k] = { busy: true };
  mlTrPaint(d.box, id, true);
  try {
    const r = await api('/api/mail/translate', { method: 'POST', body: { box: d.box, thread: d.thread, id } });
    ML_TR[k] = { lang: r.lang, subject: r.subject, text: r.text, cut: r.cut, show: true };
  } catch (e) {
    ML_TR[k] = { err: e.message };
  }
  mlTrPaint(d.box, id);
}

// 客服邮件页和对话页右边读信栏共用。收起的信按钮在信头里，preventDefault 让点按钮不顺带展开、收起
document.addEventListener('click', (ev) => {
  const b = ev.target.closest?.('[data-ml-tr]');
  if (!b?.closest('.ml-read, #mailPane')) return;
  ev.preventDefault();
  mlTr(b.dataset.mlTr);
});

// ---------- 回信 ----------
const ML_DRAFTS = 'jot-mail-drafts';
const mlKey = (d) => `${d.box}|${d.thread}`;
function mlDrafts() {
  if (!ML.drafts) {
    try {
      ML.drafts = JSON.parse(localStorage.getItem(ML_DRAFTS) || '{}') || {};
    } catch {
      ML.drafts = {};
    }
  }
  return ML.drafts;
}
function mlSaveDrafts() {
  try {
    const all = Object.fromEntries(Object.entries(mlDrafts()).filter(([, v]) => v.text?.trim() || v.hint?.trim()));
    localStorage.setItem(ML_DRAFTS, JSON.stringify(all));
  } catch {}
}
const mlDraft = (d) => (mlDrafts()[mlKey(d)] ||= { text: '', hint: '' });
const mlNewKey = () => String(globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
const mlTo = (r) => (r.to.name ? `${r.to.name} <${r.to.addr}>` : r.to.addr);

// 这个邮箱用哪边的授权发信：飞书的公共邮箱用飞书授权（页面上连接）；Zoho 的邮箱用本机的 Zoho 授权
// （和 Zoho 归档共用，页面上不用连，也没有“断开”）。返回的样子和飞书的一样：{ configured, connected, error, zoho }
// “接数据”页加的邮箱（imap）用它自己的 SMTP 登录发，存好就能发，也没有“断开”
function mlAuthOf(d, a) {
  if (d?.provider === 'imap') return { configured: true, connected: true, imap: true };
  if (d?.provider !== 'zoho') return a;
  const z = a?.zoho;
  return { configured: !!z?.configured, connected: !!z?.connected, error: z?.error || null, zoho: true };
}
const ML_ZOHO_OFF = 'Zoho 授权失效了，要在 Zoho API Console 重新生成授权码换一次（让 Agent 帮你弄）。现在只能起草。';

function mlCompose(d) {
  // 系统通知、垃圾邮件不给回（回垃圾邮件等于告诉对方这个地址有人看）
  if (!d.reply?.to?.addr || d.status === 'auto' || d.status === 'spam') return '';
  const k = mlKey(d);
  const a = mlAuthOf(d, ML.auth);
  const busy = ML.busy[k] || '';
  let send = '';
  let note;
  if (a?.zoho && !a.configured) note = '没有 Zoho 的凭证，发不了信，只能起草（怎么配见 docs/manual.md 的“客服邮件”）。';
  else if (a?.zoho && !a.connected) note = `<span class="ml-cerr">${esc(a.error || ML_ZOHO_OFF)}</span>`;
  else if (!a?.configured) note = '没有飞书应用的配置，发不了信，只能起草（怎么配见 docs/manual.md 的“客服邮件”）。';
  else if (!a.connected) {
    send = `<button class="btn small primary" data-ml-connect${a.pending ? ' disabled' : ''}>${a.pending ? '等你授权…' : '连接飞书发信'}</button>`;
    note = a.pending
      ? `在浏览器里打开 <a href="${esc(a.pending.url)}" target="_blank" rel="noopener noreferrer">飞书授权页</a>，点“授权”。授权好了这里自动变成“发送”。`
      : a.error ? `<span class="ml-cerr">${esc(a.error)}</span>` : '发信要用你的飞书账号授权一次：只申请“发送邮件”，之后自动续期。';
  } else {
    send = `<button class="btn small primary" data-ml-send${busy ? ' disabled' : ''} title="先给你看一遍发给谁、正文，点“确认发送”才发（⌘ + 回车）">${busy === 'send' ? '正在发送…' : '立即发送'}</button>`;
    note = a.imap
      ? `用“接数据”页填的登录从 ${esc(d.box)} 发出，下面附上客户最后一封信的引用`
      : a.zoho
      ? `用 Zoho 的授权从 ${esc(d.box)} 发出，下面附上客户最后一封信的引用`
      : `以 ${esc(a.user?.name || '你')} 的飞书授权从 ${esc(d.box)} 发出，下面附上客户最后一封信的引用 · <button class="text-btn" data-ml-logout>断开</button>`;
  }
  const err = ML.err[k] ? `<div class="ml-cerr" role="alert">${esc(ML.err[k])}</div>` : '';
  // translate="no"：浏览器的翻译插件别往回信框、确认框里塞译文，看到的就是发出去的
  return `<section class="ml-compose notranslate${busy ? ' busy' : ''}" data-ml-compose translate="no">
    <div class="ml-ch"><b>回复</b><span title="${esc(d.reply.to.addr)}">${esc(mlTo(d.reply))}</span><small>${esc(d.reply.subject)}</small></div>
    <textarea data-ml-text rows="5" placeholder="写回信。也可以在下面写几句要点（中文就行），让 Agent 起草英文回信" aria-label="回信正文"${busy ? ' readonly' : ''}></textarea>
    <div class="ml-cbar">
      <input data-ml-hint maxlength="1000" placeholder="要点（可选）：比如“同意退款，3–5 个工作日到账”" aria-label="给 Agent 的要点">
      <button class="btn small" data-ml-draft${busy ? ' disabled' : ''} title="按这个会话、以前的回信和你写的要点起草，填进上面的框，不会自己发">${busy === 'draft' ? '正在起草…' : '让 Agent 起草'}</button>
      ${send}
    </div>
    ${err}
    <div class="ml-cnote">${note}</div>
    ${ML.confirming === k && a?.connected ? mlConfirm(d) : ''}
  </section>`;
}

const mlConfirm = (d) => mlConfirmHtml(d, mlDraft(d).text.trim(), 'data-ml-go', 'data-ml-cancel');

// 发之前再看一眼：[方括号] 没填的、不是英文的（默认只发英文；[方括号] 里的不算，那是没填的空）
const ML_HOLE = /\[[^\]\n]{1,40}\]/g;
const ML_NOT_EN = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;
function mlChecks(text) {
  const out = [];
  const holes = [...new Set(text.match(ML_HOLE) || [])];
  if (holes.length) out.push(`里面还有 ${holes.map(esc).join('、')} 没填`);
  const lines = text.split('\n');
  const n = lines.findIndex((l) => ML_NOT_EN.test(l.replace(ML_HOLE, '')));
  if (n >= 0) out.push(`第 ${n + 1} 行不是英文：“${esc(cutText(lines[n].trim(), 40))}”。默认只发英文，确定要这样发？`);
  return out.map((t) => `<p class="ml-cerr">${t}</p>`).join('');
}

function mlConfirmHtml(d, text, go, cancel) {
  return `<div class="ml-cf" role="dialog" aria-label="确认发送">
    <b>确认发送这封回信？</b>
    <dl><dt>从</dt><dd>${esc(d.box_name)} &lt;${esc(d.box)}&gt;</dd><dt>给</dt><dd>${esc(mlTo(d.reply))}</dd><dt>主题</dt><dd>${esc(d.reply.subject)}</dd></dl>
    <div class="ml-cf-body">${esc(text)}</div>
    ${mlChecks(text)}
    <p class="ml-cf-tip">发出去就收不回了。</p>
    <div class="ml-cf-acts"><button class="btn small primary" ${go}>确认发送</button><button class="btn small" ${cancel}>再改改</button></div>
  </div>`;
}

async function mlDoDraft(d) {
  const k = mlKey(d);
  const dr = mlDraft(d);
  ML.busy[k] = 'draft';
  delete ML.err[k];
  mlRepaint();
  const before = dr.text;
  try {
    const r = await api('/api/mail/draft', { method: 'POST', body: { box: d.box, thread: d.thread, hint: dr.hint } });
    dr.text = r.text;
    mlSaveDrafts();
    const undo = before.trim() ? { label: '撤销', fn: () => { dr.text = before; mlSaveDrafts(); mlRepaint(); } } : undefined;
    toast(before.trim() ? '起草好了，换掉了原来写的' : '起草好了，看一遍、改一改再发', undo);
  } catch (e) {
    ML.err[k] = e.message;
  } finally {
    delete ML.busy[k];
    if (ML.read && mlKey(ML.read) === k) mlRepaint();
  }
}

async function mlDoSend(d) {
  const k = mlKey(d);
  const dr = mlDraft(d);
  const text = dr.text.trim();
  // 同一份回信用同一个去重键：点两次、网络断了重发都只发一封；改过字就是新的一封
  if (!dr.dedupe || dr.sending !== text) {
    dr.dedupe = mlNewKey();
    dr.sending = text;
    mlSaveDrafts();
  }
  ML.busy[k] = 'send';
  ML.confirming = '';
  delete ML.err[k];
  mlRepaint();
  try {
    const r = await api('/api/mail/send', { method: 'POST', body: { box: d.box, thread: d.thread, text, to: d.reply.to.addr, dedupe: dr.dedupe, confirm: true } });
    delete mlDrafts()[k];
    mlSaveDrafts();
    toast(`发出去了：${r.to}`);
  } catch (e) {
    ML.err[k] = e.message;
    if (e.status === 401) ML.auth = await api('/api/mail/auth').catch(() => ML.auth);
  } finally {
    delete ML.busy[k];
  }
  if (ML.read && mlKey(ML.read) === k) mlRepaint();
  await mlReload();
}

// 改了状态、发了信以后重读：客服邮件页重读列表和信；对话页重读右边那封信，回信卡片和侧栏的数也跟着变
function mlReload() {
  if (state.route?.name === 'mail') return mlLoad({ quiet: true });
  refreshSide().catch(() => {});
  mrRefresh().catch(() => {});
  return mpLoad({ quiet: true });
}

function mlBindCompose(d) {
  const box = $('[data-ml-compose]');
  if (!box) return;
  const k = mlKey(d);
  const dr = mlDraft(d);
  const ta = $('[data-ml-text]');
  const hint = $('[data-ml-hint]');
  const fit = () => {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight + 2, Math.max(240, innerHeight * 0.5))}px`;
  };
  ta.value = dr.text;
  hint.value = dr.hint;
  fit();
  let t;
  ta.addEventListener('input', () => {
    dr.text = ta.value;
    fit();
    clearTimeout(t);
    t = setTimeout(mlSaveDrafts, 400);
    if (ML.confirming === k) {
      ML.confirming = '';
      box.querySelector('.ml-cf')?.remove();
    }
  });
  hint.addEventListener('input', () => {
    dr.hint = hint.value;
    clearTimeout(t);
    t = setTimeout(mlSaveDrafts, 400);
  });
  hint.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.isComposing && !ML.busy[k]) {
      ev.preventDefault();
      mlDoDraft(d);
    }
  });
  const ask = () => {
    if (!dr.text.trim()) {
      ML.err[k] = '回信是空的：先写几句，或者让 Agent 起草';
      return mlRepaint();
    }
    delete ML.err[k];
    ML.confirming = k;
    mlRepaint();
    $('[data-ml-go]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  ta.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey) && !ev.isComposing && mlAuthOf(d, ML.auth)?.connected && !ML.busy[k]) {
      ev.preventDefault();
      ask();
    }
  });
  $('[data-ml-draft]')?.addEventListener('click', () => mlDoDraft(d));
  $('[data-ml-send]')?.addEventListener('click', ask);
  $('[data-ml-go]')?.addEventListener('click', () => mlDoSend(d));
  $('[data-ml-cancel]')?.addEventListener('click', () => {
    ML.confirming = '';
    mlRepaint();
    $('[data-ml-text]')?.focus();
  });
  $('[data-ml-connect]')?.addEventListener('click', async () => {
    try {
      const p = await api('/api/mail/auth/start', { method: 'POST' });
      ML.auth = { ...ML.auth, pending: p, error: null };
      mlRepaint();
      window.open(p.url, '_blank', 'noopener');
    } catch (e) {
      toast(e.message);
    }
  });
  $('[data-ml-logout]')?.addEventListener('click', async () => {
    try {
      ML.auth = await api('/api/mail/auth/logout', { method: 'POST' });
      toast('断开了，要发信时再连接一次');
      mlRepaint();
    } catch (e) {
      toast(e.message);
    }
  });
}

function mlPeople(list) {
  return list.map((p) => `<span title="${esc(p.addr)}">${esc(p.name || p.addr)}</span>`).join('、');
}

function mlMsg(m, i, all, box = ML.read?.box || '') {
  const att = m.attachments.filter((a) => !a.inline);
  // 长会话：只把最后两封和最后一封来信展开，前面的收成一行
  const lastIn = all.map((x) => !x.out).lastIndexOf(true);
  const open = all.length <= 3 || i >= all.length - 2 || i === lastIn;
  const head = `<div class="ml-mh"><span class="ml-av${m.out ? ' out' : ''}">${mlLetter(m.from)}</span>
      <div class="ml-mw"><div><b>${esc(mlWho(m.from))}</b>${m.from.name && m.from.addr ? `<span class="ml-addr">&lt;${esc(m.from.addr)}&gt;</span>` : ''}${m.out ? '<span class="ml-st ml-s-replied">我们回的</span>' : ''}${m.folder === 'SPAM' ? '<span class="ml-st ml-s-spam">垃圾邮件</span>' : ''}${m.unread ? '<span class="ml-st ml-s-pending">未读</span>' : ''}</div>
      <small>${m.to.length ? `收件人：${mlPeople(m.to)}` : ''}${m.cc.length ? `　抄送：${mlPeople(m.cc)}` : ''}</small></div>
      <div class="ml-mside">${mlTrBtn(m, box)}<time title="${esc(mlFull(m.at))}">${esc(mlFull(m.at))}</time></div></div>`;
  const body = `<div class="ml-main">${mlMain(m, box)}</div>
    ${m.quoted ? `<details class="ml-q"${m.main ? '' : ' open'}><summary>引用的原信</summary><div class="ml-body">${esc(m.quoted)}</div></details>` : ''}
    ${m.cut ? '<div class="ml-note">正文太长，只存了前 6 万字，全文到邮箱里看。</div>' : ''}
    ${att.length ? `<div class="ml-atts">${att.map((a) => `<span class="file-chip" title="附件到邮箱里看">${FILE_ICON}<span class="fn">${esc(a.name)}</span>${a.big ? '<span class="fs">超大附件</span>' : ''}</span>`).join('')}</div>` : ''}`;
  const mid = `data-ml-mid="${esc(m.id)}"`;
  if (open) return `<section class="ml-msg${m.out ? ' out' : ''}" ${mid}>${head}${body}</section>`;
  return `<details class="ml-msg ml-fold${m.out ? ' out' : ''}" ${mid}><summary>${head}<div class="ml-fsnip">${esc(cutText((m.main || m.quoted).replace(/\s+/g, ' '), 140))}</div></summary>${body}</details>`;
}

// inPane：对话页右边的读信栏。没有“回到列表”，右上角换成“在客服邮件页打开”和关掉
function mlReader(d, inPane = false) {
  const st = d.status;
  const doneBtn = st === 'pending' || st === 'promo' ? '<button class="btn small primary" data-ml-done="1" title="不用回或者已经在别处处理了：从待回复里拿掉。客户再来信会重新算待回复">处理完了</button>'
    : st === 'done' ? '<button class="btn small" data-ml-done="0" title="放回待回复">放回待回复</button>' : '';
  const customer = d.messages.find((m) => !m.out)?.from;
  // 推销是按规则认的，认错了在这里改；改过的记在本机
  const kindBtn = st === 'promo' ? '<button class="btn small" data-ml-kind="customer" title="这是客户的信，不是推销：放回待回复">不是推销</button>'
    : st === 'pending' ? '<button class="btn small" data-ml-kind="promo" title="这是推销信：挪到“推销”里，不算待回复">是推销</button>' : '';
  const top = inPane
    ? `<div class="mp-tools"><a class="icon-btn" href="${esc(mrHref(d))}" title="在客服邮件页打开（写了一半的回信也在）" aria-label="在客服邮件页打开"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" stroke-linecap="round" stroke-linejoin="round"/></svg></a>${MP_CLOSE}</div>`
    : '<button class="icon-btn ml-back" data-ml-close title="回到列表" aria-label="回到列表"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m10 3.5-4.5 4.5 4.5 4.5"/></svg></button>';
  return `<header class="ml-rh">
      ${top}
      <h2>${esc(d.subject)}</h2>
      <div class="ml-rtags"><span class="ml-st ml-s-${st}">${ML_STATUS[st]}${st === 'done' && d.done_at ? ` · ${esc(mlAgo(d.done_at))}` : ''}</span><span class="ml-tag ml-c-${d.cat}">${ML_CATS[d.cat]}</span><span class="ml-bx">${esc(d.box_name)} · ${esc(d.box)}</span></div>
      <div class="ml-racts">${doneBtn}${kindBtn}
        ${customer?.addr ? `<button class="btn small" data-ml-copy="${esc(customer.addr)}" title="复制客户的邮箱，去后台查这个用户">复制客户邮箱</button>` : ''}
        ${d.reply?.to?.addr && d.status !== 'auto' && d.status !== 'spam' ? '<button class="btn small" data-ml-reply title="跳到下面的回信框">回信</button>' : ''}
        <button class="btn small" data-ml-ask title="把最后一封来信填进对话框，问 Agent 怎么处理（能查站点数据、代码）。你按发送才会问">问 Agent 怎么回</button>
      </div>
    </header>
    <div class="ml-msgs">${d.messages.map((m, i, all) => mlMsg(m, i, all, d.box)).join('')}</div>
    ${mlCompose(d)}`;
}

function mlBind() {
  $('[data-ml-sync]')?.addEventListener('click', async (ev) => {
    const b = ev.currentTarget;
    b.disabled = true;
    b.textContent = '正在同步…';
    try {
      const r = await api('/api/mail/sync', { method: 'POST' });
      toast(r.started ? '开始同步，新邮件一般一两分钟内到' : '已经在同步了');
    } catch (e) {
      toast(e.message);
      b.disabled = false;
      b.textContent = '立即同步';
    }
  });
  const input = $('[data-ml-q]');
  let t;
  input?.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      ML.q = input.value.trim();
      history.replaceState(null, '', mlHref({ thread: '' }));
      ML.thread = '';
      mlLoad();
    }, 280);
  });
}

function mlBindReader(d) {
  mlBindCompose(d);
  $('[data-ml-reply]')?.addEventListener('click', () => {
    const ta = $('[data-ml-text]');
    ta?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    ta?.focus({ preventScroll: true });
  });
  $('[data-ml-close]')?.addEventListener('click', () => (location.hash = mlHref({ thread: '' })));
  $('[data-ml-done]')?.addEventListener('click', async (ev) => {
    const done = ev.currentTarget.dataset.mlDone === '1';
    try {
      await api('/api/mail/done', { method: 'POST', body: { box: d.box, thread: d.thread, done } });
    } catch (e) {
      return toast(e.message);
    }
    toast(done ? '处理完了，客户再来信会重新算待回复' : '放回待回复了', done ? { label: '撤销', fn: () => api('/api/mail/done', { method: 'POST', body: { box: d.box, thread: d.thread, done: false } }).then(mlReload) } : undefined);
    await mlReload();
  });
  $('[data-ml-kind]')?.addEventListener('click', async (ev) => {
    const kind = ev.currentTarget.dataset.mlKind;
    const was = d.kind || null;
    try {
      await api('/api/mail/kind', { method: 'POST', body: { box: d.box, thread: d.thread, kind } });
    } catch (e) {
      return toast(e.message);
    }
    toast(kind === 'promo' ? '挪到“推销”里了' : '放回待回复了', { label: '撤销', fn: () => api('/api/mail/kind', { method: 'POST', body: { box: d.box, thread: d.thread, kind: was } }).then(mlReload) });
    await mlReload();
  });
  $('[data-ml-copy]')?.addEventListener('click', async (ev) => {
    try {
      await navigator.clipboard.writeText(ev.currentTarget.dataset.mlCopy);
      toast('客户邮箱复制好了');
    } catch {
      toast('复制不了，手动选一下');
    }
  });
  $('[data-ml-ask]')?.addEventListener('click', () => {
    const last = [...d.messages].reverse().find((m) => !m.out) || d.messages.at(-1);
    const replied = d.messages.filter((m) => m.out).at(-1);
    const site = d.site || d.box.split('@')[1];
    const text = cutText((last.main || last.quoted || '').trim(), 3000);
    const before = replied && replied.at < last.at ? `\n\n我们上一次回的是：\n${cutText((replied.main || '').trim(), 1200)}` : '';
    const ask = `${site} 的客服邮箱（box=${d.box} thread=${d.ref}）收到一封信（分类：${ML_CATS[d.cat]}），主题是“${d.subject}”。客户写的：\n${text}${before}\n\n帮我看看客户要什么，给个处理建议，再起草一封英文回信。`;
    // 在对话页右边栏里点的：填进这个对话的输入框，接着问
    const input = state.route?.name === 'chat' && $('#input');
    if (input) {
      input.value = ask;
      input.dispatchEvent(new Event('input'));
      return input.focus();
    }
    state.pendingAsk = ask;
    location.hash = '#/chat';
  });
}

// 新邮件同步进来了（服务端看到归档变了会发 mail 事件）：侧栏的数跟着变，正在看就悄悄重读
async function mlOnEvent() {
  refreshSide().catch(() => {});
  if (state.route?.name === 'chat') return Promise.all([mrRefresh(), mpLoad({ quiet: true })]);
  if (state.route?.name !== 'mail' || !ML.list) return;
  await mlLoad({ quiet: true });
}

// ---------- 对话里的回信卡片 ----------
// Agent 在对话里写 ```mail-reply 邮箱 会话短编号（换行写正文）```，app.js 的 md() 调 mrCard 画成卡片，paintChat 画完调 mrHydrate
// 补上收件人、主题和按钮。收件人、主题按会话里客户最后一封来信算（发信时服务端再核对一遍），不用 Agent 写的。
// 发信和客服邮件页一样：点“立即发送”看一遍，点“确认发送”才发。改过的字、发没发过记在本机（jot-mail-cards），刷新、重画都还在
const MR = { threads: {}, auth: null, authAt: 0, cards: null, ui: {} };
const MR_STORE = 'jot-mail-cards';
const MR_BOX = /^[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+$/i;
const MR_THREAD = /^[A-Za-z0-9=_-]{1,200}$/;
const MR_CHECK = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function mrHash(s) {
  let h = 5381;
  for (const c of s) h = (h * 33 + c.codePointAt(0)) >>> 0;
  return h.toString(36);
}
function mrCards() {
  if (!MR.cards) {
    try {
      MR.cards = JSON.parse(localStorage.getItem(MR_STORE) || '{}') || {};
    } catch {
      MR.cards = {};
    }
  }
  return MR.cards;
}
function mrSave() {
  try {
    const keep = Object.entries(mrCards()).filter(([, v]) => v.sent || typeof v.text === 'string').sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 200);
    localStorage.setItem(MR_STORE, JSON.stringify(Object.fromEntries(keep)));
  } catch {}
}
const mrKey = (card) => `${card.dataset.mrBox}|${card.dataset.mrThread}`;
const mrState = (card) => (mrCards()[card.dataset.mr] ||= { at: Date.now() });
const mrUi = (card) => (MR.ui[card.dataset.mr] ||= {});
const mrText = (card) => card.querySelector('[data-mr-text]')?.value ?? '';
const mrHref = (d) => `#/mail/${encodeURIComponent(d.box)}?v=all&t=${encodeURIComponent(d.thread)}`;
const mrEach = (id, fn) => document.querySelectorAll('[data-mr]').forEach((c) => c.dataset.mr === id && fn(c));

/** ```mail-reply 后面的 “邮箱 会话” 和块里的正文 → 卡片（只有正文，收件人这些等 mrHydrate 读到会话再补） */
function mrCard(info, body) {
  const [box = '', thread = ''] = String(info || '').trim().split(/\s+/);
  const lines = String(body || '').split('\n');
  // 模型照着说明里缩进的例子写，整块可能都缩进了：去掉共同的缩进
  const pad = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^[ \t]*/)[0].length));
  const text = lines.map((l) => l.slice(Number.isFinite(pad) ? pad : 0)).join('\n').replace(/^(?:[ \t]*\n)+|\s+$/g, '');
  if (!MR_BOX.test(box) || !MR_THREAD.test(thread) || !text.trim()) return null;
  const b = box.toLowerCase();
  return `<div class="mr notranslate" translate="no" data-mr="${esc(`${b}|${thread}|${mrHash(text)}`)}" data-mr-box="${esc(b)}" data-mr-thread="${esc(thread)}">
    <div class="mr-head"><b>回信</b><span class="mr-to">正在读这个会话…</span></div>
    <textarea class="mr-text" data-mr-text rows="6" aria-label="回信正文">${esc(text)}</textarea>
    <div class="mr-foot"></div>
  </div>`;
}

async function mrAuth(force = false) {
  if (!force && MR.auth && Date.now() - MR.authAt < 30_000) return;
  MR.auth = await api('/api/mail/auth').catch(() => MR.auth || { configured: false, connected: false });
  MR.authAt = Date.now();
}
async function mrThread(k, force = false) {
  const hit = MR.threads[k];
  if (!force && hit && Date.now() - hit.at < 60_000) return;
  const [box, thread] = k.split('|');
  try {
    const d = await api(`/api/mail/thread?${new URLSearchParams({ box, thread })}`);
    MR.threads[k] = { at: Date.now(), d: d.available ? d : null, error: d.available ? '' : d.reason || '读不到客服邮件归档' };
  } catch (e) {
    MR.threads[k] = { at: Date.now(), d: null, error: e.status === 404 ? '找不到这个会话：Agent 写的邮箱或会话编号不对，让它用 mail_list 重新查一下' : e.message };
  }
}

/** paintChat 换了对话内容以后调：绑上输入框，读会话和发信授权，画按钮；回答里列到的待回复会话，在回答下面问要不要现在回 */
async function mrHydrate(root = document, force = false) {
  const cards = [...root.querySelectorAll('[data-mr]')];
  const links = mqLinks(root);
  if (!cards.length && !links.length) return;
  cards.forEach(mrBind);
  cards.forEach(mrPaint);
  const keys = new Set([...cards.map(mrKey), ...links]);
  await Promise.all([cards.length ? mrAuth(force) : null, ...[...keys].map((k) => mrThread(k, force))]);
  document.querySelectorAll('[data-mr]').forEach(mrPaint);
  mqPaint();
}
// 新邮件同步进来、授权好了（mail 事件）：重读一遍
const mrRefresh = () => mrHydrate(document, true);

function mrBind(card) {
  if (card.dataset.bound) return;
  card.dataset.bound = '1';
  const st = mrState(card);
  const ta = card.querySelector('[data-mr-text]');
  if (typeof st.text === 'string') ta.value = st.text;
  const fit = () => {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight + 2, Math.max(260, innerHeight * 0.6))}px`;
  };
  requestAnimationFrame(fit);
  let t;
  ta.addEventListener('input', () => {
    st.text = ta.value;
    st.at = Date.now();
    fit();
    clearTimeout(t);
    t = setTimeout(mrSave, 400);
    const ui = mrUi(card);
    if (ui.confirming || ui.err) {
      ui.confirming = false;
      ui.err = '';
      mrPaint(card);
    }
  });
  ta.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey) && !ev.isComposing) {
      ev.preventDefault();
      mrAsk(card);
    }
  });
}

function mrPaint(card) {
  const info = MR.threads[mrKey(card)];
  const d = info?.d;
  const st = mrState(card);
  const ui = mrUi(card);
  const a = mlAuthOf(d, MR.auth);
  const head = card.querySelector('.mr-to');
  const foot = card.querySelector('.mr-foot');
  const ta = card.querySelector('[data-mr-text]');
  card.classList.toggle('sent', !!st.sent);
  ta.readOnly = !!st.sent || !!ui.busy;
  if (!info) {
    head.textContent = '正在读这个会话…';
    foot.innerHTML = '';
    return;
  }
  if (!d) {
    head.innerHTML = `<span class="ml-cerr">${esc(info.error)}</span>`;
    foot.innerHTML = '';
    return;
  }
  const open = `<a class="btn small" href="${esc(mrHref(d))}" data-mr-open title="在右边打开这个会话看客户的原信，卡片里的回信一起带过去，在那边也能改、能发">看原信</a>`;
  if (!d.reply?.to?.addr) {
    head.innerHTML = `<span>${esc(d.subject)}</span><small class="ml-cerr">这个会话里没有客户的来信，没法回</small>`;
    foot.innerHTML = `<div class="mr-bar"><span></span>${open}</div>`;
    return;
  }
  head.innerHTML = `<span title="${esc(d.reply.to.addr)}">给 ${esc(mlTo(d.reply))}</span><small>${esc(d.reply.subject)} · 从 ${esc(d.box)} 发</small>`;
  if (st.sent) {
    foot.innerHTML = `<div class="mr-bar"><span class="mr-ok">${MR_CHECK}${esc(mlFull(st.sent.at))} 发出去了，给 ${esc(st.sent.to || d.reply.to.addr)}</span>${open}</div>`;
    return;
  }
  // note 是拼好的 HTML：里面的变量都先转义
  let note = '';
  if (d.sent_at && d.sent_at >= (d.last_in_at || 0)) note = `这个会话 ${esc(mlFull(d.sent_at))} 在这里回过了，客户还没再来信`;
  else if (d.status && d.status !== 'pending') note = `这个会话现在是“${esc(ML_STATUS[d.status] || d.status)}”`;
  let send = '';
  if (a?.zoho && !a.configured) note = '没有 Zoho 的凭证，发不了信';
  else if (a?.zoho && !a.connected) note = esc(a.error || ML_ZOHO_OFF);
  else if (!a?.configured) note = '没有飞书应用的配置，发不了信';
  else if (!a.connected) {
    send = `<button class="btn small primary" data-mr-connect${a.pending ? ' disabled' : ''}>${a.pending ? '等你授权…' : '连接飞书发信'}</button>`;
    note = a.pending ? `在浏览器里打开 <a href="${esc(a.pending.url)}" target="_blank" rel="noopener noreferrer">飞书授权页</a>，点“授权”` : a.error ? esc(a.error) : '发信要先用你的飞书账号授权一次';
  } else {
    send = `<button class="btn small primary" data-mr-send${ui.busy ? ' disabled' : ''} title="先给你看一遍发给谁、正文，点“确认发送”才发（⌘ + 回车）">${ui.busy ? '正在发送…' : '立即发送'}</button>`;
  }
  foot.innerHTML = `<div class="mr-bar"><span class="mr-note">${note}</span>${open}${send}</div>
    ${ui.err ? `<div class="ml-cerr" role="alert">${esc(ui.err)}</div>` : ''}
    ${ui.confirming && a?.connected ? mlConfirmHtml(d, mrText(card).trim(), 'data-mr-go', 'data-mr-cancel') : ''}`;
}

function mrAsk(card) {
  const ui = mrUi(card);
  if (ui.busy || mrState(card).sent || !mlAuthOf(MR.threads[mrKey(card)]?.d, MR.auth)?.connected || !MR.threads[mrKey(card)]?.d?.reply) return;
  if (!mrText(card).trim()) {
    ui.err = '回信是空的';
    return mrPaint(card);
  }
  ui.err = '';
  ui.confirming = true;
  mrPaint(card);
  card.querySelector('[data-mr-go]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function mrSend(card) {
  const id = card.dataset.mr;
  const k = mrKey(card);
  const d = MR.threads[k]?.d;
  const st = mrState(card);
  const ui = mrUi(card);
  const text = mrText(card).trim();
  if (!d?.reply || ui.busy || st.sent || !text) return;
  // 同一份回信用同一个去重键：点两次、网络断了重发都只发一封；改过字就是新的一封
  if (!st.dedupe || st.sending !== text) {
    st.dedupe = mlNewKey();
    st.sending = text;
    mrSave();
  }
  ui.busy = true;
  ui.confirming = false;
  ui.err = '';
  mrEach(id, mrPaint);
  try {
    const r = await api('/api/mail/send', { method: 'POST', body: { box: d.box, thread: d.thread, text, to: d.reply.to.addr, dedupe: st.dedupe, confirm: true } });
    st.sent = { at: Date.now(), to: r.to };
    st.text = text;
    st.at = Date.now();
    mrSave();
    // 客服邮件页里这个会话要是也有一份草稿，发了就不要了
    const dk = `${d.box}|${d.thread}`;
    if (mlDrafts()[dk]) {
      delete mlDrafts()[dk];
      mlSaveDrafts();
    }
    toast(`发出去了：${r.to}`);
  } catch (e) {
    ui.err = e.message;
    if (e.status === 401) await mrAuth(true);
  } finally {
    ui.busy = false;
  }
  await mrThread(k, true);
  mrEach(id, mrPaint);
  mqPaint();
}

// ---------- 回答下面的“要现在回复吗？” ----------
// Agent 列出来的会话（回答里 #/mail/邮箱?t=会话 的链接），还是待回复的，就在最后一次提到它的那条回答下面给一个“回复”按钮。
// 点了直接在这个对话里问 Agent：读这封信、列客户信息、写回信卡片（卡片上点“立即发送”再确认就发出）。
// 已经有回信卡片的、之后点名要回过的、回过了的不再问。发给 Agent 的话里只放邮箱地址和编号，不放客户写的名字、主题（那是外来的字）
const MQ_MAX_THREADS = 15;
const MQ_ICON = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M6.5 4 3 7.5 6.5 11M3.5 7.5H10a3 3 0 0 1 3 3V12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const mqPending = (d) => d?.status === 'pending' && !!d.reply?.to?.addr && !(d.sent_at && d.sent_at >= (d.last_in_at || 0));

/** 回答里指向某个会话的链接 → 去重的 “邮箱|会话”（新的在前，最多 15 个） */
function mqLinks(root) {
  const keys = [];
  const all = [...root.querySelectorAll('.msg.ai .md a[href^="#/mail"]')].reverse();
  for (const a of all) {
    if (a.closest('[data-mr]')) continue;
    const t = mpParse(a.getAttribute('href'));
    const k = t && `${t.box}|${t.thread}`;
    if (k && !keys.includes(k)) keys.push(k);
    if (keys.length >= MQ_MAX_THREADS) break;
  }
  return keys;
}

function mqPaint() {
  const log = $('#chatLog');
  if (!log || state.route?.name !== 'chat') return;
  log.querySelectorAll('[data-mq]').forEach((x) => x.remove());
  const msgs = [...log.querySelectorAll(':scope > .msg')];
  const carded = new Set();
  log.querySelectorAll('[data-mr]').forEach((c) => {
    const d = MR.threads[mrKey(c)]?.d;
    if (d) carded.add(`${d.box}|${d.thread}`);
  });
  const seen = new Set();
  const groups = new Map();
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m.classList.contains('ai')) continue;
    const later = msgs.slice(i + 1).filter((x) => x.classList.contains('me')).map((x) => x.textContent).join('\n');
    for (const a of m.querySelectorAll('.md a[href^="#/mail"]')) {
      if (a.closest('[data-mr]')) continue;
      const t = mpParse(a.getAttribute('href'));
      const d = t && MR.threads[`${t.box}|${t.thread}`]?.d;
      if (!d) continue;
      const k = `${d.box}|${d.thread}`;
      if (seen.has(k)) continue;
      seen.add(k); // 只在最后一次提到它的回答下面问
      if (carded.has(k) || later.includes(d.ref) || later.includes(d.thread) || !mqPending(d)) continue;
      if (!groups.has(m)) groups.set(m, []);
      groups.get(m).push(d);
    }
  }
  for (const [m, list] of groups) {
    const html = mqHtml(list);
    const meta = m.querySelector(':scope > .msg-meta');
    if (meta) meta.insertAdjacentHTML('beforebegin', html);
    else m.insertAdjacentHTML('beforeend', html);
  }
}

function mqHtml(list) {
  const q = list.length === 1 ? '这封还没回，要现在回复吗？' : `这 ${list.length} 封还没回，要现在回复哪封？`;
  const btn = (d) => `<button class="mq-btn" data-mq-reply="${esc(`${d.box}|${d.ref}`)}" title="让 Agent 读这封信，列出客户信息，写好英文回信卡片；卡片上点“立即发送”再确认就发出">${MQ_ICON}<span class="mq-t">回复 <b>${esc(mlWho(d.reply.to))}</b><small>${esc(cutText(d.subject, 60))}</small></span></button>`;
  return `<div class="mq" data-mq><div class="mq-q">${q}</div><div class="mq-btns">${list.map(btn).join('')}</div></div>`;
}

async function mqReply(btn) {
  const id = state.route?.name === 'chat' ? state.route.id : null;
  const [box, ref] = String(btn.dataset.mqReply).split('|');
  const d = Object.values(MR.threads).map((x) => x.d).find((x) => x && x.box === box && x.ref === ref);
  if (!id || !d || btn.disabled) return;
  if (state.chat?.running) return toast('还在回答，等它说完或点停止');
  const addr = MR_BOX.test(d.reply.to.addr) ? d.reply.to.addr : '客户';
  const text = `回复 ${addr} 的客服邮件（box=${d.box} thread=${d.ref}）：先列出这个客户的信息，再写英文回信。`;
  const all = btn.closest('[data-mq]')?.querySelectorAll('button') || [];
  all.forEach((b) => (b.disabled = true));
  try {
    await api('/api/chat', { method: 'POST', body: { id, text } });
    await paintChat({ scroll: true });
  } catch (e) {
    all.forEach((b) => (b.disabled = false));
    toast(`没发出去：${e.message}`);
  }
}

/** 卡片里的回信带到读信区的回信框（那个会话原来写了别的，提示里能撤销） */
function mlPutDraft(box, thread, text) {
  const k = `${box}|${thread}`;
  const all = mlDrafts();
  const before = all[k]?.text || '';
  if (before.trim() === text.trim()) return;
  all[k] = { hint: '', ...all[k], text };
  mlSaveDrafts();
  if (before.trim()) toast('那个会话原来写的回信换成了卡片里的', { label: '撤销', fn: () => { all[k].text = before; mlSaveDrafts(); mlRepaint(); } });
}

document.addEventListener('click', async (ev) => {
  const mq = ev.target.closest?.('[data-mq-reply]');
  if (mq) return mqReply(mq);
  const el = ev.target.closest?.('[data-mr-send], [data-mr-go], [data-mr-cancel], [data-mr-connect], [data-mr-open]');
  const card = el?.closest('[data-mr]');
  if (!card) return;
  const ui = mrUi(card);
  if (el.matches('[data-mr-send]')) return mrAsk(card);
  if (el.matches('[data-mr-go]')) return mrSend(card);
  if (el.matches('[data-mr-cancel]')) {
    ui.confirming = false;
    mrPaint(card);
    return card.querySelector('[data-mr-text]')?.focus();
  }
  if (el.matches('[data-mr-open]')) {
    const d = MR.threads[mrKey(card)]?.d;
    if (!d || mpModified(ev)) return; // ⌘ 点：照常在新标签页打开客服邮件页
    if (!mrState(card).sent) mlPutDraft(d.box, d.thread, mrText(card).trim());
    ev.preventDefault();
    return mpOpen(d.box, d.thread);
  }
  if (el.matches('[data-mr-connect]')) {
    try {
      const p = await api('/api/mail/auth/start', { method: 'POST' });
      MR.auth = { ...MR.auth, pending: p, error: null };
      MR.authAt = Date.now();
      document.querySelectorAll('[data-mr]').forEach(mrPaint);
      window.open(p.url, '_blank', 'noopener');
    } catch (e) {
      toast(e.message);
    }
  }
});

// ---------- 对话页右边的读信栏 ----------
// 对话里点某封客服邮件的链接（#/mail/邮箱?t=会话）不跳走，在右边打开这个会话：客户的来信、回信框（自己写、让 Agent 起草、发送前确认），
// 和客服邮件页右边那栏是同一套（mlReader、mlBindReader），写了一半的回信也是同一份。只给会话链接用，只到邮箱的链接照常跳过去。
// 宽屏和对话并排，窄了盖在对话上面。换页、换对话就关掉；⌘ 点照常在新标签页打开
const MP = { box: '', ids: new Set(), seq: 0 };
const MP_CLOSE = '<button class="icon-btn mp-close" data-mp-close title="关掉（Esc）" aria-label="关掉"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" stroke-linecap="round"/></svg></button>';
const mpModified = (ev) => ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey;
const mpIsOpen = () => !!$('#mailPane.on');

/** 链接 → 邮箱和会话（会话可以是短编号）；不是某个会话的链接给 null */
function mpParse(href) {
  const m = String(href || '').match(/^#\/mail(?:\/([^?#]*))?\?([^#]*)$/);
  if (!m) return null;
  const q = new URLSearchParams(m[2]);
  let box = q.get('b') || '';
  try {
    if (m[1]) box = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  box = box.toLowerCase();
  const thread = q.get('t') || '';
  return MR_BOX.test(box) && MR_THREAD.test(thread) ? { box, thread } : null;
}

function mpOpen(box, thread) {
  const el = $('#mailPane');
  if (!el) return;
  if (mpIsOpen() && MP.box === box && MP.ids.has(thread)) return void mlRepaint(); // 已经开着：回信框换成刚带过来的字
  MP.box = box;
  MP.ids = new Set([thread]);
  ML.read = null; // 上一封还在起草的话，起草完别画回来
  ML.confirming = '';
  el.classList.add('on');
  el.setAttribute('aria-hidden', 'false');
  document.documentElement.dataset.mp = 'on';
  mpMark();
  return mpLoad();
}

function mpClose() {
  const el = $('#mailPane');
  if (!el?.classList.contains('on')) return;
  el.classList.remove('on');
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = '';
  delete document.documentElement.dataset.mp;
  MP.box = '';
  MP.ids = new Set();
  MP.seq++;
  ML.read = null;
  ML.confirming = '';
  mpMark();
}

/** 对话里指向开着的这个会话的链接标一下 */
function mpMark() {
  document.querySelectorAll('#chatLog a[href^="#/mail"]').forEach((a) => {
    const t = mpParse(a.getAttribute('href'));
    if (!t) return;
    a.title = '在右边打开这封信（⌘ 点在新标签页打开客服邮件页）';
    a.classList.toggle('mp-on', t.box === MP.box && MP.ids.has(t.thread));
  });
}

const mpBlank = (title, small = '') => `<header class="ml-rh"><div class="mp-tools">${MP_CLOSE}</div></header><div class="ml-blank"><span>${title}</span>${small ? `<small>${small}</small>` : ''}</div>`;

async function mpLoad({ quiet = false } = {}) {
  const el = $('#mailPane');
  if (!el?.classList.contains('on') || !MP.box) return;
  const seq = ++MP.seq;
  const box = MP.box;
  const thread = [...MP.ids].at(-1);
  if (!quiet) el.innerHTML = mpBlank('正在打开…');
  let d;
  try {
    [d, ML.auth] = await Promise.all([api(`/api/mail/thread?${new URLSearchParams({ box, thread })}`), api('/api/mail/auth').catch(() => ML.auth)]);
  } catch (e) {
    const why = e.status === 404 ? '找不到这个会话：链接里的邮箱或会话编号不对' : e.message;
    if (seq === MP.seq && !quiet) el.innerHTML = mpBlank('打不开这封信', esc(why));
    return;
  }
  if (seq !== MP.seq || !el.classList.contains('on')) return;
  if (!d.available) return void (el.innerHTML = mpBlank('读不到客服邮件', esc(d.reason || '')));
  MP.ids.add(d.thread).add(d.ref); // 链接里是短编号，卡片里是长的，两种都认
  const same = ML.read && mlKey(ML.read) === mlKey(d);
  const sig = JSON.stringify([d, ML.auth?.connected, ML.auth?.pending?.url, ML.auth?.error, ML.auth?.user, ML.auth?.zoho]);
  if (quiet && same && sig === ML.sig && $('#mailPane [data-ml-compose], #mailPane .ml-rh h2')) return void (ML.read = d);
  ML.sig = sig;
  const keep = mlKeepUi();
  ML.read = d;
  el.innerHTML = mlReader(d, true);
  mlBindReader(d);
  mpMark();
  if (quiet && same) mlRestoreUi(keep);
  else el.scrollTop = 0;
}

document.addEventListener('click', (ev) => {
  if (ev.target.closest?.('[data-mp-close]')) return mpClose();
  if (ev.defaultPrevented || mpModified(ev) || state.route?.name !== 'chat') return;
  const a = ev.target.closest?.('a[href^="#/mail"]');
  if (!a || a.closest('#mailPane')) return;
  const t = mpParse(a.getAttribute('href'));
  if (!t) return;
  ev.preventDefault();
  mpOpen(t.box, t.thread);
});
