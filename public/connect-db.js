// 接数据页的两张卡片：GA4、业务库（各站 Supabase 里的注册、付费、生成、订单）。整页的画法、试一下在 connect.js；
// 接口见 src/connect-db.mjs。业务库的密码只进不出：页面上只看得到 用户名@主机 和密码末尾 4 位。
// 要在 Supabase 里执行的 SQL 从 /api/connect/sql/<文件名> 拿（服务端按站填好占位），密码在这里填进 create role 那一行再复制。

const CN_DB_TPL = [['shipany', 'ShipAny'], ['mksaas', 'MkSaaS']];
const CN_DB_PARTS = { stats: '统计', sources: '注册来源', orders: '订单', people: '新注册和下单没付', works: '作品', fails: '失败原因' };
const CN_DB_PARTS_OF = { shipany: ['stats', 'sources', 'orders', 'people', 'works', 'fails'], mksaas: ['stats', 'works', 'fails'] };
const CN_PW_HOLDER = '<在这里换成你的密码>';
// CN.dbPick：表单里选的站；CN.dbTpl：手动换的模板；CN.dbEdit：正在改的已接的站；CN.dbView：正在看的那份 SQL
Object.assign(CN, { dbPick: null, dbTpl: null, dbEdit: null, dbView: null, dbViewText: '' });

const cnStatsFor = (domain) => `stats_${String(domain || '').split('.')[0].toLowerCase().replace(/[^a-z0-9_]/g, '_')}`.slice(0, 63);
const cnVal = (id) => document.getElementById(id)?.value?.trim() ?? '';

// ---------- GA4 ----------

function cnGa4Result(r) {
  if (!r) return '';
  if (r.loading) return '<div class="cn-result">正在问 Google 这个账号能读哪些 GA4 媒体资源…</div>';
  const head = r.ok ? '<span class="st-ok">通了</span>' : '<span class="cn-bad">没通</span>';
  const props = r.properties || [];
  const line = (p) => (p.error
    ? `<span class="cn-err-t">读不到数据</span>：${esc(p.error)}`
    : `媒体资源「${esc(p.name)}」<small class="cn-sub">p${esc(p.property)}</small>${p.users !== undefined ? ` · 昨天 <b>${Number(p.users).toLocaleString()}</b> 个活跃用户` : ''}`);
  const rows = props.filter((p) => p.registered).map((p) => `<tr><td>${esc(p.site)}</td><td>${line(p)}</td></tr>`).join('');
  const extra = props.filter((p) => !p.registered);
  return `<div class="cn-result">${head} ${r.error ? esc(r.error) : '读到了这些：'}
    ${rows ? `<table class="cn-table"><tbody>${rows}</tbody></table>` : ''}
    ${extra.length ? `<p class="st-hint">GA4 里还有、站点名单里没有的：${extra.map((p) => `${esc(p.name)}${p.domains?.length ? `（${esc(p.domains[0])}）` : ''}`).join('、')}</p>` : ''}
    ${r.more ? `<p class="st-hint">还有 ${r.more} 个媒体资源没列出来。</p>` : ''}
    ${r.missing?.length ? `<p class="st-hint">站点名单里有、GA4 读不到的：${r.missing.map(esc).join('、')}。要看的话，在它的 GA4 里把服务账号加成查看者，数据流的网址要是这个域名；没装 GA4 的站不用管。</p>` : ''}</div>`;
}

