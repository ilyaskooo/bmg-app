const crypto = require('crypto');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  const key = Buffer.from(keyHex, 'hex');
  if (derived.length !== key.length) return false;
  return crypto.timingSafeEqual(derived, key);
}

// Configurable settings (Section 10 & Q-10)
const DEFAULT_SETTINGS = {
  venueName: 'Be My Guest',
  venueSubtitle: 'Premium Lounge',
  language: 'ru', // ru | az | en
  currency: '₼',
  timezone: 'Asia/Baku',
  businessDayStart: '06:00', // 01:30 Saturday belongs to Friday business day
  revenueAttribution: 'by_close', // by_close | by_open | unassigned
  lateToleranceMinutes: 5, // T&A late arrival grace tolerance
  vipThresholdAzn: 250,
  inactiveDays: 30,
  taxMode: 'excluded', // excluded | included (agreed with accountant)
  slotDurationMinutes: 120,
  holdMinutes: 7, // 5-10 min lock during booking
  gracePeriodMinutes: 15, // late arrival grace period
  largePartyThreshold: 8, // manual confirmation above this
  maxActiveBookingsPerPhone: 3,
  cancelDeadlineMinutes: 120,
  preorderMinLeadMinutes: 45,
  preorderMaxPerSlot: 6,
  dineInRequestSlaMinutes: 5,
  preorderSlaMinutes: 20, // 15-30 min SLA
  recommendationTtlDays: 7,
  reviewEditWindowMinutes: 1440, // 24 hours
  sessionTimeoutMinutes: 60,
  aiEnabled: true,
  posSourceOfTruth: 'pos', // Q-01 replaceable layer
  outageMode: false, // C-16 simulated outage / paper fallback
  outageStartedAt: null,
  ageRestrictionEnabled: true, // 18+ for hookah/alcohol
  floorRotation: 0, // 0 | 90 | 180 | 270 hall orientation synced to Guest & CRM
  depositPolicyNote: 'Онлайн-оплата отсутствует. При необходимости депозит подтверждается администратором офлайн.',
};

// All configurable reference lists (Section 12 — owner approves)
const ALLERGEN_LIST = [
  { id: 'gluten', labels: { ru: 'Глютен', az: 'Qlüten', en: 'Gluten' } },
  { id: 'dairy', labels: { ru: 'Молочные продукты', az: 'Süd məhsulları', en: 'Dairy' } },
  { id: 'eggs', labels: { ru: 'Яйца', az: 'Yumurta', en: 'Eggs' } },
  { id: 'nuts', labels: { ru: 'Орехи', az: 'Qoz-fındıq', en: 'Tree nuts' } },
  { id: 'peanuts', labels: { ru: 'Арахис', az: 'Yer fıstığı', en: 'Peanuts' } },
  { id: 'shellfish', labels: { ru: 'Морепродукты / креветки', az: 'Dəniz məhsulları', en: 'Shellfish' } },
  { id: 'fish', labels: { ru: 'Рыба', az: 'Balıq', en: 'Fish' } },
  { id: 'soy', labels: { ru: 'Соя', az: 'Soya', en: 'Soy' } },
  { id: 'sesame', labels: { ru: 'Кунжут', az: 'Küncüt', en: 'Sesame' } },
  { id: 'mustard', labels: { ru: 'Горчица', az: 'Xardal', en: 'Mustard' } },
  { id: 'celery', labels: { ru: 'Сельдерей', az: 'Kərəviz', en: 'Celery' } },
];

const QUICK_TAGS = {
  kitchen: ['без лука', 'без соуса', 'меньше соли', 'острее', 'хорошая прожарка', 'подать позже'],
  bar: ['без льда', 'меньше сахара', 'тёплый', 'на альтернативном молоке', 'без сиропа', 'подать сразу'],
  hookah: ['лёгкая крепость', 'средняя крепость', 'крепкий', 'свежие угли позже', 'без мяты', 'фруктовый'],
};

const HOOKAH_FLAVORS = [
  'Двойное яблоко',
  'Мята и лайм',
  'Манго–маракуйя',
  'Лесные ягоды',
  'Цитрус микс',
  'Персик–лёд',
  'Грейпфрут–малина',
];

const HOOKAH_STRENGTHS = ['Лёгкий (3/10)', 'Средний (5/10)', 'Выше среднего (7/10)', 'Крепкий (9/10)'];

// Roles as editable DATA (Section 4 & Q-17 — least privilege default!)
const ALL_PERMISSIONS = [
  'dashboard.view',
  'shift.view',
  'floor.view',
  'floor.manage',
  'bookings.view',
  'bookings.manage',
  'bookings.deposit',
  'orders.view',
  'orders.accept',
  'orders.create',
  'orders.cancel_sent',
  'checks.adjust',
  'kds.kitchen',
  'kds.bar',
  'kds.hookah',
  'allergy.confirm',
  'menu.view',
  'menu.edit',
  'menu.stoplist',
  'menu.verify_allergens',
  'recommendations.manage',
  'reviews.view',
  'reviews.moderate',
  'reviews.reply',
  'documents.view',
  'documents.download',
  'documents.copy',
  'documents.manage',
  'documents.approve_access',
  'roles.manage',
  'staff.manage',
  'settings.manage',
  'audit.view',
  'pii.view',
  'finance.view',
  'outage.manage',
  'chat.view',
  'chat.send',
  'guests.view',
  'guests.manage',
  'analytics.view',
  'shifts.manage',
  'finance.export',
];

