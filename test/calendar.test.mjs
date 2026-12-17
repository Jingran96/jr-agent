// SOP 打卡和日历每天汇总的测试：用临时目录，不碰真实数据，也不调用模型。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-cal-'));
const BUTLER = path.join(TMP, 'butler');
const SOP_FILE = path.join(BUTLER, 'library', 'sop', 'daily.md');
const SOP_TEXT = `---
id: sop-daily
items:
  - {name: 新词巡检, freq: daily, owner: 哥飞专家, done: null, link: "https://new.web.cafe/", link_name: "新词, 看板"}
  - {name: 外链提交（须 ran Jr 点头后开始）, freq: daily, owner: 牛马外链, done: null, link: "https://example.com/a?x=1,2"}
  - {name: 周对比, freq: weekly, owner: GSC/Bing 流量专家, done: null, link: null}
  - {name: SEO 审查, freq: weekly, owner: SEO 审查专家, done: null, link: 线上页面}
---
# 正文不解析
`;
fs.mkdirSync(path.dirname(SOP_FILE), { recursive: true });
fs.writeFileSync(SOP_FILE, SOP_TEXT);
process.env.JOT_DATA = path.join(TMP, 'data');
process.env.JOT_BUTLER = BUTLER;

const { mondayOf, parseSopItems, setSop, sopDays, sopHistory, sopItems, sopView } = await import('../src/sop.mjs');
const { askLine, buildDays, commitLine, gridRange, monthTotals, shortProject } = await import('../src/calendar.mjs');
const { cleanTitle } = await import('../src/activity.mjs');

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const NOW = new Date('2026-11-06T10:30:00+08:00');

test('SOP 清单：引号里的逗号、备注、非链接都解析对', () => {
  const items = parseSopItems(SOP_TEXT);
  assert.deepEqual(items.map((x) => x.label), ['新词巡检', '外链提交', '周对比', 'SEO 审查']);
  assert.equal(items[0].link_name, '新词, 看板');
  assert.equal(items[1].remark, '须 ran Jr 点头后开始');
  assert.equal(items[1].needs_ok, true);
  assert.equal(items[1].link, 'https://example.com/a?x=1,2');
  assert.equal(items[2].freq, 'weekly');
  assert.equal(items[2].link, null);
  assert.equal(items[3].link, null, '线上页面不是网址，不当链接');
  assert.deepEqual(parseSopItems('没有 frontmatter'), []);
});

test('打卡：每天的按天记，每周的整周算一次，不改 SOP 文件', () => {
  setSop({ label: '新词巡检', date: '2026-11-06', done: true, now: NOW });
  setSop({ label: '周对比', date: '2026-11-04', done: true, now: NOW });

  const v = sopView('2026-11-06', { now: NOW });
  assert.ok(v.daily.find((x) => x.label === '新词巡检').done_at);
  assert.equal(v.daily.find((x) => x.label === '外链提交').done_at, null);
  assert.ok(v.weekly.find((x) => x.label === '周对比').done_at, '同一周任何一天看都算勾过');
  assert.equal(sopView('2026-11-05', { now: NOW }).daily[0].done_at, null, '每天的项不串到别的天');
  assert.equal(sopView('2026-11-09', { now: NOW }).weekly.find((x) => x.label === '周对比').done_at, null, '下一周重新算');
  assert.equal(sopView('2026-11-09', { now: NOW }).editable, false);

  assert.equal(fs.readFileSync(SOP_FILE, 'utf8'), SOP_TEXT);
  assert.equal(mondayOf('2026-11-08'), '2026-11-02');
  assert.equal(mondayOf('2026-11-02'), '2026-11-02');

  const days = sopDays('2026-11-01', '2026-11-30');
  assert.deepEqual(days['2026-11-06'].done, ['新词巡检']);
  assert.equal(days['2026-11-06'].total, 2);
  assert.deepEqual(days['2026-11-06'].weekly, ['周对比'], '每周的项算在实际勾选的那天');

  setSop({ label: '新词巡检', date: '2026-11-06', done: false, now: NOW });
  assert.equal(sopView('2026-11-06', { now: NOW }).daily[0].done_at, null);
});

