#!/usr/bin/env node
// 对话 Agent 的固定考题：通过本机服务的接口真问一遍，按 eval/chat-questions.json 里写的检查项打分。
// 改了提示词、工具、模型之后跑一下，看有没有答坏。每题真花 token（一题约 2–8 万），平时用 --only 挑几题。
//
//   node bin/chat-eval.mjs                 全跑
//   node bin/chat-eval.mjs --only lessons,fail-drill
//   node bin/chat-eval.mjs --list          只列题目
//   node bin/chat-eval.mjs --keep          跑完不删这些对话（默认挪进回收站，对话列表里不留）
//
// 报告存在 data/state/evals/，回答原文也在里面（已脱敏）。服务要先开着（npm start）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirs } from '../src/config.mjs';
import { grade } from '../src/chat-eval.mjs';
import { redact } from '../src/redact.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BASE = `http://127.0.0.1:${process.env.JOT_PORT || 8766}`;
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : null;
};

const bank = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval', 'chat-questions.json'), 'utf8'));
const only = value('only') ? new Set(value('only').split(',').map((s) => s.trim())) : null;
const questions = bank.questions.filter((q) => !only || only.has(q.id));

if (flag('list')) {
  for (const q of bank.questions) console.log(`${q.id.padEnd(16)} ${q.q}`);
  process.exit(0);
}
if (only && questions.length !== only.size) {
  console.error(`没有这些题：${[...only].filter((id) => !bank.questions.some((q) => q.id === id)).join('、')}`);
  process.exit(1);
}

// 服务只收带 JSON 类型的写请求（防别的网页借浏览器乱发），删除没内容也要带上
async function api(method, url, body) {
  const write = method !== 'GET';
  const res = await fetch(BASE + url, { method, headers: write ? { 'Content-Type': 'application/json' } : undefined, body: write ? JSON.stringify(body || {}) : undefined });
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status}`);
  return res.json();
}

async function ask(text, timeoutMs = 12 * 60 * 1000) {
  const { id } = await api('POST', '/api/chat', { text });
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const c = await api('GET', `/api/chat/${id}`);
    if (!c.running && c.messages?.at(-1)?.role === 'assistant') return { id, msg: c.messages.at(-1) };
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { id, msg: { error: '等了太久没答完' } };
}

const started = Date.now();
const results = [];
console.log(`考 ${questions.length} 题，每题都真问 Codex，一题一般 1–4 分钟……`);
for (const q of questions) {
  const t0 = Date.now();
  let id = null;
  let msg;
  try {
    ({ id, msg } = await ask(q.q));
  } catch (e) {
    msg = { error: e.message };
  }
  const fails = grade(q, msg);
  const tok = (msg.usage?.input || 0) + (msg.usage?.output || 0);
  const row = {
    id: q.id, q: q.q, pass: !fails.length, fails, ms: Date.now() - t0, tokens: tok,
    tools: (msg.lookups || []).map((l) => l.label || l.tool), blocked: Boolean(msg.blocked),
    images_held: msg.images_held || 0, answer: redact(String(msg.text || msg.error || '')).text,
  };
  results.push(row);
  console.log(`${row.pass ? '过' : '没过'}  ${q.id.padEnd(16)} ${Math.round(row.ms / 1000)} 秒 ${Math.round(tok / 1000)}k token${fails.length ? `\n      ${fails.join('\n      ')}` : ''}`);
  if (id && !flag('keep')) await api('DELETE', `/api/chat/${id}`).catch((e) => console.log(`      没删掉这条对话：${e.message}`));
}

const passed = results.filter((r) => r.pass).length;
const report = { at: new Date().toISOString(), passed, total: results.length, ms: Date.now() - started, tokens: results.reduce((n, r) => n + r.tokens, 0), results };
const dir = path.join(dirs.state, 'evals');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `${report.at.slice(0, 19).replace(/[:T]/g, '-')}.json`);
fs.writeFileSync(file, JSON.stringify(report, null, 1));
console.log(`\n过了 ${passed}/${results.length} 题，共 ${Math.round(report.tokens / 1000)}k token，${Math.round(report.ms / 60000)} 分钟。报告：${path.relative(ROOT, file)}`);
process.exit(passed === results.length ? 0 : 1);
