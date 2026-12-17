// 作品页（src/works.mjs、sites.mjs 的 siteWorks）：从任务结果里挑地址、并任务、签名、转发前的检查、总览和单站。
// 全用临时目录里的假脚本（JOT_SITE_STATS），不连真实数据库，也不联网。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import zlib from 'node:zlib';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jot-works-')));
const FAKE = path.join(tmp, 'site-stats.mjs');
const CALLS = path.join(tmp, 'calls.log');

// 假脚本：shop 是 mksaas（一行一张图），blog 是 shipany（一行一个任务），bare 没装作品函数
fs.writeFileSync(FAKE, `
import fs from 'node:fs';
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(CALLS)}, argv.join(' ') + '\\n');
const opt = (k) => (argv.includes('--' + k) ? argv[argv.indexOf('--' + k) + 1] : undefined);
if (argv.includes('--list')) { console.log('shop\\tdb\\nblog\\tdb\\nbare\\tdb\\nquiet\\tdb'); process.exit(0); }
const site = opt('site'), metric = opt('metric'), limit = Number(opt('limit'));
const out = { site, metric, days: Number(opt('days')), timezone: 'UTC', total: null };
if (metric === 'usage') {
  out.rows = site === 'shop' && out.days === 1 && process.env.FAKE_TODAY === '1' ? [{ kind: 'image', model: 'pro', tasks: 2 }]
    : site === 'blog'
    ? [{ kind: 'video', model: 'wan', tasks: 6 }, { kind: 'image', model: 'flux', tasks: 4 }]
    : [{ kind: 'image', model: 'pro', tasks: 9 }, { kind: 'video', model: 'veo', tasks: 1 }];
} else if (metric === 'health') {
  // 按天按模型的任务成败；blog 这段时间一个任务都没有
  if (site === 'bare') { console.error('没有任务统计函数'); process.exit(1); }
  out.rows = site === 'shop'
    ? [{ day: '2026-11-25', model: 'pro', completed: 8, failed: 2, pending: 1, excluded: 5 }, { day: '2026-11-26', model: 'veo', completed: '1', failed: 0, pending: 0, excluded: 0 }]
    : [];
} else if (metric === 'fails') {
  if (site === 'bare') { console.error('没有 fail_reasons'); process.exit(1); }
  out.rows = site === 'shop' ? [
    { reason: 'Content safety blocked this request', status: 'failed', model: 'pro', tasks: 2, excluded: 0 },
    { reason: 'Polling timeout', status: 'failed', model: 'pro', tasks: 0, excluded: 5 },
  ] : [];
} else if (metric === 'hourly') {
  // 每小时一行（UTC 整点），没量的小时也有一行
  out.rows = [{ hour: '2026-10-26T00:00', generations: 0 }, { hour: '2026-11-25T09:00', generations: 2 }, { hour: '2026-11-25T10:00', generations: 1 }];
} else if (metric === 'works' && site === 'bare') {
  console.error('查询失败（42883）：function stats.recent_works(integer, integer, timestamp without time zone, text, text, text) does not exist');
  process.exit(1);
} else if (metric === 'works' && site === 'shop' && opt('status') === 'all') {
  console.error('查询失败（42883）：function stats.recent_tasks does not exist');
  process.exit(1);
} else if (metric === 'works' && opt('user')) {
  // 只看某个用户：脚本自己往前翻，给接着翻的位置（第二次就翻完了）
  out.rows = site === 'blog' && opt('user') === 'ann@example.com' ? [
    { id: 'k2', task_id: 'k2', created_at: '2026-11-25T11:00:00.5', kind: 'video', model: 'wan', prompt: 'waves', url: null, aspect_ratio: null,
      info: JSON.stringify({ videos: [{ videoUrl: 'https://r2.example.com/w.mp4' }] }), result: null, options: null,
      extra: { user_name: 'Ann', user_email: 'ann@example.com', user_image: null } },
  ] : [];
  Object.assign(out, { next: opt('before') ? null : '2026-11-24T08:00:00.000001|g9', pages: 2 });
} else if (metric === 'works' && site === 'shop') {
  // 任务 t1 出了 2 张图，t2 一个视频；第二页（--before 上一页的最后一行）只有更早的 t0；按天看的第一页（id 是 ~）还是从头给
  out.rows = opt('before') && !opt('before').endsWith('|~')
    ? [{ id: 'g0', task_id: 't0', created_at: '2026-11-24T08:00:00.000001', kind: 'image', model: 'pro', prompt: 'old', url: 'https://cdn.example.com/a/0.png', aspect_ratio: '1:1' }]
    : [
      { id: 'g3', task_id: 't2', created_at: '2026-11-25T10:00:00.123456', kind: 'video', model: 'veo', prompt: 'a cat', url: 'https://cdn.example.com/v/2.mp4', aspect_ratio: '16:9' },
      { id: 'g2', task_id: 't1', created_at: '2026-11-25T09:00:00.000002', kind: 'image', model: 'pro', prompt: 'a dog', url: 'https://cdn.example.com/a/1b.png', aspect_ratio: '1:1' },
      { id: 'g1', task_id: 't1', created_at: '2026-11-25T09:00:00.000001', kind: 'image', model: 'pro', prompt: 'a dog', url: 'https://cdn.example.com/a/1a.png', aspect_ratio: '1:1' },
    ].slice(0, limit);
} else if (metric === 'works' && site === 'blog' && opt('status') === 'all' && process.env.FAKE_WORK_STREAK) {
  const count = Number(process.env.FAKE_WORK_STREAK);
  const states = ['success', ...Array(count).fill('failed'), 'canceled', 'failed', 'failed', 'pending', ...Array(6).fill('success')];
  const rows = states.map((status, i) => ({
    id: 'run-' + i, task_id: 'run-' + i, created_at: new Date(Date.UTC(2026, 10, 25, 12, 0, -i)).toISOString().slice(0, -1),
    kind: 'image', url: status === 'success' ? 'https://cdn.example.com/work.jpg' : null, extra: { status },
    ...(i === 2 ? { info: JSON.stringify({ errorMessage: 'Polling timed out' }) } : {}),
  }));
  const beforeId = opt('before')?.split('|')[1];
  const start = beforeId ? rows.findIndex((r) => r.id === beforeId) + 1 : 0;
  out.rows = rows.slice(start, start + limit);
} else if (metric === 'works' && site === 'blog') {
  out.rows = [
    { id: 'k2', task_id: 'k2', created_at: '2026-11-25T11:00:00.5', kind: 'video', model: 'wan', prompt: 'waves', url: null, aspect_ratio: null,
      info: JSON.stringify({ videos: [{ videoUrl: 'https://r2.example.com/w.mp4', thumbnailUrl: 'https://r2.example.com/w.jpg' }] }), result: null, options: JSON.stringify({ duration: 5, aspect_ratio: '16:9' }),
      extra: { user_name: 'Ann', user_email: 'ann@example.com', user_image: 'https://avatars.example.com/a/ann=s96-c', provider: 'kie', credits: 55, scene: 'image-to-video' } },
    // 旧版作品函数：没有 extra
    { id: 'k1', task_id: 'k1', created_at: '2026-11-25T10:00:00', kind: 'image', model: 'flux', prompt: 'sky', url: null, aspect_ratio: null,
      info: JSON.stringify({ images: ['https://r2.example.com/s.webp'] }), result: null, options: null },
  ];
  if (opt('status') === 'all') {
    const [video, image] = out.rows;
    out.rows = [
      { ...video, extra: { ...video.extra, status: 'success' } },
      { id: 'kf', task_id: 'kf', created_at: '2026-11-25T10:30:00', kind: 'video', model: 'wan', prompt: 'private prompt',
        info: JSON.stringify({ errorMessage: 'Content safety blocked this request', videos: [{ videoUrl: 'https://r2.example.com/reference.mp4' }] }),
        extra: { status: 'failed', user_email: 'ann@example.com' } },
      { ...image, extra: { status: 'success' } },
      { id: 'kc', task_id: 'kc', created_at: '2026-11-25T09:30:00', kind: 'image', extra: { status: 'canceled' } },
      { id: 'kp', task_id: 'kp', created_at: '2026-11-25T09:00:00', kind: 'image', extra: { status: 'pending' } },
    ].slice(0, limit);
  }
} else if (metric === 'work_models') {
  // 那一天各模型的作品数（脚本里一页页数出来的）
  out.rows = [{ kind: 'image', model: 'pro', tasks: 3 }, { kind: 'video', model: 'veo', tasks: 0 }, { kind: 'video', model: null, tasks: 1 }];
  // 同一遍按用户数的：头像不是 https 的不要，没量的不给；unknown 是不知道是谁的
  out.users = [
    { email: 'ann@example.com', name: 'Ann', image: 'https://avatars.example.com/ann', tasks: 3, by: [['image', 'pro', 2], ['video', null, 1]] },
    { email: 'bob@example.com', name: null, image: 'javascript:alert(1)', tasks: 1, by: [['image', 'pro', 1]] },
    { email: 'zed@example.com', name: 'Zed', image: null, tasks: 0, by: [] },
  ];
  out.unknown = [['image', 'pro', 0], ['video', 'veo', 2]];
  Object.assign(out, { from: opt('from'), to: opt('to'), pages: 1, partial: false });
} else out.rows = [];
console.log(JSON.stringify(out));
`);
process.env.JOT_SITE_STATS = FAKE;
process.env.JOT_DATA = path.join(tmp, 'data');
process.env.JOT_AICODING = tmp;
// quiet 写进 works.off：先不接作品
fs.mkdirSync(process.env.JOT_DATA, { recursive: true });
fs.writeFileSync(path.join(process.env.JOT_DATA, 'config.json'), JSON.stringify({ works: { off: ['quiet'] } }));

