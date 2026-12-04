// 地図の ○ の名前を、ほかの名前や ○ と重ならない側に置く。

import type { Point } from './space.ts';

/** 名前を ○ のどちら側に出すか。 */
export type LabelSide = 'below' | 'above' | 'right' | 'left';
const SIDES: readonly LabelSide[] = ['below', 'above', 'right', 'left'];

/** 名前を置く ○ と、名前の大きさ。 */
export type LabelInput = {
  id: string;
  center: Point;
  width: number;
  height: number;
};

export type Rect = { left: number; top: number; right: number; bottom: number };

/**
 * 各 ○ の名前を出す側を決める。labels の順に、下、上、右、左の順で、先に置いた名前と
 * ほかの ○ のどちらとも重ならず、bounds からはみ出さない側を選ぶ。そういう側が無い
 * ときは、はみ出さない側のうち重なりの面積が最も小さい側にし、どの側もはみ出すときは
 * 下にする。radius は ○ の半径、gap は ○ と名前の間。
 */
export function placeLabels(
  labels: readonly LabelInput[],
  radius: number,
  gap: number,
  bounds: Rect
): Map<string, LabelSide> {
  const sides = new Map<string, LabelSide>();
  const placed: Rect[] = [];
  for (const label of labels) {
    let best: { side: LabelSide; rect: Rect; cost: number } | undefined;
    for (const side of SIDES) {
      const rect = labelRect(label, side, radius, gap);
      if (!inside(rect, bounds)) continue;
      let cost = 0;
      for (const other of placed) cost += overlapArea(rect, other);
      for (const other of labels) {
        if (other !== label && touchesCircle(rect, other.center, radius)) {
          // 円の縁にかかるだけで、正方形と重ならないときも、重なりとして数える。
          cost += Math.max(
            1,
            overlapArea(rect, circleBox(other.center, radius))
          );
        }
      }
      if (!best || cost < best.cost) best = { side, rect, cost };
      if (cost === 0) break;
    }
    const chosen = best ?? {
      side: 'below' as const,
      rect: labelRect(label, 'below', radius, gap),
    };
    sides.set(label.id, chosen.side);
    placed.push(chosen.rect);
  }
  return sides;
}

/** side に置いたときの名前の範囲。 */
export function labelRect(
  label: LabelInput,
  side: LabelSide,
  radius: number,
  gap: number
): Rect {
  const { x, y } = label.center;
  const { width: w, height: h } = label;
  switch (side) {
    case 'below':
      return box(x - w / 2, y + radius + gap, w, h);
    case 'above':
      return box(x - w / 2, y - radius - gap - h, w, h);
    case 'right':
      return box(x + radius + gap, y - h / 2, w, h);
    case 'left':
      return box(x - radius - gap - w, y - h / 2, w, h);
  }
}

function box(left: number, top: number, width: number, height: number): Rect {
  return { left, top, right: left + width, bottom: top + height };
}

function inside(rect: Rect, bounds: Rect): boolean {
  return (
    rect.left >= bounds.left &&
    rect.top >= bounds.top &&
    rect.right <= bounds.right &&
    rect.bottom <= bounds.bottom
  );
}

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

// 長方形が円にかかるか。円の中心から長方形の最も近い点までの距離で見る。
function touchesCircle(rect: Rect, center: Point, radius: number): boolean {
  const dx = Math.max(rect.left - center.x, 0, center.x - rect.right);
  const dy = Math.max(rect.top - center.y, 0, center.y - rect.bottom);
  return Math.hypot(dx, dy) < radius;
}

// 重なりの面積を測るときの、円の代わりの正方形 (面積が円と同じ)。
function circleBox(center: Point, radius: number): Rect {
  const half = (radius * Math.sqrt(Math.PI)) / 2;
  return box(center.x - half, center.y - half, half * 2, half * 2);
}
