// 设置：#/settings（第一次打开时是 #/settings?welcome=1）。数据在 data/config.json，接口是 /api/settings（src/server.mjs 的 applySettings）。
// 一页几块：怎么称呼你、项目、代码文件夹；去接数据（#/connect，见 connect.js）；用哪家 AI（Codex / Claude Code / Gemini CLI / API key / 先不接），
// 能点“试一下”；侧栏显示哪些页（没接数据的写清要接什么，能接的带“去接数据”）；添加到桌面。密钥只进不出，页面上只显示最后 4 位。

const ST = { data: null, installEvt: null, testing: false };

// Chrome、Edge 觉得能装时会给这个事件，留着给“添加到桌面”按钮用
addEventListener('beforeinstallprompt', (ev) => {
  ev.preventDefault();
  ST.installEvt = ev;
  const b = document.querySelector('[data-st-install]');
  if (b) b.hidden = false;
});
addEventListener('appinstalled', () => {
  ST.installEvt = null;
  toast('已经添加到桌面了');
  if (state.route?.name === 'settings') renderSettings(new URLSearchParams());
});

const ST_AI = [
  ['codex', 'Codex', '用 ChatGPT 订阅，不要 API key。整理、对话、联网搜索都能用。要先装好 Codex 命令行并登录'],
  ['claude', 'Claude Code', '用 Claude 订阅，不要 API key。整理、对话、联网搜索都能用。要先装好 Claude Code 并登录'],
  ['gemini', 'Gemini CLI', '用 Google 账号登录就能用，有免费额度。整理、对话、联网搜索都能用，暂时看不了截图。要先装好 Gemini CLI 并登录'],
  ['openai', 'API key', 'OpenAI、DeepSeek、OpenRouter、硅基流动，或者本机的 Ollama，只要是兼容 OpenAI 的接口都行。不能联网搜索'],
  ['none', '先不接', '只记录、不自动整理。待办、经验、日历照样能用，以后接上 AI 会把没整理的补上'],
];
const ST_PRESETS = [
  ['OpenAI', 'https://api.openai.com/v1', 'gpt-5-mini'],
  ['DeepSeek', 'https://api.deepseek.com/v1', 'deepseek-chat'],
  ['OpenRouter', 'https://openrouter.ai/api/v1', 'openai/gpt-5-mini'],
  ['硅基流动', 'https://api.siliconflow.cn/v1', 'deepseek-ai/DeepSeek-V3'],
  ['本机 Ollama', 'http://localhost:11434/v1', 'qwen3'],
];
const ST_TABS = {
  overview: '总览', audit: '审查', traffic: '流量', data: '数据', works: '作品', users: '用户', orders: '订单', mail: '客服邮件', links: '外链', sop: 'SOP',
};
const ST_ALWAYS = { chat: '对话', day: '今天', projects: '项目', month: '日历', todos: '待办', lessons: '经验', styles: '样式', archive: '归档', review: '复盘' };

const stInstalled = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: window-controls-overlay)').matches || navigator.standalone === true;