const works = await import('../src/works.mjs');
const { clearSiteCache, isWorksCursor, siteWorks } = await import('../src/sites.mjs');
const { guessType, pickMedia, pickParams, toWorks, mediaToken, readToken, publicWork, isPrivateIp, sniffImage, pruneCache, countWorks, worksBoard, worksSite, serveWorksMedia } = works;
const calls = () => (fs.existsSync(CALLS) ? fs.readFileSync(CALLS, 'utf8').trim().split('\n').filter(Boolean) : []);

test('按扩展名猜类型，只看路径', () => {
  assert.equal(guessType('https://x.com/a/b.PNG?sig=1'), 'image');
  assert.equal(guessType('https://x.com/v.mp4'), 'video');
  assert.equal(guessType('https://x.com/m.glb'), 'model');
  assert.equal(guessType('https://x.com/file?name=a.png'), null);
  assert.equal(guessType('不是地址'), null);
});

test('音乐解析：按顺序挑成品，跳过歌词、上传源、失败和处理中的记录', () => {
  const mp3 = 'https://cdn.example.com/out.MP3?sign=1';
  const flac = 'https://cdn.example.com/song.flac';
  const raw = JSON.stringify(['https://cdn.example.com/lyrics.txt', mp3, flac, mp3]);
  const info = JSON.stringify({ nextInput: { audioUrl: 'https://cdn.example.com/ref.mp3' } });
  assert.deepEqual(pickMedia('music', info, raw), [{ type: 'audio', url: mp3 }, { type: 'audio', url: flac }]);
  assert.deepEqual(pickMedia('music', info, '[{"role":"track","type":"m4a"}]'), []);
  assert.deepEqual(pickMedia('audio', '{"songs":[{"audioUrl":"https://[broken"}]}', null), []);
  assert.deepEqual(pickMedia('video', '{"reference":{"audio":"https://cdn.example.com/input.wav"}}'), []);
  const row = { id: 'track', kind: 'music', info, result: raw, options: '{"title":"小夜曲"}' };
  for (const status of ['failed', 'processing', 'pending', 'canceled']) {
    assert.deepEqual(toWorks([{ ...row, extra: { status } }])[0].media, []);
  }
  const song = publicWork(toWorks([row])[0]);
  assert.equal(song.title, '小夜曲');
  assert.deepEqual(song.media.map(m => m.format), ['mp3', 'flac']);
  assert.ok(song.media.every(m => m.src.startsWith('/api/works/media?t=') && !m.thumb));
  assert.equal(JSON.stringify(song).includes('sign=1'), false);
  assert.deepEqual(readToken(new URLSearchParams(song.media[0].src.split('?')[1]).get('t')), { type: 'audio', url: mp3 });
});

test('音乐解析：歌曲封面单独签名，允许明确的无后缀音频，拒绝非 HTTPS', () => {
  const info = JSON.stringify({ songs: [
    { audioUrl: 'https://media.example.com/track', imageUrl: 'https://media.example.com/cover.jpg' },
    { audio_url: 'http://media.example.com/unsafe.wav' },
    { audioUrl: 'https://media.example.com/input.txt' },
  ] });
  const work = publicWork(toWorks([{ kind: 'music', id: 'music', info }])[0]);
  assert.equal(work.media.length, 1);
  assert.equal(work.media[0].type, 'audio');
  const q = new URLSearchParams(work.media[0].thumb.split('?')[1]);
  assert.equal(q.get('size'), 'thumb');
  assert.equal(readToken(q.get('t')).type, 'image');
});

