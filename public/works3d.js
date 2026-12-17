/* 作品页的 3D：
   1. 看大图时转着看模型：<model-viewer>（public/vendor/model-viewer.min.js，Google 的开源组件，里面带了 three.js），用到时才载入
   2. 卡片的封面：模型商给的预览图会过期，转格式、绑骨骼检查这类任务压根没有预览图。这种时候在本机把模型画一张
      （白底 16:9，和模型商的预览图一个样），传给 /api/works/poster 存起来，之后卡片直接用。一次只画一个
   3. STL、3MF、OBJ（含 zip 包）<model-viewer> 不认：下载下来在页面里换成 GLB（只有形状，没有贴图和颜色）。FBX、USDZ 只能下载
   模型文件和别的图一样，经本机转一道（/api/works/media），页面不直接连外部。
   依赖 app.js（$、esc、api）；works.js 用这里的 w3dCanView、w3dPoster、w3dStage、w3dMount、w3dSideNote。
   顶层不碰 document，换格式的几个函数在 test/works3d.test.mjs 里用 Node 跑。 */
'use strict';

// <model-viewer> 能看的：GLB、glTF 直接看；STL、OBJ、3MF、zip 包先换成 GLB；没有扩展名的当 GLB 试
const W3D_DIRECT = new Set(['glb', 'gltf', '']);
const W3D_CONVERT = new Set(['stl', 'obj', '3mf', 'zip']);
const w3dCanView = (m) => m?.type === 'model' && (W3D_DIRECT.has(m.format || '') || W3D_CONVERT.has(m.format));
const w3dFmt = (m) => (m?.format ? m.format.toUpperCase() : '3D');

// ---------- 载入查看器 ----------

let w3dLib = null;
function w3dLoad() {
  w3dLib ||= import('/vendor/model-viewer.min.js')
    .then(() => customElements.whenDefined('model-viewer'))
    .then((MV) => {
      // 不许它卡的时候自动降清晰度：降了以后 toBlob 按新比例去截上一帧，截出来是放大的左上角（画封面时遇到过）
      MV.minimumRenderScale = 1;
    })
    .catch((e) => {
      w3dLib = null;
      throw new Error(`3D 查看器载入不了：${e.message}`);
    });
  return w3dLib;
}

// ---------- 换成 GLB ----------

const W3D_FF = 0xffffffff;
const w3dU64 = (dv, at) => (at + 8 <= dv.byteLength ? Number(dv.getBigUint64(at, true)) : -1);
/**
 * zip 包的目录：[{ name, method, raw }]，raw 是还没解压的数据。
 * 认 zip64：demo3d 导出的 3MF 就是，目录的位置写在 zip64 的结尾记录里，每个文件的大小、位置写在额外字段（0x0001）里
 */
function w3dUnzip(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let end = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('zip 包坏了');
  let count = dv.getUint16(end + 10, true);
  let p = dv.getUint32(end + 16, true);
  const loc = end - 20;
  if ((p === W3D_FF || count === 0xffff) && loc >= 0 && dv.getUint32(loc, true) === 0x07064b50) {
    const rec = w3dU64(dv, loc + 8);
    if (rec >= 0 && rec + 56 <= u8.length && dv.getUint32(rec, true) === 0x06064b50) {
      count = w3dU64(dv, rec + 32);
      p = w3dU64(dv, rec + 48);
    }
  }
  const dec = new TextDecoder();
  const out = [];
  for (let i = 0; i < count && p >= 0 && p + 46 <= u8.length; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    let size = dv.getUint32(p + 20, true);
    const full = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    let local = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    // zip64 的额外字段：只放主记录里写成 0xffffffff 的几项，按 原大小、压缩后大小、位置 的顺序
    if (size === W3D_FF || full === W3D_FF || local === W3D_FF) {
      for (let x = p + 46 + nameLen, xEnd = Math.min(u8.length, x + extraLen); x + 4 <= xEnd; x += 4 + dv.getUint16(x + 2, true)) {
        if (dv.getUint16(x, true) !== 1) continue;
        let q = x + 4;
        const next = () => ((q += 8), w3dU64(dv, q - 8));
        if (full === W3D_FF) next();
        if (size === W3D_FF) size = next();
        if (local === W3D_FF) local = next();
        break;
      }
    }
    p += 46 + nameLen + extraLen + dv.getUint16(p + 32, true);
    if (size < 0 || local < 0) continue;
    if (local + 30 > u8.length || dv.getUint32(local, true) !== 0x04034b50) continue;
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    out.push({ name, method, raw: u8.subarray(start, Math.min(u8.length, start + size)) });
  }
  return out;
}

