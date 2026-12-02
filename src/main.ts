import {
  DisconnectReason,
  LocalAudioTrack,
  type Participant,
  RemoteAudioTrack,
  RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  Room,
  RoomEvent,
  Track,
  createLocalAudioTrack,
} from 'livekit-client';
import { SpatialPlayback } from './audio.ts';
import { PlaneView } from './plane.ts';
import {
  COLORS,
  clampToWorld,
  decodeColorIndex,
  decodePosition,
  distance,
  encodePosition,
  gainForDistance,
  panForOffset,
  pickColorIndex,
  randomSpawnPoint,
  shouldSubscribe,
  type Point,
  type PositionUpdate,
} from './space.ts';
import './style.css';

const POSITION_TOPIC = 'position';
const POSITION_ATTRIBUTE = 'position';
const COLOR_ATTRIBUTE = 'color';
// 動かしている間に位置を送る最短の間隔。
const SEND_INTERVAL_MS = 100;
// 動きが止まってからこの時間が経ったら、位置を参加者の属性に書く。
const SETTLE_DELAY_MS = 400;
const NAME_STORAGE_KEY = 'spatial-voice-livekit:name';
const DEBUG = new URLSearchParams(location.search).has('debug');

type Remote = {
  participant: RemoteParticipant;
  position?: PositionUpdate;
  colorIndex?: number;
  playback?: SpatialPlayback;
  speaking: boolean;
};

/**
 * 部屋への 1 回の接続。位置の配布、距離による音量と購読の切り替え、平面の表示を
 * 受け持つ。終わったときは onEnd を呼ぶ。
 */
class Session {
  readonly room = new Room();
  private readonly context: AudioContext;
  private readonly micTrack: LocalAudioTrack;
  private readonly view: PlaneView;
  private readonly remotes = new Map<string, Remote>();
  private readonly onEnd: (message?: string) => void;
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();
  private position: PositionUpdate = { ...randomSpawnPoint(), seq: 0 };
  private colorIndex = 0;
  private speaking = false;
  private lastSentAt = 0;
  private sendTimer: number | undefined;
  private settleTimer: number | undefined;
  private debugTimer: number | undefined;
  private connected = false;
  private leaving = false;
  private ended = false;

  constructor(
    context: AudioContext,
    micTrack: LocalAudioTrack,
    plane: HTMLElement,
    onEnd: (message?: string) => void
  ) {
    this.context = context;
    this.micTrack = micTrack;
    this.onEnd = onEnd;
    this.view = new PlaneView(plane, p => this.moveSelf(p));
    this.registerRoomEvents();
  }

  async connect(url: string, token: string): Promise<void> {
    await this.room.connect(url, token, { autoSubscribe: false });
    const local = this.room.localParticipant;
    const usedColors: number[] = [];
    for (const participant of this.room.remoteParticipants.values()) {
      this.addRemote(participant);
      const colorIndex = this.remotes.get(participant.identity)?.colorIndex;
      if (colorIndex !== undefined) usedColors.push(colorIndex);
    }
    this.colorIndex = pickColorIndex(usedColors);
    this.connected = true;
    this.renderSelf();
    this.updateCount();
    // 書き込みに失敗しても入室は続け、警告だけ出す。書き込みが終わる前に ○ を
    // 動かすと、後の書き込みが値を上書きし、この書き込みは完了を待つ間に時間切れ
    // になる。
    await this.saveAttributes().catch(error =>
      console.warn('属性を書けませんでした', error)
    );
    await local.publishTrack(this.micTrack, {
      source: Track.Source.Microphone,
    });
    if (DEBUG) this.startDebugPanel();
  }

  /** 部屋から出る。 */
  async leave(): Promise<void> {
    this.leaving = true;
    await this.room.disconnect();
    // 切断のイベントが来たかどうかによらず片付ける。片付けは 1 回だけ行う。
    this.end(undefined);
  }

  /** 利用者の操作で部屋から出ようとしているか。 */
  get isLeaving(): boolean {
    return this.leaving;
  }

  async toggleMute(): Promise<boolean> {
    if (this.micTrack.isMuted) {
      await this.micTrack.unmute();
    } else {
      await this.micTrack.mute();
    }
    this.renderSelf();
    return this.micTrack.isMuted;
  }

