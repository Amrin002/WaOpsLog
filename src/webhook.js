import crypto from 'node:crypto';
import { extractGowaPayload, parseAlarmMessage } from './parser.js';
import { buildOpsLogDeepLink } from './deeplink.js';
import { sendNtfyNotification } from './ntfy.js';

function safeEqualString(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifikasi signature webhook GOWA (X-Hub-Signature-256: sha256=<hex>)
 * atau fallback header X-Webhook-Secret.
 */
export function verifyGowaSignature(rawBody, headers = {}, secret = '') {
  const trimmedSecret = String(secret || '').trim();
  if (!trimmedSecret) {
    return { valid: true, mode: 'NO_SECRET_CONFIGURED' };
  }

  const normalizedHeaders = {};
  for (const [key, val] of Object.entries(headers || {})) {
    normalizedHeaders[key.toLowerCase()] = Array.isArray(val) ? val[0] : val;
  }

  const bodyBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(String(rawBody || ''), 'utf8');

  const expectedHex = crypto
    .createHmac('sha256', trimmedSecret)
    .update(bodyBuffer)
    .digest('hex');
  const expectedPrefixed = `sha256=${expectedHex}`;

  const sigHeader =
    normalizedHeaders['x-hub-signature-256'] ||
    normalizedHeaders['x-webhook-signature-256'] ||
    normalizedHeaders['x-hub-signature'] ||
    '';

  if (sigHeader) {
    const cleanSig = String(sigHeader).trim();
    if (safeEqualString(cleanSig, expectedPrefixed) || safeEqualString(cleanSig, expectedHex)) {
      return { valid: true, mode: 'HMAC_SHA256' };
    }
    return { valid: false, mode: 'HMAC_MISMATCH' };
  }

  const directSecret =
    normalizedHeaders['x-webhook-secret'] || normalizedHeaders['x-gowa-secret'] || '';
  if (directSecret && safeEqualString(String(directSecret).trim(), trimmedSecret)) {
    return { valid: true, mode: 'DIRECT_SECRET' };
  }

  return { valid: false, mode: 'MISSING_SIGNATURE' };
}

/**
 * Orkestrasi penuh pemrosesan webhook GOWA / Simulator:
 * 1. Verifikasi HMAC signature (kecuali simulasi internal terautentikasi)
 * 2. Normalisasi payload GOWA
 * 3. Parse alarm Input Voltage Down (3 pola + filter pengirim + ignore)
 * 4. Cek mapping POP & filter "Hanya POP Terdaftar"
 * 5. Cek anti-duplikat (alarm aktif atau masih dalam jendela waktu dedup)
 * 6. Buat Deep Link opslog://alert?... & kirim push notification ntfy
 */
export async function processWebhookEvent({
  rawBody,
  parsedBody,
  headers = {},
  isSimulation = false,
  sendNtfy = true,
  store,
  webhookSecret = '',
  fetchImpl = fetch,
  now = Date.now(),
}) {
  if (!isSimulation) {
    const sigCheck = verifyGowaSignature(rawBody, headers, webhookSecret);
    if (!sigCheck.valid) {
      store.appendWebhookLog({
        action: 'INVALID_SIGNATURE',
        reason: sigCheck.mode,
        sender: '-',
        site: '',
        preview: 'Signature webhook GOWA tidak valid atau tidak ditemukan',
      });
      return {
        httpStatus: 401,
        status: 'INVALID_SIGNATURE',
        reason: sigCheck.mode,
      };
    }
  }

  const normalized = extractGowaPayload(parsedBody, now);

  // Abaikan event non-message (misal message.ack, receipt, presence)
  if (normalized.event && !normalized.event.includes('message')) {
    return {
      httpStatus: 200,
      status: 'IGNORED',
      reason: `NON_MESSAGE_EVENT:${normalized.event}`,
    };
  }

  // Abaikan pesan yang dikirim oleh akun sendiri (kecuali simulasi)
  if (normalized.isFromMe && !isSimulation) {
    return {
      httpStatus: 200,
      status: 'IGNORED',
      reason: 'FROM_ME',
    };
  }

  const settings = store.getSettings();
  const parsed = parseAlarmMessage(
    {
      text: normalized.text,
      sender: normalized.sender,
      messageTs: normalized.messageTs,
    },
    { senderKeywords: settings.senderKeywords }
  );

  if (!parsed.matched) {
    const action =
      parsed.reason === 'FILTERED_SENDER' ? 'FILTERED_SENDER' : 'IGNORED';
    if (normalized.text) {
      store.appendWebhookLog({
        action,
        reason: parsed.reason,
        sender: normalized.sender || '-',
        site: '',
        preview: normalized.text.replace(/\s+/g, ' ').slice(0, 120),
      });
    }
    return {
      httpStatus: 200,
      status: action,
      reason: parsed.reason,
    };
  }

  // Lengkapi Area & Kota dari tabel mapping POP lokal
  const popMapping = store.findPopMapping(parsed.site);
  if (settings.onlyRegisteredPops && !popMapping) {
    store.appendWebhookLog({
      action: 'FILTERED_POP',
      reason: 'POP_NOT_REGISTERED',
      sender: parsed.sender,
      site: parsed.site,
      preview: parsed.summary,
    });
    return {
      httpStatus: 200,
      status: 'FILTERED_POP',
      reason: 'POP_NOT_REGISTERED',
      site: parsed.site,
    };
  }

  const area = popMapping?.area || parsed.parsedArea || '';
  const kota = popMapping?.kota || '';

  const deepLink = buildOpsLogDeepLink({
    site: parsed.site,
    area,
    kota,
    downTs: parsed.downTs,
    minutes: parsed.minutes,
    sender: parsed.sender,
    msg: parsed.summary,
  });

  // Cek Anti-Duplikat
  const existingAlarm = store.findDedupConflict(parsed.site, now);
  if (existingAlarm) {
    const updated = store.touchDuplicateAlarm(existingAlarm.id, {
      minutes: parsed.minutes,
      downTs: parsed.downTs,
      summary: parsed.summary,
      deepLink,
      rawMessage: parsed.rawMessage,
    });

    store.appendWebhookLog({
      action: 'DEDUPED',
      reason:
        existingAlarm.status === 'ACTIVE'
          ? 'ACTIVE_ALARM_EXISTS'
          : 'WITHIN_DEDUP_WINDOW',
      sender: parsed.sender,
      site: parsed.site,
      preview: `Remind #${updated?.remindCount || 2}: ${parsed.summary}`,
    });

    return {
      httpStatus: 200,
      status: 'DEDUPED',
      reason:
        existingAlarm.status === 'ACTIVE'
          ? 'ACTIVE_ALARM_EXISTS'
          : 'WITHIN_DEDUP_WINDOW',
      alarm: updated,
    };
  }

  // Alarm baru yang valid -> kirim ntfy jika dikonfigurasi
  let ntfyResult = {
    sent: false,
    skipped: true,
    status: sendNtfy ? 'NTFY_NOT_CONFIGURED' : 'SIMULATION_NO_NTFY',
    message: '',
  };

  const draftAlarm = {
    site: parsed.site,
    area,
    kota,
    ticketId: parsed.ticketId,
    node: parsed.node,
    sender: parsed.sender,
    chatId: normalized.chatId,
    downTs: parsed.downTs,
    minutes: parsed.minutes,
    timeSource: parsed.timeSource,
    pattern: parsed.pattern,
    summary: parsed.summary,
    rawMessage: parsed.rawMessage,
    deepLink,
    isSimulation,
  };

  if (sendNtfy && settings.ntfyTopicUrl) {
    ntfyResult = await sendNtfyNotification({
      topicUrl: settings.ntfyTopicUrl,
      token: settings.ntfyToken,
      alarm: draftAlarm,
      fetchImpl,
    });
  }

  const savedAlarm = store.createAlarm({
    ...draftAlarm,
    firstSeenAt: now,
    lastSeenAt: now,
    ntfySent: ntfyResult.sent,
    ntfyStatus: ntfyResult.status,
  });

  store.appendWebhookLog({
    action: 'TRIGGERED',
    reason: `${parsed.pattern} · ntfy:${ntfyResult.status}`,
    sender: parsed.sender,
    site: parsed.site,
    preview: parsed.summary,
  });

  return {
    httpStatus: 200,
    status: 'TRIGGERED',
    alarm: savedAlarm,
    ntfy: ntfyResult,
  };
}
