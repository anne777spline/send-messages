import crypto from 'crypto';
import { createServerSupabase } from '@/lib/supabaseServer';
import { isValidPortalToken } from '@/lib/qr';

const ACTIVATION_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ACTIVATION_CODE_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const PORTAL_SESSION_MAX_AGE_SECONDS = 365 * 24 * 60 * 60; // 1 year

export const PRIVATE_PORTAL_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};

// Lightweight IP burst limiter (supplements atomic DB per-mediator 5-attempt lockout)
const ipRateWindow = new Map<string, { count: number; resetAt: number }>();
const IP_WINDOW_MS = 10 * 60 * 1000;
const IP_MAX_REQUESTS = 10;

export function checkActivationRateLimit(ip: string, portalToken: string): boolean {
  const now = Date.now();
  if (ipRateWindow.size > 1000) {
    for (const [k, v] of ipRateWindow.entries()) {
      if (v.resetAt <= now) ipRateWindow.delete(k);
    }
  }

  const key = `${ip}|${portalToken.slice(0, 16)}`;
  const entry = ipRateWindow.get(key);
  if (!entry || entry.resetAt <= now) {
    ipRateWindow.set(key, { count: 1, resetAt: now + IP_WINDOW_MS });
    return true;
  }

  if (entry.count >= IP_MAX_REQUESTS) {
    return false;
  }
  entry.count += 1;
  return true;
}

export function normalizeActivationCodeInput(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

/**
 * Generates a cryptographically random 8-character single-use activation code
 * formatted as XXXX-XXXX (~40 bits of entropy) along with its scrypt salt & hash.
 */
export function issueActivationCode(): {
  displayCode: string;
  salt: string;
  hash: string;
  expiresAtIso: string;
} {
  const bytes = crypto.randomBytes(8);
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += ACTIVATION_ALPHABET[bytes[i] % ACTIVATION_ALPHABET.length];
  }
  const displayCode = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(raw, salt, 32).toString('hex');
  const expiresAtIso = new Date(Date.now() + ACTIVATION_CODE_TTL_MS).toISOString();

  return { displayCode, salt, hash, expiresAtIso };
}

/**
 * Verifies a user-supplied activation code against the stored scrypt salt & hash
 * in Node.js using constant-time comparison.
 */
export function verifyActivationCodeScrypt(
  rawInput: unknown,
  storedSalt: string | null | undefined,
  storedHashHex: string | null | undefined
): boolean {
  const normalized = normalizeActivationCodeInput(rawInput);
  if (normalized.length !== 8 || !storedSalt || !storedHashHex) {
    return false;
  }
  try {
    const derived = crypto.scryptSync(normalized, storedSalt, 32);
    const expected = Buffer.from(storedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Generates a 256-bit opaque session token for the HttpOnly cookie and its SHA-256 hash for DB storage.
 */
export function generatePortalSessionCredential(): {
  cookieValue: string;
  sessionHash: string;
} {
  const cookieValue = crypto.randomBytes(32).toString('base64url');
  const sessionHash = sha256Hex(cookieValue);
  return { cookieValue, sessionHash };
}

export function getPortalSessionCookieName(portalToken: string): string {
  const suffix = sha256Hex(portalToken).slice(0, 10);
  return `st_mps_${suffix}`;
}

export function getPortalCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: PORTAL_SESSION_MAX_AGE_SECONDS,
  };
}

export function readCookieFromHeader(
  cookieHeader: string | null,
  cookieName: string
): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === cookieName) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export interface AuthorizedMediatorRecord {
  id: string;
  tenant_id: string;
  name: string;
  building_label: string | null;
  qr_token: string;
  status: string;
  created_at: string;
}

export type PortalVerificationResult =
  | { state: 'AUTHORIZED'; mediator: AuthorizedMediatorRecord }
  | { state: 'ACTIVATION_REQUIRED' }
  | { state: 'ALREADY_ACTIVATED' }
  | { state: 'NOT_FOUND' }
  | { state: 'ERROR' };

/**
 * Server-side session verification enforced across all private portal pages, APIs, and QR endpoints.
 * Exposes ZERO private mediator data unless the browser presents a valid matching HttpOnly session cookie.
 */
export async function verifyMediatorPortalSession(
  portalToken: string,
  sessionCookieValue: string | null | undefined
): Promise<PortalVerificationResult> {
  if (!isValidPortalToken(portalToken)) {
    return { state: 'NOT_FOUND' };
  }

  const admin = createServerSupabase();
  const { data: mediator, error } = await admin
    .from('mediators')
    .select('id, tenant_id, name, building_label, qr_token, status, created_at, portal_session_hash')
    .eq('portal_token', portalToken)
    .maybeSingle();

  if (error) {
    console.error('[portalAuth] DB lookup failed:', error.message);
    return { state: 'ERROR' };
  }

  if (!mediator) {
    return { state: 'NOT_FOUND' };
  }

  // Portal has not been activated yet -> require one-time activation code
  if (!mediator.portal_session_hash) {
    return { state: 'ACTIVATION_REQUIRED' };
  }

  // Portal is activated -> require matching HttpOnly session cookie
  if (!sessionCookieValue || typeof sessionCookieValue !== 'string' || sessionCookieValue.length < 20) {
    return { state: 'ALREADY_ACTIVATED' };
  }

  try {
    const presentedHash = Buffer.from(sha256Hex(sessionCookieValue), 'hex');
    const storedHash = Buffer.from(mediator.portal_session_hash, 'hex');
    if (
      presentedHash.length !== storedHash.length ||
      !crypto.timingSafeEqual(presentedHash, storedHash)
    ) {
      return { state: 'ALREADY_ACTIVATED' };
    }
  } catch {
    return { state: 'ALREADY_ACTIVATED' };
  }

  return {
    state: 'AUTHORIZED',
    mediator: {
      id: mediator.id,
      tenant_id: mediator.tenant_id,
      name: mediator.name,
      building_label: mediator.building_label,
      qr_token: mediator.qr_token,
      status: mediator.status,
      created_at: mediator.created_at,
    },
  };
}
