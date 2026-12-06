import { normalizePhoneE164, phoneFromWhatsAppJid } from '@/lib/phone';
import { getQrPublicBaseUrl } from '@/lib/qr';

const EVOLUTION_URL = process.env.EVOLUTION_API_URL;
const EVOLUTION_KEY = process.env.EVOLUTION_API_KEY;
const TIMEOUT_MS = 8_000;

if (!EVOLUTION_URL || !EVOLUTION_KEY) {
  console.error('[EvolutionAPI] Missing EVOLUTION_API_URL or EVOLUTION_API_KEY');
}

export class EvolutionApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly body?: unknown
  ) {
    super(message);
    this.name = 'EvolutionApiError';
  }
}

function evolutionHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    apikey: EVOLUTION_KEY!,
  };
}

async function evolutionFetch(
  url: string,
  init?: RequestInit,
  timeoutMs: number = TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    return res;
  } catch (err: any) {
    if (err.name === 'AbortError') {
      throw new EvolutionApiError('Evolution API request timed out', 504);
    }
    throw new EvolutionApiError(`Evolution API network error: ${err.message}`, 503);
  } finally {
    clearTimeout(timeout);
  }
}

async function parseEvolutionResponse(res: Response): Promise<unknown> {
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }

  if (!res.ok) {
    throw new EvolutionApiError(
      `Evolution API responded with ${res.status}`,
      res.status,
      body
    );
  }

  return body;
}

/**
 * Terminal disconnect reason codes in Evolution API v2.3.7 (whatsapp.baileys.service.ts):
 *   codesToNotReconnect = [DisconnectReason.loggedOut (401), DisconnectReason.forbidden (403), 402, 406]
 * All other codes (200, 408, 428, 500, 515, etc.) trigger automatic reconnection inside Evolution.
 */
export const TERMINAL_DISCONNECT_REASON_CODES = new Set<number>([401, 402, 403, 406]);

export function isTerminalDisconnectError(err: unknown): boolean {
  if (!(err instanceof EvolutionApiError)) return false;
  const b = err.body as any;
  const boomCode = Number(b?.output?.statusCode ?? b?.statusCode ?? 0);
  if (TERMINAL_DISCONNECT_REASON_CODES.has(boomCode)) return true;
  const serialized = (typeof b === 'string' ? b : JSON.stringify(b || '')).toLowerCase();
  return serialized.includes('logged out') || serialized.includes('loggedout');
}

/**
 * Queries Evolution's lightweight connectionState endpoint (~300-1500ms when healthy).
 * Returns null if the instance does not exist (404).
 */
export async function getInstanceStatus(
  instanceName: string,
  timeoutMs: number = 6_000
): Promise<unknown | null> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/instance/connectionState/${encodeURIComponent(instanceName)}`,
    { headers: evolutionHeaders() },
    timeoutMs
  );

  if (res.status === 404) return null;
  return parseEvolutionResponse(res);
}

export async function createInstance(instanceName: string): Promise<any> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/instance/create`,
    {
      method: 'POST',
      headers: evolutionHeaders(),
      body: JSON.stringify({
        instanceName,
        qrcode: true,
        integration: 'WHATSAPP-BAILEYS',
      }),
    },
    12_000
  );
  return parseEvolutionResponse(res);
}

export async function fetchInstanceQR(instanceName: string): Promise<any> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/instance/connect/${encodeURIComponent(instanceName)}`,
    { headers: evolutionHeaders() },
    10_000
  );
  return parseEvolutionResponse(res);
}

export async function deleteInstance(instanceName: string): Promise<any> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/instance/delete/${encodeURIComponent(instanceName)}`,
    { method: 'DELETE', headers: evolutionHeaders() },
    10_000
  );
  return parseEvolutionResponse(res);
}

/**
 * Logs out the WhatsApp session without deleting the Evolution instance.
 */
