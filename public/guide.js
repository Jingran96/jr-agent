/* 示例引导：只在示例里有（JOT_DEMO=1，src/demo.mjs 开的那份）。
   第一次打开示例自动开始，一步一步说每一页是干什么的：先去那一页，把侧栏里那一项圈出来，旁边一张小卡片说两三句。
   看完、跳过都记在浏览器里（示例开在自己的端口，和你自己的分开记）；侧栏“示例”那块的“看引导”能再看一遍。
   入口：app.js 开页面时调 guideAuto()；侧栏里的 [data-guide-start]。样式在 guide.css。 */
'use strict';

const GD_KEY = 'jot-guide-v1';
// 对话那一步直接打开示例里做好的那段问答，没有就去对话页
const gdChatHash = () => (state.chats?.[0]?.id ? `#/chat/${encodeURIComponent(state.chats[0].id)}` : '#/chat');

// go：先去哪一页；at：圈侧栏里的哪几项（几项就圈成一整块）。第一项在侧栏里藏起来了就跳过这一步，最后一步总在
const GD_STEPS = [
  {
    go: '#/day', at: ['[data-tab="day"]'], title: '先看今天',
    text: '这是一份编好的示例：五个假的网站（三个在卖货），两周的记录。“今天”这页把你记的事、代码提交、agent 做完的活按时间排好，旁边是今天要做的。',
  },
  {
    go: '#/overview', at: ['[data-tab="overview"]'], title: '总览：所有站一张表',
    text: '每个站一行：注册、订单、访客、搜索点击、外链、待办，都和前 7 天比。点一个站，看它自己的总表。',
  },
  {
    go: '#/traffic', at: ['[data-tab="traffic"]', '[data-sub="traffic"]', '[data-tab="data"]', '[data-tab="users"]', '[data-tab="orders"]'], title: '每个站的数',
    text: '流量：每天多少人来、从哪来，在 Google、Bing 上被搜到几次、点了几次。数据、用户、订单：多少人注册、付了钱，谁买了什么。',
  },
  {
    go: '#/todos', at: ['[data-tab="todos"]'], title: '待办：交给 agent 去做',
    text: '记录里要做的事会整理成一张张卡。写清在哪做、怎么算做完，Codex、Claude Code 就能自己领走，做完带着证据交回来。',
  },
  {
    go: gdChatHash, at: ['[data-tab="chat"]'], title: '对话：直接问',
    text: '像问人一样问：“修图站这周推进到哪了？”AI 会翻你的记录、提交和网站数据再回答。示例里没接 AI，这是一段做好的问答。',
  },
  {
    go: '#/', at: ['[data-tab="home"]'], title: '新建：随手记一句',
    text: '做了什么、想到什么，记一句就行，截图也可以。AI 会帮你归到项目、拆出下一步；agent 干完活也会自己写一条进来。',
  },
  {
    go: '#/lessons', at: ['[data-tab="lessons"]'], title: '经验：踩过的坑不再踩',
    text: 'agent 干活时顺手留下的经验，比如“接支付回调，要先把地址填成线上域名”。下次别的 agent 在同类站干活，会先看到这些。',
  },
  {
    go: '#/connect', at: ['[data-tab="settings"]'], title: '换成你自己的网站', last: true,
    text: '这里的站和数都是编的。用自己的网站：回到我的 → 设置 → 接数据，照着步骤填几个密钥，每一步都能当场试一下。',
  },
];

const GD = { on: false, auto: false, i: 0, steps: [], card: null, ring: null, raf: 0, timers: [], placed: '' };

const gdShown = (el) => Boolean(el && !el.closest('[hidden]') && el.getClientRects().length);
const gdEls = (s) => (s?.at || []).map((sel) => document.querySelector(`#sideNav ${sel}`)).filter(gdShown);
const gdDemo = () => !EMBED && Boolean(state.overview?.setup?.demo);

/** 示例里第一次打开：自动开始。app.js 读完侧栏后调一次；本文件比它晚读到时，在下面自己补一次 */
function guideAuto() {
  if (GD.auto || !gdDemo()) return;
  GD.auto = true;
  if (pref.get(GD_KEY)) return;
  setTimeout(() => {
    if (!GD.on) gdStart();
  }, 450);
}