  private registerRoomEvents(): void {
    this.room
      .on(RoomEvent.ParticipantConnected, p => this.addRemote(p))
      .on(RoomEvent.ParticipantDisconnected, p => this.removeRemote(p))
      .on(RoomEvent.ParticipantAttributesChanged, (_, p) => {
        const remote = this.remoteOf(p);
        if (remote) this.readAttributes(remote);
      })
      .on(RoomEvent.ParticipantNameChanged, (_, p) => this.renderOf(p))
      .on(RoomEvent.DataReceived, (payload, p, _, topic) => {
        const remote = p && this.remotes.get(p.identity);
        if (!remote || topic !== POSITION_TOPIC) return;
        const update = decodePosition(this.decoder.decode(payload));
        if (update) this.applyRemotePosition(remote, update);
      })
      .on(RoomEvent.TrackPublished, (_, p) => this.updateAudioOf(p))
      .on(RoomEvent.TrackUnpublished, (_, p) => this.renderOf(p))
      .on(RoomEvent.TrackSubscribed, (track, _, p) =>
        this.handleSubscribed(track, p)
      )
      .on(RoomEvent.TrackUnsubscribed, (track, _, p) =>
        this.handleUnsubscribed(track, p)
      )
      .on(RoomEvent.TrackMuted, (_, p) => this.renderOf(p))
      .on(RoomEvent.TrackUnmuted, (_, p) => this.renderOf(p))
      .on(RoomEvent.ActiveSpeakersChanged, speakers =>
        this.handleSpeakers(speakers)
      )
      .on(RoomEvent.Reconnecting, () => setStatus('再接続しています…'))
      .on(RoomEvent.Reconnected, () => {
        setStatus('');
        // 接続をやり直したときに属性が消えていても、色と位置を配り直す。
        void this.saveAttributes().catch(error =>
          console.warn('属性を書けませんでした', error)
        );
      })
      .on(RoomEvent.Disconnected, reason => this.handleDisconnected(reason));
  }

  private addRemote(participant: RemoteParticipant): void {
    if (this.remotes.has(participant.identity)) return;
    const remote: Remote = { participant, speaking: false };
    this.remotes.set(participant.identity, remote);
    this.readAttributes(remote);
    this.updateCount();
  }

  private removeRemote(participant: RemoteParticipant): void {
    const remote = this.remotes.get(participant.identity);
    if (!remote) return;
    remote.playback?.close();
    this.remotes.delete(participant.identity);
    this.view.removeAvatar(participant.identity);
    this.updateCount();
  }

  // 入室している人数を、平面とは別に示す。位置を配らない参加者は平面に描かれない。
  private updateCount(): void {
    if (this.connected) setCount(this.remotes.size + 1);
  }

  private readAttributes(remote: Remote): void {
    const attributes = remote.participant.attributes;
    remote.colorIndex = decodeColorIndex(attributes[COLOR_ATTRIBUTE]);
    const text = attributes[POSITION_ATTRIBUTE];
    const update = text === undefined ? undefined : decodePosition(text);
    if (update) this.applyRemotePosition(remote, update);
    this.render(remote);
    this.resolveColorConflict();
  }

  // 同じ色の相手がいれば、識別子の大きい方が空いている色を選び直す。ほぼ同時に
  // 入った人とは、互いの色を知らないまま同じ色を選ぶことがある。
  private resolveColorConflict(): void {
    if (!this.connected) return;
    const localId = this.room.localParticipant.identity;
    const used: number[] = [];
    let yields = false;
    for (const remote of this.remotes.values()) {
      if (remote.colorIndex === undefined) continue;
      used.push(remote.colorIndex);
      if (
        remote.colorIndex === this.colorIndex &&
        remote.participant.identity < localId
      ) {
        yields = true;
      }
    }
    const next = pickColorIndex(used);
    if (!yields || used.includes(next)) return;
    this.colorIndex = next;
    this.renderSelf();
    this.saveAttributes().catch(error =>
      console.warn('属性を書けませんでした', error)
    );
  }

  // 位置はデータ送信と属性の 2 通りで届き、届く順は送った順と限らない。送った
  // 順番の番号が今より大きいものだけを採用する。
  private applyRemotePosition(remote: Remote, update: PositionUpdate): void {
    if (remote.position && update.seq <= remote.position.seq) return;
    remote.position = update;
    this.updateAudio(remote);
  }

