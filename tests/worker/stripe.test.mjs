import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { USER, call, makeEnv, setup, teardown } from './helpers.mjs';

// Worker に書かれている価格 ID とプランの対応（取り違えると課金と権限がずれるので、値ごと固定する）
const PRICES = {
  light: 'price_1TGWRtCr8aAPWdNlgoCuJsYi',
  standard: 'price_1TGWU0Cr8aAPWdNlZIKivWfc',
  full: 'price_1TGWVHCr8aAPWdNlxx2Yg39Q',
};

beforeEach(setup);
afterEach(teardown);

const event = (type, price, who = { metadata: { email: USER } }) =>
  JSON.stringify({ type: 'customer.subscription.' + type, data: { object: { ...who, items: { data: [{ price: { id: price } }] } } } });

const sign = (body, { t = '1768473000', secret = 'dummy-webhook' } = {}) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;

const send = (env, body, signature = sign(body)) =>
  call(env, 'POST', '/stripe-webhook', { auth: false, body, headers: signature ? { 'stripe-signature': signature } : {} });

test('created / updated: 価格 ID に応じたプランを保存する', async () => {
  for (const type of ['created', 'updated']) {
    for (const [plan, price] of Object.entries(PRICES)) {
      const env = makeEnv();
      const res = await send(env, event(type, price));
      assert.deepEqual([res.status, res.text], [200, 'OK']);
      assert.equal(await env.SUBSCRIPTIONS.get(USER), plan);
      assert.equal(env.SUBSCRIPTIONS.ttl.get(USER), undefined, '期限は付けない');
    }
  }
});

test('知らない価格 ID は "none" で上書きする', async () => {
  const env = makeEnv({ [USER]: 'full' });
  await send(env, event('updated', 'price_unknown'));
  assert.equal(await env.SUBSCRIPTIONS.get(USER), 'none');
});

test('deleted: プランを消す', async () => {
  const env = makeEnv({ [USER]: 'full' });
  assert.equal((await send(env, event('deleted', PRICES.full))).status, 200);
  assert.equal(await env.SUBSCRIPTIONS.get(USER), null);
});

test('メールは metadata を優先し、なければ customer_email を使う', async () => {
  const both = makeEnv();
  await send(both, event('created', PRICES.light, { metadata: { email: USER }, customer_email: 'other@example.com' }));
  assert.deepEqual(both.SUBSCRIPTIONS.keys(), [USER]);

  const fallback = makeEnv();
  await send(fallback, event('created', PRICES.light, { customer_email: 'other@example.com' }));
  assert.deepEqual(fallback.SUBSCRIPTIONS.keys(), ['other@example.com']);

  const nobody = makeEnv();
  assert.equal((await send(nobody, event('created', PRICES.light, {}))).status, 200);
  assert.deepEqual(nobody.SUBSCRIPTIONS.keys(), []);
});

test('現状の動作: メールの大文字は小文字にそろえずに保存する', async () => {
  const env = makeEnv();
  await send(env, event('created', PRICES.light, { metadata: { email: 'User@Example.com' } }));
  assert.deepEqual(env.SUBSCRIPTIONS.keys(), ['User@Example.com']);
});

test('関係ないイベントと壊れた JSON は、何もせず 200 を返す', async () => {
  const env = makeEnv({ [USER]: 'full' });
  for (const body of [event('trial_will_end', PRICES.light), '{', '{}']) {
    assert.equal((await send(env, body)).status, 200);
  }
  assert.equal(await env.SUBSCRIPTIONS.get(USER), 'full');
});

test('署名が合わなければ 400 で、プランは変えない', async () => {
  const env = makeEnv();
  const body = event('created', PRICES.full);
  const good = sign(body);
  const bad = [
    null,
    'garbage',
    good.split(',')[0],
    good.split(',')[1],
    sign(body, { secret: 'wrong' }),
    sign(body + ' '),
    good.replace('t=1768473000', 't=1768473001'),
  ];
  for (const s of bad) {
    const res = await send(env, body, s);
    assert.deepEqual([res.status, res.text], [400, 'Invalid signature'], String(s));
  }
  assert.deepEqual(env.SUBSCRIPTIONS.keys(), []);
});

test('現状の動作: 署名の時刻が古くても受け付ける', async () => {
  const env = makeEnv();
  const body = event('created', PRICES.full);
  assert.equal((await send(env, body, sign(body, { t: '1' }))).status, 200);
  assert.equal(await env.SUBSCRIPTIONS.get(USER), 'full');
});
