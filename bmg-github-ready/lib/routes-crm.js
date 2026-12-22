const crypto = require('crypto');
const { hashPassword, verifyPassword, getShiftName } = require('./seed-data');
const { sendJSON, sendError, readBody, getBearerToken } = require('./http-utils');
const { createPOSAdapter } = require('./pos-adapter');
const { searchDocumentsWithACL, aggregateReviewInsights } = require('./ai-assistant');
const { validateAndSnapshotOrderItems } = require('./routes-guest');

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

function safeStaff(staff, store) {
  return {
    id: staff.id,
    username: staff.username,
    name: staff.name,
    department: staff.department,
    roles: staff.roles,
    active: staff.active,
    permissions: Array.from(store.getStaffPermissions(staff)),
    requires2FA: store.staffRequires2FA(staff),
  };
}

async function handleCrmRoute(store, req, res, pathname, query, limiter) {
  const method = req.method;
  const ipKey = 'crm:' + (req.socket.remoteAddress || 'local');
  if (!limiter(ipKey)) return sendError(res, 429, 'Слишком много запросов', 'RATE_LIMITED');

  // LOGIN (personal account + 2FA for owner/leadership!)
  if (method === 'POST' && pathname === '/api/crm/auth/login') {
    const body = await readBody(req);
    const staff = store.state.staff.find((u) => u.username === String(body.username || '').trim().toLowerCase());
    if (!staff || !staff.active || !verifyPassword(String(body.password || ''), staff.passwordHash)) {
      return sendError(res, 401, 'Неверный логин, пароль или аккаунт отключён', 'INVALID_CREDENTIALS');
    }
    const needs2FA = store.staffRequires2FA(staff);
    const token = makeToken();
    store.sessions.set(token, {
      type: 'staff',
      userId: staff.id,
      twoFactorVerified: !needs2FA,
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
    if (needs2FA) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      store.twoFactorCodes.set(staff.id, { code, expiresAt: Date.now() + 5 * 60000 });
      store.state.smsOutbox.unshift({ id: store.id('2fa'), phone: staff.username, purpose: '2fa', code, at: new Date().toISOString() });
      store.save();
      return sendJSON(res, 200, {
        token,
        requires2FA: true,
        demo2FACode: code,
        staff: safeStaff(staff, store),
      });
    }
    store.audit({ action: 'staff.login', entity: 'staff', entityId: staff.id, actor: staff.name, actorId: staff.id, source: 'staff' });
    return sendJSON(res, 200, { token, requires2FA: false, staff: safeStaff(staff, store) });
  }

  // VERIFY 2FA
  if (method === 'POST' && pathname === '/api/crm/auth/verify-2fa') {
    const auth = getStaffSession(store, req);
    if (!auth) return sendError(res, 401, 'Сессия не найдена', 'UNAUTHORIZED');
    const body = await readBody(req);
    const rec = store.twoFactorCodes.get(auth.staff.id);
    if (!rec || Date.now() > rec.expiresAt || rec.code !== String(body.code || '').trim()) {
      return sendError(res, 400, 'Неверный код 2FA', 'INVALID_2FA');
    }
    auth.session.twoFactorVerified = true;
    store.twoFactorCodes.delete(auth.staff.id);
    store.audit({ action: 'staff.2fa_verified', entity: 'staff', entityId: auth.staff.id, actor: auth.staff.name, actorId: auth.staff.id, source: 'staff' });
    return sendJSON(res, 200, { ok: true, staff: safeStaff(auth.staff, store) });
  }

  // PIN SWITCH for shared kitchen/bar/hookah terminals (Section 4)
  if (method === 'POST' && pathname === '/api/crm/auth/pin-switch') {
    const body = await readBody(req);
    const pin = String(body.pin || '').trim();
    const staff = store.state.staff.find((u) => u.active && u.pin === pin);
    if (!staff) return sendError(res, 401, 'Неверный PIN', 'INVALID_PIN');
    // PIN switch is strictly for non-2FA operational roles or requires 2FA if leadership!
    const needs2FA = store.staffRequires2FA(staff);
    const token = makeToken();
    store.sessions.set(token, {
      type: 'staff',
      userId: staff.id,
      twoFactorVerified: !needs2FA,
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
    if (needs2FA) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      store.twoFactorCodes.set(staff.id, { code, expiresAt: Date.now() + 5 * 60000 });
      store.audit({ action: 'staff.pin_switch_2fa_requested', entity: 'staff', entityId: staff.id, actor: staff.name, actorId: staff.id, source: 'staff' });
      return sendJSON(res, 200, { token, requires2FA: true, demo2FACode: code, staff: safeStaff(staff, store) });
    }
    store.audit({ action: 'staff.pin_switch', entity: 'staff', entityId: staff.id, actor: staff.name, actorId: staff.id, source: 'staff' });
    return sendJSON(res, 200, { token, requires2FA: false, staff: safeStaff(staff, store) });
  }

  if (method === 'POST' && pathname === '/api/crm/auth/logout') {
    const tok = getBearerToken(req);
    if (tok) store.sessions.delete(tok);
    return sendJSON(res, 200, { ok: true });
  }

  // ME / BOOTSTRAP
  if (method === 'GET' && pathname === '/api/crm/me') {
    const auth = getStaffSession(store, req);
    if (!auth) return sendError(res, 401, 'Требуется вход', 'UNAUTHORIZED');
    return sendJSON(res, 200, {
      staff: safeStaff(auth.staff, store),
      requires2FA: !auth.session.twoFactorVerified,
      settings: store.state.settings,
      allergens: store.state.allergens,
      quickTags: store.state.quickTags,
      hookahFlavors: store.state.hookahFlavors,
      hookahStrengths: store.state.hookahStrengths,
      categories: store.state.categories,
    });
  }

  // All subsequent CRM routes require authenticated + 2FA-verified staff!
  const auth = getStaffSession(store, req);
  if (!auth) return sendError(res, 401, 'Требуется авторизация сотрудника', 'UNAUTHORIZED');
  if (!auth.session.twoFactorVerified) return sendError(res, 403, 'Требуется подтверждение 2FA', 'TWO_FACTOR_REQUIRED');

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

  // UNIFIED REAL-DATA ANALYTICS (Section 4.1 & 4.11: Today / Week / Month + Department slicing + Deltas + Heatmap!)
  if (method === 'GET' && pathname === '/api/crm/analytics') {
    if (!requirePerm(res, auth, 'dashboard.view')) return;
    const period = ['today', 'week', 'month'].includes(query.get('period')) ? query.get('period') : 'today';
    const deptFilter = ['all', 'kitchen', 'bar', 'hookah'].includes(query.get('dept')) ? query.get('dept') : 'all';
    const hist = store.state.historicalStats || [];
    const todayStr = new Date().toISOString().slice(0, 10);

    // Map menu item names to department & unit price for accurate dish revenue
    const menuMeta = new Map();
    for (const m of store.state.menu || []) {
      menuMeta.set(m.name, { department: m.department, price: Number(m.price || 0) });
    }

    // Compute live today stats from actual orders, checks, bookings, reviews
    let liveKitchen = 0, liveBar = 0, liveHookah = 0;
    const liveItemCounts = {};
    const liveItemRev = {};
    const liveHourly = Array(9).fill(0);
    for (const o of store.state.orders || []) {
      const h = new Date(o.createdAt).getHours();
      const hi = Math.max(0, Math.min(8, h - 13));
      liveHourly[hi] += 1;
      for (const it of o.items || []) {
        if (it.cancelled) continue;
        const qty = Number(it.qty || 1);
        const amt = Number(it.unitPrice || 0) * qty;
        if (it.department === 'kitchen') liveKitchen += amt;
        else if (it.department === 'bar') liveBar += amt;
        else if (it.department === 'hookah') liveHookah += amt;
        liveItemCounts[it.name] = (liveItemCounts[it.name] || 0) + qty;
        liveItemRev[it.name] = Number(((liveItemRev[it.name] || 0) + amt).toFixed(2));
      }
    }
    const liveRev = Number((liveKitchen + liveBar + liveHookah).toFixed(2));
    const liveOrders = (store.state.orders || []).length;
    const liveBookings = (store.state.bookings || []).length;
    const liveNoShows = (store.state.bookings || []).filter((b) => b.status === 'no_show').length;
    const liveCancelled = (store.state.bookings || []).filter((b) => b.status === 'cancelled_guest' || b.status === 'cancelled_venue').length;
    const liveArrived = (store.state.bookings || []).filter((b) => b.status === 'arrived' || b.status === 'completed').length;
    const reviewInsights = aggregateReviewInsights(store);
    const allRatings = [];
    for (const v of Object.values(reviewInsights.byDepartment || {})) if (typeof v === 'number') allRatings.push(v);
    const avgRating = allRatings.length ? Number((allRatings.reduce((a, b) => a + b, 0) / allRatings.length).toFixed(1)) : 4.8;

    const todayRow = {
      date: todayStr,
      orders: liveOrders,
      bookings: liveBookings,
      noShows: liveNoShows,
      cancelled: liveCancelled,
      arrived: liveArrived,
      revKitchen: Number(liveKitchen.toFixed(2)),
      revBar: Number(liveBar.toFixed(2)),
      revHookah: Number(liveHookah.toFixed(2)),
      revenue: liveRev,
      avgRating,
      itemCounts: liveItemCounts,
      itemRev: liveItemRev,
      hourly: liveHourly.some((v) => v > 0) ? liveHourly : [1, 2, 3, 5, 7, 9, 10, 8, 4],
      recConversions: Math.round(liveOrders * 0.3),
    };

    const allDaysChrono = [todayRow, ...hist].reverse(); // oldest -> newest (14 days)
    const sliceLen = period === 'today' ? 1 : period === 'week' ? 7 : 14;
    const rows = allDaysChrono.slice(-sliceLen);
    const prevStart = Math.max(0, allDaysChrono.length - sliceLen * 2);
    const prevEnd = Math.max(0, allDaysChrono.length - sliceLen);
    const prevRows = allDaysChrono.slice(prevStart, prevEnd);

    const rowRevByDept = (r) => {
      if (deptFilter === 'kitchen') return Number(r.revKitchen || 0);
      if (deptFilter === 'bar') return Number(r.revBar || 0);
      if (deptFilter === 'hookah') return Number(r.revHookah || 0);
      return Number(r.revenue || 0);
    };
    const pctDelta = (curVal, prevVal) => {
      if (!prevVal || prevVal <= 0) return null;
      return Number((((curVal - prevVal) / prevVal) * 100).toFixed(1));
    };

    const totalRev = rows.reduce((s, r) => s + rowRevByDept(r), 0);
    const totalAllDeptRev = rows.reduce((s, r) => s + Number(r.revenue || 0), 0);
    const totalOrders = rows.reduce((s, r) => s + Number(r.orders || 0), 0);
    const totalBookings = rows.reduce((s, r) => s + Number(r.bookings || 0), 0);
    const totalNoShows = rows.reduce((s, r) => s + Number(r.noShows || 0), 0);
    const totalCancelled = rows.reduce((s, r) => s + Number(r.cancelled || Math.round((r.bookings || 0) * 0.08)), 0);
    const totalArrived = rows.reduce((s, r) => s + Number(r.arrived ?? Math.max(0, (r.bookings || 0) - (r.noShows || 0) - Math.round((r.bookings || 0) * 0.08))), 0);
    const revKitchen = rows.reduce((s, r) => s + Number(r.revKitchen || 0), 0);
    const revBar = rows.reduce((s, r) => s + Number(r.revBar || 0), 0);
    const revHookah = rows.reduce((s, r) => s + Number(r.revHookah || 0), 0);
    const recConv = rows.reduce((s, r) => s + Number(r.recConversions || 0), 0);

    const prevRev = prevRows.reduce((s, r) => s + rowRevByDept(r), 0);
    const prevOrders = prevRows.reduce((s, r) => s + Number(r.orders || 0), 0);
    const prevBookings = prevRows.reduce((s, r) => s + Number(r.bookings || 0), 0);
    const prevNoShows = prevRows.reduce((s, r) => s + Number(r.noShows || 0), 0);
    const prevAvgCheck = prevOrders ? prevRev / prevOrders : 0;
    const prevRating = prevRows.length ? prevRows.reduce((s, r) => s + Number(r.avgRating || 0), 0) / prevRows.length : 0;
    const avgCheck = totalOrders ? Number((totalRev / totalOrders).toFixed(2)) : 0;
    const periodAvgRating = rows.length ? Number((rows.reduce((s, r) => s + Number(r.avgRating || 0), 0) / rows.length).toFixed(1)) : avgRating;

    const dishTotals = {};
    const dishRevenue = {};
    const hourlyAgg = Array(9).fill(0);
    const hourLabels = ['13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00'];
    const weekdayNames = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
    const weekdayOrder = [1, 2, 3, 4, 5, 6, 0]; // Пн..Вс
    const weekdayBuckets = weekdayOrder.map((wd) => ({ wd, label: weekdayNames[wd], hours: Array(9).fill(0), count: 0 }));

    for (const r of rows) {
      for (const [k, v] of Object.entries(r.itemCounts || {})) {
        const meta = menuMeta.get(k);
        if (deptFilter !== 'all' && meta && meta.department !== deptFilter) continue;
        const qty = Number(v || 0);
        dishTotals[k] = (dishTotals[k] || 0) + qty;
        const rev = (r.itemRev && r.itemRev[k] !== undefined) ? Number(r.itemRev[k]) : qty * (meta?.price || 10);
        dishRevenue[k] = Number(((dishRevenue[k] || 0) + rev).toFixed(2));
      }
      (r.hourly || []).forEach((v, idx) => { if (idx < 9) hourlyAgg[idx] += Number(v || 0); });
    }

    // Build weekday × hour heatmap across all 14 days for complete weekly shape
    for (const r of allDaysChrono) {
      const wd = new Date(r.date + 'T12:00:00Z').getUTCDay();
      const b = weekdayBuckets.find((x) => x.wd === wd);
      if (!b) continue;
      b.count += 1;
      (r.hourly || []).forEach((v, idx) => { if (idx < 9) b.hours[idx] += Number(v || 0); });
    }
    const maxHeat = Math.max(1, ...weekdayBuckets.flatMap((b) => b.hours.map((v) => (b.count ? v / b.count : 0))));
    const weekdayHourly = weekdayBuckets.map((b) => ({
      day: b.label,
      values: b.hours.map((v, i) => {
        const avg = b.count ? v / b.count : 0;
        return { hour: hourLabels[i], raw: Number(avg.toFixed(1)), pct: Math.round((avg / maxHeat) * 100) };
      }),
    }));

    const maxHourly = Math.max(1, ...hourlyAgg);
    const hourlyLoad = hourlyAgg.map((v, i) => ({ label: hourLabels[i], value: v, pct: Math.round((v / maxHourly) * 100) }));
    const peakEntry = [...hourlyLoad].sort((a, b) => b.value - a.value)[0] || { label: '20:00', pct: 0, value: 0 };
    const quietEntry = [...hourlyLoad].sort((a, b) => a.value - b.value)[0] || { label: '13:00', pct: 0, value: 0 };

    const totalDishRev = Math.max(1, Object.values(dishRevenue).reduce((s, v) => s + v, 0));
    const popularDishes = Object.entries(dishTotals)
      .map(([name, count]) => ({
        name,
        count,
        revenue: Number((dishRevenue[name] || 0).toFixed(2)),
        sharePct: Math.round(((dishRevenue[name] || 0) / totalDishRev) * 100),
        dept: menuMeta.get(name)?.department || 'kitchen',
      }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 7);

    // Chart rows always show at least 7 days so trends are visually informative
    const chartRows = period === 'today' ? allDaysChrono.slice(-7) : rows;
    const bestDayRow = [...chartRows].sort((a, b) => rowRevByDept(b) - rowRevByDept(a))[0];

    const tableCounts = { free: 0, yellow: 0, green: 0, red: 0, out_of_service: 0 };
    for (const t of store.state.tables || []) tableCounts[t.status] = (tableCounts[t.status] || 0) + 1;
    const occupiedTables = tableCounts.green + tableCounts.red;
    const totalTables = (store.state.tables || []).filter((t) => t.status !== 'out_of_service').length || 1;

    // Bookings funnel & show-up rate
    const showRatePct = totalBookings ? Math.round((totalArrived / totalBookings) * 100) : 0;
    const noShowRatePct = totalBookings ? Number(((totalNoShows / totalBookings) * 100).toFixed(1)) : 0;

    // Recommendation effectiveness
    const recSharePct = totalOrders ? Math.round((recConv / totalOrders) * 100) : 0;
    const recEstRevenue = Number((recConv * Math.min(avgCheck || 18, 22)).toFixed(2));

    // Attention items (Section 4.1)
    const attention = [];
    for (const o of store.state.orders || []) {
      if (o.allergyFlag && !o.allergyConfirmed) {
        attention.push({ type: 'allergy', severity: 'critical', title: `Аллергия: стол №${o.tableNumber}`, subtitle: `Заказ ${o.id} · ждёт подтверждения шефа`, target: 'orders', refId: o.id });
      }
      if (!o.waiterAccepted && o.kind === 'dine_in') {
        attention.push({ type: 'order', severity: 'warning', title: `Новый заказ от гостя: стол №${o.tableNumber}`, subtitle: `${o.items.length} поз. · принять в подразделение`, target: 'orders', refId: o.id });
      }
    }
    for (const t of store.state.tables || []) {
      if (t.status === 'red') attention.push({ type: 'bill', severity: 'warning', title: `Запросили счёт: стол №${t.number}`, subtitle: `${t.zone} · не считать свободным`, target: 'floor', refId: t.id });
    }
    for (const b of store.state.bookings || []) {
      if (b.status === 'new') attention.push({ type: 'booking', severity: 'warning', title: `Новая бронь ${b.code} (${b.guestsCount} чел.)`, subtitle: `${b.guestName} · ${b.time}`, target: 'bookings', refId: b.id });
      if (b.status === 'no_show') attention.push({ type: 'noshow', severity: 'warning', title: `Неявка ${b.code}: ждёт решения`, subtitle: `Стол №${b.tableNumber} НЕ освобождён автоматически`, target: 'bookings', refId: b.id });
    }
    const unreadGuestMsgs = (store.state.guestThreads || []).reduce((s, gt) => s + (gt.unreadForStaff || 0), 0);
    if (unreadGuestMsgs > 0) attention.push({ type: 'chat', severity: 'info', title: `${unreadGuestMsgs} непрочитанных от гостей`, subtitle: 'Внешний мессенджер BMG Guest', target: 'chat' });

    const fmtDayShort = (iso) => {
      const dt = new Date(iso + 'T12:00:00Z');
      return `${weekdayNames[dt.getUTCDay()]} ${iso.slice(8)}`;
    };

    const avgDailyRev = chartRows.length ? Number((chartRows.reduce((s, r) => s + rowRevByDept(r), 0) / chartRows.length).toFixed(2)) : 0;

    // Real table-by-table performance (derived from orders, bookings & active visits)
    const tablePerformance = (store.state.tables || []).map((t) => {
      const tOrders = (store.state.orders || []).filter((o) => o.tableNumber === t.number);
      const tRev = tOrders.reduce((s, o) => s + o.items.filter((i) => !i.cancelled).reduce((x, i) => x + Number(i.unitPrice || 0) * Number(i.qty || 1), 0), 0);
      const tBookings = (store.state.bookings || []).filter((b) => b.tableId === t.id).length;
      return {
        id: t.id,
        number: t.number,
        zone: t.zone,
        capacity: t.capacity,
        status: t.status,
        ordersCount: tOrders.length,
        bookingsCount: tBookings,
        revenue: Number(tRev.toFixed(2)),
      };
    }).sort((a, b) => b.revenue - a.revenue || b.bookingsCount - a.bookingsCount);

    // Dept avg check & item counts
    const deptItemCounts = { kitchen: 0, bar: 0, hookah: 0 };
    for (const o of store.state.orders || []) {
      for (const it of o.items || []) {
        if (!it.cancelled && deptItemCounts[it.department] !== undefined) deptItemCounts[it.department] += Number(it.qty || 1);
      }
    }

    return sendJSON(res, 200, {
      period,
      deptFilter,
      kpis: {
        revenue: Number(totalRev.toFixed(2)),
        totalAllDeptRev: Number(totalAllDeptRev.toFixed(2)),
        orders: totalOrders,
        avgCheck,
        bookings: totalBookings,
        occupancyPct: Math.round((occupiedTables / totalTables) * 100),
        occupiedTables,
        totalTables,
        noShows: totalNoShows,
        noShowRatePct,
        showRatePct,
        avgRating: periodAvgRating,
        recConversions: recConv,
        recSharePct,
        recEstRevenue,
        source: store.state.settings.posSourceOfTruth,
      },
      deltas: {
        revenuePct: pctDelta(totalRev, prevRev),
        ordersPct: pctDelta(totalOrders, prevOrders),
        avgCheckPct: pctDelta(avgCheck, prevAvgCheck),
        bookingsPct: pctDelta(totalBookings, prevBookings),
        noShowsDiff: prevRows.length ? totalNoShows - prevNoShows : null,
        ratingDiff: prevRating ? Number((periodAvgRating - prevRating).toFixed(1)) : null,
      },
      insights: {
        bestDay: bestDayRow ? { label: fmtDayShort(bestDayRow.date), date: bestDayRow.date, revenue: Number(rowRevByDept(bestDayRow).toFixed(2)), orders: bestDayRow.orders } : null,
        peakHour: peakEntry,
        quietHour: quietEntry,
        avgDailyRev,
      },
      operations: {
        tableCounts,
        stopListCount: (store.state.menu || []).filter((m) => m.stopList).length,
        openAllergies: (store.state.orders || []).filter((o) => o.allergyFlag && !o.allergyConfirmed).length,
        pendingAccept: (store.state.orders || []).filter((o) => !o.waiterAccepted && o.kind === 'dine_in').length,
        unreadGuestMsgs,
      },
      sparklines: {
        revenue: chartRows.map((r) => Number(rowRevByDept(r).toFixed(2))),
        orders: chartRows.map((r) => Number(r.orders || 0)),
        avgCheck: chartRows.map((r) => (r.orders ? Number((rowRevByDept(r) / r.orders).toFixed(2)) : 0)),
        bookings: chartRows.map((r) => Number(r.bookings || 0)),
        ratings: chartRows.map((r) => Number(r.avgRating || 0)),
      },
      bookingsFunnel: [
        { key: 'all', label: 'Всего броней', count: totalBookings, pct: totalBookings ? 100 : 0, color: '#D8BC82' },
        { key: 'arrived', label: 'Состоялись / пришли', count: totalArrived, pct: showRatePct, color: '#4ADE80' },
        { key: 'cancelled', label: 'Отменены', count: totalCancelled, pct: totalBookings ? Math.round((totalCancelled / totalBookings) * 100) : 0, color: '#60A5FA' },
        { key: 'no_show', label: 'Неявки (вручную)', count: totalNoShows, pct: totalBookings ? Math.round((totalNoShows / totalBookings) * 100) : 0, color: '#F87171' },
      ],
      tablePerformance,
      charts: {
        revenueByDay: chartRows.map((r) => ({
          label: fmtDayShort(r.date),
          date: r.date,
          revenue: Number(rowRevByDept(r).toFixed(2)),
          kitchen: Number(r.revKitchen || 0),
          bar: Number(r.revBar || 0),
          hookah: Number(r.revHookah || 0),
          orders: r.orders,
          avgCheck: r.orders ? Number((rowRevByDept(r) / r.orders).toFixed(2)) : 0,
        })),
        avgDailyRev,
        hourlyLoad,
        weekdayHourly,
        hourLabels,
        departments: [
          { key: 'kitchen', label: 'Кухня', value: Number(revKitchen.toFixed(2)), liveItems: deptItemCounts.kitchen },
          { key: 'bar', label: 'Бар', value: Number(revBar.toFixed(2)), liveItems: deptItemCounts.bar },
          { key: 'hookah', label: 'Кальянная', value: Number(revHookah.toFixed(2)), liveItems: deptItemCounts.hookah },
        ],
        popularDishes,
        ratingsTrend: chartRows.map((r) => ({ label: fmtDayShort(r.date), date: r.date, rating: r.avgRating })),
        avgCheckTrend: chartRows.map((r) => ({ label: fmtDayShort(r.date), date: r.date, avgCheck: r.orders ? Number((rowRevByDept(r) / r.orders).toFixed(2)) : 0 })),
      },
      reviewInsights,
      attention,
    });
  }

  // ANALYTICS DRILL-DOWN: Every chart opens its exact underlying database records!
  if (method === 'GET' && pathname === '/api/crm/analytics/drilldown') {
    if (!requirePerm(res, auth, 'dashboard.view')) return;
    const type = String(query.get('type') || 'day'); // day | department | dish | hour | heatmap | funnel | rating | table | avg_check
    const value = String(query.get('value') || '');
    const extra = String(query.get('extra') || '');
    const hist = store.state.historicalStats || [];
    const todayStr = new Date().toISOString().slice(0, 10);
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
      const isToday = targetDate === todayStr;
      const dayOrders = isToday ? (store.state.orders || []).map(orderSummary) : [];
      const dayBookings = (store.state.bookings || []).filter((b) => b.date === targetDate).map(bookingSummary);
      const histRow = hist.find((h) => h.date === targetDate);
      const itemBreakdown = histRow
        ? Object.entries(histRow.itemCounts || {}).map(([name, qty]) => {
            const m = (store.state.menu || []).find((x) => x.name === name);
            const rev = Number(((histRow.itemRev?.[name]) ?? (qty * (m?.price || 10))).toFixed(2));
            return { name, qty, department: m?.department || 'kitchen', revenue: rev };
          }).sort((a, b) => b.revenue - a.revenue)
        : [];
      const totalRev = isToday
        ? dayOrders.reduce((s, o) => s + o.total, 0)
        : Number(histRow?.revenue || 0);
      const totalOrders = isToday ? dayOrders.length : Number(histRow?.orders || 0);
      return sendJSON(res, 200, {
        type,
        title: type === 'avg_check' ? `Чеки и средний чек · ${targetDate}` : `Записи базы за ${targetDate}`,
        subtitle: isToday ? 'Прямая выборка из живых заказов и броней сегодня' : 'Агрегированный архивный день из таблицы historicalStats',
        sourceTable: isToday ? 'orders / bookings / checks' : 'historicalStats',
        navigateTo: 'orders',
        navigateLabel: 'Перейти в Заказы',
        summary: [
          { label: 'Выручка', value: `${totalRev.toFixed(2)} ${curSym}` },
          { label: 'Заказы', value: String(totalOrders) },
          { label: 'Ср. чек', value: `${totalOrders ? (totalRev / totalOrders).toFixed(2) : '0.00'} ${curSym}` },
          { label: 'Оценка дня', value: `${histRow?.avgRating ?? 4.8} ★` },
        ],
        recordsKind: isToday ? 'orders' : 'items',
        orders: dayOrders,
        bookings: dayBookings,
        items: itemBreakdown,
        dayBreakdown: histRow ? { kitchen: histRow.revKitchen, bar: histRow.revBar, hookah: histRow.revHookah } : null,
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
      const histDays = hist.map((h) => ({ date: h.date, count: Number(h.itemCounts?.[dishName] || 0) })).filter((d) => d.count > 0);
      const totalHistQty = histDays.reduce((s, d) => s + d.count, 0) + matchingOrders.reduce((s, m) => s + (m.cancelled ? 0 : m.qty), 0);
      return sendJSON(res, 200, {
        type,
        title: `Позиция: ${dishName}`,
        subtitle: menuItem ? `${menuItem.categoryName} · ${menuItem.department} · v${menuItem.version}` : 'Статистика из заказов',
        sourceTable: 'menu / orders / historicalStats',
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
    return sendJSON(res, 200, { channels, staffContacts, guestThreads, totalUnread });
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
    const body = await readBody(req);
    const text = store.sanitizeForAI(body.text || '', 600);
    if (!text) return sendError(res, 400, 'Введите текст сообщения', 'EMPTY_MESSAGE');
    const msg = {
      id: store.id('msg'),
      threadType: 'channel',
      channel: chMatch[1],
      senderId: auth.staff.id,
      senderName: auth.staff.name,
      senderRole: auth.staff.roles[0] || 'staff',
      text,
      at: new Date().toISOString(),
      readBy: [auth.staff.id],
    };
    store.state.messages.push(msg);
    store.save();
    store.broadcast('crm', 'chat_message', { channel: chMatch[1], msg });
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
    const body = await readBody(req);
    const text = store.sanitizeForAI(body.text || '', 600);
    if (!text) return sendError(res, 400, 'Введите текст сообщения', 'EMPTY_MESSAGE');
    const msg = {
      id: store.id('msg'),
      threadType: 'dm',
      participants: [auth.staff.id, peerId].sort(),
      senderId: auth.staff.id,
      senderName: auth.staff.name,
      senderRole: auth.staff.roles[0] || 'staff',
      recipientId: peerId,
      text,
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
    const body = await readBody(req);
    const text = store.sanitizeForAI(body.text || '', 600);
    if (!text) return sendError(res, 400, 'Введите ответ', 'EMPTY_MESSAGE');
    const msg = { id: store.id('gm'), sender: 'staff', senderName: auth.staff.name, text, at: new Date().toISOString() };
    thread.messages.push(msg);
    thread.unreadForGuest = (thread.unreadForGuest || 0) + 1;
    thread.updatedAt = msg.at;
    store.audit({ action: 'chat.guest_replied', entity: 'guest_thread', entityId: thread.id, actor: auth.staff.name, actorId: auth.staff.id });
    store.broadcast('crm', 'guest_chat', { threadId: thread.id, guestName: thread.guestName, msg });
    store.broadcast('guest', 'chat_reply', { threadId: thread.id, msg }, (c) => !thread.guestId || c.userId === thread.guestId);
    return sendJSON(res, 201, { thread, message: msg });
  }

  // UNIFIED GUESTS DIRECTORY & CARD (Section 4.6)
  if (method === 'GET' && pathname === '/api/crm/guests') {
    if (!requirePerm(res, auth, 'guests.view')) return;
    const q = (query.get('q') || '').trim().toLowerCase();
    const list = store.state.guests
      .filter((g) => !g.deleted)
      .filter((g) => !q || g.name.toLowerCase().includes(q) || (g.preferences || '').toLowerCase().includes(q))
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
          visitsCount: visits.length,
          ordersCount: orders.length,
          bookingsCount: bookings.length,
          reviewsCount: reviews.length,
          totalSpent: Number(spent.toFixed(2)),
          notes: store.state.guestNotes?.[g.id] || [],
          visits: visits.slice(0, 10),
          orders: orders.slice(0, 10),
          reviews: reviews.slice(0, 10),
        };
      });
    return sendJSON(res, 200, { guests: list });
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

  // SAVE FLOOR LAYOUT POSITIONS (Section 4.2)
  if (method === 'PATCH' && pathname === '/api/crm/tables/layout') {
    if (!requirePerm(res, auth, 'floor.manage')) return;
    const body = await readBody(req);
    const updates = Array.isArray(body.tables) ? body.tables : [];
    for (const u of updates) {
      const t = store.state.tables.find((x) => x.id === u.id);
      if (t) {
        if (typeof u.x === 'number') t.x = Math.max(10, Math.min(620, Math.round(u.x)));
        if (typeof u.y === 'number') t.y = Math.max(10, Math.min(340, Math.round(u.y)));
      }
    }
    store.audit({ action: 'floor.layout_saved', entity: 'floor', entityId: 'layout', actor: auth.staff.name, actorId: auth.staff.id });
    store.broadcast('all', 'floor_updated', { layout: true });
    return sendJSON(res, 200, { tables: store.state.tables });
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
    return sendJSON(res, 200, { tables });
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
    item.cancelled = true;
    item.status = 'cancelled';
    item.cancelReason = reason;
    order.updatedAt = new Date().toISOString();
    store.audit({ action: 'order_item.cancelled_after_send', entity: 'order', entityId: order.id, actor: auth.staff.name, actorId: auth.staff.id, reason, details: { item: item.name, unitPrice: item.unitPrice } });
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
      'ageRestrictionEnabled', 'depositPolicyNote',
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