test('Suno 只在请求音频时查成品，编号不进页面，按曲目索引取文件，同一任务共享查询', async (t) => {
  fs.mkdirSync(path.join(tmp, 'tunes'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tunes', '.env'), 'APISTABLE_API_KEY=test-only-as\nKIE_API_KEY=test-only-kie\n');
  const ref = 'as_output-1234';
  const row = { id: 'local-id', kind: 'music', extra: { status: 'success', provider: 'apistable' },
    info: JSON.stringify({ stage: 'generate', jrPlaybackRef: ref }),
    result: JSON.stringify([{ type: 'm4a', duration: 195, role: 'track' }, { type: 'm4a', duration: 180, role: 'track' }]) };
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (address, opts) => {
    seen.push(String(address));
    if (typeof address === 'string') {
      assert.equal(opts.method, 'GET');
      assert.equal(opts.redirect, 'error');
      assert.equal(address, 'https://apistable.ai/api/v1/tasks/output-1234');
      assert.equal(opts.headers.Authorization, 'Bearer test-only-as');
      return Response.json({ code: 200, data: { status: 'succeeded', result: { data: { data: [
        { audio_url: 'https://192.0.2.10/one.m4a' }, { audio_url: 'https://192.0.2.10/two.m4a' },
      ] } } } });
    }
    assert.equal(opts.headers.Authorization, undefined);
    return new Response('audio', { headers: { 'Content-Type': 'audio/mp4' } });
  });
  const render = (r, site = 'tunes') => publicWork(toWorks([r], site)[0]);
  assert.equal(render(row, 'other').media.length, 0);
  assert.equal(render({ ...row, extra: { ...row.extra, status: 'failed' } }).media.length, 0);
  assert.equal(render({ ...row, info: '{"jrPlaybackRef":"ap_pending-1234"}' }).media.length, 0);
  assert.equal(render({ ...row, extra: { provider: 'kie' } }).media.length, 0);
  const w = render(row);
  assert.equal(w.media.length, 2);
  assert.equal(w.media[1].duration, 180);
  assert.notEqual(w.media[0].src, w.media[1].src);
  assert.doesNotMatch(JSON.stringify(w), /jrPlaybackRef|output-1234|test-only/);
  assert.match(w.detail.info, /generate/);
  const qs = w.media.map(m => new URLSearchParams(m.src.split('?')[1]));
  assert.equal(readToken(qs[0].get('t') + 'x'), null);
  assert.equal(seen.length, 0);
  for (const q of [qs[1], qs[0]]) {
    const res = new Writable({ write(chunk, enc, cb) { cb(); } });
    res.writeHead = (status) => { res.status = status; };
    await serveWorksMedia({ headers: {} }, res, q);
    await finished(res);
    assert.equal(res.status, 200);
  }
  assert.deepEqual(seen.slice(1), ['https://192.0.2.10/two.m4a', 'https://192.0.2.10/one.m4a']);
});

test('KIE 的歌曲、分轨和导出使用只读任务接口，拒绝越界、非音频和无效编号', async (t) => {
  const { musicAudioUrl, musicTracks } = await import('../src/works-music.mjs');
  fs.mkdirSync(path.join(tmp, 'tunes'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tunes', '.env'), 'KIE_API_KEY=test-only-kie\n');
  const sources = [{ data: [{ audioUrl: 'https://cdn.example.com/1.mp3' }] },
    { resultObject: { origin_data: [{ audio_url: 'https://cdn.example.com/2.mp3' }] } },
    { resultUrls: ['https://cdn.example.com/3.wav'] },
    { resultObject: { lyricsData: [{ audio_url: 'https://cdn.example.com/4.mp3' }] } },
    { resultObject: { data: [{ audioUrl: 'https://cdn.example.com/5.mp3' }] } }];
  const mock = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.match(url, /^https:\/\/api\.kie\.ai\/api\/v1\/jobs\/recordInfo\?taskId=output-\d$/);
    assert.equal(opts.headers.Authorization, 'Bearer test-only-kie');
    assert.equal(opts.method, 'GET');
    const result = sources[Number(url.at(-1))];
    return Response.json({ code: 200, data: Number(url.at(-1)) >= 3
      ? { state: 'SUCCESS', response: result }
      : { state: 'success', resultJson: JSON.stringify(result) } });
  });
  assert.deepEqual(musicTracks('tunes', 'sj_output-1', 'kie', [{ type: 'mid' }, { type: 'mp4' }]), []);
  await assert.rejects(musicAudioUrl({ site: 'tunes', ref: 'sj_../bad', index: 0 }));
  for (let i = 0; i < sources.length; i++) {
    const ref = 'sj_output-' + i;
    assert.match(await musicAudioUrl({ site: 'tunes', ref, index: 0 }), new RegExp('/' + (i + 1) + '[.]'));
    await assert.rejects(musicAudioUrl({ site: 'tunes', ref, index: 1 }));
  }
  assert.equal(mock.mock.callCount(), sources.length);
});

test('Suno 缺失第一首时不把第二首当成第一首', async (t) => {
  const { musicAudioUrl } = await import('../src/works-music.mjs');
  fs.mkdirSync(path.join(tmp, 'tunes'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tunes', '.env'), 'KIE_API_KEY=test-only-kie\n');
  const url = 'https://cdn.example.com/two.mp3';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 200, data: {
    state: 'success', response: { resultObject: { lyricsData: [{ audio_url: null }, { audio_url: url }] } },
  } }));
  const ref = 'sj_partial-0123';
  await assert.rejects(musicAudioUrl({ site: 'tunes', ref, index: 0 }));
  assert.equal(await musicAudioUrl({ site: 'tunes', ref, index: 1 }), url);
});

test('shipany 的结果：images / videos 两种写法都认，封面跟着视频', () => {
  assert.deepEqual(pickMedia('image', JSON.stringify({ images: [{ imageUrl: 'https://a.com/1.png' }, 'https://a.com/2.jpg', { url: 'http://a.com/3.png' }] })), [
    { type: 'image', url: 'https://a.com/1.png' },
    { type: 'image', url: 'https://a.com/2.jpg' },
  ]);
  assert.deepEqual(pickMedia('video', JSON.stringify({ videos: [{ videoUrl: 'https://a.com/v', thumbnailUrl: 'https://a.com/v.jpg' }] })), [
    { type: 'video', url: 'https://a.com/v', poster: 'https://a.com/v.jpg' },
  ]);
  // 视频接口把地址放在 task_result 的 output 里
  assert.deepEqual(pickMedia('video', '{}', JSON.stringify({ output: ['https://a.com/o.mp4'] })), [{ type: 'video', url: 'https://a.com/o.mp4' }]);
  assert.deepEqual(pickMedia('image', 'not json', null), []);
});

test('3D：模型文件和渲染图都要，用户传的图不当结果；只有输入图时标出来', () => {
  const tripo = pickMedia('model',
    JSON.stringify({ imageUrl: 'https://u.com/me.png', modelAsset: { url: 'https://r2.com/m.glb' } }),
    JSON.stringify({ output: { model_url: 'https://t.com/m2.glb', rendered_image: 'https://t.com/r.webp' } }));
  assert.deepEqual(tripo.map((m) => [m.type, m.url, m.role]), [
    ['model', 'https://r2.com/m.glb', undefined],
    ['model', 'https://t.com/m2.glb', undefined],
    ['image', 'https://t.com/r.webp', 'preview'],
    ['image', 'https://u.com/me.png', 'input'], // 预览图过期时拿它当封面
  ]);
  // 没有 imageUrl 的多视角任务：拿正面那张
  assert.deepEqual(pickMedia('model', JSON.stringify({ multiviewImages: { front: 'https://u.com/f.png', back: 'https://u.com/b.png' } }), JSON.stringify({ output: { model_url: 'https://t.com/x.glb' } })).map((m) => [m.type, m.role]), [['model', undefined], ['image', 'input']]);
  const onlyInput = pickMedia('model', JSON.stringify({ imageUrl: 'https://u.com/me.png', tripoStatus: 'success' }), null);
  assert.deepEqual(onlyInput, [{ type: 'image', url: 'https://u.com/me.png', role: 'input' }]);
  const wavespeed = pickMedia('model', '{}', JSON.stringify({ outputs: ['https://w.com/a.glb', 'https://w.com/a.png'] }));
  assert.deepEqual(wavespeed.map((m) => m.type), ['model', 'image']);
});

