import { icon } from './icons.ts';

export type RosterState = {
  /** 行に出す名前。 */
  name: string;
  color: string;
  isSelf: boolean;
  /** 位置が届いていて、平面に ○ を出しているか。 */
  onPlane: boolean;
  muted: boolean;
  cameraOn: boolean;
  speaking: boolean;
};

type Row = {
  element: HTMLElement;
  name: HTMLElement;
  offPlane: HTMLElement;
  tech: HTMLElement;
};

/**
 * 参加者のリストを描く。自分を先頭に、ほかの参加者を入室した順に並べる。各行には
 * 名前と状態の印を出し、その下に技術の情報を等幅の小さな文字で出す。位置を
 * 送ってこない参加者にも行を作り、平面に出ていないことを示す。
 */
export class RosterView {
  private readonly list: HTMLElement;
  private readonly count: HTMLElement;
  private readonly rows = new Map<string, Row>();

  constructor(list: HTMLElement, count: HTMLElement) {
    this.list = list;
    this.count = count;
  }

  /** id の行を作るか更新する。 */
  setEntry(id: string, state: RosterState): void {
    let row = this.rows.get(id);
    if (!row) {
      row = createRow();
      this.rows.set(id, row);
      if (state.isSelf) {
        this.list.prepend(row.element);
      } else {
        this.list.append(row.element);
      }
      this.updateCount();
    }
    const { element } = row;
    element.style.setProperty('--color', state.color);
    element.classList.toggle('self', state.isSelf);
    element.classList.toggle('off-plane', !state.onPlane);
    element.classList.toggle('speaking', state.speaking);
    element.classList.toggle('muted', state.muted);
    element.classList.toggle('camera-off', !state.cameraOn);
    if (row.name.textContent !== state.name) row.name.textContent = state.name;
    row.offPlane.hidden = state.onPlane;
  }

  /** id の行の技術の情報を、1 行ずつの文字列で替える。 */
  setTech(id: string, lines: readonly string[]): void {
    const row = this.rows.get(id);
    if (!row) return;
    const text = lines.join('\n');
    if (row.tech.textContent !== text) row.tech.textContent = text;
  }

  removeEntry(id: string): void {
    this.rows.get(id)?.element.remove();
    this.rows.delete(id);
    this.updateCount();
  }

  /** すべての行を消す。 */
  clear(): void {
    for (const row of this.rows.values()) row.element.remove();
    this.rows.clear();
    this.count.textContent = '';
  }

  private updateCount(): void {
    this.count.textContent = `${this.rows.size} 人`;
  }
}

function createRow(): Row {
  const element = document.createElement('li');
  element.className = 'roster-row';
  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  const name = document.createElement('span');
  name.className = 'roster-name';
  const micOff = flag('mic-off-flag', 'micOff', 'マイクを切っている');
  const cameraOff = flag('camera-off-flag', 'cameraOff', 'カメラを切っている');
  const offPlane = document.createElement('span');
  offPlane.className = 'off-plane-flag';
  offPlane.textContent = '平面に出ていない';
  const tech = document.createElement('pre');
  tech.className = 'tech';
  element.append(swatch, name, micOff, cameraOff, offPlane, tech);
  return { element, name, offPlane, tech };
}

function flag(
  className: string,
  iconName: 'micOff' | 'cameraOff',
  label: string
): HTMLElement {
  const element = document.createElement('span');
  element.className = `flag ${className}`;
  element.setAttribute('role', 'img');
  element.setAttribute('aria-label', label);
  element.title = label;
  element.innerHTML = icon(iconName);
  return element;
}
