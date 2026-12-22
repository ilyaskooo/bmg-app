const { isSafeExternalHttpsUrl } = require('./http-utils');

// Shared BMG AI Engine (single API key for whole CRM, STRICT per-staff isolated sessions!)
// Zero external dependencies — uses built-in Node 22 fetch().
// Supports: Google Gemini (AIza...), OpenAI (sk-...), OpenRouter (sk-or-...), Groq (gsk_...), or custom OpenAI-compatible URL.

function detectProvider(apiKey, explicitProvider = 'auto') {
  if (explicitProvider && explicitProvider !== 'auto') return explicitProvider;
  const k = String(apiKey || '').trim();
  if (k.startsWith('AIza')) return 'gemini';
  if (k.startsWith('sk-or-')) return 'openrouter';
  if (k.startsWith('gsk_')) return 'groq';
  return 'openai';
}

function defaultModelFor(provider) {
  if (provider === 'gemini') return 'gemini-2.0-flash';
  if (provider === 'openrouter') return 'openai/gpt-4o-mini';
  if (provider === 'groq') return 'llama-3.3-70b-versatile';
  return 'gpt-4o-mini';
}

function defaultBaseUrlFor(provider) {
  if (provider === 'openrouter') return 'https://openrouter.ai/api/v1/chat/completions';
  if (provider === 'groq') return 'https://api.groq.com/openai/v1/chat/completions';
  return 'https://api.openai.com/v1/chat/completions';
}

function maskApiKey(key) {
  const k = String(key || '').trim();
  if (!k) return '';
  if (k.length <= 8) return '••••';
  return `${k.slice(0, 4)}…${k.slice(-4)}`;
}

function buildSystemPrompt(store, staff, perms) {
  const s = store.state;
  const roleNames = (staff.roles || []).join(', ');
  const stopList = (s.menu || []).filter((m) => m.stopList).map((m) => m.name);
  const openOrders = (s.orders || []).filter((o) => !o.isDemo && o.status !== 'closed' && o.status !== 'cancelled').length;
  const tablesFree = (s.tables || []).filter((t) => t.status === 'free').length;
  const tablesOcc = (s.tables || []).filter((t) => t.status === 'green' || t.status === 'red').length;
  const lines = [
    `Ты — BMG AI, внутренний ассистент операционной системы Be My Guest Lounge (Баку).`,
    `Текущий собеседник (СТРОГО изолированный сеанс): ${staff.name} | ID: ${staff.id} | Отдел: ${staff.department || 'не указан'} | Роли: ${roleNames}.`,
    `НЕ ПУТАЙ этого сотрудника с другими пользователями CRM и не ссылайся на чужие личные чаты или сеансы.`,
    `Отвечай кратко, по делу и дружелюбно на том языке, на котором пишет сотрудник (чаще всего русский, азербайджанский или английский).`,
    `КРИТИЧЕСКИЕ ПРАВИЛА:`,
    `1. Ты НЕ ИМЕЕШЬ ПРАВА подтверждать безопасность блюда при аллергии — всегда направляй к шеф-повару или старшему смены.`,
    `2. Ты не отменяешь брони и не принимаешь финансовые решения самостоятельно.`,
    `3. Текущее состояние зала: свободно столов — ${tablesFree}, занято/счёт — ${tablesOcc}, активных заказов — ${openOrders}, позиций в меню — ${(s.menu || []).length}, в стоп-листе — ${stopList.length}${stopList.length ? ` (${stopList.slice(0, 12).join(', ')})` : ''}.`,
  ];
  if (perms.has('finance.view') || perms.has('analytics.view')) {
    const todayBiz = new Date().toISOString().slice(0, 10);
    const todayBookings = (s.bookings || []).filter((b) => !b.isDemo && b.date === todayBiz).length;
    lines.push(`4. Броней на сегодня (${todayBiz}): ${todayBookings}.`);
  } else {
    lines.push(`4. У этого сотрудника нет прав на финансовые данные — не придумывай и не раскрывай выручку или закрытые отчёты.`);
  }
  return lines.join('\n');
}

