import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, BASE, HOUR_BUCKET, NOW, USER, call, loggedIn, makeEnv, setup, stubFetch, teardown } from './helpers.mjs';

const TOP = 'https://tomu-ai963.github.io/tomu-system/';
const DAY30 = 30 * 24 * 60 * 60;
const UUID = '11111111-2222-3333-4444-555555555555';

beforeEach(setup);
afterEach(teardown);

const requestLink = (env, body, headers) => call(env, 'POST', '/api/auth/request-link', { body, headers, auth: false });

test('request-link: メールを小文字にそろえ、15分のリンクを発行して送る', async () => {
  const env = makeEnv();
  const calls = stubFetch(() => Response.json({ id: 'x' }));
  const res = await requestLink(env, { email: '  User@Example.com ', redirect: TOP + 'apps/a/?q=1#h' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { success: true });

  const [key] = env.SUBSCRIPTIONS.keys('auth:link:');
  assert.equal(env.SUBSCRIPTIONS.ttl.get(key), 15 * 60);
  assert.deepEqual(env.SUBSCRIPTIONS.json(key), { email: USER, redirect: TOP + 'apps/a/' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.deepEqual(calls[0].body.to, [USER]);
  assert.ok(calls[0].body.html.includes(`${BASE}/api/auth/verify?token=${key.slice('auth:link:'.length)}`));
});

test('request-link: 許可していないサイトや壊れた URL への戻り先はトップに置き換える', async () => {
  for (const redirect of ['https://evil.example/x', 'javascript:alert(1)', 'not a url', undefined]) {
    const env = makeEnv();
    stubFetch(() => Response.json({}));
    await requestLink(env, { email: USER, redirect });
    assert.equal(env.SUBSCRIPTIONS.json(env.SUBSCRIPTIONS.keys('auth:link:')[0]).redirect, TOP, String(redirect));
  }
});

test('request-link: 不正な入力・設定なし・送信失敗', async () => {
  for (const email of [undefined, '', 'abc', 'a@b', 'a b@c.d', 123, 'a'.repeat(250) + '@b.co']) {
    const res = await requestLink(makeEnv(), { email });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'invalid_email');
  }
  const bad = await requestLink(makeEnv(), '{');
  assert.deepEqual([bad.status, bad.json.error], [400, 'Invalid JSON']);

  const noKey = await requestLink(makeEnv({}, { RESEND_API_KEY: undefined }), { email: USER });
  assert.deepEqual([noKey.status, noKey.json.error], [500, 'auth_not_configured']);

  stubFetch(() => new Response('ng', { status: 500 }));
  const failed = await requestLink(makeEnv(), { email: USER });
  assert.deepEqual([failed.status, failed.json.error], [502, 'send_failed']);
});

test('request-link: 1時間にメール5回・IP20回まで', async () => {
  stubFetch(() => Response.json({}));
  const env = makeEnv();
  for (let i = 0; i < 5; i++) assert.equal((await requestLink(env, { email: USER })).status, 200);
  const sixth = await requestLink(env, { email: USER });
  assert.deepEqual([sixth.status, sixth.json.error], [429, 'rate_limited']);
  const key = `rate:magic:${USER}:${HOUR_BUCKET}`;
  assert.equal(await env.SUBSCRIPTIONS.get(key), '5');
  assert.equal(env.SUBSCRIPTIONS.ttl.get(key), 3600);

  const headers = { 'CF-Connecting-IP': '192.0.2.1' };
  const env2 = makeEnv({ [`rate:magicip:192.0.2.1:${HOUR_BUCKET}`]: '19' });
  assert.equal((await requestLink(env2, { email: 'a@example.com' }, headers)).status, 200);
  assert.equal((await requestLink(env2, { email: 'b@example.com' }, headers)).status, 429);
});

test('verify: 30日のセッションを作って戻り先へ送り、同じリンクは2回使えない', async () => {
  const env = makeEnv({ ['auth:link:' + UUID]: JSON.stringify({ email: USER, redirect: TOP + 'apps/a/' }) });
  const res = await call(env, 'GET', '/api/auth/verify?token=' + UUID, { auth: false });
  assert.equal(res.status, 302);
  const [key] = env.SUBSCRIPTIONS.keys('session:');
  assert.equal(res.headers.get('Location'), `${TOP}apps/a/#tomu_sid=${key.slice('session:'.length)}`);
  assert.deepEqual(env.SUBSCRIPTIONS.json(key), { email: USER, expiry: NOW + DAY30 * 1000 });
  assert.equal(env.SUBSCRIPTIONS.ttl.get(key), DAY30);

  const again = await call(env, 'GET', '/api/auth/verify?token=' + UUID, { auth: false });
  assert.equal(again.status, 200);
  assert.match(again.text, /有効期限（15分）が切れています/);
  assert.equal(env.SUBSCRIPTIONS.keys('session:').length, 1);
});

test('verify: 形式が違うトークンは案内ページを返す', async () => {
  for (const q of ['', '?token=', '?token=abc', '?token=' + UUID.replace('1', 'Z')]) {
    const res = await call(makeEnv(), 'GET', '/api/auth/verify' + q, { auth: false });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('Content-Type'), /text\/html/);
    assert.match(res.text, /リンクが無効です/);
  }
});

test('me: ログイン状態・プラン・管理者かどうかを返す', async () => {
  const get = (env, opts) => call(env, 'GET', '/api/auth/me', opts);
  assert.deepEqual((await get(loggedIn('full'))).json, { email: USER, plan: 'full', admin: false });
  assert.deepEqual((await get(loggedIn())).json, { email: USER, plan: null, admin: false });
  assert.equal((await get(loggedIn('light', { email: ADMIN }))).json.admin, true);

  const anon = await get(loggedIn('full'), { auth: false });
  assert.deepEqual([anon.status, anon.json.error], [401, 'login_required']);
});

test('セッション: 期限切れは削除し、壊れた値は未ログイン扱いにする', async () => {
  const expired = makeEnv({ 'session:sid': JSON.stringify({ email: USER, expiry: NOW - 1 }), [USER]: 'full' });
  assert.equal((await call(expired, 'GET', '/api/auth/me')).status, 401);
  assert.deepEqual(expired.SUBSCRIPTIONS.keys('session:'), []);

  const broken = makeEnv({ 'session:sid': '{', [USER]: 'full' });
  assert.equal((await call(broken, 'GET', '/api/auth/me')).status, 401);
});

test('クライアントが名乗ったメールは信用しない', async () => {
  const env = makeEnv({ [USER]: 'full' });
  const res = await call(env, 'POST', '/api/chat', {
    auth: false,
    headers: { 'X-Customer-Email': USER },
    body: { email: USER, system: 's', messages: [{ role: 'user', content: 'x' }] },
  });
  assert.deepEqual([res.status, res.json.error], [401, 'login_required']);
});

test('logout: セッションを消す。未ログインでも成功を返す', async () => {
  const env = loggedIn('full');
  assert.deepEqual((await call(env, 'POST', '/api/auth/logout')).json, { success: true });
  assert.deepEqual(env.SUBSCRIPTIONS.keys('session:'), []);
  assert.equal((await call(env, 'POST', '/api/auth/logout', { auth: false })).status, 200);
});

test('CORS: 許可したオリジンはそのまま、それ以外は公開サイトを返す', async () => {
  const origin = async (o) => (await call(makeEnv(), 'OPTIONS', '/api/chat', { auth: false, headers: { Origin: o } }))
    .headers.get('Access-Control-Allow-Origin');
  assert.equal(await origin('http://localhost:5500'), 'http://localhost:5500');
  assert.equal(await origin('https://evil.example'), 'https://tomu-ai963.github.io');
  for (const path of ['/mcp', '/register', '/oauth/token', '/.well-known/oauth-protected-resource']) {
    const res = await call(makeEnv(), 'OPTIONS', path, { auth: false });
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*', path);
  }
});
