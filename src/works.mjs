// 作品页：各站用户最近成功生成的图片、视频、音频、3D 模型。
// 原始行来自 sites.mjs 的 siteWorks（本机只读脚本调库里的 recent_works，见 docs/supabase-works*.sql），这里做三件事：
// 1. 整理成作品：mksaas 模板一行一张图，按任务并起来；shipany 模板一行一个任务，从 task_info / task_result 里挑出结果地址
// 2. 结果地址不直接交给页面（页面只许加载本机的图，免得对话里的外链图片把数据带出去），换成签过名的本机地址
//    /api/works/media?t=…，签名的钥匙在 data/state/works-media.key，所以这个接口只转发 jr-agent 自己发出去的地址
// 3. 转发：只走 https、不进内网、跳转最多 3 次；小图用 sips 缩、视频封面用 ffmpeg 截一帧，
//    存在 data/cache/works，超过 600MB 删最旧的。原图和视频边下边转，不落盘
// 4. 3D 模型的小图：本机画不了，页面画好（public/works3d.js）传到 /api/works/poster，验过是图、缩好存进同一个缓存
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { config, DATA, dirs } from './config.mjs';
import { redact } from './redact.mjs';
import { musicAudioUrl, musicTracks } from './works-music.mjs';
import { failReasons, isSiteName, listSites, PERIODS, siteStats, siteWorkModels, siteWorks, usageFull, WORK_STATUSES, WORKS_MAX_DAYS } from './sites.mjs';

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const UA = 'Mozilla/5.0 (local dashboard media fetch)';

// ---------- 从任务结果里挑出地址 ----------

const EXT = [
  ['image', /\.(png|jpe?g|webp|gif|avif|heic)$/i],
  ['video', /\.(mp4|webm|mov|m4v)$/i],
  ['audio', /\.(mp3|flac|m4a|aac|wav|ogg|oga|opus)$/i],
  ['model', /\.(glb|gltf|fbx|obj|usdz|stl|3mf|ply)$/i],
];
/** 按路径的扩展名猜类型，不看 ? 后面的；猜不出是 null */
export function guessType(url) {
  let p;
  try {
    p = new URL(url).pathname;
  } catch {
    return null;
  }
  return EXT.find(([, re]) => re.test(p))?.[0] || null;
}
const isHttps = (s) => typeof s === 'string' && s.length <= 2048 && /^https:\/\/[^\s"'<>]+$/i.test(s) && URL.canParse(s);
const parse = (s) => {
  if (!s || typeof s !== 'string') return null;
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
};
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const urlOf = (x, keys) => (typeof x === 'string' ? x : obj(x) ? keys.map((k) => x[k]).find((v) => typeof v === 'string') : null);
const list = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

const IMG_KEYS = ['url', 'uri', 'imageUrl', 'image_url', 'src', 'image'];
const VID_KEYS = ['url', 'uri', 'videoUrl', 'video_url', 'video', 'src'];
const POSTER_KEYS = ['thumbnailUrl', 'thumbnail_url', 'thumbnail', 'coverUrl', 'cover_url', 'cover', 'poster', 'posterUrl'];
// 这些键下面是用户传进来的参考图、首尾帧、遮罩，不是生成出来的结果。兜底扫描时整枝跳过
const INPUT_KEY = /input|refer|source|mask|init|upload|frame|start_?image|end_?image|multiview|origin|^ref|^image_?urls$|callback|webhook|avatar/i;
const MAX_MEDIA = 12;
const audioKind = (kind) => kind === 'music' || kind === 'audio';
const defaultType = (kind) => audioKind(kind) ? 'audio' : kind === 'video' ? 'video' : 'image';

// 有的歌曲结果是 [歌词.txt, 参数.txt, 成品.mp3]。只看明确的输出，不扫参考音频、上传文件和流水线输入。
function addAudio(info, result, add) {
  const track = (it, url) => {
    if (!isHttps(url) || (modelFormat(url) && guessType(url) !== 'audio')) return;
    const poster = obj(it) && urlOf(it, ['imageUrl', 'image_url', ...POSTER_KEYS]);
    add('audio', url, isHttps(poster) ? { poster } : {});
  };
  for (const src of [info, result]) {
    for (const it of [...list(src.songs), ...list(src.audios)]) track(it, urlOf(it, ['audioUrl', 'audio_url', 'url', 'src']));
    track(src, src.audioUrl || src.audio_url);
  }
  for (const it of Array.isArray(result) ? result : [...list(result.output), ...list(result.outputs)]) {
    const url = urlOf(it, ['audioUrl', 'audio_url', 'url']);
    const type = guessType(url);
    if (type === 'audio' || type === 'video') add(type, url);
  }
}

/**
 * shipany 模板一个任务的结果：[{ type: image|video|audio|model, url, poster?, role? }]。
 * 先照 shipany 自己的读法（task_info 的 images / videos），再认 3D 的模型文件和渲染图、视频接口常见的 output，
 * 都没有时在 task_info、task_result 里找带扩展名的 https 地址（跳过参考图那些键）。
 * 3D 任务只有输入图时，把输入图当预览，标 role: 'input'。
 */
export function pickMedia(kind, infoText, resultText) {
  const info = parse(infoText) || {};
  const result = parse(resultText) || {};
  const out = [];
  const seen = new Set();
  const add = (type, url, extra = {}) => {
    if (!isHttps(url) || seen.has(url) || out.length >= MAX_MEDIA) return;
    seen.add(url);
    const t = guessType(url);
    // 扩展名说是视频就是视频；3D 模型文件不靠扩展名也认（有的地址没有扩展名）
    out.push({ type: t && !(type === 'model' && t === 'image') ? t : type, url, ...extra });
  };
  if (audioKind(kind)) {
    addAudio(info, result, add);
    return out;
  }
  for (const it of list(info.images)) add('image', urlOf(it, IMG_KEYS));
  for (const it of list(info.videos)) {
    const poster = obj(it) ? urlOf(it, POSTER_KEYS) : null;
    add('video', urlOf(it, VID_KEYS), isHttps(poster) ? { poster } : {});
  }
  // 3D（demo3d 的 tripo / fal / wavespeed）：模型文件和渲染出来的预览图
  const output = obj(result.output) || obj(info.output) || {};
  add('model', urlOf(info.modelAsset, ['url']));
  for (const k of ['model_url', 'pbr_model', 'base_model', 'modelUrl']) add('model', urlOf(output[k], ['url']) || urlOf(result[k], ['url']));
  for (const k of ['rendered_image', 'renderedImageUrl', 'rendered_image_url', 'preview_image', 'previewUrl']) {
    add('image', urlOf(output[k], ['url']) || urlOf(result[k], ['url']), { role: 'preview' });
  }
  for (const u of list(result.outputs)) add(guessType(urlOf(u, IMG_KEYS)) || (kind === 'video' ? 'video' : 'image'), urlOf(u, IMG_KEYS));
  // 视频接口常见的写法：output / video / data 是一个地址、一串地址或带 url 的对象（照 shipany 的 extractVideoUrls）
  if (kind === 'video' && !out.some((m) => m.type === 'video')) {
    for (const src of [result, info]) {
      for (const k of ['output', 'video', 'data']) {
        for (const it of list(src[k])) add('video', urlOf(it, VID_KEYS));
      }
    }
  }
  if (!out.length) scan(info, add, kind);
  if (!out.length) scan(result, add, kind);
  // 3D：再带上用户传的图（标“输入图”，排在结果后面）。没有预览图时拿它当封面；
  // 预览图多是模型商的临时地址（tripo 一两天就过期），过期了页面也拿它顶上
  if (is3d(kind)) add('image', urlOf(info.imageUrl, ['url']) || urlOf(obj(info.multiviewImages)?.front, ['url']), { role: 'input' });
  // 3D 的后续处理（转格式、绑骨骼检查、贴图）：info.input 是源模型的地址时也带上，标“源模型”。
  // 绑骨骼检查这类没有生成文件的，卡片和大图就看它
  if (is3d(kind)) {
    const src = urlOf(info.input, ['url']);
    if (guessType(src) === 'model') add('model', src, { role: 'input' });
  }
  return out;
}
const is3d = (kind) => kind === 'model' || kind === 'model_export';

/** 3D 模型文件的格式：看文件名的扩展名（glb、stl、fbx、zip……），没有扩展名是空 */
export function modelFormat(url) {
  try {
    const m = new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i);
    return m ? m[1].toLowerCase() : '';
  } catch {
    return '';
  }
}

