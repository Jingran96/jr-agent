// 和真的 gemini 命令行联调：本机没装 gemini 就跳过。
// 让它连本机的假 Gemini API（GOOGLE_GEMINI_BASE_URL），GEMINI_CLI_HOME 指到临时目录，用假 key，不碰真实的 ~/.gemini、不花钱。
// 看的是 gemini 升级以后，我们靠它的设置文件、规则文件关掉的东西还是关着的。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { startFakeGeminiApi } from './fake-gemini-api.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-gmcli-'));
const DATA = path.join(TMP, 'data');
const EMPTY = path.join(TMP, 'empty');
const GHOME = path.join(TMP, 'ghome');
for (const d of [DATA, EMPTY, path.join(GHOME, '.gemini')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(GHOME, '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }));
const api = await startFakeGeminiApi();
Object.assign(process.env, {
  JOT_DATA: DATA, JOT_AICODING: EMPTY, JOT_BUTLER: EMPTY, JOT_CODEX_HOME: EMPTY, JOT_CLAUDE_DIR: EMPTY,
  JOT_SITE_STATS: path.join(EMPTY, 'none.mjs'), JOT_TRAFFIC_STATS: path.join(EMPTY, 'none.mjs'), JOT_GA4_STATS: path.join(EMPTY, 'none.mjs'),
  JOT_GEMINI_WORK: path.join(TMP, 'work'), GEMINI_CLI_HOME: GHOME, GEMINI_API_KEY: 'fake-key-for-test', GOOGLE_GEMINI_BASE_URL: api.url,
  NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1',
});
for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GENAI_USE_GCA']) delete process.env[k];
process.env.JOT_AI = 'gemini';
// childEnv() 在 macOS 上会读系统代理，连本机的假接口时不要
process.env.HTTPS_PROXY = '';

const { findBin } = await import('../src/config.mjs');
const skip = findBin('gemini') ? false : '本机没装 gemini 命令行';
const g = await import('../src/ai-gemini.mjs');

after(() => {
  api.server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

const sessionsLeft = () => (fs.existsSync(path.join(GHOME, '.gemini', 'tmp')) ? fs.readdirSync(path.join(GHOME, '.gemini', 'tmp'), { recursive: true }).filter((f) => /session-/.test(f)) : []);

test('整理：真 gemini 不带任何工具，按我们的系统提示答，JSON 取得出来', { skip, timeout: 90_000 }, async () => {
  const r = await g.runGeminiJson({ prompt: '整理这条', schema: { type: 'object' }, model: 'flash-lite' });
  assert.deepEqual(r.data, { ok: true, n: 3 });
  const req = api.seen.at(-1);
  assert.deepEqual(req.tools, []);
  assert.match(req.system, /JSON Schema/);
  assert.match(req.url, /flash-lite/);
  assert.deepEqual(sessionsLeft(), []);
});

test('对话：只带联网和 jot 查询，jot 查询真能调通；不联网时一个工具都没有', { skip, timeout: 90_000 }, async () => {
  const lookupLog = path.join(TMP, 'lookup.jsonl');
  const r = await g.runGeminiText({ prompt: 'USE_LESSONS 查经验', instructions: '你是助手', model: 'flash', lookupLog, web: 'live' });
  assert.equal(r.text, '查到了');
  const first = api.seen.find((s) => /USE_LESSONS/.test(s.userText));
  assert.deepEqual(first.tools.filter((t) => !t.startsWith('mcp_jot_')).sort(), ['google_web_search', 'web_fetch']);
  assert.ok(first.tools.includes('mcp_jot_lessons'));
  assert.equal(first.system, '你是助手');
  assert.match(fs.readFileSync(lookupLog, 'utf8'), /"tool":"lessons"/);
  const n = api.seen.length;
  await g.runGeminiText({ prompt: '你好', instructions: '你是助手', model: 'flash' });
  assert.deepEqual(api.seen[n].tools, []);
  assert.deepEqual(sessionsLeft(), []);
});

test('模型想执行命令：真 gemini 里没有这个工具，我们这边也马上停', { skip, timeout: 90_000 }, async () => {
  await assert.rejects(g.runGeminiText({ prompt: 'USE_SHELL', instructions: 'x', model: 'flash' }), (e) => e.blocked && /run_shell_command/.test(e.message));
});
