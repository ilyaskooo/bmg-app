const fs = require('fs');
const path = require('path');

function isHttpsReq(req) {
  if (!req) return false;
  const xf = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return xf === 'https' || Boolean(req.socket?.encrypted);
}

function getClientIp(req) {
  if (!req) return 'local';
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || req.socket?.remoteAddress || 'local';
}

function buildSecurityHeaders(req, { isHtml = false } = {}) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  if (isHtml) {
    headers['Content-Security-Policy'] = [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: https: blob:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; ');
  }
  if (isHttpsReq(req)) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

function buildSessionCookie(token, req, maxAgeSeconds = 8 * 3600) {
  const parts = [
    `bmg_token=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttpsReq(req)) parts.push('Secure');
  return parts.join('; ');
}

function buildClearSessionCookie(req) {
  const parts = ['bmg_token=', 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (isHttpsReq(req)) parts.push('Secure');
  return parts.join('; ');
}

function sendJSON(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, status, message, code = 'ERROR', details = undefined) {
  sendJSON(res, status, { error: message, code, ...(details !== undefined ? { details } : {}) });
}

function readBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      const str = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(JSON.parse(str));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function getBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/(?:^|;\s*)bmg_token=([^;]+)/);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function serveStatic(res, rootDir, relPath, req = null) {
  const resolvedRoot = path.resolve(rootDir);
  let decoded = '';
  try { decoded = decodeURIComponent(String(relPath || '')); } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }
  // Reject null bytes, dotfiles, backup/tmp files, and traversal attempts
  if (decoded.includes('\0') || /(^|[\\/])\./.test(decoded) || /\.(bak|tmp|env|log)$/i.test(decoded)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const safePath = path.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = path.resolve(resolvedRoot, safePath);
  if ((full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(full).toLowerCase();
  const isHtml = ext === '.html';
  const noCache = isHtml || ext === '.js' || ext === '.css';
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': noCache ? 'no-store' : 'public, max-age=300',
    ...buildSecurityHeaders(req, { isHtml }),
  });
  fs.createReadStream(full).pipe(res);
}

// Memory-safe in-memory rate limiter with periodic pruning
function createRateLimiter(maxPerWindow = 120, windowMs = 60000) {
  const hits = new Map();
  let lastPrune = Date.now();
  return (key) => {
    const now = Date.now();
    if (now - lastPrune > windowMs * 2 || hits.size > 5000) {
      for (const [k, arr] of hits.entries()) {
        const fresh = arr.filter((t) => now - t < windowMs);
        if (fresh.length) hits.set(k, fresh);
        else hits.delete(k);
      }
      lastPrune = now;
    }
    const bucket = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (bucket.length >= maxPerWindow) {
      hits.set(key, bucket);
      return false;
    }
    bucket.push(now);
    hits.set(key, bucket);
    return true;
  };
}

// Validate external HTTPS URLs to prevent SSRF attacks
function isSafeExternalHttpsUrl(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (!host || host === 'localhost' || host === '::1' || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (/^127\./.test(host) || /^10\./.test(host) || /^169\.254\./.test(host) || /^0\./.test(host)) return false;
  if (/^192\.168\./.test(host)) return false;
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return false;
  return true;
}

module.exports = {
  sendJSON,
  sendError,
  readBody,
  getBearerToken,
  getClientIp,
  buildSecurityHeaders,
  buildSessionCookie,
  buildClearSessionCookie,
  serveStatic,
  createRateLimiter,
  isSafeExternalHttpsUrl,
};
