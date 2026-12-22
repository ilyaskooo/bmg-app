// Integer money (qepik = 1/100 AZN) & Asia/Baku operational day helpers (Analytics v2.1)

const DEFAULT_TZ = 'Asia/Baku';
const DEFAULT_BUSINESS_DAY_START = '06:00';

function toQepik(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

function fromQepik(qepik) {
  return Number((Math.round(Number(qepik || 0)) / 100).toFixed(2));
}

function formatAZN(qepik, currency = 'AZN') {
  return `${(Math.round(Number(qepik || 0)) / 100).toFixed(2)} ${currency}`;
}

// Extract local date/time parts in the venue timezone (default Asia/Baku)
function getLocalParts(isoOrDate, tz = DEFAULT_TZ) {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return null;
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = {};
  for (const p of fmt.formatToParts(d)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const hour = Number(parts.hour === '24' ? 0 : parts.hour);
  const minute = Number(parts.minute);
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour,
    minute,
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    timeStr: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    dayMinutes: hour * 60 + minute,
  };
}

function parseHHMM(str, fallback = 360) {
  const m = String(str || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  return Math.max(0, Math.min(23, Number(m[1]))) * 60 + Math.max(0, Math.min(59, Number(m[2])));
}

function addDaysStr(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

function daysBetween(startStr, endStr) {
  const a = new Date(startStr + 'T12:00:00Z').getTime();
  const b = new Date(endStr + 'T12:00:00Z').getTime();
  return Math.round((b - a) / 86400000) + 1;
}

// Operational business day (e.g. 01:30 Saturday belongs to Friday if businessDayStart = 06:00)
function getBusinessDate(isoOrDate, tz = DEFAULT_TZ, businessDayStart = DEFAULT_BUSINESS_DAY_START) {
  const parts = getLocalParts(isoOrDate, tz);
  if (!parts) return null;
  const startMin = parseHHMM(businessDayStart, 360);
  if (parts.dayMinutes < startMin) {
    return addDaysStr(parts.dateStr, -1);
  }
  return parts.dateStr;
}

function formatUpdatedAt(isoOrDate = new Date(), tz = DEFAULT_TZ) {
  const p = getLocalParts(isoOrDate, tz);
  if (!p) return '';
  return `${String(p.day).padStart(2, '0')}.${String(p.month).padStart(2, '0')}.${p.year} ${p.timeStr} (${tz})`;
}

function isValidDateStr(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(s + 'T12:00:00Z').getTime());
}

// Resolve requested period + equal-length comparison window
function resolvePeriodRange(periodInput, { from, to, now = new Date(), tz = DEFAULT_TZ, businessDayStart = DEFAULT_BUSINESS_DAY_START } = {}) {
  const todayBiz = getBusinessDate(now, tz, businessDayStart);
  const nowParts = getLocalParts(now, tz);
  const [y, m] = todayBiz.split('-').map(Number);

  // Normalize aliases
  const norm = {
    day: 'today',
    today: 'today',
    yesterday: 'yesterday',
    week: '7d',
    '7d': '7d',
    month: '30d',
    '30d': '30d',
    this_month: 'this_month',
    prev_month: 'prev_month',
    quarter: 'quarter',
    year: 'year',
    custom: 'custom',
  }[String(periodInput || '7d')] || '7d';

  let start = todayBiz;
  let end = todayBiz;
  let prevStart = addDaysStr(todayBiz, -7);
  let prevEnd = addDaysStr(todayBiz, -7);
  let label = 'Сегодня';
  let compareLabel = 'к тому же дню прошлой недели';
  let partialCutoffMinutes = null;
  let error = null;

  if (norm === 'today') {
    start = todayBiz;
    end = todayBiz;
    prevStart = addDaysStr(todayBiz, -7);
    prevEnd = prevStart;
    label = `Сегодня (${todayBiz})`;
    const startMin = parseHHMM(businessDayStart, 360);
    partialCutoffMinutes = (nowParts.dayMinutes - startMin + 1440) % 1440;
    compareLabel = `к ${prevStart} до ${nowParts.timeStr}`;
  } else if (norm === 'yesterday') {
    start = addDaysStr(todayBiz, -1);
    end = start;
    prevStart = addDaysStr(start, -7);
    prevEnd = prevStart;
    label = `Вчера (${start})`;
    compareLabel = `к ${prevStart}`;
  } else if (norm === '7d') {
    end = todayBiz;
    start = addDaysStr(todayBiz, -6);
    prevEnd = addDaysStr(start, -1);
    prevStart = addDaysStr(prevEnd, -6);
    label = `7 дней (${start} — ${end})`;
    compareLabel = `к предыдущим 7 дням (${prevStart} — ${prevEnd})`;
  } else if (norm === '30d') {
    end = todayBiz;
    start = addDaysStr(todayBiz, -29);
    prevEnd = addDaysStr(start, -1);
    prevStart = addDaysStr(prevEnd, -29);
    label = `30 дней (${start} — ${end})`;
    compareLabel = `к предыдущим 30 дням (${prevStart} — ${prevEnd})`;
  } else if (norm === 'this_month') {
    start = `${y}-${String(m).padStart(2, '0')}-01`;
    end = todayBiz;
    const len = daysBetween(start, end);
    const prevMonthEndDate = new Date(Date.UTC(y, m - 1, 0, 12, 0, 0));
    const py = prevMonthEndDate.getUTCFullYear();
    const pm = prevMonthEndDate.getUTCMonth() + 1;
    const prevMonthMaxDays = prevMonthEndDate.getUTCDate();
    prevStart = `${py}-${String(pm).padStart(2, '0')}-01`;
    const cmpLen = Math.min(len, prevMonthMaxDays);
    prevEnd = addDaysStr(prevStart, cmpLen - 1);
    label = `Текущий месяц (${start} — ${end})`;
    compareLabel = cmpLen < len
      ? `к ${prevStart} — ${prevEnd} (прошлый месяц короче: ${cmpLen} дн.)`
      : `к аналогичным ${len} дн. прошлого месяца`;
  } else if (norm === 'prev_month') {
    const pmEndDt = new Date(Date.UTC(y, m - 1, 0, 12, 0, 0));
    const py = pmEndDt.getUTCFullYear();
    const pm = pmEndDt.getUTCMonth() + 1;
    const daysInPm = pmEndDt.getUTCDate();
    start = `${py}-${String(pm).padStart(2, '0')}-01`;
    end = `${py}-${String(pm).padStart(2, '0')}-${String(daysInPm).padStart(2, '0')}`;
    const ppmEndDt = new Date(Date.UTC(py, pm - 1, 0, 12, 0, 0));
    prevStart = `${ppmEndDt.getUTCFullYear()}-${String(ppmEndDt.getUTCMonth() + 1).padStart(2, '0')}-01`;
    prevEnd = addDaysStr(prevStart, Math.min(daysInPm, ppmEndDt.getUTCDate()) - 1);
    label = `Прошлый месяц (${start} — ${end})`;
    compareLabel = `к ${prevStart} — ${prevEnd}`;
  } else if (norm === 'quarter') {
    const q = Math.floor((m - 1) / 3);
    const qStartM = q * 3 + 1;
    start = `${y}-${String(qStartM).padStart(2, '0')}-01`;
    end = todayBiz;
    const len = Math.max(1, daysBetween(start, end));
    prevEnd = addDaysStr(start, -1);
    prevStart = addDaysStr(prevEnd, -(len - 1));
    label = `Квартал Q${q + 1} ${y} (${start} — ${end})`;
    compareLabel = `к предыдущим ${len} дн. (${prevStart} — ${prevEnd})`;
  } else if (norm === 'year') {
    start = `${y}-01-01`;
    end = todayBiz;
    const len = Math.max(1, daysBetween(start, end));
    prevEnd = addDaysStr(start, -1);
    prevStart = addDaysStr(prevEnd, -(len - 1));
    label = `Год ${y} (${start} — ${end})`;
    compareLabel = `к предыдущим ${len} дн. (${prevStart} — ${prevEnd})`;
  } else if (norm === 'custom') {
    if (!isValidDateStr(from) || !isValidDateStr(to)) {
      error = 'Укажите корректные даты Начало и Конец (YYYY-MM-DD)';
    } else if (from > to) {
      error = 'Дата начала не может быть позже даты окончания';
    } else {
      const len = daysBetween(from, to);
      if (len > 366) {
        error = 'Максимальная длина произвольного диапазона — 366 дней';
      } else {
        start = from;
        end = to;
        prevEnd = addDaysStr(start, -1);
        prevStart = addDaysStr(prevEnd, -(len - 1));
        label = `Период (${start} — ${end})`;
        compareLabel = `к предыдущим ${len} дн. (${prevStart} — ${prevEnd})`;
      }
    }
  }

  return {
    period: norm,
    start,
    end,
    days: error ? 0 : daysBetween(start, end),
    prevStart,
    prevEnd,
    label,
    compareLabel,
    partialCutoffMinutes,
    tz,
    businessDayStart,
    todayBiz,
    error,
  };
}

// Formula-injection safe CSV cell escaping (Analytics v2.1 Section 10)
function csvCell(val) {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

function buildSafeCSV(headers, rows) {
  const lines = [headers.map(csvCell).join(';'), ...rows.map((r) => r.map(csvCell).join(';'))];
  return '\uFEFF' + lines.join('\n');
}

function weekdayLabelRu(dateStr) {
  const names = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  return names[new Date(dateStr + 'T12:00:00Z').getUTCDay()];
}

module.exports = {
  DEFAULT_TZ,
  DEFAULT_BUSINESS_DAY_START,
  toQepik,
  fromQepik,
  formatAZN,
  getLocalParts,
  parseHHMM,
  addDaysStr,
  daysBetween,
  getBusinessDate,
  formatUpdatedAt,
  isValidDateStr,
  resolvePeriodRange,
  csvCell,
  buildSafeCSV,
  weekdayLabelRu,
};
