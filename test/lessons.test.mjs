// 经验卡：记录里的“经验：”行怎么认、同一件怎么并、什么时候升成确认、反馈怎么记，
// 接活时按站点族和环节挑几条、条数字数封顶，命令行和页面接口。全在临时目录里，不碰真实数据，不调模型。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-lessons-'));
const DATA = path.join(TMP, 'data');
const AICODING = path.join(TMP, 'aicoding');
const ENV = { JOT_DATA: DATA, JOT_AICODING: AICODING, JOT_BUTLER: path.join(TMP, 'no-butler') };
Object.assign(process.env, ENV);
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ projects: ['shopapp', 'blue', 'green', 'tool'] }));
// shopapp、green 是用 Better Auth 的网站，blue 是不用 Better Auth 的网站，tool 不是网站
const repo = (name, deps) => {
  fs.mkdirSync(path.join(AICODING, name, '.git'), { recursive: true });
  fs.writeFileSync(path.join(AICODING, name, 'package.json'), JSON.stringify({ name, dependencies: deps }));
};
repo('shopapp', { next: '16', 'better-auth': '1.7.2' });
repo('green', { next: '16', 'better-auth': '1.6.0', '@creem_io/nextjs': '1' });
repo('blue', { next: '16', stripe: '18' });
repo('tool', { chalk: '5' });

const L = await import('../src/lessons.mjs');
const { addEntry, Index } = await import('../src/store.mjs');
const T = await import('../src/tasks.mjs');

after(() => fs.rmSync(TMP, { recursive: true, force: true }));
beforeEach(() => fs.rmSync(path.join(DATA, 'lessons'), { recursive: true, force: true }));

const entry = (id, text, { source = 'codex', project = null, at = '2026-11-20T10:00:00+08:00' } = {}) => ({ id, text, source, project, captured_at: at });
const AUTH = '经验：在升级 Better Auth 到 1.7 时，要先删掉旧的邮件回跳兼容代码，因为不删的话验证链接直接 403';

test('“经验：”行按句式拆成情况、做法、原因；拆不开的整句当做法；太短的不要', () => {
  const got = L.lessonLines(`做了什么：升级\n${AUTH}\n- 经验：上线后先跑 indexnow 再去 GSC 点验证。\n经验：好\n在别处提到经验：不算`);
  assert.equal(got.length, 2);
  assert.deepEqual(
    { when: got[0].when, do: got[0].do, why: got[0].why },
    { when: '升级 Better Auth 到 1.7 时', do: '先删掉旧的邮件回跳兼容代码', why: '不删的话验证链接直接 403' },
  );
  assert.equal(got[1].when, null);
  assert.equal(got[1].do, '上线后先跑 indexnow 再去 GSC 点验证');
  const neg = L.lessonLines('经验：在改 sitemap 时，别手写 lastmod，否则 GSC 报日期无效');
  assert.equal(neg[0].do, '别手写 lastmod');
  assert.equal(neg[0].why, '否则 GSC 报日期无效');

  const fb = L.lessonFeedback('L-0003 用上了，L-0004 不对：1.6 没有这个问题\nL-0005 有用');
  assert.deepEqual(fb, [
    { ref: 'L-0003', used: true, reason: null },
    { ref: 'L-0004', used: false, reason: '1.6 没有这个问题' },
    { ref: 'L-0005', used: true, reason: null },
  ]);
  // 引号里是在举例、转述规则，不是真的反馈
  assert.deepEqual(L.lessonFeedback('记录里的“L-0007 用上了 / 不对：……”整理时按句式认；写 `L-0008 有用` 就行'), []);
  assert.deepEqual(L.lessonFeedback('这次 L-0009 用上了，标题改成“新标题”').map((f) => f.ref), ['L-0009']);
});

test('认进来：agent 写的是候选，你自己记的直接确认；重新整理同一条不重复，也不算又碰到', () => {
  const a = L.applyLessons(entry('e1', AUTH, { project: 'shopapp' }));
  assert.equal(a.created.length, 1);
  const l = L.readLesson(a.created[0]);
  assert.equal(l.status, 'candidate');
  assert.equal(l.kind, 'pitfall', '有“403”“不删”这类后果的算坑');
  assert.deepEqual(l.projects, ['shopapp']);
  assert.ok(l.tags.includes('better-auth') && l.tags.includes('auth'));
  assert.match(l.title, /Better Auth.*旧的邮件回跳/);
  assert.match(l.notes, /原话（e1，shopapp）/);
  assert.equal(l.created_at, '2026-11-20T10:00:00+08:00', '按记录的时间，不是整理的时间');

  const again = L.applyLessons(entry('e1', AUTH, { project: 'shopapp' }));
  assert.deepEqual([again.created, again.seen], [[], []]);
  assert.equal(L.listLessons().length, 1);

  const mine = L.applyLessons(entry('w1', '经验：在给新站配 Plausible 时，要把自定义域名也加进去，因为漏了就只统计到一半', { source: 'web', project: 'blue' }));
  assert.equal(L.readLesson(mine.created[0]).status, 'confirmed');
  assert.equal(L.readLesson(mine.created[0]).kind, 'pitfall');
});