test('兜底扫描：只认带扩展名的 https 地址，参考图、首帧、回调那些键跳过', () => {
  const info = { result: { files: [{ link: 'https://a.com/out.png' }] }, input: { image_urls: ['https://u.com/in.png'] }, first_frame: 'https://u.com/f.jpg', callbackUrl: 'https://me.com/cb', reference_images: ['https://u.com/r.png'] };
  assert.deepEqual(pickMedia('image', JSON.stringify(info), null), [{ type: 'image', url: 'https://a.com/out.png' }]);
});

test('生成参数：比例、时长、分辨率、格式、张数', () => {
  assert.deepEqual(pickParams({ options: JSON.stringify({ aspect_ratio: '9:16', duration: 10, resolution: '1080p', prompt: 'x'.repeat(100) }) }), { ratio: '9:16', duration: '10', resolution: '1080p' });
  assert.deepEqual(pickParams({ aspect_ratio: '1:1', options: 'oops' }), { ratio: '1:1' });
  // mksaas 的新版函数把表里的格式、张数拼成 options
  assert.deepEqual(pickParams({ aspect_ratio: '4:5', options: JSON.stringify({ aspect_ratio: '4:5', output_format: 'JPEG', number_of_images: 2 }) }), { ratio: '4:5', format: 'JPEG', count: '2' });
});

test('新版函数多给的：用户、服务商、积分、场景；旧版没有就不带', () => {
  const { pickExtra } = works;
  assert.deepEqual(pickExtra({ extra: { user_name: ' Ann ', user_email: 'ann@example.com', user_image: 'https://a.com/p.png', provider: 'kie', credits: 0, scene: '' } }), {
    user: { name: 'Ann', email: 'ann@example.com', image: 'https://a.com/p.png' }, provider: 'kie', credits: 0,
  });
  // 只有邮箱也算；头像不是 https 的不要；mksaas 没有服务商、积分、场景
  assert.deepEqual(pickExtra({ extra: { user_name: null, user_email: 'b@example.com', user_image: 'javascript:x', provider: null, credits: null, scene: null } }), {
    user: { name: null, email: 'b@example.com', image: null },
  });
  assert.deepEqual(pickExtra({}), {});
  assert.deepEqual(pickExtra({ extra: {} }), {});
});

test('参数、结果原文：排好版，地址只留域名和文件名，太长截掉', () => {
  const { showText } = works;
  const s = showText(JSON.stringify({ image_input: ['https://r2.example.com/uploads/u/abc.png?sig=SECRET'], n: 1 }));
  assert.equal(s, '{\n  "image_input": [\n    "r2.example.com/…/abc.png"\n  ],\n  "n": 1\n}');
  assert.equal(showText('plain https://x.example.com/'), 'plain x.example.com');
  assert.equal(showText(null), null);
  assert.equal(showText('  '), null);
  const long = showText('x'.repeat(5000));
  assert.match(long, /…（后面还有 1000 字没显示）$/);
});

test('mksaas 的行按任务并起来，不挨着的也并', () => {
  const rows = [
    { id: 'a', task_id: 't1', created_at: '2026-11-25T09:00:00', kind: 'image', model: 'pro', prompt: 'p', url: 'https://c.com/1.png' },
    { id: 'b', task_id: 't2', created_at: '2026-11-25T08:59:00', kind: 'video', model: 'veo', prompt: 'q', url: 'https://c.com/2' },
    { id: 'c', task_id: 't1', created_at: '2026-11-25T08:58:00', kind: 'image', model: 'pro', prompt: 'p', url: 'https://c.com/1b.png' },
    { id: 'd', task_id: 't3', created_at: '2026-11-25T08:57:00', kind: 'image', model: 'pro', prompt: 'p', url: 'javascript:alert(1)' },
  ];
  const w = toWorks(rows);
  assert.deepEqual(w.map((x) => [x.id, x.media.length]), [['t1', 2], ['t2', 1], ['t3', 0]]);
  assert.equal(w[1].media[0].type, 'video'); // 没扩展名，按这一行的类型
});

test('签名：只认自己签的，改一个字就不认；钥匙存在本机', () => {
  const t = mediaToken('image', 'https://cdn.example.com/a.png');
  assert.deepEqual(readToken(t), { type: 'image', url: 'https://cdn.example.com/a.png' });
  const [p, m] = t.split('.');
  const other = Buffer.from(JSON.stringify(['image', 'https://evil.example.com/a.png'])).toString('base64url');
  assert.equal(readToken(`${other}.${m}`), null);
  const flip = m[0] === 'A' ? 'B' : 'A';
  assert.equal(readToken(`${p}.${flip}${m.slice(1)}`), null);
  assert.equal(readToken(`${p}.${m}.x`), null);
  assert.equal(readToken(''), null);
  // 签名里的地址不是 https 也不认
  assert.equal(readToken(mediaToken('image', 'file:///etc/passwd')), null);
  assert.ok(fs.existsSync(path.join(process.env.JOT_DATA, 'state', 'works-media.key')));
  assert.equal(fs.statSync(path.join(process.env.JOT_DATA, 'state', 'works-media.key')).mode & 0o077, 0);
});

test('给页面的作品：地址全换成本机的，图片排前面', () => {
  const w = publicWork({ id: 'x', media: [{ type: 'model', url: 'https://a.com/m.glb' }, { type: 'image', url: 'https://a.com/p.png', role: 'preview' }] });
  assert.equal(w.media[0].type, 'image');
  assert.match(w.media[0].src, /^\/api\/works\/media\?t=[\w-]+\.[\w-]{32}$/);
  assert.equal(w.media[0].thumb, `${w.media[0].src}&size=thumb`);
  assert.equal(w.media[1].name, 'm.glb');
  assert.equal(JSON.stringify(w).includes('a.com/m.glb'), false);
  // 视频有封面图时，小图用封面
  const v = publicWork({ id: 'v', media: [{ type: 'video', url: 'https://a.com/v.mp4', poster: 'https://a.com/v.jpg' }] });
  assert.equal(readToken(new URLSearchParams(v.media[0].thumb.split('?')[1]).get('t')).url, 'https://a.com/v.jpg');
});

test('给页面的作品：头像也换成本机的小图，参数和结果放 detail，原文不给；总览不带 detail', () => {
  const [w] = toWorks([{ id: 'k', task_id: 'k', created_at: '2026-11-25T11:00:00', kind: 'image', model: 'm', prompt: 'p',
    info: JSON.stringify({ images: ['https://r2.example.com/out.png'] }), options: JSON.stringify({ image_input: ['https://up.example.com/in/me.png'] }),
    extra: { user_name: 'Ann', user_email: 'ann@example.com', user_image: 'https://lh3.example.com/a/xyz=s96-c', provider: 'apimart', credits: 10, scene: 'text-to-image' } }]);
  const p = publicWork(w);
  assert.deepEqual([p.user.name, p.user.email, p.provider, p.credits, p.scene], ['Ann', 'ann@example.com', 'apimart', 10, 'text-to-image']);
  assert.match(p.user.avatar, /^\/api\/works\/media\?t=[\w-]+\.[\w-]{32}&size=thumb$/);
  assert.equal(readToken(new URLSearchParams(p.user.avatar.split('?')[1]).get('t')).url, 'https://lh3.example.com/a/xyz=s96-c');
  assert.deepEqual(Object.keys(p.detail), ['options', 'info']);
  assert.match(p.detail.info, /r2\.example\.com\/…\/out\.png/);
  assert.equal('raw' in p, false);
  assert.equal(/https:\/\/(r2|up|lh3)\.example\.com/.test(JSON.stringify(p)), false);
  const small = publicWork(w, { detail: false });
  assert.equal('detail' in small, false);
  assert.equal(small.user.name, 'Ann');
});

