import {
  ConnectionError,
  ConnectionErrorReason,
  ConnectionQuality,
  DisconnectReason,
  LocalAudioTrack,
  LocalVideoTrack,
  type Participant,
  RemoteAudioTrack,
  RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  RemoteVideoTrack,
  Room,
  RoomEvent,
  type ScreenShareCaptureOptions,
  ScreenSharePresets,
  Track,
  TrackEvent,
  type TrackPublishOptions,
  type VideoCaptureOptions,
  VideoPresets,
  VideoQuality,
  createLocalAudioTrack,
  createLocalScreenTracks,
  createLocalVideoTrack,
} from 'livekit-client';
import { SpatialPlayback } from './audio.ts';
import { type ChatBubble, chatDurationMs, normalizeChat } from './chat.ts';
import { icon } from './icons.ts';
import { PlaneView } from './plane.ts';
import { RosterView } from './roster.ts';
import { TileView } from './tiles.ts';
import {
  COLORS,
  OBSTACLES,
  avoidOverlap,
  decodeColorIndex,
  decodePosition,
  distance,
  encodePosition,
  gainForDistance,
  panForOffset,
  pickColorIndex,
  spawnPoint,
  shouldShowTile,
  shouldSubscribe,
  videoTierFor,
  type Point,
  type PositionUpdate,
  type VideoTier,
} from './space.ts';
import {
  type ByteCount,
  type InboundSample,
  type OutboundSample,
  type StatsReport,
  kbps,
  readInbound,
  readOutbound,
  readRoundTripTime,
} from './stats.ts';
import './style.css';

const POSITION_TOPIC = 'position';
const CHAT_TOPIC = 'chat';
const POSITION_ATTRIBUTE = 'position';
const COLOR_ATTRIBUTE = 'color';
// 動かしている間に位置を送る最短の間隔。
const SEND_INTERVAL_MS = 100;
// 動きが止まってからこの時間が経ったら、位置を参加者の属性に書く。
const SETTLE_DELAY_MS = 400;
// 参加者のリストの技術の情報を更新する間隔。統計を取るのに WebRTC の getStats を
// 相手 1 人につき 2 回呼ぶので、毎秒より細かくはしない。
const STATS_INTERVAL_MS = 1000;
const NAME_STORAGE_KEY = 'spatial-voice-livekit:name';
const CAMERA_STORAGE_KEY = 'spatial-voice-livekit:camera';
const QUALITY_STORAGE_KEY = 'spatial-voice-livekit:quality';

// 画面の共有は 1920 × 1080 まで、毎秒 15 コマで撮る。音声は入れない。部屋の画面の
// タブそのものは、共有する画面の候補から外す (共有した映像の中に、その映像が繰り返し
// 映るのを避ける)。
const SCREEN_CAPTURE_OPTIONS: ScreenShareCaptureOptions = {
  audio: false,
  resolution: ScreenSharePresets.h1080fps15.resolution,
  selfBrowserSurface: 'exclude',
};
// 画面の共有は、撮った大きさの層 (最大 2.5 Mbps) と、その縦横半分の層 (最大 625 kbps)
// の 2 つで送る (simulcast)。どちらも毎秒 15 コマ。
const SCREEN_PUBLISH_OPTIONS: TrackPublishOptions = {
  screenShareEncoding: ScreenSharePresets.h1080fps15.encoding,
};

/** 統計の前回の値と、そこから求めたビットレート。 */
type Meter<T extends ByteCount> = { sample?: T; kbps?: number };

type Remote = {
  participant: RemoteParticipant;
  position?: PositionUpdate;
  colorIndex?: number;
  playback?: SpatialPlayback;
  /** 購読しているカメラの映像と、それを映す要素。 */
  camera?: ReceivedVideo;
  /** 購読している画面の共有の映像と、それを映す要素。 */
  screen?: ReceivedVideo;
  /** 声を購読する距離にいるか。 */
  inRange: boolean;
  /**
   * タイルを出しているか。声が聞こえる距離にいる人にだけ出す (近づくときは 440 より
   * 近くで出し、音量が 0 になる 480 で外す)。映像の購読も、これで決める。
   */
  tileShown: boolean;
  /** 受ける映像の層の上限を決める距離の段階。タイルを外すと 'far' に戻す。 */
  videoTier: VideoTier;
  speaking: boolean;
  audioMeter: Meter<InboundSample>;
  videoMeter: Meter<InboundSample>;
  screenMeter: Meter<InboundSample>;
};

/** 受けている映像と、それを映す要素。 */
type ReceivedVideo = { track: RemoteVideoTrack; element: HTMLVideoElement };

/** 出している文と、それを消すタイマー。 */
type ShownChat = ChatBubble & { timer: number };

/** 相手の映像の種類。 */
type VideoSlot = 'camera' | 'screen';

type CameraState = 'on' | 'off';

/** カメラの向き。前面 (スマートフォンのインカメラ) か背面か。 */
type Facing = 'user' | 'environment';

type SessionOptions = {
  context: AudioContext;
  micTrack: LocalAudioTrack;
  /** カメラを使わずに入るときは undefined。 */
  cameraTrack: LocalVideoTrack | undefined;
  /** 接続している間、操作のボタンの下に出し続ける知らせ。カメラを使えなかった理由など。 */
  notice: string;
  plane: HTMLElement;
  /** 映像のタイルを並べる領域。 */
  tiles: HTMLElement;
  /** 高画質 (近い相手から 960 × 540 の層まで受ける) にするか。 */
  highQuality: boolean;
  roster: RosterView;
  /** 画面の共有を始めたときと止めたとき (ブラウザの「共有を停止」を含む) に呼ぶ。 */
  onScreenShareChange: (sharing: boolean) => void;
  /** 終わったときに呼ぶ。message は入室の画面に出す文。 */
  onEnd: (message?: string) => void;
};

/**
 * 部屋への 1 回の接続。位置の配布、距離による音量と購読の切り替え、映像のタイル、
 * 受ける映像の層の上限、平面の地図、参加者のリストの表示を受け持つ。
 */
class Session {
  // 映像は解像度の違う層を同時に送り (simulcast)、受ける側は上限の中でタイルの大きさに
  // 合う層を選んで受ける (adaptiveStream)。誰も受けていない層は、送る側が符号化を
  // 止める (dynacast)。
  readonly room = new Room({
    adaptiveStream: true,
    dynacast: true,
    publishDefaults: { simulcast: true },
  });
  private readonly context: AudioContext;
  private readonly micTrack: LocalAudioTrack;
  private cameraTrack: LocalVideoTrack | undefined;
  private selfVideo: HTMLVideoElement | undefined;
  // 共有している画面の映像。撮り始めてから、共有をやめるか撮影が終わるまで持つ。
  // 再接続で送り直す間も持ち続け、切断したときは撮影を確実に止める。
  private screenCapture: LocalVideoTrack | undefined;
  private readonly onScreenShareChange: (sharing: boolean) => void;
  private noticeText: string;
  private readonly view: PlaneView;
  private readonly tiles: TileView;
  private readonly roster: RosterView;
  private readonly remotes = new Map<string, Remote>();
  // 参加者ごとに、いま出している文。保存せず、しばらくで消す。
  private readonly chats = new Map<string, ShownChat>();
  private chatSeq = 0;
  private readonly onEnd: (message?: string) => void;
  private highQuality: boolean;
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();
  private position: PositionUpdate = {
    ...spawnPoint([], OBSTACLES),
    seq: 0,
  };
  private colorIndex = 0;
  private speaking = false;
  private lastSentAt = 0;
  private sendTimer: number | undefined;
  private settleTimer: number | undefined;
  private statsTimer: number | undefined;
  private collectingStats = false;
  private micMeter: Meter<OutboundSample> = {};
  private layerMeters = new Map<string, Meter<OutboundSample>>();
  private screenLayerMeters = new Map<string, Meter<OutboundSample>>();
  private publishRtt: number | undefined;
  private subscribeRtt: number | undefined;
  private statsDurations = { collectMs: 0, renderMs: 0 };
  private connected = false;
  private leaving = false;
  private ended = false;