function cnGa4Card(c, demo) {
  if (!c) return '';
  const project = c.project_id ? `?project=${encodeURIComponent(c.project_id)}` : '';
  const mail = c.client_email ? `<code>${esc(c.client_email)}</code>` : '服务账号的邮箱（在上面 Google 搜索那一步能看到）';
  const steps = cnSteps('怎么接（5 分钟）', [
    `在 Google 搜索用的那个 Google Cloud 项目里启用两个 API：${cnLink(`https://console.cloud.google.com/apis/library/analyticsadmin.googleapis.com${project}`, 'Google Analytics Admin API')}、${cnLink(`https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com${project}`, 'Google Analytics Data API')}，打开各点一下<b>启用</b>`,
    `打开 ${cnLink('https://analytics.google.com/', 'GA4')} → 左下角齿轮 <b>管理</b> → “账号”那一栏的 <b>账号访问权限管理</b> → 右上角 <b>+</b> → <b>添加用户</b>`,
    `粘贴 ${mail}，角色选 <b>查看者</b>，“通过电子邮件通知新用户”不用勾，点<b>添加</b>。有几个 GA4 账号就加几次：加在账号上，下面的媒体资源都能读`,
    '点“试一下”。刚加的权限有时要过几分钟才生效',
  ], c.status !== 'on', '站点对得上，靠的是 GA4 数据流里填的网址：要和上面站点的域名一样（带不带 www 都行）。');
  let body;
  if (c.readonly) body = demo ? '<p class="st-hint">示例里没接 GA4，这一页只能看。</p>' : cnLegacy(c, 'GA4 取数');
  else if (!c.configured) body = `<p class="st-hint"><b>先在上面 Google 搜索那一步上传服务账号的 JSON，GA4 用同一个。</b></p>${steps}`;
  else body = `${steps}<div class="cn-who">服务账号 <code>${esc(c.client_email)}</code><button type="button" class="btn small" data-cn-ga4-copy="${esc(c.client_email)}">复制邮箱</button>${c.project_id ? `<small>项目 ${esc(c.project_id)}</small>` : ''}</div>`;
  const busy = CN.busy.has('ga4');
  const canTest = c.readonly ? c.status !== 'off' : c.configured;
  return `<section class="st-card cn-card" id="cn-ga4">
    ${cnHead('ga4', 'GA4（谷歌分析）', c.status, { readonly: c.readonly })}
    <p class="st-sub">接上以后“GA4”页能看每个站的活跃用户、从哪来、看了哪些页、现在有几个人在线（站上要装了 GA4）。只读，用的是 Google 搜索那一步的同一个服务账号，不用再填密钥。</p>
    ${body}
    <div class="st-row cn-btns"><button type="button" class="btn small${c.readonly || c.status === 'on' ? '' : ' primary'}" data-cn-test="ga4"${busy || !canTest ? ' disabled' : ''}>试一下</button><span class="st-test" id="cnMsg-ga4"></span></div>
    <div id="cnResult-ga4">${cnGa4Result(cnResultOf('ga4', c))}</div>
  </section>`;
}

// ---------- 业务库 ----------

function cnDbDayLine(y) {
  if (!y) return '还没有数';
  return `昨天（${esc(y.day)}，按 UTC 分天）注册 <b>${Number(y.signups).toLocaleString()}</b> 人、付费 <b>${Number(y.paid_payments).toLocaleString()}</b> 单、生成 <b>${Number(y.generations).toLocaleString()}</b> 次`;
}

function cnDbParts(s) {
  if (!s.parts) return '';
  const keys = CN_DB_PARTS_OF[s.template] || CN_DB_PARTS_OF.mksaas;
  const on = keys.filter((k) => s.parts[k]).map((k) => CN_DB_PARTS[k]);
  const off = keys.filter((k) => !s.parts[k]).map((k) => CN_DB_PARTS[k]);
  return `<br><small class="cn-sub">装了：${on.join('、') || '无'}${off.length ? `；没装：${off.join('、')}` : ''}</small>`;
}

