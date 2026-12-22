const crypto = require('crypto');
const { hashPassword, verifyPassword, getShiftName } = require('./seed-data');
const {
  sendJSON,
  sendError,
  readBody,
  getBearerToken,
  getClientIp,
  buildSessionCookie,
  buildClearSessionCookie,
  createRateLimiter,
  isSafeExternalHttpsUrl,
} = require('./http-utils');
const crmLoginLimiter = createRateLimiter(12, 60000);
const crmPinLimiter = createRateLimiter(8, 60000);
const { createPOSAdapter } = require('./pos-adapter');
const { searchDocumentsWithACL, aggregateReviewInsights } = require('./ai-assistant');
const { validateAndSnapshotOrderItems } = require('./routes-guest');
const { buildAnalyticsPayload } = require('./analytics-engine');
const { applyDemoMonth, clearDemoMonth } = require('./seed-demo-month');
const { DEFAULT_FLOOR_ZONES, INITIAL_TABLES } = require('./seed-data');
const { validateAttachments } = require('./chat-attachments');
const { callBMGAI, detectProvider, defaultModelFor, maskApiKey } = require('./bmg-ai-chat');
const { buildSafeCSV, addDaysStr, getBusinessDate, getLocalParts, parseHHMM, toQepik, fromQepik } = require('./money-time');

const posAdapter = createPOSAdapter();

function makeToken() {
  return crypto.randomBytes(24).toString('hex');
}

function getStaffSession(store, req) {
  const token = getBearerToken(req);
  if (!token) return null;
  const s = store.sessions.get(token);
  if (!s || s.type !== 'staff') return null;
  const timeoutMs = (store.state.settings.sessionTimeoutMinutes || 60) * 60000;
  if (Date.now() - s.lastSeenAt > timeoutMs) {
    store.sessions.delete(token);
    return null;
  }
  const staff = store.state.staff.find((u) => u.id === s.userId && u.active);
  if (!staff) {
    store.sessions.delete(token);
    return null;
  }
  s.lastSeenAt = Date.now();
  return { token, session: s, staff, perms: store.getStaffPermissions(staff) };
}

function requirePerm(res, auth, perm) {
  if (!auth) {
    sendError(res, 401, 'Требуется авторизация сотрудника', 'UNAUTHORIZED');
    return false;
  }
  if (!auth.session.twoFactorVerified) {
    sendError(res, 403, 'Требуется подтверждение 2FA', 'TWO_FACTOR_REQUIRED');
    return false;
  }
  if (perm && !auth.perms.has(perm)) {
    sendError(res, 403, `Недостаточно прав (${perm})`, 'FORBIDDEN');
    return false;
  }
  return true;
}

const ROLE_LEVEL = {
  owner: 100,
  director: 90,
  sysadmin: 85,
  manager: 80,
  floor_admin: 70,
  accountant: 65,
  chef: 55,
  cashier: 45,
  hostess: 40,
  waiter: 40,
  bartender: 40,
  hookah_master: 40,
  warehouse: 35,
  marketer: 35,
};

function getStaffLevel(staff) {
  let max = 10;
  for (const r of staff?.roles || []) {
    if ((ROLE_LEVEL[r] || 10) > max) max = ROLE_LEVEL[r] || 10;
  }
  return max;
}

function roleLabelRu(store, roleId) {
  const found = (store.state.roles || []).find((r) => r.id === roleId);
  return found ? found.name : roleId;
}

function computeShiftStatsForStaff(store, staffId) {
  const tz = store.state.settings.timezone || 'Asia/Baku';
  const bizStart = store.state.settings.businessDayStart || '06:00';
  const todayBiz = getBusinessDate(new Date(), tz, bizStart);
  const curMonth = todayBiz.slice(0, 7); // YYYY-MM
  const lateTol = Number(store.state.settings.lateToleranceMinutes || 5);
  const logs = (store.state.timeLogs || []).filter((tl) => tl.staffId === staffId);

  let totalShifts = 0;
  let shiftsThisMonth = 0;
  let demoShiftsCount = 0;
  let totalMin = 0;
  let monthMin = 0;
  let lateCount = 0;
  let onShiftNow = false;
  let activeClockIn = null;

  for (const tl of logs) {
    totalShifts += 1;
    if (tl.isDemo) demoShiftsCount += 1;
    const isThisMonth = String(tl.businessDate || '').startsWith(curMonth);
    if (isThisMonth) shiftsThisMonth += 1;
    if (!tl.clockOut) {
      onShiftNow = true;
      activeClockIn = tl.clockIn;
    } else {
      const gross = Math.max(0, (new Date(tl.clockOut).getTime() - new Date(tl.clockIn).getTime()) / 60000);
      const unpaidBrk = (tl.breaks || []).reduce((s, b) => (!b.end || b.paid ? s : s + Math.max(0, (new Date(b.end).getTime() - new Date(b.start).getTime()) / 60000)), 0);
      const worked = Math.max(0, gross - unpaidBrk);
      totalMin += worked;
      if (isThisMonth) monthMin += worked;
    }
    if (Number(tl.lateMinutes || 0) > lateTol) lateCount += 1;
  }

  const upcomingPlanned = (store.state.schedules || []).filter(
    (sc) => sc.staffId === staffId && sc.type === 'work' && sc.status === 'published' && sc.date >= todayBiz,
  ).length;

  const recentLogs = logs
    .slice()
    .sort((a, b) => String(b.clockIn || '').localeCompare(String(a.clockIn || '')))
    .slice(0, 8)
    .map((tl) => {
      let durHours = null;
      if (tl.clockOut) {
        const gross = Math.max(0, (new Date(tl.clockOut).getTime() - new Date(tl.clockIn).getTime()) / 60000);
        const unpaidBrk = (tl.breaks || []).reduce((s, b) => (!b.end || b.paid ? s : s + Math.max(0, (new Date(b.end).getTime() - new Date(b.start).getTime()) / 60000)), 0);
        durHours = Number((Math.max(0, gross - unpaidBrk) / 60).toFixed(1));
      }
      return {
        id: tl.id,
        businessDate: tl.businessDate,
        clockIn: tl.clockIn,
        clockOut: tl.clockOut,
        durHours,
        lateMinutes: Number(tl.lateMinutes || 0),
        isDemo: Boolean(tl.isDemo),
      };
    });

  return {
    totalShifts,
    shiftsThisMonth,
    demoShiftsCount,
    totalHours: Number((totalMin / 60).toFixed(1)),
    hoursThisMonth: Number((monthMin / 60).toFixed(1)),
    lateCount,
    onShiftNow,
    activeClockIn,
    upcomingPlanned,
    recentLogs,
  };
}

// Strict hierarchy-based projection of a staff profile
function buildStaffProfileView(target, viewerStaff, viewerPerms, store) {
  const isSelf = target.id === viewerStaff.id;
  const viewerLevel = getStaffLevel(viewerStaff);
  const targetLevel = getStaffLevel(target);
  const isHrAdmin = viewerPerms.has('staff.manage') || viewerPerms.has('roles.manage');
  const canViewFull = isSelf || viewerLevel > targetLevel || (isHrAdmin && viewerLevel >= targetLevel);
  const canEdit = isSelf || (isHrAdmin && viewerLevel > targetLevel);
  const stats = computeShiftStatsForStaff(store, target.id);

  const base = {
    id: target.id,
    username: target.username,
    name: target.name,
    firstName: target.firstName || '',
    lastName: target.lastName || '',
    photo: target.photo || '',
    department: target.department || '',
    roles: target.roles || [],
    roleLabels: (target.roles || []).map((r) => roleLabelRu(store, r)),
    rankLevel: targetLevel,
    active: Boolean(target.active),
    hireDate: target.hireDate || '',
    onShiftNow: stats.onShiftNow,
    activeClockIn: stats.activeClockIn,
    isSelf,
    accessLevel: canViewFull ? 'full' : 'basic',
    canEdit,
    shiftsPreview: {
      totalShifts: stats.totalShifts,
      shiftsThisMonth: stats.shiftsThisMonth,
    },
  };

  if (canViewFull) {
    return {
      ...base,
      age: target.age ?? null,
      phone: target.phone || '',
      email: target.email || '',
      bio: target.bio || '',
      emergencyContact: target.emergencyContact || '',
      shiftStats: stats,
    };
  }
  return {
    ...base,
    age: null,
    phone: '',
    email: '',
    bio: '',
    emergencyContact: '',
    shiftStats: null,
  };
}

function validateProfileFields(body, { isManagerEdit = false } = {}) {
  const patch = {};
  if (typeof body.firstName === 'string') patch.firstName = body.firstName.trim().slice(0, 50);
  if (typeof body.lastName === 'string') patch.lastName = body.lastName.trim().slice(0, 50);
  if (body.age !== undefined) {
    if (body.age === '' || body.age === null) patch.age = null;
    else {
      const a = Number(body.age);
      if (!Number.isFinite(a) || a < 16 || a > 90) return { error: 'Возраст должен быть от 16 до 90 лет' };
      patch.age = Math.round(a);
    }
  }
  if (typeof body.phone === 'string') patch.phone = body.phone.trim().slice(0, 32);
  if (typeof body.email === 'string') patch.email = body.email.trim().slice(0, 90);
  if (typeof body.bio === 'string') patch.bio = body.bio.trim().slice(0, 300);
  if (typeof body.emergencyContact === 'string') patch.emergencyContact = body.emergencyContact.trim().slice(0, 64);
  if (typeof body.photo === 'string') {
    const ph = body.photo.trim();
    if (!ph) patch.photo = '';
    else if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(ph)) {
      return { error: 'Фото должно быть изображением (JPG, PNG или WebP)' };
    } else if (ph.length > 650000) {
      return { error: 'Размер фото слишком большой (макс. ~450 КБ)' };
    } else {
      patch.photo = ph;
    }
  }
  if (isManagerEdit) {
    if (typeof body.department === 'string' && body.department.trim()) patch.department = body.department.trim().slice(0, 60);
    if (typeof body.hireDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.hireDate)) patch.hireDate = body.hireDate;
  }
  return { patch };
}

function safeStaff(staff, store) {
  return {
    id: staff.id,
    username: staff.username,
    name: staff.name,
    firstName: staff.firstName || '',
    lastName: staff.lastName || '',
    age: staff.age ?? null,
    phone: staff.phone || '',
    email: staff.email || '',
    bio: staff.bio || '',
    photo: staff.photo || '',
    hireDate: staff.hireDate || '',
    department: staff.department,
    roles: staff.roles,
    rankLevel: getStaffLevel(staff),
    active: staff.active,
    permissions: Array.from(store.getStaffPermissions(staff)),
    requires2FA: store.staffRequires2FA(staff),
  };
}

