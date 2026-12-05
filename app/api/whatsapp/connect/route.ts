import { NextResponse } from 'next/server';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { createServerSupabase } from '@/lib/supabaseServer';
import {
  getInstanceStatus,
  createInstance,
  fetchInstanceQR,
  deleteInstance,
  configureInstanceReferralWebhook,
  EvolutionApiError,
} from '@/lib/evolutionApi';

/**
 * Sincroniza el webhook de referidos de forma fail-open:
 * nunca debe bloquear el emparejamiento QR ni el envío masivo existente.
 */
async function ensureReferralWebhookSafe(
  admin: ReturnType<typeof createServerSupabase>,
  tenantId: string,
  instanceName: string
): Promise<void> {
  try {
    const { data: settings } = await admin
      .from('tenant_referral_settings')
      .select('referral_mode')
      .eq('tenant_id', tenantId)
      .maybeSingle();
    const includeDirectChat = settings?.referral_mode === 'DIRECT_CHAT';
    await configureInstanceReferralWebhook(instanceName, { includeDirectChat });
  } catch (err) {
    console.warn(`[whatsapp/connect] Non-blocking referral webhook sync skipped for ${instanceName}:`, err);
  }
}

export async function POST() {
  // 1. Autenticar y resolver tenant
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    return NextResponse.json({ error: 'Authentication failed' }, { status: 401 });
  }

  const admin = createServerSupabase();
  const instanceName = tenant.tenantSlug;
  const evolutionApiUrl = process.env.EVOLUTION_API_URL;

  // DEBUG: visible en Network tab del browser
  const debugInfo = {
    tenantId: tenant.tenantId,
    tenantSlug: tenant.tenantSlug,
    instanceName,
    evolutionApiUrl,
  };

  try {
    // 2. Consultar estado real en Evolution API
    const evolutionStatus = await getInstanceStatus(instanceName);
    const evolutionState = (evolutionStatus as any)?.instance?.state;

    // 3a. Ya conectado en Evolution -> sincronizar DB y devolver
    if (evolutionState === 'open') {
      await admin.from('tenant_whatsapp_instances').upsert(
        {
          tenant_id: tenant.tenantId,
          instance_name: instanceName,
          status: 'connected',
          connected_at: new Date().toISOString(),
          qr_code: null,
          qr_expires_at: null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'tenant_id' }
      );
      await ensureReferralWebhookSafe(admin, tenant.tenantId, instanceName);
      return NextResponse.json({ status: 'connected', instanceName, _debug: debugInfo });
    }

    // 3b. Instancia no existe -> crearla
    if (evolutionStatus === null) {
      const created = await createInstance(instanceName);
      const qr = (created as any)?.qrcode?.base64 ?? (created as any)?.base64 ?? null;
      const expiresAt = new Date(Date.now() + 60_000).toISOString();

      await admin.from('tenant_whatsapp_instances').upsert(
        {
          tenant_id: tenant.tenantId,
          instance_name: instanceName,
          status: 'connecting',
          qr_code: qr,
          qr_expires_at: expiresAt,
          evolution_data: created,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'tenant_id' }
      );

      await ensureReferralWebhookSafe(admin, tenant.tenantId, instanceName);
      return NextResponse.json({ status: 'connecting', qrCode: qr, expiresAt, _debug: debugInfo });
    }

    // 3c. Instancia en estado error -> intentar recrear
    if (evolutionState === 'error' || evolutionState === 'failed') {
      try {
        await deleteInstance(instanceName);
      } catch {
        // Continuar si la instancia no existía
      }
      const created = await createInstance(instanceName);
      const qr = (created as any)?.qrcode?.base64 ?? (created as any)?.base64 ?? null;
      const expiresAt = new Date(Date.now() + 60_000).toISOString();

      await admin.from('tenant_whatsapp_instances').upsert(
        {
          tenant_id: tenant.tenantId,
          instance_name: instanceName,
          status: 'connecting',
          qr_code: qr,
          qr_expires_at: expiresAt,
          evolution_data: created,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'tenant_id' }
      );

      await ensureReferralWebhookSafe(admin, tenant.tenantId, instanceName);
      return NextResponse.json({ status: 'connecting', qrCode: qr, expiresAt, _debug: debugInfo });
    }

    // 3d. Existe pero desconectada -> pedir nuevo QR
    const reconnect = await fetchInstanceQR(instanceName);
    const qr = (reconnect as any)?.base64 ?? (reconnect as any)?.qrcode?.base64 ?? null;
    const expiresAt = new Date(Date.now() + 60_000).toISOString();

    await admin.from('tenant_whatsapp_instances').upsert(
      {
        tenant_id: tenant.tenantId,
        instance_name: instanceName,
        status: 'connecting',
        qr_code: qr,
        qr_expires_at: expiresAt,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'tenant_id' }
    );

    await ensureReferralWebhookSafe(admin, tenant.tenantId, instanceName);
    return NextResponse.json({ status: 'connecting', qrCode: qr, expiresAt, _debug: debugInfo });

  } catch (e) {
    if (e instanceof EvolutionApiError) {
      // Devuelve el error completo en el body — visible en Network tab del browser
      return NextResponse.json(
        {
          error: 'WhatsApp service unavailable. Please try again.',
          _debug: {
            ...debugInfo,
            evolutionError: {
              statusCode: e.statusCode,
              message: e.message,
              body: e.body,
            },
          },
        },
        { status: 502 }
      );
    }
    return NextResponse.json(
      {
        error: 'Internal server error',
        _debug: {
          ...debugInfo,
          unexpectedError: String(e),
        },
      },
      { status: 500 }
    );
  }
}
