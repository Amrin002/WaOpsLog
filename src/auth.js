import crypto from 'node:crypto';

const COOKIE_NAME = 'opslog_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 hari

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(cookieHeader = '') {
  const map = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    map[key] = decodeURIComponent(val);
  }
  return map;
}

function signToken(payloadStr, secret) {
  return crypto.createHmac('sha256', secret).update(payloadStr).digest('base64url');
}

export function createAuthManager(config) {
  const pin = config.dashboardPin;
  const user = config.dashboardUser;
  const pass = config.dashboardPass;
  const secret = config.sessionSecret;

  const isAuthEnabled = Boolean(pin || (user && pass));

  function createSessionCookieValue() {
    const exp = Date.now() + SESSION_TTL_SECONDS * 1000;
    const payload = `opslog.${exp}`;
    const sig = signToken(payload, secret);
    return `${payload}.${sig}`;
  }

  function verifySessionCookie(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[COOKIE_NAME];
    if (!token) return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const payload = `${parts[0]}.${parts[1]}`;
    const exp = Number(parts[1]);
    if (!Number.isFinite(exp) || Date.now() > exp) return false;
    const expectedSig = signToken(payload, secret);
    return safeEqual(parts[2], expectedSig);
  }

  function verifyBasicAuth(req) {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Basic ')) return false;
    let decoded = '';
    try {
      decoded = Buffer.from(authHeader.slice(6), 'base64').toString('utf8');
    } catch {
      return false;
    }
    const colonIdx = decoded.indexOf(':');
    if (colonIdx < 0) return false;
    const reqUser = decoded.slice(0, colonIdx);
    const reqPass = decoded.slice(colonIdx + 1);

    if (user && pass && safeEqual(reqUser, user) && safeEqual(reqPass, pass)) {
      return true;
    }
    if (pin && safeEqual(reqPass, pin)) {
      return true;
    }
    return false;
  }

  function isAuthenticated(req) {
    if (!isAuthEnabled) return true;
    return verifySessionCookie(req) || verifyBasicAuth(req);
  }

  function verifyCredentials({ inputPin = '', inputUser = '', inputPass = '' }) {
    if (!isAuthEnabled) return true;
    if (pin && inputPin && safeEqual(inputPin, pin)) {
      return true;
    }
    if (user && pass && safeEqual(inputUser, user) && safeEqual(inputPass, pass)) {
      return true;
    }
    if (pin && inputPass && safeEqual(inputPass, pin)) {
      return true;
    }
    return false;
  }

  function buildSetCookieHeader(req) {
    const isSecure =
      req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);
    const value = createSessionCookieValue();
    return [
      `${COOKIE_NAME}=${encodeURIComponent(value)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${SESSION_TTL_SECONDS}`,
      isSecure ? 'Secure' : '',
    ]
      .filter(Boolean)
      .join('; ');
  }

  function buildClearCookieHeader() {
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  }

  return {
    isAuthEnabled,
    authMode: user && pass ? (pin ? 'PIN_OR_BASIC' : 'BASIC') : pin ? 'PIN' : 'NONE',
    isAuthenticated,
    verifyCredentials,
    buildSetCookieHeader,
    buildClearCookieHeader,
  };
}