const DEFAULT_ROLES = [
  {
    id: 'owner',
    name: 'Владелец',
    requires2FA: false,
    isSystem: true,
    permissions: [...ALL_PERMISSIONS],
  },
  {
    id: 'sysadmin',
    name: 'Системный администратор',
    requires2FA: false,
    isSystem: false,
    permissions: ['dashboard.view', 'roles.manage', 'staff.manage', 'settings.manage', 'audit.view', 'outage.manage', 'documents.view', 'documents.manage'],
  },
  {
    id: 'director',
    name: 'Директор',
    requires2FA: false,
    isSystem: false,
    permissions: [
      'dashboard.view', 'shift.view', 'floor.view', 'floor.manage', 'bookings.view', 'bookings.manage', 'bookings.deposit',
      'orders.view', 'orders.accept', 'orders.create', 'orders.cancel_sent', 'checks.adjust', 'allergy.confirm',
      'menu.view', 'menu.edit', 'menu.stoplist', 'recommendations.manage', 'reviews.view', 'reviews.moderate', 'reviews.reply',
      'documents.view', 'documents.download', 'documents.approve_access', 'audit.view', 'pii.view', 'finance.view', 'outage.manage',
    ],
  },
  {
    id: 'floor_admin',
    name: 'Администратор зала',
    requires2FA: false,
    isSystem: false,
    permissions: [
      'dashboard.view', 'shift.view', 'floor.view', 'floor.manage', 'bookings.view', 'bookings.manage', 'bookings.deposit',
      'orders.view', 'orders.accept', 'orders.create', 'orders.cancel_sent', 'checks.adjust', 'allergy.confirm',
      'menu.view', 'menu.stoplist', 'reviews.view', 'reviews.reply', 'documents.view', 'pii.view', 'outage.manage',
    ],
  },
  {
    id: 'manager',
    name: 'Управляющий',
    requires2FA: false,
    isSystem: false,
    permissions: [
      'dashboard.view', 'shift.view', 'floor.view', 'floor.manage', 'bookings.view', 'bookings.manage', 'bookings.deposit',
      'orders.view', 'orders.accept', 'orders.create', 'orders.cancel_sent', 'allergy.confirm',
      'menu.view', 'menu.stoplist', 'recommendations.manage', 'reviews.view', 'reviews.moderate', 'reviews.reply',
      'documents.view', 'documents.approve_access', 'finance.view', 'pii.view',
    ],
  },
  {
    id: 'hostess',
    name: 'Хостес',
    requires2FA: false,
    isSystem: false,
    permissions: ['shift.view', 'floor.view', 'floor.manage', 'bookings.view', 'bookings.manage', 'menu.view'],
  },
  {
    id: 'chef',
    name: 'Шеф-повар',
    requires2FA: false,
    isSystem: false,
    permissions: ['kds.kitchen', 'orders.view', 'allergy.confirm', 'menu.view', 'menu.edit', 'menu.stoplist', 'menu.verify_allergens', 'documents.view'],
  },
  {
    id: 'waiter',
    name: 'Официант',
    requires2FA: false,
    isSystem: false,
    permissions: ['floor.view', 'floor.manage', 'bookings.view', 'orders.view', 'orders.accept', 'orders.create', 'menu.view'],
  },
  {
    id: 'bartender',
    name: 'Бармен',
    requires2FA: false,
    isSystem: false,
    permissions: ['kds.bar', 'orders.view', 'menu.view', 'menu.stoplist'],
  },
  {
    id: 'hookah_master',
    name: 'Кальянщик',
    requires2FA: false,
    isSystem: false,
    permissions: ['kds.hookah', 'orders.view', 'menu.view', 'menu.stoplist'],
  },
  {
    id: 'cashier',
    name: 'Кассир',
    requires2FA: false,
    isSystem: false,
    permissions: ['floor.view', 'orders.view', 'bookings.view', 'bookings.deposit', 'finance.view'],
  },
  {
    id: 'accountant',
    name: 'Бухгалтер',
    requires2FA: false,
    isSystem: false,
    permissions: ['dashboard.view', 'finance.view', 'documents.view', 'documents.download'],
  },
  {
    id: 'warehouse',
    name: 'Складской сотрудник',
    requires2FA: false,
    isSystem: false,
    permissions: ['menu.view', 'documents.view'],
  },
  {
    id: 'marketer',
    name: 'Маркетолог / SMM',
    requires2FA: false,
    isSystem: false,
    permissions: ['reviews.view', 'reviews.moderate', 'reviews.reply', 'recommendations.manage', 'menu.view'],
  },
];

// Default demo staff accounts (all passwords: "bmg" + role hint; PINs for quick terminal switching)
function buildInitialStaff() {
  return [
    { id: 's-owner', username: 'owner', name: 'Рустам Алиев', firstName: 'Рустам', lastName: 'Алиев', age: 36, phone: '+994 50 200 11 01', email: 'rustam@bemyguest.az', hireDate: '2023-04-10', bio: 'Основатель и владелец Be My Guest Lounge.', emergencyContact: '+994 50 200 11 99', photo: '', department: 'Управление', roles: ['owner'], passwordHash: hashPassword('owner123'), pin: '1111', active: true, createdAt: '2026-12-01T08:00:00Z' },
    { id: 's-admin', username: 'admin', name: 'Лейла Мамедова', firstName: 'Лейла', lastName: 'Мамедова', age: 29, phone: '+994 50 200 11 02', email: 'leyla@bemyguest.az', hireDate: '2024-02-15', bio: 'Администратор основного зала и VIP Lounge.', emergencyContact: '+994 50 200 11 88', photo: '', department: 'Зал', roles: ['floor_admin'], passwordHash: hashPassword('admin123'), pin: '2222', active: true, createdAt: '2026-12-01T08:00:00Z' },
    { id: 's-chef', username: 'chef', name: 'Эмин Гасанов', firstName: 'Эмин', lastName: 'Гасанов', age: 33, phone: '+994 50 200 11 03', email: 'emin@bemyguest.az', hireDate: '2023-09-01', bio: 'Шеф-повар. Контроль техкарт и аллергенов.', emergencyContact: '+994 50 200 11 77', photo: '', department: 'Кухня', roles: ['chef'], passwordHash: hashPassword('chef123'), pin: '3333', active: true, createdAt: '2026-12-01T08:00:00Z' },
    { id: 's-waiter', username: 'waiter', name: 'Айдан Керимова', firstName: 'Айдан', lastName: 'Керимова', age: 23, phone: '+994 50 200 11 04', email: 'aydan@bemyguest.az', hireDate: '2025-05-12', bio: 'Старший официант дневной и вечерней смены.', emergencyContact: '+994 50 200 11 66', photo: '', department: 'Зал', roles: ['waiter'], passwordHash: hashPassword('waiter123'), pin: '4444', active: true, createdAt: '2026-12-01T08:00:00Z' },
    { id: 's-bar', username: 'bar', name: 'Орхан Гулиев', firstName: 'Орхан', lastName: 'Гулиев', age: 26, phone: '+994 50 200 11 05', email: 'orkhan@bemyguest.az', hireDate: '2024-08-20', bio: 'Бармен, авторские лимонады и кофе Hario V60.', emergencyContact: '+994 50 200 11 55', photo: '', department: 'Бар', roles: ['bartender'], passwordHash: hashPassword('bar123'), pin: '5555', active: true, createdAt: '2026-12-01T08:00:00Z' },
    { id: 's-hookah', username: 'hookah', name: 'Камран Исмаилов', firstName: 'Камран', lastName: 'Исмаилов', age: 25, phone: '+994 50 200 11 06', email: 'kamran@bemyguest.az', hireDate: '2024-11-03', bio: 'Кальянный мастер, вечерние смены.', emergencyContact: '+994 50 200 11 44', photo: '', department: 'Кальянная', roles: ['hookah_master'], passwordHash: hashPassword('hookah123'), pin: '6666', active: true, createdAt: '2026-12-01T08:00:00Z' },
    { id: 's-hostess', username: 'hostess', name: 'Нармин Сафарова', firstName: 'Нармин', lastName: 'Сафарова', age: 22, phone: '+994 50 200 11 07', email: 'narmin@bemyguest.az', hireDate: '2025-07-01', bio: 'Хостес, встреча гостей и управление бронями.', emergencyContact: '+994 50 200 11 33', photo: '', department: 'Зал', roles: ['hostess'], passwordHash: hashPassword('hostess123'), pin: '7777', active: true, createdAt: '2026-12-01T08:00:00Z' },
  ];
}