test('同一个坑两个站都碰到过，自动升成确认；回填时不升；你划掉的不再提', () => {
  const [id] = L.applyLessons(entry('e1', AUTH, { project: 'shopapp' })).created;
  // 换了一点说法也认得出是同一件
  const r = L.applyLessons(entry('e2', '经验：在升级 Better Auth 到 1.7 时，要先删掉旧的邮件回跳兼容代码，因为验证链接 403 了', { project: 'green' }));
  assert.deepEqual(r.seen, [id]);
  assert.deepEqual(r.confirmed, [id]);
  const l = L.readLesson(id);
  assert.deepEqual([l.status, l.projects, l.sources], ['confirmed', ['shopapp', 'green'], ['e1', 'e2']]);

  fs.rmSync(path.join(DATA, 'lessons'), { recursive: true, force: true });
  L.applyLessons(entry('e1', AUTH, { project: 'shopapp' }), { promote: false, by: '回填' });
  const r2 = L.applyLessons(entry('e2', AUTH, { project: 'green' }), { promote: false, by: '回填' });
  assert.equal(L.readLesson(r2.seen[0]).status, 'candidate', '回填的全是候选，等你过目');

  L.reviewLesson(r2.seen[0], { action: 'reject' });
  const r3 = L.applyLessons(entry('e3', AUTH, { project: 'blue' }));
  assert.deepEqual([r3.created, r3.seen], [[], []]);
  assert.equal(L.listLessons().length, 1);
});

test('模型提的经验：引的原话在原文里找得到才收', () => {
  const text = '升级完发现 Google 登录回跳到旧域名，原因是 BETTER_AUTH_URL 没改。';
  const r = L.applyLessons(entry('e1', text, { project: 'shopapp' }), {
    proposals: [
      { kind: 'pitfall', when: '换域名时', do: '同时改 BETTER_AUTH_URL', why: 'Google 登录回跳到旧域名', quote: 'Google 登录回跳到旧域名' },
      { kind: 'pitfall', when: '换域名时', do: '清掉 CDN 缓存', why: '编的', quote: '原文里根本没有这句话哦' },
    ],
    by: '回填',
  });
  assert.equal(r.created.length, 1);
  assert.equal(L.readLesson(r.created[0]).do, '同时改 BETTER_AUTH_URL');
  assert.equal(L.readLesson(r.created[0]).by, '回填');
});

test('反馈：agent 用上两次升成确认；被说不对降成有疑问，你复核后恢复；同一条记录不重复算', () => {
  const [id] = L.applyLessons(entry('e1', AUTH, { project: 'shopapp' })).created;
  L.applyLessons(entry('e2', `做完了。${id} 用上了`));
  L.applyLessons(entry('e2', `做完了。${id} 用上了`));
  assert.equal(L.readLesson(id).used_in.length, 1);
  assert.equal(L.readLesson(id).status, 'candidate');
  const r = L.applyLessons(entry('e3', `${id} 有用`));
  assert.deepEqual(r.confirmed, [id]);
  assert.equal(L.readLesson(id).status, 'confirmed');

  L.applyLessons(entry('e4', `${id} 不对：1.7.3 已经修了`));
  L.applyLessons(entry('e4', `${id} 不对：1.7.3 已经修了`));
  let l = L.readLesson(id);
  assert.equal(l.status, 'doubted');
  assert.deepEqual(l.wrong_in.map((w) => w.reason), ['1.7.3 已经修了']);
  assert.equal(L.pickLessons({ project: 'shopapp' }).length, 0, '有疑问的不再带给 agent');

  l = L.reviewLesson(id, { action: 'confirm' });
  assert.deepEqual([l.status, l.wrong_in], ['confirmed', []]);
  assert.throws(() => L.reviewLesson(id, { action: 'nope' }), /只能确认/);
  // 不存在的编号不报错，跳过
  assert.deepEqual(L.applyLessons(entry('e5', 'L-9999 用上了')).used, []);
});

