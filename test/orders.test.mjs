// 订单页（src/orders.mjs）：业务库的订单（共享脚本的 orders 指标）和飞书群里的付款通知卡片合成一张表。
// 卡片照各站 src/notification/feishu.ts 拼的样子造；业务库用假的 site-stats 脚本；飞书归档是临时目录里的 SQLite。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-orders-')));
const DATA = path.join(tmp, 'data');
const AI = path.join(tmp, 'aicoding');
const SITES = path.join(tmp, 'sites.json');
const CARDS = path.join(tmp, 'feishu-cards.sqlite');
const STATS = path.join(tmp, 'site-stats.mjs');
Object.assign(process.env, { JOT_DATA: DATA, JOT_AICODING: AI, JOT_SITES: SITES, JOT_CARDS_DB: CARDS, JOT_SITE_STATS: STATS, TZ: 'Asia/Shanghai' });
for (const d of [DATA, AI]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ projects: [] }));
fs.writeFileSync(SITES, JSON.stringify({ sites: [
  { domain: 'demoimg.ai', status: 'live', project: 'demoimg', stats: 'nano-banana', template: 'mksaas' },
  { domain: 'demo3d.ai', status: 'live', project: 'demo3d', stats: 'demo3d', template: 'shipany' },
] }));

// “几分钟前”按今天已经过了多久缩放（最多 100 分钟），刚过 0 点跑测试也都落在今天
const midnight = new Date();
midnight.setHours(0, 0, 0, 0);
const span = Math.max(0.5, Math.min(100, (Date.now() - midnight) / 60e3 - 0.2));
const ago = (min) => new Date(Date.now() - (min / 100) * span * 60e3);
const utc = (d) => d.toISOString().slice(0, 19); // 库里的样子：UTC、不带时区
// 假的共享脚本：--list 列两个站；demo3d 的 orders 给两单
const dbRows = [
  { order_no: 'h-2', paid_at: utc(ago(20)), amount: 990, currency: 'usd', paid_amount: 990, paid_currency: 'usd', product: 'Starter', plan: 'Starter', pay_type: 'one-time', pay_interval: null, provider: 'stripe', credits: 300, first_paid: true, customer_name: 'Evie', customer_email: 'evie@example.com', country: 'NL', invoice_url: null, src_source: 'chatgpt', src_referrer: 'https://t.co/example' },
  { order_no: 'h-1', paid_at: utc(ago(90)), amount: 3990, currency: 'usd', paid_amount: 4390, paid_currency: 'usd', product: 'Creator', plan: 'Creator', pay_type: 'renew', pay_interval: 'month', provider: 'stripe', credits: 1200, first_paid: false, customer_name: 'Jos', customer_email: 'jos@example.com', country: 'fr', invoice_url: 'https://invoice.stripe.com/i/x' },
];
// people 指标：demo3d 注册了三个人（一个付了、一个下单没付、一个昨天的），两张没付成的单（同一个人，后来付了一张）
const hourOf = (d) => `${utc(d).slice(0, 13)}:00:00`;
const people = {
  signups: [
    { signup_at: utc(ago(60)), name: 'Ann', email: 'ann@example.com', email_verified: true, locale: 'en', tasks: 3, credits_left: 0, orders_all: 2, orders_paid: 0, paid_cents: '0', paid_currency: null, last_order_at: utc(ago(30)), last_order_status: 'failed', last_order_amount: 2399, last_order_currency: 'USD', last_order_product: 'Pro', src_source: null, src_referrer: 'google.com', src_landing: '/zh' },
    { signup_at: utc(ago(80)), name: 'Bo', email: 'bo@example.com', email_verified: true, locale: 'zh', tasks: 9, credits_left: 1200, orders_all: 1, orders_paid: 1, paid_cents: '990', paid_currency: 'usd', last_order_at: utc(ago(70)), last_order_status: 'paid', last_order_amount: 990, last_order_currency: 'usd', last_order_product: 'Starter' },
    { signup_at: utc(new Date(midnight.getTime() - 3600e3)), name: 'Cy', email: 'cy@example.com', email_verified: false, tasks: 0, credits_left: 100, orders_all: 0, orders_paid: 0, paid_cents: '0' },
  ],
  stages: [
    { hour: hourOf(new Date(midnight.getTime() - 3600e3)), signups: 1, used: 0, ordered: 0, paid: 0 },
    { hour: hourOf(ago(70)), signups: 5, used: 3, ordered: 2, paid: 1 },
  ],
  checkouts: [
    { order_no: 'c-2', created_at: utc(ago(30)), status: 'failed', amount: 2399, currency: 'usd', product: 'Pro', pay_type: 'subscription', pay_interval: 'month', provider: 'stripe', customer_name: 'Ann', customer_email: 'ann@example.com', signup_at: utc(ago(60)), tasks_before: 3, credits_left: 0, user_paid: 0 },
    { order_no: 'c-1', created_at: utc(ago(50)), status: 'created', amount: 990, currency: 'usd', product: 'Starter', pay_type: 'one-time', provider: 'stripe', customer_name: 'Bo', customer_email: 'bo@example.com', signup_at: utc(ago(80)), tasks_before: 9, credits_left: 1200, user_paid: 1, later_paid_at: utc(ago(20)), later_order_no: 'h-2', later_amount: 990, later_currency: 'usd', later_product: 'Starter' },
  ],
};
fs.writeFileSync(STATS, `const a = process.argv.slice(2);
if (a.includes('--list')) { console.log('demo3d\\thost\\nnano-banana\\thost'); process.exit(0); }
const site = a[a.indexOf('--site') + 1];
const metric = a[a.indexOf('--metric') + 1];
if (site !== 'demo3d') { console.error('查询失败（42883）：function stats.recent_orders(integer, integer) does not exist'); process.exit(1); }
if (metric === 'people') { console.log(JSON.stringify({ site, metric, rows: [], ...${JSON.stringify(people)} })); process.exit(0); }
console.log(JSON.stringify({ site, metric: 'orders', rows: ${JSON.stringify(dbRows)} }));
`);