function gdStart() {
  if (!gdDemo()) return;
  gdEnd({ remember: false });
  GD.steps = GD_STEPS.filter((s) => s.last || gdShown(document.querySelector(`#sideNav ${s.at[0]}`)));
  GD.ring = document.createElement('div');
  GD.ring.className = 'gd-ring';
  GD.ring.setAttribute('aria-hidden', 'true');
  GD.card = document.createElement('div');
  GD.card.className = 'gd-card';
  GD.card.tabIndex = -1;
  GD.card.setAttribute('role', 'dialog');
  GD.card.setAttribute('aria-labelledby', 'gdTitle');
  document.body.append(GD.ring, GD.card);
  GD.on = true;
  GD.placed = '';
  document.addEventListener('keydown', gdKey, true);
  gdShow(0);
  GD.raf = requestAnimationFrame(gdTick);
}

/** 关掉。看完、跳过都记下来，下次不再自动开始 */
function gdEnd({ remember = true } = {}) {
  if (!GD.on) return;
  GD.on = false;
  if (remember) pref.set(GD_KEY, 'done');
  cancelAnimationFrame(GD.raf);
  GD.timers.forEach(clearTimeout);
  document.removeEventListener('keydown', gdKey, true);
  const { card, ring } = GD;
  card.classList.remove('on');
  ring.classList.remove('on');
  setTimeout(() => {
    card.remove();
    ring.remove();
  }, 200);
}

function gdShow(i) {
  GD.i = Math.max(0, Math.min(i, GD.steps.length - 1));
  const s = GD.steps[GD.i];
  const to = typeof s.go === 'function' ? s.go() : s.go;
  if (to && (location.hash || '#/') !== to) location.hash = to;
  const n = GD.steps.length;
  const first = GD.i === 0;
  const act = s.last
    ? `${first ? '' : '<button type="button" class="text-btn" data-gd="prev">上一步</button>'}<span class="grow"></span>
       <span class="gd-pair"><button type="button" class="btn small" data-gd="stay">我自己随便看看</button><button type="button" class="btn small primary" data-gd="home">回到我的去接数据</button></span>`
    : `<button type="button" class="text-btn" data-gd="skip">跳过</button><span class="grow"></span>
       ${first ? '' : '<button type="button" class="btn small" data-gd="prev">上一步</button>'}
       <button type="button" class="btn small primary" data-gd="next">下一步</button>`;
  GD.card.innerHTML = `<i class="gd-arrow" aria-hidden="true"></i>
    <div class="gd-n">第 ${GD.i + 1} / ${n} 步</div>
    <h3 class="gd-t" id="gdTitle">${esc(s.title)}</h3>
    <p class="gd-p">${esc(s.text)}</p>
    <div class="gd-act">${act}</div>`;
  GD.card.focus({ preventScroll: true });
  // 侧栏放不下时把要圈的几项滚出来；换页后侧栏会把当前页那一项滚出来，等它滚完再对一次
  GD.timers.forEach(clearTimeout);
  GD.timers = [0, 350, 900].map((ms) => setTimeout(gdScroll, ms));
}

function gdScroll() {
  if (!GD.on) return;
  // 首页画好会把光标放进输入框，左右键、Esc 就归它了；还没打字就把焦点拿回卡片
  const f = document.activeElement;
  if (f?.matches?.('#view input, #view textarea') && !f.value) GD.card.focus({ preventScroll: true });
  const els = gdEls(GD.steps[GD.i]);
  if (!els.length) return;
  els.at(-1).scrollIntoView({ block: 'nearest' });
  els[0].scrollIntoView({ block: 'nearest' });
}

// 每一帧对一下位置：换页、侧栏滚动、窗口变窄（侧栏收成图标）、主题切换都跟得上；没变就不动
function gdTick() {
  if (!GD.on) return;
  gdPlace();
  GD.raf = requestAnimationFrame(gdTick);
}

const gdClamp = (v, lo, hi) => Math.max(lo, Math.min(v, Math.max(lo, hi)));

