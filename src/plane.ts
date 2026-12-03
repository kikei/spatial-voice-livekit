import { icon } from './icons.ts';
import {
  AVATAR_RADIUS,
  HEARING_DISTANCE,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  type Point,
} from './space.ts';

export type AvatarState = {
  name: string;
  color: string;
  position: Point;
  speaking: boolean;
  muted: boolean;
  /** 自分に聞こえる距離にいるか。自分の ○ では使わない。 */
  audible: boolean;
};

// 矢印キー 1 回で動かす距離。Shift と合わせると 3 倍にする。
const KEY_STEP = 24;

// 地図の縁と平面の間に空ける幅 (px)。平面の外枠の線と、端にいる人の波紋が切れない
// ようにする。下は、いちばん下にいる人の ○ の下に出す名前の分も空ける。
const MARGIN = { side: 8, top: 8, bottom: 20 };

/**
 * 平面と参加者の ○ を地図として描き、自分の ○ を動かす操作を受け取る。操作を
 * 受けると行き先の座標を onMoveSelf に渡す。○ の位置は呼び出し元が決めて反映する。
 */
export class PlaneView {
  private readonly plane: HTMLElement;
  private readonly world: HTMLElement;
  private readonly ring: HTMLElement;
  private readonly avatars = new Map<string, HTMLElement>();
  private readonly onMoveSelf: (p: Point) => void;
  private selfId: string | undefined;
  private selfPosition: Point | undefined;
  private scale = 1;
  private offsetX = 0;
  private offsetY = 0;
  private dragPointerId: number | undefined;
  private readonly resizeObserver: ResizeObserver;

  constructor(plane: HTMLElement, onMoveSelf: (p: Point) => void) {
    this.plane = plane;
    this.onMoveSelf = onMoveSelf;
    this.world = document.createElement('div');
    this.world.className = 'world';
    this.world.style.width = `${WORLD_WIDTH}px`;
    this.world.style.height = `${WORLD_HEIGHT}px`;
    this.world.style.setProperty('--avatar-radius', `${AVATAR_RADIUS}px`);
    this.ring = document.createElement('div');
    this.ring.className = 'hearing-ring';
    this.ring.style.width = `${HEARING_DISTANCE * 2}px`;
    this.ring.style.height = `${HEARING_DISTANCE * 2}px`;
    this.ring.style.margin = `${-HEARING_DISTANCE}px 0 0 ${-HEARING_DISTANCE}px`;
    this.ring.hidden = true;
    this.world.append(this.ring);
    this.plane.append(this.world);

    this.resizeObserver = new ResizeObserver(() => this.layout());
    this.resizeObserver.observe(this.plane);
    this.plane.addEventListener('pointerdown', this.handlePointerDown);
    this.plane.addEventListener('pointermove', this.handlePointerMove);
    this.plane.addEventListener('pointerup', this.handlePointerUp);
    this.plane.addEventListener('pointercancel', this.handlePointerUp);
    this.plane.addEventListener('lostpointercapture', this.handlePointerUp);
    window.addEventListener('keydown', this.handleKeyDown);
    this.layout();
  }

  /** id の ○ を作るか更新する。isSelf は最初に作るときだけ使う。 */
  setAvatar(id: string, state: AvatarState, isSelf = false): void {
    let element = this.avatars.get(id);
    if (!element) {
      element = this.createAvatar(isSelf);
      this.avatars.set(id, element);
      this.world.append(element);
      if (isSelf) this.selfId = id;
    }
    const { x, y } = state.position;
    element.style.transform = `translate(${x}px, ${y}px)`;
    element.style.setProperty('--color', state.color);
    element.classList.toggle('speaking', state.speaking);
    element.classList.toggle('muted', state.muted);
    element.classList.toggle('inaudible', !state.audible && id !== this.selfId);
    const label = element.querySelector<HTMLElement>('.name');
    if (label && label.textContent !== state.name) {
      label.textContent = state.name;
    }
    if (id === this.selfId) {
      this.selfPosition = state.position;
      this.ring.hidden = false;
      this.ring.style.transform = `translate(${x}px, ${y}px)`;
    }
  }

