import { ChatBubbleView } from './bubble.ts';
import type { ChatBubble } from './chat.ts';
import { gridLayout, splitLayout } from './grid.ts';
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
  /** 映像の左右を反転するか (自分の前面のカメラの映像)。 */
  mirror: boolean;
  muted: boolean;
  speaking: boolean;
  /** タイルの上に吹き出しで出す文。出さないときは undefined。 */
  chat: ChatBubble | undefined;
};

export type ScreenTileState = {
  /** 共有している人の名前。 */
  name: string;
  color: string;
  /** 自分の画面の共有か。自分の分は映像の代わりに、共有していることを出す。 */
  isSelf: boolean;
  /** 並べる順。カメラのタイルと同じ決め方。 */
  rank: number;
  /** タイルに出す映像。届くまでは undefined。 */
  video: HTMLVideoElement | undefined;
};

type Tile = {
  element: HTMLElement;
  name: HTMLElement;
  rank: number;
  /** チャットの吹き出し。カメラのタイルにだけある。 */
  bubble?: ChatBubbleView;
};

// タイルの間隔 (px)。
const TILE_GAP = 12;
// 領域の端に空ける幅 (px)。話している人のタイルの外側に描く線 (太さ 3 px、タイルから
// 2 px 離す) が、領域の端で切れないようにする。
const EDGE_SPACE = 5;
// 画面の共有があるときの、カメラのタイルの幅の下限 (px)。
const MIN_CAMERA_TILE_WIDTH = 160;

/**
 * 映像を 16:9 の長方形のタイルで並べる。枚数と領域の大きさに合わせて格子の列と行を
 * 変え、タイルがいちばん大きくなるようにする。映像の無い人のタイルには、名前と
 * 参加者の色の ○ だけを出す。画面の共有のタイルは、カメラのタイルより大きく先頭に
 * 出し、カメラのタイルはその下か右にまとめる。
 */
export class TileView {
  private readonly container: HTMLElement;
  // タイルを入れる要素。幅を格子の列の数の分にし、ブラウザが折り返す位置を格子と揃える。
  private readonly grid: HTMLElement;
  // 画面の共有のタイルを入れる要素。
  private readonly screenGrid: HTMLElement;
  private readonly tiles = new Map<string, Tile>();
  private readonly screens = new Map<string, Tile>();
  private readonly resizeObserver: ResizeObserver;

  constructor(container: HTMLElement) {
    this.container = container;
    this.container.style.gap = `${TILE_GAP}px`;
    this.screenGrid = document.createElement('div');
    this.screenGrid.className = 'tile-grid screen-grid';
    this.screenGrid.style.gap = `${TILE_GAP}px`;
    this.screenGrid.hidden = true;
    this.grid = document.createElement('div');
    this.grid.className = 'tile-grid';
    this.grid.style.gap = `${TILE_GAP}px`;
    this.container.append(this.screenGrid, this.grid);
    this.resizeObserver = new ResizeObserver(() => this.layout());
    this.resizeObserver.observe(this.container);
  }

  /** id のタイルを作るか更新する。 */
  setTile(id: string, state: TileState): void {
    let tile = this.tiles.get(id);
    if (!tile) {
      tile = createTile(state.rank);
      insert(this.tiles, this.grid, id, tile);
      this.layout();
    }
    const { element } = tile;
    element.style.setProperty('--color', state.color);
    element.classList.toggle('self', state.isSelf);
    element.classList.toggle('mirror', state.mirror);
    element.classList.toggle('speaking', state.speaking);
    element.classList.toggle('muted', state.muted);
    element.classList.toggle('no-video', state.video === undefined);
    if (tile.name.textContent !== state.name)
      tile.name.textContent = state.name;
    showVideo(element, state.video);
    tile.bubble?.set(state.chat);
  }

  removeTile(id: string): void {
    const tile = this.tiles.get(id);
    if (!tile) return;
    tile.bubble?.destroy();
    tile.element.remove();
    this.tiles.delete(id);
    this.layout();
  }

  /** id の人の画面の共有のタイルを作るか更新する。 */
  setScreenTile(id: string, state: ScreenTileState): void {
    let tile = this.screens.get(id);
    if (!tile) {
      tile = createScreenTile(state.rank);
      insert(this.screens, this.screenGrid, id, tile);
      this.layout();
    }
    const { element } = tile;
    element.style.setProperty('--color', state.color);
    element.classList.toggle('self', state.isSelf);
    const name = `${state.name} の画面`;
    if (tile.name.textContent !== name) tile.name.textContent = name;
    showVideo(element, state.video);
  }

