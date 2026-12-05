import { createServerSupabase } from '@/lib/supabaseServer';
import {
  getInstanceStatus,
  fetchInstanceQR,
  probeWhatsAppSocket,
  logoutInstance,
  configureInstanceReferralWebhook,
  getInstanceWebhook,
  REFERRAL_WEBHOOK_EVENTS,
  DIRECT_CHAT_WEBHOOK_EVENTS,
} from '@/lib/evolutionApi';

export interface TenantWhatsAppRow {
  tenant_id: string;
  instance_name: string;
  pending_instance_name: string | null;
  status: string;
  connected_at: string | null;
  last_checked_at: string | null;
  qr_code: string | null;
  qr_expires_at: string | null;
  rotation_lock_until: string | null;
  evolution_data?: Record<string, any> | null;
}

export type LiveInstanceState =
  | 'connected'
  | 'ghost_disconnected'
  | 'disconnected'
  | 'not_created'
  | 'transient_error';

export interface DirectInstanceHealth {
  state: LiveInstanceState;
  confirmed: boolean;
  connectedPhone: string | null;
  reason?: string;
}

export interface TenantWhatsAppHealth {
  status: 'connected' | 'connecting' | 'disconnected' | 'not_created';
  instanceName: string | null;
  pendingInstanceName: string | null;
  liveConnected: boolean;
  isGhost: boolean;
  degraded: boolean;
  connectedPhone: string | null;
  reason?: string;
}

const HEALTH_CACHE_TTL_MS = 15_000;
const healthCache = new Map<string, { value: TenantWhatsAppHealth; expiresAt: number }>();
const inFlightChecks = new Map<string, Promise<TenantWhatsAppHealth>>();

export function invalidateTenantHealthCache(tenantId: string): void {
  healthCache.delete(tenantId);
}

/**
 * Single source of truth for resolving a tenant's WhatsApp instance record.
 * NEVER falls back to tenant.tenantSlug.
 */
export async function getActiveTenantInstance(
  admin: ReturnType<typeof createServerSupabase>,
  tenantId: string
): Promise<TenantWhatsAppRow | null> {
  const { data, error } = await admin
    .from('tenant_whatsapp_instances')
    .select(
      'tenant_id, instance_name, pending_instance_name, status, connected_at, last_checked_at, qr_code, qr_expires_at, rotation_lock_until, evolution_data'
    )
    .eq('tenant_id', tenantId)
    .maybeSingle();

  if (error) {
    // Graceful fallback if migration 004 columns have not been applied yet
    if (error.message?.includes('pending_instance_name') || error.message?.includes('rotation_lock_until')) {
      const { data: legacy } = await admin
        .from('tenant_whatsapp_instances')
        .select('tenant_id, instance_name, status, connected_at, last_checked_at, qr_code, qr_expires_at, evolution_data')
        .eq('tenant_id', tenantId)
        .maybeSingle();
      if (!legacy) return null;
      return {
        ...legacy,
        pending_instance_name: null,
        rotation_lock_until: null,
      };
    }
    throw new Error(`Failed to read tenant_whatsapp_instances: ${error.message}`);
  }

  return (data as TenantWhatsAppRow | null) || null;
}

/**
 * Checks an Evolution instance:
 * - When `verifySocket` is false (default for passive UI status reads): trusts `connectionState === 'open'`
 *   so routine 2-4s Baileys WebSocket keepalive refreshes or phone sleep NEVER cause false disconnects.
 * - When `verifySocket` is true (used on outbound dispatch, explicit reconnect, or when DB row was
 *   explicitly marked disconnected): wakes and verifies the Baileys socket across 2 retries before
 *   declaring `ghost_disconnected`.
 */
