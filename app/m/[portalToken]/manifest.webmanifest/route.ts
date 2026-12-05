import { NextResponse } from 'next/server';
import { isValidPortalToken } from '@/lib/qr';

export const dynamic = 'force-dynamic';

const PRIVATE_MANIFEST_HEADERS = {
  'Content-Type': 'application/manifest+json; charset=utf-8',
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
    return NextResponse.json({ error: 'Invalid portal token' }, { status: 404 });
  }

  const manifest = {
    name: 'Broker Assistant',
    short_name: 'Broker Assistant',
    start_url: `/m/${portalToken}`,
    scope: `/m/${portalToken}`,
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#181818',
    icons: [
      {
        src: '/pwa/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any maskable',
      },
      {
        src: '/pwa/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any maskable',
      },
    ],
  };

  return new NextResponse(JSON.stringify(manifest), {
    status: 200,
    headers: PRIVATE_MANIFEST_HEADERS,
  });
}
