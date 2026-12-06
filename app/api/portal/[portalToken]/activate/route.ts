import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabaseServer';
import { isValidPortalToken } from '@/lib/qr';
import {
  checkActivationRateLimit,
  generatePortalSessionCredential,
  getPortalCookieOptions,
  getPortalSessionCookieName,
  normalizeActivationCodeInput,
  PRIVATE_PORTAL_HEADERS,
  verifyActivationCodeScrypt,
} from '@/lib/portalAuth';

export const dynamic = 'force-dynamic';

function getClientIp(request: NextRequest): string {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return request.headers.get('x-real-ip')?.trim() || 'unknown';
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ portalToken: string }> }
) {
  const { portalToken } = await context.params;

  if (!isValidPortalToken(portalToken)) {
    return NextResponse.json(
      { error: 'Invalid portal link.', code: 'NOT_FOUND' },
      { status: 404, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  const clientIp = getClientIp(request);
  if (!checkActivationRateLimit(clientIp, portalToken)) {
    return NextResponse.json(
      {
        error: 'Too many activation attempts. Please wait a few minutes before trying again.',
        code: 'RATE_LIMITED',
      },
      { status: 429, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid request body.', code: 'BAD_REQUEST' },
      { status: 400, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  const normalizedInput = normalizeActivationCodeInput(body?.code);
  if (normalizedInput.length !== 8) {
    return NextResponse.json(
      {
        error: 'Please enter the 8-character activation code sent to your WhatsApp.',
        code: 'INVALID_FORMAT',
      },
      { status: 400, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  const admin = createServerSupabase();
  const { data: mediator, error: findErr } = await admin
    .from('mediators')
    .select(
      'id, portal_session_hash, activation_code_hash, activation_code_salt, activation_code_expires_at, activation_locked_until'
    )
    .eq('portal_token', portalToken)
    .maybeSingle();

  if (findErr) {
    console.error('[portal/activate] DB lookup error:', findErr.message);
    return NextResponse.json(
      { error: 'Unable to verify activation right now.', code: 'SERVER_ERROR' },
      { status: 503, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (!mediator) {
    return NextResponse.json(
      { error: 'Portal link not found or has been revoked.', code: 'NOT_FOUND' },
      { status: 404, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (mediator.portal_session_hash) {
    return NextResponse.json(
      {
        error:
          'This portal is already activated on another browser or device. Contact your broker if you changed your phone.',
        code: 'ALREADY_ACTIVATED',
      },
      { status: 403, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (
    mediator.activation_locked_until &&
    new Date(mediator.activation_locked_until).getTime() > Date.now()
  ) {
    return NextResponse.json(
      {
        error:
          'Too many failed attempts. Please wait 15 minutes or ask your broker to send a new activation code.',
        code: 'LOCKED',
      },
      { status: 429, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (
    !mediator.activation_code_hash ||
    !mediator.activation_code_salt ||
    !mediator.activation_code_expires_at ||
    new Date(mediator.activation_code_expires_at).getTime() <= Date.now()
  ) {
    return NextResponse.json(
      {
        error:
          'This activation code has expired or is no longer active. Please ask your broker to send a new code.',
        code: 'CODE_EXPIRED',
      },
      { status: 410, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  // Perform scrypt verification in Node.js (Adjustment 1)
  const isCodeValid = verifyActivationCodeScrypt(
    normalizedInput,
    mediator.activation_code_salt,
    mediator.activation_code_hash
  );
  const credential = isCodeValid ? generatePortalSessionCredential() : null;

  // Atomically enforce hash-unchanged, non-expired, non-activated, attempt counter, and single-use consumption
  const { data: rpcRes, error: rpcErr } = await admin.rpc(
    'finalize_mediator_portal_activation',
    {
      p_mediator_id: mediator.id,
      p_expected_code_hash: mediator.activation_code_hash,
      p_is_valid: isCodeValid,
      p_new_session_hash: credential?.sessionHash ?? null,
    }
  );

  if (rpcErr) {
    console.error('[portal/activate] RPC error:', rpcErr.message);
    return NextResponse.json(
      { error: 'Unable to complete activation right now.', code: 'SERVER_ERROR' },
      { status: 503, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  const outcome = String((rpcRes as any)?.outcome || '');

  if (outcome === 'ACTIVATED' && credential) {
    const response = NextResponse.json(
      { success: true, code: 'ACTIVATED' },
      { status: 200, headers: PRIVATE_PORTAL_HEADERS }
    );
    response.cookies.set(
      getPortalSessionCookieName(portalToken),
      credential.cookieValue,
      getPortalCookieOptions()
    );
    return response;
  }

  if (outcome === 'ALREADY_ACTIVATED') {
    return NextResponse.json(
      {
        error:
          'This portal is already activated on another browser or device. Contact your broker if you changed your phone.',
        code: 'ALREADY_ACTIVATED',
      },
      { status: 403, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (outcome === 'LOCKED' || outcome === 'LOCKED_MAX_ATTEMPTS') {
    return NextResponse.json(
      {
        error:
          'Maximum failed attempts reached. Your code has been invalidated — please ask your broker to send a new activation code.',
        code: 'LOCKED',
      },
      { status: 429, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (outcome === 'CODE_EXPIRED' || outcome === 'CODE_CHANGED_OR_MISSING') {
    return NextResponse.json(
      {
        error:
          'This activation code has expired or was replaced by a newer code. Please check your latest WhatsApp message or contact your broker.',
        code: 'CODE_EXPIRED',
      },
      { status: 410, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  const remaining = Number((rpcRes as any)?.remaining_attempts ?? 0);
  return NextResponse.json(
    {
      error:
        remaining > 0
          ? `Invalid activation code (${remaining} attempt${remaining === 1 ? '' : 's'} remaining).`
          : 'Invalid activation code.',
      code: 'INVALID_CODE',
    },
    { status: 401, headers: PRIVATE_PORTAL_HEADERS }
  );
}
