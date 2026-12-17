// 整理完必须发 change，页面才会刷新卡片，否则卡片一直显示“正在整理”。用假 codex，不花 token，也不碰真实数据。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
const prompt = a[a.length - 1];
const items = [...prompt.matchAll(/<item id="([^"]+)"/g)].map(([, id]) => ({ id, title: '整理好了', type: '想法', project: null, tags: [], summary: null, event_date: null, tasks: [] }));
setTimeout(() => {
  fs.writeFileSync(a[a.indexOf('-o') + 1], JSON.stringify({ items }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }));
}, 200);
`;

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

test('整理完会通知页面刷新', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-refresh-'));
  fs.writeFileSync(path.join(dir, 'codex'), FAKE_CODEX, { mode: 0o755 });
  const data = path.join(dir, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ organize: { enabled: true, batchDelayMs: 50 } }));
  const port = await freePort();
  const base = `http://localhost:${port}`;
  const server = spawn(process.execPath, ['src/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, JOT_PORT: String(port), JOT_DATA: data, JOT_BUTLER: path.join(dir, 'no-butler'), JOT_AICODING: path.join(dir, 'no-aicoding') },
    stdio: 'ignore',
  });
  const stream = new AbortController();
  t.after(async () => {
    stream.abort();
    await new Promise((r) => {
      server.once('exit', r);
      server.kill();
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/overview`).then(() => true, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  const res = await fetch(`${base}/api/stream`, { signal: stream.signal });
  const { id } = await fetch(`${base}/api/capture`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '一条新记录', source: 'test' }) }).then((r) => r.json());

  // 等到这样一次 change：收到时这条已经整理好了
  const organizedSeenOnChange = async () => {
    let buf = '';
    for await (const chunk of res.body) {
      buf += Buffer.from(chunk).toString();
      if (!buf.includes('"type":"change"')) continue;
      buf = '';
      const e = await fetch(`${base}/api/entry/${id}`).then((r) => r.json());
      if (e.status === 'organized') return e;
    }
  };
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('整理完 8 秒内没收到 change')), 8000).unref());
  const e = await Promise.race([organizedSeenOnChange(), timeout]);
  assert.equal(e.title, '整理好了');
});
