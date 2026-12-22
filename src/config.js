import fs from 'node:fs';
import path from 'node:path';

/**
 * Lightweight .env loader (zero dependencies, works both inside Docker and systemd/Node).
 * Existing process.env values always take precedence over .env file entries.
 */
export function loadDotEnv(envFilePath = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(envFilePath)) {
    return;
  }
  const content = fs.readFileSync(envFilePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function parseCsvList(value, fallback = []) {
  if (!value || typeof value !== 'string') return [...fallback];
  const items = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : [...fallback];
}

export function loadConfig() {
  loadDotEnv();

  const port = Number.parseInt(process.env.BRIDGE_PORT || '3080', 10);
  const dedupMinutes = Number.parseInt(process.env.DEDUP_WINDOW_MINUTES || '120', 10);

  return {
    port: Number.isFinite(port) ? port : 3080,
    host: process.env.BRIDGE_HOST || '0.0.0.0',
    dataDir: path.resolve(process.env.DATA_DIR || './data'),
    webhookSecret: (process.env.WHATSAPP_WEBHOOK_SECRET || '').trim(),
    dashboardPin: (process.env.DASHBOARD_PIN || '').trim(),
    dashboardUser: (process.env.DASHBOARD_USER || '').trim(),
    dashboardPass: (process.env.DASHBOARD_PASS || '').trim(),
    sessionSecret:
      (process.env.SESSION_SECRET || '').trim() ||
      (process.env.WHATSAPP_WEBHOOK_SECRET || '').trim() ||
      'opslog-bridge-default-session-secret',
    defaultSettings: {
      senderKeywords: parseCsvList(process.env.SENDER_KEYWORDS, [
        'NSD',
        'NCC',
        'SURVEILLANCE',
      ]),
      dedupWindowMinutes:
        Number.isFinite(dedupMinutes) && dedupMinutes > 0 ? dedupMinutes : 120,
      onlyRegisteredPops:
        String(process.env.ONLY_REGISTERED_POPS || 'false').toLowerCase() === 'true',
      ntfyTopicUrl: (process.env.NTFY_TOPIC_URL || '').trim(),
      ntfyToken: (process.env.NTFY_TOKEN || '').trim(),
    },
  };
}
