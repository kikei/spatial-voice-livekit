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
