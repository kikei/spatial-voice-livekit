import type { RemoteAudioTrack } from 'livekit-client';

// 音量と定位を変えるときに、音が途切れたり跳ねたりしないよう滑らかに移す時間 (秒)。
const SMOOTHING_SECONDS = 0.08;

/**
 * 相手 1 人の音声を、音量と左右の定位を変えながら再生する。音量の初期値は 0 で、
 * update を呼ぶまで聞こえない。
 */
export class SpatialPlayback {
  private readonly context: AudioContext;
  private readonly track: RemoteAudioTrack;
  private readonly element: HTMLMediaElement;
  private readonly source: MediaStreamAudioSourceNode;
  private readonly gain: GainNode;
  private readonly panner: StereoPannerNode;
  private readonly analyser: AnalyserNode;
  private readonly samples: Float32Array<ArrayBuffer>;

  constructor(context: AudioContext, track: RemoteAudioTrack) {
    this.context = context;
    this.track = track;
    // Chrome は、メディア要素に結び付けていないリモートの音声を Web Audio に
    // 流さない。要素は消音にして、音は Web Audio の経路から出す。
    this.element = track.attach();
    this.element.muted = true;
    this.source = context.createMediaStreamSource(
      new MediaStream([track.mediaStreamTrack])
    );
    this.gain = context.createGain();
    this.gain.gain.value = 0;
    this.panner = context.createStereoPanner();
    this.source
      .connect(this.gain)
      .connect(this.panner)
      .connect(context.destination);
    // 実際に出している音の大きさを、参加者のリストの技術の情報で示すために測る。
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 512;
    this.samples = new Float32Array(this.analyser.fftSize);
    this.panner.connect(this.analyser);
  }

  /** 音量 (0〜1) と左右の定位 (-1〜1) を設定する。 */
  update(gain: number, pan: number): void {
    const now = this.context.currentTime;
    this.gain.gain.setTargetAtTime(gain, now, SMOOTHING_SECONDS);
    this.panner.pan.setTargetAtTime(pan, now, SMOOTHING_SECONDS);
  }

  /** 音量と定位をかけた後の音の大きさを、実効値 (0〜1) で返す。 */
  outputLevel(): number {
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const sample of this.samples) sum += sample * sample;
    return Math.sqrt(sum / this.samples.length);
  }

  close(): void {
    this.source.disconnect();
    this.gain.disconnect();
    this.panner.disconnect();
    this.analyser.disconnect();
    this.track.detach(this.element);
  }
}
