import crypto from 'crypto';
import { createServerSupabase } from '@/lib/supabaseServer';
import {
  createInstance,
  fetchInstanceQR,
  logoutInstance,
  EvolutionApiError,
} from '@/lib/evolutionApi';
import {
  checkInstanceHealthDirect,
  getActiveTenantInstance,
  invalidateTenantHealthCache,
  syncAndVerifyInstanceWebhook,
} from '@/lib/whatsappHealth';

const inProcessLocks = new Set<string>();

function generateCleanInstanceName(tenantId: string): string {
  const prefix = tenantId.replace(/[^a-f0-9]/gi, '').slice(0, 8).toLowerCase();
  const suffix = crypto.randomBytes(3).toString('hex');
  return `wa-${prefix}-${suffix}`;
}

function extractQrBase64(payload: any): string | null {
  return payload?.qrcode?.base64 ?? payload?.base64 ?? null;
}

async function acquireTenantLock(
  admin: ReturnType<typeof createServerSupabase>,
  tenantId: string
): Promise<boolean> {
  if (inProcessLocks.has(tenantId)) return false;
  inProcessLocks.add(tenantId);

  try {
    const { data, error } = await admin.rpc('acquire_whatsapp_instance_lock', {
      p_tenant_id: tenantId,
      p_lease_seconds: 30,
    });

    if (error) {
      // Fallback gracefully if migration 004 RPC is not yet applied
      if (error.message?.includes('acquire_whatsapp_instance_lock')) {
        return true;
      }
      inProcessLocks.delete(tenantId);
      throw new Error(`Failed to acquire WhatsApp lock: ${error.message}`);
    }

    if (data !== true) {
      inProcessLocks.delete(tenantId);
      return false;
    }
    return true;
  } catch (err) {
    inProcessLocks.delete(tenantId);
    throw err;
  }
}

async function releaseTenantLock(
  admin: ReturnType<typeof createServerSupabase>,
  tenantId: string
): Promise<void> {
  inProcessLocks.delete(tenantId);
  try {
    await admin.rpc('release_whatsapp_instance_lock', { p_tenant_id: tenantId });
  } catch {
    // Best-effort release; lease also expires automatically in 30s
  }
}

export type ConnectLifecycleResult =
  | { status: 'connected'; instanceName: string; connectedPhone: string | null }
  | { status: 'connecting'; instanceName: string; qrCode: string | null; expiresAt: string; rotating: boolean }
  | { status: 'busy'; message: string };

/**
 * Idempotent, tenant-locked WhatsApp connection & safe rotation flow:
 * - Never falls back to tenant.tenantSlug.
 * - Verifies live socket before reporting 'connected'.
 * - On ghost/corrupted instance, creates and verifies replacement in `pending_instance_name`
 *   WITHOUT overwriting the active `instance_name` until pairing is verified.
 */
