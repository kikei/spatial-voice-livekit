/** タイルを並べる格子の列と行の数と、タイル 1 枚の幅と高さ (px)。 */
export type GridLayout = {
  columns: number;
  rows: number;
  width: number;
  height: number;
};

/**
 * count 枚のタイル (幅 / 高さ が aspect) を、幅 width、高さ height の領域に間隔 gap で
 * 並べるとき、タイルがいちばん大きくなる列の数を選ぶ。同じ大きさなら列の少ない方を
 * 選ぶ。幅と高さは小数点以下を切り捨て、領域からはみ出さないようにする。
 */
export function gridLayout(
  count: number,
  width: number,
  height: number,
  gap: number,
  aspect = 16 / 9
): GridLayout {
  let best: GridLayout = { columns: 0, rows: 0, width: 0, height: 0 };
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const tileWidth = Math.min(
      (width - gap * (columns - 1)) / columns,
      ((height - gap * (rows - 1)) / rows) * aspect
    );
    if (tileWidth > best.width) {
      best = { columns, rows, width: tileWidth, height: tileWidth / aspect };
    }
  }
  return {
    ...best,
    width: Math.floor(best.width),
    height: Math.floor(best.height),
  };
}

/** 画面の共有のタイルとカメラのタイルを分けて並べるときの、置き方と 2 つの格子。 */
export type SplitLayout = {
  /** カメラのタイルを、画面の共有のタイルの下に置くか ('below')、右に置くか ('right')。 */
  side: 'below' | 'right';
  screen: GridLayout;
  camera: GridLayout;
};

// 分け方を試すときに、画面の共有の領域の長さを変える幅 (px)。
const SPLIT_STEP = 4;

/**
 * 画面の共有のタイル screens 枚とカメラのタイル cameras 枚を、幅 width、高さ height の
 * 領域に分けて並べる。カメラのタイルは、画面の共有のタイルの下か右にまとめる。カメラの
 * タイルの幅を minCameraWidth 以上に保てる分け方のうち、画面の共有のタイルがいちばん
 * 大きくなるものを選び、同じならカメラのタイルが大きい方を選ぶ。どう分けても保てない
 * ときは、領域を半分ずつに分け、下と右のうち画面の共有のタイルが大きくなる方にする。
 */
export function splitLayout(
  screens: number,
  cameras: number,
  width: number,
  height: number,
  gap: number,
  minCameraWidth: number
): SplitLayout {
  let best: SplitLayout | undefined;
  let fallback: SplitLayout | undefined;
  // 画面の共有のタイルが大きい方を、同じならカメラのタイルが大きい方を、よりよいとする。
  const better = (a: SplitLayout, b: SplitLayout | undefined) =>
    !b ||
    a.screen.width > b.screen.width ||
    (a.screen.width === b.screen.width && a.camera.width > b.camera.width);
  for (const side of ['below', 'right'] as const) {
    const total = side === 'below' ? height : width;
    // 画面の共有の領域は、領域の半分より小さくしない。
    const half = Math.floor(total / 2);
    for (let length = half; length <= total - gap; length += SPLIT_STEP) {
      const rest = total - length - gap;
      const candidate: SplitLayout =
        side === 'below'
          ? {
              side,
              screen: gridLayout(screens, width, length, gap),
              camera: gridLayout(cameras, width, rest, gap),
            }
          : {
              side,
              screen: gridLayout(screens, length, height, gap),
              camera: gridLayout(cameras, rest, height, gap),
            };
      if (length === half && better(candidate, fallback)) fallback = candidate;
      if (candidate.camera.width >= minCameraWidth && better(candidate, best)) {
        best = candidate;
      }
    }
  }
  const empty = { columns: 0, rows: 0, width: 0, height: 0 };
  return best ?? fallback ?? { side: 'below', screen: empty, camera: empty };
}
