// 站点标签：档案里的模板、支付、语言、品类怎么读，代码里的语言怎么认，.env 里的支付怎么猜（不读出密钥），
// 经验卡挑“同类站”时怎么按模板和支付对。全在临时目录里，不碰真实档案，不联网。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-sitetags-'));
const DATA = path.join(TMP, 'data');
const AICODING = path.join(TMP, 'aicoding');
Object.assign(process.env, { JOT_DATA: DATA, JOT_AICODING: AICODING, JOT_BUTLER: path.join(TMP, 'no-butler'), JOT_SITES: path.join(TMP, 'sites.json') });
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ projects: ['shipsite', 'mksite', 'plain', 'nopay'] }));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(AICODING, rel)), { recursive: true });
  fs.writeFileSync(path.join(AICODING, rel), text);
};
// 三个 ShipAny 站都装着 Creem 和 Stripe 两家的包（ShipAny 就是这样），mksite 是 MkSaaS，plain 没写模板
for (const name of ['shipsite', 'nopay', 'plain']) {
  fs.mkdirSync(path.join(AICODING, name, '.git'), { recursive: true });
  write(`${name}/package.json`, JSON.stringify({ name: name === 'plain' ? 'plain' : 'shipany-next', dependencies: { next: '16', stripe: '18', '@creem_io/nextjs': '1', 'better-auth': '1.7' } }));
}
fs.mkdirSync(path.join(AICODING, 'mksite', '.git'), { recursive: true });
write('mksite/package.json', JSON.stringify({ name: 'mksite', dependencies: { next: '16', stripe: '18' } }));
write('shipsite/src/config/locale/index.ts', "export const localeNames: any = {\n  en: 'English',\n  'zh-TW': '繁體中文',\n  ja: '日本語',\n};\n\nexport const locales = Object.keys(localeNames);\n");
write('nopay/src/config/locale/index.ts', "export const locales = ['en', 'zh', 'es'];\n");
write('mksite/src/config/website.tsx', "export const websiteConfig = {\n  i18n: {\n    defaultLocale: 'en',\n    locales: {\n      en: { flag: '🇺🇸', name: 'English' },\n      ko: {\n        flag: '🇰🇷',\n        name: '한국어',\n      },\n    },\n  },\n};\n");
// .env：shipsite 指定了默认那家；nopay 两家的密钥都填了；plain 只填了 Dodo，Stripe 那行是空的
write('shipsite/.env', 'DEFAULT_PAYMENT_PROVIDER=creem\nSTRIPE_SECRET_KEY=sk_live_should_never_print\n');
write('nopay/.env.production', 'CREEM_API_KEY=creem_secret\nSTRIPE_SECRET_KEY=sk_secret\n');
write('plain/.env', 'DODO_API_KEY=dodo_secret\nSTRIPE_SECRET_KEY=\n');

fs.writeFileSync(process.env.JOT_SITES, JSON.stringify({ sites: [
  { domain: 'ship.com', project: 'shipsite', dir: path.join(AICODING, 'shipsite'), template: 'shipany-two', payment: 'stripe', category: '视频' },
  { domain: 'nopay.com', project: 'nopay', dir: path.join(AICODING, 'nopay'), template: 'shipany-two', locales: 5 },
  { domain: 'mk.com', project: 'mksite', dir: path.join(AICODING, 'mksite'), template: 'mksaas', payment: ['creem', 'stripe', 'bad value!'], locales: ['en', 'ko', 'x_y'] },
  { domain: 'plain.com', project: 'plain', dir: path.join(AICODING, 'plain'), template: 'blank', payment: 'none' },
  { domain: 'imgacme-2.com', models: { 'seedance-2': 'Seedance 2' } },
  { domain: 'other-2.example' },
] }));

const R = await import('../src/registry.mjs');
const S = await import('../src/sitetags.mjs');
const L = await import('../src/lessons.mjs');

test('档案：模板、支付、语言、品类照写的读；支付写一个、写几个、写 none 都认，乱写的丢掉', () => {
  const by = Object.fromEntries(R.registrySites().map((s) => [s.domain, s]));
  assert.equal(by['ship.com'].template, 'shipany-two');
  assert.deepEqual(by['ship.com'].payment, ['stripe']);
  assert.equal(by['ship.com'].category, '视频');
  assert.equal(by['nopay.com'].payment, null, '没写是不知道');
  assert.equal(by['nopay.com'].localeCount, 5);
  assert.deepEqual(by['mk.com'].payment, ['creem', 'stripe']);
  assert.deepEqual(by['mk.com'].locales, ['en', 'ko']);
  assert.deepEqual(by['plain.com'].payment, [], 'none 是写了不收款');
});

test('代码里的语言：ShipAny 的数组和 Object.keys(localeNames) 都认，MkSaaS 的 website.tsx 只数最外一层', () => {
  assert.deepEqual(S.codeLocales(path.join(AICODING, 'shipsite')), ['en', 'zh-TW', 'ja']);
  assert.deepEqual(S.codeLocales(path.join(AICODING, 'nopay')), ['en', 'zh', 'es']);
  assert.deepEqual(S.codeLocales(path.join(AICODING, 'mksite')), ['en', 'ko']);
  assert.equal(S.codeLocales(path.join(AICODING, 'plain')), null);
  assert.equal(S.codeLocales(null), null);
});

