'use client';

import React, { useState, useEffect } from 'react';
import { Link2, CheckCircle2, AlertCircle, RefreshCw, ChevronDown } from 'lucide-react';

export interface ReferralSettingsData {
  whatsapp_group_invite_url: string;
  whatsapp_group_jid: string | null;
  whatsapp_group_name: string | null;
  correlation_window_seconds: number;
  is_active: boolean;
  updated_at?: string;
}

interface ReferralSettingsCardProps {
  settings: ReferralSettingsData | null;
  waStatus: string;
  webhookEnvConfigured: boolean;
  isDark: boolean;
  onSaved: (next: ReferralSettingsData) => void;
}

export default function ReferralSettingsCard({
  settings,
  waStatus,
  webhookEnvConfigured,
  isDark,
  onSaved,
}: ReferralSettingsCardProps) {
  const [expanded, setExpanded] = useState<boolean>(!settings?.whatsapp_group_invite_url);
  const [inviteUrl, setInviteUrl] = useState<string>(settings?.whatsapp_group_invite_url || '');
  const [groupJid, setGroupJid] = useState<string>(settings?.whatsapp_group_jid || '');
  const [groupName, setGroupName] = useState<string>(settings?.whatsapp_group_name || '');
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
      setInviteUrl(settings.whatsapp_group_invite_url || '');
      setGroupJid(settings.whatsapp_group_jid || '');
      setGroupName(settings.whatsapp_group_name || '');
      setWindowSeconds(settings.correlation_window_seconds ?? 300);
      setIsActive(settings.is_active ?? true);
    }
  }, [settings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);

    try {
      const res = await fetch('/api/referrals/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          whatsapp_group_invite_url: inviteUrl.trim(),
          whatsapp_group_jid: groupJid.trim() || null,
          whatsapp_group_name: groupName.trim() || null,
          correlation_window_seconds: Number(windowSeconds) || 300,
          is_active: isActive,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save referral group settings');
      }

      onSaved(data.settings);
      if (data.warning) {
        setMessage({ type: 'warning', text: data.warning });
      } else {
        setMessage({ type: 'success', text: 'Target WhatsApp group settings saved.' });
      }
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Error saving settings' });
    } finally {
      setSaving(false);
    }
  };

  const isConfigured = Boolean(settings?.whatsapp_group_invite_url);
  const cardSurface = isDark
    ? 'bg-[#222222] border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]'
    : 'bg-white border-slate-900/[0.08] shadow-[0_1px_2px_rgba(15,23,42,0.04),0_6px_20px_-4px_rgba(15,23,42,0.05)]';

  const inputCls = isDark
    ? 'bg-[#181818] border-white/[0.10] text-white placeholder-[#8a8a8a] hover:border-white/[0.18]'
    : 'bg-white border-slate-900/[0.10] text-slate-900 placeholder-slate-400 hover:border-slate-900/[0.18] shadow-[0_1px_2px_rgba(15,23,42,0.03)]';

  return (
    <div className={`rounded-2xl border transition-colors ${cardSurface}`}>
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-left cursor-pointer"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div
            className={`w-10 h-10 rounded-[10px] flex items-center justify-center border shrink-0 ${
              isDark
                ? 'bg-[#181818] border-white/[0.08] text-[#a3a3a3]'
                : 'bg-slate-50 border-slate-900/[0.08] text-slate-500'
            }`}
          >
            <Link2 className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2
                className={`text-sm font-semibold tracking-[-0.01em] ${
                  isDark ? 'text-white' : 'text-slate-950'
                }`}
              >
                {settings?.whatsapp_group_name || 'Target WhatsApp Group'}
              </h2>
              {isConfigured && settings?.whatsapp_group_jid ? (
                <span
                  className={`text-xs px-2.5 py-0.5 rounded-lg font-medium border ${
                    isDark
                      ? 'bg-[#89c900]/15 text-[#d8e454] border-[#89c900]/30'
                      : 'bg-[#89c900]/15 text-[#4b7000] border-[#4b7000]/25'
                  }`}
                >
                  Configured
                </span>
              ) : isConfigured ? (
                <span
                  className={`text-xs px-2.5 py-0.5 rounded-lg font-medium border ${
                    isDark
                      ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  Group JID Pending
                </span>
              ) : (
                <span
                  className={`text-xs px-2.5 py-0.5 rounded-lg font-medium border ${
                    isDark
                      ? 'bg-red-500/15 text-red-400 border-red-500/30'
                      : 'bg-red-50 text-red-700 border-red-200'
                  }`}
                >
                  Setup Required
                </span>
              )}
              <span
                className={`text-xs px-2.5 py-0.5 rounded-lg font-medium border ${
                  waStatus === 'connected'
                    ? isDark
                      ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : isDark
                    ? 'bg-white/[0.05] text-[#a3a3a3] border-white/[0.08]'
                    : 'bg-slate-100 text-slate-600 border-slate-200'
                }`}
              >
                WhatsApp: {waStatus === 'connected' ? 'Connected' : 'Not Connected'}
              </span>
            </div>
            <p className={`text-xs mt-1 truncate ${isDark ? 'text-[#a3a3a3]' : 'text-slate-600'}`}>
              {isConfigured
                ? `${Math.round((settings?.correlation_window_seconds || 300) / 60)} min attribution window · Click to configure`
                : 'Set the WhatsApp group invite link where scanned QR codes redirect customers.'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
          <span className={`text-xs font-medium ${isDark ? 'text-[#a3a3a3]' : 'text-slate-500'}`}>
            {expanded ? 'Hide' : 'Configure'}
          </span>
          <ChevronDown
            className={`w-4 h-4 transition-transform duration-150 ${expanded ? 'rotate-180' : ''} ${
              isDark ? 'text-[#a3a3a3]' : 'text-slate-400'
            }`}
          />
        </div>
      </button>

      {expanded && (
        <form
          onSubmit={handleSave}
          className={`px-6 pb-6 pt-5 border-t space-y-5 ${
            isDark ? 'border-white/[0.06]' : 'border-slate-900/[0.06]'
          }`}
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-6 space-y-2">
              <label className={`block text-xs font-medium tracking-[0.01em] ${isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}`}>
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
              <label className={`block text-xs font-medium tracking-[0.01em] ${isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}`}>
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
              <label className={`block text-xs font-medium tracking-[0.01em] ${isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}`}>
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
              <label className={`block text-xs font-medium tracking-[0.01em] ${isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}`}>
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

          <p className={`text-xs leading-relaxed ${isDark ? 'text-[#a3a3a3]' : 'text-slate-500'}`}>
            Requirements: Use a standard WhatsApp group where your connected number is a{' '}
            <strong className={isDark ? 'text-[#e5e5e5]' : 'text-slate-700'}>Group Admin</strong> and{' '}
            <strong className={isDark ? 'text-[#e5e5e5]' : 'text-slate-700'}>
              Approve New Participants
            </strong>{' '}
            is turned <strong className={isDark ? 'text-[#e5e5e5]' : 'text-slate-700'}>OFF</strong>.
            {!webhookEnvConfigured &&
              ' Note: N8N_GROUP_JOIN_WEBHOOK_URL is not configured in this environment.'}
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
