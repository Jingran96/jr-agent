// 本机已知的密钥值：从 ~/.config 下的密钥文件、“接数据”页存的密钥（data/connect/）、各仓库的 .env、
// Codex/gh/npm/Vercel/Wrangler 的登录文件、shell 启动文件、MCP 配置、LaunchAgents 里收集，只放在内存里，
// 不写盘、不打日志、不出现在任何输出里。redact() 用它把这些值原样遮掉：
// 靠格式认密钥会漏（数据库密码、自定义 token 长得和普通字符串一样），按值认就不会漏。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AICODING, DATA } from './config.mjs';

const TTL = 10 * 60 * 1000;
const MAX_FILE = 256 * 1024;

// 键名像密钥：值要遮
const SECRET_KEY = /(key|secret|token|passw|pwd|pass$|private|credential|auth|dsn|salt|cookie|session|signature|webhook|database_url|db_url|redis_url|mongo|conn)/i;
// 键名像公开信息：值不遮（除非值本身带账号密码或长得像密钥）
const PUBLIC_KEY = /(^|_)(public|publishable|url|uri|host|port|region|bucket|domain|endpoint|path|dir|name|email|user(name)?|id|mode|env|timezone|tz|locale|lang|version|color|theme|plugins?)$/i;
const PASSWORD_KEY = /(passw|pwd|pass$|passphrase|密码)/i;
const CRED_URL = /^[a-z][a-z0-9+.-]*:\/\/([^\s:@/]+):([^\s@/]+)@([^\s:/?#]*)/i;
// 本机、容器里的开发库（postgres:postgres@localhost 这种），密码是默认值，遮了只会误伤代码和文档
const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal|[a-z][\w-]*)$/i;
// 全是小写字母（可带 _ -）的短值是普通词（postgresql、minioadmin、disabled），不是密钥
const PLAIN_WORD = /^[a-z]+([_-][a-z]+)*$/;
// 开发库常见的默认口令和占位写法：密码键下也不收，收了会把代码里到处出现的 postgres、password 都遮掉
const DEFAULT_PW = /^(postgres(ql)?|password|passwd|admin|root|secret|changeme|example|mysql|redis|mongo|minio(admin)?|test|testing|dev|local|default|guest|user|demo|sample|supabase)$/i;
const PLACEHOLDER = /^(your|my|example|placeholder|changeme|replace|insert|enter|put|xxx|todo|<)/i;
// 纯域名：站点登记、统计配置里的站名
const DOMAIN = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/i; // 结尾是字母的顶级域名；JWT（a.b.c）不算

/** 值本身长得像密钥：够长、不带空格、不是网址或路径、字符混杂 */
export function looksSecret(v) {
  const s = String(v);
  if (s.length < 20 || s.length > 4096 || /\s/.test(s)) return false;
  if (/^(https?:\/\/|\/|~\/|\.\/)/i.test(s) && !CRED_URL.test(s)) return false;
  if (/^[\w.-]+@[\w.-]+$/.test(s)) return false; // 邮箱
  if (/^[0-9a-f]{32,}$/i.test(s)) return true;
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((re) => re.test(s)).length;
  return kinds >= 2 && /[0-9]/.test(s);
}

/** 一对 键=值 要不要收：返回要遮的值（可能多个：整个网址和里面的密码） */
function pick(key, value) {
  const v = String(value ?? '').trim().replace(/,$/, '').trim().replace(/^(['"])(.*)\1$/, '$2');
  if (!v || v.length > 8192) return [];
  const out = [];
  const cred = v.match(CRED_URL);
  if (cred) {
    let pw = cred[2];
    try {
      pw = decodeURIComponent(pw);
    } catch {}
    if (LOCAL_HOST.test(cred[3])) return PLAIN_WORD.test(pw) || DEFAULT_PW.test(pw) || pw.length < 8 ? [] : [cred[2], pw];
    out.push(v);
    if (pw.length >= 4) out.push(cred[2], pw);
    return out;
  }
  if (/^(true|false|null|undefined|yes|no|on|off|production|development|test|preview|local)$/i.test(v) || /^-?[\d.]+$/.test(v)) return [];
  const k = String(key || '');
  if (PLACEHOLDER.test(v)) return [];
  // 密码键下的普通词（sunshinedragon）也是密码，只放过开发库的默认口令
  if (PASSWORD_KEY.test(k) && v.length >= 8 && !DEFAULT_PW.test(v) && !DOMAIN.test(v)) return [v];
  if ((PLAIN_WORD.test(v) && v.length < 16) || DOMAIN.test(v)) return [];
  // 打进前端的变量（NEXT_PUBLIC_ 这类）和公开的编号（价格、商品、统计代码）本来就公开，遮了反而看不懂代码
  if (/^(NEXT_PUBLIC_|VITE_|PUBLIC_|EXPO_PUBLIC_|REACT_APP_|NUXT_PUBLIC_)/i.test(k)) return [];
  if (/^(price_|prod_|plan_|pk_(live|test)_|G-|UA-|GTM-|AW-|ca-pub-|phc_)/.test(v)) return [];
  if (PASSWORD_KEY.test(k) && v.length >= 4) return [v];
  if (SECRET_KEY.test(k) && !PUBLIC_KEY.test(k) && v.length >= 8) return [v];
  if (looksSecret(v)) return [v];
  return out;
}

function walkJson(node, key, out) {
  if (Array.isArray(node)) node.forEach((x) => walkJson(x, key, out));
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) walkJson(v, k, out);
  else if (typeof node === 'string') out.push(...pick(key, node));
}

/** 从一个文件的文字里收值：JSON 按键走；env / toml / yaml / npmrc 按“键 = 值”逐行；整个文件就一行的（api-key）整行收 */
export function valuesFromText(text, file = '') {
  const out = [];
  const t = String(text || '');
  const trimmed = t.trim();
  if (/\.json$/i.test(file) || /^[{[]/.test(trimmed)) {
    try {
      walkJson(JSON.parse(trimmed), '', out);
      return out;
    } catch {}
    try {
      // jsonc：去掉整行注释和结尾多出来的逗号再试一次
      walkJson(JSON.parse(trimmed.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')), '', out);
      return out;
    } catch {}
  }
  if (/\.plist$/i.test(file) || trimmed.startsWith('<?xml')) {
    // LaunchAgents 的 plist：<key>名字</key><string>值</string>
    for (const m of t.matchAll(/<key>([^<]{1,200})<\/key>\s*<string>([^<]{1,8192})<\/string>/g)) out.push(...pick(m[1], m[2].replace(/&amp;/g, '&')));
    return out;
  }
  const lines = t.split(/\r?\n/);
  if (lines.filter((l) => l.trim()).length === 1 && !/[=:]/.test(trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')) && trimmed.length >= 8) {
    out.push(trimmed); // 只有一个值的密钥文件，比如 ~/.config/bing/api-key
    return out;
  }
  for (const line of lines) {
    const l = line.trim();
    if (!l || l.startsWith('#') || l.startsWith(';')) continue;
    // cookie 文件：a=1; b=2 这种一行多对
    if (/cookie/i.test(file) && l.includes(';')) {
      for (const part of l.split(';')) {
        const [k, ...rest] = part.split('=');
        const v = rest.join('=').trim();
        if (v.length >= 12) out.push(v);
        else out.push(...pick(k, v));
      }
      continue;
    }
    const m = l.match(/^(?:export\s+)?["']?([\w.\-/:]+?)["']?\s*(?:=|:(?!\/\/))\s*(.+)$/);
    if (m) out.push(...pick(m[1].split(/[/:]/).pop(), m[2].replace(/\s+#.*$/, '')));
  }
  return out;
}

const read = (f) => {
  try {
    const st = fs.statSync(f);
    if (!st.isFile() || st.size > MAX_FILE) return null;
    return fs.readFileSync(f, 'utf8');
  } catch {
    return null;
  }
};

const ENV_FILE = /^(\.env(\..+)?|.+\.env|env|\.envrc|\.dev\.vars(\..+)?|\.secrets?|secrets?\.(json|ya?ml|toml)|.*service[-_]?account.*\.json|.*credentials?.*\.json|\.npmrc|\.pgpass)$/i;
const CONFIG_FILE = /(\.env$|^env$|\.json$|\.toml$|\.ya?ml$|\.ini$|^api[-_]?key|key|token|secret|cookie|credential|\.npmrc$|\.netrc$)/i;
const SKIP_FILE = /(package(-lock)?\.json|lock|\.mjs$|\.cjs$|\.js$|\.ts$|\.sh$|\.py$|\.sqlite|\.db$|\.log$|stamp|telemetry|installation-id|models_cache|version\.json|insights-)/i;
const SKIP_DIR = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'out', '.turbo', '.vercel', 'archive', 'cache', 'logs', '.venv', 'venv', '__pycache__', 'coverage', '.pnpm-store', '.cache', 'target', 'vendor', 'Pods']);
// ~/.config 里不是密钥的：站点登记（jingran）、gh 的偏好设置（令牌在 hosts.yml）、stripe 插件的校验和
const SKIP_CONFIG = /\/\.config\/(jingran\/|gh\/config\.ya?ml$|stripe\/plugin-metadata\/)/;

function listFiles(dir, depth, test, acc = []) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth > 0 && !SKIP_DIR.has(e.name)) listFiles(p, depth - 1, test, acc);
    } else if (e.isFile() && test(e.name)) acc.push(p);
  }
  return acc;
}

/** 收集本机的密钥值（代码目录默认是设置里的那个）。home、aicoding、data 可以换（测试用） */
export function loadKnownSecrets({ home = os.homedir(), aicoding = AICODING, data = DATA } = {}) {
  const files = [
    // “接数据”页存的：Plausible 的配置（api_key）、Bing 的 API Key、GSC 服务账号（private_key）
    ...listFiles(path.join(data, 'connect'), 0, (n) => !n.endsWith('.tmp')),
    ...listFiles(path.join(home, '.config'), 3, (n) => CONFIG_FILE.test(n) && !SKIP_FILE.test(n)).filter((f) => !SKIP_CONFIG.test(f)),
    ...[
      '.codex/auth.json', '.codex/config.toml', '.claude/.credentials.json', '.claude/settings.json', '.claude/settings.local.json', '.claude.json',
      '.npmrc', '.netrc', '.pgpass', '.aws/credentials', '.docker/config.json', '.git-credentials', '.kube/config', '.supabase/access-token',
      '.zshrc', '.zshenv', '.zprofile', '.bashrc', '.bash_profile', '.profile', '.envrc', '.cursor/mcp.json', '.vercel/auth.json',
      '.wrangler/config/default.toml', 'Library/Preferences/.wrangler/config/default.toml',
      'Library/Application Support/com.vercel.cli/auth.json', 'Library/Application Support/Claude/claude_desktop_config.json',
    ].map((f) => path.join(home, f)),
    ...listFiles(path.join(home, 'Library', 'LaunchAgents'), 0, (n) => n.endsWith('.plist')),
    // 仓库的 .env 有的在子目录、worktree 里（.claude/worktrees/x/.dev.vars），往下多找几层
    ...listFiles(aicoding, 5, (n) => ENV_FILE.test(n)),
  ];
  const set = new Set();
  for (const f of files) {
    const text = read(f);
    if (text === null) continue;
    for (const v of valuesFromText(text, path.basename(f))) {
      if (v.length < 4) continue;
      set.add(v);
      // PEM 私钥在 JSON 里是 \n 转义的，换行后的样子也收
      if (v.includes('\n')) set.add(v.replace(/\n/g, '\\n'));
      const enc = encodeURIComponent(v);
      if (enc !== v) set.add(enc);
      if (v.length >= 12) {
        const b = Buffer.from(v);
        set.add(b.toString('base64').replace(/=+$/, ''));
        set.add(b.toString('base64url'));
        set.add(b.toString('hex'));
      }
    }
  }
  return set;
}

let cache = null; // { at, values, re }

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 已知密钥值的匹配正则（长的在前），没有就返回 null。JOT_KNOWN_SECRETS=off 关掉（测试用） */
export function knownSecretsRe() {
  if (cache && (cache.at === Infinity || Date.now() - cache.at < TTL)) return cache.re;
  if (process.env.JOT_KNOWN_SECRETS === 'off') return null;
  let values = [];
  try {
    values = [...loadKnownSecrets()];
  } catch {}
  // 太短的值容易误伤正常文字：口令类至少 6 位，其余至少 8 位
  values = values.filter((v) => v.length >= 6).sort((a, b) => b.length - a.length);
  const re = values.length ? new RegExp(values.map(escapeRe).join('|'), 'g') : null;
  cache = { at: Date.now(), re, count: values.length };
  return re;
}

/** 收到了几个值（只给自检看数量，不给值） */
export function knownSecretsCount() {
  knownSecretsRe();
  return cache?.count || 0;
}

/** 测试用：清缓存 */
export function resetKnownSecrets() {
  cache = null;
}

/** 测试用：换成给定的一组值（不读本机文件），传 null 恢复 */
export function useKnownSecrets(values) {
  if (!values) return resetKnownSecrets();
  const list = [...values].filter((v) => v.length >= 6).sort((a, b) => b.length - a.length);
  cache = { at: Infinity, re: list.length ? new RegExp(list.map(escapeRe).join("|"), "g") : null, count: list.length };
}
