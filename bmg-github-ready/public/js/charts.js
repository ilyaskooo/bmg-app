// Enhanced Pure SVG Chart Suite for BMG CRM (with gridlines, average lines, interactive tooltips, sparklines, heatmap, gauge, stacked bars & funnel)
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Shared floating interactive tooltip + delegated click drilldown handler
  let tipEl = null;
  let drillHandler = null;
  function ensureTip() {
    if (tipEl) return tipEl;
    tipEl = document.createElement('div');
    tipEl.id = 'bmg-chart-tip';
    tipEl.className = 'chart-tip';
    document.body.appendChild(tipEl);
    document.addEventListener('pointermove', (e) => {
      const target = e.target?.closest?.('[data-tip]');
      if (!target) { tipEl.style.opacity = '0'; return; }
      tipEl.innerHTML = target.getAttribute('data-tip');
      tipEl.style.opacity = '1';
      const pad = 14;
      let left = e.clientX + pad;
      let top = e.clientY - tipEl.offsetHeight - 10;
      if (left + tipEl.offsetWidth > window.innerWidth - 10) left = e.clientX - tipEl.offsetWidth - pad;
      if (top < 10) top = e.clientY + pad;
      tipEl.style.left = `${left}px`;
      tipEl.style.top = `${top}px`;
    });
    document.addEventListener('pointerdown', (e) => {
      if (!e.target?.closest?.('[data-tip]')) tipEl.style.opacity = '0';
    });
    document.addEventListener('click', (e) => {
      const el = e.target?.closest?.('[data-drill-type]');
      if (!el || !drillHandler) return;
      tipEl.style.opacity = '0';
      drillHandler({
        type: el.getAttribute('data-drill-type'),
        value: el.getAttribute('data-drill-value') || '',
        extra: el.getAttribute('data-drill-extra') || '',
      });
    });
    return tipEl;
  }

  function niceMax(val) {
    if (val <= 0) return 10;
    const pow = Math.pow(10, Math.floor(Math.log10(val)));
    const f = val / pow;
    if (f <= 1.2) return 1.2 * pow;
    if (f <= 2) return 2 * pow;
    if (f <= 2.5) return 2.5 * pow;
    if (f <= 5) return 5 * pow;
    return 10 * pow;
  }

  function fmtShort(v) {
    const n = Number(v || 0);
    if (n >= 10000) return (n / 1000).toFixed(0) + 'k';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
    return Number.isInteger(n) ? String(n) : n.toFixed(1);
  }

  window.BMG_CHARTS = {
    initTooltips: ensureTip,
    onDrill(fn) { ensureTip(); drillHandler = fn; },

    // Inline KPI Sparkline
    sparkline(values, { color = '#D8BC82', width = 92, height = 28 } = {}) {
      if (!values || values.length < 2) return '';
      const max = Math.max(...values);
      const min = Math.min(...values);
      const span = Math.max(0.001, max - min);
      const pts = values.map((v, i) => [
        (i * (width - 4)) / (values.length - 1) + 2,
        height - 4 - ((v - min) / span) * (height - 8),
      ]);
      const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
      const last = pts[pts.length - 1];
      return `
        <svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="display:block;overflow:visible;flex-shrink:0" aria-hidden="true">
          <path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.9"/>
          <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.8" fill="${color}"/>
        </svg>`;
    },

    // Stacked Daily Revenue Bar Chart (Kitchen / Bar / Hookah + Avg reference line + Tooltips)
    stackedBar(items, { avgLine = 0, currency = '₼', height = 215, deptFilter = 'all' } = {}) {
      ensureTip();
      if (!items || !items.length) return '<div class="muted small">Нет данных за период</div>';
      const w = 560;
      const h = height;
      const padL = 42;
      const padR = 14;
      const padB = 30;
      const padT = 24;
      const plotW = w - padL - padR;
      const plotH = h - padB - padT;
      const maxRaw = Math.max(avgLine || 0, ...items.map((x) => Number(deptFilter === 'all' ? (x.kitchen + x.bar + x.hookah) : x.revenue) || 0));
      const max = niceMax(maxRaw * 1.12);
      const colW = plotW / items.length;
      const bw = Math.min(38, colW * 0.62);

      const gridTicks = [0, 0.25, 0.5, 0.75, 1];
      const gridSvg = gridTicks.map((t) => {
        const y = h - padB - t * plotH;
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="rgba(216,188,130,${t === 0 ? '0.28' : '0.09'})" stroke-dasharray="${t === 0 ? '' : '3 4'}"/>
          <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="rgba(245,241,232,0.48)" font-size="9.5">${fmtShort(max * t)}</text>`;
      }).join('');

      const avgY = avgLine > 0 ? h - padB - Math.min(1, avgLine / max) * plotH : null;

      const barsSvg = items.map((it, i) => {
        const k = Number(it.kitchen || 0);
        const b = Number(it.bar || 0);
        const hk = Number(it.hookah || 0);
        const tot = deptFilter === 'all' ? (k + b + hk) : Number(it.revenue || 0);
        const x = padL + i * colW + (colW - bw) / 2;
        const tip = esc(`<strong>${it.label}</strong><br>Выручка: <b>${tot.toFixed(0)} ${currency}</b><br>Заказов: ${it.orders} · ср. чек ${Number(it.avgCheck || 0).toFixed(1)} ${currency}${deptFilter === 'all' ? `<br><span style="color:#D8BC82">●</span> Кухня: ${k.toFixed(0)} ${currency}<br><span style="color:#4ADE80">●</span> Бар: ${b.toFixed(0)} ${currency}<br><span style="color:#60A5FA">●</span> Кальян: ${hk.toFixed(0)} ${currency}` : ''}<br><span style="color:#D8BC82;font-size:10px">▸ Нажмите для записей БД</span>`);
        const isLast = i === items.length - 1;
        let segs = '';
        if (deptFilter === 'all') {
          let curY = h - padB;
          const parts = [
            { v: k, col: '#D8BC82' },
            { v: b, col: '#4ADE80' },
            { v: hk, col: '#60A5FA' },
          ].filter((p) => p.v > 0);
          parts.forEach((p, pi) => {
            const ph = Math.max(2, (p.v / max) * plotH);
            curY -= ph;
            const rTop = pi === parts.length - 1 ? 5 : 1;
            segs += `<rect x="${x.toFixed(1)}" y="${curY.toFixed(1)}" width="${bw.toFixed(1)}" height="${ph.toFixed(1)}" rx="${rTop}" fill="${p.col}" opacity="${isLast ? 1 : 0.82}"/>`;
          });
        } else {
          const singleCol = deptFilter === 'bar' ? '#4ADE80' : deptFilter === 'hookah' ? '#60A5FA' : '#D8BC82';
          const ph = Math.max(3, (tot / max) * plotH);
          segs = `<rect x="${x.toFixed(1)}" y="${(h - padB - ph).toFixed(1)}" width="${bw.toFixed(1)}" height="${ph.toFixed(1)}" rx="6" fill="${singleCol}" opacity="${isLast ? 1 : 0.78}"/>`;
        }
        const topY = h - padB - (tot / max) * plotH;
        const showLbl = items.length <= 10 || i % 2 === 0 || isLast;
        return `
          <g class="chart-hit" data-tip="${tip}" data-drill-type="day" data-drill-value="${esc(it.date || '')}">
            <rect x="${(padL + i * colW).toFixed(1)}" y="${padT}" width="${colW.toFixed(1)}" height="${plotH}" fill="transparent"/>
            ${segs}
            ${(items.length <= 8 || isLast || tot === maxRaw) ? `<text x="${(x + bw / 2).toFixed(1)}" y="${(topY - 5).toFixed(1)}" text-anchor="middle" fill="${isLast ? '#F5F1E8' : '#D8BC82'}" font-size="9.5" font-weight="700">${fmtShort(tot)}</text>` : ''}
            ${showLbl ? `<text x="${(x + bw / 2).toFixed(1)}" y="${h - 10}" text-anchor="middle" fill="${isLast ? '#F5F1E8' : 'rgba(245,241,232,0.58)'}" font-size="9.5" font-weight="${isLast ? '700' : '400'}">${esc(it.label)}</text>` : ''}
          </g>`;
      }).join('');

      const avgSvg = avgY !== null ? `
        <line x1="${padL}" y1="${avgY.toFixed(1)}" x2="${w - padR}" y2="${avgY.toFixed(1)}" stroke="#F5C542" stroke-width="1.3" stroke-dasharray="5 4" opacity="0.8"/>
        <rect x="${w - padR - 74}" y="${(avgY - 16).toFixed(1)}" width="74" height="15" rx="4" fill="#081C14" stroke="rgba(245,197,66,0.4)"/>
        <text x="${w - padR - 37}" y="${(avgY - 5).toFixed(1)}" text-anchor="middle" fill="#F5C542" font-size="8.8" font-weight="700">ср. ${fmtShort(avgLine)} ${currency}</text>` : '';

      const legend = deptFilter === 'all' ? `
        <div class="chart-legend">
          <span><i class="dot" style="background:#D8BC82"></i>Кухня</span>
          <span><i class="dot" style="background:#4ADE80"></i>Бар</span>
          <span><i class="dot" style="background:#60A5FA"></i>Кальянная</span>
          ${avgLine > 0 ? `<span><i class="dash-line"></i>Среднее за период</span>` : ''}
        </div>` : '';

      return `
        ${legend}
        <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block" role="img">
          ${gridSvg}
          ${barsSvg}
          ${avgSvg}
        </svg>`;
    },

    // Smooth Area / Line Chart with Gridlines, Peak Callout & Interactive Hover Points
    area(items, { valueKey = 'pct', labelKey = 'label', color = '#4ADE80', maxVal = null, minVal = 0, suffix = '', height = 180, showAvg = true, drillType = 'hour' } = {}) {
      ensureTip();
      if (!items || items.length < 2) return '<div class="muted small">Недостаточно данных</div>';
      const w = 520;
      const h = height;
      const padL = 38;
      const padR = 16;
      const padB = 28;
      const padT = 22;
      const plotW = w - padL - padR;
      const plotH = h - padB - padT;
      const vals = items.map((x) => Number(x[valueKey] || 0));
      const max = maxVal != null ? maxVal : niceMax(Math.max(...vals) * 1.15);
      const min = minVal;
      const span = Math.max(0.01, max - min);
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      const peakIdx = vals.indexOf(Math.max(...vals));

      const pts = items.map((it, i) => [
        padL + (i * plotW) / (items.length - 1),
        h - padB - ((Number(it[valueKey] || 0) - min) / span) * plotH,
      ]);

      // Smooth Catmull-like quadratic curve
      let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1];
        const curr = pts[i];
        const mx = (prev[0] + curr[0]) / 2;
        d += ` C${mx.toFixed(1)},${prev[1].toFixed(1)} ${mx.toFixed(1)},${curr[1].toFixed(1)} ${curr[0].toFixed(1)},${curr[1].toFixed(1)}`;
      }
      const areaD = `${d} L${pts[pts.length - 1][0].toFixed(1)},${h - padB} L${pts[0][0].toFixed(1)},${h - padB} Z`;
      const uid = 'ag' + Math.random().toString(36).slice(2, 7);

      const gridTicks = [0, 0.5, 1];
      const gridSvg = gridTicks.map((t) => {
        const y = h - padB - t * plotH;
        const lv = min + t * span;
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="rgba(216,188,130,${t === 0 ? '0.26' : '0.09'})" stroke-dasharray="${t === 0 ? '' : '3 4'}"/>
          <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="rgba(245,241,232,0.48)" font-size="9.5">${fmtShort(lv)}${suffix === '%' ? '%' : ''}</text>`;
      }).join('');

      const avgY = showAvg ? h - padB - ((avg - min) / span) * plotH : null;

      return `
        <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block" role="img">
          <defs>
            <linearGradient id="${uid}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="${color}" stop-opacity="0.34"/>
              <stop offset="100%" stop-color="${color}" stop-opacity="0.01"/>
            </linearGradient>
          </defs>
          ${gridSvg}
          ${avgY !== null ? `<line x1="${padL}" y1="${avgY.toFixed(1)}" x2="${w - padR}" y2="${avgY.toFixed(1)}" stroke="${color}" stroke-width="1" stroke-dasharray="4 4" opacity="0.45"/>` : ''}
          <path d="${areaD}" fill="url(#${uid})"/>
          <path d="${d}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>
          ${pts.map((p, i) => {
            const isPeak = i === peakIdx;
            const showLbl = items.length <= 10 || i % 2 === 0 || i === items.length - 1;
            const tip = esc(`<strong>${items[i][labelKey]}</strong><br>Значение: <b>${vals[i]}${suffix}</b>${isPeak ? '<br><span style="color:#F5C542">★ Пиковое значение</span>' : ''}<br><span style="color:#D8BC82;font-size:10px">▸ Нажмите для записей БД</span>`);
            const dVal = items[i].date || items[i][labelKey];
            return `
              <g class="chart-hit" data-tip="${tip}" data-drill-type="${esc(drillType)}" data-drill-value="${esc(dVal)}">
                <circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="10" fill="transparent"/>
                ${isPeak ? `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="7" fill="${color}" opacity="0.22"/><text x="${p[0].toFixed(1)}" y="${(p[1] - 10).toFixed(1)}" text-anchor="middle" fill="${color}" font-size="9.5" font-weight="700">${fmtShort(vals[i])}${suffix}</text>` : ''}
                <circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${isPeak ? 4.2 : 3.2}" fill="${isPeak ? '#081C14' : color}" stroke="${color}" stroke-width="2"/>
                ${showLbl ? `<text x="${p[0].toFixed(1)}" y="${h - 9}" text-anchor="middle" fill="rgba(245,241,232,0.58)" font-size="9.5">${esc(items[i][labelKey])}</text>` : ''}
              </g>`;
          }).join('')}
        </svg>`;
    },

    // Department Donut Chart with Interactive Tooltips & Shares
    donut(slices, { currency = '₼' } = {}) {
      ensureTip();
      const colors = { kitchen: '#D8BC82', bar: '#4ADE80', hookah: '#60A5FA' };
      const total = slices.reduce((s, x) => s + Number(x.value || 0), 0);
      if (!total) return '<div class="muted small">Нет продаж за период</div>';
      const r = 46;
      const c = 2 * Math.PI * r;
      let offset = 0;
      const segs = slices.map((sl) => {
        const val = Number(sl.value || 0);
        const pct = val / total;
        const dash = pct * c;
        const tip = esc(`<strong>${sl.label}</strong><br>${val.toFixed(2)} ${currency} (${Math.round(pct * 100)}%)<br><span style="color:#D8BC82;font-size:10px">▸ Открыть базу цеха</span>`);
        const out = `<circle class="chart-hit" data-tip="${tip}" data-drill-type="department" data-drill-value="${esc(sl.key)}" cx="64" cy="64" r="${r}" fill="none" stroke="${colors[sl.key] || '#D8BC82'}" stroke-width="19" stroke-dasharray="${dash.toFixed(2)} ${(c - dash).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 64 64)" style="transition:opacity 0.15s"/>`;
        offset += dash;
        return out;
      }).join('');
      return `
        <div class="donut-wrap">
          <svg viewBox="0 0 128 128" width="138" height="138" style="flex-shrink:0">
            <circle cx="64" cy="64" r="${r}" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="19"/>
            ${segs}
            <text x="64" y="61" text-anchor="middle" fill="#F5F1E8" font-size="14" font-weight="700">${fmtShort(total)}</text>
            <text x="64" y="76" text-anchor="middle" fill="rgba(245,241,232,0.58)" font-size="10">${esc(currency)} всего</text>
          </svg>
          <div class="donut-legend">
            ${slices.map((sl) => {
              const pct = Math.round((Number(sl.value || 0) / total) * 100);
              return `
                <div class="legend-item-card db-link" data-drill-type="department" data-drill-value="${esc(sl.key)}">
                  <div class="row-between" style="font-size:13px">
                    <span><i class="dot" style="background:${colors[sl.key] || '#D8BC82'}"></i><strong>${esc(sl.label)}</strong></span>
                    <span style="color:${colors[sl.key] || '#D8BC82'};font-weight:700">${pct}%</span>
                  </div>
                  <div class="small muted" style="margin-top:2px">${Number(sl.value || 0).toFixed(0)} ${esc(currency)} · открыть ▸</div>
                </div>`;
            }).join('')}
          </div>
        </div>`;
    },

    // Semi-circular Gauge (for Occupancy % / Show-up Rate %)
    gauge(pct, { label = 'Загрузка', sub = '', color = '#4ADE80' } = {}) {
      const clamped = Math.max(0, Math.min(100, Number(pct || 0)));
      const r = 46;
      const half = Math.PI * r;
      const dash = (clamped / 100) * half;
      return `
        <div class="gauge-box">
          <svg viewBox="0 0 120 74" width="120" height="74">
            <path d="M14,62 A46,46 0 0 1 106,62" fill="none" stroke="rgba(245,241,232,0.1)" stroke-width="11" stroke-linecap="round"/>
            <path d="M14,62 A46,46 0 0 1 106,62" fill="none" stroke="${color}" stroke-width="11" stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${half.toFixed(1)}"/>
            <text x="60" y="56" text-anchor="middle" fill="#F5F1E8" font-size="20" font-weight="700">${clamped}%</text>
          </svg>
          <div style="font-size:12px;font-weight:700;color:var(--accent)">${esc(label)}</div>
          ${sub ? `<div class="small muted">${esc(sub)}</div>` : ''}
        </div>`;
    },

    // Weekday × Hour Load Heatmap
    heatmap(rows, hourLabels) {
      ensureTip();
      if (!rows || !rows.length) return '<div class="muted small">Нет данных</div>';
      const cellColor = (pct) => {
        if (pct <= 10) return 'rgba(245,241,232,0.05)';
        if (pct <= 30) return 'rgba(74,222,128,0.18)';
        if (pct <= 55) return 'rgba(74,222,128,0.42)';
        if (pct <= 78) return 'rgba(216,188,130,0.68)';
        return 'rgba(216,188,130,0.96)';
      };
      return `
        <div class="heatmap-scroll">
          <div class="heatmap-grid" style="grid-template-columns: 36px repeat(${hourLabels.length}, minmax(30px, 1fr))">
            <div></div>
            ${hourLabels.map((h) => `<div class="hm-head">${h.slice(0, 2)}</div>`).join('')}
            ${rows.map((r) => `
              <div class="hm-day">${esc(r.day)}</div>
              ${r.values.map((v) => `
                <div class="hm-cell chart-hit" style="background:${cellColor(v.pct)}" data-drill-type="heatmap" data-drill-value="${esc(v.hour)}" data-drill-extra="${esc(r.day)}" data-tip="${esc(`<strong>${r.day}, ${v.hour}</strong><br>Средняя нагрузка: <b>${v.pct}%</b> (${v.raw} зак.)<br><span style="color:#D8BC82;font-size:10px">▸ Нажмите для записей слота</span>`)}"></div>
              `).join('')}
            `).join('')}
          </div>
          <div class="chart-legend" style="margin-top:8px;justify-content:flex-end">
            <span>Тихо</span>
            <span class="hm-sw" style="background:rgba(245,241,232,0.06)"></span>
            <span class="hm-sw" style="background:rgba(74,222,128,0.28)"></span>
            <span class="hm-sw" style="background:rgba(216,188,130,0.68)"></span>
            <span class="hm-sw" style="background:rgba(216,188,130,0.96)"></span>
            <span>Пик</span>
          </div>
        </div>`;
    },

    // Bookings Funnel
    funnel(stages) {
      if (!stages || !stages.length) return '';
      return `
        <div class="funnel-list">
          ${stages.map((st) => `
            <div class="funnel-row db-link" data-drill-type="funnel" data-drill-value="${esc(st.key || 'all')}" style="padding:5px 8px;border-radius:10px;border:1px solid transparent">
              <div class="row-between" style="font-size:12px;margin-bottom:4px">
                <span>${esc(st.label)}</span>
                <strong>${st.count} <span class="muted">(${st.pct}%)</span> ▸</strong>
              </div>
              <div class="trk"><div class="fil" style="width:${Math.max(st.count ? 5 : 0, st.pct)}%;background:${st.color}"></div></div>
            </div>`).join('')}
        </div>`;
    },

    // Ranked Horizontal Bars with Revenue + Share + Dept Color Dot
    horizBars(items, { valueKey = 'count', labelKey = 'name', suffix = 'шт.', showRevenue = false, currency = '₼' } = {}) {
      if (!items || !items.length) return '<div class="muted small">Нет данных</div>';
      const colors = { kitchen: '#D8BC82', bar: '#4ADE80', hookah: '#60A5FA' };
      const max = Math.max(1, ...items.map((x) => Number(x[showRevenue ? 'revenue' : valueKey] || 0)));
      return items.map((it, idx) => {
        const val = Number(it[showRevenue ? 'revenue' : valueKey] || 0);
        const pct = Math.max(4, Math.round((val / max) * 100));
        const col = colors[it.dept] || '#D8BC82';
        return `
          <div class="bar-stat-pro db-link" data-drill-type="dish" data-drill-value="${esc(it[labelKey])}" style="padding:5px 7px;border-radius:10px;border:1px solid transparent">
            <span class="rank">#${idx + 1}</span>
            <div style="flex:1;min-width:0">
              <div class="row-between" style="font-size:12.5px;margin-bottom:4px">
                <span class="lbl-pro" title="${esc(it[labelKey])}"><i class="dot" style="background:${col}"></i>${esc(it[labelKey])}</span>
                <strong style="color:${col};white-space:nowrap">${showRevenue ? `${val.toFixed(0)} ${currency}` : `${val} ${suffix}`}${it.sharePct !== undefined ? ` <span class="muted">· ${it.sharePct}%</span>` : ''} ▸</strong>
              </div>
              <div class="trk"><div class="fil" style="width:${pct}%;background:${col}"></div></div>
            </div>
          </div>`;
      }).join('');
    },
  };
})();
