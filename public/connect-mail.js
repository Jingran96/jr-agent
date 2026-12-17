// 接数据页的“客服邮件”卡片（接口在 src/connect-mail.mjs）：加几个客服邮箱，每个能试一下、改、删，下面是同步。
// 选邮箱是哪家的（Gmail、Zoho、飞书、腾讯企业邮、其他），照着几步拿到应用专用密码，填好点“存好，试一下”。
// 试一下只登录收信、发信服务器，看收件箱最近 30 天几封、找已发送和垃圾邮件，不发信。密码存进去就不再显示。
// 卡片由 connect.js 的 cnPaint 画（cmCard），自己的按钮用 data-cm-*，“现在同步”和别的卡片共用 data-cn-sync。

const CM = { form: null, edit: null, results: {}, busy: new Set(), adding: false };
if (typeof CN_NUM === 'object' && !CN_NUM.mail) CN_NUM.mail = Math.max(0, ...Object.values(CN_NUM)) + 1;

const cmPreset = (c, id) => c.presets.find((p) => p.id === id) || c.presets.at(-1);

/** 新表单：默认 Gmail */
function cmBlank(c, id = 'gmail') {
  const p = cmPreset(c, id);
  return {
    preset: p.id, address: '', name: '', site: '', user: '', password: '', zoho: 'pro',
    imapHost: p.imap.host, imapPort: String(p.imap.port), imapTls: p.imap.tls ? 'tls' : 'starttls',
    smtpHost: p.smtp.host, smtpPort: String(p.smtp.port), smtpTls: p.smtp.tls ? 'tls' : 'starttls',
  };
}

/** 改一个邮箱：表单填上原来的（密码空着，不改就留原来的） */
function cmFromBox(b) {
  return {
    preset: b.preset, address: b.address, name: b.name || '', site: b.site || '', user: b.user && b.user !== b.address ? b.user : '', password: '',
    zoho: b.preset === 'zoho' && /^imap\.zoho\.com$/.test(b.imap.host) ? 'free' : 'pro',
    imapHost: b.imap.host, imapPort: String(b.imap.port), imapTls: b.imap.tls ? 'tls' : 'starttls',
    smtpHost: b.smtp.host, smtpPort: String(b.smtp.port), smtpTls: b.smtp.tls ? 'tls' : 'starttls',
  };
}

function cmSteps(p) {
  return `<ol>${p.steps.map((s) => `<li>${esc(s.text)}${s.link ? ` ${cnLink(s.link, s.label || '打开')}` : ''}</li>`).join('')}</ol>`;
}

// ---------- 一个邮箱一行 ----------

function cmTestText(r) {
  if (!r) return '';
  if (r.loading) return '<div class="cn-result">正在登录收信、发信服务器…（不会发信）</div>';
  const head = r.ok ? '<span class="st-ok">通了</span>' : '<span class="cn-bad">没通</span>';
  const lines = [];
  if (r.imap?.ok) {
    lines.push(`收信能登录，收件箱最近 30 天 <b>${Number(r.imap.inbox || 0).toLocaleString()}</b> 封`);
    lines.push(r.imap.sent ? `已发送：<code>${esc(r.imap.sent)}</code>` : '<span class="cn-err-t">没找到“已发送”</span>：回信照样能发，只是看不到在别处回的信');
    lines.push(r.imap.junk ? `垃圾邮件：<code>${esc(r.imap.junk)}</code>` : '没找到垃圾邮件文件夹（没关系）');
  } else if (r.imap) {
    lines.push(`<span class="cn-err-t">收信没通</span>：${esc(r.imap.error || '')}`);
  }
  if (r.smtp?.ok) lines.push('发信能登录（只登录了一下，没发信）');
  else if (r.smtp) lines.push(`<span class="cn-err-t">发信没通</span>：${esc(r.smtp.error || '')}`);
  if (!r.imap && !r.smtp && r.error) lines.push(esc(r.error));
  const auth = r.imap?.auth || r.smtp?.auth;
  const when = r.at && !CM.results[r.address] ? `<small>${esc(cnAgo(r.at))}试的</small>` : '';
  return `<div class="cn-result">${head} ${when}<ul class="cm-lines">${lines.map((l) => `<li>${l}</li>`).join('')}</ul>
    ${auth ? '<p class="st-hint">登录被拒多半是密码不对：要填邮箱给的“应用专用密码”（或授权码、客户端专用密码），不是平时登录网页的密码。</p>' : ''}</div>`;
}

