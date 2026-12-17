// 展示模式：给朋友看 jr-agent 时打开。自己的站名、域名、站点图标、金额换成星号，别的数（访客、点击、注册、单数）照常显示。
// 开关是侧栏底部的眼睛，记在本机浏览器里（localStorage 的 jot.privacy），下次打开还是开着；总表里嵌的几块、别的窗口跟着一起变。
//
// 做法：页面照常画，画出来的字再换掉，所以各页不用改。MutationObserver 盯着整页，新出来的、改过的字，
// 和几个看得见的属性（悬停提示 title、data-tip，输入框的占位字）一出来就换，那时浏览器还没画到屏幕上。
// 换之前的原文记在 WeakMap 里，关掉时原样换回去。输入框、文本框里的字不碰（那是自己在打的，存回去也不能是星号）。
// 要换的站名从 /api/privacy 来（站点档案，见 src/privacy.mjs），在本机存一份，下次打开不用等；第一次没存过就先把页面藏着，拿到再显示。
// 金额认带币种的（$12.34、¥238、HK$5、12K USD、30 元），数字换成 ***、币种留着；邮箱整个换成 ***@***（客户的邮箱也不给看）。
// 站点图标靠 CSS（style.css 里 html.pv-on 那几行）：图片不显示，首字母换成 *。只管自己站的图标（带 pv-ic 的），外链发布站的不管。

const PV_KEY = 'jot.privacy';
const PV_TERMS_KEY = 'jot.privacyTerms';
const PV_ATTRS = ['title', 'placeholder', 'data-tip', 'data-tv-title'];
const PV_SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'TEMPLATE', 'NOSCRIPT']);
const PV_NAME = '****';

/** 按要藏的词做一个换字的函数：先换邮箱，再换金额，最后换站名 */
function pvMasker(terms = []) {
  const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
  const NUM = String.raw`\d[\d,]*(?:\.\d+)?(?:\s?[KkMm万](?![A-Za-z]))?`;
  const money = new RegExp(String.raw`(?:US\$|HK\$|JP¥|C\$|A\$|R\$|\$|¥|￥|€|£|₩)\s?-?${NUM}|${NUM}\s?(?:USD|CNY|RMB|EUR|GBP|JPY|HKD|KRW|美元|美金|元(?![素旦]))(?![A-Za-z])`, 'g');
  const num = new RegExp(NUM);
  const list = [...new Set(terms.map((t) => String(t).trim().toLowerCase()).filter((t) => t.length >= 3))].sort((a, b) => b.length - a.length);
  // 前面不能紧挨字母、数字、横线（前面是点可以：www.example.ai），后面不能紧挨字母数字，也不能是“-字母”“.字母”（veo-3-fast 是模型名，不是站）
  const name = list.length
    ? new RegExp(String.raw`(?<![A-Za-z0-9_-])(?:${list.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![A-Za-z0-9_]|[-.][A-Za-z0-9])`, 'gi')
    : null;
  return (s) => {
    const t = s.replace(email, '***@***').replace(money, (m) => m.replace(num, '***'));
    return name ? t.replace(name, PV_NAME) : t;
  };
}

function pvCached() {
  try {
    const c = JSON.parse(localStorage.getItem(PV_TERMS_KEY) || 'null');
    return c && Array.isArray(c.terms) ? c : null;
  } catch {
    return null;
  }
}

