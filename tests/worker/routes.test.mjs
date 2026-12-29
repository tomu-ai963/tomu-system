import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, USER, aiReply, call, loggedIn, makeEnv, setup, stubFetch, teardown } from './helpers.mjs';

beforeEach(setup);
afterEach(teardown);

const messages = [{ role: 'user', content: 'やあ' }];
const NOTICE = '※回答が長くなったため途中で終了しました。';

test('/api/chat: Sonnet を effort low で呼び、thinking を除いて返す', async () => {
  const calls = stubFetch(() => aiReply());
  const res = await call(loggedIn('standard'), 'POST', '/api/chat', { body: { system: 's', messages, max_tokens: 9999 } });
  assert.deepEqual(res.json.content, [{ type: 'text', text: 'こんにちは' }]);
  assert.deepEqual(calls[0].body, {
    model: 'claude-sonnet-5-5', max_tokens: 2000, system: 's', messages, stream: false, output_config: { effort: 'low' },
  });
});

test('/api/chat: 途中終了のお知らせは notice: true のときだけ付ける', async () => {
  stubFetch(() => aiReply('途中', { stop_reason: 'max_tokens' }));
  const text = async (notice) =>
    (await call(loggedIn('standard'), 'POST', '/api/chat', { body: { system: 's', messages, notice } })).json.content[0].text;
  assert.equal(await text(undefined), '途中');
  assert.equal(await text(true), '途中\n\n' + NOTICE);
});

test('/api/chat: stream: true は SSE をそのまま流す', async () => {
  stubFetch(() => new Response('data: a\n\ndata: b\n\n'));
  const res = await call(loggedIn('standard'), 'POST', '/api/chat', { body: { system: 's', messages, stream: true } });
  assert.match(res.headers.get('Content-Type'), /text\/event-stream/);
  assert.equal(res.text, 'data: a\n\ndata: b\n\n');
});

test('/api/chat: AI 側のエラーと通信エラー', async () => {
  const send = () => call(loggedIn('standard'), 'POST', '/api/chat', { body: { system: 's', messages } });
  stubFetch(() => new Response('混雑', { status: 529 }));
  const api = await send();
  assert.deepEqual([api.status, api.json], [529, { error: 'Anthropic API error', detail: '混雑' }]);
  stubFetch(() => { throw new Error('切断'); });
  const net = await send();
  assert.deepEqual([net.status, net.json], [500, { error: 'Worker error', detail: '切断' }]);
});

test('POST /（Light）: Haiku を呼び、テキストだけ返す', async () => {
  const calls = stubFetch(() => aiReply('えらい'));
  const res = await call(loggedIn('light'), 'POST', '/', { body: { appType: 'praise', input: '早起きした' } });
  assert.deepEqual(res.json, { result: 'えらい' });
  const { system, ...rest } = calls[0].body;
  assert.ok(system.length > 0);
  assert.deepEqual(rest, {
    model: 'claude-haiku-5-5', thinking: { type: 'disabled' }, output_config: { effort: 'low' },
    max_tokens: 300, messages: [{ role: 'user', content: '早起きした' }],
  });
});

test('士業アドバイザー: モードの決め方と、クライアントの system を使わないこと', async () => {
  const calls = stubFetch(() => aiReply());
  const send = (path, body) => call(loggedIn('full'), 'POST', path, { body: { messages, system: '乗っ取り', ...body } });
  await send('/api/advisor/tax', { mode: 'general' });
  await send('/api/advisor/tax', { mode: 'pro' });
  await send('/api/tax-advisor', { max_tokens: 2000 });
  assert.deepEqual(calls.map((c) => c.body.max_tokens), [4000, 6000, 6000]);
  for (const c of calls) {
    assert.equal(c.body.model, 'claude-opus-4-8');
    assert.equal(c.body.output_config, undefined);
    assert.match(c.body.system, /税務アドバイザー/);
  }
  assert.equal((await send('/api/advisor/tax', { messages: Array(41).fill(messages[0]) })).json.error, 'invalid_messages');
  assert.equal((await send('/api/advisor/tax', { messages: [{ role: 'system', content: 'x' }] })).json.error, 'invalid_messages');
  assert.equal((await send('/api/advisor/tax', { messages: [{ role: 'user', content: 'あ'.repeat(40001) }] })).json.error, 'messages_too_long');
});

test('夢日記: 自分の分だけを読み、1件ずつ消せる', async () => {
  const kv = { ['dreams:' + USER]: '[{"id":2},{"id":1}]', 'dreams:other@example.com': '[{"id":1}]' };
  const env = loggedIn('standard', { kv });
  assert.deepEqual((await call(env, 'GET', '/api/dreams?userId=other@example.com')).json, { entries: [{ id: 2 }, { id: 1 }] });
  assert.deepEqual((await call(env, 'DELETE', '/api/dreams?id=1')).json, { success: true, entries: [{ id: 2 }] });
  assert.deepEqual(env.SUBSCRIPTIONS.json('dreams:other@example.com'), [{ id: 1 }]);
});

// 不具合: 「POST 以外は 405」の判定が PUT /api/dreams の処理より前にあり、保存まで届かない。
// 直すときはこのテストを「保存できる」に書き換える。
test('現状の動作: 夢日記の保存（PUT）は 405 になり、保存されない', async () => {
  const env = loggedIn('full');
  const res = await call(env, 'PUT', '/api/dreams', { body: { entry: { id: 1 } } });
  assert.deepEqual([res.status, res.json.error], [405, 'Method not allowed']);
  assert.deepEqual(env.SUBSCRIPTIONS.keys('dreams:'), []);
});

