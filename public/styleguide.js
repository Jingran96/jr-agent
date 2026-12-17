/* 样式页：界面上常见的样式各叫什么（组件名 + 视觉风格），每个配一个现画的小样。
   标了“jr-agent 里有”的写着在哪一页能看到真的，点了跳过去。纯前端，不调接口，内容全在下面的 SG 里。
   依赖 app.js（$、esc、view、state、setTab）。 */
'use strict';

const SG_BELL = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
const SG_INBOX = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>';
const SG_SPARK = `<svg width="150" height="44" viewBox="0 0 150 44" aria-hidden="true">
  <defs><linearGradient id="sgSpark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--sg-acc);stop-opacity:.35"/><stop offset="1" style="stop-color:var(--sg-acc);stop-opacity:0"/></linearGradient></defs>
  <path d="M2 34 L20 30 L38 32 L56 22 L74 25 L92 16 L110 19 L128 9 L148 6 L148 44 L2 44 Z" fill="url(#sgSpark)"/>
  <path d="M2 34 L20 30 L38 32 L56 22 L74 25 L92 16 L110 19 L128 9 L148 6" fill="none" style="stroke:var(--sg-acc)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
  <circle cx="148" cy="6" r="3" style="fill:var(--sg-acc)"/></svg>`;
const SG_RING = `<svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="18" fill="none" style="stroke:var(--fill-2)" stroke-width="5"/><circle cx="22" cy="22" r="18" fill="none" style="stroke:var(--sg-acc)" stroke-width="5" stroke-linecap="round" stroke-dasharray="113.1" stroke-dashoffset="31.7" transform="rotate(-90 22 22)"/><text x="22" y="26" text-anchor="middle" font-size="11" font-weight="600" style="fill:var(--ink)">72%</text></svg>`;