/**
 * 没有生成文件的任务（绑骨骼检查、上传凭证这类）：从结果里挑几项短的，卡片上替“没有地址”说明一下，
 * 比如 riggable true · rig_type biped。先挑真假和短字，再挑数；地址、长字、数组不要。没有结果时看参数
 */
export function pickNote(row) {
  const result = parse(row.result);
  const src = obj(result?.output) || (result ? null : parse(row.options));
  if (!src) return null;
  const SKIP = /^(id|task_?id|status|progress|created(_at)?|completed(_at)?|type|model|prompt|input|credits(_consumed)?)$/i;
  const fmt = (k, v) => {
    if (typeof v === 'boolean') return String(v);
    if (typeof v === 'string') return v.trim() && v.length <= 40 && !/^https?:/i.test(v) ? v.trim() : null;
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    if (/size|bytes/i.test(k) && Number.isInteger(v) && v >= 1024) return v >= 1024 * 1024 ? `${(v / 1024 / 1024).toFixed(1)} MB` : `${Math.round(v / 1024)} KB`;
    return String(Number.isInteger(v) ? v : Number(v.toPrecision(3)));
  };
  const picked = Object.entries(src).filter(([k]) => !SKIP.test(k)).map(([k, v]) => [k, v, fmt(k, v)]).filter(([, , s]) => s !== null);
  const order = (v) => (typeof v === 'number' ? 1 : 0);
  const out = picked.sort((a, b) => order(a[1]) - order(b[1])).slice(0, 4).map(([k, , s]) => `${k} ${s}`);
  return out.length ? out.join(' · ') : null;
}

/** 兜底：找带图片、视频、模型扩展名的 https 地址。深度和节点数都有上限，参考图那些键整枝跳过 */
function scan(root, add, kind) {
  let budget = 2000;
  const walk = (v, depth) => {
    if (budget-- <= 0 || depth > 6 || v === null || v === undefined) return;
    if (typeof v === 'string') {
      const t = isHttps(v) && guessType(v);
      if (t && t !== 'audio') add(t, v);
      return;
    }
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      // 3D 任务的 imageUrl 是用户传的图
      if (INPUT_KEY.test(k) || (kind === 'model' && k === 'imageUrl')) continue;
      walk(x, depth + 1);
    }
  };
  walk(root, 0);
}

/** 生成参数里看得懂的几项：比例、时长、分辨率、格式、张数 */
export function pickParams(row) {
  const o = parse(row.options) || {};
  const pick = (...ks) => ks.map((k) => o[k]).find((v) => (typeof v === 'string' || typeof v === 'number') && String(v).length <= 24);
  const ratio = row.aspect_ratio || pick('aspect_ratio', 'aspectRatio', 'ratio', 'image_size', 'size');
  const duration = pick('duration', 'seconds', 'video_duration', 'length');
  const resolution = pick('resolution', 'quality', 'output_resolution');
  const format = pick('output_format', 'outputFormat', 'format');
  const count = pick('number_of_images', 'image_count', 'num_images', 'n');
  const out = {};
  if (ratio) out.ratio = String(ratio);
  if (duration !== undefined) out.duration = String(duration);
  if (resolution !== undefined) out.resolution = String(resolution);
  if (format !== undefined) out.format = String(format);
  if (count !== undefined) out.count = String(count);
  return out;
}

/**
 * 新版作品函数多给的几列（site-stats 打包在 extra 里，旧版函数没有）：生成它的用户、服务商、扣的积分、场景。
 * mksaas 的站没有服务商、积分、场景，是 null，不带。
 */
export function pickExtra(row) {
  const x = obj(row.extra) || {};
  const str = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  const out = {};
  const name = str(x.user_name, 200);
  const email = str(x.user_email, 320);
  if (name || email) out.user = { name, email, image: isHttps(x.user_image) ? x.user_image : null };
  if (str(x.provider, 100)) out.provider = str(x.provider, 100);
  if (Number.isFinite(x.credits)) out.credits = x.credits;
  if (str(x.scene, 100)) out.scene = str(x.scene, 100);
  // 看失败的、全部的时（recent_tasks）多一列 status；不是成功的，从任务信息里挑出失败原因
  const status = str(x.status, 40);
  if (status) out.status = status;
  if (status && status !== 'success') {
    const why = pickError(row);
    if (why) out.error = why;
  }
  return out;
}

