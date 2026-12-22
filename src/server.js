import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { BridgeStore } from './store.js';
import { createAuthManager } from './auth.js';
import { processWebhookEvent } from './webhook.js';
import { buildOpsLogDeepLink } from './deeplink.js';
import { sendNtfyNotification } from './ntfy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function serveStaticFile(res, filePath) {
  const normalized = path.normalize(filePath);
  if (!normalized.startsWith(PUBLIC_DIR) || !fs.existsSync(normalized)) {
    sendJson(res, 404, { error: 'Not Found' });
    return;
  }
  const ext = path.extname(normalized).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const content = fs.readFileSync(normalized);
  res.writeHead(200, {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(content);
}

export function createBridgeServer(customConfig = null) {
  const config = customConfig || loadConfig();
  const store = new BridgeStore(config.dataDir, config.defaultSettings);
  const auth = createAuthManager(config);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();

      // 1. Healthcheck endpoint (publik untuk Docker healthcheck)
      if (method === 'GET' && pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          service: 'opslog-gowa-bridge',
          uptimeSeconds: Math.round(process.uptime()),
          activeAlarms: store.getAlarms().filter((a) => a.status === 'ACTIVE').length,
        });
        return;
      }

      // 2. GOWA Webhook endpoint (diverifikasi dengan WHATSAPP_WEBHOOK_SECRET)
      if (method === 'POST' && pathname === '/webhook/gowa') {
        const rawBody = await readRequestBody(req);
        let parsedBody = {};
        try {
          parsedBody = rawBody.length > 0 ? JSON.parse(rawBody.toString('utf8')) : {};
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON payload' });
          return;
        }

        const result = await processWebhookEvent({
          rawBody,
          parsedBody,
          headers: req.headers,
          isSimulation: false,
          sendNtfy: true,
          store,
          webhookSecret: config.webhookSecret,
        });

        sendJson(res, result.httpStatus || 200, result);
        return;
      }

      // 3. Auth endpoints
      if (method === 'GET' && pathname === '/api/auth/status') {
        sendJson(res, 200, {
          authEnabled: auth.isAuthEnabled,
          authMode: auth.authMode,
          authenticated: auth.isAuthenticated(req),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const raw = await readRequestBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        const ok = auth.verifyCredentials({
          inputPin: body.pin,
          inputUser: body.username,
          inputPass: body.password,
        });
        if (!ok) {
          sendJson(res, 401, { error: 'PIN atau kredensial salah' });
          return;
        }
        sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': auth.buildSetCookieHeader(req) }
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': auth.buildClearCookieHeader() }
        );
        return;
      }

      // 4. Protected Dashboard APIs
      if (pathname.startsWith('/api/')) {
        if (!auth.isAuthenticated(req)) {
          sendJson(
            res,
            401,
            { error: 'Unauthorized', authMode: auth.authMode },
            auth.authMode === 'BASIC'
              ? { 'WWW-Authenticate': 'Basic realm="OpsLog Bridge"' }
              : {}
          );
          return;
        }

        if (method === 'GET' && pathname === '/api/state') {
          sendJson(res, 200, store.getDashboardSnapshot());
          return;
        }

        if (method === 'POST' && pathname === '/api/alarms/clear-all') {
          const cleared = store.clearAllActiveAlarms();
          sendJson(res, 200, { ok: true, cleared });
          return;
        }

        const clearAlarmMatch = pathname.match(/^\/api\/alarms\/([^/]+)\/clear$/);
        if (method === 'POST' && clearAlarmMatch) {
          const alarm = store.clearAlarm(decodeURIComponent(clearAlarmMatch[1]));
          if (!alarm) {
            sendJson(res, 404, { error: 'Alarm tidak ditemukan' });
            return;
          }
          sendJson(res, 200, { ok: true, alarm });
          return;
        }

        const deleteAlarmMatch = pathname.match(/^\/api\/alarms\/([^/]+)$/);
        if (method === 'DELETE' && deleteAlarmMatch) {
          const deleted = store.deleteAlarm(decodeURIComponent(deleteAlarmMatch[1]));
          sendJson(res, deleted ? 200 : 404, { ok: deleted });
          return;
        }

        if (method === 'PUT' && pathname === '/api/pops') {
          const raw = await readRequestBody(req);
          const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
          const entry = store.upsertPopMapping(body);
          sendJson(res, 200, { ok: true, pop: entry });
          return;
        }

        const deletePopMatch = pathname.match(/^\/api\/pops\/([^/]+)$/);
        if (method === 'DELETE' && deletePopMatch) {
          const deleted = store.deletePopMapping(decodeURIComponent(deletePopMatch[1]));
          sendJson(res, deleted ? 200 : 404, { ok: deleted });
          return;
        }

        if (method === 'PUT' && pathname === '/api/settings') {
          const raw = await readRequestBody(req);
          const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
          const updated = store.updateSettings(body);
          sendJson(res, 200, { ok: true, settings: updated });
          return;
        }

        if (method === 'POST' && pathname === '/api/ntfy/test') {
          const settings = store.getSettings();
          const now = Date.now();
          const deepLink = buildOpsLogDeepLink({
            site: 'KLABRG',
            area: 'MPA',
            kota: 'Kolaka',
            downTs: now - 15 * 60_000,
            minutes: 15,
            sender: 'NSD Simulator',
            msg: 'Test push notification dari OpsLog GOWA Bridge',
          });
          const result = await sendNtfyNotification({
            topicUrl: settings.ntfyTopicUrl,
            token: settings.ntfyToken,
            alarm: {
              site: 'KLABRG',
              area: 'MPA',
              kota: 'Kolaka',
              downTs: now - 15 * 60_000,
              minutes: 15,
              sender: 'NSD Simulator',
              summary: 'Test push notification dari OpsLog GOWA Bridge',
              deepLink,
            },
          });
          sendJson(res, result.sent ? 200 : 400, result);
          return;
        }

        if (method === 'POST' && pathname === '/api/simulate') {
          const raw = await readRequestBody(req);
          const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
          const simulatedPayload = body.payload || {
            event: 'message',
            payload: {
              id: `sim-${Date.now()}`,
              chat_id: 'ops-group@g.us',
              from: '628111000000@s.whatsapp.net',
              from_name: body.sender || 'NSD Surveillance',
              is_from_me: false,
              body: body.message || '',
              timestamp: Date.now(),
            },
          };

          const result = await processWebhookEvent({
            rawBody: Buffer.from(JSON.stringify(simulatedPayload), 'utf8'),
            parsedBody: simulatedPayload,
            headers: {},
            isSimulation: true,
            sendNtfy: Boolean(body.sendNtfy),
            store,
            webhookSecret: config.webhookSecret,
          });

          sendJson(res, 200, result);
          return;
        }

        sendJson(res, 404, { error: 'API endpoint tidak ditemukan' });
        return;
      }

      // 5. Static Dashboard Files
      if (method === 'GET') {
        const target =
          pathname === '/'
            ? path.join(PUBLIC_DIR, 'index.html')
            : path.join(PUBLIC_DIR, pathname.replace(/^\/+/, ''));
        serveStaticFile(res, target);
        return;
      }

      sendJson(res, 405, { error: 'Method Not Allowed' });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Internal Server Error';
      const status = msg === 'PAYLOAD_TOO_LARGE' ? 413 : 500;
      sendJson(res, status, { error: msg });
    }
  });

  return { server, store, config, auth };
}

// Jalankan server hanya jika file ini dieksekusi langsung
const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  const { server, config } = createBridgeServer();
  server.listen(config.port, config.host, () => {
    console.log(
      `[OpsLog Bridge] Listening on http://${config.host}:${config.port} (data: ${config.dataDir})`
    );
    if (!config.webhookSecret) {
      console.warn(
        '[OpsLog Bridge] WARNING: WHATSAPP_WEBHOOK_SECRET kosong! Isi di .env untuk produksi.'
      );
    }
  });
}
