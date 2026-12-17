// Agent 查本地记录的工具（src/lookup.mjs）和包着它的 MCP 服务（src/lookup-mcp.mjs）。
// 全用临时目录里造的 Claude 会话、Codex 会话和 git 仓库，不读真实数据。
// 查的是：能找到、能读、能看改动；工具输出、密钥、元信息、子任务不出现；密钥和邮箱遮掉；编号不能拿来读别的文件；查询次数有上限。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-lookup-')));
const CLAUDE = path.join(tmp, 'claude');
const CODEX = path.join(tmp, 'codex');
const AICODING = path.join(tmp, 'aicoding');
const SHOP = path.join(AICODING, 'shop');
Object.assign(process.env, { JOT_CLAUDE_DIR: CLAUDE, JOT_CODEX_HOME: CODEX, JOT_AICODING: AICODING, JOT_DATA: path.join(tmp, 'data') });
// 项目动态只数自己的提交（设置里的 gitAuthors）
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'data', 'config.json'), JSON.stringify({ gitAuthors: ['Dev Tester'] }));

const SECRET = 'sk-abcdefghijklmnopqrstuvwx';
const now = Date.now();
const iso = (minAgo) => new Date(now - minAgo * 60_000).toISOString();
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

// Claude 会话
const CLAUDE_ID = 'aaaabbbb-1111-2222-3333-444455556666';
fs.mkdirSync(path.join(CLAUDE, '-tmp-aicoding-shop'), { recursive: true });
fs.writeFileSync(
  path.join(CLAUDE, '-tmp-aicoding-shop', `${CLAUDE_ID}.jsonl`),
  jsonl([
    { type: 'user', cwd: SHOP, timestamp: iso(60), message: { role: 'user', content: '注册送积分被薅羊毛了，怎么防？' } },
    { type: 'user', isMeta: true, timestamp: iso(59), message: { role: 'user', content: '元信息不要' } },
    { type: 'user', timestamp: iso(59), message: { role: 'user', content: '<system-reminder>提醒不要</system-reminder>' } },
    {
      type: 'assistant',
      timestamp: iso(58),
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: `加了注册限流和邮箱域名黑名单。测试 key ${SECRET}，有问题找 ops@example.com` },
          { type: 'tool_use', name: 'Edit', input: { file_path: path.join(SHOP, 'src/signup.ts') } },
          { type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Run unit tests' } },
          { type: 'tool_use', name: 'Read', input: { file_path: '/etc/hosts' } },
        ],
      },
    },
    { type: 'user', timestamp: iso(57), message: { role: 'user', content: [{ type: 'tool_result', content: '工具输出不要' }] } },
    { type: 'assistant', isSidechain: true, timestamp: iso(57), message: { role: 'assistant', content: [{ type: 'text', text: '子任务不要' }] } },
    { type: 'assistant', timestamp: iso(56), message: { role: 'assistant', content: [{ type: 'text', text: '结论：每个 IP 每天最多送一次积分。' }] } },
    { type: 'ai-title', aiTitle: '防薅羊毛' },
  ]),
);

