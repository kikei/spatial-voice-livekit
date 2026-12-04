// 全員が同じ大きさの平面を共有し、各自の画面に合わせて拡大縮小して表示する。
// 画面の大きさで座標を変えると、人によって相手との距離が変わってしまう。
export const WORLD_WIDTH = 1600;
export const WORLD_HEIGHT = 1000;
// ○ の半径。直径を最大の音量で聞こえる距離と同じにし、○ が触れ合っていれば最大の
// 音量で聞こえるようにする。
export const AVATAR_RADIUS = 60;

// この距離までは最大の音量で聞こえる。
export const NEAR_DISTANCE = 120;
// この距離で音量が 0 になる。
export const HEARING_DISTANCE = 480;
// 購読を始める距離と止める距離。境目の近くで購読の開始と停止を繰り返さないよう、
// 止める距離を長くとる。どちらも音量が 0 になる距離より遠いので、購読の開始と
// 停止は音に表れない。
export const SUBSCRIBE_DISTANCE = 520;
export const UNSUBSCRIBE_DISTANCE = 600;
// 映像のタイルを出し始める距離。タイルは声が聞こえる人にだけ出し、音量が 0 になる
// 距離 (HEARING_DISTANCE) で外す。境目の近くで出したり外したりを繰り返さないよう、
// 出し始める距離を 40 だけ短くとる。この距離での音量は約 0.012 (約 -38 dB)。
export const TILE_DISTANCE = 440;
// 受ける映像の層の上限を変える距離。声と同じく、遠い人ほど映像も粗くする。近い相手
// (VIDEO_NEAR_DISTANCE より近く、音量が約 0.6 より大きい) からは大きい層を、遠い相手
// (VIDEO_FAR_DISTANCE より遠く、音量が約 0.15 より小さい) からは小さい層を受ける。
// 境目の近くで層の切り替えを繰り返さないよう、タイルと同じく合わせて 40 の幅を持たせ、
// 遠ざかるときは境目 + 20、近づくときは境目 - 20 で切り替える。
export const VIDEO_NEAR_DISTANCE = 200;
export const VIDEO_FAR_DISTANCE = 340;
export const VIDEO_TIER_MARGIN = 20;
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

/**
 * 距離 d の相手のタイルを出すべきかを返す。shown には今タイルを出しているかを渡す。
 * 出すのは音量が 0 より大きい距離だけ。
 */
export function shouldShowTile(d: number, shown: boolean): boolean {
  return d < (shown ? HEARING_DISTANCE : TILE_DISTANCE);
}

/** 受ける映像の層の上限を決める、相手との距離の段階。 */
export type VideoTier = 'near' | 'middle' | 'far';
const VIDEO_TIERS: readonly VideoTier[] = ['near', 'middle', 'far'];

/**
 * 距離 d の相手の映像の段階を返す。current には今の段階を渡す。境目を遠ざかる向きに
 * 越えるには境目 + VIDEO_TIER_MARGIN、近づく向きに越えるには境目 - VIDEO_TIER_MARGIN
 * まで動く必要がある。距離が数でないときは遠いとする。
 */
export function videoTierFor(d: number, current: VideoTier): VideoTier {
  if (Number.isNaN(d)) return 'far';
  const index = VIDEO_TIERS.indexOf(current);
  let tier = 0;
  [VIDEO_NEAR_DISTANCE, VIDEO_FAR_DISTANCE].forEach((boundary, k) => {
    const threshold =
      index <= k ? boundary + VIDEO_TIER_MARGIN : boundary - VIDEO_TIER_MARGIN;
    if (d >= threshold) tier++;
  });
  return VIDEO_TIERS[tier];
}

/** ○ が平面からはみ出さない位置に収める。 */
export function clampToWorld(p: Point): Point {
  return {
    x: clamp(p.x, AVATAR_RADIUS, WORLD_WIDTH - AVATAR_RADIUS),
    y: clamp(p.y, AVATAR_RADIUS, WORLD_HEIGHT - AVATAR_RADIUS),
  };
}

/** 平面の座標で表した多角形。頂点を順に並べる。 */
export type Polygon = readonly Point[];