const { parseCard, parseMoney, parseCnTime, cardOrder, brandDomain, ordersBoard, ordersTool, money, classifySource, cardChannel, orderWindow, dbOrder, channelMix, ORDERS_PAST_DAYS, peopleBoard, dbSignup, dbCheckout, signupStage, userSite, usersBoard } = await import('../src/orders.mjs');

/** 照 feishu.ts 的 buildOrderCard 拼一张卡片（发出去时的原样） */
function rawCard({ title = 'DEMOIMG 订单支付成功', type = '🆕 新订阅', who = '✨ 首次付费客户', amount = 'US$29.90', paidAt, account = 'Kelly Chen / kelly@example.com', country = '德国 (DE)', product = 'Pro Monthly (price_123)', orderId = 'cs_test_1', invoice = 'https://invoice.stripe.com/i/acct/abc', insights = null } = {}) {
  const short = (label, value) => ({ is_short: true, text: { tag: 'lark_md', content: `**${label}**\n${value}` } });
  return JSON.stringify({
    config: { wide_screen_mode: true },
    header: { template: 'green', title: { tag: 'plain_text', content: title } },
    elements: [
      { tag: 'div', fields: [short('订单类型', type), short('客户属性', who), short('支付金额', amount), short('支付时间', paidAt), short('客户', account), short('客户国家', country), short('支付渠道', 'Stripe')] },
      { tag: 'hr' },
      { tag: 'div', text: { tag: 'lark_md', content: `**商品 / 套餐**\n${product}` } },
      { tag: 'div', text: { tag: 'lark_md', content: `**订单 ID**\n${orderId.replace(/_/g, '\\_')}\n\n**客户 ID**\ncus\\_9` } },
      { tag: 'div', text: { tag: 'lark_md', content: '**计费周期**\nmonth\n\n**计费原因**\nsubscription\\_create' } },
      ...(insights ? [{ tag: 'hr' }, { tag: 'div', fields: Object.entries(insights).map(([k, v]) => short(k, v)) }] : []),
      ...(invoice ? [{ tag: 'div', text: { tag: 'lark_md', content: `[查看账单](${invoice})` } }] : []),
    ],
  });
}
const cnTime = (d) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'medium', hour12: false }).format(d);

test('卡片：发出去时的原样，取出每一项和账单链接', () => {
  const c = parseCard(rawCard({ paidAt: '2026年12月6日 16:10:52' }));
  assert.equal(c.title, 'DEMOIMG 订单支付成功');
  assert.equal(c.fields['订单类型'], '🆕 新订阅');
  assert.equal(c.fields['支付金额'], 'US$29.90');
  assert.equal(c.fields['客户'], 'Kelly Chen / kelly@example.com');
  assert.equal(c.fields['订单 ID'], 'cs_test_1', '转义的下划线还原');
  assert.equal(c.fields['计费原因'], 'subscription_create');
  assert.equal(c.invoice_url, 'https://invoice.stripe.com/i/acct/abc');
});