// 每项：n 中文名，en 英文叫法，d 一句话，at 在 jr-agent 哪儿能看到 [说明, 链接]，demo 小样
const SG = [
  {
    h: '形状类小部件', lead: '按长相起名的一批，最容易叫不准',
    items: [
      { n: '胶囊 / 药丸', en: 'Pill · Capsule', d: '两头全圆的按钮或标签，圆角等于高度的一半。', at: ['Bing 单站页顶上的时间段', '#/traffic?src=bing'],
        demo: '<span class="sg-pill">7 天</span><span class="sg-pill on">28 天</span><span class="sg-pill">3 个月</span>' },
      { n: '分段控件', en: 'Segmented control', d: '几个选项挤在同一条轨道里，选中的那格浮起来。iPhone 上最常见。', at: ['数据页右上的时间段（没画轨道的简化版）', '#/data'],
        demo: '<span class="sg-seg"><span>日</span><span class="on">周</span><span>月</span></span>' },
      { n: '筛选标签', en: 'Chip · Filter chip', d: '能点 × 关掉的小块，表示已经加上的筛选条件。', at: ['GSC 单站页加了筛选之后', '#/traffic?src=gsc'],
        demo: '<span class="sg-chip">查询：nano<i>×</i></span><span class="sg-chip">国家：US<i>×</i></span>' },
      { n: '数字徽标', en: 'Badge · Notification badge', d: '图标角上的小红圈，告诉你有新东西、有几件。',
        demo: `<span class="sg-bell">${SG_BELL}<b>3</b></span>` },
      { n: '状态点', en: 'Status dot', d: '带一圈光晕的小圆点加一个词，一眼看出状态。',
        demo: '<span class="sg-dots"><span class="sg-dot" style="--c:var(--sg-ok)">运行中</span><span class="sg-dot" style="--c:var(--sg-warn)">等待中</span><span class="sg-dot" style="--c:var(--sg-bad)">出错</span></span>' },
      { n: '头像组', en: 'Avatar stack', d: '头像互相压一点排成一串，最后用 +5 收尾。',
        demo: '<span class="sg-avs"><span style="background:#4f7cf0">A</span><span style="background:#2bb3a0">B</span><span style="background:#e3a33b">C</span><span style="background:#b46ee8">D</span><span class="more">+5</span></span>' },
    ],
  },
  {
    h: '数据展示', lead: '仪表盘、数据页里常见的',
    items: [
      { n: '指标卡', en: 'Stat card · KPI card · Metric tile', d: '小标题 + 大数字 + 对比。常说的“指标块”就是它。', at: ['GSC、Bing、数据的单站页顶上一排', '#/traffic?src=gsc'],
        demo: '<span class="sg-tile"><small>总点击</small><b>1,284</b><em>比上期 +12%</em></span>' },
      { n: '渐变填充（选中态）', en: 'Gradient fill · Selected state', d: '同一张指标卡，选中时用渐变铺满。“渐变”说的是怎么填色，不是组件名。', at: ['Bing 单站页点亮的指标格', '#/traffic?src=bing'],
        demo: '<span class="sg-tile grad"><small>总点击</small><b>1,284</b><em>已选中</em></span>' },
      { n: '涨跌标签', en: 'Delta badge · Trend indicator', d: '箭头 + 百分比 + 浅色底。海外产品是绿涨红跌，和 A 股反过来。', at: ['流量首页每张站点卡片', '#/traffic'],
        demo: '<span class="sg-delta up">▲ 12.4%</span><span class="sg-delta down">▼ 3.1%</span>' },
      { n: '迷你趋势线', en: 'Sparkline', d: '没有坐标轴的小折线，只看走势不看具体数，常塞进卡片里。', at: ['流量首页卡片上的面积图', '#/traffic'],
        demo: SG_SPARK },
      { n: '进度条 / 进度环', en: 'Progress bar · Progress ring', d: '额度、完成度。环形的也叫甜甜圈（donut）。',
        demo: `<span class="sg-prog"><span class="sg-bar"><i></i></span>${SG_RING}</span>` },
      { n: '悬停提示', en: 'Tooltip · Chart tooltip', d: '鼠标停上去冒出来的小气泡。图表上的叫 chart tooltip。', at: ['GSC 单站页，鼠标停在曲线上', '#/traffic?src=gsc'],
        demo: '<span class="sg-tipwrap"><span class="sg-tip">11月20日 · 点击 86</span><span class="sg-tgt"></span></span>' },
    ],
  },
  {
    h: '视觉风格', lead: '这一组不是“什么东西”，是“怎么画”。同一个按钮可以套任何一种',
    items: [
      { n: '按钮层级', en: 'Solid · Tonal · Outline · Ghost', d: '实心、浅底、描边、幽灵，越往后越低调。一屏通常只放一个实心的主按钮。',
        demo: '<span class="sg-btn solid">实心</span><span class="sg-btn tonal">浅底</span><span class="sg-btn outline">描边</span><span class="sg-btn ghost">幽灵</span>' },
      { n: '投影层级', en: 'Elevation · Shadow', d: '阴影越大，看着越像浮在上面：页面 < 卡片 < 下拉菜单 < 弹窗。',
        demo: '<span class="sg-elev"><span>0</span><span class="e1">1</span><span class="e2">2</span><span class="e3">3</span></span>' },
      { n: '圆角大小', en: 'Corner radius', d: '直角严肃，小圆角稳重，大圆角亲和，全圆就成了胶囊。',
        demo: '<span class="sg-rad"><span style="border-radius:0"></span><span style="border-radius:6px"></span><span style="border-radius:12px"></span><span style="border-radius:999px"></span></span>' },
      { n: '毛玻璃', en: 'Glassmorphism · Frosted glass', d: '半透明加背景模糊，透出后面的颜色。macOS、iOS 的味道。',
        demo: '<span class="sg-glass"><span>毛玻璃</span></span>' },
      { n: '新拟态', en: 'Neumorphism · Soft UI', d: '和背景同色，只靠一亮一暗两道阴影做出凹凸。好看但对比低，少用。',
        demo: '<span class="sg-neu"><span class="up">凸起</span><span class="in">凹陷</span></span>' },
      { n: '拟物', en: 'Skeuomorphism', d: '模仿真实材质。纸色渐变 + 投影 + 微微歪一点，就像一张便利贴。', at: ['首页的便利贴', '#/'],
        demo: '<span class="sg-sticky">记得上线后推 IndexNow</span>' },
    ],
  },
  {
    h: '反馈和浮层', lead: '告诉你“发生了什么”的东西',
    items: [
      { n: '轻提示', en: 'Toast · Snackbar', d: '从角落冒出来，几秒后自己消失，不打断手上的事。', at: ['记下一条后底部的“撤销”', '#/'],
        demo: '<span class="sg-toast">✓ 已保存 <u>撤销</u></span>' },
      { n: '骨架屏', en: 'Skeleton · Shimmer', d: '加载时先画灰色占位、扫过一道光，比转圈圈显得快。',
        demo: '<span class="sg-sk"><span class="av sg-shim"></span><span class="lns"><span class="ln sg-shim" style="width:80%"></span><span class="ln sg-shim" style="width:55%"></span></span></span>' },
      { n: '空状态', en: 'Empty state', d: '列表是空的时候：一个图 + 一句话 + 一个下一步按钮。',
        demo: `<span class="sg-empty">${SG_INBOX}还没有记录<span class="sg-btn outline">记一条</span></span>` },
      { n: '提示条', en: 'Callout · Alert · Banner', d: '带一道色条的整行提示。横在整页最上面的叫 banner。', at: ['Bing 单站页的蓝色说明条', '#/traffic?src=bing'],
        demo: '<span class="sg-callout">本月额度已用 90%，下周一重置</span>' },
      { n: '弹窗 / 抽屉', en: 'Modal · Drawer · Sheet', d: '弹窗在正中，抽屉从侧边滑出。背后变暗的那层叫遮罩（scrim）。', at: ['点开任何一条记录，从右边滑出来的', '#/day'],
        demo: '<span class="sg-scrs"><span class="sg-scr mid"><i></i></span><span class="sg-scr side"><i></i></span></span>' },
      { n: '浮动工具条', en: 'Floating toolbar · Hover toolbar', d: '鼠标移上去才出现的一小排按钮，平时藏着不占地方。', at: ['首页便利贴右上角的换色', '#/'],
        demo: '<span class="sg-ftb"><span><i><b style="background:#fde68a"></b></i><i><b style="background:#bfdbfe"></b></i><i><b style="background:#fecaca"></b></i><i>⋯</i></span></span>' },
    ],
  },
  {
    h: '导航和布局', lead: '管“在哪、去哪、怎么排”',
    items: [
      { n: '选项卡', en: 'Tabs', d: '下划线标出当前这一页，切的是整块内容。分段控件更像切视图或筛选。', at: ['流量站点看板里“热门 / 落地 / 退出”', '#/traffic'],
        demo: '<span class="sg-tabs"><span class="on">概览</span><span>页面</span><span>查询</span></span>' },
      { n: '开关', en: 'Switch · Toggle', d: '一拨就生效的二选一。要点“保存”才生效的，用复选框（checkbox）。', at: ['流量首页的“隐藏人数”', '#/traffic'],
        demo: '<span class="sg-sw"><span class="on"></span><span></span></span>' },
      { n: '面包屑', en: 'Breadcrumb', d: '告诉你在第几层，点前面的能退回上一层。',
        demo: '<span class="sg-crumb">jr-agent<s>/</s>站点<s>/</s><b>GSC</b></span>' },
      { n: '步骤条', en: 'Stepper · Progress steps', d: '多步流程走到哪一步了，比如“建站 → 接支付 → 上线”。',
        demo: '<span class="sg-step"><span class="done">✓</span><i class="done"></i><span class="now">2</span><i></i><span>3</span></span>' },
      { n: '分页', en: 'Pagination', d: '一页放不下就翻页。一直往下滚自动加载的叫无限滚动（infinite scroll）。', at: ['GSC 单站页下面的表', '#/traffic?src=gsc'],
        demo: '<span class="sg-pg"><span>‹</span><span>1</span><span class="on">2</span><span>3</span><span>…</span><span>9</span><span>›</span></span>' },
      { n: '便当盒布局', en: 'Bento grid', d: '大小不一的格子拼满一面，像便当盒。苹果发布会、落地页常用。',
        demo: '<span class="sg-bento"><span class="big"></span><span></span><span></span><span class="wide"></span></span>' },
    ],
  },
];

