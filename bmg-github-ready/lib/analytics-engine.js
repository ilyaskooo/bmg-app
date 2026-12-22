// Single Authoritative Analytics Calculation Engine (BMG Analytics v2.1)
// STRICT PRINCIPLES:
// - ZERO fabricated / seeded fake numbers (does NOT read historicalStats!)
// - Integer qepik arithmetic (no float rounding errors)
// - Operational day (businessDayStart = 06:00, Asia/Baku)
// - Honest null / "Нет базы для сравнения" / "Недостаточно данных" states
// - Clear metric passports & formulas

const {
  toQepik,
  fromQepik,
  getLocalParts,
  parseHHMM,
  addDaysStr,
  getBusinessDate,
  formatUpdatedAt,
  resolvePeriodRange,
  weekdayLabelRu,
} = require('./money-time');

const METRIC_PASSPORTS = [
  { key: 'grossSales', name: 'Валовые продажи', formula: 'Σ (unitPrice × qty) по неотменённым строкам закрытых заказов (без угощений comp)', source: 'orders / checks' },
  { key: 'netRevenue', name: 'Чистая выручка', formula: 'Валовые продажи − Скидки − Возвраты (без чаевых)', source: 'checks / orders' },
  { key: 'avgCheck', name: 'Средний чек', formula: 'Чистая выручка закрытых чеков периода / Количество закрытых непустых чеков', source: 'checks' },
  { key: 'grossProfit', name: 'Валовая прибыль', formula: 'Чистая выручка − Себестоимость проданного (только при 100% или указанном покрытии cogs_snapshot)', source: 'checks / recipes (не подключено)' },
  { key: 'margin', name: 'Маржинальность', formula: 'Валовая прибыль / Чистая выручка × 100% (изменение в п.п.)', source: 'recipes (не подключено)' },
  { key: 'refunds', name: 'Возвраты', formula: 'Полные и частичные возвраты по дате возврата (с parent_receipt_id)', source: 'checks.refunds' },
  { key: 'workedHours', name: 'Отработанные часы', formula: 'clockOut − clockIn − неоплачиваемые перерывы (смена через полночь = 1 смена)', source: 'timeLogs' },
];

function computeMetricDelta(curVal, prevVal, { isPercentPoints = false, prevHasData = true } = {}) {
  if (!prevHasData || prevVal === null || prevVal === undefined || curVal === null || curVal === undefined) {
    return { abs: null, pct: null, unit: isPercentPoints ? 'п.п.' : '%', status: 'no_base', hasBase: false, direction: 'flat', isPercentPoints, label: 'Нет базы для сравнения' };
  }
  const abs = Number((curVal - prevVal).toFixed(2));
  const direction = abs > 0 ? 'up' : (abs < 0 ? 'down' : 'flat');
  if (isPercentPoints) {
    return { abs, pct: abs, unit: 'п.п.', status: 'ok', hasBase: true, direction, isPercentPoints: true, label: `${abs > 0 ? '+' : ''}${abs.toFixed(1)} п.п.` };
  }
  if (prevVal === 0) {
    return { abs, pct: null, unit: '%', status: 'no_base', hasBase: false, direction, isPercentPoints: false, label: 'Нет базы для сравнения' };
  }
  const pct = Number((((curVal - prevVal) / prevVal) * 100).toFixed(1));
  return { abs, pct, unit: '%', status: 'ok', hasBase: true, direction, isPercentPoints: false, label: `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%` };
}

function getOrderGrossQepik(order) {
  let sum = 0;
  for (const it of order.items || []) {
    if (it.cancelled) continue;
    sum += toQepik(it.unitPrice) * Math.round(Number(it.qty || 1));
  }
  return sum;
}

function isOrderClosed(order, checksByVisit) {
  if (order.status === 'closed' || order.status === 'paid') return true;
  if (order.visitId && checksByVisit.get(order.visitId)?.status === 'paid') return true;
  const items = (order.items || []).filter((i) => !i.cancelled);
  return items.length > 0 && items.every((i) => i.status === 'served' || i.status === 'done');
}

