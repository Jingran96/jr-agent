// 项目进度：文件夹怎么认成项目、状态怎么算、手动归文件夹 / 加项目 / 改阶段目标 / 隐藏。
// 全在临时目录里造数据（git 仓库、Claude 会话、井然管家待拍板、记录），不碰真实数据，不调模型。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pad = (n) => String(n).padStart(2, '0');
const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const todoTotal = (o) => Object.values(o.todos || {}).reduce((n, list) => n + list.length, 0);

function repo(dir, commits) {
  fs.mkdirSync(dir, { recursive: true });
  const git = (args, env = {}) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, env: { ...process.env, ...env }, stdio: 'ignore' });
  git(['init', '-q']);
  for (const { msg, date } of commits) {
    const when = date ? `${date}T10:00:00` : undefined;
    git(['commit', '-q', '--allow-empty', '-m', msg], {
      GIT_AUTHOR_NAME: 'Dev Tester', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Dev Tester', GIT_COMMITTER_EMAIL: 'dev@example.com',
      ...(when ? { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : {}),
    });
  }
}

test('matchName：以项目名开头、括号里是项目名、别名，最长的赢', async () => {
  process.env.JOT_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-pj-unit-'));
  const { matchName } = await import('../src/projects.mjs');
  const names = ['demobanana-2', 'demoimg', 'acme-3', 'veodemo-3', '井然管家', 'SEO与外链', 'img.io', 'imgacme'];
  assert.equal(matchName('demobanana-2----3.10', names), 'demobanana-2');
  assert.equal(matchName('demobanana2.1', names), 'demobanana-2');
  assert.equal(matchName('nano-banana（DEMOIMG)', names), 'demoimg');
  assert.equal(matchName('acme3-run-wt-ad49', names), 'acme-3');
  assert.equal(matchName('jingran-butler', names), '井然管家');
  assert.equal(matchName('外链收集', names), 'SEO与外链');
  assert.equal(matchName('imgacme-2', names), 'imgacme');
  assert.equal(matchName('img.io-site', names), 'img.io');
  assert.equal(matchName('random-tool', names), null);
  assert.equal(matchName('veo', names), null, '比项目名短的不算');
  fs.rmSync(process.env.JOT_DATA, { recursive: true, force: true });
});