function cnDbResult(r) {
  if (!r) return '';
  if (r.loading) return '<div class="cn-result">正在用只读账号连每个站的库…</div>';
  const bad = (r.sites || []).filter((s) => !s.ok).length;
  const good = (r.sites || []).length - bad;
  const head = r.ok && bad ? `<span class="st-ok">通了 ${good} 个</span> <span class="cn-bad">没通 ${bad} 个</span>` : r.ok ? '<span class="st-ok">通了</span>' : '<span class="cn-bad">没通</span>';
  const rows = (r.sites || []).map((s) => `<tr><td>${esc(s.domain)}</td><td>${s.ok
    ? `${cnDbDayLine(s.yesterday)}${cnDbParts(s)}`
    : `<span class="cn-err-t">没连上</span>：${esc(s.error || '')}${s.detail ? `<br><small class="cn-sub">库返回的原话：${esc(s.detail)}</small>` : ''}`}</td></tr>`).join('');
  return `<div class="cn-result">${head} ${r.ok ? '读到了这些：' : r.sites?.length > 1 ? '一个站都没连上：' : ''}
    ${rows ? `<table class="cn-table"><tbody>${rows}</tbody></table>` : r.error ? esc(r.error) : ''}
    ${r.more ? `<p class="st-hint">还有 ${r.more} 个站没列出来。</p>` : ''}
    ${r.missing?.length ? `<p class="st-hint">站点名单里还没接业务库的：${r.missing.map(esc).join('、')}</p>` : ''}</div>`;
}

function cnDbRow(s) {
  const t = s.test;
  const last = t ? (t.ok ? `<span class="st-ok">上次试：通了</span> ${esc(cnAgo(t.at))}` : `<span class="cn-err-t">上次试没通</span>：${esc(t.error || '')}`) : '还没试过';
  const pw = s.pw_tail ? `密码末尾 ${esc(s.pw_tail)}` : s.has_password ? '密码已填' : '<span class="cn-err-t">还没填密码</span>';
  return `<div class="cn-site">
    <div class="cn-site-main"><b>${esc(s.domain)}</b>
      <small>${s.template === 'shipany' ? `ShipAny · 统计函数在 ${esc(s.schema)}` : 'MkSaaS'} · <code>${esc(s.user)}@${esc(s.host)}:${esc(s.port)}</code> · ${pw}</small>
      <small>${last}</small></div>
    <span class="cn-site-act"><button type="button" class="btn small" data-cn-db-edit="${esc(s.domain)}">改</button><button type="button" class="btn small danger" data-cn-db-del="${esc(s.domain)}">删</button></span>
  </div>`;
}

/** 表单现在对着哪个站、什么模板、填了什么（没动过的用默认） */
function cnDbForm(c) {
  const choices = c.choices || [];
  const done = new Set((c.sites || []).map((s) => s.domain));
  const pick = choices.find((x) => x.domain === CN.dbPick) || choices.find((x) => x.status !== 'paused' && !done.has(x.domain)) || choices[0] || null;
  const saved = pick ? (c.sites || []).find((s) => s.domain === pick.domain) : null;
  const regTpl = pick && ['shipany', 'mksaas'].includes(pick.template) ? pick.template : '';
  const template = CN.dbTpl || saved?.template || regTpl || 'shipany';
  return { pick, saved, template, regOther: pick?.template === 'other' };
}

function cnDbSqlRows(c, template) {
  const list = c.sql?.[template] || [];
  return `<div class="cn-sql">${list.map((x) => `<div class="cn-sql-row${x.required ? ' req' : ''}">
      <div class="cn-sql-main"><b>${esc(x.title)}</b><span>${esc(x.what)}</span>${x.people ? '<span class="cn-sql-tag">带客户名字和邮箱</span>' : ''}</div>
      <span class="cn-site-act"><button type="button" class="btn small${x.required ? ' primary' : ''}" data-cn-db-copy="${esc(x.file)}">复制</button><button type="button" class="btn small" data-cn-db-view="${esc(x.file)}">${CN.dbView === x.file ? '收起' : '看一眼'}</button></span>
    </div>${CN.dbView === x.file ? `<pre class="cn-sql-pre">${esc(CN.dbViewText || '正在拿…')}</pre>` : ''}`).join('')}</div>`;
}

