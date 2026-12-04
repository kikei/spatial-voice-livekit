// ボタンと印に使う線のアイコン。24 × 24 の枠に、文字と同じ色の線で描く。

const PATHS = {
  mic:
    '<rect x="9" y="3" width="6" height="11" rx="3"/>' +
    '<path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/>',
  micOff:
    '<rect x="9" y="3" width="6" height="11" rx="3"/>' +
    '<path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7M4 4l16 16"/>',
  camera:
    '<rect x="3" y="6.5" width="12.5" height="11" rx="2.5"/>' +
    '<path d="M15.5 10.5 21 7.5v9l-5.5-3"/>',
  cameraOff:
    '<rect x="3" y="6.5" width="12.5" height="11" rx="2.5"/>' +
    '<path d="M15.5 10.5 21 7.5v9l-5.5-3M3 3l18 18"/>',
  // カメラの中に、回る向きの矢印。
  cameraSwitch:
    '<rect x="3" y="6.5" width="18" height="12.5" rx="2.5"/>' +
    '<path d="M9 6.5l1.2-2h3.6l1.2 2M8.8 12.2a3.3 3.3 0 0 1 5.9-1.7' +
    'M15.2 13.3a3.3 3.3 0 0 1-5.9 1.7M14.9 8.6v2h-2M9.1 16.9v-2h2"/>',
  // 画面の枠の中に、上向きの矢印。
  screenShare:
    '<rect x="3" y="4.5" width="18" height="12.5" rx="2.5"/>' +
    '<path d="M9 20.5h6M12 17v3.5M12 14V8M9.5 10.5 12 8l2.5 2.5"/>',
  // 画面の枠の中に「HD」の文字。
  highQuality:
    '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/>' +
    '<path d="M7 9.5v5M10.5 9.5v5M7 12h3.5M13.5 9.5v5h1.5a2.5 2.5 0 0 0 0-5z"/>',
  // 吹き出しの中に、文の 2 本の線。
  chat:
    '<path d="M5.5 4.5h13A2.5 2.5 0 0 1 21 7v7.5a2.5 2.5 0 0 1-2.5 2.5H11l-4 3.5V17H5.5' +
    'A2.5 2.5 0 0 1 3 14.5V7a2.5 2.5 0 0 1 2.5-2.5zM7.5 9h9M7.5 12.5h6"/>',
  leave:
    '<path d="M14 4h3.5A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5H14' +
    'M10 8l-4 4 4 4M6 12h10"/>',
  speaker:
    '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4zM15.5 9a4 4 0 0 1 0 6' +
    'M18 6.5a7.5 7.5 0 0 1 0 11"/>',
} as const;

export type IconName = keyof typeof PATHS;

/** アイコンの SVG の文字列を返す。中身は固定の図形だけで、外から来た値は入らない。 */
export function icon(name: IconName): string {
  return (
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round">${PATHS[name]}</svg>`
  );
}
