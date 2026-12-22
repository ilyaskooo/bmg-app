// Comprehensive Analytics v2.1 & Shift Calendar reconciliation test suite
const assert = require('assert');
const http = require('http');
const { Store } = require('../lib/store');
const { buildAnalyticsPayload, computeMetricDelta } = require('../lib/analytics-engine');
const { toQepik, fromQepik, getBusinessDate, buildSafeCSV, resolvePeriodRange } = require('../lib/money-time');

function req(port, method, path, body, token) {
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
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(buf); } catch { /* csv/text */ }
        resolve({ status: res.statusCode, headers: res.headers, text: buf, json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  let passed = 0;
  const ok = (name) => { passed += 1; console.log(`✓ ${name}`); };

  // 1. Integer money (qepik) precision
  assert.strictEqual(toQepik(18.0) + toQepik(9.5) + toQepik(30.0), 5750);
  assert.strictEqual(fromQepik(toQepik(0.1) + toQepik(0.2)), 0.3);
  ok('Integer money (qepik): zero float drift (0.1 + 0.2 = 0.30)');

  // 2. After-midnight 01:30 belongs to previous business day (06:00 start in Asia/Baku)
  const friLate = '2026-12-19T21:30:00.000Z'; // 2026-12-20 01:30 Asia/Baku (UTC+4)
  assert.strictEqual(getBusinessDate(friLate, 'Asia/Baku', '06:00'), '2026-12-19');
  const nextMorning = '2026-12-20T02:05:00.000Z'; // 2026-12-20 06:05 Asia/Baku
  assert.strictEqual(getBusinessDate(nextMorning, 'Asia/Baku', '06:00'), '2026-12-20');
  ok('Business day (Asia/Baku 06:00): 01:30 attributed to previous day');

  // 3. Extended periods: quarter, year, custom <= 366, reject > 366
  const qRange = resolvePeriodRange('quarter', { now: new Date('2026-12-20T12:00:00Z') });
  assert.ok(qRange.days >= 80 && qRange.days <= 93, `quarter days ${qRange.days}`);
  const yRange = resolvePeriodRange('year', { now: new Date('2026-12-20T12:00:00Z') });
  assert.ok(yRange.days >= 350 && yRange.days <= 366, `year days ${yRange.days}`);
  const badRange = resolvePeriodRange('custom', { from: '2024-01-01', to: '2026-01-01' });
  assert.ok(badRange.error, 'custom >366d must return error');
  ok('Extended periods: quarter, year, custom >366d rejected');

  // 4. Anti-formula CSV escaping + UTF-8 BOM
  const csv = buildSafeCSV(['Name', 'Val'], [['=CMD()', '10'], ['+1+1', '20'], ['-5', '30'], ['@SUM', '40']]);
  assert.ok(csv.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM');
  assert.ok(csv.includes("'=CMD()"), 'must neutralize = formula');
  assert.ok(csv.includes("'+1+1"), 'must neutralize + formula');
  assert.ok(csv.includes("'-5"), 'must neutralize - formula');
  assert.ok(csv.includes("'@SUM"), 'must neutralize @ formula');
  ok('CSV export: UTF-8 BOM + anti-formula protection (= + - @)');

  // 5. Delta honest no-base semantics
  const noBase = computeMetricDelta(100, 0, { prevHasData: false });
  assert.strictEqual(noBase.hasBase, false);
  const up = computeMetricDelta(120, 100, { prevHasData: true });
  assert.strictEqual(up.hasBase, true);
  assert.strictEqual(up.abs, 20);
  assert.strictEqual(up.pct, 20);
  ok('Deltas: honest "no base" when previous period has no data');

  // 6. Store reconciliation on o-past-1 / chk-2 (exact 85.00 AZN, zero historicalStats leakage!)
  const store = new Store();
  store.reset();
  const chk2 = store.state.checks.find((c) => c.id === 'chk-2');
  assert.strictEqual(chk2.total, 85, 'chk-2 must equal o-past-1 total (85.00)');
  assert.strictEqual((store.state.historicalStats || []).length, 0, 'historicalStats must be empty');

  // Inject deterministic test records covering partial refund, prior-period refund, comp, 100% discount, split child, cancel after cook
  const now = new Date('2026-12-20T14:00:00Z'); // 18:00 Asia/Baku
  store.state.orders = [
    {
      id: 'o-closed-1', tableNumber: '1', kind: 'dine_in', status: 'closed', createdAt: '2026-12-20T11:00:00Z', closedAt: '2026-12-20T12:00:00Z',
      guestsCount: 2, discountAmount: 10, discountType: 'manual', paymentMethod: 'card', openedById: 's-waiter', closedById: 's-waiter',
      items: [{ name: 'Steak', categoryName: 'Main', department: 'kitchen', qty: 1, unitPrice: 100, status: 'done', cancelled: false }],
    },
    {
      id: 'o-split-child', parentOrderId: 'o-closed-1', tableNumber: '1', kind: 'dine_in', status: 'closed', createdAt: '2026-12-20T11:30:00Z', closedAt: '2026-12-20T12:10:00Z',
      guestsCount: 0, paymentMethod: 'cash',
      items: [{ name: 'Tea', categoryName: 'Tea', department: 'bar', qty: 1, unitPrice: 20, status: 'done', cancelled: false }],
    },
    {
      id: 'o-comp', tableNumber: '2', kind: 'dine_in', status: 'closed', isComp: true, createdAt: '2026-12-20T12:00:00Z', closedAt: '2026-12-20T12:30:00Z',
      items: [{ name: 'Dessert', categoryName: 'Desserts', department: 'kitchen', qty: 1, unitPrice: 15, status: 'done', cancelled: false }],
    },
    {
      id: 'o-100disc', tableNumber: '3', kind: 'dine_in', status: 'closed', discountAmount: 30, discountType: 'manual', createdAt: '2026-12-20T12:00:00Z', closedAt: '2026-12-20T12:30:00Z',
      items: [{ name: 'Soup', categoryName: 'Soups', department: 'kitchen', qty: 1, unitPrice: 30, status: 'done', cancelled: false }],
    },
    {
      id: 'o-cancel-after', tableNumber: '4', kind: 'dine_in', status: 'cancelled', createdAt: '2026-12-20T13:00:00Z', closedAt: '2026-12-20T13:15:00Z',
      items: [{ name: 'Burger', categoryName: 'Main', department: 'kitchen', qty: 1, unitPrice: 25, status: 'cancelled', cancelled: true, cancelledAtStage: 'cooking' }],
    },
  ];
  store.state.checks = [
    { id: 'c-cur', orderId: 'o-closed-1', closedAt: '2026-12-20T12:00:00Z', createdAt: '2026-12-20T12:00:00Z', refunds: [{ amount: 5, at: '2026-12-20T13:00:00Z' }] },
    { id: 'c-prior', orderId: 'o-old', closedAt: '2026-12-01T12:00:00Z', createdAt: '2026-12-01T12:00:00Z', refunds: [{ amount: 8, at: '2026-12-20T13:30:00Z' }] },
  ];
  const p = buildAnalyticsPayload(store, { period: 'today', now });
  // Gross = 100 (o-closed-1) + 20 (o-split-child) + 30 (o-100disc) = 150.00 (comp=15 excluded!)
  // Discounts = 10 + 30 = 40.00
  // Refunds = 5 (current) + 8 (prior) = 13.00
  // Net = 150 - 40 - 13 = 97.00
  assert.strictEqual(p.kpis.grossSales, 150);
  assert.strictEqual(p.kpis.discounts, 40);
  assert.strictEqual(p.kpis.refundsCurrent, 5);
  assert.strictEqual(p.kpis.refundsPrior, 8);
  assert.strictEqual(p.kpis.compTotal, 15);
  assert.strictEqual(p.kpis.netRevenue, 97);
  // Split child excluded from order count, comp excluded from order count => o-closed-1 + o-100disc = 2
  assert.strictEqual(p.kpis.closedOrders, 2);
  assert.strictEqual(p.kpis.cancelsAfterCook, 1);
  assert.strictEqual(p.kpis.cancelsAfterCookLoss, 25);
  ok('Reconciliation: gross/discounts/refunds(cur+prior)/comp/100%-disc/split/cancel-after-cook exact to 0.00 AZN');

  // 7. Live HTTP RBAC + Shift Calendar + T&A idempotency + Self-edit block
  store.reset();
  const { createServer } = require('../server');
  const created = createServer ? createServer() : null;
  const srv = created ? created.server : null;
  if (srv) {
    created.store.reset();
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    try {
      // Login waiter (should get 403 on analytics & export!)
      const wLogin = await req(port, 'POST', '/api/crm/auth/pin-switch', { pin: '4444' });
      assert.strictEqual(wLogin.status, 200);
      const wTok = wLogin.json.token;

      const wAn = await req(port, 'GET', '/api/crm/analytics?period=7d', null, wTok);
      assert.strictEqual(wAn.status, 403, `waiter analytics expected 403, got ${wAn.status}`);
      const wExp = await req(port, 'GET', '/api/crm/analytics/export?period=7d', null, wTok);
      assert.strictEqual(wExp.status, 403, `waiter export expected 403, got ${wExp.status}`);
      ok('RBAC: waiter receives 403 on /api/crm/analytics and /export');

      // Idempotent clock-in
      const ci1 = await req(port, 'POST', '/api/crm/shifts/clock-in', {}, wTok);
      const ci2 = await req(port, 'POST', '/api/crm/shifts/clock-in', {}, wTok);
      assert.ok(ci1.status === 201 || ci1.status === 200);
      assert.strictEqual(ci2.json.idempotent, true, 'second clock-in must be idempotent');
      ok('T&A: duplicate clock-in is idempotent');

      // Owner login + self-edit block check (no 2FA)
      const oLogin = await req(port, 'POST', '/api/crm/auth/login', { username: 'owner', password: 'owner123' });
      assert.strictEqual(oLogin.status, 200);
      const oTok = oLogin.json.token;

      const oCi = await req(port, 'POST', '/api/crm/shifts/clock-in', {}, oTok);
      const selfEdit = await req(port, 'PATCH', `/api/crm/shifts/time-log/${oCi.json.timeLog.id}`, { reason: 'test' }, oTok);
      assert.strictEqual(selfEdit.status, 403, 'manager must not edit own timeLog');
      ok('T&A: manager self-edit blocked (403)');

      const cal = await req(port, 'GET', '/api/crm/shifts/calendar?view=week', null, oTok);
      assert.strictEqual(cal.status, 200);
      const ovn = cal.json.staffSummary.find((x) => x.planHours > 0);
      assert.ok(ovn, 'seeded overnight/work shifts must compute planHours');
      ok('Shift Calendar: week view & overnight planHours calculated');

      const oAn = await req(port, 'GET', '/api/crm/analytics?period=quarter', null, oTok);
      assert.strictEqual(oAn.status, 200);
      assert.ok(oAn.json.updatedAt.includes('Asia/Baku'));
      const oBad = await req(port, 'GET', '/api/crm/analytics?period=custom&from=2024-01-01&to=2026-01-01', null, oTok);
      assert.strictEqual(oBad.status, 400);
      const oCsv = await req(port, 'GET', '/api/crm/analytics/export?period=7d', null, oTok);
      assert.strictEqual(oCsv.status, 200);
      assert.ok(oCsv.text.startsWith('\uFEFF'));
      ok('Analytics API: quarter, custom validation (400), CSV BOM export OK');
    } finally {
      srv.close();
    }
  } else {
    console.log('ℹ Skipping HTTP check (server.js has no createServer export)');
  }

  console.log(`\nALL ${passed} ANALYTICS v2.1 & SHIFT TESTS PASSED!`);
  store.reset();
})().catch((e) => {
  console.error('FAIL:', e);
  process.exit(1);
});
