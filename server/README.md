# Chain Poker ランキングサーバー（Cloudflare Workers + D1）

ゲーム側（`../index.html` の `RANK_API`）が空の間は、ランキングはこの端末の中だけで動きます。
このサーバーを用意して URL を入れると、全員で同じランキングを見られます。作りは TokiShogi の `server/` と同じです。

## 用意の手順（最初の1回）

```
cd server
npm install
npx wrangler login                              # ブラウザで Cloudflare にログイン（TokiShogi で済んでいれば不要）
npx wrangler d1 create chain-poker-rank         # 出てきた database_id を wrangler.toml の database_id に書く
npx wrangler d1 execute chain-poker-rank --remote --file=schema.sql
npx wrangler deploy                             # 出てきた URL（https://chain-poker-rank.<アカウント>.workers.dev）を控える
```

そのあと、`../index.html` の `const RANK_API=''` にその URL を入れて、公開します。
`wrangler.toml` の `ALLOW_ORIGINS` に、ゲームを公開するページの URL（例：`https://daisuqe.github.io`、Cloudflare Pages なら `https://○○.pages.dev`）を入れてください。ここにないページからは呼べません。

## 手元で試す

```
cd server
npx wrangler d1 execute chain-poker-rank --local --file=schema.sql
npx wrangler dev --local --port 8787
```

`RANK_API` を `http://localhost:8787` にして、`http://localhost:8770` でゲームを開きます。

## API

| | |
|---|---|
| `GET /api/ranking?modes=single,double` | 種類ごとの順位表（1人1つ、いちばん良いスコアで10位まで） |
| `POST /api/me` | 自分の登録の状態 |
| `POST /api/register` | 名前を登録（どの言語でも見た目で1〜4文字。一度だけで、あとから変えられない） |
| `POST /api/start` | ゲームを始めるときの引換券 |
| `POST /api/score` | スコアを送る（点数はサーバーが役から計算する） |

種類：`single` `double`、SAME DECK は `fixed`（SINGLE DECK A）`sd_s2` `sd_s3`（SINGLE DECK B・C）`sd_d1` `sd_d2` `sd_d3`（DOUBLE DECK A〜C）。

## 名前

- どの言語でもよく、見た目の文字で1〜4文字（絵文字や合成文字も1文字と数える）
- 大文字・小文字、全角・半角の違いは同じ名前とみなす
- 制御文字・見えない文字・`<` `>` は使えない
- 端末が作った秘密の印（token）の SHA-256 だけを保存し、名前の持ち主を確かめる

## 不正への備え（簡易）

結果はゲーム側から送るため、悪意があれば偽装できます。個人のゲームとして、次までにしています。
- 点数は送られてきた役（HIGH CARD〜FIVE CARD の番号の並び）からサーバーが計算する。役の数はその種類の最大まで
- 引換券はゲームを始めたときに1つ。1回きり、30日以内、役1つあたり2秒以上たってから
- 登録は同じ接続元から1時間に5回まで、スコアは1時間に120回まで