  constructor(options: SessionOptions) {
    this.context = options.context;
    this.micTrack = options.micTrack;
    this.cameraTrack = options.cameraTrack;
    this.selfVideo = options.cameraTrack && attachVideo(options.cameraTrack);
    this.noticeText = options.notice;
    this.roster = options.roster;
    this.onEnd = options.onEnd;
    this.onScreenShareChange = options.onScreenShareChange;
    this.highQuality = options.highQuality;
    this.view = new PlaneView(options.plane, p => this.moveSelf(p));
    this.tiles = new TileView(options.tiles);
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
    const occupied = [...this.remotes.values()].flatMap(r =>
      r.position ? [r.position] : []
    );
    this.position = { ...spawnPoint(occupied, OBSTACLES), seq: 0 };
    this.connected = true;
    // 自分の位置が決まったので、相手ごとに距離を測り、購読とタイルを決める。
    for (const remote of this.remotes.values()) this.updateMedia(remote);
    this.renderSelf();
    // 書き込みに失敗しても入室は続け、警告だけ出す。書き込みが終わる前に ○ を
    // 動かすと、後の書き込みが値を上書きし、この書き込みは完了を待つ間に時間切れ
    // になる。
    await this.saveAttributes().catch(error =>
      console.warn('属性を書けませんでした', error)
    );
    await local.publishTrack(this.micTrack, {
      source: Track.Source.Microphone,
    });
    if (this.cameraTrack) {
      const failure = await this.publishCamera(this.cameraTrack);
      if (failure) this.noticeText = failure;
    }
    this.startStats();
  }