function cmRow(b, c) {
  const a = b.archive;
  const tags = [esc(b.preset_name), b.site && `站点 ${esc(b.site)}`, b.name && esc(b.name)].filter(Boolean).join(' · ');
  let sync = '还没同步过';
  if (a?.synced_at) sync = `收件箱 ${Number(a.inbox).toLocaleString()} 封 · 已发送 ${Number(a.sent).toLocaleString()} 封 · ${esc(cnAgo(a.synced_at))}同步`;
  const err = a?.error ? `<small class="cn-err-t">上次同步出错：${esc(a.error)}</small>` : '';
  const busy = CM.busy.has(b.address);
  const act = c.readonly ? '' : `<span class="cn-site-act">
      <button type="button" class="btn small" data-cm-test="${esc(b.address)}"${busy ? ' disabled' : ''}>试一下</button>
      <button type="button" class="btn small" data-cm-edit="${esc(b.address)}"${busy ? ' disabled' : ''}>改</button>
      <button type="button" class="btn small danger" data-cm-del="${esc(b.address)}"${busy ? ' disabled' : ''}>删</button></span>`;
  const res = CM.results[b.address] || (b.test && b.test.ok === false ? { ...b.test, address: b.address } : null);
  const chip = b.ok === true ? '<span class="cn-chip on">好的</span>' : b.ok === false ? '<span class="cn-chip err">出错</span>' : '<span class="cn-chip">还没试</span>';
  return `<div class="cn-site cm-box">
    <div class="cn-site-main"><b>${esc(b.address)} ${chip}</b><small>${tags}</small><small>${sync}</small>${err}</div>
    ${act}
    ${res ? `<div class="cm-res">${cmTestText(res)}</div>` : ''}
  </div>`;
}

// ---------- 加、改的表单 ----------

function cmField(id, label, value, { type = 'text', ph = '', disabled = false, auto = 'off' } = {}) {
  return `<label class="st-f">${esc(label)}<input data-cm-field="${id}" type="${type}" value="${esc(value)}" placeholder="${esc(ph)}" autocomplete="${auto}" spellcheck="false"${disabled ? ' disabled' : ''}></label>`;
}

function cmServer(which, f, disabled) {
  const host = f[`${which}Host`];
  const port = f[`${which}Port`];
  const tls = f[`${which}Tls`];
  const label = which === 'imap' ? '收信（IMAP）' : '发信（SMTP）';
  const ports = which === 'imap' ? ['993', '143'] : ['465', '587'];
  return `<div class="cm-server">
    ${cmField(`${which}Host`, `${label}服务器`, host, { ph: which === 'imap' ? 'imap.example.com' : 'smtp.example.com', disabled })}
    ${cmField(`${which}Port`, '端口', port, { ph: ports[0], disabled })}
    <label class="st-f">加密<select data-cm-field="${which}Tls"${disabled ? ' disabled' : ''}>
      <option value="tls"${tls === 'tls' ? ' selected' : ''}>SSL/TLS（${ports[0]}）</option>
      <option value="starttls"${tls === 'starttls' ? ' selected' : ''}>STARTTLS（${ports[1]}）</option>
    </select></label>
  </div>`;
}

