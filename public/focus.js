// 主线：#/focus（侧栏“主线”）和 #/focus/G-0001（一件要事）。数据和规则在 src/focus.mjs。
// 一页三块：要事（跨项目、要闭环的几件大事，每件走一圈 定 → 做 → 验 → 沉）、准则（你确认过的做事规矩，
// Codex 和 Claude 接活时带上）、成长（近 12 周闭环、准则、agent 用上、做完）。
// 建议（代码挑的、Agent 理的）都要你点“放进主线 / 升为准则”才进来。正在填表时，实时刷新先不重画。

const FX = { raw: null, data: null, goalRaw: null, goal: null, pickT: null };
const FX_KIND_ICON = {
  cluster: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/></svg>',
  task: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="m5.6 8 1.7 1.7 3.1-3.4"/></svg>',
  sticky: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3h10v6.5L9.5 13H3z"/><path d="M9.5 13V9.5H13"/></svg>',
  lesson: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5a4 4 0 0 0-2.4 7.2c.5.4.9 1 .9 1.7v.1h3v-.1c0-.7.4-1.3.9-1.7A4 4 0 0 0 8 2.5z"/><path d="M6.5 13.5h3"/></svg>',
  ai: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v3M8 11v3M2 8h3M11 8h3M4.2 4.2l1.6 1.6M10.2 10.2l1.6 1.6M11.8 4.2l-1.6 1.6M5.8 10.2l-1.6 1.6"/></svg>',
  said: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v4.5a2 2 0 0 1-2 2H7.2L4.5 13.3V11a2 2 0 0 1-2-2z"/><path d="M5.5 5.8h5M5.5 8h3"/></svg>',
};
const FX_SPARK = '<svg class="fx-spark" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.8 9.4 6.6 14.2 8 9.4 9.4 8 14.2 6.6 9.4 1.8 8 6.6 6.6z"/></svg>';

// 有表单开着、或者光标在输入框里：实时刷新先不重画，免得写到一半的字没了
const fxBusy = () => Boolean($('#view .fx-form') || document.activeElement?.matches?.('#view .fx input, #view .fx textarea, #view .fx select'));
const fxMD = (d) => `${Number(String(d).slice(5, 7))}月${Number(String(d).slice(8, 10))}日`;
const fxAgo = (n) => (n == null ? '' : n === 0 ? '今天动过' : n === 1 ? '昨天动过' : `${n} 天没动`);
const fxEntryLink = (id) => (id ? `<a class="fx-elink" href="#/entry/${esc(id)}">看记录</a>` : '');
const fxProj = (list, max = 3) => {
  const l = list || [];
  const more = l.length > max + 1 ? l.length - max : 0;
  return (more ? l.slice(0, max) : l).map((p) => `<span class="fx-proj">${esc(p)}</span>`).join('')
    + (more ? `<span class="fx-proj" title="${esc(l.slice(max).join('、'))}">等 ${l.length} 个站</span>` : '');
};

function fxRing(done, total, tone = '', closed = false) {
  const r = 16;
  const c = 2 * Math.PI * r;
  const p = closed ? 1 : total ? done / total : 0;
  const mid = closed ? '<svg class="fx-ok" viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 8.3 2.3 2.3 4.7-5.1"/></svg>'
    : total ? `<span>${done}<i>/${total}</i></span>` : '<span class="fx-empty">—</span>';
  return `<div class="fx-ring ${tone}" role="img" aria-label="${closed ? '已闭环' : `做完 ${done}/${total}`}">
    <svg viewBox="0 0 40 40" aria-hidden="true"><circle class="tr" cx="20" cy="20" r="${r}"/>${p ? `<circle class="pr" cx="20" cy="20" r="${r}" stroke-dasharray="${(p * c).toFixed(1)} ${c.toFixed(1)}"/>` : ''}</svg>${mid}</div>`;
}

const fxLoop = (steps, big = false) => `<ol class="fx-loop${big ? ' big' : ''}" aria-label="定、做、验、沉 四步">${steps.map((s) => `<li class="${esc(s.state)}" title="${esc(s.label)}：${esc(s.note)}"><i></i><b>${esc(s.label)}</b>${big ? `<small>${esc(s.note)}</small>` : ''}</li>`).join('')}</ol>`;

const fxTone = (g) => (g.stage === 'verify' ? 'now' : g.counts?.overdue || g.overdue_goal ? 'over' : g.stage === 'plan' ? 'plan' : g.stage === 'closed' || g.stage === 'settled' ? 'done' : '');

/** 下一步那件待办后面的小字：谁来做、在什么状态 */
function fxTaskTag(t) {
  if (!t) return '';
  if (t.maybe_done) return '<span class="fx-tag over">可能做完了</span>';
  if (t.state === 'blocked') return '<span class="fx-tag over">卡住了</span>';
  if (t.state === 'claimed') return `<span class="fx-tag run">${esc(t.claimed_by || 'agent')} 在做</span>`;
  if (t.state === 'waiting') return '<span class="fx-tag">在等</span>';
  if (t.mine) return '<span class="fx-tag me">我来做</span>';
  if (t.ready) return '<span class="fx-tag ok">agent 可接</span>';
  return '';
}