test('内网地址不转发', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '224.0.0.1']) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '104.16.1.1', '172.32.0.1', '198.18.1.193', '2606:4700::1111']) assert.equal(isPrivateIp(ip), false, ip);
});

test('认图片的文件头，SVG 和网页不认', () => {
  assert.equal(sniffImage(Buffer.from('89504e470d0a1a0a0000000d', 'hex')), 'image/png');
  assert.equal(sniffImage(Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(12)])), 'image/jpeg');
  assert.equal(sniffImage(Buffer.from('RIFF0000WEBPVP8 ')), 'image/webp');
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">')), null);
  assert.equal(sniffImage(Buffer.from('<!doctype html><html>')), null);
});

test('缩略图缓存超了按最后用到的时间删旧的', () => {
  const dir = path.join(tmp, 'cache');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 5; i++) {
    const f = path.join(dir, `${i}.jpg`);
    fs.writeFileSync(f, Buffer.alloc(100));
    fs.utimesSync(f, new Date(1000 + i * 1000), new Date(1000 + i * 1000));
  }
  assert.equal(pruneCache(dir, 1000, 300), 0);
  assert.equal(pruneCache(dir, 400, 300), 2);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['2.jpg', '3.jpg', '4.jpg']);
});

test('按类型、模型数一下', () => {
  assert.deepEqual(countWorks([{ kind: 'image', model: 'a', tasks: 3 }, { kind: 'video', model: 'b', tasks: 5 }, { kind: 'image', model: 'c', tasks: 1 }]), {
    total: 9, by_kind: { image: 4, video: 5 }, models: [{ model: 'b', kind: 'video', tasks: 5 }, { model: 'a', kind: 'image', tasks: 3 }, { model: 'c', kind: 'image', tasks: 1 }],
  });
});

test('siteWorks：参数校验，翻页位置和模型名原样传给脚本', async () => {
  clearSiteCache();
  assert.equal(isWorksCursor('2026-11-25T09:00:00.000001|g1'), true);
  assert.equal(isWorksCursor('2026-11-25|g1'), false);
  assert.equal(isWorksCursor('2026-11-25T09:00:00|a b'), false);
  await assert.rejects(siteWorks({ site: 'shop', before: 'x' }), /翻页位置/);
  await assert.rejects(siteWorks({ site: 'shop', model: '--list' }), /模型名/);
  await assert.rejects(siteWorks({ site: 'shop', kind: 'IMAGE;' }), /类型/);
  await assert.rejects(siteWorks({ site: 'shop', limit: 500 }), /一页/);
  await siteWorks({ site: 'shop', before: '2026-11-25T09:00:00.000001|g1', model: 'nano banana', kind: 'image', limit: 3 });
  const last = calls().at(-1);
  assert.match(last, /--metric works --days 90 --limit 3 --json --before 2026-11-25T09:00:00.000001\|g1 --kind image --model nano banana$/);
});

test('单站：一页作品、下一页的位置、模型列表；同一页再看走缓存', async () => {
  clearSiteCache();
  const d = await worksSite({ site: 'shop', limit: 3 });
  assert.deepEqual(d.items.map((w) => [w.id, w.media.length, w.ratio]), [['t2', 1, '16:9'], ['t1', 2, '1:1']]);
  assert.equal(d.next, '2026-11-25T09:00:00.000001|g1'); // 最后一行（不是最后一个作品）的时间和 id，带微秒
  assert.deepEqual(d.models.map((m) => m.model), ['pro', 'veo']);
  assert.equal(JSON.stringify(d).includes('https://cdn.example.com'), false); // 只给域名（浮层里说文件在哪），不给原地址
  assert.equal(d.items[1].media[0].host, 'cdn.example.com');
  const n = calls().length;
  await worksSite({ site: 'shop', limit: 3 });
  assert.equal(calls().length, n);
  // 第二页不再带模型列表；不够一页就没有下一页
  const p2 = await worksSite({ site: 'shop', limit: 3, before: d.next });
  assert.deepEqual(p2.items.map((w) => w.id), ['t0']);
  assert.equal(p2.models, null);
  assert.equal(p2.next, null);
  await assert.rejects(worksSite({ site: 'nope' }), /没有这个站点/);
});

test('没装作品函数的站：不报错，告诉页面要装', async () => {
  clearSiteCache();
  const d = await worksSite({ site: 'bare' });
  assert.equal(d.needs_sql, true);
  assert.deepEqual(d.items, []);
  const board = await worksBoard({ days: 7 });
  const by = Object.fromEntries(board.sites.map((s) => [s.site, s]));
  assert.equal(by.bare.needs_sql, true);
  assert.equal(by.bare.counts.total, 10); // 数量照样有
  assert.deepEqual(by.blog.latest.filter((w) => w.media.length).map((w) => [w.id, w.media[0].type, w.duration]), [['k2', 'video', '5'], ['k1', 'image', undefined]]);
  assert.equal(by.blog.last_at, '2026-11-25T11:00:00.5');
  assert.equal(by.blog.latest.some((w) => 'detail' in w), false); // 总览的小格子用不到参数原文
  assert.equal(by.shop.counts.by_kind.image, 9);
});

test('作品总览用所选天数查失败率和主要原因，缺统计的站不影响作品', async () => {
  clearSiteCache();
  const before = calls().length;
  const board = await worksBoard({ days: 1 });
  assert.ok(calls().slice(before).includes('--site shop --metric health --days 1 --json'));
  assert.ok(calls().slice(before).includes('--site shop --metric fails --days 1 --json'));
  const by = Object.fromEntries(board.sites.map((s) => [s.site, s]));
  assert.deepEqual(by.shop.failures.tasks, { completed: 9, failed: 2, pending: 1 });
  assert.deepEqual(by.shop.failures.reasons, [
    { label: '内容审核拦下', tasks: 2, example: 'Content safety blocked this request' },
  ]);
  assert.deepEqual(by.blog.failures.tasks, null);
  assert.deepEqual(by.bare.failures, { tasks: null, available: false, basis: null, reasons: null });
  assert.equal(by.bare.counts.total, 10);

  assert.equal(by.blog.task_previews, true);
  assert.deepEqual(by.blog.latest.map((w) => w.status), ['success', 'failed', 'success', 'canceled', 'pending']);
  assert.deepEqual(by.blog.latest[1], {
    id: 'kf', at: '2026-11-25T10:30:00', kind: 'video', status: 'failed', media: [],
    error: 'Content safety blocked this request',
  });
  assert.equal(by.shop.task_previews, false);
  assert.ok(by.shop.latest.every((w) => w.media.length));

  const beforeSummary = calls().length;
  const summary = await worksBoard({ site: 'shop', days: 1, fresh: true });
  assert.equal(summary.sites[0].failures, undefined);
  assert.ok(calls().slice(beforeSummary).every((c) => !/--metric (health|fails)|--status all/.test(c)));

  // 项目页的摘要数 7 个完整日（8 天减今天），和旁边“网站数据”的成功生成是同一个数；作品页总览照写明的含今天
  process.env.FAKE_TODAY = '1';
  try {
    const week = await worksBoard({ site: 'shop', days: 7, fresh: true });
    assert.deepEqual(week.sites[0].counts.by_kind, { image: 7, video: 1 });
    assert.equal(week.sites[0].counts.total, 8);
    const board7 = await worksBoard({ days: 7, fresh: true });
    assert.equal(board7.sites.find((x) => x.site === 'shop').counts.total, 10);
  } finally {
    delete process.env.FAKE_TODAY;
  }
});

