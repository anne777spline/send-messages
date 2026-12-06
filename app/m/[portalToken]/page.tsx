import { cookies } from 'next/headers';
import MediatorPortalClient, { type PortalAuthState } from '@/components/portal/MediatorPortalClient';
import { getPortalSessionCookieName, verifyMediatorPortalSession } from '@/lib/portalAuth';
import { isValidPortalToken } from '@/lib/qr';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * Server-side session gate for the private mediator portal.
 * Only an auth state is passed to the client; private mediator data is fetched
 * afterwards from /api/portal/[portalToken], which re-validates the HttpOnly cookie.
 */
export default async function MediatorPortalPage({
  params,
}: {
  params: Promise<{ portalToken: string }>;
}) {
  const { portalToken } = await params;

  let initialAuthState: PortalAuthState = 'NOT_FOUND';

  if (isValidPortalToken(portalToken)) {
    const cookieStore = await cookies();
    const sessionValue = cookieStore.get(getPortalSessionCookieName(portalToken))?.value;
    const result = await verifyMediatorPortalSession(portalToken, sessionValue);

    if (result.state === 'ERROR') {
      // Transient DB issue: let the client retry through the protected API
      // (which returns no private data unless the cookie is valid).
      initialAuthState = sessionValue ? 'AUTHORIZED' : 'ACTIVATION_REQUIRED';
    } else {
      initialAuthState = result.state;
    }
  }

  return <MediatorPortalClient portalToken={portalToken} initialAuthState={initialAuthState} />;
}