function cnDbCard(c, demo) {
  if (!c) return '';
  const head = `${cnHead('db', '业务库（注册、付费、生成、订单）', c.status, { readonly: c.readonly })}
    <p class="st-sub">接上以后数据页能看每个站每天注册、付费、生成多少，订单页、用户页、作品页也从这里读。用的是在 Supabase 里另建的只读账号 stats_reader，不用给管理员密码。</p>`;
  const result = `<div id="cnResult-db">${cnDbResult(cnResultOf('db', c))}</div>`;
  const busy = CN.busy.has('db');
  if (c.readonly) {
    return `<section class="st-card cn-card" id="cn-db">${head}
      ${demo ? '<p class="st-hint">示例里的注册、付费、订单都是编好的，这一页只能看。</p>' : cnLegacy(c, '业务数据')}
      <div class="st-row cn-btns"><button type="button" class="btn small" data-cn-test="db"${busy || c.status === 'off' ? ' disabled' : ''}>试一下</button><span class="st-test" id="cnMsg-db"></span></div>
      ${result}</section>`;
  }
  const choices = c.choices || [];
  if (!choices.length) {
    return `<section class="st-card cn-card" id="cn-db">${head}<p class="st-hint">先在上面的“站点”里加一个站，再回来接它的库。</p></section>`;
  }
  const f = cnDbForm(c);
  const editing = CN.dbEdit && f.saved && f.saved.domain === CN.dbEdit;
  const domain = f.pick.domain;
  const opts = choices.map((x) => `<option value="${esc(x.domain)}"${x.domain === domain ? ' selected' : ''}>${esc(x.domain)}${(c.sites || []).some((s) => s.domain === x.domain) ? '（已接）' : x.status === 'paused' ? '（暂停了）' : ''}</option>`).join('');
  const tpls = CN_DB_TPL.map(([k, n]) => `<option value="${k}"${f.template === k ? ' selected' : ''}>${n}</option>`).join('');
  const shipany = f.template === 'shipany';
  const pwPh = f.saved?.pw_tail ? `已填，末尾 ${f.saved.pw_tail}（不改就留空）` : f.saved ? '已填（不改就留空）' : '30 位左右的随机串';
  const urlPh = f.saved ? `不改就留空（现在是 ${f.saved.user}@${f.saved.host}）` : 'postgresql://postgres.xxxx:[YOUR-PASSWORD]@aws-0-….pooler.supabase.com:5432/postgres';
  const steps = cnSteps('怎么接（第一次大概 10 分钟）', [
    '在下面选好站和模板，填一个只读账号的密码（点“随便生成一个”就行，不用记）',
    `打开这个站的 ${cnLink('https://supabase.com/dashboard/project/_/sql/new', 'Supabase 项目')} → 左边 <b>SQL Editor</b> → <b>New query</b>`,
    '点下面“统计（必装）”的<b>复制</b>，粘贴进去，点 <b>Run</b>。复制出来的已经按这个站和密码填好了，不用改。最后一段自查显示 true、false 就对了',
    '还想看订单、作品这些的，同样复制下面对应那份，新开一个 query 执行一次。以后再装也行',
    '点项目顶上的 <b>Connect</b> → <b>Method</b> 选 <b>Session pooler</b> → 复制连接串，粘贴到下面。里面的 postgres 和 [YOUR-PASSWORD] 不用改：jr-agent 会换成只读的 stats_reader 和上面的密码，postgres 的密码不会存',
    '点“存好，试一下”',
  ], !c.configured, '同一个 Supabase 项目里的几个站共用一个 stats_reader：第一个站建好以后，同项目的站执行 SQL 不会改它的密码，密码那格留空就会用存过的。忘了密码可以在 SQL Editor 执行 <code>alter role stats_reader password \'新密码\';</code> 再回来填。');
  const ca = c.ca
    ? `已传：${esc(c.ca.name)}${c.ca.expires ? `，到 ${esc(c.ca.expires)}` : ''} <button type="button" class="btn small danger" data-cn-db-ca-del>删掉</button>`
    : '可以不传：连接本来就是加密的。想再核对连的确实是 Supabase，到 Supabase 的“Project Settings → Database → SSL Configuration”点“Download certificate”，传上来（所有项目一般是同一张，传一次就行）';
  return `<section class="st-card cn-card" id="cn-db">${head}
    ${c.sites?.length ? `<div class="cn-sites">${c.sites.map(cnDbRow).join('')}</div>` : ''}
    ${steps}
    <div class="cn-form" id="cnDbForm">
      <div class="cn-grid">
        <label class="st-f">哪个站<select id="cnDbSite">${opts}</select></label>
        <label class="st-f">用的模板<select id="cnDbTpl">${tpls}</select></label>
      </div>
      ${f.regOther && !CN.dbTpl ? '<p class="st-hint">站点名单里这个站写的是别的模板。现成的 SQL 只有 ShipAny 和 MkSaaS 两种，不是这两种的接不了。</p>' : ''}
      ${shipany ? `<div class="cn-grid">
        <label class="st-f">表在哪个 schema<input id="cnDbTables" value="${esc(f.saved?.tables || '')}" placeholder="public" autocomplete="off" spellcheck="false"></label>
        <label class="st-f">统计函数放在<input id="cnDbStats" value="${esc(f.saved?.schema || '')}" placeholder="${esc(cnStatsFor(domain))}" autocomplete="off" spellcheck="false"></label>
        <label class="st-f">site_id（几个站共用一套表才填）<input id="cnDbSiteId" value="${esc(f.saved?.site_id || '')}" placeholder="不填" autocomplete="off" spellcheck="false"></label>
      </div>
      <p class="st-hint">一个 Supabase 项目里只放这一个站的，前两格空着就行。几个站共用一个项目的，“表在哪个 schema”填这个站的表所在的 schema，统计函数每个站放一个，名字别重。</p>` : '<p class="st-hint">MkSaaS 模板的库里没有订单金额，订单页看不了这类站；注册、付费、生成和作品都能看。</p>'}
      <div class="cn-grid">
        <label class="st-f">只读账号 stats_reader 的密码<span class="cn-pw"><input id="cnDbPw" type="password" placeholder="${esc(pwPh)}" autocomplete="new-password" spellcheck="false"><button type="button" class="btn small" data-cn-db-gen>随便生成一个</button></span></label>
      </div>
      <p class="cn-label">要在 Supabase 里执行的 SQL（复制出来的已按上面填好）</p>
      ${cnDbSqlRows(c, f.template)}
      <p class="st-hint">stats_reader 只能调用这些 SQL 建的函数，读不到任何表，也改不了数据（账号设成了只读）。“统计”“注册来源”“失败原因”只给按天、按原因合计的数；标着“带客户名字和邮箱”的那几份会把客户的名字、邮箱交给它（作品还有提示词和生成出来的图），和你在后台看到的一样，只在这台电脑上看。不想给就别装那几份。</p>
      <label class="st-f">连接串<input id="cnDbUrl" placeholder="${esc(urlPh)}" autocomplete="off" spellcheck="false"></label>
      <div class="cn-ca"><span class="cn-ca-k">证书</span><span class="st-hint">${ca}</span>${c.ca ? '' : '<label class="btn small cn-file">传证书<input type="file" accept=".crt,.pem,.cer" data-cn-db-ca></label>'}</div>
      <div class="st-row cn-btns"><button type="button" class="btn small primary" data-cn-db-save${busy ? ' disabled' : ''}>存好，试一下</button>${editing ? '<button type="button" class="btn small" data-cn-db-cancel>不改了</button>' : ''}<button type="button" class="btn small" data-cn-test="db"${busy || !c.configured ? ' disabled' : ''}>全部试一下</button><span class="st-test" id="cnMsg-db"></span></div>
    </div>
    ${result}
  </section>`;
}