  /** 接続している間、操作のボタンの下に出し続ける知らせ。カメラを使えなかった理由など。 */
  get notice(): string {
    return this.noticeText;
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

  /** 片付けまで終わったか。 */
  get isEnded(): boolean {
    return this.ended;
  }

  /** 高画質 (近い相手から 960 × 540 の層まで受ける) にするかを切り替える。 */
  setHighQuality(on: boolean): void {
    this.highQuality = on;
    for (const remote of this.remotes.values()) this.applyVideoQuality(remote);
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

  get micMuted(): boolean {
    return this.micTrack.isMuted;
  }

  get cameraState(): CameraState {
    return this.cameraTrack && !this.cameraTrack.isMuted ? 'on' : 'off';
  }

  /**
   * カメラを切り替え、切り替えた後の状態を返す。切るときはカメラの使用も止める。
   * カメラを使わずに入ったときは、ここで初めてカメラを取って送り始める。カメラを
   * 入れられなかったときは、理由の文を知らせに残し、その文のエラーを投げる。
   */
  async toggleCamera(): Promise<CameraState> {
    const track = this.cameraTrack;
    if (track && !track.isMuted) {
      try {
        await track.mute();
      } catch (error) {
        console.warn('カメラを切れませんでした', error);
        throw new Error('カメラを切り替えられませんでした');
      }
    } else {
      try {
        if (track) {
          await track.unmute();
        } else {
          await this.startCamera();
        }
      } catch (error) {
        this.noticeText = cameraErrorMessage(error);
        throw new Error(this.noticeText);
      }
      if (this.cameraState === 'on') this.noticeText = '';
    }
    this.renderSelf();
    return this.cameraState;
  }

  private async startCamera(): Promise<void> {
    const track = await createCameraTrack();
    // カメラの許可を待つ間に部屋を出たときは、取ったカメラをすぐ止める。
    if (this.ended) {
      track.stop();
      return;
    }
    this.cameraTrack = track;
    this.selfVideo = attachVideo(track);
    const failure = await this.publishCamera(track);
    if (failure) throw new CameraPublishError(failure);
  }

  /**
   * 前面と背面のカメラを切り替えられるかを返す。カメラを入れていて、前面と背面の
   * カメラが両方あるとき。
   */
  async canSwitchCamera(): Promise<boolean> {
    const track = this.cameraTrack;
    if (!track || track.isMuted) return false;
    const facings = await cameraFacings(track);
    return facings.has('user') && facings.has('environment');
  }

  /**
   * 前面と背面のカメラを切り替える。切り替えられなかったときは元の向きのカメラに
   * 戻し、エラーを投げる。元のカメラにも戻せなかったときは、カメラを切った状態にする。
   */
  async switchCamera(): Promise<void> {
    const track = this.cameraTrack;
    if (!track || track.isMuted) return;
    const previous = facingOf(track);
    const next: Facing = previous === 'environment' ? 'user' : 'environment';
    // 待つ間に部屋を出たか、カメラを切ったか取り直したときは、このカメラに触れない。
    const abandoned = () =>
      this.ended || this.cameraTrack !== track || track.isMuted;
    try {
      try {
        await track.restartTrack(cameraOptions(next));
      } catch (error) {
        console.warn('カメラを切り替えられませんでした', error);
        if (abandoned()) return;
        // 切り替えの途中で元のカメラは止まっているので、取り直す。
        try {
          await track.restartTrack(cameraOptions(previous));
        } catch (restoreError) {
          console.warn('カメラを取り直せませんでした', restoreError);
          if (abandoned()) return;
          await track.mute().catch(() => {});
          throw new Error(
            'カメラを切り替えられず、カメラが止まりました。カメラを入れ直してください'
          );
        }
        throw new Error('カメラを切り替えられませんでした');
      }
      // 向きを指定しても、その向きのカメラが無ければ同じカメラを取り直すことがある。
      if (!abandoned() && facingOf(track) !== next) {
        throw new Error('カメラを切り替えられませんでした');
      }
    } finally {
      this.renderSelf();
    }
  }

  /** 画面を共有しているか。 */
  get screenSharing(): boolean {
    return this.screenCapture !== undefined;
  }

  /**
   * 画面の共有を切り替え、切り替えた後に共有しているかを返す。共有する画面を選ぶ画面で
   * 取り消したときは、共有しないまま false を返す。共有できなかったときは、画面に出す
   * 文のエラーを投げる。
   */
  async toggleScreenShare(): Promise<boolean> {
    if (this.screenCapture) {
      await this.stopScreenShare();
      return false;
    }
    let track: LocalVideoTrack | undefined;
    try {
      const tracks = await createLocalScreenTracks(SCREEN_CAPTURE_OPTIONS);
      for (const other of tracks) {
        if (other instanceof LocalVideoTrack) track ??= other;
        if (other !== track) other.stop();
      }
    } catch (error) {
      if (this.ended) return false;
      const message = screenShareErrorMessage(error);
      if (message === undefined) return false;
      console.warn('画面を共有できませんでした', error);
      throw new Error(message);
    }
    if (!track) throw new Error('画面を共有できません');
    // 共有する画面を選ぶ間に部屋を出たときは、撮り始めた画面をすぐ止める。
    if (this.ended) {
      track.stop();
      return false;
    }
    const capture = track;
    this.setScreenCapture(capture);
    // ブラウザの「共有を停止」などで撮影が終わったとき。送るのは livekit-client がやめる。
    capture.once(TrackEvent.Ended, () => {
      if (this.screenCapture === capture) this.setScreenCapture(undefined);
    });
    try {
      await this.room.localParticipant.publishTrack(capture, {
        ...SCREEN_PUBLISH_OPTIONS,
        source: Track.Source.ScreenShare,
      });
    } catch (error) {
      if (this.screenCapture === capture) this.setScreenCapture(undefined);
      capture.stop();
      if (this.ended) return false;
      console.warn('画面の共有の映像を送れませんでした', error);
      throw new Error('画面を共有できません');
    }
    // 送り始めるまでの間に部屋を出たときは、撮影を止めるだけにする (送るのは切断で
    // やめている)。
    if (this.ended) {
      capture.stop();
      return false;
    }
    // 送り始めるまでの間に撮影が終わったときは、送るのもやめる。
    if (this.screenCapture !== capture) {
      await this.unpublishScreen(capture);
      return false;
    }
    return true;
  }

  // 画面の共有をやめ、撮影も止める。
  private async stopScreenShare(): Promise<void> {
    const track = this.screenCapture;
    if (!track) return;
    this.setScreenCapture(undefined);
    await this.unpublishScreen(track);
  }

  // 画面の共有の映像を送るのをやめ、撮影を止める。
  private async unpublishScreen(track: LocalVideoTrack): Promise<void> {
    const local = this.room.localParticipant;
    try {
      if (local.getTrackPublications().some(p => p.track === track)) {
        await local.unpublishTrack(track);
      }
    } finally {
      track.stop();
    }
  }

  private setScreenCapture(track: LocalVideoTrack | undefined): void {
    this.screenCapture = track;
    if (!track) this.screenLayerMeters.clear();
    this.renderSelf();
    if (!this.ended) this.onScreenShareChange(track !== undefined);
  }

  // カメラの映像を送る。送れなかったときはカメラを手放し、理由の文を返す。
  private async publishCamera(
    track: LocalVideoTrack
  ): Promise<string | undefined> {
    try {
      await this.room.localParticipant.publishTrack(track, {
        source: Track.Source.Camera,
        videoEncoding: topLayerEncoding(track),
      });
      return undefined;
    } catch (error) {
      if (this.ended) throw error;
      console.warn('カメラの映像を送れませんでした', error);
      this.releaseCamera();
      this.renderSelf();
      return 'カメラの映像を送れません';
    }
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
        if (!remote) return;
        if (topic === POSITION_TOPIC) {
          const update = decodePosition(this.decoder.decode(payload));
          if (update) this.applyRemotePosition(remote, update);
        } else if (topic === CHAT_TOPIC) {
          // 送る側が手を加えたクライアントでも、上限の長さに切り、文字として出す。
          const text = normalizeChat(this.decoder.decode(payload));
          if (text) this.showChat(remote.participant.identity, text);
        }
      })
      .on(RoomEvent.TrackPublished, (_, p) => this.updateMediaOf(p))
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
        setStatus(this.noticeText);
        // 接続をやり直したときに属性が消えていても、色と位置を配り直す。
        void this.saveAttributes().catch(error =>
          console.warn('属性を書けませんでした', error)
        );
      })
      .on(RoomEvent.Disconnected, reason => this.handleDisconnected(reason));
  }

  private addRemote(participant: RemoteParticipant): void {
    if (this.remotes.has(participant.identity)) return;
    const remote: Remote = {
      participant,
      inRange: false,
      tileShown: false,
      videoTier: 'far',
      speaking: false,
      audioMeter: {},
      videoMeter: {},
      screenMeter: {},
    };
    this.remotes.set(participant.identity, remote);
    this.readAttributes(remote);
  }

  private removeRemote(participant: RemoteParticipant): void {
    const remote = this.remotes.get(participant.identity);
    if (!remote) return;
    remote.playback?.close();
    this.dropVideo(remote, 'camera');
    this.dropVideo(remote, 'screen');
    window.clearTimeout(this.chats.get(participant.identity)?.timer);
    this.chats.delete(participant.identity);
    this.remotes.delete(participant.identity);
    this.view.removeAvatar(participant.identity);
    this.tiles.removeTile(participant.identity);
    this.tiles.removeScreenTile(participant.identity);
    this.roster.removeEntry(participant.identity);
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
    this.updateMedia(remote);
  }

  // ほかの人の ○ や障害物と重なる位置へは動かさず、重ならない位置まで押し出す。相手も
  // 同時に動いていると、一時的に重なることはある。ほかの人から届いた位置は、障害物の
  // 中でもそのまま使う。
  private moveSelf(point: Point): void {
    const others = [...this.remotes.values()].flatMap(r =>
      r.position ? [r.position] : []
    );
    const next = avoidOverlap(point, this.position, others, OBSTACLES);
    if (next.x === this.position.x && next.y === this.position.y) return;
    this.position = { ...next, seq: this.position.seq + 1 };
    this.renderSelf();
    for (const remote of this.remotes.values()) this.updateMedia(remote);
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

  /**
   * 文を部屋の全員に送り、自分のタイルにも出す。送る文は整えて上限の長さに切る。
   * 目に見える文字が無ければ送らずに false を返す。送れなかったときはエラーを投げる。
   */
  async sendChat(input: string): Promise<boolean> {
    const text = normalizeChat(input);
    if (!text || !this.connected || this.ended) return false;
    await this.room.localParticipant.publishData(this.encoder.encode(text), {
      reliable: true,
      topic: CHAT_TOPIC,
    });
    if (!this.ended) this.showChat(this.room.localParticipant.identity, text);
    return true;
  }

  // identity の人の文を出し、文の長さに応じた時間で消す。同じ人の前の文は、次の文で
  // 置き換える。
  private showChat(identity: string, text: string): void {
    window.clearTimeout(this.chats.get(identity)?.timer);
    const id = ++this.chatSeq;
    const timer = window.setTimeout(() => {
      if (this.chats.get(identity)?.id !== id) return;
      this.chats.delete(identity);
      this.renderIdentity(identity);
    }, chatDurationMs(text));
    this.chats.set(identity, { id, text, timer });
    this.renderIdentity(identity);
  }

  private chatOf(identity: string): ChatBubble | undefined {
    const chat = this.chats.get(identity);
    return chat && { id: chat.id, text: chat.text };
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
   * 相手との距離から、音声を購読するかどうか、タイルを出して映像を購読するかどうか、
   * 音量と左右の定位を決める。位置の分からない相手は、どちらも購読しない。
   */
  private updateMedia(remote: Remote): void {
    const d = this.distanceTo(remote);
    remote.inRange = shouldSubscribe(d, remote.inRange);
    remote.tileShown = shouldShowTile(d, remote.tileShown);
    // タイルを出し直したときは、遠い段階 (小さい層) から始めて近づくにつれて上げる。
    remote.videoTier = remote.tileShown
      ? videoTierFor(d, remote.videoTier)
      : 'far';
    const microphone = this.microphoneOf(remote);
    if (microphone && microphone.isDesired !== remote.inRange) {
      microphone.setSubscribed(remote.inRange);
    }
    // 映像は、カメラも画面の共有も、タイルを出している相手のものだけ受ける。
    for (const publication of [this.cameraOf(remote), this.screenOf(remote)]) {
      if (publication && publication.isDesired !== remote.tileShown) {
        publication.setSubscribed(remote.tileShown);
      }
    }
    this.applyVideoQuality(remote);
    const pan = remote.position
      ? panForOffset(remote.position.x - this.position.x)
      : 0;
    remote.playback?.update(gainForDistance(d), pan);
    this.render(remote);
  }

  // 受ける映像の層の上限を LiveKit のサーバーに求める。上限は相手との距離の段階と
  // 高画質の設定で決める。近い相手は 640 × 360 の層 (MEDIUM) まで、高画質のときは
  // 960 × 540 の層 (HIGH) まで。中くらいの相手は 640 × 360 の層まで、遠い相手は
  // 320 × 180 の層 (LOW) まで。上限の中で、タイルの大きさに合う層を受ける
  // (adaptiveStream)。誰も受けない層は、送る側が符号化を止める (dynacast)。
  // 画面の共有には上限を付けず、タイルの大きさに合う層を受ける。
  // 上限は、相手が送っているいちばん上の層より上にしない。カメラが小さく撮って層が
  // 2 つしかない相手に HIGH を求めると、livekit-client はタイルの大きさを使わず、
  // いつもいちばん上の層を求めてしまう。
  private applyVideoQuality(remote: Remote): void {
    const camera = this.cameraOf(remote);
    if (!camera?.isDesired) return;
    const wanted =
      remote.videoTier === 'far'
        ? VideoQuality.LOW
        : remote.videoTier === 'near' && this.highQuality
          ? VideoQuality.HIGH
          : VideoQuality.MEDIUM;
    const layers = camera.trackInfo?.layers ?? [];
    const top = layers.length
      ? Math.max(...layers.map(layer => Number(layer.quality)))
      : wanted;
    camera.setVideoQuality(Math.min(wanted, top) as VideoQuality);
  }

  private handleSubscribed(track: RemoteTrack, p: RemoteParticipant): void {
    const remote = this.remotes.get(p.identity);
    if (!remote) return;
    // 音声はマイクの分だけ鳴らす。
    if (track instanceof RemoteAudioTrack) {
      if (track.source !== Track.Source.Microphone) return;
      remote.playback?.close();
      remote.playback = new SpatialPlayback(this.context, track);
      this.updateMedia(remote);
    } else if (track instanceof RemoteVideoTrack) {
      const slot = videoSlotOf(track);
      if (!slot) return;
      this.dropVideo(remote, slot);
      remote[slot] = { track, element: attachVideo(track) };
      this.render(remote);
    }
  }

  private handleUnsubscribed(track: RemoteTrack, p: RemoteParticipant): void {
    const remote = this.remotes.get(p.identity);
    if (!remote) return;
    if (track instanceof RemoteAudioTrack) {
      if (track.source !== Track.Source.Microphone) return;
      remote.playback?.close();
      remote.playback = undefined;
    } else if (track instanceof RemoteVideoTrack) {
      const slot = videoSlotOf(track);
      if (!slot || track !== remote[slot]?.track) return;
      this.dropVideo(remote, slot);
      this.render(remote);
    }
  }

  // カメラを止めて手放す。
  private releaseCamera(): void {
    if (this.selfVideo) this.cameraTrack?.detach(this.selfVideo);
    this.cameraTrack?.stop();
    this.cameraTrack = undefined;
    this.selfVideo = undefined;
    this.layerMeters.clear();
  }

  // 映像を要素から外す。タイルから要素を除くのは、次に描くときに行う。
  private dropVideo(remote: Remote, slot: VideoSlot): void {
    remote[slot]?.track.detach(remote[slot].element);
    remote[slot] = undefined;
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
    window.clearInterval(this.statsTimer);
    for (const chat of this.chats.values()) window.clearTimeout(chat.timer);
    this.chats.clear();
    window.spatialVoiceDebug = undefined;
    for (const remote of this.remotes.values()) {
      remote.playback?.close();
      this.dropVideo(remote, 'camera');
      this.dropVideo(remote, 'screen');
    }
    this.remotes.clear();
    this.view.destroy();
    this.tiles.destroy();
    this.roster.clear();
    this.micTrack.stop();
    this.releaseCamera();
    // 接続が切れたときも、画面の共有の撮影を必ず止める。
    this.screenCapture?.stop();
    this.screenCapture = undefined;
    void this.context.close();
    this.onEnd(message);
  }

  private renderSelf(): void {
    // 接続が終わるまでは自分の識別子が決まらないので描かない。
    if (!this.connected || this.ended) return;
    const local = this.room.localParticipant;
    const name = `${displayName(local.name) ?? '自分'} (自分)`;
    const color = COLORS[this.colorIndex];
    const speaking = this.speaking && !this.micTrack.isMuted;
    const muted = this.micTrack.isMuted;
    const cameraOn = this.cameraState === 'on';
    // 自分の文は、いつも出している自分のタイルに出す。
    this.view.setAvatar(
      local.identity,
      {
        name,
        color,
        position: this.position,
        speaking,
        muted,
        audible: true,
        chat: undefined,
      },
      true
    );
    // 自分のタイルは常に先頭に出す。
    this.tiles.setTile(local.identity, {
      name,
      color,
      isSelf: true,
      rank: -Infinity,
      video: cameraOn ? this.selfVideo : undefined,
      // 自分のカメラの映像は、鏡と同じ向きにする。背面のカメラの映像だけはそのまま。
      mirror: !this.cameraTrack || facingOf(this.cameraTrack) !== 'environment',
      muted,
      speaking,
      chat: this.chatOf(local.identity),
    });
    // 自分の画面の共有のタイルには、映像の代わりに共有していることを出す。
    if (this.screenCapture) {
      this.tiles.setScreenTile(local.identity, {
        name,
        color,
        isSelf: true,
        rank: -Infinity,
        video: undefined,
      });
    } else {
      this.tiles.removeScreenTile(local.identity);
    }
    this.roster.setEntry(local.identity, {
      name,
      color,
      isSelf: true,
      onPlane: true,
      muted,
      cameraOn,
      speaking,
    });
  }

  private render(remote: Remote): void {
    if (this.ended) return;
    const { participant } = remote;
    const name = displayName(participant.name) ?? '名前なし';
    const color = COLORS[remote.colorIndex ?? 0];
    const microphone = this.microphoneOf(remote);
    const camera = this.cameraOf(remote);
    const muted = !microphone || microphone.isMuted;
    const cameraOn = !!camera && !camera.isMuted;
    const audible = gainForDistance(this.distanceTo(remote)) > 0;
    const chat = this.chatOf(participant.identity);
    // 位置を送ってこない参加者も、リストには必ず出す。
    this.roster.setEntry(participant.identity, {
      name,
      color,
      isSelf: false,
      onPlane: remote.position !== undefined,
      muted,
      cameraOn,
      speaking: remote.speaking,
    });
    // 声が聞こえる距離にいる人だけタイルを出す。部屋に入った順に並べ、誰がどこに出るかを
    // 全員の画面で揃える。入った時刻は秒の単位なので、同じ秒に入った人は識別子の順。
    const rank = participant.joinedAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
    if (remote.tileShown) {
      this.tiles.setTile(participant.identity, {
        name,
        color,
        isSelf: false,
        rank,
        // カメラを切っている間は、購読していても名前と色だけにする。
        video: cameraOn ? remote.camera?.element : undefined,
        mirror: false,
        muted,
        speaking: remote.speaking,
        chat,
      });
    } else {
      this.tiles.removeTile(participant.identity);
    }
    // 画面の共有のタイルも、カメラのタイルと同じ人にだけ出す。
    const screen = this.screenOf(remote);
    if (remote.tileShown && screen) {
      this.tiles.setScreenTile(participant.identity, {
        name,
        color,
        isSelf: false,
        rank,
        video: screen.isMuted ? undefined : remote.screen?.element,
      });
    } else {
      this.tiles.removeScreenTile(participant.identity);
    }
    // 位置が届くまでは、平面のどこに描くか決まらないので描かない。
    if (!remote.position) return;
    // 文は、タイルを出している人ならタイルに、出していない人 (遠い人) なら ○ のそばに出す。
    this.view.setAvatar(participant.identity, {
      name,
      color,
      position: remote.position,
      speaking: remote.speaking,
      muted,
      audible,
      chat: remote.tileShown ? undefined : chat,
    });
  }

  private renderIdentity(identity: string): void {
    if (identity === this.room.localParticipant.identity) {
      this.renderSelf();
      return;
    }
    const remote = this.remotes.get(identity);
    if (remote) this.render(remote);
  }

  private renderOf(p: Participant): void {
    if (p === this.room.localParticipant) {
      this.renderSelf();
      return;
    }
    const remote = this.remoteOf(p);
    if (remote) this.render(remote);
  }

  private updateMediaOf(p: RemoteParticipant): void {
    const remote = this.remotes.get(p.identity);
    if (remote) this.updateMedia(remote);
  }

  private remoteOf(p: Participant): Remote | undefined {
    return p instanceof RemoteParticipant
      ? this.remotes.get(p.identity)
      : undefined;
  }

  // 自分の位置が決まる前 (接続の途中) と、相手の位置が届いていないときは Infinity。
  private distanceTo(remote: Remote): number {
    return this.connected && remote.position
      ? distance(this.position, remote.position)
      : Infinity;
  }

  private microphoneOf(remote: Remote): RemoteTrackPublication | undefined {
    return publicationOf(remote, Track.Source.Microphone, Track.Kind.Audio);
  }

  private cameraOf(remote: Remote): RemoteTrackPublication | undefined {
    return publicationOf(remote, Track.Source.Camera, Track.Kind.Video);
  }

  private screenOf(remote: Remote): RemoteTrackPublication | undefined {
    return publicationOf(remote, Track.Source.ScreenShare, Track.Kind.Video);
  }

  // 参加者のリストの技術の情報を、一定の間隔で取り直して出す。前の取得が
  // 終わっていなければ、その回は飛ばす。
  private startStats(): void {
    window.spatialVoiceDebug = () => this.debugState();
    const tick = async () => {
      if (this.collectingStats || this.ended) return;
      this.collectingStats = true;
      try {
        const started = performance.now();
        await this.collectStats();
        const collected = performance.now();
        if (this.ended) return;
        this.renderTech();
        this.statsDurations = {
          collectMs: collected - started,
          renderMs: performance.now() - collected,
        };
      } catch (error) {
        console.warn('統計を取れませんでした', error);
      } finally {
        this.collectingStats = false;
      }
    };
    void tick();
    this.statsTimer = window.setInterval(() => void tick(), STATS_INTERVAL_MS);
  }

  private async collectStats(): Promise<void> {
    this.subscribeRtt = undefined;
    const reads = [...this.remotes.values()].flatMap(remote => [
      this.measureInbound(remote.audioMeter, this.microphoneOf(remote)?.track),
      this.measureInbound(remote.videoMeter, this.cameraOf(remote)?.track),
      this.measureInbound(remote.screenMeter, this.screenOf(remote)?.track),
    ]);
    reads.push(
      this.micTrack.getRTCStatsReport().then(report => {
        if (!report) return;
        const sample = readOutbound(report)[0];
        if (sample) measure(this.micMeter, sample);
        this.publishRtt = readRoundTripTime(report);
      })
    );
    for (const [track, meters] of [
      [this.cameraTrack, this.layerMeters],
      [this.screenCapture, this.screenLayerMeters],
    ] as const) {
      if (!track) continue;
      reads.push(
        track.getRTCStatsReport().then(report => {
          if (!report) return;
          for (const sample of readOutbound(report)) {
            const meter = meters.get(sample.rid) ?? {};
            measure(meter, sample);
            meters.set(sample.rid, meter);
          }
        })
      );
    }
    await Promise.all(reads);
  }

  // 購読していないときは前回の値を捨て、古い数値を出さないようにする。
  private async measureInbound(
    meter: Meter<InboundSample>,
    track: RemoteTrack | undefined
  ): Promise<void> {
    const report: StatsReport | undefined = await track?.getRTCStatsReport();
    const sample = report && readInbound(report);
    if (!report || !sample) {
      meter.sample = undefined;
      meter.kbps = undefined;
      return;
    }
    measure(meter, sample);
    this.subscribeRtt ??= readRoundTripTime(report);
  }

  private renderTech(): void {
    if (!this.connected) return;
    this.roster.setTech(this.room.localParticipant.identity, this.selfTech());
    for (const remote of this.remotes.values()) {
      this.roster.setTech(remote.participant.identity, this.remoteTech(remote));
    }
  }

  private selfTech(): string[] {
    const camera = this.cameraState === 'on' ? this.cameraTrack : undefined;
    const lines = layerLines('映像', camera, this.layerMeters) ?? [
      '送信 映像 なし',
    ];
    lines.push(
      ...(layerLines('画面', this.screenCapture, this.screenLayerMeters) ?? [])
    );
    lines.push(
      this.micTrack.isMuted
        ? '送信 音声 切'
        : `送信 音声 ${formatRate(this.micMeter.kbps)}`
    );
    const local = this.room.localParticipant;
    lines.push(
      `品質 ${qualityLabel(local.connectionQuality)}` +
        ` RTT 送 ${formatMs(this.publishRtt)} 受 ${formatMs(this.subscribeRtt)}` +
        ` ID ${shortId(local.identity)}`
    );
    return lines;
  }

  private remoteTech(remote: Remote): string[] {
    const d = this.distanceTo(remote);
    const level = remote.playback?.outputLevel() ?? 0;
    const microphone = this.microphoneOf(remote);
    const camera = this.cameraOf(remote);
    const screen = this.screenOf(remote);
    // LiveKit のサーバーは、購読している相手の接続の品質だけを知らせてくる。購読して
    // いない相手の値は古いままなので出さない。
    const quality =
      microphone?.isSubscribed || camera?.isSubscribed || screen?.isSubscribed
        ? qualityLabel(remote.participant.connectionQuality)
        : '-';
    const lines = [
      remote.position
        ? `距離 ${Math.round(d)} 音量 ${gainForDistance(d).toFixed(2)}` +
          ` 出力 ${level.toFixed(3)}`
        : '距離 - 位置が届いていない',
      `音声 ${inboundState(microphone, remote.audioMeter, false)}`,
      `映像 ${inboundState(camera, remote.videoMeter, true)}` +
        (camera?.isSubscribed && !camera.isMuted
          ? ` 上限 ${layerName(camera.videoQuality)}`
          : ''),
    ];
    // 画面の共有は、共有している人の行にだけ出す。
    if (screen) {
      lines.push(`画面 ${inboundState(screen, remote.screenMeter, true)}`);
    }
    lines.push(`品質 ${quality} ID ${shortId(remote.participant.identity)}`);
    return lines;
  }

  // 確かめるときに使う、今の状態の要約。
  private debugState() {
    return {
      self: {
        ...this.position,
        camera: this.cameraState,
        highQuality: this.highQuality,
        // カメラで撮っているか。カメラを切ったときは撮るのも止める。
        cameraCapturing:
          this.cameraTrack?.mediaStreamTrack.readyState === 'live',
        facing: this.cameraTrack && facingOf(this.cameraTrack),
        // 送っている映像の層と、それぞれを符号化しているか。
        cameraLayers: senderLayers(this.cameraTrack),
        screenSharing: this.screenSharing,
        screenCapturing:
          this.screenCapture?.mediaStreamTrack.readyState === 'live',
        screenLayers: senderLayers(this.screenCapture),
      },
      audioContext: this.context.state,
      stats: { ...this.statsDurations },
      remotes: [...this.remotes.values()].map(remote => {
        const d = this.distanceTo(remote);
        const microphone = this.microphoneOf(remote);
        const camera = this.cameraOf(remote);
        const screen = this.screenOf(remote);
        const video = remote.camera?.element;
        return {
          name: remote.participant.name ?? '',
          position: remote.position
            ? { x: remote.position.x, y: remote.position.y }
            : undefined,
          distance: Math.round(d),
          gain: Number(gainForDistance(d).toFixed(3)),
          desired: microphone?.isDesired ?? false,
          subscribed: microphone?.isSubscribed ?? false,
          outputLevel: Number((remote.playback?.outputLevel() ?? 0).toFixed(4)),
          tile: remote.tileShown,
          videoTier: remote.videoTier,
          videoDesired: camera?.isDesired ?? false,
          // 受ける層の上限 (LOW、MEDIUM、HIGH)。
          videoQuality:
            camera?.isDesired && camera.videoQuality !== undefined
              ? VideoQuality[camera.videoQuality]
              : undefined,
          videoSubscribed: camera?.isSubscribed ?? false,
          videoSize: videoSize(video),
          screenPublished: screen !== undefined,
          screenDesired: screen?.isDesired ?? false,
          screenSubscribed: screen?.isSubscribed ?? false,
          screenSize: videoSize(remote.screen?.element),
        };
      }),
    };
  }
}

declare global {
  interface Window {
    spatialVoiceDebug?: () => unknown;
  }
}

/** カメラの映像を送れなかったときのエラー。message は画面に出す文。 */
class CameraPublishError extends Error {}

function measure<T extends ByteCount>(meter: Meter<T>, sample: T): void {
  meter.kbps = kbps(meter.sample, sample);
  meter.sample = sample;
}

function inboundState(
  publication: RemoteTrackPublication | undefined,
  meter: Meter<InboundSample>,
  video: boolean
): string {
  if (!publication) return 'なし';
  if (publication.isMuted) return '切';
  if (!publication.isSubscribed) return '購読しない';
  const sample = meter.sample;
  if (!sample) return '購読 (待ち)';
  const parts: string[] = [];
  if (video && sample.width && sample.height) {
    parts.push(`${sample.width}x${sample.height}`);
    if (sample.fps !== undefined) parts.push(`${Math.round(sample.fps)}fps`);
  }
  parts.push(formatRate(meter.kbps));
  if (sample.codec) parts.push(sample.codec);
  parts.push(`損失 ${sample.packetsLost}`);
  return parts.join(' ');
}

// 送っている映像の層ごとの行。映像を送っていないときは undefined。
function layerLines(
  label: string,
  track: LocalVideoTrack | undefined,
  meters: Map<string, Meter<OutboundSample>>
): string[] | undefined {
  const encodings = track?.sender?.getParameters().encodings;
  if (!encodings) return undefined;
  return encodings.map(encoding => {
    const rid = encoding.rid ?? '';
    return encoding.active === false
      ? `送信 ${label} ${rid} 停止`
      : `送信 ${label} ${rid} ${formatOutbound(meters.get(rid))}`;
  });
}

// 送っている映像の層と、それぞれを符号化しているか。
function senderLayers(track: LocalVideoTrack | undefined) {
  return track?.sender?.getParameters().encodings.map(e => ({
    rid: e.rid,
    active: e.active,
    maxBitrate: e.maxBitrate,
  }));
}

function videoSize(video: HTMLVideoElement | undefined): string {
  return video?.videoWidth ? `${video.videoWidth}x${video.videoHeight}` : '';
}

// 受ける層の上限を、送る側の層の名前 (q、h、f) で表す。
function layerName(quality: VideoQuality | undefined): string {
  if (quality === VideoQuality.LOW) return 'q';
  if (quality === VideoQuality.MEDIUM) return 'h';
  if (quality === VideoQuality.HIGH) return 'f';
  return '-';
}

function formatOutbound(meter: Meter<OutboundSample> | undefined): string {
  const sample = meter?.sample;
  if (!sample) return '(待ち)';
  const parts: string[] = [];
  if (sample.width && sample.height) {
    parts.push(`${sample.width}x${sample.height}`);
  }
  if (sample.fps !== undefined) parts.push(`${Math.round(sample.fps)}fps`);
  parts.push(formatRate(meter.kbps));
  if (sample.limitation) parts.push(`制限 ${sample.limitation}`);
  return parts.join(' ');
}

// 参加者の識別子 (トークンを発行するときに作る UUID) の先頭。同じ名前の人を見分ける
// のに使う。識別子は参加者が自分で変えられない。
function shortId(identity: string): string {
  return identity.slice(0, 6);
}

// 目に見える文字を 1 つも含まない文字列。U+2800 は点字の空白。
const INVISIBLE_ONLY =
  /^[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]*$/u;

/**
 * 表示する名前を返す。目に見える文字を含まない名前 (空白や、幅の無い文字、
 * ハングルの埋め字だけのものなど) は undefined を返す。名前は入室した後にも
 * 参加者が自分で変えられるので、トークンの発行で確かめたものと限らない。
 */
function displayName(name: string | undefined): string | undefined {
  if (!name || INVISIBLE_ONLY.test(name)) return undefined;
  return name;
}

function formatRate(value: number | undefined): string {
  return value === undefined ? '-kbps' : `${Math.round(value)}kbps`;
}

function formatMs(value: number | undefined): string {
  return value === undefined ? '-' : `${Math.round(value)}ms`;
}

function qualityLabel(quality: ConnectionQuality): string {
  switch (quality) {
    case ConnectionQuality.Excellent:
      return 'とても良い';
    case ConnectionQuality.Good:
      return '良い';
    case ConnectionQuality.Poor:
      return '悪い';
    case ConnectionQuality.Lost:
      return '途切れている';
    default:
      return '不明';
  }
}

function attachVideo(
  track: LocalVideoTrack | RemoteVideoTrack
): HTMLVideoElement {
  const video = document.createElement('video');
  track.attach(video);
  return video;
}

// 相手の映像がカメラと画面の共有のどちらか。ほかのものは undefined。
function videoSlotOf(track: RemoteVideoTrack): VideoSlot | undefined {
  if (track.source === Track.Source.Camera) return 'camera';
  if (track.source === Track.Source.ScreenShare) return 'screen';
  return undefined;
}

// 相手の source の映像か音声の公開。kind の違うものは無いものとする。
function publicationOf(
  remote: Remote,
  source: Track.Source,
  kind: Track.Kind
): RemoteTrackPublication | undefined {
  const publication = remote.participant.getTrackPublication(source);
  return publication?.kind === kind ? publication : undefined;
}

// カメラを取る。16:9 の 960 × 540 で撮り、320 × 180、640 × 360、960 × 540 の 3 つの
// 層で送る。960 × 540 の層は、高画質を入れた人が近い相手を 640 px より大きいタイルで
// 受けるときだけ符号化する (dynacast)。
// カメラはブラウザの既定のものを使い、それが背面のカメラ (スマートフォン) のときだけ
// 前面のカメラ (インカメラ) に替える。向きを指定して取ると、外付けのカメラを既定に
// した PC で、内蔵のカメラが選ばれることがある。前面のカメラに替えられないときは、
// 既定のカメラに戻す。
async function createCameraTrack(): Promise<LocalVideoTrack> {
  const track = await createLocalVideoTrack(cameraOptions(undefined));
  if (facingOf(track) !== 'environment') return track;
  try {
    await track.restartTrack(cameraOptions('user'));
  } catch (error) {
    console.warn('前面のカメラを使えませんでした', error);
    try {
      await track.restartTrack(cameraOptions(undefined));
    } catch (restoreError) {
      track.stop();
      throw restoreError;
    }
  }
  return track;
}

// facing を渡したときは、その向きのカメラを選ぶ。無ければブラウザが別のカメラを選ぶ。
function cameraOptions(facing: Facing | undefined): VideoCaptureOptions {
  return {
    facingMode: facing,
    resolution: { ...VideoPresets.h540.resolution, frameRate: 20 },
  };
}

// カメラが知らせる向き。向きの分からないカメラ (PC のカメラなど) は undefined。
function facingOf(track: LocalVideoTrack): Facing | undefined {
  const facing = track.mediaStreamTrack.getSettings().facingMode;
  return facing === 'user' || facing === 'environment' ? facing : undefined;
}

// 前面と背面のどちらのカメラがあるか。カメラごとの向きをブラウザが知らせるとき
// (Chrome など) はそれを使う。どのカメラの向きも分からないとき (知らせないブラウザ
// など) は、使っているカメラ current の向きが分かり、カメラが 2 つ以上あれば、両方
// あるとみなす。
async function cameraFacings(current: LocalVideoTrack): Promise<Set<Facing>> {
  const cameras = (await navigator.mediaDevices.enumerateDevices()).filter(
    device => device.kind === 'videoinput'
  );
  const facings = new Set<Facing>();
  for (const camera of cameras) {
    if (!('getCapabilities' in camera)) continue;
    const modes = (camera as InputDeviceInfo).getCapabilities().facingMode;
    for (const mode of modes ?? []) {
      if (mode === 'user' || mode === 'environment') facings.add(mode);
    }
  }
  if (facings.size === 0 && cameras.length >= 2 && facingOf(current)) {
    facings.add('user').add('environment');
  }
  return facings;
}

// いちばん上の層のビットレートの上限。960 × 540 以上で撮れたときは層が 3 つになり、
// 上の層を 800 kbps に抑える (960 × 540 より大きく撮れたときも超えない)。カメラが
// それより小さく撮ったときは層が 2 つになり、上の層が既定で受ける層になるので、
// 640 × 360 の層と同じ 450 kbps に抑える。
function topLayerEncoding(track: LocalVideoTrack) {
  const { width = 0, height = 0 } = track.mediaStreamTrack.getSettings();
  return Math.max(width, height) >= 960
    ? VideoPresets.h540.encoding
    : VideoPresets.h360.encoding;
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
    return 'マイクの使用が許可されていません。ブラウザの設定でマイクを許可してください';
  }
  if (error instanceof DOMException && error.name === 'NotFoundError') {
    return 'マイクが見つかりません';
  }
  return 'マイクを使えません';
}

