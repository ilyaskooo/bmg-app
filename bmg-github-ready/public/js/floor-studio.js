// BMG Floor Plan Studio — Interactive Puzzle-Style Drag/Resize/Rotate Hall Builder
// Zero numeric guesswork: drag zones & tables directly, pull corner handles to resize,
// spin the top rotation knob freely (0–359°), snap to grid, undo, clear & rebuild from scratch!
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ico = (n) => (window.bmgIcon ? window.bmgIcon(n, 'ico') : '');
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const VB_W = 680;
  const VB_H = 436;
  const ZONE_COLORS = ['#D8BC82', '#4ADE80', '#60A5FA', '#F59E0B', '#F472B6', '#A78BFA', '#94A3B8'];

  function open({ zones, tables, floorRotation, api, toast, onSaved }) {
    const draft = {
      zones: clone(zones || []),
      tables: clone(tables || []),
      floorRotation: Number(floorRotation || 0),
    };
    const undoStack = [];
    let selected = null; // { kind: 'table'|'zone', id }
    let snap = true;
    let dragState = null;
    let seq = Date.now() % 10000;

    const pushUndo = () => {
      undoStack.push(clone(draft));
      if (undoStack.length > 35) undoStack.shift();
    };
    const snapV = (v) => (snap ? Math.round(v / 10) * 10 : Math.round(v));

    const findSel = () => {
      if (!selected) return null;
      if (selected.kind === 'table') return draft.tables.find((t) => t.id === selected.id) || null;
      return draft.zones.find((z) => z.id === selected.id) || null;
    };

    const nextFreeNumber = () => {
      const used = new Set(draft.tables.map((t) => String(t.number).toLowerCase()));
      let n = 1;
      while (used.has(String(n))) n += 1;
      return String(n);
    };

    const mount = document.createElement('div');
    mount.className = 'fs-backdrop';
    document.body.appendChild(mount);

    const close = () => {
      document.removeEventListener('keydown', onKey);
      mount.remove();
    };

    const onKey = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        doUndo();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selected) { e.preventDefault(); deleteSelected(); }
      } else if (e.key === 'Escape') {
        close();
      }
    };
    document.addEventListener('keydown', onKey);

    const doUndo = () => {
      const prev = undoStack.pop();
      if (!prev) return toast('Нет шагов для отмены', 'warn');
      draft.zones = prev.zones;
      draft.tables = prev.tables;
      draft.floorRotation = prev.floorRotation;
      if (selected && !findSel()) selected = null;
      render();
    };

    const deleteSelected = () => {
      if (!selected) return;
      pushUndo();
      if (selected.kind === 'table') {
        const t = draft.tables.find((x) => x.id === selected.id);
        if (t?.visit) { undoStack.pop(); return toast('Нельзя удалить стол с активными гостями', 'error'); }
        draft.tables = draft.tables.filter((x) => x.id !== selected.id);
      } else {
        draft.zones = draft.zones.filter((x) => x.id !== selected.id);
      }
      selected = null;
      render();
    };

    const addTable = (preset) => {
      pushUndo();
      seq += 1;
      const offset = (draft.tables.length % 6) * 18;
      const zoneName = (selected?.kind === 'zone' && findSel()?.name) || draft.zones.find((z) => !z.isDecor)?.name || 'Основной зал';
      const base = {
        rect: { shape: 'rect', w: 96, h: 64, capacity: 4, chairLayout: 'top_bottom' },
        square: { shape: 'square', w: 72, h: 72, capacity: 4, chairLayout: 'all_around' },
        round: { shape: 'round', w: 68, h: 68, capacity: 2, chairLayout: 'auto' },
        oval: { shape: 'oval', w: 112, h: 64, capacity: 6, chairLayout: 'all_around' },
        booth: { shape: 'booth', w: 150, h: 62, capacity: 8, chairLayout: 'top_bottom' },
      }[preset] || { shape: 'rect', w: 96, h: 64, capacity: 4, chairLayout: 'auto' };
      const tbl = {
        id: `tnew-${seq}`,
        number: nextFreeNumber(),
        zone: zoneName,
        x: snapV(180 + offset),
        y: snapV(130 + offset),
        rotation: 0,
        combinable: true,
        status: 'free',
        combinedWith: null,
        ...base,
      };
      draft.tables.push(tbl);
      selected = { kind: 'table', id: tbl.id };
      render();
    };

    const addZone = (isDecor = false) => {
      pushUndo();
      seq += 1;
      const idx = draft.zones.length + 1;
      const nm = isDecor ? `Бар / зона ${idx}` : `Зона ${idx}`;
      const z = {
        id: `znew-${seq}`,
        name: nm,
        label: nm.toUpperCase(),
        x: snapV(40 + (idx % 4) * 24),
        y: snapV(40 + (idx % 4) * 24),
        w: isDecor ? 96 : 220,
        h: isDecor ? 220 : 140,
        color: isDecor ? '#D8BC82' : ZONE_COLORS[idx % ZONE_COLORS.length],
        isDecor,
      };
      draft.zones.push(z);
      selected = { kind: 'zone', id: z.id };
      render();
    };

    const render = () => {
      const selObj = findSel();
      const bf = window.BMG_FLOOR;
      const zonesSvg = draft.zones.map((z) => {
        const isSel = selected?.kind === 'zone' && selected.id === z.id;
        const fill = z.isDecor ? 'rgba(20,58,43,0.62)' : 'rgba(216,188,130,0.04)';
        const col = z.color || '#D8BC82';
        const label = esc(z.label || z.name || '');
        const textSvg = z.isDecor
          ? `<text x="${z.x + z.w / 2}" y="${z.y + z.h / 2}" text-anchor="middle" dominant-baseline="middle" fill="${col}" fill-opacity="0.72" font-size="9.5" font-weight="700" letter-spacing="1.6" transform="rotate(-90 ${z.x + z.w / 2} ${z.y + z.h / 2})">${label}</text>`
          : `<text x="${z.x + 14}" y="${z.y + 18}" fill="${col}" fill-opacity="0.88" font-size="10" font-weight="700" letter-spacing="1.4">${label}</text>`;
        const handleSvg = isSel ? `
          <rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="18" fill="none" stroke="#F5F1E8" stroke-width="2" stroke-dasharray="5 3" pointer-events="none"/>
          <g class="fs-handle fs-resize" data-kind="zone" data-id="${esc(z.id)}" transform="translate(${z.x + z.w},${z.y + z.h})">
            <circle r="11" fill="#D8BC82" stroke="#081C14" stroke-width="2"/>
            <text text-anchor="middle" dominant-baseline="middle" font-size="11" font-weight="800" fill="#081C14" pointer-events="none">↘</text>
          </g>` : '';
        return `
          <g class="fs-zone" data-kind="zone" data-id="${esc(z.id)}" style="cursor:move">
            <rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="18" fill="${fill}" stroke="${col}" stroke-opacity="${isSel ? 0.9 : 0.35}" stroke-width="${isSel ? 2 : 1.3}" ${z.isDecor ? '' : 'stroke-dasharray="6 5"'}/>
            ${textSvg}
          </g>
          ${handleSvg}`;
      }).join('');

      const tablesSvg = draft.tables.map((t) => {
        const isSel = selected?.kind === 'table' && selected.id === t.id;
        const rot = Number(t.rotation || 0);
        const stroke = isSel ? '#F5F1E8' : '#D8BC82';
        const fill = isSel ? 'rgba(216,188,130,0.22)' : 'rgba(245,241,232,0.09)';
        const body = bf
          ? bf.drawChairs(t, stroke) + bf.drawTableBody(t, { fill, stroke, strokeWidth: isSel ? 2.6 : 1.8 })
          : `<rect width="${t.w}" height="${t.h}" rx="12" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`;
        const handles = isSel ? `
          <line x1="${t.w / 2}" y1="-4" x2="${t.w / 2}" y2="-28" stroke="#D8BC82" stroke-width="1.6" stroke-dasharray="3 2" pointer-events="none"/>
          <g class="fs-handle fs-rotate" data-kind="table" data-id="${esc(t.id)}" transform="translate(${t.w / 2},-30)">
            <circle r="11" fill="#4ADE80" stroke="#081C14" stroke-width="2"/>
            <text text-anchor="middle" dominant-baseline="middle" font-size="11" font-weight="800" fill="#081C14" pointer-events="none">↻</text>
          </g>
          <g class="fs-handle fs-resize" data-kind="table" data-id="${esc(t.id)}" transform="translate(${t.w},${t.h})">
            <circle r="10" fill="#D8BC82" stroke="#081C14" stroke-width="2"/>
            <text text-anchor="middle" dominant-baseline="middle" font-size="10" font-weight="800" fill="#081C14" pointer-events="none">↘</text>
          </g>` : '';
        return `
          <g class="fs-table" data-kind="table" data-id="${esc(t.id)}" transform="translate(${t.x},${t.y})${rot ? ` rotate(${rot} ${t.w / 2} ${t.h / 2})` : ''}" style="cursor:move">
            ${body}
            <g ${rot ? `transform="rotate(${-rot} ${t.w / 2} ${t.h / 2})"` : ''} pointer-events="none">
              <text x="${t.w / 2}" y="${t.h / 2 - 4}" text-anchor="middle" fill="#F5F1E8" font-size="14" font-weight="700">№${esc(t.number)}</text>
              <text x="${t.w / 2}" y="${t.h / 2 + 12}" text-anchor="middle" fill="rgba(245,241,232,0.75)" font-size="9.5">${t.capacity} мест${rot ? ` · ${rot}°` : ''}</text>
            </g>
            ${handles}
          </g>`;
      }).join('');

      const hallRot = draft.floorRotation;
      const zoneNames = Array.from(new Set(draft.zones.filter((z) => !z.isDecor).map((z) => z.name)));

      mount.innerHTML = `
        <div class="fs-shell">
          <div class="fs-topbar">
            <div class="row" style="gap:10px;min-width:0">
              <strong style="font-size:17px;color:var(--accent)">Конструктор зала</strong>
              <span class="badge badge-neutral">Зон: ${draft.zones.length} · Столов: ${draft.tables.length}</span>
              <span class="small muted hide-xs">Тяни за тело · ↘ размер · ↻ поворот</span>
            </div>
            <div class="row" style="gap:6px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm ${snap ? 'btn-ok' : ''}" id="fs-snap">Сетка: ${snap ? 'ВКЛ' : 'ВЫКЛ'}</button>
              <button type="button" class="btn btn-sm" id="fs-undo" ${undoStack.length ? '' : 'disabled'}>↶ Отменить шаг (${undoStack.length})</button>
              <button type="button" class="btn btn-sm" id="fs-cancel">Закрыть</button>
              <button type="button" class="btn btn-sm btn-primary" id="fs-save">${ico('check')} Сохранить зал</button>
            </div>
          </div>

          <div class="fs-body">
            <aside class="fs-palette">
              <div class="fs-p-title">Добавить стол</div>
              <div class="fs-p-grid">
                <button type="button" class="fs-p-btn" data-add-t="rect">▭ Прямоуг. (4)</button>
                <button type="button" class="fs-p-btn" data-add-t="square">▢ Квадрат (4)</button>
                <button type="button" class="fs-p-btn" data-add-t="round">◯ Круглый (2)</button>
                <button type="button" class="fs-p-btn" data-add-t="oval">⬭ Овальный (6)</button>
                <button type="button" class="fs-p-btn" data-add-t="booth">🛋 VIP-бокс (8)</button>
              </div>

              <div class="fs-p-title">Добавить зону</div>
              <div class="fs-p-grid">
                <button type="button" class="fs-p-btn" data-add-z="0">⬚ Зона со столами</button>
                <button type="button" class="fs-p-btn" data-add-z="1">▮ Бар / декор</button>
              </div>

              <div class="fs-p-title">Поворот всего зала</div>
              <div class="fs-p-grid" style="grid-template-columns:repeat(4,1fr)">
                ${[0, 90, 180, 270].map((d) => `<button type="button" class="fs-p-btn ${hallRot === d ? 'active' : ''}" data-hrot="${d}">${d}°</button>`).join('')}
              </div>

              <div class="fs-p-title">Сборка с нуля</div>
              <div class="fs-p-grid">
                <button type="button" class="fs-p-btn danger" id="fs-empty">Очистить зал (с нуля)</button>
                <button type="button" class="fs-p-btn" id="fs-default">Вернуть стандарт</button>
              </div>
            </aside>

            <div class="fs-canvas-wrap">
              <div class="fs-canvas-board">
                <svg id="fs-svg" viewBox="0 0 ${VB_W} ${VB_H}" style="width:100%;height:auto;display:block;touch-action:none">
                  ${zonesSvg}
                  ${tablesSvg}
                </svg>
              </div>

              <div class="fs-inspector">
                ${!selObj ? `<div class="small muted">Нажмите на любую зону или стол на схеме, чтобы двигать, растягивать за угол <strong>↘</strong>, вращать за зелёный рычаг <strong>↻</strong> или настроить свойства.</div>`
                : selected.kind === 'table' ? `
                  <div class="fs-insp-row">
                    <strong style="color:var(--accent)">Стол №${esc(selObj.number)}</strong>
                    <input id="fi-num" class="input fs-inp-sm" value="${esc(selObj.number)}" title="Номер стола" style="width:74px">
                    <input id="fi-zone" class="input fs-inp-sm" list="fi-zdl" value="${esc(selObj.zone)}" title="Зона" style="width:130px">
                    <datalist id="fi-zdl">${zoneNames.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
                    <select id="fi-shape" class="input fs-inp-sm" style="width:124px">
                      <option value="rect" ${selObj.shape === 'rect' ? 'selected' : ''}>Прямоугольный</option>
                      <option value="square" ${selObj.shape === 'square' ? 'selected' : ''}>Квадратный</option>
                      <option value="round" ${selObj.shape === 'round' ? 'selected' : ''}>Круглый</option>
                      <option value="oval" ${selObj.shape === 'oval' ? 'selected' : ''}>Овальный</option>
                      <option value="booth" ${selObj.shape === 'booth' ? 'selected' : ''}>VIP-бокс</option>
                    </select>
                    <div class="row" style="gap:4px">
                      <button type="button" class="btn btn-sm" id="fi-cap-dec">−</button>
                      <span class="small" style="min-width:52px;text-align:center"><strong>${selObj.capacity}</strong> мест</span>
                      <button type="button" class="btn btn-sm" id="fi-cap-inc">+</button>
                    </div>
                    <select id="fi-cl" class="input fs-inp-sm" style="width:130px">
                      <option value="auto" ${selObj.chairLayout === 'auto' ? 'selected' : ''}>Стулья: авто</option>
                      <option value="top_bottom" ${selObj.chairLayout === 'top_bottom' ? 'selected' : ''}>Сверху / снизу</option>
                      <option value="all_around" ${selObj.chairLayout === 'all_around' ? 'selected' : ''}>По кругу</option>
                      <option value="left_right" ${selObj.chairLayout === 'left_right' ? 'selected' : ''}>Слева / справа</option>
                      <option value="none" ${selObj.chairLayout === 'none' ? 'selected' : ''}>Без стульев</option>
                    </select>
                    <button type="button" class="btn btn-sm" id="fi-rot45">↻ ${selObj.rotation || 0}°</button>
                    <button type="button" class="btn btn-sm" id="fi-dup">Копия</button>
                    <button type="button" class="btn btn-sm btn-danger" id="fi-del">${ico('trash')}</button>
                  </div>`
                : `
                  <div class="fs-insp-row">
                    <strong style="color:var(--accent)">Зона</strong>
                    <input id="fz-name" class="input fs-inp-sm" value="${esc(selObj.name)}" style="width:170px" placeholder="Название зоны">
                    <div class="row" style="gap:4px">
                      ${ZONE_COLORS.map((c) => `<button type="button" class="fs-color-dot ${selObj.color === c ? 'active' : ''}" data-zcol="${c}" style="background:${c}"></button>`).join('')}
                    </div>
                    <label class="row small" style="cursor:pointer"><input type="checkbox" id="fz-dec" ${selObj.isDecor ? 'checked' : ''}> <span>Бар / декор</span></label>
                    <button type="button" class="btn btn-sm" id="fz-dup">Копия</button>
                    <button type="button" class="btn btn-sm btn-danger" id="fz-del">${ico('trash')} Удалить зону</button>
                  </div>`}
              </div>
            </div>
          </div>
        </div>`;

      // Top bar bindings
      mount.querySelector('#fs-cancel').onclick = close;
      mount.querySelector('#fs-snap').onclick = () => { snap = !snap; render(); };
      mount.querySelector('#fs-undo').onclick = doUndo;
      mount.querySelector('#fs-save').onclick = async () => {
        try {
          const r = await api('/api/crm/floor/blueprint', {
            method: 'PUT',
            body: JSON.stringify({ zones: draft.zones, tables: draft.tables, floorRotation: draft.floorRotation }),
          });
          toast('Схема зала сохранена и синхронизирована с гостем!');
          close();
          if (onSaved) onSaved(r);
        } catch (err) { toast(err.message, 'error'); }
      };

      // Palette bindings
      mount.querySelectorAll('[data-add-t]').forEach((b) => { b.onclick = () => addTable(b.dataset.addT); });
      mount.querySelectorAll('[data-add-z]').forEach((b) => { b.onclick = () => addZone(b.dataset.addZ === '1'); });
      mount.querySelectorAll('[data-hrot]').forEach((b) => {
        b.onclick = () => { pushUndo(); draft.floorRotation = Number(b.dataset.hrot); render(); };
      });
      mount.querySelector('#fs-empty').onclick = () => {
        if (!confirm('Очистить все зоны и свободные столы, чтобы собрать зал с нуля?')) return;
        pushUndo();
        draft.zones = [];
        draft.tables = draft.tables.filter((t) => Boolean(t.visit));
        selected = null;
        render();
      };
      mount.querySelector('#fs-default').onclick = async () => {
        if (!confirm('Сбросить зал к стандартной симметричной схеме Be My Guest?')) return;
        try {
          const r = await api('/api/crm/floor/reset', { method: 'POST', body: JSON.stringify({ mode: 'default' }) });
          pushUndo();
          draft.zones = r.zones;
          draft.tables = r.tables;
          draft.floorRotation = 0;
          selected = null;
          toast('Стандартная схема восстановлена');
          render();
        } catch (err) { toast(err.message, 'error'); }
      };

      // Inspector bindings
      if (selObj && selected.kind === 'table') {
        const setT = (fn) => { pushUndo(); fn(selObj); render(); };
        mount.querySelector('#fi-num').onchange = (e) => setT((t) => { t.number = e.target.value.trim() || t.number; });
        mount.querySelector('#fi-zone').onchange = (e) => setT((t) => { t.zone = e.target.value.trim() || t.zone; });
        mount.querySelector('#fi-shape').onchange = (e) => setT((t) => { t.shape = e.target.value; });
        mount.querySelector('#fi-cl').onchange = (e) => setT((t) => { t.chairLayout = e.target.value; });
        mount.querySelector('#fi-cap-dec').onclick = () => setT((t) => { t.capacity = Math.max(1, Number(t.capacity) - 1); });
        mount.querySelector('#fi-cap-inc').onclick = () => setT((t) => { t.capacity = Math.min(20, Number(t.capacity) + 1); });
        mount.querySelector('#fi-rot45').onclick = () => setT((t) => { t.rotation = (Number(t.rotation || 0) + 45) % 360; });
        mount.querySelector('#fi-dup').onclick = () => {
          pushUndo();
          seq += 1;
          const cp = { ...clone(selObj), id: `tnew-${seq}`, number: nextFreeNumber(), x: Math.min(VB_W - selObj.w, selObj.x + 24), y: Math.min(VB_H - selObj.h, selObj.y + 24), status: 'free', visit: null, combinedWith: null };
          draft.tables.push(cp);
          selected = { kind: 'table', id: cp.id };
          render();
        };
        mount.querySelector('#fi-del').onclick = deleteSelected;
      } else if (selObj && selected.kind === 'zone') {
        const setZ = (fn) => { pushUndo(); fn(selObj); render(); };
        mount.querySelector('#fz-name').onchange = (e) => setZ((z) => { z.name = e.target.value.trim() || z.name; z.label = z.name.toUpperCase(); });
        mount.querySelectorAll('[data-zcol]').forEach((b) => { b.onclick = () => setZ((z) => { z.color = b.dataset.zcol; }); });
        mount.querySelector('#fz-dec').onchange = (e) => setZ((z) => { z.isDecor = e.target.checked; });
        mount.querySelector('#fz-dup').onclick = () => {
          pushUndo();
          seq += 1;
          const cp = { ...clone(selObj), id: `znew-${seq}`, name: `${selObj.name} 2`, label: `${selObj.name} 2`.toUpperCase(), x: Math.min(VB_W - selObj.w, selObj.x + 20), y: Math.min(VB_H - selObj.h, selObj.y + 20) };
          draft.zones.push(cp);
          selected = { kind: 'zone', id: cp.id };
          render();
        };
        mount.querySelector('#fz-del').onclick = deleteSelected;
      }

      // Pointer drag / resize / rotate directly on SVG canvas
      const svg = mount.querySelector('#fs-svg');
      const toSvgPt = (e) => {
        const pt = svg.createSVGPoint();
        pt.x = e.clientX; pt.y = e.clientY;
        return pt.matrixTransform(svg.getScreenCTM().inverse());
      };

      svg.addEventListener('pointerdown', (e) => {
        if (e.target === svg) {
          selected = null;
          render();
          return;
        }
        const handle = e.target.closest('.fs-handle');
        const target = handle || e.target.closest('.fs-table, .fs-zone');
        if (!target) return;
        e.preventDefault();
        e.stopPropagation();

        const kind = target.dataset.kind;
        const id = target.dataset.id;
        const item = kind === 'table' ? draft.tables.find((x) => x.id === id) : draft.zones.find((x) => x.id === id);
        if (!item) return;

        const pt = toSvgPt(e);
        const mode = handle ? (handle.classList.contains('fs-rotate') ? 'rotate' : 'resize') : 'move';
        const wasSelected = selected && selected.kind === kind && selected.id === id;
        selected = { kind, id };
        pushUndo();
        dragState = {
          mode,
          kind,
          id,
          item,
          startX: pt.x,
          startY: pt.y,
          origX: item.x,
          origY: item.y,
          origW: item.w,
          origH: item.h,
          moved: false,
          wasSelected,
        };
        svg.setPointerCapture(e.pointerId);
        if (!wasSelected) render();
      });

      svg.addEventListener('pointermove', (e) => {
        if (!dragState) return;
        const pt = toSvgPt(e);
        const d = dragState;
        const dx = pt.x - d.startX;
        const dy = pt.y - d.startY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) d.moved = true;

        if (d.mode === 'move') {
          d.item.x = Math.max(0, Math.min(VB_W - 30, snapV(d.origX + dx)));
          d.item.y = Math.max(0, Math.min(VB_H - 30, snapV(d.origY + dy)));
        } else if (d.mode === 'resize') {
          const minW = d.kind === 'zone' ? 60 : 40;
          const minH = d.kind === 'zone' ? 48 : 40;
          d.item.w = Math.max(minW, Math.min(d.kind === 'zone' ? 660 : 260, snapV(d.origW + dx)));
          d.item.h = Math.max(minH, Math.min(d.kind === 'zone' ? 420 : 200, snapV(d.origH + dy)));
        } else if (d.mode === 'rotate' && d.kind === 'table') {
          const cx = d.item.x + d.item.w / 2;
          const cy = d.item.y + d.item.h / 2;
          let ang = Math.round((Math.atan2(pt.y - cy, pt.x - cx) * 180) / Math.PI + 90);
          ang = ((ang % 360) + 360) % 360;
          if (snap) ang = Math.round(ang / 15) * 15 % 360;
          d.item.rotation = ang;
        }
        render();
      });

      svg.addEventListener('pointerup', () => {
        if (!dragState) return;
        if (!dragState.moved) undoStack.pop();
        dragState = null;
      });
    };

    render();
  }

  window.BMG_STUDIO = { open };
})();
