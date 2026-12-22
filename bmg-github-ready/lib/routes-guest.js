const crypto = require('crypto');
const { hashPassword, verifyPassword } = require('./seed-data');
const {
  sendJSON,
  sendError,
  readBody,
  getBearerToken,
  getClientIp,
  buildSessionCookie,
  buildClearSessionCookie,
  createRateLimiter,
} = require('./http-utils');
const guestAuthLimiter = createRateLimiter(20, 60000);
const { validateAttachments } = require('./chat-attachments');
const { rankPairings, draftGoogleMapsReview, summarizeTechCardCheck } = require('./ai-assistant');

function makeToken() {
  return crypto.randomBytes(24).toString('hex');
}

function getGuestSession(store, req) {
  const token = getBearerToken(req);
  if (!token) return null;
  const s = store.sessions.get(token);
  if (!s || s.type !== 'guest') return null;
  const timeoutMs = (store.state.settings.sessionTimeoutMinutes || 60) * 60000;
  if (Date.now() - s.lastSeenAt > timeoutMs) {
    store.sessions.delete(token);
    return null;
  }
  const guest = store.state.guests.find((g) => g.id === s.userId && !g.deleted);
  if (!guest) {
    store.sessions.delete(token);
    return null;
  }
  s.lastSeenAt = Date.now();
  return { token, session: s, guest };
}

function sanitizeGuest(g) {
  return {
    id: g.id,
    phone: g.phone,
    name: g.name,
    preferences: g.preferences || '',
    consentPD: g.consentPD,
    ageConfirmed18: Boolean(g.ageConfirmed18),
    createdAt: g.createdAt,
  };
}

function normalizePhone(phone) {
  const raw = String(phone || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 7) return null;
  return '+' + digits;
}

function publicMenuItem(m, settings) {
  return {
    id: m.id,
    categoryId: m.categoryId,
    categoryName: m.categoryName,
    department: m.department,
    ageRestricted: Boolean(m.ageRestricted && settings.ageRestrictionEnabled),
    name: m.name,
    price: m.price,
    image: m.image,
    stopList: Boolean(m.stopList),
    // G-09: show allergens ONLY when verifiedByChef === true
    allergensVerified: Boolean(m.verifiedByChef),
    allergens: m.verifiedByChef ? m.allergens : null,
    allergenNotice: m.verifiedByChef
      ? null
      : 'Данных нет, уточните у официанта',
    verifiedAt: m.verifiedByChef ? m.verifiedAt : null,
    pairingType: m.pairingType,
  };
}

function publicBookingView(b) {
  return {
    id: b.id,
    code: b.code,
    guestName: b.guestName,
    phoneMasked: '•••• ' + String(b.phone || '').replace(/\D/g, '').slice(-4),
    tableId: b.tableId,
    tableNumber: b.tableNumber,
    date: b.date,
    time: b.time,
    durationMinutes: b.durationMinutes,
    guestsCount: b.guestsCount,
    gracePeriodMinutes: b.gracePeriodMinutes,
    status: b.status,
    preorderOrderId: b.preorderOrderId,
    notes: b.notes,
    deposit: { required: Boolean(b.deposit?.required), confirmed: Boolean(b.deposit?.confirmed), amount: Number(b.deposit?.amount || 0) },
    requiresArrivalConfirmation: Boolean(b.requiresArrivalConfirmation),
    createdAt: b.createdAt,
  };
}

function publicOrderView(o) {
  return {
    id: o.id,
    bookingId: o.bookingId,
    visitId: o.visitId,
    tableNumber: o.tableNumber,
    kind: o.kind,
    source: o.source,
    orderComment: o.orderComment,
    waiterAccepted: Boolean(o.waiterAccepted),
    allergyFlag: Boolean(o.allergyFlag),
    allergyConfirmed: Boolean(o.allergyConfirmed),
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    total: Number(o.items.filter((i) => !i.cancelled).reduce((s, i) => s + i.unitPrice * i.qty, 0).toFixed(2)),
    items: o.items.map((i) => ({
      lineId: i.lineId,
      menuId: i.menuId,
      name: i.name,
      department: i.department,
      unitPrice: i.unitPrice,
      qty: i.qty,
      comment: i.comment,
      tags: i.tags || [],
      allergy: i.allergy,
      status: i.status,
      cancelled: Boolean(i.cancelled),
      hookah: i.hookah ? { flavor: i.hookah.flavor, strength: i.hookah.strength, serveTime: i.hookah.serveTime } : null,
    })),
  };
}

function publicRequestView(r) {
  return {
    id: r.id,
    orderId: r.orderId,
    bookingId: r.bookingId,
    tableNumber: r.tableNumber,
    kind: r.kind,
    tags: r.tags || [],
    text: r.text,
    hasAllergy: Boolean(r.hasAllergy),
    status: r.status, // sent | received | read | confirmed | staff_will_contact
    createdAt: r.createdAt,
    confirmedAt: r.confirmedAt,
  };
}

