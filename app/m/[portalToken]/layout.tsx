import type { Metadata } from 'next';
import React from 'react';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ portalToken: string }>;
}): Promise<Metadata> {
  const { portalToken } = await params;

  return {
    title: 'Broker Assistant — Mediator Portal',
    description: 'Private mediator QR code and referral tracker',
    robots: {
      index: false,
      follow: false,
      nocache: true,
      googleBot: {
        index: false,
        follow: false,
        noimageindex: true,
      },
    },
    manifest: `/m/${portalToken}/manifest.webmanifest`,
    appleWebApp: {
      capable: true,
      statusBarStyle: 'default',
      title: 'Broker Assistant',
    },
    icons: {
      apple: [{ url: '/pwa/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
    },
  };
}

export default function MediatorPortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
