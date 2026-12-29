import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { BASE, HOUR_BUCKET, aiReply, call, makeEnv, setup, stubFetch, teardown } from './helpers.mjs';

const REDIRECT = 'https://client.example/callback';
const VERIFIER = 'verifier-'.repeat(6);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');

beforeEach(setup);
afterEach(teardown);

const post = (env, path, body, headers) => call(env, 'POST', path, { body, headers, auth: false });
const form = (o) => new URLSearchParams(o);
const rpc = (env, method, { params, headers, query = '' } = {}) =>
  post(env, '/mcp' + query, { jsonrpc: '2.0', id: 7, method, params }, headers);

async function register(env) {
  const res = await post(env, '/register', { client_name: '<b>App</b>', redirect_uris: [REDIRECT] });
  assert.equal(res.status, 201);
  return res.json.client_id;
}
const authorizeParams = (client_id, over = {}) => ({
  client_id, redirect_uri: REDIRECT, state: 'st', response_type: 'code',
  code_challenge: CHALLENGE, code_challenge_method: 'S256', ...over,
});
async function getCode(env, clientId) {
  const res = await post(env, '/oauth/authorize', form({ ...authorizeParams(clientId), mcp_token: 'dummy-mcp' }));
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get('Location'));
  assert.equal(loc.origin + loc.pathname, REDIRECT);
  assert.equal(loc.searchParams.get('state'), 'st');
  return loc.searchParams.get('code');
}
const exchange = (env, client_id, code, over = {}) =>
  post(env, '/oauth/token', form({ grant_type: 'authorization_code', client_id, code, redirect_uri: REDIRECT, code_verifier: VERIFIER, ...over }));

test('登録 → 許可 → トークン発行 → /mcp → 更新 の一連の流れ', async () => {
  const env = makeEnv();
  const id = await register(env);
  const code = await getCode(env, id);
  const token = await exchange(env, id, code);
  assert.equal(token.status, 200);
  assert.deepEqual([token.json.token_type, token.json.expires_in, token.json.scope], ['Bearer', 60 * 60 * 24 * 90, 'mcp']);

  const reused = await exchange(env, id, code);
  assert.deepEqual([reused.status, reused.json.error], [400, 'invalid_grant']);

  const headers = { Authorization: 'Bearer ' + token.json.access_token };
  assert.equal((await rpc(env, 'initialize', { headers })).json.result.serverInfo.name, 'tomu-system');

  const refresh = () => post(env, '/oauth/token', form({ grant_type: 'refresh_token', client_id: id, refresh_token: token.json.refresh_token }));
  const next = await refresh();
  assert.equal(next.status, 200);
  assert.notEqual(next.json.access_token, token.json.access_token);
  assert.equal((await refresh()).status, 400, '更新用トークンは1回だけ使える');
});

test('MCP_TOKEN を変えると、発行済みのトークンは使えなくなる', async () => {
  const env = makeEnv();
  const id = await register(env);
  const { json } = await exchange(env, id, await getCode(env, id));
  const headers = { Authorization: 'Bearer ' + json.access_token };
  const refresh = () => post(env, '/oauth/token', { grant_type: 'refresh_token', refresh_token: json.refresh_token });

  env.MCP_TOKEN = undefined;
  assert.equal((await rpc(env, 'tools/list', { headers })).status, 401);
  env.MCP_TOKEN = 'dummy-rotated';
  assert.equal((await rpc(env, 'tools/list', { headers })).status, 401);
  const res = await refresh();
  assert.deepEqual([res.status, res.json.error_description], [400, 'Token revoked']);
});

test('トークン発行: 検証コード・クライアント・戻り先の不一致を拒否する', async () => {
  for (const over of [{ code_verifier: 'wrong' }, { code_verifier: '' }, { client_id: 'x' }, { redirect_uri: 'https://evil.example/' }]) {
    const env = makeEnv();
    const id = await register(env);
    const res = await exchange(env, id, await getCode(env, id), over);
    assert.deepEqual([res.status, res.json.error], [400, 'invalid_grant'], JSON.stringify(over));
    assert.deepEqual(env.SUBSCRIPTIONS.keys('oauth:token:'), []);
    assert.deepEqual(env.SUBSCRIPTIONS.keys('oauth:code:'), [], '失敗してもコードは使用済みになる');
  }
  const other = await post(makeEnv(), '/oauth/token', form({ grant_type: 'password' }));
  assert.equal(other.json.error, 'unsupported_grant_type');
});

