// Deterministic ±30-day realistic DEMO analytics generator (clearly marked isDemo: true)
// Provides rich real-record examples across Orders, Checks, Visits, Bookings, Reviews, and TimeLogs
// Can be cleared cleanly in one click via POST /api/crm/analytics/clear-demo.

function makeRng(seed = 20261223) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function buildDemoMonthData(state, now = new Date()) {
  const rng = makeRng(20261223);
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const menu = (state.menu || []).filter((m) => m && m.price > 0);
  const kitchenItems = menu.filter((m) => m.department === 'kitchen');
  const barItems = menu.filter((m) => m.department === 'bar');
  const hookahItems = menu.filter((m) => m.department === 'hookah');
  const fallbackK = kitchenItems.length ? kitchenItems : menu;
  const fallbackB = barItems.length ? barItems : menu;
  const fallbackH = hookahItems.length ? hookahItems : menu;

  const tables = state.tables || [];
  const staffWaiters = [
    { id: 's-waiter', name: 'Айдан (Официант)' },
    { id: 's-admin', name: 'Лейла (Адм. зала)' },
  ];
  const staffAll = [
    { id: 's-waiter', name: 'Айдан (Официант)', role: 'waiter' },
    { id: 's-chef', name: 'Эмин (Шеф-повар)', role: 'chef' },
    { id: 's-bar', name: 'Орхан (Бармен)', role: 'bartender' },
    { id: 's-hookah', name: 'Камран (Кальянщик)', role: 'hookah_master' },
  ];
  const guestNames = ['Анар', 'Нигяр', 'Эльдар', 'Сабина', 'Фарид', 'Гюнель', 'Тимур', 'Айсель', 'Рашад', 'Мадина'];
  const shifts = ['Утро', 'День', 'Вечер'];
  const payMethods = ['card', 'card', 'cash', 'card', 'transfer'];
  const revComments = [
    'Отличная атмосфера и вкусный стейк!',
    'Очень понравился кальян и быстрый сервис.',
    'Уютный зал, вкусный кофе и лимонады.',
    'Хороший вечер, официант был очень внимателен.',
    'Долговато ждали подачу горячего, но вкусно.',
    'Всегда возвращаемся сюда за десертами и чаем.',
  ];

  const orders = [];
  const checks = [];
  const visits = [];
  const bookings = [];
  const reviews = [];
  const timeLogs = [];
  const schedules = [];

  const mainGuest = (state.guests || [])[0];
  let seq = 1;

  // Generate 30 full past days (daysAgo = 1..30)
  for (let d = 1; d <= 30; d++) {
    const dayDt = new Date(now.getTime() - d * 86400000);
    const dateISO = dayDt.toISOString().slice(0, 10);
    const wd = dayDt.getUTCDay(); // 0=Sun..6=Sat
    const isWeekend = wd === 5 || wd === 6 || wd === 0;
    const baseOrders = isWeekend ? 8 + Math.floor(rng() * 5) : 4 + Math.floor(rng() * 4);

    // Closed T&A shifts for plan vs fact
    for (const st of staffAll) {
      if (rng() < 0.25 && !isWeekend) continue;
      const startH = st.role === 'chef' ? 11 : st.role === 'waiter' ? 12 : st.role === 'bartender' ? 14 : 16;
      const durH = st.role === 'waiter' ? 10 : st.role === 'chef' ? 11 : 10;
      const ci = new Date(Date.UTC(dayDt.getUTCFullYear(), dayDt.getUTCMonth(), dayDt.getUTCDate(), startH - 4, Math.floor(rng() * 12), 0));
      const co = new Date(ci.getTime() + durH * 3600000 + Math.floor((rng() - 0.3) * 30) * 60000);
      const lateMin = rng() < 0.14 ? 7 + Math.floor(rng() * 12) : 0;
      timeLogs.push({
        id: `demo-tl-${d}-${st.id}`,
        staffId: st.id,
        staffName: st.name,
        businessDate: dateISO,
        clockIn: ci.toISOString(),
        clockOut: co.toISOString(),
        breaks: [{ start: new Date(ci.getTime() + 4 * 3600000).toISOString(), end: new Date(ci.getTime() + 4.5 * 3600000).toISOString(), paid: false }],
        lateMinutes: lateMin,
        status: 'closed',
        offlineMarked: false,
        history: [],
        isDemo: true,
      });
      if (d <= 14) {
        const endH = (startH + durH) % 24;
        schedules.push({
          id: `demo-sch-${d}-${st.id}`,
          staffId: st.id,
          staffName: st.name,
          role: st.role,
          date: dateISO,
          start: `${String(startH).padStart(2, '0')}:00`,
          end: `${String(endH).padStart(2, '0')}:00`,
          type: 'work',
          status: 'published',
          note: 'Демо-график',
          isDemo: true,
        });
      }
    }

    for (let i = 0; i < baseOrders; i++) {
      seq += 1;
      const tbl = tables.length ? pick(tables) : { id: 't1', number: '1', capacity: 4 };
      const waiter = pick(staffWaiters);
      const gName = pick(guestNames);
      const hourLocal = 13 + Math.floor(rng() * 10); // 13:00–22:59 Baku (UTC+4)
      const minuteLocal = Math.floor(rng() * 55);
      const createdDt = new Date(Date.UTC(dayDt.getUTCFullYear(), dayDt.getUTCMonth(), dayDt.getUTCDate(), hourLocal - 4, minuteLocal, 0));
      const dwellMin = 35 + Math.floor(rng() * 65);
      const closedDt = new Date(createdDt.getTime() + dwellMin * 60000);
      const shiftName = hourLocal < 12 ? 'Утро' : hourLocal < 17 ? 'День' : 'Вечер';
      const guestsCount = 1 + Math.floor(rng() * Math.min(4, tbl.capacity || 4));
      const visitId = `demo-v-${seq}`;
      const orderId = `demo-o-${seq}`;
      const checkId = `demo-chk-${seq}`;

      const kItem = pick(fallbackK);
      const bItem = pick(fallbackB);
      const items = [
        {
          lineId: `dl-${seq}-1`,
          menuId: kItem.id,
          name: kItem.name,
          categoryName: kItem.categoryName || 'Кухня',
          department: 'kitchen',
          qty: rng() < 0.35 ? 2 : 1,
          unitPrice: Number(kItem.price),
          status: 'done',
          cancelled: false,
        },
        {
          lineId: `dl-${seq}-2`,
          menuId: bItem.id,
          name: bItem.name,
          categoryName: bItem.categoryName || 'Бар',
          department: 'bar',
          qty: rng() < 0.45 ? 2 : 1,
          unitPrice: Number(bItem.price),
          status: 'done',
          cancelled: false,
        },
      ];
      if (rng() < (isWeekend ? 0.52 : 0.34) && fallbackH.length) {
        const hItem = pick(fallbackH);
        items.push({
          lineId: `dl-${seq}-3`,
          menuId: hItem.id,
          name: hItem.name,
          categoryName: hItem.categoryName || 'Кальян',
          department: 'hookah',
          qty: 1,
          unitPrice: Number(hItem.price),
          status: 'done',
          cancelled: false,
        });
      }

      // Occasional realistic cancel-after-cook item
      if (d % 9 === 0 && i === 0) {
        const cItem = pick(fallbackK);
        items.push({
          lineId: `dl-${seq}-c`,
          menuId: cItem.id,
          name: cItem.name,
          categoryName: cItem.categoryName || 'Кухня',
          department: 'kitchen',
          qty: 1,
          unitPrice: Number(cItem.price),
          status: 'cancelled',
          cancelled: true,
          cancelledAtStage: 'cooking',
          cancelReason: 'Демо: отмена после начала приготовления',
        });
      }

      const activeGross = items.filter((x) => !x.cancelled).reduce((s, x) => s + x.unitPrice * x.qty, 0);
      const isComp = d % 14 === 0 && i === 1;
      const discountAmount = !isComp && rng() < 0.16 ? Number((Math.round(activeGross * 0.1 * 100) / 100).toFixed(2)) : 0;
      const discountType = discountAmount ? (rng() < 0.5 ? 'promo' : 'manual') : null;
      const tips = !isComp && rng() < 0.3 ? Number((2 + Math.floor(rng() * 5)).toFixed(2)) : 0;
      const netTotal = isComp ? 0 : Number(Math.max(0, activeGross - discountAmount).toFixed(2));
      const payMethod = pick(payMethods);
      const refunds = !isComp && d % 8 === 0 && i === 0
        ? [{ id: `demo-ref-${seq}`, amount: Number(Math.min(10, netTotal * 0.2).toFixed(2)), at: new Date(closedDt.getTime() + 10 * 60000).toISOString(), reason: 'Демо: частичный возврат' }]
        : [];

      visits.push({
        id: visitId,
        tableId: tbl.id,
        tableNumber: tbl.number,
        guestId: mainGuest && i === 0 && d % 4 === 0 ? mainGuest.id : null,
        guestName: mainGuest && i === 0 && d % 4 === 0 ? mainGuest.name : gName,
        guestsCount,
        shiftName,
        status: 'closed',
        arrivedAt: createdDt.toISOString(),
        closedAt: closedDt.toISOString(),
        isDemo: true,
      });

      orders.push({
        id: orderId,
        visitId,
        tableNumber: tbl.number,
        kind: 'dine_in',
        source: 'demo_seed',
        status: 'closed',
        isComp,
        discountAmount,
        discountType,
        tips,
        serviceFee: 0,
        paymentMethod: payMethod,
        openedById: waiter.id,
        closedById: waiter.id,
        waiterAccepted: true,
        waiterAcceptedBy: waiter.name,
        waiterAcceptedById: waiter.id,
        shiftName,
        guestsCount,
        allergyFlag: false,
        allergyConfirmed: false,
        createdAt: createdDt.toISOString(),
        closedAt: closedDt.toISOString(),
        items,
        isDemo: true,
      });

      checks.push({
        id: checkId,
        visitId,
        orderId,
        tableNumber: tbl.number,
        source: 'demo_seed',
        status: 'paid',
        total: netTotal,
        discountAmount,
        discountType,
        tips,
        paymentMethod: payMethod,
        payments: [{ method: payMethod, amount: netTotal }],
        refunds,
        createdAt: closedDt.toISOString(),
        closedAt: closedDt.toISOString(),
        adjustments: [],
        isDemo: true,
      });

      // Bookings (~45% of orders)
      if (i % 2 === 0) {
        const bStatus = d % 10 === 0 && i === 2 ? 'no_show' : (rng() < 0.1 ? 'cancelled_guest' : 'completed');
        bookings.push({
          id: `demo-b-${seq}`,
          code: `BMG-D${String(seq).slice(-3)}`,
          tableId: tbl.id,
          tableNumber: tbl.number,
          guestName: gName,
          phone: `+99450${String(1000000 + seq * 37).slice(-7)}`,
          date: dateISO,
          time: `${String(hourLocal).padStart(2, '0')}:00`,
          guestsCount,
          gracePeriodMinutes: 15,
          status: bStatus,
          source: 'demo_seed',
          notes: '',
          createdAt: new Date(createdDt.getTime() - 4 * 3600000).toISOString(),
          isDemo: true,
        });
      }

      // Reviews (~25% of orders)
      if (rng() < 0.25) {
        const baseScore = rng() < 0.65 ? 5 : (rng() < 0.85 ? 4 : 3);
        reviews.push({
          id: `demo-rev-${seq}`,
          visitId,
          guestId: mainGuest && i === 0 && d % 4 === 0 ? mainGuest.id : null,
          guestName: gName,
          isAnonymous: rng() < 0.3,
          consentPublish: false,
          status: 'approved',
          shiftName,
          ratings: {
            kitchen: Math.min(5, Math.max(3, baseScore + (rng() < 0.3 ? -1 : 0))),
            bar: Math.min(5, Math.max(3, baseScore)),
            hookah: Math.min(5, Math.max(3, baseScore)),
            service: baseScore,
          },
          comment: pick(revComments),
          createdAt: closedDt.toISOString(),
          isDemo: true,
        });
      }
    }
  }

  return { orders, checks, visits, bookings, reviews, timeLogs, schedules };
}