test('作品总览跨页合并连续失败，用更早任务补足格子，仍有后续页时给失败下限', async () => {
  clearSiteCache();
  const blog = async () => (await worksBoard({ fresh: true })).sites.find((s) => s.site === 'blog');
  try {
    process.env.FAKE_WORK_STREAK = '46';
    const exact = (await blog()).latest;
    assert.deepEqual(exact.map((w) => w.status), ['success', 'failed', 'canceled', 'failed', 'pending', 'success', 'success', 'success']);
    assert.equal(exact[1].failed_count, 46);
    assert.equal(exact[1].failed_count_partial, undefined);
    assert.equal(exact[1].error, 'Polling timed out');
    assert.equal(exact[3].failed_count, 2);

    process.env.FAKE_WORK_STREAK = '145';
    const partial = (await blog()).latest;
    assert.equal(partial.length, 2);
    assert.equal(partial[1].failed_count, 119);
    assert.equal(partial[1].failed_count_partial, true);
  } finally {
    delete process.env.FAKE_WORK_STREAK;
    clearSiteCache();
  }
});

test('单站（shipany）：新版函数带的用户、积分进作品，旧版的行照样能看；外部地址一个不给', async () => {
  clearSiteCache();
  const d = await worksSite({ site: 'blog' });
  const [k2, k1] = d.items;
  assert.deepEqual([k2.user.name, k2.user.email, k2.provider, k2.credits, k2.scene], ['Ann', 'ann@example.com', 'kie', 55, 'image-to-video']);
  assert.ok(k2.user.avatar.startsWith('/api/works/media?t='));
  assert.equal(k2.detail.options, '{\n  "duration": 5,\n  "aspect_ratio": "16:9"\n}');
  assert.equal(k1.user, undefined);
  assert.equal(k1.credits, undefined);
  assert.equal(/https:\/\//.test(JSON.stringify(d)), false);
});

/** 假的 res：记下状态码和头 */
function fakeRes() {
  const r = { status: 0, headers: null, body: [], headersSent: false };
  r.writeHead = (s, h) => { r.status = s; r.headers = h; r.headersSent = true; };
  r.end = (b) => { if (b) r.body.push(b); r.done = true; };
  r.on = () => {};
  return r;
}

test('音频只经签名代理读取，支持拖动和格式识别，不把出错网页或音频当封面', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.range, 'bytes=4-7');
    const type = ({ flac: 'audio/x-flac', m4a: 'application/octet-stream', mp3: 'audio/mpeg', wav: 'text/html' })[url.pathname.split('.').pop()];
    return new Response(new Uint8Array([1, 2, 3, 4]), { status: 206, headers: { 'Content-Type': type, 'Content-Range': 'bytes 4-7/20', 'Content-Length': '4' } });
  });
  const q = ext => new URLSearchParams({ t: mediaToken('audio', 'https://192.0.2.15/' + ext + '.' + ext) });
  const req = { headers: { range: 'bytes=4-7' } };
  for (const [ext, mime] of [['flac', 'audio/flac'], ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4']]) {
    const body = [];
    const res = new Writable({ write(chunk, enc, cb) { body.push(chunk); cb(); } });
    res.writeHead = (status, headers) => { res.status = status; res.headers = headers; };
    await serveWorksMedia(req, res, q(ext));
    await finished(res);
    assert.equal(res.status, 206);
    assert.equal(res.headers['Content-Type'], mime);
    assert.equal(res.headers['content-range'], 'bytes 4-7/20');
    assert.equal(res.headers['Accept-Ranges'], 'bytes');
    assert.deepEqual([...Buffer.concat(body)], [1, 2, 3, 4]);
  }
  const bad = fakeRes();
  await serveWorksMedia(req, bad, q('wav'));
  assert.equal(bad.status, 415);
  const thumb = fakeRes(), query = q('mp3');
  query.set('size', 'thumb');
  await serveWorksMedia(req, thumb, query);
  assert.equal(thumb.status, 404);
  assert.equal(fetchMock.mock.callCount(), 4);
});

test('转发：没签名的、签了内网地址的都不转', async () => {
  let res = fakeRes();
  await serveWorksMedia({ headers: {} }, res, new URLSearchParams({ t: 'abc.def' }));
  assert.equal(res.status, 403);
  for (const url of ['https://127.0.0.1/a.png', 'https://localhost/a.png', 'https://[::1]/a.png', 'https://printer.local/a.png']) {
    res = fakeRes();
    await serveWorksMedia({ headers: {} }, res, new URLSearchParams({ t: mediaToken('image', url) }));
    assert.equal(res.status, 403, url);
  }
});

test('works.off 里的站：只查数量和失败汇总；单站页说先不接', async () => {
  clearSiteCache();
  const before = calls().length;
  const board = await worksBoard({ days: 7 });
  const quiet = board.sites.find((s) => s.site === 'quiet');
  assert.equal(quiet.off, true);
  assert.equal(quiet.needs_sql, undefined);
  assert.equal(quiet.latest, undefined);
  assert.equal(quiet.counts.total, 10);
  assert.equal(quiet.failures.available, true);
  const d = await worksSite({ site: 'quiet' });
  assert.deepEqual([d.off, d.items, d.next], [true, [], null]);
  const made = calls().slice(before);
  assert.equal(made.some((c) => /--site quiet .*--metric works/.test(c)), false);
  assert.equal(made.some((c) => /--site shop .*--metric works/.test(c)), true);
});

test('单站第一页带每小时的数量（按天看用）：只给有量的小时，另给这段数据从哪开始', async () => {
  clearSiteCache();
  const d = await worksSite({ site: 'shop', limit: 3 });
  assert.deepEqual(d.counts, { from: '2026-10-26T00:00', hours: [['2026-11-25T09:00', 2], ['2026-11-25T10:00', 1]] });
  assert.match(calls().filter((c) => /--site shop --metric hourly/.test(c)).at(-1), /--days 31 /);
  const p2 = await worksSite({ site: 'shop', limit: 3, before: d.next });
  assert.equal(p2.counts, null);
});

test('单站第一页带最近 30 天任务的成败（失败率用）：health 的行加起来，排除的用户不算；没任务、没读到给 null，翻页不带', async () => {
  clearSiteCache();
  const d = await works.worksSite({ site: 'shop', limit: 3 });
  assert.deepEqual(d.tasks30, { completed: 9, failed: 2, pending: 1 });
  assert.match(calls().filter((c) => /--site shop --metric health/.test(c)).at(-1), /--days 30 /);
  const p2 = await works.worksSite({ site: 'shop', limit: 3, before: d.next });
  assert.equal(p2.tasks30, null);
  assert.equal((await works.worksSite({ site: 'blog' })).tasks30, null);
  assert.equal(works.taskOutcome(null), null);
  assert.deepEqual(works.taskOutcome([{ completed: '3', failed: -1, pending: 'x' }]), { completed: 3, failed: 0, pending: 0 });
});

