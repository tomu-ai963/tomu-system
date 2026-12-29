import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, NOW, USER, aiReply, call, loggedIn, makeEnv, setup, stubFetch, teardown } from './helpers.mjs';

beforeEach(setup);
afterEach(teardown);

const messages = [{ role: 'user', content: 'やあ' }];
const SONNET = 'claude-sonnet-5-6';
const NOTICE = '\n\n※回答が長くなったため途中で終了しました。';
const PNG = Buffer.from('png-data').toString('base64');
const ME = encodeURIComponent(USER);

class FakeR2 {
  constructor() { this.data = new Map(); }
  async put(key, body, opts) { this.data.set(key, { body: Buffer.from(body), ...opts }); }
  async get(key) { return this.data.get(key) || null; }
}
const formOf = (o) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.append(k, ...[].concat(v));
  return f;
};
const file = (type, name, size = 8) => [new Blob([Buffer.alloc(size, 'a')], { type }), name];

test('植物診断: Full は過去の履歴を渡し、結果を保存する', async () => {
  const diag = { plantName: 'バジル', overallStatus: 'good', overallLabel: '元気', overallAdvice: '水やり', items: [1] };
  const past = [{ created_at: '2026-01-01T00:00:00Z', session_data: { plantName: 'ミント', overallLabel: '不調', overallAdvice: '日光' } }];
  const calls = stubFetch((c) => (c.url.includes('supabase') ? Response.json(past) : aiReply('```json\n' + JSON.stringify(diag) + '\n```')));
  const res = await call(loggedIn('full'), 'POST', '/api/plant-diagnose', { body: { model: 'm', system: '元の指示', messages } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.content.map((b) => b.type), ['text']);

  const [history, ai, save] = calls;
  assert.match(history.url, /app_id=eq\.plant-doctor&order=created_at\.desc&limit=3$/);
  assert.deepEqual([ai.body.model, ai.body.output_config], [SONNET, { effort: 'low' }], 'クライアントのモデル指定は使わない');
  assert.match(ai.body.system, /^元の指示\n\n【このユーザーの過去の診断履歴】\n診断1（.+）: ミント \/ 状態: 不調 \/ 日光…/);
  assert.deepEqual(save.body, {
    user_id: USER, app_id: 'plant-doctor', session_data: { ...diag, diagnosedAt: new Date(NOW).toISOString() },
  });
});

test('植物診断: Standard は履歴を使わない。AI のエラーはそのまま返す', async () => {
  const calls = stubFetch(() => aiReply('{}'));
  const send = () => call(loggedIn('standard'), 'POST', '/api/plant-diagnose', { body: { system: 's', messages } });
  assert.equal((await send()).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.system, 's');
  stubFetch(() => new Response('混雑', { status: 529 }));
  assert.deepEqual([(await send()).status, (await send()).json.detail], [529, '混雑']);
});

test('山の暦: カレンダーと月齢を渡して提案を返す', async () => {
  const calls = stubFetch((c) => {
    if (c.url.includes('oauth2')) return Response.json({ access_token: 'g-token' });
    if (c.url.includes('calendar')) return Response.json({ items: [{ summary: '植菌', start: { date: '2026-01-20' } }, { start: {} }] });
    return aiReply('提案', { stop_reason: 'max_tokens' });
  });
  const env = loggedIn('standard', { kv: { GOOGLE_REFRESH_TOKEN: 'r' }, extra: { GOOGLE_CLIENT_ID: 'i', GOOGLE_CLIENT_SECRET: 's' } });
  const res = await call(env, 'POST', '/api/yama-calendar', { body: { notice: true } });
  assert.equal(res.status, 200);
  assert.deepEqual([res.json.success, res.json.month, res.json.advice], [true, '2026年1月', '提案' + NOTICE]);
  assert.deepEqual(res.json.events, [{ title: '植菌', start: '2026-01-20' }, { start: '' }]);
  assert.equal(res.json.moonData.length, 31);
  assert.ok(res.json.keyDays.length > 0);
  assert.equal(calls[0].raw.get('refresh_token'), 'r');
  assert.equal(calls[1].headers.Authorization, 'Bearer g-token');
  assert.match(calls[2].body.messages[0].content, /・01-20 植菌\n・ （無題）/);

  assert.equal((await call(loggedIn('standard'), 'POST', '/api/yama-calendar', { body: {} })).status, 500);
});

test('チラシ: 画像を渡し、モードごとの指示を使う', async () => {
  const calls = stubFetch(() => aiReply('特売', { stop_reason: 'max_tokens' }));
  const send = (body) => call(loggedIn('standard'), 'POST', '/flyer-scan', { body: { image: 'AA', ...body } });
  assert.deepEqual((await send({})).json, { result: '特売' });
  assert.deepEqual((await send({ mode: 'menu', media_type: 'image/png', notice: true })).json, { result: '特売' + NOTICE });
  await send({ mode: 'items' });
  const contents = calls.map((c) => c.body.messages[0].content);
  assert.deepEqual(contents[0][0].source, { type: 'base64', media_type: 'image/jpeg', data: 'AA' });
  assert.equal(contents[1][0].source.media_type, 'image/png');
  assert.equal(new Set(contents.map((c) => c[1].text)).size, 3);

  assert.equal((await send({ image: '' })).json.error, 'image は必須です');
  stubFetch(() => Response.json({ error: { message: '画像が不正' } }, { status: 400 }));
  const failed = await send({});
  assert.deepEqual([failed.status, failed.json.error], [502, '画像が不正']);
});

test('ヘアーシミュレーター: 画像と指定を OpenAI に渡し、base64 で返す', async () => {
  const send = (o, env = loggedIn('standard')) => call(env, 'POST', '/hair-sim', { body: formOf(o) });
  const image = file('image/png', 'a.png');
  const calls = stubFetch(() => Response.json({ data: [{ b64_json: PNG }] }));
  assert.deepEqual((await send({ image, mask: image, length: 'short', color: 'brown' })).json, { image_base64: PNG });
  const sent = calls[0].raw;
  assert.equal(calls[0].url, 'https://api.openai.com/v1/images/edits');
  assert.deepEqual([sent.get('model'), sent.get('size'), sent.get('mask').size], ['gpt-image-1.5', '1024x1024', 8]);
  assert.match(sent.get('prompt'), /change ONLY the hairstyle to short, brown\. /);

  stubFetch((c) => (c.url.includes('openai') ? Response.json({ data: [{ url: 'https://img.test/a' }] }) : new Response('png-data')));
  assert.deepEqual((await send({ image, texture: 'curly' })).json, { image_base64: PNG });

  assert.equal((await send({ image })).status, 400);
  stubFetch(() => Response.json({ error: { message: '拒否' } }, { status: 400 }));
  assert.deepEqual([(await send({ image, length: 'x' })).status, (await send({ image, length: 'x' })).json.error], [400, '拒否']);
  assert.equal((await send({ image, length: 'x' }, loggedIn('standard', { extra: { OPENAI_API_KEY: undefined } }))).status, 500);
});

test('ヘアーシミュレーター: 写真と利用者の入力をログに出さない', async (t) => {
  const logs = [];
  for (const m of ['log', 'error', 'warn']) t.mock.method(console, m, (...a) => logs.push(a.join(' ')));
  const send = () => call(loggedIn('standard'), 'POST', '/hair-sim', { body: formOf({ image: file('image/png', 'a.png'), length: 'ひみつの長さ', color: 'ひみつの色', customPrompt: 'ひみつの指定' }) });
  stubFetch(() => Response.json({ data: [{ b64_json: PNG }] }));
  assert.equal((await send()).status, 200);
  stubFetch(() => Response.json({ error: { message: 'ひみつの指定は不可', code: 'moderation_blocked' } }, { status: 400 }));
  assert.equal((await send()).status, 400);
  const all = logs.join('\n');
  assert.ok(!all.includes(PNG) && !all.includes('ひみつ') && !all.includes('taro@'), all);
  assert.match(all, /OpenAI status: 200 ok/);
  assert.match(all, /OpenAI status: 400 code=moderation_blocked/);
});

test('ビジョンボード: 画像を R2 に置き、ログインなしで読める', async () => {
  const VISION_R2 = new FakeR2();
  const env = loggedIn('standard', { extra: { VISION_R2 } });
  const up = (o) => call(env, 'POST', '/api/vision-board/upload-image', { body: formOf(o) });
  const res = await up({ file: file('image/jpeg', 'a.jpg'), cardId: 'c1' });
  const key = `${ME}/c1.jpg`;
  assert.equal(res.json.imageUrl, `${BASE}/api/vision-board/image?key=${encodeURIComponent(key)}`);
  assert.deepEqual([...VISION_R2.data.keys()], [key]);

  const get = (q, e = env) => call(e, 'GET', '/api/vision-board/image' + q, { auth: false });
  const img = await get('?key=' + encodeURIComponent(key));
  assert.deepEqual([img.status, img.text, img.headers.get('Content-Type')], [200, 'aaaaaaaa', 'image/jpeg']);
  assert.match(img.headers.get('Cache-Control'), /immutable/);
  assert.deepEqual([(await get('')).status, (await get('?key=x')).status, (await get('?key=x', makeEnv())).status], [400, 404, 503]);

  assert.equal((await up({ file: file('image/webp', 'a.webp') })).status, 200);
  assert.ok(VISION_R2.data.has(`${ME}/card_${NOW}.webp`));
  assert.match((await up({ file: file('image/gif', 'a.gif') })).json.error, /unsupported/);
  assert.match((await up({ file: file('image/png', 'a.png', 5 * 1024 * 1024 + 1) })).json.error, /too large/);
  assert.equal((await up({ cardId: 'x' })).json.error, 'file is required');
});

test('ビジョンボード: AI で画像を作って保存する', async () => {
  const VISION_R2 = new FakeR2();
  const env = loggedIn('standard', { extra: { VISION_R2 } });
  const gen = (body, e = env) => call(e, 'POST', '/api/vision-board/generate-image', { body });
  const calls = stubFetch(() => Response.json({ data: [{ b64_json: PNG }] }));
  const res = await gen({ prompt: 'sea', cardId: 'c2' });
  assert.equal(res.json.imageUrl, `${BASE}/api/vision-board/image?key=${encodeURIComponent(`${ME}/c2.png`)}`);
  assert.equal(VISION_R2.data.get(`${ME}/c2.png`).body.toString(), 'png-data');
  assert.deepEqual(calls[0].body, { model: 'gpt-image-1', prompt: 'sea', n: 1, size: '1024x1024' });
  assert.deepEqual((await gen({ prompt: 'sea' }, loggedIn('standard'))).json, { imageUrl: 'data:image/png;base64,' + PNG });

  assert.equal((await gen({})).json.error, 'prompt is required');
  assert.equal((await gen({}, loggedIn('light'))).json.error, 'plan_upgrade_required');
  stubFetch(() => Response.json({ data: [] }));
  assert.equal((await gen({ prompt: 'x' })).json.error, 'No image data returned');
});

test('ビジョンボード: 会話と、画像用プロンプトの生成', async () => {
  const send = (body) => call(loggedIn('standard'), 'POST', '/api/vision-board/chat', { body: { messages, notice: true, ...body } });
  const calls = stubFetch(() => aiReply('どんな色？', { stop_reason: 'max_tokens' }));
  assert.deepEqual((await send({})).json, { reply: 'どんな色？' + NOTICE });
  assert.deepEqual((await send({ mode: 'generate_prompt' })).json, { prompt: 'どんな色？' }, 'JSON でなければそのまま');
  assert.deepEqual(calls.map((c) => c.body.messages.length), [1, 2]);
  stubFetch(() => aiReply('```json\n{"prompt":"blue sea"}\n```'));
  assert.deepEqual((await send({ mode: 'generate_prompt' })).json, { prompt: 'blue sea' });
});

test('Coord AI: 写真と条件を渡し、提案を返す', async () => {
  const calls = stubFetch(() => aiReply('白シャツに', { stop_reason: 'max_tokens' }));
  const images = [{ category: 'tops', data: 'AA', mediaType: 'image/png' }, { category: 'unspecified', data: 'BB' }];
  const send = (body) => call(loggedIn('standard'), 'POST', '/coord-ai', { body: { images, situation: '旅行', ...body } });
  assert.deepEqual((await send({ season: '春', weather: '晴れ', notice: true })).json, { advice: '白シャツに' + NOTICE });
  const { model, output_config, messages: [msg] } = calls[0].body;
  assert.deepEqual([model, output_config], [SONNET, { effort: 'low' }]);
  assert.deepEqual(msg.content.map((c) => c.text || c.source), [
    '[写真 1: トップス]', { type: 'base64', media_type: 'image/png', data: 'AA' },
    '[写真 2: アイテム]', { type: 'base64', media_type: 'image/jpeg', data: 'BB' },
    msg.content[4].text,
  ]);
  assert.match(msg.content[4].text, /^シチュエーション: 旅行\n季節: 春\n天気: 晴れ\n/);

  for (const bad of [{ images: [] }, { images: 'x' }, { images: [{}] }, { images: Array(11).fill(images[0]) }, { situation: ' ' }]) {
    assert.equal((await send(bad)).status, 400, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal(calls.length, 1, '不正な入力では AI を呼ばない');
  stubFetch(() => aiReply('', { stop_reason: 'refusal', content: [] }));
  assert.deepEqual([(await send({})).status, (await send({})).json.error], [502, 'empty_response']);
});

test('Standard のアプリは、すべて同じ Sonnet を effort low で呼ぶ', async () => {
  const calls = stubFetch((c) => {
    if (c.url.includes('oauth2')) return Response.json({ access_token: 'g' });
    if (c.url.includes('calendar')) return Response.json({ items: [] });
    return aiReply();
  });
  const env = () => loggedIn('standard', { kv: { GOOGLE_REFRESH_TOKEN: 'r' } });
  await call(env(), 'POST', '/api/chat', { body: { system: 's', messages } });
  await call(env(), 'POST', '/api/plant-diagnose', { body: { model: 'claude-opus-4-8', messages } });
  await call(env(), 'POST', '/flyer-scan', { body: { image: 'AA' } });
  await call(env(), 'POST', '/api/yama-calendar', { body: {} });
  await call(env(), 'POST', '/api/vision-board/chat', { body: { messages } });
  await call(env(), 'POST', '/coord-ai', { body: { images: [{ data: 'AA' }], situation: 'x' } });
  await call(env(), 'POST', '/mcp', { auth: false, headers: { 'MCP-Token': 'dummy-mcp' }, body: { method: 'tools/call', params: { name: 'lucky_action', arguments: { mood: 'x' } } } });
  const ai = calls.filter((c) => c.url.includes('anthropic'));
  assert.equal(ai.length, 7);
  for (const c of ai) assert.deepEqual([c.body.model, c.body.output_config], [SONNET, { effort: 'low' }]);
});