function stInstallHint() {
  const ua = navigator.userAgent;
  if (stInstalled()) return '现在就是从桌面图标打开的。';
  if (/iPhone|iPad/.test(ua)) return 'Safari 里点分享按钮，选“添加到主屏幕”。';
  if (/Safari/.test(ua) && !/Chrome|Chromium|Edg/.test(ua)) return 'Safari 菜单栏“文件” → “添加到程序坞”。';
  if (/Edg\//.test(ua)) return 'Edge 地址栏右边的“应用可用”图标，或者菜单“应用” → “将此站点作为应用安装”。';
  if (/Chrome|Chromium/.test(ua)) return 'Chrome 地址栏右边的安装图标，或者菜单“投放、保存和分享” → “将网页作为应用安装”。';
  if (/Firefox/.test(ua)) return 'Firefox 还不支持装成应用，换 Chrome、Edge 或 Safari 打开 http://localhost:8766 再装。';
  return '用 Chrome、Edge 或 Safari 打开，找“安装应用”或“添加到主屏幕”。';
}

function stAiCard(d) {
  const ai = d.ai;
  const cur = ai.chosen === 'auto' ? ai.provider : ai.chosen;
  const bins = ai.bins || {};
  const found = { codex: bins.codex, claude: bins.claude, gemini: bins.gemini };
  const opts = ST_AI.map(([k, name, desc]) => {
    const tag = k in found ? (found[k] ? '<span class="st-ok">本机有</span>' : '<span class="st-no">没装</span>') : '';
    return `<label class="st-ai${cur === k ? ' on' : ''}"><input type="radio" name="stAi" value="${k}"${cur === k ? ' checked' : ''}>
      <span><b>${esc(name)}</b>${tag}<small>${esc(desc)}</small></span></label>`;
  }).join('');
  const o = ai.openai;
  const presets = ST_PRESETS.map(([n, url, model]) => `<button type="button" class="btn small" data-st-preset="${esc(url)}" data-st-model="${esc(model)}">${esc(n)}</button>`).join('');
  const keyPh = o.hasKey ? `已存，结尾是 …${o.keyTail}（不改就留空）` : 'sk-…';
  return `<section class="st-card">
    <h2>AI</h2>
    <p class="st-sub">自动整理记录、对话、复盘、起草回信都用它。jr-agent 先在本机把密钥、密码遮掉再发出去。现在用的是 <b>${esc(d.providers[ai.provider] || ai.provider)}</b>${ai.chosen === 'auto' ? '（自动挑的）' : ''}。</p>
    <div class="st-ais">${opts}</div>
    <div class="st-openai"${cur === 'openai' ? '' : ' hidden'}>
      <div class="st-presets">${presets}</div>
      <label class="st-f">接口地址<input id="stBase" value="${esc(o.baseUrl)}" placeholder="https://api.openai.com/v1" autocomplete="off" spellcheck="false"></label>
      <label class="st-f">API key<input id="stKey" type="password" placeholder="${esc(keyPh)}" autocomplete="off" spellcheck="false"></label>
      <label class="st-f">模型<input id="stModel" value="${esc(o.model)}" placeholder="deepseek-chat；好几个用逗号隔开，第一个是默认" autocomplete="off" spellcheck="false"></label>
      <label class="st-check"><input type="checkbox" id="stVision"${o.vision ? ' checked' : ''}> 这个模型能看图（截图会直接发给它）</label>
      ${o.hasKey ? '<button type="button" class="btn small danger" data-st-clearkey>删掉存着的 key</button>' : ''}
    </div>
    <div class="st-row"><button type="button" class="btn small" data-st-test${ai.provider === 'none' ? ' disabled' : ''}>试一下</button><span class="st-test" id="stTest"></span></div>
  </section>`;
}

function stModulesCard(d) {
  const m = d.modules;
  const rows = Object.entries(ST_TABS).map(([tab, name]) => {
    const t = m.tabs[tab] || { on: false, needs: [] };
    const needs = t.needs.map((k) => m.sources[k]).filter(Boolean);
    const how = t.on ? '' : needs.map((s) => `<li><b>${esc(s.name)}</b>：${esc(s.how)}${s.link ? ` <a class="st-go" href="${esc(s.link)}">去接</a>` : ''}</li>`).join('');
    const go = t.on ? null : needs.find((s) => s.link)?.link;
    return `<div class="st-mod${t.on ? ' on' : ''}"><span class="st-mod-n">${esc(name)}</span>
      <span class="${t.on ? 'st-ok' : 'st-no'}">${t.on ? '接上了' : '没接'}</span>
      ${go ? `<a class="st-go" href="${esc(go)}">去接数据</a>` : ''}
      ${how ? `<details><summary>要接什么</summary><ul>${how}</ul></details>` : ''}</div>`;
  }).join('');
  const hidden = new Set(d.hiddenTabs || []);
  const always = Object.entries(ST_ALWAYS).map(([tab, name]) => `<label class="st-check"><input type="checkbox" data-st-hide="${tab}"${hidden.has(tab) ? '' : ' checked'}> ${esc(name)}</label>`).join('');
  return `<section class="st-card">
    <h2>侧栏显示哪些页</h2>
    <p class="st-sub">jr-agent 自己的页一直都能用，不想看的可以收起来：</p>
    <div class="st-always">${always}</div>
    <p class="st-sub">下面这些是看网站数据的页，本机接上对应的数据才会出现在侧栏：</p>
    <div class="st-mods">${rows}</div>
    <label class="st-check"><input type="checkbox" id="stShowAll"${d.showAll ? ' checked' : ''}> 没接数据的页也显示在侧栏（点进去是空的）</label>
  </section>`;
}

async function renderSettings(q) {
  const [d, auto] = await Promise.all([api('/api/settings'), api('/api/settings/autostart').catch(() => null)]);
  d.autostart = auto;
  ST.data = d;
  const welcome = q?.get('welcome') === '1';
  const installBtn = `<button type="button" class="btn small primary" data-st-install${ST.installEvt ? '' : ' hidden'}>添加到桌面</button>`;
  view.innerHTML = `<div class="st">
    <div class="page-head"><div class="ph-title"><h1>${welcome ? '欢迎用 jr-agent' : '设置'}</h1></div>
      <p class="lede">${welcome
        ? '先花一分钟填几样东西。所有数据都存在这台电脑的 <code>data/</code> 文件夹里，不上传；以后在侧栏“设置”里随时能改。'
        : '存在本机 <code>data/config.json</code>。改完点下面的“保存”。'}</p></div>
    <section class="st-card">
      <h2>你</h2>
      <label class="st-f">怎么称呼你<input id="stName" value="${esc(d.name)}" placeholder="首页问候用，比如：jr" maxlength="40" autocomplete="off"></label>
      <label class="st-f">在做的项目<textarea id="stProjects" rows="3" placeholder="一行一个，或者用逗号隔开：官网、App、写书……记录会自动归到这些项目下">${esc((d.projects || []).join('\n'))}</textarea></label>
      <label class="st-f">放代码的文件夹<input id="stRoot" value="${esc(d.codeRoot)}" placeholder="~/code" autocomplete="off" spellcheck="false"></label>
      <p class="st-hint">${d.codeRootExists ? '项目页和日历会从这里找 git 仓库，数每天的提交；对话时 AI 也能查这里的代码（只读，密钥先遮掉）。' : '<b>这个文件夹不存在。</b>不写代码可以不管；写代码的话填你放仓库的地方，项目页会数每天的提交。'}</p>
    </section>
    ${welcome ? stDemoCard() : stConnectCard(d)}
    ${stAiCard(d)}
    ${stModulesCard(d)}
    <section class="st-card">
      <h2>添加到桌面</h2>
      <p class="st-sub">jr-agent 是本机的网页，装到桌面（或者 Dock、开始菜单）以后点图标就开，像一个普通 App。服务只在这台电脑上开，手机和别的电脑连不上。${esc(stInstallHint())}</p>
      <div class="st-row">${installBtn}</div>
      <label class="st-check"><input type="checkbox" id="stAuto"${d.autostart?.on ? ' checked' : ''}> 开机自动在后台开 jr-agent（点桌面图标就能直接用）</label>
      <p class="st-hint">没开“开机自动”的话，点图标前要先把本机的服务开起来（终端里 <code>jot open</code> 或 <code>npm start</code>），没开时图标会打开一页“怎么启动”。</p>
    </section>
    ${welcome ? '' : stDemoCard()}
    <div class="st-save"><button type="button" class="btn primary" data-st-save>${welcome ? '保存，开始用' : '保存'}</button><span class="st-test" id="stSaved"></span></div>
  </div>`;
}

/** 去接数据：站点、访客、搜索数据在“接数据”页一步一步接 */
function stConnectCard(d) {
  const src = d.modules?.sources || {};
  const keys = ['registry', 'plausible', 'gsc', 'bing'];
  const on = keys.filter((k) => src[k]?.on).length;
  return `<section class="st-card st-connect">
      <div><h2>接数据</h2></div>
      <p class="st-sub">${on ? `站点、访客、搜索数据接上了 ${on} 样（共 ${keys.length} 样）。` : '还没接网站的数据。'}照着步骤填几个密钥，总览、流量、搜索这几页就有数了，每一项都能当场“试一下”。</p>
      <a class="btn small${on < keys.length ? ' primary' : ''}" href="#/connect">去接数据</a>
    </section>`;
}

/** 先看看示例：开一份编好的（src/demo.mjs），在示例里就不显示 */
function stDemoCard() {
  if (state.overview?.setup?.demo) return '';
  return `<section class="st-card st-demo">
      <h2>先看看示例</h2>
      <p class="st-sub">不知道用起来是什么样？打开一份编好的示例：五个假的网站（三个在卖货），两周的记录，各种状态的任务卡，还有经验、站点审查和外链。随便点、随便改，和你自己的数据分开放，关掉就没了。</p>
      <div class="st-row"><button type="button" class="btn small${state.overview?.entries_total ? '' : ' primary'}" data-demo-start>打开示例</button><span class="st-hint">也可以在终端里打 <code>jot demo</code></span></div>
    </section>`;
}

function stCollect() {
  const d = ST.data;
  const pick = document.querySelector('input[name="stAi"]:checked')?.value;
  const body = {
    name: $('#stName').value,
    projects: $('#stProjects').value.split(/[\n,，、]+/).map((s) => s.trim()).filter(Boolean),
    codeRoot: $('#stRoot').value,
    showAll: $('#stShowAll').checked,
    hiddenTabs: [...document.querySelectorAll('[data-st-hide]')].filter((x) => !x.checked).map((x) => x.dataset.stHide),
    setupDone: true,
    ai: {},
  };
  if (pick && pick !== (d.ai.chosen === 'auto' ? d.ai.provider : d.ai.chosen)) body.ai.provider = pick;
  if (pick === 'openai') {
    body.ai.openai = { baseUrl: $('#stBase').value, model: $('#stModel').value, vision: $('#stVision').checked };
    const key = $('#stKey').value.trim();
    if (key) body.ai.openai.apiKey = key;
  }
  return body;
}

async function stSave({ quiet = false } = {}) {
  const body = stCollect();
  const welcome = parseRoute().q.get('welcome') === '1';
  const d = await api('/api/settings', { method: 'PATCH', body });
  ST.data = d;
  await refreshSide().catch(() => {});
  if (quiet) return d;
  if (welcome) {
    // 有网站的人下一步多半是接数据：给个顺手的按钮，不想接就当没看见
    toast('设置好了，记下第一条吧', { label: '接网站数据', fn: () => { location.hash = '#/connect'; } });
    location.hash = '#/';
    return d;
  }
  toast('保存好了');
  await renderSettings(new URLSearchParams());
  return d;
}

document.addEventListener('change', async (ev) => {
  if (!ev.target.closest?.('.st')) return;
  if (ev.target.id === 'stAuto') {
    const on = ev.target.checked;
    ev.target.disabled = true;
    try {
      const r = await api('/api/settings/autostart', { method: 'POST', body: { on } });
      toast(r.on ? '开机会自动开 jr-agent 了' : '关掉了开机自动');
      ev.target.checked = r.on;
    } catch (err) {
      toast(err.message);
      ev.target.checked = !on;
    } finally {
      ev.target.disabled = false;
    }
    return;
  }
  if (ev.target.name === 'stAi') {
    document.querySelectorAll('.st-ai').forEach((l) => l.classList.toggle('on', l.contains(ev.target)));
    const box = $('.st-openai');
    if (box) box.hidden = ev.target.value !== 'openai';
  }
});

document.addEventListener('click', async (ev) => {
  const t = ev.target.closest?.('.st [data-st-preset], .st [data-st-save], .st [data-st-test], .st [data-st-install], .st [data-st-clearkey]');
  if (!t) return;
  if (t.dataset.stPreset) {
    $('#stBase').value = t.dataset.stPreset;
    if (!$('#stModel').value.trim()) $('#stModel').value = t.dataset.stModel;
    return;
  }
  if ('stSave' in t.dataset) {
    t.disabled = true;
    try {
      await stSave();
    } catch (err) {
      $('#stSaved').textContent = err.message;
    } finally {
      t.disabled = false;
    }
    return;
  }
  if ('stTest' in t.dataset) {
    if (ST.testing) return;
    ST.testing = true;
    const out = $('#stTest');
    t.disabled = true;
    out.textContent = '先保存，再问一句试试…';
    try {
      await stSave({ quiet: true });
      const r = await api('/api/settings/test-ai', { method: 'POST', body: {} });
      out.innerHTML = `<span class="st-ok">通了</span> ${esc(ST.data.providers[r.provider] || r.provider)}${r.model ? ` · ${esc(r.model)}` : ''}，${(r.ms / 1000).toFixed(1)} 秒，回了“${esc(r.reply)}”`;
    } catch (err) {
      out.innerHTML = `<span class="st-no">没通</span> ${esc(err.message)}`;
    } finally {
      ST.testing = false;
      t.disabled = false;
    }
    return;
  }
  if ('stInstall' in t.dataset) {
    if (!ST.installEvt) return toast(stInstallHint());
    ST.installEvt.prompt();
    await ST.installEvt.userChoice.catch(() => null);
    ST.installEvt = null;
    t.hidden = true;
    return;
  }
  if ('stClearkey' in t.dataset) {
    await api('/api/settings', { method: 'PATCH', body: { ai: { openai: { clearKey: true } } } });
    toast('删掉了');
    await renderSettings(parseRoute().q);
  }
});