export async function connectOrRotateTenantWhatsApp(
  tenantId: string
): Promise<ConnectLifecycleResult> {
  const admin = createServerSupabase();
  const locked = await acquireTenantLock(admin, tenantId);

  if (!locked) {
    // Concurrent connect request: return active QR idempotently if available
    const existing = await getActiveTenantInstance(admin, tenantId);
    if (
      existing?.status === 'connecting' &&
      existing.qr_code &&
      existing.qr_expires_at &&
      new Date(existing.qr_expires_at).getTime() > Date.now()
    ) {
      return {
        status: 'connecting',
        instanceName: existing.pending_instance_name || existing.instance_name,
        qrCode: existing.qr_code,
        expiresAt: existing.qr_expires_at,
        rotating: Boolean(existing.pending_instance_name),
      };
    }
    return {
      status: 'busy',
      message: 'A WhatsApp connection attempt is already in progress. Please wait a few seconds.',
    };
  }

  try {
    invalidateTenantHealthCache(tenantId);
    const row = await getActiveTenantInstance(admin, tenantId);
    const nowIso = new Date().toISOString();

    // Case 0: First-ever instance provisioning for this tenant
    if (!row || !row.instance_name) {
      const initialName = generateCleanInstanceName(tenantId);
      const created = await createInstance(initialName);
      const qr = extractQrBase64(created);
      const expiresAt = new Date(Date.now() + 60_000).toISOString();

      await syncAndVerifyInstanceWebhook(admin, tenantId, initialName);

      await admin.from('tenant_whatsapp_instances').upsert(
        {
          tenant_id: tenantId,
          instance_name: initialName,
          pending_instance_name: null,
          status: 'connecting',
          qr_code: qr,
          qr_expires_at: expiresAt,
          evolution_data: created,
          updated_at: nowIso,
        },
        { onConflict: 'tenant_id' }
      );

      invalidateTenantHealthCache(tenantId);
      return {
        status: 'connecting',
        instanceName: initialName,
        qrCode: qr,
        expiresAt,
        rotating: false,
      };
    }

    // Case 1: Check if a pending replacement instance already exists
    if (row.pending_instance_name) {
      const pendingHealth = await checkInstanceHealthDirect(row.pending_instance_name, {
        verifySocket: true,
      });
      if (pendingHealth.state === 'connected') {
        const wh = await syncAndVerifyInstanceWebhook(admin, tenantId, row.pending_instance_name);
        if (!wh.ok) {
          throw new EvolutionApiError(wh.reason || 'Webhook verification failed on replacement instance', 502);
        }

        const { data: promo } = await admin.rpc('promote_pending_whatsapp_instance', {
          p_tenant_id: tenantId,
          p_pending_instance_name: row.pending_instance_name,
        });
        const prevName = (promo as any)?.previous_instance_name;
        if (prevName && prevName !== row.pending_instance_name) {
          logoutInstance(prevName).catch(() => {});
        }

        invalidateTenantHealthCache(tenantId);
        return {
          status: 'connected',
          instanceName: row.pending_instance_name,
          connectedPhone: pendingHealth.connectedPhone,
        };
      }

      if (pendingHealth.state === 'disconnected') {
        // Reuse existing pending replacement instance cleanly
        const hasValidQr =
          row.qr_code &&
          row.qr_expires_at &&
          new Date(row.qr_expires_at).getTime() > Date.now() + 10_000;

        if (hasValidQr) {
          return {
            status: 'connecting',
            instanceName: row.pending_instance_name,
            qrCode: row.qr_code,
            expiresAt: row.qr_expires_at!,
            rotating: true,
          };
        }

        const reconnect = await fetchInstanceQR(row.pending_instance_name);
        const qr = extractQrBase64(reconnect);
        const expiresAt = new Date(Date.now() + 60_000).toISOString();
        await admin
          .from('tenant_whatsapp_instances')
          .update({
            status: 'connecting',
            qr_code: qr,
            qr_expires_at: expiresAt,
            updated_at: nowIso,
          })
          .eq('tenant_id', tenantId);

        invalidateTenantHealthCache(tenantId);
        return {
          status: 'connecting',
          instanceName: row.pending_instance_name,
          qrCode: qr,
          expiresAt,
          rotating: true,
        };
      }
      // If pending instance itself is ghost/corrupted/missing, fall through to create a fresh replacement
    }

    // Case 2: Check active instance health (deep socket check on explicit connect/refresh)
    const activeHealth = await checkInstanceHealthDirect(row.instance_name, {
      verifySocket: true,
    });

    if (activeHealth.state === 'transient_error') {
      throw new EvolutionApiError(
        activeHealth.reason || 'WhatsApp service temporarily unavailable',
        503
      );
    }

    if (activeHealth.state === 'connected') {
      await syncAndVerifyInstanceWebhook(admin, tenantId, row.instance_name);
      await admin
        .from('tenant_whatsapp_instances')
        .update({
          status: 'connected',
          connected_at: row.connected_at || nowIso,
          last_checked_at: nowIso,
          qr_code: null,
          qr_expires_at: null,
          pending_instance_name: null,
          updated_at: nowIso,
        })
        .eq('tenant_id', tenantId);

      invalidateTenantHealthCache(tenantId);
      return {
        status: 'connected',
        instanceName: row.instance_name,
        connectedPhone: activeHealth.connectedPhone,
      };
    }

    // Case 3: Clean disconnect (NOT ghost) -> try reconnecting the same instance first
    if (activeHealth.state === 'disconnected') {
      try {
        const reconnect = await fetchInstanceQR(row.instance_name);
        const qr = extractQrBase64(reconnect);
        if (qr) {
          const expiresAt = new Date(Date.now() + 60_000).toISOString();
          await syncAndVerifyInstanceWebhook(admin, tenantId, row.instance_name);
          await admin
            .from('tenant_whatsapp_instances')
            .update({
              status: 'connecting',
              qr_code: qr,
              qr_expires_at: expiresAt,
              pending_instance_name: null,
              updated_at: nowIso,
            })
            .eq('tenant_id', tenantId);

          invalidateTenantHealthCache(tenantId);
          return {
            status: 'connecting',
            instanceName: row.instance_name,
            qrCode: qr,
            expiresAt,
            rotating: false,
          };
        }
      } catch {
        // Fall through to safe rotation if reconnect fails on a corrupted instance
      }
    }

    // Case 4: Ghost/corrupted/missing instance -> SAFE ROTATION
    // Create and verify replacement instance in `pending_instance_name` BEFORE switching active `instance_name`
    const replacementName = generateCleanInstanceName(tenantId);
    const created = await createInstance(replacementName);
    const qr = extractQrBase64(created);
    const expiresAt = new Date(Date.now() + 60_000).toISOString();

    const webhookCheck = await syncAndVerifyInstanceWebhook(admin, tenantId, replacementName);
    if (!webhookCheck.ok) {
      throw new EvolutionApiError(
        webhookCheck.reason || 'Failed to verify webhook on replacement instance',
        502
      );
    }

    await admin
      .from('tenant_whatsapp_instances')
      .update({
        pending_instance_name: replacementName,
        status: 'connecting',
        qr_code: qr,
        qr_expires_at: expiresAt,
        evolution_data: created,
        updated_at: nowIso,
      })
      .eq('tenant_id', tenantId);

    invalidateTenantHealthCache(tenantId);
    return {
      status: 'connecting',
      instanceName: replacementName,
      qrCode: qr,
      expiresAt,
      rotating: true,
    };
  } finally {
    await releaseTenantLock(admin, tenantId);
  }
}

