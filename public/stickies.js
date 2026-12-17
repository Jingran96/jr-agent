/* 首页便利贴：像贴在显示器边上的几张小纸条。宽屏时贴在“最近的记录”右边的空白里，窄了排到它下面。
   两种：自己写一句（点字就能改），或者从待办里挑几件贴上来（勾掉划线，第二天自动撕掉）。
   拖动换位置，右上角换颜色、撕掉（能撤销）。最多 8 张。
   数据在 /api/stickies（src/stickies.mjs）。和 app.js 共用全局的 $、esc、api、toast、state、dueLabel。 */
'use strict';

const STK_COLORS = ['y', 'p', 'b', 'g'];
const STK_COLOR_CN = { y: '黄', p: '粉', b: '蓝', g: '绿' };
const STK_X = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7"/></svg>';
const stk = { notes: [], max: 8, html: '', editing: null, dragId: null, dragOrder: [], pickOpen: false, q: '' };

// 服务没重启、还是没有便利贴接口的旧版本时，路由对不上只回一句 not found，换成能看懂的话
const STK_OLD = 'jr-agent 的后台服务还是更新前启动的那个，服务重启后就能用便利贴';
async function stkApi(url, opts) {
  try {
    return await api(url, opts);
  } catch (e) {
    throw e.message === 'not found' ? new Error(STK_OLD) : e;
  }
}

const stkNextColor = (c) => STK_COLORS[(STK_COLORS.indexOf(c) + 1) % STK_COLORS.length];
// 每张歪一点点，按编号算，刷新也不会乱跳
const stkTilt = (id) => {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return ((Math.abs(h) % 9) - 4) * 0.5;
};

function stkMeta(n) {
  if (n.gone) return '<span>这件待办没了，可以撕掉</span>';
  if (n.done) return '<span>做完了 · 明天自动撕掉</span>';
  const bits = [];
  if (n.due) bits.push(dueLabel(n.due));
  if (n.project) bits.push(`<span>${esc(n.project)}</span>`);
  return bits.join('');
}

