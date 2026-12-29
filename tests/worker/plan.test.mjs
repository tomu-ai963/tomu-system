import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { TODAY, USER, aiReply, call, loggedIn, setup, stubFetch, teardown } from './helpers.mjs';

beforeEach(setup);
afterEach(teardown);

const messages = [{ role: 'user', content: 'やあ' }];
const COUNT_KEY = `count:${USER}:${TODAY}`;

// 必要なプランごとの入口。counted は1日の回数制限の対象かどうか
const ROUTES = [
  { method: 'POST', path: '/', body: { appType: 'praise', input: 'x' }, need: 'light', counted: true },
  { method: 'POST', path: '/api/chat', body: { system: 's', messages }, need: 'standard', counted: true },
  { method: 'POST', path: '/flyer-scan', body: { image: 'AA' }, need: 'standard', counted: true },
  { method: 'POST', path: '/coord-ai', body: { images: [{ data: 'AA' }], situation: 'x' }, need: 'standard', counted: true },
  { method: 'POST', path: '/hair-sim', body: {}, need: 'standard', counted: true },
  { method: 'POST', path: '/api/plant-diagnose', body: { messages }, need: 'standard', counted: true },
  { method: 'POST', path: '/api/yama-calendar', body: {}, need: 'standard', counted: true },
  { method: 'POST', path: '/api/vision-board/chat', body: { messages }, need: 'standard', counted: true },
  { method: 'POST', path: '/api/vision-board/upload-image', body: {}, need: 'standard', counted: true },
  { method: 'POST', path: '/api/vision-board/generate-image', body: {}, need: 'standard', counted: true },
  { method: 'POST', path: '/api/advisor/tax', body: { messages }, need: 'full', counted: true },
  { method: 'POST', path: '/api/tax-advisor', body: { messages }, need: 'full', counted: true },
  { method: 'GET', path: '/api/vision-board/board', need: 'standard' },
  { method: 'POST', path: '/api/vision-board/board', body: { board: { cards: [] } }, need: 'standard' },
  { method: 'GET', path: '/api/dreams', need: 'standard' },
  { method: 'PUT', path: '/api/dreams', body: { entry: { id: 1 } }, need: 'standard' },
  { method: 'DELETE', path: '/api/dreams?id=1', need: 'standard' },
  { method: 'GET', path: '/api/history', need: 'full' },
  { method: 'POST', path: '/api/history', body: { app_id: 'a', session_data: {} }, need: 'full' },
  { method: 'DELETE', path: '/api/history?id=1', need: 'full' },
];
const RANK = ['light', 'standard', 'full'];

for (const r of ROUTES) {
  const send = (env, opts) => call(env, r.method, r.path, { body: r.body, ...opts });

  test(`${r.method} ${r.path}: ${r.need} 以上だけ通す`, async () => {
    const anon = await send(loggedIn('full'), { auth: false });
    assert.deepEqual([anon.status, anon.json.error], [401, 'login_required']);

    const none = await send(loggedIn());
    assert.deepEqual([none.status, none.json.error], [403, 'subscription_required']);

    // 解約処理などで "none" が入っている場合は、契約なしではなくプラン不足になる
    for (const plan of ['none', ...RANK.slice(0, RANK.indexOf(r.need))]) {
      const env = loggedIn(plan);
      const res = await send(env);
      assert.deepEqual([res.status, res.json.error], [403, 'plan_upgrade_required'], plan);
      if (r.path !== '/') assert.deepEqual([res.json.required, res.json.current], [r.need, plan]);
      assert.equal(await env.SUBSCRIPTIONS.get(COUNT_KEY), null, '拒否した分は数えない');
    }

    stubFetch(() => Response.json([]));
    for (const plan of RANK.slice(RANK.indexOf(r.need))) {
      const res = await send(loggedIn(plan));
      assert.ok(![401, 403, 429].includes(res.status), `${plan}: ${res.status}`);
    }
  });

  if (r.counted) {
    test(`${r.method} ${r.path}: 1日の上限で止める`, async () => {
      for (const [plan, limit] of [['light', 50], ['standard', 200], ['full', 500]]) {
        if (RANK.indexOf(plan) < RANK.indexOf(r.need)) continue;
        const env = loggedIn(plan, { kv: { [COUNT_KEY]: String(limit) } });
        const res = await send(env);
        assert.deepEqual([res.status, res.json.error, res.json.limit], [429, 'daily_limit_exceeded', limit]);
        assert.equal(await env.SUBSCRIPTIONS.get(COUNT_KEY), String(limit));
      }
    });
  }
}

test('回数: 上限の1回手前は通り、1増やして24時間で消す', async () => {
  stubFetch(() => aiReply());
  const env = loggedIn('light', { kv: { [COUNT_KEY]: '49' } });
  const body = { appType: 'praise', input: 'x' };
  assert.equal((await call(env, 'POST', '/', { body })).status, 200);
  assert.equal(await env.SUBSCRIPTIONS.get(COUNT_KEY), '50');
  assert.equal(env.SUBSCRIPTIONS.ttl.get(COUNT_KEY), 86400);
  assert.equal((await call(env, 'POST', '/', { body })).status, 429);
});

test('ping: プランを返すだけで、回数は数えない', async () => {
  const ping = (env, opts) => call(env, 'POST', '/', { body: { appType: 'ping', input: 'x' }, ...opts });
  const env = loggedIn('standard');
  assert.deepEqual((await ping(env)).json, { ok: true, plan: 'standard' });
  assert.equal(await env.SUBSCRIPTIONS.get(COUNT_KEY), null);
  assert.equal((await ping(loggedIn())).status, 403);
  assert.equal((await ping(env, { auth: false })).status, 401);
});

test('入力の検査とプラン判定の順番', async () => {
  const send = async (path, body) => {
    const r = await call(loggedIn(), 'POST', path, { body });
    return [r.status, r.json.error];
  };
  // 入力の検査が先
  assert.deepEqual(await send('/', {}), [400, 'appType and input are required']);
  assert.deepEqual(await send('/api/chat', {}), [400, 'system and messages are required']);
  assert.deepEqual(await send('/api/vision-board/chat', {}), [400, 'messages array is required']);
  assert.deepEqual(await send('/api/advisor/tax', {}), [400, 'invalid_messages']);
  assert.deepEqual(await send('/api/advisor/unknown', { messages }), [404, 'unknown_advisor']);
  // プラン判定が先
  assert.deepEqual(await send('/flyer-scan', {}), [403, 'subscription_required']);
});
