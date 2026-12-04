import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type LabelInput,
  type Rect,
  labelRect,
  placeLabels,
} from '../src/labels.ts';

// 地図の倍率 0.2 のときの大きさに近い値 (平面の座標の単位)。
const RADIUS = 60;
const GAP = 10;
const BOUNDS: Rect = { left: -40, top: -40, right: 1640, bottom: 1100 };

function label(id: string, x: number, y: number, width = 200): LabelInput {
  return { id, center: { x, y }, width, height: 65 };
}

function overlaps(a: Rect, b: Rect): boolean {
  return (
    Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
    Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)
  );
}

function rects(labels: LabelInput[]) {
  const sides = placeLabels(labels, RADIUS, GAP, BOUNDS);
  return labels.map(l => labelRect(l, sides.get(l.id)!, RADIUS, GAP));
}

function circleHit(rect: Rect, center: { x: number; y: number }) {
  const dx = Math.max(rect.left - center.x, 0, center.x - rect.right);
  const dy = Math.max(rect.top - center.y, 0, center.y - rect.bottom);
  return Math.hypot(dx, dy) < RADIUS;
}

function assertReadable(labels: LabelInput[]) {
  const placed = rects(labels);
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      assert.ok(
        !overlaps(placed[i], placed[j]),
        `${labels[i].id} と ${labels[j].id}`
      );
    }
    for (const other of labels) {
      if (other === labels[i]) continue;
      assert.ok(
        !circleHit(placed[i], other.center),
        `${labels[i].id} が ${other.id} の ○ に重なる`
      );
    }
  }
}

test('離れていれば、名前はどれも ○ の下に出す', () => {
  const sides = placeLabels(
    [label('a', 300, 300), label('b', 900, 300), label('c', 600, 700)],
    RADIUS,
    GAP,
    BOUNDS
  );
  assert.deepEqual([...sides.values()], ['below', 'below', 'below']);
});

test('横に触れ合う 2 人は、後の人の名前を下以外に移し、重ならない', () => {
  const labels = [label('a', 400, 500), label('b', 520, 500)];
  const sides = placeLabels(labels, RADIUS, GAP, BOUNDS);
  assert.equal(sides.get('a'), 'below');
  assert.notEqual(sides.get('b'), 'below');
  assertReadable(labels);
});

test('縦に触れ合う 2 人は、上の人の名前が下の人の ○ に重ならない', () => {
  const labels = [label('a', 400, 500), label('b', 400, 620)];
  assertReadable(labels);
});

test('触れ合って固まった 4 人の名前も、互いと ○ に重ならない', () => {
  const labels = [
    label('a', 800, 500),
    label('b', 920, 500),
    label('c', 860, 604),
    label('d', 740, 604),
  ];
  assertReadable(labels);
});

test('平面の端では、はみ出す側を選ばない', () => {
  // 下の端にいる人の名前は、下に出すと外にはみ出す。
  const bottom = label('a', 800, 1000);
  const sides = placeLabels([bottom], RADIUS, GAP, BOUNDS);
  assert.notEqual(sides.get('a'), 'below');
  // 右の端で横に並んだ 2 人は、右に出さない。
  const edge = [label('a', 1540, 500), label('b', 1420, 500)];
  const edgeSides = placeLabels(edge, RADIUS, GAP, BOUNDS);
  assert.ok([...edgeSides.values()].every(side => side !== 'right'));
});

test('四方を囲まれてどの側も重なるときも、名前の側を決める', () => {
  const labels = [
    label('center', 800, 500),
    label('right', 920, 500),
    label('left', 680, 500),
    label('up', 800, 380),
    label('down', 800, 620),
  ];
  const sides = placeLabels(labels, RADIUS, GAP, BOUNDS);
  assert.equal(sides.size, labels.length);
});