export async function logoutInstance(instanceName: string): Promise<boolean> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/instance/logout/${encodeURIComponent(instanceName)}`,
    { method: 'DELETE', headers: evolutionHeaders() },
    10_000
  );
  if (res.status === 404) return true;
  await parseEvolutionResponse(res);
  return true;
}

/**
 * Events routed to Vercel's synchronous webhook receiver (/api/webhooks/evolution):
 * - CONNECTION_UPDATE & STATUS_INSTANCE: exact session open / terminal logout tracking
 * - GROUP_PARTICIPANTS_UPDATE: group join referral attribution
 * - MESSAGES_UPSERT: direct chat referral attribution + target group @lid resolution
 *   (irrelevant outgoing `fromMe: true` messages are dropped in 1ms on Vercel without touching n8n).
 */
export const REFERRAL_WEBHOOK_EVENTS = [
  'CONNECTION_UPDATE',
  'GROUP_PARTICIPANTS_UPDATE',
  'MESSAGES_UPSERT',
] as const;

export const DIRECT_CHAT_WEBHOOK_EVENTS = REFERRAL_WEBHOOK_EVENTS;

export type WebhookSyncResult =
  | { configured: true; status: 'configured' | 'already_configured'; url: string }
  | { configured: false; reason: 'missing_env' | 'custom_webhook_exists' };

/**
 * Resolves the canonical Vercel webhook URL for Evolution events (Pillar 4A).
 * Allows optional EVOLUTION_WEBHOOK_URL override; defaults to `${QR_PUBLIC_BASE_URL}/api/webhooks/evolution`.
 */
export function getCanonicalEvolutionWebhookUrl(): string | null {
  const explicit = process.env.EVOLUTION_WEBHOOK_URL?.trim();
  if (explicit) return explicit;
  try {
    return `${getQrPublicBaseUrl()}/api/webhooks/evolution`;
  } catch {
    return null;
  }
}

export async function getInstanceWebhook(instanceName: string): Promise<any | null> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/webhook/find/${encodeURIComponent(instanceName)}`,
    { headers: evolutionHeaders() },
    8_000
  );

  if (res.status === 404) return null;
  const body = await parseEvolutionResponse(res);
  if (!body || typeof body !== 'object') return null;
  return body;
}

/**
 * Idempotently configures the instance webhook to point to Vercel (/api/webhooks/evolution).
 * Automatically migrates instances that were previously pointed at the legacy n8n group-join URL,
 * while preserving any third-party custom webhook belonging to an unrelated integration.
 */
export async function configureInstanceReferralWebhook(
  instanceName: string,
  _options?: { includeDirectChat?: boolean }
): Promise<WebhookSyncResult> {
  const webhookUrl = getCanonicalEvolutionWebhookUrl();
  const webhookSecret = process.env.N8N_WEBHOOK_SECRET?.trim();
  const legacyN8nUrl = process.env.N8N_GROUP_JOIN_WEBHOOK_URL?.trim() || 'https://n8n.kostiv-mea.com/webhook/sixtenet-group-join';

  if (!webhookUrl || !webhookSecret) {
    return { configured: false, reason: 'missing_env' };
  }

  const targetEvents: readonly string[] = REFERRAL_WEBHOOK_EVENTS;

  const existing = await getInstanceWebhook(instanceName);
  if (existing && existing.url) {
    const isOurUrl =
      existing.url === webhookUrl ||
      existing.url === legacyN8nUrl ||
      String(existing.url).includes('/webhook/sixtenet-group-join') ||
      String(existing.url).includes('/api/webhooks/evolution');

    if (!isOurUrl) {
      return { configured: false, reason: 'custom_webhook_exists' };
    }

    const existingEvents: string[] = Array.isArray(existing.events) ? existing.events : [];
    const hasAllRequired = targetEvents.every((ev) => existingEvents.includes(ev));
    const exactMatch =
      existing.enabled === true &&
      existing.url === webhookUrl &&
      existing.webhookByEvents === false &&
      hasAllRequired &&
      existingEvents.length === targetEvents.length;

    if (exactMatch) {
      return { configured: true, status: 'already_configured', url: webhookUrl };
    }
  }

  const res = await evolutionFetch(
    `${EVOLUTION_URL}/webhook/set/${encodeURIComponent(instanceName)}`,
    {
      method: 'POST',
      headers: evolutionHeaders(),
      body: JSON.stringify({
        webhook: {
          enabled: true,
          url: webhookUrl,
          headers: {
            'X-Webhook-Secret': webhookSecret,
          },
          byEvents: false,
          base64: false,
          events: [...targetEvents],
        },
      }),
    },
    10_000
  );

  await parseEvolutionResponse(res);
  return { configured: true, status: 'configured', url: webhookUrl };
}