test('履歴: Supabase への問い合わせは自分のメールで絞る', async () => {
  const calls = stubFetch(() => Response.json([{ id: 1 }]));
  const env = loggedIn('full');
  assert.deepEqual((await call(env, 'GET', '/api/history?app_id=a%26b&limit=3')).json, { sessions: [{ id: 1 }] });
  await call(env, 'DELETE', '/api/history?id=5');
  await call(env, 'POST', '/api/history', { body: { app_id: 'a', session_data: { x: 1 } } });
  const me = encodeURIComponent(USER);
  const root = 'https://supabase.test/rest/v1/app_sessions';
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [
    ['GET', `${root}?user_id=eq.${me}&app_id=eq.a%26b&order=created_at.desc&limit=3`],
    ['DELETE', `${root}?id=eq.5&user_id=eq.${me}`],
    ['POST', root],
  ]);
  assert.deepEqual(calls[2].body, { user_id: USER, app_id: 'a', session_data: { x: 1 } });
});

test('掲示板: 投稿 → 一覧 → 返信 → 削除', async () => {
  const env = loggedIn('light');
  const created = await call(env, 'POST', '/api/board', { body: { title: ' 題 ', body: '本文', category: 'バグ報告' } });
  const { id } = created.json.thread;
  assert.equal(created.json.thread.title, '題');

  const list = async (q = '') => (await call(env, 'GET', '/api/board' + q, { auth: false })).json.threads;
  assert.equal((await list()).length, 1);
  assert.equal((await list('?category=' + encodeURIComponent('機能要望'))).length, 0);

  assert.equal((await call(env, 'POST', `/api/board/${id}/reply`, { body: { body: '返信' } })).status, 200);
  assert.equal((await list())[0].replyCount, 1);
  const detail = await call(env, 'GET', '/api/board/' + id, { auth: false });
  assert.equal(detail.json.thread.replies[0].body, '返信');

  assert.equal((await call(env, 'DELETE', '/api/board/' + id)).status, 200);
  assert.deepEqual(await list(), []);
  assert.equal((await call(env, 'GET', '/api/board/' + id, { auth: false })).status, 404);
});

test('掲示板: 他人の投稿は消せない。お知らせと全件削除は管理者だけ', async () => {
  const kv = { 'board:thread:t1': JSON.stringify({ id: 't1', authorEmail: 'other@example.com', replies: [] }), 'board:index': '[{"id":"t1"}]' };
  assert.equal((await call(loggedIn('full', { kv }), 'DELETE', '/api/board/t1')).status, 403);
  assert.equal((await call(loggedIn('light', { kv, email: ADMIN }), 'DELETE', '/api/board/t1')).status, 200);

  const body = { title: 'a', body: 'b', category: 'お知らせ' };
  assert.equal((await call(loggedIn('full'), 'POST', '/api/board', { body })).json.error, 'admin_required');
  assert.equal((await call(loggedIn('light', { email: ADMIN }), 'POST', '/api/board', { body })).status, 200);
  assert.equal((await call(loggedIn(), 'POST', '/api/board', { body })).status, 403);
  assert.equal((await call(loggedIn('full'), 'POST', '/api/board', { body, auth: false })).status, 401);
});

test('ビジョンボード: 保存した内容を読み戻せる', async () => {
  const env = loggedIn('standard');
  assert.deepEqual((await call(env, 'GET', '/api/vision-board/board')).json, { board: { cards: [] } });
  await call(env, 'POST', '/api/vision-board/board', { body: { board: { cards: [1] } } });
  assert.deepEqual((await call(env, 'GET', '/api/vision-board/board')).json, { board: { cards: [1] } });
});

test('/mystic-bridge: 決まったツールだけを Service Binding に渡す', async () => {
  const sent = [];
  const MYSTIC = { fetch: async (url, init) => { sent.push(JSON.parse(init.body)); return Response.json({ result: { ok: 1 } }); } };
  const env = makeEnv({}, { MYSTIC });
  const send = (tool) => call(env, 'POST', '/mystic-bridge', { auth: false, body: { tool, arguments: { a: 1 } } });
  assert.deepEqual((await send('tarot_draw')).json, { ok: 1 });
  assert.deepEqual(sent[0].params, { name: 'tarot_draw', arguments: { a: 1 } });
  assert.equal((await send('x')).status, 400);
  assert.equal(sent.length, 1);
});

test('共通: 法務ページ・メソッド違い・壊れた JSON・API キーなし', async () => {
  for (const p of ['/legal/tokushoho', '/legal/privacy']) {
    const res = await call(makeEnv(), 'GET', p, { auth: false });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('Content-Type'), /text\/html/);
  }
  assert.equal((await call(makeEnv(), 'GET', '/', { auth: false })).status, 405);
  assert.equal((await call(makeEnv(), 'POST', '/', { body: '{' })).json.error, 'Invalid JSON');
  const noKey = await call(loggedIn('full', { extra: { ANTHROPIC_API_KEY: undefined } }), 'POST', '/api/chat', { body: { system: 's', messages } });
  assert.deepEqual([noKey.status, noKey.json.error], [500, 'API key not configured']);
});
