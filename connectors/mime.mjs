// 把一封原始邮件（RFC 5322 / MIME）拆成归档要的几样：信头、正文（只要文字）、附件的名字和大小。
// 编码过的信头（=?UTF-8?B?…?=）、quoted-printable、base64、各种字符集（utf-8、gbk、gb18030、big5、iso-8859-1…）都认；
// 正文先要纯文本，没有再把 HTML 去掉标签变成文字。附件只记名字和大小，内容不留。
// 不依赖第三方库，IMAP 归档（mail-archive.mjs）用它。

const MARK = ''; // HTML 里引用原信开始的位置，转成文字后再找出来
export const BODY_MAX = 60_000;

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•', laquo: '«', raquo: '»', euro: '€' };

/** 字符集名字 → TextDecoder 认的名字；认不出来返回 null */
function decoderFor(charset) {
  let cs = String(charset || '').trim().toLowerCase().replace(/^["']|["']$/g, '').replace(/\*.*$/, '');
  if (!cs || cs === 'us-ascii' || cs === 'ascii' || cs === 'ansi_x3.4-1968') cs = 'utf-8';
  if (cs === 'utf8') cs = 'utf-8';
  if (cs === 'gb2312' || cs === 'x-gbk' || cs === 'cp936' || cs === 'euc-cn') cs = 'gbk';
  if (cs === 'ks_c_5601-1987' || cs === 'cp949') cs = 'euc-kr';
  if (cs === 'cp1252' || cs === 'latin1') cs = 'windows-1252';
  try {
    return new TextDecoder(cs);
  } catch {
    return null;
  }
}

/** 字节 → 文字：按给的字符集；不认识的字符集先试 utf-8，不是 utf-8 就按 latin1 */
export function decodeBytes(buf, charset) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || '');
  const d = decoderFor(charset);
  if (d && d.encoding !== 'utf-8') {
    try {
      return d.decode(b);
    } catch {}
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return d ? d.decode(b) : b.toString('latin1');
  }
}

/** quoted-printable → 字节 */
export function qpDecode(s) {
  const str = String(s).replace(/=\r?\n/g, '');
  const out = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (str[i] === '=' && /^[0-9a-f]{2}$/i.test(str.slice(i + 1, i + 3))) {
      out.push(parseInt(str.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(c & 0xff);
  }
  return Buffer.from(out);
}

/** 信头里编码过的字：=?UTF-8?B?…?= / =?GBK?Q?…?=，挨着的两段中间的空白不要 */
export function decodeWords(s) {
  return String(s ?? '')
    .replace(/(=\?[^?\s]+\?[bq]\?[^?\s]*\?=)\s+(?==\?[^?\s]+\?[bq]\?)/gi, '$1')
    .replace(/=\?([^?\s]+)\?([bq])\?([^?\s]*)\?=/gi, (m, cs, enc, txt) => {
      try {
        const bytes = enc.toLowerCase() === 'b'
          ? Buffer.from(txt, 'base64')
          : qpDecode(txt.replace(/_/g, ' '));
        return decodeBytes(bytes, cs);
      } catch {
        return m;
      }
    });
}

/** 信头那一段（字节）→ [[小写名, 原值]]，续行接起来 */
function headerLines(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n(?![ \t])/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    out.push([line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).replace(/\r?\n([ \t])/g, '$1').trim()]);
  }
  return out;
}

/** 把一段（字节）拆成信头和正文：第一个空行之前是信头 */
function splitHead(buf) {
  const s = buf.toString('latin1');
  const m = /\r?\n\r?\n/.exec(s);
  if (!m) {
    // 只有信头（信被截断了，或者是空信）
    return /^[!-9;-~]+:/.test(s) ? { head: buf, body: Buffer.alloc(0) } : { head: Buffer.alloc(0), body: buf };
  }
  return { head: buf.subarray(0, m.index), body: buf.subarray(m.index + m[0].length) };
}

/** 信头的原始字节按 utf-8 读（RFC 6532），不是 utf-8 再按给的字符集，最后按 latin1 */
function headText(buf, fallback) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return decodeBytes(buf, fallback || 'latin1');
  }
}