test('只看某一天：换成从第二天 0 点往前翻，只留那一天的，翻过开头就没有下一页', async () => {
  clearSiteCache();
  // blog 的两个任务：k2 在 11:00，k1 在 10:00；那天从 10:30 算起，k1 已经是前一天了
  let d = await worksSite({ site: 'blog', from: '2026-11-25T10:30:00.000Z', to: '2026-11-26T10:30:00.000Z' });
  assert.deepEqual(d.items.map((w) => w.id), ['k2']);
  assert.equal(d.next, null);
  assert.ok(calls().some((c) => /--site blog --metric works --days \d+ --limit 60 --json --before 2026-11-26T10:30:00\|~$/.test(c)));
  // 那天在 10:30 结束：11:00 的 k2 不算
  d = await worksSite({ site: 'blog', from: '2026-11-24T10:30:00.000Z', to: '2026-11-25T10:30:00.000Z' });
  assert.deepEqual(d.items.map((w) => w.id), ['k1']);
  // 一页读满、还没翻到开头：照样给下一页
  d = await worksSite({ site: 'shop', limit: 3, from: '2026-11-25T00:00:00Z', to: '2026-11-26T00:00:00Z' });
  assert.equal(typeof d.next, 'string');
  await assert.rejects(worksSite({ site: 'blog', from: '2026-11-25T10:30:00.000Z' }), /日期范围/);
  await assert.rejects(worksSite({ site: 'blog', from: '2026-11-24T00:00:00Z', to: '2026-11-26T00:00:00Z' }), /只能是一天/);
  await assert.rejects(worksSite({ site: 'blog', from: '2026-11-25', to: '2026-11-26' }), /日期范围/);
});

test('热门模型：全部日期用最近 90 天的汇总，某一天让脚本数那一天；没量的不给，没名字的写（未知）', async () => {
  clearSiteCache();
  let d = await works.worksTop({ site: 'blog' });
  assert.equal(d.scope, 'all');
  assert.equal(d.days, 90);
  assert.deepEqual(d.models.map((m) => [m.kind, m.model, m.tasks]), [['video', 'wan', 6], ['image', 'flux', 4]]);
  assert.ok(calls().includes('--site blog --metric usage --days 90 --json'));
  d = await works.worksTop({ site: 'shop', from: '2026-11-24T16:00:00.000Z', to: '2026-11-25T16:00:00.000Z' });
  assert.equal(d.scope, 'day');
  assert.equal(d.partial, false);
  assert.deepEqual(d.models.map((m) => [m.model, m.tasks]), [['pro', 3], ['(未知)', 1]]);
  assert.ok(calls().some((c) => /^--site shop --metric work_models --days \d+ --from 2026-11-24T16:00:00\.000Z --to 2026-11-25T16:00:00\.000Z --json$/.test(c)));
  // 同一天再要一次：用留着的，不再跑脚本
  const n = calls().length;
  await works.worksTop({ site: 'shop', from: '2026-11-24T16:00:00.000Z', to: '2026-11-25T16:00:00.000Z' });
  assert.equal(calls().length, n);
  assert.equal((await works.worksTop({ site: 'quiet' })).off, true);
  await assert.rejects(works.worksTop({ site: 'blog', from: '2026-11-24T00:00:00Z', to: '2026-11-26T00:00:00Z' }), /只能是一天/);
  await assert.rejects(works.worksTop({ site: 'nope' }), /没有这个站点/);
});

test('热门用户：和同一天的热门模型是同一遍；头像经本机转，没量的不给；可以是一周，不能更长', async () => {
  clearSiteCache();
  const day = { from: '2026-11-24T16:00:00.000Z', to: '2026-11-25T16:00:00.000Z' };
  await works.worksTop({ site: 'shop', ...day });
  const n = calls().length;
  const d = await works.worksUsers({ site: 'shop', ...day });
  assert.equal(calls().length, n); // 同一天的模型数过了：不再跑脚本
  assert.deepEqual(d.users.map((u) => [u.email, u.name, u.tasks, u.by]), [
    ['ann@example.com', 'Ann', 3, [['image', 'pro', 2], ['video', '(未知)', 1]]],
    ['bob@example.com', null, 1, [['image', 'pro', 1]]],
  ]);
  assert.match(d.users[0].avatar, /^\/api\/works\/media\?t=[^&]+&size=thumb$/);
  assert.equal('avatar' in d.users[1], false);
  assert.deepEqual(d.unknown, [['video', 'veo', 2]]);
  // 最近一周（没选日子时）
  const week = await works.worksUsers({ site: 'shop', from: '2026-11-19T16:00:00.000Z', to: '2026-11-26T16:00:00.000Z' });
  assert.equal(week.users.length, 2);
  assert.ok(calls().some((c) => /^--site shop --metric work_models --days \d+ --from 2026-11-19T16:00:00\.000Z --to 2026-11-26T16:00:00\.000Z --json$/.test(c)));
  assert.deepEqual((await works.worksUsers({ site: 'quiet', ...day })).users, []);
  await assert.rejects(works.worksUsers({ site: 'shop' }), /要给时间范围/);
  await assert.rejects(works.worksUsers({ site: 'shop', from: '2026-11-10T00:00:00Z', to: '2026-11-19T00:00:00Z' }), /最多 8 天/);
});

test('只看某个用户：脚本在库里挑他的、自己给下一页；要给时间范围，邮箱当参数传之前先查', async () => {
  clearSiteCache();
  const week = { from: '2026-11-19T16:00:00.000Z', to: '2026-11-26T16:00:00.000Z' };
  let d = await worksSite({ site: 'blog', user: 'ann@example.com', ...week });
  assert.deepEqual(d.items.map((w) => [w.id, w.user?.name]), [['k2', 'Ann']]);
  assert.equal(d.next, '2026-11-24T08:00:00.000001|g9');
  assert.ok(calls().some((c) => /^--site blog --metric works --days \d+ --limit 60 --json --user ann@example\.com --from 2026-11-19T16:00:00\.000Z --to 2026-11-26T16:00:00\.000Z$/.test(c)));
  d = await worksSite({ site: 'blog', user: 'ann@example.com', before: d.next, ...week });
  assert.equal(d.next, null);
  assert.ok(calls().some((c) => c.includes('--before 2026-11-24T08:00:00.000001|g9') && c.includes('--user ann@example.com')));
  await assert.rejects(worksSite({ site: 'blog', user: 'ann@example.com' }), /要给时间范围/);
  await assert.rejects(worksSite({ site: 'blog', user: '--json@x.com', ...week }), /用户邮箱不对/);
  await assert.rejects(worksSite({ site: 'blog', user: 'ann@example.com', from: '2026-11-10T00:00:00Z', to: '2026-11-19T00:00:00Z' }), /最多 8 天/);
});

// ---------- 3D ----------

