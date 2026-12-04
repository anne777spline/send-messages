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
    `${EVOLUTION_URL}/instance/delete/${instanceName}`,
    { method: 'DELETE', headers: evolutionHeaders() }
  );
  return parseEvolutionResponse(res);
}

export const REFERRAL_WEBHOOK_EVENTS = [
  'GROUP_PARTICIPANTS_UPDATE',
  'CONNECTION_UPDATE',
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
 * Configura de forma no destructiva e idempotente el webhook de eventos de grupo
 * para una instancia de tenant en Evolution API v2.3.7.
 *
 * - Solo suscribe GROUP_PARTICIPANTS_UPDATE y CONNECTION_UPDATE (excluye eventos
 *   de mensajes masivos para no impactar /api/dispatch).
 * - Si N8N_GROUP_JOIN_WEBHOOK_URL o N8N_WEBHOOK_SECRET no están definidos, no realiza
 *   ningún cambio en Evolution API.
 * - Nunca sobrescribe un webhook personalizado perteneciente a otra URL.
 */
export async function configureInstanceReferralWebhook(
  instanceName: string
): Promise<WebhookSyncResult> {
  const webhookUrl = process.env.N8N_GROUP_JOIN_WEBHOOK_URL?.trim();
  const webhookSecret = process.env.N8N_WEBHOOK_SECRET?.trim();

  if (!webhookUrl || !webhookSecret) {
    return { configured: false, reason: 'missing_env' };
  }

  const existing = await getInstanceWebhook(instanceName);
  if (existing && existing.url) {
    if (existing.url !== webhookUrl) {
      return { configured: false, reason: 'custom_webhook_exists' };
    }

    const existingEvents: string[] = Array.isArray(existing.events) ? existing.events : [];
    const hasAllRequired = REFERRAL_WEBHOOK_EVENTS.every((ev) => existingEvents.includes(ev));
    const exactMatch =
      existing.enabled === true &&
      existing.webhookByEvents === false &&
      hasAllRequired &&
      existingEvents.length === REFERRAL_WEBHOOK_EVENTS.length;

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
          events: [...REFERRAL_WEBHOOK_EVENTS],
        },
      }),
    }
  );

  await parseEvolutionResponse(res);
  return { configured: true, status: 'configured' };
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
