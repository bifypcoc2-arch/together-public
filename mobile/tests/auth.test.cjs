const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = ts.transpileModule(readFileSync(join(__dirname, '../src/api.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function client(saved = new Map()) {
  const state = { randomCalls: 0, writes: [], requests: [], failStorage: false, responseStatus: 200 };
  const secure = {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'this-device-only',
    getItemAsync: async key => saved.get(key) ?? null,
    setItemAsync: async (key, value, options) => {
      if (state.failStorage) throw new Error('Storage unavailable');
      state.writes.push({ key, options });
      saved.set(key, value);
    },
    deleteItemAsync: async key => { saved.delete(key); },
  };
  const crypto = {
    getRandomBytesAsync: async count => {
      state.randomCalls++;
      await Promise.resolve();
      return new Uint8Array(count).fill(state.randomCalls);
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module, exports: module.exports,
    require: name => {
      if (name === 'expo-secure-store') return secure;
      if (name === 'expo-crypto') return crypto;
      throw new Error('Unexpected dependency');
    },
    process: { env: { EXPO_PUBLIC_API_URL: 'https://together.example.org' } },
    setTimeout, clearTimeout, AbortController,
    fetch: async (url, options) => {
      state.requests.push({ url, body: JSON.parse(options.body) });
      return {
        ok: state.responseStatus === 200, status: state.responseStatus,
        json: async () => state.responseStatus === 200
          ? { access_token: 'test-access-token', refresh_token: 'test-refresh-token' }
          : { detail: 'device_bound' },
      };
    },
  });
  return { api: module.exports, saved, state };
}

test('parallel callers persist one random binding and reuse it after sign-out and restart', async () => {
  const first = client();
  const secrets = await Promise.all(Array.from({ length: 10 }, () => first.api.deviceSecret()));
  assert.match(secrets[0], /^[a-f0-9]{64}$/);
  assert.equal(new Set(secrets).size, 1);
  assert.equal(first.state.randomCalls, 1);
  assert.equal(first.state.writes.length, 1);
  assert.equal(first.state.writes[0].options.keychainAccessible, 'this-device-only');
  await first.api.forget();
  assert.equal(await first.api.deviceSecret(), secrets[0]);
  const restarted = client(first.saved);
  assert.equal(await restarted.api.deviceSecret(), secrets[0]);
  assert.equal(restarted.state.randomCalls, 0);
});

test('login uses password endpoint and refresh sends the same device binding', async () => {
  const { api, state, saved } = client();
  await api.login(' test-user ', 'test-password');
  assert.equal(state.requests.length, 1);
  assert.equal(state.requests[0].url, 'https://together.example.org/auth/login');
  assert.equal(state.requests[0].body.username, 'test-user');
  assert.equal(state.requests[0].body.password, 'test-password');
  const binding = saved.get('together.device-binding');
  assert.equal(state.requests[0].body.device_secret, binding);
  assert.equal(saved.get('together.refresh'), 'test-refresh-token');
  const restarted = client(saved);
  await Promise.all([restarted.api.accessToken(), restarted.api.accessToken()]);
  assert.equal(restarted.state.requests.length, 1);
  assert.equal(restarted.state.requests[0].url, 'https://together.example.org/auth/refresh');
  assert.equal(restarted.state.requests[0].body.device_secret, binding);
});

test('failed binding persistence prevents login and permits a later retry', async () => {
  const { api, state } = client();
  state.failStorage = true;
  await assert.rejects(api.login('test-user', 'test-password'), /Storage unavailable/);
  assert.equal(state.requests.length, 0);
  state.failStorage = false;
  await api.login('test-user', 'test-password');
  assert.equal(state.requests.length, 1);
});

test('a rejected refresh clears the session and preserves the installation binding', async () => {
  const binding = 'ab'.repeat(32);
  const { api, state, saved } = client(new Map([
    ['together.device-binding', binding], ['together.refresh', 'test-refresh-token'],
  ]));
  state.responseStatus = 403;
  await assert.rejects(api.accessToken(), error => error.status === 403 && error.reason === 'device_bound');
  assert.equal(await api.restore(), false);
  assert.equal(saved.get('together.device-binding'), binding);
});
