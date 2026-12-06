import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { createServerSupabase } from '@/lib/supabaseServer';
import {
  buildMediatorPortalUrl,
  buildMediatorResetMessage,
  buildMediatorWelcomeMessage,
  generatePortalToken,
} from '@/lib/qr';
import { isTerminalDisconnectError, sendWhatsAppText } from '@/lib/evolutionApi';
import { issueActivationCode } from '@/lib/portalAuth';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Broker-only portal access management (tenant ownership enforced on every query):
 * - resend:       issue a fresh single-use activation code (invalidates any previous code).
 *                 Only allowed while the portal is NOT activated.
 * - reset_device: immediately revoke the bound browser session + issue a fresh code.
 * - regenerate:   rotate portal_token (old URL dies) + revoke session + issue a fresh code.
 * WhatsApp delivery is fail-open: DB changes are kept even if the message cannot be sent.
 */
const actionSchema = z.object({
  action: z.enum(['regenerate', 'resend', 'reset_device']),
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
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: 'Invalid mediator ID' }, { status: 400, headers: NO_STORE_HEADERS });
  }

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

  const action = parsed.data.action;
  const admin = createServerSupabase();

  const { data: mediator, error: findErr } = await admin
    .from('mediators')
    .select('id, name, phone_number, qr_token, portal_token, portal_session_hash')
    .eq('id', id)
    .eq('tenant_id', tenant.tenantId)
    .maybeSingle();

  if (findErr) {
    return NextResponse.json({ error: findErr.message }, { status: 500, headers: NO_STORE_HEADERS });
  }
  if (!mediator) {
    return NextResponse.json({ error: 'Mediator not found' }, { status: 404, headers: NO_STORE_HEADERS });
  }

  if (action === 'resend' && mediator.portal_session_hash) {
    return NextResponse.json(
      {
        error:
          'This portal is already activated on a device. Use "Reset Device" to revoke it and send a new activation code.',
        code: 'ALREADY_ACTIVATED',
      },
      { status: 409, headers: NO_STORE_HEADERS }
    );
  }

  const activation = issueActivationCode();
  const nowIso = new Date().toISOString();

  const updates: Record<string, unknown> = {
    activation_code_hash: activation.hash,
    activation_code_salt: activation.salt,
    activation_code_expires_at: activation.expiresAtIso,
    activation_attempts: 0,
    activation_locked_until: null,
    updated_at: nowIso,
  };

  if (action === 'reset_device' || action === 'regenerate') {
    updates.portal_session_hash = null;
    updates.portal_activated_at = null;
  }

  if (action === 'regenerate') {
    let nextToken = generatePortalToken(24);
    while (nextToken === mediator.qr_token || nextToken === mediator.portal_token) {
      nextToken = generatePortalToken(24);
    }
    updates.portal_token = nextToken;
  }

  let updateQuery = admin
    .from('mediators')
    .update(updates)
    .eq('id', mediator.id)
    .eq('tenant_id', tenant.tenantId);
  if (action === 'resend') {
    // Guard against a concurrent activation between the read and this write
    updateQuery = updateQuery.is('portal_session_hash', null);
  }

  const { data: updated, error: updateErr } = await updateQuery
    .select('portal_token')
    .maybeSingle();

  if (!updateErr && !updated && action === 'resend') {
    return NextResponse.json(
      {
        error: 'This portal was just activated. Use "Reset Device" if you need to revoke it.',
        code: 'ALREADY_ACTIVATED',
      },
      { status: 409, headers: NO_STORE_HEADERS }
    );
  }

  if (updateErr || !updated) {
    return NextResponse.json(
      { error: updateErr?.message || 'Failed to update portal access' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  const activePortalToken = updated.portal_token as string;
  const portalUrl = buildMediatorPortalUrl(activePortalToken);

  // Fail-open WhatsApp delivery through the tenant's existing Evolution instance (single send, no polling)
  let whatsappSent = false;
  let whatsappWarning: string | null = null;

  try {
    const { data: waInstance } = await admin
      .from('tenant_whatsapp_instances')
      .select('instance_name, status')
      .eq('tenant_id', tenant.tenantId)
      .maybeSingle();

    if (waInstance?.instance_name && waInstance.status === 'connected') {
      const message =
        action === 'resend'
          ? buildMediatorWelcomeMessage(mediator.name, portalUrl, activation.displayCode)
          : buildMediatorResetMessage(
              mediator.name,
              portalUrl,
              activation.displayCode,
              action === 'regenerate'
            );

      await sendWhatsAppText(waInstance.instance_name, mediator.phone_number, message);
      whatsappSent = true;
    } else {
      whatsappWarning = 'WhatsApp is not connected. Connect WhatsApp and use "Send New Code" to deliver a code.';
    }
  } catch (err: any) {
    if (isTerminalDisconnectError(err)) {
      await admin
        .from('tenant_whatsapp_instances')
        .update({ status: 'disconnected', updated_at: new Date().toISOString() })
        .eq('tenant_id', tenant.tenantId);
    }
    console.warn('[mediators/portal-token] WhatsApp send failed:', err?.message || err);
    whatsappWarning = 'Could not deliver the WhatsApp message right now. Try "Send New Code" again shortly.';
  }

  return NextResponse.json(
    {
      success: true,
      action,
      portal_token: activePortalToken,
      portal_url: portalUrl,
      portal_activated: false,
      whatsapp_sent: whatsappSent,
      whatsapp_warning: whatsappWarning,
    },
    { headers: NO_STORE_HEADERS }
  );
}
