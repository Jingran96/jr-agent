// 换模型：能选的只有 Codex 列出来的模型和它支持的力度，存进 data/config.json 不动别的设置。
// 用临时目录和假的 models_cache.json，不碰真实的 ~/.codex，也不调用模型。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-models-'));
const DATA = path.join(TMP, 'data');
const CODEX = path.join(TMP, 'codex');
const EMPTY = path.join(TMP, 'empty');
for (const d of [DATA, CODEX, EMPTY]) fs.mkdirSync(d, { recursive: true });
Object.assign(process.env, { JOT_DATA: DATA, JOT_CODEX_HOME: CODEX, JOT_AICODING: EMPTY, JOT_BUTLER: EMPTY });
const CONFIG = path.join(DATA, 'config.json');
fs.writeFileSync(CONFIG, JSON.stringify({ projects: ['blue'], organize: { enabled: false, dailyCallCap: 7 } }), { mode: 0o600 });

const level = (...xs) => xs.map((effort) => ({ effort, description: effort }));
const CACHE = {
  fetched_at: '2026-11-23T21:46:55Z',
  models: [
    { slug: 'big-one', display_name: 'Big One', description: 'Most capable.', default_reasoning_level: 'low', supported_reasoning_levels: level('low', 'medium', 'high', 'ultra'), visibility: 'list', priority: 3, input_modalities: ['text', 'image'] },
    { slug: 'secret', display_name: 'Secret', visibility: 'hide', priority: 1, supported_reasoning_levels: level('low') },
    { slug: 'cheap', display_name: 'Cheap', description: 'Fast and affordable.', default_reasoning_level: 'medium', supported_reasoning_levels: level('low', 'medium', 'high'), visibility: 'list', priority: 2, input_modalities: ['text', 'image'] },
    { slug: 'text-only', display_name: 'Text Only', default_reasoning_level: 'medium', supported_reasoning_levels: level('medium'), visibility: 'list', priority: 4, input_modalities: ['text'] },
  ],
};
const writeCache = (c) => fs.writeFileSync(path.join(CODEX, 'models_cache.json'), JSON.stringify(c));
writeCache(CACHE);

const { config } = await import('../src/config.mjs');
const M = await import('../src/models.mjs');

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('能选的模型：按 Codex 的顺序，隐藏的不列，带上支持的力度', () => {
  const { models, fetched_at } = M.availableModels();
  assert.equal(fetched_at, CACHE.fetched_at);
  assert.deepEqual(models.map((m) => m.id), ['cheap', 'big-one', 'text-only']);
  assert.deepEqual(models[1].efforts, ['low', 'medium', 'high', 'ultra']);
  assert.equal(models[0].name, 'Cheap');
  assert.equal(models[2].images, false);
});

test('换模型：存进 config.json，别的设置原样留着，马上生效', () => {
  assert.equal(config().organize.model, 'gpt-6-luna', '没设过时用默认的');
  const s = M.setModel('organize', { model: 'big-one', effort: 'medium' });
  assert.deepEqual(s.organize, { model: 'big-one', effort: 'medium' });
  assert.equal(config().organize.model, 'big-one');
  assert.equal(config().organize.effort, 'medium');
  const saved = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  assert.deepEqual(saved.projects, ['blue']);
  assert.equal(saved.organize.enabled, false);
  assert.equal(saved.organize.dailyCallCap, 7);
  assert.equal(fs.statSync(CONFIG).mode & 0o777, 0o600, '文件权限不变');

  // 只换模型不给力度：新模型有现在这档就沿用，没有就用它的默认档
  assert.equal(M.setModel('organize', { model: 'cheap' }).organize.effort, 'medium');
  M.setModel('organize', { model: 'big-one', effort: 'ultra' });
  assert.deepEqual(M.setModel('organize', { model: 'cheap' }).organize, { model: 'cheap', effort: 'medium' }, 'cheap 没有 ultra，用它的默认 medium');

  // 对话、复盘分开设；复盘不带图，不能看图的模型也能用
  M.setModel('review', { model: 'text-only' });
  assert.equal(config().review.model, 'text-only');
  M.setModel('chat', { model: 'big-one', effort: 'high' });
  assert.equal(config().chat.model, 'big-one');
  assert.equal(config().organize.model, 'cheap');
});

test('换模型：列表外的模型、不支持的力度、整理和对话用不能看图的模型，都不收', () => {
  const before = fs.readFileSync(CONFIG, 'utf8');
  assert.throws(() => M.setModel('organize', { model: 'secret' }), /不在 Codex 能用的模型里/);
  assert.throws(() => M.setModel('organize', { model: 'nope' }), /不在 Codex 能用的模型里/);
  assert.throws(() => M.setModel('organize', { model: 'cheap', effort: 'ultra' }), /没有“超高”这一档/);
  assert.throws(() => M.setModel('organize', { model: 'text-only' }), /不能看图，自动整理用不了/);
  assert.throws(() => M.setModel('chat', { model: 'text-only' }), /不能看图，对话用不了/);
  assert.throws(() => M.setModel('butler', { model: 'cheap' }), /不认识这个用途/);
  assert.equal(fs.readFileSync(CONFIG, 'utf8'), before, '没改成的不动文件');

  writeCache({ models: [] });
  assert.deepEqual(M.availableModels().models, []);
  assert.throws(() => M.setModel('organize', { model: 'cheap' }), /读不到 Codex 的模型列表/);
  writeCache(CACHE);

  fs.writeFileSync(CONFIG, '{ 手改坏了');
  assert.throws(() => M.setModel('organize', { model: 'cheap' }), (e) => e.status === 409);
  assert.equal(fs.readFileSync(CONFIG, 'utf8'), '{ 手改坏了', '写坏的配置不覆盖');
  fs.writeFileSync(CONFIG, before);
});

test('服务：/api/models 列出能选的和现在用的，PATCH 换了以后整理状态跟着变', async (t) => {
  const port = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port: p } = s.address();
      s.close(() => resolve(p));
    });
  });
  const base = `http://localhost:${port}`;
  const server = spawn(process.execPath, ['src/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, JOT_PORT: String(port), JOT_CLAUDE_DIR: EMPTY },
    stdio: 'ignore',
  });
  t.after(() => new Promise((r) => {
    if (server.exitCode !== null || server.signalCode !== null) return r();
    server.once('exit', r);
    server.kill();
  }));
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/overview`).then(() => true, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const list = await (await fetch(`${base}/api/models`)).json();
  assert.deepEqual(list.models.map((m) => m.id), ['cheap', 'big-one', 'text-only']);
  assert.equal(list.settings.organize.model, 'cheap');
  assert.equal(list.uses.organize, '自动整理');

  const patch = (body) => fetch(`${base}/api/models`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const ok = await patch({ use: 'organize', model: 'big-one', effort: 'high' });
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).settings.organize, { model: 'big-one', effort: 'high' });
  const o = await (await fetch(`${base}/api/overview`)).json();
  assert.equal(o.organizer.model, 'big-one');
  assert.equal(o.organizer.effort, 'high');

  const no = await patch({ use: 'organize', model: 'big-one', effort: 'xhigh' });
  assert.equal(no.status, 400);
  assert.match((await no.json()).error, /没有“很高”这一档/);
});
