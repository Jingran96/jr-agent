// 主线：要事走一圈 定 → 做 → 验 → 沉、准则怎么挑给 agent、建议怎么挑、Agent 理出来的怎么核对、反馈怎么记。
// 全在临时目录里，不碰真实数据，不调模型。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-focus-'));
const DATA = path.join(TMP, 'data');
const ENV = { JOT_DATA: DATA, JOT_AICODING: path.join(TMP, 'aicoding'), JOT_BUTLER: path.join(TMP, 'no-butler') };
Object.assign(process.env, ENV);
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(ENV.JOT_AICODING, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ projects: ['shopapp', 'blue', 'green'] }));

const F = await import('../src/focus.mjs');
const FA = await import('../src/focus-ai.mjs');
const T = await import('../src/tasks.mjs');
const L = await import('../src/lessons.mjs');
const { addEntry, Index } = await import('../src/store.mjs');

after(() => fs.rmSync(TMP, { recursive: true, force: true }));
beforeEach(() => {
  for (const d of ['tasks', 'lessons', 'state', 'entries', '.dedupe']) fs.rmSync(path.join(DATA, d), { recursive: true, force: true });
  fs.rmSync(path.join(DATA, 'focus.json'), { force: true });
});

const NOW = new Date('2026-12-04T10:00:00+08:00');
const idx = () => {
  const i = new Index();
  i.refresh();
  return i;
};