// 提改版要求时的说法：组件名 + 风格，比描述长相准
const SG_SAY = [
  ['把时间段从一排独立按钮改成', '分段控件', 'segmented control'],
  ['指标卡选中时别用渐变，换成', '浅底', 'tonal'],
  ['加载的时候用', '骨架屏', 'skeleton', '，别用转圈'],
  ['删掉之后弹一个带“撤销”的', '轻提示', 'toast'],
  ['这个设置做成', '开关', 'switch', '，一拨就生效'],
];
const SG_MORE = [
  ['component.gallery', 'https://component.gallery', '同一个组件在几十套设计系统里各叫什么、长什么样，查名字最快'],
  ['Mobbin', 'https://mobbin.com', '真实 App 和网站的截图库，看到喜欢的就知道别人怎么做'],
  ['shadcn/ui', 'https://ui.shadcn.com/docs/components', 'Next.js 站常用的组件库，名字和代码里的叫法基本一致'],
  ['Material Design 3', 'https://m3.material.io/components', '谷歌的规范，讲每个组件什么时候该用、什么时候别用'],
  ['Apple HIG', 'https://developer.apple.com/design/human-interface-guidelines/components', '苹果的规范，分段控件、开关、弹窗的出处'],
];

function sgItem(it) {
  const at = it.at ? `<a class="sg-where" href="${it.at[1]}">jr-agent 里有：${esc(it.at[0])}<span aria-hidden="true"> →</span></a>` : '';
  return `<article class="sg-it">
    <div class="sg-demo" aria-hidden="true">${it.demo}</div>
    <h3 class="sg-nm">${esc(it.n)}</h3>
    <div class="sg-en">${esc(it.en)}</div>
    <p class="sg-ds">${esc(it.d)}</p>${at}
  </article>`;
}

