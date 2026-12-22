'use strict';

const crypto = require('node:crypto');
const express = require('express');

const DEFAULT_STUN_URLS = ['stun:stun.l.google.com:19302'];
const MAX_TURN_TTL_SECONDS = 3600;

function splitList(value) {
  return String(value || '').split(',').map((item) => item.trim()).filter(Boolean);
}

function integerSetting(env, name, fallback, min, max) {
  const raw = env[name] || String(fallback);
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be an integer.`);
  const value = Number(raw);
  if (value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}.`);
  return value;
}

function readConfig(env = process.env) {
  const allowedOrigins = splitList(env.ALLOWED_ORIGINS);
  if (!allowedOrigins.length) throw new Error('ALLOWED_ORIGINS must contain at least one exact origin.');
  for (const origin of allowedOrigins) {
    let parsed;
    try { parsed = new URL(origin); } catch { throw new Error(`Invalid allowed origin: ${origin}`); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) {
      throw new Error(`ALLOWED_ORIGINS entries must be exact HTTP(S) origins: ${origin}`);
    }
  }

  const turnUrls = splitList(env.TURN_URLS);
  const turnSecret = env.TURN_SHARED_SECRET || '';
  const turnRealm = env.TURN_REALM || '';
  if (turnUrls.some((url) => !/^turns?:[^,\s]+$/i.test(url))) throw new Error('TURN_URLS may contain only turn: or turns: URLs.');
  const stunUrls = splitList(env.STUN_URLS).length ? splitList(env.STUN_URLS) : DEFAULT_STUN_URLS;
  if (stunUrls.some((url) => !/^stuns?:[^,\s]+$/i.test(url))) throw new Error('STUN_URLS may contain only stun: or stuns: URLs.');
  const peerPath = env.PEER_PATH || '/peerjs';
  if (!peerPath.startsWith('/') || peerPath.includes('?') || peerPath.includes('#')) throw new Error('PEER_PATH must be an absolute path without a query or fragment.');
  const peerHost = env.PEER_HOST || '';
  if (peerHost.includes('/') || /\s/.test(peerHost)) throw new Error('PEER_HOST must be a hostname or IP address without a scheme.');
  const peerSecureValue = String(env.PEER_SECURE || 'true').toLowerCase();
  if (!['true', 'false'].includes(peerSecureValue)) throw new Error('PEER_SECURE must be true or false.');
  const turnConfigured = turnUrls.length > 0 && turnSecret.length >= 32 && turnRealm.length > 0;

  return {
    allowedOrigins,
    apiPort: integerSetting(env, 'API_PORT', 8080, 1, 65535),
    peerHost,
    peerPort: integerSetting(env, 'PEER_PORT', 443, 1, 65535),
    peerPath,
    peerSecure: peerSecureValue === 'true',
    peerKey: env.PEER_PUBLIC_KEY || 'peerjs',
    stunUrls,
    turnUrls,
    turnSecret,
    turnRealm,
    turnConfigured,
    turnTtlSeconds: integerSetting(env, 'TURN_TTL_SECONDS', 900, 60, MAX_TURN_TTL_SECONDS),
    maxCredentialRequests: integerSetting(env, 'TURN_REQUESTS_PER_MINUTE', 12, 1, 1000),
  };
}

function makeTurnCredentials({ secret, realm, urls, clientId, ttlSeconds = 900, now = Date.now() }) {
  if (!secret || secret.length < 32) throw new Error('TURN shared secret must be at least 32 characters.');
  if (!realm || !Array.isArray(urls) || urls.length === 0) throw new Error('TURN realm and URLs are required.');
  if (!/^[a-zA-Z0-9_-]{16,80}$/.test(clientId)) throw new Error('Invalid TURN client ID.');
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > MAX_TURN_TTL_SECONDS) throw new Error('Invalid TURN credential lifetime.');
  const expiresAt = Math.floor(now / 1000) + ttlSeconds;
  const username = `${expiresAt}:${clientId}`;
  const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
  return { urls, username, credential, expiresAt };
}

function createApp(config, now = Date.now) {
  const app = express();
  const requests = new Map();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use('/api', (req, res, next) => {
    const origin = req.get('Origin');
    if ((req.path === '/turn-credentials' && !origin) || (origin && !config.allowedOrigins.includes(origin))) {
      return res.status(403).json({ error: 'origin_not_allowed' });
    }
    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.set('Access-Control-Allow-Headers', 'X-Session-Id');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    return next();
  });

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, turnConfigured: config.turnConfigured });
  });

  app.get('/api/config', (req, res) => {
    if (!config.peerHost) return res.status(503).json({ error: 'peer_server_not_configured' });
    res.set('Cache-Control', 'no-store');
    res.json({
      peer: {
        host: config.peerHost,
        port: config.peerPort,
        path: config.peerPath,
        secure: config.peerSecure,
        key: config.peerKey,
      },
      iceServers: [{ urls: config.stunUrls }],
      turnConfigured: config.turnConfigured,
      turnCredentialPath: '/api/turn-credentials',
    });
  });

  app.get('/api/turn-credentials', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!config.turnConfigured) return res.status(503).json({ error: 'turn_not_configured' });

    const clientId = req.get('X-Session-Id') || '';
    if (!/^[a-zA-Z0-9_-]{16,80}$/.test(clientId)) {
      return res.status(400).json({ error: 'invalid_session_id' });
    }

    const time = now();
    for (const [ip, entry] of requests) {
      if (time - entry.startedAt >= 60000) requests.delete(ip);
    }
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    let entry = requests.get(ip);
    if (!entry || time - entry.startedAt >= 60000) {
      entry = { startedAt: time, count: 0 };
      requests.set(ip, entry);
    }
    entry.count += 1;
    if (entry.count > config.maxCredentialRequests) {
      res.set('Retry-After', '60');
      return res.status(429).json({ error: 'rate_limit_exceeded' });
    }

    return res.json(makeTurnCredentials({
      secret: config.turnSecret,
      realm: config.turnRealm,
      urls: config.turnUrls,
      clientId,
      ttlSeconds: config.turnTtlSeconds,
      now: time,
    }));
  });

  return app;
}

if (require.main === module) {
  const config = readConfig();
  createApp(config).listen(config.apiPort, '0.0.0.0', () => {
    console.log(`Multiplayer API listening on ${config.apiPort}; TURN ${config.turnConfigured ? 'configured' : 'disabled'}.`);
  });
}

module.exports = { createApp, makeTurnCredentials, readConfig };