test('卡片：消息接口读回来的渲染样子（json_card），同一行拆成几段也接得上', () => {
  let id = 0;
  const t = (content, bold) => ({ id: String(++id), property: { content, textAlign: 'left', ...(bold ? { textStyle: { attributes: ['bold'] } } : {}) }, tag: 'plain_text' });
  const br = () => ({ id: String(++id), property: {}, tag: 'br' });
  const md = (...elements) => ({ id: String(++id), property: { elements, lines: 0, originTag: 'lark_md' }, tag: 'markdown' });
  const pair = (label, ...value) => [t(label, true), br(), ...value];
  const card = {
    body: { elements: [
      { id: 'f', property: { fields: [
        { isShort: true, text: md(...pair('订单类型', t('🔁 订阅续费'))) },
        { isShort: true, text: md(...pair('客户属性', t('👤 老客户'))) },
        { isShort: true, text: md(...pair('支付金额', t('US$99.00'))) },
        { isShort: true, text: md(...pair('支付时间', t('2026年12月6日 00:47:23'))) },
        { isShort: true, text: md(...pair('客户', t('Ann Lee / '), { id: 'm', property: { content: 'ann@example.com', url: { url: 'mailto:ann@example.com' } }, tag: 'link' })) },
        { isShort: true, text: md(...pair('客户国家', t('中国 (CN)'))) },
      ] }, tag: 'div' },
      { id: 'h', property: {}, tag: 'hr' },
      { id: 'p', property: { text: md(...pair('商品 / 套餐', t('Credit package: premium (premium_credits)'))) }, tag: 'div' },
      { id: 'o', property: { text: md(...pair('订单 ID', t('pay_1')), br(), br(), ...pair('账单编号', t('inv_1'))) }, tag: 'div' },
      { id: 'l', property: { text: md({ id: 'k', property: { content: '查看账单', url: { url: 'https://live.dodopayments.com/invoices/payments/pay_1' } }, tag: 'link' }) }, tag: 'div' },
    ] },
    config: {},
    header: { id: 'hd', property: { template: 'green', title: { id: 'tt', property: { content: 'DEMOIMG 订单支付成功' }, tag: 'plain_text' } }, tag: 'card_header' },
  };
  const c = parseCard(JSON.stringify({ json_card: JSON.stringify(card), json_attachment: {}, card_schema: 1 }));
  assert.equal(c.title, 'DEMOIMG 订单支付成功');
  assert.equal(c.fields['订单类型'], '🔁 订阅续费');
  assert.equal(c.fields['支付时间'], '2026年12月6日 00:47:23');
  assert.equal(c.fields['订单 ID'], 'pay_1');
  assert.equal(c.fields['账单编号'], 'inv_1');
  assert.equal(c.invoice_url, 'https://live.dodopayments.com/invoices/payments/pay_1');
  const o = cardOrder(c, { sent: 1, sites: [{ domain: 'demoimg.ai', project: 'nano-banana', aliases: [] }] });
  assert.equal(o.domain, 'demoimg.ai');
  assert.equal(o.type, 'renew');
  assert.equal(o.first, false);
  assert.equal(o.amount, 9900);
  assert.equal(o.country, 'CN');
  assert.equal(o.at, '2026-12-05T16:47:23.000Z');
  assert.equal(o.name, 'Ann Lee');
  assert.equal(o.email, 'ann@example.com', '邮箱被认成 mailto 链接也只取字');
  assert.equal(o.product, 'Credit package: premium');
});

test('卡片：飞书压过的简化版也认，不像付款通知的不要', () => {
  const simple = JSON.stringify({ title: 'DEMOIMG 订单支付成功', elements: [[{ tag: 'text', text: '订单类型\n🔁 订阅续费' }], [{ tag: 'text', text: '支付金额\n¥238.19' }], [{ tag: 'a', text: '查看账单', href: 'https://pay.example.com/inv/1' }]] });
  const c = parseCard(simple);
  assert.equal(c.fields['订单类型'], '🔁 订阅续费');
  assert.equal(c.fields['支付金额'], '¥238.19');
  assert.equal(c.invoice_url, 'https://pay.example.com/inv/1');
  assert.equal(parseCard(JSON.stringify({ header: { title: { content: '每日报表' } }, elements: [] })), null);
  assert.equal(parseCard('不是 JSON'), null);
});

test('金额和时间', () => {
  assert.deepEqual(parseMoney('US$29.90'), { minor: 2990, currency: 'usd' });
  assert.deepEqual(parseMoney('¥238.19'), { minor: 23819, currency: 'cny' });
  assert.deepEqual(parseMoney('JP¥3,000'), { minor: 3000, currency: 'jpy' });
  assert.deepEqual(parseMoney('€9.90'), { minor: 990, currency: 'eur' });
  assert.deepEqual(parseMoney('USD 12.50'), { minor: 1250, currency: 'usd' });
  assert.equal(parseMoney('未提供'), null);
  assert.equal(new Date(parseCnTime('2026年12月6日 16:10:52')).toISOString(), '2026-12-06T08:10:52.000Z');
  assert.equal(parseCnTime('-'), null);
  assert.equal(money(2990, 'usd'), '$29.90');
  assert.equal(money(3000, 'jpy'), 'JP¥3000');
});

