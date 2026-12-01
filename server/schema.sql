-- Chain Poker のランキング（Cloudflare D1）。作り方は server/README.md
CREATE TABLE IF NOT EXISTS players (
  name       TEXT PRIMARY KEY,          -- 表示する名前（どの言語でも、見た目で1〜4文字）
  name_key   TEXT NOT NULL UNIQUE,      -- 重なりを調べる用（NFKC・小文字）
  token_hash TEXT NOT NULL,             -- 名前の持ち主の印（端末が作った token の SHA-256）
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS scores (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  mode       TEXT NOT NULL,             -- single / double / fixed, sd_s2, sd_s3（SAME DECK SINGLE）/ sd_d1〜3（SAME DECK DOUBLE）
  score      INTEGER NOT NULL,          -- 役から計算した点数
  hands      TEXT NOT NULL,             -- 作った役（JSON の配列）
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scores_mode ON scores (mode, score DESC);
CREATE INDEX IF NOT EXISTS idx_scores_name ON scores (mode, name);

-- ゲームを始めたときに渡す引換券（スコアを送るときに1回だけ使える）
CREATE TABLE IF NOT EXISTS tickets (nonce TEXT PRIMARY KEY, mode TEXT NOT NULL, issued_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS ratelimit (k TEXT PRIMARY KEY, n INTEGER NOT NULL, reset_at INTEGER NOT NULL);