test('全景页的标签：档案写了的为准，语言没写读代码；写成短字', () => {
  const ship = S.siteTags(R.registrySite('ship.com'));
  assert.equal(ship.template, 'shipany');
  assert.deepEqual(ship.locales, ['en', 'zh-TW', 'ja']);
  assert.equal(ship.locales_from, 'code');
  assert.deepEqual(S.tagsLine(ship), ['ShipAny', 'Stripe', '3 种语言', '视频']);
  assert.deepEqual(S.tagsLine(S.siteTags(R.registrySite('nopay.com'))), ['ShipAny', '5 种语言'], '支付没写就不写，档案写的个数为准');
  assert.deepEqual(S.tagsLine(S.siteTags(R.registrySite('mk.com'))), ['MkSaaS', 'Creem + Stripe', '2 种语言']);
  assert.deepEqual(S.tagsLine(S.siteTags(R.registrySite('plain.com'))), ['不收款'], 'blank 模板不写');
});

test('.env 里的支付：DEFAULT_PAYMENT_PROVIDER 为准；只填了一家就是它；几家都填了不确定；空值不算；不把密钥带出来', () => {
  assert.deepEqual(S.envPayment(path.join(AICODING, 'shipsite')).payment, ['creem']);
  const both = S.envPayment(path.join(AICODING, 'nopay'));
  assert.deepEqual(both.payment.sort(), ['creem', 'stripe']);
  assert.equal(both.unsure, true);
  assert.deepEqual(S.envPayment(path.join(AICODING, 'plain')).payment, ['dodo']);
  assert.equal(S.envPayment(path.join(AICODING, 'mksite')), null);
  assert.doesNotMatch(JSON.stringify([S.envPayment(path.join(AICODING, 'shipsite')), both]), /secret|sk_/);
});

test('品类按名字猜：先看域名，imgacme-2 挂着视频模型也是图片；名字里没有就看模型', () => {
  assert.equal(S.guessCategory(R.registrySite('imgacme-2.com')), '图片');
  assert.equal(S.guessCategory({ domain: 'wan-2.example', models: {} }), '视频');
  assert.equal(S.guessCategory({ domain: 'plain.example', models: { 'kling-3': 'Kling 3' } }), '视频');
  assert.equal(S.guessCategory({ domain: 'foo.com', models: {} }), null);
});

test('建议（离线）：只列档案缺的；不确定的支付不进待写；档案和 .env 对不上标出来', async () => {
  const rows = Object.fromEntries((await S.suggestTags({ offline: true })).map((r) => [r.domain, r]));
  assert.equal(rows['ship.com'].payment.differs, true, '档案写 Stripe，.env 默认是 Creem');
  assert.deepEqual(rows['ship.com'].todo, {}, '档案都写了');
  assert.equal(rows['nopay.com'].payment.unsure, true);
  assert.equal(rows['nopay.com'].todo.payment, undefined, '不确定的不建议写');
  assert.equal(rows['nopay.com'].todo.locales, undefined, '语言不进待写');
  assert.deepEqual(rows['imgacme-2.com'].todo, { category: '图片' });
});

test('经验挑同类站：ShipAny 的只给 ShipAny 站；档案写了支付就只信档案；不知道模板的站不因模板被排除', () => {
  const lesson = (text, projects = []) => ({ projects, tags: L.tagsOf(text) });
  const ship = lesson('ShipAny 站读 ai_task 的时间要按 UTC');
  const creem = lesson('Creem 的 webhook 要验签名');
  const shipCreem = lesson('ShipAny 接 Creem 时回调地址要带语言前缀');
  const scope = (l, p) => L.scopeOf(l, p, L.projectProfile(p));

  assert.ok(L.projectProfile('shipsite').stack.has('shipany'));
  assert.ok(!L.projectProfile('shipsite').stack.has('creem'), '档案写了 Stripe，装着的 Creem 包不算');
  assert.ok(L.projectProfile('nopay').stack.has('creem'), '档案没写支付，按 package.json');
  assert.ok(L.projectProfile('mksite').stack.has('mksaas'));
  assert.ok(L.projectProfile('plain').unsure.has('template'));

  assert.equal(scope(ship, 'shipsite'), 'family');
  assert.equal(scope(ship, 'mksite'), null, 'MkSaaS 站不带 ShipAny 的坑');
  assert.equal(scope(ship, 'plain'), 'general', '模板不知道：不按模板排除');
  assert.equal(scope(creem, 'shipsite'), null, '用 Stripe 的站不带 Creem 的坑');
  assert.equal(scope(creem, 'nopay'), 'family');
  assert.equal(scope(creem, 'mksite'), 'family', '档案写了两家');
  assert.equal(scope(shipCreem, 'mksite'), null, '两组都讲到：模板对不上就不带');
  assert.equal(scope(shipCreem, 'nopay'), 'family');
  assert.equal(scope(shipCreem, 'shipsite'), null, '模板对上了，支付对不上');
  assert.equal(scope(creem, 'plain'), null, '写了不收款的站不带支付平台的坑');
});
