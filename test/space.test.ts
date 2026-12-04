import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AVATAR_RADIUS,
  OBSTACLES,
  HEARING_DISTANCE,
  NEAR_DISTANCE,
  SUBSCRIBE_DISTANCE,
  TILE_DISTANCE,
  UNSUBSCRIBE_DISTANCE,
  VIDEO_FAR_DISTANCE,
  VIDEO_NEAR_DISTANCE,
  WORLD_WIDTH,
  avoidOverlap,
  distanceToPolygon,
  isFree,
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

test('入室したときの位置は中央付近で、ほかの ○ とも障害物とも重ならない', () => {
  const center = { x: WORLD_WIDTH / 2, y: WORLD_HEIGHT / 2 };
  // 毎回同じ並びになる乱数で試す。
  let seed = 1;
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const placed = [];
  for (let i = 0; i < 6; i++) {
    const p = spawnPoint(placed, OBSTACLES, random);
    assert.ok(distance(p, center) <= 220, JSON.stringify(p));
    assert.ok(isFree(p, [], OBSTACLES), JSON.stringify(p));
    for (const other of placed) {
      assert.ok(distance(p, other) >= AVATAR_RADIUS * 2);
      // 続けて入った人どうしは、声が聞こえる距離に置く。
      assert.ok(distance(p, other) < HEARING_DISTANCE);
    }
    placed.push(p);
  }
});

// 2 つの ○ が重なっていないか (中心の間が直径以上か)。浮動小数の誤差は許す。
function apart(a: { x: number; y: number }, b: { x: number; y: number }) {
  return distance(a, b) >= AVATAR_RADIUS * 2 - 1e-6;
}

function inWorld(p: { x: number; y: number }) {
  return (
    p.x >= AVATAR_RADIUS &&
    p.x <= WORLD_WIDTH - AVATAR_RADIUS &&
    p.y >= AVATAR_RADIUS &&
    p.y <= WORLD_HEIGHT - AVATAR_RADIUS
  );
}

test('重ならない行き先は、そのまま (平面の中に収めて) 使う', () => {
  const other = { x: 800, y: 500 };
  const from = { x: 400, y: 500 };
  assert.deepEqual(avoidOverlap({ x: 600, y: 500 }, from, [other], []), {
    x: 600,
    y: 500,
  });
  // 触れ合う位置は重なりとみなさない。
  assert.deepEqual(avoidOverlap({ x: 680, y: 500 }, from, [other], []), {
    x: 680,
    y: 500,
  });
  assert.deepEqual(avoidOverlap({ x: -50, y: 2000 }, from, [other], []), {
    x: AVATAR_RADIUS,
    y: WORLD_HEIGHT - AVATAR_RADIUS,
  });
});

test('重なる行き先は、相手の中心から離れる向きに、触れ合う位置まで押し出す', () => {
  const other = { x: 800, y: 500 };
  const from = { x: 400, y: 500 };
  const left = avoidOverlap({ x: 750, y: 500 }, from, [other], []);
  assert.ok(Math.abs(left.x - (800 - AVATAR_RADIUS * 2)) < 1e-9);
  assert.ok(Math.abs(left.y - 500) < 1e-9);
  // 斜めから入ったときは、入った向きのまま押し出す。
  const diagonal = avoidOverlap({ x: 830, y: 540 }, from, [other], []);
  assert.ok(Math.abs(distance(diagonal, other) - AVATAR_RADIUS * 2) < 1e-9);
  assert.ok(Math.abs((diagonal.y - 500) / (diagonal.x - 800) - 40 / 30) < 1e-9);
});

test('相手の中心と同じ点へ動かすと、動かす前の位置の側へ押し出す', () => {
  const other = { x: 800, y: 500 };
  const fromAbove = avoidOverlap(other, { x: 800, y: 100 }, [other], []);
  assert.ok(Math.abs(fromAbove.x - 800) < 1e-9);
  assert.ok(Math.abs(fromAbove.y - (500 - AVATAR_RADIUS * 2)) < 1e-9);
  // 動かす前の位置も同じ点なら、右へ押し出す。
  const same = avoidOverlap(other, other, [other], []);
  assert.ok(Math.abs(same.x - (800 + AVATAR_RADIUS * 2)) < 1e-9);
});

test('平面の端で押し出せないときは、平面の中の空いた位置に動かす', () => {
  // 左の端にいる相手の、さらに左へ動かそうとする。
  const other = { x: 90, y: 500 };
  const p = avoidOverlap({ x: 60, y: 500 }, { x: 400, y: 500 }, [other], []);
  assert.ok(inWorld(p), JSON.stringify(p));
  assert.ok(apart(p, other), JSON.stringify(p));
  // 押し出した先は、行き先の近く (相手の上か下) にする。
  assert.ok(distance(p, { x: 60, y: 500 }) < AVATAR_RADIUS * 2 + 10);
  // 角にいる相手の、さらに角へ動かそうとする。
  const corner = { x: AVATAR_RADIUS, y: AVATAR_RADIUS };
  const q = avoidOverlap({ x: 0, y: 0 }, { x: 400, y: 400 }, [corner], []);
  assert.ok(inWorld(q) && apart(q, corner), JSON.stringify(q));
});

