import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  extractGowaPayload,
  parseAlarmMessage,
  parseDibuatTimestamp,
  parseDurationMinutes,
} from '../src/parser.js';
import { buildOpsLogDeepLink } from '../src/deeplink.js';
import { verifyGowaSignature, processWebhookEvent } from '../src/webhook.js';
import { BridgeStore } from '../src/store.js';
import { createBridgeServer } from '../src/server.js';

test('Pola 1: Remind POP KLABRG Alarm Input Voltage Down sudah 22 menit', () => {
  const refTs = Date.UTC(2026, 11, 18, 5, 0, 0);
  const res = parseAlarmMessage({
    text: 'Remind POP KLABRG Alarm Input Voltage Down sudah 22 menit',
    sender: 'NSD Surveillance',
    messageTs: refTs,
  });

  assert.equal(res.matched, true);
  assert.equal(res.site, 'KLABRG');
  assert.equal(res.minutes, 22);
  assert.equal(res.downTs, refTs - 22 * 60_000);
  assert.equal(res.timeSource, 'DURATION_BACKCALC');
});

test('Pola 2: Rekan Mapua, remind alarm input voltage down ABNPSO saat ini sudah 1 jam 13 menit', () => {
  const refTs = Date.UTC(2026, 11, 18, 6, 30, 0);
  const res = parseAlarmMessage({
    text: 'Rekan Mapua, remind alarm input voltage down ABNPSO saat ini sudah 1 jam 13 menit',
    sender: 'NCC Regional',
    messageTs: refTs,
  });

  assert.equal(res.matched, true);
  assert.equal(res.site, 'ABNPSO');
  assert.equal(res.minutes, 73);
  assert.equal(res.downTs, refTs - 73 * 60_000);
  assert.equal(res.pattern, 'REMIND_INLINE');
});

test('Pola 3: Format bot TIKET BARU dengan Dibuat WIB tetap diproses meski pengirim bukan NSD/NCC', () => {
  const botText = [
    '🚨 TIKET BARU · Non Service Impact',
    'TIC-13497-2026',
    'POP ABNPSO ALARM INPUT VOLTAGE DOWN',
    'Area: MPA',
    'Node: ABNPSORE01',
    'Dibuat: 18 Dec 2026 01:30 WIB',
  ].join('\n');

  // 18 Dec 2026 01:30 WIB = 17 Dec 2026 18:30 UTC
  const expectedDownTs = Date.UTC(2026, 11, 17, 18, 30, 0);
  const refTs = expectedDownTs + 15 * 60_000;

  const res = parseAlarmMessage({
    text: botText,
    sender: 'Monitoring Bot',
    messageTs: refTs,
  });

  assert.equal(res.matched, true);
  assert.equal(res.site, 'ABNPSO');
  assert.equal(res.ticketId, 'TIC-13497-2026');
  assert.equal(res.parsedArea, 'MPA');
  assert.equal(res.node, 'ABNPSORE01');
  assert.equal(res.downTs, expectedDownTs);
  assert.equal(res.minutes, 15);
  assert.equal(res.pattern, 'BOT_TIKET_BARU');
});

test('Abaikan pesan TIKET CLOSED, rekap SUPOR, List tiket open, #halonoc, alarm clear, dan obrolan teknisi', () => {
  const cases = [
    {
      sender: 'NSD Surveillance',
      text: '✅ TIKET CLOSED · POP KLABRG ALARM INPUT VOLTAGE DOWN',
    },
    {
      sender: 'NCC Bot',
      text: 'Rekap SUPOR harian: POP KLABRG Input Voltage Down',
    },
    {
      sender: 'NCC Regional',
      text: 'List tiket open hari ini:\n1. POP ABNPSO Input Voltage Down',
    },
    {
      sender: 'NSD',
      text: '#halonoc mohon cek POP TMKBPY input voltage down',
    },
    {
      sender: 'SURVEILLANCE',
      text: 'Info POP KLABRG alarm clear, input voltage sudah normal',
    },
    {
      sender: 'Budi Teknisi Lapangan',
      text: 'Remind POP KLABRG Alarm Input Voltage Down sudah 22 menit, otw lokasi',
    },
  ];

  for (const item of cases) {
    const res = parseAlarmMessage({ text: item.text, sender: item.sender });
    assert.equal(res.matched, false, `Harusnya diabaikan: ${item.text}`);
  }
});

