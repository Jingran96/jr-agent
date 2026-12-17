// 接数据：#/connect（#/connect?to=gsc 直接滚到那一张）。接口是 /api/connect（src/connect.mjs）。
// 一项一张卡片，从上往下接：站点 → Plausible 访客 → Google 搜索 → Bing 搜索 → GA4 → 业务库（后两张在 connect-db.js）。每张都写着接上能看到什么、
// 一步一步怎么拿密钥（带官方页面的链接）、填哪里，填完点“试一下”当场告诉你读到了什么。
// 密钥存进去就不再给出来，页面上只看得到“已填，末尾 xxxx”。

const CN = { data: null, edit: null, results: {}, busy: new Set(), poll: null };

const CN_NUM = { sites: 1, plausible: 2, gsc: 3, bing: 4, ga4: 5, db: 6 };
const CN_TPL = [['', '不填'], ['shipany', 'ShipAny'], ['mksaas', 'MkSaaS'], ['other', '其他']];
const cnZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

function cnAgo(iso) {
  const ms = Date.now() - Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  const m = Math.round(ms / 60_000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} 小时前`;
  return `${Math.round(h / 24)} 天前`;
}

const cnLink = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;

function cnChip(status, { readonly } = {}) {
  if (status === 'on') return `<span class="cn-chip on">${CN.data?.demo ? '接上了 · 示例数据' : readonly ? '接上了 · 本机原来的' : '接上了'}</span>`;
  if (status === 'error') return '<span class="cn-chip err">出错</span>';
  return '<span class="cn-chip">没接</span>';
}

function cnHead(key, title, status, opts) {
  return `<div class="cn-head"><span class="cn-num">${CN_NUM[key]}</span><h2>${esc(title)}</h2>${cnChip(status, opts)}</div>`;
}

/** 怎么拿密钥：没接时展开，接上了收起来 */
function cnSteps(summary, steps, open, note = '') {
  return `<details class="cn-steps"${open ? ' open' : ''}><summary>${esc(summary)}</summary>
    <ol>${steps.map((s) => `<li>${s}</li>`).join('')}</ol>${note ? `<p class="st-hint">${note}</p>` : ''}</details>`;
}

/** 用的是本机原来的档案、归档、脚本（或者环境变量指定的）：只说在用哪个，这里不填 */
function cnLegacy(c, what) {
  if (CN.data?.demo) return `<p class="st-hint">示例里的${esc(what)}是编好的，这一页只能看。</p>`;
  if (c.from === 'env') return `<p class="st-hint">${esc(what)}用的是环境变量指定的 <code>${esc(c.file || '')}</code>，这里不用填。</p>`;
  return `<p class="st-hint">${esc(what)}用的是这台电脑原来就有的 <code>${esc(c.file || '')}</code>，jr-agent 只读它，这里不用填。</p>`;
}

// ---------- 1. 站点 ----------

function cnSiteRow(s, writable) {
  const tags = [s.project && `项目 ${esc(s.project)}`, s.template && s.template !== 'other' ? esc(s.template_raw || s.template) : s.template === 'other' ? '其他模板' : '', s.timezone && esc(s.timezone), s.status === 'paused' && '暂停了']
    .filter(Boolean).join(' · ');
  return `<div class="cn-site">
    <div class="cn-site-main"><b>${esc(s.domain)}</b>${tags ? `<small>${tags}</small>` : ''}${s.dir && !CN.data?.demo ? `<small class="cn-dir">${esc(s.dir)}</small>` : ''}</div>
    ${writable ? `<span class="cn-site-act"><button type="button" class="btn small" data-cn-edit="${esc(s.domain)}">改</button><button type="button" class="btn small danger" data-cn-del="${esc(s.domain)}">删</button></span>` : ''}
  </div>`;
}

function cnSiteForm(s) {
  const v = s || {};
  const tpl = CN_TPL.map(([k, n]) => `<option value="${k}"${(v.template || '') === k ? ' selected' : ''}>${esc(n)}</option>`).join('');
  return `<div class="cn-form" id="cnSiteForm">
    <div class="cn-grid">
      <label class="st-f">域名<input id="cnDomain" value="${esc(v.domain || '')}" placeholder="example.com" autocomplete="off" spellcheck="false"></label>
      <label class="st-f">项目名（可不填）<input id="cnProject" value="${esc(v.project || '')}" placeholder="不填就按域名认" maxlength="60" autocomplete="off"></label>
      <label class="st-f">代码文件夹（可不填）<input id="cnDir" value="${esc(v.dir || '')}" placeholder="~/code/example.com" autocomplete="off" spellcheck="false"></label>
      <label class="st-f">用的模板<select id="cnTpl">${tpl}</select></label>
      <label class="st-f">时区（可不填）<input id="cnTz" value="${esc(v.timezone || '')}" placeholder="比如 ${esc(cnZone())}" autocomplete="off" spellcheck="false"></label>
    </div>
    <div class="st-row"><button type="button" class="btn small primary" data-cn-site-save>${s ? '存好' : '加上这个站'}</button>${s ? '<button type="button" class="btn small" data-cn-site-cancel>不改了</button>' : ''}<span class="st-test" id="cnSiteMsg"></span></div>
  </div>`;
}

function cnSitesCard(c, demo) {
  const editing = CN.edit ? c.sites.find((s) => s.domain === CN.edit) : null;
  const list = c.sites.length
    ? `<div class="cn-sites">${c.sites.map((s) => cnSiteRow(s, c.writable)).join('')}</div>`
    : '<p class="st-hint">还没有站。先加一个，下面几项都按这里的站去读数据。</p>';
  let body;
  if (c.writable) body = `${list}${cnSiteForm(editing)}<p class="st-hint">存在 <code>${esc(c.file)}</code>。时区要和 Plausible 里这个站设的一样，它决定哪天算“今天”。</p>`;
  else if (c.from === 'legacy') body = `${list}<p class="st-hint">站点档案用的是这台电脑原来就有的 <code>${esc(c.file)}</code>，这里只看不改。要加站，用编辑器打开它，照 docs/manual.md 的“站点档案”写一条。</p>`;
  else body = `${list}<p class="st-hint">${demo ? '示例里的站是编的，不能改。' : `站点档案是用环境变量 JOT_SITES 指定的（<code>${esc(c.file)}</code>），这里只看不改。`}</p>`;
  return `<section class="st-card cn-card" id="cn-sites">
    ${cnHead('sites', '站点', c.status)}
    <p class="st-sub">你有哪些网站。总览、审查和下面几项数据都按这张名单走：域名一定要填，别的可以先空着。</p>
    ${body}
  </section>`;
}

// 页面上刚试过的结果优先；重新打开页面时，显示上次没通的原因
function cnResultOf(src, c) {
  if (CN.results[src]) return CN.results[src];
  const t = c?.test;
  if (!t || t.ok !== false) return null;
  const when = cnAgo(t.at);
  return { ok: false, error: `${when ? `${when}试过一次：` : ''}${t.error || '没通'}` };
}

// ---------- 2. Plausible ----------

function cnPlausibleResult(r) {
  if (!r) return '';
  if (r.loading) return '<div class="cn-result">正在查每个站昨天的访客…</div>';
  const head = r.ok ? '<span class="st-ok">通了</span>' : '<span class="cn-bad">没通</span>';
  const rows = (r.sites || []).map((s) => `<tr><td>${esc(s.domain)}</td><td>${s.error ? `<span class="cn-err-t">${esc(s.error)}</span>` : `昨天（${esc(s.date || '')}）<b>${Number(s.visitors ?? 0).toLocaleString()}</b> 个访客`}</td></tr>`).join('');
  return `<div class="cn-result">${head} ${r.error ? esc(r.error) : '读到了这些：'}
    ${rows ? `<table class="cn-table"><tbody>${rows}</tbody></table>` : ''}
    ${r.more ? `<p class="st-hint">还有 ${r.more} 个站没列出来。</p>` : ''}
    ${r.unlisted?.length ? `<p class="st-hint">站点档案里有、取数脚本里没有的：${r.unlisted.map(esc).join('、')}</p>` : ''}</div>`;
}

function cnPlausibleCard(c, demo) {
  const open = c.status !== 'on';
  const steps = cnSteps('怎么拿密钥', [
    `登录 Plausible（${cnLink('https://plausible.io/login', 'plausible.io')}；自己搭的就打开自己的地址）`,
    '点右上角的账号名 → <b>Account settings</b>（账号设置）',
    '左边点 <b>API Keys</b> → <b>New API Key</b>',
    '类型选 <b>Stats API</b>，起个名字，点 <b>Create API Key</b>',
    '复制那串密钥（只显示这一次），粘贴到下面',
    '自己搭的 Plausible：把下面的“地址”改成自己的（要 https）',
  ], open, `Plausible 里每个站的名字要和上面站点的域名一样。说明见 ${cnLink('https://plausible.io/docs/stats-api', 'Plausible Stats API')}。`);
  let body;
  if (c.readonly) body = cnLegacy(c, '访客统计');
  else {
    const ph = c.key_tail ? `已填，末尾 ${c.key_tail}（不改就留空）` : '粘贴 Stats API Key';
    body = `${steps}
      <div class="cn-grid">
        <label class="st-f">地址<input id="cnPlHost" value="${esc(c.host || 'https://plausible.io')}" placeholder="https://plausible.io" autocomplete="off" spellcheck="false"${demo ? ' disabled' : ''}></label>
        <label class="st-f">密钥<input id="cnPlKey" type="password" placeholder="${esc(ph)}" autocomplete="off" spellcheck="false"${demo ? ' disabled' : ''}></label>
      </div>
      ${c.broken ? `<p class="st-hint"><b>${esc(c.broken)}</b></p>` : ''}`;
  }
  return `<section class="st-card cn-card" id="cn-plausible">
    ${cnHead('plausible', 'Plausible 访客', c.status, { readonly: c.readonly })}
    <p class="st-sub">接上以后“流量”页能看每个站每天多少人来、从哪来、看了哪些页。只读，查不到任何一个访客是谁。</p>
    ${body}
    ${cnButtons('plausible', c, demo, '存好，试一下')}
    <div id="cnResult-plausible">${cnPlausibleResult(cnResultOf('plausible', c))}</div>
  </section>`;
}

/** 存、试、删三个按钮 */
function cnButtons(src, c, demo, saveLabel) {
  const busy = CN.busy.has(src);
  const save = c.readonly || src === 'gsc' ? '' : `<button type="button" class="btn small primary" data-cn-save="${src}"${demo || busy ? ' disabled' : ''}>${esc(saveLabel)}</button>`;
  const test = `<button type="button" class="btn small" data-cn-test="${src}"${busy || (!c.readonly && !c.configured) ? ' disabled' : ''}>试一下</button>`;
  const forget = !c.readonly && c.configured && !demo ? `<button type="button" class="btn small danger" data-cn-forget="${src}">删掉存着的密钥</button>` : '';
  return `<div class="st-row cn-btns">${save}${test}${forget}<span class="st-test" id="cnMsg-${src}"></span></div>`;
}

// ---------- 3. Google 搜索 ----------

const CN_GSC_STATE = { ok: '能读', unverified: '资源在 Search Console 里还没验证', none: '读不到' };

function cnGscResult(r, email) {
  if (!r) return '';
  if (r.loading) return '<div class="cn-result">正在问 Google 这个账号能读哪些网站…</div>';
  const head = r.ok ? '<span class="st-ok">通了</span>' : '<span class="cn-bad">没通</span>';
  if (r.archive) return `<div class="cn-result">${head} ${r.error ? esc(r.error) : `归档里有 ${r.archive.sites} 个站的数据${r.archive.updated_at ? `，${esc(cnAgo(r.archive.updated_at))}更新的` : ''}`}</div>`;
  const mail = r.client_email || email || '';
  const sites = (r.sites || []).map((s) => `<tr><td>${esc(s.domain)}</td><td>${s.state === 'ok'
    ? `<span class="st-ok">${CN_GSC_STATE.ok}</span> <code>${esc(s.siteUrl)}</code>`
    : s.state === 'unverified'
      ? `<span class="cn-err-t">${CN_GSC_STATE.unverified}</span>`
      : `<span class="cn-err-t">读不到</span>：在 Search Console 里把 <code>${esc(mail)}</code> 加成受限用户`}</td></tr>`).join('');
  const extra = (r.properties || []).filter((p) => !p.registered);
  return `<div class="cn-result">${head} ${r.error ? esc(r.error) : '读到了这些：'}
    ${sites ? `<table class="cn-table"><tbody>${sites}</tbody></table>` : ''}
    ${extra.length ? `<p class="st-hint">这个账号还能读、站点名单里没有的：${extra.map((p) => esc(p.siteUrl)).join('、')}</p>` : ''}
    ${r.filled ? `<p class="st-hint">已把 ${r.filled} 个站的 GSC 资源写进站点档案。</p>` : ''}</div>`;
}

function cnSync(src, c, node) {
  if (CN.data?.demo) {
    const a = c.archive;
    return `<p class="st-hint cn-sync">${a?.available ? `示例归档里有 ${a.sites} 个站的数据。` : ''}示例里不同步。</p>`;
  }
  if (c.from === 'legacy') {
    const a = c.archive;
    return `<p class="st-hint cn-sync">${a?.available ? `归档里有 ${a.sites} 个站的数据${a.updated_at ? `，${esc(cnAgo(a.updated_at))}更新的` : ''}。` : ''}这个归档由原来的脚本自己更新。</p>`;
  }
  if (!node.sqlite) return `<p class="st-hint cn-sync"><b>这台电脑的 Node 是 ${esc(node.version)}，没有 node:sqlite，存不了归档。要装 Node 22.13 以上。</b></p>`;
  if (!c.configured && c.from === 'own') return '';
  const s = c.sync || {};
  let line;
  if (s.running) line = s.first ? `正在同步… 第一次要往回补 ${src === 'gsc' ? '16 个月' : '几个月'}，要几分钟` : '正在同步…';
  else if (s.finishedAt) {
    const what = s.ok
      ? `上次同步 ${cnAgo(s.finishedAt)} · ${s.sites ?? 0} 个站${s.skipped ? '（另一个同步正在跑，这次跳过了）' : ''}`
      : `上次同步 ${cnAgo(s.finishedAt)}，<b>出错了</b>：${esc(s.error || '')}`;
    line = what;
  } else line = `还没同步过。${src === 'gsc' ? '第一次要往回补 16 个月，几分钟' : '第一次把 Bing 给的几个月都拉下来，一两分钟'}。`;
  const missing = s.missing?.length ? `<br>${src === 'gsc' ? 'GSC 读不到、没拉的' : 'Bing 里没有或没验证、没拉的'}：${s.missing.map(esc).join('、')}` : '';
  const auto = s.auto ? `jr-agent 开着时${esc(s.every)}自动拉一次。` : '';
  const btn = c.can_sync ? `<button type="button" class="btn small" data-cn-sync="${src}"${s.running ? ' disabled' : ''}>现在同步</button>` : '';
  return `<div class="st-row cn-sync" id="cnSync-${src}">${btn}<span class="st-hint">${line}${missing}${line && auto ? '<br>' : ''}${auto}</span></div>`;
}

function cnGscCard(c, demo, node) {
  const open = c.status !== 'on';
  const steps = cnSteps('怎么拿密钥（第一次大概 10 分钟）', [
    `打开 ${cnLink('https://console.cloud.google.com/', 'Google Cloud Console')}，新建一个项目（名字随便起）`,
    `<b>API 和服务</b> → <b>库</b>，搜 “Google Search Console API”，点<b>启用</b>（${cnLink('https://console.cloud.google.com/apis/library/searchconsole.googleapis.com', '直接打开')}）`,
    `<b>IAM 和管理</b> → <b>服务账号</b> → <b>创建服务账号</b>（${cnLink('https://console.cloud.google.com/iam-admin/serviceaccounts', '直接打开')}）：起个名字，角色不用选，直接完成`,
    '点开刚建的服务账号 → <b>密钥</b> → <b>添加密钥</b> → <b>创建新密钥</b> → 选 <b>JSON</b>，会下载一个 .json 文件',
    '在下面点“选 JSON 文件”，选刚下载的那个',
    `打开 ${cnLink('https://search.google.com/search-console', 'Search Console')} → <b>设置</b> → <b>用户和权限</b> → <b>添加用户</b>，粘贴服务账号的邮箱（上传后下面会显示），权限选 <b>受限</b>。每个网站都要加一次`,
  ], open, '第 4 步要是提示“不允许创建服务账号密钥”：2024 年 5 月以后建的 Google Cloud 组织默认关着这项，要组织管理员在“组织政策”里放开 iam.disableServiceAccountKeyCreation，或者用个人 Google 账号建项目。');
  let body;
  if (c.readonly) body = cnLegacy(c, 'GSC 归档');
  else {
    const who = c.client_email
      ? `<div class="cn-who">服务账号 <code>${esc(c.client_email)}</code><button type="button" class="btn small" data-cn-copy="${esc(c.client_email)}">复制邮箱</button>${c.project_id ? `<small>项目 ${esc(c.project_id)}</small>` : ''}</div>`
      : '';
    body = `${steps}${who}${c.broken ? `<p class="st-hint"><b>存的密钥读不出来：${esc(c.broken)}</b></p>` : ''}
      <div class="st-row"><label class="btn small${c.configured ? '' : ' primary'} cn-file${demo ? ' disabled' : ''}">${c.configured ? '换一个 JSON 文件' : '选 JSON 文件'}<input type="file" accept=".json,application/json" data-cn-file="gsc"${demo ? ' disabled' : ''}></label>
      <span class="st-hint">只存在这台电脑上，私钥不会再显示。</span></div>`;
  }
  return `<section class="st-card cn-card" id="cn-gsc">
    ${cnHead('gsc', 'Google 搜索（GSC）', c.status, { readonly: c.readonly })}
    <p class="st-sub">接上以后“搜索”页能看每个站在 Google 的点击、展示、排名和搜索词。按天存在这台电脑上：Google 只留 16 个月，存下来就一直在。只读权限。</p>
    ${body}
    ${cnButtons('gsc', c, demo, '')}
    ${cnSync('gsc', c, node)}
    <div id="cnResult-gsc">${cnGscResult(cnResultOf('gsc', c), c.client_email)}</div>
  </section>`;
}

// ---------- 4. Bing ----------

function cnBingResult(r) {
  if (!r) return '';
  if (r.loading) return '<div class="cn-result">正在问 Bing 有哪些站…</div>';
  const head = r.ok ? '<span class="st-ok">通了</span>' : '<span class="cn-bad">没通</span>';
  if (r.archive) return `<div class="cn-result">${head} ${r.error ? esc(r.error) : `归档里有 ${r.archive.sites} 个站的数据${r.archive.updated_at ? `，${esc(cnAgo(r.archive.updated_at))}更新的` : ''}`}</div>`;
  const sites = (r.sites || []).map((s) => `<tr><td>${esc(s.domain)}</td><td>${s.state === 'ok'
    ? `<span class="st-ok">已验证</span> <code>${esc(s.url)}</code>`
    : s.state === 'unverified'
      ? '<span class="cn-err-t">在 Bing 里还没验证</span>'
      : '<span class="cn-err-t">Bing 里没有这个站</span>：在 Bing Webmaster Tools 里添加并验证'}</td></tr>`).join('');
  const extra = (r.bing || []).filter((s) => !s.registered);
  return `<div class="cn-result">${head} ${r.error ? esc(r.error) : '读到了这些：'}
    ${sites ? `<table class="cn-table"><tbody>${sites}</tbody></table>` : ''}
    ${extra.length ? `<p class="st-hint">Bing 里还有、站点名单里没有的：${extra.map((s) => esc(s.url)).join('、')}</p>` : ''}</div>`;
}

function cnBingCard(c, demo, node) {
  const open = c.status !== 'on';
  const steps = cnSteps('怎么拿 API Key', [
    `打开 ${cnLink('https://www.bing.com/webmasters', 'Bing Webmaster Tools')} 登录`,
    '确认网站都已经添加并验证（可以从 Google Search Console 一键导入）',
    '右上角的齿轮（<b>设置</b>）→ <b>API 访问</b>（API Access）',
    '点 <b>API Key</b> → <b>生成</b>（Generate API Key），复制',
    '粘贴到下面。一个账号只有一把 Key，重新生成以后旧的就不能用了',
  ], open);
  let body;
  if (c.readonly) body = cnLegacy(c, 'Bing 归档');
  else {
    const ph = c.key_tail ? `已填，末尾 ${c.key_tail}（不改就留空）` : '粘贴 API Key';
    body = `${steps}<label class="st-f">API Key<input id="cnBingKey" type="password" placeholder="${esc(ph)}" autocomplete="off" spellcheck="false"${demo ? ' disabled' : ''}></label>`;
  }
  return `<section class="st-card cn-card" id="cn-bing">
    ${cnHead('bing', 'Bing 搜索', c.status, { readonly: c.readonly })}
    <p class="st-sub">接上以后能看每个站在 Bing 的点击、展示，关键词和网页按周。存在这台电脑上，Bing 只给最近几个月。</p>
    ${body}
    ${cnButtons('bing', c, demo, '存好，试一下')}
    ${cnSync('bing', c, node)}
    <div id="cnResult-bing">${cnBingResult(cnResultOf('bing', c))}</div>
  </section>`;
}

function cnLaterCard() {
  const items = [
  ];
  if (!items.length) return ''; // 都接上了，这张不显示
  return `<section class="st-card cn-card cn-later">
    <div class="cn-head"><h2>下个版本</h2></div>
    ${items.map(([n, d]) => `<div class="cn-later-row"><b>${esc(n)}</b><span>${esc(d)}</span><span class="cn-chip">下个版本</span></div>`).join('')}
    <p class="st-hint">现在就要接的话，照 docs/manual.md 里“哪些页要接数据”自己接。</p>
  </section>`;
}

// ---------- 整页 ----------

async function renderConnect(q) {
  state.route = { name: 'connect' };
  setTab('settings');
  const d = await api('/api/connect');
  CN.data = d;
  cnPaint();
  const to = q?.get?.('to');
  const id = { registry: 'sites', sites: 'sites', plausible: 'plausible', gsc: 'gsc', bing: 'bing', mail: 'mail', ga4: 'ga4', db: 'db' }[to];
  if (id) document.getElementById(`cn-${id}`)?.scrollIntoView({ block: 'start' });
}

function cnPaint() {
  const d = CN.data;
  if (!d) return;
  // 正在填的字不丢：重画前记下来，画完放回去
  const keep = Object.fromEntries(['cnDomain', 'cnProject', 'cnDir', 'cnTpl', 'cnTz', 'cnPlHost', 'cnPlKey', 'cnBingKey', 'cnDbTables', 'cnDbStats', 'cnDbSiteId', 'cnDbPw', 'cnDbUrl']
    .map((id) => [id, document.getElementById(id)]).filter(([, el]) => el && el.dataset.touched).map(([id, el]) => [id, el.value]));
  view.innerHTML = `<div class="st cn">
    <div class="page-head"><div class="ph-title"><h1>接数据</h1></div>
      <p class="lede">把网站的数据接进来，一项一项来：照着步骤拿到密钥，填好点“试一下”，马上告诉你读到了什么。密钥只存在这台电脑的 <code>data/connect/</code> 里，只有你能读，存进去就不再显示。</p></div>
    ${d.demo ? '<div class="warn-box">这是示例：站点和数据都是编的，这一页只能看，不能存密钥和站点。</div>' : ''}
    ${cnSitesCard(d.sites, d.demo)}
    ${cnPlausibleCard(d.plausible, d.demo)}
    ${cnGscCard(d.gsc, d.demo, d.node)}
    ${cnBingCard(d.bing, d.demo, d.node)}
    ${cnGa4Card(d.ga4, d.demo)}
    ${cnDbCard(d.db, d.demo)}
    ${d.mail ? cmCard(d.mail, d) : ''}
    ${cnLaterCard()}
  </div>`;
  for (const [id, v] of Object.entries(keep)) {
    const el = document.getElementById(id);
    if (el) {
      el.value = v;
      el.dataset.touched = '1';
    }
  }
  cnPollIfRunning();
}

/** 同步在跑时隔一会儿再看一眼（页面通知断了也能更新） */
function cnPollIfRunning() {
  clearTimeout(CN.poll);
  const d = CN.data;
  if (!d || !(d.gsc.sync?.running || d.bing.sync?.running || d.mail?.sync?.running)) return;
  CN.poll = setTimeout(async () => {
    if (state.route?.name !== 'connect') return;
    try {
      CN.data = await api('/api/connect');
      cnPaint();
    } catch {}
  }, 8000);
}

/** 服务端说同步开始了、结束了 */
async function cnOnEvent() {
  if (state.route?.name !== 'connect') return;
  try {
    CN.data = await api('/api/connect');
    cnPaint();
  } catch {}
}

function cnSiteBody() {
  return {
    domain: $('#cnDomain').value,
    project: $('#cnProject').value,
    dir: $('#cnDir').value,
    template: $('#cnTpl').value,
    timezone: $('#cnTz').value,
  };
}

async function cnTest(src) {
  CN.busy.add(src);
  CN.results[src] = { loading: true };
  cnPaint();
  try {
    const r = await api(`/api/connect/${src}/test`, { method: 'POST', body: {} });
    CN.results[src] = r.result;
    CN.data = r.status;
  } catch (err) {
    CN.results[src] = { ok: false, error: err.message };
  } finally {
    CN.busy.delete(src);
  }
  cnPaint();
  // 新接上的站点，侧栏可能要多出几页
  refreshSide().catch(() => {});
}

async function cnSave(src) {
  const msg = $(`#cnMsg-${src}`);
  let body;
  if (src === 'plausible') body = { host: $('#cnPlHost').value, api_key: $('#cnPlKey').value };
  else if (src === 'bing') body = { api_key: $('#cnBingKey').value };
  CN.busy.add(src);
  if (msg) msg.textContent = '正在存…';
  try {
    const r = await api(`/api/connect/${src}`, { method: 'POST', body });
    CN.data = r.status;
    for (const id of ['cnPlKey', 'cnBingKey']) {
      const el = document.getElementById(id);
      if (el) {
        el.value = '';
        delete el.dataset.touched;
      }
    }
  } catch (err) {
    CN.busy.delete(src);
    if (msg) msg.innerHTML = `<span class="cn-bad">没存上</span> ${esc(err.message)}`;
    return;
  }
  CN.busy.delete(src);
  await cnTest(src);
}

