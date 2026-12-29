// Worker を外側（fetch ハンドラ）から呼ぶための道具。依存パッケージなし。
// 内部の関数は import しない。ファイルを分割してもテストを書き換えずに済むようにするため。
import { readFileSync } from 'node:fs';
import { mock } from 'node:test';
import worker from '../../tomu_system_worker.js';

export const BASE = 'https://worker.test';
export const USER = 'user@example.com';
export const NOW = Date.parse('2026-01-15T10:30:00.000Z');
export const TODAY = '2026-01-15';
export const HOUR_BUCKET = '2026-01-15-10';

// 管理者のメールはテストに書き写さず、Worker の定義から読む
export const ADMIN = readFileSync(new URL('../../worker/lib/plan.js', import.meta.url), 'utf8')
  .match(/ADMIN_EMAILS = \["([^"]+)"/)[1];

export class FakeKV {
  constructor(init = {}) {
    this.data = new Map(Object.entries(init));
    this.ttl = new Map();
  }
  async get(key) { return this.data.has(key) ? this.data.get(key) : null; }
  async put(key, value, opts) {
    this.data.set(key, value);
    this.ttl.set(key, opts && opts.expirationTtl);
  }
  async delete(key) { this.data.delete(key); this.ttl.delete(key); }
  // 本番と同じくページに分かれる動きを確かめるため、1ページを2件にしている
  async list({ prefix = '', cursor } = {}) {
    const all = this.keys(prefix).sort();
    const from = Number(cursor || 0);
    const done = from + 2 >= all.length;
    return { keys: all.slice(from, from + 2).map((name) => ({ name })), list_complete: done, ...(done ? {} : { cursor: String(from + 2) }) };
  }
  json(key) { return this.data.has(key) ? JSON.parse(this.data.get(key)) : null; }
  keys(prefix = '') { return [...this.data.keys()].filter((k) => k.startsWith(prefix)); }
}

export class FakeR2 {
  constructor() { this.data = new Map(); }
  async put(key, body, opts) { this.data.set(key, { body: Buffer.from(body), ...opts }); }
  async get(key) { return this.data.get(key) || null; }
  async delete(keys) { for (const k of [].concat(keys)) this.data.delete(k); }
  async list({ prefix = '' } = {}) {
    const all = [...this.data.keys()].filter((k) => k.startsWith(prefix));
    return { objects: all.slice(0, 2).map((key) => ({ key })), truncated: all.length > 2 };
  }
}

export function makeEnv(kv = {}, extra = {}) {
  return {
    SUBSCRIPTIONS: new FakeKV(kv),
    ANTHROPIC_API_KEY: 'dummy-anthropic',
    OPENAI_API_KEY: 'dummy-openai',
    RESEND_API_KEY: 'dummy-resend',
    STRIPE_WEBHOOK_SECRET: 'dummy-webhook',
    MCP_TOKEN: 'dummy-mcp',
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_SERVICE_KEY: 'dummy-supabase',
    ...extra,
  };
}

// ログイン済みの環境。plan を省くと未契約のユーザーになる
export function loggedIn(plan, { email = USER, kv = {}, extra = {} } = {}) {
  const init = { 'session:sid': JSON.stringify({ email, expiry: NOW + 1000 }), ...kv };
  if (plan) init[email] = plan;
  return makeEnv(init, extra);
}

export async function call(env, method, path, { body, headers = {}, auth = true } = {}) {
  const h = { ...headers };
  if (auth) h.Authorization = 'Bearer sid';
  let payload = body;
  if (body !== undefined && typeof body !== 'string' && !(body instanceof FormData) && !(body instanceof URLSearchParams)) {
    payload = JSON.stringify(body);
    h['Content-Type'] = 'application/json';
  }
  const res = await worker.fetch(new Request(BASE + path, { method, headers: h, body: payload }), env, {});
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* HTML や SSE */ }
  return { status: res.status, headers: res.headers, text, json };
}

// 時刻を固定し、外部への fetch を止める。用意していない fetch はテストを失敗させる
export function setup() {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  mock.method(console, 'error', () => {});
  mock.method(console, 'log', () => {});
  mock.method(globalThis, 'fetch', async (url) => { throw new Error('想定外の fetch: ' + url); });
}
export function teardown() {
  mock.timers.reset();
  mock.restoreAll();
}

// fetch の応答を差し替え、呼ばれた内容を記録する
export function stubFetch(respond) {
  const calls = [];
  globalThis.fetch.mock.mockImplementation(async (url, init = {}) => {
    const c = { url: String(url), method: init.method, headers: init.headers, raw: init.body };
    try { c.body = JSON.parse(init.body); } catch { c.body = null; }
    calls.push(c);
    return respond(c);
  });
  return calls;
}

export function aiReply(text = 'こんにちは', extra = {}) {
  return Response.json({
    content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }],
    stop_reason: 'end_turn',
    ...extra,
  });
}
