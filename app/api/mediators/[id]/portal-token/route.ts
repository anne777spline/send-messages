import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { createServerSupabase } from '@/lib/supabaseServer';
import {
  buildMediatorPortalUrl,
  buildMediatorWelcomeMessage,
  generatePortalToken,
} from '@/lib/qr';
import { isTerminalDisconnectError, sendWhatsAppText } from '@/lib/evolutionApi';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
};

const actionSchema = z.object({
  action: z.enum(['regenerate', 'resend']),
  send_whatsapp: z.boolean().optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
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

  const { id } = await context.params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid action' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const admin = createServerSupabase();

  const { data: mediator, error: findErr } = await admin
    .from('mediators')
    .select('id, name, phone_number, qr_token, portal_token')
    .eq('id', id)
    .eq('tenant_id', tenant.tenantId)
    .maybeSingle();

  if (findErr) {
    return NextResponse.json({ error: findErr.message }, { status: 500, headers: NO_STORE_HEADERS });
  }
  if (!mediator) {
    return NextResponse.json({ error: 'Mediator not found' }, { status: 404, headers: NO_STORE_HEADERS });
  }

  let activePortalToken = mediator.portal_token;

  if (parsed.data.action === 'regenerate') {
    let nextToken = generatePortalToken(24);
    while (nextToken === mediator.qr_token || nextToken === mediator.portal_token) {
      nextToken = generatePortalToken(24);
    }

    const { data: updated, error: updateErr } = await admin
      .from('mediators')
      .update({
        portal_token: nextToken,
        updated_at: new Date().toISOString(),
      })
      .eq('id', mediator.id)
      .eq('tenant_id', tenant.tenantId)
      .select('portal_token')
      .single();

    if (updateErr || !updated) {
      return NextResponse.json(
        { error: updateErr?.message || 'Failed to regenerate portal token' },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }

    activePortalToken = updated.portal_token;
  }

  const portalUrl = buildMediatorPortalUrl(activePortalToken);
  const shouldSend =
    parsed.data.action === 'resend' || parsed.data.send_whatsapp === true;

  let whatsappSent = false;
  let whatsappWarning: string | null = null;

  if (shouldSend) {
    try {
      const { data: waInstance } = await admin
        .from('tenant_whatsapp_instances')
        .select('instance_name, status')
        .eq('tenant_id', tenant.tenantId)
        .maybeSingle();

      if (waInstance?.instance_name && waInstance.status === 'connected') {
        const message =
          parsed.data.action === 'regenerate'
            ? [
                `Hello ${mediator.name},`,
                '',
                'Your Referral Portal link has been refreshed (your previous link is no longer active). Please use this new link:',
                portalUrl,
              ].join('\n')
            : buildMediatorWelcomeMessage(mediator.name, portalUrl);

        await sendWhatsAppText(waInstance.instance_name, mediator.phone_number, message);
        whatsappSent = true;
      } else {
        whatsappWarning = 'WhatsApp instance is not connected.';
      }
    } catch (err: any) {
      if (isTerminalDisconnectError(err)) {
        await admin
          .from('tenant_whatsapp_instances')
          .update({ status: 'disconnected', updated_at: new Date().toISOString() })
          .eq('tenant_id', tenant.tenantId);
      }
      console.warn('[mediators/portal-token] WhatsApp send failed:', err?.message || err);
      whatsappWarning = 'Could not deliver WhatsApp message right now.';
    }
  }

  return NextResponse.json(
    {
      success: true,
      portal_token: activePortalToken,
      portal_url: portalUrl,
      whatsapp_sent: whatsappSent,
      whatsapp_warning: whatsappWarning,
    },
    { headers: NO_STORE_HEADERS }
  );
}