test('Normalisasi berbagai format payload GOWA (body, caption screenshot NMS, imageMessage.caption)', () => {
  const p1 = extractGowaPayload({
    event: 'message',
    payload: {
      body: 'Remind POP TLAASP Alarm Input Voltage Down sudah 10 menit',
      from_name: 'NSD Maluku',
    },
  });
  assert.equal(p1.text, 'Remind POP TLAASP Alarm Input Voltage Down sudah 10 menit');
  assert.equal(p1.sender, 'NSD Maluku');

  const p2 = extractGowaPayload({
    event: 'message',
    payload: {
      caption: 'Remind POP MRKKLA Alarm Input Voltage Down sudah 45 menit',
      pushname: 'SURVEILLANCE NMS',
    },
  });
  assert.equal(p2.text, 'Remind POP MRKKLA Alarm Input Voltage Down sudah 45 menit');
  assert.equal(p2.sender, 'SURVEILLANCE NMS');

  const p3 = extractGowaPayload({
    pushname: 'NCC Papua',
    message: {
      imageMessage: {
        caption: 'Rekan, remind alarm input voltage down TMKBPY sudah 1 jam 5 menit',
      },
    },
  });
  assert.equal(p3.text, 'Rekan, remind alarm input voltage down TMKBPY sudah 1 jam 5 menit');
  assert.equal(p3.sender, 'NCC Papua');
  assert.equal(parseDurationMinutes(p3.text), 65);
});

test('Parse timestamp Dibuat WIB/WITA/WIT & generator Deep Link opslog://alert', () => {
  assert.equal(
    parseDibuatTimestamp('Dibuat: 18 Dec 2026 01:30 WIB'),
    Date.UTC(2026, 11, 17, 18, 30, 0)
  );
  assert.equal(
    parseDibuatTimestamp('Dibuat: 18 Des 2026 02:30 WITA'),
    Date.UTC(2026, 11, 17, 18, 30, 0)
  );

  const link = buildOpsLogDeepLink({
    site: 'KLABRG',
    area: 'MPA',
    kota: 'Kolaka',
    downTs: 1797532200000,
    minutes: 22,
    sender: 'NSD',
    msg: 'Remind POP KLABRG Alarm Input Voltage Down sudah 22 menit',
  });

  assert.ok(link.startsWith('opslog://alert?'));
  const parsedUrl = new URL(link.replace('opslog://alert', 'https://opslog.local/alert'));
  assert.equal(parsedUrl.searchParams.get('site'), 'KLABRG');
  assert.equal(parsedUrl.searchParams.get('area'), 'MPA');
  assert.equal(parsedUrl.searchParams.get('kota'), 'Kolaka');
  assert.equal(parsedUrl.searchParams.get('downTs'), '1797532200000');
  assert.equal(parsedUrl.searchParams.get('minutes'), '22');
  assert.equal(parsedUrl.searchParams.get('sender'), 'NSD');
});