// Codex 会话：一条正常的、一条 Guardian 评审（去噪）、一条 rollout 指到别处（不许读）
const CODEX_ID = 'cdcd1234-0000-4000-8000-000000000001';
const rollout = path.join(CODEX, 'sessions', '2026', '11', '08', `rollout-${CODEX_ID}.jsonl`);
fs.mkdirSync(path.dirname(rollout), { recursive: true });
fs.writeFileSync(
  rollout,
  jsonl([
    { type: 'session_meta', timestamp: iso(40), payload: { id: CODEX_ID, cwd: SHOP } },
    { type: 'response_item', timestamp: iso(40), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for shop' }] } },
    { type: 'response_item', timestamp: iso(39), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '图床被中转站盗用了，屏蔽 relay 的请求' }] } },
    { type: 'response_item', timestamp: iso(38), payload: { type: 'custom_tool_call', name: 'apply_patch', input: `*** Begin Patch\n*** Update File: ${SHOP}/src/image.ts\n@@\n-a\n+b\n*** End Patch` } },
    { type: 'response_item', timestamp: iso(38), payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'rg relay src' }) } },
    { type: 'response_item', timestamp: iso(38), payload: { type: 'function_call_output', output: '工具输出不要' } },
    { type: 'response_item', timestamp: iso(37), payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已经屏蔽 relay.example 图床。' }] } },
  ]),
);
const sec = (minAgo) => Math.floor((now - minAgo * 60_000) / 1000);
const sql = [
  'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, thread_source TEXT);',
  `INSERT INTO threads VALUES ('${CODEX_ID}', '${rollout}', '${SHOP}', '屏蔽图床盗用', ${sec(40)}, ${sec(37)}, 'cli', 'user');`,
  `INSERT INTO threads VALUES ('dddd0000-0000-4000-8000-000000000002', '${rollout}', '${SHOP}', 'Guardian review', ${sec(30)}, ${sec(30)}, 'cli', 'guardian_review');`,
  `INSERT INTO threads VALUES ('eeee0000-0000-4000-8000-000000000003', '/etc/hosts', '${SHOP}', '指到别处', ${sec(20)}, ${sec(20)}, 'cli', 'user');`,
].join('\n');
execFileSync('sqlite3', [path.join(CODEX, 'state_5.sqlite')], { input: sql });

// git 仓库：一次提交，带一个 .env（不该显示）和一行密钥（要遮掉）
fs.mkdirSync(path.join(SHOP, 'src'), { recursive: true });
const git = (...a) =>
  execFileSync('git', ['-C', SHOP, ...a], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Dev Tester', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Dev Tester', GIT_COMMITTER_EMAIL: 'dev@example.com' },
  });
git('init', '-q');
fs.writeFileSync(path.join(SHOP, 'src/signup.ts'), `export const LIMIT = 1; // 每个 IP 每天一次\nconst key = "${SECRET}";\n`);
fs.writeFileSync(path.join(SHOP, '.env'), 'DB_PASSWORD_PLAIN=should-not-show\n');
git('add', '-A');
git('commit', '-q', '-m', 'Guard signup credits against bot farming');
const HASH = git('rev-parse', 'HEAD').trim();

