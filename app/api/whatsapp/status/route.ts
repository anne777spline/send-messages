import { NextResponse } from 'next/server';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { checkTenantWhatsAppHealth } from '@/lib/whatsappHealth';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
};

export async function GET(request: Request) {
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) {
      return NextResponse.json({ error: e.message }, { status: e.status, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json({ error: 'Authentication failed' }, { status: 401, headers: NO_STORE_HEADERS });
  }

  try {
    const { searchParams } = new URL(request.url);
    const forceFresh = searchParams.get('fresh') === '1';

    const health = await checkTenantWhatsAppHealth(tenant.tenantId, {
      forceFresh,
      checkPending: true,
    });

    return NextResponse.json(
      {
        status: health.status,
        instanceName: health.instanceName,
        pendingInstanceName: health.pendingInstanceName,
        liveConnected: health.liveConnected,
        isGhost: health.isGhost,
        degraded: health.degraded,
        connectedPhone: health.connectedPhone,
        reason: health.reason || null,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message || 'WhatsApp service unavailable' },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  }
}