function cmForm(c, sites) {
  const demo = c.demo;
  const f = CM.form || (CM.form = cmBlank(c));
  const p = cmPreset(c, f.preset);
  const editing = Boolean(CM.edit);
  const picks = c.presets.map((x) => `<button type="button" class="cm-pick${x.id === p.id ? ' on' : ''}" data-cm-preset="${esc(x.id)}" aria-pressed="${x.id === p.id}">${esc(x.name)}</button>`).join('');
  const siteOpts = [['', '不填'], ...sites.map((d) => [d, d])]
    .map(([v, n]) => `<option value="${esc(v)}"${f.site === v ? ' selected' : ''}>${esc(n)}</option>`).join('');
  const zoho = p.hosts ? `<div class="cm-hosts">${p.hosts.map((h) => `<label class="cm-radio"><input type="radio" name="cmZoho" data-cm-zoho="${esc(h.id)}"${f.zoho === h.id ? ' checked' : ''}> ${esc(h.label)}</label>`).join('')}</div>` : '';
  const pwPh = editing ? '已填（不改就留空）' : p.password;
  const servers = p.fixed ? '' : `<details class="cn-steps cm-adv"${p.id === 'other' ? ' open' : ''}><summary>服务器${p.id === 'zoho' ? '（不在 zoho.com 的改这里）' : ''}</summary>
      ${cmServer('imap', f, demo)}${cmServer('smtp', f, demo)}
      ${cmField('user', '登录名（一般就是邮箱地址，可不填）', f.user, { ph: f.address || '不填就用邮箱地址', disabled: demo })}
    </details>`;
  return `<div class="cn-form cm-form" id="cmForm">
    <div class="cm-title">${editing ? `改 ${esc(CM.edit)}` : '加一个邮箱'}</div>
    <div class="cm-picks" role="group" aria-label="邮箱是哪家的">${picks}</div>
    <details class="cn-steps" open><summary>怎么拿密码（${esc(p.name)}）</summary>${cmSteps(p)}</details>
    ${zoho}
    <div class="cn-grid">
      ${cmField('address', '邮箱地址', f.address, { ph: 'support@example.com', disabled: demo, auto: 'off' })}
      ${cmField('password', p.password, f.password, { type: 'password', ph: pwPh, disabled: demo, auto: 'new-password' })}
      ${cmField('name', '名字（可不填，客服邮件页上显示）', f.name, { ph: '比如 Example 客服', disabled: demo })}
      <label class="st-f">对应哪个站（可不填）<select data-cm-field="site"${demo ? ' disabled' : ''}>${siteOpts}</select></label>
    </div>
    ${servers}
    <div class="st-row"><button type="button" class="btn small primary" data-cm-save${demo || CM.busy.has('#form') ? ' disabled' : ''}>存好，试一下</button>${editing || c.boxes.length ? '<button type="button" class="btn small" data-cm-cancel>不加了</button>' : ''}<span class="st-test" id="cmMsg"></span></div>
    <p class="st-hint">“试一下”会登录收信服务器，数收件箱最近 30 天的信，找“已发送”和“垃圾邮件”；再登录一下发信服务器就退出，<b>不会发信</b>。密码只存在这台电脑的 <code>data/connect/mail.json</code>，存进去就不再显示。</p>
  </div>`;
}

// ---------- 同步 ----------

function cmSync(c, node) {
  if (c.demo || !c.configured) return '';
  if (!node.sqlite) return `<p class="st-hint cn-sync"><b>这台电脑的 Node 是 ${esc(node.version)}，没有 node:sqlite，存不了邮件。要装 Node 22.13 以上。</b></p>`;
  const s = c.sync || {};
  let line;
  if (s.running) line = s.first ? '正在同步… 第一次往前拉 90 天的信，信多要几分钟' : '正在同步…';
  else if (s.finishedAt) {
    line = s.ok
      ? `上次同步 ${cnAgo(s.finishedAt)} · ${s.sites ?? 0} 个邮箱，新拉了 ${Number(s.rows ?? 0).toLocaleString()} 封${s.skipped ? '（另一个同步正在跑，这次跳过了）' : ''}`
      : `上次同步 ${cnAgo(s.finishedAt)}，<b>出错了</b>：${esc(s.error || '')}`;
  } else line = '还没同步过。第一次往前拉 90 天的信。';
  const auto = s.auto ? `jr-agent 开着时${esc(s.every)}自动拉一次。` : '';
  const go = c.archive?.available ? ' <a class="text-btn" href="#/mail">去看客服邮件</a>' : '';
  const btn = c.can_sync ? `<button type="button" class="btn small" data-cn-sync="mail"${s.running ? ' disabled' : ''}>现在同步</button>` : '';
  return `<div class="st-row cn-sync" id="cnSync-mail">${btn}<span class="st-hint">${line}<br>${auto}${go}</span></div>`;
}

