const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CATEGORIES, buildInitialMenu } = require('./seed-menu');
const { buildInitialState } = require('./seed-data');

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
    if (!Array.isArray(s.messages)) s.messages = [];
    if (!Array.isArray(s.guestThreads)) s.guestThreads = [];
    if (!Array.isArray(s.heroSlides)) s.heroSlides = [];
    if (!s.guestNotes || typeof s.guestNotes !== 'object') s.guestNotes = {};
    if (!Array.isArray(s.allPermissions)) s.allPermissions = [];
    for (const p of ['chat.view', 'chat.send', 'guests.view', 'guests.manage', 'analytics.view']) {
      if (!s.allPermissions.includes(p)) s.allPermissions.push(p);
    }
    // Backfill permissions for existing saved roles without losing custom edits
    const addPerms = {
      owner: ['chat.view', 'chat.send', 'guests.view', 'guests.manage', 'analytics.view'],
      director: ['chat.view', 'chat.send', 'guests.view', 'guests.manage', 'analytics.view'],
      floor_admin: ['chat.view', 'chat.send', 'guests.view', 'guests.manage'],
      manager: ['chat.view', 'chat.send', 'guests.view', 'guests.manage', 'analytics.view'],
      hostess: ['chat.view', 'chat.send', 'guests.view'],
      chef: ['chat.view', 'chat.send'],
      waiter: ['chat.view', 'chat.send', 'guests.view'],
      bartender: ['chat.view', 'chat.send'],
      hookah_master: ['chat.view', 'chat.send'],
      cashier: ['chat.view', 'chat.send'],
      accountant: ['chat.view', 'analytics.view'],
      marketer: ['chat.view', 'chat.send', 'analytics.view'],
    };
    for (const role of s.roles || []) {
      const extra = addPerms[role.id];
      if (extra) {
        for (const p of extra) {
          if (!role.permissions.includes(p)) role.permissions.push(p);
        }
      }
    }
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
    this.writeFile(fresh);
    return fresh;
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

  staffRequires2FA(staff) {
    const roleMap = new Map(this.state.roles.map((r) => [r.id, r]));
    return (staff.roles || []).some((rid) => roleMap.get(rid)?.requires2FA);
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