/** 解压一个文件：只认不压缩（0）和 deflate（8），用浏览器自带的 DecompressionStream */
async function w3dInflate(entry) {
  if (entry.method === 0) return entry.raw;
  if (entry.method !== 8) throw new Error('zip 包的压缩方式认不出');
  const stream = new Blob([entry.raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** STL：二进制（80 字节头 + 三角数 + 每个 50 字节）或文字版。返回不带索引的顶点 */
function w3dStl(u8) {
  const head = new TextDecoder().decode(u8.subarray(0, Math.min(u8.length, 1024)));
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const n = u8.length >= 84 ? dv.getUint32(80, true) : 0;
  const binary = n > 0 && 84 + n * 50 <= u8.length && !(/^\s*solid\b/.test(head) && /\bfacet\b/.test(head));
  if (binary) {
    const pos = new Float32Array(n * 9);
    for (let i = 0; i < n; i++) {
      const o = 84 + i * 50 + 12; // 跳过法线
      for (let k = 0; k < 9; k++) pos[i * 9 + k] = dv.getFloat32(o + k * 4, true);
    }
    return { pos, idx: null };
  }
  const nums = [];
  for (const m of new TextDecoder().decode(u8).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) nums.push(+m[1], +m[2], +m[3]);
  if (!nums.length) throw new Error('STL 里没有三角面');
  return { pos: new Float32Array(nums), idx: null };
}

/** OBJ：只读顶点（v）和面（f，多边形拆成三角），不管贴图、法线和材质 */
function w3dObj(text) {
  const v = [];
  const idx = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('v ')) {
      const p = line.split(/\s+/);
      v.push(+p[1] || 0, +p[2] || 0, +p[3] || 0);
    } else if (line.startsWith('f ')) {
      const n = v.length / 3;
      const f = line.split(/\s+/).slice(1).map((s) => {
        const i = parseInt(s, 10);
        return i < 0 ? n + i : i - 1;
      });
      for (let k = 1; k + 1 < f.length; k++) {
        const t = [f[0], f[k], f[k + 1]];
        if (t.every((i) => i >= 0 && i < n)) idx.push(...t);
      }
    }
  }
  if (!idx.length) throw new Error('OBJ 里没有面');
  return { pos: new Float32Array(v), idx: new Uint32Array(idx) };
}

const w3dXmlAttrs = (s) => Object.fromEntries([...s.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)].map(([, k, x]) => [k, x]));
/** 3MF 里的 3dmodel.model（XML）：每个 <mesh> 的点从 0 编号，并起来时加上前面的点数 */
function w3d3mf(xml) {
  const v = [];
  const idx = [];
  for (const [, body] of xml.matchAll(/<(?:\w+:)?mesh\b[^>]*>([\s\S]*?)<\/(?:\w+:)?mesh>/g)) {
    const base = v.length / 3;
    for (const [, a] of body.matchAll(/<(?:\w+:)?vertex\b([^>]*)>/g)) {
      const p = w3dXmlAttrs(a);
      v.push(+p.x || 0, +p.y || 0, +p.z || 0);
    }
    const n = v.length / 3;
    for (const [, a] of body.matchAll(/<(?:\w+:)?triangle\b([^>]*)>/g)) {
      const p = w3dXmlAttrs(a);
      const t = [p.v1, p.v2, p.v3].map((x) => base + parseInt(x, 10));
      if (t.every((i) => i >= base && i < n)) idx.push(...t);
    }
  }
  if (!idx.length) throw new Error('3MF 里没有面');
  return { pos: new Float32Array(v), idx: new Uint32Array(idx) };
}

/**
 * 顶点（和索引）→ GLB。灰色、不反光、两面都画；没有法线，three.js 会按平面着色。
 * zUp：STL、3MF 按 3D 打印的习惯 Z 朝上，glTF 是 Y 朝上，节点上转 -90°
 */
