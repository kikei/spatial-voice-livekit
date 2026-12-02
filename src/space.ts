// 全員が同じ大きさの平面を共有し、各自の画面に合わせて拡大縮小して表示する。
// 画面の大きさで座標を変えると、人によって相手との距離が変わってしまう。
export const WORLD_WIDTH = 1600;
export const WORLD_HEIGHT = 1000;
export const AVATAR_RADIUS = 28;

// この距離までは最大の音量で聞こえる。
export const NEAR_DISTANCE = 120;
// この距離で音量が 0 になる。
export const HEARING_DISTANCE = 480;
// 購読を始める距離と止める距離。境目の近くで購読の開始と停止を繰り返さないよう、
// 止める距離を長くとる。どちらも音量が 0 になる距離より遠いので、購読の開始と
// 停止は音に表れない。
export const SUBSCRIBE_DISTANCE = 520;
export const UNSUBSCRIBE_DISTANCE = 600;
// 真横にいる相手でも、片方の耳だけから聞こえないよう定位を抑える。
const MAX_PAN = 0.6;

export type Point = { x: number; y: number };

/** 位置と、その位置を送った順番。番号の大きい方が新しい。 */
export type PositionUpdate = Point & { seq: number };

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * 距離に応じた音量を 0〜1 で返す。NEAR_DISTANCE までは 1、HEARING_DISTANCE
 * から先は 0 で、その間は距離の 2 乗の形で下げる。
 */
export function gainForDistance(d: number): number {
  if (d <= NEAR_DISTANCE) return 1;
  if (d >= HEARING_DISTANCE) return 0;
  const t = (d - NEAR_DISTANCE) / (HEARING_DISTANCE - NEAR_DISTANCE);
  return (1 - t) ** 2;
}

/**
 * 相手が自分から見て横方向に dx 離れているときの左右の定位を返す。
 * -1 が左、1 が右。
 */
export function panForOffset(dx: number): number {
  return clamp(dx / HEARING_DISTANCE, -1, 1) * MAX_PAN;
}

/**
 * 距離 d の相手の音声を購読すべきかを返す。subscribed には今購読を求めているか
 * を渡す。
 */
export function shouldSubscribe(d: number, subscribed: boolean): boolean {
  return d <= (subscribed ? UNSUBSCRIBE_DISTANCE : SUBSCRIBE_DISTANCE);
}

/** ○ が平面からはみ出さない位置に収める。 */
export function clampToWorld(p: Point): Point {
  return {
    x: clamp(p.x, AVATAR_RADIUS, WORLD_WIDTH - AVATAR_RADIUS),
    y: clamp(p.y, AVATAR_RADIUS, WORLD_HEIGHT - AVATAR_RADIUS),
  };
}

/** 入室したときの位置として、平面の中央付近の位置を返す。 */
export function randomSpawnPoint(random: () => number = Math.random): Point {
  const angle = random() * 2 * Math.PI;
  const radius = 60 + random() * 140;
  return clampToWorld({
    x: WORLD_WIDTH / 2 + Math.cos(angle) * radius,
    y: WORLD_HEIGHT / 2 + Math.sin(angle) * radius,
  });
}

/** 参加者の ○ の色。隣り合う番号の色の差が大きくなる順に並べる。 */
export const COLORS = [
  '#e6194b',
  '#4363d8',
  '#3cb44b',
  '#f58231',
  '#911eb4',
  '#42d4f4',
  '#f032e6',
  '#9a6324',
  '#469990',
  '#bfa600',
];

/**
 * 他の参加者が使っていない色の番号のうち最小のものを返す。全部使われていれば、
 * 使っている人の最も少ない色の番号を返す。
 */
export function pickColorIndex(used: Iterable<number>): number {
  const counts = new Array<number>(COLORS.length).fill(0);
  for (const index of used) {
    if (index >= 0 && index < COLORS.length) counts[index]++;
  }
  return counts.indexOf(Math.min(...counts));
}

/** 位置を、データ送信と参加者の属性に載せる文字列にする。 */
export function encodePosition(p: PositionUpdate): string {
  return JSON.stringify({
    x: Math.round(p.x),
    y: Math.round(p.y),
    s: p.seq,
  });
}

/**
 * 他の参加者から届いた位置の文字列を読む。形が正しくなければ undefined を返す。
 * 座標は平面の中に収める。
 */
export function decodePosition(text: string): PositionUpdate | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const { x, y, s } = value as Record<string, unknown>;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(s)) {
    return undefined;
  }
  return { ...clampToWorld({ x, y }), seq: s };
}

/** 属性に書いた色の番号を読む。範囲外や形の違う値なら undefined を返す。 */
export function decodeColorIndex(text: string | undefined): number | undefined {
  if (text === undefined || !/^\d+$/.test(text)) return undefined;
  const index = Number(text);
  return index < COLORS.length ? index : undefined;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
