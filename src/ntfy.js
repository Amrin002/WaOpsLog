/**
 * Client push notification ke ntfy (publik ntfy.sh maupun self-hosted).
 * Mengirim Title, Priority high, Click URL & Action Button langsung ke opslog://alert?...
 */

function formatDuration(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h > 0 && m > 0) return `${h} jam ${m} menit`;
  if (h > 0) return `${h} jam`;
  return `${m} menit`;
}

export async function sendNtfyNotification({ topicUrl, token = '', alarm, fetchImpl = fetch }) {
  const url = String(topicUrl || '').trim();
  if (!url) {
    return {
      sent: false,
      skipped: true,
      status: 'NTFY_NOT_CONFIGURED',
      message: 'NTFY_TOPIC_URL belum diisi',
    };
  }

  const title = `PLN OFF: POP ${alarm.site}`;
  const locationParts = [alarm.area, alarm.kota].filter(Boolean).join(' · ');
  const downTimeStr = new Date(alarm.downTs).toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const bodyLines = [
    locationParts ? `Lokasi: ${locationParts}` : null,
    `Durasi Down: ${formatDuration(alarm.minutes)} (sejak ${downTimeStr})`,
    alarm.ticketId ? `Tiket: ${alarm.ticketId}` : null,
    `Pengirim: ${alarm.sender || 'System'}`,
    `Pesan: ${alarm.summary}`,
  ].filter(Boolean);

  const headers = {
    'Content-Type': 'text/plain; charset=utf-8',
    Title: title,
    Priority: 'high',
    Tags: 'zap,warning',
    Click: alarm.deepLink,
    Actions: `view, Buka di OpsLog, ${alarm.deepLink}, clear=true`,
  };

  if (token && token.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: bodyLines.join('\n'),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      return {
        sent: false,
        skipped: false,
        status: `HTTP_${response.status}`,
        message: errText.slice(0, 200) || `HTTP ${response.status}`,
      };
    }

    return {
      sent: true,
      skipped: false,
      status: 'SENT',
      message: `Terkirim ke ${url}`,
    };
  } catch (error) {
    return {
      sent: false,
      skipped: false,
      status: 'NETWORK_ERROR',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
