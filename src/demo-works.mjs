// 示例用的假作品（修图站）：作品墙要图片，示例不联网，也不放真的用户图片。
// 这里画几十张一看就是编的风景小图（天空、太阳、几层山、水面），生成示例时直接写进作品页的小图缓存
// （data/cache/works，文件名和 works.mjs 的 cacheId 一样算），作品墙读到的地址是不存在的 cdn.photofix.example，
// 卡片上的小图从缓存出，不会真的去下载。点开看原图会打不开，示例里不管。
// demo-stats.mjs 的 works / work_models 用 demoWorkRows 出行，demo.mjs 生成时调 writeDemoWorkThumbs。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const DEMO_WORK_IMAGES = 48;
const HOST = 'https://cdn.photofix.example/works';
export const demoWorkUrl = (i) => `${HOST}/${String(i % DEMO_WORK_IMAGES).padStart(3, '0')}.png`;

// [宽, 高]：作品墙上有竖的、横的、方的
const SIZES = [[384, 512], [512, 384], [448, 448], [384, 512], [512, 384]];

function seeded(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}

// 天空从上到下、太阳、远山到近山（每种模型一套色调：修复偏暖、上色鲜艳、去划痕偏淡、放大偏冷）
const PALETTES = [
  { sky: [[255, 183, 140], [255, 228, 196]], sun: [255, 244, 214], hills: [[196, 120, 128], [140, 82, 110], [74, 52, 84]], water: [212, 150, 150] },
  { sky: [[76, 132, 214], [196, 226, 248]], sun: [255, 252, 232], hills: [[112, 160, 140], [58, 118, 96], [28, 72, 64]], water: [96, 152, 206] },
  { sky: [[44, 40, 92], [236, 128, 108]], sun: [255, 206, 140], hills: [[120, 72, 112], [72, 44, 86], [32, 24, 52]], water: [176, 96, 112] },
  { sky: [[150, 196, 220], [236, 240, 230]], sun: [255, 255, 246], hills: [[168, 184, 176], [118, 140, 134], [72, 92, 90]], water: [170, 200, 210] },
  { sky: [[250, 140, 70], [254, 214, 120]], sun: [255, 250, 220], hills: [[176, 96, 60], [118, 58, 46], [56, 30, 34]], water: [240, 160, 90] },
  { sky: [[18, 30, 64], [72, 104, 160]], sun: [236, 240, 255], hills: [[60, 76, 120], [36, 48, 86], [16, 22, 44]], water: [56, 80, 130] },
];

const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);
const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** 第 i 张图：RGB 像素 */
export function drawDemoWork(i) {
  const [w, h] = SIZES[i % SIZES.length];
  const r = seeded(0x9e3779b1 ^ Math.imul(i + 1, 2654435761));
  const pal = PALETTES[i % PALETTES.length];
  const sunX = w * (0.2 + 0.6 * r());
  const sunY = h * (0.18 + 0.22 * r());
  const sunR = Math.min(w, h) * (0.06 + 0.06 * r());
  const horizon = h * (0.55 + 0.12 * r());
  const lake = r() < 0.5;
  // 三层山：每层几道正弦叠起来，越近越低、越暗
  const ridges = [0, 1, 2].map((k) => {
    const base = horizon - h * (0.22 - k * 0.07) * (0.7 + 0.5 * r());
    const waves = Array.from({ length: 3 }, (_, j) => ({ a: h * (0.05 - k * 0.012) * (0.4 + r()) / (j + 1), f: (0.5 + 1.1 * r()) * (j + 1) / w, p: r() * 6.28 }));
    return (x) => base + waves.reduce((a, v) => a + v.a * Math.sin(v.f * x * 6.28 + v.p), 0) + (lake ? 0 : k * h * 0.08);
  });
  const px = Buffer.alloc(w * h * 3);
  const grain = seeded(i * 7919 + 17);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let c = mix(pal.sky[0], pal.sky[1], Math.min(1, y / horizon));
      const d = Math.hypot(x - sunX, y - sunY);
      const glow = Math.max(0, 1 - d / (sunR * 5));
      c = mix(c, pal.sun, glow * glow * 0.55);
      if (d < sunR) c = mix(c, pal.sun, Math.min(1, (sunR - d) / 1.5));
      for (let k = 0; k < 3; k++) {
        const top = ridges[k](x);
        if (y >= top) c = mix(pal.hills[k], pal.sky[1], Math.max(0, 0.18 - (y - top) / h) * (2 - k));
      }
      if (lake && y > horizon) {
        // 水面：倒映天空和太阳，越近越暗，横着有几道波纹
        const ry = 2 * horizon - y;
        let refl = mix(pal.sky[0], pal.sky[1], Math.min(1, Math.max(0, ry) / horizon));
        const dr = Math.hypot(x - sunX, ry - sunY);
        refl = mix(refl, pal.sun, Math.max(0, 1 - dr / (sunR * 4)) ** 2 * 0.6);
        const ripple = 0.5 + 0.5 * Math.sin(y * 0.9 + Math.sin(x * 0.05 + y * 0.2) * 2);
        c = mix(mix(refl, pal.water, 0.45), [0, 0, 0], 0.12 * ripple + 0.25 * ((y - horizon) / (h - horizon)));
      }
      // 暗角和颗粒，像照片
      const vx = (x / w - 0.5) * 2;
      const vy = (y / h - 0.5) * 2;
      const vig = 1 - 0.22 * (vx * vx + vy * vy);
      const n = (grain() - 0.5) * 6;
      const o = (y * w + x) * 3;
      px[o] = clamp(c[0] * vig + n);
      px[o + 1] = clamp(c[1] * vig + n);
      px[o + 2] = clamp(c[2] * vig + n);
    }
  }
  return { w, h, px };
}

