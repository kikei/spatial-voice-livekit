import type { ChatBubble } from './chat.ts';
import { icon } from './icons.ts';
import { type LabelSide, placeLabels } from './labels.ts';
import {
  AVATAR_RADIUS,
  HEARING_DISTANCE,
  OBSTACLES,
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
  /** ○ のそばに短く出す文。出さないときは undefined。 */
  chat: ChatBubble | undefined;
};

// 矢印キー 1 回で動かす距離。Shift と合わせると 3 倍にする。
const KEY_STEP = 24;

// 地図の縁と平面の間に空ける幅 (px)。平面の外枠の線と、端にいる人の波紋が切れない
// ようにする。下は、いちばん下にいる人の ○ の下に出す名前の分も空ける。
const MARGIN = { side: 8, top: 8, bottom: 20 };
// ○ と名前の間 (px)。名前の置き方の CSS と合わせる。
const LABEL_GAP = 2;

/**
 * 平面と参加者の ○ を地図として描き、自分の ○ を動かす操作を受け取る。操作を
 * 受けると行き先の座標を onMoveSelf に渡す。○ の位置は呼び出し元が決めて反映する。
 */
export class PlaneView {
  private readonly plane: HTMLElement;
  private readonly world: HTMLElement;
  private readonly ring: HTMLElement;
  private readonly avatars = new Map<string, HTMLElement>();
  // 名前の置き場所を決めるのに使う、○ の位置と名前の側。
  private readonly positions = new Map<string, Point>();
  private readonly labelSides = new Map<string, LabelSide>();
  private labelFrame: number | undefined;
  // ○ のそばに出す文を入れる層。聞こえない人の ○ を薄くしても文は薄めないよう、
  // ○ と分け、どの ○ よりも上に重ねる。
  private readonly chatLayer: HTMLElement;
  private readonly chats = new Map<
    string,
    { element: HTMLElement; id: number }
  >();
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
    this.chatLayer = document.createElement('div');
    this.world.append(createObstacles(), this.ring, this.chatLayer);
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
      this.world.insertBefore(element, this.chatLayer);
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
      this.scheduleLabels();
    }
    const previous = this.positions.get(id);
    if (previous?.x !== x || previous?.y !== y) {
      this.positions.set(id, { x, y });
      this.scheduleLabels();
    }
    if (id === this.selfId) {
      this.selfPosition = state.position;
      this.ring.hidden = false;
      this.ring.style.transform = `translate(${x}px, ${y}px)`;
    }
    this.setChat(id, state);
  }

  removeAvatar(id: string): void {
    this.avatars.get(id)?.remove();
    this.avatars.delete(id);
    this.positions.delete(id);
    this.labelSides.delete(id);
    this.chats.get(id)?.element.remove();
    this.chats.delete(id);
    this.scheduleLabels();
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
    if (this.labelFrame !== undefined) cancelAnimationFrame(this.labelFrame);
    this.world.remove();
  }

  // ○ が動いたときなどに、名前の置き場所を次の描画の前に決め直す。何度呼んでも 1 回に
  // まとめる。
  private scheduleLabels(): void {
    if (this.labelFrame !== undefined) return;
    this.labelFrame = requestAnimationFrame(() => {
      this.labelFrame = undefined;
      this.placeLabels();
    });
  }

  // ○ が触れ合うほど近いと、○ の下の名前どうしが重なって読めないので、名前を
  // ほかの名前と ○ に重ならない側 (下、上、右、左の順) に置く。自分の名前を先に
  // 決め、ほかの人は ○ を描いた順にする。
  private placeLabels(): void {
    if (this.scale <= 0) return;
    const ids = [...this.avatars.keys()].sort(
      (a, b) => Number(b === this.selfId) - Number(a === this.selfId)
    );
    const inputs = ids.flatMap(id => {
      const label = this.avatars.get(id)?.querySelector<HTMLElement>('.name');
      const center = this.positions.get(id);
      // 名前の大きさは、縮める前の平面の座標の単位で測れる。
      return label && center
        ? [{ id, center, width: label.offsetWidth, height: label.offsetHeight }]
        : [];
    });
    const sides = placeLabels(inputs, AVATAR_RADIUS, LABEL_GAP / this.scale, {
      left: -MARGIN.side / this.scale,
      top: -MARGIN.top / this.scale,
      right: WORLD_WIDTH + MARGIN.side / this.scale,
      bottom: WORLD_HEIGHT + MARGIN.bottom / this.scale,
    });
    for (const [id, side] of sides) {
      this.labelSides.set(id, side);
      const label = this.avatars.get(id)?.querySelector<HTMLElement>('.name');
      if (label) label.dataset.side = side;
      const chat = this.chats.get(id);
      if (chat) chat.element.dataset.labelSide = side;
    }
  }

  // ○ の上に、文を 1 行で出す。地図は小さいので、長い文は途中で切る。
  private setChat(id: string, state: AvatarState): void {
    let chat = this.chats.get(id);
    if (!state.chat) {
      chat?.element.remove();
      this.chats.delete(id);
      return;
    }
    if (!chat) {
      const element = document.createElement('div');
      element.className = 'avatar-chat';
      element.dataset.labelSide = this.labelSides.get(id) ?? 'below';
      this.chatLayer.append(element);
      chat = { element, id: -1 };
      this.chats.set(id, chat);
    }
    if (chat.id !== state.chat.id) {
      chat.element.textContent = state.chat.text;
      chat.id = state.chat.id;
    }
    const { x, y } = state.position;
    chat.element.style.setProperty('--color', state.color);
    chat.element.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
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
    // 名前の大きさは画面の上で一定なので、平面の座標の単位では倍率で変わる。
    this.scheduleLabels();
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

// 障害物を、平面と同じ座標の SVG の多角形で描く。操作は下の平面に通す。
function createObstacles(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'obstacles');
  svg.setAttribute('width', String(WORLD_WIDTH));
  svg.setAttribute('height', String(WORLD_HEIGHT));
  svg.setAttribute('viewBox', `0 0 ${WORLD_WIDTH} ${WORLD_HEIGHT}`);
  svg.setAttribute('aria-hidden', 'true');
  for (const polygon of OBSTACLES) {
    const shape = document.createElementNS(ns, 'polygon');
    shape.setAttribute('points', polygon.map(p => `${p.x},${p.y}`).join(' '));
    svg.append(shape);
  }
  return svg;
}
