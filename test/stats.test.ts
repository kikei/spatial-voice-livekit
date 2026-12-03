import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  kbps,
  readInbound,
  readOutbound,
  readRoundTripTime,
  type StatsReport,
} from '../src/stats.ts';

// ブラウザの RTCStatsReport と同じく、id から項目を引ける Map で統計を作る。
function report(...entries: Record<string, unknown>[]): StatsReport {
  return new Map(entries.map(entry => [String(entry.id), entry]));
}

test('受けている映像の解像度、コマ数、累計、コーデックを読む', () => {
  const sample = readInbound(
    report(
      { id: 'C1', type: 'codec', mimeType: 'video/VP8' },
      {
        id: 'I1',
        type: 'inbound-rtp',
        kind: 'video',
        timestamp: 5000,
        bytesReceived: 12000,
        packetsLost: 3,
        frameWidth: 320,
        frameHeight: 180,
        framesPerSecond: 24,
        codecId: 'C1',
      }
    )
  );
  assert.deepEqual(sample, {
    timestamp: 5000,
    bytes: 12000,
    packetsLost: 3,
    width: 320,
    height: 180,
    fps: 24,
    codec: 'VP8',
  });
});

test('音声には解像度が無く、受けていなければ undefined を返す', () => {
  const audio = readInbound(
    report({
      id: 'I1',
      type: 'inbound-rtp',
      timestamp: 1000,
      bytesReceived: 400,
    })
  );
  assert.equal(audio?.width, undefined);
  assert.equal(audio?.fps, undefined);
  assert.equal(audio?.codec, undefined);
  assert.equal(audio?.packetsLost, 0);
  assert.equal(readInbound(report({ id: 'T1', type: 'transport' })), undefined);
});

test('送っている層を小さい順 (q、h) に読み、制限の理由は none のとき省く', () => {
  const samples = readOutbound(
    report(
      {
        id: 'O2',
        type: 'outbound-rtp',
        rid: 'h',
        timestamp: 2000,
        bytesSent: 9000,
        qualityLimitationReason: 'bandwidth',
      },
      {
        id: 'O1',
        type: 'outbound-rtp',
        rid: 'q',
        timestamp: 2000,
        bytesSent: 3000,
        frameWidth: 320,
        frameHeight: 180,
        framesPerSecond: 15,
        qualityLimitationReason: 'none',
      },
      { id: 'R1', type: 'remote-inbound-rtp' }
    )
  );
  assert.deepEqual(
    samples.map(s => [s.rid, s.bytes, s.width, s.limitation]),
    [
      ['q', 3000, 320, undefined],
      ['h', 9000, undefined, 'bandwidth'],
    ]
  );
});

test('往復の時間は、使っている候補の組の値をミリ秒にして返す', () => {
  const selected = report(
    { id: 'T1', type: 'transport', selectedCandidatePairId: 'P2' },
    { id: 'P1', type: 'candidate-pair', currentRoundTripTime: 0.5 },
    { id: 'P2', type: 'candidate-pair', currentRoundTripTime: 0.042 }
  );
  assert.equal(readRoundTripTime(selected), 42);

  // transport の項目が無いブラウザでは、選ばれて疎通した組の値を使う。
  const nominated = report(
    {
      id: 'P1',
      type: 'candidate-pair',
      nominated: false,
      state: 'succeeded',
      currentRoundTripTime: 0.5,
    },
    {
      id: 'P2',
      type: 'candidate-pair',
      nominated: true,
      state: 'succeeded',
      currentRoundTripTime: 0.01,
    }
  );
  assert.equal(readRoundTripTime(nominated), 10);
  assert.equal(readRoundTripTime(report()), undefined);
});

test('ビットレートは 2 つの時点の累計の差から求める', () => {
  assert.equal(
    kbps({ timestamp: 1000, bytes: 0 }, { timestamp: 2000, bytes: 20000 }),
    160
  );
  assert.equal(kbps(undefined, { timestamp: 2000, bytes: 20000 }), undefined);
  // 時間が進んでいないときと、送り直しなどで累計が減ったときは求めない。
  assert.equal(
    kbps({ timestamp: 2000, bytes: 0 }, { timestamp: 2000, bytes: 10 }),
    undefined
  );
  assert.equal(
    kbps({ timestamp: 1000, bytes: 500 }, { timestamp: 2000, bytes: 100 }),
    undefined
  );
});