// 第二个仓库：放着私钥块、长行里的连接串、指向 .env 的软链接（2020 年的提交，不进按日期查的结果）
const VAULT = path.join(AICODING, 'vault');
const vgit = (...a) => execFileSync('git', ['-C', VAULT, ...a], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@example.com', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@example.com', GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' } });
const j = (...p) => p.join('');
const PW = j('Zq8xV2mPw4', 'Lr7Tn1Ks');
const body = j('MIIEvQIBADANBgkqhkiG9w0BAQEF', 'AASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj');
fs.mkdirSync(path.join(VAULT, 'docs'), { recursive: true });
vgit('init', '-q');
// 长行：旧做法先截到 220 字再遮，截掉 @ 以后连接串里的密码就认不出来了
fs.writeFileSync(path.join(VAULT, 'docs', 'notes.md'), `${'x'.repeat(170)} backup postgresql://app:${PW}@db.example.com/app\n`);
fs.writeFileSync(path.join(VAULT, 'docs', 'deploy.txt'), ['第一行', j('-----BEGIN ', 'PRIVATE KEY-----'), body, body, 'AB12cd==', j('-----END ', 'PRIVATE KEY-----'), '最后一行'].join('\n'));
fs.writeFileSync(path.join(VAULT, '.env'), `DB=${PW}\n`);
fs.symlinkSync('../.env', path.join(VAULT, 'docs', 'config.txt'));
vgit('add', '-f', '-A');
vgit('commit', '-q', '-m', 'vault');

const { activity, search, readSession, gitLog, gitShow, listFiles, grepCode, readFile, callTool, TOOLS } = await import('../src/lookup.mjs');

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('activity：列出提交和两种会话，去掉 Guardian 评审', async () => {
  const out = await activity({});
  assert.match(out, /shop · 提交 [0-9a-f]{8}：Guard signup credits/);
  assert.match(out, /shop · Claude 会话 aaaabbbb（新开）：防薅羊毛/);
  assert.match(out, /shop · Codex 会话 cdcd1234（新开）：屏蔽图床盗用/);
  assert.ok(!out.includes('Guardian'));
  assert.match(await activity({ project: 'nothing' }), /没有提交和会话/);
});

test('search：在对话、改过的文件和提交说明里找', async () => {
  const a = await search({ query: '羊毛' });
  assert.match(a, /\[Claude aaaabbbb\] .* shop · 第 0 段 用户：注册送积分被薅羊毛了/);
  const b = await search({ query: 'relay 图床' });
  assert.match(b, /\[Codex cdcd1234\]/);
  const lines = b.split('\n').slice(1);
  assert.ok(lines[0].includes('图床') && lines[0].includes('relay') && lines[1].includes('图床'), '两个词都命中的排前面');
  assert.ok(lines.at(-1).includes('rg relay src'), '只命中一个词的排后面');
  const c = await search({ query: 'signup' });
  assert.match(c, /工具：（改了文件：src\/signup\.ts/);
  assert.match(c, /\[提交 [0-9a-f]{8}\] .* shop：Guard signup credits/);
  const d = await search({ query: 'key 黑名单' });
  assert.ok(!d.includes(SECRET) && d.includes('[已脱敏]') && !d.includes('ops@example.com'), '片段里的密钥和邮箱要遮掉');
  assert.match(await search({ query: '完全不存在的词' }), /没找到/);
  await assert.rejects(search({ query: 'a' }), /两个字以上/);
  assert.ok(!(await search({ query: '工具输出' })).includes('工具输出不要'), '工具输出不进搜索');
});

test('read_session：只有对话和改动，遮掉密钥', async () => {
  const s = await readSession({ id: 'aaaabbbb' });
  assert.match(s, /^\[Claude 会话 aaaabbbb\] 防薅羊毛｜shop｜/);
  assert.match(s, /共 4 段/);
  assert.match(s, /用户：注册送积分被薅羊毛了/);
  assert.match(s, /Claude：加了注册限流/);
  assert.match(s, /（改了文件：src\/signup\.ts；跑了命令：Run unit tests）/);
  assert.match(s, /结论：每个 IP 每天最多送一次积分/);
  for (const bad of [SECRET, 'ops@example.com', '元信息不要', '提醒不要', '工具输出不要', '子任务不要', '/etc/hosts']) assert.ok(!s.includes(bad), `不该出现：${bad}`);
  assert.ok(s.includes('[已脱敏]') && s.includes('（邮箱）'));

  const c = await readSession({ id: CODEX_ID });
  assert.match(c, /^\[Codex 会话 cdcd1234\] 屏蔽图床盗用｜shop｜/);
  assert.match(c, /用户：图床被中转站盗用了/);
  assert.match(c, /（改了文件：src\/image\.ts；跑了命令：rg relay src）/);
  assert.match(c, /Codex：已经屏蔽 relay\.example 图床/);
  assert.ok(!c.includes('AGENTS.md') && !c.includes('工具输出不要'));

  const q = await readSession({ id: 'aaaabbbb', query: '结论' });
  assert.ok(q.includes('[3]') && q.includes('[2]') && !q.includes('[0]'), '带 query 只看命中的段落和前后一段');
  assert.ok(!(await readSession({ id: 'aaaabbbb', offset: 2 })).includes('[1]'), 'offset 从第几段开始');
  assert.match(await readSession({ id: 'aaaabbbb', query: '没有的词' }), /没有“没有的词”/);
});

test('read_session：编号不能拿来读别的文件', async () => {
  await assert.rejects(readSession({ id: '../../etc/hosts' }), /找不到会话/);
  await assert.rejects(readSession({ id: "cdcd12' OR 1=1 --" }), /找不到会话/);
  await assert.rejects(readSession({ id: 'eeee0000' }), /找不到会话/, 'rollout 不在 Codex 目录里就不读');
  await assert.rejects(readSession({ id: 'ffffff' }), /找不到会话/);
});

test('git_log、git_show：看提交和改动，不显示密钥文件', async () => {
  const log = await gitLog({ project: 'shop' });
  assert.match(log, /## shop/);
  assert.match(log, /Guard signup credits against bot farming/);
  assert.match(log, /src\/signup\.ts/);
  assert.ok(!log.includes('.env'));
  await assert.rejects(gitLog({ project: 'nothing' }), /没找到叫 nothing 的项目/);

  const show = await gitShow({ commit: HASH.slice(0, 8) });
  assert.match(show, /^## shop\n提交 [0-9a-f]+ /);
  assert.match(show, /\+export const LIMIT = 1/);
  assert.ok(!show.includes(SECRET) && show.includes('[已脱敏]'), 'diff 里的密钥遮掉');
  assert.ok(!show.includes('should-not-show') && !show.includes('.env'), '.env 不显示');
  await assert.rejects(gitShow({ commit: '--output=/tmp/x' }), /提交编号/);
  await assert.rejects(gitShow({ commit: 'abcdef12' }), /没找到提交/);
});

test('工具定义都是只读的', async () => {
  assert.deepEqual(TOOLS.map((t) => t.name), ['activity', 'search', 'read_session', 'git_log', 'git_show', 'site_stats', 'site_traffic', 'list_files', 'grep_code', 'read_file', 'lessons', 'site_search', 'site_orders', 'mail_list', 'mail_read', 'site_errors']);
  assert.ok(TOOLS.every((t) => t.annotations.readOnlyHint && !t.annotations.destructiveHint && t.inputSchema.type === 'object'));
  await assert.rejects(callTool('rm', {}), /没有这个工具/);
});

test('lessons：按项目、关键词查经验，带项目的阶段和目标', async () => {
  const { createLesson } = await import('../src/lessons.mjs');
  const { setProject, addProject } = await import('../src/projects.mjs');
  addProject({ name: 'shopx' });
  setProject('shopx', { stage: '推广中', goal: '月底前拿到 30 单付费' });
  createLesson({ kind: 'pitfall', when: '接 Creem 续费回调时', do: '按订阅 ID 去重再发积分', why: '续费扣款成功但没发积分', projects: ['shopx'], status: 'confirmed' });
  createLesson({ kind: 'playbook', when: 'GSC 收录慢时', do: '先推 IndexNow 再点验证修复', why: '只点验证要等两周', projects: ['blogy'] });
  const byProject = await callTool('lessons', { project: 'shopx', q: '续费 积分' });
  assert.match(byProject, /^项目 shopx（阶段：推广中；目标：月底前拿到 30 单付费）/);
  assert.match(byProject, /L-\d{4}［坑］在接 Creem 续费回调时，按订阅 ID 去重再发积分/);
  assert.ok(!byProject.includes('IndexNow'), '讲别的事的经验不带');
  const byWord = await callTool('lessons', { q: 'GSC 收录' });
  assert.match(byWord, /IndexNow/);
  assert.match(byWord, /没确认/);
  assert.match(await callTool('lessons', { project: 'nobody-xyz', q: 'GSC 收录' }), /没认出项目“nobody-xyz”/);
  await assert.rejects(callTool('lessons', {}), /给项目名 project 或关键词 q/);
});

test('MCP 服务出口再遮一遍：网站数据脚本报错里带了连接串', async () => {
  const fake = path.join(tmp, 'leaky-stats.mjs');
  fs.writeFileSync(fake, "if (process.argv.includes('--list')) { console.log('x'); process.exit(0); }\nconsole.error('连不上 postgres://app:' + 'Hx9pLm2QwZ' + '@db.example.com:5432/main'); process.exit(1);\n");
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'lookup-mcp.mjs')], { env: { ...process.env, JOT_SITE_STATS: fake }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  child.stdout.on('data', (c) => { buf += c; });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'site_stats', arguments: { site: 'x' } } })}\n`);
  for (let i = 0; i < 200 && !buf.includes('\n'); i++) await new Promise((r) => setTimeout(r, 20));
  child.kill();
  const text = JSON.parse(buf.split('\n')[0]).result.content[0].text;
  assert.match(text, /postgres:\/\/app:\[已脱敏\]@db\.example\.com/);
  assert.ok(!text.includes('Hx9pLm2QwZ'));
});

test('MCP 服务：握手、列工具、调用、次数上限、记日志', async () => {
  const log = path.join(tmp, 'lookups.jsonl');
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'lookup-mcp.mjs')], { env: { ...process.env, JOT_LOOKUP_LOG: log, JOT_LOOKUP_MAX: '2' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const replies = new Map();
  let buf = '';
  child.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      replies.set(m.id, m);
    }
  });
  const ask = async (id, method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    for (let i = 0; i < 200 && !replies.has(id); i++) await new Promise((r) => setTimeout(r, 20));
    return replies.get(id);
  };
  try {
    const init = await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.deepEqual(init.result.capabilities, { tools: {} });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    assert.equal((await ask(2, 'tools/list')).result.tools.length, 16);
    const r1 = await ask(3, 'tools/call', { name: 'search', arguments: { query: '羊毛' } });
    assert.equal(r1.result.isError, false);
    assert.match(r1.result.content[0].text, /Claude aaaabbbb/);
    const r2 = await ask(4, 'tools/call', { name: 'read_session', arguments: { id: 'zzzz' } });
    assert.equal(r2.result.isError, true);
    assert.match(r2.result.content[0].text, /^没查到：找不到会话/);
    const r3 = await ask(5, 'tools/call', { name: 'search', arguments: { query: '羊毛' } });
    assert.equal(r3.result.isError, true);
    assert.match(r3.result.content[0].text, /最多查 2 次/);
    assert.equal((await ask(6, 'nope')).error.code, -32601);
    assert.equal(replies.size, 6, '通知不回');

    const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(rows.map((r) => [r.tool, Boolean(r.error)]), [['search', false], ['read_session', true], ['search', true]]);

    // 对话页怎么显示这几次查询
    const { readLookups, lookupLabel, wantsLookup } = await import('../src/chat.mjs');
    fs.appendFileSync(log, '{"tool":"git_sh'); // 正在写的半行不影响
    assert.deepEqual(readLookups(log), [
      { tool: 'search', label: '在会话和提交里搜了“羊毛”' },
      { tool: 'read_session', label: '读了会话 zzzz（没查到）', error: true },
      { tool: 'search', label: '在会话和提交里搜了“羊毛”（没查到）', error: true },
    ]);
    assert.equal(lookupLabel({ tool: 'activity', args: { project: 'shop' } }), '看了 shop 最近 7 天的提交和会话');
    assert.equal(lookupLabel({ tool: 'git_show', args: { commit: HASH } }), `看了提交 ${HASH.slice(0, 8)} 的改动`);
    assert.equal(lookupLabel({ tool: 'site_stats', args: { site: 'shop', metric: 'usage', days: 14 } }), '查了 shop 网站数据（模型用量，14 天）');
    assert.equal(lookupLabel({ tool: 'site_stats', args: {} }), '查了网站数据（总览，7 天）');
    assert.equal(lookupLabel({ tool: 'site_stats', args: { site: 'shop', metric: 'sofar', days: 2 } }), '查了 shop 网站数据（今天到此刻，2 天）');
    assert.equal(lookupLabel({ tool: 'site_search', args: { site: 'shop.com', engine: 'google', days: 7, q: 'stl' } }), '查了 shop.com 搜索数据（Google，7 天，“stl”）');
    assert.equal(lookupLabel({ tool: 'site_search', args: {} }), '查了搜索数据（Google 和 Bing，28 天）');
    assert.equal(lookupLabel({ tool: 'site_errors', args: {} }), '查了所有站的线上报错（24 小时）');
    assert.equal(lookupLabel({ tool: 'site_errors', args: { site: 'shop.com', hours: 168, q: 'timeout' } }), '查了 shop.com 的线上报错（168 小时，“timeout”）');
    assert.equal(wantsLookup('none', '昨天注册了多少人'), true);
    assert.equal(wantsLookup('none', '你看不到 Claude 改的代码吗'), true);
    assert.equal(wantsLookup('related', 'capafy 的定价怎么样'), false);
    assert.equal(wantsLookup('full', '今天做了什么'), true);
    assert.equal(wantsLookup('none', '最近的数据怎么样'), true);
    assert.equal(wantsLookup('none', 'Google 搜索排名掉了吗'), true);
    assert.equal(wantsLookup('none', '帮我想个标题'), false);
    assert.equal(wantsLookup('none', 'demoimg 最近哪些退款没回'), true);
    assert.equal(wantsLookup('none', '帮我回一下这封客服邮件'), true);
    assert.equal(lookupLabel({ tool: 'mail_list', args: { site: 'demoimg', view: 'pending', cat: 'refund' } }), '看了 demoimg 的客服邮件（待回复·退款）');
    assert.equal(lookupLabel({ tool: 'mail_list', args: { view: 'all', q: 'refund', days: 7 } }), '看了客服邮件（全部，“refund”，7 天）');
    assert.equal(lookupLabel({ tool: 'mail_read', args: { box: 'support@demoimg.ai', thread: 'x' } }), '读了 demoimg.ai 的一封客服邮件');
  } finally {
    child.kill();
  }
});

test('codex 参数：接上 MCP 服务，环境变量写成 TOML 表', async () => {
  const { lookupArgs } = await import('../src/codex.mjs');
  const a = lookupArgs('/tmp/x（日志）/l.jsonl');
  const kv = Object.fromEntries(a.filter((_, i) => a[i - 1] === '-c').map((s) => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]));
  assert.equal(JSON.parse(kv['mcp_servers.jot.command']), process.execPath);
  assert.deepEqual(JSON.parse(kv['mcp_servers.jot.args']), [path.join(ROOT, 'src', 'lookup-mcp.mjs')]);
  assert.equal(kv['mcp_servers.jot.default_tools_approval_mode'], '"approve"');
  const env = Object.fromEntries([...kv['mcp_servers.jot.env'].matchAll(/(\w+) = ("(?:[^"\\]|\\.)*")/g)].map((m) => [m[1], JSON.parse(m[2])]));
  assert.equal(env.JOT_LOOKUP_LOG, '/tmp/x（日志）/l.jsonl');
  assert.equal(env.JOT_CLAUDE_DIR, CLAUDE, '测试用的目录要传下去');
  assert.equal(env.JOT_AICODING, AICODING);
  assert.ok(!('OPENAI_API_KEY' in env), '不把整个环境传过去');
  assert.ok(!('JOT_MAIL_DB' in env) && !('JOT_SITES' in env), '测试时没指定归档、档案就不传（查询进程也不会去读真实的）');
  // 指定了就原样传下去：查询进程带着 JOT_DATA，自己不会去找真实的归档和档案
  process.env.JOT_MAIL_DB = '/tmp/mail.sqlite';
  process.env.JOT_SITES = '/tmp/sites.json';
  try {
    const b = lookupArgs('/tmp/l.jsonl');
    const table = b[b.indexOf('-c', b.findIndex((s) => s.startsWith('mcp_servers.jot.args'))) + 1];
    assert.match(table, /JOT_SITES = "\/tmp\/sites\.json"/);
    assert.match(table, /JOT_MAIL_DB = "\/tmp\/mail\.sqlite"/);
  } finally {
    delete process.env.JOT_MAIL_DB;
    delete process.env.JOT_SITES;
  }
});

test('先查好的网站数据：只看在跑的站，一个都没有就不查', async () => {
  const { siteSnapshot } = await import('../src/lookup.mjs');
  assert.equal(await siteSnapshot([]), null);
  assert.equal(await siteSnapshot([{ domain: 'old.app', status: 'paused' }]), null);
});

test('看代码：list_files、grep_code、read_file 只看 git 登记的文件，密钥文件读不了，内容脱敏', async () => {
  const ls = await listFiles({ project: 'shop' });
  assert.match(ls, /## shop（1 个文件）\nsrc\/signup\.ts/);
  assert.ok(!ls.includes('.env'), '.env 就算提交了也不列');

  const g = await grepCode({ query: 'limit' }); // 不写项目就找全部，不分大小写
  assert.match(g, /## shop\nsrc\/signup\.ts:1:export const LIMIT = 1;/);
  assert.match(await grepCode({ project: 'shop', query: 'DB_PASSWORD' }), /没有“DB_PASSWORD”/, '.env 里的不出现');
  assert.ok(!(await grepCode({ project: 'shop', query: 'const key' })).includes(SECRET), '找到的行里密钥遮掉');
  await assert.rejects(grepCode({ project: 'shop' }), /query 要写/);

  const r = await readFile({ project: 'shop', path: './src/signup.ts' });
  assert.match(r, /^## shop · src\/signup\.ts（共 3 行，这里是第 1–3 行）\n1: export const LIMIT = 1;/);
  assert.ok(!r.includes(SECRET) && r.includes('[已脱敏]'));
  assert.match(await readFile({ project: 'shop', path: 'src/signup.ts', start: 2, lines: 1 }), /这里是第 2–2 行，往后读用 start=3）\n2: const key/);
  await assert.rejects(readFile({ project: 'shop', path: '.env' }), /放密钥的文件/);
  await assert.rejects(readFile({ project: 'shop', path: '../../etc/hosts' }), /不能跳出项目/);
  await assert.rejects(readFile({ project: 'shop', path: '/etc/hosts' }), /相对路径/);
  await assert.rejects(readFile({ project: 'shop', path: 'src/nope.ts' }), /没有 src\/nope\.ts 这个文件/);
  await assert.rejects(readFile({ path: 'src/signup.ts' }), /project 要写/);

  // 指到项目外的软链接：git 里登记了也不读
  fs.symlinkSync('/etc/hosts', path.join(SHOP, 'hosts-link'));
  git('add', 'hosts-link');
  await assert.rejects(readFile({ project: 'shop', path: 'hosts-link' }), /指到项目外面/);
  git('rm', '-q', '--cached', 'hosts-link');
  fs.rmSync(path.join(SHOP, 'hosts-link'));
});

test('看代码的密钥防线：先遮再截、私钥块整块遮、拿密钥开头去搜搜不到、软链接指向密钥文件读不了', async () => {

  const g = await grepCode({ project: 'vault', query: 'postgresql' });
  assert.ok(g.includes('[已脱敏]') && !g.includes(PW.slice(0, 6)), `长行里的密码先遮再截：${g.slice(-120)}`);
  assert.match(await grepCode({ project: 'vault', query: PW.slice(0, 8) }), /没有/, '拿密钥开头去搜，搜不到');

  const r = await readFile({ project: 'vault', path: 'docs/deploy.txt', start: 4, lines: 4 });
  assert.match(r, /这里是第 4–7 行/);
  assert.ok(!r.includes('MIIEvQ') && !r.includes('AB12cd'), '从私钥中间读起，正文也遮');
  assert.match(r, /\n7: 最后一行$/, '行号不乱');
  await assert.rejects(readFile({ project: 'vault', path: 'docs/config.txt' }), /放密钥的文件/);
});
