// 一時的なチャットの文の扱い。送る側と受ける側で同じ規則を使う。

/** 1 回に送る文の長さの上限 (文字の数)。 */
export const CHAT_MAX_LENGTH = 200;

// 文を出しておく時間。短い文でも読める長さを最低とし、1 文字ごとに足して、上限で
// 打ち切る。30 文字で約 10 秒。
const CHAT_BASE_MS = 7000;
const CHAT_MS_PER_CHAR = 100;
const CHAT_MAX_MS = 20000;

/** 画面に出している文。id は文ごとに変わり、同じ人の次の文と見分けるのに使う。 */
export type ChatBubble = { id: number; text: string };

/**
 * 送る文や届いた文を、表示する形に整える。制御文字を空白に替え、書字方向の制御
 * 文字を除き、前後の空白を除いて、CHAT_MAX_LENGTH 文字までに切る。目に見える
 * 文字を含まないときは undefined を返す。
 */
export function normalizeChat(text: string): string | undefined {
  // 文字の数で切る前に、長すぎる文を短くして、後の処理の量を抑える。どの文字も
  // UTF-16 で 2 単位以下なので、上限の 2 倍の単位を残せば上限の文字の数は残る。
  const normalized = text
    .slice(0, CHAT_MAX_LENGTH * 2)
    .normalize('NFC')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\p{Bidi_Control}/gu, '')
    .trim();
  const cut = [...normalized].slice(0, CHAT_MAX_LENGTH).join('').trimEnd();
  // 幅の無い文字、ハングルの埋め字、点字の空白 (U+2800) なども、目に見える文字に
  // 数えない。
  return /[^\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}⠀]/u.test(cut)
    ? cut
    : undefined;
}

/** 文を出しておく時間 (ミリ秒)。長い文ほど長く出す。 */
export function chatDurationMs(text: string): number {
  return Math.min(
    CHAT_MAX_MS,
    CHAT_BASE_MS + [...text].length * CHAT_MS_PER_CHAR
  );
}

/** 文の一部分。href があれば、その部分はリンクにする。 */
export type ChatPart = { text: string; href?: string };

// URL の候補。空白と、URL の後に続きやすい全角の括弧と句読点の手前までとする。
const URL_CANDIDATE = /\bhttps?:\/\/[^\s<>"'`「」『』（）【】、。，．！？]+/giu;
// URL の末尾に付いた句読点は、URL に含めない。
const TRAILING_PUNCTUATION = /[.,!?:;]+$/;

/**
 * 文を、リンクにする URL とそれ以外の部分に分ける。リンクにするのは http と https
 * の URL だけ。部分をつなぐと元の文になる。
 */
export function splitLinks(text: string): ChatPart[] {
  const parts: ChatPart[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_CANDIDATE)) {
    let candidate = match[0].replace(TRAILING_PUNCTUATION, '');
    // 「(https://example.com)」のように括弧で囲んだときの閉じ括弧は含めない。
    if (candidate.endsWith(')') && !candidate.includes('(')) {
      candidate = candidate.slice(0, -1);
    }
    const href = linkTarget(candidate);
    if (!href) continue;
    const start = match.index;
    if (start > last) parts.push({ text: text.slice(last, start) });
    parts.push({ text: candidate, href });
    last = start + candidate.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

// URL として読めて、http か https で、ホストのあるものだけ、リンク先を返す。
function linkTarget(candidate: string): string | undefined {
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  return url.hostname ? url.href : undefined;
}
