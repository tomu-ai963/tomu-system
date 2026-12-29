import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeR2, USER, call, loggedIn, setup, stubFetch, teardown } from './helpers.mjs';

beforeEach(setup);
afterEach(teardown);

const OTHER = 'other@example.com';
// 前方一致で他人のデータを巻き込まないかを見るため、USER で始まる別のメールも置く
const LONGER = USER + '.jp';
const thread = (id, authorEmail, replies = []) => ({ id, title: 't' + id, body: 'b' + id, authorEmail, replies, createdAt: 'x' });

async function filled(plan) {
  const VISION_R2 = new FakeR2();
  for (const who of [USER, OTHER, LONGER]) {
    for (const n of [1, 2, 3, 4, 5]) await VISION_R2.put(`${encodeURIComponent(who)}/c${n}.png`, 'x');
  }
  const threads = [
    thread('a', USER, [{ id: 'r1', body: '返信', authorEmail: OTHER }]),
    thread('b', OTHER, [{ id: 'r2', body: '本人の返信', authorEmail: USER }]),
    thread('c', OTHER), thread('d', LONGER),
    thread('z-old', USER), // 一覧から外れた古いスレッド
  ];
  const kv = { 'board:index': JSON.stringify(threads.slice(0, 4).map(({ replies, body, ...t }) => ({ ...t, replyCount: replies.length }))) };
  for (const t of threads) kv['board:thread:' + t.id] = JSON.stringify(t);
  for (const who of [USER, OTHER, LONGER]) {
    kv['dreams:' + who] = '[{"id":1}]';
    kv['vision_board_' + who] = '{"cards":[]}';
  }
  return loggedIn(plan, { kv, extra: { VISION_R2 } });
}
const del = (env, opts) => call(env, 'DELETE', '/api/account/data', opts);

for (const plan of [undefined, 'full']) {
  test(`データ全削除: 本人の分だけ消える（プラン ${plan || 'なし・解約後'}）`, async () => {
    const env = await filled(plan);
    const calls = stubFetch(() => new Response(null, { status: 204 }));
    const res = await del(env);
    assert.deepEqual([res.status, res.json], [200, { success: true }]);

    assert.deepEqual(calls.map((c) => [c.method, c.url]),
      [['DELETE', 'https://supabase.test/rest/v1/app_sessions?user_id=eq.' + encodeURIComponent(USER)]]);
    const kv = env.SUBSCRIPTIONS;
    assert.deepEqual(kv.keys('dreams:').sort(), ['dreams:' + OTHER, 'dreams:' + LONGER].sort());
    assert.deepEqual(kv.keys('vision_board_').sort(), ['vision_board_' + OTHER, 'vision_board_' + LONGER].sort());
    const images = [...env.VISION_R2.data.keys()];
    assert.equal(images.length, 10);
    assert.ok(!images.some((k) => k.startsWith(encodeURIComponent(USER) + '/')));

    // 投稿は本文を残し、本人のメールだけ消える
    for (const key of kv.keys('board:')) assert.ok(!kv.data.get(key).includes(`"${USER}"`), key);
    assert.equal(kv.json('board:thread:a').body, 'ba');
    assert.equal(kv.json('board:thread:z-old').authorDeleted, true);
    assert.equal(kv.json('board:thread:d').authorEmail, LONGER);
    const list = (await call(env, 'GET', '/api/board', { auth: false })).json.threads;
    assert.deepEqual(list.map((t) => t.authorEmail), ['退会したユーザー', 'ot***@example.com', 'ot***@example.com', 'us***@example.com.jp']);
    const b = (await call(env, 'GET', '/api/board/b', { auth: false })).json.thread;
    assert.deepEqual([b.replies[0].authorEmail, b.replies[0].body], ['退会したユーザー', '本人の返信']);

    // ログインは切れ、契約中のプランは残る
    assert.equal(kv.data.has('session:sid'), false);
    assert.equal(await kv.get(USER), plan || null);
  });
}

test('データ全削除: 未ログインでは何も消さない', async () => {
  const env = await filled('full');
  const before = env.SUBSCRIPTIONS.data.size;
  assert.equal((await del(env, { auth: false })).status, 401);
  assert.deepEqual([env.SUBSCRIPTIONS.data.size, env.VISION_R2.data.size], [before, 15]);
});

test('データ全削除: 一部が失敗したら知らせ、ログインを残して再試行できる', async () => {
  const env = await filled('full');
  stubFetch(() => new Response('down', { status: 503 }));
  const res = await del(env);
  assert.deepEqual([res.status, res.json], [500, { error: 'partial_failure', failed: ['history'] }]);
  assert.equal(env.SUBSCRIPTIONS.data.has('dreams:' + USER), false);
  assert.ok(env.SUBSCRIPTIONS.data.has('session:sid'));
  stubFetch(() => new Response(null, { status: 204 }));
  assert.equal((await del(env)).status, 200);
});

test('ビジョンボード: 画像の削除は本人の分だけ。解約後もできる', async () => {
  const env = await filled();
  const send = (key, opts) => call(env, 'DELETE', '/api/vision-board/image' + (key ? '?key=' + encodeURIComponent(key) : ''), opts);
  const mine = encodeURIComponent(USER) + '/c1.png';
  assert.equal((await send(mine, { auth: false })).status, 401);
  assert.equal((await send('')).status, 400);
  assert.equal((await send(encodeURIComponent(OTHER) + '/c1.png')).status, 403);
  assert.equal((await send(encodeURIComponent(LONGER) + '/c1.png')).status, 403);
  assert.equal(env.VISION_R2.data.size, 15);
  assert.equal((await send(mine)).status, 200);
  assert.deepEqual([env.VISION_R2.data.size, env.VISION_R2.data.has(mine)], [14, false]);
});
