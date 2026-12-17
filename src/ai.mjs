// 调模型的总入口：整理、对话、复盘、起草邮件都从这里走，按设置分给 Codex、Claude Code、Gemini CLI、兼容 OpenAI 的接口，或者不接 AI。
// 各家的细节在 codex.mjs、ai-claude.mjs、ai-gemini.mjs、ai-openai.mjs；这里只管挑哪家、没接时给一句能看懂的话。
// 模型和思考力度由调用方从 config() 里拿（config() 已经按现在用的那家换好了）。
import { config } from './config.mjs';
import { runCodexJson, runCodexText, todayUsage } from './codex.mjs';

export { todayUsage };

export const aiProvider = () => config().ai.provider;
export const aiReady = () => aiProvider() !== 'none';

const noAi = () => Object.assign(new Error('还没接 AI：到“设置”里选 Codex、Claude Code、Gemini CLI，或者填一个 API key'), { status: 503, code: 'no-ai' });

export async function runJson(opts) {
  const p = aiProvider();
  if (p === 'codex') return runCodexJson(opts);
  if (p === 'claude') return (await import('./ai-claude.mjs')).runClaudeJson(opts);
  if (p === 'gemini') return (await import('./ai-gemini.mjs')).runGeminiJson(opts);
  if (p === 'openai') return (await import('./ai-openai.mjs')).runOpenAiJson(opts);
  throw noAi();
}

export async function runText(opts) {
  const p = aiProvider();
  if (p === 'codex') return runCodexText(opts);
  if (p === 'claude') return (await import('./ai-claude.mjs')).runClaudeText(opts);
  if (p === 'gemini') return (await import('./ai-gemini.mjs')).runGeminiText(opts);
  if (p === 'openai') return (await import('./ai-openai.mjs')).runOpenAiText(opts);
  throw noAi();
}

/** 设置页“试一下”：问一句最短的话，看能不能通 */
export async function testAi() {
  const p = aiProvider();
  if (p === 'none') throw noAi();
  const c = config().chat;
  const started = Date.now();
  const out = await runText({ prompt: '回一个字：好', instructions: '你在做连通测试，只回一个字。', model: c.model, effort: p === 'codex' ? 'low' : c.effort === 'default' ? 'default' : 'low', timeoutMs: 120_000 });
  return { provider: p, model: c.model, reply: out.text.slice(0, 40), ms: Date.now() - started };
}
