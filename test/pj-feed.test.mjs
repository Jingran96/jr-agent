// 项目动态：一件事一条、上线了没有、后来上线、等你做、提交翻译。造的数据，不碰真实记录，不调模型。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.JOT_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-feed-'));
const { buildFeed, latestOf, liveWord, plainTitle, section } = await import('../src/pj-feed.mjs');
const { commitZh, parseLines, translateCommits } = await import('../src/commit-zh.mjs');
test.after(() => fs.rmSync(process.env.JOT_DATA, { recursive: true, force: true }));

const entry = (id, at, title, text, x = {}) => ({ id, captured_at: `2026-12-${at}+08:00`, title, text, type: '记录', project: 'shop', ...x });
const feed = (x) => buildFeed({ since: '2026-12-01', today: '2026-12-14', ...x });
const all = (f) => f.days.flatMap((d) => d.events);

test('liveWord：上线、没上线、没提交、说不清', () => {
  for (const s of ['七语首页上线', 'PR #33 已合并发布，旧链接核验通过', '6172aaa 已部署，图标均显示', '线上核验通过']) assert.equal(liveWord(s), 'live', s);
  for (const s of ['预览检查通过，未合并上线或测试付费链路', '本地版未提交、未上线', '仅本机预览', '草稿通过预览核验', '龙模型压到 12.7MB，待上线', '尚未提交或上线', '已提交未推送']) assert.equal(liveWord(s), 'local', s);
  assert.equal(liveWord('本地测试通过，改动未提交'), 'dirty');
  assert.equal(liveWord('译文未经审阅，未提交索引'), null, '没提交的是索引，不是代码');
  for (const s of ['满 8 条再上线', '决定是否上线', '上线后复查排名', '同意就说“上线”']) assert.equal(liveWord(s), null, s);
  assert.equal(liveWord('后端已上线，前端未上线'), null, '两种都有，不猜');
  assert.equal(liveWord('两站的上线时间对比', { body: true }), null, '正文里顺口提到不算');
  assert.equal(liveWord('合并为 49ab272，生产部署 READY', { body: true }), 'live');
});

test('plainTitle：去掉开头的编号，只剩“合并并上线”时留着 PR 号', () => {
  assert.equal(plainTitle('PR #10补混元3.6英文页导出表'), '补混元3.6英文页导出表');
  assert.equal(plainTitle('c377c44 生产部署上线'), '生产部署上线');
  assert.equal(plainTitle('PR #24/#25关闭审核并下线Qwen'), '关闭审核并下线Qwen');
  assert.equal(plainTitle('做完 T-0953 修复标题重复后缀'), '修复标题重复后缀');
  assert.equal(plainTitle('2692c5d上线，关联官方X账号'), '关联官方X账号');
  assert.equal(plainTitle('PR #43–45 合并并上线'), 'PR #43–45 合并并上线');
  assert.equal(plainTitle('首页4张样图上线'), '首页4张样图上线');
  assert.equal(plainTitle('1024×768首屏修复'), '1024×768首屏修复');
});

test('section：取正文里的一段，到下一个小标题为止', () => {
  const t = '项目 一句话\n做了什么：改了首页。\n又改了定价。\n结果和证据：已上线\n下一步：\n- [我] 看看';
  assert.equal(section(t, '做了什么'), '改了首页。\n又改了定价。');
  assert.equal(section(t, '结果和证据'), '已上线');
  assert.equal(section(t, '没有的'), '');
});

test('一件事一条：自动写的“做完了”并进正式记录，勾掉的待办一天一行，提交会话放后面', () => {
  const f = feed({
    entries: [
      entry('a', '08T21:34:06', '标题后缀去重上线', '做了什么：改标题。\n结果和证据：提交 73a7631e9e7b9b 已上线', { summary: '线上核验通过' }),
      entry('b', '08T21:34:08', '做完 T-0953 修复标题重复后缀', 'T-0953 做完了：修复标题重复后缀\n证据：shop@73a7631e9e7b, Ready'),
      entry('c', '09T10:00:00', '做完 T-0960 换掉旧图标', 'T-0960 做完了：换掉旧图标\n证据：线上核对过新图标'),
      entry('old', '01T00:00:00', '范围外', '', { captured_at: '2026-11-01T00:00:00+08:00' }),
    ],
    tasks: [
      { id: 'T-0953', title: '修复标题重复后缀', status: 'done', done_at: '2026-12-08T21:34:08+08:00', sources: ['b'] },
      { id: 'T-0970', title: '核对访问量', status: 'done', done_at: '2026-12-08T09:00:00+08:00', sources: ['old'] },
    ],
    rows: [
      { kind: 'git', id: '11111111', date: '2026-12-08', time: '2026-12-08T21:00:00+08:00', title: 'feat(i18n): add Portuguese' },
      { kind: 'git', id: '22222222', date: '2026-12-08', time: '2026-12-08T21:01:00+08:00', title: 'feat(i18n): add Portuguese' },
      { kind: 'codex', id: 'x', date: '2026-12-07', time: '2026-12-07T08:00:00+08:00', title: '只读 查一下代码' },
      { kind: 'claude', id: 'y', date: '2026-12-07', time: '2026-12-07T09:00:00+08:00', title: '首页按钮设计合理吗？' },
    ],
    zh: { 22222222: '新增葡萄牙语' },
  });
  assert.deepEqual(f.days.map((d) => d.date), ['2026-12-09', '2026-12-08', '2026-12-07']);
  assert.deepEqual(all(f).map((x) => x.id), ['c', 'a'], 'b 和 a 说的是同一个提交，不再单列');
  assert.equal(all(f)[0].title, '换掉旧图标', '没有正式记录的，自动写的那条自己成一件事');
  assert.equal(all(f)[0].summary, '线上核对过新图标');
  assert.equal(all(f)[0].state, 'live');
  const d8 = f.days[1];
  assert.deepEqual(d8.closed, ['核对访问量'], '页面上勾掉的；b 关掉的那件不再重复');
  assert.deepEqual(d8.commits.map((c) => [c.id, c.zh]), [['22222222', '新增葡萄牙语']], '标题一样的提交只列一次');
  assert.deepEqual(f.days[2].talks.map((t) => [t.who, t.ask]), [['claude', '首页按钮设计合理吗？'], ['codex', '']], 'agent 派出去的任务不当成你问的话');
  assert.deepEqual(f.counts, { n: 2, live: 2, you: 0 });
});