// 画面を共有できなかった理由の文。共有する画面を選ぶ画面で取り消したときは undefined。
function screenShareErrorMessage(error: unknown): string | undefined {
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    // OS が画面の収録を許していないとき (macOS など) は、Chrome は理由に system を
    // 含める。それ以外は利用者が取り消したとき。
    return /system/i.test(error.message)
      ? '画面の共有が OS で許可されていません。OS の設定で、ブラウザに画面の収録を許可してください'
      : undefined;
  }
  return '画面を共有できません';
}

function cameraErrorMessage(error: unknown): string {
  if (error instanceof CameraPublishError) return error.message;
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return 'カメラの使用が許可されていません';
  }
  if (error instanceof DOMException && error.name === 'NotFoundError') {
    return 'カメラが見つかりません';
  }
  return 'カメラを使えません';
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
const entryCameraButton = element<HTMLButtonElement>('#entry-camera');
const enterButton = element<HTMLButtonElement>('#enter');
const entryMessage = element<HTMLElement>('#entry-message');
const plane = element<HTMLElement>('#plane');
const tilesArea = element<HTMLElement>('#tiles');
const muteButton = element<HTMLButtonElement>('#mute');
const cameraButton = element<HTMLButtonElement>('#camera');
const cameraSwitchButton = element<HTMLButtonElement>('#camera-switch');
const screenButton = element<HTMLButtonElement>('#screen');
const qualityButton = element<HTMLButtonElement>('#quality');
const chatButton = element<HTMLButtonElement>('#chat');
const chatBox = element<HTMLElement>('#chat-box');
const chatInput = element<HTMLInputElement>('#chat-input');
const leaveButton = element<HTMLButtonElement>('#leave');
const statusText = element<HTMLElement>('#status');
const resumeButton = element<HTMLButtonElement>('#resume-audio');
const roster = new RosterView(
  element<HTMLElement>('#roster'),
  element<HTMLElement>('#roster-count')
);