async function handleCrmRoute(store, req, res, pathname, query, limiter) {
  const method = req.method;
  const ip = getClientIp(req);
  const ipKey = 'crm:' + ip;
  if (!limiter(ipKey)) return sendError(res, 429, 'Слишком много запросов', 'RATE_LIMITED');

  // LOGIN (username + password, no 2FA — protected by strict brute-force rate limit & HttpOnly cookie)
  if (method === 'POST' && pathname === '/api/crm/auth/login') {
    const body = await readBody(req);
    const uname = String(body.username || '').trim().toLowerCase();
    if (!crmLoginLimiter(`login:${ip}:${uname}`)) {
      return sendError(res, 429, 'Слишком много попыток входа. Подождите минуту.', 'AUTH_RATE_LIMITED');
    }
    const staff = store.state.staff.find((u) => u.username === uname);
    if (!staff || !staff.active || !verifyPassword(String(body.password || ''), staff.passwordHash)) {
      store.audit({ action: 'staff.login_failed', entity: 'staff', entityId: uname || 'unknown', actor: uname || 'unknown', source: 'staff', details: { ip } });
      return sendError(res, 401, 'Неверный логин, пароль или аккаунт отключён', 'INVALID_CREDENTIALS');
    }
    const token = makeToken();
    store.sessions.set(token, {
      type: 'staff',
      userId: staff.id,
      twoFactorVerified: true,
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
    store.audit({ action: 'staff.login', entity: 'staff', entityId: staff.id, actor: staff.name, actorId: staff.id, source: 'staff' });
    return sendJSON(res, 200, { token, requires2FA: false, staff: safeStaff(staff, store) }, { 'Set-Cookie': buildSessionCookie(token, req) });
  }

  // PIN SWITCH for shared kitchen/bar/hookah terminals (strict rate limit, no 2FA)
  if (method === 'POST' && pathname === '/api/crm/auth/pin-switch') {
    if (!crmPinLimiter(`pin:${ip}`)) {
      return sendError(res, 429, 'Слишком много попыток PIN. Подождите минуту.', 'PIN_RATE_LIMITED');
    }
    const body = await readBody(req);
    const pin = String(body.pin || '').trim();
    if (!pin || pin.length < 4) return sendError(res, 401, 'Неверный PIN', 'INVALID_PIN');
    const pinBuf = Buffer.from(pin);
    const staff = store.state.staff.find((u) => {
      if (!u.active || !u.pin) return false;
      const uBuf = Buffer.from(String(u.pin));
      return uBuf.length === pinBuf.length && crypto.timingSafeEqual(uBuf, pinBuf);
    });
    if (!staff) return sendError(res, 401, 'Неверный PIN', 'INVALID_PIN');
    const token = makeToken();
    store.sessions.set(token, {
      type: 'staff',
      userId: staff.id,
      twoFactorVerified: true,
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
    store.audit({ action: 'staff.pin_switch', entity: 'staff', entityId: staff.id, actor: staff.name, actorId: staff.id, source: 'staff' });
    return sendJSON(res, 200, { token, requires2FA: false, staff: safeStaff(staff, store) }, { 'Set-Cookie': buildSessionCookie(token, req) });
  }

  if (method === 'POST' && pathname === '/api/crm/auth/logout') {
    const tok = getBearerToken(req);
    if (tok) store.sessions.delete(tok);
    return sendJSON(res, 200, { ok: true }, { 'Set-Cookie': buildClearSessionCookie(req) });
  }

  // ME / BOOTSTRAP
  if (method === 'GET' && pathname === '/api/crm/me') {
    const auth = getStaffSession(store, req);
    if (!auth) return sendError(res, 401, 'Требуется вход', 'UNAUTHORIZED');
    return sendJSON(res, 200, {
      staff: safeStaff(auth.staff, store),
      requires2FA: false,
      settings: store.state.settings,
      allergens: store.state.allergens,
      quickTags: store.state.quickTags,
      hookahFlavors: store.state.hookahFlavors,
      hookahStrengths: store.state.hookahStrengths,
      categories: store.state.categories,
    });
  }

  // All subsequent CRM routes require authenticated staff!
  const auth = getStaffSession(store, req);
  if (!auth) return sendError(res, 401, 'Требуется авторизация сотрудника', 'UNAUTHORIZED');

  // REAL-TIME SSE STREAM FOR CRM (orders, tables, bookings, stop-list, chats, DMs)
  if (method === 'GET' && pathname === '/api/crm/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.write(`event: connected\ndata: {"ok":true}\n\n`);
    const unsub = store.subscribeSSE({ res, scope: 'crm', userId: auth.staff.id, permissions: auth.perms });
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { clearInterval(ping); unsub(); } }, 25000);
    req.on('close', () => { clearInterval(ping); unsub(); });
    return;
  }

  // UNIFIED REAL-DATA ANALYTICS v2.1 (Zero fabricated numbers, integer qepik, Asia/Baku business day!)
  // Supports periods: today | yesterday | 7d (week) | 30d (month) | this_month | prev_month | quarter | year | custom
  if (method === 'GET' && (pathname === '/api/crm/analytics' || pathname === '/api/crm/analytics/v2')) {
    if (!auth.perms.has('analytics.view') && !auth.perms.has('dashboard.view')) {
      return sendError(res, 403, 'Недостаточно прав для просмотра аналитики (analytics.view)', 'FORBIDDEN');
    }
    const payload = buildAnalyticsPayload(store, {
      period: query.get('period') || '7d',
      from: query.get('from'),
      to: query.get('to'),
      dept: query.get('dept') || 'all',
      shift: query.get('shift') || 'all',
      staffId: query.get('staffId') || 'all',
      tab: query.get('tab') || 'overview',
    });
    if (payload.error) return sendError(res, payload.status || 400, payload.error, 'INVALID_PERIOD');

    // Enforce department scoping for Chef (only kitchen analytics if not owner/director/manager)
    const isLeadership = auth.perms.has('finance.view') || auth.perms.has('roles.manage');
    const canSeeFinance = auth.perms.has('finance.view');
    if (!canSeeFinance) {
      payload.cashShifts = [];
      payload.charts.payments = [];
      payload.restrictedFinance = true;
    }
    if (!isLeadership && auth.perms.has('kds.kitchen') && !auth.perms.has('floor.manage')) {
      payload.scopedDepartment = 'kitchen';
    }
    // Include compact staff & table lists for filter selectors and legacy compatibility
    payload.filterOptions = {
      shifts: ['Утро', 'День', 'Вечер'],
      staff: (store.state.staff || []).filter((u) => u.active).map((u) => ({ id: u.id, name: u.name })),
    };
    payload.tablePerformance = (store.state.tables || []).map((t) => {
      const tOrders = (store.state.orders || []).filter((o) => o.tableNumber === t.number);
      const tRevQ = tOrders.reduce((s, o) => s + o.items.filter((i) => !i.cancelled).reduce((x, i) => x + toQepik(i.unitPrice) * Math.round(Number(i.qty || 1)), 0), 0);
      const tBookings = (store.state.bookings || []).filter((b) => b.tableId === t.id).length;
      return { id: t.id, number: t.number, zone: t.zone, capacity: t.capacity, status: t.status, ordersCount: tOrders.length, bookingsCount: tBookings, revenue: fromQepik(tRevQ) };
    }).sort((a, b) => b.revenue - a.revenue || b.bookingsCount - a.bookingsCount);

    return sendJSON(res, 200, payload);
  }

  // DEMO ~30-DAY SAMPLE ANALYTICS MANAGEMENT (honest explicit toggle!)
  if (method === 'POST' && pathname === '/api/crm/analytics/seed-demo') {
    if (!auth.perms.has('settings.manage') && !auth.perms.has('roles.manage')) {
      return sendError(res, 403, 'Недостаточно прав', 'FORBIDDEN');
    }
    const counts = applyDemoMonth(store);
    store.audit({ action: 'analytics.demo_seeded', entity: 'analytics', entityId: 'demo-30d', actor: auth.staff.name, actorId: auth.staff.id, details: counts });
    return sendJSON(res, 200, { ok: true, counts });
  }

  if (method === 'POST' && pathname === '/api/crm/analytics/clear-demo') {
    if (!auth.perms.has('settings.manage') && !auth.perms.has('roles.manage')) {
      return sendError(res, 403, 'Недостаточно прав', 'FORBIDDEN');
    }
    clearDemoMonth(store, { markCleared: true });
    store.audit({ action: 'analytics.demo_cleared', entity: 'analytics', entityId: 'demo-30d', actor: auth.staff.name, actorId: auth.staff.id });
    return sendJSON(res, 200, { ok: true });
  }

  // SAFE CSV EXPORT (UTF-8 BOM + anti-formula protection + audit log — Section 10)
  if (method === 'GET' && pathname === '/api/crm/analytics/export') {
    if (!auth.perms.has('analytics.view') && !auth.perms.has('finance.export')) {
      return sendError(res, 403, 'Недостаточно прав для экспорта отчёта', 'FORBIDDEN');
    }
    const payload = buildAnalyticsPayload(store, {
      period: query.get('period') || '7d',
      from: query.get('from'),
      to: query.get('to'),
      dept: query.get('dept') || 'all',
      shift: query.get('shift') || 'all',
      staffId: query.get('staffId') || 'all',
    });
    if (payload.error) return sendError(res, 400, payload.error, 'INVALID_PERIOD');

    const headers = ['Заведение', 'Период', 'Дата', 'Выручка (AZN)', 'Кухня (AZN)', 'Бар (AZN)', 'Кальян (AZN)', 'Скидки (AZN)', 'Возвраты (AZN)', 'Заказы', 'Ср. чек (AZN)'];
    const rows = payload.charts.revenueByDay.map((d) => [
      store.state.settings.venueName || 'Be My Guest',
      payload.range.label,
      d.date,
      d.revenue.toFixed(2),
      d.kitchen.toFixed(2),
      d.bar.toFixed(2),
      d.hookah.toFixed(2),
      d.discounts.toFixed(2),
      d.refunds.toFixed(2),
      d.orders,
      d.avgCheck.toFixed(2),
    ]);
    const csv = buildSafeCSV(headers, rows);
    store.audit({ action: 'analytics.exported_csv', entity: 'analytics', entityId: payload.range.period, actor: auth.staff.name, actorId: auth.staff.id, details: { rows: rows.length, range: payload.range.label } });
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="bmg-analytics-${payload.range.period}.csv"`,
      'Cache-Control': 'no-store',
    });
    res.end(csv);
    return;
  }

  // SHIFT SCHEDULE CALENDAR & TIME & ATTENDANCE (Section 6.1–6.4 + User Bonus Request)
  if (method === 'GET' && pathname === '/api/crm/shifts/calendar') {
    if (!auth.perms.has('shift.view') && !auth.perms.has('shifts.manage') && !auth.perms.has('analytics.view')) {
      return sendError(res, 403, 'Недостаточно прав для просмотра календаря смен', 'FORBIDDEN');
    }
    const view = query.get('view') === 'month' ? 'month' : 'week';
    const tz = store.state.settings.timezone || 'Asia/Baku';
    const bizStart = store.state.settings.businessDayStart || '06:00';
    const anchor = query.get('date') || getBusinessDate(new Date(), tz, bizStart);
    const [y, m] = anchor.split('-').map(Number);

    let start, end;
    if (view === 'month') {
      const dim = new Date(Date.UTC(y, m, 0, 12, 0, 0)).getUTCDate();
      start = `${y}-${String(m).padStart(2, '0')}-01`;
      end = `${y}-${String(m).padStart(2, '0')}-${String(dim).padStart(2, '0')}`;
    } else {
      const wd = new Date(anchor + 'T12:00:00Z').getUTCDay();
      const offsetMon = wd === 0 ? -6 : 1 - wd;
      start = addDaysStr(anchor, offsetMon);
      end = addDaysStr(start, 6);
    }

    const canManage = auth.perms.has('shifts.manage');
    const schedules = (store.state.schedules || [])
      .filter((sc) => sc.date >= start && sc.date <= end)
      .filter((sc) => canManage || sc.status === 'published' || sc.staffId === auth.staff.id);
    const timeLogs = (store.state.timeLogs || []).filter((tl) => tl.businessDate >= start && tl.businessDate <= end);
    const lateTol = Number(store.state.settings.lateToleranceMinutes || 5);

    // Compute plan vs fact hours per staff
    const staffSummary = (store.state.staff || []).filter((u) => u.active).map((u) => {
      let planMin = 0;
      let factMin = 0;
      let lateCount = 0;
      for (const sc of schedules.filter((x) => x.staffId === u.id && x.type === 'work')) {
        const sM = parseHHMM(sc.start, 720);
        const eM = parseHHMM(sc.end, 1320);
        const dur = eM > sM ? eM - sM : (1440 - sM + eM); // overnight shift!
        planMin += dur;
      }
      for (const tl of timeLogs.filter((x) => x.staffId === u.id && x.clockOut)) {
        const gross = (new Date(tl.clockOut).getTime() - new Date(tl.clockIn).getTime()) / 60000;
        const brk = (tl.breaks || []).reduce((s, b) => (!b.end || b.paid ? s : s + Math.max(0, (new Date(b.end).getTime() - new Date(b.start).getTime()) / 60000)), 0);
        factMin += Math.max(0, gross - brk);
        if (tl.lateMinutes && tl.lateMinutes > lateTol) lateCount += 1;
      }
      return {
        staffId: u.id,
        name: u.name,
        role: u.roles[0] || '',
        planHours: Number((planMin / 60).toFixed(1)),
        factHours: Number((factMin / 60).toFixed(1)),
        lateCount,
      };
    });

    const myActiveLog = (store.state.timeLogs || []).find((tl) => tl.staffId === auth.staff.id && !tl.clockOut) || null;
    const nowOnShift = (store.state.timeLogs || []).filter((tl) => !tl.clockOut).map((tl) => ({
      id: tl.id,
      staffId: tl.staffId,
      staffName: tl.staffName,
      clockIn: tl.clockIn,
      onBreak: Boolean((tl.breaks || []).some((b) => !b.end)),
    }));

    return sendJSON(res, 200, {
      view,
      anchor,
      start,
      end,
      canManage,
      schedules,
      timeLogs,
      staffSummary,
      myActiveLog,
      nowOnShift,
      staffList: (store.state.staff || []).filter((u) => u.active).map((u) => ({ id: u.id, name: u.name, role: u.roles[0] || '' })),
      lateToleranceMinutes: lateTol,
    });
  }

  if (method === 'POST' && pathname === '/api/crm/shifts/schedule') {
    if (!requirePerm(res, auth, 'shifts.manage')) return;
    const body = await readBody(req);
    const staff = (store.state.staff || []).find((u) => u.id === body.staffId);
    if (!staff) return sendError(res, 404, 'Сотрудник не найден', 'NOT_FOUND');
    const date = String(body.date || '');
    const start = String(body.start || '12:00');
    const end = String(body.end || '22:00');
    const type = ['work', 'off', 'vacation', 'sick'].includes(body.type) ? body.type : 'work';

    // Prevent overlapping shifts for same employee on same date
    if (type === 'work') {
      const clash = (store.state.schedules || []).find((sc) => sc.staffId === staff.id && sc.date === date && sc.type === 'work');
      if (clash) return sendError(res, 409, `У ${staff.name} уже есть смена на ${date} (${clash.start}–${clash.end})`, 'SHIFT_OVERLAP');
    }
    store.state.schedules = store.state.schedules || [];
    const sc = {
      id: store.id('sch'),
      staffId: staff.id,
      staffName: staff.name,
      role: staff.roles[0] || '',
      date,
      start,
      end,
      type,
      status: body.status === 'published' ? 'published' : 'draft',
      note: String(body.note || '').slice(0, 160),
    };
    store.state.schedules.push(sc);
    store.audit({ action: 'shift.schedule_created', entity: 'schedule', entityId: sc.id, actor: auth.staff.name, actorId: auth.staff.id, details: { staff: staff.name, date, start, end, type } });
    return sendJSON(res, 201, { schedule: sc });
  }

  const schMatch = pathname.match(/^\/api\/crm\/shifts\/schedule\/([^/]+)$/);
  if (schMatch && method === 'PATCH') {
    if (!requirePerm(res, auth, 'shifts.manage')) return;
    const sc = (store.state.schedules || []).find((x) => x.id === schMatch[1]);
    if (!sc) return sendError(res, 404, 'Смена не найдена', 'NOT_FOUND');
    const body = await readBody(req);
    if (body.status === 'published' || body.status === 'draft') sc.status = body.status;
    if (typeof body.start === 'string') sc.start = body.start;
    if (typeof body.end === 'string') sc.end = body.end;
    if (typeof body.note === 'string') sc.note = body.note.slice(0, 160);
    store.audit({ action: 'shift.schedule_updated', entity: 'schedule', entityId: sc.id, actor: auth.staff.name, actorId: auth.staff.id });
    return sendJSON(res, 200, { schedule: sc });
  }

  if (schMatch && method === 'DELETE') {
    if (!requirePerm(res, auth, 'shifts.manage')) return;
    store.state.schedules = (store.state.schedules || []).filter((x) => x.id !== schMatch[1]);
    store.audit({ action: 'shift.schedule_deleted', entity: 'schedule', entityId: schMatch[1], actor: auth.staff.name, actorId: auth.staff.id });
    return sendJSON(res, 200, { ok: true });
  }

  if (method === 'POST' && pathname === '/api/crm/shifts/copy-week') {
    if (!requirePerm(res, auth, 'shifts.manage')) return;
    const body = await readBody(req);
    const targetStart = String(body.targetStart || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetStart)) return sendError(res, 400, 'Укажите targetStart', 'INVALID_DATE');
    const srcStart = addDaysStr(targetStart, -7);
    const srcEnd = addDaysStr(srcStart, 6);
    const srcShifts = (store.state.schedules || []).filter((sc) => sc.date >= srcStart && sc.date <= srcEnd);
    let copied = 0;
    for (const s of srcShifts) {
      const nextDate = addDaysStr(s.date, 7);
      const exists = (store.state.schedules || []).some((x) => x.staffId === s.staffId && x.date === nextDate && x.type === s.type);
      if (exists) continue;
      store.state.schedules.push({ ...s, id: store.id('sch'), date: nextDate, status: 'draft' });
      copied += 1;
    }
    store.audit({ action: 'shift.week_copied', entity: 'schedule', entityId: targetStart, actor: auth.staff.name, actorId: auth.staff.id, details: { copied } });
    return sendJSON(res, 200, { copied });
  }

  // T&A Clock-in (idempotent: cannot open second shift without closing first!)
  if (method === 'POST' && pathname === '/api/crm/shifts/clock-in') {
    store.state.timeLogs = store.state.timeLogs || [];
    const existing = store.state.timeLogs.find((tl) => tl.staffId === auth.staff.id && !tl.clockOut);
    if (existing) {
      return sendJSON(res, 200, { idempotent: true, timeLog: existing, message: 'Смена уже открыта (повторное нажатие проигнорировано)' });
    }
    const tz = store.state.settings.timezone || 'Asia/Baku';
    const bizStart = store.state.settings.businessDayStart || '06:00';
    const nowIso = new Date().toISOString();
    const bizDate = getBusinessDate(nowIso, tz, bizStart);
    const planned = (store.state.schedules || []).find((sc) => sc.staffId === auth.staff.id && sc.date === bizDate && sc.type === 'work');
    let lateMinutes = 0;
    if (planned) {
      const pStart = parseHHMM(planned.start, 720);
      const nowParts = getLocalParts(nowIso, tz);
      const nowMin = nowParts ? nowParts.dayMinutes : 0;
      if (nowMin > pStart) lateMinutes = nowMin - pStart;
    }
    const log = {
      id: store.id('tl'),
      staffId: auth.staff.id,
      staffName: auth.staff.name,
      businessDate: bizDate,
      clockIn: nowIso,
      clockOut: null,
      breaks: [],
      lateMinutes,
      status: 'active',
      offlineMarked: false,
      history: [],
    };
    store.state.timeLogs.unshift(log);
    store.audit({ action: 'time.clock_in', entity: 'time_log', entityId: log.id, actor: auth.staff.name, actorId: auth.staff.id, details: { bizDate, lateMinutes } });
    return sendJSON(res, 201, { timeLog: log });
  }

  if (method === 'POST' && pathname === '/api/crm/shifts/clock-out') {
    const existing = (store.state.timeLogs || []).find((tl) => tl.staffId === auth.staff.id && !tl.clockOut);
    if (!existing) return sendError(res, 400, 'Нет открытой смены', 'NO_ACTIVE_SHIFT');
    // Close any open break
    for (const b of existing.breaks || []) if (!b.end) b.end = new Date().toISOString();
    existing.clockOut = new Date().toISOString();
    existing.status = 'closed';
    store.audit({ action: 'time.clock_out', entity: 'time_log', entityId: existing.id, actor: auth.staff.name, actorId: auth.staff.id });
    return sendJSON(res, 200, { timeLog: existing });
  }

  if (method === 'POST' && pathname === '/api/crm/shifts/break') {
    const existing = (store.state.timeLogs || []).find((tl) => tl.staffId === auth.staff.id && !tl.clockOut);
    if (!existing) return sendError(res, 400, 'Сначала начните смену', 'NO_ACTIVE_SHIFT');
    existing.breaks = existing.breaks || [];
    const openBreak = existing.breaks.find((b) => !b.end);
    if (openBreak) {
      openBreak.end = new Date().toISOString();
    } else {
      existing.breaks.push({ start: new Date().toISOString(), end: null, paid: false });
    }
    store.save();
    return sendJSON(res, 200, { timeLog: existing });
  }

  const tlEditMatch = pathname.match(/^\/api\/crm\/shifts\/time-log\/([^/]+)$/);
  if (tlEditMatch && method === 'PATCH') {
    if (!requirePerm(res, auth, 'shifts.manage')) return;
    const tl = (store.state.timeLogs || []).find((x) => x.id === tlEditMatch[1]);
    if (!tl) return sendError(res, 404, 'Отметка не найдена', 'NOT_FOUND');
    if (tl.staffId === auth.staff.id) {
      return sendError(res, 403, 'Нельзя исправлять собственные отметки времени', 'SELF_EDIT_FORBIDDEN');
    }
    const body = await readBody(req);
    const reason = String(body.reason || '').trim();
    if (reason.length < 3) return sendError(res, 400, 'Обязательно укажите причину ручного исправления', 'REASON_REQUIRED');
    tl.history = tl.history || [];
    tl.history.push({ at: new Date().toISOString(), by: auth.staff.name, prevClockIn: tl.clockIn, prevClockOut: tl.clockOut, reason });
    if (body.clockIn) tl.clockIn = body.clockIn;
    if (body.clockOut) { tl.clockOut = body.clockOut; tl.status = 'closed'; }
    store.recordAntiFraud({ action: 'time.manual_edit', entity: 'time_log', entityId: tl.id, actor: auth.staff.name, actorId: auth.staff.id, reason });
    store.audit({ action: 'time.manual_edit', entity: 'time_log', entityId: tl.id, actor: auth.staff.name, actorId: auth.staff.id, reason });
    return sendJSON(res, 200, { timeLog: tl });
  }

  // ANALYTICS DRILL-DOWN: Every chart opens its exact underlying real database records (zero fabricated data!)
  if (method === 'GET' && pathname === '/api/crm/analytics/drilldown') {
    if (!auth.perms.has('analytics.view') && !auth.perms.has('dashboard.view')) {
      return sendError(res, 403, 'Недостаточно прав для детализации аналитики', 'FORBIDDEN');
    }
    const type = String(query.get('type') || 'day'); // day | department | dish | hour | heatmap | funnel | rating | table | avg_check
    const value = String(query.get('value') || '');
    const extra = String(query.get('extra') || '');
    const tz = store.state.settings.timezone || 'Asia/Baku';
    const bizStart = store.state.settings.businessDayStart || '06:00';
    const todayStr = getBusinessDate(new Date(), tz, bizStart);
    const curSym = store.state.settings.currency || '₼';
    const maskP = (p) => (auth.perms.has('pii.view') ? p : store.maskPhone(p));

    const orderSummary = (o) => ({
      id: o.id,
      tableNumber: o.tableNumber,
      kind: o.kind,
      source: o.source,
      createdAt: o.createdAt,
      allergyFlag: Boolean(o.allergyFlag),
      allergyConfirmed: Boolean(o.allergyConfirmed),
      waiterAccepted: Boolean(o.waiterAccepted),
      total: Number((o.items || []).filter((i) => !i.cancelled).reduce((s, i) => s + Number(i.unitPrice || 0) * Number(i.qty || 1), 0).toFixed(2)),
      items: (o.items || []).map((i) => ({ name: i.name, qty: i.qty, department: i.department, unitPrice: i.unitPrice, status: i.status, cancelled: Boolean(i.cancelled) })),
    });

    const bookingSummary = (b) => ({
      id: b.id,
      code: b.code,
      guestName: b.guestName,
      phone: maskP(b.phone),
      tableNumber: b.tableNumber,
      date: b.date,
      time: b.time,
      guestsCount: b.guestsCount,
      status: b.status,
      notes: b.notes || '',
      hasPreorder: Boolean(b.preorderOrderId),
      depositConfirmed: Boolean(b.deposit?.confirmed),
      depositAmount: Number(b.deposit?.amount || 0),
    });

    if (type === 'day' || type === 'avg_check') {
      const targetDate = value || todayStr;
      const dayOrders = (store.state.orders || []).filter((o) => getBusinessDate(o.closedAt || o.createdAt, tz, bizStart) === targetDate).map(orderSummary);
      const dayBookings = (store.state.bookings || []).filter((b) => b.date === targetDate).map(bookingSummary);
      const itemMap = new Map();
      const deptRev = { kitchen: 0, bar: 0, hookah: 0 };
      for (const o of (store.state.orders || []).filter((x) => getBusinessDate(x.closedAt || x.createdAt, tz, bizStart) === targetDate)) {
        for (const it of o.items || []) {
          if (it.cancelled) continue;
          const lineRev = toQepik(it.unitPrice) * Math.round(Number(it.qty || 1));
          const prev = itemMap.get(it.name) || { name: it.name, qty: 0, department: it.department || 'kitchen', revQ: 0 };
          prev.qty += Math.round(Number(it.qty || 1));
          prev.revQ += lineRev;
          itemMap.set(it.name, prev);
          if (deptRev[it.department] !== undefined) deptRev[it.department] += lineRev;
        }
      }
      const itemBreakdown = Array.from(itemMap.values()).map((x) => ({ name: x.name, qty: x.qty, department: x.department, revenue: fromQepik(x.revQ) })).sort((a, b) => b.revenue - a.revenue);
      const totalRev = dayOrders.reduce((s, o) => s + o.total, 0);
      const totalOrders = dayOrders.length;
      return sendJSON(res, 200, {
        type,
        title: type === 'avg_check' ? `Чеки и средний чек · ${targetDate}` : `Реальные записи базы за ${targetDate}`,
        subtitle: totalOrders || dayBookings.length ? 'Прямая выборка из реальных заказов, чеков и броней (без демо-данных)' : 'За этот операционный день реальных закрытых заказов пока нет',
        sourceTable: 'orders / bookings / checks',
        navigateTo: 'orders',
        navigateLabel: 'Перейти в Заказы',
        summary: [
          { label: 'Выручка', value: `${totalRev.toFixed(2)} ${curSym}` },
          { label: 'Заказы', value: String(totalOrders) },
          { label: 'Ср. чек', value: totalOrders ? `${(totalRev / totalOrders).toFixed(2)} ${curSym}` : '—' },
          { label: 'Брони', value: String(dayBookings.length) },
        ],
        recordsKind: 'orders',
        orders: dayOrders,
        bookings: dayBookings,
        items: itemBreakdown,
        dayBreakdown: totalOrders ? { kitchen: fromQepik(deptRev.kitchen), bar: fromQepik(deptRev.bar), hookah: fromQepik(deptRev.hookah) } : null,
      });
    }

    if (type === 'department') {
      const dept = ['kitchen', 'bar', 'hookah'].includes(value) ? value : 'kitchen';
      const labels = { kitchen: 'Кухня', bar: 'Бар', hookah: 'Кальянная' };
      const orderLines = [];
      for (const o of store.state.orders || []) {
        for (const it of o.items || []) {
          if (it.department === dept && !it.cancelled) {
            orderLines.push({ orderId: o.id, tableNumber: o.tableNumber, source: o.source, createdAt: o.createdAt, name: it.name, qty: it.qty, unitPrice: it.unitPrice, total: Number((it.unitPrice * it.qty).toFixed(2)), status: it.status });
          }
        }
      }
      const menuItems = (store.state.menu || []).filter((m) => m.department === dept).map((m) => ({
        id: m.id, name: m.name, categoryName: m.categoryName, price: m.price, stopList: Boolean(m.stopList), verifiedByChef: Boolean(m.verifiedByChef),
      }));
      const revLive = orderLines.reduce((s, l) => s + l.total, 0);
      return sendJSON(res, 200, {
        type,
        title: `База цеха: ${labels[dept]}`,
        subtitle: `Позиции меню, стоп-лист и активные строки заказов подразделения`,
        sourceTable: `orders.items / menu (${dept})`,
        navigateTo: 'orders',
        navigateLabel: 'Открыть Kanban цеха',
        summary: [
          { label: 'Живые заказы', value: `${orderLines.length} строк` },
          { label: 'Сумма в смене', value: `${revLive.toFixed(2)} ${curSym}` },
          { label: 'Позиций меню', value: String(menuItems.length) },
          { label: 'В стоп-листе', value: String(menuItems.filter((m) => m.stopList).length) },
        ],
        recordsKind: 'dept_lines',
        orderLines,
        menuItems: menuItems.slice(0, 40),
      });
    }

    if (type === 'dish') {
      const dishName = value;
      const menuItem = (store.state.menu || []).find((m) => m.name === dishName);
      const matchingOrders = [];
      for (const o of store.state.orders || []) {
        const line = (o.items || []).find((i) => i.name === dishName);
        if (line) {
          matchingOrders.push({
            orderId: o.id, tableNumber: o.tableNumber, qty: line.qty, unitPrice: line.unitPrice,
            total: Number((line.qty * line.unitPrice).toFixed(2)), status: line.status,
            cancelled: Boolean(line.cancelled), comment: line.comment || '', createdAt: o.createdAt, source: o.source,
          });
        }
      }
      const dayMap = new Map();
      for (const m of matchingOrders) {
        if (m.cancelled) continue;
        const d = getBusinessDate(m.createdAt, tz, bizStart);
        dayMap.set(d, (dayMap.get(d) || 0) + Number(m.qty || 0));
      }
      const histDays = Array.from(dayMap.entries()).map(([date, count]) => ({ date, count })).sort((a, b) => a.date.localeCompare(b.date));
      const totalHistQty = matchingOrders.reduce((s, m) => s + (m.cancelled ? 0 : m.qty), 0);
      return sendJSON(res, 200, {
        type,
        title: `Позиция: ${dishName}`,
        subtitle: menuItem ? `${menuItem.categoryName} · ${menuItem.department} · v${menuItem.version}` : 'Статистика из реальных заказов',
        sourceTable: 'menu / orders',
        navigateTo: 'menu',
        navigateLabel: 'Открыть в Меню',
        summary: [
          { label: 'Цена сейчас', value: menuItem ? `${menuItem.price.toFixed(2)} ${curSym}` : '—' },
          { label: 'Продано (14 дн.)', value: `${totalHistQty} шт.` },
          { label: 'Статус', value: menuItem?.stopList ? 'Стоп-лист' : 'В наличии' },
          { label: 'Шеф проверил', value: menuItem?.verifiedByChef ? 'Да' : 'Нет' },
        ],
        recordsKind: 'dish',
        menuItem: menuItem ? { name: menuItem.name, techCard: menuItem.techCard, allergens: menuItem.allergens, verifiedByChef: menuItem.verifiedByChef, stopList: menuItem.stopList, price: menuItem.price } : null,
        matchingOrders,
        histDays,
      });
    }

    if (type === 'hour' || type === 'heatmap') {
      const hourStr = value || '19:00';
      const hourNum = Number(hourStr.split(':')[0] || 19);
      const matchOrders = (store.state.orders || []).filter((o) => Math.abs(new Date(o.createdAt).getHours() - hourNum) <= 1).map(orderSummary);
      const matchBookings = (store.state.bookings || []).filter((b) => Math.abs(Number(String(b.time || '0').split(':')[0]) - hourNum) <= 1).map(bookingSummary);
      return sendJSON(res, 200, {
        type,
        title: type === 'heatmap' ? `Слот загрузки: ${extra ? extra + ' · ' : ''}${hourStr}` : `Активность около ${hourStr}`,
        subtitle: 'Заказы и брони в окне ±1 час от выбранного слота',
        sourceTable: 'orders / bookings',
        navigateTo: 'bookings',
        navigateLabel: 'Перейти в Брони',
        summary: [
          { label: 'Час', value: hourStr },
          { label: 'Заказов рядом', value: String(matchOrders.length) },
          { label: 'Броней рядом', value: String(matchBookings.length) },
          { label: 'День', value: extra || 'Сегодня' },
        ],
        recordsKind: 'orders_and_bookings',
        orders: matchOrders,
        bookings: matchBookings,
      });
    }

    if (type === 'funnel') {
      const bucket = value || 'all';
      const allB = store.state.bookings || [];
      const filtered = allB.filter((b) => {
        if (bucket === 'arrived') return b.status === 'arrived' || b.status === 'completed';
        if (bucket === 'cancelled') return b.status === 'cancelled_guest' || b.status === 'cancelled_venue';
        if (bucket === 'no_show') return b.status === 'no_show';
        return true;
      }).map(bookingSummary);
      const bucketLabels = { all: 'Все бронирования', arrived: 'Состоялись / пришли', cancelled: 'Отменены', no_show: 'Неявки (ждут решения)' };
      return sendJSON(res, 200, {
        type,
        title: `Воронка: ${bucketLabels[bucket] || bucket}`,
        subtitle: 'Живые записи таблицы bookings (телефоны скрываются по правам pii.view)',
        sourceTable: 'bookings',
        navigateTo: 'bookings',
        navigateLabel: 'Открыть Брони',
        summary: [
          { label: 'В текущей выборке', value: String(filtered.length) },
          { label: 'С предзаказом', value: String(filtered.filter((b) => b.hasPreorder).length) },
          { label: 'С депозитом', value: String(filtered.filter((b) => b.depositConfirmed).length) },
          { label: 'Всего гостей', value: String(filtered.reduce((s, b) => s + Number(b.guestsCount || 0), 0)) },
        ],
        recordsKind: 'bookings',
        bookings: filtered,
      });
    }

    if (type === 'rating') {
      const shiftFilter = extra || '';
      const revs = (store.state.reviews || [])
        .filter((r) => !shiftFilter || r.shiftName === shiftFilter)
        .map((r) => ({
          id: r.id,
          displayName: r.isAnonymous ? 'Гость' : r.displayName,
          shiftName: r.shiftName,
          ratings: r.ratings,
          comment: r.deletedByGuest ? '[удалено автором — оценки учтены обезличенно]' : r.comment,
          moderationStatus: r.moderationStatus,
          venueReply: r.venueReply,
          createdAt: r.createdAt,
        }));
      return sendJSON(res, 200, {
        type,
        title: shiftFilter ? `Отзывы смены: ${shiftFilter}` : `База отзывов (${value || 'все'})`,
        subtitle: 'Оценки по сменам и направлениям (без привязки к отдельным сотрудникам, Q-08)',
        sourceTable: 'reviews',
        navigateTo: 'reviews',
        navigateLabel: 'Перейти в Отзывы',
        summary: [
          { label: 'Всего отзывов', value: String(revs.length) },
          { label: 'Опубликовано', value: String(revs.filter((r) => r.moderationStatus === 'published').length) },
          { label: 'С ответом', value: String(revs.filter((r) => r.venueReply).length) },
          { label: 'Смена', value: shiftFilter || 'Все' },
        ],
        recordsKind: 'reviews',
        reviews: revs,
      });
    }

    if (type === 'table') {
      const table = (store.state.tables || []).find((t) => t.id === value || t.number === value);
      if (!table) return sendError(res, 404, 'Стол не найден', 'NOT_FOUND');
      const tOrders = (store.state.orders || []).filter((o) => o.tableNumber === table.number).map(orderSummary);
      const tBookings = (store.state.bookings || []).filter((b) => b.tableId === table.id).map(bookingSummary);
      const tVisits = (store.state.visits || []).filter((v) => v.tableId === table.id);
      const tRev = tOrders.reduce((s, o) => s + o.total, 0);
      return sendJSON(res, 200, {
        type,
        title: `Стол №${table.number} · ${table.zone}`,
        subtitle: 'История визитов, текущие заказы и брони стола',
        sourceTable: 'tables / visits / orders / bookings',
        navigateTo: 'floor',
        navigateLabel: 'Открыть на карте зала',
        navigateTableId: table.id,
        summary: [
          { label: 'Мест', value: String(table.capacity) },
          { label: 'Заказов', value: String(tOrders.length) },
          { label: 'Выручка', value: `${tRev.toFixed(2)} ${curSym}` },
          { label: 'Визитов', value: String(tVisits.length) },
        ],
        recordsKind: 'orders_and_bookings',
        orders: tOrders,
        bookings: tBookings,
      });
    }

    return sendError(res, 400, 'Неизвестный тип детализации', 'INVALID_TYPE');
  }

  // INTERNAL MESSENGER + DIRECT MESSAGES + GUEST CHAT (Section 4.8)
  if (method === 'GET' && pathname === '/api/crm/chat/overview') {
    if (!requirePerm(res, auth, 'chat.view')) return;
    const meId = auth.staff.id;
    const channels = [
      { id: 'general', label: 'Общий чат', icon: 'users' },
      { id: 'kitchen', label: 'Кухня', icon: 'flame' },
      { id: 'bar', label: 'Бар', icon: 'cup' },
      { id: 'hookah', label: 'Кальянная', icon: 'wind' },
      { id: 'hall', label: 'Зал', icon: 'floor' },
    ].map((ch) => {
      const msgs = (store.state.messages || []).filter((m) => m.threadType === 'channel' && m.channel === ch.id);
      const unread = msgs.filter((m) => !(m.readBy || []).includes(meId)).length;
      return { ...ch, count: msgs.length, unread, lastMessage: msgs[msgs.length - 1] || null };
    });

    const staffContacts = store.state.staff
      .filter((u) => u.active && u.id !== meId)
      .map((u) => {
        const msgs = (store.state.messages || []).filter((m) => m.threadType === 'dm' && m.participants.includes(meId) && m.participants.includes(u.id));
        const unread = msgs.filter((m) => m.senderId !== meId && !(m.readBy || []).includes(meId)).length;
        return { id: u.id, name: u.name, department: u.department, roles: u.roles, unread, lastMessage: msgs[msgs.length - 1] || null };
      });

    const guestThreads = (store.state.guestThreads || []).map((gt) => ({
      id: gt.id,
      guestId: gt.guestId,
      guestName: gt.guestName,
      phoneMasked: gt.phoneMasked,
      tableNumber: gt.tableNumber,
      bookingCode: gt.bookingCode,
      orderId: gt.orderId,
      unreadForStaff: gt.unreadForStaff || 0,
      updatedAt: gt.updatedAt,
      lastMessage: gt.messages?.[gt.messages.length - 1] || null,
    })).sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));

    const totalUnread = channels.reduce((s, c) => s + c.unread, 0) + staffContacts.reduce((s, c) => s + c.unread, 0) + guestThreads.reduce((s, g) => s + g.unreadForStaff, 0);
    const aiCfg = store.state.aiConfig || {};
    const aiKey = String(aiCfg.apiKey || process.env.BMG_AI_API_KEY || '').trim();
    const aiThread = (store.state.aiThreads && store.state.aiThreads[meId]) || [];
    const aiStatus = {
      enabled: Boolean(store.state.settings.aiEnabled),
      configured: Boolean(aiKey),
      provider: aiKey ? detectProvider(aiKey, aiCfg.provider || 'auto') : (aiCfg.provider || 'auto'),
      model: aiKey ? (String(aiCfg.model || '').trim() || defaultModelFor(detectProvider(aiKey, aiCfg.provider || 'auto'))) : (aiCfg.model || ''),
      count: aiThread.length,
      lastMessage: aiThread[aiThread.length - 1] || null,
    };
    return sendJSON(res, 200, { channels, staffContacts, guestThreads, aiStatus, totalUnread });
  }

  // BMG AI CONFIG (Single shared API key, never exposed in plaintext!)
  if (method === 'GET' && pathname === '/api/crm/ai/config') {
    const cfg = store.state.aiConfig || {};
    const envKey = String(process.env.BMG_AI_API_KEY || '').trim();
    const activeKey = String(cfg.apiKey || envKey).trim();
    const detected = activeKey ? detectProvider(activeKey, cfg.provider || 'auto') : 'auto';
    return sendJSON(res, 200, {
      enabled: Boolean(store.state.settings.aiEnabled),
      configured: Boolean(activeKey),
      source: cfg.apiKey ? 'crm' : (envKey ? 'env' : 'none'),
      keyHint: auth.perms.has('settings.manage') ? maskApiKey(activeKey) : '',
      provider: cfg.provider || 'auto',
      detectedProvider: detected,
      model: cfg.model || '',
      effectiveModel: activeKey ? (cfg.model || defaultModelFor(detected)) : '',
      baseUrl: auth.perms.has('settings.manage') ? (cfg.baseUrl || '') : '',
      canManage: auth.perms.has('settings.manage'),
    });
  }

  if (method === 'PATCH' && pathname === '/api/crm/ai/config') {
    if (!requirePerm(res, auth, 'settings.manage')) return;
    const body = await readBody(req);
    store.state.aiConfig = store.state.aiConfig || { provider: 'auto', apiKey: '', model: '', baseUrl: '' };
    if (body.clearKey === true) {
      store.state.aiConfig.apiKey = '';
    } else if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
      store.state.aiConfig.apiKey = body.apiKey.trim().slice(0, 300);
    }
    if (typeof body.provider === 'string' && ['auto', 'openai', 'gemini', 'openrouter', 'groq', 'custom'].includes(body.provider)) {
      store.state.aiConfig.provider = body.provider;
    }
    if (typeof body.model === 'string') store.state.aiConfig.model = body.model.trim().slice(0, 120);
    if (typeof body.baseUrl === 'string') {
      const bu = body.baseUrl.trim().slice(0, 240);
      if (bu && !isSafeExternalHttpsUrl(bu)) {
        return sendError(res, 400, 'Custom Base URL должен быть публичным HTTPS адресом (localhost/внутренние IP запрещены)', 'INVALID_URL');
      }
      store.state.aiConfig.baseUrl = bu;
    }
    if (typeof body.enabled === 'boolean') store.state.settings.aiEnabled = body.enabled;
    store.state.aiConfig.updatedAt = new Date().toISOString();
    store.state.aiConfig.updatedBy = auth.staff.name;
    store.audit({ action: 'ai.config_updated', entity: 'ai_config', entityId: 'shared', actor: auth.staff.name, actorId: auth.staff.id, details: { provider: store.state.aiConfig.provider, model: store.state.aiConfig.model, keySet: Boolean(store.state.aiConfig.apiKey) } });
    const activeKey = String(store.state.aiConfig.apiKey || process.env.BMG_AI_API_KEY || '').trim();
    const detected = activeKey ? detectProvider(activeKey, store.state.aiConfig.provider || 'auto') : 'auto';
    return sendJSON(res, 200, {
      ok: true,
      configured: Boolean(activeKey),
      enabled: Boolean(store.state.settings.aiEnabled),
      keyHint: maskApiKey(activeKey),
      provider: store.state.aiConfig.provider,
      detectedProvider: detected,
      effectiveModel: activeKey ? (store.state.aiConfig.model || defaultModelFor(detected)) : '',
    });
  }

  // BMG AI CHAT (STRICT per-staff isolated session!)
  if (method === 'GET' && pathname === '/api/crm/chat/ai') {
    if (!requirePerm(res, auth, 'chat.view')) return;
    store.state.aiThreads = store.state.aiThreads || {};
    const messages = store.state.aiThreads[auth.staff.id] || [];
    const cfg = store.state.aiConfig || {};
    const activeKey = String(cfg.apiKey || process.env.BMG_AI_API_KEY || '').trim();
    const detected = activeKey ? detectProvider(activeKey, cfg.provider || 'auto') : 'auto';
    return sendJSON(res, 200, {
      sessionOwnerId: auth.staff.id,
      sessionOwnerName: auth.staff.name,
      configured: Boolean(activeKey),
      enabled: Boolean(store.state.settings.aiEnabled),
      provider: detected,
      model: activeKey ? (cfg.model || defaultModelFor(detected)) : '',
      messages,
    });
  }

  if (method === 'DELETE' && pathname === '/api/crm/chat/ai') {
    if (!requirePerm(res, auth, 'chat.view')) return;
    store.state.aiThreads = store.state.aiThreads || {};
    store.state.aiThreads[auth.staff.id] = [];
    store.save();
    return sendJSON(res, 200, { ok: true, sessionOwnerId: auth.staff.id });
  }

  if (method === 'POST' && pathname === '/api/crm/chat/ai') {
    if (!requirePerm(res, auth, 'chat.send')) return;
    const body = await readBody(req, 12 * 1024 * 1024);
    const text = store.sanitizeForAI(body.text || '', 2000);
    const { attachments, error: attErr } = validateAttachments(body.attachments, (p) => store.id(p));
    if (attErr) return sendError(res, 400, attErr, 'INVALID_ATTACHMENT');
    if (!text && !attachments.length) return sendError(res, 400, 'Введите сообщение или прикрепите файл', 'EMPTY_MESSAGE');

    store.state.aiThreads = store.state.aiThreads || {};
    const thread = store.state.aiThreads[auth.staff.id] || [];
    const userMsg = {
      id: store.id('aim'),
      sessionOwnerId: auth.staff.id,
      sender: 'staff',
      senderId: auth.staff.id,
      senderName: auth.staff.name,
      text,
      attachments,
      at: new Date().toISOString(),
    };
    const prevHistory = thread.slice();
    thread.push(userMsg);
    store.state.aiThreads[auth.staff.id] = thread;

    let aiReply;
    try {
      aiReply = await callBMGAI({
        store,
        staff: auth.staff,
        perms: auth.perms,
        history: prevHistory,
        userText: text,
        attachments,
      });
    } catch (err) {
      aiReply = {
        text: `Ошибка обращения к AI API: ${err.message}`,
        provider: 'error',
        model: 'error',
      };
    }

    const aiMsg = {
      id: store.id('air'),
      sessionOwnerId: auth.staff.id,
      sender: 'ai',
      senderId: 'bmg-ai',
      senderName: 'BMG AI',
      text: aiReply.text,
      provider: aiReply.provider,
      model: aiReply.model,
      attachments: [],
      at: new Date().toISOString(),
    };
    thread.push(aiMsg);
    if (thread.length > 100) thread.splice(0, thread.length - 100);
    store.save();
    return sendJSON(res, 201, {
      sessionOwnerId: auth.staff.id,
      userMessage: userMsg,
      aiMessage: aiMsg,
      messages: thread,
    });
  }

  const chMatch = pathname.match(/^\/api\/crm\/chat\/channel\/([^/]+)$/);
  if (chMatch && method === 'GET') {
    if (!requirePerm(res, auth, 'chat.view')) return;
    const ch = chMatch[1];
    const msgs = (store.state.messages || []).filter((m) => m.threadType === 'channel' && m.channel === ch);
    for (const m of msgs) { m.readBy = m.readBy || []; if (!m.readBy.includes(auth.staff.id)) m.readBy.push(auth.staff.id); }
    store.save();
    return sendJSON(res, 200, { channel: ch, messages: msgs });
  }
  if (chMatch && method === 'POST') {
    if (!requirePerm(res, auth, 'chat.send')) return;
    const body = await readBody(req, 12 * 1024 * 1024);
    const text = store.sanitizeForAI(body.text || '', 1200);
    const { attachments, error: attErr } = validateAttachments(body.attachments, (p) => store.id(p));
    if (attErr) return sendError(res, 400, attErr, 'INVALID_ATTACHMENT');
    if (!text && !attachments.length) return sendError(res, 400, 'Введите текст сообщения или прикрепите файл', 'EMPTY_MESSAGE');
    const msg = {
      id: store.id('msg'),
      threadType: 'channel',
      channel: chMatch[1],
      senderId: auth.staff.id,
      senderName: auth.staff.name,
      senderRole: auth.staff.roles[0] || 'staff',
      text,
      attachments,
      at: new Date().toISOString(),
      readBy: [auth.staff.id],
    };
    store.state.messages.push(msg);
    store.save();
    store.broadcast('crm', 'chat_message', { channel: chMatch[1], msg: { ...msg, attachments: msg.attachments.map((a) => ({ ...a, dataUrl: a.kind === 'image' && a.dataUrl.length < 300000 ? a.dataUrl : undefined })) } });
    return sendJSON(res, 201, { message: msg });
  }

  const dmMatch = pathname.match(/^\/api\/crm\/chat\/dm\/([^/]+)$/);
  if (dmMatch && method === 'GET') {
    if (!requirePerm(res, auth, 'chat.view')) return;
    const peerId = dmMatch[1];
    const msgs = (store.state.messages || []).filter((m) => m.threadType === 'dm' && m.participants.includes(auth.staff.id) && m.participants.includes(peerId));
    for (const m of msgs) { m.readBy = m.readBy || []; if (!m.readBy.includes(auth.staff.id)) m.readBy.push(auth.staff.id); }
    store.save();
    return sendJSON(res, 200, { peerId, messages: msgs });
  }
  if (dmMatch && method === 'POST') {
    if (!requirePerm(res, auth, 'chat.send')) return;
    const peerId = dmMatch[1];
    const peer = store.state.staff.find((u) => u.id === peerId);
    if (!peer) return sendError(res, 404, 'Сотрудник не найден', 'NOT_FOUND');
    const body = await readBody(req, 12 * 1024 * 1024);
    const text = store.sanitizeForAI(body.text || '', 1200);
    const { attachments, error: attErr } = validateAttachments(body.attachments, (p) => store.id(p));
    if (attErr) return sendError(res, 400, attErr, 'INVALID_ATTACHMENT');
    if (!text && !attachments.length) return sendError(res, 400, 'Введите текст сообщения или прикрепите файл', 'EMPTY_MESSAGE');
    const msg = {
      id: store.id('msg'),
      threadType: 'dm',
      participants: [auth.staff.id, peerId].sort(),
      senderId: auth.staff.id,
      senderName: auth.staff.name,
      senderRole: auth.staff.roles[0] || 'staff',
      recipientId: peerId,
      text,
      attachments,
      at: new Date().toISOString(),
      readBy: [auth.staff.id],
    };
    store.state.messages.push(msg);
    store.save();
    store.broadcast('crm', 'dm_message', { from: auth.staff.id, to: peerId, msg }, (c) => c.userId === auth.staff.id || c.userId === peerId);
    return sendJSON(res, 201, { message: msg });
  }

  const gtMatch = pathname.match(/^\/api\/crm\/chat\/guest\/([^/]+)$/);
  if (gtMatch && method === 'GET') {
    if (!requirePerm(res, auth, 'chat.view')) return;
    const thread = (store.state.guestThreads || []).find((t) => t.id === gtMatch[1]);
    if (!thread) return sendError(res, 404, 'Диалог не найден', 'NOT_FOUND');
    thread.unreadForStaff = 0;
    store.save();
    return sendJSON(res, 200, { thread });
  }
  if (gtMatch && method === 'POST') {
    if (!requirePerm(res, auth, 'chat.send')) return;
    const thread = (store.state.guestThreads || []).find((t) => t.id === gtMatch[1]);
    if (!thread) return sendError(res, 404, 'Диалог не найден', 'NOT_FOUND');
    const body = await readBody(req, 12 * 1024 * 1024);
    const text = store.sanitizeForAI(body.text || '', 1200);
    const { attachments, error: attErr } = validateAttachments(body.attachments, (p) => store.id(p));
    if (attErr) return sendError(res, 400, attErr, 'INVALID_ATTACHMENT');
    if (!text && !attachments.length) return sendError(res, 400, 'Введите ответ или прикрепите файл', 'EMPTY_MESSAGE');
    const msg = { id: store.id('gm'), sender: 'staff', senderName: auth.staff.name, text, attachments, at: new Date().toISOString() };
    thread.messages.push(msg);
    thread.unreadForGuest = (thread.unreadForGuest || 0) + 1;
    thread.updatedAt = msg.at;
    store.audit({ action: 'chat.guest_replied', entity: 'guest_thread', entityId: thread.id, actor: auth.staff.name, actorId: auth.staff.id });
    store.broadcast('crm', 'guest_chat', { threadId: thread.id, guestName: thread.guestName, msg });
    store.broadcast('guest', 'chat_reply', { threadId: thread.id, msg }, (c) => !thread.guestId || c.userId === thread.guestId);
    return sendJSON(res, 201, { thread, message: msg });
  }

  // UNIFIED GUESTS DIRECTORY & FULL REGISTRATION CARD (Section 4.6)
  if (method === 'GET' && pathname === '/api/crm/guests') {
    if (!requirePerm(res, auth, 'guests.view')) return;
    const q = (query.get('q') || '').trim().toLowerCase();
    const list = store.state.guests
      .filter((g) => !g.deleted)
      .filter((g) => !q || g.name.toLowerCase().includes(q) || (g.phone || '').toLowerCase().includes(q) || (g.preferences || '').toLowerCase().includes(q))
      .slice()
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .map((g) => {
        const visits = store.state.visits.filter((v) => v.guestId === g.id);
        const orders = store.state.orders.filter((o) => o.guestId === g.id);
        const bookings = store.state.bookings.filter((b) => b.guestId === g.id);
        const reviews = store.state.reviews.filter((r) => r.guestId === g.id && !r.deletedByGuest);
        const spent = orders.reduce((s, o) => s + o.items.filter((i) => !i.cancelled).reduce((x, i) => x + i.unitPrice * i.qty, 0), 0);
        return {
          id: g.id,
          name: g.name,
          phone: auth.perms.has('pii.view') ? g.phone : store.maskPhone(g.phone),
          preferences: g.preferences || '',
          createdAt: g.createdAt || null,
          consentPD: Boolean(g.consentPD),
          consentAt: g.consentAt || null,
          ageConfirmed18: Boolean(g.ageConfirmed18),
          noShowCount: Number(g.noShowCount || 0),
          passwordResetAt: g.passwordResetAt || null,
          passwordResetBy: g.passwordResetBy || null,
          visitsCount: visits.length,
          ordersCount: orders.length,
          bookingsCount: bookings.length,
          reviewsCount: reviews.length,
          totalSpent: Number(spent.toFixed(2)),
          notes: store.state.guestNotes?.[g.id] || [],
          visits: visits.slice(0, 10),
          orders: orders.slice(0, 10),
          bookings: bookings.slice(0, 10),
          reviews: reviews.slice(0, 10),
        };
      });
    return sendJSON(res, 200, { guests: list });
  }

  // SECURE TEMPORARY PASSWORD ISSUE FOR GUEST (never stores plaintext in DB!)
  const gResetMatch = pathname.match(/^\/api\/crm\/guests\/([^/]+)\/reset-password$/);
  if (method === 'POST' && gResetMatch) {
    if (!auth.perms.has('guests.manage') && !auth.perms.has('roles.manage')) {
      return sendError(res, 403, 'Недостаточно прав для сброса пароля гостя', 'FORBIDDEN');
    }
    const guest = (store.state.guests || []).find((g) => g.id === gResetMatch[1] && !g.deleted);
    if (!guest) return sendError(res, 404, 'Гость не найден', 'NOT_FOUND');
    const body = await readBody(req);
    const custom = typeof body.newPassword === 'string' ? body.newPassword.trim() : '';
    if (custom && custom.length < 6) return sendError(res, 400, 'Пароль минимум 6 символов', 'WEAK_PASSWORD');
    const tempPassword = custom || `BMG-${String(100000 + crypto.randomInt(899999))}`;
    guest.passwordHash = hashPassword(tempPassword);
    guest.passwordResetAt = new Date().toISOString();
    guest.passwordResetBy = auth.staff.name;
    store.audit({ action: 'guest.password_reset_by_staff', entity: 'guest', entityId: guest.id, actor: auth.staff.name, actorId: auth.staff.id, details: { guestName: guest.name } });
    return sendJSON(res, 200, { ok: true, guestId: guest.id, guestName: guest.name, phone: auth.perms.has('pii.view') ? guest.phone : store.maskPhone(guest.phone), tempPassword, resetAt: guest.passwordResetAt });
  }

  const gNoteMatch = pathname.match(/^\/api\/crm\/guests\/([^/]+)\/notes$/);
  if (method === 'POST' && gNoteMatch) {
    if (!requirePerm(res, auth, 'guests.manage')) return;
    const gid = gNoteMatch[1];
    const body = await readBody(req);
    const text = store.sanitizeForAI(body.text || '', 400);
    if (!text) return sendError(res, 400, 'Введите комментарий', 'EMPTY_NOTE');
    store.state.guestNotes = store.state.guestNotes || {};
    store.state.guestNotes[gid] = store.state.guestNotes[gid] || [];
    const note = { id: store.id('gn'), text, by: auth.staff.name, at: new Date().toISOString() };
    store.state.guestNotes[gid].unshift(note);
    store.audit({ action: 'guest.note_added', entity: 'guest', entityId: gid, actor: auth.staff.name, actorId: auth.staff.id });
    return sendJSON(res, 201, { note });
  }

  // SAVE FLOOR LAYOUT POSITIONS & PER-TABLE ROTATION (Section 4.2)
  if (method === 'PATCH' && pathname === '/api/crm/tables/layout') {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const body = await readBody(req);
    const updates = Array.isArray(body.tables) ? body.tables : [];
    for (const u of updates) {
      const t = store.state.tables.find((x) => x.id === u.id);
      if (t) {
        if (typeof u.x === 'number') t.x = Math.max(10, Math.min(640, Math.round(u.x)));
        if (typeof u.y === 'number') t.y = Math.max(10, Math.min(400, Math.round(u.y)));
        if (typeof u.rotation === 'number') t.rotation = ((Math.round(u.rotation) % 360) + 360) % 360;
      }
    }
    store.audit({ action: 'floor.layout_saved', entity: 'floor', entityId: 'layout', actor: auth.staff.name, actorId: auth.staff.id });
    store.broadcast('all', 'floor_updated', { layout: true });
    return sendJSON(res, 200, { tables: store.state.tables, floorRotation: Number(store.state.settings.floorRotation || 0) });
  }

  // CREATE CUSTOM TABLE (shape, chairs, chairLayout, arbitrary rotation & custom zone!)
  if (method === 'POST' && pathname === '/api/crm/tables') {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const body = await readBody(req);
    const number = String(body.number || '').trim().slice(0, 16);
    if (!number) return sendError(res, 400, 'Укажите номер стола', 'INVALID_NUMBER');
    if (store.state.tables.some((t) => String(t.number).toLowerCase() === number.toLowerCase())) {
      return sendError(res, 409, `Стол №${number} уже существует`, 'TABLE_EXISTS');
    }
    const shapes = ['rect', 'round', 'oval', 'square', 'booth'];
    const shape = shapes.includes(body.shape) ? body.shape : 'rect';
    const layouts = ['auto', 'top_bottom', 'all_around', 'left_right', 'none'];
    const chairLayout = layouts.includes(body.chairLayout) ? body.chairLayout : 'auto';
    const capacity = Math.max(1, Math.min(20, Math.round(Number(body.capacity || 4))));
    const zone = String(body.zone || 'Основной зал').trim().slice(0, 48) || 'Основной зал';
    const defW = shape === 'round' ? 68 : shape === 'square' ? 72 : shape === 'booth' ? 140 : (capacity >= 6 ? 124 : 96);
    const defH = shape === 'round' ? 68 : shape === 'square' ? 72 : shape === 'booth' ? 62 : 64;
    const w = Math.max(44, Math.min(240, Math.round(Number(body.w || defW))));
    const h = Math.max(44, Math.min(180, Math.round(Number(body.h || defH))));
    const rotation = ((Math.round(Number(body.rotation || 0)) % 360) + 360) % 360;
    const x = Math.max(20, Math.min(620 - w, Math.round(Number(body.x ?? 120))));
    const y = Math.max(50, Math.min(400 - h, Math.round(Number(body.y ?? 140))));
    const tbl = {
      id: store.id('t'),
      number,
      capacity,
      zone,
      shape,
      chairLayout,
      rotation,
      x,
      y,
      w,
      h,
      combinable: Boolean(body.combinable ?? true),
      status: 'free',
      combinedWith: null,
    };
    store.state.tables.push(tbl);
    store.audit({ action: 'table.created', entity: 'table', entityId: tbl.id, actor: auth.staff.name, actorId: auth.staff.id, details: { number, zone, shape, capacity, rotation } });
    store.broadcast('all', 'floor_updated', { layout: true });
    return sendJSON(res, 201, { table: tbl });
  }

  // CUSTOM FLOOR ZONES (arbitrary zone creation / deletion)
  if (method === 'POST' && pathname === '/api/crm/floor/zones') {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const body = await readBody(req);
    const name = String(body.name || '').trim().slice(0, 48);
    if (!name) return sendError(res, 400, 'Укажите название зоны', 'INVALID_ZONE');
    store.state.floorZones = store.state.floorZones || [];
    const zoneObj = {
      id: store.id('z'),
      name,
      label: name.toUpperCase(),
      x: Math.max(10, Math.min(540, Math.round(Number(body.x ?? 24)))),
      y: Math.max(10, Math.min(340, Math.round(Number(body.y ?? 20)))),
      w: Math.max(80, Math.min(620, Math.round(Number(body.w ?? 200)))),
      h: Math.max(60, Math.min(380, Math.round(Number(body.h ?? 120)))),
      color: /^#[0-9a-fA-F]{6}$/.test(body.color || '') ? body.color : '#D8BC82',
      isDecor: Boolean(body.isDecor),
    };
    store.state.floorZones.push(zoneObj);
    store.audit({ action: 'floor.zone_created', entity: 'floor_zone', entityId: zoneObj.id, actor: auth.staff.name, actorId: auth.staff.id, details: { name } });
    store.broadcast('all', 'floor_updated', { layout: true });
    return sendJSON(res, 201, { zone: zoneObj, zones: store.state.floorZones });
  }

  const fZoneEdit = pathname.match(/^\/api\/crm\/floor\/zones\/([^/]+)$/);
  if (method === 'PATCH' && fZoneEdit) {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const z = (store.state.floorZones || []).find((x) => x.id === fZoneEdit[1]);
    if (!z) return sendError(res, 404, 'Зона не найдена', 'NOT_FOUND');
    const body = await readBody(req);
    if (typeof body.name === 'string' && body.name.trim()) {
      z.name = body.name.trim().slice(0, 48);
      z.label = z.name.toUpperCase();
    }
    if (typeof body.x === 'number') z.x = Math.max(0, Math.min(640, Math.round(body.x)));
    if (typeof body.y === 'number') z.y = Math.max(0, Math.min(400, Math.round(body.y)));
    if (typeof body.w === 'number') z.w = Math.max(60, Math.min(660, Math.round(body.w)));
    if (typeof body.h === 'number') z.h = Math.max(48, Math.min(420, Math.round(body.h)));
    if (/^#[0-9a-fA-F]{6}$/.test(body.color || '')) z.color = body.color;
    if (typeof body.isDecor === 'boolean') z.isDecor = body.isDecor;
    store.audit({ action: 'floor.zone_updated', entity: 'floor_zone', entityId: z.id, actor: auth.staff.name, actorId: auth.staff.id });
    store.broadcast('all', 'floor_updated', { layout: true });
    return sendJSON(res, 200, { zone: z, zones: store.state.floorZones });
  }

  const fZoneDel = pathname.match(/^\/api\/crm\/floor\/zones\/([^/]+)$/);
  if (method === 'DELETE' && fZoneDel) {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    store.state.floorZones = (store.state.floorZones || []).filter((z) => z.id !== fZoneDel[1]);
    store.audit({ action: 'floor.zone_deleted', entity: 'floor_zone', entityId: fZoneDel[1], actor: auth.staff.name, actorId: auth.staff.id });
    store.broadcast('all', 'floor_updated', { layout: true });
    return sendJSON(res, 200, { ok: true, zones: store.state.floorZones });
  }

  // ATOMIC FULL FLOOR BLUEPRINT SAVE (Puzzle Studio — zones + tables + hall rotation!)
  if (method === 'PUT' && pathname === '/api/crm/floor/blueprint') {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const body = await readBody(req);
    const rawZones = Array.isArray(body.zones) ? body.zones : [];
    const rawTables = Array.isArray(body.tables) ? body.tables : [];
    const shapes = ['rect', 'round', 'oval', 'square', 'booth'];
    const layouts = ['auto', 'top_bottom', 'all_around', 'left_right', 'none'];

    // Validate duplicate table numbers
    const seenNums = new Set();
    for (const rt of rawTables) {
      const nm = String(rt.number || '').trim();
      if (!nm) return sendError(res, 400, 'У каждого стола должен быть номер', 'INVALID_NUMBER');
      const key = nm.toLowerCase();
      if (seenNums.has(key)) return sendError(res, 409, `Дубликат номера стола: №${nm}`, 'TABLE_EXISTS');
      seenNums.add(key);
    }

    // Protect tables that currently have active guest visits from deletion
    const incomingIds = new Set(rawTables.map((t) => String(t.id || '')));
    const activeVisits = (store.state.visits || []).filter((v) => v.status !== 'closed');
    for (const av of activeVisits) {
      if (!incomingIds.has(av.tableId)) {
        const tbl = store.state.tables.find((t) => t.id === av.tableId);
        return sendError(res, 409, `Нельзя удалить занятый стол №${tbl?.number || av.tableId}`, 'TABLE_BUSY');
      }
    }

    const oldMap = new Map(store.state.tables.map((t) => [t.id, t]));
    const nextZones = rawZones.slice(0, 40).map((rz) => {
      const name = String(rz.name || 'Зона').trim().slice(0, 48) || 'Зона';
      return {
        id: String(rz.id || store.id('z')).slice(0, 40),
        name,
        label: name.toUpperCase(),
        x: Math.max(0, Math.min(640, Math.round(Number(rz.x || 0)))),
        y: Math.max(0, Math.min(400, Math.round(Number(rz.y || 0)))),
        w: Math.max(60, Math.min(670, Math.round(Number(rz.w || 160)))),
        h: Math.max(48, Math.min(430, Math.round(Number(rz.h || 100)))),
        color: /^#[0-9a-fA-F]{6}$/.test(rz.color || '') ? rz.color : '#D8BC82',
        isDecor: Boolean(rz.isDecor),
      };
    });

    const nextTables = rawTables.slice(0, 80).map((rt) => {
      const prev = oldMap.get(rt.id);
      const id = prev ? prev.id : (String(rt.id || '').startsWith('t') ? String(rt.id).slice(0, 40) : store.id('t'));
      const shape = shapes.includes(rt.shape) ? rt.shape : 'rect';
      const chairLayout = layouts.includes(rt.chairLayout) ? rt.chairLayout : 'auto';
      const w = Math.max(40, Math.min(260, Math.round(Number(rt.w || 80))));
      const h = Math.max(40, Math.min(200, Math.round(Number(rt.h || 64))));
      return {
        id,
        number: String(rt.number).trim().slice(0, 16),
        capacity: Math.max(1, Math.min(20, Math.round(Number(rt.capacity || 4)))),
        zone: String(rt.zone || 'Основной зал').trim().slice(0, 48) || 'Основной зал',
        shape,
        chairLayout,
        rotation: ((Math.round(Number(rt.rotation || 0)) % 360) + 360) % 360,
        x: Math.max(0, Math.min(680 - 30, Math.round(Number(rt.x || 40)))),
        y: Math.max(0, Math.min(436 - 30, Math.round(Number(rt.y || 40)))),
        w,
        h,
        combinable: Boolean(rt.combinable ?? prev?.combinable ?? true),
        status: prev ? prev.status : 'free',
        combinedWith: prev ? prev.combinedWith : null,
      };
    });

    store.state.floorZones = nextZones;
    store.state.tables = nextTables;
    if (body.floorRotation !== undefined && Number.isFinite(Number(body.floorRotation))) {
      store.state.settings.floorRotation = ((Math.round(Number(body.floorRotation) / 90) * 90) % 360 + 360) % 360;
    }
    store.audit({ action: 'floor.blueprint_saved', entity: 'floor', entityId: 'blueprint', actor: auth.staff.name, actorId: auth.staff.id, details: { zones: nextZones.length, tables: nextTables.length, floorRotation: store.state.settings.floorRotation } });
    store.broadcast('all', 'floor_updated', { layout: true, floorRotation: Number(store.state.settings.floorRotation || 0) });
    return sendJSON(res, 200, { zones: nextZones, tables: nextTables, floorRotation: Number(store.state.settings.floorRotation || 0) });
  }

  // RESET FLOOR TO DEFAULT OR EMPTY (build from scratch)
  if (method === 'POST' && pathname === '/api/crm/floor/reset') {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const body = await readBody(req);
    const mode = body.mode === 'empty' ? 'empty' : 'default';
    if (mode === 'empty') {
      const busyTables = store.state.tables.filter((t) => (store.state.visits || []).some((v) => v.tableId === t.id && v.status !== 'closed'));
      store.state.floorZones = [];
      store.state.tables = busyTables;
      store.state.settings.floorRotation = 0;
    } else {
      store.state.floorZones = JSON.parse(JSON.stringify(DEFAULT_FLOOR_ZONES));
      const busyMap = new Map(store.state.tables.map((t) => [t.id, t]));
      store.state.tables = INITIAL_TABLES.map((d) => ({
        ...d,
        status: busyMap.get(d.id)?.status || d.status,
        combinedWith: busyMap.get(d.id)?.combinedWith || null,
      }));
      store.state.settings.floorRotation = 0;
    }
    store.audit({ action: 'floor.reset', entity: 'floor', entityId: mode, actor: auth.staff.name, actorId: auth.staff.id });
    store.broadcast('all', 'floor_updated', { layout: true, floorRotation: 0 });
    return sendJSON(res, 200, { zones: store.state.floorZones, tables: store.state.tables, floorRotation: 0 });
  }

  // MANUAL WHOLE-HALL ROTATION (0° / 90° / 180° / 270°, synced live to CRM & Guest!)
  if (method === 'PATCH' && pathname === '/api/crm/tables/rotation') {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const body = await readBody(req);
    const raw = Number(body.rotation);
    if (!Number.isFinite(raw)) return sendError(res, 400, 'Укажите угол поворота зала', 'INVALID_ROTATION');
    const normalized = ((Math.round(raw / 90) * 90) % 360 + 360) % 360;
    store.state.settings.floorRotation = normalized;
    store.audit({ action: 'floor.rotation_changed', entity: 'floor', entityId: 'rotation', actor: auth.staff.name, actorId: auth.staff.id, details: { floorRotation: normalized } });
    store.broadcast('all', 'floor_updated', { layout: true, floorRotation: normalized });
    return sendJSON(res, 200, { floorRotation: normalized });
  }

  // HERO SLIDES (CRM-managed Guest Home Screen Rotation — Section 3)
  if (method === 'GET' && pathname === '/api/crm/hero-slides') {
    if (!requirePerm(res, auth, 'menu.view')) return;
    return sendJSON(res, 200, { slides: store.state.heroSlides || [] });
  }
  if (method === 'POST' && pathname === '/api/crm/hero-slides') {
    if (!requirePerm(res, auth, 'recommendations.manage')) return;
    const body = await readBody(req);
    store.state.heroSlides = store.state.heroSlides || [];
    const slide = {
      id: store.id('hs'),
      badge: store.sanitizeForAI(body.badge || 'Предложение', 40),
      title: store.sanitizeForAI(body.title || 'Новое предложение', 80),
      subtitle: store.sanitizeForAI(body.subtitle || '', 200),
      ctaText: store.sanitizeForAI(body.ctaText || 'Открыть меню', 40),
      ctaTarget: body.ctaTarget === 'booking' ? 'booking' : 'menu',
      image: String(body.image || '').trim(),
      active: body.active !== false,
      order: store.state.heroSlides.length + 1,
    };
    store.state.heroSlides.push(slide);
    store.audit({ action: 'hero_slide.created', entity: 'hero_slide', entityId: slide.id, actor: auth.staff.name, actorId: auth.staff.id });
    store.broadcast('guest', 'hero_updated', { slides: store.state.heroSlides.filter((x) => x.active) });
    return sendJSON(res, 201, { slide, slides: store.state.heroSlides });
  }
  const hsMatch = pathname.match(/^\/api\/crm\/hero-slides\/([^/]+)$/);
  if (hsMatch && method === 'PATCH') {
    if (!requirePerm(res, auth, 'recommendations.manage')) return;
    const sl = (store.state.heroSlides || []).find((x) => x.id === hsMatch[1]);
    if (!sl) return sendError(res, 404, 'Слайд не найден', 'NOT_FOUND');
    const body = await readBody(req);
    if (typeof body.active === 'boolean') sl.active = body.active;
    if (typeof body.title === 'string') sl.title = store.sanitizeForAI(body.title, 80);
    if (typeof body.subtitle === 'string') sl.subtitle = store.sanitizeForAI(body.subtitle, 200);
    if (typeof body.badge === 'string') sl.badge = store.sanitizeForAI(body.badge, 40);
    store.save();
    store.broadcast('guest', 'hero_updated', { slides: store.state.heroSlides.filter((x) => x.active) });
    return sendJSON(res, 200, { slide: sl });
  }
  if (hsMatch && method === 'DELETE') {
    if (!requirePerm(res, auth, 'recommendations.manage')) return;
    store.state.heroSlides = (store.state.heroSlides || []).filter((x) => x.id !== hsMatch[1]);
    store.save();
    store.broadcast('guest', 'hero_updated', { slides: store.state.heroSlides.filter((x) => x.active) });
    return sendJSON(res, 200, { ok: true });
  }

  // DASHBOARD (C-01)
  if (method === 'GET' && pathname === '/api/crm/dashboard') {
    if (!requirePerm(res, auth, 'dashboard.view')) return;
    const revenue = store.state.checks.reduce((s, c) => s + Number(c.total || 0), 0);
    const activeOrders = store.state.orders.filter((o) => o.items.some((i) => !i.cancelled && i.status !== 'served')).length;
    const noShows = store.state.bookings.filter((b) => b.status === 'no_show').length;
    const reviewInsights = aggregateReviewInsights(store);
    const openAllergies = store.state.orders.filter((o) => o.allergyFlag && !o.allergyConfirmed).length;
    return sendJSON(res, 200, {
      metrics: {
        revenue: Number(revenue.toFixed(2)),
        revenueSource: store.state.settings.posSourceOfTruth,
        totalOrders: store.state.orders.length,
        activeOrders,
        totalBookings: store.state.bookings.length,
        confirmedBookings: store.state.bookings.filter((b) => b.status === 'confirmed').length,
        noShows,
        occupiedTables: store.state.tables.filter((t) => t.status === 'green' || t.status === 'red').length,
        totalTables: store.state.tables.length,
        openAllergies,
        stopListCount: store.state.menu.filter((m) => m.stopList).length,
      },
      reviewInsights,
      openQuestions: store.state.openQuestions,
      notifications: store.state.notifications.slice(0, 10),
    });
  }

  // SHIFT MODE (C-02, AC #14)
  if (method === 'GET' && pathname === '/api/crm/shift-mode') {
    if (!requirePerm(res, auth, 'shift.view')) return;
    const now = Date.now();
    const todayStr = new Date().toISOString().slice(0, 10);
    const nowMin = new Date().getHours() * 60 + new Date().getMinutes();

    const occupiedTables = store.state.tables
      .filter((t) => t.status === 'green' || t.status === 'red')
      .map((t) => ({
        ...t,
        visit: store.state.visits.find((v) => v.tableId === t.id && v.status !== 'closed') || null,
      }));

    const upcoming60 = store.state.bookings.filter((b) => {
      if (!['new', 'confirmed'].includes(b.status) || b.date !== todayStr) return false;
      const [h, m] = String(b.time || '00:00').split(':').map(Number);
      const diff = (h * 60 + m) - nowMin;
      return diff >= -30 && diff <= 60;
    });

    const unconfirmedAllergies = store.state.orders
      .filter((o) => o.allergyFlag && !o.allergyConfirmed)
      .map((o) => ({
        orderId: o.id,
        tableNumber: o.tableNumber,
        kind: o.kind,
        createdAt: o.createdAt,
        items: o.items.filter((i) => i.allergy).map((i) => ({ name: i.name, allergy: i.allergy })),
        bookingId: o.bookingId,
        contactAttempts: o.bookingId ? (store.state.bookings.find((b) => b.id === o.bookingId)?.contactAttempts || []) : [],
        requiresArrivalConfirmation: o.bookingId ? Boolean(store.state.bookings.find((b) => b.id === o.bookingId)?.requiresArrivalConfirmation) : false,
      }));

    const dineSlaMs = (store.state.settings.dineInRequestSlaMinutes || 5) * 60000;
    const preSlaMs = (store.state.settings.preorderSlaMinutes || 20) * 60000;
    const stuckRequests = store.state.requests
      .filter((r) => !['confirmed', 'staff_will_contact'].includes(r.status))
      .map((r) => {
        const ageMs = now - new Date(r.createdAt).getTime();
        const slaMs = r.kind === 'preorder' ? preSlaMs : dineSlaMs;
        return { ...r, ageMinutes: Math.round(ageMs / 60000), slaExceeded: ageMs > slaMs, slaMinutes: slaMs / 60000 };
      });

    return sendJSON(res, 200, {
      outageMode: Boolean(store.state.settings.outageMode),
      occupiedTables,
      upcoming60,
      unconfirmedAllergies,
      stuckRequests,
      reconciliations: store.state.reconciliations.slice(0, 5),
      reminder: 'Превышение SLA — это напоминание ответственному сотруднику, система НЕ назначает задачи автоматически.',
    });
  }

  // FLOOR PLAN (C-03)
  if (method === 'GET' && pathname === '/api/crm/tables') {
    if (!requirePerm(res, auth, 'floor.view')) return;
    const tables = store.state.tables.map((t) => {
      const visit = store.state.visits.find((v) => v.tableId === t.id && v.status !== 'closed') || null;
      const check = visit ? store.state.checks.find((c) => c.visitId === visit.id) : null;
      return { ...t, visit, check };
    });
    return sendJSON(res, 200, { tables, zones: store.state.floorZones || [], floorRotation: Number(store.state.settings.floorRotation || 0) });
  }

  // UPDATE / DELETE INDIVIDUAL TABLE (shape, chairs, chairLayout, arbitrary rotation & zone)
  const tableEditMatch = pathname.match(/^\/api\/crm\/tables\/([^/]+)$/);
  if (tableEditMatch && method === 'PATCH') {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const table = store.state.tables.find((t) => t.id === tableEditMatch[1]);
    if (!table) return sendError(res, 404, 'Стол не найден', 'NOT_FOUND');
    const body = await readBody(req);
    if (typeof body.number === 'string' && body.number.trim()) {
      const nn = body.number.trim().slice(0, 16);
      if (store.state.tables.some((t) => t.id !== table.id && String(t.number).toLowerCase() === nn.toLowerCase())) {
        return sendError(res, 409, `Стол №${nn} уже существует`, 'TABLE_EXISTS');
      }
      table.number = nn;
    }
    if (typeof body.zone === 'string' && body.zone.trim()) table.zone = body.zone.trim().slice(0, 48);
    if (['rect', 'round', 'oval', 'square', 'booth'].includes(body.shape)) table.shape = body.shape;
    if (['auto', 'top_bottom', 'all_around', 'left_right', 'none'].includes(body.chairLayout)) table.chairLayout = body.chairLayout;
    if (body.capacity !== undefined) table.capacity = Math.max(1, Math.min(20, Math.round(Number(body.capacity || 2))));
    if (body.w !== undefined) table.w = Math.max(44, Math.min(240, Math.round(Number(body.w))));
    if (body.h !== undefined) table.h = Math.max(44, Math.min(180, Math.round(Number(body.h))));
    if (body.rotation !== undefined) table.rotation = ((Math.round(Number(body.rotation || 0)) % 360) + 360) % 360;
    if (typeof body.x === 'number') table.x = Math.max(10, Math.min(640, Math.round(body.x)));
    if (typeof body.y === 'number') table.y = Math.max(10, Math.min(400, Math.round(body.y)));
    if (typeof body.combinable === 'boolean') table.combinable = body.combinable;
    store.audit({ action: 'table.updated', entity: 'table', entityId: table.id, actor: auth.staff.name, actorId: auth.staff.id });
    store.broadcast('all', 'floor_updated', { layout: true });
    return sendJSON(res, 200, { table });
  }

  if (tableEditMatch && method === 'DELETE') {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const tid = tableEditMatch[1];
    const hasActiveVisit = (store.state.visits || []).some((v) => v.tableId === tid && v.status !== 'closed');
    if (hasActiveVisit) return sendError(res, 409, 'Нельзя удалить стол с активными гостями', 'TABLE_BUSY');
    store.state.tables = store.state.tables.filter((t) => t.id !== tid);
    store.audit({ action: 'table.deleted', entity: 'table', entityId: tid, actor: auth.staff.name, actorId: auth.staff.id });
    store.broadcast('all', 'floor_updated', { layout: true });
    return sendJSON(res, 200, { ok: true });
  }

  const tableStatusMatch = pathname.match(/^\/api\/crm\/tables\/([^/]+)\/status$/);
  if (method === 'PATCH' && tableStatusMatch) {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const table = store.state.tables.find((t) => t.id === tableStatusMatch[1]);
    if (!table) return sendError(res, 404, 'Стол не найден', 'NOT_FOUND');
    const body = await readBody(req);
    const allowed = ['free', 'yellow', 'green', 'red', 'out_of_service'];
    if (!allowed.includes(body.status)) return sendError(res, 400, 'Некорректный статус стола', 'INVALID_STATUS');
    const prev = table.status;
    table.status = body.status;
    const activeVisit = store.state.visits.find((v) => v.tableId === table.id && v.status !== 'closed');
    if (body.status === 'red' && activeVisit) activeVisit.status = 'billing';
    if (body.status === 'free' && activeVisit) {
      activeVisit.status = 'closed';
      activeVisit.closedAt = new Date().toISOString();
    }
    store.audit({ action: 'table.status_changed', entity: 'table', entityId: table.id, actor: auth.staff.name, actorId: auth.staff.id, reason: body.reason || `${prev} → ${body.status}` });
    store.broadcast('all', 'floor_updated', { tableId: table.id, status: table.status });
    return sendJSON(res, 200, { table });
  }

  // TRANSFER VISIT TO ANOTHER TABLE (2 clicks, linked to visit, NOT table number!)
  if (method === 'POST' && pathname === '/api/crm/tables/transfer') {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const body = await readBody(req);
    const fromTable = store.state.tables.find((t) => t.id === body.fromTableId);
    const toTable = store.state.tables.find((t) => t.id === body.toTableId);
    if (!fromTable || !toTable) return sendError(res, 404, 'Стол не найден', 'NOT_FOUND');
    if (toTable.status !== 'free') return sendError(res, 409, 'Целевой стол не свободен (красный/зелёный/жёлтый нельзя считать свободным)', 'TARGET_NOT_FREE');
    const visit = store.state.visits.find((v) => v.tableId === fromTable.id && v.status !== 'closed');
    if (!visit) return sendError(res, 400, 'На исходном столе нет активного визита', 'NO_ACTIVE_VISIT');

    const prevStatus = fromTable.status;
    visit.tableId = toTable.id;
    visit.tableNumber = toTable.number;
    visit.tableHistory.push({ tableId: toTable.id, tableNumber: toTable.number, at: new Date().toISOString(), by: auth.staff.name });
    for (const o of store.state.orders) {
      if (o.visitId === visit.id) { o.tableId = toTable.id; o.tableNumber = toTable.number; }
    }
    toTable.status = prevStatus;
    fromTable.status = 'free';
    store.audit({ action: 'table.transferred', entity: 'visit', entityId: visit.id, actor: auth.staff.name, actorId: auth.staff.id, reason: `Пересадка: стол ${fromTable.number} → ${toTable.number}` });
    return sendJSON(res, 200, { visit, fromTable, toTable });
  }

  // MERGE TABLES
  if (method === 'POST' && pathname === '/api/crm/tables/merge') {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const body = await readBody(req);
    const tA = store.state.tables.find((t) => t.id === body.tableAId);
    const tB = store.state.tables.find((t) => t.id === body.tableBId);
    if (!tA || !tB || tA.id === tB.id) return sendError(res, 400, 'Выберите два разных стола', 'INVALID_TABLES');
    if (!tA.combinable || !tB.combinable) return sendError(res, 400, 'Один из столов не поддерживает объединение', 'NOT_COMBINABLE');
    tA.combinedWith = tB.number;
    tB.combinedWith = tA.number;
    store.audit({ action: 'table.merged', entity: 'table', entityId: `${tA.id}+${tB.id}`, actor: auth.staff.name, actorId: auth.staff.id, reason: `Объединены столы ${tA.number} и ${tB.number}` });
    return sendJSON(res, 200, { tables: [tA, tB] });
  }

  // CREATE WALK-IN VISIT
  if (method === 'POST' && pathname === '/api/crm/visits/walk-in') {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const body = await readBody(req);
    const table = store.state.tables.find((t) => t.id === body.tableId);
    if (!table) return sendError(res, 404, 'Стол не найден', 'NOT_FOUND');
    if (table.status === 'red' || table.status === 'green') return sendError(res, 409, 'Стол занят', 'TABLE_BUSY');
    const visit = {
      id: store.id('v'),
      tableId: table.id,
      tableNumber: table.number,
      bookingId: null,
      guestId: null,
      guestName: String(body.guestName || `Гости стола ${table.number}`),
      shiftName: getShiftName(new Date()),
      status: 'active',
      arrivedAt: new Date().toISOString(),
      closedAt: null,
      source: 'staff',
      author: auth.staff.name,
      tableHistory: [{ tableId: table.id, tableNumber: table.number, at: new Date().toISOString(), by: auth.staff.name }],
    };
    store.state.visits.unshift(visit);
    table.status = 'green';
    store.audit({ action: 'visit.walk_in', entity: 'visit', entityId: visit.id, actor: auth.staff.name, actorId: auth.staff.id, details: { tableNumber: table.number } });
    return sendJSON(res, 201, { visit });
  }

  // BOOKINGS (C-04, C-05)
  if (method === 'GET' && pathname === '/api/crm/bookings') {
    if (!requirePerm(res, auth, 'bookings.view')) return;
    const revealPii = query.get('revealPii') === '1';
    if (revealPii && !requirePerm(res, auth, 'pii.view')) return;
    if (revealPii) {
      store.audit({ action: 'pii.viewed', entity: 'bookings', entityId: 'list', actor: auth.staff.name, actorId: auth.staff.id, reason: 'Просмотр полных номеров телефонов броней' });
    }
    const bookings = store.state.bookings.map((b) => ({
      ...b,
      phone: revealPii ? b.phone : store.maskPhone(b.phone),
      phoneMasked: store.maskPhone(b.phone),
      noShowHistory: store.state.bookings.filter((x) => x.phone === b.phone && x.status === 'no_show').length,
    }));
    return sendJSON(res, 200, { bookings });
  }

  const bookingActionMatch = pathname.match(/^\/api\/crm\/bookings\/([^/]+)\/(confirm|arrive|complete|cancel|no-show|deposit|contact-attempt)$/);
  if (method === 'POST' && bookingActionMatch) {
    const [, bookingId, action] = bookingActionMatch;
    const perm = action === 'deposit' ? 'bookings.deposit' : 'bookings.manage';
    if (!requirePerm(res, auth, perm)) return;
    const booking = store.state.bookings.find((b) => b.id === bookingId);
    if (!booking) return sendError(res, 404, 'Бронь не найдена', 'NOT_FOUND');
    const body = await readBody(req);
    const table = store.state.tables.find((t) => t.id === booking.tableId);

    if (action === 'confirm') {
      booking.status = 'confirmed';
    } else if (action === 'arrive') {
      booking.status = 'arrived';
      const visit = {
        id: store.id('v'),
        tableId: booking.tableId,
        tableNumber: booking.tableNumber,
        bookingId: booking.id,
        guestId: booking.guestId,
        guestName: booking.guestName,
        shiftName: getShiftName(new Date()),
        status: 'active',
        arrivedAt: new Date().toISOString(),
        closedAt: null,
        source: 'staff',
        author: auth.staff.name,
        tableHistory: [{ tableId: booking.tableId, tableNumber: booking.tableNumber, at: new Date().toISOString(), by: auth.staff.name }],
      };
      store.state.visits.unshift(visit);
      if (table) table.status = 'green';
      if (booking.preorderOrderId) {
        const ord = store.state.orders.find((o) => o.id === booking.preorderOrderId);
        if (ord) { ord.visitId = visit.id; ord.waiterAccepted = true; ord.waiterAcceptedBy = auth.staff.name; }
      }
    } else if (action === 'complete') {
      booking.status = 'completed';
    } else if (action === 'cancel') {
      booking.status = 'cancelled_venue';
    } else if (action === 'no-show') {
      // NEVER auto-release or auto-delete! Notify management (Section 5.2, AC #3)
      booking.status = 'no_show';
      booking.noShowNotified = true;
      store.state.notifications.unshift({
        id: store.id('ntf'),
        level: 'warning',
        text: `Неявка по брони ${booking.code} (${booking.guestName}, стол ${booking.tableNumber}). Стол НЕ освобождён автоматически — решение за руководством.`,
        at: new Date().toISOString(),
      });
    } else if (action === 'deposit') {
      // Offline deposit mark ONLY — NO card data stored (Q-04, C-05)
      booking.deposit = {
        required: true,
        confirmed: true,
        amount: Number(body.amount || 0),
        confirmedBy: auth.staff.name,
        confirmedAt: new Date().toISOString(),
      };
    } else if (action === 'contact-attempt') {
      booking.contactAttempts = booking.contactAttempts || [];
      booking.contactAttempts.push({
        at: new Date().toISOString(),
        by: auth.staff.name,
        channel: body.channel || 'Звонок',
        reached: Boolean(body.reached),
        note: body.note || '',
      });
      // C-07: after 2 failed attempts for preorder allergy -> flag "Требует подтверждения при прибытии"
      const failedCount = booking.contactAttempts.filter((a) => !a.reached).length;
      if (failedCount >= 2 && !body.reached) {
        booking.requiresArrivalConfirmation = true;
      }
    }
    store.audit({
      action: `booking.${action}`,
      entity: 'booking',
      entityId: booking.id,
      actor: auth.staff.name,
      actorId: auth.staff.id,
      reason: body.reason || body.note || action,
      details: action === 'deposit' ? { amount: booking.deposit.amount } : undefined,
    });
    return sendJSON(res, 200, { booking: { ...booking, phone: store.maskPhone(booking.phone) } });
  }

  // ORDERS & KDS (C-06, C-07, C-09)
  if (method === 'GET' && pathname === '/api/crm/orders') {
    if (!requirePerm(res, auth, 'orders.view')) return;
    const dept = query.get('department'); // kitchen | bar | hookah
    if (dept === 'kitchen' && !auth.perms.has('kds.kitchen') && !auth.perms.has('orders.accept')) return sendError(res, 403, 'Нет доступа к кухне', 'FORBIDDEN');
    if (dept === 'bar' && !auth.perms.has('kds.bar') && !auth.perms.has('orders.accept')) return sendError(res, 403, 'Нет доступа к бару', 'FORBIDDEN');
    if (dept === 'hookah' && !auth.perms.has('kds.hookah') && !auth.perms.has('orders.accept')) return sendError(res, 403, 'Нет доступа к кальянной', 'FORBIDDEN');

    const orders = store.state.orders
      .map((o) => {
        const filteredItems = dept ? o.items.filter((i) => i.department === dept) : o.items;
        if (dept && filteredItems.length === 0) return null;
        // KDS only receives waiter-accepted dine_in orders (Q-02)
        if (dept && o.kind === 'dine_in' && !o.waiterAccepted) return null;
        return { ...o, items: filteredItems };
      })
      .filter(Boolean);
    return sendJSON(res, 200, { orders });
  }

  // Create order by staff (C-09: source=staff, stop-list re-checked!)
  if (method === 'POST' && pathname === '/api/crm/orders') {
    if (!requirePerm(res, auth, 'orders.create')) return;
    const body = await readBody(req);
    const table = store.state.tables.find((t) => t.id === body.tableId || t.number === String(body.tableNumber));
    if (!table) return sendError(res, 404, 'Стол не найден', 'NOT_FOUND');
    const checked = validateAndSnapshotOrderItems(store, body.items || [], { age18Confirmed: Boolean(body.age18Confirmed ?? true) });
    if (!checked.ok) return sendError(res, checked.status || 409, checked.message, checked.code, checked.unavailable);

    let visit = store.state.visits.find((v) => v.tableId === table.id && v.status !== 'closed');
    if (!visit) {
      visit = {
        id: store.id('v'),
        tableId: table.id,
        tableNumber: table.number,
        bookingId: null,
        guestId: null,
        guestName: `Гости стола ${table.number}`,
        shiftName: getShiftName(new Date()),
        status: 'active',
        arrivedAt: new Date().toISOString(),
        closedAt: null,
        source: 'staff',
        author: auth.staff.name,
        tableHistory: [{ tableId: table.id, tableNumber: table.number, at: new Date().toISOString(), by: auth.staff.name }],
      };
      store.state.visits.unshift(visit);
      table.status = 'green';
    }
    const hasAllergy = checked.items.some((i) => i.allergy && (i.allergy.allergens?.length || i.allergy.reaction));
    const order = {
      id: store.id('o'),
      visitId: visit.id,
      bookingId: null,
      guestId: null,
      tableId: table.id,
      tableNumber: table.number,
      kind: 'dine_in',
      source: 'staff',
      author: auth.staff.name,
      orderComment: store.sanitizeForAI(body.orderComment || '', 400),
      waiterAccepted: true,
      waiterAcceptedBy: auth.staff.name,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      allergyFlag: hasAllergy,
      allergyConfirmed: !hasAllergy,
      allergyConfirmedBy: null,
      allergyConfirmedAt: null,
      items: checked.items,
    };
    store.state.orders.unshift(order);
    store.audit({ action: 'order.staff_created', entity: 'order', entityId: order.id, actor: auth.staff.name, actorId: auth.staff.id, source: 'staff', details: { tableNumber: table.number, hasAllergy } });
    return sendJSON(res, 201, { order });
  }

  // Waiter accepts guest order (Q-02)
  const acceptMatch = pathname.match(/^\/api\/crm\/orders\/([^/]+)\/accept$/);
  if (method === 'POST' && acceptMatch) {
    if (!requirePerm(res, auth, 'orders.accept')) return;
    const order = store.state.orders.find((o) => o.id === acceptMatch[1]);
    if (!order) return sendError(res, 404, 'Заказ не найден', 'NOT_FOUND');
    // Re-check stop-list before accepting to KDS (G-07)
    const stopped = order.items.filter((i) => !i.cancelled && store.state.menu.find((m) => m.id === i.menuId)?.stopList);
    if (stopped.length > 0) {
      return sendError(res, 409, 'В заказе есть позиции из стоп-листа. Сообщите гостю лично и скорректируйте заказ.', 'STOP_LIST_CONFLICT', stopped.map((s) => s.name));
    }
    order.waiterAccepted = true;
    order.waiterAcceptedBy = auth.staff.name;
    order.updatedAt = new Date().toISOString();
    store.audit({ action: 'order.accepted_by_waiter', entity: 'order', entityId: order.id, actor: auth.staff.name, actorId: auth.staff.id });
    return sendJSON(res, 200, { order });
  }

  // Confirm allergy (C-07, AC #4: chef / shift lead ONLY)
  const allergyConfirmMatch = pathname.match(/^\/api\/crm\/orders\/([^/]+)\/confirm-allergy$/);
  if (method === 'POST' && allergyConfirmMatch) {
    if (!requirePerm(res, auth, 'allergy.confirm')) return;
    const order = store.state.orders.find((o) => o.id === allergyConfirmMatch[1]);
    if (!order) return sendError(res, 404, 'Заказ не найден', 'NOT_FOUND');
    order.allergyConfirmed = true;
    order.allergyConfirmedBy = auth.staff.name;
    order.allergyConfirmedAt = new Date().toISOString();
    order.updatedAt = new Date().toISOString();
    // Also mark linked request as confirmed
    for (const r of store.state.requests) {
      if (r.orderId === order.id && r.hasAllergy) {
        r.status = 'confirmed';
        r.confirmedBy = auth.staff.name;
        r.confirmedAt = new Date().toISOString();
      }
    }
    store.audit({ action: 'order.allergy_confirmed', entity: 'order', entityId: order.id, actor: auth.staff.name, actorId: auth.staff.id, reason: 'Пищевая безопасность подтверждена человеком' });
    store.broadcast('crm', 'order_updated', { id: order.id, allergyConfirmed: true });
    return sendJSON(res, 200, { order });
  }

  // Modify order comment/item -> RESETS allergy confirmation! (Section 5.4, AC #4)
  const modifyOrderMatch = pathname.match(/^\/api\/crm\/orders\/([^/]+)\/modify$/);
  if (method === 'POST' && modifyOrderMatch) {
    if (!requirePerm(res, auth, 'orders.create')) return;
    const order = store.state.orders.find((o) => o.id === modifyOrderMatch[1]);
    if (!order) return sendError(res, 404, 'Заказ не найден', 'NOT_FOUND');
    const body = await readBody(req);
    if (typeof body.orderComment === 'string') order.orderComment = store.sanitizeForAI(body.orderComment, 400);
    if (body.addMenuId) {
      const checked = validateAndSnapshotOrderItems(store, [{ menuId: body.addMenuId, qty: body.qty || 1, comment: body.comment || '', allergy: body.allergy }], { age18Confirmed: true });
      if (!checked.ok) return sendError(res, checked.status || 409, checked.message, checked.code, checked.unavailable);
      order.items.push(...checked.items);
      if (checked.items.some((i) => i.allergy)) order.allergyFlag = true;
    }
    // Reset confirmation on ANY change!
    if (order.allergyFlag) {
      order.allergyConfirmed = false;
      order.allergyConfirmedBy = null;
      order.allergyConfirmedAt = null;
    }
    for (const r of store.state.requests) {
      if (r.orderId === order.id && r.status === 'confirmed') {
        r.status = 'received';
        r.confirmedBy = null;
        r.confirmedAt = null;
      }
    }
    order.updatedAt = new Date().toISOString();
    store.audit({ action: 'order.modified_confirmation_reset', entity: 'order', entityId: order.id, actor: auth.staff.name, actorId: auth.staff.id, reason: body.reason || 'Изменение заказа сбросило подтверждение' });
    return sendJSON(res, 200, { order });
  }

  // Update order item status (KDS) — BLOCKED if unconfirmed allergy! (AC #4)
  const itemStatusMatch = pathname.match(/^\/api\/crm\/orders\/([^/]+)\/items\/([^/]+)\/status$/);
  if (method === 'PATCH' && itemStatusMatch) {
    const [, orderId, lineId] = itemStatusMatch;
    const order = store.state.orders.find((o) => o.id === orderId);
    if (!order) return sendError(res, 404, 'Заказ не найден', 'NOT_FOUND');
    const item = order.items.find((i) => i.lineId === lineId);
    if (!item) return sendError(res, 404, 'Позиция не найдена', 'NOT_FOUND');
    const needPerm = item.department === 'kitchen' ? 'kds.kitchen' : item.department === 'bar' ? 'kds.bar' : 'kds.hookah';
    if (!auth.perms.has(needPerm) && !auth.perms.has('orders.accept')) {
      return sendError(res, 403, `Нет прав на обновление статуса (${needPerm})`, 'FORBIDDEN');
    }
    const body = await readBody(req);
    if (order.allergyFlag && !order.allergyConfirmed && body.status === 'in_progress') {
      return sendError(res, 409, 'Заблокировано: заказ с аллергией НЕ запускается в работу без подтверждения шефа или старшего смены!', 'ALLERGY_CONFIRMATION_REQUIRED');
    }
    if (!['accepted', 'in_progress', 'cooking', 'ready', 'served', 'done', 'new'].includes(body.status)) {
      return sendError(res, 400, 'Некорректный статус позиции', 'INVALID_STATUS');
    }
    item.status = body.status;
    order.updatedAt = new Date().toISOString();
    store.audit({ action: 'order_item.status_changed', entity: 'order', entityId: order.id, actor: auth.staff.name, actorId: auth.staff.id, details: { item: item.name, status: body.status } });
    store.broadcast('all', 'order_updated', { id: order.id, lineId, status: body.status });
    return sendJSON(res, 200, { order });
  }

  // Toggle hookah coals flag (C-06 internal hookah status)
  const coalsMatch = pathname.match(/^\/api\/crm\/orders\/([^/]+)\/items\/([^/]+)\/hookah-coals$/);
  if (method === 'POST' && coalsMatch) {
    if (!requirePerm(res, auth, 'kds.hookah')) return;
    const [, orderId, lineId] = coalsMatch;
    const order = store.state.orders.find((o) => o.id === orderId);
    const item = order?.items.find((i) => i.lineId === lineId);
    if (!item || !item.hookah) return sendError(res, 404, 'Позиция кальянной не найдена', 'NOT_FOUND');
    item.hookah.needsCoals = !item.hookah.needsCoals;
    store.save();
    return sendJSON(res, 200, { item });
  }

  // Cancel sent item (Section 4, AC #7: requires orders.cancel_sent + MANDATORY reason + audit log!)
  const cancelItemMatch = pathname.match(/^\/api\/crm\/orders\/([^/]+)\/items\/([^/]+)\/cancel$/);
  if (method === 'POST' && cancelItemMatch) {
    if (!requirePerm(res, auth, 'orders.cancel_sent')) return;
    const body = await readBody(req);
    const reason = String(body.reason || '').trim();
    if (reason.length < 3) return sendError(res, 400, 'Обязательно укажите причину отмены позиции после отправки', 'REASON_REQUIRED');
    const [, orderId, lineId] = cancelItemMatch;
    const order = store.state.orders.find((o) => o.id === orderId);
    const item = order?.items.find((i) => i.lineId === lineId);
    if (!item) return sendError(res, 404, 'Позиция не найдена', 'NOT_FOUND');
    const prevStatus = item.status;
    item.cancelledAtStage = (prevStatus === 'in_progress' || prevStatus === 'cooking' || prevStatus === 'ready' || prevStatus === 'served') ? 'after_cook' : 'before_cook';
    item.cancelled = true;
    item.status = 'cancelled';
    item.cancelReason = reason;
    order.updatedAt = new Date().toISOString();
    store.recordAntiFraud({ action: 'order_item.cancelled_after_send', entity: 'order', entityId: order.id, actor: auth.staff.name, actorId: auth.staff.id, reason, details: { item: item.name, stage: item.cancelledAtStage, unitPrice: item.unitPrice } });
    store.audit({ action: 'order_item.cancelled_after_send', entity: 'order', entityId: order.id, actor: auth.staff.name, actorId: auth.staff.id, reason, details: { item: item.name, stage: item.cancelledAtStage, unitPrice: item.unitPrice } });
    return sendJSON(res, 200, { order });
  }

  // REQUESTS STATUS (Section 5.4: sent -> received -> read -> confirmed | staff_will_contact)
  if (method === 'GET' && pathname === '/api/crm/requests') {
    if (!requirePerm(res, auth, 'orders.view')) return;
    return sendJSON(res, 200, { requests: store.state.requests });
  }

  const reqActionMatch = pathname.match(/^\/api\/crm\/requests\/([^/]+)\/status$/);
  if (method === 'PATCH' && reqActionMatch) {
    if (!requirePerm(res, auth, 'orders.accept')) return;
    const reqObj = store.state.requests.find((r) => r.id === reqActionMatch[1]);
    if (!reqObj) return sendError(res, 404, 'Запрос не найден', 'NOT_FOUND');
    const body = await readBody(req);
    if (!['received', 'read', 'confirmed', 'staff_will_contact'].includes(body.status)) {
      return sendError(res, 400, 'Допустимы только статусы: received, read, confirmed, staff_will_contact (статуса отказа нет)', 'INVALID_STATUS');
    }
    if (body.status === 'confirmed' && reqObj.hasAllergy && !auth.perms.has('allergy.confirm')) {
      return sendError(res, 403, 'Подтвердить запрос с аллергией может только шеф или старший смены', 'ALLERGY_PERM_REQUIRED');
    }
    reqObj.status = body.status;
    if (body.status === 'read') { reqObj.readBy = auth.staff.name; reqObj.readAt = new Date().toISOString(); }
    if (body.status === 'confirmed') { reqObj.confirmedBy = auth.staff.name; reqObj.confirmedAt = new Date().toISOString(); }
    store.audit({ action: `request.${body.status}`, entity: 'request', entityId: reqObj.id, actor: auth.staff.name, actorId: auth.staff.id });
    return sendJSON(res, 200, { request: reqObj });
  }

  // CHECKS & MANUAL ADJUSTMENT (Section 4, AC #7)
  if (method === 'GET' && pathname === '/api/crm/checks') {
    if (!requirePerm(res, auth, 'finance.view')) return;
    store.audit({ action: 'finance.viewed', entity: 'checks', entityId: 'list', actor: auth.staff.name, actorId: auth.staff.id });
    return sendJSON(res, 200, { checks: store.state.checks });
  }

  const checkAdjustMatch = pathname.match(/^\/api\/crm\/checks\/([^/]+)\/adjust$/);
  if (method === 'POST' && checkAdjustMatch) {
    if (!requirePerm(res, auth, 'checks.adjust')) return;
    const body = await readBody(req);
    const reason = String(body.reason || '').trim();
    if (reason.length < 3) return sendError(res, 400, 'Обязательно укажите причину корректировки чека', 'REASON_REQUIRED');
    const check = store.state.checks.find((c) => c.id === checkAdjustMatch[1]);
    if (!check) return sendError(res, 404, 'Чек не найден', 'NOT_FOUND');
    const delta = Number(body.delta || 0);
    const adj = { at: new Date().toISOString(), by: auth.staff.name, delta, reason };
    check.manualAdjustments.push(adj);
    check.total = Number((Number(check.total) + delta).toFixed(2));
    await posAdapter.pushAdjustment(check, adj);
    store.recordAntiFraud({ action: 'check.manual_adjusted', entity: 'check', entityId: check.id, actor: auth.staff.name, actorId: auth.staff.id, reason, details: { delta, newTotal: check.total } });
    store.audit({ action: 'check.manual_adjusted', entity: 'check', entityId: check.id, actor: auth.staff.name, actorId: auth.staff.id, reason, details: { delta, newTotal: check.total } });
    return sendJSON(res, 200, { check });
  }

  // MENU, STOP-LIST, ALLERGENS, TECH CARDS (C-08)
  if (method === 'GET' && pathname === '/api/crm/menu') {
    if (!requirePerm(res, auth, 'menu.view')) return;
    return sendJSON(res, 200, { categories: store.state.categories, items: store.state.menu });
  }

  const stopListMatch = pathname.match(/^\/api\/crm\/menu\/([^/]+)\/stoplist$/);
  if (method === 'POST' && stopListMatch) {
    if (!requirePerm(res, auth, 'menu.stoplist')) return;
    const item = store.state.menu.find((m) => m.id === stopListMatch[1]);
    if (!item) return sendError(res, 404, 'Позиция не найдена', 'NOT_FOUND');
    const body = await readBody(req);
    item.stopList = Boolean(body.stopList);
    item.stopListReason = String(body.reason || '').trim();
    item.stopListUpdatedAt = new Date().toISOString();
    store.audit({ action: item.stopList ? 'menu.stoplist_on' : 'menu.stoplist_off', entity: 'menu', entityId: item.id, actor: auth.staff.name, actorId: auth.staff.id, reason: item.stopListReason || item.name });
    store.broadcast('all', 'menu_updated', { id: item.id, stopList: item.stopList });
    return sendJSON(res, 200, { item });
  }

  const menuEditMatch = pathname.match(/^\/api\/crm\/menu\/([^/]+)$/);
  if (method === 'PATCH' && menuEditMatch) {
    if (!requirePerm(res, auth, 'menu.edit')) return;
    const item = store.state.menu.find((m) => m.id === menuEditMatch[1]);
    if (!item) return sendError(res, 404, 'Позиция не найдена', 'NOT_FOUND');
    const body = await readBody(req);
    if (typeof body.price === 'number' && body.price >= 0) item.price = Number(body.price.toFixed(2));
    if (typeof body.name === 'string' && body.name.trim()) item.name = body.name.trim().slice(0, 120);
    if (typeof body.image === 'string') item.image = body.image.trim() || null;
    if (typeof body.categoryId === 'string') {
      const cat = store.state.categories.find((c) => c.id === body.categoryId);
      if (cat) { item.categoryId = cat.id; item.categoryName = cat.name; item.department = cat.department; }
    }
    if (typeof body.techCard === 'string') { item.techCard = body.techCard; item.techCardUpdatedAt = new Date().toISOString(); }
    if (Array.isArray(body.allergens)) {
      item.allergens = body.allergens;
      // Editing allergens clears verification unless chef explicitly re-verifies
      if (!body.verifyByChef) item.verifiedByChef = false;
    }
    if (body.verifyByChef) {
      if (!auth.perms.has('menu.verify_allergens')) return sendError(res, 403, 'Только шеф-повар может подтверждать аллергены', 'FORBIDDEN');
      item.verifiedByChef = true;
      item.verifiedAt = new Date().toISOString();
      item.verifiedBy = auth.staff.name;
    }
    item.version = (item.version || 1) + 1;
    store.audit({ action: 'menu.updated', entity: 'menu', entityId: item.id, actor: auth.staff.name, actorId: auth.staff.id, details: { version: item.version, verifiedByChef: item.verifiedByChef } });
    return sendJSON(res, 200, { item });
  }

  // RECOMMENDATIONS (C-13, G-10: 7-day expiry)
  if (method === 'GET' && pathname === '/api/crm/recommendations') {
    if (!requirePerm(res, auth, 'menu.view')) return;
    return sendJSON(res, 200, { recommendations: store.getActiveRecommendations(), raw: store.state.recommendations });
  }

  if (method === 'POST' && pathname === '/api/crm/recommendations') {
    if (!requirePerm(res, auth, 'recommendations.manage')) return;
    const body = await readBody(req);
    const ids = Array.isArray(body.items) ? body.items.slice(0, 8) : [];
    const ttl = Number(store.state.settings.recommendationTtlDays || 7);
    store.state.recommendations = {
      items: ids,
      approvedBy: auth.staff.name,
      approvedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + ttl * 86400000).toISOString(),
    };
    store.audit({ action: 'recommendations.approved', entity: 'recommendations', entityId: 'weekly', actor: auth.staff.name, actorId: auth.staff.id, details: { count: ids.length, ttlDays: ttl } });
    store.broadcast('guest', 'recommendations_updated', { count: ids.length });
    return sendJSON(res, 200, { recommendations: store.getActiveRecommendations() });
  }

  // REVIEWS ANALYTICS & MODERATION (C-10, C-11)
  if (method === 'GET' && pathname === '/api/crm/reviews') {
    if (!requirePerm(res, auth, 'reviews.view')) return;
    return sendJSON(res, 200, {
      insights: aggregateReviewInsights(store),
      reviews: store.state.reviews.map((r) => ({
        ...r,
        // Never expose personal phones
        comment: r.deletedByGuest ? '[удалено автором — оценки учтены обезличенно]' : r.comment,
      })),
    });
  }

  const revModMatch = pathname.match(/^\/api\/crm\/reviews\/([^/]+)\/moderate$/);
  if (method === 'POST' && revModMatch) {
    if (!requirePerm(res, auth, 'reviews.moderate')) return;
    const rev = store.state.reviews.find((r) => r.id === revModMatch[1]);
    if (!rev) return sendError(res, 404, 'Отзыв не найден', 'NOT_FOUND');
    const body = await readBody(req);
    const reason = String(body.reason || '').trim();
    if (body.status === 'hidden' && reason.length < 3) {
      return sendError(res, 400, 'Укажите причину скрытия отзыва (нельзя удалять негатив без нарушения правил)', 'REASON_REQUIRED');
    }
    rev.moderationStatus = body.status === 'hidden' ? 'hidden' : 'published';
    rev.hiddenReason = reason;
    store.audit({ action: `review.moderated_${rev.moderationStatus}`, entity: 'review', entityId: rev.id, actor: auth.staff.name, actorId: auth.staff.id, reason });
    return sendJSON(res, 200, { review: rev });
  }

  const revReplyMatch = pathname.match(/^\/api\/crm\/reviews\/([^/]+)\/reply$/);
  if (method === 'POST' && revReplyMatch) {
    if (!requirePerm(res, auth, 'reviews.reply')) return;
    const rev = store.state.reviews.find((r) => r.id === revReplyMatch[1]);
    if (!rev) return sendError(res, 404, 'Отзыв не найден', 'NOT_FOUND');
    const body = await readBody(req);
    rev.venueReply = String(body.reply || '').trim().slice(0, 600);
    rev.venueReplyBy = auth.staff.name;
    rev.venueReplyAt = new Date().toISOString();
    store.audit({ action: 'review.replied', entity: 'review', entityId: rev.id, actor: auth.staff.name, actorId: auth.staff.id });
    return sendJSON(res, 200, { review: rev });
  }

  // DOCUMENT VAULT (C-12, AC #9)
  if (method === 'GET' && pathname === '/api/crm/documents') {
    if (!requirePerm(res, auth, 'documents.view')) return;
    const docs = store.state.documents.map((d) => ({
      id: d.id,
      title: d.title,
      department: d.department,
      folder: d.folder,
      version: d.version,
      confidential: d.confidential,
      hasAccess: auth.perms.has(d.requiredPermission),
      approverRole: d.approverRole,
      retentionDays: d.retentionDays,
      history: d.history,
    }));
    const accessRequests = store.state.documentAccessRequests.filter((ar) => auth.perms.has('documents.approve_access') || ar.requesterId === auth.staff.id);
    return sendJSON(res, 200, { documents: docs, accessRequests });
  }

  // AI document search (ACL checked BEFORE content access! AC #9)
  if (method === 'GET' && pathname === '/api/crm/documents/search') {
    if (!requirePerm(res, auth, 'documents.view')) return;
    const result = searchDocumentsWithACL(store, auth.perms, query.get('q') || '');
    return sendJSON(res, 200, result);
  }

  const docViewMatch = pathname.match(/^\/api\/crm\/documents\/([^/]+)$/);
  if (method === 'GET' && docViewMatch) {
    if (!requirePerm(res, auth, 'documents.view')) return;
    const doc = store.state.documents.find((d) => d.id === docViewMatch[1]);
    if (!doc) return sendError(res, 404, 'Документ не найден', 'NOT_FOUND');

    // Check direct permission OR approved non-expired access request within open limit!
    let accessGranted = auth.perms.has(doc.requiredPermission);
    if (!accessGranted) {
      const ar = store.state.documentAccessRequests.find((x) =>
        x.docId === doc.id && x.requesterId === auth.staff.id && x.status === 'approved' &&
        new Date(x.expiresAt).getTime() > Date.now() && x.opensUsed < x.maxOpens
      );
      if (ar) {
        ar.opensUsed += 1;
        accessGranted = true;
      }
    }
    if (!accessGranted) {
      return sendError(res, 403, 'Нет прав доступа к этому документу. Отправьте запрос на доступ.', 'DOCUMENT_ACCESS_DENIED');
    }
    store.audit({ action: 'document.viewed', entity: 'document', entityId: doc.id, actor: auth.staff.name, actorId: auth.staff.id });
    return sendJSON(res, 200, {
      document: doc,
      watermark: `${auth.staff.name} · ${new Date().toLocaleString('ru-RU')}`,
      canDownload: auth.perms.has('documents.download'),
      canCopy: auth.perms.has('documents.copy'),
    });
  }

  // Create new document version (never overwrites original!)
  const docVersionMatch = pathname.match(/^\/api\/crm\/documents\/([^/]+)\/version$/);
  if (method === 'POST' && docVersionMatch) {
    if (!requirePerm(res, auth, 'documents.manage')) return;
    const doc = store.state.documents.find((d) => d.id === docVersionMatch[1]);
    if (!doc) return sendError(res, 404, 'Документ не найден', 'NOT_FOUND');
    const body = await readBody(req);
    doc.version += 1;
    doc.content = String(body.content || doc.content);
    doc.history.push({ version: doc.version, createdAt: new Date().toISOString(), author: auth.staff.name, note: body.note || 'Новая редакция (на согласовании)' });
    store.audit({ action: 'document.new_version', entity: 'document', entityId: doc.id, actor: auth.staff.name, actorId: auth.staff.id, details: { version: doc.version } });
    return sendJSON(res, 200, { document: doc });
  }

  // Document access request & approval
  if (method === 'POST' && pathname === '/api/crm/documents/access-request') {
    if (!requirePerm(res, auth, 'documents.view')) return;
    const body = await readBody(req);
    const doc = store.state.documents.find((d) => d.id === body.docId);
    if (!doc) return sendError(res, 404, 'Документ не найден', 'NOT_FOUND');
    const ar = {
      id: store.id('dar'),
      docId: doc.id,
      docTitle: doc.title,
      requesterId: auth.staff.id,
      requesterName: auth.staff.name,
      reason: String(body.reason || 'Рабочая необходимость').slice(0, 200),
      status: 'pending',
      maxOpens: 3,
      opensUsed: 0,
      expiresAt: null,
      decidedBy: null,
      createdAt: new Date().toISOString(),
    };
    store.state.documentAccessRequests.unshift(ar);
    store.audit({ action: 'document.access_requested', entity: 'document', entityId: doc.id, actor: auth.staff.name, actorId: auth.staff.id, reason: ar.reason });
    return sendJSON(res, 201, { accessRequest: ar });
  }

  const darDecideMatch = pathname.match(/^\/api\/crm\/documents\/access-request\/([^/]+)\/decide$/);
  if (method === 'POST' && darDecideMatch) {
    if (!requirePerm(res, auth, 'documents.approve_access')) return;
    const ar = store.state.documentAccessRequests.find((x) => x.id === darDecideMatch[1]);
    if (!ar) return sendError(res, 404, 'Запрос не найден', 'NOT_FOUND');
    const body = await readBody(req);
    ar.status = body.approve ? 'approved' : 'denied';
    ar.decidedBy = auth.staff.name;
    if (body.approve) {
      ar.maxOpens = Number(body.maxOpens || 3);
      ar.expiresAt = new Date(Date.now() + Number(body.hours || 24) * 3600000).toISOString();
    }
    store.audit({ action: `document.access_${ar.status}`, entity: 'document', entityId: ar.docId, actor: auth.staff.name, actorId: auth.staff.id });
    return sendJSON(res, 200, { accessRequest: ar });
  }

  // OUTAGE MODE & SHIFT RECONCILIATION (C-16, AC #15, AC #17)
  if (method === 'POST' && pathname === '/api/crm/outage/toggle') {
    if (!requirePerm(res, auth, 'outage.manage')) return;
    const body = await readBody(req);
    const next = Boolean(body.outageMode);
    store.state.settings.outageMode = next;
    store.state.settings.outageStartedAt = next ? new Date().toISOString() : null;
    if (!next) {
      // Recovery: DO NOT send mass stale notifications! Allergy flags preserved!
      store.state.notifications.unshift({
        id: store.id('ntf'),
        level: 'info',
        text: 'Связь восстановлена. Массовая рассылка устаревших уведомлений заблокирована. Выполните сверку смены.',
        at: new Date().toISOString(),
      });
    }
    store.audit({ action: next ? 'outage.enabled' : 'outage.recovered', entity: 'system', entityId: 'outage', actor: auth.staff.name, actorId: auth.staff.id, reason: body.reason || (next ? 'Включён резервный бумажный режим' : 'Восстановление связи без массовой рассылки') });
    return sendJSON(res, 200, { outageMode: next });
  }

  if (method === 'POST' && pathname === '/api/crm/outage/reconcile') {
    if (!requirePerm(res, auth, 'outage.manage')) return;
    const body = await readBody(req);
    const rec = {
      id: store.id('rec'),
      at: new Date().toISOString(),
      by: auth.staff.name,
      closedVisitsCount: Number(body.closedVisitsCount || 0),
      tablesSynced: Boolean(body.tablesSynced),
      allergyFlagsChecked: Boolean(body.allergyFlagsChecked),
      note: String(body.note || 'Сверка смены выполнена после восстановления').slice(0, 300),
    };
    store.state.reconciliations.unshift(rec);
    store.audit({ action: 'outage.shift_reconciled', entity: 'reconciliation', entityId: rec.id, actor: auth.staff.name, actorId: auth.staff.id, reason: rec.note });
    return sendJSON(res, 201, { reconciliation: rec });
  }

  // ROLES AS DATA (Section 4 & Q-17)
  if (method === 'GET' && pathname === '/api/crm/roles') {
    if (!requirePerm(res, auth, 'roles.manage')) return;
    return sendJSON(res, 200, { roles: store.state.roles, allPermissions: store.state.allPermissions });
  }

  const roleMatch = pathname.match(/^\/api\/crm\/roles\/([^/]+)$/);
  if (method === 'PATCH' && roleMatch) {
    if (!requirePerm(res, auth, 'roles.manage')) return;
    const role = store.state.roles.find((r) => r.id === roleMatch[1]);
    if (!role) return sendError(res, 404, 'Роль не найдена', 'NOT_FOUND');
    if (role.isSystem && !auth.staff.roles.includes('owner')) {
      return sendError(res, 403, 'Только владелец может изменять системную роль', 'FORBIDDEN');
    }
    const body = await readBody(req);
    if (Array.isArray(body.permissions)) {
      role.permissions = body.permissions.filter((p) => store.state.allPermissions.includes(p));
    }
    if (typeof body.requires2FA === 'boolean') role.requires2FA = body.requires2FA;
    store.audit({ action: 'role.permissions_updated', entity: 'role', entityId: role.id, actor: auth.staff.name, actorId: auth.staff.id, details: { count: role.permissions.length } });
    return sendJSON(res, 200, { role });
  }

  // STAFF MANAGEMENT & TERMINATION
  if (method === 'GET' && pathname === '/api/crm/staff') {
    if (!requirePerm(res, auth, 'staff.manage')) return;
    return sendJSON(res, 200, { staff: store.state.staff.map((u) => safeStaff(u, store)) });
  }

  // HIERARCHY-AWARE STAFF PROFILES DIRECTORY (available to ALL authenticated staff!)
  if (method === 'GET' && pathname === '/api/crm/staff/profiles') {
    const viewerLevel = getStaffLevel(auth.staff);
    const profiles = (store.state.staff || [])
      .map((u) => buildStaffProfileView(u, auth.staff, auth.perms, store))
      .sort((a, b) => b.rankLevel - a.rankLevel || a.name.localeCompare(b.name));
    return sendJSON(res, 200, { viewerLevel, viewerId: auth.staff.id, profiles });
  }

  // SELF PROFILE GET & EDIT (accessible to EVERY staff position, regardless of rank!)
  if (method === 'GET' && pathname === '/api/crm/me/profile') {
    return sendJSON(res, 200, {
      profile: buildStaffProfileView(auth.staff, auth.staff, auth.perms, store),
    });
  }

  if (method === 'PATCH' && pathname === '/api/crm/me/profile') {
    const body = await readBody(req, 1024 * 1024);
    const { patch, error } = validateProfileFields(body, { isManagerEdit: false });
    if (error) return sendError(res, 400, error, 'INVALID_PROFILE');
    Object.assign(auth.staff, patch);
    if (patch.firstName !== undefined || patch.lastName !== undefined) {
      const full = `${auth.staff.firstName || ''} ${auth.staff.lastName || ''}`.trim();
      if (full) auth.staff.name = full;
    }
    store.audit({ action: 'staff.self_profile_updated', entity: 'staff', entityId: auth.staff.id, actor: auth.staff.name, actorId: auth.staff.id, details: { fields: Object.keys(patch).filter((k) => k !== 'photo'), photoUpdated: patch.photo !== undefined } });
    return sendJSON(res, 200, {
      profile: buildStaffProfileView(auth.staff, auth.staff, auth.perms, store),
      staff: safeStaff(auth.staff, store),
    });
  }

  // VIEW / EDIT SPECIFIC STAFF PROFILE (strictly filtered by hierarchy!)
  const staffProfMatch = pathname.match(/^\/api\/crm\/staff\/([^/]+)\/profile$/);
  if (staffProfMatch && method === 'GET') {
    const target = (store.state.staff || []).find((s) => s.id === staffProfMatch[1]);
    if (!target) return sendError(res, 404, 'Сотрудник не найден', 'NOT_FOUND');
    return sendJSON(res, 200, {
      profile: buildStaffProfileView(target, auth.staff, auth.perms, store),
    });
  }

  if (staffProfMatch && method === 'PATCH') {
    const target = (store.state.staff || []).find((s) => s.id === staffProfMatch[1]);
    if (!target) return sendError(res, 404, 'Сотрудник не найден', 'NOT_FOUND');
    const isSelf = target.id === auth.staff.id;
    const viewerLevel = getStaffLevel(auth.staff);
    const targetLevel = getStaffLevel(target);
    const isHrAdmin = auth.perms.has('staff.manage') || auth.perms.has('roles.manage');
    if (!isSelf && !(isHrAdmin && viewerLevel > targetLevel)) {
      return sendError(res, 403, 'Недостаточно уровня иерархии для редактирования профиля этого сотрудника', 'HIERARCHY_FORBIDDEN');
    }
    const body = await readBody(req, 1024 * 1024);
    const { patch, error } = validateProfileFields(body, { isManagerEdit: !isSelf && isHrAdmin });
    if (error) return sendError(res, 400, error, 'INVALID_PROFILE');
    Object.assign(target, patch);
    if (patch.firstName !== undefined || patch.lastName !== undefined) {
      const full = `${target.firstName || ''} ${target.lastName || ''}`.trim();
      if (full) target.name = full;
    }
    store.audit({ action: isSelf ? 'staff.self_profile_updated' : 'staff.profile_updated_by_manager', entity: 'staff', entityId: target.id, actor: auth.staff.name, actorId: auth.staff.id, details: { fields: Object.keys(patch).filter((k) => k !== 'photo') } });
    return sendJSON(res, 200, {
      profile: buildStaffProfileView(target, auth.staff, auth.perms, store),
    });
  }

  const staffToggleMatch = pathname.match(/^\/api\/crm\/staff\/([^/]+)\/active$/);
  if (method === 'PATCH' && staffToggleMatch) {
    if (!requirePerm(res, auth, 'staff.manage')) return;
    const u = store.state.staff.find((s) => s.id === staffToggleMatch[1]);
    if (!u) return sendError(res, 404, 'Сотрудник не найден', 'NOT_FOUND');
    const body = await readBody(req);
    u.active = Boolean(body.active);
    if (!u.active) {
      // Immediately terminate active sessions! (Section 4)
      for (const [tok, sess] of store.sessions.entries()) {
        if (sess.type === 'staff' && sess.userId === u.id) store.sessions.delete(tok);
      }
    }
    store.audit({ action: u.active ? 'staff.activated' : 'staff.deactivated', entity: 'staff', entityId: u.id, actor: auth.staff.name, actorId: auth.staff.id, reason: body.reason || '' });
    return sendJSON(res, 200, { staff: safeStaff(u, store) });
  }

  // SETTINGS & POS ADAPTER (Section 10, AC #18)
  if (method === 'GET' && pathname === '/api/crm/settings') {
    if (!requirePerm(res, auth, 'settings.manage')) return;
    return sendJSON(res, 200, {
      settings: store.state.settings,
      posAdapter: posAdapter.name,
      posSyncLog: store.state.posSyncLog.slice(0, 15),
      openQuestions: store.state.openQuestions,
    });
  }

  if (method === 'PATCH' && pathname === '/api/crm/settings') {
    if (!requirePerm(res, auth, 'settings.manage')) return;
    const body = await readBody(req);
    const allowedKeys = [
      'language', 'currency', 'timezone', 'slotDurationMinutes', 'holdMinutes', 'gracePeriodMinutes',
      'largePartyThreshold', 'maxActiveBookingsPerPhone', 'cancelDeadlineMinutes', 'preorderMinLeadMinutes',
      'preorderMaxPerSlot', 'dineInRequestSlaMinutes', 'preorderSlaMinutes', 'recommendationTtlDays',
      'reviewEditWindowMinutes', 'sessionTimeoutMinutes', 'aiEnabled', 'posSourceOfTruth',
      'ageRestrictionEnabled', 'floorRotation', 'depositPolicyNote',
    ];
    for (const k of allowedKeys) {
      if (body[k] !== undefined) store.state.settings[k] = body[k];
    }
    store.audit({ action: 'settings.updated', entity: 'settings', entityId: 'global', actor: auth.staff.name, actorId: auth.staff.id, details: body });
    return sendJSON(res, 200, { settings: store.state.settings });
  }

  if (method === 'POST' && pathname === '/api/crm/pos/sync') {
    if (!requirePerm(res, auth, 'settings.manage')) return;
    const m = await posAdapter.syncMenu(store);
    const c = await posAdapter.syncChecks(store);
    store.audit({ action: 'pos.synced', entity: 'pos', entityId: posAdapter.name, actor: auth.staff.name, actorId: auth.staff.id });
    return sendJSON(res, 200, { menuSync: m, checksSync: c, posSyncLog: store.state.posSyncLog.slice(0, 15) });
  }

  // AUDIT LOG (Section 4, AC #12)
  if (method === 'GET' && pathname === '/api/crm/audit') {
    if (!requirePerm(res, auth, 'audit.view')) return;
    const filter = (query.get('q') || '').trim().toLowerCase();
    const list = store.state.auditLog.filter((e) => !filter || e.action.toLowerCase().includes(filter) || e.actor.toLowerCase().includes(filter) || (e.reason || '').toLowerCase().includes(filter));
    return sendJSON(res, 200, { audit: list.slice(0, 200) });
  }

  // OPEN QUESTIONS (Section 12)
  if (method === 'GET' && pathname === '/api/crm/open-questions') {
    return sendJSON(res, 200, { openQuestions: store.state.openQuestions });
  }

  return sendError(res, 404, 'CRM API endpoint not found', 'NOT_FOUND');
}

module.exports = { handleCrmRoute };