test('改一下：重算讲的环节；做法不能清空', () => {
  const [id] = L.applyLessons(entry('e1', '经验：在写博客文章时，要先查关键词难度，因为上次选了大词完全没排名', { project: 'blue' })).created;
  assert.deepEqual(L.readLesson(id).tags, ['seo', 'content']);
  const l = L.editLesson(id, { do: '先在 GSC 里看有没有曝光再选词', why: '' });
  assert.equal(l.why, null);
  assert.ok(l.tags.includes('seo'));
  assert.throws(() => L.editLesson(id, { do: '  ' }), /不能清空/);
  assert.throws(() => L.editLesson(id, {}), /没有要改的/);
});

test('挑经验：同站优先；Better Auth 的坑只给用 Better Auth 的站；做 SEO 的事不带登录的坑；不是网站的项目不混进来', () => {
  const auth = L.applyLessons(entry('e1', AUTH, { project: 'shopapp' })).created[0];
  const seo = L.applyLessons(entry('e2', '经验：在 SEO 改动上线后，要先跑 IndexNow 推送再去 GSC 点验证修复，因为只点验证要等两周才重新抓取', { project: 'blue' })).created[0];
  const tool = L.applyLessons(entry('e3', '经验：在改 launchd 配置时，要先 unload 再 load，因为直接覆盖不生效', { project: 'tool' })).created[0];
  const ids = (o) => L.pickLessons(o).map((l) => l.id);

  assert.ok(ids({ project: 'green', text: '升级 Better Auth 到 1.7.26 并做生产验收' }).includes(auth), 'green 也用 Better Auth');
  assert.ok(!ids({ project: 'blue', text: '升级 Better Auth' }).includes(auth), 'blue 不用 Better Auth');
  assert.deepEqual(ids({ project: 'green', text: '改首页 title 并推送 IndexNow，GSC 验证' }), [seo], '做 SEO 的事：只带 SEO 的经验');
  assert.ok(!ids({ project: 'shopapp' }).includes(tool), '不是网站学来的不给网站');
  assert.deepEqual(ids({ project: 'tool' }), [tool]);
  // 没给事情文字（jot lessons --here）：按站挑，同站的排第一
  assert.equal(ids({ project: 'shopapp' })[0], auth);
  // 没指定项目、只给关键词：全靠文字对得上
  assert.deepEqual(ids({ text: 'launchd 配置改了不生效' }), [tool]);
  // 过时、划掉的不带
  L.reviewLesson(seo, { action: 'stale' });
  assert.deepEqual(ids({ project: 'green', text: '推送 IndexNow，GSC 验证' }), []);
});

test('挑经验：没确认的最多 2 条，确认的排前面，条数和字数都封顶', () => {
  const made = [];
  for (let i = 0; i < 8; i++) {
    made.push(L.applyLessons(entry(`e${i}`, `经验：在第${'一二三四五六七八'[i]}种 SEO 页面上线时，要先查第 ${i} 号 canonical 写对没有，因为第 ${i} 次漏了`, { project: 'shopapp' })).created[0]);
  }
  L.reviewLesson(made[7], { action: 'confirm' });
  const got = L.pickLessons({ project: 'shopapp', text: 'SEO 页面上线前检查 canonical' });
  assert.equal(got.length, 3, '1 条确认的 + 最多 2 条没确认的');
  assert.equal(got[0].id, made[7]);
  assert.equal(got.filter((l) => l.status !== 'confirmed').length, 2);
  for (const id of made.slice(0, 6)) L.reviewLesson(id, { action: 'confirm' });
  assert.equal(L.pickLessons({ project: 'shopapp', text: 'SEO canonical' }).length, 5, '最多 5 条');
  const tight = L.pickLessons({ project: 'shopapp', text: 'SEO canonical', chars: 150 });
  assert.equal(tight.length, 1, '字数到上限就停，但至少给一条');
  assert.ok(L.lessonsSection(got).length < 1200);
});

