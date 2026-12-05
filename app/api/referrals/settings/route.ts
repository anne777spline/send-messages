import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { createServerSupabase } from '@/lib/supabaseServer';
import { normalizePhoneE164 } from '@/lib/phone';
import {
  configureInstanceReferralWebhook,
  extractWhatsAppInviteCode,
  fetchGroupInviteInfo,
  getConnectedInstancePhone,
  WebhookSyncResult,
} from '@/lib/evolutionApi';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
};

const settingsSchema = z.object({
  referral_mode: z.enum(['GROUP', 'DIRECT_CHAT']).default('GROUP'),
  whatsapp_group_invite_url: z.string().trim().optional().nullable(),
  whatsapp_group_jid: z.string().trim().optional().nullable(),
  whatsapp_group_name: z.string().trim().max(255).optional().nullable(),
  broker_whatsapp_number: z.string().trim().max(30).optional().nullable(),
  direct_chat_welcome_text: z
    .string()
    .trim()
    .max(240, 'Welcome message must be 240 characters or fewer')
    .optional()
    .nullable(),
  correlation_window_seconds: z.coerce.number().int().min(30).max(3600).default(300),
  is_active: z.boolean().default(true),
});

export async function GET() {
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) {
      return NextResponse.json({ error: e.message }, { status: e.status, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE_HEADERS });
  }

  const admin = createServerSupabase();

  const [{ data: settings, error: settingsErr }, { data: waInstance }] = await Promise.all([
    admin
      .from('tenant_referral_settings')
      .select(
        'tenant_id, referral_mode, whatsapp_group_invite_url, whatsapp_group_jid, whatsapp_group_name, broker_whatsapp_number, direct_chat_welcome_text, correlation_window_seconds, is_active, updated_at'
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
    return NextResponse.json({ error: settingsErr.message }, { status: 500, headers: NO_STORE_HEADERS });
  }

  let connectedWhatsappPhone: string | null = null;
  let liveConnected = waInstance?.status === 'connected';

  if (waInstance?.instance_name) {
    try {
      const live = await getConnectedInstancePhone(waInstance.instance_name);
      liveConnected = live.connected;
      connectedWhatsappPhone = live.phone;
    } catch {
      // Fail-open on GET so dashboard still renders when Evolution is momentarily unreachable
    }
  }

  return NextResponse.json(
    {
      success: true,
      settings: settings || null,
      whatsapp: {
        ...(waInstance || { instance_name: tenant.tenantSlug, status: 'not_created' }),
        live_connected: liveConnected,
        connected_phone: connectedWhatsappPhone,
      },
      webhookEnvConfigured: Boolean(
        process.env.N8N_GROUP_JOIN_WEBHOOK_URL?.trim() && process.env.N8N_WEBHOOK_SECRET?.trim()
      ),
    },
    { headers: NO_STORE_HEADERS }
  );
}

export async function PUT(request: Request) {
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) {
      return NextResponse.json({ error: e.message }, { status: e.status, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE_HEADERS });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const parsed = settingsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid settings payload' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const {
    referral_mode,
    whatsapp_group_invite_url,
    whatsapp_group_jid,
    whatsapp_group_name,
    broker_whatsapp_number,
    direct_chat_welcome_text,
    correlation_window_seconds,
    is_active,
  } = parsed.data;

  const admin = createServerSupabase();
  const [{ data: waInstance }, { data: existingSettings }] = await Promise.all([
    admin
      .from('tenant_whatsapp_instances')
      .select('instance_name, status')
      .eq('tenant_id', tenant.tenantId)
      .maybeSingle(),
    admin
      .from('tenant_referral_settings')
      .select('whatsapp_group_invite_url, whatsapp_group_jid, whatsapp_group_name, broker_whatsapp_number')
      .eq('tenant_id', tenant.tenantId)
      .maybeSingle(),
  ]);

  const instanceName = waInstance?.instance_name || tenant.tenantSlug;

  let resolvedInviteUrl: string | null =
    whatsapp_group_invite_url?.trim() || existingSettings?.whatsapp_group_invite_url || null;
  let resolvedJid: string | null =
    whatsapp_group_jid?.trim() || existingSettings?.whatsapp_group_jid || null;
  let resolvedName: string | null =
    whatsapp_group_name?.trim() || existingSettings?.whatsapp_group_name || null;
  let resolvedBrokerPhone: string | null = existingSettings?.broker_whatsapp_number || null;
  let groupLookupWarning: string | null = null;

  if (referral_mode === 'GROUP') {
    const cleanInvite = whatsapp_group_invite_url?.trim() || '';
    if (!cleanInvite || !extractWhatsAppInviteCode(cleanInvite)) {
      return NextResponse.json(
        { error: 'Please provide a valid WhatsApp group invite link (https://chat.whatsapp.com/...)' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    resolvedInviteUrl = cleanInvite;
    resolvedJid = whatsapp_group_jid?.trim() || null;
    resolvedName = whatsapp_group_name?.trim() || null;

    if (resolvedJid && !resolvedJid.endsWith('@g.us')) {
      return NextResponse.json(
        { error: 'WhatsApp Group JID must end with @g.us (e.g. 120363...@g.us)' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    // Auto-resolve Group JID and name via Evolution API when connected and JID not manually supplied
    if (!resolvedJid && waInstance?.status === 'connected') {
      try {
        const info = await fetchGroupInviteInfo(instanceName, cleanInvite);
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

    if (broker_whatsapp_number?.trim()) {
      const normalized = normalizePhoneE164(broker_whatsapp_number, '971');
      if (normalized) resolvedBrokerPhone = normalized;
    }
  } else {
    // STRICT VALIDATION FOR DIRECT_CHAT:
    // Do NOT allow DIRECT_CHAT activation unless WhatsApp is connected AND
    // broker_whatsapp_number matches the actual connected Evolution instance number.
    if (!waInstance?.instance_name) {
      return NextResponse.json(
        {
          error:
            'Connect your WhatsApp instance first before activating Direct Chat mode.',
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    let liveCheck: { connected: boolean; phone: string | null };
    try {
      liveCheck = await getConnectedInstancePhone(waInstance.instance_name);
    } catch {
      return NextResponse.json(
        {
          error:
            'Could not verify your connected WhatsApp instance right now. Please try again in a moment.',
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    if (!liveCheck.connected || !liveCheck.phone) {
      return NextResponse.json(
        {
          error:
            'Your WhatsApp instance must be connected (online) to activate Direct Chat mode so incoming referral messages can be attributed.',
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const inputPhone = broker_whatsapp_number?.trim()
      ? normalizePhoneE164(broker_whatsapp_number, '971')
      : liveCheck.phone;

    if (!inputPhone) {
      return NextResponse.json(
        { error: 'Please enter a valid E.164 WhatsApp number (e.g. +971501234567).' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (inputPhone !== liveCheck.phone) {
      return NextResponse.json(
        {
          error: `Direct Chat cannot be activated with ${inputPhone} because your connected WhatsApp instance is ${liveCheck.phone}. Both numbers must match so incoming messages are attributed correctly.`,
          connected_phone: liveCheck.phone,
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    resolvedBrokerPhone = liveCheck.phone;
  }

  const welcomeText =
    direct_chat_welcome_text?.trim() || 'Hi, I am interested in properties';

  const { data: saved, error: upsertError } = await admin
    .from('tenant_referral_settings')
    .upsert(
      {
        tenant_id: tenant.tenantId,
        referral_mode,
        whatsapp_group_invite_url: resolvedInviteUrl,
        whatsapp_group_jid: resolvedJid,
        whatsapp_group_name: resolvedName,
        broker_whatsapp_number: resolvedBrokerPhone,
        direct_chat_welcome_text: welcomeText,
        correlation_window_seconds,
        is_active,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'tenant_id' }
    )
    .select(
      'tenant_id, referral_mode, whatsapp_group_invite_url, whatsapp_group_jid, whatsapp_group_name, broker_whatsapp_number, direct_chat_welcome_text, correlation_window_seconds, is_active, updated_at'
    )
    .single();

  if (upsertError) {
    return NextResponse.json({ error: upsertError.message }, { status: 500, headers: NO_STORE_HEADERS });
  }

  // Non-blocking, fail-open Evolution webhook sync
  let webhookSync: WebhookSyncResult | { configured: false; reason: 'sync_error' } = {
    configured: false,
    reason: 'missing_env',
  };
  if (waInstance?.instance_name) {
    try {
      webhookSync = await configureInstanceReferralWebhook(waInstance.instance_name, {
        includeDirectChat: referral_mode === 'DIRECT_CHAT',
      });
    } catch (err) {
      console.warn('[referrals/settings] Non-blocking webhook sync failed:', err);
      webhookSync = { configured: false, reason: 'sync_error' };
    }
  }

  return NextResponse.json(
    {
      success: true,
      settings: saved,
      webhookSync,
      warning: groupLookupWarning,
    },
    { headers: NO_STORE_HEADERS }
  );
}
