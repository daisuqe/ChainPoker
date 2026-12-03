// Chain Poker のランキングサーバー（Cloudflare Workers + D1）
//   GET  /api/ranking?modes=single,double     種類ごとの順位表（1人1つ、いちばん良いスコアで10位まで）
//   POST /api/start     { mode }               ゲームを始めるときの引換券（nonce）
//   POST /api/score     { name, nonce, mode, hands }   スコアを送る。点数はサーバーが役から計算する
// 名前の持ち主は確かめない（ユーザーの方針：同じ名前で別の端末からも遊べる。そのかわり他人も同じ名前で送れる）。
// 順位表は名前ごとにいちばん良いスコア1つだけ。8種類あるので、1人が8つの順位表に入ることはある

// 種類ごとの役の最大数（山札の枚数 / 5）。ゲームの MODES と同じ
const MODES = { single: 11, double: 22, fixed: 11, sd_s2: 11, sd_s3: 11, sd_d1: 22, sd_d2: 22, sd_d3: 22 };
for (const k of Object.keys(MODES)) MODES[k + '_n'] = MODES[k];   // NEXT 5（次の5枚が見える）は別のランキング
const POINTS = [10, 30, 80, 150, 250, 400, 600, 1000, 2000, 3000, 5000];   // HIGH CARD … FIVE CARD
const CLEAR_BONUS = 1000;
const TOP = 10;
const SEC_PER_HAND = 2;                 // 1役あたりこの秒数より速くは遊べない（簡単な不正よけ）
const MAX_GAME_SEC = 60 * 60 * 24 * 30; // 引換券は30日まで（CONTINUE で日をまたいでもよい）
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
/* 使えない名前（下品・悪意のある言葉）。完全ではなく「なるべく」。サーバーとゲームで同じものを使う
   比べる前に：NFKC・小文字・カタカナ→ひらがな・数字や記号の置きかえ（0→o など）・空白と記号を消す */
const BAD_PART=['fuck','fuk','fck','shit','cunt','dick','cock','puss','slut','whor','bitc','nigg','nigr','nazi','hitl','porn','rape','twat','wank','jizz','kike','spic','chink','retard','faggot','dildo','penis','vagin','anus','anal','boob','tits','cum',
  'ちんこ','ちんぽ','ちんちん','まんこ','うんこ','うんち','せっくす','おっぱい','ころす','ころせ','しね','きちがい','きちが','がいじ','ちょん','しなじん','れいぷ','ふぁっく','やりまん','やりちん','ちくび','いんぽ','死ね','氏ね','殺す','殺せ','糞','屑','犯す','強姦','売春','支那','池沼','基地外','害児','肉便器','淫','痴漢',
  '씨발','시발','ㅅㅂ','ㅆㅂ','병신','ㅂㅅ','좆','존나','개새','새끼','지랄','애미','니미','보지','자지','섹스','꺼져','닥쳐','엠창','느금','쪽발','쪽바리','한남충','김치녀','창녀','걸레',
  '傻逼','操你','妈的','他妈','屌','日你','婊子','鸡巴'];
const BAD_EXACT=['ass','fag','sex','kkk','tit','dik','wtf','stfu','gay','hoe','ho','die','kill','jap','うざい','かす','ばか','あほ','ごみ','くず','ぶす','でぶ','はげ','미친','바보','멍청'];
function badKey(t){
  let s=String(t||'').normalize('NFKC').toLowerCase();
  s=s.replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-0x60));   // カタカナ→ひらがな
  s=s.replace(/[0134578@$!|]/g,c=>({'0':'o','1':'i','3':'e','4':'a','5':'s','7':'t','8':'b','@':'a','$':'s','!':'i','|':'i'})[c]);
  return s.replace(/[\s\-_.・ー〜~*+=#^'"`,:;()\[\]{}<>\/\\?]/g,'');
}
function badName(t){const k=badKey(t);if(!k)return false;return BAD_EXACT.includes(k)||BAD_PART.some(w=>k.includes(w))}

function nameError(name) {
  if (!name) return 'empty';
  if (BAD_CHARS.test(name)) return 'bad-char';
  const n = [...seg.segment(name)].length;
  if (n > 4) return 'too-long';
  if (badName(name)) return 'bad-word';
  return null;
}
const nameKey = name => name.normalize('NFKC').toLowerCase();   // 大文字小文字・全角半角の違いは同じ名前とみなす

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
    const modes = (url.searchParams.get('modes') || 'single').split(',').filter(m => MODES[m]).slice(0, 16);
    const out = {};
    for (const m of modes) out[m] = await ranking(env, m);
    return json({ rankings: out });
  }

  if (path === '/api/start' && request.method === 'POST') {
    if (!MODES[body.mode]) return json({ error: 'bad-mode' }, 400);
    const nonce = newNonce();
    await env.DB.prepare('INSERT INTO tickets (nonce, mode, issued_at) VALUES (?1, ?2, ?3)').bind(nonce, body.mode, now()).run();
    await env.DB.prepare('DELETE FROM tickets WHERE issued_at < ?1').bind(now() - MAX_GAME_SEC * 1000).run();   // 古い引換券の掃除
    return json({ nonce });
  }

  if (path === '/api/score' && request.method === 'POST') {
    const name = cleanName(body.name);
    const nerr = nameError(name);
    if (nerr) return json({ ok: false, error: nerr });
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
      .bind(name, mode, score, JSON.stringify(hands), now()).run();
    const r = await rankOf(env, mode, name);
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