test('一张卡片 → 一单：站名对到域名，新客、国家、类型', () => {
  const sites = [{ domain: 'demoimg.ai', project: 'demoimg' }, { domain: 'demo3d.ai', project: 'demo3d' }];
  assert.equal(brandDomain('DEMOIMG', sites), 'demoimg.ai');
  assert.equal(brandDomain('Demo3D', sites), 'demo3d.ai');
  const o = cardOrder(parseCard(rawCard({ paidAt: '2026年12月6日 16:10:52' })), { sent: 1, id: 'om_1', sites });
  assert.equal(o.domain, 'demoimg.ai');
  assert.equal(o.at, '2026-12-06T08:10:52.000Z');
  assert.equal(o.amount, 2990);
  assert.equal(o.currency, 'usd');
  assert.equal(o.type, 'subscription');
  assert.equal(o.first, true);
  assert.equal(o.country, 'DE');
  assert.equal(o.name, 'Kelly Chen');
  assert.equal(o.email, 'kelly@example.com');
  assert.equal(o.product, 'Pro Monthly', 'Price ID 不要');
  const r = cardOrder(parseCard(rawCard({ type: '🔁 订阅续费', who: '👤 老客户', country: '未提供', account: 'kelly@example.com', paidAt: '-' })), { sent: Date.parse('2026-12-01T00:00:00Z'), sites });
  assert.equal(r.type, 'renew');
  assert.equal(r.first, false);
  assert.equal(r.country, null);
  assert.equal(r.name, null);
  assert.equal(r.at, '2026-12-01T00:00:00.000Z', '卡片上没有付款时间就用发出时间');
});

test('订单页：业务库的和飞书的合在一起，同一个站以业务库为准，飞书重发的只算一次', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(CARDS);
  db.exec(`create table chats (chat_id text primary key, name text, synced_at text, error text);
    create table cards (message_id text primary key, chat_id text, sent_at integer, updated_at integer, sender_type text, sender_id text, content text, fetched_at text);
    create table runs (id integer primary key autoincrement, started_at text, finished_at text, chats integer, fetched integer, error text);`);
  db.prepare('insert into chats values (?, ?, ?, ?)').run('oc_1', '订单通知', new Date().toISOString(), null);
  const add = db.prepare('insert into cards (message_id, chat_id, sent_at, content) values (?, ?, ?, ?)');
  const t = ago(45);
  add.run('om_1', 'oc_1', t.getTime(), rawCard({ paidAt: cnTime(t) }));
  add.run('om_2', 'oc_1', t.getTime() + 5000, rawCard({ paidAt: cnTime(t) })); // webhook 重发
  add.run('om_3', 'oc_1', ago(10).getTime(), rawCard({ title: 'Demo3D 订单支付成功', paidAt: cnTime(ago(10)), orderId: 'x' })); // 库里有了，不要
  add.run('om_4', 'oc_1', ago(5).getTime(), JSON.stringify({ header: { title: { content: '部署成功' } }, elements: [] }));
  db.close();

  const b = await ordersBoard({ days: 1 });
  assert.deepEqual(b.orders.map((o) => `${o.source}:${o.domain}:${o.order_no}`), ['db:demo3d.ai:h-2', 'feishu:demoimg.ai:cs_test_1', 'db:demo3d.ai:h-1']);
  assert.deepEqual(b.orders[0].source_conflict, {
    source: { key: 'ai', label: 'AI', detail: 'chatgpt' },
    referrer: { key: 'social', label: '社交', detail: 't.co' },
  });
  assert.deepEqual(b.orders[0].channel, b.orders[0].source_conflict.referrer);
  assert.equal(b.orders[0].src.source, 'chatgpt');
  assert.equal(b.orders[0].src.referrer, 'https://t.co/example');
  assert.deepEqual(b.channels, [
    { key: 'social', label: '社交', orders: 1 },
    { key: 'unknown', label: '没记到', orders: 2 },
  ]);
  assert.equal(b.orders[2].country, 'FR');
  assert.equal(b.orders[2].type, 'renew');
  assert.deepEqual(b.today, { orders: 3, first: 2, returning: 1, money: { usd: 990 + 2990 + 3990 } });
  const demoimg = b.sites.find((s) => s.domain === 'demoimg.ai');
  assert.equal(demoimg.source, 'feishu');
  assert.equal(demoimg.orders, 1);
  assert.equal(b.sites.find((s) => s.domain === 'demo3d.ai').orders, 2);
  assert.equal(b.feishu.available, true);
  assert.equal(b.feishu.chats[0].name, '订单通知');

  const text = await ordersTool({ days: 1 });
  assert.match(text, /合计：3 单 \$79\.70（新客 2、老客 1）/);
  assert.match(text, /社交 1、没记到 2/);
  assert.match(text, /来源 社交 t\.co/);
  assert.match(text, /来源冲突（记录的来源 AI chatgpt，引荐站 社交 t\.co）/);
  assert.match(text, /demoimg\.ai \$29\.90 新订阅 新客 DE Pro Monthly — Kelly Chen kelly@example\.com/);
  assert.match(text, /demo3d\.ai \$39\.90（实付 \$43\.90） 续费 老客 FR/);
  assert.match(await ordersTool({ site: 'demoimg', days: 1 }), /合计：1 单 \$29\.90/);
  await assert.rejects(ordersTool({ site: 'nosuch' }), /站点档案里没有/);
});