// Symmetrical, collision-free floor zones & tables for interactive SVG map (viewBox 680x436)
const DEFAULT_FLOOR_ZONES = [
  { id: 'z-main', name: 'Основной зал', label: 'ОСНОВНОЙ ЗАЛ · У ОКНА', x: 24, y: 20, w: 516, h: 252, color: '#D8BC82', isDecor: false },
  { id: 'z-bar', name: 'Бар', label: 'БАР · КОФЕ · ЛАУНЖ', x: 562, y: 20, w: 94, h: 252, color: '#D8BC82', isDecor: true },
  { id: 'z-terrace', name: 'Терраса', label: 'ТЕРРАСА', x: 24, y: 292, w: 280, h: 126, color: '#4ADE80', isDecor: false },
  { id: 'z-vip', name: 'VIP Lounge', label: 'VIP LOUNGE', x: 324, y: 292, w: 216, h: 126, color: '#D8BC82', isDecor: false },
];

const INITIAL_TABLES = [
  { id: 't1', number: '1', capacity: 2, zone: 'Основной зал', shape: 'round', chairLayout: 'auto', rotation: 0, x: 52, y: 80, w: 68, h: 68, combinable: true, status: 'free', combinedWith: null },
  { id: 't2', number: '2', capacity: 2, zone: 'Основной зал', shape: 'round', chairLayout: 'auto', rotation: 0, x: 158, y: 80, w: 68, h: 68, combinable: true, status: 'green', combinedWith: null },
  { id: 't3', number: '3', capacity: 4, zone: 'Основной зал', shape: 'rect', chairLayout: 'top_bottom', rotation: 0, x: 266, y: 80, w: 102, h: 64, combinable: true, status: 'yellow', combinedWith: null },
  { id: 't4', number: '4', capacity: 4, zone: 'Основной зал', shape: 'rect', chairLayout: 'top_bottom', rotation: 0, x: 404, y: 80, w: 102, h: 64, combinable: true, status: 'free', combinedWith: null },
  { id: 't5', number: '5', capacity: 4, zone: 'Основной зал', shape: 'square', chairLayout: 'all_around', rotation: 0, x: 52, y: 186, w: 72, h: 64, combinable: true, status: 'red', combinedWith: null },
  { id: 't6', number: '6', capacity: 6, zone: 'Основной зал', shape: 'rect', chairLayout: 'top_bottom', rotation: 0, x: 162, y: 186, w: 128, h: 64, combinable: true, status: 'free', combinedWith: null },
  { id: 't7', number: '7', capacity: 4, zone: 'У окна', shape: 'oval', chairLayout: 'all_around', rotation: 0, x: 320, y: 186, w: 96, h: 62, combinable: false, status: 'green', combinedWith: null },
  { id: 't11', number: '11', capacity: 4, zone: 'Основной зал', shape: 'rect', chairLayout: 'top_bottom', rotation: 0, x: 438, y: 186, w: 84, h: 62, combinable: false, status: 'out_of_service', combinedWith: null },
  { id: 't8', number: '8', capacity: 2, zone: 'Терраса', shape: 'round', chairLayout: 'auto', rotation: 0, x: 54, y: 336, w: 62, h: 62, combinable: true, status: 'free', combinedWith: null },
  { id: 't9', number: '9', capacity: 4, zone: 'Терраса', shape: 'rect', chairLayout: 'top_bottom', rotation: 0, x: 162, y: 338, w: 108, h: 58, combinable: true, status: 'yellow', combinedWith: null },
  { id: 't10', number: '10', capacity: 8, zone: 'VIP Lounge', shape: 'booth', chairLayout: 'top_bottom', rotation: 0, x: 348, y: 338, w: 168, h: 58, combinable: false, status: 'free', combinedWith: null },
];

const OPEN_QUESTIONS = [
  { id: 'Q-10', title: 'Языки, валюта и часовой пояс', status: 'Открыто', detail: 'Сейчас в настройках установлено: RU/AZ/EN, валюта ₼ (AZN), Asia/Baku. Требует финального подтверждения владельца.' },
  { id: 'Q-11', title: 'Юридическая проверка (ПД, 18+, алкоголь/кальян)', status: 'Открыто', detail: 'Начать до этапа 2, завершить до этапа 3. Уточнить ограничения показа и рекламы для кальяна/алкоголя.' },
  { id: 'Q-17', title: 'Окончательная матрица ролей и прав', status: 'Открыто', detail: 'Текущая матрица хранится как редактируемые данные в разделе «Роли и права» (принцип минимальных прав).' },
  { id: 'Q-18', title: 'Выбор продакшн-стека и инфраструктуры', status: 'Открыто', detail: 'Текущая сборка — полнофункциональный прототип/MVP на Node.js с изолированным API.' },
  { id: 'CFG-ALLERGEN', title: 'Утверждение единого списка аллергенов', status: 'Открыто', detail: 'Владелец и шеф-повар должны утвердить справочник (сейчас 11 базовых аллергенов).' },
  { id: 'CFG-THRESHOLDS', title: 'Пороги SLA, удержание стола, порог большой компании, депозит', status: 'Открыто', detail: 'Все значения вынесены в настройки без правки кода.' },
  { id: 'CFG-POS', title: 'Выбор конкретной кассы (POS)', status: 'Открыто', detail: 'Подключён заменяемый слой интеграции (`posAdapter`).' },
  { id: 'CFG-AI', title: 'Выбор ИИ-провайдера и правила передачи данных', status: 'Открыто', detail: 'Встроен детерминированный модуль с отключением ИИ без влияния на бронь/заказ.' },
  { id: 'CFG-DICT', title: 'Утверждение быстрых тегов и справочника вкусов кальяна', status: 'Открыто', detail: 'Шеф, бармен и кальянщик утверждают окончательные списки.' },
];

