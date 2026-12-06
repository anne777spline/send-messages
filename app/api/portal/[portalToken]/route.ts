import { NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabaseServer';
import { buildMediatorQrUrl } from '@/lib/qr';
import { maskPhoneNumber } from '@/lib/phone';
import {
  getPortalCookieOptions,
  getPortalSessionCookieName,
  PRIVATE_PORTAL_HEADERS,
  readCookieFromHeader,
  verifyMediatorPortalSession,
} from '@/lib/portalAuth';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ portalToken: string }> }
) {
  const { portalToken } = await context.params;
  const cookieName = getPortalSessionCookieName(portalToken);
  const cookieValue = readCookieFromHeader(request.headers.get('cookie'), cookieName);

  const auth = await verifyMediatorPortalSession(portalToken, cookieValue);

  if (auth.state === 'NOT_FOUND') {
    return NextResponse.json(
      { error: 'Portal link not found or has been revoked.', code: 'NOT_FOUND' },
      { status: 404, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (auth.state === 'ERROR') {
    return NextResponse.json(
      { error: 'Unable to load portal right now.', code: 'SERVER_ERROR' },
      { status: 503, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (auth.state === 'ACTIVATION_REQUIRED') {
    return NextResponse.json(
      { error: 'One-time activation code required.', code: 'ACTIVATION_REQUIRED' },
      { status: 401, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (auth.state === 'ALREADY_ACTIVATED') {
    return NextResponse.json(
      {
        error:
          'This portal is already activated on another browser or device. Contact your broker if you changed your phone.',
        code: 'ALREADY_ACTIVATED',
      },
      { status: 403, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  const { mediator } = auth;
  const admin = createServerSupabase();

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

  const maskedReferrals = refList.map((r) => ({
    id: r.id,
    channel: r.channel || 'GROUP',
    customer_phone_masked: maskPhoneNumber(r.customer_phone_number),
    joined_at: r.joined_at,
    status: r.status,
  }));

  const response = NextResponse.json(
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

  // Refresh HttpOnly cookie expiry without writing to the database
  if (cookieValue) {
    response.cookies.set(cookieName, cookieValue, getPortalCookieOptions());
  }

  return response;
}
