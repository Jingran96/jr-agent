// 整理、对话、复盘各用哪个模型，按现在用的那家 AI 列能选的：
// - Codex：它自己 /model 菜单里列出来的那些。Codex 把当前账号能用的模型缓存在 ~/.codex/models_cache.json，会自己定期刷新，这里只读不写
// - Claude Code：haiku / sonnet / opus 三个别名，跟着 Claude Code 自己升级到最新版
// - Gemini CLI：flash-lite / flash / pro 三个别名，同样跟着它自己升级
// - 兼容 OpenAI 的接口：设置里填的模型（可以填好几个，逗号隔开）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, updateUserConfig } from './config.mjs';

const codexHome = () => process.env.JOT_CODEX_HOME || path.join(os.homedir(), '.codex');

export const USES = { organize: '自动整理', chat: '对话', review: '复盘' };
export const EFFORT_CN = { default: '默认', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高', ultra: '超高' };
export const PROVIDER_CN = { codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini CLI', openai: 'API key', none: '没接 AI' };

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

let memo = { key: null, value: null };

/** Codex 能用的模型，按它自己的顺序排；隐藏的（内部审核用、实验用）不列。文件六百多 KB，没变就不重新解析 */
function codexModels() {
  const file = path.join(codexHome(), 'models_cache.json');
  let raw;
  try {
    const st = fs.statSync(file);
    const key = `${file}|${st.mtimeMs}|${st.size}`;
    if (memo.key === key) return memo.value;
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    memo = { key, value: null };
  } catch {
    memo = { key: null, value: null };
    return { models: [], fetched_at: null };
  }
  const models = (Array.isArray(raw?.models) ? raw.models : [])
    .filter((m) => typeof m?.slug === 'string' && m.slug && m.visibility === 'list')
    .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
    .map((m) => ({
      id: m.slug,
      name: typeof m.display_name === 'string' && m.display_name ? m.display_name : m.slug,
      description: typeof m.description === 'string' ? m.description : '',
      efforts: (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : []).map((l) => l?.effort).filter((e) => typeof e === 'string'),
      default_effort: typeof m.default_reasoning_level === 'string' ? m.default_reasoning_level : null,
      images: Array.isArray(m.input_modalities) ? m.input_modalities.includes('image') : true,
    }));
  memo.value = { models, fetched_at: typeof raw?.fetched_at === 'string' ? raw.fetched_at : null };
  return memo.value;
}

const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CLAUDE_MODELS = [
  { id: 'haiku', name: 'Claude Haiku', description: '最快最省，适合自动整理', efforts: CLAUDE_EFFORTS, default_effort: 'low', images: true },
  { id: 'sonnet', name: 'Claude Sonnet', description: '又快又聪明，适合对话和复盘', efforts: CLAUDE_EFFORTS, default_effort: 'medium', images: true },
  { id: 'opus', name: 'Claude Opus', description: '最聪明，慢一些、用量多', efforts: CLAUDE_EFFORTS, default_effort: 'high', images: true },
];

// images 说的是模型本身能看图；Gemini 命令行这条路现在传不了图，附图时会在问题后面说一声（见 ai-gemini.mjs）
const GEMINI_MODELS = [
  { id: 'flash-lite', name: 'Gemini Flash-Lite', description: '最快最省，适合自动整理', efforts: ['default'], default_effort: 'default', images: true },
  { id: 'flash', name: 'Gemini Flash', description: '又快又聪明，适合对话和复盘', efforts: ['default'], default_effort: 'default', images: true },
  { id: 'pro', name: 'Gemini Pro', description: '最聪明，慢一些；免费额度少', efforts: ['default'], default_effort: 'default', images: true },
];

function openaiModels() {
  const c = config().ai.openai;
  const ids = [...new Set(String(c.model || '').split(/[,，\s]+/).filter(Boolean))];
  return ids.map((id) => ({ id, name: id, description: '', efforts: ['default'], default_effort: 'default', images: c.vision }));
}

/** 现在这家能用的模型 */
export function availableModels() {
  const provider = config().ai.provider;
  if (provider === 'codex') return { provider, ...codexModels() };
  if (provider === 'claude') return { provider, models: CLAUDE_MODELS, fetched_at: null };
  if (provider === 'gemini') return { provider, models: GEMINI_MODELS, fetched_at: null };
  if (provider === 'openai') return { provider, models: openaiModels(), fetched_at: null };
  return { provider, models: [], fetched_at: null };
}

/** 现在每个用途用的模型和思考力度 */
export function modelSettings() {
  const c = config();
  return Object.fromEntries(Object.keys(USES).map((k) => [k, { model: c[k].model, effort: c[k].effort }]));
}

/**
 * 换模型：只收列表里有的模型、它支持的力度。没给力度时沿用现在的，新模型不支持就用它的默认档。
 * 存进 data/config.json，正在跑的这一批不受影响，下一批就用新的。Codex 存在老位置，别的家存在 ai.models.<家>
 */
export function setModel(use, { model, effort } = {}) {
  if (!Object.hasOwn(USES, use)) throw bad('不认识这个用途');
  const { provider, models } = availableModels();
  if (provider === 'none') throw bad('还没接 AI，先到设置里选一家');
  if (!models.length) throw bad(provider === 'codex' ? '读不到 Codex 的模型列表，先在终端里打开一次 codex 再试' : '还没填模型，先到设置里填');
  const m = models.find((x) => x.id === model);
  if (!m) throw bad(`${model || '（空）'} 不在 ${PROVIDER_CN[provider]} 能用的模型里`);
  // 整理和对话都会把图片直接给模型看，不支持看图的只能用来复盘
  if (use !== 'review' && !m.images) throw bad(`${m.name} 不能看图，${USES[use]}用不了`);
  const cur = config()[use].effort;
  const e = effort || (m.efforts.includes(cur) ? cur : m.default_effort || m.efforts[0]);
  if (!m.efforts.includes(e)) throw bad(`${m.name} 没有“${EFFORT_CN[e] || e}”这一档`);
  updateUserConfig((u) => {
    if (provider === 'codex') {
      u[use] = { ...(u[use] && typeof u[use] === 'object' ? u[use] : {}), model: m.id, effort: e };
      return;
    }
    u.ai = u.ai && typeof u.ai === 'object' ? u.ai : {};
    u.ai.models = u.ai.models && typeof u.ai.models === 'object' ? u.ai.models : {};
    u.ai.models[provider] = { ...(u.ai.models[provider] || {}), [use]: { model: m.id, effort: e } };
  });
  return modelSettings();
}
