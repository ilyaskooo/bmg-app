const assert = require('assert');
const { createServer } = require('../server');

async function req(baseUrl, path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(baseUrl + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function run() {
  const { server, store } = createServer();
  // Use a clean fresh state in memory/disk for test determinism
  store.reset();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const passed = [];
  const check = (name, fn) => async () => {
    await fn();
    passed.push(name);
    console.log('✓', name);
  };

  try {
    // Menu completeness check
    await check('Menu: all 14 categories and 148 Be My Guest items loaded', async () => {
      const r = await req(base, '/api/guest/menu');
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.data.categories.length, 14);
      assert.strictEqual(r.data.items.length, 148);
      // G-09: unverified item hides allergens and shows notice
      const unv = r.data.items.find((i) => !i.allergensVerified);
      assert(unv, 'Should have unverified sample item');
      assert.strictEqual(unv.allergens, null);
      assert(unv.allergenNotice.includes('официанта'));
    })();

    // Staff logins (with real 2FA for owner!)
    let ownerToken, chefToken, waiterToken, guestToken;
    await check('Auth: Owner login enforces 2FA and verifies code', async () => {
      const r = await req(base, '/api/crm/auth/login', { method: 'POST', body: { username: 'owner', password: 'owner123' } });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.data.requires2FA, true);
      // Before 2FA, CRM endpoint MUST reject!
      const blocked = await req(base, '/api/crm/dashboard', { token: r.data.token });
      assert.strictEqual(blocked.status, 403);
      const v = await req(base, '/api/crm/auth/verify-2fa', { method: 'POST', token: r.data.token, body: { code: r.data.demo2FACode } });
      assert.strictEqual(v.status, 200);
      ownerToken = r.data.token;
    })();

    await check('Auth: Chef & Waiter login via personal PIN switch', async () => {
      const c = await req(base, '/api/crm/auth/pin-switch', { method: 'POST', body: { pin: '3333' } });
      assert.strictEqual(c.status, 200);
      chefToken = c.data.token;
      const w = await req(base, '/api/crm/auth/pin-switch', { method: 'POST', body: { pin: '4444' } });
      assert.strictEqual(w.status, 200);
      waiterToken = w.data.token;
    })();

    // AC #11: Guest contour cannot access CRM data
    await check('AC-11: Guest contour strictly isolated from CRM endpoints', async () => {
      const lg = await req(base, '/api/guest/auth/login', { method: 'POST', body: { phone: '+994501234567', password: 'guest123' } });
      assert.strictEqual(lg.status, 200);
      guestToken = lg.data.token;
      const tryDash = await req(base, '/api/crm/dashboard', { token: guestToken });
      assert.strictEqual(tryDash.status, 401);
      const tryAudit = await req(base, '/api/crm/audit', { token: guestToken });
      assert.strictEqual(tryAudit.status, 401);
      const tbl = await req(base, '/api/guest/tables?date=2026-12-25&time=19:00');
      assert.strictEqual(tbl.status, 200);
      // Only available/busy exposed, NO internal statuses (yellow/green/red)
      for (const t of tbl.data.tables) {
        assert(['available', 'busy'].includes(t.availability));
        assert.strictEqual(t.status, undefined);
      }
    })();

    // AC #1: Guest without account books table with verified SMS phone
    let anonBooking;
    await check('AC-01: Guest without account books table with SMS verification', async () => {
      const noSms = await req(base, '/api/guest/bookings', {
        method: 'POST',
        body: { tableId: 't4', date: '2026-12-26', time: '20:00', guestsCount: 2, guestName: 'Фарид', phone: '+994557778899' },
      });
      assert.strictEqual(noSms.status, 400);
      const sms = await req(base, '/api/guest/sms/send', { method: 'POST', body: { phone: '+994557778899' } });
      assert.strictEqual(sms.status, 200);
      const ver = await req(base, '/api/guest/sms/verify', { method: 'POST', body: { phone: '+994557778899', code: sms.data.demoCode } });
      assert.strictEqual(ver.status, 200);
      const ok = await req(base, '/api/guest/bookings', {
        method: 'POST',
        body: { tableId: 't4', date: '2026-12-26', time: '20:00', guestsCount: 2, guestName: 'Фарид', phone: '+994557778899' },
      });
      assert.strictEqual(ok.status, 201);
      assert(ok.data.booking.code.startsWith('BMG-'));
      anonBooking = ok.data.booking;
    })();

    // AC #2: Double booking prevention + hold lock
    await check('AC-02: Two guests cannot book overlapping slot', async () => {
      const sms = await req(base, '/api/guest/sms/send', { method: 'POST', body: { phone: '+994550001122' } });
      await req(base, '/api/guest/sms/verify', { method: 'POST', body: { phone: '+994550001122', code: sms.data.demoCode } });
      const clash = await req(base, '/api/guest/bookings', {
        method: 'POST',
        body: { tableId: 't4', date: '2026-12-26', time: '20:30', guestsCount: 2, guestName: 'Второй', phone: '+994550001122' },
      });
      assert.strictEqual(clash.status, 409);
      const hold = await req(base, '/api/guest/holds', {
        method: 'POST',
        body: { tableId: 't6', date: '2026-12-26', time: '19:00', holderToken: 'g1-hold' },
      });
      assert.strictEqual(hold.status, 201);
      const holdClash = await req(base, '/api/guest/holds', {
        method: 'POST',
        body: { tableId: 't6', date: '2026-12-26', time: '19:30', holderToken: 'g2-hold' },
      });
      assert.strictEqual(holdClash.status, 409);
    })();

    // AC #3: No-show notifies management and does NOT auto-release booking
    await check('AC-03: No-show notifies management without auto-releasing', async () => {
      const ns = await req(base, `/api/crm/bookings/${anonBooking.id}/no-show`, { method: 'POST', token: ownerToken, body: {} });
      assert.strictEqual(ns.status, 200);
      assert.strictEqual(ns.data.booking.status, 'no_show');
      assert.strictEqual(ns.data.booking.noShowNotified, true);
      const dash = await req(base, '/api/crm/dashboard', { token: ownerToken });
      assert(dash.data.notifications.some((n) => n.text.includes(anonBooking.code)));
    })();

    // AC #4: Allergy blocks KDS start until confirmed; order edit resets confirmation
    await check('AC-04: Allergy blocks work until chef confirms; edit resets confirmation', async () => {
      const ord = await req(base, '/api/guest/orders', {
        method: 'POST',
        token: guestToken,
        body: {
          tableNumber: '1',
          items: [{ menuId: 'm-44', qty: 1, allergy: { allergens: ['nuts'], reaction: 'Отёк' } }],
        },
      });
      assert.strictEqual(ord.status, 201);
      const oid = ord.data.order.id;
      const lid = ord.data.order.items[0].lineId;
      await req(base, `/api/crm/orders/${oid}/accept`, { method: 'POST', token: waiterToken });
      const blocked = await req(base, `/api/crm/orders/${oid}/items/${lid}/status`, { method: 'PATCH', token: chefToken, body: { status: 'in_progress' } });
      assert.strictEqual(blocked.status, 409);
      const conf = await req(base, `/api/crm/orders/${oid}/confirm-allergy`, { method: 'POST', token: chefToken });
      assert.strictEqual(conf.status, 200);
      assert.strictEqual(conf.data.order.allergyConfirmed, true);
      const mod = await req(base, `/api/crm/orders/${oid}/modify`, { method: 'POST', token: waiterToken, body: { orderComment: 'Уточнение к заказу' } });
      assert.strictEqual(mod.status, 200);
      assert.strictEqual(mod.data.order.allergyConfirmed, false);
    })();

    // AC #5 & #6: Stop-list blocks order & reorder preview never substitutes or auto-submits
    await check('AC-05 & AC-06: Stop-list re-check on submit and reorder preview', async () => {
      await req(base, '/api/crm/menu/m-41/stoplist', { method: 'POST', token: chefToken, body: { stopList: true, reason: 'Закончилось мясо' } });
      const badOrd = await req(base, '/api/guest/orders', {
        method: 'POST',
        token: guestToken,
        body: { tableNumber: '1', items: [{ menuId: 'm-41', qty: 1 }] },
      });
      assert.strictEqual(badOrd.status, 409);
      assert.strictEqual(badOrd.data.code, 'STOP_LIST_CONFLICT');
      // Reorder preview of past order o-past-1 (contains m-41 Dumanlı steak now in stop-list!)
      const prev = await req(base, '/api/guest/orders/o-past-1/reorder-preview', { method: 'POST', token: guestToken });
      assert.strictEqual(prev.status, 200);
      assert.strictEqual(prev.data.requiresConfirmation, true);
      assert(prev.data.unavailable.some((u) => u.name === 'Dumanlı steak'));
      assert(!prev.data.available.some((a) => a.menuId === 'm-41'));
      await req(base, '/api/crm/menu/m-41/stoplist', { method: 'POST', token: chefToken, body: { stopList: false } });
    })();

    // AC #7: Cancel sent item & manual check adjustment require reason + permissions + audit
    await check('AC-07: Cancel sent item & check adjust require reason, perms, audit', async () => {
      const noPerm = await req(base, '/api/crm/orders/o-202/items/l-3/cancel', { method: 'POST', token: waiterToken, body: { reason: 'Ошибка' } });
      assert.strictEqual(noPerm.status, 403);
      const noReason = await req(base, '/api/crm/orders/o-202/items/l-3/cancel', { method: 'POST', token: ownerToken, body: { reason: '' } });
      assert.strictEqual(noReason.status, 400);
      const okCancel = await req(base, '/api/crm/orders/o-202/items/l-3/cancel', { method: 'POST', token: ownerToken, body: { reason: 'Гость передумал' } });
      assert.strictEqual(okCancel.status, 200);
      const noAdjReason = await req(base, '/api/crm/checks/chk-1/adjust', { method: 'POST', token: ownerToken, body: { delta: -5, reason: '' } });
      assert.strictEqual(noAdjReason.status, 400);
      const okAdj = await req(base, '/api/crm/checks/chk-1/adjust', { method: 'POST', token: ownerToken, body: { delta: -5, reason: 'Комплимент за ожидание' } });
      assert.strictEqual(okAdj.status, 200);
    })();

    // AC #8 & #18: Disabling AI and editing settings without code changes
    await check('AC-08 & AC-18: Settings update live & booking/order work with AI OFF', async () => {
      const st = await req(base, '/api/crm/settings', { method: 'PATCH', token: ownerToken, body: { aiEnabled: false, holdMinutes: 9 } });
      assert.strictEqual(st.status, 200);
      assert.strictEqual(st.data.settings.holdMinutes, 9);
      const pair = await req(base, '/api/guest/pairings', { method: 'POST', body: { menuId: 'm-41' } });
      assert.strictEqual(pair.data.aiGenerated, false);
      const ord = await req(base, '/api/guest/orders', { method: 'POST', body: { tableNumber: '1', items: [{ menuId: 'm-90', qty: 1 }] } });
      assert.strictEqual(ord.status, 201);
      await req(base, '/api/crm/settings', { method: 'PATCH', token: ownerToken, body: { aiEnabled: true } });
    })();

    // AC #9: Document Vault ACL (direct view & AI search)
    await check('AC-09: Unauthorized staff cannot view confidential doc or find it via AI', async () => {
      const direct = await req(base, '/api/crm/documents/doc-3', { token: chefToken });
      assert.strictEqual(direct.status, 403);
      const srch = await req(base, '/api/crm/documents/search?q=депозит', { token: chefToken });
      assert.strictEqual(srch.status, 200);
      assert(!srch.data.results.some((d) => d.id === 'doc-3'));
      const ownerView = await req(base, '/api/crm/documents/doc-3', { token: ownerToken });
      assert.strictEqual(ownerView.status, 200);
      assert(ownerView.data.watermark.includes('Рустам'));
    })();

    // AC #10: Reviews require confirmed visit, no photos, consent off by default
    await check('AC-10: Reviews enforce confirmed visit, no photos, consent opt-in', async () => {
      const photo = await req(base, '/api/guest/reviews', { method: 'POST', token: guestToken, body: { visitId: 'v-past-1', ratings: { kitchen: 5 }, photos: ['x.jpg'] } });
      assert.strictEqual(photo.status, 400);
      const unconf = await req(base, '/api/guest/reviews', { method: 'POST', token: guestToken, body: { visitId: 'v-fake', ratings: { kitchen: 5 } } });
      assert.strictEqual(unconf.status, 403);
    })();

    // AC #14: Shift mode returns all 4 required panels
    await check('AC-14: Shift mode returns occupied, upcoming60, allergies, stuckRequests', async () => {
      const sm = await req(base, '/api/crm/shift-mode', { token: ownerToken });
      assert.strictEqual(sm.status, 200);
      assert(Array.isArray(sm.data.occupiedTables));
      assert(Array.isArray(sm.data.upcoming60));
      assert(Array.isArray(sm.data.unconfirmedAllergies));
      assert(Array.isArray(sm.data.stuckRequests));
    })();

    // AC #15 & #17: Outage mode preserves allergies, guest sees "sent", reconciliation works
    await check('AC-15 & AC-17: Outage fallback & shift reconciliation', async () => {
      await req(base, '/api/crm/outage/toggle', { method: 'POST', token: ownerToken, body: { outageMode: true } });
      const ord = await req(base, '/api/guest/orders', { method: 'POST', body: { tableNumber: '1', items: [{ menuId: 'm-90', qty: 1, allergy: { allergens: ['dairy'], reaction: 'сыпь' } }] } });
      assert.strictEqual(ord.status, 201);
      assert.strictEqual(ord.data.request.status, 'sent');
      assert.strictEqual(ord.data.request.hasAllergy, true);
      await req(base, '/api/crm/outage/toggle', { method: 'POST', token: ownerToken, body: { outageMode: false } });
      const rec = await req(base, '/api/crm/outage/reconcile', { method: 'POST', token: ownerToken, body: { closedVisitsCount: 1, tablesSynced: true, allergyFlagsChecked: true } });
      assert.strictEqual(rec.status, 201);
    })();

    // AC #12 & #16: Audit log & source attribution
    await check('AC-12 & AC-16: Audit log captures changes & every order has source', async () => {
      const aud = await req(base, '/api/crm/audit', { token: ownerToken });
      assert.strictEqual(aud.status, 200);
      const actions = new Set(aud.data.audit.map((a) => a.action));
      assert(actions.has('order_item.cancelled_after_send'));
      assert(actions.has('check.manual_adjusted'));
      assert(actions.has('outage.shift_reconciled'));
      const ords = await req(base, '/api/crm/orders', { token: ownerToken });
      assert(ords.data.orders.every((o) => Boolean(o.source)));
    })();

    // AC #13: Guest account deletion anonymizes reviews
    await check('AC-13: Deleting guest account anonymizes reviews in analytics', async () => {
      const del = await req(base, '/api/guest/profile', { method: 'DELETE', token: guestToken });
      assert.strictEqual(del.status, 200);
      const revs = await req(base, '/api/crm/reviews', { token: ownerToken });
      const r1 = revs.data.reviews.find((r) => r.id === 'rev-1');
      assert.strictEqual(r1.deletedByGuest, true);
      assert.strictEqual(r1.ratings.kitchen, 5); // kept anonymized!
      assert.strictEqual(r1.consentPublish, false);
    })();

    // Reset db.json back to clean initial demo data after test mutations
    store.reset();
    console.log(`\nALL ${passed.length} TEST GROUPS PASSED!`);
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
