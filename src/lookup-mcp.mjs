#!/usr/bin/env node
// 给 Agent（codex exec）用的 MCP 服务：只读查 Claude、Codex 会话和 git 提交（见 lookup.mjs）。
// stdio 传输，每行一条 JSON-RPC。每次对话单独起一个进程，查询次数有上限，免得一问烧掉太多额度。
// 每次查询记一行到 JOT_LOOKUP_LOG，对话页据此显示“正在查……”和“查了几次”。
import fs from 'node:fs';
import readline from 'node:readline';
import { callTool, TOOLS } from './lookup.mjs';
import { redact } from './redact.mjs';

const MAX_CALLS = Number(process.env.JOT_LOOKUP_MAX) || 20;
const LOG = process.env.JOT_LOOKUP_LOG;
let calls = 0;

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
const log = (row) => {
  if (!LOG) return;
  try {
    fs.appendFileSync(LOG, `${JSON.stringify(row)}\n`);
  } catch {}
};

async function handle({ id, method, params }) {
  if (method === 'initialize') {
    return { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'jot-lookup', version: '1.0.0' } };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: TOOLS };
  if (method === 'tools/call') {
    const name = String(params?.name || '');
    const args = params?.arguments || {};
    calls += 1;
    const started = Date.now();
    let text;
    let isError = false;
    if (calls > MAX_CALLS) {
      text = `这一问最多查 ${MAX_CALLS} 次，已经用完了。请根据已经查到的内容回答，没查到的直说。`;
      isError = true;
    } else {
      try {
        text = await callTool(name, args);
      } catch (e) {
        text = `没查到：${e.message}`;
        isError = true;
      }
    }
    // 出口再遮一遍：各工具自己遮过，网站数据、报错信息（可能带连接串）在这里兜底
    text = redact(String(text ?? '')).text;
    log({ at: new Date().toISOString(), tool: name, args, chars: text.length, ms: Date.now() - started, ...(isError ? { error: true } : {}) });
    return { content: [{ type: 'text', text }], isError };
  }
  throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined || msg.id === null) return; // 通知不用回
  try {
    send({ id: msg.id, result: await handle(msg) });
  } catch (e) {
    send({ id: msg.id, error: { code: e.code || -32603, message: e.message } });
  }
});
