// 作品页 3D 的换格式（public/works3d.js）：STL、OBJ、3MF、zip 包 → GLB。页面脚本放进 vm 里跑，不碰 document
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import zlib from 'node:zlib';

const code = fs.readFileSync(new URL('../public/works3d.js', import.meta.url), 'utf8');
const ctx = { TextDecoder, TextEncoder, Blob, DecompressionStream, Response, URL, console };
vm.runInNewContext(`${code}\n;globalThis.__t = { w3dToGlb, w3dGlb, w3dStl, w3dObj, w3d3mf, w3dUnzip, w3dCanView, w3dFmt };`, ctx);
const { w3dToGlb, w3dGlb, w3dStl, w3dObj, w3d3mf, w3dUnzip, w3dCanView, w3dFmt } = ctx.__t;

/** 拆开 GLB：头、JSON、二进制块 */
function readGlb(ab) {
  const b = Buffer.from(ab);
  assert.equal(b.toString('ascii', 0, 4), 'glTF');
  assert.equal(b.readUInt32LE(4), 2);
  assert.equal(b.readUInt32LE(8), b.length);
  const jsonLen = b.readUInt32LE(12);
  assert.equal(jsonLen % 4, 0);
  assert.equal(b.readUInt32LE(16), 0x4e4f534a);
  const json = JSON.parse(b.toString('utf8', 20, 20 + jsonLen));
  const o = 20 + jsonLen;
  const binLen = b.readUInt32LE(o);
  assert.equal(b.readUInt32LE(o + 4), 0x004e4942);
  assert.equal(o + 8 + binLen, b.length);
  const bin = b.subarray(o + 8, o + 8 + binLen);
  const pos = Array.from(new Float32Array(bin.buffer.slice(bin.byteOffset, bin.byteOffset + json.bufferViews[0].byteLength)));
  const iv = json.bufferViews[1];
  const idx = iv ? Array.from(new Uint32Array(bin.buffer.slice(bin.byteOffset + iv.byteOffset, bin.byteOffset + iv.byteOffset + iv.byteLength))) : null;
  return { json, pos, idx };
}

/** 二进制 STL：tris 是 [[x,y,z]×3] */
function binStl(tris) {
  const b = Buffer.alloc(84 + tris.length * 50);
  b.write('binary stl', 0);
  b.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => t.flat().forEach((v, k) => b.writeFloatLE(v, 84 + i * 50 + 12 + k * 4)));
  return b;
}

/**
 * zip 包：files 是 [[名字, 内容, 压不压]]。zip64: true 照 demo3d 导出的 3MF 那样写：
 * 大小、位置都写成 0xffffffff，真值放额外字段，目录位置放 zip64 的结尾记录
 */
function zip(files, { zip64 = false } = {}) {
  const FF = 0xffffffff;
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, data, deflate] of files) {
    const n = Buffer.from(name);
    const raw = Buffer.from(data);
    const body = deflate ? zlib.deflateRawSync(raw) : raw;
    const x64 = (...vals) => {
      const b = Buffer.alloc(4 + vals.length * 8);
      b.writeUInt16LE(1, 0);
      b.writeUInt16LE(vals.length * 8, 2);
      vals.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), 4 + i * 8));
      return b;
    };
    const lx = zip64 ? x64(raw.length, body.length) : Buffer.alloc(0);
    const cx = zip64 ? x64(raw.length, body.length, offset) : Buffer.alloc(0);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(deflate ? 8 : 0, 8);
    lh.writeUInt32LE(zip64 ? FF : body.length, 18);
    lh.writeUInt32LE(zip64 ? FF : raw.length, 22);
    lh.writeUInt16LE(n.length, 26);
    lh.writeUInt16LE(lx.length, 28);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(deflate ? 8 : 0, 10);
    ch.writeUInt32LE(zip64 ? FF : body.length, 20);
    ch.writeUInt32LE(zip64 ? FF : raw.length, 24);
    ch.writeUInt16LE(n.length, 28);
    ch.writeUInt16LE(cx.length, 30);
    ch.writeUInt32LE(zip64 ? FF : offset, 42);
    locals.push(lh, n, lx, body);
    central.push(ch, n, cx);
    offset += 30 + n.length + lx.length + body.length;
  }
  const cd = Buffer.concat(central);
  const tail = [];
  if (zip64) {
    const rec = Buffer.alloc(56);
    rec.writeUInt32LE(0x06064b50, 0);
    rec.writeBigUInt64LE(44n, 4);
    rec.writeBigUInt64LE(BigInt(files.length), 24);
    rec.writeBigUInt64LE(BigInt(files.length), 32);
    rec.writeBigUInt64LE(BigInt(cd.length), 40);
    rec.writeBigUInt64LE(BigInt(offset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset + cd.length), 8);
    locator.writeUInt32LE(1, 16);
    tail.push(rec, locator);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(zip64 ? FF : offset, 16);
  return Buffer.concat([...locals, cd, ...tail, end]);
}
const ab = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);