function stkNote(n) {
  const next = stkNextColor(n.color);
  const tools = `<div class="stk-tools">
      <button class="stk-tb" data-stk-color title="换成${STK_COLOR_CN[next]}色" aria-label="换颜色"><i class="c-${next}"></i></button>
      <button class="stk-tb" data-stk-del title="撕掉" aria-label="撕掉">${STK_X}</button>
    </div>`;
  const body = n.task
    ? `<div class="stk-row">
        <input class="check" type="checkbox" data-stk-done="${esc(n.task)}"${n.done ? ' checked' : ''}${n.gone ? ' disabled' : ''} aria-label="做完了">
        <a class="stk-t" href="${n.entry_id ? `#/entry/${esc(n.entry_id)}` : '#/todos'}" draggable="false" title="${esc(n.text)}">${esc(n.text)}</a>
      </div>
      <div class="stk-m">${stkMeta(n)}</div>`
    : `<div class="stk-t" data-stk-edit tabindex="0" role="button" aria-label="改这张：${esc(n.text)}">${esc(n.text)}</div>`;
  const cls = ['stk-n', `c-${n.color}`, n.task && 'is-task', n.done && 'done', n.gone && 'gone'].filter(Boolean).join(' ');
  return `<article class="${cls}" data-stk-id="${esc(n.id)}" draggable="true" style="--r:${stkTilt(n.id)}deg">${body}${tools}</article>`;
}

function stkBoardHtml() {
  if (!stk.notes.length) {
    return `<button class="stk-empty" data-stk-new>
      <b>还没贴东西</b>
      <span>写一句提醒，或者把这几天要盯着的待办贴上来</span>
    </button>`;
  }
  return stk.notes.map(stkNote).join('');
}

function stkPaintBoard() {
  const board = $('#stkBoard');
  if (!board || stk.editing || stk.dragId) return; // 正在写、正在拖，先不动
  const html = stkBoardHtml();
  if (html !== stk.html) {
    stk.html = html;
    board.innerHTML = html;
  }
  const full = stk.notes.length >= stk.max;
  const add = $('#stickies [data-stk-new]');
  if (add) {
    add.disabled = full;
    add.title = full ? `贴满 ${stk.max} 张了，先撕掉一张` : '写一张便利贴';
  }
  const pick = $('#stickies [data-stk-pick]');
  if (pick) pick.disabled = false;
}

function stkFrame(el) {
  el.dataset.ready = '1';
  stk.html = '';
  stk.editing = null;
  stk.dragId = null;
  stk.pickOpen = false;
  el.innerHTML = `<div class="home-h stk-h">
      <span>便利贴</span>
      <span class="stk-acts">
        <button data-stk-new>写一张</button>
        <button data-stk-pick aria-haspopup="dialog" aria-expanded="false" title="从没做完的待办里挑几件贴上来">贴待办</button>
      </span>
    </div>
    <div class="stk-board" id="stkBoard"></div>
    <div class="stk-pop" id="stkPop" role="dialog" aria-label="挑待办贴上来" hidden></div>`;
  el.addEventListener('click', stkClick);
  el.addEventListener('change', stkChange);
  el.addEventListener('keydown', stkKey);
  el.addEventListener('dragstart', stkDragStart);
  el.addEventListener('dragover', stkDragOver);
  el.addEventListener('drop', (ev) => stk.dragId && ev.preventDefault());
  el.addEventListener('dragend', stkDragEnd);
}

async function paintStickies() {
  const el = document.getElementById('stickies');
  if (!el) return;
  if (!el.dataset.ready) stkFrame(el);
  let d;
  try {
    d = await stkApi('/api/stickies');
  } catch (e) {
    // 读到过就先留着上一次的样子；一次都没读到（多半是服务没重启），直接说清楚，也别让人白写
    if (!stk.notes.length && !stk.editing) stkDown(e.message);
    return;
  }
  stk.down = false;
  stk.notes = d.notes;
  stk.max = d.max;
  stkPaintBoard();
  if (stk.pickOpen) stkPaintPick();
}

function stkDown(msg) {
  const board = $('#stkBoard');
  if (!board) return;
  stk.down = true;
  stk.html = '';
  board.innerHTML = `<div class="stk-empty stk-down" role="status"><b>便利贴暂时用不了</b><span>${esc(msg)}</span></div>`;
  for (const b of document.querySelectorAll('#stickies .stk-acts button')) b.disabled = true;
}

// ---------- 写和改 ----------
async function stkNew() {
  // 点“写一张”时上一张还开着：失焦已经在存了，等存完再开新的
  if (stk.editing?.saving) await stk.editing.pending;
  if (stk.editing) return $('.stk-ed', stk.editing.art)?.focus();
  if (stk.notes.length >= stk.max) return toast(`最多贴 ${stk.max} 张，先撕掉一张`);
  stkClosePick();
  const board = $('#stkBoard');
  if (!stk.notes.length) board.innerHTML = '';
  stk.html = '';
  const color = STK_COLORS[stk.notes.length % STK_COLORS.length];
  const art = document.createElement('article');
  art.className = `stk-n c-${color} fresh`;
  art.style.setProperty('--r', '0deg');
  board.append(art);
  stkEditor(art, { id: null, text: '', color });
}

function stkEditor(art, { id, text, color }) {
  stk.editing = { id, text, color, art, saving: false };
  art.draggable = false;
  art.classList.add('editing');
  art.innerHTML = `<textarea class="stk-ed" maxlength="200" placeholder="写一句提醒" aria-label="便利贴上写什么">${esc(text)}</textarea>
    <div class="stk-m stk-hint">Enter 贴上 · Esc 取消</div>`;
  const ta = $('.stk-ed', art);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return;
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      stkCommit();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      stkCancel();
    }
  });
  ta.addEventListener('blur', () => stkCommit());
}

function stkCancel() {
  stk.editing = null;
  stk.html = '';
  stkPaintBoard();
}

function stkCommit() {
  const ed = stk.editing;
  if (!ed) return Promise.resolve();
  if (ed.saving) return ed.pending;
  ed.saving = true;
  const text = ($('.stk-ed', ed.art)?.value || '').trim();
  ed.pending = (async () => {
    try {
      if (text && !ed.id) await stkApi('/api/stickies', { method: 'POST', body: { text, color: ed.color } });
      else if (text && text !== ed.text) await stkApi(`/api/stickies/${ed.id}`, { method: 'PATCH', body: { text } });
    } catch (e) {
      // 没存上：纸和字都留着，再按 Enter 重试，Esc 放弃
      toast(e.message);
      ed.saving = false;
      return;
    }
    if (stk.editing === ed) stk.editing = null;
    stk.html = '';
    await paintStickies();
  })();
  return ed.pending;
}

// ---------- 点、勾、键盘 ----------
function stkClick(ev) {
  const t = ev.target;
  const art = t.closest('.stk-n');
  if (t.closest('[data-stk-new]')) return stkNew();
  if (t.closest('[data-stk-pick]')) return stk.pickOpen ? stkClosePick() : stkOpenPick();
  const pin = t.closest('[data-stk-pin]');
  if (pin) return stkPin(pin);
  if (t.closest('[data-stk-pick-done]')) return stkClosePick();
  if (!art || art.classList.contains('editing')) return;
  if (t.closest('[data-stk-del]')) return stkTear(art);
  if (t.closest('[data-stk-color]')) return stkColor(art);
  if (t.closest('[data-stk-edit]')) return stkEditExisting(art);
}

function stkKey(ev) {
  if (ev.isComposing) return;
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches('[data-stk-edit]')) {
    ev.preventDefault();
    stkEditExisting(ev.target.closest('.stk-n'));
  }
}

function stkEditExisting(art) {
  if (stk.editing) return;
  const n = stk.notes.find((x) => x.id === art.dataset.stkId);
  if (!n || n.task) return;
  art.style.setProperty('--r', '0deg');
  stkEditor(art, { id: n.id, text: n.text, color: n.color });
}

async function stkChange(ev) {
  const t = ev.target;
  if (!t.matches('input[data-stk-done]')) return;
  const art = t.closest('.stk-n');
  art.classList.toggle('done', t.checked);
  try {
    await stkApi(`/api/task/${t.dataset.stkDone}`, { method: 'PATCH', body: { done: t.checked } });
    if (t.checked) toast('做完了，这张明天自动撕掉');
  } catch (e) {
    t.checked = !t.checked;
    art.classList.toggle('done', t.checked);
    toast(e.message);
  }
}

async function stkColor(art) {
  const n = stk.notes.find((x) => x.id === art.dataset.stkId);
  if (!n) return;
  const prev = n.color;
  n.color = stkNextColor(prev);
  // 原地换，不重画，鼠标和焦点都还在这张上
  art.classList.replace(`c-${prev}`, `c-${n.color}`);
  const btn = $('[data-stk-color]', art);
  const after = stkNextColor(n.color);
  btn.title = `换成${STK_COLOR_CN[after]}色`;
  $('i', btn).className = `c-${after}`;
  stk.html = stkBoardHtml();
  try {
    await stkApi(`/api/stickies/${n.id}`, { method: 'PATCH', body: { color: n.color } });
  } catch (e) {
    toast(e.message);
    stk.html = '';
    paintStickies();
  }
}

async function stkTear(art) {
  const id = art.dataset.stkId;
  art.classList.add('tearing');
  try {
    const out = await stkApi(`/api/stickies/${id}`, { method: 'DELETE' });
    stk.notes = stk.notes.filter((n) => n.id !== id);
    setTimeout(stkPaintBoard, 180);
    toast('撕掉了一张', {
      label: '撤销',
      fn: () => stkApi('/api/stickies', { method: 'POST', body: { restore: out } }).then(paintStickies).catch((e) => toast(e.message)),
    });
  } catch (e) {
    art.classList.remove('tearing');
    toast(e.message);
  }
}

// ---------- 拖动换位置 ----------
function stkDragStart(ev) {
  const art = ev.target.closest?.('.stk-n[data-stk-id]');
  if (!art || stk.editing) return;
  stk.dragId = art.dataset.stkId;
  stk.dragOrder = stk.notes.map((n) => n.id);
  ev.dataTransfer.effectAllowed = 'move';
  ev.dataTransfer.setData('application/x-jot-sticky', stk.dragId);
  requestAnimationFrame(() => art.classList.add('dragging'));
}

function stkDragOver(ev) {
  if (!stk.dragId) return; // 拖进来的是文件，交给 app.js 存成一条记录
  ev.preventDefault();
  ev.dataTransfer.dropEffect = 'move';
  const over = ev.target.closest?.('.stk-n[data-stk-id]');
  if (!over || over.dataset.stkId === stk.dragId) return;
  const board = $('#stkBoard');
  const drag = board.querySelector('.stk-n.dragging');
  if (!drag) return;
  const items = [...board.children];
  if (items.indexOf(drag) < items.indexOf(over)) over.after(drag);
  else over.before(drag);
}

async function stkDragEnd() {
  if (!stk.dragId) return;
  const board = $('#stkBoard');
  board.querySelector('.dragging')?.classList.remove('dragging');
  stk.dragId = null;
  const ids = [...board.querySelectorAll('.stk-n[data-stk-id]')].map((a) => a.dataset.stkId);
  if (ids.join() === stk.dragOrder.join()) return;
  stk.notes.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  stk.html = stkBoardHtml();
  try {
    await stkApi('/api/stickies/order', { method: 'POST', body: { ids } });
  } catch (e) {
    toast(e.message);
    stk.html = '';
    paintStickies();
  }
}

// ---------- 从待办里挑 ----------
function stkOpenPick() {
  if (stk.editing) stkCommit();
  const pop = $('#stkPop');
  stk.pickOpen = true;
  stk.q = '';
  pop.innerHTML = `<input class="stk-q" type="search" placeholder="筛一下：字或项目名" aria-label="筛待办" autocomplete="off">
    <div class="stk-list" id="stkList"></div>
    <div class="stk-pf"><span id="stkCount"></span><button class="btn small" data-stk-pick-done>好了</button></div>`;
  pop.hidden = false;
  $('#stickies [data-stk-pick]').setAttribute('aria-expanded', 'true');
  const q = $('.stk-q', pop);
  q.addEventListener('input', () => {
    stk.q = q.value;
    stkPaintPick();
  });
  stkPaintPick();
  q.focus();
  document.addEventListener('pointerdown', stkOutside, true);
  document.addEventListener('keydown', stkEsc, true);
}

function stkClosePick() {
  stk.pickOpen = false;
  document.removeEventListener('pointerdown', stkOutside, true);
  document.removeEventListener('keydown', stkEsc, true);
  const pop = $('#stkPop');
  if (!pop) return;
  pop.hidden = true;
  pop.innerHTML = '';
  $('#stickies [data-stk-pick]')?.setAttribute('aria-expanded', 'false');
}

function stkOutside(ev) {
  if (!ev.target.closest?.('#stkPop, [data-stk-pick]')) stkClosePick();
}

function stkEsc(ev) {
  if (ev.key !== 'Escape' || ev.isComposing) return;
  ev.preventDefault();
  ev.stopPropagation();
  const btn = $('#stickies [data-stk-pick]');
  stkClosePick();
  btn?.focus();
}

function stkPaintPick() {
  const list = $('#stkList');
  if (!list) return;
  const t = state.overview?.todos;
  const groups = t ? [['过期', t.overdue], ['今天', t.today], ['接下来', t.upcoming], ['没定日期', t.undated]] : [];
  const pinned = new Set(stk.notes.filter((n) => n.task).map((n) => n.task));
  const full = stk.notes.length >= stk.max;
  const q = stk.q.trim().toLowerCase();
  const html = groups.map(([label, rows]) => {
    const hits = rows.filter((x) => x.id && (!q || `${x.text} ${x.project || ''} ${x.entry_title || ''}`.toLowerCase().includes(q)));
    if (!hits.length) return '';
    return `<div class="stk-g">${label}<span>${hits.length}</span></div>${hits.map((x) => {
      const on = pinned.has(x.id);
      const off = !on && full;
      return `<button class="stk-o${on ? ' on' : ''}" data-stk-pin="${esc(x.id)}" aria-pressed="${on}"${off ? ` disabled title="贴满 ${stk.max} 张了，先撕掉一张"` : ''}>
        <span class="stk-ot"><span>${esc(x.text)}</span>${x.due || x.project ? `<span class="stk-om">${x.due ? dueLabel(x.due) : ''}${x.project ? `<span>${esc(x.project)}</span>` : ''}</span>` : ''}</span>
        <span class="stk-ob">${on ? '已贴' : '贴上'}</span>
      </button>`;
    }).join('')}`;
  }).join('');
  const top = list.scrollTop;
  list.innerHTML = html || `<div class="none">${q ? '没有对得上的待办' : '没有没做完的待办'}</div>`;
  list.scrollTop = top;
  $('#stkCount').textContent = `已贴 ${stk.notes.length} / ${stk.max} 张`;
}

async function stkPin(btn) {
  const task = btn.dataset.stkPin;
  const n = stk.notes.find((x) => x.task === task);
  btn.disabled = true;
  try {
    if (n) await stkApi(`/api/stickies/${n.id}`, { method: 'DELETE' });
    else await stkApi('/api/stickies', { method: 'POST', body: { task } });
    await paintStickies();
  } catch (e) {
    toast(e.message);
    btn.disabled = false;
  }
}

window.addEventListener('hashchange', () => stk.pickOpen && stkClosePick());

// app.js 先跑完的话，首页已经画好了，这里补画一次
if (document.getElementById('stickies')) paintStickies();