const INITIAL_DOCUMENTS = [
  {
    id: 'doc-1',
    title: 'Технологические карты — Основное меню v2',
    department: 'Кухня',
    folder: 'Техкарты',
    version: 2,
    requiredPermission: 'documents.view',
    confidential: false,
    allowDownloadByDefault: false,
    allowCopyByDefault: false,
    approverRole: 'chef',
    retentionDays: 365,
    content: 'Сводка технологических карт кухни Be My Guest. Все аллергены подтверждаются подписью шеф-повара.',
    history: [
      { version: 1, createdAt: '2026-11-15T10:00:00Z', author: 'Эмин (Шеф-повар)', note: 'Первичная версия' },
      { version: 2, createdAt: '2026-12-18T14:30:00Z', author: 'Эмин (Шеф-повар)', note: 'Добавлены новые позиции пиццы и десертов' },
    ],
  },
  {
    id: 'doc-2',
    title: 'Регламент работы с аллергиями и SLA смены',
    department: 'Зал',
    folder: 'Регламенты',
    version: 1,
    requiredPermission: 'documents.view',
    confidential: false,
    allowDownloadByDefault: false,
    allowCopyByDefault: false,
    approverRole: 'floor_admin',
    retentionDays: 730,
    content: '1. Любой запрос с флагом аллергии блокирует приготовление до подтверждения шефом/старшим смены.\n2. При сбое связи — бумажный бланк и сверка смены после восстановления.\n3. При предзаказе: максимум 2 попытки связи, далее статус «Требует подтверждения при прибытии».',
    history: [
      { version: 1, createdAt: '2026-12-01T09:00:00Z', author: 'Лейла (Адм. зала)', note: 'Утверждено владельцем' },
    ],
  },
  {
    id: 'doc-3',
    title: 'Финансовый регламент и правила депозитов (закрытый)',
    department: 'Финансы',
    folder: 'Конфиденциально',
    version: 1,
    requiredPermission: 'finance.view',
    confidential: true,
    allowDownloadByDefault: false,
    allowCopyByDefault: false,
    approverRole: 'owner',
    retentionDays: 1825,
    content: 'КОНФИДЕНЦИАЛЬНО: Внутренний порядок учёта офлайн-депозитов, лимиты ручных корректировок чеков и порядок сверки с кассой.',
    history: [
      { version: 1, createdAt: '2026-12-05T11:00:00Z', author: 'Рустам (Владелец)', note: 'Ограниченный доступ: только руководство/финансы' },
    ],
  },
  {
    id: 'doc-4',
    title: 'Справочник вкусов и миксов кальянной',
    department: 'Кальянная',
    folder: 'Бар и кальянная',
    version: 1,
    requiredPermission: 'documents.view',
    confidential: false,
    allowDownloadByDefault: false,
    allowCopyByDefault: false,
    approverRole: 'manager',
    retentionDays: 365,
    content: 'Базовые линейки крепости (лёгкий, средний, крепкий), правила замены углей и проверки возраста 18+.',
    history: [
      { version: 1, createdAt: '2026-12-10T12:00:00Z', author: 'Камран (Кальянщик)', note: 'Начальный справочник' },
    ],
  },
];