async function handleGuestRoute(store, req, res, pathname, query, limiter) {
  const method = req.method;
  const ipKey = 'guest:' + (req.socket.remoteAddress || 'local');
  if (!limiter(ipKey)) {
    return sendError(res, 429, 'Слишком много запросов. Повторите позже.', 'RATE_LIMITED');
  }

  // PUBLIC BOOTSTRAP (no CRM data!)
  if (method === 'GET' && pathname === '/api/guest/bootstrap') {
    const s = store.state.settings;
    const auth = getGuestSession(store, req);
    const activeSlides = (store.state.heroSlides || []).filter((x) => x.active).sort((a, b) => (a.order || 0) - (b.order || 0));
    const popCounts = {};
    for (const o of store.state.orders || []) for (const it of o.items || []) if (!it.cancelled) popCounts[it.menuId] = (popCounts[it.menuId] || 0) + (it.qty || 1);
    const popularItems = Object.entries(popCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([id]) => store.state.menu.find((m) => m.id === id))
      .filter((m) => m && !m.stopList)
      .map((m) => publicMenuItem(m, s));
    return sendJSON(res, 200, {
      venue: { name: s.venueName, subtitle: s.venueSubtitle, phone: '+994 12 555 00 88', address: 'Баку, Be My Guest Lounge' },
      config: {
        language: s.language,
        currency: s.currency,
        timezone: s.timezone,
        slotDurationMinutes: s.slotDurationMinutes,
        holdMinutes: s.holdMinutes,
        gracePeriodMinutes: s.gracePeriodMinutes,
        largePartyThreshold: s.largePartyThreshold,
        maxActiveBookingsPerPhone: s.maxActiveBookingsPerPhone,
        cancelDeadlineMinutes: s.cancelDeadlineMinutes,
        preorderMinLeadMinutes: s.preorderMinLeadMinutes,
        preorderMaxPerSlot: s.preorderMaxPerSlot,
        aiEnabled: Boolean(s.aiEnabled),
        outageMode: Boolean(s.outageMode),
        ageRestrictionEnabled: Boolean(s.ageRestrictionEnabled),
        floorRotation: Number(s.floorRotation || 0),
        depositPolicyNote: s.depositPolicyNote,
      },
      allergens: store.state.allergens,
      quickTags: store.state.quickTags,
      hookahFlavors: store.state.hookahFlavors,
      hookahStrengths: store.state.hookahStrengths,
      categories: store.state.categories,
      recommendations: store.getActiveRecommendations(),
      heroSlides: activeSlides,
      popularItems,
      guest: auth ? sanitizeGuest(auth.guest) : null,
    });
  }

  // REAL-TIME SSE STREAM FOR GUEST (menu stop-list, recommendations, hero slides, own chat!)
  if (method === 'GET' && pathname === '/api/guest/events') {
    const auth = getGuestSession(store, req);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.write(`event: connected\ndata: {"ok":true}\n\n`);
    const unsub = store.subscribeSSE({ res, scope: 'guest', userId: auth?.guest.id || null });
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { clearInterval(ping); unsub(); } }, 25000);
    req.on('close', () => { clearInterval(ping); unsub(); });
    return;
  }

  // GUEST <-> VENUE CHAT (works with account or anonymous thread ID)
  if (method === 'GET' && pathname === '/api/guest/chat') {
    const auth = getGuestSession(store, req);
    const threadId = query.get('threadId');
    let thread = null;
    if (auth) thread = (store.state.guestThreads || []).find((t) => t.guestId === auth.guest.id);
    else if (threadId) thread = (store.state.guestThreads || []).find((t) => t.id === threadId && !t.guestId);
    if (thread) { thread.unreadForGuest = 0; store.save(); }
    return sendJSON(res, 200, { thread: thread ? { id: thread.id, bookingCode: thread.bookingCode, tableNumber: thread.tableNumber, messages: thread.messages } : null });
  }

  if (method === 'POST' && pathname === '/api/guest/chat') {
    const auth = getGuestSession(store, req);
    const body = await readBody(req, 12 * 1024 * 1024);
    const text = store.sanitizeForAI(body.text || '', 1200);
    const { attachments, error: attErr } = validateAttachments(body.attachments, (p) => store.id(p));
    if (attErr) return sendError(res, 400, attErr, 'INVALID_ATTACHMENT');
    if (!text && !attachments.length) return sendError(res, 400, 'Введите сообщение или прикрепите файл', 'EMPTY_MESSAGE');
    store.state.guestThreads = store.state.guestThreads || [];
    let thread = null;
    if (auth) thread = store.state.guestThreads.find((t) => t.guestId === auth.guest.id);
    else if (body.threadId) thread = store.state.guestThreads.find((t) => t.id === body.threadId && !t.guestId);

    if (!thread) {
      thread = {
        id: store.id('gt'),
        guestId: auth ? auth.guest.id : null,
        guestName: auth ? auth.guest.name : String(body.guestName || 'Гость').trim().slice(0, 60),
        phoneMasked: auth ? '•••• ' + String(auth.guest.phone || '').replace(/\D/g, '').slice(-4) : 'без аккаунта',
        tableNumber: body.tableNumber || null,
        bookingCode: body.bookingCode || null,
        orderId: body.orderId || null,
        unreadForStaff: 0,
        unreadForGuest: 0,
        updatedAt: new Date().toISOString(),
        messages: [],
      };
      store.state.guestThreads.unshift(thread);
    }
    const msg = {
      id: store.id('gm'),
      sender: 'guest',
      senderName: auth ? auth.guest.name : (body.guestName || 'Гость'),
      text,
      attachments,
      at: new Date().toISOString(),
    };
    thread.messages.push(msg);
    if (body.tableNumber) thread.tableNumber = String(body.tableNumber);
    if (body.bookingCode) thread.bookingCode = String(body.bookingCode).toUpperCase();
    thread.unreadForStaff = (thread.unreadForStaff || 0) + 1;
    thread.updatedAt = msg.at;
    store.save();
    store.broadcast('crm', 'guest_chat', { threadId: thread.id, guestName: thread.guestName, msg });
    return sendJSON(res, 201, { thread: { id: thread.id, messages: thread.messages }, message: msg });
  }

  // MENU (public)
  if (method === 'GET' && pathname === '/api/guest/menu') {
    const categoryId = query.get('categoryId');
    const search = (query.get('search') || '').trim().toLowerCase();
    const s = store.state.settings;
    const items = store.state.menu
      .filter((m) => m.active)
      .filter((m) => !categoryId || categoryId === 'all' || m.categoryId === categoryId)
      .filter((m) => !search || m.name.toLowerCase().includes(search) || m.categoryName.toLowerCase().includes(search))
      .map((m) => publicMenuItem(m, s));
    return sendJSON(res, 200, { categories: store.state.categories, items, recommendations: store.getActiveRecommendations() });
  }

  // AI Pairings (G-11: deterministic filter first, optional AI ranking)
  if (method === 'POST' && pathname === '/api/guest/pairings') {
    const body = await readBody(req);
    const result = rankPairings(store, body.menuId, {
      declaredAllergens: Array.isArray(body.declaredAllergens) ? body.declaredAllergens : [],
      age18Confirmed: Boolean(body.age18Confirmed),
    });
    return sendJSON(res, 200, result);
  }

  // AI Tech-card check (never says "safe"!)
  if (method === 'POST' && pathname === '/api/guest/ai/check-composition') {
    const body = await readBody(req);
    const result = summarizeTechCardCheck(store, body.menuId, body.question);
    return sendJSON(res, 200, result);
  }

  // PUBLIC REVIEWS (G-14: NO phones, contacts, orders, or staff notes; consent only)
  if (method === 'GET' && pathname === '/api/guest/reviews/public') {
    const pub = store.state.reviews
      .filter((r) => r.consentPublish && !r.deletedByGuest && r.moderationStatus === 'published')
      .map((r) => ({
        id: r.id,
        displayName: r.isAnonymous ? 'Гость' : (r.displayName || 'Гость'),
        ratings: r.ratings,
        comment: r.comment,
        venueReply: r.venueReply,
        venueReplyAt: r.venueReplyAt,
        edited: Boolean(r.edited),
        createdAt: r.createdAt,
      }));
    const depts = ['kitchen', 'bar', 'hookah', 'service'];
    const allRated = store.state.reviews;
    const averages = {};
    for (const d of depts) {
      const vals = allRated.map((r) => Number(r.ratings?.[d])).filter((v) => v >= 1 && v <= 5);
      averages[d] = vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)) : null;
    }
    return sendJSON(res, 200, { averages, count: allRated.length, reviews: pub });
  }

  // SMS VERIFICATION (simulated for MVP — G-01 & Q-03)
  if (method === 'POST' && pathname === '/api/guest/sms/send') {
    const body = await readBody(req);
    const phone = normalizePhone(body.phone);
    if (!phone) return sendError(res, 400, 'Укажите корректный номер телефона', 'INVALID_PHONE');
    const code = String(crypto.randomInt(1000, 10000));
    const entry = {
      code,
      purpose: body.purpose || 'verify',
      expiresAt: Date.now() + 10 * 60000,
      verified: false,
    };
    store.smsCodes.set(phone, entry);
    store.state.smsOutbox.unshift({ id: store.id('sms'), phone, purpose: entry.purpose, code, at: new Date().toISOString() });
    if (store.state.smsOutbox.length > 50) store.state.smsOutbox.length = 50;
    store.save();
    return sendJSON(res, 200, {
      sent: true,
      phone,
      expiresInSeconds: 600,
      demoCode: code, // Shown strictly in MVP sandbox mode for testing
    });
  }

  if (method === 'POST' && pathname === '/api/guest/sms/verify') {
    const body = await readBody(req);
    const phone = normalizePhone(body.phone);
    const rec = phone ? store.smsCodes.get(phone) : null;
    if (!rec || Date.now() > rec.expiresAt || rec.code !== String(body.code || '').trim()) {
      return sendError(res, 400, 'Неверный или просроченный SMS-код', 'INVALID_CODE');
    }
    rec.verified = true;
    return sendJSON(res, 200, { verified: true, phone });
  }

  // GUEST AUTH (optional — G-01)
  if (method === 'POST' && pathname === '/api/guest/auth/register') {
    if (!guestAuthLimiter(`reg:${getClientIp(req)}`)) {
      return sendError(res, 429, 'Слишком много попыток регистрации. Подождите минуту.', 'AUTH_RATE_LIMITED');
    }
    const body = await readBody(req);
    const phone = normalizePhone(body.phone);
    if (!phone) return sendError(res, 400, 'Укажите корректный телефон', 'INVALID_PHONE');
    if (!body.name || String(body.name).trim().length < 2) return sendError(res, 400, 'Укажите имя', 'INVALID_NAME');
    if (!body.password || String(body.password).length < 6) return sendError(res, 400, 'Пароль минимум 6 символов', 'WEAK_PASSWORD');
    if (!body.consentPD) return sendError(res, 400, 'Требуется согласие на обработку персональных данных', 'CONSENT_REQUIRED');

    if (store.state.guests.some((g) => g.phone === phone && !g.deleted)) {
      return sendError(res, 409, 'Аккаунт с этим номером уже существует', 'ALREADY_EXISTS');
    }

    const guest = {
      id: store.id('g'),
      phone,
      name: String(body.name).trim().slice(0, 80),
      passwordHash: hashPassword(String(body.password)),
      preferences: String(body.preferences || '').trim().slice(0, 200),
      consentPD: true,
      consentAt: new Date().toISOString(),
      ageConfirmed18: Boolean(body.ageConfirmed18),
      createdAt: new Date().toISOString(),
      noShowCount: 0,
      deleted: false,
    };
    store.state.guests.push(guest);
    store.smsCodes.delete(phone);
    store.save();

    const token = makeToken();
    store.sessions.set(token, { type: 'guest', userId: guest.id, createdAt: Date.now(), lastSeenAt: Date.now() });
    store.audit({ action: 'guest.registered', entity: 'guest', entityId: guest.id, actor: guest.name, actorId: guest.id, source: 'guest' });
    store.broadcast('crm', 'guest_registered', { guestId: guest.id, name: guest.name });
    return sendJSON(res, 201, { token, guest: sanitizeGuest(guest) }, { 'Set-Cookie': buildSessionCookie(token, req, 7 * 86400) });
  }

  if (method === 'POST' && pathname === '/api/guest/auth/login') {
    if (!guestAuthLimiter(`login:${getClientIp(req)}`)) {
      return sendError(res, 429, 'Слишком много попыток входа. Подождите минуту.', 'AUTH_RATE_LIMITED');
    }
    const body = await readBody(req);
    const phone = normalizePhone(body.phone);
    const guest = phone ? store.state.guests.find((g) => g.phone === phone && !g.deleted) : null;
    if (!guest || !verifyPassword(String(body.password || ''), guest.passwordHash)) {
      return sendError(res, 401, 'Неверный телефон или пароль', 'INVALID_CREDENTIALS');
    }
    const token = makeToken();
    store.sessions.set(token, { type: 'guest', userId: guest.id, createdAt: Date.now(), lastSeenAt: Date.now() });
    return sendJSON(res, 200, { token, guest: sanitizeGuest(guest) }, { 'Set-Cookie': buildSessionCookie(token, req, 7 * 86400) });
  }

  if (method === 'POST' && pathname === '/api/guest/auth/reset-password') {
    const body = await readBody(req);
    const phone = normalizePhone(body.phone);
    const sms = phone ? store.smsCodes.get(phone) : null;
    if (!sms || !sms.verified) return sendError(res, 400, 'Подтвердите телефон через SMS', 'PHONE_NOT_VERIFIED');
    const guest = store.state.guests.find((g) => g.phone === phone && !g.deleted);
    if (!guest) return sendError(res, 404, 'Аккаунт не найден', 'NOT_FOUND');
    if (!body.newPassword || String(body.newPassword).length < 6) return sendError(res, 400, 'Пароль минимум 6 символов', 'WEAK_PASSWORD');
    guest.passwordHash = hashPassword(String(body.newPassword));
    store.smsCodes.delete(phone);
    store.save();
    return sendJSON(res, 200, { reset: true });
  }

  if (method === 'POST' && pathname === '/api/guest/auth/logout') {
    const token = getBearerToken(req);
    if (token) store.sessions.delete(token);
    return sendJSON(res, 200, { ok: true }, { 'Set-Cookie': buildClearSessionCookie(req) });
  }

  // Update guest profile / change phone / confirm 18+
  if (method === 'PATCH' && pathname === '/api/guest/profile') {
    const auth = getGuestSession(store, req);
    if (!auth) return sendError(res, 401, 'Требуется вход', 'UNAUTHORIZED');
    const body = await readBody(req);
    if (typeof body.name === 'string' && body.name.trim().length >= 2) auth.guest.name = body.name.trim().slice(0, 80);
    if (typeof body.preferences === 'string') auth.guest.preferences = body.preferences.trim().slice(0, 200);
    if (typeof body.ageConfirmed18 === 'boolean') auth.guest.ageConfirmed18 = body.ageConfirmed18;
    if (body.newPhone) {
      const np = normalizePhone(body.newPhone);
      const sms = np ? store.smsCodes.get(np) : null;
      if (!sms || !sms.verified) return sendError(res, 400, 'Новый номер должен быть подтверждён по SMS', 'PHONE_NOT_VERIFIED');
      if (store.state.guests.some((g) => g.phone === np && !g.deleted && g.id !== auth.guest.id)) {
        return sendError(res, 409, 'Этот номер уже используется', 'ALREADY_EXISTS');
      }
      auth.guest.phone = np;
      store.smsCodes.delete(np);
    }
    store.save();
    return sendJSON(res, 200, { guest: sanitizeGuest(auth.guest) });
  }

  // DELETE GUEST ACCOUNT (G-01 & AC #13: reviews stay anonymized in analytics)
  if (method === 'DELETE' && pathname === '/api/guest/profile') {
    const auth = getGuestSession(store, req);
    if (!auth) return sendError(res, 401, 'Требуется вход', 'UNAUTHORIZED');
    const gid = auth.guest.id;
    auth.guest.deleted = true;
    auth.guest.name = 'Удалённый гость';
    auth.guest.phone = `deleted-${gid}`;
    auth.guest.preferences = '';
    auth.guest.passwordHash = '';
    for (const r of store.state.reviews) {
      if (r.guestId === gid) {
        r.displayName = 'Гость';
        r.isAnonymous = true;
        r.consentPublish = false;
        r.comment = '';
        r.deletedByGuest = true;
        r.guestId = null;
      }
    }
    store.sessions.delete(auth.token);
    store.audit({ action: 'guest.account_deleted', entity: 'guest', entityId: gid, actor: 'Гость', actorId: gid, source: 'guest', reason: 'Запрос на удаление аккаунта; отзывы обезличены для аналитики' });
    return sendJSON(res, 200, { deleted: true });
  }

  // FLOOR PLAN FOR GUEST (G-02 & Q-14: ONLY available / busy — NO internal statuses!)
  if (method === 'GET' && pathname === '/api/guest/tables') {
    const date = query.get('date') || new Date().toISOString().slice(0, 10);
    const time = query.get('time') || '19:00';
    const durationMinutes = Number(query.get('duration') || store.state.settings.slotDurationMinutes || 120);
    const holderToken = query.get('holderToken') || '';
    const tables = store.state.tables.map((t) => ({
      id: t.id,
      number: t.number,
      capacity: t.capacity,
      zone: t.zone,
      shape: t.shape || 'rect',
      chairLayout: t.chairLayout || 'auto',
      rotation: Number(t.rotation || 0),
      x: t.x,
      y: t.y,
      w: t.w,
      h: t.h,
      availability: store.isTableAvailableForSlot(t.id, date, time, durationMinutes, null, holderToken)
        ? 'available'
        : 'busy',
    }));
    return sendJSON(res, 200, { date, time, durationMinutes, tables, zones: store.state.floorZones || [] });
  }

  // TEMPORARY TABLE HOLD (G-02: 5-10 min lock to prevent double booking)
  if (method === 'POST' && pathname === '/api/guest/holds') {
    const body = await readBody(req);
    const { tableId, date, time, durationMinutes, holderToken } = body;
    if (!tableId || !date || !time) return sendError(res, 400, 'Укажите стол, дату и время', 'MISSING_FIELDS');
    const tok = holderToken || makeToken().slice(0, 16);
    if (!store.isTableAvailableForSlot(tableId, date, time, durationMinutes, null, tok)) {
      return sendError(res, 409, 'Этот стол уже занят или удерживается на выбранное время', 'SLOT_CONFLICT');
    }
    const holdMinutes = store.state.settings.holdMinutes || 7;
    const expiresAt = new Date(Date.now() + holdMinutes * 60000).toISOString();
    // Replace existing hold for this token
    store.state.holds = store.state.holds.filter((h) => h.holderToken !== tok);
    const hold = { id: store.id('hold'), tableId, date, time, durationMinutes: Number(durationMinutes || store.state.settings.slotDurationMinutes), holderToken: tok, expiresAt };
    store.state.holds.push(hold);
    store.save();
    return sendJSON(res, 201, { hold });
  }

  // CREATE BOOKING (G-02, G-03: guest w/ or w/o account, no SMS code required)
  if (method === 'POST' && pathname === '/api/guest/bookings') {
    const body = await readBody(req);
    const auth = getGuestSession(store, req);
    const phone = normalizePhone(auth ? auth.guest.phone : body.phone);
    if (!phone) return sendError(res, 400, 'Укажите корректный номер телефона', 'INVALID_PHONE');

    const { tableId, date, time, guestsCount, gracePeriodMinutes, notes, holderToken, preorderItems, orderComment, age18Confirmed } = body;
    const table = store.state.tables.find((t) => t.id === tableId);
    if (!table) return sendError(res, 404, 'Стол не найден', 'TABLE_NOT_FOUND');
    const count = Number(guestsCount || 2);
    if (count < 1 || count > 20) return sendError(res, 400, 'Некорректное число гостей', 'INVALID_COUNT');

    // Active booking limit per phone
    const maxActive = store.state.settings.maxActiveBookingsPerPhone || 3;
    const activeCount = store.state.bookings.filter((b) => b.phone === phone && ['new', 'confirmed', 'arrived'].includes(b.status)).length;
    if (activeCount >= maxActive) {
      return sendError(res, 429, `Достигнут лимит активных броней (${maxActive}) на один номер`, 'BOOKING_LIMIT');
    }

    const dur = Number(body.durationMinutes || store.state.settings.slotDurationMinutes || 120);
    if (!store.isTableAvailableForSlot(tableId, date, time, dur, null, holderToken)) {
      return sendError(res, 409, 'Стол уже занят на выбранное время', 'SLOT_CONFLICT');
    }

    // Re-check preorder stop-list BEFORE creating booking (G-07)
    let preorderOrder = null;
    if (Array.isArray(preorderItems) && preorderItems.length > 0) {
      // Check preorder slot limit
      const slotPreordersCount = store.state.bookings.filter((b) => b.date === date && b.preorderOrderId && store.overlaps(date, time, 60, b.date, b.time, 60) && ['new', 'confirmed'].includes(b.status)).length;
      if (slotPreordersCount >= (store.state.settings.preorderMaxPerSlot || 6)) {
        return sendError(res, 409, 'Превышен лимит предзаказов на этот временной слот', 'PREORDER_LIMIT');
      }
      const checked = validateAndSnapshotOrderItems(store, preorderItems, { age18Confirmed: Boolean(age18Confirmed || auth?.guest?.ageConfirmed18) });
      if (!checked.ok) {
        return sendError(res, checked.status || 409, checked.message, checked.code, checked.unavailable);
      }
      preorderOrder = checked;
    }

    const isLargeParty = count >= (store.state.settings.largePartyThreshold || 8);
    const code = 'BMG-' + String(crypto.randomInt(1000, 10000));
    const bookingId = store.id('b');

    let orderObj = null;
    if (preorderOrder) {
      const orderId = store.id('o');
      const hasAllergy = preorderOrder.items.some((i) => i.allergy && (i.allergy.allergens?.length || i.allergy.reaction));
      orderObj = {
        id: orderId,
        visitId: null,
        bookingId,
        guestId: auth ? auth.guest.id : null,
        tableId: table.id,
        tableNumber: table.number,
        kind: 'preorder',
        source: 'preorder',
        author: auth ? auth.guest.name : String(body.guestName || 'Гость'),
        orderComment: store.sanitizeForAI(orderComment || '', 400),
        waiterAccepted: false,
        waiterAcceptedBy: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        allergyFlag: hasAllergy,
        allergyConfirmed: !hasAllergy,
        allergyConfirmedBy: null,
        allergyConfirmedAt: null,
        items: preorderOrder.items,
      };
      store.state.orders.push(orderObj);

      // Create guest request record if comment/tags/allergy exist
      if (hasAllergy || orderObj.orderComment || orderObj.items.some((i) => i.comment || i.tags?.length)) {
        const reqStatus = store.state.settings.outageMode ? 'sent' : 'received';
        store.state.requests.unshift({
          id: store.id('r'),
          orderId,
          visitId: null,
          bookingId,
          guestId: auth ? auth.guest.id : null,
          tableNumber: table.number,
          kind: 'preorder',
          tags: Array.from(new Set(orderObj.items.flatMap((i) => i.tags || []))),
          text: orderObj.orderComment || orderObj.items.map((i) => i.comment).filter(Boolean).join('; ') || 'Аллергия в предзаказе',
          hasAllergy,
          status: reqStatus,
          readBy: null,
          readAt: null,
          confirmedBy: null,
          confirmedAt: null,
          createdAt: new Date().toISOString(),
          source: 'guest',
        });
      }
    }

    const booking = {
      id: bookingId,
      code,
      guestId: auth ? auth.guest.id : null,
      guestName: String(auth ? auth.guest.name : (body.guestName || 'Гость')).trim().slice(0, 80),
      phone,
      phoneVerified: true,
      tableId: table.id,
      tableNumber: table.number,
      date,
      time,
      durationMinutes: dur,
      guestsCount: count,
      gracePeriodMinutes: Number(gracePeriodMinutes || store.state.settings.gracePeriodMinutes || 15),
      status: isLargeParty ? 'new' : 'confirmed', // G-03: manual for large parties
      preorderOrderId: orderObj ? orderObj.id : null,
      notes: store.sanitizeForAI(notes || '', 300),
      deposit: { required: isLargeParty, confirmed: false, amount: 0, confirmedBy: null, confirmedAt: null },
      contactAttempts: [],
      requiresArrivalConfirmation: false,
      source: 'guest',
      author: auth ? auth.guest.name : String(body.guestName || 'Гость'),
      createdAt: new Date().toISOString(),
      noShowNotified: false,
    };

    store.state.bookings.unshift(booking);
    if (holderToken) {
      store.state.holds = store.state.holds.filter((h) => h.holderToken !== holderToken);
    }
    // Update visual yellow indicator for today if table is free
    const todayStr = new Date().toISOString().slice(0, 10);
    if (date === todayStr && table.status === 'free') {
      table.status = 'yellow';
    }
    if (!auth) store.smsCodes.delete(phone);
    store.audit({
      action: 'booking.created',
      entity: 'booking',
      entityId: booking.id,
      actor: booking.guestName,
      actorId: booking.guestId || 'guest_anon',
      source: 'guest',
      details: { code, tableNumber: table.number, date, time, guestsCount: count, hasPreorder: Boolean(orderObj) },
    });
    store.broadcast('crm', 'booking_updated', { id: booking.id, code, tableNumber: table.number });

    return sendJSON(res, 201, {
      booking: publicBookingView(booking),
      preorder: orderObj ? publicOrderView(orderObj) : null,
      message: isLargeParty
        ? 'Заявка на большую компанию принята и ожидает ручного подтверждения администратором.'
        : 'Бронь подтверждена. Сохраните код брони.',
    });
  }

  // WAITLIST
  if (method === 'POST' && pathname === '/api/guest/waitlist') {
    const body = await readBody(req);
    const phone = normalizePhone(body.phone);
    if (!phone) return sendError(res, 400, 'Укажите телефон', 'INVALID_PHONE');
    const item = {
      id: store.id('wl'),
      guestName: String(body.guestName || 'Гость').trim().slice(0, 80),
      phone,
      date: body.date,
      time: body.time,
      guestsCount: Number(body.guestsCount || 2),
      createdAt: new Date().toISOString(),
    };
    store.state.waitlist.unshift(item);
    store.save();
    return sendJSON(res, 201, { ok: true, id: item.id });
  }

  // MY BOOKINGS (logged in guest)
  if (method === 'GET' && pathname === '/api/guest/bookings') {
    const auth = getGuestSession(store, req);
    if (!auth) return sendError(res, 401, 'Требуется вход', 'UNAUTHORIZED');
    const list = store.state.bookings
      .filter((b) => b.guestId === auth.guest.id || b.phone === auth.guest.phone)
      .map(publicBookingView);
    return sendJSON(res, 200, { bookings: list });
  }

  // CANCEL BOOKING (guest)
  const cancelBookingMatch = pathname.match(/^\/api\/guest\/bookings\/([^/]+)\/cancel$/);
  if (method === 'POST' && cancelBookingMatch) {
    const bookingId = cancelBookingMatch[1];
    const body = await readBody(req);
    const auth = getGuestSession(store, req);
    const booking = store.state.bookings.find((b) => b.id === bookingId);
    if (!booking) return sendError(res, 404, 'Бронь не найдена', 'NOT_FOUND');
    const allowedByOwner = auth && (booking.guestId === auth.guest.id || booking.phone === auth.guest.phone);
    const allowedByCode = body.code && String(body.code).trim().toUpperCase() === booking.code;
    if (!allowedByOwner && !allowedByCode) return sendError(res, 403, 'Нет доступа к этой брони', 'FORBIDDEN');
    if (!['new', 'confirmed'].includes(booking.status)) {
      return sendError(res, 400, 'Эту бронь нельзя отменить в текущем статусе', 'INVALID_STATUS');
    }
    booking.status = 'cancelled_guest';
    store.audit({
      action: 'booking.cancelled_guest',
      entity: 'booking',
      entityId: booking.id,
      actor: booking.guestName,
      actorId: auth?.guest.id || 'guest_code',
      source: 'guest',
      reason: body.reason || 'Отменено гостем',
    });
    return sendJSON(res, 200, { booking: publicBookingView(booking) });
  }

  // DINE-IN ORDER FROM GUEST APP (G-06: goes to waiter FIRST; G-07: stop-list re-check)
  if (method === 'POST' && pathname === '/api/guest/orders') {
    const body = await readBody(req);
    const auth = getGuestSession(store, req);
    const { items, tableNumber, bookingCode, orderComment, age18Confirmed } = body;
    if (!Array.isArray(items) || items.length === 0) {
      return sendError(res, 400, 'Корзина пуста', 'EMPTY_CART');
    }

    const checked = validateAndSnapshotOrderItems(store, items, { age18Confirmed: Boolean(age18Confirmed || auth?.guest?.ageConfirmed18) });
    if (!checked.ok) {
      return sendError(res, checked.status || 409, checked.message, checked.code, checked.unavailable);
    }

    let booking = null;
    if (bookingCode) {
      booking = store.state.bookings.find((b) => b.code === String(bookingCode).trim().toUpperCase());
    }
    const table = tableNumber
      ? store.state.tables.find((t) => t.number === String(tableNumber))
      : booking
      ? store.state.tables.find((t) => t.id === booking.tableId)
      : null;

    const visit = table ? store.state.visits.find((v) => v.tableId === table.id && v.status !== 'closed') : null;
    const hasAllergy = checked.items.some((i) => i.allergy && (i.allergy.allergens?.length || i.allergy.reaction));

    const order = {
      id: store.id('o'),
      visitId: visit ? visit.id : null,
      bookingId: booking ? booking.id : null,
      guestId: auth ? auth.guest.id : null,
      tableId: table ? table.id : null,
      tableNumber: table ? table.number : String(tableNumber || '—'),
      kind: 'dine_in',
      source: 'guest',
      author: auth ? auth.guest.name : 'Гость (приложение)',
      orderComment: store.sanitizeForAI(orderComment || '', 400),
      waiterAccepted: false, // Q-02: MUST be accepted by waiter before KDS!
      waiterAcceptedBy: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      allergyFlag: hasAllergy,
      allergyConfirmed: !hasAllergy,
      allergyConfirmedBy: null,
      allergyConfirmedAt: null,
      items: checked.items,
    };
    store.state.orders.unshift(order);

    // Outage mode: guest sees "sent", NOT "received" (C-16)
    const reqStatus = store.state.settings.outageMode ? 'sent' : 'received';
    const requestObj = {
      id: store.id('r'),
      orderId: order.id,
      visitId: visit ? visit.id : null,
      bookingId: booking ? booking.id : null,
      guestId: auth ? auth.guest.id : null,
      tableNumber: order.tableNumber,
      kind: 'dine_in',
      tags: Array.from(new Set(order.items.flatMap((i) => i.tags || []))),
      text: order.orderComment || order.items.map((i) => i.comment).filter(Boolean).join('; ') || 'Заказ из приложения гостя',
      hasAllergy,
      status: reqStatus,
      readBy: null,
      readAt: null,
      confirmedBy: null,
      confirmedAt: null,
      createdAt: new Date().toISOString(),
      source: 'guest',
    };
    store.state.requests.unshift(requestObj);
    store.audit({
      action: 'order.guest_submitted',
      entity: 'order',
      entityId: order.id,
      actor: order.author,
      actorId: auth?.guest.id || 'guest_anon',
      source: 'guest',
      details: { tableNumber: order.tableNumber, items: order.items.length, hasAllergy, outageMode: Boolean(store.state.settings.outageMode) },
    });
    store.broadcast('crm', 'order_updated', { id: order.id, tableNumber: order.tableNumber, hasAllergy });

    return sendJSON(res, 201, {
      order: publicOrderView(order),
      request: publicRequestView(requestObj),
      notice: store.state.settings.outageMode
        ? 'Связь с залом временно ограничена: запрос сохранён со статусом «Отправлено». При аллергии сообщите официанту лично.'
        : 'Заказ передан официанту. На кухню/бар/кальянную он попадёт после подтверждения официантом.',
    });
  }

  // GUEST REQUEST TRACKER (own orders/requests)
  const reqStatusMatch = pathname.match(/^\/api\/guest\/requests\/([^/]+)$/);
  if (method === 'GET' && reqStatusMatch) {
    const r = store.state.requests.find((x) => x.id === reqStatusMatch[1]);
    if (!r) return sendError(res, 404, 'Запрос не найден', 'NOT_FOUND');
    return sendJSON(res, 200, { request: publicRequestView(r) });
  }

  // HISTORY (G-12: only for logged-in guests, snapshotted data)
  if (method === 'GET' && pathname === '/api/guest/history') {
    const auth = getGuestSession(store, req);
    if (!auth) return sendError(res, 401, 'История доступна только с аккаунтом', 'UNAUTHORIZED');
    const visits = store.state.visits
      .filter((v) => v.guestId === auth.guest.id)
      .map((v) => {
        const orders = store.state.orders.filter((o) => o.visitId === v.id).map(publicOrderView);
        const review = store.state.reviews.find((r) => r.visitId === v.id && !r.deletedByGuest);
        const usedDepts = new Set(v.usedDepartments || []);
        for (const o of orders) {
          for (const it of o.items) if (!it.cancelled) usedDepts.add(it.department);
        }
        if (v.status === 'closed' || v.status === 'active' || v.status === 'billing') usedDepts.add('service');
        const total = orders.reduce((s, o) => s + o.total, 0);
        return {
          id: v.id,
          tableNumber: v.tableNumber,
          status: v.status,
          arrivedAt: v.arrivedAt,
          closedAt: v.closedAt,
          usedDepartments: Array.from(usedDepts),
          orders,
          total: Number(total.toFixed(2)),
          review: review ? {
            id: review.id,
            ratings: review.ratings,
            comment: review.comment,
            consentPublish: review.consentPublish,
            displayName: review.displayName,
            isAnonymous: review.isAnonymous,
            edited: review.edited,
            createdAt: review.createdAt,
            canEdit: (Date.now() - new Date(review.createdAt).getTime()) < (store.state.settings.reviewEditWindowMinutes || 1440) * 60000,
          } : null,
        };
      });
    const guestOrders = store.state.orders.filter((o) => o.guestId === auth.guest.id).map(publicOrderView);
    const guestRequests = store.state.requests.filter((r) => r.guestId === auth.guest.id).map(publicRequestView);
    return sendJSON(res, 200, { visits, orders: guestOrders, requests: guestRequests });
  }

  // REORDER PREVIEW (G-07 & G-12: NEVER auto-submits, NEVER substitutes unavailable items!)
  const reorderMatch = pathname.match(/^\/api\/guest\/orders\/([^/]+)\/reorder-preview$/);
  if (method === 'POST' && reorderMatch) {
    const auth = getGuestSession(store, req);
    if (!auth) return sendError(res, 401, 'Требуется вход', 'UNAUTHORIZED');
    const order = store.state.orders.find((o) => o.id === reorderMatch[1] && o.guestId === auth.guest.id);
    if (!order) return sendError(res, 404, 'Заказ не найден', 'NOT_FOUND');

    const available = [];
    const unavailable = [];
    for (const it of order.items) {
      if (it.cancelled) continue;
      const menuItem = store.state.menu.find((m) => m.id === it.menuId && m.active);
      if (!menuItem || menuItem.stopList) {
        unavailable.push({ name: it.name, reason: !menuItem ? 'Снято с меню' : 'В стоп-листе (временно недоступно)' });
      } else {
        available.push({
          menuId: menuItem.id,
          name: menuItem.name,
          price: menuItem.price,
          qty: it.qty,
          department: menuItem.department,
          image: menuItem.image,
          comment: it.comment,
          tags: it.tags || [],
        });
      }
    }
    return sendJSON(res, 200, {
      available,
      unavailable,
      requiresConfirmation: true,
      note: unavailable.length
        ? 'Некоторые позиции недоступны. Замена НЕ предлагается — в корзину перенесены только доступные позиции.'
        : 'Все позиции доступны и готовы к добавлению в корзину. Подтвердите оформление вручную.',
    });
  }

  // CREATE / EDIT / DELETE REVIEW (G-13, G-14, G-15: confirmed visit only, no photos, consent off by default)
  if (method === 'POST' && pathname === '/api/guest/reviews') {
    const auth = getGuestSession(store, req);
    if (!auth) return sendError(res, 401, 'Требуется вход для оценки визита', 'UNAUTHORIZED');
    const body = await readBody(req);
    if (body.photo || (Array.isArray(body.photos) && body.photos.length > 0)) {
      return sendError(res, 400, 'Фото в отзывах не поддерживаются в MVP', 'PHOTOS_NOT_ALLOWED');
    }
    const visit = store.state.visits.find((v) => v.id === body.visitId && v.guestId === auth.guest.id);
    if (!visit) {
      return sendError(res, 403, 'Оставить отзыв можно только после подтверждённого визита', 'VISIT_NOT_CONFIRMED');
    }
    if (store.state.reviews.some((r) => r.visitId === visit.id && !r.deletedByGuest)) {
      return sendError(res, 409, 'Отзыв по этому визиту уже оставлен (вы можете отредактировать его в пределах срока)', 'REVIEW_EXISTS');
    }

    // Only allow ratings for departments actually used
    const usedDepts = new Set(visit.usedDepartments || ['service']);
    const visitOrders = store.state.orders.filter((o) => o.visitId === visit.id);
    for (const o of visitOrders) for (const it of o.items) if (!it.cancelled) usedDepts.add(it.department);

    const ratings = {};
    for (const d of ['kitchen', 'bar', 'hookah', 'service']) {
      if (usedDepts.has(d) && body.ratings?.[d] != null) {
        const val = Number(body.ratings[d]);
        if (val >= 1 && val <= 5) ratings[d] = Math.round(val);
      }
    }
    if (Object.keys(ratings).length === 0) {
      return sendError(res, 400, 'Поставьте оценку хотя бы по одному использованному направлению', 'NO_RATINGS');
    }

    const review = {
      id: store.id('rev'),
      visitId: visit.id,
      guestId: auth.guest.id,
      shiftName: visit.shiftName || 'Вечер',
      ratings,
      comment: store.sanitizeForAI(body.comment || '', 800),
      consentPublish: Boolean(body.consentPublish === true), // OFF by default!
      isAnonymous: Boolean(body.isAnonymous),
      displayName: body.isAnonymous ? 'Гость' : String(body.displayName || auth.guest.name).trim().slice(0, 40),
      moderationStatus: 'published',
      hiddenReason: '',
      venueReply: null,
      venueReplyBy: null,
      venueReplyAt: null,
      edited: false,
      deletedByGuest: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.state.reviews.unshift(review);
    store.audit({ action: 'review.created', entity: 'review', entityId: review.id, actor: auth.guest.name, actorId: auth.guest.id, source: 'guest', details: { consentPublish: review.consentPublish } });
    return sendJSON(res, 201, { review });
  }

  const reviewMatch = pathname.match(/^\/api\/guest\/reviews\/([^/]+)$/);
  if (method === 'PATCH' && reviewMatch) {
    const auth = getGuestSession(store, req);
    if (!auth) return sendError(res, 401, 'Требуется вход', 'UNAUTHORIZED');
    const review = store.state.reviews.find((r) => r.id === reviewMatch[1] && r.guestId === auth.guest.id && !r.deletedByGuest);
    if (!review) return sendError(res, 404, 'Отзыв не найден', 'NOT_FOUND');
    const windowMs = (store.state.settings.reviewEditWindowMinutes || 1440) * 60000;
    if (Date.now() - new Date(review.createdAt).getTime() > windowMs) {
      return sendError(res, 400, 'Время редактирования отзыва истекло', 'EDIT_WINDOW_EXPIRED');
    }
    const body = await readBody(req);
    if (typeof body.comment === 'string') review.comment = store.sanitizeForAI(body.comment, 800);
    if (typeof body.consentPublish === 'boolean') review.consentPublish = body.consentPublish;
    if (typeof body.isAnonymous === 'boolean') review.isAnonymous = body.isAnonymous;
    if (typeof body.displayName === 'string') review.displayName = review.isAnonymous ? 'Гость' : body.displayName.trim().slice(0, 40);
    review.edited = true;
    review.updatedAt = new Date().toISOString();
    store.save();
    return sendJSON(res, 200, { review });
  }

  if (method === 'DELETE' && reviewMatch) {
    const auth = getGuestSession(store, req);
    if (!auth) return sendError(res, 401, 'Требуется вход', 'UNAUTHORIZED');
    const review = store.state.reviews.find((r) => r.id === reviewMatch[1] && r.guestId === auth.guest.id && !r.deletedByGuest);
    if (!review) return sendError(res, 404, 'Отзыв не найден', 'NOT_FOUND');
    // Keep anonymized ratings in analytics (G-14, AC #13)
    review.deletedByGuest = true;
    review.consentPublish = false;
    review.comment = '';
    review.displayName = 'Гость';
    review.isAnonymous = true;
    review.guestId = null;
    store.audit({ action: 'review.deleted_by_guest', entity: 'review', entityId: review.id, actor: auth.guest.name, actorId: auth.guest.id, source: 'guest', reason: 'Удалён автором; оценки оставлены обезличенно в аналитике' });
    return sendJSON(res, 200, { deleted: true });
  }

  // GOOGLE MAPS AI DRAFT (G-15: shown equally to ALL guests regardless of rating!)
  if (method === 'POST' && pathname === '/api/guest/ai/google-maps-draft') {
    const body = await readBody(req);
    const resDraft = draftGoogleMapsReview(store, {
      ratings: body.ratings || {},
      comment: body.comment || '',
    });
    return sendJSON(res, 200, resDraft);
  }

  return sendError(res, 404, 'Guest API endpoint not found', 'NOT_FOUND');
}

