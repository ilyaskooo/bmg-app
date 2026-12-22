const http = require('http');
const os = require('os');
const path = require('path');
const { Store } = require('./lib/store');
const { sendError, serveStatic, createRateLimiter } = require('./lib/http-utils');
const { handleGuestRoute } = require('./lib/routes-guest');
const { handleCrmRoute } = require('./lib/routes-crm');

const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

function getLanIPs() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const isV4 = net.family === 'IPv4' || net.family === 4;
      if (isV4 && !net.internal) ips.push({ name, address: net.address });
    }
  }
  return ips;
}

function createServer(options = {}) {
  const store = options.store || new Store();
  const guestLimiter = createRateLimiter(300);
  const crmLimiter = createRateLimiter(600);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;
      const query = url.searchParams;

      // Cloud health check endpoint (Render / Railway / Fly.io / Docker)
      if (pathname === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: true, status: 'up', uptime: Math.round(process.uptime()), menuCount: store.state.menu.length }));
        return;
      }

      // Strict API contour separation!
      if (pathname.startsWith('/api/guest/')) {
        return await handleGuestRoute(store, req, res, pathname, query, guestLimiter);
      }
      if (pathname.startsWith('/api/crm/')) {
        return await handleCrmRoute(store, req, res, pathname, query, crmLimiter);
      }
      if (pathname.startsWith('/api/')) {
        return sendError(res, 404, 'API endpoint not found', 'NOT_FOUND');
      }

      // Frontend routes: separate apps for Guest and CRM
      if (pathname === '/' || pathname === '/guest' || pathname === '/guest/') {
        return serveStatic(res, PUBLIC_DIR, 'guest.html', req);
      }
      if (pathname === '/crm' || pathname === '/crm/') {
        return serveStatic(res, PUBLIC_DIR, 'crm.html', req);
      }
      if (pathname === '/portal' || pathname === '/portal/') {
        return serveStatic(res, PUBLIC_DIR, 'index.html', req);
      }

      // Block direct access to legacy mockup page
      if (pathname === '/mockups-stage1.html') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      // Static assets
      const rel = pathname.replace(/^\/+/, '');
      return serveStatic(res, PUBLIC_DIR, rel, req);
    } catch (err) {
      if (err.message === 'INVALID_JSON') return sendError(res, 400, 'Некорректный JSON', 'INVALID_JSON');
      if (err.message === 'PAYLOAD_TOO_LARGE') return sendError(res, 413, 'Слишком большой запрос', 'PAYLOAD_TOO_LARGE');
      console.error('[BMG Error]', err);
      return sendError(res, 500, 'Внутренняя ошибка сервера', 'INTERNAL_ERROR');
    }
  });

  return { server, store };
}

if (require.main === module) {
  const { server, store } = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`BMG Platform running on port ${PORT} (host: ${HOST})`);
    console.log(`  Local PC:`);
    console.log(`    BMG Guest: http://localhost:${PORT}/guest`);
    console.log(`    BMG CRM:   http://localhost:${PORT}/crm`);
    console.log(`    Portal:    http://localhost:${PORT}/portal`);
    const ips = getLanIPs();
    if (ips.length) {
      console.log(`  Phone / LAN (same Wi-Fi):`);
      for (const ip of ips) {
        console.log(`    [${ip.name}] Guest: http://${ip.address}:${PORT}/guest`);
        console.log(`    [${ip.name}] CRM:   http://${ip.address}:${PORT}/crm`);
      }
    }
    console.log(`  Menu items loaded: ${store.state.menu.length}`);
  });
}

module.exports = { createServer };