function buildInitialState(menuItems, categories) {
  const now = new Date();
  const in30m = new Date(now.getTime() + 30 * 60000);
  const in45m = new Date(now.getTime() + 45 * 60000);
  const ago25m = new Date(now.getTime() - 25 * 60000);
  const ago10m = new Date(now.getTime() - 10 * 60000);
  const expires7d = new Date(now.getTime() + 7 * 86400000).toISOString();

  const todayISO = now.toISOString().slice(0, 10);
  const pad = (n) => String(n).padStart(2, '0');
  const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  const guestId = 'g-demo-1';

  return {
    settings: { ...DEFAULT_SETTINGS },
    allergens: ALLERGEN_LIST,
    quickTags: QUICK_TAGS,
    hookahFlavors: HOOKAH_FLAVORS,
    hookahStrengths: HOOKAH_STRENGTHS,
    allPermissions: ALL_PERMISSIONS,
    roles: DEFAULT_ROLES,
    staff: buildInitialStaff(),
    guests: [
      {
        id: guestId,
        phone: '+994501234567',
        name: 'Анар',
        passwordHash: hashPassword('guest123'),
        preferences: 'У окна, тихая зона',
        consentPD: true,
        consentAt: '2026-12-10T12:00:00Z',
        ageConfirmed18: true,
        createdAt: '2026-12-10T12:00:00Z',
        noShowCount: 0,
        deleted: false,
      },
    ],
    tables: INITIAL_TABLES,
    categories,
    menu: menuItems,
    recommendations: {
      items: ['m-41', 'm-26', 'm-90', 'm-127'], // Dumanlı steak, Qarışıq pizza, Moxito, Cappuccino
      approvedBy: 'Рустам (Владелец)',
      approvedAt: now.toISOString(),
      expiresAt: expires7d,
    },
    holds: [], // temporary 5-10 min table holds
    bookings: [
      {
        id: 'b-101',
        code: 'BMG-4821',
        guestId,
        guestName: 'Анар',
        phone: '+994501234567',
        phoneVerified: true,
        tableId: 't3',
        tableNumber: '3',
        date: todayISO,
        time: hhmm(in30m),
        durationMinutes: 120,
        guestsCount: 4,
        gracePeriodMinutes: 15,
        status: 'confirmed', // new | confirmed | arrived | completed | cancelled_guest | cancelled_venue | no_show
        preorderOrderId: 'o-201',
        notes: 'Праздничный ужин, возможна аллергия на орехи у одного гостя',
        deposit: { required: false, confirmed: false, amount: 0, confirmedBy: null, confirmedAt: null },
        contactAttempts: [],
        requiresArrivalConfirmation: false,
        source: 'guest',
        author: 'Анар',
        createdAt: ago25m.toISOString(),
        noShowNotified: false,
      },
      {
        id: 'b-102',
        code: 'BMG-7319',
        guestId: null,
        guestName: 'Сабина',
        phone: '+994559876543',
        phoneVerified: true,
        tableId: 't9',
        tableNumber: '9',
        date: todayISO,
        time: hhmm(in45m),
        durationMinutes: 120,
        guestsCount: 2,
        gracePeriodMinutes: 15,
        status: 'confirmed',
        preorderOrderId: null,
        notes: 'Терраса, без сквозняка',
        deposit: { required: true, confirmed: true, amount: 50, confirmedBy: 'Лейла (Адм. зала)', confirmedAt: ago25m.toISOString() },
        contactAttempts: [],
        requiresArrivalConfirmation: false,
        source: 'staff',
        author: 'Нармин (Хостес)',
        createdAt: ago25m.toISOString(),
        noShowNotified: false,
      },
      {
        id: 'b-103',
        code: 'BMG-5502',
        guestId: null,
        guestName: 'Тимур',
        phone: '+994702223344',
        phoneVerified: true,
        tableId: 't2',
        tableNumber: '2',
        date: todayISO,
        time: hhmm(ago25m),
        durationMinutes: 120,
        guestsCount: 2,
        gracePeriodMinutes: 15,
        status: 'arrived',
        preorderOrderId: null,
        notes: '',
        deposit: { required: false, confirmed: false, amount: 0, confirmedBy: null, confirmedAt: null },
        contactAttempts: [],
        requiresArrivalConfirmation: false,
        source: 'guest',
        author: 'Тимур',
        createdAt: new Date(now.getTime() - 90 * 60000).toISOString(),
        noShowNotified: false,
      },
    ],
    visits: [
      {
        id: 'v-101',
        tableId: 't2',
        tableNumber: '2',
        bookingId: 'b-103',
        guestId: null,
        guestName: 'Тимур',
        shiftName: getShiftName(now),
        status: 'active', // active | billing | closed
        arrivedAt: ago25m.toISOString(),
        closedAt: null,
        source: 'staff',
        author: 'Нармин (Хостес)',
        tableHistory: [{ tableId: 't2', tableNumber: '2', at: ago25m.toISOString(), by: 'Нармин (Хостес)' }],
      },
      {
        id: 'v-102',
        tableId: 't5',
        tableNumber: '5',
        bookingId: null,
        guestId: guestId,
        guestName: 'Анар',
        shiftName: getShiftName(now),
        status: 'billing',
        arrivedAt: new Date(now.getTime() - 75 * 60000).toISOString(),
        closedAt: null,
        source: 'staff',
        author: 'Айдан (Официант)',
        tableHistory: [{ tableId: 't5', tableNumber: '5', at: new Date(now.getTime() - 75 * 60000).toISOString(), by: 'Айдан (Официант)' }],
      },
      {
        id: 'v-103',
        tableId: 't7',
        tableNumber: '7',
        bookingId: null,
        guestId: null,
        guestName: 'Гости стола 7',
        shiftName: getShiftName(now),
        status: 'active',
        arrivedAt: ago10m.toISOString(),
        closedAt: null,
        source: 'staff',
        author: 'Айдан (Официант)',
        tableHistory: [{ tableId: 't7', tableNumber: '7', at: ago10m.toISOString(), by: 'Айдан (Официант)' }],
      },
      {
        id: 'v-past-1',
        tableId: 't4',
        tableNumber: '4',
        bookingId: null,
        guestId,
        guestName: 'Анар',
        shiftName: 'Вечер',
        status: 'closed',
        arrivedAt: '2026-12-19T19:00:00Z',
        closedAt: '2026-12-19T21:15:00Z',
        source: 'staff',
        author: 'Лейла (Адм. зала)',
        tableHistory: [{ tableId: 't4', tableNumber: '4', at: '2026-12-19T19:00:00Z', by: 'Лейла (Адм. зала)' }],
        usedDepartments: ['kitchen', 'bar', 'hookah', 'service'],
      },
    ],
    orders: [
      {
        id: 'o-201',
        visitId: null,
        bookingId: 'b-101',
        guestId,
        tableId: 't3',
        tableNumber: '3',
        kind: 'preorder', // preorder | dine_in
        source: 'guest', // guest | staff | preorder | pos
        author: 'Анар',
        orderComment: 'Пожалуйста, без орехов на столе',
        waiterAccepted: true,
        waiterAcceptedBy: 'Лейла (Адм. зала)',
        createdAt: ago25m.toISOString(),
        updatedAt: ago25m.toISOString(),
        allergyFlag: true,
        allergyConfirmed: false,
        allergyConfirmedBy: null,
        allergyConfirmedAt: null,
        items: [
          {
            lineId: 'l-1',
            menuId: 'm-44',
            name: 'Pestolu toyuqlu fettuccine',
            department: 'kitchen',
            unitPrice: 14.0,
            qty: 1,
            snapshotAllergens: ['gluten', 'dairy', 'nuts', 'eggs'],
            comment: 'Сильная аллергия на орехи, можно заменить соус?',
            tags: ['подать позже'],
            allergy: { allergens: ['nuts'], reaction: 'Отёк, требуется замена/подтверждение' },
            status: 'accepted', // accepted | in_progress | ready | served | cancelled
            cancelled: false,
            cancelReason: '',
            hookah: null,
          },
          {
            lineId: 'l-2',
            menuId: 'm-90',
            name: 'Manqo Portağal',
            department: 'bar',
            unitPrice: 9.0,
            qty: 2,
            snapshotAllergens: [],
            comment: '',
            tags: ['меньше сахара'],
            allergy: null,
            status: 'accepted',
            cancelled: false,
            cancelReason: '',
            hookah: null,
          },
        ],
      },
      {
        id: 'o-202',
        visitId: 'v-101',
        bookingId: 'b-103',
        guestId: null,
        tableId: 't2',
        tableNumber: '2',
        kind: 'dine_in',
        source: 'staff',
        author: 'Айдан (Официант)',
        orderComment: '',
        waiterAccepted: true,
        waiterAcceptedBy: 'Айдан (Официант)',
        createdAt: ago10m.toISOString(),
        updatedAt: ago10m.toISOString(),
        allergyFlag: false,
        allergyConfirmed: true,
        allergyConfirmedBy: null,
        allergyConfirmedAt: null,
        items: [
          {
            lineId: 'l-3',
            menuId: 'm-26',
            name: 'Qarışıq pizza',
            department: 'kitchen',
            unitPrice: 17.0,
            qty: 1,
            snapshotAllergens: ['gluten', 'dairy'],
            comment: 'Разрезать на 8 частей',
            tags: [],
            allergy: null,
            status: 'in_progress',
            cancelled: false,
            cancelReason: '',
            hookah: null,
          },
          {
            lineId: 'l-4',
            menuId: 'm-148',
            name: 'Qəlyan premium',
            department: 'hookah',
            unitPrice: 30.0,
            qty: 1,
            snapshotAllergens: [],
            comment: '',
            tags: ['средняя крепость'],
            allergy: null,
            status: 'in_progress',
            cancelled: false,
            cancelReason: '',
            hookah: { flavor: 'Манго–маракуйя', strength: 'Средний (5/10)', serveTime: 'Через 15 мин', needsCoals: true },
          },
        ],
      },
      {
        id: 'o-past-1',
        visitId: 'v-past-1',
        bookingId: null,
        guestId,
        tableId: 't4',
        tableNumber: '4',
        kind: 'dine_in',
        source: 'guest',
        author: 'Анар',
        openedById: 's-waiter',
        closedById: 's-admin',
        shiftName: 'Вечер',
        status: 'closed',
        orderComment: 'Всё понравилось',
        waiterAccepted: true,
        waiterAcceptedBy: 'Айдан (Официант)',
        createdAt: '2026-12-19T19:15:00Z',
        updatedAt: '2026-12-19T20:40:00Z',
        closedAt: '2026-12-19T21:10:00Z',
        allergyFlag: false,
        allergyConfirmed: true,
        allergyConfirmedBy: null,
        allergyConfirmedAt: null,
        items: [
          { lineId: 'l-p1', menuId: 'm-41', name: 'Dumanlı steak', categoryName: 'Əsas yeməklər', department: 'kitchen', unitPrice: 18.0, qty: 2, snapshotAllergens: ['dairy'], comment: '', tags: ['хорошая прожарка'], allergy: null, status: 'served', cancelled: false, cancelReason: '', hookah: null },
          { lineId: 'l-p2', menuId: 'm-127', name: 'Ice Mocha', categoryName: 'Qəhvələr', department: 'bar', unitPrice: 9.5, qty: 2, snapshotAllergens: ['dairy'], comment: '', tags: [], allergy: null, status: 'served', cancelled: false, cancelReason: '', hookah: null },
          { lineId: 'l-p3', menuId: 'm-148', name: 'Qəlyan premium', categoryName: 'Qelyan', department: 'hookah', unitPrice: 30.0, qty: 1, snapshotAllergens: [], comment: '', tags: [], allergy: null, status: 'served', cancelled: false, cancelReason: '', hookah: { flavor: 'Цитрус микс', strength: 'Средний (5/10)', serveTime: 'Сразу', needsCoals: false } },
        ],
      },
    ],
    requests: [
      {
        id: 'r-301',
        orderId: 'o-201',
        visitId: null,
        bookingId: 'b-101',
        guestId,
        tableNumber: '3',
        kind: 'preorder',
        tags: ['подать позже'],
        text: 'Сильная аллергия на орехи у гостя — пожалуйста, уточните возможность без песто',
        hasAllergy: true,
        status: 'received', // sent | received | read | confirmed | staff_will_contact
        readBy: null,
        readAt: null,
        confirmedBy: null,
        confirmedAt: null,
        createdAt: ago25m.toISOString(),
        source: 'guest',
      },
      {
        id: 'r-302',
        orderId: 'o-202',
        visitId: 'v-101',
        bookingId: 'b-103',
        guestId: null,
        tableNumber: '2',
        kind: 'dine_in',
        tags: ['меньше льда'],
        text: 'Пожалуйста, принесите воду комнатной температуры',
        hasAllergy: false,
        status: 'sent',
        readBy: null,
        readAt: null,
        confirmedBy: null,
        confirmedAt: null,
        createdAt: ago10m.toISOString(),
        source: 'guest',
      },
    ],
    checks: [
      {
        id: 'chk-1',
        visitId: 'v-102',
        tableNumber: '5',
        total: 64.0,
        manualAdjustments: [],
        source: 'pos',
        status: 'open',
        createdAt: new Date(now.getTime() - 70 * 60000).toISOString(),
      },
      {
        id: 'chk-2',
        visitId: 'v-past-1',
        tableNumber: '4',
        total: 85.0,
        paymentMethod: 'card',
        refunds: [],
        manualAdjustments: [],
        source: 'pos',
        status: 'paid',
        createdAt: '2026-12-19T21:10:00Z',
        closedAt: '2026-12-19T21:10:00Z',
      },
    ],
    reviews: [
      {
        id: 'rev-1',
        visitId: 'v-past-1',
        guestId,
        shiftName: 'Вечер',
        ratings: { kitchen: 5, bar: 4, hookah: 5, service: 5 },
        comment: 'Отличный дымный стейк и внимательное обслуживание!',
        consentPublish: true,
        displayName: 'Анар',
        isAnonymous: false,
        moderationStatus: 'published', // published | hidden
        hiddenReason: '',
        venueReply: 'Спасибо за тёплый отзыв! Будем рады видеть вас снова.',
        venueReplyBy: 'Рустам (Владелец)',
        venueReplyAt: '2026-12-20T09:00:00Z',
        edited: false,
        deletedByGuest: false,
        createdAt: '2026-12-19T22:00:00Z',
        updatedAt: '2026-12-19T22:00:00Z',
      },
      {
        id: 'rev-2',
        visitId: 'v-seed-old',
        guestId: null,
        shiftName: 'День',
        ratings: { kitchen: 4, bar: 5, service: 4 },
        comment: 'Очень вкусный лимонад и быстрая подача.',
        consentPublish: true,
        displayName: 'Гость',
        isAnonymous: true,
        moderationStatus: 'published',
        hiddenReason: '',
        venueReply: null,
        venueReplyBy: null,
        venueReplyAt: null,
        edited: false,
        deletedByGuest: false,
        createdAt: '2026-12-18T15:30:00Z',
        updatedAt: '2026-12-18T15:30:00Z',
      },
    ],
    documents: INITIAL_DOCUMENTS,
    documentAccessRequests: [],
    smsOutbox: [], // simulated SMS codes (for phone verification & 2FA demo)
    auditLog: [
      {
        id: 'aud-1',
        action: 'system.initialized',
        entity: 'system',
        entityId: 'bmg-v1',
        actor: 'Система',
        actorId: 'system',
        source: 'system',
        reason: 'Первичная инициализация платформы BMG с меню Be My Guest',
        details: { menuCount: menuItems.length, tablesCount: INITIAL_TABLES.length },
        createdAt: now.toISOString(),
      },
    ],
    openQuestions: OPEN_QUESTIONS,
    reconciliations: [],
    posSyncLog: [
      { id: 'pos-1', at: now.toISOString(), adapter: 'MockPOSAdapter', status: 'ok', summary: `Импортировано ${menuItems.length} позиций меню (источник: касса)` },
    ],
    waitlist: [],
    notifications: [],
    guestNotes: {
      [guestId]: [
        { id: 'gn-1', text: 'Предпочитает столы у окна и подачу напитков сразу.', by: 'Лейла (Адм. зала)', at: ago25m.toISOString() },
      ],
    },
    heroSlides: [
      {
        id: 'hs-1',
        badge: 'Выбор шефа',
        title: 'Dumanlı steak',
        subtitle: 'Авторский дымный стейк из нежной говядины с розмарином — идеально к вечернему лаунжу.',
        ctaText: 'Смотреть в меню',
        ctaTarget: 'menu',
        menuId: 'm-41',
        image: 'https://img.postershop.me/6a6069c28928af0e78d4bf9e/2f4cff43-a85c-472e-a58f-2720a8e69742-image.jpeg',
        active: true,
        order: 1,
      },
      {
        id: 'hs-2',
        badge: 'Хит бара',
        title: 'Освежающие лимонады и кофе',
        subtitle: 'Manqo Portağal, Ice Mocha, Hario V60 и авторские миксы каждый день.',
        ctaText: 'Выбрать напиток',
        ctaTarget: 'menu',
        categoryId: 'c13838',
        image: 'https://img.postershop.me/6a6069c28928af0e78d4bf9e/2ba3f047-9d52-410a-a7be-65dbe78545b1-image.png',
        active: true,
        order: 2,
      },
      {
        id: 'hs-3',
        badge: 'Бронирование',
        title: 'Вечер в Be My Guest',
        subtitle: 'Выберите удобный стол на интерактивной схеме зала и добавьте предзаказ заранее.',
        ctaText: 'Забронировать стол',
        ctaTarget: 'booking',
        image: 'https://img.postershop.me/6a6069c28928af0e78d4bf9e/0d90e58b-c7cb-4c8a-a504-a5a059148ec6-image.jpeg',
        active: true,
        order: 3,
      },
    ],
    // Internal messenger: channels ('general' | 'kitchen' | 'bar' | 'hookah' | 'hall') AND direct messages ('dm:<idA>:<idB>')
    messages: [
      { id: 'msg-1', threadType: 'channel', channel: 'general', senderId: 's-owner', senderName: 'Рустам (Владелец)', senderRole: 'owner', text: 'Команда, сегодня плотная вечерняя посадка. Особое внимание столу №3 — предзаказ с аллергией на орехи!', at: new Date(now.getTime() - 40 * 60000).toISOString(), readBy: ['s-owner', 's-admin'] },
      { id: 'msg-2', threadType: 'channel', channel: 'kitchen', senderId: 's-waiter', senderName: 'Айдан (Официант)', senderRole: 'waiter', text: 'По столу №2 пиццу просят нарезать на 8 частей.', at: new Date(now.getTime() - 18 * 60000).toISOString(), readBy: ['s-waiter'] },
      { id: 'msg-3', threadType: 'channel', channel: 'bar', senderId: 's-bar', senderName: 'Орхан (Бармен)', senderRole: 'bartender', text: 'Мята и манго пополнены, всё готово к пику.', at: new Date(now.getTime() - 12 * 60000).toISOString(), readBy: ['s-bar'] },
      { id: 'msg-4', threadType: 'channel', channel: 'hall', senderId: 's-hostess', senderName: 'Нармин (Хостес)', senderRole: 'hostess', text: 'Стол №9 подтверждён на +45 мин, депозит отмечен.', at: new Date(now.getTime() - 8 * 60000).toISOString(), readBy: ['s-hostess'] },
      { id: 'msg-5', threadType: 'dm', participants: ['s-admin', 's-owner'], senderId: 's-admin', senderName: 'Лейла (Адм. зала)', senderRole: 'floor_admin', recipientId: 's-owner', text: 'Рустам, уточните по лимиту предзаказов на пятницу — оставляем 6 на слот?', at: new Date(now.getTime() - 15 * 60000).toISOString(), readBy: ['s-admin'] },
      { id: 'msg-6', threadType: 'dm', participants: ['s-chef', 's-waiter'], senderId: 's-chef', senderName: 'Эмин (Шеф-повар)', senderRole: 'chef', recipientId: 's-waiter', text: 'По столу №3 (BMG-4821) уточни у гостя степень реакции на орехи перед стартом.', at: new Date(now.getTime() - 9 * 60000).toISOString(), readBy: ['s-chef'] },
    ],
    // External Guest <-> Venue threads
    guestThreads: [
      {
        id: 'gt-101',
        guestId,
        guestName: 'Анар',
        phoneMasked: '•••• 4567',
        tableNumber: '3',
        bookingCode: 'BMG-4821',
        orderId: 'o-201',
        unreadForStaff: 1,
        unreadForGuest: 0,
        updatedAt: new Date(now.getTime() - 6 * 60000).toISOString(),
        messages: [
          { id: 'gm-1', sender: 'guest', senderName: 'Анар', text: 'Здравствуйте! Мы можем опоздать минут на 10 по брони BMG-4821.', at: new Date(now.getTime() - 20 * 60000).toISOString() },
          { id: 'gm-2', sender: 'staff', senderName: 'Лейла (Адм. зала)', text: 'Здравствуйте, Анар! Конечно, стол №3 удержим для вас до 15 минут без проблем.', at: new Date(now.getTime() - 18 * 60000).toISOString() },
          { id: 'gm-3', sender: 'guest', senderName: 'Анар', text: 'Спасибо! И ещё уточнение: у гостя сильная аллергия на орехи, пометил в предзаказе.', at: new Date(now.getTime() - 6 * 60000).toISOString() },
        ],
      },
    ],
    // Historical stats left empty in production analytics (Analytics v2.1: zero fabricated data!)
    historicalStats: [],
    schedules: [
      { id: 'sch-1', staffId: 's-waiter', staffName: 'Айдан (Официант)', role: 'waiter', date: todayISO, start: '12:00', end: '22:00', type: 'work', status: 'published', note: 'Основной зал' },
      { id: 'sch-2', staffId: 's-chef', staffName: 'Эмин (Шеф-повар)', role: 'chef', date: todayISO, start: '11:00', end: '23:00', type: 'work', status: 'published', note: 'Кухня' },
      { id: 'sch-3', staffId: 's-bar', staffName: 'Орхан (Бармен)', role: 'bartender', date: todayISO, start: '14:00', end: '02:00', type: 'work', status: 'published', note: 'Бар (через полночь)' },
      { id: 'sch-4', staffId: 's-hookah', staffName: 'Камран (Кальянщик)', role: 'hookah_master', date: todayISO, start: '16:00', end: '02:00', type: 'work', status: 'published', note: 'Кальянная' },
      { id: 'sch-5', staffId: 's-hostess', staffName: 'Нармин (Хостес)', role: 'hostess', date: todayISO, start: '13:00', end: '23:00', type: 'work', status: 'draft', note: 'Черновик графика' },
    ],
    timeLogs: [
      { id: 'tl-1', staffId: 's-waiter', staffName: 'Айдан (Официант)', businessDate: todayISO, clockIn: new Date(now.getTime() - 180 * 60000).toISOString(), clockOut: null, breaks: [], status: 'active', offlineMarked: false, history: [] },
      { id: 'tl-2', staffId: 's-chef', staffName: 'Эмин (Шеф-повар)', businessDate: todayISO, clockIn: new Date(now.getTime() - 210 * 60000).toISOString(), clockOut: null, breaks: [], status: 'active', offlineMarked: false, history: [] },
    ],
    antiFraudLog: [],
    cashShifts: [],
  };
}