function fxGoalCard(g) {
  const tone = fxTone(g);
  const next = g.next
    ? `<span class="fx-n-t">${esc(g.next.title)}</span>${dueLabel(g.next.due)}${fxTaskTag(g.next)}`
    : `<span class="fx-n-t muted">${esc(g.hint)}</span>`;
  const flag = g.stage === 'doing' && (g.counts.overdue || g.counts.maybe || g.counts.blocked) ? `<span class="fx-flag ${g.counts.overdue || g.counts.blocked ? 'over' : 'now'}">${esc(g.hint)}</span>` : '';
  return `<a class="fx-goal ${tone}" href="#/focus/${esc(g.id)}" data-goal="${esc(g.id)}">
    <div class="fx-g-top">
      ${fxRing(g.progress.done, g.progress.total, tone)}
      <div class="fx-g-hd">
        <div class="fx-g-meta"><span class="fx-stage ${esc(g.stage)}">${esc(g.stage_label)}</span>${fxProj(g.projects)}${g.due ? `<span class="fx-due ${g.overdue_goal ? 'over' : ''}">期限 ${esc(fxMD(g.due))}</span>` : ''}</div>
        <h3 class="fx-g-title"${g.why ? ` title="${esc(g.why)}"` : ''}>${esc(g.title)}</h3>
      </div>
    </div>
    <dl class="fx-g-kv">
      <dt>闭环</dt><dd class="${g.done_when ? '' : 'muted'}">${g.done_when ? esc(g.done_when) : '还没写怎么算闭环'}</dd>
      <dt>${g.stage === 'verify' ? '现在' : '下一步'}</dt><dd class="fx-g-next">${g.stage === 'verify' ? `<span class="fx-n-t now">${esc(g.hint)}</span>` : next}</dd>
    </dl>
    <div class="fx-g-foot">${fxLoop(g.steps)}${flag}<span class="fx-g-when">${esc(fxAgo(g.quiet))}</span></div>
  </a>`;
}

// ---------- 看板：指标格 + 近 12 周两张柱状图 ----------

// 要事在哪一步：先定清楚 / 推进中 / 等你验证（琥珀 = 在等你）
const FX_STAGES = [['plan', '先定清楚', 'var(--ink-4)'], ['doing', '推进中', 'var(--ink-3)'], ['verify', '等你验证', 'var(--now)']];

// 前 4 周太少（刚开始记的时候）比出来是几千个百分点，没意义：不画胶囊，小字里照样写前 4 周是几
const fxChg = (cur, prev) => (prev >= 10 ? kbChg(cur, prev) : '');

function fxBoard(d) {
  const w = d.growth.weeks;
  const t = d.growth.totals;
  const cum = (k, total) => {
    let base = total - w.reduce((a, r) => a + r[k], 0);
    return w.map((r) => (base += r[k]));
  };
  const over = d.goals.filter((g) => g.counts.overdue).length;
  const byStage = Object.fromEntries(FX_STAGES.map(([k]) => [k, d.goals.filter((g) => g.stage === k).length]));
  const tiles = kbTiles([
    {
      label: '在推进的要事', value: kbN(d.counts.active), unit: '件', tone: d.counts.active ? '' : 'dim',
      sub: d.counts.active ? `等你验证 <b>${d.counts.verify}</b> · 有过期待办 <b>${over}</b>` : `建议 <b>${d.suggest.goals.length}</b> 件等你挑`,
      mix: FX_STAGES.map(([k, name, c]) => ({ v: byStage[k], c, name })),
    },
    { label: '闭环的要事', value: kbN(t.closed), unit: '件', sub: t.closed4 ? `近 4 周 <b>+${t.closed4}</b>` : '近 4 周没有', spark: cum('closed', t.closed) },
    { label: '我的准则', value: kbN(t.rules), unit: '条', sub: t.rules4 ? `近 4 周 <b>+${t.rules4}</b>` : `建议 <b>${d.suggest.rules.length}</b> 条等你挑`, spark: cum('rules', t.rules) },
    { label: 'agent 用上经验和准则', value: kbN(t.used4), unit: '次', chg: fxChg(t.used4, t.used_prev4), sub: `近 4 周 · 前 4 周 <b>${kbN(t.used_prev4)}</b>`, spark: w.map((r) => r.used) },
    { label: '做完的待办', value: kbN(t.done4), unit: '件', chg: fxChg(t.done4, t.done_prev4), sub: `近 4 周 · 前 4 周 <b>${kbN(t.done_prev4)}</b>`, spark: w.map((r) => r.done) },
  ], { hero: true });
  const last = w.at(-1)?.week;
  const chart = (title, k, unit, c) => {
    const cols = w.map((r) => ({ label: kbMd(r.week), now: r.week === last, segs: [{ v: r[k], c, name: title }], tip: `${fxMD(r.week)}那周：${r[k]} ${unit}` }));
    const sum4 = w.slice(-4).reduce((a, r) => a + r[k], 0);
    return kbPanel({ title, sub: `一周一根 · 近 4 周 <b>${kbN(sum4)}</b> ${unit}`, body: kbBars({ cols: kbTrim(cols, 8), height: 170 }), cls: 'kb-chart' });
  };
  return `<div class="kb">${tiles}<div class="kb-row even">${chart('每周做完的待办', 'done', '件', 'var(--ink-3)')}${chart('每周 agent 用上经验和准则', 'used', '次', 'var(--ink-3)')}</div></div>`;
}

// ---------- 表单 ----------

function fxProjectPicker(all, picked, name = 'project') {
  const set = new Set(picked || []);
  const list = [...new Set([...(picked || []), ...all])];
  return `<div class="fx-chips">${list.map((p) => `<label class="fx-chip"><input type="checkbox" name="${name}" value="${esc(p)}" ${set.has(p) ? 'checked' : ''}><span>${esc(p)}</span></label>`).join('')}</div>`;
}