test('打卡：拒绝未来日期和不存在的项', () => {
  assert.throws(() => setSop({ label: '新词巡检', date: '2026-11-07', done: true, now: NOW }), /还没到/);
  assert.throws(() => setSop({ label: '不存在', date: '2026-11-06', done: true, now: NOW }), /没有这一项/);
  assert.throws(() => setSop({ label: '新词巡检', date: 'bad', done: true, now: NOW }), /日期/);
  assert.equal(sopItems().length, 4);
});

test('SOP 历史：开始打卡前留白，今天和本周没勾不算漏，拿掉的项还留着', () => {
  const logFile = path.join(process.env.JOT_DATA, 'state', 'sop-log.json');
  const saved = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : null;
  try {
    fs.rmSync(logFile, { force: true });
    const empty = sopHistory({ now: NOW });
    assert.equal(empty.days.length, 30);
    assert.equal(empty.days.at(-1), '2026-11-06');
    assert.equal(empty.days[0], '2026-10-08');
    assert.equal(empty.weeks.length, 12);
    assert.equal(empty.weeks.at(-1), '2026-11-02');
    assert.equal(empty.daily.since, null);
    assert.deepEqual(empty.daily.items.map((x) => [x.label, x.done, x.due, x.last]), [['新词巡检', 0, 0, null], ['外链提交', 0, 0, null]]);

    fs.writeFileSync(logFile, JSON.stringify({
      daily: {
        '2026-11-03': { 新词巡检: '2026-11-03T09:00:00+08:00' },
        '2026-11-04': { 新词巡检: '2026-11-06T08:00:00+08:00', 旧检查: '2026-11-04T09:00:00+08:00' },
        '2026-11-06': { 新词巡检: '2026-11-06T09:00:00+08:00' },
      },
      weekly: {
        '2026-10-19': { 周对比: '2026-10-23T10:00:00+08:00' },
        '2026-11-02': { SEO审查旧名: '2026-11-03T10:00:00+08:00' },
      },
    }));
    const h = sopHistory({ now: NOW });
    assert.equal(h.daily.since, '2026-11-03');
    const row = (side, label) => side.items.find((x) => x.label === label);
    // 11-03、04、05 过完了，加上今天勾了的 11-06，一共该做 4 次，做了 3 次
    assert.deepEqual([row(h.daily, '新词巡检').done, row(h.daily, '新词巡检').due, row(h.daily, '新词巡检').last], [3, 4, '2026-11-06']);
    // 今天没勾：只算过完的 3 天，不算今天漏了
    assert.deepEqual([row(h.daily, '外链提交').done, row(h.daily, '外链提交').due, row(h.daily, '外链提交').last], [0, 3, null]);
    assert.equal(row(h.daily, '新词巡检').marks['2026-11-04'], '2026-11-06T08:00:00+08:00', '补勾记在所属那天，时间是实际勾的时候');
    assert.equal(row(h.daily, '旧检查').removed, true);
    assert.deepEqual([row(h.daily, '旧检查').done, row(h.daily, '旧检查').due], [1, 0], '拿掉的项只记做了几次');
    assert.equal(row(h.daily, '外链提交').removed, undefined);

    assert.equal(h.weekly.since, '2026-10-19');
    // 10-19、10-26 两周过完了，本周还没勾不算
    assert.deepEqual([row(h.weekly, '周对比').done, row(h.weekly, '周对比').due, row(h.weekly, '周对比').last], [1, 2, '2026-10-23']);
    assert.equal(row(h.weekly, 'SEO审查旧名').removed, true);
    assert.equal(row(h.weekly, 'SEO 审查').due, 2);

    // 超出窗口：第一次打卡在 30 天以前，整段都算，窗口外的不进计数；拿掉的项不再出现
    fs.writeFileSync(logFile, JSON.stringify({ daily: { '2026-09-01': { 新词巡检: '2026-09-01T09:00:00+08:00', 旧检查: '2026-09-01T09:00:00+08:00' } }, weekly: {} }));
    const old = sopHistory({ now: NOW });
    assert.deepEqual([row(old.daily, '新词巡检').done, row(old.daily, '新词巡检').due, row(old.daily, '新词巡检').last], [0, 29, '2026-09-01']);
    assert.equal(row(old.daily, '旧检查'), undefined);
    assert.equal(fs.readFileSync(SOP_FILE, 'utf8'), SOP_TEXT);
  } finally {
    fs.rmSync(logFile, { force: true });
    if (saved !== null) fs.writeFileSync(logFile, saved);
  }
});

