// Chain Poker のランキングサーバー（Cloudflare Workers + D1）
//   GET  /api/ranking?modes=single,double     種類ごとの順位表（1人1つ、いちばん良いスコアで10位まで）
//   POST /api/me        { name, token }        自分の登録の状態
//   POST /api/register  { name, token }        名前を登録（一度だけ。あとから変えられない）
//   POST /api/start     { mode }               ゲームを始めるときの引換券（nonce）
//   POST /api/score     { name, token, nonce, mode, hands }   スコアを送る。点数はサーバーが役から計算する

// 種類ごとの役の最大数（山札の枚数 / 5）。ゲームの MODES と同じ
const MODES = { single: 11, double: 22, fixed: 11, sd_s2: 11, sd_s3: 11, sd_d1: 22, sd_d2: 22, sd_d3: 22 };
const POINTS = [10, 30, 80, 150, 250, 400, 600, 1000, 2000, 3000, 5000];   // HIGH CARD … FIVE CARD
const CLEAR_BONUS = 1000;
const TOP = 10;
const SEC_PER_HAND = 2;                 // 1役あたりこの秒数より速くは遊べない（簡単な不正よけ）
const MAX_GAME_SEC = 60 * 60 * 24 * 30; // 引換券は30日まで（CONTINUE で日をまたいでもよい）
const REGISTER_PER_HOUR = 5;
const SCORE_PER_HOUR = 120;

