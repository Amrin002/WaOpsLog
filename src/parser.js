/**
 * Parser payload webhook GOWA & detektor alarm Input Voltage Down (PLN OFF).
 *
 * Mendukung:
 * 1. "Remind POP KLABRG Alarm Input Voltage Down sudah 22 menit"
 * 2. "Rekan Mapua, remind alarm input voltage down ABNPSO saat ini sudah 1 jam 13 menit"
 * 3. Format bot:
 *    🚨 TIKET BARU · Non Service Impact
 *    TIC-13497-2026
 *    POP ABNPSO ALARM INPUT VOLTAGE DOWN
 *    Area: MPA
 *    Node: ABNPSORE01
 *    Dibuat: 18 Dec 2026 01:30 WIB
 */

const IGNORE_PATTERNS = [
  { code: 'IGNORED_TICKET_CLOSED', regex: /\bTIKET\s+CLOSED\b/i },
  { code: 'IGNORED_RECAP_SUPOR', regex: /\bSUPOR\b/i },
  { code: 'IGNORED_RECAP_LIST', regex: /\bLIST\s+TIKET\s+OPEN\b/i },
  { code: 'IGNORED_HALONOC', regex: /#halonoc\b/i },
  { code: 'IGNORED_ALARM_CLEAR', regex: /\balarm\s+clear\b/i },
  {
    code: 'IGNORED_VOLTAGE_NORMAL',
    regex: /\b(?:input\s+)?voltage\s+(?:normal|ok|clear|up|restored)\b/i,
  },
];

const POP_STOPWORDS = new Set([
  'ALARM',
  'INPUT',
  'VOLTAGE',
  'DOWN',
  'SUDAH',
  'SAAT',
  'INI',
  'MENIT',
  'JAM',
  'REMIND',
  'REKAN',
  'TIKET',
  'BARU',
  'AREA',
  'NODE',
  'DIBUAT',
  'SERVICE',
  'IMPACT',
  'NON',
  'PLN',
  'OFF',
  'CLEAR',
]);

const MONTH_MAP = {
  jan: 0,
  januari: 0,
  january: 0,
  feb: 1,
  februari: 1,
  february: 1,
  mar: 2,
  maret: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  mei: 4,
  jun: 5,
  juni: 5,
  june: 5,
  jul: 6,
  juli: 6,
  july: 6,
  aug: 7,
  agu: 7,
  agt: 7,
  agustus: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  okt: 9,
  oktober: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  des: 11,
  desember: 11,
  december: 11,
};

const TZ_OFFSET_HOURS = {
  WIB: 7,
  WITA: 8,
  WIT: 9,
  UTC: 0,
  GMT: 0,
};

function firstNonEmpty(...values) {
  for (const val of values) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

function normalizeTimestamp(rawTs, fallbackNow = Date.now()) {
  if (rawTs === null || rawTs === undefined || rawTs === '') {
    return fallbackNow;
  }
  if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
    // Jika dalam detik (10 digit), ubah ke milidetik
    return rawTs < 1e12 ? Math.trunc(rawTs * 1000) : Math.trunc(rawTs);
  }
  if (typeof rawTs === 'string') {
    const trimmed = rawTs.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return n < 1e12 ? Math.trunc(n * 1000) : Math.trunc(n);
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallbackNow;
}

/**
 * Normalisasi berbagai variasi struktur payload webhook GOWA (v4/v5/v6/v7+ & raw Baileys/whatsmeow).
 */
export function extractGowaPayload(body, now = Date.now()) {
  const root = body && typeof body === 'object' ? body : {};
  const payload = root.payload && typeof root.payload === 'object' ? root.payload : {};
  const data = root.data && typeof root.data === 'object' ? root.data : {};
  const rootMsg = root.message && typeof root.message === 'object' ? root.message : {};
  const dataMsg = data.message && typeof data.message === 'object' ? data.message : {};
  const payloadMsg =
    payload.message && typeof payload.message === 'object' ? payload.message : {};

  const event = firstNonEmpty(root.event, root.type, payload.event, 'message').toLowerCase();

  const isFromMe = Boolean(
    payload.is_from_me ??
      payload.fromMe ??
      data.key?.fromMe ??
      root.is_from_me ??
      root.fromMe ??
      false
  );

  // Tangani teks pesan biasa maupun caption dari screenshot NMS (imageMessage / videoMessage / documentMessage)
  const text = firstNonEmpty(
    payload.body,
    payload.caption,
    payload.text,
    typeof payload.message === 'string' ? payload.message : '',
    payloadMsg.text,
    payloadMsg.conversation,
    payloadMsg.extendedTextMessage?.text,
    payloadMsg.imageMessage?.caption,
    payloadMsg.videoMessage?.caption,
    payloadMsg.documentMessage?.caption,
    typeof root.message === 'string' ? root.message : '',
    rootMsg.text,
    rootMsg.conversation,
    rootMsg.extendedTextMessage?.text,
    rootMsg.imageMessage?.caption,
    rootMsg.videoMessage?.caption,
    rootMsg.documentMessage?.caption,
    dataMsg.conversation,
    dataMsg.extendedTextMessage?.text,
    dataMsg.imageMessage?.caption,
    dataMsg.videoMessage?.caption,
    dataMsg.documentMessage?.caption,
    root.body,
    root.caption,
    root.text
  );

  const sender = firstNonEmpty(
    payload.from_name,
    payload.pushname,
    payload.pushName,
    payload.sender_name,
    root.pushname,
    root.pushName,
    root.from_name,
    root.sender_name,
    data.pushName,
    data.pushname,
    payload.from,
    data.key?.participant,
    root.from,
    data.key?.remoteJid
  );

  const chatId = firstNonEmpty(
    payload.chat_id,
    root.chat_id,
    data.key?.remoteJid,
    payload.from,
    root.from
  );

  const messageId = firstNonEmpty(payload.id, data.key?.id, root.id);

  const messageTs = normalizeTimestamp(
    payload.timestamp ?? data.messageTimestamp ?? root.timestamp,
    now
  );

  return {
    event,
    isFromMe,
    text,
    sender,
    chatId,
    messageId,
    messageTs,
  };
}

/**
 * Parsing string tanggal format Indonesia/Inggris: "18 Dec 2026 01:30 WIB"
 * Mengembalikan UTC epoch ms atau null jika tidak cocok.
 */
export function parseDibuatTimestamp(text) {
  const match = text.match(
    /Dibuat\s*:\s*(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\s+(\d{1,2})[.:](\d{2})(?:[.:](\d{2}))?\s*(WIB|WITA|WIT|UTC|GMT)?/i
  );
  if (!match) return null;

  const day = Number.parseInt(match[1], 10);
  const monthKey = match[2].toLowerCase();
  const year = Number.parseInt(match[3], 10);
  const hour = Number.parseInt(match[4], 10);
  const minute = Number.parseInt(match[5], 10);
  const second = match[6] ? Number.parseInt(match[6], 10) : 0;
  const tzKey = (match[7] || 'WIB').toUpperCase();

  const monthIdx = MONTH_MAP[monthKey];
  if (monthIdx === undefined) return null;
  if (day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;

  const offsetHours = TZ_OFFSET_HOURS[tzKey] ?? 7;
  const utcMs = Date.UTC(year, monthIdx, day, hour - offsetHours, minute, second, 0);
  return Number.isFinite(utcMs) ? utcMs : null;
}

/**
 * Parsing durasi dalam teks:
 * - "sudah 22 menit" -> 22
 * - "sudah 1 jam 13 menit" -> 73
 * - "sudah 2 jam" -> 120
 */
export function parseDurationMinutes(text) {
  // Pola "X jam Y menit" (dengan atau tanpa kata "sudah")
  const hoursAndMins = text.match(/\b(\d+)\s*jam\s*(?:(\d+)\s*(?:menit|mnt))?\b/i);
  if (hoursAndMins) {
    const hours = Number.parseInt(hoursAndMins[1], 10);
    const mins = hoursAndMins[2] ? Number.parseInt(hoursAndMins[2], 10) : 0;
    if (Number.isFinite(hours) && Number.isFinite(mins)) {
      return hours * 60 + mins;
    }
  }

  // Pola "Y menit"
  const onlyMins = text.match(/\b(\d+)\s*(?:menit|mnt)\b/i);
  if (onlyMins) {
    const mins = Number.parseInt(onlyMins[1], 10);
    if (Number.isFinite(mins)) {
      return mins;
    }
  }

  return null;
}

function isValidPopCode(candidate) {
  if (!candidate) return false;
  const upper = candidate.toUpperCase().trim();
  if (!/^[A-Z][A-Z0-9]{3,9}$/.test(upper)) return false;
  if (POP_STOPWORDS.has(upper)) return false;
  return true;
}

function extractSiteAndMetadata(text) {
  let site = '';
  let pattern = 'GENERIC';

  const isBotTicket = /\bTIKET\s+BARU\b/i.test(text);

  // Pola 3: Bot TIKET BARU -> "POP ABNPSO ALARM INPUT VOLTAGE DOWN"
  const botPopMatch = text.match(
    /\bPOP\s+([A-Z0-9]{4,10})\s+ALARM\s+INPUT\s+VOLTAGE\s+DOWN\b/i
  );
  if (botPopMatch && isValidPopCode(botPopMatch[1])) {
    site = botPopMatch[1].toUpperCase();
    pattern = isBotTicket ? 'BOT_TIKET_BARU' : 'REMIND_POP';
  }

  // Pola 1: "Remind POP KLABRG Alarm Input Voltage Down sudah 22 menit" atau "POP <SITE>"
  if (!site) {
    const remindPopMatch = text.match(/\bPOP\s+([A-Z0-9]{4,10})\b/i);
    if (remindPopMatch && isValidPopCode(remindPopMatch[1])) {
      site = remindPopMatch[1].toUpperCase();
      pattern = isBotTicket ? 'BOT_TIKET_BARU' : 'REMIND_POP';
    }
  }

  // Pola 2: "Rekan Mapua, remind alarm input voltage down ABNPSO saat ini sudah 1 jam 13 menit"
  if (!site) {
    const afterDownMatch = text.match(
      /input\s+voltage\s+down\s+(?:di\s+|pop\s+)?([A-Z0-9]{4,10})\b/i
    );
    if (afterDownMatch && isValidPopCode(afterDownMatch[1])) {
      site = afterDownMatch[1].toUpperCase();
      pattern = 'REMIND_INLINE';
    }
  }

  // Ekstraksi metadata tambahan dari format bot
  const ticketMatch = text.match(/\b(TIC-\d+-\d+)\b/i);
  const ticketId = ticketMatch ? ticketMatch[1].toUpperCase() : '';

  const areaMatch = text.match(/^\s*Area\s*:\s*([^\r\n]+)/im);
  const parsedArea = areaMatch ? areaMatch[1].trim() : '';

  const nodeMatch = text.match(/^\s*Node\s*:\s*([A-Z0-9_-]+)/im);
  const node = nodeMatch ? nodeMatch[1].trim().toUpperCase() : '';

  // Fallback terakhir jika hanya ada baris Node: ABNPSORE01
  if (!site && node && /^[A-Z]{6}/.test(node)) {
    const nodePrefix = node.slice(0, 6);
    if (isValidPopCode(nodePrefix)) {
      site = nodePrefix;
      pattern = isBotTicket ? 'BOT_TIKET_BARU' : 'NODE_FALLBACK';
    }
  }

  return {
    site,
    pattern,
    ticketId,
    parsedArea,
    node,
  };
}

function buildSummary(text) {
  const compact = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (compact.length <= 160) return compact;
  return `${compact.slice(0, 157)}...`;
}

/**
 * Parse satu pesan yang sudah dinormalisasi untuk menentukan apakah ini alarm PLN OFF valid.
 */
export function parseAlarmMessage(
  { text = '', sender = '', messageTs = Date.now() },
  { senderKeywords = ['NSD', 'NCC', 'SURVEILLANCE'] } = {}
) {
  const cleanText = String(text || '').trim();
  const cleanSender = String(sender || '').trim();
  const refTs = Number.isFinite(Number(messageTs)) ? Number(messageTs) : Date.now();

  if (!cleanText) {
    return { matched: false, reason: 'EMPTY_MESSAGE' };
  }

  // 1. Cek daftar pesan yang wajib diabaikan
  for (const rule of IGNORE_PATTERNS) {
    if (rule.regex.test(cleanText)) {
      return { matched: false, reason: rule.code };
    }
  }

  // 2. Cek apakah ini format pesan otomatis TIKET BARU
  const isNewTicketBot = /\bTIKET\s+BARU\b/i.test(cleanText);

  // 3. Filter pengirim (berdasarkan kata kunci yang dikonfigurasi) ATAU pesan otomatis TIKET BARU
  const normalizedKeywords = (senderKeywords || [])
    .map((kw) => String(kw || '').trim().toLowerCase())
    .filter(Boolean);
  const senderLower = cleanSender.toLowerCase();
  const isAllowedSender =
    isNewTicketBot ||
    (normalizedKeywords.length > 0 &&
      normalizedKeywords.some((kw) => senderLower.includes(kw)));

  if (!isAllowedSender) {
    return { matched: false, reason: 'FILTERED_SENDER' };
  }

  // 4. Harus merupakan alarm Input Voltage Down
  if (!/input\s+voltage\s+down/i.test(cleanText)) {
    return { matched: false, reason: 'NOT_VOLTAGE_DOWN' };
  }

  // 5. Ekstrak kode POP & metadata
  const { site, pattern, ticketId, parsedArea, node } = extractSiteAndMetadata(cleanText);
  if (!site) {
    return { matched: false, reason: 'POP_CODE_NOT_FOUND' };
  }

  // 6. Hitung downTs & durasi (menit)
  let downTs = refTs;
  let minutes = 0;
  let timeSource = 'MESSAGE_TS';

  const dibuatTs = parseDibuatTimestamp(cleanText);
  if (dibuatTs !== null) {
    downTs = dibuatTs;
    minutes = Math.max(0, Math.round((refTs - dibuatTs) / 60_000));
    timeSource = 'DIBUAT_TIMESTAMP';
  } else {
    const durationMinutes = parseDurationMinutes(cleanText);
    if (durationMinutes !== null) {
      minutes = durationMinutes;
      downTs = refTs - durationMinutes * 60_000;
      timeSource = 'DURATION_BACKCALC';
    }
  }

  return {
    matched: true,
    reason: 'ALARM_MATCHED',
    site,
    pattern,
    ticketId,
    parsedArea,
    node,
    downTs,
    minutes,
    timeSource,
    sender: cleanSender || (isNewTicketBot ? 'BOT-TIKET' : 'UNKNOWN'),
    summary: buildSummary(cleanText),
    rawMessage: cleanText,
  };
}