function validateAndSnapshotOrderItems(store, rawItems, { age18Confirmed = false } = {}) {
  const unavailable = [];
  const snapped = [];
  for (const row of rawItems) {
    const menuItem = store.state.menu.find((m) => m.id === row.menuId && m.active);
    if (!menuItem || menuItem.stopList) {
      unavailable.push({ menuId: row.menuId, name: menuItem ? menuItem.name : row.name || row.menuId, reason: 'В стоп-листе / недоступно' });
      continue;
    }
    if (menuItem.ageRestricted && store.state.settings.ageRestrictionEnabled && !age18Confirmed) {
      return { ok: false, status: 403, code: 'AGE_18_REQUIRED', message: `Позиция «${menuItem.name}» требует подтверждения возраста 18+` };
    }
    const qty = Math.max(1, Math.min(30, Math.round(Number(row.qty || 1))));
    const allergy = row.allergy && (row.allergy.allergens?.length || row.allergy.reaction)
      ? {
          allergens: Array.isArray(row.allergy.allergens) ? row.allergy.allergens.slice(0, 10) : [],
          reaction: store.sanitizeForAI(row.allergy.reaction || '', 240),
        }
      : null;

    snapped.push({
      lineId: store.id('l'),
      menuId: menuItem.id,
      name: menuItem.name,
      department: menuItem.department,
      unitPrice: Number(menuItem.price), // Snapshot price!
      qty,
      snapshotAllergens: [...(menuItem.allergens || [])],
      comment: store.sanitizeForAI(row.comment || '', 300),
      tags: Array.isArray(row.tags) ? row.tags.slice(0, 8).map((t) => store.sanitizeForAI(t, 40)) : [],
      allergy,
      status: 'accepted',
      cancelled: false,
      cancelReason: '',
      hookah: menuItem.department === 'hookah'
        ? {
            flavor: store.sanitizeForAI(row.hookah?.flavor || store.state.hookahFlavors[0] || 'Классический', 80),
            strength: store.sanitizeForAI(row.hookah?.strength || 'Средний (5/10)', 40),
            serveTime: store.sanitizeForAI(row.hookah?.serveTime || 'Сразу', 40),
            needsCoals: false,
          }
        : null,
    });
  }
  if (unavailable.length > 0) {
    return {
      ok: false,
      status: 409,
      code: 'STOP_LIST_CONFLICT',
      message: 'Некоторые позиции попали в стоп-лист. Уберите их перед отправкой заказа.',
      unavailable,
    };
  }
  return { ok: true, items: snapped };
}

module.exports = { handleGuestRoute, validateAndSnapshotOrderItems };
