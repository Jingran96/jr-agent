// 展示模式：要藏的词（src/privacy.mjs）和页面上换字的规则（public/privacy.js 的 pvMasker，放进 vm 里跑，不碰 document）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { privacyTerms } from '../src/privacy.mjs';

const code = fs.readFileSync(new URL('../public/privacy.js', import.meta.url), 'utf8');
const ctx = {};
vm.runInNewContext(`${code}\n;globalThis.__t = { pvMasker };`, ctx);
const { pvMasker } = ctx.__t;

const SITES = [
  { domain: 'demo3d.ai', aliases: [], project: 'demo3d', stats: 'demo3d', repo: 'someone/demo3d', dir: '/x/aicoding/demo3d' },
  { domain: 'demoimg.ai', aliases: ['banana-demo.com'], project: 'demoimg', stats: 'nano-banana', repo: 'someone/demo-repo-1020', dir: '/x/aicoding/nano-banana（DEMOIMG)' },
  { domain: 'veodemo-3.app', aliases: [], project: 'veodemo-3', stats: null, repo: null, dir: null },
  { domain: 'www.sample-3d.si', aliases: [], project: null, stats: null, repo: null, dir: null },
];

test('要藏的词：档案里每个站的域名、去后缀的域名、项目、业务库站名、仓库、文件夹，长的在前', () => {
  const t = privacyTerms(SITES, ['demo3d', 'img.io', '井然管家', 'Google Ads']);
  for (const w of ['demo3d.ai', 'demo3d', 'demoimg.ai', 'demoimg', 'banana-demo.com', 'nano-banana', 'someone/demo-repo-1020', 'demo-repo-1020', 'nano-banana（demoimg)', 'veodemo-3.app', 'veodemo-3', 'sample-3d', 'img.io']) {
    assert.ok(t.includes(w), w);
  }
  // 项目列表里不是网站的不藏
  assert.ok(!t.includes('井然管家'));
  assert.ok(!t.includes('google ads'));
  assert.deepEqual(t, [...t].sort((a, b) => b.length - a.length || a.localeCompare(b)));
  assert.equal(new Set(t).size, t.length);
});

const mask = pvMasker(privacyTerms(SITES, []));

test('站名、域名换成星号，不分大小写，网址和子域名里的也换', () => {
  assert.equal(mask('demo3d.ai 今天 1,234 人'), '**** 今天 1,234 人');
  assert.equal(mask('Demo3D 的注册'), '**** 的注册');
  assert.equal(mask('demo3d的订单'), '****的订单');
  assert.equal(mask('https://www.demo3d.ai/pricing'), 'https://www.****/pricing');
  assert.equal(mask('banana-demo.com 搬到了 demoimg.ai。'), '**** 搬到了 ****。');
  assert.equal(mask('someone/demo3d'), '****');
});

test('站名只是别的词的一截时不换：后面接“-字母”（像 veo-3-fast 这种模型名）、更长的词', () => {
  assert.equal(mask('veodemo-3-fast 生成了 3 个'), 'veodemo-3-fast 生成了 3 个');
  assert.equal(mask('veodemo-3 生成了 3 个'), '**** 生成了 3 个');
  assert.equal(mask('mydemo3d'), 'mydemo3d');
  assert.equal(mask('demo3dx'), 'demo3dx');
});

test('金额：数字换成 ***，币种留着；不是钱的数不动', () => {
  assert.equal(mask('$1,234.56 + ¥238.19'), '$*** + ¥***');
  assert.equal(mask('合计 HK$5 和 JP¥1200'), '合计 HK$*** 和 JP¥***');
  assert.equal(mask('纵轴 $12K'), '纵轴 $***');
  assert.equal(mask('12K USD，30 元'), '*** USD，*** 元');
  assert.equal(mask('新用户付 $0.00'), '新用户付 $***');
  assert.equal(mask('访客 1,234，跳出率 45%，8 块'), '访客 1,234，跳出率 45%，8 块');
  assert.equal(mask('3 元素'), '3 元素');
});

test('邮箱整个换掉，版本号不当邮箱', () => {
  assert.equal(mask('来信 support@demo3d.ai'), '来信 ***@***');
  assert.equal(mask('客户 jane.doe+1@gmail.com 付了 $9.90'), '客户 ***@*** 付了 $***');
  assert.equal(mask('react@18.3.1'), 'react@18.3.1');
});

test('没有词表也能换金额和邮箱', () => {
  const m = pvMasker([]);
  assert.equal(m('demo3d.ai $5 a@b.co'), 'demo3d.ai $*** ***@***');
});