test('登録: 戻り先は https か自分の PC だけ', async () => {
  const status = async (redirect_uris) => (await post(makeEnv(), '/register', { redirect_uris })).status;
  for (const ok of ['https://a.example/cb', 'http://localhost:3000/cb', 'http://127.0.0.1/cb', 'http://[::1]/cb']) {
    assert.equal(await status([ok]), 201, ok);
  }
  for (const ng of ['http://a.example/cb', 'javascript:alert(1)', 'https://a.example/#x', 'x', 1]) {
    assert.equal(await status([ng]), 400, String(ng));
  }
  assert.equal(await status([]), 400);
  assert.equal(await status(Array(6).fill(REDIRECT)), 400);

  const headers = { 'CF-Connecting-IP': '192.0.2.1' };
  const limited = makeEnv({ [`rate:oauthreg:192.0.2.1:${HOUR_BUCKET}`]: '10' });
  assert.equal((await post(limited, '/register', { redirect_uris: [REDIRECT] }, headers)).status, 429);
});

test('許可画面: 名前をエスケープして表示し、不正な要求は拒否する', async () => {
  const env = makeEnv();
  const id = await register(env);
  const get = (over) => call(env, 'GET', '/oauth/authorize?' + form(authorizeParams(id, over)), { auth: false });
  const page = await get();
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('&lt;b&gt;App&lt;/b&gt;'));
  assert.ok(!page.text.includes('<b>App</b>'));

  for (const over of [{ code_challenge_method: 'plain' }, { code_challenge: '' }, { redirect_uri: 'https://evil.example/' }, { client_id: 'x' }, { response_type: 'token' }]) {
    assert.equal((await get(over)).status, 400, JSON.stringify(over));
  }
});

test('許可画面: トークン違いと試行回数の上限', async () => {
  const env = makeEnv();
  const id = await register(env);
  const headers = { 'CF-Connecting-IP': '192.0.2.1' };
  const attempt = (mcp_token) => post(env, '/oauth/authorize', form({ ...authorizeParams(id), mcp_token }), headers);
  assert.match((await attempt('wrong')).text, /トークンが正しくありません/);
  await env.SUBSCRIPTIONS.put(`rate:oauthauth:192.0.2.1:${HOUR_BUCKET}`, '20');
  assert.match((await attempt('dummy-mcp')).text, /試行回数が上限/);
  assert.deepEqual(env.SUBSCRIPTIONS.keys('oauth:code:'), []);
});

test('/mcp: MCP_TOKEN は3通りの渡し方で通り、なければ 401', async () => {
  const env = makeEnv();
  assert.equal((await rpc(env, 'tools/list', { headers: { 'MCP-Token': 'dummy-mcp' } })).status, 200);
  assert.equal((await rpc(env, 'tools/list', { query: '?token=dummy-mcp' })).status, 200);
  assert.equal((await rpc(env, 'tools/list', { headers: { Authorization: 'Bearer dummy-mcp' } })).status, 200);

  const denied = await rpc(env, 'tools/list');
  assert.equal(denied.status, 401);
  assert.equal(denied.json.error.code, -32001);
  assert.equal(denied.headers.get('WWW-Authenticate'), `Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource"`);
  assert.equal((await rpc(makeEnv({}, { MCP_TOKEN: undefined }), 'tools/list')).status, 401);
});

test('/mcp: ツールの一覧と呼び出し', async () => {
  const env = makeEnv();
  const headers = { 'MCP-Token': 'dummy-mcp' };
  const list = await rpc(env, 'tools/list', { headers });
  assert.equal(list.json.id, 7);
  assert.deepEqual(list.json.result.tools.map((t) => t.name),
    ['summarize_and_reply', 'task_to_action', 'resume_rewrite', 'weekly_coach', 'lucky_action']);

  const calls = stubFetch(() => aiReply('できました'));
  const run = await rpc(env, 'tools/call', { headers, params: { name: 'summarize_and_reply', arguments: { text: '本文', direction: '承諾' } } });
  assert.deepEqual(run.json.result, { content: [{ type: 'text', text: 'できました' }] });
  assert.equal(calls[0].body.messages[0].content, '【返信の方向性】承諾\n\n【本文】\n本文');

  assert.equal((await rpc(env, 'tools/call', { headers, params: { name: 'x' } })).json.result.isError, true);
  assert.equal((await rpc(env, 'x', { headers })).json.error.code, -32601);
  assert.equal((await call(env, 'GET', '/mcp', { auth: false })).json.name, 'tomu-system');
});

test('OAuth の案内情報は、呼ばれたオリジンで組み立てる', async () => {
  const get = async (p) => (await call(makeEnv(), 'GET', p, { auth: false })).json;
  for (const p of ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) {
    const m = await get(p);
    assert.deepEqual([m.issuer, m.token_endpoint, m.code_challenge_methods_supported], [BASE, BASE + '/oauth/token', ['S256']]);
  }
  for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    assert.deepEqual(await get(p), { resource: BASE + '/mcp', authorization_servers: [BASE] });
  }
});