function pvBoot() {
  const root = document.documentElement;
  const textOrig = new WeakMap(); // 文字节点 → { src 原文, out 换过的 }
  const attrOrig = new WeakMap(); // 元素 → { 属性名: { src, out } }
  let mask = pvMasker(pvCached()?.terms || []);
  let on = false;
  let loading = null;

  /** 一段字：没换过的换掉；app 改过的（不是我们换上的那份）当新原文再换；force 是换了词表，按原文重换 */
  function doText(n, force = false) {
    const st = textOrig.get(n);
    const cur = n.nodeValue;
    if (st && cur === st.out && !force) return;
    const src = st && cur === st.out ? st.src : cur;
    const out = mask(src);
    if (out === src) {
      if (st) {
        textOrig.delete(n);
        if (cur !== src) n.nodeValue = src;
      }
      return;
    }
    textOrig.set(n, { src, out });
    if (cur !== out) n.nodeValue = out;
  }

  function doAttr(el, a, force = false) {
    const cur = el.getAttribute(a);
    const map = attrOrig.get(el);
    const st = map?.[a];
    if (cur === null) {
      if (st) delete map[a];
      return;
    }
    if (st && cur === st.out && !force) return;
    const src = st && cur === st.out ? st.src : cur;
    const out = mask(src);
    if (out === src) {
      if (st) {
        delete map[a];
        if (cur !== src) el.setAttribute(a, src);
      }
      return;
    }
    (map || attrOrig.set(el, {}).get(el))[a] = { src, out };
    if (cur !== out) el.setAttribute(a, out);
  }

  const doEl = (el, force) => {
    if (el.hasAttributes()) for (const a of PV_ATTRS) if (el.hasAttribute(a)) doAttr(el, a, force);
  };

  function walk(node, force = false) {
    if (node.nodeType === 3) {
      if (!PV_SKIP.has(node.parentNode?.nodeName)) doText(node, force);
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    if (PV_SKIP.has(node.nodeName)) return;
    if (node.nodeType === 1) doEl(node, force);
    const tw = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      if (n.nodeType === 3) {
        if (!PV_SKIP.has(n.parentNode.nodeName)) doText(n, force);
      } else doEl(n, force);
    }
  }

  /** 关掉：还在页面上的换回原文（app 后来改过的不动，那已经是新的了） */
  function restore() {
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = tw.currentNode; n; n = tw.nextNode()) {
      if (n.nodeType === 3) {
        const st = textOrig.get(n);
        if (!st) continue;
        if (n.nodeValue === st.out) n.nodeValue = st.src;
        textOrig.delete(n);
      } else {
        const map = attrOrig.get(n);
        if (!map) continue;
        for (const [a, st] of Object.entries(map)) if (n.getAttribute(a) === st.out) n.setAttribute(a, st.src);
        attrOrig.delete(n);
      }
    }
  }

  const mo = new MutationObserver((recs) => {
    for (const r of recs) {
      if (r.type === 'childList') r.addedNodes.forEach((n) => walk(n));
      else if (r.type === 'characterData') {
        if (!PV_SKIP.has(r.target.parentNode?.nodeName)) doText(r.target);
      } else doAttr(r.target, r.attributeName);
    }
    mo.takeRecords(); // 剩下的是上面自己换字引起的
  });
  const watch = () => mo.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: PV_ATTRS });

  /** 站名词表：存过的一分钟内不重拿；拿到的和存的不一样，整页按新词表重换 */
  function loadTerms() {
    const c = pvCached();
    if ((c && Date.now() - c.at < 60_000) || loading) return;
    loading = fetch('/api/privacy', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => {
        const terms = Array.isArray(d.terms) ? d.terms : [];
        try {
          localStorage.setItem(PV_TERMS_KEY, JSON.stringify({ at: Date.now(), terms }));
        } catch {}
        if (JSON.stringify(terms) === JSON.stringify(c?.terms || [])) return;
        mask = pvMasker(terms);
        if (on) {
          walk(root, true);
          mo.takeRecords();
        }
      })
      .catch(() => {})
      .finally(() => {
        loading = null;
        root.classList.remove('pv-wait');
      });
  }

  const tip = () => (on ? '展示模式开着：站名、域名、站点图标、金额都是星号。点一下关掉' : '展示模式：把站名、域名、站点图标、金额换成星号，给朋友看时打开');
  function syncButtons() {
    document.querySelectorAll('[data-pv-toggle]').forEach((b) => {
      b.setAttribute('aria-pressed', String(on));
      b.title = tip();
    });
  }

  function apply(next) {
    on = next;
    root.classList.toggle('pv-on', on);
    if (on) {
      if (!pvCached()) root.classList.add('pv-wait');
      walk(root, true);
      watch();
      loadTerms();
    } else {
      mo.disconnect();
      root.classList.remove('pv-wait');
      restore();
    }
    syncButtons();
  }

  let first = false;
  try {
    first = localStorage.getItem(PV_KEY) === '1';
  } catch {}
  if (first) {
    apply(true);
    // 万一词表一直拿不到，也别让页面一直藏着
    setTimeout(() => root.classList.remove('pv-wait'), 4000);
  }
  document.addEventListener('DOMContentLoaded', syncButtons);

  document.addEventListener('click', (ev) => {
    const b = ev.target.closest?.('[data-pv-toggle]');
    if (!b) return;
    ev.preventDefault();
    const next = !on;
    try {
      localStorage.setItem(PV_KEY, next ? '1' : '0');
    } catch {}
    apply(next);
    if (typeof toast === 'function') toast(next ? '展示模式开了：站名、域名、金额换成了星号' : '展示模式关了');
  });
  // 别的窗口、总表里嵌的几块拨了开关，这里跟着变
  addEventListener('storage', (ev) => {
    if (ev.key === PV_KEY && (ev.newValue === '1') !== on) apply(ev.newValue === '1');
  });
}

if (typeof document !== 'undefined') pvBoot();
