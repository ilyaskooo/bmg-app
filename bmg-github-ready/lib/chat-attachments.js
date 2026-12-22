// Safe validator & normalizer for chat photo and file attachments
const MAX_ATTACHMENTS = 5;
const MAX_DATA_URL_LEN = 4_200_000; // ~3 MB raw file

const ALLOWED_MIME_PREFIXES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/json',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/zip',
  'application/x-zip-compressed',
];

function sanitizeFileName(raw) {
  return String(raw || 'file')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .trim()
    .slice(0, 120) || 'file';
}

function validateAttachments(input, idFn) {
  if (!Array.isArray(input) || input.length === 0) return { attachments: [] };
  if (input.length > MAX_ATTACHMENTS) {
    return { error: `Можно прикрепить не более ${MAX_ATTACHMENTS} файлов за раз` };
  }
  const attachments = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const dataUrl = String(raw.dataUrl || '').trim();
    const m = dataUrl.match(/^data:([^;]+);base64,/i);
    if (!m) {
      return { error: 'Некорректный формат файла (требуется base64 data URL)' };
    }
    const mime = m[1].toLowerCase();
    if (!ALLOWED_MIME_PREFIXES.includes(mime)) {
      return { error: `Тип файла ${mime} не поддерживается` };
    }
    if (dataUrl.length > MAX_DATA_URL_LEN) {
      return { error: `Файл «${sanitizeFileName(raw.name)}» слишком большой (максимум ~3 МБ)` };
    }
    const isImage = mime.startsWith('image/');
    const approxBytes = Math.round(((dataUrl.length - m[0].length) * 3) / 4);
    attachments.push({
      id: idFn ? idFn('att') : `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: sanitizeFileName(raw.name || (isImage ? 'photo.jpg' : 'document')),
      mime,
      kind: isImage ? 'image' : 'file',
      size: Number(raw.size) > 0 ? Number(raw.size) : approxBytes,
      dataUrl,
    });
  }
  return { attachments };
}

module.exports = { validateAttachments, MAX_ATTACHMENTS };