function fxGoalForm(s = {}, { submit = '放进主线' } = {}) {
  const d = FX.data || {};
  const titles = s.task_titles || [];
  const tasks = (s.tasks || []).map((id, i) => `<label class="fx-ft"><input type="checkbox" name="task" value="${esc(id)}" checked><b>${esc(id)}</b><span>${esc(titles[i] || '')}</span></label>`).join('');
  return `<form class="fx-form fx-gform" data-key="${esc(s.key || '')}" data-kind="${esc(s.kind || 'me')}" data-ref="${esc(s.entry_id || s.ref || '')}">
    <label class="fx-f"><span>要做成什么</span><input name="title" maxlength="80" value="${esc(s.title || '')}" placeholder="写结果，不写动作：SAMPLE-2 生成页上传稳定可用" required></label>
    <label class="fx-f"><span>为什么重要</span><textarea name="why" rows="2" maxlength="600" placeholder="不做会怎样、影响什么、为什么现在">${esc(s.why || '')}</textarea></label>
    <label class="fx-f"><span>怎么算闭环</span><textarea name="done_when" rows="2" maxlength="400" placeholder="要能核对：线上实测通过、某个数到多少、某个决定写下来">${esc(s.done_when || '')}</textarea></label>
    ${tasks ? `<div class="fx-f"><span>挂上待办</span><div class="fx-ftasks">${tasks}</div></div>` : ''}
    <div class="fx-f"><span>项目</span>${fxProjectPicker(d.projects || [], s.projects)}</div>
    <label class="fx-f fx-f-short"><span>期限</span><input type="date" name="due" value="${esc(s.due || '')}"><em>可以不填</em></label>
    <div class="fx-f-acts"><button class="btn small primary" type="submit">${esc(submit)}</button><button class="text-btn" type="button" data-fx="cancel">取消</button></div>
  </form>`;
}