  removeScreenTile(id: string): void {
    const tile = this.screens.get(id);
    if (!tile) return;
    tile.element.remove();
    this.screens.delete(id);
    this.layout();
  }

  /** すべてのタイルを消し、領域の大きさの監視をやめる。 */
  destroy(): void {
    this.resizeObserver.disconnect();
    for (const tile of this.tiles.values()) tile.bubble?.destroy();
    this.screenGrid.remove();
    this.grid.remove();
    this.tiles.clear();
    this.screens.clear();
    this.container.classList.remove('split-below', 'split-right');
  }

  private layout(): void {
    const rect = this.container.getBoundingClientRect();
    const width = Math.max(0, rect.width - EDGE_SPACE * 2);
    const height = Math.max(0, rect.height - EDGE_SPACE * 2);
    const split =
      this.screens.size > 0
        ? splitLayout(
            this.screens.size,
            this.tiles.size,
            width,
            height,
            TILE_GAP,
            MIN_CAMERA_TILE_WIDTH
          )
        : undefined;
    const camera =
      split?.camera ?? gridLayout(this.tiles.size, width, height, TILE_GAP);
    this.container.classList.toggle('split-below', split?.side === 'below');
    this.container.classList.toggle('split-right', split?.side === 'right');
    this.screenGrid.hidden = !split;
    this.container.style.setProperty('--tile-width', `${camera.width}px`);
    this.container.style.setProperty('--tile-height', `${camera.height}px`);
    this.grid.style.width = `${gridWidth(camera)}px`;
    if (split) {
      this.container.style.setProperty(
        '--screen-width',
        `${split.screen.width}px`
      );
      this.container.style.setProperty(
        '--screen-height',
        `${split.screen.height}px`
      );
      this.screenGrid.style.width = `${gridWidth(split.screen)}px`;
    }
    // 広げている吹き出しは画面に固定しているので、タイルの並びに合わせて置き直す。
    for (const tile of this.tiles.values()) tile.bubble?.refit();
  }
}

// 格子の幅 (列の数の分のタイルと、その間の間隔)。
function gridWidth(grid: { columns: number; width: number }): number {
  return Math.max(0, grid.columns * grid.width + (grid.columns - 1) * TILE_GAP);
}

// 並べる順の位置に入れる。並びは、タイルが加わるときと外れるときにしか変わらない。
function insert(
  tiles: Map<string, Tile>,
  grid: HTMLElement,
  id: string,
  tile: Tile
): void {
  tiles.set(id, tile);
  const order = [...tiles].sort(
    ([a, x], [b, y]) => x.rank - y.rank || (a < b ? -1 : a > b ? 1 : 0)
  );
  const next = order[order.findIndex(([other]) => other === id) + 1];
  grid.insertBefore(tile.element, next?.[1].element ?? null);
}

function createTile(rank: number): Tile {
  const element = document.createElement('div');
  element.className = 'tile';
  // 映像の無いときに出す、参加者の色の ○。
  const ring = document.createElement('span');
  ring.className = 'tile-ring';
  const { label, name } = createLabel();
  const micOff = document.createElement('span');
  micOff.className = 'flag mic-off-flag';
  micOff.setAttribute('role', 'img');
  micOff.setAttribute('aria-label', 'マイクを切っている');
  micOff.title = 'マイクを切っている';
  micOff.innerHTML = icon('micOff');
  label.append(micOff);
  element.append(ring, label);
  return { element, name, rank, bubble: new ChatBubbleView(element) };
}

function createScreenTile(rank: number): Tile {
  const element = document.createElement('div');
  element.className = 'tile screen';
  // 自分の画面の共有のタイルに、映像の代わりに出す文。
  const message = document.createElement('p');
  message.className = 'screen-message';
  const title = document.createElement('span');
  title.className = 'screen-message-title';
  title.textContent = '画面を共有しています';
  const audience = document.createElement('span');
  audience.textContent = '声が聞こえる距離の人の画面に出ます';
  const caution = document.createElement('span');
  caution.textContent = '部屋の誰に見られてもよいものだけを共有してください';
  message.append(title, audience, caution);
  const { label, name } = createLabel();
  element.append(message, label);
  return { element, name, rank };
}

// 左下に出す、参加者の色の印と名前。
function createLabel(): { label: HTMLElement; name: HTMLElement } {
  const label = document.createElement('div');
  label.className = 'tile-label';
  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  const name = document.createElement('span');
  name.className = 'tile-name';
  label.append(swatch, name);
  return { label, name };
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