/** Content-Type 这样的值：text/plain; charset="gbk"; name*=utf-8''%E4%B8%AD → { value, params } */
export function parseParams(v) {
  const parts = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < String(v).length; i++) {
    const ch = v[i];
    if (ch === '"' && v[i - 1] !== '\\') q = !q;
    if (ch === ';' && !q) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  const value = parts.shift().trim().toLowerCase();
  const raw = {};
  for (const p of parts) {
    const i = p.indexOf('=');
    if (i <= 0) continue;
    const k = p.slice(0, i).trim().toLowerCase();
    let val = p.slice(i + 1).trim();
    if (val.startsWith('"')) val = val.slice(1, val.endsWith('"') ? -1 : undefined).replace(/\\(.)/g, '$1');
    raw[k] = val;
  }
  // RFC 2231：name*0*=、name*1*=… 接起来，带 * 的是 charset'lang'%XX
  const params = {};
  const multi = {};
  for (const [k, val] of Object.entries(raw)) {
    const m = k.match(/^([^*]+)\*(\d+)?(\*)?$/);
    if (!m) {
      params[k] = decodeWords(val);
      continue;
    }
    (multi[m[1]] ||= []).push({ n: Number(m[2] || 0), enc: Boolean(m[3]) || (!m[2] && k.endsWith('*')), val });
  }
  for (const [k, list] of Object.entries(multi)) {
    list.sort((a, b) => a.n - b.n);
    let charset = 'utf-8';
    const bytes = [];
    list.forEach((p, i) => {
      let val = p.val;
      if (p.enc) {
        const lead = i === 0 && /^([^']*)'[^']*'([\s\S]*)$/.exec(val);
        if (lead) {
          charset = lead[1] || charset;
          val = lead[2];
        }
        bytes.push(Buffer.from(val.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1'));
      } else bytes.push(Buffer.from(val, 'latin1'));
    });
    params[k] = decodeBytes(Buffer.concat(bytes), charset);
  }
  return { value, params };
}

const ADDR = /^[^\s@<>()",;:\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** "名字" <a@b.c>, c@d.e → [{ addr, name }]（地址都小写；认不出来的跳过） */
export function addrList(s) {
  const parts = [];
  let cur = '';
  let quoted = false;
  let angle = 0;
  let paren = 0;
  for (const ch of String(s ?? '')) {
    if (ch === '"' && !paren) quoted = !quoted;
    else if (!quoted && ch === '(') paren++;
    else if (!quoted && ch === ')') paren = Math.max(0, paren - 1);
    else if (!quoted && !paren && ch === '<') angle++;
    else if (!quoted && !paren && ch === '>') angle = Math.max(0, angle - 1);
    if ((ch === ',' || ch === ';') && !quoted && !angle && !paren) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  const out = [];
  for (const p of parts) {
    // 组地址 "group: a@b.c, d@e.f;" 的组名去掉
    const t = p.replace(/^[^"<@]*:\s*/, (m) => (m.includes('@') ? m : '')).trim();
    if (!t) continue;
    const m = t.match(/^([\s\S]*?)<([^<>]+)>[\s\S]*$/);
    let addr = (m ? m[2] : t.replace(/\([^)]*\)/g, '')).trim().replace(/^mailto:/i, '').toLowerCase();
    if (!ADDR.test(addr)) continue;
    let name = m ? m[1] : (t.match(/\(([^)]*)\)/)?.[1] || '');
    name = decodeWords(name).trim().replace(/^"([\s\S]*)"$/, '$1').replace(/\\(.)/g, '$1').trim();
    if (name.toLowerCase() === addr) name = '';
    out.push({ addr, name: name.slice(0, 200) });
  }
  return out;
}

/** In-Reply-To / References 里的 <id> 都找出来 */
export const msgIds = (s) => [...String(s ?? '').matchAll(/<([^<>\s]+)>/g)].map((m) => `<${m[1]}>`);

function entities(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      if (n === 0xe000) return '';
      try {
        return String.fromCodePoint(n);
      } catch {
        return m;
      }
    }
    return ENT[e.toLowerCase()] ?? m;
  });
}

// 引用的原信从这些标签开始（各家邮箱回信时包引用的写法）
const QUOTE_TAG = [
  /<div\b[^>]*\bid=["']lark-mail-quote-/i,
  /<div\b[^>]*\bclass=["'][^"']*\bgmail_quote\b/i,
  /<blockquote\b/i,
  /<div\b[^>]*\bid=["'](appendonsend|divRplyFwdMsg|original-content|isReplyContent|isForwardContent|ntes-pcmail-quote|mail-editor-reference-message-container|reference-message)["']/i,
  /<hr\b[^>]*\bid=["']stopSpelling["']/i,
  /<div\b[^>]*\bclass=["'][^"']*\b(moz-cite-prefix|yahoo_quoted|protonmail_quote|history-quote-wrapper|zmail_extra|zmail_extra_hr|OutlookMessageHeader|AppleOriginalContents)\b/i,
];

/** HTML → 文字（不留任何标签、脚本、图片），顺便认出引用原信从哪开始 */
export function htmlText(html) {
  let h = String(html).replaceAll(MARK, '');
  let at = -1;
  for (const re of QUOTE_TAG) {
    const m = re.exec(h);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  if (at >= 0) h = `${h.slice(0, at)}${MARK}${h.slice(at)}`;
  const text = entities(h
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|table|section|article)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' ')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ''))
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​﻿]/g, '')
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n[ \t ]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const i = text.indexOf(MARK);
  if (i < 0) return { text, quoteAt: null };
  const main = text.slice(0, i).trimEnd();
  const rest = text.slice(i + 1).replaceAll(MARK, '').trimStart();
  return { text: rest ? `${main}${main ? '\n\n' : ''}${rest}` : main, quoteAt: rest ? (main ? main.length + 2 : 0) : null };
}

/** format=flowed 的软换行接回去 */
function unflow(text, delsp) {
  const lines = text.split('\n');
  const out = [];
  let cur = null;
  for (const line of lines) {
    const soft = line.endsWith(' ') && line.trim() !== '--';
    const piece = soft && delsp ? line.slice(0, -1) : line;
    cur = cur === null ? piece : cur + piece;
    if (!soft) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur !== null) out.push(cur);
  return out.join('\n');
}

function transferDecode(buf, cte) {
  const enc = String(cte || '').trim().toLowerCase();
  if (enc === 'base64') return Buffer.from(buf.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (enc === 'quoted-printable') return qpDecode(buf.toString('latin1'));
  return buf;
}

/** 解码后大概多大（base64 按 3/4 算），只看不真解 */
function decodedSize(buf, cte) {
  const enc = String(cte || '').trim().toLowerCase();
  if (enc === 'base64') return Math.floor(buf.toString('latin1').replace(/[^A-Za-z0-9+/]/g, '').length * 3 / 4);
  return buf.length;
}

/** 按 boundary 切开 multipart 的各段（最后的 --boundary-- 没有也行：信可能被截断了） */
function splitMultipart(body, boundary) {
  const s = body.toString('latin1');
  const parts = [];
  const delim = `--${boundary}`;
  const re = new RegExp(`(^|\\r?\\n)${delim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(--)?[ \\t]*(?=\\r?\\n|$)`, 'g');
  let last = -1;
  let m;
  while ((m = re.exec(s))) {
    if (last >= 0) parts.push(body.subarray(last, m.index));
    if (m[2]) {
      last = -1;
      break;
    }
    last = m.index + m[0].length;
    const nl = /^\r?\n/.exec(s.slice(last, last + 2));
    if (nl) last += nl[0].length;
  }
  if (last >= 0 && last < s.length) parts.push(body.subarray(last));
  return parts;
}

/** 一段 MIME → { type, params, disposition, cte, headers, body(原始字节), parts } */
function parsePart(buf, depth = 0, fallbackCs = '') {
  const { head, body } = splitHead(buf);
  const headers = headerLines(head.toString('latin1'));
  const get = (k) => headers.find(([n]) => n === k)?.[1];
  const ct = parseParams(get('content-type') || 'text/plain');
  const disp = parseParams(get('content-disposition') || '');
  const part = {
    type: ct.value || 'text/plain',
    params: ct.params,
    disposition: disp.value,
    dparams: disp.params,
    cte: get('content-transfer-encoding') || '',
    cid: get('content-id') || '',
    headBytes: head,
    body,
    parts: [],
  };
  if (part.type.startsWith('multipart/') && part.params.boundary && depth < 20) {
    part.parts = splitMultipart(body, part.params.boundary).map((p) => parsePart(p, depth + 1, fallbackCs || ct.params.charset));
  }
  return part;
}

function partName(p) {
  return String(p.dparams.filename || p.params.name || '').trim();
}

function isAttachment(p) {
  if (p.parts.length) return false;
  if (p.disposition === 'attachment') return true;
  if (p.type === 'message/rfc822') return true;
  // 文字段有文件名、又没说 inline 的是附件（比如附上的 .txt）
  if (p.type.startsWith('text/')) return Boolean(partName(p)) && p.disposition !== 'inline';
  return true;
}

function textOf(p) {
  let t = decodeBytes(transferDecode(p.body, p.cte), p.params.charset);
  t = t.replace(/\r\n?/g, '\n');
  if (p.type === 'text/plain' && String(p.params.format || '').toLowerCase() === 'flowed') t = unflow(t, String(p.params.delsp || '').toLowerCase() === 'yes');
  return t;
}

/** 正文和附件：multipart/alternative 里先要纯文本；mixed / related 里文字段接起来 */
function walk(p, acc) {
  if (p.type === 'multipart/alternative') {
    const plain = p.parts.find((x) => x.type === 'text/plain' && !isAttachment(x));
    const html = p.parts.find((x) => x.type === 'text/html' && !isAttachment(x));
    const nested = p.parts.filter((x) => x.parts.length);
    // 纯文本那段是空的、或者只有一句“请用支持 HTML 的邮箱看”，HTML 那段又长得多，就用 HTML
    const pt = plain ? textOf(plain).trim() : '';
    if (plain && (!html || pt.length >= 20 || htmlText(textOf(html)).text.length <= pt.length + 20)) acc.plain.push(textOf(plain));
    else if (html) acc.html.push(textOf(html));
    else for (const n of nested) walk(n, acc);
    for (const x of p.parts) if (isAttachment(x)) acc.att.push(x);
    return;
  }
  if (p.parts.length) {
    for (const x of p.parts) walk(x, acc);
    return;
  }
  if (isAttachment(p)) acc.att.push(p);
  else if (p.type === 'text/plain') acc.plain.push(textOf(p));
  else if (p.type === 'text/html') acc.html.push(textOf(p));
  else if (p.type.startsWith('text/')) acc.plain.push(textOf(p));
}

const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Date 信头 → 毫秒；认不出来返回 null */
export function parseDate(s) {
  const t = Date.parse(String(s || '').replace(/\([^)]*\)\s*$/, '').trim());
  return Number.isFinite(t) ? t : null;
}

/**
 * 一封原始邮件（Buffer）→ 归档要的字段。
 * { subject, from:{addr,name}, to:[], cc:[], replyTo:[], date, messageId, inReplyTo, references:[], text, len, quoteAt, attachments:[{name,size,inline}], headers }
 */
export function parseMessage(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw || ''), 'utf8');
  const top = parsePart(buf);
  const cs = top.params.charset || '';
  const headers = headerLines(headText(top.headBytes, cs));
  const get = (k) => headers.find(([n]) => n === k)?.[1] || '';
  const acc = { plain: [], html: [], att: [] };
  walk(top, acc);
  let text = '';
  let quoteAt = null;
  if (acc.plain.some((t) => t.trim())) {
    text = acc.plain.map((t) => t.trim()).filter(Boolean).join('\n\n');
  } else if (acc.html.length) {
    const r = htmlText(acc.html.join('\n'));
    text = r.text;
    quoteAt = r.quoteAt;
  }
  text = text.replace(/\r\n?/g, '\n').replace(CTRL, '').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
  const attachments = acc.att.slice(0, 50).map((p) => {
    let name = partName(p);
    if (!name && p.type === 'message/rfc822') name = 'message.eml';
    if (!name) name = `${p.type.split('/')[0] || 'file'}.${(p.type.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin'}`;
    return {
      name: name.replace(CTRL, '').slice(0, 200),
      size: decodedSize(p.body, p.cte),
      inline: p.disposition === 'inline' || (!p.disposition && Boolean(p.cid) && p.type.startsWith('image/')),
    };
  });
  const from = addrList(get('from'))[0] || { addr: '', name: '' };
  return {
    subject: decodeWords(get('subject')).replace(CTRL, '').replace(/\s+/g, ' ').trim().slice(0, 500),
    from,
    to: addrList(get('to')),
    cc: addrList(get('cc')),
    replyTo: addrList(get('reply-to')),
    date: parseDate(get('date')),
    messageId: msgIds(get('message-id'))[0] || '',
    inReplyTo: msgIds(get('in-reply-to')).join(' '),
    references: msgIds(get('references')),
    text: text.slice(0, BODY_MAX),
    len: text.length,
    quoteAt: quoteAt != null && quoteAt < Math.min(text.length, BODY_MAX) ? quoteAt : null,
    attachments,
    autoSubmitted: /^auto-/i.test(get('auto-submitted')),
    headers,
  };
}
