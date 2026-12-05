import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabaseServer';
import { generateDirectChatRefCode, isValidQrToken } from '@/lib/qr';
import { extractWhatsAppInviteCode } from '@/lib/evolutionApi';
import { isValidE164 } from '@/lib/phone';

export const dynamic = 'force-dynamic';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOT_OR_PREVIEW_UA_REGEX =
  /\b(WhatsApp|TelegramBot|facebookexternalhit|Facebot|Twitterbot|Slackbot|LinkedInBot|Discordbot|Googlebot|bingbot|Applebot|Pinterestbot|DuckDuckBot|YandexBot)\b/i;

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, no-cache, must-revalidate',
  Pragma: 'no-cache',
};

function getScanCookieName(token: string): string {
  const hash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 8);
  return `st_qrs_${hash}`;
}

function isPrefetchOrBotRequest(request: NextRequest): boolean {
  const prefetchHeaders = [
    request.headers.get('purpose'),
    request.headers.get('sec-purpose'),
    request.headers.get('x-purpose'),
    request.headers.get('x-moz'),
  ];

  for (const val of prefetchHeaders) {
    if (val && /\b(prefetch|preview)\b/i.test(val)) {
      return true;
    }
  }

  const ua = request.headers.get('user-agent') || '';
  if (ua && BOT_OR_PREVIEW_UA_REGEX.test(ua)) {
    return true;
  }

  return false;
}

function buildDirectChatUrl(
  brokerPhoneE164: string,
  welcomeText: string,
  refCode?: string | null
): string {
  const digits = brokerPhoneE164.replace(/\D/g, '');
  const baseText = (welcomeText || 'Hi, I am interested in properties').trim();
  const fullText = refCode ? `${baseText} [Ref: ${refCode}]` : baseText;
  return `https://wa.me/${digits}?text=${encodeURIComponent(fullText)}`;
}

function redirectNoStore(destinationUrl: string): NextResponse {
  const res = NextResponse.redirect(destinationUrl, { status: 302 });
  res.headers.set('Cache-Control', NO_STORE_HEADERS['Cache-Control']);
  res.headers.set('Pragma', NO_STORE_HEADERS.Pragma);
  return res;
}

/**
 * HEAD requests must never create QR scan events.
 */
export async function HEAD(
  _request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  const { token } = await context.params;
  if (!isValidQrToken(token)) {
    return new NextResponse(null, { status: 404, headers: NO_STORE_HEADERS });
  }
  return new NextResponse(null, { status: 204, headers: NO_STORE_HEADERS });
}