// ---------- 整张卡片 ----------

function cmCard(c, d) {
  const sites = (d.sites?.sites || []).map((s) => s.domain);
  const num = CN_NUM.mail || '';
  const chip = cnChip(c.status, { readonly: c.from !== 'own' });
  let body;
  if (c.from === 'legacy' || c.from === 'env') {
    const a = c.archive;
    const what = a.available ? `归档里有 ${a.boxes} 个邮箱、${Number(a.messages).toLocaleString()} 封信${a.updated_at ? `，${esc(cnAgo(a.updated_at))}更新的` : ''}。` : '';
    body = `<p class="st-hint">客服邮件用的是${c.from === 'env' ? '环境变量 JOT_MAIL_DB 指定' : '这台电脑原来就有'}的归档 <code>${esc(c.file || '')}</code>，jr-agent 只读它，这里不用填。${what}${c.from === 'legacy' ? '这个归档由原来的脚本自己更新。' : ''}</p>`;
  } else {
    const list = c.boxes.length ? `<div class="cn-sites cm-boxes">${c.boxes.map((b) => cmRow(b, c)).join('')}</div>` : '';
    const showForm = c.demo || !c.boxes.length || CM.adding || CM.edit;
    const add = showForm ? cmForm(c, sites) : `<div class="st-row"><button type="button" class="btn small" data-cm-add>再加一个邮箱</button></div>`;
    body = `${c.demo ? '<p class="st-hint">示例里没有真的邮箱，下面的表单能切换各家看步骤，不能填、不能存。</p>' : ''}${c.broken ? `<p class="st-hint"><b>${esc(c.broken)}</b></p>` : ''}${list}${add}`;
  }
  return `<section class="st-card cn-card" id="cn-mail">
    <div class="cn-head"><span class="cn-num">${esc(num)}</span><h2>客服邮件</h2>${chip}</div>
    <p class="st-sub">接上以后“客服邮件”页能看各站客服邮箱的来信，在那里直接回。信存在这台电脑上，只读：不会把信标成已读，不删也不移。用邮箱通用的 IMAP 收信、SMTP 发信，Gmail、Zoho、飞书、腾讯企业邮都行。</p>
    ${body}
    ${c.from === 'own' ? cmSync(c, d.node) : ''}
  </section>`;
}

// ---------- 按钮 ----------

function cmBody(c) {
  const f = CM.form;
  const p = cmPreset(c, f.preset);
  const zoho = p.hosts?.find((h) => h.id === f.zoho);
  const server = (which) => (p.fixed ? undefined : {
    host: zoho && !CM.hostTouched ? zoho[which] : f[`${which}Host`],
    port: Number(f[`${which}Port`]) || undefined,
    tls: f[`${which}Tls`] !== 'starttls',
  });
  return { orig: CM.edit || '', preset: p.id, address: f.address, name: f.name, site: f.site, user: f.user, password: f.password, imap: server('imap'), smtp: server('smtp') };
}

async function cmTest(address) {
  CM.busy.add(address);
  CM.results[address] = { loading: true };
  cnPaint();
  try {
    const r = await api('/api/connect/mail/test', { method: 'POST', body: { address } });
    CM.results[address] = { ...r.result, address };
    CN.data = r.status;
  } catch (err) {
    CM.results[address] = { ok: false, error: err.message, address };
  } finally {
    CM.busy.delete(address);
  }
  cnPaint();
  refreshSide().catch(() => {});
}