test('执行说明：带上对得上的经验，没确认的标出来；没有经验就没有这一节', () => {
  fs.mkdirSync(path.join(DATA, 'entries'), { recursive: true });
  const idx = new Index();
  idx.refresh();
  const t = T.createTask({ title: '升级 green 的 Better Auth 到 1.7.26', project: 'green', kind: 'do', executor: 'agent', done_when: '生产验收通过' });
  assert.doesNotMatch(T.briefTask(t, idx), /以前的经验/);
  const [id] = L.applyLessons(entry('e1', AUTH, { project: 'shopapp' })).created;
  const brief = T.briefTask(t, idx);
  assert.match(brief, /## 以前的经验/);
  assert.match(brief, new RegExp(`${id}［坑·没确认］在升级 Better Auth 到 1.7 时，先删掉旧的邮件回跳兼容代码`));
  assert.match(brief, new RegExp(`${id} 用上了`));
  assert.match(brief, /经验：在<什么情况>，要<怎么做>，因为<发生了什么>/);
});

test('命令行：jot lessons --here 在登记过的站里挑几条，在别处什么都不输出；jot lesson 看一条', () => {
  const [id] = L.applyLessons(entry('e1', AUTH, { project: 'shopapp' })).created;
  const jot = (args, cwd = ROOT) => execFileSync(process.execPath, [path.join(ROOT, 'bin/jot.mjs'), ...args], { cwd, env: { ...process.env, ...ENV }, encoding: 'utf8' });
  const sub = path.join(AICODING, 'green', 'src');
  fs.mkdirSync(sub, { recursive: true });
  assert.match(jot(['lessons', '--here'], sub), new RegExp(`以前的经验（green）[\\s\\S]*${id}`));
  assert.equal(jot(['lessons', '--here'], TMP), '');
  assert.equal(jot(['lessons', '--here'], path.join(AICODING, 'blue')), '', 'blue 不用 Better Auth，没有对得上的');
  assert.match(jot(['lessons', '--q', 'better auth 回跳']), new RegExp(id));
  assert.match(jot(['lessons']), /经验 1 条：确认 0，候选 1/);
  assert.match(jot(['lesson', id]), /要怎么做：先删掉旧的邮件回跳兼容代码[\s\S]*原话（e1，shopapp）/);
});

test('自动整理时顺手认“经验：”行', async () => {
  const BIN = path.join(TMP, 'bin');
  fs.mkdirSync(BIN, { recursive: true });
  fs.writeFileSync(path.join(BIN, 'codex'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
const prompt = a[a.length - 1];
const items = [...prompt.matchAll(/<item id="([^"]+)"/g)].map(([, id]) => ({ id, title: '整理好了', type: '记录', project: 'shopapp', tags: [], summary: null, event_date: null, tasks: [] }));
fs.writeFileSync(a[a.indexOf('-o') + 1], JSON.stringify({ items }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }));
`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${BIN}:${oldPath}`;
  try {
    const { Organizer } = await import('../src/organizer.mjs');
    const idx = new Index();
    const out = addEntry({ text: `升级做完了\n${AUTH}`, source: 'codex' });
    idx.refresh();
    const org = new Organizer(idx);
    await org.flush();
    const got = L.listLessons();
    assert.equal(got.length, 1);
    assert.deepEqual([got[0].sources, got[0].projects], [[out.id], ['shopapp']]);
  } finally {
    process.env.PATH = oldPath;
  }
});

test('页面接口：列出经验和数量，确认、改字都能存', async (t) => {
  const [id] = L.applyLessons(entry('e1', AUTH, { project: 'shopapp' })).created;
  const port = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port: p } = s.address();
      s.close(() => resolve(p));
    });
  });
  const base = `http://localhost:${port}`;
  const server = spawn(process.execPath, ['src/server.mjs'], { cwd: ROOT, env: { ...process.env, ...ENV, JOT_PORT: String(port), JOT_CLAUDE_DIR: TMP, JOT_CODEX_HOME: TMP }, stdio: 'ignore' });
  t.after(() => new Promise((r) => {
    if (server.exitCode !== null || server.signalCode !== null) return r();
    server.once('exit', r);
    server.kill();
  }));
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/overview`).then(() => true, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const o = await (await fetch(`${base}/api/overview`)).json();
  assert.equal(o.lessons.candidate, 1);
  const list = await (await fetch(`${base}/api/lessons`)).json();
  assert.equal(list.lessons[0].id, id);
  assert.equal(list.lessons[0].log, undefined, '经过不发给页面');
  const patch = (body) => fetch(`${base}/api/lesson/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await (await patch({ action: 'confirm' })).json()).status, 'confirmed');
  assert.equal((await (await patch({ fields: { title: '升级 Better Auth 先删回跳兼容' } })).json()).title, '升级 Better Auth 先删回跳兼容');
  assert.equal((await patch({ fields: { do: '' } })).status, 400);
});