async function callBMGAI({ store, staff, perms, history, userText, attachments = [] }) {
  if (!store.state.settings.aiEnabled) {
    return {
      text: 'BMG AI временно отключён в настройках CRM. Включите переключатель «ИИ-помощник» в разделе «Настройки».',
      provider: 'disabled',
      model: 'off',
    };
  }
  const cfg = store.state.aiConfig || {};
  const apiKey = String(cfg.apiKey || process.env.BMG_AI_API_KEY || '').trim();
  if (!apiKey) {
    return {
      text: 'API-ключ BMG AI ещё не указан. Администратор может просто вставить ключ (OpenAI, Gemini, OpenRouter или Groq) в «Настройки → BMG AI» или через кнопку «Ключ AI» прямо в шапке этого чата. Сеанс у каждого сотрудника изолирован.',
      provider: 'unconfigured',
      model: 'none',
    };
  }

  const provider = detectProvider(apiKey, cfg.provider || 'auto');
  const model = String(cfg.model || '').trim() || defaultModelFor(provider);
  const sysPrompt = buildSystemPrompt(store, staff, perms);

  // Keep last 20 messages strictly from THIS staff member's session
  const trimmed = (history || []).slice(-20);
  const attachNote = attachments.length
    ? `\n[Прикреплено файлов: ${attachments.map((a) => `${a.name} (${a.kind})`).join(', ')}]`
    : '';
  const finalUserText = `${userText || 'Посмотри вложение.'}${attachNote}`;

  if (provider === 'gemini') {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const contents = trimmed.map((m) => ({
      role: m.sender === 'ai' ? 'model' : 'user',
      parts: [{ text: m.text || '' }],
    }));
    const currentParts = [{ text: finalUserText }];
    for (const att of attachments.slice(0, 2)) {
      if (att.kind === 'image' && att.dataUrl) {
        const mm = att.dataUrl.match(/^data:([^;]+);base64,(.+)$/i);
        if (mm) currentParts.push({ inline_data: { mime_type: mm[1], data: mm[2] } });
      }
    }
    contents.push({ role: 'user', parts: currentParts });

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: sysPrompt }] },
        contents,
        generationConfig: { temperature: 0.4, maxOutputTokens: 900 },
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error?.message || `Gemini API HTTP ${resp.status}`);
    }
    const reply = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
    return { text: reply || 'Пустой ответ от Gemini.', provider, model };
  }

  // OpenAI-compatible (OpenAI, OpenRouter, Groq, or custom baseUrl)
  const rawCustomUrl = String(cfg.baseUrl || '').trim();
  if (rawCustomUrl && !isSafeExternalHttpsUrl(rawCustomUrl)) {
    throw new Error('Недопустимый Custom Base URL (разрешён только публичный HTTPS)');
  }
  const url = rawCustomUrl || defaultBaseUrlFor(provider);
  const messages = [
    { role: 'system', content: sysPrompt },
    ...trimmed.map((m) => ({
      role: m.sender === 'ai' ? 'assistant' : 'user',
      content: m.text || '',
    })),
  ];

  const imgAtts = attachments.filter((a) => a.kind === 'image' && a.dataUrl).slice(0, 2);
  if (imgAtts.length && (provider === 'openai' || provider === 'openrouter')) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: finalUserText },
        ...imgAtts.map((a) => ({ type: 'image_url', image_url: { url: a.dataUrl } })),
      ],
    });
  } else {
    messages.push({ role: 'user', content: finalUserText });
  }

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.4,
      max_tokens: 900,
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error?.message || `AI API HTTP ${resp.status}`);
  }
  const reply = String(data.choices?.[0]?.message?.content || '').trim();
  return { text: reply || 'Пустой ответ от модели.', provider, model };
}

module.exports = { callBMGAI, detectProvider, defaultModelFor, maskApiKey };
