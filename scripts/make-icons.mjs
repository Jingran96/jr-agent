#!/usr/bin/env node
// 生成“添加到桌面 / 主屏幕”用的图标（public/icons/*.png）。零依赖：照侧栏那个“井”字标记逐像素画，每像素 4×4 采样抗锯齿。
// 改了颜色或形状再跑一次：node scripts/make-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
const BG = [0x1f, 0x1d, 0x1b];
const INK = [0xf0, 0xed, 0xe7];
const AMBER = [0xf2, 0xb6, 0x61];

// 标记按 32×32 的格子画（和 index.html 里的 favicon 一样）
const LINES = [[12, 6, 12, 26], [20, 6, 20, 26], [6, 12, 26, 12], [6, 20, 26, 20]];
const STROKE = 1.6;

function segDist(px, py, [x1, y1, x2, y2]) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
function inRoundRect(px, py, x, y, w, h, r) {
  const cx = Math.max(x + r, Math.min(px, x + w - r));
  const cy = Math.max(y + r, Math.min(py, y + h - r));
  return Math.hypot(px - cx, py - cy) <= r;
}

/** 在 32 格坐标里取一点的颜色：[r,g,b,a]；rounded=false 时背景铺满（maskable、苹果图标） */
function sample(u, v, rounded) {
  if (rounded && !inRoundRect(u, v, 0, 0, 32, 32, 7)) return [0, 0, 0, 0];
  if (inRoundRect(u, v, 14, 14, 4, 4, 1)) return [...AMBER, 255];
  if (LINES.some((l) => segDist(u, v, l) <= STROKE / 2)) return [...INK, 255];
  return [...BG, 255];
}

function draw(size, { rounded = true, scale = 1 } = {}) {
  const px = Buffer.alloc(size * size * 4);
  const N = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0, 0];
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          // scale < 1：标记往中间缩，背景照样铺满（maskable 的安全区）
          let u = ((x + (sx + 0.5) / N) / size) * 32;
          let v = ((y + (sy + 0.5) / N) / size) * 32;
          u = 16 + (u - 16) / scale;
          v = 16 + (v - 16) / scale;
          const c = rounded || (u >= 0 && u <= 32 && v >= 0 && v <= 32) ? sample(u, v, rounded) : [...BG, 255];
          acc[0] += c[0] * c[3];
          acc[1] += c[1] * c[3];
          acc[2] += c[2] * c[3];
          acc[3] += c[3];
        }
      }
      const i = (y * size + x) * 4;
      const a = acc[3] / (N * N);
      px[i] = acc[3] ? Math.round(acc[0] / acc[3]) : 0;
      px[i + 1] = acc[3] ? Math.round(acc[1] / acc[3]) : 0;
      px[i + 2] = acc[3] ? Math.round(acc[2] / acc[3]) : 0;
      px[i + 3] = Math.round(a);
    }
  }
  return png(size, size, px);
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

fs.mkdirSync(OUT, { recursive: true });
const files = {
  'icon-192.png': draw(192),
  'icon-512.png': draw(512),
  'maskable-512.png': draw(512, { rounded: false, scale: 0.8 }),
  'apple-touch-icon.png': draw(180, { rounded: false, scale: 0.86 }),
  'favicon-32.png': draw(32),
};
for (const [name, buf] of Object.entries(files)) fs.writeFileSync(path.join(OUT, name), buf);
console.log(`写好了 ${Object.keys(files).length} 个图标：${OUT}`);
