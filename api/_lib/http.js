'use strict';

function setNoStoreHeaders(res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');
}

function sendJson(res, statusCode, payload) {
  setNoStoreHeaders(res);
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

function sendError(res, statusCode, message, code = 'ERROR', extra = {}) {
  sendJson(res, statusCode, {
    ok: false,
    error: message,
    code,
    ...extra,
  });
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      return req.body.trim() ? JSON.parse(req.body) : {};
    }
    return req.body;
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    const MAX_BYTES = 6 * 1024 * 1024; // 6 MB

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BYTES) {
        reject(new Error('Payload terlalu besar (maksimal 6 MB).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Format JSON request tidak valid.'));
      }
    });

    req.on('error', reject);
  });
}

module.exports = {
  setNoStoreHeaders,
  sendJson,
  sendError,
  readBody,
};