test('来源归类：付费、AI、搜索、社交、邮件、引荐、直接访问、没记到', () => {
  const k = (x) => classifySource(x).key;
  assert.equal(k({ source: 'chatgpt.com' }), 'ai');
  assert.deepEqual(classifySource({ source: 'chatgpt', referrer: 'https://t.co/abc' }), { key: 'social', label: '社交', detail: 't.co' });
  assert.equal(k({ source: 'chatgpt.com', referrer: 'https://www.google.com/' }), 'search');
  assert.equal(k({ source: 'google', referrer: 'https://x.com/' }), 'social');
  assert.equal(k({ source: 'chatgpt', referrer: 'https://accounts.google.com/' }), 'ai');
  assert.equal(k({ source: 'chatgpt', referrer: 'https://t.co/link', medium: 'cpc' }), 'paid');
  assert.equal(k({ source: 'chatgpt', referrer: 'https://t.co/link', click: 'gclid' }), 'paid');
  assert.equal(k({ source: 'chatgpt', referrer: '(none)' }), 'ai');
  assert.equal(k({ referrer: 'https://gemini.google.com/app' }), 'ai'); // 先算 AI，不算 Google
  assert.equal(k({ source: 'google.com' }), 'search'); // shipany 站没 utm 时把引荐站存进了 utm_source
  assert.deepEqual(classifySource({ referrer: 'https://www.bing.com/search?q=x' }), { key: 'search', label: '自然搜索', detail: 'bing.com' });
  assert.deepEqual(classifySource({ source: 'google', medium: 'cpc', referrer: 'https://www.google.com/' }), { key: 'paid', label: '付费广告', detail: 'google / cpc' });
  assert.equal(k({ source: 'google_ads' }), 'paid');
  assert.equal(k({ referrer: 'google.com', click: 'gclid' }), 'paid');
  assert.equal(k({ source: 'x.com' }), 'social');
  assert.equal(k({ referrer: 'https://t.co/abc' }), 'social');
  assert.equal(k({ source: 'newsletter', medium: 'email' }), 'email');
  assert.deepEqual(classifySource({ source: 'theresanaiforthat' }), { key: 'referral', label: '引荐', detail: 'theresanaiforthat' });
  assert.equal(k({ referrer: 'https://blog.example.com/post' }), 'referral');
  assert.equal(k({ landing: '/pricing' }), 'direct');
  assert.equal(k({ source: '(none)', referrer: '(none)', landing: '(unknown)' }), 'unknown');
  assert.equal(k({}), 'unknown');
  assert.deepEqual(channelMix([{ channel: { key: 'unknown' } }, { channel: { key: 'ai' } }, { channel: { key: 'ai' } }, {}]).map((c) => `${c.label}${c.orders}`), ['AI2', '没记到2']);
});

test('卡片上写好的来源：认出是哪一类，注册后才记到的做个记号', () => {
  assert.deepEqual(cardChannel('🔍 自然搜索 · google.com'), { key: 'search', label: '自然搜索', detail: 'google.com', late: false });
  assert.deepEqual(cardChannel('🤖 AI · chatgpt.com（注册后才记到）'), { key: 'ai', label: 'AI', detail: 'chatgpt.com', late: true });
  assert.deepEqual(cardChannel('💰 付费广告 · google / cpc'), { key: 'paid', label: '付费广告', detail: 'google / cpc', late: false });
  assert.equal(cardChannel('⌨️ 直接访问').key, 'direct');
  assert.deepEqual(cardChannel('💰 付费广告 · chatgpt / paid → /'), { key: 'paid', label: '付费广告', detail: 'chatgpt / paid', late: false, landing: '/' });
  assert.deepEqual(cardChannel('⌨️ 直接访问（注册后才记到）'), { key: 'direct', label: '直接访问', detail: '', late: true });
  assert.equal(cardChannel('❔ 没记到').key, 'unknown');
  assert.equal(cardChannel('-'), null);
  assert.equal(cardChannel(undefined), null);
});

