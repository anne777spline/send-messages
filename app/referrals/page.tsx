'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  QrCode,
  UserPlus,
  Users,
  Search,
  RefreshCw,
  LogOut,
  Sun,
  Moon,
  Copy,
  Check,
  Edit3,
  AlertTriangle,
  ExternalLink,
  Save,
} from 'lucide-react';
import { createClientBrowser } from '@/lib/supabaseBrowser';
import ReferralSettingsCard, {
  type ReferralSettingsData,
} from '@/components/referrals/ReferralSettingsCard';
import MediatorFormModal, { type MediatorItem } from '@/components/referrals/MediatorFormModal';
import MediatorQrModal from '@/components/referrals/MediatorQrModal';

type ReferralStatus = 'CONFIRMED' | 'CONTACTED' | 'DEAL_CLOSED' | 'COMMISSION_PAID';

interface ReferralSummary {
  total_mediators: number;
  active_mediators: number;
  total_scans: number;
  inactive_scans: number;
  confirmed_referrals: number;
  conversion_rate: number;
  overlap_referrals_count: number;
  unresolved_lid_count: number;
  unresolved_lid_with_active_scan_count: number;
}

interface ReferralRow {
  id: string;
  mediator_id: string;
  mediator_name: string;
  mediator_phone: string | null;
  mediator_building: string | null;
  customer_phone_number: string;
  joined_at: string;
  attribution_delta_seconds: number;
  concurrent_pending_scans: number;
  status: ReferralStatus;
  notes: string | null;
}

interface DiagnosticEventRow {
  id: string;
  participant_jid: string;
  resolved_phone_number: string | null;
  joined_at: string;
  resolution_outcome: 'UNRESOLVED_LID' | 'UNMATCHED_NO_SCAN';
  active_pending_scans: number;
  candidate_mediators: Array<{
    mediator_id: string;
    mediator_name: string;
    building_label: string | null;
  }>;
}

const STATUS_LABELS: Record<ReferralStatus, string> = {
  CONFIRMED: 'Confirmed',
  CONTACTED: 'Contacted',
  DEAL_CLOSED: 'Deal Closed',
  COMMISSION_PAID: 'Commission Paid',
};