test('3D 后续处理：info.input 是模型地址时带上源模型，标 input；不是模型的不带', () => {
  const exp = pickMedia('model_export', JSON.stringify({ input: 'https://r2.com/src.glb' }), JSON.stringify({ output: { model_url: 'https://t.com/out.stl' } }));
  assert.deepEqual(exp.map((m) => [m.type, m.url, m.role]), [['model', 'https://t.com/out.stl', undefined], ['model', 'https://r2.com/src.glb', 'input']]);
  const check = pickMedia('model_export', JSON.stringify({ input: { url: 'https://r2.com/src.glb' } }), JSON.stringify({ output: { riggable: true } }));
  assert.deepEqual(check.map((m) => [m.type, m.role]), [['model', 'input']]);
  assert.deepEqual(pickMedia('model_export', JSON.stringify({ input: 'task-123' }), null), []);
  assert.deepEqual(pickMedia('model', JSON.stringify({ input: 'https://u.com/me.png' }), null), []);
});

test('模型格式看扩展名，没有是空', () => {
  assert.equal(works.modelFormat('https://a.com/x/Model.GLB?sig=1'), 'glb');
  assert.equal(works.modelFormat('https://a.com/x/m.stl'), 'stl');
  assert.equal(works.modelFormat('https://a.com/x/export.zip'), 'zip');
  assert.equal(works.modelFormat('https://a.com/x/model'), '');
  assert.equal(works.modelFormat('not a url'), '');
});

test('没有文件的任务：从结果里挑几项短的说明；没有结果看参数；地址、长字、id 不要', () => {
  const check = { result: JSON.stringify({ status: 'success', output: { riggable: true, rig_type: 'biped', normalize_scale: 0.858123, task_id: 'x', preview: 'https://t.com/a.png', faces: [1, 2] } }) };
  assert.equal(works.pickNote(check), 'riggable true · rig_type biped · normalize_scale 0.858');
  assert.equal(works.pickNote({ options: JSON.stringify({ format: 'glb', size: 1468006, prompt: 'p' }) }), 'format glb · size 1.4 MB');
  assert.equal(works.pickNote({ options: JSON.stringify({ size: 4000 }) }), 'size 4 KB');
  assert.equal(works.pickNote({ result: JSON.stringify({ output: { id: 'x', url: 'https://a.com/m.glb' } }) }), null);
  assert.equal(works.pickNote({ result: 'not json' }), null);
  assert.equal(works.pickNote({}), null);
});

test('作品的说明只在没有结果文件时给', () => {
  const [a, b] = toWorks([
    { id: 'a', created_at: '2026-11-25T09:00:00', kind: 'model_export', info: JSON.stringify({ input: 'https://r2.com/s.glb' }), result: JSON.stringify({ output: { riggable: false } }) },
    { id: 'b', created_at: '2026-11-25T08:00:00', kind: 'model_export', info: '{}', result: JSON.stringify({ output: { model_url: 'https://t.com/o.fbx', riggable: true } }) },
  ]);
  assert.equal(a.note, 'riggable false');
  assert.deepEqual(a.media.map((m) => m.role), ['input']);
  assert.equal(b.note, undefined);
});

test('给页面的 3D：模型带格式和小图地址；封面先后是结果图、视频、模型、输入图、源模型', () => {
  const w = publicWork({ id: 'm', media: [
    { type: 'model', url: 'https://r2.com/src.glb', role: 'input' },
    { type: 'image', url: 'https://u.com/me.png', role: 'input' },
    { type: 'model', url: 'https://t.com/out.stl' },
    { type: 'image', url: 'https://t.com/r.webp', role: 'preview' },
  ] });
  assert.deepEqual(w.media.map((m) => [m.type, m.role, m.format]), [
    ['image', 'preview', undefined], ['model', undefined, 'stl'], ['image', 'input', undefined], ['model', 'input', 'glb'],
  ]);
  assert.equal(w.media[1].name, 'out.stl');
  assert.equal(w.media[1].thumb, `${w.media[1].src}&size=thumb`);
  assert.equal(JSON.stringify(w).includes('t.com/out.stl'), false);
});

/** 一张 w×h 的纯色 PNG（RGB） */
function png(w = 8, h = 6) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0x80)])));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

test('3D 小图：页面画好传上来才有；只收签过名的模型地址和真图片', async () => {
  const t = mediaToken('model', 'https://t.com/poster-test.glb');
  const get = async () => {
    const res = fakeRes();
    await serveWorksMedia({ headers: {} }, res, new URLSearchParams({ t, size: 'thumb' }));
    return res;
  };
  let res = await get();
  assert.equal(res.status, 404);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  const dataUrl = (buf, type = 'png') => `data:image/${type};base64,${buf.toString('base64')}`;
  await assert.rejects(works.saveWorksPoster(mediaToken('image', 'https://t.com/a.png'), dataUrl(png())), (e) => e.status === 403);
  await assert.rejects(works.saveWorksPoster('abc.def', dataUrl(png())), (e) => e.status === 403);
  await assert.rejects(works.saveWorksPoster(t, 'https://t.com/a.png'), /data 地址/);
  await assert.rejects(works.saveWorksPoster(t, dataUrl(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'png')), /不是图片/);
  await assert.rejects(works.saveWorksPoster(t, `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`), /data 地址/);
  if (process.platform !== 'darwin') return; // 转 JPEG 要 sips
  const r = await works.saveWorksPoster(t, dataUrl(png()));
  assert.deepEqual(r, { ok: true, thumb: `/api/works/media?t=${t}&size=thumb` });
  res = await get();
  assert.equal(res.status, 200);
  assert.equal(res.headers['Content-Type'], 'image/jpeg');
  assert.equal(sniffImage(res.body[0]), 'image/jpeg');
  // 缓存目录里只留转好的那张
  assert.deepEqual(fs.readdirSync(path.join(process.env.JOT_DATA, 'cache', 'works')).filter((f) => !f.endsWith('.jpg')), []);
});

test('失败原因：errorMessage 这类键（套在 error、data 里也找），地址只留域名和文件名；成功的不挑', () => {
  assert.equal(works.pickError({ info: JSON.stringify({ errorMessage: ' Free accounts can  generate 4s clips ' }) }), 'Free accounts can generate 4s clips');
  assert.equal(works.pickError({ info: JSON.stringify({ data: { error: { message: 'Insufficient credits, 0 < 10' } } }) }), 'Insufficient credits, 0 < 10');
  assert.equal(works.pickError({ info: null, result: 'upstream timeout' }), 'upstream timeout');
  assert.equal(works.pickError({ info: JSON.stringify({ errorMessage: 'bad file https://cdn.example.com/a/b/x.png?sig=secret' }) }), 'bad file cdn.example.com/…/x.png');
  assert.equal(works.pickError({ info: JSON.stringify({ taskId: 'abc' }) }), null);
  // 带前缀的原因键（demo3d 中转写在 task_result 里）
  assert.equal(works.pickError({ info: JSON.stringify({ relay: true, tripoStatus: 'failed' }), result: JSON.stringify({ status: 'failed', relay_failure_reason: '审核失败' }) }), '审核失败');
  const failed = works.pickExtra({ extra: { status: 'failed' }, info: JSON.stringify({ errorMessage: 'nope' }) });
  assert.deepEqual([failed.status, failed.error], ['failed', 'nope']);
  const ok = works.pickExtra({ extra: { status: 'success' }, info: JSON.stringify({ errorMessage: 'stale' }) });
  assert.deepEqual([ok.status, ok.error], ['success', undefined]);
});
