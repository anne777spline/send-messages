'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import {
  QrCode,
  Users,
  RefreshCw,
  Share2,
  Sun,
  Moon,
  Check,
  Building2,
  ShieldAlert,
} from 'lucide-react';
import { InstallAppPrompt } from '@/components/pwa/InstallAppPrompt';

interface PortalReferral {
  id: string;
  channel: 'GROUP' | 'DIRECT_CHAT';
  customer_phone_masked: string;
  joined_at: string;
  status: 'CONFIRMED' | 'CONTACTED' | 'DEAL_CLOSED' | 'COMMISSION_PAID';
}

interface PortalData {
  mediator: {
    name: string;
    building_label: string | null;
    status: 'ACTIVE' | 'INACTIVE';
    qr_url: string;
  };
  referral_mode: 'GROUP' | 'DIRECT_CHAT';
  tracking_active: boolean;
  stats: {
    total_scans: number;
    confirmed_referrals: number;
    deals_closed: number;
    commissions_paid: number;
  };
  referrals: PortalReferral[];
}

const STATUS_LABELS: Record<PortalReferral['status'], string> = {
  CONFIRMED: 'Confirmed',
  CONTACTED: 'Contacted',
  DEAL_CLOSED: 'Deal Closed',
  COMMISSION_PAID: 'Paid',
};

function getStatusClasses(status: PortalReferral['status'], dark: boolean): string {
  switch (status) {
    case 'COMMISSION_PAID':
      return dark
        ? 'bg-[#89c900]/20 text-[#d8e454]'
        : 'bg-[#89c900]/15 text-[#4b7000]';
    case 'DEAL_CLOSED':
      return dark
        ? 'bg-emerald-500/20 text-emerald-300'
        : 'bg-emerald-50 text-emerald-700';
    case 'CONTACTED':
      return dark
        ? 'bg-blue-500/20 text-blue-300'
        : 'bg-blue-50 text-blue-700';
    default:
      return dark
        ? 'bg-white/[0.08] text-[#d4d4d4]'
        : 'bg-black/[0.05] text-[#52525b]';
  }
}