export async function sendWhatsAppText(
  instanceName: string,
  phoneNumberE164: string,
  text: string,
  timeoutMs: number = 8_000
): Promise<unknown> {
  const digits = phoneNumberE164.replace(/\D/g, '');
  if (!digits || digits.length < 7) {
    throw new EvolutionApiError('Invalid recipient phone number', 400);
  }

  const res = await evolutionFetch(
    `${EVOLUTION_URL}/message/sendText/${encodeURIComponent(instanceName)}`,
    {
      method: 'POST',
      headers: evolutionHeaders(),
      body: JSON.stringify({
        number: digits,
        text,
      }),
    },
    timeoutMs
  );

  return parseEvolutionResponse(res);
}

/**
 * Fetches participants of a WhatsApp group (used as best-effort @lid resolver on group joins).
 */
export async function fetchGroupParticipants(
  instanceName: string,
  groupJid: string,
  timeoutMs: number = 6_000
): Promise<any[]> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/group/participants/${encodeURIComponent(instanceName)}?groupJid=${encodeURIComponent(groupJid)}`,
    { headers: evolutionHeaders() },
    timeoutMs
  );
  const body = (await parseEvolutionResponse(res)) as any;
  if (Array.isArray(body?.participants)) return body.participants;
  if (Array.isArray(body)) return body;
  return [];
}

/**
 * Resolves the connected WhatsApp E.164 number via fetchInstances.
 * Only called on explicit one-time configuration when `evolution_data.connected_phone` is not yet cached.
 */
export async function getConnectedInstancePhone(instanceName: string): Promise<{
  connected: boolean;
  phone: string | null;
}> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/instance/fetchInstances?instanceName=${encodeURIComponent(instanceName)}`,
    { headers: evolutionHeaders() },
    22_000
  );

  if (res.status === 404) {
    return { connected: false, phone: null };
  }

  const body = (await parseEvolutionResponse(res)) as any;
  const list: any[] = Array.isArray(body) ? body : body ? [body] : [];
  const inst = list.find(
    (item) =>
      item?.name === instanceName ||
      item?.instanceName === instanceName ||
      item?.instance?.instanceName === instanceName
  );

  if (!inst) {
    return { connected: false, phone: null };
  }

  const state = (
    inst?.connectionStatus ||
    inst?.status ||
    inst?.instance?.state ||
    ''
  ).toLowerCase();
  const connected = state === 'open';

  if (!connected) {
    return { connected: false, phone: null };
  }

  const ownerJid: string | null =
    inst?.ownerJid || inst?.owner || inst?.instance?.owner || null;
  const rawNumber: string | null =
    inst?.number || inst?.instance?.number || null;

  const phone =
    (ownerJid ? phoneFromWhatsAppJid(ownerJid) : null) ||
    (rawNumber ? normalizePhoneE164(rawNumber, '') : null);

  return { connected: true, phone };
}

export function extractWhatsAppInviteCode(inviteUrl: string): string | null {
  try {
    const parsed = new URL(inviteUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.hostname.toLowerCase() !== 'chat.whatsapp.com') return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    const code = segments[0];
    if (!code || !/^[A-Za-z0-9]{10,40}$/.test(code)) return null;
    return code;
  } catch {
    return null;
  }
}

export async function fetchGroupInviteInfo(
  instanceName: string,
  inviteUrlOrCode: string
): Promise<{ id: string; subject: string | null; size: number | null }> {
  const code = inviteUrlOrCode.includes('://')
    ? extractWhatsAppInviteCode(inviteUrlOrCode)
    : inviteUrlOrCode.trim();

  if (!code || !/^[A-Za-z0-9]{10,40}$/.test(code)) {
    throw new EvolutionApiError('Invalid WhatsApp group invite code or URL', 400);
  }

  const res = await evolutionFetch(
    `${EVOLUTION_URL}/group/inviteInfo/${encodeURIComponent(instanceName)}?inviteCode=${encodeURIComponent(code)}`,
    { headers: evolutionHeaders() },
    8_000
  );
  const data = (await parseEvolutionResponse(res)) as any;
  const groupJid = typeof data?.id === 'string' ? data.id : null;
  if (!groupJid || !groupJid.endsWith('@g.us')) {
    throw new EvolutionApiError('Evolution API did not return a valid group JID', 502, data);
  }

  return {
    id: groupJid,
    subject: typeof data?.subject === 'string' ? data.subject : null,
    size: typeof data?.size === 'number' ? data.size : null,
  };
}
