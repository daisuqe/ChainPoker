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
| `POST /api/start` | ゲームを始めるときの引換券 |
| `POST /api/score` | スコアを送る（点数はサーバーが役から計算する） |

種類：`single` `double`、SAME DECK は `fixed`（SINGLE DECK A）`sd_s2` `sd_s3`（SINGLE DECK B・C）`sd_d1` `sd_d2` `sd_d3`（DOUBLE DECK A〜C）。

## 名前

- どの言語でもよく、見た目の文字で1〜4文字（絵文字や合成文字も1文字と数える）
- 制御文字・見えない文字・`<` `>`、下品・悪意のある言葉（日本語・英語・韓国語・中国語の一覧。`badName`）は使えない
- 名前の持ち主は確かめない（ユーザーの方針）。別の端末でも同じ名前で遊べる。そのかわり他人が同じ名前で送ることもできる
- 順位表は名前ごとにいちばん良いスコア1つ。8種類あるので、1人が8つの順位表に入ることはある
- ゲーム側は名前を入れるとき、8つの順位表（最大80人）の名前と比べ、同じ名前があれば注意を出す（登録はできる）

## 不正への備え（簡易）

結果はゲーム側から送るため、悪意があれば偽装できます。個人のゲームとして、次までにしています。
- 点数は送られてきた役（HIGH CARD〜FIVE CARD の番号の並び）からサーバーが計算する。役の数はその種類の最大まで
- 引換券はゲームを始めたときに1つ。1回きり、30日以内、役1つあたり2秒以上たってから
- スコアは同じ接続元から1時間に120回まで
