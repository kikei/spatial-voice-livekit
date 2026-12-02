import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  HEARING_DISTANCE,
  NEAR_DISTANCE,
  SUBSCRIBE_DISTANCE,
  UNSUBSCRIBE_DISTANCE,
  WORLD_WIDTH,
  decodeColorIndex,
  decodePosition,
  encodePosition,
  gainForDistance,
  panForOffset,
  pickColorIndex,
  shouldSubscribe,
} from '../src/space.ts';

test('音量は近いほど大きく、聞こえる距離の外では 0 になる', () => {
  assert.equal(gainForDistance(0), 1);
  assert.equal(gainForDistance(NEAR_DISTANCE), 1);
  assert.equal(gainForDistance(HEARING_DISTANCE), 0);
  assert.equal(gainForDistance(SUBSCRIBE_DISTANCE), 0);
  const middle = gainForDistance((NEAR_DISTANCE + HEARING_DISTANCE) / 2);
  assert.ok(middle > 0 && middle < 1);
  assert.ok(gainForDistance(200) > gainForDistance(300));
});

test('購読を止める距離は始める距離より長い', () => {
  const between = (SUBSCRIBE_DISTANCE + UNSUBSCRIBE_DISTANCE) / 2;
  assert.equal(shouldSubscribe(between, false), false);
  assert.equal(shouldSubscribe(between, true), true);
  assert.equal(shouldSubscribe(SUBSCRIBE_DISTANCE, false), true);
  assert.equal(shouldSubscribe(UNSUBSCRIBE_DISTANCE + 1, true), false);
});

test('左右の定位は -1〜1 に収まる', () => {
  assert.equal(panForOffset(0), 0);
  assert.ok(panForOffset(100) > 0);
  assert.ok(panForOffset(-100) < 0);
  assert.ok(panForOffset(10_000) <= 1);
  assert.ok(panForOffset(-10_000) >= -1);
});

test('位置の文字列は読み戻せて、平面の外の座標は平面の中に収める', () => {
  const text = encodePosition({ x: 100.4, y: 200.6, seq: 3 });
  assert.deepEqual(decodePosition(text), { x: 100, y: 201, seq: 3 });
  const outside = decodePosition('{"x":99999,"y":-5,"s":1}');
  assert.ok(outside && outside.x < WORLD_WIDTH && outside.y > 0);
});

test('形の違う位置の文字列は読まない', () => {
  assert.equal(decodePosition('not json'), undefined);
  assert.equal(decodePosition('null'), undefined);
  assert.equal(decodePosition('{"x":"1","y":2,"s":1}'), undefined);
  assert.equal(decodePosition('{"x":1,"y":2}'), undefined);
});

test('色は使われていないものから選ぶ', () => {
  assert.equal(pickColorIndex([]), 0);
  assert.equal(pickColorIndex([0, 1, 3]), 2);
  assert.equal(decodeColorIndex('2'), 2);
  assert.equal(decodeColorIndex('99'), undefined);
  assert.equal(decodeColorIndex('-1'), undefined);
  assert.equal(decodeColorIndex(undefined), undefined);
});
