import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { createServerSupabase } from '@/lib/supabaseServer';
import { normalizePhoneE164 } from '@/lib/phone';
import {
  buildMediatorPortalUrl,
  buildMediatorQrUrl,
  buildMediatorWelcomeMessage,
  generatePortalToken,
  generateQrToken,
} from '@/lib/qr';
import { isTerminalDisconnectError, sendWhatsAppText } from '@/lib/evolutionApi';
import { issueActivationCode } from '@/lib/portalAuth';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
};

const createMediatorSchema = z.object({
  name: z.string().trim().min(2, 'Mediator name must be at least 2 characters').max(120),
  phone_number: z.string().trim().min(6, 'Phone number is required').max(30),
  building_label: z.string().trim().max(255).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export async function GET(request: Request) {
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) {
      return NextResponse.json({ error: e.message }, { status: e.status, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE_HEADERS });
  }

  const { searchParams } = new URL(request.url);
  const search = searchParams.get('search')?.trim().toLowerCase() || '';
  const statusFilter = searchParams.get('status')?.trim().toUpperCase() || '';

  const admin = createServerSupabase();

  let query = admin
    .from('mediators')
    .select('id, name, phone_number, building_label, notes, qr_token, portal_token, status, created_at, updated_at, portal_session_hash, portal_activated_at')
    .eq('tenant_id', tenant.tenantId)
    .order('created_at', { ascending: false });

  if (statusFilter === 'ACTIVE' || statusFilter === 'INACTIVE') {
    query = query.eq('status', statusFilter);
  }

  const { data: mediators, error } = await query;
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500, headers: NO_STORE_HEADERS });
  }

  const list = mediators || [];
  if (list.length === 0) {
    return NextResponse.json({ success: true, mediators: [] }, { headers: NO_STORE_HEADERS });
  }

  const [{ data: scans }, { data: referrals }] = await Promise.all([
    admin
      .from('qr_scans')
      .select('mediator_id, status')
      .eq('tenant_id', tenant.tenantId),
    admin
      .from('referrals')
      .select('mediator_id, joined_at, status')
      .eq('tenant_id', tenant.tenantId),
  ]);

  const statsMap = new Map<
    string,
    {
      total_scans: number;
      inactive_scans: number;
      confirmed_referrals: number;
      paid_commissions: number;
      last_referral_at: string | null;
    }
  >();

  for (const m of list) {
    statsMap.set(m.id, {
      total_scans: 0,
      inactive_scans: 0,
      confirmed_referrals: 0,
      paid_commissions: 0,
      last_referral_at: null,
    });
  }

  for (const s of scans || []) {
    const st = statsMap.get(s.mediator_id);
    if (!st) continue;
    if (s.status === 'INACTIVE_MEDIATOR') {
      st.inactive_scans += 1;
    } else {
      st.total_scans += 1;
    }
  }

  for (const r of referrals || []) {
    const st = statsMap.get(r.mediator_id);
    if (!st) continue;
    st.confirmed_referrals += 1;
    if (r.status === 'COMMISSION_PAID') st.paid_commissions += 1;
    if (!st.last_referral_at || r.joined_at > st.last_referral_at) {
      st.last_referral_at = r.joined_at;
    }
  }

  const enriched = list
    .map((m) => {
      const st = statsMap.get(m.id)!;
      const conversionRate =
        st.total_scans > 0 ? Number(((st.confirmed_referrals / st.total_scans) * 100).toFixed(1)) : 0;
      // Never expose the session hash to the client
      const { portal_session_hash, ...safe } = m as typeof m & { portal_session_hash?: string | null };
      return {
        ...safe,
        portal_activated: Boolean(portal_session_hash),
        qr_url: buildMediatorQrUrl(m.qr_token),
        portal_url: m.portal_token ? buildMediatorPortalUrl(m.portal_token) : null,
        ...st,
        conversion_rate: conversionRate,
      };
    })
    .filter((m) => {
      if (!search) return true;
      return (
        m.name.toLowerCase().includes(search) ||
        m.phone_number.toLowerCase().includes(search) ||
        (m.building_label || '').toLowerCase().includes(search)
      );
    });

  return NextResponse.json({ success: true, mediators: enriched }, { headers: NO_STORE_HEADERS });
}

export async function POST(request: Request) {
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

  const parsed = createMediatorSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid mediator payload' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const normalizedPhone = normalizePhoneE164(parsed.data.phone_number, '971');
  if (!normalizedPhone) {
    return NextResponse.json(
      { error: 'Please enter a valid phone number (e.g. +971501234567 or 0501234567).' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const admin = createServerSupabase();
  const qrToken = generateQrToken(22);
  let portalToken = generatePortalToken(24);
  if (portalToken === qrToken) {
    portalToken = generatePortalToken(24);
  }

  const activation = issueActivationCode();

  const { data: created, error } = await admin
    .from('mediators')
    .insert({
      tenant_id: tenant.tenantId,
      name: parsed.data.name,
      phone_number: normalizedPhone,
      building_label: parsed.data.building_label || null,
      notes: parsed.data.notes || null,
      qr_token: qrToken,
      portal_token: portalToken,
      status: 'ACTIVE',
      activation_code_hash: activation.hash,
      activation_code_salt: activation.salt,
      activation_code_expires_at: activation.expiresAtIso,
      activation_attempts: 0,
    })
    .select('id, name, phone_number, building_label, notes, qr_token, portal_token, status, created_at, updated_at')
    .single();

  if (error) {
    if (error.code === '23505') {
      return NextResponse.json(
        { error: 'A mediator with this phone number is already registered.' },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500, headers: NO_STORE_HEADERS });
  }

  const portalUrl = buildMediatorPortalUrl(created.portal_token);

  // Fail-open welcome WhatsApp message via the tenant's own connected instance
  let welcomeMessageSent = false;
  let welcomeMessageWarning: string | null = null;

  try {
    const { data: waInstance } = await admin
      .from('tenant_whatsapp_instances')
      .select('instance_name, status')
      .eq('tenant_id', tenant.tenantId)
      .maybeSingle();

    if (waInstance?.instance_name && waInstance.status === 'connected') {
      await sendWhatsAppText(
        waInstance.instance_name,
        created.phone_number,
        buildMediatorWelcomeMessage(created.name, portalUrl, activation.displayCode)
      );
      welcomeMessageSent = true;
    } else {
      welcomeMessageWarning =
        'Mediator created, but WhatsApp is not connected. Use "Send New Code" on the mediator card once WhatsApp is connected.';
    }
  } catch (err: any) {
    if (isTerminalDisconnectError(err)) {
      await admin
        .from('tenant_whatsapp_instances')
        .update({ status: 'disconnected', updated_at: new Date().toISOString() })
        .eq('tenant_id', tenant.tenantId);
    }
    console.warn('[mediators] Non-blocking welcome WhatsApp failed:', err?.message || err);
    welcomeMessageWarning =
      'Mediator created, but the WhatsApp welcome message could not be delivered. Use "Send New Code" on the mediator card to retry.';
  }

  return NextResponse.json(
    {
      success: true,
      welcome_message_sent: welcomeMessageSent,
      welcome_message_warning: welcomeMessageWarning,
      mediator: {
        ...created,
        qr_url: buildMediatorQrUrl(created.qr_token),
        portal_url: portalUrl,
        portal_activated: false,
        portal_activated_at: null,
        total_scans: 0,
        inactive_scans: 0,
        confirmed_referrals: 0,
        paid_commissions: 0,
        conversion_rate: 0,
        last_referral_at: null,
      },
    },
    { status: 201, headers: NO_STORE_HEADERS }
  );
}
