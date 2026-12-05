import { NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabaseServer';
import { generateMediatorQrPngBuffer, isValidPortalToken } from '@/lib/qr';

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
  const { data: mediator, error } = await admin
    .from('mediators')
    .select('qr_token')
    .eq('portal_token', portalToken)
    .maybeSingle();

  if (error || !mediator) {
    return NextResponse.json(
      { error: 'Portal not found.' },
      { status: 404, headers: PRIVATE_PORTAL_HEADERS }
    );
  }

  const pngBuffer = await generateMediatorQrPngBuffer(mediator.qr_token);
  return new NextResponse(new Uint8Array(pngBuffer), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      ...PRIVATE_PORTAL_HEADERS,
    },
  });
}
