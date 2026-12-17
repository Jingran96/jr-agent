// 数据页“失败原因”（src/sites.mjs 的 failReasons、failKind）：库里的原话归类、合计、排序，不连库
import assert from 'node:assert/strict';
import test from 'node:test';
import { failKind, failReasons } from '../src/sites.mjs';

test('失败原因归类：内容审核、超时、积分、免费限制、配置没配、输入、上游忙、上游没说原因；归不进的原话自己一类', () => {
  const kind = (t, st = 'failed') => failKind(t, st)[0];
  assert.equal(kind('Your prompt violates our content policy. Please edit it and try again.'), 'policy');
  assert.equal(kind('Contains sensitive content involving minors.'), 'policy');
  assert.equal(kind('审核失败'), 'policy');
  assert.equal(kind('content moderation is not configured, please try again later'), 'config');
  assert.equal(kind('Generation timed out. Your credits have been refunded.'), 'timeout');
  assert.equal(kind('Insufficient credits, 0 < 10'), 'credits');
  assert.equal(kind('Free accounts can generate SAMPLE-2 clips of 4 seconds'), 'free');
  assert.equal(kind('图片分辨率不符合要求'), 'input');
  assert.equal(kind('Service busy. Allocating resources, please retry later.'), 'busy');
  assert.equal(kind('Video generation request could not be completed'), 'upstream');
  assert.equal(kind('something odd happened'), 'raw:something odd happened');
  assert.equal(kind('', 'canceled'), 'canceled');
  assert.equal(kind(''), 'none');
});

test('失败原因合计：同类并起来，原话还原转义、按次数排；排除名单的单独数', () => {
  const r = failReasons([
    { reason: 'Your prompt violates our content policy.', model: 'a', status: 'failed', tasks: 20, excluded: 0, last_at: '2026-11-27T11:00:00' },
    { reason: '\\u5ba1\\u6838\\u5931\\u8d25', model: 'b', status: 'failed', tasks: 4, excluded: 3, last_at: '2026-11-27T12:00:00' },
    { reason: 'Video generation request could not be completed', model: 'a', status: 'failed', tasks: 16, excluded: 0 },
    { reason: 'boom', model: 'a', status: 'failed', tasks: 0, excluded: 2 },
  ]);
  assert.equal(r.total, 40);
  assert.equal(r.excluded, 5);
  assert.deepEqual(r.kinds.map((k) => [k.key, k.tasks, k.excluded]), [['policy', 24, 3], ['upstream', 16, 0], ['raw:boom', 0, 2]]);
  const p = r.kinds[0];
  assert.equal(p.last_at, '2026-11-27T12:00:00');
  assert.deepEqual(p.texts, [{ text: 'Your prompt violates our content policy.', tasks: 20, all: 20 }, { text: '审核失败', tasks: 4, all: 7 }]);
  assert.deepEqual(p.models, [{ model: 'a', tasks: 20, all: 20 }, { model: 'b', tasks: 4, all: 7 }]);
});
