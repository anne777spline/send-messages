import { NextResponse } from 'next/server';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { EvolutionApiError } from '@/lib/evolutionApi';
import { connectOrRotateTenantWhatsApp } from '@/lib/whatsappLifecycle';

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
    const result = await connectOrRotateTenantWhatsApp(tenant.tenantId);

    if (result.status === 'busy') {
      return NextResponse.json(
        { error: result.message, status: 'busy' },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(result, { headers: NO_STORE_HEADERS });
  } catch (e) {
    if (e instanceof EvolutionApiError) {
      return NextResponse.json(
        {
          error: 'WhatsApp service unavailable. Please try again in a moment.',
          detail: e.message,
        },
        { status: e.statusCode >= 500 ? 502 : e.statusCode, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
