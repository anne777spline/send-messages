import { normalizePhoneE164, phoneFromWhatsAppJid } from '@/lib/phone';

const EVOLUTION_URL = process.env.EVOLUTION_API_URL;
const EVOLUTION_KEY = process.env.EVOLUTION_API_KEY;
const TIMEOUT_MS = 10_000; // 10 segundos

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

async function evolutionFetch(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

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
 * Obtiene el estado de conexión de una instancia.
 * Devuelve null si la instancia no existe (404).
 * Lanza EvolutionApiError para otros errores HTTP o de red.
 */
export async function getInstanceStatus(instanceName: string): Promise<unknown | null> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/instance/connectionState/${instanceName}`,
    { headers: evolutionHeaders() }
  );

  if (res.status === 404) return null;
  return parseEvolutionResponse(res);
}

/**
 * Crea una nueva instancia con QR code habilitado.
 * Lanza EvolutionApiError si falla.
 */
export async function createInstance(instanceName: string): Promise<any> {
  const res = await evolutionFetch(`${EVOLUTION_URL}/instance/create`, {
    method: 'POST',
    headers: evolutionHeaders(),
    body: JSON.stringify({
      instanceName,
      qrcode: true,
      integration: 'WHATSAPP-BAILEYS',
    }),
  });
  return parseEvolutionResponse(res);
}

/**
 * Solicita un nuevo QR para reconectar una instancia existente.
 * Lanza EvolutionApiError si falla.
 */
export async function fetchInstanceQR(instanceName: string): Promise<any> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/instance/connect/${instanceName}`,
    { headers: evolutionHeaders() }
  );
  return parseEvolutionResponse(res);
}

/**
 * Elimina una instancia (usado en estado 'error' para recrear).
 * Lanza EvolutionApiError si falla.
 */
export async function deleteInstance(instanceName: string): Promise<any> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/instance/delete/${encodeURIComponent(instanceName)}`,
    { method: 'DELETE', headers: evolutionHeaders() }
  );
  return parseEvolutionResponse(res);
}

/**
 * Cierra la sesión de WhatsApp de una instancia sin borrarla de Evolution API.
 * Devuelve true si cerró sesión o ya estaba desconectada (404).
 */
export async function logoutInstance(instanceName: string): Promise<boolean> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/instance/logout/${encodeURIComponent(instanceName)}`,
    { method: 'DELETE', headers: evolutionHeaders() }
  );
  if (res.status === 404) return true;
  await parseEvolutionResponse(res);
  return true;
}

export type SocketProbeResult =
  | { alive: true }
  | { alive: false; confirmedDisconnected: true; reason: string }
  | { alive: false; confirmedDisconnected: false; reason: string };

/**
 * Verifica el socket real de Baileys con una consulta de solo lectura
 * (POST /chat/whatsappNumbers, envía 0 mensajes).
 *
 * Distingue explícitamente entre:
 * - Desconexión confirmada del socket (428 Connection Closed, loggedOut, Unauthorized)
 * - Error transitorio de red / API (timeout, 502/503/504, fallo de red)
 */
export async function probeWhatsAppSocket(
  instanceName: string,
  probeNumberDigits: string = '971500000000'
): Promise<SocketProbeResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6_000);

  try {
    const cleanDigits = probeNumberDigits.replace(/\D/g, '') || '971500000000';
    const res = await fetch(
      `${EVOLUTION_URL}/chat/whatsappNumbers/${encodeURIComponent(instanceName)}`,
      {
        method: 'POST',
        headers: evolutionHeaders(),
        body: JSON.stringify({ numbers: [cleanDigits] }),
        signal: controller.signal,
      }
    );

    const text = await res.text();
    if (res.ok) {
      return { alive: true };
    }

    let body: any = text;
    try {
      body = JSON.parse(text);
    } catch {
      // keep raw text
    }

    const boomCode = Number(body?.output?.statusCode ?? body?.statusCode ?? 0);
    const serialized = (typeof body === 'string' ? body : JSON.stringify(body)).toLowerCase();

    const isConfirmedSocketDeath =
      res.status === 404 ||
      res.status === 428 ||
      boomCode === 428 ||
      boomCode === 401 ||
      serialized.includes('connection closed') ||
      serialized.includes('logged out') ||
      serialized.includes('loggedout') ||
      serialized.includes('not connected') ||
      serialized.includes('instance not found');

    if (isConfirmedSocketDeath) {
      return {
        alive: false,
        confirmedDisconnected: true,
        reason: body?.output?.message || `HTTP ${res.status}: socket closed`,
      };
    }

    // 5xx / rate limit / gateway errors are transient, NOT confirmed disconnections
    return {
      alive: false,
      confirmedDisconnected: false,
      reason: `Transient Evolution API response (${res.status})`,
    };
  } catch (err: any) {
    return {
      alive: false,
      confirmedDisconnected: false,
      reason: err?.name === 'AbortError' ? 'Socket probe timed out' : err?.message || 'Network error',
    };
  } finally {
    clearTimeout(timeout);
  }
}