function renderStyles() {
  state.route = { name: 'styles' };
  setTab('styles');
  if ($('.sg')) return;
  const n = SG.reduce((s, c) => s + c.items.length, 0);
  const secs = SG.map((c) => `<section class="sg-sec"><h2>${esc(c.h)}<small>${esc(c.lead)}</small></h2><div class="sg-grid">${c.items.map(sgItem).join('')}</div></section>`).join('');
  const say = SG_SAY.map(([a, zh, en, tail = '']) => `<li>${esc(a)}<b>${esc(zh)}</b><code>${esc(en)}</code>${esc(tail)}</li>`).join('');
  const more = SG_MORE.map(([name, url, d]) => `<li><a class="link" href="${url}" target="_blank" rel="noopener noreferrer">${esc(name)}</a>：${esc(d)}</li>`).join('');
  view.innerHTML = `<div class="page-head"><div class="ph-title"><h1>样式</h1></div>
    <p class="lede">界面上常见的 <b>${n}</b> 种样式都叫什么。<b>组件名</b>说“这是什么”（胶囊、指标卡、轻提示），<b>视觉风格</b>说“怎么画”（渐变、毛玻璃、投影），两者随便组合。跟 agent 提改版要求时用这里的名字，比描述长相准。标了“jr-agent 里有”的点一下，能跳过去看真的。</p></div>
    <div class="sg">${secs}
      <section class="sg-sec sg-notes">
        <div><h2>跟 agent 这么说</h2><ul class="sg-say">${say}</ul></div>
        <div><h2>想看更多</h2><ul class="sg-more">${more}</ul></div>
      </section>
    </div>`;
}
