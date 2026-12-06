'use client';

import React, { useState, useEffect } from 'react';
import {
  Link2,
  MessageSquare,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  ChevronDown,
} from 'lucide-react';

export interface ReferralSettingsData {
  referral_mode?: 'GROUP' | 'DIRECT_CHAT';
  whatsapp_group_invite_url: string | null;
  whatsapp_group_jid: string | null;
  whatsapp_group_name: string | null;
  broker_whatsapp_number?: string | null;
  direct_chat_welcome_text?: string | null;
  correlation_window_seconds: number;
  is_active: boolean;
  updated_at?: string;
}

interface ReferralSettingsCardProps {
  settings: ReferralSettingsData | null;
  waStatus: string;
  liveConnected?: boolean;
  degraded?: boolean;
  connectedWhatsappPhone?: string | null;
  webhookEnvConfigured: boolean;
  isDark: boolean;
  onSaved: (next: ReferralSettingsData) => void;
}

function normalizeQuickDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  return digits ? `+${digits}` : '';
}

export default function ReferralSettingsCard({
  settings,
  waStatus,
  liveConnected = false,
  degraded = false,
  connectedWhatsappPhone = null,
  webhookEnvConfigured,
  isDark,
  onSaved,
}: ReferralSettingsCardProps) {
  const initialMode: 'GROUP' | 'DIRECT_CHAT' =
    settings?.referral_mode === 'DIRECT_CHAT' ? 'DIRECT_CHAT' : 'GROUP';

  const isConfigured =
    initialMode === 'DIRECT_CHAT'
      ? Boolean(settings?.broker_whatsapp_number)
      : Boolean(settings?.whatsapp_group_invite_url);

  const [expanded, setExpanded] = useState<boolean>(!isConfigured);
  const [referralMode, setReferralMode] = useState<'GROUP' | 'DIRECT_CHAT'>(initialMode);
  const [inviteUrl, setInviteUrl] = useState<string>(settings?.whatsapp_group_invite_url || '');
  const [groupJid, setGroupJid] = useState<string>(settings?.whatsapp_group_jid || '');
  const [groupName, setGroupName] = useState<string>(settings?.whatsapp_group_name || '');
  const [brokerPhone, setBrokerPhone] = useState<string>(
    settings?.broker_whatsapp_number || connectedWhatsappPhone || ''
  );
  const [welcomeText, setWelcomeText] = useState<string>(
    settings?.direct_chat_welcome_text || 'Hi, I am interested in properties'
  );
  const [windowSeconds, setWindowSeconds] = useState<number>(
    settings?.correlation_window_seconds ?? 300
  );
  const [isActive, setIsActive] = useState<boolean>(settings?.is_active ?? true);
  const [saving, setSaving] = useState<boolean>(false);
  const [message, setMessage] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (settings) {
      setReferralMode(settings.referral_mode === 'DIRECT_CHAT' ? 'DIRECT_CHAT' : 'GROUP');
      setInviteUrl(settings.whatsapp_group_invite_url || '');
      setGroupJid(settings.whatsapp_group_jid || '');
      setGroupName(settings.whatsapp_group_name || '');
      setBrokerPhone(settings.broker_whatsapp_number || connectedWhatsappPhone || '');
      setWelcomeText(settings.direct_chat_welcome_text || 'Hi, I am interested in properties');
      setWindowSeconds(settings.correlation_window_seconds ?? 300);
      setIsActive(settings.is_active ?? true);
    } else if (connectedWhatsappPhone && !brokerPhone) {
      setBrokerPhone(connectedWhatsappPhone);
    }
  }, [settings, connectedWhatsappPhone]);

  // Authoritative connection status comes from Supabase (`waStatus === 'connected'`)
  // so temporary Evolution load/timeouts never display a false "Not Connected" state.
  const isWaConnected = waStatus === 'connected' || Boolean(liveConnected);
  const normalizedTypedBrokerPhone = normalizeQuickDigits(brokerPhone);
  const directChatNumberMismatch =
    referralMode === 'DIRECT_CHAT' &&
    Boolean(connectedWhatsappPhone) &&
    Boolean(normalizedTypedBrokerPhone) &&
    normalizedTypedBrokerPhone !== connectedWhatsappPhone;

  const directChatBlocked =
    referralMode === 'DIRECT_CHAT' &&
    (!isWaConnected || directChatNumberMismatch || !normalizedTypedBrokerPhone);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);

    try {
      const res = await fetch('/api/referrals/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          referral_mode: referralMode,
          whatsapp_group_invite_url: inviteUrl.trim() || null,
          whatsapp_group_jid: groupJid.trim() || null,
          whatsapp_group_name: groupName.trim() || null,
          broker_whatsapp_number: brokerPhone.trim() || null,
          direct_chat_welcome_text: welcomeText.trim() || 'Hi, I am interested in properties',
          correlation_window_seconds: Number(windowSeconds) || 300,
          is_active: isActive,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save referral destination settings');
      }

      onSaved(data.settings);
      if (data.warning) {
        setMessage({ type: 'warning', text: data.warning });
      } else {
        setMessage({
          type: 'success',
          text:
            referralMode === 'DIRECT_CHAT'
              ? 'Direct WhatsApp Chat mode activated. All permanent mediator QR codes now route directly to your WhatsApp.'
              : 'Target WhatsApp Group settings saved.',
        });
      }
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Error saving settings' });
    } finally {
      setSaving(false);
    }
  };

  const cardSurface = isDark
    ? 'bg-[#222222] border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]'
    : 'bg-white border-slate-900/[0.08] shadow-[0_1px_2px_rgba(15,23,42,0.04),0_6px_20px_-4px_rgba(15,23,42,0.05)]';

  const inputCls = isDark
    ? 'bg-[#181818] border-white/[0.10] text-white placeholder-[#8a8a8a] hover:border-white/[0.18]'
    : 'bg-white border-slate-900/[0.10] text-slate-900 placeholder-slate-400 hover:border-slate-900/[0.18] shadow-[0_1px_2px_rgba(15,23,42,0.03)]';

  const headerTitle =
    initialMode === 'DIRECT_CHAT'
      ? 'Direct WhatsApp Chat'
      : settings?.whatsapp_group_name || 'Target WhatsApp Group';

  const neutralBadgeCls = `inline-flex items-center text-xs px-2.5 py-0.5 rounded-lg font-medium ${
    isDark
      ? 'bg-[#161616] text-[#a3a3a3]'
      : 'bg-slate-100 text-slate-600'
  }`;

  return (
    <div className={`rounded-2xl border transition-colors ${cardSurface}`}>
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full px-6 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-left cursor-pointer"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div
            className={`w-10 h-10 rounded-[10px] flex items-center justify-center border shrink-0 ${
              isDark
                ? 'bg-[#181818] border-white/[0.08] text-[#a3a3a3]'
                : 'bg-slate-50 border-slate-900/[0.08] text-slate-500'
            }`}
          >
            {initialMode === 'DIRECT_CHAT' ? (
              <MessageSquare className="w-4 h-4" />
            ) : (
              <Link2 className="w-4 h-4" />
            )}
          </div>
          <div className="min-w-0">
            <h2
              className={`text-sm font-semibold tracking-[-0.01em] ${
                isDark ? 'text-white' : 'text-slate-950'
              }`}
            >
              {headerTitle}
            </h2>
            <p className={`text-xs mt-0.5 truncate ${isDark ? 'text-[#a3a3a3]' : 'text-slate-600'}`}>
              {!isConfigured
                ? "Choose where clients are sent when they scan a mediator's QR code."
                : initialMode === 'DIRECT_CHAT'
                ? 'Clients scanning a mediator QR code message you directly with an automatic referral tag.'
                : 'Clients scanning a mediator QR code join this group and are linked to their mediator automatically.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between lg:justify-end gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            {isConfigured && (initialMode === 'DIRECT_CHAT' || settings?.whatsapp_group_jid) ? (
              <span className={neutralBadgeCls}>
                {initialMode === 'DIRECT_CHAT' ? 'Direct Chat Active' : 'Group Configured'}
              </span>
            ) : isConfigured ? (
              <span
                className={`inline-flex items-center text-xs px-2.5 py-0.5 rounded-lg font-medium border ${
                  isDark
                    ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                Group JID Pending
              </span>
            ) : (
              <span
                className={`inline-flex items-center text-xs px-2.5 py-0.5 rounded-lg font-medium border ${
                  isDark
                    ? 'bg-red-500/15 text-red-400 border-red-500/30'
                    : 'bg-red-50 text-red-700 border-red-200'
                }`}
              >
                Setup Required
              </span>
            )}
            <span className={neutralBadgeCls}>
              WhatsApp: {isWaConnected ? (connectedWhatsappPhone || 'Connected') : 'Not Connected'}
            </span>
          </div>

          <div
            className={`flex items-center gap-1.5 pl-3 border-l ${
              isDark ? 'border-white/[0.08]' : 'border-slate-200/80'
            }`}
          >
            <span className={`text-xs font-medium ${isDark ? 'text-[#a3a3a3]' : 'text-slate-500'}`}>
              {expanded ? 'Hide' : 'Configure'}
            </span>
            <ChevronDown
              className={`w-4 h-4 transition-transform duration-150 ${expanded ? 'rotate-180' : ''} ${
                isDark ? 'text-[#a3a3a3]' : 'text-slate-400'
              }`}
            />
          </div>
        </div>
      </button>

      {expanded && (
        <form
          onSubmit={handleSave}
          className={`px-6 pb-6 pt-5 border-t space-y-5 ${
            isDark ? 'border-white/[0.06]' : 'border-slate-900/[0.06]'
          }`}
        >
          {/* Referral Destination Mode Switcher */}
          <div className="space-y-2">
            <label
              className={`block text-xs font-medium tracking-[0.01em] ${
                isDark ? 'text-[#d4d4d4]' : 'text-slate-700'
              }`}
            >
              QR Destination Mode
            </label>
            <div
              className={`flex w-full sm:inline-flex sm:w-auto p-1 rounded-xl border text-xs sm:text-sm font-medium ${
                isDark
                  ? 'bg-[#161616] border-[#2e2e2e]'
                  : 'bg-slate-100/95 border-slate-200/80'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setReferralMode('GROUP');
                  setMessage(null);
                }}
                className={`flex-1 sm:flex-initial min-h-[36px] py-1.5 px-3 sm:px-4 rounded-lg inline-flex items-center justify-center gap-1.5 sm:gap-2 whitespace-nowrap transition cursor-pointer ${
                  referralMode === 'GROUP'
                    ? isDark
                      ? 'bg-[#2a2a2a] text-white font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.45)] ring-1 ring-white/[0.10]'
                      : 'bg-white text-slate-950 font-semibold shadow-[0_1px_3px_rgba(15,23,42,0.10),0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-slate-900/[0.06]'
                    : isDark
                    ? 'text-[#a3a3a3] hover:text-white'
                    : 'text-slate-600 hover:text-slate-950'
                }`}
              >
                <Link2 className={`w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 ${referralMode === 'GROUP' ? (isDark ? 'text-[#e5e5e5]' : 'text-slate-700') : (isDark ? 'text-[#888888]' : 'text-slate-400')}`} />
                <span>WhatsApp Group</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setReferralMode('DIRECT_CHAT');
                  if (!brokerPhone && connectedWhatsappPhone) {
                    setBrokerPhone(connectedWhatsappPhone);
                  }
                  setMessage(null);
                }}
                className={`flex-1 sm:flex-initial min-h-[36px] py-1.5 px-3 sm:px-4 rounded-lg inline-flex items-center justify-center gap-1.5 sm:gap-2 whitespace-nowrap transition cursor-pointer ${
                  referralMode === 'DIRECT_CHAT'
                    ? isDark
                      ? 'bg-[#2a2a2a] text-white font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.45)] ring-1 ring-white/[0.10]'
                      : 'bg-white text-slate-950 font-semibold shadow-[0_1px_3px_rgba(15,23,42,0.10),0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-slate-900/[0.06]'
                    : isDark
                    ? 'text-[#a3a3a3] hover:text-white'
                    : 'text-slate-600 hover:text-slate-950'
                }`}
              >
                <MessageSquare className={`w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 ${referralMode === 'DIRECT_CHAT' ? (isDark ? 'text-[#e5e5e5]' : 'text-slate-700') : (isDark ? 'text-[#888888]' : 'text-slate-400')}`} />
                <span>Direct WhatsApp Chat</span>
              </button>
            </div>
          </div>

          {referralMode === 'GROUP' ? (
            <>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                <div className="md:col-span-6 space-y-2">
                  <label
                    className={`block text-xs font-medium tracking-[0.01em] ${
                      isDark ? 'text-[#d4d4d4]' : 'text-slate-700'
                    }`}
                  >
                    WhatsApp Group Invite Link <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="url"
                    required
                    placeholder="https://chat.whatsapp.com/..."
                    value={inviteUrl}
                    onChange={(e) => setInviteUrl(e.target.value)}
                    className={`w-full h-10 rounded-[10px] px-3.5 text-sm border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 transition ${inputCls}`}
                  />
                </div>

                <div className="md:col-span-3 space-y-2">
                  <label
                    className={`block text-xs font-medium tracking-[0.01em] ${
                      isDark ? 'text-[#d4d4d4]' : 'text-slate-700'
                    }`}
                  >
                    Group JID (Optional override)
                  </label>
                  <input
                    type="text"
                    placeholder="120363...@g.us"
                    value={groupJid}
                    onChange={(e) => setGroupJid(e.target.value)}
                    className={`w-full h-10 rounded-[10px] px-3.5 text-sm font-mono border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 transition ${inputCls}`}
                  />
                </div>

                <div className="md:col-span-3 space-y-2">
                  <label
                    className={`block text-xs font-medium tracking-[0.01em] ${
                      isDark ? 'text-[#d4d4d4]' : 'text-slate-700'
                    }`}
                  >
                    Correlation Window (sec)
                  </label>
                  <input
                    type="number"
                    min={30}
                    max={3600}
                    value={windowSeconds}
                    onChange={(e) => setWindowSeconds(Number(e.target.value))}
                    className={`w-full h-10 rounded-[10px] px-3.5 text-sm border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 transition ${inputCls}`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
                <div className="md:col-span-6 space-y-2">
                  <label
                    className={`block text-xs font-medium tracking-[0.01em] ${
                      isDark ? 'text-[#d4d4d4]' : 'text-slate-700'
                    }`}
                  >
                    Group Display Name (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Properties for Buy/Rent Dubai"
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    className={`w-full h-10 rounded-[10px] px-3.5 text-sm border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 transition ${inputCls}`}
                  />
                </div>

                <div className="md:col-span-6 flex flex-wrap items-center justify-between gap-4 pt-1">
                  <label className="flex items-center gap-2.5 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isActive}
                      onChange={(e) => setIsActive(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-0 cursor-pointer"
                    />
                    <span className={isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}>
                      Active attribution tracking
                    </span>
                  </label>

                  <button
                    type="submit"
                    disabled={saving}
                    className="h-10 bg-[#89c900] hover:bg-[#7bb700] active:scale-[0.99] disabled:opacity-50 text-[#0a0a0a] font-semibold px-5 rounded-[10px] text-sm flex items-center gap-2 transition cursor-pointer"
                  >
                    {saving && <RefreshCw className="w-4 h-4 animate-spin" />}
                    <span>{saving ? 'Saving...' : 'Save Group Settings'}</span>
                  </button>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                <div className="md:col-span-4 space-y-2">
                  <label
                    className={`block text-xs font-medium tracking-[0.01em] ${
                      isDark ? 'text-[#d4d4d4]' : 'text-slate-700'
                    }`}
                  >
                    Connected Broker WhatsApp <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="tel"
                    required
                    placeholder="+971501234567"
                    value={brokerPhone}
                    onChange={(e) => setBrokerPhone(e.target.value)}
                    className={`w-full h-10 rounded-[10px] px-3.5 text-sm font-mono border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 transition ${inputCls}`}
                  />
                </div>

                <div className="md:col-span-5 space-y-2">
                  <label
                    className={`block text-xs font-medium tracking-[0.01em] ${
                      isDark ? 'text-[#d4d4d4]' : 'text-slate-700'
                    }`}
                  >
                    Pre-filled Welcome Message
                  </label>
                  <input
                    type="text"
                    maxLength={240}
                    placeholder="Hi, I am interested in properties"
                    value={welcomeText}
                    onChange={(e) => setWelcomeText(e.target.value)}
                    className={`w-full h-10 rounded-[10px] px-3.5 text-sm border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 transition ${inputCls}`}
                  />
                </div>

                <div className="md:col-span-3 space-y-2">
                  <label
                    className={`block text-xs font-medium tracking-[0.01em] ${
                      isDark ? 'text-[#d4d4d4]' : 'text-slate-700'
                    }`}
                  >
                    Review Window (sec)
                  </label>
                  <input
                    type="number"
                    min={30}
                    max={3600}
                    value={windowSeconds}
                    onChange={(e) => setWindowSeconds(Number(e.target.value))}
                    className={`w-full h-10 rounded-[10px] px-3.5 text-sm border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 transition ${inputCls}`}
                  />
                </div>
              </div>

              {isWaConnected && degraded && (
                <div
                  className={`p-3.5 rounded-xl text-sm border flex items-start gap-2.5 ${
                    isDark
                      ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    WhatsApp server is busy processing messages right now. Your active configuration remains running normally.
                  </span>
                </div>
              )}

              {!isWaConnected && (
                <div
                  className={`p-3.5 rounded-xl text-sm border flex items-start gap-2.5 ${
                    isDark
                      ? 'bg-red-500/10 border-red-500/30 text-red-300'
                      : 'bg-red-50 border-red-200 text-red-700'
                  }`}
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    Direct Chat cannot be activated while your WhatsApp instance is disconnected. Connect WhatsApp in Property Outreach first.
                  </span>
                </div>
              )}

              {directChatNumberMismatch && (
                <div
                  className={`p-3.5 rounded-xl text-sm border flex items-start justify-between gap-3 ${
                    isDark
                      ? 'bg-red-500/10 border-red-500/30 text-red-300'
                      : 'bg-red-50 border-red-200 text-red-700'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      Direct Chat number ({normalizedTypedBrokerPhone}) must match your connected WhatsApp instance ({connectedWhatsappPhone}) so incoming referral messages are attributed.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBrokerPhone(connectedWhatsappPhone || '')}
                    className="shrink-0 h-8 px-3 rounded-lg text-xs font-semibold bg-red-600 text-white hover:bg-red-500 transition cursor-pointer"
                  >
                    Use {connectedWhatsappPhone}
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                <label className="flex items-center gap-2.5 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-0 cursor-pointer"
                  />
                  <span className={isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}>
                    Active attribution tracking
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={saving || directChatBlocked}
                  className="h-10 bg-[#89c900] hover:bg-[#7bb700] active:scale-[0.99] disabled:opacity-50 text-[#0a0a0a] font-semibold px-5 rounded-[10px] text-sm flex items-center gap-2 transition cursor-pointer"
                >
                  {saving && <RefreshCw className="w-4 h-4 animate-spin" />}
                  <span>{saving ? 'Saving...' : 'Activate Direct Chat'}</span>
                </button>
              </div>
            </>
          )}

          <p className={`text-xs leading-relaxed ${isDark ? 'text-[#a3a3a3]' : 'text-slate-500'}`}>
            {referralMode === 'GROUP' ? (
              <>
                Requirements: Use a standard WhatsApp group where your connected number is a{' '}
                <strong className={isDark ? 'text-[#e5e5e5]' : 'text-slate-700'}>Group Admin</strong> and{' '}
                <strong className={isDark ? 'text-[#e5e5e5]' : 'text-slate-700'}>
                  Approve New Participants
                </strong>{' '}
                is turned <strong className={isDark ? 'text-[#e5e5e5]' : 'text-slate-700'}>OFF</strong>.
              </>
            ) : (
              <>
                Each QR scan appends a unique 8-character reference code (e.g.{' '}
                <code className="font-mono">[Ref: K9M2X7PQ]</code>) for exact attribution. Messages arriving without a valid code while scans are pending go to your Review Queue for manual approval.
              </>
            )}
            {!webhookEnvConfigured &&
              ' Note: N8N_WEBHOOK_SECRET is not configured in this environment.'}
          </p>

          {message && (
            <div
              className={`p-3.5 rounded-xl text-sm border flex items-start gap-2.5 ${
                message.type === 'success'
                  ? isDark
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : message.type === 'warning'
                  ? isDark
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                  : isDark
                  ? 'bg-red-500/10 border-red-500/30 text-red-300'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              {message.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{message.text}</span>
            </div>
          )}
        </form>
      )}
    </div>
  );
}