test('何人かの ○ の間に動かすと、どの ○ とも重ならない位置に動かす', () => {
  // 2 人の間 (中心の間 200) は、どちらとも重ならずには入れない。
  const others = [
    { x: 700, y: 500 },
    { x: 900, y: 500 },
  ];
  const p = avoidOverlap({ x: 800, y: 500 }, { x: 800, y: 100 }, others, []);
  assert.ok(inWorld(p), JSON.stringify(p));
  for (const other of others) assert.ok(apart(p, other), JSON.stringify(p));
  // 3 人に囲まれた真ん中へ動かそうとしても、どの ○ とも重ならない。
  const ring = [0, 1, 2].map(k => ({
    x: 800 + Math.cos((k * 2 * Math.PI) / 3) * 130,
    y: 500 + Math.sin((k * 2 * Math.PI) / 3) * 130,
  }));
  const q = avoidOverlap({ x: 800, y: 500 }, { x: 200, y: 200 }, ring, []);
  assert.ok(inWorld(q), JSON.stringify(q));
  for (const other of ring) assert.ok(apart(q, other), JSON.stringify(q));
});

test('空いた位置が無いときも、平面の中の位置を返す', () => {
  // 平面を ○ で埋め尽くす。
  const crowd = [];
  for (let x = AVATAR_RADIUS; x <= WORLD_WIDTH; x += AVATAR_RADIUS) {
    for (let y = AVATAR_RADIUS; y <= WORLD_HEIGHT; y += AVATAR_RADIUS) {
      crowd.push({ x, y });
    }
  }
  const p = avoidOverlap({ x: 801, y: 499 }, { x: 800, y: 500 }, crowd, []);
  assert.ok(inWorld(p), JSON.stringify(p));
});

// 障害物の縁から ○ の半径以上離れているか。浮動小数の誤差は許す。
function clearOf(
  p: { x: number; y: number },
  polygon: readonly { x: number; y: number }[]
) {
  return distanceToPolygon(p, polygon) >= AVATAR_RADIUS - 1e-6;
}

const triangle = [
  { x: 600, y: 300 },
  { x: 900, y: 300 },
  { x: 750, y: 600 },
];

test('障害物の外で重ならない行き先は、そのまま使う', () => {
  const p = avoidOverlap(
    { x: 750, y: 700 },
    { x: 750, y: 900 },
    [],
    [triangle]
  );
  assert.deepEqual(p, { x: 750, y: 700 });
});

test('障害物に重なる行き先は、最も近い縁から ○ の半径だけ離す', () => {
  // 上の辺 (y = 300) の少し下を指すと、上へ押し出す。
  const top = avoidOverlap(
    { x: 750, y: 320 },
    { x: 750, y: 100 },
    [],
    [triangle]
  );
  assert.ok(
    Math.abs(top.x - 750) < 1e-9 &&
      Math.abs(top.y - (300 - AVATAR_RADIUS)) < 1e-9,
    JSON.stringify(top)
  );
  // 外から縁に近づきすぎたときも、縁から半径だけ離す。
  const near = avoidOverlap(
    { x: 750, y: 640 },
    { x: 750, y: 900 },
    [],
    [triangle]
  );
  assert.ok(
    Math.abs(distanceToPolygon(near, triangle) - AVATAR_RADIUS) < 1e-6,
    JSON.stringify(near)
  );
  // 角では、角から離れる向きに押し出す。
  const corner = avoidOverlap(
    { x: 560, y: 280 },
    { x: 400, y: 200 },
    [],
    [triangle]
  );
  assert.ok(clearOf(corner, triangle), JSON.stringify(corner));
});

test('障害物の中を指すと、障害物の外に置く', () => {
  for (const target of [
    { x: 750, y: 400 },
    { x: 700, y: 350 },
    { x: 760, y: 550 },
  ]) {
    const p = avoidOverlap(target, { x: 100, y: 100 }, [], [triangle]);
    assert.ok(
      clearOf(p, triangle),
      `${JSON.stringify(target)} → ${JSON.stringify(p)}`
    );
    // 遠くへは飛ばさない。
    assert.ok(
      distance(p, target) < 200,
      `${JSON.stringify(target)} → ${JSON.stringify(p)}`
    );
  }
});

test('壁に付いた障害物の中を指しても、平面の中の障害物の外に置く', () => {
  const wedge = [
    { x: 0, y: 410 },
    { x: 320, y: 500 },
    { x: 0, y: 590 },
  ];
  const p = avoidOverlap({ x: 20, y: 500 }, { x: 400, y: 200 }, [], [wedge]);
  assert.ok(inWorld(p) && clearOf(p, wedge), JSON.stringify(p));
});

