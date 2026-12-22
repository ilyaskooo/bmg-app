// Shared symmetrical SVG renderer for BMG Floor Maps (CRM & Guest)
// Supports shapes: rect | square | round | oval | booth
// Supports chairLayout: auto | top_bottom | all_around | left_right | none
// Supports arbitrary rotation (0..359 deg) with upright text labels!
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function drawChairs(t, stroke) {
    const seats = Math.max(1, Math.min(20, Number(t.capacity || 2)));
    const shape = t.shape || 'rect';
    const rawLayout = t.chairLayout || 'auto';
    if (rawLayout === 'none') return '';
    const layout = rawLayout === 'auto'
      ? (shape === 'round' || shape === 'oval' ? 'all_around' : (shape === 'square' && seats >= 4 ? 'all_around' : 'top_bottom'))
      : rawLayout;
    const w = Number(t.w || 80);
    const h = Number(t.h || 64);
    const fill = 'rgba(216,188,130,0.18)';
    const out = [];

    if (shape === 'round' || shape === 'oval' || layout === 'all_around') {
      if (shape === 'round' || shape === 'oval') {
        const cx = w / 2;
        const cy = h / 2;
        const rx = w / 2 + 8;
        const ry = h / 2 + 8;
        for (let i = 0; i < seats; i++) {
          const ang = (Math.PI * 2 * i) / seats - Math.PI / 2;
          const px = cx + Math.cos(ang) * rx;
          const py = cy + Math.sin(ang) * ry;
          const deg = (ang * 180) / Math.PI + 90;
          out.push(`<rect x="${(px - 7).toFixed(1)}" y="${(py - 3).toFixed(1)}" width="14" height="6" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="0.9" opacity="0.72" transform="rotate(${deg.toFixed(1)} ${px.toFixed(1)} ${py.toFixed(1)})"/>`);
        }
        return out.join('');
      }
      // 4-side balanced placement for square / rect
      const top = Math.ceil(seats / 4);
      const bottom = Math.ceil((seats - top) / 3);
      const left = Math.ceil((seats - top - bottom) / 2);
      const right = seats - top - bottom - left;
      for (let i = 0; i < top; i++) out.push(`<rect x="${((w / (top + 1)) * (i + 1) - 7).toFixed(1)}" y="-9" width="14" height="6" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="0.9" opacity="0.72"/>`);
      for (let i = 0; i < bottom; i++) out.push(`<rect x="${((w / (bottom + 1)) * (i + 1) - 7).toFixed(1)}" y="${(h + 3).toFixed(1)}" width="14" height="6" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="0.9" opacity="0.72"/>`);
      for (let i = 0; i < left; i++) out.push(`<rect x="-9" y="${((h / (left + 1)) * (i + 1) - 7).toFixed(1)}" width="6" height="14" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="0.9" opacity="0.72"/>`);
      for (let i = 0; i < right; i++) out.push(`<rect x="${(w + 3).toFixed(1)}" y="${((h / (right + 1)) * (i + 1) - 7).toFixed(1)}" width="6" height="14" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="0.9" opacity="0.72"/>`);
      return out.join('');
    }

    if (layout === 'left_right') {
      const left = Math.ceil(seats / 2);
      const right = seats - left;
      for (let i = 0; i < left; i++) out.push(`<rect x="-9" y="${((h / (left + 1)) * (i + 1) - 7).toFixed(1)}" width="6" height="14" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="0.9" opacity="0.72"/>`);
      for (let i = 0; i < right; i++) out.push(`<rect x="${(w + 3).toFixed(1)}" y="${((h / (right + 1)) * (i + 1) - 7).toFixed(1)}" width="6" height="14" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="0.9" opacity="0.72"/>`);
      return out.join('');
    }

    // Default: top_bottom
    const top = Math.ceil(seats / 2);
    const bottom = seats - top;
    for (let i = 0; i < top; i++) out.push(`<rect x="${((w / (top + 1)) * (i + 1) - 8).toFixed(1)}" y="-9" width="16" height="6" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="0.9" opacity="0.72"/>`);
    for (let i = 0; i < bottom; i++) out.push(`<rect x="${((w / (bottom + 1)) * (i + 1) - 8).toFixed(1)}" y="${(h + 3).toFixed(1)}" width="16" height="6" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="0.9" opacity="0.72"/>`);
    return out.join('');
  }

  function drawTableBody(t, { fill, stroke, strokeWidth, filterAttr = '' }) {
    const w = Number(t.w || 80);
    const h = Number(t.h || 64);
    const shape = t.shape || 'rect';
    if (shape === 'round') {
      const r = Math.min(w, h) / 2;
      return `<circle ${filterAttr} cx="${(w / 2).toFixed(1)}" cy="${(h / 2).toFixed(1)}" r="${r.toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`;
    }
    if (shape === 'oval') {
      return `<ellipse ${filterAttr} cx="${(w / 2).toFixed(1)}" cy="${(h / 2).toFixed(1)}" rx="${(w / 2).toFixed(1)}" ry="${(h / 2).toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`;
    }
    if (shape === 'booth') {
      return `
        <rect x="0" y="0" width="${w}" height="${h}" rx="18" ${filterAttr} fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>
        <path d="M 10 ${h - 6} L 10 10 Q 10 5 16 5 L ${w - 16} 5 Q ${w - 10} 5 ${w - 10} 10 L ${w - 10} ${h - 6}" fill="none" stroke="${stroke}" stroke-width="3" opacity="0.35"/>`;
    }
    const rx = shape === 'square' ? 12 : 13;
    return `<rect ${filterAttr} width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`;
  }

  function drawZones(zones = []) {
    return (zones || []).map((z) => {
      const color = z.color || '#D8BC82';
      const fill = z.isDecor ? 'rgba(20,58,43,0.58)' : 'rgba(216,188,130,0.025)';
      const dash = z.isDecor ? '' : 'stroke-dasharray="6 5"';
      const label = esc(z.label || z.name || '');
      if (z.isDecor) {
        const cx = z.x + z.w / 2;
        const cy = z.y + z.h / 2;
        return `
          <rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="16" fill="${fill}" stroke="${color}" stroke-opacity="0.28"/>
          <text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="middle" fill="${color}" fill-opacity="0.65" font-size="9.5" font-weight="700" letter-spacing="1.8" transform="rotate(-90 ${cx} ${cy})">${label}</text>`;
      }
      return `
        <rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="18" fill="${fill}" stroke="${color}" stroke-opacity="0.24" ${dash}/>
        <text x="${z.x + 16}" y="${z.y + 18}" fill="${color}" fill-opacity="0.78" font-size="10" font-weight="700" letter-spacing="1.5">${label}</text>`;
    }).join('');
  }

  window.BMG_FLOOR = { drawChairs, drawTableBody, drawZones };
})();
