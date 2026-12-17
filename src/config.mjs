import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = process.env.JOT_DATA || path.join(ROOT, 'data');
export const PORT = Number(process.env.JOT_PORT || 8766);
// 给 agent 看的命令写法（执行说明、帮助里用）：jr-agent 装在哪就写哪，家目录写成 ~
export const JOT_CMD = `node ${path.join(ROOT, 'bin', 'jot.mjs').replace(os.homedir(), '~')}`;

const readUser = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, 'config.json'), 'utf8')) || {};
  } catch {
    return {};
  }
};
const expandHome = (p) => String(p).replace(/^~(?=$|[/\\])/, os.homedir());

// 放代码的文件夹（每个项目一个子文件夹）：项目页、日历、对话查代码都从这里找 git 仓库。
// 没设时按常见的名字猜一个存在的；都没有就用 ~/code（不存在也没关系，项目页会提示去设置里填）
const CODE_GUESSES = ['aicoding', 'code', 'Code', 'projects', 'Projects', 'Developer', 'dev', 'src', 'workspace', 'repos', 'github'];
export function guessCodeRoot() {
  for (const n of CODE_GUESSES) {
    const p = path.join(os.homedir(), n);
    try {
      if (fs.statSync(p).isDirectory()) return p;
    } catch {}
  }
  return path.join(os.homedir(), 'code');
}
const codeRootOf = (user) => process.env.JOT_AICODING || (user.codeRoot ? path.resolve(expandHome(user.codeRoot)) : guessCodeRoot());
const butlerOf = (root, user) => process.env.JOT_BUTLER || (user.butlerDir ? path.resolve(expandHome(user.butlerDir)) : path.join(root, 'jingran-butler'));

// 改了设置会跟着变（let + ESM 的活绑定，别的模块 import 进去的也是新值）
export let AICODING = codeRootOf(readUser());
// 井然管家（可选）：有这个文件夹才会读它的待拍板和 SOP，没有就当没装
export let BUTLER = butlerOf(AICODING, readUser());

export const dirs = {
  entries: path.join(DATA, 'entries'),
  tasks: path.join(DATA, 'tasks'),
  lessons: path.join(DATA, 'lessons'),
  assets: path.join(DATA, 'assets'),
  trash: path.join(DATA, 'trash'),
  state: path.join(DATA, 'state'),
  dedupe: path.join(DATA, 'state', 'dedupe'),
  reviews: path.join(DATA, 'reviews'),
  chats: path.join(DATA, 'chats'),
};

// 下面 organize / chat / review / mail 里的 model、effort 是给 Codex 的；换成 Claude Code、Gemini CLI 或 API key 时，
// 各用途的模型存在 ai.models.<哪家> 里，默认值见 PROVIDER_MODELS，由 config() 按现在用的那家换上去
const DEFAULTS = {
  name: '', // 首页问候和侧栏用，第一次打开时在设置里填
  organize: {
    enabled: true,
    // 用量敏感：日常整理用最便宜的模型 + low，攒批发送
    model: 'gpt-6-luna',
    effort: 'low',
    batchDelayMs: 30_000,
    maxBatch: 10,
    maxBatchChars: 12_000,
    maxItemChars: 3_000,
    maxImagesPerBatch: 3,
    dailyCallCap: 40,
    maxAttempts: 2,
  },
  review: { model: 'gpt-6.1-sol', effort: 'medium' },
  // Agent 对话：只有你按发送才调用。默认什么都放开：每问都带全套记录资料、接上所有查询工具、能联网搜索和打开网页。
  // 想省 token 就在 data/config.json 的 chat 里改：context: 'auto'（按问题判断带不带记录资料）、tools: 'auto'（按问题判断接不接工具）、
  // web: 'cached'（只搜缓存）或 'disabled'（不联网）
  chat: { model: 'gpt-6.1-terra', effort: 'high', historyChars: 40_000, timeoutMs: 600_000, context: 'full', tools: 'always', web: 'live' },
  // 客服邮件页“让 Agent 起草”和“翻译”来信：只在你点按钮时调用，不联网、不接查询工具，起草一封十几秒；翻译用 translateEffort
  mail: { model: 'gpt-6.1-terra', effort: 'medium', translateEffort: 'low', timeoutMs: 180_000 },
  // 作品页：off 里的站先不接作品，不去查库里的作品函数，也不提示去装（数量照样从业务数据来）
  works: { off: [] },
  // 项目名单（项目页、整理时归项目用）。第一次打开时在设置里填，也可以在项目页加
  projects: [],
};

// 用哪家 AI：auto 是按本机装了什么挑（先 Codex，再 Claude Code，再 Gemini CLI），都没装就是 none（只记不整理）
export const PROVIDERS = ['codex', 'claude', 'gemini', 'openai', 'none'];
// Claude Code、Gemini CLI 用别名，跟着它们自己升级到最新的那一版；兼容 OpenAI 的接口用设置里填的模型
export const PROVIDER_MODELS = {
  claude: {
    organize: { model: 'haiku', effort: 'low' },
    chat: { model: 'sonnet', effort: 'high' },
    review: { model: 'sonnet', effort: 'medium' },
    mail: { model: 'sonnet', effort: 'medium' },
  },
  // Gemini 命令行没有思考力度的开关，都是 default
  gemini: {
    organize: { model: 'flash-lite', effort: 'default' },
    chat: { model: 'flash', effort: 'default' },
    review: { model: 'flash', effort: 'default' },
    mail: { model: 'flash', effort: 'default' },
  },
};