// 地図に置く障害物。全員の画面で同じにする。中央付近に全員が 1 か所で固まりにくくする
// ために、壁から離して 3 つ散らばらせ、それぞれの周りに何人か集まれる大きさ (差し渡しが
// ○ の直径の 1.8〜2.6 倍) にする。障害物どうしと、障害物と壁の間は、○ が通れる幅 (直径 120
// より広い) を空ける。どれも凸の多角形で、置かれた物に見えるよう、水平や垂直の辺と直角を
// 含めず、四角形は向かい合う辺を平行にしない。
export const OBSTACLES: readonly Polygon[] = [
  // 中央の少し下の三角形。入室したときの位置の近くで、全員が 1 つに固まるのを崩す。
  [
    { x: 692, y: 443 },
    { x: 908, y: 522 },
    { x: 770, y: 656 },
  ],
  // 左上の小さめの四角形。
  [
    { x: 377, y: 162 },
    { x: 503, y: 343 },
    { x: 399, y: 380 },
    { x: 321, y: 315 },
  ],
  // 右上の大きめの四角形。
  [
    { x: 1256, y: 167 },
    { x: 1334, y: 383 },
    { x: 1212, y: 469 },
    { x: 1078, y: 421 },
  ],
];

// ○ どうしが重ならないときの、中心の間の最短の距離 (○ の直径)。
const MIN_GAP = AVATAR_RADIUS * 2;
// 押し出しを繰り返す回数の上限。何人かの ○ や障害物に挟まれたとき、1 つから押し出した
// 先が別のものと重なることがあるので、繰り返して離す。
const PUSH_ITERATIONS = 8;
// 押し出しきれないとき、空いた位置を target の周りで探す刻みと、探す範囲 (平面の座標)。
const SEARCH_STEP = 12;
const SEARCH_RADIUS = 800;
// 浮動小数の誤差で、触れ合う位置を重なりとみなさないための幅。
const GAP_TOLERANCE = 1e-6;

/**
 * ○ を target へ動かすときの行き先を返す。others の ○ か obstacles の障害物と重なる
 * ときは、重ならない位置まで押し出す。○ からは、相手の中心から離れる向きに、触れ合う
 * 位置まで押し出す (target が相手の中心と同じ点なら、from (動かす前の位置) の側へ)。
 * 障害物からは、障害物の縁の最も近い点から離れる向きに押し出す (中を指したときは、
 * 最も近い縁の外へ)。行き先は平面の中に収める。平面の端や、○ と障害物の間で押し
 * 出しきれないときは、target に最も近い空いた位置を探して返す (刻み SEARCH_STEP の
 * おおよその位置)。近くに空いた位置が無ければ、重なったままの位置を返す。
 */
export function avoidOverlap(
  target: Point,
  from: Point,
  others: readonly Point[],
  obstacles: readonly Polygon[]
): Point {
  let p = clampToWorld(target);
  for (let i = 0; i < PUSH_ITERATIONS; i++) {
    const pushed =
      pushOutOfObstacles(p, obstacles) ?? pushOutOfOthers(p, from, others);
    if (!pushed) return p;
    p = clampToWorld(pushed);
  }
  if (isFree(p, others, obstacles)) return p;
  return nearestFree(target, others, obstacles) ?? p;
}

/**
 * 半径 AVATAR_RADIUS の ○ を p に置いたとき、others の ○ とも obstacles の障害物とも
 * 重ならないか。触れ合うだけなら重ならないとする。
 */
export function isFree(
  p: Point,
  others: readonly Point[],
  obstacles: readonly Polygon[]
): boolean {
  return (
    !others.some(o => overlaps(p, o)) &&
    !obstacles.some(polygon => overlapsPolygon(p, polygon))
  );
}

/**
 * 点 p から多角形 polygon までの距離。p が多角形の中なら 0。
 */
export function distanceToPolygon(p: Point, polygon: Polygon): number {
  return insidePolygon(p, polygon)
    ? 0
    : distance(p, closestOnEdges(p, polygon));
}

function overlaps(a: Point, b: Point): boolean {
  return distance(a, b) < MIN_GAP - GAP_TOLERANCE;
}

function overlapsPolygon(p: Point, polygon: Polygon): boolean {
  return distanceToPolygon(p, polygon) < AVATAR_RADIUS - GAP_TOLERANCE;
}

// p に置いた ○ が重なる障害物があれば、1 つ目から押し出した位置。無ければ undefined。
function pushOutOfObstacles(
  p: Point,
  obstacles: readonly Polygon[]
): Point | undefined {
  const polygon = obstacles.find(o => overlapsPolygon(p, o));
  if (!polygon) return undefined;
  const edge = closestOnEdges(p, polygon);
  // 外にいるときは縁の点から p へ向かう向き、中にいるときはその逆の向きが外向き。
  // p がちょうど縁の上にあるときは、多角形の重心から離れる向きにする。
  const toP = unit(p, edge);
  const away = toP
    ? insidePolygon(p, polygon)
      ? { x: -toP.x, y: -toP.y }
      : toP
    : (unit(p, centroid(polygon)) ?? { x: 1, y: 0 });
  return {
    x: edge.x + away.x * AVATAR_RADIUS,
    y: edge.y + away.y * AVATAR_RADIUS,
  };
}

