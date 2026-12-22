(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ico = (name, cls = 'ico') => window.bmgIcon(name, cls);

  const state = {
    staff: null,
    settings: {},
    allergens: [],
    section: 'overview',
    period: '30d',
    deptFilter: 'all',
    shiftFilter: 'all',
    staffFilter: 'all',
    customFrom: '',
    customTo: '',
    analyticsTab: 'overview',
    profileTab: 'me',
    shiftView: 'week',
    shiftAnchorDate: new Date().toISOString().slice(0, 10),
    floorRotation: 0,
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
    chatTab: 'channel', // ai | channel | dm | guest
    chatTargetId: 'general',
    chatMobileOpen: false,
    chatPendingAtts: [],
    chatAiSending: false,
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
    if (val === null || val === undefined || Number.isNaN(Number(val))) return '<span class="delta-pill neutral">Нет базы</span>';
    const num = Number(val);
    if (num === 0) return `<span class="delta-pill neutral">0${suffix}</span>`;
    const positive = invert ? num < 0 : num > 0;
    const arrow = num > 0 ? '▲' : '▼';
    const cls = positive ? 'good' : 'bad';
    return `<span class="delta-pill ${cls}">${arrow} ${num > 0 ? '+' : ''}${num}${suffix}</span>`;
  }

  function semanticDeltaPill(d, { invert = false, isMoney = false } = {}) {
    if (!d || d.hasBase === false) {
      return `<span class="delta-pill neutral" title="Нет сопоставимых данных за прошлый период">Нет базы для сравнения</span>`;
    }
    const arrow = d.direction === 'up' ? '▲' : (d.direction === 'down' ? '▼' : '•');
    const isGood = d.direction === 'flat' ? null : (invert ? d.direction === 'down' : d.direction === 'up');
    const cls = isGood === null ? 'neutral' : (isGood ? 'good' : 'bad');
    const absTxt = isMoney ? money(Math.abs(d.abs || 0)) : String(Math.abs(d.abs || 0));
    const sign = (d.abs || 0) > 0 ? '+' : ((d.abs || 0) < 0 ? '−' : '');
    const pctTxt = d.pct !== null && d.pct !== undefined ? ` (${d.pct > 0 ? '+' : ''}${d.pct}${d.isPercentPoints ? ' п.п.' : '%'})` : '';
    return `<span class="delta-pill ${cls}" title="Сравнение с прошлым периодом">${arrow} ${sign}${absTxt}${pctTxt}</span>`;
  }

  function analyticsQueryString() {
    const qs = new URLSearchParams({
      period: state.period || '7d',
      dept: state.deptFilter || 'all',
      shift: state.shiftFilter || 'all',
      staffId: state.staffFilter || 'all',
      tab: state.analyticsTab || 'overview',
    });
    if (state.period === 'custom' && state.customFrom && state.customTo) {
      qs.set('from', state.customFrom);
      qs.set('to', state.customTo);
    }
    return qs.toString();
  }

  async function downloadSafeCSV() {
    try {
      const res = await fetch(`/api/crm/analytics/export?${analyticsQueryString()}`, {
        credentials: 'same-origin',
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `bmg-analytics-${state.period}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast('Безопасный CSV-отчёт (UTF-8 BOM) выгружен');
    } catch (err) { toast(err.message, 'error'); }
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
    const res = await fetch(url, { ...opts, headers, credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  let crmModalHistoryPushed = false;
  function closeModal({ fromPop = false } = {}) {
    document.getElementById('modal-root').innerHTML = '';
    if (crmModalHistoryPushed) {
      crmModalHistoryPushed = false;
      if (!fromPop && history.state?.modal) history.back();
    }
  }
  function openModal(html) {
    document.getElementById('modal-root').innerHTML = `<div class="modal-backdrop" id="mb"><div class="modal">${html}</div></div>`;
    document.getElementById('mb').addEventListener('click', (e) => { if (e.target.id === 'mb') closeModal(); });
    if (!crmModalHistoryPushed) {
      history.pushState({ app: 'crm', section: state.section, modal: true }, '', `#${state.section}`);
      crmModalHistoryPushed = true;
    }
  }

  function pushCrmHistory(sec, extra = {}, { replace = false } = {}) {
    const st = { app: 'crm', section: sec, chatMobileOpen: Boolean(state.chatMobileOpen), analyticsTab: state.analyticsTab, ...extra };
    const url = `#${sec}`;
    try {
      if (replace) history.replaceState(st, '', url);
      else history.pushState(st, '', url);
    } catch { /* ignore */ }
  }

  function readCrmSectionFromHash() {
    const h = String(window.location.hash || '').replace(/^#/, '');
    const found = NAV_ITEMS.find((x) => x[0] === h);
    if (found && (!found[3] || hasPerm(found[3]))) return h;
    return null;
  }

  window.addEventListener('popstate', (e) => {
    const studio = document.querySelector('.fs-backdrop');
    if (studio) {
      studio.remove();
      return;
    }
    const mr = document.getElementById('modal-root');
    if (mr && mr.innerHTML) {
      mr.innerHTML = '';
      crmModalHistoryPushed = false;
      return;
    }
    if (!state.staff) return;
    if (e.state?.app === 'crm' && e.state.section) {
      state.section = e.state.section;
      state.chatMobileOpen = Boolean(e.state.chatMobileOpen);
      if (e.state.analyticsTab) state.analyticsTab = e.state.analyticsTab;
      document.body.classList.toggle('chat-view-active', state.section === 'chat');
      renderShell();
      return;
    }
    const fromHash = readCrmSectionFromHash();
    if (fromHash && fromHash !== state.section) {
      state.section = fromHash;
      state.chatMobileOpen = false;
      document.body.classList.toggle('chat-view-active', state.section === 'chat');
      renderShell();
    }
  });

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

  // Real-time Server-Sent Events sync across devices (uses HttpOnly session cookie automatically)
  function connectSSE() {
    if (state.sse) { state.sse.close(); state.sse = null; }
    if (!state.staff) return;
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
      es.addEventListener('guest_registered', (e) => {
        try { const d = JSON.parse(e.data || '{}'); toast(`Новый гость зарегистрировался: ${d.name || ''}`); } catch { /* ignore */ }
        softRefresh(['guests', 'overview']);
      });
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
    // Purge any legacy token from localStorage
    localStorage.removeItem('bmg_crm_token');
    if (window.BMG_CHARTS?.onDrill) window.BMG_CHARTS.onDrill(openDrillDown);
    try {
      const me = await api('/api/crm/me');
      state.staff = me.staff;
      state.settings = me.settings;
      state.allergens = me.allergens || [];
      const fromHash = readCrmSectionFromHash();
      if (fromHash) state.section = fromHash;
      else chooseDefaultSection();
      pushCrmHistory(state.section, {}, { replace: true });
      connectSSE();
      await refreshUnreadCount();
      return renderShell();
    } catch {
      state.staff = null;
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
    ['shifts', 'Календарь смен', 'calendar', 'shift.view'],
    ['chat', 'Чат и личные', 'chat', 'chat.view'],
    ['guests', 'Гости', 'guests', 'guests.view'],
    ['menu', 'Меню и стоп', 'menu', 'menu.view'],
    ['recommendations', 'Рекомендации', 'sparkles', 'recommendations.manage'],
    ['reviews', 'Отзывы', 'star', 'reviews.view'],
    ['analytics', 'Аналитика', 'analytics', 'analytics.view'],
    ['checks', 'Чеки', 'receipt', 'finance.view'],
    ['documents', 'Документы', 'file', 'documents.view'],
    ['outage', 'Сбой / бланк', 'wifiOff', 'outage.manage'],
    ['roles', 'Персонал', 'shield', 'roles.manage'],
    ['profile', 'Мой профиль', 'user', null],
    ['settings', 'Настройки', 'settings', 'settings.manage'],
    ['audit', 'Журнал', 'audit', 'audit.view'],
  ];

  function renderLogin() {
    if (state.sse) { state.sse.close(); state.sse = null; }
    document.body.classList.toggle('chat-view-active', state.section === 'chat');
    document.getElementById('crm-root').innerHTML = `
      <div class="container" style="max-width:820px;padding-top:46px">
        <div style="text-align:center;margin-bottom:26px;display:flex;flex-direction:column;align-items:center;gap:10px">
          <div class="bmg-logo-circle" style="width:96px;height:96px"><img src="/img/bmg-logo.jpg" alt="Be My Guest"></div>
          <h1 style="font-size:32px;color:var(--accent);margin:0">Be My Guest</h1>
          <p class="muted" style="margin:0">BMG CRM · Операционная система лаунж-ресторана</p>
        </div>
        <div class="grid-2">
          <div class="card">
            <h2 style="display:flex;align-items:center;gap:8px">${ico('shield')} Вход сотрудника</h2>
            <p class="muted small">Вход по личному логину и паролю. Сессия защищена HttpOnly-cookie.</p>
            <form id="lg-form">
              <div class="field"><label>Логин</label><input id="lg-user" class="input" autocomplete="username" placeholder="Введите логин" required></div>
              <div class="field"><label>Пароль</label><input id="lg-pass" type="password" class="input" autocomplete="current-password" placeholder="Введите пароль" required></div>
              <button class="btn btn-primary" type="submit" style="width:100%" id="btn-lg">Войти в CRM</button>
            </form>
          </div>
          <div class="card">
            <h2 style="display:flex;align-items:center;gap:8px">${ico('key')} Быстрый вход по PIN</h2>
            <p class="muted small">Удобно для планшетов и терминалов кухни, бара и кальянной.</p>
            <form id="lg-pin-form">
              <div class="field"><label>Личный PIN</label><input id="lg-pin" type="password" inputmode="numeric" maxlength="6" class="input" placeholder="••••" autocomplete="off" style="font-size:20px;letter-spacing:0.25em;text-align:center" required></div>
              <button class="btn" type="submit" style="width:100%" id="btn-lg-pin">Открыть смену по PIN</button>
            </form>
            <div class="mt-3" style="text-align:center"><a href="/guest" class="small">← Перейти в приложение гостя BMG Guest</a></div>
          </div>
        </div>
      </div>`;
    document.getElementById('lg-form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api('/api/crm/auth/login', { method: 'POST', body: JSON.stringify({ username: document.getElementById('lg-user').value, password: document.getElementById('lg-pass').value }) });
        state.staff = r.staff;
        await finishAuth();
      } catch (err) { toast(err.message, 'error'); }
    };
    document.getElementById('lg-pin-form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api('/api/crm/auth/pin-switch', { method: 'POST', body: JSON.stringify({ pin: document.getElementById('lg-pin').value }) });
        state.staff = r.staff;
        await finishAuth();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  async function finishAuth() {
    const me = await api('/api/crm/me');
    state.staff = me.staff;
    state.settings = me.settings;
    state.allergens = me.allergens || [];
    const fromHash = readCrmSectionFromHash();
    if (fromHash) state.section = fromHash;
    else chooseDefaultSection();
    pushCrmHistory(state.section, {}, { replace: true });
    connectSSE();
    await refreshUnreadCount();
    renderShell();
  }

  function goSection(sec, { fromPop = false } = {}) {
    if (state.section !== sec) {
      state.section = sec;
      state.chatMobileOpen = false;
      if (!fromPop) pushCrmHistory(sec);
    }
    document.body.classList.toggle('chat-view-active', sec === 'chat');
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

    document.body.classList.toggle('chat-view-active', state.section === 'chat');
    document.getElementById('crm-root').innerHTML = `
      <div class="crm-shell">
        <aside class="crm-side-new no-print">
          <div class="side-brand side-logo-wrap">
            <div class="bmg-logo-circle" style="width:46px;height:46px"><img src="/img/bmg-logo.jpg" alt="BMG"></div>
            <small>Be My Guest · CRM</small>
          </div>
          ${visible.map(([id, label, icon]) => `
            <button class="side-link ${state.section === id ? 'active' : ''}" data-nav="${id}" title="${esc(label)}">
              ${ico(icon)}
              <span class="side-lbl">${esc(label)}</span>
              ${id === 'chat' ? `<span class="side-badge" data-chat-badge style="display:${state.chatUnreadTotal ? 'inline-flex' : 'none'}">${state.chatUnreadTotal || ''}</span>` : ''}
            </button>`).join('')}
          <button type="button" class="side-user side-user-btn ${state.section === 'profile' ? 'active' : ''}" id="btn-my-profile" title="Открыть мой профиль">
            <div class="ava">${state.staff?.photo ? `<img src="${esc(state.staff.photo)}" alt="">` : esc(initials)}</div>
            <div class="side-user-meta" style="min-width:0">
              <div style="font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(state.staff?.name)}</div>
              <div style="font-size:11px;color:var(--text-subtle)">${esc((state.staff?.roles || []).join(', '))}</div>
            </div>
          </button>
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
    const myProfBtn = document.getElementById('btn-my-profile');
    if (myProfBtn) myProfBtn.onclick = () => { state.profileTab = 'me'; goSection('profile'); };
    document.getElementById('btn-logout').onclick = async () => {
      await api('/api/crm/auth/logout', { method: 'POST' }).catch(() => {});
      state.staff = null;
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
      <p class="small muted">Введите личный PIN сотрудника.</p>
      <input id="sw-pin" type="password" inputmode="numeric" maxlength="6" class="input" placeholder="••••" autocomplete="off" style="text-align:center;font-size:20px;letter-spacing:0.25em">
      <div class="row mt-2"><button class="btn btn-primary" style="flex:1" id="sw-go">Переключить</button><button class="btn" id="sw-no">Отмена</button></div>
    `);
    document.getElementById('sw-no').onclick = closeModal;
    document.getElementById('sw-go').onclick = async () => {
      try {
        const r = await api('/api/crm/auth/pin-switch', { method: 'POST', body: JSON.stringify({ pin: document.getElementById('sw-pin').value }) });
        state.staff = r.staff; closeModal();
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
      else if (state.section === 'shifts') await renderShiftsCalendar(main);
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
      else if (state.section === 'profile') await renderProfile(main);
      else if (state.section === 'settings') await renderSettings(main);
      else if (state.section === 'audit') await renderAudit(main);
    } catch (err) {
      main.innerHTML = `<div class="banner banner-danger">${esc(err.message)}</div>`;
    }
  }

  // 1. OVERVIEW (Executive Real-Data KPIs + Honest Deltas + Live Ops + Attention)
  async function renderOverview(main) {
    const data = await api(`/api/crm/analytics?${analyticsQueryString()}`);
    const k = data.kpis || {};
    const dl = data.deltas || {};
    const op = data.operations || {};
    const ch = data.charts || {};
    const showRev = state.dishSort === 'revenue';
    const dishSource = showRev ? (data.menuAnalytics?.topByRev || []) : (data.menuAnalytics?.topByQty || []);
    const hasRevSeries = (ch.revenueByDay || []).length > 0;
    const deptSum = (ch.departments || []).reduce((s, d) => s + Number(d.value || 0), 0);

    main.innerHTML = `
      <div class="row-between mb-2">
        <div class="seg" id="ov-dept">
          ${[['all', 'Все цеха'], ['kitchen', 'Кухня'], ['bar', 'Бар'], ['hookah', 'Кальян']].map(([d, l]) => `<button class="${state.deptFilter === d ? 'active' : ''}" data-d="${d}">${l}</button>`).join('')}
        </div>
        <div class="row">
          <div class="seg" id="ov-period">
            ${[['today', 'День'], ['7d', 'Неделя'], ['30d', 'Месяц'], ['quarter', 'Квартал'], ['year', 'Год']].map(([p, l]) => `<button class="${state.period === p ? 'active' : ''}" data-p="${p}">${l}</button>`).join('')}
          </div>
          <button class="btn btn-sm" id="ov-full-an">${ico('analytics')} Вся аналитика</button>
        </div>
      </div>

      <div class="ops-pills">
        <button class="ops-pill" data-jump="orders" style="${op.openAllergies ? 'border-color:var(--danger);color:var(--danger)' : ''}">${ico('alert')} Аллергии: <strong>${op.openAllergies || 0}</strong></button>
        <button class="ops-pill" data-jump="orders">${ico('orders')} Принять заказы: <strong>${op.pendingAccept || 0}</strong></button>
        <button class="ops-pill" data-jump="menu">${ico('menu')} Стоп-лист: <strong>${op.stopListCount || 0}</strong></button>
        <button class="ops-pill" data-jump="chat">${ico('chat')} Сообщения: <strong>${op.unreadGuestMsgs || 0}</strong></button>
        <button class="ops-pill" data-jump="shifts">${ico('calendar')} В смене сейчас: <strong>${(data.staffAnalytics?.nowOnShift || []).length}</strong></button>
        <button class="ops-pill" data-jump="floor"><i class="dot" style="background:var(--tbl-green)"></i>Занято: ${op.tableCounts?.green || 0} · <i class="dot" style="background:var(--tbl-red);margin-left:4px"></i>Счёт: ${op.tableCounts?.red || 0}</button>
      </div>

      <div class="kpi-strip">
        <div class="kpi-pro">
          <div class="k-lbl">Чистая выручка ${ico('receipt')}</div>
          <div class="k-val">${money(k.netRevenue)}</div>
          <div class="kpi-foot">${semanticDeltaPill(dl.netRevenue, { isMoney: true })}</div>
        </div>
        <div class="kpi-pro">
          <div class="k-lbl">Закрытые заказы ${ico('orders')}</div>
          <div class="k-val">${k.closedOrders ?? 0}</div>
          <div class="kpi-foot">${semanticDeltaPill(dl.closedOrders)}</div>
        </div>
        <div class="kpi-pro">
          <div class="k-lbl">Средний чек ${ico('trend')}</div>
          <div class="k-val">${k.avgCheck !== null && k.avgCheck !== undefined ? money(k.avgCheck) : '—'}</div>
          <div class="kpi-foot">${semanticDeltaPill(dl.avgCheck, { isMoney: true })}</div>
        </div>
        <div class="kpi-pro">
          <div class="k-lbl">Брони ${ico('bookings')}</div>
          <div class="k-val">${k.bookingsTotal ?? 0}</div>
          <div class="kpi-foot">${semanticDeltaPill(dl.bookings)}</div>
        </div>
        <div class="kpi-pro">
          <div class="k-lbl">Неявки ${ico('alert')}</div>
          <div class="k-val" style="color:${k.noShows ? 'var(--warn)' : 'var(--ok)'}">${k.noShows ?? 0}</div>
          <div class="kpi-foot"><span class="small muted">Без авто-отмены</span></div>
        </div>
        <div class="kpi-pro">
          <div class="k-lbl">Оценка ${ico('star')}</div>
          <div class="k-val">${k.avgRating !== null && k.avgRating !== undefined ? `${k.avgRating} ★` : '—'}</div>
          <div class="kpi-foot">${semanticDeltaPill(dl.avgRating)}</div>
        </div>
      </div>

      <div class="small muted mb-2">${ico('info')} ${esc(data.dataNotice || '')} · <strong>Обновлено: ${esc(data.updatedAt || '')}</strong></div>
      ${data.demoRecordsCount > 0 ? `
        <div class="demo-banner">
          <span><strong>ДЕМО-ПРИМЕР (~30 дн.):</strong> показано ${data.demoRecordsCount} тестовых закрытых заказов для примера аналитики.</span>
          ${hasPerm('settings.manage') ? `<button class="btn btn-sm" id="ov-clear-demo">Очистить демо-данные</button>` : ''}
        </div>` : (hasPerm('settings.manage') ? `
        <div class="demo-banner">
          <span>В базе только реальные живые записи.</span>
          <button class="btn btn-sm btn-primary" id="ov-seed-demo">Загрузить пример (~30 дн.)</button>
        </div>` : '')}

      <div class="ov-main-grid">
        <div class="card">
          <div class="row-between mb-2">
            <div>
              <h3 style="margin:0">Выручка по дням (${esc(data.range?.label || '')})</h3>
              <div class="small muted">${ch.avgDailyRev !== null && ch.avgDailyRev !== undefined ? `Ср. ${money(ch.avgDailyRev)}/день` : 'Нет закрытых чеков в периоде'} · <span class="drill-hint">▸ Клик → реальные записи БД</span></div>
            </div>
            <span class="badge badge-accent">Asia/Baku · ${esc(data.range?.businessDayStart || '06:00')}</span>
          </div>
          ${hasRevSeries
            ? window.BMG_CHARTS.stackedBar(ch.revenueByDay, { avgLine: ch.avgDailyRev || 0, currency: cur(), deptFilter: state.deptFilter })
            : `<div class="an-empty-box"><strong>Недостаточно данных за выбранный период</strong>Закрытых чеков и оплат за «${esc(data.range?.label || '')}» пока нет. Выберите другой период (например, «Месяц» или «Год»).</div>`}
        </div>

        <div class="card">
          <div class="row-between mb-2">
            <h3 style="display:flex;align-items:center;gap:6px;margin:0">${ico('alert')} Требует внимания</h3>
            <span class="badge ${data.attention?.length ? 'badge-danger' : 'badge-ok'}">${data.attention?.length || 0}</span>
          </div>
          ${data.attention?.length ? data.attention.slice(0, 6).map((a) => `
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
            <div><h3 style="margin:0">Продажи по часам</h3><span class="drill-hint">▸ Клик → заказы часа</span></div>
            <span class="badge badge-ok">${(ch.hourlyLoad || []).length ? `${ch.hourlyLoad.length} акт. час.` : 'Нет данных'}</span>
          </div>
          ${(ch.hourlyLoad || []).length
            ? window.BMG_CHARTS.area(ch.hourlyLoad, { valueKey: 'revenue', labelKey: 'label', color: '#4ade80', suffix: ` ${cur()}`, drillType: 'hour' })
            : '<div class="an-empty-box"><strong>Недостаточно данных</strong>Закрытых заказов по часам в этом периоде нет.</div>'}
        </div>
        <div class="card">
          <div class="row-between mb-2">
            <div><h3 style="margin:0">Продажи подразделений</h3><span class="drill-hint">▸ Клик → база цеха</span></div>
            <span class="badge badge-accent">${money(deptSum)}</span>
          </div>
          ${deptSum > 0
            ? window.BMG_CHARTS.donut(ch.departments, { currency: cur() })
            : '<div class="an-empty-box"><strong>Нет продаж</strong>В выбранном периоде нет закрытых позиций по цехам.</div>'}
          <div class="gauge-row mt-2">
            <div class="db-link" data-jump="floor" style="border-radius:14px">${window.BMG_CHARTS.gauge(k.occupancyPct || 0, { label: 'Занятость зала', sub: `${k.occupiedTables || 0} из ${k.totalTables || 0} · открыть ▸`, color: '#4ADE80' })}</div>
            <div class="db-link" data-drill-type="funnel" data-drill-value="arrived" style="border-radius:14px">${window.BMG_CHARTS.gauge(k.bookingsTotal ? Math.round(((ch.bookingsFunnel?.[1]?.count || 0) / k.bookingsTotal) * 100) : 0, { label: 'Доходимость броней', sub: `Неявок: ${k.noShows || 0} · БД ▸`, color: '#D8BC82' })}</div>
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
          ${dishSource.length
            ? window.BMG_CHARTS.horizBars(dishSource.slice(0, 6), { showRevenue: showRev, currency: cur() })
            : '<div class="an-empty-box"><strong>Нет продаж</strong>Позиции появятся после закрытия чеков.</div>'}
        </div>
        <div class="card">
          <div class="row-between mb-2">
            <div><h3 style="margin:0">Фактические наблюдения</h3></div>
            <span class="badge badge-info">${(data.observations || []).length}</span>
          </div>
          ${(data.observations || []).length
            ? `<div class="obs-list">${data.observations.map((o) => `<div class="obs-item ${o.tone || ''}">${esc(o.text)}</div>`).join('')}</div>`
            : '<div class="an-empty-box"><strong>Недостаточно данных</strong>Для наблюдений нужно больше закрытых заказов.</div>'}
        </div>
      </div>`;

    main.querySelectorAll('#ov-period button').forEach((b) => { b.onclick = () => { state.period = b.dataset.p; renderOverview(main); }; });
    main.querySelectorAll('#ov-dept button').forEach((b) => { b.onclick = () => { state.deptFilter = b.dataset.d; renderOverview(main); }; });
    main.querySelectorAll('#ov-dish-sort button').forEach((b) => { b.onclick = () => { state.dishSort = b.dataset.s; renderOverview(main); }; });
    main.querySelectorAll('[data-jump]').forEach((b) => { b.onclick = () => goSection(b.dataset.jump); });
    main.querySelector('#ov-full-an').onclick = () => goSection('analytics');
    const ovCD = main.querySelector('#ov-clear-demo');
    if (ovCD) ovCD.onclick = async () => { if (!confirm('Удалить все демо-записи за 30 дней?')) return; await api('/api/crm/analytics/clear-demo', { method: 'POST' }); toast('Демо-данные очищены'); renderOverview(main); };
    const ovSD = main.querySelector('#ov-seed-demo');
    if (ovSD) ovSD.onclick = async () => { await api('/api/crm/analytics/seed-demo', { method: 'POST' }); toast('Загружен пример за 30 дней'); renderOverview(main); };
  }

  // 2. FLOOR PLAN (Interactive SVG + Drag Layout Edit + Detailed Card)
  async function renderFloor(main) {
    const [tData, oData, bData] = await Promise.all([api('/api/crm/tables'), api('/api/crm/orders'), api('/api/crm/bookings')]);
    const tables = tData.tables || [];
    const floorZones = tData.zones || [];
    const hallRot = Number(tData.floorRotation ?? state.floorRotation ?? 0) || 0;
    state.floorRotation = hallRot;
    const isSideways = hallRot === 90 || hallRot === 270;
    const vbW = isSideways ? 460 : 680;
    const vbH = isSideways ? 700 : 436;
    const hallTx = hallRot === 90 ? 'translate(448,10) rotate(90)'
      : hallRot === 180 ? 'translate(680,436) rotate(180)'
      : hallRot === 270 ? 'translate(12,690) rotate(270)'
      : '';
    const liveOrders = (oData.orders || []).filter((o) => !o.isDemo);
    const liveBookings = (bData.bookings || []).filter((b) => !b.isDemo);
    const stMeta = {
      free: { fill: 'rgba(245,241,232,0.06)', stroke: 'rgba(245,241,232,0.32)', ink: '#F5F1E8', label: 'Свободен' },
      yellow: { fill: 'rgba(245,197,66,0.22)', stroke: '#F5C542', ink: '#FDE68A', label: 'Забронирован' },
      green: { fill: 'rgba(74,222,128,0.20)', stroke: '#4ADE80', ink: '#BBF7D0', label: 'Гости сидят' },
      red: { fill: 'rgba(248,113,113,0.22)', stroke: '#F87171', ink: '#FECACA', label: 'Запросили счёт' },
      out_of_service: { fill: 'rgba(148,163,184,0.12)', stroke: '#64748b', ink: '#cbd5e1', label: 'Вне работы' },
    };
    const sel = tables.find((t) => t.id === state.selectedTableId) || tables[0];
    const sm = stMeta[sel?.status || 'free'];
    const selOrders = sel ? liveOrders.filter((o) => o.tableNumber === sel.number && o.items.some((i) => !i.cancelled && i.status !== 'done')) : [];
    const selBooking = sel ? liveBookings.find((b) => b.tableId === sel.id && ['new', 'confirmed', 'arrived'].includes(b.status)) : null;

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
      const tOrds = liveOrders.filter((o) => o.tableNumber === t.number);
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
          ${hasPerm('floor.manage') ? `
            <button class="btn btn-sm btn-primary" id="btn-floor-studio">${ico('floor')} Конструктор зала</button>
            <button class="btn btn-sm" id="btn-add-zone">+ Зона</button>
            <button class="btn btn-sm" id="btn-add-tbl">+ Стол</button>` : ''}
        </div>
      </div>

      <div class="row-between mb-2" style="gap:8px;flex-wrap:wrap">
        <div class="chips" id="floor-zones" style="margin:0">
          ${zones.map((z) => `<button class="chip ${state.zoneFilter === z ? 'active' : ''}" data-z="${esc(z)}">${z === 'all' ? 'Все зоны' : esc(z)}</button>`).join('')}
        </div>
        ${hasPerm('floor.manage') ? `
          <div class="rot-controls" aria-label="Поворот зала">
            <span class="small muted">Поворот:</span>
            ${[0, 90, 180, 270].map((deg) => `<button type="button" class="rot-pill ${hallRot === deg ? 'active' : ''}" data-rot="${deg}">${deg}°</button>`).join('')}
            <button type="button" class="btn btn-sm" id="btn-rot-step" title="Повернуть зал на 90°">↻ 90°</button>
          </div>` : ''}
      </div>

      ${state.layoutEdit ? `<div class="banner banner-info small">Режим настройки: перетащите столы мышкой или пальцем, при необходимости поверните стол и нажмите «Сохранить схему».</div>` : ''}

      <div class="floor-grid-pro">
        <div class="floor-board">
          <svg id="floor-svg" class="floor-svg" viewBox="0 0 ${vbW} ${vbH}" style="width:100%;height:auto;max-height:${isSideways ? '680px' : '520px'};display:block;touch-action:none;margin:0 auto">
            <defs>
              <filter id="glowGreen" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
              <filter id="glowYellow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
              <filter id="glowRed" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
            </defs>
            <g id="floor-rot-layer" ${hallTx ? `transform="${hallTx}"` : ''}>

            ${window.BMG_FLOOR ? window.BMG_FLOOR.drawZones(floorZones) : ''}

            <!-- Entrance marker aligned symmetrically under Bar -->
            <rect x="562" y="344" width="94" height="44" rx="10" fill="rgba(245,241,232,0.04)" stroke="rgba(245,241,232,0.22)"/>
            <text x="609" y="366" text-anchor="middle" dominant-baseline="middle" fill="rgba(245,241,232,0.62)" font-size="9.5" font-weight="700" letter-spacing="1.2">ВХОД ↑</text>

            ${tables.map((t) => {
              const m = stMeta[t.status] || stMeta.free;
              const isSel = sel && t.id === sel.id;
              const dimmed = state.zoneFilter !== 'all' && t.zone !== state.zoneFilter;
              const st = tableStats(t);
              const tRot = Number(t.rotation || 0);
              const totalTextUndo = -((hallRot + tRot) % 360);
              const filterAttr = t.status === 'green' ? 'filter="url(#glowGreen)"' : t.status === 'yellow' ? 'filter="url(#glowYellow)"' : t.status === 'red' ? 'filter="url(#glowRed)"' : '';
              const bf = window.BMG_FLOOR;
              const bodySvg = bf
                ? bf.drawChairs(t, m.stroke) + bf.drawTableBody(t, { fill: m.fill, stroke: isSel ? '#F5F1E8' : m.stroke, strokeWidth: isSel ? 3.2 : 2, filterAttr: isSel ? filterAttr : '' })
                : drawChairs(t, m.stroke) + `<rect ${isSel ? filterAttr : ''} width="${t.w}" height="${t.h}" rx="12" fill="${m.fill}" stroke="${isSel ? '#F5F1E8' : m.stroke}" stroke-width="${isSel ? 3.2 : 2}"/>`;
              return `
                <g class="floor-table" data-tid="${t.id}" transform="translate(${t.x},${t.y})${tRot ? ` rotate(${tRot} ${t.w / 2} ${t.h / 2})` : ''}" style="opacity:${dimmed ? 0.24 : 1};transition:opacity 0.2s">
                  ${bodySvg}
                  <g ${totalTextUndo ? `transform="rotate(${totalTextUndo} ${t.w / 2} ${t.h / 2})"` : ''}>
                    <text x="${t.w / 2}" y="${t.h / 2 - (st.rev > 0 ? 7 : 3)}" text-anchor="middle" fill="${m.ink}" font-family="Segoe UI,system-ui,sans-serif" font-size="15" font-weight="700">№${esc(t.number)}${t.combinedWith ? '+' + esc(t.combinedWith) : ''}</text>
                    <text x="${t.w / 2}" y="${t.h / 2 + (st.rev > 0 ? 9 : 13)}" text-anchor="middle" fill="rgba(245,241,232,0.75)" font-size="9.5">${t.capacity} мест${st.mins ? ` · ${st.mins}м` : ''}</text>
                    ${st.rev > 0 ? `<text x="${t.w / 2}" y="${t.h / 2 + 22}" text-anchor="middle" fill="#D8BC82" font-size="9.5" font-weight="700">${st.rev.toFixed(0)} ${esc(cur())}</text>` : ''}
                  </g>
                  ${st.hasAlg ? `<circle cx="${t.w - 6}" cy="6" r="8" fill="#f87171" stroke="#081C14" stroke-width="1.5"/><text x="${t.w - 6}" y="10" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">!</text>` : ''}
                </g>`;
            }).join('')}
            </g>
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
              ${hasPerm('floor.manage') ? `<button class="btn btn-sm" id="tf-edit-tbl">${ico('edit')} Настроить стол</button>` : ''}
              ${state.layoutEdit && hasPerm('floor.manage') ? `<button class="btn btn-sm" id="tf-rot-tbl">↻ +45°</button>` : ''}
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

    const studioBtn = main.querySelector('#btn-floor-studio');
    if (studioBtn) studioBtn.onclick = () => {
      if (window.BMG_STUDIO) {
        window.BMG_STUDIO.open({
          zones: floorZones,
          tables,
          floorRotation: hallRot,
          api,
          toast,
          onSaved: () => renderFloor(main),
        });
      }
    };

    const btnLay = main.querySelector('#btn-layout');
    if (btnLay) btnLay.onclick = async () => {
      if (state.layoutEdit) {
        await api('/api/crm/tables/layout', { method: 'PATCH', body: JSON.stringify({ tables: tables.map((t) => ({ id: t.id, x: t.x, y: t.y, rotation: Number(t.rotation || 0) })) }) });
        state.layoutEdit = false;
        toast('Расположение и поворот столов сохранены');
      } else {
        state.layoutEdit = true;
      }
      renderFloor(main);
    };

    const setHallRot = async (deg) => {
      try {
        const r = await api('/api/crm/tables/rotation', { method: 'PATCH', body: JSON.stringify({ rotation: deg }) });
        state.floorRotation = r.floorRotation;
        toast(`Поворот зала: ${r.floorRotation}° (синхронизировано с гостем)`);
        renderFloor(main);
      } catch (err) { toast(err.message, 'error'); }
    };
    main.querySelectorAll('[data-rot]').forEach((b) => { b.onclick = () => setHallRot(Number(b.dataset.rot)); });
    const rotStep = main.querySelector('#btn-rot-step');
    if (rotStep) rotStep.onclick = () => setHallRot((hallRot + 90) % 360);
    const tblRotBtn = main.querySelector('#tf-rot-tbl');
    if (tblRotBtn && sel) tblRotBtn.onclick = () => { sel.rotation = ((Number(sel.rotation || 0) + 45) % 360); renderFloor(main); };

    const openTableEditor = (existing) => {
      const isNew = !existing;
      const t0 = existing || { number: String(tables.length + 1), zone: 'Основной зал', shape: 'rect', chairLayout: 'auto', capacity: 4, w: 96, h: 64, rotation: 0, combinable: true };
      const allZoneNames = Array.from(new Set([...floorZones.filter((z) => !z.isDecor).map((z) => z.name), ...tables.map((t) => t.zone)]));
      openModal(`
        <h2>${isNew ? 'Новый стол' : `Настройка стола №${esc(t0.number)}`}</h2>
        <div class="grid-2 mt-2">
          <div class="field"><label>Номер / название стола</label><input id="te-num" class="input" value="${esc(t0.number)}" placeholder="12 или VIP-2"></div>
          <div class="field">
            <label>Зона (можно любую свою)</label>
            <input id="te-zone" class="input" list="te-zones-dl" value="${esc(t0.zone)}" placeholder="Например, У камина">
            <datalist id="te-zones-dl">${allZoneNames.map((zn) => `<option value="${esc(zn)}">`).join('')}</datalist>
          </div>
          <div class="field">
            <label>Форма стола</label>
            <select id="te-shape" class="input">
              <option value="rect" ${t0.shape === 'rect' ? 'selected' : ''}>Прямоугольный</option>
              <option value="square" ${t0.shape === 'square' ? 'selected' : ''}>Квадратный</option>
              <option value="round" ${t0.shape === 'round' ? 'selected' : ''}>Круглый</option>
              <option value="oval" ${t0.shape === 'oval' ? 'selected' : ''}>Овальный</option>
              <option value="booth" ${t0.shape === 'booth' ? 'selected' : ''}>Диван-бокс (VIP)</option>
            </select>
          </div>
          <div class="field"><label>Количество стульев (мест)</label><input id="te-cap" type="number" min="1" max="20" class="input" value="${Number(t0.capacity || 4)}"></div>
          <div class="field">
            <label>Расположение стульев</label>
            <select id="te-cl" class="input">
              <option value="auto" ${t0.chairLayout === 'auto' ? 'selected' : ''}>Авто (по форме)</option>
              <option value="top_bottom" ${t0.chairLayout === 'top_bottom' ? 'selected' : ''}>Сверху и снизу</option>
              <option value="all_around" ${t0.chairLayout === 'all_around' ? 'selected' : ''}>По кругу / со всех сторон</option>
              <option value="left_right" ${t0.chairLayout === 'left_right' ? 'selected' : ''}>Слева и справа</option>
              <option value="none" ${t0.chairLayout === 'none' ? 'selected' : ''}>Без стульев</option>
            </select>
          </div>
          <div class="field">
            <label>Поворот: <strong id="te-rot-val">${Number(t0.rotation || 0)}°</strong></label>
            <input id="te-rot" type="range" min="0" max="359" value="${Number(t0.rotation || 0)}" style="width:100%">
            <div class="chips mt-1">${[0, 45, 90, 135, 180, 270].map((dg) => `<button type="button" class="chip" data-qrot="${dg}">${dg}°</button>`).join('')}</div>
          </div>
          <div class="field"><label>Ширина (px)</label><input id="te-w" type="number" min="44" max="240" class="input" value="${Number(t0.w || 96)}"></div>
          <div class="field"><label>Высота (px)</label><input id="te-h" type="number" min="44" max="180" class="input" value="${Number(t0.h || 64)}"></div>
        </div>
        <label class="row small mb-2"><input type="checkbox" id="te-comb" ${t0.combinable ? 'checked' : ''}> <span>Можно объединять с другим столом</span></label>
        <div class="row mt-2" style="gap:8px">
          <button class="btn btn-primary" style="flex:1" id="te-save">${isNew ? 'Создать стол' : 'Сохранить изменения'}</button>
          ${!isNew ? `<button class="btn btn-danger" id="te-del">Удалить</button>` : ''}
          <button class="btn" id="te-cancel">Отмена</button>
        </div>
      `);
      document.getElementById('te-cancel').onclick = closeModal;
      const rotInp = document.getElementById('te-rot');
      const rotVal = document.getElementById('te-rot-val');
      rotInp.oninput = () => { rotVal.textContent = `${rotInp.value}°`; };
      document.querySelectorAll('[data-qrot]').forEach((b) => { b.onclick = () => { rotInp.value = b.dataset.qrot; rotVal.textContent = `${b.dataset.qrot}°`; }; });
      document.getElementById('te-save').onclick = async () => {
        const payload = {
          number: document.getElementById('te-num').value,
          zone: document.getElementById('te-zone').value,
          shape: document.getElementById('te-shape').value,
          capacity: Number(document.getElementById('te-cap').value),
          chairLayout: document.getElementById('te-cl').value,
          rotation: Number(rotInp.value),
          w: Number(document.getElementById('te-w').value),
          h: Number(document.getElementById('te-h').value),
          combinable: document.getElementById('te-comb').checked,
        };
        try {
          if (isNew) {
            const r = await api('/api/crm/tables', { method: 'POST', body: JSON.stringify(payload) });
            state.selectedTableId = r.table.id;
            toast(`Стол №${r.table.number} добавлен`);
          } else {
            await api(`/api/crm/tables/${t0.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
            toast(`Стол №${payload.number} обновлён`);
          }
          closeModal();
          renderFloor(main);
        } catch (err) { toast(err.message, 'error'); }
      };
      const delBtn = document.getElementById('te-del');
      if (delBtn) delBtn.onclick = async () => {
        if (!confirm(`Удалить стол №${t0.number}?`)) return;
        try {
          await api(`/api/crm/tables/${t0.id}`, { method: 'DELETE' });
          state.selectedTableId = null;
          closeModal();
          toast('Стол удалён');
          renderFloor(main);
        } catch (err) { toast(err.message, 'error'); }
      };
    };

    const addTblBtn = main.querySelector('#btn-add-tbl');
    if (addTblBtn) addTblBtn.onclick = () => openTableEditor(null);
    const editTblBtn = main.querySelector('#tf-edit-tbl');
    if (editTblBtn && sel) editTblBtn.onclick = () => openTableEditor(sel);

    const addZoneBtn = main.querySelector('#btn-add-zone');
    if (addZoneBtn) addZoneBtn.onclick = () => {
      openModal(`
        <h2>Новая зона на схеме зала</h2>
        <div class="field"><label>Название зоны</label><input id="zn-name" class="input" placeholder="Например: Лаунж у камина"></div>
        <div class="grid-2">
          <div class="field"><label>Позиция X</label><input id="zn-x" type="number" class="input" value="24"></div>
          <div class="field"><label>Позиция Y</label><input id="zn-y" type="number" class="input" value="292"></div>
          <div class="field"><label>Ширина</label><input id="zn-w" type="number" class="input" value="200"></div>
          <div class="field"><label>Высота</label><input id="zn-h" type="number" class="input" value="120"></div>
          <div class="field"><label>Цвет</label><input id="zn-col" type="color" class="input" value="#D8BC82" style="padding:4px"></div>
          <div class="field"><label>Тип</label><select id="zn-dec" class="input"><option value="0">Зона со столами</option><option value="1">Бар / декор</option></select></div>
        </div>
        <div class="row mt-2"><button class="btn btn-primary" style="flex:1" id="zn-ok">Добавить зону</button><button class="btn" id="zn-no">Отмена</button></div>
      `);
      document.getElementById('zn-no').onclick = closeModal;
      document.getElementById('zn-ok').onclick = async () => {
        try {
          await api('/api/crm/floor/zones', {
            method: 'POST',
            body: JSON.stringify({
              name: document.getElementById('zn-name').value,
              x: Number(document.getElementById('zn-x').value),
              y: Number(document.getElementById('zn-y').value),
              w: Number(document.getElementById('zn-w').value),
              h: Number(document.getElementById('zn-h').value),
              color: document.getElementById('zn-col').value,
              isDecor: document.getElementById('zn-dec').value === '1',
            }),
          });
          closeModal(); toast('Зона добавлена на карту зала'); renderFloor(main);
        } catch (err) { toast(err.message, 'error'); }
      };
    };

    // Drag or click tables (uses rotated inner layer CTM so drag stays accurate at 0/90/180/270!)
    const svg = main.querySelector('#floor-svg');
    const rotLayer = main.querySelector('#floor-rot-layer') || svg;
    let drag = null;
    svg.querySelectorAll('.floor-table').forEach((g) => {
      g.addEventListener('pointerdown', (e) => {
        if (!state.layoutEdit) return;
        const tbl = tables.find((t) => t.id === g.dataset.tid);
        if (!tbl) return;
        const pt = svg.createSVGPoint();
        pt.x = e.clientX; pt.y = e.clientY;
        const p = pt.matrixTransform(rotLayer.getScreenCTM().inverse());
        drag = { g, tbl, dx: p.x - tbl.x, dy: p.y - tbl.y };
        g.setPointerCapture(e.pointerId);
      });
      g.addEventListener('pointermove', (e) => {
        if (!drag || drag.g !== g) return;
        const pt = svg.createSVGPoint();
        pt.x = e.clientX; pt.y = e.clientY;
        const p = pt.matrixTransform(rotLayer.getScreenCTM().inverse());
        drag.tbl.x = Math.max(10, Math.min(640 - drag.tbl.w, Math.round(p.x - drag.dx)));
        drag.tbl.y = Math.max(40, Math.min(410 - drag.tbl.h, Math.round(p.y - drag.dy)));
        const tRot = Number(drag.tbl.rotation || 0);
        g.setAttribute('transform', `translate(${drag.tbl.x},${drag.tbl.y})${tRot ? ` rotate(${tRot} ${drag.tbl.w / 2} ${drag.tbl.h / 2})` : ''}`);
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
      .filter((o) => !o.isDemo)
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

  // Shared helper: read file or resize image for chat attachments (<= ~3 MB)
  function readChatFile(file) {
    return new Promise((resolve, reject) => {
      if (!file) return reject(new Error('Файл не выбран'));
      if (file.size > 3 * 1024 * 1024 && !file.type.startsWith('image/')) {
        return reject(new Error(`Файл «${file.name}» больше 3 МБ`));
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Ошибка чтения файла'));
      reader.onload = () => {
        if (file.type.startsWith('image/') && file.size > 400 * 1024) {
          const img = new Image();
          img.onerror = () => resolve({ name: file.name, mime: file.type, size: file.size, kind: 'image', dataUrl: reader.result });
          img.onload = () => {
            const max = 1200;
            let w = img.width, h = img.height;
            if (w > max || h > max) {
              const sc = Math.min(max / w, max / h);
              w = Math.round(w * sc); h = Math.round(h * sc);
            }
            const c = document.createElement('canvas');
            c.width = w; c.height = h;
            c.getContext('2d').drawImage(img, 0, 0, w, h);
            const url = c.toDataURL('image/jpeg', 0.82);
            resolve({ name: file.name.replace(/\.[^.]+$/, '') + '.jpg', mime: 'image/jpeg', size: Math.round(url.length * 0.75), kind: 'image', dataUrl: url });
          };
          img.src = reader.result;
          return;
        }
        resolve({
          name: file.name,
          mime: file.type || 'application/octet-stream',
          size: file.size,
          kind: file.type.startsWith('image/') ? 'image' : 'file',
          dataUrl: reader.result,
        });
      };
      reader.readAsDataURL(file);
    });
  }

  function formatBytes(b) {
    const n = Number(b || 0);
    if (n < 1024) return `${n} Б`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
    return `${(n / (1024 * 1024)).toFixed(1)} МБ`;
  }

  function renderAttachmentsHtml(atts) {
    if (!Array.isArray(atts) || !atts.length) return '';
    return `<div class="chat-att-list">${atts.map((a) => {
      if (a.kind === 'image' && a.dataUrl) {
        return `<img class="chat-att-img" src="${esc(a.dataUrl)}" alt="${esc(a.name)}" data-zoom-img="${esc(a.dataUrl)}" data-zoom-name="${esc(a.name)}">`;
      }
      if (!a.dataUrl) {
        return `<span class="chat-att-file">${ico('file')} ${esc(a.name)}</span>`;
      }
      return `<a class="chat-att-file" href="${esc(a.dataUrl)}" download="${esc(a.name)}">${ico('file')} ${esc(a.name)} <span class="muted">(${formatBytes(a.size)})</span></a>`;
    }).join('')}</div>`;
  }

  async function openAiKeyModal(onSaved) {
    const cfg = await api('/api/crm/ai/config');
    openModal(`
      <h2 style="display:flex;align-items:center;gap:8px">${ico('bot')} Настройка BMG AI</h2>
      <p class="small muted">Один общий API-ключ на всю CRM — при этом история и сеанс у <strong>каждого сотрудника строго изолированы</strong>.</p>
      <div class="banner ${cfg.configured ? 'banner-ok' : 'banner-info'} small mb-2">
        ${cfg.configured ? `Подключено: <strong>${esc(cfg.detectedProvider)}</strong> · модель <code>${esc(cfg.effectiveModel)}</code>${cfg.keyHint ? ` · ключ ${esc(cfg.keyHint)}` : ''}` : 'Ключ пока не задан. Поддерживаются OpenAI (sk-...), Gemini (AIza...), OpenRouter (sk-or-...) и Groq (gsk_...).'}
      </div>
      <div class="field"><label>API-ключ (просто вставьте)</label><input id="ai-key" type="password" class="input" placeholder="${cfg.configured ? 'Оставьте пустым, чтобы не менять' : 'sk-... или AIza...'}"></div>
      <div class="grid-2">
        <div class="field">
          <label>Провайдер</label>
          <select id="ai-prov" class="input">
            <option value="auto" ${cfg.provider === 'auto' ? 'selected' : ''}>Автоопределение по ключу</option>
            <option value="openai" ${cfg.provider === 'openai' ? 'selected' : ''}>OpenAI</option>
            <option value="gemini" ${cfg.provider === 'gemini' ? 'selected' : ''}>Google Gemini</option>
            <option value="openrouter" ${cfg.provider === 'openrouter' ? 'selected' : ''}>OpenRouter</option>
            <option value="groq" ${cfg.provider === 'groq' ? 'selected' : ''}>Groq</option>
            <option value="custom" ${cfg.provider === 'custom' ? 'selected' : ''}>Свой OpenAI-URL</option>
          </select>
        </div>
        <div class="field"><label>Модель (необязательно)</label><input id="ai-model" class="input" value="${esc(cfg.model || '')}" placeholder="авто (gpt-4o-mini / gemini-2.0-flash)"></div>
      </div>
      <div class="field"><label>Custom Base URL (только если выбран свой)</label><input id="ai-url" class="input" value="${esc(cfg.baseUrl || '')}" placeholder="https://.../v1/chat/completions"></div>
      <label class="row small mb-2"><input type="checkbox" id="ai-en" ${cfg.enabled ? 'checked' : ''}> <span>BMG AI включён</span></label>
      <div class="row" style="gap:8px">
        <button class="btn btn-primary" style="flex:1" id="ai-save">Сохранить ключ</button>
        ${cfg.configured ? `<button class="btn btn-danger" id="ai-clear">Удалить ключ</button>` : ''}
        <button class="btn" id="ai-close">Закрыть</button>
      </div>
    `);
    document.getElementById('ai-close').onclick = closeModal;
    document.getElementById('ai-save').onclick = async () => {
      try {
        await api('/api/crm/ai/config', {
          method: 'PATCH',
          body: JSON.stringify({
            apiKey: document.getElementById('ai-key').value,
            provider: document.getElementById('ai-prov').value,
            model: document.getElementById('ai-model').value,
            baseUrl: document.getElementById('ai-url').value,
            enabled: document.getElementById('ai-en').checked,
          }),
        });
        toast('BMG AI настроен');
        closeModal();
        if (onSaved) onSaved();
      } catch (err) { toast(err.message, 'error'); }
    };
    const clr = document.getElementById('ai-clear');
    if (clr) clr.onclick = async () => {
      await api('/api/crm/ai/config', { method: 'PATCH', body: JSON.stringify({ clearKey: true }) });
      toast('Ключ удалён');
      closeModal();
      if (onSaved) onSaved();
    };
  }

  // 5. MESSENGER: BMG AI (isolated per-staff!) + Internal Channels + DMs + Guest Chats + Photos/Files
  async function renderChat(main) {
    const ov = await api('/api/crm/chat/overview');
    state.chatUnreadTotal = ov.totalUnread || 0;
    const aiSt = ov.aiStatus || { enabled: true, configured: false, provider: 'auto', model: '', count: 0 };
    let activeTitle = '';
    let activeSub = '';
    let messages = [];

    if (state.chatTab === 'ai') {
      const ad = await api('/api/crm/chat/ai');
      activeTitle = 'BMG AI';
      activeSub = ad.configured
        ? `Личный сеанс: ${ad.sessionOwnerName} · ${ad.provider} (${ad.model})`
        : `Личный сеанс: ${ad.sessionOwnerName} · ожидает API-ключ`;
      messages = ad.messages || [];
    } else if (state.chatTab === 'channel') {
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

    const pending = state.chatPendingAtts || [];
    main.innerHTML = `
      <div class="chat-layout">
        <div class="chat-sidebar ${state.chatMobileOpen ? 'hide-mobile' : ''}">
          <div class="chat-group-title" style="padding-top:2px">ИИ-ассистент</div>
          <button class="chat-item ai-item ${state.chatTab === 'ai' ? 'active' : ''}" data-ct="ai|self">
            <div class="ava" style="background:linear-gradient(135deg,#d8bc82,#9f7f40);color:#0f3023">${ico('bot')}</div>
            <div class="chat-item-body">
              <div class="chat-item-name"><span>BMG AI</span><span class="badge ${aiSt.configured ? 'badge-ok' : 'badge-warn'}">${aiSt.configured ? 'ON' : 'Ключ'}</span></div>
              <div class="chat-item-preview">${esc(aiSt.lastMessage?.text || 'Ваш личный сеанс с ИИ')}</div>
            </div>
          </button>

          <div class="chat-group-title">Каналы команды</div>
          ${ov.channels.map((c) => `
            <button class="chat-item ${state.chatTab === 'channel' && state.chatTargetId === c.id ? 'active' : ''}" data-ct="channel|${c.id}">
              <div class="ava" style="background:var(--accent-soft);color:var(--accent)">${ico(c.icon)}</div>
              <div class="chat-item-body">
                <div class="chat-item-name"><span>${esc(c.label)}</span>${c.unread ? `<span class="badge badge-danger">${c.unread}</span>` : ''}</div>
                <div class="chat-item-preview">${esc(c.lastMessage?.text || (c.lastMessage?.attachments?.length ? '📎 Вложение' : 'Сообщений нет'))}</div>
              </div>
            </button>`).join('')}

          <div class="chat-group-title">Личные переписки</div>
          ${ov.staffContacts.map((p) => `
            <button class="chat-item ${state.chatTab === 'dm' && state.chatTargetId === p.id ? 'active' : ''}" data-ct="dm|${p.id}">
              <div class="ava">${esc(p.name.slice(0, 1))}</div>
              <div class="chat-item-body">
                <div class="chat-item-name"><span>${esc(p.name)}</span>${p.unread ? `<span class="badge badge-danger">${p.unread}</span>` : ''}</div>
                <div class="chat-item-preview">${esc(p.lastMessage?.text || (p.lastMessage?.attachments?.length ? '📎 Вложение' : p.department))}</div>
              </div>
            </button>`).join('')}

          <div class="chat-group-title">Чаты с гостями</div>
          ${ov.guestThreads.map((g) => `
            <button class="chat-item ${state.chatTab === 'guest' && state.chatTargetId === g.id ? 'active' : ''}" data-ct="guest|${g.id}">
              <div class="ava" style="background:var(--info-bg);color:var(--info)">${esc(g.guestName.slice(0, 1))}</div>
              <div class="chat-item-body">
                <div class="chat-item-name"><span>${esc(g.guestName)}</span>${g.unreadForStaff ? `<span class="badge badge-danger">${g.unreadForStaff}</span>` : ''}</div>
                <div class="chat-item-preview">${g.tableNumber ? `Стол №${esc(g.tableNumber)} · ` : ''}${esc(g.lastMessage?.text || (g.lastMessage?.attachments?.length ? '📎 Вложение' : ''))}</div>
              </div>
            </button>`).join('') || '<div class="muted small" style="padding:6px">Пока нет диалогов</div>'}
        </div>

        <div class="chat-pane ${state.chatMobileOpen ? '' : 'hide-mobile'}">
          <div class="chat-pane-head">
            <div class="row" style="min-width:0">
              <button class="btn btn-sm" id="chat-back" style="display:none">${ico('back')}</button>
              <div style="min-width:0">
                <strong>${esc(activeTitle)}</strong>
                <div class="small muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(activeSub)}</div>
              </div>
            </div>
            <div class="row" style="flex-shrink:0;gap:6px">
              ${state.chatTab === 'ai' ? `
                ${hasPerm('settings.manage') ? `<button class="btn btn-sm" id="ai-key-btn">${ico('key')} Ключ AI</button>` : ''}
                ${messages.length ? `<button class="btn btn-sm" id="ai-clear-btn" title="Очистить мой сеанс">${ico('trash')}</button>` : ''}
              ` : `<span class="badge badge-ok">Live</span>`}
            </div>
          </div>
          <div class="chat-messages" id="chat-msgs">
            ${messages.map((m) => {
              const mine = state.chatTab === 'guest' ? m.sender === 'staff' : (state.chatTab === 'ai' ? m.sender === 'staff' : m.senderId === state.staff?.id);
              const isAi = m.sender === 'ai';
              return `<div class="bubble ${mine ? 'mine' : ''} ${isAi ? 'ai-msg' : ''}"><div class="bubble-meta">${esc(m.senderName || '')} · ${new Date(m.at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</div>${m.text ? `<div class="bubble-text">${esc(m.text)}</div>` : ''}${renderAttachmentsHtml(m.attachments)}</div>`;
            }).join('') || `<div class="muted small" style="margin:auto;text-align:center">${state.chatTab === 'ai' ? 'Задайте вопрос BMG AI — этот диалог виден только вам и не смешивается с другими сотрудниками.' : 'Напишите первое сообщение или прикрепите фото/файл'}</div>`}
            ${state.chatAiSending ? '<div class="bubble ai-msg"><div class="bubble-meta">BMG AI</div><div>Думаю…</div></div>' : ''}
          </div>
          ${pending.length ? `
            <div class="chat-pending-atts">
              ${pending.map((a, idx) => `<div class="pending-chip"><span>${a.kind === 'image' ? '🖼' : '📎'} ${esc(a.name)}</span><button type="button" data-rm-att="${idx}">✕</button></div>`).join('')}
            </div>` : ''}
          <form class="chat-composer" id="chat-form">
            <label class="btn btn-sm chat-attach-btn" title="Прикрепить фото или файл">
              ${ico('paperclip')}
              <input type="file" id="chat-file" multiple accept="image/*,.pdf,.txt,.csv,.json,.doc,.docx,.xls,.xlsx,.zip" style="display:none">
            </label>
            <input id="chat-input" class="input" placeholder="${state.chatTab === 'ai' ? 'Спросить BMG AI...' : 'Написать сообщение...'}" autocomplete="off">
            <button class="btn btn-primary" type="submit" ${state.chatAiSending ? 'disabled' : ''}>${ico('send')}</button>
          </form>
        </div>
      </div>`;

    const backBtn = main.querySelector('#chat-back');
    if (window.innerWidth <= 720 && state.chatMobileOpen) backBtn.style.display = 'inline-flex';
    backBtn.onclick = () => { state.chatMobileOpen = false; renderChat(main); };

    const msgBox = main.querySelector('#chat-msgs');
    if (msgBox) msgBox.scrollTop = msgBox.scrollHeight;

    main.querySelectorAll('[data-zoom-img]').forEach((img) => {
      img.onclick = () => {
        openModal(`<div class="row-between mb-2"><strong>${esc(img.dataset.zoomName)}</strong><button class="btn btn-sm" id="zm-c">✕</button></div><img src="${esc(img.dataset.zoomImg)}" style="width:100%;max-height:72vh;object-fit:contain;border-radius:10px">`);
        const zc = document.getElementById('zm-c'); if (zc) zc.onclick = closeModal;
      };
    });
    main.querySelectorAll('[data-rm-att]').forEach((b) => {
      b.onclick = () => { state.chatPendingAtts.splice(Number(b.dataset.rmAtt), 1); renderChat(main); };
    });

    const aiKeyBtn = main.querySelector('#ai-key-btn');
    if (aiKeyBtn) aiKeyBtn.onclick = () => openAiKeyModal(() => renderChat(main));
    const aiClrBtn = main.querySelector('#ai-clear-btn');
    if (aiClrBtn) aiClrBtn.onclick = async () => {
      if (!confirm('Очистить вашу личную переписку с BMG AI?')) return;
      await api('/api/crm/chat/ai', { method: 'DELETE' });
      toast('Ваш диалог с BMG AI очищен');
      renderChat(main);
    };

    const fileInp = main.querySelector('#chat-file');
    if (fileInp) fileInp.onchange = async (e) => {
      const files = Array.from(e.target.files || []);
      for (const f of files.slice(0, 5)) {
        try {
          const att = await readChatFile(f);
          state.chatPendingAtts.push(att);
        } catch (err) { toast(err.message, 'error'); }
      }
      renderChat(main);
    };

    main.querySelectorAll('[data-ct]').forEach((b) => {
      b.onclick = () => {
        const [tab, id] = b.dataset.ct.split('|');
        state.chatTab = tab;
        state.chatTargetId = id;
        state.chatPendingAtts = [];
        state.chatMobileOpen = true;
        pushCrmHistory('chat', { chatMobileOpen: true });
        renderChat(main);
      };
    });

    main.querySelector('#chat-form').onsubmit = async (e) => {
      e.preventDefault();
      const inp = main.querySelector('#chat-input');
      const text = inp.value.trim();
      const attachments = state.chatPendingAtts.slice();
      if (!text && !attachments.length) return;
      try {
        if (state.chatTab === 'ai') {
          state.chatAiSending = true;
          state.chatPendingAtts = [];
          renderChat(main);
          await api('/api/crm/chat/ai', { method: 'POST', body: JSON.stringify({ text, attachments }) });
          state.chatAiSending = false;
          renderChat(main);
          return;
        }
        const url = state.chatTab === 'channel'
          ? `/api/crm/chat/channel/${state.chatTargetId}`
          : state.chatTab === 'dm'
          ? `/api/crm/chat/dm/${state.chatTargetId}`
          : `/api/crm/chat/guest/${state.chatTargetId}`;
        await api(url, { method: 'POST', body: JSON.stringify({ text, attachments }) });
        state.chatPendingAtts = [];
        inp.value = '';
        renderChat(main);
      } catch (err) {
        state.chatAiSending = false;
        toast(err.message, 'error');
        renderChat(main);
      }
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
            <div class="row-between mb-2">
              <h3 style="margin:0">Карточка гостя: ${esc(sel.name)}</h3>
              <span class="badge badge-neutral">ID: ${esc(sel.id)}</span>
            </div>
            <div class="kv-grid">
              <div class="kv"><small>Телефон</small><strong>${esc(sel.phone)}</strong></div>
              <div class="kv"><small>Сумма заказов</small><strong>${money(sel.totalSpent)}</strong></div>
              <div class="kv"><small>Дата регистрации</small><strong>${sel.createdAt ? new Date(sel.createdAt).toLocaleString('ru-RU') : '—'}</strong></div>
              <div class="kv"><small>Согласие ПД</small><strong>${sel.consentPD ? '✓ Да' : 'Нет'}${sel.consentAt ? ` (${new Date(sel.consentAt).toLocaleDateString('ru-RU')})` : ''}</strong></div>
              <div class="kv"><small>18+ подтверждено</small><strong>${sel.ageConfirmed18 ? '✓ Да' : 'Нет'}</strong></div>
              <div class="kv"><small>Неявок</small><strong>${sel.noShowCount ?? 0}</strong></div>
              <div class="kv" style="grid-column:span 2"><small>Предпочтения</small><strong>${esc(sel.preferences || 'Не указаны')}</strong></div>
              ${sel.passwordResetAt ? `<div class="kv" style="grid-column:span 2"><small>Последняя выдача временного пароля</small><strong>${new Date(sel.passwordResetAt).toLocaleString('ru-RU')} · ${esc(sel.passwordResetBy || '')}</strong></div>` : ''}
            </div>
            ${hasPerm('guests.manage') || hasPerm('roles.manage') ? `
              <div class="mt-2 mb-2">
                <button type="button" class="btn btn-sm btn-warn" id="g-reset-pw">${ico('key')} Выдать временный пароль</button>
              </div>` : ''}
            <h4>Комментарии сотрудников</h4>
            ${(sel.notes || []).map((n) => `<div class="banner banner-info small"><div><strong>${esc(n.by)}:</strong> ${esc(n.text)}</div></div>`).join('') || '<div class="muted small mb-2">Комментариев пока нет</div>'}
            ${hasPerm('guests.manage') ? `<div class="row"><input id="gn-txt" class="input" style="flex:1" placeholder="Добавить примечание..."><button class="btn btn-primary btn-sm" id="gn-add">Добавить</button></div>` : ''}
          </div>` : ''}
      </div>`;
    main.querySelector('#gq').oninput = (e) => { state.guestQuery = e.target.value; renderGuests(main); };
    main.querySelectorAll('[data-gid]').forEach((c) => { c.onclick = () => { state.selectedGuestId = c.dataset.gid; renderGuests(main); }; });
    const gpw = main.querySelector('#g-reset-pw');
    if (gpw && sel) gpw.onclick = () => {
      openModal(`
        <h2>Временный пароль для ${esc(sel.name)}</h2>
        <p class="small muted">В целях безопасности исходный пароль хранится только в виде хеша. Оставьте поле пустым для автогенерации надёжного кода или введите свой (мин. 6 символов).</p>
        <div class="field"><label>Новый временный пароль (необязательно)</label><input id="grp-custom" class="input" placeholder="Оставьте пустым → BMG-XXXXXX"></div>
        <div class="row mt-2"><button class="btn btn-primary" style="flex:1" id="grp-ok">Сбросить и выдать пароль</button><button class="btn" id="grp-no">Отмена</button></div>
      `);
      document.getElementById('grp-no').onclick = closeModal;
      document.getElementById('grp-ok').onclick = async () => {
        try {
          const r = await api(`/api/crm/guests/${sel.id}/reset-password`, {
            method: 'POST',
            body: JSON.stringify({ newPassword: document.getElementById('grp-custom').value }),
          });
          openModal(`
            <h2>Временный пароль создан</h2>
            <p class="small muted">Передайте этот пароль гостю <strong>${esc(r.guestName)}</strong> (${esc(r.phone)}). Показывается один раз.</p>
            <div class="card" style="text-align:center;font-size:22px;font-weight:800;letter-spacing:0.12em;color:var(--accent);background:var(--surface-2)">${esc(r.tempPassword)}</div>
            <div class="row mt-2"><button class="btn btn-primary" style="flex:1" id="grp-copy">Скопировать</button><button class="btn" id="grp-done">Готово</button></div>
          `);
          document.getElementById('grp-copy').onclick = () => { navigator.clipboard?.writeText(r.tempPassword).catch(() => {}); toast('Пароль скопирован'); };
          document.getElementById('grp-done').onclick = () => { closeModal(); renderGuests(main); };
        } catch (err) { toast(err.message, 'error'); }
      };
    };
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
            ${m.image ? `<img class="menu-img" loading="lazy" src="${esc(m.image)}" alt="${esc(m.name)}">` : `<div class="menu-img">${esc(m.categoryName)}</div>`}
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
    main.querySelectorAll('img.menu-img').forEach((img) => { img.addEventListener('error', () => { img.style.display = 'none'; }); });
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

  // SHIFT CALENDAR & TIME & ATTENDANCE (Week & Month + Overnight + Clock-in/out/break + Plan vs Fact)
  async function renderShiftsCalendar(main, { embedded = false } = {}) {
    const view = state.shiftView === 'month' ? 'month' : 'week';
    const data = await api(`/api/crm/shifts/calendar?view=${view}&date=${encodeURIComponent(state.shiftAnchorDate)}`);
    const days = [];
    for (let d = data.start; d <= data.end;) {
      days.push(d);
      const dt = new Date(d + 'T12:00:00Z');
      dt.setUTCDate(dt.getUTCDate() + 1);
      d = dt.toISOString().slice(0, 10);
      if (days.length > 35) break;
    }
    const todayStr = new Date().toISOString().slice(0, 10);
    const activeLog = data.myActiveLog;
    const onBreak = Boolean(activeLog?.breaks?.some((b) => !b.end));
    const isOvernight = (s, e) => {
      const toMin = (hh) => { const [h, m] = String(hh || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
      return toMin(e) <= toMin(s);
    };
    const wdShort = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
    const shiftNav = (deltaDays) => {
      const dt = new Date(state.shiftAnchorDate + 'T12:00:00Z');
      if (view === 'month') dt.setUTCMonth(dt.getUTCMonth() + deltaDays);
      else dt.setUTCDate(dt.getUTCDate() + deltaDays * 7);
      state.shiftAnchorDate = dt.toISOString().slice(0, 10);
      if (embedded) renderAnalytics(main); else renderShiftsCalendar(main);
    };

    const html = `
      <div class="ta-card">
        <div class="row-between" style="gap:10px;flex-wrap:wrap">
          <div>
            <div class="small muted">Мой учёт рабочего времени (T&A)</div>
            <strong style="font-size:15px">${activeLog ? `Смена открыта с ${new Date(activeLog.clockIn).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}${onBreak ? ' · На перерыве' : ''}` : 'Сейчас смена не открыта'}</strong>
            <div class="small muted">В смене сейчас: ${(data.nowOnShift || []).map((x) => `${esc(x.staffName)}${x.onBreak ? ' (перерыв)' : ''}`).join(', ') || 'никого'}</div>
          </div>
          <div class="row" style="gap:6px">
            ${!activeLog
              ? `<button class="btn btn-primary btn-sm" id="sh-clock-in">${ico('clock')} Начать смену</button>`
              : `<button class="btn btn-sm ${onBreak ? 'btn-warn' : ''}" id="sh-break">${onBreak ? 'Завершить перерыв' : 'Перерыв'}</button>
                 <button class="btn btn-danger btn-sm" id="sh-clock-out">Закрыть смену</button>`}
          </div>
        </div>
      </div>

      <div class="card mb-2">
        <div class="shift-toolbar">
          <div class="row" style="gap:6px">
            <button class="btn btn-sm" id="sh-prev" aria-label="Назад">${ico('chevronLeft')}</button>
            <strong style="min-width:165px;text-align:center">${esc(data.start)} — ${esc(data.end)}</strong>
            <button class="btn btn-sm" id="sh-next" aria-label="Вперёд">${ico('chevronRight')}</button>
          </div>
          <div class="row" style="gap:6px">
            <div class="seg" id="sh-view">
              <button class="${view === 'week' ? 'active' : ''}" data-sv="week">Неделя</button>
              <button class="${view === 'month' ? 'active' : ''}" data-sv="month">Месяц</button>
            </div>
            ${data.canManage ? `<button class="btn btn-sm" id="sh-copy-week">Копировать пред. неделю</button><button class="btn btn-sm btn-primary" id="sh-add">${ico('plus')} Смена</button>` : ''}
          </div>
        </div>

        <div class="${view === 'month' ? 'shift-month-grid' : 'shift-week-grid'}">
          ${days.map((d) => {
            const wd = wdShort[new Date(d + 'T12:00:00Z').getUTCDay()];
            const dayShifts = (data.schedules || []).filter((sc) => sc.date === d);
            return `
              <div class="shift-day-col ${d === todayStr ? 'today' : ''}">
                <div class="shift-day-head"><span>${wd} ${d.slice(8)}.${d.slice(5, 7)}</span><span>${dayShifts.length || ''}</span></div>
                ${dayShifts.map((sc) => {
                  const ovn = sc.type === 'work' && isOvernight(sc.start, sc.end);
                  const lblType = { work: `${sc.start}–${sc.end}`, off: 'Выходной', vacation: 'Отпуск', sick: 'Больничный' }[sc.type] || sc.type;
                  return `<div class="shift-chip ${sc.status === 'draft' ? 'draft' : ''} ${ovn ? 'overnight' : ''} ${sc.type !== 'work' ? 'off' : ''}">
                    <span class="sc-name">${esc(sc.staffName)}</span>
                    <span class="sc-time">${esc(lblType)}${ovn ? ' · ночь' : ''}</span>
                    ${sc.status === 'draft' ? '<div class="small muted">черновик</div>' : ''}
                    ${data.canManage ? `<div class="row" style="gap:4px;margin-top:4px">${sc.status === 'draft' ? `<button class="btn btn-sm" style="min-height:22px;padding:0 6px;font-size:10px" data-pub="${sc.id}">Опубл.</button>` : ''}<button class="btn btn-sm btn-danger" style="min-height:22px;padding:0 6px;font-size:10px" data-sdel="${sc.id}">✕</button></div>` : ''}
                  </div>`;
                }).join('') || '<div class="small muted" style="opacity:0.55">—</div>'}
              </div>`;
          }).join('')}
        </div>
      </div>

      <div class="card">
        <div class="row-between mb-2">
          <h3 style="margin:0">План / факт часов за период</h3>
          <span class="badge badge-neutral">Опоздание &gt; ${data.lateToleranceMinutes} мин</span>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr><th>Сотрудник</th><th>План (ч)</th><th>Факт (ч)</th><th>Выполнение</th><th>Опоздания</th></tr></thead>
            <tbody>
              ${(data.staffSummary || []).map((u) => {
                const pct = u.planHours > 0 ? Math.min(100, Math.round((u.factHours / u.planHours) * 100)) : 0;
                return `<tr>
                  <td><strong>${esc(u.name)}</strong><div class="small muted">${esc(u.role)}</div></td>
                  <td>${u.planHours}</td>
                  <td>${u.factHours}</td>
                  <td><div class="small muted">${u.planHours > 0 ? `${pct}%` : '—'}</div><div class="shift-plan-bar"><span style="width:${pct}%"></span></div></td>
                  <td>${u.lateCount ? `<span class="badge badge-danger">${u.lateCount}</span>` : '0'}</td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>

      ${data.canManage && (data.timeLogs || []).length ? `
        <div class="card mt-2">
          <h3 style="margin:0 0 8px">Отметки времени (T&A)</h3>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>Сотрудник</th><th>Дата</th><th>Вход</th><th>Выход</th><th></th></tr></thead>
              <tbody>
                ${(data.timeLogs || []).slice(0, 20).map((tl) => `<tr>
                  <td>${esc(tl.staffName)}</td>
                  <td>${esc(tl.businessDate)}</td>
                  <td>${new Date(tl.clockIn).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</td>
                  <td>${tl.clockOut ? new Date(tl.clockOut).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '<span class="badge badge-ok">В смене</span>'}</td>
                  <td>${tl.staffId !== state.staff.id ? `<button class="btn btn-sm" data-tledit="${tl.id}">Исправить</button>` : '<span class="small muted">своя</span>'}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>` : ''}
    `;

    const targetEl = embedded ? main.querySelector('#an-shifts-mount') : main;
    targetEl.innerHTML = html;

    targetEl.querySelector('#sh-prev').onclick = () => shiftNav(-1);
    targetEl.querySelector('#sh-next').onclick = () => shiftNav(1);
    targetEl.querySelectorAll('#sh-view button').forEach((b) => {
      b.onclick = () => { state.shiftView = b.dataset.sv; if (embedded) renderShiftsCalendar(main, { embedded }); else renderShiftsCalendar(main); };
    });
    const ci = targetEl.querySelector('#sh-clock-in');
    if (ci) ci.onclick = async () => {
      try { const r = await api('/api/crm/shifts/clock-in', { method: 'POST' }); toast(r.idempotent ? r.message : 'Смена открыта'); renderShiftsCalendar(main, { embedded }); } catch (e) { toast(e.message, 'error'); }
    };
    const co = targetEl.querySelector('#sh-clock-out');
    if (co) co.onclick = async () => {
      try { await api('/api/crm/shifts/clock-out', { method: 'POST' }); toast('Смена закрыта'); renderShiftsCalendar(main, { embedded }); } catch (e) { toast(e.message, 'error'); }
    };
    const br = targetEl.querySelector('#sh-break');
    if (br) br.onclick = async () => {
      try { await api('/api/crm/shifts/break', { method: 'POST' }); toast('Перерыв обновлён'); renderShiftsCalendar(main, { embedded }); } catch (e) { toast(e.message, 'error'); }
    };
    const cw = targetEl.querySelector('#sh-copy-week');
    if (cw) cw.onclick = async () => {
      try { const r = await api('/api/crm/shifts/copy-week', { method: 'POST', body: JSON.stringify({ targetStart: data.start }) }); toast(`Скопировано смен (черновик): ${r.copied}`); renderShiftsCalendar(main, { embedded }); } catch (e) { toast(e.message, 'error'); }
    };
    const addBtn = targetEl.querySelector('#sh-add');
    if (addBtn) addBtn.onclick = () => {
      openModal(`
        <h2>Новая смена в графике</h2>
        <div class="field"><label>Сотрудник</label><select id="ns-st" class="input">${(data.staffList || []).map((u) => `<option value="${u.id}">${esc(u.name)} (${esc(u.role)})</option>`).join('')}</select></div>
        <div class="grid-2">
          <div class="field"><label>Дата</label><input id="ns-d" type="date" class="input" value="${esc(todayStr)}"></div>
          <div class="field"><label>Тип</label><select id="ns-t" class="input"><option value="work">Рабочая</option><option value="off">Выходной</option><option value="vacation">Отпуск</option><option value="sick">Больничный</option></select></div>
          <div class="field"><label>Начало</label><input id="ns-s" type="time" class="input" value="14:00"></div>
          <div class="field"><label>Конец (можно после 00:00)</label><input id="ns-e" type="time" class="input" value="02:00"></div>
        </div>
        <div class="field"><label>Статус</label><select id="ns-st2" class="input"><option value="published">Опубликовано</option><option value="draft">Черновик</option></select></div>
        <div class="row mt-2"><button class="btn btn-primary" style="flex:1" id="ns-ok">Сохранить</button><button class="btn" id="ns-no">Отмена</button></div>
      `);
      document.getElementById('ns-no').onclick = closeModal;
      document.getElementById('ns-ok').onclick = async () => {
        try {
          await api('/api/crm/shifts/schedule', {
            method: 'POST',
            body: JSON.stringify({
              staffId: document.getElementById('ns-st').value,
              date: document.getElementById('ns-d').value,
              type: document.getElementById('ns-t').value,
              start: document.getElementById('ns-s').value,
              end: document.getElementById('ns-e').value,
              status: document.getElementById('ns-st2').value,
            }),
          });
          closeModal(); toast('Смена добавлена'); renderShiftsCalendar(main, { embedded });
        } catch (e) { toast(e.message, 'error'); }
      };
    };
    targetEl.querySelectorAll('[data-pub]').forEach((b) => {
      b.onclick = async () => { await api(`/api/crm/shifts/schedule/${b.dataset.pub}`, { method: 'PATCH', body: JSON.stringify({ status: 'published' }) }); toast('Смена опубликована'); renderShiftsCalendar(main, { embedded }); };
    });
    targetEl.querySelectorAll('[data-sdel]').forEach((b) => {
      b.onclick = async () => { await api(`/api/crm/shifts/schedule/${b.dataset.sdel}`, { method: 'DELETE' }); toast('Смена удалена'); renderShiftsCalendar(main, { embedded }); };
    });
    targetEl.querySelectorAll('[data-tledit]').forEach((b) => {
      b.onclick = async () => {
        const reason = prompt('Обязательная причина ручной корректировки (запишется в антифрод-журнал):');
        if (!reason) return;
        const clockOut = prompt('Новый ISO-формат clockOut (или оставьте пустым):', '');
        try {
          await api(`/api/crm/shifts/time-log/${b.dataset.tledit}`, { method: 'PATCH', body: JSON.stringify({ reason, ...(clockOut ? { clockOut } : {}) }) });
          toast('Исправление записано в антифрод-журнал'); renderShiftsCalendar(main, { embedded });
        } catch (e) { toast(e.message, 'error'); }
      };
    });
  }

  // ANALYTICS v2.1 — 9 TABS, REAL DATA ONLY, EXTENDED PERIODS (DAY/WEEK/MONTH/QUARTER/YEAR/CUSTOM)
  async function renderAnalytics(main) {
    const data = await api(`/api/crm/analytics?${analyticsQueryString()}`);
    const k = data.kpis || {};
    const dl = data.deltas || {};
    const ch = data.charts || {};
    const ma = data.menuAnalytics || {};
    const sa = data.staffAnalytics || {};
    const ca = data.crmAnalytics || {};
    const tabs = [
      ['overview', 'Обзор'],
      ['sales', 'Продажи'],
      ['orders', 'Заказы и чек'],
      ['menu', 'Товары и меню'],
      ['staff', 'Сотрудники и смены'],
      ['crm', 'Клиенты / CRM'],
      ['warehouse', 'Склад и COGS'],
      ['finance', 'Финансы'],
      ['reports', 'Отчёты'],
    ];
    const periods = [
      ['today', 'День'], ['yesterday', 'Вчера'], ['7d', 'Неделя'],
      ['30d', 'Месяц'], ['this_month', 'Тек. мес.'], ['prev_month', 'Прошл. мес.'],
      ['quarter', 'Квартал'], ['year', 'Год'], ['custom', 'Свой'],
    ];
    const passportTip = (key) => {
      const list = Array.isArray(data.passports) ? data.passports : Object.values(data.passports || {});
      const p = list.find((x) => x && x.key === key);
      if (!p) return '';
      return `<span class="passport-tip" title="${esc(`${p.name}\nФормула: ${p.formula}\nИсточник: ${p.source}`)}">?</span>`;
    };

    const filterBar = `
      <div class="an-tabs" role="tablist">
        ${tabs.map(([id, lbl]) => `<button class="an-tab ${state.analyticsTab === id ? 'active' : ''}" data-atab="${id}">${lbl}</button>`).join('')}
      </div>
      <div class="an-filter-bar">
        <div class="an-period-pills">
          ${periods.map(([p, lbl]) => `<button class="an-pill ${state.period === p ? 'active' : ''}" data-ap="${p}">${lbl}</button>`).join('')}
        </div>
        <div class="an-filter-row">
          ${state.period === 'custom' ? `
            <input type="date" id="an-from" class="input" style="width:auto;min-height:34px;padding:4px 8px" value="${esc(state.customFrom || data.range?.start || '')}">
            <input type="date" id="an-to" class="input" style="width:auto;min-height:34px;padding:4px 8px" value="${esc(state.customTo || data.range?.end || '')}">
            <button class="btn btn-sm btn-primary" id="an-apply-custom">Применить</button>
          ` : ''}
          <select id="an-shift" class="input" style="width:auto;min-height:34px;padding:4px 8px">
            <option value="all">Все смены</option>
            ${(data.filterOptions?.shifts || []).map((s) => `<option value="${esc(s)}" ${state.shiftFilter === s ? 'selected' : ''}>Смена: ${esc(s)}</option>`).join('')}
          </select>
          <select id="an-staff" class="input" style="width:auto;min-height:34px;padding:4px 8px">
            <option value="all">Все сотрудники</option>
            ${(data.filterOptions?.staff || []).map((u) => `<option value="${u.id}" ${state.staffFilter === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}
          </select>
          <select id="an-dept" class="input" style="width:auto;min-height:34px;padding:4px 8px">
            <option value="all" ${state.deptFilter === 'all' ? 'selected' : ''}>Все цеха</option>
            <option value="kitchen" ${state.deptFilter === 'kitchen' ? 'selected' : ''}>Кухня</option>
            <option value="bar" ${state.deptFilter === 'bar' ? 'selected' : ''}>Бар</option>
            <option value="hookah" ${state.deptFilter === 'hookah' ? 'selected' : ''}>Кальян</option>
          </select>
          <button class="btn btn-sm" id="an-reset">Сбросить фильтры</button>
          <span class="an-updated">Обновлено: ${esc(data.updatedAt || '')}</span>
        </div>
      </div>`;

    let bodyHtml = '';
    const tab = state.analyticsTab;

    if (tab === 'overview') {
      bodyHtml = `
        <div class="kpi-strip" style="grid-template-columns:repeat(auto-fit,minmax(175px,1fr))">
          <div class="kpi-pro"><div class="k-lbl">Чистая выручка ${passportTip('netRevenue')}</div><div class="k-val">${money(k.netRevenue)}</div><div class="kpi-foot">${semanticDeltaPill(dl.netRevenue, { isMoney: true })}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Закрытые заказы ${passportTip('closedOrders')}</div><div class="k-val">${k.closedOrders ?? 0}</div><div class="kpi-foot">${semanticDeltaPill(dl.closedOrders)}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Средний чек ${passportTip('avgCheck')}</div><div class="k-val">${k.avgCheck !== null ? money(k.avgCheck) : '—'}</div><div class="kpi-foot">${semanticDeltaPill(dl.avgCheck, { isMoney: true })}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Скидки</div><div class="k-val">${money(k.discounts)}</div><div class="kpi-foot">${semanticDeltaPill(dl.discounts, { invert: true, isMoney: true })}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Возвраты</div><div class="k-val">${money(k.refunds)}</div><div class="kpi-foot">${semanticDeltaPill(dl.refunds, { invert: true, isMoney: true })}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Оценка</div><div class="k-val">${k.avgRating !== null ? `${k.avgRating} ★` : '—'}</div><div class="kpi-foot">${semanticDeltaPill(dl.avgRating)}</div></div>
        </div>
        <div class="ov-charts-grid">
          <div class="card">
            <h3 style="margin:0 0 8px">Динамика выручки · ${esc(data.range?.label || '')}</h3>
            ${(ch.revenueByDay || []).length ? window.BMG_CHARTS.stackedBar(ch.revenueByDay, { avgLine: ch.avgDailyRev || 0, currency: cur(), deptFilter: state.deptFilter }) : '<div class="an-empty-box"><strong>Недостаточно данных</strong>За выбранный период нет закрытых чеков.</div>'}
          </div>
          <div class="card">
            <h3 style="margin:0 0 8px">Фактические наблюдения</h3>
            ${(data.observations || []).length ? `<div class="obs-list">${data.observations.map((o) => `<div class="obs-item ${o.tone || ''}">${esc(o.text)}</div>`).join('')}</div>` : '<div class="an-empty-box"><strong>Нет базы для наблюдений</strong>Недостаточно реальных закрытых заказов.</div>'}
          </div>
        </div>`;
    } else if (tab === 'sales') {
      bodyHtml = `
        <div class="kpi-strip" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">
          <div class="kpi-pro"><div class="k-lbl">Валовые продажи</div><div class="k-val">${money(k.grossSales)}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Скидки (ручн./промо)</div><div class="k-val">${money(k.discounts)}</div><div class="small muted">${money(k.discountsManual)} / ${money(k.discountsPromo)}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Возвраты (тек./прошл.)</div><div class="k-val">${money(k.refunds)}</div><div class="small muted">${money(k.refundsCurrent)} / ${money(k.refundsPrior)}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Чистая выручка</div><div class="k-val">${money(k.netRevenue)}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Представ./чаевые (отд.)</div><div class="k-val">${money(k.compTotal)} / ${money(k.tips)}</div></div>
        </div>
        <div class="ov-charts-grid">
          <div class="card"><h3 style="margin:0 0 8px">По дням недели</h3>${(ch.weekdaySeries || []).some((x) => x.revenue > 0) ? window.BMG_CHARTS.horizBars(ch.weekdaySeries.map((x) => ({ name: x.label, revenue: x.revenue, count: 0 })), { showRevenue: true, currency: cur() }) : '<div class="an-empty-box"><strong>Недостаточно данных</strong></div>'}</div>
          <div class="card"><h3 style="margin:0 0 8px">По часам суток</h3>${(ch.hourlyLoad || []).length ? window.BMG_CHARTS.area(ch.hourlyLoad, { valueKey: 'revenue', labelKey: 'label', color: '#D8BC82', suffix: ` ${cur()}`, drillType: 'hour' }) : '<div class="an-empty-box"><strong>Недостаточно данных</strong></div>'}</div>
          <div class="card"><h3 style="margin:0 0 8px">По категориям меню</h3>${(ch.categories || []).length ? window.BMG_CHARTS.horizBars(ch.categories.slice(0, 10).map((c) => ({ name: c.name, revenue: c.revenue, count: c.sharePct })), { showRevenue: true, currency: cur() }) : '<div class="an-empty-box"><strong>Недостаточно данных</strong></div>'}</div>
          <div class="card"><h3 style="margin:0 0 8px">Матрица день × час</h3>${window.BMG_CHARTS.heatmap(ch.weekdayHourly || [], ch.hourLabels || [])}</div>
        </div>`;
    } else if (tab === 'orders') {
      bodyHtml = `
        <div class="kpi-strip" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">
          <div class="kpi-pro"><div class="k-lbl">Закрытые / Открытые</div><div class="k-val">${k.closedOrders ?? 0} / ${k.openOrders ?? 0}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Отмены (до / после)</div><div class="k-val">${k.cancelsBeforeCook ?? 0} / ${k.cancelsAfterCook ?? 0}</div><div class="small muted">Потери после готов.: ${money(k.cancelsAfterCookLoss)}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Ср. / Мин. / Макс. чек</div><div class="k-val">${k.avgCheck !== null ? money(k.avgCheck) : '—'}</div><div class="small muted">${k.minCheck !== null ? money(k.minCheck) : '—'} · ${k.maxCheck !== null ? money(k.maxCheck) : '—'}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Ср. позиций / чек</div><div class="k-val">${k.avgItemsPerOrder ?? '—'}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Ср. время обслуж.</div><div class="k-val">${k.avgServiceMin !== null ? `${k.avgServiceMin} мин` : '—'}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Выручка на гостя</div><div class="k-val">${k.revenuePerGuest !== null ? money(k.revenuePerGuest) : '—'}</div></div>
        </div>
        <div class="ov-charts-grid">
          <div class="card"><h3 style="margin:0 0 8px">Распределение чеков</h3>${window.BMG_CHARTS.horizBars((ch.checkBuckets || []).map((b) => ({ name: b.label, count: b.count, revenue: b.count })), { showRevenue: false, currency: '' })}</div>
          <div class="card"><h3 style="margin:0 0 8px">Воронка бронирований</h3>${window.BMG_CHARTS.funnel(ch.bookingsFunnel || [])}</div>
        </div>`;
    } else if (tab === 'menu') {
      bodyHtml = `
        <div class="banner banner-info small mb-2">${ico('info')} Себестоимость (COGS) и маржа помечены как «Данных недостаточно» — техкарты и закупочные цены ещё не подключены к БД.</div>
        <div class="ov-charts-grid">
          <div class="card"><h3 style="margin:0 0 8px">Топ по выручке</h3>${(ma.topByRev || []).length ? window.BMG_CHARTS.horizBars(ma.topByRev, { showRevenue: true, currency: cur() }) : '<div class="an-empty-box"><strong>Нет продаж</strong></div>'}</div>
          <div class="card"><h3 style="margin:0 0 8px">Топ по количеству</h3>${(ma.topByQty || []).length ? window.BMG_CHARTS.horizBars(ma.topByQty, { showRevenue: false, currency: cur() }) : '<div class="an-empty-box"><strong>Нет продаж</strong></div>'}</div>
        </div>
        <div class="card mt-2">
          <h3 style="margin:0 0 8px">Позиции без продаж в периоде (${ma.zeroSalesTotal || 0})</h3>
          <div class="chips">${(ma.zeroSalesItems || []).map((x) => `<span class="badge badge-neutral">${esc(x.name)} · ${money(x.price)}</span>`).join('') || '<span class="small muted">Нет позиций без продаж.</span>'}</div>
        </div>`;
    } else if (tab === 'staff') {
      bodyHtml = `
        <div class="banner banner-info small mb-2">${ico('info')} Правило атрибуции: <strong>${esc(sa.attributionRule === 'by_open' ? 'по открытию заказа' : 'по закрытию заказа')}</strong> (двойной учёт запрещён).</div>
        <div class="card mb-2 table-scroll">
          <table class="data-table">
            <thead><tr><th>Сотрудник</th><th>Заказов</th><th>Выручка</th><th>Ср. чек</th><th>Отраб. часов</th><th>Выр./час</th></tr></thead>
            <tbody>
              ${(sa.rows || []).map((r) => `<tr><td><strong>${esc(r.name)}</strong></td><td>${r.orders}</td><td>${money(r.revenue)}</td><td>${r.avgCheck !== null ? money(r.avgCheck) : '—'}</td><td>${r.workedHours ?? '—'}</td><td>${r.revPerHour !== null ? money(r.revPerHour) : '—'}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Недостаточно данных по сотрудникам</td></tr>'}
            </tbody>
          </table>
        </div>
        <div id="an-shifts-mount"></div>`;
    } else if (tab === 'crm') {
      const segs = ca.segments || {};
      bodyHtml = `
        <div class="kpi-strip" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr))">
          <div class="kpi-pro"><div class="k-lbl">Новые</div><div class="k-val">${segs.new ?? 0}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Постоянные</div><div class="k-val">${segs.regular ?? 0}</div></div>
          <div class="kpi-pro"><div class="k-lbl">VIP (≥${ca.vipThresholdAzn || 250} ₼)</div><div class="k-val">${segs.vip ?? 0}</div></div>
          <div class="kpi-pro"><div class="k-lbl">Неактивные (&gt;${ca.inactiveDays || 30} дн.)</div><div class="k-val">${segs.inactive ?? 0}</div></div>
        </div>
        <div class="card table-scroll">
          <table class="data-table">
            <thead><tr><th>Гость</th><th>Телефон</th><th>Сегмент</th><th>Заказов</th><th>Сумма</th></tr></thead>
            <tbody>
              ${(ca.customers || []).map((c) => `<tr><td><strong>${esc(c.name)}</strong></td><td>${esc(c.phone)}</td><td><span class="badge badge-neutral">${esc(c.segment)}</span></td><td>${c.totalOrders}</td><td>${money(c.totalSpent)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Нет привязанных клиентских профилей</td></tr>'}
            </tbody>
          </table>
        </div>`;
    } else if (tab === 'warehouse') {
      bodyHtml = `
        <div class="banner banner-warn small mb-2"><strong>Фильтр не применяется:</strong> складской учёт и рецептуры не зависят от фильтров смен/цехов, пока таблицы склада не созданы.</div>
        <div class="an-empty-box">
          <strong>Склад и себестоимость — данных недостаточно</strong>
          ${esc(data.missingCapabilities?.warehouse || 'Нет таблиц ingredients / recipes / stockMovements.')}
        </div>`;
    } else if (tab === 'finance') {
      if (data.restrictedFinance) {
        bodyHtml = `<div class="an-empty-box"><strong>Доступ ограничен (finance.view)</strong>Финансовые разделы и кассовые смены видны только руководству и бухгалтерии.</div>`;
      } else {
        bodyHtml = `
          <div class="banner banner-warn small mb-2"><strong>Важно:</strong> ${esc(data.missingCapabilities?.netProfit || 'Валовая прибыль ≠ чистая прибыль.')}</div>
          <div class="ov-charts-grid">
            <div class="card">
              <h3 style="margin:0 0 8px">Способы оплаты</h3>
              ${(ch.payments || []).some((p) => p.value > 0) ? window.BMG_CHARTS.donut(ch.payments.map((p) => ({ label: p.label, value: p.value, key: p.key })), { currency: cur() }) : '<div class="an-empty-box"><strong>Нет оплат в периоде</strong></div>'}
            </div>
            <div class="card">
              <h3 style="margin:0 0 8px">Возвраты, комплименты, касса</h3>
              <div class="small" style="line-height:1.9">
                <div>Возвраты (чек текущего периода): <strong>${money(k.refundsCurrent)}</strong></div>
                <div>Возвраты (чек прошлых периодов): <strong>${money(k.refundsPrior)}</strong></div>
                <div>Комплименты (comp, не выручка): <strong>${money(k.compTotal)}</strong></div>
                <div>Чаевые / сервисный сбор (отдельно): <strong>${money(k.tips)} / ${money(k.serviceFee)}</strong></div>
                <div class="muted mt-1">${esc(data.missingCapabilities?.cashRegister || '')}</div>
              </div>
            </div>
          </div>`;
      }
    } else if (tab === 'reports') {
      bodyHtml = `
        <div class="card mb-2">
          <div class="row-between" style="flex-wrap:wrap;gap:8px">
            <div><h3 style="margin:0">Экспорт отчётов</h3><div class="small muted">Защищённый CSV (UTF-8 BOM, экранирование формул = + - @) и печать PDF.</div></div>
            <div class="row">
              <button class="btn btn-sm btn-primary" id="an-csv-safe">${ico('download')} Скачать CSV</button>
              <button class="btn btn-sm no-print" id="an-print-btn">Печать / PDF</button>
            </div>
          </div>
        </div>
        <div class="card table-scroll">
          <h3 style="margin:0 0 8px">Паспорта метрик</h3>
          <table class="data-table">
            <thead><tr><th>Метрика</th><th>Формула</th><th>Источник</th><th>Исключения</th></tr></thead>
            <tbody>
              ${Object.values(data.passports || {}).map((p) => `<tr><td><strong>${esc(p.name)}</strong></td><td class="small">${esc(p.formula)}</td><td class="small">${esc(p.source)}</td><td class="small muted">${esc(p.excludes || '—')}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    }

    main.innerHTML = filterBar + (data.demoRecordsCount > 0 ? `
      <div class="demo-banner">
        <span><strong>ДЕМО-ПРИМЕР (~30 дн.):</strong> ${data.demoRecordsCount} тестовых закрытых заказов с чеками, возвратами, скидками и сменами.</span>
        ${hasPerm('settings.manage') ? `<button class="btn btn-sm" id="an-clear-demo">Очистить демо-данные</button>` : ''}
      </div>` : (hasPerm('settings.manage') ? `
      <div class="demo-banner">
        <span>В аналитике только реальные записи.</span>
        <button class="btn btn-sm btn-primary" id="an-seed-demo">Загрузить пример (~30 дн.)</button>
      </div>` : '')) + bodyHtml;
    if (tab === 'staff') {
      await renderShiftsCalendar(main, { embedded: true });
    }

    main.querySelectorAll('[data-atab]').forEach((b) => { b.onclick = () => { state.analyticsTab = b.dataset.atab; renderAnalytics(main); }; });
    main.querySelectorAll('[data-ap]').forEach((b) => { b.onclick = () => { state.period = b.dataset.ap; renderAnalytics(main); }; });
    const shSel = main.querySelector('#an-shift'); if (shSel) shSel.onchange = (e) => { state.shiftFilter = e.target.value; renderAnalytics(main); };
    const stSel = main.querySelector('#an-staff'); if (stSel) stSel.onchange = (e) => { state.staffFilter = e.target.value; renderAnalytics(main); };
    const dpSel = main.querySelector('#an-dept'); if (dpSel) dpSel.onchange = (e) => { state.deptFilter = e.target.value; renderAnalytics(main); };
    const rsBtn = main.querySelector('#an-reset');
    if (rsBtn) rsBtn.onclick = () => { state.period = '7d'; state.deptFilter = 'all'; state.shiftFilter = 'all'; state.staffFilter = 'all'; state.customFrom = ''; state.customTo = ''; renderAnalytics(main); };
    const apCustom = main.querySelector('#an-apply-custom');
    if (apCustom) apCustom.onclick = () => { state.customFrom = main.querySelector('#an-from').value; state.customTo = main.querySelector('#an-to').value; renderAnalytics(main); };
    const csvBtn = main.querySelector('#an-csv-safe');
    if (csvBtn) csvBtn.onclick = downloadSafeCSV;
    const printBtn = main.querySelector('#an-print-btn');
    if (printBtn) printBtn.onclick = () => window.print();
    const anCD = main.querySelector('#an-clear-demo');
    if (anCD) anCD.onclick = async () => { if (!confirm('Удалить все демо-записи за 30 дней?')) return; await api('/api/crm/analytics/clear-demo', { method: 'POST' }); toast('Демо-данные очищены'); renderAnalytics(main); };
    const anSD = main.querySelector('#an-seed-demo');
    if (anSD) anSD.onclick = async () => { await api('/api/crm/analytics/seed-demo', { method: 'POST' }); toast('Загружен пример за 30 дней'); renderAnalytics(main); };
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
    main.innerHTML = `<div class="card"><div class="row-between"><div><h3>${out ? 'РЕЗЕРВНЫЙ РЕЖИМ АКТИВЕН' : 'Штатная работа'}</h3><div class="small muted">При сбое гости видят «Отправлено», флаги аллергии сохраняются.</div></div><button class="btn ${out ? 'btn-ok' : 'btn-danger'}" id="to">${out ? 'Восстановить' : 'Симулировать сбой'}</button></div><hr style="border:none;border-top:1px solid var(--border);margin:14px 0"><button class="btn btn-primary" id="rec">Зафиксировать сверку смены</button> <button class="btn no-print" id="out-print">Печать бланка</button></div>`;
    main.querySelector('#out-print').onclick = () => window.print();
    main.querySelector('#to').onclick = async () => { const r = await api('/api/crm/outage/toggle', { method: 'POST', body: JSON.stringify({ outageMode: !out }) }); state.settings.outageMode = r.outageMode; toast('Режим переключён'); renderShell(); };
    main.querySelector('#rec').onclick = async () => { await api('/api/crm/outage/reconcile', { method: 'POST', body: JSON.stringify({ closedVisitsCount: 0, tablesSynced: true, allergyFlagsChecked: true }) }); toast('Сверка записана в журнал'); };
  }

  async function renderRoles(main) {
    const [rData, sData] = await Promise.all([api('/api/crm/roles'), api('/api/crm/staff')]);
    main.innerHTML = `<div class="card mb-2 table-scroll"><table class="data-table"><thead><tr><th>Роль</th><th>Права</th></tr></thead><tbody>${(rData.roles || []).map((r) => `<tr><td><strong>${esc(r.name)}</strong></td><td>${r.permissions.length} / ${rData.allPermissions.length}</td></tr>`).join('')}</tbody></table></div><div class="card table-scroll"><table class="data-table"><thead><tr><th>Сотрудник</th><th>Роли</th><th>Статус</th><th></th></tr></thead><tbody>${(sData.staff || []).map((u) => `<tr><td><button type="button" class="btn btn-sm" style="border:none;background:transparent;padding:0;color:var(--accent);font-weight:700" data-open-prof="${u.id}">${esc(u.name)} ▸</button></td><td>${esc(u.roles.join(', '))}</td><td>${u.active ? '<span class="badge badge-ok">Активен</span>' : '<span class="badge badge-danger">Отключён</span>'}</td><td>${u.id !== state.staff.id ? `<button class="btn btn-sm btn-danger" data-ua="${u.id}|${!u.active}">${u.active ? 'Отключить' : 'Включить'}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
    main.querySelectorAll('[data-open-prof]').forEach((b) => { b.onclick = () => openStaffProfileModal(b.dataset.openProf); });
    main.querySelectorAll('[data-ua]').forEach((b) => { b.onclick = async () => { const [id, a] = b.dataset.ua.split('|'); await api(`/api/crm/staff/${id}/active`, { method: 'PATCH', body: JSON.stringify({ active: a === 'true' }) }); renderRoles(main); }; });
  }

  // Helper: resize uploaded profile image in browser (keeps payload tiny & fast on mobile)
  function resizeProfilePhoto(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith('image/')) return reject(new Error('Выберите изображение (JPG, PNG, WebP)'));
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Некорректный файл изображения'));
        img.onload = () => {
          const size = 256;
          const canvas = document.createElement('canvas');
          canvas.width = size; canvas.height = size;
          const ctx = canvas.getContext('2d');
          const minSide = Math.min(img.width, img.height);
          const sx = (img.width - minSide) / 2;
          const sy = (img.height - minSide) / 2;
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
          resolve(canvas.toDataURL('image/jpeg', 0.84));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function openStaffProfileModal(staffId) {
    try {
      const { profile: p } = await api(`/api/crm/staff/${staffId}/profile`);
      const initials = (p.firstName || p.name || '?').slice(0, 1).toUpperCase();
      const full = p.accessLevel === 'full';
      const ss = p.shiftStats;
      openModal(`
        <div class="prof-hero mb-2">
          <div class="prof-ava">${p.photo ? `<img src="${esc(p.photo)}" alt="">` : esc(initials)}</div>
          <div style="min-width:0;flex:1">
            <div class="row" style="gap:6px;flex-wrap:wrap">
              <span class="rank-badge">Уровень ${p.rankLevel}</span>
              ${p.onShiftNow ? '<span class="badge badge-ok"><i class="on-shift-dot"></i>В смене</span>' : ''}
              ${full ? '<span class="badge badge-accent">Полный доступ</span>' : '<span class="badge badge-neutral">Ограничено иерархией</span>'}
            </div>
            <h2 style="margin:6px 0 2px">${esc(p.name)}</h2>
            <div class="small muted">${esc((p.roleLabels || p.roles || []).join(', '))} · ${esc(p.department)}</div>
            ${p.hireDate ? `<div class="small muted">В команде с ${esc(p.hireDate)}</div>` : ''}
          </div>
        </div>

        ${full && ss ? `
          <div class="prof-counters">
            <div class="prof-stat"><small>Всего смен</small><strong>${ss.totalShifts}</strong></div>
            <div class="prof-stat"><small>За месяц</small><strong>${ss.shiftsThisMonth}</strong></div>
            <div class="prof-stat"><small>Часов (мес.)</small><strong>${ss.hoursThisMonth}</strong></div>
            <div class="prof-stat"><small>Опозданий</small><strong style="color:${ss.lateCount ? 'var(--warn)' : 'var(--ok)'}">${ss.lateCount}</strong></div>
            <div class="prof-stat"><small>Впереди</small><strong>${ss.upcomingPlanned}</strong></div>
          </div>
          <div class="kv-grid mb-2">
            <div class="kv"><small>Возраст</small><strong>${p.age ?? '—'}</strong></div>
            <div class="kv"><small>Телефон</small><strong>${esc(p.phone || '—')}</strong></div>
            <div class="kv"><small>Email</small><strong>${esc(p.email || '—')}</strong></div>
            <div class="kv"><small>Экстр. контакт</small><strong>${esc(p.emergencyContact || '—')}</strong></div>
          </div>
          ${p.bio ? `<div class="small mb-2" style="padding:10px;background:var(--surface-2);border-radius:10px">${esc(p.bio)}</div>` : ''}
          ${(ss.recentLogs || []).length ? `
            <div class="small muted mb-1">Последние смены:</div>
            <div class="table-scroll mb-2"><table class="data-table">
              <thead><tr><th>Дата</th><th>Вход</th><th>Выход</th><th>Часы</th></tr></thead>
              <tbody>${ss.recentLogs.map((l) => `<tr><td>${esc(l.businessDate)}</td><td>${new Date(l.clockIn).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</td><td>${l.clockOut ? new Date(l.clockOut).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : 'Активна'}</td><td>${l.durHours ?? '—'}</td></tr>`).join('')}</tbody>
            </table></div>` : ''}
        ` : `
          <div class="banner banner-info small">Личные контакты, возраст и подробная статистика смен скрыты согласно иерархии доступа. Вы видите базовую карточку коллеги.</div>
          <div class="prof-counters">
            <div class="prof-stat"><small>Всего смен</small><strong>${p.shiftsPreview?.totalShifts ?? 0}</strong></div>
            <div class="prof-stat"><small>За месяц</small><strong>${p.shiftsPreview?.shiftsThisMonth ?? 0}</strong></div>
          </div>
        `}
        <div class="row mt-2">
          ${p.isSelf ? `<button class="btn btn-primary" style="flex:1" id="mp-edit-self">Редактировать свой профиль</button>` : ''}
          <button class="btn" style="${p.isSelf ? '' : 'width:100%'}" id="mp-close">Закрыть</button>
        </div>
      `);
      document.getElementById('mp-close').onclick = closeModal;
      const esb = document.getElementById('mp-edit-self');
      if (esb) esb.onclick = () => { closeModal(); state.profileTab = 'me'; goSection('profile'); };
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // MY PROFILE (Self-editable for ANY role!) + HIERARCHY TEAM DIRECTORY
  async function renderProfile(main) {
    const [meRes, teamRes] = await Promise.all([api('/api/crm/me/profile'), api('/api/crm/staff/profiles')]);
    const p = meRes.profile;
    const ss = p.shiftStats || {};
    const team = teamRes.profiles || [];
    const initials = (p.firstName || p.name || '?').slice(0, 1).toUpperCase();
    let draftPhoto = p.photo || '';

    main.innerHTML = `
      <div class="row-between mb-2" style="flex-wrap:wrap;gap:8px">
        <div class="seg" id="prof-tabs">
          <button class="${state.profileTab === 'me' ? 'active' : ''}" data-ptab="me">${ico('user')} Мой профиль</button>
          <button class="${state.profileTab === 'team' ? 'active' : ''}" data-ptab="team">${ico('users')} Команда (${team.length})</button>
        </div>
        <span class="rank-badge">Уровень иерархии: ${p.rankLevel}</span>
      </div>

      ${state.profileTab === 'me' ? `
        <div class="card mb-2">
          <div class="prof-hero">
            <div class="prof-ava" id="pf-ava-preview">${draftPhoto ? `<img src="${esc(draftPhoto)}" alt="">` : esc(initials)}</div>
            <div style="flex:1;min-width:200px">
              <div class="row" style="gap:6px;flex-wrap:wrap">
                <strong style="font-size:20px">${esc(p.name)}</strong>
                ${ss.onShiftNow ? '<span class="badge badge-ok"><i class="on-shift-dot"></i>Сейчас в смене</span>' : '<span class="badge badge-neutral">Вне смены</span>'}
              </div>
              <div class="small muted mt-1">${esc((p.roleLabels || p.roles || []).join(', '))} · ${esc(p.department)}${p.hireDate ? ` · в команде с ${esc(p.hireDate)}` : ''}</div>
              <div class="row mt-2" style="gap:6px;flex-wrap:wrap">
                <label class="btn btn-sm btn-primary" style="cursor:pointer">
                  Загрузить фото
                  <input type="file" id="pf-photo-inp" accept="image/*" style="display:none">
                </label>
                ${draftPhoto ? `<button type="button" class="btn btn-sm" id="pf-photo-del">Убрать фото</button>` : ''}
              </div>
            </div>
          </div>
        </div>

        <div class="prof-counters">
          <div class="prof-stat"><small>Всего смен</small><strong>${ss.totalShifts ?? 0}</strong></div>
          <div class="prof-stat"><small>Смен за месяц</small><strong>${ss.shiftsThisMonth ?? 0}</strong></div>
          <div class="prof-stat"><small>Часов (мес.)</small><strong>${ss.hoursThisMonth ?? 0}</strong></div>
          <div class="prof-stat"><small>Всего часов</small><strong>${ss.totalHours ?? 0}</strong></div>
          <div class="prof-stat"><small>Опозданий</small><strong style="color:${ss.lateCount ? 'var(--warn)' : 'var(--ok)'}">${ss.lateCount ?? 0}</strong></div>
          <div class="prof-stat"><small>Впереди по графику</small><strong>${ss.upcomingPlanned ?? 0}</strong></div>
        </div>

        <div class="ov-charts-grid">
          <div class="card">
            <h3 style="margin:0 0 10px">Редактировать личные данные</h3>
            <p class="small muted" style="margin:0 0 10px">Доступно любой позиции. Должность и права меняет только владелец.</p>
            <div class="grid-2">
              <div class="field"><label>Имя</label><input id="pf-fn" class="input" value="${esc(p.firstName || '')}"></div>
              <div class="field"><label>Фамилия</label><input id="pf-ln" class="input" value="${esc(p.lastName || '')}"></div>
              <div class="field"><label>Возраст</label><input id="pf-age" type="number" min="16" max="90" class="input" value="${p.age ?? ''}" placeholder="Например, 25"></div>
              <div class="field"><label>Телефон</label><input id="pf-ph" class="input" value="${esc(p.phone || '')}" placeholder="+994 50 ..."></div>
              <div class="field"><label>Email</label><input id="pf-em" type="email" class="input" value="${esc(p.email || '')}"></div>
              <div class="field"><label>Экстренный контакт</label><input id="pf-ec" class="input" value="${esc(p.emergencyContact || '')}"></div>
            </div>
            <div class="field"><label>О себе / специализация</label><textarea id="pf-bio" class="input" placeholder="Коротко о себе...">${esc(p.bio || '')}</textarea></div>
            <button type="button" class="btn btn-primary" style="width:100%" id="pf-save">Сохранить профиль</button>
          </div>

          <div class="card">
            <div class="row-between mb-2">
              <h3 style="margin:0">История последних смен</h3>
              ${ss.demoShiftsCount ? `<span class="badge badge-neutral">включая ${ss.demoShiftsCount} демо</span>` : ''}
            </div>
            <div class="table-scroll">
              <table class="data-table">
                <thead><tr><th>Дата</th><th>Вход</th><th>Выход</th><th>Часы</th></tr></thead>
                <tbody>
                  ${(ss.recentLogs || []).map((l) => `<tr><td>${esc(l.businessDate)}</td><td>${new Date(l.clockIn).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</td><td>${l.clockOut ? new Date(l.clockOut).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '<span class="badge badge-ok">Активна</span>'}</td><td>${l.durHours ?? '—'}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Смен пока нет</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ` : `
        <div class="banner banner-info small mb-2">${ico('shield')} Просмотр данных команды зависит от вашей позиции в иерархии (ваш уровень: <strong>${teamRes.viewerLevel}</strong>). Полные карточки видят руководители, остальные — базовую визитку и счётчик смен.</div>
        <div class="team-grid">
          ${team.map((u) => {
            const uInit = (u.firstName || u.name || '?').slice(0, 1).toUpperCase();
            return `
              <button type="button" class="team-card" data-open-prof="${u.id}">
                <div class="prof-ava prof-ava-sm">${u.photo ? `<img src="${esc(u.photo)}" alt="">` : esc(uInit)}</div>
                <div style="min-width:0;flex:1">
                  <div class="row-between" style="gap:4px">
                    <strong style="font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(u.name)}</strong>
                    <span class="rank-badge">${u.rankLevel}</span>
                  </div>
                  <div class="small muted">${esc((u.roleLabels || u.roles || []).join(', '))}</div>
                  <div class="small mt-1" style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                    <span>${u.onShiftNow ? '<i class="on-shift-dot"></i>В смене' : `Смен: ${u.shiftsPreview?.totalShifts ?? 0}`}</span>
                    <span class="muted">${u.accessLevel === 'full' ? 'Полный' : 'Базовый'}</span>
                  </div>
                </div>
              </button>`;
          }).join('')}
        </div>
      `}
    `;

    main.querySelectorAll('[data-ptab]').forEach((b) => { b.onclick = () => { state.profileTab = b.dataset.ptab; renderProfile(main); }; });
    main.querySelectorAll('[data-open-prof]').forEach((b) => { b.onclick = () => openStaffProfileModal(b.dataset.openProf); });

    const photoInp = main.querySelector('#pf-photo-inp');
    if (photoInp) photoInp.onchange = async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        draftPhoto = await resizeProfilePhoto(f);
        const prev = main.querySelector('#pf-ava-preview');
        if (prev) prev.innerHTML = `<img src="${draftPhoto}" alt="">`;
        toast('Фото подготовлено — нажмите «Сохранить профиль»');
      } catch (err) { toast(err.message, 'error'); }
    };
    const photoDel = main.querySelector('#pf-photo-del');
    if (photoDel) photoDel.onclick = () => {
      draftPhoto = '';
      const prev = main.querySelector('#pf-ava-preview');
      if (prev) prev.textContent = initials;
      toast('Фото будет удалено после сохранения');
    };
    const saveBtn = main.querySelector('#pf-save');
    if (saveBtn) saveBtn.onclick = async () => {
      try {
        const res = await api('/api/crm/me/profile', {
          method: 'PATCH',
          body: JSON.stringify({
            firstName: main.querySelector('#pf-fn').value,
            lastName: main.querySelector('#pf-ln').value,
            age: main.querySelector('#pf-age').value,
            phone: main.querySelector('#pf-ph').value,
            email: main.querySelector('#pf-em').value,
            emergencyContact: main.querySelector('#pf-ec').value,
            bio: main.querySelector('#pf-bio').value,
            photo: draftPhoto,
          }),
        });
        state.staff = res.staff;
        toast('Профиль сохранён');
        renderShell();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  async function renderSettings(main) {
    const [data, aiCfg] = await Promise.all([api('/api/crm/settings'), api('/api/crm/ai/config')]);
    const s = data.settings;
    main.innerHTML = `<div class="grid-2">
      <div class="card">
        <h3>Настройки заведения</h3>
        <div class="grid-2">
          <div class="field"><label>Язык</label><select id="st-l" class="input"><option value="ru" ${s.language === 'ru' ? 'selected' : ''}>RU</option><option value="az" ${s.language === 'az' ? 'selected' : ''}>AZ</option><option value="en" ${s.language === 'en' ? 'selected' : ''}>EN</option></select></div>
          <div class="field"><label>Валюта</label><input id="st-c" class="input" value="${esc(s.currency)}"></div>
          <div class="field"><label>Удержание (мин)</label><input id="st-h" type="number" class="input" value="${s.holdMinutes}"></div>
          <div class="field"><label>Опоздание (мин)</label><input id="st-g" type="number" class="input" value="${s.gracePeriodMinutes}"></div>
        </div>
        <label class="row small mt-1"><input type="checkbox" id="st-ai" ${s.aiEnabled ? 'checked' : ''}> ИИ-помощник</label>
        <button class="btn btn-primary mt-2" id="st-save">Сохранить</button>
      </div>
      <div class="card">
        <h3 style="display:flex;align-items:center;gap:8px">${ico('bot')} BMG AI (единый ключ)</h3>
        <p class="small muted">Вставьте один API-ключ — ИИ заработает в чате у всех сотрудников с отдельными изолированными сеансами.</p>
        <div class="banner ${aiCfg.configured ? 'banner-ok' : 'banner-info'} small mb-2">
          ${aiCfg.configured ? `Подключено: <strong>${esc(aiCfg.detectedProvider)}</strong> (${esc(aiCfg.effectiveModel)})${aiCfg.keyHint ? ` · ${esc(aiCfg.keyHint)}` : ''}` : 'API-ключ не указан'}
        </div>
        <button class="btn btn-primary" id="st-ai-cfg">${ico('key')} Настроить API-ключ AI</button>
        <hr style="border:none;border-top:1px solid var(--border);margin:14px 0">
        <h3>Касса (заменяемый слой)</h3>
        <div class="small muted">${esc(data.posAdapter)}</div>
        <button class="btn mt-2" id="pos-s">Синхронизировать</button>
      </div>
    </div>`;
    main.querySelector('#st-save').onclick = async () => { const r = await api('/api/crm/settings', { method: 'PATCH', body: JSON.stringify({ language: document.getElementById('st-l').value, currency: document.getElementById('st-c').value, holdMinutes: Number(document.getElementById('st-h').value), gracePeriodMinutes: Number(document.getElementById('st-g').value), aiEnabled: document.getElementById('st-ai').checked }) }); state.settings = r.settings; toast('Сохранено'); };
    main.querySelector('#st-ai-cfg').onclick = () => openAiKeyModal(() => renderSettings(main));
    main.querySelector('#pos-s').onclick = async () => { await api('/api/crm/pos/sync', { method: 'POST' }); toast('Касса синхронизирована'); };
  }

  async function renderAudit(main) {
    const data = await api('/api/crm/audit');
    main.innerHTML = `<div class="card table-scroll"><table class="data-table"><thead><tr><th>Время</th><th>Событие</th><th>Кто</th><th>Причина</th></tr></thead><tbody>${(data.audit || []).map((e) => `<tr><td class="small">${new Date(e.createdAt).toLocaleString('ru-RU')}</td><td><code>${esc(e.action)}</code></td><td>${esc(e.actor)}</td><td class="small">${esc(e.reason || '')}</td></tr>`).join('')}</tbody></table></div>`;
  }

  init();
})();
