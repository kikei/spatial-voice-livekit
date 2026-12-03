// livekit-client のトラックから取った WebRTC の統計 (RTCStatsReport) を読む。

/** 統計の 1 項目。種類 (type) ごとに持つ欄が違う。 */
type StatsEntry = Record<string, unknown>;

/** RTCStatsReport のうち、読むのに使う部分。 */
export type StatsReport = {
  values(): Iterable<StatsEntry>;
  get(id: string): StatsEntry | undefined;
};

/** 送った量か受けた量の、ある時点の累計。timestamp はミリ秒。 */
export type ByteCount = { timestamp: number; bytes: number };

/** 受けている 1 本の音声か映像の、ある時点の値。 */
export type InboundSample = ByteCount & {
  packetsLost: number;
  width?: number;
  height?: number;
  fps?: number;
  codec?: string;
};

/** 送っている映像の 1 つの層の、ある時点の値。 */
export type OutboundSample = ByteCount & {
  /** 層の名前。livekit-client は小さい順に q、h、f と名付ける。 */
  rid: string;
  width?: number;
  height?: number;
  fps?: number;
  /** 回線や CPU のために画質を落としているときの理由 (bandwidth、cpu など)。 */
  limitation?: string;
};

/** 受けている音声か映像の値を読む。受けていなければ undefined を返す。 */
export function readInbound(report: StatsReport): InboundSample | undefined {
  for (const entry of report.values()) {
    if (entry.type !== 'inbound-rtp') continue;
    return {
      timestamp: numberOf(entry.timestamp) ?? 0,
      bytes: numberOf(entry.bytesReceived) ?? 0,
      packetsLost: numberOf(entry.packetsLost) ?? 0,
      width: numberOf(entry.frameWidth),
      height: numberOf(entry.frameHeight),
      fps: numberOf(entry.framesPerSecond),
      codec: codecOf(report, entry),
    };
  }
  return undefined;
}

/** 送っている層ごとの値を、小さい層から順に読む。 */
export function readOutbound(report: StatsReport): OutboundSample[] {
  const samples: OutboundSample[] = [];
  for (const entry of report.values()) {
    if (entry.type !== 'outbound-rtp') continue;
    const limitation = entry.qualityLimitationReason;
    samples.push({
      rid: typeof entry.rid === 'string' ? entry.rid : '',
      timestamp: numberOf(entry.timestamp) ?? 0,
      bytes: numberOf(entry.bytesSent) ?? 0,
      width: numberOf(entry.frameWidth),
      height: numberOf(entry.frameHeight),
      fps: numberOf(entry.framesPerSecond),
      limitation:
        typeof limitation === 'string' && limitation !== 'none'
          ? limitation
          : undefined,
    });
  }
  return samples.sort((a, b) => layerRank(a.rid) - layerRank(b.rid));
}

/**
 * 接続の往復の時間 (ミリ秒) を読む。使っている候補の組 (candidate pair) の値で、
 * LiveKit のサーバーまでの往復にあたる。
 */
export function readRoundTripTime(report: StatsReport): number | undefined {
  let pair: StatsEntry | undefined;
  for (const entry of report.values()) {
    if (
      entry.type === 'transport' &&
      typeof entry.selectedCandidatePairId === 'string'
    ) {
      pair = report.get(entry.selectedCandidatePairId);
      break;
    }
  }
  if (!pair) {
    for (const entry of report.values()) {
      if (
        entry.type === 'candidate-pair' &&
        entry.nominated === true &&
        entry.state === 'succeeded'
      ) {
        pair = entry;
        break;
      }
    }
  }
  const seconds = numberOf(pair?.currentRoundTripTime);
  return seconds === undefined ? undefined : seconds * 1000;
}

/**
 * 2 つの時点の累計から、その間のビットレート (kbps) を求める。求められないとき
 * (前の値が無い、時間が進んでいない、累計が減った) は undefined を返す。
 */
export function kbps(
  previous: ByteCount | undefined,
  current: ByteCount
): number | undefined {
  if (!previous) return undefined;
  const elapsed = current.timestamp - previous.timestamp;
  const bytes = current.bytes - previous.bytes;
  if (elapsed <= 0 || bytes < 0) return undefined;
  // バイトを 8 倍してビットにし、ミリ秒で割ると kbps になる。
  return (bytes * 8) / elapsed;
}

// 層の小さい順の番号。名前の分からない層は最後にする。
function layerRank(rid: string): number {
  const rank = ['q', 'h', 'f'].indexOf(rid);
  return rank === -1 ? 3 : rank;
}

function codecOf(report: StatsReport, entry: StatsEntry): string | undefined {
  if (typeof entry.codecId !== 'string') return undefined;
  const mimeType = report.get(entry.codecId)?.mimeType;
  // "video/VP8" の "/" より後ろだけを使う。
  return typeof mimeType === 'string' ? mimeType.split('/').pop() : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}
