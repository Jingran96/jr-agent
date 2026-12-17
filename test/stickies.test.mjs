// 首页便利贴：用临时目录，任务卡用一个假的索引，只测便利贴自己的规矩。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-stickies-'));
process.env.JOT_DATA = TMP;

const { localDate } = await import('../src/config.mjs');
const { addSticky, listStickies, MAX_STICKIES, orderStickies, removeSticky, restoreSticky, updateSticky } = await import('../src/stickies.mjs');

after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const FILE = path.join(TMP, 'state', 'stickies.json');
beforeEach(() => fs.rmSync(FILE, { force: true }));

const today = localDate();
const yesterday = localDate(new Date(Date.now() - 86400000));
const index = {
  tasks: new Map([
    ['T-0001', { id: 'T-0001', title: '给老用户发邮件', status: 'open', due: '2026-11-11', project: 'demoimg', sources: ['20261110-045946-082b'] }],
    ['T-0002', { id: 'T-0002', title: '今天做完的', status: 'done', done_at: `${today}T10:00:00+08:00`, sources: [] }],
    ['T-0003', { id: 'T-0003', title: '昨天做完的', status: 'done', done_at: `${yesterday}T10:00:00+08:00`, sources: [] }],
    ['T-0004', { id: 'T-0004', title: '不做了', status: 'dropped', sources: [] }],
  ]),
};
const texts = () => listStickies(index).notes.map((n) => n.text);

test('自己写的：空的不收，多行和颜色原样存，换行统一', () => {
  assert.throws(() => addSticky({ text: '   ' }, index), /写点什么/);
  const a = addSticky({ text: '喝水\r\n每小时站一次', color: 'b' }, index);
  const b = addSticky({ text: '发票', color: '红' }, index);
  assert.equal(a.text, '喝水\n每小时站一次');
  assert.equal(a.color, 'b');
  assert.equal(b.color, 'y', '不认识的颜色退回黄色');
  assert.match(a.id, /^s[0-9a-f]{8}$/);
  assert.equal(addSticky({ text: 'x'.repeat(500) }, index).text.length, 200);
});

test('贴待办：标题跟着任务卡走，同一件只能贴一次，编号不对或没有就拒绝', () => {
  const n = addSticky({ task: 'T-0001' }, index);
  assert.equal(n.text, '给老用户发邮件');
  assert.throws(() => addSticky({ task: 'T-0001' }, index), /已经贴上/);
  assert.throws(() => addSticky({ task: 'T-9999' }, index), /没有这件待办/);
  assert.throws(() => addSticky({ task: '../etc' }, index), /编号不对/);
  index.tasks.get('T-0001').title = '给老用户发邮件（改过）';
  const [v] = listStickies(index).notes;
  assert.equal(v.text, '给老用户发邮件（改过）');
  assert.equal(v.due, '2026-11-11');
  assert.equal(v.project, 'demoimg');
  assert.equal(v.entry_id, '20261110-045946-082b');
  index.tasks.get('T-0001').title = '给老用户发邮件';
  assert.throws(() => updateSticky(n.id, { text: '改字' }), /跟着待办走/);
  assert.equal(updateSticky(n.id, { color: 'g' }).color, 'g');
});

test('做完的待办留到当天，第二天自动撕掉；任务卡没了就标 gone', () => {
  addSticky({ task: 'T-0002' }, index);
  addSticky({ task: 'T-0003' }, index);
  addSticky({ task: 'T-0004' }, index);
  const notes = listStickies(index).notes;
  assert.deepEqual(notes.map((n) => n.task), ['T-0002', 'T-0004']);
  assert.equal(notes[0].done, true);
  assert.equal(notes[1].gone, true);
  assert.equal(JSON.parse(fs.readFileSync(FILE, 'utf8')).length, 2, '撕掉的从文件里也删了');
});

test('最多 8 张；撕掉能原样贴回原来的位置', () => {
  for (let i = 0; i < MAX_STICKIES; i++) addSticky({ text: `第 ${i} 张` }, index);
  assert.throws(() => addSticky({ text: '再来一张' }, index), /最多贴/);
  const id = listStickies(index).notes[2].id;
  const out = removeSticky(id);
  assert.equal(out.at, 2);
  assert.ok(!texts().includes('第 2 张'));
  restoreSticky(out);
  assert.equal(texts()[2], '第 2 张');
  restoreSticky(out); // 撤销点两次也只贴一张
  assert.equal(texts().length, MAX_STICKIES);
  assert.throws(() => removeSticky('s00000000'), /撕掉了/);
  assert.throws(() => restoreSticky({ note: { id: '../x', text: 'a' } }), /贴不回去/);
});

test('拖动换位置：按给的顺序排，没提到的接在后面', () => {
  const [a, b, c] = ['甲', '乙', '丙'].map((text) => addSticky({ text }, index));
  orderStickies([c.id, a.id]);
  assert.deepEqual(texts(), ['丙', '甲', '乙']);
  assert.throws(() => orderStickies('乱写'), /顺序/);
  assert.equal(updateSticky(b.id, { text: '  乙改  ' }).text, '乙改');
  assert.throws(() => updateSticky(b.id, { text: '' }), /写点什么/);
});