test('卡片 → 一单：第几单、来源、落地页、注册时间、付款前生成', () => {
  const card = rawCard({ paidAt: '2026年12月6日 16:10:52', insights: {
    第几单: '第 3 单',
    来源: '🤖 AI · chatgpt.com',
    最近来源: '🔍 自然搜索 · google.com',
    落地页: '/ai-image-editor',
    引荐站: 'chatgpt.com',
    广告系列: '-',
    首次访问: '2026年12月3日 09:00:00',
    注册时间: '2026年12月3日 09:05:00（付款前 3 天 7 小时）',
    付款前生成: '12 次（图片 10、视频 2）',
    常用模型: 'nano-banana-pro 8、sora-2 2',
    付款前用掉积分: '120 积分',
  } });
  const o = cardOrder(parseCard(card), { sites: [{ domain: 'demoimg.ai', project: 'demoimg' }] });
  assert.equal(o.seq, 3);
  assert.equal(o.first, true); // 客户属性照卡片上写的
  assert.deepEqual(o.channel, { key: 'ai', label: 'AI', detail: 'chatgpt.com', late: false });
  assert.equal(o.last_channel.key, 'search');
  assert.deepEqual(o.src, { source: null, medium: null, campaign: null, landing: '/ai-image-editor', referrer: 'chatgpt.com', first_visit: '2026-12-03T01:00:00.000Z' });
  assert.equal(o.signup_at, '2026-12-03T01:05:00.000Z');
  assert.equal(o.tasks_before, 12);
  assert.equal(o.tasks_text, '12 次（图片 10、视频 2）');
  assert.equal(o.models, 'nano-banana-pro 8、sora-2 2');
  assert.equal(o.credits_before, '120 积分');
  assert.equal(o.source_conflict, null);
  // 旧卡片没有这几项：都是空，不出错
  const old = cardOrder(parseCard(rawCard({ paidAt: '2026年12月6日 16:10:52' })), { sites: [] });
  assert.equal(old.seq, null);
  assert.equal(old.channel, null);
  assert.equal(old.signup_at, null);
  assert.equal(old.source_conflict, null);
});

test('订单来源冲突按引荐站计，保留原始来源，排除付费和站内回跳', () => {
  const site = { site: 'example', domain: 'x.com' };
  const cases = [
    { source: 'chatgpt.com', referrer: 'https://www.reddit.com/r/example', expected: 'social' },
    { source: 'x', referrer: 'https://chat.openai.com', expected: 'ai' },
    { source: 'chatgpt', referrer: 'https://chat.openai.com' },
    { source: 'x', referrer: 'https://t.co/example' },
    { source: 'chatgpt', referrer: 'https://app.x.com/' },
    { source: 'chatgpt', referrer: 'https://accounts.google.com/' },
    { source: 'chatgpt', referrer: 'https://blog.example.com/' },
    { source: 'campaign-name', referrer: 'https://t.co/example' },
    { source: 'chatgpt', referrer: '(none)' },
    { source: null, referrer: 'https://t.co/example' },
    { source: 'google', medium: 'cpc', referrer: 'https://t.co/example' },
  ];
  for (const { source, medium, referrer, expected } of cases) {
    const o = dbOrder({ src_source: source, src_medium: medium, src_referrer: referrer }, site);
    assert.equal(o.source_conflict?.referrer.key, expected, `${source} / ${medium || ''} / ${referrer}`);
    if (expected) assert.deepEqual(o.channel, o.source_conflict.referrer);
  }
  const card = rawCard({ paidAt: '2026年12月6日 16:10:52', insights: {
    来源: '🤖 AI · chatgpt.com（注册后才记到）', 引荐站: 't.co', 最近来源: '🔍 自然搜索 · google.com',
  } });
  const o = cardOrder(parseCard(card), { sites: [{ domain: 'demoimg.ai', project: 'demoimg' }] });
  assert.deepEqual(o.channel, { key: 'social', label: '社交', detail: 't.co', late: true });
  assert.equal(o.last_channel.key, 'search');
  assert.deepEqual(o.source_conflict, {
    source: { key: 'ai', label: 'AI', detail: 'chatgpt.com' },
    referrer: { key: 'social', label: '社交', detail: 't.co' },
  });
});