/**
 * Cleanly logs out the tenant's WhatsApp session WITHOUT deleting the Evolution instance.
 */
export async function disconnectTenantWhatsApp(tenantId: string): Promise<{
  disconnected: boolean;
  instanceName: string | null;
}> {
  const admin = createServerSupabase();
  const locked = await acquireTenantLock(admin, tenantId);
  if (!locked) {
    throw new EvolutionApiError('Another WhatsApp operation is in progress. Please retry.', 409);
  }

  try {
    const row = await getActiveTenantInstance(admin, tenantId);
    if (!row || !row.instance_name) {
      return { disconnected: true, instanceName: null };
    }

    try {
      await logoutInstance(row.instance_name);
    } catch (err: any) {
      // If socket was already closed/ghosted, logout may return 400/428; still mark disconnected
      console.warn('[whatsapp/disconnect] Non-blocking logout warning:', err?.message || err);
    }

    const nowIso = new Date().toISOString();
    await admin
      .from('tenant_whatsapp_instances')
      .update({
        status: 'disconnected',
        pending_instance_name: null,
        qr_code: null,
        qr_expires_at: null,
        last_checked_at: nowIso,
        updated_at: nowIso,
      })
      .eq('tenant_id', tenantId);

    invalidateTenantHealthCache(tenantId);
    return { disconnected: true, instanceName: row.instance_name };
  } finally {
    await releaseTenantLock(admin, tenantId);
  }
}