test('Verifikasi HMAC-SHA256, anti-duplikat Remind lanjutan, reset Clear, dan header ntfy', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opslog-bridge-test-'));
  try {
    const secret = 'super-secret-gowa-key';
    const store = new BridgeStore(tmpDir, {
      ntfyTopicUrl: 'https://ntfy.example.com/opslog-test',
    });

    const ntfyCalls = [];
    const mockFetch = async (url, init) => {
      ntfyCalls.push({ url, init });
      return { ok: true, status: 200, text: async () => 'ok' };
    };

    const payloadObj = {
      event: 'message',
      payload: {
        from_name: 'NSD Surveillance',
        body: 'Remind POP KLABRG Alarm Input Voltage Down sudah 22 menit',
      },
    };
    const rawBody = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    const validSig =
      'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

    // 1. Signature salah -> ditolak 401
    assert.equal(
      verifyGowaSignature(rawBody, { 'x-hub-signature-256': 'sha256=deadbeef' }, secret).valid,
      false
    );

    // 2. Event pertama valid -> TRIGGERED & kirim 1 ntfy
    const t0 = Date.UTC(2026, 11, 18, 8, 0, 0);
    const r1 = await processWebhookEvent({
      rawBody,
      parsedBody: payloadObj,
      headers: { 'x-hub-signature-256': validSig },
      store,
      webhookSecret: secret,
      fetchImpl: mockFetch,
      now: t0,
    });
    assert.equal(r1.status, 'TRIGGERED');
    assert.equal(r1.alarm.site, 'KLABRG');
    assert.equal(r1.alarm.area, 'MPA');
    assert.equal(r1.alarm.kota, 'Kolaka');
    assert.equal(ntfyCalls.length, 1);
    assert.equal(ntfyCalls[0].init.headers.Title, 'PLN OFF: POP KLABRG');
    assert.equal(ntfyCalls[0].init.headers.Priority, 'high');
    assert.ok(ntfyCalls[0].init.headers.Click.startsWith('opslog://alert?'));
    assert.ok(ntfyCalls[0].init.headers.Actions.includes('opslog://alert?'));

    // 3. Remind lanjutan 15 menit kemudian -> DEDUPED (tidak spam ntfy!)
    const r2 = await processWebhookEvent({
      rawBody,
      parsedBody: {
        event: 'message',
        payload: {
          from_name: 'NSD Surveillance',
          body: 'Remind POP KLABRG Alarm Input Voltage Down sudah 37 menit',
        },
      },
      headers: { 'x-webhook-secret': secret },
      store,
      webhookSecret: secret,
      fetchImpl: mockFetch,
      now: t0 + 15 * 60_000,
    });
    assert.equal(r2.status, 'DEDUPED');
    assert.equal(r2.alarm.remindCount, 2);
    assert.equal(r2.alarm.minutes, 37);
    assert.equal(ntfyCalls.length, 1);

    // 4. Tandai Clear / Reset Dedup -> event berikutnya bisa TRIGGERED lagi
    store.clearAlarm(r1.alarm.id);
    const r3 = await processWebhookEvent({
      rawBody,
      parsedBody: payloadObj,
      headers: { 'x-hub-signature-256': validSig },
      store,
      webhookSecret: secret,
      fetchImpl: mockFetch,
      now: t0 + 20 * 60_000,
    });
    assert.equal(r3.status, 'TRIGGERED');
    assert.equal(ntfyCalls.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HTTP Server end-to-end: /health, auth PIN, dan POST /webhook/gowa', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opslog-http-test-'));
  const secret = 'http-test-secret';
  const { server } = createBridgeServer({
    port: 0,
    host: '127.0.0.1',
    dataDir: tmpDir,
    webhookSecret: secret,
    dashboardPin: '654321',
    dashboardUser: '',
    dashboardPass: '',
    sessionSecret: 'test-session-secret',
    defaultSettings: {
      senderKeywords: ['NSD', 'NCC', 'SURVEILLANCE'],
      dedupWindowMinutes: 120,
      onlyRegisteredPops: false,
      ntfyTopicUrl: '',
      ntfyToken: '',
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health check
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);

    // 2. Protected API tanpa login -> 401
    const unauthRes = await fetch(`${baseUrl}/api/state`);
    assert.equal(unauthRes.status, 401);

    // 3. Login dengan PIN -> dapat cookie sesi -> akses /api/state sukses
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '654321' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);

    // 4. Kirim webhook GOWA dengan HMAC valid
    const webhookBody = JSON.stringify({
      event: 'message',
      payload: {
        from_name: 'NSD Papua',
        body: 'Remind POP TMKBPY Alarm Input Voltage Down sudah 18 menit',
      },
    });
    const sig =
      'sha256=' + crypto.createHmac('sha256', secret).update(webhookBody).digest('hex');

    const whRes = await fetch(`${baseUrl}/webhook/gowa`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': sig,
      },
      body: webhookBody,
    });
    assert.equal(whRes.status, 200);
    const whJson = await whRes.json();
    assert.equal(whJson.status, 'TRIGGERED');
    assert.equal(whJson.alarm.site, 'TMKBPY');

    // 5. Cek state dashboard berisi alarm baru
    const stateRes = await fetch(`${baseUrl}/api/state`, {
      headers: { Cookie: cookie },
    });
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.stats.activeAlarms, 1);
    assert.equal(stateJson.alarms[0].site, 'TMKBPY');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