function applyDemoMonth(store) {
  const s = store.state;
  // Clear previous demo rows first so seeding is idempotent
  clearDemoMonth(store, { markCleared: false });
  const demo = buildDemoMonthData(s, new Date());
  s.orders.push(...demo.orders);
  s.checks.push(...demo.checks);
  s.visits.push(...demo.visits);
  s.bookings.push(...demo.bookings);
  s.reviews.push(...demo.reviews);
  s.timeLogs = (s.timeLogs || []).concat(demo.timeLogs);
  s.schedules = (s.schedules || []).concat(demo.schedules);
  s.demoMonthSeeded = true;
  s.demoMonthCleared = false;
  return {
    orders: demo.orders.length,
    checks: demo.checks.length,
    bookings: demo.bookings.length,
    reviews: demo.reviews.length,
    timeLogs: demo.timeLogs.length,
  };
}

function clearDemoMonth(store, { markCleared = true } = {}) {
  const s = store.state;
  const keep = (arr) => (arr || []).filter((x) => !x.isDemo);
  s.orders = keep(s.orders);
  s.checks = keep(s.checks);
  s.visits = keep(s.visits);
  s.bookings = keep(s.bookings);
  s.reviews = keep(s.reviews);
  s.timeLogs = keep(s.timeLogs);
  s.schedules = keep(s.schedules);
  if (markCleared) {
    s.demoMonthCleared = true;
  }
}

module.exports = { buildDemoMonthData, applyDemoMonth, clearDemoMonth };