function gdPlace() {
  const { card, ring } = GD;
  const els = gdEls(GD.steps[GD.i]);
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const cw = card.offsetWidth;
  const ch = card.offsetHeight;
  const side = $('#sideNav').getBoundingClientRect();
  let box = null;
  let at = 'none';
  let x;
  let y;
  let a = 0;
  if (els.length) {
    const rs = els.map((e) => e.getBoundingClientRect());
    box = {
      l: Math.min(...rs.map((r) => r.left)) - 3,
      t: Math.min(...rs.map((r) => r.top)) - 3,
      r: Math.max(...rs.map((r) => r.right)) + 3,
      b: Math.max(...rs.map((r) => r.bottom)) + 3,
    };
    const cy = (box.t + box.b) / 2;
    const cx = (box.l + box.r) / 2;
    if (box.r <= side.right + 4) {
      // 圈的是侧栏里的：卡片放在侧栏右边，小三角对着那一项
      at = 'left';
      x = side.right + 14;
      y = gdClamp(cy - 42, 12, vh - ch - 12);
      a = gdClamp(cy - y, 20, ch - 20);
    } else if (vh - box.b >= ch + 28) {
      at = 'top';
      y = box.b + 14;
      x = gdClamp(cx - cw / 2, 12, vw - cw - 12);
      a = gdClamp(cx - x, 20, cw - 20);
    } else {
      at = 'bottom';
      y = Math.max(12, box.t - ch - 14);
      x = gdClamp(cx - cw / 2, 12, vw - cw - 12);
      a = gdClamp(cx - x, 20, cw - 20);
    }
  } else {
    // 要圈的不在（被藏起来了）：卡片放在页面中间
    x = gdClamp(side.right + (vw - side.right - cw) / 2, 12, vw - cw - 12);
    y = gdClamp((vh - ch) / 2, 12, vh - ch - 12);
  }
  const key = [x, y, a, at, box && [box.l, box.t, box.r, box.b]].join();
  if (key === GD.placed) return;
  const first = !GD.placed;
  GD.placed = key;
  card.style.left = `${Math.round(x)}px`;
  card.style.top = `${Math.round(y)}px`;
  card.style.setProperty('--gd-a', `${Math.round(a)}px`);
  card.dataset.at = at;
  if (box) {
    ring.style.left = `${Math.round(box.l)}px`;
    ring.style.top = `${Math.round(box.t)}px`;
    ring.style.width = `${Math.round(box.r - box.l)}px`;
    ring.style.height = `${Math.round(box.b - box.t)}px`;
  }
  ring.classList.toggle('on', Boolean(box));
  if (first) {
    // 第一次摆好再淡入，之后换步才滑过去
    requestAnimationFrame(() => {
      card.classList.add('on', 'ready');
      ring.classList.add('ready');
    });
  }
}

function gdGo(d) {
  const i = GD.i + d;
  if (i < 0 || i >= GD.steps.length) return;
  gdShow(i);
}

function gdKey(ev) {
  if (!GD.on || ev.isComposing) return;
  if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopImmediatePropagation();
    gdEnd();
    return;
  }
  if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.target.matches?.('input, textarea, select, [contenteditable]')) return;
  const d = ev.key === 'ArrowRight' || (ev.key === 'Enter' && ev.target === GD.card) ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
  if (!d) return;
  // 今天页的左右键是翻日期，引导开着时归引导
  ev.preventDefault();
  ev.stopImmediatePropagation();
  gdGo(d);
}

document.addEventListener('click', (ev) => {
  if (ev.target.closest?.('[data-guide-start]')) {
    gdStart();
    return;
  }
  const b = ev.target.closest?.('[data-gd]');
  if (!b || !GD.on || !GD.card.contains(b)) return;
  const what = b.dataset.gd;
  if (what === 'next') gdGo(1);
  else if (what === 'prev') gdGo(-1);
  else if (what === 'skip' || what === 'stay') gdEnd();
  else if (what === 'home') {
    gdEnd();
    location.href = `${demoUrl(state.overview.setup.demo.main)}#/connect`;
  }
});

if (state.overview) guideAuto();
