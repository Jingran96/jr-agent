// 兼容 OpenAI 的接口（OpenAI、DeepSeek、OpenRouter、硅基流动、本机的 Ollama / LM Studio……）：填地址、key、模型就能用。
// 整理要按 schema 出 JSON：先用 json_schema，接口不认就退到 json_object，再不认就只靠提示词。
// 对话的本地只读查询和 Codex、Claude 用同一个 jot MCP 进程（src/lookup-mcp.mjs），查了什么、次数上限、出口脱敏都一样。
// 这条路不联网：接口本身没有搜索，对话里会说一声。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { config, ROOT } from './config.mjs';
import { INSTRUCTIONS, lookupEnv, recordUsage } from './codex.mjs';
import { redact } from './redact.mjs';

const scrub = (s) => redact(String(s ?? '')).text;
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const MAX_ROUNDS = 12;

function settings() {
  const c = config().ai.openai;
  if (!c.apiKey && !/^https?:\/\/(localhost|127\.0\.0\.1)/.test(c.baseUrl)) throw Object.assign(new Error('还没填 API key，到设置里填上'), { status: 503 });
  return c;
}

function userContent(prompt, images, vision) {
  const parts = [{ type: 'text', text: prompt }];
  if (!vision) return images.length ? `${prompt}\n\n（附了 ${images.length} 张图，这个模型看不了图）` : prompt;
  for (const img of images) {
    const type = MIME[path.extname(img).toLowerCase()];
    if (!type) continue;
    try {
      parts.unshift({ type: 'image_url', image_url: { url: `data:${type};base64,${fs.readFileSync(img).toString('base64')}` } });
    } catch {}
  }
  return parts.length === 1 ? prompt : parts;
}

async function post(body, { timeoutMs, signal }) {
  const c = settings();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error(`接口超时（${timeoutMs / 1000} 秒）`)), timeoutMs);
  const onAbort = () => ctl.abort(Object.assign(new Error('已停止'), { stopped: true }));
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(`${c.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {}) },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    if (!res.ok) {
      const msg = json?.error?.message || json?.message || text.slice(0, 300);
      throw Object.assign(new Error(`接口报错 ${res.status}：${scrub(msg)}`), { status: res.status, body: msg });
    }
    return json;
  } catch (e) {
    if (ctl.signal.aborted && ctl.signal.reason instanceof Error) throw ctl.signal.reason;
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

const usageOf = (j) => ({ input_tokens: j?.usage?.prompt_tokens || 0, output_tokens: j?.usage?.completion_tokens || 0 });
const addUsage = (a, b) => ({ input_tokens: a.input_tokens + b.input_tokens, output_tokens: a.output_tokens + b.output_tokens });

/** 从回复里取 JSON：去掉 ``` 围栏，取第一个 { 到最后一个 } */
export function parseJsonReply(s) {
  const t = String(s || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    return JSON.parse(t);
  } catch {}
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('模型没按格式回答');
}

/** 按 schema 返回 { data, usage, ms } */
export async function runOpenAiJson({ prompt, schema, model, images = [], timeoutMs = 180_000 }) {
  const c = settings();
  const system = `${INSTRUCTIONS}\n输出必须是一个 JSON 对象，符合这个 JSON Schema：\n${JSON.stringify(schema)}`;
  const messages = [{ role: 'system', content: system }, { role: 'user', content: userContent(scrub(prompt), images, c.vision) }];
  const formats = [{ type: 'json_schema', json_schema: { name: 'out', schema, strict: false } }, { type: 'json_object' }, null];
  const started = Date.now();
  let lastErr;
  for (const fmt of formats) {
    try {
      const j = await post({ model: model || c.model, messages, ...(fmt ? { response_format: fmt } : {}) }, { timeoutMs });
      const usage = usageOf(j);
      const ms = Date.now() - started;
      recordUsage(usage, ms);
      return { data: parseJsonReply(j?.choices?.[0]?.message?.content), usage, ms };
    } catch (e) {
      lastErr = e;
      // 只有接口不认 response_format 时才换下一种；别的错（key 不对、超时）直接报
      if (!(e.status === 400 || e.status === 422) || !/response_format|json_schema|json_object|schema/i.test(String(e.body || e.message))) throw e;
    }
  }
  throw lastErr;
}

/** 起一个 jot MCP 进程，按行收发 JSON-RPC */
function mcpClient(log) {
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'lookup-mcp.mjs')], { env: lookupEnv(log), stdio: ['pipe', 'pipe', 'ignore'] });
  let seq = 0;
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      const m = JSON.parse(line);
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error.message));
      else w.resolve(m.result);
    } catch {}
  });
  child.on('error', () => {});
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  return { call, close: () => child.kill() };
}

/** 对话用：返回 { text, usage, ms }。接了本地查询时，模型要查什么就替它查，最多来回 MAX_ROUNDS 轮 */
export async function runOpenAiText({ prompt, instructions, model, images = [], timeoutMs = 180_000, signal, lookupLog = null, web = 'disabled' }) {
  const c = settings();
  const note = web !== 'disabled' ? '\n（这次用的接口不能联网搜索、打开网页；要查网上最新的东西时直说查不了。）' : '';
  const messages = [{ role: 'system', content: scrub(instructions) + note }, { role: 'user', content: userContent(scrub(prompt), images, c.vision) }];
  const mcp = lookupLog ? mcpClient(lookupLog) : null;
  const started = Date.now();
  let usage = { input_tokens: 0, output_tokens: 0 };
  try {
    let tools;
    if (mcp) {
      await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'jot', version: '1' } });
      const list = await mcp.call('tools/list', {});
      tools = (list.tools || []).map((t) => ({ type: 'function', function: { name: t.name, description: t.description || '', parameters: t.inputSchema || { type: 'object', properties: {} } } }));
    }
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const last = round === MAX_ROUNDS - 1;
      const j = await post({ model: model || c.model, messages, ...(tools?.length && !last ? { tools } : {}) }, { timeoutMs: Math.max(10_000, timeoutMs - (Date.now() - started)), signal });
      usage = addUsage(usage, usageOf(j));
      const msg = j?.choices?.[0]?.message || {};
      const calls = msg.tool_calls || [];
      if (!calls.length) {
        const text = String(msg.content || '').trim();
        const ms = Date.now() - started;
        recordUsage(usage, ms, 'chat');
        if (!text) throw new Error('模型没有给出回复');
        return { text, usage, ms };
      }
      messages.push({ role: 'assistant', content: msg.content || null, tool_calls: calls });
      for (const call of calls) {
        let args = {};
        try {
          args = JSON.parse(call.function?.arguments || '{}');
        } catch {}
        let out;
        try {
          const r = await mcp.call('tools/call', { name: call.function?.name, arguments: args });
          out = (r.content || []).map((x) => x.text || '').join('\n');
        } catch (e) {
          out = `没查到：${e.message}`;
        }
        messages.push({ role: 'tool', tool_call_id: call.id, content: scrub(out) });
      }
    }
    throw new Error('查了太多轮还没答完，换个问法试试');
  } finally {
    mcp?.close();
  }
}

/** 设置页“试一下”：列出接口上的模型（有的接口不给列表，返回空） */
export async function listRemoteModels() {
  const c = settings();
  const res = await fetch(`${c.baseUrl}/models`, { headers: c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {}, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return [];
  const j = await res.json().catch(() => null);
  return (j?.data || []).map((m) => m.id).filter(Boolean).slice(0, 200);
}