test('库里的一行 → 一单：第几单、累计、注册时间、来源归类', () => {
  const o = dbOrder({ order_no: 'h-9', paid_at: '2026-12-06T07:25:41', amount: 990, currency: 'usd', pay_type: 'one-time', order_seq: 2, user_orders: 3, user_paid_cents: '3970', signup_at: '2026-12-01T05:57:31', tasks_before: 14,
    src_source: null, src_medium: null, src_campaign: null, src_landing: '/de', src_referrer: 'google.com', src_first_visit: null }, { site: 'demo3d', domain: 'demo3d.ai' });
  assert.equal(o.seq, 2);
  assert.equal(o.first, false); // 没给 first_paid 时按第几单算
  assert.equal(o.user_orders, 3);
  assert.equal(o.user_paid, 3970); // bigint 读回来是字符串
  assert.equal(o.signup_at, '2026-12-01T05:57:31.000Z');
  assert.equal(o.tasks_before, 14);
  assert.deepEqual(o.channel, { key: 'search', label: '自然搜索', detail: 'google.com' });
  assert.equal(o.src.landing, '/de');
  // 装的是旧版函数：新的几项都没有
  const old = dbOrder({ order_no: 'x', paid_at: '2026-12-06T07:25:41', first_paid: true }, { site: 'a', domain: 'a.com' });
  assert.equal(old.seq, null);
  assert.equal(old.first, true);
  assert.equal(old.channel.key, 'unknown');
});

test('按天看：某一天 0 点到第二天 0 点，带上前一天；超出范围、写错的不要', () => {
  const now = new Date('2026-12-06T15:00:00+08:00');
  const w = orderWindow({ day: '2026-12-04', now });
  assert.equal(w.day, '2026-12-04');
  assert.equal(w.n, 1);
  assert.equal(w.start.toISOString(), '2026-12-03T16:00:00.000Z');
  assert.equal(w.end.toISOString(), '2026-12-04T16:00:00.000Z');
  assert.equal(w.prevStart.toISOString(), '2026-12-02T16:00:00.000Z');
  assert.equal(w.utcDays, 5); // 往回两天、前一天、再多两天盖住 UTC
  assert.equal(orderWindow({ day: '2026-12-06', now }).day, null); // 今天按“今天”算
  assert.equal(orderWindow({ days: 7, now }).n, 7);
  assert.throws(() => orderWindow({ day: '2026-12-07', now }), /还没到/);
  assert.throws(() => orderWindow({ day: '2026-02-30', now }), /日期要写成/);
  assert.throws(() => orderWindow({ day: '2026-01-01', now }), new RegExp(`${ORDERS_PAST_DAYS} 天以内`));
  assert.equal(w.prevEnd.toISOString(), w.start.toISOString());
});

test('看几天：再往前同样长的一段用来比，截到 n 天前的这个时候；90 天不比', () => {
  const now = new Date('2026-12-06T15:00:00+08:00');
  const w = orderWindow({ days: 7, now });
  assert.equal(w.start.toISOString(), '2026-11-29T16:00:00.000Z'); // 11/30 0 点
  assert.equal(w.prevStart.toISOString(), '2026-11-22T16:00:00.000Z'); // 11/23 0 点
  assert.equal(w.prevEnd.toISOString(), '2026-11-29T07:00:00.000Z'); // 11/29 15:00，和现在一样长
  assert.equal(w.utcDays, 16);
  const today = orderWindow({ days: 1, now });
  assert.equal(today.prevStart.toISOString(), '2026-12-04T16:00:00.000Z'); // 昨天 0 点
  assert.equal(today.prevEnd.toISOString(), '2026-12-05T07:00:00.000Z'); // 昨天 15:00
  assert.equal(orderWindow({ days: 30, now }).utcDays, 62);
  const q = orderWindow({ days: 90, now });
  assert.equal(q.prevStart, null);
  assert.equal(q.prevEnd, null);
  assert.equal(q.utcDays, 92);
});

test('走到哪一步：付过 > 下过单 > 生成过 > 只注册', () => {
  assert.equal(signupStage({ tasks: 0, orders_all: 0, orders_paid: 0 }), 'signup');
  assert.equal(signupStage({ tasks: 4 }), 'used');
  assert.equal(signupStage({ tasks: 0, orders_all: 1 }), 'ordered');
  assert.equal(signupStage({ tasks: 9, orders_all: 3, orders_paid: 1 }), 'paid');
});