export default function MediatorPortalPage() {
  const params = useParams<{ portalToken: string }>();
  const portalToken = params?.portalToken || '';

  const [tab, setTab] = useState<'qr' | 'referrals'>('qr');
  const [darkMode, setDarkMode] = useState(false);
  const [data, setData] = useState<PortalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('mediator_portal_theme');
      if (saved === 'dark') setDarkMode(true);
    } catch {
      // ignore
    }
  }, []);

  const toggleTheme = () => {
    setDarkMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('mediator_portal_theme', next ? 'dark' : 'light');
      } catch {
        // ignore
      }
      return next;
    });
  };

  const fetchPortal = useCallback(
    async (isRefresh = false) => {
      if (!portalToken) return;
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        const res = await fetch(`/api/portal/${encodeURIComponent(portalToken)}`, {
          cache: 'no-store',
        });
        const json = await res.json();
        if (!res.ok) {
          setError(json.error || 'This portal link is invalid or has been revoked.');
          setData(null);
        } else {
          setData(json);
        }
      } catch {
        setError('Unable to connect. Please check your internet connection and retry.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [portalToken]
  );

  useEffect(() => {
    fetchPortal(false);
  }, [fetchPortal]);

  const handleShareQrLink = async () => {
    if (!data?.mediator?.qr_url) return;
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Broker Assistant Referral',
          text:
            data.referral_mode === 'DIRECT_CHAT'
              ? 'Tap this link to message the broker directly on WhatsApp:'
              : 'Tap this link to join our WhatsApp property group:',
          url: data.mediator.qr_url,
        });
        return;
      } catch {
        // user cancelled share sheet -> fallback to clipboard
      }
    }

    try {
      await navigator.clipboard.writeText(data.mediator.qr_url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  const bgClass = darkMode ? 'bg-[#181818] text-white' : 'bg-[#fafafd] text-[#1d1d1f]';
  const cardClass = darkMode
    ? 'bg-[#222222] border border-white/[0.08]'
    : 'bg-white border border-black/[0.06] shadow-[0_1px_2px_rgba(0,0,0,0.03)]';
  const mutedText = darkMode ? 'text-[#a3a3a3]' : 'text-[#52525b]';

  if (loading) {
    return (
      <div className={`min-h-screen flex items-center justify-center p-6 ${bgClass}`}>
        <div className="text-center space-y-3">
          <div className="w-8 h-8 rounded-full border-2 border-[#89c900] border-t-transparent animate-spin mx-auto" />
          <p className={`text-[14px] ${mutedText}`}>Loading your portal...</p>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className={`min-h-screen flex items-center justify-center p-6 ${bgClass}`}>
        <div className={`w-full max-w-sm rounded-2xl p-6 text-center space-y-4 ${cardClass}`}>
          <div className="w-12 h-12 rounded-2xl bg-red-500/10 text-red-500 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h1 className="text-[18px] font-semibold">Portal Unavailable</h1>
          <p className={`text-[14px] leading-relaxed ${mutedText}`}>
            {error || 'This link is no longer active. Please ask your broker for a fresh portal link.'}
          </p>
          <button
            type="button"
            onClick={() => fetchPortal(false)}
            className="h-10 px-4 rounded-xl text-[14px] font-semibold bg-[#89c900] text-[#111111] hover:bg-[#7bb500] transition-colors"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`min-h-screen pb-24 ${bgClass}`}>
      {/* Top App Bar */}
      <header
        className={`sticky top-0 z-20 backdrop-blur-md border-b ${
          darkMode
            ? 'bg-[#181818]/90 border-white/[0.08]'
            : 'bg-[#fafafd]/90 border-black/[0.06]'
        }`}
      >
        <div className="max-w-md mx-auto px-4 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="/logo.png"
              alt="Broker Assistant"
              className="w-8 h-8 object-contain shrink-0"
            />
            <div className="min-w-0">
              <p className="text-[15px] font-semibold truncate leading-tight">
                {data.mediator.name}
              </p>
              <div className={`flex items-center gap-1.5 text-[12px] ${mutedText}`}>
                {data.mediator.building_label && (
                  <>
                    <Building2 className="w-3.5 h-3.5 shrink-0 text-[#888888]" />
                    <span className="truncate">{data.mediator.building_label}</span>
                  </>
                )}
                {!data.mediator.building_label && <span>Mediator Portal</span>}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => fetchPortal(true)}
              disabled={refreshing}
              className={`w-10 h-10 rounded-xl flex items-center justify-center border transition-colors ${
                darkMode
                  ? 'bg-[#222222] border-white/[0.1] text-[#d4d4d4]'
                  : 'bg-white border-black/[0.08] text-[#1d1d1f]'
              }`}
              aria-label="Refresh data"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              className={`w-10 h-10 rounded-xl flex items-center justify-center border transition-colors ${
                darkMode
                  ? 'bg-[#222222] border-white/[0.1] text-[#d4d4d4]'
                  : 'bg-white border-black/[0.08] text-[#1d1d1f]'
              }`}
              aria-label="Toggle theme"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-md mx-auto px-4 pt-4 space-y-4">
        <InstallAppPrompt variant="banner" darkMode={darkMode} />

        {!data.tracking_active && (
          <div className="rounded-2xl p-3.5 border border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-300 text-[13px]">
            Referral tracking is currently paused for your profile. Please contact your broker.
          </div>
        )}

        {tab === 'qr' ? (
          <section className={`rounded-2xl p-6 text-center space-y-5 ${cardClass}`}>
            <div className="space-y-1">
              <span
                className={`inline-flex items-center px-2.5 py-1 rounded-full text-[12px] font-medium ${
                  darkMode
                    ? 'bg-[#89c900]/15 text-[#d8e454]'
                    : 'bg-[#89c900]/15 text-[#4b7000]'
                }`}
              >
                {data.referral_mode === 'DIRECT_CHAT'
                  ? 'Direct Broker WhatsApp'
                  : 'WhatsApp Property Group'}
              </span>
              <h1 className="text-[20px] font-semibold tracking-tight pt-1">
                Your Permanent Referral QR
              </h1>
              <p className={`text-[14px] leading-relaxed ${mutedText}`}>
                {data.referral_mode === 'DIRECT_CHAT'
                  ? 'Ask your client to scan this code to message the broker directly on WhatsApp.'
                  : 'Ask your client to scan this code to join the broker WhatsApp group.'}
              </p>
            </div>

            {/* Always crisp white background around QR for instant camera scanning */}
            <div className="bg-white rounded-2xl p-4 inline-block border border-black/[0.08] shadow-sm">
              <img
                src={`/api/portal/${encodeURIComponent(portalToken)}/qr`}
                alt="Your permanent referral QR code"
                className="w-64 h-64 sm:w-72 sm:h-72 object-contain mx-auto"
              />
            </div>

            <div className="pt-1 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={handleShareQrLink}
                className="w-full h-11 rounded-xl font-semibold text-[14px] bg-[#89c900] text-[#111111] hover:bg-[#7bb500] transition-colors inline-flex items-center justify-center gap-2"
              >
                {copied ? <Check className="w-4 h-4" /> : <Share2 className="w-4 h-4" />}
                {copied ? 'Referral Link Copied' : 'Share Referral Link'}
              </button>
              <p className={`text-[12px] ${mutedText}`}>
                Confirmed referrals: <strong className={darkMode ? 'text-white' : 'text-[#1d1d1f]'}>{data.stats.confirmed_referrals}</strong>
                {' · '}
                Paid: <strong className={darkMode ? 'text-white' : 'text-[#1d1d1f]'}>{data.stats.commissions_paid}</strong>
              </p>
            </div>
          </section>
        ) : (
          <section className="space-y-4">
            {/* 4 KPI Cards */}
            <div className="grid grid-cols-2 gap-3">
              <div className={`rounded-2xl p-4 ${cardClass}`}>
                <p className={`text-[12px] font-medium ${mutedText}`}>QR Scans</p>
                <p className="text-[24px] font-semibold mt-1 tabular-nums">
                  {data.stats.total_scans}
                </p>
              </div>
              <div className={`rounded-2xl p-4 ${cardClass}`}>
                <p className={`text-[12px] font-medium ${mutedText}`}>Confirmed</p>
                <p className="text-[24px] font-semibold mt-1 tabular-nums text-[#4b7000] dark:text-[#89c900]">
                  {data.stats.confirmed_referrals}
                </p>
              </div>
              <div className={`rounded-2xl p-4 ${cardClass}`}>
                <p className={`text-[12px] font-medium ${mutedText}`}>Deals Closed</p>
                <p className="text-[24px] font-semibold mt-1 tabular-nums">
                  {data.stats.deals_closed}
                </p>
              </div>
              <div className={`rounded-2xl p-4 ${cardClass}`}>
                <p className={`text-[12px] font-medium ${mutedText}`}>Paid</p>
                <p className="text-[24px] font-semibold mt-1 tabular-nums">
                  {data.stats.commissions_paid}
                </p>
              </div>
            </div>

            {/* Referrals List */}
            <div className={`rounded-2xl overflow-hidden ${cardClass}`}>
              <div
                className={`px-4 py-3.5 border-b flex items-center justify-between ${
                  darkMode ? 'border-white/[0.08]' : 'border-black/[0.06]'
                }`}
              >
                <h2 className="text-[15px] font-semibold">Your Confirmed Referrals</h2>
                <span className={`text-[12px] ${mutedText}`}>
                  {data.referrals.length} total
                </span>
              </div>

              {data.referrals.length === 0 ? (
                <div className="p-8 text-center space-y-2">
                  <p className="text-[14px] font-medium">No confirmed referrals yet</p>
                  <p className={`text-[13px] ${mutedText}`}>
                    Show your QR code from the My QR tab whenever a client asks about properties.
                  </p>
                </div>
              ) : (
                <ul
                  className={`divide-y ${
                    darkMode ? 'divide-white/[0.06]' : 'divide-black/[0.05]'
                  }`}
                >
                  {data.referrals.map((ref) => (
                    <li
                      key={ref.id}
                      className="px-4 py-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-[14px] font-semibold tabular-nums">
                          {ref.customer_phone_masked}
                        </p>
                        <p className={`text-[12px] mt-0.5 ${mutedText}`}>
                          {new Date(ref.joined_at).toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })}
                          {' · '}
                          {ref.channel === 'DIRECT_CHAT' ? 'Direct Chat' : 'Group'}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 px-2.5 py-1 rounded-full text-[12px] font-medium ${getStatusClasses(
                          ref.status,
                          darkMode
                        )}`}
                      >
                        {STATUS_LABELS[ref.status]}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}
      </main>

      {/* Bottom Native-Style Navigation */}
      <nav
        className={`fixed bottom-0 inset-x-0 z-30 border-t backdrop-blur-md ${
          darkMode
            ? 'bg-[#181818]/95 border-white/[0.08]'
            : 'bg-white/95 border-black/[0.08]'
        }`}
      >
        <div className="max-w-md mx-auto grid grid-cols-2 h-16 px-2">
          <button
            type="button"
            onClick={() => setTab('qr')}
            className={`flex flex-col items-center justify-center gap-1 text-[12px] font-medium transition-colors ${
              tab === 'qr'
                ? 'text-[#4b7000] dark:text-[#89c900]'
                : mutedText
            }`}
          >
            <QrCode className="w-5 h-5" />
            <span>My QR</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('referrals')}
            className={`flex flex-col items-center justify-center gap-1 text-[12px] font-medium transition-colors ${
              tab === 'referrals'
                ? 'text-[#4b7000] dark:text-[#89c900]'
                : mutedText
            }`}
          >
            <Users className="w-5 h-5" />
            <span>Referrals ({data.stats.confirmed_referrals})</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
