import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { createServerSupabase } from '@/lib/supabaseServer';
import {
  configureInstanceReferralWebhook,
  extractWhatsAppInviteCode,
  fetchGroupInviteInfo,
  WebhookSyncResult,
} from '@/lib/evolutionApi';

const settingsSchema = z.object({
  whatsapp_group_invite_url: z.string().trim().min(10, 'WhatsApp group invite URL is required'),
  whatsapp_group_jid: z.string().trim().optional().nullable(),
  whatsapp_group_name: z.string().trim().max(255).optional().nullable(),
  correlation_window_seconds: z.coerce.number().int().min(30).max(3600).default(300),
  is_active: z.boolean().default(true),
});

export async function GET() {
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const admin = createServerSupabase();

  const [{ data: settings, error: settingsErr }, { data: waInstance }] = await Promise.all([
    admin
      .from('tenant_referral_settings')
      .select(
        'tenant_id, whatsapp_group_invite_url, whatsapp_group_jid, whatsapp_group_name, correlation_window_seconds, is_active, updated_at'
      )
      .eq('tenant_id', tenant.tenantId)
      .maybeSingle(),
    admin
      .from('tenant_whatsapp_instances')
      .select('instance_name, status, connected_at, last_checked_at')
      .eq('tenant_id', tenant.tenantId)
      .maybeSingle(),
  ]);

  if (settingsErr) {
    return NextResponse.json({ error: settingsErr.message }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    settings: settings || null,
    whatsapp: waInstance || { instance_name: tenant.tenantSlug, status: 'not_created' },
    webhookEnvConfigured: Boolean(
      process.env.N8N_GROUP_JOIN_WEBHOOK_URL?.trim() && process.env.N8N_WEBHOOK_SECRET?.trim()
    ),
  });
}

export async function PUT(request: Request) {
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = settingsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid settings payload' },
      { status: 400 }
    );
  }

  const {
    whatsapp_group_invite_url,
    whatsapp_group_jid,
    whatsapp_group_name,
    correlation_window_seconds,
    is_active,
  } = parsed.data;

  if (!extractWhatsAppInviteCode(whatsapp_group_invite_url)) {
    return NextResponse.json(
      { error: 'Please provide a valid WhatsApp group invite link (https://chat.whatsapp.com/...)' },
      { status: 400 }
    );
  }

  let resolvedJid = whatsapp_group_jid?.trim() || null;
  let resolvedName = whatsapp_group_name?.trim() || null;
  let groupLookupWarning: string | null = null;

  if (resolvedJid && !resolvedJid.endsWith('@g.us')) {
    return NextResponse.json(
      { error: 'WhatsApp Group JID must end with @g.us (e.g. 120363...@g.us)' },
      { status: 400 }
    );
  }

  const admin = createServerSupabase();
  const { data: waInstance } = await admin
    .from('tenant_whatsapp_instances')
    .select('instance_name, status')
    .eq('tenant_id', tenant.tenantId)
    .maybeSingle();

  const instanceName = waInstance?.instance_name || tenant.tenantSlug;

  // Auto-resolve Group JID and name via Evolution API when connected and JID not manually supplied
  if (!resolvedJid && waInstance?.status === 'connected') {
    try {
      const info = await fetchGroupInviteInfo(instanceName, whatsapp_group_invite_url);
      resolvedJid = info.id;
      if (!resolvedName && info.subject) {
        resolvedName = info.subject;
      }
    } catch (err: any) {
      groupLookupWarning =
        'Saved invite link, but could not auto-resolve the WhatsApp Group JID while the session was idle. You can enter the @g.us Group JID manually or reconnect WhatsApp.';
      console.warn('[referrals/settings] Group invite lookup failed:', err?.message || err);
    }
  } else if (!resolvedJid) {
    groupLookupWarning =
      'Saved invite link. Connect WhatsApp (or enter the @g.us Group JID manually) so group joins can be attributed.';
  }

  const { data: saved, error: upsertError } = await admin
    .from('tenant_referral_settings')
    .upsert(
      {
        tenant_id: tenant.tenantId,
        whatsapp_group_invite_url,
        whatsapp_group_jid: resolvedJid,
        whatsapp_group_name: resolvedName,
        correlation_window_seconds,
        is_active,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'tenant_id' }
    )
    .select(
      'tenant_id, whatsapp_group_invite_url, whatsapp_group_jid, whatsapp_group_name, correlation_window_seconds, is_active, updated_at'
    )
    .single();

  if (upsertError) {
    return NextResponse.json({ error: upsertError.message }, { status: 500 });
  }

  // Non-blocking, fail-open Evolution webhook sync
  let webhookSync: WebhookSyncResult | { configured: false; reason: 'sync_error' } = {
    configured: false,
    reason: 'missing_env',
  };
  if (waInstance?.instance_name) {
    try {
      webhookSync = await configureInstanceReferralWebhook(waInstance.instance_name);
    } catch (err) {
      console.warn('[referrals/settings] Non-blocking webhook sync failed:', err);
      webhookSync = { configured: false, reason: 'sync_error' };
    }
  }

  return NextResponse.json({
    success: true,
    settings: saved,
    webhookSync,
    warning: groupLookupWarning,
  });
}
