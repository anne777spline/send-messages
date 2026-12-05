import { NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabaseServer';
import { isValidPortalToken, buildMediatorQrUrl } from '@/lib/qr';
import { maskPhoneNumber } from '@/lib/phone';

export const dynamic = 'force-dynamic';

const PRIVATE_PORTAL_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};

export async function GET(
  _request: Request,
  context: { params: Promise<{ portalToken: string }> }
) {
  const { portalToken } = await context.params;

  if (!isValidPortalToken(portalToken)) {
    return NextResponse.json(
      { error: 'Invalid portal link.' },
      { status: 404, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  const admin = createServerSupabase();

  const { data: mediator, error: medErr } = await admin
    .from('mediators')
    .select('id, tenant_id, name, building_label, qr_token, status, created_at')
    .eq('portal_token', portalToken)
    .maybeSingle();

  if (medErr) {
    console.error('[portal/[portalToken]] DB error:', medErr.message);
    return NextResponse.json(
      { error: 'Unable to load portal right now.' },
      { status: 503, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (!mediator) {
    return NextResponse.json(
      { error: 'Portal link not found or has been revoked.' },
      { status: 404, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  const [{ data: settings }, { data: scans }, { data: referrals }] = await Promise.all([
    admin
      .from('tenant_referral_settings')
      .select('referral_mode, is_active')
      .eq('tenant_id', mediator.tenant_id)
      .maybeSingle(),
    admin
      .from('qr_scans')
      .select('id, status')
      .eq('tenant_id', mediator.tenant_id)
      .eq('mediator_id', mediator.id),
    admin
      .from('referrals')
      .select('id, channel, customer_phone_number, joined_at, status')
      .eq('tenant_id', mediator.tenant_id)
      .eq('mediator_id', mediator.id)
      .order('joined_at', { ascending: false })
      .limit(200),
  ]);

  const validScans = (scans || []).filter((s) => s.status !== 'INACTIVE_MEDIATOR').length;
  const refList = referrals || [];
  const confirmedCount = refList.length;
  const dealsClosedCount = refList.filter(
    (r) => r.status === 'DEAL_CLOSED' || r.status === 'COMMISSION_PAID'
  ).length;
  const paidCount = refList.filter((r) => r.status === 'COMMISSION_PAID').length;

  // Customer phone numbers are strictly masked server-side to protect broker client privacy
  const maskedReferrals = refList.map((r) => ({
    id: r.id,
    channel: r.channel || 'GROUP',
    customer_phone_masked: maskPhoneNumber(r.customer_phone_number),
    joined_at: r.joined_at,
    status: r.status,
  }));

  return NextResponse.json(
    {
      success: true,
      mediator: {
        name: mediator.name,
        building_label: mediator.building_label,
        status: mediator.status,
        qr_url: buildMediatorQrUrl(mediator.qr_token),
      },
      referral_mode: settings?.referral_mode === 'DIRECT_CHAT' ? 'DIRECT_CHAT' : 'GROUP',
      tracking_active: mediator.status === 'ACTIVE' && settings?.is_active !== false,
      stats: {
        total_scans: validScans,
        confirmed_referrals: confirmedCount,
        deals_closed: dealsClosedCount,
        commissions_paid: paidCount,
      },
      referrals: maskedReferrals,
    },
    { headers: PRIVATE_PORTAL_HEADERS }
  );
}
