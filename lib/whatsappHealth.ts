import { createServerSupabase } from '@/lib/supabaseServer';
import {
  getInstanceStatus,
  logoutInstance,
  configureInstanceReferralWebhook,
  getInstanceWebhook,
  getCanonicalEvolutionWebhookUrl,
  REFERRAL_WEBHOOK_EVENTS,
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
  | 'reconnecting'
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

const inFlightLiveChecks = new Map<string, Promise<TenantWhatsAppHealth>>();

export function invalidateTenantHealthCache(_tenantId: string): void {
  // Supabase is now the authoritative fast read model across all serverless lambdas.
}

function extractCachedPhone(row: TenantWhatsAppRow | null): string | null {
  if (!row) return null;
  if (
    row.evolution_data?.connected_phone_instance === row.instance_name &&
    typeof row.evolution_data?.connected_phone === 'string'
  ) {
    return row.evolution_data.connected_phone;
  }
  return null;
}

/**
 * Single source of truth for resolving a tenant's WhatsApp instance record from Supabase.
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
    if (
      error.message?.includes('pending_instance_name') ||
      error.message?.includes('rotation_lock_until')
    ) {
      const { data: legacy } = await admin
        .from('tenant_whatsapp_instances')
        .select(
          'tenant_id, instance_name, status, connected_at, last_checked_at, qr_code, qr_expires_at, evolution_data'
        )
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
 * Lightweight live check against Evolution's `connectionState` endpoint (5s timeout).
 * - Never executes `POST /chat/whatsappNumbers` (proven to contend with Baileys send queues and emit transient 428s).
 * - Distinguishes `open` (connected), `connecting` (transient auto-reconnect — NOT disconnected),
 *   `close` (confirmed closed), `404` (not_created), and timeouts/5xx (`transient_error`).
 */
export async function checkInstanceHealthDirect(
  instanceName: string
): Promise<DirectInstanceHealth> {
  let evoStatus: any;
  try {
    evoStatus = await getInstanceStatus(instanceName, 5_000);
  } catch (err: any) {
    return {
      state: 'transient_error',
      confirmed: false,
      connectedPhone: null,
      reason: err?.message || 'Evolution API busy or unreachable',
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
  if (rawState === 'open') {
    return {
      state: 'connected',
      confirmed: true,
      connectedPhone: null,
    };
  }

  if (rawState === 'connecting') {
    return {
      state: 'reconnecting',
      confirmed: false,
      connectedPhone: null,
      reason: 'Instance is re-establishing WhatsApp WebSocket',
    };
  }

  return {
    state: 'disconnected',
    confirmed: true,
    connectedPhone: null,
    reason: `Instance state is ${rawState || 'close'}`,
  };
}

export async function syncAndVerifyInstanceWebhook(
  admin: ReturnType<typeof createServerSupabase>,
  _tenantId: string,
  instanceName: string
): Promise<{ ok: boolean; reason?: string }> {
  const webhookUrl = getCanonicalEvolutionWebhookUrl();
  const webhookSecret = process.env.N8N_WEBHOOK_SECRET?.trim();
  if (!webhookUrl || !webhookSecret) {
    return { ok: true, reason: 'webhook_env_not_configured' };
  }

  const result = await configureInstanceReferralWebhook(instanceName);
  if (result.configured === false && result.reason === 'custom_webhook_exists') {
    return { ok: true, reason: 'custom_webhook_preserved' };
  }

  const verified = await getInstanceWebhook(instanceName);
  const actualEvents: string[] = Array.isArray(verified?.events) ? verified.events : [];
  const allPresent =
    verified?.enabled === true &&
    verified?.url === webhookUrl &&
    REFERRAL_WEBHOOK_EVENTS.every((ev) => actualEvents.includes(ev));

  return allPresent
    ? { ok: true }
    : { ok: false, reason: 'Webhook verification failed after configuration' };
}

/**
 * Pillar 1 Read Model + Explicit Live Sync:
 * - Default (`forceFresh: false`): reads directly from Supabase (~50ms, ZERO calls to Evolution API).
 *   UI tab switches (`/` <-> `/referrals`) never load the 1 GB Oracle server and never 504 on Vercel.
 * - Explicit (`forceFresh: true`, used only during active QR pairing, manual Refresh Status, or pre-dispatch):
 *   queries `connectionState` (coalesced per tenant), promotes `pending_instance_name` once paired,
 *   and NEVER overwrites `connected` to `disconnected` on timeouts or routine `connecting` reconnects.
 */
export async function checkTenantWhatsAppHealth(
  tenantId: string,
  options?: { forceFresh?: boolean; checkPending?: boolean }
): Promise<TenantWhatsAppHealth> {
  const forceFresh = options?.forceFresh === true;
  const checkPending = options?.checkPending !== false;

  const admin = createServerSupabase();
  const row = await getActiveTenantInstance(admin, tenantId);

  if (!row || !row.instance_name) {
    return {
      status: 'not_created',
      instanceName: null,
      pendingInstanceName: null,
      liveConnected: false,
      isGhost: false,
      degraded: false,
      connectedPhone: null,
    };
  }

  const hasActiveQr =
    row.status === 'connecting' &&
    Boolean(row.qr_code) &&
    Boolean(row.qr_expires_at && new Date(row.qr_expires_at).getTime() > Date.now());

  // Fast path (Pillar 1): normal UI reads return the authoritative Supabase state in ~50ms
  // without touching Evolution API (unless a QR pairing is actively in progress and caller wants pending check).
  if (!forceFresh && !row.pending_instance_name && row.status !== 'connecting') {
    const dbStatus: TenantWhatsAppHealth['status'] =
      row.status === 'connected'
        ? 'connected'
        : row.status === 'not_created'
        ? 'not_created'
        : 'disconnected';

    return {
      status: dbStatus,
      instanceName: row.instance_name,
      pendingInstanceName: null,
      liveConnected: dbStatus === 'connected',
      isGhost: false,
      degraded: false,
      connectedPhone: extractCachedPhone(row),
    };
  }

  // Coalesce concurrent live Evolution checks for the same tenant
  const existing = inFlightLiveChecks.get(tenantId);
  if (existing) {
    return existing;
  }

  const run = (async (): Promise<TenantWhatsAppHealth> => {
    const freshRow = (await getActiveTenantInstance(admin, tenantId)) || row;
    if (!freshRow || !freshRow.instance_name) {
      return {
        status: 'not_created',
        instanceName: null,
        pendingInstanceName: null,
        liveConnected: false,
        isGhost: false,
        degraded: false,
        connectedPhone: null,
      };
    }

    // 1. Check pending replacement instance during QR pairing
    if (checkPending && freshRow.pending_instance_name) {
      const pendingHealth = await checkInstanceHealthDirect(freshRow.pending_instance_name);
      if (pendingHealth.state === 'connected') {
        const webhookCheck = await syncAndVerifyInstanceWebhook(
          admin,
          tenantId,
          freshRow.pending_instance_name
        );

        if (webhookCheck.ok) {
          const { data: promo } = await admin.rpc('promote_pending_whatsapp_instance', {
            p_tenant_id: tenantId,
            p_pending_instance_name: freshRow.pending_instance_name,
          });

          const prevName = (promo as any)?.previous_instance_name;
          if (prevName && prevName !== freshRow.pending_instance_name) {
            logoutInstance(prevName).catch(() => {});
          }

          return {
            status: 'connected',
            instanceName: freshRow.pending_instance_name,
            pendingInstanceName: null,
            liveConnected: true,
            isGhost: false,
            degraded: false,
            connectedPhone: null,
          };
        }
      }

      const pendingQrValid =
        freshRow.status === 'connecting' &&
        Boolean(freshRow.qr_code) &&
        Boolean(freshRow.qr_expires_at && new Date(freshRow.qr_expires_at).getTime() > Date.now());

      if (pendingQrValid) {
        return {
          status: 'connecting',
          instanceName: freshRow.instance_name,
          pendingInstanceName: freshRow.pending_instance_name,
          liveConnected: false,
          isGhost: false,
          degraded: pendingHealth.state === 'transient_error',
          connectedPhone: null,
        };
      }
    }

    // 2. Live check on active instance
    const direct = await checkInstanceHealthDirect(freshRow.instance_name);
    const nowIso = new Date().toISOString();

    if (direct.state === 'connected') {
      // If user explicitly clicked Disconnect earlier (`status === 'disconnected'`) and Evolution
      // still holds a stale 'open' flag before re-pairing, do not auto-flip back on passive poll;
      // only flip to connected when `forceFresh` was requested AND status was not manually disconnected,
      // OR when pairing was in 'connecting'.
      if (freshRow.status !== 'connected') {
        await admin
          .from('tenant_whatsapp_instances')
          .update({
            status: 'connected',
            connected_at: freshRow.connected_at || nowIso,
            last_checked_at: nowIso,
            qr_code: null,
            qr_expires_at: null,
            updated_at: nowIso,
          })
          .eq('tenant_id', tenantId);
      }

      // Opportunistically ensure Vercel webhook is configured (non-blocking if already configured)
      syncAndVerifyInstanceWebhook(admin, tenantId, freshRow.instance_name).catch(() => {});

      return {
        status: 'connected',
        instanceName: freshRow.instance_name,
        pendingInstanceName: freshRow.pending_instance_name,
        liveConnected: true,
        isGhost: false,
        degraded: false,
        connectedPhone: extractCachedPhone(freshRow),
      };
    }

    // Transient error OR routine Baileys auto-reconnect (`state === 'connecting'` without QR):
    // NEVER overwrite `connected` to `disconnected` in DB!
    if (direct.state === 'transient_error' || direct.state === 'reconnecting') {
      const preservedStatus: TenantWhatsAppHealth['status'] =
        freshRow.status === 'connected'
          ? 'connected'
          : hasActiveQr
          ? 'connecting'
          : freshRow.status === 'not_created'
          ? 'not_created'
          : 'disconnected';

      return {
        status: preservedStatus,
        instanceName: freshRow.instance_name,
        pendingInstanceName: freshRow.pending_instance_name,
        liveConnected: preservedStatus === 'connected',
        isGhost: false,
        degraded: direct.state === 'transient_error',
        connectedPhone: preservedStatus === 'connected' ? extractCachedPhone(freshRow) : null,
        reason: direct.reason,
      };
    }

    // Confirmed `close` or `404` in Evolution
    const confirmedDbStatus = direct.state === 'not_created' ? 'not_created' : 'disconnected';
    if (!hasActiveQr && freshRow.status !== confirmedDbStatus) {
      await admin
        .from('tenant_whatsapp_instances')
        .update({
          status: confirmedDbStatus,
          last_checked_at: nowIso,
          updated_at: nowIso,
        })
        .eq('tenant_id', tenantId);
    }

    return {
      status: hasActiveQr ? 'connecting' : confirmedDbStatus,
      instanceName: freshRow.instance_name,
      pendingInstanceName: freshRow.pending_instance_name,
      liveConnected: false,
      isGhost: false,
      degraded: false,
      connectedPhone: null,
      reason: direct.reason,
    };
  })();

  inFlightLiveChecks.set(tenantId, run);
  try {
    return await run;
  } finally {
    inFlightLiveChecks.delete(tenantId);
  }
}