test('写的时候没上线，同一个 PR 后来上线了；等你做的挂在最近提到它的那条上', () => {
  const f = feed({
    entries: [
      entry('a', '13T03:27:00', 'PR #43 修正退款说明', '做了什么：改说明。\n结果和证据：https://github.com/o/shop/pull/43 ，未合并', { summary: 'PR 未合并' }),
      entry('b', '14T04:54:00', 'PR #42–44 合并并上线', '做了什么：上线三个 PR。\n结果和证据：https://github.com/o/shop/pull/42 、/43 、/44 均已合并'),
      entry('c', '14T05:00:00', 'PR #50 新弹窗', '做了什么：弹窗', { summary: '本地测试通过，未上线' }),
      entry('d', '14T06:00:00', '39站点击复盘', '结果和证据：线上核对过', { type: '复盘' }),
    ],
    tasks: [
      { id: 'T-0001', title: '看弹窗', status: 'open', executor: 'human', due: '2026-12-15', sources: ['a', 'c'] },
      { id: 'T-0002', title: '推索引', status: 'open', executor: 'agent', sources: ['b'] },
      { id: 'T-0003', title: '等你批的', status: 'proposed', executor: 'human', sources: ['b'] },
    ],
  });
  const by = Object.fromEntries(all(f).map((x) => [x.id, x]));
  assert.deepEqual([by.a.state, by.a.later], ['local', '2026-12-14']);
  assert.deepEqual([by.b.state, by.b.prs.map((p) => p.url.split('/').at(-1))], ['live', ['42', '43', '44']]);
  assert.deepEqual([by.c.state, by.c.later], ['local', null]);
  assert.equal(by.d.state, null, '复盘谈不上上线');
  assert.deepEqual(by.c.you, [{ id: 'T-0001', text: '看弹窗', due: '2026-12-15' }]);
  assert.deepEqual([by.a.you, by.b.you], [[], []], 'agent 的、还没批的不算等你做');
  const l = latestOf(f, '2026-12-14');
  assert.equal(l.event.id, 'd');
  assert.equal(l.event.date, '2026-12-14');
  assert.deepEqual(l.week, { n: 4, live: 1, you: 1 });
});

test('记录和任务里的密钥遮掉', () => {
  const key = 'sk-abcdefghijklmnopqrstuvwx123456';
  const f = feed({ entries: [entry('a', '14T01:00:00', `换密钥 ${key}`, `做了什么：换成 ${key}`)], tasks: [{ id: 'T-1', title: `停用 ${key}`, status: 'open', executor: 'human', sources: ['a'] }] });
  assert.ok(!JSON.stringify(f).includes(key));
});

test('提交翻译：只翻英文的、翻过的不再问、没翻出来的留着', async () => {
  assert.deepEqual([...parseLines('1. 修好登录\n废话\n3、加葡语\n9. 超出\n2. still english', 3)], [[1, '修好登录'], [3, '加葡语']]);
  const list = [
    { id: 'aaaaaaaa', title: 'fix: login', zh: '' },
    { id: 'bbbbbbbb', title: 'feat: add pt', zh: '' },
    { id: 'cccccccc', title: '修好首页', zh: '' },
    { id: 'dddddddd', title: 'chore: x', zh: '翻过了' },
  ];
  const asked = [];
  const run = async ({ prompt }) => {
    asked.push(prompt);
    return { text: asked.length === 1 ? '1. 修好登录' : '1. 新增葡萄牙语' };
  };
  assert.deepEqual(await translateCommits(list, { run }), { done: 1, left: 1 });
  assert.ok(asked[0].includes('1. fix: login') && asked[0].includes('2. feat: add pt') && !asked[0].includes('chore: x'));
  assert.deepEqual(await translateCommits(list, { run }), { done: 1, left: 0 });
  assert.ok(!asked[1].includes('login'), '翻过的不再问');
  assert.deepEqual(commitZh(), { aaaaaaaa: '修好登录', bbbbbbbb: '新增葡萄牙语' });
  assert.deepEqual(await translateCommits(list, { run }), { done: 0, left: 0 });
  assert.equal(asked.length, 2);
  await assert.rejects(translateCommits([{ id: 'eeeeeeee', title: 'fix: y' }], { run: async () => ({ text: '' }) }), /没翻出来/);
  await assert.rejects(translateCommits([{ id: 'eeeeeeee', title: 'fix: y' }], { run: async () => { throw new Error('超时'); } }), /超时/);
  assert.deepEqual(await translateCommits([{ id: 'eeeeeeee', title: 'fix: y' }], { run: async () => ({ text: '1. 修好 y' }) }), { done: 1, left: 0 }, '失败后还能再点');
});