test('项目进度接口', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-pj-'));
  const data = path.join(dir, 'data');
  const aicoding = path.join(dir, 'aicoding');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ organize: { enabled: false }, gitAuthors: ['Dev Tester'], projects: ['shopapp', 'blue', 'quietone', '井然管家'] }));

  // ~/aicoding：shopapp 有两个文件夹（主仓库和 shopapp-2.1），括号里写项目名的算 blue，quietone 10 天前提交过，random-tool 对不上
  repo(path.join(aicoding, 'shopapp'), [{ msg: '加付费墙' }, { msg: '修登录 sk-abcdefghijklmnopqrstuvwx' }]);
  repo(path.join(aicoding, 'shopapp-2.1'), [{ msg: '新版首页' }]);
  repo(path.join(aicoding, 'widget（Blue)'), [{ msg: '调颜色' }]);
  repo(path.join(aicoding, 'quietone-site'), [{ msg: '老提交', date: day(-10) }]);
  repo(path.join(aicoding, 'random-tool'), [{ msg: '随便试试' }]);

  // Claude 会话：一个在 shopapp 子目录里，一个在 ~/aicoding 外面的 worktree（目录名以 shopapp- 开头）
  const claudeDir = path.join(dir, 'claude');
  fs.mkdirSync(path.join(claudeDir, 'p'), { recursive: true });
  const session = (id, cwd, text) => fs.writeFileSync(
    path.join(claudeDir, 'p', `${id}.jsonl`),
    `${JSON.stringify({ type: 'user', cwd, timestamp: new Date().toISOString(), message: { role: 'user', content: text } })}\n`,
  );
  session('aaaa1111-1111-2222-3333-444455556666', path.join(aicoding, 'shopapp', 'web'), '排查支付回调');
  session('bbbb2222-1111-2222-3333-444455556666', path.join(dir, 'wt', 'shopapp-wt-abc'), '在 worktree 里改样式');

  // 井然管家：一条待拍板写的是“Blue Widget”，应该归到 blue
  fs.mkdirSync(path.join(dir, 'butler', 'library'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'butler', 'library', 'index.json'), JSON.stringify([
    { category: '待拍板', project: 'Blue Widget', summary: '要不要换配色', file: 'd/x.md', updated: day(0), days_open: 2 },
  ]));

  const port = await freePort();
  const base = `http://localhost:${port}`;
  const server = spawn(process.execPath, ['src/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, JOT_PORT: String(port), JOT_DATA: data, JOT_BUTLER: path.join(dir, 'butler'), JOT_AICODING: aicoding, JOT_CLAUDE_DIR: claudeDir, JOT_CODEX_HOME: path.join(dir, 'no-codex') },
    stdio: 'ignore',
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      await new Promise((r) => {
        server.once('exit', r);
        server.kill();
      });
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/overview`).then(() => true, () => false)) break;
    await wait(100);
  }
  const call = async (method, url, body) => {
    const write = method !== 'GET';
    const res = await fetch(base + url, { method, headers: write ? { 'Content-Type': 'application/json' } : undefined, body: write ? JSON.stringify(body || {}) : undefined });
    return { status: res.status, body: await res.json() };
  };

  // 记录：shopapp 一条，带一个昨天到期的待办和一个没日期的
  const cap = await call('POST', '/api/capture', { text: 'shopapp 付费上线计划' });
  assert.equal(cap.status, 200);
  const id = cap.body.id;
  const patched = await call('PATCH', `/api/entry/${id}`, { project: 'shopapp', title: 'shopapp 付费上线计划' });
  assert.equal(patched.status, 200);
  // 待办是任务卡：直接写文件，和别的 agent 用 jot 写进来一样，服务靠监听和轮询读到
  const card = (t) => fs.writeFileSync(path.join(data, 'tasks', `${t.id}.md`), `---\n${Object.entries({ project: 'shopapp', sources: [id], ...t }).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}\n---\n`);
  card({ id: 'T-0001', title: '接好支付', status: 'open', due: day(-1) });
  card({ id: 'T-0002', title: '写更新日志', status: 'open' });
  card({ id: 'T-0003', title: '已经做完的', status: 'done', done_at: `${day(0)}T00:00:01` });
  for (let i = 0; i < 50 && todoTotal((await call('GET', '/api/overview')).body) < 2; i++) await wait(100);

  const o = (await call('GET', '/api/projects')).body;
  const by = Object.fromEntries(o.projects.map((p) => [p.name, p]));
  assert.deepEqual(o.projects.map((p) => p.name), ['shopapp', 'blue', 'quietone', '井然管家'], '过期的排最前，然后在推进的、没动的、没动静的');

  const shop = by.shopapp;
  assert.deepEqual(shop.status, { kind: 'over', label: '过期 1 件' });
  assert.equal(shop.open, 2);
  assert.equal(shop.next.text, '接好支付', '下一步先给过期的');
  assert.equal(shop.next.due, day(-1));
  assert.equal(shop.totals.git, 3);
  assert.equal(shop.totals.sessions, 2, 'worktree 里的会话也算进来');
  assert.equal(shop.totals.records, 1);
  assert.equal(shop.totals.done, 1);
  assert.deepEqual(shop.folders.map((f) => f.folder).sort(), ['shopapp', 'shopapp-2.1']);
  const act = shop.acts[day(0)];
  assert.deepEqual(act.slice(2), [1, 1], '今天一条记录、办完一件待办');
  assert.ok(act[0] + act[1] >= 4, '今天的提交和会话');
  assert.equal(Object.values(shop.acts).reduce((a, x) => a + x[0], 0), 3, '提交一共 3 个');
  assert.deepEqual(by['井然管家'].acts, {}, '没动的日子不列');
  assert.equal(shop.latest.event.title, 'shopapp 付费上线计划');
  assert.equal(shop.latest.week.n, 1);
  assert.equal(by.blue.latest.event, null);
  assert.ok(by.blue.latest.commit.title, '没写记录的项目给最近一次提交');
  assert.equal(shop.last, day(0));
  assert.ok(!JSON.stringify(o).includes('sk-abcdefghijklmnopqrstuvwx'), '提交标题里的密钥遮掉');

  assert.equal(by.blue.status.kind, 'active');
  assert.equal(by.blue.asks, 1, '待拍板按名字归过来');
  assert.deepEqual(by.blue.folders.map((f) => f.folder), ['widget（Blue)']);
  assert.deepEqual(by.quietone.status, { kind: 'quiet', label: '10 天没动' });
  assert.equal(by.quietone.quiet, 10);
  assert.deepEqual(by['井然管家'].status, { kind: 'idle', label: '还没有动静' });
  assert.deepEqual(o.loose.map((l) => l.folder), ['random-tool']);
  assert.equal(o.loose[0].git, 1);
  assert.deepEqual(o.stages, ['想法', '开发中', '已上线', '推广中', '维护', '暂停']);

  // 详情：动态按天、带时分；待办、记录、文件夹
  const d = await call('GET', '/api/project/shopapp');
  assert.equal(d.status, 200);
  const now = d.body.feed.days[0];
  assert.equal(now.date, day(0));
  assert.deepEqual(now.events.map((x) => x.id), [id]);
  assert.ok(now.commits.length && now.talks.length, '提交和会话也在今天');
  assert.ok([...now.events, ...now.commits, ...now.talks].every((x) => /^\d\d:\d\d$/.test(x.hm)));
  assert.equal(d.body.todos.length, 2);
  assert.equal(d.body.todos[0].entry_id, id);
  assert.equal(d.body.entries[0].id, id);
  assert.ok(d.body.all_folders.includes('random-tool'));
  assert.equal((await call('GET', '/api/project/nope')).status, 404);
  const cn = await call('GET', `/api/project/${encodeURIComponent('井然管家')}`);
  assert.equal(cn.status, 200);
  assert.equal(cn.body.name, '井然管家');

  // 日历看板：按项目、按天数动静，没归项目的文件夹并成一行放最后
  const ym = day(0).slice(0, 7);
  const cal = await call('GET', `/api/calendar/projects?ym=${ym}`);
  assert.equal(cal.status, 200);
  const rows = Object.fromEntries(cal.body.projects.map((p) => [p.other ? '其他' : p.name, p]));
  assert.equal(cal.body.projects[0].name, 'shopapp', '动静多的排前面');
  assert.ok(cal.body.projects.at(-1).other, '没归项目的文件夹放最后');
  assert.deepEqual(rows['其他'].folders, ['random-tool']);
  assert.equal(rows['其他'].git, 1);
  const shopDay = rows.shopapp.cells[day(0)];
  assert.deepEqual([shopDay.git, shopDay.sessions, shopDay.notes, shopDay.done], [3, 2, 1, ['已经做完的']], '两个文件夹的提交、worktree 里的会话都算 shopapp');
  assert.equal(shopDay.n, 7);
  assert.equal(rows.shopapp.git, 3);
  assert.equal(rows.shopapp.done, 1);
  assert.equal(rows.shopapp.next.text, '接好支付');
  assert.equal(rows.blue.git, 1);
  assert.equal(cal.body.days[day(0)].done, 1);
  assert.deepEqual(cal.body.done.map((x) => [x.id, x.project]), [['T-0003', 'shopapp']]);
  assert.ok(cal.body.quiet.includes('井然管家'), '这个月没动的项目单独列');
  if (day(-1).startsWith(ym)) {
    assert.deepEqual(cal.body.due.map((x) => [x.id, x.over]), [['T-0001', true]], '过了日期还没做的标过期');
    assert.equal(rows.shopapp.cells[day(-1)].due[0].over, true);
  }
  assert.ok(!JSON.stringify(cal.body).includes('sk-abcdefghijklmnopqrstuvwx'), '看板里的提交标题也遮掉密钥');
  assert.equal((await call('GET', '/api/calendar/projects?ym=2026-1')).status, 400);

  // 一年总览：53 周，一天一个数；项目归属、每天的数和月看板对得上
  const yr = await call('GET', '/api/calendar/year');
  assert.equal(yr.status, 200);
  assert.equal(yr.body.end, day(0));
  assert.equal(yr.body.days.n.length, 53 * 7);
  assert.equal(new Date(`${yr.body.start}T12:00:00`).getDay(), 1, '从周一开始');
  const ti = Math.round((Date.parse(`${day(0)}T12:00:00`) - Date.parse(`${yr.body.start}T12:00:00`)) / 864e5);
  assert.equal(yr.body.days.n[ti], cal.body.days[day(0)].n, '今天的总数和月看板一样');
  const yrows = Object.fromEntries(yr.body.projects.map((p) => [p.other ? '其他' : p.name, p]));
  assert.equal(yr.body.projects[0].name, 'shopapp');
  assert.ok(yr.body.projects.at(-1).other);
  assert.equal(yrows.shopapp.days[ti], 7);
  assert.equal(yrows.shopapp.gitDays[ti], 3);
  assert.equal(yrows.shopapp.git, 3);
  assert.equal(yrows.quietone.days[ti - 10], 1, '十天前那次提交算在 quietone');
  assert.equal(yr.body.days.git.reduce((a, b) => a + b, 0), 6, '五个文件夹一共 6 次提交');
  assert.equal((await call('GET', `/api/calendar/year?end=${day(30)}`)).body.end, day(0), '不往今天后面算');
  assert.equal((await call('GET', '/api/calendar/year?end=2026-1-1')).status, 400);

  // 把 random-tool 归到 blue
  assert.equal((await call('POST', '/api/projects/assign', { folder: 'random-tool', project: 'blue' })).status, 200);
  let o2 = (await call('GET', '/api/projects')).body;
  assert.deepEqual(o2.loose, []);
  const blue = o2.projects.find((p) => p.name === 'blue');
  assert.equal(blue.totals.git, 2);
  assert.deepEqual(blue.folders.find((f) => f.folder === 'random-tool').manual, true);

  // 把 shopapp-2.1 设成不算项目：shopapp 少一次提交，也不进“没归类”
  await call('POST', '/api/projects/assign', { folder: 'shopapp-2.1', project: '' });
  o2 = (await call('GET', '/api/projects')).body;
  assert.equal(o2.projects.find((p) => p.name === 'shopapp').totals.git, 2);
  assert.deepEqual(o2.loose, []);
  // 恢复自动认
  await call('POST', '/api/projects/assign', { folder: 'shopapp-2.1', project: null });
  o2 = (await call('GET', '/api/projects')).body;
  assert.equal(o2.projects.find((p) => p.name === 'shopapp').totals.git, 3);

  assert.equal((await call('POST', '/api/projects/assign', { folder: 'random-tool', project: '没有的项目' })).status, 400);
  assert.equal((await call('POST', '/api/projects/assign', { folder: '../etc', project: 'blue' })).status, 400);

  // 加项目：进项目列表，也进自动整理能选的项目
  assert.equal((await call('POST', '/api/projects/add', { name: '  side   thing ' })).status, 200);
  const ov = (await call('GET', '/api/overview')).body;
  assert.ok(ov.projects.includes('side thing'));
  assert.equal((await call('POST', '/api/projects/add', { name: 'a/b' })).status, 400);
  assert.equal((await call('POST', '/api/projects/add', { name: '' })).status, 400);

  // 阶段、目标、隐藏
  const st = await call('PATCH', '/api/project/shopapp', { stage: '开发中', goal: '  月底上线付费  ' });
  assert.deepEqual(st.body, { name: 'shopapp', stage: '开发中', goal: '月底上线付费', site: '', hidden: false });
  assert.equal((await call('PATCH', '/api/project/shopapp', { stage: '乱写' })).status, 400);
  assert.equal((await call('PATCH', '/api/project/shopapp', { goal: '长'.repeat(121) })).status, 400);
  await call('PATCH', `/api/project/${encodeURIComponent('井然管家')}`, { hidden: true });
  o2 = (await call('GET', '/api/projects')).body;
  assert.equal(o2.projects.find((p) => p.name === 'shopapp').stage, '开发中');
  assert.equal(o2.projects.find((p) => p.name === 'shopapp').goal, '月底上线付费');
  assert.ok(!o2.projects.some((p) => p.name === '井然管家'));
  assert.deepEqual(o2.hidden, ['井然管家']);
  await call('PATCH', `/api/project/${encodeURIComponent('井然管家')}`, { hidden: false });
  assert.ok((await call('GET', '/api/projects')).body.projects.some((p) => p.name === '井然管家'));

  const saved = JSON.parse(fs.readFileSync(path.join(data, 'projects.json'), 'utf8'));
  assert.deepEqual(saved.added, ['side thing']);
  assert.deepEqual(saved.dirs, { 'random-tool': 'blue' });
  assert.deepEqual(saved.meta, { shopapp: { stage: '开发中', goal: '月底上线付费' } });
  assert.deepEqual(saved.hidden, []);
});
