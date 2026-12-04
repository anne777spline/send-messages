import { NextResponse } from 'next/server';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { createServerSupabase } from '@/lib/supabaseServer';
import { generateMediatorQrPngBuffer, generateMediatorQrSvg } from '@/lib/qr';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: 'Invalid mediator ID' }, { status: 400 });
  }

  const admin = createServerSupabase();
  const { data: mediator, error } = await admin
    .from('mediators')
    .select('id, name, qr_token')
    .eq('id', id)
    .eq('tenant_id', tenant.tenantId)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!mediator) {
    return NextResponse.json({ error: 'Mediator not found' }, { status: 404 });
  }

  const { searchParams } = new URL(request.url);
  const format = (searchParams.get('format') || 'png').toLowerCase();
  const download = searchParams.get('download') === '1';
  const safeFileSlug = mediator.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'mediator';

  if (format === 'svg') {
    const svg = await generateMediatorQrSvg(mediator.qr_token);
    return new NextResponse(svg, {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'private, max-age=3600',
        ...(download
          ? { 'Content-Disposition': `attachment; filename="qr-${safeFileSlug}.svg"` }
          : {}),
      },
    });
  }

  const pngBuffer = await generateMediatorQrPngBuffer(mediator.qr_token);
  return new NextResponse(new Uint8Array(pngBuffer), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'private, max-age=3600',
      ...(download
        ? { 'Content-Disposition': `attachment; filename="qr-${safeFileSlug}.png"` }
        : {}),
    },
  });
}
