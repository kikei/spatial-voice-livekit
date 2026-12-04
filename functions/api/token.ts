import {
  AccessToken,
  RoomConfiguration,
  TrackSource,
} from 'livekit-server-sdk';

interface Env {
  LIVEKIT_API_KEY?: string;
  LIVEKIT_API_SECRET?: string;
  LIVEKIT_URL?: string;
  ROOM_PASSPHRASE?: string;
}

// 部屋は 1 つだけ使う。
const ROOM_NAME = 'main';
const NAME_MAX_LENGTH = 20;
const MAX_PARTICIPANTS = 10;
const BODY_MAX_BYTES = 2048;
// 入室の操作の直後に使うだけなので短くする。入室した後の再接続には、LiveKit の
// サーバーが接続中に配る新しいトークンを使う。
const TOKEN_TTL = '10m';

/**
 * 名前と合言葉を受け取り、合言葉が ROOM_PASSPHRASE と一致したときだけ、部屋に
 * 入るトークンを返す。
 *
 * 要求の本文: {"name": "...", "passphrase": "..."}
 * 応答の本文: {"token": "...", "url": "wss://..."}。失敗のときは {"error": "..."}
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const apiKey = env.LIVEKIT_API_KEY;
  const apiSecret = env.LIVEKIT_API_SECRET;
  const url = env.LIVEKIT_URL;
  const roomPassphrase = env.ROOM_PASSPHRASE;
  // 合言葉が空のまま公開すると誰でも入れるので、設定が欠けていれば発行しない。
  if (!apiKey || !apiSecret || !url || !roomPassphrase) {
    return errorResponse(500, 'サーバーの設定が足りません');
  }

  // 本文を読み込む前に、申告された長さで大きすぎる要求を断る。
  const declaredLength = Number(request.headers.get('Content-Length') ?? 0);
  if (declaredLength > BODY_MAX_BYTES) {
    return errorResponse(413, '要求が大きすぎます');
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > BODY_MAX_BYTES) {
    return errorResponse(413, '要求が大きすぎます');
  }
  let body: { name?: unknown; passphrase?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return errorResponse(400, '要求の形式が正しくありません');
  }
  if (typeof body !== 'object' || body === null) {
    return errorResponse(400, '要求の形式が正しくありません');
  }

  const name = normalizeName(body.name);
  if (!name) {
    return errorResponse(
      400,
      `名前を 1〜${NAME_MAX_LENGTH} 文字で入れてください`
    );
  }
  const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';
  if (!(await equalsInConstantTime(passphrase, roomPassphrase))) {
    return errorResponse(401, '合言葉が違います');
  }

  // 名前は重なってもよいので、参加者の識別子は名前と別に毎回作る。
  const token = new AccessToken(apiKey, apiSecret, {
    identity: crypto.randomUUID(),
    name,
    ttl: TOKEN_TTL,
  });
  token.addGrant({
    room: ROOM_NAME,
    roomJoin: true,
    canSubscribe: true,
    canPublish: true,
    // 送れるのはマイクの音声、カメラの映像、画面の共有の映像だけにする。画面の共有の
    // 音声 (タブの音声など) は送らせない。
    canPublishSources: [
      TrackSource.MICROPHONE,
      TrackSource.CAMERA,
      TrackSource.SCREEN_SHARE,
    ],
    canPublishData: true,
    // 位置と色を参加者の属性に書くのに要る。
    canUpdateOwnMetadata: true,
  });
  // 部屋に入れるのは 10 人まで。LiveKit が部屋を作るときに、この設定を使う。
  // すでにある部屋は、閉じるまで作ったときの設定のまま。
  token.roomConfig = new RoomConfiguration({
    maxParticipants: MAX_PARTICIPANTS,
  });

  return Response.json(
    { token: await token.toJwt(), url },
    { headers: { 'Cache-Control': 'no-store' } }
  );
};

/**
 * 表示用の名前に整える。制御文字と書字方向の制御文字を除き、前後の空白を除く。
 * 長さが 1〜NAME_MAX_LENGTH 文字の範囲に無いときと、目に見える文字を含まない
 * ときは undefined を返す。
 */
function normalizeName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, '')
    .trim();
  const length = [...name].length;
  if (length < 1 || length > NAME_MAX_LENGTH) return undefined;
  // 幅の無い文字、ハングルの埋め字、点字の空白 (U+2800) なども、目に見える文字に
  // 数えない。
  return /[^\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/u.test(name)
    ? name
    : undefined;
}

/**
 * 2 つの文字列が等しいかを、内容によらない時間で判定する。
 */
async function equalsInConstantTime(a: string, b: string): Promise<boolean> {
  // 長さの違う値を比べると長さが漏れるので、ハッシュにして長さを揃えてから比べる。
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(hashA, hashB);
}

function errorResponse(status: number, message: string): Response {
  return Response.json(
    { error: message },
    { status, headers: { 'Cache-Control': 'no-store' } }
  );
}
