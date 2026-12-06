import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { createServerSupabase } from '@/lib/supabaseServer';
import { maskPhoneNumber } from '@/lib/phone';
import { buildMediatorPortalUrl } from '@/lib/qr';
import { isTerminalDisconnectError, sendWhatsAppText } from '@/lib/evolutionApi';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
};

const reviewSchema = z.object({
  action: z.enum(['APPROVE', 'DISMISS']),
  mediator_id: z.string().uuid().optional().nullable(),
  notify_mediator: z.boolean().optional().default(true),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ eventId: string }> }
) {
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) {
      return NextResponse.json({ error: e.message }, { status: e.status, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE_HEADERS });
  }

  const { eventId } = await context.params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const parsed = reviewSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid review action' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const admin = createServerSupabase();

  const { data: rpcResult, error: rpcError } = await admin.rpc('resolve_direct_chat_review', {
    p_tenant_id: tenant.tenantId,
    p_event_id: eventId,
    p_action: parsed.data.action,
    p_mediator_id: parsed.data.mediator_id || null,
  });

  if (rpcError) {
    return NextResponse.json({ error: rpcError.message }, { status: 500, headers: NO_STORE_HEADERS });
  }

  const result = rpcResult as any;
  const outcome = result?.outcome;

  if (outcome === 'NOT_FOUND_OR_ALREADY_RESOLVED') {
    return NextResponse.json(
      { error: 'This review item was already resolved or no longer exists.' },
      { status: 404, headers: NO_STORE_HEADERS }
    );
  }

  if (outcome === 'MEDIATOR_REQUIRED') {
    return NextResponse.json(
      { error: 'Please select a mediator before approving this ambiguous referral.' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (outcome === 'NO_AVAILABLE_SCAN_FOR_MEDIATOR') {
    return NextResponse.json(
      { error: 'No available QR scan was found for the selected mediator.' },
      { status: 409, headers: NO_STORE_HEADERS }
    );
  }

  // Fail-open WhatsApp notification to the mediator on manual approval (masked customer phone)
  let mediatorNotified = false;
  if (
    outcome === 'APPROVED' &&
    parsed.data.notify_mediator !== false &&
    result?.mediator_phone &&
    result?.customer_phone_number
  ) {
    try {
      const { data: waInstance } = await admin
        .from('tenant_whatsapp_instances')
        .select('instance_name, status')
        .eq('tenant_id', tenant.tenantId)
        .maybeSingle();

      if (waInstance?.instance_name && waInstance.status === 'connected') {
        const maskedPhone = maskPhoneNumber(result.customer_phone_number);
        const portalUrl = result.mediator_portal_token
          ? buildMediatorPortalUrl(result.mediator_portal_token)
          : null;

        const text = [
          `New confirmed referral: client ${maskedPhone} contacted the broker via your QR code.`,
          portalUrl ? `\nView your referrals: ${portalUrl}` : '',
        ].join('');

        await sendWhatsAppText(waInstance.instance_name, result.mediator_phone, text);
        mediatorNotified = true;
      }
    } catch (err: any) {
      if (isTerminalDisconnectError(err)) {
        await admin
          .from('tenant_whatsapp_instances')
          .update({ status: 'disconnected', updated_at: new Date().toISOString() })
          .eq('tenant_id', tenant.tenantId);
      }
      console.warn('[referrals/review] Non-blocking mediator notification failed:', err?.message || err);
    }
  }

  return NextResponse.json(
    {
      success: true,
      result,
      mediator_notified: mediatorNotified,
    },
    { headers: NO_STORE_HEADERS }
  );
}
