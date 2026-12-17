// 整理队列的并发：识别图片文字要等一会，这期间再点“立即整理”不能把同一批再发一次。
// 用假 codex 和假 OCR，不花 token，也不碰真实数据。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-organizer-'));
const BIN = path.join(TMP, 'bin');
const CALLS = path.join(TMP, 'codex-calls.log');
process.env.JOT_DATA = path.join(TMP, 'data');
process.env.JOT_BUTLER = path.join(TMP, 'no-butler');
process.env.JOT_AICODING = path.join(TMP, 'no-aicoding');
process.env.PATH = `${BIN}:${process.env.PATH}`;

// 假 codex：每调一次记一行（附了几张图、提示词），把收到的每条都整理成同一个标题
fs.mkdirSync(BIN, { recursive: true });
fs.writeFileSync(path.join(BIN, 'codex'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
const prompt = a[a.length - 1];
fs.appendFileSync(${JSON.stringify(CALLS)}, JSON.stringify({ images: a.filter((x) => x === '-i').length, prompt }) + '\\n');
const items = [...prompt.matchAll(/<item id="([^"]+)"/g)].map(([, id]) => ({ id, title: '整理好了', type: '资料', project: null, tags: [], summary: null, event_date: null, tasks: [] }));
fs.writeFileSync(a[a.indexOf('-o') + 1], JSON.stringify({ items }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }));
`, { mode: 0o755 });

// 假 OCR：放在 ocr.mjs 找编译好的识别程序的位置，慢一点返回足够长的文字（这样不用把图发给模型）；
// 图片内容里有 notext 的当成照片，认不出字，得把图发给模型
const OCR = path.join(process.env.JOT_DATA, 'state', 'bin', 'ocr');
fs.mkdirSync(path.dirname(OCR), { recursive: true });
fs.writeFileSync(OCR, '#!/bin/sh\nif grep -q notext "$1"; then exit 0; fi\nsleep 0.4\necho "截图里识别出来的文字，足够长，不用把图片发给模型看一二三四五"\n', { mode: 0o755 });
const codexCalls = () => (fs.existsSync(CALLS) ? fs.readFileSync(CALLS, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

const { addEntry, Index, readEntry } = await import('../src/store.mjs');
const { Organizer } = await import('../src/organizer.mjs');
const { todayUsage } = await import('../src/codex.mjs');

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('识别图片文字期间再点“立即整理”，同一批只发一次', async () => {
  const { id } = addEntry({ text: '', images: [{ name: 'shot.png', buffer: Buffer.from('not really a png') }], source: 'test' });
  const index = new Index();
  index.refresh();
  const organizer = new Organizer(index);

  const first = organizer.run(); // 开始识别图片文字
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(organizer.state().running, true, '识别图片文字时就算在整理');
  const second = organizer.flush(); // 这时用户点了“立即整理”
  await Promise.all([first, second]);

  assert.equal(codexCalls().length, 1, 'codex 只调一次');
  assert.equal(todayUsage().calls, 1, '每日整理次数只算一次');
  assert.equal(readEntry(id).status, 'organized');
  assert.equal(organizer.state().running, false);
});

test('没有要整理的：不占着“正在整理”', async () => {
  const index = new Index();
  index.refresh();
  const organizer = new Organizer(index);
  await organizer.run();
  assert.equal(organizer.state().running, false);
});

test('认不出字的图比一批的上限（3 张）还多：只附前 3 张照样整理，不会一直卡着', async () => {
  const images = [1, 2, 3, 4, 5].map((i) => ({ name: `photo${i}.png`, buffer: Buffer.from(`notext photo ${i}`) }));
  const { id } = addEntry({ text: '', images, source: 'test' });
  const index = new Index();
  index.refresh();
  const organizer = new Organizer(index);
  const before = codexCalls().length;
  await organizer.run();

  const calls = codexCalls().slice(before);
  assert.equal(calls.length, 1, '这条要发给模型');
  assert.equal(calls[0].images, 3, '只附前 3 张，不超过一批的图片上限');
  assert.match(calls[0].prompt, /共 5 张图，附件里是前 3 张/, '告诉模型没附全');
  assert.equal(readEntry(id).status, 'organized');
});
