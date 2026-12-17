// 哪些页面接上了数据：侧栏只显示接上的（设置里可以改成全显示），没接的在设置页列出来，写清要接什么。
// 记录、待办、经验、主线、日历、对话、复盘、项目这些 jr-agent 本身的页面不靠外面的数据，一直都在。
// 站点运营那几页（总览、流量、数据、订单、客服邮件、外链……）要接上对应的数据才有东西看（见 src/connect.mjs）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backlinksFile } from './backlinks.mjs';
import { bingFile } from './bing.mjs';
import { BUTLER, config } from './config.mjs';
import { ga4Source, KEYS, plausibleSource, siteStatsSource } from './connect-files.mjs';
import { gscFile } from './gsc.mjs';
import { mailArchiveScript, mailFile, zohoArchiveScript } from './mail.mjs';
import { cardsFile } from './orders.mjs';
import { registrySites } from './registry.mjs';

const home = os.homedir();
const exists = (p) => {
  try {
    return Boolean(p) && fs.existsSync(p);
  } catch {
    return false;
  }
};
// 和 sites.mjs、ga4.mjs 里找脚本的位置一样
const siteStats = () => siteStatsSource().file;
const ga4 = () => ga4Source().file;

// 站点、Plausible、Google 搜索、Bing、GA4、业务库在“接数据”页一步一步接；别的照说明手动接
const CONNECT = '#/connect';
const MANUAL = '这一项还要手动接：照 docs/manual.md 里“哪些页要接数据”的说明来';

/** 每个数据源接上没有；link 是去哪接 */
export function sources() {
  let sites = 0;
  try {
    sites = registrySites().length;
  } catch {}
  const plausible = plausibleSource().file;
  return {
    registry: { on: sites > 0, name: '站点', how: '在“接数据”页加上你的网站（填域名就行）', link: `${CONNECT}?to=sites` },
    siteStats: { on: exists(siteStats()), name: '业务库（注册、付费、生成）', how: '在“接数据”页给各站的 Supabase 建一个只读账号，填上连接串', link: `${CONNECT}?to=db` },
    plausible: { on: exists(plausible), name: 'Plausible 访客', how: '在“接数据”页填上 Plausible 的 Stats API 密钥', link: `${CONNECT}?to=plausible` },
    ga4: { on: exists(ga4()), name: 'GA4', how: '和 Google 搜索共用服务账号：在“接数据”页启用两个 GA4 的 API，再把服务账号加成 GA4 的查看者', link: `${CONNECT}?to=ga4` },
    gsc: { on: exists(gscFile()) || exists(KEYS.gsc), name: 'Google 搜索（GSC）', how: '在“接数据”页上传 Google 服务账号的 JSON 密钥，jr-agent 会定时把数据存到本机', link: `${CONNECT}?to=gsc` },
    bing: { on: exists(bingFile()) || exists(KEYS.bing), name: 'Bing 搜索', how: '在“接数据”页填上 Bing Webmaster 的 API Key，jr-agent 会定时把数据存到本机', link: `${CONNECT}?to=bing` },
    orders: { on: exists(siteStats()) || exists(cardsFile()), name: '订单', how: '订单从业务库读：在“接数据”页接上业务库，再执行“订单”那份 SQL（shipany 模板才有金额；mksaas 模板的库里没有）', link: `${CONNECT}?to=db` },
    mail: { on: exists(mailFile()) || exists(mailArchiveScript()) || exists(zohoArchiveScript()) || exists(KEYS.mail), name: '客服邮件', how: '在“接数据”页加上客服邮箱（Gmail、Zoho、飞书、腾讯企业邮……用应用专用密码登录），jr-agent 每 10 分钟把来信存到本机', link: `${CONNECT}?to=mail` },
    backlinks: { on: exists(backlinksFile()), name: '外链库', how: '用 jot backlink add 记第一条买来的外链，或者 jot backlink free-import 导入 Semrush 的外链表，这一页就出来了' },
    butler: { on: exists(path.join(BUTLER, 'library')), name: '井然管家', how: '井然管家是另一个配套工具（还没开源），没装就不显示 SOP 页和待拍板' },
  };
}

// 侧栏的页 → 要哪些数据源（任一接上就显示）；不在这里的页一直显示
const TAB_NEEDS = {
  overview: ['registry'],
  audit: ['registry'],
  traffic: ['plausible', 'ga4', 'gsc', 'bing'],
  data: ['siteStats'],
  works: ['siteStats'],
  users: ['siteStats'],
  orders: ['orders'],
  mail: ['mail'],
  links: ['backlinks'],
  sop: ['butler'],
};
// 流量下面的四个小项
const SUB_NEEDS = { plausible: 'plausible', ga4: 'ga4', gsc: 'gsc', bing: 'bing' };

/** 给页面用：每一页显不显示、为什么；设置里选了“全显示”就都显示 */
export function modules() {
  const src = sources();
  const c = config();
  const hidden = new Set(c.hiddenTabs);
  const tabs = {};
  for (const [tab, needs] of Object.entries(TAB_NEEDS)) {
    const on = needs.some((k) => src[k]?.on);
    tabs[tab] = { on, show: (on || c.showAll) && !hidden.has(tab), needs };
  }
  for (const tab of hidden) if (!tabs[tab]) tabs[tab] = { on: true, show: false, needs: [] };
  const subs = Object.fromEntries(Object.entries(SUB_NEEDS).map(([k, s]) => [k, { on: src[s].on, show: src[s].on || c.showAll }]));
  return { tabs, subs, sources: src, showAll: c.showAll };
}