async function cmSave() {
  const c = CN.data?.mail;
  if (!c || !CM.form) return;
  const msg = $('#cmMsg');
  CM.busy.add('#form');
  if (msg) msg.textContent = '正在存…';
  let address;
  try {
    const r = await api('/api/connect/mail', { method: 'POST', body: cmBody(c) });
    CN.data = r.status;
    address = r.address;
  } catch (err) {
    CM.busy.delete('#form');
    const m = $('#cmMsg');
    if (m) m.innerHTML = `<span class="cn-bad">没存上</span> ${esc(err.message)}`;
    return;
  }
  CM.busy.delete('#form');
  CM.form = null;
  CM.edit = null;
  CM.adding = false;
  CM.hostTouched = false;
  delete CM.results[address];
  await cmTest(address);
}

document.addEventListener('input', (ev) => {
  const el = ev.target.closest?.('.cn [data-cm-field]');
  if (!el || !CM.form) return;
  CM.form[el.dataset.cmField] = el.value;
  if (/Host$/.test(el.dataset.cmField)) CM.hostTouched = true;
});

document.addEventListener('change', (ev) => {
  const el = ev.target.closest?.('.cn [data-cm-field], .cn [data-cm-zoho]');
  if (!el || !CM.form) return;
  if (el.dataset.cmZoho) {
    const p = cmPreset(CN.data.mail, CM.form.preset);
    const h = p.hosts?.find((x) => x.id === el.dataset.cmZoho);
    CM.form.zoho = el.dataset.cmZoho;
    if (h) Object.assign(CM.form, { imapHost: h.imap, smtpHost: h.smtp });
    CM.hostTouched = false;
    cnPaint();
    return;
  }
  CM.form[el.dataset.cmField] = el.value;
});

document.addEventListener('click', async (ev) => {
  const t = ev.target.closest?.('.cn [data-cm-preset], .cn [data-cm-save], .cn [data-cm-cancel], .cn [data-cm-add], .cn [data-cm-test], .cn [data-cm-edit], .cn [data-cm-del]');
  if (!t || t.disabled) return;
  const c = CN.data?.mail;
  if (!c) return;
  const ds = t.dataset;
  if (ds.cmPreset) {
    // 换一家：地址、名字、站、密码留着，服务器换成这家的
    const keep = CM.form ? { address: CM.form.address, name: CM.form.name, site: CM.form.site, password: CM.form.password, user: CM.form.user } : {};
    CM.form = { ...cmBlank(c, ds.cmPreset), ...keep };
    CM.hostTouched = false;
    cnPaint();
    return;
  }
  if ('cmSave' in ds) return cmSave();
  if ('cmAdd' in ds) {
    CM.adding = true;
    CM.edit = null;
    CM.form = cmBlank(c);
    cnPaint();
    document.getElementById('cmForm')?.scrollIntoView({ block: 'center' });
    return;
  }
  if ('cmCancel' in ds) {
    CM.adding = false;
    CM.edit = null;
    CM.form = null;
    cnPaint();
    return;
  }
  if (ds.cmTest) return cmTest(ds.cmTest);
  if (ds.cmEdit) {
    const b = c.boxes.find((x) => x.address === ds.cmEdit);
    if (!b) return;
    CM.edit = b.address;
    CM.adding = false;
    CM.form = cmFromBox(b);
    CM.hostTouched = true;
    cnPaint();
    document.getElementById('cmForm')?.scrollIntoView({ block: 'center' });
    return;
  }
  if (ds.cmDel) {
    if (!confirm(`删掉 ${ds.cmDel}？已经存下来的信不删，客服邮件页不再显示这个邮箱。`)) return;
    try {
      const r = await api(`/api/connect/mail?address=${encodeURIComponent(ds.cmDel)}`, { method: 'DELETE' });
      CN.data = r.status;
      delete CM.results[ds.cmDel];
      if (CM.edit === ds.cmDel) {
        CM.edit = null;
        CM.form = null;
      }
      cnPaint();
      toast('删掉了');
      refreshSide().catch(() => {});
    } catch (err) {
      toast(err.message);
    }
  }
});
