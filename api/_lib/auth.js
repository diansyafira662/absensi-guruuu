'use strict';

const crypto = require('crypto');
const { sendError } = require('./http');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash) return { valid: false, needsUpgrade: false };
  const str = String(storedHash);

  if (str.startsWith('scrypt$')) {
    const parts = str.split('$');
    if (parts.length !== 3) return { valid: false, needsUpgrade: false };
    const [, salt, hex] = parts;
    const expected = Buffer.from(hex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, 64);
    if (expected.length !== actual.length) return { valid: false, needsUpgrade: false };
    return { valid: crypto.timingSafeEqual(expected, actual), needsUpgrade: false };
  }

  // Dukungan transisi aman jika ada password lama non-hash hasil migrasi awal
  const a = Buffer.from(String(password), 'utf8');
  const b = Buffer.from(str, 'utf8');
  if (a.length !== b.length) return { valid: false, needsUpgrade: false };
  const valid = crypto.timingSafeEqual(a, b);
  return { valid, needsUpgrade: valid };
}

function getAuthSecret() {
  return (
    process.env.AUTH_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    'dev-fallback-only-change-in-vercel'
  );
}

function base64UrlEncode(bufOrStr) {
  return Buffer.from(bufOrStr)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  const pad = 4 - (str.length % 4 || 4);
  const b64 = (str + '='.repeat(pad === 4 ? 0 : pad))
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  return Buffer.from(b64, 'base64').toString('utf8');
}

function signToken(payload, ttlSeconds = 7 * 24 * 60 * 60) {
  const body = {
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = base64UrlEncode(JSON.stringify(body));
  const sig = crypto
    .createHmac('sha256', getAuthSecret())
    .update(encoded)
    .digest();
  return `${encoded}.${base64UrlEncode(sig)}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sigPart] = token.split('.');
  if (!encoded || !sigPart) return null;

  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', getAuthSecret()).update(encoded).digest()
  );

  const a = Buffer.from(sigPart);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const payload = JSON.parse(base64UrlDecode(encoded));
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function requireAuth(req, res, allowedRoles = []) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const session = verifyToken(token);

  if (!session) {
    sendError(res, 401, 'Sesi login tidak valid atau telah berakhir. Silakan masuk ulang.', 'UNAUTHORIZED');
    return null;
  }

  if (allowedRoles.length > 0 && !allowedRoles.includes(session.role)) {
    sendError(res, 403, 'Anda tidak memiliki hak akses untuk tindakan ini.', 'FORBIDDEN');
    return null;
  }

  return session;
}

module.exports = {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  requireAuth,
};