function w3dGlb({ pos, idx }, { zUp = false } = {}) {
  const n = pos.length / 3;
  if (!n) throw new Error('模型里没有面');
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i++) {
    if (!Number.isFinite(pos[i])) pos[i] = 0;
    const k = i % 3;
    if (pos[i] < min[k]) min[k] = pos[i];
    if (pos[i] > max[k]) max[k] = pos[i];
  }
  const posLen = pos.byteLength;
  const binLen = posLen + (idx ? idx.byteLength : 0);
  const gltf = {
    asset: { version: '2.0', generator: 'jot works3d' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, ...(zUp ? { rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] } : {}) }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, ...(idx ? { indices: 1 } : {}), material: 0 }] }],
    // 中灰偏冷：太浅在白底上看不出轮廓
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.42, 0.44, 0.49, 1], metallicFactor: 0, roughnessFactor: 0.55 }, doubleSided: true }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: n, type: 'VEC3', min, max },
      ...(idx ? [{ bufferView: 1, componentType: 5125, count: idx.length, type: 'SCALAR' }] : []),
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posLen, target: 34962 },
      ...(idx ? [{ buffer: 0, byteOffset: posLen, byteLength: idx.byteLength, target: 34963 }] : []),
    ],
    buffers: [{ byteLength: binLen }],
  };
  const json = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonLen = Math.ceil(json.length / 4) * 4;
  const total = 12 + 8 + jsonLen + 8 + binLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // glTF
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // JSON
  out.set(json, 20);
  out.fill(0x20, 20 + json.length, 20 + jsonLen);
  const o = 20 + jsonLen;
  dv.setUint32(o, binLen, true);
  dv.setUint32(o + 4, 0x004e4942, true); // BIN
  out.set(new Uint8Array(pos.buffer, pos.byteOffset, posLen), o + 8);
  if (idx) out.set(new Uint8Array(idx.buffer, idx.byteOffset, idx.byteLength), o + 8 + posLen);
  return out.buffer;
}

const w3dIsZip = (u8) => u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 3 && u8[3] === 4;
const w3dIsGlb = (u8) => u8[0] === 0x67 && u8[1] === 0x6c && u8[2] === 0x54 && u8[3] === 0x46;
// zip 包里挑哪个：GLB 最好，其次 OBJ、STL，3MF 的主模型在 3D/3dmodel.model
const W3D_ZIP_PICK = [/\.glb$/i, /\.obj$/i, /\.stl$/i, /(^|\/)3dmodel\.model$/i, /\.model$/i];

/** 模型文件（ArrayBuffer）→ GLB（ArrayBuffer）。format 是文件扩展名，认不出时看文件头 */
async function w3dToGlb(buf, format = '') {
  const u8 = new Uint8Array(buf);
  if (w3dIsGlb(u8)) return buf;
  if (w3dIsZip(u8)) {
    const files = w3dUnzip(u8);
    const pick = W3D_ZIP_PICK.map((re) => files.find((f) => re.test(f.name) && !/(^|\/)__MACOSX\//.test(f.name))).find(Boolean);
    if (!pick) throw new Error('包里没有认得出的模型（GLB、OBJ、STL、3MF）');
    const data = await w3dInflate(pick);
    const ext = pick.name.toLowerCase().endsWith('.model') ? '3mf-model' : pick.name.split('.').pop().toLowerCase();
    return w3dToGlb(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), ext);
  }
  if (format === '3mf-model') return w3dGlb(w3d3mf(new TextDecoder().decode(u8)), { zUp: true });
  if (format === 'obj') return w3dGlb(w3dObj(new TextDecoder().decode(u8)));
  if (format === 'stl') return w3dGlb(w3dStl(u8), { zUp: true });
  throw new Error(`认不出这个模型文件（${format || '没有扩展名'}）`);
}

// 换好的 GLB 是 blob: 地址，留最近 4 个
const W3D_BLOBS = new Map(); // 模型 src -> Promise<地址>
/** 给 <model-viewer> 的地址：GLB、glTF 原样，别的下载下来换成 GLB */
function w3dSrc(m) {
  if (W3D_DIRECT.has(m.format || '')) return Promise.resolve(m.src);
  if (!W3D_BLOBS.has(m.src)) {
    const job = (async () => {
      const r = await fetch(m.src);
      if (!r.ok) throw new Error(r.status === 404 ? '文件不在了，多半是临时地址过期' : `读不到（${r.status}）`);
      const glb = await w3dToGlb(await r.arrayBuffer(), m.format);
      return URL.createObjectURL(new Blob([glb], { type: 'model/gltf-binary' }));
    })();
    W3D_BLOBS.set(m.src, job);
    job.catch(() => W3D_BLOBS.delete(m.src));
    while (W3D_BLOBS.size > 4) {
      const [k, old] = W3D_BLOBS.entries().next().value;
      W3D_BLOBS.delete(k);
      old.then((u) => setTimeout(() => URL.revokeObjectURL(u), 60_000), () => {});
    }
  }
  return W3D_BLOBS.get(m.src);
}

const w3dFrames = (n) => new Promise((resolve) => {
  const step = () => (n-- <= 0 ? resolve() : requestAnimationFrame(step));
  step();
});
function w3dSet(el, attrs) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) el.removeAttribute(k);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  return el;
}

