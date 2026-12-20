import crypto from 'node:crypto';

export const SESSION_COOKIE = 'mira_tv_session';
const VALID_THEMES = new Set(['system', 'light', 'dark']);
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function constantTimeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function sessionExpirySeconds(config) {
  return Math.floor(Date.now() / 1000) + config.sessionTtlHours * 3600;
}

function createSessionId() {
  return crypto.randomBytes(32).toString('base64url');
}

export function sessionIdHash(sessionId) {
  if (!SESSION_ID_PATTERN.test(String(sessionId || ''))) return '';
  return crypto.createHash('sha256').update(sessionId).digest('hex');
}

export function parseCookies(request) {
  return Object.fromEntries((request.headers.cookie || '').split(';').flatMap((entry) => {
    const separator = entry.indexOf('=');
    if (separator === -1) return [];
    const name = entry.slice(0, separator).trim();
    try {
      return [[name, decodeURIComponent(entry.slice(separator + 1).trim())]];
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      return [];
    }
  }));
}

export function issueSession(user, config, sessionId) {
  if (!SESSION_ID_PATTERN.test(String(sessionId || ''))) throw new TypeError('Web session id is required.');
  const payload = Buffer.from(JSON.stringify({
    sub: user.username,
    version: user.session_version,
    sid: sessionId,
    exp: sessionExpirySeconds(config)
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function createSessionCredentials(user, config) {
  const sessionId = createSessionId();
  const token = issueSession(user, config, sessionId);
  const session = verifySession(token, config);
  if (!session) throw new Error('Could not create a valid web session token.');
  return Object.freeze({
    token,
    tokenHash: sessionIdHash(sessionId),
    expiresAt: new Date(session.exp * 1000).toISOString()
  });
}

export function verifySession(token, config) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  if (!payload || !signature) return null;
  const expected = crypto.createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
  if (!constantTimeEqual(signature, expected)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof session.sub === 'string'
      && Number.isInteger(session.version)
      && session.version > 0
      && SESSION_ID_PATTERN.test(String(session.sid || ''))
      && Number.isInteger(session.exp)
      && session.exp > Math.floor(Date.now() / 1000)
      ? session
      : null;
  } catch {
    return null;
  }
}

export function sessionCookie(token, config, maxAge = config.sessionTtlHours * 3600) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${config.secureCookies ? '; Secure' : ''}`;
}

export function themeCookie(theme, config, maxAge = config.sessionTtlHours * 3600) {
  const value = VALID_THEMES.has(theme) ? theme : 'system';
  return `mira_tv_theme=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; SameSite=Strict${config.secureCookies ? '; Secure' : ''}`;
}

export function createSessionResolver(store, config) {
  return async function resolveSession(request) {
    const session = verifySession(parseCookies(request)[SESSION_COOKIE], config);
    if (!session) return null;
    const tokenHash = sessionIdHash(session.sid);
    const persisted = tokenHash ? await store.getActiveWebSessionByHash(tokenHash) : null;
    if (!persisted || persisted.username !== session.sub || persisted.session_version !== session.version) return null;
    const user = await store.getActiveUser(session.sub);
    if (!user || user.session_version !== session.version) return null;
    return { ...session, user };
  };
}