/** 复制、看一眼用的 SQL：按表单现在填的拿 */
async function cnDbSql(file) {
  const c = CN.data?.db || {};
  const f = cnDbForm(c);
  const q = new URLSearchParams({ template: f.template, domain: f.pick?.domain || '' });
  if (f.template === 'shipany') {
    q.set('tables', cnVal('cnDbTables') || 'public');
    q.set('stats', cnVal('cnDbStats') || cnStatsFor(f.pick?.domain));
    if (cnVal('cnDbSiteId')) q.set('site_id', cnVal('cnDbSiteId'));
  }
  const res = await fetch(`/api/connect/sql/${encodeURIComponent(file)}?${q}`);
  const text = await res.text();
  if (!res.ok) {
    let msg = text;
    try {
      msg = JSON.parse(text).error || text;
    } catch {}
    throw new Error(msg);
  }
  return text;
}

function cnDbPassword() {
  const a = new Uint32Array(32);
  crypto.getRandomValues(a);
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  return Array.from(a, (n) => abc[n % abc.length]).join('');
}

function cnDbClearForm() {
  for (const id of ['cnDbTables', 'cnDbStats', 'cnDbSiteId', 'cnDbPw', 'cnDbUrl']) {
    const el = document.getElementById(id);
    if (el) {
      el.value = '';
      delete el.dataset.touched;
    }
  }
}

