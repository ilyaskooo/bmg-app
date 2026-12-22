// Safe, toggleable AI Assistant Layer (Section 8)
// - Booking, ordering, and statuses MUST work when AI is disabled.
// - Never declares food "safe" for allergies.
// - Never profiles guests by behavior, contacts, or phone.
// - Deterministic filter runs FIRST for pairings (G-11).
// - Checks document permissions BEFORE touching document text.
// - Treats guest comments as untrusted data.

function rankPairings(store, baseMenuId, { declaredAllergens = [], age18Confirmed = false } = {}) {
  const base = store.state.menu.find((m) => m.id === baseMenuId);
  if (!base) return { aiGenerated: false, items: [] };

  // Step 1: DETERMINISTIC FILTER (mandatory, regardless of AI toggle)
  const wantTypes = base.pairingType === 'main' ? ['side', 'drink'] : base.pairingType === 'starter' ? ['drink', 'main'] : ['drink', 'dessert'];
  const allergySet = new Set(declaredAllergens || []);

  const candidates = store.state.menu.filter((m) => {
    if (m.id === base.id) return false;
    if (!m.active || m.stopList) return false;
    if (!wantTypes.includes(m.pairingType)) return false;
    if (m.ageRestricted && store.state.settings.ageRestrictionEnabled && !age18Confirmed) return false;
    // Exclude items with known allergen conflicts; if not chef-verified and guest declared allergies, exclude too!
    if (allergySet.size > 0) {
      if (!m.verifiedByChef) return false;
      if ((m.allergens || []).some((a) => allergySet.has(a))) return false;
    }
    return true;
  });

  if (!store.state.settings.aiEnabled) {
    return {
      aiEnabled: false,
      aiGenerated: false,
      note: 'ИИ отключён — показаны позиции после детерминированного фильтра без ранжирования.',
      items: candidates.slice(0, 4).map(publicItemBrief),
    };
  }

  // Step 2: Light deterministic AI-style ranking (no guest profile used!)
  const ranked = candidates
    .map((m) => {
      let score = 0;
      if (m.pairingType === 'side' && base.pairingType === 'main') score += 3;
      if (m.pairingType === 'drink' && base.pairingType !== 'drink') score += 2.5;
      if (m.image) score += 1;
      if (m.verifiedByChef) score += 0.5;
      if (m.price >= 5 && m.price <= 11) score += 0.5;
      return { m, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(({ m }) => publicItemBrief(m));

  store.audit({
    action: 'ai.pairing_ranked',
    entity: 'menu',
    entityId: base.id,
    actor: 'ИИ-помощник',
    actorId: 'ai',
    source: 'ai',
    reason: 'Подбор дополнений (без профиля гостя, после детерминированного фильтра)',
    details: { candidates: candidates.length, returned: ranked.length },
  });

  return {
    aiEnabled: true,
    aiGenerated: true,
    badge: 'Создано ИИ (детерминированный фильтр + ранжирование)',
    note: 'Позиции не добавляются автоматически. Профиль гостя не используется.',
    items: ranked,
  };
}

function publicItemBrief(m) {
  return { id: m.id, name: m.name, price: m.price, image: m.image, categoryName: m.categoryName, pairingType: m.pairingType };
}

function draftGoogleMapsReview(store, { ratings = {}, comment = '', usedDepartments = [] }) {
  if (!store.state.settings.aiEnabled) {
    return { aiEnabled: false, aiGenerated: false, draft: '' };
  }
  const cleanComment = store.sanitizeForAI(comment, 280);
  const deptNames = { kitchen: 'кухня', bar: 'бар', hookah: 'кальянная', service: 'сервис' };
  const ratedParts = Object.entries(ratings)
    .filter(([k, v]) => deptNames[k] && Number(v) >= 1 && Number(v) <= 5)
    .map(([k, v]) => `${deptNames[k]} — ${v}/5`);

  const draft = [
    `Посетил(а) ${store.state.settings.venueName}.`,
    ratedParts.length ? `Оценки по впечатлениям: ${ratedParts.join(', ')}.` : '',
    cleanComment ? `Комментарий: ${cleanComment}` : 'Понравилась атмосфера и внимание персонала.',
    'Рекомендую заглянуть и составить собственное впечатление.',
  ].filter(Boolean).join(' ');

  store.audit({
    action: 'ai.review_draft',
    entity: 'review',
    entityId: 'draft',
    actor: 'ИИ-помощник',
    actorId: 'ai',
    source: 'ai',
    reason: 'Черновик отзыва для Google Maps (одинаково для всех гостей)',
  });

  return {
    aiEnabled: true,
    aiGenerated: true,
    badge: 'Черновик создан ИИ — проверьте перед публикацией',
    draft,
  };
}

function summarizeTechCardCheck(store, menuId, userQuestion) {
  if (!store.state.settings.aiEnabled) {
    return { aiEnabled: false, aiGenerated: false, answer: 'ИИ отключён.' };
  }
  const item = store.state.menu.find((m) => m.id === menuId);
  if (!item) return { aiEnabled: true, aiGenerated: true, answer: 'Позиция не найдена.' };

  const cleanQ = store.sanitizeForAI(userQuestion, 200);
  if (!item.techCard || !item.verifiedByChef) {
    return {
      aiEnabled: true,
      aiGenerated: true,
      badge: 'Ответ ИИ (данные неполные)',
      answer: `Данных недостаточно: техкарта позиции «${item.name}» неполная или не подтверждена шеф-поваром. ИИ не делает предположений о составе — уточните у шеф-повара или официанта лично.`,
      escalateToStaff: true,
    };
  }
  return {
    aiEnabled: true,
    aiGenerated: true,
    badge: 'Создано ИИ (не является подтверждением безопасности)',
    answer: `По утверждённой техкарте (${item.name}, v${item.version}): ${item.techCard}. Заявленные аллергены: ${item.allergens.length ? item.allergens.join(', ') : 'в списке не отмечены'}. Внимание: ИИ НЕ подтверждает безопасность блюда при аллергии — подтверждение только за шеф-поваром или старшим смены.`,
    questionEcho: cleanQ,
    escalateToStaff: true,
  };
}

function searchDocumentsWithACL(store, staffPerms, query) {
  // Check permissions BEFORE inspecting document contents (Section 8, AC #9)
  const q = store.sanitizeForAI(query, 120).toLowerCase();
  const accessibleDocs = store.state.documents.filter((doc) => {
    if (!staffPerms.has(doc.requiredPermission)) return false;
    return true;
  });

  const hits = accessibleDocs
    .filter((doc) => !q || doc.title.toLowerCase().includes(q) || doc.content.toLowerCase().includes(q) || doc.department.toLowerCase().includes(q))
    .map((doc) => ({
      id: doc.id,
      title: doc.title,
      department: doc.department,
      version: doc.version,
      snippet: doc.content.slice(0, 140),
    }));

  return {
    aiGenerated: store.state.settings.aiEnabled,
    badge: store.state.settings.aiEnabled ? 'Поиск ИИ (с проверкой прав до чтения)' : 'Обычный поиск (с проверкой прав)',
    results: hits,
  };
}

function aggregateReviewInsights(store) {
  const active = store.state.reviews.filter((r) => !r.deletedByGuest || r.ratings);
  const depts = ['kitchen', 'bar', 'hookah', 'service'];
  const summary = {};
  for (const d of depts) {
    const vals = active.map((r) => Number(r.ratings?.[d])).filter((v) => v >= 1 && v <= 5);
    summary[d] = vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)) : null;
  }
  const byShift = {};
  for (const r of active) {
    const sh = r.shiftName || 'Вечер';
    if (!byShift[sh]) byShift[sh] = { count: 0, sum: 0, ratingsCount: 0 };
    byShift[sh].count += 1;
    for (const d of depts) {
      const v = Number(r.ratings?.[d]);
      if (v >= 1 && v <= 5) {
        byShift[sh].sum += v;
        byShift[sh].ratingsCount += 1;
      }
    }
  }
  const shiftStats = Object.entries(byShift).map(([shift, s]) => ({
    shift,
    count: s.count,
    avg: s.ratingsCount ? Number((s.sum / s.ratingsCount).toFixed(2)) : null,
  }));

  return {
    aiGenerated: store.state.settings.aiEnabled,
    badge: store.state.settings.aiEnabled ? 'Сводка ИИ (по сменам и направлениям, без персоналий)' : 'Аналитика (по сменам и направлениям)',
    totalReviews: active.length,
    byDepartment: summary,
    byShift: shiftStats,
  };
}

module.exports = {
  rankPairings,
  draftGoogleMapsReview,
  summarizeTechCardCheck,
  searchDocumentsWithACL,
  aggregateReviewInsights,
};