  private moveSelf(point: Point): void {
    const next = clampToWorld(point);
    if (next.x === this.position.x && next.y === this.position.y) return;
    this.position = { ...next, seq: this.position.seq + 1 };
    this.renderSelf();
    for (const remote of this.remotes.values()) this.updateAudio(remote);
    this.schedulePositionSend();
  }

  // 動かしている間は、取りこぼしてもよい形 (lossy) のデータ送信で間隔を空けて
  // 送る。止まったら属性にも書き、後から入った人と取りこぼした人に最後の位置を
  // 届ける。
  private schedulePositionSend(): void {
    const wait = SEND_INTERVAL_MS - (performance.now() - this.lastSentAt);
    if (wait <= 0) {
      this.sendPosition();
    } else if (this.sendTimer === undefined) {
      this.sendTimer = window.setTimeout(() => this.sendPosition(), wait);
    }
    window.clearTimeout(this.settleTimer);
    this.settleTimer = window.setTimeout(
      () => this.savePosition(),
      SETTLE_DELAY_MS
    );
  }

  private sendPosition(): void {
    window.clearTimeout(this.sendTimer);
    this.sendTimer = undefined;
    this.lastSentAt = performance.now();
    const payload = this.encoder.encode(encodePosition(this.position));
    this.room.localParticipant
      .publishData(payload, { reliable: false, topic: POSITION_TOPIC })
      .catch(error => console.warn('位置を送れませんでした', error));
  }

  private saveAttributes(): Promise<void> {
    return this.room.localParticipant.setAttributes({
      [COLOR_ATTRIBUTE]: String(this.colorIndex),
      [POSITION_ATTRIBUTE]: encodePosition(this.position),
    });
  }

  private savePosition(): void {
    this.room.localParticipant
      .setAttributes({ [POSITION_ATTRIBUTE]: encodePosition(this.position) })
      .catch(error => console.warn('位置を属性に書けませんでした', error));
  }

  /**
   * 相手との距離から、購読するかどうかと、音量と左右の定位を決める。位置の
   * 分からない相手は購読しない。
   */
  private updateAudio(remote: Remote): void {
    const d = remote.position
      ? distance(this.position, remote.position)
      : Infinity;
    const publication = this.microphoneOf(remote);
    if (publication) {
      const subscribe = shouldSubscribe(d, publication.isDesired);
      if (subscribe !== publication.isDesired) {
        publication.setSubscribed(subscribe);
      }
    }
    const pan = remote.position
      ? panForOffset(remote.position.x - this.position.x)
      : 0;
    remote.playback?.update(gainForDistance(d), pan);
    this.render(remote);
  }

  private handleSubscribed(track: RemoteTrack, p: RemoteParticipant): void {
    const remote = this.remotes.get(p.identity);
    if (!remote || !(track instanceof RemoteAudioTrack)) return;
    remote.playback?.close();
    remote.playback = new SpatialPlayback(this.context, track);
    this.updateAudio(remote);
  }

  private handleUnsubscribed(track: RemoteTrack, p: RemoteParticipant): void {
    const remote = this.remotes.get(p.identity);
    if (!remote || !(track instanceof RemoteAudioTrack)) return;
    remote.playback?.close();
    remote.playback = undefined;
  }

  private handleSpeakers(speakers: Participant[]): void {
    const ids = new Set(speakers.map(s => s.identity));
    this.speaking = ids.has(this.room.localParticipant.identity);
    this.renderSelf();
    for (const remote of this.remotes.values()) {
      remote.speaking = ids.has(remote.participant.identity);
      this.render(remote);
    }
  }

  private handleDisconnected(reason?: DisconnectReason): void {
    this.end(this.leaving ? undefined : disconnectMessage(reason));
  }

  private end(message: string | undefined): void {
    if (this.ended) return;
    this.ended = true;
    window.clearTimeout(this.sendTimer);
    window.clearTimeout(this.settleTimer);
    window.clearInterval(this.debugTimer);
    for (const remote of this.remotes.values()) remote.playback?.close();
    this.remotes.clear();
    this.view.destroy();
    this.micTrack.stop();
    void this.context.close();
    this.onEnd(message);
  }

  private renderSelf(): void {
    // 接続が終わるまでは自分の識別子が決まらないので描かない。
    if (!this.connected) return;
    const local = this.room.localParticipant;
    this.view.setAvatar(
      local.identity,
      {
        name: `${local.name || '自分'} (自分)`,
        color: COLORS[this.colorIndex],
        position: this.position,
        speaking: this.speaking && !this.micTrack.isMuted,
        muted: this.micTrack.isMuted,
        audible: true,
      },
      true
    );
  }

