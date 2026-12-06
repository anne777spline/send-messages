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
    // Lease expires automatically in 30s
  }
}

export type ConnectLifecycleResult =
  | { status: 'connected'; instanceName: string; connectedPhone: string | null }
  | { status: 'connecting'; instanceName: string; qrCode: string | null; expiresAt: string; rotating: boolean }
  | { status: 'busy'; message: string };

export async function connectOrRotateTenantWhatsApp(
  tenantId: string
): Promise<ConnectLifecycleResult> {
  const admin = createServerSupabase();
  const locked = await acquireTenantLock(admin, tenantId);

  if (!locked) {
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

    // Case 0: First-ever provisioning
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

      return {
        status: 'connecting',
        instanceName: initialName,
        qrCode: qr,
        expiresAt,
        rotating: false,
      };
    }

    // Case 1: Pending replacement instance already exists
    if (row.pending_instance_name) {
      const pendingHealth = await checkInstanceHealthDirect(row.pending_instance_name);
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

        return {
          status: 'connected',
          instanceName: row.pending_instance_name,
          connectedPhone: null,
        };
      }

      if (pendingHealth.state === 'disconnected' || pendingHealth.state === 'reconnecting') {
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

        try {
          const reconnect = await fetchInstanceQR(row.pending_instance_name);
          const qr = extractQrBase64(reconnect);
          if (qr) {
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

            return {
              status: 'connecting',
              instanceName: row.pending_instance_name,
              qrCode: qr,
              expiresAt,
              rotating: true,
            };
          }
        } catch {
          // Fall through to create a fresh replacement
        }
      }
    }

    // Case 2: Check active instance health
    const activeHealth = await checkInstanceHealthDirect(row.instance_name);

    if (activeHealth.state === 'transient_error') {
      throw new EvolutionApiError(
        activeHealth.reason || 'WhatsApp service temporarily busy',
        503
      );
    }

    // Only treat 'open' as connected if the user hadn't explicitly disconnected the session.
    // If `row.status === 'disconnected'` while Evolution still reports 'open' (stale session after
    // manual phone unlink), proceed to logout + clean QR/rotation instead of returning fake 'connected'!
    if (
      (activeHealth.state === 'connected' || activeHealth.state === 'reconnecting') &&
      row.status !== 'disconnected'
    ) {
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

      const cachedPhone =
        row.evolution_data?.connected_phone_instance === row.instance_name
          ? row.evolution_data?.connected_phone || null
          : null;

      return {
        status: 'connected',
        instanceName: row.instance_name,
        connectedPhone: cachedPhone,
      };
    }

    // If row was marked disconnected while Evolution remained in stale 'open', attempt logout first
    if (activeHealth.state === 'connected' && row.status === 'disconnected') {
      try {
        await logoutInstance(row.instance_name);
      } catch {
        // Ignore if Evolution rejects logout on a stale socket; safe rotation below handles it
      }
    }

    // Case 3: Try reconnecting existing instance if cleanly disconnected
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

          return {
            status: 'connecting',
            instanceName: row.instance_name,
            qrCode: qr,
            expiresAt,
            rotating: false,
          };
        }
      } catch {
        // Fall through to safe rotation
      }
    }

    // Case 4: Safe rotation into `pending_instance_name` (keeps active `instance_name` intact until paired)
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
        evolution_data: {},
        last_checked_at: nowIso,
        updated_at: nowIso,
      })
      .eq('tenant_id', tenantId);

    return { disconnected: true, instanceName: row.instance_name };
  } finally {
    await releaseTenantLock(admin, tenantId);
  }
}
