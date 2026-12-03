import { gridLayout } from './grid.ts';
import { icon } from './icons.ts';

export type TileState = {
  /** タイルに出す名前。 */
  name: string;
  color: string;
  isSelf: boolean;
  /**
   * 並べる順。小さいものから並べ、同じなら id の順にする。タイルを作るときだけ
   * 使い、後から変えても並びは変えない。
   */
  rank: number;
  /** タイルに出す映像。カメラを切っているときなどは undefined。 */
  video: HTMLVideoElement | undefined;
  muted: boolean;
  speaking: boolean;
};

type Tile = {
  element: HTMLElement;
  name: HTMLElement;
  rank: number;
};

// タイルの間隔 (px)。
const TILE_GAP = 12;
// 領域の端に空ける幅 (px)。話している人のタイルの外側に描く線 (太さ 3 px、タイルから
// 2 px 離す) が、領域の端で切れないようにする。
const EDGE_SPACE = 5;

/**
 * 映像を 16:9 の長方形のタイルで並べる。枚数と領域の大きさに合わせて格子の列と行を
 * 変え、タイルがいちばん大きくなるようにする。映像の無い人のタイルには、名前と
 * 参加者の色の ○ だけを出す。
 */
export class TileView {
  private readonly container: HTMLElement;
  // タイルを入れる要素。幅を格子の列の数の分にし、ブラウザが折り返す位置を格子と揃える。
  private readonly grid: HTMLElement;
  private readonly tiles = new Map<string, Tile>();
  private readonly resizeObserver: ResizeObserver;

  constructor(container: HTMLElement) {
    this.container = container;
    this.grid = document.createElement('div');
    this.grid.className = 'tile-grid';
    this.grid.style.gap = `${TILE_GAP}px`;
    this.container.append(this.grid);
    this.resizeObserver = new ResizeObserver(() => this.layout());
    this.resizeObserver.observe(this.container);
  }

  /** id のタイルを作るか更新する。 */
  setTile(id: string, state: TileState): void {
    let tile = this.tiles.get(id);
    if (!tile) {
      tile = createTile(state.rank);
      this.insert(id, tile);
      this.layout();
    }
    const { element } = tile;
    element.style.setProperty('--color', state.color);
    element.classList.toggle('self', state.isSelf);
    element.classList.toggle('speaking', state.speaking);
    element.classList.toggle('muted', state.muted);
    element.classList.toggle('no-video', state.video === undefined);
    if (tile.name.textContent !== state.name)
      tile.name.textContent = state.name;
    showVideo(element, state.video);
  }

  removeTile(id: string): void {
    const tile = this.tiles.get(id);
    if (!tile) return;
    tile.element.remove();
    this.tiles.delete(id);
    this.layout();
  }

  /** すべてのタイルを消し、領域の大きさの監視をやめる。 */
  destroy(): void {
    this.resizeObserver.disconnect();
    this.grid.remove();
    this.tiles.clear();
  }

  // 並べる順の位置に入れる。並びは、タイルが加わるときと外れるときにしか変わらない。
  private insert(id: string, tile: Tile): void {
    this.tiles.set(id, tile);
    const order = [...this.tiles].sort(
      ([a, x], [b, y]) => x.rank - y.rank || (a < b ? -1 : a > b ? 1 : 0)
    );
    const next = order[order.findIndex(([other]) => other === id) + 1];
    this.grid.insertBefore(tile.element, next?.[1].element ?? null);
  }

  private layout(): void {
    const { width, height } = this.container.getBoundingClientRect();
    const grid = gridLayout(
      this.tiles.size,
      Math.max(0, width - EDGE_SPACE * 2),
      Math.max(0, height - EDGE_SPACE * 2),
      TILE_GAP
    );
    const gridWidth = grid.columns * grid.width + (grid.columns - 1) * TILE_GAP;
    this.container.style.setProperty('--tile-width', `${grid.width}px`);
    this.container.style.setProperty('--tile-height', `${grid.height}px`);
    this.grid.style.width = `${Math.max(0, gridWidth)}px`;
  }
}

function createTile(rank: number): Tile {
  const element = document.createElement('div');
  element.className = 'tile';
  // 映像の無いときに出す、参加者の色の ○。
  const ring = document.createElement('span');
  ring.className = 'tile-ring';
  const label = document.createElement('div');
  label.className = 'tile-label';
  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  const name = document.createElement('span');
  name.className = 'tile-name';
  const micOff = document.createElement('span');
  micOff.className = 'flag mic-off-flag';
  micOff.setAttribute('role', 'img');
  micOff.setAttribute('aria-label', 'マイクを切っている');
  micOff.title = 'マイクを切っている';
  micOff.innerHTML = icon('micOff');
  label.append(swatch, name, micOff);
  element.append(ring, label);
  return { element, name, rank };
}

// タイルの映像を video に替える。undefined なら映像を外す。
function showVideo(element: HTMLElement, video: HTMLVideoElement | undefined) {
  const current = element.querySelector('video');
  if (current && current !== video) current.remove();
  if (video && video.parentElement !== element) {
    element.prepend(video);
    // 文書から外した映像の要素は止まるので、入れ直したら再生し直す。すぐに外した
    // ときなどに再生の開始が中断されても差し支えない。
    video.play().catch(() => {});
  }
}