const WHY_KEY = /(error_?(message|msg)|fail(ure)?_?(msg|message|reason))$/i;
const WHY_GENERIC = ['error', 'message', 'msg', 'reason', 'detail'];
/** 一层层找原因（最多套两层）：strict 只认专门写原因的键（errorMessage、relay_failure_reason 这类，带前缀的也算），否则认 error、message 这类 */
function whyIn(o, strict, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 2) return null;
  for (const [k, v] of Object.entries(o)) {
    if ((strict ? WHY_KEY.test(k) : WHY_GENERIC.includes(k)) && typeof v === 'string' && v.trim()) return v.trim();
  }
  for (const v of Object.values(o)) {
    const inner = v && typeof v === 'object' ? whyIn(v, strict, depth + 1) : null;
    if (inner) return inner;
  }
  return null;
}
/**
 * 失败原因：和库里 fail_reasons 函数（docs/supabase-fail-reasons-shipany.sql）同一个顺序——
 * 先在 task_info、再在 task_result 里找专门写原因的键，都没有再找 error、message 这类；task_info 不是 JSON 的就用那句话
 */
export function pickError(row) {
  const objs = ['info', 'result'].map((k) => parse(row[k]));
  let why = null;
  for (const strict of [true, false]) {
    for (const o of objs) why ||= whyIn(o, strict);
  }
  if (!why) for (const [i, k] of ['info', 'result'].entries()) if (!why && !objs[i] && typeof row[k] === 'string' && row[k].trim()) why = row[k].trim();
  // 地址和参数、结果原文一样只留域名和文件名（有的接口把带签名的地址写进报错里）
  return why ? why.replace(/https?:\/\/[^\s"'<>\\]+/gi, shortUrl).replace(/\s+/g, ' ').slice(0, 500) : null;
}

/** 参数、结果原文给页面看之前：排版成多行 JSON，地址只留域名和文件名（完整地址不出本机，页面只拿签过名的），太长的截掉 */
const SHOW_MAX = 4000;
const shortUrl = (u) => {
  try {
    const x = new URL(u);
    const name = x.pathname.split('/').filter(Boolean).pop() || '';
    return `${x.host}${name ? `/…/${name.slice(-60)}` : ''}`;
  } catch {
    return '…';
  }
};
export function showText(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  let s = text;
  try {
    s = JSON.stringify(JSON.parse(text), null, 2);
  } catch {}
  s = s.replace(/https?:\/\/[^\s"'<>\\]+/gi, shortUrl);
  return s.length > SHOW_MAX ? `${s.slice(0, SHOW_MAX)}\n…（后面还有 ${s.length - SHOW_MAX} 字没显示）` : s;
}

/**
 * 原始行 → 作品。mksaas 一行一张图或一个视频（url 有值），同一个任务（task_id）的并成一个作品，按第一次出现的顺序；
 * shipany 一行一个任务，地址从结果里挑。返回的地址还是原始地址，给页面之前要过 publicWork 换成本机地址。
 */
export function toWorks(rows, site) {
  const by = new Map();
  for (const r of rows) {
    const id = String(r.task_id || r.id);
    const failed = typeof obj(r.extra)?.status === 'string' && obj(r.extra).status !== 'success';
    const media = failed && audioKind(r.kind) ? [] : r.url
      ? (isHttps(r.url) ? [{ type: guessType(r.url) || defaultType(r.kind), url: r.url }] : [])
      : pickMedia(r.kind, r.info, r.result);
    const had = by.get(id);
    if (had) {
      for (const m of media) if (had.media.length < MAX_MEDIA && !had.media.some((x) => x.url === m.url)) had.media.push(m);
      continue;
    }
    const raw = {};
    for (const k of ['options', 'info', 'result']) if (typeof r[k] === 'string' && r[k].trim()) raw[k] = r[k];
    const info = parse(raw.info);
    if (info && Object.hasOwn(info, 'jrPlaybackRef')) {
      // 查询编号只给服务端用，参数面板、列表和项目摘要都不能带出去。
      const { jrPlaybackRef, ...visible } = info;
      raw.info = Object.keys(visible).length ? JSON.stringify(visible) : null;
      if (r.kind === 'music' && !failed && !media.length) {
        media.push(...musicTracks(site, jrPlaybackRef, r.extra?.provider, parse(r.result)).slice(0, MAX_MEDIA));
      }
    }
    // 没有结果文件的（只有输入图、源模型，或者什么都没有）：从结果里挑几项说明一下
    const note = !failed && !r.url && !media.some((m) => m.role !== 'input') ? pickNote(r) : null;
    const title = audioKind(r.kind) && parse(r.options)?.title;
    by.set(id, { id, at: r.created_at, kind: r.kind || 'image', model: r.model || '(未知)', prompt: String(r.prompt || ''), ...pickParams(r), ...pickExtra(r), ...(note ? { note } : {}), ...(typeof title === 'string' && title.trim() ? { title: title.trim().slice(0, 120) } : {}), raw, media });
  }
  return [...by.values()];
}

// ---------- 本机地址：签名 ----------

let KEY = null;
function key() {
  if (KEY) return KEY;
  const file = path.join(dirs.state, 'works-media.key');
  try {
    const k = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
    if (k.length >= 32) return (KEY = k);
  } catch {}
  KEY = crypto.randomBytes(32);
  fs.mkdirSync(dirs.state, { recursive: true });
  fs.writeFileSync(file, KEY.toString('hex'), { mode: 0o600 });
  return KEY;
}
const mac = (s) => crypto.createHmac('sha256', key()).update(s).digest('base64url').slice(0, 32);
const TYPES = new Set(['image', 'video', 'audio', 'model']);

// 上游查询编号不放在可解码的 URL 里。映射只在本机内存，重启后刷新作品页重新取。
const audioRefs = new Map();
function audioToken(playback) {
  const token = 'track.' + mac(`track:${playback.site}:${playback.ref}:${playback.index}`);
  audioRefs.delete(token);
  audioRefs.set(token, playback);
  if (audioRefs.size > 4096) audioRefs.delete(audioRefs.keys().next().value);
  return token;
}

/** 给一个结果地址签名，换成 /api/works/media 的参数 */
export function mediaToken(type, url) {
  const p = Buffer.from(JSON.stringify([type, url])).toString('base64url');
  return `${p}.${mac(p)}`;
}
/** 验签：只认 jr-agent 自己签出去的。不对就是 null */
export function readToken(t) {
  if (audioRefs.has(t)) return { type: 'audio', playback: audioRefs.get(t) };
  const [p, m, extra] = String(t || '').split('.');
  if (!p || !m || extra !== undefined || !/^[\w-]{32}$/.test(m)) return null;
  if (!crypto.timingSafeEqual(Buffer.from(m), Buffer.from(mac(p)))) return null;
  try {
    const [type, url] = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    return TYPES.has(type) && isHttps(url) ? { type, url } : null;
  } catch {
    return null;
  }
}

const fileName = (url, type) => {
  let base = '';
  try {
    base = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
  } catch {}
  base = base.replace(/[^\w.-]+/g, '_').slice(-80);
  return base || `${type}.bin`;
};

/**
 * 给页面的一个结果：src 是原图 / 视频 / 音频 / 模型文件，thumb 是小图（音视频是封面），都是本机地址。
 * 模型的 thumb 是页面在本机画好存下的预览图（没画过是 404，页面会去画，见 public/works3d.js），format 是文件格式
 */
function publicMedia(m) {
  if (m.playback) {
    const { playback, ...track } = m;
    return { ...track, src: `/api/works/media?t=${audioToken(playback)}` };
  }
  const src = `/api/works/media?t=${mediaToken(m.type, m.url)}`;
  const out = { type: m.type, src };
  if (m.type === 'image') out.thumb = `${src}&size=thumb`;
  if (m.type === 'video') out.thumb = m.poster ? `/api/works/media?t=${mediaToken('image', m.poster)}&size=thumb` : `${src}&size=thumb`;
  if (m.type === 'audio') {
    if (m.poster) out.thumb = `/api/works/media?t=${mediaToken('image', m.poster)}&size=thumb`;
    if (guessType(m.url) === 'audio') out.format = modelFormat(m.url);
  }
  if (m.type === 'model') {
    out.name = fileName(m.url, m.type);
    out.format = modelFormat(m.url);
    out.thumb = `${src}&size=thumb`;
  }
  if (m.role) out.role = m.role;
  try {
    out.host = new URL(m.url).hostname;
  } catch {}
  return out;
}
/**
 * 作品交给页面前：地址全换成本机的。卡片和小格子用第一个能显示的，所以排序就是封面的先后：
 * 结果图（含 3D 的预览图）、视频、模型（本机画的预览）、用户传的图、源模型。
 * 用户头像也走本机转（小图）；参数、结果原文排好版、地址缩短后放在 detail 里，总览的小格子用不到，不带（detail: false）
 */
export function publicWork(w, { detail = true } = {}) {
  const rank = (m) => {
    const input = m.role === 'input';
    if (m.type === 'image') return input ? 3 : 0;
    if (m.type === 'video') return 1;
    return input ? 4 : 2;
  };
  const media = [...w.media].sort((a, b) => rank(a) - rank(b)).map(publicMedia);
  const { raw, user, ...rest } = w;
  const out = { ...rest, media };
  if (user) {
    out.user = { name: user.name, email: user.email };
    if (user.image) out.user.avatar = `/api/works/media?t=${mediaToken('image', user.image)}&size=thumb`;
  }
  if (detail && raw) {
    const d = {};
    for (const k of ['options', 'info', 'result']) {
      const s = showText(raw[k]);
      if (s) d[k] = s;
    }
    if (Object.keys(d).length) out.detail = d;
  }
  return out;
}

// ---------- 总览和单站 ----------

/** 按类型、模型数一下（来自 usage 指标：成功的任务数） */
export function countWorks(rows) {
  const byKind = {};
  let total = 0;
  for (const r of rows) {
    const n = Number(r.tasks ?? 0);
    byKind[r.kind] = (byKind[r.kind] || 0) + n;
    total += n;
  }
  const models = [...rows].sort((a, b) => Number(b.tasks ?? 0) - Number(a.tasks ?? 0)).slice(0, 3)
    .map((r) => ({ model: r.model, kind: r.kind, tasks: Number(r.tasks ?? 0) }));
  return { total, by_kind: byKind, models };
}
// 库里没装 recent_works：脚本报 42883（函数不存在）或 42501（没权限），页面换成“怎么装”
const needsSql = (msg) => /recent_(works|tasks)/.test(String(msg));

/** 先不接作品的站（data/config.json 的 works.off）：不查作品函数，也不提示去装 */
export const worksOff = (site) => (Array.isArray(config().works?.off) ? config().works.off : []).includes(site);

function leadingReasons(rows) {
  return failReasons(rows).kinds.filter((r) => r.tasks > 0).slice(0, 2).map((r) => {
    const text = r.texts.find((t) => t.tasks > 0)?.text;
    return {
      label: redact(r.label).text,
      tasks: r.tasks,
      example: text && text !== r.label ? redact(text).text : null,
    };
  });
}

const PREVIEW_SLOTS = 8;
const TASK_PREVIEW_PAGE = 40;
const TASK_PREVIEW_PAGES = 3;

/** 任务按时间倒序。扫过最后一格的连续失败后才停，跨页的失败也合在一格。 */
function appendTaskPreviews(works, rows, site) {
  for (const w of toWorks(rows, site)) {
    const last = works.at(-1);
    if (w.status === 'failed' && last?.status === 'failed') {
      last.failed_count = (last.failed_count ?? 1) + 1;
      if (!last.error && w.error) last.error = w.error;
      continue;
    }
    if (works.length === PREVIEW_SLOTS) return true;
    works.push(w);
  }
  return false;
}

async function latestTasks(options) {
  const works = [];
  let fetched_at = null;
  let before = null;
  for (let i = 0; i < TASK_PREVIEW_PAGES; i++) {
    const page = await siteWorks({ ...options, limit: TASK_PREVIEW_PAGE, status: 'all', before }).catch(() => null);
    if (!page) break;
    fetched_at ??= page.fetched_at;
    if (appendTaskPreviews(works, page.rows, options.site) || page.rows.length < TASK_PREVIEW_PAGE) {
      before = null;
      break;
    }
    const last = page.rows.at(-1);
    before = `${last.created_at}|${last.id}`;
  }
  if (!fetched_at) return null;
  // 有后续页却还没读完时，最后一格只能显示已查到的失败下限。
  const last = works.at(-1);
  if (before && last?.status === 'failed') last.failed_count_partial = true;
  return { works, fetched_at, task_previews: true };
}

async function latestWorks(site, { overview, fresh }) {
  const options = { site, days: 30, fresh };
  if (overview) {
    const tasks = await latestTasks(options);
    if (tasks) return tasks;
  }
  const page = await siteWorks({ ...options, limit: 40 });
  return { works: toWorks(page.rows, site).slice(0, PREVIEW_SLOTS), fetched_at: page.fetched_at };
}

function workPreview(w) {
  if (!w.status || w.status === 'success') return publicWork(w, { detail: false });
  // 状态格只展示状态和简短原因，不交给页面参考图、作者或原始任务参数。
  const { id, at, kind, status, error, failed_count, failed_count_partial } = w;
  return {
    id, at, kind, status, media: [],
    ...(error ? { error: redact(error).text } : {}),
    ...(failed_count ? { failed_count } : {}),
    ...(failed_count_partial ? { failed_count_partial } : {}),
  };
}

/** 作品页总览：最新任务和所选时间的用量、任务成败。项目页只取单站成功作品摘要 */
export async function worksBoard({ days = 7, fresh = false, site: onlySite = null } = {}) {
  const n = PERIODS.includes(Number(days)) ? Number(days) : 7;
  const configured = await listSites({ fresh });
  const overview = onlySite === null;
  const names = overview ? configured : configured.filter((site) => site === onlySite);
  const sites = await Promise.all(names.map(async (site) => {
    const off = worksOff(site);
    const [usage, latest, health, fails] = await Promise.allSettled([
      // 项目页的摘要和旁边的“网站数据”数同一段：n 个完整日；作品页总览含今天（页面上写着）
      overview ? siteStats({ site, metric: 'usage', days: n, fresh }).then((u) => u.rows) : usageFull(site, n, { fresh }),
      off ? null : latestWorks(site, { overview, fresh }),
      overview ? siteStats({ site, metric: 'health', days: n, fresh }) : null,
      overview ? siteStats({ site, metric: 'fails', days: n, fresh }) : null,
    ]);
    const out = { site, days: n };
    if (usage.status === 'fulfilled') out.counts = countWorks(usage.value);
    else out.counts_error = usage.reason.message;
    if (off) out.off = true;
    else if (latest.status === 'fulfilled') {
      const { works } = latest.value;
      out.latest = works.map(workPreview);
      out.last_at = works[0]?.at || null;
      out.fetched_at = latest.value.fetched_at;
      if (overview) out.task_previews = Boolean(latest.value.task_previews);
    } else {
      out.error = latest.reason.message;
      if (needsSql(out.error)) out.needs_sql = true;
    }
    if (overview) {
      out.failures = {
        tasks: taskOutcome(health.value?.rows),
        available: health.status === 'fulfilled',
        basis: health.value?.basis || null,
        reasons: fails.status === 'fulfilled' ? leadingReasons(fails.value.rows) : null,
      };
    }
    return out;
  }));
  return { days: n, periods: PERIODS, sites };
}

const WALL_DAYS = 90;
const COUNT_DAYS = 31; // 按小时的汇总（overview_by）最多给 31 天
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
/** 库里的时间：UTC、不带时区、到微秒的文字 → 毫秒 */
const rowMs = (at) => Date.parse(`${String(at).slice(0, 23)}Z`);

/**
 * 只看某一天：页面传那天本地 0 点和第二天 0 点（UTC 的 ISO），时区由页面定。
 * 换成从第二天 0 点往前翻（id 给 ~，同一微秒的行也翻得到，多出来的下面再筛掉），
 * 天数只取到够得着那天就行。
 */
function dayRange(from, to, { week = false } = {}) {
  if (!from && !to) return null;
  if (!ISO_UTC.test(from || '') || !ISO_UTC.test(to || '')) throw bad('日期范围要写成 UTC 的 ISO 时间');
  const a = Date.parse(from);
  const b = Date.parse(to);
  // 一般只能是一天（跨夏令时 25 小时，多给一点）；热门用户、只看某个用户时可以是一周
  if (!(b > a) || b - a > (week ? 8 * 864e5 : 26 * 3600e3)) throw bad(week ? '日期范围最多 8 天' : '日期范围只能是一天');
  const days = Math.min(WORKS_MAX_DAYS, Math.max(1, Math.floor((Date.now() - a) / 864e5) + 2));
  return { a, b, days, cursor: `${new Date(b).toISOString().slice(0, 19)}|~` };
}

/**
 * 按天按模型的任务成败合计，供总览和作品墙计算失败率。
 * 和数据页“模型可用性”一个口径：任务表里每个任务的最终状态（失败、取消算失败），不含排除名单里的用户；没读到或一个任务都没有给 null
 */
export function taskOutcome(rows) {
  if (!Array.isArray(rows)) return null;
  const t = { completed: 0, failed: 0, pending: 0 };
  for (const r of rows) for (const k of Object.keys(t)) t[k] += Math.max(0, Number(r?.[k]) || 0);
  return t.completed + t.failed + t.pending ? t : null;
}

/** 单站的作品墙：一页作品、下一页的位置；第一页另带最近 30 天各模型的数量（筛选用）、任务成败（失败率）和最近 31 天每小时的数量（按天看用） */
export async function worksSite({ site, kind = null, model = null, user = null, before = null, from = null, to = null, status = 'success', limit = 60, fresh = false } = {}) {
  if (!WORK_STATUSES.includes(status)) throw bad(`状态只能是：${WORK_STATUSES.join('、')}`);
  if (!isSiteName(site)) throw bad('站点名不对');
  if (!(await listSites()).includes(site)) throw bad('没有这个站点', 404);
  // 只看某个用户：时间范围是热门用户那一段（某一天或最近一周），脚本在库里挑他的、自己给下一页的位置
  if (user && (!from || !to)) throw bad('只看某个用户时要给时间范围');
  const range = dayRange(from, to, { week: Boolean(user) });
  if (worksOff(site)) return { site, off: true, items: [], next: null, models: null, wall_days: WALL_DAYS };
  const first = !before;
  const [page, usage, hourly, health] = await Promise.all([
    (user
      ? siteWorks({ site, days: range.days, limit, before, kind, model, user, from, to, status, fresh })
      : siteWorks({ site, days: range ? range.days : WALL_DAYS, limit, before: before || range?.cursor || null, kind, model, status, fresh })).catch((e) => ({ error: e })),
    first ? siteStats({ site, metric: 'usage', days: 30, fresh }).catch(() => null) : null,
    first ? siteStats({ site, metric: 'hourly', days: COUNT_DAYS, fresh }).catch(() => null) : null,
    first ? siteStats({ site, metric: 'health', days: 30, fresh }).catch(() => null) : null,
  ]);
  const models = usage ? usage.rows.map((r) => ({ model: r.model, kind: r.kind, tasks: Number(r.tasks ?? 0) })) : null;
  // 每小时成功的作品数（UTC 的整点，没量的小时不给），页面按自己的时区加成每天；from 是这段数据的开头，更早的那天不完整
  const counts = hourly?.rows?.length ? {
    from: hourly.rows[0].hour,
    hours: hourly.rows.filter((r) => Number(r.generations) > 0).map((r) => [r.hour, Number(r.generations)]),
  } : null;
  const tasks30 = taskOutcome(health?.rows);
  if (page.error) {
    if (!needsSql(page.error.message)) throw page.error;
    // 看失败的、全部的要新函数 recent_tasks：没装时页面说“这个站还没装”，成功的作品照旧能看
    if (status !== 'success' && /recent_tasks/.test(page.error.message)) return { site, needs_tasks: true, error: page.error.message, items: [], next: null, models, counts, tasks30, wall_days: WALL_DAYS };
    return { site, needs_sql: true, error: page.error.message, items: [], next: null, models, counts, tasks30, wall_days: WALL_DAYS };
  }
  let rows = page.rows;
  let done = false;
  if (user) {
    return { site, items: toWorks(rows, site).map((w) => publicWork(w)), next: page.next, models, counts, tasks30, wall_days: WALL_DAYS, fetched_at: page.fetched_at };
  }
  if (range) {
    done = rows.some((r) => rowMs(r.created_at) < range.a); // 翻过了那天的开头：后面不用再读
    rows = rows.filter((r) => { const t = rowMs(r.created_at); return t >= range.a && t < range.b; });
  }
  const last = page.rows.at(-1);
  return {
    site,
    items: toWorks(rows, site).map((w) => publicWork(w)),
    next: !done && page.rows.length >= limit && last ? `${last.created_at}|${last.id}` : null,
    models,
    counts,
    tasks30,
    wall_days: WALL_DAYS,
    fetched_at: page.fetched_at,
  };
}

/**
 * 单站作品墙右上的“热门模型”：选的时间里各模型成功的作品数，多的在前（类型在页面上筛）。
 * 全部日期 = 最近 90 天，用按天的汇总（usage，UTC 的天，差几个小时不影响排名）；
 * 某一天按页面给的本地起止，汇总的天对不上，从作品函数里一页页数（sites.mjs 的 siteWorkModels）。
 * 和作品墙分开要：某一天要数好几秒，不拖慢墙
 */
export async function worksTop({ site, from = null, to = null, fresh = false } = {}) {
  if (!isSiteName(site)) throw bad('站点名不对');
  if (!(await listSites()).includes(site)) throw bad('没有这个站点', 404);
  const range = dayRange(from, to);
  if (worksOff(site)) return { site, off: true, models: [] };
  const norm = (rows) => rows.map((r) => ({ kind: r.kind, model: r.model ?? '(未知)', tasks: Number(r.tasks ?? 0) }))
    .filter((r) => r.tasks > 0).sort((a, b) => b.tasks - a.tasks);
  if (!range) {
    const u = await siteStats({ site, metric: 'usage', days: WALL_DAYS, fresh });
    return { site, scope: 'all', days: WALL_DAYS, models: norm(u.rows), fetched_at: u.fetched_at };
  }
  const r = await siteWorkModels({ site, days: range.days, from, to, fresh });
  return { site, scope: 'day', from, to, models: norm(r.rows), partial: r.partial, fetched_at: r.fetched_at };
}

/**
 * “热门用户”：一段时间（某一天，或页面给的最近一周）里各用户成功的作品数，多的在前。没有按用户的汇总，
 * 和某一天的热门模型同一遍数出来（sites.mjs 的 siteWorkModels，同一天的两个请求只查一次库）。
 * 每人带按 [类型, 模型, 个数] 分开的数，页面筛了类型、模型时自己加；头像和作品墙一样经本机转。
 * unknown 是不知道是谁的（旧版作品函数不带用户），也按 [类型, 模型, 个数] 给
 */
export async function worksUsers({ site, from = null, to = null, fresh = false } = {}) {
  if (!isSiteName(site)) throw bad('站点名不对');
  if (!(await listSites()).includes(site)) throw bad('没有这个站点', 404);
  if (!from || !to) throw bad('要给时间范围');
  const range = dayRange(from, to, { week: true });
  if (worksOff(site)) return { site, off: true, users: [], unknown: [] };
  const r = await siteWorkModels({ site, days: range.days, from, to, fresh });
  const by = (x) => (Array.isArray(x) ? x : []).filter((t) => Array.isArray(t) && t.length === 3 && Number(t[2]) > 0).map(([kind, model, n]) => [kind, model ?? '(未知)', Number(n)]);
  const users = r.users.filter((u) => u && typeof u.email === 'string').map((u) => {
    const name = typeof u.name === 'string' && u.name.trim() ? u.name.trim().slice(0, 200) : null;
    const out = { email: u.email, name, tasks: Number(u.tasks) || 0, by: by(u.by) };
    if (isHttps(u.image)) out.avatar = `/api/works/media?t=${mediaToken('image', u.image)}&size=thumb`;
    return out;
  }).filter((u) => u.tasks > 0);
  return { site, from, to, users, unknown: by(r.unknown), partial: r.partial, fetched_at: r.fetched_at };
}

// ---------- 转发 ----------

// 198.18.0.0/15 不在里面：Clash、Surge 这类代理开 fake-ip 时，所有域名都解析到这一段，挡了就一张图也看不了
const PRIVATE_V4 = [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['224.0.0.0', 3]];
const v4 = (ip) => ip.split('.').reduce((a, x) => a * 256 + Number(x), 0);
/** 本机、内网、链路本地、组播这些地址不转发 */
export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return PRIVATE_V4.some(([base, bits]) => Math.floor(v4(ip) / 2 ** (32 - bits)) === Math.floor(v4(base) / 2 ** (32 - bits)));
  if (!net.isIPv6(ip)) return true;
  const x = ip.toLowerCase();
  if (x === '::' || x === '::1') return true;
  const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]);
  return /^(f[cd]|fe[89ab]|ff)/.test(x);
}

async function checkUrl(u) {
  if (u.protocol !== 'https:' || u.username || u.password) throw bad('只转发 https 地址', 403);
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || /\.(localhost|local|internal|home|lan)$/.test(host)) throw bad('不转发内网地址', 403);
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (!addrs.length || addrs.some(isPrivateIp)) throw bad('不转发内网地址', 403);
}