function formatDateTime(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDelta(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '-';
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

export default function ReferralsPage() {
  const [supabase] = useState(() => createClientBrowser());
  const [session, setSession] = useState<any>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<ReferralSettingsData | null>(null);
  const [waStatus, setWaStatus] = useState<string>('not_created');
  const [webhookEnvConfigured, setWebhookEnvConfigured] = useState<boolean>(false);

  const [mediators, setMediators] = useState<MediatorItem[]>([]);
  const [mediatorSearch, setMediatorSearch] = useState('');
  const [mediatorStatusFilter, setMediatorStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');

  const [summary, setSummary] = useState<ReferralSummary>({
    total_mediators: 0,
    active_mediators: 0,
    total_scans: 0,
    inactive_scans: 0,
    confirmed_referrals: 0,
    conversion_rate: 0,
    overlap_referrals_count: 0,
    unresolved_lid_count: 0,
    unresolved_lid_with_active_scan_count: 0,
  });
  const [referrals, setReferrals] = useState<ReferralRow[]>([]);
  const [diagnostics, setDiagnostics] = useState<DiagnosticEventRow[]>([]);
  const [activityTab, setActivityTab] = useState<'referrals' | 'diagnostics'>('referrals');
  const [refMediatorFilter, setRefMediatorFilter] = useState('');
  const [refStatusFilter, setRefStatusFilter] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [editingMediator, setEditingMediator] = useState<MediatorItem | null>(null);
  const [qrMediator, setQrMediator] = useState<MediatorItem | null>(null);
  const [copiedValue, setCopiedValue] = useState<string | null>(null);

  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [savingReferralId, setSavingReferralId] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('broker_assistant_theme') as 'light' | 'dark' | null;
      const initial = saved === 'dark' || saved === 'light' ? saved : 'light';
      setTheme(initial);
      document.documentElement.classList.toggle('dark', initial === 'dark');
    }
  }, []);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (typeof window !== 'undefined') {
      localStorage.setItem('broker_assistant_theme', next);
      document.documentElement.classList.toggle('dark', next === 'dark');
    }
  };

  useEffect(() => {
    const check = async () => {
      try {
        const {
          data: { session: s },
        } = await supabase.auth.getSession();
        setSession(s);
      } finally {
        setAuthChecking(false);
      }
    };
    check();
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s);
      setAuthChecking(false);
    });
    return () => subscription.unsubscribe();
  }, [supabase]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsRes, mediatorsRes, referralsRes] = await Promise.all([
        fetch('/api/referrals/settings'),
        fetch('/api/mediators'),
        fetch('/api/referrals'),
      ]);

      if (settingsRes.ok) {
        const sData = await settingsRes.json();
        setSettings(sData.settings || null);
        setWaStatus(sData.whatsapp?.status || 'not_created');
        setWebhookEnvConfigured(Boolean(sData.webhookEnvConfigured));
      }
      if (mediatorsRes.ok) {
        const mData = await mediatorsRes.json();
        setMediators(mData.mediators || []);
      }
      if (referralsRes.ok) {
        const rData = await referralsRes.json();
        if (rData.summary) setSummary(rData.summary);
        setReferrals(rData.referrals || []);
        setDiagnostics(rData.diagnostics || []);
        const drafts: Record<string, string> = {};
        for (const row of rData.referrals || []) {
          drafts[row.id] = row.notes || '';
        }
        setNoteDrafts(drafts);
      }
    } catch (err) {
      console.error('Error loading referral dashboard:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (session) {
      loadAll();
    }
  }, [session, loadAll]);

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    window.location.href = '/';
  };

  const handleCopy = (val: string) => {
    navigator.clipboard.writeText(val);
    setCopiedValue(val);
    setTimeout(() => setCopiedValue(null), 1800);
  };

  const handleUpdateReferral = async (
    id: string,
    patch: { status?: ReferralStatus; notes?: string }
  ) => {
    setSavingReferralId(id);
    try {
      const res = await fetch(`/api/referrals/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setReferrals((prev) =>
          prev.map((r) =>
            r.id === id
              ? {
                  ...r,
                  status: data.referral.status,
                  notes: data.referral.notes,
                }
              : r
          )
        );
      }
    } finally {
      setSavingReferralId(null);
    }
  };

  const isDark = theme === 'dark';

  if (authChecking) {
    return (
      <main className="min-h-screen bg-[#fafafd] flex items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3 text-gray-500">
          <RefreshCw className="w-7 h-7 animate-spin text-blue-600" />
          <p className="text-sm font-medium">Checking session...</p>
        </div>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="min-h-screen bg-[#fafafd] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white rounded-3xl border border-gray-200 p-8 text-center space-y-4 shadow-lg">
          <h1 className="text-xl font-bold text-gray-950">Broker Login Required</h1>
          <p className="text-sm text-gray-600">
            Please sign in to access Mediator Management and QR Referral Tracking.
          </p>
          <Link
            href="/?login=true"
            className="inline-flex items-center justify-center bg-[#89c900] hover:bg-[#7bb700] text-gray-950 font-semibold px-6 py-2.5 rounded-xl text-sm transition"
          >
            Go to Broker Login
          </Link>
        </div>
      </main>
    );
  }

  const visibleMediators = mediators.filter((m) => {
    if (mediatorStatusFilter !== 'ALL' && m.status !== mediatorStatusFilter) return false;
    if (!mediatorSearch.trim()) return true;
    const q = mediatorSearch.trim().toLowerCase();
    return (
      m.name.toLowerCase().includes(q) ||
      m.phone_number.toLowerCase().includes(q) ||
      (m.building_label || '').toLowerCase().includes(q)
    );
  });

  const visibleReferrals = referrals.filter((r) => {
    if (refMediatorFilter && r.mediator_id !== refMediatorFilter) return false;
    if (refStatusFilter && r.status !== refStatusFilter) return false;
    return true;
  });

  return (
    <main
      className={`min-h-screen p-4 md:p-6 font-sans text-base transition-colors duration-200 relative ${
        isDark ? 'bg-[#181818] text-[#e1e1e1]' : 'bg-[#fafafd] text-gray-900 overflow-x-hidden'
      }`}
    >
      {!isDark && (
        <>
          <div className="absolute -top-32 -left-32 w-[550px] h-[550px] bg-[#dbeafe]/60 rounded-full blur-[140px] pointer-events-none" />
          <div className="absolute top-1/4 right-0 w-[600px] h-[600px] bg-[#ffedd5]/70 rounded-full blur-[150px] pointer-events-none" />
        </>
      )}

      <div className="max-w-[1440px] mx-auto w-full space-y-5 relative z-10 px-2 sm:px-4">
        {/* Top Header */}
        <header className="flex flex-col md:flex-row justify-between items-start md:items-center pb-1 gap-3">
          <div className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="Broker Assistant Logo" className="h-9 w-auto object-contain" />
            <div>
              <h1
                className={`text-xl md:text-2xl font-semibold tracking-tight ${
                  isDark ? 'text-white' : 'text-gray-950 font-pagani'
                }`}
              >
                Broker Assistant
              </h1>
              <p className={`text-[13px] ${isDark ? 'text-[#999999]' : 'text-gray-500'}`}>
                Manage mediators, permanent QR codes, and confirmed WhatsApp group referrals.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Workspace Switcher */}
            <nav
              className={`flex items-center p-1 rounded-xl border text-xs font-medium ${
                isDark ? 'bg-[#222222] border-[#333333]' : 'bg-white/90 border-gray-200 shadow-sm'
              }`}
            >
              <Link
                href="/"
                className={`px-3 py-1.5 rounded-lg transition ${
                  isDark ? 'text-[#aaaaaa] hover:text-white' : 'text-gray-600 hover:text-gray-950'
                }`}
              >
                Property Outreach
              </Link>
              <Link
                href="/referrals"
                className="px-3 py-1.5 rounded-lg bg-[#89c900] text-gray-950 font-semibold shadow-sm"
              >
                Mediator Referrals
              </Link>
            </nav>

            <button
              onClick={toggleTheme}
              type="button"
              className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer shadow-sm ${
                isDark
                  ? 'bg-[#222222] border-[#333333] text-gray-300 hover:text-white'
                  : 'bg-white/90 border-gray-200 text-gray-700 hover:text-black'
              }`}
            >
              {isDark ? <Sun className="w-4 h-4 text-[#888888]" /> : <Moon className="w-4 h-4 text-gray-500" />}
              <span className="hidden sm:inline">{isDark ? 'Light' : 'Dark'}</span>
            </button>

            <div
              className={`flex items-center gap-3 px-3 py-1.5 rounded-xl text-xs border shadow-sm ${
                isDark ? 'bg-[#222222] border-[#333333]' : 'bg-white/90 border-gray-200'
              }`}
            >
              <span className={`font-medium truncate max-w-[180px] ${isDark ? 'text-white' : 'text-gray-950'}`}>
                {session.user.email}
              </span>
              <button
                onClick={handleSignOut}
                title="Sign Out"
                className={`p-1.5 rounded-lg transition cursor-pointer ${
                  isDark
                    ? 'text-[#888888] hover:text-red-400 hover:bg-[#2b2b2b]'
                    : 'text-gray-400 hover:text-red-600 hover:bg-gray-100'
                }`}
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>

        {/* 5 KPI Cards (including prominent @lid Unresolved metric) */}
        <section className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
          {[
            {
              label: 'Active Mediators',
              value: summary.active_mediators,
              sub: `${summary.total_mediators} total registered`,
              accent: false,
              warn: false,
            },
            {
              label: 'Total QR Scans',
              value: summary.total_scans,
              sub:
                summary.inactive_scans > 0
                  ? `+${summary.inactive_scans} inactive QR scans`
                  : 'Eligible attribution scans',
              accent: false,
              warn: false,
            },
            {
              label: 'Confirmed Referrals',
              value: summary.confirmed_referrals,
              sub:
                summary.overlap_referrals_count > 0
                  ? `${summary.overlap_referrals_count} with overlapping scans`
                  : 'Verified group joins',
              accent: true,
              warn: false,
            },
            {
              label: 'Scan → Join Rate',
              value: `${summary.conversion_rate}%`,
              sub: 'Confirmed / total scans',
              accent: false,
              warn: false,
            },
            {
              label: 'Unresolved (@lid)',
              value: summary.unresolved_lid_count,
              sub:
                summary.unresolved_lid_with_active_scan_count > 0
                  ? `${summary.unresolved_lid_with_active_scan_count} during active scan window`
                  : 'Hidden WhatsApp numbers',
              accent: false,
              warn: summary.unresolved_lid_count > 0,
            },
          ].map((kpi) => (
            <div
              key={kpi.label}
              className={`rounded-2xl p-4 border transition-colors ${
                kpi.warn
                  ? isDark
                    ? 'bg-[#252118] border-amber-500/40'
                    : 'bg-amber-50/70 border-amber-300/80'
                  : isDark
                  ? 'bg-[#222222] border-[#333333]'
                  : 'bg-white/95 border-gray-200/90 shadow-sm'
              }`}
            >
              <p className={`text-xs font-medium ${isDark ? 'text-[#888888]' : 'text-gray-500'}`}>
                {kpi.label}
              </p>
              <p
                className={`text-2xl font-bold mt-1 tracking-tight ${
                  kpi.accent
                    ? 'text-[#89c900]'
                    : kpi.warn
                    ? 'text-amber-500'
                    : isDark
                    ? 'text-white'
                    : 'text-gray-950'
                }`}
              >
                {kpi.value}
              </p>
              <p className={`text-[11px] mt-1 ${isDark ? 'text-[#777777]' : 'text-gray-500'}`}>
                {kpi.sub}
              </p>
            </div>
          ))}
        </section>

        {/* Prominent @lid Operational Warning Banner when unresolved events exist */}
        {summary.unresolved_lid_count > 0 && (
          <div
            className={`rounded-2xl px-5 py-3.5 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
              isDark
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <div className="flex items-start gap-2.5 text-xs leading-relaxed">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500 mt-0.5" />
              <div>
                <p className="font-semibold">
                  {summary.unresolved_lid_count} group join(s) arrived with a WhatsApp privacy ID (@lid) and could not be auto-attributed.
                </p>
                <p className="opacity-85 mt-0.5">
                  No phone numbers were fabricated and active QR scans were preserved. Ensure your connected WhatsApp number is a Group Admin of a standard WhatsApp group.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActivityTab('diagnostics')}
              className="shrink-0 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-amber-500 text-gray-950 hover:bg-amber-400 transition cursor-pointer"
            >
              Inspect Unresolved Joins
            </button>
          </div>
        )}

        {/* Target WhatsApp Group Settings */}
        <ReferralSettingsCard
          settings={settings}
          waStatus={waStatus}
          webhookEnvConfigured={webhookEnvConfigured}
          isDark={isDark}
          onSaved={(next) => setSettings(next)}
        />

        {/* Main Content Grid: Mediators Directory + Referral/Diagnostics Activity */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Mediators Directory (5 cols on XL) */}
          <section
            className={`xl:col-span-5 rounded-3xl p-5 sm:p-6 border flex flex-col space-y-4 ${
              isDark
                ? 'bg-[#222222] border-[#333333]'
                : 'bg-white/95 border-gray-200/90 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.06)]'
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className={`text-lg font-semibold ${isDark ? 'text-white' : 'text-gray-950'}`}>
                  Mediators
                </h2>
                <p className={`text-xs ${isDark ? 'text-[#888888]' : 'text-gray-500'}`}>
                  Building guards &amp; partners with permanent QR codes.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingMediator(null);
                  setFormOpen(true);
                }}
                className="bg-[#89c900] hover:bg-[#7bb700] active:bg-[#6fa500] text-gray-950 font-semibold px-3.5 py-2 rounded-xl text-xs flex items-center gap-1.5 transition shadow-sm cursor-pointer shrink-0"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Register Mediator</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search
                  className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 ${
                    isDark ? 'text-[#777777]' : 'text-gray-400'
                  }`}
                />
                <input
                  type="text"
                  placeholder="Search name, phone or building..."
                  value={mediatorSearch}
                  onChange={(e) => setMediatorSearch(e.target.value)}
                  className={`w-full rounded-xl pl-8 pr-3 py-2 text-xs border focus:outline-none focus:border-blue-500 ${
                    isDark
                      ? 'bg-[#181818] border-[#333333] text-white placeholder-[#666666]'
                      : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400'
                  }`}
                />
              </div>
              <select
                value={mediatorStatusFilter}
                onChange={(e) => setMediatorStatusFilter(e.target.value as any)}
                className={`rounded-xl px-2.5 py-2 text-xs border focus:outline-none focus:border-blue-500 ${
                  isDark
                    ? 'bg-[#181818] border-[#333333] text-white'
                    : 'bg-gray-50 border-gray-200 text-gray-900'
                }`}
              >
                <option value="ALL">All</option>
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
              </select>
            </div>

            {loading ? (
              <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-gray-500">
                <RefreshCw className="w-5 h-5 animate-spin text-blue-500" />
                <span>Loading mediators...</span>
              </div>
            ) : visibleMediators.length === 0 ? (
              <div className="py-14 flex flex-col items-center justify-center text-center gap-2">
                <Users className={`w-8 h-8 ${isDark ? 'text-[#444444]' : 'text-gray-300'}`} />
                <p className={`text-sm font-medium ${isDark ? 'text-[#aaaaaa]' : 'text-gray-700'}`}>
                  No mediators registered yet
                </p>
                <p className={`text-xs max-w-xs ${isDark ? 'text-[#666666]' : 'text-gray-500'}`}>
                  Click &quot;Register Mediator&quot; to create a profile and generate a permanent QR code.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[600px] overflow-y-auto pr-0.5">
                {visibleMediators.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-2xl p-3.5 border transition ${
                      isDark
                        ? 'bg-[#181818] border-[#2e2e2e] hover:border-[#3e3e3e]'
                        : 'bg-gray-50/70 border-gray-200/80 hover:border-gray-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className={`text-sm font-semibold truncate ${isDark ? 'text-white' : 'text-gray-950'}`}>
                            {m.name}
                          </p>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${
                              m.status === 'ACTIVE'
                                ? 'bg-[#89c900]/15 text-[#89c900]'
                                : isDark
                                ? 'bg-[#2a2a2a] text-[#888888]'
                                : 'bg-gray-200 text-gray-600'
                            }`}
                          >
                            {m.status === 'ACTIVE' ? 'Active' : 'Inactive'}
                          </span>
                        </div>
                        <p className={`text-xs font-mono mt-0.5 ${isDark ? 'text-[#aaaaaa]' : 'text-gray-600'}`}>
                          {m.phone_number}
                        </p>
                        {m.building_label && (
                          <p className={`text-xs mt-0.5 truncate ${isDark ? 'text-[#777777]' : 'text-gray-500'}`}>
                            {m.building_label}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setQrMediator(m)}
                          className="bg-[#89c900]/15 hover:bg-[#89c900]/25 text-[#89c900] border border-[#89c900]/30 px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 transition cursor-pointer"
                          title="View & Download QR Code"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                          <span>QR</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingMediator(m);
                            setFormOpen(true);
                          }}
                          className={`p-1.5 rounded-lg border transition cursor-pointer ${
                            isDark
                              ? 'bg-[#222222] border-[#333333] text-[#888888] hover:text-white'
                              : 'bg-white border-gray-200 text-gray-500 hover:text-gray-900'
                          }`}
                          title="Edit Mediator"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div
                      className={`mt-3 pt-2.5 border-t flex items-center justify-between text-[11px] ${
                        isDark ? 'border-[#262626] text-[#888888]' : 'border-gray-200/70 text-gray-500'
                      }`}
                    >
                      <span>Scans: <strong className={isDark ? 'text-white' : 'text-gray-900'}>{m.total_scans}</strong></span>
                      <span>Referrals: <strong className="text-[#89c900]">{m.confirmed_referrals}</strong></span>
                      <span>Conv: <strong className={isDark ? 'text-white' : 'text-gray-900'}>{m.conversion_rate}%</strong></span>
                      <span>Paid: <strong className={isDark ? 'text-white' : 'text-gray-900'}>{m.paid_commissions}</strong></span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Referral History & Unresolved Joins Diagnostics (7 cols on XL) */}
          <section
            className={`xl:col-span-7 rounded-3xl p-5 sm:p-6 border flex flex-col space-y-4 ${
              isDark
                ? 'bg-[#222222] border-[#333333]'
                : 'bg-white/95 border-gray-200/90 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.06)]'
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div
                className={`inline-flex p-1 rounded-xl border text-xs font-medium self-start ${
                  isDark ? 'bg-[#181818] border-[#333333]' : 'bg-gray-100 border-gray-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setActivityTab('referrals')}
                  className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                    activityTab === 'referrals'
                      ? 'bg-[#89c900] text-gray-950 font-semibold shadow-sm'
                      : isDark
                      ? 'text-[#aaaaaa] hover:text-white'
                      : 'text-gray-600 hover:text-gray-950'
                  }`}
                >
                  Confirmed Referrals ({referrals.length})
                </button>
                <button
                  type="button"
                  onClick={() => setActivityTab('diagnostics')}
                  className={`px-3 py-1.5 rounded-lg transition cursor-pointer flex items-center gap-1.5 ${
                    activityTab === 'diagnostics'
                      ? 'bg-[#89c900] text-gray-950 font-semibold shadow-sm'
                      : isDark
                      ? 'text-[#aaaaaa] hover:text-white'
                      : 'text-gray-600 hover:text-gray-950'
                  }`}
                >
                  <span>Unresolved / Unmatched ({diagnostics.length})</span>
                  {summary.unresolved_lid_count > 0 && activityTab !== 'diagnostics' && (
                    <span className="w-2 h-2 rounded-full bg-amber-500" />
                  )}
                </button>
              </div>

              <button
                type="button"
                onClick={loadAll}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition cursor-pointer self-start sm:self-auto ${
                  isDark
                    ? 'bg-[#181818] border-[#333333] text-[#cccccc] hover:text-white'
                    : 'bg-white border-gray-200 text-gray-700 hover:text-black'
                }`}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {activityTab === 'referrals' ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={refMediatorFilter}
                    onChange={(e) => setRefMediatorFilter(e.target.value)}
                    className={`rounded-xl px-3 py-2 text-xs border focus:outline-none focus:border-blue-500 ${
                      isDark
                        ? 'bg-[#181818] border-[#333333] text-white'
                        : 'bg-gray-50 border-gray-200 text-gray-900'
                    }`}
                  >
                    <option value="">All Mediators</option>
                    {mediators.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={refStatusFilter}
                    onChange={(e) => setRefStatusFilter(e.target.value)}
                    className={`rounded-xl px-3 py-2 text-xs border focus:outline-none focus:border-blue-500 ${
                      isDark
                        ? 'bg-[#181818] border-[#333333] text-white'
                        : 'bg-gray-50 border-gray-200 text-gray-900'
                    }`}
                  >
                    <option value="">All Statuses</option>
                    {(Object.keys(STATUS_LABELS) as ReferralStatus[]).map((st) => (
                      <option key={st} value={st}>
                        {STATUS_LABELS[st]}
                      </option>
                    ))}
                  </select>
                </div>

                {visibleReferrals.length === 0 ? (
                  <div className="py-16 text-center text-xs text-gray-500">
                    No confirmed referrals match the selected filters yet.
                  </div>
                ) : (
                  <div className="space-y-3 max-h-[600px] overflow-y-auto pr-0.5">
                    {visibleReferrals.map((r) => {
                      const cleanDigits = r.customer_phone_number.replace(/\D/g, '');
                      const draft = noteDrafts[r.id] ?? '';
                      const isNoteDirty = draft !== (r.notes || '');
                      return (
                        <div
                          key={r.id}
                          className={`rounded-2xl p-4 border space-y-3 ${
                            isDark
                              ? 'bg-[#181818] border-[#2e2e2e]'
                              : 'bg-gray-50/70 border-gray-200/80'
                          }`}
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-sm font-semibold text-blue-500">
                                {r.customer_phone_number}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopy(r.customer_phone_number)}
                                className={`p-1 rounded transition cursor-pointer ${
                                  isDark ? 'text-[#888888] hover:text-white' : 'text-gray-400 hover:text-gray-900'
                                }`}
                                title="Copy phone"
                              >
                                {copiedValue === r.customer_phone_number ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <a
                                href={`https://wa.me/${cleanDigits}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={`text-[11px] px-2 py-0.5 rounded-lg border flex items-center gap-1 ${
                                  isDark
                                    ? 'bg-[#222222] border-[#333333] text-[#cccccc] hover:text-white'
                                    : 'bg-white border-gray-200 text-gray-700 hover:text-black'
                                }`}
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>Chat</span>
                              </a>
                              {r.concurrent_pending_scans > 1 && (
                                <span
                                  className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-amber-500/15 text-amber-500 border border-amber-500/30"
                                  title="Multiple pending QR scans were active in the correlation window when this customer joined"
                                >
                                  Overlap ({r.concurrent_pending_scans} pending)
                                </span>
                              )}
                            </div>

                            <select
                              value={r.status}
                              disabled={savingReferralId === r.id}
                              onChange={(e) =>
                                handleUpdateReferral(r.id, {
                                  status: e.target.value as ReferralStatus,
                                })
                              }
                              className={`rounded-xl px-2.5 py-1.5 text-xs font-medium border focus:outline-none focus:border-blue-500 ${
                                r.status === 'COMMISSION_PAID'
                                  ? 'bg-[#89c900]/15 border-[#89c900]/40 text-[#89c900]'
                                  : isDark
                                  ? 'bg-[#222222] border-[#333333] text-white'
                                  : 'bg-white border-gray-200 text-gray-900'
                              }`}
                            >
                              {(Object.keys(STATUS_LABELS) as ReferralStatus[]).map((st) => (
                                <option key={st} value={st}>
                                  {STATUS_LABELS[st]}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div
                            className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-xs ${
                              isDark ? 'text-[#888888]' : 'text-gray-500'
                            }`}
                          >
                            <span>
                              Mediator:{' '}
                              <strong className={isDark ? 'text-white' : 'text-gray-900'}>
                                {r.mediator_name}
                              </strong>
                              {r.mediator_building ? ` (${r.mediator_building})` : ''}
                            </span>
                            <span>Joined: {formatDateTime(r.joined_at)}</span>
                            <span>Scan → Join: {formatDelta(r.attribution_delta_seconds)}</span>
                          </div>

                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              placeholder="Add deal or commission notes..."
                              value={draft}
                              onChange={(e) =>
                                setNoteDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))
                              }
                              className={`flex-1 rounded-xl px-3 py-1.5 text-xs border focus:outline-none focus:border-blue-500 ${
                                isDark
                                  ? 'bg-[#222222] border-[#333333] text-white placeholder-[#666666]'
                                  : 'bg-white border-gray-200 text-gray-900 placeholder-gray-400'
                              }`}
                            />
                            {isNoteDirty && (
                              <button
                                type="button"
                                disabled={savingReferralId === r.id}
                                onClick={() => handleUpdateReferral(r.id, { notes: draft })}
                                className="bg-[#89c900] hover:bg-[#7bb700] text-gray-950 font-semibold px-3 py-1.5 rounded-xl text-xs flex items-center gap-1 transition cursor-pointer"
                              >
                                <Save className="w-3 h-3" />
                                <span>Save</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            ) : diagnostics.length === 0 ? (
              <div className="py-16 text-center text-xs text-gray-500">
                No unresolved (@lid) or unmatched group joins recorded.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[600px] overflow-y-auto pr-0.5">
                {diagnostics.map((ev) => (
                  <div
                    key={ev.id}
                    className={`rounded-2xl p-3.5 border space-y-1.5 text-xs ${
                      ev.resolution_outcome === 'UNRESOLVED_LID'
                        ? isDark
                          ? 'bg-[#252118] border-amber-500/30'
                          : 'bg-amber-50/60 border-amber-200'
                        : isDark
                        ? 'bg-[#181818] border-[#2e2e2e]'
                        : 'bg-gray-50 border-gray-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${
                          ev.resolution_outcome === 'UNRESOLVED_LID'
                            ? 'bg-amber-500/15 text-amber-500 border border-amber-500/30'
                            : isDark
                            ? 'bg-[#2a2a2a] text-[#aaaaaa]'
                            : 'bg-gray-200 text-gray-700'
                        }`}
                      >
                        {ev.resolution_outcome === 'UNRESOLVED_LID'
                          ? 'Unresolved Privacy ID (@lid)'
                          : 'No Active QR Scan in Window'}
                      </span>
                      <span className={isDark ? 'text-[#888888]' : 'text-gray-500'}>
                        {formatDateTime(ev.joined_at)}
                      </span>
                    </div>

                    <p className={`font-mono ${isDark ? 'text-[#cccccc]' : 'text-gray-800'}`}>
                      {ev.resolved_phone_number || ev.participant_jid}
                    </p>

                    {ev.candidate_mediators.length > 0 && (
                      <p className={isDark ? 'text-[#aaaaaa]' : 'text-gray-600'}>
                        Active pending scan(s) at join time:{' '}
                        <strong>
                          {ev.candidate_mediators
                            .map((c) => (c.building_label ? `${c.mediator_name} (${c.building_label})` : c.mediator_name))
                            .join(', ')}
                        </strong>
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      <MediatorFormModal
        isOpen={formOpen}
        mediator={editingMediator}
        isDark={isDark}
        onClose={() => setFormOpen(false)}
        onSaved={(saved, isNew) => {
          setFormOpen(false);
          loadAll();
          if (isNew) setQrMediator(saved);
        }}
      />

      <MediatorQrModal
        mediator={qrMediator}
        isDark={isDark}
        onClose={() => setQrMediator(null)}
      />
    </main>
  );
}
