import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gridLayout } from '../src/grid.ts';

test('1 枚なら領域いっぱいの 16:9 にする', () => {
  assert.deepEqual(gridLayout(1, 1600, 900, 12), {
    columns: 1,
    rows: 1,
    width: 1600,
    height: 900,
  });
  // 横に長い領域では、高さに合わせる。
  assert.deepEqual(gridLayout(1, 1600, 450, 12), {
    columns: 1,
    rows: 1,
    width: 800,
    height: 450,
  });
});

test('横に並べるより縦に積む方が大きいときは、縦に積む', () => {
  // 872 × 710 の領域に 2 枚: 横に並べると幅 430、縦に積むと幅 620。
  assert.deepEqual(gridLayout(2, 872, 710, 12), {
    columns: 1,
    rows: 2,
    width: 620,
    height: 349,
  });
});

test('枚数に合わせて列と行を変え、領域に収める', () => {
  for (const count of [3, 4, 6, 10]) {
    const layout = gridLayout(count, 872, 710, 12);
    assert.ok(layout.columns * layout.rows >= count);
    assert.ok(layout.columns * layout.width + (layout.columns - 1) * 12 <= 872);
    assert.ok(layout.rows * layout.height + (layout.rows - 1) * 12 <= 710);
  }
  assert.deepEqual(gridLayout(10, 872, 710, 12), {
    columns: 3,
    rows: 4,
    width: 282,
    height: 159,
  });
  // 横に長い領域では、4 枚を 2 × 2 にする方が 4 × 1 より大きい。
  assert.equal(gridLayout(4, 1600, 500, 12).columns, 2);
});

test('0 枚や、領域が無いときは大きさを 0 にする', () => {
  assert.deepEqual(gridLayout(0, 800, 600, 12), {
    columns: 0,
    rows: 0,
    width: 0,
    height: 0,
  });
  assert.equal(gridLayout(3, 0, 0, 12).width, 0);
});
