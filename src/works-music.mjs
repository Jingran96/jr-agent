// 音乐站（Suno 类）的作品记录只保存曲目描述。点播放时才查已完成的任务，绝不提交或推进上传流水线。
// 站点 SQL 把两段式任务的成品编号也规范成 as_，本机只处理 as_ 和 sj_。
// 查任务要的 key 沿用那个站自己代码目录里的 .env（站点档案写的 dir，没写就是代码目录下和业务数据名同名的文件夹），不复制密钥。
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { AICODING } from './config.mjs';
import { registrySites } from './registry.mjs';

const ROUTES = {
  as_: { provider: 'apistable', key: 'APISTABLE_API_KEY', base: 'https://apistable.ai/api/v1/tasks/' },
  sj_: { provider: 'kie', key: 'KIE_API_KEY', base: 'https://api.kie.ai/api/v1/jobs/recordInfo?taskId=' },
};
const routeFor = ref => typeof ref === 'string' && /^(?:as|sj)_[a-zA-Z0-9_-]{6,128}$/.test(ref) && ROUTES[ref.slice(0, 3)];
const SITE = /^[a-z0-9][\w.-]{0,80}$/i;

/** 这个站的 .env 在哪；没有就是 null（这个站不放音频） */
function envFile(site) {
  if (typeof site !== 'string' || !SITE.test(site) || site.includes('..')) return null;
  let dir = null;
  try {
    dir = registrySites().find((s) => s.stats === site && s.dir)?.dir || null;
  } catch {}
  const file = path.join(dir || path.join(AICODING, site), '.env');
  return fs.existsSync(file) ? file : null;
}
const unavailable = () => Object.assign(new Error('暂时无法读取这首音频'), { status: 502 });

/** 只认本站成功任务的成品编号。index 保留原始位置，不能把第二首换成第一首。 */
export function musicTracks(site, ref, provider, results) {
  const route = routeFor(ref);
  if (!route || route.provider !== provider || !Array.isArray(results) || !envFile(site)) return [];
  return results.flatMap((item, index) => {
    if (!item || typeof item.type !== 'string' || !/^(mp3|m4a|wav|flac|aac|ogg|opus)$/.test(item.type)) return [];
    const track = { type: 'audio', playback: { site, ref, index }, format: item.type };
    if (Number.isFinite(item.duration) && item.duration > 0) track.duration = Math.round(item.duration);
    if (typeof item.label === 'string' && item.label.trim()) track.label = item.label.trim().slice(0, 40);
    return [track];
  });
}

const list = x => Array.isArray(x) ? x : [];
const valid = url => typeof url === 'string' && url.length <= 4096 && /^https:\/\//i.test(url) && URL.canParse(url);

// 与站点下载端的输出顺序一致。只取最终音频，不扫描回调、输入或封面地址。
function audioUrls(provider, data) {
  if (provider === 'apistable' && data?.status === 'succeeded') {
    const result = data.result;
    if (data.model === 'suno_separate_vocals') return list(result?.stems).map(s => s?.download_url);
    if (data.model === 'suno_export_wav') return [result?.download_url];
    return list(result?.data?.data ?? result?.data).map(s => s?.audio_url || s?.source_audio_url);
  }
  if (provider === 'kie' && data?.state?.toLowerCase() === 'success') {
    const result = data.response && typeof data.response === 'object' ? data.response : JSON.parse(data.resultJson || 'null');
    const output = result?.resultObject;
    // KIE 的旧 Suno 歌曲和音效只在 lyricsData 里保留成品，没有 resultUrls。
    for (const items of [result?.data, output?.origin_data, output?.lyricsData, output?.data]) {
      const urls = list(items).map(s => s?.audio_url || s?.audioUrl);
      if (urls.some(valid)) return urls;
    }
    return list(result?.resultUrls);
  }
  return [];
}

async function queryAudio(site, ref, route) {
  // 沿用这个站自己的配置，不复制密钥，也不把其他站点的账号作为回退。
  if (process.env.JOT_DATA && !process.env.JOT_AICODING) throw unavailable();
  const file = envFile(site);
  if (!file) throw unavailable();
  const key = parseEnv(fs.readFileSync(file, 'utf8'))[route.key]?.trim();
  if (!key) throw unavailable();
  const r = await fetch(route.base + encodeURIComponent(ref.slice(3)), {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
  });
  if (!r.ok) {
    await r.body?.cancel();
    throw unavailable();
  }
  const body = await r.json();
  if (body?.code !== 200) throw unavailable();
  const urls = audioUrls(route.provider, body.data).map(url => valid(url) ? url : null);
  if (!urls.some(Boolean)) throw unavailable();
  return urls;
}

// 一首歌的分段读取和同一任务的多首歌共用一次查询。失败不缓存，重试会重新查。
const pending = new Map();
export async function musicAudioUrl({ site, ref, index }) {
  const route = routeFor(ref);
  if (!route || !Number.isInteger(index) || index < 0 || index >= 12) throw unavailable();
  const k = `${site}:${ref}`;
  if (!pending.has(k)) {
    const request = queryAudio(site, ref, route).then(urls => {
      setTimeout(() => pending.delete(k), 120_000).unref();
      return urls;
    }).catch(() => {
      pending.delete(k);
      throw unavailable();
    });
    pending.set(k, request);
  }
  const urls = await pending.get(k);
  if (!urls[index]) throw unavailable();
  return urls[index];
}