let session: Session | undefined;
let audioContext: AudioContext | undefined;
// 入室の操作の回数。古い入室の処理が後から終わったとき、新しい入室の画面に触れない
// ようにするのに使う。
let joinAttempt = 0;
// 画面の共有やカメラの向きの切り替えに失敗したときに出した文。次にカメラか画面の
// 共有の操作に成功したら消す。
let actionErrorText = '';
// チャットの文を送っている途中か。Enter を続けて押しても、同じ文を 2 回送らない。
let sendingChat = false;

// スマートフォンのブラウザなど、画面の共有 (getDisplayMedia) の無いブラウザでは、
// 画面の共有のボタンを出さない。
const canShareScreen =
  typeof navigator.mediaDevices?.getDisplayMedia === 'function';

function setStatus(text: string): void {
  statusText.textContent = text;
}

// ボタンの操作に失敗したことを、操作のボタンの下に出す。
function showActionError(error: unknown, fallback: string): void {
  actionErrorText = error instanceof Error ? error.message : fallback;
  setStatus(actionErrorText);
}

// 前の操作に失敗したときの文が残っていれば、元の知らせに戻す。
function clearActionError(current: Session): void {
  if (actionErrorText && statusText.textContent === actionErrorText) {
    setStatus(current.notice);
  }
  actionErrorText = '';
}

