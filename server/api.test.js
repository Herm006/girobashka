'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const { createApp, makeTurnCredentials, readConfig } = require('./api');

async function listen(t, config) {
  const server = createApp(config).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('TURN credentials use Coturn REST username and HMAC-SHA1 format', () => {
  const now = 1700000000000;
  const credentials = makeTurnCredentials({
    secret: 'a'.repeat(40),
    realm: 'turn.example.test',
    urls: ['turn:turn.example.test:3478?transport=udp'],
    clientId: '0123456789abcdef',
    ttlSeconds: 900,
    now,
  });
  const expiry = Math.floor(now / 1000) + 900;
  const expectedUsername = `${expiry}:0123456789abcdef`;
  const expectedCredential = crypto.createHmac('sha1', 'a'.repeat(40)).update(expectedUsername).digest('base64');
  assert.equal(credentials.username, expectedUsername);
  assert.equal(credentials.credential, expectedCredential);
  assert.deepEqual(credentials.urls, ['turn:turn.example.test:3478?transport=udp']);
  assert.equal(credentials.expiresAt, expiry);
});

test('TURN is explicitly disabled unless URLs, a long secret, and realm are configured', () => {
  const config = readConfig({
    ALLOWED_ORIGINS: 'https://example.github.io',
    TURN_URLS: 'turn:turn.example.test:3478?transport=udp',
    TURN_SHARED_SECRET: 'short',
    TURN_REALM: 'turn.example.test',
  });
  assert.equal(config.turnConfigured, false);
  assert.deepEqual(config.turnUrls, ['turn:turn.example.test:3478?transport=udp']);
});

test('origin allow-list is required and exact', () => {
  assert.throws(() => readConfig({}), /ALLOWED_ORIGINS/);
  const config = readConfig({ ALLOWED_ORIGINS: 'https://example.github.io, https://preview.example.github.io' });
  assert.deepEqual(config.allowedOrigins, ['https://example.github.io', 'https://preview.example.github.io']);
});

test('TURN endpoint returns only short-lived credentials and honors the origin allow-list', async (t) => {
  const secret = 'a'.repeat(48);
  const config = readConfig({
    ALLOWED_ORIGINS: 'https://example.github.io',
    PEER_HOST: 'game.example.test',
    TURN_URLS: 'turn:turn.example.test:3478?transport=udp',
    TURN_SHARED_SECRET: secret,
    TURN_REALM: 'turn.example.test',
  });
  const base = await listen(t, config);
  const response = await fetch(`${base}/api/turn-credentials`, {
    headers: { Origin: 'https://example.github.io', 'X-Session-Id': '0123456789abcdef0123456789abcdef' },
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://example.github.io');
  assert.equal(body.credential, crypto.createHmac('sha1', secret).update(body.username).digest('base64'));
  assert.ok(body.expiresAt > Math.floor(Date.now() / 1000));
  assert.equal(JSON.stringify(body).includes(secret), false);

  const denied = await fetch(`${base}/api/config`, { headers: { Origin: 'https://attacker.example' } });
  assert.equal(denied.status, 403);
});

test('TURN endpoint reports disabled service instead of returning placeholder credentials', async (t) => {
  const config = readConfig({ ALLOWED_ORIGINS: 'https://example.github.io', PEER_HOST: 'game.example.test' });
  const base = await listen(t, config);
  const response = await fetch(`${base}/api/turn-credentials`, {
    headers: { Origin: 'https://example.github.io', 'X-Session-Id': '0123456789abcdef0123456789abcdef' },
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'turn_not_configured' });
});