test('问过的话：筛掉 agent 派的任务和路径，链接只留域名', () => {
  assert.equal(askLine('现在这个跑起来，主要消耗哪些token'), '现在这个跑起来，主要消耗哪些token');
  for (const noise of ['READ-ONLY 调研', '# Task', 'You are a reviewer', '你是审查专家', '你在 ~/aicoding/x，只改这个仓库', 'Task in repo', '/Users/x/a.md', 'src/app/page.tsx', '']) {
    assert.equal(askLine(noise), null, noise);
  }
  assert.equal(askLine('https://example.com/docs/a'), '发来链接 example.com');
  assert.equal(askLine('https://example.com/docs/a 帮我看下这个'), '帮我看下这个（example.com）');
  assert.equal(askLine('看下 https://a.com/1 和 https://b.com/2'), '看下 和（a.com）');
});

test('会话标题里的邮箱不露出来', () => {
  const t = cleanTitle('现在 someone.name+1@example.com 还有多少积分？');
  assert.ok(!t.includes('@'));
  assert.ok(t.includes('（邮箱）'));
});

test('Codex 带文件的会话：标题只留真正说的话', () => {
  const head = '# Files mentioned by the user:\n\n## shot.png: /var/folders/x/shot.png\n\n';
  assert.equal(cleanTitle(`${head}## My request:\n怎么出现这个问题啊？`), '怎么出现这个问题啊？');
  assert.equal(cleanTitle(`${head}## My request for Codex:\n看下这张图`), '看下这张图');
  assert.equal(cleanTitle(head), '（只发了文件）');
  assert.equal(askLine(cleanTitle(head)), null);
  assert.equal(cleanTitle('# 普通标题'), '# 普通标题');
  assert.equal(cleanTitle(''), '');
});

test('月历范围和页面格子一致，周一开头', () => {
  assert.deepEqual(gridRange('2026-11'), { start: '2026-10-26', end: '2026-12-06' });
  assert.deepEqual(gridRange('2027-02'), { start: '2027-02-01', end: '2027-02-28' });
  assert.deepEqual(gridRange('2026-12'), { start: '2026-11-30', end: '2027-01-03' });
});

test('项目名和提交标题：去掉分支后缀和前缀', () => {
  assert.equal(shortProject('demoshorts/wt-x'), 'demoshorts');
  assert.equal(shortProject('acme3-run-wt-ad49'), 'acme3-run');
  assert.equal(shortProject('demobanana-2----3.10'), 'demobanana-2');
  assert.equal(shortProject(''), '其他');
  assert.equal(commitLine('fix(blog): 修好读取'), '修好读取');
  assert.equal(commitLine('修好读取'), '修好读取');
});