function buildAnalyticsPayload(store, opts = {}) {
  const s = store.state;
  const tz = s.settings.timezone || 'Asia/Baku';
  const bizStart = s.settings.businessDayStart || '06:00';
  const bizStartMin = parseHHMM(bizStart, 360);
  const currency = s.settings.currency || '₼';
  const attrRule = s.settings.revenueAttribution || 'by_close'; // by_close | by_open | split | unassigned
  const now = opts.now ? new Date(opts.now) : new Date();

  const range = resolvePeriodRange(opts.period || '7d', {
    from: opts.from,
    to: opts.to,
    now,
    tz,
    businessDayStart: bizStart,
  });
  if (range.error) return { error: range.error, status: 400 };

  const deptFilter = ['all', 'kitchen', 'bar', 'hookah'].includes(opts.dept) ? opts.dept : 'all';
  const shiftFilter = opts.shift && opts.shift !== 'all' ? String(opts.shift) : 'all';
  const staffFilter = opts.staffId && opts.staffId !== 'all' ? String(opts.staffId) : 'all';
  const tab = String(opts.tab || 'overview');

  const inWindow = (iso, startStr, endStr) => {
    if (!iso) return false;
    const biz = getBusinessDate(iso, tz, bizStart);
    if (!biz || biz < startStr || biz > endStr) return false;
    // Partial day cutoff when comparing today against same weekday last week
    if (startStr === range.prevStart && endStr === range.prevEnd && range.partialCutoffMinutes !== null) {
      const lp = getLocalParts(iso, tz);
      const elapsed = (lp.dayMinutes - bizStartMin + 1440) % 1440;
      if (elapsed > range.partialCutoffMinutes) return false;
    }
    return true;
  };

  const visitsById = new Map((s.visits || []).map((v) => [v.id, v]));
  const checksByVisit = new Map();
  for (const c of s.checks || []) {
    if (c.visitId) checksByVisit.set(c.visitId, c);
  }
  const staffById = new Map((s.staff || []).map((u) => [u.id, u]));
  const staffByName = new Map((s.staff || []).map((u) => [u.name, u]));
  const menuById = new Map((s.menu || []).map((m) => [m.id, m]));

  // Determine employee attributed to an order/check
  const getAttributedStaffId = (order) => {
    if (attrRule === 'by_open') {
      return order.openedById || staffByName.get(order.author)?.id || null;
    }
    return order.closedById || order.waiterAcceptedById || staffByName.get(order.waiterAcceptedBy)?.id || staffByName.get(order.author)?.id || null;
  };

  const matchesOrderFilters = (order) => {
    if (shiftFilter !== 'all') {
      const v = order.visitId ? visitsById.get(order.visitId) : null;
      const ordShift = order.shiftName || v?.shiftName || '';
      if (ordShift !== shiftFilter) return false;
    }
    if (staffFilter !== 'all') {
      const attrId = getAttributedStaffId(order);
      if (attrId !== staffFilter) return false;
    }
    return true;
  };

  // Core period aggregator (pure integer qepik math!)
  function aggregateWindow(startStr, endStr) {
    let grossQ = 0;
    let compQ = 0;
    let discountsManualQ = 0;
    let discountsPromoQ = 0;
    let refundsCurrentQ = 0;
    let refundsPriorQ = 0;
    let tipsQ = 0;
    let serviceFeeQ = 0;
    let closedOrdersCount = 0;
    let openOrdersCount = 0;
    let cancelledOrdersCount = 0;
    let cancelsBeforeCook = 0;
    let cancelsAfterCook = 0;
    let cancelsAfterCookQ = 0;
    let totalItemsQty = 0;
    let guestsServed = 0;
    let serviceTimeSumMin = 0;
    let serviceTimeCount = 0;
    let cogsCoveredRevQ = 0;
    let cogsTotalQ = 0;
    const deptQ = { kitchen: 0, bar: 0, hookah: 0 };
    const categoryQ = {};
    const checkTotalsQ = [];
    const byDay = new Map();
    const byHour = Array(24).fill(0);
    const byWeekday = Array(7).fill(0); // 0=Sun..6=Sat
    const weekdayDayCounts = new Set();
    const byPayment = { cash: 0, card: 0, transfer: 0, other: 0, unspecified: 0 };
    const dishMap = new Map(); // name -> { name, categoryName, dept, qty, revenueQ, discountsQ, cogsQ, hasCogs }
    const staffPerf = new Map();
    const closedOrderIds = [];
    const openOrderIds = [];
    const cancelledOrderIds = [];
    const heatMatrix = Array.from({ length: 7 }, () => Array(9).fill(0)); // Mon..Sun x 13..21 (real counts!)

    const touchDay = (dateStr) => {
      if (!byDay.has(dateStr)) byDay.set(dateStr, { date: dateStr, revenueQ: 0, grossQ: 0, discountsQ: 0, refundsQ: 0, orders: 0, kitchenQ: 0, barQ: 0, hookahQ: 0 });
      return byDay.get(dateStr);
    };

    // 1. Orders
    for (const o of s.orders || []) {
      if (!matchesOrderFilters(o)) continue;
      // Use closedAt for revenue attribution, fallback to updatedAt/createdAt for closed/open orders
      const linkedCheck = o.visitId ? checksByVisit.get(o.visitId) : null;
      const closed = isOrderClosed(o, checksByVisit);
      const refIso = closed ? (o.closedAt || linkedCheck?.closedAt || o.updatedAt || o.createdAt) : o.createdAt;
      if (!inWindow(refIso, startStr, endStr)) continue;

      const bizDate = getBusinessDate(refIso, tz, bizStart);
      const lp = getLocalParts(refIso, tz);

      // Separate split/merged orders so counts never double!
      const isSplitChild = Boolean(o.splitFromOrderId || o.parentOrderId);

      // Check cancellation lines
      const activeItems = [];
      let allCancelled = (o.items || []).length > 0;
      for (const it of o.items || []) {
        if (it.cancelled) {
          const lineQ = toQepik(it.unitPrice) * Math.round(Number(it.qty || 1));
          const stage = it.cancelledAtStage || it.status || 'before_cook';
          if (['after_cook', 'in_progress', 'cooking', 'ready', 'served'].includes(stage)) {
            cancelsAfterCook += 1;
            cancelsAfterCookQ += lineQ;
          } else {
            cancelsBeforeCook += 1;
          }
        } else {
          allCancelled = false;
          if (deptFilter === 'all' || it.department === deptFilter) activeItems.push(it);
        }
      }

      if (allCancelled) {
        cancelledOrdersCount += 1;
        cancelledOrderIds.push(o.id);
        continue;
      }
      if (!activeItems.length && deptFilter !== 'all') continue;

      if (!closed) {
        openOrdersCount += 1;
        openOrderIds.push(o.id);
        continue;
      }

      // Compute closed order gross (respecting comp!)
      let orderGrossQ = 0;
      let orderItemsQty = 0;
      for (const it of activeItems) {
        const qty = Math.round(Number(it.qty || 1));
        const unitQ = toQepik(it.unitPrice);
        const lineQ = unitQ * qty;
        const menuItem = menuById.get(it.menuId);
        const catName = it.categoryName || menuItem?.categoryName || 'Без категории';

        if (o.isComp || it.isComp) {
          compQ += lineQ;
          continue;
        }
        orderGrossQ += lineQ;
        orderItemsQty += qty;
        if (deptQ[it.department] !== undefined) deptQ[it.department] += lineQ;
        categoryQ[catName] = (categoryQ[catName] || 0) + lineQ;

        const dEntry = dishMap.get(it.name) || {
          name: it.name,
          categoryName: catName,
          department: it.department,
          qty: 0,
          revenueQ: 0,
          cogsQ: 0,
          hasCogs: false,
        };
        dEntry.qty += qty;
        dEntry.revenueQ += lineQ;
        if (it.cogsSnapshot !== undefined && it.cogsSnapshot !== null) {
          dEntry.hasCogs = true;
          const cQ = toQepik(it.cogsSnapshot) * qty;
          dEntry.cogsQ += cQ;
          cogsTotalQ += cQ;
          cogsCoveredRevQ += lineQ;
        }
        dishMap.set(it.name, dEntry);

        const dayRec = touchDay(bizDate);
        if (it.department === 'kitchen') dayRec.kitchenQ += lineQ;
        else if (it.department === 'bar') dayRec.barQ += lineQ;
        else if (it.department === 'hookah') dayRec.hookahQ += lineQ;
      }

      const discQ = toQepik(o.discountAmount || linkedCheck?.discountAmount || 0);
      const isPromoDisc = o.discountType === 'promo' || linkedCheck?.discountType === 'promo';
      if (isPromoDisc) discountsPromoQ += discQ;
      else discountsManualQ += discQ;

      const tipQ = toQepik(o.tips || linkedCheck?.tips || 0);
      const sfQ = toQepik(o.serviceFee || linkedCheck?.serviceFee || 0);
      tipsQ += tipQ;
      serviceFeeQ += sfQ;

      grossQ += orderGrossQ;
      totalItemsQty += orderItemsQty;

      if (!isSplitChild && !o.isComp) {
        closedOrdersCount += 1;
        closedOrderIds.push(o.id);
        const netOrderQ = Math.max(0, orderGrossQ - discQ);
        if (netOrderQ > 0 || discQ > 0) checkTotalsQ.push(netOrderQ);
      }

      // Guests served count
      const visit = o.visitId ? visitsById.get(o.visitId) : null;
      if (visit?.guestsCount) guestsServed += Number(visit.guestsCount);

      // Service duration (closedAt - createdAt)
      if (o.closedAt && o.createdAt) {
        const diffMin = (new Date(o.closedAt).getTime() - new Date(o.createdAt).getTime()) / 60000;
        if (diffMin > 0 && diffMin < 720) {
          serviceTimeSumMin += diffMin;
          serviceTimeCount += 1;
        }
      }

      // Payment method from linked check if present (no guessing!)
      if (linkedCheck && deptFilter === 'all') {
        if (Array.isArray(linkedCheck.payments) && linkedCheck.payments.length > 0) {
          for (const pm of linkedCheck.payments) {
            const pk = ['cash', 'card', 'transfer'].includes(pm.method) ? pm.method : 'other';
            byPayment[pk] += toQepik(pm.amount);
          }
        } else {
          const pk = ['cash', 'card', 'transfer'].includes(linkedCheck.paymentMethod) ? linkedCheck.paymentMethod : 'unspecified';
          byPayment[pk] += Math.max(0, orderGrossQ - discQ);
        }
      } else if (deptFilter === 'all') {
        byPayment.unspecified += Math.max(0, orderGrossQ - discQ);
      }

      // Time series
      const dayRec = touchDay(bizDate);
      dayRec.grossQ += orderGrossQ;
      dayRec.discountsQ += discQ;
      dayRec.revenueQ += Math.max(0, orderGrossQ - discQ);
      if (!isSplitChild && !o.isComp) dayRec.orders += 1;
      byHour[lp.hour] += Math.max(0, orderGrossQ - discQ);
      const wd = new Date(bizDate + 'T12:00:00Z').getUTCDay();
      byWeekday[wd] += Math.max(0, orderGrossQ - discQ);
      weekdayDayCounts.add(bizDate);
      const hmRow = wd === 0 ? 6 : wd - 1;
      const hmCol = Math.max(0, Math.min(8, lp.hour - 13));
      if (lp.hour >= 13 && lp.hour <= 21) heatMatrix[hmRow][hmCol] += 1;

      // Employee attribution (transparent single rule — never double-counted!)
      const attrStaffId = getAttributedStaffId(o);
      const spKey = attrStaffId || 'unassigned';
      const spName = attrStaffId ? (staffById.get(attrStaffId)?.name || o.author || 'Сотрудник') : 'Не распределено';
      const spRec = staffPerf.get(spKey) || { staffId: spKey, name: spName, orders: 0, revenueQ: 0, discountsQ: 0, refundsQ: 0, itemsQty: 0 };
      if (!isSplitChild && !o.isComp) spRec.orders += 1;
      spRec.revenueQ += Math.max(0, orderGrossQ - discQ);
      spRec.discountsQ += discQ;
      spRec.itemsQty += orderItemsQty;
      staffPerf.set(spKey, spRec);
    }

    // 2. Refunds strictly attributed to REFUND DATE (with parent_receipt_id check!)
    for (const c of s.checks || []) {
      for (const ref of c.refunds || []) {
        const refIso = ref.at || ref.createdAt;
        if (!inWindow(refIso, startStr, endStr)) continue;
        const amtQ = toQepik(ref.amount);
        const origBiz = getBusinessDate(c.closedAt || c.createdAt, tz, bizStart);
        if (origBiz && origBiz >= startStr && origBiz <= endStr) refundsCurrentQ += amtQ;
        else refundsPriorQ += amtQ;
        const bizDate = getBusinessDate(refIso, tz, bizStart);
        touchDay(bizDate).refundsQ += amtQ;
      }
    }

    // 3. Bookings & Reviews inside window
    let bookingsTotal = 0;
    let bookingsArrived = 0;
    let bookingsCancelled = 0;
    let bookingsNoShow = 0;
    for (const b of s.bookings || []) {
      if (!b.date || b.date < startStr || b.date > endStr) continue;
      bookingsTotal += 1;
      if (b.status === 'arrived' || b.status === 'completed') bookingsArrived += 1;
      else if (b.status === 'cancelled_guest' || b.status === 'cancelled_venue') bookingsCancelled += 1;
      else if (b.status === 'no_show') bookingsNoShow += 1;
    }

    const revScores = [];
    const byDeptRating = { kitchen: [], bar: [], hookah: [], service: [] };
    for (const r of s.reviews || []) {
      if (!inWindow(r.createdAt, startStr, endStr)) continue;
      if (shiftFilter !== 'all' && r.shiftName !== shiftFilter) continue;
      for (const dk of ['kitchen', 'bar', 'hookah', 'service']) {
        const v = Number(r.ratings?.[dk]);
        if (v >= 1 && v <= 5) {
          revScores.push(v);
          byDeptRating[dk].push(v);
        }
      }
    }

    const totalDiscountsQ = discountsManualQ + discountsPromoQ;
    const totalRefundsQ = refundsCurrentQ + refundsPriorQ;
    const netRevenueQ = Math.max(0, grossQ - totalDiscountsQ - totalRefundsQ);
    const avgCheckQ = checkTotalsQ.length ? Math.round(checkTotalsQ.reduce((a, b) => a + b, 0) / checkTotalsQ.length) : null;
    const minCheckQ = checkTotalsQ.length ? Math.min(...checkTotalsQ) : null;
    const maxCheckQ = checkTotalsQ.length ? Math.max(...checkTotalsQ) : null;
    const avgRating = revScores.length ? Number((revScores.reduce((a, b) => a + b, 0) / revScores.length).toFixed(2)) : null;

    // Check distribution buckets
    const buckets = [
      { label: '0–15 ₼', min: 0, max: 1500, count: 0 },
      { label: '15–30 ₼', min: 1500, max: 3000, count: 0 },
      { label: '30–60 ₼', min: 3000, max: 6000, count: 0 },
      { label: '60–100 ₼', min: 6000, max: 10000, count: 0 },
      { label: '100+ ₼', min: 10000, max: Infinity, count: 0 },
    ];
    for (const cq of checkTotalsQ) {
      const b = buckets.find((x) => cq >= x.min && cq < x.max);
      if (b) b.count += 1;
    }

    return {
      grossQ, compQ, discountsManualQ, discountsPromoQ, totalDiscountsQ,
      refundsCurrentQ, refundsPriorQ, totalRefundsQ, netRevenueQ,
      tipsQ, serviceFeeQ,
      closedOrdersCount, openOrdersCount, cancelledOrdersCount,
      cancelsBeforeCook, cancelsAfterCook, cancelsAfterCookQ,
      totalItemsQty, guestsServed,
      avgCheckQ, minCheckQ, maxCheckQ,
      avgServiceMin: serviceTimeCount ? Number((serviceTimeSumMin / serviceTimeCount).toFixed(1)) : null,
      cogsCoveragePct: netRevenueQ > 0 ? Number(((cogsCoveredRevQ / netRevenueQ) * 100).toFixed(1)) : 0,
      cogsTotalQ,
      deptQ,
      categoryQ,
      byDay,
      byHour,
      byWeekday,
      byPayment,
      dishMap,
      staffPerf,
      checkBuckets: buckets,
      bookingsTotal, bookingsArrived, bookingsCancelled, bookingsNoShow,
      avgRating,
      reviewsCount: revScores.length,
      byDeptRating,
      heatMatrix,
      closedOrderIds,
      openOrderIds,
      cancelledOrderIds,
      uniqueDaysWithData: weekdayDayCounts.size,
    };
  }

  const cur = aggregateWindow(range.start, range.end);
  const prev = aggregateWindow(range.prevStart, range.prevEnd);
  const hasPrevData = prev.closedOrdersCount > 0 || prev.netRevenueQ > 0 || prev.bookingsTotal > 0;

  // Build daily chart series (cap points neatly for year/quarter so SVG stays sharp)
  const daySeries = Array.from(cur.byDay.values()).sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({
    date: d.date,
    label: `${weekdayLabelRu(d.date)} ${d.date.slice(8)}.${d.date.slice(5, 7)}`,
    revenue: fromQepik(d.revenueQ),
    kitchen: fromQepik(d.kitchenQ),
    bar: fromQepik(d.barQ),
    hookah: fromQepik(d.hookahQ),
    discounts: fromQepik(d.discountsQ),
    refunds: fromQepik(d.refundsQ),
    orders: d.orders,
    avgCheck: d.orders ? fromQepik(Math.round(d.revenueQ / d.orders)) : 0,
  }));

  const weekdayNames = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  const weekdayOrder = [1, 2, 3, 4, 5, 6, 0];
  const weekdaySeries = weekdayOrder.map((wd) => ({
    label: weekdayNames[wd],
    revenue: fromQepik(cur.byWeekday[wd]),
  }));

  const hourLabels = ['13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00'];
  const maxHeat = Math.max(1, ...cur.heatMatrix.flat());
  const weekdayHourly = weekdayOrder.map((wd, rowIdx) => ({
    day: weekdayNames[wd],
    values: cur.heatMatrix[rowIdx].map((cnt, ci) => ({
      hour: hourLabels[ci],
      raw: cnt,
      pct: cnt > 0 ? Math.round((cnt / maxHeat) * 100) : 0,
    })),
  }));

  const hourlyLoad = Array.from({ length: 24 }, (_, h) => ({
    label: `${String(h).padStart(2, '0')}:00`,
    revenue: fromQepik(cur.byHour[h]),
  })).filter((x) => x.revenue > 0);

  // Dish rankings & zero-sales items
  const allDishRows = Array.from(cur.dishMap.values()).map((d) => {
    const prevD = prev.dishMap.get(d.name);
    const revDelta = computeMetricDelta(fromQepik(d.revenueQ), prevD ? fromQepik(prevD.revenueQ) : null, { prevHasData: Boolean(prevD) });
    return {
      name: d.name,
      categoryName: d.categoryName,
      dept: d.department,
      count: d.qty,
      revenue: fromQepik(d.revenueQ),
      avgPrice: d.qty ? fromQepik(Math.round(d.revenueQ / d.qty)) : 0,
      cogsKnown: d.hasCogs,
      grossProfit: d.hasCogs ? fromQepik(d.revenueQ - d.cogsQ) : null,
      marginPct: d.hasCogs && d.revenueQ > 0 ? Number((((d.revenueQ - d.cogsQ) / d.revenueQ) * 100).toFixed(1)) : null,
      delta: revDelta,
      sharePct: cur.grossQ > 0 ? Number(((d.revenueQ / cur.grossQ) * 100).toFixed(1)) : 0,
    };
  });
  const topByQty = [...allDishRows].sort((a, b) => b.count - a.count).slice(0, 10);
  const topByRev = [...allDishRows].sort((a, b) => b.revenue - a.revenue).slice(0, 10);
  const decliningItems = allDishRows.filter((d) => d.delta.status === 'ok' && d.delta.pct < 0).sort((a, b) => a.delta.pct - b.delta.pct).slice(0, 10);
  const soldNames = new Set(allDishRows.map((d) => d.name));
  const zeroSalesItems = (s.menu || [])
    .filter((m) => m.active && (deptFilter === 'all' || m.department === deptFilter) && !soldNames.has(m.name))
    .map((m) => ({ id: m.id, name: m.name, categoryName: m.categoryName, department: m.department, price: m.price, stopList: Boolean(m.stopList) }));

  // Time & Attendance (T&A) worked hours from real timeLogs
  const timeLogs = s.timeLogs || [];
  const staffWorkedMin = new Map();
  const nowOnShift = [];
  for (const log of timeLogs) {
    if (!inWindow(log.clockIn, range.start, range.end)) {
      if (!log.clockOut) {
        const st = staffById.get(log.staffId);
        nowOnShift.push({ staffId: log.staffId, name: st?.name || log.staffName, role: st?.roles?.[0] || '', clockIn: log.clockIn, status: log.status || 'active', onBreak: Boolean(log.breaks?.some((b) => !b.end)) });
      }
      continue;
    }
    if (!log.clockOut) {
      const st = staffById.get(log.staffId);
      nowOnShift.push({ staffId: log.staffId, name: st?.name || log.staffName, role: st?.roles?.[0] || '', clockIn: log.clockIn, status: log.status || 'active', onBreak: Boolean(log.breaks?.some((b) => !b.end)) });
      continue;
    }
    const grossMin = (new Date(log.clockOut).getTime() - new Date(log.clockIn).getTime()) / 60000;
    const unpaidBreakMin = (log.breaks || []).reduce((sum, br) => {
      if (!br.end || br.paid) return sum;
      return sum + Math.max(0, (new Date(br.end).getTime() - new Date(br.start).getTime()) / 60000);
    }, 0);
    const worked = Math.max(0, grossMin - unpaidBreakMin);
    staffWorkedMin.set(log.staffId, (staffWorkedMin.get(log.staffId) || 0) + worked);
  }

  const staffRows = Array.from(cur.staffPerf.values()).map((sp) => {
    const mins = staffWorkedMin.get(sp.staffId) || 0;
    const hours = mins > 0 ? Number((mins / 60).toFixed(2)) : null;
    return {
      staffId: sp.staffId,
      name: sp.name,
      orders: sp.orders,
      revenue: fromQepik(sp.revenueQ),
      avgCheck: sp.orders ? fromQepik(Math.round(sp.revenueQ / sp.orders)) : null,
      avgItems: sp.orders ? Number((sp.itemsQty / sp.orders).toFixed(1)) : null,
      discounts: fromQepik(sp.discountsQ),
      refunds: fromQepik(sp.refundsQ),
      workedHours: hours,
      revenuePerHour: hours && hours > 0 ? fromQepik(Math.round(sp.revenueQ / hours)) : null,
      attributionRule: attrRule,
    };
  }).sort((a, b) => b.revenue - a.revenue);

  // CRM Customers Segmentation (REAL linked profiles only)
  const vipQ = toQepik(s.settings.vipThresholdAzn || 250);
  const inactiveDays = Number(s.settings.inactiveDays || 30);
  const customerRows = (s.guests || []).filter((g) => !g.deleted).map((g) => {
    const gOrders = (s.orders || []).filter((o) => o.guestId === g.id && isOrderClosed(o, checksByVisit));
    const periodOrders = gOrders.filter((o) => inWindow(o.closedAt || o.updatedAt || o.createdAt, range.start, range.end));
    const priorOrders = gOrders.filter((o) => getBusinessDate(o.closedAt || o.updatedAt || o.createdAt, tz, bizStart) < range.start);
    const spentQ = gOrders.reduce((sum, o) => sum + getOrderGrossQepik(o), 0);
    const lastIso = gOrders.map((o) => o.closedAt || o.createdAt).sort().pop() || null;
    const daysSince = lastIso ? Math.floor((now.getTime() - new Date(lastIso).getTime()) / 86400000) : null;
    let segment = 'Новые';
    if (daysSince !== null && daysSince > inactiveDays) segment = 'Неактивные';
    else if (spentQ >= vipQ) segment = 'VIP';
    else if (gOrders.length >= 2) segment = 'Постоянные';
    return {
      id: g.id,
      name: g.name,
      ordersTotal: gOrders.length,
      ordersInPeriod: periodOrders.length,
      isRepeat: periodOrders.length > 0 && priorOrders.length > 0,
      spent: fromQepik(spentQ),
      avgCheck: gOrders.length ? fromQepik(Math.round(spentQ / gOrders.length)) : null,
      lastVisit: lastIso,
      segment,
    };
  });
  const segmentCounts = { Новые: 0, Постоянные: 0, VIP: 0, Неактивные: 0 };
  for (const c of customerRows) segmentCounts[c.segment] = (segmentCounts[c.segment] || 0) + 1;

  // Honest factual observations (zero guessing!)
  const observations = [];
  if (daySeries.length >= 2) {
    const avgDay = cur.netRevenueQ / daySeries.length;
    const best = [...daySeries].sort((a, b) => b.revenue - a.revenue)[0];
    if (avgDay > 0 && best) {
      const diffPct = Math.round(((toQepik(best.revenue) - avgDay) / avgDay) * 100);
      if (Math.abs(diffPct) >= 5) {
        observations.push(`В день ${best.label} чистая выручка была на ${Math.abs(diffPct)}% ${diffPct > 0 ? 'выше' : 'ниже'} среднего значения за выбранный период.`);
      }
    }
  }
  if (cur.uniqueDaysWithData < 4) {
    observations.push('Недостаточно данных для сравнения по дням недели (требуется минимум 4 операционных дня с закрытыми чеками).');
  }
  if (cur.cancelsAfterCook > 0) {
    observations.push(`Зафиксировано отмен после начала приготовления: ${cur.cancelsAfterCook} поз. (потенциальная потеря фудкоста ${fromQepik(cur.cancelsAfterCookQ)} ${currency}).`);
  }
  if (cur.cogsCoveragePct < 100) {
    observations.push(`Себестоимость (COGS) покрывает ${cur.cogsCoveragePct}% выручки — валовая прибыль и маржа не рассчитываются до подключения техкарт.`);
  }
  if (cur.openOrdersCount > 0) {
    observations.push(`Открытых (незакрытых) заказов: ${cur.openOrdersCount} — они НЕ включены в закрытую выручку.`);
  }

  // Cash shift & Anti-fraud audit summary
  const antiFraudLog = (s.antiFraudLog && s.antiFraudLog.length ? s.antiFraudLog : (s.auditLog || []).filter((e) =>
    ['order_item.cancelled_after_send', 'check.manual_adjusted', 'check.refunded', 'time.manual_edit', 'role.permissions_updated'].includes(e.action)
  )).slice(0, 50);

  // Operational tables / attention
  const tableCounts = { free: 0, yellow: 0, green: 0, red: 0, out_of_service: 0 };
  for (const t of s.tables || []) tableCounts[t.status] = (tableCounts[t.status] || 0) + 1;
  const activeTablesTotal = (s.tables || []).filter((t) => t.status !== 'out_of_service').length || 1;
  const occupiedTables = tableCounts.green + tableCounts.red;

  const attention = [];
  for (const o of s.orders || []) {
    if (o.allergyFlag && !o.allergyConfirmed) attention.push({ severity: 'critical', title: `Аллергия: стол №${o.tableNumber}`, subtitle: `Заказ ${o.id} · ждёт подтверждения шефа`, target: 'orders' });
    if (!o.waiterAccepted && o.kind === 'dine_in') attention.push({ severity: 'warning', title: `Новый заказ гостя: стол №${o.tableNumber}`, subtitle: `${o.items.length} поз.`, target: 'orders' });
  }
  for (const t of s.tables || []) {
    if (t.status === 'red') attention.push({ severity: 'warning', title: `Запрос счёта: стол №${t.number}`, subtitle: t.zone, target: 'floor' });
  }
  for (const b of s.bookings || []) {
    if (b.status === 'no_show') attention.push({ severity: 'warning', title: `Неявка ${b.code}`, subtitle: `Стол №${b.tableNumber} НЕ освобождён автоматически`, target: 'bookings' });
  }
  const unreadGuestMsgs = (s.guestThreads || []).reduce((sum, gt) => sum + (gt.unreadForStaff || 0), 0);
  if (unreadGuestMsgs > 0) attention.push({ severity: 'info', title: `${unreadGuestMsgs} непрочитанных от гостей`, subtitle: 'Внешний чат', target: 'chat' });

  const categoryRows = Object.entries(cur.categoryQ)
    .map(([name, q]) => ({
      name,
      revenue: fromQepik(q),
      sharePct: cur.grossQ > 0 ? Number(((q / cur.grossQ) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  const avgDailyRev = daySeries.length ? fromQepik(Math.round(cur.netRevenueQ / daySeries.length)) : null;

  return {
    tab,
    updatedAt: formatUpdatedAt(now, tz),
    range,
    filters: { dept: deptFilter, shift: shiftFilter, staffId: staffFilter },
    currency,
    dataNotice: 'Все показатели рассчитаны строго по фактическим записям базы данных без скрытой имитации.',
    demoRecordsCount: (s.orders || []).filter((o) => o.isDemo).length,
    kpis: {
      grossSales: fromQepik(cur.grossQ),
      netRevenue: fromQepik(cur.netRevenueQ),
      discounts: fromQepik(cur.totalDiscountsQ),
      discountsManual: fromQepik(cur.discountsManualQ),
      discountsPromo: fromQepik(cur.discountsPromoQ),
      refunds: fromQepik(cur.totalRefundsQ),
      refundsCurrent: fromQepik(cur.refundsCurrentQ),
      refundsPrior: fromQepik(cur.refundsPriorQ),
      compTotal: fromQepik(cur.compQ),
      tips: fromQepik(cur.tipsQ),
      serviceFee: fromQepik(cur.serviceFeeQ),
      closedOrders: cur.closedOrdersCount,
      openOrders: cur.openOrdersCount,
      cancelledOrders: cur.cancelledOrdersCount,
      cancelsBeforeCook: cur.cancelsBeforeCook,
      cancelsAfterCook: cur.cancelsAfterCook,
      cancelsAfterCookLoss: fromQepik(cur.cancelsAfterCookQ),
      avgCheck: cur.avgCheckQ !== null ? fromQepik(cur.avgCheckQ) : null,
      minCheck: cur.minCheckQ !== null ? fromQepik(cur.minCheckQ) : null,
      maxCheck: cur.maxCheckQ !== null ? fromQepik(cur.maxCheckQ) : null,
      avgItemsPerOrder: cur.closedOrdersCount ? Number((cur.totalItemsQty / cur.closedOrdersCount).toFixed(1)) : null,
      avgServiceMin: cur.avgServiceMin,
      revenuePerGuest: cur.guestsServed > 0 ? fromQepik(Math.round(cur.netRevenueQ / cur.guestsServed)) : null,
      cogsCoveragePct: cur.cogsCoveragePct,
      grossProfit: cur.cogsCoveragePct === 100 && cur.netRevenueQ > 0 ? fromQepik(cur.netRevenueQ - cur.cogsTotalQ) : null,
      marginPct: cur.cogsCoveragePct === 100 && cur.netRevenueQ > 0 ? Number((((cur.netRevenueQ - cur.cogsTotalQ) / cur.netRevenueQ) * 100).toFixed(1)) : null,
      occupancyPct: Math.round((occupiedTables / activeTablesTotal) * 100),
      occupiedTables,
      totalTables: activeTablesTotal,
      bookingsTotal: cur.bookingsTotal,
      noShows: cur.bookingsNoShow,
      avgRating: cur.avgRating,
      reviewsCount: cur.reviewsCount,
      activeCustomers: customerRows.filter((c) => c.ordersInPeriod > 0).length,
      repeatCustomers: customerRows.filter((c) => c.isRepeat).length,
    },
    deltas: {
      netRevenue: computeMetricDelta(fromQepik(cur.netRevenueQ), fromQepik(prev.netRevenueQ), { prevHasData: hasPrevData }),
      closedOrders: computeMetricDelta(cur.closedOrdersCount, prev.closedOrdersCount, { prevHasData: hasPrevData }),
      avgCheck: computeMetricDelta(
        cur.avgCheckQ !== null ? fromQepik(cur.avgCheckQ) : null,
        prev.avgCheckQ !== null ? fromQepik(prev.avgCheckQ) : null,
        { prevHasData: prev.avgCheckQ !== null },
      ),
      discounts: computeMetricDelta(fromQepik(cur.totalDiscountsQ), fromQepik(prev.totalDiscountsQ), { prevHasData: hasPrevData }),
      refunds: computeMetricDelta(fromQepik(cur.totalRefundsQ), fromQepik(prev.totalRefundsQ), { prevHasData: hasPrevData }),
      bookings: computeMetricDelta(cur.bookingsTotal, prev.bookingsTotal, { prevHasData: hasPrevData }),
      avgRating: computeMetricDelta(cur.avgRating, prev.avgRating, { prevHasData: prev.avgRating !== null, isPercentPoints: true }),
    },
    charts: {
      revenueByDay: daySeries,
      avgDailyRev,
      weekdaySeries,
      weekdayHourly,
      hourLabels,
      hourlyLoad,
      departments: [
        { key: 'kitchen', label: 'Кухня', value: fromQepik(cur.deptQ.kitchen) },
        { key: 'bar', label: 'Бар', value: fromQepik(cur.deptQ.bar) },
        { key: 'hookah', label: 'Кальянная', value: fromQepik(cur.deptQ.hookah) },
      ],
      categories: categoryRows,
      payments: [
        { key: 'cash', label: 'Наличные', value: fromQepik(cur.byPayment.cash) },
        { key: 'card', label: 'Банковская карта', value: fromQepik(cur.byPayment.card) },
        { key: 'transfer', label: 'Перевод / прочие', value: fromQepik(cur.byPayment.transfer + cur.byPayment.other) },
        { key: 'unspecified', label: 'Способ не указан', value: fromQepik(cur.byPayment.unspecified) },
      ],
      checkBuckets: cur.checkBuckets,
      bookingsFunnel: [
        { key: 'all', label: 'Всего броней', count: cur.bookingsTotal, pct: cur.bookingsTotal ? 100 : 0, color: '#D8BC82' },
        { key: 'arrived', label: 'Пришли / завершены', count: cur.bookingsArrived, pct: cur.bookingsTotal ? Math.round((cur.bookingsArrived / cur.bookingsTotal) * 100) : 0, color: '#4ADE80' },
        { key: 'cancelled', label: 'Отменены', count: cur.bookingsCancelled, pct: cur.bookingsTotal ? Math.round((cur.bookingsCancelled / cur.bookingsTotal) * 100) : 0, color: '#60A5FA' },
        { key: 'no_show', label: 'Неявки (вручную)', count: cur.bookingsNoShow, pct: cur.bookingsTotal ? Math.round((cur.bookingsNoShow / cur.bookingsTotal) * 100) : 0, color: '#F87171' },
      ],
    },
    menuAnalytics: {
      topByQty,
      topByRev,
      decliningItems,
      zeroSalesItems: zeroSalesItems.slice(0, 30),
      zeroSalesTotal: zeroSalesItems.length,
    },
    staffAnalytics: {
      attributionRule: attrRule,
      rows: staffRows,
      nowOnShift,
    },
    crmAnalytics: {
      segments: segmentCounts,
      customers: customerRows,
      vipThresholdAzn: Number(s.settings.vipThresholdAzn || 250),
      inactiveDays,
    },
    cashShifts: (s.cashShifts || []).slice(0, 20),
    antiFraudLog,
    observations,
    attention,
    operations: {
      tableCounts,
      stopListCount: (s.menu || []).filter((m) => m.stopList).length,
      openAllergies: (s.orders || []).filter((o) => o.allergyFlag && !o.allergyConfirmed).length,
      pendingAccept: (s.orders || []).filter((o) => !o.waiterAccepted && o.kind === 'dine_in').length,
      unreadGuestMsgs,
    },
    reviewByDept: {
      kitchen: cur.byDeptRating.kitchen.length ? Number((cur.byDeptRating.kitchen.reduce((a, b) => a + b, 0) / cur.byDeptRating.kitchen.length).toFixed(2)) : null,
      bar: cur.byDeptRating.bar.length ? Number((cur.byDeptRating.bar.reduce((a, b) => a + b, 0) / cur.byDeptRating.bar.length).toFixed(2)) : null,
      hookah: cur.byDeptRating.hookah.length ? Number((cur.byDeptRating.hookah.reduce((a, b) => a + b, 0) / cur.byDeptRating.hookah.length).toFixed(2)) : null,
      service: cur.byDeptRating.service.length ? Number((cur.byDeptRating.service.reduce((a, b) => a + b, 0) / cur.byDeptRating.service.length).toFixed(2)) : null,
    },
    drilldownIds: {
      closedOrders: cur.closedOrderIds,
      openOrders: cur.openOrderIds,
      cancelledOrders: cur.cancelledOrderIds,
    },
    missingCapabilities: {
      warehouse: 'Складской учёт, закупки, списания, вложенные техкарты и себестоимость (COGS) не подключены к текущей БД — значения не имитируются.',
      cashRegister: 'Внесения, изъятия и фактические остатки кассы требуют подключения кассовых смен или POS-интеграции.',
      netProfit: 'Чистая прибыль не рассчитывается без учёта операционных расходов (аренда, зарплата, комиссии, налоги).',
    },
    passports: METRIC_PASSPORTS,
  };
}

module.exports = { buildAnalyticsPayload, METRIC_PASSPORTS, computeMetricDelta, getOrderGrossQepik };