function fxRuleForm(s = {}, { submit = '确认成准则', rule = '', goal = '' } = {}) {
  const areas = (FX.data || FX.goal || {}).areas || {};
  const all = FX.data?.projects || FX.goal?.projects_all || [];
  return `<form class="fx-form fx-rform" data-key="${esc(s.key || '')}" data-kind="${esc(s.kind || 'me')}" data-ref="${esc(s.ref || s.entry_id || (s.lessons || [])[0] || '')}" data-lessons="${esc((s.lessons || []).join(','))}" data-rule="${esc(rule)}" data-goal="${esc(goal)}">
    <label class="fx-f"><span>以后要怎么做</span><textarea name="text" rows="2" maxlength="300" placeholder="动词开头，一句话：改了存储、支付、生成相关的配置，上线前实测上传、生成、支付" required>${esc(s.text || '')}</textarea></label>
    <label class="fx-f"><span>因为</span><textarea name="why" rows="2" maxlength="500" placeholder="以前发生过什么，agent 读了才知道轻重">${esc(s.why || '')}</textarea></label>
    <label class="fx-f fx-f-short"><span>分类</span><select name="area">${rule ? '' : '<option value="">自动认</option>'}${Object.entries(areas).map(([k, v]) => `<option value="${esc(k)}" ${k === s.area ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
    <div class="fx-f"><span>管哪些项目</span><div>${fxProjectPicker(all, s.projects)}<em class="fx-hint">不选就是所有项目都照做</em></div></div>
    <div class="fx-f-acts"><button class="btn small primary" type="submit">${esc(submit)}</button><button class="text-btn" type="button" data-fx="cancel">取消</button></div>
  </form>`;
}

// ---------- 建议 ----------

// 一条建议一行：标题 + 几个小标签露在外面，为什么、闭环、挂的待办收进“▸”里
function fxSugGoal(s) {
  const kind = s.kind === 'ai' ? 'ai' : s.kind;
  const shown = (s.task_titles || []).slice(0, 3);
  const more = s.tasks.length - shown.length;
  const tasks = shown.map((t, i) => `<li><b>${esc(s.tasks[i])}</b>${esc(t)}</li>`).join('');
  const fold = [s.why || s.done_when ? '为什么、怎么算闭环' : '', s.tasks.length ? `${s.tasks.length} 件待办` : ''].filter(Boolean).join(' · ');
  return `<div class="fx-s ${kind === 'ai' ? 'ai' : ''}" data-skey="${esc(s.key)}">
    <span class="fx-s-ico" title="${esc({ cluster: '一条记录拆出的几件', task: '一件待办', sticky: '便利贴', ai: 'Agent 理出来的', said: '记录里写的要事候选' }[kind] || '')}">${FX_KIND_ICON[kind] || FX_KIND_ICON.task}</span>
    <div class="fx-s-main">
      <div class="fx-s-title">${esc(s.title)}${kind === 'ai' ? '<span class="fx-badge">Agent</span>' : ''}${fxProj((s.projects || []).filter((p) => !s.title.toLowerCase().includes(p.toLowerCase())))}</div>
      <div class="fx-reasons">${(s.reasons || []).map((r) => `<span class="${/过期|卡住/.test(r) ? 'over' : /重要|便利贴/.test(r) ? 'now' : ''}">${esc(r)}</span>`).join('')}${fxEntryLink(s.entry_id)}</div>
      ${fold ? `<details class="kb-fold"><summary>${esc(fold)}</summary>
        ${s.why ? `<div class="fx-s-why">${esc(s.why)}</div>` : ''}
        ${s.done_when ? `<div class="fx-s-why"><span class="fx-k">闭环</span>${esc(s.done_when)}</div>` : ''}
        ${tasks ? `<ul class="fx-s-tasks">${tasks}${more > 0 ? `<li class="muted">还有 ${more} 件</li>` : ''}</ul>` : ''}
      </details>` : ''}
    </div>
    <div class="fx-s-acts"><button class="btn small" data-fx="adopt-goal">放进主线</button><button class="text-btn" data-fx="dismiss">不是</button></div>
  </div>`;
}

function fxSugRule(s) {
  const kind = s.kind;
  return `<div class="fx-s ${kind === 'ai' ? 'ai' : ''}" data-skey="${esc(s.key)}">
    <span class="fx-s-ico">${FX_KIND_ICON[kind] || FX_KIND_ICON.lesson}</span>
    <div class="fx-s-main">
      <div class="fx-s-title fx-clamp" title="${esc(s.text)}">${esc(s.text)}${kind === 'ai' ? '<span class="fx-badge">Agent</span>' : ''}</div>
      <div class="fx-reasons"><span class="area">${esc((FX.data?.areas || {})[s.area] || '')}</span>${(s.lessons || []).map((id) => `<span>${esc(id)}</span>`).join('')}${(s.reasons || []).map((r) => `<span class="${/确认|用上/.test(r) ? 'ok' : ''}">${esc(r)}</span>`).join('')}${s.projects?.length ? `<span>只管 ${esc(s.projects.join('、'))}</span>` : ''}${fxEntryLink(s.entry_id)}</div>
      ${s.why ? `<details class="kb-fold"><summary>为什么</summary><div class="fx-s-why">因为 ${esc(s.why)}</div></details>` : ''}
    </div>
    <div class="fx-s-acts"><button class="btn small" data-fx="adopt-rule">升为准则</button><button class="text-btn" data-fx="dismiss">不要</button></div>
  </div>`;
}

// ---------- 准则 ----------

function fxRule(r) {
  const from = r.from || {};
  const src = from.kind === 'goal' && from.ref ? `<a href="#/focus/${esc(from.ref)}">来自要事 ${esc(from.ref)}</a>`
    : from.kind === 'lesson' || r.lessons?.length ? `来自经验 ${esc((r.lessons || []).join('、') || from.ref || '')}`
      : from.kind === 'sticky' ? '来自便利贴' : from.kind === 'ai' ? 'Agent 提炼，你确认的'
        : from.kind === 'said' && from.ref ? `<a href="#/entry/${esc(from.ref)}">来自记录里的准则候选</a>` : '你写的';
  const wrong = r.wrong?.length ? `<div class="fx-rwrong">被说不对：“${esc(r.wrong.at(-1).reason)}”<button class="text-btn" data-fx="rule-ok">还是对的</button></div>` : '';
  return `<div class="fx-rule ${r.wrong?.length ? 'doubt' : ''}" data-rule="${esc(r.id)}">
    <span class="fx-rid">${esc(r.id)}</span>
    <div class="fx-rbody">
      <div class="fx-rtext">${esc(r.text)}</div>
      ${r.why ? `<div class="fx-rwhy">因为 ${esc(r.why)}</div>` : ''}
      ${wrong}
      <div class="fx-rmeta"><span>${r.projects.length ? `只管 ${esc(r.projects.join('、'))}` : '所有项目'}</span><span>${src}</span>${r.used ? `<span class="ok">agent 用上 ${r.used} 次</span>` : ''}<span>${esc(fxMD(String(r.created_at).slice(0, 10)))}定</span></div>
    </div>
    <div class="fx-racts"><button class="text-btn" data-fx="edit-rule">改</button><button class="text-btn" data-fx="retire-rule">停用</button></div>
  </div>`;
}

function fxRules(d) {
  const by = new Map();
  for (const r of d.rules) {
    if (!by.has(r.area)) by.set(r.area, []);
    by.get(r.area).push(r);
  }
  const order = Object.keys(d.areas);
  const groups = [...by.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  if (!groups.length) {
    return `<div class="fx-empty-box"><b>还没有准则</b><span>从下面的建议里升一条，或者点“+ 写一条”。</span>
      <details class="kb-fold"><summary>什么是准则</summary>你确认过、以后每次都该照做的规矩。Codex 和 Claude 接活时会照着做，用上了会记次数。</details></div>`;
  }
  return `<div class="fx-rules">${groups.map(([a, list]) => `<section class="fx-area kb-list"><h4>${esc(d.areas[a] || a)}<span>${list.length}</span></h4>${list.map(fxRule).join('')}</section>`).join('')}</div>`;
}

// ---------- 整页 ----------

function fxLede(d) {
  const c = d.counts;
  const over = d.goals.filter((g) => g.counts.overdue).length;
  const sug = d.suggest.goals.length + d.suggest.rules.length;
  return [
    `<b>${c.active}</b> 件要事在推进`,
    c.verify ? `<b class="now">${c.verify}</b> 件等你验证` : '',
    over ? `<b class="over">${over}</b> 件有过期的待办` : '',
    `<b>${d.rules.length}</b> 条准则`,
  ].filter(Boolean).join('，') + (sug ? `；<b>${sug}</b> 条建议等你看` : '') + '。';
}

const FX_FOOT = `<p>要事：跨项目、要闭环的大事。一件要事 = 一个要闭环的结果（比如“SAMPLE-2 生成页上传稳定可用”），下面挂几张待办；每件走一圈：定 → 做 → 验 → 沉。做完了你对照标准验一遍、写证据，再沉淀成一条准则。</p>
  <p>值得放进主线的：按待办挑的——一条记录拆出好几件、过期、被反复提起、讲到要紧的事、贴在便利贴上的；点“让 Agent 帮我理一遍”会再让模型归一遍。都要你点“放进主线 / 升为准则”才进来。</p>
  <p>准则：你确认过的做事规矩。Codex、Claude 跑 <code>jot lessons --here</code>、<code>jot task brief</code> 时自动带上，用上了会记次数。</p>
  <p>上面的数：“闭环的要事”“我的准则”是累计；“agent 用上”“做完的待办”是近 4 周，和前 4 周比。</p>`;

function fxAiLine(ai) {
  if (ai.running) return '<span class="fx-ai-run">Agent 正在把待办和经验理一遍，一般 1–3 分钟，好了这里自己更新</span>';
  if (ai.error) return `<span class="fx-ai-err">上次没理成：${esc(ai.error)}</span>`;
  if (!ai.at) return '';
  const when = new Date(ai.at);
  const tok = ai.tokens ? `，用了 ${fmtTok(ai.tokens)} token` : '';
  return `<span>Agent ${esc(`${when.getMonth() + 1}月${when.getDate()}日 ${pad(when.getHours())}:${pad(when.getMinutes())}`)} 理过一遍，提了 ${ai.goals} 件要事、${ai.rules} 条准则${tok}${ai.dropped ? `；${ai.dropped} 条引用对不上，没收` : ''}</span>`;
}

function fxPage(d) {
  const sg = d.suggest;
  const closed = d.closed.length ? `<details class="fx-closed kb-list"><summary>已闭环 <b>${d.closed.length}</b> 件</summary>
    ${d.closed.map((g) => `<a class="fx-c-row" href="#/focus/${esc(g.id)}">
      <span class="fx-c-date">${esc(fxMD(String(g.closed_at).slice(0, 10)))}</span>
      <span class="fx-c-main"><b>${esc(g.title)}</b><span>${esc(g.evidence || '')}</span></span>
      <span class="fx-c-rule">${g.rule ? `沉淀成 ${esc(g.rule)}` : '<em>还没沉淀</em>'}</span>
    </a>`).join('')}</details>` : '';
  const shelf = [
    d.retired.length && `<details class="fx-closed kb-list"><summary>停用的准则 <b>${d.retired.length}</b> 条</summary>${d.retired.map((r) => `<div class="fx-rule off" data-rule="${esc(r.id)}"><span class="fx-rid">${esc(r.id)}</span><div class="fx-rbody"><div class="fx-rtext">${esc(r.text)}</div></div><div class="fx-racts" style="opacity:1"><button class="text-btn" data-fx="restore-rule">恢复</button></div></div>`).join('')}</details>`,
    d.dropped.length && `<details class="fx-closed kb-list"><summary>不做了的要事 <b>${d.dropped.length}</b> 件</summary>${d.dropped.map((g) => `<a class="fx-c-row" href="#/focus/${esc(g.id)}"><span class="fx-c-date">${esc(g.id)}</span><span class="fx-c-main"><b>${esc(g.title)}</b></span></a>`).join('')}</details>`,
  ].filter(Boolean).join('');
  const aiLine = d.ai.at || d.ai.running || d.ai.error ? `<span class="fx-ai-line">${fxAiLine(d.ai)}</span>` : '';
  return `<div class="fx">
    <div class="page-head fx-head">
      <div class="ph-title"><h1>主线</h1></div>
      <p class="lede">${fxLede(d)}</p>
      <div class="fx-head-acts">
        <button class="btn small fx-ai-btn ${d.ai.running ? 'running' : ''}" data-fx="ai" ${d.ai.running ? 'disabled' : ''} title="调模型把没做完的待办归成几件要事、把经验提炼成准则；引用的编号代码核对过才给你看。只在点的时候花额度（按现在的材料估，一次约 3–5 万 token）">${FX_SPARK}${d.ai.running ? '正在理…' : '让 Agent 帮我理一遍'}</button>
      </div>
    </div>
    ${fxBoard(d)}

    <section class="fx-sec" id="fxGoals">
      ${kbSec({ title: '要事', n: d.goals.length, sub: '定 → 做 → 验 → 沉', right: '<button class="btn small" data-fx="new-goal">+ 新的要事</button>' })}
      <div class="fx-goals">
        <div class="fx-new-slot"></div>
        ${d.goals.map(fxGoalCard).join('') || `<div class="fx-empty-box"><b>还没有要事</b><span>从下面的建议里放一件进来，或者点“+ 新的要事”。</span>
          <details class="kb-fold"><summary>什么是要事</summary>一件要事 = 一个要闭环的结果（比如“SAMPLE-2 生成页上传稳定可用”），下面挂几张待办；做完了你对照标准验一遍、写证据，再沉淀成一条准则。</details></div>`}
      </div>
    </section>

    ${sg.goals.length || d.ai.at || d.ai.running ? `<section class="fx-sec fx-sug">
      ${kbSec({ title: '值得放进主线的', n: sg.goals.length, right: aiLine })}
      <div class="fx-slist kb-list">${sg.goals.map(fxSugGoal).join('') || '<div class="none">没有新的建议了</div>'}</div>
    </section>` : ''}

    <section class="fx-sec" id="fxRules">
      ${kbSec({ title: '准则', n: d.rules.length, sub: 'agent 接活时自动带上', right: '<button class="btn small" data-fx="new-rule">+ 写一条</button>' })}
      <div class="fx-new-rule-slot"></div>
      ${fxRules(d)}
    </section>
    ${sg.rules.length ? `<section class="fx-sec fx-sug fx-sug-rules">
      ${kbSec({ title: '可以升为准则', n: sg.rules.length, right: sg.goals.length ? '' : aiLine })}
      <div class="fx-slist kb-list">${sg.rules.map(fxSugRule).join('')}</div>
    </section>` : ''}
    ${closed || shelf ? `<section class="fx-sec fx-shelf">${closed}${shelf}</section>` : ''}
    ${kbFoot(FX_FOOT)}
  </div>`;
}

async function renderFocus({ refresh = false } = {}) {
  state.route = { name: 'focus' };
  setTab('focus');
  const d = await api('/api/focus');
  if (state.route?.name !== 'focus' || state.route.arg) return;
  const raw = JSON.stringify(d);
  if (refresh && (fxBusy() || (raw === FX.raw && $('.fx')))) return;
  FX.raw = raw;
  FX.data = d;
  const y = window.scrollY;
  view.innerHTML = fxPage(d);
  if (refresh) window.scrollTo(0, y);
}

// ---------- 一件要事 ----------

function fxTaskRow(t, { linked = true } = {}) {
  return `<div class="tcard fx-trow ${t.done ? 'done' : ''}" data-tid="${esc(t.id)}">
    <input class="check" type="checkbox" data-task="${esc(t.id)}" ${t.done ? 'checked' : ''} aria-label="完成">
    <div><div class="txt">${esc(t.title)}${dueLabel(t.done ? null : t.due)}${taskChips(t)}</div>
      <span class="meta"><a href="${t.entry_id ? `#/entry/${esc(t.entry_id)}` : '#/todos'}">${esc(t.id)}${t.project ? ` · ${esc(t.project)}` : ''}</a>${t.done && t.done_by ? ` · ${esc(t.done_by)} 做完${t.evidence && !/^在(?:页面上|手账里)勾掉的$/.test(t.evidence) ? `：${esc(String(t.evidence).slice(0, 120))}` : ''}` : ''}</span></div>
    ${linked ? `<button class="icon-btn fx-unlink" data-fx="unlink" title="从这件要事上拿下来（待办本身不动）" aria-label="拿下来"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/></svg></button>` : ''}
  </div>`;
}

const fxPickRow = (t) => `<button class="fx-pick" data-fx="link" data-task="${esc(t.id)}" type="button"><b>${esc(t.id)}</b><span>${esc(t.title)}</span>${t.project ? `<em>${esc(t.project)}</em>` : ''}${dueLabel(t.due)}<i>挂上</i></button>`;

function fxField(label, field, value, placeholder) {
  return `<section class="fx-d-sec" data-field="${field}">
    <h3>${label}<button class="text-btn" data-fx="edit-field">改</button></h3>
    ${value ? `<p class="fx-d-p">${esc(value)}</p>` : `<p class="fx-d-p muted">${esc(placeholder)}</p>`}
  </section>`;
}

function fxGoalPage(g) {
  const tone = fxTone(g);
  const active = g.status === 'active';
  const open = g.tasks.filter((t) => !t.done && !t.dropped);
  const done = g.tasks.filter((t) => t.done);
  const closeBox = active ? `<section class="fx-d-sec fx-closebox ${g.stage === 'verify' ? 'hot' : ''}">
      <h3>闭环${g.stage === 'verify' ? '<span class="fx-now">待办都做完了，该验证了</span>' : ''}</h3>
      <p class="fx-d-note">对照“怎么算闭环”核对一遍，写下证据（数据、线上实测、PR）。没有证据不算闭环。顺手写一句以后同类的事怎么做，就成了一条准则，Codex 和 Claude 以后接活会照着做。</p>
      <form class="fx-closeform">
        <label class="fx-f"><span>证据</span><textarea name="evidence" rows="3" placeholder="核对的结果：哪几个数、在哪看的、PR 链接">${esc(g.evidence_hint || '')}</textarea></label>
        <label class="fx-f"><span>沉淀成准则</span><textarea name="takeaway" rows="2" placeholder="以后同类的事要怎么做（可以不写，闭环后再补）"></textarea></label>
        <label class="fx-f fx-f-short"><span>分类</span><select name="area"><option value="">自动认</option>${Object.entries(g.areas).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('')}</select></label>
        <div class="fx-f-acts"><button class="btn small ${g.stage === 'verify' ? 'primary' : ''}" type="submit">闭环</button>${open.length ? `<em class="fx-hint">还有 ${open.length} 件待办没做完；闭环后它们照样留在待办里</em>` : ''}</div>
      </form>
    </section>` : '';
  const closedBox = g.status === 'closed' ? `<section class="fx-d-sec fx-closedbox">
      <h3>闭环了 <span class="muted">${esc(fxMD(String(g.closed_at).slice(0, 10)))}</span></h3>
      <p class="fx-d-p">${esc(g.evidence || '')}</p>
      ${g.rule ? `<div class="fx-settled"><span class="fx-k">沉淀成</span>${fxRule(g.rule)}</div>`
        : `<div class="fx-settle-slot"><button class="btn small primary" data-fx="settle">沉淀成一条准则</button><span class="fx-hint">这件事以后同类的都要怎么做？写下来，agent 接活时会照着做</span></div>`}
    </section>` : '';
  const evs = g.events.map((e) => `<li class="${e.goal ? 'g' : ''}">
      <time>${esc(fxMD(String(e.at).slice(0, 10)))} ${esc(String(e.at).slice(11, 16))}</time>
      <div><b>${esc(e.by || '')}</b> ${esc(e.what)}${e.task ? `<span class="fx-ev-t">${esc(e.task)} ${esc(e.task_title || '')}</span>` : ''}</div>
    </li>`).join('');
  return `<div class="fx fx-detail ${tone}">
    <a class="fx-back" href="#/focus">${chev(-1)}主线</a>
    <header class="fx-d-head">
      ${fxRing(g.progress.done, g.progress.total, tone, g.status === 'closed')}
      <div>
        <div class="fx-g-meta"><span class="fx-stage ${esc(g.stage)}">${esc(g.stage_label)}</span>${fxProj(g.projects, 99)}${g.due ? `<span class="fx-due ${g.overdue_goal ? 'over' : ''}">期限 ${esc(fxMD(g.due))}</span>` : ''}<span class="fx-gid">${esc(g.id)}</span></div>
        <h1 class="fx-d-title" data-field="title">${esc(g.title)}<button class="text-btn" data-fx="edit-field">改</button></h1>
      </div>
    </header>
    ${fxLoop(g.steps, true)}
    <div class="fx-d-grid">
      <div class="fx-d-main">
        ${fxField('为什么重要', 'why', g.why, '还没写。写清不做会怎样，agent 接活时也看得到')}
        ${fxField('怎么算闭环', 'done_when', g.done_when, '还没写。要能核对：线上实测通过、某个数到多少、某个决定写下来')}
        <section class="fx-d-sec">
          <h3>待办<span class="n">${done.length}/${g.tasks.filter((t) => !t.dropped).length}</span>${active ? '<button class="text-btn" data-fx="pick-open">+ 挂上待办</button>' : ''}</h3>
          <div class="fx-picker" hidden><input type="search" placeholder="搜待办：编号、标题、项目" autocomplete="off"><div class="fx-picks"></div></div>
          ${g.tasks.length ? `${open.map((t) => fxTaskRow(t, { linked: active })).join('')}${done.map((t) => fxTaskRow(t, { linked: active })).join('')}` : '<p class="fx-d-p muted">还没挂待办。点“挂上待办”从没做完的里挑，或者在首页记一条，整理出来再挂。</p>'}
          ${g.counts.ready ? `<p class="fx-d-note">${g.counts.ready} 件 agent 能直接接：在终端让 Codex / Claude 跑 <code>jot tasks --ready</code></p>` : ''}
          ${g.related.length ? `<div class="fx-related"><h4>可能也属于这件事</h4>${g.related.map(fxPickRow).join('')}</div>` : ''}
        </section>
        ${closeBox}${closedBox}
      </div>
      <aside class="fx-d-side">
        <h3>经过</h3>
        ${evs ? `<ol class="fx-ev">${evs}</ol>` : '<p class="fx-d-p muted">还没有动静</p>'}
        <div class="fx-d-acts">
          ${active ? '<button class="text-btn" data-fx="drop">这件不做了</button>' : '<button class="text-btn" data-fx="reopen">重新打开</button>'}
        </div>
      </aside>
    </div>
  </div>`;
}

async function renderFocusGoal(id, { refresh = false } = {}) {
  state.route = { name: 'focus', arg: id };
  setTab('focus');
  let g;
  try {
    g = await api(`/api/focus/goal/${encodeURIComponent(id)}`);
  } catch (e) {
    if (state.route?.arg !== id) return;
    view.innerHTML = `<div class="fx"><a class="fx-back" href="#/focus">${chev(-1)}主线</a><div class="empty"><b>打不开这件要事</b>${esc(e.message)}</div></div>`;
    return;
  }
  if (state.route?.name !== 'focus' || state.route.arg !== id) return;
  const raw = JSON.stringify(g);
  if (refresh && (fxBusy() || (raw === FX.goalRaw && $('.fx-detail')))) return;
  FX.goalRaw = raw;
  FX.goal = g;
  const y = window.scrollY;
  view.innerHTML = fxGoalPage(g);
  if (refresh) window.scrollTo(0, y);
}

// ---------- 动作 ----------

const fxReload = () => (state.route?.arg ? renderFocusGoal(state.route.arg) : renderFocus());
const fxPicked = (form, name) => [...form.querySelectorAll(`input[name="${name}"]:checked`)].map((i) => i.value);
const fxFind = (key) => [...(FX.data?.suggest.goals || []), ...(FX.data?.suggest.rules || [])].find((s) => s.key === key);

async function fxSubmit(form) {
  const f = new FormData(form);
  const btn = form.querySelector('[type=submit]');
  if (btn) btn.disabled = true;
  try {
    if (form.classList.contains('fx-gform')) {
      const kind = form.dataset.kind;
      const g = await api('/api/focus/goal', {
        method: 'POST',
        body: {
          title: f.get('title'), why: f.get('why'), done_when: f.get('done_when'), due: f.get('due') || null,
          projects: fxPicked(form, 'project'), tasks: fxPicked(form, 'task'),
          from: { kind, key: form.dataset.key || null, ref: form.dataset.ref || null },
        },
      });
      form.remove();
      toast(`放进主线了：${g.id}`, { label: '打开', fn: () => (location.hash = `#/focus/${g.id}`) });
    } else if (form.classList.contains('fx-rform')) {
      const body = { text: f.get('text'), why: f.get('why'), area: f.get('area') || undefined, projects: fxPicked(form, 'project') };
      if (form.dataset.rule) {
        await api(`/api/focus/rule/${form.dataset.rule}`, { method: 'PATCH', body: { fields: body } });
        form.remove();
        toast('改好了');
      } else if (form.dataset.goal) {
        await api(`/api/focus/goal/${form.dataset.goal}`, { method: 'PATCH', body: { settle: { takeaway: body.text, why: body.why, area: body.area, projects: body.projects } } });
        form.remove();
        toast('沉淀成准则了，agent 接活时会带上');
      } else {
        const r = await api('/api/focus/rule', {
          method: 'POST',
          body: { ...body, lessons: (form.dataset.lessons || '').split(',').filter(Boolean), from: { kind: form.dataset.kind, key: form.dataset.key || null, ref: form.dataset.ref || null } },
        });
        form.remove();
        toast(`记成准则 ${r.id}，agent 接活时会带上`);
      }
    } else if (form.classList.contains('fx-closeform')) {
      const id = state.route.arg;
      const g = await api(`/api/focus/goal/${id}`, { method: 'PATCH', body: { close: { evidence: f.get('evidence'), takeaway: f.get('takeaway'), area: f.get('area') || undefined } } });
      toast(g.rule ? `闭环了，沉淀成 ${g.rule}` : '闭环了');
    } else if (form.classList.contains('fx-editform')) {
      const id = state.route.arg;
      await api(`/api/focus/goal/${id}`, { method: 'PATCH', body: { fields: { [form.dataset.field]: f.get('v') } } });
      form.remove();
    }
    await fxReload();
    refreshSide().catch(() => {});
  } catch (e) {
    if (btn) btn.disabled = false;
    toast(e.message);
  }
}

