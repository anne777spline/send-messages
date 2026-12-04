import crypto from 'crypto';
import QRCode from 'qrcode';

export const CANONICAL_QR_BASE_URL = 'https://brokerassistant.sixtenet.com';

const BASE62_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const QR_TOKEN_REGEX = /^[A-Za-z0-9_-]{8,32}$/;

/**
 * Validates that a token conforms to the expected URL-safe permanent QR token format.
 */
export function isValidQrToken(token: unknown): token is string {
  return typeof token === 'string' && QR_TOKEN_REGEX.test(token);
}

/**
 * Generates a cryptographically strong, permanent 22-character Base62 token
 * (~131 bits of entropy). Never exposes internal database IDs or tenant slugs.
 */
export function generateQrToken(length: number = 22): string {
  const bytes = crypto.randomBytes(length);
  let token = '';
  for (let i = 0; i < length; i++) {
    token += BASE62_ALPHABET[bytes[i] % 62];
  }
  return token;
}

/**
 * Returns the canonical public base URL for permanent mediator QR codes.
 * Strictly reads QR_PUBLIC_BASE_URL (defaulting to the verified production domain)
 * and NEVER derives the origin from incoming HTTP request headers.
 * Rejects localhost and *.vercel.app preview domains to prevent broken permanent QRs.
 */
export function getQrPublicBaseUrl(): string {
  const raw = (process.env.QR_PUBLIC_BASE_URL || CANONICAL_QR_BASE_URL).trim().replace(/\/+$/, '');

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid QR_PUBLIC_BASE_URL: "${raw}"`);
  }

  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:') {
    throw new Error(`QR_PUBLIC_BASE_URL must use https:// (received "${raw}")`);
  }
  if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.vercel.app')) {
    throw new Error(`QR_PUBLIC_BASE_URL cannot use local or preview hostnames (received "${host}")`);
  }

  return `${parsed.origin}${parsed.pathname === '/' ? '' : parsed.pathname}`.replace(/\/+$/, '');
}

/**
 * Builds the permanent mediator QR tracking URL:
 * https://brokerassistant.sixtenet.com/qr/{qr_token}
 */
export function buildMediatorQrUrl(qrToken: string): string {
  if (!isValidQrToken(qrToken)) {
    throw new Error('Invalid mediator qr_token format');
  }
  return `${getQrPublicBaseUrl()}/qr/${qrToken}`;
}

/**
 * Generates a high-contrast 1024x1024 PNG Buffer (ECC Level H) for mediator screenshots/downloads.
 */
export async function generateMediatorQrPngBuffer(qrToken: string): Promise<Buffer> {
  const url = buildMediatorQrUrl(qrToken);
  return QRCode.toBuffer(url, {
    type: 'png',
    width: 1024,
    margin: 4,
    errorCorrectionLevel: 'H',
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });
}

/**
 * Generates a Base64 PNG Data URL for inline preview in the Broker Dashboard.
 */
export async function generateMediatorQrDataUrl(qrToken: string): Promise<string> {
  const url = buildMediatorQrUrl(qrToken);
  return QRCode.toDataURL(url, {
    width: 512,
    margin: 4,
    errorCorrectionLevel: 'H',
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });
}

/**
 * Generates a crisp vector SVG string for scalable rendering or print downloads.
 */
export async function generateMediatorQrSvg(qrToken: string): Promise<string> {
  const url = buildMediatorQrUrl(qrToken);
  return QRCode.toString(url, {
    type: 'svg',
    margin: 4,
    errorCorrectionLevel: 'H',
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });
}