function buildRealHistoryRecords(now) {
  const records = [];
  const sampleDepts = [
    { name: 'Dumanlı steak', dept: 'kitchen', price: 18 },
    { name: 'Qarışıq pizza', dept: 'kitchen', price: 17 },
    { name: 'Pestolu toyuqlu fettuccine', dept: 'kitchen', price: 14 },
    { name: 'Be My Burger dana əti ilə', dept: 'kitchen', price: 15 },
    { name: 'Toyuqlu Sezar salatı', dept: 'kitchen', price: 13 },
    { name: 'Manqo Portağal', dept: 'bar', price: 9 },
    { name: 'Ice Mocha', dept: 'bar', price: 9.5 },
    { name: 'Moxito', dept: 'bar', price: 9 },
    { name: 'Cappuccino', dept: 'bar', price: 8 },
    { name: 'Qəlyan premium', dept: 'hookah', price: 30 },
  ];
  const dayMultipliers = [1.0, 0.85, 0.72, 0.9, 1.35, 1.45, 1.15, 0.78, 0.68, 0.82, 0.95, 1.25, 1.4, 1.05];
  for (let d = 1; d <= 13; d++) {
    const dt = new Date(now.getTime() - d * 86400000);
    const dateISO = dt.toISOString().slice(0, 10);
    const mult = dayMultipliers[d % dayMultipliers.length];
    const orderCount = Math.round(14 * mult);
    let revKitchen = 0, revBar = 0, revHookah = 0;
    const itemCounts = {};
    const hourly = [0, 0, 1, 2, 3, 4, 5, 4, 2]; // 13..23
    for (let i = 0; i < orderCount; i++) {
      const pickA = sampleDepts[(i + d) % 5];
      const pickB = sampleDepts[5 + ((i + d) % 4)];
      const addHookah = (i + d) % 3 === 0;
      revKitchen += pickA.price;
      revBar += pickB.price;
      itemCounts[pickA.name] = (itemCounts[pickA.name] || 0) + 1;
      itemCounts[pickB.name] = (itemCounts[pickB.name] || 0) + 1;
      if (addHookah) {
        revHookah += 30;
        itemCounts['Qəlyan premium'] = (itemCounts['Qəlyan premium'] || 0) + 1;
      }
      hourly[i % hourly.length] += 1;
    }
    records.push({
      date: dateISO,
      orders: orderCount,
      bookings: Math.round(orderCount * 0.42),
      noShows: d % 4 === 0 ? 1 : 0,
      revKitchen: Number(revKitchen.toFixed(2)),
      revBar: Number(revBar.toFixed(2)),
      revHookah: Number(revHookah.toFixed(2)),
      revenue: Number((revKitchen + revBar + revHookah).toFixed(2)),
      avgRating: Number((4.5 + ((d * 3) % 5) * 0.1).toFixed(1)),
      itemCounts,
      hourly,
      recConversions: Math.round(orderCount * 0.28),
    });
  }
  return records;
}

function getShiftName(date) {
  const h = date.getHours();
  if (h < 12) return 'Утро';
  if (h < 17) return 'День';
  return 'Вечер';
}

module.exports = {
  hashPassword,
  verifyPassword,
  DEFAULT_SETTINGS,
  ALLERGEN_LIST,
  QUICK_TAGS,
  HOOKAH_FLAVORS,
  HOOKAH_STRENGTHS,
  ALL_PERMISSIONS,
  DEFAULT_ROLES,
  OPEN_QUESTIONS,
  DEFAULT_FLOOR_ZONES,
  INITIAL_TABLES,
  buildInitialState,
  getShiftName,
};
