// 送模型、给云端助手、显示敏感记录之前的脱敏。宁可多遮一点：原文仍完整保存在本地。
// 四层：① 本机已知的密钥值原样遮（secrets.mjs，格式再普通也认得出，连 base64、hex 编过的也认）；② 常见服务的密钥格式；
// ③ 带标签的值（密码：xxx、密码是 xxx、API_KEY=xxx、"client_secret": "xxx"、网址里的账号密码和 token 参数、Cookie 头）；
// ④ 没标签也不认识格式的长随机串（Cloudflare、Plausible、R2 这类自定义密钥，私钥正文）。
import { knownSecretsRe } from './secrets.mjs';

export const MASK = '[已脱敏]';

const TOKEN_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g, // 含 PGP
  /(?:^[ \t]*[A-Za-z0-9+/]{60,76}[ \t]*\r?\n){2,}(?:[ \t]*[A-Za-z0-9+/]*={0,2}(?=\r?\n|$))?/gm, // 私钥正文（开头那行被截掉了也认）
  /\bsk-[A-Za-z0-9_-]{16,}/g, // OpenAI、Anthropic（sk-ant-）、DeepSeek 等
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g, // Stripe 私钥
  /\bsk_(?!live_|test_)[A-Za-z0-9]{32,}/g, // ElevenLabs 等
  /\bphx_[A-Za-z0-9]{30,}/g, // PostHog 个人密钥（phc_ 是公开的项目编号，不遮）
  /\bwhsec_[A-Za-z0-9+/=]{16,}/g, // Stripe / Svix webhook 签名密钥
  /\bcreem_(?:test_|live_)?[A-Za-z0-9]{16,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bGOCSPX-[A-Za-z0-9_-]{20,}/g, // Google OAuth client secret
  /\bya29\.[A-Za-z0-9_-]{20,}/g, // Google access token
  /(?<![\w/])1\/\/0[A-Za-z0-9_-]{30,}/g, // Google refresh token
  /\bxox[abprse]-[A-Za-z0-9-]{10,}/g,
  /\bxapp-\d-[A-Za-z0-9-]{20,}/g,
  /\bhf_[A-Za-z0-9]{30,}/g,
  /\bgsk_[A-Za-z0-9]{30,}/g,
  /\bxai-[A-Za-z0-9]{30,}/g,
  /\br8_[A-Za-z0-9]{30,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bre_(?=[A-Za-z0-9_]*\d)[A-Za-z0-9]{6,}_[A-Za-z0-9]{16,}/g, // Resend
  /\bsbp_[a-f0-9]{30,}/g, // Supabase 个人令牌
  /\bsb_secret_[A-Za-z0-9_-]{20,}/g,
  /\bnpg_[A-Za-z0-9]{12,}/g, // Neon 数据库密码
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, // SendGrid
  /\bSK[0-9a-f]{32}\b/g, // Twilio
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{32}\b/g, // fal.ai
  /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/g, // Telegram 机器人
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g,
  /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+/g,
  /https:\/\/open\.(?:feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9-]+/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /\bBasic\s+[A-Za-z0-9+/]{16,}={0,2}/g,
  /(?<=\bhttps?:\/\/)[A-Za-z0-9]{24,}(?=@)/g, // 网址里只有用户名的密钥（Sentry DSN 这类）
];

// 请求头里的密钥：Authorization: Token xxx、X-API-Key: xxx（Bearer、Basic 上面已经遮了）
const AUTH_HEADER =
  /(\b(?:authorization|proxy-authorization|x-api-key|api-key|x-auth-token|x-access-token|x-goog-api-key|xi-api-key)["']?[ \t]*[:=][ \t]*["']?(?:(?:token|bot|apikey|api-key|key|sso-key|digest)[ \t]+)?)([A-Za-z0-9._~+/=:-]{12,})/gi;
// 网址里的账号密码：只遮密码，留下协议、用户名和主机，看得出连的是哪
const URL_CRED = /\b([a-z][a-z0-9+.-]{0,30}:\/\/[^\s:@/'"`<>]{1,256}:)([^\s@/'"`<>]{3,512})(@)/gi;
// 网址参数里的 token、key、签名
const URL_PARAM = /([?&](?:access_token|refresh_token|id_token|token|api[_-]?key|apikey|key|secret|client_secret|sig|signature|password|pwd|auth|x-amz-signature|x-amz-credential|x-goog-signature)=)([^&\s#"'`<>]{8,})/gi;
// Cookie 头：整行值都遮
const COOKIE_LINE = /^([ \t]*(?:[>*-][ \t]*)?["']?(?:set-)?cookie["']?[ \t]*[:=][ \t]*)(\S.*)$/gim;
// .env / yaml 里的一行：键名像密钥、在行首、大写（代码里 const API_KEY = process.env.X 不在行首大写，不会误伤）
const ENV_LINE =
  /^([ \t]*(?:export[ \t]+)?["']?(?=[A-Z])[A-Z0-9_]*?(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD|PASS|CREDENTIALS?|DSN|SALT|COOKIE|WEBHOOK(?:_URL)?|PRIVATE[A-Z0-9_]*|DATABASE_URL|DB_URL|REDIS_URL|MONGO(?:DB)?_URI|CONNECTION_STRING)(?:_[A-Z0-9]+)*["']?[ \t]*[=:][ \t]*)(["']?)([^\s"'#]{4,})\2/gm;
// JSON 里的 "client_secret": "xxx"：口令类 4 位起，其余 12 位起，都不带空格
const JSON_LABEL =
  /("((?:[\w-]*?)(?:api[_-]?key|secret|token|password|passwd|pwd|credential|cookie|dsn|salt|webhook|private[_-]?key|auth))"\s*:\s*")([^"\\]*(?:\\.[^"\\]*)*)(")/gi;
// 「密码：xxx」「api_key=xxx」这类：留下标签，遮住值
const LABELLED =
  /((?:api[_ -]?key|client[_ -]?secret|secret[_ -]?key|secret|access[_ -]?key|private[_ -]?key|refresh[_ -]?token|access[_ -]?token|auth[_ -]?token|token|password|passwd|pwd|passphrase|密码|密钥|口令|令牌|秘钥|私钥)\s*[:：=]\s*)(["'`]?)([^\s"'`，,；;]{4,})\2/gi;
// 「密码是 xxx」「key 为 xxx」：中文随手记的说法，没有冒号
const LABELLED_ZH =
  /((?:api[_ -]?key|secret|token|password|passwd|pwd|key|密码|密钥|口令|令牌|秘钥|私钥|验证码)\s*(?:是|为|為|改成|改为|换成)\s*[:：]?\s*)(["'`“]?)([^\s"'`“”，,；;。、）)]{4,})/gi;

const PUBLIC_LABEL = /(^|[_-])(public|publishable|id|type|name|url|count|limit|max|min|model|file|path|label|title|desc|endpoint|usage|expires?|scope)([_-]|$)/i;
// 标签后面跟的不是值而是代码（token: string、apiKey: process.env.X、token = getToken()）或统计数（token：4.5万）
const NOT_VALUE = [
  /^(string|number|boolean|any|unknown|null|undefined|true|false|none|required|optional|object|void|str|int|bool|text|varchar)\b/i,
  /^(process\.|env\.|import\.meta|await\b|new\b|this\.|self\.|os\.environ|getenv|z\.|Deno\.|Bun\.|config\.|ctx\.|req\.|options?\.|opts\.|args?\.|input\.|data\.|body\.|params\.)/,
  /^[$<{[(]/,
  /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*\(/, // 函数调用
  /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)+$/, // a.b.c 这种取值
  /^[-+]?[\d.,]+\s*(万|千|亿|k|m|b|%|个|条|次|元)?$/i, // 数量
  /^\[已脱敏/,
  /^[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/, // 冒号后面接着说话（“也不存任何密钥：连接串放在……”）
  /\$\{/, // 模板字符串

  /^(\*+|x{3,}|\.{3,}|…+|your[_-]|<|\?|todo|changeme|example|placeholder|xxx)/i,
];
const notValue = (v) => NOT_VALUE.some((re) => re.test(v));
// 英文标签多在代码里，token: token、secret: SECRET 这种是变量名；中文标签（密码：xxx）多是随手记的，照遮
const identLike = (v) => /^[A-Za-z_]+$/.test(v) && v.length <= 24;

// 银行卡号：连写的 13–19 位，或 4-4-4-x、4-6-5 分组；开头得是卡组织号段，再过 Luhn 校验。
// 记录编号（20261125-104512-3b7e）、毫秒时间戳、订单号都不是这个样子
const CARD = /(?<![\w-])(?:\d{13,19}|\d{4}([ -])\d{4}\1\d{4}\1\d{1,7}|\d{4}([ -])\d{6}\2\d{5})(?![\w-])/g;
const IIN = /^(?:4|5[1-5]|2(?:2[2-9]|[3-6]\d|7[01]|720)|3[47]|3(?:0[0-5]|[68])|6(?:011|5|4[4-9]|2))/;

// 长随机串：32 位起，大小写字母和数字都有、字符类型换得勤（随机串约 60%，驼峰变量名约 35%）、熵够高；
// 或者 32 位起的十六进制（R2、Bing 的密钥）。git 提交号（40 位十六进制）、UUID、纯数字不算
const RANDOM_CAND = /(?<![A-Za-z0-9_+/=-])[A-Za-z0-9_+/=-]{32,}(?![A-Za-z0-9_+/=-])/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const charClass = (c) => (c >= 'a' && c <= 'z' ? 0 : c >= 'A' && c <= 'Z' ? 1 : c >= '0' && c <= '9' ? 2 : 3);
function entropy(s) {
  const m = new Map();
  for (const c of s) m.set(c, (m.get(c) || 0) + 1);
  let e = 0;
  for (const n of m.values()) e -= (n / s.length) * Math.log2(n / s.length);
  return e;
}
function mixedRandom(s) {
  if (s.length < 32 || !/[a-z]/.test(s) || !/[A-Z]/.test(s) || (s.match(/\d/g) || []).length < 2) return false;
  let changes = 0;
  for (let i = 1; i < s.length; i++) if (charClass(s[i]) !== charClass(s[i - 1])) changes++;
  return changes / (s.length - 1) >= 0.45 && entropy(s) >= 4;
}
/** 一段不带空格的串像不像随机生成的密钥（不认格式、没有标签时用） */
export function randomToken(s) {
  if (UUID.test(s)) return false;
  const body = s.replace(/^[A-Za-z]{1,12}[_-](?:(?:live|test|prod)[_-])?/, ''); // key-、sk_、xxx_live_ 这种前缀
  if (/^[0-9a-f-]+$/i.test(body)) {
    const hex = body.replace(/-/g, '');
    return hex.length >= 32 && !(hex.length === 40 && body === hex) && !/^\d+$/.test(hex);
  }
  if (s.includes('/')) {
    if (s.length >= 40 && /[+=]/.test(s) && mixedRandom(s.replace(/[/+=]/g, 'A'))) return true; // base64
    return s.split('/').some(mixedRandom); // 路径里的一段
  }
  return mixedRandom(body) || mixedRandom(s);
}

function luhnValid(digits) {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** 返回 { text, hits }，hits 是命中的敏感片段条数。random=false 不按“长随机串”遮（网址路径里的文档编号用） */
export function redact(input, { random = true } = {}) {
  let text = String(input ?? '');
  let hits = 0;
  const hit = () => {
    hits++;
    return MASK;
  };
  const known = knownSecretsRe();
  if (known) text = text.replace(known, hit);
  for (const re of TOKEN_PATTERNS) text = text.replace(re, hit);
  text = text.replace(AUTH_HEADER, (m, head, v) => (notValue(v) ? m : (hits++, `${head}${MASK}`)));
  text = text.replace(URL_CRED, (m, head, pw, at) => (pw.startsWith('[已脱敏') || /^\$\{?\w+\}?$|^\*+$/.test(pw) ? m : (hits++, `${head}${MASK}${at}`)));
  text = text.replace(URL_PARAM, (m, head, v) => (notValue(v) ? m : (hits++, `${head}${MASK}`)));
  text = text.replace(COOKIE_LINE, (m, head, v) => (notValue(v) ? m : (hits++, `${head}${MASK}`)));
  text = text.replace(ENV_LINE, (m, head, q, v) => (notValue(v) || /PUBLIC|PUBLISHABLE/.test(head) ? m : (hits++, `${head}${q}${MASK}${q}`)));
  text = text.replace(JSON_LABEL, (m, head, key, v, tail) => {
    if (PUBLIC_LABEL.test(key) || notValue(v)) return m;
    // 带空格的、纯字母的、带中日韩文字的是界面文案（"forgot_password": "Forgot password?"），不是值
    const strong = /(passw|pwd|secret|private)/i.test(key);
    if (v.length < (strong ? 4 : 12) || /[\s\u0080-\uffff]/.test(v) || identLike(v)) return m;
    hits++;
    return `${head}${MASK}${tail}`;
  });
  text = text.replace(LABELLED, (m, label, q, v) => (notValue(v) || (/^[\x00-\x7f]+$/.test(label) && identLike(v)) ? m : (hits++, `${label}${MASK}`)));
  text = text.replace(LABELLED_ZH, (m, label, q, v) => (notValue(v) || (/^[\x00-\x7f]+$/.test(label.replace(/\s*(是|为|為|改成|改为|换成)[\s\S]*$/, '')) && identLike(v)) ? m : (hits++, `${label}${MASK}`)));
  if (random) text = text.replace(RANDOM_CAND, (m) => (randomToken(m) ? (hits++, MASK) : m));
  text = text.replace(CARD, (m) => {
    const digits = m.replace(/[ -]/g, '');
    if (digits.length >= 13 && digits.length <= 19 && IIN.test(digits) && luhnValid(digits)) {
      hits++;
      return MASK;
    }
    return m;
  });
  return { text, hits };
}

/** 只遮本机已知的密钥值：Agent 的回复用它，不按格式改动回复里的示例代码 */
export function redactKnown(input) {
  const re = knownSecretsRe();
  let hits = 0;
  const text = re ? String(input ?? '').replace(re, () => (hits++, MASK)) : String(input ?? '');
  return { text, hits };
}

/** 文字里有没有密钥（不改文字）：联网搜索的词、打开的网址用它把关 */
export function hasSecret(input, opts) {
  return redact(input, opts).hits > 0;
}

/** 对象里每段文字都遮（命令行 --json 输出用）：在解开转义的原文上遮，比遮整段 JSON 文本准 */
export function redactDeep(node) {
  if (typeof node === 'string') return redact(node).text;
  if (Array.isArray(node)) return node.map(redactDeep);
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, redactDeep(v)]));
  return node;
}