test('库里的一行 → 一个注册的人、一张没付成的单', () => {
  const s = dbSignup({ signup_at: '2026-12-11T17:03:09', name: 'Ann', email: 'a@x.com', email_verified: true, tasks: 0, orders_all: '1', orders_paid: 0, paid_cents: '0', last_order_at: '2026-12-11T17:19:07', last_order_status: 'created', last_order_amount: 2399, last_order_currency: 'USD', last_order_product: 'Pro', src_referrer: 'bing.com', src_landing: '/zh' }, { site: 'h', domain: 'h.ai', project: 'h' });
  assert.equal(s.at, '2026-12-11T17:03:09.000Z');
  assert.equal(s.stage, 'ordered');
  assert.equal(s.paid_cents, 0);
  assert.deepEqual(s.last, { at: '2026-12-11T17:19:07.000Z', status: 'created', amount: 2399, currency: 'usd', product: 'Pro' });
  assert.equal(s.channel.key, 'search');
  const forwarded = { src_source: 'chatgpt', src_referrer: 'https://t.co/forwarded' };
  for (const makeRow of [dbSignup, dbCheckout]) {
    const row = makeRow(forwarded, { site: 'h', domain: 'h.ai' });
    assert.equal(row.channel.key, 'social');
    assert.equal(row.source_conflict.source.key, 'ai');
  }
  const c = dbCheckout({ order_no: 'o1', created_at: '2026-12-11T18:51:12', status: 'completed', amount: 14388, currency: 'usd', pay_type: 'one_time', pay_interval: 'one-time', later_paid_at: null }, { site: 'h', domain: 'h.ai' });
  assert.equal(c.state, 'failed');
  assert.equal(c.type, 'one-time');
  assert.equal(c.interval, null);
  assert.equal(c.later, null);
  assert.equal(dbCheckout({ status: 'pending' }, { site: 'h', domain: 'h.ai' }).state, 'open');
  assert.equal(dbCheckout({ status: 'created' }, { site: 'h', domain: 'h.ai' }).state, 'unpaid');
});

test('新注册和下单没付：截到这段时间，带上项目；mksaas 的站列出来说一声', async () => {
  const b = await peopleBoard({ days: 1 });
  assert.deepEqual(b.signups.map((s) => `${s.name}:${s.stage}`), ['Ann:ordered', 'Bo:paid']); // Cy 是昨天的
  assert.deepEqual(b.checkouts.map((c) => `${c.order_no}:${c.state}:${c.later?.order_no || ''}`), ['c-2:failed:', 'c-1:unpaid:h-2']);
  assert.equal(b.checkouts[0].project, 'demo3d');
  assert.equal(b.stages.length, 1);
  assert.deepEqual({ ...b.stages[0], hour: undefined }, { project: 'demo3d', domain: 'demo3d.ai', hour: undefined, signups: 5, used: 3, ordered: 2, paid: 1 });
  const h = b.sites.find((s) => s.site === 'demo3d');
  assert.equal(h.signups, 5);
  assert.equal(h.error, undefined);
  assert.equal(b.sites.find((s) => s.site === 'nano-banana').mksaas, true);
  const two = await peopleBoard({ days: 2 });
  assert.equal(two.signups.length, 3);
  assert.equal(two.stages.reduce((a, g) => a + g.signups, 0), 6);
});

test('用户页：一个站的注册用户，和成功、失败、没付合在一起的付款记录', async () => {
  const b = await usersBoard({ site: 'demo3d.ai', days: 1 });
  assert.equal(b.domain, 'demo3d.ai');
  assert.deepEqual(b.signups.map((s) => `${s.name}:${s.credits_left}:${s.orders_paid}`), ['Ann:0:0', 'Bo:1200:1']);
  // 新的在前：20 分钟前成功、30 分钟前失败、50 分钟前没付、90 分钟前成功
  assert.deepEqual(b.payments.map((p) => `${p.order_no}:${p.state}`), ['h-2:paid', 'c-2:failed', 'c-1:unpaid', 'h-1:paid']);
  assert.equal(b.payments[0].channel.key, 'social');
  assert.equal(b.payments[0].source_conflict.source.detail, 'chatgpt');
  assert.deepEqual([b.people.ok, b.orders.ok, b.total_signups], [true, true, 5]);
  assert.deepEqual(b.list.map((s) => s.domain), ['demo3d.ai', 'demoimg.ai']);
});

test('用户页：站写域名、库名、项目名都认；没写只给名单；没有的站报 404；mksaas 的站没有注册用户', async () => {
  for (const q of ['demo3d.ai', 'DEMO3D', 'www.demo3d.ai']) assert.equal(userSite(q)?.domain, 'demo3d.ai', q);
  assert.equal(userSite('demoimg')?.domain, 'demoimg.ai');
  const none = await usersBoard();
  assert.equal(none.site, null);
  assert.equal(none.list.length, 2);
  await assert.rejects(usersBoard({ site: 'nope.com' }), (e) => e.status === 404);
  const m = await usersBoard({ site: 'demoimg.ai', days: 1 });
  assert.equal(m.people.ok, false);
  assert.equal(m.people.mksaas, true);
  assert.ok(m.payments.every((p) => p.state === 'paid' && p.domain === 'demoimg.ai'));
});
