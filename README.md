# spatial-voice-livekit

声だけで集まる平面。参加者は平面の上の色の違う ○ で、近くにいる人の声ほど大きく聞こえ、遠くにいる人の声は
聞こえない。少人数のリモート飲み会で、いくつかの輪に分かれて話すための試作。仕様は [SPEC_ja.md](SPEC_ja.md) に書く。

## 構成

- 画面: Vite と TypeScript (`src/`、フレームワークなし)。ビルドした静的なファイルを Cloudflare Pages に置く
- トークンの発行: Cloudflare Pages Functions (`functions/api/token.ts`)
- 音声の中継: LiveKit (`livekit-client` 2.x、`livekit-server-sdk` 2.x)

```
src/main.ts         入室、LiveKit の部屋への接続、位置の配布、距離による音量と購読の切り替え
src/space.ts        平面の大きさ、距離と音量の関係、位置の文字列の形 (テストの対象)
src/audio.ts        相手 1 人分の音声の再生 (Web Audio で音量と左右の定位を変える)
src/plane.ts        平面と ○ の表示、自分の ○ を動かす操作
functions/api/token.ts  合言葉を確かめてトークンを返す
test/space.test.ts  src/space.ts のテスト
```

## ローカルでの動かし方

Node.js 22.18 以上と、LiveKit のサーバー (`livekit-server`) を用意する。macOS は `brew install livekit`、Linux と
Windows は [GitHub のリリース](https://github.com/livekit/livekit/releases) から取る。

```bash
npm ci
cp .dev.vars.example .dev.vars   # ROOM_PASSPHRASE を好きな合言葉に変える

# 別の端末で、LiveKit のサーバーを開発モードで動かす (鍵は devkey / secret)
livekit-server --dev

npm run dev                      # ビルドして http://127.0.0.1:8788 で開く
```

ブラウザの 2 つのタブで、別々の名前で入る。URL に `?debug` を付けると、相手ごとの距離、音量、購読の状態、
実際に出している音の大きさを右上に表示する。2 つのタブは同じマイクの音を拾うので、イヤホンで聞く。

ほかのコマンド:

- `npm test`: `src/space.ts` のテスト (Node.js の `node --test`)
- `npm run typecheck`: 画面、Functions、テストの型の検査
- `npm run format`: Prettier で整形する

## Cloudflare Pages への載せ方

### LiveKit Cloud

[LiveKit Cloud](https://cloud.livekit.io/) でプロジェクトを作る (無料の Build プランでよい)。プロジェクトの
Settings の API keys で鍵を作り、次の 3 つを控える。

- URL (`wss://<プロジェクト>.livekit.cloud`)
- API key
- API secret

### Pages のプロジェクト

1. Cloudflare のダッシュボードの Workers & Pages で、Pages のプロジェクトを作り、GitHub の
   `kikei/spatial-voice-livekit` を結び付ける
2. ビルドの設定を次のようにする
   - Framework preset: None
   - Build command: `npm run build`
   - Build output directory: `dist`
   - Root directory: 空のまま
3. プロジェクトの Settings の Variables and Secrets で、Production に次の 4 つを Secret (Encrypt) として
   登録する
   - `LIVEKIT_API_KEY`: LiveKit の API key
   - `LIVEKIT_API_SECRET`: LiveKit の API secret
   - `LIVEKIT_URL`: LiveKit の URL (`wss://...`)
   - `ROOM_PASSPHRASE`: 参加者に伝える合言葉
4. デプロイし、`https://<プロジェクト>.pages.dev` を開く

リポジトリの `wrangler.toml` は、Pages のプロジェクトの設定 (ビルドの出力先と compatibility date) の正になる。
Cloudflare の文書は、このファイルを使うプロジェクトでもダッシュボードから Secret を登録する手順を示しているので、
4 つの値は Secret として登録する。ダッシュボードの代わりに `npx wrangler pages secret put LIVEKIT_API_KEY --project-name <プロジェクト>` でも
登録できる。Preview に値を登録しなければ、プレビューのデプロイではトークンを発行しない。

### 合言葉

トークンの発行には試行の回数の制限が無い。合言葉は推測されにくい長さにし、参加者だけに伝える。独自のドメインを
付けたときは、Cloudflare の WAF の rate limiting で `/api/token` への要求の回数を絞れる。