/** 打开一个外部地址：每一跳都检查，最多跳 3 次。15 秒内没回响应头就放弃；之后边下边转，没有总时限 */
async function open(url, { range } = {}) {
  let u = new URL(url);
  for (let hop = 0; hop < 4; hop++) {
    await checkUrl(u);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15_000);
    let r;
    try {
      r = await fetch(u, { redirect: 'manual', signal: ac.signal, headers: { 'user-agent': UA, accept: 'image/*,video/*,audio/*,*/*;q=0.5', ...(range ? { range } : {}) } });
    } finally {
      clearTimeout(timer);
    }
    const to = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && to) {
      await r.body?.cancel().catch(() => {});
      u = new URL(to, u);
      continue;
    }
    return { r, ac, url: u };
  }
  throw bad('跳转太多', 502);
}

/** 看文件头认图片：只认这几种，SVG 和网页一律不认 */
export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  const b = (i) => buf[i];
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return 'image/png';
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buf.toString('latin1', 8, 12);
    if (/^avi[fs]$/.test(brand)) return 'image/avif';
    if (/^(heic|heix|mif1|msf1)$/.test(brand)) return 'image/heic';
  }
  return null;
}
const VIDEO_TYPES = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
const AUDIO_TYPES = { mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg' };
function audioType(header, url) {
  const h = String(header || '').split(';')[0].trim().toLowerCase();
  if (/^audio\/(mpeg|mp4|aac|wav|flac|ogg|opus|webm)$/.test(h)) return h;
  if (/^audio\/(mp3|x-flac|x-m4a|m4a|x-wav|wave)$/.test(h)) return AUDIO_TYPES[h.slice(6).replace(/^x-/, '').replace(/^wave$/, 'wav')];
  if (h && !['application/octet-stream', 'binary/octet-stream', 'application/ogg', 'video/mp4'].includes(h)) return null;
  return AUDIO_TYPES[modelFormat(url)] || null;
}
function videoType(header, url) {
  const h = String(header || '').split(';')[0].trim().toLowerCase();
  if (/^video\/(mp4|webm|quicktime)$/.test(h)) return h;
  const ext = (() => {
    try {
      return new URL(url).pathname.split('.').pop().toLowerCase();
    } catch {
      return '';
    }
  })();
  return VIDEO_TYPES[ext] || null;
}

/** 读前几个字节（认文件头用），读到的块和剩下的流都还回去 */
async function peek(stream, n = 32) {
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  while (size < n) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  reader.releaseLock();
  return { head: Buffer.concat(chunks.map((c) => Buffer.from(c))), stream };
}

const SAFE = { 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Referrer-Policy': 'no-referrer' };

/** 原图、音视频、模型文件：边下边转。音视频带上 Range，拖进度条不用从头下 */
async function proxy(req, res, { type, url }) {
  const streamable = type === 'video' || type === 'audio';
  const errorCache = type === 'audio' ? 'no-store' : 'private, max-age=600';
  const range = streamable && /^bytes=(?:\d+-\d*|-\d+)$/.test(req.headers.range || '') ? req.headers.range : null;
  const { r, ac } = await open(url, { range });
  if (!(r.status === 200 || r.status === 206) || !r.body) {
    await r.body?.cancel().catch(() => {});
    res.writeHead(r.status === 404 || r.status === 403 || r.status === 410 ? 404 : 502, { 'Cache-Control': errorCache, ...SAFE });
    return res.end();
  }
  let body = r.body;
  let first = null;
  let ctype;
  if (type === 'image') {
    ({ head: first, stream: body } = await peek(r.body));
    ctype = sniffImage(first);
  } else if (type === 'video') ctype = videoType(r.headers.get('content-type'), url);
  else if (type === 'audio') ctype = audioType(r.headers.get('content-type'), url);
  else ctype = 'application/octet-stream';
  if (!ctype) {
    await body.cancel().catch(() => {});
    res.writeHead(415, { 'Cache-Control': errorCache, ...SAFE });
    return res.end();
  }
  const headers = { 'Content-Type': ctype, 'Cache-Control': type === 'audio' ? 'private, no-store' : 'private, max-age=86400', ...SAFE };
  if (streamable) headers['Accept-Ranges'] = 'bytes';
  for (const h of ['content-length', 'content-range']) if (r.headers.get(h)) headers[h] = r.headers.get(h);
  if (type === 'model') headers['Content-Disposition'] = `attachment; filename="${fileName(url, type)}"`;
  res.writeHead(r.status, headers);
  if (first?.length) res.write(first);
  const rest = Readable.fromWeb(body);
  res.on('close', () => {
    ac.abort();
    rest.destroy();
  });
  rest.on('error', () => res.destroy());
  rest.pipe(res);
}

// ---------- 小图和视频封面 ----------

const CACHE_DIR = () => path.join(DATA, 'cache', 'works');
const THUMB = 560;
const IMAGE_MAX = 40 * 1024 * 1024;
const CACHE_MAX = 600 * 1024 * 1024;
const CACHE_KEEP = 400 * 1024 * 1024;
const jobs = new Map(); // 缓存文件名 -> Promise<路径 | null>
const misses = new Map(); // 缓存文件名 -> 失败的时间，一小时内不再试
let running = 0;
const waiting = [];
async function slot(fn) {
  while (running >= 4) await new Promise((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

const exists = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
// 从桌面图标打开时 PATH 里没有 Homebrew，常见位置都找一下
const FFMPEG = () => [process.env.JOT_FFMPEG, '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find((p) => p && exists(p));
const SIPS = () => (process.platform === 'darwin' && exists('/usr/bin/sips') ? '/usr/bin/sips' : null);
const run = (bin, args, ms) => new Promise((resolve, reject) => {
  execFile(bin, args, { timeout: ms, maxBuffer: 1024 * 1024 }, (err) => (err ? reject(err) : resolve()));
});

/** 整个下下来（有上限），只收图片 */
async function download(url, max) {
  const { r } = await open(url);
  if (r.status !== 200 || !r.body) {
    await r.body?.cancel().catch(() => {});
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const c of r.body) {
    size += c.length;
    if (size > max) {
      await r.body.cancel().catch(() => {});
      return null;
    }
    chunks.push(Buffer.from(c));
  }
  return Buffer.concat(chunks);
}

async function makeThumb(type, url, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  const tmpOut = `${part}.jpg`;
  try {
    if (type === 'image') {
      const sips = SIPS();
      if (!sips) return false;
      const buf = await download(url, IMAGE_MAX);
      if (!buf || !sniffImage(buf)) return false;
      fs.writeFileSync(part, buf);
      await run(sips, ['-s', 'format', 'jpeg', '-s', 'formatOptions', '72', '-Z', String(THUMB), part, '--out', tmpOut], 30_000);
    } else {
      const ffmpeg = FFMPEG();
      if (!ffmpeg) return false;
      await checkUrl(new URL(url));
      // 只许 https：免得地址或跳转把 ffmpeg 带去读本机文件
      await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'https,tls,tcp,crypto', '-user_agent', UA,
        '-ss', '0.3', '-i', url, '-frames:v', '1', '-vf', `scale='min(${THUMB},iw)':-2`, '-q:v', '5', '-y', tmpOut], 40_000);
    }
    if (!exists(tmpOut) || !sniffImage(fs.readFileSync(tmpOut).subarray(0, 32))) return false;
    fs.renameSync(tmpOut, file);
    pruneSoon();
    return true;
  } finally {
    fs.rmSync(part, { force: true });
    fs.rmSync(tmpOut, { force: true });
  }
}

/** 一张小图的本机路径，做不出来（地址失效、不是图、本机没有 sips / ffmpeg）是 null */
const cacheId = ({ type, url }) => crypto.createHash('sha256').update(`${type}\n${url}`).digest('hex').slice(0, 40);
/** 缓存里有就返回路径，顺手记一下用到的时间（删旧的时按它） */
function cached(file) {
  if (!exists(file)) return null;
  const now = new Date();
  fs.promises.utimes(file, now, now).catch(() => {});
  return file;
}

async function thumbnail({ type, url }) {
  const id = cacheId({ type, url });
  const file = path.join(CACHE_DIR(), `${id}.jpg`);
  if (cached(file)) return file;
  const miss = misses.get(id);
  if (miss && Date.now() - miss < 3600_000) return null;
  if (!jobs.has(id)) {
    jobs.set(id, slot(() => makeThumb(type, url, file)).catch(() => false).then((ok) => {
      jobs.delete(id);
      if (!ok) misses.set(id, Date.now());
      if (misses.size > 5000) misses.clear();
      return ok ? file : null;
    }));
  }
  return jobs.get(id);
}

let pruneTimer = null;
function pruneSoon() {
  if (pruneTimer) return;
  pruneTimer = setTimeout(() => {
    pruneTimer = null;
    try {
      pruneCache(CACHE_DIR(), CACHE_MAX, CACHE_KEEP);
    } catch {}
  }, 60_000);
  pruneTimer.unref?.();
}
/** 缓存超过 max 就按最后用到的时间删旧的，删到 keep 以下 */
export function pruneCache(dir, max, keep) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).map((f) => {
    const st = fs.statSync(path.join(dir, f));
    return { f, size: st.size, t: st.mtimeMs };
  });
  let total = files.reduce((a, x) => a + x.size, 0);
  if (total <= max) return 0;
  let removed = 0;
  for (const x of files.sort((a, b) => a.t - b.t)) {
    if (total <= keep) break;
    fs.rmSync(path.join(dir, x.f), { force: true });
    total -= x.size;
    removed++;
  }
  return removed;
}

// ---------- 3D 模型的预览图 ----------
// 模型商给的预览图会过期，转格式、绑骨骼检查这类任务压根没有预览图。页面在本机用 <model-viewer> 把模型画一张
// （白底 16:9，和模型商的预览图一个样），POST 到这里存进同一个缓存目录，之后卡片直接用。
// 只收 jr-agent 签过名的模型地址，只收图片（看文件头），用 sips 统一转成不超过 960 宽的 JPEG

const POSTER = 960;
const POSTER_MAX = 4 * 1024 * 1024;
const posterFile = (tok) => path.join(CACHE_DIR(), `${cacheId(tok)}.jpg`);

/** POST /api/works/poster?t=…，正文 { image: 'data:image/jpeg;base64,…' } */
export async function saveWorksPoster(t, image) {
  const tok = readToken(t);
  if (!tok || tok.type !== 'model') throw bad('不认这个模型地址', 403);
  const m = typeof image === 'string' && image.match(/^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!m) throw bad('预览图要是 JPEG、PNG 或 WebP 的 data 地址');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > POSTER_MAX) throw bad('预览图太大', 413);
  const kind = sniffImage(buf);
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(kind)) throw bad('不是图片');
  const file = posterFile(tok);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  const tmpOut = `${part}.jpg`;
  try {
    const sips = SIPS();
    if (sips) {
      fs.writeFileSync(part, buf);
      await run(sips, ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', String(POSTER), part, '--out', tmpOut], 30_000);
    } else if (kind === 'image/jpeg') fs.writeFileSync(tmpOut, buf);
    else throw bad('本机没有 sips，只收 JPEG', 415);
    if (!exists(tmpOut) || sniffImage(fs.readFileSync(tmpOut).subarray(0, 32)) !== 'image/jpeg') throw bad('预览图转不成 JPEG', 500);
    fs.renameSync(tmpOut, file);
    pruneSoon();
    return { ok: true, thumb: `/api/works/media?t=${t}&size=thumb` };
  } finally {
    fs.rmSync(part, { force: true });
    fs.rmSync(tmpOut, { force: true });
  }
}

/** GET /api/works/media?t=…[&size=thumb] */
export async function serveWorksMedia(req, res, q) {
  const tok = readToken(q.get('t'));
  if (!tok) {
    res.writeHead(403, SAFE);
    return res.end();
  }
  try {
    if (q.get('size') === 'thumb') {
      if (tok.type === 'audio') {
        res.writeHead(404, SAFE);
        return res.end();
      }
      // 模型的小图是页面画好存下的预览图：没画过就 404，不记缓存，页面画好再来取
      const file = tok.type === 'model' ? cached(posterFile(tok)) : await thumbnail(tok);
      if (!file) {
        res.writeHead(404, { 'Cache-Control': tok.type === 'model' ? 'no-store' : 'private, max-age=600', ...SAFE });
        return res.end();
      }
      const buf = fs.readFileSync(file);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=604800', ...SAFE });
      return res.end(buf);
    }
    if (tok.playback) tok.url = await musicAudioUrl(tok.playback);
    await proxy(req, res, tok);
  } catch (e) {
    if (!res.headersSent) res.writeHead(e.status || 502, { 'Cache-Control': tok.type === 'audio' ? 'no-store' : 'private, max-age=300', ...SAFE });
    res.end();
  }
}