function showEntry(message?: string): void {
  session = undefined;
  audioContext = undefined;
  setChatOpen(false);
  chatInput.value = '';
  roomScreen.hidden = true;
  entryScreen.hidden = false;
  entryMessage.textContent = message ?? '';
  enterButton.disabled = false;
}

// アイコンだけのボタンに、押したときに起きることを名前と説明として付ける。
function setIconButton(
  button: HTMLButtonElement,
  iconName: Parameters<typeof icon>[0],
  label: string
): void {
  button.innerHTML = icon(iconName);
  button.setAttribute('aria-label', label);
  button.title = label;
}

function updateMuteButton(muted: boolean): void {
  setIconButton(
    muteButton,
    muted ? 'micOff' : 'mic',
    muted ? 'マイクを入れる' : 'マイクを切る'
  );
  muteButton.classList.toggle('off', muted);
}

function updateCameraButton(state: CameraState): void {
  const on = state === 'on';
  setIconButton(
    cameraButton,
    on ? 'camera' : 'cameraOff',
    on ? 'カメラを切る' : 'カメラを入れる'
  );
  cameraButton.classList.toggle('off', !on);
}

// 部屋の画面の「画面を共有する」。名前は変えず、入と切を aria-pressed で示し、
// 説明 (title) で押すと起きることを示す。
function updateScreenButton(on: boolean): void {
  screenButton.setAttribute('aria-pressed', String(on));
  screenButton.title = on
    ? '画面の共有をやめる'
    : '画面を共有する (声が聞こえる距離の人に見せる)';
}