// p に置いた ○ が重なる ○ があれば、1 つ目から押し出した位置。無ければ undefined。
function pushOutOfOthers(
  p: Point,
  from: Point,
  others: readonly Point[]
): Point | undefined {
  const other = others.find(o => overlaps(p, o));
  if (!other) return undefined;
  const away = unit(p, other) ?? unit(from, other) ?? { x: 1, y: 0 };
  return { x: other.x + away.x * MIN_GAP, y: other.y + away.y * MIN_GAP };
}

// target の周りを近い順に回り、平面の中で何とも重ならない、target に最も近い位置を
// 探す。SEARCH_RADIUS の中に無ければ undefined。
function nearestFree(
  target: Point,
  others: readonly Point[],
  obstacles: readonly Polygon[]
): Point | undefined {
  const center = clampToWorld(target);
  for (let r = SEARCH_STEP; r <= SEARCH_RADIUS; r += SEARCH_STEP) {
    const steps = Math.ceil((2 * Math.PI * r) / SEARCH_STEP);
    let best: Point | undefined;
    for (let k = 0; k < steps; k++) {
      const angle = (k / steps) * 2 * Math.PI;
      const candidate = {
        x: center.x + Math.cos(angle) * r,
        y: center.y + Math.sin(angle) * r,
      };
      const clamped = clampToWorld(candidate);
      if (clamped.x !== candidate.x || clamped.y !== candidate.y) continue;
      if (!isFree(candidate, others, obstacles)) continue;
      if (!best || distance(candidate, target) < distance(best, target)) {
        best = candidate;
      }
    }
    if (best) return best;
  }
  return undefined;
}

// 多角形の辺の上で、p に最も近い点。
function closestOnEdges(p: Point, polygon: Polygon): Point {
  let best = polygon[0];
  let bestDistance = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;
    const t =
      lengthSquared > 0
        ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared, 0, 1)
        : 0;
    const q = { x: a.x + dx * t, y: a.y + dy * t };
    const d = distance(p, q);
    if (d < bestDistance) {
      best = q;
      bestDistance = d;
    }
  }
  return best;
}

// p が多角形の中にあるか (縁の上は、どちらとも限らない)。
function insidePolygon(p: Point, polygon: Polygon): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function centroid(polygon: Polygon): Point {
  const sum = polygon.reduce((s, q) => ({ x: s.x + q.x, y: s.y + q.y }), {
    x: 0,
    y: 0,
  });
  return { x: sum.x / polygon.length, y: sum.y / polygon.length };
}

// origin から p へ向かう長さ 1 の向き。同じ点なら undefined。
function unit(p: Point, origin: Point): Point | undefined {
  const d = distance(p, origin);
  return d > 0
    ? { x: (p.x - origin.x) / d, y: (p.y - origin.y) / d }
    : undefined;
}

// 入室したときの位置を選ぶ範囲 (平面の中央からの距離)。この中の 2 点は、声が聞こえる
// 距離 (HEARING_DISTANCE) より近い。
const SPAWN_RADIUS = 220;
const SPAWN_TRIES = 60;

/**
 * 入室したときの位置を、平面の中央付近から選ぶ。obstacles と重ならず、others の ○
 * とも重ならない位置を選ぶ。○ と重ならない位置が見つからなければ、others から最も
 * 離れた候補を、重ならない位置まで押し出して返す。
 */
export function spawnPoint(
  others: readonly Point[],
  obstacles: readonly Polygon[],
  random: () => number = Math.random
): Point {
  let best: Point | undefined;
  let bestGap = -Infinity;
  for (let i = 0; i < SPAWN_TRIES; i++) {
    const angle = random() * 2 * Math.PI;
    const radius = random() * SPAWN_RADIUS;
    const candidate = clampToWorld({
      x: WORLD_WIDTH / 2 + Math.cos(angle) * radius,
      y: WORLD_HEIGHT / 2 + Math.sin(angle) * radius,
    });
    if (obstacles.some(polygon => overlapsPolygon(candidate, polygon))) {
      continue;
    }
    const gap = Math.min(...others.map(o => distance(o, candidate)));
    if (gap >= MIN_GAP) return candidate;
    if (gap > bestGap) {
      best = candidate;
      bestGap = gap;
    }
  }
  const fallback = best ?? { x: WORLD_WIDTH / 2, y: WORLD_HEIGHT / 2 };
  return avoidOverlap(fallback, fallback, others, obstacles);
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
