import { type ChatBubble, splitLinks } from './chat.ts';

// 吹き出しから離れた後、消すまでに少なくとも待つ時間。
const LINGER_MS = 2500;
// 広げた吹き出しと、画面の下の端の間に空ける幅 (px)。
const VIEWPORT_MARGIN = 8;

/**
 * タイルの上の端に出すチャットの吹き出し。文は文字として入れ、HTML として読ませない。
 * http と https の URL だけをリンクにする。
 *
 * 吹き出しを持っている間 (マウスを載せている間、タッチの端末では吹き出しに触れてから
 * ほかの所に触れるまで) は、表示の時間が過ぎても消さず、高さで切った行も広げて全部
 * 見せる。持っている間に同じ人から届いた文は、前の文の下に足す。離すと、その時点で
 * 出すべき最新の文だけに戻し、表示の時間が過ぎていても、離してから LINGER_MS は残す。
 */
export class ChatBubbleView {
  private readonly tile: HTMLElement;
  private element: HTMLElement | undefined;
  // 吹き出しに出している文の id。持っている間に届いた文が足されて複数になる。
  private shownIds: number[] = [];
  // 呼び出し元がいま出すべきとしている文。
  private latest: ChatBubble | undefined;
  private held = false;
  private keepUntil = 0;
  private lingerTimer: number | undefined;

  constructor(tile: HTMLElement) {
    this.tile = tile;
  }

  /** 出す文を chat にする。undefined なら消す (持っている間と、離した直後を除く)。 */
  set(chat: ChatBubble | undefined): void {
    if (chat?.id === this.latest?.id) return;
    this.latest = chat;
    if (this.held && chat && !this.shownIds.includes(chat.id)) {
      this.append(chat);
      return;
    }
    this.sync();
  }

  /**
   * 広げている吹き出しを、タイルの今の位置と大きさに合わせて置き直す。タイルの並びが
   * 変わったときに呼ぶ。
   */
  refit(): void {
    if (!this.held || !this.element) return;
    const scrollTop = this.element.scrollTop;
    collapse(this.element);
    this.expand(this.element);
    this.element.scrollTop = scrollTop;
  }

  /** 吹き出しを消し、待っている処理をやめる。 */
  destroy(): void {
    window.clearTimeout(this.lingerTimer);
    document.removeEventListener('pointerdown', this.handleOutsideDown, true);
    window.removeEventListener('scroll', this.handleScroll, true);
    this.held = false;
    this.element?.remove();
    this.element = undefined;
  }

  // 持っていないときに、出すべき文に合わせる。
  private sync(): void {
    window.clearTimeout(this.lingerTimer);
    this.lingerTimer = undefined;
    if (this.held) return;
    if (this.latest) {
      if (this.shownIds.length !== 1 || this.shownIds[0] !== this.latest.id) {
        this.show(this.latest);
      }
      return;
    }
    const wait = this.keepUntil - performance.now();
    if (this.element && wait > 0) {
      this.lingerTimer = window.setTimeout(() => this.sync(), wait);
      return;
    }
    this.element?.remove();
    this.element = undefined;
    this.shownIds = [];
  }

  private show(chat: ChatBubble): void {
    this.element?.remove();
    const element = document.createElement('div');
    element.className = 'chat-bubble';
    element.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse') this.hold(false);
    });
    element.addEventListener('pointerleave', event => {
      if (event.pointerType === 'mouse') this.release();
    });
    // タッチとペンには載せる操作が無いので、触れたら持ち、ほかの所に触れたら離す。
    element.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'mouse') this.hold(true);
    });
    this.element = element;
    this.shownIds = [];
    this.append(chat);
    this.tile.append(element);
  }

  private append(chat: ChatBubble): void {
    if (!this.element) return;
    const message = document.createElement('p');
    message.className = 'chat-message';
    for (const part of splitLinks(chat.text)) {
      if (part.href === undefined) {
        message.append(part.text);
        continue;
      }
      const link = document.createElement('a');
      link.href = part.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = part.text;
      message.append(link);
    }
    this.element.append(message);
    this.shownIds.push(chat.id);
  }

  private hold(byTouch: boolean): void {
    if (byTouch) {
      document.addEventListener('pointerdown', this.handleOutsideDown, true);
    }
    if (this.held || !this.element) return;
    this.held = true;
    window.clearTimeout(this.lingerTimer);
    this.expand(this.element);
    // 広げた吹き出しは画面に固定するので、ページがスクロールしたら (縦長の画面など)
    // タイルに合わせて置き直す。
    window.addEventListener('scroll', this.handleScroll, {
      capture: true,
      passive: true,
    });
  }

  private release(): void {
    document.removeEventListener('pointerdown', this.handleOutsideDown, true);
    window.removeEventListener('scroll', this.handleScroll, true);
    if (!this.held) return;
    this.held = false;
    if (this.element) collapse(this.element);
    this.keepUntil = performance.now() + LINGER_MS;
    this.sync();
  }

  private readonly handleScroll = (): void => this.refit();

  private readonly handleOutsideDown = (event: PointerEvent): void => {
    if (event.target instanceof Node && this.element?.contains(event.target)) {
      return;
    }
    this.release();
  };

  // タイルの外にはみ出してもよいよう、画面に固定した位置に置き直し、高さの上限を
  // 画面の下の端までにする。それでも入りきらなければ、吹き出しの中でスクロールする。
  // 画面に固定するので、タイルが動いたら置き直す必要がある。
  private expand(element: HTMLElement): void {
    const rect = element.getBoundingClientRect();
    element.classList.add('expanded');
    element.style.top = `${rect.top}px`;
    element.style.left = `${rect.left}px`;
    element.style.width = `${rect.width}px`;
    element.style.maxHeight = `${Math.max(
      rect.height,
      window.innerHeight - rect.top - VIEWPORT_MARGIN
    )}px`;
  }
}

function collapse(element: HTMLElement): void {
  element.classList.remove('expanded');
  element.removeAttribute('style');
  element.scrollTop = 0;
}
