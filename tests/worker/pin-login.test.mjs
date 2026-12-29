import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../tomu_system_worker.js';
import { NOW, USER, call, makeEnv, setup, stubFetch, teardown } from './helpers.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PIN = '284617';
const OTHER_PIN = '730952';
const MIGRATIONS = new URL('../../migrations/', import.meta.url);

// D1 の代わり。本番と同じマイグレーションを SQLite に流す
class FakeD1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    for (const f of readdirSync(MIGRATIONS).sort()) this.db.exec(readFileSync(new URL(f, MIGRATIONS), 'utf8'));
  }
  prepare(sql) {
    const db = this.db;
    const make = (args) => {
      const exec = () => {
        const results = db.prepare(sql).all(...args);
        return { success: true, results, meta: { changes: db.prepare('SELECT changes() AS n').get().n } };
      };
      return { bind: (...a) => make(a), exec, run: async () => exec(), all: async () => exec(), first: async () => exec().results[0] ?? null };
    };
    return make([]);
  }
  async batch(statements) {
    this.db.exec('BEGIN');
    try {
      const out = statements.map((s) => s.exec());
      this.db.exec('COMMIT');
      return out;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  count(table) { return this.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n; }
}

let mails;
beforeEach(() => {
  setup();
  mock.method(console, 'warn', () => {});
  mails = stubFetch(() => Response.json({ id: 'x' }));
});
afterEach(teardown);

const pinEnv = (kv = {}, extra = {}) => makeEnv(kv, {
  AUTH_DB: new FakeD1(),
  DEVICE_AUTH_SECRET: ['test', 'only', 'Qw7xZp2LkV9mRt4Yb8NcHs3Jd6Gf1Ae5'].join('-'),
  ...extra,
});
const api = (env, path, body, { sid, device } = {}) => call(env, 'POST', '/api/auth/device/' + path, {
  auth: false, body: body || {},
  headers: { ...(sid ? { Authorization: 'Bearer ' + sid } : {}), ...(device ? { 'X-Device-Token': device } : {}) },
});
const me = (env, sid) => call(env, 'GET', '/api/auth/me', { auth: false, headers: { Authorization: 'Bearer ' + sid } });
const mailedCode = () => mails.at(-1).body.html.match(/>(\d{6})</)[1];
const wrong = (code) => (code === '111111' ? '222222' : '111111');

async function emailLogin(env, email = USER, opts = {}) {
  assert.equal((await api(env, 'email/start', { email }, opts)).status, 200);
  const res = await api(env, 'email/verify', { email, code: mailedCode() }, opts);
  assert.equal(res.status, 200);
  return res.json;
}
async function register(env, email = USER, pin = PIN) {
  const login = await emailLogin(env, email);
  assert.equal((await api(env, 'pin', { pin }, { sid: login.sessionToken })).status, 200);
  return { device: login.deviceToken, sid: login.sessionToken };
}

test('PIN: コードで確認して PIN を決めると、次は端末と PIN だけで入れる', async () => {
  const env = pinEnv({ [USER]: 'full' });
  const login = await emailLogin(env, '  User@Example.com ');
  assert.deepEqual(mails[0].body.to, [USER]);
  assert.equal(login.pinSet, false);
  assert.match(login.sessionToken, /^wsb_/);
  assert.deepEqual((await me(env, login.sessionToken)).json, { email: USER, plan: 'full', admin: false });

  assert.equal((await api(env, 'pin', { pin: PIN }, { sid: login.sessionToken })).status, 200);
  const again = await api(env, 'pin/login', { pin: PIN }, { device: login.deviceToken });
  assert.equal(again.status, 200);
  assert.equal((await me(env, again.json.sessionToken)).json.email, USER);
  assert.equal(env.SUBSCRIPTIONS.keys('session:').length, 0);
});

test('PIN: 端末の登録がなければ、PIN が正しくても入れない', async () => {
  const env = pinEnv();
  const { device } = await register(env);
  for (const d of [undefined, 'x', device.slice(0, -1) + (device.endsWith('A') ? 'B' : 'A')]) {
    const res = await api(env, 'pin/login', { pin: PIN }, { device: d });
    assert.deepEqual([res.status, res.json.error], [401, 'email_verification_required']);
  }
});

test('PIN: 3回間違えると止まり、メールのコードで戻る', async () => {
  const env = pinEnv();
  const { device } = await register(env);
  const miss = () => api(env, 'pin/login', { pin: OTHER_PIN }, { device });
  assert.deepEqual((await miss()).json, { error: 'invalid_pin', attemptsRemaining: 2 });
  assert.deepEqual((await miss()).json, { error: 'invalid_pin', attemptsRemaining: 1 });
  assert.equal((await miss()).json.error, 'email_verification_required');
  assert.equal((await api(env, 'pin/login', { pin: PIN }, { device })).status, 401);

  await emailLogin(env, USER, { device });
  assert.equal((await api(env, 'pin/login', { pin: PIN }, { device })).status, 200);
});

test('PIN: 推測されやすい番号は断り、変更にはメールでの確認が要る', async () => {
  const env = pinEnv();
  const { sid } = await emailLogin(env).then((l) => ({ sid: l.sessionToken }));
  for (const pin of ['123456', '000000', '121212']) {
    assert.equal((await api(env, 'pin', { pin }, { sid })).json.error, 'weak_pin');
  }
  assert.equal((await api(env, 'pin', { pin: PIN })).status, 401);
  mock.timers.setTime(NOW + 11 * 60_000);
  assert.equal((await api(env, 'pin', { pin: PIN }, { sid })).json.error, 'email_verification_required');
});

test('PIN: 変えると、ほかの端末とそのセッションは使えなくなる', async () => {
  const env = pinEnv();
  const lost = await register(env);
  mock.timers.setTime(NOW + 61_000);
  const kept = await emailLogin(env);
  assert.equal(kept.pinSet, true);
  const changed = await api(env, 'pin', { pin: OTHER_PIN }, { sid: kept.sessionToken });
  assert.deepEqual(changed.json, { ok: true, signedOut: true });
  assert.equal((await me(env, lost.sid)).status, 401);
  assert.equal((await api(env, 'pin/login', { pin: OTHER_PIN }, { device: lost.device })).status, 401);
  assert.equal((await api(env, 'pin/login', { pin: OTHER_PIN }, { device: kept.deviceToken })).status, 200);
});

test('コード: 5回間違えると、正しいコードも使えない。使えるのは1回だけ', async () => {
  const env = pinEnv();
  await api(env, 'email/start', { email: USER });
  const code = mailedCode();
  for (let i = 0; i < 5; i++) {
    assert.equal((await api(env, 'email/verify', { email: USER, code: wrong(code) })).json.error, 'invalid_code');
  }
  assert.equal((await api(env, 'email/verify', { email: USER, code })).status, 401);

  const env2 = pinEnv();
  await emailLogin(env2);
  assert.equal((await api(env2, 'email/verify', { email: USER, code: mailedCode() })).status, 401);
});

test('コード: 再送信は60秒あける。送信に失敗したら知らせる', async () => {
  const env = pinEnv();
  assert.equal((await api(env, 'email/start', { email: USER })).status, 200);
  const soon = await api(env, 'email/start', { email: USER });
  assert.deepEqual([soon.status, soon.json.error], [429, 'rate_limited']);
  assert.ok(soon.json.retryAfterSec > 0 && soon.json.retryAfterSec <= 60);

  stubFetch(() => new Response('ng', { status: 500 }));
  const failed = await api(pinEnv(), 'email/start', { email: USER });
  assert.deepEqual([failed.status, failed.json.error], [502, 'send_failed']);
});

test('セッション: 12時間で切れる。ログアウトすると切れるが、端末の登録は残る', async () => {
  const env = pinEnv();
  const { sid, device } = await register(env);
  mock.timers.setTime(NOW + 12 * HOUR - 1000);
  assert.equal((await me(env, sid)).status, 200);
  mock.timers.setTime(NOW + 12 * HOUR + 1000);
  assert.equal((await me(env, sid)).status, 401);

  const next = (await api(env, 'pin/login', { pin: PIN }, { device })).json.sessionToken;
  await call(env, 'POST', '/api/auth/logout', { auth: false, headers: { Authorization: 'Bearer ' + next } });
  assert.equal((await me(env, next)).status, 401);
  assert.equal((await api(env, 'pin/login', { pin: PIN }, { device })).status, 200);
});

test('全削除: 本人のログイン情報だけを消す', async () => {
  const env = pinEnv();
  mails = stubFetch((c) => (c.url.includes('supabase') ? new Response(null, { status: 204 }) : Response.json({ id: 'x' })));
  const mine = await register(env);
  const other = await register(env, 'other@example.com');
  const res = await call(env, 'DELETE', '/api/account/data', { auth: false, headers: { Authorization: 'Bearer ' + mine.sid } });
  assert.deepEqual([res.status, res.json], [200, { success: true }]);
  assert.equal((await me(env, mine.sid)).status, 401);
  assert.equal((await api(env, 'pin/login', { pin: PIN }, { device: mine.device })).status, 401);
  for (const t of ['auth_sessions', 'auth_trusted_devices', 'auth_credentials']) assert.equal(env.AUTH_DB.count(t), 1, t);
  assert.equal((await me(env, other.sid)).status, 200);
});

test('設定がないときは 500 を返し、以前のセッションはそのまま使える', async () => {
  for (const extra of [{ AUTH_DB: undefined }, { DEVICE_AUTH_SECRET: undefined }, { DEVICE_AUTH_SECRET: 'short' }, { RESEND_API_KEY: undefined }]) {
    const res = await api(pinEnv({}, extra), 'email/start', { email: USER });
    assert.deepEqual([res.status, res.json.error], [500, 'auth_not_configured']);
  }
  const env = pinEnv({ 'session:sid': JSON.stringify({ email: USER, expiry: NOW + 1000 }) });
  assert.equal((await me(env, 'sid')).status, 200);
  assert.equal((await me(makeEnv(), 'wsb_' + 'a'.repeat(43))).status, 401);
});

test('CORS: 端末のトークンのヘッダーを許可し、応答にも付ける', async () => {
  const pre = await call(pinEnv(), 'OPTIONS', '/api/auth/device/pin/login', { auth: false });
  assert.match(pre.headers.get('Access-Control-Allow-Headers'), /X-Device-Token/);
  const res = await call(pinEnv(), 'POST', '/api/auth/device/pin/login', { auth: false, body: { pin: PIN }, headers: { Origin: 'http://localhost:5500' } });
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'http://localhost:5500');
});

test('毎日の掃除: 期限の切れたセッション・端末・回数の記録を消し、PIN は残す', async () => {
  const env = pinEnv();
  await register(env);
  mock.timers.setTime(NOW + 91 * DAY);
  await worker.scheduled({}, env, {});
  for (const t of ['auth_sessions', 'auth_trusted_devices', 'auth_rate_limits']) assert.equal(env.AUTH_DB.count(t), 0, t);
  assert.equal(env.AUTH_DB.count('auth_credentials'), 1);
});
