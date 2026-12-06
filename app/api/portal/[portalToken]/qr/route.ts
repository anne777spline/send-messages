import { NextResponse } from 'next/server';
import { generateMediatorQrPngBuffer } from '@/lib/qr';
import {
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
      { error: 'Portal not found.', code: 'NOT_FOUND' },
      { status: 404, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (auth.state === 'ACTIVATION_REQUIRED') {
    return NextResponse.json(
      { error: 'Activation required.', code: 'ACTIVATION_REQUIRED' },
      { status: 401, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (auth.state === 'ALREADY_ACTIVATED') {
    return NextResponse.json(
      { error: 'Portal already activated on another browser.', code: 'ALREADY_ACTIVATED' },
      { status: 403, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  if (auth.state !== 'AUTHORIZED') {
    return NextResponse.json(
      { error: 'Unable to load QR right now.', code: 'SERVER_ERROR' },
      { status: 503, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  const pngBuffer = await generateMediatorQrPngBuffer(auth.mediator.qr_token);
  return new NextResponse(new Uint8Array(pngBuffer), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      ...PRIVATE_PORTAL_HEADERS,
    },
  });
}
