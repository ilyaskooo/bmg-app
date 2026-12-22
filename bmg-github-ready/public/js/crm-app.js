(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ico = (name, cls = 'ico') => window.bmgIcon(name, cls);

  const state = {
    token: localStorage.getItem('bmg_crm_token') || '',
    staff: null,
    pending2FA: null,
    settings: {},
    allergens: [],
    section: 'overview',
    period: 'today',
    deptFilter: 'all',
    dishSort: 'revenue',
    zoneFilter: 'all',
    selectedTableId: 't5',
    layoutEdit: false,
    transferFromId: null,
    mergeFromId: null,
    kdsDept: 'kitchen',
    kdsMobileCol: 'new',
    bookingView: 'timeline', // timeline | calendar
    bookingDate: new Date().toISOString().slice(0, 10),
    menuSearch: '',
    menuDept: 'all',
    revealPii: false,
    selectedGuestId: null,
    guestQuery: '',
    chatTab: 'channel', // channel | dm | guest
    chatTargetId: 'general',
    chatMobileOpen: false,
    chatUnreadTotal: 0,
    liveConnected: false,
    sse: null,
  };

  const hasPerm = (p) => Boolean(state.staff?.permissions?.includes(p));
  const cur = () => state.settings?.currency || '₼';
  const money = (v) => `${Number(v || 0).toFixed(2).replace('.', ',')} ${cur()}`;
  const deptLabel = (d) => ({ kitchen: 'Кухня', bar: 'Бар', hookah: 'Кальянная', service: 'Сервис' }[d] || d);
  const reqLabel = (s) => ({ sent: 'Отправлено', received: 'Получено', read: 'Прочитано', confirmed: 'Подтверждено', staff_will_contact: 'Сотрудник свяжется' }[s] || s);
  const bookingStatusLabel = (s) => ({
    new: 'Новая',
    confirmed: 'Подтверждена',
    arrived: 'Гость прибыл',
    completed: 'Завершена',
    cancelled_guest: 'Отменена гостем',
    cancelled_venue: 'Отменена заведением',
    no_show: 'Не пришёл',
  }[s] || s);

  function deltaPill(val, { suffix = '%', invert = false } = {}) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return '<span class="delta-pill flat">н/д</span>';
    const num = Number(val);
    if (num === 0) return `<span class="delta-pill flat">0${suffix}</span>`;
    const positive = invert ? num < 0 : num > 0;
    const arrow = num > 0 ? '▲' : '▼';
    const cls = positive ? '' : 'neg';
    return `<span class="delta-pill ${cls}">${arrow} ${num > 0 ? '+' : ''}${num}${suffix}</span>`;
  }

  function exportAnalyticsCSV(data) {
    const rows = [
      ['Дата', 'День', 'Выручка', 'Кухня', 'Бар', 'Кальянная', 'Заказы', 'Средний чек', 'Оценка'],
      ...(data.charts.revenueByDay || []).map((r, i) => [
        r.date || '',
        r.label,
        r.revenue,
        r.kitchen,
        r.bar,
        r.hookah,
        r.orders,
        r.avgCheck,
        data.charts.ratingsTrend?.[i]?.rating ?? '',
      ]),
    ];
    const csv = '\uFEFF' + rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `bmg-analytics-${data.period}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('Отчёт CSV выгружен');
  }

  function toast(msg, kind = 'ok') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    document.getElementById('toast-stack').appendChild(el);
    setTimeout(() => el.remove(), 3800);
  }

  async function api(url, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function closeModal() { document.getElementById('modal-root').innerHTML = ''; }
  function openModal(html) {
    document.getElementById('modal-root').innerHTML = `<div class="modal-backdrop" id="mb"><div class="modal">${html}</div></div>`;
    document.getElementById('mb').addEventListener('click', (e) => { if (e.target.id === 'mb') closeModal(); });
  }

  // Slide-over Database Inspector Drawer: every chart opens its underlying DB records!
  async function openDrillDown({ type, value, extra }) {
    const root = document.getElementById('modal-root');
    root.innerHTML = `<div class="drill-backdrop" id="db-bd"><div class="drill-drawer"><div class="drill-head"><div class="row-between"><strong>Загрузка записей БД...</strong><button class="btn btn-sm" id="db-cl">✕</button></div></div><div class="drill-body"><div class="muted">Выборка данных...</div></div></div></div>`;
    const close = () => { root.innerHTML = ''; };
    document.getElementById('db-bd').addEventListener('click', (e) => { if (e.target.id === 'db-bd') close(); });
    document.getElementById('db-cl').onclick = close;

    try {
      const qs = new URLSearchParams({ type: type || 'day', value: value || '', extra: extra || '' });
      const d = await api(`/api/crm/analytics/drilldown?${qs}`);

      const renderOrdersList = (orders) => (orders || []).map((o) => `
        <div class="drill-record">
          <div class="row-between">
            <div><strong>Заказ ${esc(o.id)}</strong> · <span style="color:var(--accent)">Стол №${esc(o.tableNumber)}</span></div>
            <strong style="color:var(--accent)">${money(o.total)}</strong>
          </div>
          <div class="small muted mt-1">${new Date(o.createdAt).toLocaleString('ru-RU')} · источник: <strong>${esc(o.source)}</strong> · ${o.waiterAccepted ? 'принят' : 'ожидает'}</div>
          ${o.allergyFlag ? `<div class="badge ${o.allergyConfirmed ? 'badge-ok' : 'badge-danger'} mt-1">${o.allergyConfirmed ? 'Аллергия подтв.' : 'Аллергия не подтв.'}</div>` : ''}
          <div class="small mt-1">${(o.items || []).map((i) => `<span style="display:inline-block;margin-right:8px">• ${esc(i.name)} ×${i.qty} (${money(i.unitPrice)})</span>`).join('')}</div>
        </div>`).join('') || '<div class="muted small">Живых заказов в этой выборке нет.</div>';

      const renderBookingsList = (bookings) => (bookings || []).map((b) => `
        <div class="drill-record">
          <div class="row-between">
            <div><strong>${esc(b.code)}</strong> · ${esc(b.guestName)} (${b.guestsCount} чел.)</div>
            <span class="badge ${b.status === 'no_show' ? 'badge-danger' : (b.status === 'confirmed' || b.status === 'arrived' || b.status === 'completed') ? 'badge-ok' : 'badge-warn'}">${esc(bookingStatusLabel(b.status))}</span>
          </div>
          <div class="small muted mt-1">${esc(b.date)} ${esc(b.time)} · Стол №${esc(b.tableNumber)} · Тел.: ${esc(b.phone)}</div>
          ${b.notes ? `<div class="small mt-1">${esc(b.notes)}</div>` : ''}
          ${b.hasPreorder || b.depositConfirmed ? `<div class="row mt-1">${b.hasPreorder ? '<span class="badge badge-info">Предзаказ</span>' : ''}${b.depositConfirmed ? `<span class="badge badge-ok">Депозит ${money(b.depositAmount)}</span>` : ''}</div>` : ''}
        </div>`).join('') || '<div class="muted small">Броней в этой выборке нет.</div>';

      const renderReviewsList = (reviews) => (reviews || []).map((r) => `
        <div class="drill-record">
          <div class="row-between"><strong>${esc(r.displayName)}</strong><span class="badge badge-neutral">Смена: ${esc(r.shiftName)}</span></div>
          <div class="small mt-1">${Object.entries(r.ratings || {}).map(([dk, v]) => `${esc(deptLabel(dk))}: <strong>${v}/5</strong>`).join(' · ')}</div>
          <div class="small mt-1">${esc(r.comment || '')}</div>
          ${r.venueReply ? `<div class="banner banner-info small mt-1" style="margin-bottom:0;padding:6px 8px"><strong>Ответ:</strong> ${esc(r.venueReply)}</div>` : ''}
        </div>`).join('') || '<div class="muted small">Отзывов в этой выборке нет.</div>';

      let bodyHtml = '';
      if (d.dayBreakdown) {
        bodyHtml += `<div class="drill-record"><div class="small muted mb-1">Разбивка выручки дня по цехам</div><div class="row">
          <span class="badge badge-accent">Кухня: ${money(d.dayBreakdown.kitchen)}</span>
          <span class="badge badge-ok">Бар: ${money(d.dayBreakdown.bar)}</span>
          <span class="badge badge-info">Кальян: ${money(d.dayBreakdown.hookah)}</span>
        </div></div>`;
      }
      if (d.recordsKind === 'orders') {
        bodyHtml += `<h4 class="mt-2 mb-1">Заказы (${(d.orders || []).length})</h4>${renderOrdersList(d.orders)}`;
        if (d.bookings?.length) bodyHtml += `<h4 class="mt-2 mb-1">Брони дня (${d.bookings.length})</h4>${renderBookingsList(d.bookings)}`;
      } else if (d.recordsKind === 'items') {
        bodyHtml += `<h4 class="mt-2 mb-1">Проданные позиции (${(d.items || []).length})</h4>${(d.items || []).map((it) => `
          <div class="drill-record row-between">
            <div><strong>${esc(it.name)}</strong><div class="small muted">${esc(deptLabel(it.department))} · ${it.qty} шт.</div></div>
            <strong style="color:var(--accent)">${money(it.revenue)}</strong>
          </div>`).join('') || '<div class="muted small">Нет позиций</div>'}`;
        if (d.bookings?.length) bodyHtml += `<h4 class="mt-2 mb-1">Брони дня</h4>${renderBookingsList(d.bookings)}`;
      } else if (d.recordsKind === 'dept_lines') {
        bodyHtml += `<h4 class="mt-2 mb-1">Активные строки заказов (${(d.orderLines || []).length})</h4>${(d.orderLines || []).map((l) => `
          <div class="drill-record row-between">
            <div><strong>${esc(l.name)}</strong> ×${l.qty}<div class="small muted">Стол №${esc(l.tableNumber)} · ${esc(l.orderId)} · ${esc(l.status)}</div></div>
            <strong style="color:var(--accent)">${money(l.total)}</strong>
          </div>`).join('') || '<div class="muted small">Активных строк нет</div>'}`;
        bodyHtml += `<h4 class="mt-2 mb-1">Меню подразделения (первые ${(d.menuItems || []).length})</h4>${(d.menuItems || []).map((m) => `
          <div class="drill-record row-between small">
            <span><strong>${esc(m.name)}</strong> · ${esc(m.categoryName)} ${m.stopList ? '<span class="badge badge-danger">Стоп</span>' : ''}</span>
            <strong>${money(m.price)}</strong>
          </div>`).join('')}`;
      } else if (d.recordsKind === 'dish') {
        if (d.menuItem) {
          bodyHtml += `<div class="drill-record"><div class="small muted">Техкарта и аллергены</div><div class="small mt-1">${esc(d.menuItem.techCard || 'Техкарта не заполнена')}</div><div class="small muted mt-1">Аллергены: ${esc((d.menuItem.allergens || []).join(', ') || 'не отмечены')} (${d.menuItem.verifiedByChef ? 'проверено шефом' : 'НЕ проверено шефом'})</div></div>`;
        }
        bodyHtml += `<h4 class="mt-2 mb-1">Живые заказы с позицией (${(d.matchingOrders || []).length})</h4>${(d.matchingOrders || []).map((m) => `
          <div class="drill-record row-between small">
            <div><strong>Стол №${esc(m.tableNumber)}</strong> · ${esc(m.orderId)} · ×${m.qty}<div class="muted">${esc(m.status)} ${m.comment ? `· «${esc(m.comment)}»` : ''}</div></div>
            <strong style="color:var(--accent)">${money(m.total)}</strong>
          </div>`).join('') || '<div class="muted small">В живых заказах сегодня не найдена.</div>'}`;
        if (d.histDays?.length) {
          bodyHtml += `<h4 class="mt-2 mb-1">Продажи по дням (архив)</h4>${d.histDays.map((hd) => `<div class="drill-record row-between small"><span>${esc(hd.date)}</span><strong>${hd.count} шт.</strong></div>`).join('')}`;
        }
      } else if (d.recordsKind === 'orders_and_bookings') {
        bodyHtml += `<h4 class="mt-2 mb-1">Заказы (${(d.orders || []).length})</h4>${renderOrdersList(d.orders)}`;
        bodyHtml += `<h4 class="mt-2 mb-1">Брони (${(d.bookings || []).length})</h4>${renderBookingsList(d.bookings)}`;
      } else if (d.recordsKind === 'bookings') {
        bodyHtml += renderBookingsList(d.bookings);
      } else if (d.recordsKind === 'reviews') {
        bodyHtml += renderReviewsList(d.reviews);
      }

      root.innerHTML = `
        <div class="drill-backdrop" id="db-bd">
          <div class="drill-drawer">
            <div class="drill-head">
              <div class="row-between">
                <div>
                  <div class="small" style="color:var(--accent);font-weight:700;letter-spacing:0.06em;text-transform:uppercase">База данных · ${esc(d.sourceTable)}</div>
                  <h2 style="margin:2px 0 0;font-size:21px;color:var(--text)">${esc(d.title)}</h2>
                  <div class="small muted">${esc(d.subtitle || '')}</div>
                </div>
                <button class="btn btn-sm" id="db-cl">✕</button>
              </div>
              <div class="drill-summary">
                ${(d.summary || []).map((s) => `<div class="drill-sum-box"><small>${esc(s.label)}</small><strong>${esc(s.value)}</strong></div>`).join('')}
              </div>
              <input id="db-filter" class="input mt-2" placeholder="Фильтр по записям...">
            </div>
            <div class="drill-body" id="db-list">${bodyHtml}</div>
            <div class="drill-foot">
              <button class="btn btn-sm" id="db-json">${ico('file')} Скачать JSON</button>
              <div class="row">
                <button class="btn btn-sm" id="db-close2">Закрыть</button>
                ${d.navigateTo ? `<button class="btn btn-sm btn-primary" id="db-go">${esc(d.navigateLabel || 'Открыть раздел')} →</button>` : ''}
              </div>
            </div>
          </div>
        </div>`;

      const closeFn = () => { root.innerHTML = ''; };
      document.getElementById('db-bd').addEventListener('click', (e) => { if (e.target.id === 'db-bd') closeFn(); });
      document.getElementById('db-cl').onclick = closeFn;
      document.getElementById('db-close2').onclick = closeFn;
      const goBtn = document.getElementById('db-go');
      if (goBtn) goBtn.onclick = () => {
        if (d.navigateTableId) state.selectedTableId = d.navigateTableId;
        closeFn();
        goSection(d.navigateTo);
      };
      document.getElementById('db-filter').oninput = (e) => {
        const q = e.target.value.trim().toLowerCase();
        document.querySelectorAll('#db-list .drill-record').forEach((el) => {
          el.style.display = !q || el.textContent.toLowerCase().includes(q) ? '' : 'none';
        });
      };
      document.getElementById('db-json').onclick = () => {
        const blob = new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `bmg-db-${type}-${value || 'slice'}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
        toast('Выборка БД сохранена (JSON)');
      };
    } catch (err) {
      root.innerHTML = `<div class="drill-backdrop" id="db-bd"><div class="drill-drawer"><div class="drill-head"><div class="row-between"><strong>Ошибка выборки</strong><button class="btn btn-sm" id="db-cl">✕</button></div></div><div class="drill-body"><div class="banner banner-danger">${esc(err.message)}</div></div></div></div>`;
      document.getElementById('db-cl').onclick = close;
      document.getElementById('db-bd').addEventListener('click', (e) => { if (e.target.id === 'db-bd') close(); });
    }
  }

  // Real-time Server-Sent Events sync across devices
  function connectSSE() {
    if (state.sse) { state.sse.close(); state.sse = null; }
    if (!state.token) return;
    // Pass token via cookie for EventSource compatibility
    document.cookie = `bmg_token=${encodeURIComponent(state.token)}; path=/; SameSite=Lax`;
    try {
      const es = new EventSource('/api/crm/events');
      state.sse = es;
      es.addEventListener('connected', () => { state.liveConnected = true; updateLiveIndicator(); });
      es.onerror = () => { state.liveConnected = false; updateLiveIndicator(); };
      const softRefresh = (sections) => {
        if (sections.includes(state.section)) renderSection();
      };
      es.addEventListener('order_updated', () => { toast('Обновлён заказ', 'ok'); softRefresh(['overview', 'orders', 'floor', 'shift']); });
      es.addEventListener('booking_updated', () => { toast('Обновлена бронь', 'ok'); softRefresh(['overview', 'bookings', 'floor', 'shift']); });
      es.addEventListener('floor_updated', () => softRefresh(['overview', 'floor', 'shift']));
      es.addEventListener('menu_updated', () => softRefresh(['menu', 'recommendations']));
      es.addEventListener('chat_message', () => { refreshUnreadCount(); if (state.section === 'chat' && state.chatTab === 'channel') renderSection(); });
      es.addEventListener('dm_message', (e) => {
        const d = JSON.parse(e.data || '{}');
        if (d.from !== state.staff?.id) toast(`Личное сообщение от ${d.msg?.senderName || 'коллеги'}`);
        refreshUnreadCount();
        if (state.section === 'chat' && state.chatTab === 'dm') renderSection();
      });
      es.addEventListener('guest_chat', (e) => {
        const d = JSON.parse(e.data || '{}');
        if (d.msg?.sender === 'guest') toast(`Сообщение от гостя ${d.guestName || ''}`);
        refreshUnreadCount();
        if (state.section === 'chat' && state.chatTab === 'guest') renderSection();
        if (state.section === 'overview') renderSection();
      });
    } catch { /* ignore */ }
  }

  function updateLiveIndicator() {
    const dot = document.getElementById('live-dot');
    const lbl = document.getElementById('live-lbl');
    if (dot) dot.classList.toggle('off', !state.liveConnected);
    if (lbl) lbl.textContent = state.liveConnected ? 'Live' : 'Синхр.';
  }

  async function refreshUnreadCount() {
    if (!hasPerm('chat.view')) return;
    try {
      const ov = await api('/api/crm/chat/overview');
      state.chatUnreadTotal = ov.totalUnread || 0;
      document.querySelectorAll('[data-chat-badge]').forEach((el) => {
        el.textContent = state.chatUnreadTotal || '';
        el.style.display = state.chatUnreadTotal ? 'inline-flex' : 'none';
      });
    } catch { /* ignore */ }
  }

  async function init() {
    if (window.BMG_CHARTS?.onDrill) window.BMG_CHARTS.onDrill(openDrillDown);
    if (state.token) {
      try {
        const me = await api('/api/crm/me');
        state.staff = me.staff;
        state.settings = me.settings;
        state.allergens = me.allergens || [];
        if (me.requires2FA) {
          state.pending2FA = { staff: me.staff, demo2FACode: '' };
          return render2FA();
        }
        chooseDefaultSection();
        connectSSE();
        await refreshUnreadCount();
        return renderShell();
      } catch {
        state.token = '';
        localStorage.removeItem('bmg_crm_token');
      }
    }
    renderLogin();
  }

  function chooseDefaultSection() {
    if (hasPerm('dashboard.view')) state.section = 'overview';
    else if (hasPerm('floor.view')) state.section = 'floor';
    else if (hasPerm('orders.view')) state.section = 'orders';
    else if (hasPerm('chat.view')) state.section = 'chat';
    else state.section = 'menu';
  }

  const NAV_ITEMS = [
    ['overview', 'Обзор', 'overview', 'dashboard.view'],
    ['floor', 'Зал', 'floor', 'floor.view'],
    ['orders', 'Заказы', 'orders', 'orders.view'],
    ['bookings', 'Брони', 'bookings', 'bookings.view'],
    ['chat', 'Чат и личные', 'chat', 'chat.view'],
    ['guests', 'Гости', 'guests', 'guests.view'],
    ['menu', 'Меню и стоп', 'menu', 'menu.view'],
    ['recommendations', 'Рекомендации', 'sparkles', 'recommendations.manage'],
    ['reviews', 'Отзывы', 'star', 'reviews.view'],
    ['analytics', 'Аналитика', 'analytics', 'dashboard.view'],
    ['checks', 'Чеки', 'receipt', 'finance.view'],
    ['documents', 'Документы', 'file', 'documents.view'],
    ['outage', 'Сбой / бланк', 'wifiOff', 'outage.manage'],
    ['roles', 'Персонал', 'shield', 'roles.manage'],
    ['settings', 'Настройки', 'settings', 'settings.manage'],
    ['audit', 'Журнал', 'audit', 'audit.view'],
  ];

  function renderLogin() {
    if (state.sse) { state.sse.close(); state.sse = null; }
    document.getElementById('crm-root').innerHTML = `
      <div class="container" style="max-width:820px;padding-top:46px">
        <div style="text-align:center;margin-bottom:26px">
          <h1 style="font-size:34px;color:var(--accent)">Be My Guest</h1>
          <p class="muted">BMG CRM · Операционная система лаунж-ресторана</p>
        </div>
        <div class="grid-2">
          <div class="card">
            <h2 style="display:flex;align-items:center;gap:8px">${ico('shield')} Вход сотрудника</h2>
            <p class="muted small">Для владельца и руководства действует двухфакторная проверка (2FA).</p>
            <div class="field"><label>Логин</label><input id="lg-user" class="input" value="owner"></div>
            <div class="field"><label>Пароль</label><input id="lg-pass" type="password" class="input" value="owner123"></div>
            <button class="btn btn-primary" style="width:100%" id="btn-lg">Войти в CRM</button>
            <div class="small muted mt-2" style="line-height:1.7">
              Демо: <code>owner</code> / <code>owner123</code> (2FA) · <code>admin</code> / <code>admin123</code> (2FA)<br>
              Цех: <code>chef</code> / <code>chef123</code> · <code>waiter</code> / <code>waiter123</code> · <code>bar</code> / <code>bar123</code>
            </div>
          </div>
          <div class="card">
            <h2 style="display:flex;align-items:center;gap:8px">${ico('key')} Быстрый вход по PIN</h2>
            <p class="muted small">Удобно для планшетов и терминалов кухни, бара и кальянной.</p>
            <div class="field"><label>Личный PIN</label><input id="lg-pin" class="input" placeholder="4 цифры" value="3333" style="font-size:20px;letter-spacing:0.25em;text-align:center"></div>
            <div class="chips mb-2">
              <button class="chip" data-qpin="3333">3333 Шеф</button>
              <button class="chip" data-qpin="4444">4444 Официант</button>
              <button class="chip" data-qpin="5555">5555 Бармен</button>
              <button class="chip" data-qpin="6666">6666 Кальянщик</button>
            </div>
            <button class="btn" style="width:100%" id="btn-lg-pin">Открыть смену по PIN</button>
            <div class="mt-3" style="text-align:center"><a href="/guest" class="small">← Перейти в приложение гостя BMG Guest</a></div>
          </div>
        </div>
      </div>`;
    document.querySelectorAll('[data-qpin]').forEach((b) => { b.onclick = () => { document.getElementById('lg-pin').value = b.dataset.qpin; }; });
    document.getElementById('btn-lg').onclick = async () => {
      try {
        const r = await api('/api/crm/auth/login', { method: 'POST', body: JSON.stringify({ username: document.getElementById('lg-user').value, password: document.getElementById('lg-pass').value }) });
        state.token = r.token; localStorage.setItem('bmg_crm_token', r.token);
        state.staff = r.staff;
        if (r.requires2FA) { state.pending2FA = r; return render2FA(); }
        await finishAuth();
      } catch (err) { toast(err.message, 'error'); }
    };
    document.getElementById('btn-lg-pin').onclick = async () => {
      try {
        const r = await api('/api/crm/auth/pin-switch', { method: 'POST', body: JSON.stringify({ pin: document.getElementById('lg-pin').value }) });
        state.token = r.token; localStorage.setItem('bmg_crm_token', r.token);
        state.staff = r.staff;
        if (r.requires2FA) { state.pending2FA = r; return render2FA(); }
        await finishAuth();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  function render2FA() {
    const code = state.pending2FA?.demo2FACode || '';
    document.getElementById('crm-root').innerHTML = `
      <div class="container" style="max-width:420px;padding-top:64px">
        <div class="card">
          <h2 style="display:flex;align-items:center;gap:8px">${ico('shield')} Проверка 2FA</h2>
          <p class="muted small">Аккаунт: <strong>${esc(state.staff?.name)}</strong></p>
          ${code ? `<div class="banner banner-info small">Демо-код 2FA: <strong style="font-size:18px;letter-spacing:0.15em">${esc(code)}</strong></div>` : ''}
          <div class="field"><label>6-значный код</label><input id="tfa-code" class="input" value="${esc(code)}" style="text-align:center;font-size:20px;letter-spacing:0.2em"></div>
          <button class="btn btn-primary" style="width:100%" id="btn-tfa">Подтвердить вход</button>
        </div>
      </div>`;
    document.getElementById('btn-tfa').onclick = async () => {
      try {
        await api('/api/crm/auth/verify-2fa', { method: 'POST', body: JSON.stringify({ code: document.getElementById('tfa-code').value }) });
        state.pending2FA = null;
        await finishAuth();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  async function finishAuth() {
    const me = await api('/api/crm/me');
    state.staff = me.staff;
    state.settings = me.settings;
    state.allergens = me.allergens || [];
    chooseDefaultSection();
    connectSSE();
    await refreshUnreadCount();
    renderShell();
  }

  function goSection(sec) {
    state.section = sec;
    state.chatMobileOpen = false;
    renderShell();
  }

  function renderShell() {
    const visible = NAV_ITEMS.filter(([, , , perm]) => !perm || hasPerm(perm));
    const currentDef = NAV_ITEMS.find((x) => x[0] === state.section) || visible[0];
    const initials = (state.staff?.name || 'B').slice(0, 1).toUpperCase();
    const bottomDefs = [
      ['overview', 'Обзор', 'overview'],
      ['floor', 'Зал', 'floor'],
      ['orders', 'Заказы', 'orders'],
      ['chat', 'Чат', 'chat'],
    ].filter(([id]) => visible.some((v) => v[0] === id));

    document.getElementById('crm-root').innerHTML = `
      <div class="crm-shell">
        <aside class="crm-side-new no-print">
          <div class="side-brand">
            <h1>BMG</h1>
            <small>Be My Guest · CRM</small>
          </div>
          ${visible.map(([id, label, icon]) => `
            <button class="side-link ${state.section === id ? 'active' : ''}" data-nav="${id}" title="${esc(label)}">
              ${ico(icon)}
              <span class="side-lbl">${esc(label)}</span>
              ${id === 'chat' ? `<span class="side-badge" data-chat-badge style="display:${state.chatUnreadTotal ? 'inline-flex' : 'none'}">${state.chatUnreadTotal || ''}</span>` : ''}
            </button>`).join('')}
          <div class="side-user">
            <div class="ava">${esc(initials)}</div>
            <div class="side-user-meta" style="min-width:0">
              <div style="font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(state.staff?.name)}</div>
              <div style="font-size:11px;color:var(--text-subtle)">${esc((state.staff?.roles || []).join(', '))}</div>
            </div>
          </div>
        </aside>

        <div class="crm-body">
          <header class="crm-topbar no-print">
            <div class="row">
              <strong style="font-family:var(--font-display);font-size:20px;color:var(--accent)">${esc(currentDef ? currentDef[1] : 'CRM')}</strong>
              <span class="badge badge-neutral"><i class="live-dot ${state.liveConnected ? '' : 'off'}" id="live-dot"></i> <span id="live-lbl">${state.liveConnected ? 'Live' : 'Синхр.'}</span></span>
              ${state.settings.outageMode ? `<span class="badge badge-danger">РЕЗЕРВНЫЙ РЕЖИМ</span>` : ''}
            </div>
            <div class="row">
              <button class="btn btn-sm" id="btn-pin-sw" title="Переключить сотрудника по PIN">${ico('key')} <span class="hide-xs">PIN</span></button>
              <a class="btn btn-sm" href="/guest" title="Открыть приложение гостя">Guest</a>
              <button class="btn btn-sm" id="btn-logout" title="Выйти">${ico('logout')}</button>
            </div>
          </header>

          <main class="crm-content" id="crm-main"><div class="muted">Загрузка...</div></main>
        </div>

        <nav class="bottom-nav no-print">
          ${bottomDefs.map(([id, lbl, ic]) => `
            <button class="bnav ${state.section === id ? 'active' : ''}" data-nav="${id}">
              ${ico(ic)}<span>${esc(lbl)}</span>
              ${id === 'chat' ? `<span class="bnav-dot" data-chat-badge style="display:${state.chatUnreadTotal ? 'flex' : 'none'}">${state.chatUnreadTotal || ''}</span>` : ''}
            </button>`).join('')}
          <button class="bnav" id="btn-more-sheet">${ico('more')}<span>Ещё</span></button>
        </nav>
      </div>`;

    document.querySelectorAll('[data-nav]').forEach((b) => { b.onclick = () => goSection(b.dataset.nav); });
    document.getElementById('btn-logout').onclick = async () => {
      await api('/api/crm/auth/logout', { method: 'POST' }).catch(() => {});
      state.token = ''; state.staff = null;
      localStorage.removeItem('bmg_crm_token');
      renderLogin();
    };
    document.getElementById('btn-pin-sw').onclick = openPinModal;
    document.getElementById('btn-more-sheet').onclick = () => {
      openModal(`
        <h2>Все разделы CRM</h2>
        <div class="more-sheet-grid mt-2">
          ${visible.map(([id, lbl, ic]) => `<button class="more-tile" data-mnav="${id}">${ico(ic, 'ico ico-lg')}<span>${esc(lbl)}</span></button>`).join('')}
        </div>
        <div class="row mt-3"><button class="btn" style="width:100%" id="mc">Закрыть</button></div>
      `);
      document.getElementById('mc').onclick = closeModal;
      document.querySelectorAll('[data-mnav]').forEach((b) => { b.onclick = () => { closeModal(); goSection(b.dataset.mnav); }; });
    };

    renderSection();
  }

  function openPinModal() {
    openModal(`
      <h2>Быстрая смена по PIN</h2>
      <p class="small muted">Демо: <code>3333</code> шеф · <code>4444</code> официант · <code>5555</code> бармен · <code>6666</code> кальянщик</p>
      <input id="sw-pin" class="input" placeholder="4 цифры" style="text-align:center;font-size:20px;letter-spacing:0.25em">
      <div class="row mt-2"><button class="btn btn-primary" style="flex:1" id="sw-go">Переключить</button><button class="btn" id="sw-no">Отмена</button></div>
    `);
    document.getElementById('sw-no').onclick = closeModal;
    document.getElementById('sw-go').onclick = async () => {
      try {
        const r = await api('/api/crm/auth/pin-switch', { method: 'POST', body: JSON.stringify({ pin: document.getElementById('sw-pin').value }) });
        state.token = r.token; localStorage.setItem('bmg_crm_token', r.token);
        state.staff = r.staff; closeModal();
        if (r.requires2FA) { state.pending2FA = r; return render2FA(); }
        toast(`Смена: ${r.staff.name}`);
        await finishAuth();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  async function renderSection() {
    const main = document.getElementById('crm-main');
    if (!main) return;
    try {
      if (state.section === 'overview') await renderOverview(main);
      else if (state.section === 'floor') await renderFloor(main);
      else if (state.section === 'orders') await renderOrders(main);
      else if (state.section === 'bookings') await renderBookings(main);
      else if (state.section === 'chat') await renderChat(main);
      else if (state.section === 'guests') await renderGuests(main);
      else if (state.section === 'menu') await renderMenu(main);
      else if (state.section === 'recommendations') await renderRecommendations(main);
      else if (state.section === 'reviews') await renderReviews(main);
      else if (state.section === 'analytics') await renderAnalytics(main);
      else if (state.section === 'checks') await renderChecks(main);
      else if (state.section === 'documents') await renderDocuments(main);
      else if (state.section === 'outage') await renderOutage(main);
      else if (state.section === 'roles') await renderRoles(main);
      else if (state.section === 'settings') await renderSettings(main);
      else if (state.section === 'audit') await renderAudit(main);
    } catch (err) {
      main.innerHTML = `<div class="banner banner-danger">${esc(err.message)}</div>`;
    }
  }

  // 1. OVERVIEW (Executive KPIs + Delta Pills + Sparklines + Stacked Bars + Live Ops + Attention)
  async function renderOverview(main) {
    const data = await api(`/api/crm/analytics?period=${state.period}&dept=${state.deptFilter}`);
    const k = data.kpis;
    const dl = data.deltas || {};
    const sp = data.sparklines || {};
    const op = data.operations || {};
    const ch = data.charts;
    const showRev = state.dishSort === 'revenue';
    const sortedDishes = [...(ch.popularDishes || [])].sort((a, b) => showRev ? (b.revenue - a.revenue) : (b.count - a.count));

    main.innerHTML = `
      <div class="row-between mb-2">
        <div class="seg" id="ov-dept">
          ${[['all', 'Все цеха'], ['kitchen', 'Кухня'], ['bar', 'Бар'], ['hookah', 'Кальян']].map(([d, l]) => `<button class="${state.deptFilter === d ? 'active' : ''}" data-d="${d}">${l}</button>`).join('')}
        </div>
        <div class="row">
          <div class="seg" id="ov-period">
            ${[['today', 'Сегодня'], ['week', 'Неделя'], ['month', '14 дней']].map(([p, l]) => `<button class="${state.period === p ? 'active' : ''}" data-p="${p}">${l}</button>`).join('')}
          </div>
          <button class="btn btn-sm" id="ov-full-an">${ico('analytics')} Детальнее</button>
        </div>
      </div>

      <div class="ops-pills">
        <button class="ops-pill" data-jump="orders" style="${op.openAllergies ? 'border-color:var(--danger);color:var(--danger)' : ''}">${ico('alert')} Аллергии: <strong>${op.openAllergies || 0}</strong></button>
        <button class="ops-pill" data-jump="orders">${ico('orders')} Принять заказы: <strong>${op.pendingAccept || 0}</strong></button>
        <button class="ops-pill" data-jump="menu">${ico('menu')} Стоп-лист: <strong>${op.stopListCount || 0}</strong></button>
        <button class="ops-pill" data-jump="chat">${ico('chat')} Сообщения: <strong>${op.unreadGuestMsgs || 0}</strong></button>
        <button class="ops-pill" data-jump="floor"><i class="dot" style="background:var(--tbl-green)"></i>Занято: ${op.tableCounts?.green || 0} · <i class="dot" style="background:var(--tbl-red);margin-left:4px"></i>Счёт: ${op.tableCounts?.red || 0}</button>
      </div>

      <div class="kpi-strip">
        <div class="kpi-pro">
          <div class="k-lbl">Выручка ${ico('receipt')}</div>
          <div class="k-val">${money(k.revenue)}</div>
          <div class="kpi-foot">${deltaPill(dl.revenuePct)}${window.BMG_CHARTS.sparkline(sp.revenue, { color: '#D8BC82', width: 72, height: 24 })}</div>
        </div>
        <div class="kpi-pro">
          <div class="k-lbl">Заказы ${ico('orders')}</div>
          <div class="k-val">${k.orders}</div>
          <div class="kpi-foot">${deltaPill(dl.ordersPct)}${window.BMG_CHARTS.sparkline(sp.orders, { color: '#4ADE80', width: 72, height: 24 })}</div>
        </div>
        <div class="kpi-pro">
          <div class="k-lbl">Средний чек ${ico('trend')}</div>
          <div class="k-val">${money(k.avgCheck)}</div>
          <div class="kpi-foot">${deltaPill(dl.avgCheckPct)}${window.BMG_CHARTS.sparkline(sp.avgCheck, { color: '#60A5FA', width: 72, height: 24 })}</div>
        </div>
        <div class="kpi-pro">
          <div class="k-lbl">Брони ${ico('bookings')}</div>
          <div class="k-val">${k.bookings}</div>
          <div class="kpi-foot">${deltaPill(dl.bookingsPct)}<span class="small muted">явка ${k.showRatePct}%</span></div>
        </div>
        <div class="kpi-pro">
          <div class="k-lbl">Неявки ${ico('alert')}</div>
          <div class="k-val" style="color:${k.noShows ? 'var(--warn)' : 'var(--ok)'}">${k.noShows}</div>
          <div class="kpi-foot">${deltaPill(dl.noShowsDiff, { suffix: '', invert: true })}<span class="small muted">${k.noShowRatePct}%</span></div>
        </div>
        <div class="kpi-pro">
          <div class="k-lbl">Оценка ${ico('star')}</div>
          <div class="k-val">${k.avgRating} ★</div>
          <div class="kpi-foot">${deltaPill(dl.ratingDiff, { suffix: '' })}${window.BMG_CHARTS.sparkline(sp.ratings, { color: '#D8BC82', width: 72, height: 24 })}</div>
        </div>
      </div>

      <div class="ov-main-grid">
        <div class="card">
          <div class="row-between mb-2">
            <div>
              <h3 style="margin:0">Выручка по дням</h3>
              <div class="small muted">Ср. ${money(ch.avgDailyRev)}/день · <span class="drill-hint">▸ Клик → записи БД</span></div>
            </div>
            <span class="badge badge-accent">Источник: ${esc(k.source)}</span>
          </div>
          ${window.BMG_CHARTS.stackedBar(ch.revenueByDay, { avgLine: ch.avgDailyRev, currency: cur(), deptFilter: state.deptFilter })}
        </div>

        <div class="card">
          <div class="row-between mb-2">
            <h3 style="display:flex;align-items:center;gap:6px;margin:0">${ico('alert')} Требует внимания</h3>
            <span class="badge ${data.attention.length ? 'badge-danger' : 'badge-ok'}">${data.attention.length}</span>
          </div>
          ${data.attention.length ? data.attention.slice(0, 6).map((a) => `
            <div class="attn-card ${a.severity}">
              <div style="min-width:0">
                <div style="font-size:13px;font-weight:700">${esc(a.title)}</div>
                <div class="small muted">${esc(a.subtitle)}</div>
              </div>
              <button class="btn btn-sm btn-primary" data-jump="${a.target}">Открыть</button>
            </div>`).join('') : '<div class="muted small">Всё спокойно — срочных событий нет.</div>'}
        </div>
      </div>

      <div class="ov-charts-grid">
        <div class="card">
          <div class="row-between mb-2">
            <div><h3 style="margin:0">Загрузка по часам</h3><span class="drill-hint">▸ Клик → заказы/брони часа</span></div>
            <span class="badge badge-ok">Пик: ${esc(data.insights?.peakHour?.label || '—')}</span>
          </div>
          ${window.BMG_CHARTS.area(ch.hourlyLoad, { valueKey: 'pct', labelKey: 'label', color: '#4ade80', suffix: '%', maxVal: 100, drillType: 'hour' })}
        </div>
        <div class="card">
          <div class="row-between mb-2">
            <div><h3 style="margin:0">Продажи подразделений</h3><span class="drill-hint">▸ Клик → база цеха</span></div>
            <span class="badge badge-accent">${money(k.totalAllDeptRev)}</span>
          </div>
          ${window.BMG_CHARTS.donut(ch.departments, { currency: cur() })}
          <div class="gauge-row mt-2">
            <div class="db-link" data-jump="floor" style="border-radius:14px">${window.BMG_CHARTS.gauge(k.occupancyPct, { label: 'Занятость зала', sub: `${k.occupiedTables} из ${k.totalTables} · открыть ▸`, color: '#4ADE80' })}</div>
            <div class="db-link" data-drill-type="funnel" data-drill-value="arrived" style="border-radius:14px">${window.BMG_CHARTS.gauge(k.showRatePct, { label: 'Доходимость броней', sub: `Неявок: ${k.noShowRatePct}% · БД ▸`, color: '#D8BC82' })}</div>
          </div>
        </div>
        <div class="card">
          <div class="row-between mb-2">
            <div><h3 style="margin:0">Топ позиций</h3><span class="drill-hint">▸ Клик → техкарта и заказы</span></div>
            <div class="seg" id="ov-dish-sort">
              <button class="${showRev ? 'active' : ''}" data-s="revenue">Выручка</button>
              <button class="${!showRev ? 'active' : ''}" data-s="count">Кол-во</button>
            </div>
          </div>
          ${window.BMG_CHARTS.horizBars(sortedDishes.slice(0, 6), { showRevenue: showRev, currency: cur() })}
        </div>
        <div class="card">
          <div class="row-between mb-2">
            <div><h3 style="margin:0">Динамика оценок</h3><span class="drill-hint">▸ Клик → база отзывов</span></div>
            <span class="badge badge-accent">★ ${k.avgRating}</span>
          </div>
          ${window.BMG_CHARTS.area(ch.ratingsTrend, { valueKey: 'rating', labelKey: 'label', color: '#D8BC82', minVal: 3.5, maxVal: 5, suffix: ' ★', drillType: 'rating' })}
        </div>
      </div>`;

    main.querySelectorAll('#ov-period button').forEach((b) => { b.onclick = () => { state.period = b.dataset.p; renderOverview(main); }; });
    main.querySelectorAll('#ov-dept button').forEach((b) => { b.onclick = () => { state.deptFilter = b.dataset.d; renderOverview(main); }; });
    main.querySelectorAll('#ov-dish-sort button').forEach((b) => { b.onclick = () => { state.dishSort = b.dataset.s; renderOverview(main); }; });
    main.querySelectorAll('[data-jump]').forEach((b) => { b.onclick = () => goSection(b.dataset.jump); });
    main.querySelector('#ov-full-an').onclick = () => goSection('analytics');
  }

  // 2. FLOOR PLAN (Interactive SVG + Drag Layout Edit + Detailed Card)
  async function renderFloor(main) {
    const [tData, oData, bData] = await Promise.all([api('/api/crm/tables'), api('/api/crm/orders'), api('/api/crm/bookings')]);
    const tables = tData.tables || [];
    const stMeta = {
      free: { fill: 'rgba(245,241,232,0.06)', stroke: 'rgba(245,241,232,0.32)', ink: '#F5F1E8', label: 'Свободен' },
      yellow: { fill: 'rgba(245,197,66,0.22)', stroke: '#F5C542', ink: '#FDE68A', label: 'Забронирован' },
      green: { fill: 'rgba(74,222,128,0.20)', stroke: '#4ADE80', ink: '#BBF7D0', label: 'Гости сидят' },
      red: { fill: 'rgba(248,113,113,0.22)', stroke: '#F87171', ink: '#FECACA', label: 'Запросили счёт' },
      out_of_service: { fill: 'rgba(148,163,184,0.12)', stroke: '#64748b', ink: '#cbd5e1', label: 'Вне работы' },
    };
    const sel = tables.find((t) => t.id === state.selectedTableId) || tables[0];
    const sm = stMeta[sel?.status || 'free'];
    const selOrders = sel ? (oData.orders || []).filter((o) => o.tableNumber === sel.number && o.items.some((i) => !i.cancelled && i.status !== 'done')) : [];
    const selBooking = sel ? (bData.bookings || []).find((b) => b.tableId === sel.id && ['new', 'confirmed', 'arrived'].includes(b.status)) : null;

    const tblCounts = { free: 0, yellow: 0, green: 0, red: 0 };
    for (const t of tables) if (tblCounts[t.status] !== undefined) tblCounts[t.status] += 1;
    const zones = ['all', ...Array.from(new Set(tables.map((t) => t.zone)))];

    // Helper: draw realistic chairs around each table based on capacity
    const drawChairs = (t, stroke) => {
      const seats = Math.max(2, Number(t.capacity || 2));
      const topBottom = Math.ceil(seats / 2);
      const chairs = [];
      for (let i = 0; i < topBottom; i++) {
        const cx = (t.w / (topBottom + 1)) * (i + 1) - 8;
        chairs.push(`<rect x="${cx.toFixed(1)}" y="-9" width="16" height="6" rx="3" fill="rgba(216,188,130,0.16)" stroke="${stroke}" stroke-width="0.9" opacity="0.65"/>`);
      }
      const bottom = seats - topBottom;
      for (let i = 0; i < bottom; i++) {
        const cx = (t.w / (bottom + 1)) * (i + 1) - 8;
        chairs.push(`<rect x="${cx.toFixed(1)}" y="${(t.h + 3).toFixed(1)}" width="16" height="6" rx="3" fill="rgba(216,188,130,0.16)" stroke="${stroke}" stroke-width="0.9" opacity="0.65"/>`);
      }
      return chairs.join('');
    };

    const tableStats = (t) => {
      const tOrds = (oData.orders || []).filter((o) => o.tableNumber === t.number);
      const rev = tOrds.reduce((s, o) => s + o.items.filter((i) => !i.cancelled).reduce((x, i) => x + Number(i.unitPrice || 0) * Number(i.qty || 1), 0), 0);
      const hasAlg = tOrds.some((o) => o.allergyFlag && !o.allergyConfirmed);
      const mins = t.visit?.arrivedAt ? Math.max(1, Math.round((Date.now() - new Date(t.visit.arrivedAt).getTime()) / 60000)) : 0;
      return { rev, hasAlg, mins, ordsCount: tOrds.length };
    };

    main.innerHTML = `
      <div class="row-between mb-2">
        <div class="row small muted">
          <span><i class="dot" style="background:var(--tbl-yellow)"></i>Бронь (${tblCounts.yellow})</span>
          <span><i class="dot" style="background:var(--tbl-green)"></i>Гости (${tblCounts.green})</span>
          <span><i class="dot" style="background:var(--tbl-red)"></i>Счёт (${tblCounts.red})</span>
          <span><i class="dot" style="background:var(--tbl-free)"></i>Свободно (${tblCounts.free})</span>
        </div>
        <div class="row">
          ${state.transferFromId ? `<button class="btn btn-sm btn-warn" id="cancel-tr">Отменить пересадку</button>` : ''}
          ${state.mergeFromId ? `<button class="btn btn-sm btn-warn" id="cancel-mg">Отменить объединение</button>` : ''}
          ${hasPerm('floor.manage') ? `<button class="btn btn-sm ${state.layoutEdit ? 'btn-primary' : ''}" id="btn-layout">${state.layoutEdit ? 'Сохранить схему' : 'Настроить схему'}</button>` : ''}
        </div>
      </div>

      <div class="chips mb-2" id="floor-zones">
        ${zones.map((z) => `<button class="chip ${state.zoneFilter === z ? 'active' : ''}" data-z="${esc(z)}">${z === 'all' ? 'Все зоны' : esc(z)}</button>`).join('')}
      </div>

      ${state.layoutEdit ? `<div class="banner banner-info small">Режим настройки: перетащите столы мышкой или пальцем и нажмите «Сохранить схему».</div>` : ''}

      <div class="floor-grid-pro">
        <div class="floor-board">
          <svg id="floor-svg" class="floor-svg" viewBox="0 0 680 410" style="width:100%;height:auto;display:block;touch-action:none">
            <defs>
              <filter id="glowGreen" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
              <filter id="glowYellow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
              <filter id="glowRed" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
            </defs>

            <!-- Architectural Lounge Zone Panels -->
            <rect x="46" y="24" width="498" height="236" rx="18" fill="rgba(216,188,130,0.025)" stroke="rgba(216,188,130,0.14)" stroke-dasharray="6 5"/>
            <text x="64" y="42" fill="rgba(216,188,130,0.68)" font-size="10.5" font-weight="700" letter-spacing="1.6">ОСНОВНОЙ ЗАЛ · У ОКНА</text>

            <rect x="556" y="24" width="96" height="236" rx="16" fill="rgba(20,58,43,0.55)" stroke="rgba(216,188,130,0.22)"/>
            <text x="604" y="144" text-anchor="middle" fill="rgba(216,188,130,0.55)" font-size="10" font-weight="700" letter-spacing="2" transform="rotate(-90 604 144)">БАР · КОФЕ · ЛАУНЖ</text>

            <rect x="46" y="274" width="268" height="114" rx="16" fill="rgba(74,222,128,0.03)" stroke="rgba(74,222,128,0.16)" stroke-dasharray="6 5"/>
            <text x="64" y="290" fill="rgba(74,222,128,0.65)" font-size="10" font-weight="700" letter-spacing="1.4">ТЕРРАСА</text>

            <rect x="322" y="274" width="222" height="114" rx="16" fill="rgba(216,188,130,0.06)" stroke="rgba(216,188,130,0.34)"/>
            <text x="338" y="290" fill="rgba(216,188,130,0.88)" font-size="10" font-weight="700" letter-spacing="1.4">VIP LOUNGE</text>

            <!-- Entrance marker -->
            <rect x="562" y="346" width="84" height="32" rx="8" fill="rgba(245,241,232,0.04)" stroke="rgba(245,241,232,0.22)"/>
            <text x="604" y="366" text-anchor="middle" fill="rgba(245,241,232,0.58)" font-size="9.5" font-weight="700" letter-spacing="1.2">ВХОД ↑</text>

            ${tables.map((t) => {
              const m = stMeta[t.status] || stMeta.free;
              const isSel = sel && t.id === sel.id;
              const dimmed = state.zoneFilter !== 'all' && t.zone !== state.zoneFilter;
              const st = tableStats(t);
              const filterAttr = t.status === 'green' ? 'filter="url(#glowGreen)"' : t.status === 'yellow' ? 'filter="url(#glowYellow)"' : t.status === 'red' ? 'filter="url(#glowRed)"' : '';
              return `
                <g class="floor-table" data-tid="${t.id}" transform="translate(${t.x},${t.y})" style="opacity:${dimmed ? 0.24 : 1};transition:opacity 0.2s">
                  ${drawChairs(t, m.stroke)}
                  <rect ${isSel ? filterAttr : ''} width="${t.w}" height="${t.h}" rx="${t.capacity <= 2 ? 22 : (t.zone === 'VIP Lounge' ? 18 : 12)}" fill="${m.fill}" stroke="${isSel ? '#F5F1E8' : m.stroke}" stroke-width="${isSel ? 3.2 : 2}"/>
                  <text x="${t.w / 2}" y="${t.h / 2 - (st.rev > 0 ? 7 : 3)}" text-anchor="middle" fill="${m.ink}" font-family="Segoe UI,system-ui,sans-serif" font-size="16" font-weight="700">№${esc(t.number)}${t.combinedWith ? '+' + esc(t.combinedWith) : ''}</text>
                  <text x="${t.w / 2}" y="${t.h / 2 + (st.rev > 0 ? 9 : 13)}" text-anchor="middle" fill="rgba(245,241,232,0.75)" font-size="9.5">${t.capacity} мест${st.mins ? ` · ${st.mins}м` : ''}</text>
                  ${st.rev > 0 ? `<text x="${t.w / 2}" y="${t.h / 2 + 22}" text-anchor="middle" fill="#D8BC82" font-size="9.5" font-weight="700">${st.rev.toFixed(0)} ${esc(cur())}</text>` : ''}
                  ${st.hasAlg ? `<circle cx="${t.w - 6}" cy="6" r="8" fill="#f87171" stroke="#081C14" stroke-width="1.5"/><text x="${t.w - 6}" y="10" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">!</text>` : ''}
                </g>`;
            }).join('')}
          </svg>
        </div>

        ${sel ? `
          <div class="table-drawer">
            <div class="row-between">
              <div>
                <div class="small muted">${esc(sel.zone)}</div>
                <div style="font-family:var(--font-display);font-size:28px;color:var(--accent);line-height:1.1">Стол №${esc(sel.number)}</div>
              </div>
              <span class="badge" style="background:${sm.fill};color:${sm.ink};border-color:${sm.stroke}">${sm.label}</span>
            </div>

            <div class="kv-grid">
              <div class="kv"><small>Вместимость</small><strong>${sel.capacity} мест</strong></div>
              <div class="kv"><small>Статус</small><strong>${sm.label}</strong></div>
              <div class="kv" style="grid-column:span 2"><small>Гости / бронь</small><strong>${esc(sel.visit?.guestName || selBooking?.guestName || 'Свободен')}${selBooking ? ` · ${esc(selBooking.code)} (${esc(selBooking.time)})` : ''}</strong></div>
            </div>

            ${selOrders.map((o) => `
              <div class="card" style="padding:10px;margin-bottom:8px;background:var(--surface-2)">
                <div class="row-between small"><strong>Заказ ${esc(o.id)}</strong><span class="badge badge-neutral">${esc(o.source)}</span></div>
                ${o.allergyFlag ? `<div class="banner ${o.allergyConfirmed ? 'banner-ok' : 'banner-danger'} small mt-1" style="margin-bottom:6px;padding:6px 8px"><span>${o.allergyConfirmed ? 'Аллергия подтверждена' : '⚠ Аллергия не подтверждена'}</span>${!o.allergyConfirmed && hasPerm('allergy.confirm') ? `<button class="btn btn-sm btn-ok" data-fa="${o.id}">Подтв.</button>` : ''}</div>` : ''}
                <div class="small mt-1">${o.items.filter((i) => !i.cancelled).map((i) => `<div>• ${esc(i.name)} ×${i.qty} — <strong>${money(i.unitPrice * i.qty)}</strong></div>`).join('')}</div>
              </div>`).join('') || `<div class="muted small mb-2">Активных заказов нет.</div>`}

            <div class="grid-2" style="grid-template-columns:1fr 1fr;gap:8px">
              ${!sel.visit && sel.status === 'free' ? `<button class="btn btn-primary btn-sm" id="tf-walkin">Посадить</button>` : `<button class="btn btn-primary btn-sm" id="tf-bill">${sel.status === 'red' ? 'Освободить' : 'Запрос счёта'}</button>`}
              <button class="btn btn-sm" id="tf-chat">${ico('chat')} Чат</button>
              <button class="btn btn-sm" data-drill-type="table" data-drill-value="${sel.id}">${ico('audit')} Записи БД</button>
              ${sel.visit ? `<button class="btn btn-sm btn-warn" id="tf-move">Пересадить</button>` : (sel.combinable ? `<button class="btn btn-sm" id="tf-merge">Объединить</button>` : '')}
            </div>
            <div class="chips mt-2">
              ${Object.entries(stMeta).map(([k, v]) => `<button class="chip ${sel.status === k ? 'active' : ''}" data-st="${k}">${esc(v.label)}</button>`).join('')}
            </div>
          </div>` : ''}
      </div>

      <div class="card mt-2">
        <div class="row-between">
          <div><h3 style="margin:0">Сводка по столам</h3><span class="drill-hint">▸ Клик на стол → история заказов и броней в БД</span></div>
          <span class="small muted">${tables.length} столов</span>
        </div>
        <div class="tbl-perf-grid">
          ${tables.map((t) => {
            const st = tableStats(t);
            const m = stMeta[t.status] || stMeta.free;
            return `
              <div class="tbl-perf-card" data-drill-type="table" data-drill-value="${t.id}">
                <div class="row-between">
                  <strong style="font-family:var(--font-display);font-size:17px;color:${m.ink}">№${esc(t.number)}</strong>
                  <span class="dot" style="background:${m.stroke};margin:0"></span>
                </div>
                <div class="small muted">${esc(t.zone)} · ${t.capacity} мест</div>
                <div class="row-between small mt-1">
                  <span>Заказов: ${st.ordsCount}</span>
                  <strong style="color:var(--accent)">${st.rev.toFixed(0)} ${esc(cur())}</strong>
                </div>
              </div>`;
          }).join('')}
        </div>
      </div>`;

    main.querySelectorAll('#floor-zones button').forEach((b) => { b.onclick = () => { state.zoneFilter = b.dataset.z; renderFloor(main); }; });

    const cTr = main.querySelector('#cancel-tr'); if (cTr) cTr.onclick = () => { state.transferFromId = null; renderFloor(main); };
    const cMg = main.querySelector('#cancel-mg'); if (cMg) cMg.onclick = () => { state.mergeFromId = null; renderFloor(main); };
    main.querySelectorAll('[data-fa]').forEach((b) => { b.onclick = async () => { await api(`/api/crm/orders/${b.dataset.fa}/confirm-allergy`, { method: 'POST' }); toast('Аллергия подтверждена'); renderFloor(main); }; });

    const btnLay = main.querySelector('#btn-layout');
    if (btnLay) btnLay.onclick = async () => {
      if (state.layoutEdit) {
        await api('/api/crm/tables/layout', { method: 'PATCH', body: JSON.stringify({ tables: tables.map((t) => ({ id: t.id, x: t.x, y: t.y })) }) });
        state.layoutEdit = false;
        toast('Расположение столов сохранено на сервере');
      } else {
        state.layoutEdit = true;
      }
      renderFloor(main);
    };

    // Drag or click tables
    const svg = main.querySelector('#floor-svg');
    let drag = null;
    svg.querySelectorAll('.floor-table').forEach((g) => {
      g.addEventListener('pointerdown', (e) => {
        if (!state.layoutEdit) return;
        const tbl = tables.find((t) => t.id === g.dataset.tid);
        if (!tbl) return;
        const pt = svg.createSVGPoint();
        pt.x = e.clientX; pt.y = e.clientY;
        const ctm = svg.getScreenCTM().inverse();
        const p = pt.matrixTransform(ctm);
        drag = { g, tbl, dx: p.x - tbl.x, dy: p.y - tbl.y };
        g.setPointerCapture(e.pointerId);
      });
      g.addEventListener('pointermove', (e) => {
        if (!drag || drag.g !== g) return;
        const pt = svg.createSVGPoint();
        pt.x = e.clientX; pt.y = e.clientY;
        const p = pt.matrixTransform(svg.getScreenCTM().inverse());
        drag.tbl.x = Math.max(10, Math.min(620 - drag.tbl.w, Math.round(p.x - drag.dx)));
        drag.tbl.y = Math.max(44, Math.min(390 - drag.tbl.h, Math.round(p.y - drag.dy)));
        g.setAttribute('transform', `translate(${drag.tbl.x},${drag.tbl.y})`);
      });
      g.addEventListener('pointerup', () => { drag = null; });
      g.onclick = async () => {
        if (state.layoutEdit) return;
        const tid = g.dataset.tid;
        if (state.transferFromId) {
          try { await api('/api/crm/tables/transfer', { method: 'POST', body: JSON.stringify({ fromTableId: state.transferFromId, toTableId: tid }) }); state.transferFromId = null; state.selectedTableId = tid; toast('Гости пересажены'); renderFloor(main); }
          catch (err) { toast(err.message, 'error'); }
          return;
        }
        if (state.mergeFromId) {
          try { await api('/api/crm/tables/merge', { method: 'POST', body: JSON.stringify({ tableAId: state.mergeFromId, tableBId: tid }) }); state.mergeFromId = null; toast('Столы объединены'); renderFloor(main); }
          catch (err) { toast(err.message, 'error'); }
          return;
        }
        state.selectedTableId = tid;
        renderFloor(main);
      };
    });

    main.querySelectorAll('[data-st]').forEach((b) => {
      b.onclick = async () => { try { await api(`/api/crm/tables/${sel.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: b.dataset.st }) }); toast('Статус стола обновлён'); renderFloor(main); } catch (err) { toast(err.message, 'error'); } };
    });
    const wi = main.querySelector('#tf-walkin');
    if (wi) wi.onclick = async () => { await api('/api/crm/visits/walk-in', { method: 'POST', body: JSON.stringify({ tableId: sel.id }) }); toast('Гости посажены'); renderFloor(main); };
    const bill = main.querySelector('#tf-bill');
    if (bill) bill.onclick = async () => {
      const next = sel.status === 'red' ? 'free' : 'red';
      await api(`/api/crm/tables/${sel.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: next }) });
      toast(next === 'red' ? 'Запрошен счёт (стол красный — не свободен)' : 'Стол освобождён');
      renderFloor(main);
    };
    const mv = main.querySelector('#tf-move'); if (mv) mv.onclick = () => { state.transferFromId = sel.id; toast('Выберите свободный стол на схеме'); renderFloor(main); };
    const mg = main.querySelector('#tf-merge'); if (mg) mg.onclick = () => { state.mergeFromId = sel.id; toast('Выберите второй стол'); renderFloor(main); };
    const chBtn = main.querySelector('#tf-chat');
    if (chBtn) chBtn.onclick = () => { state.chatTab = 'guest'; state.chatMobileOpen = false; goSection('chat'); };
  }

  // 3. ORDERS KANBAN (Kitchen / Bar / Hookah, 6 columns, live sync!)
  const K_COLS = [
    ['new', 'Новый'],
    ['accepted', 'Принят'],
    ['cooking', 'Готовится'],
    ['ready', 'Готов'],
    ['served', 'Передан в зал'],
    ['done', 'Завершён'],
  ];
  function normalizeStatus(ord, item) {
    if (!ord.waiterAccepted && ord.kind === 'dine_in') return 'new';
    if (item.status === 'in_progress') return 'cooking';
    if (item.status === 'accepted') return 'accepted';
    return K_COLS.some((c) => c[0] === item.status) ? item.status : 'accepted';
  }

  async function renderOrders(main) {
    const data = await api('/api/crm/orders');
    const deptOrders = (data.orders || [])
      .map((o) => {
        const items = (o.items || []).filter((i) => !i.cancelled && i.department === state.kdsDept);
        if (!items.length) return null;
        const statuses = items.map((i) => normalizeStatus(o, i));
        const colIdx = Math.min(...statuses.map((s) => Math.max(0, K_COLS.findIndex((c) => c[0] === s))));
        return { ...o, items, colKey: K_COLS[colIdx][0] };
      })
      .filter(Boolean);

    main.innerHTML = `
      <div class="row-between mb-2">
        <div class="seg" id="kds-dept">
          <button class="${state.kdsDept === 'kitchen' ? 'active' : ''}" data-d="kitchen">${ico('flame')} Кухня</button>
          <button class="${state.kdsDept === 'bar' ? 'active' : ''}" data-d="bar">${ico('cup')} Бар</button>
          <button class="${state.kdsDept === 'hookah' ? 'active' : ''}" data-d="hookah">${ico('wind')} Кальянная</button>
        </div>
        <button class="btn btn-sm" id="kds-refresh">Обновить</button>
      </div>

      <div class="chips k-mobile-tabs">
        ${K_COLS.map(([k, l]) => {
          const cnt = deptOrders.filter((o) => o.colKey === k).length;
          return `<button class="chip ${state.kdsMobileCol === k ? 'active' : ''}" data-mc="${k}">${esc(l)} (${cnt})</button>`;
        }).join('')}
      </div>

      <div class="kanban-wrap">
        ${K_COLS.map(([colKey, colLabel], cIdx) => {
          const cards = deptOrders.filter((o) => o.colKey === colKey);
          const nextCol = K_COLS[cIdx + 1];
          return `
            <div class="kanban-col ${state.kdsMobileCol === colKey ? 'mob-active' : ''}">
              <div class="kanban-head"><span>${esc(colLabel)}</span><span class="badge badge-accent">${cards.length}</span></div>
              ${cards.map((o) => {
                const waitMin = Math.max(0, Math.round((Date.now() - new Date(o.createdAt).getTime()) / 60000));
                const locked = o.allergyFlag && !o.allergyConfirmed;
                return `
                  <div class="kcard ${locked ? 'allergy-lock' : ''}">
                    <div class="row-between" style="align-items:flex-start">
                      <div>
                        <div class="kcard-num">№${esc(o.tableNumber)}</div>
                        <div class="small muted">${esc(o.id)} · ${new Date(o.createdAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</div>
                      </div>
                      <span class="badge ${waitMin >= 15 ? 'badge-danger' : 'badge-ok'}">${waitMin} мин</span>
                    </div>
                    <div class="small">${o.items.map((it) => `<div>• <strong>${esc(it.name)}</strong> ×${it.qty}${it.hookah ? `<div class="muted">${esc(it.hookah.flavor)} · ${esc(it.hookah.strength)}</div>` : ''}</div>`).join('')}</div>
                    ${o.orderComment ? `<div class="banner banner-warn small" style="margin:0;padding:6px 8px">${esc(o.orderComment)}</div>` : ''}
                    ${locked ? `<div class="banner banner-danger small" style="margin:0;padding:6px 8px;flex-direction:column;align-items:flex-start"><span>${ico('alert')} Аллергия не подтверждена</span>${hasPerm('allergy.confirm') ? `<button class="btn btn-sm btn-ok mt-1" data-alg="${o.id}">Подтвердить шефом</button>` : ''}</div>` : ''}
                    <div class="row" style="margin-top:2px">
                      ${colKey === 'new' && !o.waiterAccepted && hasPerm('orders.accept')
                        ? `<button class="btn btn-sm btn-primary" style="flex:1" data-acc="${o.id}">Принять заказ</button>`
                        : nextCol
                        ? `<button class="btn btn-sm btn-primary" style="flex:1" data-adv="${o.id}|${nextCol[0]}">${esc(nextCol[1])} →</button>`
                        : `<span class="badge badge-ok" style="width:100%;justify-content:center">${ico('check')} Готово</span>`}
                      ${colKey !== 'done' && hasPerm('orders.cancel_sent') ? `<button class="btn btn-sm btn-danger" data-canc="${o.id}|${o.items[0].lineId}" title="Отмена/возврат с причиной">✕</button>` : ''}
                    </div>
                  </div>`;
              }).join('') || `<div class="muted small" style="text-align:center;padding:24px 0">Пусто</div>`}
            </div>`;
        }).join('')}
      </div>`;

    main.querySelector('#kds-refresh').onclick = () => renderOrders(main);
    main.querySelectorAll('#kds-dept button').forEach((b) => { b.onclick = () => { state.kdsDept = b.dataset.d; renderOrders(main); }; });
    main.querySelectorAll('[data-mc]').forEach((b) => { b.onclick = () => { state.kdsMobileCol = b.dataset.mc; renderOrders(main); }; });
    main.querySelectorAll('[data-acc]').forEach((b) => { b.onclick = async () => { try { await api(`/api/crm/orders/${b.dataset.acc}/accept`, { method: 'POST' }); toast('Заказ принят в работу'); renderOrders(main); } catch (err) { toast(err.message, 'error'); } }; });
    main.querySelectorAll('[data-alg]').forEach((b) => { b.onclick = async () => { try { await api(`/api/crm/orders/${b.dataset.alg}/confirm-allergy`, { method: 'POST' }); toast('Аллергия подтверждена'); renderOrders(main); } catch (err) { toast(err.message, 'error'); } }; });
    main.querySelectorAll('[data-adv]').forEach((b) => {
      b.onclick = async () => {
        const [oid, target] = b.dataset.adv.split('|');
        const ord = deptOrders.find((o) => o.id === oid);
        if (!ord) return;
        try {
          for (const it of ord.items) {
            await api(`/api/crm/orders/${oid}/items/${it.lineId}/status`, { method: 'PATCH', body: JSON.stringify({ status: target }) });
          }
          toast(`Стол №${ord.tableNumber} → ${K_COLS.find((c) => c[0] === target)?.[1]}`);
          renderOrders(main);
        } catch (err) { toast(err.message, 'error'); }
      };
    });
    main.querySelectorAll('[data-canc]').forEach((b) => {
      b.onclick = () => {
        const [oid, lid] = b.dataset.canc.split('|');
        openModal(`
          <h2>Отмена / возврат позиции</h2>
          <p class="small muted">Причина обязательна и записывается в журнал действий.</p>
          <textarea id="cr-txt" class="input" placeholder="Причина отмены..."></textarea>
          <div class="row mt-2"><button class="btn btn-danger" style="flex:1" id="cr-ok">Отменить</button><button class="btn" id="cr-no">Назад</button></div>
        `);
        document.getElementById('cr-no').onclick = closeModal;
        document.getElementById('cr-ok').onclick = async () => {
          try { await api(`/api/crm/orders/${oid}/items/${lid}/cancel`, { method: 'POST', body: JSON.stringify({ reason: document.getElementById('cr-txt').value }) }); closeModal(); toast('Отменено и записано в журнал'); renderOrders(main); }
          catch (err) { toast(err.message, 'error'); }
        };
      };
    });
  }

  // 4. BOOKINGS (Calendar + Chronological Timeline)
  async function renderBookings(main) {
    const data = await api(`/api/crm/bookings${state.revealPii ? '?revealPii=1' : ''}`);
    const list = (data.bookings || []).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    const filtered = state.bookingView === 'calendar' ? list.filter((b) => b.date === state.bookingDate) : list;

    main.innerHTML = `
      <div class="row-between mb-2">
        <div class="seg" id="bv-seg">
          <button class="${state.bookingView === 'timeline' ? 'active' : ''}" data-v="timeline">Лента</button>
          <button class="${state.bookingView === 'calendar' ? 'active' : ''}" data-v="calendar">Календарь</button>
        </div>
        <div class="row">
          ${state.bookingView === 'calendar' ? `<input type="date" id="bv-date" class="input" style="width:auto" value="${esc(state.bookingDate)}">` : ''}
          ${hasPerm('pii.view') ? `<button class="btn btn-sm" id="btn-pii">${state.revealPii ? 'Скрыть номера' : 'Показать номера'}</button>` : ''}
        </div>
      </div>

      <div class="grid-2">
        ${filtered.map((b) => `
          <div class="card">
            <div class="row-between">
              <div>
                <strong style="font-family:var(--font-display);font-size:19px;color:var(--accent)">${esc(b.time)} · Стол №${esc(b.tableNumber)}</strong>
                <div class="small muted">${esc(b.date)} · ${esc(b.code)} · ${b.guestsCount} чел.</div>
              </div>
              <span class="badge ${b.status === 'no_show' ? 'badge-danger' : b.status === 'confirmed' || b.status === 'arrived' || b.status === 'completed' ? 'badge-ok' : 'badge-warn'}">${esc(bookingStatusLabel(b.status))}</span>
            </div>
            <div class="mt-2 small">
              <strong>${esc(b.guestName)}</strong> · ${esc(b.phone)}
              ${b.noShowHistory ? `<span class="badge badge-warn">неявок: ${b.noShowHistory}</span>` : ''}
              ${b.preorderOrderId ? `<span class="badge badge-info">Предзаказ</span>` : ''}
              ${b.deposit?.confirmed ? `<span class="badge badge-ok">Депозит ${money(b.deposit.amount)}</span>` : ''}
              ${b.notes ? `<div class="muted mt-1">${esc(b.notes)}</div>` : ''}
            </div>
            <div class="row mt-2">
              ${b.status === 'new' ? `<button class="btn btn-sm btn-primary" data-ba="${b.id}|confirm">Подтвердить</button>` : ''}
              ${['new', 'confirmed'].includes(b.status) ? `<button class="btn btn-sm btn-ok" data-ba="${b.id}|arrive">Гость прибыл</button>` : ''}
              ${['new', 'confirmed'].includes(b.status) ? `<button class="btn btn-sm btn-warn" data-ba="${b.id}|no-show">Не пришёл</button>` : ''}
              ${hasPerm('bookings.deposit') && !b.deposit?.confirmed ? `<button class="btn btn-sm" data-dep="${b.id}">Депозит</button>` : ''}
            </div>
          </div>`).join('') || '<div class="card muted">На выбранную дату броней нет.</div>'}
      </div>`;

    main.querySelectorAll('#bv-seg button').forEach((b) => { b.onclick = () => { state.bookingView = b.dataset.v; renderBookings(main); }; });
    const dt = main.querySelector('#bv-date'); if (dt) dt.onchange = (e) => { state.bookingDate = e.target.value; renderBookings(main); };
    const pii = main.querySelector('#btn-pii'); if (pii) pii.onclick = () => { state.revealPii = !state.revealPii; renderBookings(main); };
    main.querySelectorAll('[data-ba]').forEach((b) => {
      b.onclick = async () => {
        const [id, act] = b.dataset.ba.split('|');
        await api(`/api/crm/bookings/${id}/${act}`, { method: 'POST', body: JSON.stringify({}) });
        toast(act === 'no-show' ? 'Неявка отмечена — стол НЕ освобождён автоматически' : 'Статус обновлён');
        renderBookings(main);
      };
    });
    main.querySelectorAll('[data-dep]').forEach((b) => {
      b.onclick = async () => {
        const amt = prompt('Сумма офлайн-депозита:', '50');
        if (amt === null) return;
        await api(`/api/crm/bookings/${b.dataset.dep}/deposit`, { method: 'POST', body: JSON.stringify({ amount: Number(amt) }) });
        toast('Депозит отмечен'); renderBookings(main);
      };
    });
  }

  // 5. MESSENGER: Internal Channels + Personal 1-to-1 DMs + Guest Chats
  async function renderChat(main) {
    const ov = await api('/api/crm/chat/overview');
    state.chatUnreadTotal = ov.totalUnread || 0;
    let activeTitle = '';
    let activeSub = '';
    let messages = [];

    if (state.chatTab === 'channel') {
      const ch = ov.channels.find((c) => c.id === state.chatTargetId) || ov.channels[0];
      if (ch) {
        state.chatTargetId = ch.id;
        activeTitle = `# ${ch.label}`;
        activeSub = 'Внутренний командный канал';
        messages = (await api(`/api/crm/chat/channel/${ch.id}`)).messages || [];
      }
    } else if (state.chatTab === 'dm') {
      const peer = ov.staffContacts.find((p) => p.id === state.chatTargetId) || ov.staffContacts[0];
      if (peer) {
        state.chatTargetId = peer.id;
        activeTitle = peer.name;
        activeSub = `Личная переписка · ${peer.department}`;
        messages = (await api(`/api/crm/chat/dm/${peer.id}`)).messages || [];
      }
    } else {
      const gt = ov.guestThreads.find((g) => g.id === state.chatTargetId) || ov.guestThreads[0];
      if (gt) {
        state.chatTargetId = gt.id;
        activeTitle = `${gt.guestName}${gt.tableNumber ? ` · Стол №${gt.tableNumber}` : ''}`;
        activeSub = gt.bookingCode ? `Чат с гостем · Бронь ${gt.bookingCode}` : 'Внешний чат с гостем';
        const td = await api(`/api/crm/chat/guest/${gt.id}`);
        messages = td.thread?.messages || [];
      } else {
        activeTitle = 'Диалоги с гостями';
        activeSub = 'Новых сообщений нет';
      }
    }
    refreshUnreadCount();

    main.innerHTML = `
      <div class="chat-layout">
        <div class="chat-sidebar ${state.chatMobileOpen ? 'hide-mobile' : ''}">
          <div class="chat-group-title">Каналы команды</div>
          ${ov.channels.map((c) => `
            <button class="chat-item ${state.chatTab === 'channel' && state.chatTargetId === c.id ? 'active' : ''}" data-ct="channel|${c.id}">
              <div class="ava" style="background:var(--accent-soft);color:var(--accent)">${ico(c.icon)}</div>
              <div class="chat-item-body">
                <div class="chat-item-name"><span>${esc(c.label)}</span>${c.unread ? `<span class="badge badge-danger">${c.unread}</span>` : ''}</div>
                <div class="chat-item-preview">${esc(c.lastMessage?.text || 'Сообщений нет')}</div>
              </div>
            </button>`).join('')}

          <div class="chat-group-title">Личные переписки</div>
          ${ov.staffContacts.map((p) => `
            <button class="chat-item ${state.chatTab === 'dm' && state.chatTargetId === p.id ? 'active' : ''}" data-ct="dm|${p.id}">
              <div class="ava">${esc(p.name.slice(0, 1))}</div>
              <div class="chat-item-body">
                <div class="chat-item-name"><span>${esc(p.name)}</span>${p.unread ? `<span class="badge badge-danger">${p.unread}</span>` : ''}</div>
                <div class="chat-item-preview">${esc(p.lastMessage?.text || p.department)}</div>
              </div>
            </button>`).join('')}

          <div class="chat-group-title">Чаты с гостями</div>
          ${ov.guestThreads.map((g) => `
            <button class="chat-item ${state.chatTab === 'guest' && state.chatTargetId === g.id ? 'active' : ''}" data-ct="guest|${g.id}">
              <div class="ava" style="background:var(--info-bg);color:var(--info)">${esc(g.guestName.slice(0, 1))}</div>
              <div class="chat-item-body">
                <div class="chat-item-name"><span>${esc(g.guestName)}</span>${g.unreadForStaff ? `<span class="badge badge-danger">${g.unreadForStaff}</span>` : ''}</div>
                <div class="chat-item-preview">${g.tableNumber ? `Стол №${esc(g.tableNumber)} · ` : ''}${esc(g.lastMessage?.text || '')}</div>
              </div>
            </button>`).join('') || '<div class="muted small" style="padding:6px">Пока нет диалогов</div>'}
        </div>

        <div class="chat-pane ${state.chatMobileOpen ? '' : 'hide-mobile'}">
          <div class="chat-pane-head">
            <div class="row">
              <button class="btn btn-sm" id="chat-back" style="display:none">${ico('back')}</button>
              <div>
                <strong>${esc(activeTitle)}</strong>
                <div class="small muted">${esc(activeSub)}</div>
              </div>
            </div>
            <span class="badge badge-ok">Live</span>
          </div>
          <div class="chat-messages" id="chat-msgs">
            ${messages.map((m) => {
              const mine = state.chatTab === 'guest' ? m.sender === 'staff' : m.senderId === state.staff?.id;
              return `
                <div class="bubble ${mine ? 'mine' : ''}">
                  <div class="bubble-meta">${esc(m.senderName || '')} · ${new Date(m.at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</div>
                  <div>${esc(m.text)}</div>
                </div>`;
            }).join('') || '<div class="muted small" style="margin:auto">Напишите первое сообщение</div>'}
          </div>
          <form class="chat-composer" id="chat-form">
            <input id="chat-input" class="input" placeholder="Написать сообщение..." autocomplete="off">
            <button class="btn btn-primary" type="submit">${ico('send')}</button>
          </form>
        </div>
      </div>`;

    const backBtn = main.querySelector('#chat-back');
    if (window.innerWidth <= 720 && state.chatMobileOpen) backBtn.style.display = 'inline-flex';
    backBtn.onclick = () => { state.chatMobileOpen = false; renderChat(main); };

    const msgBox = main.querySelector('#chat-msgs');
    if (msgBox) msgBox.scrollTop = msgBox.scrollHeight;

    main.querySelectorAll('[data-ct]').forEach((b) => {
      b.onclick = () => {
        const [tab, id] = b.dataset.ct.split('|');
        state.chatTab = tab;
        state.chatTargetId = id;
        state.chatMobileOpen = true;
        renderChat(main);
      };
    });

    main.querySelector('#chat-form').onsubmit = async (e) => {
      e.preventDefault();
      const inp = main.querySelector('#chat-input');
      const text = inp.value.trim();
      if (!text) return;
      try {
        const url = state.chatTab === 'channel'
          ? `/api/crm/chat/channel/${state.chatTargetId}`
          : state.chatTab === 'dm'
          ? `/api/crm/chat/dm/${state.chatTargetId}`
          : `/api/crm/chat/guest/${state.chatTargetId}`;
        await api(url, { method: 'POST', body: JSON.stringify({ text }) });
        inp.value = '';
        renderChat(main);
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  // 6. UNIFIED GUESTS DIRECTORY
  async function renderGuests(main) {
    const data = await api(`/api/crm/guests?q=${encodeURIComponent(state.guestQuery)}`);
    const guests = data.guests || [];
    const sel = guests.find((g) => g.id === state.selectedGuestId) || guests[0];
    main.innerHTML = `
      <div class="row-between mb-2">
        <input id="gq" class="input" style="max-width:300px" placeholder="Поиск гостя..." value="${esc(state.guestQuery)}">
        <span class="small muted">Найдено: ${guests.length}</span>
      </div>
      <div class="grid-2">
        <div>
          ${guests.map((g) => `
            <div class="card" style="cursor:pointer;border-color:${sel?.id === g.id ? 'var(--accent)' : 'var(--border)'}" data-gid="${g.id}">
              <div class="row-between">
                <div class="row"><div class="ava">${esc(g.name.slice(0, 1))}</div><div><strong>${esc(g.name)}</strong><div class="small muted">${esc(g.phone)}</div></div></div>
                <strong style="color:var(--accent)">${money(g.totalSpent)}</strong>
              </div>
              <div class="row mt-1 small"><span class="badge badge-neutral">Визитов: ${g.visitsCount}</span><span class="badge badge-neutral">Заказов: ${g.ordersCount}</span><span class="badge badge-neutral">Отзывов: ${g.reviewsCount}</span></div>
            </div>`).join('') || '<div class="card muted">Гостей не найдено</div>'}
        </div>
        ${sel ? `
          <div class="card">
            <h3>Карточка гостя: ${esc(sel.name)}</h3>
            <div class="kv-grid">
              <div class="kv"><small>Контакт</small><strong>${esc(sel.phone)}</strong></div>
              <div class="kv"><small>Сумма заказов</small><strong>${money(sel.totalSpent)}</strong></div>
              <div class="kv" style="grid-column:span 2"><small>Предпочтения</small><strong>${esc(sel.preferences || 'Не указаны')}</strong></div>
            </div>
            <h4>Комментарии сотрудников</h4>
            ${(sel.notes || []).map((n) => `<div class="banner banner-info small"><div><strong>${esc(n.by)}:</strong> ${esc(n.text)}</div></div>`).join('') || '<div class="muted small mb-2">Комментариев пока нет</div>'}
            ${hasPerm('guests.manage') ? `<div class="row"><input id="gn-txt" class="input" style="flex:1" placeholder="Добавить примечание..."><button class="btn btn-primary btn-sm" id="gn-add">Добавить</button></div>` : ''}
          </div>` : ''}
      </div>`;
    main.querySelector('#gq').oninput = (e) => { state.guestQuery = e.target.value; renderGuests(main); };
    main.querySelectorAll('[data-gid]').forEach((c) => { c.onclick = () => { state.selectedGuestId = c.dataset.gid; renderGuests(main); }; });
    const gn = main.querySelector('#gn-add');
    if (gn) gn.onclick = async () => {
      await api(`/api/crm/guests/${sel.id}/notes`, { method: 'POST', body: JSON.stringify({ text: document.getElementById('gn-txt').value }) });
      toast('Примечание сохранено'); renderGuests(main);
    };
  }

  // 7. VISUAL MENU & STOP-LIST CARDS
  async function renderMenu(main) {
    const data = await api('/api/crm/menu');
    const items = (data.items || []).filter((m) =>
      (state.menuDept === 'all' || m.department === state.menuDept) &&
      (!state.menuSearch || m.name.toLowerCase().includes(state.menuSearch.toLowerCase()) || m.categoryName.toLowerCase().includes(state.menuSearch.toLowerCase()))
    );
    main.innerHTML = `
      <div class="row-between mb-2">
        <div class="seg" id="md-seg">
          ${[['all', 'Все'], ['kitchen', 'Кухня'], ['bar', 'Бар'], ['hookah', 'Кальян']].map(([k, l]) => `<button class="${state.menuDept === k ? 'active' : ''}" data-d="${k}">${l}</button>`).join('')}
        </div>
        <input id="crm-ms" class="input" style="max-width:260px" placeholder="Поиск по меню..." value="${esc(state.menuSearch)}">
      </div>
      <div class="grid-cards">
        ${items.slice(0, 60).map((m) => `
          <div class="menu-card ${m.stopList ? 'stoplist' : ''}">
            ${m.image ? `<img class="menu-img" loading="lazy" src="${esc(m.image)}" alt="${esc(m.name)}" onerror="this.style.display='none'">` : `<div class="menu-img">${esc(m.categoryName)}</div>`}
            <div class="menu-meta">
              <span class="badge badge-neutral">${esc(deptLabel(m.department))}</span>
              ${m.verifiedByChef ? `<span class="badge badge-ok">✓ шеф</span>` : `<span class="badge badge-warn">без подтв.</span>`}
              ${m.stopList ? `<span class="badge badge-danger">Стоп-лист</span>` : ''}
            </div>
            <div class="menu-title">${esc(m.name)}</div>
            <div class="row-between" style="margin-top:auto">
              <span class="menu-price">${money(m.price)}</span>
              <button class="btn btn-sm ${m.stopList ? 'btn-ok' : 'btn-danger'}" data-sl="${m.id}|${!m.stopList}">${m.stopList ? 'Вернуть' : 'Стоп'}</button>
            </div>
            ${hasPerm('menu.verify_allergens') && !m.verifiedByChef ? `<button class="btn btn-sm btn-ok" data-va="${m.id}">Подтв. аллергены</button>` : ''}
          </div>`).join('')}
      </div>`;
    main.querySelectorAll('#md-seg button').forEach((b) => { b.onclick = () => { state.menuDept = b.dataset.d; renderMenu(main); }; });
    main.querySelector('#crm-ms').oninput = (e) => {
      state.menuSearch = e.target.value;
      const pos = e.target.selectionStart;
      renderMenu(main).then(() => { const n = main.querySelector('#crm-ms'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } });
    };
    main.querySelectorAll('[data-sl]').forEach((b) => {
      b.onclick = async () => {
        const [id, next] = b.dataset.sl.split('|');
        await api(`/api/crm/menu/${id}/stoplist`, { method: 'POST', body: JSON.stringify({ stopList: next === 'true', reason: 'Изменено в CRM' }) });
        toast(next === 'true' ? 'Добавлено в стоп-лист (синхр. с Guest)' : 'Возвращено в меню');
        renderMenu(main);
      };
    });
    main.querySelectorAll('[data-va]').forEach((b) => {
      b.onclick = async () => { await api(`/api/crm/menu/${b.dataset.va}`, { method: 'PATCH', body: JSON.stringify({ verifyByChef: true }) }); toast('Аллергены подтверждены шефом'); renderMenu(main); };
    });
  }

  // 8. RECOMMENDATIONS & GUEST HERO SLIDES ROTATION
  async function renderRecommendations(main) {
    const [recData, menuData, hsData] = await Promise.all([api('/api/crm/recommendations'), api('/api/crm/menu'), api('/api/crm/hero-slides')]);
    const selected = new Set(recData.raw?.items || []);
    main.innerHTML = `
      <div class="card mb-2">
        <h3>Ротация главного экрана BMG Guest</h3>
        <p class="muted small">Управляется прямо отсюда и мгновенно обновляется в гостевом приложении.</p>
        <div class="grid-3 mt-2">
          ${(hsData.slides || []).map((sl) => `
            <div class="card" style="padding:10px;background:var(--surface-2)">
              ${sl.image ? `<img src="${esc(sl.image)}" style="width:100%;height:110px;object-fit:cover;border-radius:10px">` : ''}
              <div class="row-between mt-1"><span class="badge badge-accent">${esc(sl.badge)}</span><span class="badge ${sl.active ? 'badge-ok' : 'badge-neutral'}">${sl.active ? 'Активен' : 'Скрыт'}</span></div>
              <strong class="mt-1" style="display:block">${esc(sl.title)}</strong>
              <div class="small muted">${esc(sl.subtitle)}</div>
              <div class="row mt-1">
                <button class="btn btn-sm" data-hst="${sl.id}|${!sl.active}">${sl.active ? 'Скрыть' : 'Показать'}</button>
                <button class="btn btn-sm btn-danger" data-hsd="${sl.id}">Удалить</button>
              </div>
            </div>`).join('')}
        </div>
        <button class="btn btn-primary btn-sm mt-2" id="btn-add-slide">${ico('plus')} Добавить слайд</button>
      </div>

      <div class="card">
        <h3>Еженедельные рекомендации (7 дней)</h3>
        <div class="chips mt-2">${menuData.items.slice(0, 48).map((m) => `<button class="chip ${selected.has(m.id) ? 'active' : ''}" data-rec="${m.id}">${esc(m.name)}</button>`).join('')}</div>
        <button class="btn btn-primary mt-2" id="save-rec">Утвердить набор</button>
      </div>`;
    main.querySelectorAll('[data-rec]').forEach((b) => { b.onclick = () => { const id = b.dataset.rec; if (selected.has(id)) selected.delete(id); else if (selected.size < 8) selected.add(id); b.classList.toggle('active'); }; });
    main.querySelector('#save-rec').onclick = async () => { await api('/api/crm/recommendations', { method: 'POST', body: JSON.stringify({ items: Array.from(selected) }) }); toast('Рекомендации опубликованы в BMG Guest'); };
    main.querySelectorAll('[data-hst]').forEach((b) => { b.onclick = async () => { const [id, a] = b.dataset.hst.split('|'); await api(`/api/crm/hero-slides/${id}`, { method: 'PATCH', body: JSON.stringify({ active: a === 'true' }) }); renderRecommendations(main); }; });
    main.querySelectorAll('[data-hsd]').forEach((b) => { b.onclick = async () => { await api(`/api/crm/hero-slides/${b.dataset.hsd}`, { method: 'DELETE' }); renderRecommendations(main); }; });
    main.querySelector('#btn-add-slide').onclick = () => {
      openModal(`
        <h2>Новый слайд витрины</h2>
        <div class="field"><label>Бейдж</label><input id="hs-b" class="input" value="Новинка"></div>
        <div class="field"><label>Заголовок</label><input id="hs-t" class="input" placeholder="Например: Сет на двоих"></div>
        <div class="field"><label>Описание</label><textarea id="hs-s" class="input"></textarea></div>
        <div class="field"><label>Кнопка</label><select id="hs-c" class="input"><option value="menu">Меню</option><option value="booking">Бронь стола</option></select></div>
        <div class="row mt-2"><button class="btn btn-primary" id="hs-ok">Создать</button><button class="btn" id="hs-no">Отмена</button></div>
      `);
      document.getElementById('hs-no').onclick = closeModal;
      document.getElementById('hs-ok').onclick = async () => {
        await api('/api/crm/hero-slides', { method: 'POST', body: JSON.stringify({ badge: document.getElementById('hs-b').value, title: document.getElementById('hs-t').value, subtitle: document.getElementById('hs-s').value, ctaTarget: document.getElementById('hs-c').value }) });
        closeModal(); toast('Слайд добавлен'); renderRecommendations(main);
      };
    };
  }

  // 9. REVIEWS, 10. ANALYTICS, CHECKS, DOCS, OUTAGE, ROLES, SETTINGS, AUDIT
  async function renderReviews(main) {
    const data = await api('/api/crm/reviews');
    main.innerHTML = `
      <div class="grid-4 mb-2">${Object.entries(data.insights.byDepartment || {}).map(([d, v]) => `<div class="kpi-pro"><div class="k-lbl">${esc(deptLabel(d))}</div><div class="k-val">${v ?? '—'} ★</div></div>`).join('')}</div>
      <div class="grid-2">${(data.reviews || []).map((r) => `
        <div class="card">
          <div class="row-between"><strong>${esc(r.displayName)}</strong><span class="badge ${r.moderationStatus === 'hidden' ? 'badge-danger' : 'badge-ok'}">${esc(r.moderationStatus)}</span></div>
          <div class="small muted mt-1">Смена: ${esc(r.shiftName)} · ${Object.entries(r.ratings || {}).map(([d, n]) => `${esc(deptLabel(d))} ${n}/5`).join(' · ')}</div>
          <p class="mt-1">${esc(r.comment)}</p>
          ${r.venueReply ? `<div class="banner banner-info small"><strong>Ответ:</strong> ${esc(r.venueReply)}</div>` : ''}
          <div class="row mt-1">
            ${hasPerm('reviews.reply') ? `<button class="btn btn-sm btn-primary" data-rep="${r.id}">Ответить</button>` : ''}
            ${hasPerm('reviews.moderate') && r.moderationStatus === 'published' ? `<button class="btn btn-sm btn-danger" data-hide="${r.id}">Скрыть</button>` : ''}
          </div>
        </div>`).join('')}</div>`;
    main.querySelectorAll('[data-rep]').forEach((b) => { b.onclick = async () => { const reply = prompt('Ответ гостю:'); if (!reply) return; await api(`/api/crm/reviews/${b.dataset.rep}/reply`, { method: 'POST', body: JSON.stringify({ reply }) }); renderReviews(main); }; });
    main.querySelectorAll('[data-hide]').forEach((b) => { b.onclick = async () => { const reason = prompt('Причина скрытия:'); if (!reason) return; await api(`/api/crm/reviews/${b.dataset.hide}/moderate`, { method: 'POST', body: JSON.stringify({ status: 'hidden', reason }) }); renderReviews(main); }; });
  }

  async function renderAnalytics(main) {
    const data = await api(`/api/crm/analytics?period=${state.period}&dept=${state.deptFilter}`);
    const k = data.kpis;
    const dl = data.deltas || {};
    const ins = data.insights || {};
    const ch = data.charts;
    const showRev = state.dishSort === 'revenue';
    const sortedDishes = [...(ch.popularDishes || [])].sort((a, b) => showRev ? (b.revenue - a.revenue) : (b.count - a.count));

    main.innerHTML = `
      <div class="row-between mb-2">
        <div class="seg" id="an-dept">
          ${[['all', 'Все цеха'], ['kitchen', 'Кухня'], ['bar', 'Бар'], ['hookah', 'Кальян']].map(([d, l]) => `<button class="${state.deptFilter === d ? 'active' : ''}" data-d="${d}">${l}</button>`).join('')}
        </div>
        <div class="row">
          <div class="seg" id="an-p">${[['today', 'Сегодня'], ['week', 'Неделя'], ['month', '14 дней']].map(([p, l]) => `<button class="${state.period === p ? 'active' : ''}" data-p="${p}">${l}</button>`).join('')}</div>
          <button class="btn btn-sm btn-primary" id="an-csv">${ico('file')} Экспорт CSV</button>
        </div>
      </div>

      <div class="insight-strip">
        <div class="insight-card db-link" data-drill-type="day" data-drill-value="${esc(ins.bestDay?.date || '')}">
          <div class="insight-icon">${ico('star')}</div>
          <div><small>Лучший день ▸ БД</small><strong>${esc(ins.bestDay?.label || '—')}</strong><div class="small muted">${ins.bestDay ? money(ins.bestDay.revenue) : ''}</div></div>
        </div>
        <div class="insight-card db-link" data-drill-type="hour" data-drill-value="${esc(ins.peakHour?.label || '19:00')}">
          <div class="insight-icon">${ico('flame')}</div>
          <div><small>Пиковый час ▸ БД</small><strong>${esc(ins.peakHour?.label || '—')}</strong><div class="small muted">${ins.peakHour?.pct || 0}% нагрузки</div></div>
        </div>
        <div class="insight-card db-link" data-drill-type="hour" data-drill-value="${esc(ins.quietHour?.label || '13:00')}">
          <div class="insight-icon">${ico('clock')}</div>
          <div><small>Тихий час ▸ БД</small><strong>${esc(ins.quietHour?.label || '—')}</strong><div class="small muted">${ins.quietHour?.pct || 0}% нагрузки</div></div>
        </div>
        <div class="insight-card db-link" data-drill-type="funnel" data-drill-value="all">
          <div class="insight-icon">${ico('sparkles')}</div>
          <div><small>Эффект рекомендаций</small><strong>${k.recSharePct}% заказов</strong><div class="small muted">~${money(k.recEstRevenue)}</div></div>
        </div>
      </div>

      <div class="kpi-strip" style="grid-template-columns:repeat(4,1fr)">
        <div class="kpi-pro"><div class="k-lbl">Общая выручка</div><div class="k-val">${money(k.revenue)}</div><div class="kpi-foot">${deltaPill(dl.revenuePct)}<span class="small muted">ср. ${money(ch.avgDailyRev)}/день</span></div></div>
        <div class="kpi-pro"><div class="k-lbl">Средний чек</div><div class="k-val">${money(k.avgCheck)}</div><div class="kpi-foot">${deltaPill(dl.avgCheckPct)}${window.BMG_CHARTS.sparkline(data.sparklines?.avgCheck, { color: '#60A5FA', width: 72, height: 22 })}</div></div>
        <div class="kpi-pro db-link" data-drill-type="funnel" data-drill-value="all"><div class="k-lbl">Заказы / Брони ▸</div><div class="k-val">${k.orders} / ${k.bookings}</div><div class="kpi-foot">${deltaPill(dl.ordersPct)}<span class="small muted">явка ${k.showRatePct}%</span></div></div>
        <div class="kpi-pro db-link" data-drill-type="rating" data-drill-value=""><div class="k-lbl">Средняя оценка ▸</div><div class="k-val">${k.avgRating} ★</div><div class="kpi-foot">${deltaPill(dl.ratingDiff, { suffix: '' })}<span class="small muted">${data.reviewInsights?.totalReviews || 0} отз.</span></div></div>
      </div>

      <div class="ov-charts-grid">
        <div class="card">
          <div class="row-between mb-2"><div><h3 style="margin:0">Выручка по дням</h3><span class="drill-hint">▸ Клик на столбец → заказы дня</span></div><span class="badge badge-accent">Ср. линия</span></div>
          ${window.BMG_CHARTS.stackedBar(ch.revenueByDay, { avgLine: ch.avgDailyRev, currency: cur(), deptFilter: state.deptFilter })}
        </div>
        <div class="card">
          <div class="row-between mb-2"><div><h3 style="margin:0">Матрица загрузки (день × час)</h3><span class="drill-hint">▸ Клик на ячейку → заказы и брони слота</span></div><span class="badge badge-ok">14 дней</span></div>
          ${window.BMG_CHARTS.heatmap(ch.weekdayHourly, ch.hourLabels || [])}
        </div>
        <div class="card">
          <div class="row-between mb-2"><div><h3 style="margin:0">Тренд среднего чека</h3><span class="drill-hint">▸ Клик на точку → чеки дня</span></div><span class="badge badge-info">${money(k.avgCheck)}</span></div>
          ${window.BMG_CHARTS.area(ch.avgCheckTrend, { valueKey: 'avgCheck', labelKey: 'label', color: '#60A5FA', suffix: ` ${cur()}`, drillType: 'avg_check' })}
        </div>
        <div class="card">
          <div class="row-between mb-2"><div><h3 style="margin:0">Воронка бронирований</h3><span class="drill-hint">▸ Клик на этап → список броней</span></div><span class="badge badge-warn">Без авто-отмены</span></div>
          ${window.BMG_CHARTS.funnel(data.bookingsFunnel)}
          <div class="mt-2 pt-2" style="border-top:1px solid var(--border)">
            <div class="small muted mb-1">Доля подразделений (клик → база цеха)</div>
            ${window.BMG_CHARTS.donut(ch.departments, { currency: cur() })}
          </div>
        </div>
      </div>

      <div class="ov-charts-grid">
        <div class="card">
          <div class="row-between mb-2">
            <div><h3 style="margin:0">Рейтинг позиций</h3><span class="drill-hint">▸ Клик → техкарта и заказы</span></div>
            <div class="seg" id="an-dish-sort">
              <button class="${showRev ? 'active' : ''}" data-s="revenue">По выручке</button>
              <button class="${!showRev ? 'active' : ''}" data-s="count">По кол-ву</button>
            </div>
          </div>
          ${window.BMG_CHARTS.horizBars(sortedDishes, { showRevenue: showRev, currency: cur() })}
        </div>
        <div class="card">
          <div class="row-between mb-2"><div><h3 style="margin:0">Оценки по сменам (Q-08)</h3><span class="drill-hint">▸ Клик на смену → отзывы БД</span></div><span class="badge badge-accent">Без персоналий</span></div>
          <div class="grid-2 mb-2">
            ${Object.entries(data.reviewInsights?.byDepartment || {}).map(([d, v]) => `<div class="kv db-link" data-drill-type="rating" data-drill-value="${esc(d)}"><small>${esc(deptLabel(d))}</small><strong>${v ?? '—'} ★</strong></div>`).join('')}
          </div>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>Смена</th><th>Отзывов</th><th>Средний балл</th></tr></thead>
              <tbody>${(data.reviewInsights?.byShift || []).map((s) => `<tr class="db-link" data-drill-type="rating" data-drill-value="${esc(s.shift)}" data-drill-extra="${esc(s.shift)}"><td><strong>${esc(s.shift)}</strong></td><td>${s.count}</td><td style="color:var(--accent);font-weight:700">${s.avg ?? '—'} ★ ▸</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Нет данных</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="card mt-2">
        <div class="row-between">
          <div><h3 style="margin:0">Доходность и загрузка столов</h3><span class="drill-hint">▸ Клик на стол → заказы, визиты и брони БД</span></div>
          <button class="btn btn-sm" id="an-to-floor">${ico('floor')} Открыть карту зала</button>
        </div>
        <div class="tbl-perf-grid">
          ${(data.tablePerformance || []).map((t) => `
            <div class="tbl-perf-card" data-drill-type="table" data-drill-value="${t.id}">
              <div class="row-between"><strong style="font-family:var(--font-display);font-size:17px;color:var(--accent)">№${esc(t.number)}</strong><span class="badge badge-neutral">${t.capacity} м.</span></div>
              <div class="small muted">${esc(t.zone)}</div>
              <div class="row-between small mt-1"><span>${t.ordersCount} зак. · ${t.bookingsCount} бр.</span><strong style="color:var(--ok)">${money(t.revenue)}</strong></div>
            </div>`).join('')}
        </div>
      </div>`;

    main.querySelector('#an-to-floor').onclick = () => goSection('floor');

    main.querySelectorAll('#an-p button').forEach((b) => { b.onclick = () => { state.period = b.dataset.p; renderAnalytics(main); }; });
    main.querySelectorAll('#an-dept button').forEach((b) => { b.onclick = () => { state.deptFilter = b.dataset.d; renderAnalytics(main); }; });
    main.querySelectorAll('#an-dish-sort button').forEach((b) => { b.onclick = () => { state.dishSort = b.dataset.s; renderAnalytics(main); }; });
    main.querySelector('#an-csv').onclick = () => exportAnalyticsCSV(data);
  }

  async function renderChecks(main) {
    const data = await api('/api/crm/checks');
    main.innerHTML = `<div class="card table-scroll"><table class="data-table"><thead><tr><th>Чек</th><th>Стол</th><th>Источник</th><th>Сумма</th><th>Статус</th><th></th></tr></thead><tbody>${(data.checks || []).map((c) => `<tr><td>${esc(c.id)}</td><td>№${esc(c.tableNumber)}</td><td><span class="badge badge-neutral">${esc(c.source)}</span></td><td><strong>${money(c.total)}</strong></td><td>${esc(c.status)}</td><td>${hasPerm('checks.adjust') ? `<button class="btn btn-sm btn-warn" data-adj="${c.id}">Корректировать</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
    main.querySelectorAll('[data-adj]').forEach((b) => { b.onclick = async () => { const d = prompt('Дельта:', '-5'); if (d === null) return; const r = prompt('Причина:'); if (!r) return; await api(`/api/crm/checks/${b.dataset.adj}/adjust`, { method: 'POST', body: JSON.stringify({ delta: Number(d), reason: r }) }); toast('Скорректировано'); renderChecks(main); }; });
  }

  async function renderDocuments(main) {
    const data = await api('/api/crm/documents');
    main.innerHTML = `<div class="card mb-2"><div class="row"><input id="doc-q" class="input" style="flex:1" placeholder="Поиск по документам (ACL до чтения ИИ)"><button class="btn btn-sm btn-primary" id="doc-s">Найти</button></div><div id="doc-r" class="small mt-1 muted"></div></div><div class="grid-2">${(data.documents || []).map((d) => `<div class="card"><div class="row-between"><strong>${esc(d.title)}</strong>${d.confidential ? '<span class="badge badge-danger">Закрытый</span>' : ''}</div><div class="small muted mt-1">${esc(d.department)} / ${esc(d.folder)} · v${d.version}</div><div class="mt-2">${d.hasAccess ? `<button class="btn btn-sm btn-primary" data-dv="${d.id}">Открыть (водяной знак)</button>` : `<button class="btn btn-sm" data-dr="${d.id}">Запросить доступ</button>`}</div></div>`).join('')}</div>`;
    main.querySelector('#doc-s').onclick = async () => { const r = await api(`/api/crm/documents/search?q=${encodeURIComponent(document.getElementById('doc-q').value)}`); document.getElementById('doc-r').textContent = r.results.map((x) => x.title).join(', ') || 'Ничего не найдено'; };
    main.querySelectorAll('[data-dv]').forEach((b) => { b.onclick = async () => { const r = await api(`/api/crm/documents/${b.dataset.dv}`); openModal(`<h2>${esc(r.document.title)}</h2><div class="watermark-box mt-2"><div class="watermark-overlay">${esc(r.watermark)}</div><pre style="white-space:pre-wrap;margin:0;font-family:inherit;position:relative">${esc(r.document.content)}</pre></div><button class="btn mt-2" id="dc">Закрыть</button>`); document.getElementById('dc').onclick = closeModal; }; });
    main.querySelectorAll('[data-dr]').forEach((b) => { b.onclick = async () => { await api('/api/crm/documents/access-request', { method: 'POST', body: JSON.stringify({ docId: b.dataset.dr }) }); toast('Запрос отправлен'); }; });
  }

  async function renderOutage(main) {
    const out = Boolean(state.settings.outageMode);
    main.innerHTML = `<div class="card"><div class="row-between"><div><h3>${out ? 'РЕЗЕРВНЫЙ РЕЖИМ АКТИВЕН' : 'Штатная работа'}</h3><div class="small muted">При сбое гости видят «Отправлено», флаги аллергии сохраняются.</div></div><button class="btn ${out ? 'btn-ok' : 'btn-danger'}" id="to">${out ? 'Восстановить' : 'Симулировать сбой'}</button></div><hr style="border:none;border-top:1px solid var(--border);margin:14px 0"><button class="btn btn-primary" id="rec">Зафиксировать сверку смены</button> <button class="btn no-print" onclick="window.print()">Печать бланка</button></div>`;
    main.querySelector('#to').onclick = async () => { const r = await api('/api/crm/outage/toggle', { method: 'POST', body: JSON.stringify({ outageMode: !out }) }); state.settings.outageMode = r.outageMode; toast('Режим переключён'); renderShell(); };
    main.querySelector('#rec').onclick = async () => { await api('/api/crm/outage/reconcile', { method: 'POST', body: JSON.stringify({ closedVisitsCount: 0, tablesSynced: true, allergyFlagsChecked: true }) }); toast('Сверка записана в журнал'); };
  }

  async function renderRoles(main) {
    const [rData, sData] = await Promise.all([api('/api/crm/roles'), api('/api/crm/staff')]);
    main.innerHTML = `<div class="card mb-2 table-scroll"><table class="data-table"><thead><tr><th>Роль</th><th>2FA</th><th>Права</th></tr></thead><tbody>${(rData.roles || []).map((r) => `<tr><td><strong>${esc(r.name)}</strong></td><td>${r.requires2FA ? 'Да' : 'Нет'}</td><td>${r.permissions.length} / ${rData.allPermissions.length}</td></tr>`).join('')}</tbody></table></div><div class="card table-scroll"><table class="data-table"><thead><tr><th>Сотрудник</th><th>Роли</th><th>Статус</th><th></th></tr></thead><tbody>${(sData.staff || []).map((u) => `<tr><td><strong>${esc(u.name)}</strong></td><td>${esc(u.roles.join(', '))}</td><td>${u.active ? '<span class="badge badge-ok">Активен</span>' : '<span class="badge badge-danger">Отключён</span>'}</td><td>${u.id !== state.staff.id ? `<button class="btn btn-sm btn-danger" data-ua="${u.id}|${!u.active}">${u.active ? 'Отключить' : 'Включить'}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
    main.querySelectorAll('[data-ua]').forEach((b) => { b.onclick = async () => { const [id, a] = b.dataset.ua.split('|'); await api(`/api/crm/staff/${id}/active`, { method: 'PATCH', body: JSON.stringify({ active: a === 'true' }) }); renderRoles(main); }; });
  }

  async function renderSettings(main) {
    const data = await api('/api/crm/settings');
    const s = data.settings;
    main.innerHTML = `<div class="grid-2"><div class="card"><h3>Настройки заведения</h3><div class="grid-2"><div class="field"><label>Язык</label><select id="st-l" class="input"><option value="ru" ${s.language === 'ru' ? 'selected' : ''}>RU</option><option value="az" ${s.language === 'az' ? 'selected' : ''}>AZ</option><option value="en" ${s.language === 'en' ? 'selected' : ''}>EN</option></select></div><div class="field"><label>Валюта</label><input id="st-c" class="input" value="${esc(s.currency)}"></div><div class="field"><label>Удержание (мин)</label><input id="st-h" type="number" class="input" value="${s.holdMinutes}"></div><div class="field"><label>Опоздание (мин)</label><input id="st-g" type="number" class="input" value="${s.gracePeriodMinutes}"></div></div><label class="row small mt-1"><input type="checkbox" id="st-ai" ${s.aiEnabled ? 'checked' : ''}> ИИ-помощник</label><button class="btn btn-primary mt-2" id="st-save">Сохранить</button></div><div class="card"><h3>Касса (заменяемый слой)</h3><div class="small muted">${esc(data.posAdapter)}</div><button class="btn mt-2" id="pos-s">Синхронизировать</button></div></div>`;
    main.querySelector('#st-save').onclick = async () => { const r = await api('/api/crm/settings', { method: 'PATCH', body: JSON.stringify({ language: document.getElementById('st-l').value, currency: document.getElementById('st-c').value, holdMinutes: Number(document.getElementById('st-h').value), gracePeriodMinutes: Number(document.getElementById('st-g').value), aiEnabled: document.getElementById('st-ai').checked }) }); state.settings = r.settings; toast('Сохранено'); };
    main.querySelector('#pos-s').onclick = async () => { await api('/api/crm/pos/sync', { method: 'POST' }); toast('Касса синхронизирована'); };
  }

  async function renderAudit(main) {
    const data = await api('/api/crm/audit');
    main.innerHTML = `<div class="card table-scroll"><table class="data-table"><thead><tr><th>Время</th><th>Событие</th><th>Кто</th><th>Причина</th></tr></thead><tbody>${(data.audit || []).map((e) => `<tr><td class="small">${new Date(e.createdAt).toLocaleString('ru-RU')}</td><td><code>${esc(e.action)}</code></td><td>${esc(e.actor)}</td><td class="small">${esc(e.reason || '')}</td></tr>`).join('')}</tbody></table></div>`;
  }

  init();
})();