test('要事走一圈：没写闭环标准是“先定清楚”，挂上待办在推进，待办做完等你验证，闭环要证据，沉淀出准则', () => {
  const a = T.createTask({ title: '修好 shopapp 上传 413', project: 'shopapp', kind: 'do', executor: 'agent' });
  const b = T.createTask({ title: '线上实测上传 20MB 图片', project: 'shopapp', kind: 'check', executor: 'human' });

  const g = F.createGoal({ title: 'shopapp 生成页上传稳定可用', why: '用户上传失败就走了', projects: ['shopapp', '不存在的站'], tasks: [a.id] }, { now: NOW });
  assert.equal(g.id, 'G-0001');
  assert.deepEqual(g.projects, ['shopapp'], '不认识的项目名丢掉');
  let v = F.goalView(F.readFocus().goals[0], idx(), { now: NOW });
  assert.equal(v.stage, 'plan');
  assert.equal(v.hint, '先写清怎么算闭环');

  F.updateGoal(g.id, { done_when: '线上传 20MB 图片三次都成功' }, { now: NOW });
  F.linkTasks(g.id, [b.id], { now: NOW });
  v = F.goalView(F.readFocus().goals[0], idx(), { now: NOW });
  assert.equal(v.stage, 'doing');
  assert.deepEqual(v.progress, { done: 0, total: 2 });
  assert.deepEqual(v.steps.map((s) => s.state), ['done', 'cur', 'todo', 'todo']);
  assert.equal(v.counts.mine, 1, '只有用户能做的算“要你做”');

  // 同一张卡不能挂在两件进行中的要事上
  assert.throws(() => F.createGoal({ title: '另一件', tasks: [a.id] }), /已经挂在 G-0001/);

  T.finishTask(a.id, { evidence: 'PR #12 合并，413 不再出现', by: 'codex', record: false });
  T.finishTask(b.id, { evidence: '三次都成功', by: '我', record: false });
  const i = idx();
  v = F.goalView(F.readFocus().goals[0], i, { now: NOW });
  assert.equal(v.stage, 'verify');
  assert.equal(v.needs_you, true);
  assert.equal(F.focusCounts(i, { now: NOW }).verify, 1);
  // 闭环表单预填：做完的待办各自的证据
  assert.match(F.goalDetail(i, g.id, { now: NOW }).evidence_hint, /PR #12 合并/);

  assert.throws(() => F.closeGoal(g.id, { evidence: '  ' }), /闭环要写证据/);
  const closed = F.closeGoal(g.id, { evidence: '线上传了三次 20MB 都成功', takeaway: '改了存储或上传相关配置，上线前实测一次大文件上传' }, { now: NOW });
  assert.equal(closed.status, 'closed');
  assert.equal(closed.rule, 'R-0001');
  const r = F.readFocus().rules[0];
  assert.equal(r.from.kind, 'goal');
  assert.equal(r.from.ref, 'G-0001');
  assert.deepEqual(r.projects, ['shopapp'], '默认跟着要事的项目');
  v = F.goalView(F.readFocus().goals[0], idx(), { now: NOW });
  assert.equal(v.stage, 'settled');
  assert.deepEqual(v.steps.map((s) => s.state), ['done', 'done', 'done', 'done']);

  // 闭环了的要事不再占着卡；重新打开会再占
  F.createGoal({ title: '另一件', tasks: [a.id] });
  assert.throws(() => F.setGoalStatus(g.id, 'active'), /已经挂在 G-0002/);
});

test('闭环时没写沉淀，之后可以补；已沉淀的不能再沉淀', () => {
  const a = T.createTask({ title: '定 blue 的定价', project: 'blue', kind: 'decide' });
  const g = F.createGoal({ title: 'blue 定价定下来', done_when: '定价页上线', tasks: [a.id] });
  F.closeGoal(g.id, { evidence: '定价页上线了' });
  assert.equal(F.readFocus().goals[0].rule, undefined);
  assert.throws(() => F.settleGoal(g.id, { takeaway: '' }), /写一句/);
  const s = F.settleGoal(g.id, { takeaway: '改价格前先看 30 天付费转化，改完盯一周', projects: [] });
  assert.equal(s.rule, 'R-0001');
  assert.deepEqual(F.readFocus().rules[0].projects, [], '传了空数组就是所有项目');
  assert.equal(F.readFocus().rules[0].area, 'money');
  assert.throws(() => F.settleGoal(g.id, { takeaway: '再来一条' }), /已经沉淀成 R-0001/);
});

test('准则：升成准则的候选经验顺手确认；挑给 agent 时只带所有项目的和这个项目的', () => {
  fs.mkdirSync(path.join(DATA, 'lessons'), { recursive: true });
  const les = L.applyLessons({ id: '20261120-100000-aaaa', source: 'codex', project: 'green', captured_at: '2026-11-20T10:00:00+08:00', text: '经验：在升级 Better Auth 时，要先删旧的回跳兼容代码，因为不删验证链接 403' });
  const lid = les.created?.[0] || L.listLessons()[0]?.id;
  assert.ok(lid, '经验卡建出来了');
  assert.equal(L.readLesson(lid).status, 'candidate');

  F.createRule({ text: '升级 Better Auth 先删旧的回跳兼容代码', why: '验证链接 403', lessons: [lid, 'L-9999x'], from: { kind: 'lesson', ref: lid } });
  assert.equal(L.readLesson(lid).status, 'confirmed', '升成准则就是确认过');
  assert.deepEqual(F.readFocus().rules[0].lessons, [lid]);
  assert.equal(F.readFocus().rules[0].area, 'auth');
  F.createRule({ text: 'shopapp 的退款只走 Creem 后台', projects: ['shopapp'] });
  F.createRule({ text: 'blue 上线前跑一遍 pnpm build', projects: ['blue'] });

  const forGreen = F.pickRules({ project: 'green', text: '升级 Better Auth 到 1.7' }).map((r) => r.id);
  assert.deepEqual(forGreen, ['R-0001'], '别的站专属的不带');
  const forShop = F.pickRules({ project: 'shopapp' }).map((r) => r.id);
  assert.deepEqual(forShop, ['R-0002', 'R-0001'], '这个站专属的排前面');
  assert.equal(F.pickRules({ all: true }).length, 3);
  const sec = F.rulesSection(F.pickRules({ project: 'shopapp' }));
  assert.match(sec, /## 你的准则/);
  assert.match(sec, /R-0002［运营与客服］［只管 shopapp］/);
  assert.match(sec, /R-0002 用上了/);

  // 停用的不再带
  F.updateRule('R-0001', { status: 'retired' });
  assert.deepEqual(F.pickRules({ project: 'green' }), []);
  assert.throws(() => F.updateRule('R-0002', { area: 'nope' }), /分类只能是/);
});

test('记录里写“R-0001 用上了 / 不对：原因”：同一条记录不重复算，引号里的不算，复核后清掉', () => {
  F.createRule({ text: '上线后先跑 IndexNow 再去 GSC 点验证' });
  F.createRule({ text: '改价格前先看转化' });
  assert.deepEqual(F.ruleFeedback('R-0001 用上了；R-0002 不对：这个站没付费\n写法是“R-0001 用上了”'), [
    { ref: 'R-0001', used: true, reason: null },
    { ref: 'R-0002', used: false, reason: '这个站没付费' },
  ]);
  const e = { id: '20261201-090000-bbbb', source: 'claude', captured_at: '2026-12-01T09:00:00+08:00', text: '做完了\nR-0001 用上了\nR-0002 不对：这个站没付费' };
  assert.deepEqual(F.applyRuleFeedback(e), { used: ['R-0001'], wrong: ['R-0002'] });
  assert.deepEqual(F.applyRuleFeedback(e), { used: [], wrong: [] }, '同一条记录只算一次');
  let [r1, r2] = F.readFocus().rules;
  assert.deepEqual(r1.used_in, [e.id]);
  assert.equal(r2.wrong_in[0].reason, '这个站没付费');
  assert.match(F.ruleLine(r2), /有人说不对/);
  assert.equal(F.focusCounts(idx()).attention, 1, '被说不对的准则要你看');
  F.updateRule('R-0002', { ok: true });
  [, r2] = F.readFocus().rules;
  assert.deepEqual(r2.wrong_in, []);
});

test('建议：一条记录拆出三件以上的成一组；单件要信号够强；点了“不是”或采纳过的不再提', () => {
  const src = '20261125-100000-cccc';
  for (const t of ['接 Creem 退款回调', '退款后扣回积分', '退款邮件模板']) T.createTask({ title: t, project: 'green', sources: [src] });
  const over = T.createTask({ title: '续费 blue 的域名', project: 'blue', due: '2026-11-30', kind: 'do', executor: 'human' });
  T.createTask({ title: '看一眼 blue 首页', project: 'blue' });
  const i = idx();
  let s = F.goalSuggestions(F.readFocus(), i, { now: NOW });
  const cluster = s.find((x) => x.kind === 'cluster');
  assert.ok(cluster);
  assert.equal(cluster.tasks.length, 3);
  assert.equal(cluster.key, `cluster:${src}`);
  const single = s.find((x) => x.kind === 'task');
  assert.deepEqual(single.tasks, [over.id]);
  assert.match(single.reasons.join(' '), /过期 11-30/);
  assert.equal(s.length, 2, '没信号的单件不提');

  F.dismissSuggestion(single.key);
  s = F.goalSuggestions(F.readFocus(), i, { now: NOW });
  assert.equal(s.length, 1);
  F.undismissSuggestion(single.key);
  F.createGoal({ title: 'green 退款闭环', tasks: cluster.tasks, from: { kind: 'cluster', key: cluster.key } });
  s = F.goalSuggestions(F.readFocus(), idx(), { now: NOW });
  assert.deepEqual(s.map((x) => x.kind), ['task'], '采纳了的那组不再提，挂上的卡也不再单独提');

  const view = F.focusView(idx(), { now: NOW });
  assert.equal(view.goals.length, 1);
  assert.equal(view.growth.weeks.length, 12);
  assert.ok(view.projects.includes('green'));
});

test('Agent 理出来的：编号对不上的去掉，一张卡只给一件，去掉后空了的整条不要', () => {
  const a = T.createTask({ title: 'a', project: 'green' });
  const b = T.createTask({ title: 'b', project: 'green' });
  const tasks = idx().allTasks();
  const lessons = [{ id: 'L-0001' }];
  const out = FA.checkFocusAi({
    goals: [
      { title: 'green 退款闭环', why: 'x', done_when: 'y', projects: ['green', '乱写的站'], task_ids: [a.id, b.id, 'T-9999'] },
      { title: '重复用卡', why: '', done_when: '', projects: [], task_ids: [a.id] },
      { title: '', why: '', done_when: '', projects: [], task_ids: [b.id] },
    ],
    rules: [
      { text: '上线后先实测', why: 'z', area: 'ship', projects: [], lesson_ids: ['L-0001', 'L-0404'] },
      { text: '编的经验', why: '', area: 'nope', projects: [], lesson_ids: ['L-0404'] },
    ],
  }, { tasks, lessons, projects: ['green'] });
  assert.equal(out.goals.length, 1);
  assert.deepEqual(out.goals[0].tasks, [a.id, b.id]);
  assert.deepEqual(out.goals[0].projects, ['green']);
  assert.match(out.goals[0].key, /^ai:[0-9a-f]{12}$/);
  assert.equal(out.rules.length, 1);
  assert.deepEqual(out.rules[0].lessons, ['L-0001']);
  assert.equal(out.dropped, 3);
});

test('接活：任务卡挂在要事上时，执行说明带上这件要事和准则；jot focus / jot rules 也能看', () => {
  const t = T.createTask({ title: '修 shopapp 支付回调', project: 'shopapp', kind: 'do', executor: 'agent', done_when: '回调 200' });
  F.createGoal({ title: 'shopapp 付费链路闭环', why: '付了钱没到账', done_when: '实测付款到账', projects: ['shopapp'], tasks: [t.id] });
  F.createRule({ text: '动支付回调先在测试环境走一遍真实付款', area: 'money' });
  const brief = T.briefTask(T.readTask(t.id), idx(), { now: NOW });
  assert.match(brief, /## 这张卡属于主线上的一件要事\nG-0001 shopapp 付费链路闭环/);
  assert.match(brief, /## 你的准则/);
  assert.match(brief, /R-0001［支付与收入］动支付回调/);

  const run = (...args) => execFileSync(process.execPath, [path.join(ROOT, 'bin/jot.mjs'), ...args], { env: { ...process.env, ...ENV }, encoding: 'utf8' });
  assert.match(run('focus'), /G-0001［推进中 0\/1］shopapp 付费链路闭环/);
  assert.match(run('rules'), /R-0001/);
});

test('记录里的“准则候选：”“要事候选：”进建议区：带上原因和项目，引号里的不算，采纳或点“不是”后不再提', () => {
  const e = addEntry({
    source: 'claude',
    now: NOW,
    text: [
      'hello GEO 复盘',
      '准则候选：经验只记反复出现的、和用户拍过板的；拿不准的先问用户｜因为：用户分不清哪些是自己要的',
      '- 要事候选：shopapp 的 ChatGPT 用户付费率提上去｜为什么：七成注册来自 ChatGPT，付费不到 1%｜闭环：付费率到 3%｜项目：shopapp、乱写的站',
      '写法举例：“准则候选：这句不算”',
      '准则候选：短',
    ].join('\n'),
  });
  const i = idx();
  const p = F.proposals(i, { now: NOW });
  assert.equal(p.rules.length, 1);
  assert.equal(p.rules[0].text, '经验只记反复出现的、和用户拍过板的；拿不准的先问用户');
  assert.equal(p.rules[0].why, '用户分不清哪些是自己要的');
  assert.equal(p.rules[0].entry_id, e.id);
  assert.match(p.rules[0].reasons[0], /claude 在 12-04 的记录里提的/);
  assert.equal(p.goals.length, 1);
  assert.equal(p.goals[0].title, 'shopapp 的 ChatGPT 用户付费率提上去');
  assert.equal(p.goals[0].done_when, '付费率到 3%');
  assert.deepEqual(p.goals[0].projects, ['shopapp']);

  const d = F.readFocus();
  const rs = F.ruleSuggestions(d, { index: i, now: NOW, lessons: [] });
  assert.equal(rs[0].kind, 'said');
  const gs = F.goalSuggestions(d, i, { now: NOW });
  assert.equal(gs[0].kind, 'said');

  F.createRule({ text: rs[0].text, why: rs[0].why, from: { kind: 'said', key: rs[0].key, ref: e.id } });
  assert.equal(F.readFocus().rules[0].from.kind, 'said');
  F.dismissSuggestion(gs[0].key);
  assert.equal(F.ruleSuggestions(F.readFocus(), { index: i, now: NOW, lessons: [] }).length, 0);
  assert.equal(F.goalSuggestions(F.readFocus(), i, { now: NOW }).length, 0);
  // 超过 60 天的记录不再翻
  assert.equal(F.proposals(i, { now: new Date('2027-03-01T10:00:00+08:00') }).rules.length, 0);
});