document.addEventListener('submit', (ev) => {
  const form = ev.target.closest?.('.fx form');
  if (!form) return;
  ev.preventDefault();
  fxSubmit(form);
});

async function fxPickSearch(input) {
  const id = state.route?.arg;
  if (!id) return;
  const box = input.parentElement.querySelector('.fx-picks');
  try {
    const { tasks } = await api(`/api/focus/goal/${id}/tasks?q=${encodeURIComponent(input.value.trim())}`);
    box.innerHTML = tasks.map(fxPickRow).join('') || '<div class="none">没找到没做完的、没挂在别处的待办</div>';
  } catch (e) {
    box.innerHTML = `<div class="none">${esc(e.message)}</div>`;
  }
}

document.addEventListener('input', (ev) => {
  const t = ev.target;
  if (!t.matches?.('.fx-picker input')) return;
  clearTimeout(FX.pickT);
  FX.pickT = setTimeout(() => fxPickSearch(t), 160);
});

document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape' || !ev.target.closest?.('.fx-form')) return;
  ev.preventDefault();
  ev.target.closest('.fx-form').remove();
  fxReload();
});

document.addEventListener('click', async (ev) => {
  const b = ev.target.closest?.('.fx [data-fx]');
  if (!b) return;
  ev.preventDefault();
  const act = b.dataset.fx;
  const gid = state.route?.arg;
  const row = b.closest('[data-skey]');
  const ruleEl = b.closest('[data-rule]');
  try {
    if (act === 'cancel') {
      b.closest('form')?.remove();
      return fxReload();
    }
    if (act === 'new-goal') {
      const slot = $('.fx-new-slot');
      if (slot.querySelector('form')) return slot.querySelector('input').focus();
      slot.innerHTML = fxGoalForm({}, { submit: '定下这件要事' });
      $('.fx-empty-box', $('#fxGoals'))?.remove();
      return slot.querySelector('input').focus();
    }
    if (act === 'new-rule') {
      const slot = $('.fx-new-rule-slot');
      if (slot.querySelector('form')) return slot.querySelector('textarea').focus();
      slot.innerHTML = fxRuleForm({}, { submit: '记成准则' });
      return slot.querySelector('textarea').focus();
    }
    if (act === 'adopt-goal' || act === 'adopt-rule') {
      const s = fxFind(row.dataset.skey);
      if (!s) return;
      row.outerHTML = `<div class="fx-s open" data-skey="${esc(s.key)}">${act === 'adopt-goal' ? fxGoalForm(s) : fxRuleForm(s)}</div>`;
      return $(`[data-skey="${CSS.escape(s.key)}"] input, [data-skey="${CSS.escape(s.key)}"] textarea`)?.focus();
    }
    if (act === 'dismiss') {
      const key = row.dataset.skey;
      row.classList.add('gone');
      await api('/api/focus/dismiss', { method: 'POST', body: { key } });
      toast('以后不再提这条', { label: '撤销', fn: async () => { await api('/api/focus/dismiss', { method: 'POST', body: { key, undo: true } }); renderFocus(); } });
      return renderFocus();
    }
    if (act === 'ai') {
      b.disabled = true;
      await api('/api/focus/ai', { method: 'POST' });
      toast('Agent 开始理了，一般 1–3 分钟，好了这页会自己更新');
      return renderFocus();
    }
    if (act === 'edit-rule') {
      const r = [...(FX.data?.rules || []), FX.goal?.rule].find((x) => x && x.id === ruleEl.dataset.rule);
      if (!r) return;
      ruleEl.outerHTML = `<div class="fx-rule-edit" data-rule="${esc(r.id)}">${fxRuleForm(r, { submit: '保存', rule: r.id })}</div>`;
      return;
    }
    if (act === 'retire-rule' || act === 'restore-rule' || act === 'rule-ok') {
      const id = ruleEl.dataset.rule;
      const fields = act === 'rule-ok' ? { ok: true } : { status: act === 'retire-rule' ? 'retired' : 'active' };
      await api(`/api/focus/rule/${id}`, { method: 'PATCH', body: { fields } });
      if (act === 'retire-rule') toast(`${id} 停用了，agent 不再带上`, { label: '撤销', fn: async () => { await api(`/api/focus/rule/${id}`, { method: 'PATCH', body: { fields: { status: 'active' } } }); fxReload(); } });
      return fxReload();
    }
    // 下面是一件要事的详情页
    if (act === 'edit-field') {
      const sec = b.closest('[data-field]');
      const field = sec.dataset.field;
      const cur = FX.goal?.[field] || '';
      const input = field === 'title'
        ? `<input name="v" maxlength="80" value="${esc(cur)}" required>`
        : `<textarea name="v" rows="3" maxlength="${field === 'why' ? 600 : 400}">${esc(cur)}</textarea>`;
      const form = `<form class="fx-form fx-editform" data-field="${field}">${input}<div class="fx-f-acts"><button class="btn small primary" type="submit">保存</button><button class="text-btn" type="button" data-fx="cancel">取消</button></div></form>`;
      if (field === 'title') sec.outerHTML = form;
      else sec.querySelector('.fx-d-p').outerHTML = form;
      const el = $('.fx-editform input, .fx-editform textarea');
      el?.focus();
      el?.setSelectionRange?.(el.value.length, el.value.length);
      return;
    }
    if (act === 'pick-open') {
      const p = $('.fx-picker');
      p.hidden = !p.hidden;
      if (!p.hidden) {
        p.querySelector('input').focus();
        fxPickSearch(p.querySelector('input'));
      }
      return;
    }
    if (act === 'link') {
      await api(`/api/focus/goal/${gid}`, { method: 'PATCH', body: { link: b.dataset.task } });
      b.remove();
      toast(`挂上 ${b.dataset.task}`);
      return renderFocusGoal(gid);
    }
    if (act === 'unlink') {
      const tid = b.closest('[data-tid]').dataset.tid;
      await api(`/api/focus/goal/${gid}`, { method: 'PATCH', body: { unlink: tid } });
      toast(`${tid} 拿下来了，待办本身没动`, { label: '撤销', fn: async () => { await api(`/api/focus/goal/${gid}`, { method: 'PATCH', body: { link: tid } }); renderFocusGoal(gid); } });
      return renderFocusGoal(gid);
    }
    if (act === 'settle') {
      const slot = $('.fx-settle-slot');
      const g = FX.goal;
      slot.innerHTML = fxRuleForm({ why: [g.title, g.why].filter(Boolean).join('：'), projects: g.projects }, { submit: '沉淀成准则', goal: g.id });
      return slot.querySelector('textarea').focus();
    }
    if (act === 'drop' || act === 'reopen') {
      await api(`/api/focus/goal/${gid}`, { method: 'PATCH', body: { status: act === 'drop' ? 'dropped' : 'active' } });
      if (act === 'drop') toast('这件不做了，挂着的待办没动', { label: '撤销', fn: async () => { await api(`/api/focus/goal/${gid}`, { method: 'PATCH', body: { status: 'active' } }); renderFocusGoal(gid); } });
      refreshSide().catch(() => {});
      return renderFocusGoal(gid);
    }
  } catch (e) {
    b.disabled = false;
    toast(e.message);
  }
});