// ---------- PNG（不靠第三方库：zlib 压，自己算 CRC） ----------
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
export function encodePng({ w, h, px }) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) px.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** 生成示例时：把每张图写进作品页的小图缓存（文件名照 works.mjs 的 cacheId 算；扩展名是 .jpg，内容是 PNG，浏览器认文件头） */
export function writeDemoWorkThumbs(dataDir) {
  const dir = path.join(dataDir, 'cache', 'works');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < DEMO_WORK_IMAGES; i++) {
    const url = demoWorkUrl(i);
    const id = crypto.createHash('sha256').update(`image\n${url}`).digest('hex').slice(0, 40);
    fs.writeFileSync(path.join(dir, `${id}.jpg`), encodePng(drawDemoWork(i)));
  }
  return DEMO_WORK_IMAGES;
}

// ---------- 作品行（和真的 recent_works 一样的列，shipany 模板：一行一个任务） ----------
const PROMPTS = {
  'restore-v2': ['Restore this faded 1960s lake photo, keep the film grain', 'Bring back the colors of grandpa\'s mountain trip photo', 'Fix the fading and dust on this old sunset print', 'Restore an old postcard of the valley, sharpen the hills'],
  colorize: ['Colorize this black and white landscape, warm evening light', 'Add natural colors to an old photo of the lake at dawn', 'Colorize my grandmother\'s travel photo, soft pastel sky', 'Colorize the 1950s hiking photo, keep it realistic'],
  'scratch-fix': ['Remove the scratches and the crease in the middle', 'Clean up the torn corner and the water stain', 'Remove dust spots from the scanned slide', 'Fix the cracks across the sky in this old print'],
  'upscale-4x': ['Upscale this small scan to print size', 'Make the old phone photo sharp enough to frame', 'Upscale 4x, keep the grain natural', 'Enlarge this thumbnail of the mountains for a poster'],
};
const RATIO = { '384x512': '3:4', '512x384': '4:3', '448x448': '1:1' };

/**
 * 修图站最近的任务，新的在前，个数和业务数据里每小时的“成功生成”“失败”一样（作品墙每天的数对得上）。
 * opts: { now, days, limit, before, model, status, models, fails, people, perHour, hash }：
 * perHour(day) 给 [[那个小时开始的毫秒, 成功几个, 失败几个]]，status 是 success / failed / all，fails 是 [[原因, 状态, 占比]]，
 * people(day) 给那天注册的人（拿名字和邮箱当作者），models 是 [[模型, 占比]]，hash 是 demo-stats 的同一个散列
 */
const pickFail = (fails, r) => {
  const total = fails.reduce((a, x) => a + x[2], 0);
  let acc = 0;
  return fails.find((x) => (acc += x[2] / total) > r) || fails.at(-1) || ['Upstream error', 'failed', 1];
};

export function demoWorkRows({ now, days, limit, before, model, status = 'success', models, fails = [], people, perHour, hash }) {
  const DAY = 86400_000;
  const T0 = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
  const cut = before ? before.split('|')[0] : null;
  const total = models.reduce((a, x) => a + x[1], 0);
  const out = [];
  for (let k = 0; k < days && out.length < limit; k++) {
    const day = new Date(T0 - k * DAY).toISOString().slice(0, 10);
    const list = [];
    for (const [start, ok, bad = 0] of perHour(day)) {
      for (let j = 0; j < ok + bad; j++) {
        const failed = j >= ok;
        if ((status === 'success' && failed) || (status === 'failed' && !failed)) continue;
        const t = start + (hash(day, start, j, 'wt') % 3600) * 1000;
        if (t > now) continue;
        const r = (hash(day, start, j, 'wm') % 10007) / 10007;
        let acc = 0;
        const m = (models.find((x) => (acc += x[1] / total) > r) || models.at(-1))[0];
        const fail = failed ? pickFail(fails, (hash(day, start, j, 'wf') % 10007) / 10007) : null;
        list.push({ t, m, fail });
      }
    }
    list.sort((a, b) => b.t - a.t);
    const ps = people(day);
    for (const [j, { t, m, fail }] of list.entries()) {
      const created = `${new Date(t).toISOString().slice(0, 19)}.000000`;
      if (cut && created >= cut) continue;
      if (model && m !== model) continue;
      const img = (k * 31 + j * 7) % DEMO_WORK_IMAGES;
      const [w, h] = SIZES[img % SIZES.length];
      const who = ps.length ? ps[hash(day, j, 'ww') % ps.length] : null;
      const id = `pf_${day.replace(/-/g, '')}_${String(j).padStart(4, '0')}`;
      const prompts = PROMPTS[m] || PROMPTS['restore-v2'];
      out.push({
        id,
        task_id: id,
        created_at: created,
        kind: 'image',
        model: m,
        prompt: prompts[hash(day, j, 'wp') % prompts.length],
        url: null,
        aspect_ratio: RATIO[`${w}x${h}`] || null,
        options: JSON.stringify({ output_format: 'png', strength: 0.6 }),
        info: fail ? JSON.stringify({ errorMessage: fail[0] }) : JSON.stringify({ images: [{ url: demoWorkUrl(img) }] }),
        result: JSON.stringify({ status: fail ? 'failed' : 'succeeded' }),
        extra: { user_name: who?.name || null, user_email: who?.email || null, provider: 'replicate', credits: fail ? 0 : 2, scene: m === 'colorize' ? 'colorize' : 'restore', status: fail ? fail[1] : 'success' },
      });
      if (out.length >= limit) break;
    }
  }
  return out;
}