export async function checkInstanceHealthDirect(
  instanceName: string,
  options?: { verifySocket?: boolean }
): Promise<DirectInstanceHealth> {
  const verifySocket = options?.verifySocket === true;

  let evoStatus: any;
  try {
    evoStatus = await getInstanceStatus(instanceName);
  } catch (err: any) {
    return {
      state: 'transient_error',
      confirmed: false,
      connectedPhone: null,
      reason: err?.message || 'Evolution API unavailable',
    };
  }

  if (evoStatus === null) {
    return {
      state: 'not_created',
      confirmed: true,
      connectedPhone: null,
      reason: 'Instance not found in Evolution API',
    };
  }

  const rawState = String(evoStatus?.instance?.state || '').toLowerCase();
  if (rawState === 'connecting') {
    return {
      state: 'transient_error',
      confirmed: false,
      connectedPhone: null,
      reason: 'Instance is mid-reconnect',
    };
  }
  if (rawState !== 'open') {
    return {
      state: 'disconnected',
      confirmed: true,
      connectedPhone: null,
      reason: `Instance state is ${rawState || 'unknown'}`,
    };
  }

  if (!verifySocket) {
    return {
      state: 'connected',
      confirmed: true,
      connectedPhone: null,
    };
  }

  // Evolution says "open" -> verify the real Baileys socket.
  // IMPORTANT: Baileys sockets naturally cycle keepalive WebSockets for 2-4s periodically.
  // Never mark a session disconnected on a single 428 blip: wake + retry twice (~4.5s total)
  // and only declare ghost_disconnected if the socket stays dead across all attempts.
  let probe = await probeWhatsAppSocket(instanceName);
  if (probe.alive === false && probe.confirmedDisconnected) {
    try {
      const wake = await fetchInstanceQR(instanceName);
      const returnedNewQr = Boolean((wake as any)?.base64 || (wake as any)?.qrcode?.base64);
      if (returnedNewQr) {
        return {
          state: 'ghost_disconnected',
          confirmed: true,
          connectedPhone: null,
          reason: 'Session requires QR re-pairing',
        };
      }
    } catch {
      // Ignore wake error and proceed to retry probes
    }

    const backoffs = [2000, 2500];
    for (const delayMs of backoffs) {
      await new Promise((r) => setTimeout(r, delayMs));
      probe = await probeWhatsAppSocket(instanceName);
      if (probe.alive) break;
    }

    if (probe.alive === false) {
      try {
        const reStatus: any = await getInstanceStatus(instanceName);
        if (reStatus === null) {
          return { state: 'not_created', confirmed: true, connectedPhone: null };
        }
        const reState = String(reStatus?.instance?.state || '').toLowerCase();
        // If Baileys is actively mid-handshake ('connecting'), treat as transient, NOT unlinked
        if (reState === 'connecting') {
          return {
            state: 'transient_error',
            confirmed: false,
            connectedPhone: null,
            reason: 'Socket is reconnecting keepalive',
          };
        }
        if (reState !== 'open') {
          return {
            state: 'disconnected',
            confirmed: true,
            connectedPhone: null,
            reason: `State after wake: ${reState}`,
          };
        }
      } catch (err: any) {
        return {
          state: 'transient_error',
          confirmed: false,
          connectedPhone: null,
          reason: err?.message || 'Evolution API unavailable on retry',
        };
      }
    }
  }

  if (probe.alive === false) {
    if (probe.confirmedDisconnected) {
      return {
        state: 'ghost_disconnected',
        confirmed: true,
        connectedPhone: null,
        reason: probe.reason,
      };
    }
    return {
      state: 'transient_error',
      confirmed: false,
      connectedPhone: null,
      reason: probe.reason,
    };
  }

  // Live socket confirmed alive (~400ms total; never blocks on slow fetchInstances)
  return {
    state: 'connected',
    confirmed: true,
    connectedPhone: null,
  };
}

/**
 * Ensures the instance's Evolution referral webhook matches the tenant's referral_mode
 * and verifies the resulting webhook configuration when env vars are present.
 */