  private render(remote: Remote): void {
    // 位置が届くまでは、どこに描くか決まらないので描かない。
    if (!remote.position) return;
    const { participant } = remote;
    const publication = this.microphoneOf(remote);
    this.view.setAvatar(participant.identity, {
      name: participant.name || '名前なし',
      color: COLORS[remote.colorIndex ?? 0],
      position: remote.position,
      speaking: remote.speaking,
      muted: !publication || publication.isMuted,
      audible: gainForDistance(distance(this.position, remote.position)) > 0,
    });
  }

  private renderOf(p: Participant): void {
    if (p === this.room.localParticipant) {
      this.renderSelf();
      return;
    }
    const remote = this.remoteOf(p);
    if (remote) this.render(remote);
  }

  private updateAudioOf(p: RemoteParticipant): void {
    const remote = this.remotes.get(p.identity);
    if (remote) this.updateAudio(remote);
  }

  private remoteOf(p: Participant): Remote | undefined {
    return p instanceof RemoteParticipant
      ? this.remotes.get(p.identity)
      : undefined;
  }

  private microphoneOf(remote: Remote): RemoteTrackPublication | undefined {
    return remote.participant.getTrackPublication(Track.Source.Microphone);
  }

  // URL に ?debug を付けたときだけ、相手ごとの距離、音量、購読の状態を表示する。
  private startDebugPanel(): void {
    const panel = document.createElement('pre');
    panel.className = 'debug-panel';
    document.body.append(panel);
    const rows = (): DebugRow[] =>
      [...this.remotes.values()].map(remote => {
        const d = remote.position
          ? distance(this.position, remote.position)
          : Infinity;
        const publication = this.microphoneOf(remote);
        return {
          name: remote.participant.name ?? '',
          position: remote.position
            ? { x: remote.position.x, y: remote.position.y }
            : undefined,
          distance: Math.round(d),
          gain: Number(gainForDistance(d).toFixed(3)),
          desired: publication?.isDesired ?? false,
          subscribed: publication?.isSubscribed ?? false,
          outputLevel: Number((remote.playback?.outputLevel() ?? 0).toFixed(4)),
        };
      });
    window.spatialVoiceDebug = () => ({
      self: { ...this.position },
      audioContext: this.context.state,
      remotes: rows(),
    });
    this.debugTimer = window.setInterval(() => {
      panel.textContent = rows()
        .map(
          r =>
            `${r.name}: 距離 ${r.distance} 音量 ${r.gain} ` +
            `購読 ${r.subscribed ? 'する' : 'しない'} 出力 ${r.outputLevel}`
        )
        .join('\n');
      panel.hidden = panel.textContent === '';
    }, 250);
    // 終わったときは表示を消す。
    this.room.once(RoomEvent.Disconnected, () => {
      panel.remove();
      window.spatialVoiceDebug = undefined;
    });
  }
}

type DebugRow = {
  name: string;
  position: Point | undefined;
  distance: number;
  gain: number;
  desired: boolean;
  subscribed: boolean;
  outputLevel: number;
};

declare global {
  interface Window {
    spatialVoiceDebug?: () => unknown;
  }
}

function disconnectMessage(reason?: DisconnectReason): string {
  switch (reason) {
    case DisconnectReason.DUPLICATE_IDENTITY:
      return '同じ参加者が別の画面で入室したため、退出しました';
    case DisconnectReason.PARTICIPANT_REMOVED:
    case DisconnectReason.ROOM_DELETED:
      return '部屋から退出させられました';
    default:
      return '接続が切れました。もう一度入室してください';
  }
}

async function fetchToken(
  name: string,
  passphrase: string
): Promise<{ token: string; url: string }> {
  const response = await fetch('/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, passphrase }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    token?: string;
    url?: string;
    error?: string;
  };
  if (!response.ok || !body.token || !body.url) {
    throw new Error(body.error ?? `入室できませんでした (${response.status})`);
  }
  return { token: body.token, url: body.url };
}

function microphoneErrorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return 'マイクの使用が許可されませんでした。ブラウザの設定でマイクを許可してください';
  }
  if (error instanceof DOMException && error.name === 'NotFoundError') {
    return 'マイクが見つかりませんでした';
  }
  return 'マイクを使えませんでした';
}

function element<T extends HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`${selector} がありません`);
  return found;
}

