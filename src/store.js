import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_POP_MAPPINGS = [
  { site: 'KLABRG', area: 'MPA', kota: 'Kolaka' },
  { site: 'ABNPSO', area: 'MPA', kota: 'Ambon' },
  { site: 'TMKBPY', area: 'MPA', kota: 'Timika' },
  { site: 'TLAASP', area: 'MPA', kota: 'Tual' },
  { site: 'MRKKLA', area: 'MPA', kota: 'Merauke' },
];

const MAX_ALARMS = 500;
const MAX_LOGS = 150;

export class BridgeStore {
  constructor(dataDir, defaultSettings = {}) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'opslog-bridge.json');
    this.defaultSettings = {
      senderKeywords: ['NSD', 'NCC', 'SURVEILLANCE'],
      dedupWindowMinutes: 120,
      onlyRegisteredPops: false,
      ntfyTopicUrl: '',
      ntfyToken: '',
      ...defaultSettings,
    };
    this.state = this.#load();
  }

  #load() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (!fs.existsSync(this.dbPath)) {
      const initial = {
        version: 1,
        settings: { ...this.defaultSettings },
        popMappings: [...DEFAULT_POP_MAPPINGS],
        alarms: [],
        webhookLogs: [],
      };
      this.#persist(initial);
      return initial;
    }

    try {
      const raw = fs.readFileSync(this.dbPath, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        version: 1,
        settings: {
          ...this.defaultSettings,
          ...(parsed.settings || {}),
        },
        popMappings: Array.isArray(parsed.popMappings)
          ? parsed.popMappings
          : [...DEFAULT_POP_MAPPINGS],
        alarms: Array.isArray(parsed.alarms) ? parsed.alarms : [],
        webhookLogs: Array.isArray(parsed.webhookLogs) ? parsed.webhookLogs : [],
      };
    } catch {
      const backupPath = `${this.dbPath}.corrupt.${Date.now()}`;
      try {
        fs.copyFileSync(this.dbPath, backupPath);
      } catch {
        // ignore backup failure
      }
      const fallback = {
        version: 1,
        settings: { ...this.defaultSettings },
        popMappings: [...DEFAULT_POP_MAPPINGS],
        alarms: [],
        webhookLogs: [],
      };
      this.#persist(fallback);
      return fallback;
    }
  }

  #persist(nextState = this.state) {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmpPath = `${this.dbPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(nextState, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.dbPath);
  }

  getSettings() {
    return { ...this.state.settings };
  }

  updateSettings(patch) {
    const next = { ...this.state.settings };
    if (Array.isArray(patch.senderKeywords)) {
      next.senderKeywords = patch.senderKeywords
        .map((s) => String(s).trim().toUpperCase())
        .filter(Boolean);
    } else if (typeof patch.senderKeywords === 'string') {
      next.senderKeywords = patch.senderKeywords
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
    }

    if (patch.dedupWindowMinutes !== undefined) {
      const num = Number.parseInt(String(patch.dedupWindowMinutes), 10);
      if (Number.isFinite(num) && num >= 1 && num <= 1440) {
        next.dedupWindowMinutes = num;
      }
    }

    if (patch.onlyRegisteredPops !== undefined) {
      next.onlyRegisteredPops = Boolean(patch.onlyRegisteredPops);
    }

    if (typeof patch.ntfyTopicUrl === 'string') {
      next.ntfyTopicUrl = patch.ntfyTopicUrl.trim();
    }

    if (typeof patch.ntfyToken === 'string') {
      next.ntfyToken = patch.ntfyToken.trim();
    }

    this.state.settings = next;
    this.#persist();
    return this.getSettings();
  }

  getPopMappings() {
    return [...this.state.popMappings].sort((a, b) => a.site.localeCompare(b.site));
  }

  findPopMapping(site) {
    const key = String(site || '').toUpperCase().trim();
    return this.state.popMappings.find((item) => item.site === key) || null;
  }

  upsertPopMapping({ site, area = '', kota = '' }) {
    const normalizedSite = String(site || '')
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '')
      .trim();
    if (!normalizedSite) {
      throw new Error('Kode POP tidak valid');
    }

    const entry = {
      site: normalizedSite,
      area: String(area || '').trim(),
      kota: String(kota || '').trim(),
    };

    const idx = this.state.popMappings.findIndex((item) => item.site === normalizedSite);
    if (idx >= 0) {
      this.state.popMappings[idx] = entry;
    } else {
      this.state.popMappings.push(entry);
    }
    this.#persist();
    return entry;
  }

  deletePopMapping(site) {
    const key = String(site || '').toUpperCase().trim();
    const before = this.state.popMappings.length;
    this.state.popMappings = this.state.popMappings.filter((item) => item.site !== key);
    if (this.state.popMappings.length !== before) {
      this.#persist();
      return true;
    }
    return false;
  }

  getAlarms() {
    return [...this.state.alarms];
  }

  /**
   * Cek apakah kode POP sedang dalam jendela anti-duplikat:
   * - Masih ada alarm berstatus ACTIVE untuk POP tersebut, ATAU
   * - Pernah memicu alarm dalam jendela `dedupWindowMinutes` dan belum di-reset dedup-nya.
   */
  findDedupConflict(site, now = Date.now()) {
    const key = String(site || '').toUpperCase().trim();
    const windowMs = (this.state.settings.dedupWindowMinutes || 120) * 60_000;

    return (
      this.state.alarms.find((alarm) => {
        if (alarm.site !== key) return false;
        if (alarm.status === 'ACTIVE') return true;
        if (alarm.dedupReset) return false;
        return now - alarm.firstSeenAt < windowMs;
      }) || null
    );
  }

  createAlarm(alarmData) {
    const record = {
      id: crypto.randomUUID(),
      status: 'ACTIVE',
      dedupReset: false,
      remindCount: 1,
      firstSeenAt: Date.now(),
      lastSeenAt: Date.now(),
      clearedAt: null,
      ...alarmData,
    };
    this.state.alarms.unshift(record);
    if (this.state.alarms.length > MAX_ALARMS) {
      this.state.alarms.length = MAX_ALARMS;
    }
    this.#persist();
    return record;
  }

  touchDuplicateAlarm(alarmId, patch = {}) {
    const alarm = this.state.alarms.find((a) => a.id === alarmId);
    if (!alarm) return null;
    alarm.remindCount = (alarm.remindCount || 1) + 1;
    alarm.lastSeenAt = Date.now();
    if (patch.minutes !== undefined && patch.minutes >= (alarm.minutes || 0)) {
      alarm.minutes = patch.minutes;
    }
    if (patch.downTs && (!alarm.downTs || patch.downTs < alarm.downTs)) {
      alarm.downTs = patch.downTs;
    }
    if (patch.summary) {
      alarm.summary = patch.summary;
    }
    if (patch.deepLink) {
      alarm.deepLink = patch.deepLink;
    }
    if (patch.rawMessage) {
      alarm.rawMessage = patch.rawMessage;
    }
    this.#persist();
    return alarm;
  }

  clearAlarm(alarmId) {
    const alarm = this.state.alarms.find((a) => a.id === alarmId);
    if (!alarm) return null;
    alarm.status = 'CLEARED';
    alarm.dedupReset = true;
    alarm.clearedAt = Date.now();
    this.#persist();
    return alarm;
  }

  clearAllActiveAlarms() {
    const now = Date.now();
    let count = 0;
    for (const alarm of this.state.alarms) {
      if (alarm.status === 'ACTIVE' || !alarm.dedupReset) {
        alarm.status = 'CLEARED';
        alarm.dedupReset = true;
        alarm.clearedAt = alarm.clearedAt || now;
        count += 1;
      }
    }
    if (count > 0) {
      this.#persist();
    }
    return count;
  }

  deleteAlarm(alarmId) {
    const before = this.state.alarms.length;
    this.state.alarms = this.state.alarms.filter((a) => a.id !== alarmId);
    if (this.state.alarms.length !== before) {
      this.#persist();
      return true;
    }
    return false;
  }

  appendWebhookLog(entry) {
    const log = {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      ...entry,
    };
    this.state.webhookLogs.unshift(log);
    if (this.state.webhookLogs.length > MAX_LOGS) {
      this.state.webhookLogs.length = MAX_LOGS;
    }
    this.#persist();
    return log;
  }

  getWebhookLogs() {
    return [...this.state.webhookLogs];
  }

  getDashboardSnapshot() {
    const activeCount = this.state.alarms.filter((a) => a.status === 'ACTIVE').length;
    const clearedCount = this.state.alarms.filter((a) => a.status === 'CLEARED').length;
    return {
      stats: {
        activeAlarms: activeCount,
        clearedAlarms: clearedCount,
        totalAlarms: this.state.alarms.length,
        registeredPops: this.state.popMappings.length,
      },
      settings: this.getSettings(),
      popMappings: this.getPopMappings(),
      alarms: this.getAlarms(),
      webhookLogs: this.getWebhookLogs().slice(0, 40),
    };
  }
}