const TRI = [[0, 0, 0], [1, 0, 0], [0, 1, 2]];
const OBJ = 'o box\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1 4/1\nf -4 -2 -1\n';

test('能看的格式：GLB、glTF、没扩展名直接看，STL、OBJ、3MF、zip 换了看，FBX 不行', () => {
  for (const f of ['glb', 'gltf', '', 'stl', 'obj', '3mf', 'zip']) assert.equal(w3dCanView({ type: 'model', format: f }), true, f);
  for (const f of ['fbx', 'usdz', 'ply']) assert.equal(w3dCanView({ type: 'model', format: f }), false, f);
  assert.equal(w3dCanView({ type: 'image', format: 'glb' }), false);
  assert.equal(w3dFmt({ format: 'stl' }), 'STL');
  assert.equal(w3dFmt({}), '3D');
});

test('二进制 STL → GLB：点数对，范围对，Z 朝上转成 Y 朝上', async () => {
  const { json, pos, idx } = readGlb(await w3dToGlb(ab(binStl([TRI, TRI])), 'stl'));
  assert.equal(json.accessors[0].count, 6);
  assert.deepEqual(json.accessors[0].min, [0, 0, 0]);
  assert.deepEqual(json.accessors[0].max, [1, 1, 2]);
  assert.deepEqual(json.nodes[0].rotation, [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
  assert.equal(idx, null);
  assert.equal(json.meshes[0].primitives[0].indices, undefined);
  assert.deepEqual(pos.slice(0, 9), TRI.flat());
});

test('文字版 STL 也认，开头写着 solid 的二进制 STL 照样按二进制读', async () => {
  const ascii = `solid t\nfacet normal 0 0 1\nouter loop\n${TRI.map((v) => `vertex ${v.join(' ')}`).join('\n')}\nendloop\nendfacet\nendsolid t\n`;
  assert.deepEqual(Array.from(w3dStl(new Uint8Array(Buffer.from(ascii))).pos), TRI.flat());
  const b = binStl([TRI]);
  b.write('solid exported by tool', 0);
  assert.deepEqual(Array.from(w3dStl(new Uint8Array(b)).pos), TRI.flat());
  assert.throws(() => w3dStl(new Uint8Array(Buffer.from('solid empty\nendsolid\n'))), /没有三角面/);
});

test('OBJ：多边形拆成三角，负数下标从后往前数，贴图坐标不管，不转方向', async () => {
  const { idx } = w3dObj(OBJ);
  assert.deepEqual(Array.from(idx), [0, 1, 2, 0, 2, 3, 0, 2, 3]);
  const g = readGlb(await w3dToGlb(ab(Buffer.from(OBJ)), 'obj'));
  assert.equal(g.json.accessors[0].count, 4);
  assert.equal(g.json.accessors[1].count, 9);
  assert.deepEqual(g.idx, [0, 1, 2, 0, 2, 3, 0, 2, 3]);
  assert.equal(g.json.nodes[0].rotation, undefined);
  assert.throws(() => w3dObj('v 0 0 0\n'), /没有面/);
});

test('3MF：几个 mesh 并起来，后面的下标加上前面的点数，越界的三角不要', () => {
  const xml = `<?xml version="1.0"?><model xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
    <object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
      <triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="0" v2="1" v3="9"/></triangles></mesh></object>
    <object id="2"><m:mesh><m:vertices><m:vertex x="5" y="5" z="5" /><m:vertex x="6" y="5" z="5"/><m:vertex x="5" y="6" z="5"/></m:vertices>
      <m:triangles><m:triangle v1="0" v2="1" v3="2"/></m:triangles></m:mesh></object>
  </resources></model>`;
  const r = w3d3mf(xml);
  assert.equal(r.pos.length, 18);
  assert.deepEqual(Array.from(r.idx), [0, 1, 2, 3, 4, 5]);
});

test('zip 包：GLB 优先，其次 OBJ；deflate 压过的能解；__MACOSX 里的不算', async () => {
  const glb = Buffer.from(w3dGlb({ pos: new Float32Array(TRI.flat()), idx: null }));
  const files = [['__MACOSX/._m.glb', 'junk', false], ['m.obj', OBJ, true], ['tex.png', 'png', false]];
  let g = readGlb(await w3dToGlb(ab(zip(files)), 'zip'));
  assert.equal(g.json.accessors[0].count, 4); // 挑了 OBJ
  g = readGlb(await w3dToGlb(ab(zip([...files, ['out/m.glb', glb, true]])), 'zip'));
  assert.equal(g.json.accessors[0].count, 3); // 挑了 GLB，原样
  assert.equal(w3dUnzip(new Uint8Array(zip(files))).length, 3);
  await assert.rejects(w3dToGlb(ab(zip([['a.txt', 'x', false]])), 'zip'), /没有认得出的模型/);
});

test('3MF 本身就是 zip：读 3D/3dmodel.model，Z 朝上', async () => {
  const model = '<model><resources><object><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="0" z="1"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources></model>';
  const pkg = zip([['[Content_Types].xml', '<Types/>', false], ['_rels/.rels', '<Relationships/>', false], ['3D/3dmodel.model', model, true]]);
  const g = readGlb(await w3dToGlb(ab(pkg), '3mf'));
  assert.equal(g.json.accessors[0].count, 3);
  assert.deepEqual(g.json.accessors[0].max, [1, 0, 1]);
  assert.ok(g.json.nodes[0].rotation);
  // demo3d 导出的 3MF 是 zip64 写法：目录位置在 zip64 结尾记录里，大小、位置在额外字段里
  const files = [['3D/3dmodel.model', model, true], ['[Content_Types].xml', '<Types/>', true], ['_rels/.rels', '<Relationships/>', true]];
  const big = zip(files, { zip64: true });
  assert.deepEqual(Array.from(w3dUnzip(new Uint8Array(big)), (f) => f.name), files.map(([n]) => n)); // vm 里的数组，先换成这边的
  assert.equal(readGlb(await w3dToGlb(ab(big), '3mf')).json.accessors[0].count, 3);
});

test('GLB 原样返回；认不出的格式报错；坏 zip 报错', async () => {
  const glb = w3dGlb({ pos: new Float32Array(TRI.flat()), idx: null });
  assert.equal(await w3dToGlb(glb, 'glb'), glb);
  await assert.rejects(w3dToGlb(ab(Buffer.from('Kaydara FBX Binary')), 'fbx'), /认不出/);
  const broken = Buffer.from('PK\u0003\u0004 not really a zip');
  await assert.rejects(w3dToGlb(ab(broken), 'zip'), /zip 包坏了/);
  // 有 NaN 的点按 0 算，范围里不出现 NaN（不然 glTF 校验不过）
  const g = readGlb(w3dGlb({ pos: new Float32Array([NaN, 0, 0, 1, 1, 1, 0, 1, 0]), idx: null }));
  assert.deepEqual(g.json.accessors[0].min, [0, 0, 0]);
});