export async function syncAndVerifyInstanceWebhook(
  admin: ReturnType<typeof createServerSupabase>,
  tenantId: string,
  instanceName: string
): Promise<{ ok: boolean; reason?: string }> {
  const webhookUrl = process.env.N8N_GROUP_JOIN_WEBHOOK_URL?.trim();
  const webhookSecret = process.env.N8N_WEBHOOK_SECRET?.trim();
  if (!webhookUrl || !webhookSecret) {
    return { ok: true, reason: 'webhook_env_not_configured' };
  }

  const { data: settings } = await admin
    .from('tenant_referral_settings')
    .select('referral_mode')
    .eq('tenant_id', tenantId)
    .maybeSingle();

  const includeDirectChat = settings?.referral_mode === 'DIRECT_CHAT';
  const result = await configureInstanceReferralWebhook(instanceName, { includeDirectChat });
  if (result.configured === false && result.reason === 'custom_webhook_exists') {
    return { ok: true, reason: 'custom_webhook_preserved' };
  }

  const expectedEvents: readonly string[] = includeDirectChat
    ? DIRECT_CHAT_WEBHOOK_EVENTS
    : REFERRAL_WEBHOOK_EVENTS;
  const verified = await getInstanceWebhook(instanceName);
  const actualEvents: string[] = Array.isArray(verified?.events) ? verified.events : [];
  const allPresent =
    verified?.enabled === true &&
    verified?.url === webhookUrl &&
    expectedEvents.every((ev) => actualEvents.includes(ev));

  return allPresent
    ? { ok: true }
    : { ok: false, reason: 'Webhook verification failed after configuration' };
}

/**
 * Centralized, coalesced, TTL-cached WhatsApp health check for a tenant.
 * - Prevents concurrent redundant probes for the same tenant.
 * - Only mutates DB status to 'disconnected' on CONFIRMED socket/instance disconnection.
 * - Automatically promotes a verified `pending_instance_name` once paired.
 */