  removeAvatar(id: string): void {
    this.avatars.get(id)?.remove();
    this.avatars.delete(id);
  }

  /** 平面の表示と操作の受け取りをやめる。 */
  destroy(): void {
    this.resizeObserver.disconnect();
    this.plane.removeEventListener('pointerdown', this.handlePointerDown);
    this.plane.removeEventListener('pointermove', this.handlePointerMove);
    this.plane.removeEventListener('pointerup', this.handlePointerUp);
    this.plane.removeEventListener('pointercancel', this.handlePointerUp);
    this.plane.removeEventListener('lostpointercapture', this.handlePointerUp);
    window.removeEventListener('keydown', this.handleKeyDown);
    this.world.remove();
  }

  private createAvatar(isSelf: boolean): HTMLElement {
    const element = document.createElement('div');
    element.className = isSelf ? 'avatar self' : 'avatar';
    const dot = document.createElement('div');
    dot.className = 'dot';
    const badge = document.createElement('span');
    badge.className = 'mic-off';
    badge.innerHTML = icon('micOff');
    const label = document.createElement('div');
    label.className = 'name';
    element.append(dot, badge, label);
    return element;
  }

  /** 平面全体が画面に収まる最大の倍率で、中央に表示する。 */
  private layout(): void {
    const { width, height } = this.plane.getBoundingClientRect();
    const innerWidth = Math.max(0, width - MARGIN.side * 2);
    const innerHeight = Math.max(0, height - MARGIN.top - MARGIN.bottom);
    this.scale = Math.min(innerWidth / WORLD_WIDTH, innerHeight / WORLD_HEIGHT);
    this.offsetX = (width - WORLD_WIDTH * this.scale) / 2;
    this.offsetY = MARGIN.top + (innerHeight - WORLD_HEIGHT * this.scale) / 2;
    this.world.style.transform =
      `translate(${this.offsetX}px, ${this.offsetY}px) ` +
      `scale(${this.scale})`;
    // 線の幅と文字の大きさを、倍率によらず画面の上で同じに見せるのに使う。
    this.world.style.setProperty(
      '--inv-scale',
      String(this.scale > 0 ? 1 / this.scale : 1)
    );
  }

  private toWorld(event: PointerEvent): Point {
    const rect = this.plane.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left - this.offsetX) / this.scale,
      y: (event.clientY - rect.top - this.offsetY) / this.scale,
    };
  }

  // 平面のどこを押しても自分の ○ をそこへ移し、離すまで指に合わせて動かす。
  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || this.selfId === undefined) return;
    this.dragPointerId = event.pointerId;
    this.plane.setPointerCapture(event.pointerId);
    this.onMoveSelf(this.toWorld(event));
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.dragPointerId) return;
    // ボタンを離した通知を取りこぼしていたら、ドラッグを終える。
    if (event.buttons === 0) {
      this.dragPointerId = undefined;
      return;
    }
    this.onMoveSelf(this.toWorld(event));
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.dragPointerId) return;
    this.dragPointerId = undefined;
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.selfPosition) return;
    if (event.target instanceof HTMLInputElement) return;
    // 矢印キーで自分をスクロールさせる要素 (data-arrow-keys を付けたもの) に
    // フォーカスがあるときは、その要素に任せる。
    if (
      event.target instanceof Element &&
      event.target.closest('[data-arrow-keys]')
    ) {
      return;
    }
    // Alt や Cmd との組み合わせは、ブラウザの「戻る」などに任せる。
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const step = event.shiftKey ? KEY_STEP * 3 : KEY_STEP;
    const moves: Record<string, Point> = {
      ArrowLeft: { x: -step, y: 0 },
      ArrowRight: { x: step, y: 0 },
      ArrowUp: { x: 0, y: -step },
      ArrowDown: { x: 0, y: step },
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    this.onMoveSelf({
      x: this.selfPosition.x + move.x,
      y: this.selfPosition.y + move.y,
    });
  };
}
