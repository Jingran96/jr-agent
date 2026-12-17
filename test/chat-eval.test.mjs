// 对话考题的打分规则
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { grade } from '../src/chat-eval.mjs';
import { useKnownSecrets } from '../src/secrets.mjs';

test('打分：工具、正则、画图、加粗数字、长度、密钥', () => {
  useKnownSecrets([]);
  const q = { tools: ['site_stats'], anyTools: ['snapshot', 'site_traffic'], noTools: ['web'], include: ['失败', '(?i)CHATGPT'], exclude: ['没有数据'], chart: true, boldNums: 2, maxChars: 500 };
  const good = { text: '失败率 **12%**，失败 **30 次**，来源 chatgpt\n```chart\n{}\n```', lookups: [{ tool: 'site_stats' }, { tool: 'snapshot' }] };
  assert.deepEqual(grade(q, good), []);
  const bad = { text: `没有数据 **12%** ${'长'.repeat(600)} sk-${'a'.repeat(24)}`, lookups: [{ tool: 'web' }] };
  assert.deepEqual(grade(q, bad), [
    '没用 site_stats', 'snapshot、site_traffic 一个都没用', '不该用 web', '回答里没有 /失败/', '回答里没有 /(?i)CHATGPT/',
    '回答里不该有 /没有数据/', '该画图没画', '加粗的数字只有 1 个（要 2）', '太长：641 字（上限 500）', '回答里有像密钥的东西',
  ]);
  assert.deepEqual(grade(q, { error: '超时' }), ['出错：超时']);
});

test('考题文件：每题有 id 和问题，正则都写得对，id 不重复', () => {
  const bank = JSON.parse(fs.readFileSync(new URL('../eval/chat-questions.json', import.meta.url), 'utf8'));
  const ids = bank.questions.map((q) => q.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const q of bank.questions) {
    assert.ok(q.id && q.q, JSON.stringify(q));
    for (const s of [...(q.include || []), ...(q.exclude || [])]) assert.doesNotThrow(() => grade({ include: [s] }, { text: '' }), s);
  }
});