test('障害物とほかの ○ の両方と重ならない位置に置く', () => {
  // 三角形の下の頂点のすぐ下に人がいて、その間を指す。
  const others = [{ x: 750, y: 720 }];
  const p = avoidOverlap({ x: 750, y: 640 }, { x: 750, y: 900 }, others, [
    triangle,
  ]);
  assert.ok(isFree(p, others, [triangle]) && inWorld(p), JSON.stringify(p));
  // 矢印キーのように少しずつ三角形の斜めの辺へ進むと、辺に沿って滑る。
  let q = { x: 600, y: 520 };
  for (let i = 0; i < 10; i++) {
    q = avoidOverlap({ x: q.x + 24, y: q.y }, q, [], [triangle]);
    assert.ok(clearOf(q, triangle), JSON.stringify(q));
  }
  assert.ok(q.y > 520, `辺に沿って下へ滑る ${JSON.stringify(q)}`);
});

// 辺の向き (度)。
function edgeAngles(polygon: readonly { x: number; y: number }[]) {
  return polygon.map((p, i) => {
    const q = polygon[(i + 1) % polygon.length];
    return (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI;
  });
}

// 2 つの向きの差を、平行 (0) から垂直 (90) までの角度で表す。
function lineGap(a: number, b: number) {
  const d = (((a - b) % 180) + 180) % 180;
  return Math.min(d, 180 - d);
}

test('地図の障害物: 壁から離れて散らばり、○ が周りを通れる', () => {
  assert.ok(OBSTACLES.length >= 2 && OBSTACLES.length <= 3);
  const pass = AVATAR_RADIUS * 2;
  for (const polygon of OBSTACLES) {
    for (const v of polygon) {
      assert.ok(
        v.x > pass &&
          v.x < WORLD_WIDTH - pass &&
          v.y > pass &&
          v.y < WORLD_HEIGHT - pass,
        `壁との間 ${JSON.stringify(v)}`
      );
    }
    // 差し渡しは ○ の直径の 1.5〜3 倍。
    const extent = Math.max(
      ...polygon.flatMap(a => polygon.map(b => distance(a, b)))
    );
    assert.ok(extent >= pass * 1.5 && extent <= pass * 3, `${extent}`);
  }
  for (let i = 0; i < OBSTACLES.length; i++) {
    for (let j = i + 1; j < OBSTACLES.length; j++) {
      const gap = Math.min(
        ...OBSTACLES[i].map(v => distanceToPolygon(v, OBSTACLES[j])),
        ...OBSTACLES[j].map(v => distanceToPolygon(v, OBSTACLES[i]))
      );
      assert.ok(gap > pass, `${i} と ${j} の間 ${gap.toFixed(0)}`);
    }
  }
  // 入室したときの位置を選ぶ範囲に、空いた位置が十分ある。
  const center = { x: WORLD_WIDTH / 2, y: WORLD_HEIGHT / 2 };
  let free = 0;
  let all = 0;
  for (let x = center.x - 220; x <= center.x + 220; x += 10) {
    for (let y = center.y - 220; y <= center.y + 220; y += 10) {
      if (distance({ x, y }, center) > 220) continue;
      all++;
      if (isFree({ x, y }, [], OBSTACLES)) free++;
    }
  }
  assert.ok(free / all > 0.4, `${free} / ${all}`);
});

test('地図の障害物: 凸で、水平や垂直の辺、直角、平行な向かい合う辺を含まない', () => {
  const margin = 15;
  for (const polygon of OBSTACLES) {
    const n = polygon.length;
    const angles = edgeAngles(polygon);
    for (const a of angles) {
      assert.ok(lineGap(a, 0) >= margin && lineGap(a, 90) >= margin, `辺 ${a}`);
    }
    // 頂点ごとに、前後の辺の外積の符号が揃えば凸。内角も見る。
    const turns = polygon.map((p, i) => {
      const a = polygon[(i + n - 1) % n];
      const b = polygon[(i + 1) % n];
      return (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x);
    });
    assert.ok(turns.every(t => t > 0) || turns.every(t => t < 0), '凸');
    // 内角は、前の辺から次の辺へ曲がる角度を 180 から引いたもの。
    for (let i = 0; i < n; i++) {
      const turn = (((angles[i] - angles[(i + n - 1) % n]) % 360) + 360) % 360;
      const interior = 180 - Math.min(turn, 360 - turn);
      assert.ok(Math.abs(interior - 90) >= margin, `内角 ${interior}`);
    }
    if (n === 4) {
      assert.ok(lineGap(angles[0], angles[2]) >= margin, '向かい合う辺');
      assert.ok(lineGap(angles[1], angles[3]) >= margin, '向かい合う辺');
    }
  }
});
