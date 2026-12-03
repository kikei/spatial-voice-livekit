import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AVATAR_RADIUS,
  HEARING_DISTANCE,
  NEAR_DISTANCE,
  SUBSCRIBE_DISTANCE,
  TILE_DISTANCE,
  UNSUBSCRIBE_DISTANCE,
  VIDEO_FAR_DISTANCE,
  VIDEO_NEAR_DISTANCE,
  WORLD_WIDTH,
  decodeColorIndex,
  decodePosition,
  encodePosition,
  gainForDistance,
  panForOffset,
  pickColorIndex,
  shouldShowTile,
  shouldSubscribe,
  videoTierFor,
  spawnPoint,
  distance,
  WORLD_HEIGHT,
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

test('タイルは声が聞こえる距離でだけ出し、外す距離は出し始める距離より長い', () => {
  const between = (TILE_DISTANCE + HEARING_DISTANCE) / 2;
  assert.equal(shouldShowTile(between, false), false);
  assert.equal(shouldShowTile(between, true), true);
  assert.equal(shouldShowTile(TILE_DISTANCE - 1, false), true);
  // 音量が 0 になる距離では、出していても外す。
  assert.equal(gainForDistance(HEARING_DISTANCE), 0);
  assert.equal(shouldShowTile(HEARING_DISTANCE, true), false);
  assert.ok(gainForDistance(HEARING_DISTANCE - 1) > 0);
  assert.equal(shouldShowTile(HEARING_DISTANCE - 1, true), true);
  // タイルを出す距離では、声も購読している。
  assert.ok(HEARING_DISTANCE < SUBSCRIBE_DISTANCE);
});

test('映像の段階は距離で 3 つに分け、境目では前後 20 の幅で切り替える', () => {
  // 境目から離れた距離では、今の段階によらず決まる。
  for (const current of ['near', 'middle', 'far'] as const) {
    assert.equal(videoTierFor(100, current), 'near');
    assert.equal(videoTierFor(270, current), 'middle');
    assert.equal(videoTierFor(420, current), 'far');
  }
  // 近いと中くらいの境目 (200): 近いからは 220 で中くらいへ、中くらいからは 180 で近いへ。
  assert.equal(videoTierFor(210, 'near'), 'near');
  assert.equal(videoTierFor(220, 'near'), 'middle');
  assert.equal(videoTierFor(190, 'middle'), 'middle');
  assert.equal(videoTierFor(179, 'middle'), 'near');
  // 中くらいと遠いの境目 (340): 中くらいからは 360 で遠いへ、遠いからは 320 で中くらいへ。
  assert.equal(videoTierFor(350, 'middle'), 'middle');
  assert.equal(videoTierFor(360, 'middle'), 'far');
  assert.equal(videoTierFor(330, 'far'), 'far');
  assert.equal(videoTierFor(319, 'far'), 'middle');
  // 1 回で 2 つの境目を越えることもある。
  assert.equal(videoTierFor(170, 'far'), 'near');
  assert.equal(videoTierFor(400, 'near'), 'far');
  // 位置がまだ届かない相手 (距離 Infinity) や、距離が数でないときは遠い。
  assert.equal(videoTierFor(Infinity, 'near'), 'far');
  assert.equal(videoTierFor(NaN, 'near'), 'far');
  // 境目の音量の目安は、近いが約 0.6、遠いが約 0.15。
  assert.ok(Math.abs(gainForDistance(VIDEO_NEAR_DISTANCE) - 0.6) < 0.01);
  assert.ok(Math.abs(gainForDistance(VIDEO_FAR_DISTANCE) - 0.15) < 0.01);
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

test('入室したときの位置は中央付近で、ほかの ○ と重ならない', () => {
  const center = { x: WORLD_WIDTH / 2, y: WORLD_HEIGHT / 2 };
  // 毎回同じ並びになる乱数で試す。
  let seed = 1;
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const placed = [];
  for (let i = 0; i < 6; i++) {
    const p = spawnPoint(placed, random);
    assert.ok(distance(p, center) <= HEARING_DISTANCE / 2);
    for (const other of placed) {
      assert.ok(distance(p, other) >= AVATAR_RADIUS * 2);
    }
    placed.push(p);
  }
});