// ---------- 卡片的封面：在本机画一张 ----------

const W3D_POSTER = { w: 960, h: 540 };
const W3D_POSTERS = new Map(); // 模型 src -> Promise<画好没有>
let w3dQueue = Promise.resolve();

/** 排队画一张预览图存到本机。同一个模型只画一次，画不成的这次打开页面不再试 */
function w3dPoster(m) {
  if (!W3D_POSTERS.has(m.src)) {
    const job = w3dQueue.then(() => w3dRender(m));
    w3dQueue = job.catch(() => {});
    W3D_POSTERS.set(m.src, job.then(() => true, (e) => {
      console.warn('3D 预览图没画成：', m.name || m.src, e?.message || e);
      return false;
    }));
  }
  return W3D_POSTERS.get(m.src);
}

/**
 * 画一张：放一个看不见的 <model-viewer>（不透明度 0，仍在窗口里，它才肯画），载入后截图，铺白底存成 JPEG。
 * 镜头稍微侧一点（-30°），比正对着更看得出是立体的
 */
async function w3dRender(m) {
  await w3dLoad();
  const url = await w3dSrc(m);
  let stage = document.querySelector('.w3d-off');
  if (!stage) {
    stage = w3dSet(document.createElement('div'), { class: 'w3d-off', 'aria-hidden': 'true' });
    document.body.append(stage);
  }
  const mv = w3dSet(document.createElement('model-viewer'), {
    'environment-image': 'neutral', 'interaction-prompt': 'none', 'camera-orbit': '-30deg 75deg auto', loading: 'eager', reveal: 'auto',
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('两分钟还没载入完')), 120_000);
      mv.addEventListener('load', () => (clearTimeout(timer), resolve()), { once: true });
      mv.addEventListener('error', (e) => (clearTimeout(timer), reject(new Error(e.detail?.sourceError?.message || '载入失败'))), { once: true });
      mv.src = url;
      stage.append(mv);
    });
    await w3dFrames(3);
    const shot = await createImageBitmap(await mv.toBlob({ mimeType: 'image/png' }));
    const c = w3dSet(document.createElement('canvas'), { width: W3D_POSTER.w, height: W3D_POSTER.h });
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(shot, 0, 0, c.width, c.height);
    shot.close?.();
    // 一片白：模型没画出来（比如看不见的面、尺寸为 0），不存
    const px = g.getImageData(0, 0, c.width, c.height).data;
    let ink = 0;
    for (let i = 0; i < px.length; i += 16) if (px[i] < 240 || px[i + 1] < 240 || px[i + 2] < 240) ink++;
    if (ink < 50) throw new Error('画出来是空的');
    const t = new URLSearchParams(m.src.split('?')[1] || '').get('t');
    await api(`/api/works/poster?t=${encodeURIComponent(t)}`, { method: 'POST', body: { image: c.toDataURL('image/jpeg', 0.86) } });
  } finally {
    mv.remove();
  }
}

// ---------- 大图里转着看 ----------

const W3D_ROTATE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>';
const W3D_HOME = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>';
const W3D_BG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/></svg>';
const W3D_ANIM = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14l11-7z"/></svg>';
// 浅底、深底记在本机：看深色模型换浅底，看白模型换深底
const w3dDark = () => {
  try {
    return localStorage.getItem('jot.works3d.bg') === 'dark';
  } catch {
    return false;
  }
};

/** 大图里放模型的那一块：先放封面（有的话）和载入进度，w3dMount 再把查看器放进去 */
function w3dStage(w, m) {
  const cover = w.media.find((x) => x.type === 'image' && x.role === 'preview') || m;
  const poster = cover?.thumb ? `<img class="w3d-poster" src="${esc(cover.thumb)}" alt="">` : '';
  return `<div class="w3d${w3dDark() ? ' dark' : ''}" data-w3d>
    ${poster}
    <div class="w3d-load"><span data-w3d-msg>正在载入 3D 查看器…</span><i class="w3d-bar"><b data-w3d-bar></b></i></div>
    <div class="w3d-tools" hidden>
      <button data-w3d-rotate aria-pressed="true" title="自动转">${W3D_ROTATE}<span>自动转</span></button>
      <button data-w3d-home title="回到开始的角度">${W3D_HOME}<span>回正</span></button>
      <button data-w3d-bg title="换浅底 / 深底">${W3D_BG}<span>底色</span></button>
      <button data-w3d-anim aria-pressed="true" title="播放 / 停下模型里的动画" hidden>${W3D_ANIM}<span>动画</span></button>
    </div>
    <p class="w3d-hint" hidden>拖动转 · 滚轮缩放 · 右键拖动平移</p>
  </div>`;
}

