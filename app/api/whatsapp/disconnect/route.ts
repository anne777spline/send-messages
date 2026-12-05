import { NextResponse } from 'next/server';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { EvolutionApiError } from '@/lib/evolutionApi';
import { disconnectTenantWhatsApp } from '@/lib/whatsappLifecycle';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
};

export async function POST() {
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
    const result = await disconnectTenantWhatsApp(tenant.tenantId);
    return NextResponse.json(
      {
        success: true,
        status: 'disconnected',
        instanceName: result.instanceName,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (e) {
    if (e instanceof EvolutionApiError) {
      return NextResponse.json(
        { error: e.message },
        { status: e.statusCode, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      { error: 'Failed to disconnect WhatsApp session' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