// 在 PATH 和常见安装位置里找命令（Finder、开机自启时没有 shell 的 PATH）
export function findBin(name) {
  const home = os.homedir();
  const extra = ['/usr/local/bin', '/opt/homebrew/bin', `${home}/.npm-global/bin`, `${home}/.local/bin`, `${home}/.claude/local`, `${home}/.bun/bin`, `${home}/.volta/bin`];
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
  for (const dir of [...String(process.env.PATH || '').split(path.delimiter), ...extra]) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      try {
        fs.accessSync(p, fs.constants.X_OK);
        if (fs.statSync(p).isFile()) return p;
      } catch {}
    }
  }
  return null;
}

const openaiKey = (user) => user.ai?.openai?.apiKey || process.env.JOT_OPENAI_API_KEY || '';

function resolveProvider(user) {
  const want = process.env.JOT_AI || user.ai?.provider || 'auto';
  if (PROVIDERS.includes(want)) return want;
  if (findBin('codex')) return 'codex';
  if (findBin('claude')) return 'claude';
  if (findBin('gemini')) return 'gemini';
  if (openaiKey(user) && user.ai?.openai?.model) return 'openai';
  return 'none';
}

/** 各用途的模型：Codex 用老位置（organize.model…），别的家用 ai.models.<家>.<用途>，没设就用默认 */
function modelFor(provider, use, user, base) {
  if (provider === 'codex') return {};
  const saved = user.ai?.models?.[provider]?.[use];
  if (provider === 'openai') {
    const model = saved?.model || user.ai?.openai?.model || '';
    return { model, effort: saved?.effort || 'default' };
  }
  const def = PROVIDER_MODELS[provider]?.[use] || PROVIDER_MODELS[provider]?.chat || { model: base.model, effort: base.effort };
  return { model: saved?.model || def.model, effort: saved?.effort || def.effort };
}

let cached;
export function config() {
  if (cached) return cached;
  const user = readUser();
  const provider = resolveProvider(user);
  const sec = (k) => ({ ...DEFAULTS[k], ...(user[k] || {}) });
  const withModel = (k, use = k) => ({ ...sec(k), ...modelFor(provider, use, user, sec(k)) });
  const mail = withModel('mail');
  cached = {
    name: user.name || DEFAULTS.name,
    organize: withModel('organize'),
    review: withModel('review'),
    chat: withModel('chat'),
    mail,
    works: sec('works'),
    projects: Array.isArray(user.projects) ? user.projects : DEFAULTS.projects,
    codeRoot: AICODING,
    setupDone: Boolean(user.setupDone),
    showAll: Boolean(user.showAll),
    hiddenTabs: Array.isArray(user.hiddenTabs) ? user.hiddenTabs : [],
    gitAuthors: Array.isArray(user.gitAuthors) ? user.gitAuthors.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [],
    ai: {
      provider,
      chosen: user.ai?.provider || 'auto',
      openai: {
        baseUrl: String(user.ai?.openai?.baseUrl || process.env.JOT_OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
        apiKey: openaiKey(user),
        model: user.ai?.openai?.model || '',
        vision: user.ai?.openai?.vision !== false,
      },
    },
  };
  return cached;
}

/** 给页面看的设置：不带密钥，只说有没有、最后 4 位 */
export function publicConfig() {
  const c = config();
  const key = c.ai.openai.apiKey;
  return {
    name: c.name,
    projects: c.projects,
    codeRoot: c.codeRoot,
    codeRootExists: fs.existsSync(c.codeRoot),
    setupDone: c.setupDone,
    showAll: c.showAll,
    hiddenTabs: c.hiddenTabs,
    ai: {
      provider: c.ai.provider,
      chosen: c.ai.chosen,
      openai: { baseUrl: c.ai.openai.baseUrl, model: c.ai.openai.model, vision: c.ai.openai.vision, hasKey: Boolean(key), keyTail: key ? key.slice(-4) : '' },
      bins: { codex: findBin('codex'), claude: findBin('claude'), gemini: findBin('gemini') },
    },
  };
}

/**
 * 改 data/config.json 里的设置（页面上换模型用）。只改传进来的那几项，别的原样留着；
 * 文件写坏了不覆盖，免得把手改的设置冲掉。写完清掉缓存，下一次 config() 就读到新的
 */
export function updateUserConfig(fn) {
  const file = path.join(DATA, 'config.json');
  let user = {};
  let mode = 0o644;
  if (fs.existsSync(file)) {
    mode = fs.statSync(file).mode & 0o777;
    try {
      user = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw Object.assign(new Error('data/config.json 不是合法的 JSON，先手动修好再改'), { status: 409 });
    }
  }
  fn(user);
  fs.mkdirSync(DATA, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(user, null, 2)}\n`, { mode });
  fs.renameSync(tmp, file);
  cached = undefined;
  AICODING = codeRootOf(user);
  BUTLER = butlerOf(AICODING, user);
  return config();
}

export function ensureDirs() {
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
}

const pad = (n) => String(n).padStart(2, '0');

/** 本地日期 YYYY-MM-DD */
export function localDate(d = new Date()) {
  const t = d instanceof Date ? d : new Date(d);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

/** 带时区偏移的本地 ISO 时间 */
export function localIso(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return (
    `${localDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

export function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = new Date(`${s}T00:00:00`);
  return !Number.isNaN(t.getTime()) && localDate(t) === s;
}

export function addDays(date, n) {
  const t = new Date(`${date}T00:00:00`);
  t.setDate(t.getDate() + n);
  return localDate(t);
}

export function weekdayCn(date) {
  return '日一二三四五六'[new Date(`${date}T00:00:00`).getDay()];
}
