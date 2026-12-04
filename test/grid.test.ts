import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gridLayout, splitLayout } from '../src/grid.ts';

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

test('画面の共有があるときは、画面の共有を大きく、カメラのタイルを下か右にまとめる', () => {
  const fits = (
    layout: ReturnType<typeof splitLayout>,
    w: number,
    h: number
  ) => {
    const size = (g: typeof layout.screen) => ({
      w: g.columns * g.width + (g.columns - 1) * 12,
      h: g.rows * g.height + (g.rows - 1) * 12,
    });
    const s = size(layout.screen);
    const c = size(layout.camera);
    return layout.side === 'below'
      ? Math.max(s.w, c.w) <= w && s.h + 12 + c.h <= h
      : s.w + 12 + c.w <= w && Math.max(s.h, c.h) <= h;
  };
  // 1280 × 800 の画面の領域 (862 × 700) に、画面の共有 1 枚とカメラ 3 枚。画面の共有は
  // 幅いっぱいにし、残りの高さにカメラのタイルを 1 行で並べる。
  const three = splitLayout(1, 3, 862, 700, 12, 160);
  assert.equal(three.side, 'below');
  assert.equal(three.screen.width, 862);
  assert.equal(three.camera.rows, 1);
  assert.ok(three.camera.width > 160);
  assert.ok(fits(three, 862, 700));
  // カメラ 10 枚でも、カメラのタイルの幅を 160 px 以上に保つ。
  const ten = splitLayout(1, 10, 862, 700, 12, 160);
  assert.ok(ten.camera.width >= 160);
  assert.ok(ten.screen.width > ten.camera.width * 3);
  assert.ok(fits(ten, 862, 700));
  // 横に長い領域では、カメラのタイルを右にまとめる。
  const wide = splitLayout(1, 3, 2130, 980, 12, 160);
  assert.equal(wide.side, 'right');
  assert.equal(wide.screen.height, 980);
  assert.ok(fits(wide, 2130, 980));
  // 画面の共有が 2 枚なら、画面の共有の領域に格子で並べる。
  const two = splitLayout(2, 4, 1500, 980, 12, 160);
  assert.equal(two.screen.columns * two.screen.rows >= 2, true);
  assert.ok(fits(two, 1500, 980));
  // どう分けてもカメラのタイルを 160 px にできない狭い領域では、半分ずつに分け、画面の
  // 共有が大きくなる方にする。縦長のスマートフォンでは、人数によらず下に並べる。
  const narrow = splitLayout(1, 10, 560, 320, 12, 160);
  assert.ok(narrow.camera.width > 0 && narrow.screen.width > 0);
  assert.ok(fits(narrow, 560, 320));
  for (const cameras of [4, 5, 6, 7, 10]) {
    const phone = splitLayout(1, cameras, 348, 459, 12, 160);
    assert.equal(phone.side, 'below');
    assert.equal(phone.screen.width, 348);
    assert.ok(fits(phone, 348, 459));
  }
});