export async function checkTenantWhatsAppHealth(
  tenantId: string,
  options?: { forceFresh?: boolean; checkPending?: boolean; verifySocket?: boolean }
): Promise<TenantWhatsAppHealth> {
  const forceFresh = options?.forceFresh === true || options?.verifySocket === true;
  const checkPending = options?.checkPending !== false;
  const verifySocketOption = options?.verifySocket === true;

  if (!forceFresh) {
    const cached = healthCache.get(tenantId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  const existingPromise = inFlightChecks.get(tenantId);
  if (existingPromise) {
    return existingPromise;
  }

  const run = (async (): Promise<TenantWhatsAppHealth> => {
    const admin = createServerSupabase();
    const row = await getActiveTenantInstance(admin, tenantId);

    if (!row || !row.instance_name) {
      const res: TenantWhatsAppHealth = {
        status: 'not_created',
        instanceName: null,
        pendingInstanceName: null,
        liveConnected: false,
        isGhost: false,
        degraded: false,
        connectedPhone: null,
      };
      healthCache.set(tenantId, { value: res, expiresAt: Date.now() + HEALTH_CACHE_TTL_MS });
      return res;
    }

    // 1. If a replacement instance is pending pairing, check it first and promote only once verified
    if (checkPending && row.pending_instance_name) {
      const pendingHealth = await checkInstanceHealthDirect(row.pending_instance_name, {
        verifySocket: true,
      });
      if (pendingHealth.state === 'connected') {
        const webhookCheck = await syncAndVerifyInstanceWebhook(
          admin,
          tenantId,
          row.pending_instance_name
        );

        if (webhookCheck.ok) {
          const { data: promo } = await admin.rpc('promote_pending_whatsapp_instance', {
            p_tenant_id: tenantId,
            p_pending_instance_name: row.pending_instance_name,
          });

          const prevName = (promo as any)?.previous_instance_name;
          if (prevName && prevName !== row.pending_instance_name) {
            // Best-effort logout of replaced ghost instance (non-blocking)
            logoutInstance(prevName).catch(() => {});
          }

          const promotedRes: TenantWhatsAppHealth = {
            status: 'connected',
            instanceName: row.pending_instance_name,
            pendingInstanceName: null,
            liveConnected: true,
            isGhost: false,
            degraded: false,
            connectedPhone: pendingHealth.connectedPhone,
          };
          healthCache.set(tenantId, {
            value: promotedRes,
            expiresAt: Date.now() + HEALTH_CACHE_TTL_MS,
          });
          return promotedRes;
        }
      }

      // Pending instance is still awaiting QR scan
      const qrValid =
        row.status === 'connecting' &&
        Boolean(row.qr_code) &&
        Boolean(row.qr_expires_at && new Date(row.qr_expires_at).getTime() > Date.now());

      if (qrValid) {
        return {
          status: 'connecting',
          instanceName: row.instance_name,
          pendingInstanceName: row.pending_instance_name,
          liveConnected: false,
          isGhost: false,
          degraded: false,
          connectedPhone: null,
        };
      }
    }

    // 2. Check active instance health.
    // Only run deep socket probe when explicitly requested (dispatch/connect) OR when DB row was
    // already marked disconnected (prevents a ghost 'open' in Evolution from flipping a disconnected row back to connected).
    const shouldVerifySocket = verifySocketOption || row.status === 'disconnected';
    const direct = await checkInstanceHealthDirect(row.instance_name, {
      verifySocket: shouldVerifySocket,
    });
    const nowIso = new Date().toISOString();

    if (direct.state === 'connected') {
      await admin
        .from('tenant_whatsapp_instances')
        .update({
          status: 'connected',
          last_checked_at: nowIso,
          qr_code: null,
          qr_expires_at: null,
          updated_at: nowIso,
        })
        .eq('tenant_id', tenantId);

      const cachedPhone =
        row.evolution_data?.connected_phone_instance === row.instance_name &&
        typeof row.evolution_data?.connected_phone === 'string'
          ? row.evolution_data.connected_phone
          : null;

      const res: TenantWhatsAppHealth = {
        status: 'connected',
        instanceName: row.instance_name,
        pendingInstanceName: row.pending_instance_name,
        liveConnected: true,
        isGhost: false,
        degraded: false,
        connectedPhone: cachedPhone,
      };
      healthCache.set(tenantId, { value: res, expiresAt: Date.now() + HEALTH_CACHE_TTL_MS });
      return res;
    }

    if (direct.state === 'transient_error') {
      // NEVER overwrite DB status to disconnected on a transient Evolution/network failure
      const fallbackStatus =
        row.status === 'connected' || row.status === 'connecting' || row.status === 'disconnected'
          ? row.status
          : 'disconnected';

      return {
        status: fallbackStatus,
        instanceName: row.instance_name,
        pendingInstanceName: row.pending_instance_name,
        liveConnected: false,
        isGhost: false,
        degraded: true,
        connectedPhone: null,
        reason: direct.reason,
      };
    }

    // Confirmed disconnection (ghost_disconnected, disconnected, or not_created)
    const confirmedDbStatus = direct.state === 'not_created' ? 'not_created' : 'disconnected';
    const hasActiveQr =
      row.status === 'connecting' &&
      Boolean(row.qr_code) &&
      Boolean(row.qr_expires_at && new Date(row.qr_expires_at).getTime() > Date.now());

    if (!hasActiveQr) {
      await admin
        .from('tenant_whatsapp_instances')
        .update({
          status: confirmedDbStatus,
          last_checked_at: nowIso,
          updated_at: nowIso,
        })
        .eq('tenant_id', tenantId);
    }

    const res: TenantWhatsAppHealth = {
      status: hasActiveQr ? 'connecting' : confirmedDbStatus,
      instanceName: row.instance_name,
      pendingInstanceName: row.pending_instance_name,
      liveConnected: false,
      isGhost: direct.state === 'ghost_disconnected',
      degraded: false,
      connectedPhone: null,
      reason: direct.reason,
    };
    healthCache.set(tenantId, { value: res, expiresAt: Date.now() + 5_000 });
    return res;
  })();

  inFlightChecks.set(tenantId, run);
  try {
    return await run;
  } finally {
    inFlightChecks.delete(tenantId);
  }
}