async function cnDbSave(btn) {
  const c = CN.data?.db || {};
  const f = cnDbForm(c);
  const msg = $('#cnMsg-db');
  const body = {
    domain: f.pick?.domain,
    template: f.template,
    url: cnVal('cnDbUrl'),
    password: document.getElementById('cnDbPw')?.value || '',
  };
  if (f.template === 'shipany') Object.assign(body, { tables: cnVal('cnDbTables'), stats: cnVal('cnDbStats'), site_id: cnVal('cnDbSiteId') });
  btn.disabled = true;
  if (msg) msg.textContent = '正在存…';
  let r;
  try {
    r = await api('/api/connect/db', { method: 'POST', body });
  } catch (err) {
    btn.disabled = false;
    if (msg) msg.innerHTML = `<span class="cn-bad">没存上</span> ${esc(err.message)}`;
    return;
  }
  CN.data = r.status;
  CN.dbEdit = null;
  CN.dbTpl = null;
  cnDbClearForm();
  if (r.warnings?.length) toast(r.warnings.join('；'));
  CN.busy.add('db');
  CN.results.db = { loading: true };
  cnPaint();
  try {
    const t = await api('/api/connect/db/test', { method: 'POST', body: { domain: r.domain } });
    CN.results.db = t.result;
    CN.data = t.status;
  } catch (err) {
    CN.results.db = { ok: false, error: err.message };
  } finally {
    CN.busy.delete('db');
  }
  cnPaint();
  refreshSide().catch(() => {});
}

document.addEventListener('change', async (ev) => {
  const t = ev.target;
  if (t.id === 'cnDbSite') {
    CN.dbPick = t.value;
    CN.dbTpl = null;
    CN.dbEdit = (CN.data?.db?.sites || []).some((s) => s.domain === t.value) ? t.value : null;
    CN.dbView = null;
    cnDbClearForm();
    cnPaint();
    return;
  }
  if (t.id === 'cnDbTpl') {
    CN.dbTpl = t.value;
    CN.dbView = null;
    cnPaint();
    return;
  }
  if (!t.matches?.('.cn [data-cn-db-ca]')) return;
  const file = t.files?.[0];
  t.value = '';
  if (!file) return;
  const msg = $('#cnMsg-db');
  if (file.size > 20_000) {
    if (msg) msg.innerHTML = '<span class="cn-bad">没存上</span> 这个文件太大了，不像证书';
    return;
  }
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    const text = new TextDecoder().decode(buf);
    const body = text.includes('-----BEGIN') ? { pem: text } : { der: btoa(String.fromCharCode(...buf)) };
    const r = await api('/api/connect/db-ca', { method: 'POST', body });
    CN.data = r.status;
    cnPaint();
    toast('证书存好了，再试一下');
  } catch (err) {
    if (msg) msg.innerHTML = `<span class="cn-bad">没存上</span> ${esc(err.message)}`;
  }
});

