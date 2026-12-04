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
  const [message, setMessage] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null);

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

  return (
    <div
      className={`rounded-3xl border transition-colors ${
        isDark
          ? 'bg-[#222222] border-[#333333]'
          : 'bg-white/95 backdrop-blur-md border-gray-200/90 shadow-[0_20px_40px_-15px_rgba(0,0,0,0.06)]'
      }`}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full px-5 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-left cursor-pointer"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center border shrink-0 ${
              isDark
                ? 'bg-[#181818] border-[#333333] text-[#888888]'
                : 'bg-gray-50 border-gray-200 text-gray-500'
            }`}
          >
            <Link2 className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className={`text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-950'}`}>
                Target WhatsApp Group Configuration
              </h2>
              {isConfigured && settings?.whatsapp_group_jid ? (
                <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold bg-[#89c900]/15 text-[#89c900] border border-[#89c900]/30">
                  Configured
                </span>
              ) : isConfigured ? (
                <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold bg-amber-500/10 text-amber-500 border border-amber-500/30">
                  Group JID Pending
                </span>
              ) : (
                <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold bg-red-500/10 text-red-500 border border-red-500/30">
                  Setup Required
                </span>
              )}
              <span
                className={`text-[11px] px-2 py-0.5 rounded-full font-medium border ${
                  waStatus === 'connected'
                    ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/30'
                    : isDark
                    ? 'bg-[#2a2a2a] text-[#888888] border-[#383838]'
                    : 'bg-gray-100 text-gray-500 border-gray-200'
                }`}
              >
                WhatsApp: {waStatus === 'connected' ? 'Connected' : 'Not Connected'}
              </span>
            </div>
            <p className={`text-xs truncate mt-0.5 ${isDark ? 'text-[#888888]' : 'text-gray-500'}`}>
              {settings?.whatsapp_group_name
                ? `${settings.whatsapp_group_name} • ${Math.round((settings.correlation_window_seconds || 300) / 60)} min attribution window`
                : 'Set the WhatsApp group invite link where scanned QR codes redirect customers.'}
            </p>
          </div>
        </div>
        <ChevronDown
          className={`w-4 h-4 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''} ${
            isDark ? 'text-[#888888]' : 'text-gray-400'
          }`}
        />
      </button>

      {expanded && (
        <form
          onSubmit={handleSave}
          className={`px-5 sm:px-6 pb-5 pt-2 border-t space-y-4 ${
            isDark ? 'border-[#2e2e2e]' : 'border-gray-100'
          }`}
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-6 space-y-1.5">
              <label className={`block text-xs font-medium ${isDark ? 'text-[#cccccc]' : 'text-gray-700'}`}>
                WhatsApp Group Invite Link <span className="text-red-500">*</span>
              </label>
              <input
                type="url"
                required
                placeholder="https://chat.whatsapp.com/..."
                value={inviteUrl}
                onChange={(e) => setInviteUrl(e.target.value)}
                className={`w-full rounded-xl px-3.5 py-2.5 text-sm border focus:outline-none focus:border-blue-500 ${
                  isDark
                    ? 'bg-[#181818] border-[#333333] text-white placeholder-[#666666]'
                    : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400'
                }`}
              />
            </div>

            <div className="md:col-span-3 space-y-1.5">
              <label className={`block text-xs font-medium ${isDark ? 'text-[#cccccc]' : 'text-gray-700'}`}>
                Group JID (Optional override)
              </label>
              <input
                type="text"
                placeholder="120363...@g.us (auto-resolved)"
                value={groupJid}
                onChange={(e) => setGroupJid(e.target.value)}
                className={`w-full rounded-xl px-3.5 py-2.5 text-sm font-mono border focus:outline-none focus:border-blue-500 ${
                  isDark
                    ? 'bg-[#181818] border-[#333333] text-white placeholder-[#666666]'
                    : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400'
                }`}
              />
            </div>

            <div className="md:col-span-3 space-y-1.5">
              <label className={`block text-xs font-medium ${isDark ? 'text-[#cccccc]' : 'text-gray-700'}`}>
                Correlation Window (seconds)
              </label>
              <input
                type="number"
                min={30}
                max={3600}
                value={windowSeconds}
                onChange={(e) => setWindowSeconds(Number(e.target.value))}
                className={`w-full rounded-xl px-3.5 py-2.5 text-sm border focus:outline-none focus:border-blue-500 ${
                  isDark
                    ? 'bg-[#181818] border-[#333333] text-white'
                    : 'bg-gray-50 border-gray-200 text-gray-900'
                }`}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
            <div className="md:col-span-6 space-y-1.5">
              <label className={`block text-xs font-medium ${isDark ? 'text-[#cccccc]' : 'text-gray-700'}`}>
                Group Display Name (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. Dubai Rentals & Off-Plan Listings"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                className={`w-full rounded-xl px-3.5 py-2 text-sm border focus:outline-none focus:border-blue-500 ${
                  isDark
                    ? 'bg-[#181818] border-[#333333] text-white placeholder-[#666666]'
                    : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400'
                }`}
              />
            </div>

            <div className="md:col-span-6 flex flex-wrap items-center justify-between gap-3 pt-2 md:pt-5">
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-0 cursor-pointer"
                />
                <span className={isDark ? 'text-[#cccccc]' : 'text-gray-700'}>
                  Active attribution tracking
                </span>
              </label>

              <button
                type="submit"
                disabled={saving}
                className="bg-[#89c900] hover:bg-[#7bb700] active:bg-[#6fa500] disabled:opacity-50 text-gray-950 font-semibold px-5 py-2.5 rounded-xl text-xs flex items-center gap-2 transition cursor-pointer shadow-sm"
              >
                {saving && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>{saving ? 'Saving...' : 'Save Group Settings'}</span>
              </button>
            </div>
          </div>

          <p className={`text-[11px] leading-relaxed ${isDark ? 'text-[#777777]' : 'text-gray-500'}`}>
            Requirements: Use a standard WhatsApp group where your connected number is a{' '}
            <strong>Group Admin</strong> and <strong>Approve New Participants</strong> is turned{' '}
            <strong>OFF</strong>.
            {!webhookEnvConfigured &&
              ' Note: N8N_GROUP_JOIN_WEBHOOK_URL is not yet configured in this environment.'}
          </p>

          {message && (
            <div
              className={`p-3 rounded-xl text-xs border flex items-start gap-2 ${
                message.type === 'success'
                  ? isDark
                    ? 'bg-[#1b2a1e] border-[#2e5235] text-[#7ce090]'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : message.type === 'warning'
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-500'
                  : 'bg-red-500/10 border-red-500/30 text-red-500'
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