// 前面と背面のカメラを切り替えるボタンは、切り替えられるときだけ出す。
async function updateCameraSwitchButton(current: Session): Promise<void> {
  const can = await current.canSwitchCamera().catch(() => false);
  if (session === current) cameraSwitchButton.hidden = !can;
}

// 入室の画面の「カメラを入れて入る」。選んだ値はブラウザに覚えさせる。
function updateEntryCameraButton(on: boolean): void {
  entryCameraButton.innerHTML = icon(on ? 'camera' : 'cameraOff');
  entryCameraButton.setAttribute('aria-pressed', String(on));
  entryCameraButton.classList.toggle('off', !on);
}

function entryCameraOn(): boolean {
  return entryCameraButton.getAttribute('aria-pressed') === 'true';
}

// 部屋の画面の「高画質で受ける」。名前は変えず、入と切を aria-pressed で示し、
// 説明 (title) で押すと起きることを示す。選んだ値はブラウザに覚えさせる。
function updateQualityButton(on: boolean): void {
  qualityButton.setAttribute('aria-pressed', String(on));
  qualityButton.title = on
    ? '高画質をやめる'
    : '高画質で受ける (近い相手を大きなタイルで 960 × 540 まで)';
}

// 部屋の画面の「チャット」。名前は変えず、入力欄を開いているかを aria-expanded で
// 示し、説明 (title) で押すと起きることを示す。
function setChatOpen(open: boolean): void {
  chatBox.hidden = !open;
  chatButton.setAttribute('aria-expanded', String(open));
  chatButton.title = open
    ? 'チャットの入力欄を閉じる'
    : 'チャットを書く (部屋の全員に届く)';
}

function highQualityOn(): boolean {
  return qualityButton.getAttribute('aria-pressed') === 'true';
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

// 入室できなかった理由を、入室の画面に出す文にする。
function joinErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/max participants/i.test(message)) {
    return '満員のため入れません (10 人まで)';
  }
  // 満員のとき、LiveKit のサーバーは WebSocket の接続を断るだけで、理由はブラウザに
  // 届かない。サーバーに届いたうえで断られたときは、満員の見込みが高いので添える。
  if (
    error instanceof ConnectionError &&
    error.reason === ConnectionErrorReason.WebSocket
  ) {
    return '入室できませんでした。満員 (10 人まで) か、接続に問題があります';
  }
  return `入室できませんでした: ${message || '不明なエラー'}`;
}

setIconButton(leaveButton, 'leave', '退出');
setIconButton(resumeButton, 'speaker', '音声を再生する');
setIconButton(
  cameraSwitchButton,
  'cameraSwitch',
  '前面と背面のカメラを切り替える'
);
screenButton.innerHTML = icon('screenShare');
screenButton.hidden = !canShareScreen;
qualityButton.innerHTML = icon('highQuality');
chatButton.innerHTML = icon('chat');
chatButton.setAttribute('aria-label', 'チャット');
setChatOpen(false);
try {
  nameInput.value = localStorage.getItem(NAME_STORAGE_KEY) ?? '';
  updateEntryCameraButton(localStorage.getItem(CAMERA_STORAGE_KEY) !== 'off');
  updateQualityButton(localStorage.getItem(QUALITY_STORAGE_KEY) === 'high');
} catch {
  // 保存した値を読めなくても、入力すれば入れる。
  updateEntryCameraButton(true);
}

