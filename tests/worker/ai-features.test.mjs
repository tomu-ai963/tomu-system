import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, NOW, USER, aiReply, call, loggedIn, makeEnv, setup, stubFetch, teardown } from './helpers.mjs';

beforeEach(setup);
afterEach(teardown);

const messages = [{ role: 'user', content: 'やあ' }];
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
  assert.deepEqual([ai.body.model, ai.body.output_config], ['m', { effort: 'low' }]);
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