/** 把查看器放进 w3dStage 那一块。翻得快时（box 已经不在页面上）中途停下 */
async function w3dMount(box, m) {
  if (!box) return;
  const msg = (s, bad = false) => {
    const el = box.querySelector('[data-w3d-msg]');
    if (el) el.textContent = s;
    box.classList.toggle('bad', bad);
  };
  box.querySelector('.w3d-poster')?.addEventListener('error', (ev) => ev.target.remove());
  let mv;
  try {
    await w3dLoad();
    if (!box.isConnected) return;
    if (!W3D_DIRECT.has(m.format || '')) msg(`正在把 ${w3dFmt(m)} 换成能看的格式…`);
    const url = await w3dSrc(m);
    if (!box.isConnected) return;
    msg('正在载入模型…');
    mv = w3dSet(document.createElement('model-viewer'), {
      class: 'w3d-mv', 'camera-controls': true, 'auto-rotate': true, 'auto-rotate-delay': 0, 'rotation-per-second': '24deg', autoplay: true,
      'environment-image': 'neutral', 'shadow-intensity': '0.7', 'interaction-prompt': 'none', 'touch-action': 'pan-y',
      loading: 'eager', reveal: 'auto', alt: `3D 模型 ${m.name || ''}`,
    });
    const bar = box.querySelector('[data-w3d-bar]');
    mv.addEventListener('progress', (ev) => {
      const p = Math.round((ev.detail?.totalProgress || 0) * 100);
      if (bar) bar.style.width = `${p}%`;
      if (p < 100) msg(`正在载入模型 ${p}%`);
    });
    mv.addEventListener('load', () => {
      box.classList.add('ready');
      box.querySelector('.w3d-tools').hidden = false;
      box.querySelector('.w3d-hint').hidden = false;
      if (mv.availableAnimations?.length) box.querySelector('[data-w3d-anim]').hidden = false;
    });
    mv.addEventListener('error', () => msg('模型打不开：文件可能过期了，或者格式不对。可以点右边“下载”用别的软件看', true));
    mv.src = url;
    box.prepend(mv);
    box.addEventListener('click', (ev) => {
      const t = ev.target.closest('button');
      if (!t) return;
      if ('w3dRotate' in t.dataset) {
        mv.autoRotate = !mv.autoRotate;
        t.setAttribute('aria-pressed', String(mv.autoRotate));
      } else if ('w3dHome' in t.dataset) {
        mv.cameraOrbit = 'auto auto auto';
        mv.cameraTarget = 'auto auto auto';
        mv.fieldOfView = 'auto';
        mv.resetTurntableRotation?.();
      } else if ('w3dBg' in t.dataset) {
        const dark = box.classList.toggle('dark');
        try {
          localStorage.setItem('jot.works3d.bg', dark ? 'dark' : 'light');
        } catch {}
      } else if ('w3dAnim' in t.dataset) {
        if (mv.paused) mv.play();
        else mv.pause();
        t.setAttribute('aria-pressed', String(!mv.paused));
      }
    });
  } catch (e) {
    if (box.isConnected) msg(`看不了：${e.message}`, true);
    mv?.remove();
  }
}

/** 大图右栏里关于这个模型文件的一句话 */
function w3dSideNote(m) {
  if (m?.type !== 'model') return '';
  const what = m.role === 'input' ? '这是拿来处理的源模型，不是这次的结果。' : '';
  const file = `${w3dFmt(m)} 文件${m.name ? ` ${m.name}` : ''}`;
  const how = !w3dCanView(m) ? '这里转不了这种格式，点“下载”用 Blender 之类的软件打开。'
    : W3D_CONVERT.has(m.format) ? '是在页面里换成 GLB 看的，只有形状，没有贴图和颜色。' : '';
  return `<p class="pj-note">${what}${esc(file)}${how ? `：${how}` : '。'}</p>`;
}