test('每天汇总：提交按项目折叠，只开会话不算完成，“问”只取当天新开的', () => {
  const rows = [
    { kind: 'git', id: 'a1', date: '2026-11-04', time: '2026-11-04T10:00:00+08:00', project: 'demoshorts/wt-x', title: 'feat: 旧的一次' },
    { kind: 'git', id: 'a2', date: '2026-11-04', time: '2026-11-04T18:00:00+08:00', project: 'demoshorts', title: 'fix: 最新的一次' },
    { kind: 'git', id: 'a2', date: '2026-11-04', time: '2026-11-04T18:00:00+08:00', project: 'demoshorts', title: 'fix: 最新的一次' },
    { kind: 'git', id: 'b1', date: '2026-11-04', time: '2026-11-04T09:00:00+08:00', project: 'acme3', title: '另一个项目' },
    { kind: 'codex', id: 'c1', date: '2026-11-04', time: '2026-11-04T02:00:00Z', project: 'acme3', title: '分支有没有动数据库', note: '新开' },
    { kind: 'claude', id: 'c2', date: '2026-11-04', time: '2026-11-04T03:00:00Z', project: 'acme3', title: '你在 acme3 里只改这个仓库', note: '新开' },
    { kind: 'codex', id: 'c1', date: '2026-11-05', time: '2026-11-05T02:00:00Z', project: 'acme3', title: '分支有没有动数据库', note: '最后活动' },
    { kind: 'git', id: 'z9', date: '2026-10-01', time: '2026-10-01T09:00:00+08:00', project: 'acme3', title: '范围外' },
  ];
  const entries = [
    { id: 'e1', captured_at: '2026-11-04T09:00:00+08:00', title: '看到的好句子', status: 'done', type: '想法', text: '原文' },
    { id: 'e2', captured_at: '2026-11-04T10:00:00+08:00', event_date: '2026-11-08', title: null, status: 'pending', text: '第一行\n第二行' },
    { id: 'e3', captured_at: '2026-11-04T10:00:00+08:00', title: null, status: 'pending', text: '', images: ['a.png'] },
    { id: 'e4', captured_at: '2026-11-04T11:00:00+08:00', title: null, status: 'pending', sensitive: true, text: 'key sk-abcdefghijklmnopqrstuvwx1234' },
  ];
  const sop = { '2026-11-04': { done: ['新词巡检'], total: 2, weekly: ['周对比'] }, '2026-12-25': { done: ['x'], total: 2, weekly: [] } };
  // 一张卡来自两条记录也只算一件；不做了的不算
  const tasks = [
    { id: 'T-0001', title: '做完的', status: 'done', done_at: '2026-11-05T09:00:00+08:00', due: '2026-11-03', sources: ['e1', 'e2'] },
    { id: 'T-0002', title: '到期没做', status: 'open', due: '2026-11-06', sources: ['e0', 'e1'] },
    { id: 'T-0003', title: '不做了', status: 'dropped', due: '2026-11-06', sources: ['e1'] },
  ];
  const days = buildDays({ rows, entries, tasks, sop, start: '2026-10-26', end: '2026-12-06' });

  const d4 = days['2026-11-04'];
  assert.equal(d4.commit_total, 3);
  assert.deepEqual(d4.commits[0], { project: 'demoshorts', count: 2, title: '最新的一次' });
  assert.equal(d4.sessions, 2);
  assert.deepEqual(d4.asks, ['分支有没有动数据库']);
  assert.deepEqual(d4.sop, { done: ['新词巡检'], total: 2 });
  assert.deepEqual(d4.weekly, ['周对比']);
  assert.deepEqual(d4.notes.map((n) => n.title).slice(0, 3), ['看到的好句子', '第一行', '图片']);
  assert.ok(!d4.notes[3].title.includes('sk-abc'), '含密钥的手记不能原样露出');

  const d5 = days['2026-11-05'];
  assert.equal(d5.commit_total, 0);
  assert.equal(d5.sessions, 1, '继续聊也算当天有会话');
  assert.deepEqual(d5.asks, [], '同一句话不在后面的日子重复');
  assert.deepEqual(d5.todos_done, ['做完的']);
  assert.deepEqual(days['2026-11-06'].due, [{ text: '到期没做', entry_id: 'e1' }]);
  assert.equal(days['2026-11-08'].notes[0].moved, true);
  assert.equal(days['2026-10-01'], undefined);
  assert.equal(days['2026-12-25'], undefined);

  assert.deepEqual(monthTotals({ rows, entries, ym: '2026-11' }), { commits: 3, sessions: 2, notes: 4 });
});