/**
 * Public zero-UI QR scan tracking and immediate HTTP 302 redirect to either:
 * - GROUP mode: broker's WhatsApp group invite URL (existing behavior preserved).
 * - DIRECT_CHAT mode: 1:1 WhatsApp chat with broker including a cryptographically
 *   unique >= 8-char referral code ([Ref: XXXXXXXX]).
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  const { token } = await context.params;

  if (!isValidQrToken(token)) {
    return NextResponse.json(
      { error: 'Invalid QR code link.' },
      { status: 404, headers: NO_STORE_HEADERS }
    );
  }

  const admin = createServerSupabase();

  // 1. Resolve mediator by permanent qr_token
  const { data: mediator, error: mediatorError } = await admin
    .from('mediators')
    .select('id, tenant_id, status')
    .eq('qr_token', token)
    .maybeSingle();

  if (mediatorError) {
    console.error('[qr/[token]] Failed to look up mediator:', mediatorError.message);
    return NextResponse.json(
      { error: 'Unable to process QR link right now.' },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  if (!mediator) {
    return NextResponse.json(
      { error: 'QR code not found.' },
      { status: 404, headers: NO_STORE_HEADERS }
    );
  }

  // 2. Resolve tenant referral configuration (supports GROUP & DIRECT_CHAT)
  const { data: settings, error: settingsError } = await admin
    .from('tenant_referral_settings')
    .select(
      'referral_mode, whatsapp_group_invite_url, broker_whatsapp_number, direct_chat_welcome_text, correlation_window_seconds, is_active'
    )
    .eq('tenant_id', mediator.tenant_id)
    .maybeSingle();

  if (settingsError) {
    console.error('[qr/[token]] Failed to look up referral settings:', settingsError.message);
    return NextResponse.json(
      { error: 'Unable to process QR link right now.' },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  const referralMode: 'GROUP' | 'DIRECT_CHAT' =
    settings?.referral_mode === 'DIRECT_CHAT' ? 'DIRECT_CHAT' : 'GROUP';

  const inviteUrl = settings?.whatsapp_group_invite_url?.trim() || '';
  const brokerPhone = settings?.broker_whatsapp_number?.trim() || '';
  const welcomeText =
    settings?.direct_chat_welcome_text?.trim() || 'Hi, I am interested in properties';

  if (referralMode === 'GROUP') {
    if (!inviteUrl || !extractWhatsAppInviteCode(inviteUrl)) {
      return NextResponse.json(
        { error: 'Destination WhatsApp group is not configured.' },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
  } else {
    if (!isValidE164(brokerPhone)) {
      return NextResponse.json(
        { error: 'Destination broker WhatsApp number is not configured.' },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
  }

  // 3. Skip scan recording for automated prefetches and link-preview bots, still redirect cleanly
  if (isPrefetchOrBotRequest(request)) {
    const dest =
      referralMode === 'DIRECT_CHAT'
        ? buildDirectChatUrl(brokerPhone, welcomeText, null)
        : inviteUrl;
    return redirectNoStore(dest);
  }

  // 4. 12-second per-browser cookie idempotency guard (never deduplicates by IP or User-Agent)
  const cookieName = getScanCookieName(token);
  const existingCookieScanId = request.cookies.get(cookieName)?.value;

  if (existingCookieScanId && UUID_REGEX.test(existingCookieScanId)) {
    const { data: existingScan } = await admin
      .from('qr_scans')
      .select('id, ref_code, channel')
      .eq('id', existingCookieScanId)
      .eq('mediator_id', mediator.id)
      .eq('tenant_id', mediator.tenant_id)
      .maybeSingle();

    if (existingScan) {
      const dest =
        referralMode === 'DIRECT_CHAT'
          ? buildDirectChatUrl(brokerPhone, welcomeText, existingScan.ref_code)
          : inviteUrl;
      return redirectNoStore(dest);
    }
  }

  // 5. Record scan event BEFORE issuing the HTTP 302 redirect
  const now = new Date();
  const isActiveAttribution = mediator.status === 'ACTIVE' && settings?.is_active !== false;
  const windowSeconds = Math.min(
    Math.max(Number(settings?.correlation_window_seconds ?? 300), 30),
    3600
  );
  const scanStatus = isActiveAttribution ? 'PENDING' : 'INACTIVE_MEDIATOR';
  const expiresAt = isActiveAttribution
    ? new Date(now.getTime() + windowSeconds * 1000).toISOString()
    : now.toISOString();
  const userAgent = request.headers.get('user-agent')?.slice(0, 512) || null;

  let insertedScan: { id: string; ref_code: string | null } | null = null;
  let lastInsertError: any = null;

  // Retry loop guarantees ref_code uniqueness among active pending scans in the tenant
  const maxAttempts = referralMode === 'DIRECT_CHAT' && isActiveAttribution ? 5 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const refCode =
      referralMode === 'DIRECT_CHAT' && isActiveAttribution
        ? generateDirectChatRefCode(8)
        : null;

    const { data, error } = await admin
      .from('qr_scans')
      .insert({
        tenant_id: mediator.tenant_id,
        mediator_id: mediator.id,
        channel: referralMode,
        ref_code: refCode,
        scanned_at: now.toISOString(),
        expires_at: expiresAt,
        status: scanStatus,
        user_agent: userAgent,
      })
      .select('id, ref_code')
      .single();

    if (!error && data) {
      insertedScan = data;
      lastInsertError = null;
      break;
    }

    lastInsertError = error;
    // Retry only on unique constraint violation for ref_code
    if (error?.code !== '23505') {
      break;
    }
  }

  if (lastInsertError || !insertedScan) {
    console.error('[qr/[token]] Failed to record QR scan:', lastInsertError?.message);
    return NextResponse.json(
      { error: 'Unable to register QR scan.' },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  // 6. Immediate HTTP 302 redirect with 12-second ephemeral browser cookie
  const destinationUrl =
    referralMode === 'DIRECT_CHAT'
      ? buildDirectChatUrl(brokerPhone, welcomeText, insertedScan.ref_code)
      : inviteUrl;

  const response = redirectNoStore(destinationUrl);
  response.cookies.set(cookieName, insertedScan.id, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/qr',
    maxAge: 12,
  });

  return response;
}
