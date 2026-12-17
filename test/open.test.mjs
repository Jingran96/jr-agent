// jot open 什么时候跳回已开窗口，什么时候新开。osascript 和 open 都换成假的，测试不会弹任何真窗口
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const JOT = fileURLToPath(new URL('../bin/jot.mjs', import.meta.url));

async function jotOpen(osascriptReply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-open-'));
  const log = path.join(dir, 'calls.log');
  const stub = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('osascript', `printf 'osascript %s\\n' "$3" >> "${log}"\n${osascriptReply}`);
  stub('open', `printf 'open %s\\n' "$*" >> "${log}"`);

  // 假装服务已经在跑
  const server = http.createServer((_, res) => res.end('{}'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const child = spawn(process.execPath, [JOT, 'open'], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, JOT_PORT: String(port), JOT_DATA: path.join(dir, 'data') },
    stdio: 'ignore',
  });
  await new Promise((r) => child.once('exit', r));
  server.closeAllConnections();
  await new Promise((r) => server.close(r));

  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  fs.rmSync(dir, { recursive: true, force: true });
  return { calls, base: `http://localhost:${port}` };
}

test('已开着窗口就跳回去，不新开', async () => {
  const { calls, base } = await jotOpen('echo found');
  assert.deepEqual(calls, [`osascript ${base}/`]);
});

test('没有已开的窗口才新开', async () => {
  const { calls, base } = await jotOpen('echo none');
  assert.equal(calls.length, 2);
  assert.equal(calls[1], `open -na Google Chrome --args --app=${base} --window-size=1400,900`);
});

test('没授权控制 Chrome，照旧新开窗口', async () => {
  const { calls, base } = await jotOpen('echo "不允许发送 Apple 事件" >&2; exit 1');
  assert.equal(calls.length, 2);
  assert.equal(calls[1], `open -na Google Chrome --args --app=${base} --window-size=1400,900`);
});