qualityButton.addEventListener('click', () => {
  const on = !highQualityOn();
  updateQualityButton(on);
  session?.setHighQuality(on);
  try {
    localStorage.setItem(QUALITY_STORAGE_KEY, on ? 'high' : 'normal');
  } catch {
    // 覚えさせられなくても、今回の部屋には差し支えない。
  }
});

entryCameraButton.addEventListener('click', () => {
  const on = !entryCameraOn();
  updateEntryCameraButton(on);
  try {
    localStorage.setItem(CAMERA_STORAGE_KEY, on ? 'on' : 'off');
  } catch {
    // 覚えさせられなくても、今回の入室には差し支えない。
  }
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (session) return;
  const name = nameInput.value.trim();
  const passphrase = passphraseInput.value;
  const wantsCamera = entryCameraOn();
  const attempt = ++joinAttempt;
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
  let cameraTrack: LocalVideoTrack | undefined;
  let cameraNotice = '';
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
    // カメラはマイクと別に許可を求め、マイクだけを許可した人も入れるようにする。
    if (wantsCamera) {
      try {
        cameraTrack = await createCameraTrack();
      } catch (error) {
        console.warn('カメラを使えませんでした', error);
        cameraNotice = cameraErrorMessage(error);
      }
    }
    entryScreen.hidden = true;
    roomScreen.hidden = false;
    updateMuteButton(false);
    updateCameraButton(cameraTrack ? 'on' : 'off');
    updateScreenButton(false);
    cameraSwitchButton.hidden = true;
    cameraSwitchButton.disabled = false;
    muteButton.disabled = true;
    cameraButton.disabled = true;
    screenButton.disabled = true;
    chatButton.disabled = true;
    setChatOpen(false);
    actionErrorText = '';
    setStatus('接続しています…');
    const created = new Session({
      context,
      micTrack,
      cameraTrack,
      notice: cameraNotice,
      plane,
      tiles: tilesArea,
      highQuality: highQualityOn(),
      roster,
      // 画面の共有は、ボタンのほかに、ブラウザの「共有を停止」でも止まる。
      onScreenShareChange: sharing => {
        if (session === created) updateScreenButton(sharing);
      },
      onEnd: showEntry,
    });
    // マイクとカメラは、ボタンのほかに、機器が外れて取り直せなかったときなどにも
    // 切れる。ボタンの表示を実際の状態に合わせる。
    const syncButtons = () => {
      updateMuteButton(created.micMuted);
      updateCameraButton(created.cameraState);
      void updateCameraSwitchButton(created);
    };
    created.room
      .on(RoomEvent.TrackMuted, syncButtons)
      .on(RoomEvent.TrackUnmuted, syncButtons);
    current = created;
    session = current;
    audioContext = context;
    watchAudioContext(context);
    await current.connect(url, token);
    if (attempt !== joinAttempt || current.isEnded) return;
    muteButton.disabled = false;
    updateCameraButton(current.cameraState);
    cameraButton.disabled = false;
    screenButton.disabled = false;
    chatButton.disabled = false;
    void updateCameraSwitchButton(current);
    setStatus(current.notice);
  } catch (error) {
    console.error(error);
    // 利用者が退出を選んだときは、退出の処理が入室の画面に戻す。
    if (current?.isLeaving) return;
    if (current) {
      // 接続に失敗したときは、片付けで AudioContext とマイクも閉じる。
      await current.leave();
      // 接続の途中で切れて入室の画面に戻り、もう一度入ったときは、新しい入室の
      // 画面をそのままにする。
      if (attempt !== joinAttempt) return;
      showEntry(joinErrorMessage(error));
    } else {
      micTrack?.stop();
      cameraTrack?.stop();
      void context.close();
      showEntry(
        error instanceof Error ? error.message : '入室できませんでした'
      );
    }
  }
});

// 切り替えが終わるまでボタンを押せないようにする。途中でもう一度クリックすると、
// 同じ切り替えを 2 回求めてしまう。カメラの入と切と、向きの切り替えも、互いに
// 終わるまで押せないようにする。
// 切り替えの途中で部屋を出たときは、その後の画面 (入室の画面や、入り直した部屋) に
// 触れない。
muteButton.addEventListener('click', async () => {
  const current = session;
  if (!current) return;
  muteButton.disabled = true;
  try {
    const muted = await current.toggleMute();
    if (session === current) updateMuteButton(muted);
  } catch (error) {
    console.error(error);
    if (session === current) setStatus('マイクを切り替えられませんでした');
  } finally {
    if (session === current) muteButton.disabled = false;
  }
});

cameraButton.addEventListener('click', async () => {
  const current = session;
  if (!current) return;
  cameraButton.disabled = true;
  cameraSwitchButton.disabled = true;
  const notice = current.notice;
  try {
    const state = await current.toggleCamera();
    if (session !== current) return;
    updateCameraButton(state);
    void updateCameraSwitchButton(current);
    clearActionError(current);
    // 知らせが変わったときだけ書き替え、再接続の表示などを消さない。
    if (current.notice !== notice) setStatus(current.notice);
  } catch (error) {
    console.error(error);
    if (session !== current) return;
    setStatus(
      error instanceof Error
        ? error.message
        : 'カメラを切り替えられませんでした'
    );
  } finally {
    if (session === current) {
      cameraButton.disabled = false;
      cameraSwitchButton.disabled = false;
    }
  }
});

cameraSwitchButton.addEventListener('click', async () => {
  const current = session;
  if (!current) return;
  cameraSwitchButton.disabled = true;
  cameraButton.disabled = true;
  try {
    await current.switchCamera();
    if (session === current) clearActionError(current);
  } catch (error) {
    console.error(error);
    if (session === current) {
      showActionError(error, 'カメラを切り替えられませんでした');
    }
  } finally {
    if (session === current) {
      cameraSwitchButton.disabled = false;
      cameraButton.disabled = false;
    }
  }
});

screenButton.addEventListener('click', async () => {
  const current = session;
  if (!current) return;
  screenButton.disabled = true;
  try {
    const on = await current.toggleScreenShare();
    if (session !== current) return;
    updateScreenButton(on);
    clearActionError(current);
  } catch (error) {
    console.error(error);
    if (session === current) showActionError(error, '画面を共有できません');
  } finally {
    if (session === current) screenButton.disabled = false;
  }
});

chatButton.addEventListener('click', () => {
  const open = chatButton.getAttribute('aria-expanded') !== 'true';
  setChatOpen(open);
  if (open) chatInput.focus();
});

// Enter で送り、Esc で閉じる。入力欄にいる間は、矢印キーで自分の ○ を動かさない
// (平面の操作が入力欄のキーを無視する)。送った後も、続けて書けるよう開いたままにする。
chatInput.addEventListener('keydown', async event => {
  // 日本語の入力などで、変換を確定する Enter と、変換を取り消す Esc には反応しない。
  // Safari は確定の Enter で isComposing を false にするので、keyCode でも見る。
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    setChatOpen(false);
    chatButton.focus();
    return;
  }
  if (event.key !== 'Enter') return;
  event.preventDefault();
  const current = session;
  if (!current || sendingChat) return;
  const text = chatInput.value;
  sendingChat = true;
  try {
    const sent = await current.sendChat(text);
    if (session !== current) return;
    // 送る間に書き足した文は消さない。
    if (sent && chatInput.value === text) chatInput.value = '';
    clearActionError(current);
  } catch (error) {
    console.error(error);
    if (session === current) {
      showActionError(undefined, 'チャットを送れませんでした');
    }
  } finally {
    sendingChat = false;
  }
});

// カメラが付いたり外れたりしたら、前面と背面のカメラを切り替えるボタンを出し直す。
navigator.mediaDevices?.addEventListener('devicechange', () => {
  if (session) void updateCameraSwitchButton(session);
});

leaveButton.addEventListener('click', () => {
  void session?.leave();
});

resumeButton.addEventListener('click', () => {
  void audioContext?.resume();
});