const json = (obj, status, headers) => new Response(JSON.stringify(obj), { status: status || 200, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
const now = () => Date.now();

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allow = (env.ALLOW_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  return allow.includes(origin) ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' } : { 'Vary': 'Origin' };
}
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}
const newNonce = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

// ----- 名前：どの言語でもよい。見た目の文字で1〜4文字 -----
const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function cleanName(s) { return String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim(); }
// 使えない文字：制御文字・見えない文字（ゼロ幅など）・< >
const BAD_CHARS = new RegExp('[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff<>]');
function nameError(name) {
  if (!name) return 'empty';
  if (BAD_CHARS.test(name)) return 'bad-char';
  const n = [...seg.segment(name)].length;
  if (n > 4) return 'too-long';
  return null;
}
const nameKey = name => name.normalize('NFKC').toLowerCase();   // 大文字小文字・全角半角の違いは同じ名前とみなす

async function authUser(env, name, token) {
  name = cleanName(name);
  if (nameError(name) || typeof token !== 'string' || token.length < 16 || token.length > 128) return null;
  const row = await env.DB.prepare('SELECT name, token_hash FROM players WHERE name_key=?1').bind(nameKey(name)).first();
  if (!row || row.token_hash !== await sha256(token)) return null;
  return row;
}
async function rateLimit(env, key, limit, windowSec) {
  const t = now();
  const row = await env.DB.prepare('SELECT n, reset_at FROM ratelimit WHERE k=?1').bind(key).first();
  if (!row || row.reset_at < t) {
    await env.DB.prepare('INSERT OR REPLACE INTO ratelimit (k, n, reset_at) VALUES (?1, 1, ?2)').bind(key, t + windowSec * 1000).run();
    return true;
  }
  if (row.n >= limit) return false;
  await env.DB.prepare('UPDATE ratelimit SET n = n + 1 WHERE k=?1').bind(key).run();
  return true;
}
const ipKey = async (request, kind) => kind + ':' + await sha256(request.headers.get('CF-Connecting-IP') || 'unknown');

// 種類ごとの順位表：1人1つ（いちばん良いスコア）。同点は先に出した人が上
async function ranking(env, mode) {
  const { results } = await env.DB.prepare(
    'SELECT name, MAX(score) AS score, MIN(created_at) AS at FROM scores WHERE mode=?1 GROUP BY name ORDER BY score DESC, at ASC LIMIT ?2'
  ).bind(mode, TOP).all();
  return results.map(r => ({ name: r.name, score: r.score }));
}
async function rankOf(env, mode, name) {
  const best = await env.DB.prepare('SELECT MAX(score) AS s FROM scores WHERE mode=?1 AND name=?2').bind(mode, name).first();
  if (!best || best.s == null) return null;
  const above = await env.DB.prepare('SELECT COUNT(*) AS n FROM (SELECT name, MAX(score) AS s FROM scores WHERE mode=?1 GROUP BY name) WHERE s > ?2').bind(mode, best.s).first();
  return { rank: above.n + 1, best: best.s };
}

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  let body = {};
  if (request.method === 'POST') { try { body = await request.json(); } catch (e) { return json({ error: 'bad-json' }, 400); } }

  if (path === '/api/ranking' && request.method === 'GET') {
    const modes = (url.searchParams.get('modes') || 'single').split(',').filter(m => MODES[m]).slice(0, 8);
    const out = {};
    for (const m of modes) out[m] = await ranking(env, m);
    return json({ rankings: out });
  }

  if (path === '/api/me' && request.method === 'POST') {
    const u = await authUser(env, body.name, body.token);
    return json(u ? { registered: true, name: u.name } : { registered: false });
  }

  if (path === '/api/register' && request.method === 'POST') {
    const name = cleanName(body.name);
    const err = nameError(name);
    if (err) return json({ ok: false, error: err });
    if (typeof body.token !== 'string' || body.token.length < 16 || body.token.length > 128) return json({ ok: false, error: 'bad-token' }, 400);
    if (!await rateLimit(env, await ipKey(request, 'reg'), REGISTER_PER_HOUR, 3600)) return json({ ok: false, error: 'rate' }, 429);
    const taken = await env.DB.prepare('SELECT 1 FROM players WHERE name_key=?1').bind(nameKey(name)).first();
    if (taken) return json({ ok: false, error: 'taken' });
    await env.DB.prepare('INSERT INTO players (name, name_key, token_hash, created_at) VALUES (?1, ?2, ?3, ?4)')
      .bind(name, nameKey(name), await sha256(body.token), now()).run();
    return json({ ok: true, name });
  }

  if (path === '/api/start' && request.method === 'POST') {
    if (!MODES[body.mode]) return json({ error: 'bad-mode' }, 400);
    const nonce = newNonce();
    await env.DB.prepare('INSERT INTO tickets (nonce, mode, issued_at) VALUES (?1, ?2, ?3)').bind(nonce, body.mode, now()).run();
    await env.DB.prepare('DELETE FROM tickets WHERE issued_at < ?1').bind(now() - MAX_GAME_SEC * 1000).run();   // 古い引換券の掃除
    return json({ nonce });
  }

  if (path === '/api/score' && request.method === 'POST') {
    const u = await authUser(env, body.name, body.token);
    if (!u) return json({ ok: false, error: 'auth' }, 403);
    const mode = body.mode, max = MODES[mode];
    if (!max) return json({ ok: false, error: 'bad-mode' }, 400);
    const hands = body.hands;
    if (!Array.isArray(hands) || hands.length > max || hands.some(h => !Number.isInteger(h) || h < 0 || h >= POINTS.length)) return json({ ok: false, error: 'bad-hands' }, 400);
    if (!await rateLimit(env, await ipKey(request, 'score'), SCORE_PER_HOUR, 3600)) return json({ ok: false, error: 'rate' }, 429);
    // 引換券：1回きり。この種類のもので、役の数に見合う時間がたっていること
    const t = typeof body.nonce === 'string' && body.nonce.length <= 64 ? await env.DB.prepare('SELECT mode, issued_at FROM tickets WHERE nonce=?1').bind(body.nonce).first() : null;
    if (!t || t.mode !== mode) return json({ ok: false, error: 'ticket' });
    const age = (now() - t.issued_at) / 1000;
    if (age < hands.length * SEC_PER_HAND || age > MAX_GAME_SEC) return json({ ok: false, error: 'ticket' });
    await env.DB.prepare('DELETE FROM tickets WHERE nonce=?1').bind(body.nonce).run();
    // 点数は役から計算する（送られてきた点数は使わない）。山札を使い切った＝役の数が最大なら ALL CLEAR
    const score = hands.reduce((a, h) => a + POINTS[h], 0) + (hands.length === max ? CLEAR_BONUS : 0);
    await env.DB.prepare('INSERT INTO scores (name, mode, score, hands, created_at) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(u.name, mode, score, JSON.stringify(hands), now()).run();
    const r = await rankOf(env, mode, u.name);
    return json({ ok: true, score, rank: r.rank, best: r.best, inTop: r.rank <= TOP });
  }

  return json({ error: 'not-found' }, 404);
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res;
    try { res = await handle(request, env); } catch (e) { res = json({ error: 'server-error' }, 500); }
    const h = new Headers(res.headers);
    for (const [k, v] of Object.entries(cors)) h.set(k, v);
    return new Response(res.body, { status: res.status, headers: h });
  },
};