const entryScreen = element<HTMLElement>('#entry');
const roomScreen = element<HTMLElement>('#room');
const form = element<HTMLFormElement>('#entry-form');
const nameInput = element<HTMLInputElement>('#name');
const passphraseInput = element<HTMLInputElement>('#passphrase');
const enterButton = element<HTMLButtonElement>('#enter');
const entryMessage = element<HTMLElement>('#entry-message');
const plane = element<HTMLElement>('#plane');
const muteButton = element<HTMLButtonElement>('#mute');
const leaveButton = element<HTMLButtonElement>('#leave');
const statusText = element<HTMLElement>('#status');
const countText = element<HTMLElement>('#count');
const resumeButton = element<HTMLButtonElement>('#resume-audio');

let session: Session | undefined;
let audioContext: AudioContext | undefined;

function setStatus(text: string): void {
  statusText.textContent = text;
}

function setCount(count: number): void {
  countText.textContent = `入室中 ${count} 人`;
}

function showEntry(message?: string): void {
  session = undefined;
  audioContext = undefined;
  roomScreen.hidden = true;
  entryScreen.hidden = false;
  entryMessage.textContent = message ?? '';
  enterButton.disabled = false;
}

function updateMuteButton(muted: boolean): void {
  muteButton.textContent = muted ? 'マイクを入れる' : 'マイクを切る';
  muteButton.setAttribute('aria-pressed', String(muted));
}

// ブラウザが音声を止めたとき (タブを長く裏に回したときなど) は、利用者の操作で
// 再開する。
function watchAudioContext(context: AudioContext): void {
  // 動いていないときはボタンを出す。Safari は音声を他のアプリに取られると
  // 'interrupted' を返す。
  const update = () => {
    resumeButton.hidden =
      context.state === 'running' || context.state === 'closed';
  };
  context.addEventListener('statechange', update);
  update();
}

try {
  nameInput.value = localStorage.getItem(NAME_STORAGE_KEY) ?? '';
} catch {
  // 保存した名前を読めなくても、入力すれば入れる。
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (session) return;
  const name = nameInput.value.trim();
  const passphrase = passphraseInput.value;
  try {
    localStorage.setItem(NAME_STORAGE_KEY, name);
  } catch {
    // 名前を保存できなくても入室には差し支えない。
  }
  // ブラウザは利用者の操作の中でしか音声の再生を始めさせないので、await より
  // 前に AudioContext を作って再開する。
  const context = new AudioContext();
  void context.resume();
  enterButton.disabled = true;
  entryMessage.textContent = '入室しています…';

  let micTrack: LocalAudioTrack | undefined;
  let current: Session | undefined;
  try {
    const { token, url } = await fetchToken(name, passphrase);
    try {
      micTrack = await createLocalAudioTrack({
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      });
    } catch (error) {
      throw new Error(microphoneErrorMessage(error));
    }
    entryScreen.hidden = true;
    roomScreen.hidden = false;
    updateMuteButton(false);
    muteButton.disabled = true;
    setStatus('接続しています…');
    countText.textContent = '';
    current = new Session(context, micTrack, plane, showEntry);
    session = current;
    audioContext = context;
    watchAudioContext(context);
    await current.connect(url, token);
    muteButton.disabled = false;
    setStatus('');
  } catch (error) {
    console.error(error);
    // 利用者が退出を選んだときは、退出の処理が入室の画面に戻す。
    if (current?.isLeaving) return;
    const message =
      error instanceof Error ? error.message : '入室できませんでした';
    if (current) {
      // 接続に失敗したときは、片付けで AudioContext とマイクも閉じる。
      await current.leave();
      showEntry(`入室できませんでした: ${message}`);
    } else {
      micTrack?.stop();
      void context.close();
      showEntry(message);
    }
  }
});

// 切り替えが終わるまでボタンを押せないようにする。途中でもう一度クリックすると、
// 同じ切り替えを 2 回求めてしまう。
muteButton.addEventListener('click', async () => {
  if (!session) return;
  muteButton.disabled = true;
  try {
    updateMuteButton(await session.toggleMute());
  } catch (error) {
    console.error(error);
    setStatus('マイクを切り替えられませんでした');
  } finally {
    muteButton.disabled = false;
  }
});

leaveButton.addEventListener('click', () => {
  void session?.leave();
});

resumeButton.addEventListener('click', () => {
  void audioContext?.resume();
});