export const REFERRAL_WEBHOOK_EVENTS = [
  'GROUP_PARTICIPANTS_UPDATE',
  'CONNECTION_UPDATE',
] as const;

export const DIRECT_CHAT_WEBHOOK_EVENTS = [
  'GROUP_PARTICIPANTS_UPDATE',
  'CONNECTION_UPDATE',
  'MESSAGES_UPSERT',
] as const;

export type WebhookSyncResult =
  | { configured: true; status: 'configured' | 'already_configured' }
  | { configured: false; reason: 'missing_env' | 'custom_webhook_exists' };

/**
 * Consulta la configuración actual de webhook de una instancia en Evolution API.
 * Devuelve null si no existe webhook configurado.
 */
export async function getInstanceWebhook(instanceName: string): Promise<any | null> {
  const res = await evolutionFetch(
    `${EVOLUTION_URL}/webhook/find/${encodeURIComponent(instanceName)}`,
    { headers: evolutionHeaders() }
  );

  if (res.status === 404) return null;
  const body = await parseEvolutionResponse(res);
  if (!body || typeof body !== 'object') return null;
  return body;
}

/**
 * Configura de forma no destructiva e idempotente el webhook de eventos de referidos
 * para una instancia de tenant en Evolution API v2.3.7.
 *
 * - En modo GROUP: suscribe GROUP_PARTICIPANTS_UPDATE y CONNECTION_UPDATE.
 * - En modo DIRECT_CHAT (includeDirectChat = true): agrega MESSAGES_UPSERT para
 *   procesar mensajes entrantes (fromMe === false) de clientes referidos.
 * - Si N8N_GROUP_JOIN_WEBHOOK_URL o N8N_WEBHOOK_SECRET no están definidos, no realiza
 *   ningún cambio en Evolution API.
 * - Nunca sobrescribe un webhook personalizado perteneciente a otra URL.
 */
export async function configureInstanceReferralWebhook(
  instanceName: string,
  options?: { includeDirectChat?: boolean }
): Promise<WebhookSyncResult> {
  const webhookUrl = process.env.N8N_GROUP_JOIN_WEBHOOK_URL?.trim();
  const webhookSecret = process.env.N8N_WEBHOOK_SECRET?.trim();

  if (!webhookUrl || !webhookSecret) {
    return { configured: false, reason: 'missing_env' };
  }

  const targetEvents: readonly string[] = options?.includeDirectChat
    ? DIRECT_CHAT_WEBHOOK_EVENTS
    : REFERRAL_WEBHOOK_EVENTS;

  const existing = await getInstanceWebhook(instanceName);
  if (existing && existing.url) {
    if (existing.url !== webhookUrl) {
      return { configured: false, reason: 'custom_webhook_exists' };
    }

    const existingEvents: string[] = Array.isArray(existing.events) ? existing.events : [];
    const hasAllRequired = targetEvents.every((ev) => existingEvents.includes(ev));
    const exactMatch =
      existing.enabled === true &&
      existing.webhookByEvents === false &&
      hasAllRequired &&
      existingEvents.length === targetEvents.length;

    if (exactMatch) {
      return { configured: true, status: 'already_configured' };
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
    }
  );

  await parseEvolutionResponse(res);
  return { configured: true, status: 'configured' };
}

/**
 * Envía un mensaje de texto de WhatsApp desde la instancia conectada del tenant.
 * Solo acepta teléfonos E.164 válidos.
 */
export async function sendWhatsAppText(
  instanceName: string,
  phoneNumberE164: string,
  text: string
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
    }
  );

  return parseEvolutionResponse(res);
}

/**
 * Obtiene el número de WhatsApp real (E.164) actualmente conectado en la instancia
 * de Evolution API del tenant. Devuelve null si la instancia no existe, está
 * desconectada o no expone su ownerJid/number.
 */
export async function getConnectedInstancePhone(instanceName: string): Promise<{
  connected: boolean;
  phone: string | null;
}> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 22_000);

  let res: Response;
  try {
    res = await fetch(
      `${EVOLUTION_URL}/instance/fetchInstances?instanceName=${encodeURIComponent(instanceName)}`,
      { headers: evolutionHeaders(), signal: controller.signal }
    );
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new EvolutionApiError('Evolution API fetchInstances timed out', 504);
    }
    throw new EvolutionApiError(`Evolution API network error: ${err?.message}`, 503);
  } finally {
    clearTimeout(timeout);
  }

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

/**
 * Extrae el código de invitación desde una URL oficial de grupo de WhatsApp
 * (https://chat.whatsapp.com/<inviteCode>). Devuelve null si el formato no es válido.
 */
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

/**
 * Consulta metadatos de un grupo de WhatsApp (JID @g.us y nombre) a partir de su
 * URL o código de invitación usando la instancia conectada en Evolution API.
 */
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
    { headers: evolutionHeaders() }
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
