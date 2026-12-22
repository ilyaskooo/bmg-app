(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ico = (name, cls = 'ico') => (window.bmgIcon ? window.bmgIcon(name, cls) : '');

  const state = {
    token: localStorage.getItem('bmg_guest_token') || '',
    guest: null,
    venue: { name: 'Be My Guest', subtitle: 'Premium Lounge', phone: '+994 12 555 00 88' },
    config: null,
    allergens: [],
    quickTags: {},
    hookahFlavors: [],
    hookahStrengths: [],
    categories: [],
    menu: [],
    recommendations: { active: false, items: [] },
    heroSlides: [],
    heroIdx: 0,
    heroTimer: null,
    popularItems: [],
    lang: localStorage.getItem('bmg_lang') || 'ru',
    tab: 'home', // home | menu | booking | cart | chat | history | reviews | account
    selectedCat: 'all',
    search: '',
    cart: [],
    age18Confirmed: localStorage.getItem('bmg_age18') === '1',
    holderToken: localStorage.getItem('bmg_hold_tok') || ('ht-' + Math.random().toString(36).slice(2, 12)),
    chatThreadId: localStorage.getItem('bmg_guest_thread') || '',
    chatMessages: [],
    bookingForm: {
      date: new Date().toISOString().slice(0, 10),
      time: '19:30',
      guestsCount: 2,
      gracePeriodMinutes: 15,
      tableId: null,
      tableNumber: null,
      guestName: '',
      phone: '',
      smsCode: '',
      phoneVerified: false,
      notes: '',
      attachCart: false,
      holdExpiresAt: null,
    },
    tables: [],
    myBookings: [],
    history: { visits: [], orders: [], requests: [] },
    publicReviews: { averages: {}, count: 0, reviews: [] },
    lastBookingResult: null,
    lastOrderResult: null,
    sse: null,
  };
  localStorage.setItem('bmg_hold_tok', state.holderToken);

  const t = (key, vars) => {
    let str = (window.BMG_I18N[state.lang]?.[key]) || window.BMG_I18N.ru[key] || key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) str = str.replaceAll(`{${k}}`, String(v));
    }
    return str;
  };
  const catName = (catId, fallback) => window.BMG_CAT_I18N?.[state.lang]?.[catId] || fallback || '';
  const heroLoc = (sl) => {
    const ov = window.BMG_HERO_I18N?.[sl.id]?.[state.lang];
    return ov ? { ...sl, ...ov } : sl;
  };
  const cur = () => state.config?.currency || '₼';
  const money = (v) => `${Number(v || 0).toFixed(2).replace('.', ',')} ${cur()}`;
  const allergenLabel = (id) => {
    const a = state.allergens.find((x) => x.id === id);
    return a ? (a.labels[state.lang] || a.labels.ru || id) : id;
  };
  const deptLabel = (d) => ({ kitchen: t('deptKitchen'), bar: t('deptBar'), hookah: t('deptHookah'), service: t('deptService') }[d] || d);
  const reqStatusLabel = (s) => ({ sent: t('reqSent'), received: t('reqReceived'), read: t('reqRead'), confirmed: t('reqConfirmed'), staff_will_contact: t('reqContact') }[s] || s);
  const bStatusLabel = (s) => ({
    new: t('stNew'), confirmed: t('stConfirmed'), arrived: t('stArrived'),
    completed: t('stCompleted'), cancelled_guest: t('stCancelledGuest'),
    cancelled_venue: t('stCancelledVenue'), no_show: t('stNoShow'),
  }[s] || s);
  const fmtDate = (iso) => new Date(iso).toLocaleDateString(t('locale'));
  const fmtTime = (iso) => new Date(iso).toLocaleTimeString(t('locale'), { hour: '2-digit', minute: '2-digit' });

  function applyLangMeta() {
    document.documentElement.lang = state.lang;
    document.title = t('pageTitle');
    const crmLink = document.getElementById('crm-link');
    if (crmLink) crmLink.textContent = t('crmBtn');
    const langSel = document.getElementById('lang-select');
    if (langSel) langSel.value = state.lang;
  }

  function toast(msg, kind = 'ok') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    document.getElementById('toast-stack').appendChild(el);
    setTimeout(() => el.remove(), 3600);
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

  function connectSSE() {
    if (state.sse) { state.sse.close(); state.sse = null; }
    if (state.token) document.cookie = `bmg_token=${encodeURIComponent(state.token)}; path=/; SameSite=Lax`;
    try {
      const es = new EventSource('/api/guest/events');
      state.sse = es;
      es.addEventListener('menu_updated', async () => {
        const m = await api('/api/guest/menu');
        state.menu = m.items || state.menu;
        state.recommendations = m.recommendations || state.recommendations;
        if (state.tab === 'menu' || state.tab === 'home') renderView();
      });
      es.addEventListener('hero_updated', (e) => {
        const d = JSON.parse(e.data || '{}');
        if (Array.isArray(d.slides)) { state.heroSlides = d.slides; state.heroIdx = 0; if (state.tab === 'home') renderView(); }
      });
      es.addEventListener('recommendations_updated', async () => {
        const b = await api('/api/guest/bootstrap');
        state.recommendations = b.recommendations || state.recommendations;
        if (state.tab === 'home' || state.tab === 'menu') renderView();
      });
      es.addEventListener('chat_reply', async () => {
        toast(t('chatNewReply'));
        await loadChat();
        if (state.tab === 'chat') renderView();
      });
    } catch { /* ignore */ }
  }

  async function loadChat() {
    const qs = state.chatThreadId ? `?threadId=${encodeURIComponent(state.chatThreadId)}` : '';
    const r = await api(`/api/guest/chat${qs}`);
    if (r.thread) {
      state.chatThreadId = r.thread.id;
      localStorage.setItem('bmg_guest_thread', r.thread.id);
      state.chatMessages = r.thread.messages || [];
    } else {
      state.chatMessages = [];
    }
  }

  async function bootstrap() {
    applyLangMeta();
    const data = await api('/api/guest/bootstrap');
    state.venue = data.venue || state.venue;
    state.config = data.config;
    state.allergens = data.allergens || [];
    state.quickTags = data.quickTags || {};
    state.hookahFlavors = data.hookahFlavors || [];
    state.hookahStrengths = data.hookahStrengths || [];
    state.categories = data.categories || [];
    state.recommendations = data.recommendations || { active: false, items: [] };
    state.heroSlides = data.heroSlides || [];
    state.popularItems = data.popularItems || [];
    state.guest = data.guest;
    if (state.guest?.ageConfirmed18) state.age18Confirmed = true;
    document.getElementById('venue-name').textContent = state.venue.name;
    document.getElementById('venue-sub').textContent = state.venue.subtitle;

    const menuData = await api('/api/guest/menu');
    state.menu = menuData.items || [];
    state.recommendations = menuData.recommendations || state.recommendations;
    startHeroRotation();
    connectSSE();
    renderChrome();
    renderView();
  }

  function startHeroRotation() {
    if (state.heroTimer) clearInterval(state.heroTimer);
    state.heroTimer = setInterval(() => {
      if (state.tab !== 'home' || state.heroSlides.length < 2) return;
      state.heroIdx = (state.heroIdx + 1) % state.heroSlides.length;
      renderView();
    }, 5500);
  }

  function renderChrome() {
    applyLangMeta();
    const out = document.getElementById('outage-banner');
    if (state.config?.outageMode) {
      out.style.display = 'flex';
      out.innerHTML = `<span>${esc(t('outageBanner'))}</span>`;
    } else out.style.display = 'none';

    document.getElementById('allergy-banner').innerHTML = `<span style="display:flex;align-items:flex-start;gap:7px">${ico('alert')} <span>${esc(t('allergyBanner'))}</span></span>`;

    const cartCount = state.cart.reduce((s, c) => s + c.qty, 0);
    const tabs = [
      ['home', t('tabHome')],
      ['menu', t('tabMenu')],
      ['booking', t('tabBookingFull')],
      ['cart', `${t('tabCart')}${cartCount ? ` (${cartCount})` : ''}`],
      ['chat', t('tabChat')],
      ['history', t('tabHistory')],
      ['reviews', t('tabReviews')],
      ['account', state.guest ? state.guest.name : t('tabAccount')],
    ];
    const nav = document.getElementById('guest-nav');
    nav.innerHTML = tabs.map(([id, label]) => `<button class="tab-btn ${state.tab === id ? 'active' : ''}" data-tab="${id}">${esc(label)}</button>`).join('');
    nav.querySelectorAll('button').forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });

    const bnav = document.getElementById('guest-bottom-nav');
    bnav.innerHTML = [
      ['home', t('tabHome'), 'home'],
      ['menu', t('tabMenu'), 'menu'],
      ['booking', t('tabBooking'), 'bookings'],
      ['chat', t('tabChat'), 'chat'],
    ].map(([id, lbl, ic]) => `<button class="bnav ${state.tab === id ? 'active' : ''}" data-btab="${id}">${ico(ic)}<span>${esc(lbl)}</span></button>`).join('')
      + `<button class="bnav" id="g-more">${ico('more')}<span>${esc(t('tabMore'))}</span></button>`;
    bnav.querySelectorAll('[data-btab]').forEach((b) => { b.onclick = () => switchTab(b.dataset.btab); });
    document.getElementById('g-more').onclick = () => {
      openModal(`
        <h2>${esc(t('moreSections'))}</h2>
        <div class="more-sheet-grid mt-2">
          <button class="more-tile" data-gm="cart">${ico('cart', 'ico ico-lg')}<span>${esc(t('tabCart'))}${cartCount ? ` (${cartCount})` : ''}</span></button>
          <button class="more-tile" data-gm="history">${ico('history', 'ico ico-lg')}<span>${esc(t('tabHistoryShort'))}</span></button>
          <button class="more-tile" data-gm="reviews">${ico('star', 'ico ico-lg')}<span>${esc(t('tabReviews'))}</span></button>
          <button class="more-tile" data-gm="account">${ico('user', 'ico ico-lg')}<span>${esc(t('tabAccount'))}</span></button>
        </div>
        <button class="btn mt-3" style="width:100%" id="gm-c">${esc(t('close'))}</button>
      `);
      document.getElementById('gm-c').onclick = closeModal;
      document.querySelectorAll('[data-gm]').forEach((b) => { b.onclick = () => { closeModal(); switchTab(b.dataset.gm); }; });
    };

    const fab = document.getElementById('cart-fab');
    if (cartCount > 0 && state.tab !== 'cart') {
      const sum = state.cart.reduce((s, c) => s + c.price * c.qty, 0);
      fab.style.display = 'inline-flex';
      fab.innerHTML = `${ico('cart')} ${cartCount} · ${money(sum)}`;
      fab.onclick = () => switchTab('cart');
    } else fab.style.display = 'none';
  }

  async function switchTab(tab) {
    state.tab = tab;
    if (tab === 'booking') {
      await loadTables();
      if (state.guest) state.myBookings = (await api('/api/guest/bookings')).bookings || [];
    }
    if (tab === 'history' && state.guest) state.history = await api('/api/guest/history');
    if (tab === 'reviews') state.publicReviews = await api('/api/guest/reviews/public');
    if (tab === 'chat') await loadChat();
    window.scrollTo({ top: 0, behavior: 'instant' });
    renderChrome();
    renderView();
  }

  async function loadTables() {
    const f = state.bookingForm;
    const qs = new URLSearchParams({ date: f.date, time: f.time, duration: String(state.config?.slotDurationMinutes || 120), holderToken: state.holderToken });
    state.tables = (await api(`/api/guest/tables?${qs}`)).tables || [];
  }

  function renderView() {
    const root = document.getElementById('guest-view');
    if (state.tab === 'home') return renderHome(root);
    if (state.tab === 'menu') return renderMenu(root);
    if (state.tab === 'booking') return renderBooking(root);
    if (state.tab === 'cart') return renderCart(root);
    if (state.tab === 'chat') return renderGuestChat(root);
    if (state.tab === 'history') return renderHistory(root);
    if (state.tab === 'reviews') return renderPublicReviews(root);
    if (state.tab === 'account') return renderAccount(root);
  }

  function renderHome(root) {
    const slides = state.heroSlides.length
      ? state.heroSlides.map(heroLoc)
      : [{ badge: t('heroFallbackBadge'), title: t('heroFallbackTitle'), subtitle: t('heroFallbackSub'), ctaText: t('heroOpenMenu'), ctaTarget: 'menu', image: '' }];
    const sl = slides[state.heroIdx % slides.length];
    const rec = state.recommendations;
    root.innerHTML = `
      <div class="hero-carousel">
        ${sl.image ? `<img class="hero-slide-bg" src="${esc(sl.image)}" alt="${esc(sl.title)}">` : ''}
        <div class="hero-slide-content">
          <span class="badge badge-accent" style="width:fit-content">${esc(sl.badge)}</span>
          <h2>${esc(sl.title)}</h2>
          <p style="margin:0;color:rgba(245,241,232,0.88);font-size:13.5px">${esc(sl.subtitle)}</p>
          <div class="row mt-1">
            <button class="btn btn-primary" id="hero-cta">${esc(sl.ctaText || t('heroOpenMenu'))}</button>
            <button class="btn" id="hero-book">${esc(t('heroBookTable'))}</button>
          </div>
        </div>
        ${slides.length > 1 ? `<div class="hero-dots">${slides.map((_, i) => `<button class="hero-dot ${i === state.heroIdx ? 'active' : ''}" data-hi="${i}" aria-label="Slide ${i + 1}"></button>`).join('')}</div>` : ''}
      </div>

      <div class="grid-3 quick-actions-grid mb-2">
        <button class="card" style="text-align:left;cursor:pointer;display:flex;align-items:center;gap:12px" id="qa-menu">
          <div class="ava" style="background:var(--accent-soft);color:var(--accent)">${ico('menu')}</div>
          <div><strong>${esc(t('qaMenuTitle'))}</strong><div class="small muted">${esc(t('qaMenuSub', { n: state.menu.length }))}</div></div>
        </button>
        <button class="card" style="text-align:left;cursor:pointer;display:flex;align-items:center;gap:12px" id="qa-book">
          <div class="ava" style="background:var(--ok-bg);color:var(--ok)">${ico('bookings')}</div>
          <div><strong>${esc(t('qaBookTitle'))}</strong><div class="small muted">${esc(t('qaBookSub'))}</div></div>
        </button>
        <button class="card" style="text-align:left;cursor:pointer;display:flex;align-items:center;gap:12px" id="qa-chat">
          <div class="ava" style="background:var(--info-bg);color:var(--info)">${ico('chat')}</div>
          <div><strong>${esc(t('qaChatTitle'))}</strong><div class="small muted">${esc(t('qaChatSub'))}</div></div>
        </button>
      </div>

      ${rec?.active && rec.items?.length ? `
        <div class="card mb-2">
          <div class="row-between mb-2">
            <div><h2 style="color:var(--accent);font-size:18px;margin-bottom:2px">${esc(t('recommendationsTitle'))}</h2><div class="small muted">${esc(t('recommendationsSub'))}</div></div>
            <span class="badge badge-accent">${esc(t('validDays'))}</span>
          </div>
          <div class="grid-4">
            ${rec.items.map((it) => `
              <div class="menu-card ${it.unavailable ? 'stoplist' : ''}">
                ${it.image ? `<img class="menu-img" style="aspect-ratio:4/3" src="${esc(it.image)}" alt="${esc(it.name)}" loading="lazy" onerror="this.style.display='none'">` : ''}
                <div class="menu-title">${esc(it.name)}</div>
                <div class="row-between" style="margin-top:auto">
                  <span class="menu-price">${money(it.price)}</span>
                  ${it.unavailable ? `<span class="badge badge-danger">${esc(t('unavailableShort'))}</span>` : `<button class="btn btn-sm btn-primary" data-add="${it.id}">${esc(t('addToCart'))}</button>`}
                </div>
              </div>`).join('')}
          </div>
        </div>` : ''}

      ${state.popularItems.length ? `
        <div class="card">
          <h2 style="color:var(--accent);font-size:18px;margin-bottom:10px">${esc(t('popularTitle'))}</h2>
          <div class="grid-cards">
            ${state.popularItems.map((m) => `
              <div class="menu-card">
                ${m.image ? `<img class="menu-img" src="${esc(m.image)}" alt="${esc(m.name)}" loading="lazy" onerror="this.style.display='none'">` : `<div class="menu-img">${esc(catName(m.categoryId, m.categoryName))}</div>`}
                <div class="menu-title">${esc(m.name)}</div>
                <div class="row-between" style="margin-top:auto">
                  <span class="menu-price">${money(m.price)}</span>
                  <button class="btn btn-sm btn-primary" data-add="${m.id}">${esc(t('addToCart'))}</button>
                </div>
              </div>`).join('')}
          </div>
        </div>` : ''}`;

    root.querySelector('#hero-cta').onclick = () => switchTab(sl.ctaTarget || 'menu');
    root.querySelector('#hero-book').onclick = () => switchTab('booking');
    root.querySelector('#qa-menu').onclick = () => switchTab('menu');
    root.querySelector('#qa-book').onclick = () => switchTab('booking');
    root.querySelector('#qa-chat').onclick = () => switchTab('chat');
    root.querySelectorAll('[data-hi]').forEach((b) => { b.onclick = () => { state.heroIdx = Number(b.dataset.hi); renderHome(root); }; });
    root.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => addToCart(b.dataset.add); });
  }

  function renderMenu(root) {
    const q = state.search.toLowerCase();
    const filtered = state.menu.filter((m) =>
      (state.selectedCat === 'all' || m.categoryId === state.selectedCat) &&
      (!q || m.name.toLowerCase().includes(q) || catName(m.categoryId, m.categoryName).toLowerCase().includes(q))
    );
    root.innerHTML = `
      <div class="card">
        <div class="row-between mb-2">
          <input id="menu-search" class="input" style="flex:1 1 200px" placeholder="${esc(t('searchPlaceholder'))}" value="${esc(state.search)}">
          <div class="row small muted">
            <span>${esc(t('shownCount', { a: filtered.length, b: state.menu.length }))}</span>
            ${state.age18Confirmed ? `<span class="badge badge-ok">${esc(t('age18Confirmed'))}</span>` : `<button class="btn btn-sm" id="btn-age18">${esc(t('confirmAge18Btn'))}</button>`}
          </div>
        </div>
        <div class="chips mb-2" id="cat-chips">
          <button class="chip ${state.selectedCat === 'all' ? 'active' : ''}" data-cat="all">${esc(t('allCategories'))}</button>
          ${state.categories.map((c) => `<button class="chip ${state.selectedCat === c.id ? 'active' : ''}" data-cat="${c.id}">${esc(catName(c.id, c.name))}</button>`).join('')}
        </div>
        <div class="grid-cards">
          ${filtered.map((m) => `
            <div class="menu-card ${m.stopList ? 'stoplist' : ''}">
              ${m.image ? `<img class="menu-img" loading="lazy" src="${esc(m.image)}" alt="${esc(m.name)}" onerror="this.outerHTML='<div class=\\'menu-img\\'>${esc(catName(m.categoryId, m.categoryName))}</div>'">` : `<div class="menu-img">${esc(catName(m.categoryId, m.categoryName))}</div>`}
              <div class="menu-meta">
                <span class="badge badge-neutral">${esc(deptLabel(m.department))}</span>
                ${m.ageRestricted ? `<span class="badge badge-warn">18+</span>` : ''}
                ${m.stopList ? `<span class="badge badge-danger">${esc(t('stopListLabel'))}</span>` : ''}
              </div>
              <div class="menu-title">${esc(m.name)}</div>
              <div class="small muted">${m.allergensVerified ? (m.allergens?.length ? `${esc(t('allergenLabel'))}: ${m.allergens.map(allergenLabel).join(', ')}` : `✓ ${esc(t('allergenVerifiedClean'))}`) : `<span style="color:var(--warn)">${esc(t('allergenMissing'))}</span>`}</div>
              <div class="row-between" style="margin-top:auto">
                <span class="menu-price">${money(m.price)}</span>
                <div class="row" style="gap:4px">
                  <button class="btn btn-sm" data-info="${m.id}" aria-label="?">?</button>
                  <button class="btn btn-sm btn-primary" data-add="${m.id}" ${m.stopList ? 'disabled' : ''}>${esc(t('addToCart'))}</button>
                </div>
              </div>
            </div>`).join('')}
        </div>
      </div>`;
    root.querySelector('#menu-search').oninput = (e) => {
      state.search = e.target.value;
      const pos = e.target.selectionStart;
      renderMenu(root);
      const n = root.querySelector('#menu-search'); n.focus(); n.setSelectionRange(pos, pos);
    };
    const ageBtn = root.querySelector('#btn-age18'); if (ageBtn) ageBtn.onclick = confirmAge18;
    root.querySelectorAll('#cat-chips button').forEach((b) => { b.onclick = () => { state.selectedCat = b.dataset.cat; renderMenu(root); }; });
    root.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => addToCart(b.dataset.add); });
    root.querySelectorAll('[data-info]').forEach((b) => { b.onclick = () => openItemModal(b.dataset.info); });
  }

  function confirmAge18() {
    openModal(`<h2>${esc(t('age18ModalTitle'))}</h2><p class="muted small">${esc(t('age18ModalText'))}</p><div class="row mt-2"><button class="btn btn-primary" style="flex:1" id="do-age18">${esc(t('age18ModalYes'))}</button><button class="btn" id="c-age18">${esc(t('cancel'))}</button></div>`);
    document.getElementById('c-age18').onclick = closeModal;
    document.getElementById('do-age18').onclick = async () => {
      state.age18Confirmed = true; localStorage.setItem('bmg_age18', '1');
      if (state.guest) await api('/api/guest/profile', { method: 'PATCH', body: JSON.stringify({ ageConfirmed18: true }) }).catch(() => {});
      closeModal(); toast(t('age18Confirmed')); renderView();
    };
  }

  function addToCart(menuId) {
    const m = state.menu.find((x) => x.id === menuId);
    if (!m || m.stopList) return toast(t('cartStopWarn'), 'warn');
    if (m.ageRestricted && !state.age18Confirmed) { toast(t('cartAgeWarn'), 'warn'); return confirmAge18(); }
    const ex = state.cart.find((c) => c.menuId === menuId && !c.comment && !(c.tags?.length) && !c.allergy);
    if (ex) ex.qty += 1;
    else state.cart.push({ localId: Math.random().toString(36).slice(2, 9), menuId: m.id, name: m.name, department: m.department, price: m.price, qty: 1, comment: '', tags: [], allergy: null, hookah: m.department === 'hookah' ? { flavor: state.hookahFlavors[0], strength: state.hookahStrengths[1] || 'Средний (5/10)', serveTime: '' } : null });
    toast(t('cartAdded', { name: m.name })); renderChrome();
  }

  async function openItemModal(menuId) {
    const m = state.menu.find((x) => x.id === menuId);
    if (!m) return;
    openModal(`
      <div class="row-between"><h2>${esc(m.name)}</h2><button class="btn btn-sm" id="mc">✕</button></div>
      <div class="row mt-1 mb-2"><span class="badge badge-neutral">${esc(catName(m.categoryId, m.categoryName))}</span><span class="badge badge-accent">${money(m.price)}</span></div>
      ${m.image ? `<img src="${esc(m.image)}" alt="${esc(m.name)}" style="width:100%;max-height:200px;object-fit:cover;border-radius:10px;margin-bottom:10px">` : ''}
      <div class="card" style="padding:10px;margin-bottom:10px"><div class="small muted">${esc(t('allergenLabel'))}:</div><div>${m.allergensVerified ? (m.allergens?.length ? m.allergens.map(allergenLabel).join(', ') : esc(t('allergenVerifiedNone'))) : `<strong style="color:var(--warn)">${esc(t('allergenMissing'))}</strong>`}</div></div>
      <div id="pair-box" class="small muted">${esc(t('pairingsLoading'))}</div>
      <button class="btn btn-primary mt-2" style="width:100%" id="ma" ${m.stopList ? 'disabled' : ''}>${esc(t('addToCart'))}</button>
    `);
    document.getElementById('mc').onclick = closeModal;
    document.getElementById('ma').onclick = () => { addToCart(m.id); closeModal(); };
    try {
      const p = await api('/api/guest/pairings', { method: 'POST', body: JSON.stringify({ menuId: m.id, age18Confirmed: state.age18Confirmed }) });
      const box = document.getElementById('pair-box');
      if (box && p.items?.length) {
        box.innerHTML = `<div class="card" style="padding:10px"><strong>${esc(t('pairingsTitle'))}</strong><div class="row mt-1">${p.items.map((x) => `<button class="btn btn-sm" data-pa="${x.id}">${esc(x.name)} · ${money(x.price)}</button>`).join('')}</div></div>`;
        box.querySelectorAll('[data-pa]').forEach((b) => { b.onclick = () => addToCart(b.dataset.pa); });
      } else if (box) box.innerHTML = '';
    } catch { /* ignore */ }
  }

  function renderGuestChat(root) {
    root.innerHTML = `
      <div class="chat-pane" style="max-width:780px;margin:0 auto">
        <div class="chat-pane-head">
          <div><strong>${esc(t('chatHeaderTitle', { venue: state.venue.name }))}</strong><div class="small muted">${esc(t('chatHeaderSub', { phone: state.venue.phone || '' }))}</div></div>
          <span class="badge badge-ok">${esc(t('chatOnline'))}</span>
        </div>
        <div class="chat-messages" id="gc-msgs">
          ${state.chatMessages.map((m) => `
            <div class="bubble ${m.sender === 'guest' ? 'mine' : ''}">
              <div class="bubble-meta">${esc(m.senderName)} · ${fmtTime(m.at)}</div>
              <div>${esc(m.text)}</div>
            </div>`).join('') || `<div class="muted small" style="margin:auto;text-align:center">${esc(t('chatEmpty'))}</div>`}
        </div>
        <form class="chat-composer" id="gc-form">
          <input id="gc-inp" class="input" placeholder="${esc(t('chatPlaceholder'))}" autocomplete="off">
          <button class="btn btn-primary" type="submit" aria-label="Send">${ico('send')}</button>
        </form>
      </div>`;
    const box = root.querySelector('#gc-msgs');
    if (box) box.scrollTop = box.scrollHeight;
    root.querySelector('#gc-form').onsubmit = async (e) => {
      e.preventDefault();
      const inp = root.querySelector('#gc-inp');
      const text = inp.value.trim();
      if (!text) return;
      try {
        const r = await api('/api/guest/chat', { method: 'POST', body: JSON.stringify({ text, threadId: state.chatThreadId, guestName: state.guest?.name || 'Гость' }) });
        state.chatThreadId = r.thread.id;
        localStorage.setItem('bmg_guest_thread', r.thread.id);
        state.chatMessages = r.thread.messages || [];
        inp.value = '';
        renderGuestChat(root);
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  function renderBooking(root) {
    const f = state.bookingForm;
    const svgTables = state.tables.map((tb) => {
      const avail = tb.availability === 'available';
      const selected = f.tableId === tb.id;
      const fill = selected ? 'var(--accent)' : (avail ? 'rgba(74,222,128,0.20)' : 'rgba(248,113,113,0.20)');
      const stroke = selected ? '#fff' : (avail ? '#4ade80' : '#f87171');
      const ink = selected ? 'var(--accent-ink)' : 'var(--text)';
      return `<g class="floor-table" data-tid="${tb.id}" data-num="${esc(tb.number)}" data-avail="${avail}"><rect x="${tb.x}" y="${tb.y}" width="${tb.w}" height="${tb.h}" rx="12" fill="${fill}" stroke="${stroke}" stroke-width="${selected ? 3 : 2}"/><text x="${tb.x + tb.w / 2}" y="${tb.y + tb.h / 2 - 4}" text-anchor="middle" fill="${ink}" font-family="Segoe UI,system-ui,sans-serif" font-weight="700" font-size="14">№${esc(tb.number)}</text><text x="${tb.x + tb.w / 2}" y="${tb.y + tb.h / 2 + 12}" text-anchor="middle" fill="${ink}" font-family="Segoe UI,system-ui,sans-serif" font-size="10">${esc(t('bookSeatCount', { n: tb.capacity }))}</text></g>`;
    }).join('');
    root.innerHTML = `
      ${state.lastBookingResult ? `<div class="banner banner-ok"><div><strong>${esc(t('bookingCreated', { code: state.lastBookingResult.booking.code }))}</strong><br>${esc(t('bookingCodeLabel'))}: <strong style="font-size:18px">${esc(state.lastBookingResult.booking.code)}</strong> · ${esc(t('bookingTableLabel', { n: state.lastBookingResult.booking.tableNumber }))} · ${esc(t('venuePhoneLabel'))}: ${esc(state.venue.phone || '')}</div></div>` : ''}
      <div class="grid-2">
        <div class="card">
          <h2>${esc(t('bookStep1'))}</h2>
          <div class="grid-3 mt-1">
            <div class="field"><label>${esc(t('bookDate'))}</label><input id="bf-date" type="date" class="input" value="${esc(f.date)}"></div>
            <div class="field"><label>${esc(t('bookTime'))}</label><input id="bf-time" type="time" class="input" value="${esc(f.time)}"></div>
            <div class="field"><label>${esc(t('bookGuests'))}</label><input id="bf-count" type="number" min="1" max="20" class="input" value="${esc(f.guestsCount)}"></div>
          </div>
          <div class="row mb-2"><button class="btn btn-sm" id="btn-ref-t">${esc(t('refresh'))}</button><span class="badge badge-ok">${esc(t('available'))}</span><span class="badge badge-danger">${esc(t('busy'))}</span></div>
          <div class="floor-wrap"><svg class="floor-svg" viewBox="0 0 680 400">${svgTables}</svg></div>
          ${f.tableId ? `<div class="row-between mt-2"><span><strong>${esc(t('selectedTable', { n: f.tableNumber }))}</strong></span><button class="btn btn-sm btn-primary" id="btn-hold">${esc(t('holdTableBtn', { m: state.config?.holdMinutes || 7 }))}</button></div>` : ''}
        </div>
        <div class="card">
          <h2>${esc(t('bookStep2'))}</h2>
          ${state.guest ? `<div class="banner banner-info small">${esc(t('loggedInAs', { name: state.guest.name, phone: state.guest.phone }))}</div>` : `
            <div class="field"><label>${esc(t('fieldName'))}</label><input id="bf-name" class="input" value="${esc(f.guestName)}"></div>
            <div class="field"><label>${esc(t('fieldPhoneSms'))}</label><div class="row" style="flex-wrap:nowrap"><input id="bf-phone" class="input" style="flex:1" value="${esc(f.phone)}" placeholder="+994501234567"><button class="btn btn-sm" id="btn-send-sms">${esc(t('sendSmsBtn'))}</button></div></div>
            <div class="field"><label>${esc(t('fieldSmsCode'))}</label><div class="row" style="flex-wrap:nowrap"><input id="bf-code" class="input" style="flex:1" value="${esc(f.smsCode)}"><button class="btn btn-sm" id="btn-verify-sms">${esc(t('verifyBtn'))}</button></div>${f.phoneVerified ? `<span class="badge badge-ok mt-1">${esc(t('phoneVerified'))}</span>` : ''}</div>`}
          <div class="field"><label>${esc(t('fieldGrace'))}</label><input id="bf-grace" type="number" class="input" value="${esc(f.gracePeriodMinutes)}"></div>
          <div class="field"><label>${esc(t('fieldNotes'))}</label><textarea id="bf-notes" class="input" placeholder="${esc(t('notesPlaceholder'))}">${esc(f.notes)}</textarea></div>
          ${state.cart.length ? `<label class="row small mb-2"><input type="checkbox" id="bf-att" ${f.attachCart ? 'checked' : ''}> <span>${esc(t('attachCartPreorder', { n: state.cart.length }))}</span></label>` : ''}
          <button class="btn btn-primary" style="width:100%" id="btn-sub-b">${esc(t('bookSubmit'))}</button>
        </div>
      </div>
      ${state.guest && state.myBookings.length ? `
        <div class="card mt-2">
          <h3>${esc(t('myBookingsTitle'))}</h3>
          <div class="grid-2 mt-1">
            ${state.myBookings.map((b) => `
              <div class="card" style="padding:12px;background:var(--surface-2);margin:0">
                <div class="row-between"><strong>${esc(b.code)}</strong><span class="badge badge-neutral">${esc(bStatusLabel(b.status))}</span></div>
                <div class="small muted mt-1">${esc(b.date)} ${esc(b.time)} · ${esc(t('bookingTableLabel', { n: b.tableNumber }))} · ${esc(t('bookSeatCount', { n: b.guestsCount }))}</div>
                ${['new', 'confirmed'].includes(b.status) ? `<button class="btn btn-sm btn-danger mt-1" data-cb="${b.id}">${esc(t('bookingCancel'))}</button>` : ''}
              </div>`).join('')}
          </div>
        </div>` : ''}`;

    root.querySelector('#bf-date').onchange = (e) => { f.date = e.target.value; };
    root.querySelector('#bf-time').onchange = (e) => { f.time = e.target.value; };
    root.querySelector('#bf-count').onchange = (e) => { f.guestsCount = Number(e.target.value || 2); };
    root.querySelector('#bf-grace').onchange = (e) => { f.gracePeriodMinutes = Number(e.target.value || 15); };
    root.querySelector('#bf-notes').oninput = (e) => { f.notes = e.target.value; };
    const att = root.querySelector('#bf-att'); if (att) att.onchange = (e) => { f.attachCart = e.target.checked; };
    const nm = root.querySelector('#bf-name'); if (nm) nm.oninput = (e) => { f.guestName = e.target.value; };
    const ph = root.querySelector('#bf-phone'); if (ph) ph.oninput = (e) => { f.phone = e.target.value; };
    const cd = root.querySelector('#bf-code'); if (cd) cd.oninput = (e) => { f.smsCode = e.target.value; };
    root.querySelector('#btn-ref-t').onclick = async () => { await loadTables(); renderBooking(root); };
    root.querySelectorAll('.floor-table').forEach((g) => { g.onclick = () => { if (g.dataset.avail !== 'true') return toast(t('tableBusyWarn'), 'warn'); f.tableId = g.dataset.tid; f.tableNumber = g.dataset.num; renderBooking(root); }; });
    const h = root.querySelector('#btn-hold'); if (h) h.onclick = async () => { try { await api('/api/guest/holds', { method: 'POST', body: JSON.stringify({ tableId: f.tableId, date: f.date, time: f.time, holderToken: state.holderToken }) }); toast(t('holdSuccess')); } catch (err) { toast(err.message, 'error'); } };
    const ss = root.querySelector('#btn-send-sms'); if (ss) ss.onclick = async () => { try { const r = await api('/api/guest/sms/send', { method: 'POST', body: JSON.stringify({ phone: f.phone }) }); f.smsCode = r.demoCode; toast(t('smsDemoCode', { code: r.demoCode })); renderBooking(root); } catch (err) { toast(err.message, 'error'); } };
    const vs = root.querySelector('#btn-verify-sms'); if (vs) vs.onclick = async () => { try { await api('/api/guest/sms/verify', { method: 'POST', body: JSON.stringify({ phone: f.phone, code: f.smsCode }) }); f.phoneVerified = true; toast(t('phoneVerified')); renderBooking(root); } catch (err) { toast(err.message, 'error'); } };
    root.querySelector('#btn-sub-b').onclick = async () => {
      try {
        const r = await api('/api/guest/bookings', { method: 'POST', body: JSON.stringify({ tableId: f.tableId, date: f.date, time: f.time, guestsCount: f.guestsCount, gracePeriodMinutes: f.gracePeriodMinutes, notes: f.notes, holderToken: state.holderToken, guestName: state.guest?.name || f.guestName, phone: state.guest?.phone || f.phone, preorderItems: f.attachCart ? state.cart : [], age18Confirmed: state.age18Confirmed }) });
        state.lastBookingResult = r; if (f.attachCart) { state.cart = []; f.attachCart = false; } f.tableId = null;
        toast(t('bookingCreated', { code: r.booking.code }));
        await loadTables();
        if (state.guest) state.myBookings = (await api('/api/guest/bookings')).bookings || [];
        renderChrome(); renderBooking(root);
      } catch (err) { toast(err.message, 'error'); }
    };
    root.querySelectorAll('[data-cb]').forEach((b) => {
      b.onclick = async () => {
        await api(`/api/guest/bookings/${b.dataset.cb}/cancel`, { method: 'POST', body: JSON.stringify({ reason: 'Guest app' }) });
        toast(t('bookingCancelled'));
        state.myBookings = (await api('/api/guest/bookings')).bookings || [];
        renderBooking(root);
      };
    });
  }

  function renderCart(root) {
    const orderRes = state.lastOrderResult ? `<div class="banner banner-ok"><div><strong>${esc(t('cartOrderSent'))}</strong><br>${esc(t('cartStatusLabel'))}: <span class="badge badge-info">${esc(reqStatusLabel(state.lastOrderResult.request?.status))}</span></div></div>` : '';
    if (!state.cart.length) {
      root.innerHTML = `${orderRes}<div class="card"><h2>${esc(t('cartEmptyTitle'))}</h2><p class="muted">${esc(t('cartEmptySub'))}</p><button class="btn btn-primary mt-1" id="gm">${esc(t('heroOpenMenu'))}</button></div>`;
      root.querySelector('#gm').onclick = () => switchTab('menu');
      return;
    }
    const total = state.cart.reduce((s, c) => s + c.price * c.qty, 0);
    root.innerHTML = `${orderRes}<div class="card"><h2>${esc(t('cartTitle'))}</h2>${state.cart.map((c, idx) => `
      <div class="card" style="padding:11px;margin-bottom:8px;background:var(--surface-2)">
        <div class="row-between"><strong>${esc(c.name)}</strong><span class="menu-price">${money(c.price * c.qty)}</span></div>
        <div class="row-between mt-1">
          <div class="row" style="gap:6px"><button class="btn btn-sm" data-dec="${idx}">−</button><strong>${c.qty}</strong><button class="btn btn-sm" data-inc="${idx}">+</button></div>
          <div class="row" style="gap:6px"><button class="btn btn-sm ${c.allergy ? 'btn-warn' : ''}" data-alg="${idx}">${esc(c.allergy ? t('cartAllergySet') : t('cartAllergyAdd'))}</button><button class="btn btn-sm btn-danger" data-del="${idx}">✕</button></div>
        </div>
        <input class="input mt-1" data-cmt="${idx}" placeholder="${esc(t('cartItemCommentPh'))}" value="${esc(c.comment || '')}">
      </div>`).join('')}
      <div class="grid-2 mt-2">
        <div class="field"><label>${esc(t('cartTable'))}</label><input id="ot" class="input" value="2"></div>
        <div class="field"><label>${esc(t('cartComment'))}</label><input id="oc" class="input" placeholder="${esc(t('cartCommentPh'))}"></div>
      </div>
      <div class="row-between mt-2"><strong style="font-size:18px">${esc(t('cartTotal'))}: <span style="color:var(--accent)">${money(total)}</span></strong><button class="btn btn-primary" id="osub">${esc(t('cartSubmit'))}</button></div>
    </div>`;
    root.querySelectorAll('[data-inc]').forEach((b) => { b.onclick = () => { state.cart[b.dataset.inc].qty++; renderChrome(); renderCart(root); }; });
    root.querySelectorAll('[data-dec]').forEach((b) => { b.onclick = () => { const i = Number(b.dataset.dec); if (state.cart[i].qty > 1) state.cart[i].qty--; else state.cart.splice(i, 1); renderChrome(); renderCart(root); }; });
    root.querySelectorAll('[data-del]').forEach((b) => { b.onclick = () => { state.cart.splice(Number(b.dataset.del), 1); renderChrome(); renderCart(root); }; });
    root.querySelectorAll('[data-cmt]').forEach((inp) => { inp.oninput = () => { state.cart[inp.dataset.cmt].comment = inp.value; }; });
    root.querySelectorAll('[data-alg]').forEach((b) => { b.onclick = () => openAllergyModal(Number(b.dataset.alg)); });
    root.querySelector('#osub').onclick = async () => {
      try {
        const r = await api('/api/guest/orders', { method: 'POST', body: JSON.stringify({ tableNumber: document.getElementById('ot').value, orderComment: document.getElementById('oc').value, age18Confirmed: state.age18Confirmed, items: state.cart }) });
        state.lastOrderResult = r; state.cart = []; toast(t('cartOrderSent')); renderChrome(); renderCart(root);
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  function openAllergyModal(idx) {
    const item = state.cart[idx];
    const sel = new Set(item.allergy?.allergens || []);
    openModal(`<h2>${esc(t('allergyModalTitle', { name: item.name }))}</h2><p class="small muted">${esc(t('allergyModalSub'))}</p><div class="chips mt-2">${state.allergens.map((a) => `<button class="chip ${sel.has(a.id) ? 'active' : ''}" data-aid="${a.id}">${esc(a.labels[state.lang] || a.labels.ru)}</button>`).join('')}</div><textarea id="ar" class="input mt-2" placeholder="${esc(t('allergyReactionPh'))}">${esc(item.allergy?.reaction || '')}</textarea><div class="row mt-2"><button class="btn btn-primary" style="flex:1" id="as">${esc(t('save'))}</button><button class="btn btn-danger" id="acl">${esc(t('allergyClear'))}</button><button class="btn" id="ac">${esc(t('cancel'))}</button></div>`);
    document.querySelectorAll('[data-aid]').forEach((b) => { b.onclick = () => { if (sel.has(b.dataset.aid)) sel.delete(b.dataset.aid); else sel.add(b.dataset.aid); b.classList.toggle('active'); }; });
    document.getElementById('ac').onclick = closeModal;
    document.getElementById('acl').onclick = () => { item.allergy = null; closeModal(); renderCart(document.getElementById('guest-view')); };
    document.getElementById('as').onclick = () => { const r = document.getElementById('ar').value.trim(); item.allergy = (sel.size || r) ? { allergens: Array.from(sel), reaction: r } : null; closeModal(); renderCart(document.getElementById('guest-view')); };
  }

  function renderHistory(root) {
    if (!state.guest) {
      root.innerHTML = `<div class="card"><h2>${esc(t('tabHistory'))}</h2><p class="muted">${esc(t('historyNeedAuth'))}</p><button class="btn btn-primary" id="ga">${esc(t('loginBtn'))}</button></div>`;
      root.querySelector('#ga').onclick = () => switchTab('account');
      return;
    }
    root.innerHTML = `<div class="card"><h2>${esc(t('myVisitsTitle'))}</h2>${(state.history.visits || []).map((v) => `
      <div class="card" style="padding:12px;margin-bottom:8px;background:var(--surface-2)">
        <div class="row-between"><strong>${esc(t('visitTable', { n: v.tableNumber }))} · ${fmtDate(v.arrivedAt)}</strong><strong>${money(v.total)}</strong></div>
        ${(v.orders || []).map((o) => `<div class="small mt-1">${o.items.map((i) => `${esc(i.name)} ×${i.qty}`).join(', ')}<div class="mt-1"><button class="btn btn-sm" data-ro="${o.id}">${esc(t('repeatOrder'))}</button></div></div>`).join('')}
        ${!v.review ? `<button class="btn btn-sm btn-primary mt-1" data-nr="${v.id}">${esc(t('leaveReview'))}</button>` : ''}
      </div>`).join('') || `<div class="muted small">${esc(t('noVisits'))}</div>`}</div>`;
    root.querySelectorAll('[data-ro]').forEach((b) => {
      b.onclick = async () => {
        const p = await api(`/api/guest/orders/${b.dataset.ro}/reorder-preview`, { method: 'POST' });
        toast(t('reorderAdded'));
        for (const a of p.available) state.cart.push({ localId: Math.random().toString(36).slice(2, 9), menuId: a.menuId, name: a.name, department: a.department, price: a.price, qty: a.qty, comment: '', tags: [], allergy: null, hookah: null });
        switchTab('cart');
      };
    });
    root.querySelectorAll('[data-nr]').forEach((b) => {
      b.onclick = () => {
        const v = (state.history.visits || []).find((x) => x.id === b.dataset.nr);
        if (v) openReviewModal(v);
      };
    });
  }

  function openReviewModal(visit) {
    const depts = visit.usedDepartments?.length ? visit.usedDepartments : ['service'];
    const ratings = {}; depts.forEach((d) => { ratings[d] = 5; });
    openModal(`<h2>${esc(t('reviewModalTitle'))}</h2>${depts.map((d) => `<div class="row-between mt-1"><strong>${esc(deptLabel(d))}</strong><div class="star-row" data-d="${d}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="star-btn on" data-v="${n}">★</button>`).join('')}</div></div>`).join('')}<div class="field mt-2"><label>${esc(t('reviewCommentLabel'))}</label><textarea id="rv-c" class="input"></textarea></div><label class="row small"><input type="checkbox" id="rv-pub"> <span>${esc(t('reviewConsent'))}</span></label><label class="row small mt-1"><input type="checkbox" id="rv-an"> <span>${esc(t('reviewAnon'))}</span></label><div class="row mt-2"><button class="btn btn-primary" style="flex:1" id="rv-ok">${esc(t('reviewSubmit'))}</button><button class="btn" id="rv-no">${esc(t('cancel'))}</button></div>`);
    document.querySelectorAll('.star-row').forEach((row) => {
      const d = row.dataset.d;
      row.querySelectorAll('button').forEach((btn) => { btn.onclick = () => { const v = Number(btn.dataset.v); ratings[d] = v; row.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) <= v)); }; });
    });
    document.getElementById('rv-no').onclick = closeModal;
    document.getElementById('rv-ok').onclick = async () => {
      try {
        await api('/api/guest/reviews', { method: 'POST', body: JSON.stringify({ visitId: visit.id, ratings, comment: document.getElementById('rv-c').value, consentPublish: document.getElementById('rv-pub').checked, isAnonymous: document.getElementById('rv-an').checked }) });
        closeModal(); toast(t('reviewSaved')); state.history = await api('/api/guest/history'); renderHistory(document.getElementById('guest-view'));
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  function renderPublicReviews(root) {
    const pr = state.publicReviews;
    root.innerHTML = `<div class="card"><h2>${esc(t('publicReviewsTitle'))}</h2><p class="small muted">${esc(t('publicReviewsSub'))}</p><div class="grid-4 mt-2 mb-2">${['kitchen', 'bar', 'hookah', 'service'].map((d) => `<div class="kpi-pro"><div class="k-lbl">${esc(deptLabel(d))}</div><div class="k-val">${pr.averages?.[d] ?? '—'} ★</div></div>`).join('')}</div>${(pr.reviews || []).map((r) => `<div class="card" style="padding:12px;margin-bottom:8px;background:var(--surface-2)"><strong>${esc(r.displayName)}</strong><p class="mt-1">${esc(r.comment)}</p>${r.venueReply ? `<div class="banner banner-info small" style="margin:0"><strong>${esc(t('venueReplyLabel'))}:</strong> ${esc(r.venueReply)}</div>` : ''}</div>`).join('') || `<div class="muted small">${esc(t('noReviews'))}</div>`}</div>`;
  }

  function renderAccount(root) {
    if (state.guest) {
      root.innerHTML = `<div class="card" style="max-width:520px"><h2>${esc(t('profileTitle'))}: ${esc(state.guest.name)}</h2><div class="muted small">${esc(state.guest.phone)}</div><div class="row mt-2"><button class="btn" id="lo">${esc(t('logoutBtn'))}</button><button class="btn btn-danger" id="dl">${esc(t('deleteAccountBtn'))}</button></div></div>`;
      root.querySelector('#lo').onclick = async () => { await api('/api/guest/auth/logout', { method: 'POST' }).catch(() => {}); state.token = ''; state.guest = null; localStorage.removeItem('bmg_guest_token'); renderChrome(); renderAccount(root); };
      root.querySelector('#dl').onclick = async () => { if (!confirm(t('deleteAccountConfirm'))) return; await api('/api/guest/profile', { method: 'DELETE' }); state.token = ''; state.guest = null; localStorage.removeItem('bmg_guest_token'); toast(t('accountDeleted')); renderChrome(); renderAccount(root); };
      return;
    }
    root.innerHTML = `<div class="grid-2"><div class="card"><h2>${esc(t('loginTitle'))}</h2><p class="small muted">${esc(t('loginDemo'))}</p><div class="field"><label>${esc(t('fieldPhone'))}</label><input id="lp" class="input" value="+994501234567"></div><div class="field"><label>${esc(t('fieldPassword'))}</label><input id="lpw" type="password" class="input" value="guest123"></div><button class="btn btn-primary" style="width:100%" id="li">${esc(t('loginBtn'))}</button></div><div class="card"><h2>${esc(t('registerTitle'))}</h2><div class="field"><label>${esc(t('fieldName'))}</label><input id="rn" class="input"></div><div class="field"><label>${esc(t('fieldPhoneSms'))}</label><div class="row" style="flex-wrap:nowrap"><input id="rp" class="input" style="flex:1" placeholder="+994551112233"><button class="btn btn-sm" id="rs">${esc(t('sendSmsBtn'))}</button></div></div><div class="field"><label>${esc(t('fieldSmsCode'))}</label><div class="row" style="flex-wrap:nowrap"><input id="rc" class="input" style="flex:1"><button class="btn btn-sm" id="rv">${esc(t('ok'))}</button></div></div><div class="field"><label>${esc(t('fieldPassword'))}</label><input id="rpw" type="password" class="input"></div><label class="row small mb-2"><input type="checkbox" id="rcn"> <span>${esc(t('consentPD'))}</span></label><button class="btn btn-primary" style="width:100%" id="rg">${esc(t('registerBtn'))}</button></div></div>`;
    root.querySelector('#li').onclick = async () => { try { const r = await api('/api/guest/auth/login', { method: 'POST', body: JSON.stringify({ phone: document.getElementById('lp').value, password: document.getElementById('lpw').value }) }); state.token = r.token; state.guest = r.guest; localStorage.setItem('bmg_guest_token', r.token); connectSSE(); toast(t('welcomeToast', { name: r.guest.name })); switchTab('home'); } catch (err) { toast(err.message, 'error'); } };
    root.querySelector('#rs').onclick = async () => { try { const r = await api('/api/guest/sms/send', { method: 'POST', body: JSON.stringify({ phone: document.getElementById('rp').value }) }); document.getElementById('rc').value = r.demoCode; toast(t('smsDemoCode', { code: r.demoCode })); } catch (err) { toast(err.message, 'error'); } };
    root.querySelector('#rv').onclick = async () => { try { await api('/api/guest/sms/verify', { method: 'POST', body: JSON.stringify({ phone: document.getElementById('rp').value, code: document.getElementById('rc').value }) }); toast(t('phoneVerified')); } catch (err) { toast(err.message, 'error'); } };
    root.querySelector('#rg').onclick = async () => { try { const r = await api('/api/guest/auth/register', { method: 'POST', body: JSON.stringify({ name: document.getElementById('rn').value, phone: document.getElementById('rp').value, password: document.getElementById('rpw').value, consentPD: document.getElementById('rcn').checked }) }); state.token = r.token; state.guest = r.guest; localStorage.setItem('bmg_guest_token', r.token); connectSSE(); toast(t('accountCreated')); switchTab('home'); } catch (err) { toast(err.message, 'error'); } };
  }

  document.getElementById('lang-select').onchange = (e) => {
    state.lang = e.target.value;
    localStorage.setItem('bmg_lang', state.lang);
    applyLangMeta();
    renderChrome();
    renderView();
  };

  bootstrap().catch((err) => { document.getElementById('guest-view').innerHTML = `<div class="banner banner-danger">${esc(t('loadError'))}: ${esc(err.message)}</div>`; });
})();
