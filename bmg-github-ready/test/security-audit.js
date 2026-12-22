const assert = require('assert');
const http = require('http');
const { createServer } = require('../server');

function req(port, method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        ...headers,
      },
    }, (res) => {
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(buf); } catch { /* text/html */ }
        resolve({ status: res.statusCode, headers: res.headers, text: buf, json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  const { server, store } = createServer();
  store.reset();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const p = server.address().port;
  try {
    // 1. Security headers + strict CSP on HTML
    const pg = await req(p, 'GET', '/crm');
    assert.strictEqual(pg.status, 200);
    assert.ok(String(pg.headers['content-security-policy'] || '').includes("script-src 'self'"));
    assert.strictEqual(pg.headers['x-frame-options'], 'DENY');
    assert.strictEqual(pg.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(pg.headers['referrer-policy'], 'no-referrer');
    console.log('✓ Security headers & CSP active on /crm');

    // 2. Legacy mockup & path traversal & dotfiles blocked
    for (const bad of ['/mockups-stage1.html', '/../server.js', '/..%2fserver.js', '/.env', '/data/db.json', '/css/app.css.bak']) {
      const r = await req(p, 'GET', bad);
      assert.strictEqual(r.status, 404, `expected 404 for ${bad}, got ${r.status}`);
    }
    console.log('✓ Path traversal, dotfiles, backups & mockups blocked (404)');

    // 3. Owner login without 2FA returns HttpOnly; SameSite=Strict cookie & NO demo2FACode
    const lg = await req(p, 'POST', '/api/crm/auth/login', { username: 'owner', password: 'owner123' });
    assert.strictEqual(lg.status, 200);
    assert.strictEqual(lg.json.requires2FA, false);
    assert.strictEqual(lg.json.demo2FACode, undefined);
    const sc = String(lg.headers['set-cookie'] || '');
    assert.ok(sc.includes('HttpOnly') && sc.includes('SameSite=Strict'), `cookie flags missing: ${sc}`);
    const cookieHeader = sc.split(';')[0];
    const me = await req(p, 'GET', '/api/crm/me', null, { Cookie: cookieHeader });
    assert.strictEqual(me.status, 200);
    assert.strictEqual(me.json.staff.username, 'owner');
    const v2 = await req(p, 'POST', '/api/crm/auth/verify-2fa', { code: '123456' }, { Cookie: cookieHeader });
    assert.strictEqual(v2.status, 404);
    console.log('✓ Login works cleanly without 2FA, HttpOnly; SameSite=Strict cookie enforced');

    // 4. SSRF blocked on AI Custom Base URL
    const ssrf = await req(p, 'PATCH', '/api/crm/ai/config', { baseUrl: 'http://169.254.169.254/latest/meta-data/' }, { Cookie: cookieHeader });
    assert.strictEqual(ssrf.status, 400);
    const ssrf2 = await req(p, 'PATCH', '/api/crm/ai/config', { baseUrl: 'https://127.0.0.1:8080/v1' }, { Cookie: cookieHeader });
    assert.strictEqual(ssrf2.status, 400);
    console.log('✓ SSRF blocked on AI custom baseUrl (400)');

    // 5. Logout clears cookie & invalidates session
    const lo = await req(p, 'POST', '/api/crm/auth/logout', {}, { Cookie: cookieHeader });
    assert.strictEqual(lo.status, 200);
    assert.ok(String(lo.headers['set-cookie'] || '').includes('Max-Age=0'));
    const meAfter = await req(p, 'GET', '/api/crm/me', null, { Cookie: cookieHeader });
    assert.strictEqual(meAfter.status, 401);
    console.log('✓ Logout invalidates session and clears HttpOnly cookie');

    // 6. Brute-force rate limit on login
    let got429 = false;
    for (let i = 0; i < 16; i++) {
      const bf = await req(p, 'POST', '/api/crm/auth/login', { username: 'bruteuser', password: 'wrong' });
      if (bf.status === 429) { got429 = true; break; }
    }
    assert.ok(got429, 'expected 429 brute-force limit on login');
    console.log('✓ Brute-force rate limit triggers 429 on repeated failed logins');

    // 7. Confidential documents blocked without auth
    const unauth = await req(p, 'GET', '/api/crm/documents');
    assert.strictEqual(unauth.status, 401);
    console.log('✓ Confidential documents blocked without auth (401)');

    console.log('\nALL 7 SECURITY HARDENING CHECKS PASSED!');
  } finally {
    store.reset();
    server.close();
  }
})().catch((e) => {
  console.error('FAIL:', e);
  process.exit(1);
});
