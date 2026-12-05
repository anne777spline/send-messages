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
  X,
} from 'lucide-react';
import { createClientBrowser } from '@/lib/supabaseBrowser';
import CustomSelect from '@/components/ui/CustomSelect';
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

const STATUS_OPTIONS: Array<{ value: ReferralStatus; label: string }> = [
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'CONTACTED', label: 'Contacted' },
  { value: 'DEAL_CLOSED', label: 'Deal Closed' },
  { value: 'COMMISSION_PAID', label: 'Commission Paid' },
];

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
  const [mediatorStatusFilter, setMediatorStatusFilter] = useState<string>('ALL');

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

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState<string>('');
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
        if (patch.notes !== undefined) {
          setEditingNoteId(null);
        }
      }
    } finally {
      setSavingReferralId(null);
    }
  };

  const isDark = theme === 'dark';

  const cardSurface = isDark
    ? 'bg-[#222222] border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]'
    : 'bg-white border-slate-900/[0.08] shadow-[0_1px_2px_rgba(15,23,42,0.04),0_6px_20px_-4px_rgba(15,23,42,0.05)]';

  const inputSurface = isDark
    ? 'bg-[#181818] border-white/[0.10] text-white placeholder-[#8a8a8a] hover:border-white/[0.18]'
    : 'bg-white border-slate-900/[0.10] text-slate-900 placeholder-slate-400 hover:border-slate-900/[0.18] shadow-[0_1px_2px_rgba(15,23,42,0.03)]';

  if (authChecking) {
    return (
      <main className="min-h-screen bg-[#fafafd] flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-slate-500">
          <RefreshCw className="w-7 h-7 animate-spin text-blue-600" />
          <p className="text-sm font-medium">Checking session...</p>
        </div>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="min-h-screen bg-[#fafafd] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white rounded-2xl border border-slate-900/[0.08] p-8 text-center space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_12px_32px_-8px_rgba(15,23,42,0.08)]">
          <h1 className="text-xl font-semibold tracking-[-0.02em] text-slate-950">
            Broker Login Required
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Please sign in to access Mediator Management and QR Referral Tracking.
          </p>
          <Link
            href="/?login=true"
            className="inline-flex items-center justify-center h-10 bg-[#89c900] hover:bg-[#7bb700] text-[#0a0a0a] font-semibold px-6 rounded-[10px] text-sm transition"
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

  const mediatorFilterOptions = [
    { value: '', label: 'All Mediators' },
    ...mediators.map((m) => ({ value: m.id, label: m.name })),
  ];

  const statusFilterOptions = [
    { value: '', label: 'All Statuses' },
    ...STATUS_OPTIONS,
  ];

  return (
    <main
      className={`min-h-screen py-6 px-4 sm:px-6 font-sans text-sm transition-colors duration-200 relative ${
        isDark ? 'bg-[#181818] text-[#e5e5e5]' : 'bg-[#fafafd] text-slate-900 overflow-x-hidden'
      }`}
    >
      {!isDark && (
        <>
          <div className="absolute -top-32 -left-32 w-[520px] h-[520px] bg-[#dbeafe]/45 rounded-full blur-[140px] pointer-events-none" />
          <div className="absolute top-1/4 right-0 w-[560px] h-[560px] bg-[#ffedd5]/50 rounded-full blur-[150px] pointer-events-none" />
        </>
      )}

      <div className="max-w-[1360px] mx-auto w-full space-y-6 relative z-10">
        {/* Top Header */}
        <header className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
          <div className="flex items-center gap-3.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="Broker Assistant Logo" className="h-9 w-auto object-contain" />
            <div>
              <h1
                className={`text-2xl font-semibold tracking-[-0.025em] leading-8 ${
                  isDark ? 'text-white' : 'text-slate-950 font-pagani'
                }`}
              >
                Broker Assistant
              </h1>
              <p className={`text-sm leading-5 ${isDark ? 'text-[#a3a3a3]' : 'text-slate-600'}`}>
                Manage mediators, permanent QR codes, and confirmed WhatsApp group referrals.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Segmented Control */}
            <nav
              className={`inline-flex items-center p-1 rounded-xl border text-sm font-medium ${
                isDark
                  ? 'bg-[#222222] border-white/[0.08]'
                  : 'bg-slate-900/[0.04] border-slate-900/[0.06]'
              }`}
            >
              <Link
                href="/"
                className={`h-8 px-3.5 rounded-lg inline-flex items-center transition ${
                  isDark ? 'text-[#a3a3a3] hover:text-white' : 'text-slate-600 hover:text-slate-950'
                }`}
              >
                Property Outreach
              </Link>
              <Link
                href="/referrals"
                className="h-8 px-3.5 rounded-lg inline-flex items-center bg-[#89c900] text-[#0a0a0a] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
              >
                Mediator Referrals
              </Link>
            </nav>

            <button
              onClick={toggleTheme}
              type="button"
              className={`h-10 px-3.5 rounded-[10px] text-sm font-medium border flex items-center gap-2 transition cursor-pointer ${
                isDark
                  ? 'bg-[#222222] border-white/[0.08] text-[#d4d4d4] hover:text-white hover:border-white/[0.16]'
                  : 'bg-white border-slate-900/[0.08] text-slate-700 hover:text-slate-950 shadow-[0_1px_2px_rgba(15,23,42,0.03)]'
              }`}
            >
              {isDark ? (
                <Sun className="w-4 h-4 text-[#a3a3a3]" />
              ) : (
                <Moon className="w-4 h-4 text-slate-500" />
              )}
              <span className="hidden sm:inline">{isDark ? 'Light' : 'Dark'}</span>
            </button>

            <div
              className={`h-10 px-3.5 rounded-[10px] text-sm border flex items-center gap-3 ${
                isDark
                  ? 'bg-[#222222] border-white/[0.08]'
                  : 'bg-white border-slate-900/[0.08] shadow-[0_1px_2px_rgba(15,23,42,0.03)]'
              }`}
            >
              <span className={`font-medium truncate max-w-[180px] ${isDark ? 'text-white' : 'text-slate-900'}`}>
                {session.user.email}
              </span>
              <button
                onClick={handleSignOut}
                title="Sign Out"
                className={`p-1.5 rounded-lg transition cursor-pointer ${
                  isDark
                    ? 'text-[#a3a3a3] hover:text-red-400 hover:bg-white/[0.06]'
                    : 'text-slate-400 hover:text-red-600 hover:bg-slate-100'
                }`}
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>

        {/* 4 Spacious KPI Cards (8pt Grid, tabular-nums, WCAG AA Contrast) */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            {
              label: 'Active Mediators',
              value: summary.active_mediators,
              sub: `${summary.total_mediators} total registered`,
              accent: false,
            },
            {
              label: 'Total QR Scans',
              value: summary.total_scans,
              sub:
                summary.inactive_scans > 0
                  ? `+${summary.inactive_scans} inactive QR scans`
                  : 'Eligible attribution scans',
              accent: false,
            },
            {
              label: 'Confirmed Referrals',
              value: summary.confirmed_referrals,
              sub:
                summary.overlap_referrals_count > 0
                  ? `${summary.overlap_referrals_count} with overlapping scans`
                  : 'Verified group joins',
              accent: true,
            },
            {
              label: 'Scan → Join Rate',
              value: `${summary.conversion_rate}%`,
              sub: 'Confirmed / eligible scans',
              accent: false,
            },
          ].map((kpi) => (
            <div key={kpi.label} className={`rounded-2xl p-5 border transition-colors ${cardSurface}`}>
              <p className={`text-xs font-medium tracking-[0.01em] ${isDark ? 'text-[#a3a3a3]' : 'text-slate-600'}`}>
                {kpi.label}
              </p>
              <p
                className={`text-[32px] leading-[38px] font-semibold tabular-nums tracking-[-0.03em] mt-2 ${
                  kpi.accent
                    ? isDark
                      ? 'text-[#89c900]'
                      : 'text-[#4b7000]'
                    : isDark
                    ? 'text-white'
                    : 'text-slate-950'
                }`}
              >
                {kpi.value}
              </p>
              <p className={`text-xs mt-1.5 ${isDark ? 'text-[#a3a3a3]' : 'text-slate-500'}`}>
                {kpi.sub}
              </p>
            </div>
          ))}
        </section>

        {/* Contextual @lid Alert Banner (surfaces only when unresolved events exist) */}
        {summary.unresolved_lid_count > 0 && (
          <div
            className={`rounded-2xl px-6 py-4 border flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
              isDark
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                : 'bg-amber-50 border-amber-200 text-amber-950'
            }`}
          >
            <div className="flex items-start gap-3 text-sm leading-relaxed">
              <AlertTriangle className="w-5 h-5 shrink-0 text-amber-500 mt-0.5" />
              <div>
                <p className="font-semibold">
                  {summary.unresolved_lid_count} group join(s) arrived with a hidden WhatsApp privacy ID (@lid)
                  {summary.unresolved_lid_with_active_scan_count > 0
                    ? ` — ${summary.unresolved_lid_with_active_scan_count} while a QR scan was active.`
                    : '.'}
                </p>
                <p className={`text-xs mt-0.5 ${isDark ? 'text-amber-200/80' : 'text-amber-900/80'}`}>
                  No phone numbers were fabricated and active QR scans were preserved. Ensure your connected number is a Group Admin of a standard WhatsApp group.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActivityTab('diagnostics')}
              className="h-9 shrink-0 px-4 rounded-[10px] text-sm font-semibold bg-amber-500 text-slate-950 hover:bg-amber-400 transition cursor-pointer"
            >
              Inspect ({summary.unresolved_lid_count})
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

        {/* Main Two-Column Workspace */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          {/* Mediators Directory */}
          <section className={`xl:col-span-5 rounded-2xl p-6 border flex flex-col space-y-5 ${cardSurface}`}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  className={`text-lg font-semibold tracking-[-0.015em] leading-[26px] ${
                    isDark ? 'text-white' : 'text-slate-950'
                  }`}
                >
                  Mediators
                </h2>
                <p className={`text-xs mt-0.5 ${isDark ? 'text-[#a3a3a3]' : 'text-slate-600'}`}>
                  Building guards and partners with permanent QR codes.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingMediator(null);
                  setFormOpen(true);
                }}
                className="h-10 bg-[#89c900] hover:bg-[#7bb700] active:scale-[0.99] text-[#0a0a0a] font-semibold px-4 rounded-[10px] text-sm flex items-center gap-2 transition cursor-pointer shrink-0"
              >
                <UserPlus className="w-4 h-4" />
                <span>Register</span>
              </button>
            </div>

            <div className="flex items-center gap-3">
              <div className="relative flex-1">
                <Search
                  className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 ${
                    isDark ? 'text-[#a3a3a3]' : 'text-slate-400'
                  }`}
                />
                <input
                  type="text"
                  placeholder="Search name, phone or building..."
                  value={mediatorSearch}
                  onChange={(e) => setMediatorSearch(e.target.value)}
                  className={`w-full h-10 rounded-[10px] pl-10 pr-3.5 text-sm border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 transition ${inputSurface}`}
                />
              </div>
              <CustomSelect
                value={mediatorStatusFilter}
                onChange={setMediatorStatusFilter}
                isDark={isDark}
                className="w-[128px] shrink-0"
                ariaLabel="Filter mediators by status"
                options={[
                  { value: 'ALL', label: 'All' },
                  { value: 'ACTIVE', label: 'Active' },
                  { value: 'INACTIVE', label: 'Inactive' },
                ]}
              />
            </div>

            {loading ? (
              <div className="py-16 flex flex-col items-center justify-center gap-2.5 text-sm text-slate-500">
                <RefreshCw className="w-5 h-5 animate-spin text-blue-500" />
                <span>Loading mediators...</span>
              </div>
            ) : visibleMediators.length === 0 ? (
              <div className="py-14 flex flex-col items-center justify-center text-center gap-2">
                <Users className={`w-8 h-8 ${isDark ? 'text-[#525252]' : 'text-slate-300'}`} />
                <p className={`text-sm font-medium ${isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}`}>
                  No mediators registered yet
                </p>
                <p className={`text-xs max-w-xs leading-relaxed ${isDark ? 'text-[#a3a3a3]' : 'text-slate-500'}`}>
                  Click &quot;Register&quot; to add a mediator and generate their permanent QR code.
                </p>
              </div>
            ) : (
              <div
                className={`divide-y max-h-[600px] overflow-y-auto -mx-2 px-2 ${
                  isDark ? 'divide-white/[0.06]' : 'divide-slate-900/[0.06]'
                }`}
              >
                {visibleMediators.map((m) => (
                  <div
                    key={m.id}
                    className={`py-4 px-2 rounded-xl transition ${
                      isDark ? 'hover:bg-white/[0.025]' : 'hover:bg-slate-900/[0.02]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className={`text-sm font-semibold truncate ${isDark ? 'text-white' : 'text-slate-950'}`}>
                            {m.name}
                          </p>
                          <span
                            className={`text-xs px-2 py-0.5 rounded-md font-medium ${
                              m.status === 'ACTIVE'
                                ? isDark
                                  ? 'bg-[#89c900]/15 text-[#d8e454]'
                                  : 'bg-[#89c900]/15 text-[#4b7000]'
                                : isDark
                                ? 'bg-white/[0.06] text-[#a3a3a3]'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {m.status === 'ACTIVE' ? 'Active' : 'Inactive'}
                          </span>
                        </div>
                        <p className={`text-sm font-mono mt-1 ${isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}`}>
                          {m.phone_number}
                        </p>
                        {m.building_label && (
                          <p className={`text-xs mt-0.5 truncate ${isDark ? 'text-[#a3a3a3]' : 'text-slate-500'}`}>
                            {m.building_label}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setQrMediator(m)}
                          className={`h-9 px-3 rounded-[10px] text-sm font-medium border flex items-center gap-1.5 transition cursor-pointer ${
                            isDark
                              ? 'bg-[#89c900]/15 hover:bg-[#89c900]/25 text-[#d8e454] border-[#89c900]/30'
                              : 'bg-[#89c900]/15 hover:bg-[#89c900]/25 text-[#4b7000] border-[#4b7000]/25'
                          }`}
                          title="View & Download QR Code"
                        >
                          <QrCode className="w-4 h-4" />
                          <span>QR</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingMediator(m);
                            setFormOpen(true);
                          }}
                          className={`w-9 h-9 rounded-[10px] border flex items-center justify-center transition cursor-pointer ${
                            isDark
                              ? 'bg-[#181818] border-white/[0.08] text-[#a3a3a3] hover:text-white hover:border-white/[0.18]'
                              : 'bg-white border-slate-900/[0.08] text-slate-500 hover:text-slate-950 hover:border-slate-900/[0.18]'
                          }`}
                          title="Edit Mediator"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div
                      className={`mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs tabular-nums ${
                        isDark ? 'text-[#a3a3a3]' : 'text-slate-600'
                      }`}
                    >
                      <span>
                        Scans:{' '}
                        <strong className={isDark ? 'text-white' : 'text-slate-900'}>
                          {m.total_scans}
                        </strong>
                      </span>
                      <span>
                        Referrals:{' '}
                        <strong className={isDark ? 'text-[#89c900]' : 'text-[#4b7000]'}>
                          {m.confirmed_referrals}
                        </strong>
                      </span>
                      <span>
                        Conv:{' '}
                        <strong className={isDark ? 'text-white' : 'text-slate-900'}>
                          {m.conversion_rate}%
                        </strong>
                      </span>
                      <span>
                        Paid:{' '}
                        <strong className={isDark ? 'text-white' : 'text-slate-900'}>
                          {m.paid_commissions}
                        </strong>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Referral History & Diagnostics */}
          <section className={`xl:col-span-7 rounded-2xl p-6 border flex flex-col space-y-5 ${cardSurface}`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div
                className={`inline-flex p-1 rounded-xl border text-sm font-medium self-start ${
                  isDark
                    ? 'bg-[#181818] border-white/[0.08]'
                    : 'bg-slate-900/[0.04] border-slate-900/[0.06]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setActivityTab('referrals')}
                  className={`h-8 px-3.5 rounded-lg inline-flex items-center transition cursor-pointer ${
                    activityTab === 'referrals'
                      ? 'bg-[#89c900] text-[#0a0a0a] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.08)]'
                      : isDark
                      ? 'text-[#a3a3a3] hover:text-white'
                      : 'text-slate-600 hover:text-slate-950'
                  }`}
                >
                  Confirmed Referrals ({referrals.length})
                </button>
                <button
                  type="button"
                  onClick={() => setActivityTab('diagnostics')}
                  className={`h-8 px-3.5 rounded-lg inline-flex items-center gap-2 transition cursor-pointer ${
                    activityTab === 'diagnostics'
                      ? 'bg-[#89c900] text-[#0a0a0a] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.08)]'
                      : isDark
                      ? 'text-[#a3a3a3] hover:text-white'
                      : 'text-slate-600 hover:text-slate-950'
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
                className={`h-9 px-3.5 rounded-[10px] text-sm font-medium border inline-flex items-center gap-2 transition cursor-pointer self-start sm:self-auto ${
                  isDark
                    ? 'bg-[#181818] border-white/[0.08] text-[#d4d4d4] hover:text-white hover:border-white/[0.18]'
                    : 'bg-white border-slate-900/[0.08] text-slate-700 hover:text-slate-950 shadow-[0_1px_2px_rgba(15,23,42,0.03)]'
                }`}
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {activityTab === 'referrals' ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <CustomSelect
                    value={refMediatorFilter}
                    onChange={setRefMediatorFilter}
                    isDark={isDark}
                    ariaLabel="Filter referrals by mediator"
                    options={mediatorFilterOptions}
                  />
                  <CustomSelect
                    value={refStatusFilter}
                    onChange={setRefStatusFilter}
                    isDark={isDark}
                    ariaLabel="Filter referrals by status"
                    options={statusFilterOptions}
                  />
                </div>

                {visibleReferrals.length === 0 ? (
                  <div className="py-16 text-center text-sm text-slate-500">
                    No confirmed referrals match the selected filters yet.
                  </div>
                ) : (
                  <div
                    className={`divide-y max-h-[600px] overflow-y-auto -mx-2 px-2 ${
                      isDark ? 'divide-white/[0.06]' : 'divide-slate-900/[0.06]'
                    }`}
                  >
                    {visibleReferrals.map((r) => {
                      const cleanDigits = r.customer_phone_number.replace(/\D/g, '');
                      const isEditingNote = editingNoteId === r.id;
                      return (
                        <div
                          key={r.id}
                          className={`py-4 px-2 rounded-xl space-y-2.5 transition ${
                            isDark ? 'hover:bg-white/[0.025]' : 'hover:bg-slate-900/[0.02]'
                          }`}
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`font-mono text-sm font-semibold ${
                                  isDark ? 'text-blue-400' : 'text-blue-600'
                                }`}
                              >
                                {r.customer_phone_number}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopy(r.customer_phone_number)}
                                className={`w-8 h-8 rounded-lg flex items-center justify-center transition cursor-pointer ${
                                  isDark
                                    ? 'text-[#a3a3a3] hover:text-white hover:bg-white/[0.06]'
                                    : 'text-slate-400 hover:text-slate-900 hover:bg-slate-900/[0.04]'
                                }`}
                                title="Copy phone"
                              >
                                {copiedValue === r.customer_phone_number ? (
                                  <Check className="w-4 h-4 text-emerald-500" />
                                ) : (
                                  <Copy className="w-4 h-4" />
                                )}
                              </button>
                              <a
                                href={`https://wa.me/${cleanDigits}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition ${
                                  isDark
                                    ? 'bg-[#181818] border-white/[0.08] text-[#d4d4d4] hover:text-white'
                                    : 'bg-white border-slate-900/[0.08] text-slate-700 hover:text-slate-950'
                                }`}
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>Chat</span>
                              </a>
                              {r.concurrent_pending_scans > 1 && (
                                <span
                                  className={`text-xs px-2.5 py-0.5 rounded-md font-medium border ${
                                    isDark
                                      ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                                      : 'bg-amber-50 text-amber-800 border-amber-200'
                                  }`}
                                  title="Multiple pending QR scans were active when this customer joined"
                                >
                                  Overlap ({r.concurrent_pending_scans} pending)
                                </span>
                              )}
                            </div>

                            <CustomSelect
                              value={r.status}
                              disabled={savingReferralId === r.id}
                              size="sm"
                              accentSuccess={r.status === 'COMMISSION_PAID'}
                              isDark={isDark}
                              className="w-[172px] shrink-0"
                              ariaLabel="Update referral status"
                              onChange={(v) =>
                                handleUpdateReferral(r.id, { status: v as ReferralStatus })
                              }
                              options={STATUS_OPTIONS}
                            />
                          </div>

                          <div
                            className={`flex flex-wrap items-center gap-x-5 gap-y-1 text-xs ${
                              isDark ? 'text-[#a3a3a3]' : 'text-slate-600'
                            }`}
                          >
                            <span>
                              Mediator:{' '}
                              <strong className={isDark ? 'text-white' : 'text-slate-900'}>
                                {r.mediator_name}
                              </strong>
                              {r.mediator_building ? ` (${r.mediator_building})` : ''}
                            </span>
                            <span>Joined: {formatDateTime(r.joined_at)}</span>
                            <span className="tabular-nums">
                              Delay: {formatDelta(r.attribution_delta_seconds)}
                            </span>
                          </div>

                          {/* On-demand inline notes (reduces visual noise) */}
                          {isEditingNote ? (
                            <div className="flex items-center gap-2 pt-1">
                              <input
                                type="text"
                                autoFocus
                                placeholder="Add deal or commission note..."
                                value={noteDraft}
                                onChange={(e) => setNoteDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    handleUpdateReferral(r.id, { notes: noteDraft });
                                  } else if (e.key === 'Escape') {
                                    setEditingNoteId(null);
                                  }
                                }}
                                className={`flex-1 h-9 rounded-[10px] px-3 text-sm border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 ${inputSurface}`}
                              />
                              <button
                                type="button"
                                disabled={savingReferralId === r.id}
                                onClick={() => handleUpdateReferral(r.id, { notes: noteDraft })}
                                className="h-9 bg-[#89c900] hover:bg-[#7bb700] text-[#0a0a0a] font-semibold px-3.5 rounded-[10px] text-xs inline-flex items-center gap-1.5 transition cursor-pointer"
                              >
                                <Save className="w-3.5 h-3.5" />
                                <span>Save</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingNoteId(null)}
                                className={`w-9 h-9 rounded-[10px] border flex items-center justify-center transition cursor-pointer ${
                                  isDark
                                    ? 'bg-[#181818] border-white/[0.08] text-[#a3a3a3] hover:text-white'
                                    : 'bg-white border-slate-900/[0.08] text-slate-500 hover:text-slate-900'
                                }`}
                                title="Cancel"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-3 pt-0.5">
                              {r.notes ? (
                                <p className={`text-sm ${isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}`}>
                                  {r.notes}
                                </p>
                              ) : (
                                <span />
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingNoteId(r.id);
                                  setNoteDraft(r.notes || '');
                                }}
                                className={`text-xs font-medium transition cursor-pointer shrink-0 ${
                                  isDark
                                    ? 'text-[#a3a3a3] hover:text-white'
                                    : 'text-slate-500 hover:text-slate-950'
                                }`}
                              >
                                {r.notes ? 'Edit note' : '+ Add note'}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            ) : diagnostics.length === 0 ? (
              <div className="py-16 text-center text-sm text-slate-500">
                No unresolved (@lid) or unmatched group joins recorded.
              </div>
            ) : (
              <div
                className={`divide-y max-h-[600px] overflow-y-auto -mx-2 px-2 ${
                  isDark ? 'divide-white/[0.06]' : 'divide-slate-900/[0.06]'
                }`}
              >
                {diagnostics.map((ev) => (
                  <div
                    key={ev.id}
                    className={`py-4 px-2 rounded-xl space-y-2 transition ${
                      isDark ? 'hover:bg-white/[0.025]' : 'hover:bg-slate-900/[0.02]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`text-xs px-2.5 py-0.5 rounded-md font-medium border ${
                          ev.resolution_outcome === 'UNRESOLVED_LID'
                            ? isDark
                              ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                            : isDark
                            ? 'bg-white/[0.06] text-[#d4d4d4] border-white/[0.08]'
                            : 'bg-slate-100 text-slate-700 border-slate-200'
                        }`}
                      >
                        {ev.resolution_outcome === 'UNRESOLVED_LID'
                          ? 'Unresolved Privacy ID (@lid)'
                          : 'No Active QR Scan in Window'}
                      </span>
                      <span className={`text-xs ${isDark ? 'text-[#a3a3a3]' : 'text-slate-500'}`}>
                        {formatDateTime(ev.joined_at)}
                      </span>
                    </div>

                    <p className={`font-mono text-sm ${isDark ? 'text-white' : 'text-slate-900'}`}>
                      {ev.resolved_phone_number || ev.participant_jid}
                    </p>

                    {ev.candidate_mediators.length > 0 && (
                      <p className={`text-xs ${isDark ? 'text-[#a3a3a3]' : 'text-slate-600'}`}>
                        Active pending scan(s) at join time:{' '}
                        <strong className={isDark ? 'text-white' : 'text-slate-900'}>
                          {ev.candidate_mediators
                            .map((c) =>
                              c.building_label
                                ? `${c.mediator_name} (${c.building_label})`
                                : c.mediator_name
                            )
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