document.addEventListener('input', (ev) => {
  if (ev.target.closest?.('.cn') && ev.target.id) ev.target.dataset.touched = '1';
});

document.addEventListener('change', async (ev) => {
  const f = ev.target.closest?.('.cn [data-cn-file]');
  if (!f) return;
  const file = f.files?.[0];
  f.value = '';
  if (!file) return;
  const msg = $('#cnMsg-gsc');
  if (file.size > 20_000) {
    if (msg) msg.innerHTML = '<span class="cn-bad">没存上</span> 这个文件太大了，不像服务账号的 JSON 密钥';
    return;
  }
  if (msg) msg.textContent = '正在存…';
  try {
    const r = await api('/api/connect/gsc', { method: 'POST', body: { json: await file.text() } });
    CN.data = r.status;
  } catch (err) {
    if (msg) msg.innerHTML = `<span class="cn-bad">没存上</span> ${esc(err.message)}`;
    return;
  }
  await cnTest('gsc');
});

document.addEventListener('click', async (ev) => {
  const t = ev.target.closest?.('.cn [data-cn-save], .cn [data-cn-test], .cn [data-cn-forget], .cn [data-cn-sync], .cn [data-cn-copy], .cn [data-cn-edit], .cn [data-cn-del], .cn [data-cn-site-save], .cn [data-cn-site-cancel]');
  if (!t || t.disabled) return;
  const ds = t.dataset;
  if (ds.cnSave) return cnSave(ds.cnSave);
  if (ds.cnTest) return cnTest(ds.cnTest);
  if (ds.cnCopy) {
    try {
      await navigator.clipboard.writeText(ds.cnCopy);
      toast('邮箱复制好了，去 Search Console 粘贴');
    } catch {
      toast(ds.cnCopy);
    }
    return;
  }
  if (ds.cnForget) {
    if (!confirm('删掉存着的密钥？已经存下来的归档不删。')) return;
    try {
      const r = await api(`/api/connect/${ds.cnForget}`, { method: 'DELETE' });
      CN.data = r.status;
      delete CN.results[ds.cnForget];
      cnPaint();
      toast('删掉了');
      refreshSide().catch(() => {});
    } catch (err) {
      toast(err.message);
    }
    return;
  }
  if (ds.cnSync) {
    t.disabled = true;
    try {
      const r = await api(`/api/connect/${ds.cnSync}/sync`, { method: 'POST', body: {} });
      CN.data = r.status;
      cnPaint();
    } catch (err) {
      toast(err.message);
      t.disabled = false;
    }
    return;
  }
  if (ds.cnEdit) {
    CN.edit = ds.cnEdit;
    for (const id of ['cnDomain', 'cnProject', 'cnDir', 'cnTpl', 'cnTz']) delete document.getElementById(id)?.dataset.touched;
    cnPaint();
    document.getElementById('cnSiteForm')?.scrollIntoView({ block: 'center' });
    return;
  }
  if ('cnSiteCancel' in ds) {
    CN.edit = null;
    for (const id of ['cnDomain', 'cnProject', 'cnDir', 'cnTpl', 'cnTz']) delete document.getElementById(id)?.dataset.touched;
    cnPaint();
    return;
  }
  if (ds.cnDel) {
    if (!confirm(`从站点名单里删掉 ${ds.cnDel}？已经存下来的数据不删。`)) return;
    try {
      const r = await api(`/api/connect/site?domain=${encodeURIComponent(ds.cnDel)}`, { method: 'DELETE' });
      CN.data = r.status;
      if (CN.edit === ds.cnDel) CN.edit = null;
      cnPaint();
      refreshSide().catch(() => {});
    } catch (err) {
      toast(err.message);
    }
    return;
  }
  if ('cnSiteSave' in ds) {
    const msg = $('#cnSiteMsg');
    t.disabled = true;
    try {
      const r = await api('/api/connect/site', { method: 'POST', body: { site: cnSiteBody(), orig: CN.edit } });
      CN.data = r.status;
      CN.edit = null;
      for (const id of ['cnDomain', 'cnProject', 'cnDir', 'cnTpl', 'cnTz']) delete document.getElementById(id)?.dataset.touched;
      cnPaint();
      toast(r.warnings?.length ? r.warnings[0] : `存好了：${r.site?.domain || ''}`);
      refreshSide().catch(() => {});
    } catch (err) {
      t.disabled = false;
      if (msg) msg.innerHTML = `<span class="cn-bad">没存上</span> ${esc(err.message)}`;
    }
  }
});