document.addEventListener('click', async (ev) => {
  const t = ev.target.closest?.('.cn [data-cn-ga4-copy], .cn [data-cn-db-gen], .cn [data-cn-db-copy], .cn [data-cn-db-view], .cn [data-cn-db-save], .cn [data-cn-db-edit], .cn [data-cn-db-del], .cn [data-cn-db-cancel], .cn [data-cn-db-ca-del]');
  if (!t || t.disabled) return;
  const ds = t.dataset;
  if (ds.cnGa4Copy) {
    try {
      await navigator.clipboard.writeText(ds.cnGa4Copy);
      toast('邮箱复制好了，去 GA4 的账号访问权限管理粘贴');
    } catch {
      toast(ds.cnGa4Copy);
    }
    return;
  }
  if ('cnDbGen' in ds) {
    const el = $('#cnDbPw');
    if (el) {
      el.value = cnDbPassword();
      el.dataset.touched = '1';
    }
    toast('生成好了：复制 SQL 时会自动填进去，存的时候也用它');
    return;
  }
  if (ds.cnDbCopy) {
    const pw = document.getElementById('cnDbPw')?.value || '';
    try {
      let sql = await cnDbSql(ds.cnDbCopy);
      if (sql.includes(CN_PW_HOLDER)) {
        if (!pw) {
          toast('先在上面填好密码或点“随便生成一个”（这个项目已经建过 stats_reader 的，填原来那个）');
          return;
        }
        sql = sql.replace(CN_PW_HOLDER, () => pw.replace(/'/g, "''")); // 用函数：密码里的 $ 不会被当成替换符号
      }
      await navigator.clipboard.writeText(sql);
      toast(ds.cnDbCopy.includes('indexes') ? '复制好了：在 SQL Editor 里一条一条执行' : '复制好了：在 Supabase 的 SQL Editor 里粘贴，点 Run');
    } catch (err) {
      toast(err.message || '没复制上');
    }
    return;
  }
  if (ds.cnDbView) {
    if (CN.dbView === ds.cnDbView) {
      CN.dbView = null;
      cnPaint();
      return;
    }
    CN.dbView = ds.cnDbView;
    CN.dbViewText = '';
    cnPaint();
    try {
      CN.dbViewText = await cnDbSql(ds.cnDbView);
    } catch (err) {
      CN.dbViewText = err.message;
    }
    if (CN.dbView === ds.cnDbView) cnPaint();
    return;
  }
  if ('cnDbSave' in ds) return cnDbSave(t);
  if (ds.cnDbEdit) {
    CN.dbPick = ds.cnDbEdit;
    CN.dbEdit = ds.cnDbEdit;
    CN.dbTpl = null;
    cnDbClearForm();
    cnPaint();
    document.getElementById('cnDbForm')?.scrollIntoView({ block: 'center' });
    return;
  }
  if ('cnDbCancel' in ds) {
    CN.dbEdit = null;
    CN.dbTpl = null;
    cnDbClearForm();
    cnPaint();
    return;
  }
  if (ds.cnDbDel) {
    if (!confirm(`删掉 ${ds.cnDbDel} 存着的连接？Supabase 里的账号和函数不动。`)) return;
    try {
      const r = await api(`/api/connect/db?domain=${encodeURIComponent(ds.cnDbDel)}`, { method: 'DELETE' });
      CN.data = r.status;
      if (CN.dbEdit === ds.cnDbDel) CN.dbEdit = null;
      delete CN.results.db;
      cnPaint();
      refreshSide().catch(() => {});
    } catch (err) {
      toast(err.message);
    }
    return;
  }
  if ('cnDbCaDel' in ds) {
    if (!confirm('删掉传上来的证书？')) return;
    try {
      const r = await api('/api/connect/db-ca', { method: 'DELETE' });
      CN.data = r.status;
      cnPaint();
    } catch (err) {
      toast(err.message);
    }
  }
});
