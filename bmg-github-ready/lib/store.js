const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CATEGORIES, buildInitialMenu } = require('./seed-menu');
const { buildInitialState, DEFAULT_FLOOR_ZONES, INITIAL_TABLES } = require('./seed-data');
const { applyDemoMonth } = require('./seed-demo-month');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

class Store {
  constructor() {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    this.state = this.load();
    this.ensureExtendedCollections();
    this.sessions = new Map(); // token -> { type: 'staff'|'guest', userId, twoFactorVerified, createdAt, lastSeenAt }
    this.smsCodes = new Map(); // phone -> { code, purpose, expiresAt, verified }
    this.twoFactorCodes = new Map(); // staffId -> { code, expiresAt }
    this.sseClients = new Set(); // { res, scope: 'crm'|'guest', userId, permissions }
  }

  ensureExtendedCollections() {
    const s = this.state;
    let migrated = false;
    const ensureArr = (k) => { if (!Array.isArray(s[k])) { s[k] = []; migrated = true; } };
    ensureArr('messages');
    ensureArr('guestThreads');
    ensureArr('heroSlides');
    ensureArr('schedules');
    ensureArr('timeLogs');
    ensureArr('antiFraudLog');
    ensureArr('cashShifts');
    ensureArr('allPermissions');
    if (!s.aiConfig || typeof s.aiConfig !== 'object') {
      s.aiConfig = { provider: 'auto', apiKey: '', model: '', baseUrl: '', updatedAt: null, updatedBy: null };
      migrated = true;
    }
    if (!s.aiThreads || typeof s.aiThreads !== 'object') {
      s.aiThreads = {}; // staffId -> [{ id, sender: 'staff'|'ai', senderId, senderName, text, attachments, at, provider, model }]
      migrated = true;
    }
    if (!Array.isArray(s.floorZones) || !s.floorZones.length) {
      s.floorZones = JSON.parse(JSON.stringify(DEFAULT_FLOOR_ZONES));
      migrated = true;
    }
    // Auto-fix legacy overlapping table coordinates (v1 layout where #11 overlapped Bar & #3 touched label)
    const t11 = (s.tables || []).find((t) => t.id === 't11');
    if (t11 && Number(t11.x) >= 520 && Number(t11.y) <= 90) {
      const defById = new Map((INITIAL_TABLES || []).map((d) => [d.id, d]));
      for (const t of s.tables || []) {
        const d = defById.get(t.id);
        if (d) {
          t.x = d.x; t.y = d.y; t.w = d.w; t.h = d.h;
          if (!t.shape) t.shape = d.shape;
          if (!t.chairLayout) t.chairLayout = d.chairLayout;
        }
      }
      migrated = true;
    }
    for (const t of s.tables || []) {
      if (!t.shape) { t.shape = t.capacity <= 2 ? 'round' : (t.zone === 'VIP Lounge' ? 'booth' : 'rect'); migrated = true; }
      if (!t.chairLayout) { t.chairLayout = 'auto'; migrated = true; }
      if (typeof t.rotation !== 'number') { t.rotation = 0; migrated = true; }
    }
    if (!s.guestNotes || typeof s.guestNotes !== 'object') { s.guestNotes = {}; migrated = true; }

    // Ensure v2.1 settings defaults without overwriting custom choices
    const setDef = {
      businessDayStart: '06:00',
      revenueAttribution: 'by_close',
      lateToleranceMinutes: 5,
      vipThresholdAzn: 250,
      inactiveDays: 30,
      taxMode: 'excluded',
      floorRotation: 0,
    };
    s.settings = s.settings || {};
    for (const [k, v] of Object.entries(setDef)) {
      if (s.settings[k] === undefined) { s.settings[k] = v; migrated = true; }
    }

    // One-time fix for legacy chk-2 seed mismatch (o-past-1 = 85.00 AZN)
    const chk2 = (s.checks || []).find((c) => c.id === 'chk-2' && c.visitId === 'v-past-1');
    if (chk2 && Number(chk2.total) === 82) {
      chk2.total = 85.0;
      if (!chk2.paymentMethod) chk2.paymentMethod = 'card';
      if (!chk2.closedAt) chk2.closedAt = chk2.createdAt;
      migrated = true;
    }

    for (const p of ['chat.view', 'chat.send', 'guests.view', 'guests.manage', 'analytics.view', 'shifts.manage', 'finance.export']) {
      if (!s.allPermissions.includes(p)) { s.allPermissions.push(p); migrated = true; }
    }
    const addPerms = {
      owner: ['chat.view', 'chat.send', 'guests.view', 'guests.manage', 'analytics.view', 'shifts.manage', 'finance.export'],
      director: ['chat.view', 'chat.send', 'guests.view', 'guests.manage', 'analytics.view', 'shifts.manage', 'finance.export'],
      floor_admin: ['chat.view', 'chat.send', 'guests.view', 'guests.manage', 'shifts.manage'],
      manager: ['chat.view', 'chat.send', 'guests.view', 'guests.manage', 'analytics.view', 'shifts.manage'],
      hostess: ['chat.view', 'chat.send', 'guests.view'],
      chef: ['chat.view', 'chat.send', 'analytics.view'],
      waiter: ['chat.view', 'chat.send', 'guests.view'],
      bartender: ['chat.view', 'chat.send'],
      hookah_master: ['chat.view', 'chat.send'],
      cashier: ['chat.view', 'chat.send'],
      accountant: ['chat.view', 'analytics.view', 'finance.export'],
      marketer: ['chat.view', 'chat.send', 'analytics.view'],
    };
    for (const role of s.roles || []) {
      if (role.requires2FA) { role.requires2FA = false; migrated = true; }
      const extra = addPerms[role.id];
      if (extra) {
        for (const p of extra) {
          if (!role.permissions.includes(p)) { role.permissions.push(p); migrated = true; }
        }
      }
    }
    // Ensure staff profile fields exist on legacy DB records without overwriting user edits
    for (const u of s.staff || []) {
      if (u.firstName === undefined) {
        const clean = String(u.name || '').replace(/\s*\([^)]*\)\s*/g, '').trim();
        const parts = clean.split(/\s+/);
        u.firstName = parts[0] || clean || u.username;
        u.lastName = parts.slice(1).join(' ');
        migrated = true;
      }
      if (u.lastName === undefined) { u.lastName = ''; migrated = true; }
      if (u.age === undefined) { u.age = null; migrated = true; }
      if (u.phone === undefined) { u.phone = ''; migrated = true; }
      if (u.email === undefined) { u.email = ''; migrated = true; }
      if (u.bio === undefined) { u.bio = ''; migrated = true; }
      if (u.photo === undefined) { u.photo = ''; migrated = true; }
      if (u.emergencyContact === undefined) { u.emergencyContact = ''; migrated = true; }
      if (u.hireDate === undefined) { u.hireDate = (u.createdAt || '').slice(0, 10) || '2025-01-01'; migrated = true; }
    }
    // Seed ~30 days of clearly marked DEMO analytics records once so charts have real examples
    if (!s.demoMonthCleared && !s.demoMonthSeeded && !(s.orders || []).some((o) => o.isDemo)) {
      applyDemoMonth(this);
      migrated = true;
    }
    if (migrated) {
      // Safe migration backup before writing updated structure
      if (fs.existsSync(DB_FILE)) {
        try { fs.copyFileSync(DB_FILE, DB_FILE + '.bak'); } catch { /* ignore */ }
      }
      this.save();
    }
  }

  // Append-only immutable anti-fraud log (NEVER truncated!)
  recordAntiFraud(entry) {
    this.state.antiFraudLog = this.state.antiFraudLog || [];
    const rec = {
      id: this.id('af'),
      at: new Date().toISOString(),
      ...entry,
    };
    this.state.antiFraudLog.unshift(rec);
    this.save();
    return rec;
  }

  subscribeSSE(client) {
    this.sseClients.add(client);
    return () => this.sseClients.delete(client);
  }

  broadcast(scope, event, payload = {}, filterFn = null) {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const c of this.sseClients) {
      if (scope !== 'all' && c.scope !== scope) continue;
      if (filterFn && !filterFn(c)) continue;
      try { c.res.write(chunk); } catch { this.sseClients.delete(c); }
    }
  }

  load() {
    if (fs.existsSync(DB_FILE)) {
      try {
        const raw = fs.readFileSync(DB_FILE, 'utf8');
        return JSON.parse(raw);
      } catch (e) {
        console.error('Failed to read db.json, recreating:', e.message);
      }
    }
    const fresh = buildInitialState(buildInitialMenu(), CATEGORIES);
    this.state = fresh;
    this.ensureExtendedCollections();
    return this.state;
  }

  writeFile(obj) {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, DB_FILE);
  }

  save() {
    this.writeFile(this.state);
  }

  reset() {
    this.state = buildInitialState(buildInitialMenu(), CATEGORIES);
    this.ensureExtendedCollections();
    this.sessions.clear();
    this.smsCodes.clear();
    this.twoFactorCodes.clear();
    this.save();
  }

  id(prefix = 'id') {
    return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
  }

  audit({ action, entity, entityId, actor, actorId, source = 'staff', reason = '', details = null }) {
    const entry = {
      id: this.id('aud'),
      action,
      entity,
      entityId: String(entityId || ''),
      actor: actor || 'Система',
      actorId: actorId || 'system',
      source,
      reason,
      details,
      createdAt: new Date().toISOString(),
    };
    this.state.auditLog.unshift(entry);
    if (this.state.auditLog.length > 1000) this.state.auditLog.length = 1000;
    this.save();
    return entry;
  }

  // Clean expired holds
  pruneHolds() {
    const now = Date.now();
    const before = this.state.holds.length;
    this.state.holds = this.state.holds.filter((h) => new Date(h.expiresAt).getTime() > now);
    if (this.state.holds.length !== before) this.save();
  }

  // Compute if time ranges overlap on a given date
  overlaps(dateA, timeA, durA, dateB, timeB, durB) {
    if (dateA !== dateB) return false;
    const toMin = (t) => {
      const [h, m] = String(t || '00:00').split(':').map(Number);
      return (h || 0) * 60 + (m || 0);
    };
    const startA = toMin(timeA);
    const endA = startA + Number(durA || 120);
    const startB = toMin(timeB);
    const endB = startB + Number(durB || 120);
    return startA < endB && startB < endA;
  }

  // Check if table is available for guest on date/time (STRICTLY returns boolean only — Q-14)
  isTableAvailableForSlot(tableId, date, time, durationMinutes, excludeBookingId = null, holdSessionId = null) {
    this.pruneHolds();
    const table = this.state.tables.find((t) => t.id === tableId);
    if (!table || table.status === 'out_of_service') return false;

    const dur = Number(durationMinutes || this.state.settings.slotDurationMinutes || 120);
    const todayStr = new Date().toISOString().slice(0, 10);

    // If booking for today and close to now, red/green tables are not free
    if (date === todayStr && (table.status === 'green' || table.status === 'red')) {
      const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
      const [bh, bm] = String(time || '00:00').split(':').map(Number);
      const reqStart = (bh || 0) * 60 + (bm || 0);
      if (reqStart < nowMin + 120 && reqStart + dur > nowMin) {
        return false;
      }
    }

    // Check active bookings
    const activeStatuses = new Set(['new', 'confirmed', 'arrived']);
    const conflictBooking = this.state.bookings.find((b) => {
      if (excludeBookingId && b.id === excludeBookingId) return false;
      if (b.tableId !== tableId) return false;
      if (!activeStatuses.has(b.status)) return false;
      return this.overlaps(date, time, dur, b.date, b.time, b.durationMinutes || dur);
    });
    if (conflictBooking) return false;

    // Check active holds from other guests/sessions
    const conflictHold = this.state.holds.find((h) => {
      if (h.tableId !== tableId) return false;
      if (holdSessionId && h.holderToken === holdSessionId) return false;
      return this.overlaps(date, time, dur, h.date, h.time, h.durationMinutes || dur);
    });
    if (conflictHold) return false;

    return true;
  }

  // Get staff effective permissions (RBAC as data!)
  getStaffPermissions(staff) {
    if (!staff || !staff.active) return new Set();
    const roleMap = new Map(this.state.roles.map((r) => [r.id, r]));
    const perms = new Set();
    for (const rid of staff.roles || []) {
      const role = roleMap.get(rid);
      if (role) {
        for (const p of role.permissions || []) perms.add(p);
      }
    }
    return perms;
  }

  staffRequires2FA() {
    return false;
  }

  maskPhone(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (digits.length <= 4) return '••••';
    return '•••• ' + digits.slice(-4);
  }

  sanitizeForAI(text, maxLen = 400) {
    // Untrusted guest input: strip HTML/control chars and cap length (Section 8)
    return String(text || '')
      .replace(/<[^>]*>/g, '')
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .trim()
      .slice(0, maxLen);
  }

  // Check if weekly recommendations are still valid (7 days default)
  getActiveRecommendations() {
    const rec = this.state.recommendations;
    if (!rec || !rec.expiresAt) return { active: false, items: [] };
    if (new Date(rec.expiresAt).getTime() < Date.now()) {
      return { active: false, expired: true, items: [] };
    }
    const items = (rec.items || [])
      .map((id) => this.state.menu.find((m) => m.id === id))
      .filter(Boolean)
      .map((m) => ({
        id: m.id,
        name: m.name,
        price: m.price,
        image: m.image,
        categoryName: m.categoryName,
        department: m.department,
        unavailable: Boolean(m.stopList), // NO auto-replacement!
        unavailableLabel: m.stopList ? 'Временно недоступно' : null,
      }));
    return {
      active: true,
      approvedBy: rec.approvedBy,
      approvedAt: rec.approvedAt,
      expiresAt: rec.expiresAt,
      items,
    };
  }
}

module.exports = { Store };
